"""Seer Peak 6v6 (12-Ban-3-Pick-6) Competitive 12-Bag Recommender & Live BP Advisor.

Modes:
  1. Optimize 12-monster competitive bag (--mode optimize, default):
     Searches legal 12-monster bags (sports: 限2<=2, 限3<=3; wild: unrestricted) via
     evolutionary + 1-swap hill climbing maximizing Post-Ban-3-Pick-6 Nash Win Rate
     against a meta opponent field weighted by real 7-day Seerinfo BP stats.

  2. Live 12v12 BP Advisor (--mode bp --my-bag "..." --opp-bag "..."):
     Given both players' 12-monster bags, solves the simultaneous Ban-3 -> Pick-6 Nash
     equilibrium, outputting Top Ban-3 recommendations, opponent Ban risk on your bag,
     expected Pick-6, and optimal Lead (首发).
     Also supports live post-ban Pick-6 solving via --my-banned "..." --opp-banned "...".

  3. Build/Refresh Empirical Matchup Matrix (--build-matrix):
     Runs parallel simulator battles across all NxN pairs and caches matchup_20p.json.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch

from bp_engine import (
    DEFAULT_MATRIX_PATH,
    MatchupModel,
    bag_limit_counts,
    build_empirical_matchup_matrix,
    build_rl_6v6_matchup_matrix,
    fast_bag_bp_score,
    has_exclusive_conflict,
    is_legal_bag,
    load_meta_bp_priors,
    sample_legal_bag,
    solve_ban3_pick6,
    solve_pick6,
)

ROOT_DIR = Path(__file__).resolve().parent.parent


def load_roster_fast(rule_mode: str = "sports") -> list[dict]:
    """Load the live READY roster from rl/roster.mjs without spinning up multi-worker envs."""
    rm = "wild" if str(rule_mode).strip().lower() == "wild" else "sports"
    code = (
        "import {loadReadyRoster} from './rl/roster.mjs';"
        f"const {{roster}} = loadReadyRoster(null, {{ruleMode: '{rm}'}});"
        "console.log(JSON.stringify(roster.map((r, idx) => "
        "({idx, id: r.id, rank: r.rank, name: r.name, limit: r.limit, role: r.role ?? 'core', exclusiveGroup: r.exclusiveGroup ?? null}))));"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", code],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout.strip().splitlines()[-1])


def fmt_mon(roster: list[dict], idx: int) -> str:
    r = roster[idx]
    lim = r.get("limit")
    return f"{r['name']}[{lim}]" if lim else r["name"]


def parse_monster_list(raw: str, roster: list[dict]) -> list[int]:
    tokens = [t.strip() for t in raw.replace("，", ",").split(",") if t.strip()]
    out: list[int] = []
    for tok in tokens:
        matched = None
        for r in roster:
            if str(r["id"]) == tok or r["name"] == tok:
                matched = int(r["idx"])
                break
        if matched is None:
            cands = [int(r["idx"]) for r in roster if tok in r["name"]]
            if len(cands) == 1:
                matched = cands[0]
            elif len(cands) > 1:
                names = [roster[c]["name"] for c in cands]
                raise ValueError(f"Ambiguous monster query '{tok}': matches {names}")
        if matched is None:
            raise ValueError(f"Unknown READY monster '{tok}'. Available: {[r['name'] for r in roster]}")
        out.append(matched)
    return out


def ensure_matchup_model(
    roster: list[dict],
    rule_mode: str,
    matrix_path: Path,
    rebuild: bool,
    from_6v6_rl: str | None,
    rl_games: int,
    games_per_pair: int,
    workers: int,
    prior_blend: float,
) -> tuple[MatchupModel, dict[int, dict]]:
    priors = load_meta_bp_priors(roster, rule_mode=rule_mode)
    if from_6v6_rl:
        print(f"[bp] Calibrating {len(roster)}x{len(roster)} matchup matrix from 6v6 RL policy ({rl_games} games)...")
        t0 = time.perf_counter()
        prior_M = None
        if matrix_path.exists():
            prior_M = MatchupModel.from_json(matrix_path, roster, bp_priors=None, prior_blend=0.0).M
        _, M = build_rl_6v6_matchup_matrix(
            checkpoint=from_6v6_rl,
            num_games=rl_games,
            workers=workers,
            rule_mode=rule_mode,
            prior_matrix=prior_M,
            save_path=matrix_path,
        )
        print(f"[bp] Saved 6v6 RL-calibrated matchup matrix to {matrix_path} in {time.perf_counter() - t0:.1f}s")
        return MatchupModel(roster, M, bp_priors=priors, prior_blend=prior_blend), priors
    if rebuild or not matrix_path.exists():
        print(f"[bp] Building empirical {len(roster)}x{len(roster)} matchup matrix ({games_per_pair} games/pair)...")
        t0 = time.perf_counter()
        _, M = build_empirical_matchup_matrix(
            games_per_pair=games_per_pair,
            workers=workers,
            save_path=matrix_path,
        )
        print(f"[bp] Saved empirical matchup matrix to {matrix_path} in {time.perf_counter() - t0:.1f}s")
        return MatchupModel(roster, M, bp_priors=priors, prior_blend=prior_blend), priors
    return MatchupModel.from_json(matrix_path, roster, bp_priors=priors, prior_blend=prior_blend), priors


def evaluate_bag_vs_field(
    bag: list[int],
    field: list[list[int]],
    model: MatchupModel,
    top_bans: int = 6,
) -> tuple[float, float]:
    """Return (mean_post_bp_wr, min_post_bp_wr) against the meta opponent bag field."""
    scores = [fast_bag_bp_score(bag, opp, model, top_bans=top_bans) for opp in field]
    return float(np.mean(scores)), float(np.min(scores))


def verify_bags_with_6v6_sim(
    bag_a: list[int],
    opp_bags: list[list[int]],
    model: MatchupModel,
    rule_mode: str,
    checkpoint: str | None,
    games_per_opp: int = 4,
    workers: int = 4,
) -> tuple[float, int]:
    """Tier-2 verification: solve Nash BP vs each opp bag, then simulate actual 6v6 battles!"""
    from env import SeerVecEnv
    from model import load_checkpoint
    from recommend_team import simulate_matchups

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    matchups: list[tuple[list[int], list[int]]] = []
    for opp in opp_bags:
        res = solve_ban3_pick6(bag_a, opp, model, top_bans=10, pick_iters=50, ban_iters=80)
        ta = list(res.expected_pick6.ordered_team_a)
        tb = list(res.expected_pick6.ordered_team_b)
        for _ in range(games_per_opp):
            matchups.append((ta, tb))

    with SeerVecEnv(num_workers=workers, envs_per_worker=8, team_size=6, rule_mode=rule_mode) as env:
        rl_model = None
        if checkpoint and Path(checkpoint).exists():
            try:
                loaded, ck_meta = load_checkpoint(checkpoint, device)
                if ck_meta.get("team_size") == 6 and len(ck_meta.get("roster", [])) == len(env.roster):
                    rl_model = loaded
                    print(f"[bp] Tier-2 6v6 verification using RL checkpoint: {checkpoint}")
                else:
                    print(f"[bp] Checkpoint roster/mode mismatch ({len(ck_meta.get('roster', []))} vs {len(env.roster)}); falling back to heuristic bot.")
            except Exception as exc:
                print(f"[bp] Could not load checkpoint ({exc}); falling back to heuristic bot.")

        if rl_model is not None:
            outcomes, _, _ = simulate_matchups(env, matchups, rl_model, device, base_seed=95000)
        else:
            # Heuristic vs heuristic verification on the exact Nash-picked 6v6 teams
            from train import _pick_curriculum_action

            outcomes = ["draw"] * len(matchups)
            idx = 0
            while idx < len(matchups):
                active = min(env.num_envs, len(matchups) - idx)
                batch = [[list(a), list(b)] for a, b in matchups[idx : idx + active]]
                while len(batch) < env.num_envs:
                    batch.append(batch[0])
                obs0, obs1 = env.reset(teams=batch, seeds=[95000 + idx + k for k in range(env.num_envs)])
                done_mask = np.zeros(active, dtype=bool)
                for _ in range(160):
                    if done_mask.all():
                        break
                    a0 = np.array([_pick_curriculum_action(obs0, k, "heuristic") for k in range(env.num_envs)], dtype=np.int64)
                    a1 = np.array([_pick_curriculum_action(obs1, k, "heuristic") for k in range(env.num_envs)], dtype=np.int64)
                    obs0, obs1, _, _, dones, out = env.step(a0, actions1=a1, shaping=0.0, auto_reset=False)
                    for k in range(active):
                        if not done_mask[k] and dones[k]:
                            done_mask[k] = True
                            outcomes[idx + k] = out[k] or "draw"
                idx += active

    wins = sum(1.0 if o == "A" else (0.5 if o == "draw" else 0.0) for o in outcomes)
    return wins / max(1, len(outcomes)), len(outcomes)


def run_optimize_mode(
    roster: list[dict],
    model: MatchupModel,
    priors: dict[int, dict],
    rule_mode: str,
    field_size: int,
    pop_size: int,
    hill_steps: int,
    top_k: int,
    verify_rl: bool,
    checkpoint: str | None,
    workers: int,
    seed: int,
    bag_pool: str = "core",
) -> None:
    rng = np.random.default_rng(seed)
    n = len(roster)
    if bag_pool == "core":
        my_allowed = [i for i in range(n) if roster[i].get("role", "core") != "sparring"]
        if len(my_allowed) < 12:
            my_allowed = list(range(n))
    else:
        my_allowed = list(range(n))
    my_allowed_set = set(my_allowed)
    meta_weights = np.array([priors[i]["weight"] for i in range(n)], dtype=np.float64)

    # 1) Build realistic meta opponent 12-bag field (weighted by real 7d BP stats; may include sparring opponents)
    field: list[list[int]] = []
    seen_field: set[tuple[int, ...]] = set()
    # Include the canonical top-12 legal meta bag first!
    meta_order = sorted(range(n), key=lambda i: priors[i]["bp"] * priors[i]["win_rate"], reverse=True)
    canon: list[int] = []
    for idx in meta_order:
        if len(canon) < 12 and is_legal_bag(canon + [idx], roster, rule_mode, expected_size=None):
            canon.append(idx)
    canon.sort()
    field.append(canon)
    seen_field.add(tuple(canon))

    for _ in range(field_size * 10):
        if len(field) >= field_size:
            break
        b = sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=meta_weights)
        key = tuple(b)
        if key not in seen_field:
            seen_field.add(key)
            field.append(b)

    spar_cnt = n - len(my_allowed)
    print(f"\n=== 巅峰 6v6（12 进 6 · Ban3 Pick6）12 宠背包推荐（模式: {rule_mode} | 我方池: {bag_pool}）===")
    print(f"我方候选池: {len(my_allowed)} 只（排除陪练 {spar_cnt} 只）| 竞技环境对手池: {len(field)} 套合法 12 宠背包")
    if rule_mode == "sports":
        c2, c3, cu = bag_limit_counts(my_allowed, roster)
        print(f"限制池约束: 限2 <= 2, 限3 <= 3（我方池内含 限2={c2} 只, 限3={c3} 只, 无限制={cu} 只）")

    t0 = time.perf_counter()
    # 2) Initial candidate pool: canonical core bag + strength-weighted + meta-weighted legal 12-bags
    cand_map: dict[tuple[int, ...], tuple[float, float]] = {}
    strength_w = np.exp((model.strength - model.strength.mean()) * 8.0)

    my_canon: list[int] = []
    for idx in meta_order:
        if idx in my_allowed_set and len(my_canon) < 12 and is_legal_bag(my_canon + [idx], roster, rule_mode, expected_size=None):
            my_canon.append(idx)
    my_canon.sort()
    init_bags = [my_canon] if len(my_canon) == 12 else []
    for _ in range(pop_size // 2):
        init_bags.append(sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=strength_w, allowed_indices=my_allowed))
    for _ in range(pop_size - len(init_bags)):
        init_bags.append(sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=meta_weights, allowed_indices=my_allowed))

    for b in init_bags:
        key = tuple(sorted(b))
        if key not in cand_map:
            cand_map[key] = evaluate_bag_vs_field(list(key), field, model, top_bans=6)

    # 3) Local 1-swap hill climbing from top 3 seeds to discover true Ban-resilient optima!
    ranked_seeds = sorted(cand_map.items(), key=lambda kv: kv[1][0], reverse=True)[:3]
    for seed_bag, _ in ranked_seeds:
        cur = list(seed_bag)
        cur_mean, _ = cand_map[seed_bag]
        for _step in range(hill_steps):
            best_neighbor = None
            best_score = cur_mean
            cur_set = set(cur)
            outside = [m for m in my_allowed if m not in cur_set]
            # Evaluate legal 1-swaps (sampled if large)
            swaps = [(out_i, in_m) for out_i in range(12) for in_m in outside]
            rng.shuffle(swaps)
            for out_i, in_m in swaps[:28]:
                nb = cur[:out_i] + [in_m] + cur[out_i + 1 :]
                if not is_legal_bag(nb, roster, rule_mode, expected_size=12):
                    continue
                key = tuple(sorted(nb))
                if key not in cand_map:
                    cand_map[key] = evaluate_bag_vs_field(list(key), field, model, top_bans=6)
                mean_wr, _ = cand_map[key]
                if mean_wr > best_score + 1e-4:
                    best_score = mean_wr
                    best_neighbor = list(key)
            if best_neighbor is None:
                break
            cur = best_neighbor
            cur_mean = best_score

    # 4) Re-score top 8 finalists with higher-precision Ban-3 Nash (top_bans=12)
    prelim = sorted(cand_map.items(), key=lambda kv: kv[1][0], reverse=True)[:8]
    finalists: list[tuple[list[int], float, float, dict[int, float]]] = []
    for key, _ in prelim:
        bag = list(key)
        wrs = []
        ban_risk_sum = {m: 0.0 for m in bag}
        for opp in field:
            res = solve_ban3_pick6(bag, opp, model, top_bans=12, pick_iters=50, ban_iters=80)
            wrs.append(res.nash_win_prob)
            for m, p in res.ban_risk_on_a.items():
                ban_risk_sum[m] += p / len(field)
        finalists.append((bag, float(np.mean(wrs)), float(np.min(wrs)), ban_risk_sum))

    finalists.sort(key=lambda x: x[1], reverse=True)
    dt = time.perf_counter() - t0
    print(f"已评估 {len(cand_map)} 套合法 12 宠背包（含 Ban3->Pick6 纳什博弈求解，耗时 {dt:.1f}s）\n")

    print(f"【Top {min(top_k, len(finalists))} 推荐 12 宠竞技背包】")
    for rank, (bag, mean_wr, min_wr, risk) in enumerate(finalists[:top_k], 1):
        c2, c3, cu = bag_limit_counts(bag, roster)
        sorted_bag = sorted(bag, key=lambda m: risk[m], reverse=True)
        ban_magnets = ", ".join(f"{roster[m]['name']}({risk[m]*100:.0f}%)" for m in sorted_bag[:4])
        bag_str = " + ".join(fmt_mon(roster, m) for m in sorted_bag)
        print(f"  #{rank} BP后纳什胜率 {mean_wr*100:5.1f}% | 最差对局抗Ban底线 {min_wr*100:5.1f}% | 结构(限2:{c2}/限3:{c3}/无:{cu})")
        print(f"     阵容: {bag_str}")
        print(f"     吃Ban热点: {ban_magnets}")

    # Per-monster inclusion value across searched bags
    print("\n【单卡 12 宠背包价值 & 对局强度一览】")
    in_sum = np.zeros(n)
    in_cnt = np.zeros(n)
    out_sum = np.zeros(n)
    out_cnt = np.zeros(n)
    for key, (mean_wr, _) in cand_map.items():
        s = set(key)
        for m in range(n):
            if m in s:
                in_sum[m] += mean_wr
                in_cnt[m] += 1
            else:
                out_sum[m] += mean_wr
                out_cnt[m] += 1
    rows = []
    for m in range(n):
        wr_in = in_sum[m] / max(1, in_cnt[m]) * 100
        wr_out = out_sum[m] / max(1, out_cnt[m]) * 100 if out_cnt[m] > 0 else 50.0
        rows.append((model.strength[m] * 100, wr_in - wr_out, wr_in, m))
    rows.sort(reverse=True)
    for str_wr, delta, wr_in, m in rows:
        lim = roster[m].get("limit") or "—"
        bp_wr = priors[m]["win_rate"] * 100
        print(f"  {roster[m]['name']:10s} ({lim:3s}) | 综合对位 {str_wr:5.1f}% | 7d胜率 {bp_wr:5.2f}% | 带包胜率 {wr_in:5.1f}% ({delta:+4.1f}%)")

    if verify_rl and finalists:
        top_bag = finalists[0][0]
        print("\n【Tier-2 实战 6v6 仿真复核（#1 推荐背包 vs 主流对手背包）】")
        sim_wr, n_games = verify_bags_with_6v6_sim(
            top_bag, field[:6], model, rule_mode=rule_mode, checkpoint=checkpoint, games_per_opp=4, workers=workers
        )
        print(f"  实战 6v6 胜率: {sim_wr*100:5.1f}%（共 {n_games} 局完整 6v6 对战，BP 后按纳什推荐 Pick-6 与首发）")


def run_bp_mode(
    roster: list[dict],
    model: MatchupModel,
    rule_mode: str,
    my_bag_raw: str,
    opp_bag_raw: str,
    my_banned_raw: str | None,
    opp_banned_raw: str | None,
    top_bans: int,
) -> None:
    my_bag = parse_monster_list(my_bag_raw, roster)
    opp_bag = parse_monster_list(opp_bag_raw, roster)

    for label, bag in [("我方背包", my_bag), ("对手背包", opp_bag)]:
        if len(bag) != 12 or len(set(bag)) != 12:
            raise ValueError(f"{label} 必须包含 12 只不重复精灵（当前 {len(bag)} 只）")
        if not is_legal_bag(bag, roster, rule_mode, expected_size=12):
            c2, c3, _ = bag_limit_counts(bag, roster)
            excl = " + 含互斥形态(如 3311/13311)" if has_exclusive_conflict(bag, roster) else ""
            print(f"[警告] {label} 不符合 {rule_mode} 合法约束（限2={c2}/2, 限3={c3}/3{excl}），仍继续求解 BP。")

    print(f"\n=== 巅峰 6v6 实时 BP 决策顾问（模式: {rule_mode}）===")
    print("我方 12 宠:", " / ".join(fmt_mon(roster, m) for m in my_bag))
    print("对手 12 宠:", " / ".join(fmt_mon(roster, m) for m in opp_bag))

    # Post-ban Pick-6 mode if both bans are already locked in!
    if my_banned_raw and opp_banned_raw:
        my_banned = set(parse_monster_list(my_banned_raw, roster))
        opp_banned = set(parse_monster_list(opp_banned_raw, roster))
        rem_a = [m for m in my_bag if m not in my_banned]
        rem_b = [m for m in opp_bag if m not in opp_banned]
        print("\n【Ban 位已锁定 -> 精确 9 选 6（C(9,6)=84×84）纳什求解】")
        print("我方被 Ban:", ", ".join(roster[m]["name"] for m in my_banned))
        print("对手被 Ban:", ", ".join(roster[m]["name"] for m in opp_banned))
        pk = solve_pick6(rem_a, rem_b, model, nash_iters=160)
        _print_pick6(roster, pk)
        return

    t0 = time.perf_counter()
    res = solve_ban3_pick6(my_bag, opp_bag, model, top_bans=top_bans, pick_iters=80, ban_iters=140)
    dt = time.perf_counter() - t0
    print(f"\n【12 禁 3 纳什均衡求解完成（耗时 {dt:.2f}s）】")
    print(f"  BP 前理论纳什胜率: {res.nash_win_prob*100:5.1f}%")

    print("\n【推荐我方 Ban-3（针对对手 12 宠）】")
    for rank, (b3, prob, ev) in enumerate(res.top_bans_a, 1):
        names = " + ".join(fmt_mon(roster, m) for m in b3)
        print(f"  #{rank} 纳什权重 {prob*100:5.1f}% | 预期胜率 {ev*100:5.1f}% | Ban: {names}")

    prio_sorted = sorted(res.ban_priority_on_b.items(), key=lambda x: x[1], reverse=True)
    print("  单卡必 Ban 优先级:", ", ".join(f"{roster[m]['name']}({p*100:.0f}%)" for m, p in prio_sorted[:6]))

    print("\n【预判对手 Ban-3（针对我方 12 宠）】")
    for rank, (b3, prob, ev_for_a) in enumerate(res.top_bans_b[:3], 1):
        names = " + ".join(fmt_mon(roster, m) for m in b3)
        print(f"  #{rank} 对手权重 {prob*100:5.1f}% | 我方胜率 {ev_for_a*100:5.1f}% | 预判对手 Ban: {names}")
    risk_sorted = sorted(res.ban_risk_on_a.items(), key=lambda x: x[1], reverse=True)
    print("  我方最易吃 Ban:", ", ".join(f"{roster[m]['name']}({p*100:.0f}%)" for m, p in risk_sorted[:6]))

    print("\n【基于首选互 Ban 后的 9 选 6 与首发推荐】")
    _print_pick6(roster, res.expected_pick6)


def _print_pick6(roster: list[dict], pk) -> None:
    print(f"  残局 9v9 纳什胜率: {pk.nash_win_prob*100:5.1f}%")
    for rank, (team6, prob, ev) in enumerate(pk.top_picks_a[:3], 1):
        names = " + ".join(roster[m]["name"] for m in team6)
        print(f"  Pick #{rank} 权重 {prob*100:5.1f}% | 胜率 {ev*100:5.1f}% | {names}")
    print(f"  推荐最佳首发 (1号位 Lead): {roster[pk.best_lead_a]['name']}（预判对手首发: {roster[pk.best_lead_b]['name']}）")
    from bp_engine import format_slot_lineup
    print(f"  推荐我方站位 (1-6号位): {format_slot_lineup(roster, pk.ordered_team_a)}")
    print(f"  预判对手站位 (1-6号位): {format_slot_lineup(roster, pk.ordered_team_b)}")
    freq_sorted = sorted(pk.pick_freq_a.items(), key=lambda x: x[1], reverse=True)
    print("  我方 9 宠纳什出场率:", ", ".join(f"{roster[m]['name']}({p*100:.0f}%)" for m, p in freq_sorted))


def main() -> None:
    p = argparse.ArgumentParser(description="Seer Peak 6v6 (12-Ban-3-Pick-6) Bag Recommender & Live BP Advisor")
    p.add_argument("--mode", choices=["optimize", "bp"], default="optimize")
    p.add_argument("--rule-mode", choices=["sports", "wild"], default="sports")
    p.add_argument("--bag-pool", choices=["core", "all"], default="core", help="Candidate pool for our 12-bag in optimize mode (core excludes sparring-only monsters)")
    p.add_argument("--matrix", type=str, default=str(DEFAULT_MATRIX_PATH))
    p.add_argument("--build-matrix", action="store_true", help="Force rebuild NxN empirical simulator matchup matrix")
    p.add_argument("--from-6v6-rl", type=str, default=None, help="Calibrate NxN matchup matrix from a trained 6v6 RL checkpoint")
    p.add_argument("--rl-games", type=int, default=640, help="Number of 6v6 RL games for --from-6v6-rl calibration")
    p.add_argument("--games-per-pair", type=int, default=12)
    p.add_argument("--prior-blend", type=float, default=0.25, help="Blend weight with real 7d Seerinfo win rates (0..1)")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--field-size", type=int, default=16, help="Number of meta opponent 12-bags in optimize mode")
    p.add_argument("--pop-size", type=int, default=36, help="Initial candidate 12-bags for evolutionary search")
    p.add_argument("--hill-steps", type=int, default=6, help="Local 1-swap hill-climbing iterations per seed")
    p.add_argument("--top-k", type=int, default=5)
    p.add_argument("--top-bans", type=int, default=16, help="Candidate Ban-3 triples per side in live BP mode")
    p.add_argument("--my-bag", type=str, default=None, help="Comma-separated 12 monster names or IDs")
    p.add_argument("--opp-bag", type=str, default=None, help="Comma-separated 12 opponent monster names or IDs")
    p.add_argument("--my-banned", type=str, default=None, help="Comma-separated 3 monsters banned from my bag")
    p.add_argument("--opp-banned", type=str, default=None, help="Comma-separated 3 monsters banned from opp bag")
    p.add_argument("--verify-rl", action="store_true", help="Run Tier-2 live 6v6 simulation verification on #1 bag")
    p.add_argument("--checkpoint", type=str, default=str(Path(__file__).resolve().parent / "checkpoints" / "best_6v6.pt"))
    p.add_argument("--seed", type=int, default=20261206)
    args = p.parse_args()

    roster = load_roster_fast(args.rule_mode)
    model, priors = ensure_matchup_model(
        roster,
        rule_mode=args.rule_mode,
        matrix_path=Path(args.matrix),
        rebuild=args.build_matrix,
        from_6v6_rl=args.from_6v6_rl,
        rl_games=args.rl_games,
        games_per_pair=args.games_per_pair,
        workers=args.workers,
        prior_blend=args.prior_blend,
    )

    if args.mode == "bp":
        if not args.my_bag or not args.opp_bag:
            p.error("--mode bp requires both --my-bag and --opp-bag (12 monsters each)")
        run_bp_mode(
            roster=roster,
            model=model,
            rule_mode=args.rule_mode,
            my_bag_raw=args.my_bag,
            opp_bag_raw=args.opp_bag,
            my_banned_raw=args.my_banned,
            opp_banned_raw=args.opp_banned,
            top_bans=args.top_bans,
        )
    else:
        run_optimize_mode(
            roster=roster,
            model=model,
            priors=priors,
            rule_mode=args.rule_mode,
            field_size=args.field_size,
            pop_size=args.pop_size,
            hill_steps=args.hill_steps,
            top_k=args.top_k,
            verify_rl=args.verify_rl,
            checkpoint=args.checkpoint,
            workers=args.workers,
            seed=args.seed,
            bag_pool=args.bag_pool,
        )


if __name__ == "__main__":
    main()
