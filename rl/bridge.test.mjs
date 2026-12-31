import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {isLegalSelection, loadReadyRoster, sampleMatchupTeams} from './roster.mjs';
import fs from 'node:fs';
import {
  FIXED_RESISTANCE_BY_ID,
  allowedArchetypesFor,
  fixedResistanceFor,
  buildPeakFighterConfig,
  sampleTeamBuildConfigs,
  SUIT_POOL,
  TITLE_POOL,
} from './builds.mjs';
import {resolveStatusId} from '../simulator/resistance.mjs';

function startBridge(envs = 16, teamSize = 1, extraArgs = []) {
  const proc = spawn(process.execPath, ['rl/bridge.mjs', '--envs', String(envs), '--team-size', String(teamSize), ...extraArgs], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = readline.createInterface({input: proc.stdout});
  const send = (obj) => new Promise((resolve, reject) => {
    const onErr = (chunk) => reject(new Error(chunk.toString()));
    proc.stderr.once('data', onErr);
    rl.once('line', (line) => {
      proc.stderr.off('data', onErr);
      resolve(JSON.parse(line));
    });
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });
  return {proc, send, close: () => { rl.close(); proc.kill(); }};
}

test('rl/bridge.mjs (1v1) loads READY roster, enforces sports pool, and runs high-throughput batches', async () => {
  const bridge = startBridge(16, 1);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.team_size, 1);
    assert.equal(info.rule_mode, 'sports');
    assert.equal(info.obs_mode, 'live');
    assert.ok(info.roster.length >= 12, `expected >=12 READY monsters, got ${info.roster.length}`);
    assert.deepEqual(info.dims, {
      global: 48, fighter: 183, action: 34, num_fighters: 2, num_actions: 7,
      history_len: 6, history: 20, history_ids: 4,
    });

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0.length, 16);
    assert.equal(reset.obs0[0].global.length, 48);
    assert.equal(reset.obs0[0].fighters.length, 2);
    assert.equal(reset.obs0[0].fighters[0].length, 183);
    assert.equal(reset.obs0[0].history.length, 6);
    assert.equal(reset.obs0[0].history[0].length, 20);
    assert.equal(reset.obs0[0].actions.length, 7);
    assert.equal(reset.obs0[0].actions[0].length, 34);
    assert.equal(reset.obs0[0].mask.length, 7);
    assert.ok(reset.obs0[0].global.every(Number.isFinite));

    let obs = reset.obs0;
    const t0 = performance.now();
    const steps = 40;
    let finished = 0;
    for (let s = 0; s < steps; s++) {
      const a0 = obs.map((o, i) => {
        const legal = o.mask.map((ok, idx) => ok ? idx : -1).filter(idx => idx >= 0);
        return legal[(i + s) % legal.length];
      });
      const res = await bridge.send({cmd: 'step_batch', actions0: a0, bot1: 'greedy'});
      assert.equal(res.ok, true, res.error || 'step_batch failed');
      obs = res.obs0;
      for (const d of res.dones) if (d) finished++;
      assert.ok(res.rewards0.every(Number.isFinite));
      assert.ok(res.obs0[0].fighters[0].every(Number.isFinite));
    }
    const dt = (performance.now() - t0) / 1000;
    const sps = Math.round((steps * 16) / dt);
    assert.ok(finished > 0, 'at least one 1v1 battle should terminate within 40 steps');
    console.log(`[rl/bridge 1v1] 1 worker x 16 envs: ${sps} env-steps/s (${finished} battles finished)`);
  } finally {
    bridge.close();
  }
});

test('rl/bridge.mjs (6v6) encodes 12 fighter tokens + 13 actions (with switching) and completes full 6v6 matches', async () => {
  const bridge = startBridge(8, 6);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.team_size, 6);
    assert.deepEqual(info.dims, {
      global: 48, fighter: 183, action: 34, num_fighters: 12, num_actions: 13,
      history_len: 6, history: 20, history_ids: 4,
    });

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0[0].fighters.length, 12);
    assert.equal(reset.obs0[0].actions.length, 13);
    assert.equal(reset.obs0[0].mask.length, 13);
    // Active slot cannot switch to self (even if Hunyuan expelled lead on Turn 0!)
    const actSlot = reset.obs0[0].fighters.slice(0, 6).findIndex(f => f[1] === 1);
    assert.ok(actSlot >= 0 && actSlot < 6);
    assert.equal(reset.obs0[0].mask[7 + actSlot], false);

    let obs = reset.obs0;
    let sawSwitchPhase = false;
    let finished = 0;
    for (let s = 0; s < 120; s++) {
      const a0 = obs.map((o, i) => {
        const legal = o.mask.map((ok, idx) => ok ? idx : -1).filter(idx => idx >= 0);
        if (o.global[11] > 0.5) sawSwitchPhase = true;
        // Pick attacking/switch actions deterministically so 6v6 matches finish quickly
        const skillLegal = legal.filter(x => x < 5);
        if (skillLegal.length) return skillLegal[(i + s) % skillLegal.length];
        return legal[(i + s) % legal.length];
      });
      const res = await bridge.send({cmd: 'step_batch', actions0: a0, bot1: 'greedy'});
      assert.equal(res.ok, true, res.error || '6v6 step_batch failed');
      obs = res.obs0;
      for (const d of res.dones) if (d) finished++;
      assert.ok(res.rewards0.every(Number.isFinite));
    }
    assert.ok(sawSwitchPhase, '6v6 battles should enter forced replacement switch phase');
    assert.ok(finished > 0, 'at least one 6v6 battle should finish within 120 steps');
    console.log(`[rl/bridge 6v6] 1 worker x 8 envs: finished=${finished} battles in 120 steps`);
  } finally {
    bridge.close();
  }
});

test('rl/roster.mjs enforces competitive sports restriction pool (限2<=2, 限3<=3) and supports wild mode', () => {
  const mk = (id, limit = null) => ({id, limit});
  const l2 = [mk(1, '限2'), mk(2, '限2'), mk(3, '限2')];
  const l3 = [mk(4, '限3'), mk(5, '限3'), mk(6, '限3'), mk(7, '限3')];
  const open = [mk(8), mk(9), mk(10)];

  assert.equal(isLegalSelection([...l2.slice(0, 2), ...l3.slice(0, 3), open[0]], 'sports'), true);
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...open.slice(0, 3)], 'sports'), false, '3 限2 illegal in sports');
  assert.equal(isLegalSelection([...l3.slice(0, 4), ...open.slice(0, 2)], 'sports'), false, '4 限3 illegal in sports');
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...l3.slice(0, 3)], 'wild'), true, 'wild mode allows >2 限2');
});

test('rl/bridge.mjs supports --build-mode random (2 suits x 3 titles x 5 archetypes x 6 core resistances)', async () => {
  const bridge = startBridge(4, 6, ['--build-mode', 'random']);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.build_mode, 'random');
    assert.deepEqual(info.build_spaces.suits, ['chenxi_zhixing', 'yingyi_caijue']);
    assert.equal(info.build_spaces.titles.length, 3);
    assert.equal(info.build_spaces.archetypes.length, 5);
    assert.equal(info.build_spaces.resistances.length, 6);

    const reset = await bridge.send({
      cmd: 'reset_batch',
      builds: [
        [
          {suit: 'yingyi_caijue', title: '星光铸就者', archetype: 'atk_spd', primaryRes: '睡眠', secondaryRes: '麻痹'},
          {suit: 'chenxi_zhixing', title: '神话', archetype: 'bulk', primaryRes: '疲惫', secondaryRes: '害怕'},
        ],
      ],
    });
    assert.equal(reset.ok, true);
    const f0 = reset.obs0[0].fighters[0];
    assert.equal(f0[64], 0, 'yingyi_caijue fighter should have chenxi bit 0');
    assert.equal(f0[65], 1, 'yingyi_caijue suit bit should be 1');
    assert.equal(reset.obs0[0].fighters[6][64], 1, 'foe chenxi_zhixing suit bit should be 1');
    assert.equal(reset.obs0[0].fighters[6][65], 0, 'foe chenxi_zhixing should have yingyi bit 0');
    assert.ok(f0[66] > 0.95, 'primary 睡眠 resistance feature should be ~1.0');
  } finally {
    bridge.close();
  }
});

test('rl/bridge.mjs supports bot0 vs bot1 with upgraded teacher and peak_script bots', async () => {
  const bridge = startBridge(2, 6);
  try {
    const reset = await bridge.send({cmd: 'reset_batch', seeds: [101, 102]});
    assert.equal(reset.ok, true);
    for (let s = 0; s < 5; s++) {
      const res = await bridge.send({cmd: 'step_batch', bot0: 'teacher', bot1: 'peak_script', auto_reset: false});
      assert.equal(res.ok, true, res.error || 'teacher vs peak_script step failed');
      assert.equal(res.rewards0.length, 2);
      assert.ok(res.rewards0.every(Number.isFinite));
      for (let i = 0; i < 2; i++) {
        assert.ok(Math.abs(res.rewards0[i] + res.rewards1[i]) < 1e-12, 'PBRS rewards must remain strictly zero-sum');
      }
    }
  } finally {
    bridge.close();
  }
});

