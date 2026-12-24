"""C70 Sports R7 King-tier Flywheel Runner (pt20 + label_temp=0.03 + Dec 18+ data).

Runs cleanly into isolated directory:
  D:\\seer-fight-lab\\rl\\checkpoints_v7_flywheel\\sports_r7_king\\
Does not overwrite r6_bc_halving_sports or sports_r7_halving.
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

RL = Path(r"D:\seer-fight-lab\rl")
OUT = RL / "checkpoints_v7_flywheel" / "sports_r7_king"
OUT.mkdir(parents=True, exist_ok=True)
PY = sys.executable

ENV = dict(os.environ)
ENV["PYTHONUTF8"] = "1"
ENV["PYTHONUNBUFFERED"] = "1"

WORKERS = 40
EPW = 4


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[c70-r7-king {ts()}] {msg}", flush=True)


def run(cmd: list[str], log_name: str) -> None:
    lp = OUT / log_name
    log(f"RUN: {' '.join(cmd)} -> {lp.name}")
    t0 = time.time()
    with lp.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
        lf.flush()
        proc = subprocess.Popen(
            cmd, cwd=str(RL), env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", bufsize=1
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            lf.write(line)
            lf.flush()
            sys.stdout.write(line)
            sys.stdout.flush()
        rc = proc.wait()
    dt = (time.time() - t0) / 60.0
    log(f"DONE {log_name} rc={rc} elapsed={dt:.1f}m")
    if rc != 0:
        raise RuntimeError(f"{log_name} failed rc={rc}")


def main() -> None:
    src_ckpt = str(RL / "checkpoints_v7_flywheel" / "r6_bc_halving_sports" / "champion_annealed_6v6.pt")
    profile = str(RL / "checkpoints_v6_67p" / "sports" / "build_profile_sports.json")
    real_dir = RL / "checkpoints_v7_flywheel" / "real_data_r7_king"
    real_teams = str(real_dir / "real_teams_sports.json")
    blunder_seeds = str(real_dir / "blunder_seeds_sports.json")

    blunder_npz = str(OUT / "blunder_replay_sports_r7_king.npz")
    fw_npz = str(OUT / "flywheel_r7_king_sports_mcts.npz")
    fw_bc = str(OUT / "flywheel_r7_king_sports_bc_6v6.pt")
    rr_json = str(OUT / "sports_r7_king_vs_u0800_2048g.json")
    gate_json = str(OUT / "sports_r7_king_gate_256g.json")

    log(f"START workers={WORKERS}x{EPW} src={Path(src_ckpt).name} out={OUT}")

    # Step 1: King-tier blunder replay (102 x 6 = 612 replays, pt20 + label_temp=0.03)
    if not Path(blunder_npz).exists():
        run([
            PY, "-u", "replay_blunder_flywheel.py",
            "--seeds-file", blunder_seeds,
            "--ckpt", src_ckpt,
            "--search-preset", "mcts",
            "--opp-preset", "mcts_fast",
            "--prior-temp", "2.0",
            "--label-temp", "0.03",
            "--replays-per-seed", "6",
            "--workers", str(WORKERS),
            "--envs-per-worker", str(EPW),
            "--rule-mode", "sports",
            "--build-mode", "resist_only",
            "--build-profile", profile,
            "--pool-mode", "core_vs_sparring",
            "--nn-batch-size", "1024",
            "--out", blunder_npz,
        ], "01_blunder.log")

    # Step 2: Alpha flywheel collection (100k, W=3/sims=256, pt20 + label_temp=0.03, real_teams_rate=0.30)
    if not Path(fw_npz).exists():
        run([
            PY, "-u", "collect_alpha_flywheel.py",
            "--ckpt", src_ckpt,
            "--search-preset", "mcts_fast",
            "--num-worlds", "3",
            "--simulations", "256",
            "--prior-temp", "2.0",
            "--label-temp", "0.03",
            "--target-samples", "100000",
            "--save-every", "25000",
            "--workers", str(WORKERS),
            "--envs-per-worker", str(EPW),
            "--team-size", "6",
            "--rule-mode", "sports",
            "--build-mode", "resist_only",
            "--build-profile", profile,
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", "0.5",
            "--sparring-max", "2",
            "--real-teams-file", real_teams,
            "--real-teams-rate", "0.30",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--out", fw_npz,
        ], "02_collect.log")

    # Step 3: BC distillation (value_blend=0.55, confidence_weight_alpha=0.5, anchor_kl=0.05)
    if not Path(fw_bc).exists():
        run([
            PY, "-u", "train_bc.py",
            "--data", fw_npz, f"{blunder_npz}@12000",
            "--init-ckpt", src_ckpt,
            "--out", fw_bc,
            "--epochs", "24",
            "--warmup-epochs", "2",
            "--early-stop-patience", "6",
            "--batch-size", "512",
            "--lr", "4.0e-5",
            "--weight-decay", "1e-2",
            "--dropout", "0.05",
            "--save-dropout", "0.0",
            "--label-smoothing", "0.0",
            "--target-temp", "1.0",
            "--ent-bonus", "0.0",
            "--obs-noise", "0.01",
            "--vf-coef", "0.8",
            "--value-blend", "0.55",
            "--confidence-weight-alpha", "0.5",
            "--anchor-kl", "0.05",
            "--symmetric-value-only",
        ], "03_bc.log")

    # Step 4: 2048g H2H vs u0800
    if not Path(rr_json).exists():
        run([
            PY, "-u", "audit_r5_ppo_milestones.py",
            "--rule-mode", "sports",
            "--anchors", "",
            "--milestones", "",
            "--extra-ckpt", f"u0800={src_ckpt}",
            "--extra-ckpt", f"r7_king_bc={fw_bc}",
            "--games", "2048",
            "--workers", str(WORKERS),
            "--envs-per-worker", str(EPW),
            "--out", rr_json,
        ], "04_h2h.log")

    # Step 5: 256g core/sparring gate
    if not Path(gate_json).exists():
        run([
            PY, "-u", "audit_r5_ppo_finalists.py",
            "--rule-mode", "sports",
            "--candidates", "r7_king_bc",
            "--extra-ckpt", f"r7_king_bc={fw_bc}",
            "--games", "256",
            "--sparring-games", "256",
            "--workers", str(WORKERS),
            "--envs-per-worker", str(EPW),
            "--out", gate_json,
        ], "05_gate.log")

    # Summary
    rr = json.loads(Path(rr_json).read_text(encoding="utf-8"))
    gt = json.loads(Path(gate_json).read_text(encoding="utf-8"))
    h2h = float(rr["matrix"]["r7_king_bc"]["u0800"]["score"])
    t4_vals = []
    for b in ("core_bots", "sparring"):
        e = gt.get(b, {}).get("r7_king_bc", {})
        for bot in ("teacher", "teacher_d1"):
            if bot in e and "score" in e[bot]:
                t4_vals.append(float(e[bot]["score"]))
    t4 = sum(t4_vals) / len(t4_vals) if t4_vals else 0.0
    summary = {
        "finished_at": ts(),
        "prior_temp": 2.0,
        "label_temp": 0.03,
        "h2h_vs_u0800": h2h,
        "teacher4": t4,
        "r7_king_bc": fw_bc,
        "rr_json": rr_json,
        "gate_json": gate_json,
    }
    (OUT / "sports_r7_king_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    log(f"ALL_DONE | H2H_vs_u0800={h2h*100:.2f}% | Teacher4={t4*100:.2f}%")


if __name__ == "__main__":
    main()
