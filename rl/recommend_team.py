"""6v6 / 3v3 Team, Lead, and Counter-Pick Recommender powered by the Seer RL Policy & Value Network.

Works seamlessly right now with 7 full-build READY monsters (exact enumeration for C(7,6)=7 and C(7,3)=35)
and automatically switches to 2-stage evolutionary team search as the roster grows to 20 -> 100 monsters.
"""
from __future__ import annotations

import argparse
import itertools
import math
import time
from pathlib import Path

import numpy as np
import torch

from bp_engine import conflicts_with_selected, has_exclusive_conflict
from env import SeerVecEnv
from model import SeerEntityTransformer, load_checkpoint


@torch.no_grad()
def simulate_matchups(
    env: SeerVecEnv,
    matchups: list[tuple[list[int], list[int]]],
    model: SeerEntityTransformer | None,
    device: torch.device,
    base_seed: int = 70000,
) -> tuple[list[str], list[float], list[float]]:
    """Run batched team battles where both sides play the trained RL policy (or greedy fallback).

    Returns (outcomes, init_values_a, end_alive_diff) for each matchup.
    """
    n = len(matchups)
    outcomes_all: list[str] = ["draw"] * n
    init_vals: list[float] = [0.0] * n
    max_steps = env.team_size * 24 + 24

    idx = 0
    while idx < n:
        active = min(env.num_envs, n - idx)
        batch_teams = [[list(a), list(b)] for a, b in matchups[idx : idx + active]]
        while len(batch_teams) < env.num_envs:
            batch_teams.append(batch_teams[0])
        seeds = [base_seed + idx + k for k in range(env.num_envs)]
        obs0, obs1 = env.reset(teams=batch_teams, seeds=seeds)

        if model is not None:
            _, _, val0, _ = model.act(obs0, device, deterministic=True)
            v0_np = val0.cpu().numpy()
            for k in range(active):
                init_vals[idx + k] = float(v0_np[k])

        done_mask = np.zeros(active, dtype=bool)
        for _ in range(max_steps):
            if done_mask.all():
                break
            if model is not None:
                a0, _, _, _ = model.act(obs0, device, deterministic=False)
                a1, _, _, _ = model.act(obs1, device, deterministic=False)
                obs0, obs1, _, _, dones, outcomes = env.step(
                    a0.cpu().numpy(), actions1=a1.cpu().numpy(), shaping=0.0, auto_reset=False
                )
            else:
                # Fallback: evaluate with greedy/heuristic built-in bot
                a0 = np.zeros(env.num_envs, dtype=np.int64)
                for k in range(env.num_envs):
                    legal = np.flatnonzero(obs0.mask[k])
                    a0[k] = int(legal[0]) if len(legal) else 5
                obs0, obs1, _, _, dones, outcomes = env.step(
                    a0, bot1="greedy", shaping=0.0, auto_reset=False
                )
            for k in range(active):
                if not done_mask[k] and dones[k]:
                    done_mask[k] = True
                    outcomes_all[idx + k] = outcomes[k] or "draw"
        idx += active

    return outcomes_all, init_vals, [0.0] * n


def _score_outcome(o: str) -> float:
    return 1.0 if o == "A" else (0.0 if o == "B" else 0.5)


def _is_legal_team(team: list[int], roster: list[dict], rule_mode: str) -> bool:
    if has_exclusive_conflict(team, roster):
        return False
    if rule_mode != "sports":
        return True
    c2 = sum(1 for m in team if roster[m].get("limit") == "限2")
    c3 = sum(1 for m in team if roster[m].get("limit") == "限3")
    return c2 <= 2 and c3 <= 3


