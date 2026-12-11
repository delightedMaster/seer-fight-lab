"""Evaluate an RL checkpoint's per-monster 6v6 win rates under `obs_mode=live`
and compare directly against real Seer Peak 7-day competitive stats (`docs/meta-bp-7d.json`).
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

from benchmark_4way import load_compat_model, make_mirrored_teams, play_matchup
from env import SeerVecEnv


def _pearson(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 2:
        return 0.0
    xm = x - x.mean()
    ym = y - y.mean()
    d = float(np.sqrt((xm * xm).sum() * (ym * ym).sum()))
    return float((xm * ym).sum() / d) if d > 1e-12 else 0.0


def _rankdata(a: np.ndarray) -> np.ndarray:
    order = np.argsort(a)
    ranks = np.empty(len(a), dtype=np.float64)
    ranks[order] = np.arange(1, len(a) + 1, dtype=np.float64)
    return ranks


def _spearman(x: np.ndarray, y: np.ndarray) -> float:
    return _pearson(_rankdata(x), _rankdata(y))


@torch.no_grad()
def run_selfplay_meta(
    env: SeerVecEnv,
    model: torch.nn.Module,
    device: torch.device,
    games: int,
    seed: int,
    deterministic: bool = False,
) -> dict:
    teams_all, seeds_all = make_mirrored_teams(env.roster, games, rule_mode=env.rule_mode, seed=seed)

    total_games = len(teams_all)
    n_roster = len(env.roster)
    # Stats per roster index
    overall = [{"w": 0, "d": 0, "l": 0} for _ in range(n_roster)]
    non_mirror = [{"w": 0, "d": 0, "l": 0} for _ in range(n_roster)]
    max_steps = 164
    t0_wall = time.perf_counter()
    draws_total = 0
    steps_sum = 0
    idx = 0
    B = env.num_envs

    model.eval()
    while idx < total_games:
        active = min(B, total_games - idx)
        batch_teams = teams_all[idx : idx + active]
        batch_seeds = seeds_all[idx : idx + active]
        while len(batch_teams) < B:
            batch_teams.append(batch_teams[0])
            batch_seeds.append(batch_seeds[0])

        obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
        done_mask = np.zeros(active, dtype=bool)
        ep_steps = np.zeros(active, dtype=np.int32)
        ep_outcomes: list[str | None] = [None] * active

        for _ in range(max_steps):
            if done_mask.all():
                break
            a0, _, _, _ = model.act(obs0, device, deterministic=deterministic, use_amp=(device.type == "cuda"), return_probs=False)
            a1, _, _, _ = model.act(obs1, device, deterministic=deterministic, use_amp=(device.type == "cuda"), return_probs=False)
            obs0, obs1, _, _, dones, outcomes = env.step(
                a0.cpu().numpy(), actions1=a1.cpu().numpy(), shaping=0.0, auto_reset=False
            )
            for k in range(active):
                if not done_mask[k]:
                    ep_steps[k] += 1
                    if dones[k]:
                        done_mask[k] = True
                        ep_outcomes[k] = outcomes[k]

        for k in range(active):
            oc = ep_outcomes[k] if done_mask[k] else "draw"
            steps_sum += int(ep_steps[k])
            if oc not in ("A", "B"):
                draws_total += 1
            tA, tB = batch_teams[k]
            setA, setB = set(tA), set(tB)
            for m in tA:
                if oc == "A":
                    overall[m]["w"] += 1
                elif oc == "B":
                    overall[m]["l"] += 1
                else:
                    overall[m]["d"] += 1
                if m not in setB:
                    if oc == "A":
                        non_mirror[m]["w"] += 1
                    elif oc == "B":
                        non_mirror[m]["l"] += 1
                    else:
                        non_mirror[m]["d"] += 1
            for m in tB:
                if oc == "B":
                    overall[m]["w"] += 1
                elif oc == "A":
                    overall[m]["l"] += 1
                else:
                    overall[m]["d"] += 1
                if m not in setA:
                    if oc == "B":
                        non_mirror[m]["w"] += 1
                    elif oc == "A":
                        non_mirror[m]["l"] += 1
                    else:
                        non_mirror[m]["d"] += 1

        idx += active

    elapsed = time.perf_counter() - t0_wall
    return {
        "games": total_games,
        "draw_rate": draws_total / max(1, total_games),
        "avg_steps": steps_sum / max(1, total_games),
        "elapsed_s": elapsed,
        "overall": overall,
        "non_mirror": non_mirror,
    }


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--ckpt", type=str, required=True)
    p.add_argument("--compare-ckpt", type=str, default="", help="Optional second ckpt for quick head-to-head")
    p.add_argument("--games", type=int, default=1024, help="Self-play games for per-monster stats")
    p.add_argument("--bench-games", type=int, default=64, help="Mirrored games vs teacher/heur/peak")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles")
    p.add_argument("--workers", type=int, default=16)
    p.add_argument("--envs-per-worker", type=int, default=8)
    p.add_argument("--seed", type=int, default=20261208)
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu") if hasattr(args, "cpu") else torch.device("cuda" if torch.cuda.is_available() else "cpu")
    profile_arg = args.build_profile if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists()) else None
    meta_name = "meta-bp-wild-7d.json" if args.rule_mode == "wild" else "meta-bp-7d.json"
    meta_path = Path(__file__).resolve().parents[1] / "docs" / meta_name
    real_meta = json.loads(meta_path.read_text(encoding="utf-8"))
    real_by_id = {int(m["id"]): m for m in real_meta["monsters"]}

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode=args.obs_mode,
        pool_file=args.pool_file,
    ) as env:
        model, ckpt_meta = load_compat_model(Path(args.ckpt), env.dims, device)
        print(
            f"[meta-eval] Loaded {args.ckpt} (upd={ckpt_meta.get('update')}, dims={env.dims}, obs_mode={args.obs_mode}) on {device}",
            flush=True,
        )

        # 1. Self-play per-monster win rates
        sp = run_selfplay_meta(env, model, device, games=args.games, seed=args.seed, deterministic=False)
        print(
            f"[meta-eval] Self-play done: {sp['games']} games in {sp['elapsed_s']:.1f}s | "
            f"avg_steps={sp['avg_steps']:.1f} | draw_rate={sp['draw_rate']*100:.1f}%",
            flush=True,
        )

        rows = []
        for idx, r in enumerate(env.roster):
            mid = int(r["id"])
            ov = sp["overall"][idx]
            nm = sp["non_mirror"][idx]
            ov_n = max(1, ov["w"] + ov["d"] + ov["l"])
            nm_n = max(1, nm["w"] + nm["d"] + nm["l"])
            ov_wr = (ov["w"] + 0.5 * ov["d"]) / ov_n * 100.0
            nm_wr = (nm["w"] + 0.5 * nm["d"]) / nm_n * 100.0
            real = real_by_id.get(mid)
            real_wr = float(real["winRate"]) if real else None
            real_rank = int(real["rateRank"]) if real else None
            rows.append({
                "id": mid,
                "name": r["name"],
                "limit": r.get("limit") or "-",
                "games": ov_n,
                "nm_games": nm_n,
                "ai_wr": round(ov_wr, 2),
                "ai_nm_wr": round(nm_wr, 2),
                "real_wr": round(real_wr, 2) if real_wr is not None else None,
                "real_rank": real_rank,
                "delta_nm": round(nm_wr - real_wr, 2) if real_wr is not None else None,
            })

        rows_sorted = sorted(rows, key=lambda x: x["ai_nm_wr"], reverse=True)
        matched = [x for x in rows_sorted if x["real_wr"] is not None]
        x_ai = np.asarray([x["ai_nm_wr"] for x in matched], dtype=np.float64)
        x_real = np.asarray([x["real_wr"] for x in matched], dtype=np.float64)
        # Center both around their 30-pet mean to measure relative tier gap cleanly
        ai_mean = float(x_ai.mean())
        real_mean = float(x_real.mean())
        pearson = _pearson(x_ai, x_real)
        spearman = _spearman(x_ai, x_real)
        mae_raw = float(np.mean(np.abs(x_ai - x_real)))
        mae_centered = float(np.mean(np.abs((x_ai - ai_mean) - (x_real - real_mean))))

        print(
            f"\n=== AI (live 6v6 self-play, N={sp['games']}) vs Real Seerinfo 7d Sports Meta (30 pets) ===\n"
            f"  Pearson r = {pearson:.3f} | Spearman rho = {spearman:.3f} | "
            f"MAE(raw) = {mae_raw:.2f}% | MAE(mean-centered) = {mae_centered:.2f}% "
            f"(AI mean={ai_mean:.2f}%, Real 30-pet mean={real_mean:.2f}%)",
            flush=True,
        )
        print(
            f"  {'#':>2s} {'精灵':<14s} {'限':<3s} | {'AI非镜胜率':>9s} {'(局数)':>6s} | {'实机7日胜率':>9s} {'(实机榜)':>6s} | {'原始差值':>8s} {'去均值差':>8s}",
            flush=True,
        )
        print("  " + "-" * 86, flush=True)
        for rank, row in enumerate(rows_sorted, 1):
            rwr = f"{row['real_wr']:6.2f}%" if row["real_wr"] is not None else "    N/A"
            rrk = f"#{row['real_rank']:<4d}" if row["real_rank"] is not None else "  N/A"
            d_raw = f"{row['delta_nm']:+7.2f}%" if row["delta_nm"] is not None else "     N/A"
            c_diff = (row["ai_nm_wr"] - ai_mean) - (row["real_wr"] - real_mean) if row["real_wr"] is not None else None
            d_cen = f"{c_diff:+7.2f}%" if c_diff is not None else "     N/A"
            row["delta_centered"] = round(c_diff, 2) if c_diff is not None else None
            print(
                f"  {rank:2d} {row['name']:<14s} {row['limit']:<3s} | {row['ai_nm_wr']:8.2f}% ({row['nm_games']:4d}) | "
                f"{rwr:>9s} ({rrk}) | {d_raw:>8s} {d_cen:>8s}",
                flush=True,
            )

        # 2. Quick live strength benchmark vs teacher / heuristic / peak_script (+ optional compare_ckpt)
        bench_res = {}
        if args.bench_games > 0:
            teams_b, seeds_b = make_mirrored_teams(env.roster, args.bench_games, rule_mode=args.rule_mode, seed=args.seed + 777)
            nn_models = {"best": model}
            if args.compare_ckpt and Path(args.compare_ckpt).exists():
                m2, _ = load_compat_model(Path(args.compare_ckpt), env.dims, device)
                nn_models["cmp"] = m2
            print(f"\n=== Quick Live-Mode Strength Check ({args.bench_games} mirrored games/opp) ===", flush=True)
            for opp in ["teacher", "heuristic", "peak_script"] + (["cmp"] if "cmp" in nn_models else []):
                r_m = play_matchup(env, "best", opp, teams_b, seeds_b, nn_models, device)
                bench_res[opp] = r_m
                print(
                    f"  best vs {opp:<12s} | score={r_m['score']*100:5.1f}% "
                    f"(W{r_m['wins']}/D{r_m['draws']}/L{r_m['losses']}) | avg_steps={r_m['avg_steps']:.1f}",
                    flush=True,
                )

    out_path = Path(args.out) if args.out else (Path(args.ckpt).parent / "monster_meta_report.json")
    out_path.write_text(
        json.dumps(
            {
                "ckpt": args.ckpt,
                "update": ckpt_meta.get("update"),
                "obs_mode": args.obs_mode,
                "selfplay_games": sp["games"],
                "draw_rate": sp["draw_rate"],
                "avg_steps": sp["avg_steps"],
                "pearson_r": round(pearson, 4),
                "spearman_rho": round(spearman, 4),
                "mae_raw": round(mae_raw, 2),
                "mae_centered": round(mae_centered, 2),
                "ai_mean_wr": round(ai_mean, 2),
                "real_30pet_mean_wr": round(real_mean, 2),
                "monsters": rows_sorted,
                "bench": bench_res,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\n[meta-eval] Saved full JSON report -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
