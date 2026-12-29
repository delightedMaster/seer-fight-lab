"""Seer Peak 6v6 (12-Ban-3-Pick-6) Game-Theoretic BP Simulator & Nash Solver.

Models the exact Peak 6v6 competitive flow:
  1. Pre-match 12-monster bag construction under restriction rules:
       - sports (default): 限2 <= 2, 限3 <= 3
       - wild: unrestricted
  2. Simultaneous Ban-3 phase: each side bans 3 from opponent's 12-bag -> 9 vs 9 remaining.
  3. Pick-6 (+ Lead) phase: each side picks 6 from its remaining 9 (C(9,6)=84) and selects a Lead.
  4. 6v6 Battle evaluation:
       - Tier 1 (fast, <2ms per 9v9 Nash solve): vectorized antisymmetric team evaluator built
         from an empirical NxN simulator matchup matrix + counter-coverage + sweeper vulnerability.
       - Tier 2 (ground-truth verification): batched live 6v6 rollouts in SeerVecEnv using the
         trained RL Entity Transformer checkpoint (when roster-compatible) or built-in heuristic bot.
"""
from __future__ import annotations

import itertools
import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
SPORTS_BP_PATH = ROOT_DIR / "docs" / "meta-bp-7d.json"
WILD_BP_PATH = ROOT_DIR / "docs" / "meta-bp-wild-7d.json"
DEFAULT_MATRIX_PATH = Path(__file__).resolve().parent / "checkpoints" / "matchup_20p.json"

# Precomputed C(9, 6) = 84 index combinations (reused across every Pick-6 solve)
COMB_9_6 = np.array(list(itertools.combinations(range(9), 6)), dtype=np.int32)  # (84, 6)
COMB_12_3 = np.array(list(itertools.combinations(range(12), 3)), dtype=np.int32)  # (220, 3)

# Manual lead-specialist affinities (cleared 2026-12-18):
# The previous hand-tuned bonuses/penalties (e.g. 混元天尊 +0.035) were on the same scale as the
# top1-vs-top2 matrix lead gap and overrated some leads. Lead selection is now purely matrix-driven
# (`0.65 * avg_mu + 0.35 * worst_mu`); add only data-verified entries here in the future.
LEAD_AFFINITY_BY_ID: dict[int, float] = {}

# Positional BP slot preferences (1-based slots 1..6 -> 0-based indices 0..5):
# Only monsters with explicit positional soul mechanics (e.g. 薇尔诗 checks slot±1 and slot±2).
MIDDLE_SLOT_IDS: frozenset[int] = frozenset({
    4000,  # 薇尔诗: 邻位存活/阵亡 + 隔位存活/阵亡 -> 放 3号位/4号位 收益最大
})

# Dual-form / shared-slot monsters that cannot coexist in the same bag or battle team (any rule_mode)
EXCLUSIVE_ID_GROUPS: tuple[frozenset[int], ...] = (
    frozenset({3311, 13311}),  # 圣光灵神 & 圣光灵神SP 共用背包位
)


def _exclusive_key(entry: dict) -> str | None:
    grp = entry.get("exclusiveGroup")
    if grp is not None and grp != "":
        return f"group:{grp}"
    mid = entry.get("id")
    if mid is None:
        return None
    mid_int = int(mid)
    for gi, id_group in enumerate(EXCLUSIVE_ID_GROUPS):
        if mid_int in id_group:
            return f"ids:{gi}"
    return None


def has_exclusive_conflict(indices: Sequence[int], roster: list[dict]) -> bool:
    """Return True if `indices` contains duplicate monster IDs or mutually exclusive forms (e.g. 3311 & 13311)."""
    seen_ids: set[int] = set()
    seen_groups: set[str] = set()
    for i in indices:
        entry = roster[i]
        mid = entry.get("id")
        if mid is not None:
            mid_int = int(mid)
            if mid_int in seen_ids:
                return True
            seen_ids.add(mid_int)
        key = _exclusive_key(entry)
        if key is not None:
            if key in seen_groups:
                return True
            seen_groups.add(key)
    return False


def conflicts_with_selected(candidate_idx: int, selected: Sequence[int], roster: list[dict]) -> bool:
    """Return True if adding `candidate_idx` to `selected` creates a duplicate ID or exclusive-group conflict."""
    cand = roster[candidate_idx]
    cand_id = int(cand["id"]) if cand.get("id") is not None else None
    cand_key = _exclusive_key(cand)
    for i in selected:
        if i == candidate_idx:
            return True
        other = roster[i]
        other_id = int(other["id"]) if other.get("id") is not None else None
        if cand_id is not None and other_id is not None and cand_id == other_id:
            return True
        if cand_key is not None and _exclusive_key(other) == cand_key:
            return True
    return False


def _filter_legal_team_combos(teams: np.ndarray, roster: list[dict]) -> np.ndarray:
    """Filter out any Pick-6 combinations containing mutually exclusive forms (e.g. 3311 & 13311)."""
    if len(teams) == 0:
        return teams
    uniq = np.unique(teams).tolist()
    if not has_exclusive_conflict(uniq, roster):
        return teams
    keep = [row for row in teams if not has_exclusive_conflict(row.tolist(), roster)]
    return np.asarray(keep, dtype=teams.dtype) if keep else teams


def is_legal_bag(
    indices: Sequence[int],
    roster: list[dict],
    rule_mode: str = "sports",
    expected_size: int | None = 12,
) -> bool:
    """Validate distinctness, size, mutual exclusion (3311/13311), and sports restriction caps (限2<=2, 限3<=3)."""
    if expected_size is not None and len(indices) != expected_size:
        return False
    if len(set(indices)) != len(indices):
        return False
    n = len(roster)
    if any(i < 0 or i >= n for i in indices):
        return False
    if has_exclusive_conflict(indices, roster):
        return False
    if rule_mode != "sports":
        return True
    if any(roster[i].get("limit") == "ban" for i in indices):
        return False
    c2 = sum(1 for i in indices if roster[i].get("limit") == "限2")
    c3 = sum(1 for i in indices if roster[i].get("limit") == "限3")
    return c2 <= 2 and c3 <= 3


def bag_limit_counts(indices: Sequence[int], roster: list[dict]) -> tuple[int, int, int]:
    """Return (count_limit2, count_limit3, count_unlimited)."""
    c2 = sum(1 for i in indices if roster[i].get("limit") == "限2")
    c3 = sum(1 for i in indices if roster[i].get("limit") == "限3")
    return c2, c3, len(indices) - c2 - c3


def load_meta_bp_priors(roster: list[dict], rule_mode: str = "sports") -> dict[int, dict]:
    """Load real 7-day Seerinfo BP stats aligned to roster indices."""
    bp_path = WILD_BP_PATH if rule_mode == "wild" else SPORTS_BP_PATH
    by_id: dict[int, dict] = {}
    if bp_path.exists():
        raw = json.loads(bp_path.read_text(encoding="utf-8"))
        for m in raw.get("monsters", []):
            by_id[int(m["id"])] = m

    out: dict[int, dict] = {}
    for idx, r in enumerate(roster):
        m = by_id.get(int(r["id"]))
        if m:
            picks = int(m.get("picks", 0))
            bans = int(m.get("bans", 0))
            bp = picks + bans
            wr = float(m.get("winRate", 50.0)) / 100.0
            out[idx] = {
                "id": int(r["id"]),
                "name": r["name"],
                "limit": r.get("limit"),
                "picks": picks,
                "bans": bans,
                "bp": bp,
                "ban_share": bans / max(1, bp),
                "win_rate": wr,
                "weight": max(1.0, float(bp)),
            }
        else:
            out[idx] = {
                "id": int(r["id"]),
                "name": r["name"],
                "limit": r.get("limit"),
                "picks": 0,
                "bans": 0,
                "bp": 10000,
                "ban_share": 0.25,
                "win_rate": 0.50,
                "weight": 10000.0,
            }
    return out


def sample_legal_bag(
    rng: np.random.Generator,
    roster: list[dict],
    size: int = 12,
    rule_mode: str = "sports",
    weights: np.ndarray | None = None,
    allowed_indices: Sequence[int] | None = None,
) -> list[int]:
    """Sample a legal bag of `size` unique roster indices weighted by meta popularity."""
    max_l2 = 2 if rule_mode == "sports" else 99
    max_l3 = 3 if rule_mode == "sports" else 99
    n = len(roster)
    w = np.ones(n, dtype=np.float64) if weights is None else np.asarray(weights, dtype=np.float64).copy()
    w = np.maximum(w, 1e-6)

    pool = [int(i) for i in allowed_indices] if allowed_indices is not None else list(range(n))
    if rule_mode == "sports":
        pool = [i for i in pool if roster[i].get("limit") != "ban"]
    bag: list[int] = []
    c2 = c3 = 0
    for _ in range(size):
        elig = [
            i for i in pool
            if not (roster[i].get("limit") == "限2" and c2 >= max_l2)
            and not (roster[i].get("limit") == "限3" and c3 >= max_l3)
            and not conflicts_with_selected(i, bag, roster)
        ]
        if not elig:
            raise ValueError(f"Cannot complete legal bag of size {size} in {rule_mode} mode from {n} monsters")
        probs = np.array([w[i] for i in elig], dtype=np.float64)
        probs /= probs.sum()
        pick = int(rng.choice(elig, p=probs))
        pool.remove(pick)
        if roster[pick].get("limit") == "限2":
            c2 += 1
        elif roster[pick].get("limit") == "限3":
            c3 += 1
        bag.append(pick)
    bag.sort()
    return bag


def solve_zero_sum_nash(payoff: np.ndarray, iters: int = 120) -> tuple[float, np.ndarray, np.ndarray]:
    """Solve a 2-player zero-sum game with payoff matrix P in [0, 1] via Regret Matching+.

    Row player maximizes E[P], column player minimizes E[P].
    Returns (nash_value, row_strategy, col_strategy).
    """
    P = np.asarray(payoff, dtype=np.float64)
    R, C = P.shape
    if R == 1 and C == 1:
        return float(P[0, 0]), np.ones(1), np.ones(1)
    if R == 1:
        j = int(np.argmin(P[0]))
        col = np.zeros(C)
        col[j] = 1.0
        return float(P[0, j]), np.ones(1), col
    if C == 1:
        i = int(np.argmax(P[:, 0]))
        row = np.zeros(R)
        row[i] = 1.0
        return float(P[i, 0]), row, np.ones(1)

    # Check for pure saddle point first (exact & O(RC))
    row_mins = P.min(axis=1)
    col_maxs = P.max(axis=0)
    maximin = float(row_mins.max())
    minimax = float(col_maxs.min())
    if abs(maximin - minimax) <= 1e-12:
        i = int(np.argmax(row_mins))
        j = int(np.argmin(col_maxs))
        row = np.zeros(R)
        col = np.zeros(C)
        row[i] = 1.0
        col[j] = 1.0
        return maximin, row, col

    # Regret Matching+ with linear averaging (fast O(1/T) convergence, exact symmetry!)
    reg_r = np.zeros(R, dtype=np.float64)
    reg_c = np.zeros(C, dtype=np.float64)
    avg_r = np.zeros(R, dtype=np.float64)
    avg_c = np.zeros(C, dtype=np.float64)
    p_r = np.full(R, 1.0 / R, dtype=np.float64)
    p_c = np.full(C, 1.0 / C, dtype=np.float64)

    for t in range(1, iters + 1):
        # Row utility vs current col mix; col loss vs current row mix
        u_r = P @ p_c
        v_r = float(p_r @ u_r)
        u_c = p_r @ P
        v_c = float(u_c @ p_c)

        reg_r = np.maximum(0.0, reg_r + (u_r - v_r))
        reg_c = np.maximum(0.0, reg_c + (v_c - u_c))

        sr = float(reg_r.sum())
        sc = float(reg_c.sum())
        p_r = reg_r / sr if sr > 1e-12 else np.full(R, 1.0 / R)
        p_c = reg_c / sc if sc > 1e-12 else np.full(C, 1.0 / C)

        avg_r += t * p_r
        avg_c += t * p_c

    avg_r /= avg_r.sum()
    avg_c /= avg_c.sum()
    val = float(avg_r @ P @ avg_c)
    return val, avg_r, avg_c


