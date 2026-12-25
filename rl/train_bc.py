"""Regularized Supervised Policy-Value Distillation & DAgger Trainer for SeerEntityTransformer.

Supports:
  - Merging multiple offline `.npz` datasets (initial teacher set + DAgger rounds R1, R2, ...)
    with automatic episode-ID offsetting so train/val splitting has zero battle leakage.
  - Strong anti-overfitting regularization tailored for offline BC:
      * Transformer + token/head dropout (`--dropout`, default 0.15; exported config defaults to 0.0 for PPO)
      * Decoupled AdamW weight decay (`--weight-decay`, default 1e-2)
      * Masked legal-action label smoothing (`--label-smoothing`, default 0.03)
      * Continuous observation Gaussian jitter (`--obs-noise`, default 0.02)
      * Linear warmup + CosineAnnealingLR + early stopping on validation loss.
  - Outputs a standard checkpoint (`bc_6v6.pt`) 100% compatible with `train.py --resume`,
    `eval.py`, `advise.py`, `collect_dagger_data.py`, and `benchmark_4way.py`.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import time
from pathlib import Path

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from model import (
    SeerEntityTransformer,
    can_torch_compile,
    load_checkpoint,
    load_state_dict_compat,
    save_checkpoint,
)


def _parse_data_spec(spec: str) -> tuple[Path, int | None]:
    """Parse `<path>` or `<path>@<max_samples>` (Windows drive-letter safe)."""
    if "@" in spec:
        head, tail = spec.rsplit("@", 1)
        if tail.isdigit() and int(tail) > 0:
            return Path(head), int(tail)
    return Path(spec), None


def _build_vocab_lut(src_vocab: dict | None, dst_vocab: dict | None, src_size: int) -> np.ndarray | None:
    if not src_vocab or not dst_vocab:
        return None
    src_norm = {str(k): int(v) for k, v in src_vocab.items()}
    dst_norm = {str(k): int(v) for k, v in dst_vocab.items()}
    if src_norm == dst_norm:
        return None
    lut_len = max(int(src_size), max(src_norm.values(), default=0) + 1)
    lut = np.zeros(lut_len, dtype=np.int64)
    for raw_id, old_idx in src_norm.items():
        if 0 < old_idx < lut_len:
            lut[old_idx] = dst_norm.get(raw_id, 0)
    return lut


def _apply_lut(arr: np.ndarray, lut: np.ndarray | None) -> np.ndarray:
    if lut is None:
        return arr
    safe = np.where((arr >= 0) & (arr < len(lut)), arr, 0)
    return lut[safe]


def _select_episode_subset(ep_arr: np.ndarray, max_samples: int, seed: int) -> np.ndarray:
    """Select up to `max_samples` rows by whole episode_id so train/val split never leaks battles."""
    n = len(ep_arr)
    if max_samples <= 0 or max_samples >= n:
        return np.arange(n, dtype=np.intp)
    rng = np.random.default_rng(seed)
    uniq_eps = np.unique(ep_arr)
    rng.shuffle(uniq_eps)
    # Build episode -> row indices once in O(N)
    order = np.argsort(ep_arr, kind="mergesort")
    sorted_eps = ep_arr[order]
    boundaries = np.flatnonzero(np.diff(sorted_eps)) + 1
    starts = np.concatenate(([0], boundaries))
    ends = np.concatenate((boundaries, [n]))
    ep_to_slice = {int(sorted_eps[s]): order[s:e] for s, e in zip(starts, ends)}
    picked: list[np.ndarray] = []
    total = 0
    for ep in uniq_eps:
        rows = ep_to_slice[int(ep)]
        picked.append(rows)
        total += len(rows)
        if total >= max_samples:
            break
    sel = np.concatenate(picked, axis=0)
    if len(sel) > max_samples:
        sel = sel[:max_samples]
    return np.sort(sel)


def _prepare_symmetric_value_targets(
    ep_arr: np.ndarray,
    rnd_arr: np.ndarray,
    tv_arr: np.ndarray,
    ov_arr: np.ndarray,
    vw_in: np.ndarray | None,
    mode: str,
) -> tuple[np.ndarray, np.ndarray]:
    """Build strictly zero-sum antisymmetric value targets and per-sample value weights.

    - Blunder replay datasets (win-filtered) -> `vw = 0.0` (policy-only, zero value inflation).
    - Flywheel datasets: for each `(episode_id, round)` pair where BOTH sides of a symmetric
      self-play game are present (`ov > 0.5` and `ov < -0.5`, or paired draws `ov == 0`),
      compute exact antisymmetric target `tv_anti = 0.5 * (tv_sideA - tv_sideB)` and balance
      side weights (`1 / n_pos`, `1 / n_neg`) so EVERY round bucket (from Turn 1 to endgame)
      has exact zero-sum mean `0.000` with low variance and zero inherited optimism drift!
    """
    n = len(ep_arr)
    if n == 0:
        return tv_arr.copy(), np.zeros((0,), dtype=np.float32)
    if mode == "blunder_replay_flywheel":
        return tv_arr.copy(), np.zeros((n,), dtype=np.float32)
    if mode != "alpha_flywheel":
        vw = vw_in.copy() if vw_in is not None else np.ones((n,), dtype=np.float32)
        return tv_arr.copy(), vw

    tv_out = tv_arr.copy()
    vw_out = np.zeros((n,), dtype=np.float32)

    # Group by (episode_id, round) in O(N log N)
    keys = ep_arr.astype(np.int64) * 256 + np.clip(rnd_arr.astype(np.int64), 0, 255)
    order = np.argsort(keys, kind="mergesort")
    sorted_keys = keys[order]
    boundaries = np.flatnonzero(np.diff(sorted_keys)) + 1
    starts = np.concatenate(([0], boundaries))
    ends = np.concatenate((boundaries, [n]))

    for s, e in zip(starts, ends):
        rows = order[s:e]
        if vw_in is not None and float(vw_in[rows].max()) <= 0.0:
            continue
        ovs = ov_arr[rows]
        pos = rows[ovs > 0.5]
        neg = rows[ovs < -0.5]
        if len(pos) > 0 and len(neg) > 0:
            v_pos = float(tv_arr[pos].mean())
            v_neg = float(tv_arr[neg].mean())
            anti = float(np.clip(0.5 * (v_pos - v_neg), -1.0, 1.0))
            tv_out[pos] = anti
            tv_out[neg] = -anti
            # Equalize side weight when one side had an extra forced-switch step in the same round
            vw_out[pos] = 1.0 / float(len(pos))
            vw_out[neg] = 1.0 / float(len(neg))
        elif len(rows) >= 2 and bool((np.abs(ovs) < 1e-3).all()):
            # Symmetric draw turn with both sides recorded: center around 0.0
            mean_tv = float(tv_arr[rows].mean())
            tv_out[rows] = np.clip(tv_arr[rows] - mean_tv, -1.0, 1.0)
            vw_out[rows] = 2.0 / float(len(rows))

    return tv_out, vw_out


def _infer_symmetric_value_weight(ep_arr: np.ndarray, ov_arr: np.ndarray, mode: str) -> np.ndarray:
    """Backward-compatible wrapper returning binary symmetric value weights."""
    n = len(ep_arr)
    if n == 0 or mode == "blunder_replay_flywheel":
        return np.zeros((n,), dtype=np.float32)
    if mode != "alpha_flywheel":
        return np.ones((n,), dtype=np.float32)
    vw = np.zeros((n,), dtype=np.float32)
    order = np.argsort(ep_arr, kind="mergesort")
    sorted_eps = ep_arr[order]
    boundaries = np.flatnonzero(np.diff(sorted_eps)) + 1
    starts = np.concatenate(([0], boundaries))
    ends = np.concatenate((boundaries, [n]))
    for s, e in zip(starts, ends):
        rows = order[s:e]
        ovs = ov_arr[rows]
        if (bool((ovs > 0.5).any()) and bool((ovs < -0.5).any())) or bool((np.abs(ovs) < 1e-3).all()):
            vw[rows] = 1.0
    return vw


def _infer_v8_aux_targets(
    ep_arr: np.ndarray,
    g_arr: np.ndarray,
    ov_arr: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Derive exact per-episode `moves_left` and antisymmetric `alive_margin` from legacy `.npz` arrays.

    Uses `global_feat[:, 0]` (round/50) and `global_feat[:, 7:11]` (selfAlive/K, foeAlive/K, selfHp/K, foeHp/K)
    so legacy V7 datasets can immediately supervise V8 Margin & MLH heads alongside WDL/Uncertainty/AuxQ.
    """
    n = len(ep_arr)
    ml = np.zeros((n,), dtype=np.float32)
    margin = np.zeros((n,), dtype=np.float32)
    if n == 0 or g_arr.shape[1] < 11:
        return ml, margin

    order = np.argsort(ep_arr, kind="mergesort")
    sorted_eps = ep_arr[order]
    boundaries = np.flatnonzero(np.diff(sorted_eps)) + 1
    starts = np.concatenate(([0], boundaries))
    ends = np.concatenate((boundaries, [n]))

    for s, e in zip(starts, ends):
        rows = order[s:e]
        rounds = g_arr[rows, 0]
        max_r = float(rounds.max())
        ml[rows] = np.clip(max_r - rounds + 0.02, 0.0, 1.0)

        ovs = ov_arr[rows]
        pos = rows[ovs > 0.5]
        neg = rows[ovs < -0.5]
        if len(pos) > 0:
            last_p = pos[int(np.argmax(g_arr[pos, 0]))]
            m_pos = float(np.clip(0.6 * g_arr[last_p, 7] + 0.4 * g_arr[last_p, 9], 0.05, 1.0))
            margin[pos] = m_pos
            if len(neg) > 0:
                margin[neg] = -m_pos
        elif len(neg) > 0:
            last_n = neg[int(np.argmax(g_arr[neg, 0]))]
            m_neg = float(np.clip(0.6 * g_arr[last_n, 8] + 0.4 * g_arr[last_n, 10], 0.05, 1.0))
            margin[neg] = -m_neg
        else:
            last_d = rows[int(np.argmax(rounds))]
            m_d = float(
                np.clip(
                    0.6 * (g_arr[last_d, 7] - g_arr[last_d, 8]) + 0.4 * (g_arr[last_d, 9] - g_arr[last_d, 10]),
                    -1.0,
                    1.0,
                )
            )
            margin[rows] = 0.0 if len(rows) >= 2 else m_d
    return ml, margin


