"""Cross-platform resumable 4-stage halving-LR PPO annealing ladder from R6 BC.

Default schedule (fixed LR & ent_coef inside every 200-update stage):
  Stage 1:   0 -> 200 | lr=2e-5  | ent_coef=0.006 | clip_eps=0.10 | kl_coef=0.01
  Stage 2: 200 -> 400 | lr=1e-5  | ent_coef=0.004 | clip_eps=0.10 | kl_coef=0.01
  Stage 3: 400 -> 600 | lr=5e-6  | ent_coef=0.003 | clip_eps=0.08 | kl_coef=0.01
  Stage 4: 600 -> 800 | lr=2.5e-6| ent_coef=0.002 | clip_eps=0.08 | kl_coef=0.01

Runs strictly ONE branch (`--mode sports` or `--mode wild`) so C70 and Colab L4
never collide or auto-start the other branch.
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

RL_DIR = Path(__file__).resolve().parent


def ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str) -> None:
    print(f"[halving {ts()}] {msg}", flush=True)


def parse_csv_floats(raw: str) -> list[float]:
    vals = [float(x.strip()) for x in raw.split(",") if x.strip()]
    if not vals:
        raise ValueError(f"Empty float list: {raw!r}")
    return vals


def read_ckpt_update(ckpt_path: Path) -> int:
    import torch

    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    meta = ck.get("meta") or {}
    return int(meta.get("update", ck.get("update", 0)) or 0)


def main() -> None:
    p = argparse.ArgumentParser(description="Single-branch fixed-stage halving-LR PPO ladder from R6 BC")
    p.add_argument("--python-exe", type=str, default=sys.executable)
    p.add_argument("--mode", choices=["sports", "wild"], required=True)
    p.add_argument("--seed-ckpt", type=str, required=True, help="Starting R6 BC checkpoint")
    p.add_argument("--build-profile", type=str, required=True, help="Path to build_profile_<mode>.json")
    p.add_argument("--save-dir", type=str, required=True, help="Directory for checkpoints, logs, and ladder state")
    p.add_argument("--stage-updates", type=int, default=200)
    p.add_argument("--lrs", type=str, default="2e-5,1e-5,5e-6,2.5e-6")
    p.add_argument("--ent-coefs", type=str, default="0.006,0.004,0.003,0.002")
    p.add_argument("--clip-eps-list", type=str, default="0.10,0.10,0.08,0.08")
    p.add_argument("--kl-coef", type=float, default=0.01)
    p.add_argument("--kl-refresh-every", type=int, default=80)
    p.add_argument("--sparring-rate", type=float, default=-1.0, help="<0 uses default (sports=0.50, wild=0.55)")
    p.add_argument("--workers", type=int, default=48)
    p.add_argument("--envs-per-worker", type=int, default=11)
    p.add_argument("--teacher-total", type=int, default=0)
    p.add_argument("--teacher-d1-total", type=int, default=48)
    p.add_argument("--rollout-steps", type=int, default=128)
    p.add_argument("--minibatch", type=int, default=2048)
    p.add_argument("--grad-accum", type=int, default=2)
    p.add_argument("--eval-workers", type=int, default=4)
    p.add_argument("--eval-interval", type=int, default=20)
    p.add_argument("--save-milestone-every", type=int, default=50)
    p.add_argument("--eval-episodes", type=int, default=64)
    p.add_argument("--eval-teacher", type=int, default=64)
    p.add_argument("--eval-sparring", type=int, default=64)
    p.add_argument("--no-async-eval", action="store_true")
    p.add_argument("--no-double-buffer", action="store_true")
    p.add_argument("--sync-hook", type=str, default="", help="Optional shell command run after each stage finishes")
    args = p.parse_args()

    mode = args.mode
    sparring_rate = args.sparring_rate if args.sparring_rate >= 0.0 else (0.50 if mode == "sports" else 0.55)
    seed_ckpt = Path(args.seed_ckpt).resolve()
    build_profile = Path(args.build_profile).resolve()
    save_dir = Path(args.save_dir).resolve()
    save_dir.mkdir(parents=True, exist_ok=True)
    log_dir = save_dir / "stage_logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    state_path = save_dir / "halving_state.json"

    if not seed_ckpt.exists():
        raise FileNotFoundError(f"Missing seed checkpoint: {seed_ckpt}")
    if not build_profile.exists():
        raise FileNotFoundError(f"Missing build profile: {build_profile}")

    lrs = parse_csv_floats(args.lrs)
    ents = parse_csv_floats(args.ent_coefs)
    clips = parse_csv_floats(args.clip_eps_list)
    n_stages = len(lrs)

    state = {
        "mode": mode,
        "seed_ckpt": str(seed_ckpt),
        "build_profile": str(build_profile),
        "stage_updates": args.stage_updates,
        "lrs": lrs,
        "ent_coefs": ents,
        "clip_eps_list": clips,
        "kl_coef": args.kl_coef,
        "sparring_rate": sparring_rate,
        "workers": args.workers,
        "envs_per_worker": args.envs_per_worker,
        "started_at": ts(),
        "completed_stages": [],
        "status": "RUNNING",
    }
    if state_path.exists():
        prev = json.loads(state_path.read_text(encoding="utf-8"))
        state["started_at"] = prev.get("started_at", state["started_at"])
        state["completed_stages"] = prev.get("completed_stages", [])
    state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")

    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"

    log(
        f"START mode={mode} seed={seed_ckpt.name} save_dir={save_dir} "
        f"stages={n_stages}x{args.stage_updates} lrs={lrs} ents={ents} "
        f"workers={args.workers}x{args.envs_per_worker} sparring={sparring_rate}"
    )

    latest_ckpt = save_dir / "latest_6v6.pt"

    for i in range(n_stages):
        start_u = i * args.stage_updates
        target_u = (i + 1) * args.stage_updates
        lr = lrs[i]
        ent_coef = ents[min(i, len(ents) - 1)]
        clip_eps = clips[min(i, len(clips) - 1)]
        milestone_ckpt = save_dir / f"upd{target_u:04d}_6v6.pt"
        if milestone_ckpt.exists():
            log(f"Stage {i+1}/{n_stages} ({start_u}->{target_u}, lr={lr:g}) already complete ({milestone_ckpt.name}); skipping.")
            if not any(s.get("stage") == i + 1 for s in state["completed_stages"]):
                state["completed_stages"].append(
                    {"stage": i + 1, "start_u": start_u, "target_u": target_u, "lr": lr, "ent_coef": ent_coef, "skipped_existing": True}
                )
                state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
            continue

        if latest_ckpt.exists():
            resume_args = ["--resume", str(latest_ckpt)]
            cur_u = read_ckpt_update(latest_ckpt)
            log(f"Stage {i+1}/{n_stages}: resuming {latest_ckpt.name} (upd={cur_u}) -> {target_u} @ lr={lr:g} (CONST), ent={ent_coef:g} (CONST), clip={clip_eps:g}")
        elif i == 0:
            resume_args = ["--resume", str(seed_ckpt), "--reset-update"]
            log(f"Stage {i+1}/{n_stages}: cold-starting from {seed_ckpt.name} -> {target_u} @ lr={lr:g} (CONST), ent={ent_coef:g} (CONST), clip={clip_eps:g}")
        else:
            raise RuntimeError(f"Expected {latest_ckpt} before stage {i+1}")

        stage_log = log_dir / f"stage{i+1}_{mode}_{start_u}_to_{target_u}_lr{lr:g}.log"
        cmd = [
            args.python_exe,
            "-u",
            str(RL_DIR / "train.py"),
            "--obs-mode", "live",
            "--rule-mode", mode,
            "--build-mode", "resist_only",
            "--build-profile", str(build_profile),
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", f"{sparring_rate}",
            "--sparring-max", "2",
            "--team-size", "6",
            *resume_args,
            "--workers", str(args.workers),
            "--envs-per-worker", str(args.envs_per_worker),
            "--rollout-steps", str(args.rollout_steps),
            "--updates", str(target_u),
            "--d-model", "256",
            "--layers", "4",
            "--nhead", "8",
            "--ff-mult", "4",
            "--minibatch", str(args.minibatch),
            "--grad-accum", str(args.grad_accum),
            "--privileged-critic",
            "--live-val-distill", "0.5",
            "--ema-decay", "0.999",
            "--lr", f"{lr:g}",
            "--const-lr",
            "--clip-eps", f"{clip_eps:g}",
            "--ent-coef", f"{ent_coef:g}",
            "--const-ent",
            "--kl-coef", f"{args.kl_coef:g}",
            "--kl-refresh-every", str(args.kl_refresh_every),
            "--snapshot-interval", "4",
            "--league-pin-every", "25",
            "--league-max-recent", "32",
            "--league-max-pinned", "64",
            "--league-opps", "4",
            "--shaping", "0.0",
            "--shaping-end-frac", "0.0",
            "--teacher-total", str(args.teacher_total),
            "--teacher-d1-total", str(args.teacher_d1_total),
            "--peak-script-per-worker", "0",
            "--eval-interval", str(args.eval_interval),
            "--save-milestone-every", str(args.save_milestone_every),
            "--eval-episodes", str(args.eval_episodes),
            "--eval-teacher", str(args.eval_teacher),
            "--eval-sparring", str(args.eval_sparring),
            "--eval-sparring-bot", "teacher_d1",
            "--save-dir", str(save_dir),
        ]
        if not args.no_double_buffer:
            cmd.append("--double-buffer")
        if not args.no_async_eval:
            cmd.extend(["--async-eval", "--eval-workers", str(args.eval_workers)])

        t0 = time.time()
        log(f"RUN -> {stage_log.name}")
        with stage_log.open("a", encoding="utf-8", errors="replace") as lf:
            lf.write(f"\n===== [{ts()}] {' '.join(cmd)} =====\n")
            lf.flush()
            proc = subprocess.Popen(
                cmd,
                cwd=str(RL_DIR),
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
                lf.write(line)
                lf.flush()
                sys.stdout.write(line)
                sys.stdout.flush()
            rc = proc.wait()
        dt = time.time() - t0
        if rc != 0:
            state["status"] = f"FAILED_STAGE_{i+1}_RC_{rc}"
            state["updated_at"] = ts()
            state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
            raise RuntimeError(f"Stage {i+1} failed (rc={rc}); see {stage_log}")

        state["completed_stages"].append(
            {
                "stage": i + 1,
                "start_u": start_u,
                "target_u": target_u,
                "lr": lr,
                "ent_coef": ent_coef,
                "clip_eps": clip_eps,
                "elapsed_s": round(dt, 1),
                "finished_at": ts(),
                "log_file": str(stage_log),
            }
        )
        state["updated_at"] = ts()
        state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
        log(f"Stage {i+1}/{n_stages} DONE in {dt/60:.1f} min")

        if args.sync_hook:
            log(f"Running sync hook: {args.sync_hook}")
            subprocess.run(args.sync_hook, shell=True, check=False)

        if (save_dir / "EARLY_STOP").exists():
            log(f"EARLY_STOP detected in {save_dir} after Stage {i+1}; stopping remaining PPO stages cleanly.")
            state["early_stopped"] = True
            break

    state["status"] = "DONE"
    state["finished_at"] = ts()
    state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"ALL {n_stages} STAGES COMPLETE -> {save_dir}")


if __name__ == "__main__":
    main()
