// Consolidated test suite: effects.test.mjs, first-tier-effects.test.mjs, effects-round-binding.test.mjs, effects-unsettled-fix.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan, forcedTierOf, createRoundEffect, clearRoundEffects} from '../../engine.mjs';
import {applySkillHook, invokeSkillEffect} from '../../effects/registry.mjs';
import {applyStatusResult} from '../../statuses.mjs';
import {FIRST_TIER, forcedFirst} from '../../effects/conditional-crit-priority.mjs';
import {parseEffects as parseEffects__s3} from '../../effects/validation.mjs';

describe('effects', () => {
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
  // Eat-moon (532): pink damage equals actual HP healed (10 here, not theoretical 150).
  assert.equal(pair.next.fighters[1].hp, 290);
  const pairFullHeal = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [532], SideEffectArg: [1, 2]}]});
  assert.equal(pairFullHeal.next.fighters[0].hp, 250);
  assert.equal(pairFullHeal.next.fighters[1].hp, 150);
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

test('effects 585 / 433 / 448 read a six-stat stage vector, not a nested effect id', () => {
  // 幻彩流光 [1,0,0,0,1,0]: 攻击 +1、速度 +1. The first value used to be run as effect 1 (drain).
  const once = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [585], SideEffectArg: [1, 0, 0, 0, 1, 0]}]});
  assert.equal(once.next.fighters[0].stages.atk, 1);
  assert.equal(once.next.fighters[0].stages.spd, 1);
  assert.equal(once.next.fighters[0].stages.accuracy, 0);
  assert.equal(once.next.fighters[0].hp, 100);
  // 夜魔之舞 [0,1,1,1,1,1]: 防御、特攻、特防、速度、命中 +1.
  const dance = play({moves: [{ID: 1, SideEffect: [585], SideEffectArg: [0, 1, 1, 1, 1, 1]}]});
  assert.deepEqual(dance.next.fighters[0].stages, {atk: 0, def: 1, spAtk: 1, spDef: 1, accuracy: 1, spd: 1});
  // 硬化皮肤 433 [3,0,1,0,1,0,0]: 3 回合内每回合防御、特防 +1, starting on the cast round.
  const every = play({moves: [{ID: 1, SideEffect: [433], SideEffectArg: [3, 0, 1, 0, 1, 0, 0]}]});
  assert.equal(every.next.fighters[0].stages.def, 1);
  const again = stepBattle(every.next, [2, 2], every.data);
  assert.equal(again.fighters[0].stages.def, 2);
  assert.equal(again.fighters[0].stages.spDef, 2);
  // 448 [2,0,-1,0,0,0,0]: 2 回合内每回合对手防御 -1.
  const foe = play({moves: [{ID: 1, SideEffect: [448], SideEffectArg: [2, 0, -1, 0, 0, 0, 0]}]});
  assert.equal(foe.next.fighters[1].stages.def, -1);
  assert.equal(foe.next.fighters[0].stages.def, 0);
  assert.equal(stepBattle(foe.next, [2, 2], foe.data).fighters[1].stages.def, -2);
  assert.throws(() => parseEffects({SideEffect: [585], SideEffectArg: [7, 0, 0, 0, 0, 0]}), /能力等级向量无效/);
  assert.throws(() => parseEffects({SideEffect: [448], SideEffectArg: [0, 0, -1, 0, 0, 0, 0]}), /回合类效果参数无效/);
});

test('effect 598 PP restore stops at each slot MaxPP', () => {
  // 矫健身姿 shape（时点一览·自然扣 PP 在行动结束时）：技效先将各槽回满至 MaxPP，行动结束再扣本次使用技能 1 点 PP。
  const built = lab({moves: [{ID: 1, SideEffect: [598], SideEffectArg: [100, 2]}]});
  built.state.fighters[0].moves[1].pp = 19;
  const next = stepBattle(built.state, [1, 2], built.data);
  assert.deepEqual(next.fighters[0].moves.map(slot => slot.pp), [19, 20, 20, 20]);
});

