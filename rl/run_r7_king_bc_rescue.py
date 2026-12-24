"""Fast BC rescue ablation on the high-value sports_r7_king dataset (100k W=3/sims=256/pt20 + 5.5k blunder).

Brackets anchor_kl + confidence weighting + target_temp to keep v_corr_ov=0.859 & vs-teacher=58.8%
while stopping the noisy pure-Q tie flips (62.2% gap<0.10) from hurting H2H vs u0800.
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

RL = Path(r"D:\seer-fight-lab\rl")
BASE = RL / "checkpoints_v7_flywheel" / "sports_r7_king"
OUT = BASE / "bc_rescue"
OUT.mkdir(parents=True, exist_ok=True)
PY = sys.executable

ENV = dict(os.environ)
ENV["PYTHONUTF8"] = "1"
ENV["PYTHONUNBUFFERED"] = "1"
ENV["KMP_DUPLICATE_LIB_OK"] = "TRUE"

SRC = str(RL / "checkpoints_v7_flywheel" / "r6_bc_halving_sports" / "champion_annealed_6v6.pt")
FW_NPZ = str(BASE / "flywheel_r7_king_sports_mcts.npz")
BL_NPZ = str(BASE / "blunder_replay_sports_r7_king.npz")
OLD_BC = str(BASE / "flywheel_r7_king_sports_bc_6v6.pt")

VARIANTS = [
    ("rk_t020_kl05", {"target_temp": "0.20", "cw": "1.5", "kl": "0.50", "lr": "4.0e-5"}),
    ("rk_t020_kl10", {"target_temp": "0.20", "cw": "1.5", "kl": "1.00", "lr": "4.0e-5"}),
    ("rk_t020_kl20", {"target_temp": "0.20", "cw": "2.0", "kl": "2.00", "lr": "4.0e-5"}),
]


def ts():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def run(cmd, log_name):
    lp = OUT / log_name
    print(f"[rescue {ts()}] RUN: {log_name}", flush=True)
    t0 = time.time()
    with lp.open("w", encoding="utf-8", errors="replace") as lf:
        lf.write("CMD: " + " ".join(cmd) + "\n")
        lf.flush()
        proc = subprocess.Popen(cmd, cwd=str(RL), env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        assert proc.stdout is not None
        for line in proc.stdout:
            lf.write(line)
            lf.flush()
            if any(tok in line for tok in ("epoch ", "Early stop", "[bc] Done", "MILESTONE RANKING", "Rank ", " 1   ", " 2   ", " 3   ", " 4   ", " 5   ", "vs teacher", "vs heuristic", "vs peak_script", "Saved ->")):
                print("  " + line.rstrip(), flush=True)
        rc = proc.wait()
    print(f"[rescue {ts()}] DONE: {log_name} rc={rc} ({(time.time()-t0):.1f}s)", flush=True)
    if rc != 0:
        raise RuntimeError(f"{log_name} failed rc={rc}")


def main():
    ckpts = {"u0800": SRC, "rk_kl005": OLD_BC}
    for name, cfg in VARIANTS:
        ckpt_path = OUT / f"{name}.pt"
        ckpts[name] = str(ckpt_path)
        if not ckpt_path.exists():
            run([
                PY, "-u", "train_bc.py",
                "--data", FW_NPZ, f"{BL_NPZ}@12000",
                "--init-ckpt", SRC,
                "--out", str(ckpt_path),
                "--epochs", "20",
                "--warmup-epochs", "2",
                "--early-stop-patience", "5",
                "--batch-size", "512",
                "--lr", cfg["lr"],
                "--weight-decay", "1e-2",
                "--dropout", "0.05",
                "--save-dropout", "0.0",
                "--label-smoothing", "0.0",
                "--target-temp", cfg["target_temp"],
                "--ent-bonus", "0.0",
                "--obs-noise", "0.01",
                "--vf-coef", "0.8",
                "--value-blend", "0.55",
                "--confidence-weight-alpha", cfg["cw"],
                "--anchor-kl", cfg["kl"],
                "--symmetric-value-only",
            ], f"train_{name}.log")

    # 2048g Round-Robin among u0800 + original r7_king_bc + 3 rescued variants
    rr_out = OUT / "rescue_rr_2048g.json"
    if not rr_out.exists():
        cmd = [
            PY, "-u", "audit_r5_ppo_milestones.py",
            "--rule-mode", "sports",
            "--anchors", "", "--milestones", "",
            "--games", "2048",
            "--workers", "40",
            "--envs-per-worker", "4",
            "--out", str(rr_out),
        ]
        for k, v in ckpts.items():
            cmd += ["--extra-ckpt", f"{k}={v}"]
        run(cmd, "rr_2048g.log")

    # Quick entropy & value correlation check on 2048 samples
    import numpy as np, torch
    sys.path.insert(0, str(RL))
    from model import load_checkpoint
    d = np.load(FW_NPZ, allow_pickle=True)
    sl = slice(0, 2048)
    m_t = torch.from_numpy(d["mask"][sl].astype(bool))
    ov = d["outcome_value"][sl].astype(np.float32)
    tp_t = torch.from_numpy(d["target_probs"][sl].astype(np.float32))
    print("\n=== DISTRIBUTION CHECK (2048 samples) ===", flush=True)
    for k, v in ckpts.items():
        mdl, _ = load_checkpoint(v, device="cpu")
        mdl.eval()
        with torch.no_grad():
            logits, val = mdl(
                torch.from_numpy(d["global_feat"][sl].astype(np.float32)),
                torch.from_numpy(d["fighters"][sl].astype(np.float32)),
                torch.from_numpy(d["fighter_ids"][sl].astype(np.int64)),
                torch.from_numpy(d["actions"][sl].astype(np.float32)),
                torch.from_numpy(d["move_ids"][sl].astype(np.int64)),
                m_t,
                history=torch.from_numpy(d["history"][sl].astype(np.float32)),
                history_ids=torch.from_numpy(d["history_ids"][sl].astype(np.int64)),
            )
            p = torch.softmax(logits, dim=-1)
            ent = -(p * torch.log(p.clamp_min(1e-12))).sum(-1).mean().item()
            t1 = p.max(-1).values.mean().item()
            agree_tp = (logits.argmax(-1) == tp_t.argmax(-1)).float().mean().item()
            vcorr = float(np.corrcoef(val.numpy().ravel(), ov)[0, 1])
            print(f"  {k:14s} | ent={ent:.4f} | top1={t1:.4f} | agree_tp={agree_tp:.3f} | v_corr_ov={vcorr:.4f}", flush=True)

    # Gate 256g on the 3 new variants
    rr = json.loads(rr_out.read_text(encoding="utf-8"))
    new_names = [n for n, _ in VARIANTS]
    gate_out = OUT / "rescue_gate_256g.json"
    if not gate_out.exists():
        gcmd = [
            PY, "-u", "audit_r5_ppo_finalists.py",
            "--rule-mode", "sports",
            "--candidates", ",".join(new_names),
            "--games", "256",
            "--sparring-games", "256",
            "--workers", "40",
            "--envs-per-worker", "4",
            "--out", str(gate_out),
        ]
        for n in new_names:
            gcmd += ["--extra-ckpt", f"{n}={ckpts[n]}"]
        run(gcmd, "gate_256g.log")

    # Compact summary
    gt = json.loads(gate_out.read_text(encoding="utf-8"))
    print("\n=== SUMMARY VS u0800 ===", flush=True)
    for n in new_names:
        h2h = rr["matrix"][n]["u0800"]["score"]
        t4_vals = []
        for b in ("core_bots", "sparring"):
            e = gt.get(b, {}).get(n, {})
            for bot in ("teacher", "teacher_d1"):
                if bot in e:
                    t4_vals.append(float(e[bot]["score"]))
        t4 = sum(t4_vals) / len(t4_vals)
        print(f"  {n:14s} | H2H_vs_u0800={h2h*100:.2f}% | Teacher4={t4*100:.2f}%", flush=True)
    print("RESCUE_ALL_DONE", flush=True)


if __name__ == "__main__":
    main()
