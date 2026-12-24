import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle, cloneBattleState, replayObservedTurn, replayObservedSwitch } from '../../engine.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { parseEffects } from '../../effects/validation.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { PRIMITIVES } from '../../traits/primitives.mjs';
import { executeInstantKill } from '../../effects/ops.mjs';
import { isMoveStoneMoveId, resolveMoveStoneMove } from '../../equipment/move-stones.mjs';
import {
  decodeStageCharacteristic,
  detectCharStageNoise,
  classifyStagePhaseTrace,
} from '../../audit-live.mjs';
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  unregisterSpiritPlugin,
  getSpiritPlugin,
  listSpiritPlugins,
  listRules,
  listEventWatchers,
  listSoulCompilers,
  hasSpecOp,
  registerRule,
  unregisterRule,
  registerEventWatcher,
  unregisterEventWatcher,
  drainBattleEvents,
  queryRuleMax,
  queryRuleSum,
  queryRuleFactors,
  ensureTraitState,
  setFighterType,
  revertFighterType,
  tickShentuTypeDecay,
  computeActionPriority,
  FORCED_FIRST_BONUS,
  createEmptyStages,
  applyStageDeltas,
  applyStageDeltaAll,
  clearStagesDetailed,
  reverseStatDowns,
  reverseStatUps,
  stealStatUps,
  reflectStatDowns,
  swapLowerStages,
  clampStageTo,
  doubleStages,
} from '../../kernel/index.mjs';

test('Phase 4 kernel channels: migrated legacy rules are registered on RuleCenter', () => {
  const surviveIds = listRules(RULE_CHANNELS.LETHAL_SURVIVE);
  assert.ok(surviveIds.includes('spirit:5000:rule:lethalSurvive'));
  assert.ok(surviveIds.includes('spirit:3577:rule:lethalSurvive'));
  assert.ok(surviveIds.includes('spirit:4586:rule:lethalSurvive'));
  assert.ok(surviveIds.includes('spirit:4648:rule:lethalSurvive'));

  const nonRedIds = listRules(RULE_CHANNELS.NON_RED_SOUL_SURVIVE);
  assert.ok(nonRedIds.includes('spirit:4186:rule:nonRedSoulSurvive'));
  assert.ok(nonRedIds.includes('spirit:13311:rule:nonRedSoulSurvive'));
  assert.ok(nonRedIds.includes('spirit:3741:rule:nonRedSoulSurvive'));

  assert.ok(listRules(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL).includes('spirit:13311:rule:treatDamageAsLethal'));

  const killIds = listRules(RULE_CHANNELS.IMMUNE_INSTANT_KILL);
  assert.ok(killIds.includes('spirit:4995:rule:immuneInstantKill'));
  assert.ok(killIds.includes('spirit:4761:rule:immuneInstantKill'));
  assert.ok(killIds.includes('spirit:4762:rule:immuneInstantKill'));

  assert.ok(listRules(RULE_CHANNELS.FULL_PINK_RESIST).includes('spirit:3291:rule:fullPinkResist'));
  assert.ok(listRules(RULE_CHANNELS.FULL_PINK_RESIST).includes('spirit:3788:rule:fullPinkResist'));
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_PINK).includes('spirit:3291:rule:immunePink'));
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_PINK).includes('spirit:4554:rule:immunePink'));
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_PINK).includes('spirit:3788:rule:immunePink'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_CRIT).includes('spirit:3788:rule:forceCrit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_CRIT).includes('spirit:4946:rule:forceCrit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_CRIT).includes('spirit:3577:rule:forceCrit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_CRIT).includes('spirit:3739:rule:forceCrit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_CRIT).includes('spirit:4468:rule:forceCrit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_MUST_HIT).includes('spirit:4946:rule:forceMustHit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_MUST_HIT).includes('spirit:4808:rule:forceMustHit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_MUST_HIT).includes('spirit:4258:rule:forceMustHit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_MUST_HIT).includes('spirit:4468:rule:forceMustHit'));
  assert.ok(listRules(RULE_CHANNELS.FORCE_SKILL_EXECUTION).includes('spirit:4946:rule:forceSkillExecution'));
  assert.ok(listRules(RULE_CHANNELS.MIN_TYPE_MULTIPLIER).includes('spirit:3577:rule:minTypeMultiplier'));
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL).includes('spirit:3577:rule:blocksFoeStatusSkill'));
  assert.ok(listRules(RULE_CHANNELS.PRE_SKILL_HIT).includes('spirit:3507:rule:preSkillHit'));
  assert.ok(listRules(RULE_CHANNELS.ON_STATUS_CHANCE).includes('spirit:4946:rule:onStatusChance'));
  assert.ok(listRules(RULE_CHANNELS.ON_STATUS_CHANCE).includes('spirit:4853:rule:onStatusChance'));
  assert.ok(listRules(RULE_CHANNELS.ON_POST_TURN_END).includes('spirit:4946:rule:onPostTurnEnd'));
  assert.ok(listRules(RULE_CHANNELS.ON_POST_TURN_END).includes('spirit:4947:rule:onPostTurnEnd'));
  assert.ok(listRules(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER).includes('spirit:3711:rule:ampExtraMultiplier'));
  assert.ok(listRules(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER).includes('b10b:mixiuli817Incoming'));
  assert.ok(listRules(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE).includes('spirit:4717:rule:onBeforeAttackStrike'));
  assert.ok(listRules(RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE).includes('spirit:4717:rule:immuneAttackDamage'));
  assert.ok(listRules(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK).includes('spirit:4766:rule:interceptAttackBlock'));
  assert.ok(listRules(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK).includes('spirit:4947:rule:interceptAttackBlock'));
  assert.ok(listSpiritPlugins().some(p => p.id === 3788));
  assert.ok(listSpiritPlugins().some(p => p.id === 4762));

  // Verify queryRuleMax({ floor: false }) and queryRuleFactors semantics
  const fCh = '__test_float_max';
  const mCh = '__test_extra_factors';
  registerRule(fCh, 'f1', () => 1.5, { priority: 10 });
  registerRule(fCh, 'f2', () => 2.25, { priority: 20 });
  registerRule(mCh, 'm1', () => 1.2, { priority: 10 });
  registerRule(mCh, 'm2', () => 1, { priority: 20 });
  registerRule(mCh, 'm3', () => 2, { priority: 30 });
  try {
    assert.equal(queryRuleMax(fCh, {}), 2);
    assert.equal(queryRuleMax(fCh, {}, { floor: false }), 2.25);
    assert.deepEqual(queryRuleFactors(mCh, {}), [1.2, 2]);
  } finally {
    unregisterRule(fCh, 'f1');
    unregisterRule(fCh, 'f2');
    unregisterRule(mCh, 'm1');
    unregisterRule(mCh, 'm2');
    unregisterRule(mCh, 'm3');
  }
});

