"""Symmetric 4-way 6v6 Round-Robin Benchmark:
  1. teacher     (upgraded Seer-Peak 2-ply Nash game-theoretic teacher bot)
  2. rl_260      (latest 260-update 30-pet 6v6 Entity Transformer RL checkpoint)
  3. heuristic   (baseline 1-ply greedy-assumed heuristic bot)
  4. peak_script (open-source `开源狂野出招——rfioly&Randy` script bot)

Evaluates every pair (A vs B) using mirrored team assignments & seeds (half A=X/B=Y, half A=Y/B=X)
to eliminate first-mover and team-draw variance. Runs both:
  - Arena 1: Full 30-pet competitive sports pool (限2<=2, 限3<=3)
  - Arena 2: 6-pet 100%-script-covered overlap pool (混元天尊/艾夏拉/圣甲盖亚/武心婵/天启帝君/蓓丽安特)
"""
from __future__ import annotations

import argparse
import itertools
import json
import time
from pathlib import Path

import numpy as np
import torch

from env import SeerVecEnv
from model import SeerEntityTransformer, load_checkpoint, load_state_dict_compat
from train import _sample_legal_team

OVERLAP_6_IDS = {3788, 3673, 3056, 4500, 3550, 4643}
DEFAULT_MODELS = ["teacher", "rl_260", "heuristic", "peak_script"]


def load_compat_model(
    ckpt_path: Path,
    env_dims: dict,
    device: torch.device,
    env_info: dict | None = None,
) -> tuple[SeerEntityTransformer, dict]:
    src_model, meta = load_checkpoint(ckpt_path, device)
    cfg = dict(src_model.config)
    env_hdim = int(env_dims.get("history", cfg.get("history_dim", 20)))
    env_m_vocab = int((env_info or {}).get("monster_vocab_size", cfg.get("monster_vocab_size", 64)))
    env_mv_vocab = int((env_info or {}).get("move_vocab_size", cfg.get("move_vocab_size", 256)))
    if (
        cfg.get("fighter_dim") != env_dims["fighter"]
        or cfg.get("global_dim") != env_dims["global"]
        or cfg.get("action_dim") != env_dims["action"]
        or (cfg.get("use_history", False) and cfg.get("history_dim") != env_hdim)
        or cfg.get("monster_vocab_size") != env_m_vocab
        or cfg.get("move_vocab_size") != env_mv_vocab
    ):
        cfg["global_dim"] = env_dims["global"]
        cfg["fighter_dim"] = env_dims["fighter"]
        cfg["action_dim"] = env_dims["action"]
        if cfg.get("use_history", False):
            cfg["history_dim"] = env_hdim
        cfg["monster_vocab_size"] = env_m_vocab
        cfg["move_vocab_size"] = env_mv_vocab
        compat = SeerEntityTransformer(**cfg).to(device)
        load_state_dict_compat(compat, src_model.state_dict(), src_meta=meta, dst_meta=env_info)
        compat.eval()
        return compat, meta
    src_model.eval()
    return src_model, meta


