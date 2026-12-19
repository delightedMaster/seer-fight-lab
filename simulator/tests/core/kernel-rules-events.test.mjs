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
  previewTurnOrder,
  procBarrierBreakAuras,
  takeMustCrit,
} from '../../engine.mjs';
import { runAttackDamagePipeline } from '../../damage-pipeline.mjs';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { setXieyanForm } from '../../spirits/4554-xieyan.mjs';
import { PRIMITIVES, traitBlocks } from '../../traits/index.mjs';
import { applyOutgoingAmp, applyTypedSoulDamage } from '../../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../../effects/spec-op-handlers.mjs';
import { grantTeamStatusImmune } from '../../effects/meta-batch1.mjs';
import { applyXinghuangBlessingHeal } from '../../spirits/3291-xinghuang.mjs';
import { applyStatus } from '../../statuses.mjs';
import { tickShentuTypeDecay } from '../../kernel/type-pipeline.mjs';
import {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  queryRuleAny,
  chainRuleNumber,
  applyRuleMultipliers,
  applyRuleDamageCaps,
  listRules,
  effectiveMaxHpOf,
  BATTLE_EVENTS,
  registerEventWatcher,
  unregisterEventWatcher,
  watchBattleEvent,
  emitBattleEvent,
  drainBattleEvents,
  listEventWatchers,
  SPEC_OP_PHASES,
  registerSpecOp,
  unregisterSpecOp,
  hasSpecOp,
  runRegisteredSpecOp,
  runRegisteredSpecOpsForPhase,
  listSpecOps,
  listOnLeaveHandlers,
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
  // Confirm core channels are populated by self-registered Batch 1–14 modules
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
  const watchersBefore = listEventWatchers();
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
    assert.deepEqual(listEventWatchers(), watchersBefore);
  }
});

test('SoulCompilerRegistry: lists glory + meta-batch12/14 + spirit plugins and supports dynamic Batch 15+ registration', () => {
  const registered = listSoulCompilers();
  assert.equal(registered[0], 'glory');
  for (const i of [12, 14]) {
    assert.ok(registered.includes(`meta-batch${i}`), `Missing meta-batch${i} in ${JSON.stringify(registered)}`);
  }
  for (const id of [4258, 4444, 4468, 4644, 4921]) {
    assert.ok(registered.includes(`spirit:${id}:soul`), `Missing spirit:${id}:soul in ${JSON.stringify(registered)}`);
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

test('Priority & RuleCenter regressions: IGNORE_FOE_PRIORITY (SE #2142), previewTurnOrder delayed auras, Wuwei fifth transform, Xieyan same-form', () => {
  const realData = loadData({ dataRoot: defaultDataRoot() });

  // 1. IGNORE_FOE_PRIORITY channel is populated and SE #2142 zeroes foe positive priority including soul +1
  assert.ok(listRules(RULE_CHANNELS.IGNORE_FOE_PRIORITY).includes('spirit:4911:rule:ignoreFoePriority'));
  {
    const guangtang = {
      monsterId: 3577,
      moveIds: [31844, 26031, 26032, 31846, 31847],
      soul: { mode: 'model', id: 'effectIcon:881' },
      stats: { hp: 900, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 400 },
    };
    const aiou = {
      monsterId: 4911,
      moveIds: [38417, 29369, 29370, 38418, 38419],
      soul: { mode: 'model', id: 'effectIcon:2097' },
      stats: { hp: 1000, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 520 },
    };
    const s = createBattle({ seed: 71, mode: 'experimental', fighters: [guangtang, aiou] }, realData);
    // 31844 璨星断刃 (base +3 + soul +1 = +4) vs 38418 歼世灭尽的隆冬 (SE #2142 zeroes foe positive priority -> 0)
    const ord = previewTurnOrder(s, [31844, 38418], realData);
    assert.equal(ord.priorities[0], 0, 'SE #2142 must zero foe total positive priority (including soul +1)');
    assert.equal(ord.first, 1, 'Faster 4911 using 38418 must act before 3577 using 31844');
  }

  // 2. previewTurnOrder activates delayed next-round auras (e.g. 843 +2 priority)
  {
    const data = makeMiniData();
    const s = createBattle({
      seed: 72,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 200 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 400 } }),
      ],
    }, data);
    s.fighters[0].effects.push({ id: 843, kind: 'turn', turns: 2, delay: true, bind: 'self', spec: { op: 'priority', a: 2 } });
    const ord = previewTurnOrder(s, [1001, 1001], data);
    assert.equal(ord.priorities[0], 2, 'previewTurnOrder must activate delayed 843 priority aura');
    assert.equal(ord.first, 0);
  }

  // 3. previewTurnOrder activates delayed 694 forceFirst aura
  {
    const data = makeMiniData();
    const s = createBattle({
      seed: 73,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 200 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 400 } }),
      ],
    }, data);
    s.fighters[0].effects.push({ id: 694, kind: 'turn', turns: 2, delay: true, bind: 'self', spec: { op: 'forceFirst', tier: 4 } });
    const ord = previewTurnOrder(s, [1001, 1002], data);
    assert.ok(ord.priorities[0] >= 1000, 'previewTurnOrder must activate delayed 694 forceFirst aura');
    assert.equal(ord.first, 0);
  }

  // 4. 4554 圣谕邪魇 setXieyanForm does NOT grant xy:nextAtk when already in the target form
  {
    const fake = { name: '圣谕邪魇', traitState: { 'xy:form': { k: 'state', a: 1, v: 'shengyu' } } };
    assert.equal(setXieyanForm(fake, 'shengyu'), false);
    assert.equal(fake.traitState['xy:nextAtk'], undefined);
    assert.equal(setXieyanForm(fake, 'xieyan'), true);
    assert.equal(fake.traitState['xy:nextAtk']?.a, 1);
  }
});

