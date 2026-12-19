// Consolidated test suite: effects-conditional.test.mjs, effects-conditional-damage.test.mjs, effects-crit-priority.test.mjs, effects-execute.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, support, experimentalPlan, critChance} from '../../engine.mjs';
import {engineStatusFromClient, hasStatusImmunity} from '../../statuses.mjs';
import {SKILL_EFFECTS} from '../../effects/registry.mjs';
import {createHash} from 'node:crypto';
import {critWithBonuses, FORCED_FIRST_BONUS, FIRST_TIER} from '../../effects/conditional-crit-priority.mjs';
import {actionPriorityValue, expectedDamage} from '../../strategy.mjs';

describe('effects-conditional', () => {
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
  assert.equal(run({}, fx(933, [3])).next.sideState[0].mustCritHits, 3);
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

test('SE 1040 settles at unbeatenEnd: after foe stage-steal, clearable by round-clear, skipped if caster dies', () => {
  // 1) A moves first with SE 1040 (0% status -> +1 all at unbeatenEnd); B moves second with SE 1012 (steal stages).
  // B must steal A's pre-turn +2 (not +3), then A gets +1 at unbeatenEnd.
  const s1 = lab({
    ...FIRST,
    moves: [fx(1040, [0, 7, 1]), {...fx(1012, [300]), ID: 2}],
  });
  s1.state.fighters[0].stages.atk = 2;
  s1.state.fighters[0].stages.def = 2;
  const r1 = stepBattle(s1.state, [1, 2], s1.data);
  assert.equal(r1.fighters[1].stages.atk, 2);
  assert.equal(r1.fighters[1].stages.def, 2);
  assert.equal(r1.fighters[0].stages.atk, 1);
  assert.equal(r1.fighters[0].stages.def, 1);

  // 2) B clears round effects (SE 889) before unbeatenEnd -> wipes A's pending SE 1040 (no +1 all) and counts as cleared.
  const s2 = lab({
    ...FIRST,
    moves: [fx(1040, [0, 7, 1]), {...fx(889, [0]), ID: 2}],
  });
  const r2 = stepBattle(s2.state, [1, 2], s2.data);
  assert.equal(r2.fighters[0].stages.def, 0);
  assert.equal(r2.fighters[0].statuses.some(s => s.id === 5), true);

  // 3) A dies to B's counterattack before unbeatenEnd -> SE 1040 does not trigger.
  const s3 = lab({
    ...FIRST,
    moves: [fx(1040, [0, 7, 1]), {ID: 2, Name: '重击', Category: 1, Type: 1, Power: 200, MustHit: 1, MaxPP: 10, SideEffect: [], SideEffectArg: []}],
  });
  s3.state.fighters[0].hp = 1;
  const r3 = stepBattle(s3.state, [1, 2], s3.data);
  assert.equal(r3.fighters[0].hp, 0);
  assert.equal(r3.fighters[0].stages.def, 0);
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
  const pairFull = run(LAST, fx(939, [2]));
  assert.equal(plain(LAST).next.fighters[1].hp - foe(pairFull).hp, 0);
  const pair = run({...LAST, hp: [100, 300]}, fx(939, [2]));
  assert.equal(plain({...LAST, hp: [100, 300]}).next.fighters[1].hp - foe(pair).hp, 150);
  const sustain = run({hp: [100, 300]}, fx(1709, [3]));
  assert.equal(plain({hp: [100, 300]}).next.fighters[1].hp - foe(sustain).hp, 100);
  // 1709 (吐月亮): a barrier on the foe absorbs percent damage without shrinking self's heal.
  const guarded = lab({hp: [100, 300], moves: [fx(1709, [3])]});
  guarded.state.fighters[1].barrier = 60;
  const afterBarrier = stepBattle(guarded.state, [1, 2], guarded.data);
  const healedPlain = self(sustain).hp - 100;
  assert.equal(afterBarrier.fighters[1].hp - foe(sustain).hp, 60);
  assert.equal(afterBarrier.fighters[0].hp - 100, healedPlain);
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
});

describe('effects-conditional-damage', () => {
// Types: 1 normal, 2 water (strong vs fire), 3 fire (weak vs water).
// A water foe counters a fire pet (effectiveness 2 > 1). A fire foe does not counter a water pet.
const TYPES = [{id: 1, en: ['normal']}, {id: 2, en: ['water']}, {id: 3, en: ['fire']}];
const RELATIONS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 1}]},
  {type: 'water', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 2}]},
  {type: 'fire', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 0.5}, {type: 'fire', multiple: 1}]},
];
const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Fighter 0 uses move 1 (the move under test); fighter 1 uses move 2 (a no-effect status move).
function lab({move, self = 3, foe = 2, hp} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  const data = {
    moves, effects: [], types: TYPES, relations: RELATIONS,
    monsters: [{ID: 1, DefName: '精灵1', Type: self, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []},
      {ID: 2, DefName: '精灵2', Type: foe, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}],
  };
  const state = createBattle({seed: 7, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i === 0 ? 110 : 90},
  }))}, data);
  if (hp) hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {state, data};
}

const fx = (id, args, extra = {}) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args, ...extra});

// Runs `turns` rounds with fighter 0 using move 1 each round and returns the state after each round.
function rounds(opts, turns) {
  const {state, data} = lab(opts);
  const out = [];
  let current = state;
  for (let i = 0; i < turns; i++) {
    current = stepBattle(current, [1, 2], data);
    out.push(current);
  }
  return out;
}