test('defineSpirit + registerSpiritPlugin: single-file plugin wires timings, rules, events, sideEffects, specOps, state, and cleanly unmounts', () => {
  const realData = loadData(defaultDataRoot());
  const trace = [];
  const SYNTH_ID = 99901;
  const SYNTH_EFFECT_ID = 99901;
  const SYNTH_SPEC_OP = 'testPluginTurnAura';
  const SOUL_NEEDLE = '__SYNTH_PLUGIN_SOUL_TEST_99901__';

  const plugin = defineSpirit({
    id: SYNTH_ID,
    slug: 'synth-demo',
    name: '合成插件测试精灵',
    soulTextIncludes: SOUL_NEEDLE,
    state: {
      stay: ['synth:stayMark'],
      turn: ['synth:turnMark'],
      skill: ['synth:skillMark'],
    },
    timings: {
      onEntry(ctx) {
        trace.push('onEntry');
        const ts = ensureTraitState(ctx.self);
        ts['synth:stayMark'] = 1;
      },
      actionStart(ctx) {
        trace.push(`actionStart:${ctx.side}`);
        ensureTraitState(ctx.self)['synth:turnMark'] = 1;
      },
      onSkillHit(ctx) {
        trace.push(`onSkillHit:${ctx.initialDamage >= 0 ? 'ok' : 'bad'}`);
        ensureTraitState(ctx.self)['synth:skillMark'] = 1;
      },
      afterAttackDamage() {
        trace.push('afterAttackDamage');
      },
      actionEnd() {
        trace.push('actionEnd');
      },
      roundEndBeforeTick(ctx) {
        const fx = (ctx.self.effects || []).find(e => e.id === 88801);
        trace.push(`roundEndBeforeTick:turns=${fx?.turns ?? -1}`);
      },
      roundEndAfterTick(ctx) {
        const fx = (ctx.self.effects || []).find(e => e.id === 88801);
        trace.push(`roundEndAfterTick:turns=${fx?.turns ?? -1}`);
      },
    },
    sideEffects: {
      [SYNTH_EFFECT_ID]: {
        shape: 'n',
        after(ctx, args) {
          trace.push(`sideEffect:${args[0]}`);
          return true;
        },
      },
    },
    specOps: {
      [SYNTH_SPEC_OP]: {
        phases: [SPEC_OP_PHASES.RUN_SPEC],
        run() {
          trace.push('specOpRun');
        },
      },
    },
  });

  registerSpiritPlugin(plugin, { replace: true });
  try {
    assert.equal(getSpiritPlugin(SYNTH_ID)?.name, '合成插件测试精灵');
    assert.ok(listSpiritPlugins().some(p => p.id === SYNTH_ID));
    assert.ok(SKILL_EFFECTS.has(SYNTH_EFFECT_ID));
    assert.ok(hasSpecOp(SYNTH_SPEC_OP, SPEC_OP_PHASES.RUN_SPEC));
    assert.deepEqual(parseEffects({ SideEffect: [SYNTH_EFFECT_ID], SideEffectArg: [42] }), [{ id: SYNTH_EFFECT_ID, args: [42] }]);

    // Auto-registered soul compiler compiles our timings into validated AST rules
    const compiled = compileSoulText(SOUL_NEEDLE);
    assert.equal(compiled.supported, true);
    assert.equal(compiled.rules.length, 7);

    // Run a live stepBattle with compiled plugin traits on fighter 0
    const f0 = {
      monsterId: 3577,
      moveIds: [31844, 26032, 31845, 31846, 31847],
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 500, def: 350, spAtk: 200, spDef: 350, spd: 500 },
    };
    const f1 = {
      monsterId: 3788,
      moveIds: [26542, 32910, 26543, 32911, 32912],
      soul: { mode: 'off' },
      stats: { hp: 1200, atk: 300, def: 350, spAtk: 400, spDef: 350, spd: 300 },
    };
    let s = createBattle({ seed: 101, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[0].traits = compiled.rules;
    s.fighters[0].effects.push({ id: 88801, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {} });

    // Clone equivalence holds before & after stepBattle
    assert.deepEqual(cloneBattleState(s), structuredClone(s));
    s = stepBattle(s, [31844, 26542], realData);
    assert.deepEqual(cloneBattleState(s), structuredClone(s));

    // Verify exact chronological order of the 5 new fine-grained hooks:
    // actionStart -> onSkillHit -> afterAttackDamage -> actionEnd -> roundEndBeforeTick (turns=2) -> roundEndAfterTick (turns=1)
    const idxActionStart = trace.indexOf('actionStart:0');
    const idxOnSkillHit = trace.indexOf('onSkillHit:ok');
    const idxAfterAtkDmg = trace.indexOf('afterAttackDamage');
    const idxActionEnd = trace.indexOf('actionEnd');
    const idxBeforeTick = trace.indexOf('roundEndBeforeTick:turns=2');
    const idxAfterTick = trace.indexOf('roundEndAfterTick:turns=1');
    assert.ok(idxActionStart >= 0, `missing actionStart in ${JSON.stringify(trace)}`);
    assert.ok(idxOnSkillHit > idxActionStart, `onSkillHit must follow actionStart: ${JSON.stringify(trace)}`);
    assert.ok(idxAfterAtkDmg > idxOnSkillHit, `afterAttackDamage must follow onSkillHit: ${JSON.stringify(trace)}`);
    assert.ok(idxActionEnd > idxAfterAtkDmg, `actionEnd must follow afterAttackDamage: ${JSON.stringify(trace)}`);
    assert.ok(idxBeforeTick > idxActionEnd, `roundEndBeforeTick must follow actionEnd: ${JSON.stringify(trace)}`);
    assert.ok(idxAfterTick > idxBeforeTick, `roundEndAfterTick must follow roundEndBeforeTick: ${JSON.stringify(trace)}`);

    // Registered skill & turn state keys were auto-cleared at action/turn end
    assert.equal(s.fighters[0].traitState?.['synth:skillMark'], undefined);
    assert.equal(s.fighters[0].traitState?.['synth:turnMark'], undefined);
  } finally {
    assert.equal(unregisterSpiritPlugin(SYNTH_ID), true);
  }

  // Clean teardown verified: zero residue left in any registry
  assert.equal(getSpiritPlugin(SYNTH_ID), null);
  assert.equal(SKILL_EFFECTS.has(SYNTH_EFFECT_ID), false);
  assert.equal(hasSpecOp(SYNTH_SPEC_OP, SPEC_OP_PHASES.RUN_SPEC), false);
  assert.equal(listSoulCompilers().includes(`spirit:${SYNTH_ID}:soul`), false);
  assert.equal(`spirit:${SYNTH_ID}:actionStart` in PRIMITIVES, false);
  assert.throws(() => parseEffects({ SideEffect: [SYNTH_EFFECT_ID], SideEffectArg: [1] }), /未支持效果/);
});

test('RULE_CHANNELS.HP_FLOOR locks HP uniformly on both red attack damage and pink/trueDamage, taking max floor', () => {
  const realData = loadData(defaultDataRoot());
  const floorEvents = [];
  const r1 = 'test:hpFloor100';
  const r2 = 'test:hpFloor250';
  const w1 = 'test:watchHpFloor';

  registerRule(RULE_CHANNELS.HP_FLOOR, r1, ({ fighter }) => (fighter.monsterId === 3788 ? 100 : 0), { priority: 10 });
  registerRule(RULE_CHANNELS.HP_FLOOR, r2, ({ fighter }) => (fighter.monsterId === 3788 ? 250 : 0), { priority: 20 });
  registerEventWatcher(BATTLE_EVENTS.HP_FLOOR_TRIGGERED, w1, (ev) => { floorEvents.push(ev.payload); });

  try {
    assert.equal(queryRuleMax(RULE_CHANNELS.HP_FLOOR, { fighter: { monsterId: 3788 } }), 250);

    const f0 = {
      monsterId: 3577,
      moveIds: [31844, 26032, 31845, 31846, 31847],
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 2000, def: 300, spAtk: 200, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 3788,
      moveIds: [26542, 32910, 26543, 32911, 32912],
      soul: { mode: 'off' },
      stats: { hp: 400, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 200 },
    };
    let s = createBattle({ seed: 102, mode: 'experimental', fighters: [f0, f1] }, realData);
    // Massive red hit from 2000 atk 3577 into 400 HP / 100 def 3788 must clamp at floor 250!
    s = stepBattle(s, [31844, { type: 'item', item: 'pp' }], realData);
    assert.equal(s.fighters[1].hp, 250, 'red attack damage must respect max HP_FLOOR (250)');
    assert.ok(floorEvents.some(e => e.channel === 'red' && e.floor === 250), 'HP_FLOOR_TRIGGERED emitted on red clamp');

    // Follow-up burn/fixed/percent/trueDamage also respects HP_FLOOR=250
    // Inflict 300 fixed damage via 4766 or 4500? Even simpler: give 3788 burn (1/8 maxHp trueDamage) at hp=250 -> must stay 250!
    s.fighters[1].statuses.push({ id: 2, turns: 3 }); // 烧伤 (trueDamage at turnEnd)
    s = stepBattle(s, [{ type: 'item', item: 'pp' }, { type: 'item', item: 'pp' }], realData);
    assert.equal(s.fighters[1].hp, 250, 'non-red trueDamage must also respect HP_FLOOR (250)');
    assert.ok(floorEvents.some(e => e.channel !== 'red' && e.floor === 250), 'HP_FLOOR_TRIGGERED emitted on non-red clamp');
  } finally {
    unregisterRule(RULE_CHANNELS.HP_FLOOR, r1);
    unregisterRule(RULE_CHANNELS.HP_FLOOR, r2);
    unregisterEventWatcher(BATTLE_EVENTS.HP_FLOOR_TRIGGERED, w1);
  }
});

test('RULE_CHANNELS.LETHAL_SURVIVE and IMMUNE_INSTANT_KILL work cleanly for dynamically registered plugins', () => {
  const realData = loadData(defaultDataRoot());
  const surviveId = 'test:pluginLethalSurvive';
  const killRuleId = 'test:pluginImmuneKill';
  const killWatchId = 'test:watchInstantKill';
  const killEvents = [];

  registerRule(RULE_CHANNELS.LETHAL_SURVIVE, surviveId, ({ fighter }) => {
    if (fighter.monsterId !== 3788 || fighter.traitState?.testPluginRevived) return false;
    ensureTraitState(fighter).testPluginRevived = true;
    fighter.hp = 123;
    return true;
  }, { priority: 5 });

  registerRule(RULE_CHANNELS.IMMUNE_INSTANT_KILL, killRuleId, ({ target }) => target?.traitState?.testImmuneKill === true, { priority: 5 });
  registerEventWatcher(BATTLE_EVENTS.INSTANT_KILL_RESOLVED, killWatchId, (ev) => { killEvents.push(ev.payload); });

  try {
    const f0 = {
      monsterId: 3577,
      moveIds: [31844, 26032, 31845, 31846, 31847],
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 2500, def: 300, spAtk: 200, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 3788,
      moveIds: [26542, 32910, 26543, 32911, 32912],
      soul: { mode: 'off' },
      stats: { hp: 300, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 200 },
    };
    let s = createBattle({ seed: 103, mode: 'experimental', fighters: [f0, f1] }, realData);
    s = stepBattle(s, [31844, { type: 'item', item: 'pp' }], realData);
    assert.equal(s.fighters[1].hp, 123, 'LETHAL_SURVIVE plugin rule revived fighter to 123 HP');
    assert.equal(s.fighters[1].traitState?.testPluginRevived, true);

    // Instant kill blocked by IMMUNE_INSTANT_KILL plugin rule
    ensureTraitState(s.fighters[1]).testImmuneKill = true;
    const blockedLoss = executeInstantKill(s, s.fighters[0], s.fighters[1], () => {});
    drainBattleEvents(s, { state: s });
    assert.equal(blockedLoss, 0);
    assert.equal(s.fighters[1].hp, 123);
    assert.equal(killEvents.at(-1)?.blocked, true);

    // Once immunity flag is cleared, executeInstantKill succeeds and emits blocked=false
    delete s.fighters[1].traitState.testImmuneKill;
    const killedLoss = executeInstantKill(s, s.fighters[0], s.fighters[1], () => {});
    drainBattleEvents(s, { state: s });
    assert.equal(killedLoss, 123);
    assert.equal(s.fighters[1].hp, 0);
    assert.equal(killEvents.at(-1)?.blocked, false);
  } finally {
    unregisterRule(RULE_CHANNELS.LETHAL_SURVIVE, surviveId);
    unregisterRule(RULE_CHANNELS.IMMUNE_INSTANT_KILL, killRuleId);
    unregisterEventWatcher(BATTLE_EVENTS.INSTANT_KILL_RESOLVED, killWatchId);
    assert.equal(listEventWatchers(BATTLE_EVENTS.INSTANT_KILL_RESOLVED).includes(killWatchId), false);
  }
});

test('StagePipeline kernel: unified guarded deltas, single-check drop immunity, locks, steal/reverse/reflect/swap/clamp', () => {
  // 1. Single-check stat-down immunity across multi-stat drop vector
  let downChecks = 0;
  const f = { stages: createEmptyStages(), effects: [] };
  const dropCtx = {
    canStage: (_who, delta) => {
      if (delta < 0) { downChecks += 1; return false; }
      return true;
    },
  };
  const dropRes = applyStageDeltas(dropCtx, f, { atk: -1, def: -2, spd: -1, spAtk: 2 });
  assert.equal(downChecks, 1, 'batch drop immunity must check canStage(-1) once');
  assert.equal(dropRes.blockedDown, true);
  assert.equal(dropRes.changed, true);
  assert.equal(f.stages.atk, 0);
  assert.equal(f.stages.spAtk, 2);

  // 2. reverseStatDowns respects lockStatDown and checkCanUp
  const locked = { stages: { ...createEmptyStages(), atk: -2, spd: -1 }, effects: [{ spec: { op: 'lockStatDown' }, turns: 2 }] };
  assert.equal(reverseStatDowns({}, locked, { respectLock: true }).blocked, true);
  assert.equal(locked.stages.atk, -2);
  locked.effects = [];
  const noUpCtx = { canStage: (_w, d) => d <= 0 };
  const revNoUp = reverseStatDowns(noUpCtx, locked, { respectLock: true, checkCanUp: true, zeroIfCannotUp: true });
  assert.equal(revNoUp.changed, true);
  assert.equal(locked.stages.atk, 0);
  assert.equal(locked.stages.spd, 0);

  // 3. stealStatUps respects lockStatUp & transfers positives cleanly
  const from = { stages: { ...createEmptyStages(), atk: 2, def: -1, spd: 3 }, effects: [{ spec: { op: 'lockStatUp' }, turns: 2 }] };
  const to = { stages: { ...createEmptyStages(), atk: 5 }, effects: [] };
  assert.equal(stealStatUps({}, from, to, { respectLock: true }).blocked, true);
  from.effects = [];
  const stealRes = stealStatUps({}, from, to, { respectLock: true });
  assert.equal(stealRes.moved, true);
  assert.equal(stealRes.count, 2);
  assert.equal(from.stages.atk, 0);
  assert.equal(from.stages.def, -1);
  assert.equal(to.stages.atk, 6);
  assert.equal(to.stages.spd, 3);

  // 4. reverseStatUps, reflectStatDowns, swapLowerStages, clampStageTo, doubleStages, clearStagesDetailed
  assert.equal(doubleStages(to, 'up'), true);
  assert.equal(to.stages.spd, 6);
  assert.equal(clampStageTo(to, 'spd', 2), true);
  assert.equal(to.stages.spd, 2);
  const revUp = reverseStatUps({}, to);
  assert.equal(revUp.changed, true);
  assert.equal(to.stages.atk, -6);
  assert.equal(to.stages.spd, -2);
  const refl = reflectStatDowns({}, to, from);
  assert.equal(refl.changed, true);
  assert.equal(to.stages.atk, 0);
  assert.equal(from.stages.atk, -6);
  applyStageDeltaAll({}, to, 2, { ignoreImmunity: true });
  assert.equal(swapLowerStages(from, to), true);
  assert.equal(from.stages.atk, 2);
  assert.equal(to.stages.atk, -6);
  const clr = clearStagesDetailed(from, 'both', { ignoreLock: true });
  assert.equal(clr.clearedKeys.length, 6);
  assert.equal(clr.totalStages, 12);
});

test('ObservedEngine shares round-end lifecycle phases (TEAM_TURN_END, roundEndBeforeTick, roundEndAfterTick) with stepBattle', () => {
  const realData = loadData(defaultDataRoot());
  const trace = [];
  const SYNTH_OBS_ID = 999998;
  const OBS_NEEDLE = '观测同步测试精灵专属魂印999998';
  const synthPlugin = defineSpirit({
    id: SYNTH_OBS_ID,
    slug: 'synth-obs',
    name: '观测同步测试精灵',
    soulTextIncludes: OBS_NEEDLE,
    timings: {
      roundEndBeforeTick(ctx) {
        const fx = (ctx.self.effects || []).find(e => e.spec?.op === 'obsTickProbe');
        trace.push(`beforeTick:${fx?.turns ?? 'none'}`);
      },
      roundEndAfterTick(ctx) {
        const fx = (ctx.self.effects || []).find(e => e.spec?.op === 'obsTickProbe');
        trace.push(`afterTick:${fx?.turns ?? 'none'}`);
      },
    },
    events: {
      [BATTLE_EVENTS.TEAM_TURN_END]: {
        priority: 99,
        fn(ev) {
          trace.push(`teamTurnEnd:${ev?.payload?.side}`);
        },
      },
    },
  });
  registerSpiritPlugin(synthPlugin, { replace: true });
  try {
    const compiled = compileSoulText(OBS_NEEDLE);
    assert.equal(compiled.supported, true);
    const f0 = {
      monsterId: 3577,
      moveIds: [31844, 26032, 31845, 31846, 31847],
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 500 },
    };
    const f1 = {
      monsterId: 3788,
      moveIds: [26542, 32910, 26543, 32911, 32912],
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 200 },
    };
    const s = createBattle({ seed: 202, mode: 'experimental', fighters: [f0, f1] }, realData);
    s.fighters[0].traits = compiled.rules;
    s.fighters[0].effects.push({ id: 999998, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: { op: 'obsTickProbe' } });
    replayObservedTurn(s, {
      round: 1,
      switches: [],
      skills: [
        { side: 0, moveId: 31844, damage: 100, failed: false, voided: false, crit: false },
        { side: 1, moveId: 26542, damage: 80, failed: false, voided: false, crit: false },
      ],
      endSnapshots: null,
    }, realData);
    assert.deepEqual(trace, ['teamTurnEnd:0', 'teamTurnEnd:1', 'beforeTick:2', 'afterTick:1']);
  } finally {
    unregisterSpiritPlugin(SYNTH_OBS_ID);
  }
});

