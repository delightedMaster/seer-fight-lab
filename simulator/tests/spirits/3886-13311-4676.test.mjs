import test from 'node:test';
import assert from 'node:assert/strict';
import '../../engine.mjs';
import {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  queryRuleAny,
  queryRuleSum,
  applyRuleDamageCaps,
  runRuleHooks,
  getSpiritPlugin,
  runRegisteredOnLeave,
} from '../../kernel/index.mjs';
import { SKILL_EFFECTS, CONDITIONAL_HELPERS, resolveMoveStageView } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { emit } from '../../traits/index.mjs';
import { runStaticAudit } from '../../audit-static.mjs';

import {
  keerde3886,
  keerdeJishaLayers,
  keerdeAddJisha,
  keerdeSushuangOf,
  keerdeAddSushuang,
  keerdeOnSkillDamageReduced,
} from '../../spirits/3886-keerde.mjs';
import {
  shengguangSp13311,
  ensureShenhunState,
  getShenhunState,
  shenhunTriggerLethalTransform,
  shenhunTriggerVirtualLethal,
  isStatusImmuneForSelf,
  isStatDownImmuneForSelf,
  isChannelImmuneForSelf,
} from '../../spirits/13311-shengguang-sp.mjs';
import {
  misitike4676,
  chiyongLayers,
  addChiyongLock,
} from '../../spirits/4676-misitike.mjs';

function mkStages(init = {}) {
  return { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0, ...init };
}

function mkFighter(overrides = {}) {
  return {
    monsterId: 1000,
    name: '测试精灵',
    hp: 1000,
    maxHp: 1000,
    type: 1,
    stats: { hp: 1000, atk: 600, def: 400, spAtk: 600, spDef: 400, spd: 500 },
    stages: mkStages(),
    statuses: [],
    effects: [],
    traits: [],
    traitState: {},
    moves: [],
    ...overrides,
  };
}

// ============================================================================
// #3886 冰魄·柯尔德 (effectIcon:1971)
// ============================================================================

test('3886 冰魄·柯尔德: plugin registration, soul compilation, and S1-1 battlePhaseEnd + attribute 60% reduction', () => {
  assert.equal(getSpiritPlugin(3886), keerde3886);
  const compiled = compileSoulText('自身受到的技能伤害额外减少60%，寂杀之魄与肃霜之禁');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.rules.some((r) => r.hook === 'battlePhaseEnd'), 'S1-1: must compile battlePhaseEnd hook');
  assert.ok(!compiled.rules.some((r) => r.hook === 'turnEnd'), 'S1-1: <200 dual true-dmg moved off turnEnd');
  assert.ok(compiled.rules.some((r) => r.hook === 'modifyDamage'), 'S1-1: must compile modifyDamage for attribute damage');

  const keerde = mkFighter({
    monsterId: 3886,
    name: '冰魄·柯尔德',
    soul: { id: 'effectIcon:1971' },
    traits: compiled.rules,
  });
  const foe = mkFighter({ monsterId: 2000, name: '对手' });
  const state = { boss: 0, round: 1, fighters: [keerde, foe], sideState: [{}, {}] };

  // Attribute damage triggers 60% reduction via modifyDamage
  const attrMod = { self: keerde, foe, target: foe, state, channel: 'attribute', incomingMul: 1 };
  emit('modifyDamage', attrMod, keerde.traits);
  assert.equal(attrMod.incomingMul, 0.4);
  assert.equal(attrMod.trackReducedDamage, true);

  // True damage is NOT reduced by modifyDamage
  const trueMod = { self: keerde, foe, target: foe, state, channel: 'trueDamage', incomingMul: 1 };
  emit('modifyDamage', trueMod, keerde.traits);
  assert.equal(trueMod.incomingMul, 1);

  // Reduced amount < 200 (120) recorded via ON_SKILL_DAMAGE_REDUCED -> fires dual true damage at battlePhaseEnd
  keerdeOnSkillDamageReduced(keerde, foe, 120, state, () => {});
  const dmgLog = [];
  const mockDamage = (t, amt, meta) => {
    dmgLog.push({ target: t.name, amt, channel: meta.channel });
    t.hp = Math.max(0, t.hp - amt);
    return amt;
  };
  emit('battlePhaseEnd', { self: keerde, foe, target: foe, state, damage: mockDamage, log: () => {} }, keerde.traits);
  assert.deepEqual(dmgLog, [
    { target: '冰魄·柯尔德', amt: 120, channel: 'trueDamage' },
    { target: '对手', amt: 120, channel: 'trueDamage' },
  ]);
  assert.equal(keerdeJishaLayers(keerde), 1, 'Self true damage grants 1 layer of 寂杀之魄');
});

