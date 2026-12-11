"""Unit & smoke tests for V4 RL trainer upgrades (two-tier PFSP, moving KL, double-buffer, async-eval)."""
from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from train import LeaguePool, _build_env_mix, _build_env_sparring_rates  # noqa: E402


class TestTrainV4(unittest.TestCase):
    def test_league_pool_permanent_anchor_and_multi_sample(self) -> None:
        pool = LeaguePool(max_recent=3, max_pinned=3)
        pool.add({"w": torch.tensor([0.0])}, pinned=True, tag="init")
        for i in range(1, 6):
            pool.add({"w": torch.tensor([float(i)])}, pinned=True, tag=f"pin{i}")
        # Index 0 ("init") must NEVER be evicted even when max_pinned is exceeded
        self.assertEqual(len(pool.pinned_snaps), 3)
        self.assertEqual(pool.pinned_tags[0], "init")
        self.assertEqual(float(pool.get_snapshot(0)["w"].item()), 0.0)

        for j in range(1, 6):
            pool.add({"w": torch.tensor([100.0 + j])}, pinned=False, tag=f"rec{j}")
        self.assertEqual(len(pool.recent_snaps), 3)
        self.assertEqual(pool.size, 6)
        self.assertEqual(pool.recent_tags, ["rec3", "rec4", "rec5"])

        # sample_indices(k) returns k distinct valid indices
        picked = pool.sample_indices(4)
        self.assertEqual(len(picked), 4)
        self.assertEqual(len(set(picked)), 4)
        for idx in picked:
            self.assertGreaterEqual(idx, 0)
            self.assertLess(idx, pool.size)
            self.assertIn("w", pool.get_snapshot(idx))

        # update_wr updates both pinned and recent tiers correctly
        pool.update_wr(0, wins=10, losses=0, draws=0)
        self.assertGreater(pool.pinned_wrs[0], 0.5)
        pool.update_wr(pool.size - 1, wins=0, losses=10, draws=0)
        self.assertLess(pool.recent_wrs[-1], 0.5)

    def test_build_env_mix_striping(self) -> None:
        mix = _build_env_mix(num_workers=4, epw=16, n_t_pw=1, n_td1_pw=3, n_pk_pw=1)
        self.assertEqual(mix["B"], 64)
        self.assertEqual(mix["n_teacher"], 4)
        self.assertEqual(mix["n_teacher_d1"], 12)
        self.assertTrue(mix["has_node_bots"])
        self.assertGreater(len(mix["sp_indices"]), 0)
        self.assertGreater(len(mix["pfsp_indices"]), 0)
        # Disjoint partitioning of all B environments
        node_idx = set(int(i) for i in range(64) if mix["node_bot_mask"][i])
        all_idx = set(mix["sp_indices"]) | set(mix["pfsp_indices"]) | set(mix["fast_curr_indices"]) | node_idx
        self.assertEqual(len(all_idx), 64)
        self.assertEqual(
            len(mix["sp_indices"]) + len(mix["pfsp_indices"]) + len(mix["fast_curr_indices"]) + len(node_idx),
            64,
        )

        # Core vs Sparring rate assignment: SP envs strictly 0.0, non-SP envs get sparring_rate
        rates = _build_env_sparring_rates(mix, "core_vs_sparring", 0.35, has_sparring=True)
        self.assertEqual(len(rates), 64)
        for idx in mix["sp_indices"]:
            self.assertEqual(rates[idx], 0.0, "Symmetric SP env must stay pure Core vs Core")
        for idx in mix["pfsp_indices"] + mix["fast_curr_indices"] + list(node_idx):
            self.assertAlmostEqual(rates[idx], 0.35)
        self.assertEqual(_build_env_sparring_rates(mix, "core", 0.35, has_sparring=True), [0.0] * 64)
        self.assertEqual(_build_env_sparring_rates(mix, "core_vs_sparring", 0.35, has_sparring=False), [0.0] * 64)

    def test_train_v4_double_buffer_async_eval_moving_kl_smoke(self) -> None:
        with tempfile.TemporaryDirectory(prefix="seer_v4_smoke_") as tmpdir:
            cmd = [
                sys.executable,
                "-u",
                str(RL_DIR / "train.py"),
                "--obs-mode", "live",
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "random",
                "--workers", "4",
                "--envs-per-worker", "4",
                "--rollout-steps", "4",
                "--updates", "2",
                "--ppo-epochs", "1",
                "--minibatch", "16",
                "--d-model", "32",
                "--layers", "1",
                "--nhead", "4",
                "--ff-mult", "4",
                "--lr", "1e-4",
                "--kl-coef", "0.015",
                "--kl-refresh-every", "1",
                "--snapshot-interval", "1",
                "--league-pin-every", "2",
                "--league-opps", "2",
                "--teacher-per-worker", "0",
                "--teacher-d1-per-worker", "1",
                "--double-buffer",
                "--async-eval",
                "--eval-workers", "2",
                "--eval-interval", "1",
                "--save-milestone-every", "2",
                "--eval-episodes", "4",
                "--eval-teacher", "0",
                "--pool-mode", "core_vs_sparring",
                "--sparring-rate", "0.5",
                "--sparring-max", "2",
                "--eval-sparring", "4",
                "--eval-sparring-bot", "heuristic",
                "--save-dir", tmpdir,
                "--cpu",
            ]
            proc = subprocess.run(
                cmd,
                cwd=str(RL_DIR),
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(
                proc.returncode,
                0,
                f"train.py smoke test failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}",
            )
            out = proc.stdout
            self.assertIn("double_buf=True, async_eval=True", out)
            self.assertIn("Core vs Sparring active:", out)
            self.assertIn("vsSpar=", out)
            self.assertIn("Refreshed moving KL anchor -> upd 1", out)
            self.assertIn("[async-eval upd", out)
            self.assertIn("Done (6v6)!", out)
            save_p = Path(tmpdir)
            self.assertTrue((save_p / "latest_6v6.pt").exists())
            self.assertTrue((save_p / "upd0002_6v6.pt").exists())
            self.assertTrue((save_p / "best_6v6.pt").exists())

    def test_bc_merge_vocab_remap_and_episode_subsample(self) -> None:
        import json
        import numpy as np
        from train_bc import load_and_merge_datasets

        def _write_fake_npz(path: Path, n: int, m_vocab: dict, mv_vocab: dict, f_val: int, mv_val: int) -> None:
            dims = {"global": 4, "fighter": 6, "action": 4, "num_fighters": 2, "num_actions": 3, "history_len": 2, "history": 20, "history_ids": 4}
            meta = {
                "team_size": 1,
                "dims": dims,
                "monster_vocab_size": len(m_vocab) + 1,
                "move_vocab_size": len(mv_vocab) + 1,
                "monster_vocab": m_vocab,
                "move_vocab": mv_vocab,
                "roster": [],
                "num_samples": n,
                "finished_games": n // 4,
            }
            ep = np.repeat(np.arange(1, (n // 4) + 1, dtype=np.int32), 4)[:n]
            hids = np.zeros((n, 2, 4), dtype=np.int16)
            hids[:, :, 0:2] = f_val
            hids[:, :, 2:4] = mv_val
            np.savez_compressed(
                path,
                global_feat=np.zeros((n, 4), dtype=np.float16),
                fighters=np.zeros((n, 2, 6), dtype=np.float16),
                fighter_ids=np.full((n, 2), f_val, dtype=np.int16),
                actions=np.zeros((n, 3, 4), dtype=np.float16),
                move_ids=np.full((n, 3), mv_val, dtype=np.int16),
                mask=np.ones((n, 3), dtype=np.bool_),
                target_probs=np.full((n, 3), 1.0 / 3.0, dtype=np.float32),
                target_action=np.zeros((n,), dtype=np.int64),
                teacher_value=np.zeros((n,), dtype=np.float32),
                outcome_value=np.zeros((n,), dtype=np.float32),
                episode_id=ep,
                history=np.zeros((n, 2, 20), dtype=np.float16),
                history_ids=hids,
                meta_json=np.asarray(json.dumps(meta)),
            )

        with tempfile.TemporaryDirectory(prefix="seer_bc_remap_") as tmpdir:
            p_old = Path(tmpdir) / "old.npz"
            p_new = Path(tmpdir) / "new.npz"
            # Old vocab: monster 3311->1, move 30000->1
            _write_fake_npz(p_old, 20, {"3311": 1}, {"30000": 1}, f_val=1, mv_val=1)
            # New vocab: monster 5000->1, 3311->2; move 20000->1, 30000->2 (shifted!)
            _write_fake_npz(p_new, 12, {"5000": 1, "3311": 2}, {"20000": 1, "30000": 2}, f_val=1, mv_val=1)

            merged, meta = load_and_merge_datasets([f"{p_old}@8", str(p_new)], seed=7)
            self.assertEqual(merged["global_feat"].shape[0], 20)
            self.assertEqual(meta["monster_vocab_size"], 3)
            self.assertEqual(meta["move_vocab_size"], 3)
            # First 8 rows came from old.npz (monster 3311 & move 30000) -> MUST remap from 1 to 2!
            self.assertTrue((merged["fighter_ids"][:8] == 2).all())
            self.assertTrue((merged["move_ids"][:8] == 2).all())
            self.assertTrue((merged["history_ids"][:8, :, 0:2] == 2).all())
            self.assertTrue((merged["history_ids"][:8, :, 2:4] == 2).all())
            # Last 12 rows came from new.npz (monster 5000 & move 20000) -> stay 1!
            self.assertTrue((merged["fighter_ids"][8:] == 1).all())
            self.assertTrue((merged["move_ids"][8:] == 1).all())
            # Zero episode ID overlap between old and new splits
            self.assertTrue(set(merged["episode_id"][:8].tolist()).isdisjoint(set(merged["episode_id"][8:].tolist())))


if __name__ == "__main__":
    unittest.main()
