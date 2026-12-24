"""Neural-Guided Online Tree Search Orchestrator (`rl/search_engine.py`).

Bridges any batched policy-value evaluator (`SeerEntityTransformer` on CPU/CUDA or ONNX)
with Node.js's stateful `online_search.mjs` driver (via either `CaptureTranslator` for
live battles or `SeerVecEnv` for offline mirrored 6v6 benchmarks).
"""
from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Any, Callable

import numpy as np
import torch

from env import ObsBatch
from model import SeerEntityTransformer


@dataclass
class SearchConfig:
    """Configuration for inference-time online tree search (1-ply / 2-ply / IS-SM-MCTS)."""

    mode: str = "off"          # "off" | "1ply" | "2ply" | "mcts"
    preset_name: str = ""      # Canonical preset name (e.g. "1ply_wide", "mcts_fast", "mcts")
    num_worlds: int = 2        # Determinized FOW worlds (IS-search)
    top_a: int = 5             # Root self action candidates
    top_b: int = 4             # Root opponent action candidates
    ply2_pairs: int = 8        # Critical Ply-1 (a, b) cells expanded at Ply-2
    ply2_top_a: int = 3        # Ply-2 self actions per expanded node
    ply2_top_b: int = 3        # Ply-2 foe actions per expanded node
    simulations: int = 256     # MCTS total simulations across worlds
    wave_size: int = 16        # MCTS batched leaf expansions per wave
    max_depth: int = 5         # MCTS max search depth (plies)
    internal_top_a: int = 4    # MCTS branching factor for internal self nodes
    internal_top_b: int = 4    # MCTS branching factor for internal foe nodes
    c_puct_root: float = 1.15
    c_puct: float = 0.85
    early_stop: bool = True
    mean_roll: bool = True     # Use mean damage roll & skip <50% crit noise
    strict_live_fow: bool = True
    keep_foe_auras: bool = False
    prior_weight: float = 0.30
    prior_temp: float = 1.0
    label_temp: float = 0.0
    label_prior_weight: float = 0.0
    temp: float = 0.08
    nash_weight: float = 0.65
    risk_weight: float = 0.15
    ply2_blend: float = 0.80
    time_budget_ms: float = 1500.0

    @property
    def enabled(self) -> bool:
        return self.mode in ("1ply", "2ply", "mcts")

    @property
    def resolved_preset(self) -> str:
        return self.preset_name or self.mode

    @classmethod
    def from_preset(
        cls,
        preset: str = "off",
        *,
        num_worlds: int | None = None,
        time_budget_ms: float | None = None,
    ) -> "SearchConfig":
        key = str(preset or "off").strip().lower()
        if key in ("off", "none", "0", "false"):
            cfg = cls(mode="off", preset_name="off")
        elif key in ("1ply", "1ply_w2", "fast"):
            cfg = cls(
                mode="1ply", preset_name="1ply",
                num_worlds=3, top_a=5, top_b=4,
                prior_weight=0.30, temp=0.08, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=1000.0,
            )
        elif key in ("1ply_wide", "1ply_w4"):
            cfg = cls(
                mode="1ply", preset_name="1ply_wide",
                num_worlds=2, top_a=9, top_b=6,
                prior_weight=0.30, temp=0.08, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=1500.0,
            )
        elif key in ("2ply_fast",):
            cfg = cls(
                mode="2ply", preset_name="2ply_fast",
                num_worlds=1, top_a=5, top_b=4, ply2_pairs=8, ply2_top_a=3, ply2_top_b=3,
                prior_weight=0.30, temp=0.08, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=1200.0,
            )
        elif key in ("2ply", "2ply_std", "deep"):
            cfg = cls(
                mode="2ply", preset_name="2ply",
                num_worlds=2, top_a=5, top_b=4, ply2_pairs=8, ply2_top_a=3, ply2_top_b=3,
                prior_weight=0.30, temp=0.08, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=2000.0,
            )
        elif key in ("2ply_wide",):
            cfg = cls(
                mode="2ply", preset_name="2ply_wide",
                num_worlds=4, top_a=5, top_b=4, ply2_pairs=10, ply2_top_a=3, ply2_top_b=3,
                prior_weight=0.30, temp=0.08, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=3500.0,
            )
        elif key in ("mcts_fast",):
            cfg = cls(
                mode="mcts", preset_name="mcts_fast",
                num_worlds=2, top_a=6, top_b=5,
                simulations=160, wave_size=20, max_depth=5,
                internal_top_a=3, internal_top_b=3,
                c_puct_root=0.65, c_puct=0.85,
                prior_weight=0.22, temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=1600.0,
            )
        elif key in ("mcts", "mcts_std"):
            cfg = cls(
                mode="mcts", preset_name="mcts",
                num_worlds=3, top_a=6, top_b=5,
                simulations=288, wave_size=24, max_depth=6,
                internal_top_a=3, internal_top_b=3,
                c_puct_root=0.65, c_puct=0.85,
                prior_weight=0.22, temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=2600.0,
            )
        elif key in ("mcts_deep",):
            cfg = cls(
                mode="mcts", preset_name="mcts_deep",
                num_worlds=3, top_a=6, top_b=5,
                simulations=432, wave_size=24, max_depth=6,
                internal_top_a=3, internal_top_b=3,
                c_puct_root=0.65, c_puct=0.85,
                prior_weight=0.22, temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=4200.0,
            )
        else:
            raise ValueError(
                f"Unknown search preset: {preset!r} "
                "(expected off/1ply_wide/mcts_fast/mcts/1ply/2ply/2ply_wide/mcts_deep)"
            )
        if num_worlds is not None and num_worlds > 0:
            cfg.num_worlds = int(num_worlds)
        if time_budget_ms is not None and time_budget_ms > 0:
            cfg.time_budget_ms = float(time_budget_ms)
        return cfg

    def to_js_options(
        self,
        *,
        sim_trust: float = 1.0,
        bp_opp_pool: list[int] | None = None,
    ) -> dict[str, Any]:
        opts: dict[str, Any] = {
            "mode": self.mode,
            "numWorlds": int(self.num_worlds),
            "topA": int(self.top_a),
            "topB": int(self.top_b),
            "ply2Pairs": int(self.ply2_pairs),
            "ply2TopA": int(self.ply2_top_a),
            "ply2TopB": int(self.ply2_top_b),
            "simulations": int(self.simulations),
            "waveSize": int(self.wave_size),
            "maxDepth": int(self.max_depth),
            "internalTopA": int(self.internal_top_a),
            "internalTopB": int(self.internal_top_b),
            "cPuctRoot": float(self.c_puct_root),
            "cPuct": float(self.c_puct),
            "earlyStop": bool(self.early_stop),
            "timeBudgetMs": float(self.time_budget_ms),
            "meanRoll": bool(self.mean_roll),
            "strictLiveFow": bool(self.strict_live_fow),
            "keepFoeAuras": bool(self.keep_foe_auras),
            "priorWeight": float(self.prior_weight),
            "priorTemp": float(self.prior_temp),
            "labelTemp": float(self.label_temp),
            "labelPriorWeight": float(self.label_prior_weight),
            "temp": float(self.temp),
            "nashWeight": float(self.nash_weight),
            "riskWeight": float(self.risk_weight),
            "ply2Blend": float(self.ply2_blend),
            "simTrust": float(sim_trust),
        }
        if bp_opp_pool:
            opts["bpOppPool"] = [int(x) for x in bp_opp_pool]
        return opts