test('stage vector drops respect stat-down immunity but raises still apply', () => {
  const ctx = effectCtx({blockDown: true});
  assert.equal(invokeSkillEffect(448, [2, 0, -1, 0, 0, 0, 0], ctx).succeeded, true);
  assert.equal(ctx.target.stages.def, 0);
  const mixed = effectCtx({blockDown: true});
  invokeSkillEffect(585, [1, -1, 0, 0, 0, 0], mixed);
  assert.equal(mixed.self.stages.atk, 1);
  assert.equal(mixed.self.stages.def, 0);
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

// 2026-11-05: multi-hit is one damage formula ×N (official note L99), so it logs one damage line marked "N 段".
test('multi-hit resolves one damage formula ×N and applies side effects once', () => {
  const exact = play({
    category: 1, power: 40,
    moves: [{ID: 1, Category: 1, Power: 40, AtkNum: 3, SideEffect: [29], SideEffectArg: [15]}],
  });
  const hits = exact.next.events.filter(e => e.hits === 3);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].damage % 3, 0, 'total is the single-hit damage ×3');
  assert.equal(texts(exact.next).filter(text => text.includes('固定伤害')).length, 1);
  assert.equal(exact.next.fighters[0].moves[0].pp, 19);
  const counted = play({
    category: 1, power: 40,
    moves: [{ID: 1, Category: 1, Power: 40, SideEffect: [31], SideEffectArg: [2, 2]}],
  });
  assert.equal(counted.next.events.filter(e => e.hits === 2).length, 1);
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
  assert.equal(restored.next.fighters[0].moves[0].pp, 19);
  assert.equal(restored.next.fighters[0].moves[1].pp, 20);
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

function effectFighter(extra = {}) {
  return {
    name: extra.name ?? 'A',
    hp: extra.hp ?? 100,
    maxHp: extra.maxHp ?? 300,
    effects: [],
    statuses: extra.statuses ? extra.statuses.map(status => ({...status})) : [],
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0, ...(extra.stages ?? {})},
    moves: (extra.moves ?? [{id: 1, pp: 5}]).map(slot => ({...slot})),
    moveStreak: extra.moveStreak,
  };
}

function effectCtx(extra = {}) {
  const self = effectFighter({name: 'A', ...(extra.self ?? {})});
  const target = effectFighter({name: 'B', hp: 200, ...(extra.target ?? {})});
  const ctx = {
    self, target, foe: target, round: 1, side: 0,
    hook: extra.hook, move: extra.move ?? {ID: 1, Category: 1},
    dealt: extra.dealt ?? 40, power: extra.power ?? 40, outgoingMul: 1, priorityAdd: 0,
    movedFirst: extra.movedFirst ?? false, targetHpBefore: extra.targetHpBefore ?? target.hp,
    random: extra.random ?? (() => 0),
    canStage: () => extra.canStage ?? true,
    blocksStatDown: () => extra.blockDown ?? false,
    clearRound: extra.clearRound ?? (() => ({cleared: 0, blocked: false, removed: []})),
    grantMustCrit(fighter, spec) { fighter.mustCritTurns = spec.turns; },
    log() {},
    heal(fighter, amount) {
      const gained = Math.min(fighter.maxHp - fighter.hp, Math.max(0, Math.floor(amount)));
      fighter.hp += gained;
      return gained;
    },
    damage(fighter, amount) {
      const lost = Math.min(fighter.hp, Math.max(0, Math.floor(amount)));
      fighter.hp -= lost;
      return lost;
    },
  };
  ctx.applyPink = (_fighter, amount) => Math.max(0, Math.floor(amount));
  ctx.applyTrue = (_fighter, amount) => Math.max(0, Math.floor(amount));
  return ctx;
}

function reported(id, args, extra) {
  return invokeSkillEffect(id, args, effectCtx(extra));
}

test('new effects report boolean success for soul chaining', () => {
  const ids = [9, 31, 57, 60, 77, 85, 93, 101, 164, 191, 433, 440, 447, 448, 450, 456, 481, 532, 585, 597, 598, 679, 683, 693, 697, 707, 749, 776, 797, 843, 881, 885, 925, 946, 962, 986, 1001, 1048, 1084, 1220];
  const happy = {
    9: [[5, 100], {hook: 'onUse'}],
    31: [[2, 4]],
    57: [[2, 2], {self: {hp: 300, maxHp: 300}}],
    60: [[2, 40]],
    77: [[1, 25]],
    85: [[], {target: {stages: {atk: 2}}}],
    93: [[100, 15]],
    101: [[50]],
    164: [[2, 100, 1]],
    191: [[2]],
    433: [[2, 1, 0, 0, 0, 0, 0]],
    440: [[2, 2]],
    447: [[10]],
    448: [[2, 0, -1, 0, 0, 0, 0]],
    450: [[10, 20]],
    456: [[80], {targetHpBefore: 40}],
    481: [[2, 1]],
    532: [[1, 2]],
    585: [[1, 0, 0, 0, 1, 0]],
    597: [[1, 4]],
    598: [[100, 5]],
    679: [[2]],
    683: [[10, 20]],
    693: [[2, 50]],
    697: [[]],
    707: [[1, 3, 2]],
    749: [[100, 1]],
    776: [[2]],
    797: [[2], {clearRound: () => ({cleared: 1, blocked: false, removed: []})}],
    843: [[2, 1]],
    881: [[], {self: {stages: {atk: -1}}}],
    885: [[1], {self: {hp: 250}, target: {hp: 100}}],
    925: [[50], {self: {hp: 300, maxHp: 300}}],
    946: [[1], {self: {hp: 100}, target: {hp: 250}}],
    962: [[1]],
    986: [[50], {movedFirst: true}],
    1001: [[1], {target: {statuses: [{id: 5, turns: null}]}}],
    1048: [[50], {target: {statuses: [{id: 5, turns: null}]}}],
    1084: [[15]],
    1220: [[2], {target: {stages: {def: 3}}}],
  };
  assert.deepEqual(Object.keys(happy).map(Number).sort((a, b) => a - b), ids);
  for (const id of ids) {
    const [args, extra] = happy[id];
    const result = reported(id, args, extra);
    assert.equal(typeof result.succeeded, 'boolean', String(id));
    assert.notEqual(result.reason, 'unreported', String(id));
    if (id !== 697) assert.equal(result.succeeded, true, String(id));
  }
  assert.equal(reported(697, []).succeeded, false);
  assert.equal(reported(697, []).reason, 'no-effect');

  const fullHeal = reported(57, [2, 2], {self: {hp: 300, maxHp: 300}});
  assert.equal(fullHeal.succeeded, true);
  assert.equal(fullHeal.reason, 'applied');
  const streak = effectCtx({hook: 'onUse', move: {ID: 7}});
  assert.equal(invokeSkillEffect(9, [5, 40], streak).succeeded, true);
  assert.equal(invokeSkillEffect(9, [5, 40], streak).succeeded, true);
  streak.hook = 'power';
  streak.power = 10;
  assert.equal(invokeSkillEffect(9, [5, 40], streak).succeeded, true);
  assert.equal(streak.power, 15);
  const idle = effectCtx({self: {moveStreak: {id: 1, n: 1}}, power: 10});
  assert.equal(invokeSkillEffect(9, [5, 40], idle).succeeded, false);
  assert.equal(idle.power, 10);

  assert.equal(reported(31, [1, 1]).succeeded, false);
  assert.equal(reported(447, [0]).succeeded, false);
  assert.equal(reported(101, [50], {self: {hp: 300, maxHp: 300}, dealt: 40}).succeeded, false);
  assert.equal(reported(450, [10, 20], {self: {hp: 300, maxHp: 300}}).succeeded, false);
  assert.equal(reported(93, [100, 15], {random: () => 1}).succeeded, false);
  assert.equal(reported(93, [100, 0]).succeeded, false);
  assert.equal(reported(456, [50], {targetHpBefore: 80}).succeeded, false);
  assert.equal(reported(683, [0, 0]).succeeded, false);
  assert.equal(reported(1084, [0]).succeeded, false);
  assert.equal(reported(85, []).succeeded, false);
  assert.equal(reported(749, [100, 1], {random: () => 1}).succeeded, false);
  assert.equal(reported(749, [100, 1], {blockDown: true}).succeeded, false);
  assert.equal(reported(1220, [2]).succeeded, false);
  assert.equal(reported(797, [2]).succeeded, false);
  assert.equal(reported(598, [100, 5], {random: () => 1}).succeeded, false);
  assert.equal(reported(598, [100, 5], {self: {moves: []}}).succeeded, false);
  assert.equal(reported(925, [50], {self: {hp: 100, maxHp: 300}}).succeeded, false);
  assert.equal(reported(986, [50], {movedFirst: false}).succeeded, false);
  assert.equal(reported(1048, [50]).succeeded, false);
  assert.equal(reported(881, []).succeeded, false);
  assert.equal(reported(885, [0], {self: {hp: 250}, target: {hp: 100}}).succeeded, false);

  assert.equal(reported(585, [0, 0, 0, 0, 0, 0]).succeeded, false);
  assert.equal(reported(585, [6, 0, 0, 0, 0, 0], {self: {stages: {atk: 6}}}).succeeded, false);
  const mirror = effectCtx();
  mirror.target.effects.push({id: 191, kind: 'turn', turns: 2, reflectStatus: true});
  const bounced = invokeSkillEffect(11, [100], mirror);
  assert.equal(bounced.succeeded, false);
  assert.equal(bounced.reason, 'reflected');
  assert.equal(applyStatusResult(mirror.target, 1, null, () => {}, mirror.self, () => 0.5).reason, 'reflected');
});

test('effects 58 and 1220 with arg 1 make the next round crit, not the one after', () => {
  const attack = {ID: 2, Category: 1, Power: 40};
  const foeCrit = list => list.some(text => text.startsWith('精灵2 受到') && text.includes('致命一击'));
  for (const [id, setup] of [[58, () => {}], [1220, state => { state.fighters[1].stages.atk = 1; }]]) {
    const built = lab({seed: 1, moves: [{ID: 1, SideEffect: [id], SideEffectArg: [1]}, attack]});
    setup(built.state);
    const round1 = stepBattle(built.state, [1, 3], built.data);
    assert.equal(round1.fighters[0].mustCritTurns, 1, `effect ${id} stores N+1 and ticks once`);
    const round2 = stepBattle(round1, [2, 3], built.data);
    assert.equal(foeCrit(texts(round2)), true, `effect ${id}: the next round crits`);
    assert.equal(round2.fighters[0].mustCritTurns, 0, `effect ${id}: timer is spent`);
    const round3 = stepBattle(round2, [2, 3], built.data);
    assert.equal(foeCrit(round3.events.filter(event => event.round === 3).map(event => event.text)), false, `effect ${id}: round 3 does not crit`);
  }
});
});

