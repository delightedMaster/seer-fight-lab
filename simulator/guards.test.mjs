import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addShield, addBarrier, clearShieldBarrier, grantAttackImmune, grantAttackDamageImmune,
  grantMustCrit, applyIncomingAttack, applyPinkDamage, applyTrueDamage, critChance,
  takeMustCrit, applyCritDefenseBreak, tickGuardTimers, parseEffects, createBattle, stepBattle,
  createRoundEffect,
} from './engine.mjs';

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
