"""Outer Co-Evolution Build & Resistance Optimizer for Seer Peak 6v6.

Evaluates and evolves:
  - Team-level loadout: Suit (晨曦之星战甲 vs 影翼裁决) x Title (神话 / 星光之旅 / 星光铸就者)
  - Per-monster build archetype: 攻速三速 (atk_spd) / 攻速三攻 (atk_spd_atk) / 攻体三攻 (atk_hp) / 攻体三体 (atk_hp_hp) / 防体三体 (bulk)
  - Environment-responsive primary (55%) & secondary (18%) resistance from the 6 core controls:
      ['睡眠', '害怕', '疲惫', '麻痹', '冰封', '焚烬']

Outputs an updated `build_profile.json` that feeds directly back into `rl/train.py --build-mode random --build-profile ...`
for Bilevel Co-Evolution (Inner Build-Aware RL <-> Outer Build/Resistance Meta-Evolution).
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch

from bp_engine import sample_legal_bag
from env import SeerVecEnv
from model import load_checkpoint
from train import _pick_curriculum_action

SUITS = ["chenxi_zhixing", "yingyi_caijue"]
SUIT_CN = {"chenxi_zhixing": "晨曦之星战甲", "yingyi_caijue": "影翼裁决"}
TITLES = ["shenhua", "xingguang_zhilv", "xingguang_zhujiuzhe"]
TITLE_CN = {"shenhua": "神话", "xingguang_zhilv": "星光之旅", "xingguang_zhujiuzhe": "星光铸就者"}
ARCHETYPES = ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"]
ARCH_CN = {
    "atk_spd": "攻速三速",
    "atk_spd_atk": "攻速三攻",
    "atk_hp": "攻体三攻",
    "atk_hp_hp": "攻体三体",
    "bulk": "防体三体",
    "hp_spd": "体速流",
    "press_def": "压防攻体流",
    "star_spec_bulk": "特攻三无限盾体",
    "star_phys_bulk": "物攻三无限盾体",
    "star_pure_bulk": "狂妄纯盾体",
    "wuji_twocorner": "无极两角攻体",
    "xuanwu_def": "玄武纯双防三界",
    "gaia4947_atk_hp": "战魂盖亚固执攻体",
    "gaia4947_atk_spd": "战魂盖亚开朗攻速",
    "wuwei_sum": "无为三无限总和流",
    "suojie_atk_bulk": "灵巢保守三鸿盾体",
    "soren_atk_hp": "索伦森专属攻体",
    "moruier_atk_bulk": "草王攻盾三阵",
    "zhaoyun_atk_hp": "赵云固执爆攻体",
    "sate_odd_hp": "萨特奇数体攻体",
    "maluodisi_tree_bulk": "树海三无限盾体",
    "maluodisi_tree_atk": "树海三无限攻体",
    "mixiuli_atk_hp": "米修莉固执攻体",
    "leonida_atk_hp": "古王固执攻体",
    "gelaorui_atk_spd": "雷王开朗攻速",
    "tiantang_wuxian_hp": "天堂三无限攻体",
    "xinghuang_shield_bulk": "星皇盾体三界",
    "gelaonsi_press_hp": "火电压体攻盾",
}
CORE_RES = ["睡眠", "害怕", "疲惫", "麻痹", "冰封", "焚烬"]


def _monster_archetypes(roster_entry: dict, lock_archetypes: bool = False) -> list[str]:
    archs = roster_entry.get("archetypes")
    valid = [str(a) for a in archs] if (isinstance(archs, list) and len(archs) > 0) else list(ARCHETYPES)
    if lock_archetypes:
        default_arch = str(roster_entry.get("defaultArchetype") or "")
        if default_arch and default_arch in valid:
            return [default_arch]
        return [valid[0]]
    return valid


def _monster_is_locked(roster_entry: dict) -> bool:
    if "trainableBuild" in roster_entry:
        return not bool(roster_entry["trainableBuild"])
    return str(roster_entry.get("role", "core")).lower() == "sparring"


def _monster_res_choice(rng: np.random.Generator, mon_entry: dict) -> tuple[str, str]:
    fixed = mon_entry.get("fixedResistance")
    if isinstance(fixed, dict) and fixed.get("primary"):
        prim = str(fixed["primary"])
        sec = str(fixed.get("secondary") or "")
        if not sec or sec == prim:
            sec_pool = [r for r in CORE_RES if r != prim]
            sec = sec_pool[0] if sec_pool else prim
        return prim, sec
    forbid_prim = set(mon_entry.get("forbiddenPrimaryRes") or [])
    forbid_sec = set(mon_entry.get("forbiddenSecondaryRes") or [])
    prim_pool = [r for r in CORE_RES if r not in forbid_prim] or list(CORE_RES)
    prim = prim_pool[int(rng.integers(0, len(prim_pool)))]
    sec_pool = [r for r in CORE_RES if r != prim and r not in forbid_sec] or [r for r in CORE_RES if r != prim]
    sec = sec_pool[int(rng.integers(0, len(sec_pool)))]
    return prim, sec


def _softmax_weights(scores: np.ndarray, temp: float = 0.08, floor: float = 0.05) -> list[float]:
    s = np.asarray(scores, dtype=np.float64)
    s = (s - np.max(s)) / max(1e-6, temp)
    p = np.exp(s)
    p /= p.sum()
    p = (1.0 - floor) * p + floor / len(p)
    return [round(float(x), 4) for x in p]


def _load_loadout_presets(path: Path | None) -> dict[str, dict]:
    if path is None or not path.exists():
        return {}
    raw = json.loads(path.read_text(encoding="utf-8"))
    by_id: dict[str, dict] = {}
    for m in raw.get("monsters", []):
        if "monsterId" in m:
            by_id[str(m["monsterId"])] = m
    return by_id


def _make_random_team_build(
    rng: np.random.Generator,
    roster: list[dict],
    team_indices: list[int],
    presets_by_id: dict[str, dict],
    lock_archetypes: bool = False,
) -> tuple[str, str, list[dict]]:
    suit = SUITS[int(rng.integers(0, len(SUITS)))]
    title = TITLES[int(rng.integers(0, len(TITLES)))]
    specs = []
    for m_idx in team_indices:
        mon_entry = roster[m_idx]
        mon_id = str(mon_entry["id"])
        mon_archs = _monster_archetypes(mon_entry, lock_archetypes=lock_archetypes)
        arch = mon_archs[0] if len(mon_archs) == 1 else mon_archs[int(rng.integers(0, len(mon_archs)))]
        prim_res, sec_res = _monster_res_choice(rng, mon_entry)
        locked = _monster_is_locked(mon_entry)
        sp = {
            "suit": suit,
            "title": title,
            "archetype": arch,
            "primaryRes": prim_res,
            "secondaryRes": sec_res,
        }
        mp = None if locked else presets_by_id.get(mon_id)
        if mp:
            sv = mp.get("stoneVariants") or []
            if sv:
                si = int(rng.integers(0, len(sv)))
                sp["moveIds"] = sv[si]["moveIds"]
                sp["_stoneIdx"] = si
            gp = mp.get("gemPresets") or []
            if gp:
                gi = int(rng.integers(0, len(gp)))
                if gp[gi].get("gems"):
                    sp["gems"] = gp[gi]["gems"]
                sp["_gemIdx"] = gi
        specs.append(sp)
    return suit, title, specs


@torch.no_grad()
def run_build_coevolution(
    games: int = 256,
    workers: int = 4,
    envs_per_worker: int = 16,
    rule_mode: str = "sports",
    checkpoint: str | None = None,
    loadout_presets_path: Path | None = Path("rl/loadout-presets-30p.json"),
    out_path: Path = Path("rl/checkpoints/build_profile.json"),
    seed: int = 20261207,
    pool_mode: str = "core",
    pool_file: str | None = None,
    lock_archetypes: bool = False,
) -> dict:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    rng = np.random.default_rng(seed)
    presets_by_id = _load_loadout_presets(loadout_presets_path)
    if presets_by_id:
        print(f"[evolve-builds] Loaded Skill Stone & Gem presets for {len(presets_by_id)} monsters from {loadout_presets_path}")

    with SeerVecEnv(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        pool_file=pool_file,
    ) as env:
        roster = env.roster
        n = len(roster)
        sample_pool = env.core_indices if (pool_mode == "core" and len(env.core_indices) >= 6) else None

        rl_model = None
        if checkpoint and Path(checkpoint).exists():
            try:
                loaded, ck_meta = load_checkpoint(checkpoint, device)
                if (
                    ck_meta.get("team_size") == 6
                    and len(ck_meta.get("roster", [])) == n
                    and loaded.config.get("fighter_dim") == env.dims["fighter"]
                ):
                    rl_model = loaded
                    rl_model.eval()
                    print(f"[evolve-builds] Using compatible 6v6 RL policy: {checkpoint}")
            except Exception as exc:
                print(f"[evolve-builds] Checkpoint incompatible ({exc}); using heuristic policy.")
        if rl_model is None:
            print("[evolve-builds] Using built-in heuristic 6v6 policy for build evaluation.")

        suit_w = np.zeros(len(SUITS))
        suit_c = np.zeros(len(SUITS))
        title_w = np.zeros(len(TITLES))
        title_c = np.zeros(len(TITLES))
        res_w = np.zeros(len(CORE_RES))
        res_c = np.zeros(len(CORE_RES))
        mon_archs_list = [_monster_archetypes(r, lock_archetypes=lock_archetypes) for r in roster]
        mon_arch_w = [np.zeros(len(archs)) for archs in mon_archs_list]
        mon_arch_c = [np.zeros(len(archs)) for archs in mon_archs_list]
        mon_res_w = np.zeros((n, len(CORE_RES)))
        mon_res_c = np.zeros((n, len(CORE_RES)))
        mon_stone_w = [np.zeros(len(presets_by_id.get(str(r["id"]), {}).get("stoneVariants") or [])) for r in roster]
        mon_stone_c = [np.zeros(len(presets_by_id.get(str(r["id"]), {}).get("stoneVariants") or [])) for r in roster]
        mon_gem_w = [np.zeros(len(presets_by_id.get(str(r["id"]), {}).get("gemPresets") or [])) for r in roster]
        mon_gem_c = [np.zeros(len(presets_by_id.get(str(r["id"]), {}).get("gemPresets") or [])) for r in roster]

        t0 = time.perf_counter()
        idx = 0
        while idx < games:
            active = min(env.num_envs, games - idx)
            teams_batch = []
            builds_batch = []
            meta_batch = []
            for k in range(env.num_envs):
                ta = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode, allowed_indices=sample_pool)
                tb = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode, allowed_indices=sample_pool)
                rng.shuffle(ta)
                rng.shuffle(tb)
                sa, tla, ba = _make_random_team_build(rng, roster, ta, presets_by_id, lock_archetypes=lock_archetypes)
                sb, tlb, bb = _make_random_team_build(rng, roster, tb, presets_by_id, lock_archetypes=lock_archetypes)
                teams_batch.append([ta, tb])
                builds_batch.append([ba, bb])
                meta_batch.append((ta, tb, sa, tla, ba, sb, tlb, bb))

            obs0, obs1 = env.reset(
                teams=teams_batch,
                builds=builds_batch,
                seeds=[seed + idx + k for k in range(env.num_envs)],
            )
            done_mask = np.zeros(active, dtype=bool)
            outcomes = ["draw"] * active
            for _ in range(160):
                if done_mask.all():
                    break
                if rl_model is not None:
                    a0, _, _, _ = rl_model.act(obs0, device, deterministic=False)
                    a1, _, _, _ = rl_model.act(obs1, device, deterministic=False)
                    act0, act1 = a0.cpu().numpy(), a1.cpu().numpy()
                else:
                    act0 = np.array([_pick_curriculum_action(obs0, k, "heuristic") for k in range(env.num_envs)], dtype=np.int64)
                    act1 = np.array([_pick_curriculum_action(obs1, k, "heuristic") for k in range(env.num_envs)], dtype=np.int64)
                obs0, obs1, _, _, dones, out = env.step(act0, actions1=act1, shaping=0.0, auto_reset=False)
                for k in range(active):
                    if not done_mask[k] and dones[k]:
                        done_mask[k] = True
                        outcomes[k] = out[k] or "draw"

            for k in range(active):
                sc_a = 1.0 if outcomes[k] == "A" else (0.0 if outcomes[k] == "B" else 0.5)
                sc_b = 1.0 - sc_a
                ta, tb, sa, tla, ba, sb, tlb, bb = meta_batch[k]
                for side_sc, t_idx, s_name, tl_name, b_list in [(sc_a, ta, sa, tla, ba), (sc_b, tb, sb, tlb, bb)]:
                    si = SUITS.index(s_name)
                    ti = TITLES.index(tl_name)
                    suit_w[si] += side_sc
                    suit_c[si] += 1
                    title_w[ti] += side_sc
                    title_c[ti] += 1
                    for m_idx, sp in zip(t_idx, b_list):
                        ai = mon_archs_list[m_idx].index(sp["archetype"])
                        ri = CORE_RES.index(sp["primaryRes"])
                        mon_arch_w[m_idx][ai] += side_sc
                        mon_arch_c[m_idx][ai] += 1
                        mon_res_w[m_idx, ri] += side_sc
                        mon_res_c[m_idx, ri] += 1
                        res_w[ri] += side_sc
                        res_c[ri] += 1
                        if "_stoneIdx" in sp and len(mon_stone_w[m_idx]) > 0:
                            si_m = sp["_stoneIdx"]
                            mon_stone_w[m_idx][si_m] += side_sc
                            mon_stone_c[m_idx][si_m] += 1
                        if "_gemIdx" in sp and len(mon_gem_w[m_idx]) > 0:
                            gi_m = sp["_gemIdx"]
                            mon_gem_w[m_idx][gi_m] += side_sc
                            mon_gem_c[m_idx][gi_m] += 1
            idx += active

        dt = time.perf_counter() - t0
        suit_wr = (suit_w + 2.0) / (suit_c + 4.0)
        title_wr = (title_w + 2.0) / (title_c + 4.0)
        res_wr = (res_w + 4.0) / (res_c + 8.0)

        mode_tag = "固定主流刷法 · 仅协同抗性/套装/称号" if lock_archetypes else "全要素协同进化"
        print(f"\n=== 养成要素外层协同进化报告（{mode_tag}，{games} 局完整 6v6，耗时 {dt:.1f}s）===")
        print("【套装胜率】")
        for i, s in enumerate(SUITS):
            print(f"  {SUIT_CN[s]:10s}: {suit_wr[i]*100:5.1f}% (n={int(suit_c[i])})")
        print("【称号胜率】")
        for i, t in enumerate(TITLES):
            print(f"  {TITLE_CN[t]:10s}: {title_wr[i]*100:5.1f}% (n={int(title_c[i])})")
        print("【全局 55% 主抗性胜率】")
        for i, r in enumerate(CORE_RES):
            print(f"  主抗 {r:4s}: {res_wr[i]*100:5.1f}% (n={int(res_c[i])})")

        per_monster = {}
        print("\n【各精灵最优刷法与主抗推荐】")
        for m_idx, r in enumerate(roster):
            mon_archs = mon_archs_list[m_idx]
            locked = _monster_is_locked(r)
            fixed_res = r.get("fixedResistance")
            if locked and isinstance(fixed_res, dict) and fixed_res.get("primary") in CORE_RES:
                best_arch_name = mon_archs[0]
                best_res_name = str(fixed_res["primary"])
                res_weights = [1.0 if x == best_res_name else 0.0 for x in CORE_RES]
                entry_out = {
                    "name": r["name"],
                    "role": r.get("role", "sparring"),
                    "locked": True,
                    "archetypes": mon_archs,
                    "bestArchetype": best_arch_name,
                    "bestPrimaryRes": best_res_name,
                    "archetypeWeights": [1.0] if len(mon_archs) == 1 else [round(1.0 / len(mon_archs), 4)] * len(mon_archs),
                    "primaryResWeights": res_weights,
                }
                per_monster[str(r["id"])] = entry_out
                continue

            awr = (mon_arch_w[m_idx] + 1.5) / (mon_arch_c[m_idx] + 3.0)
            rwr = (mon_res_w[m_idx] + 1.5) / (mon_res_c[m_idx] + 3.0)
            forbid_prim = set(r.get("forbiddenPrimaryRes") or [])
            valid_r_idx = [i for i, name in enumerate(CORE_RES) if name not in forbid_prim]
            if not valid_r_idx:
                valid_r_idx = list(range(len(CORE_RES)))
            best_a = int(np.argmax(awr))
            best_r = max(valid_r_idx, key=lambda i: float(rwr[i]))
            best_arch_name = mon_archs[best_a]
            raw_res_w = _softmax_weights(rwr, temp=0.06, floor=0.15)
            if forbid_prim:
                masked = [0.0 if CORE_RES[i] in forbid_prim else raw_res_w[i] for i in range(len(CORE_RES))]
                tot = sum(masked) or 1.0
                raw_res_w = [round(v / tot, 4) for v in masked]
            arch_weights_out = (
                [1.0]
                if (lock_archetypes or len(mon_archs) == 1)
                else _softmax_weights(awr, temp=0.06, floor=0.12)
            )
            entry_out = {
                "name": r["name"],
                "role": r.get("role", "core"),
                "locked": False,
                "archetypes": mon_archs,
                "bestArchetype": best_arch_name,
                "bestPrimaryRes": CORE_RES[best_r],
                "archetypeWeights": arch_weights_out,
                "primaryResWeights": raw_res_w,
            }
            extra_txt = ""
            mp = presets_by_id.get(str(r["id"]))
            if mp:
                sv = mp.get("stoneVariants") or []
                if sv and len(mon_stone_w[m_idx]) == len(sv):
                    swr = (mon_stone_w[m_idx] + 1.5) / (mon_stone_c[m_idx] + 3.0)
                    best_s = int(np.argmax(swr))
                    entry_out["bestStoneVariant"] = sv[best_s]["id"]
                    entry_out["stoneVariants"] = sv
                    entry_out["stoneWeights"] = _softmax_weights(swr, temp=0.06, floor=0.15)
                    extra_txt += f" | 技能石: {sv[best_s]['id']}({swr[best_s]*100:4.1f}%)"
                gp = mp.get("gemPresets") or []
                if gp and len(mon_gem_w[m_idx]) == len(gp):
                    gwr = (mon_gem_w[m_idx] + 1.5) / (mon_gem_c[m_idx] + 3.0)
                    best_g = int(np.argmax(gwr))
                    entry_out["bestGemPreset"] = gp[best_g]["id"]
                    entry_out["gemPresets"] = gp
                    entry_out["gemWeights"] = _softmax_weights(gwr, temp=0.06, floor=0.15)
                    extra_txt += f" | 宝石: {gp[best_g]['id']}({gwr[best_g]*100:4.1f}%)"
            per_monster[str(r["id"])] = entry_out
            print(
                f"  {r['name']:10s} | 推荐刷法: {ARCH_CN.get(best_arch_name, best_arch_name)} ({awr[best_a]*100:5.1f}%) "
                f"| 推荐主抗: {CORE_RES[best_r]} ({rwr[best_r]*100:5.1f}%){extra_txt}"
            )

        profile = {
            "rule_mode": rule_mode,
            "buildMode": "resist_only" if lock_archetypes else "random",
            "lockArchetypes": bool(lock_archetypes),
            "games": games,
            "suitWeights": _softmax_weights(suit_wr, temp=0.05, floor=0.15),
            "titleWeights": _softmax_weights(title_wr, temp=0.05, floor=0.15),
            "primaryResWeights": _softmax_weights(res_wr, temp=0.05, floor=0.15),
            "perMonster": per_monster,
        }
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n[evolve-builds] Saved co-evolution build profile -> {out_path}")
        return profile


def main() -> None:
    p = argparse.ArgumentParser(description="Evolve Peak 6v6 suits, titles, EV/mintmark archetypes, and 55%/18% resistances")
    p.add_argument("--games", type=int, default=256)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--rule-mode", choices=["sports", "wild"], default="sports")
    p.add_argument("--checkpoint", type=str, default="rl/checkpoints/best_6v6.pt")
    p.add_argument("--loadout-presets", type=str, default="rl/loadout-presets-30p.json")
    p.add_argument("--out", type=str, default="rl/checkpoints/build_profile.json")
    p.add_argument("--seed", type=int, default=20261207)
    p.add_argument("--pool-mode", choices=["core", "all"], default="core")
    p.add_argument("--pool-file", type=str, default=None, help="Optional JSON overriding core/sparring role split (e.g. simulator/wild-pool.json)")
    p.add_argument("--build-mode", choices=["random", "resist_only"], default="random", help="random (evolve EV/mintmark + resistance) or resist_only (lock EV/mintmark, evolve resistance/suit/title only)")
    p.add_argument("--lock-archetypes", action="store_true", help="Alias for --build-mode resist_only: lock curated EV/mintmark archetypes and co-evolve resistance/suit/title only")
    args = p.parse_args()
    lock_arch = bool(args.lock_archetypes or args.build_mode == "resist_only")
    run_build_coevolution(
        games=args.games,
        workers=args.workers,
        envs_per_worker=args.envs_per_worker,
        rule_mode=args.rule_mode,
        checkpoint=args.checkpoint,
        loadout_presets_path=Path(args.loadout_presets) if args.loadout_presets else None,
        out_path=Path(args.out),
        seed=args.seed,
        pool_mode=args.pool_mode,
        pool_file=args.pool_file,
        lock_archetypes=lock_arch,
    )


if __name__ == "__main__":
    main()
