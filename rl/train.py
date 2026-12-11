"""MaskablePPO + PFSP League Self-Play trainer for Seer Fight Lab (1v1 through 6v6)."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

from bp_engine import conflicts_with_selected
from env import ObsBatch, SeerVecEnv
from model import SeerEntityTransformer, export_onnx, load_checkpoint, load_state_dict_compat, save_checkpoint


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
            act0, _, _, _ = model.act(obs0, device, deterministic=True, use_amp=(device.type == "cuda"), return_probs=False)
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
    n_t_pw: int,
    n_td1_pw: int,
    n_pk_pw: int,
) -> dict:
    B = num_workers * epw
    use_node_teacher = (n_t_pw + n_td1_pw + n_pk_pw) > 0

    sp_indices: list[int] = []
    pfsp_indices: list[int] = []
    fast_curr_indices: list[int] = []
    fast_curr_bots: list[str] = []
    node_bot1: list[str] = ["random"] * B
    node_bot_mask = np.zeros(B, dtype=np.bool_)

    if use_node_teacher:
        # Stripe teacher / teacher_d1 / peak_script evenly across EVERY worker to eliminate stragglers
        rem_pw = epw - n_t_pw - n_td1_pw - n_pk_pw
        sp_pw = max(1, int(round(rem_pw * 0.62))) if rem_pw >= 2 else rem_pw
        pfsp_pw = max(0, int(round(rem_pw * 0.30)))
        if sp_pw + pfsp_pw > rem_pw:
            pfsp_pw = max(0, rem_pw - sp_pw)
        for w in range(num_workers):
            base = w * epw
            pos = 0
            for _ in range(sp_pw):
                sp_indices.append(base + pos)
                pos += 1
            for _ in range(pfsp_pw):
                pfsp_indices.append(base + pos)
                pos += 1
            for _ in range(n_t_pw):
                idx = base + pos
                node_bot1[idx] = "teacher"
                node_bot_mask[idx] = True
                pos += 1
            for _ in range(n_td1_pw):
                idx = base + pos
                node_bot1[idx] = "teacher_d1"
                node_bot_mask[idx] = True
                pos += 1
            for _ in range(n_pk_pw):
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
        "n_teacher": n_t_pw * num_workers,
        "n_teacher_d1": n_td1_pw * num_workers,
        "n_node_other": int(node_bot_mask.sum()) - (n_t_pw + n_td1_pw) * num_workers,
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
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
        sparring_max=args.sparring_max,
    ) as eval_env:
        ev_rand = evaluate_vs_bot(model, eval_env, device, "random", episodes=eval_episodes)
        ev_greed = evaluate_vs_bot(model, eval_env, device, "greedy", episodes=eval_episodes)
        ev_heur = evaluate_vs_bot(model, eval_env, device, "heuristic", episodes=eval_episodes)
        eval_dict: dict[str, dict[str, float]] = {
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
        "ckpt": str(ckpt_path),
        "eval": eval_dict,
        "combo": float(combo),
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
    shaping_start = args.shaping if args.shaping is not None else (0.6 if team_size > 1 else 0.3)
    shaping_end_frac = max(0.0, min(1.0, args.shaping_end_frac))
    eval_episodes = args.eval_episodes if args.eval_episodes > 0 else (98 if team_size == 1 else 48)
    use_double_buffer = bool(args.double_buffer and args.workers >= 4)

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
                    pool_mode=args.pool_mode,
                    pool_file=args.pool_file,
                    sparring_rate=0.0,
                    sparring_max=args.sparring_max,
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
            f"dims={env0.dims} | rollout={rollout_steps} gamma={gamma} gae={gae_lambda} "
            f"pbrs={shaping_start}->0.0@{int(shaping_end_frac*100)}%"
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
        if args.resume:
            assert res_model is not None
            adapted = load_state_dict_compat(model, res_model.state_dict(), src_meta=res_meta, dst_meta=env0.info)
            if adapted:
                print(f"[seer-rl] Adapted checkpoint tensors: {', '.join(adapted)}", flush=True)
            if not args.reset_update:
                start_update = int(res_meta.get("update", 0)) + 1
                total_steps = int(res_meta.get("total_steps", 0))
                ev_prev = res_meta.get("eval", {})
                if ev_prev:
                    best_score = _compute_eval_combo(ev_prev, include_teacher=(args.eval_teacher > 0))
            print(
                f"[seer-rl] Resumed from {args.resume} at update={start_update - 1} "
                f"(steps={total_steps:,}, prev_best={best_score*100:.1f}%, "
                f"kl_coef={args.kl_coef}, kl_refresh={args.kl_refresh_every})",
                flush=True,
            )

        anchor_model = None
        if args.kl_coef > 0.0:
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

        league = LeaguePool(max_recent=args.league_max_recent, max_pinned=args.league_max_pinned)
        league.add(model.state_dict(), pinned=True, tag="init")
        print(
            f"[seer-rl] PFSP League: max_pinned={args.league_max_pinned} (pin_every={args.league_pin_every}), "
            f"max_recent={args.league_max_recent} (snap_every={args.snapshot_interval}), "
            f"active_opps={n_opp_models}",
            flush=True,
        )

        epw = args.envs_per_worker
        n_t_pw = max(0, min(epw, args.teacher_per_worker))
        n_td1_pw = max(0, min(epw - n_t_pw, args.teacher_d1_per_worker))
        n_pk_pw = max(0, min(epw - n_t_pw - n_td1_pw, args.peak_script_per_worker))

        mixes = [_build_env_mix(e.num_workers, epw, n_t_pw, n_td1_pw, n_pk_pw) for e in envs]
        has_sparring = len(env0.sparring_indices) > 0
        tot_spar_envs = 0
        for e, m in zip(envs, mixes):
            rates = _build_env_sparring_rates(m, args.pool_mode, args.sparring_rate, has_sparring)
            tot_spar_envs += sum(1 for r in rates if r > 0.0)
            e.set_pool_config(
                env_sparring_rates=rates,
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
        if (n_t_pw + n_td1_pw + n_pk_pw) > 0:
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

        obs_states: list[tuple[ObsBatch, ObsBatch]] = [e.reset() for e in envs]
        suffix = f"_{team_size}v{team_size}" if team_size > 1 else ""
        n_halves = len(envs)
        t_start = time.perf_counter()
        session_steps = 0

        def _base_meta(upd: int, steps: int, eval_dict: dict | None = None) -> dict:
            m = {
                "update": upd,
                "total_steps": steps,
                "team_size": team_size,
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
            nonlocal eval_proc, eval_pending_info, best_score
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

        def _launch_async_eval(upd: int, steps: int) -> None:
            nonlocal eval_proc, eval_pending_info
            pending_ckpt = ckpt_dir / f"_eval_pending{suffix}.pt"
            pending_json = ckpt_dir / f"_eval_result{suffix}.json"
            if pending_json.exists():
                try:
                    pending_json.unlink()
                except OSError:
                    pass
            save_checkpoint(pending_ckpt, model, _base_meta(upd, steps))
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
                "--pool-mode", str(args.pool_mode),
                "--sparring-rate", str(args.sparring_rate),
                "--sparring-max", str(args.sparring_max),
                "--eval-episodes", str(eval_episodes),
                "--eval-teacher", str(args.eval_teacher),
                "--eval-sparring", str(args.eval_sparring),
                "--eval-sparring-bot", str(args.eval_sparring_bot),
                "--eval-workers", str(args.eval_workers),
            ]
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

        for update in range(start_update, args.updates + 1):
            progress = (update - 1) / max(1, args.updates)
            frac = 1.0 - progress
            lr_now = args.lr * (0.2 + 0.8 * frac)
            ent_coef = args.ent_coef * (0.3 + 0.7 * frac)
            if shaping_end_frac > 0.0 and progress < shaping_end_frac:
                shaping_now = shaping_start * (1.0 - progress / shaping_end_frac)
            else:
                shaping_now = 0.0
            for pg in optimizer.param_groups:
                pg["lr"] = lr_now

            sampled_snaps = league.sample_indices(n_opp_models)
            n_active_opps = len(sampled_snaps)
            for m_i, snap_idx in enumerate(sampled_snaps):
                opp_models[m_i].load_state_dict(league.get_snapshot(snap_idx))
            pfsp_stats = [[0, 0, 0] for _ in range(n_active_opps)]
            pfsp_groups_per_half: list[list[np.ndarray]] = [
                [m["pfsp_idx_arr"][i::n_active_opps] for i in range(n_active_opps)]
                for m in mixes
            ]

            T = rollout_steps
            buf_obs: list[list[ObsBatch]] = [[] for _ in range(n_halves)]
            buf_act_t: list[torch.Tensor] = []
            buf_logp_t: list[torch.Tensor] = []
            buf_val_t: list[torch.Tensor] = []
            buf_rew: list[np.ndarray] = []
            buf_done: list[np.ndarray] = []
            buf_decided: list[np.ndarray] = []
            for h in range(n_halves):
                cols = mixes[h]["B"] + mixes[h]["n_sp"]
                buf_act_t.append(torch.empty((T, cols), dtype=torch.long, device=device))
                buf_logp_t.append(torch.empty((T, cols), dtype=torch.float32, device=device))
                buf_val_t.append(torch.empty((T, cols), dtype=torch.float32, device=device))
                buf_rew.append(np.zeros((T, cols), dtype=np.float32))
                buf_done.append(np.zeros((T, cols), dtype=np.float32))
                buf_decided.append(np.zeros((T, cols), dtype=np.float32))

            def _record_step_result(
                h: int,
                step_t: int,
                obs0_next: ObsBatch,
                obs1_next: ObsBatch,
                r0: np.ndarray,
                r1: np.ndarray,
                dones: np.ndarray,
                outcomes: list[str | None],
            ) -> None:
                obs_states[h] = (obs0_next, obs1_next)
                m = mixes[h]
                Bh = m["B"]
                buf_rew[h][step_t, :Bh] = r0
                buf_done[h][step_t, :Bh] = dones.astype(np.float32)
                if m["n_sp"] > 0:
                    sp_arr = m["sp_idx_arr"]
                    buf_rew[h][step_t, Bh:] = r1[sp_arr]
                    buf_done[h][step_t, Bh:] = dones[sp_arr].astype(np.float32)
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

            pending_handles: list = [None] * n_halves
            model.eval()
            for t in range(T):
                for h in range(n_halves):
                    if pending_handles[h] is not None:
                        res_tuple = envs[h].step_wait(pending_handles[h])
                        _record_step_result(h, t - 1, *res_tuple)
                        pending_handles[h] = None

                    obs0_h, obs1_h = obs_states[h]
                    m = mixes[h]
                    Bh = m["B"]
                    n_sp_h = m["n_sp"]
                    sp_arr = m["sp_idx_arr"]
                    step_obs = concat_obs([obs0_h, obs1_h.select(sp_arr)]) if n_sp_h > 0 else obs0_h
                    buf_obs[h].append(step_obs)
                    buf_decided[h][t] = step_obs.need_action.astype(np.float32)

                    act_all, logp_all, val_all, _ = model.act(
                        step_obs, device, deterministic=False, use_amp=use_amp, return_probs=False
                    )
                    buf_act_t[h][t] = act_all
                    buf_logp_t[h][t] = logp_all
                    buf_val_t[h][t] = val_all

                    act_np = act_all.cpu().numpy()
                    actions0 = act_np[:Bh]
                    actions1_arr = np.zeros(Bh, dtype=np.int64)
                    if n_sp_h > 0:
                        actions1_arr[sp_arr] = act_np[Bh:]

                    for m_i, grp in enumerate(pfsp_groups_per_half[h]):
                        if len(grp) == 0:
                            continue
                        pfsp_obs = obs1_h.select(grp)
                        pfsp_act_t, _, _, _ = opp_models[m_i].act(
                            pfsp_obs, device, deterministic=False, use_amp=use_amp, return_probs=False
                        )
                        actions1_arr[grp] = pfsp_act_t.cpu().numpy()

                    if len(m["fast_curr_idx_arr"]) > 0:
                        c_obs = obs1_h.select(m["fast_curr_idx_arr"])
                        actions1_arr[m["fast_curr_idx_arr"]] = _pick_curriculum_actions_batch(
                            c_obs, m["fast_curr_bots"]
                        )

                    if m["has_node_bots"]:
                        node_mask = m["node_bot_mask"]
                        actions1_send: np.ndarray | list[int | None] = [
                            None if node_mask[i] else int(actions1_arr[i]) for i in range(Bh)
                        ]
                        pending_handles[h] = envs[h].step_async(
                            actions0, actions1=actions1_send, bot1=m["node_bot1"], shaping=shaping_now, gamma=gamma
                        )
                    else:
                        pending_handles[h] = envs[h].step_async(
                            actions0, actions1=actions1_arr, shaping=shaping_now, gamma=gamma
                        )

            for h in range(n_halves):
                if pending_handles[h] is not None:
                    res_tuple = envs[h].step_wait(pending_handles[h])
                    _record_step_result(h, T - 1, *res_tuple)
                    pending_handles[h] = None

            total_steps += T * total_B
            session_steps += T * total_B
            for m_i, snap_idx in enumerate(sampled_snaps):
                w_cnt, l_cnt, d_cnt = pfsp_stats[m_i]
                league.update_wr(snap_idx, w_cnt, l_cnt, d_cnt)

            adv_flat_list: list[np.ndarray] = []
            ret_flat_list: list[np.ndarray] = []
            with torch.no_grad():
                for h in range(n_halves):
                    obs0_h, obs1_h = obs_states[h]
                    m = mixes[h]
                    next_obs_h = (
                        concat_obs([obs0_h, obs1_h.select(m["sp_idx_arr"])])
                        if m["n_sp"] > 0
                        else obs0_h
                    )
                    _, _, next_val_t, _ = model.act(
                        next_obs_h, device, deterministic=True, use_amp=use_amp, return_probs=False
                    )
                    next_val = next_val_t.cpu().numpy()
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

            flat_obs = concat_obs([o for h in range(n_halves) for o in buf_obs[h]])
            flat_act = torch.cat([buf_act_t[h].reshape(-1) for h in range(n_halves)], dim=0)
            flat_logp = torch.cat([buf_logp_t[h].reshape(-1) for h in range(n_halves)], dim=0)
            N = int(flat_act.shape[0])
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

            # Normalize advantages over actual decision steps only
            valid = flat_decided > 0.5
            if valid.any():
                adv_mean = flat_adv[valid].mean()
                adv_std = flat_adv[valid].std().clamp_min(1e-6)
                flat_adv = (flat_adv - adv_mean) / adv_std

            all_tensors = model.obs_to_tensors(flat_obs, device)

            # Precompute frozen KL anchor log-probs ONCE per update (saves 3/4 anchor forwards!)
            use_kl = anchor_model is not None and args.kl_coef > 0.0
            all_anc_logp: torch.Tensor | None = None
            if use_kl:
                assert anchor_model is not None
                anc_chunks: list[torch.Tensor] = []
                with torch.no_grad():
                    for start in range(0, N, args.minibatch):
                        end = min(N, start + args.minibatch)
                        mb_t = tuple(x[start:end] for x in all_tensors)
                        if use_amp and device.type == "cuda":
                            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                                anc_logits, _ = anchor_model(*mb_t)
                        else:
                            anc_logits, _ = anchor_model(*mb_t)
                        anc_chunks.append(torch.log_softmax(anc_logits, dim=-1))
                all_anc_logp = torch.cat(anc_chunks, dim=0)

            model.train()
            vf_loss_sum = torch.zeros((), device=device)
            ent_sum = torch.zeros((), device=device)
            kl_sum = torch.zeros((), device=device)
            mb_count = 0
            for _epoch in range(args.ppo_epochs):
                perm = torch.randperm(N, device=device)
                for start in range(0, N, args.minibatch):
                    mb = perm[start : start + args.minibatch]
                    mb_tensors = tuple(x[mb] for x in all_tensors)
                    mb_dec = flat_decided[mb]
                    denom = mb_dec.sum().clamp_min(1.0)

                    if use_kl:
                        new_logp, entropy, new_val, cur_logits = model.evaluate_actions(
                            mb_tensors, flat_act[mb], use_amp=use_amp, return_logits=True
                        )
                    else:
                        new_logp, entropy, new_val = model.evaluate_actions(
                            mb_tensors, flat_act[mb], use_amp=use_amp
                        )
                        cur_logits = None

                    ratio = (new_logp - flat_logp[mb]).exp()
                    mb_adv = flat_adv[mb]
                    surr1 = ratio * mb_adv
                    surr2 = ratio.clamp(1.0 - args.clip_eps, 1.0 + args.clip_eps) * mb_adv
                    pg_loss = -(torch.min(surr1, surr2) * mb_dec).sum() / denom
                    vf_loss = 0.5 * (((new_val - flat_ret[mb]) ** 2) * mb_dec).sum() / denom
                    ent = (entropy * mb_dec).sum() / denom
                    loss = pg_loss + args.vf_coef * vf_loss - ent_coef * ent
                    if use_kl and cur_logits is not None and all_anc_logp is not None:
                        anc_logp = all_anc_logp[mb]
                        anc_p = anc_logp.exp()
                        cur_logp = torch.log_softmax(cur_logits, dim=-1)
                        kl_per_step = (anc_p * (anc_logp.clamp(min=-30.0) - cur_logp.clamp(min=-30.0))).sum(dim=-1)
                        kl_loss = (kl_per_step * mb_dec).sum() / denom
                        loss = loss + args.kl_coef * kl_loss
                        kl_sum += kl_loss.detach()

                    optimizer.zero_grad(set_to_none=True)
                    loss.backward()
                    nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                    optimizer.step()
                    vf_loss_sum += vf_loss.detach()
                    ent_sum += ent.detach()
                    mb_count += 1
            mean_vf = (vf_loss_sum / max(1, mb_count)).item()
            mean_ent = (ent_sum / max(1, mb_count)).item()
            mean_kl = (kl_sum / max(1, mb_count)).item()

            if args.league_pin_every > 0 and update % args.league_pin_every == 0:
                league.add(model.state_dict(), pinned=True, tag=f"upd{update}")
            elif args.snapshot_interval > 0 and update % args.snapshot_interval == 0:
                league.add(model.state_dict(), pinned=False, tag=f"upd{update}")

            if anchor_model is not None and args.kl_refresh_every > 0 and update % args.kl_refresh_every == 0:
                anchor_model.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
                print(f"[seer-rl] Refreshed moving KL anchor -> upd {update}", flush=True)

            if args.async_eval:
                _poll_async_eval(wait=False)

            is_eval_upd = update % args.eval_interval == 0 or update == start_update or update == args.updates
            is_milestone_upd = args.save_milestone_every > 0 and update % args.save_milestone_every == 0

            if is_eval_upd:
                elapsed = time.perf_counter() - t_start
                sps = session_steps / max(1e-6, elapsed)
                kl_str = f" kl={mean_kl:.3f}" if use_kl else ""
                if args.async_eval:
                    meta = _base_meta(update, total_steps)
                    save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                    if is_milestone_upd:
                        save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                    if update == args.updates and eval_proc is not None:
                        _poll_async_eval(wait=True)
                    ev_tag = "eval=queued"
                    if eval_proc is None:
                        _launch_async_eval(update, total_steps)
                    else:
                        ev_tag = "eval=busy(skip)"
                    print(
                        f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) | "
                        f"shp={shaping_now:.2f} ent={mean_ent:.2f} vf={mean_vf:.3f}{kl_str} | "
                        f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R | {ev_tag}",
                        flush=True,
                    )
                else:
                    assert eval_env is not None
                    ev_rand = evaluate_vs_bot(model, eval_env, device, "random", episodes=eval_episodes)
                    ev_greed = evaluate_vs_bot(model, eval_env, device, "greedy", episodes=eval_episodes)
                    ev_heur = evaluate_vs_bot(model, eval_env, device, "heuristic", episodes=eval_episodes)
                    eval_dict = {"random": ev_rand, "greedy": ev_greed, "heuristic": ev_heur}
                    if args.eval_teacher > 0:
                        eval_dict["teacher"] = evaluate_vs_bot(
                            model, eval_env, device, "teacher", episodes=args.eval_teacher
                        )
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
                    print(
                        f"upd {update:4d}/{args.updates} | steps={total_steps:8d} ({sps:5.0f}/s) | "
                        f"{_format_eval_str(eval_dict)} | "
                        f"shp={shaping_now:.2f} ent={mean_ent:.2f} vf={mean_vf:.3f}{kl_str} | "
                        f"league={len(league.pinned_snaps)}P+{len(league.recent_snaps)}R",
                        flush=True,
                    )
                    meta = _base_meta(update, total_steps, eval_dict=eval_dict)
                    save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                    if is_milestone_upd:
                        save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                    if combo > best_score:
                        best_score = combo
                        save_checkpoint(ckpt_dir / f"best{suffix}.pt", model, meta)
                        try:
                            export_onnx(model, ckpt_dir / f"policy{suffix}.onnx", team_size=team_size)
                        except Exception as exc:
                            print(f"[seer-rl] Skipping ONNX export ({type(exc).__name__}: {exc})", flush=True)
            elif is_milestone_upd:
                save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, _base_meta(update, total_steps))

        if args.async_eval and eval_proc is not None:
            print("[seer-rl] Waiting for final background evaluation to finish...", flush=True)
            _poll_async_eval(wait=True)

        print(f"[seer-rl] Done ({team_size}v{team_size})! Best composite score={best_score*100:.1f}%, saved to {ckpt_dir}")
    finally:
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
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"], help="Roster pool split: core_vs_sparring (Side A core, Side B injects sparring), core (both core), or all")
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles (auto-loads simulator/wild-pool.json in wild mode if present)")
    p.add_argument("--sparring-rate", type=float, default=0.0, help="Probability (0..1) of injecting sparring opponents on Side B in non-SP envs (0=pure core)")
    p.add_argument("--sparring-max", type=int, default=2, help="Max sparring monsters injected per opponent team")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--rollout-steps", type=int, default=None, help="Rollout length (default: 64 for team battles, 32 for 1v1)")
    p.add_argument("--updates", type=int, default=60)
    p.add_argument("--ppo-epochs", type=int, default=4)
    p.add_argument("--minibatch", type=int, default=256)
    p.add_argument("--d-model", type=int, default=128)
    p.add_argument("--layers", type=int, default=4)
    p.add_argument("--nhead", type=int, default=None, help="Attention heads (default: inherit on --resume, else 8 if divisible by 8 else 4)")
    p.add_argument("--ff-mult", type=int, default=None, help="FFN hidden multiplier (default: inherit on --resume, else 4x standard Transformer)")
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--gamma", type=float, default=None, help="Discount factor (default: 0.995 for team battles, 0.99 for 1v1)")
    p.add_argument("--gae-lambda", type=float, default=None, help="GAE lambda (default: 0.97 for team battles, 0.95 for 1v1)")
    p.add_argument("--clip-eps", type=float, default=0.2)
    p.add_argument("--vf-coef", type=float, default=0.5)
    p.add_argument("--ent-coef", type=float, default=0.02)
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
    p.add_argument("--eval-teacher", type=int, default=0, help="Episodes vs full 2-ply teacher at each eval checkpoint")
    p.add_argument("--eval-sparring", type=int, default=0, help="Dedicated Core-vs-Sparring eval episodes at each eval checkpoint")
    p.add_argument("--eval-sparring-bot", type=str, default="peak_script", choices=["peak_script", "heuristic", "teacher_d1", "teacher", "greedy"], help="Opponent bot used for --eval-sparring")
    p.add_argument("--kl-coef", type=float, default=0.0, help="KL regularization weight toward anchor policy")
    p.add_argument("--kl-refresh-every", type=int, default=0, help="R-NaD moving KL: refresh anchor policy to current weights every N updates (0=fixed anchor)")
    p.add_argument("--double-buffer", action="store_true", help="Overlap Node CPU stepping and GPU rollout inference via A/B double buffering")
    p.add_argument("--async-eval", action="store_true", help="Run periodic bot/teacher evaluations in a non-blocking background CPU subprocess")
    p.add_argument("--eval-workers", type=int, default=4, help="Number of Node workers for --async-eval background evaluator")
    p.add_argument("--eval-only-ckpt", type=str, default=None, help="Internal: evaluate a single checkpoint on CPU and write JSON result")
    p.add_argument("--eval-result-json", type=str, default=None, help="Internal: output JSON path for --eval-only-ckpt")
    p.add_argument("--no-amp", action="store_true", help="Disable CUDA BF16 mixed-precision autocast")
    p.add_argument("--cpu", action="store_true")
    train(p.parse_args())


if __name__ == "__main__":
    main()
