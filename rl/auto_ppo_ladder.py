"""Autonomous PPO -> Plateau Diagnosis -> Low-LR Annealing -> R6 Flywheel controller.

Per-branch (sports / wild) state machine:
  1. MAIN_PPO (+200 updates/stage @ lr=5e-5, up to --max-ppo-updates):
     - Runs 1024g mirrored pure-NN round-robin vs reigning anchor champion
     - Runs 256g Core & Sparring 4-bot gate on top-2 stage finalists
     - Promotes new champion if it clearly beats anchor (1024g H2H >= 51.5% & 4-teacher avg non-regressing)
     - If still improving and entropy healthy -> continues +200 updates
     - Otherwise -> runs Plateau Diagnosis:
         * High entropy (ent_mean >= 0.45) AND tail jitter detected
           -> enters ANNEAL (+100 updates/stage @ lower LR: 1.5e-5 -> 1.0e-5 -> 8e-6 -> 5e-6)
         * Low entropy OR stable (non-jittering) tail
           -> skips annealing and enters R6 FLYWHEEL directly
  2. ANNEAL (+100 updates/stage @ reduced LR):
     - Evaluates each +100 stage with 1024g RR + 256g bot/sparring gate
     - If winrate improves vs reigning champion -> promotes and runs another +100 stage
     - As soon as winrate stops improving (or hits --max-anneal-stages) -> enters R6 FLYWHEEL
  3. FLYWHEEL (R6 MCTS Flywheel seeded from the final PPO/annealed champion):
     - Replays blunder turning-point seeds with strict-live MCTS
     - Collects 100k fresh strict-live mcts_fast samples (with 30% real teams)
     - Distills into flywheel_r6_{mode}_bc_6v6.pt (initialized from PPO champion, no weak R4/R5 replay mix)
     - Audits r6_bc vs PPO champion (1024g H2H + 256g bots); promotes only if r6_bc wins
"""
from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

RL_DIR = Path(__file__).resolve().parent
FLYWHEEL_ROOT = RL_DIR / "checkpoints_v7_flywheel"
V6_ROOT = RL_DIR / "checkpoints_v6_67p"
PPO_ROOT = FLYWHEEL_ROOT / "r5_ppo"
AUDIT_ROOT = FLYWHEEL_ROOT / "r5_ppo_audit"
ANCHOR_DIR = AUDIT_ROOT / "anchors"
LADDER_LOG_DIR = AUDIT_ROOT / "ladder_logs"

BOTS = ("teacher", "teacher_d1", "heuristic", "peak_script")
TEACHER_BOTS = ("teacher", "teacher_d1")

_UPD_ENT_RE = re.compile(r"upd\s+(\d+)/\d+\s*\|[^\n]*?\bent=([0-9]+(?:\.[0-9]+)?)")
_ASYNC_COMBO_RE = re.compile(r"\[async-eval\s+upd\s+(\d+)\][^\n]*?\bcombo=\s*([0-9]+(?:\.[0-9]+)?)%")


def _ts() -> str:
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log_msg(msg: str) -> None:
    print(f"[ladder {_ts()}] {msg}", flush=True)


def parse_training_log(
    log_text: str,
    mode: str,
    min_upd: int,
    max_upd: int,
) -> dict[str, Any]:
    """Extract (upd, ent) and (upd, combo_frac) points for `mode` in (min_upd, max_upd]."""
    other = "wild" if mode == "sports" else "sports"
    mode_hdr = re.compile(rf"===\s*\[{mode}\s+PPO\b", re.IGNORECASE)
    other_hdr = re.compile(rf"===\s*\[{other}\s+PPO\b", re.IGNORECASE)

    # Slice the relevant branch section(s) if both branches exist in one combined log.
    lines = log_text.splitlines()
    has_mode_hdr = any(mode_hdr.search(ln) for ln in lines)
    has_other_hdr = any(other_hdr.search(ln) for ln in lines)
    if has_mode_hdr and has_other_hdr:
        selected: list[str] = []
        active = False
        for ln in lines:
            if mode_hdr.search(ln):
                active = True
            elif other_hdr.search(ln):
                active = False
            if active:
                selected.append(ln)
        text = "\n".join(selected)
    else:
        text = log_text

    ents: list[tuple[int, float]] = []
    for m in _UPD_ENT_RE.finditer(text):
        u = int(m.group(1))
        if min_upd < u <= max_upd:
            ents.append((u, float(m.group(2))))

    combos: list[tuple[int, float]] = []
    for m in _ASYNC_COMBO_RE.finditer(text):
        u = int(m.group(1))
        if min_upd < u <= max_upd:
            combos.append((u, round(float(m.group(2)) / 100.0, 6)))

    # Deduplicate by update (keep latest occurrence if resumed/retried).
    ent_by_u = {u: v for u, v in ents}
    combo_by_u = {u: v for u, v in combos}
    return {
        "ents": sorted(ent_by_u.items()),
        "combos": sorted(combo_by_u.items()),
    }


def compute_teacher4_avg(gate_data: dict[str, Any], name: str) -> float:
    """Mean score across (core teacher, core teacher_d1, sparring teacher, sparring teacher_d1)."""
    vals: list[float] = []
    for bucket in ("core_bots", "sparring"):
        entry = gate_data.get(bucket, {}).get(name, {})
        for bot in TEACHER_BOTS:
            if bot in entry and "score" in entry[bot]:
                vals.append(float(entry[bot]["score"]))
    if len(vals) != 4:
        raise KeyError(f"Incomplete teacher4 metrics for '{name}' (found {len(vals)}/4)")
    return sum(vals) / 4.0


def compute_bot8_summary(gate_data: dict[str, Any], name: str) -> dict[str, float]:
    out: dict[str, float] = {}
    for bucket, prefix in (("core_bots", "core"), ("sparring", "spar")):
        entry = gate_data.get(bucket, {}).get(name, {})
        for bot in BOTS:
            if bot in entry and "score" in entry[bot]:
                out[f"{prefix}_{bot}"] = float(entry[bot]["score"])
    out["teacher4_avg"] = compute_teacher4_avg(gate_data, name)
    return out