test('T1 migration: SpecOpRegistry, self-registered compilers/rules/onLeave, and SE #1647/#1885 DamageResult barrier vs immunity', () => {
  // 1. Self-registered soul compilers preserve exact remaining legacy deterministic priority order, followed by spirit plugins
  const compilers = listSoulCompilers();
  assert.deepEqual(compilers.slice(0, 3), [
    'glory',
    'meta-batch12', 'meta-batch14',
  ]);
  assert.ok(compilers.includes('spirit:3788:soul'));
  assert.ok(compilers.includes('spirit:4762:soul'));
  for (const id of [4258, 4444, 4468, 4644, 4921]) {
    assert.ok(compilers.includes(`spirit:${id}:soul`), `Missing spirit:${id}:soul compiler`);
  }

  // 2. Self-registered onLeave handlers include migrated spirit:4500:onLeave and b14:mhwtOnLeave
  const leaveIds = listOnLeaveHandlers();
  assert.ok(leaveIds.includes('spirit:4500:onLeave'));
  assert.ok(leaveIds.includes('b14:mhwtOnLeave'));

  // 3. SpecOpRegistry populates built-in Batch 10A-13 ops & supports zero-engine-edit Batch 15+ phase hooks
  assert.ok(hasSpecOp('puniFoeAtkPercent', SPEC_OP_PHASES.FOE_ATTACK_PRE));
  assert.ok(hasSpecOp('endTurnDrainThird', SPEC_OP_PHASES.TURN_END));
  assert.ok(hasSpecOp('onFoeAttackInflictStatus', SPEC_OP_PHASES.FOE_ATTACK));
  assert.ok(hasSpecOp('haoYuEatMoon', SPEC_OP_PHASES.RUN_SPEC));
  assert.equal(hasSpecOp('puniFoeAtkPercent', SPEC_OP_PHASES.RUN_SPEC), false);
  assert.ok(listSpecOps().length >= 20);

  const syntheticOp = '__test_t1_turnEndSpecOp';
  let firedCount = 0;
  registerSpecOp(syntheticOp, (spec, ctx) => {
    firedCount += spec.inc ?? 1;
    ctx?.log?.('synthetic specOp fired');
  }, { phases: [SPEC_OP_PHASES.TURN_END] });
  try {
    const data = makeMiniData();
    const s = createBattle({ seed: 81, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s.fighters[0].effects.push({ id: 99001, kind: 'turn', turns: 2, bind: 'self', spec: { op: syntheticOp, inc: 3 } });
    const next = stepBattle(s, [1003, 1003], data);
    assert.equal(firedCount, 3, 'synthetic TURN_END spec.op must dispatch inside stepBattle');
    assert.ok(next.events.some(e => e.text === 'synthetic specOp fired'));
    assert.equal(runRegisteredSpecOpsForPhase(null, SPEC_OP_PHASES.TURN_END, {}), 0);
    assert.equal(runRegisteredSpecOp({ op: '__nonexistent__' }, {}), false);
  } finally {
    unregisterSpecOp(syntheticOp);
  }

  // 4. SE #1647 (drainOrTrue) & SE #1885: barrier absorption must NOT trigger percent-damage immunity fallback,
  //    while real percent-damage immunity (immunePink) MUST trigger it.
  const realData = loadData({ dataRoot: defaultDataRoot() });
  const se1647Move = realData.moves.find(m => m.ID === 29048); // 崩解·万念劫灰 (SE 1647)
  const se1885Move = realData.moves.find(m => m.ID === 38538); // 雷·神天明闪 (SE 1885)
  assert.ok(se1647Move && se1885Move);

  const moves4762 = [37912, 29047, 29048, 37913, 37914];
  const moves4648 = [37383, 28738, 10020, 37387, 37381];
  const moves4946 = [38536, 29455, 29456, 38537, 38538];

  // 4a. SE #1647 with opponent barrier=600 -> absorbed by barrier, NO extra 300 true damage
  {
    const f0 = {
      monsterId: 4762, moveIds: moves4762, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 4648, moveIds: moves4648, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200 },
    };
    let s = createBattle({ seed: 82, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[0].effects.push({
      id: 1647, kind: 'turn', turns: 3, bind: 'self',
      spec: { op: 'customSkillAura', kind: 'drainOrTrue', frac: 3, thresh: 2, trueDmg: 300 },
    });
    s.fighters[1].barrier = 600;
    s = stepBattle(s, [29048, 28738], realData);
    assert.equal(
      s.events.some(e => /免疫百分比伤害，额外受到/.test(e.text)),
      false,
      'SE #1647 must NOT treat barrier absorption as percent-damage immunity',
    );
    assert.ok(s.fighters[1].barrier < 600, 'barrier should absorb the percent drain');
  }

  // 4b. SE #1647 with opponent immunePink -> truly immune, MUST trigger extra 300 true damage
  {
    const f0 = {
      monsterId: 4762, moveIds: moves4762, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 4648, moveIds: moves4648, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200 },
    };
    let s = createBattle({ seed: 83, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[0].effects.push({
      id: 1647, kind: 'turn', turns: 3, bind: 'self',
      spec: { op: 'customSkillAura', kind: 'drainOrTrue', frac: 3, thresh: 2, trueDmg: 300 },
    });
    s.fighters[1].effects.push({ id: 99002, kind: 'turn', turns: 2, bind: 'self', spec: { op: 'immunePink' } });
    s = stepBattle(s, [29048, 28738], realData);
    assert.equal(
      s.events.some(e => /免疫百分比伤害，额外受到 300 点真实伤害/.test(e.text)),
      true,
      'SE #1647 MUST trigger extra true damage when opponent is truly immune to percent damage',
    );
  }

  // 4c. SE #1885 (38538 雷·神天明闪) with barrier=600 -> absorbed, MUST NOT inflict fallback status
  {
    const f0 = {
      monsterId: 4946, moveIds: moves4946, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 100, def: 300, spAtk: 100, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 4648, moveIds: moves4648, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 100, def: 500, spAtk: 100, spDef: 500, spd: 200 },
    };
    let s = createBattle({ seed: 84, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[1].barrier = 600;
    s = stepBattle(s, [38538, 28738], realData);
    assert.equal(
      (s.fighters[1].statuses || []).length,
      0,
      'SE #1885 must NOT inflict fallback status when percent drain was absorbed by barrier',
    );
  }

  // 4d. SE #1885 with opponent immunePink (origin: 'trait' so SE #760 turn-clear doesn't strip it) -> MUST inflict fallback 瘫痪 (id=17)
  {
    const f0 = {
      monsterId: 4946, moveIds: moves4946, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 100, def: 300, spAtk: 100, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 4648, moveIds: moves4648, soul: { mode: 'off' },
      stats: { hp: 1000, atk: 100, def: 500, spAtk: 100, spDef: 500, spd: 200 },
    };
    let s = createBattle({ seed: 85, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[1].effects.push({ id: 99002, kind: 'turn', turns: 2, bind: 'self', origin: 'trait', spec: { op: 'immunePink' } });
    s = stepBattle(s, [38538, 28738], realData);
    assert.ok(
      (s.fighters[1].statuses || []).some(st => st.id === 17),
      'SE #1885 MUST inflict fallback 瘫痪 (id=17) when opponent is truly immune to percent damage',
    );
  }
});

test('Live-capture priority Round 2 regressions: 4500 1994/红鳞, 4358 免弱, 4599 离场清2108, 3311 神途还原', () => {
  const realData = loadData(defaultDataRoot());

  // 7a. 4500 SE #1994 (玲·沧吟星海) binds priorityBlock/switchBlock to caster (actsOn: 'foe'),
  // so it blocks foe priority & switch while active, and clears when foe clears 4500's round effects.
  {
    const f0 = {
      monsterId: 4500, moveIds: [28327, 36633, 36635, 28326, 28328], soul: { mode: 'model', id: 'effectIcon:1724' },
      stats: { hp: 1100, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 300 },
    };
    const f1 = {
      monsterId: 3711, moveIds: [38317, 26358, 29299, 38318, 32519], soul: { mode: 'off' },
      stats: { hp: 1000, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 500 },
    };
    let s = createBattle({ seed: 91, mode: 'experimental', teams: [[f0], [f1, { ...f1, monsterId: 3577, moveIds: [31844, 26032, 31845, 31846, 31847] }]] }, realData);
    // Give 4500 white scale (n=8, l=3) and use 28327 玲·沧吟星海
    s.fighters[0].traitState['wuxin:scales'] = { k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 8 };
    s = stepBattle(s, [28327, 29299], realData);
    assert.ok(
      s.fighters[0].effects.some(e => e.id === 1994 && e.spec?.op === 'priorityBlock' && e.spec?.actsOn === 'foe'),
      '1994 priorityBlock must be caster-bound on 4500 with actsOn: foe',
    );
    assert.equal(
      s.fighters[1].effects.some(e => e.id === 1994 && e.spec?.op === 'priorityBlock'),
      false,
      '1994 priorityBlock must NOT be stored on target',
    );
    // Next turn preview: 3711's +3 move (38317 万籁悦性) is zeroed to 0 by 4500's 1994, so 4500's +3 (36633) wins!
    const pre = previewTurnOrder(s, [36633, 38317], realData);
    assert.equal(pre.first, 0, '4500 +3 must beat 3711 whose +3 is blocked by 1994 priorityBlock');
    // Activate delayed 1994 and verify switchBlock also blocks 3711 voluntary switch
    for (const e of s.fighters[0].effects) if (e.delay) delete e.delay;
    assert.equal(isSwitchBlocked(s.fighters[1], s), true, '1994 caster-bound switchBlock must block foe switch');
    // Clearing 4500's round effects removes 1994 so 3711 regains +3 priority
    s.fighters[0].effects = s.fighters[0].effects.filter(e => e.id !== 1994);
    const preAfter = previewTurnOrder(s, [36633, 38317], realData);
    assert.equal(preAfter.first, 1, 'faster 3711 regains +3 priority once 4500 loses 1994');
  }

  // 7b. 4500 红色龙鳞 pops at turn end and clears 3586's 619 (-2 priority) added during that same turn
  {
    const f0 = {
      monsterId: 4500, moveIds: [28327, 36633, 36635, 28326, 28328], soul: { mode: 'model', id: 'effectIcon:1724' },
      stats: { hp: 1100, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 400 },
    };
    const f1 = {
      monsterId: 3586, moveIds: [38119, 26056, 26057, 31894, 31897], soul: { mode: 'off' },
      stats: { hp: 1100, atk: 500, def: 350, spAtk: 200, spDef: 350, spd: 500 },
    };
    let s = createBattle({ seed: 92, mode: 'experimental', fighters: [f0, f1] }, realData);
    // 3586 acts first with 38119 虐饕伏苍斩 (grants 619 -2 priority) into 4500's red scale
    s = stepBattle(s, [28327, 38119], realData);
    assert.equal(
      (s.fighters[0].traitState?.['wuxin:scales']?.n ?? 0) & 1,
      0,
      '4500 red scale must disappear at turn end after blocking damage',
    );
    assert.equal(
      s.fighters[1].effects.some(e => e.id === 619),
      false,
      '4500 red scale turn-end pop must clear 3586 619 (-2 priority) from the same turn',
    );
  }

  // 7c. 4358 杰特洛 (1905) vs passive stat-down-immune foe (5000 圣灵谱尼):
  // per 杰特洛(绊).md S2-1 (Gap Audit L336), passive 免弱 counts as failed trigger -> failCount=3 (clearRound + 1 PP drain)
  {
    const f0 = {
      monsterId: 4358, moveIds: [35809, 27933, 27934, 35813, 38358], soul: { mode: 'model', id: 'effectIcon:1905' },
      stats: { hp: 976, atk: 240, def: 420, spAtk: 360, spDef: 420, spd: 370 },
    };
    const f1 = {
      monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'model', id: 'effectIcon:753' },
      stats: { hp: 1105, atk: 300, def: 280, spAtk: 580, spDef: 470, spd: 490 },
    };
    let s = createBattle({ seed: 93, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[1].effects.push({ id: 9992, kind: 'turn', turns: 3, bind: 'self', spec: {} });
    const ppBefore = s.fighters[1].moves.map(m => m.pp);
    const totalPpBefore = ppBefore.reduce((a, b) => a + b, 0);
    s = stepBattle(s, [{ type: 'item', item: 'hp' }, { type: 'item', item: 'hp' }], realData);
    assert.equal(s.fighters[0].traitState.jieteluoFailCount, 3, '2 stat-down-blocked comparisons + 1 higher stat -> failCount=3');
    assert.equal(s.fighters[1].effects.some(e => e.id === 9992), false, 'foe round effect cleared when failCount === 3');
    const totalPpAfter = s.fighters[1].moves.reduce((a, m) => a + m.pp, 0);
    assert.equal(totalPpAfter, totalPpBefore - 3, 'foe 5 skills drained by 1 each (5000 Life restores 2 skills by +1)');
  }

  // 7d. 4599 灵巢之主·索杰德尔 suojie:2108 (+2 next-attack priority) clears on voluntary switch-out
  {
    const f0 = {
      monsterId: 4599, moveIds: [28583, 37086, 28584, 37087, 37088], soul: { mode: 'model', id: 'effectIcon:1805' },
      stats: { hp: 1050, atk: 200, def: 350, spAtk: 550, spDef: 350, spd: 400 },
    };
    const bench = {
      monsterId: 3577, moveIds: [31844, 26032, 31845, 31846, 31847], soul: { mode: 'off' },
      stats: { hp: 900, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 400 },
    };
    const foe = {
      monsterId: 3788, moveIds: [26542, 32910, 26543, 32911, 32912], soul: { mode: 'off' },
      stats: { hp: 1000, atk: 400, def: 350, spAtk: 400, spDef: 350, spd: 300 },
    };
    let s = createBattle({ seed: 94, mode: 'experimental', teams: [[f0, bench], [foe]] }, realData);
    s.fighters[0].traitState['suojie:2108'] = { k: 'times', a: 1, p: 0, l: 1, b: 0, e: 0, powerAdd: 80, prioAdd: 2 };
    s = stepBattle(s, [{ type: 'switch', slot: 1 }, { type: 'item', item: 'hp' }], realData);
    assert.equal(s.teams[0][0].traitState?.['suojie:2108'], undefined, 'suojie:2108 must clear on switch-out');
  }

  // 7e. 3311 圣光灵神 with type=223, counter:shentu=1, baseType unset: reverts to 65 at turnStart & previewTurnOrder
  {
    const f0 = {
      monsterId: 3577, moveIds: [31844, 26032, 31845, 31846, 31847], soul: { mode: 'off' },
      stats: { hp: 881, atk: 600, def: 300, spAtk: 200, spDef: 300, spd: 400 },
    };
    const f1 = {
      monsterId: 3311, moveIds: [38634, 29507, 29506, 38633, 38635], soul: { mode: 'off' },
      stats: { hp: 1000, atk: 500, def: 350, spAtk: 200, spDef: 350, spd: 500 },
    };
    let s = createBattle({ seed: 95, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[1].type = 223;
    delete s.fighters[1].baseType;
    s.fighters[1].traitState ??= {};
    s.fighters[1].traitState['counter:shentu'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };
    // 3577 uses 31844 (+3), 3311 uses 38634 (+1 + SE 2603): since shentu halves 1->0, 3311 reverts to type 65 so 2603 does NOT zero 3577!
    const pre = previewTurnOrder(s, [31844, 38634], realData);
    assert.equal(pre.first, 0, 'previewTurnOrder must revert 3311 type 223->65 when shentu=1 halves to 0');
    const next = stepBattle(s, [31844, 38634], realData);
    assert.equal(next.fighters[1].type, 65, 'stepBattle must revert 3311 type to 65 when shentu halves to 0');
    assert.equal(next.fighters[0]._roundPriority, 3, '3577 +3 priority must NOT be zeroed by 2603 after 3311 reverts');
  }
});

test('RuleCenter Batch 15 channels: SKILL_DAMAGE_CAP, ON_FOE_SKILL_COMPLETE, and ON_SKILL_FAILED', () => {
  // 1. Unit check for applyRuleDamageCaps (lowest cap wins; respects priority order)
  const capCh = '__test_dmg_cap';
  registerRule(capCh, 'cap_hi', () => ({ cap: 300, label: 'hi' }), { priority: 10 });
  registerRule(capCh, 'cap_lo', () => ({ cap: 180, label: 'lo' }), { priority: 20 });
  try {
    const res = applyRuleDamageCaps(capCh, {}, 500);
    assert.equal(res.amount, 180);
    assert.equal(res.capped, true);
    assert.equal(res.anyCapPresent, true);
    const ignored = applyRuleDamageCaps(capCh, { ignoreDamageCap: true }, 500);
    assert.equal(ignored.amount, 500);
    assert.equal(ignored.capped, false);
    assert.equal(ignored.anyCapPresent, true);
  } finally {
    unregisterRule(capCh, 'cap_hi');
    unregisterRule(capCh, 'cap_lo');
  }

  // 2. Integration check with 4633 (SKILL_DAMAGE_CAP + ON_SKILL_FAILED + ON_FOE_SKILL_COMPLETE)
  const realData = loadData(defaultDataRoot());
  const kl = {
    monsterId: 4633,
    moveIds: [37300, 28700, 28701, 37304, 28702], // 90 + 160 = W=250
    soul: { mode: 'model', id: 'effectIcon:1839' },
    stats: { hp: 1000, atk: 200, def: 300, spAtk: 500, spDef: 300, spd: 400 },
  };
  const foe = {
    monsterId: 5000,
    moveIds: [31143, 17912, 25678, 25679, 31141],
    soul: { mode: 'off' },
    stats: { hp: 1000, atk: 200, def: 300, spAtk: 900, spDef: 300, spd: 300 },
  };

  // 2a. SKILL_DAMAGE_CAP caps incoming attack damage to W=250 when foe has no stat-down at turnStart
  {
    let s = createBattle({ seed: 101, mode: 'experimental', fighters: [kl, foe] }, realData);
    s = stepBattle(s, [28700, 31141], realData); // 4633 uses 腐魂汲生 (prio+1), 5000 uses 160-power 神灵之触
    assert.ok(s.fighters[0].hp >= 750, `4633 should take <= 250 red dmg (got hp=${s.fighters[0].hp})`);
  }

  // 2b. ON_SKILL_FAILED fires on voided status move (4633 still drains W=250 when 渐溃之心 is blocked by blockStatus)
  {
    let s = createBattle({ seed: 102, mode: 'experimental', fighters: [kl, foe] }, realData);
    s.fighters[0].hp = 500;
    s.fighters[1].effects.push({
      id: 9998, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
      spec: { op: 'blockStatus', chance: 100, actsOn: 'foe' },
    });
    s = stepBattle(s, [28701, { type: 'item', item: 'pp' }], realData);
    assert.equal(s.fighters[0].hp, 750, '4633 must still heal W=250 via ON_SKILL_FAILED when status move is voided');
    assert.equal(s.fighters[1].hp, 750, 'foe must take W=250 fixed drain from voided 4633 action');
  }

  // 2c. ON_FOE_SKILL_COMPLETE fires even when 4633 is controlled; when foe is status-immune, double-state doubles heal (400) & reduces status turns (-2, floor 1)
  {
    let s = createBattle({ seed: 103, mode: 'experimental', fighters: [kl, foe] }, realData);
    s.fighters[0].hp = 400;
    s.fighters[0].stages.spd = -1;
    s.fighters[0].statuses.push({ id: 5, turns: 4 }); // 麻痹 4 turns (control)
    s.fighters[1].effects.push({ id: 48, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: { op: 'immuneStatus' } });
    s = stepBattle(s, [37300, 25679], realData); // 4633 paralyzed, 5000 uses status move
    assert.equal(s.fighters[0].hp, 800, 'double-state fallback heal must restore 400 HP (400 -> 800)');
    // 4 -> -2 (ON_FOE_SKILL_COMPLETE) -> 2 -> -1 (end-of-turn tick) -> 1
    assert.equal(s.fighters[0].statuses[0]?.turns, 1, 'double-state fallback must reduce status turns by 2 before turn-end tick');
  }
});

test('M1 Kernel Channels & Shared Primitives (OFF_FIELD_BLOCKED, STAGE_VIEW, SYS-01..04, SYS-06)', () => {
  // 1. OFF_FIELD_BLOCKED channel & 3291 bench blessing guard
  const offRule = 'test:m1_off_field_block';
  registerRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule, ({ state }) => Boolean(state?._testBlockOffField));
  try {
    const fakeFighter = { monsterId: 5000, name: 'F', hp: 500, maxHp: 1000, effects: [], traitState: { xinghuangBlessing: true } };
    const st = { boss: 0, fighters: [fakeFighter], teams: [[fakeFighter]], sideState: [{ xinghuangBlessing: true }, {}], _testBlockOffField: true };
    assert.equal(isOffFieldTargetBlocked(st), true);
    assert.equal(applyXinghuangBlessingHeal(fakeFighter, st), 0, 'off-field blessing heal must be blocked when OFF_FIELD_BLOCKED is active');
    st._testBlockOffField = false;
    assert.equal(isOffFieldTargetBlocked(st), false);
    assert.equal(applyXinghuangBlessingHeal(fakeFighter, st), 125, 'blessing heal restores floor(1000/8)=125 when unblocked');
  } finally {
    unregisterRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule);
  }

  // 2. STAGE_VIEW channel integrates with actingSpeed / previewTurnOrder
  const realData = loadData(defaultDataRoot());
  const svRule = 'test:m1_stage_view';
  registerRule(RULE_CHANNELS.STAGE_VIEW, svRule, (view) => {
    if (view.viewer?.traitState?.m1TestIgnore) view.ignoreFoeUp = true;
  });
  try {
    const f0 = { monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'off' }, stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 300 } };
    const f1 = { monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'off' }, stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 250 } };
    const s = createBattle({ seed: 201, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[1].stages.spd = 6; // boosted speed 250 * 4 = 1000 > 300
    assert.equal(previewTurnOrder(s, [31141, 31141], realData).first, 1);
    s.fighters[0].traitState = { ...(s.fighters[0].traitState || {}), m1TestIgnore: true };
    assert.equal(previewTurnOrder(s, [31141, 31141], realData).first, 0, 'STAGE_VIEW ignoreFoeUp must let base-faster side 0 move first');
  } finally {
    unregisterRule(RULE_CHANNELS.STAGE_VIEW, svRule);
  }

  // 3. SYS-04: applyOutgoingAmp rejects boolean 3rd arg and routes {extra: true} to ampExtraMuls
  const ampCtx = { outgoingMul: 1, ampAddPct: 0, ampExtraMuls: [] };
  assert.throws(() => applyOutgoingAmp(ampCtx, 50, true), TypeError);
  assert.throws(() => applyOutgoingAmp(ampCtx, 50, false), TypeError);
  applyOutgoingAmp(ampCtx, 50, { extra: true });
  assert.deepEqual(ampCtx.ampExtraMuls, [1.5]);
  assert.equal(ampCtx.ampAddPct, 0);

  // 4. SYS-03: applyTypedSoulDamage routes through 'attribute' channel (not 'percent')
  let capturedChannel = null;
  let capturedMoveType = null;
  const typedCtx = {
    self: { name: 'Attacker', hp: 500, maxHp: 500, type: 1 },
    data: realData,
    damage: (_t, amt, opts) => { capturedChannel = opts?.channel; capturedMoveType = opts?.moveType; return amt; },
  };
  applyTypedSoulDamage(typedCtx, { name: 'Target', hp: 500, maxHp: 500, type: 1 }, 200, 1);
  assert.equal(capturedChannel, 'attribute');
  assert.equal(capturedMoveType, 1);

  // 5. SYS-03: SE#855 reflects as trueDamage even when taking lethal hit
  {
    let s = createBattle({
      seed: 202, mode: 'experimental',
      fighters: [
        { monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'off' }, stats: { hp: 5000, atk: 300, def: 300, spAtk: 3000, spDef: 300, spd: 200 } },
        { monsterId: 4947, moveIds: [38539, 29457, 29458, 38540, 38541], soul: { mode: 'off' }, stats: { hp: 200, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 400 } },
      ],
    }, realData);
    s = stepBattle(s, [25679, 29457], realData);
    // Keep only SE#855 reflect aura (strip 29457's SE#1475 damage-immune/block) so 31141 delivers a lethal hit.
    s.fighters[1].effects = s.fighters[1].effects.filter(e => e.id === 855);
    s.fighters[1].attackImmuneHits = 0;
    s.fighters[1].attackImmuneTurns = 0;
    s = stepBattle(s, [31143, { type: 'item', item: 'pp' }], realData);
    assert.equal(s.fighters[1].hp, 0, 'defender dies to lethal hit');
    assert.ok(s.fighters[0].hp < 5000, 'attacker must still take reflected trueDamage on lethal hit');
    assert.ok(s.events.some(e => e.text.includes('反射真实伤害')), 'SE#855 must log trueDamage reflection');
  }

  // 6. SYS-01: SE#2093 fires on casting turn (no longer dead code) and drains 1/3 maxHp
  {
    let s = createBattle({
      seed: 203, mode: 'experimental',
      fighters: [
        { monsterId: 4942, moveIds: [38522, 38523, 29444, 29445, 38524], soul: { mode: 'off' }, stats: { hp: 1000, atk: 200, def: 300, spAtk: 400, spDef: 300, spd: 400 } },
        { monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'off' }, stats: { hp: 1000, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 200 } },
      ],
    }, realData);
    s.fighters[0].hp = 600;
    s = stepBattle(s, [29445, { type: 'item', item: 'pp' }], realData);
    assert.ok(s.fighters[1].hp < 1000, `SE#2093 must drain on casting turn (foe hp=${s.fighters[1].hp})`);
    assert.ok(s.fighters[0].hp > 600, `SE#2093 must heal caster on casting turn (self hp=${s.fighters[0].hp})`);
  }

  // 7. SYS-06: grantTeamStatusImmune stores in sideState with max semantics and survives switch-out
  {
    const a = { monsterId: 3673, name: 'A', hp: 500, maxHp: 500, effects: [] };
    const b = { monsterId: 4766, name: 'B', hp: 500, maxHp: 500, effects: [] };
    const st = { fighters: [a, b], teams: [[a], [b]], sideState: [{}, {}] };
    grantTeamStatusImmune(null, { state: st, side: 0, log: () => {} }, a, 928, 1);
    assert.equal(st.sideState[0].teamImmuneStatusCharges, 1);
    grantTeamStatusImmune(null, { state: st, side: 0, log: () => {} }, a, 928, 1);
    assert.equal(st.sideState[0].teamImmuneStatusCharges, 1, 'repeated SE#928(1) must not unboundedly stack');
    grantTeamStatusImmune(null, { state: st, side: 0, log: () => {} }, a, 2148, 3);
    assert.equal(st.sideState[0].teamImmuneStatusCharges, 3, 'higher charge count updates via max');
  }
});

test('M2 Kernel Channels & P0 Regressions (STATUS_REWRITE, critDamageZero, pink afterDamage, entry handoffs, 3711/4971/4676/3311/4766)', () => {
  const realData = loadData(defaultDataRoot());

  // 1. RULE_CHANNELS.STATUS_REWRITE: 3407 real-time weak->雷解(32) & foe tab-3->烧伤(3)
  assert.ok(listRules(RULE_CHANNELS.STATUS_REWRITE).includes('b12b:gelaonsiStatusRewrite'));
  {
    const gelaonsi = {
      monsterId: 3407, name: '格劳恩斯', hp: 1000, maxHp: 1000, statuses: [], effects: [],
      traits: [{ op: 'gelaonsiTurnEnd', hook: 'turnEnd' }], traitState: { glJiujie: 1, glBailian: 1 },
    };
    const foe = { monsterId: 5000, name: '谱尼', hp: 1000, maxHp: 1000, statuses: [], effects: [], traits: [], traitState: {} };
    // Self receives weak status 中毒(1, tab=2) -> rewritten immediately to 雷解(32)
    applyStatus(gelaonsi, 1, 2, () => {}, foe, false);
    assert.equal(gelaonsi.statuses[0]?.id, 32, '3407 must rewrite incoming tab=2 status to 雷解(32) in real time');
    // Foe receives tab=3 status 致命诅咒(23) from 3407 -> rewritten immediately to 烧伤(3)
    applyStatus(foe, 23, 2, () => {}, gelaonsi, false);
    assert.equal(foe.statuses[0]?.id, 3, 'foe receiving tab=3 status vs 3407 must rewrite to 烧伤(3) in real time');
  }

  // 2. 4903 S1-3 critDamageZero: incoming crit attack deals 0 red damage
  {
    const mini = makeMiniData();
    let s = createBattle({
      seed: 210, mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 500, def: 100, spAtk: 100, spDef: 100, spd: 500 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 200 } }),
      ],
    }, mini);
    s.fighters[0].mustCritTurns = 2;
    s.fighters[1].effects.push({ id: 490301, kind: 'turn', turns: 2, bind: 'self', origin: 'trait', spec: { op: 'critDamageZero' } });
    s = stepBattle(s, [1001, 1003], mini);
    assert.equal(s.fighters[1].hp, 1000, 'critDamageZero must zero out incoming critical red damage');
  }

  // 3. 3516 S3: afterDamage fires on fixed/percent channels and heals 3516 by shield value
  {
    const mini = makeMiniData();
    mini.moves.find(m => m.ID === 1004).SideEffect = [29];
    mini.moves.find(m => m.ID === 1004).SideEffectArg = [400];
    const s2 = createBattle({
      seed: 212, mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300 } }),
      ],
    }, mini);
    s2.fighters[0].hp = 600;
    s2.fighters[0].shield = 250;
    s2.fighters[0].traits = [{ op: 'laiyinhateAfterDamage', hook: 'afterDamage' }];
    const r2 = stepBattle(s2, [1003, 1004], mini);
    assert.equal(r2.fighters[0].hp, 450, `3516 S3 afterDamage must trigger on >1/3 fixed damage (600-400+250=450, got ${r2.fighters[0].hp})`);
  }

  // 4. 3711 SE#2426: writes foeNoDmgStatusTurns on selfSide & locks 5 layers without halving
  {
    const f0 = { monsterId: 3711, moveIds: [38317, 26358, 29299, 38318, 38319], soul: { mode: 'off' }, stats: { hp: 1000, atk: 200, def: 300, spAtk: 500, spDef: 300, spd: 500 } };
    const f1 = { monsterId: 5000, moveIds: [31143, 17912, 25678, 25679, 31141], soul: { mode: 'off' }, stats: { hp: 1000, atk: 200, def: 300, spAtk: 400, spDef: 300, spd: 200 } };
    let s = createBattle({ seed: 213, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[0].traitState = { ...(s.fighters[0].traitState || {}), 'counter:ningjie': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 5 } };
    s.fighters[1].hp = 10;
    s = stepBattle(s, [38319, 25679], realData); // 38319 王·圣语空心 carries SE#2426 (on KO)
    assert.equal(s.fighters[0].traitState['counter:ningjie']?.n, 5, '5-layer ningjie lock must keep remain=5');
    assert.ok((s.sideState[0]?.foeNoDmgStatusTurns ?? 0) >= 4, 'SE#2426 must write foeNoDmgStatusTurns on selfSide (side 0)');
    assert.equal(s.sideState[1]?.foeNoDmgStatusTurns ?? 0, 0, 'SE#2426 must NOT write foeNoDmgStatusTurns on foeSide');
  }

  // 5. 4676 SE#2212: Power <= 150 inflicts status or zeroes damage pre-damage; Power > 150 passes through
  {
    const mini = makeMiniData();
    const makePair = (moveId) => {
      const s = createBattle({
        seed: 214, mode: 'experimental',
        fighters: [
          makeFighter(1, { moveIds: [1001, 1002, 1003, 1005], stats: { hp: 1000, atk: 500, def: 100, spAtk: 100, spDef: 100, spd: 300 } }),
          makeFighter(2, { stats: { hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 } }),
        ],
      }, mini);
      s.fighters[0].effects.push({ id: 48, kind: 'turn', turns: 2, bind: 'self', spec: { op: 'immuneStatus' } });
      s.fighters[1].effects.push({ id: 2212, kind: 'turn', turns: 2, bind: 'self', spec: { op: 'lowPowerStatusOrBlock', maxPower: 150, statusId: 6 } });
      return stepBattle(s, [moveId, 1003], mini);
    };
    const lowRes = makePair(1001); // Power 150
    assert.equal(lowRes.fighters[1].hp, 1000, 'SE#2212 must block Power<=150 attack to 0 when attacker resists status');
    const highRes = makePair(1005); // Power 999 > 150
    assert.ok(highRes.fighters[1].hp < 1000, 'SE#2212 must NOT block Power>150 attack');
  }

  // 6. 3311 shentuMax survives type decay without erasing historical unlocked tiers
  {
    const f = { monsterId: 3311, name: '圣光灵神', type: 223, traitState: { 'counter:shentu': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 6 } } };
    tickShentuTypeDecay(f, { log: () => {} });
    assert.equal(f.traitState['counter:shentu'].n, 3);
    assert.equal(f.traitState['counter:shentuMax']?.n, 6, 'historical max shentu layers must be preserved across decay');
    tickShentuTypeDecay(f, { log: () => {} });
    assert.equal(f.traitState['counter:shentuMax']?.n, 6);
  }

  // 7. Entry handoffs (SE#2040 switchInStatusTrap, SE#826 pendingNextEntryStatuses, SE#1663 nextSwitchInPpLoss, 3524 huangguLeaveDmg)
  {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 215, mode: 'experimental',
      teams: [
        [makeFighter(1), makeFighter(2)],
        [makeFighter(3)],
      ],
    }, mini);
    s.sideState[0].switchInStatusTrap = { turns: 2, statusId: 3, chance: 100 };
    s.sideState[0].nextSwitchInPpLoss = 5;
    s.sideState[0].huangguLeaveDmg = 180;
    s.pendingNextEntryStatuses = [{ targetSide: 0, statusIds: [1] }];
    const switched = stepBattle(s, [{ type: 'switch', slot: 1 }, 1003], mini);
    const incoming = switched.fighters[0];
    assert.ok(incoming.statuses.some(st => st.id === 3), 'SE#2040 switchInStatusTrap must apply on switch-in');
    assert.ok(incoming.statuses.some(st => st.id === 1), 'SE#826 pendingNextEntryStatuses must apply on switch-in');
    const totalPpLost = incoming.moves.reduce((acc, m) => acc + (35 - m.pp), 0);
    assert.equal(totalPpLost, 5, 'SE#1663 nextSwitchInPpLoss must drain 5 PP on switch-in');
    assert.ok(incoming.hp < 1000, `3524 huangguLeaveDmg must damage switched-in replacement (hp=${incoming.hp})`);
  }
});

