import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  queryRuleAny,
  listRules,
  runRuleHooks,
  STAY_STATE_KEYS,
  getUncertaintyHandler,
  createEmptyStages,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  SUOJIE_4599_ID,
  suojiedeer4599,
  getSuojieMingHun,
  shiftSuojieMingHun,
  swapSuojieMingHun,
  suojieBlocksStatus,
  getSuojie2108Buff,
} from '../../spirits/4599-suojiedeer.mjs';
import {
  SOREN_3414_ID,
  suolunsen3414,
  sorenClampFoeStages,
  sorenBlocksIncomingAttackDmg,
  clearSorenStayState,
} from '../../spirits/3414-suolunsen.mjs';

const data = loadData();
const getMoveById = (id) => data.moves.find((m) => m.ID === id) ?? null;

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
    traits: [{ hook: 'noop' }],
    soul: { id: null },
    moves: [
      { id: 1, pp: 3, maxPp: 5 },
      { id: 2, pp: 5, maxPp: 5 },
    ],
    ...overrides,
  };
}

function mkSuojie(overrides = {}) {
  return mkFighter({
    monsterId: SUOJIE_4599_ID,
    name: '灵巢之主·索杰德尔',
    soul: { id: 'effectIcon:1805' },
    ...overrides,
  });
}

function mkSoren(overrides = {}) {
  return mkFighter({
    monsterId: SOREN_3414_ID,
    name: '混沌魔君索伦森',
    soul: { id: 'effectIcon:728' },
    ...overrides,
  });
}

function mkState(f0, f1, overrides = {}) {
  return {
    boss: 0,
    round: 1,
    active: [0, 0],
    fighters: [f0, f1],
    teams: [[f0], [f1]],
    sideState: [{}, {}],
    ...overrides,
  };
}

function mkCtx(state, self, foe, extra = {}) {
  return {
    state,
    self,
    foe,
    target: foe,
    side: state.fighters.indexOf(self),
    log: () => {},
    random: () => 0.01,
    damage: (tgt, amt) => {
      const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
      tgt.hp -= loss;
      return loss;
    },
    applyPink: (_tgt, amt) => Math.max(0, Math.floor(amt)),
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
    blocksStatus: () => false,
    blocksStatDown: () => false,
    blocksClearStatUp: () => false,
    ...extra,
  };
}

// ============================================================================
// #4599 灵巢之主·索杰德尔 (effectIcon:1805)
// ============================================================================

test('4599 plugin registration, exclusive SE ownership, stay keys, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(SUOJIE_4599_ID);
  assert.ok(plugin, '4599 plugin must be registered');
  assert.equal(plugin.slug, 'suojiedeer');
  assert.equal(plugin.soulId, 'effectIcon:1805');
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [1779, 1952, 2006, 2106, 2107, 2108],
  );
  assert.equal('1686' in plugin.sideEffects, false, 'shared SE#1686 must NOT be owned by 4599');
  assert.equal('2079' in plugin.sideEffects, false, 'generic SE#2079 must NOT be owned by 4599');

  assert.ok(STAY_STATE_KEYS.has('suojie:2108'));
  assert.equal(STAY_STATE_KEYS.has('suojie:mh'), false, 'suojie:mh must persist across switches (never in stay)');

  for (const ch of [
    RULE_CHANNELS.BLOCKS_STATUS,
    RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD,
    RULE_CHANNELS.ON_FIGHTER_ENTER,
    RULE_CHANNELS.ON_KO_TEAM_EFFECT,
    RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD,
    RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE,
    RULE_CHANNELS.ON_ROUND_LIFECYCLE,
  ]) {
    assert.ok(listRules(ch).some((id) => id.startsWith('spirit:4599:')), `4599 rule missing on ${ch}`);
  }

  const compiled = compileSoulText('战斗开始获得命起和魂落层数，合计4层');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-suojie-4599'));
  assert.equal(suojiedeer4599.id, 4599);
});

