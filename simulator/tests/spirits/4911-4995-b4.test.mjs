import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle, cloneBattleState } from '../../engine.mjs';
const mkCtx = (state, log, damage, self, foe, extra = {}) => ({
  state, log, damage, self, foe, target: foe, ...extra,
  random: () => 0.5,
  heal: (f, amt) => { const g = Math.min(f.maxHp - f.hp, amt); f.hp += g; return g; },
  blocksStatus: () => false,
});
import { getSpiritPlugin, RULE_CHANNELS, queryRuleAny, listRules, runRuleHooks, registerRule, unregisterRule, STAY_STATE_KEYS, createDamageResult } from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { resolveMoveStageView, SKILL_EFFECTS } from '../../effects/registry.mjs';
import { resolveRoundPrioritiesPipeline } from '../../kernel/priority-pipeline.mjs';
import {
  hasKnightDuel,
  isDuelDefeatActive,
  syncDuelCrisis,
  isDuelImmobilized,
  resolveDuelMoveConversion,
  onFighterLeaveDuel,
  tickDuelDefeatDurations,
} from '../../spirits/4911-aiouliya.mjs';
import {
  hasAliveXuanwuInBag,
  xuanwuBlocksTypeStrip,
  qitunLayers,
  hasBafangZhenwudi,
  gainQitunLayer,
  onStatusChanceXuanwu,
} from '../../spirits/4995-xuanwu.mjs';

const data = loadData();
const wait = { type: 'item', item: 'pp' };

const aiouCfg = (overrides = {}) => ({
  monsterId: 4911,
  soul: { mode: 'model', id: 'effectIcon:2097' },
  moveIds: [38417, 29369, 29370, 38418, 38419],
  stats: { hp: 1000, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 520 },
  ...overrides,
});

const xuanwuCfg = (overrides = {}) => ({
  monsterId: 4995,
  soul: { mode: 'model', id: 'effectIcon:2144' },
  moveIds: [38548, 29463, 29464, 38549, 38550],
  stats: { hp: 900, atk: 340, def: 580, spAtk: 200, spDef: 540, spd: 230 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 },
  ...overrides,
});

const tianqiImmuneCfg = (overrides = {}) => ({
  monsterId: 3550,
  soul: { mode: 'model', id: 'effectIcon:849' },
  moveIds: [31577, 25898, 25899, 31581, 31582],
  stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 200 },
  ...overrides,
});

// ============================================================================
// #4911 星光·艾欧丽娅 (effectIcon:2097)
// ============================================================================

test('4911 plugin registration, exclusive SEs, stay keys, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(4911);
  assert.ok(plugin, '4911 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:2097');
  assert.equal(plugin.compilerPriority, 200);
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [1099, 1515, 2039, 2142, 2176, 2247, 2503, 2505],
  );
  // Shared SEs must NOT be registered on 4911
  for (const shared of [1208, 1304, 1056, 1674, 1856, 2105]) {
    assert.equal(plugin.sideEffects[shared], undefined);
  }
  assert.ok(STAY_STATE_KEYS.has('aiou:2505used'), 'aiou:2505used must be in STAY_STATE_KEYS');
  assert.ok(listRules(RULE_CHANNELS.STAGE_VIEW).includes('spirit:4911:rule:stageView'));
  assert.ok(listRules(RULE_CHANNELS.IGNORE_FOE_PRIORITY).includes('spirit:4911:rule:ignoreFoePriority'));
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_KO_EFFECTS).includes('spirit:4911:rule:blocksKoEffects'));
  assert.ok(listRules(RULE_CHANNELS.IMMOBILIZES_FIGHTER).includes('spirit:4911:rule:immobilizesFighter'));
  assert.ok(listRules(RULE_CHANNELS.CONVERT_SELECTED_MOVE).includes('spirit:4911:rule:convertSelectedMove'));
  assert.ok(listRules(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD).includes('spirit:4911:rule:onFighterLeaveField'));
  assert.ok(listRules(RULE_CHANNELS.ON_ROUND_LIFECYCLE).includes('spirit:4911:rule:onRoundLifecycle'));
});

