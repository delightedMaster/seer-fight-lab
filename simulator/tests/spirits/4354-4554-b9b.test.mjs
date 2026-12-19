import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  listRules,
  runRuleHooks,
  queryRuleAny,
  STAY_STATE_KEYS,
} from '../../kernel/index.mjs';
import { SKILL_EFFECTS, CONDITIONAL_HELPERS } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  SATE_4354_ID,
  hasSateSoul,
  hasAnqiongDust,
  grantAnqiongDust,
  sateDustPriority,
  sateOnUseAttack,
  sateConsumeDustOnHit,
  sateObserveFoeSkill,
  sateBlocksAndConsumeStatus,
  sateDamageCapAndHeal,
  clearSateStayState,
  sate4354,
} from '../../spirits/4354-sate.mjs';
import {
  XIEYAN_4554_ID,
  hasXieyanSoul,
  xieyanForm,
  setXieyanForm,
  xieyanBlocksStatus,
  xieyanBlocksStatDown,
  xieyanBlocksPink,
  getXieyanMarks,
  addXieyanMark,
  xieyanOnSelfAttackHit,
  xieyanBlocksClearOnFoeNoSkill,
  triggerXieyanAnnihilate,
  procXieyanMarksAfterDamage,
  flushXieyanAnnihilateEnd,
  xieyan4554,
} from '../../spirits/4554-xieyan.mjs';

function makeFighter(overrides = {}) {
  return {
    monsterId: 3056,
    name: 'TestDummy',
    type: 1,
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    statuses: [],
    effects: [],
    moves: [
      { id: 1, pp: 5, maxPp: 5 },
      { id: 2, pp: 10, maxPp: 10 },
    ],
    traits: [{ hook: 'noop' }],
    traitState: {},
    soul: { id: 'none' },
    ...overrides,
  };
}

function makeSate(overrides = {}) {
  return makeFighter({
    monsterId: SATE_4354_ID,
    name: '狂沙之主·萨特',
    soul: { id: 'effectIcon:2079' },
    maxHp: 1101,
    hp: 1101,
    moves: [
      { id: 35788, pp: 10, maxPp: 20 },
      { id: 27923, pp: 3, maxPp: 5 },
      { id: 27924, pp: 3, maxPp: 5 },
      { id: 38118, pp: 3, maxPp: 5 },
      { id: 38348, pp: 3, maxPp: 5, fifth: true },
    ],
    ...overrides,
  });
}

function makeXieyan(overrides = {}) {
  return makeFighter({
    monsterId: XIEYAN_4554_ID,
    name: '圣谕邪魇',
    soul: { id: 'effectIcon:1764' },
    maxHp: 1100,
    hp: 1100,
    moves: [
      { id: 36851, pp: 20, maxPp: 20 },
      { id: 28441, pp: 5, maxPp: 5 },
      { id: 28442, pp: 5, maxPp: 5 },
      { id: 36856, pp: 5, maxPp: 5 },
      { id: 36857, pp: 5, maxPp: 5, fifth: true },
    ],
    ...overrides,
  });
}

function makeCtx(state, self, target, extra = {}) {
  return {
    state,
    self,
    foe: target,
    target,
    side: state?.fighters ? state.fighters.indexOf(self) : 0,
    log: () => {},
    random: () => 0.99,
    damage: (tgt, amt) => {
      const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
      tgt.hp -= loss;
      return loss;
    },
    applyPink: (_who, n) => Math.max(0, Math.floor(n)),
    applyTrue: (_who, n) => Math.max(0, Math.floor(n)),
    damageDetailed: (tgt, amt, opts = {}) => {
      const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
      tgt.hp -= loss;
      return { attempted: amt, hpLoss: loss, channel: opts.channel ?? 'fixed', prevented: false, resisted: false };
    },
    heal: (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(amt)));
      f.hp += g;
      return g;
    },
    clearRound: (f) => {
      const before = (f.effects || []).length;
      f.effects = (f.effects || []).filter((e) => e.origin === 'soul');
      return { cleared: before - f.effects.length, blocked: false };
    },
    blocksStatus: () => false,
    blocksStatDown: () => false,
    blocksClearStatUp: () => false,
    ...extra,
  };
}