test('4599 S1: ming/hun invariant (sum === 4) and S2 Gap Fix L344 leave-field on KO/expel/voluntarySwitch', () => {
  const sj = mkSuojie();
  const foe = mkFighter({ name: 'Foe' });
  const state = mkState(sj, foe);

  assert.deepEqual(getSuojieMingHun(sj), { mq: 2, hl: 2 });
  assert.deepEqual(shiftSuojieMingHun(sj, +5), { mq: 4, hl: 0 });
  assert.deepEqual(swapSuojieMingHun(sj), { mq: 0, hl: 4 });
  assert.deepEqual(shiftSuojieMingHun(sj, +2), { mq: 2, hl: 2 });

  // S2 Gap Fix L344: KO leave MUST record statuses for side!
  const fallenAlly = mkFighter({
    name: 'Ally',
    hp: 0,
    statuses: [{ id: 1, turns: 2 }, { id: 8, turns: 1 }],
  });
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, {
    state, side: 0, fighter: fallenAlly, reason: 'ko', log: () => {},
  });
  assert.deepEqual(state.sideState[0].lastLeftStatuses.sort((a, b) => a - b), [1, 8]);

  // expel also records statuses
  const expelledAlly = mkFighter({
    name: 'Expelled',
    statuses: [{ id: 2, turns: 2 }, { id: 3, turns: 2 }, { id: 7, turns: 1 }, { id: 8, turns: 1 }],
  });
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, {
    state, side: 0, fighter: expelledAlly, reason: 'expel', log: () => {},
  });
  assert.equal(state.sideState[0].lastLeftStatuses.length, 4);

  // Entry with >=4 statuses grants 2-turn FULL status immunity
  suojiedeer4599.timings.onEntry(mkCtx(state, sj, foe));
  assert.equal(suojieBlocksStatus(sj, 25), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: sj, id: 25, battle: state }), true);

  // postRound ticks down 2 -> 1 -> expired
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, endOrder: [sj] });
  assert.equal(suojieBlocksStatus(sj, 25), true);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, endOrder: [sj] });
  assert.equal(suojieBlocksStatus(sj, 25), false);

  // voluntarySwitch with 1 status grants specific immunity only
  const switchedAlly = mkFighter({ statuses: [{ id: 1, turns: 2 }] });
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, {
    state, side: 0, fighter: switchedAlly, reason: 'voluntarySwitch', log: () => {},
  });
  suojiedeer4599.timings.onEntry(mkCtx(state, sj, foe));
  assert.equal(suojieBlocksStatus(sj, 1), true);
  assert.equal(suojieBlocksStatus(sj, 8), false);
});

test('4599 S3/S4/S5/S6: power threshold, unbeaten triple, and KO transfer handoff', () => {
  const sj = mkSuojie({ hp: 600, maxHp: 1000 });
  const foe = mkFighter({ name: 'Foe', hp: 900, maxHp: 900 });
  const state = mkState(sj, foe);

  // Non-4599 returns null/undefined so queryRuleFirst skips
  assert.equal(queryRuleFirst(RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD, {
    state, target: foe, attacker: sj, move: { Category: 1, Power: 80 }, ctx: mkCtx(state, foe, sj),
  }), undefined);

  // Power > 40*mq (80) returns undefined (not triggered)
  assert.equal(queryRuleFirst(RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD, {
    state, target: sj, attacker: foe, move: { Category: 1, Power: 120 }, ctx: mkCtx(state, sj, foe),
  }), undefined);

  // Power <= 80 with sleep blocked -> shifts mq 2->1 and returns pierceable block
  const resBlocked = queryRuleFirst(RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD, {
    state,
    target: sj,
    attacker: foe,
    move: { Category: 1, Power: 80 },
    ctx: mkCtx(state, sj, foe, { blocksStatus: () => true }),
  });
  assert.deepEqual(resBlocked, { blocked: true, slept: false, pierceable: true });
  assert.deepEqual(getSuojieMingHun(sj), { mq: 1, hl: 3 });

  // S4 afterAttack: move power 90 <= 40*3=120 shifts hl 3->2 (mq 1->2), blocked sleep deals floor(900/3)=300 pink
  const foeBefore = foe.hp;
  suojiedeer4599.timings.afterAttack(mkCtx(state, sj, foe, {
    move: { Category: 2, Power: 90 },
    blocksStatus: () => true,
  }));
  assert.deepEqual(getSuojieMingHun(sj), { mq: 2, hl: 2 });
  assert.equal(foeBefore - foe.hp, 300);

  // S5 unbeatenEnd at 2:2 -> heal 1/4 (250), PP +1, teamImmuneStatusCharges >= 1
  sj.hp = 600;
  sj.moves[0].pp = 2;
  suojiedeer4599.timings.unbeatenEnd(mkCtx(state, sj, foe));
  assert.equal(sj.hp, 850);
  assert.equal(sj.moves[0].pp, 3);
  assert.ok((state.sideState[0].teamImmuneStatusCharges ?? 0) >= 1);

  // S6 KO transfer via ON_KO_TEAM_EFFECT postDeath -> ON_FIGHTER_ENTER
  foe.hp = 0;
  foe.statuses = [{ id: 25, turns: 2 }];
  foe.stages.atk = -2;
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, {
    phase: 'postDeath', state, fighter: foe, koSide: 1, log: () => {},
  });
  assert.ok(state.sideState[1].pendingSuojieTransfer);
  const nextFoe = mkFighter({ name: 'NextFoe' });
  state.fighters[1] = nextFoe;
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, {
    state, side: 1, fighter: nextFoe, foe: sj, log: () => {}, random: () => 0.5,
    damage: () => 0, heal: () => 0,
  });
  assert.equal(nextFoe.statuses.some((s) => s.id === 25), true);
  assert.equal(nextFoe.stages.atk, -2);
});

