import test from 'node:test';
import assert from 'node:assert/strict';

import '../../engine.mjs';
import {
  qilingYuanshen3986,
  isQilingFighter,
  qilingApplyInitialShields,
  qilingOnFoeVoluntarySwitch,
  qilingTriggerSacredMarkBattleEnd,
  qilingIsBenchHpProtected,
  qilingIsBanished,
  qilingClearBanishOnLeave,
  qilingSacredMarkLayers,
  qilingBanishedEnemies,
} from '../../spirits/3986-qiling-yuanshen.mjs';
import {
  maluodisi3739,
  isMaluodisiFighter,
  maluodisiHasNextCrit,
  maluodisiTryRebirth,
  maluodisiTreeSeaOnAllyTrueDmg,
  maluodisiTreeSeaOnFoeSkill,
  maluodisiTreeSeaTurnEnd,
  maluodisiTreeSeaAfterTurnEnd,
} from '../../spirits/3739-maluodisi.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  runRuleHooks,
  registerRule,
  unregisterRule,
  addStage,
  createEmptyStages,
} from '../../kernel/index.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { SKILL_EFFECTS, skillHitCount, applySkillHook } from '../../effects/registry.mjs';
import { isBenchProtected, syncBenchGuard, snapshotBenchResources } from '../../effects/ops.mjs';
import { PRIMITIVES } from '../../traits/primitives.mjs';
import { runRegisteredSpecOp } from '../../kernel/spec-op-registry.mjs';
import { STATUS_DEFS } from '../../statuses.mjs';

const QILING_SOUL_TEXT = '神殇：回合开始时创造神秘结界；神印：背包中对手主动切换精灵登场附1层神印；神谕：背包中己方不在场精灵体力低于1/2时不会下降；神照：首发获30%护盾；神启：回合开始时体力高于1/2免控免弱，低于1/2获30%护盾';
const MALUODISI_SOUL_TEXT = '自身死亡后50%的概率重生一次，消除对手能力提升与回合类效果，未重生则令对手3回合属性技无效；攻击伤害>300吸取300体力，<300下回合必暴；苍茫树海';

function makeFighter(overrides = {}) {
  return {
    name: overrides.name ?? '测试精灵',
    monsterId: overrides.monsterId ?? 9999,
    hp: overrides.hp ?? 1000,
    maxHp: overrides.maxHp ?? 1000,
    tempMaxHp: overrides.tempMaxHp ?? 0,
    shield: overrides.shield ?? 0,
    barrier: overrides.barrier ?? 0,
    type: overrides.type ?? 1,
    stages: overrides.stages ?? createEmptyStages(),
    statuses: overrides.statuses ?? [],
    effects: overrides.effects ?? [],
    moves: overrides.moves ?? [
      { id: 1, name: '技能1', pp: 5, maxPp: 5 },
      { id: 2, name: '技能2', pp: 5, maxPp: 5 },
      { id: 3, name: '技能3', pp: 5, maxPp: 5 },
      { id: 4, name: '技能4', pp: 5, maxPp: 5 },
    ],
    traits: overrides.traits ?? [],
    traitState: overrides.traitState ?? {},
    soul: overrides.soul ?? null,
    vanished: Boolean(overrides.vanished),
  };
}

function makeQiling(overrides = {}) {
  const compiled = compileSoulText(QILING_SOUL_TEXT);
  return makeFighter({
    name: '启灵元神',
    monsterId: 3986,
    hp: 1165,
    maxHp: 1165,
    soul: { id: 'effectIcon:1246', desc: QILING_SOUL_TEXT },
    traits: compiled.rules,
    ...overrides,
  });
}

function makeMaluodisi(overrides = {}) {
  const compiled = compileSoulText(MALUODISI_SOUL_TEXT);
  return makeFighter({
    name: '玛洛迪斯',
    monsterId: 3739,
    hp: 1200,
    maxHp: 1200,
    soul: { id: 'effectIcon:1017', desc: MALUODISI_SOUL_TEXT },
    traits: compiled.rules,
    moves: [
      { id: 29211, name: '浩域森罗', pp: 2, maxPp: 5 },
      { id: 32665, name: '苍茫归元息', pp: 1, maxPp: 5 },
      { id: 32662, name: '逆界灵光', pp: 18, maxPp: 20 },
      { id: 26425, name: '万木复苏', pp: 3, maxPp: 5 },
    ],
    ...overrides,
  });
}