// ============================================================================
// Registration, Exclusive SE Ownership, Stay Keys, Soul Compilation
// ============================================================================

test('4354 & 4554 plugin registration, exclusive SEs, stay keys, and RuleCenter wiring', () => {
  const pSate = getSpiritPlugin(4354);
  const pXie = getSpiritPlugin(4554);
  assert.equal(pSate, sate4354);
  assert.equal(pXie, xieyan4554);
  assert.equal(pSate.slug, 'sate');
  assert.equal(pSate.soulId, 'effectIcon:2079');
  assert.deepEqual(pSate.coreMoveIds, [35788, 27923, 27924, 38118, 38348]);
  assert.equal(pXie.slug, 'xieyan');
  assert.equal(pXie.soulId, 'effectIcon:1764');
  assert.deepEqual(pXie.coreMoveIds, [36851, 28441, 28442, 36856, 36857]);

  // Exclusive SEs
  for (const id of [1786, 2352, 2354, 2439, 2438, 1788]) {
    assert.ok(pSate.sideEffects[id], `4354 plugin must own SE#${id}`);
    assert.ok(SKILL_EFFECTS.has(id), `SE#${id} must be registered`);
  }
  for (const shared of [1110, 2440]) {
    assert.equal(pSate.sideEffects[shared], undefined, `4354 must NOT own shared SE#${shared}`);
  }

  for (const id of [2062, 2063, 2064, 1378, 2077, 2065, 2078, 857, 1725, 2066]) {
    assert.ok(pXie.sideEffects[id], `4554 plugin must own SE#${id}`);
    assert.ok(SKILL_EFFECTS.has(id), `SE#${id} must be registered`);
  }
  for (const shared of [2059, 2068, 3]) {
    assert.equal(pXie.sideEffects[shared], undefined, `4554 must NOT own shared/generic SE#${shared}`);
  }

  // Stay keys: 4354 registers stay keys; 4554 keeps xy:* battle-persistent
  for (const k of ['sate:dust', 'sate:lastFoeCat', 'sate:imm1', 'sate:highHpCapRound', 'sate:lowHpPrioRound', 'sate:gainDustBpeRound']) {
    assert.ok(STAY_STATE_KEYS.has(k), `missing stay key ${k}`);
  }
  for (const k of ['xy:form', 'xy:marks', 'xy:nextAtk']) {
    assert.ok(!STAY_STATE_KEYS.has(k), `battle-persistent key ${k} must NOT be in STAY_STATE_KEYS`);
  }

  // Soul compilation
  assert.ok(compileSoulText('自身登场时获得黯穹之尘，根据克制系数判定')?.families?.includes('meta-sate-4354'));
  assert.ok(compileSoulText('自身拥有圣谕形态、邪魇形态两种形态')?.families?.includes('meta-xieyan-4554'));

  // RuleCenter channels
  assert.ok(listRules(RULE_CHANNELS.ON_PRE_CAST_OBSERVE).includes('spirit:4354:rule:onPreCastObserve'));
  assert.ok(listRules(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE).includes('spirit:4354:rule:onBeforeAttackStrike'));
  assert.ok(listRules(RULE_CHANNELS.SKILL_DAMAGE_CAP).includes('spirit:4354:rule:skillDamageCap'));

  assert.ok(listRules(RULE_CHANNELS.BLOCKS_STATUS).includes('spirit:4554:rule:blocksStatus'));
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_STAT_DOWN).includes('spirit:4554:rule:blocksStatDown'));
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_PINK).includes('spirit:4554:rule:immunePink'));
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_CLEAR_ROUND).includes('spirit:4554:rule:blocksClearRound'));
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP).includes('spirit:4554:rule:blocksClearStatUp'));
  assert.ok(listRules(RULE_CHANNELS.ON_SKILL_HIT).includes('spirit:4554:rule:onSkillHit'));
  assert.ok(listRules(RULE_CHANNELS.ON_POST_ATTACK_DAMAGE_MARK).includes('spirit:4554:rule:onPostAttackDamageMark'));
  assert.ok(listRules(RULE_CHANNELS.ON_ROUND_LIFECYCLE).includes('spirit:4554:rule:onRoundLifecycle'));
});

