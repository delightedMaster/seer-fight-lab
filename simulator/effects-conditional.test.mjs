import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan} from './engine.mjs';
import {engineStatusFromClient} from './statuses.mjs';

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
const FIRST = {spdA: 200, spdB: 50};
const LAST = {spdA: 50, spdB: 200};
const fx = (id, args, extra = {}) => ({ID: 1, ...ATK, SideEffect: [id], SideEffectArg: args, ...extra});
const run = (opts, move) => play({...opts, moves: [move]});
const self = r => r.next.fighters[0];
const foe = r => r.next.fighters[1];
const plain = opts => play({...opts, moves: [{ID: 1, ...ATK}]});

test('先出手 / 后出手 conditions gate the same action', () => {
  const base = plain(FIRST).next.fighters[1].hp;
  assert.equal(foe(run(FIRST, fx(405, [30]))).hp, base - 30);
  assert.equal(foe(run(LAST, fx(405, [30]))).hp, plain(LAST).next.fighters[1].hp);
  assert.equal(foe(run(LAST, fx(402, [30]))).hp, plain(LAST).next.fighters[1].hp - 30);
  assert.equal(foe(run(FIRST, fx(402, [30]))).hp, base);
  assert.equal(self(run({...FIRST, hp: [100, 300]}, fx(565, [2]))).hp, 250);
  assert.equal(self(run({...LAST, hp: [100, 300]}, fx(565, [2]))).hp, 100 + 0 + (self(plain({...LAST, hp: [100, 300]})).hp - 100));
});

test('stat stage actions: single stat, all stats, vector, foe side and chance', () => {
  assert.equal(self(run(LAST, fx(186, [4, 100, 1]))).stages.spd, 1);
  assert.equal(self(run(FIRST, fx(186, [4, 100, 1]))).stages.spd, 0);
  assert.equal(self(run(LAST, fx(186, [4, 0, 1]))).stages.spd, 0);
  assert.equal(foe(run(FIRST, fx(122, [5, 100, -2]))).stages.accuracy, -2);
  assert.equal(foe(run(LAST, fx(148, [0, 100, -1]))).stages.atk, -1);
  const all = self(run(FIRST, fx(877, [1]))).stages;
  assert.deepEqual(Object.values(all).filter(v => v === 1).length, 6);
  const vec = self(run({hp: [300, 1]}, fx(650, [2, 0, 0, 0, 1, 0]))).stages;
  assert.equal(vec.atk, 2);
  assert.equal(vec.spd, 1);
  assert.equal(foe(run(FIRST, fx(938, [1]))).stages.def, -2);
  assert.equal(foe(run(LAST, fx(938, [1]))).stages.def, -1);
});

test('击败 / 未击败对手', () => {
  const koHp = {hp: [100, 1], ...FIRST};
  const killed = run(koHp, fx(672, []));
  assert.equal(foe(killed).hp, 0);
  assert.equal(self(run({hp: [100, 1]}, fx(672, []))).hp, 300);
  assert.equal(self(run({hp: [100, 300]}, fx(672, []))).hp < 300, true);
  assert.equal(self(run({hp: [100, 1]}, fx(1049, [1]))).stages.atk, 1);
  assert.equal(self(run({hp: [100, 300]}, fx(1049, [1]))).stages.atk, 0);
  assert.equal(self(run({hp: [100, 300]}, fx(983, [1]))).stages.atk, 1);
  assert.equal(self(run({hp: [100, 1]}, fx(983, [1]))).stages.atk, 0);
  const fresh = plain({hp: [100, 300]}).next.fighters[0].hp;
  assert.equal(self(run({hp: [100, 300]}, fx(579, [5]))).hp, fresh + 60);
  assert.equal(self(run({hp: [100, 1]}, fx(579, [5]))).hp, fresh);
});

