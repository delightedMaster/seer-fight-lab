// Consolidated test suite: battle-order.test.mjs, types.test.mjs, guards.test.mjs, round-effects.test.mjs, statuses.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, createRoundEffect, actingOrder, challengerOf, roundStartSides, previewTurnOrder, bothForcedFirst, forcedTierOf, support, experimentalPlan, effectiveness, combineRelation, stabMultiplier, addShield, addBarrier, clearShieldBarrier, grantAttackImmune, grantAttackDamageImmune, grantMustCrit, applyIncomingAttack, applyPinkDamage, applyTrueDamage, critChance, takeMustCrit, applyCritDefenseBreak, tickGuardTimers, parseEffects, clearRoundEffects, hasRoundProtect, canApplyStageChange, tickRoundEffects, RULE_VERSION, attackStat, defenseStat} from '../../engine.mjs';
import {procRoundStartSkillEffects} from '../../effects/registry.mjs';
import {FIRST_TIER} from '../../effects/conditional-crit-priority.mjs';
import {describeMoveEffects} from '../../effects/validation.mjs';
import {expectedDamage} from '../../strategy.mjs';
import {FIRE_TYPE_ID, isFireTypeId, applyStatus, addWeaknessLayer, isControlled, hasStatusImmunity, hasPriorityBlock, blocksFifthSkill, tickStatusesOnOpponentActionStart, tickStatusesOnRoundEnd, tickStatusDurations, maybeWakeFromSleep, maybeConvertFlammable, modifyAccuracyForStatus, modifyOutgoingPowerForStatus, modifyIncomingAttackForStatus, blindCancelsAttack, shishenCancelsStatusMove, tryInflictFromEffect} from '../../statuses.mjs';
import {compileSoulText} from '../../souls/compile.mjs';