test('3886 冰魄·柯尔德: S3-2 SKILL_DAMAGE_CAP covers attack & attribute, and onLeave handles KO & voluntarySwitch', () => {
  const compiled = compileSoulText('自身受到的技能伤害额外减少60%，寂杀之魄与肃霜之禁');
  const keerde = mkFighter({ monsterId: 3886, name: '冰魄·柯尔德', soul: { id: 'effectIcon:1971' }, traits: compiled.rules });
  const foe = mkFighter({ monsterId: 2000, name: '对手' });
  const state = { boss: 0, round: 1, fighters: [keerde, foe] };

  keerdeAddJisha(keerde, 1);
  keerdeAddSushuang(foe, 200);
  assert.equal(keerdeSushuangOf(foe), 200);

  // Attribute damage is capped to 200 and decays by 200 - 50*1 = 150 -> 50 remaining
  const attrCap = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
    attacker: foe, defender: keerde, channel: 'attribute', ignoreDamageCap: false, state, log: () => {},
  }, 500);
  assert.equal(attrCap.amount, 200);
  assert.equal(attrCap.capped, true);
  assert.equal(keerdeSushuangOf(foe), 50);

  // Voluntary switch decays remaining 50 -> 0
  keerdeAddSushuang(foe, 150); // back to 200
  runRegisteredOnLeave(foe, { reason: 'voluntarySwitch', foe: keerde, log: () => {} });
  assert.equal(keerdeSushuangOf(foe), 50);

  // Expel does NOT decay sushuang
  runRegisteredOnLeave(foe, { reason: 'expel', foe: keerde, log: () => {} });
  assert.equal(keerdeSushuangOf(foe), 50);

  // KO clears sushuang completely
  runRegisteredOnLeave(foe, { reason: 'ko', foe: keerde, log: () => {} });
  assert.equal(keerdeSushuangOf(foe), 0);
});

test('3886 冰魄·柯尔德: S2-1/SE#2265 STAGE_VIEW + SE#1482 SYS-05 + SE#914/1478 actsOn foe binding', () => {
  const compiled = compileSoulText('自身受到的技能伤害额外减少60%，寂杀之魄与肃霜之禁');
  const keerde = mkFighter({
    monsterId: 3886, name: '冰魄·柯尔德', soul: { id: 'effectIcon:1971' }, traits: compiled.rules,
  });
  const foe = mkFighter({ monsterId: 2000, name: '对手', stages: mkStages({ spd: 2, atk: 2 }) });
  const state = { boss: 0, round: 1, fighters: [keerde, foe] };

  // No jisha at turnStart -> even status move sees ignoreFoeUp=true
  emit('turnStart', { self: keerde, foe, state }, keerde.traits);
  const viewNoJisha = resolveMoveStageView(keerde, foe, { Category: 4, SideEffect: [] }, state);
  assert.equal(viewNoJisha.ignoreFoeUp, true);

  // With 1 jisha + SE#2265 -> ignoreSelfDown=true AND ignoreFoeUp=true on attack
  keerdeAddJisha(keerde, 1);
  emit('turnStart', { self: keerde, foe, state: { ...state, round: 2 } }, keerde.traits);
  const view2265 = resolveMoveStageView(keerde, foe, { Category: 1, SideEffect: [2265] }, { ...state, round: 2 });
  assert.equal(view2265.ignoreSelfDown, true);
  assert.equal(view2265.ignoreFoeUp, true);

  // SE#1482 respects blocksClearStatUp (SYS-05)
  const se1482 = SKILL_EFFECTS.get(1482);
  let blockedCalled = false;
  const blockedCtx = {
    hook: 'afterAttack', self: keerde, target: foe, foe, state, random: () => 0, log: () => {},
    blocksStatus: () => true,
    blocksClearStatUp: () => { blockedCalled = true; return true; },
  };
  const resBlocked = se1482.apply(blockedCtx, [100, 15]);
  assert.equal(blockedCalled, true);
  assert.equal(resBlocked, false);
  assert.equal(foe.stages.atk, 2, 'Protected stat-ups must remain untouched');

  // SE#1482 steals stat-ups when not protected
  const stealCtx = {
    hook: 'afterAttack', self: keerde, target: foe, foe, state, random: () => 0, log: () => {},
    blocksStatus: () => true,
    blocksClearStatUp: () => false,
  };
  const resSteal = se1482.apply(stealCtx, [100, 15]);
  assert.equal(resSteal, true);
  assert.equal(foe.stages.atk, 0);
  assert.equal(keerde.stages.atk, 2);

  // SE#914 binds blockAnySkill onto c.self (actsOn:'foe') and beforeFoeSkill negates foe's move
  foe.statuses = [{ id: 2, turns: 2 }]; // frostbite (client 5 -> engine 2)
  SKILL_EFFECTS.get(914).apply({ hook: 'afterAttack', self: keerde, target: foe, state, log: () => {} }, [5, 1, 100]);
  const fx914 = keerde.effects.find((e) => e.id === 914);
  assert.ok(fx914, 'SE#914 must be bound on self');
  assert.equal(fx914.spec.actsOn, 'foe');
  assert.equal(foe.effects.some((e) => e.id === 914), false, 'SE#914 must NOT be bound on foe');
  const bfCtx = { self: keerde, foe, target: foe, state, move: { Name: '强攻', Category: 1 }, random: () => 0, log: () => {} };
  emit('beforeFoeSkill', bfCtx, keerde.traits);
  assert.equal(bfCtx.skillNegated, true);

  // SE#1478 binds switchBlock onto c.self with delay:1 and actsOn:'foe'
  SKILL_EFFECTS.get(1478).apply({ hook: 'afterAttack', self: keerde, target: foe, state, log: () => {} }, [2]);
  const fx1478 = keerde.effects.find((e) => e.id === 1478);
  assert.ok(fx1478);
  assert.equal(fx1478.delay, 1);
  assert.equal(fx1478.spec.op, 'switchBlock');
  assert.equal(fx1478.spec.actsOn, 'foe');
});

