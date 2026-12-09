"""Unit tests for Chongju (重聚巅峰) replay parser and convergence analyzer."""

from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from analyze_chongju_records import (
    analyze_battles,
    load_chongju_directory,
    parse_chongju_file,
)


_RECORDS_DIR = Path(os.environ.get("SEER_PEAK_RECORDS_DIR", ""))
SAMPLE_REAL_FILE = Path(os.environ.get("SEER_CHONGJU_SAMPLE_PVP", ""))
SAMPLE_PVE_FILE = Path(os.environ.get("SEER_CHONGJU_SAMPLE_PVE", ""))


class ChongjuRecordAnalyzerTests(unittest.TestCase):
    def test_parse_real_49turn_pvp_battle(self) -> None:
        if not (SAMPLE_REAL_FILE.is_file()):
            self.skipTest("Set SEER_CHONGJU_SAMPLE_PVP to a local Chongju PVP log file to run this integration test")
        b = parse_chongju_file(SAMPLE_REAL_FILE)
        self.assertIsNotNone(b)
        assert b is not None
        self.assertFalse(b.is_pve)
        self.assertEqual(b.opponent_id, "100000001")
        self.assertEqual(b.result, "loss")
        self.assertEqual(b.total_turns, 49)
        self.assertEqual(b.self_lead, "圣光格劳瑞")
        self.assertEqual(b.enemy_lead, "无极圣武")
        self.assertEqual(len(b.opponent_carried), 12)
        self.assertEqual(b.enemy_banned, ["圣灵谱尼", "天启帝君", "镇世·乔特鲁德"])

        self.assertEqual(len(b.self_turns), 49)
        self.assertEqual(len(b.enemy_turns), 49)

        # Turn 11 uses skill, Turn 12 & 13 resolve pending item into `item`.
        t11, t12, t13, t15, t16, t22 = (
            b.self_turns[10],
            b.self_turns[11],
            b.self_turns[12],
            b.self_turns[14],
            b.self_turns[15],
            b.self_turns[21],
        )
        self.assertEqual((t11.turn, t11.action_kind, t11.action_name), (11, "skill", "神驰万钧"))
        self.assertEqual((t12.turn, t12.action_kind, t12.action_name), (12, "item", "超级体力药剂[300014]"))
        self.assertEqual((t13.turn, t13.action_kind, t13.action_name), (13, "item", "超级体力药剂[300014]"))

        # Turn 15 KO -> Turn 16 forced KO switch to 混沌地王莱茵哈特 casting 王·天乖陆离.
        self.assertTrue(t15.died)
        self.assertEqual((t16.turn, t16.pet, t16.entered_via, t16.action_kind), (16, "混沌地王莱茵哈特", "ko_switch", "skill"))

        # Turn 22 voluntary switch from 天启帝君 -> 圣灵谱尼.
        self.assertEqual(
            (t22.turn, t22.entered_via, t22.switched_from, t22.action_kind, t22.action_name),
            (22, "voluntary_switch", "天启帝君", "switch", "圣灵谱尼"),
        )

    def test_pve_filtering_and_rule_convergence(self) -> None:
        if not (SAMPLE_REAL_FILE.is_file() and SAMPLE_PVE_FILE.is_file()):
            self.skipTest("Set SEER_CHONGJU_SAMPLE_PVP and SEER_CHONGJU_SAMPLE_PVE to run this integration test")
        pve = parse_chongju_file(SAMPLE_PVE_FILE)
        self.assertIsNotNone(pve)
        assert pve is not None
        self.assertTrue(pve.is_pve)

        # Synthetic 8 identical PVP battles -> recent 5 games should discover 0 new rules and converge.
        real_raw = SAMPLE_REAL_FILE.read_bytes().decode("gb18030")
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            for i in range(8):
                fn = tmp_dir / f"失败000000000-2026年12月8日21时{i:02d}分00秒.txt"
                fn.write_bytes(real_raw.encode("gb18030"))
            # Add one [0] PVE file that must be excluded by default.
            (tmp_dir / "胜利000000000-2026年12月8日21时59分00秒.txt").write_bytes(
                SAMPLE_PVE_FILE.read_bytes()
            )
            battles, stats = load_chongju_directory(tmp_dir)
            self.assertEqual(stats["valid_pvp"], 8)
            self.assertEqual(stats["pve_skipped"], 1)
            summary = analyze_battles(battles, side_filter="self")
            self.assertEqual(summary["convergence"]["recent_5g_new_rules"], 0)
            self.assertGreater(summary["discovery_curve"][0]["new_rules"], 0)
            self.assertEqual(summary["discovery_curve"][-1]["new_rules"], 0)


if __name__ == "__main__":
    unittest.main()
