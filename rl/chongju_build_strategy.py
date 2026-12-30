"""Build a Chongju (重聚巅峰) `精灵出招` script from real replay statistics.

Output mirrors the plain-INI layout used by
`seer_cfg/Peak/开源狂野出招——rfioly&Randy.cjs`:

    BP.ini                 [BP] 禁用 / 首发 / 出战
    切换.ini               [死亡切换] 默认 + 每只精灵的换人优先级
    精灵出招/<精灵>.ini     [循环] 技能=默认循环  <对方精灵ID>=针对性循环

Derivation rules:
- Per (our pet, enemy pet) sequences are read from the replay export, using the
  winning battles first. A matchup we never won with >=2 samples becomes `切走`
  (switch out) instead of repeating a losing/potion loop.
- Consecutive potion tokens (`5`) are collapsed; sequences with no winning sample
  fall back to the pet's most common non-potion winning loop.
- `神秘石之力-S` is emitted as `1000001` (the reference scripts' generic skill
  stone token); `5` = 体力药剂; `切走` = voluntary switch.

Example:
    rl/.venv/Scripts/python.exe rl/chongju_build_strategy.py
"""
from __future__ import annotations

import argparse
import json
import re
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

RL_DIR = Path(__file__).resolve().parent
REPO_ROOT = RL_DIR.parent

OUR_PETS = ["圣光格劳瑞", "不灭地威·萨瑞卡", "圣甲·盖亚", "极渊DS-001", "混沌地王莱茵哈特", "魂帝·天循道", "天启帝君", "圣灵谱尼", "镇世·乔特鲁德"]
# Default loops used only when the replay data has no usable winning sequence.
DEFAULT_OVERRIDE = {
    # The 17% win-rate potion wall should not make a potion-first loop its default.
    "不灭地威·萨瑞卡": ["32178", "32175", "26194", "切走"],
}
FALLBACK_LOOPS = {
    "圣光格劳瑞": ["1000001", "38471", "29412", "38473"],
    "不灭地威·萨瑞卡": ["32178", "32175", "26194", "切走"],
    "圣甲·盖亚": ["24779", "19369", "切走"],
    "极渊DS-001": ["38019", "38020", "29108", "切走"],
    "混沌地王莱茵哈特": ["38010", "38008", "25873", "38010"],
    "魂帝·天循道": ["38455", "29011", "38455", "33206", "29011"],
    "天启帝君": ["25898", "切走"],
    "圣灵谱尼": ["17912", "切走"],
    "镇世·乔特鲁德": ["37295", "37295", "29188", "38147"],
}
BAN_PRIORITY = ["圣光格劳瑞", "圣灵谱尼", "镇世·乔特鲁德", "天启帝君", "狂沙之主·萨特", "混元天尊", "极渊DS-001", "海瑟薇", "潘克多斯", "灭战神决·盖亚", "不灭地威·萨瑞卡"]
LEAD_PRIORITY = ["圣光格劳瑞", "极渊DS-001", "混沌地王莱茵哈特", "圣灵谱尼", "镇世·乔特鲁德", "天启帝君"]
BENCH_PRIORITY = ["魂帝·天循道", "混沌地王莱茵哈特", "镇世·乔特鲁德", "圣灵谱尼", "不灭地威·萨瑞卡", "极渊DS-001", "天启帝君", "圣甲·盖亚"]


def clean_skill(name: str) -> str:
    return re.sub(r"【.*?】", "", name or "").strip()


