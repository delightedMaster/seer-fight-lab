"""Resumable V8-R1 MCTS-First Flywheel & Multi-Head Training Pipeline (`rl/run_v8_r1_flywheel.py`).

Designed for parallel two-machine execution (e.g. C70 running `--mode sports` and Q8 running `--mode wild`):
  Stage 1: Real King-tier Blunder Replay (`replay_blunder_flywheel.py`, policy-only vw=0.0)
  Stage 2: KataGo PCR Deep-MCTS Alpha Flywheel (`collect_alpha_flywheel.py`, W=6, sims=1200, d=7, PCR=0.25, 160k samples)
  Stage 3: V8 5-Head BC Training (`train_bc.py --v8-heads --surprise-weight 0.5 --anchor-kl 0.12`)
  Stage 4: Out-of-Sample L0 MCTS-Readiness Probe (`eval_mcts_probe.py`) comparing V8-R1 vs R7 Champion.

Every stage checks its output file before running, so interrupted runs resume cleanly from the last stage.
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
FLYWHEEL_V7_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"
V8_ROOT = RL_DIR / "checkpoints_v8"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[v8-r1 {ts()}] {msg}", flush=True)


def run_cmd(cmd: list[str], log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log(f"RUN: {' '.join(cmd)} -> {log_file.name}")
    t0 = time.time()
    env = dict(os.environ)
    env["KMP_DUPLICATE_LIB_OK"] = "TRUE"
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    with log_file.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
        lf.flush()
        proc = subprocess.run(cmd, cwd=str(RL_DIR), env=env, stdout=lf, stderr=subprocess.STDOUT)
    dt = (time.time() - t0) / 60.0
    log(f"DONE {log_file.name} rc={proc.returncode} elapsed={dt:.1f}m")
    if proc.returncode != 0:
        raise RuntimeError(f"Stage failed (rc={proc.returncode}): {' '.join(cmd)} (see {log_file})")


def pick_real_data_file(filename: str) -> Path | None:
    for cand in (
        FLYWHEEL_V7_ROOT / "real_data_r8_king" / filename,
        FLYWHEEL_V7_ROOT / "real_data_r7_king" / filename,
        FLYWHEEL_V7_ROOT / "real_data_r7" / filename,
    ):
        if cand.exists():
            return cand
    return None


def main() -> None:
    p = argparse.ArgumentParser(description="Run V8-R1 MCTS-First PCR Flywheel + 5-Head BC Pipeline")
    p.add_argument("--mode", type=str, required=True, choices=["sports", "wild"])
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--base-ckpt", type=str, default="", help="Override R7 champion base checkpoint")
    p.add_argument("--out-dir", type=str, default="", help="Override output directory (default: checkpoints_v8/r1_<mode>)")
    p.add_argument("--workers", type=int, default=20, help="Node search workers (C70: 22-24, Q8: 14-16)")
    p.add_argument("--envs-per-worker", type=int, default=2)
    p.add_argument("--target-samples", type=int, default=160000, help="Total PCR flywheel samples")
    p.add_argument("--save-every", type=int, default=25000)
    p.add_argument("--num-worlds", type=int, default=6)
    p.add_argument("--simulations", type=int, default=1200)
    p.add_argument("--max-depth", type=int, default=7)
    p.add_argument("--pcr-full-prob", type=float, default=0.25)
    p.add_argument("--pcr-fast-sims", type=int, default=48)
    p.add_argument("--pcr-fast-worlds", type=int, default=2)
    p.add_argument("--pcr-fast-depth", type=int, default=4)
    p.add_argument("--replays-per-seed", type=int, default=4)
    p.add_argument("--blunder-cap", type=int, default=15000)
    p.add_argument("--real-teams-rate", type=float, default=0.25)
    p.add_argument("--bc-lr", type=float, default=1.5e-4)
    p.add_argument("--bc-epochs", type=int, default=24)
    p.add_argument("--anchor-kl", type=float, default=0.12)
    p.add_argument("--surprise-weight", type=float, default=0.50)
    p.add_argument("--seed", type=int, default=20261225)
    p.add_argument(
        "--extra-pcr-data",
        type=str,
        nargs="*",
        default=[],
        help="Optional pre-collected PCR .npz shard(s) to merge into Stage 3 train_bc alongside Stage 2 output",
    )
    p.add_argument(
        "--pcr-filename",
        type=str,
        default="",
        help="Optional override filename for Stage 2 PCR .npz inside out_dir",
    )
    args = p.parse_args()

    mode = args.mode
    base_ckpt = Path(args.base_ckpt) if args.base_ckpt else (V6_ROOT / mode / "champion_6v6.pt")
    profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    out_dir = Path(args.out_dir) if args.out_dir else (V8_ROOT / f"r1_{mode}")
    out_dir.mkdir(parents=True, exist_ok=True)

    for req in (base_ckpt, profile):
        if not req.exists():
            raise FileNotFoundError(f"[{mode}] Missing required input: {req}")

    real_teams = pick_real_data_file(f"real_teams_{mode}.json")
    blunder_seeds = pick_real_data_file(f"blunder_seeds_{mode}.json")
    sparring_rate = 0.50 if mode == "sports" else 0.55

    blunder_npz = out_dir / f"blunder_replay_v8_r1_{mode}.npz"
    pcr_npz = out_dir / (args.pcr_filename if args.pcr_filename else f"flywheel_v8_r1_{mode}_pcr.npz")
    extra_pcr_paths = [Path(x) for x in (args.extra_pcr_data or []) if str(x).strip()]
    v8_ckpt = out_dir / f"v8_r1_{mode}_bc_6v6.pt"
    l0_json = out_dir / f"l0_probe_v8_r1_{mode}.json"
    summary_json = out_dir / f"v8_r1_{mode}_summary.json"

    log(
        f"================ START V8-R1 [{mode.upper()}] ================\n"
        f"  base_ckpt     = {base_ckpt}\n"
        f"  build_profile = {profile}\n"
        f"  real_teams    = {real_teams}\n"
        f"  blunder_seeds = {blunder_seeds}\n"
        f"  out_dir       = {out_dir}\n"
        f"  workers       = {args.workers} x {args.envs_per_worker} | "
        f"PCR(p={args.pcr_full_prob}, full=W{args.num_worlds}/s{args.simulations}/d{args.max_depth}, "
        f"fast=W{args.pcr_fast_worlds}/s{args.pcr_fast_sims}/d{args.pcr_fast_depth}) | target={args.target_samples:,}"
    )

    t_all = time.time()

    # Stage 1: Real King-tier Blunder Replay (policy-only, vw=0.0)
    if blunder_seeds is not None and not blunder_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(blunder_seeds),
                "--ckpt", str(base_ckpt),
                "--search-preset", "mcts_deep",
                "--opp-preset", "mcts_fast",
                "--prior-temp", "2.0",
                "--label-temp", "0.05",
                "--label-prior-weight", "0.40",
                "--replays-per-seed", str(args.replays_per_seed),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--rule-mode", mode,
                "--build-mode", "resist_only",
                "--build-profile", str(profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--seed", str(args.seed + 11),
                "--out", str(blunder_npz),
            ],
            out_dir / "01_blunder_replay.log",
        )
    else:
        log(f"Stage 1 skipped (blunder_npz exists={blunder_npz.exists()}, seeds={blunder_seeds})")

    # Stage 2: KataGo PCR Deep-MCTS Alpha Flywheel
    if not pcr_npz.exists():
        collect_cmd = [
            args.python_exe, "-u", "collect_alpha_flywheel.py",
            "--ckpt", str(base_ckpt),
            "--search-preset", "mcts_deep",
            "--num-worlds", str(args.num_worlds),
            "--simulations", str(args.simulations),
            "--max-depth", str(args.max_depth),
            "--prior-temp", "2.0",
            "--label-temp", "0.05",
            "--label-prior-weight", "0.40",
            "--pcr-full-prob", f"{args.pcr_full_prob}",
            "--pcr-fast-sims", str(args.pcr_fast_sims),
            "--pcr-fast-worlds", str(args.pcr_fast_worlds),
            "--pcr-fast-depth", str(args.pcr_fast_depth),
            "--target-samples", str(args.target_samples),
            "--save-every", str(args.save_every),
            "--workers", str(args.workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--team-size", "6",
            "--rule-mode", mode,
            "--build-mode", "resist_only",
            "--build-profile", str(profile),
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", f"{sparring_rate}",
            "--sparring-max", "2",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--seed", str(args.seed + 22),
            "--out", str(pcr_npz),
        ]
        if real_teams is not None and args.real_teams_rate > 0.0:
            collect_cmd += ["--real-teams-file", str(real_teams), "--real-teams-rate", f"{args.real_teams_rate}"]
        run_cmd(collect_cmd, out_dir / "02_pcr_collect.log")
    else:
        log(f"Stage 2 skipped (pcr_npz already exists: {pcr_npz})")

    # Stage 3: V8 Multi-Head BC Training + KataGo PSW + Inline L0 Probe
    if not v8_ckpt.exists():
        data_args = [str(p) for p in extra_pcr_paths if p.exists()] + [str(pcr_npz)]
        if args.blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{args.blunder_cap}")
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(base_ckpt),
                "--out", str(v8_ckpt),
                "--v8-heads",
                "--wdl-draw-width", "0.15",
                "--wdl-ce-coef", "1.0",
                "--margin-coef", "0.15",
                "--unc-coef", "0.10",
                "--mlh-coef", "0.10",
                "--q-aux-coef", "0.25",
                "--surprise-weight", f"{args.surprise_weight}",
                "--epochs", str(args.bc_epochs),
                "--warmup-epochs", "2",
                "--early-stop-patience", "6",
                "--batch-size", "512",
                "--lr", f"{args.bc_lr}",
                "--weight-decay", "1e-2",
                "--dropout", "0.10",
                "--save-dropout", "0.0",
                "--label-smoothing", "0.0",
                "--target-temp", "1.0",
                "--ent-bonus", "0.0",
                "--obs-noise", "0.01",
                "--vf-coef", "0.8",
                "--value-blend", "0.50",
                "--confidence-weight-alpha", "0.5",
                "--anchor-kl", f"{args.anchor_kl}",
                "--symmetric-value-only",
                "--seed", str(args.seed + 33),
            ],
            out_dir / "03_v8_train_bc.log",
        )
    else:
        log(f"Stage 3 skipped (v8_ckpt already exists: {v8_ckpt})")

    # Stage 4: Strictly Out-of-Sample L0 MCTS-Readiness Probe
    oos_cand = (
        FLYWHEEL_V7_ROOT / "sports_r7_kl" / "flywheel_r7_kl_sports_mcts.npz"
        if mode == "sports"
        else FLYWHEEL_V7_ROOT / "wild_r7_king" / "flywheel_r7_king_wild_mcts.npz"
    )
    probe_data = oos_cand if oos_cand.exists() else pcr_npz
    run_cmd(
        [
            args.python_exe, "-u", "eval_mcts_probe.py",
            "--data", str(probe_data),
            "--max-samples", "20000",
            "--ckpt", f"r7_base={base_ckpt}",
            "--ckpt", f"v8_r1={v8_ckpt}",
            "--out", str(l0_json),
        ],
        out_dir / "04_l0_probe.log",
    )

    summary: dict[str, Any] = {
        "mode": mode,
        "finished_at": ts(),
        "elapsed_min": round((time.time() - t_all) / 60.0, 1),
        "base_ckpt": str(base_ckpt),
        "v8_ckpt": str(v8_ckpt),
        "pcr_npz": str(pcr_npz),
        "blunder_npz": str(blunder_npz) if blunder_npz.exists() else None,
        "l0_probe_data": str(probe_data),
        "l0_probe_json": str(l0_json),
    }
    if l0_json.exists():
        summary["l0_results"] = json.loads(l0_json.read_text(encoding="utf-8"))
    summary_json.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"================ DONE V8-R1 [{mode.upper()}] in {summary['elapsed_min']}m -> {v8_ckpt} ================")


if __name__ == "__main__":
    main()