// Plain-attack damage reference for a battle with no effect on the move.
const plainDamage = opts => {
  const [after] = rounds({...opts, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1);
  return 300 - after.fighters[1].hp;
};

test('天敌: 428 fixed damage only when the foe counters this pet', () => {
  const counter = rounds({move: fx(428, [50])}, 1)[0];
  assert.equal(counter.fighters[1].hp, 250);
  const neutral = rounds({move: fx(428, [50]), self: 2, foe: 3}, 1)[0];
  assert.equal(neutral.fighters[1].hp, 300);
});

test('天敌: 567 doubles the damage dealt when the foe counters this pet', () => {
  const base = plainDamage({self: 3, foe: 2});
  const doubled = 300 - rounds({move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  // Floors on both sides and a possible crit (applied after the floor) allow a difference of up to 2.
  assert.ok(Math.abs(doubled - 2 * base) <= 2, `doubled ${doubled}, base ${base}`);
  const notCounter = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  const notCounterBase = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  assert.equal(notCounter, notCounterBase);
});

test('streak: 429 fixed damage ramps per consecutive use and caps', () => {
  const after = rounds({move: fx(429, [10, 10, 25])}, 3).map(s => s.fighters[1].hp);
  assert.deepEqual(after, [290, 270, 245]);
});

test('skill aura: 611 never fires on the applying move, fires on the next attack-skill use, not on status skills', () => {
  const attack = {Category: 1, Power: 0, SideEffect: [611], SideEffectArg: [2, 30]};
  const [applied, next] = rounds({move: attack}, 2);
  assert.equal(applied.fighters[1].hp, 300);
  assert.equal(next.fighters[1].hp, 270);
  // Round 2 with a status skill (move 2): the aura granted in round 1 must stay silent.
  const {state, data} = lab({move: attack});
  const r1 = stepBattle(state, [1, 2], data);
  const r2 = stepBattle(r1, [2, 2], data);
  assert.equal(r1.fighters[1].hp, 300);
  assert.equal(r2.fighters[1].hp, 300);
  const status = rounds({move: fx(611, [2, 30])}, 2)[1];
  assert.equal(status.fighters[1].hp, 300);
});

test('skill aura: 1004 (N回合内) fires on the applying move too, doubled when self HP is above the foe (no double-fire on refresh)', () => {
  const move = fx(1004, [2, 30]);
  const [applied, next] = rounds({move}, 2);
  assert.equal(applied.fighters[1].hp, 270);
  // Round 2: the aura from round 1 fires once (self 300 > foe 270, doubled to 60); refreshing 1004 on the same action must NOT double-fire: 270 - 60 = 210.
  assert.equal(next.fighters[1].hp, 210);
  // Self HP 300 vs foe 200 is above, so the fixed damage doubles on the applying move.
  const [doubled] = rounds({move, hp: [300, 200]}, 1);
  assert.equal(doubled.fighters[1].hp, 140);
});

test('power hook: 1443 ramps power with the consecutive-use streak and caps it', () => {
  const def = SKILL_EFFECTS.get(1443);
  const ctx = (n, power = 100) => ({hook: 'power', power, move: {ID: 1}, self: {moveStreak: {id: 1, n}}});
  const run = (n, args = [20, 60]) => { const c = ctx(n); def.apply(c, args); return c.power; };
  assert.equal(run(1), 100);
  assert.ok(Math.abs(run(2) - 120) < 1e-9);
  assert.ok(Math.abs(run(3) - 140) < 1e-9);
  assert.ok(Math.abs(run(9) - 160) < 1e-9);
  const onUse = {hook: 'onUse', move: {ID: 1}, self: {moveStreak: {id: 1, n: 2}}};
  def.apply(onUse, [20, 60]);
  assert.equal(onUse.self.moveStreak.n, 3);
});

test('HP conditions: 132 compares current HP, 845 and 645 read the self HP ratio', () => {
  const power = (hook, args, self, foe) => {
    const c = {hook: 'power', power: 100, self: {hp: self[0], maxHp: self[1]}, target: {hp: foe}, move: {ID: 1}};
    SKILL_EFFECTS.get(hook).apply(c, args);
    return c.power;
  };
  const outgoing = (hook, args, self, foe) => {
    const c = {hook: 'outgoing', ampExtraMuls: [], self: {hp: self[0], maxHp: self[1]}, target: {hp: foe}, move: {ID: 1}};
    SKILL_EFFECTS.get(hook).apply(c, args);
    return c.ampExtraMuls.reduce((m, f) => m * f, 1);
  };
  assert.equal(power(132, [], [100, 300], 200), 200);
  assert.equal(power(132, [], [300, 300], 200), 100);
  assert.equal(outgoing(645, [3, 2], [50, 300], 300), 2);
  assert.equal(outgoing(645, [3, 2], [150, 300], 300), 1);
  assert.ok(Math.abs(power(845, [2, 50], [200, 300], 300) - 150) < 1e-9);
  assert.equal(power(845, [2, 50], [100, 300], 300), 100);
});

test('593 adds staged self or target stat percent pink damage', () => {
  const b = lab({
    move: fx(593, [0, 4, 20], {Category: 4, Power: 0}), // 20% of self spd
  });
  b.state.fighters[0].stages.spd = 2; // 110 * 2 = 220 -> 44 pink
  const s1 = stepBattle(b.state, [1, 2], b.data);
  assert.equal(s1.fighters[1].hp, 256);

  const b2 = lab({
    move: fx(593, [1, 1, 50], {Category: 4, Power: 0}), // 50% of foe def
  });
  b2.state.fighters[1].stages.def = 1; // 100 * 1.5 = 150 -> 75 pink
  const s2 = stepBattle(b2.state, [1, 2], b2.data);
  assert.equal(s2.fighters[1].hp, 225);
});

test('1252 applies two-tier low-HP outgoing damage multiplier cleanly', () => {
  const ctx = (hp, maxHp = 400) => ({hook: 'outgoing', self: {hp, maxHp}, ampAddPct: 0, ampExtraMuls: [], outgoingMul: 1});
  const def = SKILL_EFFECTS.get(1252);
  const full = ctx(400);
  assert.equal(def.apply(full, [2, 1.5, 4, 2.5]), false);
  assert.equal(full.ampAddPct, 0);

  const mid = ctx(150); // < 1/2, >= 1/4 -> 1.5x (+50%)
  assert.equal(def.apply(mid, [2, 1.5, 4, 2.5]), true);
  assert.equal(mid.ampAddPct, 50);

  const low = ctx(80); // < 1/4 -> 2.5x (+150%)
  assert.equal(def.apply(low, [2, 1.5, 4, 2.5]), true);
  assert.equal(low.ampAddPct, 150);
});

test('728 deals turn-end direct max-HP fraction cut when self has a stat-up', () => {
  const bNoUp = lab({move: fx(728, [4], {Category: 4, Power: 0})});
  const sNoUp = stepBattle(bNoUp.state, [1, 2], bNoUp.data);
  assert.equal(sNoUp.fighters[1].hp, 300);
  assert.equal(sNoUp.fighters[0].effects.some(e => e.kind === 'pending'), false);

  const bUp = lab({move: fx(728, [4], {Category: 4, Power: 0})});
  bUp.state.fighters[0].stages.atk = 1;
  bUp.state.fighters[1].barrier = 200; // direct cut bypasses barrier
  const sUp = stepBattle(bUp.state, [1, 2], bUp.data);
  assert.equal(sUp.fighters[1].hp, 225);
  // Pending effect only runs for the current round, not future rounds.
  const sNext = stepBattle(sUp, [2, 2], bUp.data);
  assert.equal(sNext.fighters[1].hp, 225);
});
});

describe('effects-crit-priority', () => {
// Batch 5 crit and priority effects. Synthetic data, no game files needed.

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const fx = (id, args, extra = {}) => ({...STATUS, SideEffect: [id], SideEffectArg: args, ...extra});
const atk = (id, args, extra = {}) => ({...ATTACK, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 uses move 1, fighter 1 uses move 2 (an attack) unless the test overrides them.
// `moves` overrides by move id; `stages` / `shield` / `statuses` set on the fighters before round 1.
function battle({moves = {}, hp = [null, null], spd = [110, 90], stages = [{}, {}], shield = [0, 0], seed = 7} = {}) {
  const list = [1, 2, 3, 4].map(ID => ({...(ID === 2 ? ATTACK : STATUS), ID, Name: '技能' + ID, ...(moves[ID] || {})}));
  const data = {
    moves: list, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  state.fighters.forEach((f, i) => {
    if (hp[i] != null) f.hp = hp[i];
    Object.assign(f.stages, stages[i]);
    f.shield = shield[i];
  });
  return {state, data};
}
function run(opts, rounds = [[1, 2]]) {
  const {state, data} = battle(opts);
  return rounds.reduce((s, actions) => stepBattle(s, actions, data), state);
}
// Sides in the order their moves were announced in a round.
const orderOf = (s, round) => s.events.filter(e => e.round === round && e.moveId != null && e.side != null && /使用/.test(e.text)).map(e => e.side);
const roundTexts = (s, round) => s.events.filter(e => e.round === round).map(e => e.text);
const hpOf = s => s.fighters.map(f => f.hp);
const crits = (s, round, side) => roundTexts(s, round).filter(t => t === `${s.fighters[side].name} 打出致命一击`).length;

test('forced first (694): a holder attack acts before a faster priority move', () => {
  // Fighter 1 (slower) holds 694 from round 1. Round 2: fighter 0 uses a +1 priority status move.
  const moves = {2: atk(694, [2]), 4: {Priority: 1}};
  assert.deepEqual(orderOf(run({moves}, [[1, 2], [4, 2]]), 2), [1, 0]);
  // Control: without the aura the +1 priority move goes first.
  assert.deepEqual(orderOf(run({moves: {4: {Priority: 1}}}, [[1, 2], [4, 2]]), 2), [0, 1]);
});

// 2026-11-05: both sides 必先 → the challenged side acts first (华尔兹, user decision); priority and speed are not compared.
test('forced first: when both sides hold it, the challenged side acts first', () => {
  const moves = {1: atk(694, [2]), 2: atk(694, [2], {Priority: 1})};
  // Seed 7 → challenger side 1, challenged side 0; side 1 has the higher priority move and side 0 is faster.
  assert.deepEqual(orderOf(run({moves}, [[1, 2], [1, 2]]), 2), [0, 1]);
  // Seed 8 → challenger side 0: the challenged side 1 acts first even though side 0 is faster.
  assert.deepEqual(orderOf(run({moves: {1: atk(694, [2]), 2: atk(694, [2])}, seed: 8}, [[1, 2], [1, 2]]), 2), [1, 0]);
});

test('foe-side priority aura (619): the foe loses priority for N rounds', () => {
  // Fighter 1 is faster. Round 1 fighter 0 applies 619 (foe priority -1 for 2 rounds).
  const moves = {1: atk(619, [2, 1])};
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [1, 2]]), 2), [0, 1]);
  assert.deepEqual(orderOf(run({moves: {1: {...ATTACK}}, spd: [90, 110]}, [[1, 3], [1, 2]]), 2), [1, 0]);
});

test('self-side priority after a stage operation (1123): taking the foe stat-up gives next-round priority', () => {
  const moves = {1: atk(1123, [1, 1])}; // (duration 1, bonus 1)
  const stages = [{}, {atk: 2}];
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], stages}, [[1, 3], [4, 3]]), 2), [0, 1]);
  // Nothing to take: no bonus.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [4, 3]]), 2), [1, 0]);
});

