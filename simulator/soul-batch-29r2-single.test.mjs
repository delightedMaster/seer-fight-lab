import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {STATUS_DEFS} from './statuses.mjs';
import {REFLECT_STATUS_ASSUMPTION} from './souls/grammar-final.mjs';

const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Same fixture style as the other r2 test files: holder is monster 900 (with the soul), foe is monster 1.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeSpd = 100, foeAtk = 100} = {}) {
  const rows = tips == null ? [] : [{Id: 9001, petId: [900], tips}];
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 40, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = entry ? {mode: entry.support, id: entry.id} : {mode: 'off'};
  const state = createBattle({seed: 11, boss: 0, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats: {...stats, spd: foeSpd, atk: foeAtk}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]}, data);
  state.fighters[0].hp = holderHp;
  return {data, state, entry};
}

test('82 parse: single-battle-only clause is complete with the no-single-battle-effect family and no rules', () => {
  const r = compileSoulText('若击败中毒的对手，则下一个出场的对手也进入中毒状态');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, []);
  assert.ok(r.families.includes('no-single-battle-effect'));
  assert.deepEqual(r.assumptions ?? [], []);
});

test('103 parse: the single-battle half is skipped and the reflect half compiles as a model clause', () => {
  const r = compileSoulText('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{hook: 'onKo', op: 'reflectOwnStatus'}]);
  assert.ok(r.families.includes('no-single-battle-effect'));
  assert.ok(r.families.includes('death-reflect-status'));
  assert.ok(r.assumptions.includes(REFLECT_STATUS_ASSUMPTION));
});

test('103 battle: a poisoned holder that is KO-ed passes its poison to the foe', () => {
  const fx = fixture('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态', {holderSpd: 50, holderHp: 1, foeSpd: 150});
  fx.state.fighters[0].statuses = [{id: POISON, turns: 5}];
  const after = stepBattle(fx.state, [3, 1], fx.data);
  assert.equal(after.fighters[0].hp <= 0, true, 'holder is KO-ed');
  assert.ok(after.fighters[1].statuses.some(s => s.id === POISON), 'foe receives the reflected poison');
});

test('103 battle: without an abnormal status on the holder nothing is reflected', () => {
  const fx = fixture('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态', {holderSpd: 50, holderHp: 1, foeSpd: 150});
  const after = stepBattle(fx.state, [3, 1], fx.data);
  assert.equal(after.fighters[0].hp <= 0, true);
  assert.equal((after.fighters[1].statuses ?? []).length, 0);
});