// ============================================================================
// #4354 狂沙之主·萨特 Gap Fixes (L207, L208, L266) & Mechanics
// ============================================================================

test('4354 Gap Fix L207: SE#1788 queries IMMUNE_PINK and FULL_PINK_RESIST to convert percent to trueDamage', () => {
  const def = SKILL_EFFECTS.get(1788);
  assert.ok(def);

  const immRuleId = 'test:4354:l207:immPink';
  const fullResRuleId = 'test:4354:l207:fullPinkRes';

  try {
    // 1. Target immune via RULE_CHANNELS.IMMUNE_PINK -> converts to trueDamage
    const sate1 = makeSate({ maxHp: 1000, hp: 1000 });
    const foe1 = makeFighter({ name: 'MockImmPink', hp: 1000, maxHp: 1000 });
    const state1 = { boss: 0, round: 1, fighters: [sate1, foe1] };
    const seen1 = [];
    const ctx1 = makeCtx(state1, sate1, foe1, {
      blocksStatus: () => true,
      damage: (tgt, amt, meta = {}) => {
        seen1.push({ amt, channel: meta.channel });
        tgt.hp -= Math.floor(amt);
        return Math.floor(amt);
      },
    });
    registerRule(RULE_CHANNELS.IMMUNE_PINK, immRuleId, ({ fighter, channel }) => fighter === foe1 && channel === 'percent');
    def.apply({ ...ctx1, hook: 'afterAttack' }, [100, 28, 30]);
    unregisterRule(RULE_CHANNELS.IMMUNE_PINK, immRuleId);
    assert.deepEqual(seen1, [{ amt: 300, channel: 'trueDamage' }]);

    // 2. Target protected via RULE_CHANNELS.FULL_PINK_RESIST -> converts to trueDamage
    const sate2 = makeSate({ maxHp: 1100, hp: 1100 });
    const foe2 = makeFighter({ name: 'MockFullRes', hp: 1000, maxHp: 1000 });
    const state2 = { boss: 0, round: 1, fighters: [sate2, foe2] };
    const seen2 = [];
    const ctx2 = makeCtx(state2, sate2, foe2, {
      blocksStatus: () => true,
      damage: (tgt, amt, meta = {}) => {
        seen2.push({ amt, channel: meta.channel });
        tgt.hp -= Math.floor(amt);
        return Math.floor(amt);
      },
    });
    registerRule(RULE_CHANNELS.FULL_PINK_RESIST, fullResRuleId, ({ fighter, channel }) => fighter === foe2 && channel === 'percent');
    def.apply({ ...ctx2, hook: 'afterAttack' }, [100, 28, 30]);
    unregisterRule(RULE_CHANNELS.FULL_PINK_RESIST, fullResRuleId);
    assert.deepEqual(seen2, [{ amt: 330, channel: 'trueDamage' }]);

    // 3. Normal target -> stays percent damage
    const sate3 = makeSate({ maxHp: 1000, hp: 1000 });
    const foe3 = makeFighter({ name: 'NormalFoe', hp: 1000, maxHp: 1000 });
    const state3 = { boss: 0, round: 1, fighters: [sate3, foe3] };
    const seen3 = [];
    const ctx3 = makeCtx(state3, sate3, foe3, {
      blocksStatus: () => true,
      damage: (tgt, amt, meta = {}) => {
        seen3.push({ amt, channel: meta.channel });
        tgt.hp -= Math.floor(amt);
        return Math.floor(amt);
      },
    });
    def.apply({ ...ctx3, hook: 'afterAttack' }, [100, 28, 30]);
    assert.deepEqual(seen3, [{ amt: 300, channel: 'percent' }]);
  } finally {
    unregisterRule(RULE_CHANNELS.IMMUNE_PINK, immRuleId);
    unregisterRule(RULE_CHANNELS.FULL_PINK_RESIST, fullResRuleId);
  }
});