test('AuditLive Pillar 4: Eid=34/35 characteristic noise separation & --trace-phase phase attribution', () => {
  // 1. decodeStageCharacteristic handles 1-arg (implicit statIdx=0) and 2-arg encodings
  const ch35 = decodeStageCharacteristic({
    effects: [
      { status: 7, effect_id: 171, args: [7680] },
      { status: 1, effect_id: 35, args: [3584] },
    ],
  });
  assert.deepEqual(ch35, { eid: 35, name: '反击', statIdx: 0, statKey: 'atk', delta: 1, pct: 14 });

  const ch34 = decodeStageCharacteristic({
    effects: [{ status: 1, effect_id: 34, args: [512, 1280] }],
  });
  assert.deepEqual(ch34, { eid: 34, name: '忽略', statIdx: 2, statKey: 'spAtk', delta: -1, pct: 5 });
  assert.equal(decodeStageCharacteristic({ effects: [{ status: 1, effect_id: 65, args: [256, 768] }] }), null);

  // 2. detectCharStageNoise matches Eid=34 only on special attack & Eid=35 on any attack
  const moveById = new Map([
    [1, { ID: 1, Category: 1 }], // physical
    [2, { ID: 2, Category: 2 }], // special
  ]);
  const base = { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 };
  assert.equal(
    detectCharStageNoise({
      side: 0, selfChar: null, oppChar: ch34,
      skills: [{ side: 0, moveId: 1, failed: false }],
      moveById,
      liveStages: { ...base, spAtk: -1 },
      simStages: base,
    }),
    null,
    'Eid=34 must not match physical attacks',
  );
  const hit34 = detectCharStageNoise({
    side: 0, selfChar: null, oppChar: ch34,
    skills: [{ side: 0, moveId: 2, failed: false }],
    moveById,
    liveStages: { ...base, spAtk: -1 },
    simStages: base,
  });
  assert.equal(hit34?.eid, 34);
  assert.equal(hit34?.statKey, 'spAtk');

  const hit35 = detectCharStageNoise({
    side: 1, selfChar: ch35, oppChar: null,
    skills: [{ side: 0, moveId: 1, failed: false }],
    moveById,
    liveStages: { ...base, atk: 1 },
    simStages: base,
  });
  assert.equal(hit35?.eid, 35);
  assert.equal(hit35?.delta, 1);

  // 3. classifyStagePhaseTrace classifies divergedAfterMatch, noSimChange, simOnlyChange, and charNoise
  const plus1 = { atk: 1, def: 1, spAtk: 1, spDef: 1, spd: 1 };
  const afterMatch = classifyStagePhaseTrace({
    preStages: base,
    phases: [
      { phase: 'afterSwitch', stages: [base, base] },
      { phase: 'afterSkill', skillIndex: 0, side: 0, moveId: 100, moveName: 'Buff', stages: [plus1, base] },
      { phase: 'afterTurnEnd', stages: [base, base] },
    ],
    liveStages: plus1,
    side: 0,
    charNoise: null,
  });
  assert.equal(afterMatch.bucket, 'divergedAfterMatch@afterTurnEnd');

  const noChange = classifyStagePhaseTrace({
    preStages: base,
    phases: [{ phase: 'afterRoundTick', stages: [base, base] }],
    liveStages: plus1,
    side: 0,
    charNoise: null,
  });
  assert.equal(noChange.bucket, 'noSimChange');

  const simOnly = classifyStagePhaseTrace({
    preStages: base,
    phases: [
      { phase: 'afterSkill', skillIndex: 0, side: 0, moveId: 100, moveName: 'Buff', stages: [plus1, base] },
      { phase: 'afterRoundTick', stages: [plus1, base] },
    ],
    liveStages: base,
    side: 0,
    charNoise: null,
  });
  assert.equal(simOnly.bucket, 'simOnlyChange@afterSkill[0]');

  const noiseAttr = classifyStagePhaseTrace({
    preStages: base,
    phases: [{ phase: 'afterRoundTick', stages: [base, base] }],
    liveStages: { ...base, spAtk: -1 },
    side: 0,
    charNoise: hit34,
  });
  assert.equal(noiseAttr.bucket, 'charNoise:Eid=34');

  // 4. replayObservedTurn onPhaseSnapshot emits canonical phase sequence
  const realData = loadData(defaultDataRoot());
  const f0 = {
    monsterId: 3577,
    moveIds: [31844, 26032, 31845, 31846, 31847],
    soul: { mode: 'off' },
    stats: { hp: 1000, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 500 },
  };
  const f1 = {
    monsterId: 3788,
    moveIds: [26542, 32910, 26543, 32911, 32912],
    soul: { mode: 'off' },
    stats: { hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 200 },
  };
  const s = createBattle({ seed: 203, mode: 'experimental', fighters: [f0, f1] }, realData);
  const seenPhases = [];
  replayObservedTurn(s, {
    round: 1,
    switches: [],
    skills: [
      { side: 0, moveId: 31844, damage: 100, failed: false, voided: false, crit: false },
      { side: 1, moveId: 26542, damage: 80, failed: false, voided: false, crit: false },
    ],
    endSnapshots: null,
    onPhaseSnapshot(phase) {
      seenPhases.push(phase);
    },
  }, realData);
  assert.deepEqual(seenPhases, ['afterSwitch', 'afterTurnStart', 'afterSkill', 'afterSkill', 'afterTurnEnd', 'afterRoundTick']);
});

