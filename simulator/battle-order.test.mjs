// Challenger identity and same-node order (#34, #35). Synthetic data; no seer-data-lab checkout needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, createRoundEffect, actingOrder, challengerOf, roundStartSides, previewTurnOrder, bothForcedFirst, forcedTierOf} from './engine.mjs';
import {procRoundStartSkillEffects} from './effects/registry.mjs';
import {FIRST_TIER} from './effects/conditional-crit-priority.mjs';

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

test('effect 39 (round-start PP drop) resolves before either side acts', () => {
  const s = stepBattle(battle(), [2, 3], data);
  const texts = s.events.map(e => e.text);
  const drop = texts.findIndex(t => t.includes('PP 减少了 5 点'));
  const firstUse = texts.findIndex(t => t.includes('使用「'));
  assert.ok(drop >= 0 && drop < firstUse, texts.join('\n'));
});

test('round-start skill effects follow the given side order and skip a blocked (controlled) caster', () => {
  const calls = [];
  const fs = [{name: 'A', hp: 1, moves: []}, {name: 'B', hp: 1, moves: []}];
  const move = MOVES[1];
  const run = (sides, blocked) => {
    calls.length = 0;
    procRoundStartSkillEffects(fs, [move, move], (self, target) => ({self, target, random: () => 0, log: t => calls.push(t)}),
      data, null, sides, blocked);
    return calls.slice();
  };
  assert.deepEqual(run([1, 0], () => false), ['A 的全部技能 PP 减少了 5 点', 'B 的全部技能 PP 减少了 5 点']);
  assert.deepEqual(run([0, 1], f => f.name === 'A'), ['A 的全部技能 PP 减少了 5 点']);
});

test('attacker mechanism: the defender\'s on-hit reflect (462) resolves before the attacker\'s round-effect clear (180)', () => {
  const moves = [mv(1, {SideEffect: [180]}), mv(2, {Category: 4, Power: 0, SideEffect: [462], SideEffectArg: [3, 100]}), mv(3, {Category: 4, Power: 0}), mv(4)];
  const d = {...data, moves};
  let s = createBattle({seed: 10, fighters: [901, 902].map(id => ({monsterId: id, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, d);
  s = stepBattle(s, [3, 2], d);
  s = stepBattle(s, [1, 3], d);
  const texts = s.events.filter(e => e.round === 2).map(e => e.text);
  const reflect = texts.findIndex(t => t.includes('受到 100 点固定伤害'));
  const cleared = texts.findIndex(t => t.includes('回合类效果被消除'));
  assert.ok(reflect >= 0 && cleared > reflect, texts.join('\n'));
  assert.equal(s.fighters[0].hp, 900);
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