test('order-time HP condition (1292): read before either side moves', () => {
  const moves = {1: fx(1292, [2])};
  // Equal HP at the decision: no bonus, so the faster foe acts first even if its attack would drop fighter 0.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 2]]), 1), [1, 0]);
  // Fighter 0 starts lower than the foe: +2 priority beats the speed difference.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], hp: [100, null]}, [[1, 2]]), 1), [0, 1]);
});

test('consecutive use (1080): the streak is bumped on use and read at order time', () => {
  const moves = {1: fx(1080, [])};
  const first = run({moves, spd: [90, 110]}, [[1, 3]]);
  assert.deepEqual(orderOf(first, 1), [1, 0]);
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [1, 3]]), 2), [0, 1]);
  // Streak state is the shared moveStreak (effect 9 convention): a different move that carries the same hook
  // takes the streak over, so the next use of move 1 has no bonus.
  const other = {moves: {1: fx(1080, []), 4: fx(1080, [])}, spd: [90, 110]};
  assert.deepEqual(orderOf(run(other, [[1, 3], [4, 3], [1, 3]]), 3), [1, 0]);
});

test('defeating priority on the other side: 2079 (foe shield) gives +1 priority', () => {
  const moves = {1: fx(2079, [])};
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], shield: [0, 50]}, [[1, 3]]), 1), [0, 1]);
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3]]), 1), [1, 0]);
});

