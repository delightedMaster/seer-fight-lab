import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStatus, addWeaknessLayer, isControlled, hasStatusImmunity, hasPriorityBlock, blocksFifthSkill,
  tickStatusesOnOpponentActionStart, tickStatusesOnRoundEnd, tickStatusDurations,
  maybeWakeFromSleep, maybeConvertFlammable, modifyAccuracyForStatus, modifyOutgoingPowerForStatus,
  modifyIncomingAttackForStatus, blindCancelsAttack, shishenCancelsStatusMove, tryInflictFromEffect,
} from './statuses.mjs';
import {createBattle, stepBattle, createRoundEffect} from './engine.mjs';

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