test('4911 S1-1 & S1-2: entry knight duel, 4-turn defeat limit (not 5), crisis sync, KO block & move conversion', () => {
  const b0 = createBattle({
    seed: 11,
    mode: 'experimental',
    teams: [
      [aiouCfg(), dummyCfg({ monsterId: 3056 })],
      [dummyCfg({ monsterId: 3056 }), dummyCfg({ monsterId: 3056 })],
    ],
  }, data);

  // Entry applies knight duel to both sides and arms 5th-skill conversion
  assert.equal(hasKnightDuel(b0.fighters[0]), true);
  assert.equal(hasKnightDuel(b0.fighters[1]), true);
  assert.equal(b0.fighters[0].traitState['aiou:duelConvertFifth']?.a, 1);
  assert.equal(b0.fighters[1].traitState['aiou:duelConvertFifth']?.a, 1);

  // Move conversion via RuleCenter CONVERT_SELECTED_MOVE
  const moveNonFifth = data.moves.find((m) => m.ID === 38417);
  const slotNonFifth = b0.fighters[0].moves.find((sl) => sl.id === 38417);
  const conv = queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, {
    fighter: b0.fighters[0],
    move: moveNonFifth,
    slot: slotNonFifth,
    data,
    getMoveById: (d, id) => d.moves.find((m) => m.ID === id),
    log: () => {},
  });
  assert.ok(conv, 'CONVERT_SELECTED_MOVE must return conversion result');
  assert.equal(conv.immobilized, false);
  assert.equal(conv.slot.id, 38419, 'must convert to 5th skill 38419');

  // If no usable 5th skill, immobilized
  const fifthSlot = b0.fighters[0].moves.find((sl) => sl.fifth);
  fifthSlot.pp = 0;
  assert.equal(isDuelImmobilized(b0.fighters[0], b0.fighters[1]), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMOBILIZES_FIGHTER, {
    fighter: b0.fighters[0],
    foe: b0.fighters[1],
  }), true);
  fifthSlot.pp = 5;

  // Voluntary switch of 4911 converts duel -> duelDefeat (4 turns) and clears foe duel
  const st = cloneBattleState(b0);
  st.round = 3;
  onFighterLeaveDuel(st, st.fighters[0], 'voluntarySwitch', () => {});
  assert.equal(hasKnightDuel(st.fighters[0]), false);
  assert.equal(hasKnightDuel(st.fighters[1]), false, 'foe duel must clear when 4911 duel disappears');
  assert.equal(isDuelDefeatActive(st.fighters[0]), true);
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'].n, 4);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: st.fighters[0] }), true);
  syncDuelCrisis(st);
  assert.equal(st.sideState[0].crisis, 1, 'team crisis must increment by 1');

  // S1-2 fix: ticks on conversion round itself (4 -> 3), then 2 -> 1 -> 0 (expired after exactly 4 rounds)
  tickDuelDefeatDurations(st, () => {});
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'].n, 3);
  // Idempotent within same round
  tickDuelDefeatDurations(st, () => {});
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'].n, 3);
  st.round = 4;
  tickDuelDefeatDurations(st, () => {});
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'].n, 2);
  st.round = 5;
  tickDuelDefeatDurations(st, () => {});
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'].n, 1);
  st.round = 6;
  tickDuelDefeatDurations(st, () => {});
  assert.equal(st.fighters[0].traitState['aiou:duelDefeat'], undefined, '4911 defeat must expire after 4 turns');
  assert.equal(st.sideState[0].crisis, 0, 'crisis must return to 0 after defeat expires');

  // Last alive disables duelDefeat
  const st2 = cloneBattleState(b0);
  st2.fighters[0].traitState['aiou:duelDefeat'] = { k: 'counter', a: 1, p: 0, l: 1, b: 1, e: 0, n: 4 };
  st2.fighters[0].teamAlive = 1;
  assert.equal(isDuelDefeatActive(st2.fighters[0]), false);
});