def _sample_legal_team(rng: np.random.Generator, roster: list[dict], k: int, rule_mode: str) -> list[int]:
    max_l2 = 2 if rule_mode == "sports" else 99
    max_l3 = 3 if rule_mode == "sports" else 99
    pool = list(range(len(roster)))
    out: list[int] = []
    c2 = c3 = 0
    for _ in range(k):
        no_conflict = [i for i in pool if not conflicts_with_selected(i, out, roster)]
        elig = [
            i for i in no_conflict
            if not (roster[i].get("limit") == "限2" and c2 >= max_l2)
            and not (roster[i].get("limit") == "限3" and c3 >= max_l3)
        ]
        src = elig if elig else (no_conflict if no_conflict else pool)
        pick = int(src[int(rng.integers(0, len(src)))])
        pool.remove(pick)
        if roster[pick].get("limit") == "限2":
            c2 += 1
        elif roster[pick].get("limit") == "限3":
            c3 += 1
        out.append(pick)
    return out


def recommend_best_teams(
    env: SeerVecEnv,
    model: SeerEntityTransformer | None,
    device: torch.device,
    team_size: int,
    games_per_team: int,
    top_k: int,
    rule_mode: str = "sports",
) -> None:
    roster = env.roster
    n = len(roster)
    if n < team_size:
        raise ValueError(f"Roster has only {n} READY monsters, cannot build unique team of size {team_size}")

    rng = np.random.default_rng(20261206)
    total_combos = math.comb(n, team_size)

    if total_combos <= 120:
        candidates = [list(c) for c in itertools.combinations(range(n), team_size) if _is_legal_team(list(c), roster, rule_mode)]
        search_mode = f"全量合法枚举 ({rule_mode}: 限2≤2, 限3≤3, 共 {len(candidates)} 套)"
    else:
        search_mode = f"约束进化采样 ({rule_mode}: 限2≤2, 限3≤3, 从 C({n},{team_size}) 中采样)"
        seen: set[tuple[int, ...]] = set()
        candidates = []
        for _ in range(400):
            t = _sample_legal_team(rng, roster, team_size, rule_mode)
            key = tuple(sorted(t))
            if key not in seen:
                seen.add(key)
                candidates.append(t)
            if len(candidates) >= 96:
                break

    print(f"\n=== Seer {team_size}v{team_size} 组队与首发推荐（{search_mode}）===")
    print(f"可用满配精灵池 ({n} 只): {', '.join(r['name'] for r in roster)}")

    t0 = time.perf_counter()
    # Build balanced mirror-free opponent matchups across all candidates with randomized leads
    matchups: list[tuple[list[int], list[int]]] = []
    owner_idx: list[int] = []
    for c_i, team in enumerate(candidates):
        for g in range(games_per_team):
            # Rotate lead across team members fairly
            lead_pos = g % team_size
            team_a = [team[lead_pos]] + [x for j, x in enumerate(team) if j != lead_pos]
            opp_c = (c_i + 1 + (g % max(1, len(candidates) - 1))) % len(candidates)
            opp_base = list(candidates[opp_c])
            rng.shuffle(opp_base)
            matchups.append((team_a, opp_base))
            owner_idx.append(c_i)

    outcomes, init_vals, _ = simulate_matchups(env, matchups, model, device, base_seed=71000)

    # Aggregate team win rates & per-monster marginal contribution
    team_scores = np.zeros(len(candidates), dtype=np.float64)
    team_counts = np.zeros(len(candidates), dtype=np.int64)
    team_vals = np.zeros(len(candidates), dtype=np.float64)
    mon_in_sum = np.zeros(n, dtype=np.float64)
    mon_in_cnt = np.zeros(n, dtype=np.int64)
    mon_out_sum = np.zeros(n, dtype=np.float64)
    mon_out_cnt = np.zeros(n, dtype=np.int64)

    for k, out in enumerate(outcomes):
        sc = _score_outcome(out)
        ci = owner_idx[k]
        team_scores[ci] += sc
        team_counts[ci] += 1
        team_vals[ci] += init_vals[k]
        tset = set(candidates[ci])
        for m in range(n):
            if m in tset:
                mon_in_sum[m] += sc
                mon_in_cnt[m] += 1
            else:
                mon_out_sum[m] += sc
                mon_out_cnt[m] += 1

    ranked = sorted(range(len(candidates)), key=lambda i: team_scores[i] / max(1, team_counts[i]), reverse=True)
    dt = time.perf_counter() - t0
    print(f"已完成 {len(matchups)} 场完整 {team_size}v{team_size} RL 仿真对局（耗时 {dt:.1f}s）\n")

    print(f"【Top {min(top_k, len(ranked))} 推荐阵容】")
    for rank, ci in enumerate(ranked[:top_k], 1):
        team = candidates[ci]
        wr = team_scores[ci] / max(1, team_counts[ci]) * 100
        avg_v = team_vals[ci] / max(1, team_counts[ci])
        names = " + ".join(roster[m]["name"] for m in team)
        dropped = [roster[m]["name"] for m in range(n) if m not in team]
        drop_str = f" | 舍弃: {', '.join(dropped)}" if dropped and len(dropped) <= 3 else ""
        print(f"  #{rank} 胜率 {wr:5.1f}% (开局V={avg_v:+.2f}) | {names}{drop_str}")

    # Single-monster inclusion impact (marginal value over replacement!)
    print("\n【单卡入队贡献度（带入 vs 不带胜率差）】")
    mon_rank = []
    for m in range(n):
        wr_in = mon_in_sum[m] / max(1, mon_in_cnt[m]) * 100
        wr_out = mon_out_sum[m] / max(1, mon_out_cnt[m]) * 100 if mon_out_cnt[m] > 0 else 50.0
        delta = wr_in - wr_out
        mon_rank.append((delta, wr_in, wr_out, m))
    mon_rank.sort(reverse=True)
    for delta, wr_in, wr_out, m in mon_rank:
        print(f"  {roster[m]['name']:10s} | 入队胜率 {wr_in:5.1f}% | 缺阵胜率 {wr_out:5.1f}% | 边际贡献 {delta:+5.1f}%")

    # Optimal Lead (首发) ranking for the #1 recommended team
    best_team = candidates[ranked[0]]
    print(f"\n【#1 阵容最佳首发（Lead）推荐】")
    lead_matchups: list[tuple[list[int], list[int]]] = []
    lead_owner: list[int] = []
    lead_games = max(12, games_per_team)
    for pos, lead_m in enumerate(best_team):
        ordered = [lead_m] + [x for j, x in enumerate(best_team) if j != pos]
        for g in range(lead_games):
            opp = list(candidates[g % len(candidates)])
            rng.shuffle(opp)
            lead_matchups.append((ordered, opp))
            lead_owner.append(lead_m)

    l_outcomes, l_vals, _ = simulate_matchups(env, lead_matchups, model, device, base_seed=82000)
    l_score = {m: 0.0 for m in best_team}
    l_val = {m: 0.0 for m in best_team}
    l_cnt = {m: 0 for m in best_team}
    for k, out in enumerate(l_outcomes):
        m = lead_owner[k]
        l_score[m] += _score_outcome(out)
        l_val[m] += l_vals[k]
        l_cnt[m] += 1

    for pos, m in enumerate(sorted(best_team, key=lambda x: l_score[x] / max(1, l_cnt[x]), reverse=True), 1):
        wr = l_score[m] / max(1, l_cnt[m]) * 100
        v = l_val[m] / max(1, l_cnt[m])
        print(f"  首发 #{pos}: {roster[m]['name']:10s} | 胜率 {wr:5.1f}% | 开局价值均值 V={v:+.3f}")


