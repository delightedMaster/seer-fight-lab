"""Parallel 6v6 Teacher Dataset Generator for Policy-Value Distillation (BC).

Runs high-throughput Node workers where the upgraded `teacher` bot plays a diverse opponent mix
(50% teacher vs teacher, 20% vs heuristic, 15% vs peak_script, 15% vs greedy) under 30-pet
competitive sports rules + build_profile_final.json.

Saves every decision step (need_action=True) along with:
  - Full Entity-Token observation (global, fighters [12, 82], fighter_ids, actions [13, 34], move_ids, mask)
  - Dense teacher Nash equilibrium policy distribution `target_probs [13]`
  - Teacher argmax action `target_action`
  - Dense teacher Nash value estimate `teacher_value` in [-1, 1]
  - Exact ground-truth episode outcome `outcome_value` in {-1, 0, +1}
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import numpy as np

from env import ObsBatch, SeerVecEnv


def _save_npz_atomic(out_path: Path, collected: list[dict], meta: dict) -> float:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".tmp.npz")
    save_kwargs = dict(
        global_feat=np.stack([x["global_feat"] for x in collected], axis=0),
        fighters=np.stack([x["fighters"] for x in collected], axis=0),
        fighter_ids=np.stack([x["fighter_ids"] for x in collected], axis=0),
        actions=np.stack([x["actions"] for x in collected], axis=0),
        move_ids=np.stack([x["move_ids"] for x in collected], axis=0),
        mask=np.stack([x["mask"] for x in collected], axis=0),
        target_probs=np.stack([x["target_probs"] for x in collected], axis=0),
        target_action=np.asarray([x["target_action"] for x in collected], dtype=np.int64),
        teacher_value=np.asarray([x["teacher_value"] for x in collected], dtype=np.float32),
        outcome_value=np.asarray([x["outcome_value"] for x in collected], dtype=np.float32),
        episode_id=np.asarray([x["episode_id"] for x in collected], dtype=np.int32),
        meta_json=np.asarray(json.dumps(meta, ensure_ascii=False)),
    )
    if collected and "history" in collected[0]:
        save_kwargs["history"] = np.stack([x["history"] for x in collected], axis=0)
        save_kwargs["history_ids"] = np.stack([x["history_ids"] for x in collected], axis=0)
    np.savez_compressed(tmp_path, **save_kwargs)
    for attempt in range(8):
        try:
            os.replace(tmp_path, out_path)
            break
        except PermissionError:
            if attempt == 7:
                raise
            time.sleep(0.5 * (attempt + 1))
    return out_path.stat().st_size / (1024 * 1024)


def _append_step(
    ep_buf: list[dict],
    obs: ObsBatch,
    k: int,
    pol: list[float] | None,
    val: float,
) -> None:
    if not obs.need_action[k] or pol is None:
        return
    p_arr = np.asarray(pol, dtype=np.float32)
    mask = obs.mask[k]
    p_arr = np.where(mask, np.maximum(p_arr, 0.0), 0.0)
    s = float(p_arr.sum())
    if s <= 1e-8:
        return
    p_arr /= s
    item_rec = {
        "global_feat": obs.global_feat[k].astype(np.float16),
        "fighters": obs.fighters[k].astype(np.float16),
        "fighter_ids": obs.fighter_ids[k].astype(np.int16),
        "actions": obs.actions[k].astype(np.float16),
        "move_ids": obs.move_ids[k].astype(np.int16),
        "mask": mask.astype(np.bool_),
        "target_probs": p_arr,
        "target_action": int(np.argmax(p_arr)),
        "teacher_value": float(val),
    }
    if obs.history is not None and obs.history_ids is not None:
        item_rec["history"] = obs.history[k].astype(np.float16)
        item_rec["history_ids"] = obs.history_ids[k].astype(np.int16)
    ep_buf.append(item_rec)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--target-samples", type=int, default=40000, help="Target number of teacher decision samples")
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--team-size", type=int, default=6)
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles")
    p.add_argument("--sparring-rate", type=float, default=0.0, help="Side-B sparring injection rate on asymmetric envs (0=pure core)")
    p.add_argument("--sparring-max", type=int, default=2, help="Max sparring monsters injected per opponent team")
    p.add_argument("--save-every", type=int, default=0, help="Periodic atomic checkpoint interval in samples (0=off)")
    p.add_argument("--sample-prob", type=float, default=0.20, help="Prob of sampling from teacher Nash probs during rollout")
    p.add_argument("--out", type=str, default="checkpoints_30p_6v6_sports/teacher_dataset_6v6.npz")
    args = p.parse_args()

    profile_arg = args.build_profile if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists()) else None

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=args.team_size,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode=args.obs_mode,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
        sparring_max=args.sparring_max,
    ) as env:
        B = env.num_envs
        use_dual_sparring = (
            args.pool_mode == "core_vs_sparring"
            and args.sparring_rate > 0.0
            and len(env.sparring_indices) > 0
        )
        if use_dual_sparring:
            # 30% T-vs-T pure Core (both sides recorded), 25% T-vs-T Core vs Sparring (Side A only),
            # 20% T-vs-Heur, 15% T-vs-Peak, 10% T-vs-Greedy (all Side A Core vs Sparring-injected Side B).
            n_tt_core = int(B * 0.30)
            n_tt = int(B * 0.55)
            n_heur = int(B * 0.75)
            n_peak = int(B * 0.90)
            record_side1 = [i < n_tt_core for i in range(B)]
            env_rates = [0.0 if i < n_tt_core else float(args.sparring_rate) for i in range(B)]
            env.set_pool_config(
                env_sparring_rates=env_rates,
                pool_mode=args.pool_mode,
                sparring_max=args.sparring_max,
            )
        else:
            # Original diverse opponent mix: 50% T-vs-T (both sides recorded), 20% Heur, 15% Peak, 15% Greedy
            n_tt_core = int(B * 0.50)
            n_tt = n_tt_core
            n_heur = int(B * 0.70)
            n_peak = int(B * 0.85)
            record_side1 = [i < n_tt for i in range(B)]
            env_rates = [0.0] * B

        bot0 = ["teacher"] * B
        bot1 = [
            "teacher" if i < n_tt else ("heuristic" if i < n_heur else ("peak_script" if i < n_peak else "greedy"))
            for i in range(B)
        ]

        spar_info = (
            f"pool={args.pool_mode} (core={len(env.core_indices)}, sparring={len(env.sparring_indices)}, "
            f"rate={args.sparring_rate:.2f}, max={args.sparring_max}, spar_envs={sum(1 for r in env_rates if r > 0)}/{B})"
        )
        print(
            f"[collect] Starting 6v6 teacher data collection: envs={B} ({args.workers}w x {args.envs_per_worker}e) | "
            f"mix: {n_tt_core} T-vs-T(2xCore), {n_tt - n_tt_core} T-vs-T(1xSpar), "
            f"{n_heur - n_tt} T-vs-Heur, {n_peak - n_heur} T-vs-Peak, {B - n_peak} T-vs-Greedy | "
            f"{spar_info} | dims={env.dims} | target={args.target_samples:,} samples",
            flush=True,
        )

        obs0, obs1 = env.reset()
        ep_buf0: list[list[dict]] = [[] for _ in range(B)]
        ep_buf1: list[list[dict]] = [[] for _ in range(B)]

        collected: list[dict] = []
        finished_games = 0
        wins_a = draws = losses_a = 0
        next_save_at = int(args.save_every)
        out_path = Path(args.out)
        t0 = time.perf_counter()
        last_log_t = t0
        step_round = 0

        def build_meta(num_samples: int) -> dict:
            return {
                "team_size": args.team_size,
                "rule_mode": args.rule_mode,
                "build_mode": args.build_mode,
                "build_profile": profile_arg,
                "obs_mode": args.obs_mode,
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
                "elapsed_s": round(time.perf_counter() - t0, 2),
            }

        while len(collected) < args.target_samples:
            step_round += 1
            res = env.step_collect(
                bot0=bot0,
                bot1=bot1,
                sample_teacher_prob=args.sample_prob,
                auto_reset=True,
            )
            pol0 = res["pol0"]
            pol1 = res["pol1"]
            val0 = res["val0"]
            val1 = res["val1"]
            dones = res["dones"]
            outcomes = res["outcomes"]

            for k in range(B):
                _append_step(ep_buf0[k], obs0, k, pol0[k], float(val0[k]))
                if record_side1[k]:
                    _append_step(ep_buf1[k], obs1, k, pol1[k], float(val1[k]))

                if dones[k]:
                    finished_games += 1
                    oc = outcomes[k]
                    if oc == "A":
                        z0 = 1.0
                        wins_a += 1
                    elif oc == "B":
                        z0 = -1.0
                        losses_a += 1
                    else:
                        z0 = 0.0
                        draws += 1

                    for item in ep_buf0[k]:
                        item["outcome_value"] = z0
                        item["episode_id"] = finished_games
                        collected.append(item)
                    ep_buf0[k].clear()

                    if record_side1[k]:
                        for item in ep_buf1[k]:
                            item["outcome_value"] = -z0
                            item["episode_id"] = finished_games
                            collected.append(item)
                        ep_buf1[k].clear()

            obs0 = res["obs0"]
            obs1 = res["obs1"]

            now = time.perf_counter()
            if now - last_log_t >= 10.0 or len(collected) >= args.target_samples:
                dt = max(1e-6, now - t0)
                sps = len(collected) / dt
                print(
                    f"[collect] samples={len(collected):6d}/{args.target_samples} ({sps:5.1f} samples/s) | "
                    f"games={finished_games:4d} (A: W{wins_a}/D{draws}/L{losses_a}) | elapsed={dt:5.1f}s",
                    flush=True,
                )
                last_log_t = now

            if args.save_every > 0 and len(collected) >= next_save_at and len(collected) < args.target_samples:
                mb = _save_npz_atomic(out_path, collected, build_meta(len(collected)))
                print(f"[collect] Checkpoint saved: {len(collected):,} samples ({mb:.1f} MB) -> {out_path}", flush=True)
                next_save_at += args.save_every

        # Truncate cleanly to target_samples if slightly over
        collected = collected[: args.target_samples]
        N = len(collected)
        size_mb = _save_npz_atomic(out_path, collected, build_meta(N))
        print(
            f"[collect] Done! Saved {N:,} samples ({finished_games} games, {size_mb:.1f} MB) -> {out_path}",
            flush=True,
        )


if __name__ == "__main__":
    main()
