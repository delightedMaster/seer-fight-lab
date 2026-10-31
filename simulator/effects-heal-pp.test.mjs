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
  const built = lab({moves: [fx(444, [])]});
  built.state.fighters[1].moves.find(slot => slot.id === 3).pp = 0;
  const next = stepBattle(built.state, [1, 2], built.data);
  assert.equal(ppOf(next.fighters[0], 1), 20); // used (19) then +1, capped at 20
  assert.equal(ppOf(next.fighters[0], 3), 20);
  assert.equal(ppOf(next.fighters[1], 3), 0);   // floor
  assert.equal(ppOf(next.fighters[1], 4), 19);
  const full = run({}, fx(87, []));
  assert.equal(ppOf(self(full), 1), 20);
  const drop = run(FIRST, fx(700, [100]));
  assert.ok(foe(drop).moves.every(slot => slot.pp === 0));
  const restore = run({}, fa(134, [100000, 5]));
  assert.equal(ppOf(self(restore), 1), 20);
  const zero = run({}, fx(656, [100, 2]));
  assert.equal(foe(zero).moves.filter(slot => slot.pp === 0).length, 2);
  const none = run({}, fx(656, [0, 2]));
  assert.equal(foe(none).moves.filter(slot => slot.pp === 0).length, 0);
  const missed = run({}, fa(1821, [3]));
  assert.equal(ppOf(self(missed), 1), 20);
  const ko = run({hp: [300, 1]}, fa(1286, []));
  assert.equal(ppOf(self(ko), 1), 20);
  const nokoRun = run({}, fa(1286, []));
  assert.equal(ppOf(self(nokoRun), 1), 19);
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
  assert.equal(cast(1423, [100, 6, 3]).fighters[0].hp, 200);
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
  const src = readFileSync(new URL('./effects/conditional-heal.mjs', import.meta.url), 'utf8');
  const {SELF_PP_RESTORE_IDS} = await import('./effects/conditional-heal.mjs');
  const found = new Set();
  for (const line of src.split('\n')) {
    if (!/ppAdd\('self'|ppFull\('self'/.test(line)) continue;
    for (const m of line.matchAll(/(\d+): \[/g)) found.add(Number(m[1]));
  }
  assert.deepEqual([...found].sort((a, b) => a - b), [...SELF_PP_RESTORE_IDS].sort((a, b) => a - b));
});