describe('battle-order', () => {
// Challenger identity and same-node order (#34, #35). Synthetic data; no seer-data-lab checkout needed.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const mv = (ID, o = {}) => ({ID, Name: 'm' + ID, Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...o});
const MOVES = [mv(1), mv(2, {Category: 4, Power: 0, SideEffect: [39], SideEffectArg: [100, 5]}), mv(3, {Category: 4, Power: 0}), mv(4)];
const data = {moves: MOVES, effects: [], types: [{id: 1, en: ['normal']}],
  relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
  monsters: [901, 902].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
const battle = (extra = {}) => createBattle({seed: 10, ...extra, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, data);
const HP = {type: 'item', item: 'hp'};

test('challenger defaults to the seed parity and does not consume battle RNG', () => {
  assert.equal(battle({seed: 10}).challenger, 0);
  assert.equal(battle({seed: 11}).challenger, 1);
  assert.equal(battle({seed: 10}).rng, 10);
  assert.equal(battle({challenger: 1}).challenger, 1);
  assert.equal(cloneBattleState(battle({challenger: 1})).challenger, 1);
  for (const bad of [2, -1, '1', 0.5]) assert.throws(() => battle({challenger: bad}), {message: '挑战方需为 0 或 1'});
});

test('challengerOf treats old states without the field as side 0; round start runs the challenged side first', () => {
  assert.equal(challengerOf({}), 0);
  assert.deepEqual(roundStartSides({challenger: 0}), [1, 0]);
  assert.deepEqual(roundStartSides({challenger: 1}), [0, 1]);
});

test('both sides using items: the challenger resolves first', () => {
  for (const c of [0, 1]) {
    const s = stepBattle(battle({challenger: c}), [HP, HP], data);
    const first = s.events.find(e => e.item === 'hp');
    assert.equal(first.side, c);
    assert.equal(previewTurnOrder(battle({challenger: c}), [HP, HP], data).first, c);
  }
  assert.deepEqual(actingOrder(0, 0, 1, 1, true, 0, 1), [1, 0]);
  assert.deepEqual(actingOrder(0, 0, 1, 1, true, 0, 0), [0, 1]);
});

test('effect 39 (龙族秘咒 PP drop) resolves at skillEffect in action order, not pre-turn roundStart', () => {
  const s = stepBattle(battle(), [2, 3], data);
  const texts = s.events.map(e => e.text);
  const drop = texts.findIndex(t => t.includes('PP 减少了 5 点'));
  const firstUse = texts.findIndex(t => t.includes('使用「'));
  assert.ok(firstUse >= 0 && drop > firstUse, texts.join('\n'));
  // A slower caster of SE#39 does NOT interrupt a faster foe with 1 PP remaining.
  const bSlow = battle();
  bSlow.fighters[0].stats.spd = 50;
  bSlow.fighters[1].stats.spd = 200;
  bSlow.fighters[1].moves.forEach(m => { m.pp = 1; });
  const rSlow = stepBattle(bSlow, [2, 1], data);
  assert.ok(rSlow.fighters[0].hp < bSlow.fighters[0].hp, 'faster foe should still land its 1-PP attack');
  assert.ok(rSlow.fighters[1].moves.every(m => m.pp === 0), 'slower SE#39 still drains PP when it acts');
});

test('effect 39 skips a blocked (controlled) caster and procRoundStartSkillEffects is a no-op for SE#39', () => {
  const calls = [];
  const fs = [{name: 'A', hp: 1, moves: []}, {name: 'B', hp: 1, moves: []}];
  const move = MOVES[1];
  procRoundStartSkillEffects(fs, [move, move], (self, target) => ({self, target, random: () => 0, log: t => calls.push(t)}),
    data, null, [1, 0], () => false);
  assert.deepEqual(calls, [], 'SE#39 must not trigger in procRoundStartSkillEffects');
  const bCtrl = battle();
  applyStatus(bCtrl.fighters[0], 6, 2, () => {});
  const rCtrl = stepBattle(bCtrl, [2, 3], data);
  assert.equal(rCtrl.fighters[1].moves[0].pp, 20, 'controlled caster must not trigger SE#39 PP drain');
});

test('skillEffect timing (时点一览 §5.1): 180 clears foe round-based on-hit reflect (462) before damage, while count-based reflect (855) still resolves before attacker afterAttack', () => {
  // 1) 180 在「技能效果时点（伤害前）」结算，先断掉对手的回合类受击触发 462，本次攻击不吃 462 反弹。
  const moves = [
    mv(1, {SideEffect: [180]}),
    mv(2, {Category: 4, Power: 0, SideEffect: [462], SideEffectArg: [3, 100]}),
    mv(3, {Category: 4, Power: 0}),
    mv(4, {Category: 4, Power: 0, SideEffect: [855], SideEffectArg: [100]}),
  ];
  const d = {...data, moves};
  let s = createBattle({seed: 10, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
  s = stepBattle(s, [3, 2], d);
  s = stepBattle(s, [1, 3], d);
  const texts = s.events.filter(e => e.round === 2).map(e => e.text);
  const cleared = texts.findIndex(t => t.includes('回合类效果被消除'));
  const hitIdx = texts.findIndex(t => t.includes('受到') && t.includes('点伤害'));
  assert.ok(cleared >= 0 && hitIdx > cleared, texts.join('\n'));
  assert.equal(texts.some(t => t.includes('受到 100 点固定伤害')), false, '462 should be cleared in skillEffect before hit trigger');
  assert.equal(s.fighters[0].hp, 1000);

  // 2) 攻击方机制（同一时点被动先于主动）：855 为次数类（不被 180 清除），仍在行动后先于攻方 afterAttack 结算。
  const moves2 = [
    mv(1, {SideEffect: [180, 466], SideEffectArg: [50]}),
    mv(2, {Category: 4, Power: 0}),
    mv(3, {Category: 4, Power: 0}),
    mv(4, {Category: 4, Power: 0, SideEffect: [855], SideEffectArg: [100]}),
  ];
  const d2 = {...data, moves: moves2};
  let s2 = createBattle({seed: 10, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d2);
  s2.fighters[0].hp = 900;
  s2 = stepBattle(s2, [2, 4], d2);
  s2 = stepBattle(s2, [1, 2], d2);
  const texts2 = s2.events.filter(e => e.round === 2).map(e => e.text);
  const reflectIdx = texts2.findIndex(t => t.includes('反射真实伤害'));
  const healIdx = texts2.findIndex(t => t.includes('恢复') && t.includes('点体力'));
  assert.ok(reflectIdx >= 0 && healIdx > reflectIdx, `count-based 855 reflect must precede attacker afterAttack heal:\n${texts2.join('\n')}`);
});

test('skillEffect timing (Issue #39): 180 strips round-based reduction/cap/block before damage, respects 821, preserves count-based guards and lion helm', () => {
  const moves = [
    mv(1, {Power: 100, SideEffect: [180]}),
    mv(2, {Power: 100}),
    mv(3, {Category: 4, Power: 0}),
    mv(4, {Category: 4, Power: 0}),
  ];
  const d = {...data, moves};
  const makeState = () => createBattle({seed: 10, fighters: [901, 902].map((id, idx) => ({monsterId: id, stats: {...BASE, spd: idx ? 80 : 120}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);

  const plain = stepBattle(makeState(), [2, 3], d);
  const plainDmg = 1000 - plain.fighters[1].hp;
  assert.ok(plainDmg > 60);

  // 1) 回合类减伤(50/491)、锁伤(125)、挡伤(576) 在 180 技效时被清除，本次打出全额伤害
  const sClear = makeState();
  sClear.fighters[1].effects.push(
    createRoundEffect(50, [2]),
    {id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}},
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 10}},
    {id: 576, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', immuneBelow: 999}},
  );
  const rClear = stepBattle(sClear, [1, 3], d);
  assert.equal(1000 - rClear.fighters[1].hp, plainDmg, '180 must strip round-based defenses before damage pipeline');

  // 2) 对手挂 821 回合保护时，180 消除失败，回合类锁伤(125:10) 照常生效
  const sProt = makeState();
  sProt.fighters[1].effects.push(
    createRoundEffect(821, [2], {movedFirst: true}),
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 10}},
  );
  const rProt = stepBattle(sProt, [1, 3], d);
  assert.equal(1000 - rProt.fighters[1].hp, 10, '821 protects round defenses from 180');

  // 3) 次数类(46 抵挡1次 / 1265 下1次减伤50%) 不被 180 清除
  const sCount = makeState();
  sCount.fighters[1].effects.push(createRoundEffect(46, [1]));
  const rCount = stepBattle(sCount, [1, 3], d);
  assert.equal(1000 - rCount.fighters[1].hp, 0, 'count-based 46 must survive 180 and block damage');

  // 4) 狮盔（命中时无效攻击）早于技效时：攻击技带 180 打不穿狮盔，也不会消除对手回合类效果
  const sHelm = makeState();
  sHelm.fighters[1].effects.push(
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 10}},
  );
  sHelm.fighters[0].effects.push({id: 792, kind: 'turn', turns: 1, spec: {op: 'blockAttack'}});
  const rHelm = stepBattle(sHelm, [1, 3], d);
  assert.equal(1000 - rHelm.fighters[1].hp, 0, '180 attack move cannot bypass attack-move block (狮盔)');
  assert.ok(rHelm.fighters[1].effects.some(e => e.id === 125), 'blocked attack move must not execute skillEffect 180');
});

test('on-hit timing (时点一览 §5.1): sleep wakes on hit before skillEffect/damage, and convertAttackDamage (128) runs in BLOCK before shields', () => {
  // 1) 受击解睡早于技效时：对手处于睡眠时，攻击命中即打醒，afterAttack 判无异常(1046)能感知到睡眠已解除
  const moves = [
    mv(1, {Power: 100}),
    mv(2, {Category: 4, Power: 0, SideEffect: [128], SideEffectArg: [2]}),
    mv(3, {Category: 4, Power: 0}),
    mv(4, {Power: 100, SideEffect: [180]}),
  ];
  const d = {...data, moves};
  const sSleep = createBattle({seed: 10, fighters: [901, 902].map((id, idx) => ({monsterId: id, stats: {...BASE, spd: idx ? 80 : 120}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
  sSleep.fighters[1].statuses.push({id: 8, turns: 2});
  const rSleep = stepBattle(sSleep, [1, 3], d);
  const sleepTexts = rSleep.events.filter(e => e.round === 1).map(e => e.text);
  const wakeIdx = sleepTexts.findIndex(t => t.includes('睡眠被攻击解除'));
  const dmgIdx = sleepTexts.findIndex(t => t.includes('受到') && t.includes('点伤害'));
  assert.ok(wakeIdx >= 0 && dmgIdx > wakeIdx, `sleep must wake on hit before damage:\n${sleepTexts.join('\n')}`);

  // 2) 伤转体(128) 在规范挡伤时点（早于护盾结算）：带护盾受击时直接转体，护盾不消耗；遇 180 则先被断掉，正常扣护盾
  const sConv = createBattle({seed: 10, fighters: [901, 902].map((id, idx) => ({monsterId: id, stats: {...BASE, spd: idx ? 120 : 80}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
  sConv.fighters[1].hp = 500;
  sConv.fighters[1].shield = 200;
  const rConv = stepBattle(sConv, [1, 2], d);
  assert.ok(rConv.fighters[1].hp > 500, '128 converts attack damage to HP');
  assert.equal(rConv.fighters[1].shield, 200, '128 runs in BLOCK before FINAL_CORRECT shields, so shield is untouched');

  const sConvBroken = createBattle({seed: 10, fighters: [901, 902].map((id, idx) => ({monsterId: id, stats: {...BASE, spd: idx ? 120 : 80}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
  sConvBroken.fighters[1].hp = 500;
  sConvBroken.fighters[1].shield = 200;
  const rConvBroken = stepBattle(sConvBroken, [4, 2], d);
  assert.equal(rConvBroken.fighters[1].hp, 500, '180 clears 128 before damage, so shield absorbs the hit instead of healing');
  assert.ok(rConvBroken.fighters[1].shield < 200, 'shield absorbs hit once 128 is cleared in skillEffect');
});

// #34 skill timing fixes.
const duel = (moves, setup = s => s) => {
  const d = {...data, moves};
  return {d, s: setup(createBattle({seed: 10, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d))};
};

test('effects 4 / 5 (技能使用成功时 改变能力等级) also resolve on a miss', () => {
  const {d, s} = duel([mv(1, {MustHit: 0, Accuracy: 0, SideEffect: [4, 5], SideEffectArg: [0, 100, 1, 1, 100, -1]}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4)]);
  const after = stepBattle(s, [1, 2], d);
  assert.ok(after.events.some(e => e.text === '未命中'));
  assert.equal(after.fighters[0].stages.atk, 1);
  assert.equal(after.fighters[1].stages.def, -1);
});

test('stat steal (425, 1180) resolves before the damage of the same attack', () => {
  for (const [id, args] of [[425, [1, -2]], [1180, [1]]]) {
    const {d, s} = duel([mv(1, {SideEffect: [id], SideEffectArg: args}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4)], st => {
      for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']) st.fighters[1].stages[k] = 2;
      return st;
    });
    const texts = stepBattle(s, [1, 2], d).events.map(e => e.text);
    const steal = texts.findIndex(t => /吸取|[+-]2$/.test(t));
    const hit = texts.findIndex(t => t.includes('点伤害'));
    assert.ok(steal >= 0 && hit > steal, `${id}\n${texts.join('\n')}`);
  }
});

test('1180: the 必定致命 grant is not spent on the attack that stole', () => {
  const {d, s} = duel([mv(1, {SideEffect: [1180], SideEffectArg: [1]}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4)], st => {
    st.fighters[1].stages.atk = 2; return st;
  });
  const after = stepBattle(s, [1, 2], d);
  assert.ok(after.events.some(e => e.text.includes('能力提升被吸取')));
  assert.ok(after.fighters[0].mustCritTurns > 0, 'grant survives the stealing attack');
  assert.equal(after.fighters[0].stole1180, undefined);
});

test('821 adds a round only when applied by the second mover', () => {
  assert.equal(createRoundEffect(821, [2]).turns, 3);
  assert.equal(createRoundEffect(821, [2], {movedFirst: false}).turns, 3);
  assert.equal(createRoundEffect(821, [2], {movedFirst: true}).turns, 2);
  assert.equal(createRoundEffect(44, [2], {movedFirst: false}).turns, 2);
});

// Both sides 必先 (694) at the same level: the challenged side acts first, regardless of 先制 and speed (华尔兹).
test('both sides forced-first: the challenged side acts first, speed and priority ignored, no tie roll', () => {
  const forced = {id: 694, kind: 'turn', turns: 3, spec: {op: 'forceFirst'}};
  for (const c of [0, 1]) for (const fasterSide of [0, 1]) {
    const moves = [mv(1, {Priority: fasterSide === 0 ? 2 : 0}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4, {Priority: fasterSide === 1 ? 2 : 0})];
    const d = {...data, moves};
    const s = createBattle({seed: 10, challenger: c, fighters: [901, 902].map((id, i) => ({monsterId: id,
      stats: {...BASE, spd: i === fasterSide ? 200 : 50}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
    for (const f of s.fighters) f.effects.push({...forced});
    const next = stepBattle(s, [1, 4], d);
    const first = next.events.find(e => e.moveId != null);
    assert.equal(first.side, 1 - c, `challenger ${c}, faster ${fasterSide}`);
    assert.equal(previewTurnOrder(s, [1, 4], d).first, 1 - c);
  }
  assert.equal(bothForcedFirst(1000, 1002), true);
  assert.equal(bothForcedFirst(1000, 0), false);
  assert.equal(bothForcedFirst(Infinity, Infinity), false);
  assert.deepEqual(actingOrder(1001, 1000, 1, 99, false, 0, 0), [1, 0]);
});

// 必先 tiers (PVE 百科 list): a higher tier acts first whatever the roles, speed and ordinary priority.
test('different 必先 tiers: the higher tier acts first; same tier falls back to the challenged side', () => {
  const aura = tier => ({id: 694, kind: 'turn', turns: 3, spec: {op: 'forceFirst', attacksOnly: true, tier}});
  const run = (tiers, c, fasterSide) => {
    const moves = [mv(1, {Priority: fasterSide === 0 ? 3 : 0}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4, {Priority: fasterSide === 1 ? 3 : 0})];
    const d = {...data, moves};
    const s = createBattle({seed: 10, challenger: c, fighters: [901, 902].map((id, i) => ({monsterId: id,
      stats: {...BASE, spd: i === fasterSide ? 200 : 50}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
    tiers.forEach((t, i) => { if (t) s.fighters[i].effects.push(aura(t)); });
    return stepBattle(s, [1, 4], d).events.find(e => e.moveId != null).side;
  };
  for (const c of [0, 1]) for (const fasterSide of [0, 1]) {
    assert.equal(run([FIRST_TIER.statusNextRound, FIRST_TIER.attackNextRound], c, fasterSide), 0);
    assert.equal(run([FIRST_TIER.below250, FIRST_TIER.soul], c, fasterSide), 1);
    assert.equal(run([FIRST_TIER.attackNextRound, FIRST_TIER.attackNextRound], c, fasterSide), 1 - c);
  }
  assert.equal(forcedTierOf(FIRST_TIER.soul * 1000 - 6), FIRST_TIER.soul);
  assert.equal(forcedTierOf(300), 0, '小翅膀 is 先制 +300, not 必先');
});

test('694 granted by a status skill is 属性下回合无条件必先; by an attack, 攻击下回合无条件必先', () => {
  for (const [category, tier] of [[4, FIRST_TIER.statusNextRound], [1, FIRST_TIER.attackNextRound]]) {
    const moves = [mv(1, {Category: category, Power: category === 4 ? 0 : 40, SideEffect: [694], SideEffectArg: [2]}), mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4)];
    const d = {...data, moves};
    const s = createBattle({seed: 10, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
    const next = stepBattle(s, [1, 2], d);
    assert.equal(next.fighters[0].effects.find(e => e.id === 694)?.spec.tier, tier);
    assert.ok(next.events.some(e => e.text.includes('下 2 回合攻击必定先出手') && !e.text.includes('下N回合')));
  }
});
});

describe('types', () => {
// Published single-type edges used by the examples below. Missing pairs throw.
const pairs = {
  holy: {electric:2, fire:2},
  electric: {ground:0, shadow:2, fire:1},
  fire: {water:0.5, dark:1},
  psychic: {electric:1, fire:1},
  dimension: {ground:1, shadow:0},
  fight: {ice:2, dragon:2, water:1, dark:0.5, fire:1},
  dragon: {ice:2, dragon:2},
  light: {grass:0, psychic:2},
  water: {fire:2, fight:1, dark:1},
  dark: {fire:1, fight:1, water:1},
};
const singles = Object.keys(pairs);
const defendersOnly = ['ground', 'shadow', 'ice', 'grass'];
let nextId = 1;
const idOf = new Map([...singles, ...defendersOnly].map(name => [name, nextId++]));
const dual = (a, b) => {
  const id = nextId++;
  idOf.set(a + '+' + b, id);
  return id;
};
dual('electric', 'fire');
dual('dimension', 'electric');
dual('holy', 'psychic');
dual('ground', 'shadow');
dual('fight', 'dragon');
dual('ice', 'dragon');
dual('grass', 'psychic');
dual('water', 'dark');
dual('fight', 'fire');
const types = [
  ...[...singles, ...defendersOnly].map(name => ({id: idOf.get(name), en: [name]})),
  ...[...idOf.keys()].filter(name => name.includes('+')).map(name => ({id: idOf.get(name), en: name.split('+')})),
];
const relations = singles.map(name => ({
  type: name,
  Opponent: Object.entries(pairs[name]).map(([type, multiple]) => ({type, multiple})),
}));
const chart = {types, relations};

test('combineRelation is the client divisor: 4, quarter-sum, or average', () => {
  assert.equal(combineRelation(2, 2), 4);
  assert.equal(combineRelation(0, 2), 0.5);
  assert.equal(combineRelation(0.5, 0), 0.125);
  assert.equal(combineRelation(2, 1), 1.5);
  assert.equal(combineRelation(1, 0.5), 0.75);
});

test('published dual-type examples match the defender-first client rule', () => {
  // BWiki PVE概论: 光 vs 草·超能, 光对草 0、对超能 2 → (0+2)/4 = 0.5
  assert.equal(effectiveness(idOf.get('light'), idOf.get('grass+psychic'), chart), 0.5);
  // Bilibili cv6206519 / 773游戏 / 百度百科
  assert.equal(effectiveness(idOf.get('holy'), idOf.get('electric+fire'), chart), 4);
  assert.equal(effectiveness(idOf.get('dimension+electric'), idOf.get('ground'), chart), 0.25);
  assert.equal(effectiveness(idOf.get('holy+psychic'), idOf.get('electric'), chart), 1.5);
  // Splitting the attacker first would yield 2.5. The articles call that wrong.
  assert.equal(effectiveness(idOf.get('holy+psychic'), idOf.get('electric+fire'), chart), 1.5);
  assert.equal(effectiveness(idOf.get('dimension+electric'), idOf.get('ground+shadow'), chart), 0.375);
  assert.equal(effectiveness(idOf.get('fight+dragon'), idOf.get('ice+dragon'), chart), 4);
  // 7k7k 2011: 水暗打火 1.5；水暗打战斗火 1.25；战斗火打水暗 0.75
  assert.equal(effectiveness(idOf.get('water+dark'), idOf.get('fire'), chart), 1.5);
  assert.equal(effectiveness(idOf.get('water+dark'), idOf.get('fight+fire'), chart), 1.25);
  assert.equal(effectiveness(idOf.get('fight+fire'), idOf.get('water+dark'), chart), 0.75);
});

test('STAB is 1.5 for an exact type or a dual pet component, not the reverse', () => {
  const water = idOf.get('water'), dark = idOf.get('dark'), both = idOf.get('water+dark'), other = idOf.get('fight+fire');
  assert.equal(stabMultiplier(water, water, chart), 1.5);
  assert.equal(stabMultiplier(water, idOf.get('fire'), chart), 1);
  assert.equal(stabMultiplier(both, both, chart), 1.5);
  assert.equal(stabMultiplier(both, water, chart), 1.5);
  assert.equal(stabMultiplier(both, dark, chart), 1.5);
  assert.equal(stabMultiplier(water, both, chart), 1);
  assert.equal(stabMultiplier(both, other, chart), 1);
  assert.throws(() => stabMultiplier(99, water, chart), /属性数据/);
});

function stabBattle(petType, moveType) {
  const move = {ID:1, Name:'水流', Category:1, Type:moveType, MaxPP:10, Power:40, Priority:1, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const idle = {ID:2, Name:'等待技', Category:4, Type:idOf.get('fire'), MaxPP:10, Power:0, Priority:0, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const stats = {hp:500, atk:100, def:100, spAtk:100, spDef:100, spd:100};
  const monster = (ID, Type) => ({ID, DefName:'精灵'+ID, Type, regularMoveIds:[1,2,3,4], fifthMoveIds:[], stats});
  const filler = {ID:3, Name:'填充', Category:4, Type:idOf.get('fire'), MaxPP:5, Power:0, Priority:0, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const data = {types, relations, effects:[], moves:[move, idle, {...filler, ID:3}, {...filler, ID:4}], monsters:[monster(1, petType), monster(2, idOf.get('fire'))]};
  const state = createBattle({seed:7, fighters:[{monsterId:1, moveIds:[1,2,3,4], stats}, {monsterId:2, moveIds:[2,3,4,1], stats}]}, data);
  const next = stepBattle(state, [1, 2], data);
  const hit = next.events.find(event => event.damage !== undefined);
  return {state: next, hit, supportOk: support(move, data).ok, warnings: experimentalPlan(move, data).warnings};
}
test('battle damage applies dual-type STAB and does not warn that it is unknown', () => {
  const dualPet = stabBattle(idOf.get('water+dark'), idOf.get('water'));
  const singleOff = stabBattle(idOf.get('fire'), idOf.get('water'));
  const singleOnDualMove = stabBattle(idOf.get('water'), idOf.get('water+dark'));
  const predict = (same, hit) => {
    const raw = ((100 * 0.4 + 2) * 40 * 100 / 100 / 50 + 2) * hit.factor * same * hit.roll;
    let incoming = hit.factor === 0 ? 0 : Math.max(1, Math.floor(raw));
    if (hit.crit) incoming = Math.floor(incoming * 2);
    return incoming;
  };
  assert.equal(dualPet.hit.damage, predict(1.5, dualPet.hit));
  assert.equal(singleOff.hit.damage, predict(1, singleOff.hit));
  assert.equal(singleOnDualMove.hit.damage, predict(1, singleOnDualMove.hit));
  assert.ok(dualPet.hit.damage > singleOff.hit.damage);
  assert.equal(dualPet.supportOk, true);
  assert.equal(singleOnDualMove.supportOk, true);
  assert.ok(!dualPet.warnings.some(text => text.includes('本系')));
  assert.ok(!singleOnDualMove.warnings.some(text => text.includes('本系')));
  assert.ok(!dualPet.state.events.some(event => event.text.includes('本系加成尚未确认')));
  assert.equal(dualPet.state.limitations.length, 0);
});
});

describe('guards', () => {
test('critChance uses base 1/16 and CritRate units; 1315 takes the higher rate', () => {
  assert.equal(critChance({Category: 4, CritRate: 0}), 0);
  assert.equal(critChance({Category: 1, CritRate: 0}), 1 / 16);
  assert.equal(critChance({Category: 2}), 1 / 16);
  assert.equal(critChance({Category: 1, CritRate: 4}), 4 / 16);
  assert.equal(critChance({Category: 1, CritRate: 0}, [{id: 1315, args: [50]}]), 0.5);
  assert.equal(critChance({Category: 1, CritRate: 8}, [{id: 1315, args: [20]}]), 0.5);
});

test('shield absorbs red damage; barrier absorbs pink; true damage ignores both', () => {
  const logs = [];
  const log = (t) => logs.push(t);
  const target = {
    name: 'T', effects: [], shield: 40, barrier: 30,
    attackImmuneHits: 0, attackImmuneTurns: 0, attackDamageImmuneHits: 0, attackDamageImmuneTurns: 0,
  };
  assert.equal(applyIncomingAttack(target, 25, 1, log), 0);
  assert.equal(target.shield, 15);
  assert.equal(applyIncomingAttack(target, 20, 1, log), 5);
  assert.equal(target.shield, 0);
  assert.equal(applyPinkDamage(target, 50, log), 20);
  assert.equal(target.barrier, 0);
  assert.equal(applyTrueDamage(target, 99), 99);
  assert.equal(target.shield, 0);
  assert.equal(target.barrier, 0);
});

test('ignoreShield skips resource shield but still hits effect-49 point guard', () => {
  const logs = [];
  const target = {
    name: 'T', shield: 100, barrier: 0, effects: [createRoundEffect(49, [30])],
    attackImmuneHits: 0, attackImmuneTurns: 0, attackDamageImmuneHits: 0, attackDamageImmuneTurns: 0,
  };
  assert.equal(applyIncomingAttack(target, 50, 1, (t) => logs.push(t), {ignoreShield: true}), 20);
  assert.equal(target.shield, 100);
});

test('attack immune blocks fully; attack-damage immune zeroes damage after hit-guards', () => {
  const logs = [];
  const log = (t) => logs.push(t);
  const a = {
    name: 'A', effects: [], shield: 0, barrier: 0,
    attackImmuneHits: 1, attackImmuneTurns: 0, attackDamageImmuneHits: 0, attackDamageImmuneTurns: 0,
  };
  assert.equal(applyIncomingAttack(a, 80, 1, log), 0);
  assert.equal(a.attackImmuneHits, 0);
  const b = {
    name: 'B', effects: [], shield: 50, barrier: 0,
    attackImmuneHits: 0, attackImmuneTurns: 0, attackDamageImmuneHits: 1, attackDamageImmuneTurns: 0,
  };
  assert.equal(applyIncomingAttack(b, 80, 1, log), 0);
  assert.equal(b.shield, 50);
  assert.equal(b.attackDamageImmuneHits, 0);
});

test('grant helpers and clearShieldBarrier', () => {
  const logs = [];
  const log = (t) => logs.push(t);
  const f = {name: 'F', shield: 0, barrier: 0, attackImmuneHits: 0, attackImmuneTurns: 0,
    attackDamageImmuneHits: 0, attackDamageImmuneTurns: 0, mustCritHits: 0, mustCritTurns: 0};
  addShield(f, 100, log);
  addBarrier(f, 80, log);
  grantAttackImmune(f, {hits: 2}, log);
  grantAttackDamageImmune(f, {turns: 3}, log);
  grantMustCrit(f, {hits: 1, turns: 2}, log);
  assert.equal(f.shield, 100);
  assert.equal(f.barrier, 80);
  assert.equal(f.attackImmuneHits, 2);
  assert.equal(f.attackDamageImmuneTurns, 3);
  assert.equal(f.mustCritHits, 1);
  assert.equal(f.mustCritTurns, 2);
  clearShieldBarrier(f, log);
  assert.equal(f.shield, 0);
  assert.equal(f.barrier, 0);
});

test('mustCrit consumes hits; turn timers tick down', () => {
  const f = {name: 'F', mustCritHits: 1, mustCritTurns: 1, attackImmuneTurns: 1,
    attackDamageImmuneTurns: 0, attackImmuneHits: 0, attackDamageImmuneHits: 0, shield: 0, barrier: 0};
  assert.equal(takeMustCrit(f), true);
  assert.equal(f.mustCritHits, 0);
  assert.equal(takeMustCrit(f), true); // turns still active
  const logs = [];
  tickGuardTimers([f], (t) => logs.push(t));
  assert.equal(f.mustCritTurns, 0);
  assert.equal(f.attackImmuneTurns, 0);
  assert.ok(logs.some((t) => t.includes('必定致命一击')));
});

test('crit defense break clears matching defense stage', () => {
  const logs = [];
  const t = {name: 'T', stages: {def: 2, spDef: 3, atk: 1}};
  applyCritDefenseBreak(t, 1, (x) => logs.push(x));
  assert.equal(t.stages.def, 0);
  assert.equal(t.stages.spDef, 3);
  applyCritDefenseBreak(t, 2, (x) => logs.push(x));
  assert.equal(t.stages.spDef, 0);
});

test('parseEffects accepts guard / damage / crit batch', () => {
  assert.deepEqual(parseEffects({
    SideEffect: [847, 1342, 1528, 570, 58, 831, 514],
    SideEffectArg: [200, 150, 80, 2, 3, 25, 40],
  }), [
    {id: 847, args: [200]}, {id: 1342, args: [150]}, {id: 1528, args: [80]},
    {id: 570, args: [2]}, {id: 58, args: [3]}, {id: 831, args: [25]}, {id: 514, args: [40]},
  ]);
});

function mockData() {
  const type = {id: 1, en: ['a']};
  const move = (id, side, args, extra = {}) => ({
    ID: id, Name: `M${id}`, Category: 2, Type: 1, Power: 40, MaxPP: 10, Accuracy: 100, MustHit: 1,
    Priority: 0, CritRate: 0, SideEffect: side, SideEffectArg: args, ...extra,
  });
  const monster = (id, moves) => ({
    ID: id, DefName: `P${id}`, Type: 1, HP: 100, Atk: 50, Def: 50, SpAtk: 50, SpDef: 50, Spd: 50,
    regularMoveIds: moves, fifthMoveIds: [],
  });
  return {
    types: [type],
    relations: [{type: 'a', Opponent: [{type: 'a', multiple: 1}]}],
    effects: [],
    monsters: [monster(1, [100, 101, 102, 103]), monster(2, [200, 201, 202, 203])],
    moves: [
      move(100, [847, 1342], [300, 200], {Category: 4, Power: 0, Priority: 5}),
      move(101, [], null, {Category: 4, Power: 0}),
      move(102, [1528], [120], {Category: 4, Power: 0, Priority: 5}),
      move(103, [570], [1], {Category: 4, Power: 0, Priority: 5}),
      move(200, [29], [100], {Category: 4, Power: 0, Priority: -1}),
      move(201, [831], [50], {Category: 4, Power: 0, Priority: -1}),
      move(202, [514], [50], {Category: 4, Power: 0, Priority: -1}),
      move(203, [58], [2], {Category: 4, Power: 0, Priority: 5}),
      move(300, [], null, {Power: 80, Priority: -5, CritRate: 0}),
      move(301, [1568], [], {Power: 80, Priority: -5}),
      move(302, [1204], [1], {Category: 4, Power: 0, Priority: 10}),
      move(303, [1989], [], {Category: 4, Power: 0, Priority: 5}),
      move(304, [972], [2], {Category: 4, Power: 0, Priority: 5}),
      move(305, [436], [50], {Category: 4, Power: 0, Priority: -1}),
      move(306, [2301], [2], {Category: 4, Power: 0, Priority: 5}),
    ],
  };
}

test('battle: shield blocks red, barrier blocks fixed/percent, true damage pierces', () => {
  const data = mockData();
  data.moves.find((m) => m.ID === 300).Power = 40;
  data.monsters[0].regularMoveIds = [100, 101, 102, 103];
  data.monsters[1].regularMoveIds = [200, 201, 202, 300];
  let s = createBattle({
    seed: 1, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 500, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [100, 101, 102, 103]},
      {monsterId: 2, stats: {hp: 500, atk: 50, def: 50, spAtk: 80, spDef: 50, spd: 1}, moveIds: [200, 201, 202, 300]},
    ],
  }, data);
  s = stepBattle(s, [100, 200], data); // A gains shield+barrier; B fixed 100 pink
  assert.equal(s.fighters[0].shield, 300);
  assert.equal(s.fighters[0].barrier, 100); // 200-100
  assert.equal(s.fighters[0].hp, 500);
  s = stepBattle(s, [101, 300], data); // B red attack vs shield（护盾足够吃掉含基础暴击的红伤）
  assert.ok(s.fighters[0].shield < 300);
  assert.equal(s.fighters[0].hp, 500);
  s.fighters[1].shield = 999;
  s.fighters[1].barrier = 999;
  s.result = null;
  s = stepBattle(s, [102, 201], data); // true 120 vs B
  assert.ok(s.events.some((e) => e.text.includes('真实伤害')));
  assert.equal(s.fighters[1].hp, 500 - 120);
  assert.equal(s.fighters[1].shield, 999);
});

test('battle: attack immune blocks hit; 1568 ignores shield; mustCrit doubles and breaks def', () => {
  const data = mockData();
  data.monsters[0].regularMoveIds = [103, 302, 301, 101];
  data.monsters[1].regularMoveIds = [300, 200, 201, 202];
  let s = createBattle({
    seed: 7, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 50, def: 50, spAtk: 300, spDef: 50, spd: 100}, moveIds: [103, 302, 301, 101]},
      {monsterId: 2, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [300, 200, 201, 202]},
    ],
  }, data);
  s = stepBattle(s, [103, 300], data);
  assert.ok(s.events.some((e) => e.text.includes('免疫了一次攻击') || e.text.includes('免疫攻击')));
  assert.equal(s.fighters[0].hp, 800);
  s.fighters[1].shield = 500;
  s.fighters[1].stages.spDef = 3;
  s.result = null;
  s = stepBattle(s, [302, 200], data); // mustCrit next hit
  assert.equal(s.fighters[0].mustCritHits, 1);
  const hpBefore = s.fighters[1].hp;
  s = stepBattle(s, [301, 201], data); // ignore shield nuke with must crit
  assert.ok(s.events.some((e) => e.text.includes('致命一击')));
  assert.ok(s.events.some((e) => e.text.includes('特防强化被清除')));
  assert.equal(s.fighters[1].stages.spDef, 0);
  assert.equal(s.fighters[1].shield, 500); // ignored
  assert.ok(s.fighters[1].hp < hpBefore);
});

test('battle: percent of lost HP and clear shields', () => {
  const data = mockData();
  data.monsters[0].regularMoveIds = [100, 101, 102, 103];
  data.monsters[1].regularMoveIds = [202, 303, 200, 201];
  let s = createBattle({
    seed: 3, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 400, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [100, 101, 102, 103]},
      {monsterId: 2, stats: {hp: 400, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [202, 303, 200, 201]},
    ],
  }, data);
  s = stepBattle(s, [100, 202], data); // A 护盾护罩；B 514 对手已损失 — A 满血粉伤 0
  assert.equal(s.fighters[0].hp, 400);
  assert.equal(s.fighters[0].shield, 300);
  assert.equal(s.fighters[0].barrier, 200);
  s.fighters[0].hp = 200;
  s.result = null;
  s = stepBattle(s, [101, 202], data); // 50%×已损失200=100 粉伤，护罩 200→100
  assert.equal(s.fighters[0].barrier, 100);
  assert.equal(s.fighters[0].hp, 200);
  s = stepBattle(s, [101, 303], data); // B 的 1989 消除 A 的护盾护罩
  assert.equal(s.fighters[0].shield, 0);
  assert.equal(s.fighters[0].barrier, 0);
});
});

describe('round-effects', () => {
test('round-effect helpers encode duration, hit shields and protect +1', () => {
  assert.deepEqual(createRoundEffect(44, [3]), {id:44, kind:'round', turns:3, hits:null, shield:null, bind:'self'});
  assert.deepEqual(createRoundEffect(46, [2]), {id:46, kind:'round', turns:null, hits:2, shield:null, bind:'self', countBased:true});
  assert.deepEqual(createRoundEffect(49, [100]), {id:49, kind:'round', turns:null, hits:null, shield:100, bind:'self', countBased:true});
  assert.equal(createRoundEffect(821, [2]).turns, 3);
  assert.throws(() => createRoundEffect(1, []), /不是已建模/);
});

test('clearRoundEffects respects protect and reports success', () => {
  // 46 (抵挡 N 次) is 次数类: it is kept by 消回合.
  const fighter = {effects: [createRoundEffect(44, [2]), createRoundEffect(46, [1])]};
  const cleared = clearRoundEffects(fighter);
  assert.equal(cleared.cleared, 1);
  assert.equal(cleared.blocked, false);
  assert.deepEqual(fighter.effects.map(e => e.id), [46]);
  fighter.effects = [createRoundEffect(44, [2]), createRoundEffect(821, [1])];
  assert.equal(hasRoundProtect(fighter), true);
  const blocked = clearRoundEffects(fighter);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.cleared, 0);
  assert.equal(fighter.effects.length, 2);
  const forced = clearRoundEffects(fighter, {force:true});
  assert.equal(forced.cleared, 2);
  assert.equal(fighter.effects.length, 0);
});

test('incoming attack order: hit block, category cut, then point shield', () => {
  const logs = [];
  const log = text => logs.push(text);
  const target = {effects: [createRoundEffect(46, [1]), createRoundEffect(44, [2]), createRoundEffect(49, [30])]};
  assert.equal(applyIncomingAttack(target, 80, 2, log), 0);
  assert.equal(target.effects.some(e => e.id === 46), false);
  target.effects = [createRoundEffect(44, [2]), createRoundEffect(49, [30])];
  assert.equal(applyIncomingAttack(target, 80, 2, log), 10); // 80/2=40, shield 30 -> 10
  assert.equal(target.effects.some(e => e.id === 49), false);
  assert.equal(canApplyStageChange({effects:[createRoundEffect(47,[1])]}, -1), false);
  assert.equal(canApplyStageChange({effects:[createRoundEffect(47,[1])]}, 1), true);
});

test('tickRoundEffects decrements only turn-based entries', () => {
  const logs = [];
  const fighters = [{
    name: 'A',
    effects: [createRoundEffect(44, [1]), createRoundEffect(46, [3])],
  }];
  tickRoundEffects(fighters, text => logs.push(text));
  assert.equal(fighters[0].effects.length, 1);
  assert.equal(fighters[0].effects[0].id, 46);
  assert.ok(logs.some(t => t.includes('特攻伤害减半')));
});

test('parseEffects accepts the first round-class batch', () => {
  assert.deepEqual(parseEffects({SideEffect:[44,180,856], SideEffectArg:[3,4]}), [
    {id:44, args:[3]}, {id:180, args:[]}, {id:856, args:[4]},
  ]);
  assert.throws(() => parseEffects({SideEffect:[44], SideEffectArg:[0]}), /无效/);
});

function mockData() {
  const type = {id:1, en:['a']};
  const move = (id, side, args, extra={}) => ({
    ID:id, Name:`M${id}`, Category:2, Type:1, Power:40, MaxPP:10, Accuracy:100, MustHit:1,
    Priority:0, SideEffect:side, SideEffectArg:args, ...extra,
  });
  const monster = (id, moves) => ({
    ID:id, DefName:`P${id}`, Type:1, HP:100, Atk:50, Def:50, SpAtk:50, SpDef:50, Spd:50,
    regularMoveIds:moves, fifthMoveIds:[],
  });
  return {
    types:[type],
    relations:[{type:'a', Opponent:[{type:'a', multiple:1}]}],
    effects:[],
    monsters:[monster(1,[100,101,102,103]), monster(2,[200,201,202,203])],
    moves:[
      move(100,[44],[2]), move(101,[],null), move(102,[],null), move(103,[],null),
      move(200,[5],[0,100,-1]), move(201,[180],[]), move(202,[856],[4]), move(203,[46],[1]),
      move(300,[821],[1],{Category:4, Power:0}),
    ],
  };
}

test('battle integration applies special damage cut after the buff is up', () => {
  const data = mockData();
  data.moves.push({ID:204, Name:'Nuke', Category:2, Type:1, Power:100, MaxPP:10, Accuracy:100, MustHit:1, Priority:-1, SideEffect:null, SideEffectArg:null});
  data.monsters[1].regularMoveIds = [200,201,202,204];
  let s = createBattle({
    seed:1, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:500,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[100,101,102,103]},
      {monsterId:2, stats:{hp:500,atk:50,def:50,spAtk:200,spDef:50,spd:1}, moveIds:[200,201,202,204]},
    ],
  }, data);
  assert.match(s.rules, /^base-lab-0\./);
  // A is faster and applies 44 before B's nuke in the same round.
  s = stepBattle(s, [100, 204], data);
  assert.ok(s.fighters[0].effects.some(e => e.id === 44 && e.turns === 1)); // applied 2, ticked once at round end
  assert.ok(s.events.some(e => e.text.includes('特攻减半') || e.text.includes('特攻伤害减半')));
  assert.ok(s.fighters[0].hp < 500);
  s = stepBattle(s, [101, 204], data);
  assert.ok(!s.fighters[0].effects.some(e => e.id === 44));
});

test('180 clears round effects unless 821 protect is active; 856 heals only on success', () => {
  const data = mockData();
  data.moves.push(
    {ID:105, Name:'Protect', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:5, SideEffect:[821], SideEffectArg:[1]},
    {ID:106, Name:'Buff', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:5, SideEffect:[44], SideEffectArg:[3]},
  );
  data.monsters[0].regularMoveIds = [105,106,102,103];
  data.monsters[1].regularMoveIds = [201,202,203,200];
  let s = createBattle({
    seed:2, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:400,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[105,106,102,103]},
      {monsterId:2, stats:{hp:400,atk:50,def:50,spAtk:50,spDef:50,spd:1}, moveIds:[201,202,203,200]},
    ],
  }, data);
  s = stepBattle(s, [106, 201], data); // A buffs, B tries clear — depending on order
  // Force known state
  s.fighters[0].effects = [createRoundEffect(44, [3]), createRoundEffect(821, [1])];
  s.fighters[0].hp = 100;
  s.result = null;
  s = stepBattle(s, [102, 201], data);
  assert.ok(s.events.some(e => e.text.includes('受保护') || e.text.includes('消除失败')));
  assert.ok(s.fighters[0].effects.some(e => e.id === 44));
  s.fighters[0].effects = [createRoundEffect(44, [3])];
  s.fighters[1].hp = 100;
  s.result = null;
  const before = s.fighters[1].hp;
  s = stepBattle(s, [102, 202], data);
  assert.ok(s.events.some(e => e.text.includes('被消除')));
  assert.ok(s.fighters[1].hp > before);
  assert.equal(s.fighters[0].effects.length, 0);
});

test('effect 41 args are both round counts and fire follows the type table', () => {
  assert.equal(FIRE_TYPE_ID, 3);
  assert.equal(isFireTypeId(7, [{id: 7, en: ['fire']}]), true);
  assert.equal(isFireTypeId(3, [{id: 3, en: ['water']}]), false);
  assert.equal(isFireTypeId(9, [{id: 9, en: ['water', 'fire']}]), true);
  assert.equal(isFireTypeId(3, undefined), true);
  assert.deepEqual(parseEffects({SideEffect: [41], SideEffectArg: [5, 5]}), [{id: 41, args: [5, 5]}]);
  assert.deepEqual(parseEffects({SideEffect: [41], SideEffectArg: [3, 3]}), [{id: 41, args: [3, 3]}]);
  assert.throws(() => parseEffects({SideEffect: [41], SideEffectArg: [5]}), /参数/);
  const guard = () => ({
    name: 'P', shield: 0, barrier: 0, effects: [createRoundEffect(41, [3])],
  });
  const types = [{id: 7, en: ['fire']}, {id: 3, en: ['water']}, {id: 9, en: ['water', 'fire']}];
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 7, types}), 40);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 9, types}), 40);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 3, types}), 80);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 3}), 40);
  assert.match(describeMoveEffects(
    {SideEffect: [41, 4], SideEffectArg: [5, 5, 0, 100, 1]},
    {effects: [{id: 4, argsNum: 3, info: '{0}+{2}'}]},
  ), /^5~5回合，受到的火系攻击伤害减半；攻击\+1$/);

  const type = {id: 1, en: ['a']};
  const fire = {id: 7, en: ['fire']};
  const move = (id, side, args, extra = {}) => ({
    ID: id, Name: `M${id}`, Category: extra.Category ?? 4, Type: extra.Type ?? 1, Power: extra.Power ?? 0,
    MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: side, SideEffectArg: args,
  });
  const monster = (id, moves) => ({
    ID: id, DefName: `P${id}`, Type: 1, regularMoveIds: moves, fifthMoveIds: [],
  });
  const data = {
    types: [type, fire],
    relations: [{type: 'a', Opponent: [{type: 'a', multiple: 1}]}, {type: 'fire', Opponent: [{type: 'a', multiple: 1}]}],
    effects: [],
    monsters: [monster(1, [1, 2, 3, 4]), monster(2, [5, 6, 7, 8])],
    moves: [
      move(1, [41], [5, 5]), move(2, [41], [3, 3]), move(3, [41], [2, 4]), move(4, [], []),
      move(5, [], [], {Category: 1, Type: 7, Power: 40}), move(6, [], []), move(7, [], []), move(8, [], []),
    ],
  };
  const battle = (seed, moveId) => createBattle({
    seed, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 500, atk: 80, def: 80, spAtk: 80, spDef: 80, spd: 180}, moveIds: [1, 2, 3, 4]},
      {monsterId: 2, stats: {hp: 500, atk: 40, def: 80, spAtk: 40, spDef: 80, spd: 40}, moveIds: [5, 6, 7, 8]},
    ],
  }, data);
  const wait = {type: 'item', item: 'hp'};
  const five = stepBattle(battle(1, 1), [1, wait], data);
  assert.equal(five.fighters[0].effects.find((e) => e.id === 41).turns, 4);
  const three = stepBattle(battle(1, 2), [2, wait], data);
  assert.equal(three.fighters[0].effects.find((e) => e.id === 41).turns, 2);
  const seen = new Set();
  for (let seed = 1; seed < 40 && seen.size < 2; seed++) {
    const stepped = stepBattle(battle(seed, 3), [3, wait], data);
    const left = stepped.fighters[0].effects.find((e) => e.id === 41);
    seen.add(left ? left.turns : 0);
  }
  assert.ok(seen.size >= 2);
  const shielded = stepBattle(battle(4, 1), [1, 5], data);
  const open = stepBattle(battle(4, 1), [4, 5], data);
  assert.ok(shielded.fighters[0].hp > open.fighters[0].hp);
  assert.ok(shielded.events.some((e) => e.text.includes('火系伤害减半')));
});

test('a new fighter field survives cloneBattleState and does not share its object', () => {
  const data = mockData();
  const state = createBattle({
    seed: 1, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 80}, moveIds: [100, 101, 102, 103], traits: [{op: 'addPriority', hook: 'priority', n: 1}]},
      {monsterId: 2, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 40}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  state.fighters[0].effects = [{
    id: 44, kind: 'round', turns: 2, hits: null, shield: null,
    spec: {op: 'outgoingMul', a: 2, childArgs: [1], nested: {q: 4}},
    gate: 'skill', born: 1,
  }];
  state.fighters[0].traitState = {p: {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0, extra: {q: 1}}};
  state.fighters[0].probe = {n: 1};
  state.extra = {z: 2};
  const cloned = cloneBattleState(state);
  assert.deepEqual(cloned.fighters[0].probe, {n: 1});
  assert.notEqual(cloned.fighters[0].probe, state.fighters[0].probe);
  cloned.fighters[0].probe.n = 9;
  assert.equal(state.fighters[0].probe.n, 1);
  assert.deepEqual(cloned.extra, {z: 2});
  cloned.extra.z = 8;
  assert.equal(state.extra.z, 2);
  assert.deepEqual(cloned.fighters[0].traitState.p.extra, {q: 1});
  cloned.fighters[0].traitState.p.extra.q = 5;
  assert.equal(state.fighters[0].traitState.p.extra.q, 1);
  assert.notEqual(cloned.fighters[0].effects[0].spec, state.fighters[0].effects[0].spec);
  assert.notEqual(cloned.fighters[0].effects[0].spec.nested, state.fighters[0].effects[0].spec.nested);
  cloned.fighters[0].effects[0].spec.nested.q = 0;
  assert.equal(state.fighters[0].effects[0].spec.nested.q, 4);
  assert.equal(cloned.fighters[0].traits, state.fighters[0].traits);
  assert.equal(cloned.limitations, state.limitations);
  delete state.fighters[0].probe;
  delete state.extra;
  delete state.fighters[0].traitState.p.extra;
  delete state.fighters[0].effects[0].spec.nested;
  assert.deepEqual(cloneBattleState(state), structuredClone(state));
});

test('47 blocks stage drops from effect 5', () => {
  const data = mockData();
  data.moves[0] = {ID:100, Name:'Guard', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:10, SideEffect:[47], SideEffectArg:[3]};
  let s = createBattle({
    seed:3, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:200,atk:50,def:50,spAtk:50,spDef:50,spd:1}, moveIds:[100,101,102,103]},
      {monsterId:2, stats:{hp:200,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[200,201,202,203]},
    ],
  }, data);
  s = stepBattle(s, [100, 200], data);
  assert.ok(s.fighters[0].effects.some(e => e.id === 47));
  assert.equal(s.fighters[0].stages.atk, 0);
  assert.ok(s.events.some(e => e.text.includes('免疫能力下降')));
});

test('effects 45 and 51 use foe base def/spDef or atk/spAtk with self stages', () => {
  const data = mockData();
  assert.deepEqual(createRoundEffect(45, [3]), {id:45, kind:'round', turns:3, hits:null, shield:null, bind:'self'});
  assert.deepEqual(createRoundEffect(51, [5]), {id:51, kind:'round', turns:5, hits:null, shield:null, bind:'self'});
  assert.deepEqual(parseEffects({SideEffect:[45, 51], SideEffectArg:[3, 5]}), [{id:45, args:[3]}, {id:51, args:[5]}]);
  assert.throws(() => parseEffects({SideEffect:[51], SideEffectArg:[0]}), /无效/);

  const self = {
    stats: {hp:300, atk:50, def:60, spAtk:70, spDef:80, spd:100},
    stages: {atk:2, def:1, spAtk:-2, spDef:2, spd:0, accuracy:0},
    effects: [createRoundEffect(45, [3]), createRoundEffect(51, [5])],
  };
  const foe = {
    stats: {hp:300, atk:200, def:180, spAtk:220, spDef:160, spd:100},
    stages: {atk:-4, def:-4, spAtk:4, spDef:4, spd:0, accuracy:0},
    effects: [],
  };
  assert.equal(attackStat(self, 'atk', foe), 200 * 2);
  assert.equal(attackStat(self, 'spAtk', foe), 220 * 0.5);
  assert.equal(defenseStat(self, 'def', false, foe), 180 * 1.5);
  assert.equal(defenseStat(self, 'spDef', false, foe), 160 * 2);
  assert.equal(defenseStat(self, 'spDef', true, foe), 160);

  data.moves.push(
    {ID:107, Name:'变化术', Category:4, Type:1, Power:0, MaxPP:15, Accuracy:100, MustHit:1, Priority:0, AtkType:2, SideEffect:[51], SideEffectArg:[5]},
    {ID:108, Name:'模仿术', Category:4, Type:1, Power:0, MaxPP:15, Accuracy:100, MustHit:1, Priority:0, AtkType:2, SideEffect:[45], SideEffectArg:[5]},
    {ID:109, Name:'特攻弹', Category:2, Type:1, Power:100, MaxPP:10, Accuracy:100, MustHit:1, Priority:0, SideEffect:null, SideEffectArg:null},
    {ID:110, Name:'防转伤', Category:1, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:0, SideEffect:[423], SideEffectArg:[]},
  );
  data.monsters[0].regularMoveIds = [107, 108, 109, 102];
  data.monsters[1].regularMoveIds = [109, 110, 102, 202];

  const makeState = () => createBattle({
    seed: 7, mode: 'strict',
    fighters: [
      {monsterId:1, stats:{hp:1000, atk:40, def:40, spAtk:40, spDef:40, spd:120}, moveIds:[107, 108, 109, 102]},
      {monsterId:2, stats:{hp:1000, atk:200, def:200, spAtk:200, spDef:200, spd:80}, moveIds:[109, 110, 102, 202]},
    ],
  }, data);

  const baseState = makeState();
  const baseExpected = expectedDamage(baseState.fighters[0], baseState.fighters[1], data.moves.find(m => m.ID === 109), data);
  const copyAtkState = stepBattle(makeState(), [107, 102], data);
  assert.ok(copyAtkState.fighters[0].effects.some(e => e.id === 51 && e.turns === 4));
  const boostedExpected = expectedDamage(copyAtkState.fighters[0], copyAtkState.fighters[1], data.moves.find(m => m.ID === 109), data);
  assert.ok(boostedExpected.dealt > baseExpected.dealt * 3);

  const copyDefState = stepBattle(makeState(), [108, 110], data);
  assert.ok(copyDefState.fighters[0].effects.some(e => e.id === 45 && e.turns === 4));
  assert.equal(copyDefState.fighters[0].hp, 800);
});
});

describe('statuses', () => {
function mockData() {
  const move = (id, side, args, extra = {}) => ({
    ID: id, Name: `M${id}`, Category: extra.Category ?? 2, Type: 1, Power: extra.Power ?? 40,
    MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: extra.Priority ?? 0,
    SideEffect: side, SideEffectArg: args, ...extra,
  });
  const monster = (id, moves) => ({
    ID: id, DefName: `P${id}`, Type: 1, HP: 100, Atk: 50, Def: 50, SpAtk: 50, SpDef: 50, Spd: 50,
    regularMoveIds: moves, fifthMoveIds: [],
  });
  return {
    types: [{id: 1, en: ['a']}],
    relations: [{type: 'a', Opponent: [{type: 'a', multiple: 1}]}],
    effects: [],
    monsters: [monster(1, [100, 101, 102, 103]), monster(2, [200, 201, 202, 203])],
    moves: [
      move(100, [11], [100], {Priority: 5}),
      move(101, [], null, {Category: 4, Power: 0}),
      move(102, [], null, {Category: 4, Power: 0}),
      move(103, [], null, {Category: 4, Power: 0}),
      move(200, [], null, {Power: 50}),
      move(201, [16], [100], {Priority: 5}),
      move(202, [22], [100, 2], {Category: 4, Power: 0, Priority: 5}),
      move(203, [], null, {Category: 4, Power: 0}),
    ],
  };
}

test('control statuses block action and poison ticks on opponent action start', () => {
  const logs = [];
  const holder = {name: 'A', hp: 80, maxHp: 80, statuses: [{id: 1, turns: null}]};
  const opponent = {name: 'B', hp: 80, maxHp: 80, statuses: []};
  const damage = (f, n) => { const a = Math.min(f.hp, Math.floor(n)); f.hp -= a; return a; };
  tickStatusesOnOpponentActionStart(holder, opponent, {
    damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t),
  });
  assert.equal(holder.hp, 70);
  assert.ok(logs.some((t) => t.includes('中毒')));
  assert.equal(isControlled({statuses: [{id: 5, turns: null}]}), true);
  assert.equal(isControlled({statuses: [{id: 1, turns: null}]}), false);
});

test('burn halves outgoing attack power; confusion cuts accuracy', () => {
  const burned = {statuses: [{id: 3, turns: null}]};
  const confused = {statuses: [{id: 10, turns: null}]};
  assert.equal(modifyOutgoingPowerForStatus(burned, {Category: 2}, 100), 50);
  assert.equal(modifyOutgoingPowerForStatus(burned, {Category: 4}, 100), 100);
  assert.equal(modifyAccuracyForStatus(confused, {Category: 1}, 100), 20);
});

test('48 immunity blocks new statuses; sleep wakes on attack hit', () => {
  const logs = [];
  const f = {name: 'A', effects: [createRoundEffect(48, [2])], statuses: []};
  assert.equal(hasStatusImmunity(f), true);
  assert.equal(applyStatus(f, 1, null, (t) => logs.push(t)), false);
  const sleeper = {name: 'B', statuses: [{id: 8, turns: null}]};
  maybeWakeFromSleep(sleeper, {Category: 2}, (t) => logs.push(t));
  assert.equal(sleeper.statuses.length, 0);
});

test('battle: poison inflict and skip while paralyzed', () => {
  const data = mockData();
  let s = createBattle({
    seed: 1, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 160, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [100, 101, 102, 103]},
      {monsterId: 2, stats: {hp: 160, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  s = stepBattle(s, [100, 200], data);
  assert.ok(s.fighters[1].statuses.some((x) => x.id === 1));
  assert.ok(s.events.some((e) => e.text.includes('中毒')));
  // Next round B acts first if we give B speed and A is not controlled; force A paralyzed
  s.fighters[0].statuses = [{id: 5, turns: null}];
  s.fighters[0].hp = 160;
  s.fighters[1].hp = 160;
  s.result = null;
  const pp = s.fighters[0].moves[0].pp;
  s = stepBattle(s, [100, 200], data);
  assert.equal(s.fighters[0].moves[0].pp, pp);
  assert.ok(s.events.some((e) => e.text.includes('无法出招')));
});

test('battle: sleep then wake on being hit; tired lasts N rounds', () => {
  const data = mockData();
  let s = createBattle({
    seed: 2, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 300, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [100, 101, 102, 103]},
      {monsterId: 2, stats: {hp: 300, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  s = stepBattle(s, [101, 201], data);
  assert.ok(s.fighters[0].statuses.some((x) => x.id === 8));
  s = stepBattle(s, [101, 200], data);
  assert.ok(!s.fighters[0].statuses.some((x) => x.id === 8));
  assert.ok(s.events.some((e) => e.text.includes('睡眠被攻击解除')));

  s = createBattle({
    seed: 3, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 300, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [100, 101, 102, 103]},
      {monsterId: 2, stats: {hp: 300, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  s = stepBattle(s, [101, 202], data);
  assert.ok(s.fighters[0].statuses.some((x) => x.id === 6 && x.turns === 1));
  s = stepBattle(s, [101, 203], data);
  assert.ok(!s.fighters[0].statuses.some((x) => x.id === 6));
});

test('tryInflictFromEffect respects chance failure text', () => {
  const logs = [];
  const self = {name: 'A', statuses: [], effects: []};
  const target = {name: 'B', statuses: [], effects: []};
  tryInflictFromEffect({id: 11, args: [100]}, self, target, () => 0, (t) => logs.push(t));
  assert.ok(target.statuses.some((s) => s.id === 1));
  tryInflictFromEffect({id: 11, args: [0]}, self, target, () => 0, (t) => logs.push(t));
  assert.ok(logs.some((t) => t.includes('未触发')));
});

test('weakness layers scale taken damage; fatal/weak curses modify damage', () => {
  const f = {name: 'A', statuses: [], effects: [], stages: {atk:0,spAtk:0,spd:0,accuracy:0}};
  addWeaknessLayer(f, () => {});
  addWeaknessLayer(f, () => {});
  assert.equal(f.statuses[0].turns, 2);
  assert.equal(modifyIncomingAttackForStatus(f, 100, 2), 150);
  f.statuses = [{id: 23, turns: null}];
  assert.equal(modifyIncomingAttackForStatus(f, 100, 1), 150);
  f.statuses = [{id: 24, turns: null}];
  assert.equal(modifyOutgoingPowerForStatus(f, {Category: 1}, 100), 50);
});

test('bind blocks priority; silence blocks fifth; shishen and blind can cancel', () => {
  assert.equal(hasPriorityBlock({statuses: [{id: 14, turns: 2}]}), true);
  assert.equal(blocksFifthSkill({statuses: [{id: 25, turns: null}]}), true);
  const logs = [];
  assert.equal(shishenCancelsStatusMove({statuses: [{id: 15, turns: null}]}, {Category: 4}, () => 0, (t) => logs.push(t)), true);
  assert.equal(blindCancelsAttack({statuses: [{id: 18, turns: null}]}, {Category: 2, MustHit: 1}, () => 0, (t) => logs.push(t)), true);
});

test('infect/ice/ash/curse transform on expiry; bind deals end damage; round-end dots tick', () => {
  const logs = [];
  const damage = (f, n) => { const a = Math.min(f.hp, Math.floor(n)); f.hp -= a; return a; };
  const f = {
    name: 'A', hp: 80, maxHp: 80,
    stages: {atk: 0, spAtk: 0, spd: 0, accuracy: 0},
    statuses: [
      {id: 13, turns: 1},
    ],
    effects: [],
  };
  tickStatusDurations([f], {damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t)});
  assert.ok(f.statuses.some((s) => s.id === 1));
  assert.equal(f.stages.atk, -1);
  assert.equal(f.stages.spAtk, -1);

  f.statuses = [{id: 16, turns: 1}];
  tickStatusDurations([f], {damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t)});
  assert.ok(f.statuses.some((s) => s.id === 2));
  assert.equal(f.stages.spd, -1);

  f.statuses = [{id: 20, turns: 1}];
  tickStatusDurations([f], {damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t)});
  assert.ok(f.statuses.some((s) => s.id === 3));
  assert.equal(f.stages.accuracy, -1);

  f.statuses = [{id: 21, turns: 1}];
  tickStatusDurations([f], {damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t)});
  assert.ok(f.statuses.some((s) => [22, 23, 24].includes(s.id)));

  f.hp = 80; f.statuses = [{id: 14, turns: 1}];
  tickStatusDurations([f], {damage, heal: () => 0, random: () => 0, log: (t) => logs.push(t)});
  assert.equal(f.hp, 70);

  f.hp = 80; f.statuses = [{id: 22, turns: null}, {id: 25, turns: null}];
  tickStatusesOnRoundEnd([f], {damage, log: (t) => logs.push(t)});
  assert.equal(f.hp, 60);
});

test('flammable converts to burn when hit by a fire move', () => {
  const logs = [];
  const target = {name: 'B', statuses: [{id: 19, turns: null}], effects: []};
  const data = {types: [{id: 3, en: ['fire']}, {id: 1, en: ['grass']}]};
  maybeConvertFlammable(target, {Category: 2, Type: 3}, data, (t) => logs.push(t), {random: () => 0});
  assert.ok(target.statuses.some((s) => s.id === 3));
  assert.ok(!target.statuses.some((s) => s.id === 19));
});

test('battle: petrify inflict 94 and weakness stack 103', () => {
  const data = mockData();
  data.moves[0] = {ID: 100, Name: 'Stone', Category: 2, Type: 1, Power: 10, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 5, SideEffect: [94], SideEffectArg: [100]};
  data.moves.push({ID: 104, Name: 'Weak', Category: 2, Type: 1, Power: 10, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 5, SideEffect: [103], SideEffectArg: [100]});
  data.monsters[0].regularMoveIds = [100, 101, 102, 104];
  let s = createBattle({
    seed: 4, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [100, 101, 102, 104]},
      {monsterId: 2, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 1}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  s = stepBattle(s, [100, 203], data);
  assert.ok(s.fighters[1].statuses.some((x) => x.id === 9));
  s.fighters[1].statuses = [];
  s.result = null;
  s = stepBattle(s, [104, 203], data);
  // 一层衰弱在当回合生效，整回合结束时回合数 -1 后结束；以事件确认已施加。
  assert.ok(s.events.some((e) => e.text.includes('衰弱')));
});

test('时点一览校准: 异常真伤/百分比粉通道、宙变冻结跳过沉默粉、神游控场转失神', () => {
  const data = mockData();
  data.moves.push(
    {ID: 110, Name: 'IdleA', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
    {ID: 210, Name: 'IdleB', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [100, 101, 102, 110];
  data.monsters[1].regularMoveIds = [200, 201, 202, 210];

  // 1) 中毒走真实伤害通道：穿透护罩并触发砥砺 (id 31) 回血（+80% maxHp，抵消 1/8 掉血后回到满血）
  let sTrue = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 200}, moveIds: [100, 101, 102, 110]},
      {monsterId: 2, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 210]},
    ],
  }, data);
  sTrue.fighters[1].hp = 400;
  sTrue.fighters[1].barrier = 200;
  sTrue.fighters[1].statuses.push({id: 1, turns: 2}, {id: 31, turns: 2});
  sTrue = stepBattle(sTrue, [110, 210], data);
  assert.equal(sTrue.fighters[1].barrier, 200, '中毒真伤必须穿透护罩');
  assert.equal(sTrue.fighters[1].hp, 380, '中毒真伤(100)触发砥砺回复此伤害值 80%（+80 -> 400-100+80=380）');

  // 2) 沉默 / 烈焰诅咒 / 束缚结束走百分比粉伤通道（可被护罩吸收），且宙变冻结异常回合时跳过沉默粉
  let sPct = createBattle({
    seed: 2,
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 200}, moveIds: [100, 101, 102, 110]},
      {monsterId: 2, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 210]},
    ],
  }, data);
  sPct.fighters[0].barrier = 250;
  sPct.fighters[0].statuses.push({id: 25, turns: 2}, {id: 14, turns: 1}); // 沉默 + 束缚(1回合结束)
  sPct.fighters[1].statuses.push({id: 25, turns: 2});
  sPct.fighters[1].traitState = {leoZhoubian: 1}; // 冻结异常回合 -> 跳过沉默粉
  sPct = stepBattle(sPct, [110, 210], data);
  assert.equal(sPct.fighters[0].hp, 800, '沉默与束缚结束百分比粉伤应优先被护罩吸收');
  assert.equal(sPct.fighters[0].barrier, 50, '护罩吸收 100(沉默) + 100(束缚结束) = 200');
  assert.equal(sPct.fighters[1].hp, 800, '宙变冻结异常回合时不触发沉默粉');

  // 3) 神游 (id 34)：控制类无法出手，结束后转化为 2~3 回合失神 (id 15)
  let sSy = createBattle({
    seed: 3,
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 200}, moveIds: [100, 101, 102, 110]},
      {monsterId: 2, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 210]},
    ],
  }, data);
  sSy.fighters[0].statuses.push({id: 34, turns: 1});
  sSy = stepBattle(sSy, [100, 210], data);
  assert.equal(sSy.fighters[1].hp, 800, '神游属于控制类异常，阻止出手');
  const shishen = sSy.fighters[0].statuses.find(x => x.id === 15);
  assert.ok(shishen && (shishen.turns === 2 || shishen.turns === 3), '神游结束应转化为 2~3 回合失神');
});

test('时点一览校准: end 通用时点按房主优先 (startOrder) 结算，不受出手速度影响', () => {
  const data = mockData();
  data.moves.push(
    {ID: 110, Name: 'IdleA', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
    {ID: 210, Name: 'IdleB', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [100, 101, 102, 110];
  data.monsters[1].regularMoveIds = [200, 201, 202, 210];

  // challenger = 0 -> 房主(被挑战方)为 side 1；即便 side 0 速度更快先出手，end 通用时点仍由 side 1 先结算烈焰诅咒
  let s = createBattle({
    seed: 5, challenger: 0,
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 300}, moveIds: [100, 101, 102, 110]},
      {monsterId: 2, stats: {hp: 800, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [200, 201, 202, 210]},
    ],
  }, data);
  s.fighters[0].statuses.push({id: 22, turns: 2});
  s.fighters[1].statuses.push({id: 22, turns: 2});
  s = stepBattle(s, [110, 210], data);
  const flameLogs = s.events.map(e => e.text).filter(t => t.includes('因烈焰诅咒在回合结束时失去'));
  assert.equal(flameLogs.length, 2);
  assert.ok(flameLogs[0].startsWith('P2 '), `房主 side 1 (P2) 应先结算 end 通用时点，实际顺序: ${flameLogs.join(' -> ')}`);
  assert.ok(flameLogs[1].startsWith('P1 '));
});

test('时点一览校准: 506/1068 技能残留体力保住红伤+粉伤致死、无视封回血，但可被 180 提前断回合且不挡 end 粉', () => {
  const data = mockData();
  data.moves.push(
    {ID: 111, Name: 'RedAndFix', Category: 1, Type: 1, Power: 120, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [29], SideEffectArg: [500]},
    {ID: 112, Name: 'ClearAndKill', Category: 1, Type: 1, Power: 120, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [180, 29], SideEffectArg: [500]},
    {ID: 211, Name: 'Endure506', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 4, SideEffect: [506], SideEffectArg: [1]},
    {ID: 212, Name: 'WaitB', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [111, 112, 101, 102];
  data.monsters[1].regularMoveIds = [211, 212, 201, 202];

  // 1) B 第 1 回合开 506（下回合生效）；第 2 回合被封回血 (679) 且吃 A 的红伤 + 500 固伤致死后，仍余下 1 点体力
  let s1 = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 200}, moveIds: [111, 112, 101, 102]},
      {monsterId: 2, stats: {hp: 100, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [211, 212, 201, 202]},
    ],
  }, data);
  s1 = stepBattle(s1, [101, 211], data);
  s1.fighters[1].effects.push({id: 679, kind: 'turn', turns: 2, spec: {op: 'healBlock'}});
  s1 = stepBattle(s1, [111, 212], data);
  assert.equal(s1.fighters[1].hp, 1, '506 须保住对手出手流程内的红+固伤致死且不受封回血影响');
  assert.equal(s1.result, null);

  // 2) 不保护行动流程外的 end 通用时点烈焰诅咒粉伤
  let s2 = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 200}, moveIds: [111, 112, 101, 102]},
      {monsterId: 2, stats: {hp: 100, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [211, 212, 201, 202]},
    ],
  }, data);
  s2 = stepBattle(s2, [101, 211], data);
  s2.fighters[1].statuses.push({id: 22, turns: 2}); // 回合末 1/8 maxHp 烈焰诅咒
  s2 = stepBattle(s2, [111, 212], data);
  assert.equal(s2.fighters[1].hp, 0, '506 仅保对手出手流程，回合末烈焰诅咒仍可击杀余下的 1 血');

  // 3) 180 断回合先于伤害清除 506 -> 致死直接击杀
  let s3 = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 200}, moveIds: [111, 112, 101, 102]},
      {monsterId: 2, stats: {hp: 100, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 100}, moveIds: [211, 212, 201, 202]},
    ],
  }, data);
  s3 = stepBattle(s3, [101, 211], data);
  s3 = stepBattle(s3, [112, 212], data);
  assert.equal(s3.fighters[1].hp, 0, '180 在伤害前断掉 506，致死伤害直接击杀');
});

