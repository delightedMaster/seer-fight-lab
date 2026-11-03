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

test('batch-5 engine clauses combine with batch-2 attack-status and own a timed first-entry shield', () => {
  const lethal = compileSoulText('每次使用攻击技能都有30%概率令对手害怕；受到致命伤害时有1次机会残留1点体力（boss无效）');
  assert.equal(lethal.supported, true);
  assert.deepEqual(lethal.families, ['attack-status', 'survive-lethal-hit']);
  const shield = compileSoulText('首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。');
  assert.equal(shield.supported, true);
});

test('the engine grammar keeps its own 若…则… condition instead of the damage prefix', () => {
  assert.equal(compileSoulText('若对手处于烧伤状态，则对手释放的所有属性技能失效').supported, true);
});

test('engine skill lockout combines with a 每回合 stage clause; an entry window wraps ignore-foe-up', () => {
  const lock = compileSoulText('若对手处于烧伤状态则对手无法使用属性技能（boss无效）；每回合攻击+1、速度+1');
  assert.equal(lock.supported, true);
  assert.deepEqual(lock.families, ['skill-disable', 'timed-stage']);
  const ignore = compileSoulText('登场3回合内无视对手的防御和特防能力提升状态');
  assert.equal(ignore.supported, true);
  assert.equal(ignore.rules[0].duration, 'nTurns');
});
