"""V9-Zero Pure Game-Theoretic Sports 6v6 Pipeline (`rl/run_v9_zero_sports.py`).

Zero human/teacher/bot priors from scratch:
  - Random initialization with V8 5-Head Entity Transformer (WDL 3-class value + aux heads)
  - Strictly live Fog-of-War (`--obs-mode live`) + zero-heuristic pure features (`--obs-style pure`:
    removes damage/KO/switch-score heuristics, keeps exact type-chart effectiveness & STAB +
    all lawful real-game plugin state channels)
  - 100% pure self-play (`--pure-selfplay`: ZERO static bots, ZERO teacher, ZERO shaping,
    ZERO human ladder/blunder data, equal full sports legal pool `--pool-mode all`, `--build-mode fixed`)
  - Training-only Privileged Critic (`--privileged-critic`) for low-variance GAE (zero inference leak)
  - Adaptive Target Entropy (`--target-ent`) so policy stays in the healthy mixed-Nash green zone

Stages (all resumable):
  Stage 0A : 6-pet full-team Lead-1v1 warmup (voluntary switch masked, first lead faint ends battle,
             max 15 rounds, target 3,000,000 games, ~2-3h, kl=0, target_ent=0.85)
  Stage 0B1: Full 6v6 Pure Self-Play Phase 1 (zero-KL free discovery, 2,500,000 games, target_ent=1.25)
  Stage 0B2: Full 6v6 Pure Self-Play Phase 2 (light R-NaD zero-sum reward transformation eta=0.03,
             moving anchor refresh every 60u, +2,500,000 games -> 5,000,000 total 6v6 games, target_ent=1.25)
  Stage 1  : (Optional `--with-flywheel`) Unpruned Pure-Nash MCTS Flywheel (`pure_nash`, topA/B=13,
             prior_weight=0, label_prior_weight=0, 100% symmetric Search vs Search, anchor_kl=0.02)
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
V9_ROOT = RL_DIR / "checkpoints_v9_zero"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[v9-zero {ts()}] {msg}", flush=True)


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


def read_ckpt_games(ckpt_path: Path) -> int:
    if not ckpt_path.exists():
        return 0
    import torch

    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = ck.get("meta") or {}
    return int(meta.get("total_games", 0) or 0)


def main() -> None:
    p = argparse.ArgumentParser(description="V9-Zero Pure Game-Theoretic Sports 6v6 Pipeline")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--out-dir", type=str, default=str(V9_ROOT / "sports"))
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-1v1", type=int, default=24)
    p.add_argument("--envs-6v6", type=int, default=22)
    p.add_argument("--lead1v1-games", type=int, default=3_000_000)
    p.add_argument("--lead1v1-max-rounds", type=int, default=15)
    p.add_argument("--stage1-6v6-games", type=int, default=2_500_000, help="Phase 1 (zero-KL) 6v6 games")
    p.add_argument("--total-6v6-games", type=int, default=5_000_000, help="Cumulative 6v6 games across Phase 1 + Phase 2 (R-NaD)")
    p.add_argument("--target-ent-1v1", type=float, default=0.85)
    p.add_argument("--target-ent-6v6", type=float, default=1.25)
    p.add_argument("--rnad-eta", type=float, default=0.03)
    p.add_argument("--rnad-refresh-every", type=int, default=60)
    p.add_argument("--with-flywheel", action="store_true", help="Also run Stage 2 unpruned pure-Nash MCTS flywheel after 5M 6v6 games")
    p.add_argument("--flywheel-samples", type=int, default=160_000)
    p.add_argument("--mcts-workers", type=int, default=22)
    args = p.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    s0a_dir = out_dir / "stage0a_lead1v1"
    s0b1_dir = out_dir / "stage0b1_6v6_zerokl"
    s0b2_dir = out_dir / "stage0b2_6v6_rnad"

    s0a_done = out_dir / "v9_zero_stage0a_lead1v1_6v6.pt"
    s0b1_done = out_dir / "v9_zero_stage0b1_6v6_2p5m.pt"
    s0b2_done = out_dir / "v9_zero_stage0b2_6v6_5m.pt"

    t_all = time.time()
    log(
        f"================ START V9-ZERO PURE GAME-THEORETIC SPORTS ================\n"
        f"  obs_mode=live | obs_style=pure | pool_mode=all | build_mode=fixed | bots=0 | shaping=0\n"
        f"  Stage 0A  : Lead-1v1 warmup ({args.lead1v1_games:,} games, target_ent={args.target_ent_1v1}, kl=0)\n"
        f"  Stage 0B-1: Full 6v6 zero-KL ({args.stage1_6v6_games:,} games, target_ent={args.target_ent_6v6}, kl=0)\n"
        f"  Stage 0B-2: Full 6v6 R-NaD (to {args.total_6v6_games:,} games, eta={args.rnad_eta}, refresh={args.rnad_refresh_every}u, target_ent={args.target_ent_6v6})\n"
        f"  out_dir   : {out_dir}"
    )

    # ------------------------------------------------------------------
    # Stage 0A: 6-pet full-team Lead-1v1 Warmup (From Scratch)
    # ------------------------------------------------------------------
    if not s0a_done.exists():
        resume_args = []
        s0a_latest = s0a_dir / "latest_6v6.pt"
        if s0a_latest.exists():
            resume_args = ["--resume", str(s0a_latest)]
            log(f"[Stage 0A] Resuming from {s0a_latest} (games={read_ckpt_games(s0a_latest):,})")
        run_cmd(
            [
                args.python_exe, "-u", "train.py",
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "fixed",
                "--obs-mode", "live",
                "--obs-style", "pure",
                "--pool-mode", "all",
                "--lead-1v1",
                "--lead-1v1-max-rounds", str(args.lead1v1_max_rounds),
                "--use-v8-heads",
                "--pure-selfplay",
                "--sp-frac", "0.70",
                *resume_args,
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_1v1),
                "--rollout-steps", "128",
                "--updates", "100000",
                "--target-games", str(args.lead1v1_games),
                "--ppo-epochs", "2",
                "--critic-epochs", "1",
                "--d-model", "256",
                "--layers", "4",
                "--nhead", "8",
                "--ff-mult", "4",
                "--minibatch", "4096",
                "--grad-accum", "1",
                "--privileged-critic",
                "--live-val-distill", "0.5",
                "--ema-decay", "0.999",
                "--lr", "2.5e-4",
                "--const-lr",
                "--clip-eps", "0.2",
                "--ent-coef", "0.015",
                "--target-ent", f"{args.target_ent_1v1}",
                "--kl-coef", "0.0",
                "--rnad-eta", "0.0",
                "--shaping", "0.0",
                "--snapshot-interval", "5",
                "--league-pin-every", "40",
                "--league-max-recent", "32",
                "--league-max-pinned", "64",
                "--league-opps", "1",
                "--fp16-obs",
                "--eval-interval", "25",
                "--save-milestone-every", "50",
                "--eval-episodes", "64",
                "--double-buffer",
                "--async-rollout",
                "--async-eval",
                "--eval-workers", "4",
                "--save-dir", str(s0a_dir),
            ],
            out_dir / "00a_lead1v1_warmup.log",
        )
        src = (s0a_dir / "ema_latest_6v6.pt") if (s0a_dir / "ema_latest_6v6.pt").exists() else (s0a_dir / "latest_6v6.pt")
        shutil.copy2(src, s0a_done)
        log(f"[Stage 0A] Completed -> {s0a_done} (games={read_ckpt_games(s0a_done):,})")
    else:
        log(f"[Stage 0A] Skipped (exists: {s0a_done})")

    # ------------------------------------------------------------------
    # Stage 0B-1: Full 6v6 Pure Self-Play Phase 1 (Zero-KL Free Discovery)
    # ------------------------------------------------------------------
    if not s0b1_done.exists():
        s0b1_latest = s0b1_dir / "latest_6v6.pt"
        if s0b1_latest.exists():
            resume_args = ["--resume", str(s0b1_latest)]
            log(f"[Stage 0B-1] Resuming from {s0b1_latest} (games={read_ckpt_games(s0b1_latest):,})")
        else:
            resume_args = ["--resume", str(s0a_done), "--reset-update", "--reset-games"]
            log(f"[Stage 0B-1] Starting Full 6v6 from Stage 0A warmup: {s0a_done}")
        run_cmd(
            [
                args.python_exe, "-u", "train.py",
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "fixed",
                "--obs-mode", "live",
                "--obs-style", "pure",
                "--pool-mode", "all",
                "--use-v8-heads",
                "--pure-selfplay",
                "--sp-frac", "0.70",
                *resume_args,
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_6v6),
                "--rollout-steps", "128",
                "--updates", "100000",
                "--target-games", str(args.stage1_6v6_games),
                "--ppo-epochs", "2",
                "--critic-epochs", "1",
                "--d-model", "256",
                "--layers", "4",
                "--nhead", "8",
                "--ff-mult", "4",
                "--minibatch", "4096",
                "--grad-accum", "1",
                "--privileged-critic",
                "--live-val-distill", "0.5",
                "--ema-decay", "0.999",
                "--lr", "1.5e-4",
                "--const-lr",
                "--clip-eps", "0.15",
                "--ent-coef", "0.012",
                "--target-ent", f"{args.target_ent_6v6}",
                "--kl-coef", "0.0",
                "--rnad-eta", "0.0",
                "--shaping", "0.0",
                "--snapshot-interval", "5",
                "--league-pin-every", "50",
                "--league-max-recent", "32",
                "--league-max-pinned", "64",
                "--league-opps", "1",
                "--fp16-obs",
                "--eval-interval", "25",
                "--save-milestone-every", "100",
                "--eval-episodes", "64",
                "--double-buffer",
                "--async-rollout",
                "--async-eval",
                "--eval-workers", "4",
                "--save-dir", str(s0b1_dir),
            ],
            out_dir / "00b1_6v6_zerokl.log",
        )
        src = (s0b1_dir / "ema_latest_6v6.pt") if (s0b1_dir / "ema_latest_6v6.pt").exists() else (s0b1_dir / "latest_6v6.pt")
        shutil.copy2(src, s0b1_done)
        log(f"[Stage 0B-1] Completed -> {s0b1_done} (games={read_ckpt_games(s0b1_done):,})")
    else:
        log(f"[Stage 0B-1] Skipped (exists: {s0b1_done})")

    # ------------------------------------------------------------------
    # Stage 0B-2: Full 6v6 Pure Self-Play Phase 2 (Light R-NaD to 5M games)
    # ------------------------------------------------------------------
    if not s0b2_done.exists():
        s0b2_latest = s0b2_dir / "latest_6v6.pt"
        if s0b2_latest.exists():
            resume_args = ["--resume", str(s0b2_latest)]
            log(f"[Stage 0B-2] Resuming from {s0b2_latest} (games={read_ckpt_games(s0b2_latest):,})")
        else:
            resume_args = ["--resume", str(s0b1_done)]
            log(f"[Stage 0B-2] Starting R-NaD Phase 2 from {s0b1_done} (games={read_ckpt_games(s0b1_done):,})")
        run_cmd(
            [
                args.python_exe, "-u", "train.py",
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "fixed",
                "--obs-mode", "live",
                "--obs-style", "pure",
                "--pool-mode", "all",
                "--use-v8-heads",
                "--pure-selfplay",
                "--sp-frac", "0.80",
                *resume_args,
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_6v6),
                "--rollout-steps", "128",
                "--updates", "100000",
                "--target-games", str(args.total_6v6_games),
                "--ppo-epochs", "2",
                "--critic-epochs", "1",
                "--d-model", "256",
                "--layers", "4",
                "--nhead", "8",
                "--ff-mult", "4",
                "--minibatch", "4096",
                "--grad-accum", "1",
                "--privileged-critic",
                "--live-val-distill", "0.5",
                "--ema-decay", "0.999",
                "--lr", "6e-5",
                "--const-lr",
                "--clip-eps", "0.10",
                "--ent-coef", "0.010",
                "--target-ent", f"{args.target_ent_6v6}",
                "--kl-coef", "0.0",
                "--rnad-eta", f"{args.rnad_eta}",
                "--kl-refresh-every", str(args.rnad_refresh_every),
                "--shaping", "0.0",
                "--snapshot-interval", "5",
                "--league-pin-every", "50",
                "--league-max-recent", "32",
                "--league-max-pinned", "64",
                "--league-opps", "1",
                "--fp16-obs",
                "--eval-interval", "25",
                "--save-milestone-every", "100",
                "--eval-episodes", "64",
                "--double-buffer",
                "--async-rollout",
                "--async-eval",
                "--eval-workers", "4",
                "--save-dir", str(s0b2_dir),
            ],
            out_dir / "00b2_6v6_rnad.log",
        )
        src = (s0b2_dir / "ema_latest_6v6.pt") if (s0b2_dir / "ema_latest_6v6.pt").exists() else (s0b2_dir / "latest_6v6.pt")
        shutil.copy2(src, s0b2_done)
        log(f"[Stage 0B-2] Completed -> {s0b2_done} (games={read_ckpt_games(s0b2_done):,})")
    else:
        log(f"[Stage 0B-2] Skipped (exists: {s0b2_done})")

    # ------------------------------------------------------------------
    # Optional Stage 1: Zero-Prior Unpruned Pure-Nash MCTS Flywheel
    # ------------------------------------------------------------------
    v9_fw_ckpt = out_dir / "v9_zero_flywheel_r1_6v6.pt"
    if args.with_flywheel and not v9_fw_ckpt.exists():
        fw_npz = out_dir / "flywheel_v9_zero_r1_pcr.npz"
        if not fw_npz.exists():
            run_cmd(
                [
                    args.python_exe, "-u", "collect_alpha_flywheel.py",
                    "--ckpt", str(s0b2_done),
                    "--search-preset", "pure_nash",
                    "--num-worlds", "6",
                    "--simulations", "1200",
                    "--max-depth", "6",
                    "--prior-temp", "1.0",
                    "--prior-weight", "0.0",
                    "--label-temp", "0.05",
                    "--label-prior-weight", "0.0",
                    "--pcr-full-prob", "0.25",
                    "--pcr-fast-sims", "48",
                    "--pcr-fast-worlds", "2",
                    "--pcr-fast-depth", "4",
                    "--target-samples", str(args.flywheel_samples),
                    "--save-every", "25000",
                    "--workers", str(args.mcts_workers),
                    "--envs-per-worker", "2",
                    "--team-size", "6",
                    "--rule-mode", "sports",
                    "--obs-style", "pure",
                    "--build-mode", "fixed",
                    "--pool-mode", "all",
                    "--sparring-rate", "0.0",
                    "--selfplay-frac", "1.0",
                    "--pure-frac", "0.0",
                    "--explore-turns", "6",
                    "--explore-temp", "1.0",
                    "--sample-prob", "0.10",
                    "--nn-batch-size", "1024",
                    "--seed", "20261291",
                    "--out", str(fw_npz),
                ],
                out_dir / "01a_pure_nash_pcr_collect.log",
            )
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", str(fw_npz),
                "--init-ckpt", str(s0b2_done),
                "--out", str(v9_fw_ckpt),
                "--v8-heads",
                "--wdl-draw-width", "0.15",
                "--wdl-ce-coef", "1.0",
                "--margin-coef", "0.15",
                "--unc-coef", "0.10",
                "--mlh-coef", "0.10",
                "--q-aux-coef", "0.25",
                "--surprise-weight", "0.50",
                "--epochs", "24",
                "--warmup-epochs", "2",
                "--early-stop-patience", "6",
                "--batch-size", "512",
                "--lr", "1.2e-4",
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
                "--anchor-kl", "0.02",
                "--symmetric-value-only",
                "--seed", "20261292",
            ],
            out_dir / "01b_pure_nash_bc.log",
        )

    summary = {
        "pipeline": "v9_zero_pure_sports",
        "finished_at": ts(),
        "elapsed_min": round((time.time() - t_all) / 60.0, 1),
        "stage0a_ckpt": str(s0a_done),
        "stage0a_games": read_ckpt_games(s0a_done),
        "stage0b1_ckpt": str(s0b1_done),
        "stage0b1_games": read_ckpt_games(s0b1_done),
        "stage0b2_ckpt": str(s0b2_done),
        "stage0b2_games": read_ckpt_games(s0b2_done),
        "flywheel_r1_ckpt": str(v9_fw_ckpt) if v9_fw_ckpt.exists() else None,
    }
    sum_path = out_dir / "v9_zero_sports_summary.json"
    sum_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"================ ALL DONE V9-ZERO SPORTS -> {sum_path} (elapsed={summary['elapsed_min']:.1f}m) ================")


if __name__ == "__main__":
    main()
