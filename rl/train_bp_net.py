"""Data extractor, fast Pure-NN 6v6 generator, and trainer for `BPSetTransformer` (`rl/train_bp_net.py`).

Combines:
  1. Historical high-quality MCTS 6v6 game outcomes extracted from all local flywheel `.npz`
     datasets (strict symmetric episodes where both sides' full 6-monster teams & leads are known).
  2. Fresh fast Pure-NN 6v6 self-play rollouts (using the latest Sports & Wild V8-R1 checkpoints)
     with exact full 6v6 team compositions, leads, and real ladder team mix (`real_teams_*.json`).

Trains a permutation-invariant, strictly antisymmetric 6v6 BP Set-Transformer jointly on:
  - Lead-agnostic 6v6 team win prediction (for Ban-3 & Pick-6 Nash solving)
  - Lead-conditioned 6v6 win prediction (for exact Lead selection)
  - Random OOV ID dropout (8%) so unseen ladder monsters generalize via 7d meta features

Evaluates held-out 6v6 Brier / AUC / Accuracy directly against the legacy 1v1 `MatchupModel` matrix.
"""
from __future__ import annotations

import argparse
import glob
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from benchmark_4way import load_compat_model
from bp_engine import MatchupModel, SPORTS_BP_PATH, WILD_BP_PATH, resolve_default_matchup_matrix, load_meta_bp_priors
from bp_net import BP_FEAT_DIM, BPSetTransformer, DEFAULT_BP_NET_PATH, build_monster_feature_row
from env import SeerVecEnv


def _load_meta_maps() -> dict[int, dict[int, dict[str, Any]]]:
    out: dict[int, dict[int, dict[str, Any]]] = {0: {}, 1: {}}
    for mode_int, p in ((0, SPORTS_BP_PATH), (1, WILD_BP_PATH)):
        if p.exists():
            raw = json.loads(p.read_text(encoding="utf-8"))
            for m in raw.get("monsters", []):
                out[mode_int][int(m["id"])] = m
    return out


def extract_mcts_games_from_npz(patterns: list[str]) -> list[tuple[list[int], int, list[int], int, int, float, float]]:
    """Extract `(team_a_mids[6], lead_a_idx, team_b_mids[6], lead_b_idx, mode_int, y_win_a, weight)`."""
    paths: list[str] = []
    for pat in patterns:
        paths.extend(sorted(glob.glob(pat, recursive=True)))
    seen: set[str] = set()
    uniq_paths = []
    for p in paths:
        rp = str(Path(p).resolve())
        if rp not in seen:
            seen.add(rp)
            uniq_paths.append(p)

    records: list[tuple[list[int], int, list[int], int, int, float, float]] = []
    n_files_ok = 0
    for fp in uniq_paths:
        try:
            with np.load(fp, allow_pickle=False) as d:
                if "meta_json" not in d.files or "fighter_ids" not in d.files or "episode_id" not in d.files:
                    continue
                meta = json.loads(str(d["meta_json"]))
                if int(meta.get("team_size", 6)) != 6:
                    continue
                mv = meta.get("monster_vocab") or {}
                if not mv:
                    continue
                inv_vocab = {int(v): int(k) for k, v in mv.items()}
                mode_str = str(meta.get("rule_mode") or ("wild" if "wild" in fp.lower() else "sports")).lower()
                mode_int = 1 if mode_str == "wild" else 0
                is_v8 = "checkpoints_v8" in fp or "r7_kl" in fp or "r7_king" in fp
                base_w = 2.0 if is_v8 else 1.2

                ep = d["episode_id"].astype(np.int64)
                fids = d["fighter_ids"].astype(np.int64)  # (N, 12)
                fighters = d["fighters"]  # (N, 12, F); col 1 is active flag
                g_turn = d["global_feat"][:, 0]
                ov = d["outcome_value"].astype(np.float32)
                vw = d["value_weight"].astype(np.float32) if "value_weight" in d.files else np.ones(len(ep), dtype=np.float32)

                # Group rows by episode_id; identify two opposing perspectives when both sides exist
                order = np.argsort(ep, kind="mergesort")
                ep_s = ep[order]
                splits = np.flatnonzero(np.diff(ep_s)) + 1
                starts = np.concatenate([[0], splits])
                ends = np.concatenate([splits, [len(ep_s)]])

                for st, en in zip(starts, ends):
                    idxs = order[st:en]
                    # Only keep symmetric episodes (vw > 0) so we don't bias from bot/asymmetric matchups
                    sym_idxs = idxs[vw[idxs] > 0.0]
                    if len(sym_idxs) < 2:
                        continue
                    # Group perspectives by sorted self-6 vocab IDs
                    persp: dict[tuple[int, ...], list[int]] = {}
                    for r_i in sym_idxs:
                        self6 = fids[r_i, :6]
                        if int((self6 > 0).sum()) < 6:
                            continue
                        key = tuple(sorted(int(x) for x in self6.tolist()))
                        persp.setdefault(key, []).append(int(r_i))
                    if len(persp) != 2:
                        continue
                    p_keys = list(persp.keys())
                    rows_a = persp[p_keys[0]]
                    rows_b = persp[p_keys[1]]
                    # Earliest observed row gives lead (col 1 = active flag at earliest turn)
                    ra0 = min(rows_a, key=lambda i: float(g_turn[i]))
                    rb0 = min(rows_b, key=lambda i: float(g_turn[i]))
                    team_a_v = fids[ra0, :6].tolist()
                    team_b_v = fids[rb0, :6].tolist()
                    team_a_mids = [inv_vocab.get(int(v), 0) for v in team_a_v]
                    team_b_mids = [inv_vocab.get(int(v), 0) for v in team_b_v]
                    if any(x <= 0 for x in team_a_mids) or any(x <= 0 for x in team_b_mids):
                        continue
                    # Determine lead index (only trusted when observed at turn <= 2)
                    lead_a = int(np.argmax(fighters[ra0, :6, 1])) if float(g_turn[ra0]) <= 0.05 else -1
                    lead_b = int(np.argmax(fighters[rb0, :6, 1])) if float(g_turn[rb0]) <= 0.05 else -1
                    y_a = 0.5 * (float(ov[ra0]) + 1.0)
                    y_b = 0.5 * (float(ov[rb0]) + 1.0)
                    # Sanity check antisymmetric outcome
                    if abs((y_a + y_b) - 1.0) > 0.15:
                        continue
                    y_win = float(np.clip(y_a, 0.0, 1.0))
                    records.append((team_a_mids, lead_a, team_b_mids, lead_b, mode_int, y_win, base_w))
                n_files_ok += 1
        except Exception as exc:
            print(f"[bp-data] skip {fp}: {exc}", flush=True)

    print(f"[bp-data] Extracted {len(records):,} full 6v6 MCTS games from {n_files_ok} .npz files", flush=True)
    return records


