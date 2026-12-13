/**
 * Phase 2 verification tests:
 *   1. Immutable read-only `DamageResult` semantics aligned with Seer rules
 *      (`docs/mechanics-reference/glossary/07-伤害类型.md` & `timings/时点一览.md`).
 *   2. Scoped state lifecycle registry (`skill` / `turn` / `stay` / `prefix` / migrated Batch 1–14 cleanups).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDamageResult,
  wasDamagePreventedOrResisted,
  wasDamageFullyAbsorbed,
} from '../../damage-result.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { PRIMITIVES } from '../../traits/index.mjs';
import {
  STAY_STATE_KEYS,
  STAY_STATE_PREFIXES,
  TURN_STATE_KEYS,
  SKILL_STATE_KEYS,
  registerStayStateKeys,
  registerStayStatePrefixes,
  registerTurnStateKeys,
  registerSkillStateKeys,
  ensureTraitState,
} from '../../traits/spirit-helpers.mjs';
import { applyChanneledDamageResult } from '../../effects/ops.mjs';

function makeMiniData() {
  const learn = [1001, 1002, 1003, 1004].map(ID => ({ ID, LearningLv: 1 }));
  return {
    monsters: [
      { ID: 1, DefName: '甲', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
      { ID: 2, DefName: '乙', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
    ],
    moves: [
      { ID: 1001, Name: '重击', Category: 1, Type: 1, Power: 150, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1002, Name: '轻击', Category: 1, Type: 1, Power: 40, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1003, Name: '蓄力', Category: 4, Type: 1, Power: 0, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
      { ID: 1004, Name: '防护', Category: 4, Type: 1, Power: 0, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0 },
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

test('createDamageResult returns frozen value object with semantic predicates', () => {
  const absorbed = createDamageResult({
    channel: 'percent', rawDamage: 300, preShieldAmount: 195, dealtDamage: 0, hpLoss: 0,
    barrierAbsorbed: 195, prevented: false, resisted: false, reason: 'barrier_absorbed',
  });
  assert.equal(Object.isFrozen(absorbed), true);
  assert.equal(wasDamagePreventedOrResisted(absorbed), false);
  assert.equal(wasDamageFullyAbsorbed(absorbed), true);

  const immune = createDamageResult({
    channel: 'percent', rawDamage: 300, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0,
    prevented: true, reason: 'immune',
  });
  assert.equal(wasDamagePreventedOrResisted(immune), true);
  assert.equal(wasDamageFullyAbsorbed(immune), false);

  const resisted = createDamageResult({
    channel: 'fixed', rawDamage: 300, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0,
    resisted: true, reason: 'resisted',
  });
  assert.equal(wasDamagePreventedOrResisted(resisted), true);
  assert.equal(wasDamageFullyAbsorbed(resisted), false);
});

test('pink DamageResult cleanly distinguishes barrier absorption from immunity and 100% resistance', () => {
  const data = makeMiniData();
  const captured = [];
  const primName = '__test_p2_pinkProbe';
  PRIMITIVES[primName] = (_node, ctx) => {
    const res = applyChanneledDamageResult(ctx, ctx.foe, 300, 'percent');
    captured.push(res);
  };

  try {
    // Case 1: Opponent has 500 barrier -> 100% absorbed by barrier (NOT prevented/resisted!)
    const s1 = createBattle({ seed: 11, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s1.fighters[0].traits = [{ hook: 'afterSkill', op: primName }];
    s1.fighters[1].barrier = 500;
    stepBattle(s1, [1003, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(Object.isFrozen(captured[0]), true);
    assert.equal(captured[0].channel, 'percent');
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].barrierAbsorbed, 300);
    assert.equal(captured[0].prevented, false);
    assert.equal(captured[0].resisted, false);
    assert.equal(captured[0].reason, 'barrier_absorbed');

    // Case 2a: Normal 35% percent-damage resistance clamps 300 -> 195, then barrier absorbs 195
    captured.length = 0;
    const s2a = createBattle({ seed: 12, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2, { resistance: { percent: 100 } })] }, data);
    s2a.fighters[0].traits = [{ hook: 'afterSkill', op: primName }];
    s2a.fighters[1].barrier = 500;
    stepBattle(s2a, [1003, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].preShieldAmount, 195);
    assert.equal(captured[0].barrierAbsorbed, 195);
    assert.equal(captured[0].resisted, false);
    assert.equal(captured[0].reason, 'barrier_absorbed');

    // Case 2b: 3291 瀚宇星皇 100% pink resistance -> resisted=true, barrierAbsorbed=0 (barrier untouched!)
    captured.length = 0;
    const xhData = makeMiniData();
    xhData.monsters.push({ ID: 3291, DefName: '瀚宇星皇', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: [1001, 1002, 1003, 1004].map(ID => ({ ID, LearningLv: 1 })) } });
    const s2b = createBattle({ seed: 120, mode: 'experimental', fighters: [makeFighter(1), makeFighter(3291)] }, xhData);
    s2b.fighters[0].traits = [{ hook: 'afterSkill', op: primName }];
    s2b.fighters[1].soul = { mode: 'model', id: 'effectIcon:622' };
    s2b.fighters[1].traits = [{ hook: 'onEntry', op: 'xinghuangOnEntry' }];
    s2b.fighters[1].barrier = 500;
    const n2b = stepBattle(s2b, [1003, 1003], xhData);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].barrierAbsorbed, 0);
    assert.equal(captured[0].resisted, true);
    assert.equal(captured[0].prevented, false);
    assert.equal(captured[0].reason, 'resisted');
    assert.equal(n2b.fighters[1].barrier, 500);

    // Case 3: Opponent has immunePink aura -> prevented=true, resisted=false, barrierAbsorbed=0
    captured.length = 0;
    const s3 = createBattle({ seed: 13, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s3.fighters[0].traits = [{ hook: 'afterSkill', op: primName }];
    s3.fighters[1].barrier = 500;
    s3.fighters[1].effects.push({ id: 9001, kind: 'turn', turns: 2, spec: { op: 'immunePink' } });
    stepBattle(s3, [1003, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].barrierAbsorbed, 0);
    assert.equal(captured[0].prevented, true);
    assert.equal(captured[0].resisted, false);
    assert.equal(captured[0].reason, 'immune');

    // Case 4: Partial barrier absorption (barrier=100 vs 300 dmg -> barrierAbsorbed=100, hpLoss=200)
    captured.length = 0;
    const s4 = createBattle({ seed: 14, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s4.fighters[0].traits = [{ hook: 'afterSkill', op: primName }];
    s4.fighters[1].barrier = 100;
    stepBattle(s4, [1003, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].barrierAbsorbed, 100);
    assert.equal(captured[0].hpLoss, 200);
    assert.equal(captured[0].dealtDamage, 200);
    assert.equal(captured[0].preShieldAmount, 300);
    assert.equal(captured[0].reason, 'ok');
  } finally {
    delete PRIMITIVES[primName];
  }
});

test('red attack DamageResult exposes shieldAbsorbed, preShieldAmount, hpLoss, and blocked status on afterAttack', () => {
  const data = makeMiniData();
  const captured = [];
  const primName = '__test_p2_redProbe';
  PRIMITIVES[primName] = (_node, ctx) => {
    if (ctx.damageResult) captured.push(ctx.damageResult);
  };

  try {
    // Case 1: Partial shield absorption on red hit
    const s1 = createBattle({ seed: 21, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s1.fighters[0].traits = [{ hook: 'afterAttack', op: primName }];
    s1.fighters[1].shield = 100;
    stepBattle(s1, [1001, 1003], data);

    assert.equal(captured.length, 1);
    const r1 = captured[0];
    assert.equal(Object.isFrozen(r1), true);
    assert.equal(r1.channel, 'red');
    assert.equal(r1.shieldAbsorbed, 100);
    assert.equal(r1.preShieldAmount - r1.shieldAbsorbed, r1.dealtDamage);
    assert.equal(r1.hpLoss, r1.dealtDamage);
    assert.equal(r1.prevented, false);
    assert.equal(r1.reason, 'ok');

    // Case 2: Full shield absorption (shield=9999 -> shieldAbsorbed === preShieldAmount, hpLoss=0, prevented=false)
    captured.length = 0;
    const s2 = createBattle({ seed: 22, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s2.fighters[0].traits = [{ hook: 'afterAttack', op: primName }];
    s2.fighters[1].shield = 9999;
    stepBattle(s2, [1001, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].shieldAbsorbed, captured[0].preShieldAmount);
    assert.ok(captured[0].shieldAbsorbed > 0);
    assert.equal(captured[0].prevented, false);
    assert.equal(captured[0].reason, 'shield_absorbed');

    // Case 3: Attack damage immune -> prevented=true, blockedAmount>0, shield untouched
    captured.length = 0;
    const s3 = createBattle({ seed: 23, mode: 'experimental', fighters: [makeFighter(1), makeFighter(2)] }, data);
    s3.fighters[0].traits = [{ hook: 'afterAttack', op: primName }];
    s3.fighters[1].attackDamageImmuneHits = 1;
    s3.fighters[1].shield = 500;
    const n3 = stepBattle(s3, [1001, 1003], data);

    assert.equal(captured.length, 1);
    assert.equal(captured[0].hpLoss, 0);
    assert.equal(captured[0].shieldAbsorbed, 0);
    assert.equal(captured[0].prevented, true);
    assert.ok(captured[0].blockedAmount > 0);
    assert.equal(captured[0].reason, 'blocked');
    assert.equal(n3.fighters[1].shield, 500);
  } finally {
    delete PRIMITIVES[primName];
  }
});

test('scoped state lifecycle registry auto-clears skill, turn, stay, prefix, and migrated conditional Batch 1–14 keys', () => {
  const data = makeMiniData();
  const kSkill = '__test_p2:skill';
  const kTurn = '__test_p2:turn';
  const kStay = '__test_p2:stay';
  const kPrefix = '__test_p2_pfx:';
  const primSet = '__test_p2_setScopes';
  let sawSkillBeforeEnd = false;

  registerSkillStateKeys(kSkill);
  registerTurnStateKeys(kTurn);
  registerStayStateKeys(kStay);
  registerStayStatePrefixes(kPrefix);
  PRIMITIVES[primSet] = (_node, ctx) => {
    const ts = ensureTraitState(ctx.self);
    ts[kSkill] = 1;
    ts[kTurn] = 2;
    ts[kStay] = 3;
    ts[`${kPrefix}123`] = 4;
    sawSkillBeforeEnd = ts[kSkill] === 1;
  };

  try {
    // 1) Skill & turn scope cleanup within one battle round
    const st1 = createBattle(
      { seed: 31, mode: 'experimental', teams: [[makeFighter(1), makeFighter(2)], [makeFighter(1), makeFighter(2)]] },
      data,
    );
    st1.fighters[0].traits = [{ hook: 'afterSkill', op: primSet }];
    const afterR1 = stepBattle(st1, [1003, 1003], data);
    assert.equal(sawSkillBeforeEnd, true);
    assert.equal(afterR1.fighters[0].traitState[kSkill], undefined, 'skill-scoped key must clear at end of skill');
    assert.equal(afterR1.fighters[0].traitState[kTurn], undefined, 'turn-scoped key must clear at end of round');
    assert.equal(afterR1.fighters[0].traitState[kStay], 3, 'stay-scoped key must persist while on field');
    assert.equal(afterR1.fighters[0].traitState[`${kPrefix}123`], 4, 'stay-prefix key must persist while on field');

    // 2) Switch-out clears stay keys, stay prefixes, AND migrated Batch 1–14 keys while honoring threshold persistence
    const ts = ensureTraitState(afterR1.fighters[0]);
    ts['se906:31140'] = 2;
    ts['sate:dust'] = { k: 'counter', n: 3 };
    ts['puniXuwu'] = 1;
    ts['canglan:eternalWater'] = { k: 'counter', n: 7 }; // <8 -> should clear on switch
    ts['counter:ningjie'] = { k: 'counter', n: 5 };      // >=5 -> MUST persist on switch!

    const afterSw = stepBattle(afterR1, [{ type: 'switch', slot: 1 }, 1003], data);
    const bench = afterSw.teams[0][0];
    assert.equal(bench.traitState[kStay], undefined);
    assert.equal(bench.traitState[`${kPrefix}123`], undefined);
    assert.equal(bench.traitState['se906:31140'], undefined);
    assert.equal(bench.traitState['sate:dust'], undefined);
    assert.equal(bench.traitState['puniXuwu'], undefined);
    assert.equal(bench.traitState['canglan:eternalWater'], undefined, 'eternalWater < 8 must clear on switch-out');
    assert.equal(bench.traitState['counter:ningjie']?.n, 5, 'ningjie >= 5 must persist across switch-out');
  } finally {
    STAY_STATE_KEYS.delete(kStay);
    STAY_STATE_PREFIXES.delete(kPrefix);
    TURN_STATE_KEYS.delete(kTurn);
    SKILL_STATE_KEYS.delete(kSkill);
    delete PRIMITIVES[primSet];
  }
});