test('4911 S1-2 inside stepBattle: defeat expires after 4 end-of-round ticks', () => {
  const b0 = createBattle({
    seed: 12,
    mode: 'experimental',
    teams: [
      [aiouCfg(), dummyCfg()],
      [dummyCfg()],
    ],
  }, data);

  // Convert duel on round 1 via voluntary switch out
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const aiou1 = b1.teams[0][0];
  assert.equal(aiou1.traitState['aiou:duelDefeat']?.n, 3, 'round 1 end should tick 4 -> 3');
  const b2 = stepBattle(b1, [wait, wait], data);
  assert.equal(b2.teams[0][0].traitState['aiou:duelDefeat']?.n, 2, 'round 2 end should tick 3 -> 2');
  const b3 = stepBattle(b2, [wait, wait], data);
  assert.equal(b3.teams[0][0].traitState['aiou:duelDefeat']?.n, 1, 'round 3 end should tick 2 -> 1');
  const b4 = stepBattle(b3, [wait, wait], data);
  assert.equal(b4.teams[0][0].traitState['aiou:duelDefeat'], undefined, 'round 4 end should expire defeat');
});

test('4911 S2-1 / S2-2: high-HP all+1/PP+4, low-HP STAGE_VIEW ignores foe positive speed & defense', () => {
  // Low HP case
  const bLow = createBattle({
    seed: 13,
    mode: 'experimental',
    fighters: [
      aiouCfg({ stats: { hp: 1000, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 520 } }),
      dummyCfg({ stats: { hp: 1500, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 } }),
    ],
  }, data);
  bLow.fighters[0].hp = 400;
  bLow.fighters[1].hp = 1500;
  const bLowAfter = stepBattle(bLow, [wait, wait], data);
  assert.equal(bLowAfter.fighters[0].traitState['aiou:lowHp']?.b, bLowAfter.round);
  const mv = data.moves.find((m) => m.ID === 38418);
  const view = resolveMoveStageView(bLowAfter.fighters[0], bLowAfter.fighters[1], mv, bLowAfter);
  assert.equal(view.ignoreFoeUp, true, 'STAGE_VIEW must set ignoreFoeUp=true on low-HP round');

  // High HP case: all stages +1 and PP +4 (test plugin turnStart directly so PP potion item doesn't mask +4)
  const bHigh = createBattle({
    seed: 14,
    mode: 'experimental',
    fighters: [
      aiouCfg({ stats: { hp: 1200, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 520 } }),
      dummyCfg({ stats: { hp: 800, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 } }),
    ],
  }, data);
  bHigh.fighters[0].moves[0].pp = 1;
  const plugin = getSpiritPlugin(4911);
  assert.equal(plugin.timings.turnStart({
    self: bHigh.fighters[0],
    foe: bHigh.fighters[1],
    state: bHigh,
    side: 0,
    log: () => {},
  }), true);
  assert.equal(bHigh.fighters[0].stages.atk, 1);
  assert.equal(bHigh.fighters[0].stages.spd, 1);
  assert.equal(bHigh.fighters[0].moves[0].pp, 5, 'high HP must restore +4 PP');
});

test('4911 S3 lethal survive threshold: spd=341 survives twice, fails at spd=1 (<=170)', () => {
  const b0 = createBattle({
    seed: 15,
    mode: 'experimental',
    fighters: [
      aiouCfg({ stats: { hp: 900, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 341 } }),
      dummyCfg(),
    ],
  }, data);
  const f = b0.fighters[0];
  f.teamAlive = 1;
  const surviveRule = f.traits.find((t) => t.hook === 'surviveLethal');
  assert.ok(surviveRule, '4911 must compile surviveLethal timing');

  const plugin = getSpiritPlugin(4911);
  const ctx1 = { self: f, foe: b0.fighters[1], state: b0, surviveKeep: 0, log: () => {} };
  assert.equal(plugin.timings.surviveLethal(ctx1), true);
  assert.equal(ctx1.surviveKeep, 1);
  assert.equal(f.stats.spd, 171);

  const ctx2 = { self: f, foe: b0.fighters[1], state: b0, surviveKeep: 0, log: () => {} };
  assert.equal(plugin.timings.surviveLethal(ctx2), true);
  assert.equal(ctx2.surviveKeep, 1);
  assert.equal(f.stats.spd, 1);

  const ctx3 = { self: f, foe: b0.fighters[1], state: b0, surviveKeep: 0, log: () => {} };
  assert.equal(plugin.timings.surviveLethal(ctx3), false, 'spd<=170 must fail lethal survive');
  assert.equal(ctx3.surviveKeep, 0);
  assert.equal(f.stats.spd, 1);
});

