"""Deep per-pet / per-matchup statistics for Chongju (重聚巅峰) replay exports.

Reads the structured JSON produced by `analyze_chongju_records.py --out-json`
and derives appearance, win-rate, lead, ban, potion-loop, and damage metrics
for both sides. Writes a JSON report next to the input by default.

Example:
    python rl/chongju_deep_stats.py --in rl/chongju_analysis_2026-12-08.json \
        --out rl/chongju_deep_stats_2026-12-08.json
"""
from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any


def _pct(a: int | float, b: int | float) -> float:
    return round(100.0 * a / max(1, b), 1)


def _battles(payload: dict[str, Any]) -> list[dict[str, Any]]:
    return payload.get("battles") or payload.get("summary", {}).get("battles") or []


def _side_pets(b: dict[str, Any], side: str) -> set[str]:
    turns = b[f"{side}_turns"]
    pets = {t["pet"] for t in turns}
    for t in turns:
        if t.get("action_kind") == "switch" and t.get("switched_from"):
            pets.add(t["switched_from"])
    return pets


def _pet_rows(battles: list[dict[str, Any]], side: str) -> dict[str, dict[str, Any]]:
    rows: dict[str, dict[str, Any]] = defaultdict(lambda: {
        "games": 0, "wins": 0, "leads": 0, "turns": 0, "deaths": 0,
        "skills": 0, "skill_damage": 0, "potions": 0, "no_action": 0,
        "switches": 0, "crits": 0, "status_disable_turns": 0,
    })
    for b in battles:
        # For our side `wins` = our wins; for the enemy side it = the opponent's wins.
        win = (b["result"] == "win") if side == "self" else (b["result"] == "loss")
        for name in _side_pets(b, side):
            rows[name]["games"] += 1
            rows[name]["wins"] += int(win)
        for t in b[f"{side}_turns"]:
            r = rows[t["pet"]]
            r["turns"] += 1
            r["deaths"] += int(t.get("died") or False)
            r["crits"] += int(t.get("crit") or False)
            r["leads"] += int(t.get("entered_via") == "lead" and t.get("turn") == 1)
            kind = t.get("action_kind")
            if kind == "skill":
                r["skills"] += 1
                r["skill_damage"] += int(t.get("damage") or 0) + int(t.get("true_damage") or 0)
            elif kind == "item":
                r["potions"] += 1
            elif kind == "switch":
                r["switches"] += 1
            elif kind == "none":
                r["no_action"] += 1
            if any(st[0] in {"麻痹", "害怕", "睡眠", "疲惫", "冰封", "石化", "混乱", "束缚"} for st in t.get("statuses") or []):
                r["status_disable_turns"] += 1
    out = {}
    for name, r in rows.items():
        out[name] = {
            **r,
            "win_rate_pct": _pct(r["wins"], r["games"]),
            "potion_rate_pct": _pct(r["potions"], r["turns"]),
            "no_action_rate_pct": _pct(r["no_action"], r["turns"]),
            "dmg_per_skill": round(r["skill_damage"] / max(1, r["skills"]), 1),
        }
    return out


def _max_potion_streak(turns: list[dict[str, Any]]) -> dict[str, int]:
    streak: Counter[str] = Counter()
    best: Counter[str] = Counter()
    prev_pet = None
    for t in turns:
        if t.get("action_kind") == "item":
            streak[t["pet"]] += 1
            best[t["pet"]] = max(best[t["pet"]], streak[t["pet"]])
        else:
            streak[t["pet"]] = 0
        prev_pet = t["pet"]
    return dict(best)