test('rl/encoder.mjs exposes round-class auras in oracle mode and masks server-invisible auras in live FOW mode', async () => {
  const {encodeObservation, FIGHTER_DIM} = await import('./encoder.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const st = createBattle({
    seed: 11,
    mode: 'experimental',
    teams: [
      [structuredClone(roster[0].config), structuredClone(roster[1].config)],
      [structuredClone(roster[2].config), structuredClone(roster[3].config)],
    ],
  }, data);
  assert.equal(st.maxRounds, 49, 'team battles default to 49 rounds');
  st.fighters[0].attackImmuneHits = 1;
  st.fighters[0].mustCritHits = 1;
  st.fighters[0].effects = [
    {id: 48, kind: 'turn', turns: 4, immuneStatus: true},
    {id: 1435, kind: 'turn', turns: 2, spec: {op: 'blockStatus', chance: 100}},
    {id: 57, kind: 'turn', turns: 3, gate: 'skill', spec: {op: 'healFrac', a: 3}},
    {id: 801, kind: 'turn', turns: 2, delay: 1, spec: {op: 'healDealt', pct: 100}},
    {id: 864, kind: 'turn', turns: 2, spec: {op: 'damageReflect', divisor: 2}},
    {id: 776, kind: 'turn', turns: 2, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}},
    {id: 843, kind: 'turn', turns: 2, spec: {op: 'priority', a: 1}},
    {id: 60, kind: 'turn', turns: 2, spec: {op: 'fixed', a: 100}},
    {id: 433, kind: 'turn', turns: 2, spec: {op: 'stageVec', vec: [1, 0, 0, 0, 0, 0]}},
  ];
  st.fighters[1].effects = [
    {id: 478, kind: 'turn', turns: 3, spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}},
    {id: 679, kind: 'turn', turns: 2, bind: 'foe', spec: {op: 'healBlock'}},
    {id: 863, kind: 'turn', turns: 2, spec: {op: 'blockAttack', actsOn: 'foe'}},
  ];

  // 1. Oracle mode keeps full round-class aura visibility
  const obsOracle = encodeObservation(st, 0, {data, monsterVocab, moveVocab, moveById, teamSize: 2, obsMode: 'oracle'});
  const selfOracle = obsOracle.fighters[0];
  const foeOracle = obsOracle.fighters[2];
  assert.equal(selfOracle.length, FIGHTER_DIM);
  assert.equal(selfOracle[22], 1, 'oracle: status immunity visible');
  assert.equal(selfOracle[26], 1, 'oracle: target-bound self blockStatus visible');
  assert.equal(foeOracle[26], 1, 'oracle: caster-bound foe blockStatus visible');
  assert.equal(selfOracle[72], 0.75, 'oracle: turnHealTurns = 3/4');
  assert.equal(selfOracle[73], 1, 'oracle: healDealtActive visible even when delay:1 before next turn');
  assert.equal(selfOracle[74], 0, 'oracle: self not heal-blocked');
  assert.equal(selfOracle[75], 1, 'oracle: foe actsOn:foe blockAttack reflected on self');
  assert.equal(selfOracle[76], 1, 'oracle: damageReflect visible');
  assert.ok(Math.abs(selfOracle[77] - 0.5) < 1e-6, 'oracle: outgoingMul 2x -> log2(2)/2 = 0.5');
  assert.ok(Math.abs(selfOracle[78] - (1 / 3)) < 1e-6, 'oracle: auraPriority +1 -> 1/3');
  assert.equal(selfOracle[79], 1, 'oracle: turnFixedDmg visible');
  assert.equal(selfOracle[80], 1, 'oracle: turnStageBuff visible');
  assert.equal(selfOracle[81], 1, 'oracle: clearableRoundCount clamped to 1');
  assert.equal(selfOracle[85], 0.5, 'oracle: self blockStatusTurns = 2/4');
  assert.equal(foeOracle[74], 1, 'oracle: foe healBlock visible');
  assert.equal(foeOracle[85], 0.75, 'oracle: foe blockStatusTurns = 3/4');

  // 2. Live FOW mode masks server-invisible round-class auras on BOTH self and foe,
  // while keeping server-visible abnormal status immunity (index 22 & 83).
  const obsLive = encodeObservation(st, 0, {data, monsterVocab, moveVocab, moveById, teamSize: 2, obsMode: 'live'});
  const selfLive = obsLive.fighters[0];
  const foeLive = obsLive.fighters[2];
  assert.equal(selfLive[22], 1, 'live FOW: status immunity remains visible');
  assert.ok(Math.abs(selfLive[83] - 0.8) < 1e-6, 'live FOW: immStatusTurns (4/5) remains visible');
  for (const idx of [18, 19, 20, 21, 24, 25, 26, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 84, 85, 86, 87, 88]) {
    assert.equal(selfLive[idx], 0, `live FOW: self hidden aura idx=${idx} must be masked to 0`);
    assert.equal(foeLive[idx], 0, `live FOW: foe hidden aura idx=${idx} must be masked to 0`);
  }

  // 2b. Server-visible soul forms, counters, chargeImm, moonNight & team buffs stay visible in live FOW mode,
  // while revealed benched foes keep bench-persistent traits and unseen bench foes leak nothing.
  st.teams[0][0].traitState = {
    'xy:form': {k: 'state', a: 1, v: 'shengyu'},
    'xy:marks': {shenggao: 2, xiehui: 1, pendingDec: 0},
    iceCurseTurns: 2,
    xinghuangProtectActive: true,
    xinghuangProtectTurns: 3,
    'suojie:mh': {k: 'counter', a: 1, mq: 3, hl: 1},
  };
  st.teams[0][0].effects.push(
    {id: 1440, signId: 60, kind: 'turn', turns: null, countBased: true, immuneStatus: true, spec: {op: 'immuneStatusCharges', left: 3}},
    {id: 2579, signId: 217, kind: 'turn', turns: 4, spec: {op: 'moonNight', celestialKind: 'moon'}},
  );
  st.teams[1][1].traitState = {
    'xy:form': {k: 'state', a: 1, v: 'xieyan'},
    'counter:devilCurse': {k: 'counter', a: 1, n: 5},
    iceCurseTurns: 2, // switch-cleared / active-only -> must be 0 when benched
  };
  st.sideState[0].pishenFeathers = 7;
  st.sideState[1].shenhun = {items: ['status', 'fixed']};
  const liveViewRev = {revealed: [true, true], lastSeenHp: [st.teams[1][0].hp, st.teams[1][1].hp], lastSeenMaxHp: [st.teams[1][0].maxHp, st.teams[1][1].maxHp]};
  const obsVis = encodeObservation(st, 0, {data, monsterVocab, moveVocab, moveById, teamSize: 2, obsMode: 'live'}, liveViewRev);
  assert.equal(obsVis.fighters[0][23], 1, 'live FOW: server-visible chargeImm (3/3) visible');
  assert.ok(Math.abs(obsVis.fighters[0][27] - 0.8) < 1e-6, 'live FOW: server-visible moonNight (4/5) visible');
  assert.equal(obsVis.fighters[0][122], 1, 'live FOW: self xy:form shengyu = +1');
  assert.ok(Math.abs(obsVis.fighters[0][123] - 2 / 3) < 1e-6, 'live FOW: self shenggao = 2/3');
  assert.ok(Math.abs(obsVis.fighters[0][124] - 1 / 3) < 1e-6, 'live FOW: self xiehui = 1/3');
  assert.equal(obsVis.fighters[0][125], 0.5, 'live FOW: self iceCurseTurns = 2/4');
  assert.equal(obsVis.fighters[0][126], 1, 'live FOW: self xinghuangProtectTurns = 3/3');
  assert.equal(obsVis.fighters[0][127], 1, 'live FOW: self suojie mq = 3/3');
  assert.equal(obsVis.fighters[3][122], -1, 'live FOW: revealed benched foe keeps xy:form xieyan = -1');
  assert.equal(obsVis.fighters[3][102], 0.5, 'live FOW: revealed benched foe keeps devilCurse = 5/10');
  assert.equal(obsVis.fighters[3][125], 0, 'live FOW: benched foe active-only iceCurseTurns masked to 0');
  assert.equal(obsVis.global[34], 1, 'live FOW: self pishenFeathers = 7/7');
  assert.equal(obsVis.global[41], 0.5, 'live FOW: foe shenhun items = 2/4');
  const liveViewUnrev = {revealed: [true, false], lastSeenHp: [st.teams[1][0].hp, st.teams[1][1].hp], lastSeenMaxHp: [st.teams[1][0].maxHp, st.teams[1][1].maxHp]};
  const obsUnrev = encodeObservation(st, 0, {data, monsterVocab, moveVocab, moveById, teamSize: 2, obsMode: 'live'}, liveViewUnrev);
  assert.equal(obsUnrev.fighters[3][122], 0, 'live FOW: unseen bench foe never leaks xy:form');
});

test('rl/bridge.mjs PBRS telescopes with zero cycle arbitrage and gives 0 terminal reward on 49-round draw', async () => {
  const bridge = startBridge(2, 2);
  try {
    const gamma = 0.995;
    const reset = await bridge.send({cmd: 'reset_batch', seeds: [303, 304]});
    assert.equal(reset.ok, true);
    let discSum0 = 0;
    let discPow = 1;
    let outcome0 = null;
    for (let s = 0; s < 160; s++) {
      // Both sides spam HP potions -> forces a 49-round draw!
      const res = await bridge.send({
        cmd: 'step_batch',
        actions0: [5, 5],
        actions1: [5, 5],
        shaping: 0.6,
        gamma,
        auto_reset: false,
      });
      assert.equal(res.ok, true);
      assert.ok(Math.abs(res.rewards0[0] + res.rewards1[0]) < 1e-12, 'strictly zero-sum');
      if (outcome0 == null) {
        discSum0 += discPow * res.rewards0[0];
        discPow *= gamma;
        if (res.dones[0]) {
          outcome0 = res.outcomes[0];
          break;
        }
      }
    }
    assert.equal(outcome0, 'draw', 'spamming HP potions should hit 49-round draw');
    const desc = await bridge.send({cmd: 'describe_env', env_idx: 0});
    assert.equal(desc.round, 49, 'draw should occur exactly at round 49');
    // For identical symmetric initial states or any initial state, discounted PBRS sum equals -0.6 * phi(s_0), bounded in [-0.6, 0.6]
    // More importantly, re-running with shaping=0 must give strictly 0.0 on the same 49-round draw:
    await bridge.send({cmd: 'reset_batch', seeds: [303, 304]});
    let zeroShpSum = 0;
    let zeroOutcome = null;
    for (let s = 0; s < 60; s++) {
      const res = await bridge.send({
        cmd: 'step_batch',
        actions0: [5, 5],
        actions1: [5, 5],
        shaping: 0.0,
        gamma,
        auto_reset: false,
      });
      zeroShpSum += res.rewards0[0];
      if (res.dones[0]) {
        zeroOutcome = res.outcomes[0];
        break;
      }
    }
    assert.equal(zeroOutcome, 'draw');
    assert.equal(zeroShpSum, 0, '49-round draw reward with shaping=0 must be strictly 0');
    assert.ok(Math.abs(discSum0) <= 0.6 + 1e-6, `PBRS discounted sum on draw (${discSum0}) must telescope to -w*phi(s0) with no unbounded drift`);
  } finally {
    bridge.close();
  }
});

test('rl/encoder.mjs + live-memory.mjs enforce real Seer Peak 6v6 Fog-of-War & legal history', async () => {
  const {encodeObservation, GLOBAL_DIM, FIGHTER_DIM} = await import('./encoder.mjs');
  const {createLiveMemory, updateLiveMemory} = await import('./live-memory.mjs');
  const {createBattle, stepBattle} = await import('../simulator/engine.mjs');
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));

  const mkTeam = (idxs, suitId, priRes, secRes, spdBonus = 0) => idxs.map(i => {
    const cfg = structuredClone(roster[i].config);
    cfg.equipment = {...(cfg.equipment || {}), suit: suitId};
    cfg.resistance = {primary: priRes, secondary: secRes, primaryPct: 55, secondaryPct: 18, otherPct: 5};
    if (spdBonus) cfg.stats = {...cfg.stats, spd: (cfg.stats?.spd ?? 350) + spdBonus};
    return cfg;
  });

  // Two identical battles differing ONLY in opponent's hidden EV stats (spd/atk/def)
  const stFast = createBattle({
    seed: 77,
    mode: 'experimental',
    teams: [mkTeam([0, 1, 2], 'chenxi_zhixing', 1, 5), mkTeam([3, 4, 5], 'yingyi_caijue', 8, 9, 0)],
  }, data);
  const stHiddenDiff = createBattle({
    seed: 77,
    mode: 'experimental',
    teams: [mkTeam([0, 1, 2], 'chenxi_zhixing', 1, 5), mkTeam([3, 4, 5], 'yingyi_caijue', 8, 9, 0)],
  }, data);
  // Mutate opponent hidden stats directly on active foe in stHiddenDiff
  stHiddenDiff.fighters[1].stats = {atk: 999, def: 999, spAtk: 999, spDef: 999, spd: 999};

  const memFast = createLiveMemory(stFast);
  const memDiff = createLiveMemory(stHiddenDiff);
  const ctx = {data, monsterVocab, moveVocab, moveById, monsterById, publicMoveIdsByMonster, teamSize: 3, obsMode: 'live'};

  const obsA = encodeObservation(stFast, 0, ctx, memFast[0]);
  const obsB = encodeObservation(stHiddenDiff, 0, ctx, memDiff[0]);
  assert.equal(obsA.global.length, GLOBAL_DIM);
  assert.equal(obsA.fighters[0].length, FIGHTER_DIM);

  // 1. Active foe (slot 3 in 3v3 fighter array): revealed, resistances & suit visible, hidden stats NOT leaked!
  const foeActA = obsA.fighters[3];
  const foeActB = obsB.fighters[3];
  assert.ok(obsA.fighter_ids[3] > 0, 'active foe monsterId is visible');
  assert.equal(foeActA[82], 1, 'active foe isRevealed = 1');
  assert.equal(foeActA[65], 1, 'active foe suit yingyi_caijue visible');
  assert.ok(foeActA[66] > 0.95, 'active foe primary resistance (睡眠 id=8) visible');
  assert.deepEqual(foeActA.slice(7, 12), foeActB.slice(7, 12), 'opponent hidden panel stats MUST NOT leak');
  assert.equal(obsA.global[5], obsB.global[5], 'unobserved true speed comparison MUST NOT leak on turn 0');
  assert.equal(obsA.global[6], obsB.global[6], 'unobserved true speed ratio MUST NOT leak on turn 0');
  assert.deepEqual(obsA.actions[0].slice(13, 20), obsB.actions[0].slice(13, 20), 'attack preview MUST NOT leak foe hidden def/spd');

  // 2. Unseen bench foe (slot 4 & 5): identity & resistances & stats hidden, ONLY alive + suit visible!
  const foeBenchUnseen = obsA.fighters[4];
  assert.equal(obsA.fighter_ids[4], 0, 'unseen bench foe monsterId MUST be 0');
  assert.equal(foeBenchUnseen[82], 0, 'unseen bench foe isRevealed = 0');
  assert.equal(foeBenchUnseen[2], 1, 'unseen bench foe alive ball visible');
  assert.equal(foeBenchUnseen[3], 1, 'unseen bench foe HP defaults to 1.0');
  assert.equal(foeBenchUnseen[65], 1, 'unseen bench foe suit visible from loading screen');
  assert.deepEqual(foeBenchUnseen.slice(66, 72), [0, 0, 0, 0, 0, 0], 'unseen bench foe resistances hidden');
  assert.deepEqual(foeBenchUnseen.slice(7, 12), [0, 0, 0, 0, 0], 'unseen bench foe stats hidden');

  // 3. Damage active foe, then opponent switches out -> revealed bench remembers identity, resistances, AND lastSeenHp!
  const foeOrigMaxHp = stFast.teams[1][0].maxHp;
  const damagedHp = Math.max(1, Math.floor(foeOrigMaxHp * 0.37));
  stFast.teams[1][0].hp = damagedHp;
  const stAfterSwitch = stepBattle(stFast, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], data, undefined, {silent: true});
  updateLiveMemory(memFast, stFast, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], stAfterSwitch, data, moveById);
  const obsAfterSw = encodeObservation(stAfterSwitch, 0, ctx, memFast[0]);
  assert.ok(obsAfterSw.fighter_ids[3] > 0, 'switched-out revealed foe retains remembered monsterId');
  assert.equal(obsAfterSw.fighters[3][82], 1, 'switched-out revealed foe stays isRevealed = 1');
  assert.ok(Math.abs(obsAfterSw.fighters[3][3] - (damagedHp / foeOrigMaxHp)) < 0.02, 'switched-out revealed foe remembers lastSeenHp');
  assert.ok(obsAfterSw.fighters[3][66] > 0.95, 'switched-out revealed foe retains resistances');
  assert.ok(obsAfterSw.fighter_ids[4] > 0, 'newly entered foe slot 1 is now revealed');
  assert.equal(obsAfterSw.fighter_ids[5], 0, 'never-seen foe slot 2 remains hidden');
  assert.equal(obsAfterSw.global[14], 1, 'lastTurn.hasPrev = 1');
  assert.equal(obsAfterSw.global[20], 1, 'lastTurn.foeSwitchOrItem = 1');

  // 4. Equal-priority turn legally updates observedSpeedRel & lastTurn log + Buff remaining turns
  stAfterSwitch.fighters[0].stats.spd = 520;
  stAfterSwitch.fighters[1].stats.spd = 260;
  stAfterSwitch.fighters[0].stages.spd = 0;
  stAfterSwitch.fighters[1].stages.spd = 0;
  stAfterSwitch.fighters[0].effects.push({id: 48, kind: 'turn', turns: 4, immuneStatus: true});
  const m0 = stAfterSwitch.fighters[0].moves.find(m => (moveById.get(m.id)?.Priority ?? 0) === 0)?.id ?? stAfterSwitch.fighters[0].moves[0].id;
  const m1 = stAfterSwitch.fighters[1].moves.find(m => (moveById.get(m.id)?.Priority ?? 0) === 0)?.id ?? stAfterSwitch.fighters[1].moves[0].id;
  const stAfterRace = stepBattle(stAfterSwitch, [m0, m1], data, undefined, {silent: true});
  updateLiveMemory(memFast, stAfterSwitch, [m0, m1], stAfterRace, data, moveById);
  const obsAfterRace = encodeObservation(stAfterRace, 0, ctx, memFast[0]);
  if ((moveById.get(m0)?.Priority ?? 0) === (moveById.get(m1)?.Priority ?? 0)) {
    assert.equal(obsAfterRace.global[16], 1, 'equalPrioRace = 1');
    assert.equal(obsAfterRace.global[15], 1, 'selfWentFirst = 1');
    assert.equal(obsAfterRace.global[5], 1, 'legally inferred observedSpeedRel = +1');
    assert.equal(obsAfterRace.fighters[4][89], 1, 'active foe token observedSpeedRel = +1');
  }
  assert.ok(obsAfterRace.fighters[0][83] > 0, 'precise immStatusTurns encoded at fighter index 83');

  // 5. H=6 History tokens & enemy revealed-move semantics + cast count (indices 112..121) + visible buffs (122..162) + extended statuses (163..170)
  assert.equal(FIGHTER_DIM, 183, 'FIGHTER_DIM expanded to 183 (+controlTurns/restricted, +universal plugin semantic slots)');
  assert.equal(obsAfterRace.history.length, 6, 'H=6 history window');
  assert.equal(obsAfterRace.history[0].length, 20, 'HISTORY_DIM = 20 (+mySkillFailed, +foeSkillFailed)');
  assert.equal(obsAfterRace.history_ids[0].length, 4, 'HISTORY_ID_DIM = 4');
  assert.equal(obsAfterRace.history[0][0], 1, 'most recent turn (race) is valid');
  assert.equal(obsAfterRace.history[0][2], 1, 'most recent turn self used skill (kind=0)');
  assert.equal(obsAfterRace.history[0][6], 1, 'most recent turn foe used skill (kind=0)');
  assert.equal(obsAfterRace.history[1][0], 1, 'previous turn (switch) is valid');
  assert.equal(obsAfterRace.history[1][4], 1, 'previous turn self used item (kind=2)');
  assert.equal(obsAfterRace.history[1][7], 1, 'previous turn foe switched (kind=1)');
  assert.equal(obsAfterRace.history[2][0], 0, 'turns beyond battle length are zero-padded');
  assert.ok(obsAfterRace.fighters[0][121] > 0, 'self active cast count > 0 after using a move');
  assert.ok(obsAfterRace.fighters[4][121] > 0, 'enemy revealed slot 1 cast count > 0 after using a move');
  assert.equal(obsAfterRace.fighters[5][121], 0, 'unseen enemy bench cast count stays 0');
  assert.deepEqual(obsAfterRace.fighters[5].slice(112, 121), [0, 0, 0, 0, 0, 0, 0, 0, 0], 'unseen enemy move tags hidden');

  // 6. Skill failure feedback (封属 / 狮盔) propagates cleanly into history[0][18..19] even under live FOW
  const statusMove0 = stAfterRace.fighters[0].moves.find(m => Number(moveById.get(m.id)?.Category) === 4)?.id;
  const atkMove1 = stAfterRace.fighters[1].moves.find(m => [1, 2].includes(Number(moveById.get(m.id)?.Category)))?.id;
  if (statusMove0 && atkMove1) {
    stAfterRace.fighters[0].statuses = [];
    stAfterRace.fighters[1].statuses = [];
    stAfterRace.fighters[1].effects.push({id: 478, kind: 'turn', turns: 2, spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
    stAfterRace.fighters[0].effects.push({id: 863, kind: 'turn', turns: 2, spec: {op: 'blockAttack', actsOn: 'foe'}});
    const stAfterBlocked = stepBattle(stAfterRace, [statusMove0, atkMove1], data, undefined, {silent: true});
    updateLiveMemory(memFast, stAfterRace, [statusMove0, atkMove1], stAfterBlocked, data, moveById);
    assert.deepEqual(stAfterBlocked.lastTurnSkillFailed, [true, true], 'engine records both 封属 and 狮盔 failures');
    const obsBlocked = encodeObservation(stAfterBlocked, 0, ctx, memFast[0]);
    assert.equal(obsBlocked.history[0][18], 1, 'mySkillFailed = 1 after 封属 blocked our status move');
    assert.equal(obsBlocked.history[0][19], 1, 'foeSkillFailed = 1 after 狮盔 blocked foe attack move');
  }
});

