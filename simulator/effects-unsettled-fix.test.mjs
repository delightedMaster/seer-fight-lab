// Unsettled-effect audit fixes: shapes that rejected real negative / zero-category data.
// Synthetic data only (same lab style as effects-stage-ops / effects-defense).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, experimentalPlan} from './engine.mjs';
import {parseEffects} from './effects/validation.mjs';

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