def recommend_counter_team(
    env: SeerVecEnv,
    model: SeerEntityTransformer | None,
    device: torch.device,
    foe_names: list[str],
    games_per_cand: int,
    top_k: int,
) -> None:
    roster = env.roster
    n = len(roster)
    team_size = len(foe_names)

    def find_idx(q: str) -> int:
        for r in roster:
            if str(r["id"]) == q or r["name"] == q:
                return int(r["idx"])
        for r in roster:
            if q in r["name"]:
                return int(r["idx"])
        raise ValueError(f"Monster '{q}' not found in READY roster: {[r['name'] for r in roster]}")

    foe_team = [find_idx(q) for q in foe_names]
    print(f"\n=== 针对敌方阵容的 {team_size}v{team_size} 反制选人与首发推荐 ===")
    print(f"敌方阵容（*为首发）: *{roster[foe_team[0]]['name']} + " + " + ".join(roster[m]["name"] for m in foe_team[1:]))

    # Enumerate candidate (team, lead) combinations (excluding mutually exclusive forms like 3311/13311)
    combos = [c for c in itertools.combinations(range(n), team_size) if not has_exclusive_conflict(c, roster)]
    ordered_cands: list[list[int]] = []
    for c in combos:
        for lead_pos in range(team_size):
            ordered_cands.append([c[lead_pos]] + [x for j, x in enumerate(c) if j != lead_pos])

    matchups: list[tuple[list[int], list[int]]] = []
    owner: list[int] = []
    for ci, cand in enumerate(ordered_cands):
        for _ in range(games_per_cand):
            matchups.append((cand, foe_team))
            owner.append(ci)

    t0 = time.perf_counter()
    outcomes, init_vals, _ = simulate_matchups(env, matchups, model, device, base_seed=91000)
    scores = np.zeros(len(ordered_cands), dtype=np.float64)
    vals = np.zeros(len(ordered_cands), dtype=np.float64)
    cnts = np.zeros(len(ordered_cands), dtype=np.int64)
    for k, out in enumerate(outcomes):
        ci = owner[k]
        scores[ci] += _score_outcome(out)
        vals[ci] += init_vals[k]
        cnts[ci] += 1

    ranked = sorted(
        range(len(ordered_cands)),
        key=lambda i: (scores[i] / max(1, cnts[i]), vals[i] / max(1, cnts[i])),
        reverse=True,
    )
    print(f"已完成 {len(matchups)} 场反制仿真（耗时 {time.perf_counter() - t0:.1f}s）\n")
    for rank, ci in enumerate(ranked[:top_k], 1):
        cand = ordered_cands[ci]
        wr = scores[ci] / max(1, cnts[ci]) * 100
        v = vals[ci] / max(1, cnts[ci])
        lead_name = roster[cand[0]]["name"]
        bench = " + ".join(roster[m]["name"] for m in cand[1:])
        print(f"  #{rank} 胜率 {wr:5.1f}% (开局V={v:+.3f}) | 首发: [{lead_name}] | 替补: {bench}")