describe('first-tier-effects', () => {
// 必先 sources (step 2): next-round grants (666 / 83 / 1552 / 777 / 823 / 827 / 1310 / 1817) and same-round low-HP 必先
// (1251 / 1634 / 1412), ranked by FIRST_TIER. Synthetic data; side 0 is always the slower side.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const mv = (ID, o = {}) => ({ID, Name: 'm' + ID, Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...o});
const STATUS = mv(3, {Category: 4, Power: 0});
function duel(m1, {gender, setup = () => {}, m4 = mv(4)} = {}) {
  const moves = [m1, mv(2), STATUS, m4];
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [901, 902].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const s = createBattle({seed: 10, fighters: [901, 902].map((id, i) => ({monsterId: id, stats: {...BASE, spd: i ? 200 : 50}, moveIds: [1, 2, 3, 4],
    soul: {mode: 'off'}, experimental: true, ...(i === 0 && gender ? {gender} : {})}))}, data);
  setup(s);
  return {s, data};
}
const firstSide = st => st.events.filter(e => e.round === st.round).find(e => e.moveId != null)?.side;
// A 「下 N 回合」 grant is stored with a one-round delay; read the stored tier (0 = no grant).
const tierOn = f => Math.max(0, ...(f.effects || []).filter(e => e.spec?.op === 'forceFirst').map(e => e.spec.tier));

test('666 (status skill): next round the slower side attacks first and crits; tier 属性下回合无条件必先', () => {
  const {s, data} = duel(mv(1, {Category: 4, Power: 0, SideEffect: [666]}));
  const r1 = stepBattle(s, [1, 3], data);
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.statusNextRound);
  const r2 = stepBattle(r1, [2, 4], data);
  assert.equal(firstSide(r2), 0);
  assert.ok(r2.events.some(e => e.round === 2 && e.text.includes('打出致命一击')));
});

test('83: male → 下两回合必定先手 (all skills); female → must crit; unset → nothing', () => {
  const male = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}), {gender: 'male'});
  let st = stepBattle(male.s, [1, 3], male.data);
  st = stepBattle(st, [3, 4], male.data);
  assert.equal(firstSide(st), 0, 'status skill also goes first');
  const female = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}), {gender: 'female'});
  const f1 = stepBattle(female.s, [1, 3], female.data);
  assert.equal(tierOn(f1.fighters[0]), 0);
  assert.ok(f1.fighters[0].mustCritTurns > 0);
  const none = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}));
  assert.ok(stepBattle(none.s, [1, 3], none.data).events.some(e => e.text.includes('未设置性别')));
});

