"""CPU Latency & Mirrored 6v6 Live-FOW Win-Rate Benchmark for Online Tree Search.

Measures:
  1. Isolated single-turn CPU latency (1 worker, 1 env, zero cross-game batching) across
     search configurations (`pure`, `1ply`, `2ply_fast`, `2ply_std`, `2ply_wide`).
  2. Mirrored 6v6 Fog-of-War matches (`Model + Search` vs `Pure Model`) using identical
     team pairings `(T1, T2)` / `(T2, T1)`, identical RNG seeds, random hidden Peak builds,
     and strict live Fog-of-War (no peeking at hidden opponent bench or builds).
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import math
from pathlib import Path
import sys
import time
from typing import Any

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from benchmark_4way import load_compat_model, make_mirrored_teams
from env import ObsBatch, SeerVecEnv
from search_engine import SearchConfig, evaluate_obs_with_model, run_single_search


PRESET_CONFIGS: dict[str, SearchConfig] = {
    "1ply_w2": SearchConfig.from_preset("1ply"),
    "1ply_w4": SearchConfig.from_preset("1ply_w4"),
    "2ply_fast": SearchConfig.from_preset("2ply_fast"),
    "2ply_std": SearchConfig.from_preset("2ply"),
    "2ply_wide": SearchConfig.from_preset("2ply_wide"),
    "mcts_fast": SearchConfig.from_preset("mcts_fast"),
    "mcts": SearchConfig.from_preset("mcts"),
    "mcts_deep": SearchConfig.from_preset("mcts_deep"),
}


def elo_diff(score: float) -> float:
    s = min(0.999, max(0.001, score))
    return -400.0 * math.log10(1.0 / s - 1.0)


@torch.no_grad()
def _detect_obs_style(ckpt_path: Path) -> str:
    raw = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = raw.get("meta") or {}
    st = str(meta.get("obs_style") or "legacy").strip().lower()
    return st if st in ("pure", "legacy") else "legacy"


def benchmark_single_turn_cpu_latency(
    ckpt_path: Path,
    rule_mode: str,
    configs: list[str],
    num_turns: int = 24,
) -> dict[str, dict[str, float]]:
    """Measure 100% honest isolated single-turn CPU latency (1 worker, 1 env)."""
    device = torch.device("cpu")
    obs_style = _detect_obs_style(ckpt_path)
    results: dict[str, dict[str, float]] = {}

    with SeerVecEnv(
        num_workers=1,
        envs_per_worker=1,
        team_size=6,
        rule_mode=rule_mode,
        build_mode="random",
        obs_mode="live",
        obs_style=obs_style,
        pool_mode="all",
    ) as env:
        model, _ = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        core_idx = env.core_indices or list(range(len(env.roster)))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=4, rule_mode=rule_mode, seed=20261212, allowed_indices=core_idx
        )

        # Warm up PyTorch CPU kernels & Node JIT
        obs0, obs1 = env.reset(teams=[teams[0]], seeds=[seeds[0]])
        _, _, v0, p0 = model.act(obs0, device, deterministic=True)
        warm_cfg = PRESET_CONFIGS["2ply_fast"]
        run_single_search(
            start_fn=lambda: env.search_start(
                0, 0, 0, options=warm_cfg.to_js_options(),
                root_probs_self=p0[0].cpu().tolist(), root_val=float(v0[0].item()),
            ),
            step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
            eval_fn=lambda obs_l: evaluate_obs_with_model(model, obs_l, device),
        )

        # Pure neural baseline timing
        pure_times: list[float] = []
        cfg_stats: dict[str, dict[str, list[float]]] = {
            name: {"total": [], "nn": [], "sim": [], "states": [], "steps": [], "changed": []}
            for name in configs
        }

        collected = 0
        game_i = 0
        obs0, obs1 = env.reset(teams=[teams[0]], seeds=[seeds[0]])
        while collected < num_turns:
            t_p0 = time.perf_counter()
            a0, _, v0, p0 = model.act(obs0, device, deterministic=True)
            pure_ms = (time.perf_counter() - t_p0) * 1000.0
            a1, _, _, _ = model.act(obs1, device, deterministic=True)

            if bool(obs0.need_action[0]) and int(obs0.mask[0].sum()) > 1:
                pure_times.append(pure_ms)
                p0_list = p0[0].cpu().tolist()
                v0_val = float(v0[0].item())
                for name in configs:
                    cfg = PRESET_CONFIGS[name]
                    res = run_single_search(
                        start_fn=lambda c=cfg: env.search_start(
                            0, 0, 0,
                            options=c.to_js_options(),
                            root_probs_self=p0_list,
                            root_val=v0_val,
                        ),
                        step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
                        eval_fn=lambda obs_l: evaluate_obs_with_model(model, obs_l, device),
                    )
                    if res.get("applied"):
                        st = res["stats"]
                        cfg_stats[name]["total"].append(float(st["total_ms"]))
                        cfg_stats[name]["nn"].append(float(st["nn_ms"]))
                        cfg_stats[name]["sim"].append(float(st["ipc_plus_sim_ms"]))
                        cfg_stats[name]["states"].append(float(st.get("nn_states", 0)))
                        cfg_stats[name]["steps"].append(float(st.get("sim_steps", 0)))
                        cfg_stats[name]["changed"].append(1.0 if res.get("changed_top1") else 0.0)
                collected += 1

            obs0, obs1, _, _, dones, _ = env.step(
                actions0=[int(a0.item())], actions1=[int(a1.item())], shaping=0.0, auto_reset=False
            )
            if dones[0]:
                game_i = (game_i + 1) % len(teams)
                obs0, obs1 = env.reset(teams=[teams[game_i]], seeds=[seeds[game_i] + collected])

        results["pure_nn"] = {
            "mean_ms": float(np.mean(pure_times)),
            "p50_ms": float(np.percentile(pure_times, 50)),
            "p90_ms": float(np.percentile(pure_times, 90)),
            "max_ms": float(np.max(pure_times)),
        }
        for name in configs:
            d = cfg_stats[name]
            tot = d["total"] or [0.0]
            results[name] = {
                "mean_ms": float(np.mean(tot)),
                "p50_ms": float(np.percentile(tot, 50)),
                "p90_ms": float(np.percentile(tot, 90)),
                "max_ms": float(np.max(tot)),
                "nn_ms": float(np.mean(d["nn"] or [0.0])),
                "sim_ipc_ms": float(np.mean(d["sim"] or [0.0])),
                "avg_nn_states": float(np.mean(d["states"] or [0.0])),
                "avg_sim_steps": float(np.mean(d["steps"] or [0.0])),
                "change_rate": float(np.mean(d["changed"] or [0.0])),
            }
    return results


@torch.no_grad()
def _search_actions_batch(
    env: SeerVecEnv,
    model: torch.nn.Module,
    device: torch.device,
    obs: ObsBatch,
    side: int,
    active_indices: list[int],
    search_cfg: SearchConfig,
    root_probs: np.ndarray,
    root_vals: np.ndarray,
) -> tuple[dict[int, int], int, int]:
    """Run lockstep-batched search sessions across multiple envs for fast offline benchmarking.

    Every single env executes the EXACT same search tree & decisions as single-env search;
    only the PyTorch leaf evaluations across distinct parallel games are batched together.
    """
    js_opts = search_cfg.to_js_options()
    actions_out: dict[int, int] = {}
    changed_count = 0
    applied_count = 0

    # Group envs by worker so each worker's stdio pipe is only touched by one thread at a time
    pending: dict[int, dict[str, Any]] = {}  # global_idx -> {w_idx, e_idx, sid, obs}

    def _start_worker(w_idx: int) -> list[tuple[int, dict[str, Any]]]:
        s = w_idx * env.envs_per_worker
        e = s + env.envs_per_worker
        out = []
        for g_idx in active_indices:
            if s <= g_idx < e:
                e_idx = g_idx - s
                if not bool(obs.need_action[g_idx]) or int(obs.mask[g_idx].sum()) <= 1:
                    continue
                resp = env.search_start(
                    w_idx, e_idx, side,
                    options=js_opts,
                    root_probs_self=root_probs[g_idx].tolist(),
                    root_val=float(root_vals[g_idx]),
                )
                out.append((g_idx, resp))
        return out

    start_res = list(env.pool.map(_start_worker, range(env.num_workers)))
    for chunk in start_res:
        for g_idx, resp in chunk:
            if resp.get("done"):
                r = resp.get("result") or {}
                if r.get("applied"):
                    actions_out[g_idx] = int(r["action"])
                    applied_count += 1
                    if r.get("changed_top1"):
                        changed_count += 1
            else:
                pending[g_idx] = {
                    "w_idx": g_idx // env.envs_per_worker,
                    "sid": int(resp["session_id"]),
                    "obs": resp.get("obs") or [],
                }

    while pending:
        # Pack all pending wave obs across active games into ONE batched PyTorch forward pass
        ordered_keys = list(pending.keys())
        slices: dict[int, tuple[int, int]] = {}
        first_o = pending[ordered_keys[0]]["obs"]
        if isinstance(first_o, ObsBatch):
            batch_parts: list[ObsBatch] = []
            cur = 0
            for g_idx in ordered_keys:
                ob = pending[g_idx]["obs"]
                cnt = int(ob.need_action.shape[0])
                batch_parts.append(ob)
                slices[g_idx] = (cur, cur + cnt)
                cur += cnt
            probs_all, vals_all = evaluate_obs_with_model(model, ObsBatch.concat(batch_parts), device)
        else:
            flat_obs: list[dict[str, Any]] = []
            for g_idx in ordered_keys:
                o = pending[g_idx]["obs"]
                st = len(flat_obs)
                flat_obs.extend(o)
                slices[g_idx] = (st, len(flat_obs))
            probs_all, vals_all = evaluate_obs_with_model(model, flat_obs, device)

        # Group step RPCs by worker
        by_worker: dict[int, list[tuple[int, int, list[list[float]], list[float]]]] = {}
        for g_idx in ordered_keys:
            st, en = slices[g_idx]
            w_idx = pending[g_idx]["w_idx"]
            by_worker.setdefault(w_idx, []).append(
                (g_idx, pending[g_idx]["sid"], probs_all[st:en], vals_all[st:en])
            )

        def _step_worker(w_idx: int) -> list[tuple[int, dict[str, Any]]]:
            items = by_worker.get(w_idx, [])
            out = []
            for g_idx, sid, pr, va in items:
                out.append((g_idx, env.search_step(w_idx, sid, pr, va)))
            return out

        step_res = list(env.pool.map(_step_worker, range(env.num_workers)))
        next_pending: dict[int, dict[str, Any]] = {}
        for chunk in step_res:
            for g_idx, resp in chunk:
                if resp.get("done"):
                    r = resp.get("result") or {}
                    if r.get("applied"):
                        actions_out[g_idx] = int(r["action"])
                        applied_count += 1
                        if r.get("changed_top1"):
                            changed_count += 1
                else:
                    next_pending[g_idx] = {
                        "w_idx": g_idx // env.envs_per_worker,
                        "sid": int(resp["session_id"]),
                        "obs": resp.get("obs") or [],
                    }
        pending = next_pending

    return actions_out, applied_count, changed_count


@torch.no_grad()
def benchmark_mirrored_winrate(
    ckpt_path: Path,
    search_cfg: SearchConfig,
    *,
    games: int = 40,
    rule_mode: str = "sports",
    num_workers: int = 4,
    envs_per_worker: int = 4,
    opponent: str = "pure",
    opp_search_cfg: SearchConfig | None = None,
    seed: int = 20261212,
) -> dict[str, Any]:
    """Play mirrored 6v6 live-FOW matches: Side 0 (`Model + Search`) vs Side 1 (`Pure Model` or bot)."""
    device = torch.device("cpu")
    obs_style = _detect_obs_style(ckpt_path)
    wins = losses = draws = 0
    total_applied = 0
    total_changed = 0
    t0 = time.perf_counter()

    with SeerVecEnv(
        num_workers=num_workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        build_mode="random",
        obs_mode="live",
        obs_style=obs_style,
        pool_mode="all",
    ) as env:
        model, _ = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        core_idx = env.core_indices or list(range(len(env.roster)))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=games, rule_mode=rule_mode, seed=seed, allowed_indices=core_idx
        )

        idx = 0
        while idx < games:
            active = min(env.num_envs, games - idx)
            batch_teams = list(teams[idx : idx + active])
            batch_seeds = list(seeds[idx : idx + active])
            while len(batch_teams) < env.num_envs:
                batch_teams.append(batch_teams[0])
                batch_seeds.append(batch_seeds[0])

            obs0, obs1 = env.reset(teams=batch_teams, seeds=batch_seeds)
            done_mask = np.zeros(active, dtype=bool)

            for _step_i in range(160):
                if done_mask.all():
                    break
                a0_t, _, v0_t, p0_t = model.act(obs0, device, deterministic=True)
                act0 = a0_t.cpu().numpy()

                alive_indices = [k for k in range(active) if not done_mask[k]]
                if search_cfg.mode != "off":
                    sr_map, n_app, n_chg = _search_actions_batch(
                        env, model, device, obs0, 0, alive_indices, search_cfg,
                        p0_t.cpu().numpy(), v0_t.cpu().numpy(),
                    )
                    total_applied += n_app
                    total_changed += n_chg
                    for g_idx, chosen in sr_map.items():
                        act0[g_idx] = chosen

                if opponent == "pure":
                    a1_t, _, v1_t, p1_t = model.act(obs1, device, deterministic=True)
                    act1 = a1_t.cpu().numpy()
                    if opp_search_cfg is not None and opp_search_cfg.enabled:
                        sr1_map, _, _ = _search_actions_batch(
                            env, model, device, obs1, 1, alive_indices, opp_search_cfg,
                            p1_t.cpu().numpy(), v1_t.cpu().numpy(),
                        )
                        for g_idx, chosen in sr1_map.items():
                            act1[g_idx] = chosen
                    bot1 = None
                else:
                    act1 = None
                    bot1 = opponent

                obs0, obs1, _, _, dones, outcomes = env.step(
                    actions0=act0, actions1=act1, bot1=bot1, shaping=0.0, auto_reset=False
                )
                for k in range(active):
                    if not done_mask[k] and dones[k]:
                        done_mask[k] = True
                        out = outcomes[k]
                        if out == "A":
                            wins += 1
                        elif out == "B":
                            losses += 1
                        else:
                            draws += 1
            for k in range(active):
                if not done_mask[k]:
                    draws += 1
            idx += active
            print(
                f"    progress {idx:3d}/{games} | W={wins} D={draws} L={losses} | "
                f"score={(wins + 0.5*draws)/max(1, idx)*100:5.1f}% | elapsed={time.perf_counter()-t0:.1f}s",
                flush=True,
            )

    elapsed = time.perf_counter() - t0
    total = max(1, wins + losses + draws)
    score = (wins + 0.5 * draws) / total
    return {
        "games": total,
        "wins": wins,
        "draws": draws,
        "losses": losses,
        "score": score,
        "elo_delta": elo_diff(score),
        "applied_turns": total_applied,
        "changed_turns": total_changed,
        "change_rate": total_changed / max(1, total_applied),
        "elapsed_s": elapsed,
    }


def main() -> None:
    p = argparse.ArgumentParser(description="Benchmark CPU latency & 6v6 win-rate gain of online tree search")
    p.add_argument("--ckpt", default=str(RL_DIR / "checkpoints_v9_zero" / "sports" / "v9_zero_allcore_ext_15p9m_6v6.pt"))
    p.add_argument("--rule-mode", default="sports", choices=["sports", "wild"])
    p.add_argument("--latency-turns", type=int, default=20)
    p.add_argument("--games", type=int, default=40, help="Even number of mirrored 6v6 games")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--preset", default="mcts", choices=list(PRESET_CONFIGS.keys()))
    p.add_argument("--latency-presets", default="1ply_w2,mcts_fast,mcts,mcts_deep", help="Comma-separated presets for latency benchmark")
    p.add_argument("--vs-preset", default="", help="Optional opponent search preset (empty = Pure V6 Model)")
    p.add_argument("--skip-latency", action="store_true")
    p.add_argument("--skip-winrate", action="store_true")
    p.add_argument("--also-1ply", action="store_true", help="Also run mirrored winrate for 1ply_w2 for ablation")
    args = p.parse_args()

    ckpt = Path(args.ckpt)
    print(f"=== Online Search CPU Benchmark | ckpt={ckpt.parent.name}/{ckpt.name} | rule={args.rule_mode} | CPU threads={torch.get_num_threads()} ===", flush=True)

    if not args.skip_latency:
        lat_names = [s.strip() for s in args.latency_presets.split(",") if s.strip() in PRESET_CONFIGS]
        print(f"\n[1] Isolated Single-Turn CPU Latency ({args.latency_turns} live 6v6 turns, 1 worker / 1 env):", flush=True)
        lat = benchmark_single_turn_cpu_latency(
            ckpt, args.rule_mode, lat_names, num_turns=args.latency_turns
        )
        p_row = lat["pure_nn"]
        print(
            f"  {'pure_nn':12s} | mean={p_row['mean_ms']:6.1f}ms | p50={p_row['p50_ms']:6.1f}ms | "
            f"p90={p_row['p90_ms']:6.1f}ms | max={p_row['max_ms']:6.1f}ms",
            flush=True,
        )
        for name in lat_names:
            r = lat[name]
            print(
                f"  {name:12s} | mean={r['mean_ms']:6.1f}ms (NN {r['nn_ms']:5.1f}ms + Sim/IPC {r['sim_ipc_ms']:5.1f}ms) | "
                f"p50={r['p50_ms']:6.1f}ms | p90={r['p90_ms']:6.1f}ms | max={r['max_ms']:6.1f}ms | "
                f"states={r['avg_nn_states']:5.1f} | steps={r['avg_sim_steps']:5.1f} | chg={r['change_rate']*100:4.1f}%",
                flush=True,
            )

    if not args.skip_winrate:
        run_list = [("1ply_w2", PRESET_CONFIGS["1ply_w2"])] if args.also_1ply else []
        run_list.append((args.preset, PRESET_CONFIGS[args.preset]))
        opp_cfg = PRESET_CONFIGS.get(args.vs_preset) if args.vs_preset else None
        opp_label = args.vs_preset if opp_cfg else "Pure V6"
        print(f"\n[2] Mirrored 6v6 Live-FOW Win-Rate ({args.games} mirrored games vs {opp_label}, random hidden builds, strict FOW):", flush=True)
        for name, cfg in run_list:
            res = benchmark_mirrored_winrate(
                ckpt,
                cfg,
                games=args.games,
                rule_mode=args.rule_mode,
                num_workers=args.workers,
                envs_per_worker=args.envs_per_worker,
                opponent="pure",
                opp_search_cfg=opp_cfg,
            )
            print(
                f"  {name:12s} vs {opp_label:8s} | score={res['score']*100:5.1f}% "
                f"(W {res['wins']:2d} / D {res['draws']:2d} / L {res['losses']:2d}) | "
                f"Elo {res['elo_delta']:+5.1f} | changed={res['change_rate']*100:4.1f}% "
                f"({res['changed_turns']}/{res['applied_turns']}) | wall={res['elapsed_s']:.1f}s",
                flush=True,
            )


if __name__ == "__main__":
    main()
