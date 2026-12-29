"""Vectorized Python bridge to parallel Node.js Seer headless battle workers (1v1 through 6v6)."""
from __future__ import annotations

import json
import struct
import subprocess
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
BRIDGE_SCRIPT = REPO_ROOT / "rl" / "bridge.mjs"
_OUTCOME_LUT = (None, "A", "B", "draw")
_U32_STRUCT = struct.Struct("<I")


def _align4(n: int) -> int:
    return (n + 3) & ~3


def _read_exact(stream: Any, n: int) -> bytearray:
    buf = bytearray(n)
    _read_exact_into(stream, memoryview(buf))
    return buf


def _read_exact_into(stream: Any, mv: memoryview) -> None:
    n = len(mv)
    pos = 0
    while pos < n:
        got = stream.readinto(mv[pos:])
        if not got:
            raise EOFError(f"Unexpected EOF from Node RL bridge ({pos}/{n} bytes)")
        pos += got


@dataclass
class ObsBatch:
    global_feat: np.ndarray  # [B, 46] float32
    fighters: np.ndarray     # [B, F, 173] float32
    fighter_ids: np.ndarray  # [B, F] int64
    actions: np.ndarray      # [B, A, 34] float32
    move_ids: np.ndarray     # [B, A] int64
    mask: np.ndarray         # [B, A] bool
    need_action: np.ndarray  # [B] bool
    history: np.ndarray | None = None      # [B, H, 18] float32
    history_ids: np.ndarray | None = None  # [B, H, 4] int64

    @staticmethod
    def empty(
        batch_size: int,
        dims: dict[str, int],
        *,
        fp16: bool = False,
        pin_memory: bool = False,
    ) -> "ObsBatch":
        g = dims["global"]
        f = dims["num_fighters"]
        fd = dims["fighter"]
        a = dims["num_actions"]
        ad = dims["action"]
        h = int(dims.get("history_len", 0))
        hd = int(dims.get("history", 0))
        hid = int(dims.get("history_ids", 4))
        f_dt = np.float16 if fp16 else np.float32
        if pin_memory:
            import torch

            tf_dt = torch.float16 if fp16 else torch.float32

            def _alloc(shape: tuple[int, ...], t_dt: Any) -> np.ndarray:
                return torch.empty(shape, dtype=t_dt, pin_memory=True).numpy()

            return ObsBatch(
                global_feat=_alloc((batch_size, g), tf_dt),
                fighters=_alloc((batch_size, f, fd), tf_dt),
                fighter_ids=_alloc((batch_size, f), torch.int64),
                actions=_alloc((batch_size, a, ad), tf_dt),
                move_ids=_alloc((batch_size, a), torch.int64),
                mask=_alloc((batch_size, a), torch.bool),
                need_action=np.empty((batch_size,), dtype=np.bool_),
                history=_alloc((batch_size, h, hd), tf_dt) if h > 0 and hd > 0 else None,
                history_ids=_alloc((batch_size, h, hid), torch.int64) if h > 0 and hd > 0 else None,
            )
        return ObsBatch(
            global_feat=np.empty((batch_size, g), dtype=f_dt),
            fighters=np.empty((batch_size, f, fd), dtype=f_dt),
            fighter_ids=np.empty((batch_size, f), dtype=np.int64),
            actions=np.empty((batch_size, a, ad), dtype=f_dt),
            move_ids=np.empty((batch_size, a), dtype=np.int64),
            mask=np.empty((batch_size, a), dtype=np.bool_),
            need_action=np.empty((batch_size,), dtype=np.bool_),
            history=np.empty((batch_size, h, hd), dtype=f_dt) if h > 0 and hd > 0 else None,
            history_ids=np.empty((batch_size, h, hid), dtype=np.int64) if h > 0 and hd > 0 else None,
        )

    @staticmethod
    def from_list(obs_list: list[dict[str, Any]]) -> "ObsBatch":
        has_hist = bool(obs_list and "history" in obs_list[0] and obs_list[0]["history"] is not None)
        return ObsBatch(
            global_feat=np.asarray([o["global"] for o in obs_list], dtype=np.float32),
            fighters=np.asarray([o["fighters"] for o in obs_list], dtype=np.float32),
            fighter_ids=np.asarray([o["fighter_ids"] for o in obs_list], dtype=np.int64),
            actions=np.asarray([o["actions"] for o in obs_list], dtype=np.float32),
            move_ids=np.asarray([o["move_ids"] for o in obs_list], dtype=np.int64),
            mask=np.asarray([o["mask"] for o in obs_list], dtype=np.bool_),
            need_action=np.asarray([o.get("need_action", True) for o in obs_list], dtype=np.bool_),
            history=np.asarray([o["history"] for o in obs_list], dtype=np.float32) if has_hist else None,
            history_ids=np.asarray([o["history_ids"] for o in obs_list], dtype=np.int64) if has_hist else None,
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
            history=self.history[start:end] if self.history is not None else None,
            history_ids=self.history_ids[start:end] if self.history_ids is not None else None,
        )

    def copy(self) -> "ObsBatch":
        return ObsBatch(
            global_feat=self.global_feat.copy(),
            fighters=self.fighters.copy(),
            fighter_ids=self.fighter_ids.copy(),
            actions=self.actions.copy(),
            move_ids=self.move_ids.copy(),
            mask=self.mask.copy(),
            need_action=self.need_action.copy(),
            history=self.history.copy() if self.history is not None else None,
            history_ids=self.history_ids.copy() if self.history_ids is not None else None,
        )

    def select(self, indices: np.ndarray | list[int]) -> "ObsBatch":
        idx = np.asarray(indices, dtype=np.intp)
        if idx.ndim == 1 and len(idx) > 0:
            st = int(idx[0])
            en = int(idx[-1]) + 1
            if st >= 0 and (en - st) == len(idx) and (len(idx) == 1 or bool(np.all(idx[1:] == idx[:-1] + 1))):
                return self.slice(st, en)
        return ObsBatch(
            global_feat=self.global_feat[idx],
            fighters=self.fighters[idx],
            fighter_ids=self.fighter_ids[idx],
            actions=self.actions[idx],
            move_ids=self.move_ids[idx],
            mask=self.mask[idx],
            need_action=self.need_action[idx],
            history=self.history[idx] if self.history is not None else None,
            history_ids=self.history_ids[idx] if self.history_ids is not None else None,
        )

    @classmethod
    def concat(cls, batches: list["ObsBatch"]) -> "ObsBatch":
        if len(batches) == 1:
            return batches[0]
        has_hist = batches[0].history is not None and batches[0].history_ids is not None
        return cls(
            global_feat=np.concatenate([b.global_feat for b in batches], axis=0),
            fighters=np.concatenate([b.fighters for b in batches], axis=0),
            fighter_ids=np.concatenate([b.fighter_ids for b in batches], axis=0),
            actions=np.concatenate([b.actions for b in batches], axis=0),
            move_ids=np.concatenate([b.move_ids for b in batches], axis=0),
            mask=np.concatenate([b.mask for b in batches], axis=0),
            need_action=np.concatenate([b.need_action for b in batches], axis=0),
            history=np.concatenate([b.history for b in batches if b.history is not None], axis=0) if has_hist else None,
            history_ids=np.concatenate([b.history_ids for b in batches if b.history_ids is not None], axis=0) if has_hist else None,
        )


