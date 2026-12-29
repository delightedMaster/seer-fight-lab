"""MaskablePPO + PFSP League Self-Play trainer for Seer Fight Lab (1v1 through 6v6)."""
from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import time
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

from bp_engine import conflicts_with_selected
from env import ObsBatch, SeerVecEnv
from model import (
    SeerEntityTransformer,
    can_torch_compile,
    export_onnx,
    load_checkpoint,
    load_state_dict_compat,
    save_checkpoint,
)


class LeaguePool:
    """Two-tier Prioritized Fictitious Self-Play (PFSP) league pool.

    - `pinned`: permanent archive (initial BC/start anchor + periodic milestone snapshots)
      so self-play never forgets how to beat earlier styles or baseline policies.
    - `recent`: sliding FIFO window of recent snapshots for rapid local adaptation.
    """

    def __init__(self, max_recent: int = 32, max_pinned: int = 64):
        self.max_recent = max(1, int(max_recent))
        self.max_pinned = max(1, int(max_pinned))
        self.pinned_snaps: list[dict] = []
        self.pinned_wrs: list[float] = []
        self.pinned_tags: list[str] = []
        self.recent_snaps: list[dict] = []
        self.recent_wrs: list[float] = []
        self.recent_tags: list[str] = []

    @property
    def size(self) -> int:
        return len(self.pinned_snaps) + len(self.recent_snaps)

    def add(self, state_dict: dict, pinned: bool = False, tag: str = "") -> None:
        cpu_copy = {k: v.detach().cpu().clone() for k, v in state_dict.items()}
        if pinned:
            self.pinned_snaps.append(cpu_copy)
            self.pinned_wrs.append(0.5)
            self.pinned_tags.append(tag or f"pin#{len(self.pinned_snaps)}")
            # Keep index 0 (initial BC/start anchor) permanently even if max_pinned is reached
            if len(self.pinned_snaps) > self.max_pinned and len(self.pinned_snaps) > 2:
                self.pinned_snaps.pop(1)
                self.pinned_wrs.pop(1)
                self.pinned_tags.pop(1)
        else:
            self.recent_snaps.append(cpu_copy)
            self.recent_wrs.append(0.5)
            self.recent_tags.append(tag or f"rec#{len(self.recent_snaps)}")
            if len(self.recent_snaps) > self.max_recent:
                self.recent_snaps.pop(0)
                self.recent_wrs.pop(0)
                self.recent_tags.pop(0)

    def get_snapshot(self, global_idx: int) -> dict:
        n_pin = len(self.pinned_snaps)
        if global_idx < n_pin:
            return self.pinned_snaps[global_idx]
        return self.recent_snaps[global_idx - n_pin]

    def sample_indices(self, k: int = 1) -> list[int]:
        all_wrs = self.pinned_wrs + self.recent_wrs
        n = len(all_wrs)
        if n == 0:
            return []
        weights = np.array([(1.0 - wr) ** 2 + 0.05 for wr in all_wrs], dtype=np.float64)
        weights /= weights.sum()
        m = min(max(1, int(k)), n)
        chosen = np.random.choice(n, size=m, replace=False, p=weights)
        return [int(x) for x in chosen]

    def sample_index(self) -> int:
        return self.sample_indices(1)[0]

    def update_wr(self, global_idx: int, wins: int, losses: int, draws: int) -> None:
        total = wins + losses + draws
        if total <= 0 or global_idx < 0:
            return
        score = (wins + 0.5 * draws) / total
        n_pin = len(self.pinned_wrs)
        if global_idx < n_pin:
            self.pinned_wrs[global_idx] = 0.7 * self.pinned_wrs[global_idx] + 0.3 * score
        else:
            r_idx = global_idx - n_pin
            if 0 <= r_idx < len(self.recent_wrs):
                self.recent_wrs[r_idx] = 0.7 * self.recent_wrs[r_idx] + 0.3 * score


def _sample_legal_team(
    rng: np.random.Generator,
    roster: list[dict],
    team_size: int,
    rule_mode: str = "sports",
    allowed_indices: list[int] | None = None,
    sparring_indices: list[int] | None = None,
    sparring_rate: float = 0.0,
    sparring_max: int = 2,
) -> list[int]:
    is_sports = (rule_mode == "sports")
    max_l2 = 2 if is_sports else 99
    max_l3 = 3 if is_sports else 99
    raw_base = list(allowed_indices) if allowed_indices else list(range(len(roster)))
    raw_spar = list(sparring_indices) if sparring_indices else []
    base_pool = [i for i in raw_base if not (is_sports and roster[i].get("limit") == "ban")]
    spar_pool = [i for i in raw_spar if not (is_sports and roster[i].get("limit") == "ban")]
    out: list[int] = []
    c2 = c3 = 0

    def _pick_from(pool_arr: list[int]) -> int | None:
        nonlocal c2, c3
        no_conflict = [i for i in pool_arr if not conflicts_with_selected(i, out, roster)]
        elig = [
            i for i in no_conflict
            if not (roster[i].get("limit") == "限2" and c2 >= max_l2)
            and not (roster[i].get("limit") == "限3" and c3 >= max_l3)
        ]
        src = elig if elig else (no_conflict if no_conflict else pool_arr)
        if not src:
            return None
        pick = int(src[int(rng.integers(0, len(src)))])
        pool_arr.remove(pick)
        if roster[pick].get("limit") == "限2":
            c2 += 1
        elif roster[pick].get("limit") == "限3":
            c3 += 1
        out.append(pick)
        return pick

    rate = max(0.0, min(1.0, float(sparring_rate)))
    if rate > 0.0 and spar_pool and float(rng.random()) < rate:
        max_s = max(1, min(int(sparring_max), len(spar_pool), team_size))
        n_s = int(rng.integers(1, max_s + 1))
        local_spar = list(spar_pool)
        for _ in range(n_s):
            if len(out) >= team_size or not local_spar:
                break
            _pick_from(local_spar)

    pool = [i for i in base_pool if i not in set(out)]
    while len(out) < team_size:
        picked = _pick_from(pool)
        if picked is None:
            pick = int(rng.integers(0, len(roster)))
            if roster[pick].get("limit") == "限2":
                c2 += 1
            elif roster[pick].get("limit") == "限3":
                c3 += 1
            out.append(pick)
    if len(out) > 1 and rate > 0.0 and spar_pool:
        rng.shuffle(out)
    return out


