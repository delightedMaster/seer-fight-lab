// 回合类效果 binding (docs/round-binding.md): 消除对手 / 自身 / 双方 clear by the side an effect is bound to.
// Caster-bound effects (478 seal, 54 outgoing down, 723 priority down) are stored on the caster with spec.actsOn 'foe'.
// Foe-bound effects (679 heal block) are stored on the foe. Count-based effects (46 / 49) are never cleared.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, createRoundEffect, clearRoundEffects} from './engine.mjs';

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
// Moves are shared by both fighters. 1 = 478 (status), 2 = 180 (attack that clears the foe's 回合类), 3 = plain status,
// 4 = 679 (attack, heal block on the foe), 6 = 1237 (status, clears both sides; the fifth move).
function lab(extra = {}) {
  const moves = [1, 2, 3, 4, 6].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0,
    SideEffect: [], SideEffectArg: [],
  }));
  Object.assign(moves[0], {SideEffect: [478], SideEffectArg: [3]});
  Object.assign(moves[1], {Category: 1, Power: 40, SideEffect: [180], SideEffectArg: []});
  Object.assign(moves[3], {Category: 1, Power: 40, SideEffect: [679], SideEffectArg: [3]});
  Object.assign(moves[4], {SideEffect: [1237], SideEffectArg: []});
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [6]})),
  };
  // Fighter 0 is faster unless `first` says otherwise.
  const state = createBattle({seed: 7, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4, 6], stats: {...STATS, spd: i === 0 ? 200 : 50},
  }))}, data);
  return {state, data, ...extra};
}

const names = fighter => fighter.effects.map(e => e.id);
const blocked = events => events.some(e => /属性技能无效/.test(e.text));

test('caster-bound seal stays on the caster: foe clears it, caster clearing the foe does not', () => {
  const {state, data} = lab();
  // Round 1: fighter 0 casts 478 (seal, bound to fighter 0) and fighter 1 uses a plain status move, which is 无效.
  let s = stepBattle(state, [1, 3], data);
  assert.deepEqual(names(s.fighters[0]), [478]);
  assert.equal(s.fighters[0].effects[0].bind, 'self');
  assert.equal(s.fighters[0].effects[0].spec.actsOn, 'foe');
  assert.equal(s.fighters[1].effects.length, 0);
  assert.ok(blocked(s.events.filter(e => e.round === 1)), 'fighter 1 status move blocked in round 1');
  // Round 2: fighter 0 uses 消除对手 (attack 180) on fighter 1. The seal is not fighter 1's, so it stays.
  s = stepBattle(s, [2, 3], data);
  assert.deepEqual(names(s.fighters[0]), [478]);
  assert.ok(blocked(s.events.filter(e => e.round === 2)), 'seal still blocks fighter 1 while fighter 0 holds it');
  // Round 3: fighter 1 uses 消除对手 (attack 180) on fighter 0. The seal is removed; fighter 1's status move works again.
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[0].effects.length, 0);
  s = stepBattle(s, [3, 3], data);
  assert.equal(blocked(s.events.filter(e => e.round === s.round)), false, 'fighter 1 status move works after the seal is cleared');
});

test('foe-bound heal block is removed by the caster 消除对手 (fighter 0 clears fighter 1)', () => {
  const {state, data} = lab();
  let s = stepBattle(state, [4, 3], data);
  const healBlock = s.fighters[1].effects.find(e => e.id === 679);
  assert.ok(healBlock, 'heal block stored on the foe');
  assert.equal(healBlock.bind, 'foe');
  assert.equal(s.fighters[0].effects.some(e => e.id === 679), false);
  s = stepBattle(s, [2, 3], data);
  assert.equal(s.fighters[1].effects.some(e => e.id === 679), false, 'caster 消除对手 removes the heal block');
});

test('821 protection blocks clearing; 46 and 49 (次数类) are never cleared', () => {
  const {state, data} = lab();
  const protectedState = cloneWith(state, 1, [createRoundEffect(821, [2]), createRoundEffect(44, [2])]);
  let s = stepBattle(protectedState, [2, 3], data);
  assert.deepEqual(names(s.fighters[1]), [821, 44]);
  assert.ok(s.events.some(e => /受保护/.test(e.text)));

  const countState = cloneWith(state, 1, [createRoundEffect(46, [2]), createRoundEffect(49, [30]), createRoundEffect(44, [2])]);
  s = stepBattle(countState, [2, 3], data);
  assert.deepEqual(names(s.fighters[1]), [46, 49], 'timed 44 cleared, count-based 46 / 49 kept');
});