class MatchupModel:
    """Fast vectorized 6v6 team strength & matchup evaluator backed by an NxN empirical matrix.

    Combines:
      1. Empirical NxN simulator win-rate matrix M[a, b] (strictly antisymmetric: M[a,b]+M[b,a]=1)
      2. Optional real-ladder win-rate prior calibration (gentle shrinkage toward Peak ladder WR)
      3. Team-level 6v6 structural features:
         - Mean pairwise edge (55%)
         - Best-counter coverage edge: can our 6 answer each of opponent's 6? (30%)
         - Worst-unanswered-threat edge: avoids leaving a sweeper completely unanswered (15%)
    """

    def __init__(
        self,
        roster: list[dict],
        matrix: np.ndarray,
        bp_priors: dict[int, dict] | None = None,
        prior_blend: float = 0.25,
        temp: float = 0.22,
    ):
        self.roster = roster
        self.n = len(roster)
        M = np.asarray(matrix, dtype=np.float64).copy()
        assert M.shape == (self.n, self.n), f"Expected ({self.n},{self.n}) matrix, got {M.shape}"
        # Enforce strict zero-sum symmetry: M[a,b] + M[b,a] = 1, M[a,a] = 0.5
        M = 0.5 * (M + (1.0 - M.T))
        np.fill_diagonal(M, 0.5)

        # Optional gentle calibration with real Peak 7d ladder win rates (captures 6v6 team-role
        # power such as 镇世·乔特鲁德 65.5%, 无极圣武 57.8%, 混元天尊 52.0% that pure 1v1 underweights)
        if bp_priors and prior_blend > 0.0:
            wr_vec = np.array([bp_priors[i]["win_rate"] for i in range(self.n)], dtype=np.float64)
            # Logit-space antisymmetric strength shift
            delta = (wr_vec[:, None] - wr_vec[None, :])
            M = np.clip(M + prior_blend * delta, 0.03, 0.97)
            M = 0.5 * (M + (1.0 - M.T))
            np.fill_diagonal(M, 0.5)

        self.M = M
        self.M32 = M.astype(np.float32)
        self.temp = float(temp)
        # Precompute per-monster overall strength (mean win rate vs full roster)
        self.strength = M.mean(axis=1)

    @classmethod
    def from_json(
        cls,
        path: Path,
        roster: list[dict],
        bp_priors: dict[int, dict] | None = None,
        prior_blend: float = 0.25,
    ) -> "MatchupModel":
        raw = json.loads(path.read_text(encoding="utf-8"))
        saved_ids = [int(x) for x in raw["monster_ids"]]
        cur_ids = [int(r["id"]) for r in roster]
        if saved_ids != cur_ids:
            # Remap by monster ID if order changed; default 0.5 for any unseen pair
            id_to_old = {mid: i for i, mid in enumerate(saved_ids)}
            old_M = np.asarray(raw["matrix"], dtype=np.float64)
            n = len(cur_ids)
            M = np.full((n, n), 0.5, dtype=np.float64)
            for i, id_a in enumerate(cur_ids):
                oi = id_to_old.get(id_a)
                if oi is None:
                    continue
                for j, id_b in enumerate(cur_ids):
                    oj = id_to_old.get(id_b)
                    if oj is not None:
                        M[i, j] = old_M[oi, oj]
        else:
            M = np.asarray(raw["matrix"], dtype=np.float64)
        return cls(roster=roster, matrix=M, bp_priors=bp_priors, prior_blend=prior_blend)

    def eval_team_pair(self, team_a: Sequence[int], team_b: Sequence[int]) -> float:
        """Exact antisymmetric win probability P(team_a beats team_b) in (0, 1)."""
        sub = self.M[np.ix_(team_a, team_b)]  # (k, k)
        mean_edge = float(sub.mean()) - 0.5
        # Best answer in A for each b in B vs best answer in B for each a in A
        best_a_vs_b = sub.max(axis=0)  # (k,)
        best_b_vs_a = (1.0 - sub).max(axis=1)  # (k,)
        cov_edge = float(best_a_vs_b.mean() - best_b_vs_a.mean())
        vuln_edge = float(best_a_vs_b.min() - best_b_vs_a.min())
        score = 0.55 * mean_edge + 0.30 * cov_edge + 0.15 * vuln_edge
        return float(1.0 / (1.0 + math.exp(-score / self.temp)))

    def eval_pick_matrix(self, teams_a: np.ndarray, teams_b: np.ndarray) -> np.ndarray:
        """Vectorized evaluation of all (Ra, Rb) pairs of k-monster teams.

        teams_a: (Ra, k) int32, teams_b: (Rb, k) int32
        Returns: (Ra, Rb) float64 win-probability matrix for Row (A).
        """
        # Gather submatrices in float32 for low memory bandwidth: (Ra, Rb, k_a, k_b)
        sub = self.M32[teams_a][:, :, teams_b].transpose(0, 2, 1, 3)  # (Ra, Rb, k_a, k_b)
        mean_edge = sub.mean(axis=(2, 3)) - np.float32(0.5)
        best_a_vs_b = sub.max(axis=2)  # (Ra, Rb, k_b)
        best_b_vs_a = (np.float32(1.0) - sub).max(axis=3)  # (Ra, Rb, k_a)
        cov_edge = best_a_vs_b.mean(axis=2) - best_b_vs_a.mean(axis=2)
        vuln_edge = best_a_vs_b.min(axis=2) - best_b_vs_a.min(axis=2)
        score = (0.55 * mean_edge + 0.30 * cov_edge + 0.15 * vuln_edge).astype(np.float64)
        return 1.0 / (1.0 + np.exp(-score / self.temp))

    def best_lead(self, team_a: Sequence[int], team_b: Sequence[int]) -> tuple[int, list[tuple[int, float]]]:
        """Rank each member of team_a as the opening Lead against team_b."""
        ranked: list[tuple[int, float]] = []
        for idx in team_a:
            avg_mu = float(self.M[idx, list(team_b)].mean())
            worst_mu = float(self.M[idx, list(team_b)].min())
            aff = LEAD_AFFINITY_BY_ID.get(int(self.roster[idx]["id"]), 0.0)
            # Good lead = strong average opening + avoids getting OHKO'd/walled + lead-soul affinity
            lead_score = 0.65 * avg_mu + 0.35 * worst_mu + aff
            ranked.append((int(idx), lead_score))
        ranked.sort(key=lambda x: x[1], reverse=True)
        return ranked[0][0], ranked

    def order_team_slots(self, team_a: Sequence[int], team_b: Sequence[int]) -> list[int]:
        """Assign explicit BP slot order (1号位..K号位 -> indices 0..K-1) for `team_a` against `team_b`.

        Slot rules aligned with Peak 6v6 mechanics:
          - Slot 0 (1号位/首发): `best_lead(team_a, team_b)`
          - Middle slots (3号位/4号位 in 6v6): preferred for positional-soul pets like 薇尔诗 (4000)
            that check both adjacent (slot±1) and gap-2 (slot±2) teammates
          - Remaining bench slots (2..6号位): kept in natural order (no artificial slot-6 anchor rule)
        """
        team = [int(x) for x in team_a]
        k = len(team)
        if k <= 1:
            return team

        lead, _ = self.best_lead(team, team_b)
        rest = [m for m in team if m != lead]
        if k == 2:
            return [lead, rest[0]]

        mid_special = [m for m in rest if int(self.roster[m]["id"]) in MIDDLE_SLOT_IDS]
        mid_normal = [m for m in rest if m not in mid_special]
        if not mid_special:
            return [lead] + rest

        # Place middle-slot specialists (e.g. 薇尔诗) as close to center (slot 2 or 3 in 6v6 -> rest index 1 or 2)
        n_rest = len(rest)
        slots: list[int | None] = [None] * n_rest
        # Target center of the full team [0..k-1] mapped into rest [0..k-2] (full slot = pos + 1)
        center_full = (k - 1) / 2.0
        center_order = sorted(range(n_rest), key=lambda pos: (abs((pos + 1) - center_full), pos))
        for m, pos in zip(mid_special, center_order):
            slots[pos] = m
        it_norm = iter(mid_normal)
        for pos in range(n_rest):
            if slots[pos] is None:
                slots[pos] = next(it_norm)

        return [lead] + [int(x) for x in slots if x is not None]


class NeuralMatchupModel(MatchupModel):
    """6v6 BP Set-Transformer backed `MatchupModel` replacing 1v1 matrix heuristics.

    Retains `self.M` and `self.strength` purely for fast O(1) candidate shortlist
    pre-filtering (`_rank_candidate_bans_k` / `_top_pick_k_candidates`), while
    every actual team-pair payoff, Pick-6 Nash matrix, Ban-3 payoff matrix, and
    6x6 Lead selection is scored directly by the neural `BPSetTransformer`.
    """

    def __init__(
        self,
        roster: list[dict],
        matrix: np.ndarray,
        bp_net: Any,
        meta_by_id: dict[int, dict[str, Any]] | None = None,
        rule_mode: str = "sports",
        bp_priors: dict[int, dict] | None = None,
        prior_blend: float = 0.0,
    ):
        super().__init__(roster=roster, matrix=matrix, bp_priors=bp_priors, prior_blend=prior_blend)
        self.bp_net = bp_net
        self.rule_mode = rule_mode
        self._net_ids, self._net_feats, self._net_mode = bp_net.build_roster_tensors(
            roster, meta_by_id, rule_mode=rule_mode
        )
        self._emb_cache: dict[tuple[int, ...], Any] = {}

    def eval_team_pair(self, team_a: Sequence[int], team_b: Sequence[int]) -> float:
        ta = np.asarray(team_a, dtype=np.int32)[None, :]
        tb = np.asarray(team_b, dtype=np.int32)[None, :]
        P = self.bp_net.eval_pick_matrix(
            ta, tb, self._net_ids, self._net_feats, self._net_mode, emb_cache=self._emb_cache
        )
        return float(P[0, 0])

    def eval_pick_matrix(self, teams_a: np.ndarray, teams_b: np.ndarray) -> np.ndarray:
        return self.bp_net.eval_pick_matrix(
            teams_a, teams_b, self._net_ids, self._net_feats, self._net_mode, emb_cache=self._emb_cache
        )

    # Note: intentionally inherit `MatchupModel.best_lead()` (real 1v1 matchup-sensitive
    # lead selection against enemy's 6 pets) because the factored team Set-Transformer
    # encodes teams independently and is nearly rank-1 on Turn-1 lead-vs-lead matchups.