def analyze(payload: dict[str, Any]) -> dict[str, Any]:
    battles = _battles(payload)
    wins = [b for b in battles if b["result"] == "win"]
    losses = [b for b in battles if b["result"] == "loss"]

    def aggregate(bs: list[dict[str, Any]]) -> dict[str, Any]:
        turns = sum(b["total_turns"] for b in bs)
        self_dmg = sum(sum(t["damage"] + t["true_damage"] for t in b["self_turns"]) for b in bs)
        enemy_dmg = sum(sum(t["damage"] + t["true_damage"] for t in b["enemy_turns"]) for b in bs)
        return {
            "battles": len(bs),
            "turns": turns,
            "avg_turns": round(turns / max(1, len(bs)), 1),
            "self_damage": self_dmg,
            "enemy_damage": enemy_dmg,
            "self_dmg_per_turn": round(self_dmg / max(1, turns), 1),
            "enemy_dmg_per_turn": round(enemy_dmg / max(1, turns), 1),
            "self_potions": sum(sum(1 for t in b["self_turns"] if t["action_kind"] == "item") for b in bs),
            "enemy_potions": sum(sum(1 for t in b["enemy_turns"] if t["action_kind"] == "item") for b in bs),
            "self_no_action": sum(sum(1 for t in b["self_turns"] if t["action_kind"] == "none") for b in bs),
            "enemy_no_action": sum(sum(1 for t in b["enemy_turns"] if t["action_kind"] == "none") for b in bs),
            "self_deaths": sum(sum(1 for t in b["self_turns"] if t["died"]) for b in bs),
            "enemy_deaths": sum(sum(1 for t in b["enemy_turns"] if t["died"]) for b in bs),
            "self_crits": sum(sum(1 for t in b["self_turns"] if t["crit"]) for b in bs),
            "enemy_crits": sum(sum(1 for t in b["enemy_turns"] if t["crit"]) for b in bs),
        }

    self_pets = _pet_rows(battles, "self")
    enemy_pets = _pet_rows(battles, "enemy")

    # Opponent win rate is the metric for enemy pets (how often the opponent wins when it appears).
    for name, r in enemy_pets.items():
        r["opponent_win_rate_pct"] = r["win_rate_pct"]

    comps: Counter[tuple[str, ...]] = Counter()
    for b in battles:
        comps[tuple(sorted(_side_pets(b, "self")))] += 1

    lead_matchups: dict[str, dict[str, Any]] = {}
    for b in battles:
        key = f"{b['self_lead']} vs {b['enemy_lead']}"
        m = lead_matchups.setdefault(key, {"games": 0, "wins": 0})
        m["games"] += 1
        m["wins"] += int(b["result"] == "win")
    for m in lead_matchups.values():
        m["win_rate_pct"] = _pct(m["wins"], m["games"])

    self_bans: Counter[str] = Counter()
    enemy_bans: Counter[str] = Counter()
    carried: Counter[str] = Counter()
    for b in battles:
        self_bans.update(b.get("self_banned") or [])
        enemy_bans.update(b.get("enemy_banned") or [])
        carried.update(b.get("opponent_carried") or [])

    mirror = [b for b in battles if b["self_lead"] == b["enemy_lead"] == "圣光格劳瑞"]
    mirror_t1 = Counter()
    for b in mirror:
        st = next((t for t in b["self_turns"] if t["turn"] == 1), None)
        et = next((t for t in b["enemy_turns"] if t["turn"] == 1), None)
        mirror_t1[(st["action_name"] if st else "?", et["action_name"] if et else "?")] += 1

    potion_streaks: Counter[str] = Counter()
    potion_streak_battles: Counter[str] = Counter()
    for b in battles:
        for name, n in _max_potion_streak(b["self_turns"]).items():
            potion_streaks[name] = max(potion_streaks[name], n)
            if n >= 3:
                potion_streak_battles[name] += 1

    return {
        "overview": {
            "valid_pvp_battles": len(battles),
            "wins": len(wins),
            "losses": len(losses),
            "win_rate_pct": _pct(len(wins), len(battles)),
        },
        "win_loss_aggregate": {"wins": aggregate(wins), "losses": aggregate(losses)},
        "self_pets": dict(sorted(self_pets.items(), key=lambda kv: (-kv[1]["games"], -kv[1]["turns"]))),
        "enemy_pets": dict(sorted(enemy_pets.items(), key=lambda kv: (-kv[1]["games"], -kv[1]["turns"]))),
        "self_team_comps": [
            {"pets": list(comp), "games": n} for comp, n in comps.most_common()
        ],
        "lead_matchups": dict(sorted(lead_matchups.items(), key=lambda kv: -kv[1]["games"])),
        "bans": {
            "our_bans_on_enemy": dict(enemy_bans.most_common()),
            "enemy_bans_on_us": dict(self_bans.most_common()),
            "enemy_carried_counts": dict(carried.most_common(30)),
        },
        "mirror_lead_4004": {
            "games": len(mirror),
            "wins": sum(1 for b in mirror if b["result"] == "win"),
            "turn1_pairs": [{"self": k[0], "enemy": k[1], "games": n} for k, n in mirror_t1.most_common()],
        },
        "potion_loops": {
            "max_consecutive_potions": dict(potion_streaks.most_common()),
            "battles_with_3plus_streak": dict(potion_streak_battles.most_common()),
        },
    }