// ============================================================================
// #13311 圣光灵神SP (effectIcon:2162)
// ============================================================================

test('13311 圣光灵神SP: vessel stack pop, recoil, onLeave revertType, FREE_PP_SLOT, and BENCH_BYPASS_IMMUNITY', () => {
  assert.equal(getSpiritPlugin(13311), shengguangSp13311);
  const compiled = compileSoulText('战斗开始获得神魂之器，免疫伤害后最高不超过自身最大体力值的25%');
  assert.equal(compiled.supported, true);

  const sp = mkFighter({
    monsterId: 13311, name: '圣光灵神SP', type: 65, maxHp: 1000, hp: 800,
    traits: compiled.rules,
    moves: [
      { id: 29503, pp: 0 },
      { id: 38625, pp: 0 },
      { id: 29502, pp: 0 },
      { id: 38624, pp: 0 },
      { id: 38626, pp: 0, fifth: true },
    ],
  });
  const ally = mkFighter({ monsterId: 2001, name: '队友', hp: 900, maxHp: 900 });
  const foe = mkFighter({ monsterId: 2002, name: '对手', hp: 1000, maxHp: 1000 });
  const state = { boss: 0, round: 1, fighters: [sp, foe], teams: [[sp, ally], [foe]], sideState: [{}, {}] };

  emit('onBattleStart', { self: sp, foe, state, side: 0, log: () => {} }, sp.traits);
  assert.deepEqual(getShenhunState(state, 0).items, ['status', 'statDown', 'percent', 'fixed']);

  // Virtual lethal (SE#2605) pops 'fixed' with 0 recoil and switches to divine type 223
  const okVirt = shenhunTriggerVirtualLethal(state, sp, () => {});
  assert.equal(okVirt, true);
  assert.equal(sp.type, 223);
  assert.equal(sp.hp, 800, 'Virtual lethal must deal 0 recoil');
  assert.deepEqual(getShenhunState(state, 0).removed, ['fixed']);

  // Divine SP is immune to percent (still in vessel) via IMMUNE_PINK, and NOT fixed (already popped)
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: sp, channel: 'percent', state, meta: {} }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: sp, channel: 'fixed', state, meta: {} }), false);

  // ON_DAMAGE_IMMUNED applies recoil capped at 25% maxHp
  let recoilDealt = 0;
  runRuleHooks(RULE_CHANNELS.ON_DAMAGE_IMMUNED, {
    state, fighter: sp, channel: 'percent', amount: 2000, meta: {}, log: () => {},
    damage: (_f, amt) => { recoilDealt = amt; return amt; },
  });
  assert.equal(recoilDealt, 250, 'Recoil capped at 25% of maxHp (250)');

  // Fifth move (38626) is free PP while divine
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: sp, slot: sp.moves[4] }), true);

  // Turn start records 3 remaining items -> postPending promotes 3 free normal slots
  emit('turnStart', { self: sp, foe, state }, sp.traits);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postPending', fs: [sp, foe], round: 1, state });
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: sp, slot: sp.moves[2] }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: sp, slot: sp.moves[3] }), false);

  // onLeave reverts divine type back to baseType (65) and clears stay keys
  runRegisteredOnLeave(sp, { reason: 'voluntarySwitch' });
  assert.equal(sp.type, 65);
  assert.equal(sp.baseType, undefined);
  assert.equal(sp.traitState['shenhun:activeFreeSlots'], undefined);

  // Bench bypass works for popped 'fixed' when SP is alive on bench
  state.fighters[0] = ally;
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: 0, channel: 'fixed' }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: 0, channel: 'percent' }), false);
  sp.vanished = true;
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: 0, channel: 'fixed' }), false, 'Vanished bench SP must not bypass');
});