@torch.no_grad()
def collect_pure_nn_6v6_games(
    ckpt_path: Path,
    rule_mode: str,
    build_profile: Path | None,
    real_teams_file: Path | None,
    target_games: int,
    workers: int = 20,
    envs_per_worker: int = 4,
    seed: int = 20261401,
    obs_style: str | None = None,
    build_mode: str = "resist_only",
    pool_mode: str = "core_vs_sparring",
    pool_file: Path | None = None,
    sparring_rate: float = 0.45,
    real_teams_rate: float = 0.35,
) -> list[tuple[list[int], int, list[int], int, int, float, float]]:
    """Fast GPU Pure-NN 6v6 self-play generator for exact `(teamA_6, leadA, teamB_6, leadB) -> outcome`."""
    if target_games <= 0:
        return []
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = (device.type == "cuda") and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    mode_int = 1 if rule_mode == "wild" else 0
    t0 = time.perf_counter()

    eff_obs_style = obs_style
    if not eff_obs_style:
        try:
            raw_ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
            eff_obs_style = str((raw_ckpt.get("meta") or {}).get("obs_style") or "legacy")
        except Exception:
            eff_obs_style = "legacy"
    print(
        f"[bp-gen {rule_mode}] ckpt={ckpt_path.name} obs_style={eff_obs_style} build_mode={build_mode} "
        f"pool={pool_mode} spar={sparring_rate:.2f} real={real_teams_rate:.2f} target={target_games:,}",
        flush=True,
    )

    env_kwargs: dict[str, Any] = dict(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        build_mode=build_mode,
        obs_mode="live",
        obs_style=eff_obs_style,
        pool_mode=pool_mode,
        sparring_rate=float(sparring_rate),
        sparring_max=2,
        binary=True,
    )
    if build_profile and build_profile.exists() and build_mode != "fixed":
        env_kwargs["build_profile"] = str(build_profile)
    if pool_file and pool_file.exists():
        env_kwargs["pool_file"] = str(pool_file.resolve())
    if real_teams_file and real_teams_file.exists() and real_teams_rate > 0.0:
        env_kwargs["real_teams_file"] = str(real_teams_file)
        env_kwargs["real_teams_rate"] = float(real_teams_rate)

    records: list[tuple[list[int], int, list[int], int, int, float, float]] = []
    with SeerVecEnv(**env_kwargs) as env:
        model, _ = load_compat_model(ckpt_path, env.dims, device, env_info=env.info)
        inv_vocab = {int(v): int(k) for k, v in env.info["monster_vocab"].items()}
        B = env.num_envs
        rng = np.random.default_rng(seed)
        seeds = rng.integers(1, 2_000_000_000, size=B).tolist()
        obs0, obs1 = env.reset(seeds=seeds)

        # Capture Turn-0 exact teams & leads for every active env slot
        cur_teams_a = [[inv_vocab.get(int(v), 0) for v in obs0.fighter_ids[k, :6].tolist()] for k in range(B)]
        cur_teams_b = [[inv_vocab.get(int(v), 0) for v in obs1.fighter_ids[k, :6].tolist()] for k in range(B)]
        cur_lead_a = [int(np.argmax(obs0.fighters[k, :6, 1])) for k in range(B)]
        cur_lead_b = [int(np.argmax(obs1.fighters[k, :6, 1])) for k in range(B)]

        next_log = 2000
        while len(records) < target_games:
            # Soft stochasticity (temp=1.0 on early turns / argmax otherwise via sample) for realistic play diversity
            a0_t, _, _, _ = model.act(obs0, device, deterministic=False, use_amp=use_bf16)
            a1_t, _, _, _ = model.act(obs1, device, deterministic=False, use_amp=use_bf16)
            obs0, obs1, _, _, dones, outcomes = env.step(
                actions0=a0_t.cpu().numpy(),
                actions1=a1_t.cpu().numpy(),
                shaping=0.0,
                auto_reset=True,
            )
            for k in range(B):
                if dones[k]:
                    oc = outcomes[k]
                    y_win = 1.0 if oc == "A" else (0.0 if oc == "B" else 0.5)
                    ta, tb = cur_teams_a[k], cur_teams_b[k]
                    if all(x > 0 for x in ta) and all(x > 0 for x in tb):
                        records.append((ta, cur_lead_a[k], tb, cur_lead_b[k], mode_int, y_win, 1.0))
                    # obs0/obs1 already hold the freshly auto-reset episode's Turn-0 state
                    cur_teams_a[k] = [inv_vocab.get(int(v), 0) for v in obs0.fighter_ids[k, :6].tolist()]
                    cur_teams_b[k] = [inv_vocab.get(int(v), 0) for v in obs1.fighter_ids[k, :6].tolist()]
                    cur_lead_a[k] = int(np.argmax(obs0.fighters[k, :6, 1]))
                    cur_lead_b[k] = int(np.argmax(obs1.fighters[k, :6, 1]))

            if len(records) >= next_log:
                dt = max(1e-3, time.perf_counter() - t0)
                print(
                    f"[bp-gen {rule_mode}] {len(records):,}/{target_games:,} games ({len(records)/dt:.1f} g/s, {dt:.1f}s)",
                    flush=True,
                )
                next_log += 2000

    dt = time.perf_counter() - t0
    print(f"[bp-gen {rule_mode}] DONE {len(records):,} games in {dt:.1f}s ({len(records)/max(1e-3, dt):.1f} g/s)", flush=True)
    return records[:target_games]