def _build_wdl_targets(
    tv: np.ndarray,
    ov: np.ndarray,
    *,
    value_blend: float,
    draw_width: float = 0.15,
) -> np.ndarray:
    """Build 3-class [P_loss, P_draw, P_win] targets whose expectation equals `value_blend*tv + (1-value_blend)*ov`."""
    tv_c = np.clip(tv.astype(np.float64), -1.0, 1.0)
    ov_c = np.clip(ov.astype(np.float64), -1.0, 1.0)
    d0 = float(np.clip(draw_width, 0.0, 0.5))

    p_draw_tv = d0 * (1.0 - tv_c * tv_c)
    p_win_tv = np.clip(0.5 * (1.0 - p_draw_tv + tv_c), 0.0, 1.0)
    p_loss_tv = np.clip(0.5 * (1.0 - p_draw_tv - tv_c), 0.0, 1.0)
    tv_wdl = np.stack([p_loss_tv, p_draw_tv, p_win_tv], axis=-1)
    tv_wdl /= np.maximum(tv_wdl.sum(axis=-1, keepdims=True), 1e-12)

    ov_wdl = np.zeros_like(tv_wdl)
    is_win = ov_c > 0.5
    is_loss = ov_c < -0.5
    is_draw = (~is_win) & (~is_loss)
    ov_wdl[is_loss, 0] = 1.0
    ov_wdl[is_draw, 1] = 1.0
    ov_wdl[is_win, 2] = 1.0

    b = float(np.clip(value_blend, 0.0, 1.0))
    wdl = b * tv_wdl + (1.0 - b) * ov_wdl
    wdl /= np.maximum(wdl.sum(axis=-1, keepdims=True), 1e-12)
    return wdl.astype(np.float32)


def _compute_psw_weights(
    target_probs: np.ndarray,
    raw_probs: np.ndarray,
    mask: np.ndarray,
    policy_weight: np.ndarray,
    surprise_weight: float,
) -> tuple[np.ndarray, float]:
    """KataGo Policy Surprise Weighting: emphasize turns where search `target_probs` diverged from `raw_probs`."""
    n = target_probs.shape[0]
    sw = float(np.clip(surprise_weight, 0.0, 1.0))
    if sw <= 0.0 or n == 0:
        return np.ones((n,), dtype=np.float32), 0.0
    tp = np.where(mask, np.maximum(target_probs.astype(np.float64), 0.0), 0.0)
    tp /= np.maximum(tp.sum(axis=-1, keepdims=True), 1e-12)
    rp = np.where(mask, np.maximum(raw_probs.astype(np.float64), 1e-4), 0.0)
    rp /= np.maximum(rp.sum(axis=-1, keepdims=True), 1e-12)
    kl = np.where(tp > 1e-9, tp * (np.log(np.maximum(tp, 1e-12)) - np.log(np.maximum(rp, 1e-12))), 0.0).sum(axis=-1)
    kl = np.maximum(kl, 0.0)
    active = policy_weight > 0.0
    mean_kl = float(kl[active].mean()) if bool(active.any()) else float(kl.mean())
    if mean_kl <= 1e-8:
        return np.ones((n,), dtype=np.float32), 0.0
    kl_norm = np.clip(kl / mean_kl, 0.1, 4.0)
    w = (1.0 - sw) + sw * kl_norm
    if bool(active.any()):
        w /= max(1e-8, float(w[active].mean()))
    return w.astype(np.float32), mean_kl


