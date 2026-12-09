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
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
SPORTS_BP_PATH = ROOT_DIR / "docs" / "meta-bp-7d.json"
WILD_BP_PATH = ROOT_DIR / "docs" / "meta-bp-wild-7d.json"
DEFAULT_MATRIX_PATH = Path(__file__).resolve().parent / "checkpoints" / "matchup_20p.json"

# Precomputed C(9, 6) = 84 index combinations (reused across every Pick-6 solve)
COMB_9_6 = np.array(list(itertools.combinations(range(9), 6)), dtype=np.int32)  # (84, 6)
COMB_12_3 = np.array(list(itertools.combinations(range(12), 3)), dtype=np.int32)  # (220, 3)

# Known lead-specialist bonuses (subtle tie-breaker / lead affinity in Peak 6v6):
# e.g. 混元天尊 (3788 首发封切), 帝皇之戎 (4950 首发帝皇之钺), 镇世·乔特鲁德 (4186 压场), 灭战神决·盖亚 (4766)
LEAD_AFFINITY_BY_ID: dict[int, float] = {
    3788: 0.035,  # 混元天尊: 首发封切 + 辛护场
    4950: 0.030,  # 帝皇之戎: 首发帝皇之钺 (+100攻 + 副位御解异免控先制+2)
    4186: 0.025,  # 镇世·乔特鲁德: 双龙高盾压场
    4766: 0.020,  # 灭战神决·盖亚: 血之道起手挡伤转邪
    3311: 0.015,  # 圣光灵神: 首发万金油
    4800: 0.015,  # 无极圣武: 登场挂武诛+砥砺/威怯
    4126: 0.015,  # 乌拉诺斯: 极速首发/主切传神王血契
    4971: 0.010,  # 黄月英: 登场消强盾罩异常+封属
    13311: 0.010, # 圣光灵神SP: 首发神魂之器穿免体系
    4000: -0.015, # 薇尔诗: 站位/残局收益更偏中后盘
    4946: -0.010, # 万霆神律·雷伊: 残血觉醒/中后盘收割
}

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
) -> list[int]:
    """Sample a legal bag of `size` unique roster indices weighted by meta popularity."""
    max_l2 = 2 if rule_mode == "sports" else 99
    max_l3 = 3 if rule_mode == "sports" else 99
    n = len(roster)
    w = np.ones(n, dtype=np.float64) if weights is None else np.asarray(weights, dtype=np.float64).copy()
    w = np.maximum(w, 1e-6)

    pool = list(range(n))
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
) -> tuple[list[dict], np.ndarray]:
    """Calibrate an empirical NxN matchup matrix directly from full 6v6 RL self-play battles.

    Captures true 6v6 team-role mechanics (e.g. 无极圣武 team +65 buff, 薇尔诗 positional soul,
    混元天尊 首发封切 & 辛之印记, 蓓丽安特 off-field 星执者) that 1v1 battles cannot observe.
    """
    import torch
    from env import SeerVecEnv
    from model import load_checkpoint
    from recommend_team import simulate_matchups

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, ck_meta = load_checkpoint(str(checkpoint), device)
    if ck_meta.get("team_size") != 6:
        raise ValueError(f"Expected 6v6 checkpoint, got team_size={ck_meta.get('team_size')}")

    with SeerVecEnv(num_workers=workers, envs_per_worker=envs_per_worker, team_size=6, rule_mode=rule_mode) as env:
        roster = env.roster
        n = len(roster)
        if len(ck_meta.get("roster", [])) != n:
            raise ValueError(
                f"Checkpoint roster size ({len(ck_meta.get('roster', []))}) != current READY roster ({n})"
            )

        rng = np.random.default_rng(base_seed)
        matchups: list[tuple[list[int], list[int]]] = []
        for _ in range(num_games):
            ta = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
            tb = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
            rng.shuffle(ta)
            rng.shuffle(tb)
            matchups.append((ta, tb))

        outcomes, _, _ = simulate_matchups(env, matchups, model, device, base_seed=base_seed)

        # Accumulate cross-team pair outcomes (excluding mirrored monsters present on both sides)
        wins = np.zeros((n, n), dtype=np.float64)
        counts = np.zeros((n, n), dtype=np.float64)
        for (ta, tb), out in zip(matchups, outcomes):
            sc = 1.0 if out == "A" else (0.0 if out == "B" else 0.5)
            sa, sb = set(ta), set(tb)
            only_a = sa - sb
            only_b = sb - sa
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

        if save_path is not None:
            save_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "source": "6v6_rl_selfplay",
                "checkpoint": str(checkpoint),
                "rule_mode": rule_mode,
                "num_games": num_games,
                "monster_ids": [int(r["id"]) for r in roster],
                "monster_names": [r["name"] for r in roster],
                "matrix": np.round(M, 4).tolist(),
            }
            save_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

        return roster, M
