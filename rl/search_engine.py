"""Neural-Guided Online Tree Search Orchestrator (`rl/search_engine.py`).

Bridges any batched policy-value evaluator (`SeerEntityTransformer` on CPU/CUDA or ONNX)
with Node.js's stateful `online_search.mjs` driver (via either `CaptureTranslator` for
live battles or `SeerVecEnv` for offline mirrored 6v6 benchmarks).
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import math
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
    depth2_top_a: int = 2      # MCTS branching factor at depth >= 2 (self)
    depth2_top_b: int = 2      # MCTS branching factor at depth >= 2 (foe)
    c_puct_root: float = 1.15
    c_puct: float = 0.85
    dirichlet_alpha: float = 0.0
    dirichlet_eps: float = 0.0
    fpu_reduction: float = 0.04
    fpu_dynamic: bool = False  # KataGo dynamic FPU: fpu_reduction * sqrt(visited_prior_mass)
    depth_discount: float = 1.0  # Mild per-ply shrink toward 0.5 (e.g. 0.992 breaks endgame loops)
    pikl_lambda: float = 0.0   # >0 enables piKL-Hedge KL-regularized simultaneous equilibrium
    pikl_opp_lambda: float | None = None
    depth1_equilibrium: bool = False  # Joint equilibrium solver at Depth 1 (fixes DUCT RPS loops)
    weighted_world_sched: bool = False  # Allocate sims proportionally to world posterior weight
    belief_weighting: bool = False  # Bayesian archetype sampling & posterior world weighting
    early_stop: bool = True
    mean_roll: bool = True     # Use mean damage roll & skip <50% crit noise
    root_mean_roll: bool | None = None  # Override meanRoll specifically at Root (depth 0)
    strict_live_fow: bool = True
    keep_foe_auras: bool = False
    prior_weight: float = 0.30
    prior_temp: float = 1.0
    opp_prior_temp: float | None = None  # Asymmetric opponent prior softening temperature
    label_temp: float = 0.0
    label_prior_weight: float = 0.0
    temp: float = 0.08
    nash_weight: float = 0.65
    risk_weight: float = 0.15
    ply2_blend: float = 0.80
    time_budget_ms: float = 1500.0
    parallel_workers: int = 1  # >1 enables multi-process root-parallelized worlds in LiveAdvisorEngine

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
                parallel_workers=1,
            )
        elif key in ("mcts_parallel", "mcts_mp", "mcts_multi", "parallel"):
            cfg = cls(
                mode="mcts", preset_name="mcts_parallel",
                num_worlds=12, top_a=7, top_b=6,
                simulations=3600, wave_size=32, max_depth=7,
                internal_top_a=3, internal_top_b=3,
                c_puct_root=0.65, c_puct=0.85,
                prior_weight=0.22, prior_temp=2.0, temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=4500.0,
                parallel_workers=6,
            )
        elif key in ("mcts_v8", "v8"):
            # Clean V8 preset assembled strictly from single-factor A/B #3b winners:
            # belief_weighting + weighted_world_sched (+21.7 Elo), depth1_equilibrium (+21.7 Elo),
            # and piKL-Hedge (0.03/0.025, +38 Elo over opp_sharp drag), keeping tight 3x3/2x2 tree & pt=2.0.
            cfg = cls(
                mode="mcts", preset_name="mcts_v8",
                num_worlds=12, top_a=7, top_b=6,
                simulations=2400, wave_size=32, max_depth=6,
                internal_top_a=3, internal_top_b=3,
                depth2_top_a=2, depth2_top_b=2,
                c_puct_root=0.65, c_puct=0.85,
                fpu_reduction=0.04, fpu_dynamic=False,
                depth_discount=1.0,
                pikl_lambda=0.03, pikl_opp_lambda=0.025,
                depth1_equilibrium=True,
                weighted_world_sched=True,
                belief_weighting=True,
                prior_weight=0.22, prior_temp=2.0,
                temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=4500.0,
                parallel_workers=1,
            )
        elif key in ("mcts_v8_parallel", "v8_parallel"):
            cfg = cls(
                mode="mcts", preset_name="mcts_v8_parallel",
                num_worlds=12, top_a=7, top_b=6,
                simulations=3600, wave_size=32, max_depth=7,
                internal_top_a=3, internal_top_b=3,
                depth2_top_a=2, depth2_top_b=2,
                c_puct_root=0.65, c_puct=0.85,
                fpu_reduction=0.04, fpu_dynamic=False,
                depth_discount=1.0,
                pikl_lambda=0.03, pikl_opp_lambda=0.025,
                depth1_equilibrium=True,
                weighted_world_sched=True,
                belief_weighting=True,
                prior_weight=0.22, prior_temp=2.0,
                temp=0.06, nash_weight=0.65, risk_weight=0.15,
                time_budget_ms=4500.0,
                parallel_workers=6,
            )
        elif key in ("pure_nash", "v9_zero", "zero"):
            # V9-Zero Pure Game-Theoretic Unpruned Simultaneous-Move Nash MCTS:
            # Zero root/depth-1 prior pruning (all 13 legal actions eligible), zero prior/risk mixing,
            # pure Nash equilibrium target, optional Dirichlet noise for Stage 2 self-play exploration.
            cfg = cls(
                mode="mcts", preset_name="pure_nash",
                num_worlds=6, top_a=13, top_b=13,
                simulations=1200, wave_size=24, max_depth=6,
                internal_top_a=13, internal_top_b=13,
                depth2_top_a=6, depth2_top_b=6,
                c_puct_root=1.0, c_puct=1.0,
                dirichlet_alpha=0.30, dirichlet_eps=0.25,
                fpu_reduction=0.04, fpu_dynamic=True,
                depth_discount=1.0,
                pikl_lambda=0.0,
                depth1_equilibrium=True,
                weighted_world_sched=True,
                belief_weighting=True,
                prior_weight=0.0, prior_temp=1.0,
                label_temp=0.05, label_prior_weight=0.0,
                temp=0.05, nash_weight=1.0, risk_weight=0.0,
                time_budget_ms=60000.0,
                parallel_workers=1,
            )
        else:
            raise ValueError(
                f"Unknown search preset: {preset!r} "
                "(expected off/1ply_wide/mcts_fast/mcts/1ply/2ply/2ply_wide/mcts_deep/mcts_parallel/mcts_v8/mcts_v8_parallel/pure_nash)"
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
            "depth2TopA": int(self.depth2_top_a),
            "depth2TopB": int(self.depth2_top_b),
            "cPuctRoot": float(self.c_puct_root),
            "cPuct": float(self.c_puct),
            "dirichletAlpha": float(self.dirichlet_alpha),
            "dirichletEps": float(self.dirichlet_eps),
            "fpuReduction": float(self.fpu_reduction),
            "fpuDynamic": bool(self.fpu_dynamic),
            "depthDiscount": float(self.depth_discount),
            "piklLambda": float(self.pikl_lambda),
            "depth1Equilibrium": bool(self.depth1_equilibrium),
            "weightedWorldSched": bool(self.weighted_world_sched),
            "beliefWeighting": bool(self.belief_weighting),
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
        if self.pikl_opp_lambda is not None:
            opts["piklOppLambda"] = float(self.pikl_opp_lambda)
        if self.root_mean_roll is not None:
            opts["rootMeanRoll"] = bool(self.root_mean_roll)
        if self.opp_prior_temp is not None:
            opts["oppPriorTemp"] = float(self.opp_prior_temp)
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


def solve_matrix_py(q_mat: list[list[float]], iterations: int = 800) -> tuple[list[float], list[float], float]:
    """Zero-sum simultaneous-move Nash solver via Average Regret Matching (ports simulator/strategy.mjs)."""
    n_a = len(q_mat)
    n_b = len(q_mat[0]) if n_a > 0 else 0
    if n_a == 0 or n_b == 0:
        return [], [], 0.5
    if n_a == 1 and n_b == 1:
        return [1.0], [1.0], float(q_mat[0][0])

    mat = np.asarray(q_mat, dtype=np.float64)
    reg_a = np.zeros(n_a, dtype=np.float64)
    reg_b = np.zeros(n_b, dtype=np.float64)
    sum_a = np.zeros(n_a, dtype=np.float64)
    sum_b = np.zeros(n_b, dtype=np.float64)
    inv_a = 1.0 / n_a
    inv_b = 1.0 / n_b

    for _ in range(iterations):
        pos_a = np.maximum(reg_a, 0.0)
        sa = float(pos_a.sum())
        pa = (pos_a / sa) if sa > 1e-12 else np.full(n_a, inv_a)
        pos_b = np.maximum(reg_b, 0.0)
        sb = float(pos_b.sum())
        pb = (pos_b / sb) if sb > 1e-12 else np.full(n_b, inv_b)

        ev_a = mat @ pb
        v = float(pa @ ev_a)
        reg_a += ev_a - v
        ev_b = pa @ mat
        reg_b += v - ev_b
        sum_a += pa
        sum_b += pb

    sa_tot = float(sum_a.sum())
    sb_tot = float(sum_b.sum())
    avg_a = (sum_a / sa_tot) if sa_tot > 1e-12 else np.full(n_a, inv_a)
    avg_b = (sum_b / sb_tot) if sb_tot > 1e-12 else np.full(n_b, inv_b)
    val = float(avg_a @ mat @ avg_b)
    return avg_a.tolist(), avg_b.tolist(), val


def solve_pikl_matrix_py(
    matrix: list[list[float]],
    prior_a: list[float],
    prior_b: list[float],
    lambda_a: float = 0.06,
    lambda_b: float = 0.06,
    iterations: int = 200,
) -> tuple[list[float], list[float], float]:
    """Python equivalent of `simulator/strategy.mjs` `solvePiKLMatrix` for parallel root aggregation."""
    mat = np.asarray(matrix, dtype=np.float64)
    n_a, n_b = mat.shape
    lam_a = max(1e-4, float(lambda_a))
    lam_b = max(1e-4, float(lambda_b))
    pa = np.maximum(1e-6, np.asarray(prior_a, dtype=np.float64))
    pa /= pa.sum()
    pb = np.maximum(1e-6, np.asarray(prior_b, dtype=np.float64))
    pb /= pb.sum()
    log_pa = np.log(pa)
    log_pb = np.log(pb)
    a = pa.copy()
    b = pb.copy()
    u_a = np.zeros(n_a, dtype=np.float64)
    u_b = np.zeros(n_b, dtype=np.float64)
    s_a = np.zeros(n_a, dtype=np.float64)
    s_b = np.zeros(n_b, dtype=np.float64)
    w_sum = 0.0
    for t in range(1, max(8, int(iterations)) + 1):
        u_a += mat @ b
        u_b += (1.0 - mat).T @ a
        w_sum += float(t)
        s_a += float(t) * a
        s_b += float(t) * b
        la = (u_a + lam_a * t * log_pa) / (1.0 + lam_a * t)
        la -= la.max()
        ea = np.exp(np.clip(la, -40.0, 0.0))
        a = ea / max(1e-12, float(ea.sum()))
        lb = (u_b + lam_b * t * log_pb) / (1.0 + lam_b * t)
        lb -= lb.max()
        eb = np.exp(np.clip(lb, -40.0, 0.0))
        b = eb / max(1e-12, float(eb.sum()))
    avg_a = s_a / max(1e-12, w_sum)
    avg_b = s_b / max(1e-12, w_sum)
    val = float(avg_a @ mat @ avg_b)
    return avg_a.tolist(), avg_b.tolist(), val


def aggregate_parallel_mcts_results(
    worker_results: list[dict[str, Any]],
    *,
    root_probs_self: list[float],
    root_val: float,
    search_cfg: SearchConfig,
    sim_trust: float = 1.0,
) -> dict[str, Any]:
    """Aggregate root-parallelized MCTS worker outputs into one unified Nash-solved result."""
    applied = [r for r in worker_results if r and r.get("applied")]
    if not applied:
        return {"applied": False, "skipped_reason": "all_workers_skipped"}
    if len(applied) == 1:
        res = dict(applied[0])
        st = dict(res.get("stats") or {})
        st["parallel_workers"] = 1
        res["stats"] = st
        return res

    base_wp = max(0.0, min(1.0, (float(root_val) + 1.0) * 0.5))
    num_actions = len(root_probs_self)
    cand_a = [int(a) for a in (applied[0].get("cand_a") or [])]
    n_a = len(cand_a)
    if n_a == 0:
        return dict(applied[0])

    weights = [max(1.0, float((r.get("stats") or {}).get("worlds", 1))) for r in applied]
    w_sum = sum(weights)
    norm_w = [w / w_sum for w in weights]

    # Check if all workers share the exact same root (cand_a, cand_b) matrix for joint-Nash aggregation
    cand_b0 = [int(b) for b in (applied[0].get("cand_b") or [])]
    n_b0 = len(cand_b0)
    can_joint_matrix = (
        n_b0 > 1
        and all(
            not (r.get("stats") or {}).get("root_foe_forced_switch")
            and [int(a) for a in (r.get("cand_a") or [])] == cand_a
            and [int(b) for b in (r.get("cand_b") or [])] == cand_b0
            and isinstance(r.get("q_matrix"), list)
            and len(r["q_matrix"]) == n_a
            and all(isinstance(row, list) and len(row) == n_b0 for row in r["q_matrix"])
            for r in applied
        )
    )

    q_by_action: dict[int, float] = {}
    q_mat_agg: list[list[float]] = []
    opp_weights: list[float] = [1.0]
    nash_val = base_wp

    if can_joint_matrix:
        q_mat_agg = [
            [
                sum(float(r["q_matrix"][i][j]) * nw for r, nw in zip(applied, norm_w))
                for j in range(n_b0)
            ]
            for i in range(n_a)
        ]
        avg_opp_w = [
            sum(float((r.get("opp_weights") or [1.0 / n_b0] * n_b0)[j]) * nw for r, nw in zip(applied, norm_w))
            for j in range(n_b0)
        ]
        s_ow = sum(avg_opp_w) or 1.0
        avg_opp_w = [x / s_ow for x in avg_opp_w]
        if float(search_cfg.pikl_lambda) > 0.0:
            pt_a = max(0.1, float(search_cfg.prior_temp))
            p_self_sub = [
                (max(0.0, float(root_probs_self[a])) ** (1.0 / pt_a)) if a < num_actions else 1e-4
                for a in cand_a
            ]
            s_ps = sum(p_self_sub) or 1.0
            p_self_norm = [x / s_ps for x in p_self_sub]
            lam_b = float(search_cfg.pikl_opp_lambda) if search_cfg.pikl_opp_lambda is not None else float(search_cfg.pikl_lambda)
            _sol_a, sol_b, nash_val = solve_pikl_matrix_py(
                q_mat_agg, p_self_norm, avg_opp_w, float(search_cfg.pikl_lambda), lam_b, 200
            )
            opp_weights = sol_b
        else:
            _sol_a, sol_b, nash_val = solve_matrix_py(q_mat_agg, 800)
            nw_mix = max(0.0, min(1.0, float(search_cfg.nash_weight)))
            opp_weights = [nw_mix * sol_b[j] + (1.0 - nw_mix) * avg_opp_w[j] for j in range(n_b0)]
        rw = max(0.0, min(0.8, float(search_cfg.risk_weight)))
        for i, a in enumerate(cand_a):
            ev = sum(q_mat_agg[i][j] * opp_weights[j] for j in range(n_b0))
            plausible = [q_mat_agg[i][j] for j in range(n_b0) if opp_weights[j] >= 0.12]
            worst = min(plausible) if plausible else min(q_mat_agg[i])
            q_by_action[a] = (1.0 - rw) * ev + rw * worst
    else:
        for a in cand_a:
            key = str(a)
            q_by_action[a] = sum(float((r.get("q_values") or {}).get(key, base_wp)) * nw for r, nw in zip(applied, norm_w))
        nash_val = sum(float(r.get("nash_win_prob", base_wp)) * nw for r, nw in zip(applied, norm_w))
        q_mat_agg = applied[0].get("q_matrix") or []
        opp_weights = applied[0].get("opp_weights") or [1.0]

    # Exact online_mcts.mjs finalization (KL-regularized softmax over aggregated Q)
    eff_temp = max(0.01, float(search_cfg.temp)) / max(0.15, float(sim_trust))
    eff_prior_w = float(search_cfg.prior_weight) + (1.0 - float(sim_trust)) * 1.2
    prior_floor = 0.02 if sim_trust >= 0.9 else 1e-4

    # Soften root_probs_self identically to online_mcts.mjs `softenProbs`
    pt = max(0.1, float(search_cfg.prior_temp))
    if abs(pt - 1.0) > 1e-6:
        inv_pt = 1.0 / pt
        soft = [0.0] * num_actions
        s_sum = 0.0
        for a in range(num_actions):
            p = max(0.0, float(root_probs_self[a]))
            v = (p ** inv_pt) if p > 0.0 else 0.0
            soft[a] = v
            s_sum += v
        prior_src = [v / s_sum for v in soft] if s_sum > 1e-12 else list(root_probs_self)
    else:
        prior_src = list(root_probs_self)

    raw_scores = [
        (q_by_action[a] / eff_temp) + eff_prior_w * math.log(max(prior_floor, float(prior_src[a]) if a < num_actions else prior_floor))
        for a in cand_a
    ]
    max_s = max(raw_scores)
    exps = [math.exp(max(-40.0, min(0.0, s - max_s))) for s in raw_scores]
    sum_e = sum(exps) or 1.0
    cand_probs = [e / sum_e for e in exps]

    full_probs = [0.0] * num_actions
    for i, a in enumerate(cand_a):
        if 0 <= a < num_actions:
            full_probs[a] = cand_probs[i]

    best_idx = max(range(n_a), key=lambda i: cand_probs[i])
    chosen_action = cand_a[best_idx]
    raw_top1 = int(applied[0].get("raw_top1", cand_a[0]))
    best_q = q_by_action[chosen_action]
    blended_wp = max(0.0, min(1.0, (1.0 - 0.70 * sim_trust) * base_wp + (0.70 * sim_trust) * best_q))

    # Merge root visits & aggregate worker stats
    visits_map: dict[str, int] = {}
    for a in cand_a:
        k = str(a)
        visits_map[k] = sum(int((r.get("root_visits") or {}).get(k, 0)) for r in applied)

    # Pick principal variation from the worker that visited chosen_action the most
    best_pv_worker = max(applied, key=lambda r: int((r.get("root_visits") or {}).get(str(chosen_action), 0)))
    pv = best_pv_worker.get("principal_variation") or []

    agg_stats = {
        "mode": "mcts",
        "preset": search_cfg.resolved_preset,
        "parallel_workers": len(applied),
        "depth": int(search_cfg.max_depth),
        "worlds": sum(int((r.get("stats") or {}).get("worlds", 0)) for r in applied),
        "simulations": sum(int((r.get("stats") or {}).get("simulations", 0)) for r in applied),
        "deep_simulations": sum(int((r.get("stats") or {}).get("deep_simulations", 0)) for r in applied),
        "waves": max(int((r.get("stats") or {}).get("waves", 0)) for r in applied),
        "tree_nodes": sum(int((r.get("stats") or {}).get("tree_nodes", 0)) for r in applied),
        "max_depth_reached": max(int((r.get("stats") or {}).get("max_depth_reached", 0)) for r in applied),
        "sim_steps": sum(int((r.get("stats") or {}).get("sim_steps", 0)) for r in applied),
        "nn_states": sum(int((r.get("stats") or {}).get("nn_states", 0)) for r in applied),
        "sim_trust": float(sim_trust),
        "early_stopped": all(bool((r.get("stats") or {}).get("early_stopped", False)) for r in applied),
    }

    return {
        "applied": True,
        "action": chosen_action,
        "probs": full_probs,
        "win_prob": blended_wp,
        "raw_win_prob": base_wp,
        "search_win_prob": best_q,
        "nash_win_prob": nash_val,
        "raw_top1": raw_top1,
        "changed_top1": chosen_action != raw_top1,
        "cand_a": cand_a,
        "cand_b": cand_b0,
        "q_values": {str(a): round(q_by_action[a], 4) for a in cand_a},
        "q_matrix": [[round(v, 4) for v in row] for row in q_mat_agg],
        "opp_weights": [round(v, 4) for v in opp_weights],
        "root_visits": visits_map,
        "principal_variation": pv,
        "stats": agg_stats,
    }


def run_parallel_search(
    worker_starts: list[Callable[[], dict[str, Any]]],
    worker_steps: list[Callable[[int, list[list[float]], list[float]], dict[str, Any]]],
    worker_cancels: list[Callable[[int], None]],
    eval_fn: Callable[[ObsBatch | list[dict[str, Any]]], tuple[list[list[float]], list[float]]],
    *,
    root_probs_self: list[float],
    root_val: float,
    search_cfg: SearchConfig,
    sim_trust: float = 1.0,
    pool: ThreadPoolExecutor | None = None,
    time_budget_ms: float | None = None,
) -> dict[str, Any]:
    """Drive P parallel Node MCTS workers in lockstep with a single fused NN batch per wave."""
    p_cnt = len(worker_starts)
    if p_cnt == 0:
        return {"applied": False, "skipped_reason": "no_workers"}

    t_total0 = time.perf_counter()
    nn_ms = 0.0
    ipc_ms = 0.0
    own_pool = pool is None
    ex = pool if pool is not None else ThreadPoolExecutor(max_workers=p_cnt)

    try:
        t0 = time.perf_counter()
        init_resps = list(ex.map(lambda fn: fn(), worker_starts))
        ipc_ms += (time.perf_counter() - t0) * 1000.0

        finished: list[dict[str, Any]] = []
        pending: dict[int, dict[str, Any]] = {}
        for idx, resp in enumerate(init_resps):
            if resp.get("done"):
                finished.append(dict(resp.get("result") or {}))
            else:
                pending[idx] = resp

        hard_limit_ms = (time_budget_ms * 1.15 + 250.0) if time_budget_ms is not None else None

        while pending:
            if hard_limit_ms is not None and (time.perf_counter() - t_total0) * 1000.0 > hard_limit_ms:
                for idx, resp in pending.items():
                    sid = resp.get("session_id")
                    if sid is not None:
                        try:
                            worker_cancels[idx](int(sid))
                        except Exception:
                            pass
                break

            active_ids = list(pending.keys())
            slices: dict[int, tuple[int, int]] = {}
            first_obs = pending[active_ids[0]].get("obs")

            t_nn0 = time.perf_counter()
            if isinstance(first_obs, ObsBatch):
                parts: list[ObsBatch] = []
                cur = 0
                for idx in active_ids:
                    ob = pending[idx].get("obs")
                    cnt = int(ob.need_action.shape[0]) if isinstance(ob, ObsBatch) else 0
                    if cnt > 0:
                        parts.append(ob)
                    slices[idx] = (cur, cur + cnt)
                    cur += cnt
                if parts:
                    probs_all, vals_all = eval_fn(ObsBatch.concat(parts))
                else:
                    probs_all, vals_all = [], []
            else:
                flat_obs: list[dict[str, Any]] = []
                for idx in active_ids:
                    ob = pending[idx].get("obs") or []
                    st = len(flat_obs)
                    flat_obs.extend(ob)
                    slices[idx] = (st, len(flat_obs))
                probs_all, vals_all = eval_fn(flat_obs)
            nn_ms += (time.perf_counter() - t_nn0) * 1000.0

            def _do_step(idx: int) -> tuple[int, dict[str, Any]]:
                st, en = slices[idx]
                sid = int(pending[idx]["session_id"])
                return idx, worker_steps[idx](sid, probs_all[st:en], vals_all[st:en])

            t_ipc0 = time.perf_counter()
            step_outs = list(ex.map(_do_step, active_ids))
            ipc_ms += (time.perf_counter() - t_ipc0) * 1000.0

            next_pending: dict[int, dict[str, Any]] = {}
            for idx, resp in step_outs:
                if resp.get("done"):
                    finished.append(dict(resp.get("result") or {}))
                else:
                    next_pending[idx] = resp
            pending = next_pending

        agg = aggregate_parallel_mcts_results(
            finished,
            root_probs_self=root_probs_self,
            root_val=root_val,
            search_cfg=search_cfg,
            sim_trust=sim_trust,
        )
        stats = dict(agg.get("stats") or {})
        stats["total_ms"] = round((time.perf_counter() - t_total0) * 1000.0, 2)
        stats["nn_ms"] = round(nn_ms, 2)
        stats["ipc_plus_sim_ms"] = round(ipc_ms, 2)
        agg["stats"] = stats
        return agg
    finally:
        if own_pool:
            ex.shutdown(wait=False)
