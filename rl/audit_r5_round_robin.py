"""One-off R5 plateau audit: high-power pure-NN round-robin + bot/sparring checks.

Not part of the training pipeline. Reuses benchmark_4way helpers so teams/seeds are
consistent with the official 128g benchmarks.
"""
from __future__ import annotations

import argparse
import itertools
import json
import time
from pathlib import Path

import torch

from benchmark_4way import (
    load_compat_model,
    make_mirrored_teams,
    make_sparring_teams,
    play_matchup,
)
from env import SeerVecEnv

RL_DIR = Path(__file__).resolve().parent
ROOT = RL_DIR / "checkpoints_v7_flywheel"

NN_CKPTS = {
    "R3": "sports_r3/flywheel_r3_sports_bc_6v6.pt",
    "R3.1": "sports_r3/flywheel_r3_1_sports_cal_6v6.pt",
    "R4": "sports_r4/flywheel_r4_sports_bc_6v6.pt",
    "R5": "sports_r5/flywheel_r5_sports_bc_6v6.pt",
}
NN_CKPTS_WILD = {
    "R3": "wild_r3/flywheel_r3_wild_bc_6v6.pt",
    "R3.1": "wild_r3/flywheel_r3_1_wild_cal_6v6.pt",
    "R4": "wild_r4/flywheel_r4_wild_bc_6v6.pt",
    "R5": "wild_r5/flywheel_r5_wild_bc_6v6.pt",
}
BOTS = ["teacher", "heuristic", "peak_script"]
SPARRING_BOTS = ["teacher", "teacher_d1", "heuristic", "peak_script"]


def play_pair(env, a, b, teams, seeds, models, device):
    t0 = time.perf_counter()
    r = play_matchup(env, a, b, teams, seeds, models, device)
    r["elapsed_s"] = time.perf_counter() - t0
    print(
        f"  {a:6s} vs {b:12s} | score={r['score']*100:6.2f}% "
        f"(W{r['wins']:3d}/D{r['draws']:2d}/L{r['losses']:3d}) "
        f"| avg_steps={r['avg_steps']:5.1f} | {r['elapsed_s']:6.1f}s",
        flush=True,
    )
    return r


def run_mode(args, mode: str):
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    build_profile = RL_DIR / "checkpoints_v6_67p" / mode / f"build_profile_{mode}.json"
    ckpt_map = NN_CKPTS if mode == "sports" else NN_CKPTS_WILD
    out_dir = ROOT / "r5_audit"
    out_dir.mkdir(parents=True, exist_ok=True)

    print("=" * 100, flush=True)
    print(f"R5 AUDIT | mode={mode} | core_games={args.core_games} | bot_games={args.bot_games} | "
          f"sparring_games={args.sparring_games}", flush=True)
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
        for name, rel in ckpt_map.items():
            p = ROOT / rel
            if not p.exists():
                raise FileNotFoundError(p)
            m, _ = load_compat_model(p, env.dims, device, env_info=env.info)
            models[name] = m
            print(f"[audit] loaded {name}: {p.name}", flush=True)

        result = {
            "rule_mode": mode,
            "core_games": args.core_games,
            "bot_games": args.bot_games,
            "sparring_games": args.sparring_games,
            "models": list(models),
            "core": {},
            "bots": {},
            "sparring": {},
        }

        # 1) High-power pure-NN round robin on the exact official core teams/seeds.
        teams, seeds = make_mirrored_teams(
            env.roster, args.core_games, rule_mode=mode, seed=20261207, allowed_indices=env.core_indices
        )
        print(f"\n[Arena] Core pure-NN round robin ({args.core_games}g, {len(teams)} mirrored games)", flush=True)
        names = list(models)
        for a, b in itertools.combinations(names, 2):
            r = play_pair(env, a, b, teams, seeds, models, device)
            result["core"].setdefault(a, {})[b] = r
            # reverse row entry is implied by the mirrored games; store for convenience
            result["core"].setdefault(b, {})[a] = {
                "score": 1.0 - r["score"],
                "wins": r["losses"],
                "draws": r["draws"],
                "losses": r["wins"],
                "games": r["games"],
                "win_rate": r["loss_rate"],
                "draw_rate": r["draw_rate"],
                "loss_rate": r["win_rate"],
                "avg_steps": r["avg_steps"],
                "elapsed_s": r["elapsed_s"],
                "derived": True,
            }

        # 2) Absolute strength vs fixed bots, fewer games because teacher is expensive.
        if args.bot_games > 0:
            bot_teams = teams[: args.bot_games]
            bot_seeds = seeds[: args.bot_games]
            print(f"\n[Arena] NN vs fixed bots ({args.bot_games}g, {len(bot_teams)} mirrored games)", flush=True)
            for a in names:
                for b in BOTS:
                    r = play_pair(env, a, b, bot_teams, bot_seeds, models, device)
                    result["bots"].setdefault(a, {})[b] = r

        # 3) Sparring robustness: R4/R5 as core side vs sparring-injected bots.
        if args.sparring_games > 0:
            sp_teams, sp_seeds = make_sparring_teams(
                env.roster,
                args.sparring_games,
                env.core_indices,
                env.sparring_indices,
                rule_mode=mode,
                sparring_max=2,
                seed=20261209,
            )
            print(f"\n[Arena] Sparring robustness ({args.sparring_games}g)", flush=True)
            for a in [n for n in ("R4", "R5") if n in models]:
                for b in SPARRING_BOTS:
                    r = play_pair(env, a, b, sp_teams, sp_seeds, models, device)
                    result["sparring"].setdefault(a, {})[b] = r

        out_path = out_dir / f"{mode}_round_robin_audit.json"
        out_path.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n[audit] Saved -> {out_path}", flush=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--rule-mode", choices=["sports", "wild", "all"], default="all")
    p.add_argument("--core-games", type=int, default=1024)
    p.add_argument("--bot-games", type=int, default=256)
    p.add_argument("--sparring-games", type=int, default=256)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    modes = ["sports", "wild"] if args.rule_mode == "all" else [args.rule_mode]
    for mode in modes:
        run_mode(args, mode)


if __name__ == "__main__":
    main()