test('4911 SE#1099 skillEffect clears foe ups + triggers ON_STAT_UP_CLEARED aura + grants 1 status immune charge', () => {
  const def = SKILL_EFFECTS.get(1099);
  assert.ok(def.hooks.includes('skillEffect'), 'SE#1099 must run in skillEffect (before damage)');
  let auraFired = false;
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4911:1099aura', () => {
    auraFired = true;
    return true;
  }, { priority: 10 });
  try {
    const b0 = createBattle({ seed: 16, mode: 'experimental', fighters: [aiouCfg(), dummyCfg()] }, data);
    b0.fighters[1].stages.atk = 2;
    b0.fighters[1].stages.def = 1;
    const c = {
      hook: 'skillEffect',
      self: b0.fighters[0],
      target: b0.fighters[1],
      state: b0,
      log: () => {},
      random: () => 0.5,
      blocksStatus: () => false,
    };
    assert.equal(def.apply(c, [1]), true);
    assert.equal(b0.fighters[1].stages.atk, 0);
    assert.equal(b0.fighters[1].stages.def, 0);
    assert.equal(auraFired, true, 'SE#1099 must trigger ON_STAT_UP_CLEARED via clearFoeStatUps');
    assert.ok(b0.fighters[0].effects.some((e) => e.id === 1099 && e.spec?.op === 'immuneStatusCharges' && e.spec.left === 1));
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4911:1099aura');
  }
});

test('4911 SE#2142 zeroes foe positive priority & SE#2176 clears highest-power attack move PP when blocked', () => {
  // SE#2142 priority negation
  const b0 = createBattle({
    seed: 17,
    mode: 'experimental',
    fighters: [
      aiouCfg({ stats: { hp: 1000, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 520 } }),
      dummyCfg({
        moveIds: [19366, 24779, 24780, 19368],
        stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 },
      }),
    ],
  }, data);
  const mv2142 = data.moves.find((m) => m.ID === 38418); // base prio 0, SE#2142
  const mvPrio3 = data.moves.find((m) => m.ID === 38417); // base prio +3
  b0.fighters[0].teamAlive = 2; // 非残局，不触发 SE#2247 +1
  const res = resolveRoundPrioritiesPipeline({
    fs: b0.fighters,
    selected: [mv2142, mvPrio3],
    state: b0,
    data,
    effectContext: mkCtx,
    getMoveById: (d, id) => d.moves.find((m) => m.ID === id),
    log: () => {},
  });
  assert.deepEqual(res, [0, 0], '4911 using SE#2142 must zero foe positive priority (3 -> 0)');
  b0.fighters[0].teamAlive = 1; // 残局独活，触发 SE#2247 +1 且 SE#2142 仍归零对手先制
  const resLast = resolveRoundPrioritiesPipeline({
    fs: b0.fighters,
    selected: [mv2142, mvPrio3],
    state: b0,
    data,
    effectContext: mkCtx,
    getMoveById: (d, id) => d.moves.find((m) => m.ID === id),
    log: () => {},
  });
  assert.deepEqual(resLast, [1, 0], '4911 last-alive SE#2247 adds +1 while SE#2142 zeroes foe positive priority');

  // SE#2176: when status fails (e.g. target immune), clears highest-power attack move (not status move at slot 0!)
  const b1 = createBattle({
    seed: 18,
    mode: 'experimental',
    fighters: [
      aiouCfg(),
      aiouCfg({ moveIds: [29370, 38417, 29369, 38418, 38419] }), // [status 0pw, prio 85pw, status, 150pw, 5th 160pw]
    ],
  }, data);
  const def2176 = SKILL_EFFECTS.get(2176);
  const c = {
    hook: 'afterAttack',
    self: b1.fighters[0],
    target: b1.fighters[1],
    state: b1,
    data,
    log: () => {},
    random: () => 0.0,
    blocksStatus: () => true,
  };
  assert.equal(def2176.apply(c, [100, 43]), true);
  assert.ok(b1.fighters[1].moves[0].pp > 0, 'status move at slot 0 must NOT be cleared');
  assert.ok(b1.fighters[1].moves[1].pp > 0, 'lower-power attack move must NOT be cleared');
  assert.equal(b1.fighters[1].moves[4].pp, 0, 'highest-power attack move (38419, 160pw) must be cleared');
});