function makeGrantTurnHelper() {
  return {
    grantTurn(fighter, id, turns, fields = {}) {
      const fx = {
        id,
        kind: 'turn',
        turns,
        hits: fields.hits ?? null,
        shield: null,
        bind: fields.bind ?? 'self',
        ...(fields.spec ? { spec: fields.spec } : {}),
      };
      fighter.effects = (fighter.effects || []).filter(
        (e) => !(e.id === id && (!fx.spec?.op || e.spec?.op === fx.spec.op)),
      );
      fighter.effects.push(fx);
      return fx;
    },
    buffAll(c, delta, fighter = c.self) {
      for (const k of ['atk', 'def', 'spAtk', 'spDef', 'accuracy', 'spd']) {
        addStage(fighter, k, delta);
      }
      return true;
    },
  };
}

// ==================== Plugin Registration & Soul Compilers ====================

test('Plugin registration: 3986 & 3739 registered with priority 200 and exact exclusive SEs', () => {
  const p3986 = getSpiritPlugin(3986);
  const p3739 = getSpiritPlugin(3739);
  assert.equal(p3986, qilingYuanshen3986);
  assert.equal(p3739, maluodisi3739);
  assert.equal(p3986.compilerPriority, 200);
  assert.equal(p3739.compilerPriority, 200);

  // Exclusive SEs for 3986 (with shapes)
  for (const id of [1500, 1529, 1532, 1533, 1534, 1536]) {
    assert.ok(id in p3986.sideEffects, `3986 missing exclusive SE#${id}`);
    assert.ok(SKILL_EFFECTS.has(id), `SKILL_EFFECTS missing SE#${id}`);
    assert.equal(typeof p3986.sideEffects[id].shape, 'string', `SE#${id} missing shape`);
  }
  assert.equal(Object.keys(p3986.sideEffects).length, 6);

  // Exclusive SEs for 3739 (must NOT own shared SE#1695)
  assert.deepEqual(Object.keys(p3739.sideEffects).map(Number).sort((a, b) => a - b), [1296, 2355]);
  assert.equal('1695' in p3739.sideEffects, false);
  for (const id of [1296, 2355]) {
    assert.ok(SKILL_EFFECTS.has(id), `SKILL_EFFECTS missing SE#${id}`);
    assert.equal(typeof p3739.sideEffects[id].shape, 'string', `SE#${id} missing shape`);
  }

  // Soul compilation checks
  const qRes = compileSoulText(QILING_SOUL_TEXT);
  assert.equal(qRes.supported, true);
  assert.deepEqual(qRes.families, ['meta-qiling-3986']);
  assert.equal(qRes.rules.length, 3);

  const mRes = compileSoulText(MALUODISI_SOUL_TEXT);
  assert.equal(mRes.supported, true);
  assert.deepEqual(mRes.families, ['meta-maluodisi-3739']);
  assert.equal(mRes.rules.length, 2);

  // Verify stay keys exclude battle-long persistent keys
  assert.equal(p3986.state.stay.includes('qilingShenzhaoApplied'), false);
  assert.equal(p3986.state.stay.includes('qilingSacredMarks'), false);
  assert.equal(p3739.state.stay.includes('maluoRebirthChecked'), false);
  assert.equal(p3739.state.stay.includes('maluo2190TempMaxHp'), false);
});

// ==================== #3986 启灵元神 Tests & Gap Fix L346 ====================

