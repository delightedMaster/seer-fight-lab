/**
 * Unit tests for Batch 10B single-file spirit plugins:
 *   - #4808 讳迹·米修莉 (simulator/spirits/4808-mixiuli.mjs) + Gap Audit L348
 *   - #4125 洪荒·列奥尼达 (simulator/spirits/4125-leonida.mjs) + Gap Audit L349
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import '../../effects/conditional.mjs';
import '../../effects/meta-batch10b.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  STAY_STATE_KEYS,
  getSpiritPlugin,
  listSoulCompilers,
  queryRuleAny,
  queryRuleFactors,
  registerRule,
  runRegisteredSpecOpsForPhase,
  runRuleHooks,
  unregisterRule,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import {
  MIXIULI_4808_ID,
  mixiuli4808,
  mixiuliApplyCharm,
  mixiuliHasCharm,
  applyStealAndReverseFoeUp4808,
  resolve1011ReflectAtkDamage,
} from '../../spirits/4808-mixiuli.mjs';
import {
  LEONIDA_4125_ID,
  leonida4125,
  leonidaAddZhoubian,
  leonidaSundialLayers,
  leonidaZhoubianLayers,
  leonidaNonTrueDmgScale,
} from '../../spirits/4125-leonida.mjs';

function makeFighter(overrides = {}) {
  return {
    id: overrides.id ?? 1,
    monsterId: overrides.monsterId ?? 9999,
    name: overrides.name ?? '测试精灵',
    maxHp: overrides.maxHp ?? 1000,
    hp: overrides.hp ?? 1000,
    shield: overrides.shield ?? 0,
    barrier: overrides.barrier ?? 0,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0, ...(overrides.stages || {}) },
    statuses: overrides.statuses ? [...overrides.statuses] : [],
    effects: overrides.effects ? [...overrides.effects] : [],
    traitState: overrides.traitState ? structuredClone(overrides.traitState) : {},
    traits: overrides.traits ? [...overrides.traits] : [],
    moves: overrides.moves ? structuredClone(overrides.moves) : [],
    soul: overrides.soul ?? null,
    turnsOnField: overrides.turnsOnField ?? 1,
    ...overrides,
  };
}

function makeBattleState(f0, f1, overrides = {}) {
  return {
    boss: 0,
    round: 1,
    fighters: [f0, f1],
    teams: [[f0], [f1]],
    sideState: [{}, {}],
    ...overrides,
  };
}

function makeCtx(self, target, state, extra = {}) {
  const logs = [];
  const damageCalls = [];
  const ctx = {
    state,
    self,
    target,
    foe: target,
    side: state.fighters.indexOf(self),
    round: state.round,
    approx: false,
    log: (m) => logs.push(m),
    random: () => 0.5,
    damage: (who, amt, meta = {}) => {
      damageCalls.push({ who, amt, meta });
      const actual = Math.min(who.hp, Math.max(0, Math.floor(amt)));
      who.hp -= actual;
      return actual;
    },
    heal: (who, amt) => {
      const n = Math.max(0, Math.floor(amt));
      const before = who.hp;
      who.hp = Math.min(who.maxHp, who.hp + n);
      return who.hp - before;
    },
    clearRound: (who) => {
      const prev = who.effects.length;
      who.effects = who.effects.filter(e => e.kind !== 'turn');
      return { cleared: prev - who.effects.length, blocked: false };
    },
    blocksStatus: () => false,
    blocksStatDown: () => false,
    blocksClearStatUp: () => false,
    canStage: () => true,
    ...extra,
  };
  ctx._logs = logs;
  ctx._damageCalls = damageCalls;
  return ctx;
}

// ==================== #4808 讳迹·米修莉 ====================

test('4808 plugin registration, soul compilation, and exclusive SE ownership', () => {
  assert.equal(getSpiritPlugin(MIXIULI_4808_ID), mixiuli4808);
  assert.equal(mixiuli4808.soulId, 'effectIcon:1999');
  assert.equal(mixiuli4808.compilerPriority, 200);
  for (const id of [978, 1011, 2326, 2328]) {
    assert.ok(SKILL_EFFECTS.has(id), `exclusive SE#${id} must be registered`);
  }
  assert.ok(listSoulCompilers().includes('spirit:4808:soul'));
  const compiled = compileSoulText('登场后攻击技能先制+3且使用攻击技能后吸取对手最大体力的50%，未击败时流血则附加入魅');
  assert.equal(compiled.supported, true);
  assert.deepEqual(compiled.families, ['meta-mixiuli-4808']);
  assert.ok(mixiuli4808.timings.onSkillHit, 'plugin must define onSkillHit timing');
  assert.ok(mixiuli4808.timings.afterSkill, 'plugin must define afterSkill timing');
});

test('4808 L348 S1-2: afterSkill drain heals actual dealt amount, not nominal amt', () => {
  const mx = makeFighter({ monsterId: 4808, name: '米修莉', maxHp: 1000, hp: 500 });
  const foe = makeFighter({ monsterId: 9001, name: '木桩', maxHp: 1000, hp: 1000 });
  const state = makeBattleState(mx, foe);
  const ctx = makeCtx(mx, foe, state, {
    move: { ID: 38055, Category: 1 },
    // Simulate pink resistance reducing 500 nominal drain to 120 actual dealt damage
    damage: (who, _amt, meta) => {
      assert.equal(meta.channel, 'percent');
      const dealt = 120;
      who.hp -= dealt;
      return dealt;
    },
  });
  mixiuli4808.timings.onEntry(ctx);
  mixiuli4808.timings.afterSkill(ctx);
  assert.equal(mx.hp, 620, 'must heal actual dealt (120), not nominal 500');

  // Full pink immunity -> dealt = 0 -> healed = 0
  const mx2 = makeFighter({ monsterId: 4808, name: '米修莉', maxHp: 1000, hp: 500 });
  const foe2 = makeFighter({ monsterId: 9002, name: '免粉', maxHp: 1000, hp: 1000 });
  const ctx2 = makeCtx(mx2, foe2, makeBattleState(mx2, foe2), {
    move: { ID: 38055, Category: 1 },
    damage: () => 0,
  });
  mixiuli4808.timings.afterSkill(ctx2);
  assert.equal(mx2.hp, 500, 'must heal 0 when dealt damage is 0');
});

test('4808 L348 S1-3: round-clear + bleed runs in onSkillHit before damage (only when decay < 3)', () => {
  const mx = makeFighter({ monsterId: 4808, name: '米修莉', traitState: { mxDecayCount: 0 } });
  const foe = makeFighter({
    monsterId: 9001,
    name: '目标',
    effects: [{ id: 1011, kind: 'turn', turns: 2, spec: { op: 'mxReflectAtkDamage', chance: 100 } }],
  });
  const state = makeBattleState(mx, foe);
  const ctx = makeCtx(mx, foe, state, { move: { ID: 38055, Category: 1 } });

  const cleared = mixiuli4808.timings.onSkillHit(ctx);
  assert.equal(cleared, true);
  assert.equal(foe.effects.length, 0, 'round effect must be cleared before damage in onSkillHit');
  assert.ok(foe.statuses.length > 0, 'bleed status must be inflicted on successful clear');

  // After 3 decays, onSkillHit no longer clears round effects
  const mxDecayed = makeFighter({ monsterId: 4808, traitState: { mxDecayCount: 3 } });
  const foe2 = makeFighter({
    monsterId: 9002,
    effects: [{ id: 999, kind: 'turn', turns: 2 }],
  });
  const ctx2 = makeCtx(mxDecayed, foe2, makeBattleState(mxDecayed, foe2), { move: { ID: 38055, Category: 1 } });
  assert.equal(mixiuli4808.timings.onSkillHit(ctx2), false);
  assert.equal(foe2.effects.length, 1);

  // afterSkill must NOT clear round effects anymore
  const mx3 = makeFighter({ monsterId: 4808, traitState: { mxDecayCount: 0 } });
  const foe3 = makeFighter({ monsterId: 9003, effects: [{ id: 999, kind: 'turn', turns: 2 }] });
  const ctx3 = makeCtx(mx3, foe3, makeBattleState(mx3, foe3), { move: { ID: 38055, Category: 1 } });
  mixiuli4808.timings.afterSkill(ctx3);
  assert.equal(foe3.effects.length, 1, 'afterSkill must not clear round effects');
});

test('4808 L348 S3-1: mxCharmed consumed via CONVERT_SELECTED_MOVE preserving slot & ON_FIGHTER_ENTER', () => {
  const mx = makeFighter({ monsterId: 4808, name: '米修莉', hp: 1000 });
  const foe = makeFighter({ monsterId: 9001, name: '对手', hp: 1000 });
  const state = makeBattleState(mx, foe, { pendingNextEntryCharm: [false, true] });

  // ON_FIGHTER_ENTER delivers pending charm from SE#2326
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, { state, side: 1, fighter: foe, log: () => {} });
  assert.equal(mixiuliHasCharm(foe), true);
  assert.equal(state.pendingNextEntryCharm[1], false);

  // CONVERT_SELECTED_MOVE converts to 13749 摸摸 and preserves original slot
  const origSlot = { id: 29000, pp: 5, maxPp: 5 };
  const conv = queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, {
    fighter: foe,
    foe: mx,
    move: { ID: 29000, Name: '原招', Category: 4 },
    slot: origSlot,
    data: null,
    getMoveById: () => null,
    log: () => {},
  });
  assert.ok(conv, 'must convert charmed move');
  assert.equal(conv.move.ID, 13749);
  assert.equal(conv.move.Category, 1);
  assert.equal(conv.slot, origSlot, 'must preserve original slot for PP deduction');
  assert.equal(mixiuliHasCharm(foe), false, 'charm must be consumed after conversion');

  // When not charmed -> returns null/undefined
  const conv2 = queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, {
    fighter: foe, foe: mx, move: { ID: 29000 }, slot: origSlot, data: null, getMoveById: () => null, log: () => {},
  });
  assert.equal(conv2, undefined);

  // When Mixiuli is off-field -> does not consume charm
  mixiuliApplyCharm(foe, () => {});
  const other = makeFighter({ monsterId: 3000, hp: 1000 });
  const conv3 = queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, {
    fighter: foe, foe: other, move: { ID: 29000 }, slot: origSlot, data: null, getMoveById: () => null, log: () => {},
  });
  assert.equal(conv3, undefined);
  assert.equal(mixiuliHasCharm(foe), true, 'charm must stay if Mixiuli is not active opponent');
});

test('4808 L348 SE#978: respects blocksClearStatUp & hasLockStatUp, fires procStatUpClearedAuras even when stat-down immune', () => {
  let auraFiredCount = 0;
  const testRuleId = 'test:4808-978-aura';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, testRuleId, ({ clearedCount }) => {
    auraFiredCount += clearedCount;
    return true;
  }, { priority: 10 });
  try {
    // 1. blocksClearStatUp blocks 978 completely
    const mx1 = makeFighter({ monsterId: 4808 });
    const f1 = makeFighter({ monsterId: 9001, stages: { atk: 2, spd: 1 } });
    const ctx1 = makeCtx(mx1, f1, makeBattleState(mx1, f1), {
      blocksClearStatUp: () => true,
    });
    assert.equal(applyStealAndReverseFoeUp4808(ctx1), false);
    assert.equal(f1.stages.atk, 2);
    assert.equal(mx1.stages.atk, 0);
    assert.equal(auraFiredCount, 0);

    // 2. hasLockStatUp (spec.op 'lockStatUp') blocks 978 completely
    const f2 = makeFighter({
      monsterId: 9002,
      stages: { atk: 2 },
      effects: [{ id: 888, kind: 'turn', turns: 2, spec: { op: 'lockStatUp' } }],
    });
    const ctx2 = makeCtx(mx1, f2, makeBattleState(mx1, f2));
    assert.equal(applyStealAndReverseFoeUp4808(ctx2), false);
    assert.equal(f2.stages.atk, 2);

    // 3. Foe immune to stat-down -> still steals & clears positive stages to 0, AND fires procStatUpClearedAuras
    const mx3 = makeFighter({ monsterId: 4808 });
    const f3 = makeFighter({ monsterId: 9003, stages: { atk: 2, def: 1 } });
    const ctx3 = makeCtx(mx3, f3, makeBattleState(mx3, f3), {
      blocksStatDown: () => true,
    });
    assert.equal(applyStealAndReverseFoeUp4808(ctx3), true);
    assert.equal(mx3.stages.atk, 2);
    assert.equal(mx3.stages.def, 1);
    assert.equal(f3.stages.atk, 0, 'positive stages must be cleared to 0 when stolen');
    assert.equal(f3.stages.def, 0);
    assert.equal(auraFiredCount, 2, 'procStatUpClearedAuras must fire even when stat-down immune');

    // 4. Dedupe across ON_BEFORE_ATTACK_STRIKE (978+2328) and skillEffect
    const mx4 = makeFighter({ monsterId: 4808 });
    const f4 = makeFighter({ monsterId: 9004, stages: { atk: 3 } });
    const st4 = makeBattleState(mx4, f4);
    const strike4 = makeCtx(mx4, f4, st4, { move: { ID: 38055, Category: 1, SideEffect: [978, 2328] } });
    runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
      state: st4, self: mx4, target: f4, move: strike4.move, turnIndex: 1, strike: strike4, log: () => {},
    });
    assert.equal(mx4.stages.atk, 3);
    assert.equal(f4.stages.atk, -3);
    const se978 = SKILL_EFFECTS.get(978);
    assert.deepEqual(se978.hooks, ['skillEffect']);
    assert.equal(se978.apply({ ...strike4, strike: strike4, hook: 'skillEffect' }, []), false, 'must dedupe same strike');
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, testRuleId);
  }
});

test('4808 L348 SE#1011: exact duration (no +1 on moving second), INTERCEPT_ATTACK_BLOCK ignores ignoreAttackImmune, reflects via trueDamage', () => {
  const mx = makeFighter({ monsterId: 4808, name: '米修莉', hp: 1000 });
  const foe = makeFighter({ monsterId: 9001, name: '攻击者', hp: 1000 });
  const state = makeBattleState(mx, foe);
  const ctx = makeCtx(mx, foe, state, { turnIndex: 1, movedFirst: false });

  // Duration must be exactly a[0] = 3 even when moving second!
  SKILL_EFFECTS.get(1011).apply({ ...ctx, hook: 'afterAttack' }, [3, 100]);
  const fx = mx.effects.find(e => e.id === 1011);
  assert.ok(fx);
  assert.equal(fx.turns, 3, 'SYS-07: SE#1011 must NOT add +1 turn when moving second');

  // Ordinary ignoreAttackImmune: true must NOT pierce 1011; reflects via 'trueDamage' channel
  const atkMove = { ID: 10001, Category: 1 };
  const blocked = queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: mx, attacker: foe, move: atkMove, amount: 300,
    ignoreAttackImmune: true, canReflect: true, state, log: () => {}, ctx,
  });
  assert.equal(blocked, true, '1011 must block even when ignoreAttackImmune is true');
  assert.equal(foe.hp, 700);
  assert.equal(ctx._damageCalls[0].meta.channel, 'trueDamage', '1011 must reflect via trueDamage channel, not direct');

  // canReflect: false (e.g. 水王四泪) pierces 1011
  const resPierced = resolve1011ReflectAtkDamage({
    target: mx, attacker: foe, move: atkMove, amount: 200, canReflect: false, log: () => {}, ctx,
  });
  assert.equal(resPierced.immune, false);
  assert.equal(resPierced.reflected, 0);
  assert.equal(foe.hp, 700);
});

test('4808 SE#2326, SE#2328, unbeatenEnd mustHit, and turnStart low/high HP branches', () => {
  const mx = makeFighter({
    monsterId: 4808, hp: 900, maxHp: 1000,
    moves: [{ id: 1, pp: 1, maxPp: 5 }],
  });
  const foe = makeFighter({
    monsterId: 9001, hp: 1000, maxHp: 1000,
    moves: [
      { id: 10, _cat: 4, pp: 5, maxPp: 5 },
      { id: 11, _cat: 4, pp: 5, maxPp: 5 },
      { id: 12, _cat: 1, pp: 5, maxPp: 5 },
    ],
  });
  const state = makeBattleState(mx, foe);
  const ctx = makeCtx(mx, foe, state);

  // Low HP branch -> status prio +1 & turnEnd restores 1 + 2 = 3 PP
  mixiuli4808.timings.turnStart(ctx);
  const pCtx = { ...ctx, move: { Category: 4 }, priorityAdd: 0 };
  mixiuli4808.timings.priority(pCtx);
  assert.equal(pCtx.priorityAdd, 1);
  mixiuli4808.timings.turnEnd(ctx);
  assert.equal(mx.moves[0].pp, 4);
  assert.equal(mx.traitState.mxDecayCount, 1);
  assert.equal(mx.hp, 1000); // capped at maxHp

  // unbeatenEnd with no bleed -> sets mxMustHitRound = round + 1
  mixiuli4808.timings.unbeatenEnd(ctx);
  state.round = 2;
  assert.equal(queryRuleAny(RULE_CHANNELS.FORCE_MUST_HIT, { fighter: mx, state }), true);

  // SE#2328 power boost when moving second
  const powCtx = { ...ctx, hook: 'power', turnIndex: 1, power: 160, move: { Power: 160 } };
  assert.equal(SKILL_EFFECTS.get(2328).apply(powCtx, [60]), true);
  assert.equal(powCtx.power, 256);
  assert.equal(powCtx.variablePower, true);

  // SE#2326 immediate KO sets pendingNextEntryCharm on foe side
  foe.hp = 0;
  const koCtx = { ...ctx, hook: 'afterAttack', targetHpBefore: 500 };
  assert.equal(SKILL_EFFECTS.get(2326).apply(koCtx, []), true);
  assert.equal(state.pendingNextEntryCharm[1], true);

  assert.doesNotThrow(() => structuredClone(mx.traitState));
});

// ==================== #4125 洪荒·列奥尼达 ====================

test('4125 plugin registration, stay state lifecycle, soul compilation, and GRANT_PRIMARY_MARK', () => {
  assert.equal(getSpiritPlugin(LEONIDA_4125_ID), leonida4125);
  assert.equal(leonida4125.soulId, 'effectIcon:2051');
  assert.equal(leonida4125.compilerPriority, 200);
  for (const id of [1622, 2396, 2397, 2398, 2399, 2400, 2401]) {
    assert.ok(SKILL_EFFECTS.has(id), `exclusive SE#${id} must be registered`);
  }
  assert.equal(STAY_STATE_KEYS.has('leoSundial'), false, 'leoSundial MUST NOT be in stay (persists across switches)');
  assert.equal(STAY_STATE_KEYS.has('leoZhoubian'), true);
  assert.equal(STAY_STATE_KEYS.has('leoZhoubianEntryRound'), true);

  assert.ok(listSoulCompilers().includes('spirit:4125:soul'));
  const compiled = compileSoulText('获得旧日之晷并附加宙变之殢');
  assert.equal(compiled.supported, true);
  assert.deepEqual(compiled.families, ['meta-leonida-4125']);

  // GRANT_PRIMARY_MARK bumps leoSundial for 4125 (cap 5), ignores other spirits
  const leo = makeFighter({ monsterId: 4125, name: '列奥尼达' });
  const other = makeFighter({ monsterId: 9999, name: '其他' });
  assert.equal(runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: other, log: () => {} }), false);
  for (let i = 1; i <= 5; i++) {
    assert.equal(runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: leo, log: () => {} }), true);
    assert.equal(leonidaSundialLayers(leo), i);
  }
  assert.equal(runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: leo, log: () => {} }), false);
  assert.equal(leonidaSundialLayers(leo), 5);
});

test('4125 L349 S1-2 & S1-3: II-class eat-moon uses actual gained; failed-status drain heals actual dealt', () => {
  // Different category move when full HP -> gained = 0 -> pink damage = 0
  const leo = makeFighter({
    monsterId: 4125, maxHp: 900, hp: 900,
    traitState: { leoLastMoveCat: 1 },
  });
  const foe = makeFighter({ monsterId: 9001, maxHp: 900, hp: 900 });
  const state = makeBattleState(leo, foe);
  const ctx = makeCtx(leo, foe, state, {
    move: { ID: 29253, Category: 4 },
    blocksStatus: () => true, // force drain fallback
    damage: (who, _amt, meta) => {
      assert.equal(meta.channel, 'percent');
      const dealt = 100; // simulate pink resistance
      who.hp -= dealt;
      return dealt;
    },
  });
  leonida4125.timings.afterSkill(ctx);
  // Eat-moon gained=0 so NO eat-moon damage; drain fallback dealt 100 -> heals 100 (capped at maxHp 900)
  assert.equal(foe.hp, 800, 'only drain fallback (100) should deal damage, eat-moon must deal 0 at full HP');

  // Same setup when Leo is injured (hp=400/900): drain fallback dealt=100, heal must be capped at 100 (NOT nominal 300)
  const leo2 = makeFighter({
    monsterId: 4125, maxHp: 900, hp: 400,
    traitState: { leoLastMoveCat: 1 },
  });
  const foe2 = makeFighter({ monsterId: 9002, maxHp: 900, hp: 900 });
  const ctx2 = makeCtx(leo2, foe2, makeBattleState(leo2, foe2), {
    move: { ID: 38249, Category: 1 }, // same cat -> no eat-moon, only status->drain fallback
    blocksStatus: () => true,
    damage: (who) => { who.hp -= 100; return 100; },
  });
  leonida4125.timings.afterSkill(ctx2);
  assert.equal(leo2.hp, 500, 'SYS-02: failed-status drain must heal actual dealt (100), not nominal 300');
});

test('4125 L349 S3-2: leoZhoubian non-true-damage halving uses actual turnsOnField <= k', () => {
  const victim = makeFighter({ monsterId: 9001, turnsOnField: 2 });
  const state = makeBattleState(makeFighter({ monsterId: 4125 }), victim, { round: 2 });

  // Victim has been on field 2 turns, receives 1 layer -> turnsOnField (2) <= k (1) is FALSE -> NOT halved!
  leonidaAddZhoubian(victim, 1, state, () => {});
  assert.equal(leonidaNonTrueDmgScale(victim, state), 1);
  assert.deepEqual(queryRuleFactors(RULE_CHANNELS.SELF_ATTACK_PENALTY_MUL, { attacker: victim, state }), []);

  // Add 2 more layers (total k = 3) -> turnsOnField (2) <= 3 is TRUE -> halved (0.5)!
  leonidaAddZhoubian(victim, 2, state, () => {});
  assert.equal(leonidaZhoubianLayers(victim), 3);
  assert.equal(leonidaNonTrueDmgScale(victim, state), 0.5);
  assert.deepEqual(queryRuleFactors(RULE_CHANNELS.SELF_ATTACK_PENALTY_MUL, { attacker: victim, state }), [0.5]);

  // Turn 4 (turnsOnField = 4 > 3) -> no longer halved
  victim.turnsOnField = 4;
  assert.equal(leonidaNonTrueDmgScale(victim, { ...state, round: 4 }), 1);
  assert.deepEqual(queryRuleFactors(RULE_CHANNELS.SELF_ATTACK_PENALTY_MUL, { attacker: victim, state }), []);
});

test('4125 L349 SE#2396: extra:true multiplicative outgoing amp stacks 0..4 (30%..120%)', () => {
  const leo = makeFighter({ monsterId: 4125 });
  const foe = makeFighter({ monsterId: 9001 });
  const state = makeBattleState(leo, foe);
  const se2396 = SKILL_EFFECTS.get(2396);

  // 0 stacks -> no amp
  const out0 = { ...makeCtx(leo, foe, state), hook: 'outgoing', outgoingMul: 1, ampAddPct: 0, ampExtraMuls: [] };
  assert.equal(se2396.apply(out0, []), false);

  // Use twice -> 2 stacks -> +60% in EXTRA (multiplicative ampExtraMuls), NOT in ampAddPct!
  se2396.apply({ ...makeCtx(leo, foe, state), hook: 'afterAttack' }, []);
  se2396.apply({ ...makeCtx(leo, foe, state), hook: 'afterAttack' }, []);
  const out2 = { ...makeCtx(leo, foe, state), hook: 'outgoing', outgoingMul: 1, ampAddPct: 0, ampExtraMuls: [] };
  assert.equal(se2396.apply(out2, []), true);
  assert.equal(out2.ampAddPct, 0, 'SYS-04: SE#2396 must NOT enter additive ampAddPct');
  assert.deepEqual(out2.ampExtraMuls, [1.6], 'SYS-04: SE#2396 must apply as multiplicative ampExtraMuls');
});

test('4125 L349 SE#1622: exact duration (no +1 on moving second), NEGATE_INCOMING_SKILL, and TURN_END specOp guard', () => {
  const leo = makeFighter({
    monsterId: 4125,
    soul: { id: 'effectIcon:2051' },
    traits: [{ hook: 'turnStart', op: 'spirit:4125:turnStart' }],
    traitState: { leoSundial: 1, leoSundialNullUsed: 0 },
  });
  const foe = makeFighter({
    monsterId: 9001,
    moves: [{ id: 500, _cat: 1, pp: 1, maxPp: 5 }],
  });
  const state = makeBattleState(leo, foe);
  const ctx = makeCtx(leo, foe, state, { turnIndex: 1, movedFirst: false });

  // Duration must be exactly 3 even when moving second (SYS-07)
  SKILL_EFFECTS.get(1622).apply({ ...ctx, hook: 'afterAttack' }, [3, 100, 1, 50]);
  const fx = leo.effects.find(e => e.id === 1622);
  assert.ok(fx);
  assert.equal(fx.turns, 3, 'SYS-07: SE#1622 must NOT add +1 turn when moving second');

  // NEGATE_INCOMING_SKILL negates foe's status skill via 1622
  const negatedStatus = queryRuleAny(RULE_CHANNELS.NEGATE_INCOMING_SKILL, {
    actor: foe, opponent: leo, move: { ID: 600, Category: 4 },
    slot: { id: 600, pp: 5 }, ppBefore: 5, actedFirst: true, state, log: () => {},
    foeCtx: () => ctx,
  });
  assert.equal(negatedStatus, true);

  // Next round: 1622 did NOT trigger -> TURN_END specOp grants 162201 50% incoming guard
  state.round = 2;
  const teCtx = makeCtx(leo, foe, state);
  const dispatched = runRegisteredSpecOpsForPhase(leo, SPEC_OP_PHASES.TURN_END, teCtx);
  assert.equal(dispatched, 1);
  assert.ok(leo.effects.some(e => e.id === 162201 && e.spec?.pct === 50), 'TURN_END specOp must grant guard');

  // NEGATE_INCOMING_SKILL also triggers old-sundial nullify for PP=1 move
  const negatedPp1 = queryRuleAny(RULE_CHANNELS.NEGATE_INCOMING_SKILL, {
    actor: foe, opponent: leo, move: { ID: 500, Category: 1, pp: 1 },
    slot: foe.moves[0], ppBefore: 1, actedFirst: true, state, log: () => {},
    foeCtx: () => ctx,
  });
  assert.equal(negatedPp1, true);
  assert.equal(leo.traitState.leoSundialNullUsed, 1);
});

test('4125 SE#2397, SE#2398, SE#2399, SE#2400, SE#2401 and JSON serializability', () => {
  const leo = makeFighter({
    monsterId: 4125, maxHp: 900, hp: 900,
    traitState: { leoSundial: 3, leoLastMoveCat: 1 },
  });
  const foe = makeFighter({
    monsterId: 9001, maxHp: 900, hp: 900,
    statuses: [{ id: 11, turns: 1 }],
    traitState: { leoZhoubian: 3 },
  });
  const state = makeBattleState(leo, foe);

  // SE#2398 (no abnormal on self) -> buffs all +1 and adds 1 zhoubian to foe
  SKILL_EFFECTS.get(2398).apply({ ...makeCtx(leo, foe, state), hook: 'afterAttack' }, [1, 3]);
  assert.equal(leo.stages.atk, 1);
  assert.equal(leonidaZhoubianLayers(foe), 4);

  // SE#2399 (status block active on leo via 1622) -> refreshes weakness turns to 1 + sundial (4)
  leo.effects.push({ id: 1622, kind: 'turn', turns: 2, spec: { op: 'leoChanceBlockStatusOrGuard' } });
  SKILL_EFFECTS.get(2399).apply({ ...makeCtx(leo, foe, state), hook: 'beforeAttack' }, []);
  assert.equal(foe.statuses.find(s => s.id === 11)?.turns, 4);

  // SE#2400 -> clears move category record on non-KO
  SKILL_EFFECTS.get(2400).apply({ ...makeCtx(leo, foe, state), hook: 'afterAttack' }, []);
  assert.equal(leo.traitState.leoLastMoveCat, null);
  assert.equal(leo.traitState.leoClearRecordRound, state.round);

  // SE#2401 -> scales with total deaths (1 dead bench ally)
  const deadAlly = makeFighter({ monsterId: 8888, hp: 0, maxHp: 900 });
  state.teams[0].push(deadAlly);
  const out2401 = { ...makeCtx(leo, foe, state), hook: 'outgoing', ampAddPct: 0 };
  SKILL_EFFECTS.get(2401).apply(out2401, []);
  assert.equal(out2401.ampAddPct, 30);

  // SE#2397 -> KO transfers foe's 4 zhoubian layers into star sub-statuses (29/33/37)
  foe.hp = 0;
  SKILL_EFFECTS.get(2397).apply({ ...makeCtx(leo, foe, state), hook: 'afterAttack', targetHpBefore: 500 }, []);
  assert.equal(leonidaZhoubianLayers(foe), 0);
  const starTurns = leo.statuses.filter(s => [29, 33, 37].includes(s.id)).reduce((acc, s) => acc + s.turns, 0);
  assert.equal(starTurns, 12, '4 zhoubian layers must convert to 12 total turns of star sub-statuses');

  assert.doesNotThrow(() => structuredClone(leo.traitState));
});
