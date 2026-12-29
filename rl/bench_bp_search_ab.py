"""Mirrored Offline A/B Benchmark for V9 Pure BP-Net + Pick-6 Battle Verify + Lead 1Ply-MCTS.

Evaluates two isolated upgrades using strictly mirrored 6v6 battles (same seeds & builds,
swapped roles to cancel first-mover and draw variance):
  1. Pick-6 A/B: `BP-Net + Battle-Model Pick Verify (4x3)` vs `BP-Net alone`
  2. Lead A/B  : `Battle-Model 1-Ply -> Light-MCTS (3x3, 96 sims, d=4)` vs `Battle-Model 1-Ply`
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

import numpy as np
import torch

from benchmark_4way import load_compat_model
from bp_engine import LiveBPAdvisor, solve_pick_k, sample_legal_bag
from env import SeerVecEnv
from lead_selector import BattleModelLeadEvaluator


@torch.no_grad()
def play_mirrored_6v6(
    ckpt_path: Path,
    matchups: list[tuple[list[int], list[int], int]],  # (team_a_ids[6], team_b_ids[6], seed)
    *,
    rule_mode: str = "sports",
    obs_style: str = "pure",
    workers: int = 8,
    envs_per_worker: int = 4,
    temp: float = 0.35,
) -> list[float]:
    """Play each `(team_a_ids, team_b_ids, seed)` twice (A=0/B=1 and A=1/B=0), returning mean A score in [0, 1]."""
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    n = len(matchups)
    if n == 0:
        return []

    # Expand to 2*n mirrored games
    jobs: list[tuple[int, bool, list[int], list[int], int]] = []
    for idx, (ta, tb, sd) in enumerate(matchups):
        jobs.append((idx, False, ta, tb, sd))
        jobs.append((idx, True, tb, ta, sd))

    with SeerVecEnv(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        build_mode="fixed",
        obs_mode="live",
        obs_style=obs_style,
        pool_mode="all",
        sparring_rate=0.0,
        binary=True,
    ) as env:
        model, _ = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        id_to_ridx = {int(r["id"]): i for i, r in enumerate(env.info["roster"])}
        B = env.num_envs

        scores_sum = np.zeros((n,), dtype=np.float64)
        scores_cnt = np.zeros((n,), dtype=np.int32)

        pos = 0
        while pos < len(jobs):
            chunk = jobs[pos : pos + B]
            pos += len(chunk)
            active = len(chunk)
            teams_arg: list[list[list[int]]] = []
            seeds_arg: list[int] = []
            for j in range(B):
                item = chunk[j] if j < active else chunk[0]
                t0 = [id_to_ridx[x] for x in item[2]]
                t1 = [id_to_ridx[x] for x in item[3]]
                teams_arg.append([t0, t1])
                seeds_arg.append(int(item[4]))

            obs0, obs1 = env.reset(teams=teams_arg, seeds=seeds_arg)
            finished = [False] * B
            for j in range(active, B):
                finished[j] = True
            steps = 0
            def _pick_acts(obs_b):
                tens = model.obs_to_tensors(obs_b, device)
                if use_bf16 and device.type == "cuda":
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        lg, _ = model(*tens)
                else:
                    lg, _ = model(*tens)
                if temp <= 0.0:
                    return lg.argmax(dim=-1).cpu().numpy()
                return torch.distributions.Categorical(logits=lg.float() / max(1e-3, temp), validate_args=False).sample().cpu().numpy()

            while not all(finished) and steps < 120:
                steps += 1
                a0 = _pick_acts(obs0)
                a1 = _pick_acts(obs1)
                obs0, obs1, _, _, dones, outcomes = env.step(
                    actions0=a0,
                    actions1=a1,
                    shaping=0.0,
                    auto_reset=False,
                )
                for j in range(active):
                    if not finished[j] and dones[j]:
                        finished[j] = True
                        oc = outcomes[j]
                        s0 = 1.0 if oc == "A" else (0.0 if oc == "B" else 0.5)
                        m_idx, swapped = chunk[j][0], chunk[j][1]
                        s_for_a = (1.0 - s0) if swapped else s0
                        scores_sum[m_idx] += s_for_a
                        scores_cnt[m_idx] += 1
            for j in range(active):
                if not finished[j]:
                    m_idx = chunk[j][0]
                    scores_sum[m_idx] += 0.5
                    scores_cnt[m_idx] += 1

    return [float(scores_sum[i] / max(1, scores_cnt[i])) for i in range(n)]


def summarize_ab(scores: list[float], disagree: list[bool], label: str) -> dict[str, Any]:
    arr = np.asarray(scores, dtype=np.float64)
    d_mask = np.asarray(disagree, dtype=bool)
    mean_all = float(arr.mean()) if len(arr) else 0.5
    se_all = float(arr.std(ddof=1) / math.sqrt(len(arr))) if len(arr) > 1 else 0.0
    if d_mask.any():
        da = arr[d_mask]
        mean_dis = float(da.mean())
        se_dis = float(da.std(ddof=1) / math.sqrt(len(da))) if len(da) > 1 else 0.0
        n_dis = int(d_mask.sum())
    else:
        mean_dis, se_dis, n_dis = 0.5, 0.0, 0
    w_all = int((arr > 0.501).sum())
    d_all = int(((arr >= 0.499) & (arr <= 0.501)).sum())
    l_all = int((arr < 0.499).sum())
    out = {
        "label": label,
        "pairs": len(scores),
        "disagree_pairs": n_dis,
        "disagree_rate": round(n_dis / max(1, len(scores)), 4),
        "score_all": round(mean_all, 4),
        "se_all": round(se_all, 4),
        "pair_wdl_all": f"{w_all}W-{d_all}D-{l_all}L",
        "score_disagree": round(mean_dis, 4),
        "se_disagree": round(se_dis, 4),
    }
    print(
        f"[AB {label}] pairs={len(scores)} (disagree={n_dis}/{len(scores)}={out['disagree_rate']*100:.1f}%) | "
        f"ALL={mean_all*100:.2f}% ± {se_all*100:.2f}% ({out['pair_wdl_all']}) | "
        f"DISAGREE={mean_dis*100:.2f}% ± {se_dis*100:.2f}%",
        flush=True,
    )
    return out


def main() -> None:
    p = argparse.ArgumentParser(description="Mirrored A/B benchmark for Pick-6 Battle Verify & Lead 1Ply-MCTS")
    p.add_argument("--ckpt", default=str(RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_allcore_ext_15p9m_6v6.pt"))
    p.add_argument("--bp-ckpt", default=str(RL_DIR / "checkpoints_v9_zero" / "bp_net_v9_allcore_14p4m_res_sports_6v6.pt"))
    p.add_argument("--pick-pairs", type=int, default=60)
    p.add_argument("--lead-pairs", type=int, default=50)
    p.add_argument("--mcts-sims", type=int, default=96)
    p.add_argument("--mcts-depth", type=int, default=4)
    p.add_argument("--seed", type=int, default=20261226)
    p.add_argument("--out", default=str(RL_DIR / "checkpoints_v9_zero" / "bp_search_ab_benchmark.json"))
    args = p.parse_args()

    ckpt = Path(args.ckpt)
    bp_ckpt = Path(args.bp_ckpt)
    raw = torch.load(ckpt, map_location="cpu", weights_only=False)
    meta = raw.get("meta") or {}
    obs_style = str(meta.get("obs_style") or "legacy")
    roster = meta.get("roster") or []
    print(f"[AB] ckpt={ckpt.name} obs_style={obs_style} bp_ckpt={bp_ckpt.name} roster={len(roster)}", flush=True)

    rng = np.random.default_rng(args.seed)
    adv = LiveBPAdvisor(rule_mode="sports", bp_net_path=bp_ckpt, use_bp_net=True, battle_engine=None)
    ev = BattleModelLeadEvaluator(
        ckpt_path=ckpt, mode="1ply_mcts", obs_mode="live",
        num_worlds=2, top_k=3, mcts_refine_k=3, mcts_sims=args.mcts_sims, mcts_depth=args.mcts_depth,
    )

    results: dict[str, Any] = {"ckpt": str(ckpt), "bp_ckpt": str(bp_ckpt), "obs_style": obs_style}

    try:
        # ---- 1. Pick-6 Battle-Model Verification A/B ----
        t0 = time.perf_counter()
        pick_matchups: list[tuple[list[int], list[int], int]] = []
        pick_disagree: list[bool] = []
        pick_verify_ms: list[float] = []
        for k in range(args.pick_pairs):
            bag_a_idx = sample_legal_bag(rng, roster, size=12, rule_mode="sports")
            bag_b_idx = sample_legal_bag(rng, roster, size=12, rule_mode="sports")
            # Simulate random 3 bans per side -> 9 vs 9
            rem_a_idx = sorted(rng.choice(bag_a_idx, size=9, replace=False).tolist())
            rem_b_idx = sorted(rng.choice(bag_b_idx, size=9, replace=False).tolist())
            my_pets = [{"pet_id": int(roster[i]["id"]), "catch_time": 1000 + pos, "name": roster[i]["name"]} for pos, i in enumerate(rem_a_idx)]
            opp_pets = [{"pet_id": int(roster[i]["id"]), "catch_time": 2000 + pos, "name": roster[i]["name"]} for pos, i in enumerate(rem_b_idx)]
            dyn, mi, oi, meta_map, _ = adv._build_dynamic_model(my_pets, opp_pets)
            pr = solve_pick_k(mi, oi, dyn, k_a=6, k_b=6, nash_iters=120)

            base_team_a_idx = list(pr.ordered_team_a)
            opp_team_b_idx = list(pr.ordered_team_b)
            base_team_a = [int(meta_map[m]["pet_id"]) for m in base_team_a_idx]
            opp_team_b = [int(meta_map[m]["pet_id"]) for m in opp_team_b_idx]

            cand_a_idx = [list(t) for t, _, _ in pr.top_picks_a[:4]]
            cand_b_idx = [list(t) for t, _, _ in pr.top_picks_b[:3]]
            cand_a = [[int(meta_map[m]["pet_id"]) for m in t] for t in cand_a_idx]
            cand_b = [[int(meta_map[m]["pet_id"]) for m in t] for t in cand_b_idx]
            pv = ev.evaluate_pick_teams(cand_a, cand_b, rule_mode="sports", seed=args.seed + k * 13)
            pick_verify_ms.append(pv.elapsed_ms)
            # Use the EXACT same slot/lead ordering rule for exp and base so Pick-6 A/B isolates 6-pet choice only
            exp_team_a_idx = dyn.order_team_slots(cand_a_idx[pv.best_idx_a], opp_team_b_idx)
            exp_team_a = [int(meta_map[m]["pet_id"]) for m in exp_team_a_idx]

            dis = set(exp_team_a) != set(base_team_a)
            pick_disagree.append(dis)
            pick_matchups.append((exp_team_a, opp_team_b, args.seed + 10000 + k * 7))
            pick_matchups.append((base_team_a, opp_team_b, args.seed + 10000 + k * 7))

        raw_pick_scores = play_mirrored_6v6(ckpt, pick_matchups, rule_mode="sports", obs_style=obs_style)
        # Convert paired difference (exp - base) into centered [0, 1] score: 0.5 + 0.5*(exp - base)
        pick_exp_wr = [raw_pick_scores[2 * k] for k in range(args.pick_pairs)]
        pick_base_wr = [raw_pick_scores[2 * k + 1] for k in range(args.pick_pairs)]
        pick_rel = [0.5 + 0.5 * (pick_exp_wr[k] - pick_base_wr[k]) for k in range(args.pick_pairs)]
        res_pick = summarize_ab(pick_rel, pick_disagree, "Pick-6 Verify vs BP-Net")
        res_pick["exp_wr_vs_opp"] = round(float(np.mean(pick_exp_wr)), 4)
        res_pick["base_wr_vs_opp"] = round(float(np.mean(pick_base_wr)), 4)
        res_pick["delta_wr_vs_opp"] = round(float(np.mean(pick_exp_wr) - np.mean(pick_base_wr)), 4)
        if any(pick_disagree):
            d_idx = [k for k, f in enumerate(pick_disagree) if f]
            res_pick["disagree_delta_wr_vs_opp"] = round(
                float(np.mean([pick_exp_wr[k] - pick_base_wr[k] for k in d_idx])), 4
            )
        res_pick["avg_verify_ms"] = round(float(np.mean(pick_verify_ms)), 1)
        res_pick["elapsed_s"] = round(time.perf_counter() - t0, 1)
        print(f"  [Pick-6] exp_wr={res_pick['exp_wr_vs_opp']*100:.2f}% vs base_wr={res_pick['base_wr_vs_opp']*100:.2f}% (delta={res_pick['delta_wr_vs_opp']*100:+.2f}%, disagree_delta={res_pick.get('disagree_delta_wr_vs_opp',0)*100:+.2f}%, avg_ms={res_pick['avg_verify_ms']}ms)", flush=True)
        results["pick_verify_ab"] = res_pick

        # ---- 2. Lead 1Ply-MCTS vs 1Ply A/B ----
        if args.lead_pairs > 0:
            t1 = time.perf_counter()
            lead_matchups: list[tuple[list[int], list[int], int]] = []
            lead_disagree: list[bool] = []
            lead_1ply_ms: list[float] = []
            lead_mcts_ms: list[float] = []
            for k in range(args.lead_pairs):
                ta = [int(roster[i]["id"]) for i in sample_legal_bag(rng, roster, size=6, rule_mode="sports")]
                tb = [int(roster[i]["id"]) for i in sample_legal_bag(rng, roster, size=6, rule_mode="sports")]
                r_1ply = ev.evaluate_lead_matrix(ta, tb, rule_mode="sports", mode="1ply", seed=args.seed + 50000 + k * 17)
                r_mcts = ev.evaluate_lead_matrix(ta, tb, rule_mode="sports", mode="1ply_mcts", seed=args.seed + 50000 + k * 17)
                lead_1ply_ms.append(r_1ply.elapsed_ms)
                lead_mcts_ms.append(r_mcts.elapsed_ms)

                # Opponent picks its own 1ply Nash lead
                ev_b_loss = r_1ply.pi_a @ r_1ply.payoff_matrix
                opp_lead = int(max(range(6), key=lambda j: (round(float(r_1ply.pi_b[j]), 4), float(-ev_b_loss[j]))))
                tb_ord = [tb[opp_lead]] + [tb[j] for j in range(6) if j != opp_lead]

                la_exp = r_mcts.best_pos
                la_base = r_1ply.best_pos
                ta_exp = [ta[la_exp]] + [ta[i] for i in range(6) if i != la_exp]
                ta_base = [ta[la_base]] + [ta[i] for i in range(6) if i != la_base]

                lead_disagree.append(la_exp != la_base)
                lead_matchups.append((ta_exp, tb_ord, args.seed + 80000 + k * 7))
                lead_matchups.append((ta_base, tb_ord, args.seed + 80000 + k * 7))

            raw_lead_scores = play_mirrored_6v6(ckpt, lead_matchups, rule_mode="sports", obs_style=obs_style)
            lead_exp_wr = [raw_lead_scores[2 * k] for k in range(args.lead_pairs)]
            lead_base_wr = [raw_lead_scores[2 * k + 1] for k in range(args.lead_pairs)]
            lead_rel = [0.5 + 0.5 * (lead_exp_wr[k] - lead_base_wr[k]) for k in range(args.lead_pairs)]
            res_lead = summarize_ab(lead_rel, lead_disagree, "Lead 1Ply-MCTS vs 1Ply")
            res_lead["exp_wr_vs_opp"] = round(float(np.mean(lead_exp_wr)), 4)
            res_lead["base_wr_vs_opp"] = round(float(np.mean(lead_base_wr)), 4)
            res_lead["delta_wr_vs_opp"] = round(float(np.mean(lead_exp_wr) - np.mean(lead_base_wr)), 4)
            if any(lead_disagree):
                d_idx = [k for k, f in enumerate(lead_disagree) if f]
                res_lead["disagree_delta_wr_vs_opp"] = round(
                    float(np.mean([lead_exp_wr[k] - lead_base_wr[k] for k in d_idx])), 4
                )
            res_lead["avg_1ply_ms"] = round(float(np.mean(lead_1ply_ms)), 1)
            res_lead["avg_mcts_ms"] = round(float(np.mean(lead_mcts_ms)), 1)
            res_lead["elapsed_s"] = round(time.perf_counter() - t1, 1)
            print(f"  [Lead] exp_wr={res_lead['exp_wr_vs_opp']*100:.2f}% vs base_wr={res_lead['base_wr_vs_opp']*100:.2f}% (delta={res_lead['delta_wr_vs_opp']*100:+.2f}%, disagree_delta={res_lead.get('disagree_delta_wr_vs_opp',0)*100:+.2f}%, 1ply={res_lead['avg_1ply_ms']}ms mcts={res_lead['avg_mcts_ms']}ms)", flush=True)
            results["lead_mcts_ab"] = res_lead
    finally:
        ev.close()

    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    out_p.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[AB] Saved benchmark report -> {out_p}", flush=True)


if __name__ == "__main__":
    main()
