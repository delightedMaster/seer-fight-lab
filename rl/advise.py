"""Instant move & switch advisor using exported ONNX (CPU <5ms) for 1v1 through 6v6."""
from __future__ import annotations

import argparse
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

from env import SeerVecEnv


def softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - np.max(x))
    return e / e.sum()


def main() -> None:
    p = argparse.ArgumentParser(description="Seer 1v1-6v6 RL move/switch advisor (ONNX)")
    p.add_argument("--onnx", type=str, default="checkpoints/policy_6v6.onnx")
    p.add_argument("--a", type=str, default="柯尔霍德", help="Side A monster(s), comma-separated for team mode")
    p.add_argument("--b", type=str, default="伽玛星魂", help="Side B monster(s), comma-separated for team mode")
    args = p.parse_args()

    onnx_path = Path(args.onnx)
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    names_a = [s.strip() for s in args.a.split(",") if s.strip()]
    names_b = [s.strip() for s in args.b.split(",") if s.strip()]
    team_size = max(len(names_a), len(names_b))

    with SeerVecEnv(num_workers=1, envs_per_worker=1, team_size=team_size) as env:
        def find_idx(query: str) -> int:
            for r in env.roster:
                if str(r["id"]) == query or query in r["name"]:
                    return int(r["idx"])
            raise ValueError(f"Monster '{query}' not in READY roster: {[r['name'] for r in env.roster]}")

        idx_a = [find_idx(q) for q in names_a]
        idx_b = [find_idx(q) for q in names_b]
        if team_size > 1:
            if len(idx_a) != team_size or len(idx_b) != team_size:
                raise ValueError(f"Team sizes must match ({len(idx_a)} vs {len(idx_b)})")
            obs0, _ = env.reset(teams=[[idx_a, idx_b]], seeds=[2026])
        else:
            obs0, _ = env.reset(pairs=[[idx_a[0], idx_b[0]]], seeds=[2026])
        desc = env.describe_env(0, 0)

        t0 = time.perf_counter()
        feed = {
            "global_feat": obs0.global_feat,
            "fighters": obs0.fighters,
            "fighter_ids": obs0.fighter_ids,
            "actions": obs0.actions,
            "move_ids": obs0.move_ids,
            "mask": obs0.mask,
        }
        input_names = {inp.name for inp in sess.get_inputs()}
        if "history" in input_names and obs0.history is not None:
            feed["history"] = obs0.history
        if "history_ids" in input_names and obs0.history_ids is not None:
            feed["history_ids"] = obs0.history_ids
        logits, value = sess.run(None, feed)
        ms = (time.perf_counter() - t0) * 1000
        probs = softmax(logits[0])
        val = float(value[0])
        win_prob = np.clip((val + 1.0) / 2.0, 0.0, 1.0)

        fa, fb = desc["fighters"]
        mode_str = f"{team_size}v{team_size}"
        print(f"=== [{mode_str}] 对位建议：{fa['name']} vs {fb['name']}（ONNX 推理耗时 {ms:.2f} ms）===")
        if fa.get("team"):
            print("  我方队伍:", " / ".join(f"{'*' if m['slot']==fa['active'] else ''}{m['name']}" for m in fa["team"]))
            print("  敌方队伍:", " / ".join(f"{'*' if m['slot']==fb['active'] else ''}{m['name']}" for m in fb["team"]))
        print(f"当前局面估值 V={val:+.3f}（预计胜率 {win_prob*100:.1f}%）")
        labels = fa["actionLabels"]
        ranked = sorted(range(len(labels)), key=lambda i: probs[i], reverse=True)
        for i in ranked:
            if not obs0.mask[0, i]:
                continue
            print(f"  {probs[i]*100:5.1f}%  {labels[i]}")


if __name__ == "__main__":
    main()