test('4911 SE#2505 per-entry freeze counter resets on switch-out via state.stay even with active defeat', () => {
  const b0 = createBattle({
    seed: 19,
    mode: 'experimental',
    teams: [
      [aiouCfg({ stats: { hp: 1000, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 340 } }), dummyCfg()],
      [dummyCfg()],
    ],
  }, data);
  const aiou = b0.fighters[0];
  const def2505 = SKILL_EFFECTS.get(2505);
  aiou.traitState['aiou:2505used'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2 };
  // Max uses at 340 spd = floor(340/170) = 2 -> blocked
  const cBlocked = {
    hook: 'afterAttack',
    self: aiou,
    target: b0.fighters[1],
    state: b0,
    log: () => {},
    random: () => 0.0,
    blocksStatus: () => false,
  };
  assert.equal(def2505.apply(cBlocked, [15, 170, 4, 1]), false);

  // Switch out via real stepBattle clears aiou:2505used via state.stay even when defeat state exists
  aiou.traitState['aiou:duelDefeat'] = { k: 'counter', a: 1, p: 0, l: 1, b: b0.round, e: 0, n: 4 };
  const bSwitched = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const aiouBench = bSwitched.teams[0][0];
  assert.equal(aiouBench.traitState['aiou:2505used'], undefined, 'state.stay must clear aiou:2505used on switch-out');
  assert.equal(aiouBench.traitState['aiou:duelDefeat']?.a, 1, 'duelDefeat must persist on switch-out');

  // After re-entry, even if onEntry skips due to duelDefeat, SE#2505 works again
  const bBack = stepBattle(bSwitched, [{ type: 'switch', slot: 0 }, wait], data);
  const aiouBack = bBack.fighters[0];
  const cReentered = {
    hook: 'afterAttack',
    self: aiouBack,
    target: bBack.fighters[1],
    state: bBack,
    log: () => {},
    random: () => 0.0,
    blocksStatus: () => false,
  };
  assert.equal(def2505.apply(cReentered, [15, 170, 4, 1]), true);
  assert.equal(aiouBack.traitState['aiou:2505used']?.n, 1);
});

// ============================================================================
// #4995 镇世神岳·玄武 (effectIcon:2144)
// ============================================================================

test('4995 plugin registration, exclusive SEs, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(4995);
  assert.ok(plugin, '4995 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:2144');
  assert.equal(plugin.compilerPriority, 200);
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [165, 1119, 1447, 1852, 2012, 2157, 2271, 2422, 2592, 2593],
  );
  // Shared SEs must NOT be registered on 4995
  for (const shared of [1208, 1304, 1056, 1674, 1856, 2105]) {
    assert.equal(plugin.sideEffects[shared], undefined);
  }
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_INSTANT_KILL).includes('spirit:4995:rule:immuneInstantKill'));
  assert.ok(listRules(RULE_CHANNELS.ON_FOE_SKILL_COMPLETE).includes('spirit:4995:rule:onFoeSkillComplete'));
  assert.ok(listRules(RULE_CHANNELS.BLOCK_TYPE_CHANGE).includes('spirit:4995:rule:blockTypeChange'));
  assert.ok(listRules(RULE_CHANNELS.ON_STATUS_CHANCE).includes('spirit:4995:rule:onStatusChance'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL).includes('spirit:4995:rule:forceVoluntarySwitchAsExpel'));
  assert.ok(listRules(RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION).includes('spirit:4995:rule:bypassPreCastNegation'));
  assert.ok(listRules(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK).includes('spirit:4995:rule:interceptAttackBlock'));
});

