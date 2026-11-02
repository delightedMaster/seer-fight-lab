import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan} from './engine.mjs';


function lab(opts = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: opts.category ?? 4, Type: 1, MaxPP: 20,
    Power: opts.power ?? 0, Priority: opts.priority ?? 0, MustHit: opts.mustHit ?? true, Accuracy: 100, CritRate: 0,
    SideEffect: [], SideEffectArg: [],
  }));
  for (const spec of opts.moves ?? []) Object.assign(moves.find(move => move.ID === spec.ID), spec);
  const stats = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed: opts.seed ?? 1, fighters: [0, 1].map(i => ({
    monsterId: i + 1,
    moveIds: [1, 2, 3, 4],
    stats: {...stats, spd: i === 0 ? (opts.spdA ?? 110) : (opts.spdB ?? 90)},
  }))}, data);
  if (opts.hp) opts.hp.forEach((hp, i) => { if (hp != null) state.fighters[i].hp = hp; });
  return {state, data};
}

function play(opts, actions = [1, 2]) {
  const built = lab(opts);
  return {next: stepBattle(built.state, actions, built.data), data: built.data, state: built.state};
}

function texts(state) {
  return state.events.map(event => event.text);
}


import {validateStatusNames} from './effects/conditional-status.mjs';
const ATK = {Category: 1, Power: 40};
const STAT = {Category: 4, Power: 0};
const LAST = {spdA: 50, spdB: 200};
const fx = (id, args, extra = {}) => ({ID: 1, ...STAT, SideEffect: [id], SideEffectArg: args, ...extra});
const fa = (id, args) => fx(id, args, ATK);
const withFoe = (opts, move, setup) => {
  const built = lab({...opts, moves: [move]});
  setup?.(built.state.fighters[1], built.state.fighters[0]);
  return {built, next: stepBattle(built.state, [1, 3], built.data)};
};
const foeIds = r => r.next.fighters[1].statuses.map(s => s.id).sort();
const IMMUNE = f => f.effects.push({id: 48, kind: 'round', turns: 5, hits: null, shield: null});
const BURN = f => f.statuses.push({id: 3, turns: null});

test('explicit-duration inflict', () => {
  const r = withFoe({}, fa(603, [100, 16, 3]));
  assert.deepEqual(r.next.fighters[1].statuses, [{id: 4, turns: 2}]); // 流血 for 3 rounds, one already ticked
  assert.deepEqual(foeIds(withFoe({}, fa(603, [0, 16, 3]))), []);
  assert.throws(() => parseEffects({SideEffect: [603], SideEffectArg: [100, 16, 0]}), /无效/);
  assert.doesNotThrow(() => parseEffects({SideEffect: [603], SideEffectArg: [100, 7, 2]})); // 疲惫 with turns
});

test('random-from-list uses the seeded RNG and rejects unmodelled members', () => {
  const pick = seed => foeIds(withFoe({seed}, fa(176, [100])));
  const seen = new Set();
  for (let seed = 1; seed <= 16; seed++) {
    const a = pick(seed);
    assert.deepEqual(a, pick(seed));            // deterministic
    assert.equal(a.length, 1);
    assert.ok([1, 2, 3, 5, 7, 8].includes(a[0]));
    seen.add(a[0]);
  }
  assert.ok(seen.size >= 3);
  assert.deepEqual(foeIds(withFoe({}, fa(176, [0]))), []);
  assert.throws(() => validateStatusNames(['烧伤', '山神守护']), /未建模/);
  assert.doesNotThrow(() => parseEffects({SideEffect: [549], SideEffectArg: [2]})); // list holds 疲惫: rolled 2~3 without turns
  assert.throws(() => parseEffects({SideEffect: [451], SideEffectArg: [30, 4]}), /个数无效/);
  assert.doesNotThrow(() => parseEffects({SideEffect: [851], SideEffectArg: [2]}));
});

test('random N distinct statuses', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const ids = foeIds(withFoe({seed}, fa(451, [100, 2])));
    assert.equal(ids.length, 2);
    assert.equal(new Set(ids).size, 2);
    assert.ok(ids.every(id => [1, 2, 3].includes(id)));
  }
  assert.equal(foeIds(withFoe({}, fa(451, [100, 3]))).length, 3);
  const fixed30 = foeIds(withFoe({seed: 3}, fa(74, [])));
  assert.ok(fixed30.length <= 1);
});

test('dispel own 烧伤/冻伤/中毒 only', () => {
  const built = lab({moves: [fx(544, [])]});
  built.state.fighters[0].statuses.push({id: 1, turns: null}, {id: 3, turns: null}, {id: 11, turns: 5});
  const next = stepBattle(built.state, [1, 3], built.data);
  assert.deepEqual(next.fighters[0].statuses.map(s => s.id), [11]);
});

test('status-condition power x2 and fixed damage, both ways', () => {
  const hpAfter = (move, setup) => withFoe({}, move, setup).next.fighters[1].hp;
  const plainBurn = hpAfter({ID: 1, ...ATK}, BURN);
  assert.ok(hpAfter(fa(96, []), BURN) < plainBurn);
  assert.equal(hpAfter(fa(96, []), null), hpAfter({ID: 1, ...ATK}, null));
  assert.equal(hpAfter(fa(97, []), BURN), plainBurn); // 冻伤 only
  assert.equal(plainBurn - hpAfter(fa(467, [2, 20]), BURN), 20);
  assert.equal(hpAfter(fa(467, [2, 20]), null), hpAfter({ID: 1, ...ATK}, null));
  const two = f => f.statuses.push({id: 3, turns: null}, {id: 1, turns: null});
  assert.equal(hpAfter({ID: 1, ...ATK}, two) - hpAfter(fa(768, [10]), two), 20);
  assert.equal(hpAfter(fa(162, [10]), null), hpAfter({ID: 1, ...ATK}, null));
  assert.ok(hpAfter(fa(769, [100]), null) < hpAfter({ID: 1, ...ATK}, null));
  assert.equal(hpAfter(fa(769, [100]), BURN), plainBurn);
});

