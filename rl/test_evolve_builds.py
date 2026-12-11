"""Unit tests for per-monster archetype whitelists in rl/evolve_builds.py and rl/analyze_teacher_meta.py."""
from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path

import numpy as np

RL_DIR = Path(__file__).resolve().parent
ROOT_DIR = RL_DIR.parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

import evolve_builds
import analyze_teacher_meta


def _synthetic_special_roster() -> list[dict]:
    return [
        {"idx": 0, "id": 3056, "name": "圣甲·盖亚", "limit": "限3", "archetypes": ["press_def"]},
        {"idx": 1, "id": 3637, "name": "不灭地威·萨瑞卡", "limit": None, "archetypes": ["press_def"]},
        {
            "idx": 2,
            "id": 4677,
            "name": "星辰万象·天启星魂",
            "limit": "限2",
            "archetypes": ["star_spec_bulk", "star_phys_bulk", "star_pure_bulk"],
        },
        {"idx": 3, "id": 4186, "name": "镇世·乔特鲁德", "limit": "限2", "archetypes": ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"]},
        {"idx": 4, "id": 3311, "name": "圣光灵神", "limit": None},  # legacy entry without `archetypes`
        {"idx": 5, "id": 4950, "name": "帝皇之戎", "limit": "限3", "archetypes": ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"]},
    ]


class TestSpecialBuildsPython(unittest.TestCase):
    def test_arch_cn_labels_complete(self) -> None:
        expected = {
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
        for k, v in expected.items():
            self.assertEqual(evolve_builds.ARCH_CN.get(k), v)
            self.assertEqual(analyze_teacher_meta.ARCH_CN.get(k), v)

    def test_evolve_builds_make_random_team_build_enforces_whitelist(self) -> None:
        roster = _synthetic_special_roster()
        rng = np.random.default_rng(20261209)
        team = [0, 1, 2, 3, 4, 5]

        seen_4677: set[str] = set()
        seen_4186: set[str] = set()
        seen_3311: set[str] = set()

        for _ in range(150):
            suit, title, specs = evolve_builds._make_random_team_build(rng, roster, team, {})
            self.assertIn(suit, evolve_builds.SUITS)
            self.assertIn(title, evolve_builds.TITLES)
            self.assertEqual(len(specs), 6)

            # 3056 & 3637 strictly locked to press_def
            self.assertEqual(specs[0]["archetype"], "press_def")
            self.assertEqual(specs[1]["archetype"], "press_def")

            # 4677 strictly within its 3 star archetypes
            a4677 = specs[2]["archetype"]
            self.assertIn(a4677, {"star_spec_bulk", "star_phys_bulk", "star_pure_bulk"})
            seen_4677.add(a4677)

            # Normal monsters & legacy entry without `archetypes` use default 4 archetypes
            a4186 = specs[3]["archetype"]
            a3311 = specs[4]["archetype"]
            self.assertIn(a4186, evolve_builds.ARCHETYPES)
            self.assertIn(a3311, evolve_builds.ARCHETYPES)
            seen_4186.add(a4186)
            seen_3311.add(a3311)

        self.assertEqual(seen_4677, {"star_spec_bulk", "star_phys_bulk", "star_pure_bulk"})
        self.assertEqual(seen_4186, set(evolve_builds.ARCHETYPES))
        self.assertEqual(seen_3311, set(evolve_builds.ARCHETYPES))

    def test_analyze_teacher_meta_sampling_and_aggregation_with_variable_archetypes(self) -> None:
        roster = _synthetic_special_roster()
        rng = np.random.default_rng(77)
        team_a = [0, 1, 2, 3, 4, 5]
        team_b = [5, 4, 3, 2, 1, 0]

        meta = []
        results = []
        for g in range(30):
            sa, tla, ba = analyze_teacher_meta._sample_random_build_for_team(rng, team_a, roster=roster)
            sb, tlb, bb = analyze_teacher_meta._sample_random_build_for_team(rng, team_b, roster=roster)
            self.assertEqual(ba[0]["archetype"], "press_def")
            self.assertEqual(ba[1]["archetype"], "press_def")
            self.assertIn(ba[2]["archetype"], {"star_spec_bulk", "star_phys_bulk", "star_pure_bulk"})
            meta.append({"ta": team_a, "tb": team_b, "sa": sa, "tla": tla, "ba": ba, "sb": sb, "tlb": tlb, "bb": bb})
            results.append({"id": g, "outcome": "A" if g % 2 == 0 else "B", "steps": 12})

        agg = analyze_teacher_meta._aggregate_stage(roster, meta, results)
        # Per-monster archetype arrays have variable lengths matching each monster's whitelist
        self.assertEqual(len(agg["mon_arch_w"][0]), 1)  # 3056
        self.assertEqual(len(agg["mon_arch_w"][1]), 1)  # 3637
        self.assertEqual(len(agg["mon_arch_w"][2]), 3)  # 4677
        self.assertEqual(len(agg["mon_arch_w"][3]), 5)  # 4186
        self.assertEqual(int(agg["mon_arch_c"][0][0]), 60)
        self.assertEqual(int(agg["mon_arch_c"][1][0]), 60)
        self.assertEqual(int(agg["mon_arch_c"][2].sum()), 60)

    def test_live_bridge_info_exposes_special_archetypes_for_evolve_builds(self) -> None:
        proc = subprocess.Popen(
            ["node", str(RL_DIR / "bridge.mjs"), "--envs", "1", "--team-size", "6"],
            cwd=str(ROOT_DIR),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        try:
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(json.dumps({"cmd": "info"}) + "\n")
            proc.stdin.flush()
            info = json.loads(proc.stdout.readline())
            self.assertTrue(info.get("ok"))
            self.assertGreaterEqual(info["dims"]["fighter"], 112)
            by_id = {int(r["id"]): r for r in info["roster"]}
            self.assertEqual(by_id[3056]["archetypes"], ["press_def"])
            self.assertEqual(by_id[3637]["archetypes"], ["press_def"])
            self.assertEqual(by_id[4677]["archetypes"], ["star_spec_bulk", "star_phys_bulk", "star_pure_bulk"])
            self.assertEqual(by_id[4800]["archetypes"], ["wuji_twocorner", "atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"])
            self.assertEqual(by_id[4995]["archetypes"], ["xuanwu_def"])
            self.assertEqual(by_id[3986]["archetypes"], ["bulk", "hp_spd", "atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp"])
            self.assertEqual(by_id[4186]["archetypes"], ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"])

            # Feed real bridge roster directly into _make_random_team_build
            rng = np.random.default_rng(1234)
            team = [by_id[3056]["idx"], by_id[3637]["idx"], by_id[4677]["idx"], by_id[4186]["idx"]]
            for _ in range(40):
                _, _, specs = evolve_builds._make_random_team_build(rng, info["roster"], team, {})
                self.assertEqual(specs[0]["archetype"], "press_def")
                self.assertEqual(specs[1]["archetype"], "press_def")
                self.assertIn(specs[2]["archetype"], {"star_spec_bulk", "star_phys_bulk", "star_pure_bulk"})
                self.assertIn(specs[3]["archetype"], evolve_builds.ARCHETYPES)

            # Role-driven trainability & resistance constraints in bridge info
            self.assertEqual(by_id[4354]["role"], "core")
            self.assertTrue(by_id[4354]["trainableBuild"])
            self.assertIsNone(by_id[4354]["fixedResistance"])
            self.assertEqual(by_id[4354]["archetypes"], ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"])
            self.assertEqual(by_id[4661]["role"], "sparring")
            self.assertFalse(by_id[4661]["trainableBuild"])
            self.assertEqual(by_id[4661]["fixedResistance"]["primary"], "疲惫")

            team_role = [by_id[4354]["idx"], by_id[4661]["idx"], by_id[4004]["idx"]]
            seen_4354_arch: set[str] = set()
            seen_4354_res: set[str] = set()
            for _ in range(60):
                _, _, specs = evolve_builds._make_random_team_build(rng, info["roster"], team_role, {})
                seen_4354_arch.add(specs[0]["archetype"])
                seen_4354_res.add(specs[0]["primaryRes"])
                # Sparring 4661 stays locked
                self.assertEqual(specs[1]["archetype"], "wuwei_sum")
                self.assertEqual(specs[1]["primaryRes"], "疲惫")
                self.assertEqual(specs[1]["secondaryRes"], "害怕")
                # 4004 never picks 麻痹
                self.assertNotEqual(specs[2]["primaryRes"], "麻痹")
                self.assertNotEqual(specs[2]["secondaryRes"], "麻痹")
            self.assertGreaterEqual(len(seen_4354_arch), 3)
            self.assertGreaterEqual(len(seen_4354_res), 4)

            # Lock-archetypes (resist_only) mode: EV/mintmark locked to defaultArchetype, resistance still varies
            seen_4354_arch_locked: set[str] = set()
            seen_4354_res_locked: set[str] = set()
            seen_4186_arch_locked: set[str] = set()
            team_lock = [by_id[4354]["idx"], by_id[4186]["idx"], by_id[4677]["idx"]]
            for _ in range(50):
                _, _, specs = evolve_builds._make_random_team_build(
                    rng, info["roster"], team_lock, {}, lock_archetypes=True
                )
                seen_4354_arch_locked.add(specs[0]["archetype"])
                seen_4354_res_locked.add(specs[0]["primaryRes"])
                seen_4186_arch_locked.add(specs[1]["archetype"])
                self.assertEqual(specs[2]["archetype"], by_id[4677]["defaultArchetype"])
            self.assertEqual(seen_4354_arch_locked, {by_id[4354]["defaultArchetype"]})
            self.assertEqual(seen_4186_arch_locked, {by_id[4186]["defaultArchetype"]})
            self.assertGreaterEqual(len(seen_4354_res_locked), 4)
        finally:
            if proc.stdin:
                proc.stdin.close()
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