test('4995 S1/S2/S3: 15% dual-def conversion, bag expel/type-strip rules, team status immune & instant-kill immunity', () => {
  const b0 = createBattle({
    seed: 21,
    mode: 'experimental',
    teams: [
      [dummyCfg(), xuanwuCfg()],
      [dummyCfg()],
    ],
  }, data);

  // Bag aura works while 4995 is alive on bench
  assert.equal(hasAliveXuanwuInBag(b0), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL, { state: b0 }), true);
  assert.equal(xuanwuBlocksTypeStrip(b0, b0.fighters[0], b0.fighters[1]), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCK_TYPE_CHANGE, {
    state: b0,
    target: b0.fighters[0],
    source: b0.fighters[1],
  }), true);
  assert.equal(xuanwuBlocksTypeStrip(b0, b0.fighters[1], b0.fighters[0]), false, 'foe side is NOT protected');

  // When 4995 dies, bag rules disable
  b0.teams[0][1].hp = 0;
  assert.equal(hasAliveXuanwuInBag(b0), false);
  assert.equal(xuanwuBlocksTypeStrip(b0, b0.fighters[0], b0.fighters[1]), false);

  // S1 battle start 15% conversion (def 580 + spDef 540 = 1120 -> +168 to atk/def/spAtk/spDef/maxHp/hp, spd unchanged)
  const b1 = createBattle({
    seed: 22,
    mode: 'experimental',
    fighters: [xuanwuCfg(), dummyCfg()],
  }, data);
  const xw = b1.fighters[0];
  assert.equal(xw.stats.atk, 340 + 168);
  assert.equal(xw.stats.def, 580 + 168);
  assert.equal(xw.stats.spAtk, 200 + 168);
  assert.equal(xw.stats.spDef, 540 + 168);
  assert.equal(xw.maxHp, 900 + 168);
  assert.equal(xw.hp, 900 + 168);
  assert.equal(xw.stats.spd, 230, 'spd must NOT increase');

  // S3 turnStart with no positive stages grants teamImmuneStatusCharges + immuneKill
  const b2 = stepBattle(b1, [wait, wait], data);
  assert.equal(b2.sideState[0].teamImmuneStatusCharges, 1, 'S3 must write teamImmuneStatusCharges');
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_INSTANT_KILL, {
    state: b2,
    target: b2.fighters[0],
    log: () => {},
  }), true, 'S3 must grant same-round instant-kill immunity');
});

test('4995 S4 & 八方真武帝: ON_STATUS_CHANCE stacks qitun to 5 -> perm bafang, BYPASS_PRE_CAST_NEGATION & INTERCEPT_ATTACK_BLOCK', () => {
  const b0 = createBattle({
    seed: 23,
    mode: 'experimental',
    fighters: [xuanwuCfg(), dummyCfg()],
  }, data);
  const xw = b0.fighters[0];
  const foe = b0.fighters[1];

  // Context source < 100% stacks 1 layer; same round capped at 1
  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, { state: b0, attacker: foe, victim: xw, chance: 50, source: 'context' });
  assert.equal(qitunLayers(xw), 1);
  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, { state: b0, attacker: foe, victim: xw, chance: 30, source: 'context' });
  assert.equal(qitunLayers(xw), 1, 'capped at 1 layer per round');

  // Finalize source (no victim field) also triggers
  b0.round = 2;
  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, { state: b0, attacker: foe, chance: 20, source: 'finalize' });
  assert.equal(qitunLayers(xw), 2);

  // 100% chance does NOT stack
  b0.round = 3;
  assert.equal(onStatusChanceXuanwu(b0, foe, xw, 100, () => {}), false);
  assert.equal(qitunLayers(xw), 2);

  // Stack to 5 -> permanent bafang
  for (let r = 3; r <= 6; r++) gainQitunLayer(xw, r, () => {});
  assert.equal(qitunLayers(xw), 5);
  assert.equal(hasBafangZhenwudi(xw), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION, { fighter: xw, state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: xw,
    attacker: foe,
    amount: 500,
    state: b0,
  }), true);

  // Verify Phase 9 BLOCK zeroes attack damage under bafangZhenwudi via real stepBattle
  const hpBefore = xw.hp;
  const bBlocked = stepBattle(b0, [wait, 19366], data);
  assert.equal(bBlocked.fighters[0].hp, hpBefore, 'bafangZhenwudi must block attack damage in Phase 9 BLOCK');
});

