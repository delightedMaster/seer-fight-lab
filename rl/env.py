"""Vectorized Python bridge to parallel Node.js Seer headless battle workers (1v1 through 6v6)."""
from __future__ import annotations

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
BRIDGE_SCRIPT = REPO_ROOT / "rl" / "bridge.mjs"


@dataclass
class ObsBatch:
    global_feat: np.ndarray  # [B, 14] float32
    fighters: np.ndarray     # [B, F, 64] float32
    fighter_ids: np.ndarray  # [B, F] int64
    actions: np.ndarray      # [B, A, 34] float32
    move_ids: np.ndarray     # [B, A] int64
    mask: np.ndarray         # [B, A] bool
    need_action: np.ndarray  # [B] bool

    @staticmethod
    def from_list(obs_list: list[dict[str, Any]]) -> "ObsBatch":
        return ObsBatch(
            global_feat=np.asarray([o["global"] for o in obs_list], dtype=np.float32),
            fighters=np.asarray([o["fighters"] for o in obs_list], dtype=np.float32),
            fighter_ids=np.asarray([o["fighter_ids"] for o in obs_list], dtype=np.int64),
            actions=np.asarray([o["actions"] for o in obs_list], dtype=np.float32),
            move_ids=np.asarray([o["move_ids"] for o in obs_list], dtype=np.int64),
            mask=np.asarray([o["mask"] for o in obs_list], dtype=np.bool_),
            need_action=np.asarray([o.get("need_action", True) for o in obs_list], dtype=np.bool_),
        )

    def slice(self, start: int, end: int) -> "ObsBatch":
        return ObsBatch(
            global_feat=self.global_feat[start:end],
            fighters=self.fighters[start:end],
            fighter_ids=self.fighter_ids[start:end],
            actions=self.actions[start:end],
            move_ids=self.move_ids[start:end],
            mask=self.mask[start:end],
            need_action=self.need_action[start:end],
        )


class _NodeWorker:
    def __init__(
        self,
        envs_per_worker: int,
        team_size: int = 1,
        rule_mode: str = "sports",
        build_mode: str = "fixed",
        build_profile: str | None = None,
        node_bin: str = "node",
    ):
        self.envs_per_worker = envs_per_worker
        self.team_size = team_size
        self.rule_mode = rule_mode
        cmd = [
            node_bin,
            str(BRIDGE_SCRIPT),
            "--envs", str(envs_per_worker),
            "--team-size", str(team_size),
            "--rule-mode", str(rule_mode),
            "--build-mode", str(build_mode),
        ]
        if build_profile:
            cmd.extend(["--build-profile", str(build_profile)])
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        assert self.proc.stdin is not None and self.proc.stdout is not None

    def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read() if self.proc.stderr else ""
            raise RuntimeError(f"Node RL bridge exited unexpectedly:\n{err}")
        data = json.loads(line)
        if not data.get("ok"):
            raise RuntimeError(f"Node RL bridge error: {data.get('error')}")
        return data

    def close(self) -> None:
        if self.proc.poll() is None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
                self.proc.terminate()
                self.proc.wait(timeout=3)
            except Exception:
                self.proc.kill()


class SeerVecEnv:
    """Multi-process vectorized Seer environment (supports team_size=1..6)."""

    def __init__(
        self,
        num_workers: int = 4,
        envs_per_worker: int = 16,
        team_size: int = 1,
        rule_mode: str = "sports",
        build_mode: str = "fixed",
        build_profile: str | None = None,
        node_bin: str = "node",
    ):
        self.num_workers = num_workers
        self.envs_per_worker = envs_per_worker
        self.team_size = team_size
        self.rule_mode = rule_mode
        self.build_mode = build_mode
        self.num_envs = num_workers * envs_per_worker
        self.workers = [
            _NodeWorker(
                envs_per_worker,
                team_size=team_size,
                rule_mode=rule_mode,
                build_mode=build_mode,
                build_profile=build_profile,
                node_bin=node_bin,
            )
            for _ in range(num_workers)
        ]
        self.pool = ThreadPoolExecutor(max_workers=num_workers)
        self.info = self.workers[0].call({"cmd": "info"})
        self.dims = self.info["dims"]
        self.roster = self.info["roster"]
        self.monster_vocab_size = int(self.info["monster_vocab_size"])
        self.move_vocab_size = int(self.info["move_vocab_size"])

    def reset(
        self,
        pairs: list[list[int]] | None = None,
        teams: list[list[list[int]]] | None = None,
        seeds: list[int] | None = None,
        builds: list[Any] | None = None,
    ) -> tuple[ObsBatch, ObsBatch]:
        def _run(w_idx: int) -> dict[str, Any]:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {"cmd": "reset_batch"}
            if teams is not None:
                payload["teams"] = teams[s:e]
            elif pairs is not None:
                payload["pairs"] = pairs[s:e]
            if seeds is not None:
                payload["seeds"] = seeds[s:e]
            if builds is not None:
                payload["builds"] = builds[s:e]
            return self.workers[w_idx].call(payload)

        results = list(self.pool.map(_run, range(self.num_workers)))
        obs0 = [o for r in results for o in r["obs0"]]
        obs1 = [o for r in results for o in r["obs1"]]
        return ObsBatch.from_list(obs0), ObsBatch.from_list(obs1)

    def step(
        self,
        actions0: np.ndarray | list[int],
        actions1: np.ndarray | list[int] | None = None,
        bot1: str | list[str] | None = None,
        shaping: float = 0.05,
        ko_bonus: float | None = None,
        auto_reset: bool = True,
    ) -> tuple[ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, list[str | None]]:
        a0_list = [int(x) for x in actions0]
        a1_list = [int(x) for x in actions1] if actions1 is not None else None

        def _run(w_idx: int) -> dict[str, Any]:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {
                "cmd": "step_batch",
                "actions0": a0_list[s:e],
                "shaping": shaping,
                "auto_reset": auto_reset,
            }
            if ko_bonus is not None:
                payload["ko_bonus"] = ko_bonus
            if a1_list is not None:
                payload["actions1"] = a1_list[s:e]
            elif bot1 is not None:
                payload["bot1"] = bot1[s:e] if isinstance(bot1, list) else bot1
            return self.workers[w_idx].call(payload)

        results = list(self.pool.map(_run, range(self.num_workers)))
        obs0 = ObsBatch.from_list([o for r in results for o in r["obs0"]])
        obs1 = ObsBatch.from_list([o for r in results for o in r["obs1"]])
        r0 = np.asarray([x for r in results for x in r["rewards0"]], dtype=np.float32)
        r1 = np.asarray([x for r in results for x in r["rewards1"]], dtype=np.float32)
        dones = np.asarray([x for r in results for x in r["dones"]], dtype=np.bool_)
        outcomes = [x for r in results for x in r["outcomes"]]
        return obs0, obs1, r0, r1, dones, outcomes

    def strategy_action(self, worker_idx: int = 0, env_idx: int = 0, side: int = 1, samples: int = 1) -> dict[str, Any]:
        return self.workers[worker_idx].call({
            "cmd": "strategy_action",
            "env_idx": env_idx,
            "side": side,
            "samples": samples,
        })

    def describe_env(self, worker_idx: int = 0, env_idx: int = 0) -> dict[str, Any]:
        return self.workers[worker_idx].call({"cmd": "describe_env", "env_idx": env_idx})

    def close(self) -> None:
        self.pool.shutdown(wait=False)
        for w in self.workers:
            w.close()

    def __enter__(self) -> "SeerVecEnv":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()
