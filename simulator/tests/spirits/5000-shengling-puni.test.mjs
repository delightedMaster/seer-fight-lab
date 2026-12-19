import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  queryRuleAny,
  queryRuleMax,
  runRuleHooks,
  hasSpecOp,
  runRegisteredSpecOp,
  STAY_STATE_KEYS,
  createEmptyStages,
} from '../../kernel/index.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  PUNI_5000_ID,
  shenglingPuni5000,
  hasPuniSoul,
  puniBlocksStatus,
  puniBlocksStatDown,
  puniHasSoulAlwaysFirst,
  puniTryConsumeXuwuBlock,
  puniConsumeElemNullFoe,
  puniClearOnLeave,
  puniCaptureActionSnapshot,
  puniTrySamsaraSurvive,
  puniResolveSamsaraTurnEnd,
  consumePuni1240Charge,
} from '../../spirits/5000-shengling-puni.mjs';

function mkFighter(overrides = {}) {
  return {
    monsterId: 3056,
    name: 'Dummy',
    type: 1,
    hp: 1000,
    maxHp: 1000,
    shield: 0,
    barrier: 0,
    stages: createEmptyStages(),
    statuses: [],
    effects: [],
    traitState: {},
    traits: [],
    soul: { id: null },
    moves: [
      { id: 1, pp: 5, maxPp: 5 },
      { id: 2, pp: 3, maxPp: 5 },
      { id: 3, pp: 2, maxPp: 5 },
      { id: 4, pp: 1, maxPp: 5 },
    ],
    ...overrides,
  };
}

function mkPuni(overrides = {}) {
  return mkFighter({
    monsterId: PUNI_5000_ID,
    name: '圣灵谱尼',
    type: 200,
    hp: 1200,
    maxHp: 1200,
    soul: { id: 'effectIcon:753' },
    traits: shenglingPuni5000.soulRules.map((r) => ({ ...r })),
    ...overrides,
  });
}

function makeSimpleCtx(self, foe, extra = {}) {
  const logs = [];
  const pinkCalls = [];
  const healCalls = [];
  return {
    self,
    foe,
    target: foe,
    state: extra.state ?? { round: 1, boss: 0, fighters: [self, foe] },
    log: (msg) => logs.push(msg),
    logs,
    pinkCalls,
    healCalls,
    random: extra.random ?? (() => 0),
    damage: (t, amt, meta = {}) => {
      const dealt = Math.min(t.hp, Math.max(0, Math.floor(amt)));
      t.hp -= dealt;
      pinkCalls.push({ target: t, amt, dealt, channel: meta.channel ?? 'fixed' });
      return dealt;
    },
    applyPink: (t, amt, meta = {}) => {
      const dealt = Math.min(t.hp, Math.max(0, Math.floor(amt)));
      pinkCalls.push({ target: t, amt, dealt, channel: meta.channel ?? 'percent', via: 'applyPink' });
      return dealt;
    },
    heal: (t, amt) => {
      const before = t.hp;
      t.hp = Math.min(t.maxHp, t.hp + Math.max(0, Math.floor(amt)));
      const gained = t.hp - before;
      healCalls.push({ target: t, amt, gained });
      return gained;
    },
    ...extra,
  };
}