test('13311 圣光灵神SP: SE#2606-2609 query unified RULE_CHANNELS + SE#1962/1963 use §10 unbeatenEnd + SE#2444 is skillEffect', () => {
  const sp = mkFighter({ monsterId: 13311, name: '圣光灵神SP', type: 65, traits: [{ hook: 'turnStart', op: 'noop' }] });
  const foe = mkFighter({ monsterId: 2002, name: '对手', stages: mkStages({ atk: 2 }), effects: [{ id: 48, kind: 'turn', turns: 2 }] });
  const state = { boss: 0, round: 1, fighters: [sp, foe], sideState: [{}, {}] };

  assert.equal(isStatusImmuneForSelf(sp, state), false);
  assert.equal(isStatDownImmuneForSelf(sp, state), false);
  assert.equal(isChannelImmuneForSelf(sp, state, 'percent'), false);

  // Register synthetic RuleCenter immunity rules (not hardcoded 3550 or xinMark!)
  registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'test:13311Status', ({ fighter }) => fighter === sp);
  registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, 'test:13311StatDown', ({ fighter }) => fighter === sp);
  registerRule(RULE_CHANNELS.FULL_PINK_RESIST, 'test:13311Pink', ({ fighter, channel }) => fighter === sp && channel === 'percent');
  try {
    assert.equal(isStatusImmuneForSelf(sp, state), true, 'SE#2606 must detect BLOCKS_STATUS_GLOBAL');
    assert.equal(isStatDownImmuneForSelf(sp, state), true, 'SE#2607 must detect BLOCKS_STAT_DOWN_GLOBAL');
    assert.equal(isChannelImmuneForSelf(sp, state, 'percent'), true, 'SE#2609 must detect FULL_PINK_RESIST');
    assert.equal(isChannelImmuneForSelf(sp, state, 'fixed'), false);
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'test:13311Status');
    unregisterRule(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, 'test:13311StatDown');
    unregisterRule(RULE_CHANNELS.FULL_PINK_RESIST, 'test:13311Pink');
  }

  // SE#1962 & SE#1963 both declare unbeatenEnd hook (M4-5)
  const se1962 = SKILL_EFFECTS.get(1962);
  const se1963 = SKILL_EFFECTS.get(1963);
  assert.deepEqual(se1962.hooks, ['afterAttack', 'unbeatenEnd']);
  assert.deepEqual(se1963.hooks, ['afterAttack', 'unbeatenEnd']);
  assert.deepEqual(SKILL_EFFECTS.get(2444).hooks, ['skillEffect']);

  // SE#1962 schedules on afterAttack and clears round effects on unbeatenEnd
  let clearedCount = 0;
  const ctx1962 = {
    hook: 'afterAttack', self: sp, target: foe, state, targetHpBefore: 1000, log: () => {},
    clearRound: () => { clearedCount++; return { cleared: 1, blocked: false }; },
  };
  se1962.apply(ctx1962, []);
  assert.equal(clearedCount, 0, 'SE#1962 must defer to unbeatenEnd, not clear during afterAttack');
  se1962.apply({ ...ctx1962, hook: 'unbeatenEnd' }, []);
  assert.equal(clearedCount, 1, 'SE#1962 clears round effects at unbeatenEnd');
});