def format_slot_lineup(roster: list[dict], ordered_team: Sequence[int]) -> str:
    """Format an ordered BP team as `1号位:Name / 2号位:Name / ...`."""
    return " / ".join(f"{i + 1}号位:{roster[m]['name']}" for i, m in enumerate(ordered_team))


@dataclass
class Pick6Result:
    nash_win_prob: float
    top_picks_a: list[tuple[list[int], float, float]]  # (team6, nash_prob, min_wr_vs_b)
    top_picks_b: list[tuple[list[int], float, float]]
    pick_freq_a: dict[int, float]  # monster idx -> marginal pick probability in Nash mix
    pick_freq_b: dict[int, float]
    best_lead_a: int
    best_lead_b: int
    ordered_team_a: list[int]  # explicit BP 1..6号位 slot order for top_picks_a[0]
    ordered_team_b: list[int]  # explicit BP 1..6号位 slot order for top_picks_b[0]


def solve_pick6(
    rem_a: Sequence[int],
    rem_b: Sequence[int],
    model: MatchupModel,
    nash_iters: int = 120,
) -> Pick6Result:
    """Solve the exact 9-Pick-6 simultaneous zero-sum game (C(9,6)=84 x 84)."""
    arr_a = np.asarray(rem_a, dtype=np.int32)
    arr_b = np.asarray(rem_b, dtype=np.int32)
    if len(arr_a) == 9 and len(arr_b) == 9:
        teams_a = arr_a[COMB_9_6]
        teams_b = arr_b[COMB_9_6]
    else:
        ka = min(6, len(arr_a))
        kb = min(6, len(arr_b))
        teams_a = np.array(list(itertools.combinations(arr_a.tolist(), ka)), dtype=np.int32)
        teams_b = np.array(list(itertools.combinations(arr_b.tolist(), kb)), dtype=np.int32)

    teams_a = _filter_legal_team_combos(teams_a, model.roster)
    teams_b = _filter_legal_team_combos(teams_b, model.roster)

    P = model.eval_pick_matrix(teams_a, teams_b)  # (84, 84)
    val, mix_a, mix_b = solve_zero_sum_nash(P, iters=nash_iters)

    # Expected win prob of each pure pick against opponent's Nash mix
    ev_a = P @ mix_b
    ev_b = (1.0 - P).T @ mix_a

    order_a = np.argsort(-mix_a - 1e-4 * (1.0 - ev_a))
    order_b = np.argsort(-mix_b - 1e-4 * (1.0 - ev_b))

    top_a = [(teams_a[i].tolist(), float(mix_a[i]), float(ev_a[i])) for i in order_a[:5]]
    top_b = [(teams_b[j].tolist(), float(mix_b[j]), float(ev_b[j])) for j in order_b[:5]]

    freq_a = {int(m): 0.0 for m in arr_a}
    for i, prob in enumerate(mix_a):
        if prob > 1e-6:
            for m in teams_a[i]:
                freq_a[int(m)] += float(prob)
    freq_b = {int(m): 0.0 for m in arr_b}
    for j, prob in enumerate(mix_b):
        if prob > 1e-6:
            for m in teams_b[j]:
                freq_b[int(m)] += float(prob)

    ordered_a = model.order_team_slots(top_a[0][0], top_b[0][0])
    ordered_b = model.order_team_slots(top_b[0][0], top_a[0][0])
    lead_a = ordered_a[0]
    lead_b = ordered_b[0]

    return Pick6Result(
        nash_win_prob=val,
        top_picks_a=top_a,
        top_picks_b=top_b,
        pick_freq_a=freq_a,
        pick_freq_b=freq_b,
        best_lead_a=lead_a,
        best_lead_b=lead_b,
        ordered_team_a=ordered_a,
        ordered_team_b=ordered_b,
    )


def _rank_candidate_bans(
    my_bag: Sequence[int],
    opp_bag: Sequence[int],
    model: MatchupModel,
    top_k: int = 20,
) -> list[tuple[int, int, int]]:
    """Select the top-K highest-impact Ban-3 triples from opponent's 12-bag.

    Scores each opponent monster b by how dangerous it is specifically against `my_bag`:
      threat(b) = 0.50 * mean_a(M[b, a]) + 0.35 * (1 - max_a M[a, b]) + 0.15 * strength[b]
    (High score = beats my whole bag AND I have weak best-answer against it!)
    Then evaluates all 220 Ban-3 triples with synergy bonus for banning their top threats
    and returns the top_k triples.
    """
    my_arr = np.asarray(my_bag, dtype=np.int32)
    opp_arr = np.asarray(opp_bag, dtype=np.int32)
    # sub[b_i, a_i] = M[opp[b_i], my[a_i]]
    sub = model.M[np.ix_(opp_arr, my_arr)]  # (12, 12)
    mean_threat = sub.mean(axis=1)  # how well opp_b beats my_bag on avg
    best_my_answer = (1.0 - sub).max(axis=1)  # my best counter to opp_b
    unanswered = 1.0 - best_my_answer
    mon_threat = 0.50 * mean_threat + 0.35 * unanswered + 0.15 * model.strength[opp_arr]

    if top_k >= len(COMB_12_3):
        return [tuple(opp_arr[c].tolist()) for c in COMB_12_3]

    # Score each triple by sum of individual threats; also include diversity across top-7 threats
    triple_scores = mon_threat[COMB_12_3].sum(axis=1)
    top_idx = np.argsort(-triple_scores)[:top_k]
    return [tuple(opp_arr[COMB_12_3[i]].tolist()) for i in top_idx]


@dataclass
class Ban3Result:
    nash_win_prob: float
    top_bans_a: list[tuple[tuple[int, int, int], float, float]]  # (ban3_of_B, nash_prob, ev_wr)
    top_bans_b: list[tuple[tuple[int, int, int], float, float]]  # (ban3_of_A, nash_prob, ev_wr_for_A)
    ban_priority_on_b: dict[int, float]  # prob that A bans opp monster m in Nash mix
    ban_risk_on_a: dict[int, float]  # prob that B bans my monster m in Nash mix
    expected_pick6: Pick6Result  # Pick-6 solution under the #1 Nash ban pair


def _top_pick6_candidates(rem_self: Sequence[int], rem_opp: Sequence[int], model: MatchupModel, top_k: int) -> np.ndarray:
    """Fast shortlist of the top-K Pick-6 subsets from 9 remaining monsters vs opponent's remaining 9."""
    arr = np.asarray(rem_self, dtype=np.int32)
    all_picks = _filter_legal_team_combos(arr[COMB_9_6], model.roster)
    if top_k >= len(all_picks):
        return all_picks
    opp_arr = np.asarray(rem_opp, dtype=np.int32)
    # Score each monster by its average matchup + max counter value against opp_arr
    sub = model.M[np.ix_(arr, opp_arr)]  # (9, 9)
    mon_val = 0.65 * sub.mean(axis=1) + 0.35 * sub.max(axis=1)
    if len(all_picks) == len(COMB_9_6):
        pick_scores = mon_val[COMB_9_6].sum(axis=1)
    else:
        val_by_id = {int(m): float(v) for m, v in zip(arr.tolist(), mon_val.tolist())}
        pick_scores = np.array([sum(val_by_id[int(m)] for m in row) for row in all_picks], dtype=np.float64)
    idx = np.argpartition(-pick_scores, top_k)[:top_k]
    return all_picks[idx]


def solve_ban3_pick6(
    bag_a: Sequence[int],
    bag_b: Sequence[int],
    model: MatchupModel,
    top_bans: int = 16,
    pick_top_k: int = 20,
    pick_iters: int = 60,
    ban_iters: int = 120,
    compute_expected_pick: bool = True,
) -> Ban3Result:
    """Solve the full 2-stage 12-Ban-3 -> 9-Pick-6 Peak BP zero-sum game."""
    bag_a_list = list(bag_a)
    bag_b_list = list(bag_b)
    bans_by_a = _rank_candidate_bans(bag_a_list, bag_b_list, model, top_k=top_bans)
    bans_by_b = _rank_candidate_bans(bag_b_list, bag_a_list, model, top_k=top_bans)

    rem_b_list = [[m for m in bag_b_list if m not in bset] for bset in bans_by_a]
    rem_a_list = [[m for m in bag_a_list if m not in bset] for bset in bans_by_b]

    Ra = len(bans_by_a)
    Rb = len(bans_by_b)
    payoff = np.zeros((Ra, Rb), dtype=np.float64)

    # Pre-shortlist Pick-6 tables per remaining-9 against opponent's full bag (O(Ra + Rb))
    picks_b_tables = [_top_pick6_candidates(rem, bag_a_list, model, pick_top_k) for rem in rem_b_list]
    picks_a_tables = [_top_pick6_candidates(rem, bag_b_list, model, pick_top_k) for rem in rem_a_list]

    for i in range(Ra):
        tb = picks_b_tables[i]
        for j in range(Rb):
            ta = picks_a_tables[j]
            P_pick = model.eval_pick_matrix(ta, tb)
            v_pick, _, _ = solve_zero_sum_nash(P_pick, iters=pick_iters)
            payoff[i, j] = v_pick

    v_bp, mix_a, mix_b = solve_zero_sum_nash(payoff, iters=ban_iters)
    ev_a = payoff @ mix_b
    ev_b_for_a = mix_a @ payoff  # A's win prob against each of B's bans (B wants this small)

    order_a = np.argsort(-mix_a - 1e-4 * (1.0 - ev_a))
    order_b = np.argsort(-mix_b - 1e-4 * ev_b_for_a)

    top_a = [(bans_by_a[i], float(mix_a[i]), float(ev_a[i])) for i in order_a[:5]]
    top_b = [(bans_by_b[j], float(mix_b[j]), float(ev_b_for_a[j])) for j in order_b[:5]]

    prio_b = {m: 0.0 for m in bag_b_list}
    for i, prob in enumerate(mix_a):
        if prob > 1e-6:
            for m in bans_by_a[i]:
                prio_b[m] += float(prob)

    risk_a = {m: 0.0 for m in bag_a_list}
    for j, prob in enumerate(mix_b):
        if prob > 1e-6:
            for m in bans_by_b[j]:
                risk_a[m] += float(prob)

    # Full-precision exact 84x84 Pick-6 breakdown for the most likely Nash ban pair
    if compute_expected_pick:
        best_ban_a = top_a[0][0]
        best_ban_b = top_b[0][0]
        rem_a_best = [m for m in bag_a_list if m not in best_ban_b]
        rem_b_best = [m for m in bag_b_list if m not in best_ban_a]
        expected_pick = solve_pick6(rem_a_best, rem_b_best, model, nash_iters=140)
    else:
        expected_pick = None

    return Ban3Result(
        nash_win_prob=v_bp,
        top_bans_a=top_a,
        top_bans_b=top_b,
        ban_priority_on_b=prio_b,
        ban_risk_on_a=risk_a,
        expected_pick6=expected_pick,
    )


def fast_bag_bp_score(
    bag_a: Sequence[int],
    bag_b: Sequence[int],
    model: MatchupModel,
    top_bans: int = 6,
) -> float:
    """Fast (<1.5ms) post-Ban-3-Pick-6 Nash win probability for evolutionary 12-bag search."""
    res = solve_ban3_pick6(
        bag_a,
        bag_b,
        model,
        top_bans=top_bans,
        pick_top_k=12,
        pick_iters=20,
        ban_iters=40,
        compute_expected_pick=False,
    )
    return res.nash_win_prob


