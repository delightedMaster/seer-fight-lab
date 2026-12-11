"""Two-Stage Seer Peak 6v6 Meta Analyzer: teacher_d1 Coarse Screening + teacher Fine Ranking.

Pipeline:
  Stage 1 (Coarse Screening — `teacher_d1` vs `teacher_d1`):
    - Large-sample 6v6 legal sports battles (限2<=2, 限3<=3) with uniform exploration over
      Suits x Titles x per-monster Archetypes (攻速/攻体/体速/盾体) x 55%/18% Resistances.
    - Identifies Top-2 candidate archetypes & Top-2 primary resistances per monster,
      preliminary 30-monster win rates, 30x30 matchup matrix, and teammate synergies.

  Stage 2A (Fine Ranking — full `teacher` depth2 vs `teacher` depth2):
    - Focused 6v6 battles restricting each monster to its Stage-1 Top-2 archetypes &
      Top-2 primary resistances (and testing Suits/Titles) with full 2-ply Nash `teacher`.
    - Produces high-precision 30-monster win rates (compared directly against real 7-day
      Seerinfo competitive stats in `docs/meta-bp-7d.json`), final optimal build per monster,
      teammate synergy pairs, and a teacher-calibrated 30x30 6v6 matchup matrix.

  Stage 2B (12-Bag BP Optimization & Full `teacher` Mirrored Verification):
    - Uses the teacher-calibrated 30x30 matchup matrix + `bp_engine.py` Ban3->Pick6 Nash solver
      to optimize legal 12-monster competitive bags (限2<=2, 限3<=3).
    - Verifies the Top recommended 12-bags against a real-meta 12-bag field using full `teacher`
      6v6 mirrored battles equipped with each monster's Stage-2 optimal build.
"""
from __future__ import annotations

import argparse
import json
import math
import queue
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np

