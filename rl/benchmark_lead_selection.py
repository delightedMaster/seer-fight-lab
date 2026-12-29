"""Counterfactual Lead-Swap 6v6 A/B Benchmark (`rl/benchmark_lead_selection.py`).

Tests Lead Selection strategies strictly by real 6v6 battle win-rate on fixed
real-ladder Sports 6-pet teams `(TeamA, TeamB)`:
  - Both sides use the EXACT SAME Battle Model (`--ckpt`) and mirrored builds/seeds.
  - ONLY the opening Lead (slot 0) differs between strategies!
  - Reports BOTH overall mirrored win rate AND disagreement-only win rate (games
    where Candidate and Baseline actually choose different leads).

Strategies compared against `legacy_1v1` (`0.65 * avg + 0.35 * min`, no manual prior):
  1. `legacy_1v1_nash`  : exact 6x6 Nash on legacy 1v1 matrix M
  2. `turn0_live_nash`  : Battle Model Turn-0 symmetric (`live`) + exact 6x6 Nash
  3. `turn0_full_nash`  : Battle Model Turn-0 symmetric (`full`) + exact 6x6 Nash
  4. `1ply_live_nash`   : Battle Model 1-Ply Turn-1 Nash (`live`) + exact 6x6 Nash
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch

from bp_engine import MatchupModel, MIDDLE_SLOT_IDS, solve_zero_sum_nash
from env import SeerVecEnv
from lead_selector import BattleModelLeadEvaluator, solve_lead_nash
from model import load_checkpoint
from search_engine import adapt_obs_batch

RL_DIR = Path(__file__).resolve().parent


def order_with_lead(team_ids: list[int], lead_pos: int) -> list[int]:
    k = len(team_ids)
    lead = team_ids[lead_pos]
    rest = [team_ids[i] for i in range(k) if i != lead_pos]
    mid_special = [m for m in rest if m in MIDDLE_SLOT_IDS]
    if not mid_special or k <= 2:
        return [lead] + rest
    mid_normal = [m for m in rest if m not in MIDDLE_SLOT_IDS]
    n_rest = len(rest)
    slots: list[int | None] = [None] * n_rest
    center_full = (k - 1) / 2.0
    center_order = sorted(range(n_rest), key=lambda p: (abs((p + 1) - center_full), p))
    for m, p in zip(mid_special, center_order):
        slots[p] = m
    it_norm = iter(mid_normal)
    for p in range(n_rest):
        if slots[p] is None:
            slots[p] = next(it_norm)
    return [lead] + [int(x) for x in slots if x is not None]


def load_sports_team_pairs(
    real_teams_path: Path,
    roster_id_to_idx: dict[int, int],
    num_pairs: int,
    seed: int = 20261226,
) -> list[tuple[list[int], list[int]]]:
    raw = json.loads(real_teams_path.read_text(encoding="utf-8"))
    valid_teams: list[list[int]] = []
    seen_sets: set[tuple[int, ...]] = set()
    for ent in raw.get("teams", []):
        pids = [int(x) for x in (ent.get("pet_ids") or [])]
        if len(pids) != 6 or len(set(pids)) != 6:
            continue
        if not all(pid in roster_id_to_idx for pid in pids):
            continue
        key = tuple(sorted(pids))
        if key in seen_sets:
            continue
        seen_sets.add(key)
        valid_teams.append(pids)

    if len(valid_teams) < 4:
        raise RuntimeError(f"Not enough complete in-roster 6-pet teams in {real_teams_path} (found {len(valid_teams)})")

    rng = np.random.default_rng(seed)
    pairs: list[tuple[list[int], list[int]]] = []
    used: set[tuple[int, int]] = set()
    n = len(valid_teams)
    tries = 0
    while len(pairs) < num_pairs and tries < num_pairs * 20:
        tries += 1
        i = int(rng.integers(0, n))
        j = int(rng.integers(0, n))
        if i == j:
            continue
        if (i, j) in used or (j, i) in used:
            continue
        used.add((i, j))
        pairs.append((valid_teams[i], valid_teams[j]))
    return pairs


@torch.no_grad()
def play_batched_6v6(
    env: SeerVecEnv,
    model: torch.nn.Module,
    device: torch.device,
    use_bf16: bool,
    matchups: list[tuple[list[int], list[int], int]],
    *,
    greedy: bool = False,
    temp: float = 0.5,
) -> list[float]:
    """Play all `(teamA_roster_idxs, teamB_roster_idxs, battle_seed)` 6v6 games in parallel chunks.

    Returns list of Side-0 outcomes: 1.0 = A win, 0.5 = draw, 0.0 = B win.
    """
    n_games = len(matchups)
    if n_games == 0:
        return []
    outcomes_out = [0.5] * n_games
    num_envs = env.num_envs

    def pick_actions(obs_batch) -> np.ndarray:
        adapted = adapt_obs_batch(obs_batch, model.config)
        tensors = model.obs_to_tensors(adapted, device)
        if use_bf16 and device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, _ = model(*tensors)
        else:
            logits, _ = model(*tensors)
        logits = logits.float()
        if greedy:
            return logits.argmax(dim=-1).cpu().numpy()
        probs = torch.softmax(logits / max(1e-3, temp), dim=-1)
        return torch.multinomial(probs, 1).squeeze(-1).cpu().numpy()

    for start in range(0, n_games, num_envs):
        chunk = matchups[start : start + num_envs]
        m = len(chunk)
        teams_arg: list[list[list[int]]] = [[ta, tb] for ta, tb, _ in chunk]
        seeds_arg: list[int] = [int(s) for _, _, s in chunk]
        while len(teams_arg) < num_envs:
            teams_arg.append(teams_arg[0])
            seeds_arg.append(seeds_arg[0])

        obs0, obs1 = env.reset(teams=teams_arg, seeds=seeds_arg)
        finished = [False] * m
        finished_cnt = 0
        steps = 0
        while finished_cnt < m and steps < 200:
            steps += 1
            a0 = pick_actions(obs0)
            a1 = pick_actions(obs1)
            obs0, obs1, _r0, _r1, dones, outs = env.step(a0, a1, auto_reset=False)
            for e in range(m):
                if not finished[e] and bool(dones[e]):
                    finished[e] = True
                    finished_cnt += 1
                    w = outs[e]
                    outcomes_out[start + e] = 1.0 if w == "A" else (0.0 if w == "B" else 0.5)

    return outcomes_out


def main() -> None:
    p = argparse.ArgumentParser(description="Counterfactual 6v6 Lead-Swap A/B Benchmark")
    p.add_argument("--ckpt", default=str(RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_allcore_ext_15p9m_6v6.pt"))
    p.add_argument("--matrix", default=str(RL_DIR / "checkpoints_v6_67p" / "sports" / "matchup_67p_sports.json"))
    p.add_argument("--build-profile", default=str(RL_DIR / "checkpoints_v6_67p" / "sports" / "build_profile_sports.json"))
    p.add_argument("--real-teams", default=str(RL_DIR / "checkpoints_v8" / "r2_sports" / "real_data_merged" / "real_teams_sports.json"))
    p.add_argument("--pairs", type=int, default=120)
    p.add_argument("--worlds", type=int, default=2)
    p.add_argument("--top-k", type=int, default=3)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=12)
    p.add_argument("--battle-temp", type=float, default=0.35)
    p.add_argument("--seeds-per-pair", type=int, default=2)
    p.add_argument("--seed", type=int, default=20261226)
    p.add_argument("--out", default=str(RL_DIR / "checkpoints_v9_zero" / "lead_ab_benchmark.json"))
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = bool(device.type == "cuda" and getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    model, _meta = load_checkpoint(Path(args.ckpt), device)
    model.eval()
    obs_style = str((_meta or {}).get("obs_style") or "legacy").strip().lower()
    if obs_style not in ("pure", "legacy"):
        obs_style = "legacy"

    # Load legacy 1v1 matchup matrix
    mat_raw = json.loads(Path(args.matrix).read_text(encoding="utf-8"))
    mat_ids = [int(x) for x in mat_raw["monster_ids"]]
    mat_names = list(mat_raw.get("monster_names") or [str(x) for x in mat_ids])
    mat_roster = [{"id": pid, "name": nm} for pid, nm in zip(mat_ids, mat_names)]
    mat_id_to_idx = {pid: i for i, pid in enumerate(mat_ids)}
    legacy_model = MatchupModel(roster=mat_roster, matrix=np.asarray(mat_raw["matrix"], dtype=np.float64), prior_blend=0.0)

    # Start light SeerVecEnv to discover exact simulator roster mapping & play 6v6 verification games
    env = SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode="sports",
        build_mode="resist_only",
        build_profile=args.build_profile,
        obs_mode="live",
        obs_style=obs_style,
        pool_mode="all",
        binary=True,
    )
    sim_roster = env.roster
    sim_id_to_idx = {int(r["id"]): i for i, r in enumerate(sim_roster)}
    sim_id_to_name = {int(r["id"]): str(r["name"]) for r in sim_roster}

    # Ensure pairs exist in both sim_roster and legacy_matrix
    common_id_to_idx = {pid: idx for pid, idx in sim_id_to_idx.items() if pid in mat_id_to_idx}
    pairs = load_sports_team_pairs(Path(args.real_teams), common_id_to_idx, args.pairs, seed=args.seed)
    print(f"[lead-ab] Loaded {len(pairs)} unique King-tier Sports 6v6 team pairs | ckpt={Path(args.ckpt).name} | W={args.worlds} topK={args.top_k}", flush=True)

    # Phase 1: Compute lead choices for all strategies on every pair (A vs B and B vs A)
    strategies = ("legacy_1v1", "legacy_1v1_nash", "turn0_live_nash", "turn0_full_nash", "1ply_live_nash")
    leads_a: dict[str, list[int]] = {s: [] for s in strategies}
    leads_b: dict[str, list[int]] = {s: [] for s in strategies}
    latencies: dict[str, list[float]] = {s: [] for s in strategies}

    t_eval = time.perf_counter()
    with BattleModelLeadEvaluator(
        ckpt_path=args.ckpt,
        device=str(device),
        mode="1ply",
        obs_mode="live",
        num_worlds=args.worlds,
        top_k=args.top_k,
    ) as lead_ev:
        for pi, (tA, tB) in enumerate(pairs):
            idxA = [mat_id_to_idx[x] for x in tA]
            idxB = [mat_id_to_idx[x] for x in tB]

            # 1. legacy_1v1
            t0 = time.perf_counter()
            best_a_m, _ = legacy_model.best_lead(idxA, idxB)
            best_b_m, _ = legacy_model.best_lead(idxB, idxA)
            latencies["legacy_1v1"].append((time.perf_counter() - t0) * 1000.0)
            leads_a["legacy_1v1"].append(idxA.index(best_a_m))
            leads_b["legacy_1v1"].append(idxB.index(best_b_m))

            # 2. legacy_1v1_nash
            t0 = time.perf_counter()
            subM = legacy_model.M[np.ix_(idxA, idxB)]
            res_mn = solve_lead_nash(subM, method="legacy_1v1_nash")
            latencies["legacy_1v1_nash"].append((time.perf_counter() - t0) * 1000.0)
            leads_a["legacy_1v1_nash"].append(res_mn.best_pos)
            # Symmetric column player best pos from pi_b
            b_order = sorted(range(6), key=lambda j: (round(float(res_mn.pi_b[j]), 4), float(-(res_mn.pi_a @ subM)[j])), reverse=True)
            leads_b["legacy_1v1_nash"].append(b_order[0])

            # 3. 1ply_live_nash (gives BOTH Turn-0 live matrix L0 AND 1-Ply live matrix L1 in one call!)
            r_1p = lead_ev.evaluate_lead_matrix(tA, tB, rule_mode="sports", mode="1ply", obs_mode="live", num_worlds=args.worlds, top_k=args.top_k, seed=args.seed + pi * 17)
            latencies["1ply_live_nash"].append(r_1p.elapsed_ms)
            leads_a["1ply_live_nash"].append(r_1p.best_pos)
            b_ord_1p = sorted(range(6), key=lambda j: (round(float(r_1p.pi_b[j]), 4), float(-(r_1p.pi_a @ r_1p.payoff_matrix)[j])), reverse=True)
            leads_b["1ply_live_nash"].append(b_ord_1p[0])

            # 4. turn0_live_nash (exact Turn-0 live matrix extracted from Wave 1)
            r_t0l = solve_lead_nash(r_1p.turn0_matrix, method="turn0_live_nash")
            leads_a["turn0_live_nash"].append(r_t0l.best_pos)
            b_ord_t0l = sorted(range(6), key=lambda j: (round(float(r_t0l.pi_b[j]), 4), float(-(r_t0l.pi_a @ r_t0l.payoff_matrix)[j])), reverse=True)
            leads_b["turn0_live_nash"].append(b_ord_t0l[0])

            # 5. turn0_full_nash
            r_t0f = lead_ev.evaluate_lead_matrix(tA, tB, rule_mode="sports", mode="turn0", obs_mode="full", num_worlds=args.worlds, seed=args.seed + pi * 17)
            latencies["turn0_full_nash"].append(r_t0f.elapsed_ms)
            leads_a["turn0_full_nash"].append(r_t0f.best_pos)
            b_ord_t0f = sorted(range(6), key=lambda j: (round(float(r_t0f.pi_b[j]), 4), float(-(r_t0f.pi_a @ r_t0f.payoff_matrix)[j])), reverse=True)
            leads_b["turn0_full_nash"].append(b_ord_t0f[0])

            if (pi + 1) % 30 == 0 or (pi + 1) == len(pairs):
                print(
                    f"[lead-ab] Computed lead matrices {pi + 1}/{len(pairs)} "
                    f"(1ply_live avg={np.mean(latencies['1ply_live_nash']):.0f}ms, "
                    f"turn0_full avg={np.mean(latencies['turn0_full_nash']):.0f}ms)",
                    flush=True,
                )

    print(f"[lead-ab] Phase 1 done in {time.perf_counter() - t_eval:.1f}s. Starting mirrored 6v6 battles...", flush=True)

    # Phase 2: Play strictly mirrored 6v6 games for each candidate vs `legacy_1v1`
    summary: dict[str, Any] = {
        "ckpt": str(args.ckpt),
        "pairs": len(pairs),
        "worlds": args.worlds,
        "top_k": args.top_k,
        "battle_temp": args.battle_temp,
        "results": {},
    }

    base_name = "legacy_1v1"
    for cand in ("legacy_1v1_nash", "turn0_live_nash", "turn0_full_nash", "1ply_live_nash"):
        matchups: list[tuple[list[int], list[int], int]] = []
        disagree_flags: list[bool] = []
        spp = max(1, int(args.seeds_per_pair))
        for pi, (tA, tB) in enumerate(pairs):
            tA_cand = [sim_id_to_idx[x] for x in order_with_lead(tA, leads_a[cand][pi])]
            tB_base = [sim_id_to_idx[x] for x in order_with_lead(tB, leads_b[base_name][pi])]
            tA_base = [sim_id_to_idx[x] for x in order_with_lead(tA, leads_a[base_name][pi])]
            tB_cand = [sim_id_to_idx[x] for x in order_with_lead(tB, leads_b[cand][pi])]

            disagree = (leads_a[cand][pi] != leads_a[base_name][pi]) or (leads_b[cand][pi] != leads_b[base_name][pi])
            disagree_flags.append(disagree)
            for k_seed in range(spp):
                bseed = args.seed + 100000 + pi * 31 + k_seed * 10007
                # Half 1: Side 0 = cand, Side 1 = baseline
                matchups.append((tA_cand, tB_base, bseed))
                # Half 2 (mirror): Side 0 = baseline, Side 1 = cand
                matchups.append((tA_base, tB_cand, bseed))

        t_play = time.perf_counter()
        raw_out = play_batched_6v6(env, model, device, use_bf16, matchups, temp=args.battle_temp)
        dt_play = time.perf_counter() - t_play

        # Score candidate across all 2*spp*N mirrored games
        cand_scores_all: list[float] = []
        cand_scores_dis: list[float] = []
        pair_deltas: list[float] = []
        w_all = d_all = l_all = 0
        w_dis = d_dis = l_dis = 0
        stride = 2 * spp
        for pi in range(len(pairs)):
            p_scores: list[float] = []
            for k_seed in range(spp):
                base_idx = pi * stride + 2 * k_seed
                s1 = raw_out[base_idx]            # Side 0 = cand
                s2 = 1.0 - raw_out[base_idx + 1]  # Side 1 = cand
                p_scores.extend([s1, s2])
            cand_scores_all.extend(p_scores)
            pair_deltas.append(float(np.mean(p_scores)) - 0.5)
            for s in p_scores:
                if s > 0.75: w_all += 1
                elif s < 0.25: l_all += 1
                else: d_all += 1
            if disagree_flags[pi]:
                cand_scores_dis.extend(p_scores)
                for s in p_scores:
                    if s > 0.75: w_dis += 1
                    elif s < 0.25: l_dis += 1
                    else: d_dis += 1

        wr_all = float(np.mean(cand_scores_all))
        wr_dis = float(np.mean(cand_scores_dis)) if cand_scores_dis else 0.5
        dis_rate = float(np.mean(disagree_flags))
        # Paired SE over team pairs
        se_pair = float(np.std(pair_deltas, ddof=1) / np.sqrt(len(pair_deltas))) if len(pair_deltas) > 1 else 0.0
        # Lead diversity: unique leads chosen across A & B
        chosen_ids = [pairs[pi][0][leads_a[cand][pi]] for pi in range(len(pairs))] + [pairs[pi][1][leads_b[cand][pi]] for pi in range(len(pairs))]
        uniq_leads = len(set(chosen_ids))
        top_lead_id = max(set(chosen_ids), key=chosen_ids.count)
        top_lead_pct = chosen_ids.count(top_lead_id) / len(chosen_ids)

        row = {
            "wr_all": round(wr_all, 4),
            "se_pair": round(se_pair, 4),
            "record_all": f"W{w_all}/D{d_all}/L{l_all}",
            "disagree_pairs": int(sum(disagree_flags)),
            "disagree_rate": round(dis_rate, 4),
            "wr_disagree": round(wr_dis, 4),
            "record_disagree": f"W{w_dis}/D{d_dis}/L{l_dis}",
            "uniq_leads": uniq_leads,
            "top_lead": f"{sim_id_to_name.get(top_lead_id, top_lead_id)} ({top_lead_pct*100:.1f}%)",
            "avg_ms": round(float(np.mean(latencies[cand])), 1) if latencies[cand] else None,
            "play_sec": round(dt_play, 1),
        }
        summary["results"][cand] = row
        print(
            f"[lead-ab] {cand:16s} vs {base_name} | ALL={wr_all*100:5.2f}% (±{se_pair*100:.2f}%, {row['record_all']}) | "
            f"DISAGREE({row['disagree_pairs']:3d}p/{dis_rate*100:4.1f}%)={wr_dis*100:5.2f}% ({row['record_disagree']}) | "
            f"uniqLeads={uniq_leads:2d} top={row['top_lead']} | play={dt_play:.1f}s",
            flush=True,
        )

    # Also print baseline lead diversity
    base_ids = [pairs[pi][0][leads_a[base_name][pi]] for pi in range(len(pairs))] + [pairs[pi][1][leads_b[base_name][pi]] for pi in range(len(pairs))]
    base_top = max(set(base_ids), key=base_ids.count)
    summary["baseline_diversity"] = {
        "uniq_leads": len(set(base_ids)),
        "top_lead": f"{sim_id_to_name.get(base_top, base_top)} ({base_ids.count(base_top)/len(base_ids)*100:.1f}%)",
    }
    print(f"[lead-ab] Baseline `{base_name}` diversity: uniqLeads={summary['baseline_diversity']['uniq_leads']} top={summary['baseline_diversity']['top_lead']}", flush=True)

    env.close()
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[lead-ab] Saved JSON -> {args.out}", flush=True)


if __name__ == "__main__":
    main()