def _run_val_l0_probe(
    model: SeerEntityTransformer,
    va_idx: np.ndarray,
    data: dict[str, np.ndarray],
    device: torch.device,
    *,
    batch_size: int = 1024,
    use_amp: bool = False,
) -> dict[str, Any]:
    """Run inline L0 MCTS-readiness probe on the held-out validation split (matches `eval_mcts_probe.py`)."""
    model.eval()
    g = data["global_feat"][va_idx]
    f = data["fighters"][va_idx]
    fid = data["fighter_ids"][va_idx]
    a = data["actions"][va_idx]
    mid = data["move_ids"][va_idx]
    mask = data["mask"][va_idx]
    h = data["history"][va_idx] if "history" in data else None
    hid = data["history_ids"][va_idx] if "history_ids" in data else None
    vw = data["value_weight"][va_idx]
    tv = data["teacher_value"][va_idx]
    ov = data["outcome_value"][va_idx]
    tp = data["target_probs"][va_idx]
    pw = data["policy_weight"][va_idx] if "policy_weight" in data else np.ones(len(va_idx), dtype=np.float32)
    rq = data["root_q"][va_idx] if "root_q" in data else None

    N = len(va_idx)
    A = mask.shape[1]
    probs_out = np.zeros((N, A), dtype=np.float32)
    vals_out = np.zeros((N,), dtype=np.float32)
    unc_out = np.zeros((N,), dtype=np.float32) if model.use_v8_heads else None

    with torch.no_grad():
        for st in range(0, N, batch_size):
            en = min(N, st + batch_size)
            bg = torch.from_numpy(g[st:en]).to(device)
            bf = torch.from_numpy(f[st:en]).to(device)
            bfid = torch.from_numpy(fid[st:en]).to(device)
            ba = torch.from_numpy(a[st:en]).to(device)
            bmid = torch.from_numpy(mid[st:en]).to(device)
            bm = torch.from_numpy(mask[st:en]).to(device)
            bh = torch.from_numpy(h[st:en]).to(device) if h is not None else None
            bhid = torch.from_numpy(hid[st:en]).to(device) if hid is not None else None
            if use_amp:
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
            else:
                out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
            probs_out[st:en] = F.softmax(out["logits"].float(), dim=-1).cpu().numpy()
            vals_out[st:en] = out["value"].float().cpu().numpy()
            if unc_out is not None and "uncertainty" in out:
                unc_out[st:en] = out["uncertainty"].float().cpu().numpy()

    def _pearson(x: np.ndarray, y: np.ndarray) -> float:
        if len(x) < 2:
            return 0.0
        sx, sy = float(np.std(x)), float(np.std(y))
        if sx < 1e-12 or sy < 1e-12:
            return 0.0
        return float(np.corrcoef(x, y)[0, 1])

    def _ece10(p_pred: np.ndarray, y_true: np.ndarray) -> float:
        if len(p_pred) == 0:
            return 0.0
        edges = np.linspace(0.0, 1.0, 11)
        ece = 0.0
        nn_tot = float(len(p_pred))
        for bi in range(10):
            lo, hi = edges[bi], edges[bi + 1]
            sel = (p_pred >= lo) & (p_pred <= hi) if bi == 9 else (p_pred >= lo) & (p_pred < hi)
            cnt = int(sel.sum())
            if cnt > 0:
                ece += (cnt / nn_tot) * abs(float(p_pred[sel].mean()) - float(y_true[sel].mean()))
        return float(ece)

    sym = vw > 0.0
    v_net = np.clip(vals_out[sym], -1.0, 1.0)
    p_net = 0.5 * (v_net + 1.0)
    v_mcts = np.clip(tv[sym], -1.0, 1.0)
    z_out = np.clip(ov[sym], -1.0, 1.0)
    y_z = 0.5 * (z_out + 1.0)
    r_z = _pearson(v_net, z_out)
    r_mcts = _pearson(v_net, v_mcts)
    brier_z = float(np.mean((p_net - y_z) ** 2)) if len(p_net) else 0.0
    ece_z = _ece10(p_net, y_z)
    bias_z = float(np.mean(p_net - y_z)) if len(p_net) else 0.0
    ext_m = (p_net >= 0.90) | (p_net <= 0.10)
    ext_mae = float(np.mean(np.abs(p_net[ext_m] - y_z[ext_m]))) if int(ext_m.sum()) >= 10 else float("nan")
    unc_r = (
        _pearson(unc_out[sym], (p_net - y_z) ** 2)
        if (unc_out is not None and len(p_net) >= 2)
        else float("nan")
    )

    # Policy metrics on full-search multi-action states
    pol_sel = (mask.sum(axis=-1) >= 2) & (pw > 0.0)
    if not bool(pol_sel.any()):
        pol_sel = mask.sum(axis=-1) >= 2
    P = probs_out[pol_sel]
    M = mask[pol_sel]
    P = np.where(M, np.maximum(P, 0.0), 0.0)
    P /= np.maximum(P.sum(axis=-1, keepdims=True), 1e-12)
    ent = -np.where(P > 1e-12, P * np.log(np.maximum(P, 1e-12)), 0.0).sum(axis=-1)
    H = float(ent.mean()) if len(ent) else 0.0
    n_eff = float(np.exp(ent).mean()) if len(ent) else 0.0
    max_p = float(P.max(axis=-1).mean()) if len(P) else 0.0

    tp_s = tp[pol_sel]
    best_a = np.argmax(tp_s, axis=-1)
    ord_desc = np.argsort(-P, axis=-1)
    rec6 = float((ord_desc[:, : min(6, A)] == best_a[:, None]).any(axis=-1).mean()) if len(P) else 0.0

    ndcg6 = float("nan")
    surp_p = float("nan")
    if rq is not None and len(P) > 0:
        rq_s = rq[pol_sel]
        discounts = 1.0 / np.log2(np.arange(2, min(6, A) + 2, dtype=np.float64))
        ndcg_vals: list[float] = []
        surp_vals: list[float] = []
        for i in range(len(P)):
            val_q = np.isfinite(rq_s[i]) & M[i]
            idx = np.flatnonzero(val_q)
            if len(idx) < 2:
                continue
            q = rq_s[i, idx].astype(np.float64)
            q_min, q_max = float(q.min()), float(q.max())
            if q_max - q_min < 1e-5:
                continue
            rel = (q - q_min) / (q_max - q_min)
            p_row = P[i, idx].astype(np.float64)
            kk = min(6, len(idx))
            dcg = float(np.sum(rel[np.argsort(-p_row)[:kk]] * discounts[:kk]))
            idcg = float(np.sum(rel[np.argsort(-rel)[:kk]] * discounts[:kk]))
            if idcg > 1e-12:
                ndcg_vals.append(dcg / idcg)
            q_best_idx = idx[int(np.argmax(q))]
            nn_top1 = int(np.argmax(P[i]))
            if q_best_idx != nn_top1 and (q_max - float(rq_s[i, nn_top1] if np.isfinite(rq_s[i, nn_top1]) else q_min)) >= 0.02:
                surp_vals.append(float(P[i, q_best_idx]))
        if ndcg_vals:
            ndcg6 = float(np.mean(ndcg_vals))
        if surp_vals:
            surp_p = float(np.mean(surp_vals))

    # Calibrated L0 sweet-spot status check
    warns: list[str] = []
    if H < 0.90:
        warns.append(f"LOW_H({H:.2f})")
    elif H > 1.70:
        warns.append(f"HIGH_H({H:.2f})")
    if rec6 < 0.980:
        warns.append(f"LOW_REC6({rec6*100:.1f}%)")
    if abs(bias_z) > 0.015:
        warns.append(f"BIAS({bias_z:+.4f})")
    if ece_z > 0.030:
        warns.append(f"HIGH_ECE({ece_z:.4f})")
    status = "GREEN" if not warns else ("YELLOW" if len(warns) == 1 else "RED")

    return {
        "status": status,
        "warnings": warns,
        "n_val": int(N),
        "n_sym": int(sym.sum()),
        "H": round(H, 4),
        "N_eff": round(n_eff, 3),
        "maxP": round(max_p, 4),
        "Rec@6": round(rec6, 4),
        "NDCG@6": round(ndcg6, 4) if math.isfinite(ndcg6) else None,
        "SurpP": round(surp_p, 4) if math.isfinite(surp_p) else None,
        "ECE_z": round(ece_z, 4),
        "Bias_z": round(bias_z, 4),
        "Brier_z": round(brier_z, 4),
        "r_z": round(r_z, 4),
        "r_mcts": round(r_mcts, 4),
        "ExtMAE": round(ext_mae, 4) if math.isfinite(ext_mae) else None,
        "Unc_r": round(unc_r, 4) if math.isfinite(unc_r) else None,
    }


