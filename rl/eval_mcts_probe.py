"""L0 Fast Offline MCTS-Readiness Probe (`rl/eval_mcts_probe.py`).

Evaluates one or more checkpoints in ~5-15 seconds (zero live games) on a fixed
high-quality MCTS flywheel `.npz` dataset to detect whether a model is well-calibrated
for MCTS (or has been "ruined" by low-entropy PPO annealing / continuous-BC over-smoothing).

Metrics reported per checkpoint:
  Value Head (strictly on symmetric self-play samples `value_weight > 0`):
    - r_mcts  : Pearson r(V_net, v_mcts)
    - r_z     : Pearson r(V_net, outcome z)
    - brier_z : Brier score MSE(p_net, (z+1)/2)  [lower is better]
    - ece_z   : 10-bin Expected Calibration Error vs real outcome z  [lower is better]
    - p95_err : 95th percentile of |p_net - p_mcts| (tail hallucination detector)
    - ext90_e : Error rate on extreme confidence states (p_net >= 0.90 or <= 0.10)
    - bias_z  : mean(p_net - y_z)

  Policy Prior Head (on multi-action legal states):
    - H       : Mean policy entropy (nats)
    - N_eff   : Mean effective branching factor exp(H)
    - maxP    : Mean max action probability
    - top1    : Top-1 agreement with MCTS best move
    - rec@6   : Recall@6 on clear MCTS moves (gap >= 0.02) -> root pruning safety
    - ndcg@6  : NDCG@6 vs MCTS root_q (top-6 ranking fidelity)
    - surp_p  : Median NN prior on MCTS best move when NN top-1 was wrong (gap >= 0.05)

Example:
  python eval_mcts_probe.py \
    --data checkpoints_v7_flywheel/wild_r7_king/flywheel_r7_king_wild_mcts.npz \
    --ckpt r7_king=checkpoints_v7_flywheel/wild_r7_king/flywheel_r7_king_wild_bc_6v6.pt \
    --ckpt r6_bc=checkpoints_v7_flywheel/wild_r6/flywheel_r6_wild_bc_6v6.pt \
    --ckpt annealed=checkpoints_v7_flywheel/r6_bc_halving_wild/champion_annealed_6v6.pt
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from env import ObsBatch
from model import load_checkpoint
from search_engine import adapt_obs_batch


def _parse_ckpts(specs: list[str]) -> list[tuple[str, Path]]:
    out: list[tuple[str, Path]] = []
    for raw in specs:
        if "=" in raw:
            name, path_s = raw.split("=", 1)
            name = name.strip()
            p = Path(path_s.strip())
        else:
            p = Path(raw.strip())
            name = p.stem
        if not p.exists():
            raise FileNotFoundError(f"Missing checkpoint for {name}: {p}")
        out.append((name, p))
    return out


def _build_vocab_lut(src_vocab: dict | None, dst_vocab: dict | None) -> np.ndarray | None:
    if not src_vocab or not dst_vocab or src_vocab == dst_vocab:
        return None
    max_id = max((int(v) for v in src_vocab.values()), default=0)
    lut = np.zeros(max_id + 1, dtype=np.int64)
    for k, sv in src_vocab.items():
        if k in dst_vocab:
            lut[int(sv)] = int(dst_vocab[k])
    return lut


def _apply_lut(arr: np.ndarray, lut: np.ndarray | None) -> np.ndarray:
    if lut is None:
        return arr
    clipped = np.clip(arr, 0, len(lut) - 1)
    return lut[clipped]


def _pearson(a: np.ndarray, b: np.ndarray) -> float:
    if len(a) < 3:
        return 0.0
    sa = float(np.std(a))
    sb = float(np.std(b))
    if sa < 1e-12 or sb < 1e-12:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])


def _ece_10bin(p_pred: np.ndarray, y_true: np.ndarray) -> float:
    edges = np.linspace(0.0, 1.0, 11)
    n = len(p_pred)
    if n == 0:
        return 0.0
    ece = 0.0
    for i in range(10):
        lo, hi = edges[i], edges[i + 1]
        if i == 9:
            m = (p_pred >= lo) & (p_pred <= hi)
        else:
            m = (p_pred >= lo) & (p_pred < hi)
        cnt = int(m.sum())
        if cnt > 0:
            ece += (cnt / n) * abs(float(p_pred[m].mean()) - float(y_true[m].mean()))
    return float(ece)


def _compute_ndcg_at_k(probs: np.ndarray, root_q: np.ndarray, mask: np.ndarray, k: int = 6) -> float:
    """Compute mean NDCG@k comparing NN probability ordering against MCTS root_q ordering."""
    n = probs.shape[0]
    discounts = 1.0 / np.log2(np.arange(2, k + 2, dtype=np.float64))
    scores: list[float] = []
    for i in range(n):
        valid = np.isfinite(root_q[i]) & mask[i]
        idx = np.flatnonzero(valid)
        if len(idx) < 2:
            continue
        q = root_q[i, idx].astype(np.float64)
        q_min = float(q.min())
        q_max = float(q.max())
        if q_max - q_min < 1e-4:
            continue
        # Relevance in [0, 1] emphasizing Q superiority above worst evaluated candidate
        rel = (q - q_min) / (q_max - q_min)
        p = probs[i, idx].astype(np.float64)
        kk = min(k, len(idx))
        pred_ord = np.argsort(-p)[:kk]
        ideal_ord = np.argsort(-rel)[:kk]
        dcg = float(np.sum(rel[pred_ord] * discounts[:kk]))
        idcg = float(np.sum(rel[ideal_ord] * discounts[:kk]))
        if idcg > 1e-12:
            scores.append(dcg / idcg)
    return float(np.mean(scores)) if scores else 0.0


@torch.no_grad()
def evaluate_checkpoint(
    name: str,
    ckpt_path: Path,
    dataset: dict[str, np.ndarray],
    data_meta: dict[str, Any],
    device: torch.device,
    batch_size: int = 1024,
    use_bf16: bool = True,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    model, ck_meta = load_checkpoint(ckpt_path, device)
    model.eval()

    # Vocab alignment (if dataset and checkpoint come from slightly different roster snapshots)
    m_lut = _build_vocab_lut(data_meta.get("monster_vocab"), ck_meta.get("monster_vocab"))
    mv_lut = _build_vocab_lut(data_meta.get("move_vocab"), ck_meta.get("move_vocab"))

    fids = _apply_lut(dataset["fighter_ids"], m_lut)
    mids = _apply_lut(dataset["move_ids"], mv_lut)
    hids = dataset.get("history_ids")
    if hids is not None and (m_lut is not None or mv_lut is not None):
        hids = hids.copy()
        hids[..., 0:2] = _apply_lut(hids[..., 0:2], m_lut)
        hids[..., 2:4] = _apply_lut(hids[..., 2:4], mv_lut)

    N = dataset["global_feat"].shape[0]
    A = dataset["mask"].shape[1]
    batch_all = ObsBatch(
        global_feat=dataset["global_feat"],
        fighters=dataset["fighters"],
        fighter_ids=fids,
        actions=dataset["actions"],
        move_ids=mids,
        mask=dataset["mask"],
        need_action=np.ones((N,), dtype=np.bool_),
        history=dataset.get("history"),
        history_ids=hids,
    )
    adapted = adapt_obs_batch(batch_all, model.config)

    probs_out = np.zeros((N, A), dtype=np.float32)
    vals_out = np.zeros((N,), dtype=np.float32)

    for st in range(0, N, batch_size):
        en = min(N, st + batch_size)
        sub = adapted.slice(st, en)
        tensors = model.obs_to_tensors(sub, device)
        with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(use_bf16 and device.type == "cuda")):
            logits, vals = model(*tensors)
        probs = torch.softmax(logits.float(), dim=-1).cpu().numpy()
        probs_out[st:en, : probs.shape[1]] = probs
        vals_out[st:en] = vals.float().cpu().numpy()

    # ----- Value Head Metrics (strictly on symmetric self-play samples vw > 0) -----
    vw = dataset["value_weight"]
    sym = vw > 0.0
    v_net = np.clip(vals_out[sym], -1.0, 1.0)
    p_net = 0.5 * (v_net + 1.0)
    v_mcts = np.clip(dataset["teacher_value"][sym], -1.0, 1.0)
    p_mcts = 0.5 * (v_mcts + 1.0)
    z_out = np.clip(dataset["outcome_value"][sym], -1.0, 1.0)
    y_z = 0.5 * (z_out + 1.0)

    r_mcts = _pearson(v_net, v_mcts)
    r_z = _pearson(v_net, z_out)
    brier_z = float(np.mean((p_net - y_z) ** 2)) if len(p_net) else 0.0
    brier_mcts = float(np.mean((p_net - p_mcts) ** 2)) if len(p_net) else 0.0
    ece_z = _ece_10bin(p_net, y_z)
    abs_err_mcts = np.abs(p_net - p_mcts)
    p95_err = float(np.percentile(abs_err_mcts, 95)) if len(abs_err_mcts) else 0.0
    bias_z = float(np.mean(p_net - y_z)) if len(p_net) else 0.0

    # Extreme confidence blunder rate: when p_net >= 0.90 or <= 0.10, how often is |p_net - y_z| >= 0.5 (actual loss/draw)?
    ext_mask = (p_net >= 0.90) | (p_net <= 0.10)
    ext_frac = float(ext_mask.mean()) if len(p_net) else 0.0
    if int(ext_mask.sum()) >= 10:
        ext_err = float(np.mean(np.abs(p_net[ext_mask] - y_z[ext_mask])))
    else:
        ext_err = float("nan")

    # ----- Policy Prior Metrics (multi-action legal states) -----
    mask = dataset["mask"]
    n_legal = mask.sum(axis=-1)
    multi = n_legal >= 2
    P = probs_out[multi]
    M = mask[multi]
    P_clean = np.where(M, np.maximum(P, 0.0), 0.0)
    P_clean = P_clean / np.maximum(P_clean.sum(axis=-1, keepdims=True), 1e-12)

    ent_arr = -np.sum(np.where(P_clean > 1e-12, P_clean * np.log(np.maximum(P_clean, 1e-12)), 0.0), axis=-1)
    mean_ent = float(np.mean(ent_arr))
    mean_neff = float(np.mean(np.exp(ent_arr)))
    mean_maxp = float(np.mean(P_clean.max(axis=-1)))

    # Post-prior_temp=2.0 effective branching factor (what online_mcts actually uses)
    P_t2 = np.where(P_clean > 0, np.power(np.maximum(P_clean, 1e-12), 0.5), 0.0)
    P_t2 = P_t2 / np.maximum(P_t2.sum(axis=-1, keepdims=True), 1e-12)
    ent_t2 = -np.sum(np.where(P_t2 > 1e-12, P_t2 * np.log(np.maximum(P_t2, 1e-12)), 0.0), axis=-1)
    neff_t2 = float(np.mean(np.exp(ent_t2)))

    # Reference MCTS best move & Q-gaps
    has_rq = "root_q" in dataset
    if has_rq:
        RQ = dataset["root_q"][multi]
        valid_q = np.isfinite(RQ) & M
        has_2q = valid_q.sum(axis=-1) >= 2
        rq_fill = np.where(valid_q, RQ, -1e9)
        best_a = np.argmax(rq_fill, axis=-1)
        part = np.partition(rq_fill, -2, axis=-1)
        q_gap = np.where(has_2q, part[:, -1] - part[:, -2], 0.0)
    else:
        best_a = dataset["target_action"][multi]
        has_2q = np.ones(len(best_a), dtype=np.bool_)
        q_gap = np.full(len(best_a), 0.05, dtype=np.float32)

    pred_top1 = np.argmax(P_clean, axis=-1)
    top1_acc = float(np.mean(pred_top1[has_2q] == best_a[has_2q])) if has_2q.any() else 0.0

    # Recall@6 on clear MCTS moves (q_gap >= 0.02)
    clear_m = has_2q & (q_gap >= 0.02)
    if clear_m.any():
        order = np.argsort(-P_clean[clear_m], axis=-1)[:, : min(6, A)]
        ba_c = best_a[clear_m][:, None]
        rec_at_6 = float(np.mean(np.any(order == ba_c, axis=-1)))
    else:
        rec_at_6 = 0.0

    ndcg_6 = _compute_ndcg_at_k(P_clean, RQ, M, k=6) if has_rq else 0.0

    # Surprise turns: NN top-1 disagreed with MCTS best move & q_gap >= 0.05
    surp_m = has_2q & (q_gap >= 0.05) & (pred_top1 != best_a)
    if surp_m.any():
        surp_priors = P_clean[surp_m, best_a[surp_m]]
        surp_p_med = float(np.median(surp_priors))
        surp_p_p10 = float(np.percentile(surp_priors, 10))
    else:
        surp_p_med = 0.0
        surp_p_p10 = 0.0

    # KL(target_probs || P_clean)
    TP = dataset["target_probs"][multi]
    TP_c = np.where(M, np.maximum(TP, 0.0), 0.0)
    TP_c = TP_c / np.maximum(TP_c.sum(axis=-1, keepdims=True), 1e-12)
    ce_search = float(-np.mean(np.sum(TP_c * np.log(np.maximum(P_clean, 1e-7)), axis=-1)))

    dt = time.perf_counter() - t0
    return {
        "name": name,
        "ckpt": str(ckpt_path),
        "n_total": int(N),
        "n_sym_val": int(sym.sum()),
        "val_r_mcts": round(r_mcts, 4),
        "val_r_z": round(r_z, 4),
        "val_brier_z": round(brier_z, 4),
        "val_brier_mcts": round(brier_mcts, 4),
        "val_ece_z": round(ece_z, 4),
        "val_p95_err": round(p95_err, 4),
        "val_ext90_frac": round(ext_frac, 4),
        "val_ext90_mae": round(ext_err, 4) if np.isfinite(ext_err) else None,
        "val_bias_z": round(bias_z, 4),
        "pol_ent": round(mean_ent, 4),
        "pol_neff": round(mean_neff, 3),
        "pol_neff_pt2": round(neff_t2, 3),
        "pol_maxp": round(mean_maxp, 4),
        "pol_top1": round(top1_acc, 4),
        "pol_rec6_clear": round(rec_at_6, 4),
        "pol_ndcg6": round(ndcg_6, 4),
        "pol_surp_med": round(surp_p_med, 4),
        "pol_surp_p10": round(surp_p_p10, 4),
        "pol_ce": round(ce_search, 4),
        "elapsed_s": round(dt, 2),
    }


def main() -> None:
    p = argparse.ArgumentParser(description="L0 Fast Offline MCTS-Readiness Probe")
    p.add_argument("--data", type=str, required=True, help="Flywheel .npz dataset containing root_q/teacher_value/outcome_value")
    p.add_argument("--ckpt", action="append", required=True, help="Checkpoint spec `name=path` (repeatable)")
    p.add_argument("--max-samples", type=int, default=20000, help="Max samples to evaluate (evenly strided across dataset)")
    p.add_argument("--batch-size", type=int, default=1024)
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    ckpts = _parse_ckpts(args.ckpt)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_bf16 = device.type == "cuda" and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())

    t_load = time.perf_counter()
    with np.load(args.data, allow_pickle=False) as raw:
        meta = json.loads(str(raw["meta_json"])) if "meta_json" in raw.files else {}
        n_full = int(raw["global_feat"].shape[0])
        if args.max_samples > 0 and n_full > args.max_samples:
            idx = np.linspace(0, n_full - 1, args.max_samples, dtype=np.int64)
        else:
            idx = None
        keys = [
            "global_feat", "fighters", "fighter_ids", "actions", "move_ids", "mask",
            "target_probs", "target_action", "teacher_value", "outcome_value", "value_weight",
            "history", "history_ids", "root_q",
        ]
        float_keys = {"global_feat", "fighters", "actions", "history", "target_probs", "teacher_value", "outcome_value", "value_weight", "root_q"}
        int_keys = {"fighter_ids", "move_ids", "history_ids", "target_action"}
        dataset: dict[str, np.ndarray] = {}
        for k in keys:
            if k in raw.files:
                arr = raw[k]
                sub = arr[idx] if idx is not None else np.array(arr)
                if k in float_keys:
                    sub = sub.astype(np.float32, copy=False)
                elif k in int_keys:
                    sub = sub.astype(np.int64, copy=False)
                dataset[k] = sub
    print(
        f"[L0-probe] Loaded {Path(args.data).name}: {dataset['global_feat'].shape[0]:,}/{n_full:,} samples "
        f"(sym_val={(dataset['value_weight'] > 0).sum():,}, root_q={'root_q' in dataset}) in {time.perf_counter()-t_load:.2f}s | device={device}",
        flush=True,
    )

    rows = []
    for name, path in ckpts:
        rows.append(evaluate_checkpoint(name, path, dataset, meta, device, batch_size=args.batch_size, use_bf16=use_bf16))

    print("\n=== VALUE HEAD (Off-Policy MCTS Calibration) ===")
    print(f"{'Model':14s} | {'r_mcts':>6s} {'r_z':>6s} | {'Brier_z':>7s} {'ECE_z':>6s} {'P95_err':>7s} | {'Ext90%':>6s} {'ExtMAE':>6s} {'Bias':>7s}")
    print("-" * 88)
    for r in rows:
        em = f"{r['val_ext90_mae']:.4f}" if r["val_ext90_mae"] is not None else "   n/a"
        print(
            f"{r['name']:14s} | {r['val_r_mcts']:6.4f} {r['val_r_z']:6.4f} | "
            f"{r['val_brier_z']:7.4f} {r['val_ece_z']:6.4f} {r['val_p95_err']:7.4f} | "
            f"{r['val_ext90_frac']*100:5.1f}% {em} {r['val_bias_z']:+7.4f}"
        )

    print("\n=== POLICY PRIOR HEAD (Pruning Safety & Tail Ranking) ===")
    print(f"{'Model':14s} | {'H':>5s} {'N_eff':>5s} {'Neff2':>5s} {'maxP':>5s} | {'Top1':>6s} {'Rec@6':>6s} {'NDCG6':>6s} | {'SurpP':>6s} {'CE':>5s}")
    print("-" * 88)
    for r in rows:
        print(
            f"{r['name']:14s} | {r['pol_ent']:5.3f} {r['pol_neff']:5.2f} {r['pol_neff_pt2']:5.2f} {r['pol_maxp']:5.3f} | "
            f"{r['pol_top1']*100:5.1f}% {r['pol_rec6_clear']*100:5.1f}% {r['pol_ndcg6']:6.4f} | "
            f"{r['pol_surp_med']:6.4f} {r['pol_ce']:5.3f}"
        )

    if args.out:
        out_p = Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nSaved probe JSON -> {out_p}")


if __name__ == "__main__":
    main()
