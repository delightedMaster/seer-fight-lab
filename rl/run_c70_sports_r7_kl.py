"""C70 Sports R7 Clean KL-Anchored Flywheel Runner (`sports_r7_kl`).

Re-runs the Sports R7 flywheel from `u0800` (`champion_annealed_6v6.pt`) using
the principled KL-regularized MCTS label recipe validated on Wild (`60.16%`
deep-MCTS RR):
  - Tree search: `prior_temp=2.0`, `W=3`, `sims=256`
  - BC labels:   `label_temp=0.05`, `label_prior_weight=0.40` (saves `root_q` + `raw_probs`)
  - BC distil:   light `--anchor-kl 0.15`, `--confidence-weight-alpha 0.5`, `--target-temp 1.0`
  - Final eval:  2048g Pure-NN H2H vs `u0800` & `rk10`, 256g Teacher4 Gate, AND
                 4-way `mcts_deep` (`W=3, sims=432, depth=6, pt=2.0`, 64g mirrored/pair)
                 directly comparing `r6_bc`, `u0800`, `rk10` (rescued), and `r7_kl` (clean).

Runs into isolated directory `checkpoints_v7_flywheel/sports_r7_kl/` without touching
`sports_r7_king` or `r6_bc_halving_sports`.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from run_c70_dual_halving_then_r7 import compute_teacher4

FLYWHEEL_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[c70-sports-r7-kl {ts()}] {msg}", flush=True)


def run_cmd(cmd: list[str], log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log(f"RUN: {' '.join(cmd)} -> {log_file.name}")
    t0 = time.time()
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    with log_file.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
        lf.flush()
        proc = subprocess.run(cmd, cwd=str(RL_DIR), env=env, stdout=lf, stderr=subprocess.STDOUT)
    dt = (time.time() - t0) / 60.0
    log(f"DONE {log_file.name} rc={proc.returncode} elapsed={dt:.1f}m")
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed (rc={proc.returncode}): {' '.join(cmd)} (see {log_file})")


def main() -> None:
    p = argparse.ArgumentParser(description="C70 Sports R7 clean KL-anchored flywheel vs rescued rk10")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--workers", type=int, default=40)
    p.add_argument("--deep-workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--target-samples", type=int, default=100000)
    p.add_argument("--blunder-cap", type=int, default=12000)
    p.add_argument("--real-rate", type=float, default=0.30)
    p.add_argument("--replays-per-seed", type=int, default=6)
    p.add_argument("--prior-temp", type=float, default=2.0)
    p.add_argument("--label-temp", type=float, default=0.05)
    p.add_argument("--label-prior-weight", type=float, default=0.40)
    p.add_argument("--anchor-kl", type=float, default=0.15)
    p.add_argument("--confidence-weight-alpha", type=float, default=0.5)
    p.add_argument("--bc-lr", type=float, default=4.0e-5)
    p.add_argument("--deep-mcts-pairs", type=int, default=32, help="Mirrored pairs per matchup (games = 2*pairs)")
    args = p.parse_args()

    out_dir = FLYWHEEL_ROOT / "sports_r7_kl"
    out_dir.mkdir(parents=True, exist_ok=True)

    r6_bc = FLYWHEEL_ROOT / "sports_r6" / "flywheel_r6_sports_bc_6v6.pt"
    u0800 = FLYWHEEL_ROOT / "r6_bc_halving_sports" / "champion_annealed_6v6.pt"
    rk10 = FLYWHEEL_ROOT / "sports_r7_king" / "bc_rescue" / "rk_t020_kl10.pt"
    profile = V6_ROOT / "sports" / "build_profile_sports.json"
    real_dir = FLYWHEEL_ROOT / "real_data_r7_king"
    real_teams = real_dir / "real_teams_sports.json"
    blunder_seeds = real_dir / "blunder_seeds_sports.json"

    for req in (r6_bc, u0800, rk10, profile, real_teams, blunder_seeds):
        if not req.exists():
            raise FileNotFoundError(f"Missing required input: {req}")

    blunder_npz = out_dir / "blunder_replay_sports_r7_kl.npz"
    fw_npz = out_dir / "flywheel_r7_kl_sports_mcts.npz"
    fw_bc = out_dir / "flywheel_r7_kl_sports_bc_6v6.pt"
    rr_out = out_dir / "sports_r7_kl_rr_2048g.json"
    gate_out = out_dir / "sports_r7_kl_gate_256g.json"
    deep_out = out_dir / f"deep_mcts_gauntlet_{args.deep_mcts_pairs * 2}g.json"

    log(
        f"START sports_r7_kl | workers={args.workers}x{args.envs_per_worker} | "
        f"pt={args.prior_temp} label_temp={args.label_temp} label_prior_w={args.label_prior_weight} anchor_kl={args.anchor_kl}"
    )

    # 1. Blunder replay (King-tier seeds, KL-anchored labels)
    if not blunder_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(blunder_seeds),
                "--ckpt", str(u0800),
                "--search-preset", "mcts",
                "--opp-preset", "mcts_fast",
                "--prior-temp", f"{args.prior_temp}",
                "--label-temp", f"{args.label_temp}",
                "--label-prior-weight", f"{args.label_prior_weight}",
                "--replays-per-seed", str(args.replays_per_seed),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--rule-mode", "sports",
                "--build-mode", "resist_only",
                "--build-profile", str(profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--out", str(blunder_npz),
            ],
            out_dir / "01_blunder.log",
        )

    # 2. 100k Alpha flywheel collection (W=3, sims=256, KL-anchored labels + root_q/raw_probs)
    if not fw_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "collect_alpha_flywheel.py",
                "--ckpt", str(u0800),
                "--search-preset", "mcts_fast",
                "--num-worlds", "3",
                "--simulations", "256",
                "--prior-temp", f"{args.prior_temp}",
                "--label-temp", f"{args.label_temp}",
                "--label-prior-weight", f"{args.label_prior_weight}",
                "--target-samples", str(args.target_samples),
                "--save-every", "25000",
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "resist_only",
                "--build-profile", str(profile),
                "--pool-mode", "core_vs_sparring",
                "--sparring-rate", "0.50",
                "--sparring-max", "2",
                "--real-teams-file", str(real_teams),
                "--real-teams-rate", f"{args.real_rate}",
                "--selfplay-frac", "0.70",
                "--pure-frac", "0.20",
                "--explore-turns", "6",
                "--explore-temp", "1.0",
                "--sample-prob", "0.10",
                "--nn-batch-size", "1024",
                "--out", str(fw_npz),
            ],
            out_dir / "02_collect.log",
        )

    # 3. Clean BC distillation (light anchor_kl=0.15)
    if not fw_bc.exists():
        data_args = [str(fw_npz)]
        if args.blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{args.blunder_cap}")
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(u0800),
                "--out", str(fw_bc),
                "--epochs", "24",
                "--warmup-epochs", "2",
                "--early-stop-patience", "6",
                "--batch-size", "512",
                "--lr", f"{args.bc_lr}",
                "--weight-decay", "1e-2",
                "--dropout", "0.05",
                "--save-dropout", "0.0",
                "--label-smoothing", "0.0",
                "--target-temp", "1.0",
                "--ent-bonus", "0.0",
                "--obs-noise", "0.01",
                "--vf-coef", "0.8",
                "--value-blend", "0.55",
                "--confidence-weight-alpha", f"{args.confidence_weight_alpha}",
                "--anchor-kl", f"{args.anchor_kl}",
                "--symmetric-value-only",
            ],
            out_dir / "03_bc.log",
        )

    # 4. Pure-NN 2048g 3-way RR (u0800 vs rk10 vs r7_kl) + 256g Teacher4 gate
    if not rr_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_milestones.py",
                "--rule-mode", "sports",
                "--anchors", "",
                "--milestones", "",
                "--extra-ckpt", f"u0800={u0800}",
                "--extra-ckpt", f"rk10={rk10}",
                "--extra-ckpt", f"r7_kl={fw_bc}",
                "--games", "2048",
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(rr_out),
            ],
            out_dir / "04_rr.log",
        )

    if not gate_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                "--rule-mode", "sports",
                "--candidates", "r7_kl,rk10",
                "--extra-ckpt", f"r7_kl={fw_bc}",
                "--extra-ckpt", f"rk10={rk10}",
                "--games", "256",
                "--sparring-games", "256",
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(gate_out),
            ],
            out_dir / "05_gate.log",
        )

    # 5. Live-realistic mcts_deep Gauntlet (r7_kl vs rk10, u0800, r6_bc)
    if not deep_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "bench_deep_mcts_rr.py",
                "--rule-mode", "sports",
                "--build-profile", str(profile),
                "--ckpt", f"r7_kl={fw_bc}",
                "--ckpt", f"rk10={rk10}",
                "--ckpt", f"u0800={u0800}",
                "--ckpt", f"r6_bc={r6_bc}",
                "--challenger", "r7_kl",
                "--preset", "mcts_deep",
                "--prior-temp", f"{args.prior_temp}",
                "--pairs", str(args.deep_mcts_pairs),
                "--workers", str(args.deep_workers),
                "--envs-per-worker", "2",
                "--out", str(deep_out),
            ],
            out_dir / "06_deep_mcts_gauntlet.log",
        )

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    deep_data = json.loads(deep_out.read_text(encoding="utf-8"))
    summary: dict[str, Any] = {
        "finished_at": ts(),
        "mode": "sports",
        "prior_temp": args.prior_temp,
        "label_temp": args.label_temp,
        "label_prior_weight": args.label_prior_weight,
        "anchor_kl": args.anchor_kl,
        "pure_nn_vs_u0800": float(rr_data["matrix"]["r7_kl"]["u0800"]["score"]),
        "pure_nn_vs_rk10": float(rr_data["matrix"]["r7_kl"]["rk10"]["score"]),
        "r7_kl_teacher4": compute_teacher4(gate_data, "r7_kl"),
        "rk10_teacher4": compute_teacher4(gate_data, "rk10"),
        "deep_mcts_vs_rk10": float(deep_data["matrix"]["r7_kl"]["rk10"]),
        "deep_mcts_vs_u0800": float(deep_data["matrix"]["r7_kl"]["u0800"]),
        "deep_mcts_vs_r6_bc": float(deep_data["matrix"]["r7_kl"]["r6_bc"]),
        "deep_mcts_ranking": deep_data["ranking"],
        "r7_kl_bc": str(fw_bc),
        "fw_npz": str(fw_npz),
        "blunder_npz": str(blunder_npz),
        "rr_json": str(rr_out),
        "gate_json": str(gate_out),
        "deep_mcts_json": str(deep_out),
    }
    sum_path = out_dir / "sports_r7_kl_summary.json"
    sum_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(
        f"ALL_DONE | PureNN vs_u0800={summary['pure_nn_vs_u0800']*100:.2f}% vs_rk10={summary['pure_nn_vs_rk10']*100:.2f}% "
        f"T4={summary['r7_kl_teacher4']*100:.2f}% (rk10={summary['rk10_teacher4']*100:.2f}%) | "
        f"DeepMCTS vs_rk10={summary['deep_mcts_vs_rk10']*100:.2f}% vs_u0800={summary['deep_mcts_vs_u0800']*100:.2f}% -> {sum_path}"
    )


if __name__ == "__main__":
    main()