def load_and_merge_datasets(
    paths: list[str],
    seed: int = 42,
    *,
    symmetric_value_only: bool = True,
) -> tuple[dict[str, np.ndarray], dict]:
    """Load one or more `.npz` datasets (supporting `path@N` subsampling and auto vocab remapping)."""
    parsed = [_parse_data_spec(s) for s in paths]
    metas: list[dict] = []
    for p, _ in parsed:
        if not p.exists():
            raise FileNotFoundError(f"Dataset not found: {p}")
        with np.load(p, allow_pickle=False) as raw:
            metas.append(json.loads(str(raw["meta_json"])))

    # Use the LAST dataset's roster & vocab as the canonical target (put old datasets first, new datasets last)
    target_meta = dict(metas[-1])
    dst_m_vocab = target_meta.get("monster_vocab")
    dst_mv_vocab = target_meta.get("move_vocab")

    arrays: dict[str, list[np.ndarray]] = {
        k: []
        for k in [
            "global_feat",
            "fighters",
            "fighter_ids",
            "actions",
            "move_ids",
            "mask",
            "target_probs",
            "target_action",
            "teacher_value",
            "outcome_value",
            "value_weight",
            "policy_weight",
            "moves_left",
            "alive_margin",
            "episode_id",
        ]
    }
    ep_offset = 0
    per_file_counts: list[dict] = []
    hist_list: list[np.ndarray] = []
    hid_list: list[np.ndarray] = []
    all_have_hist = True
    rp_list: list[np.ndarray] = []
    rq_list: list[np.ndarray] = []
    all_have_root_q = True

    for idx_f, ((p, max_n), meta) in enumerate(zip(parsed, metas)):
        if meta["dims"] != target_meta["dims"]:
            raise ValueError(f"Dimension mismatch in {p}: {meta['dims']} vs {target_meta['dims']}")

        m_lut = _build_vocab_lut(meta.get("monster_vocab"), dst_m_vocab, int(meta.get("monster_vocab_size", 0)))
        mv_lut = _build_vocab_lut(meta.get("move_vocab"), dst_mv_vocab, int(meta.get("move_vocab_size", 0)))

        with np.load(p, allow_pickle=False) as raw:
            ep_full = raw["episode_id"].astype(np.int32)
            n_full = int(raw["global_feat"].shape[0])
            sel = (
                _select_episode_subset(ep_full, max_n, seed + idx_f * 997)
                if (max_n is not None and max_n < n_full)
                else None
            )

            def _take(key: str, dtype):
                arr = raw[key]
                if sel is not None:
                    arr = arr[sel]
                return arr.astype(dtype)

            ep_cur = _take("episode_id", np.int32)
            n_cur = len(ep_cur)
            ep_shifted = ep_cur + ep_offset
            ep_offset = int(ep_shifted.max()) + 1 if n_cur > 0 else ep_offset

            fids = _apply_lut(_take("fighter_ids", np.int64), m_lut)
            mids = _apply_lut(_take("move_ids", np.int64), mv_lut)

            g_cur = _take("global_feat", np.float32)
            tv_cur = _take("teacher_value", np.float32)
            ov_cur = _take("outcome_value", np.float32)
            vw_raw = _take("value_weight", np.float32) if "value_weight" in raw.files else None
            if symmetric_value_only:
                rnd_cur = np.round(g_cur[:, 0] * 50.0).astype(np.int32) if g_cur.shape[1] > 0 else np.zeros(n_cur, dtype=np.int32)
                tv_cur, vw_cur = _prepare_symmetric_value_targets(
                    ep_cur, rnd_cur, tv_cur, ov_cur, vw_raw, str(meta.get("mode") or "")
                )
            else:
                vw_cur = vw_raw if vw_raw is not None else np.ones((n_cur,), dtype=np.float32)

            pw_cur = _take("policy_weight", np.float32) if "policy_weight" in raw.files else np.ones((n_cur,), dtype=np.float32)
            if "moves_left" in raw.files and "alive_margin" in raw.files:
                ml_cur = _take("moves_left", np.float32)
                margin_cur = _take("alive_margin", np.float32)
            else:
                ml_cur, margin_cur = _infer_v8_aux_targets(ep_cur, g_cur, ov_cur)

            arrays["global_feat"].append(g_cur)
            arrays["fighters"].append(_take("fighters", np.float32))
            arrays["fighter_ids"].append(fids)
            arrays["actions"].append(_take("actions", np.float32))
            arrays["move_ids"].append(mids)
            arrays["mask"].append(_take("mask", np.bool_))
            arrays["target_probs"].append(_take("target_probs", np.float32))
            arrays["target_action"].append(_take("target_action", np.int64))
            arrays["teacher_value"].append(tv_cur)
            arrays["outcome_value"].append(ov_cur)
            arrays["value_weight"].append(vw_cur)
            arrays["policy_weight"].append(pw_cur)
            arrays["moves_left"].append(ml_cur)
            arrays["alive_margin"].append(margin_cur)
            arrays["episode_id"].append(ep_shifted)

            if "history" in raw.files and "history_ids" in raw.files:
                hist_list.append(_take("history", np.float32))
                hids = _take("history_ids", np.int64)
                if m_lut is not None:
                    hids[..., 0:2] = _apply_lut(hids[..., 0:2], m_lut)
                if mv_lut is not None:
                    hids[..., 2:4] = _apply_lut(hids[..., 2:4], mv_lut)
                hid_list.append(hids)
            else:
                all_have_hist = False

            if "raw_probs" in raw.files and "root_q" in raw.files:
                rp_list.append(_take("raw_probs", np.float32))
                rq_list.append(_take("root_q", np.float32))
            else:
                all_have_root_q = False

        remapped = (m_lut is not None) or (mv_lut is not None)
        per_file_counts.append({
            "path": str(p),
            "samples": n_cur,
            "orig_samples": n_full,
            "remapped": remapped,
            "games": meta.get("finished_games"),
        })
        if sel is not None or remapped:
            print(
                f"[bc] Source {p.name}: {n_cur:,}/{n_full:,} samples"
                + (" (vocab remapped to latest roster)" if remapped else ""),
                flush=True,
            )

    merged = {k: np.concatenate(v, axis=0) for k, v in arrays.items()}
    if all_have_hist and hist_list:
        merged["history"] = np.concatenate(hist_list, axis=0)
        merged["history_ids"] = np.concatenate(hid_list, axis=0)
    if all_have_root_q and rp_list:
        merged["raw_probs"] = np.concatenate(rp_list, axis=0)
        merged["root_q"] = np.concatenate(rq_list, axis=0)
    target_meta["merged_sources"] = per_file_counts
    return merged, target_meta