test('777 / 827 grant 必先 only when the clear succeeds; 827 also doubles next-round attack damage', () => {
  const up = s => { s.fighters[1].stages.atk = 2; };
  for (const [id, args] of [[777, [1]], [827, [1, 1]]]) {
    const hit = duel(mv(1, {SideEffect: [id], SideEffectArg: args}), {setup: up});
    const r1 = stepBattle(hit.s, [1, 3], hit.data);
    assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound, String(id));
    assert.equal(firstSide(stepBattle(r1, [2, 4], hit.data)), 0, String(id));
    const miss = duel(mv(1, {SideEffect: [id], SideEffectArg: args}));
    assert.equal(tierOn(stepBattle(miss.s, [1, 3], miss.data).fighters[0]), 0, `${id} without foe stat-ups`);
  }
  const doubled = duel(mv(1, {SideEffect: [827], SideEffectArg: [1, 1]}), {setup: up});
  const plain = duel(mv(1, {SideEffect: [777], SideEffectArg: [1]}), {setup: up});
  const dealt = d => { const r1 = stepBattle(d.s, [1, 3], d.data); const r2 = stepBattle(r1, [2, 3], d.data); return r1.fighters[1].hp - r2.fighters[1].hp; };
  assert.ok(dealt(doubled) > dealt(plain) * 1.6);
});

