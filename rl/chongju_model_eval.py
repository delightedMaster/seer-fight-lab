"""Replay real Chongju (重聚巅峰) battles through `champion_6v6.pt`.

Converts the structured replay export from `analyze_chongju_records.py` into the
`seer-fight-record` battle JSON shape that `rl/translate.mjs` understands, then
scores every decision point with the champion policy: win probability, Top-1/Top-3
action agreement, and where the model strongly disagrees with the bot.

Real replays only contain per-turn active HP/status, so this reconstruction is
approximate: bench HP, PP, shields, signs and equipment suits are unavailable.
Coverage of the checkpoint vocab is reported explicitly because the champion was
trained on a 30-pet roster while live 狂野 games use a much wider pool.

Run from the repo root:
    rl/.venv/Scripts/python.exe rl/chongju_model_eval.py
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
REPO_ROOT = RL_DIR.parent
sys.path.insert(0, str(RL_DIR))

from capture_translator import CaptureTranslator, adapt_obs_batch, load_pt_policy  # noqa: E402

ACTION_SKILL_MAX = 4  # action indices 0..4 are 4 regular moves + fifth
CLIENT_STATUS_NAMES = (
    "麻痹|中毒|烧伤||寄生|冻伤|害怕|疲惫|睡眠|石化|混乱|衰弱|山神守护|易燃|狂暴|冰封|流血|"
    "XX|XX|瘫痪|失明|XX|焚烬|诅咒|烈焰诅咒|致命诅咒|虚弱诅咒|感染|束缚|失神|沉默|臣服|凝滞|"
    "星赐|星哲|超频|沸涌|砥砺|星赎|神游|空定|狂信|雷解|渐冻|魇昧"
).split("|")
STATUS_CLIENT_IDX = {n: i for i, n in enumerate(CLIENT_STATUS_NAMES) if n and n not in ("XX", "")}

CORE_SIX = ["圣光格劳瑞", "不灭地威·萨瑞卡", "圣甲·盖亚", "极渊DS-001", "混沌地王莱茵哈特", "魂帝·天循道"]
EXTRA = ["天启帝君", "圣灵谱尼", "镇世·乔特鲁德"]


def clean_skill(name: str) -> str:
    return re.sub(r"【.*?】", "", name or "").strip()


def _build_pet_pools_from_monsters(monsters: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    def _collect(sources: list[Any]) -> list[int]:
        ids: list[int] = []
        seen: set[int] = set()
        def _walk(node: Any) -> None:
            if isinstance(node, list):
                for item in node:
                    _walk(item)
            elif isinstance(node, dict):
                mid = node.get("ID")
                if isinstance(mid, int) and mid not in seen:
                    seen.add(mid)
                    ids.append(mid)
                for val in node.values():
                    if isinstance(val, (list, dict)):
                        _walk(val)
        for src in sources:
            _walk(src)
        return ids

    pools: dict[str, dict[str, Any]] = {}
    for m in monsters:
        fifth = _collect([m.get("ExtraMoves"), m.get("SpExtraMoves")])
        fifth_set = set(fifth)
        regular = [mid for mid in _collect([m.get("LearnableMoves"), m.get("Move")]) if mid not in fifth_set]
        pools[str(m["ID"])] = {"name": m.get("DefName", ""), "regular": regular, "fifth": fifth}
    return pools


class ReplayConverter:
    def __init__(self, data_root: Path, pools_path: Path | None, meta_top20_path: Path, monster_vocab: set[int]) -> None:
        self.monsters = json.loads((data_root / "monsters.json").read_text(encoding="utf-8"))["data"]["Monsters"]["Monster"]
        self.moves = json.loads((data_root / "moves.json").read_text(encoding="utf-8"))["data"]["MovesTbl"]["Moves"]["Move"]
        if pools_path is not None and pools_path.exists():
            self.pools = json.loads(pools_path.read_text(encoding="utf-8"))
        else:
            self.pools = _build_pet_pools_from_monsters(self.monsters)
        self.meta_by_id = {int(e["id"]): e for e in json.loads(meta_top20_path.read_text(encoding="utf-8"))["monsters"]}
        self.monster_vocab = monster_vocab
        self.mon_type = {m["ID"]: m.get("Type", 1) for m in self.monsters}
        self.mon_hp = {m["ID"]: m.get("HP", 1000) for m in self.monsters}
        self.by_name: dict[str, list[int]] = defaultdict(list)
        for m in self.monsters:
            self.by_name[m["DefName"]].append(m["ID"])
        self.move_by_name: dict[str, list[int]] = defaultdict(list)
        for m in self.moves:
            self.move_by_name[m["Name"]].append(m["ID"])
        self._move_cache: dict[tuple[str, int], int] = {}

    def pet_id(self, name: str) -> int:
        ids = self.by_name.get(name or "")
        if not ids:
            return 0
        inv = [i for i in ids if i in self.monster_vocab]
        return min(inv) if inv else min(ids)

    def move_id(self, name: str, pet_id: int) -> int:
        key = (name, pet_id)
        if key in self._move_cache:
            return self._move_cache[key]
        cleaned = clean_skill(name)
        cands = self.move_by_name.get(cleaned) or []
        if not cands:
            cands = self.move_by_name.get(re.sub(r"-[A-Z]$", "", cleaned)) or []
        pool = self.pools.get(str(pet_id)) or {}
        pool_ids = set(pool.get("regular") or []) | set(pool.get("fifth") or [])
        chosen = next((c for c in cands if c in pool_ids), cands[0] if cands else 0)
        self._move_cache[key] = chosen
        return chosen

    def _observed_moves(self, battles: list[dict[str, Any]], side: str) -> dict[str, list[int]]:
        out: dict[str, list[int]] = defaultdict(list)
        for b in battles:
            for t in b[f"{side}_turns"]:
                if t.get("action_kind") != "skill":
                    continue
                pid = self.pet_id(t["pet"])
                mid = self.move_id(t["action_name"], pid)
                if mid and mid not in out[t["pet"]]:
                    out[t["pet"]].append(mid)
        return out

    def build_moveset(self, pet_name: str, observed: list[int]) -> list[dict[str, int]]:
        pid = self.pet_id(pet_name)
        pool = self.pools.get(str(pid)) or {}
        regular_pool = list(pool.get("regular") or [])
        fifth_pool = list(pool.get("fifth") or [])
        core = list((self.meta_by_id.get(pid) or {}).get("coreMoveIds") or [])
        move_ids: list[int] = []
        for mid in observed + core + list(reversed(regular_pool)) + fifth_pool:
            if mid and mid not in move_ids:
                move_ids.append(mid)
            if len(move_ids) >= 5:
                break
        if not move_ids:
            move_ids = list(reversed(regular_pool))[:4]
        # Keep a real fifth move last when one is present.
        fifths = [m for m in move_ids if m in set(fifth_pool)]
        if fifths:
            first = fifths[0]
            move_ids = [m for m in move_ids if m != first] + [first]
        move_ids = move_ids[:5]
        return [{"id": mid, "pp": 5} for mid in move_ids]

    def _ordered_pets(self, b: dict[str, Any], side: str) -> list[str]:
        out: list[str] = []
        for t in b[f"{side}_turns"]:
            for name in (t.get("switched_from"), t.get("pet")):
                if name and name not in out:
                    out.append(name)
        return out

    def build_team(self, b: dict[str, Any], side: str, observed_moves: dict[str, list[int]]) -> list[str]:
        appeared = self._ordered_pets(b, side)
        if side == "self":
            team = appeared[:6]
            for name in CORE_SIX + EXTRA:
                if len(team) >= 6:
                    break
                if name not in team:
                    team.append(name)
        else:
            team = appeared[:6]
            avail = [p for p in (b.get("opponent_carried") or []) if p not in (b.get("enemy_banned") or [])]
            for name in avail + CORE_SIX + EXTRA:
                if len(team) >= 6:
                    break
                if name not in team:
                    team.append(name)
        while len(team) < 6:
            team.append(f"未知{len(team) + 1}")
        return team[:6]

    def _hp_history(self, b: dict[str, Any], side: str) -> dict[str, list[tuple[int, int, int]]]:
        hist: dict[str, list[tuple[int, int, int]]] = defaultdict(list)
        for t in b[f"{side}_turns"]:
            if t.get("hp") is not None and t.get("max_hp"):
                hist[t["pet"]].append((int(t["turn"]), int(t["hp"]), int(t["max_hp"])))
        for v in hist.values():
            v.sort()
        return hist

    @staticmethod
    def _hp_near(hist: dict[str, list[tuple[int, int, int]]], name: str, turn: int) -> tuple[int, int]:
        rows = hist.get(name) or []
        later = [r for r in rows if r[0] >= turn]
        if later:
            return later[0][1], later[0][2]
        earlier = [r for r in rows if r[0] <= turn]
        if earlier:
            return earlier[-1][1], earlier[-1][2]
        return 0, 0

    def to_battle(self, b: dict[str, Any], index: int, self_moves: dict[str, list[int]], enemy_moves: dict[str, list[int]]) -> dict[str, Any]:
        self_team = self.build_team(b, "self", self_moves)
        enemy_team = self.build_team(b, "enemy", enemy_moves)
        self_hist = self._hp_history(b, "self")
        enemy_hist = self._hp_history(b, "enemy")

        def pet_obj(name: str, hp_hist: dict[str, list[tuple[int, int, int]]], observed: dict[str, list[int]]) -> dict[str, Any]:
            pid = self.pet_id(name)
            rows = hp_hist.get(name) or []
            max_hp = max((r[2] for r in rows), default=self.mon_hp.get(pid, 1000))
            return {
                "pet_id": pid,
                "name": name,
                "level": 100,
                "hp": max_hp,
                "max_hp": max_hp,
                "skills": self.build_moveset(name, observed.get(name, [])),
                "catch_time": 0,
                "base": {"type": self.mon_type.get(pid, 1)},
            }

        battle = {
            "battle_id": index,
            "players": {
                "player": {"user_id": 0, "nick": "self", "pets": [pet_obj(n, self_hist, self_moves) for n in self_team]},
                "enemy": {"user_id": 0, "nick": "enemy", "pets": [pet_obj(n, enemy_hist, enemy_moves) for n in enemy_team]},
            },
            "events": [{
                "type": "battle_begin",
                "player_pet": self.pet_id(b.get("self_lead") or self_team[0]),
                "enemy_pet": self.pet_id(b.get("enemy_lead") or enemy_team[0]),
            }],
            "turns": [],
            "result": {"winner": "player" if b["result"] == "win" else "enemy"},
        }

        self_by_turn = {int(t["turn"]): t for t in b["self_turns"]}
        enemy_by_turn = {int(t["turn"]): t for t in b["enemy_turns"]}
        for turn in sorted(set(self_by_turn) | set(enemy_by_turn)):
            actions: list[dict[str, Any]] = []
            for side, rec in (("player", self_by_turn.get(turn)), ("enemy", enemy_by_turn.get(turn))):
                if not rec:
                    continue
                kind = rec.get("action_kind")
                if kind == "switch":
                    actions.append({
                        "action_type": "switch",
                        "side": side,
                        "to_pet_id": self.pet_id(rec["action_name"]),
                        "to_catch_time": 0,
                    })
                elif kind == "skill":
                    pid = self.pet_id(rec["pet"])
                    actions.append({
                        "action_type": "skill",
                        "side": side,
                        "skill_id": self.move_id(rec["action_name"], pid),
                        "skill_name": clean_skill(rec["action_name"]),
                        "damage": int(rec.get("damage") or 0) + int(rec.get("true_damage") or 0),
                        "crit": int(bool(rec.get("crit"))),
                        "attacker_pet_id": pid,
                    })
                elif kind == "item":
                    actions.append({
                        "action_type": "item",
                        "side": side,
                        "item_name": rec.get("action_name") or "",
                        "change_hp": 300 if "体力" in (rec.get("action_name") or "") else 0,
                    })
                if rec.get("entered_via") == "ko_switch":
                    actions.insert(0, {
                        "action_type": "switch",
                        "side": side,
                        "to_pet_id": self.pet_id(rec["pet"]),
                        "to_catch_time": 0,
                    })

            hp_snap: dict[str, Any] = {}
            state_snap: dict[str, Any] = {}
            for side, rec in (("player", self_by_turn.get(turn)), ("enemy", enemy_by_turn.get(turn))):
                if not rec:
                    continue
                if rec.get("action_kind") == "switch":
                    name = rec["action_name"]
                    hp, max_hp = self._hp_near(self_hist if side == "player" else enemy_hist, name, turn)
                    if not max_hp:
                        continue
                    hp_snap[side] = {"pet_id": self.pet_id(name), "hp": hp, "max_hp": max_hp}
                else:
                    if rec.get("hp") is None:
                        continue
                    pid = self.pet_id(rec["pet"])
                    max_hp = int(rec.get("max_hp") or 1)
                    hp_snap[side] = {"pet_id": pid, "hp": int(rec["hp"]), "max_hp": max_hp}
                    statuses = []
                    for st_name, st_turns in rec.get("statuses") or []:
                        idx = STATUS_CLIENT_IDX.get(st_name)
                        if idx is not None:
                            statuses.append({"id": idx, "turns": int(st_turns)})
                    if statuses:
                        state_snap[side] = {"hp": int(rec["hp"]), "max_hp": max_hp, "statuses": statuses}
            turn_rec: dict[str, Any] = {"turn": turn, "actions": actions}
            if hp_snap:
                turn_rec["hp"] = hp_snap
            if state_snap:
                turn_rec["state"] = state_snap
            battle["turns"].append(turn_rec)
        return battle


def _action_kind(idx: int | None) -> str:
    if idx is None:
        return "none"
    if idx <= ACTION_SKILL_MAX:
        return "skill"
    if idx in (5, 6):
        return "item"
    return "switch"


def _summ(counter: Counter, total: int) -> dict[str, Any]:
    return {k: {"count": v, "pct": round(100.0 * v / max(1, total), 1)} for k, v in counter.most_common()}


def main() -> int:
    p = argparse.ArgumentParser(description="Score real Chongju replays with champion_6v6.pt")
    p.add_argument("--in", dest="inp", type=Path, default=RL_DIR / "chongju_analysis_2026-12-08.json")
    p.add_argument("--ckpt", type=Path, default=RL_DIR / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt")
    p.add_argument("--out", type=Path, default=RL_DIR / "chongju_model_eval_2026-12-08.json")
    p.add_argument("--battles-out", type=Path, default=RL_DIR / "chongju_battles_2026-12-08")
    p.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    args = p.parse_args()

    payload = json.loads(args.inp.read_text(encoding="utf-8"))
    battles = payload["battles"]
    data_root = REPO_ROOT / "data" / "client-decoded"
    pools_path = RL_DIR / "chongju_pet_pools.json"
    meta_top20_path = REPO_ROOT / "simulator" / "meta-top20.json"

    model, meta = load_pt_policy(args.ckpt, device=args.device)
    cfg = model.config
    monster_vocab = {int(k) for k in (meta.get("monster_vocab") or {})}
    move_vocab = {int(k) for k in (meta.get("move_vocab") or {})}
    conv = ReplayConverter(data_root, pools_path, meta_top20_path, monster_vocab)
    self_moves = conv._observed_moves(battles, "self")
    enemy_moves = conv._observed_moves(battles, "enemy")

    args.battles_out.mkdir(parents=True, exist_ok=True)
    converted = []
    for i, b in enumerate(battles):
        battle = conv.to_battle(b, i, self_moves, enemy_moves)
        converted.append(battle)
        (args.battles_out / f"battle_{i:02d}.json").write_text(json.dumps(battle, ensure_ascii=False, indent=1), encoding="utf-8")

    # Per-battle records + aggregate counters.
    records: list[dict[str, Any]] = []
    by_self_pet: dict[str, Counter] = defaultdict(Counter)
    by_enemy_pet: dict[str, Counter] = defaultdict(Counter)
    by_result: dict[str, Counter] = defaultdict(Counter)
    actual_kind = Counter()
    model_kind = Counter()
    in_actual_kind = Counter()
    in_model_kind = Counter()
    strong_disagreements: list[dict[str, Any]] = []
    coverage = Counter()

    with CaptureTranslator(
        monster_vocab=meta.get("monster_vocab"),
        move_vocab=meta.get("move_vocab"),
    ) as translator:
        for i, (b, battle) in enumerate(zip(battles, converted)):
            res = translator.encode_battle(battle, side="player", obs_mode="live")
            steps = res["steps"]
            if not steps:
                records.append({"index": i, "file": b["file_name"], "result": b["result"], "steps": 0})
                continue
            batch = adapt_obs_batch(
                [s["obs"] for s in steps],
                global_dim=cfg["global_dim"],
                fighter_dim=cfg["fighter_dim"],
                action_dim=cfg["action_dim"],
            )
            with torch.no_grad():
                tensors = model.obs_to_tensors(batch, torch.device(args.device))
                logits, values = model(*tensors)
                probs = torch.softmax(logits, dim=-1).cpu().numpy()
                win_probs = np.clip((values.cpu().numpy() + 1.0) / 2.0, 0.0, 1.0)

            id_to_name = {conv.pet_id(n): n for n in conv._ordered_pets(b, "self")}
            battle_rec = {
                "index": i, "file": b["file_name"], "result": b["result"],
                "opponent": b["opponent_id"], "turns": b["total_turns"],
                "steps": len(steps), "first_win_prob": round(float(win_probs[0]), 3),
                "mid_win_prob": round(float(win_probs[len(steps) // 2]), 3),
                "last_win_prob": round(float(win_probs[-1]), 3),
                "mean_win_prob": round(float(win_probs.mean()), 3),
                "decided": 0, "top1": 0, "top3": 0,
                "self_lead": b.get("self_lead"), "enemy_lead": b.get("enemy_lead"),
            }
            for j, s in enumerate(steps):
                p = probs[j]
                mask = batch.mask[j]
                ranked = [int(a) for a in np.argsort(-p) if mask[a]]
                taken = s.get("taken_action")
                labels = s["labels"]
                active_ids = s.get("active_pets") or [0, 0]
                self_name = id_to_name.get(active_ids[0], f"ID{active_ids[0]}")
                enemy_name = {conv.pet_id(n): n for n in conv._ordered_pets(b, "enemy")}.get(active_ids[1], f"ID{active_ids[1]}")
                taken_label = s.get("taken_label")

                in_vocab_pet = active_ids[0] in monster_vocab
                coverage["decision_steps"] += 1
                coverage["self_active_in_vocab"] += int(in_vocab_pet)
                # encoder.move_ids stores move-vocab indices (0 = unknown), not raw move IDs.
                actual_move_idx = batch.move_ids[j][taken] if taken is not None and 0 <= taken < len(batch.move_ids[j]) else 0
                in_vocab_decision = bool(in_vocab_pet and actual_move_idx > 0 and taken is not None)
                coverage["decided_steps"] += int(taken is not None)
                coverage["actual_move_in_vocab"] += int(actual_move_idx > 0)
                coverage["self_active_in_vocab_and_decided"] += int(in_vocab_pet and taken is not None)
                if in_vocab_decision:
                    coverage["in_vocab_decided"] += 1
                    coverage["in_vocab_top1"] += int(ranked[0] == taken)
                    coverage["in_vocab_top3"] += int(taken in ranked[:3])
                    coverage["in_vocab_v_sum"] += float(win_probs[j])

                if taken is not None:
                    battle_rec["decided"] += 1
                    actual_kind[_action_kind(taken)] += 1
                    if ranked and ranked[0] == taken:
                        battle_rec["top1"] += 1
                    if taken in ranked[:3]:
                        battle_rec["top3"] += 1
                top1 = ranked[0] if ranked else None
                top1_label = labels[top1] if top1 is not None and top1 < len(labels) else None
                model_kind[_action_kind(top1)] += 1
                if taken is not None and top1 is not None and top1 != taken and p[top1] >= 0.4:
                    if len(strong_disagreements) < 200:
                        strong_disagreements.append({
                            "file": b["file_name"], "round": s.get("round"), "phase": s.get("phase"),
                            "self_pet": self_name, "enemy_pet": enemy_name,
                            "actual": taken_label, "actual_kind": _action_kind(taken),
                            "model_top1": top1_label, "model_prob": round(float(p[top1]), 3),
                            "model_win_prob": round(float(win_probs[j]), 3),
                            "self_in_vocab": in_vocab_pet,
                            "actual_move_in_vocab": bool(actual_move_idx > 0),
                        })
                if taken is not None:
                    top1_hit = int(ranked[0] == taken)
                    top3_hit = int(taken in ranked[:3])
                    if in_vocab_decision:
                        in_actual_kind[_action_kind(taken)] += 1
                        in_model_kind[_action_kind(top1)] += 1
                    by_self_pet[self_name]["decided"] += 1
                    by_self_pet[self_name]["top1"] += top1_hit
                    by_self_pet[self_name]["top3"] += top3_hit
                    by_self_pet[self_name]["v_sum"] += float(win_probs[j])
                    if in_vocab_decision:
                        by_self_pet[self_name]["in_decided"] += 1
                        by_self_pet[self_name]["in_top1"] += top1_hit
                        by_self_pet[self_name]["in_top3"] += top3_hit
                        by_self_pet[self_name]["in_v_sum"] += float(win_probs[j])
                    by_enemy_pet[enemy_name]["decided"] += 1
                    by_enemy_pet[enemy_name]["top1"] += top1_hit
                    by_enemy_pet[enemy_name]["top3"] += top3_hit
                    by_enemy_pet[enemy_name]["v_sum"] += float(win_probs[j])
                    by_result[b["result"]]["decided"] += 1
                    by_result[b["result"]]["top1"] += top1_hit
                    by_result[b["result"]]["top3"] += top3_hit
                    by_result[b["result"]]["v_sum"] += float(win_probs[j])
            by_result[b["result"]]["battles"] += 1
            by_result[b["result"]]["first_v_sum"] += float(win_probs[0])
            by_result[b["result"]]["last_v_sum"] += float(win_probs[-1])
            records.append(battle_rec)

    def table(counters: dict[str, Counter]) -> dict[str, Any]:
        out = {}
        for name, c in sorted(counters.items(), key=lambda kv: -kv[1]["decided"]):
            d = c["decided"]
            in_d = c.get("in_decided", 0)
            out[name] = {
                "decided": d,
                "top1_pct": round(100.0 * c["top1"] / max(1, d), 1),
                "top3_pct": round(100.0 * c["top3"] / max(1, d), 1),
                "mean_win_prob_pct": round(100.0 * c["v_sum"] / max(1, d), 1),
                "in_vocab_decided": in_d,
                "in_vocab_top1_pct": round(100.0 * c.get("in_top1", 0) / max(1, in_d), 1),
                "in_vocab_top3_pct": round(100.0 * c.get("in_top3", 0) / max(1, in_d), 1),
                "in_vocab_mean_win_prob_pct": round(100.0 * c.get("in_v_sum", 0) / max(1, in_d), 1),
            }
        return out

    def result_table() -> dict[str, Any]:
        out = {}
        for k in ("win", "loss"):
            c = by_result.get(k) or Counter()
            d = c["decided"]
            nb = c.get("battles", 0)
            out[k] = {
                "decided": d,
                "top1_pct": round(100.0 * c["top1"] / max(1, d), 1),
                "top3_pct": round(100.0 * c["top3"] / max(1, d), 1),
                "mean_win_prob_pct": round(100.0 * c["v_sum"] / max(1, d), 1),
                "first_win_prob_pct": round(100.0 * c.get("first_v_sum", 0) / max(1, nb), 1),
                "last_win_prob_pct": round(100.0 * c.get("last_v_sum", 0) / max(1, nb), 1),
            }
        return out

    total_decided = sum(r.get("decided", 0) for r in records)
    total_top1 = sum(r.get("top1", 0) for r in records)
    total_top3 = sum(r.get("top3", 0) for r in records)
    report = {
        "checkpoint": str(args.ckpt),
        "model_dims": cfg,
        "obs_mode": "live",
        "battles": len(records),
        "steps": sum(r.get("steps", 0) for r in records),
        "coverage": {
            "decision_steps": coverage["decision_steps"],
            "decided_steps": coverage["decided_steps"],
            "self_active_in_vocab_pct": round(100.0 * coverage["self_active_in_vocab"] / max(1, coverage["decision_steps"]), 1),
            "self_active_in_vocab_and_decided": coverage["self_active_in_vocab_and_decided"],
            "actual_move_in_vocab_pct_of_decided": round(100.0 * coverage["actual_move_in_vocab"] / max(1, coverage["decided_steps"]), 1),
        },
        "overall": {
            "decided": total_decided,
            "top1_pct": round(100.0 * total_top1 / max(1, total_decided), 1),
            "top3_pct": round(100.0 * total_top3 / max(1, total_decided), 1),
        },
        "overall_in_vocab": {
            "decided": coverage["in_vocab_decided"],
            "top1_pct": round(100.0 * coverage["in_vocab_top1"] / max(1, coverage["in_vocab_decided"]), 1),
            "top3_pct": round(100.0 * coverage["in_vocab_top3"] / max(1, coverage["in_vocab_decided"]), 1),
            "mean_win_prob_pct": round(100.0 * coverage["in_vocab_v_sum"] / max(1, coverage["in_vocab_decided"]), 1),
        },
        "by_result": result_table(),
        "by_self_pet": table(by_self_pet),
        "by_enemy_pet": table(by_enemy_pet),
        "actual_action_kinds": _summ(actual_kind, total_decided),
        "model_top1_kinds": _summ(model_kind, coverage["decision_steps"]),
        "in_vocab_actual_action_kinds": _summ(in_actual_kind, coverage["in_vocab_decided"]),
        "in_vocab_model_top1_kinds": _summ(in_model_kind, coverage["in_vocab_decided"]),
        "strong_disagreements": strong_disagreements,
        "battles_detail": records,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    cov = report["coverage"]
    ov = report["overall"]
    print(f"checkpoint: {args.ckpt} | dims={(cfg['global_dim'], cfg['fighter_dim'], cfg['action_dim'])}")
    print(f"battles={report['battles']} steps={report['steps']} decided={ov['decided']}")
    print(f"vocab coverage: self active in vocab {cov['self_active_in_vocab_pct']}% of steps; actual move in vocab {cov['actual_move_in_vocab_pct_of_decided']}% of decided")
    print(f"agreement with bot (all): Top-1 {ov['top1_pct']}% / Top-3 {ov['top3_pct']}%")
    iv = report["overall_in_vocab"]
    print(f"agreement with bot (in-vocab only): decided={iv['decided']} Top-1 {iv['top1_pct']}% / Top-3 {iv['top3_pct']}% meanV={iv['mean_win_prob_pct']}%")
    for k, v in report["by_result"].items():
        print(f"  {k:4s}: decided={v['decided']:4d} top1={v['top1_pct']:5.1f}% top3={v['top3_pct']:5.1f}% "
              f"meanV={v['mean_win_prob_pct']:5.1f}% firstV={v['first_win_prob_pct']:5.1f}% lastV={v['last_win_prob_pct']:5.1f}%")
    print(f"in-vocab actual kinds: {report['in_vocab_actual_action_kinds']}")
    print(f"in-vocab model kinds : {report['in_vocab_model_top1_kinds']}")
    print("by self pet:")
    for name, v in list(report["by_self_pet"].items())[:10]:
        print(f"  {name:16s} decided={v['decided']:4d} top1={v['top1_pct']:5.1f}% top3={v['top3_pct']:5.1f}% meanV={v['mean_win_prob_pct']:5.1f}%")
    print(f"\n已导出: {args.out}")
    print(f"转换后的 battle JSON: {args.battles_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