test('4354 Gap Fix L208: SE#2354 heals actual dealt via skillHeal when foe has no status', () => {
  const def = SKILL_EFFECTS.get(2354);
  assert.ok(def);

  // 1. No status, target only has 80 HP left -> dealt is 80, self heals 80 (not nominal 250)
  const sate = makeSate({ maxHp: 1000, hp: 500 });
  const foe = makeFighter({ hp: 80, maxHp: 1000, statuses: [] });
  const state = { boss: 0, round: 1, fighters: [sate, foe] };
  const ctx = makeCtx(state, sate, foe);
  def.apply({ ...ctx, hook: 'afterAttack' }, [250]);
  assert.equal(foe.hp, 0);
  assert.equal(sate.hp, 580, 'should heal actual dealt (80), not nominal 250');

  // 2. Respects skill-heal block (BLOCKS_SKILL_HEAL via h.skillHeal)
  const sate2 = makeSate({ maxHp: 1000, hp: 500 });
  const foe2 = makeFighter({ hp: 500, maxHp: 1000, statuses: [] });
  const state2 = { boss: 0, round: 1, fighters: [sate2, foe2] };
  const blockHealRuleId = 'test:4354:l208:blockSkillHeal';
  try {
    registerRule(RULE_CHANNELS.BLOCKS_SKILL_HEAL, blockHealRuleId, ({ fighter }) => fighter === sate2);
    const ctx2 = makeCtx(state2, sate2, foe2);
    def.apply({ ...ctx2, hook: 'afterAttack' }, [250]);
    assert.equal(foe2.hp, 250);
    assert.equal(sate2.hp, 500, 'should respect BLOCKS_SKILL_HEAL via h.skillHeal');
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCKS_SKILL_HEAL, blockHealRuleId);
  }

  // 3. With abnormal status -> fixed drain via h.skillDrain
  const sate3 = makeSate({ maxHp: 1000, hp: 500 });
  const foe3 = makeFighter({ hp: 500, maxHp: 1000, statuses: [{ id: 6, turns: 1 }] });
  const state3 = { boss: 0, round: 1, fighters: [sate3, foe3] };
  const channels = [];
  const ctx3 = makeCtx(state3, sate3, foe3, {
    damageDetailed: (tgt, amt, meta = {}) => {
      channels.push(meta.channel);
      const loss = Math.min(tgt.hp, Math.floor(amt));
      tgt.hp -= loss;
      return { attempted: amt, hpLoss: loss, dealtDamage: loss, channel: meta.channel };
    },
  });
  def.apply({ ...ctx3, hook: 'afterAttack' }, [250]);
  assert.deepEqual(channels, ['fixed']);
});