def build_empirical_matchup_matrix(
    games_per_pair: int = 12,
    workers: int = 4,
    envs_per_worker: int = 16,
    bot_name: str = "heuristic",
    save_path: Path | None = DEFAULT_MATRIX_PATH,
    base_seed: int = 91000,
) -> tuple[list[dict], np.ndarray]:
    """Compute the empirical NxN pairwise matchup matrix using real Seer simulator battles."""
    from env import SeerVecEnv
    from train import _pick_curriculum_action

    with SeerVecEnv(num_workers=workers, envs_per_worker=envs_per_worker, team_size=1, rule_mode="sports") as env:
        roster = env.roster
        n = len(roster)
        pairs: list[list[int]] = []
        pair_meta: list[tuple[int, int]] = []
        for i in range(n):
            for j in range(i + 1, n):
                for _ in range(games_per_pair):
                    pairs.append([i, j])
                    pair_meta.append((i, j))

        total = len(pairs)
        wins = np.zeros((n, n), dtype=np.float64)
        counts = np.zeros((n, n), dtype=np.float64)

        idx = 0
        while idx < total:
            active = min(env.num_envs, total - idx)
            batch_pairs = pairs[idx : idx + active]
            while len(batch_pairs) < env.num_envs:
                batch_pairs.append([0, 0])
            seeds = [base_seed + idx + k for k in range(env.num_envs)]
            obs0, obs1 = env.reset(pairs=batch_pairs, seeds=seeds)
            done_mask = np.zeros(active, dtype=bool)
            for _ in range(14):
                if done_mask.all():
                    break
                a0 = np.array([_pick_curriculum_action(obs0, k, bot_name) for k in range(env.num_envs)], dtype=np.int64)
                a1 = np.array([_pick_curriculum_action(obs1, k, bot_name) for k in range(env.num_envs)], dtype=np.int64)
                obs0, obs1, _, _, dones, outcomes = env.step(a0, actions1=a1, shaping=0.0, auto_reset=False)
                for k in range(active):
                    if not done_mask[k] and dones[k]:
                        done_mask[k] = True
                        i, j = pair_meta[idx + k]
                        sc = 1.0 if outcomes[k] == "A" else (0.0 if outcomes[k] == "B" else 0.5)
                        wins[i, j] += sc
                        counts[i, j] += 1.0
            # Unfinished games count as draws (0.5)
            for k in range(active):
                if not done_mask[k]:
                    i, j = pair_meta[idx + k]
                    wins[i, j] += 0.5
                    counts[i, j] += 1.0
            idx += active

        M = np.full((n, n), 0.5, dtype=np.float64)
        for i in range(n):
            for j in range(i + 1, n):
                wr = wins[i, j] / max(1.0, counts[i, j])
                M[i, j] = wr
                M[j, i] = 1.0 - wr

        if save_path is not None:
            save_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "bot": bot_name,
                "games_per_pair": games_per_pair,
                "monster_ids": [int(r["id"]) for r in roster],
                "monster_names": [r["name"] for r in roster],
                "matrix": np.round(M, 4).tolist(),
            }
            save_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

        return roster, M



def build_rl_6v6_matchup_matrix(
    checkpoint: str | Path,
    num_games: int = 640,
    workers: int = 4,
    envs_per_worker: int = 16,
    rule_mode: str = "sports",
    prior_matrix: np.ndarray | None = None,
    prior_strength: float = 4.0,
    save_path: Path | None = None,
    base_seed: int = 97000,
    obs_mode: str = "live",
    build_mode: str = "resist_only",
    build_profile: str | Path | None = None,
    pool_mode: str = "all",
    verbose: bool = False,
) -> tuple[list[dict], np.ndarray]:
    """Calibrate an empirical NxN matchup matrix directly from full 6v6 RL self-play battles.

    Captures true 6v6 team-role mechanics (e.g. 无极圣武 team +65 buff, 薇尔诗 positional soul,
    混元天尊 首发封切 & 辛之印记, 蓓丽安特 off-field 星执者) that 1v1 battles cannot observe.
    """
    import time
    import torch
    from env import SeerVecEnv
    from model import SeerEntityTransformer, load_checkpoint, load_state_dict_compat
    from recommend_team import simulate_matchups

    t0 = time.perf_counter()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, ck_meta = load_checkpoint(str(checkpoint), device)
    if ck_meta.get("team_size") != 6:
        raise ValueError(f"Expected 6v6 checkpoint, got team_size={ck_meta.get('team_size')}")

    bp_str = str(build_profile) if build_profile is not None else None
    with SeerVecEnv(
        num_workers=workers,
        envs_per_worker=envs_per_worker,
        team_size=6,
        rule_mode=rule_mode,
        obs_mode=obs_mode,
        build_mode=build_mode,
        build_profile=bp_str,
        pool_mode=pool_mode,
    ) as env:
        roster = env.roster
        n = len(roster)
        cfg = dict(model.config)
        env_dims = env.dims
        env_info = env.info
        env_hdim = int(env_dims.get("history", cfg.get("history_dim", 20)))
        env_m_vocab = int(env_info.get("monster_vocab_size", cfg.get("monster_vocab_size", n + 1)))
        env_mv_vocab = int(env_info.get("move_vocab_size", cfg.get("move_vocab_size", 256)))
        vocab_changed = (
            cfg.get("monster_vocab_size") != env_m_vocab
            or cfg.get("move_vocab_size") != env_mv_vocab
            or ck_meta.get("monster_vocab") != env_info.get("monster_vocab")
            or ck_meta.get("move_vocab") != env_info.get("move_vocab")
        )
        dims_changed = (
            cfg.get("global_dim") != env_dims["global"]
            or cfg.get("fighter_dim") != env_dims["fighter"]
            or cfg.get("action_dim") != env_dims["action"]
            or (cfg.get("use_history", False) and cfg.get("history_dim") != env_hdim)
        )
        if vocab_changed or dims_changed:
            cfg["global_dim"] = env_dims["global"]
            cfg["fighter_dim"] = env_dims["fighter"]
            cfg["action_dim"] = env_dims["action"]
            if cfg.get("use_history", False):
                cfg["history_dim"] = env_hdim
            cfg["monster_vocab_size"] = env_m_vocab
            cfg["move_vocab_size"] = env_mv_vocab
            compat = SeerEntityTransformer(**cfg).to(device)
            # Zero unseen vocab rows (matching padding_idx=0 UNK) so newly added pets/moves
            # generalize cleanly via continuous fighter/action features without random emb noise.
            with torch.no_grad():
                compat.monster_emb.weight.zero_()
                compat.move_emb.weight.zero_()
            adapted = load_state_dict_compat(compat, model.state_dict(), src_meta=ck_meta, dst_meta=env_info)
            compat.eval()
            model = compat
            if verbose:
                print(
                    f"[bp-matrix] Adapted checkpoint ({len(ck_meta.get('roster', []))}p -> {n}p): "
                    f"{', '.join(adapted)}",
                    flush=True,
                )

        rng = np.random.default_rng(base_seed)
        matchups: list[tuple[list[int], list[int]]] = []
        for _ in range(num_games):
            ta = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
            tb = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
            rng.shuffle(ta)
            rng.shuffle(tb)
            matchups.append((ta, tb))

        if verbose:
            print(
                f"[bp-matrix] rule={rule_mode} roster={n} games={num_games} "
                f"workers={workers}x{envs_per_worker} device={device} "
                f"obs={obs_mode} build={build_mode} ckpt={Path(checkpoint).name}",
                flush=True,
            )

        # Run in chunks if verbose so progress is visible
        outcomes: list[str] = []
        chunk_size = max(env.num_envs, 256) if verbose else len(matchups)
        for start in range(0, len(matchups), chunk_size):
            end = min(len(matchups), start + chunk_size)
            chunk_out, _, _ = simulate_matchups(
                env, matchups[start:end], model, device, base_seed=base_seed + start
            )
            outcomes.extend(chunk_out)
            if verbose:
                el = time.perf_counter() - t0
                rate = end / max(el, 1e-6)
                eta = (len(matchups) - end) / max(rate, 1e-6)
                print(
                    f"[bp-matrix] {rule_mode}: {end}/{len(matchups)} games "
                    f"({el:.1f}s elapsed, {rate:.1f} g/s, ETA {eta:.1f}s)",
                    flush=True,
                )

        # Accumulate cross-team pair outcomes (excluding mirrored monsters present on both sides)
        wins = np.zeros((n, n), dtype=np.float64)
        counts = np.zeros((n, n), dtype=np.float64)
        mon_wins = np.zeros(n, dtype=np.float64)
        mon_games = np.zeros(n, dtype=np.float64)
        for (ta, tb), out in zip(matchups, outcomes):
            sc = 1.0 if out == "A" else (0.0 if out == "B" else 0.5)
            sa, sb = set(ta), set(tb)
            only_a = sa - sb
            only_b = sb - sa
            for a in only_a:
                mon_wins[a] += sc
                mon_games[a] += 1.0
            for b in only_b:
                mon_wins[b] += 1.0 - sc
                mon_games[b] += 1.0
            for a in only_a:
                for b in only_b:
                    wins[a, b] += sc
                    counts[a, b] += 1.0
                    wins[b, a] += 1.0 - sc
                    counts[b, a] += 1.0

        base = np.full((n, n), 0.5, dtype=np.float64) if prior_matrix is None else np.asarray(prior_matrix, dtype=np.float64)
        M = (wins + prior_strength * base) / (counts + prior_strength)
        M = 0.5 * (M + (1.0 - M.T))
        np.fill_diagonal(M, 0.5)

        legal_mask = np.array(
            [not (rule_mode == "sports" and r.get("limit") == "ban") for r in roster],
            dtype=bool,
        )
        legal_idx = np.flatnonzero(legal_mask)
        pair_counts = [
            counts[i, j]
            for idx_a, i in enumerate(legal_idx)
            for j in legal_idx[idx_a + 1 :]
        ]
        mon_wr = [
            round(float(mon_wins[i] / mon_games[i]), 4) if mon_games[i] > 0 else 0.5
            for i in range(n)
        ]

        if save_path is not None:
            save_path = Path(save_path)
            save_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "source": "6v6_rl_selfplay",
                "checkpoint": str(checkpoint),
                "checkpoint_update": ck_meta.get("update"),
                "rule_mode": rule_mode,
                "obs_mode": obs_mode,
                "build_mode": build_mode,
                "build_profile": bp_str,
                "num_games": num_games,
                "prior_strength": prior_strength,
                "elapsed_s": round(time.perf_counter() - t0, 2),
                "legal_count": int(len(legal_idx)),
                "pair_games_mean": round(float(np.mean(pair_counts)), 2) if pair_counts else 0.0,
                "pair_games_min": int(min(pair_counts)) if pair_counts else 0,
                "monster_games": [int(x) for x in mon_games],
                "monster_win_rates": mon_wr,
                "monster_ids": [int(r["id"]) for r in roster],
                "monster_names": [r["name"] for r in roster],
                "matrix": np.round(M, 4).tolist(),
            }
            save_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

        return roster, M