def select_stage_winner(
    rr_data: dict[str, Any],
    gate_data: dict[str, Any],
    anchor_name: str,
    finalists: list[str],
) -> dict[str, Any]:
    """Pick the best finalist via composite = 0.65 * RR_avg_score + 0.35 * teacher4_avg."""
    rank_map = {row["name"]: row for row in rr_data["ranking"]}
    matrix = rr_data["matrix"]
    scored: list[dict[str, Any]] = []
    for name in finalists:
        rr_avg = float(rank_map[name]["avg_score"])
        t4 = compute_teacher4_avg(gate_data, name)
        h2h = float(matrix[name][anchor_name]["score"])
        comp = 0.65 * rr_avg + 0.35 * t4
        scored.append({
            "name": name,
            "rr_avg_score": rr_avg,
            "teacher4_avg": t4,
            "h2h_vs_anchor": h2h,
            "composite": comp,
            "bot8": compute_bot8_summary(gate_data, name),
        })
    scored.sort(key=lambda x: (-x["composite"], -x["h2h_vs_anchor"]))
    best = dict(scored[0])
    best["all_finalists"] = scored
    return best


def diagnose_plateau(
    ents: list[tuple[int, float]],
    combos: list[tuple[int, float]],
    rr_data: dict[str, Any],
    prev_u: int,
    curr_u: int,
    best_new_name: str,
    *,
    high_ent_thresh: float = 0.45,
    jitter_combo_range: float = 0.04,
    jitter_combo_std: float = 0.018,
    jitter_h2h_gap: float = 0.015,
) -> dict[str, Any]:
    """Diagnose whether a plateau should trigger low-LR annealing or go straight to R6 Flywheel.

    Rule (user-specified):
      - High entropy (ent_mean >= high_ent_thresh) AND tail jitter -> ENTER_ANNEAL (+100/stage, lower LR)
      - Low entropy OR non-jittering tail -> DIRECT_FLYWHEEL
    """
    tail_ents = [v for _, v in ents[-4:]]
    ent_mean = (sum(tail_ents) / len(tail_ents)) if tail_ents else None
    ent_high = bool(ent_mean is not None and ent_mean >= high_ent_thresh)

    # Tail eval combo jitter (last ~100 updates, i.e., up to last 5 async-eval points).
    tail_combos = [v for u, v in combos if u > max(prev_u, curr_u - 100)]
    if len(tail_combos) < 3:
        tail_combos = [v for _, v in combos[-5:]]
    combo_range = (max(tail_combos) - min(tail_combos)) if len(tail_combos) >= 2 else 0.0
    combo_std = statistics.pstdev(tail_combos) if len(tail_combos) >= 2 else 0.0
    reversals = 0
    if len(tail_combos) >= 3:
        prev_dir = 0
        for a, b in zip(tail_combos, tail_combos[1:]):
            diff = b - a
            if abs(diff) < 0.004:
                continue
            cur_dir = 1 if diff > 0 else -1
            if prev_dir != 0 and cur_dir != prev_dir:
                reversals += 1
            prev_dir = cur_dir

    matrix = rr_data.get("matrix", {})
    u_end = f"u{curr_u:03d}"
    e_end = f"e{curr_u:03d}"
    raw_ema_gap = 0.0
    if u_end in matrix and e_end in matrix.get(u_end, {}):
        raw_ema_gap = abs(float(matrix[u_end][e_end]["score"]) - 0.5)

    # Non-monotonic tail bounce: earlier milestone beats BOTH u_end and e_end by >= jitter_h2h_gap.
    nn_tail_drop = False
    tail_drop_margin = 0.0
    if best_new_name not in (u_end, e_end) and best_new_name in matrix:
        vs_u = float(matrix[best_new_name].get(u_end, {}).get("score", 0.5))
        vs_e = float(matrix[best_new_name].get(e_end, {}).get("score", 0.5))
        tail_drop_margin = min(vs_u - 0.5, vs_e - 0.5)
        if tail_drop_margin >= jitter_h2h_gap:
            nn_tail_drop = True

    jitter_reasons: list[str] = []
    if combo_range >= jitter_combo_range:
        jitter_reasons.append(f"combo_range={combo_range*100:.2f}%>={jitter_combo_range*100:.1f}%")
    if combo_std >= jitter_combo_std:
        jitter_reasons.append(f"combo_std={combo_std*100:.2f}%>={jitter_combo_std*100:.1f}%")
    if reversals >= 2 and combo_range >= 0.025:
        jitter_reasons.append(f"combo_reversals={reversals} (range={combo_range*100:.2f}%)")
    if raw_ema_gap >= jitter_h2h_gap:
        jitter_reasons.append(f"|{u_end}_vs_{e_end}-50%|={raw_ema_gap*100:.2f}%>={jitter_h2h_gap*100:.1f}%")
    if nn_tail_drop:
        jitter_reasons.append(f"{best_new_name}_beats_end_by={tail_drop_margin*100:.2f}%")

    tail_jitter = len(jitter_reasons) > 0
    # Force annealing whenever entropy is still clearly un-sharpened (>= 0.55) so Flywheel
    # never receives a flat high-entropy prior (root cause of R7 BC->BC degradation).
    force_anneal_ent = bool(ent_mean is not None and ent_mean >= max(high_ent_thresh + 0.10, 0.55))
    if force_anneal_ent and not tail_jitter:
        jitter_reasons.append(f"high_ent_guard={ent_mean:.3f}>=0.55")
    decision = "ENTER_ANNEAL" if ((ent_high and tail_jitter) or force_anneal_ent) else "DIRECT_FLYWHEEL"
    return {
        "ent_samples": ents[-6:],
        "ent_mean": ent_mean,
        "ent_high": ent_high,
        "high_ent_thresh": high_ent_thresh,
        "tail_combos": tail_combos,
        "combo_range": combo_range,
        "combo_std": combo_std,
        "combo_reversals": reversals,
        "raw_ema_gap": raw_ema_gap,
        "nn_tail_drop": nn_tail_drop,
        "tail_drop_margin": tail_drop_margin,
        "tail_jitter": tail_jitter,
        "jitter_reasons": jitter_reasons,
        "decision": decision,
    }