test('4599 SE#2106 Gap Fix L344 M5-1: eat-moon pink damage uses actual gained (not theoretical amt)', () => {
  const sj = mkSuojie({ hp: 400, maxHp: 1000 });
  const foe = mkFighter({ hp: 1000, maxHp: 1000 });
  const state = mkState(sj, foe);
  const fx2106 = SKILL_EFFECTS.get(2106);

  // Case 1: heal-blocked -> gained === 0 -> dealt === 0!
  let dealtRecorded = 0;
  const ctxBlocked = mkCtx(state, sj, foe, {
    hook: 'afterAttack',
    heal: () => 0,
    damage: (t, amt) => { dealtRecorded += amt; return amt; },
  });
  fx2106.apply(ctxBlocked, [1]);
  assert.deepEqual(getSuojieMingHun(sj), { mq: 3, hl: 1 });
  assert.equal(dealtRecorded, 0, 'heal-blocked eat-moon must deal 0 pink damage');

  // Case 2: 50% heal reduction (600 missing -> gained 300) -> pink uses 300, NOT 600!
  let pinkArg = 0;
  const ctxReduced = mkCtx(state, sj, foe, {
    hook: 'afterAttack',
    heal: (f, amt) => {
      const g = Math.floor(Math.min(f.maxHp - f.hp, amt) * 0.5);
      f.hp += g;
      return g;
    },
    damage: (t, amt) => { pinkArg = amt; t.hp -= amt; return amt; },
  });
  fx2106.apply(ctxReduced, [1]);
  assert.equal(sj.hp, 700);
  assert.equal(pinkArg, 300, 'reduced heal eat-moon must deal pink equal to actual gained (300)');
});