# ---------------------------------------------------------------------------
# Live Peak 6v6 / 3v3 BP Advisor (Hybrid RL 6v6 Matrix + 7-day Ladder Priors)
# ---------------------------------------------------------------------------

LEAD_REASON_BY_ID: dict[int, str] = {
    3788: "首发封切",
    4950: "帝皇之钺",
    4186: "高盾压场",
    4766: "血之道挡伤",
    3311: "万金油",
    4800: "登场武诛",
    4126: "极速血契",
    4971: "登场消强",
    13311: "穿免起手",
    4000: "中后盘(3/4号位)",
    4946: "残局收割",
}

LIVE_MATRIX_CANDIDATES_SPORTS: tuple[Path, ...] = (
    Path(__file__).resolve().parent / "checkpoints_v6_67p" / "sports" / "matchup_67p_sports.json",
    Path(__file__).resolve().parent / "checkpoints_37p_6v6_v4_h6" / "matchup_37p_upd950.json",
    Path(__file__).resolve().parent / "checkpoints_30p_6v6_sports" / "matchup_30p_rl6v6.json",
    Path(__file__).resolve().parent / "checkpoints" / "matchup_20p_rl6v6.json",
    DEFAULT_MATRIX_PATH,
)

LIVE_MATRIX_CANDIDATES_WILD: tuple[Path, ...] = (
    Path(__file__).resolve().parent / "checkpoints_v6_67p" / "wild" / "matchup_67p_wild.json",
    Path(__file__).resolve().parent / "checkpoints_v6_67p" / "sports" / "matchup_67p_sports.json",
    Path(__file__).resolve().parent / "checkpoints_37p_6v6_v4_h6" / "matchup_37p_upd950.json",
    Path(__file__).resolve().parent / "checkpoints_30p_6v6_sports" / "matchup_30p_rl6v6.json",
    Path(__file__).resolve().parent / "checkpoints" / "matchup_20p_rl6v6.json",
    DEFAULT_MATRIX_PATH,
)

LIVE_MATRIX_CANDIDATES: tuple[Path, ...] = LIVE_MATRIX_CANDIDATES_SPORTS


def resolve_default_matchup_matrix(rule_mode: str = "sports") -> Path | None:
    cands = LIVE_MATRIX_CANDIDATES_WILD if str(rule_mode).strip().lower() == "wild" else LIVE_MATRIX_CANDIDATES_SPORTS
    for cand in cands:
        if cand.exists():
            return cand
    return None


_SHORT_NAME_ALIASES: dict[str, str] = {
    "灭战神决·盖亚": "灭战盖亚",
    "不灭战魂·盖亚": "不灭盖亚",
    "圣甲·盖亚": "圣甲盖亚",
    "万霆神律·雷伊": "万霆雷伊",
    "镇世·乔特鲁德": "镇世乔特",
    "星辰万象·天启星魂": "天启星魂",
    "战之狂热·英卡洛斯": "战英卡",
    "不灭地威·萨瑞卡": "萨瑞卡",
    "混沌地王莱茵哈特": "混沌地王",
    "极渊DS-001": "极渊DS",
    "圣光灵神SP": "圣灵SP",
    "上古魔尊·库贝萨": "库贝萨",
    "星光·艾欧丽娅": "艾欧丽娅",
    "神觉·米斯蒂克": "米斯蒂克",
    "湮灭之主·咤克斯": "咤克斯",
    "魂帝·天循道": "天循道",
    "圣光格劳瑞": "圣格劳瑞",
}


def _short_pet_name(name: str, max_len: int = 6) -> str:
    if not name:
        return "?"
    if name in _SHORT_NAME_ALIASES:
        return _SHORT_NAME_ALIASES[name]
    if len(name) <= max_len:
        return name
    if "·" in name:
        head, tail = name.split("·", 1)
        if len(tail) <= 2 and len(head) >= 2:
            return (head[:2] + tail)[:max_len]
        if 3 <= len(tail) <= max_len:
            return tail
    return name[:max_len]


def _load_meta_by_id(rule_mode: str = "sports") -> dict[int, dict]:
    """Load 7-day Peak ladder BP stats keyed by monster ID (sports primary, wild fallback)."""
    order = (WILD_BP_PATH, SPORTS_BP_PATH) if rule_mode == "wild" else (SPORTS_BP_PATH, WILD_BP_PATH)
    by_id: dict[int, dict] = {}
    for p in order:
        if not p.exists():
            continue
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        for m in raw.get("monsters", []):
            mid = int(m["id"])
            if mid not in by_id:
                by_id[mid] = m
    return by_id


def _ordered_with_forced_lead(
    team: Sequence[int],
    opp_team: Sequence[int],
    model: MatchupModel,
    forced_lead: int | None = None,
) -> list[int]:
    """Order team slots (1..K号位), honoring a locked lead and middle-slot specialists (e.g. 薇尔诗)."""
    team_list = [int(x) for x in team]
    if forced_lead is None or forced_lead not in team_list:
        return model.order_team_slots(team_list, opp_team)
    k = len(team_list)
    rest = [m for m in team_list if m != forced_lead]
    if k <= 2:
        return [forced_lead] + rest
    mid_special = [m for m in rest if int(model.roster[m]["id"]) in MIDDLE_SLOT_IDS]
    mid_normal = [m for m in rest if m not in mid_special]
    if not mid_special:
        return [forced_lead] + rest
    n_rest = len(rest)
    slots: list[int | None] = [None] * n_rest
    center_full = (k - 1) / 2.0
    center_order = sorted(range(n_rest), key=lambda pos: (abs((pos + 1) - center_full), pos))
    for m, pos in zip(mid_special, center_order):
        slots[pos] = m
    it_norm = iter(mid_normal)
    for pos in range(n_rest):
        if slots[pos] is None:
            slots[pos] = next(it_norm)
    return [forced_lead] + [int(x) for x in slots if x is not None]


def solve_pick_k(
    rem_a: Sequence[int],
    rem_b: Sequence[int],
    model: MatchupModel,
    k_a: int = 6,
    k_b: int = 6,
    forced_a: Sequence[int] | None = None,
    nash_iters: int = 120,
) -> Pick6Result:
    """Generalized exact simultaneous Pick-K zero-sum solver (supports 6v6, 3v3, and locked starter)."""
    arr_a = [int(x) for x in rem_a]
    arr_b = [int(x) for x in rem_b]
    ka = max(1, min(int(k_a), len(arr_a)))
    kb = max(1, min(int(k_b), len(arr_b)))

    forced_set = [int(x) for x in (forced_a or ()) if int(x) in arr_a]
    if forced_set:
        free_a = [x for x in arr_a if x not in forced_set]
        need = max(0, ka - len(forced_set))
        combos_a = [tuple(forced_set) + c for c in itertools.combinations(free_a, need)]
        teams_a = np.asarray(combos_a, dtype=np.int32)
    else:
        teams_a = np.asarray(list(itertools.combinations(arr_a, ka)), dtype=np.int32)
    teams_b = np.asarray(list(itertools.combinations(arr_b, kb)), dtype=np.int32)

    teams_a = _filter_legal_team_combos(teams_a, model.roster)
    teams_b = _filter_legal_team_combos(teams_b, model.roster)

    P = model.eval_pick_matrix(teams_a, teams_b)
    val, mix_a, mix_b = solve_zero_sum_nash(P, iters=nash_iters)

    ev_a = P @ mix_b
    ev_b = (1.0 - P).T @ mix_a

    order_a = np.argsort(-mix_a - 1e-4 * (1.0 - ev_a))
    order_b = np.argsort(-mix_b - 1e-4 * (1.0 - ev_b))

    top_a = [(teams_a[i].tolist(), float(mix_a[i]), float(ev_a[i])) for i in order_a[:5]]
    top_b = [(teams_b[j].tolist(), float(mix_b[j]), float(ev_b[j])) for j in order_b[:5]]

    freq_a = {int(m): 0.0 for m in arr_a}
    for i, prob in enumerate(mix_a):
        if prob > 1e-6:
            for m in teams_a[i]:
                freq_a[int(m)] += float(prob)
    freq_b = {int(m): 0.0 for m in arr_b}
    for j, prob in enumerate(mix_b):
        if prob > 1e-6:
            for m in teams_b[j]:
                freq_b[int(m)] += float(prob)

    forced_lead = forced_set[0] if forced_set else None
    ordered_a = _ordered_with_forced_lead(top_a[0][0], top_b[0][0], model, forced_lead=forced_lead)
    ordered_b = model.order_team_slots(top_b[0][0], top_a[0][0])

    return Pick6Result(
        nash_win_prob=val,
        top_picks_a=top_a,
        top_picks_b=top_b,
        pick_freq_a=freq_a,
        pick_freq_b=freq_b,
        best_lead_a=ordered_a[0],
        best_lead_b=ordered_b[0],
        ordered_team_a=ordered_a,
        ordered_team_b=ordered_b,
    )


def _rank_candidate_bans_k(
    my_bag: Sequence[int],
    opp_bag: Sequence[int],
    model: MatchupModel,
    ban_count: int = 3,
    top_k: int = 16,
    threat_bonus: dict[int, float] | None = None,
) -> list[tuple[int, ...]]:
    """Select top-K highest-impact Ban-K subsets from opponent's bag."""
    my_arr = np.asarray(my_bag, dtype=np.int32)
    opp_arr = np.asarray(opp_bag, dtype=np.int32)
    k = max(0, min(int(ban_count), max(0, len(opp_arr) - 1)))
    if k == 0:
        return [()]

    sub = model.M[np.ix_(opp_arr, my_arr)]  # (len_opp, len_my)
    mean_threat = sub.mean(axis=1)
    best_my_answer = (1.0 - sub).max(axis=1)
    unanswered = 1.0 - best_my_answer
    bonus = np.array([(threat_bonus or {}).get(int(m), 0.0) for m in opp_arr], dtype=np.float64)
    mon_threat = 0.50 * mean_threat + 0.35 * unanswered + 0.15 * model.strength[opp_arr] + bonus

    combos = np.asarray(list(itertools.combinations(range(len(opp_arr)), k)), dtype=np.int32)
    if top_k >= len(combos):
        return [tuple(opp_arr[c].tolist()) for c in combos]
    triple_scores = mon_threat[combos].sum(axis=1)
    top_idx = np.argsort(-triple_scores)[:top_k]
    return [tuple(opp_arr[combos[i]].tolist()) for i in top_idx]


def _top_pick_k_candidates(
    rem_self: Sequence[int],
    rem_opp: Sequence[int],
    model: MatchupModel,
    pick_count: int,
    top_k: int,
) -> np.ndarray:
    arr = np.asarray(rem_self, dtype=np.int32)
    k = max(1, min(int(pick_count), len(arr)))
    all_picks = _filter_legal_team_combos(
        np.asarray(list(itertools.combinations(arr.tolist(), k)), dtype=np.int32),
        model.roster,
    )
    if top_k >= len(all_picks):
        return all_picks
    opp_arr = np.asarray(rem_opp, dtype=np.int32)
    sub = model.M[np.ix_(arr, opp_arr)]
    mon_val = 0.65 * sub.mean(axis=1) + 0.35 * sub.max(axis=1)
    val_by_id = {int(m): float(v) for m, v in zip(arr.tolist(), mon_val.tolist())}
    pick_scores = np.array([sum(val_by_id[int(m)] for m in row) for row in all_picks], dtype=np.float64)
    idx = np.argpartition(-pick_scores, top_k)[:top_k]
    return all_picks[idx]