test('时点一览 §4: 先手权与实际先/后出手分离（先手被控不触发后手效果；放弃出手跳过先制判定归零）', () => {
  const data = mockData();
  data.moves.push(
    {ID: 120, Name: 'FastIdle', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
    {ID: 121, Name: 'PrioMulti1930', Category: 1, Type: 1, Power: 50, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 3, CritRate: 0, SideEffect: [1930], SideEffectArg: [1, 1, 5]},
    {ID: 220, Name: 'SecondCrit1527', Category: 1, Type: 1, Power: 80, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [1527], SideEffectArg: []},
    {ID: 221, Name: 'FirstCrit1395', Category: 1, Type: 1, Power: 80, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [1395], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [120, 121, 101, 102];
  data.monsters[1].regularMoveIds = [220, 221, 202, 203];

  // 1) A 高速拿到先手权但处于麻痹无法行动 -> B 后手出招：既不触发 1527(后出手必暴) 也不触发 1395(先出手必暴)
  let sCtrlSecond = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  sCtrlSecond.fighters[0].statuses.push({id: 5, turns: 2}); // 麻痹
  const rCtrl1527 = stepBattle(sCtrlSecond, [120, 220], data, undefined, {meanRoll: true});
  assert.equal(rCtrl1527.events.some(e => e.crit), false, '先手方被控未实际出手，后手方不应触发 1527(后出手必暴)');

  let sCtrlFirst = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  sCtrlFirst.fighters[0].statuses.push({id: 5, turns: 2});
  const rCtrl1395 = stepBattle(sCtrlFirst, [120, 221], data, undefined, {meanRoll: true});
  assert.equal(rCtrl1395.events.some(e => e.crit), false, '后手方未获得先手权，即便先手方被控也不应触发 1395(先出手必暴)');

  // 对照组：A 正常出手 -> B 后出手正常触发 1527(后出手必暴)
  let sNormal = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  const rNorm1527 = stepBattle(sNormal, [120, 220], data, undefined, {meanRoll: true});
  assert.equal(rNorm1527.events.some(e => e.crit), true, '先手方正常出手后，后手方应触发 1527(后出手必暴)');

  // 2) 单方放弃出手（嗑药）：另一方获先手权并跳过先制等级判断（双方 _roundPriority=0，1930 连击数=1；1395 先出手必暴生效）
  let sGiveUp = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  const rGiveUp = stepBattle(sGiveUp, [121, {type: 'item', item: 'hp'}], data, undefined, {meanRoll: true});
  assert.equal(rGiveUp.fighters[0]._roundPriority, 0, '对手放弃出手时跳过先制判定，双方先制归 0');
  assert.equal(rGiveUp.fighters[1]._roundPriority, 0);
  const hitEv = rGiveUp.events.find(e => typeof e.hits === 'number');
  assert.equal(hitEv?.hits, 1, '对手放弃出手时先制归 0，1930 连击数应为 1');

  let sGiveUpFirstCrit = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  const rGiveUp1395 = stepBattle(sGiveUpFirstCrit, [{type: 'item', item: 'hp'}, 221], data, undefined, {meanRoll: true});
  assert.equal(rGiveUp1395.events.some(e => e.crit), true, '对手嗑药放弃出手，另一方拿先手权并实际出手 -> 触发 1395(先出手必暴)');

  // 对照组：双方都选技能时，Priority=3 正常计算 -> 1930 连击数为 1 + 3 = 4
  let sBothMove = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [120, 121, 101, 102]},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [220, 221, 202, 203]},
    ],
  }, data);
  const rBothMove = stepBattle(sBothMove, [121, 203], data, undefined, {meanRoll: true});
  assert.equal(rBothMove.fighters[0]._roundPriority, 3);
  assert.equal(rBothMove.events.find(e => typeof e.hits === 'number')?.hits, 4);
});