test('dual pass (539): +1 priority and doubled power when the foe has a stat-up', () => {
  const stages = [{}, {atk: 2}];
  const plain = run({moves: {1: {...ATTACK}}, stages, spd: [90, 110]}, [[1, 2]]);
  const boosted = run({moves: {1: atk(539, [])}, stages, spd: [90, 110]}, [[1, 2]]);
  assert.deepEqual(orderOf(boosted, 1), [0, 1], 'the +1 priority moves the slower fighter first');
  assert.deepEqual(orderOf(plain, 1), [1, 0]);
  const dealt = s => 300 - s.fighters[1].hp;
  assert.ok(dealt(boosted) > dealt(plain) * 1.8, `power doubled: ${dealt(boosted)} vs ${dealt(plain)}`);
  // Without the foe stat-up the effect does nothing.
  const none = run({moves: {1: atk(539, [])}, spd: [90, 110]}, [[1, 2]]);
  assert.deepEqual(orderOf(none, 1), [1, 0]);
  assert.equal(dealt(none), dealt(run({moves: {1: {...ATTACK}}, spd: [90, 110]}, [[1, 2]])));
});

test('percent priority (482): fires when the move is selected, 100 and 0 are deterministic', () => {
  assert.deepEqual(orderOf(run({moves: {1: fx(482, [100, 1])}, spd: [90, 110]}, [[1, 3]]), 1), [0, 1]);
  assert.deepEqual(orderOf(run({moves: {1: fx(482, [0, 1])}, spd: [90, 110]}, [[1, 3]]), 1), [1, 0]);
});

test('crit: a first mover that is forced to crit (1395) and a last mover (1527) always crit', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const first = run({moves: {1: atk(1395, [])}, seed}, [[1, 2]]);
    assert.equal(crits(first, 1, 0), 1, `seed ${seed}: 1395 crits when moving first`);
    const last = run({moves: {2: atk(1527, [])}, spd: [110, 90], seed}, [[1, 2]]);
    assert.equal(crits(last, 1, 1), 1, `seed ${seed}: 1527 crits when moving last`);
  }
});

test('crit: a must-crit turn granted by moving last (540) lasts the next N rounds', () => {
  const moves = {2: atk(540, [2])};
  const s = run({moves, spd: [110, 90]}, [[1, 2], [1, 2], [1, 2]]);
  assert.equal(crits(s, 2, 1), 1, 'round 2 is a crit');
  assert.equal(crits(s, 3, 1), 1, 'round 3 is a crit');
});

test('crit: a sure crit and sure hit for the next N rounds (681)', () => {
  const moves = {1: atk(681, [1]), 3: {...ATTACK, MustHit: false, Accuracy: 1}};
  const s = run({moves}, [[1, 2], [3, 2]]);
  const round2 = roundTexts(s, 2);
  assert.equal(round2.some(t => t.includes('未命中') && t.startsWith(s.fighters[0].name)), false, 'no miss');
  assert.equal(crits(s, 2, 0), 1, 'the attack is a crit');
});

test('crit: must-crit turns granted after clearing or taking the foe stat-up (652 / 1180)', () => {
  const moves = {1: atk(652, [1]), 3: atk(1180, [1])};
  const cleared = run({moves: {1: moves[1]}, stages: [{}, {atk: 2}]}, [[1, 2], [3, 2]]);
  assert.equal(cleared.fighters[1].stages.atk, 0, '652 clears the stat-up');
  assert.equal(crits(cleared, 2, 0), 0, 'control: the move itself is not a forced crit');
  // Round 2 fighter 0 uses a status move (no crit roll), so the must-crit is read on the next attack.
  const withTurn = run({moves: {1: moves[1]}, stages: [{}, {atk: 2}]}, [[1, 2], [1, 2]]);
  assert.equal(crits(withTurn, 2, 0), 1, 'the next attack is a crit');
  const taken = run({moves: {1: moves[3]}, stages: [{}, {atk: 2}]}, [[1, 2], [1, 2]]);
  assert.equal(taken.fighters[1].stages.atk, 0);
  assert.equal(taken.fighters[0].stages.atk, 2, '1180 takes the stat-up');
  assert.equal(crits(taken, 2, 0), 1, 'the next attack is a crit');
});

