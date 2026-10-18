import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, support, experimentalPlan, effectiveness, combineRelation, stabMultiplier} from './engine.mjs';

// Published single-type edges used by the examples below. Missing pairs throw.
const pairs = {
  holy: {electric:2, fire:2},
  electric: {ground:0, shadow:2, fire:1},
  fire: {water:0.5, dark:1},
  psychic: {electric:1, fire:1},
  dimension: {ground:1, shadow:0},
  fight: {ice:2, dragon:2, water:1, dark:0.5, fire:1},
  dragon: {ice:2, dragon:2},
  light: {grass:0, psychic:2},
  water: {fire:2, fight:1, dark:1},
  dark: {fire:1, fight:1, water:1},
};
const singles = Object.keys(pairs);
const defendersOnly = ['ground', 'shadow', 'ice', 'grass'];
let nextId = 1;
const idOf = new Map([...singles, ...defendersOnly].map(name => [name, nextId++]));
const dual = (a, b) => {
  const id = nextId++;
  idOf.set(a + '+' + b, id);
  return id;
};
dual('electric', 'fire');
dual('dimension', 'electric');
dual('holy', 'psychic');
dual('ground', 'shadow');
dual('fight', 'dragon');
dual('ice', 'dragon');
dual('grass', 'psychic');
dual('water', 'dark');
dual('fight', 'fire');
const types = [
  ...[...singles, ...defendersOnly].map(name => ({id: idOf.get(name), en: [name]})),
  ...[...idOf.keys()].filter(name => name.includes('+')).map(name => ({id: idOf.get(name), en: name.split('+')})),
];
const relations = singles.map(name => ({
  type: name,
  Opponent: Object.entries(pairs[name]).map(([type, multiple]) => ({type, multiple})),
}));
const chart = {types, relations};

test('combineRelation is the client divisor: 4, quarter-sum, or average', () => {
  assert.equal(combineRelation(2, 2), 4);
  assert.equal(combineRelation(0, 2), 0.5);
  assert.equal(combineRelation(0.5, 0), 0.125);
  assert.equal(combineRelation(2, 1), 1.5);
  assert.equal(combineRelation(1, 0.5), 0.75);
});

test('published dual-type examples match the defender-first client rule', () => {
  // BWiki PVE概论: 光 vs 草·超能, 光对草 0、对超能 2 → (0+2)/4 = 0.5
  assert.equal(effectiveness(idOf.get('light'), idOf.get('grass+psychic'), chart), 0.5);
  // Bilibili cv6206519 / 773游戏 / 百度百科
  assert.equal(effectiveness(idOf.get('holy'), idOf.get('electric+fire'), chart), 4);
  assert.equal(effectiveness(idOf.get('dimension+electric'), idOf.get('ground'), chart), 0.25);
  assert.equal(effectiveness(idOf.get('holy+psychic'), idOf.get('electric'), chart), 1.5);
  // Splitting the attacker first would yield 2.5. The articles call that wrong.
  assert.equal(effectiveness(idOf.get('holy+psychic'), idOf.get('electric+fire'), chart), 1.5);
  assert.equal(effectiveness(idOf.get('dimension+electric'), idOf.get('ground+shadow'), chart), 0.375);
  assert.equal(effectiveness(idOf.get('fight+dragon'), idOf.get('ice+dragon'), chart), 4);
  // 7k7k 2011: 水暗打火 1.5；水暗打战斗火 1.25；战斗火打水暗 0.75
  assert.equal(effectiveness(idOf.get('water+dark'), idOf.get('fire'), chart), 1.5);
  assert.equal(effectiveness(idOf.get('water+dark'), idOf.get('fight+fire'), chart), 1.25);
  assert.equal(effectiveness(idOf.get('fight+fire'), idOf.get('water+dark'), chart), 0.75);
});

test('STAB is 1.5 for an exact type or a dual pet component, not the reverse', () => {
  const water = idOf.get('water'), dark = idOf.get('dark'), both = idOf.get('water+dark'), other = idOf.get('fight+fire');
  assert.equal(stabMultiplier(water, water, chart), 1.5);
  assert.equal(stabMultiplier(water, idOf.get('fire'), chart), 1);
  assert.equal(stabMultiplier(both, both, chart), 1.5);
  assert.equal(stabMultiplier(both, water, chart), 1.5);
  assert.equal(stabMultiplier(both, dark, chart), 1.5);
  assert.equal(stabMultiplier(water, both, chart), 1);
  assert.equal(stabMultiplier(both, other, chart), 1);
  assert.throws(() => stabMultiplier(99, water, chart), /属性数据/);
});

function stabBattle(petType, moveType) {
  const move = {ID:1, Name:'水流', Category:1, Type:moveType, MaxPP:10, Power:40, Priority:1, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const idle = {ID:2, Name:'等待技', Category:4, Type:idOf.get('fire'), MaxPP:10, Power:0, Priority:0, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const stats = {hp:500, atk:100, def:100, spAtk:100, spDef:100, spd:100};
  const monster = (ID, Type) => ({ID, DefName:'精灵'+ID, Type, regularMoveIds:[1,2,3,4], fifthMoveIds:[], stats});
  const filler = {ID:3, Name:'填充', Category:4, Type:idOf.get('fire'), MaxPP:5, Power:0, Priority:0, MustHit:true, Accuracy:100, SideEffect:[], SideEffectArg:[]};
  const data = {types, relations, effects:[], moves:[move, idle, {...filler, ID:3}, {...filler, ID:4}], monsters:[monster(1, petType), monster(2, idOf.get('fire'))]};
  const state = createBattle({seed:7, fighters:[{monsterId:1, moveIds:[1,2,3,4], stats}, {monsterId:2, moveIds:[2,3,4,1], stats}]}, data);
  const next = stepBattle(state, [1, 2], data);
  const hit = next.events.find(event => event.damage !== undefined);
  return {state: next, hit, supportOk: support(move, data).ok, warnings: experimentalPlan(move, data).warnings};
}
test('battle damage applies dual-type STAB and does not warn that it is unknown', () => {
  const dualPet = stabBattle(idOf.get('water+dark'), idOf.get('water'));
  const singleOff = stabBattle(idOf.get('fire'), idOf.get('water'));
  const singleOnDualMove = stabBattle(idOf.get('water'), idOf.get('water+dark'));
  const predict = (same, hit) => {
    const raw = ((100 * 0.4 + 2) * 40 * 100 / 100 / 50 + 2) * hit.factor * same * hit.roll;
    let incoming = hit.factor === 0 ? 0 : Math.max(1, Math.floor(raw));
    if (hit.crit) incoming = Math.floor(incoming * 2);
    return incoming;
  };
  assert.equal(dualPet.hit.damage, predict(1.5, dualPet.hit));
  assert.equal(singleOff.hit.damage, predict(1, singleOff.hit));
  assert.equal(singleOnDualMove.hit.damage, predict(1, singleOnDualMove.hit));
  assert.ok(dualPet.hit.damage > singleOff.hit.damage);
  assert.equal(dualPet.supportOk, true);
  assert.equal(singleOnDualMove.supportOk, true);
  assert.ok(!dualPet.warnings.some(text => text.includes('本系')));
  assert.ok(!singleOnDualMove.warnings.some(text => text.includes('本系')));
  assert.ok(!dualPet.state.events.some(event => event.text.includes('本系加成尚未确认')));
  assert.equal(dualPet.state.limitations.length, 0);
});
