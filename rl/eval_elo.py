"""Cross-Milestone Mirrored 6v6 Live-FOW Round-Robin Bradley-Terry Elo Evaluator.

Breaks static-bot saturation (`vsTeacher` / `vsPeak`) by pitting saved training milestones
(raw + EMA + best + optional previous-generation anchor + optional 2-ply Nash teacher)
directly against each other on strict deterministic mirrored 6v6 Live-FOW games.
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import shutil
import time
from pathlib import Path

import numpy as np
import torch

from benchmark_4way import load_compat_model, make_mirrored_teams, play_matchup
from env import SeerVecEnv


def fit_bradley_terry_elo(
    names: list[str],
    score_matrix: dict[str, dict[str, float]],
    games_matrix: dict[str, dict[str, int]],
    *,
    anchor_name: str | None = None,
    prior_draws: float = 0.25,
    max_iter: int = 500,
    tol: float = 1e-9,
) -> dict[str, float]:
    """Fit exact Maximum-Likelihood Bradley-Terry Elo ratings via MM iteration.

    Adds a tiny symmetric `prior_draws` pseudo-count against every opponent so
    100%-win or 0%-win participants stay finite and well-conditioned.
    """
    n = len(names)
    if n == 0:
        return {}
    if n == 1:
        return {names[0]: 1500.0}

    w_mat = np.zeros((n, n), dtype=np.float64)
    g_mat = np.zeros((n, n), dtype=np.float64)
    for i, a in enumerate(names):
        for j, b in enumerate(names):
            if i == j:
                continue
            g = float(games_matrix.get(a, {}).get(b, 0))
            if g <= 0:
                continue
            s = float(score_matrix[a][b])
            w_mat[i, j] = s * g + 0.5 * prior_draws
            g_mat[i, j] = g + prior_draws

    p = np.ones(n, dtype=np.float64)
    wins_i = w_mat.sum(axis=1)
    for _ in range(max_iter):
        p_old = p.copy()
        denom = np.zeros(n, dtype=np.float64)
        for i in range(n):
            mask = g_mat[i] > 0
            if np.any(mask):
                denom[i] = np.sum(g_mat[i, mask] / (p[i] + p[mask]))
        p = np.where(denom > 0, wins_i / np.maximum(denom, 1e-12), p)
        # Normalize geometric mean to 1 for numerical stability
        p /= np.exp(np.mean(np.log(np.maximum(p, 1e-12))))
        if float(np.max(np.abs(p - p_old))) < tol:
            break

    log_p = np.log(np.maximum(p, 1e-12))
    scale = 400.0 / math.log(10.0)
    if anchor_name is not None and anchor_name in names:
        ref = log_p[names.index(anchor_name)]
    else:
        ref = float(np.mean(log_p))
    return {name: float(1500.0 + scale * (log_p[i] - ref)) for i, name in enumerate(names)}


def _dedup_candidates(ckpt_dir: Path, anchor_ckpt: str) -> list[tuple[str, Path, bool]]:
    """Collect `(label, path, is_dir_candidate)` tuples without duplicating identical files."""
    out: list[tuple[str, Path, bool]] = []
    seen_paths: set[Path] = set()
    if anchor_ckpt and Path(anchor_ckpt).exists():
        ap = Path(anchor_ckpt).resolve()
        out.append(("v6_anchor", ap, False))
        seen_paths.add(ap)

    raw_ckpts = sorted(ckpt_dir.glob("upd*_6v6.pt"))
    ema_ckpts = sorted(ckpt_dir.glob("ema_upd*_6v6.pt"))
    for p in raw_ckpts + ema_ckpts:
        rp = p.resolve()
        if rp not in seen_paths:
            out.append((p.stem.replace("_6v6", ""), rp, True))
            seen_paths.add(rp)

    best_p = ckpt_dir / "best_6v6.pt"
    if best_p.exists() and best_p.resolve() not in seen_paths:
        out.append(("best", best_p.resolve(), True))
        seen_paths.add(best_p.resolve())
    return out


def main() -> None:
    p = argparse.ArgumentParser(description="Cross-Milestone Mirrored 6v6 Bradley-Terry Elo Tournament")
    p.add_argument("--dir", type=str, required=True, help="Checkpoint directory containing upd*_6v6.pt / ema_upd*_6v6.pt")
    p.add_argument("--anchor-ckpt", type=str, default="", help="Optional baseline anchor checkpoint fixed at Elo 1500")
    p.add_argument("--include-teacher", action="store_true", help="Include 2-ply Nash teacher bot in the round-robin")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"])
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-mode", type=str, default="resist_only", choices=["fixed", "random", "resist_only"])
    p.add_argument("--build-profile", type=str, default="")
    p.add_argument("--pool-mode", type=str, default="core_vs_sparring", choices=["core_vs_sparring", "core", "all"])
    p.add_argument("--pool-file", type=str, default=None)
    p.add_argument("--games", type=int, default=128, help="Even number of mirrored 6v6 Core games per pair")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--seed", type=int, default=20261215)
    p.add_argument("--promote-champion", action="store_true", help="Copy #1 Elo dir checkpoint to <dir>/champion_6v6.pt")
    p.add_argument("--cpu", action="store_true")
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    ckpt_dir = Path(args.dir)
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    profile_arg = (
        args.build_profile
        if (args.build_mode in ("random", "resist_only") and args.build_profile and Path(args.build_profile).exists())
        else None
    )

    cands = _dedup_candidates(ckpt_dir, args.anchor_ckpt)
    if not cands:
        raise SystemExit(f"No checkpoints found in {ckpt_dir}")

    t_all = time.perf_counter()
    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode=args.build_mode,
        build_profile=profile_arg,
        obs_mode=args.obs_mode,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        sparring_rate=0.0,
    ) as env:
        nn_models: dict[str, torch.nn.Module] = {}
        meta_by_name: dict[str, dict] = {}
        path_by_name: dict[str, Path] = {}
        dir_cand_names: set[str] = set()
        for label, path, is_dir_cand in cands:
            model, meta = load_compat_model(path, env.dims, device, env_info=env.info)
            nn_models[label] = model
            meta_by_name[label] = meta
            path_by_name[label] = path
            if is_dir_cand:
                dir_cand_names.add(label)

        names = [label for label, _, _ in cands]
        if args.include_teacher:
            names.append("teacher")

        core_allowed = env.core_indices if args.pool_mode != "all" else None
        teams, seeds = make_mirrored_teams(
            env.roster, args.games, rule_mode=args.rule_mode, seed=args.seed, allowed_indices=core_allowed
        )
        pairs = list(itertools.combinations(names, 2))
        print(
            f"\n[elo] Cross-Milestone Round-Robin ({len(names)} players, {len(pairs)} pairs x {args.games} mirrored Core games = "
            f"{len(pairs) * args.games:,} games, rule={args.rule_mode}, build={args.build_mode})...",
            flush=True,
        )

        matrix: dict[str, dict[str, dict]] = {m: {} for m in names}
        score_matrix: dict[str, dict[str, float]] = {m: {} for m in names}
        games_matrix: dict[str, dict[str, int]] = {m: {} for m in names}

        for idx_p, (a, b) in enumerate(pairs, 1):
            res = play_matchup(env, a, b, teams, seeds, nn_models, device)
            matrix[a][b] = res
            matrix[b][a] = {
                "wins": res["losses"],
                "draws": res["draws"],
                "losses": res["wins"],
                "games": res["games"],
                "win_rate": res["loss_rate"],
                "draw_rate": res["draw_rate"],
                "loss_rate": res["win_rate"],
                "score": 1.0 - res["score"],
                "avg_steps": res["avg_steps"],
                "elapsed_s": res["elapsed_s"],
            }
            score_matrix[a][b] = float(res["score"])
            score_matrix[b][a] = float(1.0 - res["score"])
            games_matrix[a][b] = int(res["games"])
            games_matrix[b][a] = int(res["games"])
            print(
                f"  [{idx_p:2d}/{len(pairs)}] {a:<14s} vs {b:<14s} | score={res['score']*100:5.1f}% "
                f"(W{res['wins']:3d}/D{res['draws']:2d}/L{res['losses']:3d}) | {res['elapsed_s']:4.1f}s",
                flush=True,
            )

    anchor_label = "v6_anchor" if "v6_anchor" in names else None
    elos = fit_bradley_terry_elo(names, score_matrix, games_matrix, anchor_name=anchor_label)

    rows = []
    for m in names:
        opps = [o for o in names if o != m]
        avg_sc = float(np.mean([score_matrix[m][o] for o in opps])) if opps else 0.5
        tot_w = sum(matrix[m][o]["wins"] for o in opps)
        tot_d = sum(matrix[m][o]["draws"] for o in opps)
        tot_l = sum(matrix[m][o]["losses"] for o in opps)
        rows.append({
            "name": m,
            "path": str(path_by_name[m]) if m in path_by_name else None,
            "is_dir_candidate": m in dir_cand_names,
            "update": meta_by_name.get(m, {}).get("update"),
            "is_ema": bool(meta_by_name.get(m, {}).get("is_ema", False)),
            "elo": elos[m],
            "elo_vs_anchor": (elos[m] - elos[anchor_label]) if anchor_label else None,
            "vs_anchor": score_matrix[m].get(anchor_label) if anchor_label and m != anchor_label else None,
            "vs_teacher": score_matrix[m].get("teacher") if "teacher" in names and m != "teacher" else None,
            "avg_score": avg_sc,
            "wins": tot_w,
            "draws": tot_d,
            "losses": tot_l,
        })
    rows.sort(key=lambda r: (r["elo"], r["avg_score"]), reverse=True)

    print(f"\n[elo] === Bradley-Terry Elo Leaderboard (elapsed={time.perf_counter()-t_all:.1f}s) ===", flush=True)
    anc_hdr = " | vsAnchor" if anchor_label else ""
    tch_hdr = " | vsTeach" if "teacher" in names else ""
    print(f"  {'#':>2s} {'Model':<14s} | {'Elo':>7s} | {'AvgSc':>6s}{anc_hdr}{tch_hdr} | {'Record (W/D/L)':<16s}", flush=True)
    print("  " + "-" * (56 + (11 if anchor_label else 0) + (10 if "teacher" in names else 0)), flush=True)
    for rank, r in enumerate(rows, 1):
        anc_c = f" | {r['vs_anchor']*100:6.1f}%" if (anchor_label and r["vs_anchor"] is not None) else (" |    --- " if anchor_label else "")
        tch_c = f" | {r['vs_teacher']*100:5.1f}%" if ("teacher" in names and r["vs_teacher"] is not None) else (" |   --- " if "teacher" in names else "")
        rec = f"W{r['wins']}/D{r['draws']}/L{r['losses']}"
        print(
            f"  {rank:2d} {r['name']:<14s} | {r['elo']:7.1f} | {r['avg_score']*100:5.1f}%{anc_c}{tch_c} | {rec:<16s}",
            flush=True,
        )

    dir_rows = [r for r in rows if r["is_dir_candidate"]]
    promoted = None
    if args.promote_champion and dir_rows:
        champ = dir_rows[0]
        champ_dst = ckpt_dir / "champion_6v6.pt"
        shutil.copy2(champ["path"], champ_dst)
        promoted = champ["name"]
        print(f"\n[elo] Promoted #1 Elo candidate {champ['name']} (Elo={champ['elo']:.1f}) -> {champ_dst}", flush=True)

    out_path = Path(args.out) if args.out else (ckpt_dir / f"elo_round_robin_{args.games}g.json")
    out_path.write_text(
        json.dumps(
            {
                "rule_mode": args.rule_mode,
                "build_mode": args.build_mode,
                "obs_mode": args.obs_mode,
                "games_per_pair": args.games,
                "anchor": anchor_label,
                "promoted": promoted,
                "leaderboard": rows,
                "matrix": matrix,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[elo] Saved Elo report -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
