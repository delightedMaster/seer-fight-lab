"""Unit tests for Win32 Auto-Clicker planner, profile persistence, and c2s_action_ack closed loop."""
from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from auto_clicker import (
    AutoClickController,
    AutoClickProfile,
    SeerWindowInfo,
    map_pet_slot_to_ui_index,
    plan_click_sequence,
)


def _make_full_profile(path: Path, *, pet_panel_mode: str = "fixed6") -> AutoClickProfile:
    prof = AutoClickProfile(path)
    prof.settings["pet_panel_mode"] = pet_panel_mode
    prof.settings["initial_delay_turn_s"] = 0.02
    prof.settings["initial_delay_fast_s"] = 0.02
    prof.settings["retry_interval_s"] = 0.08
    prof.settings["step_gap_ms"] = 10
    prof.settings["use_pixel_ready_check"] = False
    for i in range(5):
        prof.set_point(f"skill_{i}", 0.15 + 0.12 * i, 0.85, rgb=(40, 120, 200), ref_size=(1280, 720))
    prof.set_point("pet_btn", 0.78, 0.90)
    for i in range(6):
        prof.set_point(f"pet_slot_{i}", 0.18 + 0.11 * i, 0.72)
    prof.set_point("item_btn", 0.85, 0.90)
    prof.set_point("item_hp_tab", 0.25, 0.55)
    prof.set_point("item_hp_slot", 0.35, 0.65)
    prof.set_point("item_pp_tab", 0.40, 0.55)
    prof.set_point("item_pp_slot", 0.50, 0.65)
    prof.save()
    return prof


def _fake_win() -> SeerWindowInfo:
    return SeerWindowInfo(
        hwnd=12345,
        pid=9999,
        title="赛尔号",
        process_name="Seer.exe",
        window_rect=(100, 100, 1380, 820),
        client_rect=(100, 100, 1380, 820),
    )