test('5000 plugin metadata, soul compiler priority, exclusive SEs, and specOp phases', () => {
  const plugin = getSpiritPlugin(PUNI_5000_ID);
  assert.ok(plugin);
  assert.equal(plugin.id, 5000);
  assert.equal(plugin.slug, 'shengling-puni');
  assert.equal(plugin.soulId, 'effectIcon:753');
  assert.equal(plugin.compilerPriority, 200);

  // Exclusive SEs only
  assert.deepEqual(Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b), [1236, 1238, 1240]);
  assert.ok(SKILL_EFFECTS.has(1236));
  assert.ok(SKILL_EFFECTS.has(1238));
  assert.ok(SKILL_EFFECTS.has(1240));
  assert.equal(plugin.sideEffects[1236].shape, 'tf');
  assert.equal(plugin.sideEffects[1238].shape, 'dn');
  assert.equal(plugin.sideEffects[1240].shape, 'nf');

  // specOps phases match existing kernel-rules-events contract
  assert.equal(hasSpecOp('puniFoeAtkPercent', SPEC_OP_PHASES.FOE_ATTACK_PRE), true);
  assert.equal(hasSpecOp('puniFoeAtkPercent', SPEC_OP_PHASES.RUN_SPEC), false);
  assert.equal(hasSpecOp('puniAtkPercent'), true);

  // Soul compilation
  const compiled = compileSoulText('虚无：受攻伤免疫；元素：登场消回合；轮回：首次致死保留；永恒：高体必先；圣洁：免控免弱');
  assert.equal(compiled.supported, true);
  assert.deepEqual(compiled.families, ['meta-puni-5000']);
  assert.equal(compiled.rules.length, 4);
});

test('5000 stay state keys exclude battle-persistent puniSamsaraUsed', () => {
  for (const k of ['puniElemNullFoe', 'puniXuwu', 'puniAlwaysFirstRound', 'puniSamsaraArmedRound', 'puni1240Charges', 'puni1240Denom']) {
    assert.ok(STAY_STATE_KEYS.has(k), `missing stay key ${k}`);
  }
  assert.equal(STAY_STATE_KEYS.has('puniSamsaraUsed'), false);
  assert.equal(shenglingPuni5000.state.stay.includes('puniSamsaraUsed'), false);

  const puni = mkPuni({
    traitState: {
      puniElemNullFoe: 1,
      puniXuwu: 1,
      puniAlwaysFirstRound: 2,
      puniSamsaraArmedRound: 2,
      puni1240Charges: 1,
      puni1240Denom: 3,
      puniHpSnapRound: 2,
      puniSamsaraUsed: true,
    },
  });
  // Verify structuredClone safety
  const cloned = structuredClone(puni.traitState);
  assert.deepEqual(cloned, puni.traitState);

  puniClearOnLeave(puni);
  assert.equal(puni.traitState.puniElemNullFoe, undefined);
  assert.equal(puni.traitState.puniXuwu, undefined);
  assert.equal(puni.traitState.puniAlwaysFirstRound, undefined);
  assert.equal(puni.traitState.puniSamsaraArmedRound, undefined);
  assert.equal(puni.traitState.puni1240Charges, undefined);
  assert.equal(puni.traitState.puni1240Denom, undefined);
  assert.equal(puni.traitState.puniHpSnapRound, undefined);
  assert.equal(puni.traitState.puniSamsaraUsed, true);
});

test('5000 S1 圣洁: boss-valid immunity to status and stat drops', () => {
  const puni = mkPuni();
  const dummy = mkFighter();
  assert.equal(hasPuniSoul(puni), true);
  assert.equal(hasPuniSoul(dummy), false);
  assert.equal(puniBlocksStatus(puni), true);
  assert.equal(puniBlocksStatDown(puni), true);

  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: puni, battle: { boss: 1 } }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: puni, battle: { boss: 1 } }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: dummy, battle: { boss: 0 } }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: dummy, battle: { boss: 0 } }), false);
});

