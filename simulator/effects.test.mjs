import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan} from './engine.mjs';
import {applySkillHook} from './effects/registry.mjs';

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

test('skill-gated heals proc on the applying action and later skill uses', () => {
  const first = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [57], SideEffectArg: [2, 2]}]});
  assert.equal(first.next.fighters[0].hp, 250);
  assert.equal(first.next.fighters[0].effects.find(effect => effect.id === 57).turns, 1);
  const second = stepBattle(first.next, [2, 2], first.data);
  assert.equal(second.fighters[0].hp, 300);
  assert.equal(second.fighters[0].effects.some(effect => effect.id === 57), false);
  const third = stepBattle(second, [2, 2], first.data);
  assert.equal(third.fighters[0].hp, 300);
  assert.equal(texts(third).filter(text => text.includes('点体力')).length, 2);
  assert.ok(texts(third).includes('精灵1 恢复 150 点体力'));
  assert.ok(texts(third).includes('精灵1 恢复 50 点体力'));
});

test('automatic turn damage does not also proc when a skill is used', () => {
  const first = play({moves: [{ID: 1, SideEffect: [60], SideEffectArg: [2, 40]}]});
  assert.equal(first.next.fighters[1].hp, 260);
  const second = stepBattle(first.next, [2, 2], first.data);
  assert.equal(second.fighters[1].hp, 220);
  assert.equal(texts(second).filter(text => text === '精灵2 受到 40 点固定伤害').length, 2);
});

test('flat skill heal, percent pair, low-hp double and drain fraction', () => {
  const flat = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [77], SideEffectArg: [1, 25]}]});
  assert.equal(flat.next.fighters[0].hp, 125);
  const pair = play({hp: [290, 300], moves: [{ID: 1, SideEffect: [532], SideEffectArg: [1, 2]}]});
  assert.equal(pair.next.fighters[0].hp, 300);
  assert.equal(pair.next.fighters[1].hp, 150);
  const doubled = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [707], SideEffectArg: [1, 3, 2]}]});
  assert.equal(doubled.next.fighters[0].hp, 300);
  const drained = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [597], SideEffectArg: [1, 4]}]});
  assert.equal(drained.next.fighters[1].hp, 225);
  assert.equal(drained.next.fighters[0].hp, 175);
});

test('delayed priority and damage auras wait until the next round', () => {
  const built = lab({
    spdA: 50, spdB: 200,
    moves: [
      {ID: 1, SideEffect: [843], SideEffectArg: [2, 5]},
      {ID: 2, Category: 4, Power: 0},
    ],
  });
  let state = stepBattle(built.state, [1, 2], built.data);
  assert.equal(state.events.filter(event => event.round === 1)[0].text, '精灵2 使用「技能2」');
  assert.equal(state.fighters[0].effects[0].delay, 1);
  state = stepBattle(state, [2, 2], built.data);
  assert.equal(state.events.filter(event => event.round === 2)[0].text, '精灵1 使用「技能2」');
  assert.equal(state.fighters[0].effects[0].delay, undefined);
  const attackOnly = lab({spdA: 50, spdB: 200, moves: [{ID: 2, Category: 4}]});
  attackOnly.state.fighters[0].effects.push({
    id: 481, kind: 'turn', turns: 2, hits: null, shield: null,
    spec: {op: 'priority', a: 5, attacksOnly: true},
  });
  const statusRound = stepBattle(attackOnly.state, [2, 2], attackOnly.data);
  assert.equal(statusRound.events[0].text, '精灵2 使用「技能2」');
  attackOnly.state.fighters[0].moves[1] = attackOnly.state.fighters[0].moves[1];
  const attackMove = lab({
    spdA: 50, spdB: 200, category: 1, power: 40,
    moves: [{ID: 1, Category: 1, Power: 40, SideEffect: [], SideEffectArg: []}],
  });
  attackMove.state.fighters[0].effects.push({
    id: 481, kind: 'turn', turns: 2, hits: null, shield: null,
    spec: {op: 'priority', a: 5, attacksOnly: true},
  });
  const swung = stepBattle(attackMove.state, [1, 2], attackMove.data);
  assert.equal(swung.events[0].text, '精灵1 使用「技能1」');
});