class AutoClickerTests(unittest.TestCase):
    def test_profile_roundtrip_and_summary(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "prof.json"
            prof = _make_full_profile(p)
            self.assertTrue(prof.has_skills())
            self.assertTrue(prof.has_switches())
            self.assertTrue(prof.has_hp_item())
            self.assertTrue(prof.has_pp_item())

            reloaded = AutoClickProfile(p)
            self.assertEqual(reloaded.ref_size, (1280, 720))
            self.assertAlmostEqual(reloaded.get_point("item_hp_slot")["rx"], 0.35, places=4)
            self.assertIn("技5/5", reloaded.summary_text())
            self.assertIn("血药✓", reloaded.summary_text())
            self.assertIn("蓝药✓", reloaded.summary_text())

    def test_pet_slot_mapping_fixed6_and_bench5(self):
        # fixed6 keeps 0..5 as-is
        self.assertEqual([map_pet_slot_to_ui_index(i, 2, "fixed6") for i in range(6)], [0, 1, 2, 3, 4, 5])
        # bench5 hides active slot 2 -> [0, 1, None, 2, 3, 4]
        self.assertEqual([map_pet_slot_to_ui_index(i, 2, "bench5") for i in range(6)], [0, 1, None, 2, 3, 4])

    def test_plan_click_sequence_skills_switches_and_items(self):
        with tempfile.TemporaryDirectory() as td:
            prof = _make_full_profile(Path(td) / "prof.json", pet_panel_mode="bench5")

            # Normal skill & fifth skill -> single click
            pl0 = plan_click_sequence(0, "battle", prof, active_slot=0, label="技能1")
            self.assertTrue(pl0.ok)
            self.assertEqual(pl0.expected_cmd, 2405)
            self.assertEqual([s.key for s in pl0.steps], ["skill_0"])
            self.assertEqual([s.gesture for s in pl0.steps], ["click"])

            pl4 = plan_click_sequence(4, "battle", prof, active_slot=0, label="第五")
            self.assertTrue(pl4.ok)
            self.assertEqual([s.key for s in pl4.steps], ["skill_4"])
            self.assertEqual([s.gesture for s in pl4.steps], ["click"])

            # Voluntary switch in battle phase clicks pet_btn first, then drag_up on pet_slot; active=1, target slot=3 -> bench index 2
            sw_vol = plan_click_sequence(7 + 3, "battle", prof, active_slot=1, label="切:3号位")
            self.assertTrue(sw_vol.ok)
            self.assertEqual(sw_vol.expected_cmd, 2407)
            self.assertEqual([s.key for s in sw_vol.steps], ["pet_btn", "pet_slot_2"])
            self.assertEqual([s.gesture for s in sw_vol.steps], ["click", "drag_up"])

            # Forced switch after faint skips pet_btn (Unity auto-opens pet drawer) and uses drag_up
            sw_forced = plan_click_sequence(7 + 3, "switch", prof, active_slot=1, label="强切:3号位")
            self.assertTrue(sw_forced.ok)
            self.assertEqual([s.key for s in sw_forced.steps], ["pet_slot_2"])
            self.assertEqual([s.gesture for s in sw_forced.steps], ["drag_up"])

            # Items (+250HP / +20PP) default to drag_up on the potion slot (Unity checkLimit > 75px)
            hp_plan = plan_click_sequence(5, "battle", prof, active_slot=0, label="体力药 (+250HP)")
            self.assertTrue(hp_plan.ok)
            self.assertEqual(hp_plan.expected_cmd, 2406)
            self.assertEqual([s.key for s in hp_plan.steps], ["item_btn", "item_hp_tab", "item_hp_slot"])
            self.assertEqual([s.gesture for s in hp_plan.steps], ["click", "click", "drag_up"])

            # Switching confirm_gesture to double_click updates pet & potion slots to fast double_click (<=0.2s)
            prof.settings["confirm_gesture"] = "double_click"
            pp_plan = plan_click_sequence(6, "battle", prof, active_slot=0, label="活力药 (+20PP)")
            self.assertTrue(pp_plan.ok)
            self.assertEqual([s.key for s in pp_plan.steps], ["item_btn", "item_pp_tab", "item_pp_slot"])
            self.assertEqual([s.gesture for s in pp_plan.steps], ["click", "click", "double_click"])

            # Disable auto items -> blocked gracefully
            prof.settings["auto_use_items"] = False
            hp_blocked = plan_click_sequence(5, "battle", prof, active_slot=0, label="体力药 (+250HP)")
            self.assertFalse(hp_blocked.ok)
            self.assertIn("手动", hp_blocked.blocked_reason)

    def test_closed_loop_auto_retry_and_c2s_ack_dedup(self):
        with tempfile.TemporaryDirectory() as td:
            prof = _make_full_profile(Path(td) / "prof.json")
            clicks: list[tuple[int, int]] = []
            click_ev = threading.Event()
            statuses: list[str] = []

            def fake_click(x, y, **_kw):
                clicks.append((x, y))
                click_ev.set()
                return True

            ctrl = AutoClickController(
                prof,
                on_status=lambda text, _c: statuses.append(text),
                click_fn=fake_click,
                window_fn=_fake_win,
                cursor_fn=lambda: (500, 500),
            )
            ctrl.set_mode("auto")

            adv = {
                "battle_id": 101,
                "round": 1,
                "trigger": "battle_begin",
                "phase": "battle",
                "ui": {"self_active": {"name": "帝录天锋"}, "self_active_slot": 0, "self_in_vocab": True, "enemy_in_vocab": True},
                "recommendations": [
                    {"action": 2, "kind": "skill", "label": "喰锋引录 (PP:6)", "prob": 0.72, "meta": {"kind": "skill", "skill_id": 29352}},
                    {"action": 4, "kind": "skill", "label": "第五:绝锋", "prob": 0.28, "meta": {"kind": "skill", "skill_id": 38393}},
                ],
            }
            ctrl.on_advice(adv)
            self.assertTrue(click_ev.wait(2.0), "Expected auto click to fire")
            self.assertGreaterEqual(len(clicks), 1)

            # Simulate c2s_action_ack arriving from seerlog.capture
            ctrl.on_c2s_ack({"type": "c2s_action_ack", "cmd": 2405, "kind": "skill", "skill_id": 29352, "skill_name": "喰锋引录"})
            time.sleep(0.15)
            clicks_after_ack = len(clicks)

            # Re-delivering the exact same round/phase must NOT click again
            ctrl.on_advice(adv)
            time.sleep(0.15)
            self.assertEqual(len(clicks), clicks_after_ack)
            self.assertEqual(ctrl.stats["acks"], 1)
            self.assertEqual(ctrl.stats["mismatches"], 0)
            ctrl.close()

    def test_item_potion_drift_detection_and_skill_mismatch(self):
        with tempfile.TemporaryDirectory() as td:
            prof = _make_full_profile(Path(td) / "prof.json")
            statuses: list[str] = []
            ev = threading.Event()

            def fake_click(x, y, **_kw):
                ev.set()
                return True

            ctrl = AutoClickController(
                prof,
                on_status=lambda text, _c: statuses.append(text),
                click_fn=fake_click,
                window_fn=_fake_win,
                cursor_fn=lambda: (500, 500),
            )
            ctrl.set_mode("step")

            adv_hp = {
                "battle_id": 202,
                "round": 3,
                "trigger": "turn_end",
                "phase": "battle",
                "ui": {"self_active": {"name": "艾夏拉"}, "self_active_slot": 2},
                "recommendations": [
                    {"action": 5, "kind": "item", "label": "体力药 (+250HP)", "prob": 0.61, "meta": {"kind": "item", "item": "hp"}},
                ],
            }
            ctrl.on_advice(adv_hp)
            self.assertTrue(ctrl.execute_rec_index(0))
            self.assertTrue(ev.wait(1.5))

            # First c2s 2406 locks the user's calibrated 250HP potion ID (e.g. 300013)
            ctrl.on_c2s_ack({"type": "c2s_action_ack", "cmd": 2406, "kind": "item", "item_id": 300013, "item_name": "超级体力药剂"})
            self.assertEqual(prof.settings["expected_hp_item_id"], 300013)
            self.assertEqual(ctrl.stats["mismatches"], 0)

            # Next turn, suppose 250HP potion ran out and shifted -> client sends a different potion ID (300011)
            ev.clear()
            adv_hp_r4 = {**adv_hp, "round": 4}
            ctrl.on_advice(adv_hp_r4)
            self.assertTrue(ctrl.execute_rec_index(0))
            self.assertTrue(ev.wait(1.5))
            ctrl.on_c2s_ack({"type": "c2s_action_ack", "cmd": 2406, "kind": "item", "item_id": 300011, "item_name": "中级体力药剂"})
            self.assertEqual(ctrl.stats["mismatches"], 1)
            self.assertTrue(any("药剂漂移" in s for s in statuses), statuses)

            # Emergency stop returns cleanly to manual mode
            ctrl.emergency_stop()
            self.assertEqual(ctrl.mode, "manual")
            ctrl.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