test('3986 S1/S2/S4/S5: Shenzhao shield, Shenqi odd-HP boundary, Shenshang banish, Shenyin boss guard', () => {
  const qiling = makeQiling({ hp: 1165, maxHp: 1165 });
  const leadA = makeFighter({ name: '己方首发', hp: 1000, maxHp: 1000 });
  const foe0 = makeFighter({ name: '敌0' });
  const foe1 = makeFighter({ name: '敌1' });
  const foe2 = makeFighter({ name: '敌2' });
  const foe3 = makeFighter({ name: '敌3' });
  const foe4 = makeFighter({ name: '敌4' });
  const state = {
    boss: 0,
    round: 1,
    active: [0, 0],
    fighters: [leadA, foe0],
    teams: [[leadA, qiling], [foe0, foe1, foe2, foe3, foe4]],
  };

  assert.equal(isQilingFighter(qiling), true);

  // S4 via ON_ROUND_LIFECYCLE battleInit (uses Qiling maxHp * 0.3 = 349)
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'battleInit', state, log: () => {} });
  assert.equal(leadA.shield, Math.floor(1165 * 0.3));
  assert.equal(qilingApplyInitialShields(state, () => {}), false, 'Shenzhao must not reapply');

  // State must remain structuredClone-safe
  assert.doesNotThrow(() => structuredClone(state));

  // S2-1 & S2-2: voluntary switch-in adds sacred mark in PvP, blocked in PvE
  state.boss = 1;
  assert.equal(qilingOnFoeVoluntarySwitch(state, 1, foe1, () => {}), false, 'Shenyin must be boss-invalid');
  state.boss = 0;
  runRuleHooks(RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN, { state, side: 1, incoming: foe1, log: () => {} });
  state.fighters[1] = foe1;
  state.active[1] = 1;
  assert.equal(qilingSacredMarkLayers(foe1), 1);

  const dmgCalls = [];
  state.boss = 1;
  assert.equal(qilingTriggerSacredMarkBattleEnd(state, () => {}), false, 'Shenyin battlePhaseEnd must be boss-invalid');
  state.boss = 0;
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
    phase: 'battlePhaseEnd',
    state,
    log: () => {},
    damage: (tgt, amt, meta) => { dmgCalls.push({ tgt, amt, meta }); return amt; },
  });
  assert.equal(dmgCalls.length, 1);
  assert.equal(dmgCalls[0].amt, Math.floor(1165 / 8));
  assert.equal(dmgCalls[0].meta.channel, 'trueDamage');

  // S1: Shenshang banish & BLOCKS_BENCH_SLOT_SWITCH & ON_FIGHTER_LEAVE_FIELD clear
  state.fighters[0] = qiling;
  state.active[0] = 1;
  PRIMITIVES.qilingTurnStart(null, { state, self: qiling, side: 0, random: () => 0.1, log: () => {} });
  const banished = qilingBanishedEnemies(state, 1);
  assert.ok(banished.length >= 1);
  const slot = state.teams[1].indexOf(banished[0]);
  assert.equal(qilingIsBanished(state, 1, slot), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_BENCH_SLOT_SWITCH, { state, side: 1, slot }), true);

  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, { state, side: 0, fighter: qiling, reason: 'voluntarySwitch' });
  assert.equal(qilingIsBanished(state, 1, slot), false);
  qilingClearBanishOnLeave(state, 0);

  // S5: exact 1/2 even HP triggers neither branch
  const evenQ = makeQiling({ hp: 500, maxHp: 1000, shield: 0 });
  const evenState = { boss: 0, round: 3, active: [0, 0], fighters: [evenQ, foe0], teams: [[evenQ], [foe0]] };
  PRIMITIVES.qilingTurnStart(null, { state: evenState, self: evenQ, side: 0, log: () => {} });
  assert.equal(evenQ.shield, 0);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: evenQ, battle: evenState }), false);
});

