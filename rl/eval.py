"""Evaluate trained Seer 1v1 RL checkpoint across all 7x7 matchups vs Random, Greedy, Heuristic, and Nash Strategy."""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import torch

from env import SeerVecEnv
from model import load_checkpoint
from train import evaluate_vs_bot


@torch.no_grad()
def evaluate_vs_strategy(model, device: torch.device, games: int = 10, samples: int = 1) -> dict[str, float]:
    """Play full matches against the repo's Regret-Matching Nash solver (simulator/strategy.mjs)."""
    with SeerVecEnv(num_workers=1, envs_per_worker=1) as env:
        n = len(env.roster)
        wins = losses = draws = 0
        for g in range(games):
            a_idx = g % n
            b_idx = (g * 3 + 1) % n
            obs0, _ = env.reset(pairs=[[a_idx, b_idx]], seeds=[50000 + g])
            for _ in range(12):
                act0, _, _, _ = model.act(obs0, device, deterministic=True)
                strat = env.strategy_action(worker_idx=0, env_idx=0, side=1, samples=samples)
                act1 = int(strat["action"])
                obs0, _, _, _, dones, outcomes = env.step(
                    [int(act0.item())], actions1=[act1], shaping=0.0, auto_reset=False
                )
                if dones[0]:
                    if outcomes[0] == "A":
                        wins += 1
                    elif outcomes[0] == "B":
                        losses += 1
                    else:
                        draws += 1
                    break
        total = max(1, wins + losses + draws)
        return {"wins": wins, "losses": losses, "draws": draws, "score": (wins + 0.5 * draws) / total}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--ckpt", type=str, default="checkpoints/best.pt")
    p.add_argument("--episodes", type=int, default=196)
    p.add_argument("--vs-strategy", type=int, default=14, help="Games vs Regret-Matching Nash solver (0 to skip)")
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    model, meta = load_checkpoint(Path(args.ckpt), device)
    print(f"[eval] Loaded {args.ckpt} (update={meta.get('update')}, steps={meta.get('total_steps')})")

    with SeerVecEnv(num_workers=2, envs_per_worker=16) as env:
        for bot in ["random", "greedy", "heuristic"]:
            res = evaluate_vs_bot(model, env, device, bot, episodes=args.episodes)
            print(
                f"  vs {bot:9s} ({res['games']:3d} games): score={res['score']*100:5.1f}% "
                f"(W {res['win_rate']*100:4.1f}% / D {res['draw_rate']*100:4.1f}% / L {res['loss_rate']*100:4.1f}%)"
            )

    if args.vs_strategy > 0:
        res = evaluate_vs_strategy(model, device, games=args.vs_strategy)
        print(
            f"  vs strategy  ({args.vs_strategy:3d} games): score={res['score']*100:5.1f}% "
            f"(W {res['wins']} / D {res['draws']} / L {res['losses']})"
        )


if __name__ == "__main__":
    main()