test('RuleCenter M4-E channels: chainRuleNumber composition, FLAT_STAT_BONUS, and BLOCKS_KO_EFFECTS dual-query contract', () => {
  // 1. chainRuleNumber composes multiple priority-ordered rules without short-circuiting
  const ch = 'test:chainFactor';
  const idA = 'test_chain:a';
  const idB = 'test_chain:b';
  const idSkip = 'test_chain:skip';
  registerRule(ch, idB, ({ baseFactor }) => baseFactor * 0.5, { priority: 30 });
  registerRule(ch, idSkip, () => undefined, { priority: 25 });
  registerRule(ch, idA, ({ baseFactor }) => Math.max(baseFactor, 2), { priority: 20 });
  try {
    assert.equal(chainRuleNumber(ch, {}, 1), 1); // 1 -> max(1,2)=2 -> 2*0.5=1
    assert.equal(chainRuleNumber(ch, {}, 4), 2); // 4 -> max(4,2)=4 -> 4*0.5=2
  } finally {
    unregisterRule(ch, idA);
    unregisterRule(ch, idSkip);
    unregisterRule(ch, idB);
  }

  // 2. FLAT_STAT_BONUS feeds effectiveMaxHpOf + previewTurnOrder speed tiebreak
  const idStat = 'test_m4e:flatStatBonus';
  registerRule(RULE_CHANNELS.FLAT_STAT_BONUS, idStat, ({ fighter }) => (fighter?.traitState?._testFlatBonus ?? 0));
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 301,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 220 } }),
      ],
    }, mini);
    assert.equal(effectiveMaxHpOf(s.fighters[0]), 1000);
    assert.equal(previewTurnOrder(s, [1001, 1001], mini).first, 1);
    s.fighters[0].traitState = { _testFlatBonus: 40 };
    assert.equal(effectiveMaxHpOf(s.fighters[0]), 1040);
    assert.equal(previewTurnOrder(s, [1001, 1001], mini).first, 0);
  } finally {
    unregisterRule(RULE_CHANNELS.FLAT_STAT_BONUS, idStat);
  }

  // 3. BLOCKS_KO_EFFECTS dual-query contract: attacker curse blocks defender death-KO, never attacker-self KO trigger
  const attacker = { hp: 500, traitState: { bailuoCursePierce: true } };
  const defender = { hp: 0, traitState: {} };
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: defender, attacker, state: { boss: 0 } }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: attacker }), false);
});

