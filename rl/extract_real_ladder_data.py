"""Curate Real-Ladder Captures, Filter Script Opponents, and Extract Team Pools & Blunder Seeds.

Reads all `battle*.json` captures under `--captures-dir` (e.g. `D:\\game\\seer-fight-record\\captures`),
never modifies or deletes raw files, and classifies every battle into 5 explicit tiers:

  - `S`      : Clean human 6v6, both sides 6/6 READY, loss / draw / close game -> feeds BOTH
               `real_teams_{mode}.json` (full weight) and `blunder_seeds_{mode}.json`.
  - `A`      : Clean human 6v6, both sides 6/6 READY, smooth win -> feeds `real_teams_{mode}.json`
               (full weight), skipped for blunder replay.
  - `B`      : Clean human 6v6, 4-5 READY enemy pets (1-2 OOV) -> feeds `real_teams_{mode}.json`
               at dampened weight (`0.8`), excluded from blunder replay.
  - `SCRIPT` : Automated script opponent detected via sibling `packets.jsonl` turn cadence
               (`s2c 2505` vs `c2s 2405/2406/2407`: opponent replies before our fast bot on
               >=85% of turns with p90 wait <=0.50s, or metronome p90_dt <=4.5s & std <=1.2s)
               or fallback duration/loop rules -> excluded by default (`--exclude-scripts`).
  - `TRASH`  : Hard-failed (duplicate, JSON error, not 6v6, <=3 turns, underleveled <100,
               no suit, enemy AFK <50% action rate, or <3 READY pets) -> excluded from all outputs.

Outputs per mode + unified curation report (`curation_report.json`) with Top OOV pet counts.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
import json
import math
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


def _parse_iso_ts(val: Any) -> float | None:
    if not val:
        return None
    try:
        return datetime.fromisoformat(str(val).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def _load_packet_timings_cached(
    pkt_path: Path,
    cache: dict[Path, tuple[list[float], list[float]]],
) -> tuple[list[float], list[float]]:
    """Read `(t_2505, t_c2s_act)` timestamps from a `packets.jsonl` file once and cache."""
    cached = cache.get(pkt_path)
    if cached is not None:
        return cached
    t_2505: list[float] = []
    t_c2s: list[float] = []
    try:
        with pkt_path.open(encoding="utf-8") as fh:
            for line in fh:
                if '"cmd":2505' not in line and '"cmd":240' not in line and '"cmd": 2505' not in line and '"cmd": 240' not in line:
                    continue
                try:
                    p = json.loads(line)
                except Exception:
                    continue
                d = p.get("direction")
                c = p.get("cmd")
                ts = p.get("ts")
                if ts is None:
                    continue
                if d == "s2c" and c == 2505:
                    t_2505.append(float(ts))
                elif d == "c2s" and c in (2405, 2406, 2407):
                    t_c2s.append(float(ts))
    except Exception:
        pass
    t_2505.sort()
    t_c2s.sort()
    cache[pkt_path] = (t_2505, t_c2s)
    return t_2505, t_c2s


def analyze_opponent_behavior_and_script(
    battle: dict[str, Any],
    battle_path: Path | None,
    pkt_cache: dict[Path, tuple[list[float], list[float]]] | None = None,
) -> dict[str, Any]:
    """Detect automated script opponents from packet cadence + behavioral regularity.

    Key separation verified on real Peak captures:
      - Fast script vs our offline bot: `med_our_think <= 4.5s`, yet opponent ALREADY submitted
        before us on >=85% of turns (`p90_wait <= 0.50s`), or metronome `p90_dt <= 4.5s & std <= 1.2s`.
      - Manual human on our side (`med_our_think > 5s`) is NEVER falsely flagged even when `inst_frac`
        is high, because a human opponent taking 5-7s naturally finishes before our 8-10s manual turn.
    """
    turns = battle.get("turns") or []
    nt = len(turns)
    t_start = _parse_iso_ts(battle.get("started_at"))
    t_end = _parse_iso_ts(battle.get("finished_at"))
    sec_per_turn = ((t_end - t_start) / max(1, nt)) if (t_start and t_end and t_end > t_start and nt > 0) else None

    # Behavioral metrics on enemy actions
    e_skills = 0
    e_repeat = 0
    e_vol_sw = 0
    e_total_acts = 0
    prev_skill_by_pet: dict[int, int] = {}
    for t in turns:
        acts = [a for a in (t.get("actions") or []) if a.get("side") == "enemy"]
        has_skill = any(a.get("action_type") == "skill" for a in acts)
        for a in acts:
            at = a.get("action_type")
            if at == "skill":
                e_total_acts += 1
                e_skills += 1
                pid = int(a.get("attacker_pet_id") or 0)
                sid = int(a.get("skill_id") or 0)
                if pid and prev_skill_by_pet.get(pid) == sid:
                    e_repeat += 1
                if pid:
                    prev_skill_by_pet[pid] = sid
            elif at == "switch" and not has_skill:
                e_vol_sw += 1
                e_total_acts += 1
            elif at == "item":
                e_total_acts += 1

    repeat_rate = e_repeat / max(1, e_skills)
    vol_switch_rate = e_vol_sw / max(1, e_total_acts)
    action_rate = e_total_acts / max(1, nt)

    # Packet-level cadence analysis from sibling `packets.jsonl`
    med_dt = p90_dt = std_dt = med_our_think = inst_frac = p90_wait = None
    has_pkt = False
    if battle_path is not None:
        pkt_path = battle_path.parent.parent / "packets.jsonl"
        if pkt_path.exists():
            t_2505_all, t_c2s_all = _load_packet_timings_cached(pkt_path, pkt_cache if pkt_cache is not None else {})
            if t_start is not None and t_end is not None and t_end > t_start:
                lo, hi = t_start - 5.0, t_end + 10.0
                t_2505 = [x for x in t_2505_all if lo <= x <= hi]
                t_c2s = [x for x in t_c2s_all if lo <= x <= hi]
                if len(t_2505) < 5 and len(t_2505_all) >= 5 and len(t_2505_all) <= nt + 8:
                    # Single-battle folder with slight clock offset: use full file
                    t_2505, t_c2s = t_2505_all, t_c2s_all
            else:
                t_2505, t_c2s = t_2505_all, t_c2s_all

            if len(t_2505) >= 6:
                dts = np.diff(t_2505)
                dts = dts[(dts > 0.5) & (dts < 45.0)]
                waits: list[float] = []
                our_thinks: list[float] = []
                ci = 0
                for idx_r, tr in enumerate(t_2505):
                    best = None
                    while ci < len(t_c2s) and t_c2s[ci] <= tr:
                        best = t_c2s[ci]
                        ci += 1
                    if best is not None and (tr - best) < 30.0:
                        waits.append(tr - best)
                        if idx_r > 0 and 0.0 <= (best - t_2505[idx_r - 1]) < 45.0:
                            our_thinks.append(best - t_2505[idx_r - 1])
                if len(dts) >= 5:
                    has_pkt = True
                    med_dt = float(np.median(dts))
                    p90_dt = float(np.percentile(dts, 90))
                    std_dt = float(np.std(dts))
                if len(waits) >= 5 and len(our_thinks) >= 4:
                    w_arr = np.asarray(waits, dtype=np.float64)
                    ot_arr = np.asarray(our_thinks, dtype=np.float64)
                    inst_frac = float((w_arr < 0.25).mean())
                    p90_wait = float(np.percentile(w_arr, 90))
                    med_our_think = float(np.median(ot_arr))

    is_script = False
    script_reason = None
    if (
        has_pkt
        and med_dt is not None
        and med_our_think is not None
        and inst_frac is not None
        and p90_wait is not None
        and med_dt <= 4.5
        and med_our_think <= 4.5
        and inst_frac >= 0.85
        and p90_wait <= 0.50
    ):
        is_script = True
        script_reason = "pkt_instant_script"
    elif has_pkt and p90_dt is not None and std_dt is not None and p90_dt <= 4.5 and std_dt <= 1.2:
        is_script = True
        script_reason = "pkt_metronome_script"
    elif (not has_pkt) and sec_per_turn is not None and nt >= 8 and sec_per_turn <= 3.6:
        is_script = True
        script_reason = "fast_duration_script"
    elif nt >= 10 and repeat_rate >= 0.85 and vol_switch_rate <= 0.01 and (sec_per_turn is not None and sec_per_turn <= 5.5):
        is_script = True
        script_reason = "deterministic_loop_script"

    return {
        "is_script": is_script,
        "script_reason": script_reason,
        "has_pkt": has_pkt,
        "sec_per_turn": round(sec_per_turn, 2) if sec_per_turn is not None else None,
        "med_dt": round(med_dt, 2) if med_dt is not None else None,
        "p90_dt": round(p90_dt, 2) if p90_dt is not None else None,
        "std_dt": round(std_dt, 2) if std_dt is not None else None,
        "med_our_think": round(med_our_think, 2) if med_our_think is not None else None,
        "inst_frac": round(inst_frac, 3) if inst_frac is not None else None,
        "p90_wait": round(p90_wait, 3) if p90_wait is not None else None,
        "enemy_action_rate": round(action_rate, 3),
        "enemy_repeat_rate": round(repeat_rate, 3),
        "enemy_vol_switch_rate": round(vol_switch_rate, 3),
    }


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

    by_round: dict[int, tuple[float, int]] = {}
    for r, v, m in zip(rounds, values, masks):
        legal_cnt = sum(1 for x in m if x)
        if r not in by_round:
            by_round[r] = (float(v), int(legal_cnt))
    ordered_rounds = sorted(by_round.keys())
    if len(ordered_rounds) < 2:
        return []

    scored: dict[int, tuple[float, str, float, float]] = {}
    for idx, r in enumerate(ordered_rounds):
        val, legal_cnt = by_round[r]
        if legal_cnt <= 1:
            continue
        prev_val = by_round[ordered_rounds[idx - 1]][0] if idx > 0 else val
        drop = val - prev_val

        if idx > 0 and drop <= -drop_thresh:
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
    p = argparse.ArgumentParser(description="Curate captures, filter scripts, and extract real teams & blunder seeds")
    p.add_argument("--captures-dir", type=str, default=r"D:\game\seer-fight-record\captures")
    p.add_argument("--sports-ckpt", type=str, default=str(RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"))
    p.add_argument("--wild-ckpt", type=str, default=str(RL_DIR / "checkpoints_v6_67p" / "wild" / "champion_6v6.pt"))
    p.add_argument("--out-dir", type=str, default=str(RL_DIR / "checkpoints_v7_flywheel" / "real_data"))
    p.add_argument("--min-turns", type=int, default=4, help="Minimum turns (battles with fewer turns are TRASH)")
    p.add_argument("--min-team-ready", type=int, default=4, help="Min READY pets to include a real team in opponent pool")
    p.add_argument("--min-seed-ready", type=int, default=6, help="Min READY pets per side for blunder replay seeds (6=strict)")
    p.add_argument(
        "--exclude-scripts",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Exclude detected automated script opponents from team pools & blunder seeds (default: True)",
    )
    p.add_argument(
        "--keep-script-losses",
        action="store_true",
        default=False,
        help="Even when --exclude-scripts is on, still mine blunder seeds from full-READY losses against scripts",
    )
    p.add_argument(
        "--script-team-weight",
        type=float,
        default=0.0,
        help="Optional low weight (e.g. 0.25) to still retain script opponent teams in real_teams pool (0=exclude)",
    )
    p.add_argument("--include-draws", action=argparse.BooleanOptionalAction, default=True)
    p.add_argument("--include-close-wins", action=argparse.BooleanOptionalAction, default=True)
    p.add_argument("--drop-thresh", type=float, default=0.15)
    p.add_argument("--tight-band", type=float, default=0.35)
    p.add_argument("--max-seeds-per-battle", type=int, default=6)
    p.add_argument("--sports-min-date", type=str, default="", help="Keep only sports battles on/after YYYY-MM-DD (e.g. 2026-12-18)")
    p.add_argument("--wild-min-date", type=str, default="", help="Keep only wild battles on/after YYYY-MM-DD")
    p.add_argument("--cpu", action="store_true")
    args = p.parse_args()

    cap_dir = Path(args.captures_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    ready, ban_ids, excl = _load_roster_meta()
    battle_files = sorted(cap_dir.rglob("battle*.json"))
    print(
        f"[curate] Scanning {len(battle_files)} battle JSONs under {cap_dir} "
        f"(READY={len(ready)}, exclude_scripts={args.exclude_scripts})",
        flush=True,
    )

    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    models: dict[str, tuple[torch.nn.Module, dict[str, Any]]] = {}
    for mode_key, ckpt_str in (("sports", args.sports_ckpt), ("wild", args.wild_ckpt)):
        cp = Path(ckpt_str)
        if cp.exists():
            m, meta = load_checkpoint(cp, device)
            m.eval()
            models[mode_key] = (m, meta)
            print(f"[curate] Loaded {mode_key} critic model: {cp.name} on {device}", flush=True)

    pkt_cache: dict[Path, tuple[list[float], list[float]]] = {}
    seen_sigs: set[tuple[Any, ...]] = set()

    # Team aggregation: store raw appearances and base weights, then apply sqrt dampening
    team_records: dict[str, dict[tuple[int, ...], dict[str, Any]]] = {"sports": {}, "wild": {}}
    blunder_seeds: dict[str, list[dict[str, Any]]] = {"sports": [], "wild": []}
    tier_counts: dict[str, Counter[str]] = {"sports": Counter(), "wild": Counter(), "all": Counter()}
    trash_reason_counts: Counter[str] = Counter()
    script_reason_counts: Counter[str] = Counter()
    oov_enemy_counts: Counter[int] = Counter()
    oov_pet_names: dict[int, str] = {}
    curated_entries: list[dict[str, Any]] = []

    with CaptureTranslator() as translator:
        for bf in battle_files:
            rel_name = str(bf.relative_to(cap_dir)) if cap_dir in bf.parents else bf.name
            try:
                battle = json.loads(bf.read_text(encoding="utf-8"))
            except Exception:
                tier_counts["all"]["TRASH"] += 1
                trash_reason_counts["json_error"] += 1
                curated_entries.append({"file": rel_name, "tier": "TRASH", "reasons": ["json_error"]})
                continue

            pls = battle.get("players") or {}
            p_raw_objs = (pls.get("player") or {}).get("pets") or []
            e_raw_objs = (pls.get("enemy") or {}).get("pets") or []
            p_raw = [int(x.get("pet_id") or 0) for x in p_raw_objs if x.get("pet_id")]
            e_raw = [int(x.get("pet_id") or 0) for x in e_raw_objs if x.get("pet_id")]
            for pet in e_raw_objs:
                pid = int(pet.get("pet_id") or 0)
                if pid and pid not in ready and pet.get("name"):
                    oov_pet_names[pid] = str(pet["name"])

            turns = battle.get("turns") or []
            nt = len(turns)
            summary_mode = None
            summary_path = bf.parent.parent / "summary.json"
            if summary_path.exists():
                try:
                    summary_mode = json.loads(summary_path.read_text(encoding="utf-8")).get("mode")
                except Exception:
                    summary_mode = None
            has_ban = bool((set(p_raw) | set(e_raw)) & ban_ids)
            has_sports_illegal = (
                (not _is_legal_sports_ids(p_raw, ready, excl))
                or (not _is_legal_sports_ids(e_raw, ready, excl))
            )
            rmode = "wild" if (summary_mode == "wild" or has_ban or has_sports_illegal) else "sports"

            # Optional per-mode date cutoff (e.g. keep only King-tier sports battles >= 2026-12-18)
            min_date = args.sports_min_date.strip() if rmode == "sports" else args.wild_min_date.strip()
            started_date = str(battle.get("started_at") or "")[:10]
            if len(started_date) != 10 or not started_date[:4].isdigit():
                import re as _re
                _m = _re.search(r"(20\d{2})(\d{2})(\d{2})", rel_name)
                started_date = f"{_m.group(1)}-{_m.group(2)}-{_m.group(3)}" if _m else ""
            if min_date and started_date and started_date < min_date:
                tier_counts[rmode]["TRASH"] += 1
                tier_counts["all"]["TRASH"] += 1
                reason_tag = f"before_{rmode}_min_date"
                trash_reason_counts[reason_tag] += 1
                curated_entries.append({
                    "file": rel_name, "rule_mode": rmode, "started_date": started_date,
                    "tier": "TRASH", "reasons": [reason_tag],
                })
                continue

            # Deduplicate identical captures
            sig = (battle.get("battle_id"), battle.get("started_at"), nt, tuple(p_raw), tuple(e_raw))
            if sig in seen_sigs:
                tier_counts[rmode]["TRASH"] += 1
                tier_counts["all"]["TRASH"] += 1
                trash_reason_counts["duplicate_capture"] += 1
                curated_entries.append({"file": rel_name, "rule_mode": rmode, "tier": "TRASH", "reasons": ["duplicate_capture"]})
                continue
            seen_sigs.add(sig)

            res_obj = battle.get("result") or {}
            winner = res_obj.get("winner") if isinstance(res_obj, dict) else res_obj
            if winner not in ("player", "enemy", "draw"):
                winner = "other"

            beh = analyze_opponent_behavior_and_script(battle, bf, pkt_cache)

            # Check hard trash conditions
            trash_reasons: list[str] = []
            if len(p_raw) < 6 or len(e_raw) < 6:
                trash_reasons.append("not_6v6")
            if nt < args.min_turns:
                trash_reasons.append(f"too_short_lt{args.min_turns}t")
            if any(int(x.get("level") or 100) < 100 for x in e_raw_objs):
                trash_reasons.append("enemy_underleveled")
            if not (((pls.get("enemy") or {}).get("suit") or {}).get("id")):
                trash_reasons.append("enemy_no_suit")
            if nt >= 4 and beh["enemy_action_rate"] < 0.5:
                trash_reasons.append("enemy_afk")

            p_ready_cnt = sum(1 for pid in p_raw if pid in ready)
            e_ready_cnt = sum(1 for pid in e_raw if pid in ready)
            if e_ready_cnt < 3:
                trash_reasons.append("enemy_mostly_oov_lt3")
            if winner == "other" and nt < 8:
                trash_reasons.append("unfinished_short")

            for pid in e_raw:
                if pid not in ready:
                    oov_enemy_counts[pid] += 1

            entry_summary: dict[str, Any] = {
                "file": rel_name,
                "rule_mode": rmode,
                "started_date": started_date,
                "winner": winner,
                "turns": nt,
                "p_ready": p_ready_cnt,
                "e_ready": e_ready_cnt,
                "is_script": beh["is_script"],
                "script_reason": beh["script_reason"],
                "med_dt": beh["med_dt"],
                "p90_wait": beh["p90_wait"],
                "sec_per_turn": beh["sec_per_turn"],
            }

            if trash_reasons:
                tier_counts[rmode]["TRASH"] += 1
                tier_counts["all"]["TRASH"] += 1
                for r in trash_reasons:
                    trash_reason_counts[r] += 1
                entry_summary["tier"] = "TRASH"
                entry_summary["reasons"] = trash_reasons
                curated_entries.append(entry_summary)
                continue

            is_script = bool(beh["is_script"])
            if is_script:
                script_reason_counts[str(beh["script_reason"])] += 1

            # Order with real opening lead at slot 0
            begin_ev = next((ev for ev in (battle.get("events") or []) if ev.get("type") == "battle_begin"), None)
            def _order_with_lead(raw_ids: list[int], lead_pid: int) -> list[int]:
                if lead_pid and lead_pid in raw_ids:
                    idx = raw_ids.index(lead_pid)
                    if idx > 0:
                        return [raw_ids[idx]] + raw_ids[:idx] + raw_ids[idx + 1 :]
                return list(raw_ids)

            p_ids = _order_with_lead(p_raw, int((begin_ev or {}).get("player_pet") or 0))
            e_ids = _order_with_lead(e_raw, int((begin_ev or {}).get("enemy_pet") or 0))

            # Assign tier: SCRIPT vs S/A/B
            full_ready = (p_ready_cnt >= args.min_seed_ready and e_ready_cnt >= args.min_seed_ready)
            if is_script and args.exclude_scripts:
                tier = "SCRIPT"
            elif not full_ready:
                tier = "B"
            elif winner in ("enemy", "draw") or (winner == "other" and nt >= 8):
                tier = "S"
            else:
                tier = "A"  # May promote to S below if close comeback win

            # 1. Add teams to real_teams pool (respecting script exclusion & tier weighting)
            allow_enemy_team = (not is_script) or (not args.exclude_scripts) or (args.script_team_weight > 0.0)
            enemy_w_mult = (
                args.script_team_weight if (is_script and args.exclude_scripts)
                else (1.0 if full_ready else 0.4)
            )
            sources_to_add: list[tuple[str, list[int], float]] = []
            if allow_enemy_team and enemy_w_mult > 0.0:
                sources_to_add.append(("enemy", e_ids, 2.0 * enemy_w_mult))
            if not is_script or not args.exclude_scripts:
                sources_to_add.append(("player", p_ids, 1.0 if full_ready else 0.5))

            for src_name, raw_ids, base_w in sources_to_add:
                ready_filtered = []
                seen_p = set()
                for pid in raw_ids:
                    if pid in ready and pid not in seen_p:
                        seen_p.add(pid)
                        ready_filtered.append(pid)
                if len(ready_filtered) < args.min_team_ready:
                    continue
                if rmode == "sports" and not _is_legal_sports_ids(ready_filtered, ready, excl):
                    continue
                key = tuple(ready_filtered[:6])
                rec = team_records[rmode].get(key)
                if rec is None:
                    rec = {
                        "count": 0,
                        "raw_weight": 0.0,
                        "source": src_name,
                        "complete": len(key) >= 6,
                        "names": [ready[pid]["name"] for pid in key],
                    }
                    team_records[rmode][key] = rec
                rec["count"] += 1
                rec["raw_weight"] += base_w

            # 2. Mine blunder turning points (only S-grade or close comeback A-grade; scripts excluded unless --keep-script-losses)
            allow_blunder = (
                full_ready
                and (
                    (not is_script)
                    or (not args.exclude_scripts)
                    or (args.keep_script_losses and winner == "enemy")
                )
            )
            want_mine = allow_blunder and (
                winner == "enemy"
                or (args.include_draws and winner in ("draw", "other") and nt >= 8)
                or (args.include_close_wins and winner == "player" and nt >= 6)
            )
            mined_cnt = 0
            if want_mine:
                model_pair = models.get(rmode) or models.get("sports") or models.get("wild")
                if model_pair is not None:
                    mdl, mdl_meta = model_pair
                    translator.set_vocab(mdl_meta.get("monster_vocab"), mdl_meta.get("move_vocab"))
                    try:
                        enc = translator.encode_battle(battle, side="player", obs_mode="live")
                        steps = enc.get("steps") or []
                    except Exception as exc:
                        print(f"[curate] skip encode_battle {bf.name}: {exc}", flush=True)
                        steps = []
                    if len(steps) >= 2:
                        obs_list = [st["obs"] for st in steps]
                        _, vals = evaluate_obs_with_model(mdl, obs_list, device, max_batch_size=128)
                        is_close_win = (winner == "player" and min(vals) <= -0.25)
                        if winner != "player" or is_close_win:
                            if is_close_win and tier == "A":
                                tier = "S"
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
                                if pref > nt:
                                    continue
                                blunder_seeds[rmode].append({
                                    "seed_id": f"{bf.stem}_r{tp['round']}",
                                    "battle_file": bf.name,
                                    "battle_id": int(battle.get("battle_id") or 0),
                                    "rule_mode": rmode,
                                    "orig_winner": winner,
                                    "vs_script": is_script,
                                    "round": tp["round"],
                                    "reason": tp["reason"],
                                    "orig_val": tp["orig_val"],
                                    "orig_drop": tp["orig_drop"],
                                    "snapshot": _strip_snapshot(battle, pref),
                                })
                                mined_cnt += 1

            tier_counts[rmode][tier] += 1
            tier_counts["all"][tier] += 1
            entry_summary["tier"] = tier
            entry_summary["mined_seeds"] = mined_cnt
            curated_entries.append(entry_summary)

    now_iso = datetime.now().isoformat(timespec="seconds")
    for rmode in ("sports", "wild"):
        # Apply sublinear sqrt dampening so meeting the same player 5 times doesn't hijack the team pool
        teams_list = []
        for key, rec in team_records[rmode].items():
            cnt = max(1, int(rec["count"]))
            avg_base = float(rec["raw_weight"]) / cnt
            damped_w = avg_base * math.sqrt(cnt)
            teams_list.append({
                "pet_ids": list(key),
                "weight": round(damped_w, 3),
                "appearances": cnt,
                "source": rec["source"],
                "complete": rec["complete"],
                "names": rec["names"],
            })
        teams_list.sort(key=lambda x: (-x["weight"], -x["appearances"]))

        t_out = out_dir / f"real_teams_{rmode}.json"
        mode_min_date = args.sports_min_date.strip() if rmode == "sports" else args.wild_min_date.strip()
        t_out.write_text(
            json.dumps(
                {
                    "rule_mode": rmode,
                    "generated_at": now_iso,
                    "captures_dir": str(cap_dir),
                    "min_date": mode_min_date or None,
                    "exclude_scripts": bool(args.exclude_scripts),
                    "tier_counts": dict(tier_counts[rmode]),
                    "num_unique_teams": len(teams_list),
                    "teams": teams_list,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        seeds_list = blunder_seeds[rmode]
        s_out = out_dir / f"blunder_seeds_{rmode}.json"
        s_out.write_text(
            json.dumps(
                {
                    "rule_mode": rmode,
                    "generated_at": now_iso,
                    "captures_dir": str(cap_dir),
                    "min_date": mode_min_date or None,
                    "exclude_scripts": bool(args.exclude_scripts),
                    "num_seeds": len(seeds_list),
                    "seeds": seeds_list,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        print(
            f"[curate] {rmode:6s}: tiers={dict(tier_counts[rmode])} | "
            f"real_teams={len(teams_list)} (complete6={sum(1 for t in teams_list if t['complete'])}) -> {t_out.name} | "
            f"blunder_seeds={len(seeds_list)} ({s_out.stat().st_size/1024:.0f} KB) -> {s_out.name}",
            flush=True,
        )

    # Write full curation_report.json for inspection & OOV prioritization
    top_oov = [
        {"pet_id": int(pid), "name": oov_pet_names.get(pid, str(pid)), "appearances": int(cnt)}
        for pid, cnt in oov_enemy_counts.most_common(15)
    ]
    report = {
        "generated_at": now_iso,
        "captures_dir": str(cap_dir),
        "total_files": len(battle_files),
        "exclude_scripts": bool(args.exclude_scripts),
        "tier_counts": {k: dict(v) for k, v in tier_counts.items()},
        "trash_reasons": dict(trash_reason_counts.most_common()),
        "script_reasons": dict(script_reason_counts.most_common()),
        "top_oov_enemy_pets": top_oov,
        "battles": curated_entries,
    }
    rep_out = out_dir / "curation_report.json"
    rep_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"[curate] Report -> {rep_out} | Overall tiers={dict(tier_counts['all'])} | "
        f"script_reasons={dict(script_reason_counts)} | trash={dict(trash_reason_counts)}",
        flush=True,
    )


if __name__ == "__main__":
    main()