test('3986 Gap Fix L346 S3: BENCH_PROTECT_TEAM protects bench HP only (not PP) and integrates with syncBenchGuard', () => {
  const qiling = makeQiling({ hp: 0, maxHp: 1165 }); // dead but NOT vanished -> passive still active!
  const lead = makeFighter({ name: '在场队友', hp: 900, maxHp: 1000 });
  const lowBench = makeFighter({ name: '残血后台', hp: 400, maxHp: 1000 }); // < 50%
  const foe = makeFighter({ name: '对手', hp: 1000, maxHp: 1000 });
  const state = {
    boss: 0,
    round: 1,
    active: [0, 0],
    fighters: [lead, foe],
    teams: [[lead, lowBench, qiling], [foe]],
  };

  assert.equal(qilingIsBenchHpProtected(state, 0, lowBench), true);
  assert.equal(isBenchProtected(state, 0, { channel: 'hp' }), true);
  assert.equal(isBenchProtected(state, 0, { channel: 'pp' }), false);
  assert.equal(isBenchProtected(state, 0, { channel: 'both' }), false);

  // syncBenchGuard must restore lowBench HP loss without blocking PP loss
  const snap = snapshotBenchResources(state);
  lowBench.hp -= 150;
  lowBench.moves[0].pp -= 1;
  syncBenchGuard(state, snap, () => {});
  assert.equal(lowBench.hp, 400, 'HP reduction must be blocked by Shenyu');
  assert.equal(lowBench.moves[0].pp, 4, 'PP reduction must NOT be blocked by Shenyu');

  // High-HP bench mate check when passed explicitly
  const fullBench = makeFighter({ name: '满血后台', hp: 900, maxHp: 1000 });
  state.teams[0][1] = fullBench;
  assert.equal(qilingIsBenchHpProtected(state, 0, fullBench), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state, side: 0, channel: 'hp', benchFighter: fullBench }), false);
});

test('3986 Gap Fix L346 M3-1: SE#1500 uses standard hitCount hook (3-5 unshielded, 3-8 shielded)', () => {
  const unshielded = makeQiling({ shield: 0 });
  const shielded = makeQiling({ shield: 300 });
  const move = { ID: 33889, Name: '涤罪', Power: 20, Category: 2 };
  const effects = [{ id: 1500, args: [3, 5, 8] }];

  // Base power must NOT be collapsed into c.power * k
  const unCount = skillHitCount(move, effects, () => 0.99, 4, unshielded, null);
  assert.equal(unCount, 5);
  const shCount = skillHitCount(move, effects, () => 0.99, 4, shielded, null);
  assert.equal(shCount, 8);
  const minCount = skillHitCount(move, effects, () => 0.0, 4, shielded, null);
  assert.equal(minCount, 3);

  const powCtx = { hook: 'power', move, power: 20, self: shielded, random: () => 0.99 };
  applySkillHook('power', effects, powCtx);
  assert.equal(powCtx.power, 20, 'SE#1500 must not collapse multi-hit into c.power');
});

test('3986 Exclusive SEs: 1529, 1532, 1533, 1534, 1536', () => {
  const qiling = makeQiling();
  const foe = makeFighter({ name: '对手', hp: 1000, maxHp: 1000 });
  addStage(foe, 'atk', 2);

  // SE#1529 runs at skillEffect, clears stat ups, deals 200 true damage
  let trueDmg = 0;
  const se1529 = SKILL_EFFECTS.get(1529);
  assert.ok(se1529.hooks.includes('skillEffect'));
  se1529.apply({
    hook: 'skillEffect',
    self: qiling,
    target: foe,
    damage: (_t, amt, meta) => { assert.equal(meta.channel, 'trueDamage'); trueDmg += amt; return amt; },
    log: () => {},
  }, [200]);
  assert.equal(foe.stages.atk, 0);
  assert.equal(trueDmg, 200);

  // SE#1533: dealt === 0 (valid hit) deals floor((350 - 0) * 1.2) = 420 true damage
  let dmg1533 = 0;
  SKILL_EFFECTS.get(1533).apply({
    hook: 'afterAttack',
    hit: true,
    dealt: 0,
    self: qiling,
    target: foe,
    damage: (_t, amt) => { dmg1533 += amt; return amt; },
    log: () => {},
  }, [350]);
  assert.equal(dmg1533, 420);

  // SE#1532: no mark => mustCrit; with 2 marks => zero 2 move PPs
  const critCtx = { hook: 'crit', self: qiling, target: foe };
  SKILL_EFFECTS.get(1532).apply(critCtx, []);
  assert.equal(critCtx.mustCrit, true);
  foe.traitState.qilingSacredMarks = 2;
  SKILL_EFFECTS.get(1532).apply({ hook: 'afterAttack', self: qiling, target: foe, random: () => 0, log: () => {} }, []);
  assert.equal(foe.moves.filter((m) => m.pp === 0).length, 2);

  // SE#1534: targets banished foe PP-1; does NOT get blocked by Shenyu HP-only protection
  const benchFoe = makeFighter({ name: '被放逐', hp: 300, maxHp: 1000 });
  const foeQiling = makeQiling({ hp: 1000, maxHp: 1000 });
  const st = {
    boss: 0,
    active: [0, 0],
    fighters: [qiling, foe],
    teams: [[qiling], [foe, benchFoe, foeQiling]],
    qilingBanished: [[], [1]],
  };
  SKILL_EFFECTS.get(1534).apply({ hook: 'afterAttack', state: st, self: qiling, target: foe, side: 0, random: () => 0, log: () => {} }, []);
  assert.ok(benchFoe.moves.every((m) => m.pp === 4));

  // SE#1536: doubled when target has sacred mark
  const helper = makeGrantTurnHelper();
  SKILL_EFFECTS.get(1536).apply({ hook: 'afterAttack', self: qiling, target: foe, log: () => {} }, [1], helper);
  assert.equal(qiling.stages.atk, 2);
});

