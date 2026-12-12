"""Unit & smoke tests for V6.5 PPO Wall-Breakers:
  1. Privileged Oracle observation transport (`SeerVecEnv(privileged_obs=True)`):
     zero FOW leak in live obs, full bench/aura visibility in oracle obs.
  2. Asymmetric Privileged Critic + Live Value Distillation + Step-level EMA + Grad Accum smoke run.
  3. Cross-Milestone Bradley-Terry Elo MLE solver (`eval_elo.fit_bradley_terry_elo`).
"""
from __future__ import annotations

import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from env import SeerVecEnv  # noqa: E402
from eval_elo import fit_bradley_terry_elo  # noqa: E402
from model import load_checkpoint  # noqa: E402


class TestTrainV65(unittest.TestCase):
    def test_privileged_obs_binary_zero_fow_leak(self) -> None:
        """Verify live obs hides unseen foe bench while oracle obs exposes all 6 foe slots."""
        with SeerVecEnv(
            num_workers=2,
            envs_per_worker=2,
            team_size=6,
            rule_mode="sports",
            build_mode="resist_only",
            obs_mode="live",
            privileged_obs=True,
            binary=True,
        ) as env:
            self.assertTrue(env.info.get("privileged_obs"))
            obs0, obs1, orc0, orc1 = env.reset_privileged(seeds=[111, 222, 333, 444])
            self.assertEqual(obs0.fighters.shape, orc0.fighters.shape)
            # In live FOW mode on turn 0, unseen opponent bench slots 7..11 must have fighter_id == 0
            # and isRevealed (feature index 82) == 0.
            self.assertTrue(np.all(obs0.fighter_ids[:, 7:12] == 0), "live obs must mask unseen foe bench IDs")
            self.assertTrue(np.all(obs0.fighters[:, 7:12, 82] == 0.0), "live obs must mask unseen foe isRevealed")
            # In oracle mode on turn 0, ALL 6 foe slots (6..11) must be revealed with real monster IDs!
            self.assertTrue(np.all(orc0.fighter_ids[:, 6:12] > 0), "oracle obs must expose all 6 foe IDs")
            self.assertTrue(np.all(orc0.fighters[:, 6:12, 82] == 1.0), "oracle obs must mark all 6 foes revealed")
            # Step once and verify step_async_privileged / step_wait_privileged
            a0 = np.array([int(np.flatnonzero(obs0.mask[i])[0]) for i in range(4)], dtype=np.int64)
            a1 = np.array([int(np.flatnonzero(obs1.mask[i])[0]) for i in range(4)], dtype=np.int64)
            h = env.step_async_privileged(actions0=a0, actions1=a1, shaping=0.0)
            o0, o1, c0, c1, r0, r1, dones, outcomes = env.step_wait_privileged(h)
            self.assertEqual(o0.fighters.shape, (4, 12, 122))
            self.assertEqual(c0.fighters.shape, (4, 12, 122))
            self.assertTrue(np.all(c0.fighter_ids[:, 6:12] > 0))
            self.assertTrue(np.all(np.isfinite(r0)))
            self.assertTrue(np.all(np.isfinite(c0.fighters)))

    def test_bradley_terry_elo_exactness(self) -> None:
        """Verify Bradley-Terry Elo matches theoretical logistic formula and anchors cleanly at 1500."""
        # True strengths: A = +100 Elo over B, B = +100 Elo over C
        names = ["A", "B", "C"]
        p_100 = 1.0 / (1.0 + 10.0 ** (-100.0 / 400.0))
        p_200 = 1.0 / (1.0 + 10.0 ** (-200.0 / 400.0))
        scores = {
            "A": {"B": p_100, "C": p_200},
            "B": {"A": 1.0 - p_100, "C": p_100},
            "C": {"A": 1.0 - p_200, "B": 1.0 - p_100},
        }
        games = {a: {b: 1000 for b in names if b != a} for a in names}
        elos = fit_bradley_terry_elo(names, scores, games, anchor_name="B", prior_draws=0.0)
        self.assertAlmostEqual(elos["B"], 1500.0, places=4)
        self.assertAlmostEqual(elos["A"], 1600.0, places=1)
        self.assertAlmostEqual(elos["C"], 1400.0, places=1)

    def test_train_v65_privileged_critic_ema_grad_accum_smoke(self) -> None:
        """End-to-end smoke test for Privileged Critic + Live Value Distillation + EMA + Grad Accum."""
        with tempfile.TemporaryDirectory(prefix="seer_v65_smoke_") as tmpdir:
            cmd = [
                sys.executable,
                "-u",
                str(RL_DIR / "train.py"),
                "--obs-mode", "live",
                "--team-size", "6",
                "--rule-mode", "sports",
                "--build-mode", "resist_only",
                "--workers", "4",
                "--envs-per-worker", "4",
                "--rollout-steps", "4",
                "--updates", "2",
                "--ppo-epochs", "1",
                "--minibatch", "16",
                "--grad-accum", "2",
                "--privileged-critic",
                "--live-val-distill", "0.5",
                "--ema-decay", "0.99",
                "--d-model", "32",
                "--layers", "1",
                "--nhead", "4",
                "--ff-mult", "4",
                "--lr", "5e-5",
                "--kl-coef", "0.005",
                "--kl-refresh-every", "2",
                "--shaping", "0.0",
                "--shaping-end-frac", "0.0",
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
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            self.assertEqual(proc.returncode, 0, f"train.py failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
            self.assertIn("priv_critic=True", proc.stdout)
            self.assertIn("pvf=", proc.stdout)
            self.assertIn("grad_accum=2", proc.stdout)
            out_dir = Path(tmpdir)
            for fname in (
                "latest_6v6.pt",
                "upd0002_6v6.pt",
                "ema_latest_6v6.pt",
                "ema_upd0002_6v6.pt",
                "priv_critic_latest_6v6.pt",
                "best_6v6.pt",
            ):
                fpath = out_dir / fname
                self.assertTrue(fpath.exists(), f"Missing expected checkpoint {fname}")
            m_raw, meta_raw = load_checkpoint(out_dir / "upd0002_6v6.pt", torch.device("cpu"))
            m_ema, meta_ema = load_checkpoint(out_dir / "ema_upd0002_6v6.pt", torch.device("cpu"))
            self.assertTrue(meta_ema.get("is_ema"))
            # EMA weights must differ slightly from raw weights after gradient steps
            diffs = sum(
                float((p1 - p2).abs().sum().item())
                for p1, p2 in zip(m_raw.parameters(), m_ema.parameters())
            )
            self.assertGreater(diffs, 0.0, "EMA weights should diverge smoothly from raw weights after updates")


if __name__ == "__main__":
    unittest.main()