test('1310 steals before damage and then grants 必先; 1817 needs a cleared round effect; 823 needs the foe alive', () => {
  const steal = duel(mv(1, {SideEffect: [1310], SideEffectArg: [1]}), {setup: s => { s.fighters[1].stages.atk = 2; }});
  const r1 = stepBattle(steal.s, [1, 3], steal.data);
  const texts = r1.events.map(e => e.text);
  assert.ok(texts.findIndex(t => t.includes('能力提升被吸取')) < texts.findIndex(t => t.includes('点伤害')));
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound);
  assert.equal(r1.fighters[0].stole1310, undefined);
  const clear = duel(mv(1, {SideEffect: [1817]}), {setup: s => { s.fighters[1].effects.push({id: 44, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'}); }});
  assert.equal(tierOn(stepBattle(clear.s, [1, 3], clear.data).fighters[0]), FIRST_TIER.attackNextRound);
  const noClear = duel(mv(1, {SideEffect: [1817]}));
  assert.equal(tierOn(stepBattle(noClear.s, [1, 3], noClear.data).fighters[0]), 0);
  const alive = duel(mv(1, {SideEffect: [823], SideEffectArg: [1]}));
  assert.equal(tierOn(stepBattle(alive.s, [1, 3], alive.data).fighters[0]), FIRST_TIER.attackNextRound);
});

test('same-round low-HP 必先 (1251 / 1634 / 1412) and the higher tier wins between them', () => {
  for (const [id, limit] of [[1251, 200], [1634, 250], [1412, 300]]) {
    const low = duel(mv(1, {SideEffect: [id]}), {setup: s => { s.fighters[0].hp = limit - 1; }});
    assert.equal(firstSide(stepBattle(low.s, [1, 4], low.data)), 0, `${id} below ${limit}`);
    const high = duel(mv(1, {SideEffect: [id]}), {setup: s => { s.fighters[0].hp = limit; }});
    assert.equal(firstSide(stepBattle(high.s, [1, 4], high.data)), 1, `${id} at ${limit}`);
  }
  // Side 0: 1251 (低于 200, tier 3) at 150 HP; side 1 (faster): 1634 (低于 250, tier 2) at 150 HP → side 0 first.
  const both = duel(mv(1, {SideEffect: [1251]}), {m4: mv(4, {SideEffect: [1634]}), setup: s => { s.fighters[0].hp = 150; s.fighters[1].hp = 150; }});
  assert.equal(firstSide(stepBattle(both.s, [1, 4], both.data)), 0);
  assert.equal(forcedTierOf(FIRST_TIER.below300 * 1000 + 3), FIRST_TIER.below300);
});

test('1552 keeps all three grants: 必先, 必中 and 必定致命 for the next 2 rounds', () => {
  const {s, data} = duel(mv(1, {Category: 4, Power: 0, SideEffect: [1552]}));
  const r1 = stepBattle(s, [1, 3], data);
  const ops = r1.fighters[0].effects.map(e => e.spec?.op).sort();
  assert.deepEqual(ops, ['forceFirst', 'sure']);
  assert.ok(r1.fighters[0].mustCritTurns > 0);
  assert.ok(r1.events.some(e => e.text.includes('下 2 回合攻击必定命中')));
  const r2 = stepBattle(r1, [2, 4], data);
  assert.equal(firstSide(r2), 0);
});

test('1630: 攻击条件必先 only when the foe picks an attack; on a hit X% inflicts the status', () => {
  const m1 = mv(1, {SideEffect: [1630], SideEffectArg: [100, 6]});   // client status 6 = 害怕
  const vsAttack = duel(m1);
  const r = stepBattle(vsAttack.s, [1, 4], vsAttack.data);
  assert.equal(firstSide(r), 0, 'slower side goes first against an attack');
  assert.ok(r.fighters[1].statuses.length > 0, 'status on hit');
  const vsStatus = duel(m1);
  const q = stepBattle(vsStatus.s, [1, 3], vsStatus.data);
  assert.equal(firstSide(q), 1, 'no 必先 against a status move');
  assert.equal(q.fighters[1].statuses.length, 0);
  // Tier 攻击条件必先 beats a held 攻击下回合无条件必先 on the other side.
  const tiers = duel(m1, {setup: s => s.fighters[1].effects.push({id: 694, kind: 'turn', turns: 2, spec: {op: 'forceFirst', attacksOnly: true, tier: FIRST_TIER.attackNextRound}})});
  assert.equal(firstSide(stepBattle(tiers.s, [1, 4], tiers.data)), 0);
});

test('801: clear success → 必先 next N rounds and heal by the full damage dealt for M rounds', () => {
  const {s, data} = duel(mv(1, {SideEffect: [801], SideEffectArg: [1, 1]}), {setup: st => { st.fighters[1].stages.atk = 2; st.fighters[0].hp = 500; }});
  const r1 = stepBattle(s, [1, 3], data);
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound);
  const before = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [2, 3], data);
  assert.equal(firstSide(r2), 0);
  const dealt = r1.fighters[1].hp - r2.fighters[1].hp;
  assert.equal(r2.fighters[0].hp, Math.min(r2.fighters[0].maxHp, before + dealt));
  const none = duel(mv(1, {SideEffect: [801], SideEffectArg: [1, 1]}));
  assert.equal(tierOn(stepBattle(none.s, [1, 3], none.data).fighters[0]), 0);
});
});

