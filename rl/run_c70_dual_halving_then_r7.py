"""C70 autonomous serial continuation controller (Option 2):

1. Waits for the currently running `sports` 4-stage halving-LR annealing
   (`r6_bc_halving_sports/halving_state.json` -> status=="DONE").
2. Audits `sports` tail milestones (default 400..800 + best_6v6.pt vs R6 BC)
   via `1024g` RR + `256g` core/sparring gate to select the best annealed champion.
3. Runs isolated `sports` R7 Flywheel (`sports_r7_halving`, using `real_data_r7`)
   so C70 maximizes CPU MCTS collection without overwriting R5/R6 baselines unless
   the promotion gate passes (`H2H >= 0.51`, `dT4 >= -0.005`).
4. Optionally chains into `wild` (only when `--include-wild` is explicitly passed):
   runs `wild` 4-stage fixed-LR halving annealing -> champion selection -> `wild_r7_halving`.

All steps are resumable and skip existing artifacts.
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

RL_DIR = Path(__file__).resolve().parent
FLYWHEEL_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"
REAL_DATA_DIR = FLYWHEEL_ROOT / "real_data_r7"
TEACHER_BOTS = ("teacher", "teacher_d1")


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[c70-serial {ts()}] {msg}", flush=True)


def run_cmd(cmd: list[str], log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log(f"RUN: {' '.join(cmd)}")
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    with log_file.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
        lf.flush()
        proc = subprocess.run(cmd, cwd=str(RL_DIR), env=env, stdout=lf, stderr=subprocess.STDOUT)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed (rc={proc.returncode}): {' '.join(cmd)} (see {log_file})")


def compute_teacher4(gate_data: dict[str, Any], name: str) -> float:
    vals: list[float] = []
    for bucket in ("core_bots", "sparring"):
        entry = gate_data.get(bucket, {}).get(name, {})
        for bot in TEACHER_BOTS:
            if bot in entry and "score" in entry[bot]:
                vals.append(float(entry[bot]["score"]))
    if len(vals) != 4:
        raise KeyError(f"Incomplete teacher4 metrics for '{name}' ({len(vals)}/4)")
    return sum(vals) / 4.0


def wait_for_halving_done(halving_dir: Path, poll_sec: int = 120) -> dict[str, Any]:
    state_path = halving_dir / "halving_state.json"
    while True:
        if state_path.exists():
            try:
                st = json.loads(state_path.read_text(encoding="utf-8"))
                status = str(st.get("status", ""))
                if status == "DONE":
                    log(f"Detected {state_path} status=DONE.")
                    return st
                if status.startswith("FAILED"):
                    raise RuntimeError(f"Upstream halving failed: {status} ({state_path})")
                done_n = len(st.get("completed_stages", []))
                log(f"Waiting for {halving_dir.name} (status={status}, completed_stages={done_n})...")
            except json.JSONDecodeError:
                pass
        else:
            log(f"Waiting for {state_path} to appear...")
        time.sleep(poll_sec)


def select_annealed_champion(
    python_exe: str,
    mode: str,
    halving_dir: Path,
    audit_dir: Path,
    seed_bc: Path,
    *,
    min_upd: int,
    rr_games: int,
    gate_games: int,
    workers: int,
    envs_per_worker: int,
) -> dict[str, Any]:
    audit_dir.mkdir(parents=True, exist_ok=True)
    milestones = []
    for p in sorted(halving_dir.glob("upd*_6v6.pt")):
        digits = "".join(ch for ch in p.stem.split("_")[0] if ch.isdigit())
        if digits and int(digits) >= min_upd:
            milestones.append(int(digits))
    if not milestones:
        for p in sorted(halving_dir.glob("upd*_6v6.pt")):
            digits = "".join(ch for ch in p.stem.split("_")[0] if ch.isdigit())
            if digits:
                milestones.append(int(digits))
    if not milestones:
        raise FileNotFoundError(f"No upd*_6v6.pt milestones found in {halving_dir}")

    rr_out = audit_dir / f"{mode}_anneal_select_rr_{rr_games}g.json"
    if not rr_out.exists():
        cmd = [
            python_exe, "-u", "audit_r5_ppo_milestones.py",
            "--rule-mode", mode,
            "--anchors", "",
            "--milestones", "",
            "--extra-ckpt", f"r6_bc={seed_bc}",
        ]
        for u in milestones:
            cmd.extend(["--extra-ckpt", f"u{u:04d}={halving_dir / f'upd{u:04d}_6v6.pt'}"])
        if (halving_dir / "best_6v6.pt").exists():
            cmd.extend(["--extra-ckpt", f"best={halving_dir / 'best_6v6.pt'}"])
        cmd.extend([
            "--games", str(rr_games),
            "--workers", str(workers),
            "--envs-per-worker", str(envs_per_worker),
            "--out", str(rr_out),
        ])
        run_cmd(cmd, audit_dir / "logs" / f"{mode}_anneal_select_rr.log")
    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    ranked_new = [r["name"] for r in rr_data["ranking"] if r["name"] != "r6_bc"]
    finalists = ranked_new[:3] if len(ranked_new) >= 3 else ranked_new

    gate_out = audit_dir / f"{mode}_anneal_select_gate_{gate_games}g.json"
    if not gate_out.exists():
        gate_cands = [*finalists, "r6_bc"]
        gate_cmd = [
            python_exe, "-u", "audit_r5_ppo_finalists.py",
            "--rule-mode", mode,
            "--candidates", ",".join(gate_cands),
            "--extra-ckpt", f"r6_bc={seed_bc}",
        ]
        for name in finalists:
            gate_cmd.extend(["--extra-ckpt", f"{name}={rr_data['candidates'][name]}"])
        gate_cmd.extend([
            "--games", str(gate_games),
            "--sparring-games", str(gate_games),
            "--workers", str(workers),
            "--envs-per-worker", str(envs_per_worker),
            "--out", str(gate_out),
        ])
        run_cmd(gate_cmd, audit_dir / "logs" / f"{mode}_anneal_select_gate.log")
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    rr_score_map = {r["name"]: float(r["avg_score"]) for r in rr_data["ranking"]}

    scored = []
    for name in finalists:
        t4 = compute_teacher4(gate_data, name)
        rr_avg = rr_score_map[name]
        h2h_bc = float(rr_data["matrix"][name]["r6_bc"]["score"])
        comp = 0.55 * rr_avg + 0.45 * t4
        scored.append({"name": name, "ckpt": rr_data["candidates"][name], "rr_avg": rr_avg, "h2h_vs_r6_bc": h2h_bc, "teacher4": t4, "composite": comp})
    scored.sort(key=lambda x: x["composite"], reverse=True)
    winner = scored[0]
    champ_copy = halving_dir / "champion_annealed_6v6.pt"
    shutil.copy2(winner["ckpt"], champ_copy)
    out = {"winner": winner, "all_finalists": scored, "champion_path": str(champ_copy), "rr_json": str(rr_out), "gate_json": str(gate_out)}
    (audit_dir / f"{mode}_anneal_winner.json").write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"[{mode}] Selected annealed champion: {winner['name']} (RR={winner['rr_avg']*100:.2f}%, T4={winner['teacher4']*100:.2f}%, vsR6BC={winner['h2h_vs_r6_bc']*100:.2f}%)")
    return out


def run_flywheel_r7(
    python_exe: str,
    mode: str,
    source_ckpt: Path,
    anchor_teacher4: float,
    fw_dir: Path,
    audit_dir: Path,
    *,
    target_samples: int,
    blunder_cap: int,
    real_rate: float,
    replays_per_seed: int,
    target_temp: float,
    workers: int,
    envs_per_worker: int,
    rr_games: int,
    gate_games: int,
    h2h_min: float,
    t4_delta_min: float,
) -> dict[str, Any]:
    fw_dir.mkdir(parents=True, exist_ok=True)
    log_dir = audit_dir / "logs"
    build_profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    real_teams_json = REAL_DATA_DIR / f"real_teams_{mode}.json"
    blunder_seeds_json = REAL_DATA_DIR / f"blunder_seeds_{mode}.json"
    sparring_rate = 0.50 if mode == "sports" else 0.55

    blunder_npz = fw_dir / f"blunder_replay_{mode}_mcts.npz"
    fw_npz = fw_dir / f"flywheel_r7_{mode}_mcts_fast.npz"
    fw_bc = fw_dir / f"flywheel_r7_{mode}_bc_6v6.pt"
    rr_out = fw_dir / f"{mode}_r7_vs_annealed_{rr_games}g.json"
    gate_out = fw_dir / f"{mode}_r7_gate_{gate_games}g.json"

    if blunder_seeds_json.exists() and not blunder_npz.exists():
        run_cmd(
            [
                python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(blunder_seeds_json),
                "--ckpt", str(source_ckpt),
                "--search-preset", "mcts",
                "--opp-preset", "mcts_fast",
                "--replays-per-seed", str(replays_per_seed),
                "--workers", str(workers),
                "--envs-per-worker", str(envs_per_worker),
                "--rule-mode", mode,
                "--build-mode", "resist_only",
                "--build-profile", str(build_profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--out", str(blunder_npz),
            ],
            log_dir / f"{mode}_r7_blunder.log",
        )

    if not fw_npz.exists():
        collect_cmd = [
            python_exe, "-u", "collect_alpha_flywheel.py",
            "--ckpt", str(source_ckpt),
            "--search-preset", "mcts_fast",
            "--target-samples", str(target_samples),
            "--save-every", "25000",
            "--workers", str(workers),
            "--envs-per-worker", str(envs_per_worker),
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
            "--out", str(fw_npz),
        ]
        if real_teams_json.exists() and real_rate > 0.0:
            collect_cmd += ["--real-teams-file", str(real_teams_json), "--real-teams-rate", f"{real_rate}"]
        run_cmd(collect_cmd, log_dir / f"{mode}_r7_collect.log")

    if not fw_bc.exists():
        data_args = [str(fw_npz)]
        if blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{blunder_cap}")
        run_cmd(
            [
                python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(source_ckpt),
                "--out", str(fw_bc),
                "--epochs", "24",
                "--warmup-epochs", "2",
                "--early-stop-patience", "6",
                "--batch-size", "512",
                "--lr", "8.0e-5",
                "--weight-decay", "1e-2",
                "--dropout", "0.10",
                "--save-dropout", "0.0",
                "--label-smoothing", "0.0",
                "--target-temp", f"{target_temp}",
                "--ent-bonus", "0.0",
                "--obs-noise", "0.015",
                "--vf-coef", "0.8",
                "--value-blend", "0.80",
                "--symmetric-value-only",
            ],
            log_dir / f"{mode}_r7_bc.log",
        )

    if not rr_out.exists():
        run_cmd(
            [
                python_exe, "-u", "audit_r5_ppo_milestones.py",
                "--rule-mode", mode,
                "--anchors", "",
                "--milestones", "",
                "--extra-ckpt", f"anchor={source_ckpt}",
                "--extra-ckpt", f"r7_bc={fw_bc}",
                "--games", str(rr_games),
                "--workers", str(workers),
                "--envs-per-worker", str(envs_per_worker),
                "--out", str(rr_out),
            ],
            log_dir / f"{mode}_r7_h2h.log",
        )

    if not gate_out.exists():
        run_cmd(
            [
                python_exe, "-u", "audit_r5_ppo_finalists.py",
                "--rule-mode", mode,
                "--candidates", "r7_bc",
                "--extra-ckpt", f"r7_bc={fw_bc}",
                "--games", str(gate_games),
                "--sparring-games", str(gate_games),
                "--workers", str(workers),
                "--envs-per-worker", str(envs_per_worker),
                "--out", str(gate_out),
            ],
            log_dir / f"{mode}_r7_gate.log",
        )

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    h2h = float(rr_data["matrix"]["r7_bc"]["anchor"]["score"])
    t4 = compute_teacher4(gate_data, "r7_bc")
    d_t4 = t4 - anchor_teacher4
    promoted = bool(h2h >= h2h_min and d_t4 >= t4_delta_min)
    res = {
        "mode": mode,
        "source_annealed": str(source_ckpt),
        "r7_npz": str(fw_npz),
        "blunder_npz": str(blunder_npz),
        "r7_bc": str(fw_bc),
        "h2h_vs_annealed": h2h,
        "anchor_teacher4": anchor_teacher4,
        "r7_teacher4": t4,
        "teacher4_delta": d_t4,
        "promoted_gate_passed": promoted,
        "rr_json": str(rr_out),
        "gate_json": str(gate_out),
    }
    (audit_dir / f"{mode}_r7_summary.json").write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"[{mode}] R7 DONE | H2H={h2h*100:.2f}% T4={t4*100:.2f}% (dT4={d_t4*100:+.2f}pp) gate_passed={promoted}")
    return res


def main() -> None:
    p = argparse.ArgumentParser(description="C70 post-sports R7 (+ optional wild halving + R7)")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--include-wild", action="store_true", help="Explicitly run wild halving+R7 after sports finishes")
    p.add_argument("--poll-sec", type=int, default=120)
    p.add_argument("--candidate-min-upd", type=int, default=400)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--train-envs-per-worker", type=int, default=16)
    p.add_argument("--rr-games", type=int, default=1024)
    p.add_argument("--flywheel-rr-games", type=int, default=2048)
    p.add_argument("--gate-games", type=int, default=256)
    p.add_argument("--target-samples", type=int, default=100000)
    p.add_argument("--blunder-cap", type=int, default=12000)
    p.add_argument("--real-rate", type=float, default=0.30)
    p.add_argument("--replays-per-seed", type=int, default=6)
    p.add_argument("--target-temp", type=float, default=0.85)
    p.add_argument("--h2h-min", type=float, default=0.51)
    p.add_argument("--t4-delta-min", type=float, default=-0.005)
    args = p.parse_args()

    audit_dir = FLYWHEEL_ROOT / "r6_halving_r7_audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    summary: dict[str, Any] = {"started_at": ts(), "include_wild": args.include_wild, "branches": {}}

    # ---- SPORTS ----
    sp_halving = FLYWHEEL_ROOT / "r6_bc_halving_sports"
    wait_for_halving_done(sp_halving, poll_sec=args.poll_sec)
    sp_seed = FLYWHEEL_ROOT / "sports_r6" / "flywheel_r6_sports_bc_6v6.pt"
    sp_sel = select_annealed_champion(
        args.python_exe, "sports", sp_halving, audit_dir, sp_seed,
        min_upd=args.candidate_min_upd, rr_games=args.rr_games, gate_games=args.gate_games,
        workers=args.workers, envs_per_worker=args.envs_per_worker,
    )
    sp_r7 = run_flywheel_r7(
        args.python_exe, "sports", Path(sp_sel["champion_path"]), float(sp_sel["winner"]["teacher4"]),
        FLYWHEEL_ROOT / "sports_r7_halving", audit_dir,
        target_samples=args.target_samples, blunder_cap=args.blunder_cap, real_rate=args.real_rate,
        replays_per_seed=args.replays_per_seed, target_temp=args.target_temp,
        workers=args.workers, envs_per_worker=args.envs_per_worker,
        rr_games=args.flywheel_rr_games, gate_games=args.gate_games,
        h2h_min=args.h2h_min, t4_delta_min=args.t4_delta_min,
    )
    summary["branches"]["sports"] = {"anneal_selection": sp_sel, "r7": sp_r7}

    # ---- WILD (explicit opt-in) ----
    if args.include_wild:
        wi_halving = FLYWHEEL_ROOT / "r6_bc_halving_wild"
        wi_seed = FLYWHEEL_ROOT / "wild_r6" / "flywheel_r6_wild_bc_6v6.pt"
        wi_profile = V6_ROOT / "wild" / "build_profile_wild.json"
        if not (wi_halving / "halving_state.json").exists() or json.loads((wi_halving / "halving_state.json").read_text(encoding="utf-8")).get("status") != "DONE":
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
        wi_sel = select_annealed_champion(
            args.python_exe, "wild", wi_halving, audit_dir, wi_seed,
            min_upd=args.candidate_min_upd, rr_games=args.rr_games, gate_games=args.gate_games,
            workers=args.workers, envs_per_worker=args.envs_per_worker,
        )
        wi_r7 = run_flywheel_r7(
            args.python_exe, "wild", Path(wi_sel["champion_path"]), float(wi_sel["winner"]["teacher4"]),
            FLYWHEEL_ROOT / "wild_r7_halving", audit_dir,
            target_samples=args.target_samples, blunder_cap=args.blunder_cap, real_rate=args.real_rate,
            replays_per_seed=args.replays_per_seed, target_temp=args.target_temp,
            workers=args.workers, envs_per_worker=args.envs_per_worker,
            rr_games=args.flywheel_rr_games, gate_games=args.gate_games,
            h2h_min=args.h2h_min, t4_delta_min=args.t4_delta_min,
        )
        summary["branches"]["wild"] = {"anneal_selection": wi_sel, "r7": wi_r7}

    summary["finished_at"] = ts()
    out_path = audit_dir / "c70_serial_summary.json"
    out_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"ALL DONE -> {out_path}")


if __name__ == "__main__":
    main()
