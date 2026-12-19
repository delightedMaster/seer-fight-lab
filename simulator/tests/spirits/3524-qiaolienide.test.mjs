/**
 * Unit tests for #3524 乔列尼德(觉) (effectIcon:2005) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { STATUS_DEFS, applyStatus } from '../../statuses.mjs';
import {
  RULE_CHANNELS,
  registerSpiritPlugin,
  unregisterSoulCompiler,
  queryRuleAny,
  runRuleHooks,
  STAY_STATE_KEYS,
  runRegisteredOnLeave,
  listRules,
  listOnLeaveHandlers,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import {
  SKILL_EFFECTS,
  applySkillHook,
  attackMoveBlockedByAura,
  statusMoveBlockedByAura,
  skillEffectIgnoresAttack,
} from '../../effects/registry.mjs';
import {
  qiaolienide3524,
  QIAOLIENIDE_ID,
  QIAOLIENIDE_2005_SOUL,
  nimingLayers,
  gainNimingLayers,
  huangguLayers,
  gainHuangguLayers,
  hasQiaoCritGuard,
  consumeQiaoCritGuard,
  isEvolvingStatusDef,
} from '../../spirits/3524-qiaolienide.mjs';

registerSpiritPlugin(qiaolienide3524, { replace: true });

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

const QIAO_MOVES = [38076, 38075, 29142, 38074, 25892];
const DUMMY_MOVES = [37909, 29045, 29046, 37910];

function mkQiao(overrides = {}) {
  return {
    monsterId: QIAOLIENIDE_ID,
    soul: { mode: 'model', id: QIAOLIENIDE_2005_SOUL },
    moveIds: QIAO_MOVES,
    stats: { hp: 1136, atk: 610, def: 424, spAtk: 260, spDef: 424, spd: 486 },
    ...overrides,
  };
}

function mkDummy(overrides = {}) {
  return {
    monsterId: 4766,
    soul: { mode: 'off' },
    moveIds: DUMMY_MOVES,
    stats: { hp: 2500, atk: 420, def: 260, spAtk: 420, spDef: 260, spd: 200 },
    ...overrides,
  };
}

function mkFighter(name, overrides = {}) {
  return {
    name,
    monsterId: 4766,
    hp: 1000,
    maxHp: 1000,
    shield: 0,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    statuses: [],
    effects: [],
    traitState: {},
    traits: [],
    moves: [],
    ...overrides,
  };
}

function makeCtx(self, target, extra = {}) {
  const logs = [];
  const state = extra.state ?? { boss: 0, round: 1, fighters: [self, target], sideState: [{}, {}] };
  return {
    self,
    target,
    foe: target,
    state,
    round: state.round ?? 1,
    side: state.fighters?.indexOf(self) ?? 0,
    random: () => 0.1,
    log: (m) => logs.push(m),
    logs,
    canStage: () => true,
    blocksStatDown: () => false,
    blocksStatus: () => false,
    clearRound: (t) => {
      const before = (t.effects || []).length;
      t.effects = (t.effects || []).filter((e) => e.origin === 'soul' || e.countBased);
      return { cleared: before - t.effects.length, blocked: false };
    },
    damage: (t, amt) => {
      const loss = Math.min(t.hp, Math.max(0, Math.floor(amt)));
      t.hp -= loss;
      return loss;
    },
    applyPink: (_t, amt) => Math.max(0, Math.floor(amt)),
    heal: (t, amt) => {
      const g = Math.min(t.maxHp - t.hp, Math.max(0, Math.floor(amt)));
      t.hp += g;
      return g;
    },
    grantAttackImmune: (t, opts) => {
      if (opts.turns) t.attackImmuneTurns = Math.max(t.attackImmuneTurns ?? 0, opts.turns);
      if (opts.hits) t.attackImmuneHits = (t.attackImmuneHits ?? 0) + opts.hits;
    },
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. Plugin registration, exact 11 exclusive SEs, exported helpers & soul compilation
// ---------------------------------------------------------------------------
test('3524 plugin: registers exactly the 11 exclusive SideEffects and no shared/generic SEs', () => {
  const expected = [1234, 1289, 1837, 1930, 2329, 2330, 2331, 2332, 2333, 2334, 2337];
  const actual = Object.keys(qiaolienide3524.sideEffects).map(Number).sort((a, b) => a - b);
  assert.deepEqual(actual, expected);
  for (const id of expected) {
    assert.equal(SKILL_EFFECTS.has(id), true, `SE#${id} should be registered`);
  }
  const excluded = [2171, 2327, 872, 843, 191, 1239, 881, 837, 1568, 760, 885, 793, 1290];
  for (const id of excluded) {
    assert.equal(id in qiaolienide3524.sideEffects, false, `shared/generic SE#${id} must not be registered by 3524 plugin`);
  }
  assert.equal(listRules(RULE_CHANNELS.INTERCEPT_CRIT_GUARD).some((id) => id.includes('3524')), true);
  assert.equal(listRules(RULE_CHANNELS.DEFER_AFTER_FOE_ACTION).some((id) => id.includes('3524')), true);
  assert.equal(listRules(RULE_CHANNELS.ON_SKILL_USED_FINALLY).some((id) => id.includes('3524')), true);
  assert.equal(listOnLeaveHandlers().some((id) => id.includes('3524')), true);
});

test('3524 plugin: soul compiler compiles effectIcon:2005 text independently of meta-batch1', () => {
  const soulText = '登场时根据存活阵亡触发效果；逆命之威；荒古之慑（boss无效）';
  // Compile once while legacy meta-batch1 may still be loaded
  const r1 = compileSoulText(soulText);
  assert.equal(r1.supported, true);
  assert.deepEqual(r1.families, ['meta-qiaolienide-2005']);
  assert.equal(r1.rules.length, 10);
  // Ensure plugin compiler itself handles it without meta-batch1
  unregisterSoulCompiler('meta-batch1');
  const r2 = compileSoulText(soulText);
  assert.equal(r2.supported, true);
  assert.deepEqual(r2.families, ['meta-qiaolienide-2005']);
  assert.equal(r2.rules.some((r) => r.op === 'qiaolienideNimingPassive'), true);
  assert.equal(r2.rules.some((r) => r.hook === 'afterFoeAction'), true);
});

test('3524 plugin: stay state keys registered and helper functions behave accurately', () => {
  for (const k of ['qiao:clearRoundAtk', 'qiao:lastCat', 'mark:qiaoFirst', 'mark:qiaoSamePrio']) {
    assert.equal(STAY_STATE_KEYS.has(k), true, `stay key ${k} must be registered`);
  }

  const f = mkFighter('测试乔');
  assert.equal(nimingLayers(f), 0);
  assert.equal(gainNimingLayers(f, 3), 3);
  assert.equal(gainNimingLayers(f, 10), 2); // capped at 5
  assert.equal(nimingLayers(f), 5);

  assert.equal(huangguLayers(f), 0);
  assert.equal(gainHuangguLayers(f, 2), 2);
  assert.equal(gainHuangguLayers(f, 10), 3); // capped at 5
  assert.equal(huangguLayers(f), 5);

  assert.equal(isEvolvingStatusDef(STATUS_DEFS[13]), true);  // 感染
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[16]), true);  // 冰封
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[20]), true);  // 焚烬
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[21]), true);  // 诅咒
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[30]), true);  // 空定
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[26]), false); // 超频
  assert.equal(isEvolvingStatusDef(STATUS_DEFS[1]), false);  // 烧伤
  assert.equal(isEvolvingStatusDef(null), false);
});

// ---------------------------------------------------------------------------
// 2. onLeave handler: clears counter:huanggu and records huangguLeaveDmg in PvP
// ---------------------------------------------------------------------------
test('3524 onLeave: clears counter:huanggu and accumulates huangguLeaveDmg only in PvP', () => {
  const f = mkFighter('对手');
  const qiao = mkFighter('乔列尼德', { monsterId: QIAOLIENIDE_ID });
  gainHuangguLayers(f, 3);
  const pvpState = { boss: 0, fighters: [f, qiao], sideState: [{}, {}] };
  runRegisteredOnLeave(f, { state: pvpState, side: 0 });
  assert.equal(huangguLayers(f), 0);
  assert.equal('counter:huanggu' in f.traitState, false);
  assert.equal(pvpState.sideState[0].huangguLeaveDmg, 3);

  // Boss mode must clear counter without accumulating PvP leave damage
  gainHuangguLayers(f, 2);
  const bossState = { boss: 1, fighters: [f, qiao], sideState: [{}, {}] };
  runRegisteredOnLeave(f, { state: bossState, side: 0 });
  assert.equal(huangguLayers(f), 0);
  assert.equal(bossState.sideState[0].huangguLeaveDmg ?? 0, 0);
});

// ---------------------------------------------------------------------------
// 3. RuleCenter: INTERCEPT_CRIT_GUARD, DEFER_AFTER_FOE_ACTION, ON_SKILL_USED_FINALLY
// ---------------------------------------------------------------------------
test('3524 rules: INTERCEPT_CRIT_GUARD consumes guard, clears round effects, respects critSuppressed & boss', () => {
  const qiao = mkFighter('乔列尼德', { monsterId: QIAOLIENIDE_ID });
  qiao.traitState['qiao:critGuard'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };
  qiao.effects.push({ id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self' });
  const logs = [];

  assert.equal(hasQiaoCritGuard(qiao), true);
  // Boss battle does not trigger
  assert.equal(
    queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
      target: qiao, state: { boss: 1 }, critSuppressed: false, log: (m) => logs.push(m),
      clearRound: (t) => { const n = t.effects.length; t.effects = []; return { cleared: n }; },
    }),
    undefined,
  );
  // critSuppressed returns guard op without consuming
  const resSuppressed = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
    target: qiao, state: { boss: 0 }, critSuppressed: true, log: (m) => logs.push(m),
    clearRound: (t) => { const n = t.effects.length; t.effects = []; return { cleared: n }; },
  });
  assert.deepEqual(resSuppressed, { op: 'qiaoCritGuard' });
  assert.equal(qiao.traitState['qiao:critGuard'].n, 1);
  assert.equal(qiao.effects.length, 1);

  // Normal crit consumes guard and clears round effects
  const res = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
    target: qiao, state: { boss: 0 }, critSuppressed: false, log: (m) => logs.push(m),
    clearRound: (t) => { const n = t.effects.length; t.effects = []; return { cleared: n }; },
  });
  assert.deepEqual(res, { op: 'qiaoCritGuard' });
  assert.equal(hasQiaoCritGuard(qiao), false);
  assert.equal(qiao.effects.length, 0);

  // Once exhausted, returns undefined and consumeQiaoCritGuard returns false
  assert.equal(consumeQiaoCritGuard(qiao, () => {}, () => null), false);
  assert.equal(
    queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
      target: qiao, state: { boss: 0 }, critSuppressed: false, log: () => {}, clearRound: () => null,
    }),
    undefined,
  );
});

test('3524 rules: DEFER_AFTER_FOE_ACTION & ON_SKILL_USED_FINALLY defer and fire afterFoeAction', () => {
  const qiao = mkFighter('乔列尼德', { monsterId: QIAOLIENIDE_ID, traits: [{ hook: 'afterFoeAction', op: 'qiaolienideAfterFoeAction' }] });
  const foe = mkFighter('对手', { monsterId: 4766 });
  assert.equal(queryRuleAny(RULE_CHANNELS.DEFER_AFTER_FOE_ACTION, { defender: qiao }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.DEFER_AFTER_FOE_ACTION, { defender: foe }), false);

  const emitted = [];
  const fired = runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, {
    state: { boss: 0, round: 1 },
    self: foe,
    target: qiao,
    side: 1,
    makeCtx: (who, other, extra) => ({ who, other, ...extra }),
    emitTrait: (hook, ctx, traits) => emitted.push({ hook, ctx, traits }),
  });
  assert.equal(fired, true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].hook, 'afterFoeAction');
  assert.equal(emitted[0].ctx.who, qiao);
  assert.equal(emitted[0].ctx.other, foe);
  assert.equal(emitted[0].ctx.side, 0);

  // Dead 3524 or non-3524 does not trigger
  qiao.hp = 0;
  assert.equal(runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, {
    state: { boss: 0 }, self: foe, target: qiao, side: 1,
    makeCtx: () => ({}), emitTrait: (h) => emitted.push({ h }),
  }), false);
  assert.equal(emitted.length, 1);
});

test('3524 battle: first turn without lastCat grants 逆命之威 via ON_SKILL_USED_FINALLY', () => {
  const b = createBattle({ fighters: [mkQiao(), mkDummy()], boss: 0, seed: 11 }, data);
  assert.equal(nimingLayers(b.fighters[0]), 0);
  // Qiao uses status move 29142 while dummy acts with 29045
  const next = stepBattle(b, [29142, 29045], data);
  assert.equal(nimingLayers(next.fighters[0]), 1, `expected nimingLayers === 1 after round 1, got ${nimingLayers(next.fighters[0])}`);
  assert.equal(huangguLayers(next.fighters[1]), 1, 'SE#2329 should also attach 1 荒古之慑 when stage sum does not increase');
});

// ---------------------------------------------------------------------------
// 4. SE#1289 Gap Audit L118: single shared blockAnySkill aura
// ---------------------------------------------------------------------------
test('3524 SE#1289 (Gap Audit L118): grants ONE blockAnySkill aura that blocks attack OR status once and disappears', () => {
  // Case A: Opponent uses ATTACK move first -> blocked, aura removed, subsequent STATUS move NOT blocked
  {
    const self = mkFighter('乔列尼德', { stages: { atk: -1, def: 0, spAtk: 0, spDef: -2, spd: 0, accuracy: 0 } });
    const target = mkFighter('对手');
    const ctx = makeCtx(self, target);
    applySkillHook('afterAttack', [{ id: 1289, args: [1] }], ctx);

    assert.equal(self.stages.atk, 0);
    assert.equal(self.stages.spDef, 0);
    assert.equal(target.stages.atk, -2);
    assert.equal(target.stages.spDef, -4);
    assert.equal(target.effects.length, 1, 'must grant exactly ONE shared aura (not two separate)');
    assert.equal(target.effects[0].spec.op, 'blockAnySkill');
    assert.equal(target.effects[0].hits, 1);

    const logs = [];
    const blockedAtk = attackMoveBlockedByAura(target, { Name: '强力一击', Category: 1 }, (m) => logs.push(m), self);
    assert.equal(blockedAtk, true);
    assert.equal(target.effects.length, 0, 'aura must disappear immediately after blocking one attack');
    assert.equal(statusMoveBlockedByAura(target, { Name: '强化', Category: 4 }, () => 0.5, (m) => logs.push(m), self), false);
  }

  // Case B: Opponent uses STATUS move first -> blocked, aura removed, subsequent ATTACK move NOT blocked
  {
    const self = mkFighter('乔列尼德', { stages: { atk: 0, def: -1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 } });
    const target = mkFighter('对手');
    const ctx = makeCtx(self, target);
    applySkillHook('afterAttack', [{ id: 1289, args: [1] }], ctx);

    assert.equal(target.effects.length, 1);
    assert.equal(target.effects[0].spec.op, 'blockAnySkill');

    const logs = [];
    const blockedStatus = statusMoveBlockedByAura(target, { Name: '强化', Category: 4 }, () => 0.5, (m) => logs.push(m), self);
    assert.equal(blockedStatus, true);
    assert.equal(target.effects.length, 0, 'aura must disappear immediately after blocking one status move');
    assert.equal(attackMoveBlockedByAura(target, { Name: '强力一击', Category: 1 }, (m) => logs.push(m), self), false);
  }

  // Case C: No self drops -> does not grant aura
  {
    const self = mkFighter('乔列尼德');
    const target = mkFighter('对手');
    const ctx = makeCtx(self, target);
    applySkillHook('afterAttack', [{ id: 1289, args: [1] }], ctx);
    assert.equal(target.effects.length, 0);
  }
});

// ---------------------------------------------------------------------------
// 5. Exclusive SEs: 2334, 2329, 2330, 2331, 2332, 2333, 2337, 1234, 1837, 1930
// ---------------------------------------------------------------------------
test('3524 SE#2334: crit grants delayed attack immune (turns = a[0] + 1); non-crit does not', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手');
  applySkillHook('afterAttack', [{ id: 2334, args: [1] }], makeCtx(self, target, { crit: false }));
  assert.equal(self.attackImmuneTurns ?? 0, 0);

  applySkillHook('afterAttack', [{ id: 2334, args: [1] }], makeCtx(self, target, { crit: true }));
  assert.equal(self.attackImmuneTurns, 2);
});

test('3524 SE#2329: copies foe stages; sum gain -> +1 逆命之威, else -> +逆命之威 荒古之慑', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手', { stages: { atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 } });
  applySkillHook('afterAttack', [{ id: 2329, args: [] }], makeCtx(self, target));
  assert.equal(self.stages.atk, 2);
  assert.equal(self.stages.def, 1);
  assert.equal(nimingLayers(self), 1);
  assert.equal(huangguLayers(target), 0);

  // Equal stages -> sum does not increase -> inflicts nimingLayers (1) of huanggu on target
  applySkillHook('afterAttack', [{ id: 2329, args: [] }], makeCtx(self, target));
  assert.equal(nimingLayers(self), 1);
  assert.equal(huangguLayers(target), 1);
});

test('3524 SE#2330: deals a[0]% of prevRoundFixedDmg as percent damage', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手', { hp: 1000, maxHp: 1000 });
  const ctx = makeCtx(self, target, { state: { boss: 0, round: 2, prevRoundFixedDmg: 150, fighters: [self, target] } });
  applySkillHook('afterAttack', [{ id: 2330, args: [200] }], ctx);
  assert.equal(target.hp, 700); // 150 * 200% = 300
});

test('3524 SE#2331: ignoreAttackImmune flag set and clears foe round effects only when bypassed', () => {
  assert.equal(skillEffectIgnoresAttack([{ id: 2331, args: [] }]), true);

  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手', { effects: [{ id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self' }] });
  applySkillHook('skillEffect', [{ id: 2331, args: [] }], makeCtx(self, target, { ignoredAttackImmune: false }));
  assert.equal(target.effects.length, 1);

  applySkillHook('skillEffect', [{ id: 2331, args: [] }], makeCtx(self, target, { ignoredAttackImmune: true }));
  assert.equal(target.effects.length, 0);
});

test('3524 SE#2332: clears self statuses and applies delayed switchBlock to foe', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手');
  // No status -> no-op
  applySkillHook('afterAttack', [{ id: 2332, args: [2] }], makeCtx(self, target));
  assert.equal(target.effects.length, 0);

  applyStatus(self, 1, 2, () => {}, null, false, () => 0.1);
  assert.ok(self.statuses.length > 0);
  applySkillHook('afterAttack', [{ id: 2332, args: [2] }], makeCtx(self, target));
  assert.equal(self.statuses.length, 0);
  assert.ok(target.effects.some((e) => e.id === 2332 && e.spec?.op === 'switchBlock'));
});

test('3524 SE#2333: KO boosts maxHp by huanggu * a[0] and heals full; non-KO heals a[1]% of lost HP', () => {
  // KO branch
  {
    const self = mkFighter('乔列尼德', { hp: 300, maxHp: 1000 });
    const target = mkFighter('对手', { hp: 0, maxHp: 1000 });
    gainHuangguLayers(target, 3);
    applySkillHook('afterAttack', [{ id: 2333, args: [45, 45] }], makeCtx(self, target, { targetHpBefore: 200 }));
    assert.equal(self.maxHp, 1135); // 1000 + 3 * 45
    assert.equal(self.hp, 1135);
  }
  // Non-KO branch
  {
    const self = mkFighter('乔列尼德', { hp: 600, maxHp: 1000 });
    const target = mkFighter('对手', { hp: 500, maxHp: 1000 });
    applySkillHook('afterAttack', [{ id: 2333, args: [45, 45] }], makeCtx(self, target, { targetHpBefore: 700 }));
    assert.equal(self.maxHp, 1000);
    assert.equal(self.hp, 780); // 600 + floor(400 * 0.45) = 780
  }
});

test('3524 SE#2337: dealt > a[0] inflicts a[1] non-restricted statuses; dealt <= a[0] skips', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手');
  applySkillHook('afterAttack', [{ id: 2337, args: [300, 3] }], makeCtx(self, target, { dealt: 250 }));
  assert.equal(target.statuses.length, 0);

  let r = 0.05;
  const rng = () => { const v = r; r = (r + 0.17) % 1; return v; };
  applySkillHook('afterAttack', [{ id: 2337, args: [300, 3] }], makeCtx(self, target, { dealt: 400, random: rng }));
  assert.equal(target.statuses.length, 3);
});

test('3524 SE#1234: clears foe round effects on skillEffect and drops all foe stages by a[0]', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手', { effects: [{ id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self' }] });
  applySkillHook('skillEffect', [{ id: 1234, args: [1] }], makeCtx(self, target));
  assert.equal(target.effects.length, 0);
  assert.equal(target.stages.atk, -1);
  assert.equal(target.stages.spd, -1);

  // No round effects to clear -> stages unchanged
  const target2 = mkFighter('对手2');
  applySkillHook('skillEffect', [{ id: 1234, args: [1] }], makeCtx(self, target2));
  assert.equal(target2.stages.atk, 0);
});

test('3524 SE#1837: inflicts status when allowed; drops self all stages when status blocked', () => {
  const self = mkFighter('乔列尼德');
  const target = mkFighter('对手');
  applySkillHook('afterAttack', [{ id: 1837, args: [100, 31, 1] }], makeCtx(self, target, { blocksStatus: () => true }));
  assert.equal(self.stages.atk, -1);
  assert.equal(self.stages.def, -1);
  assert.equal(self.stages.spd, -1);

  const target2 = mkFighter('对手2');
  const self2 = mkFighter('乔列尼德2');
  applySkillHook('afterAttack', [{ id: 1837, args: [100, 31, 1] }], makeCtx(self2, target2));
  assert.equal(self2.stages.atk, 0);
  assert.ok(target2.statuses.length > 0);
});

test('3524 SE#1930: hitCount scales with priority up to max K', () => {
  const def = SKILL_EFFECTS.get(1930);
  assert.equal(typeof def?.hitCount, 'function');
  assert.equal(def.hitCount([1, 1, 5], () => 0, 0), 1);
  assert.equal(def.hitCount([1, 1, 5], () => 0, 2), 3);
  assert.equal(def.hitCount([1, 1, 5], () => 0, 9), 5);
});

// ---------------------------------------------------------------------------
// 6. structuredClone safety
// ---------------------------------------------------------------------------
test('3524 plugin: battle state with 3524 and SE#1289 aura is structuredClone-safe', () => {
  const b = createBattle({ fighters: [mkQiao(), mkDummy()], boss: 0, seed: 42 }, data);
  const next = stepBattle(b, [38076, wait], data);
  const qiao = next.fighters[0];
  const foe = next.fighters[1];
  qiao.stages.atk = -1;
  applySkillHook('afterAttack', [{ id: 1289, args: [1] }], makeCtx(qiao, foe, { state: next }));
  const cloned = structuredClone(next);
  assert.equal(cloned.fighters[0].monsterId, QIAOLIENIDE_ID);
  assert.equal(cloned.fighters[1].effects.some((e) => e.spec?.op === 'blockAnySkill'), true);
});