def format_report(r: dict[str, Any]) -> str:
    ov = r["overview"]
    lines = [
        f"有效PVP {ov['valid_pvp_battles']} 局: {ov['wins']}胜 {ov['losses']}负 ({ov['win_rate_pct']}%)",
    ]
    for tag, key in (("胜局", "wins"), ("负局", "losses")):
        a = r["win_loss_aggregate"][key]
        lines.append(
            f"{tag}: {a['battles']}局/{a['turns']}回合 | 我方伤害/回合 {a['self_dmg_per_turn']} vs 敌方 {a['enemy_dmg_per_turn']} | "
            f"药 {a['self_potions']} vs {a['enemy_potions']} | 未出招 {a['self_no_action']} vs {a['enemy_no_action']} | "
            f"阵亡 {a['self_deaths']} vs {a['enemy_deaths']} | 暴击 {a['self_crits']} vs {a['enemy_crits']}"
        )
    lines.append("\n我方精灵 (按出场):")
    for name, p in list(r["self_pets"].items())[:14]:
        lines.append(
            f"  {name}: {p['games']}局 胜率{p['win_rate_pct']}% 首发{p['leads']} 回合{p['turns']} "
            f"阵亡{p['deaths']} 药率{p['potion_rate_pct']}% 未出招{p['no_action_rate_pct']}% "
            f"伤害/技能{p['dmg_per_skill']}"
        )
    lines.append("\n敌方精灵 (对手胜率=其在场时对手赢的比例):")
    for name, p in list(r["enemy_pets"].items())[:16]:
        lines.append(
            f"  {name}: {p['games']}局 对手胜率{p['opponent_win_rate_pct']}% 首发{p['leads']} "
            f"回合{p['turns']} 阵亡{p['deaths']} 药率{p['potion_rate_pct']}% 伤害/技能{p['dmg_per_skill']}"
        )
    lines.append("\n首发对位 Top:")
    for k, m in list(r["lead_matchups"].items())[:10]:
        lines.append(f"  {k}: {m['wins']}/{m['games']} ({m['win_rate_pct']}%)")
    lines.append("\n镜像首发(圣光格劳瑞)回合1:")
    for p in r["mirror_lead_4004"]["turn1_pairs"][:8]:
        lines.append(f"  我={p['self']} / 敌={p['enemy']}: {p['games']}局")
    lines.append("\n连续喝药最长纪录:")
    for k, v in list(r["potion_loops"]["max_consecutive_potions"].items())[:8]:
        lines.append(f"  {k}: 最长{v}连药 (≥3连药的对局 {r['potion_loops']['battles_with_3plus_streak'].get(k,0)})")
    return "\n".join(lines)


def main() -> int:
    p = argparse.ArgumentParser(description="Deep Chongju replay statistics")
    p.add_argument("--in", dest="inp", type=Path, default=Path("rl/chongju_analysis_2026-12-08.json"))
    p.add_argument("--out", type=Path, default=Path("rl/chongju_deep_stats_2026-12-08.json"))
    args = p.parse_args()
    payload = json.loads(args.inp.read_text(encoding="utf-8"))
    report = analyze(payload)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(format_report(report))
    print(f"\n已导出: {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