def make_mirrored_teams(
    roster: list[dict],
    num_games: int,
    rule_mode: str = "sports",
    seed: int = 20261207,
    subset_indices: list[int] | None = None,
    allowed_indices: list[int] | None = None,
) -> tuple[list[list[list[int]]], list[int]]:
    """Generate `num_games` mirrored pairs: game 2k is (T1, T2), game 2k+1 is (T2, T1) with same seed."""
    assert num_games % 2 == 0, "num_games must be even for mirrored pairing"
    rng = np.random.default_rng(seed)
    teams: list[list[list[int]]] = []
    seeds: list[int] = []
    for k in range(num_games // 2):
        if subset_indices is not None:
            t1 = [int(x) for x in rng.permutation(subset_indices)]
            t2 = [int(x) for x in rng.permutation(subset_indices)]
        else:
            t1 = _sample_legal_team(rng, roster, 6, rule_mode, allowed_indices=allowed_indices)
            t2 = _sample_legal_team(rng, roster, 6, rule_mode, allowed_indices=allowed_indices)
        s = int(50000 + k * 7)
        teams.append([t1, t2])
        seeds.append(s)
        teams.append([t2, t1])
        seeds.append(s)
    return teams, seeds


def make_sparring_teams(
    roster: list[dict],
    num_games: int,
    core_indices: list[int],
    sparring_indices: list[int],
    rule_mode: str = "sports",
    sparring_max: int = 2,
    seed: int = 20261209,
) -> tuple[list[list[list[int]]], list[int]]:
    """Generate asymmetric Core (Side A) vs Core+Sparring (Side B, 100% injecting 1..K sparring pets) teams."""
    rng = np.random.default_rng(seed)
    teams: list[list[list[int]]] = []
    seeds: list[int] = []
    for k in range(num_games):
        t_core = _sample_legal_team(rng, roster, 6, rule_mode, allowed_indices=core_indices)
        t_spar = _sample_legal_team(
            rng,
            roster,
            6,
            rule_mode,
            allowed_indices=core_indices,
            sparring_indices=sparring_indices,
            sparring_rate=1.0,
            sparring_max=sparring_max,
        )
        teams.append([t_core, t_spar])
        seeds.append(int(70000 + k * 7))
    return teams, seeds


@torch.no_grad()
def play_matchup(
    env: SeerVecEnv,
    name_a: str,
    name_b: str,
    teams: list[list[list[int]]],
    seeds: list[int],
    nn_models: dict[str, SeerEntityTransformer],
    device: torch.device,
) -> dict[str, float]:
    """Play all `len(teams)` games of `name_a` (side 0) vs `name_b` (side 1)."""
    n_games = len(teams)
    max_steps = 160
    wins = losses = draws = 0
    total_turns = 0
    t0 = time.perf_counter()

    idx = 0
    while idx < n_games:
        active = min(env.num_envs, n_games - idx)
        batch_teams = list(teams[idx : idx + active])
        batch_seeds = list(seeds[idx : idx + active])
        while len(batch_teams) < env.num_envs:
            batch_teams.append(batch_teams[0])
            batch_seeds.append(batch_seeds[0])

        obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
        done_mask = np.zeros(active, dtype=bool)

        for step_i in range(max_steps):
            if done_mask.all():
                break
            act0 = None
            bot0 = None
            act1 = None
            bot1 = None

            if name_a in nn_models:
                a0_t, _, _, _ = nn_models[name_a].act(obs0, device, deterministic=True)
                act0 = a0_t.cpu().numpy()
            else:
                bot0 = name_a

            if name_b in nn_models:
                a1_t, _, _, _ = nn_models[name_b].act(obs1, device, deterministic=True)
                act1 = a1_t.cpu().numpy()
            else:
                bot1 = name_b

            obs0, obs1, _, _, dones, outcomes = env.step(
                actions0=act0,
                actions1=act1,
                bot0=bot0,
                bot1=bot1,
                shaping=0.0,
                auto_reset=False,
            )
            for k in range(active):
                if not done_mask[k] and dones[k]:
                    done_mask[k] = True
                    total_turns += step_i + 1
                    if outcomes[k] == "A":
                        wins += 1
                    elif outcomes[k] == "B":
                        losses += 1
                    else:
                        draws += 1

        for k in range(active):
            if not done_mask[k]:
                draws += 1
                total_turns += max_steps
        idx += active

    dt = time.perf_counter() - t0
    total = max(1, wins + losses + draws)
    return {
        "wins": wins,
        "draws": draws,
        "losses": losses,
        "games": total,
        "win_rate": wins / total,
        "draw_rate": draws / total,
        "loss_rate": losses / total,
        "score": (wins + 0.5 * draws) / total,
        "avg_steps": total_turns / total,
        "elapsed_s": dt,
    }


def run_arena(
    label: str,
    env: SeerVecEnv,
    teams: list[list[list[int]]],
    seeds: list[int],
    models_list: list[str],
    nn_models: dict[str, SeerEntityTransformer],
    device: torch.device,
) -> dict:
    print(f"\n==================== {label} ({len(teams)} mirrored 6v6 games/pair) ====================", flush=True)
    matrix: dict[str, dict[str, dict]] = {m: {} for m in models_list}

    for a, b in itertools.combinations(models_list, 2):
        res = play_matchup(env, a, b, teams, seeds, nn_models, device)
        matrix[a][b] = res
        matrix[b][a] = {
            "wins": res["losses"],
            "draws": res["draws"],
            "losses": res["wins"],
            "games": res["games"],
            "win_rate": res["loss_rate"],
            "draw_rate": res["draw_rate"],
            "loss_rate": res["win_rate"],
            "score": 1.0 - res["score"],
            "avg_steps": res["avg_steps"],
            "elapsed_s": res["elapsed_s"],
        }
        print(
            f"  {a:11s} vs {b:11s} | score={res['score']*100:5.1f}% "
            f"(W{res['wins']:2d} / D{res['draws']:2d} / L{res['losses']:2d}) "
            f"| avg_steps={res['avg_steps']:4.1f} | {res['elapsed_s']:5.1f}s",
            flush=True,
        )

    # Print summary table & ranking
    print("\n  [Head-to-Head Score Matrix (row vs col, win=1 draw=0.5)]")
    header = f"  {'Model':12s} | " + " | ".join(f"{m:11s}" for m in models_list) + " |  AvgScore"
    print(header)
    print("  " + "-" * (len(header) - 2))
    ranking = []
    for a in models_list:
        cells = []
        scores = []
        for b in models_list:
            if a == b:
                cells.append(f"{'---':^11s}")
            else:
                sc = matrix[a][b]["score"]
                scores.append(sc)
                cells.append(f"{sc*100:10.1f}%")
        avg_sc = float(np.mean(scores))
        ranking.append((avg_sc, a))
        print(f"  {a:12s} | " + " | ".join(cells) + f" |  {avg_sc*100:6.2f}%")

    ranking.sort(reverse=True)
    print("\n  [Overall Ranking]")
    for rank_i, (sc, name) in enumerate(ranking, 1):
        print(f"    #{rank_i} {name:12s}: {sc*100:5.2f}%")

    return {"label": label, "games_per_pair": len(teams), "matrix": matrix, "ranking": [(n, s) for s, n in ranking]}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--ckpt", type=str, default="checkpoints_30p_6v6_sports/latest_6v6.pt")
    p.add_argument("--bc-ckpt", type=str, default="", help="Optional distilled BC checkpoint to include as bc_6v6")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles")
    p.add_argument("--sparring-max", type=int, default=2)
    p.add_argument("--games-full", type=int, default=64, help="Even number of mirrored games per pair (Core pool)")
    p.add_argument("--games-sparring", type=int, default=0, help="Asymmetric Core-vs-Sparring games per opponent bot")
    p.add_argument("--games-overlap", type=int, default=48, help="Even number of mirrored games per pair (6-pet overlap pool)")
    p.add_argument("--workers", type=int, default=16)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--out", type=str, default="checkpoints_30p_6v6_sports/benchmark_4way.json")
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    ckpt_path = Path(args.ckpt)
    profile_arg = args.build_profile if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists()) else None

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
        rl_model, meta = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        nn_models: dict[str, SeerEntityTransformer] = {"rl_260": rl_model}
        models_list = list(DEFAULT_MODELS)
        print(
            f"[bench] Loaded rl_260={ckpt_path} on {device} "
            f"(update={meta.get('update')}, steps={meta.get('total_steps')}, "
            f"pool={args.pool_mode} core={len(env.core_indices)} spar={len(env.sparring_indices)}, env_dims={env.dims})",
            flush=True,
        )
        if args.bc_ckpt and Path(args.bc_ckpt).exists():
            bc_model, bc_meta = load_compat_model(Path(args.bc_ckpt), env.dims, device, env_info=env.info)
            nn_models["bc_6v6"] = bc_model
            models_list = ["teacher", "bc_6v6", "rl_260", "heuristic", "peak_script"]
            print(
                f"[bench] Loaded bc_6v6={args.bc_ckpt} "
                f"(bc_pretrain={bc_meta.get('bc_pretrain', {}).get('val_metrics')})",
                flush=True,
            )

        core_allowed = env.core_indices if args.pool_mode != "all" else None
        pool_label = f"{len(env.core_indices)}-Pet Core" if core_allowed is not None else f"{len(env.roster)}-Pet Full"
        teams_full, seeds_full = make_mirrored_teams(
            env.roster, args.games_full, rule_mode=args.rule_mode, seed=20261207, allowed_indices=core_allowed
        )
        mode_title = "Wild" if args.rule_mode == "wild" else "Sports"
        res_full = run_arena(
            f"Arena 1: {pool_label} {mode_title} 6v6 Pool", env, teams_full, seeds_full, models_list, nn_models, device
        )
        arenas = [res_full]

        if args.games_sparring > 0 and len(env.sparring_indices) > 0:
            teams_sp, seeds_sp = make_sparring_teams(
                env.roster,
                args.games_sparring,
                env.core_indices,
                env.sparring_indices,
                rule_mode=args.rule_mode,
                sparring_max=args.sparring_max,
                seed=20261209,
            )
            print(
                f"\n==================== Arena Sparring: {len(env.core_indices)}-Pet Core (Side A) vs "
                f"{len(env.sparring_indices)}-Pet Sparring-Injected (Side B, {args.games_sparring}g) ====================",
                flush=True,
            )
            sp_results: dict[str, dict[str, dict]] = {}
            cand_names = [n for n in ["rl_260", "bc_6v6", "teacher"] if n in models_list]
            opp_bots = ["teacher", "teacher_d1", "heuristic", "peak_script"]
            for cname in cand_names:
                sp_results[cname] = {}
                for obot in opp_bots:
                    r = play_matchup(env, cname, obot, teams_sp, seeds_sp, nn_models, device)
                    sp_results[cname][obot] = r
                    print(
                        f"  {cname:11s} (Core) vs {obot:11s} (Spar) | score={r['score']*100:5.1f}% "
                        f"(W{r['wins']:2d} / D{r['draws']:2d} / L{r['losses']:2d}) "
                        f"| avg_steps={r['avg_steps']:4.1f} | {r['elapsed_s']:5.1f}s",
                        flush=True,
                    )
            arenas.append(
                {
                    "label": f"Arena Sparring: {len(env.core_indices)} Core vs {len(env.sparring_indices)} Sparring",
                    "games_per_pair": len(teams_sp),
                    "sparring_max": args.sparring_max,
                    "results": sp_results,
                }
            )

        if args.games_overlap > 0:
            overlap_idx = [i for i, r in enumerate(env.roster) if int(r["id"]) in OVERLAP_6_IDS]
            assert len(overlap_idx) == 6, f"Expected 6 overlap monsters, found {len(overlap_idx)}"
            teams_ov, seeds_ov = make_mirrored_teams(
                env.roster, args.games_overlap, rule_mode=args.rule_mode, seed=20261208, subset_indices=overlap_idx
            )
            res_ov = run_arena(
                "Arena 2: 6-Pet 100%-Open-Source-Covered 6v6 Pool",
                env,
                teams_ov,
                seeds_ov,
                models_list,
                nn_models,
                device,
            )
            arenas.append(res_ov)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps({"ckpt": str(ckpt_path), "update": meta.get("update"), "arenas": arenas}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"\n[bench] Saved JSON report -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
