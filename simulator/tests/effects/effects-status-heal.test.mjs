// Consolidated test suite: effects-status.test.mjs, effects-status-default-turns.test.mjs, effects-heal-pp.test.mjs, effects-misc.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan} from '../../engine.mjs';
import {validateStatusNames} from '../../effects/conditional-status.mjs';
import {applyStatus, applyStatusResult, tryInflictFromEffect, tickStatusDurations, rollDefaultStatusTurns, CLIENT_STATUS_NAMES, maybeConvertFlammable, engineStatusFromClient} from '../../statuses.mjs';

describe('effects-status', () => {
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
  assert.deepEqual(foeIds(withFoe({}, fx(1138, [0, 6, 100, 0]), round)), [5]);
  assert.deepEqual(foeIds(withFoe({}, fx(1138, [100, 6, 100, 0]), null)), []);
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
});

describe('effects-status-default-turns', () => {
// helper.json group 4002: 124 (declared turns win, otherwise random 2~3), 126 (re-application refreshes), 127 (present = success).

const noop = () => {};
const sequence = values => {
  let i = 0;
  const calls = {n: 0};
  const random = () => { calls.n++; return values[i++ % values.length]; };
  return {random, calls};
};
const fighter = (extra = {}) => ({name: 'F', statuses: [], effects: [], stages: {atk: 0, spAtk: 0, spd: 0, accuracy: 0}, hp: 100, maxHp: 100, ...extra});
const tick = (fighters, random) => tickStatusDurations(fighters, {
  damage: () => 0, heal: () => 0, random, log: noop, canStage: () => true, blocksStatus: () => false,
});

test('rollDefaultStatusTurns is uniform over {2, 3}', () => {
  assert.equal(rollDefaultStatusTurns(() => 0), 2);
  assert.equal(rollDefaultStatusTurns(() => 0.49), 2);
  assert.equal(rollDefaultStatusTurns(() => 0.5), 3);
  assert.equal(rollDefaultStatusTurns(() => 0.999), 3);
});

test('untimed infliction lasts the rolled 2 or 3 turns, then ends', () => {
  for (const [roll, turns] of [[0, 2], [0.9, 3]]) {
    const f = fighter();
    applyStatus(f, 7, null, noop, undefined, false, () => roll);
    assert.deepEqual(f.statuses, [{id: 7, turns}]);
    for (let round = 1; round < turns; round++) {
      tick([f], () => 0.5);
      assert.deepEqual(f.statuses, [{id: 7, turns: turns - round}]);
    }
    tick([f], () => 0.5);
    assert.deepEqual(f.statuses, []);
  }
});

test('declared turns win and draw nothing from the RNG', () => {
  const {random, calls} = sequence([0.9]);
  const f = fighter();
  applyStatus(f, 7, 5, noop, undefined, false, random);
  assert.deepEqual(f.statuses, [{id: 7, turns: 5}]);
  assert.equal(calls.n, 0);
});

test('re-applying a status refreshes its duration, including untimed to rolled', () => {
  const f = fighter({statuses: [{id: 7, turns: 3}]});
  applyStatus(f, 7, 2, noop);
  assert.deepEqual(f.statuses, [{id: 7, turns: 2}]);
  applyStatus(f, 7, null, noop, undefined, false, () => 0.9);
  assert.deepEqual(f.statuses, [{id: 7, turns: 3}]);
  const result = applyStatusResult(f, 7, null, noop, undefined, () => 0);
  assert.deepEqual(result, {processed: true, succeeded: true, reason: 'refreshed'});
  assert.deepEqual(f.statuses, [{id: 7, turns: 2}]);
});

test('immune and failed inflictions do not draw the duration', () => {
  const immune = fighter({effects: [{id: 48, kind: 'round', turns: 2}]});
  const {random, calls} = sequence([0]);
  assert.equal(applyStatus(immune, 7, null, noop, undefined, false, random), false);
  assert.equal(calls.n, 0);

  const self = fighter({name: 'S'});
  const target = fighter({name: 'T'});
  const failed = sequence([0.5]);
  // Chance 0: only the chance roll is drawn.
  assert.equal(tryInflictFromEffect({id: 15, args: [0]}, self, target, failed.random, noop).succeeded, false);
  assert.equal(failed.calls.n, 1);
  assert.deepEqual(target.statuses, []);
});

test('reflected infliction lands on the source with its own rolled duration', () => {
  const self = fighter({name: 'S'});
  const target = fighter({name: 'T', effects: [{id: 999, kind: 'round', turns: 2, reflectStatus: true}]});
  const {random, calls} = sequence([0.9, 0.9]);
  const result = tryInflictFromEffect({id: 15, args: [100]}, self, target, random, noop);
  assert.equal(result.succeeded, false);
  assert.equal(result.reason, 'reflected');
  assert.deepEqual(target.statuses, []);
  assert.deepEqual(self.statuses, [{id: 7, turns: 3}]);
  assert.equal(calls.n, 2); // chance roll + the source's duration roll
});

test('conversion on expiry (焚烬 -> 烧伤) rolls the converted status duration', () => {
  const f = fighter({statuses: [{id: 20, turns: 1}]});
  tick([f], () => 0.9);
  assert.deepEqual(f.statuses, [{id: 3, turns: 3}]);
  assert.equal(f.stages.accuracy, -1);
});

test('conversions (转化) ignore immunity and blocksStatus; 易燃 keeps its remaining turns', () => {
  const data = {types: [{id: 3, en: ['fire']}]};
  const target = fighter({statuses: [{id: 19, turns: 2}], effects: [{id: 48, kind: 'round', turns: 2}]});
  const {random, calls} = sequence([0.9]);
  maybeConvertFlammable(target, {Category: 2, Type: 3}, data, noop, {random});
  assert.deepEqual(target.statuses, [{id: 3, turns: 2}]); // immune to 异常, still converts, keeps 2 turns
  assert.equal(calls.n, 0); // no RNG draw when turns carry over

  const nullTurns = fighter({statuses: [{id: 19, turns: null}]});
  maybeConvertFlammable(nullTurns, {Category: 2, Type: 3}, data, noop, {random: () => 0.9});
  assert.deepEqual(nullTurns.statuses, [{id: 3, turns: 3}]); // untimed 易燃 rolls 2~3
});

test('expiring 冰封 converts to 冻伤 2~3 turns even under immunity and blocksStatus', () => {
  const f = fighter({statuses: [{id: 16, turns: 1}], effects: [{id: 48, kind: 'round', turns: 2}]});
  tickStatusDurations([f], {
    damage: () => 0, heal: () => 0, random: () => 0, log: noop, canStage: () => true, blocksStatus: () => true,
  });
  assert.deepEqual(f.statuses, [{id: 2, turns: 2}]);
  assert.equal(f.stages.spd, -1);
});

test('battle: 疲惫 and 冰封 without a duration are now supported and expire', () => {
  assert.doesNotThrow(() => parseEffects({SideEffect: [173], SideEffectArg: [100, 7]}));
  assert.doesNotThrow(() => parseEffects({SideEffect: [173], SideEffectArg: [100, 15]}));
  const fx = (id, args) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args});
  const built = lab({moves: [fx(173, [100, 15])]});
  const next = stepBattle(built.state, [1, 3], built.data);
  const [status] = next.fighters[1].statuses;
  assert.equal(status.id, 16);
  assert.ok([1, 2].includes(status.turns), `turns after one round: ${status.turns}`);
});