def adapt_raw_obs_list(
    obs_list: list[dict[str, Any]],
    cfg: dict[str, Any],
) -> ObsBatch:
    """Convert raw JS `encodeObservation` dicts into a padded `ObsBatch` for `model`."""
    B = len(obs_list)
    F = len(obs_list[0]["fighters"])
    A = len(obs_list[0]["actions"])
    g_dim = int(cfg["global_dim"])
    f_dim = int(cfg["fighter_dim"])
    a_dim = int(cfg["action_dim"])
    g_raw = len(obs_list[0]["global"])
    f_raw = len(obs_list[0]["fighters"][0])
    a_raw = len(obs_list[0]["actions"][0])
    g_c = min(g_raw, g_dim)
    f_c = min(f_raw, f_dim)
    a_c = min(a_raw, a_dim)

    g_arr = np.zeros((B, g_dim), dtype=np.float32)
    f_arr = np.zeros((B, F, f_dim), dtype=np.float32)
    fid_arr = np.zeros((B, F), dtype=np.int64)
    a_arr = np.zeros((B, A, a_dim), dtype=np.float32)
    mid_arr = np.zeros((B, A), dtype=np.int64)
    m_arr = np.zeros((B, A), dtype=np.bool_)
    need_arr = np.ones((B,), dtype=np.bool_)

    use_hist = bool(cfg.get("use_history", False))
    h_arr = None
    hid_arr = None
    if use_hist:
        hl = int(cfg.get("history_len", 6))
        hd = int(cfg.get("history_dim", 20))
        h_arr = np.zeros((B, hl, hd), dtype=np.float32)
        hid_arr = np.zeros((B, hl, 4), dtype=np.int64)

    for b, obs in enumerate(obs_list):
        g_arr[b, :g_c] = np.asarray(obs["global"][:g_c], dtype=np.float32)
        f_arr[b, :, :f_c] = np.asarray(obs["fighters"], dtype=np.float32)[:, :f_c]
        fid_arr[b] = np.asarray(obs["fighter_ids"], dtype=np.int64)
        a_arr[b, :, :a_c] = np.asarray(obs["actions"], dtype=np.float32)[:, :a_c]
        mid_arr[b] = np.asarray(obs["move_ids"], dtype=np.int64)
        m_arr[b] = np.asarray(obs["mask"], dtype=np.bool_)
        need_arr[b] = bool(obs.get("need_action", True))
        if h_arr is not None and hid_arr is not None and obs.get("history") is not None:
            hm = np.asarray(obs["history"], dtype=np.float32)
            him = np.asarray(obs["history_ids"], dtype=np.int64)
            hl_c = min(hm.shape[0], h_arr.shape[1])
            hd_c = min(hm.shape[1], h_arr.shape[2])
            h_arr[b, :hl_c, :hd_c] = hm[:hl_c, :hd_c]
            hid_arr[b, :hl_c, :min(him.shape[1], 4)] = him[:hl_c, :min(him.shape[1], 4)]

    return ObsBatch(
        global_feat=g_arr,
        fighters=f_arr,
        fighter_ids=fid_arr,
        actions=a_arr,
        move_ids=mid_arr,
        mask=m_arr,
        need_action=need_arr,
        history=h_arr,
        history_ids=hid_arr,
    )