test('status-condition priority', () => {
  const first = setup => texts(withFoe(LAST, fa(1002, [1]), setup).next).find(t => t.includes('使用'));
  assert.equal(first(null).startsWith('精灵2'), true);
  assert.equal(first(BURN).startsWith('精灵1'), true);
});

test('chance KO needs the status', () => {
  assert.equal(withFoe({}, fa(495, [2, 100]), BURN).next.fighters[1].hp, 0);
  assert.ok(withFoe({}, fa(495, [2, 0]), BURN).next.fighters[1].hp > 0);
  assert.ok(withFoe({}, fa(495, [2, 100]), null).next.fighters[1].hp > 0);
});

test('消除 then inflict, with 未触发 alternative', () => {
  const round = f => f.effects.push({id: 44, kind: 'round', turns: 3, hits: null, shield: null});
  assert.deepEqual(foeIds(withFoe({}, fx(889, [6]), round)), [7]);
  assert.deepEqual(foeIds(withFoe({}, fx(889, [6]), null)), []);
  assert.deepEqual(foeIds(withFoe({}, fx(1138, [100, 6, 100, 0]), round)), [7]);
  assert.deepEqual(foeIds(withFoe({}, fx(1138, [100, 6, 100, 0]), null)), [5]);
  const up = f => { f.stages.atk = 2; };
  assert.deepEqual(foeIds(withFoe({}, fx(636, [0, 6]), up)), [7]);
  assert.deepEqual(foeIds(withFoe({}, fx(636, [0, 6]), null)), []);
  const built = lab({moves: [fx(636, [1, 6])]});
  built.state.fighters[0].stages.def = -2;
  const next = stepBattle(built.state, [1, 3], built.data);
  assert.equal(next.fighters[0].stages.def, 0);
  assert.deepEqual(next.fighters[1].statuses.map(s => s.id), [7]);
});

test('streak raises the inflict chance per consecutive use', () => {
  const built = lab({moves: [fx(782, [0, 6, 100, 100])]});
  let state = stepBattle(built.state, [1, 3], built.data);
  assert.deepEqual(state.fighters[1].statuses, []);
  state = stepBattle(state, [1, 3], built.data);
  assert.deepEqual(state.fighters[1].statuses.map(s => s.id), [7]);
});

test('inflict-on-hit aura over two rounds; applying action counts for gated, not for delayed', () => {
  const built = lab({moves: [fx(470, [2, 100, 6]), {ID: 2, ...ATK}]});
  let state = stepBattle(built.state, [1, 3], built.data);
  assert.deepEqual(state.fighters[1].statuses, []); // status move: no hit
  state = stepBattle(state, [2, 3], built.data);
  assert.deepEqual(state.fighters[1].statuses.map(s => s.id), [7]);
  state.fighters[1].statuses = [];
  state = stepBattle(state, [2, 3], built.data);
  assert.deepEqual(state.fighters[1].statuses, []); // aura expired
  // an attack carrying the effect counts itself
  assert.deepEqual(foeIds(withFoe({}, fa(470, [2, 100, 6]))), [7]);
  // delayed (下N回合) does not count the applying action
  const delayed = lab({moves: [fa(592, [2, 100, 6]), {ID: 2, ...ATK}]});
  let s = stepBattle(delayed.state, [1, 3], delayed.data);
  assert.deepEqual(s.fighters[1].statuses, []);
  s = stepBattle(s, [2, 3], delayed.data);
  assert.deepEqual(s.fighters[1].statuses.map(x => x.id), [7]);
  // min-damage gate
  assert.deepEqual(foeIds(withFoe({}, fa(729, [2, 100000, 100, 6]))), []);
  assert.deepEqual(foeIds(withFoe({}, fa(729, [2, 1, 100, 6]))), [7]);
});

test('status immunity (effect 48) blocks every inflict path', () => {
  const cases = [
    fa(603, [100, 16, 3]), fa(176, [100]), fa(451, [100, 2]), fa(74, []), fa(756, [100, 6]), fa(470, [2, 100, 6]),
    fa(1000, [100, 6, 0]),
  ];
  for (const move of cases) {
    const id = move.SideEffect[0];
    if (id === 74) { // fixed 30%: try several seeds
      for (let seed = 1; seed <= 10; seed++) assert.deepEqual(foeIds(withFoe({seed}, move, IMMUNE)), []);
      continue;
    }
    assert.deepEqual(foeIds(withFoe({}, move, IMMUNE)), [], `effect ${id}`);
  }
  const up = f => { IMMUNE(f); f.stages.atk = 2; };
  assert.deepEqual(foeIds(withFoe({}, fx(453, [0]), up)), []);
  const streak = lab({moves: [fx(782, [100, 6, 0, 100])]});
  IMMUNE(streak.state.fighters[1]);
  assert.deepEqual(stepBattle(streak.state, [1, 3], streak.data).fighters[1].statuses, []);
  const delayed = lab({moves: [fx(592, [2, 100, 6]), {ID: 2, ...ATK}]});
  IMMUNE(delayed.state.fighters[1]);
  let s = stepBattle(delayed.state, [1, 3], delayed.data);
  s = stepBattle(s, [2, 3], delayed.data);
  assert.deepEqual(s.fighters[1].statuses, []);
});
