"""Resumable V8-R2 Sports-Only Pipeline (`rl/run_v8_r2_sports_pipeline.py`):

  Stage 0: Curate today's fresh Sports captures (`D:\\seer-fight-record\\captures`) and merge
           with existing King-tier Sports real teams & blunder seeds (strictly Sports only).
  Stage 1: Sweet-Spot Medium-Entropy PPO (Sports only, 2 stages x 200u = 400 updates)
           warm-started from `v8_r1_sports_bc_tuned_6v6.pt` (preserving V8 5-head architecture,
           auto-expanding obs dims 42/171 -> 46/173 for Tree Sea & Wuwei Guali, and training
           on the updated 37-legal-core Sports pool including 玛洛迪斯 & 无为觉者).
           Uses medium entropy (`ent_coef=0.010 -> 0.008`, `kl_coef=0.015`) so policy entropy
           settles inside the MCTS-First green sweet spot (`H in [1.10, 1.55]`) instead of
           collapsing to `<0.65`.
  Stage 2: L0 MCTS-Readiness Sweet-Spot Selection (`eval_mcts_probe.py`) + 64g L1 fast MCTS
           confirmation to pick the best PPO seed for R2 Flywheel (`ppo_sweetspot_champion_6v6.pt`).
  Stage 3: V8-R2 Sports PCR Deep-MCTS Flywheel (using today's merged Sports real_teams & blunder_seeds):
           - Blunder Replay (`replay_blunder_flywheel.py`, mcts_deep vs mcts_fast)
           - 160k KataGo PCR Deep-MCTS collection (`W=6, sims=1200, d=7, PCR=0.25`)
           - V8 5-Head BC Distillation (`train_bc.py --v8-heads --surprise-weight 0.50 --anchor-kl 0.12`)
  Stage 4: Final L0 Probe + 64g Mirrored V8-Clean Deep-MCTS H2H (`v8_r2_bc` vs `v8_r1_tuned` & `r7_champ`).

Every stage checks its output artifact before running, so interrupted runs resume cleanly.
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
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
FLYWHEEL_V7_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"
V8_ROOT = RL_DIR / "checkpoints_v8"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[v8-r2-sports {ts()}] {msg}", flush=True)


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


def merge_sports_real_data(today_dir: Path, prev_dir: Path, merged_dir: Path) -> tuple[Path, Path]:
    """Merge today's freshly extracted Sports teams & blunder seeds with prior King-tier Sports data."""
    merged_dir.mkdir(parents=True, exist_ok=True)
    out_teams = merged_dir / "real_teams_sports.json"
    out_seeds = merged_dir / "blunder_seeds_sports.json"

    # 1. Merge real_teams_sports.json (dedupe by ordered pet_ids preserving lead slot 0)
    teams_by_key: dict[tuple[int, ...], dict[str, Any]] = {}
    for src_label, src_path, boost in (
        ("prev", prev_dir / "real_teams_sports.json", 1.0),
        ("today", today_dir / "real_teams_sports.json", 1.25),
    ):
        if not src_path.exists():
            continue
        raw = json.loads(src_path.read_text(encoding="utf-8"))
        for entry in raw.get("teams", []):
            pids = [int(x) for x in (entry.get("pet_ids") or [])]
            if len(pids) < 4:
                continue
            key = tuple(pids[:6])
            w = float(entry.get("weight", 1.0)) * boost
            app = int(entry.get("appearances", 1))
            if key not in teams_by_key:
                teams_by_key[key] = {
                    **entry,
                    "pet_ids": list(key),
                    "weight": round(w, 3),
                    "appearances": app,
                    "complete": bool(entry.get("complete", len(key) >= 6)),
                }
            else:
                cur = teams_by_key[key]
                cur["weight"] = round(max(float(cur["weight"]), w), 3)
                cur["appearances"] = max(int(cur["appearances"]), app)
                if entry.get("complete") or len(key) >= 6:
                    cur["complete"] = True

    merged_teams = sorted(
        teams_by_key.values(),
        key=lambda x: (-float(x.get("weight", 0.0)), -int(x.get("appearances", 0))),
    )
    out_teams.write_text(
        json.dumps(
            {
                "rule_mode": "sports",
                "generated_at": datetime.now().isoformat(timespec="seconds"),
                "sources": [str(today_dir / "real_teams_sports.json"), str(prev_dir / "real_teams_sports.json")],
                "num_unique_teams": len(merged_teams),
                "teams": merged_teams,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    # 2. Merge blunder_seeds_sports.json (dedupe by (battle_file, round), prefer today's fresher seeds)
    seeds_by_key: dict[tuple[Any, ...], dict[str, Any]] = {}
    for src_path in (prev_dir / "blunder_seeds_sports.json", today_dir / "blunder_seeds_sports.json"):
        if not src_path.exists():
            continue
        raw = json.loads(src_path.read_text(encoding="utf-8"))
        for sd in raw.get("seeds", []):
            key = (
                sd.get("battle_file") or sd.get("seed_id"),
                int(sd.get("battle_id") or 0),
                int(sd.get("round") or 0),
            )
            seeds_by_key[key] = sd

    merged_seeds = sorted(
        seeds_by_key.values(),
        key=lambda x: -abs(float(x.get("orig_drop") or 0.0)),
    )
    out_seeds.write_text(
        json.dumps(
            {
                "rule_mode": "sports",
                "generated_at": datetime.now().isoformat(timespec="seconds"),
                "sources": [str(today_dir / "blunder_seeds_sports.json"), str(prev_dir / "blunder_seeds_sports.json")],
                "num_seeds": len(merged_seeds),
                "seeds": merged_seeds,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    log(
        f"Merged Sports real data: teams={len(merged_teams)} (complete6={sum(1 for t in merged_teams if t.get('complete'))}), "
        f"blunder_seeds={len(merged_seeds)} -> {merged_dir}"
    )
    return out_teams, out_seeds


def score_sweetspot_l0(entry: dict[str, Any]) -> tuple[int, float]:
    """Rank PPO candidates strictly prioritizing the V8 MCTS-First green sweet spot."""
    ent = float(entry.get("pol_ent", 0.0))
    rec6 = float(entry.get("pol_rec6_clear", 0.0))
    ece = float(entry.get("val_ece_z", 1.0))
    brier = float(entry.get("val_brier_z", 1.0))
    ndcg = float(entry.get("pol_ndcg6", 0.0))
    maxp = float(entry.get("pol_maxp", 0.0))

    in_green = (1.05 <= ent <= 1.58) and (rec6 >= 0.980) and (ece <= 0.025) and (0.38 <= maxp <= 0.65)
    not_red = (ent >= 0.75) and (ent <= 1.72) and (rec6 >= 0.975) and (ece <= 0.038)
    tier = 2 if in_green else (1 if not_red else 0)

    # Higher is better: reward low Brier_z, high NDCG@6, low ECE, and closeness to H=1.35 sweet center
    ent_pen = 0.015 * abs(ent - 1.35)
    composite = -brier + 0.25 * ndcg - 0.50 * ece - ent_pen
    return tier, composite


def run_single_round(
    args: argparse.Namespace,
    *,
    round_num: int,
    seed_ckpt: Path,
    prev_label: str,
    out_dir: Path,
    r1_ckpt: Path,
    r7_champ: Path,
    profile: Path,
    probe_data: Path,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    r_tag = f"r{round_num}"
    prev_tag = f"r{round_num - 1}"
    round_seed = int(args.seed) + (round_num - 2) * 1000
    v8_round_ckpt_fast = out_dir / f"v8_{r_tag}_sports_bc_6v6.pt"
    sum_path_fast = out_dir / f"v8_{r_tag}_sports_summary.json"
    if v8_round_ckpt_fast.exists() and sum_path_fast.exists():
        log(f"[{r_tag.upper()}] Round already complete ({v8_round_ckpt_fast.name} & {sum_path_fast.name} exist) -> skipping")
        return v8_round_ckpt_fast

    for req in (seed_ckpt, profile):
        if not req.exists():
            raise FileNotFoundError(f"Missing required input for {r_tag.upper()}: {req}")

    t_all = time.time()
    log(
        f"================ START V8-{r_tag.upper()} SPORTS-ONLY PIPELINE ================\n"
        f"  round        = {round_num}\n"
        f"  seed_ckpt    = {seed_ckpt} ({prev_label})\n"
        f"  captures_dir = {args.captures_dir} (min_date={args.sports_min_date})\n"
        f"  PPO          = {args.ppo_lrs} | ent={args.ppo_ent_coefs} | kl={args.ppo_kl_coef} | {args.ppo_stage_updates}u/stage\n"
        f"  Flywheel {r_tag.upper()}  = PCR(p={args.pcr_full_prob}, W={args.num_worlds}, s={args.simulations}, d={args.max_depth}, target={args.target_samples:,})\n"
        f"  out_dir      = {out_dir}"
    )

    # ------------------------------------------------------------------
    # Stage 0: Curate fresh Sports captures & merge with prior King data
    # ------------------------------------------------------------------
    today_real_dir = out_dir / "real_data_today"
    merged_real_dir = out_dir / "real_data_merged"
    merged_teams = merged_real_dir / "real_teams_sports.json"
    merged_seeds = merged_real_dir / "blunder_seeds_sports.json"
    if not (merged_teams.exists() and merged_seeds.exists()):
        run_cmd(
            [
                args.python_exe, "-u", "extract_real_ladder_data.py",
                "--captures-dir", str(args.captures_dir),
                "--sports-ckpt", str(seed_ckpt),
                "--sports-min-date", str(args.sports_min_date),
                "--out-dir", str(today_real_dir),
            ],
            out_dir / "00_extract_real_sports.log",
        )
        merge_sports_real_data(
            today_real_dir,
            FLYWHEEL_V7_ROOT / "real_data_r8_king",
            merged_real_dir,
        )
    else:
        log(f"[{r_tag.upper()}] Stage 0 skipped (merged Sports real data already exists: {merged_real_dir})")

    # ------------------------------------------------------------------
    # Stage 1: Sweet-Spot Medium-Entropy PPO (Sports only, 2 x 200u = 400u)
    # ------------------------------------------------------------------
    ppo_dir = out_dir / "ppo_sweetspot_sports"
    ppo_state_path = ppo_dir / "halving_state.json"
    ppo_done = False
    if ppo_state_path.exists():
        try:
            ppo_done = json.loads(ppo_state_path.read_text(encoding="utf-8")).get("status") == "DONE"
        except Exception:
            ppo_done = False

    if not ppo_done:
        run_cmd(
            [
                args.python_exe, "-u", "run_r6bc_halving_ladder.py",
                "--python-exe", args.python_exe,
                "--mode", "sports",
                "--seed-ckpt", str(seed_ckpt),
                "--build-profile", str(profile),
                "--save-dir", str(ppo_dir),
                "--stage-updates", str(args.ppo_stage_updates),
                "--lrs", args.ppo_lrs,
                "--ent-coefs", args.ppo_ent_coefs,
                "--clip-eps-list", args.ppo_clip_eps_list,
                "--kl-coef", f"{args.ppo_kl_coef}",
                "--kl-refresh-every", str(args.ppo_kl_refresh_every),
                "--sparring-rate", "0.50",
                "--workers", str(args.ppo_workers),
                "--envs-per-worker", str(args.ppo_envs_per_worker),
                "--teacher-total", "0",
                "--teacher-d1-total", str(args.ppo_teacher_d1_total),
                "--eval-workers", "4",
                "--eval-interval", "20",
                "--save-milestone-every", "50",
                "--eval-episodes", "64",
                "--eval-teacher", "64",
                "--eval-sparring", "64",
            ],
            out_dir / "01_ppo_sweetspot.log",
        )
    else:
        log(f"[{r_tag.upper()}] Stage 1 skipped (PPO already DONE in {ppo_state_path})")

    # ------------------------------------------------------------------
    # Stage 2: L0 Sweet-Spot Selection for Flywheel Seed
    # ------------------------------------------------------------------
    ppo_champ = ppo_dir / "ppo_sweetspot_champion_6v6.pt"
    ppo_l0_json = out_dir / "l0_probe_ppo_sweetspot.json"
    if not ppo_champ.exists():
        cands: list[tuple[str, Path]] = []
        for u in (50, 100, 150, 200, 250, 300, 350, 400):
            for prefix in ("upd", "ema_upd"):
                cp = ppo_dir / f"{prefix}{u:04d}_6v6.pt"
                if cp.exists():
                    cands.append((f"{prefix}{u}", cp))
        for nm in ("best_6v6.pt", "latest_6v6.pt"):
            cp = ppo_dir / nm
            if cp.exists():
                cands.append((nm.replace("_6v6.pt", ""), cp))

        chosen_path = seed_ckpt
        if cands and probe_data.exists():
            ckpt_args = [f"{prev_label}={seed_ckpt}"] + [f"{nm}={cp}" for nm, cp in cands]
            run_cmd(
                [
                    args.python_exe, "-u", "eval_mcts_probe.py",
                    "--data", str(probe_data),
                    "--max-samples", "20000",
                    *[x for arg in ckpt_args for x in ("--ckpt", arg)],
                    "--out", str(ppo_l0_json),
                ],
                out_dir / "02_l0_select_ppo.log",
            )
            l0_rows = json.loads(ppo_l0_json.read_text(encoding="utf-8"))
            cand_names = {nm for nm, _ in cands}
            ppo_rows = [r for r in l0_rows if r.get("name") in cand_names]
            if ppo_rows:
                ppo_rows.sort(key=score_sweetspot_l0, reverse=True)
                winner = ppo_rows[0]
                chosen_path = Path(winner["ckpt"])
                log(
                    f"[{r_tag.upper()}] Selected PPO sweet-spot champion: {winner['name']} "
                    f"(ent={winner.get('pol_ent'):.3f}, maxP={winner.get('pol_maxp'):.3f}, "
                    f"rec6={winner.get('pol_rec6_clear'):.4f}, ndcg6={winner.get('pol_ndcg6'):.4f}, "
                    f"brier_z={winner.get('val_brier_z'):.4f}, ece_z={winner.get('val_ece_z'):.4f})"
                )
        elif cands:
            chosen_path = cands[-1][1]
        shutil.copy2(chosen_path, ppo_champ)
        log(f"[{r_tag.upper()}] Copied selected PPO champion -> {ppo_champ}")
    else:
        log(f"[{r_tag.upper()}] Stage 2 skipped (ppo_champ already exists: {ppo_champ})")

    # ------------------------------------------------------------------
    # Stage 3A: Real King-tier Blunder Replay (with merged Sports seeds)
    # ------------------------------------------------------------------
    blunder_npz = out_dir / f"blunder_replay_v8_{r_tag}_sports.npz"
    if merged_seeds.exists() and not blunder_npz.exists():
        run_cmd(
            [
                args.python_exe, "-u", "replay_blunder_flywheel.py",
                "--seeds-file", str(merged_seeds),
                "--ckpt", str(ppo_champ),
                "--search-preset", "mcts_deep",
                "--opp-preset", "mcts_fast",
                "--prior-temp", "2.0",
                "--label-temp", "0.05",
                "--label-prior-weight", "0.40",
                "--replays-per-seed", str(args.replays_per_seed),
                "--workers", str(args.mcts_workers),
                "--envs-per-worker", str(args.mcts_envs_per_worker),
                "--rule-mode", "sports",
                "--build-mode", "resist_only",
                "--build-profile", str(profile),
                "--pool-mode", "core_vs_sparring",
                "--nn-batch-size", "1024",
                "--seed", str(round_seed + 11),
                "--out", str(blunder_npz),
            ],
            out_dir / "03a_blunder_replay.log",
        )
    else:
        log(f"[{r_tag.upper()}] Stage 3A skipped (blunder_npz exists={blunder_npz.exists()})")

    # ------------------------------------------------------------------
    # Stage 3B: KataGo PCR Deep-MCTS Flywheel Collection (160k, Sports only)
    # ------------------------------------------------------------------
    pcr_npz = out_dir / f"flywheel_v8_{r_tag}_sports_pcr.npz"
    if not pcr_npz.exists():
        collect_cmd = [
            args.python_exe, "-u", "collect_alpha_flywheel.py",
            "--ckpt", str(ppo_champ),
            "--search-preset", "mcts_deep",
            "--num-worlds", str(args.num_worlds),
            "--simulations", str(args.simulations),
            "--max-depth", str(args.max_depth),
            "--prior-temp", "2.0",
            "--label-temp", "0.05",
            "--label-prior-weight", "0.40",
            "--pcr-full-prob", f"{args.pcr_full_prob}",
            "--pcr-fast-sims", "48",
            "--pcr-fast-worlds", "2",
            "--pcr-fast-depth", "4",
            "--target-samples", str(args.target_samples),
            "--save-every", "25000",
            "--workers", str(args.mcts_workers),
            "--envs-per-worker", str(args.mcts_envs_per_worker),
            "--team-size", "6",
            "--rule-mode", "sports",
            "--build-mode", "resist_only",
            "--build-profile", str(profile),
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", "0.50",
            "--sparring-max", "2",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--seed", str(round_seed + 22),
            "--out", str(pcr_npz),
        ]
        if merged_teams.exists() and args.real_teams_rate > 0.0:
            collect_cmd += ["--real-teams-file", str(merged_teams), "--real-teams-rate", f"{args.real_teams_rate}"]
        run_cmd(collect_cmd, out_dir / "03b_pcr_collect.log")
    else:
        log(f"[{r_tag.upper()}] Stage 3B skipped (pcr_npz already exists: {pcr_npz})")

    # ------------------------------------------------------------------
    # Stage 3C: V8 5-Head BC Distillation (Sports only)
    # ------------------------------------------------------------------
    v8_round_ckpt = out_dir / f"v8_{r_tag}_sports_bc_6v6.pt"
    if not v8_round_ckpt.exists():
        data_args = [str(pcr_npz)]
        if args.blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{args.blunder_cap}")
        run_cmd(
            [
                args.python_exe, "-u", "train_bc.py",
                "--data", *data_args,
                "--init-ckpt", str(ppo_champ),
                "--out", str(v8_round_ckpt),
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
                "--seed", str(round_seed + 33),
            ],
            out_dir / "03c_train_bc.log",
        )
    else:
        log(f"[{r_tag.upper()}] Stage 3C skipped (v8_round_ckpt already exists: {v8_round_ckpt})")

    # ------------------------------------------------------------------
    # Stage 4: Final L0 Probe + 64g Mirrored V8-Clean Deep-MCTS H2H
    # ------------------------------------------------------------------
    final_l0_json = out_dir / f"l0_probe_v8_{r_tag}_sports.json"
    if probe_data.exists() and not final_l0_json.exists():
        ck_list: list[str] = []
        if r7_champ.exists():
            ck_list.append(f"r7_champ={r7_champ}")
        if r1_ckpt.exists() and r1_ckpt.resolve() != seed_ckpt.resolve():
            ck_list.append(f"v8_r1_tuned={r1_ckpt}")
        ck_list += [f"{prev_label}={seed_ckpt}", f"ppo_sweetspot={ppo_champ}", f"v8_{r_tag}_bc={v8_round_ckpt}"]
        run_cmd(
            [
                args.python_exe, "-u", "eval_mcts_probe.py",
                "--data", str(probe_data),
                "--max-samples", "20000",
                *[x for item in ck_list for x in ("--ckpt", item)],
                "--out", str(final_l0_json),
            ],
            out_dir / "04a_final_l0_probe.log",
        )

    h2h_vs_prev = out_dir / f"h2h_v8_{r_tag}_vs_{prev_tag}_{args.h2h_games}g.json"
    if not h2h_vs_prev.exists():
        run_cmd(
            [
                args.python_exe, "-u", "benchmark_v8_search.py",
                "--ckpt", str(v8_round_ckpt),
                "--ckpt-b", str(seed_ckpt),
                "--label-a", f"v8_{r_tag}_sports",
                "--label-b", prev_label,
                "--rule-mode", "sports",
                "--build-profile", str(profile),
                "--preset-a", "v8_clean",
                "--preset-b", "v8_clean",
                "--worlds-a", "6",
                "--worlds-b", "6",
                "--sims-a", "600",
                "--sims-b", "600",
                "--depth-a", "6",
                "--depth-b", "6",
                "--games", str(args.h2h_games),
                "--workers", "16",
                "--envs-per-worker", "2",
                "--seed", str(round_seed + 44),
                "--out", str(h2h_vs_prev),
            ],
            out_dir / f"04b_h2h_vs_{prev_tag}.log",
        )

    h2h_vs_r7 = out_dir / f"h2h_v8_{r_tag}_vs_r7_{args.h2h_games}g.json"
    if r7_champ.exists() and not h2h_vs_r7.exists():
        run_cmd(
            [
                args.python_exe, "-u", "benchmark_v8_search.py",
                "--ckpt", str(v8_round_ckpt),
                "--ckpt-b", str(r7_champ),
                "--label-a", f"v8_{r_tag}_sports",
                "--label-b", "r7_sports_champ",
                "--rule-mode", "sports",
                "--build-profile", str(profile),
                "--preset-a", "v8_clean",
                "--preset-b", "v8_clean",
                "--worlds-a", "6",
                "--worlds-b", "6",
                "--sims-a", "600",
                "--sims-b", "600",
                "--depth-a", "6",
                "--depth-b", "6",
                "--games", str(args.h2h_games),
                "--workers", "16",
                "--envs-per-worker", "2",
                "--seed", str(round_seed + 55),
                "--out", str(h2h_vs_r7),
            ],
            out_dir / "04c_h2h_vs_r7.log",
        )

    summary = {
        "mode": "sports",
        "round": round_num,
        "finished_at": ts(),
        "elapsed_min": round((time.time() - t_all) / 60.0, 1),
        "seed_ckpt": str(seed_ckpt),
        "ppo_sweetspot_ckpt": str(ppo_champ),
        "v8_round_ckpt": str(v8_round_ckpt),
        "merged_real_teams": str(merged_teams),
        "merged_blunder_seeds": str(merged_seeds),
        "l0_results": json.loads(final_l0_json.read_text(encoding="utf-8")) if final_l0_json.exists() else None,
        "h2h_vs_prev": json.loads(h2h_vs_prev.read_text(encoding="utf-8")) if h2h_vs_prev.exists() else None,
        "h2h_vs_r7": json.loads(h2h_vs_r7.read_text(encoding="utf-8")) if h2h_vs_r7.exists() else None,
    }
    sum_path = out_dir / f"v8_{r_tag}_sports_summary.json"
    sum_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"================ ALL DONE V8-{r_tag.upper()} SPORTS -> {sum_path} (elapsed={summary['elapsed_min']:.1f}m) ================")
    return v8_round_ckpt


def main() -> None:
    p = argparse.ArgumentParser(description="V8-R2+ Continuous Sports-Only Sweet-Spot PPO -> PCR Flywheel Pipeline")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--captures-dir", type=str, default=r"D:\seer-fight-record\captures")
    p.add_argument("--sports-min-date", type=str, default="2026-12-18")
    p.add_argument(
        "--seed-ckpt",
        type=str,
        default=str(V8_ROOT / "r1_sports" / "v8_r1_sports_bc_tuned_6v6.pt"),
        help="Starting V8-R1 sports champion",
    )
    p.add_argument("--out-dir", type=str, default=str(V8_ROOT / "r2_sports"))
    p.add_argument("--start-round", type=int, default=2)
    p.add_argument(
        "--loop-until",
        type=str,
        default="2026-12-26 18:00:00",
        help="After each round finishes, if local time < loop-until, continue to next round (R3, R4, ...). Empty disables loop.",
    )
    p.add_argument("--max-rounds", type=int, default=10)
    # Sweet-spot medium-entropy PPO (2 stages x 200u = 400 updates)
    p.add_argument("--ppo-stage-updates", type=int, default=200)
    p.add_argument("--ppo-lrs", type=str, default="1.5e-5,7.5e-6")
    p.add_argument("--ppo-ent-coefs", type=str, default="0.010,0.008")
    p.add_argument("--ppo-clip-eps-list", type=str, default="0.10,0.08")
    p.add_argument("--ppo-kl-coef", type=float, default=0.015)
    p.add_argument("--ppo-kl-refresh-every", type=int, default=80)
    p.add_argument("--ppo-workers", type=int, default=44)
    p.add_argument("--ppo-envs-per-worker", type=int, default=11)
    p.add_argument("--ppo-teacher-d1-total", type=int, default=44)
    # PCR Deep-MCTS Flywheel
    p.add_argument("--mcts-workers", type=int, default=22)
    p.add_argument("--mcts-envs-per-worker", type=int, default=2)
    p.add_argument("--target-samples", type=int, default=160000)
    p.add_argument("--num-worlds", type=int, default=6)
    p.add_argument("--simulations", type=int, default=1200)
    p.add_argument("--max-depth", type=int, default=7)
    p.add_argument("--pcr-full-prob", type=float, default=0.25)
    p.add_argument("--replays-per-seed", type=int, default=4)
    p.add_argument("--blunder-cap", type=int, default=15000)
    p.add_argument("--real-teams-rate", type=float, default=0.30)
    p.add_argument("--bc-lr", type=float, default=1.2e-4)
    p.add_argument("--bc-epochs", type=int, default=24)
    p.add_argument("--anchor-kl", type=float, default=0.12)
    p.add_argument("--surprise-weight", type=float, default=0.50)
    p.add_argument("--h2h-games", type=int, default=64)
    p.add_argument("--seed", type=int, default=20261226)
    args = p.parse_args()

    base_out_dir = Path(args.out_dir)
    r1_ckpt = Path(args.seed_ckpt)
    r7_champ = V6_ROOT / "sports" / "champion_6v6.pt"
    profile = V6_ROOT / "sports" / "build_profile_sports.json"
    probe_data = FLYWHEEL_V7_ROOT / "sports_r7_kl" / "flywheel_r7_kl_sports_mcts.npz"

    deadline: datetime | None = None
    if args.loop_until.strip():
        deadline = datetime.strptime(args.loop_until.strip(), "%Y-%m-%d %H:%M:%S")
        log(f"Continuous Sports loop enabled: will start next round (R3, R4, ...) whenever round ends before {deadline}")

    cur_round = int(args.start_round)
    cur_seed_ckpt = r1_ckpt
    cur_prev_label = "v8_r1_sports_tuned" if cur_round == 2 else f"v8_r{cur_round - 1}_sports"
    completed: list[dict[str, Any]] = []

    while True:
        cur_out_dir = base_out_dir if cur_round == int(args.start_round) else (base_out_dir.parent / f"r{cur_round}_sports")
        next_bc_ckpt = run_single_round(
            args,
            round_num=cur_round,
            seed_ckpt=cur_seed_ckpt,
            prev_label=cur_prev_label,
            out_dir=cur_out_dir,
            r1_ckpt=r1_ckpt,
            r7_champ=r7_champ,
            profile=profile,
            probe_data=probe_data,
        )
        completed.append({
            "round": cur_round,
            "finished_at": ts(),
            "out_dir": str(cur_out_dir),
            "bc_ckpt": str(next_bc_ckpt),
        })
        loop_summary_path = base_out_dir / "continuous_loop_summary.json"
        loop_summary_path.write_text(
            json.dumps(
                {
                    "mode": "sports",
                    "loop_until": args.loop_until.strip() or None,
                    "completed_rounds": completed,
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        # Allow live deadline extension via `<base_out_dir>/loop_until.txt` without restarting
        override_file = base_out_dir / "loop_until.txt"
        if override_file.exists():
            try:
                raw_ov = override_file.read_text(encoding="utf-8").strip()
                if raw_ov:
                    ov_dt = datetime.strptime(raw_ov, "%Y-%m-%d %H:%M:%S")
                    if deadline != ov_dt:
                        log(f"Updated loop deadline from {override_file.name}: {deadline} -> {ov_dt}")
                        deadline = ov_dt
            except Exception as exc:
                log(f"Warning: failed parsing {override_file}: {exc}")

        if deadline is None:
            break
        now = datetime.now()
        if len(completed) >= int(args.max_rounds):
            log(f"Reached max_rounds={args.max_rounds}; stopping continuous loop.")
            break
        if now >= deadline:
            log(f"Current time {now:%Y-%m-%d %H:%M:%S} >= deadline {deadline:%Y-%m-%d %H:%M:%S}; stopping continuous loop.")
            break

        rem_h = (deadline - now).total_seconds() / 3600.0
        log(
            f"V8-R{cur_round} finished at {now:%Y-%m-%d %H:%M:%S} ({rem_h:.2f}h before {deadline:%Y-%m-%d %H:%M:%S}) "
            f"-> continuing to V8-R{cur_round + 1} (Sweet-Spot Medium-Entropy PPO -> PCR Flywheel) from {next_bc_ckpt.name}!"
        )
        cur_seed_ckpt = next_bc_ckpt
        cur_prev_label = f"v8_r{cur_round}_sports"
        cur_round += 1


if __name__ == "__main__":
    main()
