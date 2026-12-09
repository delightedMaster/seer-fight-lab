"""Analyze Chongju (重聚巅峰) replay text logs to extract per-pet script rules and sample convergence.

Reads GB18030/UTF-8 battle records from `SEER_PEAK_RECORDS_DIR` (filtering out `[0]` PVE runs
by default), aligns turn-by-turn actions (skills, items, voluntary switches, and KO forced switches), profiles
state-conditioned decision patterns for both sides, and tracks whether enough valid PVP battles have been
observed for script logic and win-rate estimation to converge.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime
import json
import os
from pathlib import Path
import re
from typing import Any


DEFAULT_RECORD_DIR = Path(os.environ.get("SEER_PEAK_RECORDS_DIR", "seer_cfg/user/巅峰记录"))

CONTROL_STATUSES = frozenset({
    "害怕", "麻痹", "睡眠", "疲惫", "冰封", "冻伤", "烧伤", "中毒", "寄生",
    "流血", "混乱", "石化", "失明", "沉默", "挑衅", "束缚", "禁疗", "无法行动",
    "免疫",  # matched carefully via exact token name
})
PURE_DISABLE_STATUSES = frozenset({"害怕", "麻痹", "睡眠", "疲惫", "冰封", "石化", "混乱", "束缚"})

RE_OPPONENT_HEADER = re.compile(r"^\[(\d+)\]$")
RE_FILENAME_TS = re.compile(r"(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2})时(\d{1,2})分(\d{1,2})秒")
RE_TURN_SKILL = re.compile(r"^【回合(\d+)】(.+?)\s+使用(.+)$")
RE_TURN_NONE = re.compile(r"^【回合(\d+)】(.+?)没有出招$")
RE_RESULT = re.compile(r"^【(胜利|失败)(\d+)】\s*总回合[:：](\d+)$")
RE_DAMAGE = re.compile(r"造成(\d+)伤害")
RE_TRUE_DAMAGE = re.compile(r"真伤(\d+)")
RE_HEAL = re.compile(r"恢复(\d+)")
RE_HP = re.compile(r"剩余(\d+)/(\d+)")
RE_STATUS_TOKEN = re.compile(r"^([^\d\s【】]+?)(\d+)$")


@dataclass
class TurnRecord:
    turn: int
    pet: str
    field_turn: int
    action_kind: str  # "skill" | "item" | "switch" | "none"
    action_name: str  # skill name, item name, switched-to pet name, or "未出招"
    entered_via: str | None = None  # "lead" | "ko_switch" | "voluntary_switch" | None
    switched_from: str | None = None
    damage: int = 0
    true_damage: int = 0
    heal: int = 0
    crit: bool = False
    died: bool = False
    hp: int | None = None
    max_hp: int | None = None
    statuses: list[list[Any]] = field(default_factory=list)  # [[name, turns], ...]


@dataclass
class ParsedBattle:
    file_path: str
    file_name: str
    timestamp: float
    opponent_id: str
    is_pve: bool
    result: str  # "win" | "loss" | "unknown"
    total_turns: int
    opponent_carried: list[str]
    self_banned: list[str]
    enemy_banned: list[str]
    self_lead: str
    enemy_lead: str
    self_turns: list[TurnRecord]
    enemy_turns: list[TurnRecord]
    ko_switches: dict[str, list[dict[str, Any]]]  # side -> [{"turn": T, "from": A, "to": B}, ...]


def _read_text_auto(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("gb18030", "utf-8-sig", "utf-8"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("gb18030", errors="replace")


def _split_csv_names(raw: str) -> list[str]:
    return [x.strip() for x in raw.split(",") if x.strip() and x.strip() != "0"]


def _parse_timestamp(path: Path) -> float:
    m = RE_FILENAME_TS.search(path.name)
    if m:
        y, mo, d, h, mi, s = (int(g) for g in m.groups())
        try:
            return datetime(y, mo, d, h, mi, s).timestamp()
        except ValueError:
            pass
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def _parse_detail_line(line: str) -> dict[str, Any]:
    """Parse indented turn outcome line (` 造成X伤害... 剩余A/B 状态N`)."""
    stripped = line.strip()
    damage = int(m.group(1)) if (m := RE_DAMAGE.search(stripped)) else 0
    true_damage = int(m.group(1)) if (m := RE_TRUE_DAMAGE.search(stripped)) else 0
    heal = int(m.group(1)) if (m := RE_HEAL.search(stripped)) else 0
    crit = "【暴击】" in stripped
    died = "【死亡】" in stripped
    hp, max_hp = None, None
    if m := RE_HP.search(stripped):
        hp, max_hp = int(m.group(1)), int(m.group(2))

    # Trailing space-separated status tokens appear after comma-clauses.
    tail = stripped.split("，")[-1]
    tail = re.sub(r"造成\d+伤害|真伤\d+|恢复\d+|剩余\d+/\d+|【[^】]+】", " ", tail)
    statuses: list[list[Any]] = []
    for tok in tail.split():
        if sm := RE_STATUS_TOKEN.match(tok):
            statuses.append([sm.group(1), int(sm.group(2))])
    return {
        "damage": damage,
        "true_damage": true_damage,
        "heal": heal,
        "crit": crit,
        "died": died,
        "hp": hp,
        "max_hp": max_hp,
        "statuses": statuses,
    }


def _parse_side_section(lines: list[str], initial_pet: str) -> tuple[list[TurnRecord], list[dict[str, Any]], str, int]:
    """Parse `我方出招=` or `对方出招=` block into TurnRecord timeline."""
    turns: list[TurnRecord] = []
    ko_switches: list[dict[str, Any]] = []
    section_result = "unknown"
    section_total_turns = 0

    current_pet = initial_pet
    field_turn = 0
    pending_item: str | None = None
    pending_switch_to: str | None = None
    pending_switch_from: str | None = None
    pending_ko_switch: bool = False
    last_turn_died = False
    last_turn_num = 0

    for raw in lines:
        line = raw.rstrip("\r\n")
        s = line.strip()
        if not s:
            continue
        if s.startswith("BOSS特性"):
            continue
        if rm := RE_RESULT.match(s):
            section_result = "win" if rm.group(1) == "胜利" else "loss"
            section_total_turns = int(rm.group(3))
            continue
        if s.startswith("使用道具 "):
            pending_item = s[len("使用道具 "):].strip()
            continue
        if s.startswith("切换精灵 "):
            new_pet = s[len("切换精灵 "):].strip()
            if last_turn_died:
                ko_switches.append({"turn": last_turn_num, "from": current_pet, "to": new_pet})
                pending_switch_from = current_pet
                current_pet = new_pet
                field_turn = 0
                pending_ko_switch = True
                last_turn_died = False
            else:
                pending_switch_from = current_pet
                pending_switch_to = new_pet
            continue

        m_skill = RE_TURN_SKILL.match(s)
        m_none = None if m_skill else RE_TURN_NONE.match(s)
        if m_skill or m_none:
            if m_skill:
                t_num = int(m_skill.group(1))
                pet = m_skill.group(2).strip()
                skill = m_skill.group(3).strip()
                action_kind, action_name = "skill", skill
            else:
                assert m_none is not None
                t_num = int(m_none.group(1))
                pet = m_none.group(2).strip()
                if pending_switch_to:
                    action_kind, action_name = "switch", pending_switch_to
                elif pending_item:
                    action_kind, action_name = "item", pending_item
                else:
                    action_kind, action_name = "none", "未出招"

            entered_via: str | None = None
            switched_from: str | None = None
            if len(turns) == 0:
                entered_via = "lead"
            if pending_ko_switch:
                entered_via = "ko_switch"
                switched_from = pending_switch_from
                field_turn = 1
            elif pending_switch_to:
                entered_via = "voluntary_switch"
                switched_from = pending_switch_from
                current_pet = pending_switch_to
                field_turn = 1
            else:
                if pet != current_pet:
                    current_pet = pet
                    field_turn = 1
                else:
                    field_turn += 1

            # Clear pending flags once attached to turn T.
            pending_item = None
            pending_switch_to = None
            pending_switch_from = None
            pending_ko_switch = False
            last_turn_died = False
            last_turn_num = t_num

            turns.append(TurnRecord(
                turn=t_num,
                pet=pet,
                field_turn=field_turn,
                action_kind=action_kind,
                action_name=action_name,
                entered_via=entered_via,
                switched_from=switched_from,
            ))
            continue

        # Outcome line follows immediately after `【回合T】...`.
        if raw.startswith(" ") and turns:
            detail = _parse_detail_line(raw)
            cur = turns[-1]
            cur.damage = detail["damage"]
            cur.true_damage = detail["true_damage"]
            cur.heal = detail["heal"]
            cur.crit = detail["crit"]
            cur.died = detail["died"]
            cur.hp = detail["hp"]
            cur.max_hp = detail["max_hp"]
            cur.statuses = detail["statuses"]
            last_turn_died = detail["died"]

    return turns, ko_switches, section_result, section_total_turns


def parse_chongju_file(path: Path) -> ParsedBattle | None:
    """Parse one Chongju `巅峰记录` txt file. Returns None if unrecognized."""
    text = _read_text_auto(path)
    lines = text.splitlines()
    if not lines:
        return None
    hm = RE_OPPONENT_HEADER.match(lines[0].strip())
    if not hm:
        return None

    opponent_id = hm.group(1)
    is_pve = opponent_id == "0"
    opponent_carried: list[str] = []
    self_banned: list[str] = []
    enemy_banned: list[str] = []
    self_lead = ""
    enemy_lead = ""
    self_start_idx = -1
    enemy_start_idx = -1

    for idx, raw in enumerate(lines[1:], start=1):
        s = raw.strip()
        if s.startswith("对方携带="):
            opponent_carried = _split_csv_names(s.split("=", 1)[1])
        elif s.startswith("我方被ban="):
            self_banned = _split_csv_names(s.split("=", 1)[1])
        elif s.startswith("对方被ban="):
            enemy_banned = _split_csv_names(s.split("=", 1)[1])
        elif s.startswith("我方出招=") and self_start_idx < 0:
            val = s.split("=", 1)[1].strip()
            self_lead = val[:-2] if val.endswith("登场") else val
            self_start_idx = idx + 1
        elif s.startswith("对方出招=") and enemy_start_idx < 0:
            val = s.split("=", 1)[1].strip()
            enemy_lead = val[:-2] if val.endswith("登场") else val
            enemy_start_idx = idx + 1

    if self_start_idx < 0:
        return None

    self_end_idx = (enemy_start_idx - 1) if enemy_start_idx > self_start_idx else len(lines)
    self_lines = lines[self_start_idx:self_end_idx]
    enemy_lines = lines[enemy_start_idx:] if enemy_start_idx >= 0 else []

    self_turns, self_ko, self_res, self_n = _parse_side_section(self_lines, self_lead)
    enemy_turns, enemy_ko, _enemy_res, enemy_n = _parse_side_section(enemy_lines, enemy_lead)

    if is_pve or any("BOSS特性" in ln for ln in enemy_lines):
        is_pve = True

    total_turns = max(self_n, enemy_n, len(self_turns), len(enemy_turns))
    return ParsedBattle(
        file_path=str(path),
        file_name=path.name,
        timestamp=_parse_timestamp(path),
        opponent_id=opponent_id,
        is_pve=is_pve,
        result=self_res,
        total_turns=total_turns,
        opponent_carried=opponent_carried,
        self_banned=self_banned,
        enemy_banned=enemy_banned,
        self_lead=self_lead,
        enemy_lead=enemy_lead,
        self_turns=self_turns,
        enemy_turns=enemy_turns,
        ko_switches={"self": self_ko, "enemy": enemy_ko},
    )


def load_chongju_directory(
    record_dir: Path,
    include_pve: bool = False,
    min_turns: int = 1,
) -> tuple[list[ParsedBattle], dict[str, int]]:
    """Load and chronologically sort Chongju replay files from `record_dir`."""
    stats = {"total_files": 0, "unparsed": 0, "pve_skipped": 0, "short_skipped": 0, "valid_pvp": 0}
    battles: list[ParsedBattle] = []
    if not record_dir.exists():
        return battles, stats

    for path in sorted(record_dir.glob("*.txt")):
        stats["total_files"] += 1
        b = parse_chongju_file(path)
        if b is None:
            stats["unparsed"] += 1
            continue
        if b.is_pve and not include_pve:
            stats["pve_skipped"] += 1
            continue
        if b.total_turns < min_turns:
            stats["short_skipped"] += 1
            continue
        battles.append(b)

    battles.sort(key=lambda x: (x.timestamp, x.file_name))
    stats["valid_pvp"] = len(battles)
    return battles, stats


def _hp_bucket(hp: int | None, max_hp: int | None) -> str:
    if hp is None or not max_hp:
        return "hp_unk"
    ratio = hp / max_hp
    if ratio <= 0.35:
        return "hp<=35%"
    if ratio <= 0.70:
        return "hp35-70%"
    return "hp>70%"


def _action_label(t: TurnRecord) -> str:
    if t.action_kind == "skill":
        return f"技:{t.action_name}"
    if t.action_kind == "item":
        return f"药:{t.action_name}"
    if t.action_kind == "switch":
        return f"切->{t.action_name}"
    return "未出招(被控/被先手击杀)"


def _format_counter(counter: Counter[str], total: int, limit: int = 4) -> list[dict[str, Any]]:
    out = []
    for k, v in counter.most_common(limit):
        out.append({"action": k, "count": v, "pct": round(100.0 * v / max(1, total), 1)})
    return out


def analyze_battles(battles: list[ParsedBattle], side_filter: str = "both") -> dict[str, Any]:
    """Extract per-pet rules, switch graphs, BP stats, and sample-convergence metrics."""
    sides = ("self", "enemy") if side_filter == "both" else (side_filter,)

    bp_stats = {
        "wins": sum(1 for b in battles if b.result == "win"),
        "losses": sum(1 for b in battles if b.result == "loss"),
        "avg_turns": round(sum(b.total_turns for b in battles) / max(1, len(battles)), 1),
        "unique_opponents": len({b.opponent_id for b in battles}),
        "enemy_banned_counts": Counter(),
        "self_banned_counts": Counter(),
        "self_leads": Counter(),
        "enemy_leads": Counter(),
        "enemy_carried_counts": Counter(),
    }

    pet_data: dict[tuple[str, str], dict[str, Any]] = defaultdict(lambda: {
        "games": set(),
        "wins": set(),
        "turns": 0,
        "leads": 0,
        "deaths": 0,
        "actions": Counter(),
        "opening_actions": Counter(),
        "prev_transitions": defaultdict(Counter),  # prev_action -> next_action
        "cond_rules": defaultdict(Counter),        # condition_str -> action
        "status_actions": defaultdict(Counter),    # status_name -> action
        "vs_enemy_actions": defaultdict(Counter),  # opp_pet -> action
        "switch_out": defaultdict(Counter),        # to_pet -> trigger_reason Counter
        "ko_switch_out": Counter(),
        "rule_keys_by_game": [],                   # [(game_idx, rule_key)]
    })

    seen_rules_global: dict[str, set[tuple[str, str, str]]] = {s: set() for s in sides}
    discovery_curve: list[dict[str, Any]] = []

    for g_idx, b in enumerate(battles):
        if b.self_lead:
            bp_stats["self_leads"][b.self_lead] += 1
        if b.enemy_lead:
            bp_stats["enemy_leads"][b.enemy_lead] += 1
        for p in b.enemy_banned:
            bp_stats["enemy_banned_counts"][p] += 1
        for p in b.self_banned:
            bp_stats["self_banned_counts"][p] += 1
        for p in b.opponent_carried:
            bp_stats["enemy_carried_counts"][p] += 1

        new_rules_this_game = 0
        opp_by_turn = {
            "self": {t.turn: t.pet for t in b.enemy_turns},
            "enemy": {t.turn: t.pet for t in b.self_turns},
        }

        for side in sides:
            seq = b.self_turns if side == "self" else b.enemy_turns
            side_won = (b.result == "win") if side == "self" else (b.result == "loss")

            # Track pre-turn state of the active pet before turn T executes.
            prev_pet: str | None = None
            prev_action: str | None = None
            prev_hp_bucket: str = "hp_unk"
            prev_statuses: list[str] = []

            for ko in b.ko_switches.get(side, []):
                pet_data[(side, ko["from"])]["ko_switch_out"][ko["to"]] += 1

            for t in seq:
                # For a voluntary switch logged on turn T, the deciding pet is `switched_from`.
                actor_pet = t.switched_from if (t.action_kind == "switch" and t.switched_from) else t.pet
                rec = pet_data[(side, actor_pet)]
                rec["games"].add(b.file_name)
                if side_won:
                    rec["wins"].add(b.file_name)
                rec["turns"] += 1
                if t.entered_via == "lead" and t.turn == 1:
                    rec["leads"] += 1
                if t.died:
                    rec["deaths"] += 1

                act = _action_label(t)
                rec["actions"][act] += 1

                # Reset pre-turn memory if a different pet was forced in on KO.
                if prev_pet != actor_pet:
                    prev_action = "登场首回合"
                    prev_hp_bucket = "hp>70%" if side == "self" else "hp_unk"
                    prev_statuses = []

                if prev_action == "登场首回合":
                    rec["opening_actions"][act] += 1

                opp_pet = opp_by_turn[side].get(t.turn, "?")
                rec["vs_enemy_actions"][opp_pet][act] += 1

                if prev_action and prev_action != "登场首回合":
                    rec["prev_transitions"][prev_action][act] += 1

                for st_name in prev_statuses:
                    rec["status_actions"][st_name][act] += 1

                # Build compact condition bucket for rule convergence & extraction.
                disable_tag = next((s for s in prev_statuses if s in PURE_DISABLE_STATUSES), None)
                cond_parts = [f"prev={prev_action or '登场'}"]
                if disable_tag:
                    cond_parts.append(f"控={disable_tag}")
                elif prev_statuses:
                    cond_parts.append(f"态={prev_statuses[0]}")
                if side == "self" and prev_hp_bucket != "hp_unk":
                    cond_parts.append(prev_hp_bucket)
                cond_key = " | ".join(cond_parts)
                rec["cond_rules"][cond_key][act] += 1

                r_tuple = (actor_pet, cond_key, act)
                if r_tuple not in seen_rules_global[side]:
                    seen_rules_global[side].add(r_tuple)
                    new_rules_this_game += 1
                    rec["rule_keys_by_game"].append(g_idx)

                if t.action_kind == "switch":
                    reason = "+".join(prev_statuses[:2]) if prev_statuses else f"vs:{opp_pet}"
                    rec["switch_out"][t.action_name][reason] += 1

                # Advance post-turn state for next turn.
                if t.action_kind == "switch" or t.died:
                    prev_pet = None
                    prev_action = None
                    prev_hp_bucket = "hp_unk"
                    prev_statuses = []
                else:
                    prev_pet = t.pet
                    prev_action = act
                    prev_hp_bucket = _hp_bucket(t.hp, t.max_hp)
                    prev_statuses = [st[0] for st in t.statuses]

        discovery_curve.append({
            "game_index": g_idx + 1,
            "file_name": b.file_name,
            "opponent_id": b.opponent_id,
            "turns": b.total_turns,
            "result": b.result,
            "new_rules": new_rules_this_game,
            "cum_rules": sum(len(v) for v in seen_rules_global.values()),
        })

    # Format per-pet summary.
    pet_profiles: list[dict[str, Any]] = []
    n_games = len(battles)
    recent_cutoff = max(0, n_games - 5)

    for (side, pet_name), rec in sorted(
        pet_data.items(),
        key=lambda kv: (0 if kv[0][0] == "self" else 1, -kv[1]["turns"], -len(kv[1]["games"])),
    ):
        g_cnt = len(rec["games"])
        t_cnt = rec["turns"]
        recent_new = sum(1 for gi in rec["rule_keys_by_game"] if gi >= recent_cutoff)
        converged = (t_cnt >= 15 and g_cnt >= 3 and recent_new == 0)

        top_rules = []
        for cond, act_counter in sorted(
            rec["cond_rules"].items(),
            key=lambda kv: -sum(kv[1].values()),
        )[:8]:
            tot = sum(act_counter.values())
            best_act, best_cnt = act_counter.most_common(1)[0]
            top_rules.append({
                "condition": cond,
                "best_action": best_act,
                "count": best_cnt,
                "total": tot,
                "confidence_pct": round(100.0 * best_cnt / max(1, tot), 1),
            })

        pet_profiles.append({
            "side": side,
            "pet": pet_name,
            "games": g_cnt,
            "win_rate_pct": round(100.0 * len(rec["wins"]) / max(1, g_cnt), 1),
            "turns": t_cnt,
            "leads": rec["leads"],
            "deaths": rec["deaths"],
            "converged": converged,
            "recent_5g_new_rules": recent_new,
            "top_actions": _format_counter(rec["actions"], t_cnt, limit=5),
            "opening": _format_counter(rec["opening_actions"], sum(rec["opening_actions"].values()), limit=3),
            "top_rules": top_rules,
            "voluntary_switches": {
                to_p: dict(reasons.most_common(3))
                for to_p, reasons in rec["switch_out"].items()
            },
            "ko_switches": dict(rec["ko_switch_out"].most_common(4)),
        })

    self_profiles = [p for p in pet_profiles if p["side"] == "self"]
    self_converged = sum(1 for p in self_profiles if p["converged"])
    convergence_summary = {
        "valid_pvp_battles": n_games,
        "self_pets_seen": len(self_profiles),
        "self_pets_converged": self_converged,
        "recent_5g_new_rules": sum(d["new_rules"] for d in discovery_curve[-5:]),
        "estimated_more_games_for_script": (
            0 if (n_games >= 20 and len(self_profiles) > 0 and self_converged >= min(6, len(self_profiles)) and sum(d["new_rules"] for d in discovery_curve[-5:]) == 0)
            else max(0, 25 - n_games)
        ),
        "estimated_more_games_for_winrate": max(0, 40 - n_games),
    }

    return {
        "bp_and_overview": {
            "valid_pvp_battles": n_games,
            "wins": bp_stats["wins"],
            "losses": bp_stats["losses"],
            "win_rate_pct": round(100.0 * bp_stats["wins"] / max(1, n_games), 1),
            "avg_turns": bp_stats["avg_turns"],
            "unique_opponents": bp_stats["unique_opponents"],
            "self_leads": dict(bp_stats["self_leads"].most_common(8)),
            "enemy_leads": dict(bp_stats["enemy_leads"].most_common(8)),
            "enemy_banned_top": dict(bp_stats["enemy_banned_counts"].most_common(10)),
            "self_banned_top": dict(bp_stats["self_banned_counts"].most_common(10)),
        },
        "convergence": convergence_summary,
        "discovery_curve": discovery_curve,
        "pet_profiles": pet_profiles,
    }


def pair_with_captures(battles: list[ParsedBattle], captures_dir: Path) -> list[dict[str, Any]]:
    """Match Chongju txt replays with `seer-fight-record` `battle_*.json` files by timestamp/turns."""
    json_files = sorted(captures_dir.rglob("battle_*.json")) if captures_dir.exists() else []
    cand: list[dict[str, Any]] = []
    for jf in json_files:
        try:
            data = json.loads(jf.read_text(encoding="utf-8"))
        except Exception:
            continue
        turns = len(data.get("turns") or [])
        ts = jf.stat().st_mtime
        # Prefer timestamp parsed from `battle_seq1_20261208T123216.json` if present.
        if m := re.search(r"(\d{8}T\d{6})", jf.name):
            try:
                ts = datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").timestamp()
            except ValueError:
                pass
        cand.append({"path": str(jf), "turns": turns, "ts": ts})

    matches: list[dict[str, Any]] = []
    for b in battles:
        best = None
        best_dt = 1e9
        for c in cand:
            dt = abs(c["ts"] - b.timestamp)
            if dt <= 180 and abs(c["turns"] - b.total_turns) <= 2 and dt < best_dt:
                best = c
                best_dt = dt
        matches.append({
            "chongju_file": b.file_name,
            "matched_capture_json": best["path"] if best else None,
            "time_diff_sec": round(best_dt, 1) if best else None,
        })
    return matches


def format_report(summary: dict[str, Any], load_stats: dict[str, int], top_pets: int = 12) -> str:
    """Render concise Chinese terminal report."""
    lines: list[str] = []
    ov = summary["bp_and_overview"]
    cv = summary["convergence"]
    lines.append(
        f"=== 重聚巅峰复盘分析 ===\n"
        f"扫描文件: {load_stats['total_files']} | 跳过PVE([0]): {load_stats['pve_skipped']} | "
        f"跳过过短: {load_stats['short_skipped']} | 有效PVP: {ov['valid_pvp_battles']} 局"
    )
    if ov["valid_pvp_battles"] == 0:
        lines.append("暂无有效 PVP 对局，请先关闭/过滤挂机 PVE 后再试。")
        return "\n".join(lines)

    lines.append(
        f"战绩: {ov['wins']}胜 {ov['losses']}负 (胜率 {ov['win_rate_pct']}%) | "
        f"平均回合: {ov['avg_turns']} | 独立对手: {ov['unique_opponents']} 人"
    )
    lines.append(
        f"收敛评估: 我方已见精灵 {cv['self_pets_seen']} 只, 已收敛 {cv['self_pets_converged']} 只 | "
        f"近5局新发现规则: {cv['recent_5g_new_rules']} 条 | "
        f"建议再打: 摸清脚本约 +{cv['estimated_more_games_for_script']} 局 / 稳健估胜率约 +{cv['estimated_more_games_for_winrate']} 局"
    )
    if ov["enemy_banned_top"]:
        ban_str = ", ".join(f"{k}×{v}" for k, v in list(ov["enemy_banned_top"].items())[:6])
        lines.append(f"对方被ban统计: {ban_str}")
    if ov["self_leads"]:
        lead_str = ", ".join(f"{k}×{v}" for k, v in list(ov["self_leads"].items())[:6])
        lines.append(f"我方常见首发: {lead_str}")

    for side_tag, title in (("self", "我方精灵出招规律"), ("enemy", "对手精灵出招统计")):
        sub = [p for p in summary["pet_profiles"] if p["side"] == side_tag][:top_pets]
        if not sub:
            continue
        lines.append(f"\n--- {title} ---")
        for p in sub:
            status_flag = "已收敛" if p["converged"] else "样本不足"
            lines.append(
                f"[{p['pet']}] {p['games']}局/{p['turns']}回合 | 胜率{p['win_rate_pct']}% | "
                f"首发{p['leads']} 阵亡{p['deaths']} | {status_flag}"
            )
            if p["opening"]:
                op_str = " / ".join(f"{x['action']}({x['pct']}%)" for x in p["opening"])
                lines.append(f"  起手: {op_str}")
            act_str = " / ".join(f"{x['action']}({x['count']})" for x in p["top_actions"])
            lines.append(f"  高频动作: {act_str}")
            for r in p["top_rules"][:4]:
                lines.append(
                    f"  条件[{r['condition']}] -> {r['best_action']} "
                    f"({r['count']}/{r['total']}, {r['confidence_pct']}%)"
                )
            if p["voluntary_switches"]:
                sw_str = "; ".join(f"切{k}{v}" for k, v in p["voluntary_switches"].items())
                lines.append(f"  主动换人: {sw_str}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Analyze Chongju (重聚巅峰) replay logs.")
    parser.add_argument("--dir", type=Path, default=DEFAULT_RECORD_DIR, help="Path to 巅峰记录 directory")
    parser.add_argument("--side", choices=("self", "enemy", "both"), default="both")
    parser.add_argument("--include-pve", action="store_true", help="Include [0] PVE logs")
    parser.add_argument("--min-turns", type=int, default=1, help="Minimum turns for a battle to count")
    parser.add_argument("--top-pets", type=int, default=12, help="Max pets to print per side")
    parser.add_argument("--captures-dir", type=Path, default=None, help="Optional seer-fight-record captures root")
    parser.add_argument("--out-json", type=Path, default=None, help="Write structured JSON report + parsed battles")
    args = parser.parse_args(argv)

    battles, load_stats = load_chongju_directory(
        args.dir, include_pve=args.include_pve, min_turns=args.min_turns
    )
    summary = analyze_battles(battles, side_filter=args.side)
    if args.captures_dir is not None:
        summary["capture_matches"] = pair_with_captures(battles, args.captures_dir)

    print(format_report(summary, load_stats, top_pets=args.top_pets))

    if args.out_json is not None:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "load_stats": load_stats,
            "summary": summary,
            "battles": [asdict(b) for b in battles],
        }
        args.out_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n已导出结构化数据: {args.out_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