test('Core vs Sparring pool split mechanism and per-env sparring injection', async () => {
  const {roster, coreIndices, sparringIndices, exclusiveGroups} = loadReadyRoster();
  const coreSet = new Set(coreIndices);
  const sparSet = new Set(sparringIndices);
  assert.ok(coreIndices.length >= 6, 'need at least 6 core entries');
  assert.equal(coreIndices.length + sparringIndices.length, roster.length);
  for (const idx of coreIndices) assert.ok(!sparSet.has(idx));
  for (const idx of sparringIndices) assert.ok(!coreSet.has(idx));

  // Verify role-driven trainability generically without pinning specific monster IDs
  const sampleCore = roster[coreIndices[0]];
  assert.equal(sampleCore.role, 'core');
  assert.equal(sampleCore.trainableBuild, true);
  if (sparringIndices.length > 0) {
    const sampleSpar = roster[sparringIndices[0]];
    assert.equal(sampleSpar.role, 'sparring');
    assert.equal(sampleSpar.trainableBuild, false);
    assert.equal(sampleSpar.archetypes.length, 1);
    assert.ok(sampleSpar.fixedResistance != null);
  }

  let rng = 12345;
  const rand = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };

  // Verify sampleMatchupTeams keeps Side A strictly Core while Side B injects sparring at rate=1.0
  if (sparringIndices.length > 0) {
    for (let t = 0; t < 40; t++) {
      const [teamA, teamB] = sampleMatchupTeams(roster, 6, {
        coreIndices,
        sparringIndices,
        poolMode: 'core_vs_sparring',
        sparringRate: 1.0,
        sparringMaxPerTeam: 2,
        ruleMode: 'sports',
        rand,
        exclusiveGroups,
      });
      assert.equal(teamA.length, 6);
      assert.equal(teamB.length, 6);
      assert.ok(teamA.every(i => !sparSet.has(i)), 'Side A must NEVER contain sparring monsters');
      const sparInB = teamB.filter(i => sparSet.has(i));
      assert.ok(sparInB.length >= 1 && sparInB.length <= 2, 'Side B must inject 1..2 sparring monsters when rate=1.0');
      assert.ok(isLegalSelection(teamA.map(i => roster[i]), 'sports', exclusiveGroups));
      assert.ok(isLegalSelection(teamB.map(i => roster[i]), 'sports', exclusiveGroups));
    }
  }

  // Verify bridge.mjs info + per-env set_pool_config (env 0: rate=0, env 1: rate=1.0)
  const bridge = startBridge(2, 6, ['--pool-mode', 'core_vs_sparring', '--sparring-rate', '0', '--sparring-max', '2']);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.pool_mode, 'core_vs_sparring');
    assert.equal(info.core_indices.length, coreIndices.length);
    assert.equal(info.sparring_indices.length, sparringIndices.length);
    const sparVocabSet = new Set(sparringIndices.map(i => info.monster_vocab[String(roster[i].id)]));

    const cfgResp = await bridge.send({cmd: 'set_pool_config', env_sparring_rates: [0.0, 1.0], sparring_max: 2});
    assert.equal(cfgResp.ok, true);
    assert.deepEqual(cfgResp.env_sparring_rates, [0, 1]);

    for (let r = 0; r < 6; r++) {
      const rst = await bridge.send({cmd: 'reset_batch', seeds: [5000 + r, 6000 + r]});
      assert.equal(rst.ok, true);
      const e0A = rst.obs0[0].fighter_ids.slice(0, 6);
      const e0B = rst.obs1[0].fighter_ids.slice(0, 6);
      assert.ok(e0A.every(v => !sparVocabSet.has(v)), 'env0 Side A strictly core');
      assert.ok(e0B.every(v => !sparVocabSet.has(v)), 'env0 Side B strictly core when rate=0');
      if (sparringIndices.length > 0) {
        const e1A = rst.obs0[1].fighter_ids.slice(0, 6);
        const e1B = rst.obs1[1].fighter_ids.slice(0, 6);
        assert.ok(e1A.every(v => !sparVocabSet.has(v)), 'env1 Side A strictly core');
        assert.ok(e1B.some(v => sparVocabSet.has(v)), 'env1 Side B must contain a sparring monster when rate=1');
      }
    }
  } finally {
    bridge.close();
  }
});

test('rl/builds.mjs resist_only locks EV/mintmark archetype while sampling resistance, suit, and title', async () => {
  const {sampleTeamBuildConfigs, buildPeakFighterConfig, defaultOrAllowedArchetypeFor} = await import('./builds.mjs');
  const {roster} = loadReadyRoster(null, {ruleMode: 'wild'});
  const idx4186 = roster.findIndex(r => r.id === 4186);
  const idx4950 = roster.findIndex(r => r.id === 4950);
  const idx5000 = roster.findIndex(r => r.id === 5000);
  const idx3577 = roster.findIndex(r => r.id === 3577);
  const team = [idx4186, idx4950, idx5000, idx3577, 0, 1];

  const suitsSeen = new Set();
  const titlesSeen = new Set();
  const res4186Seen = new Set();
  let state = 13579;
  const rand = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = 0; i < 40; i++) {
    const cfgs = sampleTeamBuildConfigs(roster, team, rand, null, {lockArchetypes: true});
    const suit = cfgs[0].equipment?.suit;
    const title = cfgs[0].equipment?.title;
    suitsSeen.add(suit);
    titlesSeen.add(title);
    for (let k = 0; k < team.length; k++) {
      const entry = roster[team[k]];
      const expected = buildPeakFighterConfig(entry, entry.monster, {
        suit,
        title,
        archetype: defaultOrAllowedArchetypeFor(entry.id, entry),
      });
      assert.deepEqual(cfgs[k].stats, expected.stats, `stats of #${entry.id} must match locked default archetype`);
    }
    const r4186 = cfgs[0].resistance;
    if (r4186?.primary != null) res4186Seen.add(r4186.primary);
  }
  assert.equal(suitsSeen.size, 2, 'resist_only still samples both suits');
  assert.equal(titlesSeen.size, 3, 'resist_only still samples all 3 titles');
  assert.ok(res4186Seen.size >= 4, `resist_only still samples core resistances (saw ${res4186Seen.size})`);
});