// ==================== #3739 玛洛迪斯 Tests & Gap Fix L347 ====================

test('3739 Gap Fix L347 S1-1: LETHAL_SURVIVE guards boss === 0 and respects blocksClearStatUp + fires aura', () => {
  const maluo = makeMaluodisi({ hp: 0, maxHp: 1200, tempMaxHp: 252 });
  maluo.moves[0].pp = 0;
  const foe = makeFighter({
    name: '对手',
    hp: 1000,
    maxHp: 1000,
    effects: [{ id: 999, kind: 'turn', turns: 2, spec: { op: 'dummy' } }],
  });
  addStage(foe, 'atk', 2);

  // Boss battle must NOT trigger rebirth
  const pveState = { boss: 1, round: 1, active: [0, 0], fighters: [maluo, foe], teams: [[maluo], [foe]] };
  assert.equal(maluodisiTryRebirth(maluo, foe, pveState, () => 0.1, () => {}), false);
  assert.equal(maluo.hp, 0);
  assert.equal(maluo.traitState.maluoRebirthChecked, undefined);

  // PvP battle: rebirths, clears stat-ups via clearFoeStatUps, and fires ON_STAT_UP_CLEARED aura
  let auraCalls = 0;
  const auraRuleId = 'test:3739-statup-cleared';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, auraRuleId, () => { auraCalls++; return true; });
  try {
    const pvpState = { boss: 0, round: 1, active: [0, 0], fighters: [maluo, foe], teams: [[maluo], [foe]] };
    const survived = runRuleHooks(RULE_CHANNELS.LETHAL_SURVIVE, {
      fighter: maluo,
      state: pvpState,
      random: () => 0.1,
      log: () => {},
      clearRound: (t) => {
        const had = t.effects.length > 0;
        t.effects = [];
        return { cleared: had ? 1 : 0 };
      },
    });
    assert.equal(survived, true);
    assert.equal(isMaluodisiFighter(maluo), true);
    assert.equal(maluo.hp, 1452, 'Must revive to effective max HP (base + tempMaxHp)');
    assert.equal(maluo.moves[0].pp, 5, 'Must restore all PP');
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.effects.length, 0);
    assert.equal(auraCalls, 1, 'clearFoeStatUps must notify ON_STAT_UP_CLEARED aura');
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, auraRuleId);
  }

  // Verify BLOCKS_CLEAR_STAT_UP prevents clearing foe stages during rebirth
  const maluo2 = makeMaluodisi({ hp: 0, maxHp: 1200 });
  const foe2 = makeFighter({ name: '锁强对手', hp: 1000, maxHp: 1000 });
  addStage(foe2, 'atk', 2);
  const blockRuleId = 'test:3739-block-clear-statup';
  registerRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockRuleId, ({ target }) => target === foe2);
  try {
    const pvpState2 = { boss: 0, round: 2, active: [0, 0], fighters: [maluo2, foe2], teams: [[maluo2], [foe2]] };
    assert.equal(maluodisiTryRebirth(maluo2, foe2, pvpState2, () => 0.1, () => {}), true);
    assert.equal(foe2.stages.atk, 2, 'BLOCKS_CLEAR_STAT_UP must protect foe stat ups on rebirth');
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockRuleId);
  }
});

