"""Battle-Model 6x6 Lead Matrix & Pure Zero-Sum Nash Lead Selector (`rl/lead_selector.py`).

Replaces 1v1 heuristic lead scoring (`0.65 * avg + 0.35 * min` + manual affinities) with:
  1. Direct evaluation of all `Ka x Kb` opening Lead matchups `(LeadA_i vs LeadB_j)` using
     the live Battle Model itself (Turn-0 symmetric value head OR 1-Ply Turn-1 simultaneous
     Nash lookahead) over the full 6v6 simulator state.
  2. Zero manual priors / zero hardcoded monster bonuses: strictly antisymmetric win
     probabilities `L[i, j]` solved via exact 2-player zero-sum Nash equilibrium
     `solve_zero_sum_nash(L)`.
  3. Graceful per-cell OOV fallback to `fallback_matrix` ONLY for cells involving monsters
     absent from the battle model's vocabulary.
"""
from __future__ import annotations

from dataclasses import dataclass
import time
from pathlib import Path
from typing import Any, Sequence

import numpy as np
import torch

from capture_translator import CaptureTranslator, LiveAdvisorEngine, load_pt_policy
from search_engine import evaluate_obs_with_model


def _solve_zero_sum_nash(payoff: np.ndarray, iters: int = 200) -> tuple[float, np.ndarray, np.ndarray]:
    from bp_engine import solve_zero_sum_nash
    return solve_zero_sum_nash(payoff, iters=iters)


@dataclass
class LeadSelectionResult:
    payoff_matrix: np.ndarray        # (Ka, Kb) win prob in [0, 1]
    nash_win_prob: float             # exact zero-sum Nash value of Lead game
    pi_a: np.ndarray                 # (Ka,) our Nash mixed strategy
    pi_b: np.ndarray                 # (Kb,) opponent's Nash mixed strategy
    ev_a: np.ndarray                 # (Ka,) E[win | lead_i, pi_b]
    worst_a: np.ndarray              # (Ka,) min_j L[i, j]
    ranked_positions: list[int]      # lead positions sorted by (pi_a, ev_a) desc
    best_pos: int                    # ranked_positions[0]
    method: str
    elapsed_ms: float
    oov_cells: int = 0
    turn0_matrix: np.ndarray | None = None
    mcts_refined_pairs: int = 0


@dataclass
class PickVerifyResult:
    payoff_matrix: np.ndarray        # (Na, Nb) battle-model verified win prob in [0, 1]
    nash_win_prob: float
    pi_a: np.ndarray                 # (Na,) our Nash mix over candidate teams A
    pi_b: np.ndarray                 # (Nb,) opp Nash mix over candidate teams B
    best_idx_a: int
    best_idx_b: int
    elapsed_ms: float
    oov_cells: int = 0

    def sample_nash_position(self, rng: np.random.Generator | None = None) -> int:
        p = np.asarray(self.pi_a, dtype=np.float64)
        s = float(p.sum())
        if s <= 1e-12:
            return int(self.best_pos)
        p = p / s
        gen = rng if rng is not None else np.random.default_rng()
        return int(gen.choice(len(p), p=p))


def solve_lead_nash(
    payoff_matrix: np.ndarray,
    *,
    method: str = "battle_lead_nash",
    elapsed_ms: float = 0.0,
    oov_cells: int = 0,
    turn0_matrix: np.ndarray | None = None,
    nash_iters: int = 200,
) -> LeadSelectionResult:
    """Solve pure 2-player zero-sum Nash equilibrium over a Ka x Kb Lead payoff matrix."""
    L = np.asarray(payoff_matrix, dtype=np.float64)
    v_nash, pi_a, pi_b = _solve_zero_sum_nash(L, iters=nash_iters)
    ev_a = L @ pi_b
    worst_a = L.min(axis=1)
    # Primary rank by Nash equilibrium weight (exact minimax support), secondary by EV vs Nash foe
    order = sorted(
        range(L.shape[0]),
        key=lambda i: (round(float(pi_a[i]), 4), float(ev_a[i]), float(worst_a[i])),
        reverse=True,
    )
    return LeadSelectionResult(
        payoff_matrix=L,
        nash_win_prob=float(v_nash),
        pi_a=pi_a,
        pi_b=pi_b,
        ev_a=ev_a,
        worst_a=worst_a,
        ranked_positions=order,
        best_pos=int(order[0]),
        method=method,
        elapsed_ms=float(elapsed_ms),
        oov_cells=int(oov_cells),
        turn0_matrix=turn0_matrix,
    )