test('unmodelled statuses stay unsupported without a duration', () => {
  const index = CLIENT_STATUS_NAMES.indexOf('沸涌');
  assert.throws(() => parseEffects({SideEffect: [173], SideEffectArg: [100, index]}), /参数 1 无效/);
});

function lab(opts = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0,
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
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: i === 0 ? 110 : 90},
  }))}, data);
  return {state, data};
}
});

describe('effects-heal-pp', () => {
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


const ATK = {Category: 1, Power: 40};
const STAT = {Category: 4, Power: 0};
const SEED = 2;
const FIRST = {spdA: 200, spdB: 50};
const fx = (id, args, extra = {}) => ({ID: 1, ...STAT, SideEffect: [id], SideEffectArg: args, ...extra});
const fa = (id, args) => fx(id, args, ATK);
const run = (opts, move) => play({...opts, moves: [move]});
const self = r => r.next.fighters[0];
const foe = r => r.next.fighters[1];
const ppOf = (fighter, id) => fighter.moves.find(slot => slot.id === id).pp;

test('PP actions cap restores at maxPp and floor drops at 0', () => {
  // 自然扣 PP 位于行动结束时（时点一览 §5）：技效回 PP 上限为 MaxPP，行动结束再扣本次使用技能 1 点 PP
  const built = lab({moves: [fx(444, [])]});
  built.state.fighters[0].moves.find(slot => slot.id === 3).pp = 19;
  built.state.fighters[1].moves.find(slot => slot.id === 3).pp = 0;
  const next = stepBattle(built.state, [1, 2], built.data);
  assert.equal(ppOf(next.fighters[0], 1), 19); // topped at 20 during effect, then -1 at action end
  assert.equal(ppOf(next.fighters[0], 3), 20); // 19 + 1 -> 20
  assert.equal(ppOf(next.fighters[1], 3), 0);  // floor
  assert.equal(ppOf(next.fighters[1], 4), 19);
  const fullBuilt = lab({moves: [fx(87, [])]});
  fullBuilt.state.fighters[0].moves.find(slot => slot.id === 3).pp = 5;
  const fullNext = stepBattle(fullBuilt.state, [1, 2], fullBuilt.data);
  assert.equal(ppOf(fullNext.fighters[0], 1), 19);
  assert.equal(ppOf(fullNext.fighters[0], 3), 20);
  const drop = run(FIRST, fx(700, [100]));
  assert.ok(foe(drop).moves.every(slot => slot.pp === 0));
  const restoreBuilt = lab({moves: [fa(134, [100000, 5])]});
  restoreBuilt.state.fighters[0].moves.find(slot => slot.id === 3).pp = 12;
  const restoreNext = stepBattle(restoreBuilt.state, [1, 2], restoreBuilt.data);
  assert.equal(ppOf(restoreNext.fighters[0], 1), 19);
  assert.equal(ppOf(restoreNext.fighters[0], 3), 17);
  const zero = run({}, fx(656, [100, 2]));
  assert.equal(foe(zero).moves.filter(slot => slot.pp === 0).length, 2);
  const none = run({}, fx(656, [0, 2]));
  assert.equal(foe(none).moves.filter(slot => slot.pp === 0).length, 0);
  const missedBuilt = lab({moves: [fa(1821, [3])]});
  missedBuilt.state.fighters[0].moves.find(slot => slot.id === 3).pp = 15;
  const missedNext = stepBattle(missedBuilt.state, [1, 2], missedBuilt.data);
  assert.equal(ppOf(missedNext.fighters[0], 1), 19);
  assert.equal(ppOf(missedNext.fighters[0], 3), 18);
  const koBuilt = lab({hp: [300, 1], moves: [fa(1286, [])]});
  koBuilt.state.fighters[0].moves.find(slot => slot.id === 3).pp = 4;
  const koNext = stepBattle(koBuilt.state, [1, 2], koBuilt.data);
  assert.equal(ppOf(koNext.fighters[0], 1), 19);
  assert.equal(ppOf(koNext.fighters[0], 3), 20);
  const nokoBuilt = lab({moves: [fa(1286, [])]});
  nokoBuilt.state.fighters[0].moves.find(slot => slot.id === 3).pp = 4;
  const nokoNext = stepBattle(nokoBuilt.state, [1, 2], nokoBuilt.data);
  assert.equal(ppOf(nokoNext.fighters[0], 1), 19);
  assert.equal(ppOf(nokoNext.fighters[0], 3), 4);
});

test('消除 conditions: success, nothing to clear and blocked, clearing once', () => {
  const withEffect = effects => {
    const built = lab({hp: [100, 300], moves: [fx(945, [])]});
    built.state.fighters[1].effects.push(...effects);
    return stepBattle(built.state, [1, 2], built.data);
  };
  const cleared = withEffect([{id: 44, kind: 'round', turns: 3, hits: null, shield: null}]);
  assert.equal(cleared.fighters[0].hp, 300);
  assert.equal(cleared.fighters[1].effects.filter(e => e.kind === 'round').length, 0);
  assert.equal(texts(cleared).filter(t => t.includes('回合类效果被消除')).length, 1);
  assert.equal(withEffect([]).fighters[0].hp, 100);
  const blocked = withEffect([
    {id: 44, kind: 'round', turns: 3, hits: null, shield: null},
    {id: 821, kind: 'round', turns: 3, hits: null, shield: null},
  ]);
  assert.equal(blocked.fighters[0].hp, 100);
  assert.equal(blocked.fighters[1].effects.length, 2);
  // stage version
  const up = hasUp => {
    const built = lab({hp: [100, 300], moves: [fx(485, [])]});
    if (hasUp) built.state.fighters[1].stages.atk = 2;
    return stepBattle(built.state, [1, 2], built.data);
  };
  assert.equal(up(true).fighters[0].hp, 300);
  assert.equal(up(true).fighters[1].stages.atk, 0);
  assert.equal(up(false).fighters[0].hp, 100);
});

test('消除 alternatives: 未触发 heal, healBlock and PP zero', () => {
  const cast = (id, args, setup) => {
    const built = lab({hp: [100, 300], moves: [fx(id, args)]});
    setup?.(built.state.fighters[1]);
    return stepBattle(built.state, [1, 2], built.data);
  };
  const withRound = f => f.effects.push({id: 44, kind: 'round', turns: 3, hits: null, shield: null});
  assert.deepEqual(cast(1423, [100, 6, 3], withRound).fighters[1].statuses.map(s => s.id), [7]);
  assert.equal(cast(1423, [100, 6, 3], withRound).fighters[0].hp, 100);
  assert.equal(cast(1423, [0, 6, 3], withRound).fighters[0].hp, 200);
  assert.equal(cast(1423, [100, 6, 3]).fighters[0].hp, 100);
  const dry = cast(1361, [2], null);
  assert.equal(dry.fighters[1].effects.some(e => e.spec?.op === 'healBlock'), true);
  const wet = cast(1361, [2], f => { f.stages.def = 1; });
  assert.equal(wet.fighters[0].hp, 300);
  assert.equal(wet.fighters[1].effects.some(e => e.spec?.op === 'healBlock'), false);
  assert.equal(cast(905, [3], f => { f.stages.def = 1; }).fighters[1].effects[0].spec.op, 'healBlock');
  assert.equal(cast(805, [4], f => { f.stages.def = 1; }).fighters[1].moves.filter(s => s.pp === 0).length, 4);
  assert.equal(cast(805, [4]).fighters[1].moves.filter(s => s.pp === 0).length, 0);
  assert.equal(cast(913, [50], withRound).fighters[0].effects[0].spec.a, 1.5);
});

test('crit condition on heal and not-crit drain', () => {
  const plain = run({hp: [100, 300], seed: SEED}, fa(496, []));
  assert.equal(self(plain).hp, 100);
  const built = lab({hp: [100, 300], moves: [fa(496, [])]});
  built.state.fighters[0].mustCritHits = 1;
  assert.equal(stepBattle(built.state, [1, 2], built.data).fighters[0].hp, 300);
  const noCrit = run({hp: [100, 300], seed: SEED}, fa(844, [4]));
  assert.equal(plain.next.fighters[1].hp - foe(noCrit).hp, 75);
});

test('streak drain escalates with consecutive use and stops at the cap', () => {
  const built = lab({hp: [100, 300], moves: [fx(837, [50, 30, 80])]});
  let state = stepBattle(built.state, [1, 3], built.data);
  assert.equal(state.fighters[1].hp, 250);
  state = stepBattle(state, [1, 3], built.data);
  assert.equal(state.fighters[1].hp, 250 - 80);
  state = stepBattle(state, [1, 3], built.data);
  assert.equal(state.fighters[1].hp, 250 - 160);
  assert.equal(state.fighters[0].moveStreak.n, 3);
});

test('heal with low-HP modifier, pink damage and drains', () => {
  const low = run({hp: [100, 300]}, fx(1239, [2, 2]));
  assert.equal(self(low).hp, 250);
  assert.equal(foe(low).hp, 150);
  const high = run({hp: [200, 300]}, fx(1239, [2, 2]));
  assert.equal(foe(high).hp, 300);
  assert.equal(self(run({hp: [100, 300]}, fx(900, [3, 2]))).hp, 300);
  assert.equal(self(run({hp: [200, 300]}, fx(900, [3, 2]))).hp, 300);
  const drainFoe = run({hp: [100, 300]}, fx(894, [60]));
  assert.equal(foe(drainFoe).hp, 300 - 120);
  assert.equal(foe(run({hp: [300, 100]}, fx(894, [60]))).hp, 40);
  const dealt = run({hp: [100, 300]}, fa(1249, [50]));
  const base = run({hp: [100, 300]}, {ID: 1, ...ATK});
  const damage = 300 - foe(base).hp;
  assert.equal(foe(dealt).hp, foe(base).hp);
  assert.equal(self(dealt).hp, 100 + Math.floor(damage / 2));
  const built = lab({hp: [100, 300], moves: [fa(1249, [50])]});
  built.state.fighters[1].statuses.push({id: 1, turns: null});
  const withStatus = stepBattle(built.state, [1, 2], built.data);
  assert.ok(withStatus.fighters[1].hp < foe(base).hp);
});

test('skill-gated drain aura fires on the applying action and the next round only', () => {
  const built = lab({hp: [200, 300], moves: [fx(971, [2, 4, 2])]});
  let state = stepBattle(built.state, [1, 3], built.data);
  assert.equal(state.fighters[1].hp, 225);
  state = stepBattle(state, [2, 3], built.data);
  assert.equal(state.fighters[1].hp, 150);
  state = stepBattle(state, [2, 3], built.data);
  assert.equal(state.fighters[1].hp, 150);
  assert.equal(state.fighters[0].effects.some(e => e.id === 971), false);
  // dealt-damage aura: heals from later attacks
  const aura = lab({hp: [100, 300], moves: [fx(417, [2, 50]), {ID: 2, ...ATK}]});
  let s = stepBattle(aura.state, [1, 3], aura.data);
  assert.equal(s.fighters[0].hp, 100);
  s = stepBattle(s, [2, 3], aura.data);
  assert.equal(s.fighters[0].hp, 100 + Math.floor((300 - s.fighters[1].hp) / 2));
});

test('healBlock stops skill heals but not damage', () => {
  const blocked = lab({hp: [100, 300], moves: [fx(438, [100, 2])]});
  blocked.state.fighters[0].effects.push({id: 679, kind: 'turn', turns: 3, hits: null, shield: null, spec: {op: 'healBlock'}});
  const result = stepBattle(blocked.state, [1, 2], blocked.data);
  assert.equal(result.fighters[0].hp, 100);
  assert.equal(run({hp: [100, 300]}, fx(438, [100, 2])).next.fighters[0].hp, 250);
  const drain = lab({hp: [100, 300], moves: [fx(894, [60])]});
  drain.state.fighters[0].effects.push({id: 679, kind: 'turn', turns: 3, hits: null, shield: null, spec: {op: 'healBlock'}});
  const drained = stepBattle(drain.state, [1, 2], drain.data);
  assert.equal(drained.fighters[1].hp, 180); // low HP doubled the drain
  assert.equal(drained.fighters[0].hp, 100);
});

test('validation rejects bad heal arguments', () => {
  assert.throws(() => parseEffects({SideEffect: [1239], SideEffectArg: [0, 2]}), /无效/);
  assert.throws(() => parseEffects({SideEffect: [656], SideEffectArg: [101, 2]}), /无效/);
  assert.throws(() => parseEffects({SideEffect: [971], SideEffectArg: [0, 4, 2]}), /无效/);
  assert.doesNotThrow(() => parseEffects({SideEffect: [837], SideEffectArg: [50, 30, 80]}));
});

test('SELF_PP_RESTORE_IDS lists exactly the table entries that restore own PP', async () => {
  const {readFileSync} = await import('node:fs');
  const src = readFileSync(new URL('../../effects/conditional-heal.mjs', import.meta.url), 'utf8');
  const {SELF_PP_RESTORE_IDS} = await import('../../effects/conditional-heal.mjs');
  const found = new Set();
  for (const line of src.split('\n')) {
    if (!/ppAdd\('self'|ppFull\('self'/.test(line)) continue;
    for (const m of line.matchAll(/(\d+): \[/g)) found.add(Number(m[1]));
  }
  assert.deepEqual([...found].sort((a, b) => a - b), [...SELF_PP_RESTORE_IDS].sort((a, b) => a - b));
});
});

describe('effects-misc', () => {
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
});