def _unpack_obs_block(buf: memoryview, n: int, dims: dict[str, int]) -> ObsBatch:
    dst = ObsBatch.empty(n, dims)
    _unpack_obs_block_into(buf, 0, n, dims, dst, 0)
    return dst


def _unpack_obs_block_into(
    buf: memoryview,
    off: int,
    n: int,
    dims: dict[str, int],
    dst: ObsBatch,
    dst_start: int,
    *,
    fp16: bool = False,
) -> int:
    g = dims["global"]
    f = dims["num_fighters"]
    fd = dims["fighter"]
    a = dims["num_actions"]
    ad = dims["action"]
    s, e = dst_start, dst_start + n
    f_dt = "<f2" if fp16 else "<f4"
    f_sz = 2 if fp16 else 4

    dst.global_feat[s:e] = np.frombuffer(buf, dtype=f_dt, count=n * g, offset=off).reshape(n, g)
    off += _align4(n * g * f_sz)

    dst.fighters[s:e] = np.frombuffer(buf, dtype=f_dt, count=n * f * fd, offset=off).reshape(n, f, fd)
    off += _align4(n * f * fd * f_sz)

    sz = n * f * 4
    dst.fighter_ids[s:e] = np.frombuffer(buf, dtype="<i4", count=n * f, offset=off).reshape(n, f)
    off += sz

    dst.actions[s:e] = np.frombuffer(buf, dtype=f_dt, count=n * a * ad, offset=off).reshape(n, a, ad)
    off += _align4(n * a * ad * f_sz)

    sz = n * a * 4
    dst.move_ids[s:e] = np.frombuffer(buf, dtype="<i4", count=n * a, offset=off).reshape(n, a)
    off += sz

    dst.mask[s:e] = np.frombuffer(buf, dtype=np.bool_, count=n * a, offset=off).reshape(n, a)
    off += _align4(n * a)

    dst.need_action[s:e] = np.frombuffer(buf, dtype=np.bool_, count=n, offset=off)
    off += _align4(n)

    h = int(dims.get("history_len", 0))
    hd = int(dims.get("history", 0))
    hid = int(dims.get("history_ids", 4))
    if h > 0 and hd > 0 and dst.history is not None and dst.history_ids is not None:
        dst.history[s:e] = np.frombuffer(buf, dtype=f_dt, count=n * h * hd, offset=off).reshape(n, h, hd)
        off += _align4(n * h * hd * f_sz)
        sz = n * h * hid * 4
        dst.history_ids[s:e] = np.frombuffer(buf, dtype="<i4", count=n * h * hid, offset=off).reshape(n, h, hid)
        off += sz
    return off