def _symmetric_win_prob_matrix(vals_flat: Sequence[float], num_worlds: int, ka: int, kb: int) -> np.ndarray:
    arr = np.asarray(vals_flat, dtype=np.float64).reshape(num_worlds, ka, kb, 2)
    sym_v = 0.5 * (arr[..., 0] - arr[..., 1])
    wp = np.clip(0.5 * (1.0 + sym_v), 0.001, 0.999)
    return wp.mean(axis=0)


def _apply_oov_fallback(
    L: np.ndarray,
    in_vocab_a: Sequence[bool],
    in_vocab_b: Sequence[bool],
    sim_ready_a: Sequence[bool],
    sim_ready_b: Sequence[bool],
    fallback_matrix: np.ndarray | None,
    *,
    is_1ply: bool = False,
) -> tuple[np.ndarray, int]:
    """Blend/replace ONLY cells involving monsters outside the battle model's vocabulary."""
    if fallback_matrix is None:
        return L, 0
    fb = np.asarray(fallback_matrix, dtype=np.float64)
    if fb.shape != L.shape:
        return L, 0
    out = L.copy()
    oov_cells = 0
    ka, kb = L.shape
    for i in range(ka):
        for j in range(kb):
            both_vocab = bool(in_vocab_a[i]) and bool(in_vocab_b[j])
            if both_vocab:
                continue
            oov_cells += 1
            both_sim = bool(sim_ready_a[i]) and bool(sim_ready_b[j])
            if is_1ply and both_sim:
                # Simulator still executes real Turn-1 mechanics; blend 50/50 with fallback prior
                out[i, j] = 0.50 * out[i, j] + 0.50 * fb[i, j]
            else:
                out[i, j] = fb[i, j]
    return out, oov_cells


