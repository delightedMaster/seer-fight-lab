import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, stepBattle } from '../../engine.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  runRuleHooks,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { soulOptions } from '../../souls/catalog.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { SHAPES as EFFECT_SHAPE } from '../../effects/conditional.mjs';
import { PRIMITIVES } from '../../traits/primitives.mjs';
import {
  aishala3673,
  AISHALA_959_ASSUMPTION,
} from '../../spirits/3673-aishala.mjs';
import {
  gamma3896,
  GAMMA_1959_ASSUMPTION,
  hasGammaCritGuard,
  consumeGammaCritGuard,
} from '../../spirits/3896-gamma.mjs';

const DATA = loadData(defaultDataRoot());
const AISHALA_SOUL = soulOptions(DATA, 3673).find((s) => s.id === 'effectIcon:959');
const GAMMA_SOUL = soulOptions(DATA, 3896).find((s) => s.id === 'effectIcon:1959');

const BASE = { hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 200 };
const SYNTHETIC_MOVES = [
  { ID: 1, Name: '普攻', Category: 1, Power: 80, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
  { ID: 2, Name: '空属', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
];
const CUSTOM_DATA = {
  ...DATA,
  moves: [...DATA.moves, ...SYNTHETIC_MOVES.filter((m) => !DATA.moves.some((x) => x.ID === m.ID))],
  monsters: [
    ...DATA.monsters,
    {
      ID: 901, DefName: '靶子A', Type: 1, HP: 120, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100,
      LearnableMoves: { Move: [1, 2].map((ID) => ({ ID, LearningLv: 1, Rec: 0, Tag: 0 })) },
      ExtraMoves: { AdvMove: null, Move: null, SpMove: null },
    },
  ],
};

function makeEmptyStages() {
  return { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 };
}

describe('3673-aishala & 3896-gamma Batch 1 plugins', () => {
  test('registers both plugins cleanly with exact exclusive SideEffects only', () => {
    const p3673 = getSpiritPlugin(3673);
    assert.ok(p3673, 'plugin 3673 registered');
    assert.equal(p3673.id, 3673);
    assert.equal(p3673.soulId, 'effectIcon:959');
    assert.equal(p3673.compilerPriority, 200);
    assert.equal(typeof AISHALA_959_ASSUMPTION, 'string');
    assert.deepEqual(Object.keys(aishala3673.sideEffects).map(Number).sort((a, b) => a - b), [1365]);
    for (const sharedId of [191, 1322, 1235, 1283, 971, 843, 58, 697, 699, 180, 1359, 795, 928, 679, 1163, 529]) {
      assert.equal(sharedId in aishala3673.sideEffects, false, `3673 must not register shared SE #${sharedId}`);
    }

    const p3896 = getSpiritPlugin(3896);
    assert.ok(p3896, 'plugin 3896 registered');
    assert.equal(p3896.id, 3896);
    assert.equal(p3896.soulId, 'effectIcon:1959');
    assert.equal(p3896.compilerPriority, 200);
    assert.equal(typeof GAMMA_1959_ASSUMPTION, 'string');
    assert.deepEqual(Object.keys(gamma3896.sideEffects).map(Number).sort((a, b) => a - b), [1242, 1470, 1474, 1784]);
    for (const sharedId of [1767, 1164, 852, 191, 849, 946, 532, 1322, 843, 781, 1484, 1214, 1106, 475, 683]) {
      assert.equal(sharedId in gamma3896.sideEffects, false, `3896 must not register shared SE #${sharedId}`);
    }
  });

  test('compiles 3673 and 3896 soul texts via plugin soul compilers', () => {
    const c3673 = compileSoulText(AISHALA_SOUL.description);
    assert.equal(c3673.supported, true);
    assert.ok(c3673.families.includes('meta-aishala-959'));
    assert.deepEqual(
      c3673.rules.map((r) => r.hook),
      ['modifyOutgoing', 'modifyIncoming', 'turnStart', 'battlePhaseEnd'],
    );

    const c3896 = compileSoulText(GAMMA_SOUL.description);
    assert.equal(c3896.supported, true);
    assert.ok(c3896.families.includes('meta-gamma-1959'));
    assert.equal(c3896.rules[0].op, 'gammaCritGuardPassive');
    assert.deepEqual(
      c3896.rules.slice(1).map((r) => r.hook),
      ['onEntry', 'surviveLethal', 'turnStart'],
    );
  });

  test('3673 ALLOW_FAINTED_BATTLE_PHASE_END rule checks PvP, monsterId, and traits', () => {
    const fainted = { monsterId: 3673, hp: 0, traits: [{ hook: 'battlePhaseEnd' }] };
    assert.equal(queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: fainted, state: { boss: 0 } }), true);
    assert.equal(queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: fainted, state: { boss: 1 } }), false);
    assert.equal(queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: { monsterId: 3673, hp: 0, traits: [] }, state: { boss: 0 } }), false);
    assert.equal(queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: { monsterId: 901, hp: 0, traits: [{}] }, state: { boss: 0 } }), false);
  });

  test('3673 常之惩 (aishalaDeathPunish) uses clearFoeStatUps, honors blocksClearStatUp, fires procSpecStatUpCleared, and inflicts sleep', () => {
    const self = { monsterId: 3673, name: '艾夏拉', hp: 0, maxHp: 1000, traitState: {}, statuses: [] };
    const foe = {
      monsterId: 3896,
      name: '伽玛星魂',
      hp: 1000,
      maxHp: 1000,
      stages: { ...makeEmptyStages(), atk: 2, spd: 1 },
      statuses: [],
      effects: [{
        id: 2999,
        kind: 'turn',
        turns: 3,
        spec: { op: 'onStatUpClearedStatusOrCrit', statusId: 8, chance: 100, hits: 1 },
      }],
    };
    const logs = [];
    const ctx = {
      self,
      foe,
      state: { boss: 0, round: 3 },
      approx: false,
      random: () => 0.1,
      log: (m) => logs.push(m),
      clearRound: () => ({ cleared: 1, blocked: false }),
      blocksClearStatUp: () => false,
      blocksStatus: () => false,
      applyPink: (_t, amt) => amt,
      damage: () => 0,
    };

    // Alive -> does not trigger
    self.hp = 100;
    assert.equal(PRIMITIVES.aishalaDeathPunish({}, ctx), false);

    // Dead -> clears round + stat ups (fires procSpecStatUpCleared on living foe even when attacker hp=0!), inflicts sleep (id 8)
    self.hp = 0;
    const fired = PRIMITIVES.aishalaDeathPunish({}, ctx);
    assert.equal(fired, true);
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.stages.spd, 0);
    assert.equal(foe.mustCritHits, 1, 'procSpecStatUpCleared must fire immediately via clearFoeStatUps');
    assert.ok(foe.statuses.some((s) => s.id === 8), 'foe should be afflicted with sleep (id 8)');

    // Idempotent in same round
    assert.equal(PRIMITIVES.aishalaDeathPunish({}, ctx), false);

    // Honors blocksClearStatUp when round clear also fails -> no sleep
    const foeLocked = {
      monsterId: 901,
      name: '锁强靶',
      hp: 1000,
      maxHp: 1000,
      stages: { ...makeEmptyStages(), atk: 2 },
      statuses: [],
      effects: [],
    };
    const ctxBlocked = {
      self,
      foe: foeLocked,
      state: { boss: 0, round: 4 },
      approx: false,
      random: () => 0.1,
      log: () => {},
      clearRound: () => ({ cleared: 0, blocked: true }),
      blocksClearStatUp: () => true,
      blocksStatus: () => false,
      damage: () => 0,
    };
    assert.equal(PRIMITIVES.aishalaDeathPunish({}, ctxBlocked), false);
    assert.equal(foeLocked.stages.atk, 2, 'stat ups must remain when blocksClearStatUp is true');
    assert.equal(foeLocked.statuses.length, 0, 'sleep must not trigger when both clears fail');
  });

  test('3673 SE#1365 scales sleep chance by lost HP steps', () => {
    const def = SKILL_EFFECTS.get(1365);
    assert.ok(def, 'SE#1365 registered');
    assert.equal(EFFECT_SHAPE[1365], 'cDpp');

    const mkCtx = (hp, rollVal) => {
      const self = { name: '艾夏拉', hp, maxHp: 1000, statuses: [], effects: [] };
      const target = { name: '靶子', hp: 1000, maxHp: 1000, statuses: [], effects: [] };
      return {
        self,
        target,
        foe: target,
        hook: 'afterAttack',
        random: () => rollVal,
        blocksStatus: () => false,
        log: () => {},
      };
    };

    // Full HP: 80% chance -> roll 0.85 fails
    const cFull = mkCtx(1000, 0.85);
    assert.equal(def.apply(cFull, [80, 8, 20, 5]), false);
    assert.equal(cFull.target.statuses.length, 0);

    // 40% HP lost (600/1000): 80 + 2*5 = 90% -> roll 0.85 succeeds, inflicts sleep (id 8)
    const cHurt = mkCtx(600, 0.85);
    assert.equal(def.apply(cHurt, [80, 8, 20, 5]), true);
    assert.ok(cHurt.target.statuses.some((s) => s.id === 8));
  });

  test('3896 crit guard helpers, BLOCKS_STAT_DOWN, and INTERCEPT_CRIT_GUARD', () => {
    const target = {
      monsterId: 3896,
      name: '伽玛星魂',
      hp: 1000,
      maxHp: 1000,
      traitState: {},
      statuses: [{ id: 8, turns: 2 }],
      effects: [],
    };
    assert.equal(hasGammaCritGuard(target), false);
    assert.equal(PRIMITIVES.gammaArmEntry({}, { self: target, state: { round: 1 }, approx: false }), true);
    assert.equal(hasGammaCritGuard(target), true);

    // BLOCKS_STAT_DOWN active in PvP only
    assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: target, battle: { boss: 0 } }), true);
    assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: target, battle: { boss: 1 } }), false);

    // INTERCEPT_CRIT_GUARD returns null in PvE
    assert.equal(
      queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, { target, state: { boss: 1 }, critSuppressed: false, log: () => {}, random: () => 0.5 }),
      undefined,
    );

    // critSuppressed=true returns guard marker without consuming
    const suppressedRes = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
      target, state: { boss: 0 }, critSuppressed: true, log: () => {}, random: () => 0.5,
    });
    assert.deepEqual(suppressedRes, { op: 'gammaCritGuard' });
    assert.equal(hasGammaCritGuard(target), true);

    // critSuppressed=false consumes guard, clears sleep, grants 3-turn overclock (id 26)
    const activeRes = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
      target, state: { boss: 0 }, critSuppressed: false, log: () => {}, random: () => 0.5,
    });
    assert.deepEqual(activeRes, { op: 'gammaCritGuard' });
    assert.equal(hasGammaCritGuard(target), false);
    assert.equal(target.statuses.some((s) => s.id === 8), false, 'previous status cleared');
    const oc = target.statuses.find((s) => s.id === 26);
    assert.ok(oc, 'overclock (id 26) granted');
    assert.equal(oc.turns, 3);
    assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: target, battle: { boss: 0 } }), false);
    assert.equal(consumeGammaCritGuard(target, () => {}, () => 0.5), false);
  });

  test('3896 ON_SKILL_USED_FINALLY emits afterAttackAttempt only for living 3896 attack moves', () => {
    const emitted = [];
    const gamma = { monsterId: 3896, hp: 500, traits: [{ hook: 'afterAttackAttempt' }] };
    const foe = { monsterId: 901, hp: 500 };
    const basePayload = {
      self: gamma,
      target: foe,
      side: 0,
      move: { Category: 1 },
      makeCtx: (who, other, extra) => ({ who, other, ...extra }),
      emitTrait: (hook, ctx, traits) => emitted.push({ hook, ctx, traits }),
    };

    runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, basePayload);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].hook, 'afterAttackAttempt');
    assert.equal(emitted[0].ctx.side, 0);

    // Status move, dead target, or wrong monsterId do not emit
    runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, { ...basePayload, move: { Category: 4 } });
    runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, { ...basePayload, target: { monsterId: 901, hp: 0 } });
    runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, { ...basePayload, self: { ...gamma, monsterId: 901 } });
    assert.equal(emitted.length, 1);
  });

  test('3896 primitives: gammaOverclockEndure, gammaHpDiffTrue, gammaSwitchLockTrigger', () => {
    // gammaOverclockEndure keeps 1 HP & preserves only overclock (id 26)
    const self = {
      monsterId: 3896,
      name: '伽玛星魂',
      hp: 500,
      maxHp: 1000,
      statuses: [{ id: 26, turns: 2 }, { id: 8, turns: 1 }],
      effects: [],
      traitState: {},
    };
    const endureCtx = { self, approx: false, surviveKeep: 0, log: () => {} };
    assert.equal(PRIMITIVES.gammaOverclockEndure({}, endureCtx), true);
    assert.equal(endureCtx.surviveKeep, 1);
    assert.deepEqual(self.statuses.map((s) => s.id), [26]);

    // gammaHpDiffTrue deals floor(|selfHp - foeHp| * 70 / 100) trueDamage
    const foe = { name: '靶子', hp: 1000, maxHp: 1000, statuses: [], effects: [] };
    const dealtLog = [];
    const diffCtx = {
      self: { name: '伽玛星魂', hp: 300, maxHp: 1000 },
      foe,
      approx: false,
      applyTrue: (_t, amt) => amt,
      damage: (_t, amt, meta) => { dealtLog.push({ amt, channel: meta.channel }); return amt; },
      log: () => {},
    };
    assert.equal(PRIMITIVES.gammaHpDiffTrue({ pct: 70 }, diffCtx), true);
    assert.deepEqual(dealtLog, [{ amt: 490, channel: 'trueDamage' }]);

    // gammaSwitchLockTrigger re-arms critGuard and transfers/clears own statuses
    const lockedSelf = {
      monsterId: 3896,
      name: '伽玛星魂',
      hp: 500,
      maxHp: 1000,
      statuses: [{ id: 17, turns: 1 }], // 瘫痪 (switch-locking)
      effects: [],
      traitState: { 'gamma:critGuard': { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 } },
    };
    const lockFoe = { name: '靶子', hp: 900, maxHp: 1000, statuses: [], effects: [] };
    const lockCtx = {
      self: lockedSelf,
      foe: lockFoe,
      state: { round: 2 },
      approx: false,
      random: () => 0.1,
      blocksStatus: () => false,
      log: () => {},
    };
    assert.equal(PRIMITIVES.gammaSwitchLockTrigger({}, lockCtx), true);
    assert.equal(hasGammaCritGuard(lockedSelf), true);
    assert.equal(lockedSelf.statuses.length, 0);
    assert.ok(lockFoe.statuses.some((s) => s.id === 17), 'foe should receive transferred paralysis');
  });

  test('3896 exclusive SEs: #1474, #1242, #1470, #1784', () => {
    // SE#1474
    assert.equal(EFFECT_SHAPE[1474], 'tn');
    const s1474 = { name: '伽玛星魂', effects: [] };
    assert.equal(SKILL_EFFECTS.get(1474).apply({ self: s1474, log: () => {} }, [3, 100]), true);
    assert.equal(s1474.effects[0].id, 1474);
    assert.equal(s1474.effects[0].turns, 3);
    assert.deepEqual(s1474.effects[0].spec, { op: 'onStatUpCleared', fixedPerStat: 100 });

    // SE#1242 (miss ramps chance & multiplier; hit resets and uses AMP_EXTRA)
    assert.equal(EFFECT_SHAPE[1242], 'cpcp');
    const f1242 = { name: '伽玛星魂', traitState: {} };
    const se1242 = SKILL_EFFECTS.get(1242);
    const missCtx = { self: f1242, random: () => 0.99, outgoingMul: 1, ampExtraMuls: [], log: () => {} };
    assert.equal(se1242.apply(missCtx, [20, 2, 10, 3]), false);
    assert.equal(f1242.traitState['ramp:1242'].n, 1);
    const hitCtx = { self: f1242, random: () => 0.25, outgoingMul: 1, ampExtraMuls: [], log: () => {} };
    assert.equal(se1242.apply(hitCtx, [20, 2, 10, 3]), true); // 20 + 10 = 30% -> 0.25 hits at 3x!
    assert.equal(f1242.traitState['ramp:1242'].n, 0);
    assert.equal(hitCtx.outgoingMul, 3);
    assert.deepEqual(hitCtx.ampExtraMuls, [3]);

    // SE#1470 (variable power from IV)
    assert.equal(EFFECT_SHAPE[1470], '');
    const se1470 = SKILL_EFFECTS.get(1470);
    const c31 = { self: { iv: 31 }, power: 0 };
    assert.equal(se1470.apply(c31, []), true);
    assert.equal(c31.power, 180);
    const c15 = { self: { iv: 15 }, power: 0 };
    assert.equal(se1470.apply(c15, []), true);
    assert.equal(c15.power, Math.floor((180 * 15) / 31));
    const cDef = { self: {}, power: 0 };
    assert.equal(se1470.apply(cDef, []), true);
    assert.equal(cDef.power, 180);

    // SE#1784 (nonCritBlock: movedFirst -> a[0] turns, movedSecond -> a[0]+1 turns)
    assert.equal(EFFECT_SHAPE[1784], 't');
    const se1784 = SKILL_EFFECTS.get(1784);
    const fFirst = { name: '伽玛星魂', effects: [] };
    se1784.apply({ self: fFirst, movedFirst: true, log: () => {} }, [1]);
    assert.equal(fFirst.effects[0].turns, 1);
    assert.equal(fFirst.effects[0].hits, 1);
    assert.deepEqual(fFirst.effects[0].spec, { op: 'nonCritBlock' });
    const fSecond = { name: '伽玛星魂', effects: [] };
    se1784.apply({ self: fSecond, movedFirst: false, log: () => {} }, [1]);
    assert.equal(fSecond.effects[0].turns, 2);
  });

  test('full battle smoke test & structuredClone safety for 3673 and 3896', () => {
    const state = createBattle({
      seed: 7,
      mode: 'experimental',
      boss: 0,
      teams: [
        [{ monsterId: 3673, soul: { mode: 'model', id: 'effectIcon:959' }, moveIds: [32340, 32336, 26275, 26274, 32341], stats: { ...BASE, spd: 250 } }],
        [{ monsterId: 3896, soul: { mode: 'model', id: 'effectIcon:1959' }, moveIds: [37872, 33462, 26810, 26809, 33463], stats: { ...BASE, spd: 200 } }],
      ],
    }, CUSTOM_DATA);

    // 3896 enters with gamma:critGuard armed
    assert.equal(hasGammaCritGuard(state.fighters[1]), true);

    // Step one turn and verify structuredClone succeeds cleanly
    const next = stepBattle(state, [32340, 37872], CUSTOM_DATA);
    const cloned = structuredClone(next);
    assert.equal(cloned.round, next.round);
    assert.ok(cloned.fighters[0].monsterId === 3673);
    assert.ok(cloned.fighters[1].monsterId === 3896);
  });
});
