"""Mirrored 6v6 live-FOW A/B benchmark for MCTS prior_temp / prior_weight / c_puct on u0800.

Reuses `collect_alpha_flywheel._run_dual_side_search_batch` so binary ObsBatch payloads,
`resp["obs"]`, and GPU leaf evaluations are 100% identical to production search & collection.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from benchmark_4way import load_compat_model, make_mirrored_teams
from collect_alpha_flywheel import _run_dual_side_search_batch
from env import SeerVecEnv
from search_engine import SearchConfig


def _make_cfg(name: str, preset: str) -> SearchConfig:
    if name == "pure":
        return SearchConfig.from_preset("off")
    cfg = SearchConfig.from_preset(preset, time_budget_ms=60000.0)
    cfg.strict_live_fow = True
    if name == "base":
        cfg.prior_temp = 1.0
        cfg.prior_weight = 0.22
        cfg.c_puct_root = 0.65
        cfg.c_puct = 0.85
    elif name == "pt20":
        # Isolate prior_temp=2.0 only (keep base prior_weight & c_puct)
        cfg.prior_temp = 2.0
        cfg.prior_weight = 0.22
        cfg.c_puct_root = 0.65
        cfg.c_puct = 0.85
    elif name == "t20":
        cfg.prior_temp = 2.0
        cfg.prior_weight = 0.14
        cfg.c_puct_root = 1.00
        cfg.c_puct = 1.00
    elif name == "t25":
        cfg.prior_temp = 2.5
        cfg.prior_weight = 0.10
        cfg.c_puct_root = 1.15
        cfg.c_puct = 1.00
    elif name == "t30":
        cfg.prior_temp = 3.0
        cfg.prior_weight = 0.08
        cfg.c_puct_root = 1.25
        cfg.c_puct = 1.00
    elif name == "t30_nop":
        cfg.prior_temp = 3.0
        cfg.prior_weight = 0.02
        cfg.c_puct_root = 1.35
        cfg.c_puct = 1.05
    else:
        raise ValueError(f"Unknown cfg name: {name}")
    return cfg


def _eval_search_requests(env, model, device, requests, js_opts, *, use_bf16=True, max_batch_size=1024):
    res_map, nn_states, nn_ms = _run_dual_side_search_batch(
        env, model, device, requests, js_opts, max_batch_size=max_batch_size, use_bf16=use_bf16
    )
    dec = 0
    chg = 0
    sims_sum = 0
    depth_sum = 0
    for r in res_map.values():
        if r.get("applied"):
            dec += 1
            if r.get("changed_top1"):
                chg += 1
            st = r.get("stats") or {}
            sims_sum += int(st.get("simulations", 0))
            depth_sum += int(st.get("max_depth_reached", 0))
    return res_map, dec, chg, nn_states, nn_ms, sims_sum, depth_sum


@torch.no_grad()
def play_matchup(env, model, device, name_a: str, name_b: str, teams_base, seeds_base, *, preset="mcts_fast", use_bf16=True):
    cfg_a = _make_cfg(name_a, preset)
    cfg_b = _make_cfg(name_b, preset)
    js_a = cfg_a.to_js_options(sim_trust=1.0) if cfg_a.enabled else None
    js_b = cfg_b.to_js_options(sim_trust=1.0) if cfg_b.enabled else None

    B = env.num_envs
    games_spec = []
    for i in range(len(teams_base)):
        t0, t1 = teams_base[i]
        sd = seeds_base[i]
        games_spec.append((t0, t1, sd, 0))  # side 0 = A
        games_spec.append((t1, t0, sd, 1))  # side 1 = A (mirrored)
    total_games = len(games_spec)

    t0_s = time.perf_counter()
    wins = draws = losses = 0
    stat_a = {"dec": 0, "chg": 0, "nn": 0, "sims": 0, "depth": 0}
    stat_b = {"dec": 0, "chg": 0, "nn": 0, "sims": 0, "depth": 0}

    for start in range(0, total_games, B):
        chunk = games_spec[start:start + B]
        n_real = len(chunk)
        # Pad final partial wave so SeerVecEnv always resets B envs
        if n_real < B:
            chunk = chunk + [chunk[0]] * (B - n_real)
        init_t = [[sp[0], sp[1]] for sp in chunk]
        init_s = [sp[2] for sp in chunk]
        side_a_arr = np.asarray([sp[3] for sp in chunk], dtype=np.int64)
        active = np.zeros(B, dtype=np.bool_)
        active[:n_real] = True

        obs0, obs1 = env.reset(teams=init_t, seeds=init_s)
        while bool(active.any()):
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                a0, _, v0, p0 = model.act(obs0, device, deterministic=True)
                a1, _, v1, p1 = model.act(obs1, device, deterministic=True)
            act0 = a0.cpu().numpy().copy()
            act1 = a1.cpu().numpy().copy()
            p0_np = p0.float().cpu().numpy()
            p1_np = p1.float().cpu().numpy()
            v0_np = v0.float().cpu().numpy()
            v1_np = v1.float().cpu().numpy()

            # Group BOTH sides into a single search call when js_a == js_b isn't needed;
            # here A and B have different options so run A then B (or skip if pure).
            req_a, req_b = [], []
            for g in np.flatnonzero(active):
                sa = int(side_a_arr[g])
                sb = 1 - sa
                if js_a is not None:
                    obs_s = obs0 if sa == 0 else obs1
                    if bool(obs_s.need_action[g]) and int(obs_s.mask[g].sum()) > 1:
                        req_a.append((int(g), sa, p0_np[g] if sa == 0 else p1_np[g], float(v0_np[g] if sa == 0 else v1_np[g])))
                if js_b is not None:
                    obs_s = obs0 if sb == 0 else obs1
                    if bool(obs_s.need_action[g]) and int(obs_s.mask[g].sum()) > 1:
                        req_b.append((int(g), sb, p0_np[g] if sb == 0 else p1_np[g], float(v0_np[g] if sb == 0 else v1_np[g])))

            if req_a:
                ra, da, ca, nna, _, sa_sim, da_dep = _eval_search_requests(env, model, device, req_a, js_a, use_bf16=use_bf16)
                stat_a["dec"] += da; stat_a["chg"] += ca; stat_a["nn"] += nna; stat_a["sims"] += sa_sim; stat_a["depth"] += da_dep
                for (g, side), res in ra.items():
                    if res.get("applied"):
                        if side == 0:
                            act0[g] = int(res["action"])
                        else:
                            act1[g] = int(res["action"])
            if req_b:
                rb, db, cb, nnb, _, sb_sim, db_dep = _eval_search_requests(env, model, device, req_b, js_b, use_bf16=use_bf16)
                stat_b["dec"] += db; stat_b["chg"] += cb; stat_b["nn"] += nnb; stat_b["sims"] += sb_sim; stat_b["depth"] += db_dep
                for (g, side), res in rb.items():
                    if res.get("applied"):
                        if side == 0:
                            act0[g] = int(res["action"])
                        else:
                            act1[g] = int(res["action"])

            obs0, obs1, _r0, _r1, done, outcomes = env.step(act0, act1, auto_reset=False)
            for g in np.flatnonzero(done & active):
                out_g = str(outcomes[g])
                if out_g == "A":
                    r_a = 1 if side_a_arr[g] == 0 else -1
                elif out_g == "B":
                    r_a = 1 if side_a_arr[g] == 1 else -1
                else:
                    r_a = 0
                if r_a > 0:
                    wins += 1
                elif r_a < 0:
                    losses += 1
                else:
                    draws += 1
                active[g] = False

    if js_a is not None and stat_a["dec"] > 0:
        assert stat_a["nn"] > 0, f"BUG: side A ({name_a}) made {stat_a['dec']} search decisions with 0 NN leaf evals!"
    if js_b is not None and stat_b["dec"] > 0:
        assert stat_b["nn"] > 0, f"BUG: side B ({name_b}) made {stat_b['dec']} search decisions with 0 NN leaf evals!"

    dt = time.perf_counter() - t0_s
    score = (wins + 0.5 * draws) / total_games
    chg_ra = (stat_a["chg"] / max(1, stat_a["dec"])) * 100.0
    chg_rb = (stat_b["chg"] / max(1, stat_b["dec"])) * 100.0
    nn_da = stat_a["nn"] / max(1, stat_a["dec"])
    nn_db = stat_b["nn"] / max(1, stat_b["dec"])
    sim_da = stat_a["sims"] / max(1, stat_a["dec"])
    dep_da = stat_a["depth"] / max(1, stat_a["dec"])
    print(
        f"[{name_a:7s} vs {name_b:4s}] score={score*100:5.2f}% (W{wins}/D{draws}/L{losses}) | "
        f"chgTop1={chg_ra:4.1f}%/{chg_rb:4.1f}% | dec={stat_a['dec']}/{stat_b['dec']} | "
        f"nn/d={nn_da:.0f}/{nn_db:.0f} sim/d={sim_da:.0f} dep={dep_da:.1f} | {dt:.1f}s",
        flush=True,
    )
    return {
        "a": name_a,
        "b": name_b,
        "preset": preset,
        "score": score,
        "wins": wins,
        "draws": draws,
        "losses": losses,
        "dec_a": stat_a["dec"],
        "dec_b": stat_b["dec"],
        "chg_a": chg_ra,
        "chg_b": chg_rb,
        "nn_per_dec_a": nn_da,
        "nn_per_dec_b": nn_db,
        "sims_per_dec_a": sim_da,
        "max_depth_a": dep_da,
        "elapsed_s": dt,
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--ckpt", type=str, required=True)
    p.add_argument("--preset", type=str, default="mcts_fast")
    p.add_argument("--pairs", type=int, default=64, help="Mirrored pairs (games = 2*pairs)")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=4)
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = device.type == "cuda" and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode="sports",
        build_mode="resist_only",
        build_profile=str(RL_DIR / "checkpoints_v6_67p" / "sports" / "build_profile_sports.json"),
        obs_mode="live",
        pool_mode="core",
        binary=True,
    ) as env:
        model, _ = load_compat_model(Path(args.ckpt), env.dims, device, env_info=env.info)
        core_idx = env.core_indices or list(range(len(env.roster)))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=args.pairs, rule_mode="sports", seed=20261222, allowed_indices=core_idx
        )
        matchups = [
            ("base", "pure"),
            ("pt20", "pure"),
            ("t20", "pure"),
            ("t25", "pure"),
            ("t30_nop", "pure"),
            ("t25", "base"),
            ("t30_nop", "base"),
        ]
        print(f"Running {len(matchups)} matchups x {args.pairs*2}g mirrored (preset={args.preset}, ckpt={Path(args.ckpt).name})", flush=True)
        results = []
        for a, b in matchups:
            results.append(play_matchup(env, model, device, a, b, teams, seeds, preset=args.preset, use_bf16=use_bf16))
        if args.out:
            Path(args.out).write_text(json.dumps(results, indent=2), encoding="utf-8")
            print(f"Saved -> {args.out}", flush=True)


if __name__ == "__main__":
    main()
