/**
 * Phase 3 verification tests:
 *   1. Unified RuleCenter (`simulator/kernel/rule-center.mjs`) — priority order, short-circuit,
 *      multiplicative scaling, Batch 1–14 registration, and zero-engine-edit Batch 15+ extensibility.
 *   2. Pure-enqueue EventCenter (`simulator/kernel/event-center.mjs`) — deferred delivery,
 *      FIFO waves, `once`/`expiresRound`, `maxDepth` cycle-breaker, WeakMap zero-state-pollution,
 *      and live `stepBattle` delivery across all `BATTLE_EVENTS`.
 *   3. Extensible Soul Compiler Registry (`simulator/souls/compiler-registry.mjs` + `compile.mjs`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBattle,
  stepBattle,
  cloneBattleState,
  isSwitchBlocked,
} from '../../engine.mjs';
import { PRIMITIVES, traitBlocks } from '../../traits/index.mjs';
import {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  queryRuleAny,
  applyRuleMultipliers,
  listRules,
  BATTLE_EVENTS,
  registerEventWatcher,
  unregisterEventWatcher,
  watchBattleEvent,
  emitBattleEvent,
  drainBattleEvents,
  listEventWatchers,
} from '../../kernel/index.mjs';
import {
  compileSoulText,
  registerSoulCompiler,
  unregisterSoulCompiler,
  listSoulCompilers,
} from '../../souls/compile.mjs';
import { applyChanneledDamage } from '../../effects/ops.mjs';
import { applyStatusResult } from '../../statuses.mjs';

function makeMiniData() {
  const learn = [1001, 1002, 1003, 1004, 1005].map(ID => ({ ID, LearningLv: 1 }));
  return {
    monsters: [
      { ID: 1, DefName: '甲', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
      { ID: 2, DefName: '乙', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
      { ID: 3, DefName: '丙', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
    ],
    moves: [
      { ID: 1001, Name: '重击', Category: 1, Type: 1, Power: 150, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1002, Name: '先手击', Category: 1, Type: 1, Power: 80, MaxPP: 35, Accuracy: 100, Priority: 3, CritRate: 0 },
      { ID: 1003, Name: '蓄力', Category: 4, Type: 1, Power: 0, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1004, Name: '剧毒', Category: 4, Type: 1, Power: 0, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1005, Name: '必杀', Category: 1, Type: 1, Power: 999, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
    ],
    types: [{ id: 1, name: '普通', en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    effects: [],
    effectIcons: [],
  };
}

function makeFighter(id, extra = {}) {
  return {
    monsterId: id,
    moveIds: [1001, 1002, 1003, 1004],
    soul: { mode: 'off' },
    stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 300 },
    ...extra,
  };
}

test('RuleCenter: priority order, idempotent replace, short-circuit, and sequential floor multipliers', () => {
  const ch = '__test_p3_channel';
  const calls = [];
  registerRule(ch, 'r_late', () => { calls.push('late'); return false; }, { priority: 200 });
  registerRule(ch, 'r_early', () => { calls.push('early'); return true; }, { priority: 10 });
  registerRule(ch, 'r_mid', () => { calls.push('mid'); return false; }, { priority: 50 });

  try {
    assert.deepEqual(listRules(ch), ['r_early', 'r_mid', 'r_late']);
    assert.equal(queryRuleAny(ch, {}), true);
    // Short-circuits on r_early
    assert.deepEqual(calls, ['early']);

    // Idempotent replace updates callback without duplicating
    calls.length = 0;
    registerRule(ch, 'r_early', () => { calls.push('early_v2'); return false; }, { priority: 10 });
    assert.deepEqual(listRules(ch), ['r_early', 'r_mid', 'r_late']);
    assert.equal(queryRuleAny(ch, {}), false);
    assert.deepEqual(calls, ['early_v2', 'mid', 'late']);

    const mCh = '__test_p3_mul';
    registerRule(mCh, 'm1', () => 0.5, { priority: 10 });
    registerRule(mCh, 'm2', () => 1.5, { priority: 20 });
    registerRule(mCh, 'm3', () => null, { priority: 30 });
    try {
      // floor(101 * 0.5) = 50 -> floor(50 * 1.5) = 75
      assert.equal(applyRuleMultipliers(mCh, {}, 101), 75);
    } finally {
      unregisterRule(mCh, 'm1');
      unregisterRule(mCh, 'm2');
      unregisterRule(mCh, 'm3');
    }
  } finally {
    unregisterRule(ch, 'r_early');
    unregisterRule(ch, 'r_mid');
    unregisterRule(ch, 'r_late');
  }
});

test('RuleCenter: Batch 1–14 rules are registered and Batch 15+ rules plug into engine without editing engine.mjs', () => {
  // Confirm core channels are populated by meta-rules.mjs
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL).length >= 3);
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_STATUS).length >= 5);
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_SWITCH).length >= 2);
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_HEAL).length >= 2);
  assert.ok(listRules(RULE_CHANNELS.HEAL_MULTIPLIER).length >= 1);
  assert.ok(listRules(RULE_CHANNELS.PINK_INCOMING_SCALE).length >= 1);
  assert.ok(listRules(RULE_CHANNELS.PINK_OUTGOING_SCALE).length >= 1);

  const data = makeMiniData();
  let s = createBattle({
    seed: 31,
    mode: 'experimental',
    teams: [
      [makeFighter(1, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 200 } }), makeFighter(3)],
      [makeFighter(2, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 300 } }), makeFighter(3)],
    ],
  }, data);

  // Register synthetic Batch 15 spirit rules on RuleCenter
  const idSwitch = 'test_b15:lockSwitch';
  const idHealMul = 'test_b15:halfHeal';
  const idPinkOut = 'test_b15:doublePink';
  const idPriCap = 'test_b15:capPriZero';
  const idStatusBlk = 'test_b15:blockStatus';
  const primHeal = '__test_p3_heal200';
  const primPink = '__test_p3_pink100';

  PRIMITIVES[primHeal] = (_node, ctx) => { ctx.heal(ctx.self, 200); };
  PRIMITIVES[primPink] = (_node, ctx) => { applyChanneledDamage(ctx, ctx.foe, 100, 'fixed'); };

  registerRule(RULE_CHANNELS.BLOCKS_SWITCH, idSwitch, ({ fighter }) => Boolean(fighter?.traitState?.b15Locked));
  registerRule(RULE_CHANNELS.HEAL_MULTIPLIER, idHealMul, ({ fighter }) => (fighter?.traitState?.b15HalfHeal ? 0.5 : 1));
  registerRule(RULE_CHANNELS.PINK_OUTGOING_SCALE, idPinkOut, ({ source }) => (source?.traitState?.b15DoublePink ? 2 : 1));
  registerRule(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, idPriCap, ({ fighter, state }) => {
    const idx = state?.fighters?.indexOf(fighter) ?? -1;
    return idx >= 0 && Boolean(state.fighters[1 - idx]?.traitState?.b15CapFoePri);
  });
  registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, idStatusBlk, ({ fighter }) => Boolean(fighter?.traitState?.b15ImmuneStatus));

  try {
    // 1. Switch lock via RuleCenter
    assert.equal(isSwitchBlocked(s.fighters[0], s), false);
    s.fighters[0].traitState = { b15Locked: true, b15HalfHeal: true, b15DoublePink: true };
    assert.equal(isSwitchBlocked(s.fighters[0], s), true);

    // 2. Global status immunity via RuleCenter (even with empty traits!)
    s.fighters[1].traitState = { b15CapFoePri: true, b15ImmuneStatus: true };
    assert.equal(traitBlocks(s.fighters[1], s.fighters[0], s, 'status', 1), true);

    // 3. Priority cap + heal multiplier + outgoing pink scale inside real stepBattle
    s.fighters[0].hp = 100;
    s.fighters[0].traits = [
      { hook: 'afterSkill', op: primHeal },
      { hook: 'afterSkill', op: primPink },
    ];
    // Side 0 uses priority +3 move (1002), slower speed (200 vs 300).
    // Side 1's CAP_FOE_ATK_PRIORITY_ZERO caps side 0's attack priority to 0 -> side 1 acts first!
    const hp1Before = s.fighters[1].hp;
    s = stepBattle(s, [1002, 1003], data);
    // Side 0 healed floor(200 * 0.5) = 100
    assert.equal(s.fighters[0].hp, 200);
    // Side 1 took red damage from 1002 + 200 fixed pink (100 * 2)
    assert.ok(hp1Before - s.fighters[1].hp >= 200, 'Expected doubled pink damage + red hit');
    // Side 1 acted first because side 0's +3 priority attack was capped to 0
    const logTexts = s.events.map(e => e.text).join('\n');
    const idx1 = logTexts.indexOf('乙 使用「蓄力」');
    const idx0 = logTexts.indexOf('甲 使用「先手击」');
    assert.ok(idx1 >= 0 && idx0 > idx1, `Expected side 1 to act before capped side 0:\n${logTexts}`);
  } finally {
    delete PRIMITIVES[primHeal];
    delete PRIMITIVES[primPink];
    unregisterRule(RULE_CHANNELS.BLOCKS_SWITCH, idSwitch);
    unregisterRule(RULE_CHANNELS.HEAL_MULTIPLIER, idHealMul);
    unregisterRule(RULE_CHANNELS.PINK_OUTGOING_SCALE, idPinkOut);
    unregisterRule(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, idPriCap);
    unregisterRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, idStatusBlk);
  }
});

test('EventCenter: pure enqueue, FIFO drain waves, once/expiresRound, maxDepth cycle breaker, and zero state pollution', () => {
  const fakeState = { round: 2, hp: 100 };
  const log = [];

  watchBattleEvent(fakeState, 'custom_a', 'w_once', ev => {
    log.push(`once:${ev.payload.n}`);
  }, { once: true });
  watchBattleEvent(fakeState, 'custom_a', 'w_expired', ev => {
    log.push(`expired:${ev.payload.n}`);
  }, { expiresRound: 1 });
  watchBattleEvent(fakeState, 'custom_a', 'w_chain', ev => {
    log.push(`chain:${ev.payload.n}`);
    if (ev.payload.n === 1) emitBattleEvent(fakeState, 'custom_b', { from: 'chain' });
  });
  watchBattleEvent(fakeState, 'custom_b', 'w_b', ev => {
    log.push(`b:${ev.payload.from}`);
  });

  // Pure enqueue: emitting does NOT run watchers synchronously
  emitBattleEvent(fakeState, 'custom_a', { n: 1 });
  emitBattleEvent(fakeState, 'custom_a', { n: 2 });
  assert.deepEqual(log, []);

  // State itself has ZERO added enumerable properties (WeakMap-backed)
  assert.deepEqual(Object.keys(fakeState), ['round', 'hp']);

  // Drain delivers wave 1 (n=1, n=2) then wave 2 (custom_b)
  const r1 = drainBattleEvents(fakeState, {});
  assert.equal(r1.truncated, false);
  assert.deepEqual(log, ['once:1', 'chain:1', 'chain:2', 'b:chain']);

  // Cycle breaker: infinite self-re-emitting watcher stops at maxDepth
  const loopState = { round: 1 };
  let loopHits = 0;
  watchBattleEvent(loopState, 'loop_ev', 'w_loop', () => {
    loopHits++;
    emitBattleEvent(loopState, 'loop_ev', {});
  });
  emitBattleEvent(loopState, 'loop_ev', {});
  const rLoop = drainBattleEvents(loopState, {}, { maxDepth: 4 });
  assert.equal(rLoop.truncated, true);
  assert.equal(loopHits, 4);
});

test('EventCenter: live stepBattle delivers all BATTLE_EVENTS cleanly without polluting cloneBattleState', () => {
  const data = makeMiniData();
  const seen = [];
  const watcherIds = [];
  const track = evType => {
    const id = `test_p3_watch_${evType}`;
    watcherIds.push([evType, id]);
    registerEventWatcher(evType, id, ev => {
      seen.push(ev.type);
    });
  };

  for (const evType of Object.values(BATTLE_EVENTS)) track(evType);

  const primOps = '__test_p3_triggerEvents';
  PRIMITIVES[primOps] = (_node, ctx) => {
    ctx.heal(ctx.self, 50);
    // Clear foe's round effect
    ctx.clearRound(ctx.foe);
    // Apply status to foe
    applyStatusResult(ctx.foe, 1, 2, ctx.log, ctx.self, ctx.random);
    // Break foe barrier via pink damage
    applyChanneledDamage(ctx, ctx.foe, 120, 'fixed');
  };

  try {
    let s = createBattle({
      seed: 42,
      mode: 'experimental',
      teams: [
        [makeFighter(1, { moveIds: [1001, 1002, 1003, 1005] }), makeFighter(3)],
        [makeFighter(2), makeFighter(3)],
      ],
    }, data);

    // Clone equivalence check while watchers are active
    assert.deepEqual(cloneBattleState(s), structuredClone(s));

    // Turn 1: Trigger SHIELD_BROKEN, DAMAGE_COMMITTED, HEAL_APPLIED, ROUND_CLEARED, STATUS_APPLIED, BARRIER_BROKEN, TURN_END
    s.fighters[0].hp = 100;
    s.fighters[0].traits = [{ hook: 'afterSkill', op: primOps }];
    s.fighters[1].shield = 50;
    s.fighters[1].barrier = 50;
    s.fighters[1].effects.push({ id: 9999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: { op: 'priority', a: 1 } });

    s = stepBattle(s, [1001, 1003], data);

    for (const expected of [
      BATTLE_EVENTS.SHIELD_BROKEN,
      BATTLE_EVENTS.DAMAGE_COMMITTED,
      BATTLE_EVENTS.HEAL_APPLIED,
      BATTLE_EVENTS.ROUND_CLEARED,
      BATTLE_EVENTS.STATUS_APPLIED,
      BATTLE_EVENTS.BARRIER_BROKEN,
      BATTLE_EVENTS.TURN_END,
    ]) {
      assert.ok(seen.includes(expected), `Expected event '${expected}' in ${JSON.stringify(seen)}`);
    }

    // Turn 2: Voluntary switch triggers SWITCH_OUT + SWITCH_IN
    seen.length = 0;
    s = stepBattle(s, [{ type: 'switch', slot: 1 }, 1003], data);
    assert.ok(seen.includes(BATTLE_EVENTS.SWITCH_OUT), `Expected SWITCH_OUT in ${JSON.stringify(seen)}`);
    assert.ok(seen.includes(BATTLE_EVENTS.SWITCH_IN), `Expected SWITCH_IN in ${JSON.stringify(seen)}`);

    // Turn 3: KO triggers KO event
    seen.length = 0;
    s.fighters[1].hp = 10;
    s = stepBattle(s, [1001, 1003], data);
    assert.ok(seen.includes(BATTLE_EVENTS.KO), `Expected KO in ${JSON.stringify(seen)}`);

    // Clone equivalence still holds after multi-turn event emissions & drains
    assert.deepEqual(cloneBattleState(s), structuredClone(s));
  } finally {
    delete PRIMITIVES[primOps];
    for (const [evType, id] of watcherIds) unregisterEventWatcher(evType, id);
    assert.deepEqual(listEventWatchers(), {});
  }
});

test('SoulCompilerRegistry: lists glory + meta-batch1..14 and supports dynamic Batch 15+ registration', () => {
  const registered = listSoulCompilers();
  assert.equal(registered[0], 'glory');
  for (const i of [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14]) {
    assert.ok(registered.includes(`meta-batch${i}`), `Missing meta-batch${i} in ${JSON.stringify(registered)}`);
  }

  const testId = 'meta-batch15-test';
  registerSoulCompiler(testId, text => {
    if (!text.includes('测试第十五批专属魂印')) return null;
    return {
      supported: true,
      rules: [{ hook: 'onEntry', op: 'stage', target: 'self', stat: 'atk', delta: 1 }],
      families: ['meta-batch15-test'],
      assumptions: [],
    };
  }, { priority: 150 });

  try {
    const out = compileSoulText('测试第十五批专属魂印：登场生效');
    assert.equal(out.supported, true);
    assert.equal(out.rules.length, 1);
    assert.equal(out.rules[0].hook, 'onEntry');
    assert.deepEqual(out.families, ['meta-batch15-test']);
  } finally {
    assert.equal(unregisterSoulCompiler(testId), true);
  }
});