test('damage auras multiply attack damage only while active', () => {
  const plain = play({category: 1, power: 40, seed: 3, moves: [{ID: 1, Category: 1, Power: 40}]});
  const boosted = lab({category: 1, power: 40, seed: 3, moves: [{ID: 1, Category: 1, Power: 40}]});
  boosted.state.fighters[0].effects.push({
    id: 776, kind: 'turn', turns: 2, hits: null, shield: null,
    spec: {op: 'outgoingMul', a: 2, attacksOnly: true},
  });
  const swung = stepBattle(boosted.state, [1, 2], boosted.data);
  assert.ok(swung.fighters[1].hp < plain.next.fighters[1].hp);
  const fresh = lab({
    seed: 4,
    moves: [
      {ID: 1, Category: 4, Power: 0, SideEffect: [776], SideEffectArg: [3]},
      {ID: 2, Category: 1, Power: 40},
    ],
  });
  const control = lab({
    seed: 4,
    moves: [
      {ID: 1, Category: 4, Power: 0},
      {ID: 2, Category: 1, Power: 40},
    ],
  });
  const armed = stepBattle(stepBattle(fresh.state, [1, 2], fresh.data), [2, 2], fresh.data);
  const baseline = stepBattle(stepBattle(control.state, [1, 2], control.data), [2, 2], control.data);
  assert.ok(armed.fighters[1].hp < baseline.fighters[1].hp);
});

test('status reflect bounces once and effect 48 still only blocks', () => {
  const planted = lab({moves: [{ID: 1, SideEffect: [11], SideEffectArg: [100]}]});
  for (const fighter of planted.state.fighters) {
    fighter.effects.push({id: 191, kind: 'turn', turns: 2, hits: null, shield: null, reflectStatus: true, spec: {op: 'reflectStatus'}});
  }
  const bounced = stepBattle(planted.state, [1, 2], planted.data);
  assert.equal(bounced.fighters[0].statuses.some(status => status.id === 1), true);
  assert.equal(bounced.fighters[1].statuses.some(status => status.id === 1), false);
  assert.ok(texts(bounced).some(text => text.includes('免疫并反弹中毒')));
  const immune = lab({moves: [{ID: 1, SideEffect: [11], SideEffectArg: [100]}]});
  immune.state.fighters[1].effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null});
  const blocked = stepBattle(immune.state, [1, 2], immune.data);
  assert.equal(blocked.fighters[1].statuses.length, 0);
  assert.equal(blocked.fighters[0].statuses.length, 0);
  assert.ok(texts(blocked).some(text => text.includes('免疫异常')));
  const granted = play({moves: [{ID: 1, SideEffect: [191], SideEffectArg: [2]}, {ID: 2, SideEffect: [11], SideEffectArg: [100]}]});
  assert.equal(granted.next.fighters[0].statuses.length, 0);
  assert.equal(granted.next.fighters[1].statuses.some(status => status.id === 1), true);
});

test('nested wrappers invoke the child effect and reject an unknown child', () => {
  const once = play({moves: [{ID: 1, SideEffect: [585], SideEffectArg: [29, 20, 0, 0, 0, 0]}]});
  assert.equal(once.next.fighters[1].hp, 280);
  const every = play({moves: [{ID: 1, SideEffect: [433], SideEffectArg: [2, 29, 10, 0, 0, 0, 0]}]});
  assert.equal(every.next.fighters[1].hp, 290);
  const again = stepBattle(every.next, [2, 2], every.data);
  assert.equal(again.fighters[1].hp, 280);
  assert.throws(() => parseEffects({SideEffect: [585], SideEffectArg: [999, 0, 0, 0, 0, 0]}), /未支持嵌套效果 999/);
});