def _recompute_kl_anchored_labels(
    root_q: np.ndarray,
    raw_probs: np.ndarray,
    mask: np.ndarray,
    *,
    label_temp: float,
    label_prior_weight: float,
    prior_temp: float = 2.0,
    prior_floor: float = 0.02,
) -> tuple[np.ndarray, np.ndarray]:
    """Reconstruct KL-regularized policy improvement labels `softmax(Q/tau + w*log(p_soft))` offline."""
    valid_q = np.isfinite(root_q) & mask
    has_any = valid_q.any(axis=-1)
    eff_t = max(0.005, float(label_temp))
    w = max(0.0, float(label_prior_weight))
    inv_pt = 1.0 / max(0.1, float(prior_temp))

    # Soften raw_probs over legal actions identically to online_mcts.mjs `softenProbs`
    p_clean = np.where(mask, np.maximum(raw_probs, 0.0), 0.0)
    if abs(prior_temp - 1.0) > 1e-6:
        p_soft = np.where(p_clean > 0.0, np.power(np.maximum(p_clean, 1e-12), inv_pt), 0.0)
    else:
        p_soft = p_clean
    p_sum = p_soft.sum(axis=-1, keepdims=True)
    p_soft = np.where(p_sum > 1e-12, p_soft / np.maximum(p_sum, 1e-12), p_clean)
    p_clipped = np.maximum(prior_floor, p_soft)

    scores = np.where(valid_q, root_q / eff_t + (w * np.log(p_clipped) if w > 0.0 else 0.0), -1e9)
    max_s = scores.max(axis=-1, keepdims=True)
    exps = np.where(valid_q, np.exp(np.clip(scores - max_s, -40.0, 0.0)), 0.0)
    denom = exps.sum(axis=-1, keepdims=True)
    probs = np.where(has_any[:, None] & (denom > 1e-12), exps / np.maximum(denom, 1e-12), p_clean).astype(np.float32)
    acts = np.argmax(probs, axis=-1).astype(np.int64)
    return probs, acts


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument(
        "--data",
        type=str,
        nargs="+",
        default=["checkpoints_30p_6v6_sports/teacher_dataset_6v6.npz"],
        help="One or more .npz dataset files to merge and train on",
    )
    p.add_argument("--out", type=str, default="checkpoints_30p_6v6_sports/bc_6v6.pt")
    p.add_argument("--init-ckpt", type=str, default="", help="Optional existing checkpoint for warm-start")
    p.add_argument("--d-model", type=int, default=256)
    p.add_argument("--layers", type=int, default=4)
    p.add_argument("--nhead", type=int, default=8)
    p.add_argument("--ff-mult", type=int, default=4, help="FFN hidden multiplier (4x standard Transformer)")
    p.add_argument("--dropout", type=float, default=0.15, help="Dropout during BC training")
    p.add_argument("--save-dropout", type=float, default=0.0, help="Dropout stored in saved checkpoint config")
    p.add_argument("--epochs", type=int, default=40)
    p.add_argument("--warmup-epochs", type=int, default=2)
    p.add_argument("--early-stop-patience", type=int, default=10)
    p.add_argument("--batch-size", type=int, default=512)
    p.add_argument("--lr", type=float, default=5e-4)
    p.add_argument("--weight-decay", type=float, default=1e-2)
    p.add_argument("--label-smoothing", type=float, default=0.05)
    p.add_argument("--target-temp", type=float, default=1.15, help="Temperature (>1 softens teacher probs to preserve entropy)")
    p.add_argument("--ent-bonus", type=float, default=0.03, help="Policy entropy bonus coefficient to prevent entropy collapse")
    p.add_argument("--obs-noise", type=float, default=0.02, help="Gaussian jitter std on continuous features during train")
    p.add_argument("--vf-coef", type=float, default=0.5)
    p.add_argument("--value-blend", type=float, default=0.5, help="Weight on dense teacher_value vs exact outcome_value")
    p.add_argument("--confidence-weight-alpha", type=float, default=0.0, help="Exponent (>0) to weight clear top1-top2 gap targets higher than near-ties")
    p.add_argument("--anchor-kl", type=float, default=0.0, help="Optional KL(init_pi || pi) anchor penalty toward --init-ckpt")
    # V8 MCTS-First Multi-Head & KataGo Policy Surprise Weighting (PSW) options
    p.add_argument("--v8-heads", action="store_true", help="Enable V8 multi-head outputs (WDL + Margin + Uncertainty + MLH + Aux Q-Head)")
    p.add_argument("--wdl-draw-width", type=float, default=0.15, help="Draw mass scale when converting dense teacher_value into soft 3-class WDL target")
    p.add_argument("--wdl-ce-coef", type=float, default=1.0, help="Weight on 3-class WDL cross-entropy inside V8 value loss")
    p.add_argument("--margin-coef", type=float, default=0.15, help="V8 terminal alive+HP margin head SmoothL1 loss weight")
    p.add_argument("--unc-coef", type=float, default=0.10, help="V8 value uncertainty head MSE loss weight")
    p.add_argument("--mlh-coef", type=float, default=0.10, help="V8 moves-left head (MLH) SmoothL1 loss weight")
    p.add_argument("--q-aux-coef", type=float, default=0.25, help="V8 per-action auxiliary Q-head SmoothL1 loss weight (on valid root_q)")
    p.add_argument("--surprise-weight", type=float, default=0.0, help="KataGo Policy Surprise Weighting mix in [0, 1] (V8 recommended: 0.5)")
    p.add_argument("--recompute-label-temp", type=float, default=0.0, help="If >0 and dataset has root_q+raw_probs, recompute target_probs offline as softmax(Q/T + w*log(p_prior))")
    p.add_argument("--recompute-label-prior-weight", type=float, default=0.40, help="Prior weight w used with --recompute-label-temp")
    p.add_argument("--recompute-prior-temp", type=float, default=2.0, help="Prior softening temperature used with --recompute-label-temp")
    p.add_argument(
        "--symmetric-value-only",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Train value head only on symmetric 2-sided self-play samples (value_weight>0); prevents value optimism drift",
    )
    p.add_argument("--val-frac", type=float, default=0.08)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--no-amp", action="store_true", help="Disable CUDA BF16 mixed-precision autocast")
    p.add_argument("--no-compile", action="store_true", help="Disable CUDA torch.compile (Triton/Inductor) fusion")
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_amp = False
    if device.type == "cuda":
        torch.set_float32_matmul_precision("high")
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        use_amp = (not args.no_amp) and torch.cuda.is_bf16_supported()

    t0 = time.perf_counter()
    data, meta = load_and_merge_datasets(
        args.data, seed=args.seed, symmetric_value_only=bool(args.symmetric_value_only)
    )
    dims = meta["dims"]

    g_all = data["global_feat"]
    f_all = data["fighters"]
    fid_all = data["fighter_ids"]
    a_all = data["actions"]
    mid_all = data["move_ids"]
    m_all = data["mask"]
    tp_all = data["target_probs"]
    ta_all = data["target_action"]
    if args.recompute_label_temp > 0.0:
        if "root_q" not in data or "raw_probs" not in data:
            raise ValueError("--recompute-label-temp requires datasets saved with `root_q` and `raw_probs`")
        tp_all, ta_all = _recompute_kl_anchored_labels(
            data["root_q"],
            data["raw_probs"],
            m_all,
            label_temp=args.recompute_label_temp,
            label_prior_weight=args.recompute_label_prior_weight,
            prior_temp=args.recompute_prior_temp,
        )
        print(
            f"[bc] Recomputed KL-anchored labels offline: temp={args.recompute_label_temp}, "
            f"prior_w={args.recompute_label_prior_weight}, prior_temp={args.recompute_prior_temp}",
            flush=True,
        )
    tv_all = data["teacher_value"]
    ov_all = data["outcome_value"]
    vw_all = data["value_weight"]
    pw_all = data["policy_weight"]
    ml_all = data["moves_left"]
    margin_all = data["alive_margin"]
    ep_all = data["episode_id"]
    h_all = data.get("history")
    hid_all = data.get("history_ids")
    has_hist = (h_all is not None) and (hid_all is not None)
    rq_all = data.get("root_q")
    rp_all = data.get("raw_probs")
    has_rq = rq_all is not None

    N = g_all.shape[0]
    vw_active = vw_all > 0.0
    n_vw_active = int(vw_active.sum())
    pw_active = pw_all > 0.0
    n_pw_active = int(pw_active.sum())
    vw_sum_all = float(vw_all[vw_active].sum()) if n_vw_active > 0 else 1.0
    y_val_all = args.value_blend * tv_all + (1.0 - args.value_blend) * ov_all
    wdl_all = _build_wdl_targets(tv_all, ov_all, value_blend=args.value_blend, draw_width=args.wdl_draw_width)
    if args.surprise_weight > 0.0 and rp_all is not None:
        psw_all, mean_surp_kl = _compute_psw_weights(tp_all, rp_all, m_all, pw_all, args.surprise_weight)
    else:
        psw_all = np.ones((N,), dtype=np.float32)
        mean_surp_kl = 0.0
    mean_tv_act = float((tv_all[vw_active] * vw_all[vw_active]).sum() / vw_sum_all) if n_vw_active > 0 else 0.0
    mean_ov_act = float((ov_all[vw_active] * vw_all[vw_active]).sum() / vw_sum_all) if n_vw_active > 0 else 0.0
    mean_yv_act = float((y_val_all[vw_active] * vw_all[vw_active]).sum() / vw_sum_all) if n_vw_active > 0 else 0.0

    # Split cleanly by episode_id so no battle leaks across train & validation
    unique_eps = np.unique(ep_all)
    rng = np.random.default_rng(args.seed)
    rng.shuffle(unique_eps)
    n_val_eps = max(1, int(len(unique_eps) * args.val_frac))
    val_eps = set(unique_eps[:n_val_eps].tolist())
    is_val = np.asarray([e in val_eps for e in ep_all], dtype=np.bool_)
    tr_idx = np.nonzero(~is_val)[0]
    va_idx = np.nonzero(is_val)[0]

    # Peek at --init-ckpt before constructing model so existing V8 checkpoints stay V8 automatically
    src_model = None
    src_meta = None
    if args.init_ckpt and Path(args.init_ckpt).exists():
        src_model, src_meta = load_checkpoint(Path(args.init_ckpt), device)
    use_v8_heads = bool(args.v8_heads) or bool(src_model is not None and src_model.use_v8_heads)

    print(
        f"[bc] Loaded {N:,} samples from {len(args.data)} file(s) in {time.perf_counter() - t0:.1f}s | "
        f"train={len(tr_idx):,} val={len(va_idx):,} | dims={dims} | v8_heads={use_v8_heads} | "
        f"device={device} (amp_bf16={use_amp}, tf32={device.type == 'cuda'})\n"
        f"[bc] Regularization: dropout={args.dropout}, wd={args.weight_decay}, "
        f"ls={args.label_smoothing}, temp={args.target_temp}, ent_bonus={args.ent_bonus}, "
        f"obs_noise={args.obs_noise}, warmup={args.warmup_epochs}, psw={args.surprise_weight:.2f}(meanKL={mean_surp_kl:.3f}) | "
        f"pol_active={n_pw_active:,}/{N:,} | "
        f"vf_active={n_vw_active:,}/{N:,} (wmean_tv={mean_tv_act:+.4f}, wmean_ov={mean_ov_act:+.4f}, wmean_y={mean_yv_act:+.4f}, blend={args.value_blend}, vf_coef={args.vf_coef})",
        flush=True,
    )

    model = SeerEntityTransformer(
        global_dim=dims["global"],
        fighter_dim=dims["fighter"],
        action_dim=dims["action"],
        monster_vocab_size=int(meta["monster_vocab_size"]),
        move_vocab_size=int(meta["move_vocab_size"]),
        d_model=args.d_model,
        nhead=args.nhead,
        num_layers=args.layers,
        dim_feedforward=args.d_model * args.ff_mult,
        dropout=args.dropout,
        use_history=has_hist,
        history_len=int(h_all.shape[1]) if has_hist else int(dims.get("history_len", 6)),
        history_dim=int(h_all.shape[2]) if has_hist else int(dims.get("history", 20)),
        use_v8_heads=use_v8_heads,
    ).to(device)

    anchor_model = None
    if src_model is not None:
        adapted = load_state_dict_compat(model, src_model.state_dict(), src_meta=src_meta, dst_meta=meta)
        print(f"[bc] Warm-started from {args.init_ckpt} (adapted={adapted})", flush=True)
        if args.anchor_kl > 0.0:
            anchor_cfg = {**model.config, "dropout": 0.0, "use_v8_heads": bool(src_model.use_v8_heads)}
            anchor_model = SeerEntityTransformer(**anchor_cfg).to(device)
            load_state_dict_compat(anchor_model, src_model.state_dict(), src_meta=src_meta, dst_meta=meta)
            anchor_model.eval()
            for _p in anchor_model.parameters():
                _p.requires_grad_(False)
            print(f"[bc] Anchor KL enabled: coef={args.anchor_kl}", flush=True)
        del src_model

    n_params = sum(x.numel() for x in model.parameters())
    print(f"[bc] SeerEntityTransformer params: {n_params:,}", flush=True)
    if (not args.no_compile) and (not use_v8_heads) and can_torch_compile(device):
        bc_bs = {args.batch_size, args.batch_size * 2}
        ok_m = model.enable_compile(mode="default", static_batch_sizes=bc_bs)
        ok_a = anchor_model.enable_compile(mode="default", static_batch_sizes={args.batch_size}) if anchor_model is not None else False
        if ok_m or ok_a:
            print(f"[bc] torch.compile enabled: model={ok_m} anchor={ok_a} (static B={sorted(bc_bs)})", flush=True)

    # Stage datasets directly on GPU when VRAM >= 10GB and N <= 450k (400k takes ~3.5GB); else stream from CPU
    gpu_vram_gb = (
        torch.cuda.get_device_properties(device).total_memory / (1024 ** 3)
        if device.type == "cuda"
        else 0.0
    )
    stage_on_gpu = (device.type == "cuda") and (N <= 450_000) and (gpu_vram_gb >= 10.0)
    store_dev = device if stage_on_gpu else torch.device("cpu")
    print(f"[bc] Dataset staging: {store_dev} (N={N:,}, gpu_vram={gpu_vram_gb:.1f}GB)", flush=True)
    t_g = torch.from_numpy(g_all).to(store_dev)
    t_f = torch.from_numpy(f_all).to(store_dev)
    t_fid = torch.from_numpy(fid_all).to(store_dev)
    t_a = torch.from_numpy(a_all).to(store_dev)
    t_mid = torch.from_numpy(mid_all).to(store_dev)
    t_m = torch.from_numpy(m_all).to(store_dev)
    t_tp = torch.from_numpy(tp_all).to(store_dev)
    t_ta = torch.from_numpy(ta_all).to(store_dev)
    t_yv = torch.from_numpy(y_val_all).to(store_dev)
    t_ov = torch.from_numpy(ov_all).to(store_dev)
    t_vw = torch.from_numpy(vw_all).to(store_dev)
    t_pw = torch.from_numpy(pw_all).to(store_dev)
    t_psw = torch.from_numpy(psw_all).to(store_dev)
    t_wdl = torch.from_numpy(wdl_all).to(store_dev)
    t_ml = torch.from_numpy(ml_all).to(store_dev)
    t_margin = torch.from_numpy(margin_all).to(store_dev)
    t_rq = torch.from_numpy(rq_all).to(store_dev) if has_rq and rq_all is not None else None
    t_h = torch.from_numpy(h_all).to(store_dev) if has_hist else None
    t_hid = torch.from_numpy(hid_all).to(store_dev) if has_hist else None

    tr_idx_t = torch.from_numpy(tr_idx).to(store_dev)
    va_idx_t = torch.from_numpy(va_idx).to(store_dev)

    # Decoupled weight decay: apply weight decay only to >=2D weight matrices (not LayerNorm/bias/embeddings)
    decay_params, no_decay_params = [], []
    for name, param in model.named_parameters():
        if not param.requires_grad:
            continue
        if param.ndim < 2 or "norm" in name.lower() or "bias" in name.lower() or "emb" in name.lower():
            no_decay_params.append(param)
        else:
            decay_params.append(param)

    param_groups = [
        {"params": decay_params, "weight_decay": args.weight_decay},
        {"params": no_decay_params, "weight_decay": 0.0},
    ]
    if device.type == "cuda":
        try:
            optimizer = torch.optim.AdamW(param_groups, lr=args.lr, fused=True)
        except TypeError:
            optimizer = torch.optim.AdamW(param_groups, lr=args.lr)
    else:
        optimizer = torch.optim.AdamW(param_groups, lr=args.lr)

    def lr_lambda(ep_zero: int) -> float:
        ep = ep_zero + 1
        if args.warmup_epochs > 0 and ep <= args.warmup_epochs:
            return ep / float(args.warmup_epochs)
        prog = (ep - args.warmup_epochs) / max(1, args.epochs - args.warmup_epochs)
        return 0.05 + 0.95 * 0.5 * (1.0 + math.cos(math.pi * min(1.0, prog)))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda=lr_lambda)

    def fetch_batch(b: torch.Tensor):
        if stage_on_gpu:
            return (
                t_g[b], t_f[b], t_fid[b], t_a[b], t_mid[b], t_m[b],
                t_h[b] if t_h is not None else None,
                t_hid[b] if t_hid is not None else None,
                t_tp[b], t_ta[b], t_yv[b], t_ov[b], t_vw[b], t_pw[b], t_psw[b],
                t_wdl[b], t_ml[b], t_margin[b],
                t_rq[b] if t_rq is not None else None,
            )
        return (
            t_g[b].to(device, non_blocking=True),
            t_f[b].to(device, non_blocking=True),
            t_fid[b].to(device, non_blocking=True),
            t_a[b].to(device, non_blocking=True),
            t_mid[b].to(device, non_blocking=True),
            t_m[b].to(device, non_blocking=True),
            t_h[b].to(device, non_blocking=True) if t_h is not None else None,
            t_hid[b].to(device, non_blocking=True) if t_hid is not None else None,
            t_tp[b].to(device, non_blocking=True),
            t_ta[b].to(device, non_blocking=True),
            t_yv[b].to(device, non_blocking=True),
            t_ov[b].to(device, non_blocking=True),
            t_vw[b].to(device, non_blocking=True),
            t_pw[b].to(device, non_blocking=True),
            t_psw[b].to(device, non_blocking=True),
            t_wdl[b].to(device, non_blocking=True),
            t_ml[b].to(device, non_blocking=True),
            t_margin[b].to(device, non_blocking=True),
            t_rq[b].to(device, non_blocking=True) if t_rq is not None else None,
        )

    def _scale_target_probs(btp: torch.Tensor, bm: torch.Tensor) -> torch.Tensor:
        if abs(args.target_temp - 1.0) > 1e-6 and args.target_temp > 0.0:
            scaled = torch.where(bm, btp.clamp(min=0.0).pow(1.0 / args.target_temp), torch.zeros_like(btp))
            return scaled / scaled.sum(dim=-1, keepdim=True).clamp(min=1e-8)
        return btp

    def _compute_v8_aux_losses(
        out: dict[str, torch.Tensor],
        byv: torch.Tensor,
        bov: torch.Tensor,
        bvw: torch.Tensor,
        bpw: torch.Tensor,
        bwdl: torch.Tensor,
        bml: torch.Tensor,
        bmargin: torch.Tensor,
        brq: torch.Tensor | None,
        bm: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        val = out["value"]
        vw_sum = bvw.sum()
        zero = torch.zeros((), device=device, dtype=val.dtype)
        mse_raw = ((val - byv).pow(2) * bvw).sum() / vw_sum.clamp(min=1e-12)
        mse_loss = torch.where(vw_sum > 0.0, mse_raw, zero)
        if not use_v8_heads:
            return mse_loss, zero, zero, zero, zero, zero

        wdl_log_p = F.log_softmax(out["wdl_logits"], dim=-1)
        wdl_ce_per = -(bwdl * wdl_log_p.clamp(min=-30.0)).sum(dim=-1)
        wdl_ce_raw = (wdl_ce_per * bvw).sum() / vw_sum.clamp(min=1e-12)
        wdl_ce = torch.where(vw_sum > 0.0, wdl_ce_raw, zero)
        vf_loss = args.wdl_ce_coef * wdl_ce + 0.5 * mse_loss

        margin_per = F.smooth_l1_loss(out["margin"], bmargin, reduction="none", beta=0.2)
        margin_raw = (margin_per * bvw).sum() / vw_sum.clamp(min=1e-12)
        margin_loss = torch.where(vw_sum > 0.0, margin_raw, zero)

        # Uncertainty target: Brier-scale squared error ((v.detach() - outcome)/2)^2 in [0, 1]
        unc_target = ((val.detach() - bov) * 0.5).pow(2).clamp(0.0, 1.0)
        unc_raw = ((out["uncertainty"] - unc_target).pow(2) * bvw).sum() / vw_sum.clamp(min=1e-12)
        unc_loss = torch.where(vw_sum > 0.0, unc_raw, zero)

        mlh_per = F.smooth_l1_loss(out["moves_left"], bml, reduction="none", beta=0.1)
        mlh_raw = (mlh_per * bvw).sum() / vw_sum.clamp(min=1e-12)
        mlh_loss = torch.where(vw_sum > 0.0, mlh_raw, zero)

        if brq is not None and args.q_aux_coef > 0.0:
            q_valid = torch.isfinite(brq) & bm & (bpw.unsqueeze(-1) > 0.0)
            q_cnt = q_valid.float().sum()
            q_target = torch.where(q_valid, (2.0 * brq - 1.0).clamp(-1.0, 1.0), torch.zeros_like(out["q_pred"]))
            q_err = F.smooth_l1_loss(out["q_pred"], q_target, reduction="none", beta=0.2)
            q_raw = (q_err * q_valid.float()).sum() / q_cnt.clamp(min=1e-12)
            q_aux_loss = torch.where(q_cnt > 0.0, q_raw, zero)
        else:
            q_aux_loss = zero

        return vf_loss, wdl_ce, margin_loss, unc_loss, mlh_loss, q_aux_loss

    def eval_split(idx_t: torch.Tensor) -> dict[str, float]:
        model.eval()
        tot_pol = torch.zeros((), dtype=torch.float64, device=device)
        tot_pw = torch.zeros((), dtype=torch.float64, device=device)
        tot_vf = torch.zeros((), dtype=torch.float64, device=device)
        tot_wdl = torch.zeros((), dtype=torch.float64, device=device)
        tot_margin = torch.zeros((), dtype=torch.float64, device=device)
        tot_unc = torch.zeros((), dtype=torch.float64, device=device)
        tot_mlh = torch.zeros((), dtype=torch.float64, device=device)
        tot_qaux = torch.zeros((), dtype=torch.float64, device=device)
        tot_qcnt = torch.zeros((), dtype=torch.float64, device=device)
        tot_vw = torch.zeros((), dtype=torch.float64, device=device)
        tot_acc = torch.zeros((), dtype=torch.float64, device=device)
        tot_top2 = torch.zeros((), dtype=torch.float64, device=device)
        tot_ent = torch.zeros((), dtype=torch.float64, device=device)
        n_tot = idx_t.numel()
        with torch.no_grad():
            for s in range(0, n_tot, args.batch_size * 2):
                b = idx_t[s : s + args.batch_size * 2]
                bg, bf, bfid, ba, bmid, bm, bh, bhid, btp, bta, byv, bov, bvw, bpw, _bpsw, bwdl, bml, bmargin, brq = fetch_batch(b)
                if use_amp:
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
                else:
                    out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
                logits = out["logits"]
                val = out["value"]
                log_p = F.log_softmax(logits, dim=-1)
                probs = log_p.exp()
                target_p = _scale_target_probs(btp, bm)
                pw_f = bpw.double()
                tot_ent += (-(probs * log_p.clamp(min=-30.0)).sum(dim=-1).double() * pw_f).sum()
                tot_pol += (-(target_p * log_p.clamp(min=-30.0)).sum(dim=-1).double() * pw_f).sum()
                tot_pw += pw_f.sum()
                pred1 = logits.argmax(dim=-1)
                tot_acc += ((pred1 == bta).double() * pw_f).sum()
                top2 = logits.topk(min(2, logits.shape[-1]), dim=-1).indices
                tot_top2 += ((top2 == bta.unsqueeze(-1)).any(dim=-1).double() * pw_f).sum()

                vw_f = bvw.double()
                tot_vw += vw_f.sum()
                if use_v8_heads:
                    wdl_log_p = F.log_softmax(out["wdl_logits"], dim=-1)
                    wdl_ce_per = -(bwdl * wdl_log_p.clamp(min=-30.0)).sum(dim=-1).double()
                    mse_per = (val - byv).pow(2).double()
                    tot_wdl += (wdl_ce_per * vw_f).sum()
                    tot_vf += ((args.wdl_ce_coef * wdl_ce_per + 0.5 * mse_per) * vw_f).sum()
                    tot_margin += (F.smooth_l1_loss(out["margin"], bmargin, reduction="none", beta=0.2).double() * vw_f).sum()
                    unc_t = ((val - bov) * 0.5).pow(2).clamp(0.0, 1.0)
                    tot_unc += ((out["uncertainty"] - unc_t).pow(2).double() * vw_f).sum()
                    tot_mlh += (F.smooth_l1_loss(out["moves_left"], bml, reduction="none", beta=0.1).double() * vw_f).sum()
                    if brq is not None:
                        qv = torch.isfinite(brq) & bm & (bpw.unsqueeze(-1) > 0.0)
                        qt = torch.where(qv, (2.0 * brq - 1.0).clamp(-1.0, 1.0), torch.zeros_like(out["q_pred"]))
                        qe = F.smooth_l1_loss(out["q_pred"], qt, reduction="none", beta=0.2).double()
                        tot_qaux += (qe * qv.double()).sum()
                        tot_qcnt += qv.double().sum()
                else:
                    tot_vf += (((val - byv).pow(2) * bvw).double()).sum()
        vals_cpu = torch.stack(
            [
                tot_pol, tot_pw, tot_vf, tot_wdl, tot_margin, tot_unc,
                tot_mlh, tot_qaux, tot_qcnt, tot_vw, tot_acc, tot_top2, tot_ent,
            ]
        ).cpu().tolist()
        pol_v, pw_v, vf_v, wdl_v, margin_v, unc_v, mlh_v, qaux_v, qcnt_v, vw_v, acc_v, acc2_v, ent_v = vals_cpu
        pw_d = max(1e-6, pw_v)
        vw_d = max(1.0, vw_v)
        res = {
            "pol_loss": pol_v / pw_d,
            "vf_loss": vf_v / vw_d,
            "top1_acc": acc_v / pw_d,
            "top2_acc": acc2_v / pw_d,
            "entropy": ent_v / pw_d,
        }
        if use_v8_heads:
            res["wdl_ce"] = wdl_v / vw_d
            res["margin_loss"] = margin_v / vw_d
            res["unc_loss"] = unc_v / vw_d
            res["mlh_loss"] = mlh_v / vw_d
            res["q_aux_loss"] = qaux_v / max(1.0, qcnt_v)
        return res

    best_val_loss = float("inf")
    best_epoch = 0
    best_state = None
    best_metrics: dict[str, float] = {}
    no_improve = 0
    t_train = time.perf_counter()

    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = tr_idx_t[torch.randperm(tr_idx_t.numel(), device=store_dev)]
        tr_pol_t = torch.zeros((), dtype=torch.float64, device=device)
        tr_vf_t = torch.zeros((), dtype=torch.float64, device=device)
        tr_acc_t = torch.zeros((), dtype=torch.float64, device=device)
        tr_pw_t = torch.zeros((), dtype=torch.float64, device=device)
        n_tr = perm.numel()

        for s in range(0, n_tr, args.batch_size):
            b = perm[s : s + args.batch_size]
            bg, bf, bfid, ba, bmid, bm, bh, bhid, btp, bta, byv, bov, bvw, bpw, bpsw, bwdl, bml, bmargin, brq = fetch_batch(b)

            if args.obs_noise > 0.0:
                bg = bg + torch.randn_like(bg) * args.obs_noise
                bf = bf + torch.randn_like(bf) * args.obs_noise
                ba = ba + torch.randn_like(ba) * args.obs_noise

            target_p = _scale_target_probs(btp, bm)

            if args.label_smoothing > 0.0:
                legal_f = bm.float()
                legal_cnt = legal_f.sum(dim=-1, keepdim=True).clamp(min=1.0)
                uniform_legal = legal_f / legal_cnt
                target_p = (1.0 - args.label_smoothing) * target_p + args.label_smoothing * uniform_legal

            if use_amp:
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
            else:
                out = model.forward_v8(bg, bf, bfid, ba, bmid, bm, bh, bhid)
            logits = out["logits"]
            log_p = F.log_softmax(logits, dim=-1)
            probs = log_p.exp()
            pol_per_sample = -(target_p * log_p.clamp(min=-30.0)).sum(dim=-1)
            eff_pw = bpw * bpsw
            if args.confidence_weight_alpha > 0.0:
                tp_top2 = torch.topk(target_p, k=min(2, target_p.shape[-1]), dim=-1).values
                gap = (tp_top2[:, 0] - tp_top2[:, 1]) if tp_top2.shape[-1] >= 2 else tp_top2[:, 0]
                cw = (gap / 0.25).clamp(min=0.25, max=2.0).pow(args.confidence_weight_alpha)
                cw = cw / cw.mean().clamp(min=1e-6)
                eff_pw = eff_pw * cw
            pw_sum = eff_pw.sum()
            pol_raw = (pol_per_sample * eff_pw).sum() / pw_sum.clamp(min=1e-12)
            pol_loss = torch.where(pw_sum > 0.0, pol_raw, torch.zeros((), device=device, dtype=pol_raw.dtype))

            ent_per = -(probs * log_p.clamp(min=-30.0)).sum(dim=-1)
            bpw_sum = bpw.sum()
            ent_raw = (ent_per * bpw).sum() / bpw_sum.clamp(min=1e-12)
            ent = torch.where(bpw_sum > 0.0, ent_raw, ent_per.mean())

            kl_anchor = torch.zeros((), device=device, dtype=pol_loss.dtype)
            if anchor_model is not None and args.anchor_kl > 0.0:
                with torch.no_grad():
                    if use_amp:
                        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                            a_logits, _ = anchor_model(bg, bf, bfid, ba, bmid, bm, bh, bhid)
                    else:
                        a_logits, _ = anchor_model(bg, bf, bfid, ba, bmid, bm, bh, bhid)
                    a_log_p = F.log_softmax(a_logits, dim=-1)
                    a_probs = a_log_p.exp()
                kl_per = (a_probs * (a_log_p.clamp(min=-30.0) - log_p.clamp(min=-30.0))).sum(dim=-1)
                kl_anchor = torch.where(bpw_sum > 0.0, (kl_per * bpw).sum() / bpw_sum.clamp(min=1e-12), kl_per.mean())

            vf_loss, _wdl_ce, margin_loss, unc_loss, mlh_loss, q_aux_loss = _compute_v8_aux_losses(
                out, byv, bov, bvw, bpw, bwdl, bml, bmargin, brq, bm
            )
            loss = (
                pol_loss
                + args.vf_coef * vf_loss
                - args.ent_bonus * ent
                + args.anchor_kl * kl_anchor
            )
            if use_v8_heads:
                loss = (
                    loss
                    + args.margin_coef * margin_loss
                    + args.unc_coef * unc_loss
                    + args.mlh_coef * mlh_loss
                    + args.q_aux_coef * q_aux_loss
                )

            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()

            bs = b.numel()
            tr_pol_t += pol_loss.detach().double() * bpw.double().sum()
            tr_pw_t += bpw.double().sum()
            tr_vf_t += vf_loss.detach().double() * bs
            tr_acc_t += ((logits.detach().argmax(dim=-1) == bta).double() * bpw.double()).sum()

        tr_pol, tr_pw, tr_vf, tr_acc = torch.stack([tr_pol_t, tr_pw_t, tr_vf_t, tr_acc_t]).cpu().tolist()
        tr_pw_d = max(1e-6, tr_pw)

        scheduler.step()
        va = eval_split(va_idx_t)
        va_total = va["pol_loss"] + args.vf_coef * va["vf_loss"]
        if use_v8_heads:
            va_total += (
                args.margin_coef * va["margin_loss"]
                + args.unc_coef * va["unc_loss"]
                + args.mlh_coef * va["mlh_loss"]
                + args.q_aux_coef * va["q_aux_loss"]
            )
        improved = va_total < best_val_loss - 1e-4
        if improved:
            best_val_loss = va_total
            best_epoch = epoch
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            best_metrics = dict(va)
            no_improve = 0
        else:
            no_improve += 1

        if epoch == 1 or epoch % 3 == 0 or improved or epoch == args.epochs:
            v8_str = (
                f" wdl={va['wdl_ce']:.3f} mg={va['margin_loss']:.3f} unc={va['unc_loss']:.4f} "
                f"mlh={va['mlh_loss']:.3f} q={va['q_aux_loss']:.3f}"
                if use_v8_heads
                else ""
            )
            print(
                f"epoch {epoch:2d}/{args.epochs} (lr={optimizer.param_groups[0]['lr']:.1e}) | "
                f"tr_pol={tr_pol/tr_pw_d:.4f} tr_acc={tr_acc/tr_pw_d*100:5.1f}% | "
                f"va_pol={va['pol_loss']:.4f} va_vf={va['vf_loss']:.4f}{v8_str} va_ent={va['entropy']:.2f} "
                f"va_top1={va['top1_acc']*100:5.1f}% va_top2={va['top2_acc']*100:5.1f}%"
                + (" *" if improved else ""),
                flush=True,
            )

        if args.early_stop_patience > 0 and no_improve >= args.early_stop_patience:
            print(f"[bc] Early stopping at epoch {epoch} (best epoch={best_epoch})", flush=True)
            break

    assert best_state is not None
    # Export with clean save_dropout (0.0 by default) so subsequent PPO fine-tuning has deterministic weights
    export_cfg = dict(model.config)
    export_cfg["dropout"] = float(args.save_dropout)
    export_model = SeerEntityTransformer(**export_cfg)
    export_model.load_state_dict(best_state)

    # Automatic L0 MCTS-Readiness Probe on held-out validation split
    export_model_dev = export_model.to(device)
    l0_probe = _run_val_l0_probe(
        export_model_dev, va_idx, data, device, batch_size=args.batch_size * 2, use_amp=use_amp
    )
    export_model = export_model_dev.cpu()
    print(
        f"[bc] L0 MCTS-Readiness [{l0_probe['status']}] (n_val={l0_probe['n_val']}, sym={l0_probe['n_sym']}) | "
        f"H={l0_probe['H']:.3f} N_eff={l0_probe['N_eff']:.2f} maxP={l0_probe['maxP']:.3f} "
        f"Rec@6={l0_probe['Rec@6']*100:.1f}% NDCG@6={l0_probe['NDCG@6']} SurpP={l0_probe['SurpP']} | "
        f"ECE_z={l0_probe['ECE_z']:.4f} Bias={l0_probe['Bias_z']:+.4f} Brier_z={l0_probe['Brier_z']:.4f} "
        f"r_z={l0_probe['r_z']:.3f} ExtMAE={l0_probe['ExtMAE']} Unc_r={l0_probe['Unc_r']}"
        + (f" | warns={l0_probe['warnings']}" if l0_probe["warnings"] else ""),
        flush=True,
    )

    out_path = Path(args.out)
    save_checkpoint(
        out_path,
        export_model,
        meta={
            "update": 0,
            "total_steps": 0,
            "team_size": int(meta["team_size"]),
            "pool_mode": meta.get("pool_mode", "core_vs_sparring"),
            "core_ids": meta.get("core_ids"),
            "sparring_ids": meta.get("sparring_ids"),
            "roster": meta["roster"],
            "monster_vocab": meta["monster_vocab"],
            "move_vocab": meta["move_vocab"],
            "bc_pretrain": {
                "datasets": meta.get("merged_sources", args.data),
                "num_samples": N,
                "best_epoch": best_epoch,
                "v8_heads": use_v8_heads,
                "v8_config": {
                    "wdl_draw_width": args.wdl_draw_width,
                    "wdl_ce_coef": args.wdl_ce_coef,
                    "margin_coef": args.margin_coef,
                    "unc_coef": args.unc_coef,
                    "mlh_coef": args.mlh_coef,
                    "q_aux_coef": args.q_aux_coef,
                    "surprise_weight": args.surprise_weight,
                } if use_v8_heads or args.surprise_weight > 0.0 else None,
                "regularization": {
                    "dropout": args.dropout,
                    "weight_decay": args.weight_decay,
                    "label_smoothing": args.label_smoothing,
                    "target_temp": args.target_temp,
                    "ent_bonus": args.ent_bonus,
                    "obs_noise": args.obs_noise,
                },
                "val_metrics": best_metrics,
                "l0_probe": l0_probe,
                "elapsed_s": round(time.perf_counter() - t_train, 2),
            },
        },
    )
    print(
        f"[bc] Done in {time.perf_counter() - t_train:.1f}s! Best epoch={best_epoch} | "
        f"val top1={best_metrics['top1_acc']*100:.1f}%, top2={best_metrics['top2_acc']*100:.1f}%, "
        f"ent={best_metrics['entropy']:.2f}, pol_loss={best_metrics['pol_loss']:.4f}, "
        f"vf_loss={best_metrics['vf_loss']:.4f} -> {out_path}",
        flush=True,
    )


if __name__ == "__main__":
    main()
