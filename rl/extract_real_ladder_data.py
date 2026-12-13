"""Extract Real-Ladder Team Pools & Blunder Replay Seeds from Captured Live Battles.

Reads all `battle*.json` captures under `--captures-dir` (e.g. `D:\\game\\seer-fight-record\\captures`),
classifies them into `sports` vs `wild`, and produces two compact, C70-portable JSON artifacts per mode:

  1. `real_teams_{sports,wild}.json`:
     Weighted real human opponent (and player) 6-pet teams preserving exact slot-0 lead order,
     filtered to our 70-pet READY roster (4-6 READY pets; partial 4-5 pet comps are legally padded
     at reset time in `rl/bridge.mjs`). Used by `collect_alpha_flywheel.py --real-teams-file`.

  2. `blunder_seeds_{sports,wild}.json`:
     Compact truncated battle snapshots (`raw_commands` stripped) mined from real losses (and
     optional draws/close games) where both sides are 100% READY. Uses the current neural model's
     value curve `v_t` across each battle to pinpoint the steepest blunder drops (`delta_v <= -0.15`,
     capturing both `t-1` and `t`) and critical tight states (`|v_t| <= 0.35`).
     Used by `replay_blunder_flywheel.py` for high-budget non-omniscient MCTS re-solving.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
import json
from pathlib import Path
import sys
from typing import Any

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
REPO_ROOT = RL_DIR.parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from capture_translator import CaptureTranslator
from model import load_checkpoint
from search_engine import evaluate_obs_with_model


def _load_roster_meta() -> tuple[dict[int, dict[str, Any]], set[int], list[list[int]]]:
    meta = json.loads((REPO_ROOT / "simulator" / "meta-top20.json").read_text(encoding="utf-8"))
    ready = {int(m["id"]): m for m in meta["monsters"]}
    ban_ids = {int(m["id"]) for m in meta["monsters"] if m.get("limit") == "ban"}
    excl = [[int(x) for x in grp] for grp in (meta.get("exclusiveGroups") or [])]
    return ready, ban_ids, excl


def _is_legal_sports_ids(pet_ids: list[int], ready: dict[int, dict[str, Any]], excl: list[list[int]]) -> bool:
    lim2 = 0
    lim3 = 0
    seen = set()
    for pid in pet_ids:
        if pid in seen:
            return False
        seen.add(pid)
        m = ready.get(pid)
        if not m:
            continue
        if m.get("limit") == "ban":
            return False
        if m.get("limit") == "限2":
            lim2 += 1
        elif m.get("limit") == "限3":
            lim3 += 1
    if lim2 > 2 or lim3 > 3:
        return False
    for grp in excl:
        if sum(1 for pid in grp if pid in seen) > 1:
            return False
    return True


def _strip_snapshot(battle: dict[str, Any], turn_count: int) -> dict[str, Any]:
    """Create a compact self-contained truncated battle snapshot up to `turn_count` completed turns."""
    players = {}
    raw_pls = battle.get("players") or {}
    for side_key in ("player", "enemy"):
        info = raw_pls.get(side_key) or {}
        clean_pets = []
        for pet in (info.get("pets") or []):
            clean_pets.append({
                k: pet[k]
                for k in ("pet_id", "catch_time", "name", "level", "hp", "max_hp", "skills", "resistance", "effect_id")
                if k in pet
            })
        players[side_key] = {
            "suit": info.get("suit"),
            "title": info.get("title"),
            "pets": clean_pets,
        }
    return {
        "battle_id": battle.get("battle_id", 0),
        "be_challenged": battle.get("be_challenged", 0),
        "mode": battle.get("mode", 2),
        "players": players,
        "events": battle.get("events") or [],
        "turns": list((battle.get("turns") or [])[:turn_count]),
    }


def _select_turning_points(
    rounds: list[int],
    values: list[float],
    masks: list[list[bool]],
    *,
    drop_thresh: float = 0.15,
    tight_band: float = 0.35,
    max_per_battle: int = 6,
) -> list[dict[str, Any]]:
    """Mine the highest-leverage blunder drops and tight turning points from a battle's value curve."""
    if not rounds or not values:
        return []

    # Collapse duplicate phase entries per round (keep earliest decision in each round)
    by_round: dict[int, tuple[float, int]] = {}
    for r, v, m in zip(rounds, values, masks):
        legal_cnt = sum(1 for x in m if x)
        if r not in by_round:
            by_round[r] = (float(v), int(legal_cnt))
    ordered_rounds = sorted(by_round.keys())
    if len(ordered_rounds) < 2:
        return []

    scored: dict[int, tuple[float, str, float, float]] = {}  # round -> (priority, reason, val, drop)
    for idx, r in enumerate(ordered_rounds):
        val, legal_cnt = by_round[r]
        if legal_cnt <= 1:
            continue
        prev_val = by_round[ordered_rounds[idx - 1]][0] if idx > 0 else val
        drop = val - prev_val  # negative means player collapsed on previous turn

        if idx > 0 and drop <= -drop_thresh:
            # The mistake actually happened at ordered_rounds[idx - 1] (and possibly idx - 2)!
            prev_r = ordered_rounds[idx - 1]
            prev_v, prev_leg = by_round[prev_r]
            if prev_leg > 1:
                prio = abs(drop) * 2.0 + (0.3 if abs(prev_v) <= 0.5 else 0.0)
                cur = scored.get(prev_r)
                if cur is None or prio > cur[0]:
                    scored[prev_r] = (prio, "pre_blunder", prev_v, drop)
            if idx >= 2 and drop <= -(drop_thresh + 0.10):
                prev2_r = ordered_rounds[idx - 2]
                prev2_v, prev2_leg = by_round[prev2_r]
                if prev2_leg > 1:
                    prio2 = abs(drop) * 1.3
                    cur2 = scored.get(prev2_r)
                    if cur2 is None or prio2 > cur2[0]:
                        scored[prev2_r] = (prio2, "pre2_blunder", prev2_v, drop)
            # Also consider recovery at round r if not already dead-lost
            if val > -0.75:
                prio_r = abs(drop) * 1.1
                cur_r = scored.get(r)
                if cur_r is None or prio_r > cur_r[0]:
                    scored[r] = (prio_r, "post_drop_recovery", val, drop)

        if r >= 2 and abs(val) <= tight_band:
            prio_t = (tight_band - abs(val)) * 0.8 + 0.15
            cur_t = scored.get(r)
            if cur_t is None or prio_t > cur_t[0]:
                scored[r] = (prio_t, "tight_critical", val, drop)

    if not scored:
        # Fallback: pick turn 1 and mid-game turn so every full-READY loss contributes at least 1-2 seeds
        for r in (ordered_rounds[0], ordered_rounds[len(ordered_rounds) // 2]):
            v, leg = by_round[r]
            if leg > 1:
                scored[r] = (0.1, "loss_midpoint", v, 0.0)

    ranked = sorted(scored.items(), key=lambda kv: (-kv[1][0], kv[0]))[:max_per_battle]
    ranked.sort(key=lambda kv: kv[0])
    return [
        {
            "round": int(r),
            "turn_prefix": int(max(0, r - 1)),
            "reason": info[1],
            "orig_val": round(float(info[2]), 4),
            "orig_drop": round(float(info[3]), 4),
            "priority": round(float(info[0]), 4),
        }
        for r, info in ranked
    ]


def main() -> None:
    p = argparse.ArgumentParser(description="Extract real-ladder team pools & blunder replay seeds from captures")
    p.add_argument("--captures-dir", type=str, default=r"D:\game\seer-fight-record\captures")
    p.add_argument("--sports-ckpt", type=str, default=str(RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"))
    p.add_argument("--wild-ckpt", type=str, default=str(RL_DIR / "checkpoints_v6_67p" / "wild" / "champion_6v6.pt"))
    p.add_argument("--out-dir", type=str, default=str(RL_DIR / "checkpoints_v7_flywheel" / "real_data"))
    p.add_argument("--min-team-ready", type=int, default=4, help="Min READY pets to include a real team in opponent pool")
    p.add_argument("--min-seed-ready", type=int, default=6, help="Min READY pets per side for blunder replay seeds (6=strict)")
    p.add_argument("--include-draws", action="store_true", default=True, help="Also mine turning points from draws/unfinished >=8 turns")
    p.add_argument("--include-close-wins", action="store_true", help="Also mine turning points from close wins (min_val <= -0.25)")
    p.add_argument("--drop-thresh", type=float, default=0.15)
    p.add_argument("--tight-band", type=float, default=0.35)
    p.add_argument("--max-seeds-per-battle", type=int, default=6)
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    cap_dir = Path(args.captures_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    ready, ban_ids, excl = _load_roster_meta()
    battle_files = sorted(cap_dir.rglob("battle*.json"))
    print(f"[real-extract] Scanning {len(battle_files)} battle JSONs under {cap_dir} (READY={len(ready)})", flush=True)

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    models: dict[str, tuple[torch.nn.Module, dict[str, Any]]] = {}
    for mode_key, ckpt_str in (("sports", args.sports_ckpt), ("wild", args.wild_ckpt)):
        cp = Path(ckpt_str)
        if cp.exists():
            m, meta = load_checkpoint(cp, device)
            m.eval()
            models[mode_key] = (m, meta)
            print(f"[real-extract] Loaded {mode_key} critic model: {cp.name} on {device}", flush=True)

    team_counters: dict[str, Counter[tuple[int, ...]]] = {"sports": Counter(), "wild": Counter()}
    team_meta_map: dict[str, dict[tuple[int, ...], dict[str, Any]]] = {"sports": {}, "wild": {}}
    blunder_seeds: dict[str, list[dict[str, Any]]] = {"sports": [], "wild": []}
    battle_counts: dict[str, Counter[str]] = {"sports": Counter(), "wild": Counter()}

    with CaptureTranslator() as translator:
        for bf in battle_files:
            try:
                battle = json.loads(bf.read_text(encoding="utf-8"))
            except Exception:
                continue
            pls = battle.get("players") or {}
            p_raw = [int(x.get("pet_id") or 0) for x in (pls.get("player") or {}).get("pets") or [] if x.get("pet_id")]
            e_raw = [int(x.get("pet_id") or 0) for x in (pls.get("enemy") or {}).get("pets") or [] if x.get("pet_id")]
            if len(p_raw) < 3 or len(e_raw) < 3:
                continue

            # Determine active lead pet from battle_begin so index 0 reflects real opening lead!
            begin_ev = next((ev for ev in (battle.get("events") or []) if ev.get("type") == "battle_begin"), None)
            def _order_with_lead(raw_ids: list[int], lead_pid: int) -> list[int]:
                if lead_pid and lead_pid in raw_ids:
                    idx = raw_ids.index(lead_pid)
                    if idx > 0:
                        return [raw_ids[idx]] + raw_ids[:idx] + raw_ids[idx + 1 :]
                return list(raw_ids)

            p_ids = _order_with_lead(p_raw, int((begin_ev or {}).get("player_pet") or 0))
            e_ids = _order_with_lead(e_raw, int((begin_ev or {}).get("enemy_pet") or 0))

            has_ban = bool((set(p_ids) | set(e_ids)) & ban_ids)
            rmode = "wild" if has_ban else "sports"

            res_obj = battle.get("result") or {}
            winner = res_obj.get("winner") if isinstance(res_obj, dict) else res_obj
            if winner not in ("player", "enemy", "draw"):
                winner = "other"
            battle_counts[rmode]["total"] += 1
            battle_counts[rmode][winner] += 1

            # 1. Extract real-ladder teams (enemy gets weight 2.0 to prioritize real human ladder comps)
            for src_name, raw_ids, base_w in (("enemy", e_ids, 2.0), ("player", p_ids, 1.0)):
                ready_filtered = []
                seen = set()
                for pid in raw_ids:
                    if pid in ready and pid not in seen:
                        seen.add(pid)
                        ready_filtered.append(pid)
                if len(ready_filtered) < args.min_team_ready:
                    continue
                if rmode == "sports" and not _is_legal_sports_ids(ready_filtered, ready, excl):
                    continue
                key = tuple(ready_filtered[:6])
                team_counters[rmode][key] += base_w
                if key not in team_meta_map[rmode]:
                    team_meta_map[rmode][key] = {
                        "source": src_name,
                        "complete": len(key) >= 6,
                        "names": [ready[pid]["name"] for pid in key],
                    }

            # 2. Mine blunder/turning-point seeds from full-READY losses (and optional draws/close wins)
            p_ready_cnt = sum(1 for pid in p_ids if pid in ready)
            e_ready_cnt = sum(1 for pid in e_ids if pid in ready)
            turns = battle.get("turns") or []
            if len(p_ids) < 6 or len(e_ids) < 6 or p_ready_cnt < args.min_seed_ready or e_ready_cnt < args.min_seed_ready:
                continue
            if len(turns) < 2:
                continue
            want_mine = (
                winner == "enemy"
                or (args.include_draws and winner in ("draw", "other") and len(turns) >= 8)
                or (args.include_close_wins and winner == "player" and len(turns) >= 6)
            )
            if not want_mine:
                continue

            model_pair = models.get(rmode) or models.get("sports") or models.get("wild")
            if model_pair is None:
                continue
            mdl, mdl_meta = model_pair
            translator.set_vocab(mdl_meta.get("monster_vocab"), mdl_meta.get("move_vocab"))
            try:
                enc = translator.encode_battle(battle, side="player", obs_mode="live")
            except Exception as exc:
                print(f"[real-extract] skip encode_battle {bf.name}: {exc}", flush=True)
                continue
            steps = enc.get("steps") or []
            if len(steps) < 2:
                continue

            obs_list = [st["obs"] for st in steps]
            _, vals = evaluate_obs_with_model(mdl, obs_list, device, max_batch_size=128)
            if winner == "player" and min(vals) > -0.25:
                continue  # Smooth win, not a close comeback

            rounds = [int(st.get("round") or (i + 1)) for i, st in enumerate(steps)]
            masks = [st["obs"]["mask"] for st in steps]
            tps = _select_turning_points(
                rounds,
                vals,
                masks,
                drop_thresh=args.drop_thresh,
                tight_band=args.tight_band,
                max_per_battle=args.max_seeds_per_battle,
            )
            for tp in tps:
                pref = tp["turn_prefix"]
                if pref > len(turns):
                    continue
                blunder_seeds[rmode].append({
                    "seed_id": f"{bf.stem}_r{tp['round']}",
                    "battle_file": bf.name,
                    "battle_id": int(battle.get("battle_id") or 0),
                    "rule_mode": rmode,
                    "orig_winner": winner,
                    "round": tp["round"],
                    "reason": tp["reason"],
                    "orig_val": tp["orig_val"],
                    "orig_drop": tp["orig_drop"],
                    "snapshot": _strip_snapshot(battle, pref),
                })

    now_iso = datetime.now().isoformat(timespec="seconds")
    for rmode in ("sports", "wild"):
        # Write real_teams_{mode}.json
        teams_list = []
        for key, weight in team_counters[rmode].most_common():
            info = team_meta_map[rmode][key]
            teams_list.append({
                "pet_ids": list(key),
                "weight": round(float(weight), 2),
                "source": info["source"],
                "complete": info["complete"],
                "names": info["names"],
            })
        t_out = out_dir / f"real_teams_{rmode}.json"
        t_out.write_text(
            json.dumps(
                {
                    "rule_mode": rmode,
                    "generated_at": now_iso,
                    "captures_dir": str(cap_dir),
                    "battle_counts": dict(battle_counts[rmode]),
                    "num_unique_teams": len(teams_list),
                    "teams": teams_list,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        # Write blunder_seeds_{mode}.json
        seeds_list = blunder_seeds[rmode]
        s_out = out_dir / f"blunder_seeds_{rmode}.json"
        s_out.write_text(
            json.dumps(
                {
                    "rule_mode": rmode,
                    "generated_at": now_iso,
                    "captures_dir": str(cap_dir),
                    "num_seeds": len(seeds_list),
                    "seeds": seeds_list,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        print(
            f"[real-extract] {rmode:6s}: battles={dict(battle_counts[rmode])} | "
            f"real_teams={len(teams_list)} (complete6={sum(1 for t in teams_list if t['complete'])}) -> {t_out.name} | "
            f"blunder_seeds={len(seeds_list)} ({s_out.stat().st_size/1024:.0f} KB) -> {s_out.name}",
            flush=True,
        )


if __name__ == "__main__":
    main()
