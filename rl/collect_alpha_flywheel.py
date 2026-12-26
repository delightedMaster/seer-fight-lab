"""Parallel Non-Omniscient Alpha Flywheel Collector (`rl/collect_alpha_flywheel.py`).

Generates AlphaZero-style Policy+Value distillation datasets using STRICT LIVE
Fog-of-War neural-guided search (`online_mcts.mjs` / `online_search.mjs`) —
zero omniscient peeking at hidden opponent bench, movesets, or builds.

Opponent mix (configurable):
  - Default 70% Search vs Search Self-Play (Core vs Core):
      BOTH sides run non-omniscient search and BOTH sides record labeled samples
      (2x samples per turn) in a single unified lockstep GPU batch loop.
  - Default 20% Search (Core) vs Pure NN (Core + optional Sparring injection):
      Side 0 runs search (labeled), Side 1 runs pure NN (fast + sparring coverage).
  - Default 10% Search (Core) vs Static Bots (50% heuristic / 50% peak_script,
      with optional Sparring injection): prevents blind spots vs aggressive scripts.

Output `.npz` format is 100% compatible with `rl/train_bc.py` (`--init-ckpt`).
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from collect_dagger_data import _append_step, _extract_root_q_array, _load_compat_student, _save_npz_atomic
from env import ObsBatch, SeerVecEnv
from model import can_torch_compile
from search_engine import SearchConfig, evaluate_obs_with_model


def _build_striped_flywheel_mix(
    num_workers: int,
    envs_per_worker: int,
    selfplay_frac: float,
    pure_frac: float,
) -> dict[str, Any]:
    """Stripe self-play, pure-NN, and static-bot envs evenly across workers to eliminate barrier skew."""
    B = num_workers * envs_per_worker
    n_sp = max(1, min(B, int(round(B * selfplay_frac))))
    n_pure = min(B - n_sp, int(round(B * pure_frac)))
    n_bot = B - n_sp - n_pure
    n_heur = (n_bot + 1) // 2

    # Interleave across (e_idx, w_idx) so every worker differs by at most 1 self-play session
    interleaved = [w * envs_per_worker + e for e in range(envs_per_worker) for w in range(num_workers)]
    sp_mask = np.zeros(B, dtype=np.bool_)
    pure_mask = np.zeros(B, dtype=np.bool_)
    bot1_template: list[str] = ["heuristic"] * B

    for pos, g_idx in enumerate(interleaved):
        if pos < n_sp:
            sp_mask[g_idx] = True
        elif pos < n_sp + n_pure:
            pure_mask[g_idx] = True
        else:
            bot_pos = pos - (n_sp + n_pure)
            bot1_template[g_idx] = "heuristic" if bot_pos < n_heur else "peak_script"

    nn1_mask = sp_mask | pure_mask
    nn1_indices = np.flatnonzero(nn1_mask)
    nn1_pos_map = np.full(B, -1, dtype=np.int32)
    nn1_pos_map[nn1_indices] = np.arange(len(nn1_indices), dtype=np.int32)

    return {
        "n_sp": n_sp,
        "n_pure": n_pure,
        "n_bot": n_bot,
        "sp_mask": sp_mask,
        "pure_mask": pure_mask,
        "nn1_mask": nn1_mask,
        "nn1_indices": nn1_indices,
        "nn1_pos_map": nn1_pos_map,
        "bot1_template": bot1_template,
    }


def _run_dual_side_search_batch(
    env: SeerVecEnv,
    model: torch.nn.Module,
    device: torch.device,
    requests: list[tuple[Any, ...]],
    js_opts: dict[str, Any] | None = None,
    *,
    max_batch_size: int = 1024,
    use_bf16: bool = False,
) -> tuple[dict[tuple[int, int], dict[str, Any]], int, float]:
    """Run lockstep-batched search sessions across multiple (env_idx, side) targets.

    Each item in `requests` is either `(g_idx, side, root_probs_np, root_val_float)` (uses `js_opts`)
    or a 5-tuple `(g_idx, side, root_probs_np, root_val_float, per_req_js_opts)` allowing heterogeneous
    presets (e.g. Side 0 `mcts` + Side 1 `mcts_fast`) in a single unified lockstep GPU batch!
    Returns `(results_map, total_nn_states, total_nn_ms)`.
    """
    results: dict[tuple[int, int], dict[str, Any]] = {}
    if not requests:
        return results, 0, 0.0

    default_opts = js_opts or {}
    # Group initial starts by worker so each worker's stdio pipe is touched by one thread at a time
    by_worker_start: dict[int, list[tuple[int, int, int, list[float], float, dict[str, Any]]]] = {}
    for req in requests:
        if len(req) == 5:
            g_idx, side, r_probs, r_val, req_opts = req
        else:
            g_idx, side, r_probs, r_val = req
            req_opts = default_opts
        w_idx = int(g_idx) // env.envs_per_worker
        e_idx = int(g_idx) - w_idx * env.envs_per_worker
        rp_list = r_probs.tolist() if isinstance(r_probs, np.ndarray) else list(r_probs)
        by_worker_start.setdefault(w_idx, []).append(
            (int(g_idx), e_idx, int(side), rp_list, float(r_val), req_opts)
        )

    use_raw_bin = bool(env.binary)

    def _start_worker(w_idx: int) -> list[tuple[tuple[int, int], dict[str, Any], bytearray | None]]:
        items = by_worker_start.get(w_idx)
        if not items:
            return []
        out = []
        for g_idx, e_idx, side, rp, rv, req_opts in items:
            if use_raw_bin:
                hdr, bin_buf = env.search_start_raw(
                    w_idx, e_idx, side,
                    options=req_opts,
                    root_probs_self=rp,
                    root_val=rv,
                )
                out.append(((g_idx, side), hdr, bin_buf))
            else:
                resp = env.search_start(
                    w_idx, e_idx, side,
                    options=req_opts,
                    root_probs_self=rp,
                    root_val=rv,
                )
                out.append(((g_idx, side), resp, None))
        return out

    pending: dict[tuple[int, int], dict[str, Any]] = {}
    for chunk in env.pool.map(_start_worker, range(env.num_workers)):
        for key, resp, bin_buf in chunk:
            if resp.get("done"):
                r = resp.get("result") or {}
                if r.get("applied"):
                    results[key] = r
            else:
                g_idx, _side = key
                pending[key] = {
                    "w_idx": g_idx // env.envs_per_worker,
                    "sid": int(resp["session_id"]),
                    "obs": resp.get("obs") or [],
                    "obs_bin": bool(resp.get("obs_bin") and bin_buf is not None),
                    "obs_n": int(resp.get("obs_n", 0)),
                    "bin_buf": bin_buf,
                }

    total_nn_states = 0
    total_nn_ms = 0.0
    wave_buf: ObsBatch | None = None
    wave_cap = 0

    while pending:
        ordered_keys = list(pending.keys())
        slices: dict[tuple[int, int], tuple[int, int]] = {}
        first_entry = pending[ordered_keys[0]]
        t_nn = time.perf_counter()
        if first_entry["obs_bin"]:
            # Zero-copy direct unpack from raw worker binary frames into ONE reusable wave ObsBatch!
            n_states = 0
            for key in ordered_keys:
                cnt = pending[key]["obs_n"]
                slices[key] = (n_states, n_states + cnt)
                n_states += cnt
            if wave_buf is None or n_states > wave_cap:
                wave_cap = max(n_states, wave_cap * 2 if wave_cap > 0 else n_states)
                wave_buf = ObsBatch.empty(wave_cap, env.dims)
            for key in ordered_keys:
                st, en = slices[key]
                cnt = en - st
                if cnt > 0:
                    env.unpack_obs_raw_into(pending[key]["bin_buf"], cnt, wave_buf, st)
            packed = wave_buf if n_states == wave_cap else wave_buf.slice(0, n_states)
            probs_all, vals_all = evaluate_obs_with_model(
                model, packed, device, max_batch_size=max_batch_size, use_bf16=use_bf16
            )
        elif isinstance(first_entry["obs"], ObsBatch):
            batch_parts: list[ObsBatch] = []
            cur = 0
            for key in ordered_keys:
                ob = pending[key]["obs"]
                cnt = int(ob.need_action.shape[0])
                batch_parts.append(ob)
                slices[key] = (cur, cur + cnt)
                cur += cnt
            packed = ObsBatch.concat(batch_parts)
            n_states = cur
            probs_all, vals_all = evaluate_obs_with_model(
                model, packed, device, max_batch_size=max_batch_size, use_bf16=use_bf16
            )
        else:
            flat_obs: list[dict[str, Any]] = []
            for key in ordered_keys:
                o = pending[key]["obs"]
                st = len(flat_obs)
                flat_obs.extend(o)
                slices[key] = (st, len(flat_obs))
            n_states = len(flat_obs)
            probs_all, vals_all = evaluate_obs_with_model(
                model, flat_obs, device, max_batch_size=max_batch_size, use_bf16=use_bf16
            )
        total_nn_ms += (time.perf_counter() - t_nn) * 1000.0
        total_nn_states += n_states

        by_worker_step: dict[int, list[tuple[tuple[int, int], int, list[list[float]], list[float]]]] = {}
        for key in ordered_keys:
            st, en = slices[key]
            w_idx = pending[key]["w_idx"]
            by_worker_step.setdefault(w_idx, []).append(
                (key, pending[key]["sid"], probs_all[st:en], vals_all[st:en])
            )

        def _step_worker(w_idx: int) -> list[tuple[tuple[int, int], dict[str, Any], bytearray | None]]:
            items = by_worker_step.get(w_idx)
            if not items:
                return []
            out = []
            for key, sid, pr, va in items:
                if use_raw_bin:
                    hdr, bin_buf = env.search_step_raw(w_idx, sid, pr, va)
                    out.append((key, hdr, bin_buf))
                else:
                    out.append((key, env.search_step(w_idx, sid, pr, va), None))
            return out

        next_pending: dict[tuple[int, int], dict[str, Any]] = {}
        for chunk in env.pool.map(_step_worker, range(env.num_workers)):
            for key, resp, bin_buf in chunk:
                if resp.get("done"):
                    r = resp.get("result") or {}
                    if r.get("applied"):
                        results[key] = r
                else:
                    g_idx, _side = key
                    next_pending[key] = {
                        "w_idx": g_idx // env.envs_per_worker,
                        "sid": int(resp["session_id"]),
                        "obs": resp.get("obs") or [],
                        "obs_bin": bool(resp.get("obs_bin") and bin_buf is not None),
                        "obs_n": int(resp.get("obs_n", 0)),
                        "bin_buf": bin_buf,
                    }
        pending = next_pending

    return results, total_nn_states, total_nn_ms


def _sample_action_from_probs(
    probs: np.ndarray,
    mask: np.ndarray,
    rng: np.random.Generator,
    temp: float = 1.0,
) -> int:
    p = np.where(mask, np.maximum(probs, 0.0), 0.0).astype(np.float64)
    if temp != 1.0 and temp > 1e-4:
        p = np.power(p, 1.0 / temp)
    s = float(p.sum())
    if s <= 1e-12:
        legal = np.flatnonzero(mask)
        return int(legal[0]) if len(legal) > 0 else 0
    p /= s
    return int(rng.choice(len(p), p=p))


def main() -> None:
    p = argparse.ArgumentParser(description="Collect strict-live non-omniscient MCTS Alpha Flywheel data")
    p.add_argument("--ckpt", type=str, required=True, help="Source neural checkpoint (e.g. V6.5 champion)")
    p.add_argument(
        "--search-preset",
        type=str,
        default="mcts_fast",
        help="Search preset from SearchConfig.from_preset (mcts_fast/mcts/1ply_wide/2ply/etc.)",
    )
    p.add_argument("--num-worlds", type=int, default=None, help="Optional override for determinized FOW worlds")
    p.add_argument("--simulations", type=int, default=None, help="Optional override for MCTS simulations")
    p.add_argument("--max-depth", type=int, default=None, help="Optional override for MCTS max depth")
    p.add_argument("--prior-temp", type=float, default=None, help="Optional MCTS prior softening temperature (e.g. 2.0)")
    p.add_argument("--prior-weight", type=float, default=None, help="Optional MCTS prior weight override")
    p.add_argument("--c-puct-root", type=float, default=None, help="Optional MCTS root c_puct override")
    p.add_argument("--label-temp", type=float, default=0.0, help="Decoupled training label temperature (>0, e.g. 0.05)")
    p.add_argument("--label-prior-weight", type=float, default=0.0, help="Prior log-prob anchor weight inside label_probs (e.g. 0.12 prevents near-tie FOW noise flips)")
    # V8 KataGo Playout Cap Randomization (PCR): full search on pcr_full_prob of symmetric SP turns (policy_weight=1.0),
    # fast search on remaining SP turns (policy_weight=0.0, value_weight=1.0) for 3-4x more diverse symmetric value games.
    p.add_argument("--pcr-full-prob", type=float, default=1.0, help="KataGo PCR full-search probability on SP turns (1.0=off; V8=0.25)")
    p.add_argument("--pcr-fast-sims", type=int, default=48, help="Fast-turn MCTS simulations under PCR")
    p.add_argument("--pcr-fast-worlds", type=int, default=2, help="Fast-turn FOW worlds under PCR")
    p.add_argument("--pcr-fast-depth", type=int, default=4, help="Fast-turn MCTS max depth under PCR")
    p.add_argument(
        "--pcr-sync-batch",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Synchronize PCR full/fast roll across the entire lockstep batch (eliminates straggler bubbles, ~2.5-3x faster)",
    )
    p.add_argument("--target-samples", type=int, default=50000, help="Target MCTS-labeled decision samples")
    p.add_argument("--save-every", type=int, default=10000, help="Periodic atomic save interval")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--team-size", type=int, default=6)
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--obs-style", type=str, default="legacy", choices=["legacy", "pure"])
    p.add_argument("--build-mode", type=str, default="resist_only", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="")
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None)
    p.add_argument("--sparring-rate", type=float, default=0.50, help="Side-B sparring injection on non-SP envs")
    p.add_argument("--sparring-max", type=int, default=2)
    p.add_argument("--real-teams-file", type=str, default="", help="Optional JSON real-ladder opponent team pool")
    p.add_argument("--real-teams-rate", type=float, default=0.0, help="Probability of sampling opponent team from real-ladder pool")
    p.add_argument("--selfplay-frac", type=float, default=0.70, help="Fraction of envs running Search vs Search (2x samples)")
    p.add_argument("--pure-frac", type=float, default=0.20, help="Fraction of envs running Search vs Pure NN")
    p.add_argument("--explore-turns", type=int, default=6, help="Opening decision turns sampled from search_probs")
    p.add_argument("--explore-temp", type=float, default=1.0, help="Sampling temperature during opening explore turns")
    p.add_argument("--sample-prob", type=float, default=0.10, help="Post-opening stochastic sampling prob from search_probs")
    p.add_argument("--nn-batch-size", type=int, default=1024, help="GPU chunk batch size for MCTS leaf eval")
    p.add_argument("--no-compile", action="store_true", help="Disable CUDA torch.compile (Triton/Inductor) fusion")
    p.add_argument("--seed", type=int, default=20261212)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, required=True, help="Output .npz path compatible with train_bc.py")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    search_cfg = SearchConfig.from_preset(
        args.search_preset,
        num_worlds=args.num_worlds,
        time_budget_ms=60000.0,  # Never starve offline multi-env workers due to wall-clock sharing
    )
    if args.simulations is not None and args.simulations > 0:
        search_cfg.simulations = int(args.simulations)
    if args.max_depth is not None and args.max_depth > 0:
        search_cfg.max_depth = int(args.max_depth)
    if args.prior_temp is not None and args.prior_temp > 0:
        search_cfg.prior_temp = float(args.prior_temp)
    if args.prior_weight is not None and args.prior_weight >= 0:
        search_cfg.prior_weight = float(args.prior_weight)
    if args.c_puct_root is not None and args.c_puct_root > 0:
        search_cfg.c_puct_root = float(args.c_puct_root)
    if args.label_temp is not None and args.label_temp > 0:
        search_cfg.label_temp = float(args.label_temp)
    if args.label_prior_weight is not None and args.label_prior_weight > 0:
        search_cfg.label_prior_weight = float(args.label_prior_weight)
    search_cfg.strict_live_fow = True
    js_opts = search_cfg.to_js_options(sim_trust=1.0)
    pcr_full_prob = float(np.clip(args.pcr_full_prob, 0.01, 1.0))
    use_pcr = pcr_full_prob < 0.9999
    fast_js_opts: dict[str, Any] | None = None
    if use_pcr:
        fast_js_opts = dict(js_opts)
        fast_js_opts["simulations"] = max(16, int(args.pcr_fast_sims))
        fast_js_opts["numWorlds"] = max(1, min(int(js_opts["numWorlds"]), int(args.pcr_fast_worlds)))
        fast_js_opts["maxDepth"] = max(2, min(int(js_opts["maxDepth"]), int(args.pcr_fast_depth)))
        fast_js_opts["waveSize"] = min(int(js_opts["waveSize"]), max(8, fast_js_opts["simulations"] // 2))

    rng = np.random.default_rng(args.seed)
    profile_arg = (
        args.build_profile
        if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists())
        else None
    )
    out_path = Path(args.out)

    real_teams_arg = args.real_teams_file if (args.real_teams_file and Path(args.real_teams_file).exists() and args.real_teams_rate > 0.0) else None
    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=args.team_size,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode="live",
        obs_style=args.obs_style,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
        sparring_max=args.sparring_max,
        real_teams_file=real_teams_arg,
        real_teams_rate=args.real_teams_rate if real_teams_arg else 0.0,
        binary=True,
    ) as env:
        model = _load_compat_student(Path(args.ckpt), env.dims, device, env_info=env.info)
        B = env.num_envs

        mix = _build_striped_flywheel_mix(args.workers, args.envs_per_worker, args.selfplay_frac, args.pure_frac)
        n_sp = int(mix["n_sp"])
        n_pure = int(mix["n_pure"])
        n_bot = int(mix["n_bot"])
        sp_mask: np.ndarray = mix["sp_mask"]
        pure_mask: np.ndarray = mix["pure_mask"]
        nn1_indices: np.ndarray = mix["nn1_indices"]
        nn1_pos_map: np.ndarray = mix["nn1_pos_map"]
        bot1_template: list[str] = mix["bot1_template"]

        use_dual_sparring = (
            args.pool_mode == "core_vs_sparring"
            and args.sparring_rate > 0.0
            and len(env.sparring_indices) > 0
        )
        if use_dual_sparring:
            env_rates = [0.0 if sp_mask[i] else float(args.sparring_rate) for i in range(B)]
            env.set_pool_config(
                env_sparring_rates=env_rates,
                pool_mode=args.pool_mode,
                sparring_max=args.sparring_max,
            )
        else:
            env_rates = [0.0] * B

        print(
            f"[flywheel] PID={os.getpid()} | ckpt={args.ckpt} on {device} (bf16={use_bf16}) | "
            f"preset={search_cfg.resolved_preset} (mode={search_cfg.mode}, W={search_cfg.num_worlds}, "
            f"sims={search_cfg.simulations}, depth={search_cfg.max_depth}, strict_live_fow=True"
            + (
                f", PCR={pcr_full_prob:.2f}({'sync' if args.pcr_sync_batch else 'indep'}) "
                f"fast={fast_js_opts['simulations']}s/W{fast_js_opts['numWorlds']}/d{fast_js_opts['maxDepth']}"
                if use_pcr and fast_js_opts is not None
                else ""
            )
            + ")\n"
            f"[flywheel] envs={B} ({args.workers}w x {args.envs_per_worker}e, striped=True) | "
            f"mix: {n_sp} MCTS-vs-MCTS (2x), {n_pure} MCTS-vs-PureNN, {n_bot} MCTS-vs-Bots | "
            f"pool={args.pool_mode} (core={len(env.core_indices)}, spar={len(env.sparring_indices)}, "
            f"spar_rate={args.sparring_rate:.2f}, real_teams={real_teams_arg or 'off'}@{args.real_teams_rate:.2f}) | target={args.target_samples:,} -> {out_path}",
            flush=True,
        )

        obs0, obs1 = env.reset()
        step_bufs = [env.alloc_step_buffers(), env.alloc_step_buffers()]
        step_buf_slot = 0
        ep_buf0: list[list[dict]] = [[] for _ in range(B)]
        ep_buf1: list[list[dict]] = [[] for _ in range(B)]
        ep_turn = np.zeros(B, dtype=np.int32)

        collected: list[dict] = []
        finished_games = 0
        wins_a = draws = losses_a = 0
        wins_sp = wins_pure = wins_bot = 0
        games_sp = games_pure = games_bot = 0
        total_searched = 0
        total_changed = 0
        pcr_full_samples = 0
        pcr_fast_samples = 0
        total_nn_states_acc = 0
        total_nn_ms_acc = 0.0
        next_save_at = args.save_every
        t0 = time.perf_counter()
        last_log_t = t0

        def build_meta(num_samples: int) -> dict[str, Any]:
            return {
                "mode": "alpha_flywheel",
                "source_ckpt": str(args.ckpt),
                "search_preset": search_cfg.resolved_preset,
                "search_mode": search_cfg.mode,
                "search_worlds": search_cfg.num_worlds,
                "search_simulations": search_cfg.simulations,
                "search_max_depth": search_cfg.max_depth,
                "prior_temp": float(search_cfg.prior_temp),
                "prior_weight": float(search_cfg.prior_weight),
                "c_puct_root": float(search_cfg.c_puct_root),
                "label_temp": float(search_cfg.label_temp),
                "label_prior_weight": float(search_cfg.label_prior_weight),
                "pcr_full_prob": pcr_full_prob,
                "pcr_sync_batch": bool(args.pcr_sync_batch),
                "pcr_fast_sims": int(fast_js_opts["simulations"]) if fast_js_opts else None,
                "pcr_fast_worlds": int(fast_js_opts["numWorlds"]) if fast_js_opts else None,
                "pcr_fast_depth": int(fast_js_opts["maxDepth"]) if fast_js_opts else None,
                "pcr_full_samples": pcr_full_samples,
                "pcr_fast_samples": pcr_fast_samples,
                "strict_live_fow": True,
                "team_size": args.team_size,
                "rule_mode": args.rule_mode,
                "build_mode": args.build_mode,
                "build_profile": profile_arg,
                "obs_mode": "live",
                "pool_mode": args.pool_mode,
                "sparring_rate": float(args.sparring_rate),
                "sparring_max": int(args.sparring_max),
                "core_ids": [int(env.roster[i]["id"]) for i in env.core_indices],
                "sparring_ids": [int(env.roster[i]["id"]) for i in env.sparring_indices],
                "dims": env.dims,
                "monster_vocab_size": env.monster_vocab_size,
                "move_vocab_size": env.move_vocab_size,
                "roster": env.roster,
                "monster_vocab": env.info.get("monster_vocab"),
                "move_vocab": env.info.get("move_vocab"),
                "num_samples": num_samples,
                "finished_games": finished_games,
                "search_changed_top1": round(total_changed / max(1, total_searched), 4),
                "elapsed_s": round(time.perf_counter() - t0, 2),
            }

        nn_batch_sz = args.nn_batch_size if device.type == "cuda" else 64
        if (not args.no_compile) and can_torch_compile(device):
            root_bs = B + len(nn1_indices)
            if model.enable_compile(mode="default", static_batch_sizes={nn_batch_sz, root_bs}):
                print(f"[flywheel] torch.compile enabled (static B={sorted({nn_batch_sz, root_bs})})", flush=True)

        while len(collected) < args.target_samples:
            # 1. Single fused root policy/value forward pass for Side 0 (all envs) + Side 1 (striped SP + pure-NN envs)
            with torch.no_grad():
                n_nn1 = len(nn1_indices)
                if n_nn1 > 0:
                    root_obs = ObsBatch.concat([obs0, obs1.select(nn1_indices)])
                    a_all_t, _, v_all_t, p_all_t = model.act(root_obs, device, deterministic=True, use_amp=use_bf16)
                    assert p_all_t is not None
                    packed_pv = torch.cat([p_all_t.float(), v_all_t.float().unsqueeze(-1)], dim=-1).cpu().numpy()
                    a_all_np = a_all_t.cpu().numpy()
                    act0 = a_all_np[:B].copy()
                    p0_np = packed_pv[:B, :-1]
                    v0_np = packed_pv[:B, -1]
                    act1_nn = a_all_np[B:].copy()
                    p1_np = packed_pv[B:, :-1]
                    v1_np = packed_pv[B:, -1]
                else:
                    a0_t, _, v0_t, p0_t = model.act(obs0, device, deterministic=True, use_amp=use_bf16)
                    assert p0_t is not None
                    packed_pv = torch.cat([p0_t.float(), v0_t.float().unsqueeze(-1)], dim=-1).cpu().numpy()
                    act0 = a0_t.cpu().numpy().copy()
                    p0_np = packed_pv[:, :-1]
                    v0_np = packed_pv[:, -1]
                    act1_nn = np.empty(0, dtype=np.int64)
                    p1_np = np.empty((0, 0), dtype=np.float32)
                    v1_np = np.empty(0, dtype=np.float32)

            # 2. Build unified non-omniscient search requests across Side 0 (all envs) & Side 1 (striped self-play envs)
            # Under KataGo PCR (`use_pcr`):
            #   - `pcr_sync_batch=True` (default): roll ONE full/fast coin for the entire lockstep batch so all
            #     workers finish fast turns together (~10x faster wave) and fill the GPU together on full turns,
            #     eliminating lockstep straggler bubbles (~2.5-3x wall-clock speedup).
            #   - Full turns: `policy_weight=1.0`, full `js_opts` (all envs recorded).
            #   - Fast turns: `policy_weight=0.0`, `fast_js_opts` (SP envs record symmetric value targets; non-SP
            #     envs advance quickly without recording dead vw=0/pw=0 rows).
            reqs: list[tuple[Any, ...]] = []
            turn_is_full = np.ones(B, dtype=np.bool_)
            if use_pcr and fast_js_opts is not None:
                if args.pcr_sync_batch:
                    turn_is_full.fill(bool(rng.random() < pcr_full_prob))
                else:
                    pcr_rolls = rng.random(B) < pcr_full_prob
                    turn_is_full = (~sp_mask) | pcr_rolls
            for k in range(B):
                req_opts = js_opts if turn_is_full[k] else (fast_js_opts or js_opts)
                if bool(obs0.need_action[k]) and int(obs0.mask[k].sum()) > 1:
                    reqs.append((k, 0, p0_np[k], float(v0_np[k]), req_opts))
                if sp_mask[k] and bool(obs1.need_action[k]) and int(obs1.mask[k].sum()) > 1:
                    p1_idx = int(nn1_pos_map[k])
                    reqs.append((k, 1, p1_np[p1_idx], float(v1_np[p1_idx]), req_opts))

            sr_map, n_states, nn_ms = _run_dual_side_search_batch(
                env, model, device, reqs, js_opts, max_batch_size=nn_batch_sz, use_bf16=use_bf16
            )
            total_nn_states_acc += n_states
            total_nn_ms_acc += nn_ms

            # 3. Record clean MCTS soft policy & value labels + pick executed actions (with opening exploration)
            act1_mixed: list[int | None] = [
                int(act1_nn[nn1_pos_map[k]]) if nn1_pos_map[k] >= 0 else None
                for k in range(B)
            ]

            for k in range(B):
                in_explore = (ep_turn[k] < args.explore_turns)
                is_sp = bool(sp_mask[k])
                pw_k = 1.0 if bool(turn_is_full[k]) else 0.0
                r0 = sr_map.get((k, 0))
                if r0 is not None:
                    total_searched += 1
                    if r0.get("changed_top1"):
                        total_changed += 1
                    probs0 = np.asarray(r0["probs"], dtype=np.float32)
                    label_probs0 = np.asarray(r0.get("label_probs") or r0["probs"], dtype=np.float32)
                    wp0 = float(r0.get("nash_win_prob", r0.get("search_win_prob", r0.get("win_prob", 0.5))))
                    val0 = max(-1.0, min(1.0, 2.0 * wp0 - 1.0))
                    # Only symmetric 2-sided MCTS self-play (`sp_mask`) trains the value head;
                    # asymmetric games vs PureNN/Bots train policy only (value_weight=0.0) to prevent value inflation!
                    # Skip appending dead (vw=0 & pw=0) non-SP fast turns under sync-batch PCR.
                    vw0 = 1.0 if is_sp else 0.0
                    if vw0 > 0.0 or pw_k > 0.0:
                        if pw_k > 0.0:
                            pcr_full_samples += 1
                        else:
                            pcr_fast_samples += 1
                        _append_step(
                            ep_buf0[k], obs0, k, label_probs0, val0, value_weight=vw0,
                            policy_weight=pw_k, step_turn=int(ep_turn[k]),
                            raw_probs=p0_np[k], root_q=_extract_root_q_array(r0, len(label_probs0)),
                        )

                    if in_explore or (args.sample_prob > 0.0 and rng.random() < args.sample_prob):
                        act0[k] = _sample_action_from_probs(
                            probs0, obs0.mask[k], rng, temp=args.explore_temp if in_explore else 1.0
                        )
                    else:
                        act0[k] = int(r0["action"])

                if is_sp:
                    r1 = sr_map.get((k, 1))
                    if r1 is not None:
                        total_searched += 1
                        if pw_k > 0.0:
                            pcr_full_samples += 1
                        else:
                            pcr_fast_samples += 1
                        if r1.get("changed_top1"):
                            total_changed += 1
                        probs1 = np.asarray(r1["probs"], dtype=np.float32)
                        label_probs1 = np.asarray(r1.get("label_probs") or r1["probs"], dtype=np.float32)
                        wp1 = float(r1.get("nash_win_prob", r1.get("search_win_prob", r1.get("win_prob", 0.5))))
                        val1 = max(-1.0, min(1.0, 2.0 * wp1 - 1.0))
                        p1_idx = int(nn1_pos_map[k])
                        _append_step(
                            ep_buf1[k], obs1, k, label_probs1, val1, value_weight=1.0,
                            policy_weight=pw_k, step_turn=int(ep_turn[k]),
                            raw_probs=p1_np[p1_idx], root_q=_extract_root_q_array(r1, len(label_probs1)),
                        )

                        if in_explore or (args.sample_prob > 0.0 and rng.random() < args.sample_prob):
                            act1_mixed[k] = _sample_action_from_probs(
                                probs1, obs1.mask[k], rng, temp=args.explore_temp if in_explore else 1.0
                            )
                        else:
                            act1_mixed[k] = int(r1["action"])
                elif pure_mask[k]:
                    # Light stochasticity on pure-NN opponent for broader coverage
                    if rng.random() < 0.15 and bool(obs1.need_action[k]):
                        p1_idx = int(nn1_pos_map[k])
                        act1_mixed[k] = _sample_action_from_probs(p1_np[p1_idx], obs1.mask[k], rng, temp=1.0)

            # Snapshot pre-step alive/HP ratios before auto_reset overwrites obs0 on terminal steps
            # global_feat[7]=selfAlive/K, [8]=foeAlive/K, [9]=selfHpSum/K, [10]=foeHpSum/K
            pre_g0_margin = obs0.global_feat[:, 7:11].copy()

            # 4. Step all envs cleanly using reusable 2-slot output buffer ring
            step_buf_slot ^= 1
            handle = env.step_async(
                actions0=act0,
                actions1=act1_mixed,
                bot1=bot1_template,
                shaping=0.0,
                auto_reset=True,
                out=step_bufs[step_buf_slot],
            )
            obs0, obs1, _r0, _r1, dones, outcomes = env.step_wait(handle)
            ep_turn += 1

            for k in range(B):
                if dones[k]:
                    finished_games += 1
                    oc = outcomes[k]
                    a_alive, b_alive, a_hp, b_hp = (
                        float(pre_g0_margin[k, 0]),
                        float(pre_g0_margin[k, 1]),
                        float(pre_g0_margin[k, 2]),
                        float(pre_g0_margin[k, 3]),
                    )
                    if oc == "A":
                        z0 = 1.0
                        wins_a += 1
                        margin_a = float(np.clip(0.6 * a_alive + 0.4 * a_hp, 0.05, 1.0))
                    elif oc == "B":
                        z0 = -1.0
                        losses_a += 1
                        margin_a = -float(np.clip(0.6 * b_alive + 0.4 * b_hp, 0.05, 1.0))
                    else:
                        z0 = 0.0
                        draws += 1
                        margin_a = float(np.clip(0.6 * (a_alive - b_alive) + 0.4 * (a_hp - b_hp), -1.0, 1.0))
                    total_ep_turns = max(1, int(ep_turn[k]))

                    if sp_mask[k]:
                        games_sp += 1
                        if oc == "A":
                            wins_sp += 1
                    elif pure_mask[k]:
                        games_pure += 1
                        if oc == "A":
                            wins_pure += 1
                    else:
                        games_bot += 1
                        if oc == "A":
                            wins_bot += 1

                    for item in ep_buf0[k]:
                        st = int(item.pop("_step_turn", 0))
                        item["outcome_value"] = z0
                        item["episode_id"] = finished_games
                        item["alive_margin"] = margin_a
                        item["moves_left"] = float(np.clip((total_ep_turns - st) / 50.0, 0.0, 1.0))
                        collected.append(item)
                    ep_buf0[k].clear()

                    if sp_mask[k]:
                        for item in ep_buf1[k]:
                            st = int(item.pop("_step_turn", 0))
                            item["outcome_value"] = -z0
                            item["episode_id"] = finished_games
                            item["alive_margin"] = -margin_a
                            item["moves_left"] = float(np.clip((total_ep_turns - st) / 50.0, 0.0, 1.0))
                            collected.append(item)
                        ep_buf1[k].clear()

                    ep_turn[k] = 0

            now = time.perf_counter()
            if now - last_log_t >= 15.0 or len(collected) >= args.target_samples:
                dt = max(1e-6, now - t0)
                buf_cnt = sum(len(b) for b in ep_buf0) + sum(len(b) for b in ep_buf1)
                sps = len(collected) / dt
                eta_str = f"{(args.target_samples - len(collected)) / sps / 60:4.1f}m" if sps > 1e-3 else "  -- "
                chg_pct = total_changed / max(1, total_searched) * 100.0
                pure_wr = (wins_pure / games_pure * 100.0) if games_pure > 0 else 0.0
                bot_wr = (wins_bot / games_bot * 100.0) if games_bot > 0 else 0.0
                pcr_str = (
                    f" | pcrFull={pcr_full_samples}/{pcr_full_samples + pcr_fast_samples}"
                    if use_pcr
                    else ""
                )
                print(
                    f"[flywheel] samples={len(collected):6d}/{args.target_samples} (+{buf_cnt:4d} buf, {sps:5.1f} s/s, ETA={eta_str}) | "
                    f"games={finished_games:4d} (vsPure={pure_wr:4.1f}%/{games_pure}g, vsBot={bot_wr:4.1f}%/{games_bot}g) | "
                    f"chgTop1={chg_pct:4.1f}%{pcr_str} | nn={total_nn_states_acc/1e3:.0f}k ({total_nn_ms_acc/1e3:.1f}s) | "
                    f"elapsed={dt:5.1f}s",
                    flush=True,
                )
                last_log_t = now

            if args.save_every > 0 and len(collected) >= next_save_at and len(collected) < args.target_samples:
                mb = _save_npz_atomic(out_path, collected, build_meta(len(collected)))
                print(f"[flywheel] Checkpoint saved: {len(collected):,} samples ({mb:.1f} MB) -> {out_path}", flush=True)
                next_save_at += args.save_every

        collected = collected[: args.target_samples]
        mb = _save_npz_atomic(out_path, collected, build_meta(len(collected)))
        dt = time.perf_counter() - t0
        print(
            f"[flywheel] DONE! Saved {len(collected):,} samples ({finished_games} games, {mb:.1f} MB, "
            f"chgTop1={total_changed/max(1,total_searched)*100:.1f}%, elapsed={dt/60:.1f}m) -> {out_path}",
            flush=True,
        )


if __name__ == "__main__":
    main()