from bp_engine import (
    MatchupModel,
    bag_limit_counts,
    fast_bag_bp_score,
    is_legal_bag,
    load_meta_bp_priors,
    sample_legal_bag,
    solve_ban3_pick6,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
WORKER_SCRIPT = Path(__file__).resolve().parent / "teacher-batch-worker.mjs"

SUITS = ["chenxi_zhixing", "yingyi_caijue"]
SUIT_CN = {"chenxi_zhixing": "晨曦之星战甲", "yingyi_caijue": "影翼裁决"}
TITLES = ["shenhua", "xingguang_zhilv", "xingguang_zhujiuzhe"]
TITLE_CN = {"shenhua": "神话", "xingguang_zhilv": "星光之旅", "xingguang_zhujiuzhe": "星光铸就者"}
ARCHETYPES = ["atk_spd", "atk_spd_atk", "atk_hp", "atk_hp_hp", "bulk"]
ARCH_CN = {
    "atk_spd": "攻速三速",
    "atk_spd_atk": "攻速三攻",
    "atk_hp": "攻体三攻",
    "atk_hp_hp": "攻体三体",
    "bulk": "防体三体",
    "hp_spd": "体速流",
    "press_def": "压防攻体流",
    "star_spec_bulk": "特攻三无限盾体",
    "star_phys_bulk": "物攻三无限盾体",
    "star_pure_bulk": "狂妄纯盾体",
    "wuji_twocorner": "无极两角攻体",
    "xuanwu_def": "玄武纯双防三界",
    "gaia4947_atk_hp": "战魂盖亚固执攻体",
    "gaia4947_atk_spd": "战魂盖亚开朗攻速",
    "wuwei_sum": "无为三无限总和流",
    "suojie_atk_bulk": "灵巢保守三鸿盾体",
    "soren_atk_hp": "索伦森专属攻体",
    "moruier_atk_bulk": "草王攻盾三阵",
    "zhaoyun_atk_hp": "赵云固执爆攻体",
    "sate_odd_hp": "萨特奇数体攻体",
    "maluodisi_tree_bulk": "树海三无限盾体",
    "maluodisi_tree_atk": "树海三无限攻体",
    "mixiuli_atk_hp": "米修莉固执攻体",
    "leonida_atk_hp": "古王固执攻体",
    "gelaorui_atk_spd": "雷王开朗攻速",
    "tiantang_wuxian_hp": "天堂三无限攻体",
    "xinghuang_shield_bulk": "星皇盾体三界",
    "gelaonsi_press_hp": "火电压体攻盾",
}
CORE_RES = ["睡眠", "害怕", "疲惫", "麻痹", "冰封", "焚烬"]


def _monster_archetypes(roster_entry: dict) -> list[str]:
    archs = roster_entry.get("archetypes")
    if isinstance(archs, list) and len(archs) > 0:
        return [str(a) for a in archs]
    return list(ARCHETYPES)


def _softmax_weights(scores: np.ndarray, temp: float = 0.06, floor: float = 0.10) -> list[float]:
    s = np.asarray(scores, dtype=np.float64)
    s = (s - np.max(s)) / max(1e-6, temp)
    p = np.exp(s)
    p /= p.sum()
    p = (1.0 - floor) * p + floor / len(p)
    return [round(float(x), 4) for x in p]


def _pearson(x: np.ndarray, y: np.ndarray) -> float:
    if len(x) < 2:
        return 0.0
    xm = x - x.mean()
    ym = y - y.mean()
    denom = float(np.sqrt((xm * xm).sum() * (ym * ym).sum()))
    return float((xm * ym).sum() / denom) if denom > 1e-12 else 0.0


def _rankdata(a: np.ndarray) -> np.ndarray:
    order = np.argsort(a)
    ranks = np.empty(len(a), dtype=np.float64)
    ranks[order] = np.arange(1, len(a) + 1, dtype=np.float64)
    return ranks


def _spearman(x: np.ndarray, y: np.ndarray) -> float:
    return _pearson(_rankdata(x), _rankdata(y))


class TeacherWorkerPool:
    """Dynamic work-stealing pool of persistent Node.js battle workers (zero lockstep idle time)."""

    def __init__(self, num_workers: int = 24, node_bin: str = "node"):
        self.num_workers = num_workers
        self.procs: list[subprocess.Popen[str]] = []
        for _ in range(num_workers):
            p = subprocess.Popen(
                [node_bin, str(WORKER_SCRIPT)],
                cwd=str(ROOT_DIR),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                bufsize=1,
            )
            self.procs.append(p)
        # Fetch roster from worker 0
        self.procs[0].stdin.write(json.dumps({"cmd": "info"}) + "\n")
        self.procs[0].stdin.flush()
        info = json.loads(self.procs[0].stdout.readline())
        if not info.get("ok"):
            raise RuntimeError(f"Worker info failed: {info}")
        self.roster: list[dict] = info["roster"]

    def run_jobs(
        self,
        jobs: list[dict[str, Any]],
        chunk_size: int = 2,
        label: str = "",
    ) -> list[dict[str, Any]]:
        """Dispatch `jobs` dynamically across workers in small chunks and return results aligned by job id."""
        total = len(jobs)
        if total == 0:
            return []
        q: queue.Queue[list[dict[str, Any]] | None] = queue.Queue()
        for i in range(0, total, chunk_size):
            q.put(jobs[i : i + chunk_size])
        for _ in range(self.num_workers):
            q.put(None)

        results: list[dict[str, Any] | None] = [None] * total
        done_cnt = [0]
        lock = threading.Lock()
        errors: list[Exception] = []
        t0 = time.perf_counter()

        def _worker_loop(w_idx: int) -> None:
            proc = self.procs[w_idx]
            assert proc.stdin is not None and proc.stdout is not None
            try:
                while True:
                    chunk = q.get()
                    if chunk is None:
                        return
                    proc.stdin.write(json.dumps({"cmd": "run_batch", "jobs": chunk}) + "\n")
                    proc.stdin.flush()
                    line = proc.stdout.readline()
                    if not line:
                        err_txt = proc.stderr.read() if proc.stderr else ""
                        raise EOFError(f"Worker {w_idx} died: {err_txt}")
                    resp = json.loads(line)
                    if not resp.get("ok"):
                        raise RuntimeError(f"Worker {w_idx} error: {resp.get('error')}")
                    for r in resp["results"]:
                        results[int(r["id"])] = r
                    with lock:
                        done_cnt[0] += len(chunk)
                        c = done_cnt[0]
                        if label and (c == total or c % max(64, total // 5) < len(chunk)):
                            dt = time.perf_counter() - t0
                            rate = c / max(1e-6, dt)
                            print(f"  [{label}] {c}/{total} 局完成 ({dt:.1f}s, {rate:.1f} 局/s)", flush=True)
            except Exception as exc:
                with lock:
                    errors.append(exc)

        threads = [threading.Thread(target=_worker_loop, args=(i,), daemon=True) for i in range(self.num_workers)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        if errors:
            raise errors[0]
        return [r for r in results if r is not None]

    def close(self) -> None:
        for p in self.procs:
            if p.poll() is None:
                try:
                    if p.stdin:
                        p.stdin.close()
                    p.terminate()
                    p.wait(timeout=3)
                except Exception:
                    p.kill()

    def __enter__(self) -> "TeacherWorkerPool":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()


def _sample_random_build_for_team(
    rng: np.random.Generator,
    team: list[int],
    allowed_archs: dict[int, list[str]] | None = None,
    allowed_res: dict[int, list[str]] | None = None,
    roster: list[dict] | None = None,
) -> tuple[str, str, list[dict[str, str]]]:
    suit = SUITS[int(rng.integers(0, len(SUITS)))]
    title = TITLES[int(rng.integers(0, len(TITLES)))]
    specs: list[dict[str, str]] = []
    for m_idx in team:
        mon_entry = roster[m_idx] if roster is not None else {}
        if allowed_archs is not None:
            a_pool = allowed_archs[m_idx]
        elif roster is not None:
            a_pool = _monster_archetypes(mon_entry)
        else:
            a_pool = ARCHETYPES
        arch = a_pool[int(rng.integers(0, len(a_pool)))]
        fixed_res = mon_entry.get("fixedResistance") if isinstance(mon_entry, dict) else None
        if isinstance(fixed_res, dict) and fixed_res.get("primary"):
            prim = str(fixed_res["primary"])
            sec = str(fixed_res.get("secondary") or "")
            if not sec or sec == prim:
                sec = next((r for r in CORE_RES if r != prim), prim)
        else:
            forbid_prim = set(mon_entry.get("forbiddenPrimaryRes") or []) if isinstance(mon_entry, dict) else set()
            forbid_sec = set(mon_entry.get("forbiddenSecondaryRes") or []) if isinstance(mon_entry, dict) else set()
            base_r = allowed_res[m_idx] if allowed_res else CORE_RES
            r_pool = [r for r in base_r if r not in forbid_prim] or list(base_r)
            prim = r_pool[int(rng.integers(0, len(r_pool)))]
            sec_pool = [r for r in CORE_RES if r != prim and r not in forbid_sec] or [r for r in CORE_RES if r != prim]
            sec = sec_pool[int(rng.integers(0, len(sec_pool)))]
        specs.append({
            "suit": suit,
            "title": title,
            "archetype": arch,
            "primaryRes": prim,
            "secondaryRes": sec,
        })
    return suit, title, specs


def _make_stage_jobs(
    rng: np.random.Generator,
    roster: list[dict],
    num_games: int,
    rule_mode: str,
    bot_name: str,
    base_seed: int,
    allowed_archs: dict[int, list[str]] | None = None,
    allowed_res: dict[int, list[str]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    jobs: list[dict[str, Any]] = []
    meta: list[dict[str, Any]] = []
    for g in range(num_games):
        ta = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
        tb = sample_legal_bag(rng, roster, size=6, rule_mode=rule_mode)
        rng.shuffle(ta)
        rng.shuffle(tb)
        sa, tla, ba = _sample_random_build_for_team(rng, ta, allowed_archs, allowed_res, roster=roster)
        sb, tlb, bb = _sample_random_build_for_team(rng, tb, allowed_archs, allowed_res, roster=roster)
        jobs.append({
            "id": g,
            "teamA": ta,
            "teamB": tb,
            "buildA": ba,
            "buildB": bb,
            "seed": int(base_seed + g * 13 + 7),
            "bot0": bot_name,
            "bot1": bot_name,
            "maxSteps": 140,
        })
        meta.append({
            "ta": ta, "tb": tb,
            "sa": sa, "tla": tla, "ba": ba,
            "sb": sb, "tlb": tlb, "bb": bb,
        })
    return jobs, meta


def _aggregate_stage(
    roster: list[dict],
    meta: list[dict[str, Any]],
    results: list[dict[str, Any]],
) -> dict[str, Any]:
    n = len(roster)
    suit_w = np.zeros(len(SUITS))
    suit_c = np.zeros(len(SUITS))
    title_w = np.zeros(len(TITLES))
    title_c = np.zeros(len(TITLES))
    res_w = np.zeros(len(CORE_RES))
    res_c = np.zeros(len(CORE_RES))

    mon_w = np.zeros(n)
    mon_c = np.zeros(n)
    mon_nm_w = np.zeros(n)  # non-mirror wins
    mon_nm_c = np.zeros(n)  # non-mirror appearances

    mon_archs_list = [_monster_archetypes(r) for r in roster]
    mon_arch_w = [np.zeros(len(archs)) for archs in mon_archs_list]
    mon_arch_c = [np.zeros(len(archs)) for archs in mon_archs_list]
    mon_res_w = np.zeros((n, len(CORE_RES)))
    mon_res_c = np.zeros((n, len(CORE_RES)))

    # 30x30 opponent matchup matrix (non-mirror) & 30x30 teammate synergy matrix
    vs_w = np.zeros((n, n))
    vs_c = np.zeros((n, n))
    ally_w = np.zeros((n, n))
    ally_c = np.zeros((n, n))

    draws = 0
    total_steps = 0

    for m, r in zip(meta, results):
        out = r["outcome"]
        if out == "draw":
            draws += 1
        total_steps += int(r.get("steps", 0))
        sc_a = 1.0 if out == "A" else (0.0 if out == "B" else 0.5)
        sc_b = 1.0 - sc_a

        ta, tb = m["ta"], m["tb"]
        set_a, set_b = set(ta), set(tb)
        only_a = set_a - set_b
        only_b = set_b - set_a

        for a in only_a:
            for b in only_b:
                vs_w[a, b] += sc_a
                vs_c[a, b] += 1.0
                vs_w[b, a] += sc_b
                vs_c[b, a] += 1.0

        for side_sc, t_idx, opp_set, s_name, tl_name, b_list in [
            (sc_a, ta, set_b, m["sa"], m["tla"], m["ba"]),
            (sc_b, tb, set_a, m["sb"], m["tlb"], m["bb"]),
        ]:
            si = SUITS.index(s_name)
            ti = TITLES.index(tl_name)
            suit_w[si] += side_sc
            suit_c[si] += 1.0
            title_w[ti] += side_sc
            title_c[ti] += 1.0

            for m_idx, sp in zip(t_idx, b_list):
                mon_w[m_idx] += side_sc
                mon_c[m_idx] += 1.0
                if m_idx not in opp_set:
                    mon_nm_w[m_idx] += side_sc
                    mon_nm_c[m_idx] += 1.0
                ai = mon_archs_list[m_idx].index(sp["archetype"])
                ri = CORE_RES.index(sp["primaryRes"])
                mon_arch_w[m_idx][ai] += side_sc
                mon_arch_c[m_idx][ai] += 1.0
                mon_res_w[m_idx, ri] += side_sc
                mon_res_c[m_idx, ri] += 1.0
                res_w[ri] += side_sc
                res_c[ri] += 1.0

            # Teammate pairs
            for i_pos in range(len(t_idx)):
                for j_pos in range(i_pos + 1, len(t_idx)):
                    u, v = t_idx[i_pos], t_idx[j_pos]
                    if u > v:
                        u, v = v, u
                    ally_w[u, v] += side_sc
                    ally_c[u, v] += 1.0

    return {
        "games": len(results),
        "draws": draws,
        "avg_steps": total_steps / max(1, len(results)),
        "suit_w": suit_w, "suit_c": suit_c,
        "title_w": title_w, "title_c": title_c,
        "res_w": res_w, "res_c": res_c,
        "mon_w": mon_w, "mon_c": mon_c,
        "mon_nm_w": mon_nm_w, "mon_nm_c": mon_nm_c,
        "mon_arch_w": mon_arch_w, "mon_arch_c": mon_arch_c,
        "mon_res_w": mon_res_w, "mon_res_c": mon_res_c,
        "vs_w": vs_w, "vs_c": vs_c,
        "ally_w": ally_w, "ally_c": ally_c,
    }


def _build_matchup_matrix(
    vs_w: np.ndarray,
    vs_c: np.ndarray,
    prior_M: np.ndarray | None = None,
    prior_strength: float = 4.0,
) -> np.ndarray:
    n = vs_w.shape[0]
    base = np.full((n, n), 0.5, dtype=np.float64) if prior_M is None else np.asarray(prior_M, dtype=np.float64)
    M = (vs_w + prior_strength * base) / (vs_c + prior_strength)
    M = 0.5 * (M + (1.0 - M.T))
    np.fill_diagonal(M, 0.5)
    return M


def _make_optimal_build_for_team(
    team: list[int],
    best_suit: str,
    best_title: str,
    best_arch_by_mon: dict[int, str],
    best_res_by_mon: dict[int, tuple[str, str]],
) -> list[dict[str, str]]:
    out = []
    for m_idx in team:
        prim, sec = best_res_by_mon[m_idx]
        out.append({
            "suit": best_suit,
            "title": best_title,
            "archetype": best_arch_by_mon[m_idx],
            "primaryRes": prim,
            "secondaryRes": sec,
        })
    return out


def optimize_and_verify_bags(
    pool: TeacherWorkerPool,
    roster: list[dict],
    M_teacher: np.ndarray,
    priors: dict[int, dict],
    best_suit: str,
    best_title: str,
    best_arch_by_mon: dict[int, str],
    best_res_by_mon: dict[int, tuple[str, str]],
    rule_mode: str = "sports",
    verify_games_per_bag: int = 32,
    seed: int = 20261209,
) -> dict[str, Any]:
    """Optimize 12-monster competitive bags via Ban3->Pick6 Nash solver and verify with full `teacher`."""
    rng = np.random.default_rng(seed)
    n = len(roster)
    # Pure teacher matchup model (prior_blend=0.0 so recommendations reflect teacher physics!)
    model_pure = MatchupModel(roster, M_teacher, bp_priors=priors, prior_blend=0.0)
    meta_weights = np.array([priors[i]["weight"] for i in range(n)], dtype=np.float64)

    # Construct realistic meta opponent 12-bag field (canonical real-ladder Top-12 + weighted samples)
    field: list[list[int]] = []
    seen_field: set[tuple[int, ...]] = set()
    meta_order = sorted(range(n), key=lambda i: priors[i]["bp"] * priors[i]["win_rate"], reverse=True)
    canon: list[int] = []
    for idx in meta_order:
        if len(canon) < 12 and is_legal_bag(canon + [idx], roster, rule_mode, expected_size=None):
            canon.append(idx)
    canon.sort()
    field.append(canon)
    seen_field.add(tuple(canon))

    for _ in range(120):
        if len(field) >= 12:
            break
        b = sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=meta_weights)
        key = tuple(b)
        if key not in seen_field:
            seen_field.add(key)
            field.append(b)

    # Evolutionary + 1-swap hill climbing
    t_bp = time.perf_counter()
    strength_w = np.exp((model_pure.strength - model_pure.strength.mean()) * 8.0)
    cand_map: dict[tuple[int, ...], tuple[float, float]] = {}
    init_bags = [canon]
    for _ in range(18):
        init_bags.append(sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=strength_w))
    for _ in range(14):
        init_bags.append(sample_legal_bag(rng, roster, size=12, rule_mode=rule_mode, weights=meta_weights))

    def _eval_bag(bag: list[int]) -> tuple[float, float]:
        sc = [fast_bag_bp_score(bag, opp, model_pure, top_bans=5) for opp in field]
        return float(np.mean(sc)), float(np.min(sc))

    for b in init_bags:
        key = tuple(sorted(b))
        if key not in cand_map:
            cand_map[key] = _eval_bag(list(key))

    ranked_seeds = sorted(cand_map.items(), key=lambda kv: kv[1][0], reverse=True)[:3]
    for seed_bag, _ in ranked_seeds:
        cur = list(seed_bag)
        cur_mean, _ = cand_map[seed_bag]
        for _ in range(4):
            best_nb = None
            best_sc = cur_mean
            cur_set = set(cur)
            outside = [m for m in range(n) if m not in cur_set]
            swaps = [(out_i, in_m) for out_i in range(12) for in_m in outside]
            rng.shuffle(swaps)
            for out_i, in_m in swaps[:20]:
                nb = cur[:out_i] + [in_m] + cur[out_i + 1 :]
                if not is_legal_bag(nb, roster, rule_mode, expected_size=12):
                    continue
                key = tuple(sorted(nb))
                if key not in cand_map:
                    cand_map[key] = _eval_bag(list(key))
                m_wr, _ = cand_map[key]
                if m_wr > best_sc + 1e-4:
                    best_sc = m_wr
                    best_nb = list(key)
            if best_nb is None:
                break
            cur = best_nb
            cur_mean = best_sc
    print(f"  [BP搜索] 已评估 {len(cand_map)} 套合法 12 宠背包 (耗时 {time.perf_counter()-t_bp:.1f}s)", flush=True)

    # Re-score top 6 finalists with higher-precision Ban3->Pick6 Nash
    prelim = sorted(cand_map.items(), key=lambda kv: kv[1][0], reverse=True)[:6]
    # Ensure canonical real-ladder bag is also evaluated for baseline comparison
    canon_key = tuple(canon)
    if all(k != canon_key for k, _ in prelim):
        prelim.append((canon_key, cand_map[canon_key]))

    finalists: list[dict[str, Any]] = []
    for key, _ in prelim:
        bag = list(key)
        wrs = []
        ban_risk = {m: 0.0 for m in bag}
        for opp in field:
            res = solve_ban3_pick6(bag, opp, model_pure, top_bans=10, pick_iters=45, ban_iters=70)
            wrs.append(res.nash_win_prob)
            for m, p in res.ban_risk_on_a.items():
                ban_risk[m] += p / len(field)
        finalists.append({
            "bag": bag,
            "is_canon_real_meta": (key == canon_key),
            "nash_mean_wr": float(np.mean(wrs)),
            "nash_min_wr": float(np.min(wrs)),
            "ban_risk": ban_risk,
        })
    finalists.sort(key=lambda x: x["nash_mean_wr"], reverse=True)

    # Full `teacher` mirrored 6v6 verification of Top-3 optimized bags + canonical real-meta bag
    verify_targets = finalists[:3]
    if not any(f["is_canon_real_meta"] for f in verify_targets):
        canon_entry = next(f for f in finalists if f["is_canon_real_meta"])
        verify_targets.append(canon_entry)

    verify_opps = field[:8]
    jobs: list[dict[str, Any]] = []
    job_owner: list[tuple[int, int]] = []  # (target_i, side: 0 means A is target, 1 means B is target)
    jid = 0
    for ti, f_entry in enumerate(verify_targets):
        bag_a = f_entry["bag"]
        pairs_per_opp = max(1, verify_games_per_bag // (2 * len(verify_opps)))
        for oi, opp in enumerate(verify_opps):
            res = solve_ban3_pick6(bag_a, opp, model_pure, top_bans=10, pick_iters=45, ban_iters=70)
            ta = list(res.expected_pick6.ordered_team_a)
            tb = list(res.expected_pick6.ordered_team_b)
            ba = _make_optimal_build_for_team(ta, best_suit, best_title, best_arch_by_mon, best_res_by_mon)
            bb = _make_optimal_build_for_team(tb, best_suit, best_title, best_arch_by_mon, best_res_by_mon)
            for k in range(pairs_per_opp):
                s = int(99000 + ti * 1000 + oi * 37 + k * 7)
                # Game 1: target on A
                jobs.append({"id": jid, "teamA": ta, "teamB": tb, "buildA": ba, "buildB": bb, "seed": s, "bot0": "teacher", "bot1": "teacher", "maxSteps": 140})
                job_owner.append((ti, 0))
                jid += 1
                # Game 2: mirrored (target on B, same seed)
                jobs.append({"id": jid, "teamA": tb, "teamB": ta, "buildA": bb, "buildB": ba, "seed": s, "bot0": "teacher", "bot1": "teacher", "maxSteps": 140})
                job_owner.append((ti, 1))
                jid += 1

    print(f"\n=== Stage 2B: 完整 `teacher` 镜像复核 Top 12 宠背包（共 {len(jobs)} 局完整 6v6）===", flush=True)
    v_res = pool.run_jobs(jobs, chunk_size=1, label="Stage2B-teacher-bag")
    v_score = np.zeros(len(verify_targets))
    v_cnt = np.zeros(len(verify_targets))
    for r, (ti, side) in zip(v_res, job_owner):
        sc_a = 1.0 if r["outcome"] == "A" else (0.0 if r["outcome"] == "B" else 0.5)
        v_score[ti] += sc_a if side == 0 else (1.0 - sc_a)
        v_cnt[ti] += 1.0

    for ti, f_entry in enumerate(verify_targets):
        f_entry["verified_teacher_wr"] = float(v_score[ti] / max(1.0, v_cnt[ti]))
        f_entry["verified_games"] = int(v_cnt[ti])

    return {
        "finalists": [
            {
                "bag_ids": [int(roster[m]["id"]) for m in f["bag"]],
                "bag_names": [roster[m]["name"] for m in f["bag"]],
                "limits": list(bag_limit_counts(f["bag"], roster)),
                "is_canon_real_meta": f["is_canon_real_meta"],
                "nash_mean_wr": round(f["nash_mean_wr"], 4),
                "nash_min_wr": round(f["nash_min_wr"], 4),
                "ban_risk": {roster[m]["name"]: round(p, 3) for m, p in sorted(f["ban_risk"].items(), key=lambda kv: -kv[1])},
                "verified_teacher_wr": round(f["verified_teacher_wr"], 4) if "verified_teacher_wr" in f else None,
                "verified_games": f.get("verified_games"),
            }
            for f in finalists
        ],
    }


def main() -> None:
    p = argparse.ArgumentParser(description="Two-stage teacher_d1 coarse + teacher fine meta/build/team analyzer")
    p.add_argument("--stage1-games", type=int, default=1400, help="Stage 1 teacher_d1 coarse-screening 6v6 games")
    p.add_argument("--stage2-games", type=int, default=640, help="Stage 2A full teacher fine-ranking 6v6 games")
    p.add_argument("--verify-games", type=int, default=32, help="Mirrored full teacher verification games per top 12-bag")
    p.add_argument("--workers", type=int, default=24)
    p.add_argument("--rule-mode", choices=["sports", "wild"], default="sports")
    p.add_argument("--out", type=str, default="rl/checkpoints/teacher_meta_analysis.json")
    p.add_argument("--profile-out", type=str, default="rl/checkpoints/build_profile_teacher.json")
    p.add_argument("--seed", type=int, default=20261207)
    args = p.parse_args()

    rng = np.random.default_rng(args.seed)
    t_all = time.perf_counter()

    with TeacherWorkerPool(num_workers=args.workers) as pool:
        roster = pool.roster
        n = len(roster)
        priors = load_meta_bp_priors(roster, rule_mode=args.rule_mode)
        print(f"已启动 {args.workers} 个并行 Node 教师工作进程 | 精灵池: {n} 只 | 规则: {args.rule_mode}", flush=True)

        # ==================== STAGE 1: teacher_d1 COARSE SCREENING ====================
        print(f"\n=== Stage 1: `teacher_d1` 粗筛（{args.stage1_games} 局完整 6v6，全刷法/套装/称号/抗性空间）===", flush=True)
        t1 = time.perf_counter()
        jobs1, meta1 = _make_stage_jobs(rng, roster, args.stage1_games, args.rule_mode, "teacher_d1", base_seed=100000)
        res1 = pool.run_jobs(jobs1, chunk_size=2, label="Stage1-d1")
        st1 = _aggregate_stage(roster, meta1, res1)
        dt1 = time.perf_counter() - t1
        print(f"Stage 1 完成: {st1['games']} 局, 耗时 {dt1:.1f}s ({st1['games']/dt1:.1f} 局/s), 平均步数 {st1['avg_steps']:.1f}, 平局率 {st1['draws']/st1['games']*100:.1f}%", flush=True)

        # Pick Top-2 archetypes & Top-2 primary resistances per monster for Stage 2 fine ranking
        top2_archs: dict[int, list[str]] = {}
        top2_res: dict[int, list[str]] = {}
        for m_idx in range(n):
            mon_entry = roster[m_idx]
            mon_archs = _monster_archetypes(mon_entry)
            awr = (st1["mon_arch_w"][m_idx] + 2.0) / (st1["mon_arch_c"][m_idx] + 4.0)
            rwr = (st1["mon_res_w"][m_idx] + 2.0) / (st1["mon_res_c"][m_idx] + 4.0)
            a_ord = np.argsort(-awr)
            r_ord = np.argsort(-rwr)
            k_top = min(2, len(mon_archs))
            top2_archs[m_idx] = [mon_archs[int(a_ord[j])] for j in range(k_top)]
            fixed_res = mon_entry.get("fixedResistance")
            if isinstance(fixed_res, dict) and fixed_res.get("primary"):
                top2_res[m_idx] = [str(fixed_res["primary"])]
            else:
                forbid_prim = set(mon_entry.get("forbiddenPrimaryRes") or [])
                valid_r = [CORE_RES[int(i)] for i in r_ord if CORE_RES[int(i)] not in forbid_prim]
                top2_res[m_idx] = valid_r[:2] if len(valid_r) >= 2 else (valid_r or [CORE_RES[int(r_ord[0])], CORE_RES[int(r_ord[1])]])

        # ==================== STAGE 2A: full teacher FINE RANKING ====================
        print(f"\n=== Stage 2A: 完整 `teacher` (depth-2) 精排（{args.stage2_games} 局完整 6v6，聚焦各精灵 Top-2 刷法/主抗）===", flush=True)
        t2 = time.perf_counter()
        jobs2, meta2 = _make_stage_jobs(
            rng, roster, args.stage2_games, args.rule_mode, "teacher",
            base_seed=500000, allowed_archs=top2_archs, allowed_res=top2_res,
        )
        res2 = pool.run_jobs(jobs2, chunk_size=1, label="Stage2A-teacher")
        st2 = _aggregate_stage(roster, meta2, res2)
        dt2 = time.perf_counter() - t2
        print(f"Stage 2A 完成: {st2['games']} 局, 耗时 {dt2:.1f}s ({st2['games']/dt2:.1f} 局/s), 平均步数 {st2['avg_steps']:.1f}, 平局率 {st2['draws']/st2['games']*100:.1f}%", flush=True)

        # Build calibrated matchup matrices
        M_d1 = _build_matchup_matrix(st1["vs_w"], st1["vs_c"], prior_M=None, prior_strength=4.0)
        # Stage 2 teacher matrix with weak Stage 1 prior so rare pairs remain well-behaved
        M_teacher = _build_matchup_matrix(st2["vs_w"], st2["vs_c"], prior_M=M_d1, prior_strength=3.0)

        # Suit / Title / Global Resistance stats (Stage 1 + Stage 2)
        suit_wr1 = st1["suit_w"] / np.maximum(1.0, st1["suit_c"])
        suit_wr2 = st2["suit_w"] / np.maximum(1.0, st2["suit_c"])
        title_wr1 = st1["title_w"] / np.maximum(1.0, st1["title_c"])
        title_wr2 = st2["title_w"] / np.maximum(1.0, st2["title_c"])
        res_wr1 = st1["res_w"] / np.maximum(1.0, st1["res_c"])
        res_wr2 = st2["res_w"] / np.maximum(1.0, st2["res_c"])

        best_suit = SUITS[int(np.argmax(suit_wr2))]
        best_title = TITLES[int(np.argmax(title_wr2))]

        # Final per-monster build selection (Stage 2 full teacher among Stage-1 Top-2, backed by combined Bayesian posterior)
        best_arch_by_mon: dict[int, str] = {}
        best_res_by_mon: dict[int, tuple[str, str]] = {}
        per_monster_report: list[dict[str, Any]] = []
        per_monster_profile: dict[str, Any] = {}

        for m_idx, r in enumerate(roster):
            mon_archs = _monster_archetypes(r)
            # Combine Stage 2 (weight 1.0) + Stage 1 (weight 0.35) for robust posterior on all allowed archetypes
            comb_aw = st2["mon_arch_w"][m_idx] + 0.35 * st1["mon_arch_w"][m_idx] + 2.0
            comb_ac = st2["mon_arch_c"][m_idx] + 0.35 * st1["mon_arch_c"][m_idx] + 4.0
            comb_awr = comb_aw / comb_ac

            # Fine-ranked winner strictly between Stage 1 Top-2 using Stage 2 teacher (tie-break by combined)
            cands_a = [mon_archs.index(a) for a in top2_archs[m_idx]]
            s2_a_scores = []
            for ai in cands_a:
                wr_s2 = (st2["mon_arch_w"][m_idx][ai] + 1.5) / (st2["mon_arch_c"][m_idx][ai] + 3.0)
                s2_a_scores.append((wr_s2, comb_awr[ai], ai))
            s2_a_scores.sort(reverse=True)
            best_ai = s2_a_scores[0][2]
            best_arch_name = mon_archs[best_ai]
            best_arch_by_mon[m_idx] = best_arch_name

            cands_r = [CORE_RES.index(x) for x in top2_res[m_idx]]
            comb_rw = st2["mon_res_w"][m_idx] + 0.35 * st1["mon_res_w"][m_idx] + 2.0
            comb_rc = st2["mon_res_c"][m_idx] + 0.35 * st1["mon_res_c"][m_idx] + 4.0
            comb_rwr = comb_rw / comb_rc
            s2_r_scores = []
            for ri in cands_r:
                wr_s2 = (st2["mon_res_w"][m_idx, ri] + 1.5) / (st2["mon_res_c"][m_idx, ri] + 3.0)
                s2_r_scores.append((wr_s2, comb_rwr[ri], ri))
            s2_r_scores.sort(reverse=True)
            best_ri = s2_r_scores[0][2]
            sec_ri = s2_r_scores[1][2]
            best_res_by_mon[m_idx] = (CORE_RES[best_ri], CORE_RES[sec_ri])

            # Monster win rates (non-mirror and all-games)
            d1_nm_wr = float(st1["mon_nm_w"][m_idx] / max(1.0, st1["mon_nm_c"][m_idx]))
            t_nm_wr = float(st2["mon_nm_w"][m_idx] / max(1.0, st2["mon_nm_c"][m_idx]))
            t_all_wr = float(st2["mon_w"][m_idx] / max(1.0, st2["mon_c"][m_idx]))
            # Combined teacher-weighted non-mirror WR (Stage 2 weight 1.0, Stage 1 weight 0.35)
            comb_nm_wr = float(
                (st2["mon_nm_w"][m_idx] + 0.35 * st1["mon_nm_w"][m_idx])
                / max(1.0, st2["mon_nm_c"][m_idx] + 0.35 * st1["mon_nm_c"][m_idx])
            )
            real_wr = float(priors[m_idx]["win_rate"])

            per_monster_report.append({
                "idx": m_idx,
                "id": int(r["id"]),
                "name": r["name"],
                "limit": r["limit"] or "无",
                "d1_nm_wr": round(d1_nm_wr, 4),
                "d1_nm_n": int(st1["mon_nm_c"][m_idx]),
                "teacher_nm_wr": round(t_nm_wr, 4),
                "teacher_nm_n": int(st2["mon_nm_c"][m_idx]),
                "teacher_all_wr": round(t_all_wr, 4),
                "combined_nm_wr": round(comb_nm_wr, 4),
                "real_7d_wr": round(real_wr, 4),
                "real_picks": int(priors[m_idx]["picks"]),
                "real_bans": int(priors[m_idx]["bans"]),
                "real_ban_share": round(float(priors[m_idx]["ban_share"]), 4),
                "diff_teacher_vs_real": round(t_nm_wr - real_wr, 4),
                "stage1_top2_arch": top2_archs[m_idx],
                "best_arch": best_arch_name,
                "best_arch_cn": ARCH_CN.get(best_arch_name, best_arch_name),
                "arch_d1_wr": {mon_archs[i]: round(float(st1["mon_arch_w"][m_idx][i] / max(1.0, st1["mon_arch_c"][m_idx][i])), 4) for i in range(len(mon_archs))},
                "arch_teacher_wr": {
                    mon_archs[i]: (
                        round(float(st2["mon_arch_w"][m_idx][i] / st2["mon_arch_c"][m_idx][i]), 4)
                        if st2["mon_arch_c"][m_idx][i] > 0 else None
                    )
                    for i in range(len(mon_archs))
                },
                "arch_teacher_n": {mon_archs[i]: int(st2["mon_arch_c"][m_idx][i]) for i in range(len(mon_archs))},
                "best_primary_res": CORE_RES[best_ri],
                "best_secondary_res": CORE_RES[sec_ri],
                "res_teacher_wr": {
                    CORE_RES[i]: (
                        round(float(st2["mon_res_w"][m_idx, i] / st2["mon_res_c"][m_idx, i]), 4)
                        if st2["mon_res_c"][m_idx, i] > 0 else None
                    )
                    for i in range(len(CORE_RES))
                },
            })
            per_monster_profile[str(r["id"])] = {
                "name": r["name"],
                "archetypes": mon_archs,
                "bestArchetype": best_arch_name,
                "bestPrimaryRes": CORE_RES[best_ri],
                "archetypeWeights": _softmax_weights(comb_awr, temp=0.06, floor=0.10),
                "primaryResWeights": _softmax_weights(comb_rwr, temp=0.06, floor=0.12),
            }

        # Teammate Synergy (combined Stage 1 + Stage 2 for low variance)
        comb_ally_w = st2["ally_w"] + 0.5 * st1["ally_w"]
        comb_ally_c = st2["ally_c"] + 0.5 * st1["ally_c"]
        comb_mon_wr = (st2["mon_w"] + 0.5 * st1["mon_w"]) / np.maximum(1.0, st2["mon_c"] + 0.5 * st1["mon_c"])
        synergies: list[dict[str, Any]] = []
        for u in range(n):
            for v in range(u + 1, n):
                cnt = float(comb_ally_c[u, v])
                if cnt < 22:
                    continue
                pair_wr = float(comb_ally_w[u, v] / cnt)
                # Expected additive WR around 0.50
                expected_wr = 0.5 + (comb_mon_wr[u] - 0.5) + (comb_mon_wr[v] - 0.5)
                lift = pair_wr - expected_wr
                synergies.append({
                    "pair": [roster[u]["name"], roster[v]["name"]],
                    "limits": [roster[u]["limit"] or "无", roster[v]["limit"] or "无"],
                    "pair_wr": round(pair_wr, 4),
                    "expected_wr": round(expected_wr, 4),
                    "synergy_lift": round(lift, 4),
                    "eff_games": round(cnt, 1),
                })
        synergies_by_wr = sorted(synergies, key=lambda x: x["pair_wr"], reverse=True)
        synergies_by_lift = sorted(synergies, key=lambda x: x["synergy_lift"], reverse=True)

        # ==================== STAGE 2B: 12-BAG BP OPTIMIZATION & VERIFICATION ====================
        bag_report = optimize_and_verify_bags(
            pool=pool,
            roster=roster,
            M_teacher=M_teacher,
            priors=priors,
            best_suit=best_suit,
            best_title=best_title,
            best_arch_by_mon=best_arch_by_mon,
            best_res_by_mon=best_res_by_mon,
            rule_mode=args.rule_mode,
            verify_games_per_bag=args.verify_games,
            seed=args.seed + 77,
        )

    # ==================== CORRELATIONS & SUMMARY PRINTING ====================
    arr_d1 = np.array([m["d1_nm_wr"] for m in per_monster_report])
    arr_t = np.array([m["teacher_nm_wr"] for m in per_monster_report])
    arr_comb = np.array([m["combined_nm_wr"] for m in per_monster_report])
    arr_real = np.array([m["real_7d_wr"] for m in per_monster_report])
    arr_ban = np.array([m["real_ban_share"] for m in per_monster_report])

    corr = {
        "d1_vs_teacher_pearson": round(_pearson(arr_d1, arr_t), 4),
        "d1_vs_teacher_spearman": round(_spearman(arr_d1, arr_t), 4),
        "teacher_vs_real7d_pearson": round(_pearson(arr_t, arr_real), 4),
        "teacher_vs_real7d_spearman": round(_spearman(arr_t, arr_real), 4),
        "combined_vs_real7d_pearson": round(_pearson(arr_comb, arr_real), 4),
        "combined_vs_real7d_spearman": round(_spearman(arr_comb, arr_real), 4),
        "d1_vs_real7d_pearson": round(_pearson(arr_d1, arr_real), 4),
        "d1_vs_real7d_spearman": round(_spearman(arr_d1, arr_real), 4),
        "teacher_vs_real_ban_share_spearman": round(_spearman(arr_t, arr_ban), 4),
    }

    total_dt = time.perf_counter() - t_all
    print(f"\n==================== 汇总报告（总耗时 {total_dt:.1f}s）====================", flush=True)
    print("\n【1. 套装与称号胜率（Stage 1 teacher_d1 -> Stage 2 完整 teacher）】")
    for i, s in enumerate(SUITS):
        print(f"  套装 {SUIT_CN[s]:8s} | d1: {suit_wr1[i]*100:5.1f}% (n={int(st1['suit_c'][i])}) | teacher: {suit_wr2[i]*100:5.1f}% (n={int(st2['suit_c'][i])})")
    for i, t in enumerate(TITLES):
        print(f"  称号 {TITLE_CN[t]:8s} | d1: {title_wr1[i]*100:5.1f}% (n={int(st1['title_c'][i])}) | teacher: {title_wr2[i]*100:5.1f}% (n={int(st2['title_c'][i])})")
    print("  全局主抗性:")
    for i, r in enumerate(CORE_RES):
        print(f"    主抗 {r:4s} | d1: {res_wr1[i]*100:5.1f}% (n={int(st1['res_c'][i])}) | teacher: {res_wr2[i]*100:5.1f}% (n={int(st2['res_c'][i])})")

    print(
        f"\n【2. 30 宠 6v6 无镜像胜率 vs 真实 7d 竞技榜对比】\n"
        f"  相关性: teacher vs real7d (Pearson r={corr['teacher_vs_real7d_pearson']:+.3f}, Spearman ρ={corr['teacher_vs_real7d_spearman']:+.3f}) | "
        f"combined vs real7d (r={corr['combined_vs_real7d_pearson']:+.3f}, ρ={corr['combined_vs_real7d_spearman']:+.3f}) | "
        f"d1 vs teacher (r={corr['d1_vs_teacher_pearson']:+.3f}, ρ={corr['d1_vs_teacher_spearman']:+.3f})"
    )
    ranked_mon = sorted(per_monster_report, key=lambda x: x["teacher_nm_wr"], reverse=True)
    real_rank_map = {m["id"]: i + 1 for i, m in enumerate(sorted(per_monster_report, key=lambda x: x["real_7d_wr"], reverse=True))}
    print(f"  {'#':>2s} {'精灵':12s} {'限':3s} | {'teacher胜率':>10s} {'(n)':>5s} | {'d1胜率':>7s} | {'真实7d':>7s} {'实排':>4s} {'差值':>7s} | {'最优刷法(teacher)':18s} | {'主抗/副抗'}")
    for rk, m in enumerate(ranked_mon, 1):
        ba = m["best_arch"]
        ba_wr = m["arch_teacher_wr"].get(ba)
        ba_str = f"{m['best_arch_cn']}({ba_wr*100:4.1f}%)" if ba_wr is not None else m["best_arch_cn"]
        print(
            f"  {rk:2d} {m['name']:12s} {m['limit']:3s} | "
            f"{m['teacher_nm_wr']*100:9.2f}% ({m['teacher_nm_n']:3d}) | "
            f"{m['d1_nm_wr']*100:6.2f}% | "
            f"{m['real_7d_wr']*100:6.2f}% #{real_rank_map[m['id']]:2d} {m['diff_teacher_vs_real']*100:+6.2f}% | "
            f"{ba_str:18s} | {m['best_primary_res']}/{m['best_secondary_res']}"
        )

    print("\n【3. 高胜率双核配对 & 最高协同增益配对】")
    print("  [绝对胜率 Top 8 双核配对]")
    for s in synergies_by_wr[:8]:
        print(f"    {s['pair'][0]} + {s['pair'][1]} | 胜率 {s['pair_wr']*100:5.1f}% (预期 {s['expected_wr']*100:5.1f}%, 协同 {s['synergy_lift']*100:+4.1f}%, 有效局数 {s['eff_games']:.0f})")
    print("  [正向协同增益 Top 8 配对（1+1>2）]")
    for s in synergies_by_lift[:8]:
        print(f"    {s['pair'][0]} + {s['pair'][1]} | 协同 {s['synergy_lift']*100:+5.1f}% (胜率 {s['pair_wr']*100:5.1f}% vs 预期 {s['expected_wr']*100:5.1f}%, 有效局数 {s['eff_games']:.0f})")

    print("\n【4. Top 12 宠竞技背包（纯 teacher 对位矩阵 Ban3->Pick6 纳什求解 + 完整 teacher 镜像复核）】")
    for rk, f in enumerate(bag_report["finalists"][:5], 1):
        tag = " [真实天梯Top12基线]" if f["is_canon_real_meta"] else ""
        ver = f" | 实战镜像复核 {f['verified_teacher_wr']*100:5.1f}% (n={f['verified_games']})" if f["verified_teacher_wr"] is not None else ""
        print(f"  #{rk}{tag} 纳什胜率 {f['nash_mean_wr']*100:5.1f}% (底线 {f['nash_min_wr']*100:5.1f}%){ver} | 结构 限2:{f['limits'][0]}/限3:{f['limits'][1]}/无:{f['limits'][2]}")
        print(f"     阵容: {' + '.join(f['bag_names'])}")

    # Save JSON outputs
    out_path = ROOT_DIR / args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    full_payload = {
        "rule_mode": args.rule_mode,
        "stage1_games": args.stage1_games,
        "stage2_games": args.stage2_games,
        "elapsed_s": round(total_dt, 2),
        "stage1_stats": {"games": st1["games"], "draws": st1["draws"], "avg_steps": round(st1["avg_steps"], 2), "elapsed_s": round(dt1, 2)},
        "stage2_stats": {"games": st2["games"], "draws": st2["draws"], "avg_steps": round(st2["avg_steps"], 2), "elapsed_s": round(dt2, 2)},
        "loadouts": {
            "suits": {SUITS[i]: {"cn": SUIT_CN[SUITS[i]], "d1_wr": round(float(suit_wr1[i]), 4), "teacher_wr": round(float(suit_wr2[i]), 4), "teacher_n": int(st2["suit_c"][i])} for i in range(len(SUITS))},
            "titles": {TITLES[i]: {"cn": TITLE_CN[TITLES[i]], "d1_wr": round(float(title_wr1[i]), 4), "teacher_wr": round(float(title_wr2[i]), 4), "teacher_n": int(st2["title_c"][i])} for i in range(len(TITLES))},
            "global_primary_res": {CORE_RES[i]: {"d1_wr": round(float(res_wr1[i]), 4), "teacher_wr": round(float(res_wr2[i]), 4), "teacher_n": int(st2["res_c"][i])} for i in range(len(CORE_RES))},
        },
        "correlations": corr,
        "monsters": ranked_mon,
        "synergies_top_wr": synergies_by_wr[:15],
        "synergies_top_lift": synergies_by_lift[:15],
        "bags": bag_report,
        "matchup_matrix_teacher": {
            "monster_ids": [int(r["id"]) for r in roster],
            "monster_names": [r["name"] for r in roster],
            "matrix": np.round(M_teacher, 4).tolist(),
        },
    }
    out_path.write_text(json.dumps(full_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    # Save co-evolution compatible build_profile_teacher.json
    profile_path = ROOT_DIR / args.profile_out
    profile_path.parent.mkdir(parents=True, exist_ok=True)
    profile_payload = {
        "source": "two_stage_teacher_d1_plus_teacher",
        "rule_mode": args.rule_mode,
        "stage1_games": args.stage1_games,
        "stage2_games": args.stage2_games,
        "suitWeights": _softmax_weights(suit_wr2, temp=0.04, floor=0.15),
        "titleWeights": _softmax_weights(title_wr2, temp=0.04, floor=0.15),
        "primaryResWeights": _softmax_weights(res_wr2, temp=0.04, floor=0.15),
        "perMonster": per_monster_profile,
    }
    profile_path.write_text(json.dumps(profile_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已保存完整分析报告 -> {out_path}", flush=True)
    print(f"已保存养成配置 Profile -> {profile_path}", flush=True)


if __name__ == "__main__":
    main()
