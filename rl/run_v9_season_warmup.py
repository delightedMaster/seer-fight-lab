"""Turnkey 6v6 Season Pool Rotation & Focus-Spirit Warmup Runner (`rl/run_v9_season_warmup.py`).

Designed for Peak Sports seasonal pool updates:
  - Unbanning existing banned spirits (counts as newly entering the Sports pool!)
  - Banning 3 new spirits (immediately excluded from Sports team sampling while keeping vocab stable)
  - Adjusting 限2 / 限3 restriction tiers
  - Adding 3-4 brand-new spirits

Warmup scaling rule (6v6 oversampling curriculum, zero 1v1 distribution shift):
  - Default warmup budget: `1,000,000` games per 3-4 focused spirits (`ceil(N / 4) * 1,000,000`):
      * 3-4 spirits (e.g. 3 unbanned OR 3-4 new)         -> 1,000,000 warmup games (~2h)
      * 6-7 spirits (e.g. 3 unbanned + 3-4 new spirits)  -> 2,000,000 warmup games (~4h)
  - Holds `--focus-rate` (default 0.65, 1..2 focus pets/team, shuffled across lead & bench) for
    the first 80% of warmup games, then linearly anneals to 0.0 over the final 20% via live
    `set_pool_config` (no worker restart!).
  - Follows immediately with `--cooldown-games` (default 1,500,000, ~3h) of uniform full-pool
    6v6 R-NaD self-play so the entire pool settles cleanly into the new seasonal Nash equilibrium.
  - Optionally (`--retrain-bp`) generates 60k pure self-play games on the new seasonal pool and
    trains a fresh anti-hallucination `BPSetTransformer(main_effect_residual=True)`.

Example (preview only):
    python rl/run_v9_season_warmup.py ^
      --season-name s2027_q1 ^
      --unban-ids 3311,3684,4186 ^
      --ban-ids 4950,5000,3291 ^
      --new-ids 5010,5011,5012 ^
      --limit2-ids 3311,4971 ^
      --limit3-ids 4258 ^
      --dry-run
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
REPO_ROOT = RL_DIR.parent
DEFAULT_SRC_DIR = RL_DIR / "checkpoints_v9_zero" / "sports" / "stage0b3_allcore_12h"
DEFAULT_OUT_ROOT = RL_DIR / "checkpoints_v9_zero" / "sports"


def parse_id_list(raw: str) -> list[int]:
    out: list[int] = []
    seen: set[int] = set()
    for tok in str(raw or "").replace(";", ",").split(","):
        tok = tok.strip()
        if not tok:
            continue
        val = int(tok)
        if val not in seen:
            seen.add(val)
            out.append(val)
    return out


def compute_focus_warmup_games(n_focus: int, games_per_block: int = 1_000_000, spirits_per_block: int = 4) -> int:
    """Scale 6v6 focus warmup games at 1,000,000 games per 3-4 added/unbanned spirits."""
    if n_focus <= 0:
        return 0
    blocks = max(1, math.ceil(n_focus / max(1, spirits_per_block)))
    return int(blocks * games_per_block)


def build_season_pool_json(
    *,
    base_pool_file: Path | None,
    ban_ids: list[int],
    unban_ids: list[int],
    limit2_ids: list[int],
    limit3_ids: list[int],
    season_name: str,
) -> dict:
    payload: dict = {}
    if base_pool_file and base_pool_file.exists():
        payload = json.loads(base_pool_file.read_text(encoding="utf-8"))
    payload["defaultRole"] = "core"
    payload["season"] = season_name
    payload["generatedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if unban_ids:
        payload["unban"] = unban_ids
    if limit3_ids:
        payload["limit3"] = limit3_ids
    if limit2_ids:
        payload["limit2"] = limit2_ids
    if ban_ids:
        payload["ban"] = ban_ids
    return payload


def read_ckpt_games(ckpt_path: Path) -> int:
    if not ckpt_path.exists():
        return 0
    import torch

    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    return int((ck.get("meta") or {}).get("total_games", 0) or 0)


def seed_season_dir(src_dir: Path, dst_dir: Path, max_milestones: int = 4) -> Path:
    """Warm-start a new seasonal training dir with model + critic + EMA + a light league anchor."""
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst_latest = dst_dir / "latest_6v6.pt"
    if dst_latest.exists():
        return dst_latest
    for fname in ("latest_6v6.pt", "priv_critic_latest_6v6.pt", "ema_latest_6v6.pt"):
        src_f = src_dir / fname
        if src_f.exists():
            shutil.copy2(src_f, dst_dir / fname)
    # Keep only a few recent anchors so new-rule Nash equilibrium isn't dragged by stale-rule history
    ms_files = sorted(src_dir.glob("upd*_6v6.pt"), key=lambda p: p.stat().st_mtime)[-max(0, int(max_milestones)):]
    for ms in ms_files:
        shutil.copy2(ms, dst_dir / ms.name)
    if not dst_latest.exists():
        raise FileNotFoundError(f"Warm-start checkpoint not found: {src_dir / 'latest_6v6.pt'}")
    return dst_latest


def main() -> None:
    p = argparse.ArgumentParser(description="6v6 Season Pool Rotation & Focus-Spirit Warmup Runner")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--season-name", type=str, required=True, help="Short tag for this season run (e.g. s2027_q1)")
    p.add_argument("--src-dir", type=str, default=str(DEFAULT_SRC_DIR), help="Warm-start checkpoint directory")
    p.add_argument("--base-pool-file", type=str, default=str(REPO_ROOT / "simulator" / "sports-all-core-pool.json"))
    p.add_argument("--pool-file", type=str, default="", help="Optional pre-authored season pool JSON (skips auto-generation)")
    p.add_argument("--ban-ids", type=str, default="", help="Comma-separated monster IDs to ban in this Sports season (e.g. 3 new bans)")
    p.add_argument("--unban-ids", type=str, default="", help="Comma-separated previously banned IDs to release into Sports (auto-added to focus warmup)")
    p.add_argument("--new-ids", type=str, default="", help="Comma-separated newly added monster IDs (auto-added to focus warmup)")
    p.add_argument("--focus-ids", type=str, default="", help="Optional explicit extra focus IDs (merged with --unban-ids and --new-ids)")
    p.add_argument("--limit2-ids", type=str, default="", help="Comma-separated IDs overridden to 限2")
    p.add_argument("--limit3-ids", type=str, default="", help="Comma-separated IDs overridden to 限3")
    p.add_argument("--focus-rate", type=float, default=0.65, help="Per-team focus injection probability during warmup (default 0.65)")
    p.add_argument("--focus-max", type=int, default=2, help="Max focus spirits injected per team (default 2)")
    p.add_argument("--focus-games", type=int, default=0, help="Explicit warmup games (0=auto: 1,000,000 per 3-4 focus spirits)")
    p.add_argument("--cooldown-games", type=int, default=1_500_000, help="Uniform full-pool 6v6 R-NaD games after warmup anneals to 0.0")
    p.add_argument("--seed-anchors", type=int, default=4, help="Number of prior league anchors to seed (keep small on major rule changes)")
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--envs-6v6", type=int, default=22)
    p.add_argument("--retrain-bp", action="store_true", help="After training, generate 60k pure self-play games & retrain anti-hallucination BP-Net")
    p.add_argument("--bp-games", type=int, default=60000)
    p.add_argument("--dry-run", action="store_true", help="Print plan & generated commands without executing")
    args = p.parse_args()

    ban_ids = parse_id_list(args.ban_ids)
    ban_set = set(ban_ids)
    unban_ids = [x for x in parse_id_list(args.unban_ids) if x not in ban_set]
    new_ids = [x for x in parse_id_list(args.new_ids) if x not in ban_set]
    extra_focus = [x for x in parse_id_list(args.focus_ids) if x not in ban_set]
    limit2_ids = [x for x in parse_id_list(args.limit2_ids) if x not in ban_set]
    limit3_ids = [x for x in parse_id_list(args.limit3_ids) if x not in ban_set]

    focus_ids: list[int] = []
    for x in (*unban_ids, *new_ids, *extra_focus):
        if x not in focus_ids and x not in ban_set:
            focus_ids.append(x)

    focus_games = int(args.focus_games) if args.focus_games > 0 else compute_focus_warmup_games(len(focus_ids))
    cooldown_games = max(0, int(args.cooldown_games))
    total_new_games = focus_games + cooldown_games
    eff_focus_rate = float(args.focus_rate) if focus_ids and focus_games > 0 else 0.0

    save_dir = DEFAULT_OUT_ROOT / f"season_{args.season_name}"
    pool_path = Path(args.pool_file).resolve() if args.pool_file else (save_dir / f"pool_{args.season_name}.json")
    src_dir = Path(args.src_dir)
    cur_games = read_ckpt_games(save_dir / "latest_6v6.pt") if (save_dir / "latest_6v6.pt").exists() else read_ckpt_games(src_dir / "latest_6v6.pt")
    target_games = cur_games + total_new_games

    print(f"=== V9-Zero 6v6 Season Warmup Plan [{args.season_name}] ===", flush=True)
    print(f"  src_dir       : {src_dir} (cur_games={cur_games:,})", flush=True)
    print(f"  save_dir      : {save_dir}", flush=True)
    print(f"  pool_file     : {pool_path}", flush=True)
    print(f"  ban_ids ({len(ban_ids):2d})  : {ban_ids}", flush=True)
    print(f"  unban_ids({len(unban_ids):2d}) : {unban_ids}", flush=True)
    print(f"  new_ids ({len(new_ids):2d})  : {new_ids}", flush=True)
    print(f"  limit2 / 3    : 限2={limit2_ids} | 限3={limit3_ids}", flush=True)
    print(f"  focus_ids({len(focus_ids):2d}) : {focus_ids}", flush=True)
    print(f"  warmup        : +{focus_games:,}g @ focus_rate={eff_focus_rate:.2f} (max {args.focus_max}/team, 80% steady + 20% anneal)", flush=True)
    print(f"  cooldown      : +{cooldown_games:,}g @ uniform full-pool (focus_rate=0.00)", flush=True)
    print(f"  total_budget  : +{total_new_games:,}g -> target={target_games:,}g (est ~{total_new_games / 500_000:.1f}h on RTX 4080 SUPER)", flush=True)

    train_cmd = [
        args.python_exe, "-u", "train.py",
        "--team-size", "6",
        "--rule-mode", "sports",
        "--build-mode", "resist_only",
        "--obs-mode", "live",
        "--obs-style", "pure",
        "--pool-mode", "all",
        "--pool-file", str(pool_path),
        "--use-v8-heads",
        "--pure-selfplay",
        "--sp-frac", "0.80",
        "--resume", str(save_dir / "latest_6v6.pt"),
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
        "--eval-workers", "8",
        "--save-dir", str(save_dir),
    ]
    if focus_ids and eff_focus_rate > 0.0:
        train_cmd.extend([
            "--focus-ids", ",".join(str(x) for x in focus_ids),
            "--focus-rate", f"{eff_focus_rate:.4f}",
            "--focus-max", str(int(args.focus_max)),
            "--focus-games", str(int(focus_games)),
        ])

    if args.dry_run:
        print("\n[dry-run] Command:\n  " + " ".join(train_cmd), flush=True)
        return

    save_dir.mkdir(parents=True, exist_ok=True)
    if not args.pool_file:
        pool_obj = build_season_pool_json(
            base_pool_file=(Path(args.base_pool_file) if args.base_pool_file else None),
            ban_ids=ban_ids,
            unban_ids=unban_ids,
            limit2_ids=limit2_ids,
            limit3_ids=limit3_ids,
            season_name=args.season_name,
        )
        pool_path.write_text(json.dumps(pool_obj, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[season] Wrote pool file -> {pool_path}", flush=True)

    seed_season_dir(src_dir, save_dir, max_milestones=args.seed_anchors)
    env = dict(os.environ)
    env["KMP_DUPLICATE_LIB_OK"] = "TRUE"
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"

    log_path = save_dir / f"train_{args.season_name}.log"
    with log_path.open("a", encoding="utf-8", errors="replace") as lf:
        lf.write(f"\n===== [{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {' '.join(train_cmd)} =====\n")
        lf.flush()
        rc = subprocess.run(train_cmd, cwd=str(RL_DIR), env=env, stdout=lf, stderr=subprocess.STDOUT).returncode
    if rc != 0:
        raise SystemExit(f"Season training failed with rc={rc}; inspect {log_path}")

    final_ckpt = DEFAULT_OUT_ROOT / f"v9_zero_{args.season_name}_6v6.pt"
    shutil.copy2(save_dir / "latest_6v6.pt", final_ckpt)
    print(f"[season] Saved seasonal checkpoint -> {final_ckpt}", flush=True)

    if args.retrain_bp:
        bp_out = RL_DIR / "checkpoints_v9_zero" / f"bp_net_v9_{args.season_name}_res_sports_6v6.pt"
        bp_cache = RL_DIR / "checkpoints_v9_zero" / f"bp_games_v9_{args.season_name}_sports_60k.npz"
        bp_cmd = [
            args.python_exe, "-u", "train_bp_net.py",
            "--sports-ckpt", str(final_ckpt),
            "--gen-sports-games", str(int(args.bp_games)),
            "--gen-wild-games", "0",
            "--pure-selfplay",
            "--main-effect-residual",
            "--res-l2", "0.08",
            "--build-mode", "resist_only",
            "--pool-file", str(pool_path),
            "--workers", "16",
            "--envs-per-worker", "8",
            "--epochs", "35",
            "--out", str(bp_out),
            "--cache-games", str(bp_cache),
        ]
        rc_bp = subprocess.run(bp_cmd, cwd=str(RL_DIR), env=env).returncode
        if rc_bp != 0:
            raise SystemExit(f"BP-Net retrain failed with rc={rc_bp}")
        print(f"[season] Saved seasonal BP-Net -> {bp_out}", flush=True)


if __name__ == "__main__":
    main()