test('4354 S2 live-capture parity (match_20261212_210927_06 T36-T39): attack(phys/spec) vs status binary observation on preNegation', () => {
  const sate = makeSate();
  const foe = makeFighter({ name: 'Foe' });
  const state = { boss: 0, round: 1, fighters: [sate, foe] };
  assert.ok(hasSateSoul(sate, state));

  // First: special attack observed on preNegation -> 'attack'
  runRuleHooks(RULE_CHANNELS.ON_PRE_CAST_OBSERVE, {
    phase: 'preNegation', state, self: foe, target: sate, move: { Category: 2 }, log: () => {},
  });
  assert.equal(sate.traitState['sate:lastFoeCat'], 'attack');
  assert.equal(sate.traitState['sate:imm1'], undefined);

  // Next: physical attack after special -> SAME category ('attack'), grants 1 status immunity (live verified T37->T38)
  state.round = 2;
  runRuleHooks(RULE_CHANNELS.ON_PRE_CAST_OBSERVE, {
    phase: 'preNegation', state, self: foe, target: sate, move: { Category: 1 }, log: () => {},
  });
  assert.equal(sate.traitState['sate:lastFoeCat'], 'attack');
  assert.equal(sate.traitState['sate:imm1']?.a, 1);
  assert.equal(sate.traitState['sate:gainDustBpeRound'], undefined);
  assert.equal(sateBlocksAndConsumeStatus(sate, () => {}), true);
  assert.equal(sateBlocksAndConsumeStatus(sate, () => {}), false);

  // Status skill after attack -> DIFFERENT category ('status' !== 'attack'), flags BPE dust gain
  state.round = 3;
  runRuleHooks(RULE_CHANNELS.ON_PRE_CAST_OBSERVE, {
    phase: 'preNegation', state, self: foe, target: sate, move: { Category: 4 }, log: () => {},
  });
  assert.equal(sate.traitState['sate:lastFoeCat'], 'status');
  assert.equal(sate.traitState['sate:gainDustBpeRound'], 3);

  // preNegation restores +2 PP when holding dust on attack skill
  grantAnqiongDust(sate, foe, {});
  const ppBefore = sate.moves[0].pp;
  runRuleHooks(RULE_CHANNELS.ON_PRE_CAST_OBSERVE, {
    phase: 'preNegation', state, self: sate, target: foe, move: { Category: 2 }, log: () => {},
  });
  assert.equal(sate.moves[0].pp, ppBefore + 2);
  assert.equal(sateOnUseAttack(sate, { Category: 4 }, () => {}), false);
});

test('4354 ON_BEFORE_ATTACK_STRIKE consumes dust and applies extra 80% amp (safe in observed mode)', () => {
  const sate = makeSate();
  const foe = makeFighter();
  const state = { boss: 0, round: 1, fighters: [sate, foe] };
  grantAnqiongDust(sate, foe, {});
  assert.ok(hasAnqiongDust(sate));

  let ampCall = null;
  const strike = { ampAddPct: 0, ampExtraMuls: [], outgoingMul: 1 };
  runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
    state, self: sate, target: foe, move: { Category: 2 }, strike, log: () => {},
    applyOutgoingAmp: (s, pct, opts) => { ampCall = { s, pct, opts }; },
  });
  assert.equal(hasAnqiongDust(sate), false);
  assert.deepEqual(ampCall, { s: strike, pct: 80, opts: { extra: true } });

  // Observed mode (strike: null): consumes dust cleanly without throwing
  grantAnqiongDust(sate, foe, {});
  runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
    state, self: sate, target: foe, move: { Category: 2 }, strike: null, log: () => {}, observed: true,
  });
  assert.equal(hasAnqiongDust(sate), false);
  assert.equal(sateConsumeDustOnHit(sate, { Category: 2 }, () => {}), false);
});