test('5000 S2 元素: clears foe round effects on entry and negates next foe skill via NEGATE_INCOMING_SKILL', () => {
  const puni = mkPuni();
  const foe = mkFighter({
    effects: [{ id: 999, kind: 'turn', turns: 2, spec: { op: 'dummy' } }],
  });
  const ctx = makeSimpleCtx(puni, foe, {
    clearRound: (f) => {
      const n = f.effects.length;
      f.effects = [];
      return { cleared: n };
    },
  });

  // Entry with no round effects does not arm
  const emptyFoe = mkFighter({ effects: [] });
  assert.equal(shenglingPuni5000.primitives.puniOnEntry(null, makeSimpleCtx(puni, emptyFoe, { clearRound: () => ({ cleared: 0 }) })), false);
  assert.equal(puni.traitState.puniElemNullFoe, undefined);

  // Entry with round effects arms puniElemNullFoe
  assert.equal(shenglingPuni5000.primitives.puniOnEntry(null, ctx), true);
  assert.equal(foe.effects.length, 0);
  assert.equal(puni.traitState.puniElemNullFoe, 1);

  // NEGATE_INCOMING_SKILL consumes mark and negates skill (both attack & status)
  const logs = [];
  const negated1 = queryRuleAny(RULE_CHANNELS.NEGATE_INCOMING_SKILL, {
    actor: foe, opponent: puni, move: { Category: 4 }, state: { round: 1, boss: 0 }, log: (m) => logs.push(m),
  });
  assert.equal(negated1, true);
  assert.equal(puni.traitState.puniElemNullFoe, 0);
  assert.ok(logs.some((m) => m.includes('元素')));

  // Second call does not negate
  const negated2 = queryRuleAny(RULE_CHANNELS.NEGATE_INCOMING_SKILL, {
    actor: foe, opponent: puni, move: { Category: 2 }, state: { round: 1, boss: 0 }, log: (m) => logs.push(m),
  });
  assert.equal(negated2, false);
  assert.equal(puniConsumeElemNullFoe(foe, puni, null), false);
});

test('5000 S3 永恒: strictly higher HP grants forced-first tier 3 in PvP only', () => {
  const puni = mkPuni({ hp: 1001 });
  const foe = mkFighter({ hp: 1000 });
  const state = { round: 3, boss: 0, fighters: [puni, foe] };

  shenglingPuni5000.primitives.puniTurnStart(null, makeSimpleCtx(puni, foe, { state }));
  assert.equal(puniHasSoulAlwaysFirst(puni, 3), true);
  assert.equal(queryRuleMax(RULE_CHANNELS.FORCED_FIRST_TIER, { fighter: puni, state }), 3);
  assert.equal(queryRuleMax(RULE_CHANNELS.FORCED_FIRST_TIER, { fighter: puni, state: { ...state, round: 4 } }), 0);

  // Equal HP does not grant (and clears same-round marker)
  puni.hp = 1000;
  shenglingPuni5000.primitives.puniTurnStart(null, makeSimpleCtx(puni, foe, { state }));
  assert.equal(puniHasSoulAlwaysFirst(puni, 3), false);
  assert.equal(queryRuleMax(RULE_CHANNELS.FORCED_FIRST_TIER, { fighter: puni, state }), 0);

  // Boss mode does not grant
  puni.hp = 1200;
  const bossState = { round: 5, boss: 1, fighters: [puni, foe] };
  shenglingPuni5000.primitives.puniTurnStart(null, makeSimpleCtx(puni, foe, { state: bossState }));
  assert.equal(puniHasSoulAlwaysFirst(puni, 5), false);
});