test('rl/roster.mjs and rl/bridge.mjs support independent wild --pool-file and --build-mode resist_only', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seer-wild-pool-'));
  const poolPath = path.join(tmpDir, 'wild-pool.json');
  const wildCoreIds = [4186, 4000, 4800, 5000, 3577, 4444, 4258, 4950];
  fs.writeFileSync(poolPath, JSON.stringify({
    defaultRole: 'sparring',
    core: wildCoreIds,
  }), 'utf8');
  try {
    const sportsLoaded = loadReadyRoster(null, {ruleMode: 'sports'});
    const wildLoaded = loadReadyRoster(null, {ruleMode: 'wild', poolFile: poolPath});
    assert.equal(wildLoaded.poolFile, poolPath);
    assert.deepEqual(
      wildLoaded.coreIndices.map(i => wildLoaded.roster[i].id).sort((a, b) => a - b),
      [...wildCoreIds].sort((a, b) => a - b),
    );
    // Sports pool stays untouched even when wild pool promotes 4444/4258 to core
    const sports4444 = sportsLoaded.roster.find(r => r.id === 4444);
    const wild4444 = wildLoaded.roster.find(r => r.id === 4444);
    assert.equal(sports4444.role, 'sparring');
    assert.equal(wild4444.role, 'core');
    assert.equal(wild4444.trainableBuild, true);
    assert.equal(wild4444.fixedResistance, null);

    const bridge = startBridge(2, 6, [
      '--rule-mode', 'wild',
      '--build-mode', 'resist_only',
      '--pool-mode', 'core_vs_sparring',
      '--pool-file', poolPath,
    ]);
    try {
      const info = await bridge.send({cmd: 'info'});
      assert.equal(info.rule_mode, 'wild');
      assert.equal(info.build_mode, 'resist_only');
      assert.equal(info.pool_file, poolPath);
      assert.equal(info.core_indices.length, wildCoreIds.length);
      assert.equal(info.sparring_indices.length, info.roster.length - wildCoreIds.length);
      const b4444 = info.roster.find(r => r.id === 4444);
      assert.equal(b4444.role, 'core');
      assert.equal(b4444.defaultArchetype, 'atk_hp_hp');
      const rst = await bridge.send({cmd: 'reset_batch', seeds: [7001, 7002]});
      assert.equal(rst.ok, true);
    } finally {
      bridge.close();
    }
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('rl/peak-script-bot.mjs V2 enforces Chongju 7-layer condition rules', async () => {
  const {loadPeakScriptBot, createPeakScriptMemory, pickPeakScriptAction} = await import('./peak-script-bot.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {data, roster} = loadReadyRoster(null, {ruleMode: 'wild'});
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const scriptCfg = loadPeakScriptBot(data);

  assert.equal(scriptCfg.loaded, true);
  assert.ok(roster.length > 0);
  const specialTokens = new Set(['5', '切走', '1000001', '100070']);
  for (const r of roster) {
    const rule = scriptCfg.monsterScripts.get(r.id);
    if (!rule) continue;
    assert.ok(['stall_heal', 'standard_heal', 'no_heal'].includes(rule.healProfile), `invalid healProfile on #${r.id}`);
    const checkTokens = (toks, label) => {
      if (!toks) return;
      for (const tok of toks) {
        if (specialTokens.has(tok)) continue;
        assert.ok(moveById.has(Number(tok)), `invalid move token ${tok} in #${r.id}.${label}`);
      }
    };
    checkTokens(rule.entry?.get('default'), 'entry');
    checkTokens(rule.kill?.get('default'), 'kill');
    checkTokens(rule.onFoeBoost, 'onFoeBoost');
    checkTokens(rule.onNoImmunity, 'onNoImmunity');
    checkTokens(rule.cycle?.get('default'), 'cycle');
  }

  const byId = (id) => roster.find(r => r.id === id);
  const mkDuel = (id0, id1) => createBattle({
    seed: 901,
    mode: 'experimental',
    teams: [[structuredClone(byId(id0).config)], [structuredClone(byId(id1).config)]],
  }, data);

  // 2. Layer 1: PP refill triggers when all attack moves (or ppPriority key cycle move) hit 0 PP
  {
    const st = mkDuel(4766, 4186);
    for (const m of st.fighters[0].moves) {
      const mv = moveById.get(m.id);
      if (mv && Number(mv.Category) !== 4) m.pp = 0;
    }
    const mem = createPeakScriptMemory();
    const act = pickPeakScriptAction(st, 0, scriptCfg, mem, data, moveById);
    assert.equal(act, 6, 'Layer 1: all-dry attack PP must trigger vitality potion (action 6)');
  }

  // 3. Layer 2: Priority KO beats HP potion healing even for stall_heal at low HP
  {
    const st = mkDuel(3637, 4186); // 3637 萨瑞卡 (stall_heal)
    st.fighters[0].hp = Math.floor(st.fighters[0].maxHp * 0.25);
    st.fighters[1].hp = 1;
    const mem = createPeakScriptMemory();
    const act = pickPeakScriptAction(st, 0, scriptCfg, mem, data, moveById);
    assert.ok(act >= 0 && act <= 4, `Layer 2: priority KO must beat HP healing, got action ${act}`);
    const reg = st.fighters[0].moves.filter(m => !m.fifth);
    const fifth = st.fighters[0].moves.find(m => m.fifth);
    const chosenSlot = act < 4 ? reg[act] : fifth;
    const chosenMv = moveById.get(chosenSlot.id);
    assert.ok(Number(chosenMv.Priority ?? 0) > 0, `Layer 2: expected priority move, got ${chosenMv.Name} (prio=${chosenMv.Priority})`);
  }

  // 4. Layer 3: Heal profiles (stall_heal vs standard_heal vs no_heal) and consecutive heal cap
  {
    // stall_heal (#3637): heals at 55% HP up to 3 consecutive times, then stops healing
    const stStall = mkDuel(3637, 4186);
    stStall.fighters[0].hp = Math.floor(stStall.fighters[0].maxHp * 0.55);
    const memStall = createPeakScriptMemory();
    assert.equal(pickPeakScriptAction(stStall, 0, scriptCfg, memStall, data, moveById), 5, 'stall_heal heals at 55% HP (#1)');
    assert.equal(pickPeakScriptAction(stStall, 0, scriptCfg, memStall, data, moveById), 5, 'stall_heal heals at 55% HP (#2)');
    assert.equal(pickPeakScriptAction(stStall, 0, scriptCfg, memStall, data, moveById), 5, 'stall_heal heals at 55% HP (#3)');
    assert.notEqual(pickPeakScriptAction(stStall, 0, scriptCfg, memStall, data, moveById), 5, 'stall_heal stops after 3 consecutive heals');

    // standard_heal (#4766): does NOT heal at 60% HP, DOES heal at 35% HP
    const stStd = mkDuel(4766, 4186);
    stStd.fighters[0].hp = Math.floor(stStd.fighters[0].maxHp * 0.60);
    assert.notEqual(pickPeakScriptAction(stStd, 0, scriptCfg, createPeakScriptMemory(), data, moveById), 5, 'standard_heal does not heal at 60% HP');
    stStd.fighters[0].hp = Math.floor(stStd.fighters[0].maxHp * 0.35);
    assert.equal(pickPeakScriptAction(stStd, 0, scriptCfg, createPeakScriptMemory(), data, moveById), 5, 'standard_heal heals at 35% HP');

    // no_heal (#4186): does NOT heal at 35% HP
    const stNoHeal = mkDuel(4186, 4766);
    stNoHeal.fighters[0].hp = Math.floor(stNoHeal.fighters[0].maxHp * 0.35);
    assert.notEqual(pickPeakScriptAction(stNoHeal, 0, scriptCfg, createPeakScriptMemory(), data, moveById), 5, 'no_heal does not heal at 35% HP');
  }

  // 5. Layer 6: Opponent stat-boost (>= +2) triggers onFoeBoost dispel/steal move
  {
    const stBoost = mkDuel(4186, 4766);
    stBoost.fighters[1].stages.atk = 2;
    const act = pickPeakScriptAction(stBoost, 0, scriptCfg, createPeakScriptMemory(), data, moveById);
    assert.ok(act >= 0 && act <= 4, `Layer 6: expected move action, got ${act}`);
    const reg = stBoost.fighters[0].moves.filter(m => !m.fifth);
    const fifth = stBoost.fighters[0].moves.find(m => m.fifth);
    const chosenId = String((act < 4 ? reg[act] : fifth).id);
    const expectedBoostSet = new Set(scriptCfg.monsterScripts.get(4186).onFoeBoost);
    assert.ok(expectedBoostSet.has(chosenId), `Layer 6: expected onFoeBoost move in ${[...expectedBoostSet]}, got ${chosenId}`);
  }
});

test('rl/bridge.mjs deterministic mirrored build sampling: same (teams, seed) yields identical & true-mirrored loadouts', async () => {
  for (const buildMode of ['resist_only', 'random']) {
    const bridge = startBridge(2, 6, ['--build-mode', buildMode, '--obs-mode', 'live']);
    try {
      const info = await bridge.send({cmd: 'info'});
      const core = info.core_indices.slice(0, 12);
      const t1 = core.slice(0, 6);
      const t2 = core.slice(6, 12);
      const mirroredTeams = [[t1, t2], [t2, t1]];
      const mirroredSeeds = [50007, 50007];

      // 1. Two independent resets with identical (teams, seeds) MUST be bit-for-bit identical
      const r1 = await bridge.send({cmd: 'reset_batch', teams: mirroredTeams, seeds: mirroredSeeds});
      // Advance global nextRand by doing an unseeded reset in between
      await bridge.send({cmd: 'reset_batch'});
      const r2 = await bridge.send({cmd: 'reset_batch', teams: mirroredTeams, seeds: mirroredSeeds});
      assert.deepEqual(r1.obs0, r2.obs0, `${buildMode}: repeated seeded reset obs0 must be identical`);
      assert.deepEqual(r1.obs1, r2.obs1, `${buildMode}: repeated seeded reset obs1 must be identical`);

      // 2. True mirror check: Game 0 Side A (T1) must match Game 1 Side B (T1),
      //    and Game 0 Side B (T2) must match Game 1 Side A (T2) in stats, suit, resistances, and moveIds.
      assert.deepEqual(
        r1.obs0[0].fighters.slice(0, 6),
        r1.obs1[1].fighters.slice(0, 6),
        `${buildMode}: mirrored pair must keep exact same self loadouts for T1`,
      );
      assert.deepEqual(
        r1.obs1[0].fighters.slice(0, 6),
        r1.obs0[1].fighters.slice(0, 6),
        `${buildMode}: mirrored pair must keep exact same self loadouts for T2`,
      );
      assert.deepEqual(
        r1.obs0[0].move_ids,
        r1.obs1[1].move_ids,
        `${buildMode}: mirrored pair must keep exact same skill stones / moveIds for T1`,
      );
      assert.deepEqual(
        r1.obs1[0].move_ids,
        r1.obs0[1].move_ids,
        `${buildMode}: mirrored pair must keep exact same skill stones / moveIds for T2`,
      );
    } finally {
      bridge.close();
    }
  }
});

test('Batch 14 visible buffs expose cleanly to RL live FOW and MCTS determinization', async () => {
  const {encodeObservation, FIGHTER_DIM} = await import('./encoder.mjs');
  const {sampleDeterminizedWorlds} = await import('./online_search.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const rosterById = new Map(roster.map(r => [r.id, r]));

  const cfg4510 = structuredClone(rosterById.get(4510).config);
  const cfg4840 = structuredClone(rosterById.get(4840).config);
  const cfg4853 = structuredClone(rosterById.get(4853).config);
  const cfg4648 = structuredClone(rosterById.get(4648).config);

  const st = createBattle({
    seed: 1414,
    mode: 'experimental',
    teams: [
      [cfg4510, cfg4853],
      [cfg4840, cfg4648],
    ],
  }, data);

  // Set Batch 14 visible buffs:
  // - Self active 4510: 拥君之盾 + 绝缘之罩
  st.teams[0][0].traitState['weiyue:yongjun'] = {k: 'state', a: 1, p: 0, l: 1, b: 1, e: 0};
  st.teams[0][0].traitState['weiyue:jueyuan'] = {k: 'state', a: 1, p: 0, l: 1, b: 1, e: 0};
  st.teams[0][0].traitState['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: 1, e: 0};
  st.teams[0][0].traitState.mhwtLyrics = [1, 2, 4];
  st.teams[0][0].traitState['lusiwang:starSea'] = {k: 'turns', a: 1, p: 0, l: 2, b: 1, e: 0};
  // - Foe active 4840 has hidden PP=1 while self active 4510 has PP>1 -> MUST NOT leak in live FOW!
  for (const m of st.teams[0][0].moves) m.pp = 5;
  st.teams[1][0].moves[0].pp = 1;
  // - Foe benched 4648 already spent Lv100 revive
  st.teams[1][1].traitState ??= {};
  st.teams[1][1].traitState.lusiwangReviveUsed = true;

  const liveViewRev = {
    revealed: [true, true],
    lastSeenHp: [st.teams[1][0].hp, st.teams[1][1].hp],
    lastSeenMaxHp: [st.teams[1][0].maxHp, st.teams[1][1].maxHp],
    revealedMoves: [new Set(), new Set()],
    speedRel: new Map(),
  };
  const ctx = {data, roster, rosterById, monsterById, moveById, monsterVocab, moveVocab, teamSize: 2, obsMode: 'live'};
  const obsLive = encodeObservation(st, 0, ctx, liveViewRev);
  assert.equal(obsLive.fighters[0].length, FIGHTER_DIM);
  assert.equal(obsLive.fighters[0][156], 1, '4510 拥君之盾 visible');
  assert.equal(obsLive.fighters[0][157], 1, '4510 绝缘之罩 visible');
  assert.equal(obsLive.fighters[0][159], 1, '4853 曝 visible');
  assert.ok(Math.abs(obsLive.fighters[0][160] - 0.75) < 1e-6, '4853 唱词 3/4 visible');
  assert.ok(Math.abs(obsLive.fighters[0][161] - (2 / 3)) < 1e-6, '4648 星海之浸 2/3 visible');
  assert.equal(obsLive.fighters[2][158], 0, 'live FOW MUST NOT leak enemy 4840 hidden PP<=1');
  assert.equal(obsLive.fighters[2][22], 0, 'live FOW MUST NOT leak enemy 4840 hidden PP<=1 status immunity');
  assert.equal(obsLive.fighters[3][162], 1, 'revealed benched 4648 keeps lusiwangReviveUsed = 1');

  // When own active fighter has PP<=1, enemy 4840's doubled + full-status-immunity mode IS legally visible!
  st.teams[0][0].moves[0].pp = 1;
  const obsLowPp = encodeObservation(st, 0, ctx, liveViewRev);
  assert.equal(obsLowPp.fighters[2][158], 1, 'live FOW exposes enemy 4840 low-PP mode when own PP<=1');
  assert.equal(obsLowPp.fighters[2][22], 1, 'live FOW exposes enemy 4840 status immunity when own PP<=1');

  // Unrevealed benched 4648 must NOT leak lusiwangReviveUsed
  const liveViewUnrev = {...liveViewRev, revealed: [true, false]};
  const obsUnrev = encodeObservation(st, 0, ctx, liveViewUnrev);
  assert.equal(obsUnrev.fighters[3][162], 0, 'unseen bench 4648 must not leak lusiwangReviveUsed');

  // MCTS determinization must preserve benched 4648 lusiwangReviveUsed AND active 4510 def override!
  const worlds = sampleDeterminizedWorlds(st, liveViewRev, 0, ctx, {
    numWorlds: 1,
    strictLiveFow: true,
    stateIsHydrated: false,
    seed: 99,
  });
  assert.equal(worlds.length, 1);
  const wSim = worlds[0].sim;
  assert.equal(wSim.teams[1][1].traitState?.lusiwangReviveUsed, true, 'MCTS preserves benched 4648 lusiwangReviveUsed');
  assert.equal(
    wSim.fighters[0].stats.def,
    Math.min(wSim.fighters[0].stats.atk, wSim.fighters[0].stats.spAtk),
    'MCTS applies 4510 def=spDef=min(atk,spAtk) override immediately on root hydration',
  );
  assert.equal(wSim.fighters[0].traitState?.['weiyue:yongjun']?.a, 1, 'MCTS preserves 4510 拥君之盾');
  assert.equal(wSim.fighters[0].traitState?.['weiyue:jueyuan']?.a, 1, 'MCTS preserves 4510 绝缘之罩');
});

test('selectTopActions equivalence-class deduplication frees switch slots safely without pruning valid tactics', async () => {
  const {selectTopActions} = await import('./online_search.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {data, roster} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const rosterById = new Map(roster.map(r => [r.id, r]));

  const mkTeam = (ids) => ids.map(id => structuredClone(rosterById.get(id).config));
  const mkBattle = (ids0, ids1, seed) => createBattle({seed, mode: 'experimental', teams: [mkTeam(ids0), mkTeam(ids1)]}, data);
  const fullMask = [true, true, true, true, true, true, true, false, true, true, true, true, true];
  // Skills dominate prior, switches sit at lower priors (like Loss #2 T15 / Loss #6 T22)
  const probs = [0.18, 0.17, 0.16, 0.15, 0.14, 0.08, 0.04, 0, 0.03, 0.025, 0.015, 0.008, 0.002];

  // 1. Guaranteed non-wake control (害怕 id=7 on 4766 盖亚) collapses 5 blocked skills -> 1 rep and pulls in bench switches!
  const stFear = mkBattle([4766, 3711, 3847, 4950, 3673, 3788], [4421, 3788, 3740, 4510, 4840, 3586], 11);
  stFear.fighters[0].hp = 850;
  stFear.fighters[0].statuses = [{id: 7, turns: 1}]; // 害怕
  const candFear = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stFear, sideIdx: 0, moveById});
  assert.equal(candFear.filter(a => a < 5).length, 1, `Feared 4766 must collapse 5 skills to 1 rep, got ${candFear}`);
  assert.ok(candFear.includes(10), `Feared 4766 must expose bench switch a10 (帝皇之戎), got ${candFear}`);
  assert.ok(!candFear.includes(6), `Non-full HP + full PP 4766 must drop strictly dominated a6, got ${candFear}`);

  // 1b. Pure 睡眠 (id=8) MUST NOT collapse skills (can wake up mid-turn on attack hit!)
  stFear.fighters[0].statuses = [{id: 8, turns: 2}]; // 睡眠
  const candSleep = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stFear, sideIdx: 0, moveById});
  assert.ok(candSleep.filter(a => a < 5).length >= 4, `Sleeping pet can wake on hit and must NOT collapse skills, got ${candSleep}`);

  // 1c. Turn-start self-cleanse spirit (5000 圣灵谱尼) MUST NOT collapse under fear
  const stCleanse = mkBattle([5000, 3711, 3847, 4950, 3673, 3788], [4421, 3788, 3740, 4510, 4840, 3586], 12);
  stCleanse.fighters[0].statuses = [{id: 7, turns: 1}];
  const candCleanse = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stCleanse, sideIdx: 0, moveById});
  assert.ok(candCleanse.filter(a => a < 5).length >= 4, `Self-cleanse spirit 5000 must NOT collapse skills, got ${candCleanse}`);

  // 2a. 骑士决斗 (aiou:duelConvertFifth) collapses a0..a3 into a4
  const stDuel = mkBattle([4766, 3711, 3847, 4950, 3673, 3788], [4911, 3788, 3740, 4510, 4840, 3586], 13);
  stDuel.fighters[0].traitState = {'aiou:duelConvertFifth': {k: 'mark', a: 1}};
  const candDuel = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stDuel, sideIdx: 0, moveById});
  assert.deepEqual(candDuel.filter(a => a < 5), [4], `Knight duel must collapse a0..a3 into a4, got ${candDuel}`);

  // 2b. 4808 米修莉入魅 collapses 5 skills to 1 highest-PP slot
  const stCharm = mkBattle([4766, 3711, 3847, 4950, 3673, 3788], [4808, 3788, 3740, 4510, 4840, 3586], 14);
  stCharm.fighters[0].traitState = {mxCharmed: true};
  const candCharm = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stCharm, sideIdx: 0, moveById});
  assert.equal(candCharm.filter(a => a < 5).length, 1, `Charmed vs 4808 must collapse skills to 1 rep, got ${candCharm}`);

  // 3. Permanent round blockStatus collapses >=2 status moves to 1, while count-based blockStatus does NOT
  const stBlk = mkBattle([4766, 3711, 3847, 4950, 3673, 3788], [4421, 3788, 3740, 4510, 4840, 3586], 15);
  stBlk.fighters[0].effects.push({id: 985, kind: 'turn', turns: 2, hits: null, spec: {op: 'blockStatus', chance: 100}});
  const statusSlots = [0, 1, 2, 3, 4].filter(a => {
    const reg = stBlk.fighters[0].moves.filter(m => !m.fifth);
    const sl = a < 4 ? reg[a] : stBlk.fighters[0].moves.find(m => m.fifth);
    return sl && Number(moveById.get(sl.id)?.Category) === 4;
  });
  assert.ok(statusSlots.length >= 2, '4766 fixture should have >=2 status moves');
  const candBlk = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stBlk, sideIdx: 0, moveById});
  assert.ok(candBlk.filter(a => statusSlots.includes(a)).length <= 1, `Permanent round blockStatus must collapse status moves to <=1, got ${candBlk}`);

  // Count-based blockStatus MUST keep both status moves available
  stBlk.fighters[0].effects = [{id: 1756, kind: 'turn', turns: null, hits: 1, countBased: true, spec: {op: 'blockStatus', chance: 100}}];
  const candCntBlk = selectTopActions(probs, fullMask, 6, {ensureDiversity: true, sim: stBlk, sideIdx: 0, moveById});
  assert.equal(candCntBlk.filter(a => statusSlots.includes(a)).length, statusSlots.length, `Count-based blockStatus must NOT collapse status moves, got ${candCntBlk}`);

  // 4. Redundant potion dominance: full HP + missing PP drops a5; full HP + full PP keeps only 1 potion; low-HP soul (3541) keeps a6
  const stPot = mkBattle([4766, 3711, 3847, 4950, 3673, 3788], [4421, 3788, 3740, 4510, 4840, 3586], 16);
  const potProbs = [0.05, 0.05, 0.05, 0.05, 0.05, 0.40, 0.30, 0, 0.01, 0.01, 0.01, 0.01, 0.01];
  // 4a. Full HP + full PP -> keep only higher-prior potion (a5), drop a6
  const candFullBoth = selectTopActions(potProbs, fullMask, 8, {ensureDiversity: false, sim: stPot, sideIdx: 0, moveById});
  assert.ok(candFullBoth.includes(5) && !candFullBoth.includes(6), `Full HP + full PP must collapse a5/a6 to 1 pass, got ${candFullBoth}`);
  // 4b. Full HP + missing PP -> a6 strictly dominates a5
  stPot.fighters[0].moves[0].pp = Math.max(0, stPot.fighters[0].moves[0].pp - 1);
  const candFullHpMissPp = selectTopActions(potProbs, fullMask, 8, {ensureDiversity: false, sim: stPot, sideIdx: 0, moveById});
  assert.ok(!candFullHpMissPp.includes(5) && candFullHpMissPp.includes(6), `Full HP + missing PP must drop a5 in favor of a6, got ${candFullHpMissPp}`);
  // 4c. Low-HP passive soul (3541 魔灵王) with <maxHp & full PP retains a6 as 0-heal pass
  const stLowHp = mkBattle([3541, 3711, 3847, 4950, 3673, 3788], [4421, 3788, 3740, 4510, 4840, 3586], 17);
  stLowHp.fighters[0].hp = 400;
  const candLowHp = selectTopActions(potProbs, fullMask, 8, {ensureDiversity: false, sim: stLowHp, sideIdx: 0, moveById});
  assert.ok(candLowHp.includes(5) && candLowHp.includes(6), `Low-HP soul 3541 must retain a6 pass option, got ${candLowHp}`);
});