describe('effects-round-binding', () => {
// 回合类效果 binding (docs/round-binding.md): 消除对手 / 自身 / 双方 clear by the side an effect is bound to.
// Caster-bound effects (478 seal, 54 outgoing down, 723 priority down) are stored on the caster with spec.actsOn 'foe'.
// Foe-bound effects (679 heal block) are stored on the foe. Count-based effects (46 / 49) are never cleared.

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

test('魂印 lockRound 生效时阻止断回合，强制清除仍可执行', () => {
  const f = {effects: [
    {id: 849, kind: 'turn', turns: 1, origin: 'soul', spec: {op: 'lockRound'}},
    {id: 47, kind: 'round', turns: 3},
  ]};
  assert.equal(clearRoundEffects(f).blocked, true);
  assert.ok(f.effects.some(e => e.id === 47));
  assert.ok(clearRoundEffects(f, {force: true}).cleared > 0);
  assert.ok(!f.effects.some(e => e.id === 47));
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
});

describe('effects-unsettled-fix', () => {
const parseEffects = parseEffects__s3;
// Unsettled-effect audit fixes: shapes that rejected real negative / zero-category data.
// Synthetic data only (same lab style as effects-stage-ops / effects-defense).

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const STATUS = {Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const ATTACK = {...STATUS, Category: 1, Power: 40};
const fx = (id, args) => ({...STATUS, SideEffect: [id], SideEffectArg: args});

// Fighter 0 (faster) uses move 1 under test, fighter 1 uses move 2 (attack or status) in the duel helper.
function lab({m1 = {}, m2 = {}, seed = 5} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({...STATUS, ID, Name: '技能' + ID}));
  Object.assign(moves[0], m1);
  Object.assign(moves[1], m2);
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i === 0 ? 110 : 90},
  }))}, data);
  return {state, data};
}
const run = (opts, actions = [1, 2]) => {
  const {state, data} = lab(opts);
  return stepBattle(state, actions, data);
};