test('5000 S4 虚无 (Gap Audit L193): blocks both attack and attribute damage while honoring ignore flags', () => {
  const puni = mkPuni();
  const foe = mkFighter();
  const state = { round: 2, boss: 0, fighters: [puni, foe] };

  // Zero damage does not arm
  assert.equal(shenglingPuni5000.primitives.puniOnDamaged(null, makeSimpleCtx(puni, foe, { state, dealt: 0 })), false);
  assert.equal(puni.traitState.puniXuwu, undefined);

  // Positive damage arms
  assert.equal(shenglingPuni5000.primitives.puniOnDamaged(null, makeSimpleCtx(puni, foe, { state, dealt: 120 })), true);
  assert.equal(puni.traitState.puniXuwu, 1);

  // Does NOT block fixed/percent/trueDamage/direct and does NOT consume
  for (const ch of ['fixed', 'percent', 'trueDamage', 'direct']) {
    const blocked = queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
      target: puni, attacker: foe, move: { Category: 2 }, amount: 200, channel: ch, state, log: () => {},
    });
    assert.equal(blocked, false, `channel ${ch} must not be blocked`);
    assert.equal(puni.traitState.puniXuwu, 1);
  }

  // Respects ignoreAttackImmune / ignoreDamageImmunity on attack and attribute without consuming
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: puni, attacker: foe, move: { Category: 2 }, amount: 200, channel: 'attack', ignoreAttackImmune: true, state, log: () => {},
  }), false);
  assert.equal(puni.traitState.puniXuwu, 1);

  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: puni, attacker: foe, move: { Category: 2, ignoreDamageImmunity: true }, amount: 200, channel: 'attribute', state, log: () => {},
  }), false);
  assert.equal(puni.traitState.puniXuwu, 1);

  // Blocks normal attack (Category 1/2)
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: puni, attacker: foe, move: { Category: 1 }, amount: 300, channel: 'attack', state, log: () => {},
  }), true);
  assert.equal(puni.traitState.puniXuwu, 0);

  // L193: Also blocks attribute damage (even with Category 4 status move or null move)
  puni.traitState.puniXuwu = 1;
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: puni, attacker: foe, move: { Category: 4 }, amount: 250, channel: 'attribute', state, log: () => {},
  }), true);
  assert.equal(puni.traitState.puniXuwu, 0);

  puni.traitState.puniXuwu = 1;
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: puni, attacker: foe, move: null, amount: 180, channel: 'attribute', state, log: () => {},
  }), true);
  assert.equal(puni.traitState.puniXuwu, 0);

  // Attack channel still rejects Cat 4 move if called directly
  puni.traitState.puniXuwu = 1;
  assert.equal(puniTryConsumeXuwuBlock(puni, { Category: 4 }, state, null, { channel: 'attack' }), false);
  assert.equal(puni.traitState.puniXuwu, 1);
});

test('5000 S5 能量 & S6 生命: deals 50% lost-HP percent damage before 1/4 heal and 2 distinct +1 PP', () => {
  const puni = mkPuni({ hp: 400, maxHp: 1200 });
  const foe = mkFighter({ hp: 1000, maxHp: 1000 });
  const bossState = { round: 2, boss: 1, fighters: [puni, foe] };
  const events = [];
  const ctx = makeSimpleCtx(puni, foe, {
    state: bossState,
    random: () => 0, // deterministically picks first two non-full moves
    damage: (t, amt, meta = {}) => {
      events.push({ kind: 'energyDmg', selfHpAtCall: puni.hp, amt, channel: meta.channel });
      const dealt = Math.min(t.hp, amt);
      t.hp -= dealt;
      return dealt;
    },
    heal: (t, amt) => {
      events.push({ kind: 'lifeHeal', amt });
      const before = t.hp;
      t.hp = Math.min(t.maxHp, t.hp + amt);
      return t.hp - before;
    },
  });

  // Before: move[0] is full (5/5), move[1..3] are 3/5, 2/5, 1/5
  assert.equal(shenglingPuni5000.primitives.puniBattlePhaseEnd(null, ctx), true);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { kind: 'energyDmg', selfHpAtCall: 400, amt: 400, channel: 'percent' });
  assert.deepEqual(events[1], { kind: 'lifeHeal', amt: 300 });
  assert.equal(puni.hp, 700);
  // Restored 2 distinct non-full moves (indices 1 and 2)
  assert.deepEqual(puni.moves.map((m) => m.pp), [5, 4, 3, 1]);
});

