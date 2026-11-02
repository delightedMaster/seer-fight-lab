import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';
import {SKILL_EFFECTS} from './effects/registry.mjs';

// Types: 1 normal, 2 water (strong vs fire), 3 fire (weak vs water).
// A water foe counters a fire pet (effectiveness 2 > 1). A fire foe does not counter a water pet.
const TYPES = [{id: 1, en: ['normal']}, {id: 2, en: ['water']}, {id: 3, en: ['fire']}];
const RELATIONS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 1}]},
  {type: 'water', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 2}]},
  {type: 'fire', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 0.5}, {type: 'fire', multiple: 1}]},
];
const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Fighter 0 uses move 1 (the move under test); fighter 1 uses move 2 (a no-effect status move).
function lab({move, self = 3, foe = 2, hp} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  const data = {
    moves, effects: [], types: TYPES, relations: RELATIONS,
    monsters: [{ID: 1, DefName: '精灵1', Type: self, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []},
      {ID: 2, DefName: '精灵2', Type: foe, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}],
  };
  const state = createBattle({seed: 7, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i === 0 ? 110 : 90},
  }))}, data);
  if (hp) hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {state, data};
}

const fx = (id, args, extra = {}) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args, ...extra});

// Runs `turns` rounds with fighter 0 using move 1 each round and returns the state after each round.
function rounds(opts, turns) {
  const {state, data} = lab(opts);
  const out = [];
  let current = state;
  for (let i = 0; i < turns; i++) {
    current = stepBattle(current, [1, 2], data);
    out.push(current);
  }
  return out;
}

// Plain-attack damage reference for a battle with no effect on the move.
const plainDamage = opts => {
  const [after] = rounds({...opts, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1);
  return 300 - after.fighters[1].hp;
};

test('天敌: 428 fixed damage only when the foe counters this pet', () => {
  const counter = rounds({move: fx(428, [50])}, 1)[0];
  assert.equal(counter.fighters[1].hp, 250);
  const neutral = rounds({move: fx(428, [50]), self: 2, foe: 3}, 1)[0];
  assert.equal(neutral.fighters[1].hp, 300);
});

test('天敌: 567 doubles the damage dealt when the foe counters this pet', () => {
  const base = plainDamage({self: 3, foe: 2});
  const doubled = 300 - rounds({move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  // Floors on both sides and a possible crit (applied after the floor) allow a difference of up to 2.
  assert.ok(Math.abs(doubled - 2 * base) <= 2, `doubled ${doubled}, base ${base}`);
  const notCounter = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  const notCounterBase = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  assert.equal(notCounter, notCounterBase);
});

test('streak: 429 fixed damage ramps per consecutive use and caps', () => {
  const after = rounds({move: fx(429, [10, 10, 25])}, 3).map(s => s.fighters[1].hp);
  assert.deepEqual(after, [290, 270, 245]);
});

test('skill aura: 611 fires on a later attack, never on the applying move', () => {
  const attack = {Category: 1, Power: 0, SideEffect: [611], SideEffectArg: [2, 30]};
  const [first, second] = rounds({move: attack}, 2);
  assert.equal(first.fighters[1].hp, 300);
  assert.equal(second.fighters[1].hp, 270);
  const status = rounds({move: fx(611, [2, 30])}, 2)[1];
  assert.equal(status.fighters[1].hp, 300);
});

test('power hook: 1443 ramps power with the consecutive-use streak and caps it', () => {
  const def = SKILL_EFFECTS.get(1443);
  const ctx = (n, power = 100) => ({hook: 'power', power, move: {ID: 1}, self: {moveStreak: {id: 1, n}}});
  const run = (n, args = [20, 60]) => { const c = ctx(n); def.apply(c, args); return c.power; };
  assert.equal(run(1), 100);
  assert.ok(Math.abs(run(2) - 120) < 1e-9);
  assert.ok(Math.abs(run(3) - 140) < 1e-9);
  assert.ok(Math.abs(run(9) - 160) < 1e-9);
  const onUse = {hook: 'onUse', move: {ID: 1}, self: {moveStreak: {id: 1, n: 2}}};
  def.apply(onUse, [20, 60]);
  assert.equal(onUse.self.moveStreak.n, 3);
});

test('HP conditions: 132 compares current HP, 845 and 645 read the self HP ratio', () => {
  const power = (hook, args, self, foe) => {
    const c = {hook: 'power', power: 100, self: {hp: self[0], maxHp: self[1]}, target: {hp: foe}, move: {ID: 1}};
    SKILL_EFFECTS.get(hook).apply(c, args);
    return c.power;
  };
  assert.equal(power(132, [], [100, 300], 200), 200);
  assert.equal(power(132, [], [300, 300], 200), 100);
  assert.equal(power(645, [3, 2], [50, 300], 300), 200);
  assert.equal(power(645, [3, 2], [150, 300], 300), 100);
  assert.ok(Math.abs(power(845, [2, 50], [200, 300], 300) - 150) < 1e-9);
  assert.equal(power(845, [2, 50], [100, 300], 300), 100);
});