test('425 accepts the real negative delta: foe loses 2 on two random stats, self gains 2 on the same stats', () => {
  // 21877 贪婪风暴 is registered as [2, -2] in the real data.
  const after = run({m1: fx(425, [2, -2])});
  const foeKeys = Object.keys(after.fighters[1].stages).filter(k => after.fighters[1].stages[k] !== 0);
  assert.equal(foeKeys.length, 2);
  for (const key of foeKeys) {
    assert.equal(after.fighters[1].stages[key], -2);
    assert.equal(after.fighters[0].stages[key], 2);
  }
  // Positive magnitudes keep the same meaning (foe loses them).
  const positive = run({m1: fx(425, [2, 2])});
  assert.deepEqual(positive.fighters[1].stages, after.fighters[1].stages);
  // The real skill has no warnings left.
  const real = {...STATUS, ID: 1, SideEffect: [425], SideEffectArg: [2, -2]};
  assert.deepEqual(parseEffects(real), [{id: 425, args: [2, -2]}]);
});

test('425 / 198 still reject a zero or out-of-range stage delta', () => {
  for (const id of [425, 198]) {
    assert.throws(() => parseEffects({...STATUS, SideEffect: [id], SideEffectArg: [2, 0]}), /参数 1 无效/);
    assert.throws(() => parseEffects({...STATUS, SideEffect: [id], SideEffectArg: [2, -7]}), /参数 1 无效/);
  }
});

test('198 accepts the real negative delta (忍·钩爪无情 is [2, -2]) and applies it to the foe only', () => {
  const after = run({m1: fx(198, [2, -2])});
  const foeKeys = Object.keys(after.fighters[1].stages).filter(k => after.fighters[1].stages[k] !== 0);
  assert.equal(foeKeys.length, 2);
  for (const key of foeKeys) assert.equal(after.fighters[1].stages[key], -2);
  assert.ok(Object.values(after.fighters[0].stages).every(v => v === 0));
});

test('599 category 0 applies to physical and special attacks alike', () => {
  // Damage taken by fighter 0 when fighter 1 attacks with the given category, with and without the reduction.
  const hit = (category, m1 = {}) => {
    const after = run({m1, m2: {...ATTACK, Category: category}}, [1, 2]);
    return 300 - after.fighters[0].hp;
  };
  for (const category of [1, 2]) {
    const full = hit(category);
    assert.ok(full > 1, '基准伤害应大于 1');
    // Real data for 599 is [turns, category, percent]; 0 = all categories, so a 50% cut halves both kinds of hit.
    assert.equal(hit(category, fx(599, [3, 0, 50])), Math.floor(full * 0.5));
  }
  // The shape now validates category 0, and still rejects anything outside 0 / 1 / 2.
  assert.deepEqual(parseEffects({...STATUS, SideEffect: [599], SideEffectArg: [3, 0, 50]}), [{id: 599, args: [3, 0, 50]}]);
  assert.throws(() => parseEffects({...STATUS, SideEffect: [599], SideEffectArg: [3, 3, 50]}), /参数 1 无效/);
});

test('real skills 21877 (425) and 28777 (599) plan without warnings for their effects', () => {
  const data = lab().data;
  data.moves.push({...STATUS, ID: 21877, Name: '贪婪风暴', SideEffect: [425], SideEffectArg: [2, -2]});
  data.moves.push({...STATUS, ID: 28777, Name: '致虚守静', SideEffect: [599, 106], SideEffectArg: [2, 0, 100, 2]});
  for (const id of [21877, 28777]) {
    const move = data.moves.find(m => m.ID === id);
    assert.deepEqual(experimentalPlan(move, data).warnings.filter(w => /效果 (425|599) /.test(w)), []);
  }
});
});
