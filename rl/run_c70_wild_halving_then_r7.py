"""C70 Wild 4-stage Halving-LR PPO -> Champion Selection -> KL-Anchored R7 Flywheel.

Pipeline (all stages resumable, skips existing artifacts):
  1. Resume/finish `r6_bc_halving_wild` 4-stage halving-LR PPO (0 -> 800 updates).
  2. Audit tail milestones (`upd0400..0800` + `best_6v6.pt` vs `wild_r6` BC) via
     1024g RR + 256g core/sparring gate -> `r6_bc_halving_wild/champion_annealed_6v6.pt`.
  3. Run `wild_r7_king` flywheel with decoupled KL-regularized MCTS labels:
       - Tree search: `prior_temp=2.0`, `W=3`, `sims=256` (broad exploration on annealed model)
       - BC labels:   `label_temp=0.05`, `label_prior_weight=0.40` (eff. w=0.20 on raw prior:
                      ΔQ>=2.2pp flips 90/10 prior; noisy ±1pp near-ties stay anchored to prior)
       - Saves `root_q` + `raw_probs` into `.npz` so offline label `(tau, w)` ablations take ~2 min.
  4. Audit `wild_r7_king` vs annealed champion (`2048g` Pure-NN H2H + `256g` core/sparring gate).
  5. Live-realistic 3-way `mcts_deep` (`W=3, sims=432, max_depth=6, pt=2.0`, 64g mirrored/pair)
     Round-Robin among `wild_r6`, `wild_annealed`, and `wild_r7_king` (matching Q8's protocol).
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

from run_c70_dual_halving_then_r7 import compute_teacher4, select_annealed_champion

FLYWHEEL_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[c70-wild-r7 {ts()}] {msg}", flush=True)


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


def pick_real_data_file(filename: str) -> Path | None:
    for sub in ("real_data_r7_king", "real_data_r7"):
        cand = FLYWHEEL_ROOT / sub / filename
        if cand.exists():
            return cand
    return None


def main() -> None:
    p = argparse.ArgumentParser(description="C70 Wild 4-stage halving + KL-anchored R7 flywheel")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--mcts-workers", type=int, default=40)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--train-envs-per-worker", type=int, default=16)
    p.add_argument("--candidate-min-upd", type=int, default=400)
    p.add_argument("--rr-games", type=int, default=1024)
    p.add_argument("--flywheel-rr-games", type=int, default=2048)
    p.add_argument("--gate-games", type=int, default=256)
    p.add_argument("--deep-mcts-pairs", type=int, default=32, help="Mirrored pairs per matchup in final mcts_deep RR (games = 2*pairs)")
    p.add_argument("--deep-mcts-preset", type=str, default="mcts_deep")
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
    args = p.parse_args()

    wi_halving = FLYWHEEL_ROOT / "r6_bc_halving_wild"
    wi_seed = FLYWHEEL_ROOT / "wild_r6" / "flywheel_r6_wild_bc_6v6.pt"
    wi_profile = V6_ROOT / "wild" / "build_profile_wild.json"
    audit_dir = FLYWHEEL_ROOT / "r6_halving_r7_audit"
    fw_dir = FLYWHEEL_ROOT / "wild_r7_king"
    fw_dir.mkdir(parents=True, exist_ok=True)
    audit_dir.mkdir(parents=True, exist_ok=True)

    # 1. Finish 4-stage halving-LR PPO for wild (resumes automatically from upd0050/latest_6v6.pt)
    state_path = wi_halving / "halving_state.json"
    halving_done = False
    if state_path.exists():
        try:
            halving_done = json.loads(state_path.read_text(encoding="utf-8")).get("status") == "DONE"
        except json.JSONDecodeError:
            halving_done = False

    if not halving_done:
        run_cmd(
            [
                args.python_exe, "-u", "run_r6bc_halving_ladder.py",
                "--python-exe", args.python_exe,
                "--mode", "wild",
                "--seed-ckpt", str(wi_seed),
                "--build-profile", str(wi_profile),
                "--save-dir", str(wi_halving),
                "--stage-updates", "200",
                "--lrs", "2e-5,1e-5,5e-6,2.5e-6",
                "--ent-coefs", "0.006,0.004,0.003,0.002",
                "--clip-eps-list", "0.10,0.10,0.08,0.08",
                "--kl-coef", "0.01",
                "--kl-refresh-every", "80",
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.train_envs_per_worker),
                "--eval-workers", "4",
                "--eval-interval", "20",
                "--save-milestone-every", "50",
                "--eval-episodes", "64",
                "--eval-teacher", "64",
                "--eval-sparring", "64",
            ],
            audit_dir / "logs" / "wild_halving.log",
        )
    else:
        log(f"Skipping wild halving (already DONE in {state_path}).")

    # 2. Select annealed wild champion (1024g RR + 256g Gate)
    wi_sel = select_annealed_champion(
        args.python_exe, "wild", wi_halving, audit_dir, wi_seed,
        min_upd=args.candidate_min_upd, rr_games=args.rr_games, gate_games=args.gate_games,
        workers=args.mcts_workers, envs_per_worker=args.envs_per_worker,
    )
    src_ckpt = Path(wi_sel["champion_path"])
    anchor_t4 = float(wi_sel["winner"]["teacher4"])

    # 3. KL-anchored Wild R7 Flywheel
    real_teams = pick_real_data_file("real_teams_wild.json")
    blunder_seeds = pick_real_data_file("blunder_seeds_wild.json")
    blunder_npz = fw_dir / "blunder_replay_wild_r7_king.npz"
    fw_npz = fw_dir / "flywheel_r7_king_wild_mcts.npz"
    fw_bc = fw_dir / "flywheel_r7_king_wild_bc_6v6.pt"
    rr_out = fw_dir / f"wild_r7_king_vs_annealed_{args.flywheel_rr_games}g.json"
    gate_out = fw_dir / f"wild_r7_king_gate_{args.gate_games}g.json"
    deep_mcts_out = fw_dir / f"deep_mcts_3way_{args.deep_mcts_pairs * 2}g.json"

    if blunder_seeds is not None and not blunder_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(blunder_seeds),
                "--ckpt", str(src_ckpt),
                "--search-preset", "mcts",
                "--opp-preset", "mcts_fast",
                "--prior-temp", f"{args.prior_temp}",
                "--label-temp", f"{args.label_temp}",
                "--label-prior-weight", f"{args.label_prior_weight}",
                "--replays-per-seed", str(args.replays_per_seed),
                "--workers", str(args.mcts_workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--rule-mode", "wild",
                "--build-mode", "resist_only",
                "--build-profile", str(wi_profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--out", str(blunder_npz),
            ],
            fw_dir / "01_blunder.log",
        )

    if not fw_npz.exists():
        collect_cmd = [
            args.python_exe, "-u", "collect_alpha_flywheel.py",
            "--ckpt", str(src_ckpt),
            "--search-preset", "mcts_fast",
            "--num-worlds", "3",
            "--simulations", "256",
            "--prior-temp", f"{args.prior_temp}",
            "--label-temp", f"{args.label_temp}",
            "--label-prior-weight", f"{args.label_prior_weight}",
            "--target-samples", str(args.target_samples),
            "--save-every", "25000",
            "--workers", str(args.mcts_workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--team-size", "6",
            "--rule-mode", "wild",
            "--build-mode", "resist_only",
            "--build-profile", str(wi_profile),
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", "0.55",
            "--sparring-max", "2",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--out", str(fw_npz),
        ]
        if real_teams is not None and args.real_rate > 0.0:
            collect_cmd += ["--real-teams-file", str(real_teams), "--real-teams-rate", f"{args.real_rate}"]
        run_cmd(collect_cmd, fw_dir / "02_collect.log")

    if not fw_bc.exists():
        data_args = [str(fw_npz)]
        if args.blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{args.blunder_cap}")
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(src_ckpt),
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
            fw_dir / "03_bc.log",
        )

    # 4. Audit vs annealed champion
    if not rr_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_milestones.py",
                "--rule-mode", "wild",
                "--anchors", "",
                "--milestones", "",
                "--extra-ckpt", f"anchor={src_ckpt}",
                "--extra-ckpt", f"wild_r7_king_bc={fw_bc}",
                "--games", str(args.flywheel_rr_games),
                "--workers", str(args.mcts_workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(rr_out),
            ],
            fw_dir / "04_h2h.log",
        )

    if not gate_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                "--rule-mode", "wild",
                "--candidates", "wild_r7_king_bc",
                "--extra-ckpt", f"wild_r7_king_bc={fw_bc}",
                "--games", str(args.gate_games),
                "--sparring-games", str(args.gate_games),
                "--workers", str(args.mcts_workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(gate_out),
            ],
            fw_dir / "05_gate.log",
        )

    # 5. Live-realistic mcts_deep Gauntlet (r7_king vs annealed, r6_bc)
    if not deep_mcts_out.exists():
        run_cmd(
            [
                args.python_exe, "-u", "bench_deep_mcts_rr.py",
                "--rule-mode", "wild",
                "--build-profile", str(wi_profile),
                "--ckpt", f"r7_king={fw_bc}",
                "--ckpt", f"annealed={src_ckpt}",
                "--ckpt", f"r6_bc={wi_seed}",
                "--challenger", "r7_king",
                "--preset", args.deep_mcts_preset,
                "--prior-temp", f"{args.prior_temp}",
                "--pairs", str(args.deep_mcts_pairs),
                "--workers", str(args.workers),
                "--envs-per-worker", "2",
                "--out", str(deep_mcts_out),
            ],
            fw_dir / "06_deep_mcts_rr.log",
        )

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    deep_data = json.loads(deep_mcts_out.read_text(encoding="utf-8"))
    h2h = float(rr_data["matrix"]["wild_r7_king_bc"]["anchor"]["score"])
    t4 = compute_teacher4(gate_data, "wild_r7_king_bc")
    d_t4 = t4 - anchor_t4
    deep_vs_annealed = float(deep_data["matrix"]["r7_king"]["annealed"])
    deep_vs_r6 = float(deep_data["matrix"]["r7_king"]["r6_bc"])
    summary: dict[str, Any] = {
        "finished_at": ts(),
        "mode": "wild",
        "source_annealed": str(src_ckpt),
        "prior_temp": args.prior_temp,
        "label_temp": args.label_temp,
        "label_prior_weight": args.label_prior_weight,
        "anchor_kl": args.anchor_kl,
        "confidence_weight_alpha": args.confidence_weight_alpha,
        "h2h_vs_annealed": h2h,
        "anchor_teacher4": anchor_t4,
        "r7_king_teacher4": t4,
        "teacher4_delta": d_t4,
        "deep_mcts_preset": args.deep_mcts_preset,
        "deep_mcts_vs_annealed": deep_vs_annealed,
        "deep_mcts_vs_r6_bc": deep_vs_r6,
        "deep_mcts_ranking": deep_data["ranking"],
        "r7_king_bc": str(fw_bc),
        "fw_npz": str(fw_npz),
        "blunder_npz": str(blunder_npz),
        "rr_json": str(rr_out),
        "gate_json": str(gate_out),
        "deep_mcts_json": str(deep_mcts_out),
    }
    out_summary = fw_dir / "wild_r7_king_summary.json"
    out_summary.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(
        f"ALL_DONE | PureNN H2H={h2h*100:.2f}% T4={t4*100:.2f}% (dT4={d_t4*100:+.2f}pp) | "
        f"DeepMCTS vsAnnealed={deep_vs_annealed*100:.2f}% vsR6={deep_vs_r6*100:.2f}% -> {out_summary}"
    )


if __name__ == "__main__":
    main()