test('translateLiveSnapshot infers 4421 Zhao Yun zy:ldImm when Sign 24 Longdan rises and ticks down', async () => {
  const {createTranslatorContext, translateLiveSnapshot} = await import('./translate.mjs');
  const ctx = createTranslatorContext();
  const mkSnap = (ldLv, turnNum) => ({
    battle_id: 'zy_ldimm_test',
    players: {
      player: {
        user_id: 1,
        pets: [{pet_id: 4766, name: '灭战神决·盖亚', catch_time: 101, hp: 1000, max_hp: 1000, skills: [{id: 37909, pp: 20}, {id: 29045, pp: 5}, {id: 29046, pp: 5}, {id: 37910, pp: 5}, {id: 37911, pp: 5}]}],
      },
      enemy: {
        user_id: 2,
        pets: [{pet_id: 4421, name: '赤胆游龙·赵云', catch_time: 201, hp: 950, max_hp: 950, skills: [{id: 36130, pp: 20}, {id: 36131, pp: 5}, {id: 28088, pp: 5}, {id: 28089, pp: 5}, {id: 36132, pp: 5}]}],
      },
    },
    turns: Array.from({length: turnNum}, (_, idx) => ({
      turn: idx + 1,
      actions: [],
      hp: {player: {pet_id: 4766, hp: 1000, max_hp: 1000}, enemy: {pet_id: 4421, hp: 950, max_hp: 950}},
      state: {
        player: {pet_id: 4766, hp: 1000, max_hp: 1000, statuses: [], signs: []},
        enemy: {pet_id: 4421, hp: 950, max_hp: 950, statuses: [], signs: [{id: 24, lv: ldLv[idx], rounds: 0, sp_value: 0, name: '龙胆'}]},
      },
    })),
  });

  // T1: Longdan 0 -> 1 => zy:ldImm = 2
  translateLiveSnapshot(mkSnap([1], 1), ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.fighters[1].traitState['zy:ld']?.n, 1);
  assert.equal(ctx._lastLive.state.fighters[1].traitState['zy:ldImm']?.l, 2, 'Longdan gain 0->1 grants 2-turn zy:ldImm');

  // T2: Longdan stays 1 -> 1 => zy:ldImm ticks 2 -> 1
  translateLiveSnapshot(mkSnap([1, 1], 2), ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.fighters[1].traitState['zy:ldImm']?.l, 1, 'No Longdan gain ticks zy:ldImm 2->1');

  // T3: Longdan stays 1 -> 1 => zy:ldImm expires
  translateLiveSnapshot(mkSnap([1, 1, 1], 3), ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.fighters[1].traitState['zy:ldImm'], undefined, 'zy:ldImm expires after 2 turns without gain');
});

test('translateStatusesAndEffects maps client cid 21 to status 39 (抵抗异常) and NOT effect 48', async () => {
  const {translateStatusesAndEffects} = await import('./capture/protocol.mjs');
  const res = translateStatusesAndEffects([{id: 21, turns: 2}], [], 1000, 4766);
  assert.deepEqual(res.statuses, [{id: 39, turns: 2}]);
  assert.equal(res.effects.some(e => e.id === 48), false, 'cid 21 must not produce effect 48 immunity');
});

