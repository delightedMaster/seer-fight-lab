// Challenger identity and same-node order (#34, #35). Synthetic data; no seer-data-lab checkout needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, actingOrder, challengerOf, roundStartSides, previewTurnOrder} from './engine.mjs';
import {procRoundStartSkillEffects} from './effects/registry.mjs';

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