test('消除双方 (1237) clears both sides; trait-origin effects are kept', () => {
  const {state, data} = lab();
  let s = cloneWith(state, 0, [createRoundEffect(44, [3])]);
  s = cloneWith(s, 1, [createRoundEffect(47, [3]), createRoundEffect(46, [1])]);
  s.fighters[1].effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self', origin: 'trait'});
  s = stepBattle(s, [6, 3], data);
  assert.deepEqual(names(s.fighters[0]), []);
  assert.deepEqual(names(s.fighters[1]), [46, 48], 'both sides cleared of timed effects; 次数类 46 and trait 48 kept');
  assert.ok(s.fighters.every(f => f.moves.every(slot => slot.pp === 0)), 'PP of both sides zeroed by 1237');
});

test('timed must-crit / immunity counters are cleared; hit-count counters are not', () => {
  const fighter = {effects: [], mustCritTurns: 2, attackImmuneTurns: 0, attackDamageImmuneTurns: 1, mustCritHits: 3, attackImmuneHits: 2};
  const result = clearRoundEffects(fighter);
  assert.equal(result.cleared, 2);
  assert.deepEqual([fighter.mustCritTurns, fighter.attackDamageImmuneTurns, fighter.mustCritHits, fighter.attackImmuneHits], [0, 0, 3, 2]);
});

test('clearRoundEffects skips count-based and trait-origin entries', () => {
  const fighter = {effects: [
    createRoundEffect(46, [1]), createRoundEffect(44, [1]),
    {id: 60, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'trait'},
    {id: 855, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true},
    {id: 191, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self'},
  ]};
  const result = clearRoundEffects(fighter);
  assert.equal(result.cleared, 2);
  assert.deepEqual(fighter.effects.map(e => e.id), [46, 60, 855]);
});

test('1179 clears foe round effects and grants count-based extra outgoing boost immune to round clear', () => {
  const {data} = lab();
  const m1179 = {ID: 7, Name: '消强增伤', Category: 1, Type: 1, MaxPP: 10, Power: 50, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [1179], SideEffectArg: [2, 100]};
  const d = {
    ...data,
    moves: [...data.moves.map(m => (m.ID === 4 ? {...m, Category: 1, Power: 50, SideEffect: [], SideEffectArg: []} : m)), m1179],
    monsters: data.monsters.map(m => ({...m, regularMoveIds: [...m.regularMoveIds, 7]})),
  };
  let s = createBattle({seed: 1, fighters: [0, 1].map(i => ({monsterId: i + 1, stats: {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: i ? 90 : 120}, moveIds: [7, 2, 3, 4]}))}, d);

  // Without foe round effects: fails to grant 1179
  let s0 = stepBattle(s, [7, 3], d);
  assert.equal(s0.fighters[0].effects.some(e => e.id === 1179), false);

  // With foe round effect: clears it, grants 2-hit 1179 (+100% extra) countBased aura
  s0.fighters[1].effects.push(createRoundEffect(47, [2]));
  let s1 = stepBattle(s0, [7, 3], d);
  const fx = s1.fighters[0].effects.find(e => e.id === 1179);
  assert.equal(fx?.countBased, true);
  assert.equal(fx?.spec.left, 2);

  // Status move (3) neither consumes 1179 nor gets boosted; foe 180 does not clear countBased 1179
  let s2 = stepBattle(s1, [3, 2], d);
  assert.equal(s2.fighters[0].effects.find(e => e.id === 1179)?.spec.left, 2);

  // Attacking with move 4 (Power 50) consumes 1 charge and applies ~2x (AMP_EXTRA)
  const hpBefore = s2.fighters[1].hp;
  let s3 = stepBattle(s2, [4, 3], d);
  assert.equal(s3.fighters[0].effects.find(e => e.id === 1179)?.spec.left, 1);
  const dealtBoosted = hpBefore - s3.fighters[1].hp;

  let s4 = stepBattle(s3, [4, 3], d);
  assert.equal(s4.fighters[0].effects.some(e => e.id === 1179), false, 'exhausted after 2 attacks');
  const hpAfterExhaust = s4.fighters[1].hp;
  let s5 = stepBattle(s4, [4, 3], d);
  const dealtUnboosted = hpAfterExhaust - s5.fighters[1].hp;
  assert.ok(dealtBoosted > dealtUnboosted * 1.5);
});

function cloneWith(state, index, effects) {
  const next = structuredClone(state);
  next.fighters[index].effects = effects;
  return next;
}
