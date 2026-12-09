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

    def test_live_37_roster_limits_and_model_vocab_compat(self) -> None:
        import torch
        from model import SeerEntityTransformer, load_state_dict_compat
        from recommend_bag import load_roster_fast

        roster = load_roster_fast()
        self.assertEqual(len(roster), 37)
        by_id = {int(r["id"]): r for r in roster}
        for mid, expected_lim in [
            (3637, None),
            (3740, None),
            (4126, None),
            (4712, "限3"),
            (3741, "限3"),
            (4971, None),
            (13311, None),
        ]:
            self.assertIn(mid, by_id, f"missing {mid} in live READY roster")
            self.assertEqual(by_id[mid]["limit"], expected_lim, f"{mid} limit mismatch")

        idx_3311 = int(by_id[3311]["idx"])
        idx_sp = int(by_id[13311]["idx"])
        rng = np.random.default_rng(77)
        for mode in ("sports", "wild"):
            for _ in range(80):
                bag = sample_legal_bag(rng, roster, size=12, rule_mode=mode)
                self.assertTrue(is_legal_bag(bag, roster, mode, expected_size=12))
                self.assertFalse(idx_3311 in bag and idx_sp in bag)

        # Older 30p checkpoint safely maps out-of-range fighter_ids (>=31) to row 0 (unknown), not row 30
        old_model = SeerEntityTransformer(monster_vocab_size=31, move_vocab_size=151, d_model=32, nhead=4, num_layers=1, dim_feedforward=64)
        old_model.eval()
        g = torch.zeros(1, 34)
        f = torch.zeros(1, 2, 112)
        a = torch.zeros(1, 7, 34)
        mids = torch.zeros(1, 7, dtype=torch.long)
        mask = torch.ones(1, 7, dtype=torch.bool)
        with torch.no_grad():
            l_zero, v_zero = old_model(g, f, torch.tensor([[0, 0]], dtype=torch.long), a, mids, mask)
            l_oor, v_oor = old_model(g, f, torch.tensor([[37, 99]], dtype=torch.long), a, mids, mask)
        self.assertTrue(torch.allclose(l_zero, l_oor))
        self.assertTrue(torch.allclose(v_zero, v_oor))

        # load_state_dict_compat remaps expanded 30p -> 37p vocab rows by raw ID
        new_model = SeerEntityTransformer(monster_vocab_size=38, move_vocab_size=190, d_model=32, nhead=4, num_layers=1, dim_feedforward=64)
        src_meta = {"monster_vocab": {"4186": 1, "3311": 3}, "move_vocab": {"19366": 1, "38633": 10}}
        dst_meta = {"monster_vocab": {"4186": 1, "3311": 3, "13311": 37}, "move_vocab": {"19366": 1, "38633": 15}}
        adapted = load_state_dict_compat(new_model, old_model.state_dict(), src_meta=src_meta, dst_meta=dst_meta)
        self.assertTrue(any("monster_emb.weight" in s for s in adapted))
        self.assertTrue(any("move_emb.weight" in s for s in adapted))
        self.assertTrue(torch.allclose(new_model.monster_emb.weight[3], old_model.monster_emb.weight[3]))
        self.assertTrue(torch.allclose(new_model.move_emb.weight[15], old_model.move_emb.weight[10]))


if __name__ == "__main__":
    unittest.main()