test('3739 Gap Fix L347 S2: Attack-only filter & actual dealt amount heal (not nominal 300)', () => {
  const maluo = makeMaluodisi({ hp: 500, maxHp: 1200 });
  const foe = makeFighter({ name: '脆皮对手', hp: 120, maxHp: 1000 });
  const state = { boss: 0, round: 2, active: [0, 0], fighters: [maluo, foe], teams: [[maluo], [foe]] };

  // Status skill with dealt=0 must NOT grant next-turn must-crit
  PRIMITIVES.maluodisiAfterSkill(null, {
    state,
    self: maluo,
    foe,
    move: { ID: 29211, Category: 4, Power: 0 },
    dealt: 0,
    log: () => {},
  });
  assert.equal(maluodisiHasNextCrit(maluo, { round: 3 }), false);

  // Attack skill dealt=400 > 300: foe only has 120 HP -> actual dealt=120, heal MUST be 120 (not 300!)
  const healed = [];
  PRIMITIVES.maluodisiAfterSkill(null, {
    state,
    self: maluo,
    foe,
    move: { ID: 32665, Category: 2, Power: 160 },
    dealt: 400,
    damage: (t, amt) => {
      const d = Math.min(t.hp, amt);
      t.hp -= d;
      return d;
    },
    heal: (t, amt) => {
      healed.push(amt);
      t.hp += amt;
      return amt;
    },
    log: () => {},
  });
  assert.equal(foe.hp, 0);
  assert.deepEqual(healed, [120], 'Must heal actual dealt amount (120), not nominal 300');
  assert.equal(maluo.hp, 620);

  // Attack skill dealt=200 < 300 grants next-turn must-crit
  PRIMITIVES.maluodisiAfterSkill(null, {
    state,
    self: maluo,
    foe,
    move: { ID: 32662, Category: 2, Power: 85 },
    dealt: 200,
    log: () => {},
  });
  assert.equal(maluodisiHasNextCrit(maluo, { round: 3 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: maluo, state: { round: 3 } }), true);
});