test('damage thresholds low and high, including the dealt comparison', () => {
  assert.equal(self(run({}, fx(1008, [1, 77]))).shield, 77);
  assert.equal(self(run({}, fx(1008, [100000, 77]))).shield || 0, 0);
  assert.equal(self(run({}, fx(1120, [100000, 55]))).shield, 55);
  assert.equal(self(run({}, fx(1120, [1, 55]))).shield || 0, 0);
  const base = plain({}).next.fighters[1].hp;
  assert.equal(base - foe(run(FIRST, fx(1066, [100000, 40, 60]))).hp, 100);
  assert.equal(base - foe(run(LAST, fx(1066, [100000, 40, 60]))).hp, 40);
  assert.equal(foe(run(FIRST, fx(1066, [1, 40, 60]))).hp, plain(FIRST).next.fighters[1].hp);
  assert.equal(self(run({hp: [100, 300]}, fx(949, [100000]))).hp, 300);
  assert.equal(self(run({hp: [100, 300]}, fx(949, [1]))).hp < 300, true);
  const dir = (a0, thr) => self(run({}, fx(632, [a0, thr, 2]))).mustCritTurns;
  assert.equal(dir(0, 100000) > 0, true);
  assert.equal(dir(1, 100000), 0);
  assert.equal(dir(1, 1) > 0, true);
  assert.equal(dir(0, 1), 0);
});

test('must-crit and priority auras start next round and last N rounds', () => {
  const critRun = run({}, fx(582, [2]));
  const crit = self(critRun);
  assert.equal(crit.mustCritTurns, 2);
  assert.ok(texts(critRun.next).includes('精灵1 下 2 回合攻击必定致命一击'));
  assert.equal(self(run({hp: [300, 1]}, fx(582, [2]))).mustCritTurns, 0);
  assert.equal(self(run({}, fx(933, [3]))).mustCritHits, 3);
  assert.equal(self(run({}, fx(475, [100000, 2]))).mustCritTurns, 2);
  assert.equal(self(run({}, fx(475, [1, 2]))).mustCritTurns, 0);
  const prio = self(run({}, fx(984, [2]))).effects.find(e => e.id === 984);
  assert.equal(prio.delay, 1);
  assert.equal(prio.spec.a, 2);
  assert.equal(prio.turns, 1);
});

test('foe-side priority aura is caster-bound: stored on the caster, read while the foe acts', () => {
  const built = lab({...FIRST, moves: [fx(723, [1, 3], {Category: 4, Power: 0}), {ID: 2, Category: 4, Power: 0}]});
  const built2 = lab({...LAST, moves: [fx(723, [2, 3], {Category: 4, Power: 0}), {ID: 2, Category: 4, Power: 0}]});
  const none = stepBattle(built.state, [1, 2], built.data);
  assert.equal(none.fighters[1].effects.length, 0);
  let state = stepBattle(built2.state, [1, 2], built2.data);
  const aura = state.fighters[0].effects.find(e => e.id === 723);
  assert.deepEqual([aura.spec.op, aura.spec.a, aura.spec.actsOn, aura.turns, aura.delay, aura.bind], ['priority', -3, 'foe', 2, 1, 'self']);
  assert.equal(state.fighters[1].effects.length, 0);
  state = stepBattle(state, [2, 2], built2.data);
  assert.equal(state.fighters[0].effects.find(e => e.id === 723).delay, undefined);
});

test('doubling patterns for strengthen / weaken / chance / fixed damage', () => {
  assert.equal(self(run(FIRST, fx(1283, [1]))).stages.atk, 2);
  assert.equal(self(run(LAST, fx(1283, [1]))).stages.atk, 1);
  assert.equal(self(run(LAST, fx(1344, [1]))).stages.atk, 2);
  assert.equal(self(run(FIRST, fx(1344, [1]))).stages.atk, 1);
  const weak = [-1, 0, -1, 0, 0, 0];
  assert.equal(foe(run(LAST, fx(483, weak))).stages.atk, -2);
  assert.equal(foe(run(FIRST, fx(483, weak))).stages.atk, -1);
  const base = plain({}).next.fighters[1].hp;
  assert.equal(base - foe(run({}, fx(1522, [20, 100000]))).hp, 20);
  assert.equal(base - foe(run({}, fx(1522, [20, 1]))).hp, 40);
  assert.deepEqual(foe(run(LAST, fx(968, [60, 0]))).statuses.length + foe(run(FIRST, fx(968, [60, 0]))).statuses.length >= 1, true);
  assert.equal(foe(run(FIRST, fx(968, [50, 0]))).statuses.length, 1); // 50% doubled to 100% when first
  // 1472: needs a stat-up; doubled percentage when first
  const up = (opts) => { const b = lab({...opts, category: 1, power: 40, moves: [fx(1472, [50])]}); b.state.fighters[0].stages.atk = 1; return stepBattle(b.state, [1, 2], b.data).fighters[1].hp; };
  const upBase = (opts) => { const b = lab({...opts, category: 1, power: 40, moves: [{ID: 1, ...ATK}]}); b.state.fighters[0].stages.atk = 1; return stepBattle(b.state, [1, 2], b.data).fighters[1].hp; };
  assert.ok(300 - up(FIRST) > 300 - up(LAST));
  assert.ok(300 - up(LAST) > 300 - upBase(LAST));
  assert.equal(foe(run(LAST, fx(1357, [50]))).hp < plain(LAST).next.fighters[1].hp, true);
  assert.equal(foe(run(FIRST, fx(1357, [50]))).hp, plain(FIRST).next.fighters[1].hp);
});