def adapt_obs_batch(batch: ObsBatch, cfg: dict[str, Any]) -> ObsBatch:
    """Fast zero-copy (when dims match) or vectorized-numpy adapter for binary `ObsBatch`."""
    B = batch.global_feat.shape[0]
    g_dim = int(cfg["global_dim"])
    f_dim = int(cfg["fighter_dim"])
    a_dim = int(cfg["action_dim"])
    use_hist = bool(cfg.get("use_history", False))
    hl = int(cfg.get("history_len", 6))
    hd = int(cfg.get("history_dim", 20))

    hist_ok = (
        (not use_hist)
        or (
            batch.history is not None
            and batch.history_ids is not None
            and batch.history.shape[1] == hl
            and batch.history.shape[2] == hd
        )
    )
    if (
        batch.global_feat.shape[1] == g_dim
        and batch.fighters.shape[2] == f_dim
        and batch.actions.shape[2] == a_dim
        and hist_ok
    ):
        return batch

    def _pad_or_slice_2d(arr: np.ndarray, dim: int) -> np.ndarray:
        if arr.shape[1] == dim:
            return arr
        if arr.shape[1] > dim:
            return np.ascontiguousarray(arr[:, :dim])
        out = np.zeros((B, dim), dtype=arr.dtype)
        out[:, : arr.shape[1]] = arr
        return out

    def _pad_or_slice_3d(arr: np.ndarray, dim: int) -> np.ndarray:
        if arr.shape[2] == dim:
            return arr
        if arr.shape[2] > dim:
            return np.ascontiguousarray(arr[:, :, :dim])
        out = np.zeros((B, arr.shape[1], dim), dtype=arr.dtype)
        out[:, :, : arr.shape[2]] = arr
        return out

    h_arr = None
    hid_arr = None
    if use_hist:
        h_arr = np.zeros((B, hl, hd), dtype=np.float32)
        hid_arr = np.zeros((B, hl, 4), dtype=np.int64)
        if batch.history is not None and batch.history_ids is not None:
            hl_c = min(batch.history.shape[1], hl)
            hd_c = min(batch.history.shape[2], hd)
            hid_c = min(batch.history_ids.shape[2], 4)
            h_arr[:, :hl_c, :hd_c] = batch.history[:, :hl_c, :hd_c]
            hid_arr[:, :hl_c, :hid_c] = batch.history_ids[:, :hl_c, :hid_c]

    return ObsBatch(
        global_feat=_pad_or_slice_2d(batch.global_feat, g_dim),
        fighters=_pad_or_slice_3d(batch.fighters, f_dim),
        fighter_ids=batch.fighter_ids,
        actions=_pad_or_slice_3d(batch.actions, a_dim),
        move_ids=batch.move_ids,
        mask=batch.mask,
        need_action=batch.need_action,
        history=h_arr,
        history_ids=hid_arr,
    )