def _roc_auc(y_true: np.ndarray, y_score: np.ndarray) -> float:
    mask = (y_true > 0.6) | (y_true < 0.4)
    yt = (y_true[mask] > 0.5).astype(np.int64)
    ys = y_score[mask]
    n_pos = int(yt.sum())
    n_neg = int(len(yt) - n_pos)
    if n_pos == 0 or n_neg == 0:
        return 0.5
    order = np.argsort(ys)
    ranks = np.empty_like(order, dtype=np.float64)
    ranks[order] = np.arange(1, len(ys) + 1, dtype=np.float64)
    sum_pos_ranks = float(ranks[yt == 1].sum())
    return (sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)


def _eval_legacy_matrix_baseline(
    records: list[tuple[list[int], int, list[int], int, int, float, float]],
    rule_mode: str,
) -> dict[str, float]:
    mat_path = resolve_default_matchup_matrix(rule_mode)
    if mat_path is None or not mat_path.exists():
        return {}
    raw = json.loads(mat_path.read_text(encoding="utf-8"))
    mids = [int(x) for x in raw["monster_ids"]]
    mnames = raw.get("monster_names") or [str(x) for x in mids]
    id2idx = {mid: i for i, mid in enumerate(mids)}
    roster = [{"id": mid, "name": nm} for mid, nm in zip(mids, mnames)]
    priors = load_meta_bp_priors(roster, rule_mode=rule_mode)
    mm = MatchupModel(roster=roster, matrix=np.asarray(raw["matrix"], dtype=np.float64), bp_priors=priors, prior_blend=0.25)

    preds, ys = [], []
    mode_target = 1 if rule_mode == "wild" else 0
    for ta, _la, tb, _lb, m_int, y_win, _w in records:
        if m_int != mode_target:
            continue
        ia = [id2idx.get(x) for x in ta]
        ib = [id2idx.get(x) for x in tb]
        if any(x is None for x in ia) or any(x is None for x in ib):
            continue
        preds.append(mm.eval_team_pair(ia, ib))  # type: ignore[arg-type]
        ys.append(y_win)
    if not ys:
        return {}
    p = np.asarray(preds, dtype=np.float64)
    y = np.asarray(ys, dtype=np.float64)
    dec = (y > 0.6) | (y < 0.4)
    acc = float(((p[dec] >= 0.5) == (y[dec] >= 0.5)).mean()) if dec.any() else 0.5
    return {
        "n": int(len(y)),
        "brier": round(float(np.mean((p - y) ** 2)), 4),
        "auc": round(_roc_auc(y, p), 4),
        "acc": round(acc, 4),
    }