test('Wave A kernel primitives: ON_ATTRIBUTE_DAMAGE_TAKEN and STAGE_VIEW accuracy inversion/ignoring', () => {
  // 1. ON_ATTRIBUTE_DAMAGE_TAKEN fires on channel:'attribute' damage, NOT on fixed/percent/trueDamage
  const seen = [];
  const idAttr = 'test_waveA:attrDmg';
  registerRule(RULE_CHANNELS.ON_ATTRIBUTE_DAMAGE_TAKEN, idAttr, ({ fighter, amount }) => {
    seen.push({ id: fighter.monsterId, amount });
    return true;
  });
  const primAttr = '__test_waveA_attr';
  PRIMITIVES[primAttr] = (_node, ctx) => {
    ctx.damage(ctx.foe, 120, { channel: 'attribute', source: ctx.self });
    ctx.damage(ctx.foe, 80, { channel: 'fixed', source: ctx.self });
  };
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 401,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 300 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[0].traits = [{ hook: 'afterSkill', op: primAttr }];
    stepBattle(s, [1003, 1003], mini);
    assert.deepEqual(seen, [{ id: 2, amount: 120 }]);
  } finally {
    delete PRIMITIVES[primAttr];
    unregisterRule(RULE_CHANNELS.ON_ATTRIBUTE_DAMAGE_TAKEN, idAttr);
  }

  // 2. STAGE_VIEW invertSelfDown prevents -6 accuracy from missing a 100-accuracy attack
  const idSv = 'test_waveA:accInvert';
  registerRule(RULE_CHANNELS.STAGE_VIEW, idSv, (view) => {
    if (view.viewer?.traitState?._testInvertAcc) {
      view.invertSelfDown = true;
      return true;
    }
    return false;
  });
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 402,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 300 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[0].stages.accuracy = -6;
    s.fighters[0].traitState = { _testInvertAcc: true };
    const next = stepBattle(s, [1001, 1003], mini);
    assert.ok(next.fighters[1].hp < 1000, 'invertSelfDown on STAGE_VIEW must invert -6 accuracy to +6 (100% hit)');
  } finally {
    unregisterRule(RULE_CHANNELS.STAGE_VIEW, idSv);
  }
});

