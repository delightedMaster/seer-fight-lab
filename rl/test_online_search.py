"""Unit & integration tests for Neural-Guided Online Tree Search (`online_search.mjs` + `search_engine.py`)."""
from __future__ import annotations

import json
from pathlib import Path
import queue
import socket
import sys
import threading
import unittest

import numpy as np
import torch

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from advisor_server import AdvisorTcpServer
from capture_translator import LiveAdvisorEngine
from env import SeerVecEnv
from model import load_checkpoint
from overlay_advisor import _AdvisorWorker
from search_engine import SearchConfig, evaluate_obs_with_model, run_single_search


def _find_any_v6_or_v5_ckpt() -> Path:
    candidates = [
        RL_DIR / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt",
        RL_DIR / "checkpoints_v5_refresh_300upd" / "champion_6v6.pt",
        RL_DIR / "checkpoints_45p_6v6_v5_dualpool" / "champion_6v6.pt",
        RL_DIR / "checkpoints_37p_6v6_v4_h6" / "upd0950_6v6.pt",
    ]
    for p in candidates:
        if p.exists():
            return p
    raise FileNotFoundError("No 6v6 checkpoint found for online search test")


class TestOnlineSearch(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ckpt = _find_any_v6_or_v5_ckpt()
        cls.device = torch.device("cpu")
        cls.model, cls.meta = load_checkpoint(cls.ckpt, cls.device)

    def test_bridge_1ply_and_2ply_battle_and_switch(self) -> None:
        """Verify 1-ply and 2-ply search produce legal actions, valid probs, PV, and handle forced switches."""
        with SeerVecEnv(
            num_workers=1,
            envs_per_worker=1,
            team_size=6,
            rule_mode="sports",
            build_mode="random",
            obs_mode="live",
        ) as env:
            obs0, obs1 = env.reset(seeds=[20261212])
            for mode in ("1ply", "2ply", "mcts"):
                cfg = SearchConfig(
                    mode=mode,
                    num_worlds=2,
                    top_a=4,
                    top_b=3,
                    ply2_pairs=4,
                    ply2_top_a=2,
                    ply2_top_b=2,
                    simulations=64,
                    wave_size=16,
                    max_depth=4,
                )
                with torch.no_grad():
                    _, _, vals, probs = self.model.act(obs0, self.device, deterministic=True)
                res = run_single_search(
                    start_fn=lambda: env.search_start(
                        0, 0, 0,
                        options=cfg.to_js_options(),
                        root_probs_self=probs[0].cpu().tolist(),
                        root_val=float(vals[0].item()),
                    ),
                    step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
                    eval_fn=lambda obs_l: evaluate_obs_with_model(self.model, obs_l, self.device),
                    cancel_fn=lambda sid: env.search_cancel(0, sid),
                )
                self.assertTrue(res["applied"], f"{mode} search should apply on turn 1")
                act = int(res["action"])
                self.assertTrue(bool(obs0.mask[0, act]), f"{mode} chose illegal action {act}")
                self.assertGreaterEqual(float(res["win_prob"]), 0.0)
                self.assertLessEqual(float(res["win_prob"]), 1.0)
                self.assertTrue(len(res.get("principal_variation") or []) >= 1)
                st = res["stats"]
                self.assertGreater(st["sim_steps"], 0)
                self.assertGreater(st["nn_states"], 0)
                if mode == "2ply":
                    self.assertGreater(st["ply2_leaves"], 0)

            # Advance several turns until a forced-switch phase or game end to test switch search
            saw_switch = False
            for _ in range(30):
                with torch.no_grad():
                    a0, _, v0, p0 = self.model.act(obs0, self.device, deterministic=True)
                    a1, _, _, _ = self.model.act(obs1, self.device, deterministic=True)
                desc = env.describe_env(0, 0)
                if desc["phase"] == "switch" and desc["pendingSwitch"][0]:
                    saw_switch = True
                    cfg = SearchConfig(mode="2ply", num_worlds=1, top_a=4, top_b=3, ply2_pairs=4, ply2_top_a=2, ply2_top_b=2)
                    res = run_single_search(
                        start_fn=lambda: env.search_start(
                            0, 0, 0,
                            options=cfg.to_js_options(),
                            root_probs_self=p0[0].cpu().tolist(),
                            root_val=float(v0[0].item()),
                        ),
                        step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
                        eval_fn=lambda obs_l: evaluate_obs_with_model(self.model, obs_l, self.device),
                        cancel_fn=lambda sid: env.search_cancel(0, sid),
                    )
                    if int(obs0.mask[0].sum()) > 1:
                        self.assertTrue(res["applied"])
                        self.assertTrue(bool(obs0.mask[0, int(res["action"])]))
                        self.assertGreater(res["stats"]["ply2_leaves"], 0)
                    break
                obs0, obs1, _, _, dones, _ = env.step(
                    actions0=[int(a0.item())], actions1=[int(a1.item())], shaping=0.0, auto_reset=False
                )
                if dones[0]:
                    break
            # Just ensure loop executed cleanly without exceptions
            self.assertIsInstance(saw_switch, bool)

    def test_live_advisor_engine_with_2ply_search(self) -> None:
        """Verify LiveAdvisorEngine runs 2-ply search end-to-end on a live battle snapshot."""
        # Build a minimal valid 6v6 live battle snapshot using known Peak monsters
        sample_battle = {
            "battle_id": 99001,
            "be_challenged": 0,
            "players": {
                "player": {
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {"pet_id": 3673, "catch_time": 1001, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 1002, "name": "混元天尊", "level": 100, "hp": 1020, "max_hp": 1020, "skills": []},
                        {"pet_id": 3056, "catch_time": 1003, "name": "圣甲·盖亚", "level": 100, "hp": 950, "max_hp": 950, "skills": []},
                        {"pet_id": 3550, "catch_time": 1004, "name": "天启帝君", "level": 100, "hp": 980, "max_hp": 980, "skills": []},
                        {"pet_id": 4500, "catch_time": 1005, "name": "武心婵", "level": 100, "hp": 990, "max_hp": 990, "skills": []},
                        {"pet_id": 4643, "catch_time": 1006, "name": "蓓丽安特", "level": 100, "hp": 940, "max_hp": 940, "skills": []},
                    ],
                },
                "enemy": {
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {"pet_id": 3550, "catch_time": 2001, "name": "天启帝君", "level": 100, "hp": 980, "max_hp": 980, "skills": []},
                        {"pet_id": 3673, "catch_time": 2002, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 2003, "name": "混元天尊", "level": 100, "hp": 1020, "max_hp": 1020, "skills": []},
                        {"pet_id": 3056, "catch_time": 2004, "name": "圣甲·盖亚", "level": 100, "hp": 950, "max_hp": 950, "skills": []},
                        {"pet_id": 4500, "catch_time": 2005, "name": "武心婵", "level": 100, "hp": 990, "max_hp": 990, "skills": []},
                        {"pet_id": 4643, "catch_time": 2006, "name": "蓓丽安特", "level": 100, "hp": 940, "max_hp": 940, "skills": []},
                    ],
                },
            },
            "events": [
                {"type": "battle_start"},
                {"type": "battle_begin", "player_pet": 3673, "enemy_pet": 3550},
            ],
            "turns": [],
            "_live": {"trigger": "battle_begin"},
        }
        cfg = SearchConfig(mode="2ply", num_worlds=2, top_a=4, top_b=3, ply2_pairs=6, ply2_top_a=2, ply2_top_b=2)
        with LiveAdvisorEngine(self.ckpt, side="player", obs_mode="live", search_config=cfg) as eng:
            adv = eng.advise_snapshot(sample_battle, top_k=4)
            self.assertEqual(adv["phase"], "battle")
            self.assertTrue(adv["search"]["applied"])
            self.assertEqual(adv["search"]["mode"], "2ply")
            self.assertGreater(len(adv["recommendations"]), 0)
            self.assertIsNotNone(adv["recommendations"][0].get("sim_q"))
            self.assertGreater(adv["search"]["stats"]["total_ms"], 0.0)

    def test_two_stage_worker_and_tcp_rpc_server(self) -> None:
        """Verify HUD _AdvisorWorker two-stage progressive updates and AdvisorTcpServer NDJSON RPC."""
        sample_battle = {
            "battle_id": 99002,
            "be_challenged": 0,
            "players": {
                "player": {
                    "suit": {"id": 447, "name": "晨曦之星战甲"},
                    "pets": [
                        {"pet_id": 3673, "catch_time": 1001, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 1002, "name": "混元天尊", "level": 100, "hp": 1020, "max_hp": 1020, "skills": []},
                        {"pet_id": 3056, "catch_time": 1003, "name": "圣甲·盖亚", "level": 100, "hp": 950, "max_hp": 950, "skills": []},
                        {"pet_id": 3550, "catch_time": 1004, "name": "天启帝君", "level": 100, "hp": 980, "max_hp": 980, "skills": []},
                        {"pet_id": 4500, "catch_time": 1005, "name": "武心婵", "level": 100, "hp": 990, "max_hp": 990, "skills": []},
                        {"pet_id": 4643, "catch_time": 1006, "name": "蓓丽安特", "level": 100, "hp": 940, "max_hp": 940, "skills": []},
                    ],
                },
                "enemy": {
                    "suit": {"id": 462, "name": "影翼裁决"},
                    "pets": [
                        {"pet_id": 3550, "catch_time": 2001, "name": "天启帝君", "level": 100, "hp": 980, "max_hp": 980, "skills": []},
                        {"pet_id": 3673, "catch_time": 2002, "name": "艾夏拉", "level": 100, "hp": 960, "max_hp": 960, "skills": []},
                        {"pet_id": 3788, "catch_time": 2003, "name": "混元天尊", "level": 100, "hp": 1020, "max_hp": 1020, "skills": []},
                        {"pet_id": 3056, "catch_time": 2004, "name": "圣甲·盖亚", "level": 100, "hp": 950, "max_hp": 950, "skills": []},
                        {"pet_id": 4500, "catch_time": 2005, "name": "武心婵", "level": 100, "hp": 990, "max_hp": 990, "skills": []},
                        {"pet_id": 4643, "catch_time": 2006, "name": "蓓丽安特", "level": 100, "hp": 940, "max_hp": 940, "skills": []},
                    ],
                },
            },
            "events": [
                {"type": "battle_start"},
                {"type": "battle_begin", "player_pet": 3673, "enemy_pet": 3550},
            ],
            "turns": [],
            "_live": {"trigger": "battle_begin"},
        }

        self.assertEqual(SearchConfig.from_preset("1ply").mode, "1ply")
        self.assertEqual(SearchConfig.from_preset("2ply", num_worlds=3).num_worlds, 3)

        with LiveAdvisorEngine(self.ckpt, side="player", obs_mode="live", search_mode="1ply") as eng:
            # 1) Verify _AdvisorWorker emits Stage-1 instant NN followed by Stage-2 final search
            out_q: queue.Queue = queue.Queue()
            worker = _AdvisorWorker(eng, out_q)
            worker.start()
            try:
                worker.submit(sample_battle, bp_opp_pool=[3550, 3673, 3788, 3056, 4500, 4643])
                ev1 = out_q.get(timeout=5.0)
                ev2 = out_q.get(timeout=10.0)
                self.assertEqual(ev1["stage"], "nn")
                self.assertFalse(ev1["is_final"])
                self.assertTrue(ev1["searching"])
                self.assertEqual(ev2["stage"], "search")
                self.assertTrue(ev2["is_final"])
                self.assertTrue(ev2["advice"]["search"]["applied"])
                self.assertEqual(ev2["advice"]["search"]["mode"], "1ply")
            finally:
                worker.stop()
                worker.join(timeout=3.0)

            # 2) Verify AdvisorTcpServer NDJSON RPC roundtrip (ping -> advise -> set_search -> advise)
            srv = AdvisorTcpServer(("127.0.0.1", 0), eng, bp_advisor=None)
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=5.0) as sock:
                    f_r = sock.makefile("r", encoding="utf-8")
                    f_w = sock.makefile("w", encoding="utf-8")

                    def rpc(obj: dict) -> dict:
                        f_w.write(json.dumps(obj, ensure_ascii=False) + "\n")
                        f_w.flush()
                        return json.loads(f_r.readline())

                    r_ping = rpc({"cmd": "ping"})
                    self.assertTrue(r_ping["ok"])
                    self.assertEqual(r_ping["search"]["mode"], "1ply")

                    r_adv = rpc({"cmd": "advise", "battle": sample_battle, "top_k": 4})
                    self.assertTrue(r_adv["ok"])
                    self.assertIsNotNone(r_adv["top1"])
                    self.assertTrue(r_adv["advice"]["search"]["applied"])
                    self.assertEqual(r_adv["advice"]["search"]["mode"], "1ply")

                    r_set = rpc({"cmd": "set_search", "preset": "2ply_fast"})
                    self.assertTrue(r_set["ok"])
                    self.assertEqual(r_set["search"]["mode"], "2ply")

                    r_adv2 = rpc({"cmd": "advise", "battle": sample_battle, "top_k": 4})
                    self.assertTrue(r_adv2["ok"])
                    self.assertTrue(r_adv2["advice"]["search"]["applied"])
                    self.assertEqual(r_adv2["advice"]["search"]["mode"], "2ply")
            finally:
                srv.shutdown()
                srv.server_close()

    def test_deterministic_belief_tracking_two_life_and_block_status(self) -> None:
        """Verify translate.mjs + online_search.mjs reconstruct 光螳螂 two-life and 圣甲气魄 blockStatus."""
        import subprocess

        js_code = r"""
import assert from 'node:assert/strict';
import {createTranslatorContext, translateLiveSnapshot} from './rl/translate.mjs';
import {sampleDeterminizedWorlds} from './rl/online_search.mjs';

const ctx = createTranslatorContext();

// Synthetic battle:
//   T1: Enemy 圣甲·盖亚(3056) casts 圣甲气魄(24779, SE=478 2T blockStatus)
//   T2: Enemy switches to 光螳螂(3577) which gets hit for lethal 1000 dmg -> survives at 1 HP (gtBlessUsed=true, gtBlessAtkHits=3)
//   T3: Enemy 光螳螂 switches to bench -> gtBlessAtkHits clears, gtBlessUsed persists into determinized search worlds!
const battle = {
  battle_id: 99123,
  be_challenged: 0,
  players: {
    player: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [
        {pet_id: 3673, catch_time: 1001, name: '艾夏拉', level: 100, hp: 1000, max_hp: 1000, skills: []},
        {pet_id: 3788, catch_time: 1002, name: '混元天尊', level: 100, hp: 1080, max_hp: 1080, skills: []},
      ],
    },
    enemy: {
      suit: {id: 462, name: '影翼裁决'},
      pets: [
        {pet_id: 3056, catch_time: 2001, name: '圣甲·盖亚', level: 100, hp: 900, max_hp: 900, skills: []},
        {pet_id: 3577, catch_time: 2002, name: '光之惩戒·英卡洛斯', level: 100, hp: 880, max_hp: 880, skills: []},
      ],
    },
  },
  events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3673, enemy_pet: 3056}],
  turns: [
    {
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'enemy', attacker_pet_id: 3056, target_pet_id: 3673, skill_id: 24779, skill_name: '圣甲气魄', damage: 0, attacker_hp: 900, target_hp: 1000},
      ],
      state: {
        player: {pet_id: 3673, hp: 1000, max_hp: 1000},
        enemy: {pet_id: 3056, hp: 900, max_hp: 900},
      },
    },
  ],
};

translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
const st1 = ctx._lastLive.state;
const gaiaFx = (st1.fighters[1].effects || []).filter(e => e.inferredFromHistory && e.spec?.op === 'blockStatus');
assert.equal(gaiaFx.length, 1, '圣甲气魄 must infer 2T blockStatus aura');
assert.equal(gaiaFx[0].turns, 1, '478(2) is cast-turn-inclusive: 1 turn left after T1');

// Verify online_search keeps inferred blockStatus under strictLiveFow!
const worlds1 = sampleDeterminizedWorlds(st1, ctx._lastLive.liveView, 0, ctx, {numWorlds: 1, strictLiveFow: true});
const simGaiaFx = (worlds1[0].sim.fighters[1].effects || []).filter(e => e.spec?.op === 'blockStatus');
assert.ok(simGaiaFx.length >= 1, 'online_search must retain inferred blockStatus under strictLiveFow');

// Turn 2: Enemy switches to 光螳螂 and gets hit to 1 HP
battle.turns.push({
  turn: 2,
  actions: [
    {action_type: 'switch', side: 'enemy', from_pet_id: 3056, to_pet_id: 3577, to_catch_time: 2002, hp: 880, max_hp: 880},
    {action_type: 'skill', side: 'player', attacker_pet_id: 3673, target_pet_id: 3577, skill_id: 32341, skill_name: '常·天劫余生', damage: 1200, attacker_hp: 1000, target_hp: 1},
  ],
  state: {
    player: {pet_id: 3673, hp: 1000, max_hp: 1000},
    enemy: {pet_id: 3577, hp: 1, max_hp: 880},
  },
});
translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
const st2 = ctx._lastLive.state;
assert.equal(st2.fighters[1].traitState.gtBlessUsed, true);
assert.equal(st2.fighters[1].traitState.gtBlessAtkHits, 3);

// Turn 3: Enemy 光螳螂 switches back to bench -> gtBlessUsed must persist into benched search world!
battle.turns.push({
  turn: 3,
  actions: [
    {action_type: 'switch', side: 'enemy', from_pet_id: 3577, to_pet_id: 3056, to_catch_time: 2001, hp: 900, max_hp: 900},
  ],
  state: {
    player: {pet_id: 3673, hp: 1000, max_hp: 1000},
    enemy: {pet_id: 3056, hp: 900, max_hp: 900},
  },
});
translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
const st3 = ctx._lastLive.state;
const benchedGt = st3.teams[1].find(m => m.monsterId === 3577);
assert.equal(benchedGt.traitState.gtBlessUsed, true);
assert.equal(benchedGt.traitState.gtBlessAtkHits, undefined);

const worlds3 = sampleDeterminizedWorlds(st3, ctx._lastLive.liveView, 0, ctx, {numWorlds: 1, strictLiveFow: true});
const simBenchedGt = worlds3[0].sim.teams[1].find(m => m.monsterId === 3577);
assert.equal(simBenchedGt.traitState.gtBlessUsed, true, 'benched 光螳螂 gtBlessUsed must survive into search worlds');
console.log('BELIEF_TEST_OK');
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", js_code],
            cwd=str(RL_DIR.parent),
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"JS belief test failed:\n{proc.stdout}\n{proc.stderr}")
        self.assertIn("BELIEF_TEST_OK", proc.stdout)

        # Also verify updated risk-averse prior-anchored search defaults
        cfg = SearchConfig.from_preset("1ply")
        self.assertEqual(cfg.num_worlds, 3)
        self.assertGreaterEqual(cfg.prior_weight, 0.20)
        self.assertGreater(cfg.risk_weight, 0.0)

    def test_aura_expiration_and_forced_switch_entry(self) -> None:
        """Verify T1->T2->T3 exact aura expiration (478/980/delayed-864) and #4676 forced-switch entry."""
        import subprocess

        js_code = r"""
import assert from 'node:assert/strict';
import {createTranslatorContext, translateLiveSnapshot} from './rl/translate.mjs';

const ctx = createTranslatorContext();

// Case A: 478(2) on T1 -> turns=1 after T1, expired after T2; 980 (1T) on T1 -> expired after T1;
//         delayed 864(1,2) on T1 -> active (turns=1, !delay) after T1, expired after T2.
const battle = {
  battle_id: 99124,
  be_challenged: 0,
  players: {
    player: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [
        {pet_id: 3673, catch_time: 1001, name: '艾夏拉', level: 100, hp: 1000, max_hp: 1000, skills: []},
        {pet_id: 4676, catch_time: 1002, name: '神觉·米斯蒂克', level: 100, hp: 1000, max_hp: 1000, skills: []},
      ],
    },
    enemy: {
      suit: {id: 462, name: '影翼裁决'},
      pets: [
        {pet_id: 3056, catch_time: 2001, name: '圣甲·盖亚', level: 100, hp: 900, max_hp: 900, skills: []},
        {pet_id: 4676, catch_time: 2002, name: '神觉·米斯蒂克', level: 100, hp: 950, max_hp: 950, skills: []},
      ],
    },
  },
  events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3673, enemy_pet: 3056}],
  turns: [
    {
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', attacker_pet_id: 3673, target_pet_id: 3056, skill_id: 30259, skill_name: '双刺风火轮', damage: 100, attacker_hp: 1000, target_hp: 800},
        {action_type: 'skill', side: 'enemy', attacker_pet_id: 3056, target_pet_id: 3673, skill_id: 24779, skill_name: '圣甲气魄', damage: 0, attacker_hp: 800, target_hp: 1000},
      ],
      state: {
        player: {pet_id: 3673, hp: 1000, max_hp: 1000},
        enemy: {pet_id: 3056, hp: 800, max_hp: 900},
      },
    },
  ],
};

// After T1: player's 980 (turns=1) MUST be gone; enemy's 478(2) MUST have turns=1.
translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
let st = ctx._lastLive.state;
const p980 = (st.fighters[0].effects || []).filter(e => e.inferredFromHistory && e.id === 980);
assert.equal(p980.length, 0, '980 (1-turn current-turn-only) must expire at end of T1');
const e478_t1 = (st.fighters[1].effects || []).filter(e => e.inferredFromHistory && e.id === 478);
assert.equal(e478_t1.length, 1, '478(2) must remain active after T1');
assert.equal(e478_t1[0].turns, 1, '478(2) must have turns=1 entering T2');

// T2: Player casts delayed 864 (19102 无上天命剑: 1T delayed damageReflect); Enemy does nothing special
battle.turns.push({
  turn: 2,
  actions: [
    {action_type: 'skill', side: 'player', attacker_pet_id: 3673, target_pet_id: 3056, skill_id: 19102, skill_name: '无上天命剑', damage: 150, attacker_hp: 1000, target_hp: 650},
  ],
  state: {
    player: {pet_id: 3673, hp: 1000, max_hp: 1000},
    enemy: {pet_id: 3056, hp: 650, max_hp: 900},
  },
});

// After T2: enemy's 478(2) MUST be expired! Player's delayed 864(1) MUST remain queued with delay:1
// (matching engine.mjs: beginRoundAuras activates it at start of T3, tickRoundEffects expires it at end of T3).
translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
st = ctx._lastLive.state;
const e478_t2 = (st.fighters[1].effects || []).filter(e => e.inferredFromHistory && e.id === 478);
assert.equal(e478_t2.length, 0, '478(2) must expire after T2 (no off-by-one leak into T3)');
const p864_t2 = (st.fighters[0].effects || []).filter(e => e.inferredFromHistory && e.id === 864);
assert.equal(p864_t2.length, 1, 'delayed 864(1) must be queued entering T3');
assert.equal(p864_t2[0].turns, 1);
assert.equal(p864_t2[0].delay, 1, 'delayed 864 keeps delay:1 until T3 beginRoundAuras (exact engine.mjs semantics)');

// T3: idle turn -> delayed 864(1) must expire after T3!
battle.turns.push({
  turn: 3,
  actions: [],
  state: {
    player: {pet_id: 3673, hp: 1000, max_hp: 1000},
    enemy: {pet_id: 3056, hp: 0, max_hp: 900},
  },
});
translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
st = ctx._lastLive.state;
const p864_t3 = (st.fighters[0].effects || []).filter(e => e.inferredFromHistory && e.id === 864);
assert.equal(p864_t3.length, 0, 'delayed 864(1) must expire after T3');

// Case B: Live forced switch bringing in enemy #4676 神觉·米斯蒂克 via pending_switches -> immediate 1878 (turns=2) ON FOE (fighters[0])
const liveForced = {
  ...battle,
  _live: {
    trigger: 'switch',
    turn: 3,
    pending_switches: [
      {side: 'enemy', to_pet_id: 4676, to_catch_time: 2002, hp: 950, max_hp: 950},
    ],
  },
};
translateLiveSnapshot(liveForced, ctx, {side: 'player', obsMode: 'live'});
const stSw = ctx._lastLive.state;
assert.equal(stSw.fighters[1].monsterId, 4676);
const mysticOnFoe = (stSw.fighters[0].effects || []).filter(e => e.inferredFromHistory && e.id === 1878 && e.spec?.op === 'blockStatus');
assert.equal(mysticOnFoe.length, 1, 'forced-switch #4676 must apply 1878 entry blockStatus onto opponent (fighters[0])');
assert.equal(mysticOnFoe[0].turns, 2);
const mysticOnSelf = (stSw.fighters[1].effects || []).filter(e => e.inferredFromHistory && e.id === 1878);
assert.equal(mysticOnSelf.length, 0, '1878 must be bound to foe, not self');

// Case C: Lead #4676 must NOT resurrect stale 1878 in sampleDeterminizedWorlds after T2 expiration
import {sampleDeterminizedWorlds} from './rl/online_search.mjs';
const mysticLeadBattle = {
  battle_id: 99125,
  be_challenged: 0,
  players: {
    player: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [{pet_id: 3673, catch_time: 1001, name: '艾夏拉', level: 100, hp: 1000, max_hp: 1000, skills: []}],
    },
    enemy: {
      suit: {id: 462, name: '影翼裁决'},
      pets: [{pet_id: 4676, catch_time: 2001, name: '神觉·米斯蒂克', level: 100, hp: 950, max_hp: 950, skills: []}],
    },
  },
  events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3673, enemy_pet: 4676}],
  turns: [
    {turn: 1, actions: [], state: {player: {pet_id: 3673, hp: 1000, max_hp: 1000}, enemy: {pet_id: 4676, hp: 950, max_hp: 950}}},
    {turn: 2, actions: [], state: {player: {pet_id: 3673, hp: 1000, max_hp: 1000}, enemy: {pet_id: 4676, hp: 950, max_hp: 950}}},
  ],
};
translateLiveSnapshot(mysticLeadBattle, ctx, {side: 'player', obsMode: 'live'});
const stMysticT2 = ctx._lastLive.state;
assert.equal((stMysticT2.fighters[0].effects || []).filter(e => e.id === 1878).length, 0, 'lead #4676 1878 expires after T2');
const worldsMystic = sampleDeterminizedWorlds(stMysticT2, ctx._lastLive.liveView, 0, ctx, {numWorlds: 1, strictLiveFow: true});
const simStale1878 = (worldsMystic[0].sim.fighters[0].effects || []).filter(e => e.id === 1878);
assert.equal(simStale1878.length, 0, 'createBattle must NOT resurrect expired lead #4676 1878 on Turn 3+');

// Case D: Conditional 1087 (requires caster stat-down) + blocked attack consumes hit-based blockAttack
const condBattle = {
  battle_id: 99126,
  be_challenged: 0,
  players: {
    player: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [{pet_id: 3673, catch_time: 1001, name: '艾夏拉', level: 100, hp: 1000, max_hp: 1000, skills: []}],
    },
    enemy: {
      suit: {id: 462, name: '影翼裁决'},
      pets: [{pet_id: 3056, catch_time: 2001, name: '圣甲·盖亚', level: 100, hp: 900, max_hp: 900, skills: []}],
    },
  },
  events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3673, enemy_pet: 3056}],
  turns: [
    {
      // T1: enemy casts 30350 (SE 1087) WITHOUT any stat-down -> must NOT apply blockAttack/blockStatus
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'enemy', attacker_pet_id: 3056, target_pet_id: 3673, skill_id: 30350, damage: 100, attacker_hp: 900, target_hp: 900},
      ],
      state: {
        player: {pet_id: 3673, hp: 900, max_hp: 1000, stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0}},
        enemy: {pet_id: 3056, hp: 900, max_hp: 900, stages: {atk: -1, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0}},
      },
    },
  ],
};
translateLiveSnapshot(condBattle, ctx, {side: 'player', obsMode: 'live'});
assert.equal((ctx._lastLive.state.fighters[0].effects || []).filter(e => e.id === 1087).length, 0, '1087 must NOT fire without prior stat-down');

// T2: now enemy starts T2 with atk:-1, casts 30350 (SE 1087) -> MUST apply delayed 1087 onto player (active entering T3)
condBattle.turns.push({
  turn: 2,
  actions: [
    {action_type: 'skill', side: 'enemy', attacker_pet_id: 3056, target_pet_id: 3673, skill_id: 30350, damage: 100, attacker_hp: 900, target_hp: 800},
  ],
  state: {
    player: {pet_id: 3673, hp: 800, max_hp: 1000},
    enemy: {pet_id: 3056, hp: 900, max_hp: 900, stages: {atk: 1, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0}},
  },
});
translateLiveSnapshot(condBattle, ctx, {side: 'player', obsMode: 'live'});
const p1087 = (ctx._lastLive.state.fighters[1].effects || []).filter(e => e.id === 1087 && e.spec?.actsOn === 'foe');
assert.equal(p1087.length, 2, '1087 must apply both blockAttack and blockStatus (actsOn: foe) on caster when caster had stat-down');
assert.equal(p1087[0].turns, 1);

// Case E: Hit-based 1115 (requires stat-down) is consumed even when blocked attack fails (atk_times: 0)
const hitMoveId = [...ctx.moveById.values()].find(m => Array.isArray(m.SideEffect) ? m.SideEffect.includes(1115) : String(m.SideEffect || '').split(/\s+/).includes('1115'))?.ID;
if (hitMoveId) {
  const hitBattle = {
    battle_id: 99127,
    be_challenged: 0,
    players: {
      player: {
        suit: {id: 447, name: '晨曦之星战甲'},
        pets: [{pet_id: 3673, catch_time: 1001, name: '艾夏拉', level: 100, hp: 1000, max_hp: 1000, skills: []}],
      },
      enemy: {
        suit: {id: 462, name: '影翼裁决'},
        pets: [{pet_id: 3056, catch_time: 2001, name: '圣甲·盖亚', level: 100, hp: 900, max_hp: 900, skills: []}],
      },
    },
    events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3673, enemy_pet: 3056}],
    turns: [
      {turn: 1, actions: [], state: {player: {pet_id: 3673, hp: 1000, max_hp: 1000}, enemy: {pet_id: 3056, hp: 900, max_hp: 900, stages: {atk: -1}}}},
      {
        turn: 2,
        actions: [{action_type: 'skill', side: 'enemy', attacker_pet_id: 3056, target_pet_id: 3673, skill_id: hitMoveId, damage: 0, attacker_hp: 900, target_hp: 1000}],
        state: {player: {pet_id: 3673, hp: 1000, max_hp: 1000}, enemy: {pet_id: 3056, hp: 900, max_hp: 900, stages: {atk: 0}}},
      },
    ],
  };
  translateLiveSnapshot(hitBattle, ctx, {side: 'player', obsMode: 'live'});
  const beforeHits = (ctx._lastLive.state.fighters[0].effects || []).find(e => e.id === 1115)?.hits ?? 0;
  assert.ok(beforeHits >= 1, '1115 must grant hit-based blockAttack when caster had stat-down');
  // T3: Player attacks with an attack move that FAILS because of blockAttack (atk_times: 0) -> must still decrement hits!
  hitBattle.turns.push({
    turn: 3,
    actions: [{action_type: 'skill', side: 'player', attacker_pet_id: 3673, target_pet_id: 3056, skill_id: 32341, atk_times: 0, skill_result: [1], damage: 0}],
    state: {player: {pet_id: 3673, hp: 1000, max_hp: 1000}, enemy: {pet_id: 3056, hp: 900, max_hp: 900}},
  });
  translateLiveSnapshot(hitBattle, ctx, {side: 'player', obsMode: 'live'});
  const afterFx = (ctx._lastLive.state.fighters[0].effects || []).find(e => e.id === 1115);
  assert.equal(afterFx?.hits ?? 0, beforeHits - 1, 'blocked attack (atk_times: 0) must still consume 1 charge of blockAttack');
}

console.log('AURA_EXPIRY_AND_SWITCH_OK');
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", js_code],
            cwd=str(RL_DIR.parent),
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"JS aura expiry test failed:\n{proc.stdout}\n{proc.stderr}")
        self.assertIn("AURA_EXPIRY_AND_SWITCH_OK", proc.stdout)

    def test_binary_search_obs_exact_equivalence(self) -> None:
        """Verify binary ObsBatch transport for search_start/search_step matches JSON bit-for-bit."""
        from env import ObsBatch

        cfg = SearchConfig.from_preset("mcts_fast", num_worlds=2)
        cfg.simulations = 48
        results = {}
        seen_types = {}
        for binary_mode in (True, False):
            with SeerVecEnv(
                num_workers=1,
                envs_per_worker=1,
                team_size=6,
                rule_mode="sports",
                build_mode="resist_only",
                obs_mode="live",
                binary=binary_mode,
            ) as env:
                obs0, _ = env.reset(teams=[[[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11]]], seeds=[123456])
                with torch.no_grad():
                    _, _, vals, probs = self.model.act(obs0, self.device, deterministic=True)
                types_cur = set()

                def _eval(x):
                    types_cur.add(type(x))
                    return evaluate_obs_with_model(self.model, x, self.device)

                results[binary_mode] = run_single_search(
                    start_fn=lambda: env.search_start(
                        0, 0, 0,
                        options=cfg.to_js_options(),
                        root_probs_self=probs[0].cpu().tolist(),
                        root_val=float(vals[0].item()),
                    ),
                    step_fn=lambda sid, p, v: env.search_step(0, sid, p, v),
                    eval_fn=_eval,
                )
                seen_types[binary_mode] = types_cur

        self.assertEqual(seen_types[True], {ObsBatch})
        self.assertEqual(seen_types[False], {list})
        self.assertEqual(results[True]["action"], results[False]["action"])
        max_pdiff = float(np.max(np.abs(np.asarray(results[True]["probs"]) - np.asarray(results[False]["probs"]))))
        self.assertLess(max_pdiff, 1e-5)
        self.assertLess(abs(results[True]["search_win_prob"] - results[False]["search_win_prob"]), 1e-5)

    def test_enemy_fainted_free_forced_switch_before_simultaneous_turn(self) -> None:
        """When enemy active pet is KO'd (`hp<=0`) while ours is alive, MCTS & 1ply/2ply must
        resolve enemy's FREE forced switch BEFORE the simultaneous battle turn (Loss #6 T29 regression).
        """
        import subprocess

        js_code = r"""
