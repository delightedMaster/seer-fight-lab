"""Parallel 6v6 DAgger (Dataset Aggregation) Collector.

Executes the current student neural network (`bc_6v6.pt`) across a diverse 6v6 opponent mix:
  - 35% student vs student    (BOTH sides labeled by 2-ply Nash teacher -> 2x samples/step)
  - 30% student vs teacher    (BOTH sides labeled by 2-ply Nash teacher -> 2x samples/step)
  - 20% student vs heuristic  (student side labeled by teacher -> fixes heuristic blind spots)
  - 15% student vs peak_script (student side labeled by teacher -> fixes script-combo counters)

At every state visited by the student, Node workers query `getTeacherPolicy` (2-ply Nash)
to record the exact optimal soft policy & value label, while executing the student action
(with probability `1 - dagger_beta`) or teacher override (with probability `dagger_beta`).

Supports periodic atomic `.npz` checkpointing (`--save-every`) so long detached runs
never lose collected samples.
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch

from env import ObsBatch, SeerVecEnv
from model import SeerEntityTransformer, load_checkpoint, load_state_dict_compat


def _extract_root_q_array(search_res: dict | None, num_actions: int) -> np.ndarray | None:
    """Extract dense `[num_actions]` float32 root Q-values (`NaN` for unexpanded actions)."""
    if not search_res:
        return None
    q_map = search_res.get("q_values")
    if not isinstance(q_map, dict) or not q_map:
        return None
    arr = np.full((num_actions,), np.nan, dtype=np.float32)
    for k_str, q_val in q_map.items():
        try:
            idx = int(k_str)
            if 0 <= idx < num_actions:
                arr[idx] = float(q_val)
        except (TypeError, ValueError):
            continue
    return arr


def _append_step(
    ep_buf: list[dict],
    obs: ObsBatch,
    k: int,
    pol: np.ndarray | list[float] | None,
    val: float,
    value_weight: float = 1.0,
    *,
    policy_weight: float = 1.0,
    step_turn: int | None = None,
    raw_probs: np.ndarray | list[float] | None = None,
    root_q: np.ndarray | None = None,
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
        "value_weight": float(value_weight),
        "policy_weight": float(policy_weight),
    }
    if step_turn is not None:
        item_rec["_step_turn"] = int(step_turn)
    if obs.history is not None and obs.history_ids is not None:
        item_rec["history"] = obs.history[k].astype(np.float16)
        item_rec["history_ids"] = obs.history_ids[k].astype(np.int16)
    if raw_probs is not None:
        rp = np.asarray(raw_probs, dtype=np.float32)
        if rp.shape == p_arr.shape:
            item_rec["raw_probs"] = rp.astype(np.float16)
    if root_q is not None:
        rq = np.asarray(root_q, dtype=np.float32)
        if rq.shape == p_arr.shape:
            item_rec["root_q"] = rq.astype(np.float16)
    ep_buf.append(item_rec)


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
        value_weight=np.asarray([x.get("value_weight", 1.0) for x in collected], dtype=np.float32),
        policy_weight=np.asarray([x.get("policy_weight", 1.0) for x in collected], dtype=np.float32),
        episode_id=np.asarray([x["episode_id"] for x in collected], dtype=np.int32),
        meta_json=np.asarray(json.dumps(meta, ensure_ascii=False)),
    )
    if collected and "history" in collected[0]:
        save_kwargs["history"] = np.stack([x["history"] for x in collected], axis=0)
        save_kwargs["history_ids"] = np.stack([x["history_ids"] for x in collected], axis=0)
    if collected and all(("raw_probs" in x and "root_q" in x) for x in collected):
        save_kwargs["raw_probs"] = np.stack([x["raw_probs"] for x in collected], axis=0)
        save_kwargs["root_q"] = np.stack([x["root_q"] for x in collected], axis=0)
    if collected and all(("moves_left" in x and "alive_margin" in x) for x in collected):
        save_kwargs["moves_left"] = np.asarray([x["moves_left"] for x in collected], dtype=np.float32)
        save_kwargs["alive_margin"] = np.asarray([x["alive_margin"] for x in collected], dtype=np.float32)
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


def _load_compat_student(
    ckpt_path: Path,
    env_dims: dict,
    device: torch.device,
    env_info: dict | None = None,
) -> SeerEntityTransformer:
    src_model, src_meta = load_checkpoint(ckpt_path, device)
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
        model = SeerEntityTransformer(**cfg).to(device)
        load_state_dict_compat(model, src_model.state_dict(), src_meta=src_meta, dst_meta=env_info)
        model.eval()
        return model
    src_model.eval()
    return src_model


@torch.no_grad()
def _pick_student_actions(
    model: SeerEntityTransformer,
    obs: ObsBatch,
    device: torch.device,
    sample_prob: float,
    rng: np.random.Generator,
) -> np.ndarray:
    det_act, _, _, probs = model.act(obs, device, deterministic=True)
    acts = det_act.cpu().numpy().copy()
    if sample_prob > 0.0:
        sto_mask = rng.random(len(acts)) < sample_prob
        if sto_mask.any():
            p_np = probs.cpu().numpy()
            for idx in np.nonzero(sto_mask)[0]:
                p = p_np[idx]
                p = np.maximum(p, 0.0)
                s = float(p.sum())
                if s > 1e-8:
                    acts[idx] = int(rng.choice(len(p), p=p / s))
    return acts


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--student-ckpt", type=str, default="checkpoints_30p_6v6_sports/bc_6v6.pt")
    p.add_argument("--target-samples", type=int, default=80000, help="Target DAgger decision samples")
    p.add_argument("--save-every", type=int, default=20000, help="Periodic atomic save interval")
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--team-size", type=int, default=6)
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="checkpoints_30p_6v6_sports/build_profile_final.json")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring roles")
    p.add_argument("--sparring-rate", type=float, default=0.0, help="Side-B sparring injection rate on non-S-vs-S envs (0=pure core)")
    p.add_argument("--sparring-max", type=int, default=2, help="Max sparring monsters injected per opponent team")
    p.add_argument("--dagger-beta", type=float, default=0.20, help="Prob of teacher action override during rollout")
    p.add_argument("--student-sample-prob", type=float, default=0.20, help="Prob of stochastic student move for exploration")
    p.add_argument("--seed", type=int, default=20261208)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="checkpoints_30p_6v6_sports/dagger_r1_6v6.npz")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    rng = np.random.default_rng(args.seed)
    profile_arg = args.build_profile if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists()) else None
    out_path = Path(args.out)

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
        binary=True,
    ) as env:
        student = _load_compat_student(Path(args.student_ckpt), env.dims, device, env_info=env.info)
        B = env.num_envs
        # Mix: 35% S-vs-S (always pure Core vs Core, 2x), 30% S-vs-T, 20% S-vs-Heur, 15% S-vs-Peak
        n_ss = int(B * 0.35)
        n_st = int(B * 0.65)
        n_sh = int(B * 0.85)
        use_dual_sparring = (
            args.pool_mode == "core_vs_sparring"
            and args.sparring_rate > 0.0
            and len(env.sparring_indices) > 0
        )
        label0 = [True] * B
        if use_dual_sparring:
            # Never record Side B piloting sparring pets; keep S-vs-S strictly Core vs Core (rate=0.0)
            label1 = [i < n_ss for i in range(B)]
            env_rates = [0.0 if i < n_ss else float(args.sparring_rate) for i in range(B)]
            env.set_pool_config(
                env_sparring_rates=env_rates,
                pool_mode=args.pool_mode,
                sparring_max=args.sparring_max,
            )
        else:
            label1 = [i < n_st for i in range(B)]
            env_rates = [0.0] * B
        bot1_template = [
            "teacher" if (n_ss <= i < n_st) else ("heuristic" if (n_st <= i < n_sh) else "peak_script")
            for i in range(B)
        ]

        spar_info = (
            f"pool={args.pool_mode} (core={len(env.core_indices)}, sparring={len(env.sparring_indices)}, "
            f"rate={args.sparring_rate:.2f}, max={args.sparring_max}, spar_envs={sum(1 for r in env_rates if r > 0)}/{B})"
        )
        print(
            f"[dagger] PID={os.getpid()} | student={args.student_ckpt} on {device} | "
            f"envs={B} ({args.workers}w x {args.envs_per_worker}e, binary=True) | "
            f"mix: {n_ss} S-vs-S, {n_st - n_ss} S-vs-T, {n_sh - n_st} S-vs-Heur, {B - n_sh} S-vs-Peak | "
            f"{spar_info} | beta={args.dagger_beta} | target={args.target_samples:,} -> {out_path}",
            flush=True,
        )

        obs0, obs1 = env.reset()
        ep_buf0: list[list[dict]] = [[] for _ in range(B)]
        ep_buf1: list[list[dict]] = [[] for _ in range(B)]

        collected: list[dict] = []
        finished_games = 0
        wins_a = draws = losses_a = 0
        agree_cnt = total_labeled0 = 0
        next_save_at = args.save_every
        t0 = time.perf_counter()
        last_log_t = t0

        def build_meta(num_samples: int) -> dict:
            return {
                "mode": "dagger",
                "student_ckpt": str(args.student_ckpt),
                "dagger_beta": args.dagger_beta,
                "student_sample_prob": args.student_sample_prob,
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
                "student_teacher_agree": round(agree_cnt / max(1, total_labeled0), 4),
                "elapsed_s": round(time.perf_counter() - t0, 2),
            }

        while len(collected) < args.target_samples:
            act0 = _pick_student_actions(student, obs0, device, args.student_sample_prob, rng)
            # For envs [0..n_ss), side 1 is ALSO student; for envs [n_ss..B), side 1 is bot1_template
            # Since step_collect takes either actions1 OR bot1 per worker, run student actions for side 1 on [0..n_ss)
            # by passing actions1=None only when n_ss==0; otherwise split cleanly:
            # Simpler & zero-overhead: pass bot1=bot1_template AND override actions1 only on workers? No, bridge.mjs
            # accepts actions1 as an array where `null` entries fall back to bot1[i]! Let's check:
            # In bridge.mjs: `actions1 ? actions1[i] : null` -> if actions1[i] is null, resolveWithPolicy uses bot1[i]!
            act1_student = _pick_student_actions(student, obs1.slice(0, n_ss), device, args.student_sample_prob, rng) if n_ss > 0 else np.empty(0, dtype=np.int64)
            # Pass actions1 only for [0..n_ss) and None for [n_ss..B) via bridge's per-slot null support!
            act1_mixed: list[int | None] = [int(act1_student[i]) if i < n_ss else None for i in range(B)]

            res = _step_dagger_mixed(
                env,
                actions0=act0,
                actions1_mixed=act1_mixed,
                bot1=bot1_template,
                label_teacher0=label0,
                label_teacher1=label1,
                dagger_beta=args.dagger_beta,
            )
            pol0 = res["pol0"]
            pol1 = res["pol1"]
            val0 = res["val0"]
            val1 = res["val1"]
            dones = res["dones"]
            outcomes = res["outcomes"]

            for k in range(B):
                if obs0.need_action[k] and pol0[k] is not None:
                    total_labeled0 += 1
                    if int(act0[k]) == int(np.argmax(pol0[k])):
                        agree_cnt += 1
                _append_step(ep_buf0[k], obs0, k, pol0[k], float(val0[k]))
                if label1[k]:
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

                    if label1[k]:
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
                ag = agree_cnt / max(1, total_labeled0) * 100.0
                print(
                    f"[dagger] samples={len(collected):6d}/{args.target_samples} ({sps:5.1f} s/s) | "
                    f"games={finished_games:4d} (S0: W{wins_a}/D{draws}/L{losses_a}) | "
                    f"agree={ag:4.1f}% | elapsed={dt:5.1f}s",
                    flush=True,
                )
                last_log_t = now

            if args.save_every > 0 and len(collected) >= next_save_at and len(collected) < args.target_samples:
                mb = _save_npz_atomic(out_path, collected, build_meta(len(collected)))
                print(f"[dagger] Checkpoint saved: {len(collected):,} samples ({mb:.1f} MB) -> {out_path}", flush=True)
                next_save_at += args.save_every

        collected = collected[: args.target_samples]
        mb = _save_npz_atomic(out_path, collected, build_meta(len(collected)))
        print(
            f"[dagger] DONE! Saved {len(collected):,} samples ({finished_games} games, {mb:.1f} MB, "
            f"agree={agree_cnt/max(1,total_labeled0)*100:.1f}%) -> {out_path}",
            flush=True,
        )


def _step_dagger_mixed(
    env: SeerVecEnv,
    actions0: np.ndarray,
    actions1_mixed: list[int | None],
    bot1: list[str],
    label_teacher0: list[bool],
    label_teacher1: list[bool],
    dagger_beta: float,
) -> dict:
    """Call bridge workers supporting per-env mixed actions1 (int for student-vs-student, None for bot1)."""
    from env import _OUTCOME_LUT, _align4, _unpack_obs_block_into

    a0_list = [int(x) for x in actions0]
    obs0 = ObsBatch.empty(env.num_envs, env.dims)
    obs1 = ObsBatch.empty(env.num_envs, env.dims)
    dones = np.empty((env.num_envs,), dtype=np.bool_)
    outcome_codes = np.empty((env.num_envs,), dtype=np.uint8)
    n_act = env.dims["num_actions"]
    pol0_arr = np.empty((env.num_envs, n_act), dtype=np.float32)
    pol1_arr = np.empty((env.num_envs, n_act), dtype=np.float32)
    has_pol0 = np.empty((env.num_envs,), dtype=np.bool_)
    has_pol1 = np.empty((env.num_envs,), dtype=np.bool_)
    val0 = np.empty((env.num_envs,), dtype=np.float32)
    val1 = np.empty((env.num_envs,), dtype=np.float32)
    act0 = np.empty((env.num_envs,), dtype=np.int64)
    act1 = np.empty((env.num_envs,), dtype=np.int64)

    def _run_bin(w_idx: int) -> None:
        s = w_idx * env.envs_per_worker
        e = s + env.envs_per_worker
        payload = {
            "cmd": "step_batch",
            "actions0": a0_list[s:e],
            "actions1": actions1_mixed[s:e],
            "bot1": bot1[s:e],
            "return_policies": True,
            "label_teacher0": label_teacher0[s:e],
            "label_teacher1": label_teacher1[s:e],
            "dagger_beta": float(dagger_beta),
            "shaping": 0.0,
            "auto_reset": True,
        }
        hdr, bin_buf = env.workers[w_idx].call_bin(payload)
        assert bin_buf is not None
        n = int(hdr["n"])
        mv = memoryview(bin_buf)
        off = _unpack_obs_block_into(mv, 0, n, env.dims, obs0, s)
        off = _unpack_obs_block_into(mv, off, n, env.dims, obs1, s)
        off += n * 8
        dones[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
        off += _align4(n)
        outcome_codes[s:e] = np.frombuffer(mv, dtype=np.uint8, count=n, offset=off)
        off += _align4(n)
        pol0_arr[s:e] = np.frombuffer(mv, dtype="<f4", count=n * n_act, offset=off).reshape(n, n_act)
        off += n * n_act * 4
        pol1_arr[s:e] = np.frombuffer(mv, dtype="<f4", count=n * n_act, offset=off).reshape(n, n_act)
        off += n * n_act * 4
        val0[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
        off += n * 4
        val1[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
        off += n * 4
        act0[s:e] = np.frombuffer(mv, dtype="<i4", count=n, offset=off)
        off += n * 4
        act1[s:e] = np.frombuffer(mv, dtype="<i4", count=n, offset=off)
        off += n * 4
        has_pol0[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
        off += _align4(n)
        has_pol1[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)

    list(env.pool.map(_run_bin, range(env.num_workers)))
    return {
        "obs0": obs0,
        "obs1": obs1,
        "dones": dones,
        "outcomes": [_OUTCOME_LUT[c] for c in outcome_codes.tolist()],
        "pol0": [pol0_arr[i] if has_pol0[i] else None for i in range(env.num_envs)],
        "pol1": [pol1_arr[i] if has_pol1[i] else None for i in range(env.num_envs)],
        "val0": val0,
        "val1": val1,
        "act0": act0,
        "act1": act1,
    }


if __name__ == "__main__":
    main()