def decide_next_action(
    phase: str,
    winner_info: dict[str, Any],
    anchor_teacher4: float,
    diag: dict[str, Any],
    rr_data: dict[str, Any],
    curr_u: int,
    *,
    ppo_step: int = 200,
    anneal_step: int = 100,
    max_ppo_updates: int = 1200,
    anneal_stage_idx: int = 0,
    max_anneal_stages: int = 4,
    plateau_h2h: float = 0.515,
    min_teacher_delta: float = -0.015,
    min_continue_ent: float = 0.35,
) -> dict[str, Any]:
    """Pure state-machine transition decision."""
    h2h = float(winner_info["h2h_vs_anchor"])
    t4_delta = float(winner_info["teacher4_avg"]) - float(anchor_teacher4)

    # Strict improvement gate: either clear 1024g pure-NN gain without bot regression,
    # or modest pure-NN gain backed by strong +1.5% 4-teacher improvement.
    improved = (
        (h2h >= plateau_h2h and t4_delta >= min_teacher_delta)
        or (h2h >= (plateau_h2h - 0.007) and t4_delta >= 0.015)
    )

    # Check severe late-stage collapse (end-of-stage u/e both >= 2% behind stage winner).
    matrix = rr_data.get("matrix", {})
    wname = winner_info["name"]
    u_end = f"u{curr_u:03d}"
    e_end = f"e{curr_u:03d}"
    severe_tail_collapse = False
    if wname not in (u_end, e_end) and wname in matrix:
        vs_u = float(matrix[wname].get(u_end, {}).get("score", 0.5))
        vs_e = float(matrix[wname].get(e_end, {}).get("score", 0.5))
        if vs_u >= 0.520 and vs_e >= 0.520:
            severe_tail_collapse = True

    ent_mean = diag.get("ent_mean")
    ent_ok = (ent_mean is None) or (ent_mean >= min_continue_ent)

    if phase == "MAIN_PPO":
        if improved and (not severe_tail_collapse) and ent_ok and (curr_u + ppo_step <= max_ppo_updates):
            return {
                "promote": True,
                "action": "CONTINUE_PPO",
                "next_phase": "MAIN_PPO",
                "next_target_u": curr_u + ppo_step,
                "reason": (
                    f"Improved vs anchor (H2H={h2h*100:.2f}%, dT4={t4_delta*100:+.2f}%, "
                    f"ent={ent_mean if ent_mean is not None else -1:.3f}) -> continue +{ppo_step} PPO"
                ),
            }
        # Plateau reached (or max PPO cap / collapse / low entropy).
        if diag["decision"] == "ENTER_ANNEAL" and anneal_stage_idx < max_anneal_stages:
            return {
                "promote": improved,
                "action": "ENTER_ANNEAL",
                "next_phase": "ANNEAL",
                "next_target_u": curr_u + anneal_step,
                "next_anneal_stage_idx": 0,
                "reason": (
                    f"Plateau (H2H={h2h*100:.2f}%, dT4={t4_delta*100:+.2f}%, collapse={severe_tail_collapse}); "
                    f"high ent ({ent_mean:.3f}) + tail jitter ({', '.join(diag['jitter_reasons'])}) "
                    f"-> low-LR anneal +{anneal_step}"
                ),
            }
        return {
            "promote": improved,
            "action": "ENTER_FLYWHEEL",
            "next_phase": "FLYWHEEL",
            "next_target_u": curr_u,
            "reason": (
                f"Plateau (H2H={h2h*100:.2f}%, dT4={t4_delta*100:+.2f}%); "
                f"ent_high={diag['ent_high']} (ent={ent_mean}), tail_jitter={diag['tail_jitter']} "
                f"-> skip anneal, direct R6 Flywheel"
            ),
        }

    if phase == "ANNEAL":
        if improved and (anneal_stage_idx + 1 < max_anneal_stages):
            return {
                "promote": True,
                "action": "CONTINUE_ANNEAL",
                "next_phase": "ANNEAL",
                "next_target_u": curr_u + anneal_step,
                "next_anneal_stage_idx": anneal_stage_idx + 1,
                "reason": (
                    f"Anneal stage {anneal_stage_idx+1} improved (H2H={h2h*100:.2f}%, dT4={t4_delta*100:+.2f}%) "
                    f"-> continue anneal +{anneal_step}"
                ),
            }
        return {
            "promote": improved,
            "action": "ENTER_FLYWHEEL",
            "next_phase": "FLYWHEEL",
            "next_target_u": curr_u,
            "reason": (
                f"Anneal converged (stage={anneal_stage_idx+1}/{max_anneal_stages}, "
                f"H2H={h2h*100:.2f}%, dT4={t4_delta*100:+.2f}%) -> enter R6 Flywheel"
            ),
        }

    raise ValueError(f"Unsupported phase for decide_next_action: {phase}")


# ---------------------------------------------------------------------------
# Runtime helpers (process orchestration, checkpoint inspection, promotion)
# ---------------------------------------------------------------------------


def read_ckpt_update(ckpt_path: Path) -> int:
    import torch

    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = ck.get("meta") or {}
    return int(meta.get("update", ck.get("update", 0)) or 0)


def ckpts_identical(path_a: Path, path_b: Path) -> bool:
    import torch

    if not path_a.exists() or not path_b.exists():
        return False
    a = torch.load(path_a, map_location="cpu", weights_only=False)
    b = torch.load(path_b, map_location="cpu", weights_only=False)
    sd_a = a.get("state_dict") or a.get("model") or a
    sd_b = b.get("state_dict") or b.get("model") or b
    k0 = next(iter(sd_a.keys()))
    if k0 not in sd_b or sd_a[k0].shape != sd_b[k0].shape:
        return False
    return float((sd_a[k0].float() - sd_b[k0].float()).abs().max().item()) == 0.0