test('未触发则: failed chance, false condition and immunity all run the alternative', () => {
  // 909: first -> chance 0 status fails -> fixed 300 extra
  const fail = run(FIRST, fx(909, [0, 0, 100]));
  assert.equal(plain(FIRST).next.fighters[1].hp - foe(fail).hp, 100);
  assert.equal(foe(fail).statuses.length, 0);
  const win = run(FIRST, fx(909, [100, 0, 100]));
  assert.equal(plain(FIRST).next.fighters[1].hp, foe(win).hp);
  assert.deepEqual(foe(win).statuses.map(s => s.id), [5]);
  // condition false (moved last) also counts as not triggered
  const late = run(LAST, fx(909, [100, 0, 100]));
  assert.equal(foe(late).statuses.length, 0);
  assert.equal(plain(LAST).next.fighters[1].hp - foe(late).hp, 100);
  // 1040: noko -> inflict; fail -> self all stats up
  const buff = run({}, fx(1040, [0, 9, 1]));
  assert.equal(self(buff).stages.def, 1);
  const hit = run({}, fx(1040, [100, 9, 1]));
  assert.equal(self(hit).stages.def, 0);
  assert.deepEqual(foe(hit).statuses.map(s => s.id), [9]);
  // 1401: last -> chance 0 -> must crit next turns
  assert.equal(self(run(LAST, fx(1401, [0, 1, 2]))).mustCritTurns, 2);
  assert.equal(self(run(LAST, fx(1401, [100, 1, 2]))).mustCritTurns, 0);
  assert.equal(self(run(FIRST, fx(1401, [100, 1, 2]))).mustCritTurns, 2); // condition false -> alternative
  // immunity (effect 48 status immunity round effect) counts as not triggered
  const immune = lab({...LAST, moves: [fx(1401, [100, 1, 2])]});
  immune.state.fighters[1].effects.push({id: 48, kind: 'round', turns: 3});
  const blocked = stepBattle(immune.state, [1, 2], immune.data);
  assert.equal(blocked.fighters[1].statuses.length, 0);
  assert.equal(blocked.fighters[0].mustCritTurns, 2);
});

test('status index mapping is by name and unmapped indexes are rejected', () => {
  assert.equal(engineStatusFromClient(0), 5);   // 麻痹
  assert.equal(engineStatusFromClient(1), 1);   // 中毒
  assert.equal(engineStatusFromClient(2), 3);   // 烧伤
  assert.equal(engineStatusFromClient(5), 2);   // 冻伤
  assert.equal(engineStatusFromClient(16), 4);  // 流血
  assert.equal(engineStatusFromClient(3), null);
  assert.equal(engineStatusFromClient(12), null); // 山神守护 not modelled
  assert.equal(engineStatusFromClient(17), null);
  assert.deepEqual(foe(run(FIRST, fx(173, [100, 2]))).statuses.map(s => s.id), [3]);
  assert.deepEqual(foe(run(FIRST, fx(173, [100, 5]))).statuses.map(s => s.id), [2]);
  assert.throws(() => parseEffects({SideEffect: [173], SideEffectArg: [100, 12]}), /参数 1 无效/);
  assert.throws(() => parseEffects({SideEffect: [173], SideEffectArg: [100, 3]}), /参数 1 无效/);
  assert.doesNotThrow(() => parseEffects({SideEffect: [173], SideEffectArg: [100, 7]})); // 疲惫 without turns: rolled 2~3
  assert.doesNotThrow(() => parseEffects({SideEffect: [680], SideEffectArg: [100, 7, 2]}));
  assert.deepEqual(foe(run(FIRST, fx(680, [100, 7, 2]))).statuses, [{id: 6, turns: 1}]);
  assert.throws(() => parseEffects({SideEffect: [186], SideEffectArg: [6, 100, 1]}), /无效/);
  assert.throws(() => parseEffects({SideEffect: [186], SideEffectArg: [1, 101, 1]}), /无效/);
  assert.throws(() => parseEffects({SideEffect: [723], SideEffectArg: [0, 1]}), /无效/);
});

