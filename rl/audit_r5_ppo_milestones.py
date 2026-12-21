"""High-power pure-NN milestone round-robin for R5 PPO (sports / wild).

Screens upd0050/0100/0150/0200 and their EMA checkpoints (plus optional best_6v6.pt)
against R5 and R4 on the exact official 1024g mirrored core teams/seeds. Selection
only; bots and Sparring verification follow for the top candidates.
"""
from __future__ import annotations

import argparse
import itertools
import json
import time
from pathlib import Path

import torch

from benchmark_4way import load_compat_model, make_mirrored_teams, play_matchup
from env import SeerVecEnv

RL_DIR = Path(__file__).resolve().parent
ROOT = RL_DIR / "checkpoints_v7_flywheel"


def candidate_paths(
    rule_mode: str,
    milestones: list[int] | None = None,
    anchors: list[str] | None = None,
    include_best: bool = False,
    extra_ckpts: list[str] | None = None,
    ppo_dir_name: str = "r5_ppo",
):
    ppo = ROOT / ppo_dir_name / rule_mode
    known_anchors = {
        "R4": ROOT / f"{rule_mode}_r4" / f"flywheel_r4_{rule_mode}_bc_6v6.pt",
        "R5": ROOT / f"{rule_mode}_r5" / f"flywheel_r5_{rule_mode}_bc_6v6.pt",
        "u200": ppo / "upd0200_6v6.pt",
        "e200": ppo / "ema_upd0200_6v6.pt",
        "champ": ppo / "champion_6v6.pt",
    }
    out = {}
    for spec in (extra_ckpts or []):
        if "=" not in spec:
            raise ValueError(f"--extra-ckpt must be NAME=PATH, got '{spec}'")
        name, raw_path = spec.split("=", 1)
        out[name.strip()] = Path(raw_path.strip())
    for a in (anchors if anchors is not None else ["R4", "R5"]):
        if a not in known_anchors:
            raise ValueError(f"Unknown anchor '{a}'. Known: {sorted(known_anchors)}")
        out[a] = known_anchors[a]
    if include_best and (ppo / "best_6v6.pt").exists():
        out["best"] = ppo / "best_6v6.pt"
    for u in (milestones if milestones is not None else [50, 100, 150, 200]):
        out[f"u{u:03d}"] = ppo / f"upd{u:04d}_6v6.pt"
        out[f"e{u:03d}"] = ppo / f"ema_upd{u:04d}_6v6.pt"
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--rule-mode", choices=["sports", "wild"], default="sports")
    p.add_argument("--milestones", type=str, default="50,100,150,200", help="Comma-separated update milestones")
    p.add_argument("--anchors", type=str, default="R4,R5", help="Comma-separated anchors (R4,R5,u200,e200,champ)")
    p.add_argument("--extra-ckpt", action="append", default=[], help="Extra candidate NAME=PATH (repeatable)")
    p.add_argument("--ppo-dir", type=str, default="r5_ppo", help="Subdir under checkpoints_v7_flywheel for PPO checkpoints")
    p.add_argument("--include-best", action="store_true")
    p.add_argument("--tag", type=str, default="", help="Optional output filename tag (e.g. 400)")
    p.add_argument("--out", type=str, default="", help="Optional explicit output JSON path")
    p.add_argument("--games", type=int, default=1024)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    mode = args.rule_mode
    milestones = [int(x.strip()) for x in args.milestones.split(",") if x.strip()]
    anchors = [x.strip() for x in args.anchors.split(",") if x.strip()]
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    build_profile = RL_DIR / "checkpoints_v6_67p" / mode / f"build_profile_{mode}.json"
    out_dir = ROOT / "r5_ppo_audit"
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = candidate_paths(
        mode,
        milestones=milestones,
        anchors=anchors,
        include_best=args.include_best,
        extra_ckpts=args.extra_ckpt,
        ppo_dir_name=args.ppo_dir,
    )
    for name, path in paths.items():
        if not path.exists():
            raise FileNotFoundError(f"{name}: {path}")

    total_pairs = len(paths) * (len(paths) - 1) // 2
    print("=" * 100, flush=True)
    print(f"R5 PPO MILESTONE ROUND ROBIN | mode={mode} | games={args.games} | candidates={len(paths)} | "
          f"pairs={total_pairs}", flush=True)
    print("=" * 100, flush=True)

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=mode,
        build_mode="resist_only",
        build_profile=str(build_profile) if build_profile.exists() else None,
        obs_mode="live",
        pool_mode="core_vs_sparring",
        sparring_rate=0.0,
        sparring_max=2,
    ) as env:
        models = {}
        for name, path in paths.items():
            m, _ = load_compat_model(path, env.dims, device, env_info=env.info)
            models[name] = m
            print(f"[audit] loaded {name:5s}: {path.name}", flush=True)

        teams, seeds = make_mirrored_teams(
            env.roster, args.games, rule_mode=mode, seed=20261207, allowed_indices=env.core_indices
        )
        names = list(paths.keys())
        matrix = {n: {} for n in names}
        t_all = time.perf_counter()
        for i, (a, b) in enumerate(itertools.combinations(names, 2), 1):
            t0 = time.perf_counter()
            r = play_matchup(env, a, b, teams, seeds, models, device)
            mat = {
                "wins": r["wins"], "draws": r["draws"], "losses": r["losses"],
                "games": r["games"], "score": r["score"],
                "win_rate": r["win_rate"], "draw_rate": r["draw_rate"], "loss_rate": r["loss_rate"],
                "avg_steps": r["avg_steps"], "elapsed_s": time.perf_counter() - t0,
            }
            matrix[a][b] = mat
            matrix[b][a] = {
                "wins": r["losses"], "draws": r["draws"], "losses": r["wins"],
                "games": r["games"], "score": 1.0 - r["score"],
                "win_rate": r["loss_rate"], "draw_rate": r["draw_rate"], "loss_rate": r["win_rate"],
                "avg_steps": r["avg_steps"], "elapsed_s": mat["elapsed_s"], "derived": True,
            }
            print(
                f"[{i:2d}/{total_pairs}] {a:5s} vs {b:5s} | score={r['score']*100:6.2f}% "
                f"(W{r['wins']:3d}/D{r['draws']:2d}/L{r['losses']:3d}) | {mat['elapsed_s']:5.1f}s",
                flush=True,
            )

        # Average score across all opponents; direct H2H vs anchors.
        rows = []
        for n in names:
            scores = [matrix[n][o]["score"] for o in names if o != n]
            wins = sum(matrix[n][o]["wins"] for o in names if o != n)
            draws = sum(matrix[n][o]["draws"] for o in names if o != n)
            losses = sum(matrix[n][o]["losses"] for o in names if o != n)
            rows.append({
                "name": n,
                "avg_score": sum(scores) / len(scores),
                "vs_R4": matrix[n].get("R4", {}).get("score"),
                "vs_R5": matrix[n].get("R5", {}).get("score"),
                "vs_e200": matrix[n].get("e200", {}).get("score"),
                "vs_u200": matrix[n].get("u200", {}).get("score"),
                "wins": wins, "draws": draws, "losses": losses,
            })
        rows.sort(key=lambda x: -x["avg_score"])
        print(f"\n=== MILESTONE RANKING ({mode}, {args.games}g core avg score vs other {len(names)-1} candidates) ===", flush=True)
        print("Rank Model | AvgScore | vsR5  | vsE200 | vsU200 | Total W/D/L", flush=True)
        for i, row in enumerate(rows, 1):
            vs_r5 = f"{row['vs_R5']*100:5.2f}%" if row['vs_R5'] is not None else "  --- "
            vs_e200 = f"{row['vs_e200']*100:5.2f}%" if row['vs_e200'] is not None else "  --- "
            vs_u200 = f"{row['vs_u200']*100:5.2f}%" if row['vs_u200'] is not None else "  --- "
            print(
                f"{i:2d}   {row['name']:5s} | {row['avg_score']*100:7.2f}% | "
                f"{vs_r5} | {vs_e200} | {vs_u200} | "
                f"W{row['wins']}/D{row['draws']}/L{row['losses']}",
                flush=True,
            )

        out = {
            "rule_mode": mode,
            "games": args.games,
            "candidates": {k: str(v) for k, v in paths.items()},
            "matrix": matrix,
            "ranking": rows,
            "elapsed_s": time.perf_counter() - t_all,
        }
        tag_part = f"_{args.tag}" if args.tag else ""
        out_path = Path(args.out) if args.out else (out_dir / f"{mode}_milestones{tag_part}_{args.games}g.json")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n[audit] Saved -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