test('5000 S7 轮回 (Gap Audit L194): early preRoundSnap HP snapshot survives turn-start damage', () => {
  const puni = mkPuni({ hp: 1100, maxHp: 1200 });
  puni.stages = { ...createEmptyStages(), spAtk: 2 };
  puni.moves = [
    { id: 1, pp: 5, maxPp: 5 },
    { id: 2, pp: 3, maxPp: 5 },
  ];
  const foe = mkFighter({ hp: 1000 });
  const state = { round: 2, boss: 0, fighters: [puni, foe] };

  // 1. ON_ROUND_LIFECYCLE preRoundSnap captures HP, PP, and stages before turnStart damage
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRoundSnap', state, fs: [puni, foe], log: () => {} });
  assert.equal(puni.traitState.puniHpSnap, 1100);
  assert.equal(puni.traitState.puniHpSnapRound, 2);
  assert.deepEqual(puni.traitState.puniPpSnap, [5, 3]);
  assert.equal(puni.traitState.puniStageSnap.spAtk, 2);

  // 2. Host/pre-turn damage lowers HP to 750 BEFORE puniTurnStart runs
  puni.hp = 750;
  shenglingPuni5000.primitives.puniTurnStart(null, makeSimpleCtx(puni, foe, { state }));
  // L194 assertion: puniHpSnap MUST remain 1100, NOT be overwritten with 750!
  assert.equal(puni.traitState.puniHpSnap, 1100);

  // 3. During battle, Puni spends PP, drops stages, and takes lethal damage from foe
  puni.moves[0].pp = 0;
  puni.moves[1].pp = 0;
  puni.stages = createEmptyStages();
  puni.hp = 0;

  // Non-foe-acted lethal does not trigger Samsara
  assert.equal(puniTrySamsaraSurvive(puni, state, false, () => {}), false);
  // Boss mode does not trigger Samsara
  assert.equal(puniTrySamsaraSurvive(puni, { ...state, boss: 1 }, true, () => {}), false);
  // First PvP foe-acted lethal locks HP to 1 via LETHAL_SURVIVE
  assert.equal(queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: puni, state, foeActed: true, log: () => {} }), true);
  assert.equal(puni.hp, 1);
  assert.equal(puni.traitState.puniSamsaraUsed, true);
  assert.equal(puni.traitState.puniSamsaraArmedRound, 2);

  // Repeated lethal in the same round stays at 1 HP
  puni.hp = 0;
  assert.equal(queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: puni, state, foeActed: true, log: () => {} }), true);
  assert.equal(puni.hp, 1);

  // 4. ON_ROUND_LIFECYCLE postTick restores HP (1100, NOT 750!), PP, and stages
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postTick', state, fs: [puni, foe], endOrder: [puni, foe], log: () => {} });
  assert.equal(puni.hp, 1100);
  assert.deepEqual(puni.moves.map((m) => m.pp), [5, 3]);
  assert.equal(puni.stages.spAtk, 2);
  assert.equal(puni.traitState.puniSamsaraArmedRound, undefined);

  // 5. Does NOT trigger a second time in a later round
  const stateR3 = { round: 3, boss: 0, fighters: [puni, foe] };
  puni.hp = 0;
  assert.equal(queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: puni, state: stateR3, foeActed: true, log: () => {} }), false);
  assert.equal(puni.hp, 0);

  // Direct call fallback for puniTurnStart without preRoundSnap
  const puni2 = mkPuni({ hp: 820 });
  const foe2 = mkFighter({ hp: 900 });
  shenglingPuni5000.primitives.puniTurnStart(null, makeSimpleCtx(puni2, foe2, { state: { round: 1, boss: 0, fighters: [puni2, foe2] } }));
  assert.equal(puni2.traitState.puniHpSnap, 820);
  assert.equal(puni2.traitState.puniHpSnapRound, 1);
  assert.equal(puniCaptureActionSnapshot(mkFighter()), false);
  assert.equal(puniResolveSamsaraTurnEnd(puni2, { round: 99 }, () => {}), false);
});