test('status effects respect immunity', () => {
  const immune = lab({...FIRST, moves: [fx(173, [100, 0])]});
  immune.state.fighters[1].effects.push({id: 48, kind: 'round', turns: 3});
  const result = stepBattle(immune.state, [1, 2], immune.data);
  assert.equal(result.fighters[1].statuses.length, 0);
  assert.ok(texts(result).some(text => text.includes('免疫异常')));
});

test('heal, drain, percent damage and shield actions', () => {
  assert.equal(self(run({hp: [100, 300]}, fx(415, [1, 40]))).hp, 100 + 40 + (self(plain({hp: [100, 300]})).hp - 100));
  assert.equal(self(run({hp: [100, 300]}, fx(415, [100000, 40]))).hp, self(plain({hp: [100, 300]})).hp);
  const drain = run({hp: [100, 300]}, fx(947, [100000, 4]));
  assert.equal(plain({hp: [100, 300]}).next.fighters[1].hp - foe(drain).hp, 75);
  const pct = run({}, fx(1082, [100000, 10]));
  assert.equal(plain({}).next.fighters[1].hp - foe(pct).hp, 30);
  const pair = run(LAST, fx(939, [2]));
  assert.equal(plain(LAST).next.fighters[1].hp - foe(pair).hp, 150);
  const sustain = run({hp: [100, 300]}, fx(1709, [3]));
  assert.equal(plain({hp: [100, 300]}).next.fighters[1].hp - foe(sustain).hp, 100);
  // 1709 heals what the percent damage removed: a barrier on the foe shrinks both.
  const guarded = lab({hp: [100, 300], moves: [fx(1709, [3])]});
  guarded.state.fighters[1].barrier = 60;
  const afterBarrier = stepBattle(guarded.state, [1, 2], guarded.data);
  const healedPlain = self(sustain).hp - 100;
  assert.equal(afterBarrier.fighters[0].hp - 100, healedPlain - 60);
});

test('per-round auras and random stat picks', () => {
  const turn = self(run({}, fx(678, [2, 0, 1]))).effects.find(e => e.id === 678);
  assert.equal(turn.gate, 'turn');
  assert.equal(turn.turns, 2);
  const b = lab({moves: [fx(678, [2, 0, 1])]});
  let s = stepBattle(b.state, [1, 2], b.data);
  assert.equal(s.fighters[0].stages.atk, 0);
  s = stepBattle(s, [2, 2], b.data);
  assert.equal(s.fighters[0].stages.atk, 1);
  const rnd = self(run(FIRST, fx(1316, [3, 1]))).stages;
  assert.equal(Object.values(rnd).filter(v => v === 1).length, 3);
  assert.equal(Object.values(self(run(FIRST, fx(1467, [3, 1]))).stages).filter(v => v === 2).length, 3);
});

test('562 applies self stage vector and doubles when foe has the matching status', () => {
  const args = [1, 0, 1, 0, 1, 0, 1]; // +1 atk/+1 spAtk/+1 spd, doubled when foe is burned (client status 1)
  const normal = self(run({}, fx(562, args, {Category: 4, Power: 0})));
  assert.deepEqual([normal.stages.atk, normal.stages.spAtk, normal.stages.spd], [1, 1, 1]);

  const b = lab({moves: [fx(562, args, {Category: 4, Power: 0})]});
  b.state.fighters[1].statuses = [{id: 1, turns: 2}]; // 烧伤 (engine id 1 === client index 1)
  const doubled = stepBattle(b.state, [1, 2], b.data).fighters[0];
  assert.deepEqual([doubled.stages.atk, doubled.stages.spAtk, doubled.stages.spd], [2, 2, 2]);
});