def _make_eval_specs(
    roster: list[dict],
    team_size: int,
    episodes: int,
    rule_mode: str = "sports",
    seed: int = 2026,
    core_indices: list[int] | None = None,
    sparring_indices: list[int] | None = None,
    opp_sparring_rate: float = 0.0,
    sparring_max: int = 2,
) -> tuple[list | None, list | None]:
    a_pool = list(core_indices) if core_indices else list(range(len(roster)))
    s_pool = list(sparring_indices) if sparring_indices else []
    if team_size <= 1:
        b_pool = s_pool if (opp_sparring_rate > 0.0 and s_pool) else a_pool
        pairs = [[a_pool[i % len(a_pool)], b_pool[(i // len(a_pool)) % len(b_pool)]] for i in range(episodes)]
        return pairs, None
    rng = np.random.default_rng(seed)
    teams = [
        [
            _sample_legal_team(rng, roster, team_size, rule_mode, allowed_indices=a_pool),
            _sample_legal_team(
                rng,
                roster,
                team_size,
                rule_mode,
                allowed_indices=a_pool,
                sparring_indices=s_pool,
                sparring_rate=opp_sparring_rate,
                sparring_max=sparring_max,
            ),
        ]
        for _ in range(episodes)
    ]
    return None, teams


@torch.no_grad()
def evaluate_vs_bot(
    model: SeerEntityTransformer,
    env: SeerVecEnv,
    device: torch.device,
    bot_name: str,
    episodes: int = 64,
    core_only: bool | None = None,
    opp_sparring_rate: float = 0.0,
    sparring_max: int = 2,
) -> dict[str, float]:
    model.eval()
    use_core = (env.pool_mode != "all") if core_only is None else bool(core_only)
    pairs, teams = _make_eval_specs(
        env.roster,
        env.team_size,
        episodes,
        rule_mode=env.rule_mode,
        core_indices=(env.core_indices if use_core else None),
        sparring_indices=env.sparring_indices,
        opp_sparring_rate=opp_sparring_rate,
        sparring_max=sparring_max,
    )
    max_steps = 12 if env.team_size <= 1 else env.team_size * 24 + 20
    wins = losses = draws = 0
    idx = 0
    while idx < episodes:
        active = min(env.num_envs, episodes - idx)
        seeds = [10000 + idx + k for k in range(env.num_envs)]
        if teams is not None:
            batch_teams = teams[idx : idx + active]
            while len(batch_teams) < env.num_envs:
                batch_teams.append(batch_teams[0])
            obs0, _ = env.reset(teams=batch_teams, seeds=seeds)
        else:
            assert pairs is not None
            batch_pairs = pairs[idx : idx + active]
            while len(batch_pairs) < env.num_envs:
                batch_pairs.append([0, 0])
            obs0, _ = env.reset(pairs=batch_pairs, seeds=seeds)

        done_mask = np.zeros(active, dtype=bool)
        for _ in range(max_steps):
            if done_mask.all():
                break
            act0 = model.act_only(obs0, device, deterministic=True, use_amp=(device.type == "cuda"))
            obs0, _, _, _, dones, outcomes = env.step(
                act0.cpu().numpy(), bot1=bot_name, shaping=0.0, auto_reset=False
            )
            for k in range(active):
                if not done_mask[k] and dones[k]:
                    done_mask[k] = True
                    if outcomes[k] == "A":
                        wins += 1
                    elif outcomes[k] == "B":
                        losses += 1
                    else:
                        draws += 1
        # Any battle hitting max_steps counts as draw
        for k in range(active):
            if not done_mask[k]:
                draws += 1
        idx += active
    total = max(1, wins + losses + draws)
    model.train()
    return {
        "win_rate": wins / total,
        "loss_rate": losses / total,
        "draw_rate": draws / total,
        "score": (wins + 0.5 * draws) / total,
        "games": total,
    }


@torch.no_grad()
def evaluate_vs_model(
    challenger: SeerEntityTransformer,
    defender: SeerEntityTransformer,
    env: SeerVecEnv,
    device: torch.device,
    episodes: int = 64,
    seed: int = 2026,
) -> dict[str, float]:
    """Mirrored zero-bot self-play evaluation: every pair (T1, T2, s) is mirrored as (T2, T1, s)."""
    challenger.eval()
    defender.eval()
    n_pairs = max(1, int(episodes) // 2)
    rng = np.random.default_rng(seed)
    a_pool = list(env.core_indices) if (env.pool_mode != "all" and env.core_indices) else list(range(len(env.roster)))
    teams: list[list[list[int]]] = []
    seeds: list[int] = []
    for k in range(n_pairs):
        t1 = _sample_legal_team(rng, env.roster, env.team_size, env.rule_mode, allowed_indices=a_pool)
        t2 = _sample_legal_team(rng, env.roster, env.team_size, env.rule_mode, allowed_indices=a_pool)
        s = int(40000 + k * 7)
        teams.append([t1, t2])
        seeds.append(s)
        teams.append([t2, t1])
        seeds.append(s)
    total_ep = len(teams)
    max_steps = 20 if env.lead_1v1 else (12 if env.team_size <= 1 else env.team_size * 24 + 20)
    use_amp = device.type == "cuda"
    wins = losses = draws = 0
    idx = 0
    while idx < total_ep:
        active = min(env.num_envs, total_ep - idx)
        batch_teams = teams[idx : idx + active]
        batch_seeds = seeds[idx : idx + active]
        while len(batch_teams) < env.num_envs:
            batch_teams.append(batch_teams[0])
            batch_seeds.append(batch_seeds[0])
        obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
        done_mask = np.zeros(active, dtype=bool)
        for _ in range(max_steps):
            if done_mask.all():
                break
            act0 = challenger.act_only(obs0, device, deterministic=True, use_amp=use_amp)
            act1 = defender.act_only(obs1, device, deterministic=True, use_amp=use_amp)
            obs0, obs1, _, _, dones, outcomes = env.step(
                act0.cpu().numpy(), actions1=act1.cpu().numpy(), shaping=0.0, auto_reset=False
            )
            for k in range(active):
                if not done_mask[k] and dones[k]:
                    done_mask[k] = True
                    if outcomes[k] == "A":
                        wins += 1
                    elif outcomes[k] == "B":
                        losses += 1
                    else:
                        draws += 1
        for k in range(active):
            if not done_mask[k]:
                draws += 1
        idx += active
    total = max(1, wins + losses + draws)
    challenger.train()
    return {
        "win_rate": wins / total,
        "loss_rate": losses / total,
        "draw_rate": draws / total,
        "score": (wins + 0.5 * draws) / total,
        "games": total,
    }


def _elo_delta(score: float) -> float:
    s = min(0.999, max(0.001, float(score)))
    return -400.0 * math.log10(1.0 / s - 1.0)


def concat_obs(obs_list: list[ObsBatch]) -> ObsBatch:
    has_hist = all(o.history is not None and o.history_ids is not None for o in obs_list)
    return ObsBatch(
        global_feat=np.concatenate([o.global_feat for o in obs_list], axis=0),
        fighters=np.concatenate([o.fighters for o in obs_list], axis=0),
        fighter_ids=np.concatenate([o.fighter_ids for o in obs_list], axis=0),
        actions=np.concatenate([o.actions for o in obs_list], axis=0),
        move_ids=np.concatenate([o.move_ids for o in obs_list], axis=0),
        mask=np.concatenate([o.mask for o in obs_list], axis=0),
        need_action=np.concatenate([o.need_action for o in obs_list], axis=0),
        history=np.concatenate([o.history for o in obs_list if o.history is not None], axis=0) if has_hist else None,
        history_ids=np.concatenate([o.history_ids for o in obs_list if o.history_ids is not None], axis=0) if has_hist else None,
    )


def _pick_curriculum_action(c_obs: ObsBatch, k: int, bname: str) -> int:
    mask_k = c_obs.mask[k]
    legal = np.flatnonzero(mask_k)
    if len(legal) == 0:
        return 5
    is_switch_phase = c_obs.global_feat[k, 11] > 0.5
    if bname == "random":
        if is_switch_phase:
            return int(np.random.choice(legal))
        skills = legal[legal < 5]
        switches = legal[legal >= 7]
        r = np.random.rand()
        if len(skills) > 0 and r < 0.78:
            return int(np.random.choice(skills))
        if len(switches) > 0 and r < 0.90:
            return int(np.random.choice(switches))
        return int(np.random.choice(legal))

    # Fast AlphaDefect-feature heuristic/greedy bot (handles both skills and switches!)
    scores = np.full(mask_k.shape[0], -1e9, dtype=np.float32)
    for a_i in legal:
        f = c_obs.actions[k, a_i]
        if a_i < 5:
            scores[a_i] = f[15] * 2.0 + f[18] * 3.0 + f[29] * 0.6 + f[30] * 0.6 + f[31] * 0.5 + f[25] * 0.3
        elif a_i == 5:
            scores[a_i] = 0.8 if f[16] > 0.5 else -0.5
        elif a_i == 6:
            scores[a_i] = 0.9 if f[15] > 0.5 else -1.0
        else:
            # Switch candidate: offense factor f[13], defense vuln f[14], hp f[7], OHKO f[17], safe f[18]
            base_sw = (f[13] - 0.7 * f[14]) * 4.0 + 0.6 * f[7] + 1.5 * f[17] + 0.5 * f[18]
            scores[a_i] = base_sw if is_switch_phase else (base_sw - 1.6)
    return int(np.argmax(scores))


def _pick_curriculum_actions_batch(c_obs: ObsBatch, curr_bots: list[str]) -> np.ndarray:
    """Vectorized NumPy curriculum opponent policy (random / greedy / heuristic)."""
    n = len(curr_bots)
    if n == 0:
        return np.empty((0,), dtype=np.int64)
    A = c_obs.mask.shape[1]
    out = np.empty((n,), dtype=np.int64)
    # Fast vectorized greedy/heuristic scores for all envs at once
    f = c_obs.actions  # [n, A, 34]
    scores = np.full((n, A), -1e9, dtype=np.float32)
    is_sw = c_obs.global_feat[:, 11] > 0.5  # [n]
    # Skills 0..4
    s_end = min(5, A)
    scores[:, :s_end] = (
        f[:, :s_end, 15] * 2.0
        + f[:, :s_end, 18] * 3.0
        + f[:, :s_end, 29] * 0.6
        + f[:, :s_end, 30] * 0.6
        + f[:, :s_end, 31] * 0.5
        + f[:, :s_end, 25] * 0.3
    )
    if A > 5:
        scores[:, 5] = np.where(f[:, 5, 16] > 0.5, 0.8, -0.5)
    if A > 6:
        scores[:, 6] = np.where(f[:, 6, 15] > 0.5, 0.9, -1.0)
    if A > 7:
        base_sw = (
            (f[:, 7:, 13] - 0.7 * f[:, 7:, 14]) * 4.0
            + 0.6 * f[:, 7:, 7]
            + 1.5 * f[:, 7:, 17]
            + 0.5 * f[:, 7:, 18]
        )
        scores[:, 7:] = np.where(is_sw[:, None], base_sw, base_sw - 1.6)
    scores = np.where(c_obs.mask, scores, -1e9)
    greedy_acts = np.argmax(scores, axis=1)
    has_legal = c_obs.mask.any(axis=1)
    out[:] = np.where(has_legal, greedy_acts, 5)

    for k, bname in enumerate(curr_bots):
        if bname == "random":
            out[k] = _pick_curriculum_action(c_obs, k, "random")
    return out


def _compute_eval_combo(eval_dict: dict[str, dict[str, float]], include_teacher: bool) -> float:
    if include_teacher and "teacher" in eval_dict:
        return (
            0.45 * eval_dict.get("teacher", {}).get("score", 0.0)
            + 0.35 * eval_dict.get("heuristic", {}).get("score", 0.0)
            + 0.15 * eval_dict.get("greedy", {}).get("score", 0.0)
            + 0.05 * eval_dict.get("random", {}).get("score", 0.0)
        )
    return (
        0.50 * eval_dict.get("heuristic", {}).get("score", 0.0)
        + 0.35 * eval_dict.get("greedy", {}).get("score", 0.0)
        + 0.15 * eval_dict.get("random", {}).get("score", 0.0)
    )


def _format_eval_str(eval_dict: dict[str, dict[str, float]]) -> str:
    ev_rand = eval_dict["random"]
    ev_greed = eval_dict["greedy"]
    ev_heur = eval_dict["heuristic"]
    teacher_str = ""
    if "teacher" in eval_dict:
        ev_teach = eval_dict["teacher"]
        teacher_str = (
            f" vsTeach={ev_teach['score']*100:5.1f}% "
            f"(W{ev_teach['win_rate']*100:.0f}/D{ev_teach['draw_rate']*100:.0f}/L{ev_teach['loss_rate']*100:.0f})"
        )
    sparring_str = ""
    if "sparring" in eval_dict:
        ev_sp = eval_dict["sparring"]
        sparring_str = (
            f" vsSpar={ev_sp['score']*100:5.1f}% "
            f"(W{ev_sp['win_rate']*100:.0f}/D{ev_sp['draw_rate']*100:.0f}/L{ev_sp['loss_rate']*100:.0f})"
        )
    return (
        f"vsRand={ev_rand['score']*100:5.1f}% vsGreedy={ev_greed['score']*100:5.1f}% "
        f"vsHeur={ev_heur['score']*100:5.1f}% "
        f"(W{ev_heur['win_rate']*100:.0f}/D{ev_heur['draw_rate']*100:.0f}/L{ev_heur['loss_rate']*100:.0f})"
        f"{teacher_str}{sparring_str}"
    )


def _build_env_sparring_rates(
    mix: dict,
    pool_mode: str,
    sparring_rate: float,
    has_sparring: bool,
) -> list[float]:
    """Assign per-env Side-B sparring injection rates.

    Symmetric self-play envs (`sp_indices`) are ALWAYS forced to 0.0 (strict Core vs Core)
    so PPO never trains on piloting sparring-only monsters; asymmetric envs (teacher/peak_script/
    PFSP/heuristic where PPO trains on Side A only) inject sparring opponents at `sparring_rate`.
    """
    B = int(mix["B"])
    rate = max(0.0, min(1.0, float(sparring_rate)))
    if pool_mode != "core_vs_sparring" or rate <= 0.0 or not has_sparring:
        return [0.0] * B
    sp_set = set(int(i) for i in mix["sp_indices"])
    return [0.0 if i in sp_set else rate for i in range(B)]


def _build_env_mix(
    num_workers: int,
    epw: int,
    n_t_total: int,
    n_td1_total: int,
    n_pk_total: int,
    *,
    pure_selfplay: bool = False,
    sp_frac: float = 0.70,
) -> dict:
    B = num_workers * epw
    n_t_tot = 0 if pure_selfplay else max(0, min(B, int(n_t_total)))
    n_td1_tot = 0 if pure_selfplay else max(0, min(B - n_t_tot, int(n_td1_total)))
    n_pk_tot = 0 if pure_selfplay else max(0, min(B - n_t_tot - n_td1_tot, int(n_pk_total)))
    use_node_teacher = (n_t_tot + n_td1_tot + n_pk_tot) > 0

    sp_indices: list[int] = []
    pfsp_indices: list[int] = []
    fast_curr_indices: list[int] = []
    fast_curr_bots: list[str] = []
    node_bot1: list[str] = ["random"] * B
    node_bot_mask = np.zeros(B, dtype=np.bool_)

    if pure_selfplay:
        frac = max(0.0, min(1.0, float(sp_frac)))
        # Group SP contiguously on workers 0..sp_workers-1 and PFSP on sp_workers..num_workers-1:
        #   1. `obs1[:n_sp]`, `orc1[:n_sp]`, and `obs1[n_sp:]` become O(1) zero-copy NumPy views!
        #   2. PFSP workers skip encoding AND transmitting the entire `oracleObs1` block over the pipe!
        n_sp_w = max(1, min(num_workers, int(round(num_workers * frac)))) if frac > 0.0 else 0
        n_sp_tot = n_sp_w * epw
        sp_indices = list(range(0, n_sp_tot))
        pfsp_indices = list(range(n_sp_tot, B))
    elif use_node_teacher:
        # Load-balanced disjoint placement: assign heavy 2-ply `teacher` (weight 2.2) first,
        # then 1-ply `teacher_d1` (weight 1.0) onto the least-loaded workers so workers don't
        # stack both 2-ply and 1-ply serially when `num_workers > n_t_tot`.
        w_t = [0] * num_workers
        w_td1 = [0] * num_workers
        w_pk = [0] * num_workers
        w_used = [0] * num_workers
        w_load = [0.0] * num_workers

        def _assign_bot(count: int, bucket: list[int], cost: float) -> None:
            for _ in range(count):
                best_w = -1
                best_key = (1e18, 1e18, 1e18)
                for w in range(num_workers):
                    if w_used[w] >= epw:
                        continue
                    key = (w_load[w], w_used[w], w)
                    if key < best_key:
                        best_key = key
                        best_w = w
                if best_w < 0:
                    break
                bucket[best_w] += 1
                w_used[best_w] += 1
                w_load[best_w] += cost

        _assign_bot(n_t_tot, w_t, 2.2)
        _assign_bot(n_td1_tot, w_td1, 1.0)
        _assign_bot(n_pk_tot, w_pk, 0.25)

        for w in range(num_workers):
            base = w * epw
            pos = 0
            rem_w = epw - w_used[w]
            sp_w = max(1, int(round(rem_w * 0.62))) if rem_w >= 2 else rem_w
            pfsp_w = max(0, int(round(rem_w * 0.30)))
            if sp_w + pfsp_w > rem_w:
                pfsp_w = max(0, rem_w - sp_w)
            for _ in range(sp_w):
                sp_indices.append(base + pos)
                pos += 1
            for _ in range(pfsp_w):
                pfsp_indices.append(base + pos)
                pos += 1
            for _ in range(w_t[w]):
                idx = base + pos
                node_bot1[idx] = "teacher"
                node_bot_mask[idx] = True
                pos += 1
            for _ in range(w_td1[w]):
                idx = base + pos
                node_bot1[idx] = "teacher_d1"
                node_bot_mask[idx] = True
                pos += 1
            for _ in range(w_pk[w]):
                idx = base + pos
                node_bot1[idx] = "peak_script"
                node_bot_mask[idx] = True
                pos += 1
            while pos < epw:
                idx = base + pos
                bname = "heuristic" if (w + pos) % 3 == 0 else ("peak_script" if (w + pos) % 3 == 1 else "greedy")
                if bname == "peak_script":
                    node_bot1[idx] = "peak_script"
                    node_bot_mask[idx] = True
                else:
                    fast_curr_indices.append(idx)
                    fast_curr_bots.append(bname)
                pos += 1
    else:
        n_sp_leg = int(B * 0.50)
        n_pfsp_end_leg = int(B * 0.80)
        sp_indices = list(range(0, n_sp_leg))
        pfsp_indices = list(range(n_sp_leg, n_pfsp_end_leg))
        fast_curr_indices = list(range(n_pfsp_end_leg, B))
        fast_curr_bots = [
            "heuristic" if i % 3 == 0 else ("greedy" if i % 3 == 1 else "random")
            for i in range(len(fast_curr_indices))
        ]

    return {
        "B": B,
        "sp_indices": sp_indices,
        "sp_idx_arr": np.asarray(sp_indices, dtype=np.intp),
        "n_sp": len(sp_indices),
        "pfsp_indices": pfsp_indices,
        "pfsp_idx_arr": np.asarray(pfsp_indices, dtype=np.intp),
        "fast_curr_indices": fast_curr_indices,
        "fast_curr_idx_arr": np.asarray(fast_curr_indices, dtype=np.intp),
        "fast_curr_bots": fast_curr_bots,
        "node_bot1": node_bot1,
        "node_bot_mask": node_bot_mask,
        "has_node_bots": bool(node_bot_mask.any()),
        "n_teacher": n_t_tot,
        "n_teacher_d1": n_td1_tot,
        "n_node_other": int(node_bot_mask.sum()) - (n_t_tot + n_td1_tot),
    }


def run_eval_only_worker(args: argparse.Namespace) -> None:
    """Isolated CPU evaluation worker spawned by --async-eval so GPU training never stalls."""
    t0 = time.perf_counter()
    torch.set_num_threads(min(4, max(1, os.cpu_count() or 4)))
    device = torch.device("cpu")
    ckpt_path = Path(args.eval_only_ckpt)
    model, meta = load_checkpoint(ckpt_path, device)
    model.eval()
    team_size = args.team_size
    eval_episodes = args.eval_episodes if args.eval_episodes > 0 else (98 if team_size == 1 else 48)
    eval_workers = max(1, int(args.eval_workers))
    with SeerVecEnv(
        num_workers=eval_workers,
        envs_per_worker=4,
        team_size=team_size,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=args.build_profile,
        obs_mode=args.obs_mode,
        obs_style=args.obs_style,
        lead_1v1=args.lead_1v1,
        lead_1v1_max_rounds=args.lead_1v1_max_rounds,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
        sparring_max=args.sparring_max,
    ) as eval_env:
        if args.pure_selfplay:
            eval_dict = {}
            opp_path = Path(args.eval_opp_ckpt) if args.eval_opp_ckpt else None
            if opp_path is not None and opp_path.exists():
                opp_model, _ = load_checkpoint(opp_path, device)
                eval_dict["vs_best"] = evaluate_vs_model(model, opp_model, eval_env, device, episodes=eval_episodes, seed=202612)
                combo = float(eval_dict["vs_best"]["score"])
            else:
                eval_dict["vs_best"] = {"win_rate": 1.0, "loss_rate": 0.0, "draw_rate": 0.0, "score": 1.0, "games": 0}
                combo = 1.0
        else:
            ev_rand = evaluate_vs_bot(model, eval_env, device, "random", episodes=eval_episodes)
            ev_greed = evaluate_vs_bot(model, eval_env, device, "greedy", episodes=eval_episodes)
            ev_heur = evaluate_vs_bot(model, eval_env, device, "heuristic", episodes=eval_episodes)
            eval_dict = {
                "random": ev_rand,
                "greedy": ev_greed,
                "heuristic": ev_heur,
            }
            if args.eval_teacher > 0:
                eval_dict["teacher"] = evaluate_vs_bot(model, eval_env, device, "teacher", episodes=args.eval_teacher)
            if args.eval_sparring > 0 and len(eval_env.sparring_indices) > 0:
                eval_dict["sparring"] = evaluate_vs_bot(
                    model,
                    eval_env,
                    device,
                    args.eval_sparring_bot,
                    episodes=args.eval_sparring,
                    core_only=True,
                    opp_sparring_rate=1.0,
                    sparring_max=args.sparring_max,
                )
            combo = _compute_eval_combo(eval_dict, include_teacher=(args.eval_teacher > 0))
    payload = {
        "update": int(meta.get("update", 0)),
        "total_steps": int(meta.get("total_steps", 0)),
        "total_games": int(meta.get("total_games", 0)),
        "ckpt": str(ckpt_path),
        "eval": eval_dict,
        "combo": float(combo),
        "pure_selfplay": bool(args.pure_selfplay),
        "elapsed_s": round(time.perf_counter() - t0, 2),
    }
    if args.eval_result_json:
        out_path = Path(args.eval_result_json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
        tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_path, out_path)
    else:
        print(json.dumps(payload, ensure_ascii=False), flush=True)


def train(args: argparse.Namespace) -> None:
    if args.eval_only_ckpt:
        run_eval_only_worker(args)
        return

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_amp = False
    if device.type == "cuda":
        torch.set_float32_matmul_precision("high")
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        use_amp = (not args.no_amp) and torch.cuda.is_bf16_supported()
    print(
        f"[seer-rl] device={device}"
        + (f" ({torch.cuda.get_device_name(0)}, amp_bf16={use_amp}, tf32=True)" if device.type == "cuda" else "")
    )

    ckpt_dir = Path(args.save_dir)
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    team_size = args.team_size
    rollout_steps = args.rollout_steps if args.rollout_steps is not None else (64 if team_size > 1 else 32)
    gamma = args.gamma if args.gamma is not None else (0.995 if team_size > 1 else 0.99)
    gae_lambda = args.gae_lambda if args.gae_lambda is not None else (0.97 if team_size > 1 else 0.95)
    shaping_start = (
        args.shaping
        if args.shaping is not None
        else (0.0 if args.pure_selfplay else (0.6 if team_size > 1 else 0.3))
    )
    shaping_end_frac = 0.0 if shaping_start == 0.0 else max(0.0, min(1.0, args.shaping_end_frac))
    eval_episodes = args.eval_episodes if args.eval_episodes > 0 else (98 if team_size == 1 else 48)
    use_double_buffer = bool(args.double_buffer and args.workers >= 4)
    use_priv_critic = bool(args.privileged_critic and args.obs_mode == "live")
    if args.privileged_critic and args.obs_mode != "live":
        print("[seer-rl] Note: --privileged-critic ignored because --obs-mode is already full/oracle", flush=True)
    grad_accum = max(1, int(args.grad_accum))
    ema_decay = max(0.0, min(0.99999, float(args.ema_decay)))
    live_val_distill = max(0.0, min(1.0, float(args.live_val_distill)))

    worker_splits = (
        [args.workers // 2, args.workers - (args.workers // 2)]
        if use_double_buffer
        else [args.workers]
    )
    envs: list[SeerVecEnv] = []
    eval_env: SeerVecEnv | None = None
    eval_proc: subprocess.Popen | None = None
    eval_pending_info: dict | None = None

    try:
        for w_cnt in worker_splits:
            envs.append(
                SeerVecEnv(
                    num_workers=w_cnt,
                    envs_per_worker=args.envs_per_worker,
                    team_size=team_size,
                    rule_mode=args.rule_mode,
                    build_mode=args.build_mode,
                    build_profile=args.build_profile,
                    obs_mode=args.obs_mode,
                    obs_style=args.obs_style,
                    lead_1v1=args.lead_1v1,
                    lead_1v1_max_rounds=args.lead_1v1_max_rounds,
                    pool_mode=args.pool_mode,
                    pool_file=args.pool_file,
                    sparring_rate=0.0,
                    sparring_max=args.sparring_max,
                    focus_ids=(args.focus_ids or None),
                    focus_rate=float(args.focus_rate),
                    focus_max=int(args.focus_max),
                    privileged_obs=use_priv_critic,
                    fp16_obs=bool(args.fp16_obs and use_amp and device.type == "cuda"),
                )
            )
        if not args.async_eval:
            eval_env = SeerVecEnv(
                num_workers=min(8, args.workers),
                envs_per_worker=8,
                team_size=team_size,
                rule_mode=args.rule_mode,
                build_mode=args.build_mode,
                build_profile=args.build_profile,
                obs_mode=args.obs_mode,
                obs_style=args.obs_style,
                lead_1v1=args.lead_1v1,
                lead_1v1_max_rounds=args.lead_1v1_max_rounds,
                pool_mode=args.pool_mode,
                pool_file=args.pool_file,
                sparring_rate=0.0,
                sparring_max=args.sparring_max,
            )

        env0 = envs[0]
        total_B = sum(e.num_envs for e in envs)
        core_names = [env0.roster[i]["name"] for i in env0.core_indices]
        spar_names = [env0.roster[i]["name"] for i in env0.sparring_indices]
        print(
            f"[seer-rl] mode={team_size}v{team_size} | pool={args.pool_mode} "
            f"(core={len(core_names)}, sparring={len(spar_names)}{spar_names if spar_names else ''}, "
            f"sparring_rate={args.sparring_rate:.2f}, sparring_max={args.sparring_max})"
        )
        print(f"[seer-rl] roster={len(env0.roster)} pets: {[r['name'] for r in env0.roster]}")
        print(
            f"[seer-rl] total_envs={total_B} ({args.workers} workers x {args.envs_per_worker} envs, "
            f"double_buf={use_double_buffer}, async_eval={args.async_eval}) | "
            f"dims={env0.dims} | rollout={rollout_steps} grad_accum={grad_accum} gamma={gamma} gae={gae_lambda} "
            f"pbrs={shaping_start}->0.0@{int(shaping_end_frac*100)}% | "
            f"lr={args.lr:g}({'const' if args.const_lr else 'lin'}) "
            f"ent_coef={args.ent_coef:g}({'const' if args.const_ent else 'lin'}) | "
            f"priv_critic={use_priv_critic}(distill={live_val_distill:.2f}) ema={ema_decay}"
        )

        dims = env0.dims
        res_model = None
        res_meta: dict = {}
        if args.resume:
            res_model, res_meta = load_checkpoint(args.resume, device)

        nhead = args.nhead
        if nhead is None:
            if res_model is not None and res_model.config.get("d_model") == args.d_model:
                nhead = int(res_model.config.get("nhead", 8))
            else:
                nhead = 8 if args.d_model % 8 == 0 else 4
        if args.ff_mult is not None:
            dim_ff = args.d_model * args.ff_mult
        elif res_model is not None and res_model.config.get("d_model") == args.d_model:
            dim_ff = int(res_model.config.get("dim_feedforward", args.d_model * 4))
        else:
            dim_ff = args.d_model * 4

        use_v8_heads = bool(args.use_v8_heads or (res_model is not None and res_model.use_v8_heads))
        model = SeerEntityTransformer(
            global_dim=dims["global"],
            fighter_dim=dims["fighter"],
            action_dim=dims["action"],
            monster_vocab_size=env0.monster_vocab_size,
            move_vocab_size=env0.move_vocab_size,
            d_model=args.d_model,
            nhead=nhead,
            num_layers=args.layers,
            dim_feedforward=dim_ff,
            use_history=bool(dims.get("history_len", 0) > 0),
            history_len=int(dims.get("history_len", 6)),
            history_dim=int(dims.get("history", 20)),
            use_v8_heads=use_v8_heads,
        ).to(device)
        n_opp_models = max(1, int(args.league_opps))
        opp_models = [SeerEntityTransformer(**model.config).to(device) for _ in range(n_opp_models)]
        for om in opp_models:
            om.eval()

        n_params = sum(p.numel() for p in model.parameters())
        print(
            f"[seer-rl] Entity Transformer params: {n_params:,} "
            f"(d={args.d_model}, L={args.layers}, h={nhead}, ff={dim_ff})"
        )

        start_update = 1
        best_score = -1.0
        total_steps = 0
        total_games = 0
        selfplay_elo = 1000.0
        if args.resume:
            assert res_model is not None
            adapted = load_state_dict_compat(model, res_model.state_dict(), src_meta=res_meta, dst_meta=env0.info)
            if adapted:
                print(f"[seer-rl] Adapted checkpoint tensors: {', '.join(adapted)}", flush=True)
            if not args.reset_update:
                start_update = int(res_meta.get("update", 0)) + 1
                total_steps = int(res_meta.get("total_steps", 0))
                if not args.reset_games:
                    total_games = int(res_meta.get("total_games", 0))
                selfplay_elo = float(res_meta.get("selfplay_elo", 1000.0))
                ev_prev = res_meta.get("eval", {})
                if ev_prev and not args.pure_selfplay:
                    best_score = _compute_eval_combo(ev_prev, include_teacher=(args.eval_teacher > 0))
            print(
                f"[seer-rl] Resumed from {args.resume} at update={start_update - 1} "
                f"(steps={total_steps:,}, games={total_games:,}, prev_best={best_score*100:.1f}%, "
                f"kl_coef={args.kl_coef}, rnad_eta={args.rnad_eta}, kl_refresh={args.kl_refresh_every})",
                flush=True,
            )

        anchor_model = None
        if args.kl_coef > 0.0 or args.rnad_eta > 0.0:
            anchor_model = SeerEntityTransformer(**model.config).to(device)
            anchor_model.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
            anchor_model.eval()
            for p_anc in anchor_model.parameters():
                p_anc.requires_grad_(False)

        try:
            optimizer = torch.optim.AdamW(
                model.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4, fused=(device.type == "cuda")
            )
        except TypeError:
            optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4)

        suffix = f"_{team_size}v{team_size}" if team_size > 1 else ""

        priv_critic: SeerEntityTransformer | None = None
        critic_optimizer: torch.optim.Optimizer | None = None
        if use_priv_critic:
            priv_critic = SeerEntityTransformer(**model.config).to(device)
            priv_resume_path = ckpt_dir / f"priv_critic_latest{suffix}.pt"
            if args.resume and not args.reset_update and priv_resume_path.exists():
                pc_loaded, pc_meta = load_checkpoint(priv_resume_path, device)
                load_state_dict_compat(priv_critic, pc_loaded.state_dict(), src_meta=pc_meta, dst_meta=env0.info)
                print(f"[seer-rl] Resumed Privileged Critic from {priv_resume_path}", flush=True)
            else:
                priv_critic.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
                print("[seer-rl] Initialized Privileged Critic (oracle obs) from Actor weights", flush=True)
            try:
                critic_optimizer = torch.optim.AdamW(
                    priv_critic.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4, fused=(device.type == "cuda")
                )
            except TypeError:
                critic_optimizer = torch.optim.AdamW(
                    priv_critic.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4
                )

        ema_model: SeerEntityTransformer | None = None
        if ema_decay > 0.0:
            ema_model = SeerEntityTransformer(**model.config).to(device)
            ema_resume_path = ckpt_dir / f"ema_latest{suffix}.pt"
            if args.resume and not args.reset_update and ema_resume_path.exists():
                em_loaded, em_meta = load_checkpoint(ema_resume_path, device)
                load_state_dict_compat(ema_model, em_loaded.state_dict(), src_meta=em_meta, dst_meta=env0.info)
                print(f"[seer-rl] Resumed EMA weights (decay={ema_decay}) from {ema_resume_path}", flush=True)
            else:
                ema_model.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
                print(f"[seer-rl] Initialized step-level EMA (decay={ema_decay}) from Actor weights", flush=True)
            ema_model.eval()
            for p_ema in ema_model.parameters():
                p_ema.requires_grad_(False)

        league = LeaguePool(max_recent=args.league_max_recent, max_pinned=args.league_max_pinned)
        seeded_milestones: list[str] = []
        if args.resume and not args.reset_update:
            for ms_path in sorted(ckpt_dir.glob(f"upd*{suffix}.pt")):
                try:
                    ms_loaded, ms_meta = load_checkpoint(ms_path, torch.device("cpu"))
                    ms_upd = int(ms_meta.get("update", -1))
                    if 0 < ms_upd < start_update - 1:
                        ms_tmp = SeerEntityTransformer(**model.config)
                        load_state_dict_compat(ms_tmp, ms_loaded.state_dict(), src_meta=ms_meta, dst_meta=env0.info)
                        league.add(ms_tmp.state_dict(), pinned=True, tag=f"upd{ms_upd}")
                        seeded_milestones.append(ms_path.name)
                except Exception as exc:
                    print(f"[seer-rl] Warning: skipped seeding league milestone {ms_path.name}: {exc}", flush=True)
        league.add(model.state_dict(), pinned=True, tag=f"upd{start_update - 1}" if args.resume and not args.reset_update else "init")
        if seeded_milestones:
            print(f"[seer-rl] PFSP League warm-started with {len(seeded_milestones)} prior milestone(s): {seeded_milestones}", flush=True)
        print(
            f"[seer-rl] PFSP League: max_pinned={args.league_max_pinned} (pin_every={args.league_pin_every}), "
            f"max_recent={args.league_max_recent} (snap_every={args.snapshot_interval}), "
            f"active_opps={n_opp_models}",
            flush=True,
        )

        epw = args.envs_per_worker
        tot_w = sum(e.num_workers for e in envs)
        t_all = args.teacher_total if args.teacher_total >= 0 else max(0, args.teacher_per_worker) * tot_w
        td1_all = args.teacher_d1_total if args.teacher_d1_total >= 0 else max(0, args.teacher_d1_per_worker) * tot_w
        pk_all = args.peak_script_total if args.peak_script_total >= 0 else max(0, args.peak_script_per_worker) * tot_w

        def _split_count(total_cnt: int) -> list[int]:
            if len(envs) == 1:
                return [total_cnt]
            out: list[int] = []
            rem = total_cnt
            rem_w = tot_w
            for idx_e, e in enumerate(envs):
                if idx_e == len(envs) - 1:
                    out.append(rem)
                else:
                    share = int(round(rem * e.num_workers / max(1, rem_w)))
                    out.append(share)
                    rem -= share
                    rem_w -= e.num_workers
            return out

        t_splits = _split_count(t_all)
        td1_splits = _split_count(td1_all)
        pk_splits = _split_count(pk_all)

        mixes = [
            _build_env_mix(
                e.num_workers, epw, nt, ntd1, npk,
                pure_selfplay=bool(args.pure_selfplay),
                sp_frac=float(args.sp_frac),
            )
            for e, nt, ntd1, npk in zip(envs, t_splits, td1_splits, pk_splits)
        ]
        has_sparring = len(env0.sparring_indices) > 0
        tot_spar_envs = 0
        for e, m in zip(envs, mixes):
            rates = _build_env_sparring_rates(m, args.pool_mode, args.sparring_rate, has_sparring)
            tot_spar_envs += sum(1 for r in rates if r > 0.0)
            sp_set_e = set(int(i) for i in m["sp_indices"])
            orc1_mask_e = [1 if i in sp_set_e else 0 for i in range(int(m["B"]))] if use_priv_critic else None
            e.set_pool_config(
                env_sparring_rates=rates,
                env_orc1_mask=orc1_mask_e,
                pool_mode=args.pool_mode,
                sparring_max=args.sparring_max,
            )
        if tot_spar_envs > 0:
            print(
                f"[seer-rl] Core vs Sparring active: {tot_spar_envs}/{total_B} non-SP envs inject "
                f"1..{args.sparring_max} sparring pet(s) on Side B at rate={args.sparring_rate:.2f} "
                f"(SP envs strictly Core vs Core)",
                flush=True,
            )
        if args.pure_selfplay:
            tot_sp = sum(len(m["sp_indices"]) for m in mixes)
            tot_pfsp = sum(len(m["pfsp_indices"]) for m in mixes)
            print(
                f"[seer-rl] PURE SELF-PLAY ({total_B} envs, obs_style={args.obs_style}, lead_1v1={args.lead_1v1}, "
                f"v8_heads={use_v8_heads}, rnad_eta={args.rnad_eta}, target_ent={args.target_ent}, target_games={args.target_games:,}): "
                f"SP={tot_sp} ({tot_sp/total_B*100:.1f}%), PFSP={tot_pfsp} ({tot_pfsp/total_B*100:.1f}%), bots=0",
                flush=True,
            )
        elif (t_all + td1_all + pk_all) > 0:
            tot_sp = sum(len(m["sp_indices"]) for m in mixes)
            tot_pfsp = sum(len(m["pfsp_indices"]) for m in mixes)
            tot_t = sum(m["n_teacher"] for m in mixes)
            tot_td1 = sum(m["n_teacher_d1"] for m in mixes)
            tot_other = sum(m["n_node_other"] for m in mixes)
            tot_fast = sum(len(m["fast_curr_indices"]) for m in mixes)
            print(
                f"[seer-rl] Striped opponent mix ({total_B} envs): "
                f"SP={tot_sp} ({tot_sp/total_B*100:.1f}%), "
                f"PFSP={tot_pfsp} ({tot_pfsp/total_B*100:.1f}%), "
                f"teacher={tot_t} ({tot_t/total_B*100:.1f}%), "
                f"teacher_d1={tot_td1} ({tot_td1/total_B*100:.1f}%), "
                f"node_other={tot_other}, fast_curr={tot_fast}",
                flush=True,
            )

        use_async_rollout = bool(args.async_rollout and device.type == "cuda")
        critic_epochs = (
            min(args.ppo_epochs, max(1, int(args.critic_epochs)))
            if int(args.critic_epochs) > 0
            else int(args.ppo_epochs)
        )
        rollout_model: SeerEntityTransformer = model
        rollout_priv_critic: SeerEntityTransformer | None = priv_critic
        r_model_params: list[torch.Tensor] = []
        m_params_for_rollout: list[torch.Tensor] = []
        r_model_bufs: list[torch.Tensor] = []
        m_bufs_for_rollout: list[torch.Tensor] = []
        r_priv_params: list[torch.Tensor] = []
        p_params_for_rollout: list[torch.Tensor] = []
        r_priv_bufs: list[torch.Tensor] = []
        p_bufs_for_rollout: list[torch.Tensor] = []
        if use_async_rollout:
            rollout_model = SeerEntityTransformer(**model.config).to(device)
            rollout_model.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
            rollout_model.eval()
            for p_r in rollout_model.parameters():
                p_r.requires_grad_(False)
            r_model_params = list(rollout_model.parameters())
            m_params_for_rollout = list(model.parameters())
            r_model_bufs = list(rollout_model.buffers())
            m_bufs_for_rollout = list(model.buffers())
            if use_priv_critic and priv_critic is not None:
                rollout_priv_critic = SeerEntityTransformer(**priv_critic.config).to(device)
                rollout_priv_critic.load_state_dict({k: v.detach().clone() for k, v in priv_critic.state_dict().items()})
                rollout_priv_critic.eval()
                for p_rp in rollout_priv_critic.parameters():
                    p_rp.requires_grad_(False)
                r_priv_params = list(rollout_priv_critic.parameters())
                p_params_for_rollout = list(priv_critic.parameters())
                r_priv_bufs = list(rollout_priv_critic.buffers())
                p_bufs_for_rollout = list(priv_critic.buffers())

        def _sync_rollout_weights() -> None:
            if not use_async_rollout:
                return
            with torch.no_grad():
                torch._foreach_copy_(r_model_params, m_params_for_rollout)
                for b_r, b_m in zip(r_model_bufs, m_bufs_for_rollout):
                    b_r.copy_(b_m)
                if r_priv_params:
                    torch._foreach_copy_(r_priv_params, p_params_for_rollout)
                    for b_r, b_p in zip(r_priv_bufs, p_bufs_for_rollout):
                        b_r.copy_(b_p)

        use_compile = (not args.no_compile) and can_torch_compile(device)
        rollout_bs_set = {m["B"] + m["n_sp"] for m in mixes}
        opp_bs_set = {
            len(m["pfsp_idx_arr"][i::n_opp_models])
            for m in mixes
            for i in range(n_opp_models)
            if len(m["pfsp_idx_arr"][i::n_opp_models]) > 0
        }
        if use_compile:
            compiled_parts: list[str] = []
            if use_async_rollout:
                if model.enable_compile(mode="default", static_batch_sizes={args.minibatch}):
                    compiled_parts.append(f"actor_train(B=[{args.minibatch}])")
                if rollout_model.enable_compile(mode="default", static_batch_sizes=rollout_bs_set):
                    compiled_parts.append(f"actor_roll(B={sorted(rollout_bs_set)})")
                if priv_critic is not None and priv_critic.enable_compile(
                    mode="default", static_batch_sizes={args.minibatch}, value_only=True
                ):
                    compiled_parts.append(f"priv_train(val,B=[{args.minibatch}])")
                if rollout_priv_critic is not None and rollout_priv_critic.enable_compile(
                    mode="default", static_batch_sizes=rollout_bs_set, value_only=True
                ):
                    compiled_parts.append(f"priv_roll(val,B={sorted(rollout_bs_set)})")
            else:
                if model.enable_compile(mode="default", static_batch_sizes={args.minibatch, *rollout_bs_set}):
                    compiled_parts.append(f"actor(B={sorted({args.minibatch, *rollout_bs_set})})")
                if priv_critic is not None:
                    if priv_critic.enable_compile(
                        mode="default", static_batch_sizes={args.minibatch, *rollout_bs_set}, value_only=True
                    ):
                        compiled_parts.append(f"priv_critic(val,B={sorted({args.minibatch, *rollout_bs_set})})")
            if anchor_model is not None:
                if anchor_model.enable_compile(mode="default", static_batch_sizes={args.minibatch}):
                    compiled_parts.append(f"anchor(B=[{args.minibatch}])")
            if opp_bs_set:
                opp_ok = 0
                for om in opp_models:
                    if om.enable_compile(mode="default", static_batch_sizes=opp_bs_set):
                        opp_ok += 1
                if opp_ok > 0:
                    compiled_parts.append(f"oppsx{opp_ok}(B={sorted(opp_bs_set)})")
            if compiled_parts:
                print(
                    f"[seer-rl] torch.compile enabled: {', '.join(compiled_parts)} "
                    f"(async_rollout={use_async_rollout}, critic_epochs={critic_epochs}/{args.ppo_epochs})",
                    flush=True,
                )
        elif use_async_rollout or critic_epochs != args.ppo_epochs:
            print(
                f"[seer-rl] pipeline config: async_rollout={use_async_rollout}, "
                f"critic_epochs={critic_epochs}/{args.ppo_epochs}",
                flush=True,
            )

        obs_states: list[tuple[ObsBatch, ObsBatch]] = []
        orc_states: list[tuple[ObsBatch, ObsBatch] | None] = []
        step_buf_rings: list[list[Any]] = []
        step_buf_slots: list[int] = []
        use_pin = (device.type == "cuda")
        for e in envs:
            if use_priv_critic:
                o0, o1, c0, c1 = e.reset_privileged()
                obs_states.append((o0, o1))
                orc_states.append((c0, c1))
                step_buf_rings.append([
                    e.alloc_step_buffers_privileged(pin_memory=use_pin),
                    e.alloc_step_buffers_privileged(pin_memory=use_pin),
                ])
            else:
                o0, o1 = e.reset()
                obs_states.append((o0, o1))
                orc_states.append(None)
                step_buf_rings.append([
                    e.alloc_step_buffers(pin_memory=use_pin),
                    e.alloc_step_buffers(pin_memory=use_pin),
                ])
            step_buf_slots.append(0)
        n_halves = len(envs)
        t_start = time.perf_counter()
        session_steps = 0

        # Pre-allocate persistent direct-to-GPU rollout observation buffers (eliminates CPU concat_obs + duplicate H2D!)
        T_cfg = rollout_steps
        half_cols = [m["B"] + m["n_sp"] for m in mixes]
        half_row_offs: list[int] = []
        _off_acc = 0
        for hc in half_cols:
            half_row_offs.append(_off_acc)
            _off_acc += T_cfg * hc
        total_rollout_rows = _off_acc
        rollout_obs_dtype = torch.float16 if (env0.fp16_obs and use_amp and device.type == "cuda") else torch.float32
        n_rollout_slots = 2 if use_async_rollout else 1
        gpu_obs_slots = [
            model.alloc_obs_buffers(
                total_rollout_rows,
                device,
                num_fighters=int(dims["num_fighters"]),
                num_actions=int(dims["num_actions"]),
                obs_dtype=rollout_obs_dtype,
            )
            for _ in range(n_rollout_slots)
        ]
        gpu_orc_slots: list[tuple[torch.Tensor, ...] | None] = [
            priv_critic.alloc_obs_buffers(
                total_rollout_rows,
                device,
                num_fighters=int(dims["num_fighters"]),
                num_actions=int(dims["num_actions"]),
                obs_dtype=rollout_obs_dtype,
            )
            if (use_priv_critic and priv_critic is not None)
            else None
            for _ in range(n_rollout_slots)
        ]
        buf_act_slots = [
            [torch.empty((T_cfg, cols), dtype=torch.long, device=device) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        buf_logp_slots = [
            [torch.empty((T_cfg, cols), dtype=torch.float32, device=device) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        buf_val_slots = [
            [torch.empty((T_cfg, cols), dtype=torch.float32, device=device) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        buf_rew_slots = [
            [np.zeros((T_cfg, cols), dtype=np.float32) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        buf_done_slots = [
            [np.zeros((T_cfg, cols), dtype=np.float32) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        buf_decided_slots = [
            [np.zeros((T_cfg, cols), dtype=np.float32) for cols in half_cols]
            for _ in range(n_rollout_slots)
        ]
        rollout_stream = torch.cuda.Stream(device=device) if use_async_rollout else None
        rollout_executor = ThreadPoolExecutor(max_workers=1) if use_async_rollout else None
        pending_rollout_fut: Future | None = None
        ema_params_cache = list(ema_model.parameters()) if ema_model is not None else []
        model_params_cache = list(model.parameters()) if ema_model is not None else []
        ema_bufs_cache = list(ema_model.buffers()) if ema_model is not None else []
        model_bufs_cache = list(model.buffers()) if ema_model is not None else []

        def _base_meta(upd: int, steps: int, eval_dict: dict | None = None) -> dict:
            m = {
                "update": upd,
                "total_steps": steps,
                "total_games": total_games,
                "selfplay_elo": round(selfplay_elo, 1),
                "team_size": team_size,
                "obs_style": args.obs_style,
                "lead_1v1": bool(args.lead_1v1),
                "pool_mode": args.pool_mode,
                "sparring_rate": float(args.sparring_rate),
                "core_ids": [int(env0.roster[i]["id"]) for i in env0.core_indices],
                "sparring_ids": [int(env0.roster[i]["id"]) for i in env0.sparring_indices],
                "roster": env0.roster,
                "monster_vocab": env0.info["monster_vocab"],
                "move_vocab": env0.info["move_vocab"],
            }
            if eval_dict is not None:
                m["eval"] = eval_dict
            return m

        def _poll_async_eval(wait: bool = False) -> None:
            nonlocal eval_proc, eval_pending_info, best_score, selfplay_elo
            if eval_proc is None:
                return
            rc = eval_proc.wait() if wait else eval_proc.poll()
            if rc is None:
                return
            info = eval_pending_info
            eval_proc = None
            eval_pending_info = None
            if info is None:
                return
            res_path = Path(info["res_path"])
            ckpt_path = Path(info["ckpt_path"])
            if rc != 0 or not res_path.exists():
                print(
                    f"[seer-rl] [async-eval upd {info['update']:4d}] FAILED (rc={rc})",
                    flush=True,
                )
                return
            try:
                res = json.loads(res_path.read_text(encoding="utf-8"))
                eval_dict = res["eval"]
                combo = float(res["combo"])
                ev_upd = int(res.get("update", info["update"]))
                ev_steps = int(res.get("total_steps", info["total_steps"]))
                ev_dt = float(res.get("elapsed_s", 0.0))
                if args.pure_selfplay:
                    vb = eval_dict.get("vs_best", {})
                    best_exists = (ckpt_dir / f"best{suffix}.pt").exists()
                    is_best = (not best_exists) or (combo > 0.52)
                    if is_best and best_exists and vb.get("games", 0) > 0:
                        selfplay_elo += _elo_delta(combo)
                    tag = f" *NEW BEST* (Elo={selfplay_elo:.0f})" if is_best else f" (Elo={selfplay_elo:.0f})"
                    print(
                        f"[async-eval upd {ev_upd:4d}] vsBest={combo*100:5.1f}% "
                        f"(W{vb.get('win_rate',0)*100:.0f}/D{vb.get('draw_rate',0)*100:.0f}/L{vb.get('loss_rate',0)*100:.0f}, "
                        f"g={vb.get('games',0)}) ({ev_dt:.1f}s){tag}",
                        flush=True,
                    )
                    if is_best:
                        best_score = combo
                        ev_model, _ = load_checkpoint(ckpt_path, torch.device("cpu"))
                        best_meta = _base_meta(ev_upd, ev_steps, eval_dict=eval_dict)
                        save_checkpoint(ckpt_dir / f"best{suffix}.pt", ev_model, best_meta)
                else:
                    is_best = combo > best_score
                    tag = " *NEW BEST*" if is_best else ""
                    print(
                        f"[async-eval upd {ev_upd:4d}] {_format_eval_str(eval_dict)} | "
                        f"combo={combo*100:5.1f}% ({ev_dt:.1f}s){tag}",
                        flush=True,
                    )
                    if is_best:
                        best_score = combo
                        ev_model, _ = load_checkpoint(ckpt_path, torch.device("cpu"))
                        best_meta = _base_meta(ev_upd, ev_steps, eval_dict=eval_dict)
                        save_checkpoint(ckpt_dir / f"best{suffix}.pt", ev_model, best_meta)
                        try:
                            export_onnx(ev_model, ckpt_dir / f"policy{suffix}.onnx", team_size=team_size)
                        except Exception as exc:
                            print(f"[seer-rl] Skipping ONNX export ({type(exc).__name__}: {exc})", flush=True)
            except Exception as exc:
                print(f"[seer-rl] [async-eval] Failed reading result: {exc}", flush=True)

        def _launch_async_eval(upd: int, steps: int, eval_model: SeerEntityTransformer) -> None:
            nonlocal eval_proc, eval_pending_info
            pending_ckpt = ckpt_dir / f"_eval_pending{suffix}.pt"
            pending_json = ckpt_dir / f"_eval_result{suffix}.json"
            if pending_json.exists():
                try:
                    pending_json.unlink()
                except OSError:
                    pass
            save_checkpoint(pending_ckpt, eval_model, _base_meta(upd, steps))
            cmd = [
                sys.executable,
                "-u",
                str(Path(__file__).resolve()),
                "--eval-only-ckpt", str(pending_ckpt),
                "--eval-result-json", str(pending_json),
                "--team-size", str(team_size),
                "--rule-mode", str(args.rule_mode),
                "--build-mode", str(args.build_mode),
                "--obs-mode", str(args.obs_mode),
                "--obs-style", str(args.obs_style),
                "--pool-mode", str(args.pool_mode),
                "--sparring-rate", str(args.sparring_rate),
                "--sparring-max", str(args.sparring_max),
                "--eval-episodes", str(eval_episodes),
                "--eval-teacher", str(args.eval_teacher),
                "--eval-sparring", str(args.eval_sparring),
                "--eval-sparring-bot", str(args.eval_sparring_bot),
                "--eval-workers", str(args.eval_workers),
            ]
            if args.lead_1v1:
                cmd.extend(["--lead-1v1", "--lead-1v1-max-rounds", str(args.lead_1v1_max_rounds)])
            if args.pure_selfplay:
                cmd.append("--pure-selfplay")
                best_p = ckpt_dir / f"best{suffix}.pt"
                if best_p.exists():
                    cmd.extend(["--eval-opp-ckpt", str(best_p)])
            if args.build_profile:
                cmd.extend(["--build-profile", str(args.build_profile)])
            if args.pool_file:
                cmd.extend(["--pool-file", str(args.pool_file)])
            eval_proc = subprocess.Popen(cmd, cwd=str(Path(__file__).resolve().parent))
            eval_pending_info = {
                "update": upd,
                "total_steps": steps,
                "ckpt_path": str(pending_ckpt),
                "res_path": str(pending_json),
            }

        def _shaping_for_update(upd_idx: int) -> float:
            prog = (upd_idx - 1) / max(1, args.updates)
            if shaping_end_frac > 0.0 and prog < shaping_end_frac:
                return shaping_start * (1.0 - prog / shaping_end_frac)
            return 0.0

        def _prepare_rollout_opps() -> tuple[list[int], list[list[np.ndarray]]]:
            snaps = league.sample_indices(n_opp_models)
            n_act_opps = len(snaps)
            for m_i, snap_idx in enumerate(snaps):
                opp_models[m_i].load_state_dict(league.get_snapshot(snap_idx))
            groups = [
                [m["pfsp_idx_arr"][i::n_act_opps] for i in range(n_act_opps)]
                for m in mixes
            ]
            return snaps, groups

        def _collect_rollout(
            slot: int,
            shaping_val: float,
            snaps: list[int],
            pfsp_groups_per_half: list[list[np.ndarray]],
            wait_event: Any | None = None,
        ) -> dict[str, Any]:
            T = rollout_steps
            slot_obs = gpu_obs_slots[slot]
            slot_orc = gpu_orc_slots[slot]
            slot_act = buf_act_slots[slot]
            slot_logp = buf_logp_slots[slot]
            slot_val = buf_val_slots[slot]
            slot_rew = buf_rew_slots[slot]
            slot_done = buf_done_slots[slot]
            slot_decided = buf_decided_slots[slot]
            pfsp_stats = [[0, 0, 0] for _ in range(len(snaps))]
            games_delta = 0

            def _record_step_result(
                h: int,
                step_t: int,
                obs0_next: ObsBatch,
                obs1_next: ObsBatch,
                r0: np.ndarray,
                r1: np.ndarray,
                dones: np.ndarray,
                outcomes: list[str | None],
                orc0_next: ObsBatch | None = None,
                orc1_next: ObsBatch | None = None,
            ) -> None:
                nonlocal games_delta
                games_delta += int(dones.sum())
                obs_states[h] = (obs0_next, obs1_next)
                if orc0_next is not None and orc1_next is not None:
                    orc_states[h] = (orc0_next, orc1_next)
                m = mixes[h]
                Bh = m["B"]
                slot_rew[h][step_t, :Bh] = r0
                slot_done[h][step_t, :Bh] = dones.astype(np.float32)
                if m["n_sp"] > 0:
                    sp_arr = m["sp_idx_arr"]
                    slot_rew[h][step_t, Bh:] = r1[sp_arr]
                    slot_done[h][step_t, Bh:] = dones[sp_arr].astype(np.float32)
                for m_i, grp in enumerate(pfsp_groups_per_half[h]):
                    if len(grp) == 0:
                        continue
                    st = pfsp_stats[m_i]
                    for k in grp.tolist():
                        if dones[k]:
                            if outcomes[k] == "A":
                                st[0] += 1
                            elif outcomes[k] == "B":
                                st[1] += 1
                            else:
                                st[2] += 1

            def _run_body() -> tuple[list[np.ndarray], Any | None]:
                if wait_event is not None and rollout_stream is not None:
                    rollout_stream.wait_event(wait_event)
                pending_handles: list = [None] * n_halves
                rollout_model.eval()
                if rollout_priv_critic is not None:
                    rollout_priv_critic.eval()
                with torch.no_grad():
                    for t in range(T):
                        for h in range(n_halves):
                            if pending_handles[h] is not None:
                                if use_priv_critic:
                                    o0_n, o1_n, c0_n, c1_n, r0_n, r1_n, d_n, out_n = envs[h].step_wait_privileged(pending_handles[h])
                                    _record_step_result(h, t - 1, o0_n, o1_n, r0_n, r1_n, d_n, out_n, c0_n, c1_n)
                                else:
                                    res_tuple = envs[h].step_wait(pending_handles[h])
                                    _record_step_result(h, t - 1, *res_tuple)
                                pending_handles[h] = None

                            obs0_h, obs1_h = obs_states[h]
                            m = mixes[h]
                            Bh = m["B"]
                            n_sp_h = m["n_sp"]
                            sp_arr = m["sp_idx_arr"]
                            slot_decided[h][t, :Bh] = obs0_h.need_action
                            if n_sp_h > 0:
                                slot_decided[h][t, Bh:] = obs1_h.need_action[sp_arr]

                            row_start = half_row_offs[h] + t * half_cols[h]
                            step_obs_t = rollout_model.copy_obs_pair_into(
                                obs0_h, obs1_h if n_sp_h > 0 else None, sp_arr if n_sp_h > 0 else None, slot_obs, row_start, device
                            )
                            act_all, logp_all, val_all, _ = rollout_model.act_tensors(
                                step_obs_t, deterministic=False, use_amp=use_amp, return_probs=False
                            )
                            if use_priv_critic and rollout_priv_critic is not None and slot_orc is not None:
                                orc_pair = orc_states[h]
                                assert orc_pair is not None
                                orc0_h, orc1_h = orc_pair
                                step_orc_t = rollout_priv_critic.copy_obs_pair_into(
                                    orc0_h, orc1_h if n_sp_h > 0 else None, sp_arr if n_sp_h > 0 else None, slot_orc, row_start, device
                                )
                                val_all = rollout_priv_critic.value_only_tensors(step_orc_t, use_amp=use_amp)
                            slot_act[h][t] = act_all
                            slot_logp[h][t] = logp_all
                            slot_val[h][t] = val_all

                            # Queue all PFSP opponent forwards on GPU before performing ONE single fused D2H sync!
                            pfsp_gpu_acts: list[tuple[np.ndarray, torch.Tensor]] = []
                            for m_i, grp in enumerate(pfsp_groups_per_half[h]):
                                if len(grp) == 0:
                                    continue
                                pfsp_obs = obs1_h.select(grp)
                                pfsp_act_t = opp_models[m_i].act_only(
                                    pfsp_obs, device, deterministic=False, use_amp=use_amp
                                )
                                pfsp_gpu_acts.append((grp, pfsp_act_t))

                            # Prepare CPU curriculum actions while GPU kernels are in flight
                            fast_curr_acts = (
                                _pick_curriculum_actions_batch(obs1_h.select(m["fast_curr_idx_arr"]), m["fast_curr_bots"])
                                if len(m["fast_curr_idx_arr"]) > 0
                                else None
                            )

                            if pfsp_gpu_acts:
                                fused_acts_np = torch.cat(
                                    [act_all] + [t_a for _, t_a in pfsp_gpu_acts], dim=0
                                ).cpu().numpy()
                            else:
                                fused_acts_np = act_all.cpu().numpy()

                            n_act_all = int(act_all.shape[0])
                            actions0 = fused_acts_np[:Bh]
                            actions1_arr = np.zeros(Bh, dtype=np.int64)
                            if n_sp_h > 0:
                                actions1_arr[sp_arr] = fused_acts_np[Bh:n_act_all]
                            off_pfsp = n_act_all
                            for grp, _ in pfsp_gpu_acts:
                                g_len = len(grp)
                                actions1_arr[grp] = fused_acts_np[off_pfsp : off_pfsp + g_len]
                                off_pfsp += g_len

                            if fast_curr_acts is not None:
                                actions1_arr[m["fast_curr_idx_arr"]] = fast_curr_acts

                            step_buf_slots[h] ^= 1
                            cur_out = step_buf_rings[h][step_buf_slots[h]]
                            step_fn = envs[h].step_async_privileged if use_priv_critic else envs[h].step_async
                            if m["has_node_bots"]:
                                node_mask = m["node_bot_mask"]
                                actions1_send: np.ndarray | list[int | None] = [
                                    None if node_mask[i] else int(actions1_arr[i]) for i in range(Bh)
                                ]
                                pending_handles[h] = step_fn(
                                    actions0, actions1=actions1_send, bot1=m["node_bot1"], shaping=shaping_val, gamma=gamma, out=cur_out
                                )
                            else:
                                pending_handles[h] = step_fn(
                                    actions0, actions1=actions1_arr, shaping=shaping_val, gamma=gamma, out=cur_out
                                )

                    for h in range(n_halves):
                        if pending_handles[h] is not None:
                            if use_priv_critic:
                                o0_n, o1_n, c0_n, c1_n, r0_n, r1_n, d_n, out_n = envs[h].step_wait_privileged(pending_handles[h])
                                _record_step_result(h, T - 1, o0_n, o1_n, r0_n, r1_n, d_n, out_n, c0_n, c1_n)
                            else:
                                res_tuple = envs[h].step_wait(pending_handles[h])
                                _record_step_result(h, T - 1, *res_tuple)
                            pending_handles[h] = None

                    next_vals: list[np.ndarray] = []
                    for h in range(n_halves):
                        m = mixes[h]
                        if use_priv_critic and rollout_priv_critic is not None:
                            orc_pair = orc_states[h]
                            assert orc_pair is not None
                            orc0_h, orc1_h = orc_pair
                            next_val_obs = (
                                concat_obs([orc0_h, orc1_h.select(m["sp_idx_arr"])])
                                if m["n_sp"] > 0
                                else orc0_h
                            )
                            nv_t = rollout_priv_critic.value_only(next_val_obs, device, use_amp=use_amp)
                        else:
                            obs0_h, obs1_h = obs_states[h]
                            next_val_obs = (
                                concat_obs([obs0_h, obs1_h.select(m["sp_idx_arr"])])
                                if m["n_sp"] > 0
                                else obs0_h
                            )
                            nv_t = rollout_model.value_only(next_val_obs, device, use_amp=use_amp)
                        next_vals.append(nv_t.cpu().numpy())

                ready_ev = None
                if rollout_stream is not None:
                    ready_ev = torch.cuda.Event()
                    ready_ev.record(rollout_stream)
                return next_vals, ready_ev

            if rollout_stream is not None:
                with torch.cuda.stream(rollout_stream):
                    next_vals, ready_ev = _run_body()
            else:
                next_vals, ready_ev = _run_body()
            return {
                "slot": slot,
                "snaps": snaps,
                "pfsp_stats": pfsp_stats,
                "games_delta": games_delta,
                "next_vals": next_vals,
                "ready_event": ready_ev,
            }

        cur_ent_coef = float(args.ent_coef)
        cur_slot = 0
        start_games_snapshot = int(total_games)
        focus_active_ids = [int(x) for x in env0.info.get("focus_ids", [])]
        focus_base_rate = float(args.focus_rate) if focus_active_ids else 0.0
        focus_games_budget = max(0, int(args.focus_games))
        cur_focus_rate = focus_base_rate
        focus_done_logged = False
        if focus_base_rate > 0.0:
            focus_names = [
                f"{env0.roster[i]['id']}:{env0.roster[i]['name']}"
                for i in env0.info.get("focus_indices", [])
            ]
            budget_txt = f"{focus_games_budget:,}g (80% steady + 20% linear anneal -> 0)" if focus_games_budget > 0 else "constant"
            print(
                f"[seer-rl] 6v6 Focus-Spirit Warmup active: rate={focus_base_rate:.2f}, max={args.focus_max}/team, "
                f"budget={budget_txt} | targets({len(focus_names)})={', '.join(focus_names)}",
                flush=True,
            )

        def _focus_rate_for_games(games_now: int) -> float:
            if focus_base_rate <= 0.0:
                return 0.0
            if focus_games_budget <= 0:
                return focus_base_rate
            elapsed_g = max(0, games_now - start_games_snapshot)
            if elapsed_g >= focus_games_budget:
                return 0.0
            anneal_start = int(focus_games_budget * 0.8)
            if elapsed_g <= anneal_start:
                return focus_base_rate
            rem_frac = (focus_games_budget - elapsed_g) / max(1, focus_games_budget - anneal_start)
            return max(0.0, focus_base_rate * rem_frac)

        for update in range(start_update, args.updates + 1):
            progress = (update - 1) / max(1, args.updates)
            frac = 1.0 - progress
            lr_now = float(args.lr) if args.const_lr else args.lr * (0.2 + 0.8 * frac)
            if args.target_ent > 0.0:
                ent_coef = cur_ent_coef
            else:
                ent_coef = float(args.ent_coef) if args.const_ent else args.ent_coef * (0.3 + 0.7 * frac)
            shaping_now = _shaping_for_update(update)
            for pg in optimizer.param_groups:
                pg["lr"] = lr_now
            if critic_optimizer is not None:
                for pg in critic_optimizer.param_groups:
                    pg["lr"] = lr_now

            T = rollout_steps
            if pending_rollout_fut is not None:
                batch = pending_rollout_fut.result()
                pending_rollout_fut = None
            else:
                _sync_rollout_weights()
                snaps_now, groups_now = _prepare_rollout_opps()
                w_ev = None
                if rollout_stream is not None:
                    w_ev = torch.cuda.Event()
                    w_ev.record(torch.cuda.current_stream(device))
                batch = _collect_rollout(cur_slot, shaping_now, snaps_now, groups_now, wait_event=w_ev)

            if batch["ready_event"] is not None:
                torch.cuda.current_stream(device).wait_event(batch["ready_event"])

            slot_cur = int(batch["slot"])
            gpu_obs_buf = gpu_obs_slots[slot_cur]
            gpu_orc_buf = gpu_orc_slots[slot_cur]
            buf_act_t = buf_act_slots[slot_cur]
            buf_logp_t = buf_logp_slots[slot_cur]
            buf_val_t = buf_val_slots[slot_cur]
            buf_rew = buf_rew_slots[slot_cur]
            buf_done = buf_done_slots[slot_cur]
            buf_decided = buf_decided_slots[slot_cur]
            next_val_list: list[np.ndarray] = batch["next_vals"]

            total_games += int(batch["games_delta"])
            total_steps += T * total_B
            session_steps += T * total_B
            for m_i, snap_idx in enumerate(batch["snaps"]):
                w_cnt, l_cnt, d_cnt = batch["pfsp_stats"][m_i]
                league.update_wr(snap_idx, w_cnt, l_cnt, d_cnt)

            # Safe sync point (all Node workers idle between rollouts): anneal 6v6 focus warmup rate if configured
            if focus_base_rate > 0.0 and focus_games_budget > 0 and cur_focus_rate > 0.0:
                next_focus_rate = _focus_rate_for_games(total_games)
                if (next_focus_rate == 0.0 and cur_focus_rate > 0.0) or abs(next_focus_rate - cur_focus_rate) >= 0.02:
                    for e in envs:
                        e.set_pool_config(focus_rate=next_focus_rate)
                    cur_focus_rate = next_focus_rate
                    if cur_focus_rate == 0.0 and not focus_done_logged:
                        focus_done_logged = True
                        print(
                            f"[seer-rl] 6v6 Focus-Spirit Warmup complete at +{total_games - start_games_snapshot:,}g "
                            f"(total={total_games:,}g) -> switched to uniform full-pool sampling (focus_rate=0.00)",
                            flush=True,
                        )

            will_stop_after_upd = (ckpt_dir / "EARLY_STOP").exists() or (
                args.target_games > 0 and total_games >= args.target_games
            )
            # Overlap next rollout (slot_cur ^ 1) concurrently with this PPO update once start_update warmed all graphs!
            if (
                use_async_rollout
                and rollout_executor is not None
                and rollout_stream is not None
                and update > start_update
                and update < args.updates
                and not will_stop_after_upd
            ):
                _sync_rollout_weights()
                snaps_next, groups_next = _prepare_rollout_opps()
                w_ev_next = torch.cuda.Event()
                w_ev_next.record(torch.cuda.current_stream(device))
                next_slot = slot_cur ^ 1
                pending_rollout_fut = rollout_executor.submit(
                    _collect_rollout,
                    next_slot,
                    _shaping_for_update(update + 1),
                    snaps_next,
                    groups_next,
                    w_ev_next,
                )
                cur_slot = next_slot

            flat_act = torch.cat([buf_act_t[h].reshape(-1) for h in range(n_halves)], dim=0)
            flat_logp = torch.cat([buf_logp_t[h].reshape(-1) for h in range(n_halves)], dim=0)
            N = int(flat_act.shape[0])

            # True R-NaD zero-sum reward transformation on symmetric self-play envs (`--rnad-eta > 0`)
            if args.rnad_eta > 0.0 and anchor_model is not None:
                eta = float(args.rnad_eta)
                reg_logp_act = torch.empty((N,), dtype=torch.float32, device=device)
                with torch.no_grad():
                    for start in range(0, N, args.minibatch):
                        en = min(N, start + args.minibatch)
                        mb_t = tuple(x[start:en] for x in gpu_obs_buf)
                        if use_amp and device.type == "cuda":
                            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                reg_logits, _ = anchor_model(*mb_t)
                        else:
                            reg_logits, _ = anchor_model(*mb_t)
                        reg_lp = torch.log_softmax(reg_logits.float(), dim=-1)
                        reg_logp_act[start:en] = reg_lp.gather(1, flat_act[start:en].unsqueeze(1)).squeeze(1)
                reg_lp_np = reg_logp_act.cpu().numpy()
                for h in range(n_halves):
                    m = mixes[h]
                    n_sp_h = m["n_sp"]
                    if n_sp_h <= 0:
                        continue
                    Bh = m["B"]
                    sp_arr = m["sp_idx_arr"]
                    hc = half_cols[h]
                    off_h = half_row_offs[h]
                    logp_h = buf_logp_t[h].cpu().numpy()
                    reg_h = reg_lp_np[off_h : off_h + T * hc].reshape(T, hc)
                    dec_h = buf_decided[h]
                    d0 = dec_h[:, sp_arr] * np.clip(logp_h[:, sp_arr] - reg_h[:, sp_arr], -6.0, 6.0)
                    d1 = dec_h[:, Bh:] * np.clip(logp_h[:, Bh:] - reg_h[:, Bh:], -6.0, 6.0)
                    buf_rew[h][:, sp_arr] += eta * (d1 - d0)
                    buf_rew[h][:, Bh:] += eta * (d0 - d1)

            adv_flat_list: list[np.ndarray] = []
            ret_flat_list: list[np.ndarray] = []
            for h in range(n_halves):
                m = mixes[h]
                next_val = next_val_list[h]
                buf_val = buf_val_t[h].cpu().numpy()
                adv_h = np.zeros_like(buf_rew[h])
                last_gae = np.zeros(m["B"] + m["n_sp"], dtype=np.float32)
                for t in reversed(range(T)):
                    non_term = 1.0 - buf_done[h][t]
                    nv = next_val if t == T - 1 else buf_val[t + 1]
                    delta = buf_rew[h][t] + gamma * nv * non_term - buf_val[t]
                    last_gae = delta + gamma * gae_lambda * non_term * last_gae
                    adv_h[t] = last_gae
                ret_h = adv_h + buf_val
                adv_flat_list.append(adv_h.reshape(-1))
                ret_flat_list.append(ret_h.reshape(-1))

            nb = device.type == "cuda"
            flat_adv = torch.from_numpy(np.concatenate(adv_flat_list, axis=0)).to(
                device=device, dtype=torch.float32, non_blocking=nb
            )
            flat_ret = torch.from_numpy(np.concatenate(ret_flat_list, axis=0)).to(
                device=device, dtype=torch.float32, non_blocking=nb
            )
            flat_decided = torch.from_numpy(
                np.concatenate([buf_decided[h].reshape(-1) for h in range(n_halves)], axis=0)
            ).to(device=device, dtype=torch.float32, non_blocking=nb)

            # Filter strictly to real decision steps (need_action == True) before KL anchor & PPO epochs:
            # mathematically identical to multiplying loss by mb_dec, while eliminating wasted GPU compute!
            valid_mask = flat_decided > 0.5
            valid_idx = torch.nonzero(valid_mask, as_tuple=False).squeeze(-1)
            has_valid = int(valid_idx.numel()) > 0
            if has_valid:
                adv_valid = flat_adv[valid_idx]
                adv_mean = adv_valid.mean()
                adv_std = adv_valid.std().clamp_min(1e-6)
                flat_adv = (flat_adv - adv_mean) / adv_std
            else:
                valid_idx = torch.arange(N, device=device)
            n_valid = int(valid_idx.numel())

            all_tensors = gpu_obs_buf
            all_orc_tensors = gpu_orc_buf

            # Precompute frozen KL anchor log-probs ONCE per update over valid decision steps only
            use_kl = anchor_model is not None and args.kl_coef > 0.0
            all_anc_logp: torch.Tensor | None = None
            if use_kl:
                assert anchor_model is not None
                all_anc_logp = torch.empty((N, int(dims["num_actions"])), dtype=torch.float32, device=device)
                with torch.no_grad():
                    for start in range(0, n_valid, args.minibatch):
                        chunk_idx = valid_idx[start : start + args.minibatch]
                        mb_t = tuple(x[chunk_idx] for x in all_tensors)
                        if use_amp and device.type == "cuda":
                            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                anc_logits, _ = anchor_model(*mb_t)
                        else:
                            anc_logits, _ = anchor_model(*mb_t)
                        all_anc_logp[chunk_idx] = torch.log_softmax(anc_logits, dim=-1)

            model.train()
            if priv_critic is not None:
                priv_critic.train()
            vf_loss_sum = torch.zeros((), device=device)
            pvf_loss_sum = torch.zeros((), device=device)
            ent_sum = torch.zeros((), device=device)
            kl_sum = torch.zeros((), device=device)
            mb_count = 0
            pvf_mb_count = 0
            cached_priv_val: torch.Tensor | None = (
                torch.empty((N,), dtype=torch.float32, device=device)
                if (
                    priv_critic is not None
                    and critic_optimizer is not None
                    and all_orc_tensors is not None
                    and critic_epochs < args.ppo_epochs
                    and live_val_distill > 0.0
                )
                else None
            )

            def _update_ema() -> None:
                if ema_model is None:
                    return
                with torch.no_grad():
                    torch._foreach_lerp_(ema_params_cache, model_params_cache, 1.0 - ema_decay)
                    for b_e, b_c in zip(ema_bufs_cache, model_bufs_cache):
                        b_e.copy_(b_c)

            for _epoch in range(args.ppo_epochs):
                run_critic_epoch = (
                    priv_critic is not None
                    and critic_optimizer is not None
                    and all_orc_tensors is not None
                    and _epoch < critic_epochs
                )
                perm = valid_idx[torch.randperm(n_valid, device=device)]
                starts = list(range(0, n_valid, args.minibatch))
                n_mbs = len(starts)
                optimizer.zero_grad(set_to_none=True)
                if run_critic_epoch and critic_optimizer is not None:
                    critic_optimizer.zero_grad(set_to_none=True)
                for mb_idx, start in enumerate(starts):
                    mb = perm[start : start + args.minibatch]
                    mb_tensors = tuple(x[mb] for x in all_tensors)
                    mb_ret = flat_ret[mb]
                    rem_in_epoch = n_mbs - (mb_idx // grad_accum) * grad_accum
                    accum_div = float(min(grad_accum, rem_in_epoch))

                    priv_val_detached: torch.Tensor | None = None
                    if run_critic_epoch:
                        assert priv_critic is not None and critic_optimizer is not None and all_orc_tensors is not None
                        mb_orc_tensors = tuple(x[mb] for x in all_orc_tensors)
                        if use_amp and device.type == "cuda":
                            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                priv_val = priv_critic.forward_value(*mb_orc_tensors)
                        else:
                            priv_val = priv_critic.forward_value(*mb_orc_tensors)
                        if has_valid:
                            pvf_loss = 0.5 * (priv_val - mb_ret).pow(2).mean()
                        else:
                            mb_dec = flat_decided[mb]
                            denom = mb_dec.sum().clamp_min(1.0)
                            pvf_loss = 0.5 * (((priv_val - mb_ret) ** 2) * mb_dec).sum() / denom
                        (pvf_loss / accum_div).backward()
                        pvf_loss_sum += pvf_loss.detach()
                        pvf_mb_count += 1
                        priv_val_detached = priv_val.detach()
                        if cached_priv_val is not None:
                            cached_priv_val[mb] = priv_val_detached
                    elif cached_priv_val is not None:
                        priv_val_detached = cached_priv_val[mb]

                    if use_kl:
                        new_logp, entropy, new_val, cur_logp = model.evaluate_actions(
                            mb_tensors, flat_act[mb], use_amp=use_amp, return_log_probs=True
                        )
                    else:
                        new_logp, entropy, new_val = model.evaluate_actions(
                            mb_tensors, flat_act[mb], use_amp=use_amp
                        )
                        cur_logp = None

                    ratio = (new_logp - flat_logp[mb]).exp()
                    mb_adv = flat_adv[mb]
                    surr1 = ratio * mb_adv
                    surr2 = ratio.clamp(1.0 - args.clip_eps, 1.0 + args.clip_eps) * mb_adv
                    if priv_val_detached is not None and live_val_distill > 0.0:
                        live_val_target = (1.0 - live_val_distill) * mb_ret + live_val_distill * priv_val_detached
                    else:
                        live_val_target = mb_ret

                    if has_valid:
                        pg_loss = -torch.min(surr1, surr2).mean()
                        vf_loss = 0.5 * (new_val - live_val_target).pow(2).mean()
                        ent = entropy.mean()
                    else:
                        mb_dec = flat_decided[mb]
                        denom = mb_dec.sum().clamp_min(1.0)
                        pg_loss = -(torch.min(surr1, surr2) * mb_dec).sum() / denom
                        vf_loss = 0.5 * (((new_val - live_val_target) ** 2) * mb_dec).sum() / denom
                        ent = (entropy * mb_dec).sum() / denom
                    loss = pg_loss + args.vf_coef * vf_loss - ent_coef * ent
                    if use_kl and cur_logp is not None and all_anc_logp is not None:
                        anc_logp = all_anc_logp[mb]
                        anc_p = anc_logp.exp()
                        kl_per_step = (anc_p * (anc_logp.clamp(min=-30.0) - cur_logp.clamp(min=-30.0))).sum(dim=-1)
                        if has_valid:
                            kl_loss = kl_per_step.mean()
                        else:
                            kl_loss = (kl_per_step * flat_decided[mb]).sum() / flat_decided[mb].sum().clamp_min(1.0)
                        loss = loss + args.kl_coef * kl_loss
                        kl_sum += kl_loss.detach()

                    (loss / accum_div).backward()
                    is_step_boundary = ((mb_idx + 1) % grad_accum == 0) or (mb_idx + 1 == n_mbs)
                    if is_step_boundary:
                        nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                        optimizer.step()
                        optimizer.zero_grad(set_to_none=True)
                        _update_ema()
                        if run_critic_epoch and priv_critic is not None and critic_optimizer is not None:
                            nn.utils.clip_grad_norm_(priv_critic.parameters(), 0.5)
                            critic_optimizer.step()
                            critic_optimizer.zero_grad(set_to_none=True)
                    vf_loss_sum += vf_loss.detach()
                    ent_sum += ent.detach()
                    mb_count += 1
            mean_vf = (vf_loss_sum / max(1, mb_count)).item()
            mean_pvf = (pvf_loss_sum / max(1, pvf_mb_count)).item()
            mean_ent = (ent_sum / max(1, mb_count)).item()
            mean_kl = (kl_sum / max(1, mb_count)).item()

            if args.target_ent > 0.0:
                cur_ent_coef = float(
                    np.clip(
                        cur_ent_coef * math.exp(args.target_ent_lr * (args.target_ent - mean_ent)),
                        args.ent_coef_min,
                        args.ent_coef_max,
                    )
                )

            if args.league_pin_every > 0 and update % args.league_pin_every == 0:
                league.add(model.state_dict(), pinned=True, tag=f"upd{update}")
            elif args.snapshot_interval > 0 and update % args.snapshot_interval == 0:
                league.add(model.state_dict(), pinned=False, tag=f"upd{update}")

            if anchor_model is not None and args.kl_refresh_every > 0 and update % args.kl_refresh_every == 0:
                src_anc = ema_model if ema_model is not None else model
                anchor_model.load_state_dict({k: v.detach().clone() for k, v in src_anc.state_dict().items()})
                print(f"[seer-rl] Refreshed moving KL anchor -> upd {update}", flush=True)

            if args.async_eval:
                _poll_async_eval(wait=False)

            is_eval_upd = update % args.eval_interval == 0 or update == start_update or update == args.updates
            is_milestone_upd = args.save_milestone_every > 0 and update % args.save_milestone_every == 0
            eval_target_model = ema_model if ema_model is not None else model

            def _save_aux_checkpoints(meta_obj: dict, save_milestone: bool) -> None:
                if priv_critic is not None:
                    save_checkpoint(ckpt_dir / f"priv_critic_latest{suffix}.pt", priv_critic, meta_obj)
                if ema_model is not None:
                    ema_meta = {**meta_obj, "is_ema": True, "ema_decay": ema_decay}
                    save_checkpoint(ckpt_dir / f"ema_latest{suffix}.pt", ema_model, ema_meta)
                    if save_milestone:
                        save_checkpoint(ckpt_dir / f"ema_upd{update:04d}{suffix}.pt", ema_model, ema_meta)

            if is_eval_upd:
                elapsed = time.perf_counter() - t_start
                sps = session_steps / max(1e-6, elapsed)
                kl_str = f" kl={mean_kl:.3f}" if use_kl else ""
                pvf_str = f" pvf={mean_pvf:.3f}" if use_priv_critic else ""
                if args.async_eval:
                    meta = _base_meta(update, total_steps)
                    save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                    if is_milestone_upd:
                        save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                    _save_aux_checkpoints(meta, is_milestone_upd)
                    if update == args.updates and eval_proc is not None:
                        _poll_async_eval(wait=True)
                    ev_tag = "eval=queued"
                    if eval_proc is None:
                        _launch_async_eval(update, total_steps, eval_target_model)
                    else:
                        ev_tag = "eval=busy(skip)"
                    ec_str = f" ec={ent_coef:.4f}" if args.target_ent > 0.0 else ""
                    print(
                        f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) games={total_games:8d} | "
                        f"shp={shaping_now:.2f} ent={mean_ent:.2f}{ec_str} vf={mean_vf:.3f}{pvf_str}{kl_str} | "
                        f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R | {ev_tag}",
                        flush=True,
                    )
                else:
                    assert eval_env is not None
                    ec_str = f" ec={ent_coef:.4f}" if args.target_ent > 0.0 else ""
                    if args.pure_selfplay:
                        best_p = ckpt_dir / f"best{suffix}.pt"
                        if best_p.exists():
                            def_m, _ = load_checkpoint(best_p, device)
                            vb = evaluate_vs_model(eval_target_model, def_m, eval_env, device, episodes=eval_episodes, seed=202612)
                            combo = float(vb["score"])
                            is_best = combo > 0.52
                            if is_best:
                                selfplay_elo += _elo_delta(combo)
                        else:
                            vb = {"win_rate": 1.0, "loss_rate": 0.0, "draw_rate": 0.0, "score": 1.0, "games": 0}
                            combo = 1.0
                            is_best = True
                        eval_dict = {"vs_best": vb}
                        print(
                            f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) games={total_games:8d} | "
                            f"vsBest={combo*100:5.1f}% (Elo={selfplay_elo:.0f}) | "
                            f"ent={mean_ent:.2f}{ec_str} vf={mean_vf:.3f}{pvf_str}{kl_str} | "
                            f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R",
                            flush=True,
                        )
                        meta = _base_meta(update, total_steps, eval_dict=eval_dict)
                        save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                        if is_milestone_upd:
                            save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                        _save_aux_checkpoints(meta, is_milestone_upd)
                        if is_best:
                            best_score = combo
                            save_checkpoint(best_p, eval_target_model, meta)
                    else:
                        ev_rand = evaluate_vs_bot(eval_target_model, eval_env, device, "random", episodes=eval_episodes)
                        ev_greed = evaluate_vs_bot(eval_target_model, eval_env, device, "greedy", episodes=eval_episodes)
                        ev_heur = evaluate_vs_bot(eval_target_model, eval_env, device, "heuristic", episodes=eval_episodes)
                        eval_dict = {"random": ev_rand, "greedy": ev_greed, "heuristic": ev_heur}
                        if args.eval_teacher > 0:
                            eval_dict["teacher"] = evaluate_vs_bot(
                                eval_target_model, eval_env, device, "teacher", episodes=args.eval_teacher
                            )
                        if args.eval_sparring > 0 and len(eval_env.sparring_indices) > 0:
                            eval_dict["sparring"] = evaluate_vs_bot(
                                eval_target_model,
                                eval_env,
                                device,
                                args.eval_sparring_bot,
                                episodes=args.eval_sparring,
                                core_only=True,
                                opp_sparring_rate=1.0,
                                sparring_max=args.sparring_max,
                            )
                        combo = _compute_eval_combo(eval_dict, include_teacher=(args.eval_teacher > 0))
                        print(
                            f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) | "
                            f"{_format_eval_str(eval_dict)} | "
                            f"shp={shaping_now:.2f} ent={mean_ent:.2f}{ec_str} vf={mean_vf:.3f}{pvf_str}{kl_str} | "
                            f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R",
                            flush=True,
                        )
                        meta = _base_meta(update, total_steps, eval_dict=eval_dict)
                        save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                        if is_milestone_upd:
                            save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                        _save_aux_checkpoints(meta, is_milestone_upd)
                        if combo > best_score:
                            best_score = combo
                            save_checkpoint(ckpt_dir / f"best{suffix}.pt", eval_target_model, meta)
                            try:
                                export_onnx(eval_target_model, ckpt_dir / f"policy{suffix}.onnx", team_size=team_size)
                            except Exception as exc:
                                print(f"[seer-rl] Skipping ONNX export ({type(exc).__name__}: {exc})", flush=True)
            elif is_milestone_upd:
                meta = _base_meta(update, total_steps)
                save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                _save_aux_checkpoints(meta, True)
            elif update % 5 == 0:
                elapsed = time.perf_counter() - t_start
                sps = session_steps / max(1e-6, elapsed)
                kl_str = f" kl={mean_kl:.3f}" if use_kl else ""
                pvf_str = f" pvf={mean_pvf:.3f}" if use_priv_critic else ""
                ec_str = f" ec={ent_coef:.4f}" if args.target_ent > 0.0 else ""
                print(
                    f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) games={total_games:8d} | "
                    f"shp={shaping_now:.2f} ent={mean_ent:.2f}{ec_str} vf={mean_vf:.3f}{pvf_str}{kl_str} | "
                    f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R",
                    flush=True,
                )

            if (ckpt_dir / "EARLY_STOP").exists() or (args.target_games > 0 and total_games >= args.target_games):
                reason = "EARLY_STOP" if (ckpt_dir / "EARLY_STOP").exists() else f"target_games={args.target_games:,}"
                meta = _base_meta(update, total_steps)
                save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                _save_aux_checkpoints(meta, True)
                print(
                    f"[seer-rl] Stopping cleanly ({reason}) at upd {update}/{args.updates} "
                    f"(games={total_games:,}, ent={mean_ent:.3f}); saved checkpoints.",
                    flush=True,
                )
                break

        if args.async_eval and eval_proc is not None:
            print("[seer-rl] Waiting for final background evaluation to finish...", flush=True)
            _poll_async_eval(wait=True)

        print(f"[seer-rl] Done ({team_size}v{team_size})! Best composite score={best_score*100:.1f}%, saved to {ckpt_dir}")
    finally:
        if "pending_rollout_fut" in locals() and pending_rollout_fut is not None:
            try:
                pending_rollout_fut.result()
            except Exception:
                pass
        if "rollout_executor" in locals() and rollout_executor is not None:
            rollout_executor.shutdown(wait=True)
        if eval_proc is not None and eval_proc.poll() is None:
            try:
                eval_proc.terminate()
                eval_proc.wait(timeout=5)
            except Exception:
                eval_proc.kill()
        if eval_env is not None:
            eval_env.close()
        for e in envs:
            e.close()


def main() -> None:
    p = argparse.ArgumentParser(description="Train Seer 1v1-6v6 RL Entity Transformer via MaskablePPO + PFSP")
    p.add_argument("--team-size", type=int, default=1, help="Monsters per team (1 for 1v1, 3 for 3v3, 6 for 6v6)")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"], help="sports (限2<=2, 限3<=3) or wild")
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"], help="fixed preset, random full build sampling, or resist_only (fixed EV/mintmark + co-evolved resistance/suit/title)")
    p.add_argument("--build-profile", type=str, default=None, help="Optional JSON path with outer co-evolution build weights")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"], help="Observation visibility: live (real PvP Fog-of-War) or full")
    p.add_argument("--obs-style", type=str, default="legacy", choices=["legacy", "pure"], help="Feature style: pure strips handcrafted damage/KO/switch-score previews while keeping exact type effectiveness & STAB")
    p.add_argument("--lead-1v1", action="store_true", help="6-pet full teams with voluntary switching masked out; battle ends immediately on first lead faint (fast warmup)")
    p.add_argument("--lead-1v1-max-rounds", type=int, default=15, help="Max rounds per lead-1v1 warmup battle")
    p.add_argument("--use-v8-heads", action="store_true", help="Initialize V8 5-head architecture (WDL 3-class value + aux heads) from scratch")
    p.add_argument("--pure-selfplay", action="store_true", help="100%% pure game-theoretic self-play: zero static bots, zero shaping by default, mirrored self-play Elo eval")
    p.add_argument("--sp-frac", type=float, default=0.70, help="Fraction of current symmetric self-play envs under --pure-selfplay (remainder is PFSP historical league)")
    p.add_argument("--target-ent", type=float, default=0.0, help="Adaptive target policy entropy (SAC-style auto-tuning of ent_coef; e.g. 0.85 for 1v1, 1.25 for 6v6; 0=off)")
    p.add_argument("--target-ent-lr", type=float, default=0.15, help="Multiplicative log-step rate for adaptive target entropy")
    p.add_argument("--ent-coef-min", type=float, default=0.001, help="Lower clamp for adaptive ent_coef")
    p.add_argument("--ent-coef-max", type=float, default=0.08, help="Upper clamp for adaptive ent_coef")
    p.add_argument("--rnad-eta", type=float, default=0.0, help="True R-NaD zero-sum reward transformation weight on symmetric self-play envs (0=off; e.g. 0.03)")
    p.add_argument("--target-games", type=int, default=0, help="Stop cleanly once total completed games reaches this count (0=use --updates only)")
    p.add_argument("--reset-games", action="store_true", help="Reset total_games counter to 0 when resuming")
    p.add_argument("--eval-opp-ckpt", type=str, default=None, help="Internal: opponent checkpoint for pure-selfplay async eval")
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"], help="Roster pool split: core_vs_sparring (Side A core, Side B injects sparring), core (both core), or all")
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles (auto-loads simulator/wild-pool.json in wild mode if present)")
    p.add_argument("--sparring-rate", type=float, default=0.0, help="Probability (0..1) of injecting sparring opponents on Side B in non-SP envs (0=pure core)")
    p.add_argument("--sparring-max", type=int, default=2, help="Max sparring monsters injected per opponent team")
    p.add_argument("--focus-ids", type=str, default="", help="Comma-separated monster IDs for 6v6 warmup oversampling (e.g. newly added + newly unbanned spirits)")
    p.add_argument("--focus-rate", type=float, default=0.0, help="Per-team probability (0..1) of injecting 1..focus_max focus spirits during warmup (0=off)")
    p.add_argument("--focus-max", type=int, default=2, help="Max focus spirits injected per team when focus warmup triggers")
    p.add_argument("--focus-games", type=int, default=0, help="Warmup game horizon for --focus-rate (0=constant; >0 holds 80%% then linearly anneals to 0.0 over final 20%%)")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--rollout-steps", type=int, default=None, help="Rollout length (default: 64 for team battles, 32 for 1v1)")
    p.add_argument("--updates", type=int, default=60)
    p.add_argument("--ppo-epochs", type=int, default=4)
    p.add_argument("--critic-epochs", type=int, default=0, help="PPO epochs for Privileged Critic (0=match --ppo-epochs; e.g. 1 halves oracle critic backward time while reusing cached distillation targets)")
    p.add_argument("--minibatch", type=int, default=256)
    p.add_argument("--grad-accum", type=int, default=1, help="Gradient accumulation steps across minibatches (effective batch = minibatch * grad_accum)")
    p.add_argument("--privileged-critic", action="store_true", help="Asymmetric Actor-Critic: train a separate oracle-observation Privileged Critic for low-variance GAE while keeping Actor strictly live FOW")
    p.add_argument("--live-val-distill", type=float, default=0.5, help="Blend weight (0..1) of detached Privileged Critic oracle value into live value_head supervision (0=pure GAE return, 1=pure oracle distillation)")
    p.add_argument("--ema-decay", type=float, default=0.0, help="Step-level Exponential Moving Average decay for model weights (e.g. 0.999; 0=off)")
    p.add_argument("--d-model", type=int, default=128)
    p.add_argument("--layers", type=int, default=4)
    p.add_argument("--nhead", type=int, default=None, help="Attention heads (default: inherit on --resume, else 8 if divisible by 8 else 4)")
    p.add_argument("--ff-mult", type=int, default=None, help="FFN hidden multiplier (default: inherit on --resume, else 4x standard Transformer)")
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--const-lr", action="store_true", help="Keep --lr constant across the stage (disable 0.2+0.8*frac linear decay)")
    p.add_argument("--gamma", type=float, default=None, help="Discount factor (default: 0.995 for team battles, 0.99 for 1v1)")
    p.add_argument("--gae-lambda", type=float, default=None, help="GAE lambda (default: 0.97 for team battles, 0.95 for 1v1)")
    p.add_argument("--clip-eps", type=float, default=0.2)
    p.add_argument("--vf-coef", type=float, default=0.5)
    p.add_argument("--ent-coef", type=float, default=0.02)
    p.add_argument("--const-ent", action="store_true", help="Keep --ent-coef constant across the stage (disable 0.3+0.7*frac linear decay)")
    p.add_argument("--shaping", type=float, default=None, help="Initial PBRS shaping weight (default: 0.6 for team battles, 0.3 for 1v1)")
    p.add_argument("--shaping-end-frac", type=float, default=0.6, help="Fraction of updates over which PBRS weight linearly anneals to 0.0")
    p.add_argument("--snapshot-interval", type=int, default=5)
    p.add_argument("--league-pin-every", type=int, default=50, help="Pin a permanent archive snapshot into PFSP league every N updates (0=initial anchor only)")
    p.add_argument("--league-max-recent", type=int, default=32, help="Sliding FIFO window size for recent PFSP league snapshots")
    p.add_argument("--league-max-pinned", type=int, default=64, help="Maximum permanent pinned archive snapshots in PFSP league")
    p.add_argument("--league-opps", type=int, default=4, help="Number of distinct PFSP snapshots battled simultaneously per rollout")
    p.add_argument("--eval-interval", type=int, default=5)
    p.add_argument("--save-milestone-every", type=int, default=0, help="Save updXXXX_6v6.pt snapshot every N updates (0=off)")
    p.add_argument("--eval-episodes", type=int, default=0)
    p.add_argument("--save-dir", type=str, default="checkpoints")
    p.add_argument("--resume", type=str, default=None, help="Path to checkpoint .pt to resume training from")
    p.add_argument("--reset-update", action="store_true", help="Reset update counter to 1 when resuming from a checkpoint")
    p.add_argument("--teacher-per-worker", type=int, default=0, help="Envs per worker vs 2-ply Nash teacher (striped evenly)")
    p.add_argument("--teacher-d1-per-worker", type=int, default=0, help="Envs per worker vs 1-ply Nash teacher_d1 (striped evenly)")
    p.add_argument("--peak-script-per-worker", type=int, default=0, help="Envs per worker vs 30-pet Peak script bot")
    p.add_argument("--teacher-total", type=int, default=-1, help="Total envs vs 2-ply Nash teacher across all workers (overrides --teacher-per-worker; enables disjoint load-balanced worker placement)")
    p.add_argument("--teacher-d1-total", type=int, default=-1, help="Total envs vs 1-ply Nash teacher_d1 across all workers (overrides --teacher-d1-per-worker; enables disjoint load-balanced worker placement)")
    p.add_argument("--peak-script-total", type=int, default=-1, help="Total envs vs Peak script bot across all workers (overrides --peak-script-per-worker)")
    p.add_argument("--eval-teacher", type=int, default=0, help="Episodes vs full 2-ply teacher at each eval checkpoint")
    p.add_argument("--eval-sparring", type=int, default=0, help="Dedicated Core-vs-Sparring eval episodes at each eval checkpoint")
    p.add_argument("--eval-sparring-bot", type=str, default="peak_script", choices=["peak_script", "heuristic", "teacher_d1", "teacher", "greedy"], help="Opponent bot used for --eval-sparring")
    p.add_argument("--kl-coef", type=float, default=0.0, help="KL regularization weight toward anchor policy")
    p.add_argument("--kl-refresh-every", type=int, default=0, help="R-NaD moving KL: refresh anchor policy to current weights every N updates (0=fixed anchor)")
    p.add_argument("--double-buffer", action="store_true", help="Overlap Node CPU stepping and GPU rollout inference via A/B double buffering")
    p.add_argument("--async-rollout", action="store_true", help="1-step pipelined overlap: collect rollout k+1 on a dedicated CUDA stream concurrently while GPU runs PPO update k")
    p.add_argument("--async-eval", action="store_true", help="Run periodic bot/teacher evaluations in a non-blocking background CPU subprocess")
    p.add_argument("--eval-workers", type=int, default=4, help="Number of Node workers for --async-eval background evaluator")
    p.add_argument("--eval-only-ckpt", type=str, default=None, help="Internal: evaluate a single checkpoint on CPU and write JSON result")
    p.add_argument("--eval-result-json", type=str, default=None, help="Internal: output JSON path for --eval-only-ckpt")
    p.add_argument("--no-amp", action="store_true", help="Disable CUDA BF16 mixed-precision autocast")
    p.add_argument("--fp16-obs", action="store_true", help="Transmit & stage rollout obs in FP16 with pinned DMA memory (2x smaller pipe & 5x faster H2D)")
    p.add_argument("--no-compile", action="store_true", help="Disable CUDA torch.compile (Triton/Inductor) fusion")
    p.add_argument("--cpu", action="store_true")
    train(p.parse_args())


if __name__ == "__main__":
    main()
