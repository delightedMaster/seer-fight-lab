import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan} from './engine.mjs';
import {applySkillHook, invokeSkillEffect} from './effects/registry.mjs';
import {applyStatusResult} from './statuses.mjs';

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
  // 矫健身姿 shape: the used slot is spent first, then every slot is topped up but never above MaxPP.
  const built = lab({moves: [{ID: 1, SideEffect: [598], SideEffectArg: [100, 2]}]});
  built.state.fighters[0].moves[1].pp = 19;
  const next = stepBattle(built.state, [1, 2], built.data);
  assert.deepEqual(next.fighters[0].moves.map(slot => slot.pp), [20, 20, 20, 20]);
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
  assert.equal(restored.next.fighters[0].moves[0].pp, 20);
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
