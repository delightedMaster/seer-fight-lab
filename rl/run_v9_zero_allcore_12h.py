"""Hands-free 12-Hour All-Core Sports V9-Zero Extended Self-Play R-NaD Orchestrator.

Warm-starts cleanly from the 11.4M V9-Zero Sports checkpoint (`stage0b2_6v6_rnad`) into a fresh
directory (`stage0b3_allcore_12h`), promoting ALL 76 READY spirits into the `core` pool via
`simulator/sports-all-core-pool.json` (`--pool-mode all --build-mode resist_only`):
  - Keeps every spirit's curated optimal archetype (刷法) and existing gems untouched.
  - Unlocks all 36 former sparring spirits (`buildLock=false`) so every spirit gets full
    resistance, suit, and title diversity with zero sparring handicap.
  - Runs in +1.5M-game (~3h) milestone chunks for an exact wall-clock budget (default 12.0h),
    evaluating Two-Group Arena vs V8 Sports Champion after each milestone and at deadline.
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
REPO_ROOT = RL_DIR.parent
DEFAULT_OUT_DIR = RL_DIR / "checkpoints_v9_zero" / "sports"
DEFAULT_SRC_DIR = DEFAULT_OUT_DIR / "stage0b2_6v6_rnad"
DEFAULT_POOL_FILE = REPO_ROOT / "simulator" / "sports-all-core-pool.json"
DEFAULT_BENCH_CKPT = DEFAULT_OUT_DIR / "v9_zero_allcore_ext_15p9m_6v6.pt"
DEFAULT_BENCH_LABEL = "V9-AllCore-15p9m"
DEFAULT_V8_CHAMP = RL_DIR / "checkpoints_v8" / "r2_sports" / "ppo_sweetspot_sports" / "ppo_sweetspot_champion_6v6.pt"


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str, log_file: Path | None = None) -> None:
    line = f"[v9-allcore {ts()}] {msg}"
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


def seed_allcore_dir(src_dir: Path, dst_dir: Path, master_log: Path) -> Path:
    """Seed fresh `stage0b3_allcore_12h` from `stage0b2_6v6_rnad` once (idempotent)."""
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst_latest = dst_dir / "latest_6v6.pt"
    if dst_latest.exists():
        return dst_latest

    for fname in ("latest_6v6.pt", "priv_critic_latest_6v6.pt", "ema_latest_6v6.pt"):
        src_f = src_dir / fname
        if src_f.exists():
            shutil.copy2(src_f, dst_dir / fname)
            log(f"Seeded {fname} from {src_dir.name}", master_log)

    # Seed up to 8 most recent pinned league milestones for PFSP opponent diversity
    ms_files = sorted(src_dir.glob("upd*_6v6.pt"), key=lambda p: p.stat().st_mtime)[-8:]
    for ms in ms_files:
        shutil.copy2(ms, dst_dir / ms.name)
    if ms_files:
        log(f"Seeded {len(ms_files)} league milestones from {src_dir.name}", master_log)

    if not dst_latest.exists():
        fallback = DEFAULT_OUT_DIR / "v9_zero_ext_11p4m_6v6.pt"
        if not fallback.exists():
            raise FileNotFoundError(f"Missing warm-start checkpoint: {src_dir / 'latest_6v6.pt'} and {fallback}")
        shutil.copy2(fallback, dst_latest)
        log(f"Seeded latest_6v6.pt from fallback {fallback.name}", master_log)
    return dst_latest


def run_cmd_logged(
    cmd: list[str],
    log_file: Path,
    *,
    deadline_epoch: float | None = None,
    early_stop_file: Path | None = None,
) -> int:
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
    bench_ckpt: Path,
    bench_label: str,
    tag: str,
    arena_dir: Path,
    *,
    nn_games: int,
    mcts_games: int,
    mcts_workers: int,
    master_log: Path,
) -> dict:
    out_json = arena_dir / f"arena_allcore_{tag}.json"
    out_log = arena_dir / f"arena_allcore_{tag}.log"
    log(f"Running 2-group all-pool arena [{tag}]: {v9_ckpt.name} vs {bench_ckpt.name} ({bench_label}, NN={nn_games}g, MCTS={mcts_games}g)", master_log)
    cmd = [
        python_exe, "-u", "benchmark_v9_vs_v8.py",
        "--ckpt-a", str(v9_ckpt),
        "--ckpt-b", str(bench_ckpt),
        "--label-a", f"V9-AllCore-{tag}",
        "--label-b", bench_label,
        "--rule-mode", "sports",
        "--pool-mode", "all",
        "--build-mode", "resist_only",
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
        "--seed", "20261228",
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
    p = argparse.ArgumentParser(description="12-Hour All-Core Sports V9-Zero Self-Play R-NaD")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--out-dir", type=str, default=str(DEFAULT_OUT_DIR))
    p.add_argument("--src-dir", type=str, default=str(DEFAULT_SRC_DIR))
    p.add_argument("--pool-file", type=str, default=str(DEFAULT_POOL_FILE))
    p.add_argument("--bench-ckpt", type=str, default=str(DEFAULT_BENCH_CKPT), help="Defender benchmark checkpoint (default: V9-AllCore-15p9m)")
    p.add_argument("--bench-label", type=str, default="", help="Defender benchmark label (default auto-inferred)")
    p.add_argument("--v8-ckpt", type=str, default="", help="Deprecated alias for --bench-ckpt")
    p.add_argument("--hours", type=float, default=12.0)
    p.add_argument("--until", type=str, default="", help="Optional exact deadline 'YYYY-MM-DD HH:MM:SS'")
    p.add_argument("--block-games", type=int, default=1_500_000)
    p.add_argument("--max-blocks", type=int, default=0, help="Optional max number of blocks (0=unlimited until deadline)")
    p.add_argument("--nn-games", type=int, default=200)
    p.add_argument("--mcts-games", type=int, default=64)
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-6v6", type=int, default=22)
    p.add_argument("--mcts-workers", type=int, default=16)
    args = p.parse_args()

    out_dir = Path(args.out_dir)
    src_dir = Path(args.src_dir)
    pool_file = Path(args.pool_file).resolve()
    bench_ckpt = Path(args.v8_ckpt) if args.v8_ckpt else Path(args.bench_ckpt)
    is_v8_bench = "checkpoints_v8" in str(bench_ckpt).lower() or "ppo_sweetspot" in bench_ckpt.name.lower()
    if args.bench_label:
        bench_label = args.bench_label
    elif is_v8_bench:
        bench_label = "V8-Sports-Champ"
    elif bench_ckpt.resolve() == DEFAULT_BENCH_CKPT.resolve():
        bench_label = DEFAULT_BENCH_LABEL
    else:
        bench_label = bench_ckpt.stem
    bench_tag = "v8" if is_v8_bench else "v9"
    save_dir = out_dir / "stage0b3_allcore_12h"
    arena_dir = out_dir / f"arena_allcore_vs_{bench_tag}"
    arena_dir.mkdir(parents=True, exist_ok=True)
    master_log = out_dir / "allcore_12h_master.log"
    train_log = out_dir / "00b4_6v6_rnad_allcore_12h.log"
    summary_json = arena_dir / "summary_allcore_12h.json"

    start_time = time.time()
    if args.until:
        deadline_dt = datetime.strptime(args.until.strip(), "%Y-%m-%d %H:%M:%S")
        deadline = deadline_dt.timestamp()
        deadline_str = deadline_dt.strftime("%Y-%m-%d %H:%M:%S")
        eff_hours = max(0.0, (deadline - start_time) / 3600.0)
    else:
        deadline = start_time + args.hours * 3600.0
        deadline_str = (datetime.now() + timedelta(hours=args.hours)).strftime("%Y-%m-%d %H:%M:%S")
        eff_hours = args.hours

    log(
        f"=== Starting 12-Hour All-Core V9-Zero Sports R-NaD ===\n"
        f"  pool_file   : {pool_file}\n"
        f"  bench_ckpt  : {bench_ckpt} ({bench_label})\n"
        f"  build_mode  : resist_only (curated archetypes & gems locked; all 76 spirits core)\n"
        f"  save_dir    : {save_dir}\n"
        f"  duration    : {eff_hours:.2f}h (deadline: {deadline_str})\n"
        f"  block_games : +{args.block_games:,} games/block",
        master_log,
    )

    seed_allcore_dir(src_dir, save_dir, master_log)

    results: list[dict] = []
    if summary_json.exists():
        try:
            prev = json.loads(summary_json.read_text(encoding="utf-8"))
            if isinstance(prev, list):
                results = prev
        except Exception:
            pass
    best_combo = max((float(r.get("combo_score", -1.0)) for r in results), default=-1.0)
    best_ckpt_dst = out_dir / f"v9_zero_allcore_best_vs_{bench_tag}_6v6.pt"

    def _record_result(res: dict, ckpt_src: Path) -> None:
        nonlocal best_combo
        results.append(res)
        summary_json.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
        sc = float(res.get("combo_score", -1.0))
        if sc > best_combo and ckpt_src.exists():
            best_combo = sc
            shutil.copy2(ckpt_src, best_ckpt_dst)
            log(f"NEW BEST ALL-CORE vs {bench_label} ({sc*100:.2f}%) -> {best_ckpt_dst.name}", master_log)

    block_idx = 0
    early_stop_file = save_dir / "EARLY_STOP"
    while time.time() + 180.0 < deadline:
        if args.max_blocks > 0 and block_idx >= args.max_blocks:
            break
        block_idx += 1
        if early_stop_file.exists():
            try:
                early_stop_file.unlink()
            except OSError:
                pass
        latest_ckpt = save_dir / "latest_6v6.pt"
        cur_games = int(read_ckpt_meta(latest_ckpt).get("total_games", 11_354_477) or 11_354_477)
        target_games = cur_games + args.block_games
        rem_h = (deadline - time.time()) / 3600.0
        log(
            f"[AllCore Block {block_idx}] Resuming from {cur_games:,}g -> target {target_games:,}g "
            f"(remaining budget: {rem_h:.2f}h)",
            master_log,
        )
        train_cmd = [
            args.python_exe, "-u", "train.py",
            "--team-size", "6",
            "--rule-mode", "sports",
            "--build-mode", "resist_only",
            "--obs-mode", "live",
            "--obs-style", "pure",
            "--pool-mode", "all",
            "--pool-file", str(pool_file),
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
            "--save-dir", str(save_dir),
        ]
        rc = run_cmd_logged(
            train_cmd,
            train_log,
            deadline_epoch=deadline,
            early_stop_file=early_stop_file,
        )
        if early_stop_file.exists():
            try:
                early_stop_file.unlink()
            except OSError:
                pass
        if rc != 0:
            log(f"ERROR: AllCore train block {block_idx} failed with rc={rc}; stopping loop.", master_log)
            break

        src_ema = (save_dir / "ema_latest_6v6.pt") if (save_dir / "ema_latest_6v6.pt").exists() else (save_dir / "latest_6v6.pt")
        new_games = int(read_ckpt_meta(src_ema).get("total_games", 0) or 0)
        tag = f"{new_games / 1_000_000:.1f}m".replace(".", "p")
        ms_copy = out_dir / f"v9_zero_allcore_ext_{tag}_6v6.pt"
        shutil.copy2(src_ema, ms_copy)
        log(f"[AllCore Block {block_idx}] Saved milestone {ms_copy.name} (games={new_games:,})", master_log)

        r_blk = run_arena(
            args.python_exe, ms_copy, bench_ckpt, bench_label, tag, arena_dir,
            nn_games=args.nn_games, mcts_games=args.mcts_games,
            mcts_workers=args.mcts_workers, master_log=master_log,
        )
        _record_result(r_blk, ms_copy)

    final_src = (save_dir / "ema_latest_6v6.pt") if (save_dir / "ema_latest_6v6.pt").exists() else (save_dir / "latest_6v6.pt")
    final_dst = out_dir / "v9_zero_allcore_12h_final_6v6.pt"
    if final_src.exists():
        shutil.copy2(final_src, final_dst)
    log(
        f"=== FINISHED 12-HOUR ALL-CORE V9-ZERO PIPELINE ===\n"
        f"  final_ckpt : {final_dst}\n"
        f"  best_bench : {best_ckpt_dst} vs {bench_label} (combo={best_combo*100:.2f}%)\n"
        f"  summary    : {summary_json}",
        master_log,
    )


if __name__ == "__main__":
    main()
