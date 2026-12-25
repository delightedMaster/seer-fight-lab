"""C70 Dual Serial Pipeline: High-Entropy R7 -> 4-Stage Halving-LR PPO -> KL-Anchored R8 Flywheel.

Runs strictly serially: SPORTS first, then WILD (all stages resumable, skipping
already-completed artifacts):

  Branch 1: SPORTS (seed = sports_r7_kl/flywheel_r7_kl_sports_bc_6v6.pt, va_ent=1.52)
    1. 4-stage halving-LR PPO (0 -> 800 updates, 200/stage, const LR & ent inside each stage)
       into `checkpoints_v7_flywheel/r7_bc_halving_sports/`
    2. Annealed champion selection (upd0400..0800 + best_6v6 vs r7_bc via 1024g RR + 256g Gate)
       -> `r7_bc_halving_sports/champion_annealed_6v6.pt`
    3. KL-anchored R8 Flywheel (`sports_r8_king`, using `real_data_r8_king`):
         - Blunder replay (mcts vs mcts_fast, pt=2.0, label_temp=0.05, label_prior_w=0.40)
         - 100k Alpha flywheel collection (W=3, sims=256, pt=2.0, label_temp=0.05, label_prior_w=0.40)
         - Clean BC distillation (anchor_kl=0.15, cw=0.5, lr=4e-5)
    4. Full audit: 2048g Pure-NN RR + 256g Teacher4 Gate + 64g mirrored `mcts_deep` gauntlet
       comparing `r8_bc` vs `annealed`, `r7_seed`, and current deployed `champion_6v6.pt`.

  Branch 2: WILD (seed = wild_r7_king/flywheel_r7_king_wild_bc_6v6.pt, va_ent=1.48)
    1. 4-stage halving-LR PPO (0 -> 800 updates) into `checkpoints_v7_flywheel/r7_bc_halving_wild/`
    2. Annealed champion selection -> `r7_bc_halving_wild/champion_annealed_6v6.pt`
    3. KL-anchored R8 Flywheel (`wild_r8_king`, using `real_data_r8_king`)
    4. Full audit: 2048g Pure-NN RR + 256g Teacher4 Gate + 64g mirrored `mcts_deep` gauntlet.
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
    print(f"[c70-dual-r8 {ts()}] {msg}", flush=True)


def run_cmd(cmd: list[str], log_file: Path) -> None:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    log(f"RUN: {' '.join(cmd)} -> {log_file}")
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


def pick_real_data_file(real_dir: Path, filename: str) -> Path | None:
    for cand in (
        real_dir / filename,
        FLYWHEEL_ROOT / "real_data_r8_king" / filename,
        FLYWHEEL_ROOT / "real_data_r7_king" / filename,
        FLYWHEEL_ROOT / "real_data_r7" / filename,
    ):
        if cand.exists():
            return cand
    return None


def run_branch(
    *,
    mode: str,
    seed_ckpt: Path,
    deployed_ckpt: Path,
    halving_dir: Path,
    fw_dir: Path,
    audit_dir: Path,
    real_dir: Path,
    args: argparse.Namespace,
) -> dict[str, Any]:
    profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    for req in (seed_ckpt, deployed_ckpt, profile):
        if not req.exists():
            raise FileNotFoundError(f"[{mode}] Missing required input: {req}")

    halving_dir.mkdir(parents=True, exist_ok=True)
    fw_dir.mkdir(parents=True, exist_ok=True)
    audit_dir.mkdir(parents=True, exist_ok=True)
    sparring_rate = 0.50 if mode == "sports" else 0.55

    log(
        f"================ START BRANCH [{mode.upper()}] ================\n"
        f"  seed_ckpt     = {seed_ckpt}\n"
        f"  deployed_ckpt = {deployed_ckpt}\n"
        f"  halving_dir   = {halving_dir}\n"
        f"  fw_dir        = {fw_dir}\n"
        f"  real_dir      = {real_dir}"
    )

    # 1. 4-stage halving-LR PPO (0 -> 800 updates)
    state_path = halving_dir / "halving_state.json"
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
                "--mode", mode,
                "--seed-ckpt", str(seed_ckpt),
                "--build-profile", str(profile),
                "--save-dir", str(halving_dir),
                "--stage-updates", str(args.stage_updates),
                "--lrs", args.lrs,
                "--ent-coefs", args.ent_coefs,
                "--clip-eps-list", args.clip_eps_list,
                "--kl-coef", f"{args.kl_coef}",
                "--kl-refresh-every", str(args.kl_refresh_every),
                "--sparring-rate", f"{sparring_rate}",
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.train_envs_per_worker),
                "--eval-workers", "4",
                "--eval-interval", "20",
                "--save-milestone-every", "50",
                "--eval-episodes", "64",
                "--eval-teacher", "64",
                "--eval-sparring", "64",
            ],
            audit_dir / "logs" / f"{mode}_halving.log",
        )
    else:
        log(f"[{mode}] Skipping 4-stage halving (already DONE in {state_path}).")

    # 2. Annealed champion selection (1024g RR + 256g Gate)
    sel = select_annealed_champion(
        args.python_exe, mode, halving_dir, audit_dir, seed_ckpt,
        min_upd=args.candidate_min_upd, rr_games=args.rr_games, gate_games=args.gate_games,
        workers=args.mcts_workers, envs_per_worker=args.envs_per_worker,
    )
    src_ckpt = Path(sel["champion_path"])
    anchor_t4 = float(sel["winner"]["teacher4"])

    # 3. KL-anchored R8 Flywheel
    real_teams = pick_real_data_file(real_dir, f"real_teams_{mode}.json")
    blunder_seeds = pick_real_data_file(real_dir, f"blunder_seeds_{mode}.json")
    blunder_npz = fw_dir / f"blunder_replay_{mode}_r8_king.npz"
    fw_npz = fw_dir / f"flywheel_r8_king_{mode}_mcts.npz"
    fw_bc = fw_dir / f"flywheel_r8_king_{mode}_bc_6v6.pt"
    rr_out = fw_dir / f"{mode}_r8_king_rr_{args.flywheel_rr_games}g.json"
    gate_out = fw_dir / f"{mode}_r8_king_gate_{args.gate_games}g.json"
    deep_out = fw_dir / f"deep_mcts_gauntlet_{args.deep_mcts_pairs * 2}g.json"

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
                "--rule-mode", mode,
                "--build-mode", "resist_only",
                "--build-profile", str(profile),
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

    # 4. Audits: Pure-NN RR + Teacher4 Gate + Deep-MCTS Gauntlet
    same_deployed = seed_ckpt.resolve() == deployed_ckpt.resolve()
    eval_ckpts: list[tuple[str, Path]] = [
        ("r8_bc", fw_bc),
        ("annealed", src_ckpt),
        ("r7_seed", seed_ckpt),
    ]
    if not same_deployed:
        eval_ckpts.append(("deployed_r7", deployed_ckpt))

    if not rr_out.exists():
        rr_cmd = [
            args.python_exe, "-u", "audit_r5_ppo_milestones.py",
            "--rule-mode", mode,
            "--anchors", "",
            "--milestones", "",
            "--games", str(args.flywheel_rr_games),
            "--workers", str(args.mcts_workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--out", str(rr_out),
        ]
        for label, cpath in eval_ckpts:
            rr_cmd += ["--extra-ckpt", f"{label}={cpath}"]
        run_cmd(rr_cmd, fw_dir / "04_rr.log")

    if not gate_out.exists():
        gate_cmd = [
            args.python_exe, "-u", "audit_r5_ppo_finalists.py",
            "--rule-mode", mode,
            "--candidates", ",".join(lbl for lbl, _ in eval_ckpts),
            "--games", str(args.gate_games),
            "--sparring-games", str(args.gate_games),
            "--workers", str(args.mcts_workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--out", str(gate_out),
        ]
        for label, cpath in eval_ckpts:
            gate_cmd += ["--extra-ckpt", f"{label}={cpath}"]
        run_cmd(gate_cmd, fw_dir / "05_gate.log")

    if not deep_out.exists():
        deep_cmd = [
            args.python_exe, "-u", "bench_deep_mcts_rr.py",
            "--rule-mode", mode,
            "--build-profile", str(profile),
            "--challenger", "r8_bc",
            "--preset", args.deep_mcts_preset,
            "--prior-temp", f"{args.prior_temp}",
            "--pairs", str(args.deep_mcts_pairs),
            "--workers", str(args.deep_workers),
            "--envs-per-worker", "2",
            "--out", str(deep_out),
        ]
        for label, cpath in eval_ckpts:
            deep_cmd += ["--ckpt", f"{label}={cpath}"]
        run_cmd(deep_cmd, fw_dir / "06_deep_mcts_gauntlet.log")

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    deep_data = json.loads(deep_out.read_text(encoding="utf-8"))

    r8_t4 = compute_teacher4(gate_data, "r8_bc")
    r8_vs_ann = float(rr_data["matrix"]["r8_bc"]["annealed"]["score"])
    r8_vs_seed = float(rr_data["matrix"]["r8_bc"]["r7_seed"]["score"])
    r8_vs_dep = float(rr_data["matrix"]["r8_bc"]["deployed_r7"]["score"]) if not same_deployed else r8_vs_seed

    deep_scores: dict[str, float] = {}
    for m in deep_data.get("matchups", []):
        if m["a"] == "r8_bc":
            deep_scores[m["b"]] = float(m["score_a"])
        elif m["b"] == "r8_bc":
            deep_scores[m["a"]] = float(m["score_b"])

    summary = {
        "finished_at": ts(),
        "mode": mode,
        "seed_ckpt": str(seed_ckpt),
        "deployed_ckpt": str(deployed_ckpt),
        "source_annealed": str(src_ckpt),
        "r8_bc": str(fw_bc),
        "real_teams": str(real_teams) if real_teams else None,
        "blunder_seeds": str(blunder_seeds) if blunder_seeds else None,
        "pure_nn_vs_annealed": r8_vs_ann,
        "pure_nn_vs_r7_seed": r8_vs_seed,
        "pure_nn_vs_deployed_r7": r8_vs_dep,
        "anchor_teacher4": anchor_t4,
        "r8_teacher4": r8_t4,
        "teacher4_delta": r8_t4 - anchor_t4,
        "deep_mcts_preset": args.deep_mcts_preset,
        "deep_mcts_scores": deep_scores,
        "deep_mcts_ranking": deep_data.get("ranking"),
        "rr_json": str(rr_out),
        "gate_json": str(gate_out),
        "deep_mcts_json": str(deep_out),
    }
    sum_path = fw_dir / f"{mode}_r8_king_summary.json"
    sum_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(
        f"DONE BRANCH [{mode.upper()}] | PureNN vs_ann={r8_vs_ann*100:.2f}% vs_seed={r8_vs_seed*100:.2f}% "
        f"vs_dep={r8_vs_dep*100:.2f}% | T4={r8_t4*100:.2f}% (dT4={(r8_t4-anchor_t4)*100:+.2f}pp) | "
        f"DeepMCTS={ {k: f'{v*100:.2f}%' for k, v in deep_scores.items()} } -> {sum_path}"
    )
    return summary


def main() -> None:
    p = argparse.ArgumentParser(description="C70 Dual Serial High-Entropy R7 -> 4-stage Halving -> R8 Flywheel (Sports then Wild)")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--branches", type=str, default="sports,wild", help="Comma-separated execution order (default: sports,wild)")
    p.add_argument("--sports-seed", type=str, default=str(FLYWHEEL_ROOT / "sports_r7_kl" / "flywheel_r7_kl_sports_bc_6v6.pt"))
    p.add_argument("--wild-seed", type=str, default=str(FLYWHEEL_ROOT / "wild_r7_king" / "flywheel_r7_king_wild_bc_6v6.pt"))
    p.add_argument("--real-data-dir", type=str, default=str(FLYWHEEL_ROOT / "real_data_r8_king"))
    p.add_argument("--stage-updates", type=int, default=200)
    p.add_argument("--lrs", type=str, default="2e-5,1e-5,5e-6,2.5e-6")
    p.add_argument("--ent-coefs", type=str, default="0.006,0.004,0.003,0.002")
    p.add_argument("--clip-eps-list", type=str, default="0.10,0.10,0.08,0.08")
    p.add_argument("--kl-coef", type=float, default=0.01)
    p.add_argument("--kl-refresh-every", type=int, default=80)
    p.add_argument("--workers", type=int, default=48)
    p.add_argument("--mcts-workers", type=int, default=40)
    p.add_argument("--deep-workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--train-envs-per-worker", type=int, default=11)
    p.add_argument("--candidate-min-upd", type=int, default=400)
    p.add_argument("--rr-games", type=int, default=1024)
    p.add_argument("--flywheel-rr-games", type=int, default=2048)
    p.add_argument("--gate-games", type=int, default=256)
    p.add_argument("--deep-mcts-pairs", type=int, default=32)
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

    real_dir = Path(args.real_data_dir)
    audit_dir = FLYWHEEL_ROOT / "r7_halving_r8_audit"
    audit_dir.mkdir(parents=True, exist_ok=True)

    branches = [b.strip().lower() for b in args.branches.split(",") if b.strip()]
    results: dict[str, Any] = {}
    for mode in branches:
        if mode == "sports":
            results["sports"] = run_branch(
                mode="sports",
                seed_ckpt=Path(args.sports_seed),
                deployed_ckpt=V6_ROOT / "sports" / "champion_6v6.pt",
                halving_dir=FLYWHEEL_ROOT / "r7_bc_halving_sports",
                fw_dir=FLYWHEEL_ROOT / "sports_r8_king",
                audit_dir=audit_dir,
                real_dir=real_dir,
                args=args,
            )
        elif mode == "wild":
            results["wild"] = run_branch(
                mode="wild",
                seed_ckpt=Path(args.wild_seed),
                deployed_ckpt=V6_ROOT / "wild" / "champion_6v6.pt",
                halving_dir=FLYWHEEL_ROOT / "r7_bc_halving_wild",
                fw_dir=FLYWHEEL_ROOT / "wild_r8_king",
                audit_dir=audit_dir,
                real_dir=real_dir,
                args=args,
            )
        else:
            raise ValueError(f"Unknown branch: {mode}")

    master_summary = {
        "finished_at": ts(),
        "branches": branches,
        "real_data_dir": str(real_dir),
        "results": results,
    }
    out_path = audit_dir / "dual_r8_summary.json"
    out_path.write_text(json.dumps(master_summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"ALL_DONE -> {out_path}")


if __name__ == "__main__":
    main()