test('4599 SE#1779, SE#2107, SE#1952, SE#2006, and SE#2108', () => {
  const sj = mkSuojie({ hp: 500, maxHp: 1000 });
  const foe = mkFighter({ name: 'Foe', hp: 900, maxHp: 900, type: 1 });
  const state = mkState(sj, foe);

  // 1779: switch-drain trap routes through ON_FIGHTER_ENTER real damage/heal callbacks
  SKILL_EFFECTS.get(1779).apply(mkCtx(state, sj, foe, { hook: 'afterAttack' }), [2, 3]);
  assert.deepEqual(state.sideState[1].switchDrainCharges, { left: 2, denom: 3 });
  let dmgCalls = 0;
  let healCalls = 0;
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, {
    state, side: 1, fighter: foe, foe: sj, log: () => {}, random: () => 0.5,
    damage: (t, amt) => {
      dmgCalls++;
      // Simulate 35% pink resist
      const net = Math.floor(amt * 0.65);
      t.hp -= net;
      return net;
    },
    heal: (f, amt) => {
      healCalls++;
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      return g;
    },
  });
  assert.equal(dmgCalls, 1);
  assert.equal(healCalls, 1);
  assert.equal(foe.hp, 900 - 195);
  assert.equal(sj.hp, 500 + 195);

  // 2107: hl > mq vanishes KO'd foes or deals type-224 attribute dmg
  shiftSuojieMingHun(sj, -1); // mq=1, hl=3 -> shift -1 -> mq=0, hl=4
  let attrMeta = null;
  SKILL_EFFECTS.get(2107).apply(mkCtx(state, sj, foe, {
    hook: 'afterAttack',
    effectiveness: () => 2,
    damage: (t, amt, opts) => { attrMeta = { amt, opts }; return amt; },
  }), [200]);
  assert.equal(attrMeta.amt, 400);
  assert.equal(attrMeta.opts.channel, 'attribute');
  assert.equal(attrMeta.opts.moveType, 224);

  // 1952: outgoing ignoreFoeUp
  const outCtx = mkCtx(state, sj, foe, { hook: 'outgoing' });
  SKILL_EFFECTS.get(1952).apply(outCtx, [100, 30]);
  assert.equal(outCtx.ignoreFoeUp, true);

  // 2006: voided & miss grant attackImmune with onSuccessFoeAllUp: 1
  SKILL_EFFECTS.get(2006).apply(mkCtx(state, sj, foe, { hook: 'voided' }), []);
  assert.ok(sj.effects.some((e) => e.id === 2006 && e.spec?.op === 'attackImmune' && e.spec?.onSuccessFoeAllUp === 1));

  // 2108: swap (0:4 -> 4:0) -> powerAdd = 160, prioAdd = 0; ON_BEFORE_ATTACK_STRIKE applies & sets _ignoreJianying
  SKILL_EFFECTS.get(2108).apply(mkCtx(state, sj, foe, { hook: 'afterAttack' }), [40, 1]);
  assert.deepEqual(getSuojie2108Buff(sj), { powerAdd: 160, prioAdd: 0 });
  const strike = { power: 90 };
  runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
    state, self: sj, target: foe, move: { Category: 2 }, strike, log: () => {},
  });
  assert.equal(strike.power, 250);
  assert.equal(strike._ignoreJianying, true);
  assert.equal(getSuojie2108Buff(sj), null);
});

// ============================================================================
// #3414 混沌魔君索伦森 (effectIcon:728)
// ============================================================================

test('3414 plugin registration, exclusive SE ownership (1216 on skillEffect!), stay keys, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(SOREN_3414_ID);
  assert.ok(plugin, '3414 plugin must be registered');
  assert.equal(plugin.slug, 'suolunsen');
  assert.equal(plugin.soulId, 'effectIcon:728');
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [1133, 1216],
  );
  assert.equal('1217' in plugin.sideEffects, false, 'shared SE#1217 must NOT be owned by 3414');
  assert.equal('1215' in plugin.sideEffects, false, 'shared SE#1215 must NOT be owned by 3414');
  assert.equal('1021' in plugin.sideEffects, false, 'generic SE#1021 must NOT be owned by 3414');

  // CRITICAL: 1216 MUST be on skillEffect (NOT afterAttack)
  assert.deepEqual(SKILL_EFFECTS.get(1216).hooks, ['skillEffect']);

  assert.ok(STAY_STATE_KEYS.has('soren:atkBlock'));
  assert.ok(STAY_STATE_KEYS.has('soren:red50Round'));

  for (const ch of [
    RULE_CHANNELS.ON_PRE_CAST_OBSERVE,
    RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK,
    RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL,
    RULE_CHANNELS.ON_ROUND_LIFECYCLE,
  ]) {
    assert.ok(listRules(ch).some((id) => id.startsWith('spirit:3414:')), `3414 rule missing on ${ch}`);
  }

  assert.equal(getUncertaintyHandler('sorenTurnStart')?.lifecycle?.tickTurns, true);
  assert.equal(getUncertaintyHandler('sorenTurnStart')?.lifecycle?.clearOnSwitchOut, true);

  const compiled = compileSoulText('登场消除对手能力提升状态，令对手高于自身的能力等级变为与自身相同');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-soren-3414'));
  assert.equal(suolunsen3414.id, 3414);
});