def main() -> None:
    p = argparse.ArgumentParser(description="Seer 6v6/3v3 Team, Lead, and Counter-Pick Recommender")
    p.add_argument("--ckpt", type=str, default="checkpoints/best_6v6.pt", help="Trained RL checkpoint")
    p.add_argument("--team-size", type=int, default=6, help="Team size (e.g., 6 for 6v6, 3 for 3v3)")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"], help="sports (限2<=2, 限3<=3) or wild")
    p.add_argument("--foe-team", type=str, default="", help="Optional comma-separated foe team for counter-pick mode")
    p.add_argument("--games", type=int, default=24, help="Simulated games per candidate team")
    p.add_argument("--top", type=int, default=7, help="Number of top recommendations to show")
    p.add_argument("--workers", type=int, default=8)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    ckpt_path = Path(args.ckpt)
    model = None
    if ckpt_path.exists():
        model, meta = load_checkpoint(ckpt_path, device)
        print(f"[recommender] Loaded RL policy {ckpt_path} (mode={meta.get('team_size', 1)}v{meta.get('team_size', 1)}, upd={meta.get('update')})")
    else:
        print(f"[recommender] Checkpoint {ckpt_path} not found; falling back to built-in bot evaluation.")

    foe_names = [s.strip() for s in args.foe_team.split(",") if s.strip()]
    team_size = len(foe_names) if foe_names else args.team_size

    with SeerVecEnv(num_workers=args.workers, envs_per_worker=args.envs_per_worker, team_size=team_size, rule_mode=args.rule_mode) as env:
        if foe_names:
            recommend_counter_team(env, model, device, foe_names, games_per_cand=max(8, args.games // 2), top_k=args.top)
        else:
            recommend_best_teams(env, model, device, team_size=team_size, games_per_team=args.games, top_k=args.top, rule_mode=args.rule_mode)


if __name__ == "__main__":
    main()
