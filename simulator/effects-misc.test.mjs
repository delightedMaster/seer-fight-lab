import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';

// Batch 10 (misc conditional effects). Fighter 0 uses move 1 under test; fighter 1 uses a no-effect status move.
// Types: 1 normal, 2 water (takes 0.5 from normal), 3 fire, 4 ghost (immune to normal).
const TYPES = [{id: 1, en: ['normal']}, {id: 2, en: ['water']}, {id: 3, en: ['fire']}, {id: 4, en: ['ghost']}];
const RELATIONS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 0.5}, {type: 'fire', multiple: 1}, {type: 'ghost', multiple: 0}]},
  {type: 'water', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 2}, {type: 'ghost', multiple: 1}]},
  {type: 'fire', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 0.5}, {type: 'fire', multiple: 1}, {type: 'ghost', multiple: 1}]},
  {type: 'ghost', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 1}, {type: 'ghost', multiple: 1}]},
];
const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};

function lab({move, move2, foeType = 1, setupSelf, setupFoe, hp = [300, 300], seed = 5} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  if (move2) Object.assign(moves[1], move2);
  const data = {
    moves, effects: [], types: TYPES, relations: RELATIONS,
    monsters: [{ID: 1, DefName: '精灵1', Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []},
      {ID: 2, DefName: '精灵2', Type: foeType, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}],
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i === 0 ? 110 : 90},
  }))}, data);
  state.fighters.forEach((f, i) => { f.hp = hp[i]; });
  setupSelf?.(state.fighters[0]);
  setupFoe?.(state.fighters[1]);
  return {state, data};
}

const ATK = {Category: 1, Power: 60};
const fx = (id, args, extra = {}) => ({...ATK, SideEffect: [id], SideEffectArg: args, ...extra});
const once = opts => {
  const {state, data} = lab(opts);
  return stepBattle(state, [1, 2], data);
};
const foeDrop = opts => 300 - once(opts).fighters[1].hp;

test('微弱 removal (760): a weak relation hits like a neutral one, immunity stays', () => {
  const neutral = foeDrop({move: {...ATK}, foeType: 1});
  const weakPlain = foeDrop({move: {...ATK}, foeType: 2});
  const weakNoWeak = foeDrop({move: fx(760, []), foeType: 2});
  assert.ok(weakPlain < neutral, 'plain weak hit is reduced');
  assert.equal(weakNoWeak, neutral, 'with 760 the weak hit is treated as neutral');
  assert.equal(foeDrop({move: fx(760, []), foeType: 4}), 0, 'immune (0) is not changed');
  // Only this move: a plain move against the same weak foe is still reduced.
  assert.equal(foeDrop({move: {...ATK}, foeType: 2}), weakPlain);
});

test('per-use ramp (795): the damage of each consecutive use grows by a step, capped, and resets on another move', () => {
  // Each round starts from the same battle RNG state, so every use rolls the same and only the multiplier differs.
  const run = (move, actions, move2) => {
    const {state, data} = lab({move, move2, hp: [1000, 1000]});
    const out = [];
    let cur = state;
    actions.forEach(action => {
      cur.rng = 12345;
      const next = stepBattle(cur, action, data);
      out.push(cur.fighters[1].hp - next.fighters[1].hp);
      cur = next;
    });
    return out;
  };
  const plain = run({...ATK}, [[1, 2], [1, 2], [1, 2], [1, 2], [1, 2]]);
  const ramp = run(fx(795, [10, 25]), [[1, 2], [1, 2], [1, 2], [1, 2], [1, 2]]);
  // Use k (1-based) gets min(25, 10 k) percent, the first use included. Floors allow a point of rounding.
  [10, 20, 25, 25, 25].forEach((pct, i) => {
    assert.ok(Math.abs(ramp[i] - plain[i] * (1 + pct / 100)) <= 1, `use ${i + 1}: ${ramp[i]} vs ${plain[i]} x ${1 + pct / 100}`);
  });
  // Another streak move in between takes the shared streak over (effect 9 convention; plain moves do not break it),
  // so the next use of move 1 is a first use again (10%).
  const mixed = run(fx(795, [10, 25]), [[1, 2], [2, 2], [1, 2]], fx(795, [10, 25], {ID: 2}));
  assert.ok(Math.abs(mixed[2] - plain[0] * 1.1) <= 1, `after reset: ${mixed[2]} vs ${plain[0]} x 1.1`);
});

test('全属性+N doubling: 893 needs full HP, 1014 above 1/d, 1397 below 1/d', () => {
  const stageAtk = opts => once(opts).fighters[0].stages.atk;
  assert.equal(stageAtk({move: fx(893, [1]), hp: [300, 300]}), 2);
  assert.equal(stageAtk({move: fx(893, [1]), hp: [299, 300]}), 1);
  assert.equal(stageAtk({move: fx(1014, [1, 2]), hp: [200, 300]}), 2, '200 > 300/2');
  assert.equal(stageAtk({move: fx(1014, [1, 2]), hp: [100, 300]}), 1, '100 is not above 300/2');
  assert.equal(stageAtk({move: fx(1397, [1, 2]), hp: [100, 300]}), 2, '100 < 300/2');
  assert.equal(stageAtk({move: fx(1397, [1, 2]), hp: [200, 300]}), 1, '200 is not below 300/2');
});

test('guard state doubling: 1326 reads the shield, 1910 reads the barrier, both on the applying move', () => {
  const stageAtk = opts => once(opts).fighters[0].stages.atk;
  assert.equal(stageAtk({move: fx(1326, [1]), setupSelf: f => { f.shield = 10; }}), 2);
  assert.equal(stageAtk({move: fx(1326, [1])}), 1);
  assert.equal(stageAtk({move: fx(1910, [1]), setupSelf: f => { f.barrier = 10; }}), 2);
  assert.equal(stageAtk({move: fx(1910, [1]), setupSelf: f => { f.shield = 10; }}), 1, 'a shield is not a barrier');
});

test('outgoing 1086: damage rises while the user has less HP than the foe', () => {
  const base = foeDrop({move: {...ATK}, hp: [100, 300]});
  const boosted = foeDrop({move: fx(1086, [50]), hp: [100, 300]});
  assert.ok(Math.abs(boosted - base * 1.5) <= 2, `${boosted} vs ${base} x 1.5`);
  assert.equal(foeDrop({move: fx(1086, [50]), hp: [300, 100]}), foeDrop({move: {...ATK}, hp: [300, 100]}));
});