test('TypePipeline & PriorityPipeline kernels: guarded type shifts, RuleCenter priority channels, explain breakdown, live skill-stone IDs', () => {
  // 1. TypePipeline blocks opponent type shift via RULE_CHANNELS.BLOCK_TYPE_CHANGE & supports revert + shentu decay
  const blockId = 'test:blockType';
  registerRule(RULE_CHANNELS.BLOCK_TYPE_CHANGE, blockId, ({ target, source }) => target?.id === 't1' && source?.id === 's1');
  try {
    const tgt = { id: 't1', name: 'Target', type: 110 };
    const src = { id: 's1', name: 'Source' };
    const blocked = setFighterType({}, tgt, 8, { source: src });
    assert.equal(blocked.blocked, true);
    assert.equal(tgt.type, 110);

    const allowed = setFighterType({}, tgt, 8, { source: { id: 's2' }, temp: true });
    assert.equal(allowed.blocked, false);
    assert.equal(tgt.type, 8);
    assert.equal(tgt.baseType, 110);
    assert.equal(tgt._tempDragonType, true);

    const rev = revertFighterType(tgt);
    assert.equal(rev.changed, true);
    assert.equal(tgt.type, 110);
    assert.equal(tgt._tempDragonType, undefined);

    const shentu = { monsterId: 3311, name: '圣光灵神', type: 223, traitState: { 'counter:shentu': { n: 1 } } };
    assert.equal(tickShentuTypeDecay(shentu), true);
    assert.equal(shentu.type, 65);
    assert.equal(shentu.traitState['counter:shentu'].n, 0);
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCK_TYPE_CHANGE, blockId);
  }

  // 2. PriorityPipeline: RuleCenter PRIORITY_DELTA / FORCED_FIRST_TIER / PRIORITY_BLOCK + explain mode
  const dId = 'test:prioDelta';
  const fId = 'test:forcedTier';
  const bId = 'test:prioBlock';
  registerRule(RULE_CHANNELS.PRIORITY_DELTA, dId, ({ fighter }) => (fighter.tag === 'boosted' ? 2 : 0));
  registerRule(RULE_CHANNELS.FORCED_FIRST_TIER, fId, ({ fighter }) => (fighter.tag === 'forced' ? 3 : 0));
  registerRule(RULE_CHANNELS.PRIORITY_BLOCK, bId, ({ fighter }) => fighter.tag === 'blocked');
  try {
    const move = { ID: 1, Name: 'TestMove', Priority: 1, Category: 1, SideEffect: [] };
    const res1 = computeActionPriority({
      state: { round: 1 },
      fs: [{ tag: 'boosted', moves: [{ id: 1, pp: 5 }], effects: [], statuses: [] }, { moves: [], effects: [], statuses: [] }],
      side: 0,
      move,
      explain: true,
    });
    assert.equal(res1.value, 3);
    assert.ok(res1.breakdown.some(b => b.source === 'rule:test:prioDelta' && b.delta === 2));

    const res2 = computeActionPriority({
      state: { round: 1 },
      fs: [{ tag: 'forced', moves: [{ id: 1, pp: 5 }], effects: [], statuses: [] }, { moves: [], effects: [], statuses: [] }],
      side: 0,
      move,
      explain: true,
    });
    assert.equal(res2.value, 1 + 3 * FORCED_FIRST_BONUS);
    assert.equal(res2.tier, 3);

    const res3 = computeActionPriority({
      state: { round: 1 },
      fs: [{ tag: 'blocked', moves: [{ id: 1, pp: 5 }], effects: [], statuses: [] }, { moves: [], effects: [], statuses: [] }],
      side: 0,
      move,
      explain: true,
    });
    assert.equal(res3.value, 0);
    assert.ok(res3.breakdown.some(b => b.source === 'priorityBlock'));
  } finally {
    unregisterRule(RULE_CHANNELS.PRIORITY_DELTA, dId);
    unregisterRule(RULE_CHANNELS.FORCED_FIRST_TIER, fId);
    unregisterRule(RULE_CHANNELS.PRIORITY_BLOCK, bId);
  }

  // 3. Live Seer server skill-stone IDs (100025, 100070, 106025, 200025) resolve cleanly
  assert.equal(isMoveStoneMoveId(100025), true);
  assert.equal(isMoveStoneMoveId(200025), true);
  assert.equal(isMoveStoneMoveId(106025), true);
  assert.equal(resolveMoveStoneMove(200025)?.Category, 2);
  assert.equal(resolveMoveStoneMove(200025)?.Priority, 0);
  assert.equal(resolveMoveStoneMove(106025)?.stoneEffectId, 6);
  assert.equal(resolveMoveStoneMove(100070)?.stoneId, 70);
});

