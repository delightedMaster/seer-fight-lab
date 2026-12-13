"""Unit & integration tests for Real-Ladder Team Pool Injection and Hydrated Blunder Replay."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from env import SeerVecEnv
from extract_real_ladder_data import _select_turning_points
from model import load_checkpoint
from search_engine import SearchConfig, evaluate_obs_with_model, run_single_search


class TestRealLadderFlywheel(unittest.TestCase):
    def test_select_turning_points_mines_pre_blunder_and_tight_states(self) -> None:
        rounds = [1, 2, 3, 4, 5, 6]
        values = [0.10, 0.35, -0.25, -0.40, -0.05, -0.70]
        masks = [[True, True, True] + [False] * 10 for _ in rounds]
        tps = _select_turning_points(rounds, values, masks, drop_thresh=0.15, tight_band=0.35, max_per_battle=4)
        mined_rounds = {tp["round"] for tp in tps}
        # Drop from r2 (+0.35) -> r3 (-0.25) = -0.60 must flag r2 (pre_blunder)
        self.assertIn(2, mined_rounds)
        # Drop from r5 (-0.05) -> r6 (-0.70) = -0.65 must flag r5 (pre_blunder)
        self.assertIn(5, mined_rounds)
        for tp in tps:
            self.assertEqual(tp["turn_prefix"], tp["round"] - 1)

    def test_symmetric_value_weight_masking_eliminates_inflation(self) -> None:
        from train_bc import _infer_symmetric_value_weight

        # Ep 1: symmetric self-play (+1 and -1 present -> vw=1.0)
        # Ep 2: asymmetric win-only vs PureNN (+1 only -> vw=0.0)
        # Ep 3: symmetric draw (all 0.0 -> vw=1.0)
        ep = np.array([1, 1, 1, 1, 2, 2, 2, 3, 3], dtype=np.int32)
        ov = np.array([1.0, 1.0, -1.0, -1.0, 1.0, 1.0, 1.0, 0.0, 0.0], dtype=np.float32)
        vw_fly = _infer_symmetric_value_weight(ep, ov, "alpha_flywheel")
        self.assertEqual(vw_fly.tolist(), [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0])
        self.assertAlmostEqual(float(ov[vw_fly > 0].mean()), 0.0, places=6)
        # Blunder replay file must ALWAYS have vw=0.0 (policy-only)
        vw_blunder = _infer_symmetric_value_weight(ep, ov, "blunder_replay_flywheel")
        self.assertTrue(np.all(vw_blunder == 0.0))

        # Pairwise antisymmetric debiasing removes per-round optimism drift identically to 0.000
        from train_bc import _prepare_symmetric_value_targets

        rnd = np.array([1, 1, 1, 2, 1, 1, 2, 3, 3], dtype=np.int32)
        # Side A (+1) has +0.30, Side B (-1) has -0.10 -> common optimism bias = +0.10, true = ±0.20
        tv = np.array([0.30, 0.30, -0.10, -0.10, 0.80, 0.70, 0.90, 0.15, 0.05], dtype=np.float32)
        tv_out, vw_out = _prepare_symmetric_value_targets(ep, rnd, tv, ov, None, "alpha_flywheel")
        # Ep 1 Round 1: pos=[0,1] (mean 0.30, vw=0.5 each), neg=[2] (mean -0.10, vw=1.0) -> anti = ±0.20
        self.assertAlmostEqual(float(tv_out[0]), 0.20, places=5)
        self.assertAlmostEqual(float(tv_out[2]), -0.20, places=5)
        self.assertAlmostEqual(float(vw_out[0]), 0.5, places=5)
        self.assertAlmostEqual(float(vw_out[2]), 1.0, places=5)
        # Ep 2 (asymmetric win-only) gets vw=0.0
        self.assertTrue(np.all(vw_out[4:7] == 0.0))
        # Weighted mean of both tv_out and ov over active rows MUST be identically 0.0!
        act = vw_out > 0
        self.assertAlmostEqual(float((tv_out[act] * vw_out[act]).sum() / vw_out[act].sum()), 0.0, places=6)
        self.assertAlmostEqual(float((ov[act] * vw_out[act]).sum() / vw_out[act].sum()), 0.0, places=6)

    def test_script_opponent_detector_distinguishes_script_human_and_manual_play(self) -> None:
        from extract_real_ladder_data import analyze_opponent_behavior_and_script

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            # Case 1: Fast script vs our offline bot (our_think ~2.7s, opponent replies before us -> wait 0.04s)
            d1 = root / "m_script" / "battles"
            d1.mkdir(parents=True)
            b1 = d1 / "battle_1.json"
            t0 = 1797000000.0
            with (root / "m_script" / "packets.jsonl").open("w", encoding="utf-8") as fh:
                cur = t0
                for _ in range(12):
                    cur += 2.65
                    fh.write(json.dumps({"ts": cur, "direction": "c2s", "cmd": 2405}) + "\n")
                    cur += 0.04
                    fh.write(json.dumps({"ts": cur, "direction": "s2c", "cmd": 2505}) + "\n")
            res1 = analyze_opponent_behavior_and_script({"turns": [{"turn": i + 1, "actions": []} for i in range(12)]}, b1)
            self.assertTrue(res1["is_script"])
            self.assertEqual(res1["script_reason"], "pkt_instant_script")

            # Case 2: Real human vs our offline bot (our_think ~2.5s, opponent thinks another 5-9s)
            d2 = root / "m_human" / "battles"
            d2.mkdir(parents=True)
            b2 = d2 / "battle_2.json"
            with (root / "m_human" / "packets.jsonl").open("w", encoding="utf-8") as fh:
                cur = t0
                for i in range(12):
                    cur += 2.5
                    fh.write(json.dumps({"ts": cur, "direction": "c2s", "cmd": 2405}) + "\n")
                    cur += 4.5 + (i % 4) * 1.8
                    fh.write(json.dumps({"ts": cur, "direction": "s2c", "cmd": 2505}) + "\n")
            res2 = analyze_opponent_behavior_and_script({"turns": [{"turn": i + 1, "actions": []} for i in range(12)]}, b2)
            self.assertFalse(res2["is_script"])

            # Case 3: Real human vs OUR manual slow player (our_think ~9s, wait ~0.04s -> must NOT false-positive!)
            d3 = root / "m_manual" / "battles"
            d3.mkdir(parents=True)
            b3 = d3 / "battle_3.json"
            with (root / "m_manual" / "packets.jsonl").open("w", encoding="utf-8") as fh:
                cur = t0
                for i in range(12):
                    cur += 7.5 + (i % 5) * 1.6
                    fh.write(json.dumps({"ts": cur, "direction": "c2s", "cmd": 2405}) + "\n")
                    cur += 0.04
                    fh.write(json.dumps({"ts": cur, "direction": "s2c", "cmd": 2505}) + "\n")
            res3 = analyze_opponent_behavior_and_script({"turns": [{"turn": i + 1, "actions": []} for i in range(12)]}, b3)
            self.assertFalse(res3["is_script"])

    def test_real_teams_pool_injection_and_lead_preservation(self) -> None:
        # 6 legal sports READY pets (no ban, valid 限2/限3):
        # 3673 艾夏拉, 3788 混元天尊, 3056 圣甲·盖亚, 4643 蓓丽安特, 3550 天启帝君, 4500 武心婵
        real_team_ids = [3673, 3788, 3056, 4643, 3550, 4500]
        with tempfile.TemporaryDirectory() as td:
            tf = Path(td) / "real_teams.json"
            tf.write_text(
                json.dumps({"rule_mode": "sports", "teams": [{"pet_ids": real_team_ids, "weight": 10.0}]}),
                encoding="utf-8",
            )
            with SeerVecEnv(
                num_workers=1,
                envs_per_worker=2,
                team_size=6,
                rule_mode="sports",
                build_mode="resist_only",
                obs_mode="live",
                real_teams_file=str(tf),
                real_teams_rate=1.0,
                binary=True,
            ) as env:
                env.reset()
                desc0 = env.describe_env(0, 0)
                desc1 = env.describe_env(0, 1)
                for d in (desc0, desc1):
                    side_b_ids = [int(m["monsterId"]) for m in d["fighters"][1]["team"]]
                    self.assertEqual(side_b_ids, real_team_ids)
                    # Lead must be index 0 (艾夏拉 3673)
                    self.assertEqual(int(d["fighters"][1]["monsterId"]), 3673)

    def test_reset_hydrated_from_battle_snapshot_and_mcts_search(self) -> None:
        ckpt_path = RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"
        if not ckpt_path.exists():
            self.skipTest("Sports checkpoint not present")
        snap = {
            "battle_id": 88001,
            "be_challenged": 0,
            "mode": 2,
            "players": {
                "player": {
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {"pet_id": 3673, "catch_time": 1001, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 1002, "name": "混元天尊", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3056, "catch_time": 1003, "name": "圣甲·盖亚", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 4643, "catch_time": 1004, "name": "蓓丽安特", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3550, "catch_time": 1005, "name": "天启帝君", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 4500, "catch_time": 1006, "name": "武心婵", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                    ],
                },
                "enemy": {
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {"pet_id": 3550, "catch_time": 2001, "name": "天启帝君", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3673, "catch_time": 2002, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 2003, "name": "混元天尊", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3056, "catch_time": 2004, "name": "圣甲·盖亚", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 4643, "catch_time": 2005, "name": "蓓丽安特", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 4500, "catch_time": 2006, "name": "武心婵", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                    ],
                },
            },
            "events": [{"type": "battle_start"}, {"type": "battle_begin", "player_pet": 3673, "enemy_pet": 3550}],
            "turns": [],
        }
        dev = torch.device("cpu")
        with SeerVecEnv(
            num_workers=1,
            envs_per_worker=1,
            team_size=6,
            rule_mode="sports",
            build_mode="resist_only",
            obs_mode="live",
            binary=True,
        ) as env:
            from collect_dagger_data import _load_compat_student
            model = _load_compat_student(ckpt_path, env.dims, dev, env_info=env.info)
            obs0, obs1 = env.reset_hydrated([snap], seeds=[4242], side="player")
            self.assertTrue(bool(obs0.need_action[0]))
            self.assertGreater(int(obs0.mask[0].sum()), 1)
            with torch.no_grad():
                _, _, v0, p0 = model.act(obs0, dev, deterministic=True)
            cfg = SearchConfig.from_preset("mcts_fast", num_worlds=1)
            cfg.simulations = 24
            res = run_single_search(
                start_fn=lambda: env.search_start(
                    0, 0, 0,
                    options=cfg.to_js_options(),
                    root_probs_self=p0[0].tolist(),
                    root_val=float(v0[0].item()),
                ),
                step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
                eval_fn=lambda x: evaluate_obs_with_model(model, x, dev),
            )
            self.assertTrue(res.get("applied"))
            self.assertTrue(bool(obs0.mask[0, int(res["action"])]))


if __name__ == "__main__":
    unittest.main()