test('direct new-move effects: random damage, heal, execute, floor, priority and all-stat drop', () => {
  assert.equal(play({moves: [{ID: 1, SideEffect: [683], SideEffectArg: [7, 7]}]}).next.fighters[1].hp, 293);
  assert.equal(play({hp: [100, 300], moves: [{ID: 1, SideEffect: [450], SideEffectArg: [12, 12]}]}).next.fighters[0].hp, 112);
  const executed = play({hp: [300, 50], moves: [{ID: 1, SideEffect: [456], SideEffectArg: [80]}]});
  assert.equal(executed.next.fighters[1].hp, 0);
  const spared = play({moves: [{ID: 1, SideEffect: [456], SideEffectArg: [80]}]});
  assert.equal(spared.next.fighters[1].hp, 300);
  const floored = play({category: 1, power: 1, moves: [{ID: 1, Category: 1, Power: 1, SideEffect: [447], SideEffectArg: [200]}]});
  const damage = texts(floored.next).find(text => text.includes('受到') && text.includes('克制'));
  assert.match(damage, /受到 (\d+) 点伤害/);
  assert.ok(Number(damage.match(/受到 (\d+) 点伤害/)[1]) >= 200);
  const slow = lab({spdA: 40, spdB: 200, moves: [{ID: 1, SideEffect: [881], SideEffectArg: []}]});
  slow.state.fighters[0].stages.atk = -1;
  const first = stepBattle(slow.state, [1, 2], slow.data);
  assert.equal(first.events[0].text, '精灵1 使用「技能1」');
  const dropped = play({moves: [{ID: 1, SideEffect: [749], SideEffectArg: [100, 1]}]});
  assert.deepEqual(Object.values(dropped.next.fighters[1].stages), [-1, -1, -1, -1, -1, -1]);
});

test('zero-power and status moves can deal fixed damage', () => {
  const status = play({moves: [{ID: 1, Category: 4, Power: 0, SideEffect: [29], SideEffectArg: [15]}]});
  assert.equal(status.next.fighters[1].hp, 285);
  const zero = play({moves: [{ID: 1, Category: 1, Power: 0, SideEffect: [29], SideEffectArg: [15]}]});
  assert.equal(zero.next.fighters[1].hp, 285);
  assert.equal(texts(zero.next).some(text => text.includes('克制')), false);
});

test('multi-hit rolls each strike and applies side effects once', () => {
  const exact = play({
    category: 1, power: 40,
    moves: [{ID: 1, Category: 1, Power: 40, AtkNum: 3, SideEffect: [29], SideEffectArg: [15]}],
  });
  assert.equal(texts(exact.next).filter(text => text.includes('第 ') && text.includes('段')).length, 3);
  assert.equal(texts(exact.next).filter(text => text.includes('固定伤害')).length, 1);
  assert.equal(exact.next.fighters[0].moves[0].pp, 19);
  const counted = play({
    category: 1, power: 40,
    moves: [{ID: 1, Category: 1, Power: 40, SideEffect: [31], SideEffectArg: [2, 2]}],
  });
  assert.equal(texts(counted.next).filter(text => text.includes('/2 段')).length, 2);
  const move = {ID: 1, Name: '连击', Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, AtkNum: 2, SideEffect: [], SideEffectArg: []};
  const data = {types: [{id: 1, en: ['normal']}], moves: [move], effects: []};
  assert.equal(support(move, data).ok, true);
  assert.equal(experimentalPlan({...move, AtkNum: 2}, data).warnings.some(text => text.includes('特殊攻击次数')), false);
});

test('common follow-up effects cover stats, pp, heals, streaks and on-hit', () => {
  const withStatus = lab({moves: [{ID: 1, SideEffect: [1001], SideEffectArg: [1]}]});
  withStatus.state.fighters[1].statuses.push({id: 1, turns: null});
  const up = stepBattle(withStatus.state, [1, 2], withStatus.data);
  assert.deepEqual(Object.values(up.fighters[0].stages), [2, 2, 2, 2, 2, 2]);
  const plain = play({moves: [{ID: 1, SideEffect: [1001], SideEffectArg: [1]}]});
  assert.deepEqual(Object.values(plain.next.fighters[0].stages), [1, 1, 1, 1, 1, 1]);
  const blocked = play({
    hp: [100, 100],
    moves: [
      {ID: 1, SideEffect: [679], SideEffectArg: [2]},
      {ID: 2, SideEffect: [43], SideEffectArg: [2]},
    ],
  });
  assert.equal(blocked.next.fighters[1].hp, 100);
  const item = stepBattle(blocked.next, [2, {type: 'item', item: 'hp'}], blocked.data);
  assert.equal(item.fighters[1].hp, 300);
  const pp = play({moves: [{ID: 1, SideEffect: [440], SideEffectArg: [1, 2]}]});
  assert.equal(pp.next.fighters[1].moves[1].pp, 18);
  const ctx = {self: {moveStreak: null, stages: {}}, move: {ID: 1}, power: 40};
  applySkillHook('onUse', [{id: 9, args: [10, 70]}], ctx);
  ctx.power = 40;
  applySkillHook('power', [{id: 9, args: [10, 70]}], ctx);
  assert.equal(ctx.power, 40);
  applySkillHook('onUse', [{id: 9, args: [10, 70]}], ctx);
  ctx.power = 40;
  applySkillHook('power', [{id: 9, args: [10, 70]}], ctx);
  assert.equal(ctx.power, 50);
  const revenge = lab({category: 1, power: 10, moves: [{ID: 2, Category: 1, Power: 10}]});
  revenge.state.fighters[0].effects.push({
    id: 164, kind: 'turn', turns: 2, hits: null, shield: null,
    spec: {op: 'onHit', a: 100, childId: 1},
  });
  const hit = stepBattle(revenge.state, [1, 2], revenge.data);
  assert.equal(hit.fighters[1].statuses.some(status => status.id === 1), true);
  const limit = lab({category: 1, power: 10, moves: [{ID: 2, Category: 1, Power: 10}]});
  limit.state.fighters[0].effects.push({
    id: 164, kind: 'turn', turns: 1, hits: null, shield: null,
    spec: {op: 'onHit', a: 100, childId: 9999},
  });
  const missed = stepBattle(limit.state, [1, 2], limit.data);
  assert.ok(texts(missed).some(text => text.includes('实验限制')));
  const copied = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [57], SideEffectArg: [2, 2]}]});
  assert.deepEqual(cloneBattleState(copied.next), structuredClone(copied.next));
});