class BattleModelLeadEvaluator:
    """Evaluates 6x6 opening Lead payoff matrices directly with the trained Battle Model.

    Can either borrow an existing `LiveAdvisorEngine` (zero extra VRAM or Node process
    overhead in live play!) or load a standalone checkpoint for offline evaluation.
    """

    def __init__(
        self,
        *,
        engine: LiveAdvisorEngine | None = None,
        ckpt_path: str | Path | None = None,
        device: str = "auto",
        mode: str = "1ply",
        obs_mode: str = "live",
        num_worlds: int = 2,
        top_k: int = 3,
        max_batch_size: int = 512,
        mcts_refine_k: int = 3,
        mcts_sims: int = 96,
        mcts_depth: int = 4,
        mcts_world_pairs: int = 1,
        mcts_budget_ms: float = 5500.0,
    ):
        if engine is None and ckpt_path is None:
            raise ValueError("BattleModelLeadEvaluator requires either `engine` or `ckpt_path`")
        self._engine = engine
        self._owns_translator = False
        self.mode = str(mode or "1ply").strip().lower()
        self.obs_mode = "full" if str(obs_mode or "live").strip().lower() == "full" else "live"
        self.num_worlds = max(1, int(num_worlds))
        self.top_k = max(1, min(6, int(top_k)))
        self.max_batch_size = max(32, int(max_batch_size))
        self.mcts_refine_k = max(2, min(6, int(mcts_refine_k)))
        self.mcts_sims = max(16, min(512, int(mcts_sims)))
        self.mcts_depth = max(2, min(6, int(mcts_depth)))
        self.mcts_world_pairs = max(1, min(3, int(mcts_world_pairs)))
        self.mcts_budget_ms = max(500.0, float(mcts_budget_ms))

        if engine is None:
            req = str(device or "auto").strip().lower()
            self._device = torch.device("cuda" if (req == "auto" and torch.cuda.is_available()) else ("cpu" if req == "auto" else req))
            self._use_bf16 = bool(
                self._device.type == "cuda"
                and bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
            )
            self._model, self._meta = load_pt_policy(Path(ckpt_path), device=str(self._device))  # type: ignore[arg-type]
            self._translator = CaptureTranslator(
                monster_vocab=self._meta.get("monster_vocab"),
                move_vocab=self._meta.get("move_vocab"),
                binary=True,
            )
            self._owns_translator = True
        else:
            self._device = engine.device
            self._use_bf16 = engine.use_bf16
            self._model = engine.model
            self._meta = engine.meta
            self._translator = engine.translator

    def close(self) -> None:
        if self._owns_translator and getattr(self, "_translator", None) is not None:
            self._translator.close()

    def __enter__(self) -> "BattleModelLeadEvaluator":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _get_runtime(self, rule_mode: str) -> tuple[Any, CaptureTranslator, torch.device, bool, str]:
        if self._engine is not None:
            self._engine.set_rule_mode(rule_mode)
            obs_style = str((getattr(self._engine, "meta", None) or {}).get("obs_style") or "legacy")
            return self._engine.model, self._engine.translator, self._engine.device, self._engine.use_bf16, obs_style
        obs_style = str((self._meta or {}).get("obs_style") or "legacy")
        return self._model, self._translator, self._device, self._use_bf16, obs_style

    def evaluate_lead_matrix(
        self,
        team_a_ids: Sequence[int],
        team_b_ids: Sequence[int],
        *,
        rule_mode: str = "sports",
        mode: str | None = None,
        obs_mode: str | None = None,
        num_worlds: int | None = None,
        top_k: int | None = None,
        fallback_matrix: np.ndarray | None = None,
        seed: int = 20261226,
        build_profile_path: str | None = None,
        nash_iters: int = 200,
        mcts_refine_k: int | None = None,
        mcts_sims: int | None = None,
        mcts_depth: int | None = None,
        mcts_world_pairs: int | None = None,
        mcts_budget_ms: float | None = None,
    ) -> LeadSelectionResult:
        """Compute exact Ka x Kb Lead payoff matrix and pure Zero-Sum Nash equilibrium."""
        t0 = time.perf_counter()
        eff_mode = str(mode or self.mode).strip().lower()
        eff_obs = "full" if str(obs_mode or self.obs_mode).strip().lower() == "full" else "live"
        eff_w = max(1, int(num_worlds if num_worlds is not None else self.num_worlds))
        eff_k = max(1, min(6, int(top_k if top_k is not None else self.top_k)))
        a_ids = [int(x) for x in team_a_ids]
        b_ids = [int(x) for x in team_b_ids]
        ka, kb = len(a_ids), len(b_ids)

        lock = self._engine._lock if self._engine is not None else None
        if lock is not None:
            lock.acquire()
        try:
            model, translator, device, use_bf16, obs_style = self._get_runtime(rule_mode)

            if eff_mode == "turn0":
                r0 = translator.lead_eval_turn0(
                    a_ids, b_ids,
                    rule_mode=rule_mode, obs_mode=eff_obs, obs_style=obs_style,
                    num_worlds=eff_w, seed=seed,
                    build_profile_path=build_profile_path,
                )
                _, vals0 = evaluate_obs_with_model(
                    model, r0["obs"], device,
                    max_batch_size=self.max_batch_size, use_bf16=use_bf16,
                )
                L0 = _symmetric_win_prob_matrix(vals0, eff_w, ka, kb)
                L, oov_cells = _apply_oov_fallback(
                    L0,
                    r0["in_vocab_a"], r0["in_vocab_b"],
                    r0["sim_ready_a"], r0["sim_ready_b"],
                    fallback_matrix,
                    is_1ply=False,
                )
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                return solve_lead_nash(
                    L,
                    method=f"battle_turn0_{eff_obs}_nash",
                    elapsed_ms=elapsed_ms,
                    oov_cells=oov_cells,
                    turn0_matrix=L0,
                    nash_iters=nash_iters,
                )

            # 1-Ply Turn-1 Simultaneous Nash Lookahead (also Stage 1 for `1ply_mcts`)
            r1 = translator.lead_1ply_start(
                a_ids, b_ids,
                rule_mode=rule_mode, obs_mode=eff_obs, obs_style=obs_style,
                num_worlds=eff_w, seed=seed,
                build_profile_path=build_profile_path,
            )
            sid = int(r1["session_id"])
            try:
                probs0, vals0 = evaluate_obs_with_model(
                    model, r1["obs"], device,
                    max_batch_size=self.max_batch_size, use_bf16=use_bf16,
                )
                L0 = _symmetric_win_prob_matrix(vals0, eff_w, ka, kb)
                r2 = translator.lead_1ply_step(sid, probs0, top_k=eff_k, mean_roll=True)
            except Exception:
                try:
                    translator.lead_1ply_cancel(sid)
                except Exception:
                    pass
                raise

            leaf_wp: np.ndarray
            if int(r2.get("obs_n") or 0) > 0 and "obs" in r2:
                _, leaf_vals = evaluate_obs_with_model(
                    model, r2["obs"], device,
                    max_batch_size=self.max_batch_size, use_bf16=use_bf16,
                )
                lv = np.asarray(leaf_vals, dtype=np.float64).reshape(-1, 2)
                leaf_wp = np.clip(0.5 * (1.0 + 0.5 * (lv[:, 0] - lv[:, 1])), 0.001, 0.999)
            else:
                leaf_wp = np.empty((0,), dtype=np.float64)

            grids = r2["grids"]
            L1_worlds = np.zeros((eff_w, ka, kb), dtype=np.float64)
            p_idx = 0
            for w in range(eff_w):
                for i in range(ka):
                    for j in range(kb):
                        g = grids[p_idx]
                        p_idx += 1
                        na, nb = int(g["na"]), int(g["nb"])
                        cells = g["cells"]
                        mat = np.empty((na, nb), dtype=np.float64)
                        c = 0
                        for ia in range(na):
                            for ib in range(nb):
                                kind, payload = cells[c]
                                c += 1
                                if kind == "o":
                                    mat[ia, ib] = leaf_wp[int(payload)]
                                elif kind == "t":
                                    mat[ia, ib] = float(np.clip(0.5 * (1.0 + float(payload)), 0.001, 0.999))
                                else:
                                    mat[ia, ib] = float(L0[i, j])
                        v_t1, _, _ = _solve_zero_sum_nash(mat, iters=60)
                        L1_worlds[w, i, j] = v_t1

            L1 = L1_worlds.mean(axis=0)
            L, oov_cells = _apply_oov_fallback(
                L1,
                r1["in_vocab_a"], r1["in_vocab_b"],
                r1["sim_ready_a"], r1["sim_ready_b"],
                fallback_matrix,
                is_1ply=True,
            )

            refined_pairs = 0
            method_name = f"battle_1ply_{eff_obs}_nash"
            if eff_mode in ("1ply_mcts", "mcts", "mcts_refine"):
                # Stage 2: refine Top-K x Top-K Nash candidates with lockstep Light-MCTS
                coarse = solve_lead_nash(L, method="coarse_1ply", nash_iters=nash_iters)
                rk_a = min(ka, max(2, int(mcts_refine_k if mcts_refine_k is not None else self.mcts_refine_k)))
                rk_b = min(kb, max(2, int(mcts_refine_k if mcts_refine_k is not None else self.mcts_refine_k)))
                top_a_pos = list(coarse.ranked_positions[:rk_a])
                # Rank opponent leads symmetrically by (pi_b, -E[L | pi_a, j])
                ev_b_loss = coarse.pi_a @ L
                top_b_pos = sorted(
                    range(kb),
                    key=lambda j: (round(float(coarse.pi_b[j]), 4), float(-ev_b_loss[j])),
                    reverse=True,
                )[:rk_b]

                # Only refine in-vocab & sim-ready cells (leave OOV fallback cells untouched)
                in_va = r1["in_vocab_a"]
                in_vb = r1["in_vocab_b"]
                sim_a = r1["sim_ready_a"]
                sim_b = r1["sim_ready_b"]
                refine_pairs = [
                    (i, j)
                    for i in top_a_pos
                    for j in top_b_pos
                    if (bool(in_va[i]) and bool(in_vb[j])) or (bool(sim_a[i]) and bool(sim_b[j]))
                ]
                if refine_pairs:
                    step_res = translator.lead_mcts_start(
                        a_ids, b_ids, refine_pairs,
                        rule_mode=rule_mode,
                        obs_mode=eff_obs,
                        obs_style=obs_style,
                        world_pairs=int(mcts_world_pairs if mcts_world_pairs is not None else self.mcts_world_pairs),
                        simulations=int(mcts_sims if mcts_sims is not None else self.mcts_sims),
                        max_depth=int(mcts_depth if mcts_depth is not None else self.mcts_depth),
                        time_budget_ms=float(mcts_budget_ms if mcts_budget_ms is not None else self.mcts_budget_ms),
                        seed=seed,
                        build_profile_path=build_profile_path,
                    )
                    msid = step_res.get("session_id")
                    try:
                        while not step_res.get("done"):
                            probs_w, vals_w = evaluate_obs_with_model(
                                model, step_res["obs"], device,
                                max_batch_size=self.max_batch_size, use_bf16=use_bf16,
                            )
                            step_res = translator.lead_mcts_step(int(msid), probs_w, vals_w)
                    except Exception:
                        if msid is not None:
                            try:
                                translator.lead_mcts_cancel(int(msid))
                            except Exception:
                                pass
                        raise

                    p_vals = step_res.get("pair_values") or []
                    L_ref = L.copy()
                    for (i, j), v_mcts in zip(refine_pairs, p_vals):
                        v_clamped = float(np.clip(float(v_mcts), 0.001, 0.999))
                        if bool(in_va[i]) and bool(in_vb[j]):
                            L_ref[i, j] = v_clamped
                        elif fallback_matrix is not None:
                            L_ref[i, j] = 0.50 * v_clamped + 0.50 * float(fallback_matrix[i, j])
                        else:
                            L_ref[i, j] = v_clamped
                    L = L_ref
                    refined_pairs = len(refine_pairs)
                    method_name = f"battle_1ply_mcts_{eff_obs}_nash"

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            res = solve_lead_nash(
                L,
                method=method_name,
                elapsed_ms=elapsed_ms,
                oov_cells=oov_cells,
                turn0_matrix=L0,
                nash_iters=nash_iters,
            )
            res.mcts_refined_pairs = refined_pairs
            return res
        finally:
            if lock is not None:
                lock.release()

    def evaluate_pick_teams(
        self,
        teams_a: Sequence[Sequence[int]],
        teams_b: Sequence[Sequence[int]],
        *,
        rule_mode: str = "sports",
        obs_mode: str | None = None,
        num_worlds: int | None = None,
        fallback_matrix: np.ndarray | None = None,
        blend_with_fallback: float = 0.0,
        seed: int = 20261226,
        build_profile_path: str | None = None,
        nash_iters: int = 160,
    ) -> PickVerifyResult:
        """Verify candidate Pick-6 teams (Na x Nb) via batched Battle-Model Turn-0 Lead-Nash.

        Defaults to `obs_mode='full'` because in `live` FOW at Turn 0 the opponent's 5 bench
        monsters are hidden, whereas Pick-6 verification compares explicit 6v6 candidate teams.
        """
        t0 = time.perf_counter()
        eff_obs = "live" if str(obs_mode or "full").strip().lower() == "live" else "full"
        eff_w = max(1, min(4, int(num_worlds if num_worlds is not None else self.num_worlds)))
        ta_list = [[int(x) for x in t] for t in teams_a]
        tb_list = [[int(x) for x in t] for t in teams_b]
        na, nb = len(ta_list), len(tb_list)

        lock = self._engine._lock if self._engine is not None else None
        if lock is not None:
            lock.acquire()
        try:
            model, translator, device, use_bf16, obs_style = self._get_runtime(rule_mode)
            r0 = translator.pick_eval_turn0(
                ta_list, tb_list,
                rule_mode=rule_mode,
                obs_mode=eff_obs,
                obs_style=obs_style,
                num_worlds=eff_w,
                seed=seed,
                build_profile_path=build_profile_path,
            )
            _, vals0 = evaluate_obs_with_model(
                model, r0["obs"], device,
                max_batch_size=self.max_batch_size, use_bf16=use_bf16,
            )
            lv = np.asarray(vals0, dtype=np.float64).reshape(-1, 2)
            pair_wp = np.clip(0.5 * (1.0 + 0.5 * (lv[:, 0] - lv[:, 1])), 0.001, 0.999)

            P = np.full((na, nb), 0.5, dtype=np.float64)
            in_va = r0.get("in_vocab_a") or [True] * na
            in_vb = r0.get("in_vocab_b") or [True] * nb
            oov_cells = 0
            fb = np.asarray(fallback_matrix, dtype=np.float64) if fallback_matrix is not None else None

            for pm in r0["pair_meta"]:
                ia, ib = int(pm["ia"]), int(pm["ib"])
                la, lb = int(pm["la"]), int(pm["lb"])
                off = int(pm["offset"])
                cnt = eff_w * la * lb
                L_mat = pair_wp[off : off + cnt].reshape(eff_w, la, lb).mean(axis=0)
                v_lead_nash, _, _ = _solve_zero_sum_nash(L_mat, iters=60)
                both_vocab = bool(in_va[ia]) and bool(in_vb[ib])
                if not both_vocab:
                    oov_cells += 1
                    if fb is not None and fb.shape == (na, nb):
                        P[ia, ib] = 0.5 * float(v_lead_nash) + 0.5 * float(fb[ia, ib])
                    else:
                        P[ia, ib] = float(v_lead_nash)
                else:
                    if fb is not None and fb.shape == (na, nb) and blend_with_fallback > 0.0:
                        w_fb = float(np.clip(blend_with_fallback, 0.0, 1.0))
                        P[ia, ib] = (1.0 - w_fb) * float(v_lead_nash) + w_fb * float(fb[ia, ib])
                    else:
                        P[ia, ib] = float(v_lead_nash)

            v_nash, pi_a, pi_b = _solve_zero_sum_nash(P, iters=nash_iters)
            ev_a = P @ pi_b
            ev_b_loss = pi_a @ P
            best_a = int(max(range(na), key=lambda i: (round(float(pi_a[i]), 4), float(ev_a[i]))))
            best_b = int(max(range(nb), key=lambda j: (round(float(pi_b[j]), 4), float(-ev_b_loss[j]))))
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return PickVerifyResult(
                payoff_matrix=P,
                nash_win_prob=float(v_nash),
                pi_a=pi_a,
                pi_b=pi_b,
                best_idx_a=best_a,
                best_idx_b=best_b,
                elapsed_ms=elapsed_ms,
                oov_cells=oov_cells,
            )
        finally:
            if lock is not None:
                lock.release()
