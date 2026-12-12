"""Evaluate all saved milestone checkpoints in a run directory on identical mirrored 6v6 live games.

Selects the true strongest checkpoint (highest weighted score vs teacher / heuristic / peak_script)
and copies it to `<dir>/champion_6v6.pt` while writing a full JSON report.
"""
from __future__ import annotations

import argparse
import json
import shutil
import time
from pathlib import Path

import numpy as np
import torch

from benchmark_4way import load_compat_model, make_mirrored_teams, make_sparring_teams, play_matchup
from env import SeerVecEnv


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--dir", type=str, required=True, help="Checkpoint directory containing updXXXX_6v6.pt / best_6v6.pt")
    p.add_argument("--bc-ckpt", type=str, default="", help="Optional explicit BC baseline checkpoint to include")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles")
    p.add_argument("--sparring-max", type=int, default=2)
    p.add_argument("--games", type=int, default=128, help="Even number of mirrored 6v6 Core games per opponent")
    p.add_argument("--games-sparring", type=int, default=0, help="Asymmetric Core-vs-Sparring games per checkpoint")
    p.add_argument("--sparring-bot", type=str, default="teacher_d1", choices=["teacher", "teacher_d1", "heuristic", "peak_script"])
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--seed", type=int, default=20261208)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    ckpt_dir = Path(args.dir)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    profile_arg = args.build_profile if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists()) else None

    cands: list[Path] = []
    if args.bc_ckpt and Path(args.bc_ckpt).exists():
        cands.append(Path(args.bc_ckpt))
    else:
        for bc_name in ("bc_live_400k.pt", "bc_live_200k.pt"):
            bc_path = ckpt_dir / bc_name
            if bc_path.exists():
                cands.append(bc_path)
                break
    cands.extend(sorted(ckpt_dir.glob("upd*_6v6.pt")))
    cands.extend(sorted(ckpt_dir.glob("ema_upd*_6v6.pt")))
    best_path = ckpt_dir / "best_6v6.pt"
    if best_path.exists():
        cands.append(best_path)

    if not cands:
        raise SystemExit(f"No checkpoints found in {ckpt_dir}")

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode=args.obs_mode,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
        sparring_max=args.sparring_max,
    ) as env:
        core_allowed = env.core_indices if args.pool_mode != "all" else None
        teams, seeds = make_mirrored_teams(
            env.roster, args.games, rule_mode=args.rule_mode, seed=args.seed, allowed_indices=core_allowed
        )
        use_spar = args.games_sparring > 0 and len(env.sparring_indices) > 0
        sp_teams, sp_seeds = (
            make_sparring_teams(
                env.roster,
                args.games_sparring,
                env.core_indices,
                env.sparring_indices,
                rule_mode=args.rule_mode,
                sparring_max=args.sparring_max,
                seed=args.seed + 1,
            )
            if use_spar
            else ([], [])
        )
        rows: list[dict] = []
        spar_hdr = f" | {'vsSpar':>10s}" if use_spar else ""
        print(
            f"\n[milestones] Evaluating {len(cands)} checkpoints in {ckpt_dir} "
            f"({args.games} mirrored Core games/opp"
            + (f" + {args.games_sparring} Core-vs-Sparring vs {args.sparring_bot}" if use_spar else "")
            + f", pool={args.pool_mode}, obs_mode={args.obs_mode})...",
            flush=True,
        )
        print(
            f"  {'Checkpoint':<24s} | {'vsTeacher':>10s} | {'vsHeur':>10s} | {'vsPeak':>10s}{spar_hdr} | {'Combo':>8s} | {'Time':>6s}",
            flush=True,
        )
        print("  " + "-" * (95 if use_spar else 82), flush=True)

        for path in cands:
            t0 = time.perf_counter()
            model, meta = load_compat_model(path, env.dims, device, env_info=env.info)
            nn_models = {"cand": model}
            res_t = play_matchup(env, "cand", "teacher", teams, seeds, nn_models, device)
            res_h = play_matchup(env, "cand", "heuristic", teams, seeds, nn_models, device)
            res_p = play_matchup(env, "cand", "peak_script", teams, seeds, nn_models, device)
            res_s = (
                play_matchup(env, "cand", args.sparring_bot, sp_teams, sp_seeds, nn_models, device)
                if use_spar
                else None
            )
            if res_s is not None:
                combo = 0.40 * res_t["score"] + 0.25 * res_h["score"] + 0.15 * res_p["score"] + 0.20 * res_s["score"]
            else:
                combo = 0.50 * res_t["score"] + 0.30 * res_h["score"] + 0.20 * res_p["score"]
            dt = time.perf_counter() - t0
            rec = {
                "name": path.name,
                "path": str(path),
                "update": meta.get("update"),
                "vs_teacher": res_t,
                "vs_heuristic": res_h,
                "vs_peak_script": res_p,
                "combo_score": combo,
            }
            if res_s is not None:
                rec["vs_sparring"] = res_s
            rows.append(rec)
            spar_cell = f" | {res_s['score']*100:9.1f}%" if res_s is not None else ""
            print(
                f"  {path.name:<24s} | {res_t['score']*100:9.1f}% | {res_h['score']*100:9.1f}% | "
                f"{res_p['score']*100:9.1f}%{spar_cell} | {combo*100:7.2f}% | {dt:5.1f}s",
                flush=True,
            )

    rows_sorted = sorted(
        rows,
        key=lambda r: (r["combo_score"], r["vs_teacher"]["score"], int(r.get("update") or 0)),
        reverse=True,
    )
    champ = rows_sorted[0]
    champ_dst = ckpt_dir / "champion_6v6.pt"
    shutil.copy2(champ["path"], champ_dst)

    combo_desc = (
        f"40% vsTeach + 25% vsHeur + 15% vsPeak + 20% vsSpar({args.sparring_bot})"
        if any("vs_sparring" in r for r in rows_sorted)
        else "50% vsTeach + 30% vsHeur + 20% vsPeak"
    )
    print(f"\n[milestones] === Top 5 Milestones ({combo_desc}) ===", flush=True)
    for rank, r in enumerate(rows_sorted[:5], 1):
        spar_str = f" | vsSpar={r['vs_sparring']['score']*100:5.1f}%" if "vs_sparring" in r else ""
        print(
            f"  #{rank} {r['name']:<24s} | Combo={r['combo_score']*100:6.2f}% | "
            f"vsTeach={r['vs_teacher']['score']*100:5.1f}% (W{r['vs_teacher']['wins']}/D{r['vs_teacher']['draws']}/L{r['vs_teacher']['losses']}) | "
            f"vsHeur={r['vs_heuristic']['score']*100:5.1f}% | vsPeak={r['vs_peak_script']['score']*100:5.1f}%{spar_str}",
            flush=True,
        )
    print(f"[milestones] Promoted {champ['name']} -> {champ_dst}", flush=True)

    out_path = Path(args.out) if args.out else (ckpt_dir / "milestone_sweep.json")
    out_path.write_text(
        json.dumps(
            {
                "obs_mode": args.obs_mode,
                "pool_mode": args.pool_mode,
                "games": args.games,
                "games_sparring": args.games_sparring,
                "sparring_bot": args.sparring_bot if args.games_sparring > 0 else None,
                "ranking": rows_sorted,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[milestones] Saved report -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