// ============================================================================
// #4676 神觉·米斯蒂克 (effectIcon:1878)
// ============================================================================

test('4676 神觉·米斯蒂克: exclusive SEs only, S2-1 drop verification, S2-2 halfDmg excludes trueDamage, and RuleCenter channels', () => {
  assert.equal(getSpiritPlugin(4676), misitike4676);
  const seKeys = Object.keys(misitike4676.sideEffects).map(Number).sort((a, b) => a - b);
  assert.deepEqual(seKeys, [1428, 1827, 1848, 2211, 2212, 2213, 2214], 'Must register ONLY 4676 exclusive SEs');

  const compiled = compileSoulText('登场2回合封属，蚩庸之锁，对手使用技能时随机2项能力等级-1');
  assert.equal(compiled.supported, true);

  const mystic = mkFighter({ monsterId: 4676, name: '神觉·米斯蒂克', traits: compiled.rules });
  const foe = mkFighter({
    monsterId: 2003, name: '对手',
    stages: mkStages({ atk: -6, def: -6, spAtk: -6, spDef: -6, spd: -6, accuracy: -6 }),
  });
  const state = { boss: 0, round: 3, fighters: [mystic, foe], sideState: [{}, {}] };

  // S2-1: all stages at -6 -> no actual drop -> triggers 50% reduction + attack priority/sure branch
  emit('beforeFoeSkill', {
    self: mystic, foe, target: foe, state, move: { Category: 1 }, random: () => 0, log: () => {},
  }, mystic.traits);
  assert.equal(mystic.traitState['mystic:halfDmgRound']?.b, 3);
  assert.ok(mystic.effects.some((e) => e.spec?.op === 'priority' && e.spec.a === 1 && e.delay));

  // S2-2: modifyIncoming halves attack; modifyDamage halves fixed/percent and EXCLUDES trueDamage & attribute
  const atkCtx = { self: mystic, foe, state, incomingMul: 1 };
  emit('modifyIncoming', atkCtx, mystic.traits);
  assert.equal(atkCtx.incomingMul, 0.5);

  for (const [ch, expected] of [['fixed', 0.5], ['percent', 0.5], ['trueDamage', 1], ['attribute', 1]]) {
    const mCtx = { self: mystic, foe, state, channel: ch, incomingMul: 1 };
    emit('modifyDamage', mCtx, mystic.traits);
    assert.equal(mCtx.incomingMul, expected, `mysticHalfDamage on channel '${ch}' should be ${expected}`);
  }

  // RuleCenter channels: chiyong accuracy delta, off-field status/attack-debuff blocks, postRound decay
  addChiyongLock(foe, 2, () => {});
  assert.equal(queryRuleSum(RULE_CHANNELS.ACCURACY_STAGE_DELTA, { attacker: foe, defender: mystic, state }), -2);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_SKILL_PRE_HIT, { attacker: foe, defender: mystic, state }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF, { attacker: foe, defender: mystic, state }), false);

  const ally = mkFighter({ monsterId: 2004, name: '队友' });
  assert.equal(queryRuleSum(RULE_CHANNELS.ACCURACY_STAGE_DELTA, { attacker: foe, defender: ally, state }), 0);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_SKILL_PRE_HIT, { attacker: foe, defender: ally, state }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF, { attacker: foe, defender: ally, state }), true);

  // postRound decays chiyong when mystic is off-field, does not decay when mystic is on-field
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', fs: [mystic, foe], firstOrder: [0, 1], log: () => {} });
  assert.equal(chiyongLayers(foe), 2);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', fs: [ally, foe], firstOrder: [0, 1], log: () => {} });
  assert.equal(chiyongLayers(foe), 1);
});

