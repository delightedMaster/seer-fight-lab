"""Build calibrated 67-pet 6v6 RL BP matchup matrices (sports &/or wild).

Example:
    python rl/build_bp_matrix.py --mode both --games 40960 --workers 32
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from bp_engine import build_rl_6v6_matchup_matrix


def run_mode(
    mode: str,
    ckpt: Path,
    profile: Path | None,
    out_path: Path,
    num_games: int,
    workers: int,
    envs_per_worker: int,
    prior_strength: float,
    base_seed: int,
) -> None:
    if not ckpt.exists():
        raise FileNotFoundError(f"Checkpoint not found: {ckpt}")
    bp = profile if (profile is not None and profile.exists()) else None
    roster, M = build_rl_6v6_matchup_matrix(
        checkpoint=ckpt,
        num_games=num_games,
        workers=workers,
        envs_per_worker=envs_per_worker,
        rule_mode=mode,
        prior_strength=prior_strength,
        save_path=out_path,
        base_seed=base_seed,
        obs_mode="live",
        build_mode="resist_only",
        build_profile=bp,
        pool_mode="all",
        verbose=True,
    )
    legal = [i for i, r in enumerate(roster) if not (mode == "sports" and r.get("limit") == "ban")]
    scores = [(i, float(M[i, legal].mean())) for i in legal]
    scores.sort(key=lambda kv: -kv[1])
    print(f"\n=== [{mode.upper()}] Saved {out_path} ({len(roster)}p, {len(legal)} legal) ===")
    print("Top 15 by 6v6 empirical matchup strength:")
    for rk, (i, sc) in enumerate(scores[:15], 1):
        r = roster[i]
        print(f"  #{rk:02d} {r['id']:>5} {r['name']:<16} [{r.get('role','core'):<8}] lim={str(r.get('limit')):4s} avg_M={sc:.4f}")
    print("Bottom 10 by 6v6 empirical matchup strength:")
    for rk, (i, sc) in enumerate(scores[-10:], len(scores) - 9):
        r = roster[i]
        print(f"  #{rk:02d} {r['id']:>5} {r['name']:<16} [{r.get('role','core'):<8}] lim={str(r.get('limit')):4s} avg_M={sc:.4f}")
    print("", flush=True)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--mode", choices=("sports", "wild", "both"), default="both")
    p.add_argument("--games", type=int, default=40960, help="Number of 6v6 self-play games per mode")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--prior-strength", type=float, default=4.0)
    p.add_argument("--sports-ckpt", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt")
    p.add_argument("--wild-ckpt", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "wild" / "champion_6v6.pt")
    p.add_argument("--sports-profile", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "sports" / "build_profile_sports.json")
    p.add_argument("--wild-profile", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "wild" / "build_profile_wild.json")
    p.add_argument("--sports-out", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "sports" / "matchup_67p_sports.json")
    p.add_argument("--wild-out", type=Path, default=RL_DIR / "checkpoints_v6_67p" / "wild" / "matchup_67p_wild.json")
    p.add_argument("--seed", type=int, default=97000)
    args = p.parse_args()

    if args.mode in ("sports", "both"):
        run_mode(
            "sports",
            args.sports_ckpt,
            args.sports_profile,
            args.sports_out,
            args.games,
            args.workers,
            args.envs_per_worker,
            args.prior_strength,
            args.seed,
        )
    if args.mode in ("wild", "both"):
        run_mode(
            "wild",
            args.wild_ckpt,
            args.wild_profile,
            args.wild_out,
            args.games,
            args.workers,
            args.envs_per_worker,
            args.prior_strength,
            args.seed + 50000,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
