"""Unit tests for the 12-Ban-3-Pick-6 Peak BP Simulator & 12-Bag Recommender."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
import numpy as np

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from bp_engine import (
    MatchupModel,
    bag_limit_counts,
    has_exclusive_conflict,
    is_legal_bag,
    sample_legal_bag,
    solve_ban3_pick6,
    solve_pick6,
    solve_zero_sum_nash,
)


def make_synthetic_roster(n: int = 20) -> list[dict]:
    roster = []
    for i in range(n):
        lim = "限2" if i < 4 else ("限3" if i < 9 else None)
        roster.append({"idx": i, "id": 4000 + i, "name": f"Pet{i}", "limit": lim})
    return roster


def make_synthetic_matrix(n: int = 20, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    # Give Pet0..Pet3 ("限2" bosses) strong base win rates, with Pet19 as a specific hard counter to Pet0!
    strength = np.linspace(0.66, 0.38, n)
    M = 0.5 + (strength[:, None] - strength[None, :])
    M += rng.normal(0.0, 0.04, size=(n, n))
    # Hard counter relationship: Pet19 crushes Pet0 (0.90), Pet0 crushes everyone else (0.78)
    M[0, :] = 0.78
    M[:, 0] = 0.22
    M[19, 0] = 0.90
    M[0, 19] = 0.10
    M = np.clip(M, 0.05, 0.95)
    M = 0.5 * (M + (1.0 - M.T))
    np.fill_diagonal(M, 0.5)
    return M


class TestPeakBPEngine(unittest.TestCase):
    def test_sports_and_wild_legality(self) -> None:
        roster = make_synthetic_roster(20)
        # Legal sports 12-bag: 2 限2 + 3 限3 + 7 unlimited
        legal = [0, 1, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15]
        self.assertTrue(is_legal_bag(legal, roster, "sports"))
        self.assertEqual(bag_limit_counts(legal, roster), (2, 3, 7))

        # Illegal sports: 3 限2
        bad_l2 = [0, 1, 2, 4, 5, 6, 9, 10, 11, 12, 13, 14]
        self.assertFalse(is_legal_bag(bad_l2, roster, "sports"))
        self.assertTrue(is_legal_bag(bad_l2, roster, "wild"))

        # Illegal sports: 4 限3
        bad_l3 = [0, 1, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14]
        self.assertFalse(is_legal_bag(bad_l3, roster, "sports"))
        self.assertTrue(is_legal_bag(bad_l3, roster, "wild"))

        # Sampled bags always obey sports limits
        rng = np.random.default_rng(123)
        for _ in range(50):
            bag = sample_legal_bag(rng, roster, size=12, rule_mode="sports")
            self.assertTrue(is_legal_bag(bag, roster, "sports"))

    def test_zero_sum_nash_matching_pennies_and_symmetry(self) -> None:
        # Matching pennies: Nash value = 0.5, uniform (0.5, 0.5)
        P = np.array([[1.0, 0.0], [0.0, 1.0]])
        val, pr, pc = solve_zero_sum_nash(P, iters=200)
        self.assertAlmostEqual(val, 0.5, places=2)
        self.assertAlmostEqual(pr[0], 0.5, places=2)
        self.assertAlmostEqual(pc[0], 0.5, places=2)

        # Random asymmetric matrix: v(P) + v(1 - P.T) == 1.0
        rng = np.random.default_rng(42)
        Q = rng.uniform(0.1, 0.9, size=(12, 12))
        v1, _, _ = solve_zero_sum_nash(Q, iters=300)
        v2, _, _ = solve_zero_sum_nash(1.0 - Q.T, iters=300)
        self.assertAlmostEqual(v1 + v2, 1.0, places=2)

    def test_eval_team_pair_strictly_antisymmetric(self) -> None:
        roster = make_synthetic_roster(20)
        model = MatchupModel(roster, make_synthetic_matrix(20))
        ta = [0, 1, 4, 5, 9, 10]
        tb = [2, 3, 6, 7, 11, 19]
        p_ab = model.eval_team_pair(ta, tb)
        p_ba = model.eval_team_pair(tb, ta)
        self.assertAlmostEqual(p_ab + p_ba, 1.0, places=10)

        # Vectorized eval_pick_matrix matches scalar eval_team_pair (float32 inner reduction)
        P = model.eval_pick_matrix(np.array([ta]), np.array([tb]))
        self.assertAlmostEqual(float(P[0, 0]), p_ab, places=6)

    def test_pick6_counter_picks_and_beats_naive(self) -> None:
        roster = make_synthetic_roster(20)
        model = MatchupModel(roster, make_synthetic_matrix(20))
        # Opp has Pet0 (boss); our remaining 9 includes Pet19 (hard counter to Pet0)
        rem_a = [2, 3, 6, 7, 11, 12, 13, 14, 19]
        rem_b = [0, 4, 5, 8, 9, 10, 15, 16, 17]
        res = solve_pick6(rem_a, rem_b, model, nash_iters=140)
        self.assertGreater(res.pick_freq_a[19], 0.5, "Nash Pick-6 must prioritize Pet19 counter vs Pet0")
        self.assertIn(res.best_lead_a, res.top_picks_a[0][0])

    def test_ban3_targets_boss_and_beats_naive_bans(self) -> None:
        roster = make_synthetic_roster(20)
        model = MatchupModel(roster, make_synthetic_matrix(20))
        bag_a = [2, 3, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17]  # no Pet19 counter -> Pet0 is terrifying!
        bag_b = [0, 1, 4, 5, 9, 10, 11, 12, 13, 14, 15, 18]  # has boss Pet0

        res = solve_ban3_pick6(bag_a, bag_b, model, top_bans=14, pick_iters=60, ban_iters=100)
        # A MUST heavily prioritize banning Pet0!
        self.assertGreater(res.ban_priority_on_b[0], 0.85, f"Expected A to ban boss Pet0, got {res.ban_priority_on_b[0]}")

        # Compare Nash Ban-3 vs naive worst-3 ban (banning opponent's 3 weakest pets)
        naive_ban = (14, 15, 18)
        rem_b_naive = [m for m in bag_b if m not in naive_ban]
        rem_a_after_opp = [m for m in bag_a if m not in res.top_bans_b[0][0]]
        naive_wr = solve_pick6(rem_a_after_opp, rem_b_naive, model).nash_win_prob
        self.assertGreater(res.nash_win_prob, naive_wr + 0.03, "Nash Ban-3 must strictly outperform naive ban")

    def test_3311_13311_mutual_exclusion_in_bag_sampling_and_pick6(self) -> None:
        roster = make_synthetic_roster(37)
        # Assign 3311 and 13311 to two unlimited slots
        roster[10]["id"] = 3311
        roster[10]["name"] = "圣光灵神"
        roster[10]["exclusiveGroup"] = "3311"
        roster[36]["id"] = 13311
        roster[36]["name"] = "圣光灵神SP"
        roster[36]["exclusiveGroup"] = "3311"

        bag_with_3311 = [0, 1, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16]
        bag_with_sp = [0, 1, 4, 5, 6, 36, 11, 12, 13, 14, 15, 16]
        bag_with_both = [0, 1, 4, 5, 6, 10, 36, 12, 13, 14, 15, 16]

        self.assertFalse(has_exclusive_conflict(bag_with_3311, roster))
        self.assertFalse(has_exclusive_conflict(bag_with_sp, roster))
        self.assertTrue(has_exclusive_conflict(bag_with_both, roster))
        self.assertTrue(is_legal_bag(bag_with_3311, roster, "sports"))
        self.assertTrue(is_legal_bag(bag_with_sp, roster, "sports"))
        self.assertFalse(is_legal_bag(bag_with_both, roster, "sports"))
        self.assertFalse(is_legal_bag(bag_with_both, roster, "wild"))

        # Even without exclusiveGroup field, raw IDs 3311 & 13311 are mutually exclusive
        roster_no_tag = [{k: v for k, v in r.items() if k != "exclusiveGroup"} for r in roster]
        self.assertFalse(is_legal_bag(bag_with_both, roster_no_tag, "wild"))

        # Weighted heavily toward 3311 and 13311, sample_legal_bag still NEVER co-selects them
        rng = np.random.default_rng(20261209)
        heavy_w = np.ones(len(roster), dtype=np.float64)
        heavy_w[10] = 500.0
        heavy_w[36] = 500.0
        for mode in ("sports", "wild"):
            for size in (6, 12):
                for _ in range(100):
                    bag = sample_legal_bag(rng, roster, size=size, rule_mode=mode, weights=heavy_w)
                    self.assertTrue(is_legal_bag(bag, roster, mode, expected_size=size))
                    self.assertFalse(10 in bag and 36 in bag, f"3311 & 13311 co-sampled in {mode} size={size}")

        # Pick-6 filters out any 6-team containing both 3311 and 13311 even if both are in remaining-9
        M = make_synthetic_matrix(37, seed=19)
        model = MatchupModel(roster, M)
        rem_a = [0, 4, 10, 36, 11, 12, 13, 14, 15]
        rem_b = [1, 5, 6, 16, 17, 18, 19, 20, 21]
        pk = solve_pick6(rem_a, rem_b, model, nash_iters=80)
        for team6, _prob, _ev in pk.top_picks_a:
            self.assertFalse(10 in team6 and 36 in team6, "Pick-6 must never select both 3311 and 13311")

    def test_live_roster_bag_legality_and_model_vocab_compat(self) -> None:
        import torch
        from model import SeerEntityTransformer, load_state_dict_compat
        from recommend_bag import load_roster_fast

        roster = load_roster_fast()
        self.assertGreaterEqual(len(roster), 12)
        banned_idx = {int(r["idx"]) for r in roster if r.get("limit") == "ban"}
        rng = np.random.default_rng(77)
        for mode in ("sports", "wild"):
            for _ in range(40):
                bag = sample_legal_bag(rng, roster, size=12, rule_mode=mode)
                self.assertTrue(is_legal_bag(bag, roster, mode, expected_size=12))
                if mode == "sports":
                    self.assertTrue(banned_idx.isdisjoint(bag), "Sports bag must never include banned pets")

        # Older 30p checkpoint safely maps out-of-range fighter_ids (>=31) to row 0 (unknown), not row 30
        old_model = SeerEntityTransformer(global_dim=34, fighter_dim=122, monster_vocab_size=31, move_vocab_size=151, d_model=32, nhead=4, num_layers=1, dim_feedforward=64)
        old_model.eval()
        g = torch.zeros(1, 34)
        f = torch.zeros(1, 2, 122)
        a = torch.zeros(1, 7, 34)
        mids = torch.zeros(1, 7, dtype=torch.long)
        mask = torch.ones(1, 7, dtype=torch.bool)
        with torch.no_grad():
            l_zero, v_zero = old_model(g, f, torch.tensor([[0, 0]], dtype=torch.long), a, mids, mask)
            l_oor, v_oor = old_model(g, f, torch.tensor([[37, 99]], dtype=torch.long), a, mids, mask)
        self.assertTrue(torch.allclose(l_zero, l_oor))
        self.assertTrue(torch.allclose(v_zero, v_oor))

        # load_state_dict_compat remaps expanded 30p -> 37p vocab rows AND expands 34/122 -> 42/156 input cols cleanly
        new_model = SeerEntityTransformer(global_dim=42, fighter_dim=156, monster_vocab_size=38, move_vocab_size=190, d_model=32, nhead=4, num_layers=1, dim_feedforward=64)
        src_meta = {"monster_vocab": {"4186": 1, "3311": 3}, "move_vocab": {"19366": 1, "38633": 10}}
        dst_meta = {"monster_vocab": {"4186": 1, "3311": 3, "13311": 37}, "move_vocab": {"19366": 1, "38633": 15}}
        adapted = load_state_dict_compat(new_model, old_model.state_dict(), src_meta=src_meta, dst_meta=dst_meta)
        self.assertTrue(any("monster_emb.weight" in s for s in adapted))
        self.assertTrue(any("move_emb.weight" in s for s in adapted))
        self.assertTrue(any("fighter_proj.0.weight (122->156)" in s for s in adapted))
        self.assertTrue(any("global_proj.0.weight (34->42)" in s for s in adapted))
        self.assertTrue(torch.allclose(new_model.monster_emb.weight[3], old_model.monster_emb.weight[3]))
        self.assertTrue(torch.allclose(new_model.move_emb.weight[15], old_model.move_emb.weight[10]))

    def test_bp_slot_ordering_and_model_switch_slot_binding(self) -> None:
        import tempfile
        import torch
        from bp_engine import format_slot_lineup
        from model import SeerEntityTransformer, export_onnx, load_checkpoint

        # Synthetic roster with 薇尔诗 (4000) and 混元天尊 (3788)
        roster = make_synthetic_roster(20)
        roster[5]["id"] = 4000
        roster[5]["name"] = "薇尔诗"
        roster[1]["id"] = 3788
        roster[1]["name"] = "混元天尊"

        model_bp = MatchupModel(roster, make_synthetic_matrix(20))
        team_a = [1, 4, 5, 6, 9, 10]
        team_b = [2, 3, 7, 8, 11, 12]
        ordered = model_bp.order_team_slots(team_a, team_b)
        self.assertEqual(sorted(ordered), sorted(team_a))
        lead, _ = model_bp.best_lead(team_a, team_b)
        self.assertEqual(ordered[0], lead, "Slot 0 (1号位) must be best_lead")
        # 薇尔诗 (idx 5) should be placed in a middle slot (index 2 or 3 -> 3号位/4号位)
        self.assertIn(ordered.index(5), (2, 3), f"Expected 薇尔诗 in middle slot 2/3, got {ordered}")
        # Without positional-soul pets, non-lead slots stay in natural order (no artificial slot-6 anchor rule)
        team_plain = [1, 4, 6, 9, 10, 11]
        ordered_plain = model_bp.order_team_slots(team_plain, team_b)
        lead_plain, _ = model_bp.best_lead(team_plain, team_b)
        self.assertEqual(ordered_plain, [lead_plain] + [x for x in team_plain if x != lead_plain])
        self.assertIn("1号位:", format_slot_lineup(roster, ordered))

        # Pick6Result populates explicit ordered_team_a & ordered_team_b
        res = solve_pick6([1, 4, 5, 6, 9, 10, 13, 14, 15], [2, 3, 7, 8, 11, 12, 16, 17, 18], model_bp, nash_iters=80)
        self.assertEqual(len(res.ordered_team_a), 6)
        self.assertEqual(res.ordered_team_a[0], res.best_lead_a)
        self.assertEqual(sorted(res.ordered_team_a), sorted(res.top_picks_a[0][0]))

        # Model with slot_emb + H=6 history explicitly binds switch action 7+k to fighter k
        net = SeerEntityTransformer(
            global_dim=42, fighter_dim=156, monster_vocab_size=38, move_vocab_size=190,
            d_model=32, nhead=4, num_layers=2, dim_feedforward=64,
            use_slot_emb=True, use_history=True, history_len=6, history_dim=20,
        )
        net.eval()
        g = torch.zeros(1, 42)
        f = torch.zeros(1, 12, 156)
        f[:, :6, 0] = 1.0  # self side
        fids = torch.tensor([[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]], dtype=torch.long)
        a = torch.zeros(1, 13, 34)
        a[:, 7:, 32] = 1.0  # identical switch feature vectors across all 6 slots
        mids = torch.zeros(1, 13, dtype=torch.long)
        mask = torch.ones(1, 13, dtype=torch.bool)
        hist_empty = torch.zeros(1, 6, 20)
        hids_empty = torch.zeros(1, 6, 4, dtype=torch.long)
        hist_pad_garbage = torch.randn(1, 6, 20)
        hist_pad_garbage[:, :, 0] = 0.0  # valid=0 -> must be masked identically to zeros
        hist_active = torch.zeros(1, 6, 20)
        hist_active[0, 0, 0] = 1.0
        hist_active[0, 0, 1] = 1.0 / 6.0
        hist_active[0, 0, 2] = 1.0
        hist_active[0, 0, 13] = 0.85
        hids_active = torch.zeros(1, 6, 4, dtype=torch.long)
        hids_active[0, 0] = torch.tensor([1, 7, 10, 25], dtype=torch.long)
        with torch.no_grad():
            logits1, _ = net(g, f, fids, a, mids, mask, hist_empty, hids_empty)
            logits_pad, _ = net(g, f, fids, a, mids, mask, hist_pad_garbage, hids_active)
            logits_hist, _ = net(g, f, fids, a, mids, mask, hist_active, hids_active)
            # Swapping self slot 1 and slot 2 fighter_ids must change switch logits for actions 8 and 9
            fids_swapped = fids.clone()
            fids_swapped[0, 1], fids_swapped[0, 2] = fids[0, 2].item(), fids[0, 1].item()
            logits2, _ = net(g, f, fids_swapped, a, mids, mask, hist_empty, hids_empty)
        self.assertTrue(torch.allclose(logits1, logits_pad, atol=1e-5), "Padded history slots (valid=0) must have zero effect")
        self.assertFalse(torch.allclose(logits1, logits_hist), "Valid history token must affect policy logits")
        self.assertFalse(torch.allclose(logits1[0, 8], logits1[0, 9]), "Distinct slots/monsters must get distinct switch scores")
        self.assertFalse(torch.allclose(logits1[0, 8], logits2[0, 8]), "Changing slot 1 monster must change switch-to-slot-1 logit")

        # ONNX export works cleanly with slot_emb + H=6 history enabled (both 6v6 and 1v1)
        with tempfile.TemporaryDirectory() as td:
            p6 = Path(td) / "p6.onnx"
            p1 = Path(td) / "p1.onnx"
            export_onnx(net, p6, team_size=6)
            export_onnx(net, p1, team_size=1)
            self.assertTrue(p6.exists() and p6.stat().st_size > 0)
            self.assertTrue(p1.exists() and p1.stat().st_size > 0)

        # Legacy checkpoint (no slot_emb, no history) loads cleanly via load_checkpoint
        legacy_path = RL_DIR / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
        if legacy_path.exists():
            legacy_net, _ = load_checkpoint(legacy_path, torch.device("cpu"))
            self.assertFalse(legacy_net.use_slot_emb)
            self.assertFalse(legacy_net.use_history)

        # End-to-end binary SeerVecEnv check: carries H=6 history & 183-dim fighter obs into new model
        from env import SeerVecEnv
        with SeerVecEnv(num_workers=1, envs_per_worker=2, team_size=6, obs_mode="live", binary=True) as env:
            obs0, _ = env.reset()
            self.assertEqual(obs0.global_feat.shape, (2, 48))
            self.assertEqual(obs0.fighters.shape, (2, 12, 183))
            self.assertIsNotNone(obs0.history)
            self.assertEqual(obs0.history.shape, (2, 6, 20))
            self.assertEqual(obs0.history_ids.shape, (2, 6, 4))
            obs0, _, _, _, _, _ = env.step(np.array([0, 0], dtype=np.int64), bot1="greedy")
            self.assertTrue((obs0.history[:, 0, 0] > 0.5).all(), "Turn 1 must populate history slot 0 valid=1")
            tensors = net.obs_to_tensors(obs0, torch.device("cpu"))
            self.assertEqual(len(tensors), 8)
            with torch.no_grad():
                out_l, out_v = net(*tensors)
            self.assertEqual(out_l.shape, (2, 13))
            self.assertEqual(out_v.shape, (2,))

    def test_live_bp_advisor_all_phases_and_oov(self) -> None:
        from bp_engine import LiveBPAdvisor

        advisor = LiveBPAdvisor()
        self.assertGreaterEqual(advisor.base_roster_size, 20)

        # Realistic 12v12 Peak 6v6 bags including OOV monsters (4661 无为觉者 in meta7d, 999999 unknown)
        my_ids = [
            (4797, "极渊DS-001"), (4677, "星辰万象·天启星魂"), (4766, "灭战神决·盖亚"),
            (4186, "镇世·乔特鲁德"), (4903, "帝录天锋"), (4950, "帝皇之戎"),
            (3788, "混元天尊"), (3586, "战之狂热·英卡洛斯"), (3637, "不灭地威·萨瑞卡"),
            (3896, "伽玛星魂"), (4500, "武心婵"), (4000, "薇尔诗"),
        ]
        opp_ids = [
            (3613, "怒涛·沧岚"), (3516, "混沌地王莱茵哈特"), (4329, "倪克斯"),
            (3432, "柯尔霍德"), (3524, "乔列尼德"), (4004, "圣光格劳瑞"),
            (4676, "神觉·米斯蒂克"), (4661, "无为觉者"), (4950, "帝皇之戎"),
            (4946, "万霆神律·雷伊"), (4947, "不灭战魂·盖亚"), (999999, "神秘未知宠"),
        ]
        my_bag = [
            {"catch_time": 1000 + i, "pet_id": pid, "name": nm, "slot": i + 1, "bag": "battle" if i < 6 else "support"}
            for i, (pid, nm) in enumerate(my_ids)
        ]
        opp_pool = [
            {"catch_time": 2000 + i, "pet_id": pid, "name": nm, "slot": i + 1, "bag": "battle" if i < 6 else "support"}
            for i, (pid, nm) in enumerate(opp_ids)
        ]

        # 1) Ban phase
        ban_res = advisor.advise({
            "session_id": 1, "phase": "ban", "format": 2, "format_name": "6v6",
            "ban_count": 3, "pick_count": 6, "my_bag": my_bag, "opponent_pool": opp_pool,
        })
        self.assertTrue(ban_res["ready"])
        self.assertEqual(len(ban_res["recommended_bans"]), 3)
        self.assertGreater(ban_res["oov_counts"]["opp_meta"], 0)
        self.assertGreaterEqual(ban_res["oov_counts"]["opp_unknown"], 1)
        self.assertTrue(0.0 < ban_res["nash_win_prob"] < 1.0)
        # Never waste a ban on unknown meme pet #999999 when real threats exist
        self.assertNotIn(999999, [p["pet_id"] for p in ban_res["recommended_bans"]])

        # 2) Starter phase (both bans settled)
        my_bans = [p["catch_time"] for p in ban_res["recommended_bans"]]
        opp_bans = [1001, 1003, 1009]
        st_res = advisor.advise({
            "session_id": 1, "phase": "starter", "format": 2, "format_name": "6v6",
            "ban_count": 3, "pick_count": 6, "my_bag": my_bag, "opponent_pool": opp_pool,
            "my_bans": my_bans, "opp_bans": opp_bans,
        })
        self.assertTrue(st_res["ready"])
        self.assertGreaterEqual(len(st_res["recommended_starters"]), 3)
        self.assertEqual(len(st_res["recommended_lineup"]), 6)
        self.assertEqual(len(st_res["bench_drop"]), 3)
        self.assertFalse(set(p["catch_time"] for p in st_res["recommended_lineup"]) & set(opp_bans))

        # 3) Lineup phase with user picking a custom starter (e.g. 帝皇之戎 catch_time=1005)
        ln_res = advisor.advise({
            "session_id": 1, "phase": "lineup", "format": 2, "format_name": "6v6",
            "ban_count": 3, "pick_count": 6, "my_bag": my_bag, "opponent_pool": opp_pool,
            "my_bans": my_bans, "opp_bans": opp_bans, "my_starter": 1005,
        })
        self.assertTrue(ln_res["ready"])
        self.assertEqual(ln_res["locked_starter"]["catch_time"], 1005)
        self.assertEqual(ln_res["recommended_lineup"][0]["catch_time"], 1005)
        self.assertEqual(len(ln_res["recommended_backups"]), 5)
        self.assertEqual(len(ln_res["bench_drop"]), 3)
        self.assertNotIn(1005, [p["catch_time"] for p in ln_res["recommended_backups"]])

        # 4) Locked phase
        bk_cts = [p["catch_time"] for p in ln_res["recommended_backups"]]
        lk_res = advisor.advise({
            "session_id": 1, "phase": "locked", "format": 2, "format_name": "6v6",
            "ban_count": 3, "pick_count": 6, "my_bag": my_bag, "opponent_pool": opp_pool,
            "my_bans": my_bans, "opp_bans": opp_bans, "my_starter": 1005, "my_lineup": bk_cts,
        })
        self.assertTrue(lk_res["ready"])
        self.assertIsNotNone(lk_res["opp_likely_lead"])
        self.assertEqual(len(lk_res["opp_likely_team"]), 6)

        # 5) 3v3 format works cleanly too (6-pet pool, ban 2, pick 3)
        res_3v3 = advisor.advise({
            "session_id": 2, "phase": "ban", "format": 1, "format_name": "3v3",
            "ban_count": 2, "pick_count": 3, "my_bag": my_bag[:6], "opponent_pool": opp_pool[:6],
        })
        self.assertTrue(res_3v3["ready"])
        self.assertEqual(len(res_3v3["recommended_bans"]), 2)
        self.assertEqual(len(res_3v3["recommended_lineup"]), 3)

        # 6) Silent auto-detection of wild / sports rule_mode from BP snapshots
        self.assertEqual(advisor.rule_mode, "sports")
        wild_res = advisor.advise({
            "session_id": 3, "phase": "ban", "format": 2, "format_name": "6v6",
            "rule_mode": "wild", "ban_count": 3, "pick_count": 6,
            "my_bag": my_bag, "opponent_pool": opp_pool,
        })
        self.assertEqual(wild_res["rule_mode"], "wild")
        self.assertEqual(advisor.rule_mode, "wild")
        self.assertIn("wild", advisor._rule_cache)
        # Missing/empty rule_mode keeps current active mode without error
        keep_res = advisor.advise({
            "session_id": 3, "phase": "ban", "format": 2, "format_name": "6v6",
            "rule_mode": "", "ban_count": 3, "pick_count": 6,
            "my_bag": my_bag, "opponent_pool": opp_pool,
        })
        self.assertEqual(keep_res["rule_mode"], "wild")
        # Switching back to sports works cleanly from cache
        sp_res = advisor.advise({
            "session_id": 4, "phase": "ban", "format": 2, "format_name": "6v6",
            "rule_mode": "sports", "ban_count": 3, "pick_count": 6,
            "my_bag": my_bag, "opponent_pool": opp_pool,
        })
        self.assertEqual(sp_res["rule_mode"], "sports")
        self.assertEqual(advisor.rule_mode, "sports")

    def test_bp_set_transformer_antisymmetry_permutation_and_live_integration(self):
        import tempfile
        import torch
        from bp_net import BP_FEAT_DIM, BPNetEvaluator, BPSetTransformer
        from bp_engine import LiveBPAdvisor

        torch.manual_seed(1234)
        mids = [4903, 5000, 3613, 3673, 4766, 4950, 3577, 4354, 3711, 3586, 3788, 3432]
        id_to_vocab = {str(mid): i + 1 for i, mid in enumerate(mids)}
        net = BPSetTransformer(vocab_size=len(mids), feat_dim=BP_FEAT_DIM, d_model=32, nhead=4, num_layers=1, ff_dim=64, dropout=0.0)
        net.eval()

        with tempfile.TemporaryDirectory() as td:
            ckpt_p = Path(td) / "bp_net_test.pt"
            torch.save({
                "state_dict": net.state_dict(),
                "config": {"vocab_size": len(mids), "feat_dim": BP_FEAT_DIM, "d_model": 32, "nhead": 4, "num_layers": 1, "ff_dim": 64},
                "id_to_vocab": id_to_vocab,
                "meta": {"test": True},
            }, ckpt_p)

            ev = BPNetEvaluator(ckpt_p, device="cpu")
            roster = [{"id": mid, "name": f"M{mid}", "limit": None} for mid in mids]
            r_ids, r_feats, r_mode = ev.build_roster_tensors(roster, {}, rule_mode="sports")

            t_a = np.array([[0, 1, 2, 3, 4, 5]], dtype=np.int32)
            t_a_perm = np.array([[5, 2, 0, 4, 1, 3]], dtype=np.int32)
            t_b = np.array([[6, 7, 8, 9, 10, 11]], dtype=np.int32)

            p_ab = float(ev.eval_pick_matrix(t_a, t_b, r_ids, r_feats, r_mode)[0, 0])
            p_ba = float(ev.eval_pick_matrix(t_b, t_a, r_ids, r_feats, r_mode)[0, 0])
            p_aa = float(ev.eval_pick_matrix(t_a, t_a, r_ids, r_feats, r_mode)[0, 0])
            p_ab_perm = float(ev.eval_pick_matrix(t_a_perm, t_b, r_ids, r_feats, r_mode)[0, 0])

            self.assertAlmostEqual(p_ab + p_ba, 1.0, places=5)
            self.assertAlmostEqual(p_aa, 0.5, places=5)
            self.assertAlmostEqual(p_ab, p_ab_perm, places=5)

            L_ab = ev.eval_lead_matrix([0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11], r_ids, r_feats, r_mode)
            L_ba = ev.eval_lead_matrix([6, 7, 8, 9, 10, 11], [0, 1, 2, 3, 4, 5], r_ids, r_feats, r_mode)
            self.assertEqual(L_ab.shape, (6, 6))
            self.assertLess(float(np.max(np.abs(L_ab + L_ba.T - 1.0))), 1e-5)

            advisor = LiveBPAdvisor(rule_mode="sports", bp_net_path=ckpt_p, use_bp_net=True)
            my_bag = [{"catch_time": 1000 + i, "pet_id": mid, "name": f"M{mid}", "slot": i + 1} for i, mid in enumerate(mids)]
            opp_pool = [{"catch_time": 2000 + i, "pet_id": mid, "name": f"O{mid}", "slot": i + 1} for i, mid in enumerate(mids)]
            res = advisor.advise({
                "session_id": 9, "phase": "ban", "format": 2, "format_name": "6v6",
                "ban_count": 3, "pick_count": 6, "my_bag": my_bag, "opponent_pool": opp_pool,
            })
            self.assertTrue(res["ready"])
            self.assertEqual(res["bp_model"], "bp_net_6v6")
            self.assertEqual(len(res["recommended_bans"]), 3)
            self.assertEqual(len(res["recommended_lineup"]), 6)

    def test_battle_model_1ply_lead_nash_and_oov(self) -> None:
        from advisor_config import DEFAULT_CKPT
        from bp_engine import LiveBPAdvisor
        from capture_translator import LiveAdvisorEngine
        from lead_selector import BattleModelLeadEvaluator

        ckpt = Path(DEFAULT_CKPT)
        if not ckpt.exists():
            self.skipTest(f"Default battle checkpoint missing: {ckpt}")

        # Use 6 real Sports core-roster IDs for both sides
        t_a = [3788, 4354, 3577, 3586, 3673, 3613]
        t_b = [3788, 3432, 4354, 3586, 3673, 3613]
        with BattleModelLeadEvaluator(ckpt_path=ckpt, device="cpu", mode="1ply", obs_mode="live", num_worlds=2, top_k=3) as ev:
            r_ab = ev.evaluate_lead_matrix(t_a, t_b, rule_mode="sports", mode="1ply", obs_mode="live", num_worlds=2, top_k=3)
            r_ba = ev.evaluate_lead_matrix(t_b, t_a, rule_mode="sports", mode="1ply", obs_mode="live", num_worlds=2, top_k=3)
            self.assertEqual(r_ab.payoff_matrix.shape, (6, 6))
            self.assertLess(float(np.max(np.abs(r_ab.payoff_matrix + r_ba.payoff_matrix.T - 1.0))), 1e-4)
            self.assertAlmostEqual(float(r_ab.pi_a.sum()), 1.0, places=5)
            self.assertAlmostEqual(float(r_ab.pi_b.sum()), 1.0, places=5)
            self.assertEqual(r_ab.oov_cells, 0)

            # Verify OOV monster (both playable non-roster and unknown 999999) triggers clean fallback without crashing
            t_b_oov = [999999, 3432, 4354, 3586, 3673, 3613]
            fb = np.full((6, 6), 0.77, dtype=np.float64)
            r_oov = ev.evaluate_lead_matrix(t_a, t_b_oov, rule_mode="sports", mode="turn0", obs_mode="live", num_worlds=2, fallback_matrix=fb)
            self.assertEqual(r_oov.oov_cells, 6)
            self.assertTrue(np.allclose(r_oov.payoff_matrix[:, 0], 0.77, atol=1e-6))

        # End-to-end LiveBPAdvisor starter-phase integration with LiveAdvisorEngine
        engine = LiveAdvisorEngine(ckpt, device="cpu", search_mode="off")
        try:
            advisor = LiveBPAdvisor(rule_mode="sports", battle_engine=engine, lead_mode="1ply", lead_worlds=2, lead_top_k=3)
            bag_ids = [3788, 4354, 3577, 3586, 3673, 3613, 3432, 4000, 3829, 3972, 3307, 4046]
            my_bag = [{"catch_time": 1000 + i, "pet_id": mid, "name": f"M{mid}", "slot": i + 1} for i, mid in enumerate(bag_ids)]
            opp_pool = [{"catch_time": 2000 + i, "pet_id": mid, "name": f"O{mid}", "slot": i + 1} for i, mid in enumerate(bag_ids)]
            res = advisor.advise({
                "session_id": 42, "phase": "starter", "format": 2, "format_name": "6v6",
                "rule_mode": "sports", "ban_count": 3, "pick_count": 6,
                "my_bag": my_bag, "opponent_pool": opp_pool,
                "my_bans": [2000, 2001, 2002], "opp_bans": [1009, 1010, 1011],
            })
            self.assertTrue(res["ready"])
            self.assertEqual(res["lead_model"], "battle_1ply_live_nash")
            self.assertEqual(len(res["recommended_lineup"]), 6)
            self.assertGreaterEqual(len(res["recommended_starters"]), 1)
            self.assertEqual(res["recommended_lineup"][0]["catch_time"], res["recommended_starters"][0]["catch_time"])
            self.assertIn("lead_nash_prob", res["recommended_starters"][0])
        finally:
            engine.close()

    def test_pure_selfplay_bp_net_ignores_ladder_priors(self) -> None:
        from bp_net import build_monster_feature_row

        f_hi = build_monster_feature_row(
            in_vocab=True, meta_wr=0.90, ban_share=0.95, limit="限2",
            is_lead=False, rule_mode="sports", valid=True, pure_selfplay=True,
        )
        f_lo = build_monster_feature_row(
            in_vocab=True, meta_wr=0.10, ban_share=0.00, limit=None,
            is_lead=False, rule_mode="sports", valid=True, pure_selfplay=True,
        )
        self.assertEqual(f_hi, f_lo)
        self.assertEqual(f_hi[2:6], [0.0, 0.0, 0.0, 0.0])

    def test_pick_verify_and_lead_1ply_mcts_symmetry(self) -> None:
        from advisor_config import DEFAULT_CKPT
        from lead_selector import BattleModelLeadEvaluator

        ckpt = Path(DEFAULT_CKPT)
        if not ckpt.exists():
            self.skipTest(f"Default battle checkpoint missing: {ckpt}")

        t_a = [3788, 4354, 3577, 3586, 3673, 3613]
        t_b = [3788, 3432, 4354, 3586, 3673, 3613]
        with BattleModelLeadEvaluator(
            ckpt_path=ckpt, device="cpu", mode="1ply_mcts", obs_mode="live",
            num_worlds=2, top_k=3, mcts_refine_k=2, mcts_sims=32, mcts_depth=3, mcts_world_pairs=1,
        ) as ev:
            r_ab = ev.evaluate_lead_matrix(t_a, t_b, rule_mode="sports", seed=20261226)
            r_ba = ev.evaluate_lead_matrix(t_b, t_a, rule_mode="sports", seed=20261226)
            self.assertEqual(r_ab.method, "battle_1ply_mcts_live_nash")
            self.assertEqual(r_ab.mcts_refined_pairs, 4)
            self.assertLess(float(np.max(np.abs(r_ab.payoff_matrix + r_ba.payoff_matrix.T - 1.0))), 1e-4)

            cands_a = [t_a, [3788, 4354, 3577, 3586, 3432, 3613]]
            cands_b = [t_b, [3788, 3432, 3577, 3586, 3673, 3613]]
            pv_ab = ev.evaluate_pick_teams(cands_a, cands_b, rule_mode="sports", seed=20261226)
            pv_ba = ev.evaluate_pick_teams(cands_b, cands_a, rule_mode="sports", seed=20261226)
            self.assertEqual(pv_ab.payoff_matrix.shape, (2, 2))
            self.assertLess(float(np.max(np.abs(pv_ab.payoff_matrix + pv_ba.payoff_matrix.T - 1.0))), 1e-4)


if __name__ == "__main__":
    unittest.main()
