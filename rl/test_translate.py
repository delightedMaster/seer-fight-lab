"""Unit tests for the capture-to-RL translation layer (`translate.mjs` + `capture_translator.py`)."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from capture_translator import (
    CaptureTranslator,
    LiveAdvisorEngine,
    adapt_obs_batch,
    evaluate_battle_with_checkpoint,
)


def _sample_battle() -> dict:
    res_enabled = {
        "enabled": True,
        "resist_state": 2,
        "resist_all": 5,
        "crit": {"level": 30, "adj": 0, "pct": 35},
        "regular": {"level": 30, "adj": 0, "pct": 35},
        "percent": {"level": 30, "adj": 0, "pct": 35},
        "ctl": [
            {"idx": 6, "name": "害怕", "level": 30, "adj": 0, "pct": 55},
            {"idx": 7, "name": "疲惫", "level": 8, "adj": 0, "pct": 18},
            {"idx": 8, "name": "睡眠", "level": 0, "adj": 0, "pct": 10},
        ],
        "weak": [],
    }
    return {
        "battle_id": 101,
        "be_challenged": 0,
        "players": {
            "player": {
                "user_id": 1,
                "suit": {"id": 447, "name": "晨曦之星战甲"},
                "pets": [
                    {
                        "pet_id": 4903, "name": "帝录天锋", "level": 100, "hp": 1000, "max_hp": 1000,
                        "catch_time": 1001,
                        "skills": [{"id": 34897, "pp": 20}, {"id": 27496, "pp": 5}, {"id": 27497, "pp": 5}, {"id": 34899, "pp": 5}, {"id": 37295, "pp": 5}],
                        "resistance": res_enabled,
                    },
                    {
                        "pet_id": 3788, "name": "混元天尊", "level": 100, "hp": 1100, "max_hp": 1100,
                        "catch_time": 1002,
                        "skills": [{"id": 10001, "pp": 10}],
                        "resistance": res_enabled,
                    },
                ],
            },
            "enemy": {
                "user_id": 2,
                "suit": {"id": 462, "name": "影翼裁决"},
                "pets": [
                    {
                        "pet_id": 3673, "name": "艾夏拉", "level": 100, "hp": 1080, "max_hp": 1080,
                        "catch_time": 2001,
                        "skills": [{"id": 27496, "pp": 10}],
                        "resistance": res_enabled,
                    },
                    {
                        "pet_id": 3847, "name": "魂帝·天循道", "level": 100, "hp": 1200, "max_hp": 1200,
                        "catch_time": 2002,
                        "skills": [{"id": 27497, "pp": 10}],
                        "resistance": res_enabled,
                    },
                ],
            },
        },
        "events": [{"type": "battle_begin", "player_pet": 4903, "enemy_pet": 3673}],
        "turns": [
            {
                "turn": 1,
                "actions": [
                    {"action_type": "skill", "side": "player", "skill_id": 27496, "damage": 300, "priority": 0},
                    {"action_type": "skill", "side": "enemy", "skill_id": 27496, "damage": 400, "priority": 0},
                ],
                "hp": {
                    "player": {"pet_id": 4903, "hp": 0, "max_hp": 1000},
                    "enemy": {"pet_id": 3673, "hp": 780, "max_hp": 1080},
                },
                "state": {
                    "player": {"pet_id": 4903, "hp": 0, "max_hp": 1000, "stages": {"atk": 2}, "statuses": [{"id": 21, "name": "异常免疫", "turns": 2}]},
                    "enemy": {"pet_id": 3673, "hp": 780, "max_hp": 1080, "stages": {"spd": -1}, "statuses": [{"id": 6, "name": "害怕", "turns": 1}], "special": {"shield": 300}},
                },
            },
            {
                "turn": 2,
                "actions": [
                    {"action_type": "switch", "side": "player", "to_pet_id": 3788, "to_catch_time": 1002, "hp": 1100, "max_hp": 1100},
                    {"action_type": "skill", "side": "player", "skill_id": 10001, "damage": 500, "priority": 1},
                    {"action_type": "switch", "side": "enemy", "to_pet_id": 3847, "to_catch_time": 2002, "hp": 1200, "max_hp": 1200},
                ],
                "hp": {
                    "player": {"pet_id": 3788, "hp": 1100, "max_hp": 1100},
                    "enemy": {"pet_id": 3847, "hp": 700, "max_hp": 1200},
                },
                "state": {
                    "player": {"pet_id": 3788, "hp": 1100, "max_hp": 1100, "signs": [{"id": 33, "lv": 0, "rounds": 0, "sp_value": 500}]},
                    "enemy": {"pet_id": 3847, "hp": 700, "max_hp": 1200},
                },
            },
        ],
        "result": {"winner": "player"},
    }


class TranslateTests(unittest.TestCase):
    def test_fow_masking_and_forced_switch_split(self):
        battle = _sample_battle()
        with CaptureTranslator() as tr:
            live_res = tr.encode_battle(battle, side="player", obs_mode="live")
            full_res = tr.encode_battle(battle, side="player", obs_mode="full")

        # Turn 1 (normal) + Turn 2 splits into forced switch (`phase=switch`) + skill (`phase=battle`)
        self.assertEqual(len(live_res["steps"]), 3)
        s0, s1_sw, s1_atk = live_res["steps"]
        self.assertEqual((s0["round"], s0["phase"], s0["taken_action"]), (1, "battle", 1))
        self.assertEqual((s1_sw["round"], s1_sw["phase"], s1_sw["taken_action"]), (2, "switch", 8))
        self.assertEqual((s1_atk["round"], s1_atk["phase"], s1_atk["taken_action"]), (2, "battle", 0))

        # Live mode hides enemy bench slot 1 at Round 1: fighter_ids[3] == 0 & resistance[66..71] == 0
        self.assertEqual(s0["revealed_slots"], [True, False])
        self.assertEqual(s0["obs"]["fighter_ids"][3], 0)
        self.assertEqual(s0["obs"]["fighters"][3][66:72], [0.0] * 6)
        self.assertEqual(s0["obs"]["fighters"][0][64], 1.0)  # player suit chenxi_zhixing encoded at slot 64
        self.assertEqual(s0["obs"]["fighters"][0][65], 0.0)
        self.assertEqual(s0["obs"]["fighters"][3][64], 0.0)
        self.assertEqual(s0["obs"]["fighters"][3][65], 1.0)  # enemy suit yingyi_caijue visible on bench
        # Starter enemy 3673 (slot 0) IS revealed with encoded core resistances [睡眠10, 害怕55, 疲惫18]
        foe0 = s0["obs"]["fighters"][2]
        self.assertAlmostEqual(foe0[66], 10 / 55, places=5)  # CORE_RES_IDS[0] = 8 (睡眠)
        self.assertAlmostEqual(foe0[67], 55 / 55, places=5)  # CORE_RES_IDS[1] = 7 (害怕)
        self.assertAlmostEqual(foe0[68], 18 / 55, places=5)  # CORE_RES_IDS[2] = 6 (疲惫)

        # After Turn 1 settles, forced switch step sees foe shield + 害怕 status (index 6 -> engine status 7)
        foe0_t2 = s1_sw["obs"]["fighters"][2]
        self.assertAlmostEqual(foe0_t2[5], 300 / 1000, places=5)
        self.assertGreater(foe0_t2[28 + 7 - 1], 0.0)

        # Full mode reveals enemy bench slot 1 at Round 1
        self.assertGreater(full_res["steps"][0]["obs"]["fighter_ids"][3], 0)

    def test_adapt_obs_batch_dims(self):
        battle = _sample_battle()
        with CaptureTranslator() as tr:
            res = tr.encode_battle(battle, side="player", obs_mode="live")
        obs_list = [s["obs"] for s in res["steps"]]
        b24 = adapt_obs_batch(obs_list, global_dim=24, fighter_dim=90, action_dim=34)
        self.assertEqual(b24.global_feat.shape, (3, 24))
        self.assertEqual(b24.fighters.shape, (3, 4, 90))
        self.assertEqual(b24.actions.shape, (3, 9, 34))

    def test_real_capture_with_live_checkpoint(self):
        battle_path = Path(r"./local-captures/sample_battle.json")
        ckpt_path = RL_DIR / "checkpoints_30p_6v6_live" / "best_6v6.pt"
        if not (battle_path.exists() and ckpt_path.exists()):
            self.skipTest("Real capture or live checkpoint not present")
        with tempfile.TemporaryDirectory() as td:
            npz_path = Path(td) / "traj.npz"
            rep = evaluate_battle_with_checkpoint(battle_path, ckpt_path, side="player", obs_mode="live", out_npz=npz_path)
            self.assertEqual(rep["model_dims"], (24, 90, 34))
            self.assertEqual(rep["num_steps"], 53)  # 49 turns + 4 forced switches
            # Round 6 forced switch + post-switch skill should now both be present
            r6 = [s for s in rep["steps"] if s["round"] == 6]
            self.assertEqual([s["phase"] for s in r6], ["switch", "battle"])
            self.assertGreaterEqual(rep["decided_steps"], 28)
            self.assertTrue(npz_path.exists())

    def test_live_advisor_engine_snapshots(self):
        ckpt_path = RL_DIR / "checkpoints_30p_6v6_live" / "best_6v6.pt"
        if not ckpt_path.exists():
            self.skipTest("Live checkpoint not present")
        battle = _sample_battle()
        mid_base = {k: v for k, v in battle.items() if k != "result"}
        mid_base["result"] = None
        with LiveAdvisorEngine(ckpt_path, side="player", obs_mode="live") as eng:
            # 1. Opening battle_begin (R1)
            r1 = eng.advise_snapshot({
                **mid_base,
                "turns": [],
                "_live": {"trigger": "battle_begin"},
            })
            self.assertEqual((r1["round"], r1["phase"]), (1, "battle"))
            self.assertIsNotNone(r1["win_prob"])
            self.assertGreaterEqual(len(r1["recommendations"]), 1)
            self.assertTrue(r1["ui"]["enemy_active"]["resistance"]["enabled"])
            self.assertEqual(len(r1["ui"]["enemy_slots"]), 2)
            self.assertFalse(r1["ui"]["enemy_slots"][1]["revealed"])

            # 2. After Turn 1 leaves player hp=0 -> forced switch UI
            mid_t1 = json.loads(json.dumps(mid_base))
            mid_t1["players"]["player"]["pets"][0]["hp"] = 0
            r2_sw = eng.advise_snapshot({
                **mid_t1,
                "turns": battle["turns"][:1],
                "_live": {"trigger": "turn_end", "turn": 1},
            })
            self.assertEqual((r2_sw["round"], r2_sw["phase"]), (2, "switch"))
            self.assertTrue(all(rec["kind"] == "switch" for rec in r2_sw["recommendations"]))

    def test_default_checkpoint_and_edge_cases(self):
        import math
        import overlay_advisor as oa

        cands = [
            RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt",
            RL_DIR / "checkpoints_v5_refresh_300upd" / "champion_6v6.pt",
            RL_DIR / "checkpoints_v5_refresh_300upd" / "best_6v6.pt",
            RL_DIR / "checkpoints_v5_refresh_300upd" / "latest_6v6.pt",
            RL_DIR / "checkpoints_45p_6v6_v5_dualpool" / "champion_6v6.pt",
            RL_DIR / "checkpoints_45p_6v6_v5_dualpool" / "best_6v6.pt",
            RL_DIR / "checkpoints_45p_6v6_v5_dualpool" / "latest_6v6.pt",
            RL_DIR / "checkpoints_37p_6v6_v4_h6" / "champion_6v6.pt",
            RL_DIR / "checkpoints_37p_6v6_v4_h6" / "upd0950_6v6.pt",
            RL_DIR / "checkpoints_37p_6v6_v4_h6" / "latest_6v6.pt",
        ]
        v3_ckpt = RL_DIR / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
        expected = next((p for p in cands if p.exists()), v3_ckpt)
        if not expected.exists():
            self.skipTest("No V6/V5.1/V5/V4/V3 live checkpoint present")
        self.assertEqual(oa.DEFAULT_CKPT.resolve(), expected.resolve())
        is_modern = (
            expected.parent.name in ("sports", "wild")
            or expected.parent.name.endswith(("v5_refresh_300upd", "v5_dualpool", "v4_h6"))
        )
        allowed_dims = {(46, 173, 34), (42, 171, 34), (42, 163, 34), (42, 156, 34), (34, 122, 34)} if is_modern else {(34, 112, 34)}

        battle = _sample_battle()
        mid_base = {k: v for k, v in battle.items() if k != "result"}
        mid_base["result"] = None

        with LiveAdvisorEngine(oa.DEFAULT_CKPT, side="player", obs_mode="live") as eng:
            self.assertIn(
                (eng.cfg["global_dim"], eng.cfg["fighter_dim"], eng.cfg["action_dim"]),
                allowed_dims,
            )
            # Empty-pet early packet guard must not crash
            empty_res = eng.advise_snapshot({
                "battle_id": 0,
                "players": {"player": {"pets": []}, "enemy": {"pets": []}},
                "events": [{"type": "battle_begin", "player_pet": 4903, "enemy_pet": 3673}],
                "turns": [],
                "_live": {"trigger": "battle_begin"},
            })
            self.assertEqual(empty_res["phase"], "ready")
            self.assertIsNone(empty_res["win_prob"])

            # Normal R1 advice
            r1 = eng.advise_snapshot({**mid_base, "turns": [], "_live": {"trigger": "battle_begin"}})
            self.assertEqual((r1["round"], r1["phase"]), (1, "battle"))
            self.assertTrue(math.isfinite(r1["win_prob"]) and 0.0 <= r1["win_prob"] <= 1.0)
            self.assertGreaterEqual(len(r1["recommendations"]), 1)
            for rec in r1["recommendations"]:
                self.assertTrue(math.isfinite(rec["prob"]) and 0.0 <= rec["prob"] <= 1.0)

            # Forced switch R2 advice
            mid_t1 = json.loads(json.dumps(mid_base))
            mid_t1["players"]["player"]["pets"][0]["hp"] = 0
            r2_sw = eng.advise_snapshot({**mid_t1, "turns": battle["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}})
            self.assertEqual((r2_sw["round"], r2_sw["phase"]), (2, "switch"))
            self.assertTrue(all(rec["kind"] == "switch" for rec in r2_sw["recommendations"]))

    def test_dual_model_sports_wild_hot_swap(self):
        import overlay_advisor as oa

        sp_ckpt = RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"
        wd_ckpt = RL_DIR / "checkpoints_v6_67p" / "wild" / "champion_6v6.pt"
        if not (sp_ckpt.exists() and wd_ckpt.exists()):
            self.skipTest("V6 dual checkpoints not present")
        self.assertEqual(oa.DEFAULT_CKPT.resolve(), sp_ckpt.resolve())
        self.assertIsNotNone(oa.DEFAULT_WILD_CKPT)
        self.assertEqual(oa.DEFAULT_WILD_CKPT.resolve(), wd_ckpt.resolve())

        battle = _sample_battle()
        snap = {k: v for k, v in battle.items() if k != "result"}
        snap["result"] = None
        snap["turns"] = []
        snap["_live"] = {"trigger": "battle_begin"}

        with LiveAdvisorEngine(sp_ckpt, wild_ckpt_path=wd_ckpt, side="player", obs_mode="live") as eng:
            self.assertTrue(eng.has_wild_model)
            self.assertEqual(eng.active_rule_mode, "sports")
            proc_pid = eng.translator._proc.pid
            summary_sp = eng.model_summary()
            self.assertEqual(summary_sp["rule_mode"], "sports")
            sp_upd = summary_sp["models"]["sports"]["update"]
            wd_upd = summary_sp["models"]["wild"]["update"]
            self.assertIsNotNone(sp_upd)
            self.assertIsNotNone(wd_upd)
            self.assertGreaterEqual(int(sp_upd), 0)
            self.assertGreaterEqual(int(wd_upd), 0)

            res_sp = eng.advise_snapshot(snap)
            self.assertEqual(res_sp["rule_mode"], "sports")

            # Hot-swap to wild via rule_mode without respawning translate.mjs
            res_wd = eng.advise_snapshot({**snap, "rule_mode": "wild"})
            self.assertEqual(res_wd["rule_mode"], "wild")
            self.assertEqual(eng.active_rule_mode, "wild")
            self.assertEqual(eng.meta.get("update"), wd_upd)
            self.assertEqual(eng.translator._proc.pid, proc_pid)

            # Hot-swap back to sports
            self.assertEqual(eng.set_rule_mode("arena"), "sports")
            self.assertEqual(eng.meta.get("update"), sp_upd)
            self.assertEqual(eng.translator._proc.pid, proc_pid)

    def test_live_battle_recorder_multi_battle_and_roundtrip(self):
        import overlay_advisor as oa

        ckpt_path = oa.DEFAULT_CKPT
        if not ckpt_path.exists():
            self.skipTest("Default checkpoint not present")
        battle1 = _sample_battle()
        battle1["battle_id"] = 0
        battle1["started_at"] = "2026-12-08T22:10:00"
        battle2 = _sample_battle()
        battle2["battle_id"] = 0
        battle2["started_at"] = "2026-12-08T22:15:00"

        with tempfile.TemporaryDirectory() as td, LiveAdvisorEngine(ckpt_path, side="player", obs_mode="live") as eng:
            rec = oa.LiveBattleRecorder(
                save_dir=td,
                ckpt_path=ckpt_path,
                model_dims=(eng.cfg["global_dim"], eng.cfg["fighter_dim"], eng.cfg["action_dim"]),
                obs_mode="live",
                enabled=True,
            )
            b1_base = {k: v for k, v in battle1.items() if k not in ("turns", "result")}
            snaps_b1 = [
                {**b1_base, "turns": [], "events": [], "_live": {"trigger": "battle_start"}},
                {**b1_base, "turns": [], "_live": {"trigger": "battle_begin"}},
                {**b1_base, "turns": battle1["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}},
                {**battle1, "_live": {"trigger": "battle_end"}},
                # Re-delivery of finished Battle 1 (e.g. reconnect replay) must not spawn duplicate file
                {**battle1, "_live": {"trigger": "battle_end"}},
            ]
            for s in snaps_b1:
                adv = eng.advise_snapshot(s)
                rec.record_snapshot(s, adv)
            rec.record_flag(turn=1, note="unit_test_flag")
            self.assertEqual(rec.saved_count, 1)
            f1 = rec.saved_files[0]

            # Battle 2 (also battle_id=0, different started_at) cut off mid-battle -> flushed on HUD close
            b2_base = {k: v for k, v in battle2.items() if k not in ("turns", "result")}
            s2_begin = {**b2_base, "turns": [], "_live": {"trigger": "battle_begin"}}
            s2_t1 = {**b2_base, "turns": battle2["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}}
            for s in (s2_begin, s2_t1):
                rec.record_snapshot(s, eng.advise_snapshot(s))
            rec.flush(reason="hud_closed")
            self.assertEqual(rec.saved_count, 2)
            f2 = rec.saved_files[1]
            self.assertNotEqual(f1, f2)

            d1 = json.loads(f1.read_text(encoding="utf-8"))
            self.assertNotIn("_live", d1)
            self.assertEqual(len(d1["turns"]), 2)
            self.assertEqual(d1["result"], {"winner": "player"})
            self.assertTrue(d1["_advisor_log"]["finalized"])
            self.assertEqual(d1["_advisor_log"]["finalized_reason"], "battle_end")
            self.assertEqual(len(d1["_advisor_log"]["flagged_turns"]), 1)
            # Duplicate battle_end must not duplicate advice_history entry
            self.assertEqual(len(d1["_advisor_log"]["advice_history"]), 4)

            d2 = json.loads(f2.read_text(encoding="utf-8"))
            self.assertEqual(len(d2["turns"]), 1)
            self.assertTrue(d2["_advisor_log"]["finalized"])
            self.assertEqual(d2["_advisor_log"]["finalized_reason"], "hud_closed")

            # Saved Battle 1 JSON must round-trip cleanly into offline evaluator
            rep = evaluate_battle_with_checkpoint(f1, ckpt_path, side="player", obs_mode="live")
            self.assertEqual(rep["num_steps"], 3)

    def test_live_tcp_stream_e2e_with_real_capture(self):
        import queue as qmod
        import socket
        import threading
        import time
        import overlay_advisor as oa

        battle_path = Path(r"./local-captures/sample_battle.json")
        ckpt_path = oa.DEFAULT_CKPT
        if not (battle_path.exists() and ckpt_path.exists()):
            self.skipTest("Real capture or default V3 checkpoint not present")

        battle = json.loads(battle_path.read_text(encoding="utf-8"))
        turns_all = battle.get("turns", [])
        base = {k: v for k, v in battle.items() if k not in ("turns", "result")}
        stream_snaps = [
            {**base, "turns": [], "events": [e for e in battle.get("events", []) if e.get("type") == "battle_start"], "_live": {"trigger": "battle_start"}},
            {**base, "turns": [], "events": [e for e in battle.get("events", []) if e.get("type") in ("battle_start", "battle_begin")], "_live": {"trigger": "battle_begin"}},
        ]
        # Stream first 6 turns + final full battle_end (fast & exercises forced switch at R6 + end)
        for i in range(min(6, len(turns_all))):
            stream_snaps.append({**base, "turns": turns_all[: i + 1], "_live": {"trigger": "turn_end", "turn": turns_all[i].get("turn", i + 1)}})
        stream_snaps.append({**battle, "_live": {"trigger": "battle_end"}})

        received_cmds: list[dict] = []
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.bind(("127.0.0.1", 0))
        port = srv.getsockname()[1]
        srv.listen(1)

        def _mock_hub():
            conn, _ = srv.accept()
            with conn:
                for snap in stream_snaps:
                    line = (json.dumps({"type": "battle_snapshot", "battle": snap}, ensure_ascii=False) + "\n").encode("utf-8")
                    conn.sendall(line)
                conn.settimeout(2.0)
                try:
                    data = conn.recv(4096)
                    for ln in data.decode("utf-8", "replace").splitlines():
                        if ln.strip():
                            received_cmds.append(json.loads(ln))
                except OSError:
                    pass
            srv.close()

        t = threading.Thread(target=_mock_hub, daemon=True)
        t.start()

        out_q: qmod.Queue = qmod.Queue()
        client = oa._LiveTcpClient("127.0.0.1", port, out_q)
        client.start()

        got_snaps: list[dict] = []
        deadline = time.time() + 8.0
        while len(got_snaps) < len(stream_snaps) and time.time() < deadline:
            try:
                msg = out_q.get(timeout=0.2)
            except qmod.Empty:
                continue
            if msg.get("type") == "battle_snapshot" and msg.get("battle"):
                got_snaps.append(msg["battle"])
        sent_ok = client.send_command({"cmd": "flag_turn", "turn": 6, "note": "e2e_test"})
        time.sleep(0.15)
        client.stop()
        t.join(timeout=3.0)

        self.assertTrue(sent_ok)
        self.assertEqual(len(got_snaps), len(stream_snaps))
        self.assertTrue(any(c.get("cmd") == "flag_turn" and c.get("turn") == 6 for c in received_cmds))

        with tempfile.TemporaryDirectory() as td, LiveAdvisorEngine(ckpt_path, side="player", obs_mode="live") as eng:
            rec = oa.LiveBattleRecorder(
                save_dir=td,
                ckpt_path=ckpt_path,
                model_dims=(eng.cfg["global_dim"], eng.cfg["fighter_dim"], eng.cfg["action_dim"]),
                obs_mode="live",
                enabled=True,
            )
            advices = []
            for snap in got_snaps:
                adv = eng.advise_snapshot(snap)
                advices.append(adv)
                rec.record_snapshot(snap, adv)
            rec.record_flag(6, "e2e_test")
            self.assertEqual(rec.saved_count, 1)

            saved = json.loads(rec.saved_files[0].read_text(encoding="utf-8"))
            self.assertEqual(len(saved["turns"]), len(turns_all))
            self.assertTrue(saved["_advisor_log"]["finalized"])
            self.assertEqual(saved["_advisor_log"]["model_dims"], [34, 112, 34])
            self.assertEqual(len(saved["_advisor_log"]["advice_history"]), len(stream_snaps))
            self.assertEqual(len(saved["_advisor_log"]["flagged_turns"]), 1)
            # Verify phase progression: ready -> battle* -> over and valid recommendations
            self.assertEqual(advices[0]["phase"], "ready")
            self.assertEqual(advices[1]["phase"], "battle")
            self.assertEqual(advices[-1]["phase"], "over")
            for a in advices[1:-1]:
                self.assertIsNotNone(a["win_prob"])
                self.assertTrue(0.0 <= a["win_prob"] <= 1.0)
                self.assertGreaterEqual(len(a["recommendations"]), 1)
            # Verify enemy reveal progression matches real match (R1=1 -> R4+=3)
            rev_r1 = sum(1 for sl in advices[1]["ui"]["enemy_slots"] if sl["revealed"])
            rev_r5 = sum(1 for sl in advices[5]["ui"]["enemy_slots"] if sl["revealed"])
            self.assertEqual(rev_r1, 1)
            self.assertGreaterEqual(rev_r5, 3)

    def test_real_pp_sync_drain_refill_switch_and_fow(self):
        battle = _sample_battle()
        # Simulate BattleTracker mutating players.player.pets[0].skills in place by end of battle
        # while preserving initial_skills from 2503.
        init_p0_skills = [
            {"id": 34897, "pp": 20},
            {"id": 27496, "pp": 5},
            {"id": 27497, "pp": 5},
            {"id": 34899, "pp": 5},
            {"id": 37295, "pp": 5},
        ]
        drained_p0_skills = [{"id": s["id"], "pp": 0} for s in init_p0_skills]
        refilled_p0_skills = [
            {"id": 34897, "pp": 20},
            {"id": 27496, "pp": 5},
            {"id": 27497, "pp": 5},
            {"id": 34899, "pp": 5},
            {"id": 37295, "pp": 5},
        ]
        battle["players"]["player"]["pets"][0]["initial_skills"] = init_p0_skills
        battle["players"]["player"]["pets"][0]["skills"] = drained_p0_skills
        battle["result"] = None
        battle["turns"] = [
            {
                "turn": 1,
                "actions": [
                    {"action_type": "skill", "side": "enemy", "skill_id": 27496, "damage": 100, "priority": 0},
                ],
                "hp": {
                    "player": {"pet_id": 4903, "hp": 900, "max_hp": 1000},
                    "enemy": {"pet_id": 3673, "hp": 1080, "max_hp": 1080},
                },
                "state": {
                    "player": {"pet_id": 4903, "hp": 900, "max_hp": 1000, "skills": drained_p0_skills},
                    "enemy": {
                        "pet_id": 3673, "hp": 1080, "max_hp": 1080,
                        "skills": [{"id": 27496, "pp": 9}, {"id": 27497, "pp": 5}],
                    },
                },
            },
            {
                "turn": 2,
                "actions": [
                    {"action_type": "item", "side": "player", "item_id": 300018, "item_name": "高级活力药剂", "change_hp": 0, "hp": 900, "max_hp": 1000},
                    {"action_type": "skill", "side": "enemy", "skill_id": 27496, "damage": 100, "priority": 0},
                ],
                "hp": {
                    "player": {"pet_id": 4903, "hp": 800, "max_hp": 1000},
                    "enemy": {"pet_id": 3673, "hp": 1080, "max_hp": 1080},
                },
                "state": {
                    "player": {"pet_id": 4903, "hp": 800, "max_hp": 1000, "skills": refilled_p0_skills},
                    "enemy": {"pet_id": 3673, "hp": 1080, "max_hp": 1080, "skills": [{"id": 27496, "pp": 8}, {"id": 27497, "pp": 5}]},
                },
            },
        ]

        with CaptureTranslator() as tr:
            # 1. Offline replay: Turn 1 starts with initial_skills (all skills legal), Turn 2 sees 0 PP (all skills masked!)
            rep = tr.encode_battle(battle, side="player", obs_mode="live")
            self.assertEqual(len(rep["steps"]), 2)
            s_t1, s_t2 = rep["steps"]
            self.assertEqual(s_t1["obs"]["mask"][:5], [1, 1, 1, 1, 1])
            self.assertIn("(PP:20)", s_t1["labels"][0])
            self.assertEqual(s_t2["obs"]["mask"][:5], [0, 0, 0, 0, 0])
            self.assertEqual(s_t2["obs"]["mask"][6], 1)  # PP potion legal
            self.assertTrue(all("(PP:0)" in lb for lb in s_t2["labels"][:5]))

            # 2. Live snapshot after Turn 1 (0 PP drained)
            live_t1 = tr.encode_live({**battle, "turns": battle["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}}, side="player", obs_mode="live")
            self.assertEqual(live_t1["obs"]["mask"][:5], [0, 0, 0, 0, 0])
            self.assertEqual([m["pp"] for m in live_t1["action_meta"][:5]], [0, 0, 0, 0, 0])

            # 3. Live snapshot after Turn 2 (PP potion restored all 5 moves)
            live_t2 = tr.encode_live({**battle, "turns": battle["turns"][:2], "_live": {"trigger": "turn_end", "turn": 2}}, side="player", obs_mode="live")
            self.assertEqual(live_t2["obs"]["mask"][:5], [1, 1, 1, 1, 1])
            self.assertEqual([m["pp"] for m in live_t2["action_meta"][:5]], [20, 5, 5, 5, 5])

            # 4. Live mid-turn switch-in (2407) carrying 0-PP skills immediately masks all skills
            live_sw = tr.encode_live({
                **battle,
                "turns": battle["turns"][:2],
                "_live": {
                    "trigger": "switch",
                    "turn": 2,
                    "pending_switches": [{
                        "action_type": "switch",
                        "side": "player",
                        "to_pet_id": 3788,
                        "to_catch_time": 1002,
                        "hp": 868,
                        "max_hp": 1100,
                        "skills": [{"id": 10001, "pp": 0}],
                    }],
                },
            }, side="player", obs_mode="live")
            self.assertEqual(live_sw["obs"]["mask"][0], 0)
            self.assertEqual(live_sw["action_meta"][0]["pp"], 0)
            self.assertEqual(live_sw["obs"]["mask"][6], 1)

    def test_oov_1ply_simulator_rerank(self):
        import math
        import overlay_advisor as oa

        ckpt_path = oa.DEFAULT_CKPT
        if not ckpt_path.exists():
            self.skipTest("Default checkpoint not present")

        # Put simulator-READY Batch 8 monster #4947 (不灭战魂·盖亚) on enemy side (OOV for 37p upd950!)
        battle = _sample_battle()
        battle["result"] = None
        battle["turns"] = []
        battle["players"]["enemy"]["pets"][0]["pet_id"] = 4947
        battle["players"]["enemy"]["pets"][0]["name"] = "不灭战魂·盖亚"
        battle["players"]["enemy"]["pets"][0]["hp"] = 1053
        battle["players"]["enemy"]["pets"][0]["max_hp"] = 1053
        battle["events"] = [
            {"type": "battle_start"},
            {"type": "battle_begin", "player_pet": 4903, "enemy_pet": 4947},
        ]
        snap = {**battle, "_live": {"trigger": "battle_begin"}}

        with LiveAdvisorEngine(ckpt_path, side="player", obs_mode="live", oov_rerank=True, oov_seeds_per_pair=1) as eng:
            if 4947 in (eng.meta.get("monster_vocab") or {}) or "4947" in (eng.meta.get("monster_vocab") or {}):
                self.skipTest("4947 is already in checkpoint vocab")
            adv = eng.advise_snapshot(snap)
            self.assertTrue(adv["ui"]["enemy_sim_ready"])
            self.assertFalse(adv["ui"]["enemy_in_vocab"])
            rr = adv.get("oov_rerank") or {}
            self.assertTrue(rr.get("applied"), rr)
            self.assertGreater(rr.get("num_rollouts", 0), 0)
            self.assertTrue(math.isfinite(adv["win_prob"]) and 0.0 <= adv["win_prob"] <= 1.0)
            self.assertGreaterEqual(len(adv["recommendations"]), 1)
            self.assertIn("sim_q", adv["recommendations"][0])

        with LiveAdvisorEngine(ckpt_path, side="player", obs_mode="live", oov_rerank=False) as eng_off:
            adv_off = eng_off.advise_snapshot(snap)
            self.assertFalse((adv_off.get("oov_rerank") or {}).get("applied", False))

    def test_skill_result_and_miss_propagate_to_history(self):
        """2505 skill_result=[1] (技能失效) and atk_times=0 (未命中) map to history[0][18..19]."""
        battle = _sample_battle()
        # Turn 1: player's move fails via skill_result=[1], enemy's move misses via atk_times=0
        for act in battle["turns"][0]["actions"]:
            if act.get("action_type") == "skill" and act.get("side") == "player":
                act["skill_result"] = [1]
                act["atk_times"] = 1
            elif act.get("action_type") == "skill" and act.get("side") == "enemy":
                act["atk_times"] = 0
                act["damage"] = 0

        with CaptureTranslator() as tr:
            res = tr.encode_battle(battle, side="player", obs_mode="live")
        steps = res["steps"]
        self.assertGreaterEqual(len(steps), 2)
        obs_t2 = steps[1]["obs"]
        self.assertEqual(len(obs_t2["history"][0]), 20)
        self.assertEqual(obs_t2["history"][0][18], 1, "mySkillFailed must be 1 for skill_result=[1]")
        self.assertEqual(obs_t2["history"][0][19], 1, "foeSkillFailed must be 1 for atk_times=0")

        # Verify backwards compatibility with legacy 18-dim checkpoints
        legacy_batch = adapt_obs_batch([obs_t2], global_dim=34, fighter_dim=122, action_dim=34, history_len=6, history_dim=18)
        self.assertEqual(legacy_batch.history.shape, (1, 6, 18))

    def test_authoritative_server_signs_sync_and_expiry(self):
        """All server-emitted non-FOW signs sync authoritatively into obs & clear when absent."""
        battle = {
            "battle_id": 202,
            "be_challenged": 0,
            "players": {
                "player": {
                    "user_id": 1,
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {
                            "pet_id": 4766, "name": "灭战神决·盖亚", "level": 100, "hp": 1100, "max_hp": 1100,
                            "catch_time": 101,
                            "skills": [{"id": 37912, "pp": 20}],
                        },
                        {
                            "pet_id": 4186, "name": "镇世·乔特鲁德", "level": 100, "hp": 1200, "max_hp": 1200,
                            "catch_time": 102,
                            "skills": [{"id": 38147, "pp": 5}],
                        },
                    ],
                },
                "enemy": {
                    "user_id": 2,
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {
                            "pet_id": 4500, "name": "武心婵", "level": 100, "hp": 1100, "max_hp": 1100,
                            "catch_time": 201,
                            "skills": [{"id": 27496, "pp": 10}],
                        },
                        {
                            "pet_id": 4554, "name": "圣谕邪魇", "level": 100, "hp": 1093, "max_hp": 1093,
                            "catch_time": 202,
                            "skills": [{"id": 36851, "pp": 20}],
                        },
                    ],
                },
            },
            "events": [{"type": "battle_begin", "player_pet": 4766, "enemy_pet": 4500}],
            "turns": [
                {
                    "turn": 1,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 37912, "damage": 100, "priority": 0},
                        {"action_type": "skill", "side": "enemy", "skill_id": 27496, "damage": 100, "priority": 0},
                    ],
                    "hp": {
                        "player": {"pet_id": 4766, "hp": 1000, "max_hp": 1100},
                        "enemy": {"pet_id": 4500, "hp": 1000, "max_hp": 1100},
                    },
                    "state": {
                        "player": {
                            "pet_id": 4766, "hp": 1000, "max_hp": 1100,
                            "signs": [
                                {"id": 120, "lv": 130, "rounds": 0, "sp_value": 0},  # 逆转 + 邪之道 (path=1, rev=1)
                                {"id": 133, "lv": 4, "rounds": 0, "sp_value": 0},    # 英雄之耀 4
                                {"id": 134, "lv": 3, "rounds": 0, "sp_value": 0},    # 亮节 3
                                {"id": 135, "lv": 2, "rounds": 0, "sp_value": 0},    # 威怯 2
                                {"id": 136, "lv": 4, "rounds": 0, "sp_value": 0},    # 武诛 4
                                {"id": 102, "lv": 6, "rounds": 0, "sp_value": 0},    # 星盘 6
                                {"id": 119, "lv": 2, "rounds": 0, "sp_value": 0},    # 雷伊觉醒 2
                                {"id": 121, "lv": 5, "rounds": 0, "sp_value": 0},    # 魔王咒怨 5
                                {"id": 125, "lv": 3, "rounds": 0, "sp_value": 0},    # 封邪之嶂 3
                                {"id": 126, "lv": 2, "rounds": 0, "sp_value": 0},    # 留魂之蛊 2
                                {"id": 155, "lv": 3, "rounds": 0, "sp_value": 0},    # 宁界之律 3
                                {"id": 139, "lv": 1, "rounds": 0, "sp_value": 0},    # 金祖之龍存活 -> 同步到场下4186
                                {"id": 140, "lv": 2, "rounds": 0, "sp_value": 0},    # 玄源之㡣回归 -> a=0, v=1
                                {"id": 60, "lv": 2, "rounds": 0, "sp_value": 0},     # 异常免疫次数
                            ],
                        },
                        "enemy": {
                            "pet_id": 4500, "hp": 1000, "max_hp": 1100,
                            "signs": [
                                {"id": 48, "lv": 1, "rounds": 0, "sp_value": 0},     # 红龙鳞
                                {"id": 50, "lv": 1, "rounds": 0, "sp_value": 0},     # 蓝龙鳞
                                {"id": 51, "lv": 2, "rounds": 0, "sp_value": 0},     # 白龙鳞 2回合
                                {"id": 216, "lv": 3, "rounds": 0, "sp_value": 0},    # 弥沦之镜 3
                                {"id": 130, "lv": 2, "rounds": 0, "sp_value": 0},    # 逆命之威 2
                                {"id": 131, "lv": 4, "rounds": 0, "sp_value": 0},    # 荒古之慑 4
                            ],
                        },
                    },
                },
                {
                    "turn": 2,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 37912, "damage": 100, "priority": 0},
                        {"action_type": "skill", "side": "enemy", "skill_id": 27496, "damage": 100, "priority": 0},
                    ],
                    "hp": {
                        "player": {"pet_id": 4766, "hp": 900, "max_hp": 1100},
                        "enemy": {"pet_id": 4500, "hp": 900, "max_hp": 1100},
                    },
                    "state": {
                        "player": {"pet_id": 4766, "hp": 900, "max_hp": 1100, "signs": []},
                        "enemy": {"pet_id": 4500, "hp": 900, "max_hp": 1100, "signs": []},
                    },
                },
            ],
        }

        with CaptureTranslator() as tr:
            live_t1 = tr.encode_live({**battle, "turns": battle["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}}, side="player", obs_mode="live")
            live_t2 = tr.encode_live({**battle, "turns": battle["turns"][:2], "_live": {"trigger": "turn_end", "turn": 2}}, side="player", obs_mode="live")

        self0 = live_t1["obs"]["fighters"][0]
        self1_qiao = live_t1["obs"]["fighters"][1]
        foe0 = live_t1["obs"]["fighters"][2]

        # Player active (4766): verify exact encoder dimensions populated from server signs
        self.assertGreater(self0[83], 0.0)                               # 60 异常免疫 -> immStatusTurns
        self.assertAlmostEqual(self0[93], 3 / 3, places=5)               # 134 亮节
        self.assertAlmostEqual(self0[94], 6 / 12, places=5)              # 102 星盘
        self.assertAlmostEqual(self0[97], 4 / 5, places=5)               # 133 英雄之耀
        self.assertAlmostEqual(self0[98], 4 / 5, places=5)               # 136 武诛
        self.assertAlmostEqual(self0[99], 2 / 3, places=5)               # 135 威怯
        self.assertAlmostEqual(self0[100], 3 / 4, places=5)              # 125 封邪之嶂
        self.assertAlmostEqual(self0[101], 2 / 4, places=5)              # 126 留魂之蛊
        self.assertAlmostEqual(self0[102], 5 / 10, places=5)             # 121 魔王咒怨
        self.assertAlmostEqual(self0[105], 3 / 5, places=5)              # 155 宁界之律
        self.assertAlmostEqual(self0[106], (1 + 1) / 3, places=5)        # 120 武道: 邪之道 (path=1)
        self.assertAlmostEqual(self0[107], 1.0, places=5)                # 120 武道: 逆转 (bit7)
        self.assertAlmostEqual(self0[111], 2 / 3, places=5)              # 119 雷伊觉醒

        # Benched 4186 received team-wide 139/140 signs from active teammate
        self.assertAlmostEqual(self1_qiao[103], 1.0, places=5)           # 139 金祖之龍存活 (lv=1)
        self.assertAlmostEqual(self1_qiao[104], 0.0, places=5)           # 140 玄源之㡣回归 (lv=2 -> a=0)

        # Enemy active (4500): non-FOW server signs visible in live mode
        self.assertAlmostEqual(foe0[57], 3 / 4, places=5)                # 216 弥沦之镜
        self.assertAlmostEqual(foe0[59], 2 / 5, places=5)                # 130 逆命之威
        self.assertAlmostEqual(foe0[60], 4 / 5, places=5)                # 131 荒古之慑
        self.assertAlmostEqual(foe0[108], 2 / 3, places=5)               # 48+50 两片三色龙鳞
        self.assertAlmostEqual(foe0[109], 1.0, places=5)                 # 51 白色龙鳞

        # Turn 2 with authoritative signs=[] clears expired transient signs cleanly
        self0_t2 = live_t2["obs"]["fighters"][0]
        foe0_t2 = live_t2["obs"]["fighters"][2]
        self.assertAlmostEqual(self0_t2[93], 0.0, places=5)              # 亮节 expired
        self.assertAlmostEqual(self0_t2[98], 0.0, places=5)              # 武诛 expired
        self.assertAlmostEqual(self0_t2[99], 0.0, places=5)              # 威怯 expired
        self.assertAlmostEqual(self0_t2[111], 0.0, places=5)             # 觉醒 expired
        self.assertAlmostEqual(foe0_t2[108], 0.0, places=5)              # 三色龙鳞 cleared
        self.assertAlmostEqual(foe0_t2[109], 0.0, places=5)              # 白龙鳞 cleared

    def test_batch14_server_signs_sync_and_expiry(self):
        """Batch 14 server signs (45/46/97/141/142) translate into fighter obs [156..162] and clear on expiry."""
        battle = {
            "battle_id": 214,
            "be_challenged": 0,
            "players": {
                "player": {
                    "user_id": 1,
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {
                            "pet_id": 4510, "name": "卫岳", "level": 100, "hp": 1040, "max_hp": 1040,
                            "catch_time": 1401,
                            "skills": [
                                {"id": 36613, "pp": 5}, {"id": 36614, "pp": 5},
                                {"id": 28316, "pp": 5}, {"id": 28317, "pp": 5}, {"id": 28318, "pp": 1},
                            ],
                        },
                        {
                            "pet_id": 4853, "name": "梅赫维特", "level": 100, "hp": 1080, "max_hp": 1080,
                            "catch_time": 1402,
                            "skills": [{"id": 38171, "pp": 20}, {"id": 29215, "pp": 5}],
                        },
                    ],
                },
                "enemy": {
                    "user_id": 2,
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {
                            "pet_id": 4853, "name": "梅赫维特", "level": 100, "hp": 1080, "max_hp": 1080,
                            "catch_time": 2401,
                            "skills": [{"id": 38171, "pp": 20}],
                        },
                        {
                            "pet_id": 4648, "name": "星光·鲁斯王", "level": 100, "hp": 1100, "max_hp": 1100,
                            "catch_time": 2402,
                            "skills": [{"id": 37383, "pp": 20}],
                        },
                    ],
                },
            },
            "events": [{"type": "battle_begin", "player_pet": 4510, "enemy_pet": 4853}],
            "turns": [
                {
                    "turn": 1,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 28316, "damage": 0, "priority": 0},
                        {"action_type": "skill", "side": "enemy", "skill_id": 38171, "damage": 120, "priority": 3},
                    ],
                    "hp": {
                        "player": {"pet_id": 4510, "hp": 920, "max_hp": 1040},
                        "enemy": {"pet_id": 4853, "hp": 1080, "max_hp": 1080},
                    },
                    "state": {
                        "player": {
                            "pet_id": 4510, "hp": 920, "max_hp": 1040,
                            "signs": [
                                {"id": 45, "lv": 50, "rounds": 0, "sp_value": 0},    # 拥君之盾
                                {"id": 46, "lv": 25, "rounds": 0, "sp_value": 0},    # 绝缘之罩
                                {"id": 97, "lv": 2, "rounds": 0, "sp_value": 0},     # 星海之浸 2回合
                                {"id": 141, "lv": 1, "rounds": 0, "sp_value": 0},    # 曝
                            ],
                        },
                        "enemy": {
                            "pet_id": 4853, "hp": 1080, "max_hp": 1080,
                            "signs": [
                                {"id": 142, "lv": 0, "rounds": 0, "sp_value": 2324}, # 4句唱词
                                {"id": 100, "lv": 2, "rounds": 0, "sp_value": 0},    # 次数免控
                            ],
                        },
                    },
                },
                {
                    "turn": 2,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 36613, "damage": 200, "priority": 0},
                        {"action_type": "skill", "side": "enemy", "skill_id": 38171, "damage": 120, "priority": 3},
                    ],
                    "hp": {
                        "player": {"pet_id": 4510, "hp": 800, "max_hp": 1040},
                        "enemy": {"pet_id": 4853, "hp": 880, "max_hp": 1080},
                    },
                    "state": {
                        "player": {"pet_id": 4510, "hp": 800, "max_hp": 1040, "signs": []},
                        "enemy": {"pet_id": 4853, "hp": 880, "max_hp": 1080, "signs": []},
                    },
                },
            ],
        }

        with CaptureTranslator() as tr:
            live_t1 = tr.encode_live({**battle, "turns": battle["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}}, side="player", obs_mode="live")
            live_t2 = tr.encode_live({**battle, "turns": battle["turns"][:2], "_live": {"trigger": "turn_end", "turn": 2}}, side="player", obs_mode="live")

        self0 = live_t1["obs"]["fighters"][0]
        foe0 = live_t1["obs"]["fighters"][2]
        self.assertEqual(len(self0), 173)
        self.assertAlmostEqual(self0[156], 1.0, places=5)       # Sign 45 拥君之盾
        self.assertAlmostEqual(self0[157], 1.0, places=5)       # Sign 46 绝缘之罩
        self.assertAlmostEqual(self0[159], 1.0, places=5)       # Sign 141 曝
        self.assertAlmostEqual(self0[161], 2 / 3, places=5)     # Sign 97 星海之浸 (2/3)
        self.assertAlmostEqual(foe0[160], 1.0, places=5)        # Sign 142 唱词 (sp_value=2324 -> 4/4)
        self.assertGreater(foe0[23], 0.0)                       # Sign 100 次数免控 -> chargeImm

        # Authoritative signs=[] clears all transient Batch 14 signs
        self0_t2 = live_t2["obs"]["fighters"][0]
        foe0_t2 = live_t2["obs"]["fighters"][2]
        for idx in (156, 157, 159, 161):
            self.assertAlmostEqual(self0_t2[idx], 0.0, places=5)
        self.assertAlmostEqual(foe0_t2[160], 0.0, places=5)

    def test_tree_sea_sign143_and_wuwei_guali_live_parity(self):
        """Sign 143 (苍茫树海) populates global[42..45], persists across bench switch, splits tempMaxHp on hydration, and clears when absent; Wuwei evolved 5th move populates fighter[171]."""
        battle = {
            "battle_id": 7742,
            "be_challenged": 0,
            "players": {
                "player": {
                    "user_id": 1,
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {"pet_id": 3739, "name": "玛洛迪斯", "level": 100, "hp": 1198, "max_hp": 1198, "catch_time": 3001, "skills": [{"id": 32662, "pp": 20}, {"id": 26425, "pp": 5}, {"id": 29211, "pp": 5}, {"id": 32664, "pp": 5}, {"id": 32665, "pp": 5}]},
                        {"pet_id": 4661, "name": "无为觉者", "level": 100, "hp": 1000, "max_hp": 1000, "catch_time": 3002, "skills": [{"id": 37458, "pp": 1}, {"id": 28780, "pp": 2}, {"id": 28781, "pp": 4}, {"id": 37459, "pp": 8}, {"id": 37460, "pp": 0}]},
                    ],
                },
                "enemy": {
                    "user_id": 2,
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {"pet_id": 3739, "name": "玛洛迪斯", "level": 100, "hp": 1198, "max_hp": 1198, "catch_time": 4001, "skills": [{"id": 32662, "pp": 20}]},
                        {"pet_id": 3673, "name": "艾夏拉", "level": 100, "hp": 1080, "max_hp": 1080, "catch_time": 4002, "skills": [{"id": 26275, "pp": 5}]},
                    ],
                },
            },
            "events": [{"type": "battle_begin", "player_pet": 3739, "enemy_pet": 3739}],
            "turns": [
                {
                    "turn": 1,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 29211, "damage": 0},
                        {"action_type": "skill", "side": "enemy", "skill_id": 32662, "damage": 100},
                    ],
                    "state": {
                        "player": {
                            "pet_id": 3739, "hp": 1349, "max_hp": 1449,
                            "signs": [{"id": 143, "name": "苍茫树海", "lv": 0, "rounds": 0, "sp_value": 251}],
                        },
                        "enemy": {
                            "pet_id": 3739, "hp": 1449, "max_hp": 1449,
                            "signs": [{"id": 143, "name": "苍茫树海", "lv": 0, "rounds": 0, "sp_value": 251}],
                        },
                    },
                },
                {
                    "turn": 2,
                    "actions": [
                        {"action_type": "switch", "side": "player", "to_pet_id": 4661, "to_catch_time": 3002, "hp": 1000, "max_hp": 1000},
                        {"action_type": "switch", "side": "enemy", "to_pet_id": 3673, "to_catch_time": 4002, "hp": 1080, "max_hp": 1080},
                    ],
                    "state": {
                        "player": {
                            "pet_id": 4661, "hp": 1000, "max_hp": 1000,
                            "skills": [{"id": 37458, "pp": 0}, {"id": 28780, "pp": 2}, {"id": 28781, "pp": 4}, {"id": 37459, "pp": 8}, {"id": 13741, "pp": 0}],
                            "signs": [{"id": 143, "name": "苍茫树海", "lv": 0, "rounds": 0, "sp_value": 251}],
                            "bench_hp": [{"catch_time": 3001, "pet_id": 3739, "hp": 1349, "max_hp": 1449}],
                        },
                        "enemy": {
                            "pet_id": 3673, "hp": 1080, "max_hp": 1080,
                            "signs": [{"id": 143, "name": "苍茫树海", "lv": 0, "rounds": 0, "sp_value": 251}],
                        },
                    },
                },
                {
                    "turn": 3,
                    "actions": [
                        {"action_type": "skill", "side": "player", "skill_id": 37458, "damage": 80},
                        {"action_type": "skill", "side": "enemy", "skill_id": 26275, "damage": 0},
                    ],
                    "state": {
                        "player": {"pet_id": 4661, "hp": 1000, "max_hp": 1000, "signs": []},
                        "enemy": {"pet_id": 3673, "hp": 1000, "max_hp": 1080, "signs": []},
                    },
                },
            ],
            "result": None,
        }

        with CaptureTranslator() as tr:
            t1 = tr.encode_live({**battle, "turns": battle["turns"][:1], "_live": {"trigger": "turn_end", "turn": 1}}, side="player", obs_mode="live")
            t2 = tr.encode_live({**battle, "turns": battle["turns"][:2], "_live": {"trigger": "turn_end", "turn": 2}}, side="player", obs_mode="live")
            t3 = tr.encode_live({**battle, "turns": battle["turns"][:3], "_live": {"trigger": "turn_end", "turn": 3}}, side="player", obs_mode="live")

        g1 = t1["obs"]["global"]
        self.assertEqual(len(g1), 46)
        self.assertAlmostEqual(g1[42], 251 / 420, places=4)         # self treeSea strength
        self.assertAlmostEqual(g1[43], 251 / 420, places=4)         # foe treeSea strength
        self.assertAlmostEqual(g1[44], 151 / 251, places=4)         # self remaining pool (1349-1198)/251
        self.assertAlmostEqual(g1[45], 1.0, places=4)               # active foe remaining pool (1449-1198)/251

        # Turn 2: both 3739 on bench -> self sees exact bench pool, live FOW foe masks bench pool to 0.5; Wuwei 13741 -> tier 3/6 = 0.5
        g2 = t2["obs"]["global"]
        self.assertAlmostEqual(g2[42], 251 / 420, places=4)
        self.assertAlmostEqual(g2[43], 251 / 420, places=4)
        self.assertAlmostEqual(g2[44], 151 / 251, places=4)
        self.assertAlmostEqual(g2[45], 0.5, places=4)
        self.assertAlmostEqual(t2["obs"]["fighters"][1][171], 3 / 6, places=4)

        # Turn 3: authoritative signs=[] clears Tree Sea on both sides
        g3 = t3["obs"]["global"]
        for idx in (42, 43, 44, 45):
            self.assertAlmostEqual(g3[idx], 0.0, places=5)

    def test_explicit_snapshot_id_prevents_last_live_race(self):
        """`encode_live` returns explicit `snapshot_id`; `search_start` resolves it even after newer snapshots arrive."""
        battle = _sample_battle()
        mid_base = {k: v for k, v in battle.items() if k != "result"}
        mid_base["result"] = None
        snap_r1 = {**mid_base, "turns": [], "_live": {"trigger": "battle_begin"}}
        snap_over = {**battle, "_live": {"trigger": "battle_end"}}

        with CaptureTranslator() as tr:
            res_r1 = tr.encode_live(snap_r1, side="player", obs_mode="live")
            sid_r1 = res_r1.get("snapshot_id")
            self.assertTrue(isinstance(sid_r1, str) and sid_r1.startswith("snap_"))

            # Overwrite implicit `_lastLive` with a finished battle snapshot (`_lastLive = None`)
            res_over = tr.encode_live(snap_over, side="player", obs_mode="live")
            self.assertIsNone(res_over.get("snapshot_id"))

            # Starting search with explicit `sid_r1` must still resolve the R1 snapshot cleanly
            step0 = tr.search_start(
                snapshot_id=sid_r1,
                options={"mode": "1ply", "numWorlds": 1, "topA": 3, "topB": 2},
                side="player",
                obs_mode="live",
            )
            self.assertTrue(step0.get("ok"))
            self.assertFalse(step0.get("done"))
            self.assertIsNotNone(step0.get("session_id"))
            tr.search_cancel(step0["session_id"])

    def test_advisor_server_decoupled_from_overlay_gui(self):
        """Importing `advisor_server` in a clean process must not pull in `overlay_advisor` or `tkinter`."""
        import subprocess

        code = (
            "import sys; sys.path.insert(0, r'" + str(RL_DIR) + "'); "
            "import advisor_server; "
            "assert 'overlay_advisor' not in sys.modules; "
            "assert 'tkinter' not in sys.modules; "
            "print('DECOUPLED_OK')"
        )
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
        self.assertIn("DECOUPLED_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