test('3414 S1/S2: onEntry clears stat-up & blocks foe status skill; ON_PRE_CAST_OBSERVE clamps foe stages', () => {
  const soren = mkSoren();
  const foe = mkFighter({ name: 'Foe' });
  foe.stages.atk = 2;
  foe.stages.spd = 1;
  const state = mkState(soren, foe);

  assert.equal(suolunsen3414.timings.onEntry(mkCtx(state, soren, foe)), true);
  assert.equal(foe.stages.atk, 0);
  assert.equal(foe.stages.spd, 0);
  assert.ok(soren.effects.some((e) => e.spec?.op === 'sorenForbidStatUp' && e.turns === 2));
  assert.ok(soren.effects.some((e) => e.spec?.op === 'sorenBlockFoeStatus' && e.hits === 1));

  // BLOCKS_FOE_STATUS_SKILL consumes sorenBlockFoeStatus on Category 4
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL, {
    actor: foe, opponent: soren, move: { Category: 1 }, state,
  }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL, {
    actor: foe, opponent: soren, move: { Category: 4 }, state,
  }), true);
  assert.equal(soren.effects.some((e) => e.spec?.op === 'sorenBlockFoeStatus'), false);

  // S2 ON_PRE_CAST_OBSERVE preNegation clamps foe stages down to soren's negative stage too
  soren.stages.def = -2;
  foe.stages.def = 1;
  runRuleHooks(RULE_CHANNELS.ON_PRE_CAST_OBSERVE, {
    phase: 'preNegation', state, self: foe, target: soren, move: { Category: 1 }, log: () => {},
  });
  assert.equal(foe.stages.def, -2);
  assert.equal(sorenClampFoeStages(soren, foe, { boss: 1 }), false, 'stage clamp is boss-invalid');
});

test('3414 S3 Gap Fix L345: 亮节 zeroes 50% block chance, atkBlock expires postRound, and ignoreAttackImmune pierces', () => {
  const soren = mkSoren();
  const foe = mkFighter({ name: 'Foe' });
  const state = mkState(soren, foe, { round: 2 });

  // 1a. wuji:heroPrecept zeroes 50% block chance deterministically even with random=0.0
  soren.traitState['wuji:heroPrecept'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  suolunsen3414.timings.turnStart(mkCtx(state, soren, foe, { random: () => 0.0 }));
  assert.equal(soren.traitState['soren:atkBlock'], undefined);
  assert.equal(soren.traitState['soren:red50Round'], 2);

  // 1b. spec.op === 'liangjie' also zeroes 50% block chance deterministically
  clearSorenStayState(soren);
  delete soren.traitState['wuji:heroPrecept'];
  soren.effects.push({ id: 2009, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: { op: 'liangjie' } });
  suolunsen3414.timings.turnStart(mkCtx(state, soren, foe, { random: () => 0.0 }));
  assert.equal(soren.traitState['soren:atkBlock'], undefined);
  assert.equal(soren.traitState['soren:red50Round'], 2);

  // 2. Without 亮节, random=0.0 grants soren:atkBlock for round 2; unused block expires at postRound
  clearSorenStayState(soren);
  soren.effects = [];
  suolunsen3414.timings.turnStart(mkCtx(state, soren, foe, { random: () => 0.0 }));
  assert.equal(soren.traitState['soren:atkBlock']?.a, 1);

  // ignoreAttackImmune pierces block (does NOT consume!)
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: soren, attacker: foe, amount: 200, state, ignoreAttackImmune: true, log: () => {},
  }), false);
  assert.equal(soren.traitState['soren:atkBlock']?.a, 1);

  // Expired by round mismatch
  assert.equal(sorenBlocksIncomingAttackDmg(soren, foe, 200, { state: { round: 3 } }).blocked, false);
  assert.equal(soren.traitState['soren:atkBlock'], undefined);

  // Expired by postRound even if opponent never attacked
  suolunsen3414.timings.turnStart(mkCtx(state, soren, foe, { random: () => 0.0 }));
  assert.equal(soren.traitState['soren:atkBlock']?.a, 1);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, endOrder: [soren] });
  assert.equal(soren.traitState['soren:atkBlock'], undefined);

  // Normal same-round block returns true and consumes
  suolunsen3414.timings.turnStart(mkCtx(state, soren, foe, { random: () => 0.0 }));
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: soren, attacker: foe, amount: 200, state, ignoreAttackImmune: false, log: () => {},
  }), true);
  assert.equal(soren.traitState['soren:atkBlock'], undefined);
});

