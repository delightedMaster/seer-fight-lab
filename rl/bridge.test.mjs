import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {isLegalSelection, loadReadyRoster} from './roster.mjs';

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

test('rl/bridge.mjs (1v1) loads all 20 READY meta monsters, enforces sports pool, and runs high-throughput batches', async () => {
  const bridge = startBridge(16, 1);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.team_size, 1);
    assert.equal(info.rule_mode, 'sports');
    assert.equal(info.obs_mode, 'live');
    assert.ok(info.roster.length >= 30, `expected >=30 READY monsters, got ${info.roster.length}`);
    assert.deepEqual(info.dims, {
      global: 34, fighter: 122, action: 34, num_fighters: 2, num_actions: 7,
      history_len: 6, history: 18, history_ids: 4,
    });

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0.length, 16);
    assert.equal(reset.obs0[0].global.length, 34);
    assert.equal(reset.obs0[0].fighters.length, 2);
    assert.equal(reset.obs0[0].fighters[0].length, 122);
    assert.equal(reset.obs0[0].history.length, 6);
    assert.equal(reset.obs0[0].history[0].length, 18);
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
      global: 34, fighter: 122, action: 34, num_fighters: 12, num_actions: 13,
      history_len: 6, history: 18, history_ids: 4,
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
  const {roster} = loadReadyRoster();
  assert.ok(roster.length >= 20, `expected >=20 READY monsters, got ${roster.length}`);
  const l2 = roster.filter(r => r.limit === '限2');
  const l3 = roster.filter(r => r.limit === '限3');
  const open = roster.filter(r => !r.limit);
  assert.ok(l2.length >= 3, 'roster should have >=3 限2 monsters to test cap');
  assert.ok(l3.length >= 4, 'roster should have >=4 限3 monsters to test cap');

  assert.equal(isLegalSelection([...l2.slice(0, 2), ...l3.slice(0, 3), open[0]], 'sports'), true);
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...open.slice(0, 3)], 'sports'), false, '3 限2 illegal in sports');
  assert.equal(isLegalSelection([...l3.slice(0, 4), ...open.slice(0, 2)], 'sports'), false, '4 限3 illegal in sports');
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...l3.slice(0, 3)], 'wild'), true, 'wild mode allows >2 限2');
});

test('rl/bridge.mjs supports --build-mode random (2 suits x 3 titles x 4 archetypes x 6 core resistances)', async () => {
  const bridge = startBridge(4, 6, ['--build-mode', 'random']);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.build_mode, 'random');
    assert.deepEqual(info.build_spaces.suits, ['chenxi_zhixing', 'yingyi_caijue']);
    assert.equal(info.build_spaces.titles.length, 3);
    assert.equal(info.build_spaces.archetypes.length, 4);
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

test('rl/encoder.mjs exposes turn-healing, healBlock, blockAttack, outgoingMul, and clearable round counts at indices 72..81', async () => {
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
  assert.equal(st.maxRounds, 50, 'team battles default to 50 rounds');
  st.fighters[0].effects = [
    {id: 57, kind: 'turn', turns: 3, gate: 'skill', spec: {op: 'healFrac', a: 3}},
    {id: 801, kind: 'turn', turns: 2, delay: 1, spec: {op: 'healDealt', pct: 100}},
    {id: 864, kind: 'turn', turns: 2, spec: {op: 'damageReflect', divisor: 2}},
    {id: 776, kind: 'turn', turns: 2, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}},
    {id: 843, kind: 'turn', turns: 2, spec: {op: 'priority', a: 1}},
    {id: 60, kind: 'turn', turns: 2, spec: {op: 'fixed', a: 100}},
    {id: 433, kind: 'turn', turns: 2, spec: {op: 'stageVec', vec: [1, 0, 0, 0, 0, 0]}},
  ];
  st.fighters[1].effects = [
    {id: 679, kind: 'turn', turns: 2, bind: 'foe', spec: {op: 'healBlock'}},
    {id: 863, kind: 'turn', turns: 2, spec: {op: 'blockAttack', actsOn: 'foe'}},
  ];

  const obs = encodeObservation(st, 0, {data, monsterVocab, moveVocab, moveById, teamSize: 2});
  const selfVec = obs.fighters[0];
  const foeVec = obs.fighters[2];
  assert.equal(selfVec.length, FIGHTER_DIM);
  assert.equal(selfVec[72], 0.75, 'turnHealTurns = 3/4');
  assert.equal(selfVec[73], 1, 'healDealtActive visible even when delay:1 before next turn');
  assert.equal(selfVec[74], 0, 'self not heal-blocked');
  assert.equal(selfVec[75], 1, 'foe actsOn:foe blockAttack reflected on self');
  assert.equal(selfVec[76], 1, 'damageReflect visible');
  assert.ok(Math.abs(selfVec[77] - 0.5) < 1e-6, 'outgoingMul 2x -> log2(2)/2 = 0.5');
  assert.ok(Math.abs(selfVec[78] - (1 / 3)) < 1e-6, 'auraPriority +1 -> 1/3');
  assert.equal(selfVec[79], 1, 'turnFixedDmg visible');
  assert.equal(selfVec[80], 1, 'turnStageBuff visible');
  assert.equal(selfVec[81], 1, 'clearableRoundCount clamped to 1 for 7 clearable effects');
  assert.equal(foeVec[74], 1, 'foe healBlock visible');
});

test('rl/bridge.mjs PBRS telescopes with zero cycle arbitrage and gives 0 terminal reward on 50-round draw', async () => {
  const bridge = startBridge(2, 2);
  try {
    const gamma = 0.995;
    const reset = await bridge.send({cmd: 'reset_batch', seeds: [303, 304]});
    assert.equal(reset.ok, true);
    let discSum0 = 0;
    let discPow = 1;
    let outcome0 = null;
    for (let s = 0; s < 160; s++) {
      // Both sides spam HP potions -> forces a 50-round draw!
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
    assert.equal(outcome0, 'draw', 'spamming HP potions should hit 50-round draw');
    const desc = await bridge.send({cmd: 'describe_env', env_idx: 0});
    assert.equal(desc.round, 50, 'draw should occur exactly at round 50');
    // For identical symmetric initial states or any initial state, discounted PBRS sum equals -0.6 * phi(s_0), bounded in [-0.6, 0.6]
    // More importantly, re-running with shaping=0 must give strictly 0.0 on the same 50-round draw:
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
    assert.equal(zeroShpSum, 0, '50-round draw reward with shaping=0 must be strictly 0');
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

  // 5. H=6 History tokens & enemy revealed-move semantics + cast count (indices 112..121)
  assert.equal(FIGHTER_DIM, 122, 'FIGHTER_DIM expanded to 122 (+9 revealed move tags +1 cast count)');
  assert.equal(obsAfterRace.history.length, 6, 'H=6 history window');
  assert.equal(obsAfterRace.history[0].length, 18, 'HISTORY_DIM = 18');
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
});
