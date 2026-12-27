"""Hands-free Post-5M Two-Group Arena + Unconditional 12-Hour Extended Self-Play R-NaD Orchestrator.

Workflow:
  1. Waits cleanly until Stage 0B-2 (`v9_zero_stage0b2_6v6_5m.pt`) finishes and exits.
  2. Runs Two-Group Mirrored Sports 6v6 Arena vs V8 Sports Champion:
       - Group 1 (Pure NN): 200 mirrored games (`obs_style_0=pure` vs `obs_style_1=legacy`)
       - Group 2 (With MCTS): 64 mirrored games (`v8_clean`, W=6, sims=600, depth=6, native obs_style per side)
  3. Unconditionally continues pure self-play R-NaD for 12.0 hours (regardless of 5M win rate!),
     in ~1.5M-game (~3h) milestone chunks, running the Two-Group Arena after every milestone
     and at the clean 12-hour `EARLY_STOP` deadline, logging the full progression curve and
     saving `v9_zero_best_vs_v8_6v6.pt` + `v9_zero_12h_final_6v6.pt`.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
DEFAULT_OUT_DIR = RL_DIR / "checkpoints_v9_zero" / "sports"
DEFAULT_V8_CHAMP = RL_DIR / "checkpoints_v8" / "r2_sports" / "ppo_sweetspot_sports" / "ppo_sweetspot_champion_6v6.pt"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str, log_file: Path | None = None) -> None:
    line = f"[v9-post5m {ts()}] {msg}"
    print(line, flush=True)
    if log_file is not None:
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with log_file.open("a", encoding="utf-8", errors="replace") as lf:
            lf.write(line + "\n")


def read_ckpt_meta(ckpt_path: Path) -> dict:
    if not ckpt_path.exists():
        return {}
    import torch

    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    return dict(ck.get("meta") or {})


def is_stage0b2_train_running() -> bool:
    if os.name != "nt":
        return False
    cmd = [
        "powershell", "-NoProfile", "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'python*' -and $_.CommandLine -match 'stage0b2_6v6_rnad' -and $_.CommandLine -match 'train\\.py' } | Measure-Object | Select-Object -ExpandProperty Count",
    ]
    try:
        out = subprocess.check_output(cmd, text=True, timeout=15).strip()
        return int(out or "0") > 0
    except Exception:
        return False


def run_cmd_logged(cmd: list[str], log_file: Path, *, deadline_epoch: float | None = None, early_stop_file: Path | None = None) -> int:
    log_file.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env["KMP_DUPLICATE_LIB_OK"] = "TRUE"
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"

    stop_watcher = threading.Event()
    watchdog_thread: threading.Thread | None = None
    if deadline_epoch is not None and early_stop_file is not None:
        def _watch() -> None:
            while not stop_watcher.wait(5.0):
                if time.time() >= deadline_epoch:
                    try:
                        early_stop_file.write_text(f"deadline reached at {ts()}\n", encoding="utf-8")
                    except OSError:
                        pass
                    return
        watchdog_thread = threading.Thread(target=_watch, daemon=True)
        watchdog_thread.start()

    try:
        with log_file.open("a", encoding="utf-8", errors="replace") as lf:
            lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
            lf.flush()
            proc = subprocess.run(cmd, cwd=str(RL_DIR), env=env, stdout=lf, stderr=subprocess.STDOUT)
            return int(proc.returncode)
    finally:
        stop_watcher.set()
        if watchdog_thread is not None:
            watchdog_thread.join(timeout=2.0)


def run_arena(
    python_exe: str,
    v9_ckpt: Path,
    v8_ckpt: Path,
    tag: str,
    arena_dir: Path,
    *,
    nn_games: int,
    mcts_games: int,
    mcts_workers: int,
    master_log: Path,
) -> dict:
    out_json = arena_dir / f"arena_{tag}.json"
    out_log = arena_dir / f"arena_{tag}.log"
    log(f"Running 2-group arena [{tag}]: {v9_ckpt.name} vs {v8_ckpt.name} (NN={nn_games}g, MCTS={mcts_games}g)", master_log)
    cmd = [
        python_exe, "-u", "benchmark_v9_vs_v8.py",
        "--ckpt-a", str(v9_ckpt),
        "--ckpt-b", str(v8_ckpt),
        "--label-a", f"V9-Zero-{tag}",
        "--label-b", "V8-Sports-Champ",
        "--rule-mode", "sports",
        "--pool-mode", "core",
        "--build-mode", "fixed",
        "--nn-games", str(nn_games),
        "--mcts-games", str(mcts_games),
        "--preset-a", "v8_clean",
        "--preset-b", "v8_clean",
        "--worlds", "6",
        "--sims", "600",
        "--depth", "6",
        "--nn-workers", "16",
        "--nn-envs-per-worker", "8",
        "--mcts-workers", str(mcts_workers),
        "--mcts-envs-per-worker", "2",
        "--seed", "20261226",
        "--out", str(out_json),
    ]
    rc = run_cmd_logged(cmd, out_log)
    if rc != 0 or not out_json.exists():
        log(f"WARNING: Arena [{tag}] exited rc={rc} (see {out_log})", master_log)
        return {"tag": tag, "error": f"rc={rc}"}
    data = json.loads(out_json.read_text(encoding="utf-8"))
    meta = read_ckpt_meta(v9_ckpt)
    data["tag"] = tag
    data["timestamp"] = ts()
    data["games_trained"] = int(meta.get("total_games", 0) or 0)
    data["selfplay_elo"] = float(meta.get("selfplay_elo", 0.0) or 0.0)
    nn_sc = data.get("pure_nn", {}).get("score", 0.0)
    mcts_sc = data.get("mcts", {}).get("score", 0.0)
    data["combo_score"] = round(0.5 * (nn_sc + mcts_sc), 4)
    log(
        f"ARENA RESULT [{tag}] (trained={data['games_trained']:,}g, SP-Elo={data['selfplay_elo']:.0f}): "
        f"PureNN={nn_sc*100:.2f}% (Elo {data.get('pure_nn',{}).get('elo_diff',0):+.1f}) | "
        f"MCTS={mcts_sc*100:.2f}% (Elo {data.get('mcts',{}).get('elo_diff',0):+.1f}) | "
        f"Combo={data['combo_score']*100:.2f}%",
        master_log,
    )
    return data


def main() -> None:
    p = argparse.ArgumentParser(description="Post-5M Two-Group Arena + Unconditional 12-Hour Extended Self-Play R-NaD")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--out-dir", type=str, default=str(DEFAULT_OUT_DIR))
    p.add_argument("--v8-ckpt", type=str, default=str(DEFAULT_V8_CHAMP))
    p.add_argument("--hours", type=float, default=12.0, help="Extended self-play duration after 5M milestone (hours)")
    p.add_argument("--until", type=str, default="", help="Optional exact wall-clock deadline 'YYYY-MM-DD HH:MM:SS' (overrides --hours)")
    p.add_argument("--block-games", type=int, default=1_500_000, help="Games per self-play chunk between 2-group arena evaluations")
    p.add_argument("--nn-games", type=int, default=200)
    p.add_argument("--mcts-games", type=int, default=64)
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-6v6", type=int, default=22)
    p.add_argument("--mcts-workers", type=int, default=16)
    p.add_argument("--poll-secs", type=int, default=30)
    args = p.parse_args()

    out_dir = Path(args.out_dir)
    v8_ckpt = Path(args.v8_ckpt)
    s0b2_dir = out_dir / "stage0b2_6v6_rnad"
    s0b2_done = out_dir / "v9_zero_stage0b2_6v6_5m.pt"
    arena_dir = out_dir / "arena_vs_v8"
    arena_dir.mkdir(parents=True, exist_ok=True)
    master_log = out_dir / "post5m_12h_master.log"
    summary_json = arena_dir / "summary_12h.json"

    log(
        f"=== Armed Post-5M 2-Group Arena + {args.hours:.1f}h Extended R-NaD ===\n"
        f"  waiting_for : {s0b2_done}\n"
        f"  v8_champion : {v8_ckpt}\n"
        f"  arena       : Pure NN={args.nn_games}g + MCTS={args.mcts_games}g (pool=core, native obs_style per side)\n"
        f"  extended    : unconditional {args.hours:.1f}h in +{args.block_games:,}-game blocks",
        master_log,
    )

    # 1. Wait cleanly for Stage 0B-2 (5M) completion and process exit
    while (not s0b2_done.exists()) or is_stage0b2_train_running():
        time.sleep(max(5, args.poll_secs))
    time.sleep(5)
    log(f"Detected Stage 0B-2 5M completion: {s0b2_done}", master_log)

    results: list[dict] = []
    if summary_json.exists():
        try:
            prev = json.loads(summary_json.read_text(encoding="utf-8"))
            if isinstance(prev, list):
                results = prev
        except Exception:
            pass

    best_combo = max((float(r.get("combo_score", -1.0)) for r in results), default=-1.0)
    best_ckpt_dst = out_dir / "v9_zero_best_vs_v8_6v6.pt"

    def _record_result(res: dict, ckpt_src: Path) -> None:
        nonlocal best_combo
        results.append(res)
        summary_json.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
        sc = float(res.get("combo_score", -1.0))
        if sc > best_combo and ckpt_src.exists():
            best_combo = sc
            shutil.copy2(ckpt_src, best_ckpt_dst)
            log(f"NEW BEST vs V8 ({sc*100:.2f}%) -> {best_ckpt_dst.name}", master_log)

    # 2. Run 5M milestone Two-Group Arena (if not already recorded)
    if not any(r.get("tag") == "5p0m" for r in results):
        r5 = run_arena(
            args.python_exe, s0b2_done, v8_ckpt, "5p0m", arena_dir,
            nn_games=args.nn_games, mcts_games=args.mcts_games,
            mcts_workers=args.mcts_workers, master_log=master_log,
        )
        _record_result(r5, s0b2_done)

    # 3. Unconditional extended pure self-play R-NaD loop
    ext_start = time.time()
    if args.until:
        deadline_dt = datetime.strptime(args.until.strip(), "%Y-%m-%d %H:%M:%S")
        deadline = deadline_dt.timestamp()
        deadline_str = deadline_dt.strftime("%Y-%m-%d %H:%M:%S")
        eff_hours = max(0.0, (deadline - ext_start) / 3600.0)
    else:
        deadline = ext_start + args.hours * 3600.0
        deadline_str = (datetime.now() + timedelta(hours=args.hours)).strftime("%Y-%m-%d %H:%M:%S")
        eff_hours = args.hours
    log(f"Starting unconditional {eff_hours:.2f}h extended R-NaD self-play (deadline: {deadline_str})", master_log)

    block_idx = 0
    early_stop_file = s0b2_dir / "EARLY_STOP"
    while time.time() + 180.0 < deadline:
        block_idx += 1
        if early_stop_file.exists():
            try:
                early_stop_file.unlink()
            except OSError:
                pass
        latest_ckpt = s0b2_dir / "latest_6v6.pt"
        if not latest_ckpt.exists():
            latest_ckpt = s0b2_done
        cur_games = int(read_ckpt_meta(latest_ckpt).get("total_games", 5_000_000) or 5_000_000)
        target_games = cur_games + args.block_games
        rem_h = (deadline - time.time()) / 3600.0
        log(
            f"[Ext Block {block_idx}] Resuming from {cur_games:,}g -> target {target_games:,}g "
            f"(remaining budget: {rem_h:.2f}h)",
            master_log,
        )
        train_cmd = [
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
            "--resume", str(latest_ckpt),
            "--workers", str(args.workers),
            "--envs-per-worker", str(args.envs_6v6),
            "--rollout-steps", "128",
            "--updates", "200000",
            "--target-games", str(target_games),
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
            "--target-ent", "1.25",
            "--kl-coef", "0.0",
            "--rnad-eta", "0.03",
            "--kl-refresh-every", "60",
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
        ]
        rc = run_cmd_logged(
            train_cmd,
            out_dir / "00b3_6v6_rnad_ext12h.log",
            deadline_epoch=deadline,
            early_stop_file=early_stop_file,
        )
        if early_stop_file.exists():
            try:
                early_stop_file.unlink()
            except OSError:
                pass
        if rc != 0:
            log(f"ERROR: Extended train block {block_idx} failed with rc={rc}; stopping loop.", master_log)
            break

        src_ema = (s0b2_dir / "ema_latest_6v6.pt") if (s0b2_dir / "ema_latest_6v6.pt").exists() else (s0b2_dir / "latest_6v6.pt")
        new_games = int(read_ckpt_meta(src_ema).get("total_games", 0) or 0)
        tag = f"{new_games / 1_000_000:.1f}m".replace(".", "p")
        ms_copy = out_dir / f"v9_zero_ext_{tag}_6v6.pt"
        shutil.copy2(src_ema, ms_copy)
        log(f"[Ext Block {block_idx}] Saved milestone {ms_copy.name} (games={new_games:,})", master_log)

        r_blk = run_arena(
            args.python_exe, ms_copy, v8_ckpt, tag, arena_dir,
            nn_games=args.nn_games, mcts_games=args.mcts_games,
            mcts_workers=args.mcts_workers, master_log=master_log,
        )
        _record_result(r_blk, ms_copy)

    final_src = (s0b2_dir / "ema_latest_6v6.pt") if (s0b2_dir / "ema_latest_6v6.pt").exists() else (s0b2_dir / "latest_6v6.pt")
    final_dst = out_dir / "v9_zero_12h_final_6v6.pt"
    if final_src.exists():
        shutil.copy2(final_src, final_dst)
    log(
        f"=== FINISHED 12-HOUR EXTENDED V9-ZERO PIPELINE ===\n"
        f"  final_ckpt : {final_dst}\n"
        f"  best_vs_v8 : {best_ckpt_dst} (combo={best_combo*100:.2f}%)\n"
        f"  summary    : {summary_json}",
        master_log,
    )


if __name__ == "__main__":
    main()
