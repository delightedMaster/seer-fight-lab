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
import time
from pathlib import Path

import numpy as np

from env import ObsBatch, SeerVecEnv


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
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--sample-prob", type=float, default=0.20, help="Prob of sampling from teacher Nash probs during rollout")
    p.add_argument("--out", type=str, default="checkpoints_30p_6v6_sports/teacher_dataset_6v6.npz")
    args = p.parse_args()

    profile_arg = args.build_profile if (args.build_mode == "random" and Path(args.build_profile).exists()) else None

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=args.team_size,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode=args.obs_mode,
    ) as env:
        B = env.num_envs
        # Diverse opponent mix: 50% teacher (both sides recorded), 20% heuristic, 15% peak_script, 15% greedy
        n_tt = int(B * 0.50)
        n_heur = int(B * 0.70)
        n_peak = int(B * 0.85)
        bot0 = ["teacher"] * B
        bot1 = [
            "teacher" if i < n_tt else ("heuristic" if i < n_heur else ("peak_script" if i < n_peak else "greedy"))
            for i in range(B)
        ]

        print(
            f"[collect] Starting 6v6 teacher data collection: envs={B} ({args.workers}w x {args.envs_per_worker}e) | "
            f"mix: {n_tt} T-vs-T, {n_heur - n_tt} T-vs-Heur, {n_peak - n_heur} T-vs-Peak, {B - n_peak} T-vs-Greedy | "
            f"dims={env.dims} | target={args.target_samples:,} samples",
            flush=True,
        )

        obs0, obs1 = env.reset()
        ep_buf0: list[list[dict]] = [[] for _ in range(B)]
        ep_buf1: list[list[dict]] = [[] for _ in range(B)]

        collected: list[dict] = []
        finished_games = 0
        wins_a = draws = losses_a = 0
        t0 = time.perf_counter()
        last_log_t = t0
        step_round = 0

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
                if k < n_tt:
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

                    if k < n_tt:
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

        # Truncate cleanly to target_samples if slightly over
        collected = collected[: args.target_samples]
        N = len(collected)
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)

        meta = {
            "team_size": args.team_size,
            "rule_mode": args.rule_mode,
            "build_mode": args.build_mode,
            "build_profile": profile_arg,
            "dims": env.dims,
            "monster_vocab_size": env.monster_vocab_size,
            "move_vocab_size": env.move_vocab_size,
            "roster": env.roster,
            "monster_vocab": env.info.get("monster_vocab"),
            "move_vocab": env.info.get("move_vocab"),
            "num_samples": N,
            "finished_games": finished_games,
            "elapsed_s": round(time.perf_counter() - t0, 2),
        }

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
        np.savez_compressed(out_path, **save_kwargs)
        size_mb = out_path.stat().st_size / (1024 * 1024)
        print(
            f"[collect] Done! Saved {N:,} samples ({finished_games} games, {size_mb:.1f} MB) -> {out_path}",
            flush=True,
        )


if __name__ == "__main__":
    main()