test('4676 神觉·米斯蒂克: SE#2211 overflow binds foe, SE#2212 PRE_DAMAGE_INTERCEPT <=150, SE#2213 non-KO sacrifice, SE#2214 skillEffect PP+amp', () => {
  const mystic = mkFighter({ monsterId: 4676, name: '神觉·米斯蒂克', hp: 1000, maxHp: 1000 });
  const foe = mkFighter({
    monsterId: 2003, name: '对手', hp: 1000, maxHp: 1000,
    moves: [
      { id: 1, Category: 1, pp: 5 },
      { id: 2, Category: 4, pp: 5 },
    ],
  });
  const state = { boss: 0, round: 1, fighters: [mystic, foe], sideState: [{}, {}] };

  // SE#2212: grants lowPowerStatusOrBlock -> PRE_DAMAGE_INTERCEPT blocks <=150 when status blocked, allows 160
  SKILL_EFFECTS.get(2212).apply({ hook: 'afterAttack', self: mystic, target: foe, state, log: () => {} }, [3, 150, 7]);
  const blocked150 = queryRuleAny(RULE_CHANNELS.PRE_DAMAGE_INTERCEPT, {
    state, attacker: foe, defender: mystic, move: { Power: 150 }, incoming: 300,
    makeCtx: () => ({ blocksStatus: () => true }), random: () => 0, log: () => {},
  });
  assert.equal(blocked150, true, 'SE#2212 must block <=150 power move when fatigue fails');
  const allowed160 = queryRuleAny(RULE_CHANNELS.PRE_DAMAGE_INTERCEPT, {
    state, attacker: foe, defender: mystic, move: { Power: 160 }, incoming: 300,
    makeCtx: () => ({ blocksStatus: () => true }), random: () => 0, log: () => {},
  });
  assert.equal(allowed160, false, 'SE#2212 must NOT block 160 power move');

  // SE#2211: overflow binds priority -1 onto target (persists after 4676 leaves)
  addChiyongLock(foe, 2, () => {});
  SKILL_EFFECTS.get(2211).apply({ hook: 'afterAttack', self: mystic, target: foe, state, log: () => {} }, [3, 2, 1]);
  assert.equal(chiyongLayers(foe), 3);
  const foePrioFx = foe.effects.find((e) => e.id === 2211 && e.spec?.op === 'priority');
  assert.ok(foePrioFx, 'SE#2211 overflow priority debuff must be bound on target');
  assert.equal(foePrioFx.spec.a, -1);
  assert.equal(foePrioFx.delay, 1);

  // SE#2214: runs in skillEffect -> 1 atk move with PP < 3 layers -> boosts strike.ampAddPct by +100 and clears PP
  assert.deepEqual(SKILL_EFFECTS.get(2214).hooks, ['skillEffect']);
  const strike = { ampAddPct: 0, ampExtraMuls: [] };
  SKILL_EFFECTS.get(2214).apply({
    hook: 'skillEffect', self: mystic, target: foe, state, strike, random: () => 0, log: () => {},
  }, [100]);
  assert.equal(strike.ampAddPct, 100);
  assert.equal(foe.moves[0].pp, 0, 'Attack move PP cleared to 0');
  assert.equal(foe.moves[1].pp, 5, 'Status move PP untouched');

  // SE#2213: grants 50% nextShield & nextBarrier, sets hp=0 and sacrificed=true WITHOUT calling c.damage
  let damageCalled = false;
  SKILL_EFFECTS.get(2213).apply({
    hook: 'afterAttack', self: mystic, target: foe, state, side: 0, log: () => {},
    damage: () => { damageCalled = true; },
  }, [50]);
  assert.equal(damageCalled, false, 'SE#2213 must not route sacrifice through damage/KO recoil');
  assert.equal(mystic.hp, 0);
  assert.equal(mystic.sacrificed, true);
  assert.equal(state.sideState[0].nextShield, 500);
  assert.equal(state.sideState[0].nextBarrier, 500);
});

// ============================================================================
// Static Audit Verification
// ============================================================================

test('static audit passes cleanly with all 3 new spirit plugins present', () => {
  const report = runStaticAudit();
  assert.deepEqual(report.deadSpecOps, []);
  assert.deepEqual(report.orphanedBareFields, []);
  assert.deepEqual(report.tsAliasViolations, []);
  assert.deepEqual(report.directSpiritImportViolations, []);
  assert.deepEqual(report.rawStageWriteViolations, []);
  assert.deepEqual(report.rawTypeWriteViolations, []);
  assert.deepEqual(report.rawStatusClearViolations, []);
  assert.deepEqual(report.rawShieldClearViolations, []);
  assert.deepEqual(report.ampBoolArgViolations, []);
  assert.equal(report.ok, true);
});