def run_cmd(cmd: list[str], *, log_file: Path | None = None, cwd: Path = RL_DIR) -> None:
    log_msg(f"RUN: {' '.join(cmd)}")
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    if log_file is None:
        proc = subprocess.run(cmd, cwd=str(cwd), env=env)
        if proc.returncode != 0:
            raise RuntimeError(f"Command failed (rc={proc.returncode}): {' '.join(cmd)}")
        return

    log_file.parent.mkdir(parents=True, exist_ok=True)
    with log_file.open("w", encoding="utf-8", errors="replace") as f:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            f.write(line)
            f.flush()
            sys.stdout.write(line)
            sys.stdout.flush()
        rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"Command failed (rc={rc}): {' '.join(cmd)} (see {log_file})")


def wait_for_active_training(task_name: str | None, poll_sec: int = 60) -> None:
    """Wait until specified Windows Scheduled Task is no longer Running AND no train.py is alive."""
    while True:
        task_running = False
        if task_name:
            try:
                out = subprocess.check_output(
                    [
                        "powershell.exe",
                        "-NoProfile",
                        "-Command",
                        f"(Get-ScheduledTask -TaskName '{task_name}' -ErrorAction SilentlyContinue).State",
                    ],
                    text=True,
                    stderr=subprocess.DEVNULL,
                ).strip()
                task_running = out.lower() == "running"
            except Exception:
                task_running = False

        train_running = False
        try:
            out = subprocess.check_output(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-Command",
                    "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'python' -and $_.CommandLine -match 'train\\.py' } | Measure-Object | Select-Object -ExpandProperty Count",
                ],
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()
            train_running = int(out or "0") > 0
        except Exception:
            train_running = False

        if not task_running and not train_running:
            log_msg("No active training task/process detected; proceeding.")
            return
        log_msg(f"Waiting for active training (task_running={task_running}, train_py_running={train_running})...")
        time.sleep(poll_sec)


def snapshot_anchor(mode: str, src_ckpt: Path, tag: str) -> Path:
    ANCHOR_DIR.mkdir(parents=True, exist_ok=True)
    dst = ANCHOR_DIR / f"{mode}_anchor_{tag}.pt"
    shutil.copy2(src_ckpt, dst)
    return dst


def promote_champion(mode: str, winner_ckpt: Path, backup_tag: str) -> None:
    ppo_champ = PPO_ROOT / mode / "champion_6v6.pt"
    live_r5_champ = FLYWHEEL_ROOT / "r5_ppo" / mode / "champion_6v6.pt"
    v6_champ = V6_ROOT / mode / "champion_6v6.pt"
    v6_backup = V6_ROOT / mode / f"champion_backup_{backup_tag}_6v6.pt"
    ppo_champ.parent.mkdir(parents=True, exist_ok=True)
    if v6_champ.exists() and not v6_backup.exists():
        shutil.copy2(v6_champ, v6_backup)
    shutil.copy2(winner_ckpt, ppo_champ)
    if live_r5_champ.parent.exists() and live_r5_champ.resolve() != ppo_champ.resolve():
        shutil.copy2(winner_ckpt, live_r5_champ)
    shutil.copy2(winner_ckpt, v6_champ)
    log_msg(f"PROMOTED {mode} champion <- {winner_ckpt.name} (backup={v6_backup.name})")


def run_ppo_stage(
    python_exe: str,
    mode: str,
    target_updates: int,
    *,
    lr: float,
    ent_coef: float,
    clip_eps: float,
    sparring_rate: float,
    train_workers: int,
    envs_per_worker: int,
    eval_workers: int,
    log_file: Path,
    seed_ckpt: Path | None = None,
) -> None:
    save_dir = PPO_ROOT / mode
    save_dir.mkdir(parents=True, exist_ok=True)
    latest = save_dir / "latest_6v6.pt"
    if latest.exists():
        resume_args = ["--resume", str(latest)]
    elif seed_ckpt is not None and seed_ckpt.exists():
        resume_args = ["--resume", str(seed_ckpt), "--reset-update"]
        log_msg(f"[{mode}] Cold-starting PPO stage from seed checkpoint: {seed_ckpt} (--reset-update)")
    else:
        raise FileNotFoundError(f"Missing latest checkpoint ({latest}) and no valid seed_ckpt ({seed_ckpt})")
    build_profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    cmd = [
        python_exe,
        "-u",
        "train.py",
        "--obs-mode", "live",
        "--rule-mode", mode,
        "--build-mode", "resist_only",
        "--build-profile", str(build_profile),
        "--pool-mode", "core_vs_sparring",
        "--sparring-rate", f"{sparring_rate}",
        "--sparring-max", "2",
        "--team-size", "6",
        *resume_args,
        "--workers", str(train_workers),
        "--envs-per-worker", str(envs_per_worker),
        "--rollout-steps", "128",
        "--updates", str(target_updates),
        "--d-model", "256",
        "--layers", "4",
        "--nhead", "8",
        "--ff-mult", "4",
        "--minibatch", "2048",
        "--grad-accum", "2",
        "--privileged-critic",
        "--live-val-distill", "0.5",
        "--ema-decay", "0.999",
        "--lr", f"{lr:g}",
        "--clip-eps", f"{clip_eps:g}",
        "--ent-coef", f"{ent_coef:g}",
        "--kl-coef", "0.005",
        "--kl-refresh-every", "80",
        "--snapshot-interval", "4",
        "--league-pin-every", "25",
        "--league-max-recent", "32",
        "--league-max-pinned", "64",
        "--league-opps", "4",
        "--double-buffer",
        "--async-eval",
        "--eval-workers", str(eval_workers),
        "--shaping", "0.0",
        "--shaping-end-frac", "0.0",
        "--teacher-per-worker", "1",
        "--teacher-d1-per-worker", "1",
        "--peak-script-per-worker", "0",
        "--eval-interval", "20",
        "--save-milestone-every", "50",
        "--eval-episodes", "64",
        "--eval-teacher", "64",
        "--eval-sparring", "64",
        "--eval-sparring-bot", "teacher_d1",
        "--save-dir", str(save_dir),
    ]
    run_cmd(cmd, log_file=log_file)