test('rl/encoder.mjs encodes every STATUS_DEFS abnormal status (1..39) including 神游(34) and 空定(30)', async () => {
  const {encodeObservation, FIGHTER_DIM} = await import('./encoder.mjs');
  const {STATUS_DEFS} = await import('../simulator/statuses.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const rosterById = new Map(roster.map(r => [r.id, r]));

  const mkState = () => createBattle({
    seed: 4242,
    mode: 'experimental',
    teams: [[structuredClone(rosterById.get(3788).config)], [structuredClone(rosterById.get(4766).config)]],
  }, data);

  const baseline = encodeObservation(mkState(), 0, {data, moveById, monsterById, monsterVocab, moveVocab, obsMode: 'live'});
  assert.equal(baseline.fighters[0].length, FIGHTER_DIM);
  assert.equal(FIGHTER_DIM, 183);

  for (const idStr of Object.keys(STATUS_DEFS)) {
    const sid = Number(idStr);
    const st = mkState();
    st.fighters[0].statuses = [{id: sid, turns: 2}];
    const obs = encodeObservation(st, 0, {data, moveById, monsterById, monsterVocab, moveVocab, obsMode: 'live'});
    const diffs = [];
    for (let i = 0; i < FIGHTER_DIM; i++) {
      if (Math.abs(obs.fighters[0][i] - baseline.fighters[0][i]) > 1e-6) diffs.push(i);
    }
    assert.ok(diffs.length > 0, `STATUS_DEFS[${sid}] (${STATUS_DEFS[sid].name}) must map to at least one fighter feature`);
  }

  // Spot-check exact slots for the 8 extended statuses (> 28) plus legacy alias 216 -> 凝滞(38)
  const expectedSlots = [
    [30, 163], [32, 164], [34, 165], [35, 166],
    [36, 167], [37, 168], [38, 169], [216, 169], [39, 170],
  ];
  for (const [sid, idx] of expectedSlots) {
    const st = mkState();
    st.fighters[0].statuses = [{id: sid, turns: 2}];
    const obs = encodeObservation(st, 0, {data, moveById, monsterById, monsterVocab, moveVocab, obsMode: 'live'});
    assert.ok(Math.abs(obs.fighters[0][idx] - 0.5) < 1e-6, `status ${sid} (2 turns) should encode 0.5 at index ${idx}, got ${obs.fighters[0][idx]}`);
  }
});

test('observation backfill parity: cache type, _battleHasSigns, forced death-switch, legacyTs, locked_skills, potions', async () => {
  const {createTranslatorContext, translateBattleReplay, translateLiveSnapshot} = await import('./translate.mjs');
  const {resolveActionIndex} = await import('./capture/normalize.mjs');
  const {syncReplayStateToLiveState} = await import('./capture/hydrate.mjs');

  // 1) resolveActionIndex classifies non-体力 HP/cure potions as 5 and 振奋 PP potion as 6
  assert.equal(resolveActionIndex([], 0, {action_type: 'item', item_name: '雷诺的急救包', change_hp: 0}, null), 5);
  assert.equal(resolveActionIndex([], 0, {action_type: 'item', item_name: '全能恢复药剂', change_hp: 0}, null), 5);
  assert.equal(resolveActionIndex([], 0, {action_type: 'item', item_name: '修的神奇药水', change_hp: 0}, null), 5);
  assert.equal(resolveActionIndex([], 0, {action_type: 'item', item_name: '状态解除药剂-疲惫', change_hp: 0}, null), 5);
  assert.equal(resolveActionIndex([], 0, {action_type: 'item', item_name: '龙的振奋药水', change_hp: 0}, null), 6);

  // 2) syncReplayStateToLiveState must NOT resurrect deleted non-server traitState keys (e.g. star:dialGuard)
  const fakeLf = {monsterId: 4677, traitState: {'star:dialGuard': {k: 'counter', a: 1, l: 1}}, _serverTs: {}, _serverClearedTraitKeys: new Set(), moves: [], effects: []};
  const fakeSf = {monsterId: 4677, traitState: {'counter:starDial': {k: 'counter', a: 1, n: 1}}, moves: [], effects: []};
  syncReplayStateToLiveState({teams: [[fakeSf], []]}, {teams: [[fakeLf], []], active: [0, 0]});
  assert.equal(fakeLf.traitState['star:dialGuard'], undefined, 'deleted replaySim traitState key must not resurrect');
  assert.equal(fakeLf.traitState['counter:starDial']?.n, 1);

  // 3) translateLiveSnapshot sets _battleHasSigns (clearing absent signs), preserves cached dynamic type,
  //    unlocks omitted all-zero locked_skills, and matches translateBattleReplay on forced death-switch turns.
  const ctx = createTranslatorContext();
  const base = {
    battle_id: 'obs_parity_reg_1',
    be_challenged: 0,
    players: {
      player: {
        user_id: 1,
        pets: [
          {pet_id: 4500, name: '武心婵', catch_time: 101, hp: 1000, max_hp: 1000, skills: [{id: 28326, pp: 20}, {id: 36633, pp: 10}, {id: 36635, pp: 5}, {id: 28327, pp: 5}, {id: 28328, pp: 5}]},
          {pet_id: 3673, name: '艾夏拉', catch_time: 102, hp: 1000, max_hp: 1000, skills: [{id: 32340, pp: 5}, {id: 26275, pp: 5}, {id: 26274, pp: 5}, {id: 32336, pp: 20}, {id: 32341, pp: 5}]},
        ],
      },
      enemy: {
        user_id: 2,
        pets: [
          {pet_id: 13311, name: '圣光灵神', catch_time: 201, hp: 1000, max_hp: 1000, skills: [{id: 38635, pp: 5}]},
          {pet_id: 4766, name: '灭战神决·盖亚', catch_time: 202, hp: 1000, max_hp: 1000, skills: [{id: 37909, pp: 20}]},
        ],
      },
    },
    events: [{type: 'battle_start'}, {type: 'battle_begin', player_pet: 4500, enemy_pet: 13311}],
    turns: [
      {
        turn: 1,
        actions: [
          {action_type: 'skill', side: 'player', attacker_pet_id: 4500, target_pet_id: 13311, skill_id: 28326, damage: 10, attacker_hp: 1000, target_hp: 990, pet_type: 110},
          {action_type: 'skill', side: 'enemy', attacker_pet_id: 13311, target_pet_id: 4500, skill_id: 38635, damage: 10, attacker_hp: 990, target_hp: 1000, pet_type: 223},
        ],
        state: {
          player: {
            pet_id: 4500, hp: 1000, max_hp: 1000,
            skills: [{id: 28326, pp: 19}, {id: 36633, pp: 10}, {id: 36635, pp: 5}, {id: 28327, pp: 5}, {id: 28328, pp: 5}],
            locked_skills: [0, 0, 0, 0, 3],
            signs: [{id: 160, lv: 1, rounds: 0, sp_value: 0, name: '黯穹之尘'}],
          },
          enemy: {pet_id: 13311, hp: 990, max_hp: 1000, signs: []},
        },
      },
      {
        turn: 2,
        actions: [
          {action_type: 'skill', side: 'enemy', attacker_pet_id: 13311, target_pet_id: 4500, skill_id: 38635, damage: 999, attacker_hp: 990, target_hp: 0},
        ],
        state: {
          player: {
            pet_id: 4500, hp: 0, max_hp: 1000,
            skills: [{id: 28326, pp: 19}, {id: 36633, pp: 10}, {id: 36635, pp: 5}, {id: 28327, pp: 5}, {id: 28328, pp: 5}],
          },
          enemy: {pet_id: 13311, hp: 990, max_hp: 1000},
        },
      },
    ],
  };

  // Turn 1 cached call: 13311 changed type to 223; 4500 has locked fifth move and sign 160
  const l1 = translateLiveSnapshot({...base, result: null, turns: base.turns.slice(0, 1), _live: {trigger: 'turn_end', turn: 1}}, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.teams[1][0].type, 223);
  assert.equal(l1.obs.mask[4], false, 'locked fifth move must be masked');
  assert.equal(ctx._lastLive.state._battleHasSigns, true);

  // Turn 2 cached call: omitted signs clears sate:dust, omitted locked_skills unlocks fifth move,
  // and cached replay preserves enemy 13311 dynamic type=223.
  const t2Unlock = structuredClone(base);
  t2Unlock.turns[1].actions = [{action_type: 'skill', side: 'player', attacker_pet_id: 4500, target_pet_id: 13311, skill_id: 28326, damage: 10, attacker_hp: 1000, target_hp: 980}];
  t2Unlock.turns[1].state.player.hp = 1000;
  const l2 = translateLiveSnapshot({...t2Unlock, result: null, _live: {trigger: 'turn_end', turn: 2}}, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.teams[1][0].type, 223, 'cache hit must preserve dynamic type=223');
  assert.equal(ctx._lastLive.state.teams[0][0].traitState['sate:dust'], undefined, 'omitted signs must clear sate:dust in live mode');
  assert.equal(l2.obs.mask[4], true, 'omitted all-zero locked_skills must unlock fifth move');

  // Turn 3 forced death-switch: translateLiveSnapshot history/selfCastCounts must match translateBattleReplay
  const bSw = structuredClone(base);
  bSw.turns.push({
    turn: 3,
    actions: [
      {action_type: 'switch', side: 'player', from_pet_id: 4500, to_pet_id: 3673, to_catch_time: 102, hp: 1000, max_hp: 1000},
      {action_type: 'skill', side: 'player', attacker_pet_id: 3673, target_pet_id: 13311, skill_id: 26275, damage: 0, attacker_hp: 1000, target_hp: 990},
    ],
    state: {
      player: {pet_id: 3673, hp: 1000, max_hp: 1000},
      enemy: {pet_id: 13311, hp: 990, max_hp: 1000},
    },
  });
  const repCtx = createTranslatorContext();
  const rep = translateBattleReplay(bSw, repCtx, {side: 'player', obsMode: 'live'});
  const liveCtx = createTranslatorContext();
  translateLiveSnapshot({...bSw, result: null, _live: {trigger: 'turn_end', turn: 3}}, liveCtx, {side: 'player', obsMode: 'live'});
  assert.equal(liveCtx._lastLive.liveView.history[0].mySlot, 1, 'forced death-switch must attribute skill to incoming slot 1');
  assert.equal(liveCtx._lastLive.liveView.history[0].selfDied, 0);
  assert.equal(liveCtx._lastLive.liveView.selfCastCounts[1], 1);
  assert.equal(rep.steps.length >= 3, true);

  // End-of-turn snap.btl_elemtype must take precedence over an earlier skill action's stale a.pet_type
  const bElem = structuredClone(base);
  bElem.turns[1].actions = [
    {action_type: 'skill', side: 'player', attacker_pet_id: 4500, target_pet_id: 13311, skill_id: 28326, damage: 10, pet_type: 222, attacker_hp: 1000, target_hp: 980},
  ];
  bElem.turns[1].state.player = {pet_id: 4500, hp: 1000, max_hp: 1000, btl_elemtype: 90};
  const elemCtx = createTranslatorContext();
  translateLiveSnapshot({...bElem, result: null, _live: {trigger: 'turn_end', turn: 2}}, elemCtx, {side: 'player', obsMode: 'live'});
  assert.equal(elemCtx._lastLive.state.teams[0][0].type, 90, 'end-of-turn btl_elemtype must not be overwritten by earlier skill a.pet_type');
});

test('rl/encoder.mjs universal controlTurnsRem, simulator-plugin observe/preview hooks, and FOW safety', async () => {
  const {encodeObservation, GLOBAL_DIM, FIGHTER_DIM} = await import('./encoder.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {createLiveMemory} = await import('./live-memory.mjs');
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const rosterById = new Map(roster.map(r => [r.id, r]));
  const encCtx = {data, moveById, monsterById, monsterVocab, moveVocab, teamSize: 2, obsMode: 'live'};

  assert.equal(GLOBAL_DIM, 48);
  assert.equal(FIGHTER_DIM, 183);

  // 1. Control remaining turns [173] & restricted/switchBlock [174]
  const stCtrl = createBattle({
    seed: 101,
    teams: [
      [structuredClone(rosterById.get(4766).config), structuredClone(rosterById.get(3056).config)],
      [structuredClone(rosterById.get(4950).config), structuredClone(rosterById.get(3311).config)],
    ],
  }, data);
  const lvCtrl = createLiveMemory(stCtrl, 'live')[0];
  stCtrl.fighters[0].statuses = [{id: 6, turns: 1}]; // 疲惫 1 回合
  let o = encodeObservation(stCtrl, 0, encCtx, lvCtrl);
  assert.ok(Math.abs(o.fighters[0][173] - 0.25) < 1e-6, '1-turn control -> 0.25');
  assert.equal(o.fighters[0][174], 0, 'non-restricted control -> 0');
  stCtrl.fighters[0].statuses = [{id: 6, turns: 3}];
  o = encodeObservation(stCtrl, 0, encCtx, lvCtrl);
  assert.ok(Math.abs(o.fighters[0][173] - 0.75) < 1e-6, '3-turn control -> 0.75');
  stCtrl.fighters[0].statuses = [{id: 17, turns: 2}]; // 瘫痪 (restricted)
  o = encodeObservation(stCtrl, 0, encCtx, lvCtrl);
  assert.ok(Math.abs(o.fighters[0][173] - 0.5) < 1e-6, '2-turn restricted control -> 0.5');
  assert.equal(o.fighters[0][174], 1, 'restricted control -> 1');

  // Unseen opponent bench (slot 1 = 3311) must NOT leak reviveAvailable/slots in live FOW mode
  assert.equal(o.fighters[3][175], 0, 'unseen foe bench must not leak reviveAvailable');
  assert.equal(o.fighters[3][176], 0, 'unseen foe bench must not leak reflectActive');
  // Self bench 3056 (slot 1) MUST expose reflectActive = 1
  assert.equal(o.fighters[1][176], 1, 'self bench 3056 must expose reflectActive = 1');

  // 2. 4950 帝皇之戎: 钺主位 vs 御主位 (reflectActive, reviveAvailable, s0, 38567 0-red preview, counter:lianzhu)
  const stRong = createBattle({
    seed: 202,
    teams: [
      [structuredClone(rosterById.get(4950).config), structuredClone(rosterById.get(3847).config)],
      [structuredClone(rosterById.get(4946).config), structuredClone(rosterById.get(3056).config)],
    ],
  }, data);
  const lvRong = createLiveMemory(stRong, 'live')[0];
  stRong.fighters[0].traitState = {'dihuang:role': {k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: 0}};
  const oYue = encodeObservation(stRong, 0, encCtx, lvRong);
  stRong.fighters[0].traitState = {
    'dihuang:role': {k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: 1},
    'dihuang:dmgAcc': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 150},
  };
  stRong.fighters[1].traitState = {'counter:lianzhu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}};
  const oYu = encodeObservation(stRong, 0, encCtx, lvRong);
  assert.equal(oYue.fighters[0][176], 0, '4950 钺主位 reflectActive = 0');
  assert.equal(oYue.fighters[0][179], -1, '4950 钺主位 s0 = -1');
  assert.equal(oYue.fighters[0][175], 1, '4950 副位存活 reviveAvailable = 1');
  assert.equal(oYu.fighters[0][176], 1, '4950 御主位 reflectActive = 1');
  assert.equal(oYu.fighters[0][179], 1, '4950 御主位 s0 = +1');
  assert.ok(Math.abs(oYu.fighters[0][177] - 0.5) < 1e-6, '4950 御主位 dmgAcc=150 -> storedCounterDmg=0.5');
  assert.ok(Math.abs(oYu.fighters[2][178] - 0.5) < 1e-6, 'foe 2层连诛 -> foeDebuffMark=0.5');
  const m38567Idx = stRong.fighters[0].moves.findIndex(m => m.id === 38567);
  assert.ok(m38567Idx >= 0);
  assert.ok(oYue.actions[m38567Idx][15] > 0, '4950 钺主位 钺·破夜黎明 previews >0 damage');
  assert.equal(oYu.actions[m38567Idx][15], 0, '4950 御主位无讨 钺·破夜黎明 previews 0 damage');

  // 3. 4766 灭战神决·盖亚: wudao:state.l storedCounterDmg & 37910 战·日月逆行 damage preview
  const stMie = createBattle({
    seed: 303,
    teams: [
      [structuredClone(rosterById.get(4766).config), structuredClone(rosterById.get(3311).config)],
      [structuredClone(rosterById.get(4946).config), structuredClone(rosterById.get(3516).config)],
    ],
  }, data);
  const lvMie = createLiveMemory(stMie, 'live')[0];
  stMie.fighters[0].traitState = {'wudao:state': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
  const oMie0 = encodeObservation(stMie, 0, encCtx, lvMie);
  stMie.fighters[0].traitState = {'wudao:state': {k: 'counter', a: 1, p: 0, l: 1500, b: 0, e: 0, n: 1}};
  const oMie1500 = encodeObservation(stMie, 0, encCtx, lvMie);
  assert.equal(oMie0.fighters[0][177], 0, '4766 blockedDmg=0 -> storedCounterDmg=0');
  assert.ok(oMie1500.fighters[0][177] > 0.7, '4766 blockedDmg=1500 -> storedCounterDmg > 0.7');
  const m37910Idx = stMie.fighters[0].moves.findIndex(m => m.id === 37910);
  assert.ok(m37910Idx >= 0);
  assert.ok(
    oMie1500.actions[m37910Idx][15] > oMie0.actions[m37910Idx][15] + 0.5,
    '4766 战·日月逆行 action damage preview must reflect stored blockedDmg feedback',
  );

  // 4. 3311 圣光灵神 reviveAvailable & global nextShield/nextBarrier [46..47]
  assert.equal(oMie0.fighters[1][175], 1, '3311 unused rebirth -> reviveAvailable = 1');
  stMie.teams[0][1].traitState = {'once:lingshenRebirth': {k: 'mark', a: 1, p: 0, l: 1, b: 1, e: 0}};
  stMie.sideState[0].nextShield = 600;
  stMie.sideState[1].nextBarrier = 400;
  const oReb = encodeObservation(stMie, 0, encCtx, lvMie);
  assert.equal(oReb.fighters[1][175], 0, '3311 spent rebirth -> reviveAvailable = 0');
  assert.ok(Math.abs(oReb.global[46] - 0.6) < 1e-6, 'self nextShield=600 -> global[46]=0.6');
  assert.ok(Math.abs(oReb.global[47] - 0.4) < 1e-6, 'foe nextBarrier=400 -> global[47]=0.4');
});

test('observed-replay regressions: star:dialGuard decays, puniXuwu & 1343 convertAttackDamage consume on hit', async () => {
  const {loadData} = await import('../simulator/data.mjs');
  const {createBattle, replayObservedTurn} = await import('../simulator/engine.mjs');
  const {loadReadyRoster} = await import('./roster.mjs');
  const data = loadData();
  const {roster} = loadReadyRoster(data);
  const rosterById = new Map(roster.map(r => [r.id, r]));

  // 1) 4677 星辰万象·天启星魂 star:dialGuard (1-turn 99% guard) must expire at end of next observed turn
  const stStar = createBattle({
    seed: 401,
    teams: [
      [structuredClone(rosterById.get(4677).config)],
      [structuredClone(rosterById.get(4766).config)],
    ],
  }, data);
  stStar.fighters[0].traitState = {
    ...(stStar.fighters[0].traitState || {}),
    'star:dialGuard': {k: 'counter', a: 1, p: 0, l: 1, b: 1, e: 0},
  };
  replayObservedTurn(stStar, {
    round: 2,
    skills: [{side: 1, moveId: 29045, damage: 0}],
  }, data);
  assert.equal(stStar.fighters[0].traitState['star:dialGuard']?.a, 0, 'star:dialGuard must expire after 1 observed round');
  assert.equal(stStar.fighters[0].traitState['star:dialGuard']?.l, 0, 'star:dialGuard remaining turns must drop to 0');

  // 2) 5000 圣灵谱尼 puniXuwu: taking >0 red damage arms puniXuwu=1, then next observed 0-damage attack consumes it back to 0
  const stPuni = createBattle({
    seed: 402,
    teams: [
      [structuredClone(rosterById.get(5000).config)],
      [structuredClone(rosterById.get(4676).config)],
    ],
  }, data);
  stPuni.fighters[0].traitState = {...(stPuni.fighters[0].traitState || {}), puniXuwu: 0};
  replayObservedTurn(stPuni, {
    round: 2,
    skills: [{side: 1, moveId: 37511, damage: 300}],
  }, data);
  assert.equal(stPuni.fighters[0].traitState.puniXuwu, 1, 'taking >0 red damage arms puniXuwu=1 for the next hit');
  replayObservedTurn(stPuni, {
    round: 3,
    skills: [{side: 1, moveId: 37511, damage: 0}],
  }, data);
  assert.equal(stPuni.fighters[0].traitState.puniXuwu, 0, 'puniXuwu must be consumed to 0 on observed 0-damage block');

  // 3) 4950 帝皇之戎 1343 convertAttackDamage (hits:1) must be consumed when attacked in observed replay
  const stDh = createBattle({
    seed: 403,
    teams: [
      [structuredClone(rosterById.get(4950).config)],
      [structuredClone(rosterById.get(3432).config)],
    ],
  }, data);
  stDh.fighters[0].effects.push({id: 1343, kind: 'turn', turns: null, hits: 1, spec: {op: 'convertAttackDamage'}});
  replayObservedTurn(stDh, {
    round: 2,
    skills: [{side: 1, moveId: 38553, damage: 0}],
  }, data);
  assert.equal(
    stDh.fighters[0].effects.some(e => e.id === 1343),
    false,
    'hits=1 convertAttackDamage (1343) must be consumed on observed attack hit',
  );
});

test('6v6 seasonal pool overrides (ban/unban/limit2/limit3) and focus-spirit warmup oversampling + live anneal', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const {loadReadyRoster, sampleMatchupTeams, isLegalSelection} = await import('./roster.mjs');

  // 1) Seasonal pool override: release current bans (e.g. 3311/3684/4186), ban 3 others (4950/5000/3291), adjust limit2/limit3
  const tmpPool = path.join(os.tmpdir(), `seer_season_pool_test_${Date.now()}.json`);
  try {
    fs.writeFileSync(tmpPool, JSON.stringify({
      defaultRole: 'core',
      unban: [3311, 13311, 4186],
      ban: [4950, 5000, 3291],
      limit2: [3311, 4971],
      limit3: [4258],
    }), 'utf8');

    const loaded = loadReadyRoster(null, {ruleMode: 'sports', poolFile: tmpPool});
    const byId = new Map(loaded.roster.map((r, i) => [r.id, {r, i}]));
    assert.equal(byId.get(4950)?.r.limit, 'ban', 'override ban must mark 4950 as ban');
    assert.equal(byId.get(5000)?.r.limit, 'ban', 'override ban must mark 5000 as ban');
    assert.equal(byId.get(3291)?.r.limit, 'ban', 'override ban must mark 3291 as ban');
    assert.equal(byId.get(3311)?.r.limit, '限2', 'limit2 overrides unban to 限2');
    assert.equal(byId.get(4971)?.r.limit, '限2', 'limit2 override must mark 4971 as 限2');
    assert.equal(byId.get(4258)?.r.limit, '限3', 'limit3 override must mark 4258 as 限3');

    const focusIds = [3311, 13311, 4186, 4950]; // 4950 is banned and must be filtered out automatically!
    const focusIndices = focusIds.map(id => byId.get(id)?.i).filter(i => i != null);
    let seed = 20261228;
    const rng = () => {
      seed = (seed + 0x6D2B79F5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    let focusHits = 0;
    let leadFocusHits = 0;
    const N = 120;
    for (let k = 0; k < N; k++) {
      const [ta, tb] = sampleMatchupTeams(loaded.roster, 6, {
        poolMode: 'all',
        ruleMode: 'sports',
        rand: rng,
        exclusiveGroups: loaded.exclusiveGroups,
        focusIndices,
        focusRate: 1.0,
        focusMaxPerTeam: 2,
      });
      for (const team of [ta, tb]) {
        const entries = team.map(i => loaded.roster[i]);
        assert.equal(isLegalSelection(entries, 'sports', loaded.exclusiveGroups), true, 'focus-injected team must stay legal under sports 限2/限3 & bans');
        const ids = entries.map(e => e.id);
        assert.equal(ids.includes(4950) || ids.includes(5000) || ids.includes(3291), false, 'banned IDs must never be sampled');
        const nF = ids.filter(id => id === 3311 || id === 13311 || id === 4186).length;
        assert.ok(nF >= 1, 'at focusRate=1.0 every team must include >=1 legal focus spirit');
        if (nF >= 1) focusHits++;
        if (ids[0] === 3311 || ids[0] === 13311 || ids[0] === 4186) leadFocusHits++;
      }
    }
    assert.equal(focusHits, N * 2);
    assert.ok(leadFocusHits > 10 && leadFocusHits < N * 2 - 10, `focus spirits must shuffle across lead and bench (leadHits=${leadFocusHits})`);

    // 2) Live bridge IPC verification: startup --focus-ids/--focus-rate + live set_pool_config anneal to 0.0
    const worker = startBridge(4, 6, [
      '--rule-mode', 'sports',
      '--pool-mode', 'all', '--pool-file', tmpPool,
      '--focus-ids', '3311,13311,4186,4950', '--focus-rate', '0.65', '--focus-max', '2',
    ]);
    try {
      const info = await worker.send({cmd: 'info'});
      assert.equal(info.ok, true);
      assert.deepEqual(info.focus_ids.sort((a, b) => a - b), [3311, 4186, 13311], 'bridge must filter banned 4950 from focus_ids');
      assert.ok(Math.abs(info.focus_rate - 0.65) < 1e-6);
      assert.equal(info.focus_max, 2);
      const upd = await worker.send({cmd: 'set_pool_config', focus_rate: 0.0});
      assert.equal(upd.ok, true);
      assert.equal(upd.focus_rate, 0.0, 'set_pool_config must anneal focus_rate cleanly to 0.0');
    } finally {
      worker.close();
    }
  } finally {
    if (fs.existsSync(tmpPool)) fs.unlinkSync(tmpPool);
  }
});

test('strict live Fog-of-War blocks enemy PP/bench-HP/4661-fifth/characteristic/hidden-effects/challenger/OOV-stat leaks', async () => {
  const {encodeObservation, encodeObservationInto, encodeOracleFromLiveInto, GLOBAL_DIM, FIGHTER_DIM, ACTION_DIM, HISTORY_LEN, HISTORY_DIM, HISTORY_ID_DIM} = await import('./encoder.mjs');
  const {createLiveMemory} = await import('./live-memory.mjs');
  const {createBattle} = await import('../simulator/engine.mjs');
  const {createTranslatorContext, translateLiveSnapshot} = await import('./translate.mjs');
  const {sampleDeterminizedWorlds} = await import('./online_search.mjs');

  const ctx = createTranslatorContext();

  // 1) Packet-level FOW: opponent previously-cast skill PP cleared to 0 in 2505,
  //    4661 uncast evolved fifth skill in 2505, and revealed benched foe live HP change in changehps
  //    must NOT leak in obsMode='live' (bench death hp===0 remains publicly visible).
  const battle = {
    battle_id: 7788,
    be_challenged: 0,
    players: {
      player: {
        user_id: 1,
        suit: {id: 447, name: '晨曦之星战甲'},
        pets: [
          {
            pet_id: 3577, name: '光之惩戒·英卡洛斯', level: 100, hp: 1000, max_hp: 1000, catch_time: 1001,
            skills: [{id: 31844, pp: 20}, {id: 26032, pp: 5}, {id: 31845, pp: 5}, {id: 31846, pp: 5}, {id: 31847, pp: 5}],
          },
          {
            pet_id: 3788, name: '混元天尊', level: 100, hp: 1100, max_hp: 1100, catch_time: 1002,
            skills: [{id: 32907, pp: 20}, {id: 26542, pp: 5}, {id: 26543, pp: 5}, {id: 32911, pp: 5}, {id: 32912, pp: 5}],
          },
          {
            pet_id: 3056, name: '圣甲·盖亚', level: 100, hp: 1000, max_hp: 1000, catch_time: 1003,
            skills: [{id: 27869, pp: 20}, {id: 17118, pp: 5}, {id: 27870, pp: 5}, {id: 27871, pp: 5}, {id: 27872, pp: 5}],
          },
        ],
      },
      enemy: {
        user_id: 2,
        suit: {id: 462, name: '影翼裁决'},
        pets: [
          {pet_id: 3673, name: '艾夏拉', level: 100, hp: 1080, max_hp: 1080, catch_time: 2001, skills: []},
          {pet_id: 4661, name: '无为觉者', level: 100, hp: 1050, max_hp: 1050, catch_time: 2002, skills: []},
          {pet_id: 3788, name: '混元天尊', level: 100, hp: 1100, max_hp: 1100, catch_time: 2003, skills: []},
        ],
      },
    },
    events: [{type: 'battle_begin', player_pet: 3577, enemy_pet: 3673}],
    turns: [
      {
        turn: 1,
        actions: [
          {action_type: 'skill', side: 'player', skill_id: 31844, damage: 500, priority: 3},
          {action_type: 'skill', side: 'enemy', skill_id: 26275, damage: 0, priority: 0},
        ],
        hp: {player: {pet_id: 3577, hp: 1000, max_hp: 1000}, enemy: {pet_id: 3673, hp: 580, max_hp: 1080}},
        state: {
          player: {pet_id: 3577, hp: 1000, max_hp: 1000},
          enemy: {
            pet_id: 3673, hp: 580, max_hp: 1080,
            // Server 2505 reports 26275 randomly cleared to 0 PP right after turn 1
            skills: [{id: 26275, pp: 0}, {id: 32341, pp: 5}],
          },
        },
      },
      {
        turn: 2,
        actions: [
          {action_type: 'switch', side: 'enemy', to_pet_id: 4661, to_catch_time: 2002, hp: 1050, max_hp: 1050},
          {action_type: 'skill', side: 'player', skill_id: 31844, damage: 100, priority: 3},
        ],
        hp: {player: {pet_id: 3577, hp: 1000, max_hp: 1000}, enemy: {pet_id: 4661, hp: 950, max_hp: 1050}},
        state: {
          player: {pet_id: 3577, hp: 1000, max_hp: 1000},
          enemy: {
            pet_id: 4661, hp: 950, max_hp: 1050,
            // Server 2505 contains uncast evolved fifth skill 13742 (tier 4)
            skills: [{id: 37457, pp: 10}, {id: 13742, pp: 5}],
            // Server 2505 changehps reports benched 3673 healed off-field (580 -> 900) and unseen 3788 died (0)
            bench_hp: [
              {id: 2001, hp: 900, max_hp: 1080},
              {id: 2003, hp: 0, max_hp: 1100},
            ],
          },
        },
      },
    ],
    _live: {trigger: 'turn_end', turn: 2},
  };

  const res = translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
  const live = ctx._lastLive;
  const foe0 = live.state.teams[1][0];
  const foe1 = live.state.teams[1][1];
  const foe2 = live.state.teams[1][2];

  // Enemy 3673 previously cast 26275 (MaxPP=5 -> 4); server 2505 pp=0 must NOT leak!
  const castMove = foe0.moves.find(m => m.id === 26275);
  assert.ok(castMove, 'previously cast enemy move is recorded');
  assert.equal(castMove.pp, 4, 'live FOW must not leak server 2505 PP clear onto previously cast enemy move');
  assert.equal(foe0.moves.some(m => m.id === 32341), false, 'uncast enemy move from 2505 must not leak');

  // Enemy 4661 uncast evolved fifth skill 13742 in 2505 must NOT leak wuwei:guali!
  assert.equal(foe1.traitState?.['wuwei:guali']?.n ?? 0, 0, 'live FOW must not peek uncast 4661 fifth move ID from 2505');

  // Enemy benched 3673 off-field heal in changehps must NOT overwrite lastSeenHp (stays 580),
  // while bench death (hp===0) on slot 2 IS publicly visible.
  assert.equal(live.liveView.lastSeenHp[0], 580, 'live FOW must not leak benched foe off-field HP changes');
  assert.equal(foe2.hp, 0, 'benched foe death (hp===0) remains publicly visible');
  assert.equal(live.liveView.lastSeenHp[2], 0, 'benched foe death zeroes lastSeenHp');

  // Peak challenger unknown -> global[2] must be neutral 0.5 in live mode
  assert.equal(live.state.challengerKnown, false);
  assert.equal(res.obs.global[2], 0.5, 'unknown Peak challenger must encode as neutral 0.5 in live obs');

  // 2) Encoder FOW: hidden opponent characteristic (坚硬/强袭/精神) and hidden effects (45/51/mirrorStage)
  //    must NOT leak into live action previews, and encodeOracleFromLiveInto must still match oracle bit-identically.
  const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));
  const baseCfgA = structuredClone(roster[0].config);
  const baseCfgB = structuredClone(roster[1].config);

  const stPlain = createBattle({seed: 91, mode: 'experimental', teams: [[baseCfgA], [baseCfgB]], challenger: 0}, data);
  const stHidden = createBattle({seed: 91, mode: 'experimental', teams: [[baseCfgA], [baseCfgB]], challenger: 0}, data);
  stPlain.challengerKnown = false;
  stHidden.challengerKnown = false;
  stHidden.fighters[1].characteristic = 'jianying';
  stHidden.fighters[1].effects.push(
    {id: 45, kind: 'turn', turns: 2, spec: {op: 'copyAtk'}},
    {id: 9999, kind: 'turn', turns: 2, spec: {op: 'mirrorStage'}},
  );
  const [lvPlain] = createLiveMemory(stPlain);
  const [lvHidden] = createLiveMemory(stHidden);
  const encCtxLive = {data, monsterVocab, moveVocab, moveById, monsterById, publicMoveIdsByMonster, teamSize: 1, obsMode: 'live'};
  const encCtxOracle = {...encCtxLive, obsMode: 'oracle'};

  const oPlain = encodeObservation(stPlain, 0, encCtxLive, lvPlain);
  const oHidden = encodeObservation(stHidden, 0, encCtxLive, lvHidden);
  assert.deepEqual(oPlain.actions, oHidden.actions, 'opponent hidden characteristic & hidden effects must not leak into live action previews');
  assert.equal(oPlain.global[2], 0.5, 'live obs masks unknown challenger to 0.5');

  // Verify encodeOracleFromLiveInto matches direct oracle encoding (including global[2] = 1 for challenger=0, side=0)
  const mkViews = () => ({
    global: new Float32Array(GLOBAL_DIM),
    fighters: new Float32Array(2 * FIGHTER_DIM),
    fighterIds: new Int32Array(2),
    actions: new Float32Array(7 * ACTION_DIM),
    moveIds: new Int32Array(7),
    mask: new Uint8Array(7),
    needAction: new Uint8Array(1),
    history: new Float32Array(HISTORY_LEN * HISTORY_DIM),
    historyIds: new Int32Array(HISTORY_LEN * HISTORY_ID_DIM),
    _preZeroed: false,
  });
  const liveV = mkViews();
  const oracleFromLiveV = mkViews();
  const oracleDirectV = mkViews();
  encodeObservationInto(stHidden, 0, encCtxLive, liveV, 0, lvHidden);
  encodeOracleFromLiveInto(stHidden, 0, encCtxOracle, liveV, oracleFromLiveV, 0, lvHidden);
  encodeObservationInto(stHidden, 0, encCtxOracle, oracleDirectV, 0, lvHidden);
  assert.equal(liveV.global[2], 0.5);
  assert.equal(oracleFromLiveV.global[2], 1.0);
  assert.deepEqual(Array.from(oracleFromLiveV.global), Array.from(oracleDirectV.global), 'encodeOracleFromLiveInto global must match direct oracle');

  // 3) OOV revealed opponent in sampleDeterminizedWorlds must NOT leak hidden foeF.stats
  const oovMon = data.monsters.find(m => !ctx.rosterById.has(m.ID) && m.LearnableMoves?.Move?.length >= 4);
  if (oovMon) {
    const fakeState = structuredClone(live.state);
    fakeState.teams[1] = [{
      ...fakeState.teams[1][0],
      monsterId: oovMon.ID,
      stats: {atk: 999, def: 999, spAtk: 999, spDef: 999, spd: 999},
    }];
    fakeState.teams[0] = [fakeState.teams[0][0]];
    fakeState.active = [0, 0];
    fakeState.fighters = [fakeState.teams[0][0], fakeState.teams[1][0]];
    const oovLv = {
      K: 1, revealed: [true], lastSeenHp: [1000], lastSeenMaxHp: [1000],
      revealedMoves: [new Set()], selfCastCounts: [0], foeCastCounts: [0],
      speedRel: new Map(), history: [], lastTurn: null,
    };
    const worlds = sampleDeterminizedWorlds(fakeState, oovLv, 0, ctx, {numWorlds: 2, strictLiveFow: true, stateIsHydrated: false, seed: 42});
    assert.ok(worlds[0].sim.fighters[1].stats.atk < 900, 'OOV opponent determinization must use public neutral stats, not hidden foeF.stats');
  }

  // 4) Public opponent PP sync into MCTS worlds + zero-extra-world randomPpClear worldline:
  //    - 3673 cast 26275 once in Turn 1 (MaxPP=5 -> 4), switched to bench in Turn 2 -> MCTS remembers pp=4 on bench slot 0!
  //    - Attaching a randomPpClear(clears=2) uncertainty on active foe 4661 keeps exact numWorlds=4 while clearing 2 moves per world.
  live.state.uncertainties = [{
    key: 'randomPpClear:1:1',
    kind: 'randomPpClear',
    side: 1,
    slot: 1,
    outcomes: [{value: 0, p: 0.2}, {value: 1, p: 0.2}, {value: 2, p: 0.2}, {value: 3, p: 0.2}, {value: 4, p: 0.2}],
    meta: {clears: 2, excludedIds: []},
  }];
  const ppWorlds = sampleDeterminizedWorlds(live.state, live.liveView, 0, ctx, {
    numWorlds: 4, strictLiveFow: true, stateIsHydrated: false, seed: 2026,
  });
  assert.equal(ppWorlds.length, 4, 'randomPpClear must not multiply numWorlds');
  const benchFoe0Move = ppWorlds[0].sim.teams[1][0].moves.find(m => m.id === 26275);
  assert.ok(benchFoe0Move, 'revealed bench foe 3673 includes previously cast 26275');
  assert.equal(benchFoe0Move.pp, 4, 'MCTS syncs publicly observed cast PP (5 - 1 = 4) without peeking 2505 pp=0');
  const clearedPatterns = new Set();
  for (const w of ppWorlds) {
    const zIds = w.sim.teams[1][1].moves.filter(m => m.pp === 0 && m.maxPp !== 0).map(m => m.id);
    assert.equal(zIds.length, 2, 'each MCTS world clears exactly 2 opponent moves under randomPpClear(clears=2)');
    clearedPatterns.add(zIds.join(','));
  }
  assert.ok(clearedPatterns.size >= 2, 'randomPpClear stratifies cleared opponent move pairs across existing MCTS worlds');
});

test('live-memory records true side-1-faster actingOrder/speedRel and unlocks challengerKnown on both-items tiebreak', async () => {
  const {createBattle, stepBattle} = await import('../simulator/engine.mjs');
  const {loadData} = await import('../simulator/data.mjs');
  const {createLiveMemory, updateLiveMemory} = await import('./live-memory.mjs');
  const {encodeObservation} = await import('./encoder.mjs');
  const {loadReadyRoster} = await import('./roster.mjs');

  const data = loadData();
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const {roster, monsterVocab, moveVocab} = loadReadyRoster(data);
  const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));
  const c0 = structuredClone(roster[0].config);
  const c1 = structuredClone(roster[1].config);

  const st = createBattle({seed: 7, mode: 'experimental', teams: [[c0], [c1]], challenger: 0}, data);
  st.challengerKnown = false;
  st.fighters[0].stats.spd = 220;
  st.fighters[1].stats.spd = 550;
  st.fighters[0].stages.spd = 0;
  st.fighters[1].stages.spd = 0;
  const mem = createLiveMemory(st);
  const encCtx = {data, monsterVocab, moveVocab, moveById, monsterById, publicMoveIdsByMonster, teamSize: 1, obsMode: 'live'};

  // Before tiebreak, challenger is unknown (global[2] = 0.5)
  assert.equal(encodeObservation(st, 0, encCtx, mem[0]).global[2], 0.5);

  // Side 1 faster on equal-priority moves must set firstSide=1, speedRel=-1 for side 0 and +1 for side 1
  const m0 = st.fighters[0].moves.find(m => (moveById.get(m.id)?.Priority ?? 0) === 0).id;
  const m1 = st.fighters[1].moves.find(m => (moveById.get(m.id)?.Priority ?? 0) === 0).id;
  const st1 = stepBattle(st, [m0, m1], data, undefined, {silent: true});
  updateLiveMemory(mem, st, [m0, m1], st1, data, moveById);
  assert.equal(st1._lastTurnFirstSide, 1, 'faster side 1 must act first');
  assert.equal(mem[0].speedRel.get('0:0'), -1, 'side 0 legally infers it is slower (-1)');
  assert.equal(mem[0].lastTurn.selfWentFirst, -1, 'side 0 lastTurn.selfWentFirst = -1');
  assert.equal(mem[1].speedRel.get('0:0'), 1, 'side 1 legally infers it is faster (+1)');
  assert.equal(mem[1].lastTurn.selfWentFirst, 1, 'side 1 lastTurn.selfWentFirst = +1');
  assert.equal(st1.challengerKnown, false, 'normal speed race must not unlock challengerKnown');

  // Both sides using items resolves by challenger order -> unlocks challengerKnown=true
  const st2 = stepBattle(st1, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data, undefined, {silent: true});
  updateLiveMemory(mem, st1, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], st2, data, moveById);
  assert.equal(st2.challengerKnown, true, 'both-items tiebreak legally reveals challenger');
  assert.equal(encodeObservation(st2, 0, encCtx, mem[0]).global[2], 1.0, 'side 0 now sees true challenger=1');
  assert.equal(encodeObservation(st2, 1, encCtx, mem[1]).global[2], 0.0, 'side 1 now sees true challenger=0');
});