test('crit damage immunity (662): the holder takes no extra crit damage', () => {
  // Round 1: fighter 1 applies 662. Round 2: fighter 0 makes a sure-crit attack (1395, moving first).
  const base = {1: atk(1395, [])};
  const immune = run({moves: {...base, 2: atk(662, [2])}}, [[3, 2], [1, 3]]);
  const control = run({moves: {...base, 2: {...ATTACK}}}, [[3, 2], [1, 3]]);
  const immuneDamage = 300 - immune.fighters[1].hp;
  const controlDamage = 300 - control.fighters[1].hp;
  assert.ok(immuneDamage > 0, 'the crit still hits');
  assert.equal(controlDamage, immuneDamage * 2, 'a crit doubles damage unless the holder is immune');
});

test('forced crit against the holder (2052): every hit the holder takes is a crit', () => {
  // Fighter 1 holds 2052 from round 1; fighter 0's round 2 attack is then a crit.
  const s = run({moves: {1: {...ATTACK}, 2: fx(2052, [2])}}, [[1, 2], [1, 2]]);
  assert.equal(crits(s, 2, 0), 1);
  assert.equal(crits(run({moves: {1: {...ATTACK}, 2: {...STATUS}}}, [[1, 2], [1, 2]]), 2, 0), 0, 'control: no forced crit');
});

test('crit into percent damage (1356): a crit adds 1/N of the foe max HP', () => {
  // Both battles use 1395 (sure crit, moving first). Only the second also carries 1356 (N = 4).
  const plain = run({moves: {1: atk(1395, [])}}, [[1, 2]]);
  const with1356 = run({moves: {1: {...atk(1395, []), SideEffect: [1395, 1356], SideEffectArg: [4]}}}, [[1, 2]]);
  assert.equal(plain.fighters[1].hp - with1356.fighters[1].hp, 75, 'a quarter of 300 max HP');
});

test('endure (506): the next lethal hit leaves the holder at N HP', () => {
  const moves = {1: fx(506, [5])};
  const s = run({moves, hp: [10, null]}, [[1, 3], [3, 2]]);
  assert.equal(s.fighters[0].hp, 5);
  assert.ok(roundTexts(s, 2).some(t => t.includes('余下 5 点体力')));
  // Control: without the effect the lethal hit KOs.
  assert.equal(run({moves: {1: {...STATUS}}, hp: [10, null]}, [[1, 3], [3, 2]]).fighters[0].hp, 0);
});

test('immunity after a crit (555): effect 48 for N rounds, starting with the crit round', () => {
  const plain = run({moves: {1: atk(1395, [])}}, [[1, 2]]);
  assert.equal(hasStatusImmunity(plain.fighters[0]), false, 'control: no immunity');
  const crit = run({moves: {1: {...atk(1395, [2]), SideEffect: [1395, 555], SideEffectArg: [2]}}}, [[1, 2]]);
  assert.equal(hasStatusImmunity(crit.fighters[0]), true);
  // N = 2 counts the crit round and one more; one round has passed.
  assert.equal(crit.fighters[0].effects.find(e => e.id === 48).turns, 1);
});

test('immunity to attack damage with heal when moving first (170)', () => {
  const moves = {1: atk(170, [4])};
  const first = run({moves, hp: [200, null], spd: [110, 90]}, [[1, 2]]);
  assert.equal(first.fighters[0].hp, 275, 'healed 1/4 of max HP and the foe hit is absorbed');
  const second = run({moves, hp: [200, null], spd: [90, 110]}, [[1, 2]]);
  assert.ok(second.fighters[0].hp < 200, 'moving second: the foe hit lands, no heal');
});

// 2026-11-05: the bonus is FORCED_FIRST_BONUS × 必先 tier; an aura without a tier counts as 攻击下回合无条件必先.
test('strategy: forced first adds the tier bonus to the action priority', () => {
  const {state, data} = battle();
  const plain = battle().state;
  state.fighters[1].effects.push({id: 694, kind: 'turn', turns: 2, spec: {op: 'forceFirst', attacksOnly: true}});
  assert.equal(actionPriorityValue(state, 2, 1, data) - actionPriorityValue(plain, 2, 1, data), FORCED_FIRST_BONUS * FIRST_TIER.attackNextRound);
  assert.equal(actionPriorityValue(state, 4, 1, data), actionPriorityValue(plain, 4, 1, data), 'a status move gets no bonus');
});

test('crit chance bonuses are additive and capped (critWithBonuses)', () => {
  const base = critChance({Category: 1, CritRate: 0}, []);
  assert.equal(base, 1 / 16);
  const plain = {effects: []};
  assert.equal(critWithBonuses(base, plain, {}), base, 'no bonus: unchanged');
  const aura = {effects: [{kind: 'turn', turns: 2, spec: {op: 'critUp', a: 2 / 16}}]};
  assert.equal(critWithBonuses(base, aura, {}), base + 2 / 16);
  assert.equal(critWithBonuses(base, aura, {critCap: 0.1}), 0.1, 'cap applies to the total');
  assert.equal(critWithBonuses(0.5, {effects: []}, {critBonus: 0.1, critCap: 0.2}), 0.5, 'cap never lowers the base');
  assert.equal(critWithBonuses(base, {effects: []}, {critBonus: 1}), base + 1, 'no cap: the total is not limited');
});