test('5000 exclusive SEs: 1236, 1238, and 1240 via ON_FOE_ACTION_OBSERVE', () => {
  const puni = mkPuni({ hp: 1200, maxHp: 1200 });
  const nonChaosFoe = mkFighter({ type: 1, hp: 900, maxHp: 900 });
  const chaosFoe = mkFighter({ type: 222, hp: 900, maxHp: 900 });

  // SE#1236 (圣光吟诵 [4, 3]): +1 turn when moving last; puniFoeAtkPercent deals 1/3 target maxHp percent
  const c1236 = makeSimpleCtx(puni, nonChaosFoe, { hook: 'afterAttack', turnIndex: 1 });
  assert.equal(SKILL_EFFECTS.get(1236).apply(c1236, [4, 3]), true);
  const fx1236 = puni.effects.find((e) => e.id === 1236);
  assert.ok(fx1236);
  assert.equal(fx1236.turns, 5);
  assert.equal(fx1236.spec.op, 'puniFoeAtkPercent');
  assert.equal(fx1236.spec.denom, 3);

  const specCtx = makeSimpleCtx(puni, nonChaosFoe);
  assert.equal(runRegisteredSpecOp(fx1236.spec, specCtx), true);
  assert.equal(nonChaosFoe.hp, 600);
  assert.equal(specCtx.pinkCalls[0].channel, 'percent');

  // SE#1238 (光荣之梦 [1, 222]): +2 vs non-Chaos, +1 vs Chaos
  const puniNonChaos = mkPuni();
  assert.equal(SKILL_EFFECTS.get(1238).apply(makeSimpleCtx(puniNonChaos, nonChaosFoe, { hook: 'afterAttack' }), [1, 222]), true);
  assert.equal(puniNonChaos.stages.spAtk, 2);
  assert.equal(puniNonChaos.stages.atk, 2);

  const puniChaos = mkPuni();
  assert.equal(SKILL_EFFECTS.get(1238).apply(makeSimpleCtx(puniChaos, chaosFoe, { hook: 'afterAttack' }), [1, 222]), true);
  assert.equal(puniChaos.stages.spAtk, 1);
  assert.equal(puniChaos.stages.atk, 1);

  // SE#1240 (神灵救世光 [1, 3]): schedules unbeaten on afterAttack, arms on unbeatenEnd
  assert.equal(SKILL_EFFECTS.get(1240).apply({ ...makeSimpleCtx(puni, chaosFoe), hook: 'afterAttack' }, [1, 3]), true);
  assert.ok(puni.effects.some((e) => e.kind === 'pending' && e.spec?.op === 'unbeatenSkillEffect' && e.spec?.effectId === 1240));

  assert.equal(SKILL_EFFECTS.get(1240).apply({ ...makeSimpleCtx(puni, chaosFoe), hook: 'unbeatenEnd' }, [1, 3]), true);
  assert.equal(puni.traitState.puni1240Charges, 1);
  assert.equal(puni.traitState.puni1240Denom, 3);

  // Consumed on ON_FOE_ACTION_OBSERVE phase === 'preAfterAttack'
  const ctxPre = makeSimpleCtx(puni, chaosFoe);
  assert.equal(runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
    phase: 'preAfterAttack', state: ctxPre.state, actor: puni, defender: chaosFoe, ctx: ctxPre,
  }), true);
  assert.equal(chaosFoe.hp, 500);
  const dmgCallPre = ctxPre.pinkCalls.find((c) => !c.via);
  assert.equal(dmgCallPre.channel, 'fixed');
  assert.equal(puni.traitState.puni1240Charges, undefined);
  assert.equal(puni.traitState.puni1240Denom, undefined);

  // Consumed on ON_FOE_ACTION_OBSERVE phase === 'failed'
  puni.traitState.puni1240Charges = 1;
  puni.traitState.puni1240Denom = 3;
  const ctxFail = makeSimpleCtx(puni, chaosFoe);
  assert.equal(runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
    phase: 'failed', state: ctxFail.state, actor: puni, defender: chaosFoe, ctx: ctxFail,
  }), true);
  assert.equal(chaosFoe.hp, 100);
  assert.equal(consumePuni1240Charge(puni, chaosFoe, ctxFail), 0);

  // Skipped when defender is dead
  puni.traitState.puni1240Charges = 1;
  puni.traitState.puni1240Denom = 3;
  const deadFoe = mkFighter({ hp: 0 });
  const ctxDead = makeSimpleCtx(puni, deadFoe);
  assert.equal(runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
    phase: 'failed', state: ctxDead.state, actor: puni, defender: deadFoe, ctx: ctxDead,
  }), false);
  assert.equal(puni.traitState.puni1240Charges, 1);
});
