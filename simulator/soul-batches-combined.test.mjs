// Souls that only parse once several batch grammars are present together.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';

test('a panel bonus combines with a damage clause from another batch', () => {
  const r = compileSoulText('速度+10；造成的伤害增加5%');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['permanent-stat-bonus', 'outgoing-damage-increase']);
  assert.deepEqual(r.rules[0], {op: 'permanentStat', bonus: {spd: 10}});
});

test('an untimed 每回合 foe HP reduction resolves at turn end with both conventions', () => {
  const r = compileSoulText('每回合减少对手1/6最大HP');
  assert.equal(r.supported, true);
  assert.equal(r.rules[0].hook, 'turnEnd');
  assert.equal(r.rules[0].fractionOfMax, 6);
  assert.equal(r.assumptions.length, 2);
});

test('a panel bonus wrapped in a condition by the timed grammar stays unsupported', () => {
  for (const text of ['速度+10（boss无效）', '攻击+1（boss无效）']) assert.equal(compileSoulText(text).supported, false, text);
});

test('untyped 附加N点伤害 is fixed damage after an attack, with or without 时 before the body', () => {
  for (const [text, cond] of [['若对手处于冻伤状态，则附加100点伤害', {op: 'hasStatus', who: 'foe', id: 2, present: true}],
    ['对手处于能力下降 附加100点伤害', {op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}]]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, true, text);
    assert.deepEqual(r.rules, [{hook: 'afterAttack', if: [cond], then: [{op: 'dealDamage', fixed: 100, channel: 'fixed', target: 'foe'}]}], text);
    assert.equal(r.assumptions.length, 1, text);
  }
});