class LiveBPAdvisor:
    """Real-time Peak 6v6/3v3 Ban/Starter/Lineup advisor for `overlay_advisor.py`.

    Combines the empirical 37-pet RL 6v6 matchup matrix (`matchup_37p_upd950.json`)
    with 146-pet 7-day Peak ladder BP statistics (`docs/meta-bp-7d.json`) so live
    bags containing OOV monsters are still evaluated cleanly in <30ms.
    """

    PURE_V9_SPORTS_BP_NET_PATH = (
        Path(__file__).resolve().parent
        / "checkpoints_v9_zero"
        / "bp_net_v9_allcore_17p0m_res_sports_6v6.pt"
    )

    def __init__(
        self,
        matrix_path: str | Path | None = None,
        rule_mode: str = "sports",
        prior_blend: float = 0.25,
        bp_net_path: str | Path | None = None,
        use_bp_net: bool = True,
        battle_engine: Any = None,
        lead_mode: str = "1ply",
        lead_worlds: int = 2,
        lead_top_k: int = 3,
        verify_pick_teams: bool = True,
        pick_verify_top_a: int = 4,
        pick_verify_top_b: int = 3,
        pick_verify_blend: float = 0.0,
        lead_mcts_refine_k: int = 3,
        lead_mcts_sims: int = 96,
        lead_mcts_depth: int = 4,
        lead_mcts_world_pairs: int = 1,
        lead_mcts_budget_ms: float = 5500.0,
    ):
        self.rule_mode = "wild" if str(rule_mode).lower() == "wild" else "sports"
        self.prior_blend = float(prior_blend)
        self._explicit_matrix_path: Path | None = Path(matrix_path) if matrix_path else None
        self.matrix_path: Path | None = None
        self.base_id_to_idx: dict[int, int] = {}
        self.base_model: MatchupModel | None = None
        self.base_roster_size: int = 0
        self.meta_by_id: dict[int, dict] = {}
        self._raw_mids: list[int] = []
        self._raw_mnames: list[str] = []
        self._raw_matrix: np.ndarray | None = None
        self._matrix_cache: dict[str, tuple[list[int], list[str], np.ndarray]] = {}
        self._rule_cache: dict[str, tuple[Path | None, dict[int, dict], MatchupModel | None, dict[int, int], int]] = {}
        self._use_bp_net: bool = bool(use_bp_net)
        self._explicit_bp_net_path: Path | None = Path(bp_net_path) if bp_net_path else None
        self._bp_net_cache: dict[str, Any] = {}
        self._battle_engine: Any = None
        self.bp_net: Any = None
        self.bp_net_path: Path | None = None
        self.lead_evaluator: Any = None
        self._lead_mode = str(lead_mode or "1ply").strip().lower()
        self._lead_worlds = max(1, int(lead_worlds))
        self._lead_top_k = max(1, min(6, int(lead_top_k)))
        self.verify_pick_teams = bool(verify_pick_teams)
        self.pick_verify_top_a = max(2, min(5, int(pick_verify_top_a)))
        self.pick_verify_top_b = max(1, min(5, int(pick_verify_top_b)))
        self.pick_verify_blend = float(np.clip(pick_verify_blend, 0.0, 1.0))
        self._lead_mcts_refine_k = max(2, min(6, int(lead_mcts_refine_k)))
        self._lead_mcts_sims = max(16, min(512, int(lead_mcts_sims)))
        self._lead_mcts_depth = max(2, min(6, int(lead_mcts_depth)))
        self._lead_mcts_world_pairs = max(1, min(3, int(lead_mcts_world_pairs)))
        self._lead_mcts_budget_ms = max(500.0, float(lead_mcts_budget_ms))
        if battle_engine is not None:
            self.attach_battle_engine(battle_engine)

        self.set_rule_mode(self.rule_mode)

    def _engine_uses_pure_obs_for_mode(self, mode: str) -> bool:
        eng = self._battle_engine
        if eng is None:
            return False
        models = getattr(eng, "_models", None)
        if isinstance(models, dict) and mode in models:
            try:
                meta = models[mode][1]
                if isinstance(meta, dict) and str(meta.get("obs_style") or "").lower() == "pure":
                    return True
            except Exception:
                pass
        if getattr(eng, "active_rule_mode", None) == mode:
            if str(getattr(eng, "active_obs_style", "") or "").lower() == "pure":
                return True
        return False

    def _refresh_bp_net(self) -> None:
        if not self._use_bp_net:
            self.bp_net = None
            self.bp_net_path = None
            return
        target_path: Path | None
        if self._explicit_bp_net_path is not None:
            target_path = self._explicit_bp_net_path
        elif self.rule_mode == "sports" and self._engine_uses_pure_obs_for_mode("sports") and self.PURE_V9_SPORTS_BP_NET_PATH.exists():
            target_path = self.PURE_V9_SPORTS_BP_NET_PATH
        else:
            target_path = None
        cache_key = str(target_path.resolve()) if target_path is not None else "__default__"
        if cache_key not in self._bp_net_cache:
            try:
                from bp_net import load_default_bp_net

                self._bp_net_cache[cache_key] = load_default_bp_net(target_path)
            except Exception:
                self._bp_net_cache[cache_key] = None
        self.bp_net = self._bp_net_cache[cache_key]
        self.bp_net_path = self.bp_net.ckpt_path if self.bp_net is not None else None

    def attach_battle_engine(self, battle_engine: Any) -> bool:
        """Attach a live `LiveAdvisorEngine` to power Battle-Model Pick-6 verify & Lead Nash selection."""
        self._battle_engine = battle_engine
        if battle_engine is None:
            self.lead_evaluator = None
            self._refresh_bp_net()
            return False
        try:
            from lead_selector import BattleModelLeadEvaluator

            self.lead_evaluator = BattleModelLeadEvaluator(
                engine=battle_engine,
                mode=self._lead_mode,
                obs_mode="live",
                num_worlds=self._lead_worlds,
                top_k=self._lead_top_k,
                mcts_refine_k=self._lead_mcts_refine_k,
                mcts_sims=self._lead_mcts_sims,
                mcts_depth=self._lead_mcts_depth,
                mcts_world_pairs=self._lead_mcts_world_pairs,
                mcts_budget_ms=self._lead_mcts_budget_ms,
            )
            self._refresh_bp_net()
            return True
        except Exception:
            self.lead_evaluator = None
            self._refresh_bp_net()
            return False

    def _load_raw_matrix(self, path: Path | None) -> tuple[list[int], list[str], np.ndarray | None]:
        if path is None or not path.exists():
            return [], [], None
        key = str(path.resolve())
        cached = self._matrix_cache.get(key)
        if cached is not None:
            return cached
        raw = json.loads(path.read_text(encoding="utf-8"))
        mids = [int(x) for x in raw["monster_ids"]]
        mnames = raw.get("monster_names") or [str(x) for x in mids]
        mat = np.asarray(raw["matrix"], dtype=np.float64)
        self._matrix_cache[key] = (mids, mnames, mat)
        return mids, mnames, mat

    def set_rule_mode(self, rule_mode: str) -> str:
        """Silently switch active ladder BP priors & mode-specific matchup matrix (`sports` vs `wild`)."""
        norm = "wild" if str(rule_mode).strip().lower() == "wild" else "sports"
        cached = self._rule_cache.get(norm)
        if cached is None:
            resolved = self._explicit_matrix_path if self._explicit_matrix_path is not None else resolve_default_matchup_matrix(norm)
            mids, mnames, mat = self._load_raw_matrix(resolved)
            meta_by_id = _load_meta_by_id(norm)
            base_model: MatchupModel | None = None
            id_to_idx: dict[int, int] = {}
            if mat is not None and mids:
                id_to_idx = {mid: i for i, mid in enumerate(mids)}
                base_roster = [
                    {
                        "id": mid,
                        "name": nm,
                        "limit": (meta_by_id.get(mid) or {}).get("limit"),
                    }
                    for mid, nm in zip(mids, mnames)
                ]
                priors = load_meta_bp_priors(base_roster, rule_mode=norm)
                base_model = MatchupModel(
                    roster=base_roster,
                    matrix=mat,
                    bp_priors=priors,
                    prior_blend=self.prior_blend,
                )
            cached = (resolved, meta_by_id, base_model, id_to_idx, len(mids))
            self._rule_cache[norm] = cached
        self.rule_mode = norm
        self.matrix_path, self.meta_by_id, self.base_model, self.base_id_to_idx, self.base_roster_size = cached
        if self.matrix_path is not None:
            self._raw_mids, self._raw_mnames, self._raw_matrix = self._load_raw_matrix(self.matrix_path)
        else:
            self._raw_mids, self._raw_mnames, self._raw_matrix = [], [], None
        self._refresh_bp_net()
        return norm

    def _oov_strength_and_bonus(self, pet_id: int) -> tuple[float, float, str]:
        """Return (strength in [0.36, 0.72], ban_threat_bonus, source_tag) for an OOV monster."""
        m = self.meta_by_id.get(int(pet_id))
        if m:
            wr = float(m.get("winRate", 50.0)) / 100.0
            picks = int(m.get("picks", 0))
            bans = int(m.get("bans", 0))
            ban_share = bans / max(1, picks + bans)
            lim = m.get("limit")
            lim_bonus = 0.030 if lim == "限2" else (0.015 if lim == "限3" else 0.0)
            strength = float(np.clip(0.50 + 0.85 * (wr - 0.50) + 0.08 * (ban_share - 0.25) + lim_bonus, 0.36, 0.72))
            # OOV simulator-blindness risk bonus: high-WR unmodeled pets are extra dangerous in live MCTS
            oov_risk = 0.04 if wr >= 0.48 else (0.02 if wr >= 0.44 else 0.0)
            threat_bonus = float(np.clip(oov_risk + 0.06 * max(0.0, ban_share - 0.35) + 0.5 * lim_bonus, 0.0, 0.12))
            return strength, threat_bonus, "meta7d"
        return 0.44, 0.02, "unknown"

    def _build_dynamic_model(
        self,
        my_pets: list[dict[str, Any]],
        opp_pets: list[dict[str, Any]],
    ) -> tuple[MatchupModel, list[int], list[int], dict[int, dict[str, Any]], dict[int, float]]:
        """Build a live MatchupModel over the exact instances in `my_pets` + `opp_pets`.

        Each bag slot gets its own distinct index so even duplicate species (same pet_id,
        different catch_time) are tracked accurately by catch_time.
        """
        roster: list[dict[str, Any]] = []
        meta_map: dict[int, dict[str, Any]] = {}
        strengths: list[float] = []
        threat_bonus: dict[int, float] = {}

        def add_pet(p: dict[str, Any], side: str) -> int:
            idx = len(roster)
            pid = int(p.get("pet_id") or 0)
            ct = int(p.get("catch_time") or (idx + 1))
            m_info = self.meta_by_id.get(pid) or {}
            name = str(p.get("name") or m_info.get("name") or f"#{pid}")
            base_idx = self.base_id_to_idx.get(pid)
            if base_idx is not None and self.base_model is not None:
                st = float(self.base_model.strength[base_idx])
                src = "rl_matrix"
                # Subtle extra ban priority for heavily banned ladder monsters (e.g. 限2)
                picks = int(m_info.get("picks", 0))
                bans = int(m_info.get("bans", 0))
                ban_share = bans / max(1, picks + bans)
                tb = float(np.clip(0.03 * max(0.0, ban_share - 0.50), 0.0, 0.03))
            else:
                st, tb, src = self._oov_strength_and_bonus(pid)

            roster.append({
                "id": pid,
                "name": name,
                "limit": m_info.get("limit"),
                "catch_time": ct,
                "slot": int(p.get("slot") or (idx + 1)),
                "bag": str(p.get("bag") or ""),
                "source": src,
            })
            meta_map[idx] = {
                "idx": idx,
                "side": side,
                "pet_id": pid,
                "catch_time": ct,
                "name": name,
                "short": _short_pet_name(name),
                "slot": int(p.get("slot") or 0),
                "bag": str(p.get("bag") or ""),
                "limit": m_info.get("limit"),
                "source": src,
                "meta_wr": float(m_info["winRate"]) if "winRate" in m_info else None,
                "lead_reason": LEAD_REASON_BY_ID.get(pid, ""),
            }
            strengths.append(st)
            if tb > 0:
                threat_bonus[idx] = tb
            return idx

        my_indices = [add_pet(p, "self") for p in my_pets]
        opp_indices = [add_pet(p, "enemy") for p in opp_pets]
        n = len(roster)
        M = np.full((n, n), 0.5, dtype=np.float64)
        for i in range(n):
            pi = roster[i]["id"]
            bi = self.base_id_to_idx.get(pi)
            for j in range(i + 1, n):
                pj = roster[j]["id"]
                bj = self.base_id_to_idx.get(pj)
                if bi is not None and bj is not None and self.base_model is not None:
                    v = float(self.base_model.M[bi, bj])
                else:
                    v = float(np.clip(0.50 + 0.90 * (strengths[i] - strengths[j]), 0.12, 0.88))
                M[i, j] = v
                M[j, i] = 1.0 - v

        if self.bp_net is not None:
            dyn_model: MatchupModel = NeuralMatchupModel(
                roster=roster,
                matrix=M,
                bp_net=self.bp_net,
                meta_by_id=self.meta_by_id,
                rule_mode=self.rule_mode,
                bp_priors=None,
                prior_blend=0.0,
            )
        else:
            dyn_model = MatchupModel(roster=roster, matrix=M, bp_priors=None, prior_blend=0.0)
        return dyn_model, my_indices, opp_indices, meta_map, threat_bonus

    def _pet_entry(self, idx: int, meta_map: dict[int, dict[str, Any]], extra: dict[str, Any] | None = None) -> dict[str, Any]:
        d = dict(meta_map[idx])
        if extra:
            d.update(extra)
        return d

    def advise(self, bp_snap: dict[str, Any]) -> dict[str, Any]:
        """Compute stage-aware Ban / Starter / Lineup recommendations for a live `bp_snapshot`."""
        t0 = time.perf_counter()
        snap_rule = str(bp_snap.get("rule_mode") or "").strip().lower()
        if snap_rule in ("sports", "wild") and snap_rule != self.rule_mode:
            self.set_rule_mode(snap_rule)
        phase = str(bp_snap.get("phase") or "idle")
        fmt_name = str(bp_snap.get("format_name") or ("3v3" if bp_snap.get("format") == 1 else "6v6"))
        ban_count = int(bp_snap.get("ban_count") or (2 if fmt_name == "3v3" else 3))
        pick_count = int(bp_snap.get("pick_count") or (3 if fmt_name == "3v3" else 6))

        my_pets = list(bp_snap.get("my_bag") or [])
        opp_pets = list(bp_snap.get("opponent_pool") or [])
        my_bans_ct = [int(x) for x in (bp_snap.get("my_bans") or []) if int(x)]
        opp_bans_ct = [int(x) for x in (bp_snap.get("opp_bans") or []) if int(x)]
        my_starter_ct = int(bp_snap.get("my_starter") or 0)
        my_lineup_ct = [int(x) for x in (bp_snap.get("my_lineup") or []) if int(x)]

        base_out: dict[str, Any] = {
            "session_id": int(bp_snap.get("session_id") or 0),
            "phase": phase,
            "format_name": fmt_name,
            "rule_mode": self.rule_mode,
            "ban_count": ban_count,
            "pick_count": pick_count,
            "rival_user_id": int(bp_snap.get("rival_user_id") or 0),
            "ready": False,
            "bp_model": "bp_net_6v6" if self.bp_net is not None else "legacy_matrix",
            "bp_net_name": (self.bp_net.ckpt_path.stem if self.bp_net is not None else ""),
            "pick_verified": False,
            "pick_verify_ms": 0.0,
            "lead_model": "legacy_matrix",
            "lead_elapsed_ms": 0.0,
            "lead_mcts_refined_pairs": 0,
            "nash_win_prob": None,
            "oov_counts": {"self_meta": 0, "self_unknown": 0, "opp_meta": 0, "opp_unknown": 0},
            "base_roster_size": self.base_roster_size,
            "my_bag_count": len(my_pets),
            "opp_pool_count": len(opp_pets),
            "recommended_bans": [],
            "alt_ban_combos": [],
            "opp_ban_risk": [],
            "actual_my_bans": [],
            "actual_opp_bans": [],
            "recommended_starters": [],
            "recommended_lineup": [],
            "recommended_backups": [],
            "bench_drop": [],
            "locked_starter": None,
            "opp_likely_lead": None,
            "opp_likely_team": [],
            "opp_pool_summary": [],
            "positional_tip": "",
            "elapsed_ms": 0.0,
        }

        if not opp_pets or not my_pets:
            base_out["elapsed_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            return base_out

        dyn_model, my_indices, opp_indices, meta_map, threat_bonus = self._build_dynamic_model(my_pets, opp_pets)
        my_ct_to_idx = {meta_map[i]["catch_time"]: i for i in my_indices}
        opp_ct_to_idx = {meta_map[i]["catch_time"]: i for i in opp_indices}

        # OOV accounting for transparent HUD badge
        base_out["oov_counts"] = {
            "self_meta": sum(1 for i in my_indices if meta_map[i]["source"] == "meta7d"),
            "self_unknown": sum(1 for i in my_indices if meta_map[i]["source"] == "unknown"),
            "opp_meta": sum(1 for i in opp_indices if meta_map[i]["source"] == "meta7d"),
            "opp_unknown": sum(1 for i in opp_indices if meta_map[i]["source"] == "unknown"),
        }

        actual_my_bans_idx = [opp_ct_to_idx[ct] for ct in my_bans_ct if ct in opp_ct_to_idx]
        actual_opp_bans_idx = [my_ct_to_idx[ct] for ct in opp_bans_ct if ct in my_ct_to_idx]
        base_out["actual_my_bans"] = [self._pet_entry(i, meta_map) for i in actual_my_bans_idx]
        base_out["actual_opp_bans"] = [self._pet_entry(i, meta_map) for i in actual_opp_bans_idx]

        my_rem = [i for i in my_indices if i not in set(actual_opp_bans_idx)]
        opp_rem = [i for i in opp_indices if i not in set(actual_my_bans_idx)]

        # Opponent threat ranking (always useful in intel strip)
        sub_opp = dyn_model.M[np.ix_(opp_indices, my_indices)]
        opp_threat_scores = (
            0.50 * sub_opp.mean(axis=1)
            + 0.35 * (1.0 - (1.0 - sub_opp).max(axis=1))
            + 0.15 * dyn_model.strength[opp_indices]
            + np.array([threat_bonus.get(i, 0.0) for i in opp_indices])
        )
        banned_opp_set = set(actual_my_bans_idx)
        base_out["opp_pool_summary"] = [
            self._pet_entry(
                idx,
                meta_map,
                {"banned": idx in banned_opp_set, "threat": round(float(opp_threat_scores[pos]), 3)},
            )
            for pos, idx in enumerate(opp_indices)
        ]

        # ---- Stage 1: BAN / WAIT_OPP_BAN ----
        if phase in ("matched", "ban", "wait_opp_ban"):
            bans_by_a = (
                [tuple(actual_my_bans_idx)]
                if (phase == "wait_opp_ban" and len(actual_my_bans_idx) >= ban_count)
                else _rank_candidate_bans_k(my_rem, opp_indices, dyn_model, ban_count=ban_count, top_k=14, threat_bonus=threat_bonus)
            )
            bans_by_b = (
                [tuple(actual_opp_bans_idx)]
                if len(actual_opp_bans_idx) >= ban_count
                else _rank_candidate_bans_k(opp_indices, my_indices, dyn_model, ban_count=ban_count, top_k=14, threat_bonus=threat_bonus)
            )

            rem_b_list = [[m for m in opp_indices if m not in bset] for bset in bans_by_a]
            rem_a_list = [[m for m in my_indices if m not in bset] for bset in bans_by_b]

            pick_top_k = 16 if pick_count >= 6 else 12
            picks_b_tables = [_top_pick_k_candidates(rem, my_indices, dyn_model, pick_count, pick_top_k) for rem in rem_b_list]
            picks_a_tables = [_top_pick_k_candidates(rem, opp_indices, dyn_model, pick_count, pick_top_k) for rem in rem_a_list]

            Ra, Rb = len(bans_by_a), len(bans_by_b)
            payoff = np.zeros((Ra, Rb), dtype=np.float64)
            for i in range(Ra):
                tb = picks_b_tables[i]
                for j in range(Rb):
                    ta = picks_a_tables[j]
                    P_pick = dyn_model.eval_pick_matrix(ta, tb)
                    v_pick, _, _ = solve_zero_sum_nash(P_pick, iters=45)
                    payoff[i, j] = v_pick

            v_bp, mix_a, mix_b = solve_zero_sum_nash(payoff, iters=100)
            ev_a = payoff @ mix_b
            ev_b_for_a = mix_a @ payoff
            order_a = np.argsort(-mix_a - 1e-4 * (1.0 - ev_a))
            order_b = np.argsort(-mix_b - 1e-4 * ev_b_for_a)

            prio_b = {m: 0.0 for m in opp_indices}
            for i, prob in enumerate(mix_a):
                if prob > 1e-6:
                    for m in bans_by_a[i]:
                        prio_b[m] += float(prob)
            risk_a = {m: 0.0 for m in my_indices}
            for j, prob in enumerate(mix_b):
                if prob > 1e-6:
                    for m in bans_by_b[j]:
                        risk_a[m] += float(prob)

            best_ban_a = bans_by_a[int(order_a[0])]
            best_ban_b = bans_by_b[int(order_b[0])]
            base_out["nash_win_prob"] = round(float(v_bp), 4)
            base_out["recommended_bans"] = [
                self._pet_entry(m, meta_map, {"ban_prob": round(prio_b.get(m, 0.0), 3)})
                for m in sorted(best_ban_a, key=lambda x: -prio_b.get(x, 0.0))
            ]
            base_out["alt_ban_combos"] = [
                {
                    "pets": [self._pet_entry(m, meta_map) for m in bans_by_a[int(idx)]],
                    "nash_prob": round(float(mix_a[int(idx)]), 3),
                    "ev_win_prob": round(float(ev_a[int(idx)]), 4),
                }
                for idx in order_a[:3]
            ]
            base_out["opp_ban_risk"] = [
                self._pet_entry(m, meta_map, {"risk_prob": round(risk_a.get(m, 0.0), 3)})
                for m in sorted(best_ban_b, key=lambda x: -risk_a.get(x, 0.0))
            ]

            # Also preview Pick-6 & Starter under the #1 ban pair
            rem_a_best = [m for m in my_indices if m not in set(best_ban_b)]
            rem_b_best = [m for m in opp_indices if m not in set(best_ban_a)]
            pick_res = solve_pick_k(rem_a_best, rem_b_best, dyn_model, k_a=pick_count, k_b=pick_count, nash_iters=100)
            self._attach_pick_details(base_out, pick_res, rem_a_best, dyn_model, meta_map, forced_lead=None)
            base_out["ready"] = True

        # ---- Stage 2: STARTER (both bans settled, choose Lead + plan 6) ----
        elif phase == "starter":
            pick_res = solve_pick_k(my_rem, opp_rem, dyn_model, k_a=pick_count, k_b=pick_count, nash_iters=140)
            base_out["nash_win_prob"] = round(float(pick_res.nash_win_prob), 4)
            self._attach_pick_details(
                base_out, pick_res, my_rem, dyn_model, meta_map, forced_lead=None, use_battle_lead=True
            )
            base_out["ready"] = True

        # ---- Stage 3: LINEUP (user locked starter -> optimize exact 5 backups!) ----
        elif phase == "lineup":
            starter_idx = my_ct_to_idx.get(my_starter_ct)
            forced = [starter_idx] if (starter_idx is not None and starter_idx in my_rem) else None
            pick_res = solve_pick_k(my_rem, opp_rem, dyn_model, k_a=pick_count, k_b=pick_count, forced_a=forced, nash_iters=140)
            base_out["nash_win_prob"] = round(float(pick_res.nash_win_prob), 4)
            if starter_idx is not None:
                base_out["locked_starter"] = self._pet_entry(starter_idx, meta_map)
            self._attach_pick_details(base_out, pick_res, my_rem, dyn_model, meta_map, forced_lead=starter_idx)
            base_out["ready"] = True

        # ---- Stage 4: LOCKED (both starter & backups submitted -> preview enemy team) ----
        elif phase == "locked":
            locked_cts = ([my_starter_ct] if my_starter_ct else []) + list(my_lineup_ct)
            locked_idxs = [my_ct_to_idx[ct] for ct in locked_cts if ct in my_ct_to_idx]
            if locked_idxs:
                opp_pick_res = solve_pick_k(locked_idxs, opp_rem, dyn_model, k_a=len(locked_idxs), k_b=pick_count, nash_iters=100)
                base_out["nash_win_prob"] = round(float(opp_pick_res.nash_win_prob), 4)
                base_out["locked_starter"] = self._pet_entry(locked_idxs[0], meta_map)
                base_out["recommended_lineup"] = [
                    self._pet_entry(m, meta_map, {"lineup_slot": pos + 1})
                    for pos, m in enumerate(locked_idxs)
                ]
                base_out["recommended_backups"] = base_out["recommended_lineup"][1:]
                base_out["opp_likely_lead"] = self._pet_entry(opp_pick_res.best_lead_b, meta_map)
                base_out["opp_likely_team"] = [
                    self._pet_entry(m, meta_map, {"lineup_slot": pos + 1})
                    for pos, m in enumerate(opp_pick_res.ordered_team_b)
                ]
                base_out["ready"] = True

        base_out["elapsed_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
        return base_out

    def _order_team_with_lead(self, team_indices: Sequence[int], lead_idx: int, meta_map: dict[int, dict[str, Any]]) -> list[int]:
        """Place `lead_idx` at slot 0 and keep positional-soul specialists (e.g. 薇尔诗) in middle slots."""
        team = [int(x) for x in team_indices]
        if lead_idx not in team or len(team) <= 1:
            return team
        rest = [m for m in team if m != lead_idx]
        if len(team) == 2:
            return [lead_idx, rest[0]]
        mid_special = [m for m in rest if int(meta_map[m]["pet_id"]) in MIDDLE_SLOT_IDS]
        if not mid_special:
            return [lead_idx] + rest
        mid_normal = [m for m in rest if m not in mid_special]
        n_rest = len(rest)
        slots: list[int | None] = [None] * n_rest
        center_full = (len(team) - 1) / 2.0
        center_order = sorted(range(n_rest), key=lambda pos: (abs((pos + 1) - center_full), pos))
        for m, pos in zip(mid_special, center_order):
            slots[pos] = m
        it_norm = iter(mid_normal)
        for pos in range(n_rest):
            if slots[pos] is None:
                slots[pos] = next(it_norm)
        return [lead_idx] + [int(x) for x in slots if x is not None]

    def _attach_pick_details(
        self,
        out: dict[str, Any],
        pick_res: Pick6Result,
        my_rem: list[int],
        dyn_model: MatchupModel,
        meta_map: dict[int, dict[str, Any]],
        forced_lead: int | None,
        use_battle_lead: bool = False,
    ) -> None:
        ordered_a = list(pick_res.ordered_team_a)
        ordered_b = list(pick_res.ordered_team_b)
        opp_lead_idx = int(pick_res.best_lead_b)

        # Optional Stage-2 Pick-6 Battle-Model Verification over BP-Net's top Nash support teams
        if (
            use_battle_lead
            and forced_lead is None
            and self.verify_pick_teams
            and self.lead_evaluator is not None
            and len(pick_res.top_picks_a) >= 2
            and len(pick_res.top_picks_b) >= 1
        ):
            try:
                cand_a = [list(t) for t, _, _ in pick_res.top_picks_a[: self.pick_verify_top_a]]
                cand_b = [list(t) for t, _, _ in pick_res.top_picks_b[: self.pick_verify_top_b]]
                teams_a_ids = [[int(meta_map[m]["pet_id"]) for m in t] for t in cand_a]
                teams_b_ids = [[int(meta_map[m]["pet_id"]) for m in t] for t in cand_b]
                fb_pick = dyn_model.eval_pick_matrix(
                    np.asarray(cand_a, dtype=np.int32),
                    np.asarray(cand_b, dtype=np.int32),
                )
                pv = self.lead_evaluator.evaluate_pick_teams(
                    teams_a_ids,
                    teams_b_ids,
                    rule_mode=self.rule_mode,
                    fallback_matrix=fb_pick,
                    blend_with_fallback=self.pick_verify_blend,
                )
                ordered_a = list(cand_a[pv.best_idx_a])
                ordered_b = list(cand_b[pv.best_idx_b])
                opp_lead_idx = ordered_b[0]
                out["pick_verified"] = True
                out["pick_verify_ms"] = round(float(pv.elapsed_ms), 2)
                out["nash_win_prob"] = round(float(pv.nash_win_prob), 4)
            except Exception:
                pass

        pre_lead_ordered_a = list(ordered_a)
        lead_res = None
        if (
            use_battle_lead
            and forced_lead is None
            and self.lead_evaluator is not None
            and len(ordered_a) >= 2
            and len(ordered_b) >= 2
        ):
            try:
                team_a_ids = [int(meta_map[m]["pet_id"]) for m in ordered_a]
                team_b_ids = [int(meta_map[m]["pet_id"]) for m in ordered_b]
                fallback_mat = dyn_model.M[np.ix_(ordered_a, ordered_b)]
                lead_res = self.lead_evaluator.evaluate_lead_matrix(
                    team_a_ids,
                    team_b_ids,
                    rule_mode=self.rule_mode,
                    fallback_matrix=fallback_mat,
                )
            except Exception:
                lead_res = None

        if lead_res is not None:
            best_a_idx = pre_lead_ordered_a[lead_res.best_pos]
            ordered_a = self._order_team_with_lead(pre_lead_ordered_a, best_a_idx, meta_map)
            b_order = sorted(
                range(len(ordered_b)),
                key=lambda j: (round(float(lead_res.pi_b[j]), 4), float(-(lead_res.pi_a @ lead_res.payoff_matrix)[j])),
                reverse=True,
            )
            opp_lead_idx = ordered_b[b_order[0]]
            ordered_b = self._order_team_with_lead(ordered_b, opp_lead_idx, meta_map)
            out["lead_model"] = lead_res.method
            out["lead_elapsed_ms"] = round(float(lead_res.elapsed_ms), 2)
            out["lead_mcts_refined_pairs"] = int(lead_res.mcts_refined_pairs)

            starters_out = []
            # Map lead_res positions back to original pre-reordered ordered_a indices
            orig_a = pre_lead_ordered_a
            for pos in lead_res.ranked_positions[:3]:
                idx = orig_a[pos]
                starters_out.append(
                    self._pet_entry(
                        idx,
                        meta_map,
                        {
                            "lead_score": round(float(lead_res.ev_a[pos]), 4),
                            "lead_nash_prob": round(float(lead_res.pi_a[pos]), 3),
                            "avg_matchup": round(float(lead_res.payoff_matrix[pos].mean()), 3),
                            "worst_matchup": round(float(lead_res.worst_a[pos]), 3),
                        },
                    )
                )
            top_ranked_lead = best_a_idx
        else:
            _, ranked_leads = dyn_model.best_lead(ordered_a, ordered_b)
            starters_out = []
            for idx, score in ranked_leads[:3]:
                avg_mu = float(dyn_model.M[idx, ordered_b].mean())
                worst_mu = float(dyn_model.M[idx, ordered_b].min())
                starters_out.append(
                    self._pet_entry(
                        idx,
                        meta_map,
                        {
                            "lead_score": round(float(score), 3),
                            "avg_matchup": round(avg_mu, 3),
                            "worst_matchup": round(worst_mu, 3),
                        },
                    )
                )
            top_ranked_lead = ranked_leads[0][0]

        out["recommended_starters"] = starters_out
        out["recommended_lineup"] = [
            self._pet_entry(
                m,
                meta_map,
                {
                    "lineup_slot": pos + 1,
                    "pick_prob": round(float(pick_res.pick_freq_a.get(m, 0.0)), 3),
                },
            )
            for pos, m in enumerate(ordered_a)
        ]
        out["recommended_backups"] = out["recommended_lineup"][1:]
        picked_set = set(ordered_a)
        out["bench_drop"] = [
            self._pet_entry(m, meta_map, {"pick_prob": round(float(pick_res.pick_freq_a.get(m, 0.0)), 3)})
            for m in my_rem
            if m not in picked_set
        ]
        out["opp_likely_lead"] = self._pet_entry(opp_lead_idx, meta_map)
        out["opp_likely_team"] = [
            self._pet_entry(
                m,
                meta_map,
                {
                    "lineup_slot": pos + 1,
                    "pick_prob": round(float(pick_res.pick_freq_b.get(m, 0.0)), 3),
                },
            )
            for pos, m in enumerate(ordered_b)
        ]

        # Positional tip (e.g. 薇尔诗 -> 3/4号位)
        tips = []
        for pos, m in enumerate(ordered_a):
            if int(meta_map[m]["pet_id"]) in MIDDLE_SLOT_IDS:
                tips.append(f"{meta_map[m]['short']}放{pos + 1}号位")
        if forced_lead is not None and forced_lead != top_ranked_lead:
            tips.append(f"已按所选首发重算最优后备")
        out["positional_tip"] = " · ".join(tips)