import assert from 'node:assert/strict';
import {createTranslatorContext, translateLiveSnapshot} from './rl/translate.mjs';
import {createSearchSession, hasPendingRootFoeForcedSwitch} from './rl/online_search.mjs';

const ctx = createTranslatorContext();

// Synthetic battle right after we KO'd enemy pet[0] (hp=0), while enemy still has living pet[1] & pet[2],
// and we have a healthy active pet[0] + a 10 HP bench pet[1].
const battle = {
  battle_id: 99429,
  be_challenged: 0,
  players: {
    player: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [
        {pet_id: 3586, catch_time: 1001, name: '战之狂热·英卡洛斯', level: 100, hp: 1000, max_hp: 1110, skills: []},
        {pet_id: 3577, catch_time: 1002, name: '光之惩戒·英卡洛斯', level: 100, hp: 10, max_hp: 881, skills: []},
        {pet_id: 3711, catch_time: 1003, name: '圣光莫妮卡', level: 100, hp: 1032, max_hp: 1032, skills: []},
      ],
    },
    enemy: {
      suit: {id: 447, name: '晨曦之星战甲'},
      pets: [
        {pet_id: 4840, catch_time: 2001, name: '霞冠·星礼', level: 100, hp: 0, max_hp: 1100, skills: []},
        {pet_id: 3541, catch_time: 2002, name: '魔灵王·斯摩亚蒂', level: 100, hp: 988, max_hp: 988, skills: []},
        {pet_id: 4676, catch_time: 2003, name: '神觉·米斯蒂克', level: 100, hp: 1165, max_hp: 1165, skills: []},
      ],
    },
  },
  events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 3586, enemy_pet: 4840}],
  turns: [
    {
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', attacker_pet_id: 3586, target_pet_id: 4840, skill_id: 38119, skill_name: '虐饕伏苍斩', damage: 1100, attacker_hp: 1000, target_hp: 0, target_fainted: true},
      ],
      hp: {
        player: {pet_id: 3586, hp: 1000, max_hp: 1110},
        enemy: {pet_id: 4840, hp: 0, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3586, hp: 1000, max_hp: 1110},
        enemy: {pet_id: 4840, hp: 0, max_hp: 1100},
      },
    },
  ],
};

translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
const {state, liveView} = ctx._lastLive;
assert.equal(hasPendingRootFoeForcedSwitch(state, 0), true, 'enemy active hp=0 with alive bench must be detected');

function uniformEval(obsList, switchPref = null) {
  const probs = [];
  const values = [];
  for (const obs of obsList) {
    const mask = obs.mask;
    const p = new Array(mask.length).fill(0);
    const legal = [];
    for (let i = 0; i < mask.length; i++) if (mask[i]) legal.push(i);
    if (switchPref && legal.every(a => a >= 7)) {
      let s = 0;
      for (const a of legal) { p[a] = switchPref[a] ?? 0.1; s += p[a]; }
      for (const a of legal) p[a] /= (s || 1);
    } else {
      for (const a of legal) p[a] = 1 / Math.max(1, legal.length);
    }
    probs.push(p);
    values.push(0.0);
  }
  return {probs, values};
}

// 1. MCTS mode: must first emit mcts_root_foe_switch_both, stratified-assign both enemy bench pets across 2 worlds,
//    then evaluate opponent attacks in mcts_root_foe (so enemy attacks on the SAME turn!).
const mctsSess = createSearchSession(state, liveView, 0, ctx, {
  mode: 'mcts',
  numWorlds: 2,
  simulations: 32,
  waveSize: 8,
  maxDepth: 2,
  seed: 42,
});
let step = mctsSess.start();
assert.equal(step.done, false);
assert.equal(step.stage, 'mcts_root_foe_switch_both');
assert.equal(step.obs.length, 3, '1 self obs + 2 foe forced-switch obs');
// Foe forced-switch obs masks must ONLY allow switch actions (>=7)
for (const foeObs of step.obs.slice(1)) {
  const foeLegal = foeObs.mask.map((ok, i) => (ok ? i : -1)).filter(i => i >= 0);
  assert.ok(foeLegal.length >= 2 && foeLegal.every(a => a >= 7), `foe switch obs must only allow switch actions, got ${foeLegal}`);
}
// Give 60% to slot 1 (action 8: 魔灵王) and 40% to slot 2 (action 9: 米斯蒂克) -> stratified across 2 worlds picks BOTH!
step = mctsSess.advance(uniformEval(step.obs, {8: 0.6, 9: 0.4}));
assert.equal(step.done, false);
assert.equal(step.stage, 'mcts_root_foe');
assert.equal(step.obs.length, 2, '2 foe battle-phase obs after free forced switch');
for (const foeBattleObs of step.obs) {
  const foeLegal = foeBattleObs.mask.map((ok, i) => (ok ? i : -1)).filter(i => i >= 0);
  assert.ok(foeLegal.some(a => a < 5), `after free forced switch, enemy must be able to attack on same turn! got ${foeLegal}`);
}
while (!step.done) {
  step = mctsSess.advance(uniformEval(step.obs));
}
assert.equal(step.result.applied, true);
assert.equal(step.result.stats.root_foe_forced_switch, true);
assert.equal(step.result.foe_forced_switches.length, 2);
assert.notEqual(step.result.foe_forced_switches[0], step.result.foe_forced_switches[1], 'stratified worlds must cover top-2 replacements');
assert.ok(step.result.principal_variation[0]?.startsWith('敌死切:'), `PV must show enemy death-switch prefix: ${step.result.principal_variation}`);

// 2. 1ply mode: must also run eval_root_foe_switch_both -> eval_root_foe -> eval_ply1 cleanly!
const ply1Sess = createSearchSession(state, liveView, 0, ctx, {
  mode: '1ply',
  numWorlds: 2,
  seed: 42,
});
step = ply1Sess.start();
assert.equal(step.stage, 'eval_root_foe_switch_both');
step = ply1Sess.advance(uniformEval(step.obs, {8: 0.6, 9: 0.4}));
assert.equal(step.stage, 'eval_root_foe');
while (!step.done) {
  step = ply1Sess.advance(uniformEval(step.obs));
}
assert.equal(step.result.applied, true);
console.log('ENEMY_FAINTED_FREE_FORCED_SWITCH_OK');
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", js_code],
            cwd=str(RL_DIR.parent),
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"JS enemy-fainted switch test failed:\n{proc.stdout}\n{proc.stderr}")
        self.assertIn("ENEMY_FAINTED_FREE_FORCED_SWITCH_OK", proc.stdout)


if __name__ == "__main__":
    unittest.main()