@torch.no_grad()
def evaluate_obs_with_model(
    model: SeerEntityTransformer,
    obs_list: ObsBatch | list[dict[str, Any]],
    device: torch.device,
    max_batch_size: int = 64,
    *,
    use_bf16: bool = False,
) -> tuple[list[list[float]], list[float]]:
    """Run batched Policy-Value forward pass over binary `ObsBatch` or raw JS obs dicts."""
    if isinstance(obs_list, ObsBatch):
        n = int(obs_list.need_action.shape[0])
        if n == 0:
            return [], []
        adapted = adapt_obs_batch(obs_list, model.config)
        if n <= max_batch_size:
            tensors = model.obs_to_tensors(adapted, device)
            if use_bf16 and device.type == "cuda":
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    logits, values = model(*tensors)
            else:
                logits, values = model(*tensors)
            # Fuse D2H sync: concatenate [probs (N, A), values (N, 1)] so only ONE CUDA sync occurs!
            probs_t = torch.softmax(logits.float(), dim=-1)
            packed_cpu = torch.cat([probs_t, values.float().unsqueeze(-1)], dim=-1).cpu().numpy()
            return packed_cpu[:, :-1].tolist(), packed_cpu[:, -1].tolist()

        probs_out: list[list[float]] = []
        vals_out: list[float] = []
        for start in range(0, n, max_batch_size):
            sub = adapted.slice(start, min(n, start + max_batch_size))
            tensors = model.obs_to_tensors(sub, device)
            if use_bf16 and device.type == "cuda":
                with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                    logits, values = model(*tensors)
            else:
                logits, values = model(*tensors)
            probs_t = torch.softmax(logits.float(), dim=-1)
            packed_cpu = torch.cat([probs_t, values.float().unsqueeze(-1)], dim=-1).cpu().numpy()
            probs_out.extend(packed_cpu[:, :-1].tolist())
            vals_out.extend(packed_cpu[:, -1].tolist())
        return probs_out, vals_out

    if not obs_list:
        return [], []
    n = len(obs_list)
    if n <= max_batch_size:
        batch = adapt_raw_obs_list(obs_list, model.config)
        tensors = model.obs_to_tensors(batch, device)
        if use_bf16 and device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, values = model(*tensors)
        else:
            logits, values = model(*tensors)
        probs_t = torch.softmax(logits.float(), dim=-1)
        packed_cpu = torch.cat([probs_t, values.float().unsqueeze(-1)], dim=-1).cpu().numpy()
        return packed_cpu[:, :-1].tolist(), packed_cpu[:, -1].tolist()

    probs_out = []
    vals_out = []
    for start in range(0, n, max_batch_size):
        sub = obs_list[start : start + max_batch_size]
        batch = adapt_raw_obs_list(sub, model.config)
        tensors = model.obs_to_tensors(batch, device)
        if use_bf16 and device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, values = model(*tensors)
        else:
            logits, values = model(*tensors)
        probs_t = torch.softmax(logits.float(), dim=-1)
        packed_cpu = torch.cat([probs_t, values.float().unsqueeze(-1)], dim=-1).cpu().numpy()
        probs_out.extend(packed_cpu[:, :-1].tolist())
        vals_out.extend(packed_cpu[:, -1].tolist())
    return probs_out, vals_out


def run_single_search(
    start_fn: Callable[[], dict[str, Any]],
    step_fn: Callable[[int, list[list[float]], list[float]], dict[str, Any]],
    eval_fn: Callable[[ObsBatch | list[dict[str, Any]]], tuple[list[list[float]], list[float]]],
    *,
    cancel_fn: Callable[[int], None] | None = None,
    time_budget_ms: float | None = None,
) -> dict[str, Any]:
    """Drive one Node search session to completion using batched neural evaluations."""
    t_total0 = time.perf_counter()
    nn_ms = 0.0
    ipc_ms = 0.0

    t0 = time.perf_counter()
    resp = start_fn()
    ipc_ms += (time.perf_counter() - t0) * 1000.0
    sid = resp.get("session_id")

    while not resp.get("done"):
        obs_payload = resp.get("obs")
        if obs_payload is None:
            obs_payload = []
        t_nn0 = time.perf_counter()
        probs_list, values_list = eval_fn(obs_payload)
        nn_ms += (time.perf_counter() - t_nn0) * 1000.0

        t_ipc0 = time.perf_counter()
        resp = step_fn(int(sid), probs_list, values_list)
        ipc_ms += (time.perf_counter() - t_ipc0) * 1000.0

        if (
            not resp.get("done")
            and time_budget_ms is not None
            and (time.perf_counter() - t_total0) * 1000.0 > (time_budget_ms * 1.5 + 300.0)
        ):
            # Budget exceeded before next stage: cancel cleanly and return fallback
            if cancel_fn is not None and sid is not None:
                try:
                    cancel_fn(int(sid))
                except Exception:
                    pass
            return {
                "applied": False,
                "skipped_reason": "timeout",
                "stats": {
                    "elapsed_ms": round((time.perf_counter() - t_total0) * 1000.0, 2),
                    "nn_ms": round(nn_ms, 2),
                    "ipc_ms": round(ipc_ms, 2),
                },
            }

    res = dict(resp.get("result") or {})
    stats = dict(res.get("stats") or {})
    stats["total_ms"] = round((time.perf_counter() - t_total0) * 1000.0, 2)
    stats["nn_ms"] = round(nn_ms, 2)
    stats["ipc_plus_sim_ms"] = round(ipc_ms, 2)
    res["stats"] = stats
    return res
