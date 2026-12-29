"""Two-Group Mirrored 6v6 Live-FOW Arena: V9-Zero vs V8 Champion (Pure NN + MCTS).

Each side automatically receives its own native `obs_style` (`pure` for V9-Zero,
`legacy` for V8) both at the root and inside its own MCTS search tree, while
playing exact mirrored pairs (swapped sides, identical teams/builds/seeds).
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

from benchmark_4way import load_compat_model, make_mirrored_teams
from benchmark_v8_search import build_cfg
from collect_alpha_flywheel import _run_dual_side_search_batch
from env import SeerVecEnv


def elo_diff(score: float) -> float:
    s = min(0.999, max(0.001, score))
    return -400.0 * math.log10(1.0 / s - 1.0)


def detect_obs_style(ckpt_path: Path) -> str:
    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = ck.get("meta") or {}
    st = str(meta.get("obs_style") or "legacy").strip().lower()
    return "pure" if st == "pure" else "legacy"


def run_pure_nn_group(
    ckpt_a: Path,
    ckpt_b: Path,
    *,
    obs_style_a: str,
    obs_style_b: str,
    label_a: str,
    label_b: str,
    games: int,
    rule_mode: str,
    pool_mode: str,
    pool_file: str | None = None,
    build_mode: str = "resist_only",
    seed: int,
    workers: int,
    envs_per_worker: int,
    device: torch.device,
    use_bf16: bool,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    env_kwargs: dict[str, Any] = dict(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        build_mode=build_mode,
        obs_mode="live",
        obs_style=obs_style_a,
        obs_style_0=obs_style_a,
        obs_style_1=obs_style_b,
        pool_mode=pool_mode,
        pool_file=(str(Path(pool_file).resolve()) if pool_file else None),
        sparring_rate=0.0,
        binary=True,
    )
    w = d = l = 0
    turns_total = 0
    with SeerVecEnv(**env_kwargs) as env:
        model_a, _ = load_compat_model(ckpt_a, env.dims, device, env_info=env.info)
        model_b, _ = load_compat_model(ckpt_b, env.dims, device, env_info=env.info)
        allowed_idx = list(range(len(env.roster))) if pool_mode == "all" else (env.core_indices or list(range(len(env.roster))))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=games, rule_mode=rule_mode, seed=seed, allowed_indices=allowed_idx
        )
        B = env.num_envs
        with torch.no_grad():
            for start_g in range(0, games, B):
                batch_n = min(B, games - start_g)
                batch_teams = [teams[start_g + (i % batch_n)] for i in range(B)]
                batch_seeds = [seeds[start_g + (i % batch_n)] for i in range(B)]
                obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
                active = np.zeros(B, dtype=np.bool_)
                active[:batch_n] = True
                while bool(active.any()):
                    act_ids = np.flatnonzero(active)
                    a0_t = model_a.act_only(obs0.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                    a1_t = model_b.act_only(obs1.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                    a0_np = a0_t.cpu().numpy()
                    a1_np = a1_t.cpu().numpy()
                    act0 = np.zeros(B, dtype=np.int64)
                    act1 = np.zeros(B, dtype=np.int64)
                    act0[act_ids] = a0_np
                    act1[act_ids] = a1_np
                    obs0, obs1, _, _, dones, outcomes = env.step(
                        actions0=act0, actions1=act1, shaping=0.0, auto_reset=False
                    )
                    turns_total += len(act_ids)
                    for k in act_ids:
                        if dones[k]:
                            active[k] = False
                            oc = outcomes[k]
                            if oc == "A":
                                w += 1
                            elif oc == "B":
                                l += 1
                            else:
                                d += 1
    tot = max(1, w + d + l)
    sc = (w + 0.5 * d) / tot
    dt = time.perf_counter() - t0
    print(
        f"[Group 1: Pure NN] {label_a}({obs_style_a}) vs {label_b}({obs_style_b}) | "
        f"{tot}g | score={sc*100:5.2f}% (W{w}/D{d}/L{l}, Elo={elo_diff(sc):+5.1f}) | "
        f"avg_steps={turns_total/tot:.1f} | {dt:.1f}s",
        flush=True,
    )
    return {
        "group": "pure_nn",
        "games": tot,
        "w": w,
        "d": d,
        "l": l,
        "score": round(sc, 4),
        "win_rate": round(w / tot, 4),
        "draw_rate": round(d / tot, 4),
        "loss_rate": round(l / tot, 4),
        "elo_diff": round(elo_diff(sc), 1),
        "avg_steps": round(turns_total / tot, 1),
        "elapsed_s": round(dt, 1),
    }


def run_mcts_group(
    ckpt_a: Path,
    ckpt_b: Path,
    *,
    obs_style_a: str,
    obs_style_b: str,
    label_a: str,
    label_b: str,
    games: int,
    rule_mode: str,
    pool_mode: str,
    pool_file: str | None = None,
    build_mode: str = "resist_only",
    preset_a: str,
    preset_b: str,
    prior_temp_a: float | None,
    prior_temp_b: float | None,
    no_dirichlet: bool,
    worlds: int,
    sims: int,
    depth: int,
    seed: int,
    workers: int,
    envs_per_worker: int,
    device: torch.device,
    use_bf16: bool,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    cfg_a = build_cfg(preset_a, worlds, sims, depth)
    cfg_b = build_cfg(preset_b, worlds, sims, depth)
    if prior_temp_a is not None and prior_temp_a > 0:
        cfg_a.prior_temp = float(prior_temp_a)
    if prior_temp_b is not None and prior_temp_b > 0:
        cfg_b.prior_temp = float(prior_temp_b)
    if no_dirichlet:
        cfg_a.dirichlet_eps = 0.0
        cfg_b.dirichlet_eps = 0.0
    opts_a = cfg_a.to_js_options(sim_trust=1.0)
    opts_b = cfg_b.to_js_options(sim_trust=1.0)
    env_kwargs: dict[str, Any] = dict(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        build_mode=build_mode,
        obs_mode="live",
        obs_style=obs_style_a,
        obs_style_0=obs_style_a,
        obs_style_1=obs_style_b,
        pool_mode=pool_mode,
        pool_file=(str(Path(pool_file).resolve()) if pool_file else None),
        sparring_rate=0.0,
        binary=True,
    )
    w = d = l = 0
    sims_a_rec: list[int] = []
    sims_b_rec: list[int] = []
    with SeerVecEnv(**env_kwargs) as env:
        model_a, _ = load_compat_model(ckpt_a, env.dims, device, env_info=env.info)
        model_b, _ = load_compat_model(ckpt_b, env.dims, device, env_info=env.info)
        allowed_idx = list(range(len(env.roster))) if pool_mode == "all" else (env.core_indices or list(range(len(env.roster))))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=games, rule_mode=rule_mode, seed=seed, allowed_indices=allowed_idx
        )
        B = env.num_envs
        with torch.no_grad():
            for start_g in range(0, games, B):
                batch_n = min(B, games - start_g)
                batch_teams = [teams[start_g + (i % batch_n)] for i in range(B)]
                batch_seeds = [seeds[start_g + (i % batch_n)] for i in range(B)]
                obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
                active = np.zeros(B, dtype=np.bool_)
                active[:batch_n] = True
                while bool(active.any()):
                    act_ids = np.flatnonzero(active)
                    a0_t, _, v0_t, p0_t = model_a.act(obs0.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                    a1_t, _, v1_t, p1_t = model_b.act(obs1.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                    assert p0_t is not None and p1_t is not None
                    a0_np, p0_np, v0_np = a0_t.cpu().numpy(), p0_t.float().cpu().numpy(), v0_t.float().cpu().numpy()
                    a1_np, p1_np, v1_np = a1_t.cpu().numpy(), p1_t.float().cpu().numpy(), v1_t.float().cpu().numpy()

                    act0 = np.zeros(B, dtype=np.int64)
                    act1 = np.zeros(B, dtype=np.int64)
                    reqs_a: list[tuple[Any, ...]] = []
                    reqs_b: list[tuple[Any, ...]] = []
                    for pos, k in enumerate(act_ids):
                        act0[k] = int(a0_np[pos])
                        act1[k] = int(a1_np[pos])
                        if bool(obs0.need_action[k]) and int(obs0.mask[k].sum()) > 1:
                            reqs_a.append((int(k), 0, p0_np[pos], float(v0_np[pos]), opts_a))
                        if bool(obs1.need_action[k]) and int(obs1.mask[k].sum()) > 1:
                            reqs_b.append((int(k), 1, p1_np[pos], float(v1_np[pos]), opts_b))

                    sr_map: dict[tuple[int, int], dict[str, Any]] = {}
                    if reqs_a:
                        ma, _, _ = _run_dual_side_search_batch(
                            env, model_a, device, reqs_a, max_batch_size=1024, use_bf16=use_bf16
                        )
                        sr_map.update(ma)
                    if reqs_b:
                        mb, _, _ = _run_dual_side_search_batch(
                            env, model_b, device, reqs_b, max_batch_size=1024, use_bf16=use_bf16
                        )
                        sr_map.update(mb)

                    for k in act_ids:
                        r0 = sr_map.get((int(k), 0))
                        if r0 is not None:
                            act0[k] = int(r0["action"])
                            sims_a_rec.append(int((r0.get("stats") or {}).get("simulations", 0)))
                        r1 = sr_map.get((int(k), 1))
                        if r1 is not None:
                            act1[k] = int(r1["action"])
                            sims_b_rec.append(int((r1.get("stats") or {}).get("simulations", 0)))

                    obs0, obs1, _, _, dones, outcomes = env.step(
                        actions0=act0, actions1=act1, shaping=0.0, auto_reset=False
                    )
                    for k in act_ids:
                        if dones[k]:
                            active[k] = False
                            oc = outcomes[k]
                            if oc == "A":
                                w += 1
                            elif oc == "B":
                                l += 1
                            else:
                                d += 1

                done_g = w + d + l
                sc = (w + 0.5 * d) / max(1, done_g)
                print(
                    f"[Group 2: MCTS] {done_g:3d}/{games}g | "
                    f"{sc*100:5.2f}% (W{w}/D{d}/L{l}, Elo={elo_diff(sc):+5.1f}) | "
                    f"sim={np.mean(sims_a_rec) if sims_a_rec else 0:.0f}/{np.mean(sims_b_rec) if sims_b_rec else 0:.0f} | "
                    f"{time.perf_counter()-t0:.0f}s",
                    flush=True,
                )

    tot = max(1, w + d + l)
    sc = (w + 0.5 * d) / tot
    dt = time.perf_counter() - t0
    print(
        f"[Group 2: MCTS FINAL] {label_a}({obs_style_a}+{preset_a}) vs {label_b}({obs_style_b}+{preset_b}) | "
        f"{tot}g | score={sc*100:5.2f}% (W{w}/D{d}/L{l}, Elo={elo_diff(sc):+5.1f}) | {dt:.1f}s",
        flush=True,
    )
    return {
        "group": "mcts",
        "preset_a": preset_a,
        "preset_b": preset_b,
        "worlds": worlds,
        "sims": sims,
        "depth": depth,
        "games": tot,
        "w": w,
        "d": d,
        "l": l,
        "score": round(sc, 4),
        "win_rate": round(w / tot, 4),
        "draw_rate": round(d / tot, 4),
        "loss_rate": round(l / tot, 4),
        "elo_diff": round(elo_diff(sc), 1),
        "avg_sims_a": round(float(np.mean(sims_a_rec)), 1) if sims_a_rec else 0.0,
        "avg_sims_b": round(float(np.mean(sims_b_rec)), 1) if sims_b_rec else 0.0,
        "elapsed_s": round(dt, 1),
    }


DEFAULT_V9_BENCH = RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_allcore_ext_15p9m_6v6.pt"
DEFAULT_V9_BENCH_LABEL = "V9-AllCore-15p9m"


def main() -> None:
    p = argparse.ArgumentParser(description="Two-group mirrored 6v6 arena: Pure NN + MCTS (mixed obs_style safe)")
    p.add_argument("--ckpt-a", type=str, required=True, help="Challenger checkpoint (e.g. V9-Zero)")
    p.add_argument(
        "--ckpt-b",
        type=str,
        default=str(DEFAULT_V9_BENCH),
        help=f"Defender benchmark checkpoint (default: {DEFAULT_V9_BENCH.name})",
    )
    p.add_argument("--label-a", type=str, default="V9-Zero")
    p.add_argument("--label-b", type=str, default="", help="Defender label (auto-inferred from --ckpt-b when empty)")
    p.add_argument("--obs-style-a", type=str, default="", choices=["", "pure", "legacy"])
    p.add_argument("--obs-style-b", type=str, default="", choices=["", "pure", "legacy"])
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--pool-mode", type=str, default="core", choices=["core", "all"])
    p.add_argument("--pool-file", type=str, default="", help="Optional pool JSON (e.g. simulator/sports-all-core-pool.json)")
    p.add_argument("--build-mode", type=str, default="fixed", choices=["fixed", "resist_only", "random"])
    p.add_argument("--nn-games", type=int, default=200)
    p.add_argument("--mcts-games", type=int, default=64)
    p.add_argument("--preset-a", type=str, default="v8_clean")
    p.add_argument("--preset-b", type=str, default="v8_clean")
    p.add_argument("--prior-temp-a", type=float, default=0.0, help="Override prior_temp for Side A (0=keep preset default)")
    p.add_argument("--prior-temp-b", type=float, default=0.0, help="Override prior_temp for Side B (0=keep preset default)")
    p.add_argument("--no-dirichlet", action="store_true", help="Disable root Dirichlet noise during evaluation")
    p.add_argument("--worlds", type=int, default=6)
    p.add_argument("--sims", type=int, default=600)
    p.add_argument("--depth", type=int, default=6)
    p.add_argument("--nn-workers", type=int, default=16)
    p.add_argument("--nn-envs-per-worker", type=int, default=8)
    p.add_argument("--mcts-workers", type=int, default=16)
    p.add_argument("--mcts-envs-per-worker", type=int, default=2)
    p.add_argument("--seed", type=int, default=20261226)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    ckpt_a = Path(args.ckpt_a)
    ckpt_b = Path(args.ckpt_b)
    if not args.label_b:
        args.label_b = DEFAULT_V9_BENCH_LABEL if ckpt_b.resolve() == DEFAULT_V9_BENCH.resolve() else ckpt_b.stem
    obs_a = args.obs_style_a or detect_obs_style(ckpt_a)
    obs_b = args.obs_style_b or detect_obs_style(ckpt_b)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    print(
        f"=== Two-Group Arena: {args.label_a}({obs_a}) vs {args.label_b}({obs_b}) | "
        f"mode={args.rule_mode} pool={args.pool_mode} build={args.build_mode} device={device} ===",
        flush=True,
    )

    res: dict[str, Any] = {
        "label_a": args.label_a,
        "label_b": args.label_b,
        "ckpt_a": str(ckpt_a),
        "ckpt_b": str(ckpt_b),
        "obs_style_a": obs_a,
        "obs_style_b": obs_b,
        "rule_mode": args.rule_mode,
        "pool_mode": args.pool_mode,
        "build_mode": args.build_mode,
        "seed": args.seed,
    }
    if args.nn_games > 0:
        res["pure_nn"] = run_pure_nn_group(
            ckpt_a, ckpt_b,
            obs_style_a=obs_a, obs_style_b=obs_b,
            label_a=args.label_a, label_b=args.label_b,
            games=args.nn_games, rule_mode=args.rule_mode,
            pool_mode=args.pool_mode, pool_file=(args.pool_file or None), build_mode=args.build_mode,
            seed=args.seed, workers=args.nn_workers, envs_per_worker=args.nn_envs_per_worker,
            device=device, use_bf16=use_bf16,
        )
    if args.mcts_games > 0:
        res["mcts"] = run_mcts_group(
            ckpt_a, ckpt_b,
            obs_style_a=obs_a, obs_style_b=obs_b,
            label_a=args.label_a, label_b=args.label_b,
            games=args.mcts_games, rule_mode=args.rule_mode,
            pool_mode=args.pool_mode, pool_file=(args.pool_file or None), build_mode=args.build_mode,
            preset_a=args.preset_a, preset_b=args.preset_b,
            prior_temp_a=(args.prior_temp_a if args.prior_temp_a > 0 else None),
            prior_temp_b=(args.prior_temp_b if args.prior_temp_b > 0 else None),
            no_dirichlet=bool(args.no_dirichlet),
            worlds=args.worlds, sims=args.sims, depth=args.depth,
            seed=args.seed + 1000, workers=args.mcts_workers, envs_per_worker=args.mcts_envs_per_worker,
            device=device, use_bf16=use_bf16,
        )

    if args.out:
        out_p = Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Saved report -> {out_p}", flush=True)


if __name__ == "__main__":
    main()
