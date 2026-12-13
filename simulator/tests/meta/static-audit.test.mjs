import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, clearRoundEffects} from '../../engine.mjs';
import {applyStatus} from '../../statuses.mjs';

const data = loadData();
const wait = {type: 'item', item: 'pp'};
const dilu = {
  monsterId: 4903, soul: {mode: 'off'}, moveIds: [38391, 29351, 29352, 38392, 38393],
  stats: {hp: 3000, atk: 320, def: 300, spAtk: 320, spDef: 300, spd: 200},
};
const battle = () => createBattle({seed: 1, mode: 'experimental', fighters: [dilu, dilu]}, data);

test('1959 仅断回合成功且追控失败时翻倍本次伤害', () => {
  function strike(clearable, immune) {
    const state = battle();
    const target = state.fighters[1];
    if (clearable) target.effects.push({id: 47, kind: 'round', turns: 3});
    if (immune) target.effects.push({id: 2098, kind: 'turn', turns: null, countBased: true,
      spec: {op: 'immuneStatusCharges', left: 1}});
    return stepBattle(state, [38391, wait], data).fighters[0]._thisRoundAttackDmgDealt;
  }
  const base = strike(false, false);
  assert.ok(base > 0);
  assert.equal(strike(false, true), base);
  assert.equal(strike(true, false), base);
  assert.equal(strike(true, true), base * 2);
});

test('魂印 lockRound 生效时阻止断回合，强制清除仍可执行', () => {
  const f = battle().fighters[0];
  f.effects.push({id: 849, kind: 'turn', turns: 1, origin: 'soul', spec: {op: 'lockRound'}},
    {id: 47, kind: 'round', turns: 3});
  assert.equal(clearRoundEffects(f).blocked, true);
  assert.ok(f.effects.some(e => e.id === 47));
  assert.ok(clearRoundEffects(f, {force: true}).cleared > 0);
  assert.ok(!f.effects.some(e => e.id === 47));
});

test('星执转化保留星赐，但原异常没有施加成功', () => {
  const [self, target] = battle().fighters;
  target._starConvertStatus = 'all';
  assert.equal(applyStatus(target, 7, 2, () => {}, self, false, () => 0.5), false);
  assert.deepEqual(target.statuses.map(s => s.id), [29]);
});

test('咤克斯第五被拦截秒杀仍对主目标结算红伤', () => {
  const z = {monsterId: 4762, soul: {mode: 'model', id: 'effectIcon:1973'},
    moveIds: [37912, 29047, 29048, 37913, 37914]};
  const state = createBattle({seed: 1, mode: 'experimental', teams: [[z], [z, z]]}, data);
  state.fighters[0].traitState['counter:devilCurse'] = {k: 'counter', n: 2, a: 1};
  const next = stepBattle(state, [37914, wait], data);
  assert.ok(next.fighters[0]._thisRoundAttackDmgDealt > 0);
  assert.equal(next.teams[1][0].hp, 0);
  assert.ok(next.teams[1][1].hp > 0);
});
