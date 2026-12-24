"""N-way mirrored 6v6 deep-MCTS Round-Robin benchmark for distinct neural checkpoints.

Generalized from Q8's `bench_4way_deep_mcts.py` to support both `sports` and `wild`
modes and arbitrary `--ckpt name=path` candidate lists.

Uses `mcts_deep` (W=3, sims=432, max_depth=6, wave_size=24) + `prior_temp=2.0`,
reusing `collect_alpha_flywheel._run_dual_side_search_batch` (strict live FOW,
binary ObsBatch, assert nn > 0).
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


def _eval_side(env, model, device, reqs, js_opts, *, use_bf16=True, max_batch_size=1024):
    res_map, nn_states, nn_ms = _run_dual_side_search_batch(
        env, model, device, reqs, js_opts, max_batch_size=max_batch_size, use_bf16=use_bf16
    )
    dec = chg = sims = depth = 0
    for r in res_map.values():
        if r.get("applied"):
            dec += 1
            if r.get("changed_top1"):
                chg += 1
            st = r.get("stats") or {}
            sims += int(st.get("simulations", 0))
            depth += int(st.get("max_depth_reached", 0))
    return res_map, dec, chg, nn_states, sims, depth


@torch.no_grad()
def play_pair(env, model_a, model_b, device, name_a, name_b, teams_base, seeds_base, js_opts, *, use_bf16=True):
    B = env.num_envs
    specs = []
    for (t0, t1), sd in zip(teams_base, seeds_base):
        specs.append((t0, t1, sd, 0))  # side 0 = A
        specs.append((t1, t0, sd, 1))  # side 1 = A (mirrored)
    total_games = len(specs)

    wins = draws = losses = 0
    sa_st = {"dec": 0, "chg": 0, "nn": 0, "sims": 0, "dep": 0}
    sb_st = {"dec": 0, "chg": 0, "nn": 0, "sims": 0, "dep": 0}
    t0 = time.perf_counter()

    for start in range(0, total_games, B):
        chunk = specs[start : start + B]
        n_real = len(chunk)
        if n_real < B:
            chunk = chunk + [chunk[0]] * (B - n_real)
        init_t = [[sp[0], sp[1]] for sp in chunk]
        init_s = [sp[2] for sp in chunk]
        side_a_arr = np.asarray([sp[3] for sp in chunk], dtype=np.int64)
        active = np.zeros(B, dtype=np.bool_)
        active[:n_real] = True

        obs0, obs1 = env.reset(teams=init_t, seeds=init_s)
        turn = 0
        while bool(active.any()):
            turn += 1
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                a0_A, _, v0_A, p0_A = model_a.act(obs0, device, deterministic=True)
                a1_A, _, v1_A, p1_A = model_a.act(obs1, device, deterministic=True)
                a0_B, _, v0_B, p0_B = model_b.act(obs0, device, deterministic=True)
                a1_B, _, v1_B, p1_B = model_b.act(obs1, device, deterministic=True)

            act0 = np.where(side_a_arr == 0, a0_A.cpu().numpy(), a0_B.cpu().numpy()).copy()
            act1 = np.where(side_a_arr == 1, a1_A.cpu().numpy(), a1_B.cpu().numpy()).copy()

            p0A_np, v0A_np = p0_A.float().cpu().numpy(), v0_A.float().cpu().numpy()
            p1A_np, v1A_np = p1_A.float().cpu().numpy(), v1_A.float().cpu().numpy()
            p0B_np, v0B_np = p0_B.float().cpu().numpy(), v0_B.float().cpu().numpy()
            p1B_np, v1B_np = p1_B.float().cpu().numpy(), v1_B.float().cpu().numpy()

            req_a, req_b = [], []
            for g in np.flatnonzero(active):
                sa = int(side_a_arr[g])
                sb = 1 - sa
                obs_sa = obs0 if sa == 0 else obs1
                obs_sb = obs0 if sb == 0 else obs1
                if bool(obs_sa.need_action[g]) and int(obs_sa.mask[g].sum()) > 1:
                    req_a.append((int(g), sa, p0A_np[g] if sa == 0 else p1A_np[g], float(v0A_np[g] if sa == 0 else v1A_np[g])))
                if bool(obs_sb.need_action[g]) and int(obs_sb.mask[g].sum()) > 1:
                    req_b.append((int(g), sb, p0B_np[g] if sb == 0 else p1B_np[g], float(v0B_np[g] if sb == 0 else v1B_np[g])))

            if req_a:
                ra, da, ca, nna, sim_a, dep_a = _eval_side(env, model_a, device, req_a, js_opts, use_bf16=use_bf16)
                sa_st["dec"] += da; sa_st["chg"] += ca; sa_st["nn"] += nna; sa_st["sims"] += sim_a; sa_st["dep"] += dep_a
                for (g, side), res in ra.items():
                    if res.get("applied"):
                        if side == 0:
                            act0[g] = int(res["action"])
                        else:
                            act1[g] = int(res["action"])
            if req_b:
                rb, db, cb, nnb, sim_b, dep_b = _eval_side(env, model_b, device, req_b, js_opts, use_bf16=use_bf16)
                sb_st["dec"] += db; sb_st["chg"] += cb; sb_st["nn"] += nnb; sb_st["sims"] += sim_b; sb_st["dep"] += dep_b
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

            if turn % 10 == 0 or not bool(active.any()):
                dt_now = time.perf_counter() - t0
                print(
                    f"  [{name_a} vs {name_b}] wave={start+1}-{start+n_real} turn={turn:3d} active={int(active.sum()):2d} "
                    f"W{wins}/D{draws}/L{losses} | chg={sa_st['chg']/max(1,sa_st['dec'])*100:.1f}%/{sb_st['chg']/max(1,sb_st['dec'])*100:.1f}% "
                    f"| nn/d={sa_st['nn']/max(1,sa_st['dec']):.0f}/{sb_st['nn']/max(1,sb_st['dec']):.0f} | {dt_now:.1f}s",
                    flush=True,
                )

    assert sa_st["nn"] > 0 and sb_st["nn"] > 0, "BUG: 0 NN leaf evals!"
    dt = time.perf_counter() - t0
    score = (wins + 0.5 * draws) / total_games
    print(
        f"DONE [{name_a:10s} vs {name_b:10s}] score={score*100:5.2f}% (W{wins}/D{draws}/L{losses}) | "
        f"chg={sa_st['chg']/max(1,sa_st['dec'])*100:4.1f}%/{sb_st['chg']/max(1,sb_st['dec'])*100:4.1f}% | "
        f"nn/d={sa_st['nn']/max(1,sa_st['dec']):.0f}/{sb_st['nn']/max(1,sb_st['dec']):.0f} | "
        f"sim/d={sa_st['sims']/max(1,sa_st['dec']):.0f} dep={sa_st['dep']/max(1,sa_st['dec']):.1f} | {dt:.1f}s",
        flush=True,
    )
    return {
        "a": name_a, "b": name_b, "games": total_games,
        "wins": wins, "draws": draws, "losses": losses, "score": score,
        "chg_a": sa_st["chg"] / max(1, sa_st["dec"]), "chg_b": sb_st["chg"] / max(1, sb_st["dec"]),
        "nn_d_a": sa_st["nn"] / max(1, sa_st["dec"]), "nn_d_b": sb_st["nn"] / max(1, sb_st["dec"]),
        "sim_d_a": sa_st["sims"] / max(1, sa_st["dec"]), "sim_d_b": sb_st["sims"] / max(1, sb_st["dec"]),
        "dep_a": sa_st["dep"] / max(1, sa_st["dec"]), "dep_b": sb_st["dep"] / max(1, sb_st["dec"]),
        "elapsed_s": dt,
    }


def _parse_ckpt_specs(specs: list[str]) -> dict[str, Path]:
    out: dict[str, Path] = {}
    for raw in specs:
        if "=" not in raw:
            raise ValueError(f"Expected --ckpt name=path, got: {raw!r}")
        name, path_s = raw.split("=", 1)
        name = name.strip()
        p = Path(path_s.strip())
        if not name:
            raise ValueError(f"Empty model name in --ckpt {raw!r}")
        if not p.exists():
            raise FileNotFoundError(f"Missing checkpoint for {name}: {p}")
        out[name] = p
    if len(out) < 2:
        raise ValueError("Need at least 2 --ckpt name=path arguments for Round-Robin")
    return out


def main() -> None:
    p = argparse.ArgumentParser(description="N-way mirrored 6v6 deep-MCTS Round-Robin benchmark")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"])
    p.add_argument("--build-profile", type=str, default="", help="Defaults to checkpoints_v6_67p/<mode>/build_profile_<mode>.json")
    p.add_argument("--ckpt", action="append", required=True, help="Candidate model spec `name=path` (pass >=2 times)")
    p.add_argument(
        "--challenger",
        type=str,
        default="",
        help="Gauntlet mode: only play this challenger against every other --ckpt (skips old-vs-old pairs). Omit for full N-way round-robin.",
    )
    p.add_argument("--preset", type=str, default="mcts_deep")
    p.add_argument("--prior-temp", type=float, default=2.0)
    p.add_argument("--pairs", type=int, default=32, help="Mirrored pairs per matchup (games = 2*pairs)")
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--envs-per-worker", type=int, default=2)
    p.add_argument("--seed", type=int, default=20261223)
    p.add_argument("--out", type=str, required=True)
    args = p.parse_args()

    ckpts = _parse_ckpt_specs(args.ckpt)
    profile = args.build_profile or str(RL_DIR / "checkpoints_v6_67p" / args.rule_mode / f"build_profile_{args.rule_mode}.json")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_bf16 = device.type == "cuda" and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if device.type == "cuda":
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    cfg = SearchConfig.from_preset(args.preset, time_budget_ms=60000.0)
    cfg.prior_temp = float(args.prior_temp)
    cfg.strict_live_fow = True
    js_opts = cfg.to_js_options(sim_trust=1.0)
    names = list(ckpts.keys())
    challenger = args.challenger.strip()
    if challenger:
        if challenger not in ckpts:
            raise ValueError(f"--challenger {challenger!r} not found in --ckpt names {names}")
        matchups = [(challenger, opp) for opp in names if opp != challenger]
        fmt = "gauntlet"
    else:
        matchups = [(names[i], names[j]) for i in range(len(names)) for j in range(i + 1, len(names))]
        fmt = "round_robin"

    print(
        f"CONFIG: mode={args.rule_mode} format={fmt}{f'({challenger})' if challenger else ''} preset={args.preset} "
        f"W={cfg.num_worlds} sims={cfg.simulations} depth={cfg.max_depth} prior_temp={cfg.prior_temp} prior_weight={cfg.prior_weight} | "
        f"models={names} | matchups={len(matchups)} pairs={args.pairs} ({args.pairs*2}g/matchup) | "
        f"envs={args.workers}x{args.envs_per_worker} | device={device} (bf16={use_bf16})",
        flush=True,
    )

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with SeerVecEnv(
        num_workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        team_size=6,
        rule_mode=args.rule_mode,
        build_mode="resist_only",
        build_profile=profile if Path(profile).exists() else None,
        obs_mode="live",
        pool_mode="core",
        binary=True,
    ) as env:
        models = {}
        for k, v in ckpts.items():
            models[k], _ = load_compat_model(v, env.dims, device, env_info=env.info)
            print(f"Loaded {k}: {v}", flush=True)

        core_idx = env.core_indices or list(range(len(env.roster)))
        teams, seeds = make_mirrored_teams(
            env.roster, num_games=args.pairs, rule_mode=args.rule_mode, seed=args.seed, allowed_indices=core_idx
        )

        results = []
        for a, b in matchups:
            res = play_pair(env, models[a], models[b], device, a, b, teams, seeds, js_opts, use_bf16=use_bf16)
            results.append(res)
            totals = {n: {"wins": 0, "draws": 0, "losses": 0, "games": 0} for n in names}
            matrix = {n: {} for n in names}
            for r in results:
                matrix[r["a"]][r["b"]] = r["score"]
                matrix[r["b"]][r["a"]] = 1.0 - r["score"]
                totals[r["a"]]["wins"] += r["wins"]; totals[r["a"]]["draws"] += r["draws"]; totals[r["a"]]["losses"] += r["losses"]; totals[r["a"]]["games"] += r["games"]
                totals[r["b"]]["wins"] += r["losses"]; totals[r["b"]]["draws"] += r["draws"]; totals[r["b"]]["losses"] += r["wins"]; totals[r["b"]]["games"] += r["games"]
            ranking = []
            for n in names:
                t = totals[n]
                avg = ((t["wins"] + 0.5 * t["draws"]) / t["games"]) if t["games"] > 0 else 0.0
                ranking.append({"name": n, "avg_score": avg, **t})
            ranking.sort(key=lambda x: x["avg_score"], reverse=True)
            out_path.write_text(json.dumps({
                "rule_mode": args.rule_mode,
                "format": fmt,
                "challenger": challenger or None,
                "preset": args.preset,
                "prior_temp": args.prior_temp,
                "num_worlds": cfg.num_worlds,
                "simulations": cfg.simulations,
                "max_depth": cfg.max_depth,
                "games_per_matchup": args.pairs * 2,
                "checkpoints": {k: str(v) for k, v in ckpts.items()},
                "matchups": results,
                "matrix": matrix,
                "ranking": ranking,
            }, indent=2), encoding="utf-8")

    final_doc = json.loads(out_path.read_text(encoding="utf-8"))
    if challenger:
        print(f"\n=== FINAL DEEP-MCTS GAUNTLET: {challenger} ({args.rule_mode}) ===", flush=True)
        for r in final_doc["matchups"]:
            print(f"  {r['a']:12s} vs {r['b']:12s} | Score={r['score']*100:5.2f}% (W{r['wins']}/D{r['draws']}/L{r['losses']} / {r['games']}g)", flush=True)
        ch_row = next(x for x in final_doc["ranking"] if x["name"] == challenger)
        print(
            f"  OVERALL {challenger:12s} | AvgScore={ch_row['avg_score']*100:5.2f}% "
            f"(W{ch_row['wins']}/D{ch_row['draws']}/L{ch_row['losses']} / {ch_row['games']}g)",
            flush=True,
        )
    else:
        print(f"\n=== FINAL {len(names)}-WAY DEEP-MCTS RANKING ({args.rule_mode}) ===", flush=True)
        for i, r in enumerate(final_doc["ranking"], 1):
            print(f"  #{i} {r['name']:12s} | AvgScore={r['avg_score']*100:5.2f}% (W{r['wins']}/D{r['draws']}/L{r['losses']} / {r['games']}g)", flush=True)
    print(f"Saved -> {out_path}", flush=True)


if __name__ == "__main__":
    main()
