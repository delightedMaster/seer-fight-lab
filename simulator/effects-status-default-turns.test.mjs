import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStatus, applyStatusResult, tryInflictFromEffect, tickStatusDurations, rollDefaultStatusTurns, CLIENT_STATUS_NAMES,
  maybeConvertFlammable,
} from './statuses.mjs';
import {createBattle, stepBattle, parseEffects} from './engine.mjs';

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
  const index = CLIENT_STATUS_NAMES.indexOf('臣服');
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
