"""Unit tests for rl/auto_ppo_ladder.py decision & diagnosis logic."""
from __future__ import annotations

import json
from pathlib import Path

from auto_ppo_ladder import (
    compute_teacher4_avg,
    decide_next_action,
    diagnose_plateau,
    parse_training_log,
    run_cmd,
    select_stage_winner,
)

RL_DIR = Path(__file__).resolve().parent
AUDIT_DIR = RL_DIR / "checkpoints_v7_flywheel" / "r5_ppo_audit"


def _make_rr(scores: dict[tuple[str, str], float]) -> dict:
    names = sorted({n for pair in scores for n in pair})
    matrix = {n: {} for n in names}
    for (a, b), s in scores.items():
        matrix[a][b] = {"score": s}
        matrix[b][a] = {"score": 1.0 - s}
    ranking = []
    for n in names:
        others = [matrix[n][o]["score"] for o in names if o != n]
        ranking.append({"name": n, "avg_score": sum(others) / len(others)})
    ranking.sort(key=lambda r: -r["avg_score"])
    return {"ranking": ranking, "matrix": matrix}


def _make_gate(t4_by_name: dict[str, float]) -> dict:
    core, spar = {}, {}
    for name, v in t4_by_name.items():
        core[name] = {
            "teacher": {"score": v},
            "teacher_d1": {"score": v},
            "heuristic": {"score": 0.80},
            "peak_script": {"score": 0.93},
        }
        spar[name] = {
            "teacher": {"score": v},
            "teacher_d1": {"score": v},
            "heuristic": {"score": 0.78},
            "peak_script": {"score": 0.94},
        }
    return {"core_bots": core, "sparring": spar}


def test_parse_combined_log_separates_sports_and_wild():
    sample = """
=== [sports PPO Breakthrough (600 super-updates)] ===
upd  540/600 | steps=1 | shp=0.00 ent=0.61 vf=0.05 pvf=0.03 kl=0.1 | eval=queued
[async-eval upd  540] vsRand=100.0% vsHeur=80.0% vsTeach=50.0% vsSpar=50.0% | combo= 70.2% (200s)
upd  600/600 | steps=2 | shp=0.00 ent=0.58 vf=0.05 pvf=0.03 kl=0.2 | eval=queued
[async-eval upd  600] vsRand=100.0% vsHeur=81.0% vsTeach=52.0% vsSpar=52.0% | combo= 72.4% (200s)
=== [wild PPO Breakthrough (600 super-updates)] ===
upd  540/600 | steps=1 | shp=0.00 ent=0.41 vf=0.05 pvf=0.03 kl=0.1 | eval=queued
[async-eval upd  540] vsRand=100.0% vsHeur=82.0% vsTeach=55.0% vsSpar=55.0% | combo= 74.0% (200s)
upd  600/600 | steps=2 | shp=0.00 ent=0.39 vf=0.05 pvf=0.03 kl=0.2 | eval=queued
[async-eval upd  600] vsRand=100.0% vsHeur=82.0% vsTeach=55.0% vsSpar=55.0% | combo= 74.1% (200s)
"""
    sp = parse_training_log(sample, "sports", 400, 600)
    wd = parse_training_log(sample, "wild", 400, 600)
    assert sp["ents"] == [(540, 0.61), (600, 0.58)]
    assert sp["combos"] == [(540, 0.702), (600, 0.724)]
    assert wd["ents"] == [(540, 0.41), (600, 0.39)]
    assert wd["combos"] == [(540, 0.740), (600, 0.741)]


def test_select_stage_winner_matches_actual_400_champions():
    sp_rr_path = AUDIT_DIR / "sports_milestones_400_1024g.json"
    sp_gate_path = AUDIT_DIR / "sports_finalists_400_256g.json"
    if sp_rr_path.exists() and sp_gate_path.exists():
        sp_rr = json.loads(sp_rr_path.read_text(encoding="utf-8"))
        sp_gate = json.loads(sp_gate_path.read_text(encoding="utf-8"))
        sp_win = select_stage_winner(sp_rr, sp_gate, "e200", ["u400", "e400"])
        assert sp_win["name"] == "u400"

    wd_rr_path = AUDIT_DIR / "wild_milestones_400_1024g.json"
    wd_gate_path = AUDIT_DIR / "wild_finalists_400_256g.json"
    if wd_rr_path.exists() and wd_gate_path.exists():
        wd_rr = json.loads(wd_rr_path.read_text(encoding="utf-8"))
        wd_gate = json.loads(wd_gate_path.read_text(encoding="utf-8"))
        wd_win = select_stage_winner(wd_rr, wd_gate, "e200", ["e400", "u400"])
        assert wd_win["name"] == "e400"


def test_main_ppo_continues_when_improving():
    rr = _make_rr({
        ("u600", "anchor"): 0.530,
        ("e600", "anchor"): 0.525,
        ("u600", "e600"): 0.505,
    })
    gate = _make_gate({"u600": 0.53, "e600": 0.52})
    winner = select_stage_winner(rr, gate, "anchor", ["u600", "e600"])
    diag = diagnose_plateau(
        [(540, 0.55), (560, 0.54), (580, 0.53), (600, 0.52)],
        [(520, 0.70), (540, 0.71), (560, 0.72), (580, 0.73), (600, 0.74)],
        rr, 400, 600, "u600",
    )
    dec = decide_next_action("MAIN_PPO", winner, 0.51, diag, rr, 600)
    assert dec["action"] == "CONTINUE_PPO"
    assert dec["next_target_u"] == 800
    assert dec["promote"] is True
    # Ensure full stage record is cleanly JSON-serializable (no circular refs)
    json.dumps({"winner": winner, "diagnosis": diag, "decision": dec})