def main() -> None:
    p = argparse.ArgumentParser(description="Train 6v6 BP Set-Transformer value network")
    p.add_argument("--sports-ckpt", type=str, default=str(RL_DIR / "checkpoints_v8" / "r1_sports" / "v8_r1_sports_bc_sharp_6v6.pt"))
    p.add_argument("--wild-ckpt", type=str, default=str(RL_DIR / "checkpoints_v8" / "r1_wild" / "v8_r1_wild_bc_tuned_6v6.pt"))
    p.add_argument("--gen-sports-games", type=int, default=16000)
    p.add_argument("--gen-wild-games", type=int, default=12000)
    p.add_argument("--workers", type=int, default=20)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--d-model", type=int, default=128)
    p.add_argument("--layers", type=int, default=2)
    p.add_argument("--nhead", type=int, default=4)
    p.add_argument("--epochs", type=int, default=35)
    p.add_argument("--batch-size", type=int, default=512)
    p.add_argument("--lr", type=float, default=1.2e-3)
    p.add_argument("--weight-decay", type=float, default=1.5e-2)
    p.add_argument("--dropout", type=float, default=0.12)
    p.add_argument("--oov-drop-prob", type=float, default=0.08)
    p.add_argument("--seed", type=int, default=20261400)
    p.add_argument("--skip-mcts-npz", action="store_true", help="Skip historical V7/V8 MCTS .npz archives (train solely on freshly generated games)")
    p.add_argument("--pure-selfplay", action="store_true", help="Zero ladder priors (no meta-bp-7d features, symmetric pool_mode=all, no real_teams, no OOV dropout)")
    p.add_argument("--main-effect-residual", action="store_true", help="Use anti-hallucination additive main-effect + L2-regularized synergy residual head")
    p.add_argument("--res-l2", type=float, default=0.08, help="L2 penalty weight on residual synergy logit when --main-effect-residual is enabled")
    p.add_argument("--from-cache", type=str, default="", help="Load pre-generated games directly from a cached .npz file instead of rolling out new games")
    p.add_argument("--build-mode", type=str, default="resist_only", choices=["fixed", "resist_only", "random"])
    p.add_argument("--pool-file", type=str, default="", help="Optional pool JSON (e.g. simulator/sports-all-core-pool.json)")
    p.add_argument("--out", type=str, default=str(DEFAULT_BP_NET_PATH))
    p.add_argument("--cache-games", type=str, default=str(RL_DIR / "checkpoints_v8" / "bp_games_cache.npz"))
    args = p.parse_args()

    if args.pure_selfplay:
        args.oov_drop_prob = 0.0
        args.skip_mcts_npz = True

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    rng = np.random.default_rng(args.seed)

    records: list[tuple[list[int], int, list[int], int, int, float, float]] = []
    if args.from_cache:
        cp = Path(args.from_cache)
        with np.load(cp, allow_pickle=False) as d:
            sm = d["sorted_mids"].tolist()
            a_arr = d["a_ids"]
            b_arr = d["b_ids"]
            la_c = d["lead_a"]
            lb_c = d["lead_b"]
            md_c = d["mode"]
            y_c = d["y"]
            w_c = d["w"]
            for i in range(len(y_c)):
                ta = [int(sm[int(v) - 1]) for v in a_arr[i].tolist() if int(v) > 0]
                tb = [int(sm[int(v) - 1]) for v in b_arr[i].tolist() if int(v) > 0]
                if len(ta) == 6 and len(tb) == 6:
                    records.append((ta, int(la_c[i]), tb, int(lb_c[i]), int(md_c[i]), float(y_c[i]), float(w_c[i])))
        print(f"[bp-data] Loaded {len(records):,} games from cache {cp}", flush=True)
    else:
        # 1. Extract MCTS 6v6 games from all local flywheel .npz archives
        if args.skip_mcts_npz:
            print("[bp-data] Skipping historical V7/V8 MCTS .npz archives (--skip-mcts-npz)", flush=True)
        else:
            records = extract_mcts_games_from_npz([
                str(RL_DIR / "checkpoints_v7_flywheel" / "**" / "*.npz"),
                str(RL_DIR / "checkpoints_v8" / "**" / "*.npz"),
            ])

        # 2. Generate fresh Pure-NN 6v6 self-play games for dense 6v6 synergy & lead coverage
        sp_ckpt = Path(args.sports_ckpt)
        if not sp_ckpt.exists():
            sp_ckpt = RL_DIR / "checkpoints_v8" / "r1_sports" / "v8_r1_sports_bc_tuned_6v6.pt"
        if not sp_ckpt.exists():
            sp_ckpt = RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"

        wd_ckpt = Path(args.wild_ckpt)
        if not wd_ckpt.exists():
            wd_ckpt = RL_DIR / "checkpoints_v6_67p" / "wild" / "champion_6v6.pt"

        eff_pool = "all" if args.pure_selfplay else "core_vs_sparring"
        eff_spar = 0.0 if args.pure_selfplay else 0.45
        eff_real = 0.0 if args.pure_selfplay else 0.35

        if args.gen_sports_games > 0:
            records.extend(
                collect_pure_nn_6v6_games(
                    sp_ckpt,
                    "sports",
                    RL_DIR / "checkpoints_v6_67p" / "sports" / "build_profile_sports.json",
                    RL_DIR / "checkpoints_v7_flywheel" / "real_data_r8_king" / "real_teams_sports.json",
                    target_games=args.gen_sports_games,
                    workers=args.workers,
                    envs_per_worker=args.envs_per_worker,
                    seed=args.seed + 11,
                    build_mode=args.build_mode,
                    pool_mode=eff_pool,
                    pool_file=(Path(args.pool_file) if args.pool_file else None),
                    sparring_rate=eff_spar,
                    real_teams_rate=eff_real,
                )
            )
        if args.gen_wild_games > 0:
            records.extend(
                collect_pure_nn_6v6_games(
                    wd_ckpt,
                    "wild",
                    RL_DIR / "checkpoints_v6_67p" / "wild" / "build_profile_wild.json",
                    RL_DIR / "checkpoints_v7_flywheel" / "real_data_r8_king" / "real_teams_wild.json",
                    target_games=args.gen_wild_games,
                    workers=args.workers,
                    envs_per_worker=args.envs_per_worker,
                    seed=args.seed + 29,
                    build_mode=args.build_mode,
                    pool_mode=eff_pool,
                    pool_file=(Path(args.pool_file) if args.pool_file else None),
                    sparring_rate=eff_spar,
                    real_teams_rate=eff_real,
                )
            )

    if len(records) < 500:
        raise RuntimeError(f"Too few 6v6 games collected ({len(records)})")

    # Build canonical monster_id -> vocab_idx mapping (1..V; 0 reserved for OOV/PAD)
    all_mids: set[int] = set()
    for ta, _la, tb, _lb, _m, _y, _w in records:
        all_mids.update(ta)
        all_mids.update(tb)
    sorted_mids = sorted(all_mids)
    id_to_vocab = {mid: i + 1 for i, mid in enumerate(sorted_mids)}
    vocab_size = len(sorted_mids)
    meta_maps = _load_meta_maps()

    # Pack into contiguous numpy arrays
    N = len(records)
    a_ids = np.zeros((N, 6), dtype=np.int64)
    b_ids = np.zeros((N, 6), dtype=np.int64)
    a_feats = np.zeros((N, 6, BP_FEAT_DIM), dtype=np.float32)
    b_feats = np.zeros((N, 6, BP_FEAT_DIM), dtype=np.float32)
    lead_a_arr = np.full((N,), -1, dtype=np.int64)
    lead_b_arr = np.full((N,), -1, dtype=np.int64)
    mode_arr = np.zeros((N,), dtype=np.int64)
    y_arr = np.zeros((N,), dtype=np.float32)
    w_arr = np.ones((N,), dtype=np.float32)

    for i, (ta, la, tb, lb, m_int, y_win, wt) in enumerate(records):
        mode_str = "wild" if m_int == 1 else "sports"
        mm = meta_maps[m_int]
        mode_arr[i] = m_int
        lead_a_arr[i] = la
        lead_b_arr[i] = lb
        y_arr[i] = y_win
        w_arr[i] = wt
        for s_idx, mid in enumerate(ta):
            a_ids[i, s_idx] = id_to_vocab[mid]
            mi = mm.get(mid) or {}
            wr = float(mi.get("winRate", 50.0)) / 100.0
            picks, bans = int(mi.get("picks", 0)), int(mi.get("bans", 0))
            bs = (bans / max(1, picks + bans)) if (picks + bans) > 0 else 0.25
            a_feats[i, s_idx] = build_monster_feature_row(
                in_vocab=True, meta_wr=wr, ban_share=bs, limit=mi.get("limit"),
                is_lead=False, rule_mode=mode_str, valid=True,
                pure_selfplay=bool(args.pure_selfplay),
            )
        for s_idx, mid in enumerate(tb):
            b_ids[i, s_idx] = id_to_vocab[mid]
            mi = mm.get(mid) or {}
            wr = float(mi.get("winRate", 50.0)) / 100.0
            picks, bans = int(mi.get("picks", 0)), int(mi.get("bans", 0))
            bs = (bans / max(1, picks + bans)) if (picks + bans) > 0 else 0.25
            b_feats[i, s_idx] = build_monster_feature_row(
                in_vocab=True, meta_wr=wr, ban_share=bs, limit=mi.get("limit"),
                is_lead=False, rule_mode=mode_str, valid=True,
                pure_selfplay=bool(args.pure_selfplay),
            )

    if args.cache_games and not args.from_cache:
        cache_p = Path(args.cache_games)
        cache_p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(
            cache_p,
            a_ids=a_ids, b_ids=b_ids, a_feats=a_feats, b_feats=b_feats,
            lead_a=lead_a_arr, lead_b=lead_b_arr, mode=mode_arr, y=y_arr, w=w_arr,
            sorted_mids=np.asarray(sorted_mids, dtype=np.int64),
        )
        print(f"[bp-train] Cached {N:,} 6v6 games -> {cache_p}", flush=True)

    # Train/val split (10% held-out validation, stratified random)
    perm = rng.permutation(N)
    n_val = max(500, int(0.10 * N))
    va_idx = perm[:n_val]
    tr_idx = perm[n_val:]

    # Evaluate legacy 1v1 MatchupModel baseline on exact same validation split!
    val_records = [records[int(i)] for i in va_idx]
    base_sp = _eval_legacy_matrix_baseline(val_records, "sports")
    base_wd = _eval_legacy_matrix_baseline(val_records, "wild")
    print(f"[bp-baseline] Legacy 1v1 Matrix on held-out val | sports={base_sp} | wild={base_wd}", flush=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = BPSetTransformer(
        vocab_size=vocab_size,
        feat_dim=BP_FEAT_DIM,
        d_model=args.d_model,
        nhead=args.nhead,
        num_layers=args.layers,
        ff_dim=args.d_model * 2,
        dropout=float(args.dropout),
        main_effect_residual=bool(args.main_effect_residual),
    ).to(device)
    n_params = sum(param.numel() for param in model.parameters())
    print(
        f"[bp-train] BPSetTransformer params={n_params:,} | vocab={vocab_size} | "
        f"train={len(tr_idx):,} val={len(va_idx):,} (sports={(mode_arr==0).sum():,}, wild={(mode_arr==1).sum():,}) | device={device}",
        flush=True,
    )

    # Stage tensors on device
    t_a_ids = torch.from_numpy(a_ids).to(device)
    t_b_ids = torch.from_numpy(b_ids).to(device)
    t_a_feats = torch.from_numpy(a_feats).to(device)
    t_b_feats = torch.from_numpy(b_feats).to(device)
    t_la = torch.from_numpy(lead_a_arr).to(device)
    t_lb = torch.from_numpy(lead_b_arr).to(device)
    t_mode = torch.from_numpy(mode_arr).to(device)
    t_y = torch.from_numpy(y_arr).to(device)
    t_w = torch.from_numpy(w_arr).to(device)

    tr_idx_t = torch.from_numpy(tr_idx).to(device)
    va_idx_t = torch.from_numpy(va_idx).to(device)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs, eta_min=args.lr * 0.05)

    def _apply_leads(feats: torch.Tensor, lead_idx: torch.Tensor) -> torch.Tensor:
        out = feats.clone()
        has_l = lead_idx >= 0
        if bool(has_l.any()):
            rows = torch.nonzero(has_l, as_tuple=False).squeeze(-1)
            out[rows, lead_idx[rows], 6] = 1.0
        return out

    def _eval_val() -> dict[str, Any]:
        model.eval()
        with torch.no_grad():
            probs_all = []
            probs_lead_all = []
            for s in range(0, len(va_idx_t), 2048):
                b = va_idx_t[s : s + 2048]
                lg = model(t_a_ids[b], t_a_feats[b], t_b_ids[b], t_b_feats[b], t_mode[b])
                probs_all.append(torch.sigmoid(lg).cpu().numpy())
                fa_l = _apply_leads(t_a_feats[b], t_la[b])
                fb_l = _apply_leads(t_b_feats[b], t_lb[b])
                lg_l = model(t_a_ids[b], fa_l, t_b_ids[b], fb_l, t_mode[b])
                probs_lead_all.append(torch.sigmoid(lg_l).cpu().numpy())
        p_team = np.concatenate(probs_all)
        p_lead = np.concatenate(probs_lead_all)
        yv = y_arr[va_idx]
        mv = mode_arr[va_idx]
        wv = w_arr[va_idx]

        def _stats(p_arr: np.ndarray, mask_sel: np.ndarray) -> dict[str, float]:
            if not bool(mask_sel.any()):
                return {}
            ps, ys = p_arr[mask_sel], yv[mask_sel]
            dec = (ys > 0.6) | (ys < 0.4)
            acc = float(((ps[dec] >= 0.5) == (ys[dec] >= 0.5)).mean()) if dec.any() else 0.5
            bce = float(-(ys * np.log(np.clip(ps, 1e-6, 1.0)) + (1.0 - ys) * np.log(np.clip(1.0 - ps, 1e-6, 1.0))).mean())
            return {
                "n": int(len(ys)),
                "bce": round(bce, 4),
                "brier": round(float(np.mean((ps - ys) ** 2)), 4),
                "auc": round(_roc_auc(ys, ps), 4),
                "acc": round(acc, 4),
            }

        bce_w = float(
            (
                -(yv * np.log(np.clip(p_team, 1e-6, 1.0)) + (1.0 - yv) * np.log(np.clip(1.0 - p_team, 1e-6, 1.0))) * wv
            ).sum()
            / max(1e-6, float(wv.sum()))
        )
        return {
            "val_bce_w": bce_w,
            "all": _stats(p_team, np.ones(len(yv), dtype=bool)),
            "all_lead": _stats(p_lead, (lead_a_arr[va_idx] >= 0) & (lead_b_arr[va_idx] >= 0)),
            "sports": _stats(p_team, mv == 0),
            "wild": _stats(p_team, mv == 1),
        }

    best_bce = float("inf")
    best_state = None
    best_epoch = 0
    best_val: dict[str, Any] = {}
    no_imp = 0

    for ep in range(1, args.epochs + 1):
        model.train()
        order_tr = tr_idx_t[torch.randperm(len(tr_idx_t), device=device)]
        tr_loss_sum = 0.0
        tr_n = 0
        for s in range(0, len(order_tr), args.batch_size):
            b = order_tr[s : s + args.batch_size]
            ai, bi = t_a_ids[b], t_b_ids[b]
            af, bf = t_a_feats[b], t_b_feats[b]
            md, yy, ww = t_mode[b], t_y[b], t_w[b]
            la, lb = t_la[b], t_lb[b]

            # Random OOV dropout so the net learns to read 7d ladder features for unseen monsters
            if args.oov_drop_prob > 0.0:
                drop_a = torch.rand_like(ai.float()) < args.oov_drop_prob
                drop_b = torch.rand_like(bi.float()) < args.oov_drop_prob
                if bool(drop_a.any()):
                    ai = ai.masked_fill(drop_a, 0)
                    af = af.clone()
                    af[..., 1] = af[..., 1].masked_fill(drop_a, 0.0)
                if bool(drop_b.any()):
                    bi = bi.masked_fill(drop_b, 0)
                    bf = bf.clone()
                    bf[..., 1] = bf[..., 1].masked_fill(drop_b, 0.0)

            # 1) Lead-agnostic team-vs-team BCE (primary Ban-3 / Pick-6 objective)
            za = model.encode_teams(ai, af, md)
            zb = model.encode_teams(bi, bf, md)
            main_t, res_t = model.score_embeddings_decomposed(za, zb)
            logits_team = main_t + res_t
            loss_team = (F.binary_cross_entropy_with_logits(logits_team, yy, reduction="none") * ww).sum() / ww.sum().clamp(min=1e-6)
            res_pen = (res_t.pow(2).mean()) if args.main_effect_residual and args.res_l2 > 0.0 else 0.0

            # 2) Lead-conditioned BCE (for exact 6x6 Lead selection)
            has_both_leads = (la >= 0) & (lb >= 0)
            if bool(has_both_leads.any()):
                af_l = _apply_leads(af[has_both_leads], la[has_both_leads])
                bf_l = _apply_leads(bf[has_both_leads], lb[has_both_leads])
                za_l = model.encode_teams(ai[has_both_leads], af_l, md[has_both_leads])
                zb_l = model.encode_teams(bi[has_both_leads], bf_l, md[has_both_leads])
                main_l, res_l = model.score_embeddings_decomposed(za_l, zb_l)
                logits_lead = main_l + res_l
                ww_l = ww[has_both_leads]
                loss_lead = (
                    F.binary_cross_entropy_with_logits(logits_lead, yy[has_both_leads], reduction="none") * ww_l
                ).sum() / ww_l.sum().clamp(min=1e-6)
                if args.main_effect_residual and args.res_l2 > 0.0:
                    res_pen = 0.65 * res_pen + 0.35 * res_l.pow(2).mean()
                loss = 0.65 * loss_team + 0.35 * loss_lead + float(args.res_l2) * res_pen
            else:
                loss = loss_team + float(args.res_l2) * res_pen

            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            tr_loss_sum += float(loss.item()) * len(b)
            tr_n += len(b)

        sched.step()
        val_m = _eval_val()
        improved = val_m["val_bce_w"] < best_bce - 1e-4
        if improved:
            best_bce = val_m["val_bce_w"]
            best_epoch = ep
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            best_val = val_m
            no_imp = 0
        else:
            no_imp += 1

        if ep == 1 or improved or ep % 5 == 0 or ep == args.epochs:
            mark = " *" if improved else ""
            sp_m = val_m["sports"]
            wd_m = val_m["wild"]
            print(
                f"epoch {ep:2d}/{args.epochs} | tr_loss={tr_loss_sum/max(1,tr_n):.4f} | "
                f"va_bce={val_m['val_bce_w']:.4f} | "
                f"SP(auc={sp_m.get('auc',0):.4f}, brier={sp_m.get('brier',0):.4f}, acc={sp_m.get('acc',0)*100:.1f}%) | "
                f"WD(auc={wd_m.get('auc',0):.4f}, brier={wd_m.get('brier',0):.4f}, acc={wd_m.get('acc',0)*100:.1f}%){mark}",
                flush=True,
            )
        if no_imp >= 8:
            print(f"[bp-train] Early stopping at epoch {ep} (best epoch={best_epoch})", flush=True)
            break

    assert best_state is not None
    out_p = Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "state_dict": best_state,
        "config": {
            "vocab_size": vocab_size,
            "feat_dim": BP_FEAT_DIM,
            "d_model": args.d_model,
            "nhead": args.nhead,
            "num_layers": args.layers,
            "ff_dim": args.d_model * 2,
            "pure_selfplay": bool(args.pure_selfplay),
            "main_effect_residual": bool(args.main_effect_residual),
        },
        "id_to_vocab": {str(k): int(v) for k, v in id_to_vocab.items()},
        "meta": {
            "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "pure_selfplay": bool(args.pure_selfplay),
            "total_games": int(N),
            "sports_games": int((mode_arr == 0).sum()),
            "wild_games": int((mode_arr == 1).sum()),
            "best_epoch": int(best_epoch),
            "val_metrics": best_val,
            "legacy_matrix_baseline": {"sports": base_sp, "wild": base_wd},
        },
    }
    torch.save(payload, out_p)
    print(f"\n[bp-train] SAVED 6v6 BP Set-Transformer -> {out_p} ({out_p.stat().st_size/1e6:.2f} MB)", flush=True)
    print(f"[bp-train] SUMMARY vs Legacy Matrix:", flush=True)
    print(f"  Sports: BP-Net={best_val['sports']}  vs  LegacyMatrix={base_sp}", flush=True)
    print(f"  Wild  : BP-Net={best_val['wild']}  vs  LegacyMatrix={base_wd}", flush=True)
    print(f"  Lead-Aware Val: {best_val['all_lead']}", flush=True)


if __name__ == "__main__":
    main()