test('crit bonus that grows per consecutive use (696) reaches 100% when the cap is 100', () => {
  const s = run({moves: {1: atk(696, [100, 0, 100])}}, [[1, 2], [1, 2]]);
  assert.equal(crits(s, 1, 0), 1);
  assert.equal(crits(s, 2, 0), 1);
});

test('battles without the new effects keep the same RNG draws and log (digest of 150 battles)', () => {
  // Digest computed on the parent commit (origin/effects/batch4-defense) with the same loop. Changing it means battles changed.
  // Updated 2026-11-05 for step-wise attack rounding (docs/battle-mechanism-findings.md): hit damage moved by 1; a few battles then cross a threshold and diverge.
  const EFFECT_SETS = [[], [46], [49], [52], [44], [50], [41], [88], [447], [1568], [29], [6], [21], [1], [9], [31], [570], [972], [1204], [1315], [33], [3], [53, 54], [4], [5], [32], [58], [1220], [2]];
  const ARGS = {46: [2], 49: [30], 52: [2], 44: [3], 50: [2], 41: [2, 3], 88: [50, 2], 447: [20], 1568: [], 29: [20], 6: [2], 21: [1, 2, 3], 1: [], 9: [1, 5], 31: [2, 4], 570: [1], 972: [1], 1204: [1], 1315: [40], 33: [], 3: [], 53: [2, 2], 54: [2, 2], 4: [0, 100, 1], 5: [1, 100, 1], 32: [2], 58: [2], 1220: [2], 2: []};
  const lines = [];
  let seed = 1;
  for (const ids of EFFECT_SETS) {
    for (let s = 0; s < 6; s++, seed++) {
      const moves = [1, 2, 3, 4].map(ID => ({
        ID, Name: 'm' + ID, Category: ID % 2 ? 1 : 2, Type: 1, MaxPP: 20, Power: 40 + ID * 10, Priority: ID === 4 ? 1 : 0,
        MustHit: ID === 3, Accuracy: 80 + ID * 3, CritRate: 0, AtkNum: ID === 2 ? 3 : 0,
        SideEffect: ID === 1 ? ids : [], SideEffectArg: ID === 1 ? ids.flatMap(i => ARGS[i] ?? []) : [],
      }));
      const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
        monsters: [1, 2].map(ID => ({ID, DefName: 'p' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
      let st = createBattle({seed, fighters: [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i ? 90 : 110}}))}, data);
      for (const a of [[1, 2], [2, 1], [4, 3], [3, 4], [1, 1], [2, 2]]) {
        if (st.result) break;
        st = stepBattle(st, a, data);
      }
      lines.push(JSON.stringify({ids, seed, rng: st.rng, result: st.result, hp: st.fighters.map(f => f.hp), texts: st.events.map(e => e.text)}));
    }
  }
  // Updated 2026-11-05: effects 4 / 5 now also resolve when the move misses (#34: 「使用」包括 miss).
  // Updated 2026-11-05: multi-hit is one formula ×N (official note L99); variable-power hits recompute (PVE 百科).
  // Updated 2026-11-13 (#41 unified pipeline): 53/54 move after crit into AMP/REDUCE_PCT; 44/50/41 move into REDUCE_PCT before FLOOR/CAP/BLOCK.
  // Updated 2026-12-09 (P0 KO round-end deduction): surviving winner's round effects/guards now tick down on KO rounds (0 RNG/HP/result changes).
  // Updated 2026-12-09 (P1 anti-mutual-KO): recoil [6] seeds 71/72 keep acting side at 1 HP instead of draw.
  // Updated 2026-12-12 (时点一览校准): REDUCE_PCT ceil rounding, action-end natural PP deduction, host-first end ticks, status DoT channels.
  // Updated 2026-12-12 (P1/P2 三引擎校准): combo hitCount>1 (m2 AtkNum=3) variable-power crit earlyBreak & round-end status-before-effects.
  // 33 消强日志移至初伤后、受击前；1180/1220 吸强消强迁至 skillEffect。
  // Updated 2026-12-18 (M3-A SYS-05): SE#3 解除自身能力下降移至 skillEffect（早于红伤）。
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), '5465fa234c33e339ec5b380b665029d40f5ae909b0a596448f4bd626a3ada7f5');
});
});