def test_plateau_high_ent_and_jitter_enters_anneal():
    rr = _make_rr({
        ("u600", "anchor"): 0.504,
        ("e600", "anchor"): 0.508,
        ("u600", "e600"): 0.480,  # 2.0% raw-vs-EMA gap
    })
    gate = _make_gate({"u600": 0.50, "e600": 0.51})
    winner = select_stage_winner(rr, gate, "anchor", ["e600", "u600"])
    diag = diagnose_plateau(
        [(540, 0.56), (560, 0.55), (580, 0.54), (600, 0.53)],  # ent high (>= 0.45)
        [(520, 0.72), (540, 0.66), (560, 0.73), (580, 0.67), (600, 0.71)],  # noisy oscillation
        rr, 400, 600, "e600",
    )
    assert diag["ent_high"] is True
    assert diag["tail_jitter"] is True
    assert diag["decision"] == "ENTER_ANNEAL"
    dec = decide_next_action("MAIN_PPO", winner, 0.51, diag, rr, 600)
    assert dec["action"] == "ENTER_ANNEAL"
    assert dec["next_phase"] == "ANNEAL"
    assert dec["next_target_u"] == 700


def test_plateau_low_ent_skips_anneal_to_flywheel():
    rr = _make_rr({
        ("u600", "anchor"): 0.505,
        ("e600", "anchor"): 0.506,
        ("u600", "e600"): 0.482,
    })
    gate = _make_gate({"u600": 0.50, "e600": 0.51})
    winner = select_stage_winner(rr, gate, "anchor", ["e600", "u600"])
    diag = diagnose_plateau(
        [(540, 0.40), (560, 0.39), (580, 0.38), (600, 0.37)],  # ent low (< 0.45)
        [(520, 0.72), (540, 0.66), (560, 0.73), (580, 0.67), (600, 0.71)],
        rr, 400, 600, "e600",
    )
    assert diag["ent_high"] is False
    assert diag["decision"] == "DIRECT_FLYWHEEL"
    dec = decide_next_action("MAIN_PPO", winner, 0.51, diag, rr, 600)
    assert dec["action"] == "ENTER_FLYWHEEL"


def test_plateau_high_ent_no_jitter_skips_anneal_to_flywheel():
    rr = _make_rr({
        ("u600", "anchor"): 0.505,
        ("e600", "anchor"): 0.506,
        ("u600", "e600"): 0.498,  # smooth, no raw-vs-EMA gap
    })
    gate = _make_gate({"u600": 0.51, "e600": 0.51})
    winner = select_stage_winner(rr, gate, "anchor", ["e600", "u600"])
    diag = diagnose_plateau(
        [(540, 0.55), (560, 0.54), (580, 0.54), (600, 0.53)],  # ent high
        [(520, 0.710), (540, 0.715), (560, 0.712), (580, 0.718), (600, 0.716)],  # very flat
        rr, 400, 600, "e600",
    )
    assert diag["ent_high"] is True
    assert diag["tail_jitter"] is False
    assert diag["decision"] == "DIRECT_FLYWHEEL"
    dec = decide_next_action("MAIN_PPO", winner, 0.51, diag, rr, 600)
    assert dec["action"] == "ENTER_FLYWHEEL"


def test_anneal_continues_100_while_improving_then_exits_to_flywheel():
    rr_gain = _make_rr({
        ("e700", "anchor"): 0.522,
        ("u700", "anchor"): 0.510,
        ("e700", "u700"): 0.510,
    })
    gate_gain = _make_gate({"e700": 0.53, "u700": 0.52})
    w1 = select_stage_winner(rr_gain, gate_gain, "anchor", ["e700", "u700"])
    diag1 = diagnose_plateau([(680, 0.46), (700, 0.44)], [(680, 0.73), (700, 0.74)], rr_gain, 600, 700, "e700")
    dec1 = decide_next_action("ANNEAL", w1, 0.51, diag1, rr_gain, 700, anneal_stage_idx=0)
    assert dec1["action"] == "CONTINUE_ANNEAL"
    assert dec1["next_target_u"] == 800
    assert dec1["next_anneal_stage_idx"] == 1
    assert dec1["promote"] is True

    rr_flat = _make_rr({
        ("e800", "anchor"): 0.504,
        ("u800", "anchor"): 0.498,
        ("e800", "u800"): 0.505,
    })
    gate_flat = _make_gate({"e800": 0.53, "u800": 0.52})
    w2 = select_stage_winner(rr_flat, gate_flat, "anchor", ["e800", "u800"])
    diag2 = diagnose_plateau([(780, 0.42), (800, 0.41)], [(780, 0.74), (800, 0.74)], rr_flat, 700, 800, "e800")
    dec2 = decide_next_action("ANNEAL", w2, 0.53, diag2, rr_flat, 800, anneal_stage_idx=1)
    assert dec2["action"] == "ENTER_FLYWHEEL"
    assert dec2["promote"] is False


def test_run_cmd_handles_existing_pythonutf8_env():
    import os
    import sys

    prev_utf8 = os.environ.get("PYTHONUTF8")
    prev_unbuf = os.environ.get("PYTHONUNBUFFERED")
    try:
        os.environ["PYTHONUTF8"] = "1"
        os.environ["PYTHONUNBUFFERED"] = "1"
        run_cmd([sys.executable, "-c", "print('ok')"])
    finally:
        if prev_utf8 is None:
            os.environ.pop("PYTHONUTF8", None)
        else:
            os.environ["PYTHONUTF8"] = prev_utf8
        if prev_unbuf is None:
            os.environ.pop("PYTHONUNBUFFERED", None)
        else:
            os.environ["PYTHONUNBUFFERED"] = prev_unbuf