class _NodeWorker:
    def __init__(
        self,
        envs_per_worker: int,
        team_size: int = 1,
        rule_mode: str = "sports",
        build_mode: str = "fixed",
        build_profile: str | None = None,
        obs_mode: str = "live",
        obs_style: str = "legacy",
        obs_style_0: str | None = None,
        obs_style_1: str | None = None,
        lead_1v1: bool = False,
        lead_1v1_max_rounds: int = 15,
        pool_mode: str = "core_vs_sparring",
        pool_file: str | None = None,
        sparring_rate: float = 0.0,
        sparring_max: int = 2,
        focus_ids: list[int] | str | None = None,
        focus_rate: float = 0.0,
        focus_max: int = 2,
        real_teams_file: str | None = None,
        real_teams_rate: float = 0.0,
        node_bin: str = "node",
        binary: bool = True,
        privileged_obs: bool = False,
        fp16_obs: bool = False,
    ):
        self.envs_per_worker = envs_per_worker
        self.team_size = team_size
        self.rule_mode = rule_mode
        self.obs_mode = obs_mode
        self.obs_style = str(obs_style)
        self.obs_style_0 = str(obs_style_0) if obs_style_0 else self.obs_style
        self.obs_style_1 = str(obs_style_1) if obs_style_1 else self.obs_style
        self.lead_1v1 = bool(lead_1v1)
        self.lead_1v1_max_rounds = int(lead_1v1_max_rounds)
        self.pool_mode = pool_mode
        self.sparring_rate = float(sparring_rate)
        self.sparring_max = int(sparring_max)
        self.binary = binary
        self.privileged_obs = bool(privileged_obs)
        cmd = [
            node_bin,
            str(BRIDGE_SCRIPT),
            "--envs", str(envs_per_worker),
            "--team-size", str(team_size),
            "--rule-mode", str(rule_mode),
            "--build-mode", str(build_mode),
            "--obs-mode", str(obs_mode),
            "--obs-style", str(obs_style),
            "--pool-mode", str(pool_mode),
            "--sparring-rate", str(float(sparring_rate)),
            "--sparring-max", str(int(sparring_max)),
        ]
        if obs_style_0:
            cmd.extend(["--obs-style-0", str(obs_style_0)])
        if obs_style_1:
            cmd.extend(["--obs-style-1", str(obs_style_1)])
        if lead_1v1:
            cmd.extend(["--lead-1v1", "--lead-1v1-max-rounds", str(int(lead_1v1_max_rounds))])
        if binary:
            cmd.append("--binary")
        if fp16_obs:
            cmd.append("--fp16-obs")
        if privileged_obs:
            cmd.append("--privileged-obs")
        if build_profile:
            cmd.extend(["--build-profile", str(build_profile)])
        if pool_file:
            cmd.extend(["--pool-file", str(pool_file)])
        if focus_ids:
            focus_str = (
                ",".join(str(int(x)) for x in focus_ids)
                if isinstance(focus_ids, (list, tuple, set))
                else str(focus_ids).strip()
            )
            if focus_str:
                cmd.extend([
                    "--focus-ids", focus_str,
                    "--focus-rate", str(float(focus_rate)),
                    "--focus-max", str(int(focus_max)),
                ])
        if real_teams_file and real_teams_rate > 0.0:
            cmd.extend(["--real-teams-file", str(real_teams_file), "--real-teams-rate", str(float(real_teams_rate))])
        if binary:
            self.proc = subprocess.Popen(
                cmd,
                cwd=str(REPO_ROOT),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=262144,
            )
        else:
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
        self._len_buf = bytearray(4)
        self._rx_buf = bytearray()

    def call(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self.binary:
            hdr, _ = self.call_bin(payload)
            return hdr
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

    def call_bin(self, payload: dict[str, Any]) -> tuple[dict[str, Any], memoryview | None]:
        assert self.proc.stdin is not None and self.proc.stdout is not None
        req = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        self.proc.stdin.write(req)
        self.proc.stdin.flush()
        try:
            _read_exact_into(self.proc.stdout, memoryview(self._len_buf))
            (hdr_len,) = _U32_STRUCT.unpack_from(self._len_buf, 0)
            hdr_bytes = _read_exact(self.proc.stdout, hdr_len)
            hdr = json.loads(hdr_bytes)
            bin_len = int(hdr.get("bin", 0))
            if bin_len > 0:
                if len(self._rx_buf) < bin_len:
                    self._rx_buf = bytearray(bin_len)
                bin_mv = memoryview(self._rx_buf)[:bin_len]
                _read_exact_into(self.proc.stdout, bin_mv)
                bin_buf: memoryview | None = bin_mv
            else:
                bin_buf = None
        except EOFError as exc:
            err = self.proc.stderr.read().decode("utf-8", errors="replace") if self.proc.stderr else ""
            raise RuntimeError(f"Node RL bridge exited unexpectedly ({exc}):\n{err}") from exc
        if not hdr.get("ok"):
            raise RuntimeError(f"Node RL bridge error: {hdr.get('error')}")
        return hdr, bin_buf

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
        obs_mode: str = "live",
        obs_style: str = "legacy",
        obs_style_0: str | None = None,
        obs_style_1: str | None = None,
        lead_1v1: bool = False,
        lead_1v1_max_rounds: int = 15,
        pool_mode: str = "core_vs_sparring",
        pool_file: str | None = None,
        sparring_rate: float = 0.0,
        sparring_max: int = 2,
        focus_ids: list[int] | str | None = None,
        focus_rate: float = 0.0,
        focus_max: int = 2,
        real_teams_file: str | None = None,
        real_teams_rate: float = 0.0,
        node_bin: str = "node",
        binary: bool = True,
        privileged_obs: bool = False,
        fp16_obs: bool = False,
    ):
        self.num_workers = num_workers
        self.envs_per_worker = envs_per_worker
        self.team_size = team_size
        self.rule_mode = rule_mode
        self.build_mode = build_mode
        self.obs_mode = obs_mode
        self.obs_style = str(obs_style)
        self.obs_style_0 = str(obs_style_0) if obs_style_0 else self.obs_style
        self.obs_style_1 = str(obs_style_1) if obs_style_1 else self.obs_style
        self.lead_1v1 = bool(lead_1v1)
        self.lead_1v1_max_rounds = int(lead_1v1_max_rounds)
        self.pool_mode = pool_mode
        self.pool_file = pool_file
        self.sparring_rate = float(sparring_rate)
        self.sparring_max = int(sparring_max)
        self.focus_ids = focus_ids
        self.focus_rate = float(focus_rate)
        self.focus_max = int(focus_max)
        self.real_teams_file = real_teams_file
        self.real_teams_rate = float(real_teams_rate)
        self.binary = binary
        self.privileged_obs = bool(privileged_obs)
        self.fp16_obs = bool(fp16_obs)
        self.num_envs = num_workers * envs_per_worker
        self.workers = [
            _NodeWorker(
                envs_per_worker,
                team_size=team_size,
                rule_mode=rule_mode,
                build_mode=build_mode,
                build_profile=build_profile,
                obs_mode=obs_mode,
                obs_style=obs_style,
                obs_style_0=obs_style_0,
                obs_style_1=obs_style_1,
                lead_1v1=lead_1v1,
                lead_1v1_max_rounds=lead_1v1_max_rounds,
                pool_mode=pool_mode,
                pool_file=pool_file,
                sparring_rate=sparring_rate,
                sparring_max=sparring_max,
                focus_ids=focus_ids,
                focus_rate=focus_rate,
                focus_max=focus_max,
                real_teams_file=real_teams_file,
                real_teams_rate=real_teams_rate,
                node_bin=node_bin,
                binary=binary,
                privileged_obs=privileged_obs,
                fp16_obs=fp16_obs,
            )
            for _ in range(num_workers)
        ]
        self.pool = ThreadPoolExecutor(max_workers=num_workers)
        self.info = self.workers[0].call({"cmd": "info"})
        self.fp16_obs = bool(self.info.get("fp16_obs", False))
        self.dims = self.info["dims"]
        self.roster = self.info["roster"]
        self.core_indices: list[int] = [int(i) for i in self.info.get("core_indices", range(len(self.roster)))]
        self.sparring_indices: list[int] = [int(i) for i in self.info.get("sparring_indices", [])]
        self.monster_vocab_size = int(self.info["monster_vocab_size"])
        self.move_vocab_size = int(self.info["move_vocab_size"])

    def set_pool_config(
        self,
        *,
        env_sparring_rates: list[float] | np.ndarray | None = None,
        env_orc1_mask: list[int] | np.ndarray | None = None,
        pool_mode: str | None = None,
        sparring_rate: float | None = None,
        sparring_max: int | None = None,
        focus_ids: list[int] | str | None = None,
        focus_rate: float | None = None,
        focus_max: int | None = None,
    ) -> None:
        """Update pool sampling config (including per-env sparring rates, focus warmup, & oracle-side1 mask) across all workers."""
        rates_list = (
            [float(x) for x in env_sparring_rates]
            if env_sparring_rates is not None
            else None
        )
        orc1_list = (
            [1 if int(x) else 0 for x in env_orc1_mask]
            if env_orc1_mask is not None
            else None
        )
        if pool_mode is not None:
            self.pool_mode = str(pool_mode)
        if sparring_rate is not None:
            self.sparring_rate = float(sparring_rate)
        if sparring_max is not None:
            self.sparring_max = int(sparring_max)
        if focus_ids is not None:
            self.focus_ids = focus_ids
        if focus_rate is not None:
            self.focus_rate = float(focus_rate)
        if focus_max is not None:
            self.focus_max = int(focus_max)

        def _cfg(w_idx: int) -> None:
            payload: dict[str, Any] = {"cmd": "set_pool_config"}
            if pool_mode is not None:
                payload["pool_mode"] = pool_mode
            if sparring_rate is not None:
                payload["sparring_rate"] = float(sparring_rate)
            if sparring_max is not None:
                payload["sparring_max"] = int(sparring_max)
            if focus_ids is not None:
                payload["focus_ids"] = (
                    [int(x) for x in focus_ids]
                    if isinstance(focus_ids, (list, tuple, set))
                    else str(focus_ids)
                )
            if focus_rate is not None:
                payload["focus_rate"] = float(focus_rate)
            if focus_max is not None:
                payload["focus_max"] = int(focus_max)
            if rates_list is not None:
                s = w_idx * self.envs_per_worker
                e = s + self.envs_per_worker
                payload["env_sparring_rates"] = rates_list[s:e]
            if orc1_list is not None:
                s = w_idx * self.envs_per_worker
                e = s + self.envs_per_worker
                payload["env_orc1_mask"] = orc1_list[s:e]
            self.workers[w_idx].call(payload)

        list(self.pool.map(_cfg, range(self.num_workers)))

    def reset(
        self,
        pairs: list[list[int]] | None = None,
        teams: list[list[list[int]]] | None = None,
        seeds: list[int] | None = None,
        builds: list[Any] | None = None,
    ) -> tuple[ObsBatch, ObsBatch]:
        if not self.binary:
            def _run_json(w_idx: int) -> dict[str, Any]:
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

            results = list(self.pool.map(_run_json, range(self.num_workers)))
            obs0 = [o for r in results for o in r["obs0"]]
            obs1 = [o for r in results for o in r["obs1"]]
            return ObsBatch.from_list(obs0), ObsBatch.from_list(obs1)

        obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)

        def _run_bin(w_idx: int) -> None:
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
            hdr, bin_buf = self.workers[w_idx].call_bin(payload)
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)

        list(self.pool.map(_run_bin, range(self.num_workers)))
        return obs0, obs1

    def reset_hydrated(
        self,
        snapshots: list[dict[str, Any]],
        seeds: list[int] | None = None,
        side: str = "player",
    ) -> tuple[ObsBatch, ObsBatch]:
        """Reset all envs from truncated real-battle capture snapshots via `translate.mjs` + `hydrateSimState`."""
        assert len(snapshots) == self.num_envs, f"Expected {self.num_envs} snapshots, got {len(snapshots)}"
        if not self.binary:
            def _run_json(w_idx: int) -> dict[str, Any]:
                s = w_idx * self.envs_per_worker
                e = s + self.envs_per_worker
                payload: dict[str, Any] = {
                    "cmd": "reset_hydrated",
                    "snapshots": snapshots[s:e],
                    "side": side,
                }
                if seeds is not None:
                    payload["seeds"] = seeds[s:e]
                return self.workers[w_idx].call(payload)

            results = list(self.pool.map(_run_json, range(self.num_workers)))
            obs0 = [o for r in results for o in r["obs0"]]
            obs1 = [o for r in results for o in r["obs1"]]
            return ObsBatch.from_list(obs0), ObsBatch.from_list(obs1)

        obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)

        def _run_bin(w_idx: int) -> None:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {
                "cmd": "reset_hydrated",
                "snapshots": snapshots[s:e],
                "side": side,
            }
            if seeds is not None:
                payload["seeds"] = seeds[s:e]
            hdr, bin_buf = self.workers[w_idx].call_bin(payload)
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)

        list(self.pool.map(_run_bin, range(self.num_workers)))
        return obs0, obs1

    def reset_privileged(
        self,
        pairs: list[list[int]] | None = None,
        teams: list[list[list[int]]] | None = None,
        seeds: list[int] | None = None,
        builds: list[Any] | None = None,
    ) -> tuple[ObsBatch, ObsBatch, ObsBatch, ObsBatch]:
        """Reset all envs and return both live observations `(obs0, obs1)` and oracle observations `(orc0, orc1)`."""
        assert self.privileged_obs, "reset_privileged requires SeerVecEnv(privileged_obs=True)"
        if not self.binary:
            def _run_json(w_idx: int) -> dict[str, Any]:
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

            results = list(self.pool.map(_run_json, range(self.num_workers)))
            obs0 = ObsBatch.from_list([o for r in results for o in r["obs0"]])
            obs1 = ObsBatch.from_list([o for r in results for o in r["obs1"]])
            orc0 = ObsBatch.from_list([o for r in results for o in r["oracle_obs0"]])
            orc1 = ObsBatch.from_list([o for r in results for o in r["oracle_obs1"]])
            return obs0, obs1, orc0, orc1

        obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        orc0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        orc1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)

        def _run_bin(w_idx: int) -> None:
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
            hdr, bin_buf = self.workers[w_idx].call_bin(payload)
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            off = _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)
            off = _unpack_obs_block_into(mv, off, n, self.dims, orc0, s, fp16=self.fp16_obs)
            _unpack_obs_block_into(mv, off, n, self.dims, orc1, s, fp16=self.fp16_obs)

        list(self.pool.map(_run_bin, range(self.num_workers)))
        return obs0, obs1, orc0, orc1

    def alloc_step_buffers(
        self,
        *,
        pin_memory: bool = False,
    ) -> tuple[ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Pre-allocate reusable output buffers for `step_async(..., out=...)`."""
        return (
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            np.empty((self.num_envs,), dtype=np.float32),
            np.empty((self.num_envs,), dtype=np.float32),
            np.empty((self.num_envs,), dtype=np.bool_),
            np.empty((self.num_envs,), dtype=np.uint8),
        )

    def alloc_step_buffers_privileged(
        self,
        *,
        pin_memory: bool = False,
    ) -> tuple[ObsBatch, ObsBatch, ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Pre-allocate reusable output buffers for `step_async_privileged(..., out=...)`."""
        return (
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs, pin_memory=pin_memory),
            np.empty((self.num_envs,), dtype=np.float32),
            np.empty((self.num_envs,), dtype=np.float32),
            np.empty((self.num_envs,), dtype=np.bool_),
            np.empty((self.num_envs,), dtype=np.uint8),
        )

    def step_async(
        self,
        actions0: np.ndarray | list[int] | None = None,
        actions1: np.ndarray | list[int] | None = None,
        bot0: str | list[str] | None = None,
        bot1: str | list[str] | None = None,
        shaping: float = 0.0,
        gamma: float | None = None,
        ko_bonus: float | None = None,
        auto_reset: bool = True,
        out: tuple[ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None = None,
    ) -> tuple[list[Future], ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Dispatch parallel worker steps immediately and return handle for `step_wait`."""
        assert self.binary, "step_async requires binary=True"
        a0_list = actions0.tolist() if isinstance(actions0, np.ndarray) else ([None if x is None else int(x) for x in actions0] if actions0 is not None else None)
        a1_list = actions1.tolist() if isinstance(actions1, np.ndarray) else ([None if x is None else int(x) for x in actions1] if actions1 is not None else None)

        if out is not None:
            obs0, obs1, r0, r1, dones, outcome_codes = out
        else:
            obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            r0 = np.empty((self.num_envs,), dtype=np.float32)
            r1 = np.empty((self.num_envs,), dtype=np.float32)
            dones = np.empty((self.num_envs,), dtype=np.bool_)
            outcome_codes = np.empty((self.num_envs,), dtype=np.uint8)

        def _run_bin(w_idx: int) -> None:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {
                "cmd": "step_batch",
                "shaping": shaping,
                "auto_reset": auto_reset,
            }
            if gamma is not None:
                payload["gamma"] = gamma
            if a0_list is not None:
                payload["actions0"] = a0_list[s:e]
            if bot0 is not None:
                payload["bot0"] = bot0[s:e] if isinstance(bot0, list) else bot0
            if ko_bonus is not None:
                payload["ko_bonus"] = ko_bonus
            if a1_list is not None:
                payload["actions1"] = a1_list[s:e]
            if bot1 is not None:
                payload["bot1"] = bot1[s:e] if isinstance(bot1, list) else bot1
            hdr, bin_buf = self.workers[w_idx].call_bin(payload)
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            off = _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)
            r0[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            r1[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            dones[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
            off += _align4(n)
            outcome_codes[s:e] = np.frombuffer(mv, dtype=np.uint8, count=n, offset=off)

        futs = [self.pool.submit(_run_bin, w_idx) for w_idx in range(self.num_workers)]
        return futs, obs0, obs1, r0, r1, dones, outcome_codes

    @staticmethod
    def step_wait(
        handle: tuple[list[Future], ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]
    ) -> tuple[ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, list[str | None]]:
        futs, obs0, obs1, r0, r1, dones, outcome_codes = handle
        for f in futs:
            f.result()
        outcomes = [_OUTCOME_LUT[c] for c in outcome_codes.tolist()]
        return obs0, obs1, r0, r1, dones, outcomes

    def step_async_privileged(
        self,
        actions0: np.ndarray | list[int] | None = None,
        actions1: np.ndarray | list[int] | None = None,
        bot0: str | list[str] | None = None,
        bot1: str | list[str] | None = None,
        shaping: float = 0.0,
        gamma: float | None = None,
        ko_bonus: float | None = None,
        auto_reset: bool = True,
        out: tuple[ObsBatch, ObsBatch, ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None = None,
    ) -> tuple[list[Future], ObsBatch, ObsBatch, ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Dispatch parallel worker steps returning both live and oracle observations for Privileged Critic PPO."""
        assert self.binary and self.privileged_obs, "step_async_privileged requires binary=True and privileged_obs=True"
        a0_list = actions0.tolist() if isinstance(actions0, np.ndarray) else ([None if x is None else int(x) for x in actions0] if actions0 is not None else None)
        a1_list = actions1.tolist() if isinstance(actions1, np.ndarray) else ([None if x is None else int(x) for x in actions1] if actions1 is not None else None)

        if out is not None:
            obs0, obs1, orc0, orc1, r0, r1, dones, outcome_codes = out
        else:
            obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            orc0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            orc1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
            r0 = np.empty((self.num_envs,), dtype=np.float32)
            r1 = np.empty((self.num_envs,), dtype=np.float32)
            dones = np.empty((self.num_envs,), dtype=np.bool_)
            outcome_codes = np.empty((self.num_envs,), dtype=np.uint8)

        def _run_bin(w_idx: int) -> None:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {
                "cmd": "step_batch",
                "shaping": shaping,
                "auto_reset": auto_reset,
            }
            if gamma is not None:
                payload["gamma"] = gamma
            if a0_list is not None:
                payload["actions0"] = a0_list[s:e]
            if bot0 is not None:
                payload["bot0"] = bot0[s:e] if isinstance(bot0, list) else bot0
            if ko_bonus is not None:
                payload["ko_bonus"] = ko_bonus
            if a1_list is not None:
                payload["actions1"] = a1_list[s:e]
            if bot1 is not None:
                payload["bot1"] = bot1[s:e] if isinstance(bot1, list) else bot1
            hdr, bin_buf = self.workers[w_idx].call_bin(payload)
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            off = _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)
            r0[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            r1[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            dones[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
            off += _align4(n)
            outcome_codes[s:e] = np.frombuffer(mv, dtype=np.uint8, count=n, offset=off)
            off += _align4(n)
            off = _unpack_obs_block_into(mv, off, n, self.dims, orc0, s, fp16=self.fp16_obs)
            if hdr.get("has_orc1", True):
                _unpack_obs_block_into(mv, off, n, self.dims, orc1, s, fp16=self.fp16_obs)

        futs = [self.pool.submit(_run_bin, w_idx) for w_idx in range(self.num_workers)]
        return futs, obs0, obs1, orc0, orc1, r0, r1, dones, outcome_codes

    @staticmethod
    def step_wait_privileged(
        handle: tuple[list[Future], ObsBatch, ObsBatch, ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, np.ndarray]
    ) -> tuple[ObsBatch, ObsBatch, ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, list[str | None]]:
        futs, obs0, obs1, orc0, orc1, r0, r1, dones, outcome_codes = handle
        for f in futs:
            f.result()
        outcomes = [_OUTCOME_LUT[c] for c in outcome_codes.tolist()]
        return obs0, obs1, orc0, orc1, r0, r1, dones, outcomes

    def step(
        self,
        actions0: np.ndarray | list[int] | None = None,
        actions1: np.ndarray | list[int] | None = None,
        bot0: str | list[str] | None = None,
        bot1: str | list[str] | None = None,
        shaping: float = 0.0,
        gamma: float | None = None,
        ko_bonus: float | None = None,
        auto_reset: bool = True,
    ) -> tuple[ObsBatch, ObsBatch, np.ndarray, np.ndarray, np.ndarray, list[str | None]]:
        if self.binary:
            return self.step_wait(
                self.step_async(
                    actions0=actions0,
                    actions1=actions1,
                    bot0=bot0,
                    bot1=bot1,
                    shaping=shaping,
                    gamma=gamma,
                    ko_bonus=ko_bonus,
                    auto_reset=auto_reset,
                )
            )

        a0_list = [None if x is None else int(x) for x in actions0] if actions0 is not None else None
        a1_list = [None if x is None else int(x) for x in actions1] if actions1 is not None else None

        def _run(w_idx: int) -> dict[str, Any]:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            payload: dict[str, Any] = {
                "cmd": "step_batch",
                "shaping": shaping,
                "auto_reset": auto_reset,
            }
            if gamma is not None:
                payload["gamma"] = gamma
            if a0_list is not None:
                payload["actions0"] = a0_list[s:e]
            if bot0 is not None:
                payload["bot0"] = bot0[s:e] if isinstance(bot0, list) else bot0
            if ko_bonus is not None:
                payload["ko_bonus"] = ko_bonus
            if a1_list is not None:
                payload["actions1"] = a1_list[s:e]
            if bot1 is not None:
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

    def step_collect(
        self,
        bot0: str | list[str] | None = None,
        bot1: str | list[str] | None = None,
        actions0: np.ndarray | list[int] | None = None,
        actions1: np.ndarray | list[int] | None = None,
        label_teacher0: bool | list[bool] = False,
        label_teacher1: bool | list[bool] = False,
        dagger_beta: float = 0.0,
        sample_teacher_prob: float = 0.15,
        auto_reset: bool = True,
    ) -> dict[str, Any]:
        """Step all parallel envs (bots or NN actions for DAgger) and return dense teacher Nash policies & values."""
        a0_list = [int(x) for x in actions0] if actions0 is not None else None
        a1_list = [int(x) for x in actions1] if actions1 is not None else None

        def _make_payload(s: int, e: int) -> dict[str, Any]:
            payload: dict[str, Any] = {
                "cmd": "step_batch",
                "return_policies": True,
                "sample_teacher_prob": sample_teacher_prob,
                "dagger_beta": float(dagger_beta),
                "shaping": 0.0,
                "auto_reset": auto_reset,
            }
            if a0_list is not None:
                payload["actions0"] = a0_list[s:e]
            elif bot0 is not None:
                payload["bot0"] = bot0[s:e] if isinstance(bot0, list) else bot0
            if a1_list is not None:
                payload["actions1"] = a1_list[s:e]
            elif bot1 is not None:
                payload["bot1"] = bot1[s:e] if isinstance(bot1, list) else bot1
            if label_teacher0:
                payload["label_teacher0"] = label_teacher0[s:e] if isinstance(label_teacher0, list) else bool(label_teacher0)
            if label_teacher1:
                payload["label_teacher1"] = label_teacher1[s:e] if isinstance(label_teacher1, list) else bool(label_teacher1)
            return payload

        if not self.binary:
            def _run_json(w_idx: int) -> dict[str, Any]:
                s = w_idx * self.envs_per_worker
                e = s + self.envs_per_worker
                return self.workers[w_idx].call(_make_payload(s, e))

            results = list(self.pool.map(_run_json, range(self.num_workers)))
            return {
                "obs0": ObsBatch.from_list([o for r in results for o in r["obs0"]]),
                "obs1": ObsBatch.from_list([o for r in results for o in r["obs1"]]),
                "dones": np.asarray([x for r in results for x in r["dones"]], dtype=np.bool_),
                "outcomes": [x for r in results for x in r["outcomes"]],
                "pol0": [x for r in results for x in r["pol0"]],
                "pol1": [x for r in results for x in r["pol1"]],
                "val0": np.asarray([x for r in results for x in r["val0"]], dtype=np.float32),
                "val1": np.asarray([x for r in results for x in r["val1"]], dtype=np.float32),
                "act0": np.asarray([x for r in results for x in r["act0"]], dtype=np.int64),
                "act1": np.asarray([x for r in results for x in r["act1"]], dtype=np.int64),
            }

        obs0 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        obs1 = ObsBatch.empty(self.num_envs, self.dims, fp16=self.fp16_obs)
        dones = np.empty((self.num_envs,), dtype=np.bool_)
        outcome_codes = np.empty((self.num_envs,), dtype=np.uint8)
        n_act = self.dims["num_actions"]
        pol0_arr = np.empty((self.num_envs, n_act), dtype=np.float32)
        pol1_arr = np.empty((self.num_envs, n_act), dtype=np.float32)
        has_pol0 = np.empty((self.num_envs,), dtype=np.bool_)
        has_pol1 = np.empty((self.num_envs,), dtype=np.bool_)
        val0 = np.empty((self.num_envs,), dtype=np.float32)
        val1 = np.empty((self.num_envs,), dtype=np.float32)
        act0 = np.empty((self.num_envs,), dtype=np.int64)
        act1 = np.empty((self.num_envs,), dtype=np.int64)

        def _run_bin(w_idx: int) -> None:
            s = w_idx * self.envs_per_worker
            e = s + self.envs_per_worker
            hdr, bin_buf = self.workers[w_idx].call_bin(_make_payload(s, e))
            assert bin_buf is not None
            n = int(hdr["n"])
            mv = memoryview(bin_buf)
            off = _unpack_obs_block_into(mv, 0, n, self.dims, obs0, s, fp16=self.fp16_obs)
            off = _unpack_obs_block_into(mv, off, n, self.dims, obs1, s, fp16=self.fp16_obs)
            off += n * 8  # skip rewards0, rewards1
            dones[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
            off += _align4(n)
            outcome_codes[s:e] = np.frombuffer(mv, dtype=np.uint8, count=n, offset=off)
            off += _align4(n)
            pol0_arr[s:e] = np.frombuffer(mv, dtype="<f4", count=n * n_act, offset=off).reshape(n, n_act)
            off += n * n_act * 4
            pol1_arr[s:e] = np.frombuffer(mv, dtype="<f4", count=n * n_act, offset=off).reshape(n, n_act)
            off += n * n_act * 4
            val0[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            val1[s:e] = np.frombuffer(mv, dtype="<f4", count=n, offset=off)
            off += n * 4
            act0[s:e] = np.frombuffer(mv, dtype="<i4", count=n, offset=off)
            off += n * 4
            act1[s:e] = np.frombuffer(mv, dtype="<i4", count=n, offset=off)
            off += n * 4
            has_pol0[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)
            off += _align4(n)
            has_pol1[s:e] = np.frombuffer(mv, dtype=np.bool_, count=n, offset=off)

        list(self.pool.map(_run_bin, range(self.num_workers)))
        return {
            "obs0": obs0,
            "obs1": obs1,
            "dones": dones,
            "outcomes": [_OUTCOME_LUT[c] for c in outcome_codes.tolist()],
            "pol0": [pol0_arr[i] if has_pol0[i] else None for i in range(self.num_envs)],
            "pol1": [pol1_arr[i] if has_pol1[i] else None for i in range(self.num_envs)],
            "val0": val0,
            "val1": val1,
            "act0": act0,
            "act1": act1,
        }

    def strategy_action(self, worker_idx: int = 0, env_idx: int = 0, side: int = 1, samples: int = 1) -> dict[str, Any]:
        return self.workers[worker_idx].call({
            "cmd": "strategy_action",
            "env_idx": env_idx,
            "side": side,
            "samples": samples,
        })

    def describe_env(self, worker_idx: int = 0, env_idx: int = 0) -> dict[str, Any]:
        return self.workers[worker_idx].call({"cmd": "describe_env", "env_idx": env_idx})

    def search_start_raw(
        self,
        worker_idx: int,
        env_idx: int,
        side: int,
        *,
        options: dict[str, Any] | None = None,
        root_probs_self: list[float] | None = None,
        root_val: float | None = None,
    ) -> tuple[dict[str, Any], bytearray | None]:
        """Binary-aware `search_start` returning raw `(hdr, bin_buf)` for direct zero-copy wave unpacking."""
        payload: dict[str, Any] = {
            "cmd": "search_start",
            "env_idx": int(env_idx),
            "side": int(side),
            "options": options or {},
        }
        if root_probs_self is not None:
            payload["root_probs_self"] = root_probs_self
        if root_val is not None:
            payload["root_val"] = float(root_val)
        if self.binary:
            return self.workers[worker_idx].call_bin(payload)
        return self.workers[worker_idx].call(payload), None

    def search_step_raw(
        self,
        worker_idx: int,
        session_id: int,
        probs: list[list[float]],
        values: list[float],
    ) -> tuple[dict[str, Any], bytearray | None]:
        """Binary-aware `search_step` returning raw `(hdr, bin_buf)` for direct zero-copy wave unpacking."""
        payload = {
            "cmd": "search_step",
            "session_id": int(session_id),
            "probs": probs,
            "values": values,
        }
        if self.binary:
            return self.workers[worker_idx].call_bin(payload)
        return self.workers[worker_idx].call(payload), None

    def unpack_obs_raw_into(
        self,
        bin_buf: bytearray | memoryview,
        n: int,
        dst: ObsBatch,
        dst_start: int,
    ) -> int:
        """Unpack `n` binary observations directly into `dst[dst_start:dst_start+n]`."""
        mv = bin_buf if isinstance(bin_buf, memoryview) else memoryview(bin_buf)
        return _unpack_obs_block_into(mv, 0, n, self.dims, dst, dst_start)

    def search_start(
        self,
        worker_idx: int,
        env_idx: int,
        side: int,
        *,
        options: dict[str, Any] | None = None,
        root_probs_self: list[float] | None = None,
        root_val: float | None = None,
    ) -> dict[str, Any]:
        hdr, bin_buf = self.search_start_raw(
            worker_idx,
            env_idx,
            side,
            options=options,
            root_probs_self=root_probs_self,
            root_val=root_val,
        )
        if self.binary and hdr.get("obs_bin") and bin_buf is not None:
            hdr["obs"] = _unpack_obs_block(memoryview(bin_buf), int(hdr["obs_n"]), self.dims)
        return hdr

    def search_step(
        self,
        worker_idx: int,
        session_id: int,
        probs: list[list[float]],
        values: list[float],
    ) -> dict[str, Any]:
        hdr, bin_buf = self.search_step_raw(worker_idx, session_id, probs, values)
        if self.binary and hdr.get("obs_bin") and bin_buf is not None:
            hdr["obs"] = _unpack_obs_block(memoryview(bin_buf), int(hdr["obs_n"]), self.dims)
        return hdr

    def search_cancel(self, worker_idx: int, session_id: int | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"cmd": "search_cancel"}
        if session_id is not None:
            payload["session_id"] = int(session_id)
        return self.workers[worker_idx].call(payload)

    def close(self) -> None:
        self.pool.shutdown(wait=False)
        for w in self.workers:
            w.close()

    def __enter__(self) -> "SeerVecEnv":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()