def read_text_auto(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("gb18030", "utf-8-sig", "utf-8"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("gb18030", errors="replace")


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


class NameMaps:
    def __init__(self) -> None:
        self.monsters = json.loads((REPO_ROOT / "data" / "client-decoded" / "monsters.json").read_text(encoding="utf-8"))["data"]["Monsters"]["Monster"]
        self.moves = json.loads((REPO_ROOT / "data" / "client-decoded" / "moves.json").read_text(encoding="utf-8"))["data"]["MovesTbl"]["Moves"]["Move"]
        self.by_name: dict[str, list[int]] = defaultdict(list)
        for m in self.monsters:
            self.by_name[m["DefName"]].append(m["ID"])
        self.move_by_name: dict[str, list[int]] = defaultdict(list)
        for m in self.moves:
            self.move_by_name[m["Name"]].append(m["ID"])
        pools_file = RL_DIR / "chongju_pet_pools.json"
        if pools_file.exists():
            self.pools = json.loads(pools_file.read_text(encoding="utf-8"))
        else:
            self.pools = _build_pet_pools_from_monsters(self.monsters)
        self._cache: dict[tuple[str, int], int] = {}

    def pet_id(self, name: str) -> int:
        ids = self.by_name.get(name or "")
        if not ids:
            return 0
        return min(ids)

    def move_id(self, name: str, pet_id: int) -> int:
        key = (name, pet_id)
        if key in self._cache:
            return self._cache[key]
        cleaned = clean_skill(name)
        cands = self.move_by_name.get(cleaned) or []
        if not cands:
            cands = self.move_by_name.get(re.sub(r"-[A-Z]$", "", cleaned)) or []
        pool = self.pools.get(str(pet_id)) or {}
        pool_ids = set(pool.get("regular") or []) | set(pool.get("fifth") or [])
        chosen = next((c for c in cands if c in pool_ids), cands[0] if cands else 0)
        self._cache[key] = chosen
        return chosen


def action_token(turn: dict[str, Any], pet_name: str, maps: NameMaps) -> str | None:
    kind = turn.get("action_kind")
    if kind == "switch":
        return "切走"
    if kind == "item":
        return "5"
    if kind == "skill":
        name = clean_skill(turn.get("action_name") or "")
        if "神秘石之力" in name:
            return "1000001"
        mid = maps.move_id(name, maps.pet_id(pet_name))
        return str(mid) if mid else None
    return None


def clean_sequence(tokens: list[str], max_len: int = 10) -> list[str]:
    out: list[str] = []
    potion_streak = 0
    for tok in tokens:
        if tok == "5":
            potion_streak += 1
            if potion_streak > 1:
                continue
        else:
            potion_streak = 0
        if out and out[-1] == tok and tok == "切走":
            continue
        out.append(tok)
    return out[:max_len]


def collect_sequences(battles: list[dict[str, Any]], maps: NameMaps) -> dict[tuple[str, str], list[tuple[str, tuple[str, ...]]]]:
    seqs: dict[tuple[str, str], list[tuple[str, tuple[str, ...]]]] = defaultdict(list)
    for b in battles:
        enemy_by_turn = {int(t["turn"]): t for t in b["enemy_turns"]}
        cur: str | None = None
        enemy: str | None = None
        seq: list[str] = []
        for t in b["self_turns"]:
            actor = t.get("switched_from") if (t.get("action_kind") == "switch" and t.get("switched_from")) else t["pet"]
            e = enemy_by_turn.get(int(t["turn"]), {}).get("pet")
            if e:
                enemy = e
            tok = action_token(t, actor, maps)
            if actor != cur:
                if cur and seq and enemy:
                    seqs[(cur, enemy)].append((b["result"], tuple(seq)))
                cur = actor
                seq = []
            if tok:
                seq.append(tok)
        if cur and seq and enemy:
            seqs[(cur, enemy)].append((b["result"], tuple(seq)))
    return seqs


def _usable(seq: list[str]) -> bool:
    """A sequence is usable if it does more than spam one potion token."""
    return any(tok != "5" for tok in seq)


def _skillish(seq: list[str]) -> bool:
    return any(tok.isdigit() and tok != "5" for tok in seq)


def pick_matchup_sequence(rows: list[tuple[str, tuple[str, ...]]]) -> list[str] | None:
    wins = [seq for result, seq in rows if result == "win"]
    games = len(rows)
    cleaned_wins = [clean_sequence(list(seq)) for seq in wins]
    cleaned_wins = [s for s in cleaned_wins if s and _usable(s)]
    cleaned_all = [clean_sequence(list(seq)) for _, seq in rows]
    cleaned_all = [s for s in cleaned_all if s and _usable(s)]
    if wins and cleaned_wins:
        if len(wins) >= 2 or len(wins) / max(1, games) >= 0.5:
            return list(Counter(tuple(s) for s in cleaned_wins).most_common(1)[0][0])
    if games >= 2 and not wins:
        return ["切走"]
    if games >= 3 and len(wins) <= 1:
        return ["切走"]
    if cleaned_all:
        # Uncertain matchup (e.g. 1 win / 1 loss): copy the most common usable plan,
        # preferring skill-bearing lines over bare switch-outs.
        skill_lines = [s for s in cleaned_all if _skillish(s)]
        return (skill_lines or cleaned_all)[0]
    return None


def pick_default_sequence(pet_name: str, rows: list[tuple[str, tuple[str, ...]]], maps: NameMaps) -> list[str]:
    if pet_name in DEFAULT_OVERRIDE:
        return list(DEFAULT_OVERRIDE[pet_name])
    wins = [seq for result, seq in rows if result == "win"]
    pool = wins or [seq for _, seq in rows]
    cleaned = [clean_sequence(list(seq), max_len=8) for seq in pool]
    cleaned = [s for s in cleaned if s and _skillish(s)]
    if cleaned:
        return list(Counter(tuple(s) for s in cleaned).most_common(1)[0][0])
    return list(FALLBACK_LOOPS.get(pet_name, []))


def build_pet_ini(pet_name: str, seqs: dict[tuple[str, str], list[tuple[str, tuple[str, ...]]]], maps: NameMaps) -> str:
    pet_id = maps.pet_id(pet_name)
    pet_rows = [(enemy, rows) for (p, enemy), rows in seqs.items() if p == pet_name]
    all_rows = [(result, seq) for _, rows in pet_rows for result, seq in rows]
    default = pick_default_sequence(pet_name, all_rows, maps)
    lines = ["[循环]", f"技能={' '.join(default)}"]
    for enemy, rows in sorted(pet_rows, key=lambda kv: -len(kv[1])):
        if len(rows) < 2:
            continue
        chosen = pick_matchup_sequence(rows)
        if not chosen:
            continue
        chosen = clean_sequence(chosen)
        if not chosen or chosen == default:
            continue
        lines.append(f"{maps.pet_id(enemy)}={' '.join(chosen)}")
    return "\r\n".join(lines) + "\r\n"


def build_switch_ini(battles: list[dict[str, Any]], maps: NameMaps) -> str:
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    for b in battles:
        for ko in (b.get("ko_switches") or {}).get("self", []):
            counts[ko["from"]][ko["to"]] += 1
    overall = Counter()
    for c in counts.values():
        overall.update(c)
    default = [maps.pet_id(n) for n in OUR_PETS if n in overall] + [maps.pet_id(n) for n in OUR_PETS if n not in overall]
    lines = ["[死亡切换]", "默认=" + " ".join(str(x) for x in default)]
    for pet in OUR_PETS:
        order = [n for n, _ in counts.get(pet, Counter()).most_common() if n != pet]
        rest = [n for n in OUR_PETS if n != pet and n not in order]
        ids = [maps.pet_id(n) for n in order + rest]
        lines.append(f"{maps.pet_id(pet)}={' '.join(str(x) for x in ids)}")
    return "\r\n".join(lines) + "\r\n"


def build_bp_ini(maps: NameMaps) -> str:
    bans = " ".join(str(maps.pet_id(n)) for n in BAN_PRIORITY if maps.pet_id(n))
    leads = " ".join(str(maps.pet_id(n)) for n in LEAD_PRIORITY if maps.pet_id(n))
    bench = " ".join(str(maps.pet_id(n)) for n in BENCH_PRIORITY if maps.pet_id(n))
    return "\r\n".join(["[BP]", f"禁用={bans}", f"首发={leads}", f"出战={bench}"]) + "\r\n"


class GbkZipInfo(zipfile.ZipInfo):
    """ZipInfo that stores GBK filename bytes and never sets the UTF-8 (0x800) flag.

    The game's `.cjs` reader decodes entry names as ANSI/GBK. Python's default
    ZipInfo would UTF-8-encode our Chinese names and set flag 0x800, which made
    the game extract mojibake pet filenames and silently fall back to fifth-skill
    auto-fight. The reference packs store raw GBK bytes with flag 0.
    """

    def _encodeFilenameFlags(self) -> tuple[bytes, int]:
        # `_open_to_write` force-sets the UTF-8 flag; clear it so ANSI/GBK readers
        # (the game) see the raw GBK bytes instead of trying to UTF-8 decode them.
        return self.filename.encode("gb18030"), self.flag_bits & ~0x800


def write_zip_gbk(folder: Path, zip_path: Path) -> None:
    """Write a `.cjs` zip whose entry names are GBK bytes (matches the game's own packs)."""
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as z:
        # Explicit directory entry, exactly like the reference pack's `精灵出招/`.
        dirs = sorted({
            p.parent.relative_to(folder).as_posix()
            for p in folder.rglob("*")
            if p.is_file() and p.parent != folder
        })
        for d in dirs:
            info = GbkZipInfo(d + "/")
            info.compress_type = zipfile.ZIP_STORED
            info.external_attr = (0o40775 << 16) | 0x10
            z.writestr(info, b"")
        for path in sorted(folder.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(folder).as_posix()
            info = GbkZipInfo(rel)
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, path.read_bytes())


def main() -> int:
    p = argparse.ArgumentParser(description="Build a Chongju move script from replay stats")
    p.add_argument("--in", dest="inp", type=Path, default=RL_DIR / "chongju_analysis_2026-12-08.json")
    p.add_argument("--out", type=Path, default=REPO_ROOT / "docs" / "chongju-script-2026-12-08")
    p.add_argument("--name", default="复盘出招——custom")
    args = p.parse_args()

    payload = json.loads(args.inp.read_text(encoding="utf-8"))
    battles = payload["battles"]
    maps = NameMaps()
    seqs = collect_sequences(battles, maps)

    out_dir = args.out / args.name
    pet_dir = out_dir / "精灵出招"
    pet_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "BP.ini").write_bytes(build_bp_ini(maps).encode("gb18030"))
    (out_dir / "切换.ini").write_bytes(build_switch_ini(battles, maps).encode("gb18030"))
    summary = {}
    for pet in OUR_PETS:
        text = build_pet_ini(pet, seqs, maps)
        (pet_dir / f"{pet}.ini").write_bytes(text.encode("gb18030"))
        summary[pet] = text.strip().splitlines()

    zip_path = args.out / f"{args.name}.cjs"
    write_zip_gbk(out_dir, zip_path)
    (args.out / "generated_rules.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(f"已生成: {out_dir}")
    print(f"已打包: {zip_path}")
    for pet, lines in summary.items():
        print(f"[{pet}] {lines[1] if len(lines) > 1 else ''}")
        for line in lines[2:]:
            print(f"    {line}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
