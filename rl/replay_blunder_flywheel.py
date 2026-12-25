"""Key-State Blunder Replay Alpha Flywheel (`rl/replay_blunder_flywheel.py`).

Takes compact truncated real-battle turning-point snapshots (`blunder_seeds_{sports,wild}.json`),
hydrates them directly into vectorized headless simulator workers via `SeerVecEnv.reset_hydrated`,
and re-solves every turning point from scratch using STRICT LIVE Fog-of-War high-budget MCTS
(`mcts` 160 sims / 4 worlds by default) against a tough MCTS/NN defender.

CRITICAL QUALITY FILTER (Zero Imitation of Old Blunders):
  - Never copies actions from the original lost capture.
  - Only retains full trajectories from branches that RESCUED the real loss into a WIN
    (`outcome == 'A'`) or salvaged a losing position (`orig_val < -0.20`) into a DRAW.
  - Optionally retains ONLY the single root turning-point's MCTS policy/value label when
    MCTS found a dramatically better move (`search_val - orig_val >= +0.15` & `changed_top1`)
    even if the uphill game still ended in a loss (`--keep-improved-root`).

Output `.npz` is 100% compatible with `rl/train_bc.py` (with isolated `episode_id`s).
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from collect_alpha_flywheel import _run_dual_side_search_batch, _sample_action_from_probs
from collect_dagger_data import _append_step, _extract_root_q_array, _load_compat_student, _save_npz_atomic
from env import ObsBatch, SeerVecEnv
from model import can_torch_compile
from search_engine import SearchConfig


def main() -> None:
    p = argparse.ArgumentParser(description="Replay mined real-battle blunder turning points via non-omniscient MCTS")
    p.add_argument("--seeds-file", type=str, required=True, help="JSON from extract_real_ladder_data.py")
    p.add_argument("--ckpt", type=str, required=True, help="Neural checkpoint driving MCTS (e.g. R2 champion)")
    p.add_argument("--search-preset", type=str, default="mcts", help="Side-0 (rescuer) search preset (default: mcts)")
    p.add_argument("--opp-preset", type=str, default="mcts_fast", help="Side-1 (defender) preset: mcts_fast / 1ply / pure")
    p.add_argument("--prior-temp", type=float, default=None, help="Optional MCTS prior softening temperature (e.g. 2.0)")
    p.add_argument("--prior-weight", type=float, default=None, help="Optional MCTS prior weight override")
    p.add_argument("--c-puct-root", type=float, default=None, help="Optional MCTS root c_puct override")
    p.add_argument("--label-temp", type=float, default=0.0, help="Decoupled training label temperature (>0, e.g. 0.05)")
    p.add_argument("--label-prior-weight", type=float, default=0.0, help="Prior log-prob anchor weight inside label_probs (e.g. 0.12 prevents near-tie FOW noise flips)")
    p.add_argument("--replays-per-seed", type=int, default=6, help="Distinct FOW world replays per turning point")
    p.add_argument("--max-steps", type=int, default=120, help="Max steps per replayed battle")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="resist_only", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="")
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--root-sample-prob", type=float, default=0.35, help="Prob of sampling root action from search_probs for diverse recovery lines")
    p.add_argument("--keep-improved-root", action="store_true", default=True, help="Keep root label on loss if MCTS improved value >= +0.15 & flipped top1")
    p.add_argument("--nn-batch-size", type=int, default=1024)
    p.add_argument("--no-compile", action="store_true", help="Disable CUDA torch.compile (Triton/Inductor) fusion")
    p.add_argument("--seed", type=int, default=20261213)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, required=True, help="Output .npz path compatible with train_bc.py")
    args = p.parse_args()

    seeds_path = Path(args.seeds_file)
    raw_doc = json.loads(seeds_path.read_text(encoding="utf-8"))
    seeds_list: list[dict[str, Any]] = list(raw_doc.get("seeds") or [])
    if not seeds_list:
        print(f"[blunder-replay] No seeds in {seeds_path}; nothing to replay.", flush=True)
        return

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    s0_cfg = SearchConfig.from_preset(args.search_preset, time_budget_ms=60000.0)
    if args.prior_temp is not None and args.prior_temp > 0:
        s0_cfg.prior_temp = float(args.prior_temp)
    if args.prior_weight is not None and args.prior_weight >= 0:
        s0_cfg.prior_weight = float(args.prior_weight)
    if args.c_puct_root is not None and args.c_puct_root > 0:
        s0_cfg.c_puct_root = float(args.c_puct_root)
    if args.label_temp is not None and args.label_temp > 0:
        s0_cfg.label_temp = float(args.label_temp)
    if args.label_prior_weight is not None and args.label_prior_weight > 0:
        s0_cfg.label_prior_weight = float(args.label_prior_weight)
    s0_cfg.strict_live_fow = True
    s0_opts = s0_cfg.to_js_options(sim_trust=1.0)

    opp_is_search = args.opp_preset.lower() not in ("pure", "off", "none")
    s1_opts = None
    if opp_is_search:
        s1_cfg = SearchConfig.from_preset(args.opp_preset, time_budget_ms=60000.0)
        if args.prior_temp is not None and args.prior_temp > 0:
            s1_cfg.prior_temp = float(args.prior_temp)
        if args.prior_weight is not None and args.prior_weight >= 0:
            s1_cfg.prior_weight = float(args.prior_weight)
        if args.c_puct_root is not None and args.c_puct_root > 0:
            s1_cfg.c_puct_root = float(args.c_puct_root)
        s1_cfg.strict_live_fow = True
        s1_opts = s1_cfg.to_js_options(sim_trust=1.0)

    # Expand (seed, replay_k) job list
    jobs: list[dict[str, Any]] = []
    for si, rec in enumerate(seeds_list):
        for rk in range(args.replays_per_seed):
            jobs.append({
                "seed_idx": si,
                "seed_id": rec.get("seed_id", f"s{si}"),
                "orig_val": float(rec.get("orig_val", 0.0)),
                "snapshot": rec["snapshot"],
                "rng_seed": int((args.seed + si * 997 + rk * 131) & 0x7FFFFFFF),
                "replay_k": rk,
            })

    rng = np.random.default_rng(args.seed)
    profile_arg = (
        args.build_profile
        if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists())
        else None
    )
    out_path = Path(args.out)

    # Cap workers/envs so we don't spin up 128 envs for only 12 jobs
    eff_workers = max(1, min(args.workers, (len(jobs) + args.envs_per_worker - 1) // args.envs_per_worker))
    eff_epw = args.envs_per_worker

    t0 = time.perf_counter()
    with SeerVecEnv(
        num_workers=eff_workers,
        envs_per_worker=eff_epw,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode="live",
        pool_mode=args.pool_mode,
        binary=True,
    ) as env:
        model = _load_compat_student(Path(args.ckpt), env.dims, device, env_info=env.info)
        B = env.num_envs
        nn_batch_sz = args.nn_batch_size if device.type == "cuda" else 64
        if (not args.no_compile) and can_torch_compile(device):
            if model.enable_compile(mode="default", static_batch_sizes={nn_batch_sz, 2 * B}):
                print(f"[blunder-replay] torch.compile enabled (static B={sorted({nn_batch_sz, 2 * B})})", flush=True)

        print(
            f"[blunder-replay] PID={os.getpid()} | seeds={len(seeds_list)} x {args.replays_per_seed} = {len(jobs)} replays | "
            f"envs={B} ({eff_workers}w x {eff_epw}e) on {device} (bf16={use_bf16})\n"
            f"[blunder-replay] Side0={args.search_preset} vs Side1={args.opp_preset} | ckpt={args.ckpt} -> {out_path}",
            flush=True,
        )

        collected: list[dict[str, Any]] = []
        ep_id_counter = 0
        wins = draws = losses = 0
        kept_episodes = 0
        kept_improved_roots = 0
        rescued_seed_ids: set[str] = set()

        cursor = 0
        step_bufs = [env.alloc_step_buffers(), env.alloc_step_buffers()]
        step_buf_slot = 0
        while cursor < len(jobs):
            active = min(B, len(jobs) - cursor)
            batch_jobs = jobs[cursor : cursor + active]
            # Pad last batch cleanly so every worker receives `envs_per_worker` snapshots
            padded_snaps = [j["snapshot"] for j in batch_jobs]
            padded_seeds = [j["rng_seed"] for j in batch_jobs]
            while len(padded_snaps) < B:
                padded_snaps.append(batch_jobs[0]["snapshot"])
                padded_seeds.append(batch_jobs[0]["rng_seed"] + 7777 + len(padded_snaps))

            obs0, obs1 = env.reset_hydrated(padded_snaps, seeds=padded_seeds, side="player")
            done_mask = np.zeros(B, dtype=bool)
            done_mask[active:] = True
            outcomes_fin: list[str | None] = [None] * active
            ep_bufs: list[list[dict[str, Any]]] = [[] for _ in range(active)]
            root_improved: list[dict[str, Any] | None] = [None] * active

            for step_i in range(args.max_steps):
                if done_mask[:active].all():
                    break
                with torch.no_grad():
                    root_obs = ObsBatch.concat([obs0, obs1])
                    a_all_t, _, v_all_t, p_all_t = model.act(root_obs, device, deterministic=True, use_amp=use_bf16)
                    assert p_all_t is not None
                    packed_pv = torch.cat([p_all_t.float(), v_all_t.float().unsqueeze(-1)], dim=-1).cpu().numpy()
                    a_all_np = a_all_t.cpu().numpy()
                    act0 = a_all_np[:B].copy()
                    act1 = a_all_np[B:].copy()
                    p0_np = packed_pv[:B, :-1]
                    v0_np = packed_pv[:B, -1]
                    p1_np = packed_pv[B:, :-1]
                    v1_np = packed_pv[B:, -1]

                # Unified single lockstep batch across Side 0 (`s0_opts`) and Side 1 (`s1_opts`)!
                reqs_all: list[tuple[int, int, np.ndarray, float, dict[str, Any]]] = []
                for k in range(active):
                    if done_mask[k]:
                        continue
                    if bool(obs0.need_action[k]) and int(obs0.mask[k].sum()) > 1:
                        reqs_all.append((k, 0, p0_np[k], float(v0_np[k]), s0_opts))
                    if opp_is_search and s1_opts is not None and bool(obs1.need_action[k]) and int(obs1.mask[k].sum()) > 1:
                        reqs_all.append((k, 1, p1_np[k], float(v1_np[k]), s1_opts))

                sr_all, _, _ = _run_dual_side_search_batch(
                    env, model, device, reqs_all, s0_opts, max_batch_size=nn_batch_sz, use_bf16=use_bf16
                )

                for k in range(active):
                    if done_mask[k]:
                        continue
                    r0 = sr_all.get((k, 0))
                    if r0 is not None:
                        probs0 = np.asarray(r0["probs"], dtype=np.float32)
                        label_probs0 = np.asarray(r0.get("label_probs") or r0["probs"], dtype=np.float32)
                        wp0 = float(r0.get("nash_win_prob", r0.get("search_win_prob", r0.get("win_prob", 0.5))))
                        val0 = max(-1.0, min(1.0, 2.0 * wp0 - 1.0))
                        before_len = len(ep_bufs[k])
                        # Blunder replay only retains rescued wins -> policy-only (value_weight=0.0) so value head never inflates!
                        _append_step(
                            ep_bufs[k], obs0, k, label_probs0, val0, value_weight=0.0,
                            raw_probs=p0_np[k], root_q=_extract_root_q_array(r0, len(label_probs0)),
                        )

                        if step_i == 0 and len(ep_bufs[k]) > before_len:
                            orig_v = batch_jobs[k]["orig_val"]
                            if (val0 - orig_v) >= 0.15 and bool(r0.get("changed_top1")):
                                root_improved[k] = ep_bufs[k][-1]

                        if step_i == 0 and batch_jobs[k]["replay_k"] > 0 and rng.random() < args.root_sample_prob:
                            act0[k] = _sample_action_from_probs(probs0, obs0.mask[k], rng, temp=1.0)
                        else:
                            act0[k] = int(r0["action"])

                    r1 = sr_all.get((k, 1))
                    if r1 is not None:
                        act1[k] = int(r1["action"])

                step_buf_slot ^= 1
                handle = env.step_async(
                    actions0=act0,
                    actions1=act1,
                    shaping=0.0,
                    auto_reset=False,
                    out=step_bufs[step_buf_slot],
                )
                obs0, obs1, _r0, _r1, dones, outcomes = env.step_wait(handle)
                for k in range(active):
                    if not done_mask[k] and dones[k]:
                        done_mask[k] = True
                        outcomes_fin[k] = outcomes[k]

            # Filter and commit rescued episodes
            for k in range(active):
                oc = outcomes_fin[k] or "draw"
                orig_v = batch_jobs[k]["orig_val"]
                sid_str = batch_jobs[k]["seed_id"]
                if oc == "A":
                    wins += 1
                    rescued_seed_ids.add(sid_str)
                    ep_id_counter += 1
                    kept_episodes += 1
                    for item in ep_bufs[k]:
                        item["outcome_value"] = 1.0
                        item["episode_id"] = ep_id_counter
                        collected.append(item)
                elif oc == "draw":
                    draws += 1
                    if orig_v < -0.20:
                        rescued_seed_ids.add(sid_str)
                        ep_id_counter += 1
                        kept_episodes += 1
                        for item in ep_bufs[k]:
                            item["outcome_value"] = 0.0
                            item["episode_id"] = ep_id_counter
                            collected.append(item)
                else:
                    losses += 1
                    if args.keep_improved_root and root_improved[k] is not None:
                        ep_id_counter += 1
                        kept_improved_roots += 1
                        item = dict(root_improved[k])
                        item["outcome_value"] = float(item["teacher_value"])
                        item["episode_id"] = ep_id_counter
                        collected.append(item)

            cursor += active
            dt = time.perf_counter() - t0
            print(
                f"[blunder-replay] progress={cursor:4d}/{len(jobs)} | W{wins}/D{draws}/L{losses} "
                f"(rescued_seeds={len(rescued_seed_ids)}/{len(seeds_list)}) | "
                f"kept_ep={kept_episodes} (+{kept_improved_roots} roots) | samples={len(collected):,} | elapsed={dt:5.1f}s",
                flush=True,
            )

        if not collected:
            print("[blunder-replay] WARNING: 0 rescued samples collected; skipping .npz write.", flush=True)
            return

        meta = {
            "mode": "blunder_replay_flywheel",
            "source_ckpt": str(args.ckpt),
            "seeds_file": str(seeds_path),
            "search_preset": args.search_preset,
            "opp_preset": args.opp_preset,
            "prior_temp": float(s0_cfg.prior_temp),
            "label_temp": float(s0_cfg.label_temp),
            "label_prior_weight": float(s0_cfg.label_prior_weight),
            "replays_per_seed": args.replays_per_seed,
            "num_seeds": len(seeds_list),
            "rescued_seeds": len(rescued_seed_ids),
            "wins": wins,
            "draws": draws,
            "losses": losses,
            "kept_episodes": kept_episodes,
            "kept_improved_roots": kept_improved_roots,
            "team_size": 6,
            "rule_mode": args.rule_mode,
            "build_mode": args.build_mode,
            "build_profile": profile_arg,
            "obs_mode": "live",
            "pool_mode": args.pool_mode,
            "dims": env.dims,
            "monster_vocab_size": env.monster_vocab_size,
            "move_vocab_size": env.move_vocab_size,
            "roster": env.roster,
            "monster_vocab": env.info.get("monster_vocab"),
            "move_vocab": env.info.get("move_vocab"),
            "num_samples": len(collected),
            "elapsed_s": round(time.perf_counter() - t0, 2),
        }
        mb = _save_npz_atomic(out_path, collected, meta)
        print(
            f"[blunder-replay] DONE! Saved {len(collected):,} rescued samples "
            f"({len(rescued_seed_ids)}/{len(seeds_list)} seeds rescued, W{wins}/D{draws}/L{losses}, "
            f"{mb:.2f} MB, elapsed={(time.perf_counter()-t0)/60:.1f}m) -> {out_path}",
            flush=True,
        )


if __name__ == "__main__":
    main()
