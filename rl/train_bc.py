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
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from model import SeerEntityTransformer, load_checkpoint, load_state_dict_compat, save_checkpoint


def load_and_merge_datasets(paths: list[str]) -> tuple[dict[str, np.ndarray], dict]:
    """Load one or more `.npz` datasets and concatenate with globally unique episode IDs."""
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
            "episode_id",
        ]
    }
    base_meta: dict | None = None
    ep_offset = 0
    per_file_counts: list[dict] = []
    hist_list: list[np.ndarray] = []
    hid_list: list[np.ndarray] = []
    all_have_hist = True

    for p_str in paths:
        p = Path(p_str)
        if not p.exists():
            raise FileNotFoundError(f"Dataset not found: {p}")
        raw = np.load(p, allow_pickle=False)
        meta = json.loads(str(raw["meta_json"]))
        if base_meta is None:
            base_meta = meta
        else:
            if meta["dims"] != base_meta["dims"]:
                raise ValueError(f"Dimension mismatch in {p}: {meta['dims']} vs {base_meta['dims']}")

        n_cur = int(raw["global_feat"].shape[0])
        ep_cur = raw["episode_id"].astype(np.int32)
        ep_shifted = ep_cur + ep_offset
        ep_offset = int(ep_shifted.max()) + 1 if n_cur > 0 else ep_offset

        arrays["global_feat"].append(raw["global_feat"].astype(np.float32))
        arrays["fighters"].append(raw["fighters"].astype(np.float32))
        arrays["fighter_ids"].append(raw["fighter_ids"].astype(np.int64))
        arrays["actions"].append(raw["actions"].astype(np.float32))
        arrays["move_ids"].append(raw["move_ids"].astype(np.int64))
        arrays["mask"].append(raw["mask"].astype(np.bool_))
        arrays["target_probs"].append(raw["target_probs"].astype(np.float32))
        arrays["target_action"].append(raw["target_action"].astype(np.int64))
        arrays["teacher_value"].append(raw["teacher_value"].astype(np.float32))
        arrays["outcome_value"].append(raw["outcome_value"].astype(np.float32))
        arrays["episode_id"].append(ep_shifted)
        if "history" in raw.files and "history_ids" in raw.files:
            hist_list.append(raw["history"].astype(np.float32))
            hid_list.append(raw["history_ids"].astype(np.int64))
        else:
            all_have_hist = False
        per_file_counts.append({"path": str(p), "samples": n_cur, "games": meta.get("finished_games")})

    assert base_meta is not None
    merged = {k: np.concatenate(v, axis=0) for k, v in arrays.items()}
    if all_have_hist and hist_list:
        merged["history"] = np.concatenate(hist_list, axis=0)
        merged["history_ids"] = np.concatenate(hid_list, axis=0)
    base_meta["merged_sources"] = per_file_counts
    return merged, base_meta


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
    p.add_argument("--val-frac", type=float, default=0.08)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")

    t0 = time.perf_counter()
    data, meta = load_and_merge_datasets(args.data)
    dims = meta["dims"]

    g_all = data["global_feat"]
    f_all = data["fighters"]
    fid_all = data["fighter_ids"]
    a_all = data["actions"]
    mid_all = data["move_ids"]
    m_all = data["mask"]
    tp_all = data["target_probs"]
    ta_all = data["target_action"]
    tv_all = data["teacher_value"]
    ov_all = data["outcome_value"]
    ep_all = data["episode_id"]
    h_all = data.get("history")
    hid_all = data.get("history_ids")
    has_hist = (h_all is not None) and (hid_all is not None)

    N = g_all.shape[0]
    y_val_all = args.value_blend * tv_all + (1.0 - args.value_blend) * ov_all

    # Split cleanly by episode_id so no battle leaks across train & validation
    unique_eps = np.unique(ep_all)
    rng = np.random.default_rng(args.seed)
    rng.shuffle(unique_eps)
    n_val_eps = max(1, int(len(unique_eps) * args.val_frac))
    val_eps = set(unique_eps[:n_val_eps].tolist())
    is_val = np.asarray([e in val_eps for e in ep_all], dtype=np.bool_)
    tr_idx = np.nonzero(~is_val)[0]
    va_idx = np.nonzero(is_val)[0]

    print(
        f"[bc] Loaded {N:,} samples from {len(args.data)} file(s) in {time.perf_counter() - t0:.1f}s | "
        f"train={len(tr_idx):,} val={len(va_idx):,} | dims={dims} | device={device}\n"
        f"[bc] Regularization: dropout={args.dropout}, wd={args.weight_decay}, "
        f"ls={args.label_smoothing}, temp={args.target_temp}, ent_bonus={args.ent_bonus}, "
        f"obs_noise={args.obs_noise}, warmup={args.warmup_epochs}",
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
    ).to(device)

    if args.init_ckpt and Path(args.init_ckpt).exists():
        src_model, src_meta = load_checkpoint(Path(args.init_ckpt), device)
        adapted = load_state_dict_compat(model, src_model.state_dict(), src_meta=src_meta, dst_meta=meta)
        print(f"[bc] Warm-started from {args.init_ckpt} (adapted={adapted})", flush=True)

    n_params = sum(x.numel() for x in model.parameters())
    print(f"[bc] SeerEntityTransformer params: {n_params:,}", flush=True)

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

    optimizer = torch.optim.AdamW(
        [
            {"params": decay_params, "weight_decay": args.weight_decay},
            {"params": no_decay_params, "weight_decay": 0.0},
        ],
        lr=args.lr,
    )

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
                t_tp[b], t_ta[b], t_yv[b],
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
        )

    def eval_split(idx_t: torch.Tensor) -> dict[str, float]:
        model.eval()
        tot_pol = tot_vf = tot_acc = tot_top2 = tot_ent = 0.0
        n_tot = idx_t.numel()
        with torch.no_grad():
            for s in range(0, n_tot, args.batch_size * 2):
                b = idx_t[s : s + args.batch_size * 2]
                bg, bf, bfid, ba, bmid, bm, bh, bhid, btp, bta, byv = fetch_batch(b)
                logits, val = model(bg, bf, bfid, ba, bmid, bm, bh, bhid)
                log_p = F.log_softmax(logits, dim=-1)
                probs = log_p.exp()
                ent = -(probs * log_p.clamp(min=-30.0)).sum(dim=-1).sum().item()
                pol_loss = -(btp * log_p.clamp(min=-30.0)).sum(dim=-1).sum().item()
                vf_loss = F.mse_loss(val, byv, reduction="sum").item()
                pred1 = logits.argmax(dim=-1)
                acc = (pred1 == bta).float().sum().item()
                top2 = logits.topk(min(2, logits.shape[-1]), dim=-1).indices
                acc2 = (top2 == bta.unsqueeze(-1)).any(dim=-1).float().sum().item()
                tot_pol += pol_loss
                tot_vf += vf_loss
                tot_acc += acc
                tot_top2 += acc2
                tot_ent += ent
        return {
            "pol_loss": tot_pol / n_tot,
            "vf_loss": tot_vf / n_tot,
            "top1_acc": tot_acc / n_tot,
            "top2_acc": tot_top2 / n_tot,
            "entropy": tot_ent / n_tot,
        }

    best_val_loss = float("inf")
    best_epoch = 0
    best_state = None
    best_metrics: dict[str, float] = {}
    no_improve = 0
    t_train = time.perf_counter()

    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = tr_idx_t[torch.randperm(tr_idx_t.numel(), device=store_dev)]
        tr_pol = tr_vf = tr_acc = 0.0
        n_tr = perm.numel()

        for s in range(0, n_tr, args.batch_size):
            b = perm[s : s + args.batch_size]
            bg, bf, bfid, ba, bmid, bm, bh, bhid, btp, bta, byv = fetch_batch(b)

            if args.obs_noise > 0.0:
                bg = bg + torch.randn_like(bg) * args.obs_noise
                bf = bf + torch.randn_like(bf) * args.obs_noise
                ba = ba + torch.randn_like(ba) * args.obs_noise

            target_p = btp
            if args.target_temp > 1.0 + 1e-6:
                # Temperature-soften positive teacher probs over legal actions to preserve healthy entropy
                soft = torch.where(bm, target_p.clamp(min=0.0).pow(1.0 / args.target_temp), torch.zeros_like(target_p))
                target_p = soft / soft.sum(dim=-1, keepdim=True).clamp(min=1e-8)

            if args.label_smoothing > 0.0:
                legal_f = bm.float()
                legal_cnt = legal_f.sum(dim=-1, keepdim=True).clamp(min=1.0)
                uniform_legal = legal_f / legal_cnt
                target_p = (1.0 - args.label_smoothing) * target_p + args.label_smoothing * uniform_legal

            logits, val = model(bg, bf, bfid, ba, bmid, bm, bh, bhid)
            log_p = F.log_softmax(logits, dim=-1)
            probs = log_p.exp()
            pol_loss = -(target_p * log_p.clamp(min=-30.0)).sum(dim=-1).mean()
            ent = -(probs * log_p.clamp(min=-30.0)).sum(dim=-1).mean()
            vf_loss = F.mse_loss(val, byv)
            loss = pol_loss + args.vf_coef * vf_loss - args.ent_bonus * ent

            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()

            bs = b.numel()
            tr_pol += pol_loss.item() * bs
            tr_vf += vf_loss.item() * bs
            tr_acc += (logits.argmax(dim=-1) == bta).float().sum().item()

        scheduler.step()
        va = eval_split(va_idx_t)
        va_total = va["pol_loss"] + args.vf_coef * va["vf_loss"]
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
            print(
                f"epoch {epoch:2d}/{args.epochs} (lr={optimizer.param_groups[0]['lr']:.1e}) | "
                f"tr_pol={tr_pol/n_tr:.4f} tr_acc={tr_acc/n_tr*100:5.1f}% | "
                f"va_pol={va['pol_loss']:.4f} va_vf={va['vf_loss']:.4f} va_ent={va['entropy']:.2f} "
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
                "regularization": {
                    "dropout": args.dropout,
                    "weight_decay": args.weight_decay,
                    "label_smoothing": args.label_smoothing,
                    "target_temp": args.target_temp,
                    "ent_bonus": args.ent_bonus,
                    "obs_noise": args.obs_noise,
                },
                "val_metrics": best_metrics,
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