test('3414 S4 Gap Fix L345: battlePhaseEnd heal-to-pink uses actual gained (not cap)', () => {
  const soren = mkSoren({ hp: 500, maxHp: 900 });
  soren.stages.spAtk = 1;
  const foe = mkFighter({ hp: 900, maxHp: 900 });
  const state = mkState(soren, foe);

  // Heal blocked -> gained === 0 -> 0 pink damage
  let pinkArg = 0;
  suolunsen3414.timings.battlePhaseEnd(mkCtx(state, soren, foe, {
    heal: () => 0,
    damage: (t, amt) => { pinkArg = amt; return amt; },
  }));
  assert.equal(pinkArg, 0);

  // 50% heal reduction (cap = min(400, 300) = 300 -> gained = 150) -> pink uses 150, NOT 300
  suolunsen3414.timings.battlePhaseEnd(mkCtx(state, soren, foe, {
    heal: (f, amt) => {
      const g = Math.floor(Math.min(f.maxHp - f.hp, amt) * 0.5);
      f.hp += g;
      return g;
    },
    damage: (t, amt) => { pinkArg = amt; t.hp -= amt; return amt; },
  }));
  assert.equal(soren.hp, 650);
  assert.equal(pinkArg, 150);
});

test('3414 SE#1216 (skillEffect), SE#1133, and shared SE#1215 barrier preservation', () => {
  const soren = mkSoren({ hp: 300, maxHp: 1000 });
  soren.moves[0].pp = 0;
  soren.moves[1].pp = 1;
  const foe = mkFighter({ hp: 1000, maxHp: 1000 });
  const state = mkState(soren, foe);

  // 1216: fails when foe has no stat-up
  assert.equal(SKILL_EFFECTS.get(1216).apply(mkCtx(state, soren, foe, { hook: 'skillEffect' }), []), false);

  // 1216: reverses foe stat-up, heals full HP and restores all move PP
  foe.stages.atk = 2;
  assert.equal(SKILL_EFFECTS.get(1216).apply(mkCtx(state, soren, foe, { hook: 'skillEffect' }), []), true);
  assert.equal(foe.stages.atk, -2);
  assert.equal(soren.hp, 1000);
  assert.equal(soren.moves[0].pp, 5);
  assert.equal(soren.moves[1].pp, 5);

  // 1133: 5 matching stages (atk differs) -> 5 * 120 = 600 fixed damage
  let fixedArg = 0;
  SKILL_EFFECTS.get(1133).apply(mkCtx(state, soren, foe, {
    hook: 'afterAttack',
    damage: (t, amt) => { fixedArg = amt; t.hp -= amt; return amt; },
  }), [1, 120]);
  assert.equal(fixedArg, 600);

  // Shared SE#1215 (Phase 0 fix in meta-shared.mjs): preserves barrier and only triggers on shield > 0
  const fx1215 = SKILL_EFFECTS.get(1215);
  const barrierOnly = mkFighter({ shield: 0, barrier: 400 });
  fx1215.apply(mkCtx(state, soren, barrierOnly, { hook: 'afterAttack' }), [1]);
  assert.equal(barrierOnly.barrier, 400, 'SE#1215 must preserve barrier');
  assert.equal(barrierOnly.stages.atk, 0, 'SE#1215 must NOT drop stats when only barrier exists');

  const withShieldAndBarrier = mkFighter({ shield: 250, barrier: 400 });
  fx1215.apply(mkCtx(state, soren, withShieldAndBarrier, { hook: 'afterAttack' }), [1]);
  assert.equal(withShieldAndBarrier.shield, 0);
  assert.equal(withShieldAndBarrier.barrier, 400, 'SE#1215 must preserve barrier even when shield cleared');
  assert.equal(withShieldAndBarrier.stages.atk, -1, 'SE#1215 must drop all stats when shield cleared');

  // Verify move lookup sanity
  assert.ok(getMoveById(37088));
  assert.ok(getMoveById(30995));
});
