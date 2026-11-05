// #34 / soul #208 (2882): 「回合开始时,若对手体力低于25%,则所有技能必定瞬杀对手」 checks the foe's HP at round start.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const SOUL = '回合开始时,若对手体力低于25%,则所有技能必定瞬杀对手（boss无效）';

function battle(foeHp) {
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 0, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: buildSoulCatalog([{Id: 9001, petId: [1], tips: SOUL}], [])};
  const mode = compileSoulText(SOUL).assumptions?.length ? 'model' : 'complete';
  const state = createBattle({seed: 1, fighters: [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 100 : 150},
    ...(i === 0 ? {soul: {mode, id: 'effectIcon:9001'}} : {})}))}, data);
  state.fighters[1].hp = foeHp;
  return {state, data};
}

test('2882 compiles to a round-start flag read after each skill', () => {
  // Rules are wrapped in the boss gate, so look inside each hook's rule tree.
  const rules = compileSoulText(SOUL).rules;
  const tree = hook => JSON.stringify(rules.filter(r => r.hook === hook));
  assert.match(tree('turnStart'), /"op":"flagSet","key":"executeBelow25"/);
  assert.match(tree('afterSkill'), /"op":"flag","key":"executeBelow25"/);
  assert.doesNotMatch(tree('afterSkill'), /hpBelow/);
});

test('a foe pushed below 25% during the round is not executed until the next round start', () => {
  const {state, data} = battle(260);
  const r1 = stepBattle(state, [3, 3], data);           // status moves: no damage, foe stays at 260 (26%)
  assert.equal(r1.fighters[1].hp, 260);
  const r2 = stepBattle(r1, [1, 3], data);              // the hit takes the foe below 25%; round start saw 26%
  assert.ok(r2.fighters[1].hp > 0 && r2.fighters[1].hp < 250, `hp ${r2.fighters[1].hp}`);
  const r3 = stepBattle(r2, [3, 3], data);              // round start sees < 25%: any skill executes
  assert.equal(r3.fighters[1].hp, 0);
});

test('a foe already below 25% at round start is executed by any skill that round', () => {
  const {state, data} = battle(200);
  assert.equal(stepBattle(state, [3, 3], data).fighters[1].hp, 0);
});