test('4354 helpers: low-HP dust clearRound, damage cap 1/2 & 1/4+heal, dustPriority, clearSateStayState, JSON-safe', () => {
  const sate = makeSate({ maxHp: 1101, hp: 500 });
  const foe = makeFighter({ effects: [{ id: 99, kind: 'round', turns: 2 }] });
  const state = { boss: 0, round: 1, fighters: [sate, foe] };
  const ctx = makeCtx(state, sate, foe);

  grantAnqiongDust(sate, foe, ctx);
  assert.equal(foe.effects.length, 0, 'low-HP dust grant must immediately clear foe round effects');

  // High HP cap: 1/2 when incomingEff <= foeFifthEff (or no fifth -> enhanced 1/4 + heal 1/2)
  sate.hp = 800;
  sate.traitState['sate:highHpCapRound'] = 1;
  const foeNoFifth = makeFighter({ fifthMove: null });
  const capped = sateDamageCapAndHeal(sate, foeNoFifth, { Category: 2 }, 700, 1.5, {
    state,
    healFn: (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      return g;
    },
  });
  assert.equal(capped, Math.floor(1101 / 4));
  assert.equal(sate.hp, 1101, 'enhanced 1/4 cap should heal up to maxHp/2 first');

  // Equal effectiveness with explicit attack fifthMove -> 1/2 cap
  const foeWithFifth = makeFighter({
    fifthMove: { ID: 1, Category: 2, Type: 1 },
  });
  const fakeData = {
    types: [{ id: 1, en: ['a'] }],
    relations: [{ type: 'a', Opponent: [{ type: 'a', multiple: 1 }] }],
  };
  const cappedHalf = sateDamageCapAndHeal(sate, foeWithFifth, { Category: 2 }, 700, 1, {
    state, data: fakeData,
  });
  assert.equal(cappedHalf, Math.floor(1101 / 2));

  assert.equal(sateDustPriority(sate, foeWithFifth, { Category: 2 }, {
    types: [{ id: 1, en: ['a'] }],
    relations: [{ type: 'a', Opponent: [{ type: 'a', multiple: 2 }] }],
  }), 2);

  // structuredClone safety before clearing stay state
  const cloned = structuredClone(sate.traitState);
  assert.deepEqual(cloned, sate.traitState);

  clearSateStayState(sate);
  assert.equal(hasAnqiongDust(sate), false);
  assert.equal(sate.traitState['sate:highHpCapRound'], undefined);
});

// ============================================================================
// #4554 圣谕邪魇 Gap Fixes (L227, L228, SE#857) & Mechanics
// ============================================================================

test('4554 Gap Fix L227: 邪诲 heals attacker by actual dealt pink damage (not nominal pctDmg)', () => {
  const attacker = makeXieyan({ hp: 400, maxHp: 1100 });
  const target = makeFighter({ hp: 1000, maxHp: 1000 });
  addXieyanMark(target, 'xiehui', 1);
  const state = { boss: 0, round: 1, fighters: [attacker, target] };

  // Simulate 35% pink resist reducing 140 -> 91
  const ctx = makeCtx(state, attacker, target, {
    damage: (tgt, amt) => {
      const reduced = Math.floor(amt * 0.65);
      tgt.hp -= reduced;
      return reduced;
    },
  });
  // redDmg = 200 -> nominal pctDmg = 140 -> actual dealt = 91
  procXieyanMarksAfterDamage(attacker, target, { Power: 250 }, 200, ctx);
  assert.equal(target.hp, 1000 - 91);
  assert.equal(attacker.hp, 491, 'must heal actual dealt (91), NOT nominal 140');
  assert.equal(getXieyanMarks(target).xiehui, 1, 'redDmg <= Power must NOT decrement marks');

  // Simulate 0 dealt (percent immune) -> attacker heals 0; redDmg > Power -> decrements mark by 1
  const attacker2 = makeXieyan({ hp: 400, maxHp: 1100 });
  const target2 = makeFighter({ hp: 1000, maxHp: 1000 });
  addXieyanMark(target2, 'xiehui', 2);
  addXieyanMark(target2, 'shenggao', 2);
  const ctx2 = makeCtx(state, attacker2, target2, {
    random: () => 0.99,
    damage: () => 0,
  });
  procXieyanMarksAfterDamage(attacker2, target2, { Power: 90 }, 200, ctx2);
  assert.equal(attacker2.hp, 400, 'must heal 0 when percent damage is immuned');
  assert.deepEqual(getXieyanMarks(target2), { shenggao: 1, xiehui: 1, pendingDec: 0 });
});

