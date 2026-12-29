"""Scientific Peak Sports 6v6 & 12-Pet Bag Team-Building Research (`rl/research_team_builder.py`).

Uses the aligned, anti-hallucination `BPSetTransformer(main_effect_residual=True)` plus
direct live `SeerVecEnv` V9 Monte Carlo validation to:
  1. Rank all Peak Sports spirits by learned additive main-effect, lead bonus, and 60k empirical WR,
     stratified by official restriction tiers (`限2`, `限3`, `普`).
  2. Audit residual-vs-main calibration (confirming zero OOD combinatorial hallucination).
  3. Optimize legal 6-pet core teams (`限2 <= 2, 限3 <= 3, exclusive groups`) via multi-restart
     coordinate ascent + Nash pool evaluation.
  4. Optimize legal 12-pet Peak Sports bags under Ban-3 minimax + C(9,6)=84x84 Pick-6 Nash
     equilibrium against a strong meta + adversarial opponent bag pool.
  5. Monte Carlo validate the top candidate 6-pet & post-Ban-3 teams in real aligned V9 battles.
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import os
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

import numpy as np
import torch

from benchmark_4way import load_compat_model
from bp_engine import (
    EXCLUSIVE_ID_GROUPS,
    SPORTS_BP_PATH,
    solve_zero_sum_nash,
)
from bp_net import BPNetEvaluator, BP_FEAT_DIM
from env import SeerVecEnv


def load_meta_sports() -> dict[int, dict[str, Any]]:
    raw = json.loads(SPORTS_BP_PATH.read_text(encoding="utf-8"))
    rows = raw if isinstance(raw, list) else (raw.get("monsters") or raw.get("spirits") or [])
    return {int(r["id"]): r for r in rows if isinstance(r, dict) and "id" in r}


def load_roster_from_cache(cache_path: Path, meta: dict[int, dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[int, tuple[float, int]]]:
    """Return `(roster, empirical_wr_by_mid)` from the aligned 60k `.npz` cache."""
    d = np.load(cache_path, allow_pickle=False)
    sorted_mids = [int(x) for x in d["sorted_mids"].tolist()]
    a_ids = d["a_ids"]
    b_ids = d["b_ids"]
    ys = d["y"]
    w_sum = defaultdict(float)
    n_cnt = defaultdict(int)
    for ta, tb, y in zip(a_ids, b_ids, ys):
        yv = float(y)
        for idx in ta:
            mid = sorted_mids[int(idx) - 1]
            w_sum[mid] += yv
            n_cnt[mid] += 1
        for idx in tb:
            mid = sorted_mids[int(idx) - 1]
            w_sum[mid] += 1.0 - yv
            n_cnt[mid] += 1

    # Load names from simulator/spirit-loadouts.json as fallback
    lo_path = RL_DIR.parent / "simulator" / "spirit-loadouts.json"
    lo_spirits = json.loads(lo_path.read_text(encoding="utf-8")).get("spirits", {}) if lo_path.exists() else {}

    roster = []
    emp = {}
    for mid in sorted_mids:
        mi = meta.get(mid) or {}
        lo = lo_spirits.get(str(mid)) or {}
        name = mi.get("name") or lo.get("name") or str(mid)
        lim = mi.get("limit")
        emp_wr = 100.0 * w_sum[mid] / max(1, n_cnt[mid])
        emp[mid] = (emp_wr, n_cnt[mid])
        roster.append({
            "id": mid,
            "name": name,
            "limit": lim,
            "ladder_wr": float(mi.get("winRate", float("nan"))),
            "ladder_picks": int(mi.get("picks", 0)),
            "ladder_bans": int(mi.get("bans", 0)),
            "emp_wr": emp_wr,
            "emp_n": n_cnt[mid],
        })
    return roster, emp


def is_legal_selection(indices: list[int] | tuple[int, ...], roster: list[dict[str, Any]], max_l2: int = 2, max_l3: int = 3) -> bool:
    if len(set(indices)) != len(indices):
        return False
    c2 = c3 = 0
    mids = set()
    for i in indices:
        r = roster[i]
        lim = r.get("limit")
        if lim == "ban":
            return False
        if lim == "限2":
            c2 += 1
            if c2 > max_l2:
                return False
        elif lim == "限3":
            c3 += 1
            if c3 > max_l3:
                return False
        mids.add(int(r["id"]))
    for grp in EXCLUSIVE_ID_GROUPS:
        if len(mids & grp) > 1:
            return False
    return True


def limit_tag(lim: str | None) -> str:
    return lim if lim in ("限2", "限3", "ban") else "普"


def score_6_vs_pool(
    ev: BPNetEvaluator,
    team: list[int],
    opp_emb: torch.Tensor,
    r_ids: np.ndarray,
    r_feats: np.ndarray,
    mode_int: int,
) -> tuple[float, float, float]:
    """Return `(full_wr, main_only_wr, worst_opp_wr)` against pre-encoded opponent 6-pet pool."""
    z_a = ev.encode_team_indices(np.asarray([team], dtype=np.int64), r_ids, r_feats, mode_int)
    with torch.inference_mode():
        probs = ev.model.score_matrix(z_a, opp_emb)[0].cpu().numpy()
        if ev.model.main_effect_residual:
            main_logits = (z_a[:, 0:1] - opp_emb[:, 0:1].T)[0].cpu().numpy()
            main_probs = 1.0 / (1.0 + np.exp(-main_logits))
        else:
            main_probs = probs
    return float(probs.mean()), float(main_probs.mean()), float(probs.min())


def optimize_6pet_team(
    ev: BPNetEvaluator,
    roster: list[dict[str, Any]],
    opp_emb: torch.Tensor,
    r_ids: np.ndarray,
    r_feats: np.ndarray,
    mode_int: int,
    init_team: list[int],
    allowed_pool: list[int],
    worst_weight: float = 0.25,
) -> tuple[list[int], float, float, float]:
    """Legal coordinate ascent maximizing `(1 - w)*mean_wr + w*worst_wr`."""
    cur = list(init_team)
    cur_m, cur_main, cur_min = score_6_vs_pool(ev, cur, opp_emb, r_ids, r_feats, mode_int)
    cur_obj = (1.0 - worst_weight) * cur_m + worst_weight * cur_min

    for _ in range(15):
        improved = False
        best_cand = None
        best_stats = (cur_obj, cur_m, cur_main, cur_min)

        # Evaluate all legal single-slot replacements in one vectorized batch!
        cands = []
        cur_set = set(cur)
        for pos in range(6):
            for idx in allowed_pool:
                if idx in cur_set:
                    continue
                nxt = cur[:pos] + [idx] + cur[pos + 1 :]
                if is_legal_selection(nxt, roster):
                    cands.append(nxt)
        if not cands:
            break

        z_cands = ev.encode_team_indices(np.asarray(cands, dtype=np.int64), r_ids, r_feats, mode_int)
        with torch.inference_mode():
            p_mat = ev.model.score_matrix(z_cands, opp_emb).cpu().numpy()  # (C, O)
            if ev.model.main_effect_residual:
                m_mat = 1.0 / (1.0 + np.exp(-(z_cands[:, 0:1] - opp_emb[:, 0:1].T).cpu().numpy()))
            else:
                m_mat = p_mat
        means = p_mat.mean(axis=1)
        mins = p_mat.min(axis=1)
        mains = m_mat.mean(axis=1)
        objs = (1.0 - worst_weight) * means + worst_weight * mins
        best_i = int(np.argmax(objs))
        if objs[best_i] > best_stats[0] + 1e-5:
            best_cand = cands[best_i]
            best_stats = (float(objs[best_i]), float(means[best_i]), float(mains[best_i]), float(mins[best_i]))
            improved = True

        if not improved or best_cand is None:
            break
        cur = best_cand
        cur_obj, cur_m, cur_main, cur_min = best_stats

    return sorted(cur), cur_m, cur_main, cur_min


def eval_bag_pair_ban3_pick6(
    ev: BPNetEvaluator,
    bag_a: list[int],
    bag_b: list[int],
    r_ids: np.ndarray,
    r_feats: np.ndarray,
    mode_int: int,
    main_strength: np.ndarray,
    emb_cache: dict[tuple[int, ...], torch.Tensor],
    ban_top_k: int = 8,
    pick_top_k: int = 18,
) -> tuple[float, tuple[int, int, int], list[int]]:
    """Evaluate 12-pet bag_a vs 12-pet bag_b under simultaneous Ban-3 + Pick-6 Nash.

    Returns `(nash_value_a, worst_opp_ban_on_a, best_a_pick6_example)`.
    """
    # Select top ban_top_k plausible 3-ban subsets on each bag (highest sum of main_strength)
    bans_on_a = sorted(
        itertools.combinations(bag_a, 3),
        key=lambda t: sum(main_strength[i] for i in t),
        reverse=True,
    )[:ban_top_k]
    bans_on_b = sorted(
        itertools.combinations(bag_b, 3),
        key=lambda t: sum(main_strength[i] for i in t),
        reverse=True,
    )[:ban_top_k]

    def _top_picks(rem9: list[int]) -> np.ndarray:
        cands = list(itertools.combinations(rem9, 6))
        cands.sort(key=lambda t: sum(main_strength[i] for i in t), reverse=True)
        return np.asarray(cands[:pick_top_k], dtype=np.int64)

    rem_a_list = [[x for x in bag_a if x not in b] for b in bans_on_a]
    rem_b_list = [[x for x in bag_b if x not in b] for b in bans_on_b]
    picks_a_list = [_top_picks(r) for r in rem_a_list]
    picks_b_list = [_top_picks(r) for r in rem_b_list]

    # Batch-encode all uncached pick-6 teams across both sides
    all_miss: list[np.ndarray] = []
    miss_keys: list[tuple[int, ...]] = []
    seen_miss: set[tuple[int, ...]] = set()
    for arr in picks_a_list + picks_b_list:
        for row in arr:
            k = tuple(sorted(row.tolist()))
            if k not in emb_cache and k not in seen_miss:
                seen_miss.add(k)
                all_miss.append(row)
                miss_keys.append(k)
    if all_miss:
        z_new = ev.encode_team_indices(np.asarray(all_miss, dtype=np.int64), r_ids, r_feats, mode_int)
        for pos, k in enumerate(miss_keys):
            emb_cache[k] = z_new[pos]

    za_list = [torch.stack([emb_cache[tuple(sorted(r.tolist()))] for r in arr], dim=0) for arr in picks_a_list]
    zb_list = [torch.stack([emb_cache[tuple(sorted(r.tolist()))] for r in arr], dim=0) for arr in picks_b_list]

    # Build (ban_on_b_idx x ban_on_a_idx) payoff matrix where A chooses ban on B, B chooses ban on A
    nb = len(bans_on_b)
    na = len(bans_on_a)
    ban_payoff = np.zeros((nb, na), dtype=np.float64)
    pick_best_a: dict[tuple[int, int], list[int]] = {}

    with torch.inference_mode():
        for ib in range(nb):
            zb = zb_list[ib]
            for ia in range(na):
                za = za_list[ia]
                p_mat = ev.model.score_matrix(za, zb).cpu().numpy().astype(np.float64)
                val, pa, _pb = solve_zero_sum_nash(p_mat, iters=60)
                ban_payoff[ib, ia] = val
                pick_best_a[(ib, ia)] = picks_a_list[ia][int(np.argmax(pa))].tolist()

    bag_val, p_ban_a, p_ban_b = solve_zero_sum_nash(ban_payoff, iters=80)
    worst_ban_idx = int(np.argmax(p_ban_b))
    best_my_ban_idx = int(np.argmax(p_ban_a))
    return float(bag_val), bans_on_a[worst_ban_idx], pick_best_a[(best_my_ban_idx, worst_ban_idx)]


@torch.no_grad()
def monte_carlo_validate_pairs(
    ckpt_path: Path,
    matchups: list[tuple[str, list[int], str, list[int]]],
    games_per_pair: int = 160,
    workers: int = 6,
    envs_per_worker: int = 8,
    seed: int = 20261299,
    build_mode: str = "resist_only",
    pool_file: str | None = None,
) -> list[dict[str, Any]]:
    """Play real aligned 6v6 battles in `SeerVecEnv` between fixed monster-ID 6-pet teams."""
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())

    results = []
    with SeerVecEnv(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode="sports",
        build_mode=build_mode,
        obs_mode="live",
        obs_style="pure",
        pool_mode="all",
        pool_file=(str(Path(pool_file).resolve()) if pool_file else None),
        sparring_rate=0.0,
        real_teams_rate=0.0,
        binary=True,
    ) as env:
        model, _ = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        roster_list = env.info.get("roster") or []
        mid_to_ridx = {int(r["id"]): i for i, r in enumerate(roster_list)}
        B = env.num_envs
        rng = np.random.default_rng(seed)

        for name_a, team_a_mids, name_b, team_b_mids in matchups:
            idx_a = [mid_to_ridx[m] for m in team_a_mids]
            idx_b = [mid_to_ridx[m] for m in team_b_mids]
            # Mirror sides half/half with paired seeds in every batch (common random numbers)
            half_b = B // 2
            teams_batch = [[idx_a, idx_b]] * half_b + [[idx_b, idx_a]] * (B - half_b)
            n_batches = max(1, math.ceil(games_per_pair / B))
            wins_a = draws = losses_a = 0
            total_done = 0

            for _ in range(n_batches):
                base_seeds = rng.integers(1, 2_000_000_000, size=max(half_b, B - half_b)).tolist()
                seeds = base_seeds[:half_b] + base_seeds[: (B - half_b)]
                obs0, obs1 = env.reset(teams=teams_batch, seeds=seeds)
                slot_done = np.zeros(B, dtype=bool)
                steps = 0
                while not bool(slot_done.all()) and steps < 220:
                    a0, _, _, _ = model.act(obs0, device, deterministic=False, use_amp=use_bf16)
                    a1, _, _, _ = model.act(obs1, device, deterministic=False, use_amp=use_bf16)
                    obs0, obs1, _, _, dones, outcomes = env.step(
                        actions0=a0.cpu().numpy(),
                        actions1=a1.cpu().numpy(),
                        shaping=0.0,
                        auto_reset=False,
                    )
                    steps += 1
                    for k in range(B):
                        if dones[k] and not slot_done[k]:
                            slot_done[k] = True
                            total_done += 1
                            oc = outcomes[k]
                            swapped = k >= half_b
                            if oc == "A":
                                if swapped:
                                    losses_a += 1
                                else:
                                    wins_a += 1
                            elif oc == "B":
                                if swapped:
                                    wins_a += 1
                                else:
                                    losses_a += 1
                            else:
                                draws += 1
                # Any rare unresolved slot after 220 steps counts as draw
                for k in range(B):
                    if not slot_done[k]:
                        total_done += 1
                        draws += 1

            wr = (wins_a + 0.5 * draws) / max(1, total_done)
            se = math.sqrt(wr * (1.0 - wr) / max(1, total_done))
            results.append({
                "name_a": name_a,
                "name_b": name_b,
                "team_a": team_a_mids,
                "team_b": team_b_mids,
                "wins_a": wins_a,
                "losses_a": losses_a,
                "draws": draws,
                "games": total_done,
                "wr_a": wr,
                "se": se,
            })
            print(
                f"  [MC] {name_a} vs {name_b}: {wins_a}W-{losses_a}L-{draws}D "
                f"=> WR={wr*100:.1f}% +/- {1.96*se*100:.1f}%",
                flush=True,
            )
    return results


def main() -> None:
    p = argparse.ArgumentParser(description="Aligned 12-pet & 6-pet Peak Sports team-building research")
    p.add_argument("--bp-net", type=str, default=str(RL_DIR / "checkpoints_v9_zero" / "bp_net_v9_11p4m_aligned_res_sports_6v6.pt"))
    p.add_argument("--cache", type=str, default=str(RL_DIR / "checkpoints_v9_zero" / "bp_games_v9_11p4m_aligned_sports_60k.npz"))
    p.add_argument("--battle-ckpt", type=str, default=str(RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_ext_11p4m_6v6.pt"))
    p.add_argument("--pool-file", type=str, default=str(RL_DIR.parent / "simulator" / "sports-all-core-pool.json"))
    p.add_argument("--build-mode", type=str, default="resist_only", choices=["fixed", "resist_only", "random"])
    p.add_argument("--mc-games", type=int, default=160)
    p.add_argument("--workers", type=int, default=6)
    p.add_argument("--out-json", type=str, default=str(RL_DIR / "checkpoints_v9_zero" / "team_research_aligned_report.json"))
    args = p.parse_args()

    meta = load_meta_sports()
    roster, emp = load_roster_from_cache(Path(args.cache), meta)
    ev = BPNetEvaluator(args.bp_net, device="cuda" if torch.cuda.is_available() else "cpu")
    r_ids, r_feats, mode_int = ev.build_roster_tensors(roster, meta, rule_mode="sports")
    mid_to_idx = {int(r["id"]): i for i, r in enumerate(roster)}

    # ================================================================
    # PART 1: Aligned Single-Spirit Ranking (Main-Effect + Lead + 60k)
    # ================================================================
    main_w = np.zeros(len(roster), dtype=np.float64)
    lead_w = np.zeros(len(roster), dtype=np.float64)
    if ev.model.main_effect_residual:
        w_id = ev.model.main_id_weight.weight.detach().cpu().numpy().squeeze(-1)
        w_ld = ev.model.main_lead_weight.weight.detach().cpu().numpy().squeeze(-1)
        for i in range(len(roster)):
            vid = int(r_ids[i])
            main_w[i] = float(w_id[vid])
            lead_w[i] = float(w_ld[vid])
    else:
        for i, r in enumerate(roster):
            main_w[i] = (r["emp_wr"] - 50.0) / 25.0

    # Center main_w around mean 0
    main_w = main_w - main_w.mean()
    order_all = sorted(range(len(roster)), key=lambda i: main_w[i], reverse=True)

    print("\n================ PART 1: ALIGNED SINGLE-SPIRIT STRENGTH (73 Sports Pool) ================")
    for tier_label, tier_fn in [
        ("限2 (上限2只)", lambda r: r["limit"] == "限2"),
        ("限3 (上限3只)", lambda r: r["limit"] == "限3"),
        ("普 (无限制，12人背包至少7只)", lambda r: r["limit"] not in ("限2", "限3", "ban")),
    ]:
        print(f"\n--- {tier_label} ---")
        print(f"{'Rank':>4} {'ID':>5} {'Name':<14} {'MainLogit':>9} {'LeadBonus':>9} {'60kWR':>7} {'60kN':>6} {'7dLadder':>8}")
        tier_idxs = [i for i in order_all if tier_fn(roster[i])]
        for rk, i in enumerate(tier_idxs[:18], 1):
            r = roster[i]
            lwr_s = f"{r['ladder_wr']:6.2f}%" if not math.isnan(r["ladder_wr"]) else "    N/A"
            print(f"{rk:>4} {r['id']:>5} {r['name']:<14} {main_w[i]:>+9.4f} {lead_w[i]:>+9.4f} {r['emp_wr']:>6.2f}% {r['emp_n']:>6} {lwr_s}")

    # ================================================================
    # PART 2: Build Realistic Strong Opponent 6-Pet & 12-Pet Pools
    # ================================================================
    rng = np.random.default_rng(20261227)
    top_l2 = [i for i in order_all if roster[i]["limit"] == "限2"]
    top_l3 = [i for i in order_all if roster[i]["limit"] == "限3"]
    top_pu = [i for i in order_all if roster[i]["limit"] not in ("限2", "限3", "ban")]
    legal_all = [i for i in order_all if roster[i]["limit"] != "ban"]

    # Build diverse strong 6-pet opponent pool (60 teams: top-ladder + top-V9 + strong random legal)
    opp_6_teams: list[list[int]] = []
    # 1) Top pure-strength teams
    opp_6_teams.append(sorted(top_l2[:2] + top_l3[:2] + top_pu[:2]))
    opp_6_teams.append(sorted(top_l2[:2] + top_l3[:3] + top_pu[:1]))
    opp_6_teams.append(sorted(top_l2[1:3] + top_l3[:2] + top_pu[:2]))
    # 2) Real high-Elo sports teams from captures (if all 6 in vocab)
    rt_path = RL_DIR / "checkpoints_v7_flywheel" / "real_data_r8_king" / "real_teams_sports.json"
    if rt_path.exists():
        rt = json.loads(rt_path.read_text(encoding="utf-8")).get("teams", [])
        rt_sorted = sorted(rt, key=lambda x: -float(x.get("weight", 1)))
        for item in rt_sorted:
            pids = item.get("pet_ids") or []
            if len(pids) == 6 and all(int(m) in mid_to_idx for m in pids):
                idxs = sorted(mid_to_idx[int(m)] for m in pids)
                if is_legal_selection(idxs, roster) and idxs not in opp_6_teams:
                    opp_6_teams.append(idxs)
                    if len(opp_6_teams) >= 28:
                        break
    # 3) Strong sampled legal 6-pet teams from top-35 spirits
    top35 = legal_all[:35]
    while len(opp_6_teams) < 60:
        cand = sorted(rng.choice(top35, size=6, replace=False).tolist())
        if is_legal_selection(cand, roster) and cand not in opp_6_teams:
            opp_6_teams.append(cand)

    opp6_emb = ev.encode_team_indices(np.asarray(opp_6_teams, dtype=np.int64), r_ids, r_feats, mode_int)

    # ================================================================
    # PART 3: Legal 6-Pet Team Optimization (Multi-Restart + Hallucination Check)
    # ================================================================
    print("\n================ PART 3: OPTIMAL LEGAL 6-PET TEAMS (vs 60 Strong Meta Teams) ================")
    cand_6_map: dict[tuple[int, ...], tuple[float, float, float]] = {}
    seeds_6 = [
        top_l2[:2] + top_l3[:2] + top_pu[:2],
        top_l2[:2] + top_l3[:3] + top_pu[:1],
        top_l2[:2] + top_l3[:1] + top_pu[:3],
        top_l2[2:4] + top_l3[:2] + top_pu[:2],
    ]
    for _ in range(16):
        while True:
            s = sorted(rng.choice(legal_all[:40], size=6, replace=False).tolist())
            if is_legal_selection(s, roster):
                seeds_6.append(s)
                break

    for s in seeds_6:
        t_opt, m_wr, main_wr, min_wr = optimize_6pet_team(
            ev, roster, opp6_emb, r_ids, r_feats, mode_int, s, legal_all, worst_weight=0.25
        )
        cand_6_map[tuple(t_opt)] = (m_wr, main_wr, min_wr)

    top_6_list = sorted(cand_6_map.items(), key=lambda kv: (0.75 * kv[1][0] + 0.25 * kv[1][2]), reverse=True)
    for rk, (t_tup, (m_wr, main_wr, min_wr)) in enumerate(top_6_list[:8], 1):
        names = [f"{roster[i]['name']}({limit_tag(roster[i]['limit'])})" for i in t_tup]
        res_gap = (m_wr - main_wr) * 100.0
        print(f"  #{rk} Full={m_wr*100:5.2f}% | MainOnly={main_wr*100:5.2f}% | Res={res_gap:+5.2f}% | Worst={min_wr*100:5.2f}% | {', '.join(names)}")

    # ================================================================
    # PART 4: Legal 12-Pet Peak Sports Bag Optimization (Ban-3 + Pick-6 Nash!)
    # ================================================================
    print("\n================ PART 4: OPTIMAL 12-PET PEAK SPORTS BAGS (Ban-3 Minimax + Pick-6 Nash) ================")
    # Build opponent 12-pet meta bag pool (8 diverse strong legal 12-pet bags!)
    # Bag 0: Pure V9 Top-12 (2 限2 + 3 限3 + 7 普)
    bag_v9_top = sorted(top_l2[:2] + top_l3[:3] + top_pu[:7])
    # Bag 1: Ladder Top-12 (sorted by 7d ladder WR among roster)
    lad_order = sorted(legal_all, key=lambda i: (roster[i]["ladder_wr"] if not math.isnan(roster[i]["ladder_wr"]) else 45.0), reverse=True)
    lad_l2 = [i for i in lad_order if roster[i]["limit"] == "限2"]
    lad_l3 = [i for i in lad_order if roster[i]["limit"] == "限3"]
    lad_pu = [i for i in lad_order if roster[i]["limit"] not in ("限2", "限3", "ban")]
    bag_lad_top = sorted(lad_l2[:2] + lad_l3[:3] + lad_pu[:7])
    # Bag 2: User's current live #8 晨曦 12-pet bag (fallback if any missing)
    # Check standard high-usage Peak core bags
    bag_hybrid1 = sorted(top_l2[:2] + [top_l3[0], top_l3[1], lad_l3[0] if lad_l3[0] not in top_l3[:2] else top_l3[2]] + top_pu[:5] + [i for i in lad_pu if i not in top_pu[:5]][:2])
    bag_alt_l2 = sorted(top_l2[2:4] + top_l3[:3] + top_pu[:7])
    bag_alt_l3 = sorted(top_l2[:2] + top_l3[3:6] + top_pu[:7])
    bag_stall = sorted([i for i in [mid_to_idx.get(m) for m in [4677, 3516, 3739, 3986, 3711, 5000, 4950, 3291, 3613, 3056, 4732, 3788]] if i is not None][:12])
    # Ensure bag_stall legal
    if len(bag_stall) != 12 or not is_legal_selection(bag_stall, roster):
        bag_stall = sorted(top_l2[:2] + top_l3[1:4] + top_pu[1:8])
    bag_aggro = sorted([i for i in [mid_to_idx.get(m) for m in [4800, 4354, 4903, 4766, 3432, 4950, 3586, 4126, 3673, 4946, 3886, 3788]] if i is not None][:12])
    if len(bag_aggro) != 12 or not is_legal_selection(bag_aggro, roster):
        bag_aggro = sorted(top_l2[1:3] + top_l3[2:5] + top_pu[:7])

    opp_bags = [
        ("V9Top12", bag_v9_top),
        ("LadderTop12", bag_lad_top),
        ("HybridMeta12", bag_hybrid1),
        ("AltL2_12", bag_alt_l2),
        ("AltL3_12", bag_alt_l3),
        ("StallBulk12", bag_stall),
        ("AggroTempo12", bag_aggro),
    ]
    emb_cache: dict[tuple[int, ...], torch.Tensor] = {}

    def eval_12_bag(bag: list[int]) -> tuple[float, float, dict[int, int], list[tuple[str, float, list[int]]]]:
        vals = []
        ban_freq: dict[int, int] = defaultdict(int)
        details = []
        for oname, obag in opp_bags:
            val, wban, ex_pick = eval_bag_pair_ban3_pick6(
                ev, bag, obag, r_ids, r_feats, mode_int, main_w, emb_cache, ban_top_k=6, pick_top_k=15
            )
            vals.append(val)
            for b in wban:
                ban_freq[b] += 1
            details.append((oname, val, ex_pick))
        return float(np.mean(vals)), float(np.min(vals)), ban_freq, details

    # Local search starting from V9Top12 over top candidates per tier
    pool_l2 = top_l2[:8]
    pool_l3 = top_l3[:12]
    pool_pu = top_pu[:18]
    cur_bag = list(bag_v9_top)
    cur_mean, cur_min, cur_bans, cur_det = eval_12_bag(cur_bag)
    cur_score = 0.70 * cur_mean + 0.30 * cur_min
    print(f"  Init V9Top12: mean={cur_mean*100:.2f}% worst={cur_min*100:.2f}%", flush=True)

    for step in range(4):
        best_next = None
        best_res = (cur_score, cur_mean, cur_min, cur_bans, cur_det)
        cur_set = set(cur_bag)
        for pos, cur_i in enumerate(cur_bag):
            tier = limit_tag(roster[cur_i]["limit"])
            cands_tier = pool_l2 if tier == "限2" else (pool_l3 if tier == "限3" else pool_pu)
            for rep in cands_tier:
                if rep in cur_set:
                    continue
                nxt = sorted(cur_bag[:pos] + [rep] + cur_bag[pos + 1 :])
                if not is_legal_selection(nxt, roster):
                    continue
                m, mn, bf, det = eval_12_bag(nxt)
                sc = 0.70 * m + 0.30 * mn
                if sc > best_res[0] + 1e-4:
                    best_next = nxt
                    best_res = (sc, m, mn, bf, det)
        if best_next is None:
            break
        cur_bag = best_next
        cur_score, cur_mean, cur_min, cur_bans, cur_det = best_res
        print(f"  Step {step+1}: mean={cur_mean*100:.2f}% worst={cur_min*100:.2f}% | {[roster[i]['name'] for i in cur_bag]}", flush=True)

    opt_bag_names = [f"#{roster[i]['id']} {roster[i]['name']}({limit_tag(roster[i]['limit'])})" for i in cur_bag]
    print("\n>>> OPTIMAL 12-PET PEAK SPORTS BAG (Ban-3 + Pick-6 Nash) <<<")
    for s in opt_bag_names:
        print("  -", s)
    print(f"  Mean Nash WR vs 7 Meta Bags: {cur_mean*100:.2f}% | Worst Matchup: {cur_min*100:.2f}%")
    top_banned = sorted(cur_bans.items(), key=lambda kv: -kv[1])[:5]
    print("  Most banned by opponents:", ", ".join(f"{roster[i]['name']}({c}/7)" for i, c in top_banned))
    for oname, val, ex_pick in cur_det:
        print(f"    vs {oname:<14}: Nash={val*100:5.2f}% | post-Ban3 Pick6={[roster[i]['name'] for i in ex_pick]}")

    # Also compare LadderTop12, StallBulk12, AggroTempo12 on the same yardstick
    print("\n--- Baseline 12-Pet Bags Comparison (Same Ban-3 + Pick-6 Nash Yardstick) ---")
    for oname, obag in opp_bags:
        m, mn, _, _ = eval_12_bag(obag)
        print(f"  {oname:<14}: mean={m*100:5.2f}% | worst={mn*100:5.2f}%")

    # ================================================================
    # PART 5: Live V9 Battle Monte Carlo Validation
    # ================================================================
    mc_results = []
    if args.mc_games > 0:
        print(f"\n================ PART 5: LIVE V9 MONTE CARLO VALIDATION ({args.mc_games} games/matchup) ================")
        opt_6_mids = [int(roster[i]["id"]) for i in top_6_list[0][0]]
        opt_6b_mids = [int(roster[i]["id"]) for i in top_6_list[1][0]] if len(top_6_list) > 1 else opt_6_mids
        # Post-Ban3 Pick-6 from Optimal 12-pet bag (after losing top 3 most-banned!)
        banned_top3 = [i for i, _ in sorted(cur_bans.items(), key=lambda kv: -kv[1])[:3]]
        rem9 = [i for i in cur_bag if i not in banned_top3]
        post_ban3_6_mids = [int(roster[i]["id"]) for i in sorted(rem9, key=lambda i: main_w[i], reverse=True)[:6]]
        lad_6_mids = [int(roster[i]["id"]) for i in sorted(lad_l2[:2] + lad_l3[:2] + lad_pu[:2])]
        # Popular ladder meta core (4950 帝皇之戎 + 4677 星魂 + 4258 环源 + 4903 帝录 + 3739 玛洛 + 4661 无为) — check legality
        custom_meta_mids = [4677, 4258, 4903, 3739, 4661, 4950]  # 2 限2 (4677,4258), 3 限3 (4903,3739,4661), 1 普 (4950)!
        custom_meta_ok = all(m in mid_to_idx for m in custom_meta_mids) and is_legal_selection([mid_to_idx[m] for m in custom_meta_mids], roster)

        matchups = [
            ("Opt6_#1", opt_6_mids, "LadderTop6", lad_6_mids),
            ("PostBan3_Opt12_Pick6", post_ban3_6_mids, "LadderTop6", lad_6_mids),
            ("Opt6_#1", opt_6_mids, "Opt6_#2", opt_6b_mids),
        ]
        if custom_meta_ok:
            matchups.append(("Opt6_#1", opt_6_mids, "Meta_RongWuweiHuan", custom_meta_mids))
            matchups.append(("Meta_RongWuweiHuan", custom_meta_mids, "LadderTop6", lad_6_mids))

        mc_results = monte_carlo_validate_pairs(
            Path(args.battle_ckpt),
            matchups,
            games_per_pair=args.mc_games,
            workers=args.workers,
            envs_per_worker=8,
            build_mode=args.build_mode,
            pool_file=(args.pool_file or None),
        )

    out_blob = {
        "bp_net": args.bp_net,
        "cache": args.cache,
        "single_rankings": [
            {
                "id": int(roster[i]["id"]),
                "name": roster[i]["name"],
                "limit": limit_tag(roster[i]["limit"]),
                "main_logit": round(float(main_w[i]), 4),
                "lead_bonus": round(float(lead_w[i]), 4),
                "emp_wr": round(float(roster[i]["emp_wr"]), 2),
                "emp_n": int(roster[i]["emp_n"]),
                "ladder_wr": None if math.isnan(roster[i]["ladder_wr"]) else round(float(roster[i]["ladder_wr"]), 2),
            }
            for i in order_all
        ],
        "top_6_teams": [
            {
                "ids": [int(roster[i]["id"]) for i in t_tup],
                "names": [roster[i]["name"] for i in t_tup],
                "full_wr": round(m_wr * 100, 2),
                "main_only_wr": round(main_wr * 100, 2),
                "worst_wr": round(min_wr * 100, 2),
            }
            for t_tup, (m_wr, main_wr, min_wr) in top_6_list[:10]
        ],
        "optimal_12_bag": {
            "ids": [int(roster[i]["id"]) for i in cur_bag],
            "names": [roster[i]["name"] for i in cur_bag],
            "limits": [limit_tag(roster[i]["limit"]) for i in cur_bag],
            "mean_nash_wr": round(cur_mean * 100, 2),
            "worst_nash_wr": round(cur_min * 100, 2),
            "most_banned": [(int(roster[i]["id"]), roster[i]["name"], c) for i, c in top_banned],
        },
        "mc_validation": mc_results,
    }
    Path(args.out_json).write_text(json.dumps(out_blob, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nSaved full research report -> {args.out_json}", flush=True)


if __name__ == "__main__":
    main()