test('stat transfer, conditional buffs, pp restore and the damage-cap marker', () => {
  const moved = lab({moves: [{ID: 1, SideEffect: [85], SideEffectArg: []}]});
  moved.state.fighters[1].stages.atk = 2;
  moved.state.fighters[1].stages.spd = 1;
  const shifted = stepBattle(moved.state, [1, 2], moved.data);
  assert.equal(shifted.fighters[0].stages.atk, 2);
  assert.equal(shifted.fighters[0].stages.spd, 1);
  assert.equal(shifted.fighters[1].stages.atk, 0);
  const crit = lab({moves: [{ID: 1, SideEffect: [1220], SideEffectArg: [2]}]});
  crit.state.fighters[1].stages.def = 3;
  const cleared = stepBattle(crit.state, [1, 2], crit.data);
  assert.equal(cleared.fighters[1].stages.def, 0);
  assert.ok(cleared.fighters[0].mustCritTurns > 0);
  const low = lab({hp: [100, 300], moves: [{ID: 1, SideEffect: [946], SideEffectArg: [1]}]});
  low.state.fighters[0].hp = 100;
  assert.equal(stepBattle(low.state, [1, 2], low.data).fighters[0].stages.atk, 2);
  const high = lab({moves: [{ID: 1, SideEffect: [885], SideEffectArg: [1]}]});
  high.state.fighters[1].hp = 100;
  assert.equal(stepBattle(high.state, [1, 2], high.data).fighters[0].stages.atk, 2);
  const fresh = play({moves: [{ID: 1, SideEffect: [962], SideEffectArg: [1]}]});
  assert.equal(fresh.next.fighters[0].stages.atk, 2);
  const marked = play({moves: [{ID: 1, SideEffect: [697], SideEffectArg: []}]});
  assert.ok(texts(marked.next).some(text => text.includes('效果 697')));
  const restored = play({moves: [{ID: 1, SideEffect: [598], SideEffectArg: [100, 3]}]});
  assert.equal(restored.next.fighters[0].moves[0].pp, 22);
  assert.equal(restored.next.fighters[0].moves[1].pp, 23);
  const statusPink = lab({moves: [{ID: 1, SideEffect: [1084], SideEffectArg: [10]}]});
  statusPink.state.fighters[1].statuses.push({id: 5, turns: null});
  assert.equal(stepBattle(statusPink.state, [1, 2], statusPink.data).fighters[1].hp, 280);
  assert.equal(play({moves: [{ID: 1, SideEffect: [93], SideEffectArg: [100, 30]}]}).next.fighters[1].hp, 270);
  const guarded = lab({
    spdA: 50, spdB: 200,
    moves: [
      {ID: 1, SideEffect: [797], SideEffectArg: [2]},
      {ID: 2, SideEffect: [44], SideEffectArg: [3]},
    ],
  });
  const removed = stepBattle(guarded.state, [1, 2], guarded.data);
  assert.equal(removed.fighters[1].effects.some(effect => effect.id === 44), false);
  assert.equal(removed.fighters[1].effects.some(effect => effect.spec?.op === 'healBlock'), true);
});
