"""Final 256g bot/Sparring gate for R5-PPO finalists (sports / wild)."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from benchmark_4way import load_compat_model, make_mirrored_teams, make_sparring_teams, play_matchup
from env import SeerVecEnv

RL_DIR = Path(__file__).resolve().parent
FLYWHEEL_ROOT = RL_DIR / "checkpoints_v7_flywheel"
BOTS = ["teacher", "teacher_d1", "heuristic", "peak_script"]


def resolve_finalists(
    rule_mode: str,
    candidates: str | None,
    from_milestones: Path | None,
    top_k: int,
    exclude: set[str] | None = None,
    extra_ckpts: list[str] | None = None,
    ppo_dir_name: str = "r5_ppo",
):
    ppo = FLYWHEEL_ROOT / ppo_dir_name / rule_mode
    known = {
        "R4": FLYWHEEL_ROOT / f"{rule_mode}_r4" / f"flywheel_r4_{rule_mode}_bc_6v6.pt",
        "R5": FLYWHEEL_ROOT / f"{rule_mode}_r5" / f"flywheel_r5_{rule_mode}_bc_6v6.pt",
        "best": ppo / "best_6v6.pt",
        "champ": ppo / "champion_6v6.pt",
    }
    for u in range(50, 2001, 50):
        known[f"u{u:03d}"] = ppo / f"upd{u:04d}_6v6.pt"
        known[f"e{u:03d}"] = ppo / f"ema_upd{u:04d}_6v6.pt"
    for spec in (extra_ckpts or []):
        if "=" not in spec:
            raise ValueError(f"--extra-ckpt must be NAME=PATH, got '{spec}'")
        name, raw_path = spec.split("=", 1)
        known[name.strip()] = Path(raw_path.strip())

    skip = exclude if exclude is not None else {"R4", "R5"}
    if candidates:
        names = [c.strip() for c in candidates.split(",") if c.strip()]
    elif from_milestones is not None:
        data = json.loads(from_milestones.read_text(encoding="utf-8"))
        names = [
            row["name"]
            for row in data["ranking"]
            if row["name"] not in skip
        ][:top_k]
    else:
        names = ["e200", "u200"]

    out = {}
    for name in names:
        if name not in known:
            raise ValueError(f"Unknown candidate '{name}'. Known: {sorted(known)}")
        out[name] = known[name]
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--rule-mode", choices=["sports", "wild"], default="sports")
    p.add_argument("--candidates", type=str, default=None, help="Comma-separated candidate names, e.g. e400,u400")
    p.add_argument("--from-milestones", type=str, default=None, help="Path to milestones JSON to pick top-k PPO finalists")
    p.add_argument("--exclude", type=str, default="R4,R5", help="Comma-separated anchors to exclude when picking from milestones")
    p.add_argument("--extra-ckpt", action="append", default=[], help="Extra candidate NAME=PATH (repeatable)")
    p.add_argument("--ppo-dir", type=str, default="r5_ppo", help="Subdir under checkpoints_v7_flywheel for PPO checkpoints")
    p.add_argument("--tag", type=str, default="", help="Optional output filename tag (e.g. 400)")
    p.add_argument("--out", type=str, default="", help="Optional explicit output JSON path")
    p.add_argument("--top-k", type=int, default=2)
    p.add_argument("--games", type=int, default=256)
    p.add_argument("--sparring-games", type=int, default=256)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    mode = args.rule_mode
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    build_profile = RL_DIR / "checkpoints_v6_67p" / mode / f"build_profile_{mode}.json"
    out_dir = FLYWHEEL_ROOT / "r5_ppo_audit"
    out_dir.mkdir(parents=True, exist_ok=True)
    exclude = {x.strip() for x in args.exclude.split(",") if x.strip()}
    finalists = resolve_finalists(
        mode,
        args.candidates,
        Path(args.from_milestones) if args.from_milestones else None,
        args.top_k,
        exclude=exclude,
        extra_ckpts=args.extra_ckpt,
        ppo_dir_name=args.ppo_dir,
    )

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
        for name, path in finalists.items():
            if not path.exists():
                raise FileNotFoundError(path)
            m, _ = load_compat_model(path, env.dims, device, env_info=env.info)
            models[name] = m
            print(f"[gate] loaded {name}: {path.name}", flush=True)

        teams, seeds = make_mirrored_teams(
            env.roster, args.games, rule_mode=mode, seed=20261207, allowed_indices=env.core_indices
        )
        sp_teams, sp_seeds = make_sparring_teams(
            env.roster, args.sparring_games, env.core_indices, env.sparring_indices,
            rule_mode=mode, sparring_max=2, seed=20261209,
        )

        result = {
            "rule_mode": mode,
            "games": args.games,
            "sparring_games": args.sparring_games,
            "finalists": {k: str(v) for k, v in finalists.items()},
            "core_bots": {},
            "sparring": {},
        }
        for name in finalists:
            result["core_bots"][name] = {}
            result["sparring"][name] = {}
            print(f"\n=== {mode} {name} core bots ({args.games}g) ===", flush=True)
            for bot in BOTS:
                r = play_matchup(env, name, bot, teams, seeds, models, device)
                result["core_bots"][name][bot] = r
                print(f"  {name} vs {bot:11s}: {r['score']*100:6.2f}% "
                      f"(W{r['wins']}/D{r['draws']}/L{r['losses']})", flush=True)
            print(f"=== {mode} {name} sparring ({args.sparring_games}g) ===", flush=True)
            for bot in BOTS:
                r = play_matchup(env, name, bot, sp_teams, sp_seeds, models, device)
                result["sparring"][name][bot] = r
                print(f"  {name} vs {bot:11s}: {r['score']*100:6.2f}% "
                      f"(W{r['wins']}/D{r['draws']}/L{r['losses']})", flush=True)

        tag_part = f"_{args.tag}" if args.tag else ""
        out = Path(args.out) if args.out else (out_dir / f"{mode}_finalists{tag_part}_{args.games}g.json")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n[gate] Saved -> {out}", flush=True)


if __name__ == "__main__":
    main()