test('4995 S5 & S6: first-move PP drain/0PP full PP+bafang; second-move eat-moon uses actual healed g (M3-C) & percent-immune petrify', () => {
  // S5: foe moves first; first-lowest PP slot 0 -> restores all self PP and grants 2-turn bafang
  const b1 = createBattle({
    seed: 24,
    mode: 'experimental',
    fighters: [xuanwuCfg(), dummyCfg()],
  }, data);
  const xw1 = b1.fighters[0];
  const foe1 = b1.fighters[1];
  xw1.moves[0].pp = 1;
  foe1.moves[0].pp = 0;
  const ctxS5 = {
    self: xw1,
    foe: foe1,
    state: b1,
    heal: (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      return g;
    },
    log: () => {},
    random: () => 0.5,
  };
  runRuleHooks(RULE_CHANNELS.ON_FOE_SKILL_COMPLETE, { self: xw1, foe: foe1, state: b1, ctx: ctxS5, actorMovedFirst: true });
  assert.equal(xw1.moves[0].pp, xw1.moves[0].maxPp, '0 PP foe move must restore all self PP');
  assert.equal(hasBafangZhenwudi(xw1), true, '0 PP foe move must grant 2-turn bafangZhenwudi');

  // S6 full HP: actual healed g === 0 -> deals 0 percent damage! (preserves M3-C fix)
  const b2 = createBattle({
    seed: 25,
    mode: 'experimental',
    fighters: [xuanwuCfg(), dummyCfg()],
  }, data);
  const xw2 = b2.fighters[0];
  const foe2 = b2.fighters[1];
  const foe2HpBefore = foe2.hp;
  const ctxS6Full = {
    self: xw2,
    foe: foe2,
    state: b2,
    heal: (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      return g;
    },
    log: () => {},
    random: () => 0.5,
  };
  runRuleHooks(RULE_CHANNELS.ON_FOE_SKILL_COMPLETE, { self: xw2, foe: foe2, state: b2, ctx: ctxS6Full, actorMovedFirst: false });
  assert.equal(foe2.hp, foe2HpBefore, 'full-HP 4995 must deal 0 eat-moon percent damage');

  // S6 damaged + foe immune to percent damage (3550 Tianqi) -> petrify (id:9) + 2-turn bafang
  const b3 = createBattle({
    seed: 26,
    mode: 'experimental',
    fighters: [xuanwuCfg(), tianqiImmuneCfg()],
  }, data);
  const xw3 = b3.fighters[0];
  const foe3 = b3.fighters[1];
  xw3.hp = 500;
  let inflictedSid = null;
  const ctxS6Imm = {
    self: xw3,
    foe: foe3,
    state: b3,
    heal: (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      return g;
    },
    damage: () => 0,
    damageDetailed: (_tgt, amt, meta) => createDamageResult({
      channel: meta?.channel ?? 'percent',
      rawDamage: amt,
      preShieldAmount: 0,
      dealtDamage: 0,
      hpLoss: 0,
      prevented: true,
      reason: 'immune',
    }),
    log: () => {},
    random: () => 0.5,
    blocksStatus: (_t, sid) => {
      inflictedSid = sid;
      return true;
    },
  };
  const plugin4995 = getSpiritPlugin(4995);
  xw3.traits = [{ hook: 'turnStart', op: 'spirit:4995:turnStart' }];
  assert.equal(plugin4995.rules[RULE_CHANNELS.ON_FOE_SKILL_COMPLETE].fn({
    self: xw3, foe: foe3, state: b3, ctx: ctxS6Imm, actorMovedFirst: false,
  }), true);
  assert.equal(inflictedSid, 9, 'percent-immune foe must trigger petrify (id:9) attempt');
  assert.equal(hasBafangZhenwudi(xw3), true, 'percent-immune foe must grant 2-turn bafangZhenwudi');
});