test('3739 Gap Fix L347 S3-2, S3-4, M1-5: True-dmg clear triggers SE#2355, bench +2 PP, no +1 turn on SE#2355', () => {
  const maluo = makeMaluodisi({ hp: 1452, maxHp: 1200, tempMaxHp: 252 });
  maluo.traitState.maluo2190TempMaxHp = 252;
  const ally = makeFighter({
    name: '队友',
    hp: 800,
    maxHp: 1000,
    effects: [{
      id: 2355,
      kind: 'turn',
      turns: 4,
      spec: { op: 'onFoeTurnClearedInflict', clientStatus: 10, statusTurns: 3 },
    }],
  });
  const foe = makeFighter({
    name: '对手',
    hp: 1000,
    maxHp: 1000,
    effects: [{ id: 888, kind: 'turn', turns: 2, spec: { op: 'buff' } }],
  });
  addStage(foe, 'spAtk', 2);

  const state = {
    boss: 0,
    round: 1,
    active: [0, 0],
    fighters: [ally, foe],
    teams: [[ally, maluo], [foe]],
    treeSea: [{ active: true, ownerId: 3739 }, null],
  };

  // M1-5 (SYS-07): SE#2355 moving last must NOT add +1 turn
  const helper = makeGrantTurnHelper();
  const holder = makeFighter();
  SKILL_EFFECTS.get(2355).apply({
    hook: 'afterAttack',
    turnIndex: 1,
    movedFirst: false,
    self: holder,
    target: foe,
    log: () => {},
  }, [4, 10, 3], helper);
  const fx2355 = holder.effects.find((e) => e.id === 2355);
  assert.equal(fx2355.turns, 4, 'SE#2355 must strictly stay 4 turns even when moving last');

  // S3-2: ON_TRUE_DAMAGE_TAKEN without clearRound clears foe round & stat-ups AND triggers SE#2355 confusion
  runRuleHooks(RULE_CHANNELS.ON_TRUE_DAMAGE_TAKEN, {
    fighter: ally,
    amount: 50,
    state,
    log: () => {},
  });
  assert.equal(foe.effects.length, 0);
  assert.equal(foe.stages.spAtk, 0);
  assert.ok(foe.statuses.length > 0, 'SE#2355 confusion must trigger via tree sea true-damage clear');
  assert.equal(STATUS_DEFS[foe.statuses[0].id]?.name, '混乱');

  // S3-2 respect BLOCKS_CLEAR_ROUND / lockRound
  foe.effects = [{ id: 821, kind: 'turn', turns: 2, spec: { op: 'lockRound' } }];
  maluodisiTreeSeaOnAllyTrueDmg(state, 0, foe, null, () => {});
  assert.equal(foe.effects.length, 1, 'lockRound must prevent tree sea round clear');

  // S3-3: ON_FOE_ACTION_OBSERVE damages bench Maluodisi and lowers foe spDef -2 / spd -1
  const beforeHp = maluo.hp;
  runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
    phase: 'postAfterAttack',
    state,
    defenderSide: 0,
    move: { Power: 150 },
    actor: foe,
    log: () => {},
  });
  assert.equal(maluo.hp, beforeHp - 150);
  assert.equal(foe.stages.spDef, -2);
  assert.equal(foe.stages.spd, -1);

  // S3-4: turnEndTeam MUST restore +2 PP to BENCHED alive Maluodisi too!
  const beforePps = maluo.moves.map((m) => m.pp);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
    phase: 'turnEndTeam',
    state,
    side: 0,
    fighter: ally,
    foe,
    random: () => 0.5,
    log: () => {},
  });
  assert.deepEqual(
    maluo.moves.map((m) => m.pp),
    beforePps.map((pp, i) => Math.min(maluo.moves[i].maxPp, pp + 2)),
    'Bench alive Maluodisi must recover +2 PP on all moves',
  );

  // S3-4: postTick collapses tree sea when Maluodisi hp <= maxHp
  maluo.hp = 1100;
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postTick', state, log: () => {} });
  assert.equal(state.treeSea[0], null);
  assert.equal(maluo.tempMaxHp, 0);

  // SE#1296 specOp sanity check
  const healedFighter = makeFighter({ hp: 500, maxHp: 1000 });
  SKILL_EFFECTS.get(1296).apply({ hook: 'afterAttack', self: healedFighter, log: () => {} }, [2, 100], helper);
  assert.equal(healedFighter.effects[0].spec.op, 'ziranBiyou');
  assert.equal(runRegisteredSpecOp(healedFighter.effects[0].spec, { self: healedFighter, random: () => 0.1, log: () => {} }), true);
  assert.equal(healedFighter.hp, 700);
});

test('3739 helpers: tree sea exports work directly', () => {
  const maluo = makeMaluodisi({ hp: 1452, maxHp: 1200, tempMaxHp: 252 });
  maluo.traitState.maluo2190TempMaxHp = 252;
  const foe = makeFighter({ hp: 1000, maxHp: 1000 });
  const state = { boss: 0, round: 1, active: [0, 0], fighters: [maluo, foe], teams: [[maluo], [foe]], treeSea: [{ active: true, ownerId: 3739 }, null] };
  assert.equal(maluodisiTreeSeaOnFoeSkill(state, 0, { Power: 0 }, foe, { log: () => {} }), true);
  assert.equal(maluodisiTreeSeaTurnEnd(state, 0, maluo, foe, { random: () => 0, log: () => {} }), true);
  assert.equal(maluodisiTreeSeaAfterTurnEnd(state, 0, () => {}), false);
  maluo.hp = 1200;
  assert.equal(maluodisiTreeSeaAfterTurnEnd(state, 0, () => {}), true);
});