test('4554 Gap Fix L228: ON_SKILL_HIT stacks same-form mark BEFORE SE#2062 enabling single-hit Annihilation', () => {
  const xieyan = makeXieyan(); // default 'shengyu' form
  const target = makeFighter({
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 2, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
  });
  const state = { boss: 0, round: 1, fighters: [xieyan, target] };
  assert.ok(hasXieyanSoul(xieyan, state));

  // Non-attack skill on ON_SKILL_HIT must NOT add mark
  runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, {
    state, self: xieyan, target, isAttack: false, log: () => {},
  });
  assert.deepEqual(getXieyanMarks(target), { shenggao: 0, xiehui: 0, pendingDec: 0 });

  // Step 1: ON_SKILL_HIT runs for attack skill (墟埪) -> stacks 1 圣诰
  runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, {
    state, self: xieyan, target, isAttack: true, log: () => {},
  });
  assert.equal(getXieyanMarks(target).shenggao, 1);

  // Step 2: SE#2062 runs in skillEffect -> target has statUp, reverse fails (blocksStatDown) -> adds 1 邪诲 -> immediately annihilates!
  const ctx = makeCtx(state, xieyan, target, {
    blocksStatDown: () => true,
  });
  const def2062 = SKILL_EFFECTS.get(2062);
  def2062.apply({ ...ctx, hook: 'skillEffect' }, []);
  assert.equal(target.hp, 1000 - 238, 'single-hit 墟埪 must trigger 238 trueDamage Annihilation');
  assert.equal(getXieyanMarks(target).pendingDec, 1);
  assert.ok(target.effects.some((e) => e.spec?.op === 'immobilize' && e.turns === 1));
  assert.ok(target.effects.some((e) => e.spec?.op === 'healReduce' && e.spec.pct === 100));

  // Step 3: postRound lifecycle flushes pendingDec
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
    phase: 'postRound', state, fs: [xieyan, target], endOrder: [xieyan, target], log: () => {},
  });
  assert.deepEqual(getXieyanMarks(target), { shenggao: 0, xiehui: 0, pendingDec: 0 });
});

test('4554 SE#857 routes chance through applyHeroPreceptChance (wuji:heroPrecept)', () => {
  const def857 = SKILL_EFFECTS.get(857);
  assert.ok(def857);

  // With wuji:heroPrecept active, moved-last 50% drops to 0% even with random() = 0
  const self = makeXieyan();
  self.traitState['wuji:heroPrecept'] = { k: 'mark', a: 1 };
  const foe = makeFighter();
  const state = { boss: 0, round: 1, fighters: [self, foe] };
  const ctxLast = makeCtx(state, self, foe, {
    movedFirst: false,
    turnIndex: 1,
    random: () => 0.0,
  });
  const fired = def857.apply({ ...ctxLast, hook: 'afterAttack' }, [50, 1, 100, 1]);
  assert.equal(fired, false, '50% chance must polarize to 0% under wuji:heroPrecept');
  assert.equal(foe.stages.atk, 0);

  // With wuji:heroPrecept active, moved-first 100% stays 100%
  const foe2 = makeFighter();
  const ctxFirst = makeCtx(state, self, foe2, {
    movedFirst: true,
    turnIndex: 0,
    random: () => 0.999,
  });
  const fired2 = def857.apply({ ...ctxFirst, hook: 'afterAttack' }, [50, 1, 100, 1]);
  assert.equal(fired2, true);
  assert.equal(foe2.stages.atk, -1);
});