def run_r6_flywheel(
    python_exe: str,
    mode: str,
    source_ckpt: Path,
    *,
    sparring_rate: float,
    target_samples: int,
    blunder_cap: int,
    real_teams_rate: float,
    replays_per_seed: int,
    workers: int,
    envs_per_worker: int,
    rr_games: int,
    gate_games: int,
    anchor_teacher4: float,
    flywheel_tag: str = "r6",
    real_data_dir_name: str = "real_data_r5",
    target_temp: float = 0.90,
    h2h_min: float = 0.505,
    t4_delta_min: float = -0.010,
    ppo_dir_name: str = "r5_ppo",
) -> dict[str, Any]:
    """Run MCTS Flywheel seeded from the final PPO/annealed champion."""
    fw_dir = FLYWHEEL_ROOT / f"{mode}_{flywheel_tag}"
    fw_dir.mkdir(parents=True, exist_ok=True)
    build_profile = V6_ROOT / mode / f"build_profile_{mode}.json"
    real_data_dir = FLYWHEEL_ROOT / real_data_dir_name
    real_teams_json = real_data_dir / f"real_teams_{mode}.json"
    blunder_seeds_json = real_data_dir / f"blunder_seeds_{mode}.json"

    blunder_npz = fw_dir / f"blunder_replay_{mode}_mcts.npz"
    fw_npz = fw_dir / f"flywheel_{flywheel_tag}_{mode}_mcts_fast.npz"
    fw_bc = fw_dir / f"flywheel_{flywheel_tag}_{mode}_bc_6v6.pt"
    cand_name = f"{flywheel_tag}_bc"

    # Step 0: Blunder turning-point MCTS replay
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
            log_file=LADDER_LOG_DIR / f"{flywheel_tag}_flywheel_{mode}_blunder.log",
        )

    # Step 1: Collect 100k fresh 76-pet strict-live MCTS samples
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
        if real_teams_json.exists() and real_teams_rate > 0.0:
            collect_cmd += ["--real-teams-file", str(real_teams_json), "--real-teams-rate", f"{real_teams_rate}"]
        run_cmd(collect_cmd, log_file=LADDER_LOG_DIR / f"{flywheel_tag}_flywheel_{mode}_collect.log")

    # Step 2: Distill Flywheel BC initialized from PPO champion (NO weak replay mix!)
    if not fw_bc.exists():
        data_args = [str(fw_npz)]
        if blunder_cap > 0 and blunder_npz.exists():
            data_args.append(f"{blunder_npz}@{blunder_cap}")
        bc_cmd = [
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
            "--target-temp", f"{target_temp:g}",
            "--ent-bonus", "0.0",
            "--obs-noise", "0.015",
            "--vf-coef", "0.8",
            "--value-blend", "0.80",
            "--symmetric-value-only",
        ]
        run_cmd(bc_cmd, log_file=LADDER_LOG_DIR / f"{flywheel_tag}_flywheel_{mode}_bc.log")

    # Step 3: pure-NN H2H (fw_bc vs PPO champion) + 256g bot/sparring gate
    rr_out = fw_dir / f"{mode}_{flywheel_tag}_vs_ppo_{rr_games}g.json"
    gate_out = fw_dir / f"{mode}_{flywheel_tag}_gate_{gate_games}g.json"
    run_cmd(
        [
            python_exe, "-u", "audit_r5_ppo_milestones.py",
            "--rule-mode", mode,
            "--ppo-dir", ppo_dir_name,
            "--anchors", "",
            "--milestones", "",
            "--extra-ckpt", f"anchor={source_ckpt}",
            "--extra-ckpt", f"{cand_name}={fw_bc}",
            "--games", str(rr_games),
            "--workers", str(workers),
            "--envs-per-worker", str(envs_per_worker),
            "--out", str(rr_out),
        ],
        log_file=LADDER_LOG_DIR / f"{flywheel_tag}_flywheel_{mode}_h2h.log",
    )
    run_cmd(
        [
            python_exe, "-u", "audit_r5_ppo_finalists.py",
            "--rule-mode", mode,
            "--ppo-dir", ppo_dir_name,
            "--candidates", cand_name,
            "--extra-ckpt", f"{cand_name}={fw_bc}",
            "--games", str(gate_games),
            "--sparring-games", str(gate_games),
            "--workers", str(workers),
            "--envs-per-worker", str(envs_per_worker),
            "--out", str(gate_out),
        ],
        log_file=LADDER_LOG_DIR / f"{flywheel_tag}_flywheel_{mode}_gate.log",
    )

    rr_data = json.loads(rr_out.read_text(encoding="utf-8"))
    gate_data = json.loads(gate_out.read_text(encoding="utf-8"))
    h2h = float(rr_data["matrix"][cand_name]["anchor"]["score"])
    fw_t4 = compute_teacher4_avg(gate_data, cand_name)
    t4_delta = fw_t4 - anchor_teacher4
    promoted = h2h >= h2h_min and t4_delta >= t4_delta_min
    if promoted:
        promote_champion(mode, fw_bc, backup_tag=f"pre_{flywheel_tag}_bc")
    else:
        log_msg(
            f"{flywheel_tag.upper()} BC saved ({fw_bc.name}), did not replace live champion "
            f"(H2H={h2h*100:.2f}% thr={h2h_min*100:.2f}%, dT4={t4_delta*100:+.2f}% thr={t4_delta_min*100:+.2f}%)"
        )
    return {
        "flywheel_tag": flywheel_tag,
        "real_data_dir": str(real_data_dir),
        "bc_ckpt": str(fw_bc),
        "source_ppo_ckpt": str(source_ckpt),
        "h2h_games": int(rr_games),
        "h2h_vs_ppo_champ": h2h,
        "teacher4_avg": fw_t4,
        "teacher4_delta": t4_delta,
        "promoted_as_live_champion": promoted,
    }