test('时点一览 §5.1/§9 (#6): 死亡结算统一延后至死亡检查点（遗言晚于行动后、同归不误耗复活、即时复活阻断击杀补偿、回合末反同归）', () => {
  const data = mockData();
  data.moves.push(
    {ID: 130, Name: 'KillWithRecoil', Category: 1, Type: 1, Power: 150, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [6], SideEffectArg: [1]},
    {ID: 131, Name: 'Kill1286', Category: 1, Type: 1, Power: 150, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [1286], SideEffectArg: []},
    {ID: 230, Name: 'Idle230', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [130, 131, 101, 102];
  data.monsters[1].regularMoveIds = [230, 201, 202, 203];

  // 1) 行动方红伤击杀对手并因反噬(6)同归于尽：
  //    - 死亡结算延后至 resolveDeathCheckpoint：行动方触发反同归于尽保留 1 HP，不误消耗自身复活，也不触发自身死亡遗言；
  //    - 仅真正阵亡的对手结算其 onKo 遗言（例如 capFoeHp / reflectOwnStatus / inflict）！
  let sMutual = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {
        monsterId: 1,
        stats: {hp: 200, atk: 500, def: 100, spAtk: 100, spDef: 100, spd: 300},
        moveIds: [130, 131, 101, 102],
        traits: [{hook: 'onKo', duration: 'nTimes', n: 1, actions: [{op: 'rebirth', chancePercent: 100}]}],
      },
      {
        monsterId: 2,
        stats: {hp: 200, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100},
        moveIds: [230, 201, 202, 203],
        traits: [{hook: 'onKo', op: 'inflict', target: 'foe', status: '烧伤', chance: 100}],
      },
    ],
  }, data);
  sMutual = stepBattle(sMutual, [130, 230], data, undefined, {meanRoll: true});
  assert.equal(sMutual.fighters[0].hp, 1, '反同归于尽保留行动方 1 点体力');
  assert.equal(sMutual.fighters[1].hp, 0, '对手阵亡');
  assert.equal(sMutual.events.some(e => e.text.includes('复活')), false, '行动方靠反同归于尽存活，不得误消耗自身复活');
  assert.ok(sMutual.fighters[0].statuses.some(x => x.id === 3), '阵亡对手的 onKo 遗言在死亡结算时点正常触发（附加烧伤）');

  // 2) 即时复活仍在 0 血当下生效：对手 100% 复活回满后，攻击方 1286(击败对手回满PP) 不会误触发
  let sRebirth = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 500, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [130, 131, 101, 102]},
      {
        monsterId: 2,
        stats: {hp: 100, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100},
        moveIds: [230, 201, 202, 203],
        traits: [{hook: 'onKo', duration: 'nTimes', n: 1, actions: [{op: 'rebirth', chancePercent: 100}]}],
      },
    ],
  }, data);
  sRebirth.fighters[0].moves[0].pp = 2;
  sRebirth = stepBattle(sRebirth, [131, 230], data, undefined, {meanRoll: true});
  assert.ok(sRebirth.fighters[1].hp > 0, '对手应触发即时复活');
  assert.equal(sRebirth.fighters[0].moves[0].pp, 2, '对手复活未算击败，1286 不应误恢复其他技能 PP');

  // 3) 回合末死亡时点③ (§9)：双方均被烈焰诅咒烧至 0 血时，先手方靠反同归于尽留 1 血存活且触发落败方死亡遗言
  let sEndMutual = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 800, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [130, 131, 101, 102]},
      {
        monsterId: 2,
        stats: {hp: 800, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100},
        moveIds: [230, 201, 202, 203],
        traits: [{hook: 'onKo', op: 'inflict', target: 'foe', status: '中毒', chance: 100}],
      },
    ],
  }, data);
  sEndMutual.fighters[0].hp = 50;
  sEndMutual.fighters[1].hp = 50;
  sEndMutual.fighters[0].statuses.push({id: 22, turns: 2});
  sEndMutual.fighters[1].statuses.push({id: 22, turns: 2});
  sEndMutual = stepBattle(sEndMutual, [101, 230], data, undefined, {meanRoll: true});
  assert.equal(sEndMutual.fighters[0].hp, 1, '回合末双方同归，先手方保留 1 点体力存活');
  assert.equal(sEndMutual.fighters[1].hp, 0);
  assert.ok(sEndMutual.fighters[0].statuses.some(x => x.id === 1), '回合末死亡时点仅对真正阵亡方结算遗言（中毒）');
});