test('Wave B+ core contracts: execute-after-afterHit, caster status-block isolation, and 0-HP active recovery', () => {
  // 1. Red-damage ON_DAMAGE_EXECUTE_CHECK runs strictly AFTER defender afterHit (2026.11.20 #4)
  const order = [];
  const primAfterHit = '__test_waveBp_afterHit';
  const idExec = 'test_waveBp:execAfterHit';
  PRIMITIVES[primAfterHit] = () => { order.push('defender:afterHit'); };
  registerRule(RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK, idExec, ({ attacker, victim }) => {
    if (attacker.monsterId === 1 && victim.monsterId === 2) order.push('attacker:ON_DAMAGE_EXECUTE_CHECK');
    return false;
  });
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 411,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 300 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[1].traits = [{ hook: 'afterHit', op: primAfterHit }];
    stepBattle(s, [1001, 1003], mini);
    assert.deepEqual(order, ['defender:afterHit', 'attacker:ON_DAMAGE_EXECUTE_CHECK']);
  } finally {
    delete PRIMITIVES[primAfterHit];
    unregisterRule(RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK, idExec);
  }

  // 2. Caster-side _blockAttackDebuffs intercepts before defender immunity: no _statusAttemptedThisRound, no teamImmuneStatusCharges consumed (2026.11.13 #5)
  const idBlockDebuff = 'test_waveBp:blockDebuff';
  const idRecordStatus = 'test_waveBp:recordStatus';
  const primInflict = '__test_waveBp_inflict';
  let statusRecorded = 0;
  registerRule(RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF, idBlockDebuff, ({ attacker }) => attacker.monsterId === 1);
  registerRule(RULE_CHANNELS.ON_STATUS_ATTEMPT_RECORD, idRecordStatus, () => { statusRecorded++; return true; });
  PRIMITIVES[primInflict] = (_node, ctx) => {
    if (!ctx.blocksStatus?.(ctx.foe, 1)) {
      applyStatusResult(ctx.foe, 1, 2, ctx.log, ctx.self, ctx.random);
    }
  };
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 412,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 1000, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 300 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[0].traits = [{ hook: 'afterSkill', op: primInflict }];
    s.sideState[1].teamImmuneStatusCharges = 2;
    const next = stepBattle(s, [1001, 1003], mini);
    assert.equal(next.sideState[1].teamImmuneStatusCharges, 2, 'caster-side status block must not consume defender team immune charges');
    assert.equal(Boolean(next.fighters[1]._statusAttemptedThisRound), false, 'caster-side status block must not mark defender _statusAttemptedThisRound');
    assert.equal(statusRecorded, 0, 'caster-side status block must not trigger ON_STATUS_ATTEMPT_RECORD');
  } finally {
    delete PRIMITIVES[primInflict];
    unregisterRule(RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF, idBlockDebuff);
    unregisterRule(RULE_CHANNELS.ON_STATUS_ATTEMPT_RECORD, idRecordStatus);
  }

  // 3. Pre-death-checkpoint active recovery (SE#927 lowHpHealAndPink with allowZeroHp) saves 0-HP attacker (2026.11.6 #3)
  const primReflectFatal = '__test_waveBp_reflectFatal';
  PRIMITIVES[primReflectFatal] = (_node, ctx) => {
    ctx.damage(ctx.foe, 9999, { channel: 'trueDamage', source: ctx.self });
  };
  try {
    const mini = makeMiniData();
    const s = createBattle({
      seed: 413,
      mode: 'experimental',
      fighters: [
        makeFighter(1, { stats: { hp: 900, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 300 } }),
        makeFighter(2, { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[0].effects.push({
      id: 927, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
      spec: { op: 'customSkillAura', kind: 'lowHpHealAndPink', frac: 3, thresh: 2 },
    });
    s.fighters[1].traits = [{ hook: 'afterHit', op: primReflectFatal }];
    const next = stepBattle(s, [1001, 1003], mini);
    assert.equal(next.fighters[0].hp, 300, 'SE#927 active recovery should revive 0-HP attacker before death checkpoint');
    assert.equal(next.winner ?? null, null, 'revived attacker must not lose battle');
  } finally {
    delete PRIMITIVES[primReflectFatal];
  }
});

test('Wave D kernel contracts: caster-bound barrier break, sideState.mustCritHits, SE#677 timing, post-AMP INCOMING_ATTACK_EXTRA_MUL', () => {
  // 1. L251: procBarrierBreakAuras binds blockAttack on caster with actsOn: 'foe'
  const caster = { name: 'A', hp: 500, effects: [{ id: 1351, kind: 'turn', turns: 2, spec: { op: 'onBarrierBreakBlock', hits: 1 } }] };
  const foe = { name: 'B', hp: 500, effects: [] };
  assert.equal(procBarrierBreakAuras(caster, foe, () => {}), true);
  assert.equal(foe.effects.length, 0, 'must not attach blockAttack onto foe.effects');
  const blk = caster.effects.find(e => e.id === 1351);
  assert.equal(blk?.bind, 'self');
  assert.equal(blk?.spec?.op, 'blockAttack');
  assert.equal(blk?.spec?.actsOn, 'foe');

  // 2. L338: sideState.mustCritHits is consumed across fighter instances (survives switch-out)
  const mini = makeMiniData();
  const sCrit = createBattle({
    seed: 501,
    fighters: [
      makeFighter(1, { stats: { hp: 900, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200 } }),
      makeFighter(2, { stats: { hp: 900, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
    ],
  }, mini);
  sCrit.sideState[0].mustCritHits = 1;
  assert.equal(takeMustCrit(sCrit.fighters[0], sCrit, 0), true);
  assert.equal(sCrit.sideState[0].mustCritHits, 0);
  assert.equal(takeMustCrit(sCrit.fighters[0], sCrit, 0), false);

  // 3. L197: SE#677 (stageOps takeFoeUp) runs in afterAttack, not inflating same-turn attack damage
  const run677 = (with677) => {
    const s = createBattle({
      seed: 502,
      fighters: [
        makeFighter(1, { stats: { hp: 900, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 200 } }),
        makeFighter(2, { stats: { hp: 2000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    s.fighters[1].stages.atk = 2;
    if (with677) {
      s.fighters[0].effects.push({ id: 677, kind: 'turn', gate: 'skill', turns: 2, born: 0, spec: { op: 'stageOps', kind: 'takeFoeUp' } });
    }
    const next = stepBattle(s, [1001, 1003], mini);
    return { dmg: 2000 - next.fighters[1].hp, atkStage: next.fighters[0].stages.atk, foeAtkStage: next.fighters[1].stages.atk };
  };
  const rPlain = run677(false);
  const rWith677 = run677(true);
  assert.equal(rWith677.dmg, rPlain.dmg, 'SE#677 must not steal foe atk+2 before same-turn damage');
  assert.equal(rWith677.atkStage, 2, 'SE#677 must still steal foe atk+2 in afterAttack');
  assert.equal(rWith677.foeAtkStage, 0);

  // 4. L232: INCOMING_ATTACK_EXTRA_MUL receives post-AMP/AMP_EXTRA amount (not pre-AMP baseAmount)
  let sampledAmount = -1;
  const probeId = '__test_waveD_probe';
  registerRule(RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL, probeId, ({ amount }) => { sampledAmount = amount; return 1; }, { priority: 1 });
  try {
    const sPipe = createBattle({
      seed: 503,
      fighters: [
        makeFighter(1, { stats: { hp: 900, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200 } }),
        makeFighter(2, { stats: { hp: 900, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      ],
    }, mini);
    runAttackDamagePipeline({
      baseAmount: 200,
      self: sPipe.fighters[0],
      target: sPipe.fighters[1],
      move: mini.moves[0],
      effects: [],
      data: mini,
      state: sPipe,
      turn: 1,
      side: 0,
      order: [0, 1],
      firstSide: 0,
      foeTurnIndex: 2,
      foeMovedFirst: false,
      random: () => 0.5,
      log: () => {},
      strike: { ampAddPct: 100, ampExtraMuls: [] },
      effectContext: () => ({}),
      emit: () => {},
      applySkillHook: () => {},
      applyBlockGuards: (_t, a) => a,
      applyShieldGuards: (_t, a) => ({ amount: a, absorbed: 0 }),
      applyPink: (_t, a) => a,
      damage: () => 0,
    });
    assert.equal(sampledAmount, 400, 'INCOMING_ATTACK_EXTRA_MUL must sample post-AMP amount (200 * 2 = 400)');
  } finally {
    unregisterRule(RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL, probeId);
  }
});