test('4995 exclusive SEs: 1119 skillEffect+aura, 2157/2422 outgoing, 2592 a[0]===0 100% def fixed, 2593 voided', () => {
  const b0 = createBattle({
    seed: 27,
    mode: 'experimental',
    fighters: [xuanwuCfg(), dummyCfg()],
  }, data);
  const xw = b0.fighters[0];
  const foe = b0.fighters[1];

  // SE#1119 runs in skillEffect and triggers ON_STAT_UP_CLEARED
  const def1119 = SKILL_EFFECTS.get(1119);
  assert.ok(def1119.hooks.includes('skillEffect'));
  let auraFired = false;
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4995:1119aura', () => {
    auraFired = true;
    return true;
  }, { priority: 10 });
  try {
    foe.stages.atk = 2;
    const delayed = [];
    const c1119 = {
      hook: 'skillEffect',
      self: xw,
      target: foe,
      state: b0,
      log: () => {},
      random: () => 0.5,
      blocksStatus: () => false,
    };
    const orig = def1119.apply;
    assert.equal(orig(c1119, [1, 2]), true);
    assert.equal(foe.stages.atk, 0);
    assert.equal(auraFired, true, 'SE#1119 must trigger ON_STAT_UP_CLEARED');
    assert.ok(xw.effects.some((e) => e.id === 1119 && e.spec?.op === 'priority' && e.spec.a === 2 && e.delay === 1));
    void delayed;
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4995:1119aura');
  }

  // SE#2592: a[0] === 0 means 100% of self def (client arg [0, 1]) as fixed damage on 0 red damage
  const def2592 = SKILL_EFFECTS.get(2592);
  let fixedDealt = 0;
  const c2592 = {
    hook: 'afterAttack',
    self: xw,
    target: foe,
    state: b0,
    dealt: 0,
    damage: (_t, amt, meta) => {
      if (meta?.channel === 'fixed') fixedDealt = amt;
      return amt;
    },
    log: () => {},
    random: () => 0.5,
  };
  assert.equal(def2592.apply(c2592, [0, 1]), true);
  assert.equal(fixedDealt, xw.stats.def, 'SE#2592 with a[0]=0 must deal 100% of def stat as fixed damage');

  // SE#2157: def +4 added to atk +1 -> eff +5 (3.5/1.5)
  const def2157 = SKILL_EFFECTS.get(2157);
  xw.stages.atk = 1;
  xw.stages.def = 4;
  const c2157 = { hook: 'outgoing', self: xw, move: { Category: 1 }, outgoingMul: 1 };
  assert.equal(def2157.apply(c2157, []), true);
  assert.ok(Math.abs(c2157.outgoingMul - (3.5 / 1.5)) < 1e-9);

  // SE#2422: shield adds to atk base
  const def2422 = SKILL_EFFECTS.get(2422);
  xw.shield = 300;
  const c2422 = { hook: 'outgoing', self: xw, move: { Category: 1 }, outgoingMul: 1 };
  assert.equal(def2422.apply(c2422, []), true);
  assert.ok(Math.abs(c2422.outgoingMul - ((xw.stats.atk + 300) / xw.stats.atk)) < 1e-9);

  // SE#2593: voided clears foe round and inflicts petrify (id:9)
  const def2593 = SKILL_EFFECTS.get(2593);
  let clearedRound = false;
  let statusTried = null;
  const c2593 = {
    hook: 'voided',
    self: xw,
    target: foe,
    state: b0,
    clearRound: () => { clearedRound = true; },
    blocksStatus: (_t, sid) => {
      statusTried = sid;
      return true;
    },
    log: () => {},
    random: () => 0.5,
  };
  assert.equal(def2593.apply(c2593, []), true);
  assert.equal(clearedRound, true);
  assert.equal(statusTried, 9);
});