def save_state(state_path: Path, state: dict[str, Any]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = _ts()
    state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")


def run_branch(mode: str, args: argparse.Namespace) -> dict[str, Any]:
    sparring_rate = 0.50 if mode == "sports" else 0.55
    ppo_dir = PPO_ROOT / mode
    ppo_dir.mkdir(parents=True, exist_ok=True)
    state_path = AUDIT_ROOT / f"ladder_state_{mode}.json"
    LADDER_LOG_DIR.mkdir(parents=True, exist_ok=True)

    anneal_lrs = [float(x.strip()) for x in args.anneal_lrs.split(",") if x.strip()]
    champ_path = ppo_dir / "champion_6v6.pt"
    latest_path = ppo_dir / "latest_6v6.pt"
    if not champ_path.exists() and args.seed_ppo_dir_name:
        seed_src = FLYWHEEL_ROOT / args.seed_ppo_dir_name / mode / "champion_6v6.pt"
        if not seed_src.exists():
            raise FileNotFoundError(f"Missing seed champion: {seed_src}")
        shutil.copy2(seed_src, champ_path)
        log_msg(f"[{mode}] Seeded baseline champion from {seed_src} -> {champ_path}")
    if not champ_path.exists():
        raise FileNotFoundError(f"Missing baseline champion: {champ_path}")

    if state_path.exists() and not args.reset_state:
        state = json.loads(state_path.read_text(encoding="utf-8"))
        log_msg(f"[{mode}] Resuming ladder state: phase={state['phase']} curr_u={state['curr_u']}")
    else:
        if args.start_update > 0:
            curr_u = args.start_update
        elif latest_path.exists():
            curr_u = read_ckpt_update(latest_path)
        else:
            curr_u = args.ppo_step
        prev_u = args.anchor_update
        anchor_snap = snapshot_anchor(mode, champ_path, f"u{prev_u:04d}")
        init_log = (
            str(LADDER_LOG_DIR / f"train_{mode}_ppo_{prev_u}_to_{curr_u}.log")
            if not latest_path.exists()
            else str(PPO_ROOT / args.initial_log_name)
        )
        state = {
            "mode": mode,
            "phase": "MAIN_PPO",
            "prev_u": prev_u,
            "curr_u": curr_u,
            "anneal_stage_idx": 0,
            "anchor_ckpt": str(anchor_snap),
            "anchor_label": f"champ_u{prev_u:04d}",
            "anchor_teacher4": None,
            "current_log_file": init_log,
            "history": [],
            "flywheel_result": None,
        }
        save_state(state_path, state)

    # Ensure anchor's 256g bot/sparring baseline is measured on the CURRENT engine once.
    if state["anchor_teacher4"] is None:
        anchor_gate_out = AUDIT_ROOT / f"{mode}_anchor_{state['anchor_label']}_{args.gate_games}g.json"
        if not anchor_gate_out.exists():
            run_cmd(
                [
                    args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                    "--rule-mode", mode,
                    "--ppo-dir", args.ppo_dir_name,
                    "--candidates", "anchor",
                    "--extra-ckpt", f"anchor={state['anchor_ckpt']}",
                    "--games", str(args.gate_games),
                    "--sparring-games", str(args.gate_games),
                    "--workers", str(args.workers),
                    "--envs-per-worker", str(args.envs_per_worker),
                    "--out", str(anchor_gate_out),
                ],
                log_file=LADDER_LOG_DIR / f"{mode}_anchor_gate.log",
            )
        ag_data = json.loads(anchor_gate_out.read_text(encoding="utf-8"))
        state["anchor_teacher4"] = compute_teacher4_avg(ag_data, "anchor")
        state["anchor_bot8"] = compute_bot8_summary(ag_data, "anchor")
        save_state(state_path, state)
        log_msg(f"[{mode}] New-engine anchor baseline teacher4={state['anchor_teacher4']*100:.2f}%")

    while state["phase"] in ("MAIN_PPO", "ANNEAL"):
        phase = state["phase"]
        prev_u = int(state["prev_u"])
        curr_u = int(state["curr_u"])
        stage_tag = f"{phase.lower()}_{prev_u}_to_{curr_u}"

        # Crash-recovery or cold-start: if target milestone upd{curr_u} doesn't exist yet, train up to curr_u first.
        target_ckpt = ppo_dir / f"upd{curr_u:04d}_6v6.pt"
        if not target_ckpt.exists():
            log_msg(f"[{mode}] Target milestone {target_ckpt.name} missing; running PPO up to {curr_u}...")
            if phase == "ANNEAL":
                a_idx = int(state["anneal_stage_idx"])
                cur_lr = anneal_lrs[min(a_idx, len(anneal_lrs) - 1)]
                cur_ent = args.anneal_ent_coef
                cur_clip = 0.10
            else:
                cur_lr = args.ppo_lr
                cur_ent = 0.008
                cur_clip = 0.12
            run_ppo_stage(
                args.python_exe,
                mode,
                curr_u,
                lr=cur_lr,
                ent_coef=cur_ent,
                clip_eps=cur_clip,
                sparring_rate=sparring_rate,
                train_workers=args.train_workers,
                envs_per_worker=args.train_envs_per_worker,
                eval_workers=args.eval_workers,
                log_file=Path(state["current_log_file"]),
                seed_ckpt=Path(state["anchor_ckpt"]),
            )

        milestones = [u for u in range(prev_u + 50, curr_u + 1, 50) if (ppo_dir / f"upd{u:04d}_6v6.pt").exists()]
        if not milestones:
            raise FileNotFoundError(f"[{mode}] No milestone checkpoints found in ({prev_u}, {curr_u}] under {ppo_dir}")

        # Include best_6v6.pt only if distinct from stage milestones.
        best_path = ppo_dir / "best_6v6.pt"
        include_best = best_path.exists()
        if include_best:
            for u in milestones:
                if ckpts_identical(best_path, ppo_dir / f"upd{u:04d}_6v6.pt") or ckpts_identical(
                    best_path, ppo_dir / f"ema_upd{u:04d}_6v6.pt"
                ):
                    include_best = False
                    break

        rr_out = AUDIT_ROOT / f"{mode}_{stage_tag}_rr_{args.rr_games}g.json"
        if not rr_out.exists():
            rr_cmd = [
                args.python_exe, "-u", "audit_r5_ppo_milestones.py",
                "--rule-mode", mode,
                "--ppo-dir", args.ppo_dir_name,
                "--anchors", "",
                "--milestones", ",".join(str(u) for u in milestones),
                "--extra-ckpt", f"anchor={state['anchor_ckpt']}",
                "--games", str(args.rr_games),
                "--workers", str(args.workers),
                "--envs-per-worker", str(args.envs_per_worker),
                "--out", str(rr_out),
            ]
            if include_best:
                rr_cmd.append("--include-best")
            run_cmd(rr_cmd, log_file=LADDER_LOG_DIR / f"{mode}_{stage_tag}_rr.log")
        rr_data = json.loads(rr_out.read_text(encoding="utf-8"))

        new_ranked = [row["name"] for row in rr_data["ranking"] if row["name"] != "anchor"]
        finalists = new_ranked[:2]
        gate_out = AUDIT_ROOT / f"{mode}_{stage_tag}_gate_{args.gate_games}g.json"
        if not gate_out.exists():
            run_cmd(
                [
                    args.python_exe, "-u", "audit_r5_ppo_finalists.py",
                    "--rule-mode", mode,
                    "--ppo-dir", args.ppo_dir_name,
                    "--candidates", ",".join(finalists),
                    "--games", str(args.gate_games),
                    "--sparring-games", str(args.gate_games),
                    "--workers", str(args.workers),
                    "--envs-per-worker", str(args.envs_per_worker),
                    "--out", str(gate_out),
                ],
                log_file=LADDER_LOG_DIR / f"{mode}_{stage_tag}_gate.log",
            )
        gate_data = json.loads(gate_out.read_text(encoding="utf-8"))

        winner_info = select_stage_winner(rr_data, gate_data, "anchor", finalists)
        log_path = Path(state["current_log_file"])
        log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
        parsed_log = parse_training_log(log_text, mode, prev_u, curr_u)
        diag = diagnose_plateau(
            parsed_log["ents"],
            parsed_log["combos"],
            rr_data,
            prev_u,
            curr_u,
            new_ranked[0],
            high_ent_thresh=args.high_ent_thresh,
            jitter_combo_range=args.jitter_combo_range,
            jitter_combo_std=args.jitter_combo_std,
            jitter_h2h_gap=args.jitter_h2h_gap,
        )
        decision = decide_next_action(
            phase,
            winner_info,
            float(state["anchor_teacher4"]),
            diag,
            rr_data,
            curr_u,
            ppo_step=args.ppo_step,
            anneal_step=args.anneal_step,
            max_ppo_updates=args.max_ppo_updates,
            anneal_stage_idx=int(state["anneal_stage_idx"]),
            max_anneal_stages=args.max_anneal_stages,
            plateau_h2h=args.plateau_h2h,
            min_teacher_delta=args.min_teacher_delta,
        )

        winner_ckpt = Path(rr_data["candidates"][winner_info["name"]])
        if decision["promote"]:
            promote_champion(mode, winner_ckpt, backup_tag=f"{stage_tag}_prev")
            new_anchor = snapshot_anchor(mode, winner_ckpt, f"{stage_tag}_{winner_info['name']}")
            state["anchor_ckpt"] = str(new_anchor)
            state["anchor_label"] = f"{stage_tag}_{winner_info['name']}"
            state["anchor_teacher4"] = float(winner_info["teacher4_avg"])
            state["anchor_bot8"] = winner_info["bot8"]

        stage_record = {
            "stage": stage_tag,
            "phase": phase,
            "prev_u": prev_u,
            "curr_u": curr_u,
            "winner": winner_info,
            "diagnosis": diag,
            "decision": decision,
            "rr_json": str(rr_out),
            "gate_json": str(gate_out),
            "timestamp": _ts(),
        }
        state["history"].append(stage_record)
        log_msg(f"[{mode}] STAGE {stage_tag} -> {decision['action']} | {decision['reason']}")

        action = decision["action"]
        if action == "CONTINUE_PPO":
            next_u = int(decision["next_target_u"])
            next_log = LADDER_LOG_DIR / f"train_{mode}_ppo_{curr_u}_to_{next_u}.log"
            state["prev_u"] = curr_u
            state["curr_u"] = next_u
            state["phase"] = "MAIN_PPO"
            state["current_log_file"] = str(next_log)
            save_state(state_path, state)
            run_ppo_stage(
                args.python_exe,
                mode,
                next_u,
                lr=args.ppo_lr,
                ent_coef=0.008,
                clip_eps=0.12,
                sparring_rate=sparring_rate,
                train_workers=args.train_workers,
                envs_per_worker=args.train_envs_per_worker,
                eval_workers=args.eval_workers,
                log_file=next_log,
            )
        elif action in ("ENTER_ANNEAL", "CONTINUE_ANNEAL"):
            next_u = int(decision["next_target_u"])
            a_idx = int(decision["next_anneal_stage_idx"])
            a_lr = anneal_lrs[min(a_idx, len(anneal_lrs) - 1)]
            next_log = LADDER_LOG_DIR / f"train_{mode}_anneal{a_idx+1}_{curr_u}_to_{next_u}.log"
            state["prev_u"] = curr_u
            state["curr_u"] = next_u
            state["phase"] = "ANNEAL"
            state["anneal_stage_idx"] = a_idx
            state["current_log_file"] = str(next_log)
            save_state(state_path, state)
            log_msg(f"[{mode}] Starting ANNEAL stage {a_idx+1}: {curr_u}->{next_u} @ lr={a_lr:g}, ent_coef={args.anneal_ent_coef:g}")
            run_ppo_stage(
                args.python_exe,
                mode,
                next_u,
                lr=a_lr,
                ent_coef=args.anneal_ent_coef,
                clip_eps=0.10,
                sparring_rate=sparring_rate,
                train_workers=args.train_workers,
                envs_per_worker=args.train_envs_per_worker,
                eval_workers=args.eval_workers,
                log_file=next_log,
            )
        elif action == "ENTER_FLYWHEEL":
            state["phase"] = "FLYWHEEL"
            save_state(state_path, state)
            break

    if state["phase"] == "FLYWHEEL":
        if args.no_flywheel:
            log_msg(f"[{mode}] Reached FLYWHEEL transition (--no-flywheel set; stopping cleanly).")
        else:
            log_msg(f"[{mode}] Entering {args.flywheel_tag.upper()} Flywheel from champion: {state['anchor_ckpt']}")
            fw_res = run_r6_flywheel(
                args.python_exe,
                mode,
                Path(state["anchor_ckpt"]),
                sparring_rate=sparring_rate,
                target_samples=args.flywheel_samples,
                blunder_cap=args.flywheel_blunder_cap,
                real_teams_rate=args.flywheel_real_rate,
                replays_per_seed=args.flywheel_replays_per_seed,
                workers=args.workers,
                envs_per_worker=args.envs_per_worker,
                rr_games=args.flywheel_rr_games if args.flywheel_rr_games > 0 else args.rr_games,
                gate_games=args.gate_games,
                anchor_teacher4=float(state["anchor_teacher4"]),
                flywheel_tag=args.flywheel_tag,
                real_data_dir_name=args.real_data_dir_name,
                target_temp=args.flywheel_target_temp,
                h2h_min=args.flywheel_h2h_min,
                t4_delta_min=args.flywheel_t4_delta_min,
                ppo_dir_name=args.ppo_dir_name,
            )
            state["flywheel_result"] = fw_res
            state["phase"] = "DONE"
            save_state(state_path, state)
            log_msg(f"[{mode}] {args.flywheel_tag.upper()} Flywheel completed: {fw_res}")

    return state


def main() -> None:
    global PPO_ROOT, AUDIT_ROOT, ANCHOR_DIR, LADDER_LOG_DIR
    p = argparse.ArgumentParser(description="Auto PPO Ladder -> Plateau Diagnosis -> Anneal -> MCTS Flywheel")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--branch", choices=["all", "sports", "wild"], default="all")
    p.add_argument("--ppo-dir-name", type=str, default="r5_ppo", help="Subdir under checkpoints_v7_flywheel for PPO checkpoints")
    p.add_argument("--audit-dir-name", type=str, default="r5_ppo_audit", help="Subdir under checkpoints_v7_flywheel for ladder state/logs")
    p.add_argument("--seed-ppo-dir-name", type=str, default="", help="Optional source PPO dir to seed baseline champion_6v6.pt if missing")
    p.add_argument("--real-data-dir-name", type=str, default="real_data_r5", help="Real-ladder dataset dir under checkpoints_v7_flywheel")
    p.add_argument("--flywheel-tag", type=str, default="r6", help="Flywheel round tag (e.g. r6, r7_ppo)")
    p.add_argument("--flywheel-target-temp", type=float, default=0.90)
    p.add_argument("--flywheel-rr-games", type=int, default=0, help="Override H2H games for final Flywheel gate (0=use --rr-games)")
    p.add_argument("--flywheel-h2h-min", type=float, default=0.505)
    p.add_argument("--flywheel-t4-delta-min", type=float, default=-0.010)
    p.add_argument("--wait-for-task", type=str, default="", help="Windows Scheduled Task name to wait for before starting")
    p.add_argument("--poll-sec", type=int, default=60)
    p.add_argument("--anchor-update", type=int, default=400, help="Update number of reigning baseline champion")
    p.add_argument("--start-update", type=int, default=600, help="Completed update number to audit first (0=auto from latest)")
    p.add_argument("--initial-log-name", type=str, default="v7_r5_ppo_all_600.log")
    p.add_argument("--ppo-step", type=int, default=200)
    p.add_argument("--anneal-step", type=int, default=100)
    p.add_argument("--max-ppo-updates", type=int, default=1200)
    p.add_argument("--max-anneal-stages", type=int, default=4)
    p.add_argument("--ppo-lr", type=float, default=5e-5)
    p.add_argument("--anneal-lrs", type=str, default="1.5e-5,1.0e-5,8e-6,5e-6")
    p.add_argument("--anneal-ent-coef", type=float, default=0.005)
    p.add_argument("--plateau-h2h", type=float, default=0.515)
    p.add_argument("--min-teacher-delta", type=float, default=-0.015)
    p.add_argument("--high-ent-thresh", type=float, default=0.45)
    p.add_argument("--jitter-combo-range", type=float, default=0.04)
    p.add_argument("--jitter-combo-std", type=float, default=0.018)
    p.add_argument("--jitter-h2h-gap", type=float, default=0.015)
    p.add_argument("--rr-games", type=int, default=1024)
    p.add_argument("--gate-games", type=int, default=256)
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--train-workers", type=int, default=32)
    p.add_argument("--train-envs-per-worker", type=int, default=16)
    p.add_argument("--eval-workers", type=int, default=4)
    p.add_argument("--flywheel-samples", type=int, default=100000)
    p.add_argument("--flywheel-blunder-cap", type=int, default=12000)
    p.add_argument("--flywheel-real-rate", type=float, default=0.30)
    p.add_argument("--flywheel-replays-per-seed", type=int, default=6)
    p.add_argument("--no-flywheel", action="store_true")
    p.add_argument("--reset-state", action="store_true")
    args = p.parse_args()

    PPO_ROOT = FLYWHEEL_ROOT / args.ppo_dir_name
    AUDIT_ROOT = FLYWHEEL_ROOT / args.audit_dir_name
    ANCHOR_DIR = AUDIT_ROOT / "anchors"
    LADDER_LOG_DIR = AUDIT_ROOT / "ladder_logs"

    log_msg(
        f"=== AUTO PPO LADDER START | branch={args.branch} | ppo_dir={args.ppo_dir_name} | "
        f"audit_dir={args.audit_dir_name} | real_data={args.real_data_dir_name} | "
        f"flywheel={args.flywheel_tag} | wait_task={args.wait_for_task or 'none'} ==="
    )
    if args.wait_for_task:
        wait_for_active_training(args.wait_for_task, poll_sec=args.poll_sec)

    branches = ["sports", "wild"] if args.branch == "all" else [args.branch]
    summary: dict[str, Any] = {}
    for mode in branches:
        log_msg(f"================ BRANCH: {mode.upper()} ================")
        summary[mode] = run_branch(mode, args)

    summary_path = AUDIT_ROOT / "ladder_summary_latest.json"
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    log_msg(f"=== AUTO PPO LADDER COMPLETE -> {summary_path} ===")


if __name__ == "__main__":
    main()
