"""Mirrored 6v6 Live-FOW A/B Benchmark for V8 Search Upgrades (`rl/benchmark_v8_search.py`).

Supports multi-machine sharding via `--seed` and `--games` (e.g. run 64g with `--seed 20261299`
on machine A and 64g with `--seed 20261399` on machine B, then sum W/D/L cleanly).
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
from collect_alpha_flywheel import _run_dual_side_search_batch
from env import ObsBatch, SeerVecEnv
from search_engine import SearchConfig


def elo_diff(score: float) -> float:
    s = min(0.999, max(0.001, score))
    return -400.0 * math.log10(1.0 / s - 1.0)


def build_cfg(preset: str, worlds: int, sims: int, depth: int) -> SearchConfig:
    if preset == "v7_base":
        return SearchConfig(
            mode="mcts", preset_name=f"v7_base_W{worlds}_s{sims}_d{depth}",
            num_worlds=worlds, top_a=6 if worlds <= 6 else 7, top_b=5 if worlds <= 6 else 6,
            simulations=sims, wave_size=24 if sims <= 1000 else 32, max_depth=depth,
            internal_top_a=3, internal_top_b=3,
            depth2_top_a=2, depth2_top_b=2,
            c_puct_root=0.65, c_puct=0.85,
            fpu_reduction=0.04, fpu_dynamic=False,
            depth_discount=1.0,
            pikl_lambda=0.0, depth1_equilibrium=False,
            weighted_world_sched=False, belief_weighting=False,
            early_stop=True, mean_roll=True,
            prior_weight=0.22, prior_temp=2.0, temp=0.06,
            nash_weight=0.65, risk_weight=0.15,
            time_budget_ms=60000.0,
        )
    if preset == "v8_clean":
        c = build_cfg("v7_base", worlds, sims, depth)
        c.preset_name = f"v8_clean_W{worlds}_s{sims}_d{depth}"
        c.pikl_lambda = 0.03
        c.pikl_opp_lambda = 0.025
        c.depth1_equilibrium = True
        c.weighted_world_sched = True
        c.belief_weighting = True
        return c
    cfg = SearchConfig.from_preset(preset, num_worlds=worlds, time_budget_ms=60000.0)
    cfg.simulations = sims
    cfg.max_depth = depth
    return cfg


def _detect_obs_style(ckpt_path: Path) -> str:
    raw = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = raw.get("meta") or {}
    st = str(meta.get("obs_style") or "legacy").strip().lower()
    return st if st in ("pure", "legacy") else "legacy"


def main() -> None:
    p = argparse.ArgumentParser(description="Mirrored 6v6 Live-FOW search/checkpoint A/B benchmark")
    p.add_argument("--ckpt", type=str, default=str(RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_allcore_ext_15p9m_6v6.pt"))
    p.add_argument("--ckpt-b", type=str, default="", help="Optional second checkpoint for Side B (defaults to --ckpt)")
    p.add_argument("--label-a", type=str, default="", help="Optional display label for Side A")
    p.add_argument("--label-b", type=str, default="", help="Optional display label for Side B")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--pool-mode", type=str, default="all", choices=["all", "core", "core_vs_sparring"])
    p.add_argument("--build-profile", type=str, default="", help="Optional build profile JSON for resist_only")
    p.add_argument("--preset-a", type=str, default="v8_clean")
    p.add_argument("--preset-b", type=str, default="v7_base")
    p.add_argument("--worlds-a", type=int, default=6)
    p.add_argument("--worlds-b", type=int, default=6)
    p.add_argument("--sims-a", type=int, default=600)
    p.add_argument("--sims-b", type=int, default=600)
    p.add_argument("--depth-a", type=int, default=6)
    p.add_argument("--depth-b", type=int, default=6)
    p.add_argument("--games", type=int, default=64)
    p.add_argument("--seed", type=int, default=20261299)
    p.add_argument("--workers", type=int, default=16)
    p.add_argument("--envs-per-worker", type=int, default=2)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    cfg_a = build_cfg(args.preset_a, args.worlds_a, args.sims_a, args.depth_a)
    cfg_b = build_cfg(args.preset_b, args.worlds_b, args.sims_b, args.depth_b)
    opts_a = cfg_a.to_js_options(sim_trust=1.0)
    opts_b = cfg_b.to_js_options(sim_trust=1.0)
    name_a = args.label_a or cfg_a.preset_name
    name_b = args.label_b or cfg_b.preset_name
    ckpt_a_path = Path(args.ckpt)
    ckpt_b_path = Path(args.ckpt_b) if args.ckpt_b else ckpt_a_path
    dual_model = ckpt_b_path.resolve() != ckpt_a_path.resolve()
    obs_a = _detect_obs_style(ckpt_a_path)
    obs_b = _detect_obs_style(ckpt_b_path) if dual_model else obs_a

    print(
        f"[search-bench] {name_a}({obs_a}) vs {name_b}({obs_b}) | mode={args.rule_mode} pool={args.pool_mode} dual_ckpt={dual_model} | "
        f"games={args.games} seed={args.seed} | "
        f"workers={args.workers}x{args.envs_per_worker} device={device}(bf16={use_bf16})",
        flush=True,
    )

    env_kwargs: dict[str, Any] = dict(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode="resist_only",
        obs_mode="live",
        obs_style=obs_a,
        obs_style_0=obs_a,
        obs_style_1=obs_b,
        pool_mode=args.pool_mode,
        sparring_rate=0.0,
        binary=True,
    )
    if args.build_profile:
        env_kwargs["build_profile"] = args.build_profile

    with SeerVecEnv(**env_kwargs) as env:
        model_a, _ = load_compat_model(ckpt_a_path, env.dims, device, env_info=env.info)
        model_b = load_compat_model(ckpt_b_path, env.dims, device, env_info=env.info)[0] if dual_model else model_a
        core_idx = env.core_indices or list(range(len(env.roster)))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=args.games, rule_mode=args.rule_mode, seed=args.seed, allowed_indices=core_idx
        )
        B = env.num_envs
        w = d = l = 0
        sims_a_rec: list[int] = []
        sims_b_rec: list[int] = []
        maxd_a_rec: list[int] = []
        maxd_b_rec: list[int] = []
        t0 = time.perf_counter()

        with torch.no_grad():
            for start_g in range(0, args.games, B):
                batch_n = min(B, args.games - start_g)
                batch_teams = [teams[start_g + (i % batch_n)] for i in range(B)]
                batch_seeds = [seeds[start_g + (i % batch_n)] for i in range(B)]
                obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
                active = np.zeros(B, dtype=np.bool_)
                active[:batch_n] = True

                while bool(active.any()):
                    act_ids = np.flatnonzero(active)
                    n_act = len(act_ids)
                    if dual_model:
                        a0_t, _, v0_t, p0_t = model_a.act(obs0.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                        a1_t, _, v1_t, p1_t = model_b.act(obs1.select(act_ids), device, deterministic=True, use_amp=use_bf16)
                        assert p0_t is not None and p1_t is not None
                        a0_np, p0_np, v0_np = a0_t.cpu().numpy(), p0_t.float().cpu().numpy(), v0_t.float().cpu().numpy()
                        a1_np, p1_np, v1_np = a1_t.cpu().numpy(), p1_t.float().cpu().numpy(), v1_t.float().cpu().numpy()
                    else:
                        root_obs = ObsBatch.concat([obs0.select(act_ids), obs1.select(act_ids)])
                        a_t, _, v_t, p_t = model_a.act(root_obs, device, deterministic=True, use_amp=use_bf16)
                        assert p_t is not None
                        a_np, p_np, v_np = a_t.cpu().numpy(), p_t.float().cpu().numpy(), v_t.float().cpu().numpy()
                        a0_np, p0_np, v0_np = a_np[:n_act], p_np[:n_act], v_np[:n_act]
                        a1_np, p1_np, v1_np = a_np[n_act:], p_np[n_act:], v_np[n_act:]

                    act0 = np.zeros(B, dtype=np.int64)
                    act1 = np.zeros(B, dtype=np.int64)
                    reqs_a: list[tuple[Any, ...]] = []
                    reqs_b: list[tuple[Any, ...]] = []
                    for pos, k in enumerate(act_ids):
                        act0[k] = int(a0_np[pos])
                        act1[k] = int(a1_np[pos])
                        if cfg_a.enabled and bool(obs0.need_action[k]) and int(obs0.mask[k].sum()) > 1:
                            reqs_a.append((int(k), 0, p0_np[pos], float(v0_np[pos]), opts_a))
                        if cfg_b.enabled and bool(obs1.need_action[k]) and int(obs1.mask[k].sum()) > 1:
                            reqs_b.append((int(k), 1, p1_np[pos], float(v1_np[pos]), opts_b))

                    sr_map: dict[tuple[int, int], dict[str, Any]] = {}
                    if dual_model:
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
                    elif reqs_a or reqs_b:
                        sr_map, _, _ = _run_dual_side_search_batch(
                            env, model_a, device, reqs_a + reqs_b, max_batch_size=1024, use_bf16=use_bf16
                        )

                    for k in act_ids:
                        r0 = sr_map.get((int(k), 0))
                        if r0 is not None:
                            act0[k] = int(r0["action"])
                            st = r0.get("stats") or {}
                            sims_a_rec.append(int(st.get("simulations", 0)))
                            maxd_a_rec.append(int(st.get("max_depth_reached", 0)))
                        r1 = sr_map.get((int(k), 1))
                        if r1 is not None:
                            act1[k] = int(r1["action"])
                            st = r1.get("stats") or {}
                            sims_b_rec.append(int(st.get("simulations", 0)))
                            maxd_b_rec.append(int(st.get("max_depth_reached", 0)))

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
                sim_a_m = float(np.mean(sims_a_rec)) if sims_a_rec else 0.0
                sim_b_m = float(np.mean(sims_b_rec)) if sims_b_rec else 0.0
                md_a_m = float(np.mean(maxd_a_rec)) if maxd_a_rec else 0.0
                md_b_m = float(np.mean(maxd_b_rec)) if maxd_b_rec else 0.0
                print(
                    f"[{name_a} vs {name_b}] {done_g:3d}/{args.games}g | "
                    f"{sc*100:5.2f}% (W{w:2d}/D{d:2d}/L{l:2d}, Elo={elo_diff(sc):+5.1f}) | "
                    f"sim={sim_a_m:.0f}/{sim_b_m:.0f} "
                    f"maxD={md_a_m:.2f}/{md_b_m:.2f} | "
                    f"{time.perf_counter()-t0:.0f}s",
                    flush=True,
                )

    tot = max(1, w + d + l)
    score = (w + 0.5 * d) / tot
    res = {
        "a": name_a,
        "b": name_b,
        "ckpt_a": str(ckpt_a_path),
        "ckpt_b": str(ckpt_b_path),
        "rule_mode": args.rule_mode,
        "seed": args.seed,
        "games": tot,
        "w": w,
        "d": d,
        "l": l,
        "score": round(score, 4),
        "elo": round(elo_diff(score), 1),
        "sim_per_dec_a": round(float(np.mean(sims_a_rec)) if sims_a_rec else 0.0, 1),
        "sim_per_dec_b": round(float(np.mean(sims_b_rec)) if sims_b_rec else 0.0, 1),
        "max_depth_a": round(float(np.mean(maxd_a_rec)) if maxd_a_rec else 0.0, 2),
        "max_depth_b": round(float(np.mean(maxd_b_rec)) if maxd_b_rec else 0.0, 2),
        "elapsed_s": round(time.perf_counter() - t0, 1),
    }
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n=== FINAL RESULT ===\n{json.dumps(res, ensure_ascii=False)}", flush=True)


if __name__ == "__main__":
    main()