describe('effects-execute', () => {
// Batch 9: execute (秒杀 / 换血) and zero-power special damage (威力设定 / 固定伤害). Synthetic data, no game files needed.

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const fx = (id, args, extra = {}) => ({...ATTACK, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 (faster) uses move 1, fighter 1 uses move 2 unless a step says otherwise. Moves 3 and 4 are plain status fillers.
function setup({self = {}, foe = {}, hp = [null, null], maxHp = [null, null], spd = [110, 90], seed = 7} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({...(ID === 4 || ID === 3 ? STATUS : ATTACK), ID, Name: '技能' + ID}));
  Object.assign(moves[0], self);
  Object.assign(moves[1], foe);
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  maxHp.forEach((value, i) => { if (value != null) state.fighters[i].maxHp = value; });
  return {state, data};
}
// Self uses move 1 and the foe uses move 4 (a no-effect status move) unless `foeAction` says otherwise.
const turn = (state, data, action = [1, 4]) => stepBattle(state, action, data);

test('battles without the new effects keep the same RNG draws and log (digest of 150 battles)', () => {
  // Digest computed on the parent commit (before this batch). Changing it means battles changed.
  // Updated 2026-11-05 for step-wise attack rounding (docs/battle-mechanism-findings.md): hit damage moved by 1; a few battles then cross a threshold and diverge.
  const EFFECT_SETS = [[], [46], [49], [52], [44], [50], [41], [88], [447], [1568], [29], [6], [21], [1], [9], [31], [570], [972], [1204], [1315], [33], [3], [53, 54], [4], [5], [2], [35]];
  const ARGS = {46: [2], 49: [30], 52: [2], 44: [3], 50: [2], 41: [2, 3], 88: [50, 2], 447: [20], 1568: [], 29: [20], 6: [2], 21: [1, 2, 3], 1: [], 9: [1, 5], 31: [2, 4], 570: [1], 972: [1], 1204: [1], 1315: [40], 33: [], 3: [], 53: [2, 2], 54: [2, 2], 4: [0, 100, 1], 5: [1, 100, 1], 2: [], 35: []};
  const lines = [];
  let seed = 1;
  for (const ids of EFFECT_SETS) {
    for (let s = 0; s < 6; s++, seed++) {
      const moves = [1, 2, 3, 4].map(ID => ({
        ID, Name: 'm' + ID, Category: ID % 2 ? 1 : 2, Type: 1, MaxPP: 20, Power: 40 + ID * 10, Priority: ID === 4 ? 1 : 0,
        MustHit: ID === 3, Accuracy: 80 + ID * 3, CritRate: 0, AtkNum: ID === 2 ? 3 : 0,
        SideEffect: ID === 1 ? ids : [], SideEffectArg: ID === 1 ? ids.flatMap(i => ARGS[i] ?? []) : [],
      }));
      const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
        monsters: [1, 2].map(ID => ({ID, DefName: 'p' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
      let st = createBattle({seed, fighters: [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i ? 90 : 110}}))}, data);
      for (const a of [[1, 2], [2, 1], [4, 3], [3, 4], [1, 1], [2, 2]]) {
        if (st.result) break;
        st = stepBattle(st, a, data);
      }
      lines.push(JSON.stringify({ids, seed, rng: st.rng, result: st.result, hp: st.fighters.map(f => f.hp), texts: st.events.map(e => e.text)}));
    }
  }
  // Updated 2026-11-05: effects 4 / 5 now also resolve when the move misses (#34: 「使用」包括 miss).
  // Updated 2026-11-05: multi-hit is one formula ×N (official note L99); variable-power hits recompute (PVE 百科).
  // Updated 2026-11-13 (#41 unified pipeline): 53/54 move after crit into AMP/REDUCE_PCT; 44/50/41 move into REDUCE_PCT before FLOOR/CAP/BLOCK.
  // Updated 2026-12-09 (P0 KO round-end deduction): surviving winner's round effects/guards now tick down on KO rounds (0 RNG/HP/result changes).
  // Updated 2026-12-09 (P1 anti-mutual-KO): recoil [6] seeds 71/72 keep acting side at 1 HP instead of draw.
  // Updated 2026-12-12 (时点一览校准): REDUCE_PCT ceil rounding, action-end natural PP deduction, host-first end ticks, status DoT channels.
  // Updated 2026-12-12 (P1/P2 三引擎校准): combo hitCount>1 (m2 AtkNum=3) variable-power crit earlyBreak & round-end status-before-effects.
  // 33 消强日志移至初伤后、受击前。
  // Updated 2026-12-18 (M3-A SYS-05): SE#3 解除自身能力下降移至 skillEffect（早于红伤）。
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), 'a253d59aa39f85f448b969b0f065a4f733e0d2b7364e80f2a084f5e7269505d0');
});

test('秒杀: 36 kills on a landed hit at 100%, never at 0%', () => {
  const {state, data} = setup({self: fx(36, [100])});
  const killed = turn(state, data);
  assert.equal(killed.fighters[1].hp, 0);
  assert.equal(killed.result, 'A');
  assert.ok(killed.events.some(e => e.text.includes('被秒杀')));
  const {state: s2, data: d2} = setup({self: fx(36, [0])});
  const kept = turn(s2, d2);
  assert.ok(kept.fighters[1].hp > 0, 'a 0% kill roll does not kill');
});

test('秒杀 aura: 584 makes the next landed attack roll the kill chance', () => {
  const {state, data} = setup({self: fx(584, [2, 100], {Category: 4, Power: 0})});
  let st = turn(state, data);
  assert.equal(st.fighters[1].hp, 300, 'the applying status move does not kill');
  st = turn(st, data, [2, 4]); // attack lands on round 2 (armed aura, 100% chance)
  assert.equal(st.fighters[1].hp, 0);
  assert.equal(st.result, 'A');
});

test('延迟秒杀: 62 kills the foe at the start of the due round, unless the holder already fainted', () => {
  const {state, data} = setup({self: fx(62, [1], {Category: 4, Power: 0})});
  let st = turn(state, data);
  assert.equal(st.fighters[1].hp, 300);
  st = turn(st, data);
  assert.equal(st.result, 'A', 'the foe dies in the due round');
  // Holder faints in the round after the application: nothing is delivered.
  const {state: s2, data: d2} = setup({self: fx(62, [1], {Category: 4, Power: 0}), foe: {Power: 400, Category: 1}});
  s2.fighters[0].hp = 1;
  const down = turn(s2, d2, [1, 2]); // the user acts first (62), then the foe's attack faints it
  assert.equal(down.result, 'B');
  assert.equal(down.fighters[1].hp, 300, 'the holder fainted before the due round, so the foe survives');
});

test('交换体力: 773 swaps only when the user has less HP; 705 always swaps; both clamp to own max HP', () => {
  const {state, data} = setup({self: fx(773, [], {Category: 4, Power: 0}), hp: [100, 200]});
  const st = turn(state, data);
  assert.deepEqual(st.fighters.map(f => f.hp), [200, 100]);
  const {state: s2, data: d2} = setup({self: fx(773, [], {Category: 4, Power: 0}), hp: [250, 100]});
  assert.equal(turn(s2, d2).fighters[0].hp, 250, 'no swap when the user already has more HP');
  const {state: s3, data: d3} = setup({self: fx(705, [], {Category: 4, Power: 0}), hp: [250, 100]});
  assert.deepEqual(turn(s3, d3).fighters.map(f => f.hp), [100, 250]);
  // The user's max HP is 150: the 250 it receives is clamped to 150; the foe takes the user's old 100.
  const {state: s4, data: d4} = setup({self: fx(705, [], {Category: 4, Power: 0}), hp: [100, 250], maxHp: [150, null]});
  assert.deepEqual(turn(s4, d4).fighters.map(f => f.hp), [150, 100]);
});

test('体力百分比对调: 529 exchanges HP percentages of each max HP', () => {
  const {state, data} = setup({self: fx(529, [], {Category: 4, Power: 0}), hp: [150, 300]});
  const st = turn(state, data);
  assert.deepEqual(st.fighters.map(f => f.hp), [300, 150]);
});

test('体力降为1: 556 leaves the user at 1 HP after a landed hit', () => {
  const {state, data} = setup({self: fx(556, [], {Category: 4, Power: 0})});
  assert.equal(turn(state, data).fighters[0].hp, 1);
});

test('胜负条件: 7 hits only when the foe has more HP, then cuts the foe to the user HP', () => {
  const {state, data} = setup({self: fx(7, [], {Power: 0}), hp: [200, 100]});
  assert.equal(turn(state, data).fighters[1].hp, 100, 'foe at or below user HP: forced miss');
  const {state: s2, data: d2} = setup({self: fx(7, [], {Power: 0}), hp: [200, 250]});
  assert.equal(turn(s2, d2).fighters[1].hp, 200, 'foe above user HP: hit, cut to the same HP');
});

test('未命中自身死亡: 1282 kills the user on a miss and deals its fixed damage on a hit', () => {
  const {state, data} = setup({self: fx(1282, [77], {Power: 0, Accuracy: 0, MustHit: false})});
  const miss = turn(state, data);
  assert.equal(miss.fighters[0].hp, 0);
  assert.equal(miss.result, 'B');
  const {state: s2, data: d2} = setup({self: fx(1282, [77], {Power: 0})});
  assert.equal(turn(s2, d2).fighters[1].hp, 223, 'landed hit: 77 fixed damage');
});

test('零威力: 61 sets a random power so the normal formula deals damage; the plain zero-power move does not', () => {
  const {state, data} = setup({self: fx(61, [], {Power: 0})});
  const hit = turn(state, data);
  assert.ok(hit.fighters[1].hp < 300, 'power-setting effect turns on the damage formula');
  const {state: s2, data: d2} = setup({self: {...ATTACK, Power: 0}});
  assert.equal(turn(s2, d2).fighters[1].hp, 300, 'a zero-power move without a power effect still deals no damage');
});

test('零威力: 604 streak raises the power on consecutive uses of the same move, capped at a3', () => {
  const {state, data} = setup({self: fx(604, [30, 30, 20, 50], {Power: 0})});
  const first = turn(state, data);
  const firstDamage = 300 - first.fighters[1].hp;
  const second = turn(first, data);
  const secondDamage = first.fighters[1].hp - second.fighters[1].hp;
  assert.equal(second.fighters[0].moveStreak.n, 2);
  assert.ok(secondDamage > firstDamage, 'second use has the stronger power (30 -> 50)');
  assert.ok(second.fighters[1].hp > 0);
});

test('零威力: 423 deals fixed damage equal to the foe defense and skips the normal formula', () => {
  const {state, data} = setup({self: fx(423, [], {Power: 0})});
  assert.equal(turn(state, data).fighters[1].hp, 300 - 100, 'foe defense is 100');
  // Always the foe's 防御 (def), even for a special-category move: foe def 150, spDef 100.
  const special = setup({self: fx(423, [], {Power: 0, Category: 2})});
  special.state.fighters[1].stats.def = 150;
  assert.equal(turn(special.state, special.data).fighters[1].hp, 300 - 150, 'special move still uses foe def');
});

test('零威力: 1673 raises a zero-power hit to the stated minimum when the kill roll fails', () => {
  const {state, data} = setup({self: fx(1673, [0, 50], {Power: 0})});
  assert.equal(turn(state, data).fighters[1].hp, 250);
});

test('近似评分: strategy mean power for 61, fixed damage for 423, forced miss for 7', () => {
  const {state, data} = setup({self: fx(61, [], {Power: 0})});
  const self = state.fighters[0], foe = state.fighters[1];
  assert.ok(expectedDamage(self, foe, data.moves[0], data, state).dealt > 0, 'mean power for 61 scores damage');
  const plain = setup({self: {...ATTACK, Power: 0}});
  assert.equal(expectedDamage(plain.state.fighters[0], plain.state.fighters[1], plain.data.moves[0], plain.data, plain.state).dealt, 0, 'plain zero-power move scores no damage');
  const cut = setup({self: fx(7, [], {Power: 0}), hp: [200, 100]});
  assert.equal(expectedDamage(cut.state.fighters[0], cut.state.fighters[1], cut.data.moves[0], cut.data, cut.state).dealt, 0);
});
});