test('ObservedEngine kernel contracts: ON_ROUND_LIFECYCLE, _usedSkillRound, inBattlePhase, and deferred attackerHpAfter', () => {
  const realData = loadData(defaultDataRoot());
  const phases = [];
  let sawInBattlePhase = false;
  let sawLethalSurvive = false;
  const lcRuleId = 'test:obs:lifecycle';
  const surviveRuleId = 'test:obs:lethalSurvive';

  registerRule(RULE_CHANNELS.ON_ROUND_LIFECYCLE, lcRuleId, (p) => {
    if (p?.phase) phases.push(p.phase);
  });
  registerRule(RULE_CHANNELS.LETHAL_SURVIVE, surviveRuleId, ({ target, state }) => {
    if (target?.tag === 'obsProbeTarget') {
      sawInBattlePhase = Boolean(state?.inBattlePhase);
      sawLethalSurvive = true;
    }
    return false;
  });

  try {
    const mk = (id, moveIds) => ({
      monsterId: id,
      moveIds,
      soul: { mode: 'off' },
      stats: { hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 300 },
    });
    const s = createBattle({
      seed: 303,
      mode: 'experimental',
      teams: [
        [mk(3577, [31844, 26032, 31845, 31846, 31847]), mk(3056, [19366, 24779, 24780, 19368, 19369])],
        [mk(3788, [26542, 32910, 26543, 32911, 32912])],
      ],
    }, realData);
    s.fighters[0].tag = 'obsProbeTarget';
    s.fighters[0].traits = [{
      hook: 'afterSkill',
      op: (() => {
        const name = '__test_obs_inBattlePhase';
        PRIMITIVES[name] = (_n, ctx) => { sawInBattlePhase = Boolean(ctx.state?.inBattlePhase); };
        return name;
      })(),
    }];

    // 1. replayObservedSwitch dispatches ON_ROUND_LIFECYCLE phase 'sync'
    replayObservedSwitch(s, 0, 1, { forced: false }, realData);
    assert.ok(phases.includes('sync'), `expected sync phase, got ${JSON.stringify(phases)}`);
    replayObservedSwitch(s, 0, 0, { forced: false }, realData);
    s.fighters[0].tag = 'obsProbeTarget';

    // 2. ai=0 reports post-turn attackerHpAfter=200 while ai=1 deals non-lethal 300 vs true pre-hit 1000 HP.
    //    Deferred attackerHpAfter must prevent false LETHAL_SURVIVE on ai=1, and per-action
    //    _blockStatusInflict / _blockAttackDebuffs flags set during pre-cast must be cleared after replayObservedTurn.
    phases.length = 0;
    s.fighters[0].hp = 1000;
    s.fighters[0]._blockStatusInflict = true;
    s.fighters[0]._blockAttackDebuffs = true;
    replayObservedTurn(s, {
      round: 1,
      switches: [],
      skills: [
        { side: 0, moveId: 31844, damage: 100, attackerHpAfter: 200, targetHpAfter: 900, failed: false, voided: false, crit: false },
        { side: 1, moveId: 26542, damage: 300, attackerHpAfter: 900, targetHpAfter: 200, failed: false, voided: false, crit: false },
      ],
      endSnapshots: null,
    }, realData);

    for (const p of ['preRoundSnap', 'preRound', 'battlePhaseEnd', 'postRound', 'postTick', 'postPending']) {
      assert.ok(phases.includes(p), `expected ON_ROUND_LIFECYCLE phase '${p}', got ${JSON.stringify(phases)}`);
    }
    assert.equal(s.fighters[0]._usedSkillRound, 1, 'self._usedSkillRound must be set to state.round');
    assert.equal(s.fighters[1]._usedSkillRound, 1, 'foe._usedSkillRound must be set to state.round');
    assert.equal(s.fighters[0]._blockStatusInflict, false, '_blockStatusInflict must be cleared after observed skill');
    assert.equal(s.fighters[0]._blockAttackDebuffs, false, '_blockAttackDebuffs must be cleared after observed skill');
    assert.equal(sawInBattlePhase, true, 'state.inBattlePhase must be true during observed skill execution');
    assert.equal(s.inBattlePhase, false, 'state.inBattlePhase must be restored after replayObservedTurn');
    assert.equal(sawLethalSurvive, false, 'deferred attackerHpAfter must prevent false LETHAL_SURVIVE on non-lethal ai=1 hit');
  } finally {
    unregisterRule(RULE_CHANNELS.ON_ROUND_LIFECYCLE, lcRuleId);
    unregisterRule(RULE_CHANNELS.LETHAL_SURVIVE, surviveRuleId);
    delete PRIMITIVES.__test_obs_inBattlePhase;
  }
});