test('4554 form guards, no-skill anti-clear rules, and remaining exclusive SEs', () => {
  const xieyan = makeXieyan();
  const foe = makeFighter();
  const state = { boss: 0, round: 1, fighters: [xieyan, foe], _roundChoiceKinds: ['skill', 'none'] };

  // Default shengyu form
  assert.equal(xieyanForm(xieyan), 'shengyu');
  assert.equal(xieyanBlocksStatus(xieyan, state), true);
  assert.equal(xieyanBlocksStatus(xieyan, state, { isActiveToxic: true }), false);
  assert.equal(xieyanBlocksStatDown(xieyan, state), false);
  assert.equal(xieyanBlocksPink(xieyan, state, 'fixed'), true);
  assert.equal(xieyanBlocksPink(xieyan, state, 'percent'), false);

  // Same-form call does not grant xy:nextAtk
  assert.equal(setXieyanForm(xieyan, 'shengyu'), false);
  assert.equal(xieyan.traitState['xy:nextAtk'], undefined);

  // Switching to xieyan grants xy:nextAtk and swaps guards
  assert.equal(setXieyanForm(xieyan, 'xieyan'), true);
  assert.equal(xieyan.traitState['xy:nextAtk']?.a, 1);
  assert.equal(xieyanBlocksStatus(xieyan, state), false);
  assert.equal(xieyanBlocksStatDown(xieyan, state), true);
  assert.equal(xieyanBlocksPink(xieyan, state, 'fixed'), false);
  assert.equal(xieyanBlocksPink(xieyan, state, 'percent'), true);

  // S2-2: foe chose no skill -> blocks clear round & clear stat up, grants opposite mark (shenggao)
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_ROUND, { target: xieyan, foe, state, log: () => {} }), true);
  assert.equal(getXieyanMarks(foe).shenggao, 1);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, { victim: xieyan, target: xieyan, attacker: foe, state, log: () => {} }), true);
  assert.equal(getXieyanMarks(foe).shenggao, 2);

  // SE#1725: reflects foe's last-round attack dmg (100% first / 150% last)
  foe._lastRoundAttackDmgDealt = 200;
  const ctx1725 = makeCtx(state, xieyan, foe, { movedFirst: false, turnIndex: 1 });
  SKILL_EFFECTS.get(1725).apply({ ...ctx1725, hook: 'afterAttack' }, [100, 50]);
  assert.equal(foe.hp, 700);

  // SE#2078: drain < 180 adds opposite mark
  const foe3 = makeFighter({ hp: 1000, maxHp: 1000 });
  const ctx2078 = makeCtx(state, xieyan, foe3, {
    damageDetailed: (tgt, amt, meta = {}) => {
      const reduced = Math.floor(amt * 0.5); // 280 -> 140 (< 180)
      tgt.hp -= reduced;
      return { attempted: amt, hpLoss: reduced, dealtDamage: reduced, channel: meta.channel };
    },
  });
  SKILL_EFFECTS.get(2078).apply({ ...ctx2078, hook: 'afterAttack' }, [280]);
  assert.equal(getXieyanMarks(foe3).shenggao, 1);

  // SE#2065 in xieyan form grants 2-turn blockStatus
  SKILL_EFFECTS.get(2065).apply({ ...ctx2078, hook: 'afterAttack' }, []);
  assert.ok(foe3.effects.some((e) => e.id === 2065 && e.spec?.op === 'blockStatus' && e.turns === 2));

  // Helpers direct assertions
  assert.equal(xieyanOnSelfAttackHit(xieyan, foe3, state, () => {}), true);
  assert.equal(getXieyanMarks(foe3).xiehui, 1);
  assert.equal(xieyanBlocksClearOnFoeNoSkill(xieyan, foe, { ...state, _roundChoiceKinds: ['skill', 'skill'] }, () => {}), false);
  assert.equal(triggerXieyanAnnihilate(xieyan, foe3, 1, makeCtx(state, xieyan, foe3)), 1);
  assert.equal(flushXieyanAnnihilateEnd(foe3, () => {}), true);
  assert.deepEqual(structuredClone(xieyan.traitState), xieyan.traitState);
  assert.deepEqual(structuredClone(foe3.traitState), foe3.traitState);

  // Keep lint happy for imported helper usage
  assert.ok(CONDITIONAL_HELPERS.skillHeal);
});