test('Issue #39 实机与《时点一览》终审对齐：#95 先手权、#370/#392 命中前分流、首次上场当回合窗口、0 血普通回血禁止复活', () => {
  const data = mockData();
  data.moves.push(
    {ID: 140, Name: 'MissAtk', Category: 1, Type: 1, Power: 100, MaxPP: 10, Accuracy: 0, MustHit: 0, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 141, Name: 'DrainAtk', Category: 1, Type: 1, Power: 150, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [1, 11], SideEffectArg: [100]},
    {ID: 240, Name: 'Reflect21', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [21], SideEffectArg: [2, 2, 1]},
    {ID: 241, Name: 'Idle241', Category: 4, Type: 1, Power: 0, MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: [], SideEffectArg: []},
  );
  data.monsters[0].regularMoveIds = [140, 141, 101, 102];
  data.monsters[1].regularMoveIds = [240, 241, 201, 202];

  // 1) #3 (#95): 「先手时」走先手权 (turnOrder + hasFirstPriority)，即使先手方被控无法出招仍触发
  const soul95 = compileSoulText('先手时100%概率使对手烧伤');
  assert.equal(soul95.rules[0].hook, 'turnOrder');
  let s95 = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [140, 141, 101, 102], traits: soul95.rules},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [240, 241, 201, 202]},
    ],
  }, data);
  s95.fighters[0].statuses.push({id: 7, turns: 2}); // 害怕无法出手，但选择技能仍获先手权
  s95 = stepBattle(s95, [101, 241], data, undefined, {meanRoll: true});
  assert.ok(s95.fighters[1].statuses.some(x => x.id === 3), '获先手权但被控跳过出手时，先手权类魂印(#95)仍应触发烧伤');

  // 2) #4 (#370): 先出手固伤留在 afterSkill（miss 不触发），后出手回血在 beforeSkill（miss 也触发）
  const soul370 = compileSoulText('先出手时附加200点固定伤害;后出手恢复200HP体力');
  assert.equal(soul370.rules[0].hook, 'afterSkill');
  assert.equal(soul370.rules[1].hook, 'beforeSkill');
  let s370MissFirst = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [140, 141, 101, 102], traits: soul370.rules},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [240, 241, 201, 202]},
    ],
  }, data);
  s370MissFirst = stepBattle(s370MissFirst, [140, 241], data, undefined, {meanRoll: true});
  assert.equal(s370MissFirst.fighters[1].hp, 1000, '370 先出手固伤在命中后，未命中不触发');

  let s370MissSecond = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [140, 141, 101, 102], traits: soul370.rules},
      {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [240, 241, 201, 202]},
    ],
  }, data);
  s370MissSecond.fighters[0].hp = 500;
  s370MissSecond = stepBattle(s370MissSecond, [140, 241], data, undefined, {meanRoll: true});
  assert.equal(s370MissSecond.fighters[0].hp, 700, '370 后出手回血在命中前（beforeSkill），未命中也触发回血');

  // 3) #5 (首次上场当回合窗口): 2v2 中途第 2 回合首次切上场触发封对手技能，第 3 回合不触发；切下再切上（第 2 次登场）不再触发
  const soulFirstEntry = compileSoulText('首次上场,对手当回合技能失效');
  let sTeam = createBattle({
    seed: 1, mode: 'experimental',
    teams: [
      [
        {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [101, 102, 140, 141]},
        {monsterId: 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [101, 102, 140, 141], traits: soulFirstEntry.rules},
      ],
      [
        {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 200}, moveIds: [201, 202, 240, 241]},
        {monsterId: 2, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 200}, moveIds: [201, 202, 240, 241]},
      ],
    ],
  }, data);
  sTeam = stepBattle(sTeam, [101, 241], data, undefined, {meanRoll: true}); // R1: slot 0 在场
  sTeam = stepBattle(sTeam, [{type: 'switch', slot: 1}, 201], data, undefined, {meanRoll: true}); // R2: slot 1 首次登场，应封对手 201
  assert.equal(sTeam.fighters[0].hp, 1000, '中途首次登场当回合（turnsOnField=1, entryCount=1）应令对手技能失效');
  assert.ok(sTeam.events.some(e => e.round === 2 && e.text.includes('因对手魂印失效')));
  sTeam = stepBattle(sTeam, [101, 201], data, undefined, {meanRoll: true}); // R3: turnsOnField=2，不再失效
  assert.ok(sTeam.fighters[0].hp < 1000, '首次登场次回合不再失效');
  sTeam = stepBattle(sTeam, [{type: 'switch', slot: 0}, 241], data, undefined, {meanRoll: true}); // R4: 切回 slot 0
  const hpBeforeReentry = sTeam.teams[0][1].hp;
  sTeam = stepBattle(sTeam, [{type: 'switch', slot: 1}, 201], data, undefined, {meanRoll: true}); // R5: slot 1 第二次登场（entryCount=2），不再触发首登失效
  assert.ok(sTeam.fighters[0].hp < hpBeforeReentry, '第二次登场（entryCount=2）不应再触发「首次上场」失效');

  // 4) #6 (反弹压至 0 血后普通回血/吸血不复活；非回血技效在死亡节点前正常结算)
  let sRefl = createBattle({
    seed: 1, mode: 'experimental',
    fighters: [
      {monsterId: 1, stats: {hp: 1000, atk: 400, def: 100, spAtk: 100, spDef: 100, spd: 300}, moveIds: [140, 141, 101, 102]},
      {monsterId: 2, stats: {hp: 2000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}, moveIds: [240, 241, 201, 202]},
    ],
  }, data);
  sRefl = stepBattle(sRefl, [101, 240], data, undefined, {meanRoll: true}); // 对手开 21 全额反弹
  sRefl.fighters[0].hp = 50; // 攻击方残血，打 141（吸血 1 + 100% 中毒 11）会被反伤压至 0 血
  sRefl = stepBattle(sRefl, [141, 241], data, undefined, {meanRoll: true});
  assert.equal(sRefl.fighters[0].hp, 0, '被反弹压至 0 血后，普通技能吸血不得把 0 血精灵吸活');
  assert.equal(sRefl.result, 'B', '攻击方在死亡结算节点①阵亡');
  assert.ok(sRefl.fighters[1].statuses.some(x => x.id === 1), '到达死亡节点①前，本招非回血附加效果（中毒）照常结算');
});
});
