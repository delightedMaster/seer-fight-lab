"""V7 R7 dual-branch pure Alpha Flywheel (sports + wild).

Mirrors the R6 flywheel recipe in `auto_ppo_ladder.py`:
  Step 0: real-data blunder turning-point MCTS replay (strict-live mcts)
  Step 1: collect 100k fresh strict-live mcts_fast samples
  Step 2: distill R7 BC warm-started from the current R6 champion (blunder@12k)
  Step 3: 2048g pure-NN H2H (R7 BC vs R6 champion) + 256g core/sparring bot gate
  Promote only if H2H >= 0.51 and teacher4 delta >= -0.005 (tighter than R6).

Resumable: existing step artifacts are reused. Safe to run as a detached Windows
Scheduled Task.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

FLYWHEEL_ROOT = Path(__file__).resolve().parent / "checkpoints_v7_flywheel"
V6_ROOT = Path(__file__).resolve().parent / "checkpoints_v6_67p"
PPO_ROOT = FLYWHEEL_ROOT / "r5_ppo"
REAL_DATA_DIR = FLYWHEEL_ROOT / "real_data_r7"
R7_AUDIT_DIR = FLYWHEEL_ROOT / "r7_audit"
TEACHER_BOTS = ("teacher", "teacher_d1")


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[r7 {ts()}] {msg}", flush=True)


def run_cmd(cmd: list[str], log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log(f"RUN: {' '.join(cmd)}")
    log(f"  log -> {log_file}")
    env = os.environ.copy()
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("PYTHONUNBUFFERED", "1")
    with log_file.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{ts()}] RUN: {' '.join(cmd)} =====\n")
        lf.flush()
        proc = subprocess.run(cmd, stdout=lf, stderr=subprocess.STDOUT, env=env)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed (rc={proc.returncode}): {' '.join(cmd)} (see {log_file})")
    log(f"OK (rc=0): {Path(cmd[2]).name if len(cmd) > 2 else cmd[0]}")


def compute_teacher4_avg(gate_data: dict[str, Any], name: str) -> float:
    vals: list[float] = []
    for bucket in ("core_bots", "sparring"):
        entry = gate_data.get(bucket, {}).get(name, {})
        for bot in TEACHER_BOTS:
            if bot in entry and "score" in entry[bot]:
                vals.append(float(entry[bot]["score"]))
    if len(vals) != 4:
        raise KeyError(f"Incomplete teacher4 metrics for '{name}' (found {len(vals)}/4)")
    return sum(vals) / 4.0


def promote_champion(mode: str, winner_ckpt: Path, backup_tag: str) -> dict[str, str]:
    ppo_champ = PPO_ROOT / mode / "champion_6v6.pt"
    v6_champ = V6_ROOT / mode / "champion_6v6.pt"
    v6_backup = V6_ROOT / mode / f"champion_backup_{backup_tag}_6v6.pt"
    ppo_backup = PPO_ROOT / mode / f"champion_backup_{backup_tag}_6v6.pt"
    result: dict[str, str] = {}
    if v6_champ.exists() and not v6_backup.exists():
        shutil.copy2(v6_champ, v6_backup)
        result["v6_backup"] = str(v6_backup)
    if ppo_champ.exists() and not ppo_backup.exists():
        shutil.copy2(ppo_champ, ppo_backup)
        result["ppo_backup"] = str(ppo_backup)
    shutil.copy2(winner_ckpt, ppo_champ)
    shutil.copy2(winner_ckpt, v6_champ)
    result["ppo_champion"] = str(ppo_champ)
    result["v6_champion"] = str(v6_champ)
    log(f"PROMOTED {mode} champion <- {winner_ckpt.name}")
    return result


def run_branch(args: argparse.Namespace, mode: str) -> dict[str, Any]:
    r7_dir = FLYWHEEL_ROOT / f"{mode}_r7"
    log_dir = R7_AUDIT_DIR / "logs"
    r7_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)

    build_profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    real_data_dir = Path(args.real_data_dir)
    real_teams_json = real_data_dir / f"real_teams_{mode}.json"
    blunder_seeds_json = real_data_dir / f"blunder_seeds_{mode}.json"
    source_ckpt = PPO_ROOT / mode / "champion_6v6.pt"
    if not source_ckpt.exists():
        raise FileNotFoundError(f"Missing current champion: {source_ckpt}")
    if not build_profile.exists():
        raise FileNotFoundError(f"Missing build profile: {build_profile}")

    sparring_rate = 0.50 if mode == "sports" else 0.55
    blunder_npz = r7_dir / f"blunder_replay_{mode}_mcts.npz"
    r7_npz = r7_dir / f"flywheel_r7_{mode}_mcts_fast.npz"
    r7_bc = r7_dir / f"flywheel_r7_{mode}_bc_6v6.pt"
    anchor_gate_out = r7_dir / f"{mode}_r7_anchor_gate_{args.gate_games}g.json"
    rr_out = r7_dir / f"{mode}_r7_vs_r6_{args.rr_games}g.json"
    gate_out = r7_dir / f"{mode}_r7_gate_{args.gate_games}g.json"
    summary_out = R7_AUDIT_DIR / f"r7_summary_{mode}.json"

    log(f"===== {mode.upper()} R7 START | source R6 champion={source_ckpt} =====")

    # Step -1: current R6 champion anchor teacher4 baseline
    if not anchor_gate_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                "--rule-mode", mode,
                "--candidates", "anchor",
                "--extra-ckpt", f"anchor={source_ckpt}",
                "--games", str(args.gate_games),
                "--sparring-games", str(args.gate_games),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(anchor_gate_out),
            ],
            log_dir / f"r7_{mode}_anchor_gate.log",
        )
    else:
        log(f"skip anchor gate (exists: {anchor_gate_out})")
    anchor_gate_data = json.loads(anchor_gate_out.read_text(encoding="utf-8"))
    anchor_t4 = compute_teacher4_avg(anchor_gate_data, "anchor")
    log(f"{mode} R6 champion anchor teacher4={anchor_t4*100:.2f}%")

    # Step 0: blunder turning-point replay with R6 champion
    if blunder_seeds_json.exists() and not blunder_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(blunder_seeds_json),
                "--ckpt", str(source_ckpt),
                "--search-preset", "mcts",
                "--opp-preset", "mcts_fast",
                "--replays-per-seed", str(args.replays_per_seed),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--rule-mode", mode,
                "--build-mode", "resist_only",
                "--build-profile", str(build_profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--out", str(blunder_npz),
            ],
            log_dir / f"r7_{mode}_blunder.log",
        )
    else:
        log(f"skip blunder replay (exists={blunder_npz.exists()}, seeds={blunder_seeds_json.exists()})")

    # Step 1: 100k fresh strict-live MCTS samples
    if not r7_npz.exists():
        collect_cmd = [
            args.python_exe, "-u", "collect_alpha_flywheel.py",
            "--ckpt", str(source_ckpt),
            "--search-preset", "mcts_fast",
            "--target-samples", str(args.target_samples),
            "--save-every", "25000",
            "--workers", str(args.workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--team-size", "6",
            "--rule-mode", mode,
            "--build-mode", "resist_only",
            "--build-profile", str(build_profile),
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", f"{sparring_rate}",
            "--sparring-max", "2",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--out", str(r7_npz),
        ]
        if real_teams_json.exists() and args.real_rate > 0.0:
            collect_cmd += [
                "--real-teams-file", str(real_teams_json),
                "--real-teams-rate", f"{args.real_rate}",
            ]
        run_cmd(collect_cmd, log_dir / f"r7_{mode}_collect.log")
    else:
        log(f"skip collect (exists: {r7_npz})")

    # Step 2: R7 BC warm-started from R6 champion (no old replay mix)
    if not r7_bc.exists():
        data_args = [str(r7_npz)]
        if args.blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{args.blunder_cap}")
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(source_ckpt),
                "--out", str(r7_bc),
                "--epochs", "24",
                "--warmup-epochs", "2",
                "--early-stop-patience", "6",
                "--batch-size", "512",
                "--lr", "8.0e-5",
                "--weight-decay", "1e-2",
                "--dropout", "0.10",
                "--save-dropout", "0.0",
                "--label-smoothing", "0.0",
                "--target-temp", "0.90",
                "--ent-bonus", "0.0",
                "--obs-noise", "0.015",
                "--vf-coef", "0.8",
                "--value-blend", "0.80",
                "--symmetric-value-only",
            ],
            log_dir / f"r7_{mode}_bc.log",
        )
    else:
        log(f"skip BC (exists: {r7_bc})")

    # Step 3a: pure-NN H2H R7 BC vs current R6 champion (2048g by default)
    if not rr_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_milestones.py",
                "--rule-mode", mode,
                "--anchors", "",
                "--milestones", "",
                "--extra-ckpt", f"anchor={source_ckpt}",
                "--extra-ckpt", f"r7_bc={r7_bc}",
                "--games", str(args.rr_games),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(rr_out),
            ],
            log_dir / f"r7_{mode}_h2h.log",
        )
    else:
        log(f"skip H2H (exists: {rr_out})")

    # Step 3b: 256g core + sparring bot/sparring gate
    if not gate_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                "--rule-mode", mode,
                "--candidates", "r7_bc",
                "--extra-ckpt", f"r7_bc={r7_bc}",
                "--games", str(args.gate_games),
                "--sparring-games", str(args.gate_games),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(gate_out),
            ],
            log_dir / f"r7_{mode}_gate.log",
        )
    else:
        log(f"skip gate (exists: {gate_out})")

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    h2h = float(rr_data["matrix"]["r7_bc"]["anchor"]["score"])
    r7_t4 = compute_teacher4_avg(gate_data, "r7_bc")
    t4_delta = r7_t4 - anchor_t4
    promoted = bool(h2h >= args.h2h_min and t4_delta >= args.t4_delta_min)
    promotion_files: dict[str, str] = {}
    if promoted:
        promotion_files = promote_champion(mode, r7_bc, backup_tag="pre_r7_bc")
    else:
        log(
            f"{mode} R7 BC NOT promoted (H2H={h2h*100:.2f}% threshold={args.h2h_min*100:.2f}%, "
            f"T4={r7_t4*100:.2f}% delta={t4_delta*100:+.2f}pp threshold={args.t4_delta_min*100:+.2f}pp)"
        )

    summary = {
        "schema": "v7-flywheel-r7-summary-v1",
        "mode": mode,
        "finished_at": ts(),
        "source_r6_champion": str(source_ckpt),
        "r7_bc": str(r7_bc),
        "r7_npz": str(r7_npz),
        "blunder_npz": str(blunder_npz),
        "h2h_games": int(args.rr_games),
        "h2h_vs_r6_champion": h2h,
        "h2h_matrix": rr_data["matrix"],
        "gate_games": int(args.gate_games),
        "anchor_r6_teacher4": anchor_t4,
        "r7_teacher4": r7_t4,
        "teacher4_delta": t4_delta,
        "promotion_thresholds": {
            "h2h_min": float(args.h2h_min),
            "t4_delta_min": float(args.t4_delta_min),
        },
        "promoted_as_live_champion": promoted,
        "promotion_files": promotion_files,
        "rr_json": str(rr_out),
        "gate_json": str(gate_out),
        "anchor_gate_json": str(anchor_gate_out),
    }
    summary_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    log(
        f"===== {mode.upper()} R7 DONE | H2H={h2h*100:.2f}% T4={r7_t4*100:.2f}% "
        f"(delta={t4_delta*100:+.2f}pp) promoted={promoted} summary={summary_out} ====="
    )
    return summary


def main() -> None:
    p = argparse.ArgumentParser(description="V7 R7 dual-branch Alpha Flywheel")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--branch", choices=["all", "sports", "wild"], default="all")
    p.add_argument("--target-samples", type=int, default=100000)
    p.add_argument("--blunder-cap", type=int, default=12000)
    p.add_argument("--real-data-dir", type=str, default=str(REAL_DATA_DIR))
    p.add_argument("--real-rate", type=float, default=0.30)
    p.add_argument("--replays-per-seed", type=int, default=6)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--rr-games", type=int, default=2048)
    p.add_argument("--gate-games", type=int, default=256)
    p.add_argument("--h2h-min", type=float, default=0.51)
    p.add_argument("--t4-delta-min", type=float, default=-0.005)
    args = p.parse_args()

    R7_AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    log(
        f"HOST={os.environ.get('COMPUTERNAME', '?')} branch={args.branch} "
        f"samples={args.target_samples} rr_games={args.rr_games} gate_games={args.gate_games} "
        f"promote: h2h>={args.h2h_min:.3f} & t4_delta>={args.t4_delta_min:+.3f}"
    )
    modes = ["sports", "wild"] if args.branch == "all" else [args.branch]
    all_summary: dict[str, Any] = {}
    errors: list[str] = []
    t0 = time.time()
    for mode in modes:
        try:
            all_summary[mode] = run_branch(args, mode)
        except Exception as exc:  # continue other branch even if one fails
            log(f"ERROR in {mode}: {exc!r}")
            errors.append(f"{mode}: {exc!r}")
    combined = {
        "schema": "v7-flywheel-r7-all-summary-v1",
        "finished_at": ts(),
        "elapsed_s": round(time.time() - t0, 1),
        "branch": args.branch,
        "results": all_summary,
        "errors": errors,
    }
    out = R7_AUDIT_DIR / "r7_summary_latest.json"
    out.write_text(json.dumps(combined, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"ALL DONE elapsed={combined['elapsed_s']}s errors={len(errors)} -> {out}")
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
