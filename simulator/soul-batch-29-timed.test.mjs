import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {traitBlocks} from './traits/index.mjs';
import {HEAL_DOUBLE_ASSUMPTION, BYPASS_ASSUMPTION, TURN_END_ASSUMPTION, HIT_ASSUMPTION} from './souls/grammar-timed.mjs';
import {WINDOW_CONVENTION} from './souls/grammar-windows.mjs';

// Soul holder is monster 900 (speed 150 unless slow); the foe is monster 1. An optional foe soul
// lets a test give the foe its own immunity, which is what the bypass note acts on.
function fixture(tips, {slow = false, hp = 1000, foeTips = null} = {}) {
  const rows = [{Id: 9001, petId: [900], tips}];
  if (foeTips) rows.push({Id: 9002, petId: [1], tips: foeTips});
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const foeEntry = foeTips ? catalog.definitions.find(d => d.monsterId === 1) : null;
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed: 11, boss: 0, fighters: [
    {monsterId: 900, stats: {...stats, spd: slow ? 50 : 150}, moveIds: [1, 2, 3, 4], soul: {mode: entry.support, id: entry.id}},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: foeEntry ? {mode: foeEntry.support, id: foeEntry.id} : {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = hp;
  return {data, initial, state, entry};
}
const rulesOf = tips => compileSoulText(tips);
const supportOf = tips => buildSoulCatalog([{Id: 9001, petId: [900], tips}], []).definitions[0].support;

test('new timed wording parses to the intended hook, predicates and body', () => {
  // Entry immunity: the entry round is round 1, so the duration is one round.
  for (const tips of ['出战时，首回合免疫所有异常状态', '登场时，首回合免疫所有异常状态', '首次出场时，首回合免疫所有异常状态']) {
    const r = rulesOf(tips);
    assert.equal(r.supported, true, tips);
    assert.deepEqual(r.rules, [{hook: 'onEntry', duration: 'nTurns', n: 1, actions: [{op: 'immuneStatus'}]}], tips);
    assert.deepEqual(r.families, ['status-immunity'], tips);
    assert.ok(r.assumptions.includes(WINDOW_CONVENTION), tips);
    assert.equal(supportOf(tips), 'model', tips);
  }

  // Turn-end heal that doubles below a HP fraction: the doubling check runs before the ordinary heal.
  const double = rulesOf('每回合恢复1/5体力，体力少于1/3时恢复效果翻倍');
  assert.equal(double.supported, true);
  assert.deepEqual(double.rules, [
    {hook: 'turnEnd', if: [{op: 'hpBelow', fraction: 3, compare: 'lt'}], then: [{op: 'heal', fraction: 5}]},
    {hook: 'turnEnd', op: 'heal', fraction: 5},
  ]);
  assert.deepEqual(double.families, ['timed-heal']);
  assert.ok(double.assumptions.includes(TURN_END_ASSUMPTION));
  assert.ok(double.assumptions.includes(HEAL_DOUBLE_ASSUMPTION));
  assert.equal(supportOf('每回合恢复1/5体力，体力少于1/3时恢复效果翻倍'), 'model');

  // 每次受到攻击则 is the hit trigger; 且 joins a second clause with its own 战斗阶段结束时 timing and BOSS qualifier.
  const joined = rulesOf('每次受到攻击则自身双防+1,且战斗阶段结束时恢复自身1/5HP（boss有效）');
  assert.equal(joined.supported, true);
  assert.deepEqual(joined.rules, [
    {hook: 'afterHit', op: 'stage', target: 'self', stat: 'bothDefenses', delta: 1},
    {hook: 'turnEnd', op: 'heal', fraction: 5},
  ]);
  assert.deepEqual(joined.families, ['timed-stage']);
  assert.ok(joined.assumptions.includes(HIT_ASSUMPTION));
  assert.equal(supportOf('每次受到攻击则自身双防+1,且战斗阶段结束时恢复自身1/5HP（boss有效）'), 'model');
  assert.equal(rulesOf('每次受到攻击则自身双防+1').rules[0].hook, 'afterHit');

  // A bypass note keeps the attack-applied status and marks its inflict node; it is a model convention.
  const bypass = rulesOf('自身攻击类技能有30%的概率使对手烧伤2回合（注意：无视boss特效中的免疫异常状态）');
  assert.equal(bypass.supported, true);
  assert.deepEqual(bypass.rules, [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '烧伤', chance: 30, turns: 2, bypassTraitImmunity: true}]);
  assert.deepEqual(bypass.families, ['attack-status']);
  assert.ok(bypass.assumptions.includes(BYPASS_ASSUMPTION));
  assert.equal(supportOf('自身攻击类技能有30%的概率使对手烧伤2回合（注意：无视boss特效中的免疫异常状态）'), 'model');
  // The same wording without the note is unchanged: no bypass flag, no new assumption.
  const plain = rulesOf('自身攻击类技能有30%的概率使对手烧伤2回合');
  assert.equal(plain.rules[0].bypassTraitImmunity, undefined);
  assert.equal(plain.assumptions.length, 0);

  // Moved-first attacks: the heal and the status share the first-move condition; ORDER is a model convention.
  const first = rulesOf('若每回合先出手攻击，则造成伤害的20%恢复自身体力并附带15%概率令对手睡眠');
  assert.equal(first.supported, true);
  assert.deepEqual(first.rules, [
    {hook: 'afterAttackDamage', if: [{op: 'movedFirst', value: true}], then: [{op: 'heal', ofDamage: 20}]},
    {hook: 'afterAttack', if: [{op: 'movedFirst', value: true}], then: [{op: 'inflict', target: 'foe', status: '睡眠', chance: 15}]},
  ]);
  assert.deepEqual(first.families, ['attack-damage-heal']);
  assert.equal(supportOf('若每回合先出手攻击，则造成伤害的20%恢复自身体力并附带15%概率令对手睡眠'), 'model');
});

test('each new timed family has a parse test; out-of-scope neighbours stay unsupported', () => {
  assert.deepEqual(rulesOf('每次受到攻击则自身双防+1').families, ['timed-stage']);
  assert.deepEqual(rulesOf('每回合恢复1/5体力，体力少于1/3时恢复效果翻倍').families, ['timed-heal']);
  for (const text of [
    '先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力', // needs a duration that starts only on the first move
    '战斗阶段结束时若对手不处于能力下降状态则每回合减少1/4最大HP（boss无效）', // foe HP reduction belongs to the damage batch
    '每回合恢复1/5体力，体力少于1/3时恢复效果翻倍，免疫异常状态', // trailing mixture
    '自身攻击类技能有30%的概率使对手烧伤2回合（注意：无视boss特效中的免疫异常状态）；未知奖励', // unmatched sibling
    '首回合受到伤害减半，2回合内任何攻击技能都将附带100点固定伤害', // damage and window mixture
    '若每回合先出手攻击，则造成伤害的20%恢复自身体力并附带15%概率令对手害怕(boss无效)；未知奖励', // unmatched sibling
    '每次受到攻击则自身双防+1,且战斗阶段结束时，未知奖励', // compound with an unmatched half
  ]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('first-round immunity covers the entry round only', () => {
  const x = fixture('出战时，首回合免疫所有异常状态');
  assert.equal(traitBlocks(x.state.fighters[0], x.state.fighters[1], x.state, 'status', 1), true);
  const r1 = stepBattle(x.state, [3, 3], x.data);
  assert.equal(traitBlocks(r1.fighters[0], r1.fighters[1], r1, 'status', 1), false);
});

test('turn-end heal doubles only while HP is below one third, judged before the ordinary heal', () => {
  const low = fixture('每回合恢复1/5体力，体力少于1/3时恢复效果翻倍', {hp: 300});
  assert.equal(stepBattle(low.state, [3, 3], low.data).fighters[0].hp, 700); // 300 + 200 + 200
  const high = fixture('每回合恢复1/5体力，体力少于1/3时恢复效果翻倍', {hp: 400});
  assert.equal(stepBattle(high.state, [3, 3], high.data).fighters[0].hp, 600); // 400 + 200 only
});

test('hit trigger raises both defences and the turn end heals 1/5, relative to a no-effect control', () => {
  const soul = fixture('每次受到攻击则自身双防+1,且战斗阶段结束时恢复自身1/5HP（boss有效）', {hp: 500});
  const control = fixture('受到攻击将消除对手能力提升状态', {hp: 500}); // same RNG path, no damage or heal effect
  const hitSoul = stepBattle(soul.state, [3, 1], soul.data);
  const hitControl = stepBattle(control.state, [3, 1], control.data);
  assert.equal(hitSoul.fighters[0].stages.def, 1);
  assert.equal(hitSoul.fighters[0].stages.spDef, 1);
  assert.equal(hitSoul.fighters[0].hp - hitControl.fighters[0].hp, 200);
});

test('the bypass note lets an attack-applied burn land through the foe trait immunity; without it the burn is blocked', () => {
  const foeImmune = '免疫所有异常状态';
  const withNote = fixture('自身攻击类技能有100%的概率使对手烧伤2回合（注意：无视boss特效中的免疫异常状态）', {foeTips: foeImmune});
  const hitNote = stepBattle(withNote.state, [1, 3], withNote.data);
  assert.ok(hitNote.fighters[1].statuses?.some(s => s.id === 3), 'burn lands through the trait immunity');

  const withoutNote = fixture('自身攻击类技能有100%的概率使对手烧伤2回合', {foeTips: foeImmune});
  const hitPlain = stepBattle(withoutNote.state, [1, 3], withoutNote.data);
  assert.ok(!hitPlain.fighters[1].statuses?.some(s => s.id === 3), 'the plain wording is still blocked');
});

test('moved-first attacks heal 20% of the damage dealt only when the soul holder moved first', () => {
  const first = fixture('若每回合先出手攻击，则造成伤害的20%恢复自身体力并附带15%概率令对手睡眠', {hp: 500});
  const hitFirst = stepBattle(first.state, [1, 3], first.data);
  const dealt = 1000 - hitFirst.fighters[1].hp;
  assert.ok(dealt > 0);
  // The foe may fall asleep (15%) but cannot strike back: its move is a status move, so only the soul heal moves HP.
  assert.equal(hitFirst.fighters[0].hp - 500, Math.floor(dealt * 0.2));

  const second = fixture('若每回合先出手攻击，则造成伤害的20%恢复自身体力并附带15%概率令对手睡眠', {hp: 500, slow: true});
  const hitSecond = stepBattle(second.state, [1, 3], second.data);
  assert.equal(hitSecond.fighters[0].hp, 500);
});
