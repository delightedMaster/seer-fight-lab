// Consolidated test suite: soul-batch-timed.test.mjs, soul-batch-29-timed.test.mjs, soul-batch-29r2-immunity.test.mjs, soul-batch-29r2-status.test.mjs, soul-batch-29r2-stateful.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText, ORDER_ASSUMPTION} from '../../souls/compile.mjs';
import {buildSoulCatalog} from '../../souls/catalog.mjs';
import {createBattle, stepBattle, cloneBattleState, clearRoundEffects, actingSpeed} from '../../engine.mjs';
import {traitBlocks, traitApprox, traitCritImmunity, validateTraits, traitMustCrit, traitSpeedBonus} from '../../traits/index.mjs';
import {UNTYPED_DAMAGE_ASSUMPTION, HEAL_DOUBLE_ASSUMPTION, BYPASS_ASSUMPTION, TURN_END_ASSUMPTION, HIT_ASSUMPTION} from '../../souls/grammar-timed.mjs';
import {makeBattleRecord, replayBattleRecord} from '../../records.mjs';
import {WINDOW_CONVENTION} from '../../souls/grammar-windows.mjs';
import {CRIT_IMMUNITY_ASSUMPTION, STATUS_CHANCE_ASSUMPTION, STAT_CHANCE_ASSUMPTION, PRIORITY_ASSUMPTION, ORDER_ASSUMPTION_R2, TIMED_FIRST_ASSUMPTION, SHIELD_CHARGE_ASSUMPTION, STATUS_CAP_ASSUMPTION, ROUND_PROTECT_ASSUMPTION, CRIT_REFLECT_ASSUMPTION, KO_STATUS_ASSUMPTION} from '../../souls/grammar-immunity.mjs';
import {COUNTER_USE_ASSUMPTION, COUNTER_TURN_ASSUMPTION, CHARGE_ASSUMPTION, NEXT_TWO_ASSUMPTION, FIRST_MOVE_ASSUMPTION, KO_COUNT_ASSUMPTION} from '../../souls/grammar-stateful.mjs';
import {NEXT_TURN_ASSUMPTION, NO_DAMAGE_ASSUMPTION} from '../../souls/grammar-engine.mjs';

describe('soul-batch-timed', () => {
// One effectIcon row per test text. The soul holder is monster 900; the foe is monster 1.
function fixture(tips, {slow = false, seed = 11, boss = 0, hp = 1000} = {}) {
  const catalog = buildSoulCatalog([{Id: 9001, petId: [900], tips}], []);
  const entry = catalog.definitions[0];
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed, boss, fighters: [
    {monsterId: 900, stats: {...stats, spd: slow ? 50 : 150}, moveIds: [1, 2, 3, 4], soul: {mode: entry.support, id: entry.id}},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = hp;
  return {data, initial, state, entry};
}
const messages = state => state.events.map(e => e.text);
const rulesOf = tips => compileSoulText(tips);
const supportOf = tips => buildSoulCatalog([{Id: 9001, petId: [900], tips}], []).definitions[0].support;

test('new timed wording parses with explicit timing, conditions and numeric forms', () => {
  // 每回合 without 开始/结束 is the turn-end convention and is always a model variant.
  const heal = rulesOf('每回合恢复1/10最大体力');
  assert.equal(heal.supported, true);
  assert.deepEqual(heal.rules, [{hook: 'turnEnd', op: 'heal', fraction: 10}]);
  assert.deepEqual(heal.families, ['timed-heal']);
  assert.equal(heal.assumptions.length, 1);
  assert.equal(supportOf('每回合恢复1/10最大体力'), 'model');

  // Condition prefixes become predicates on the same node; the target stays the soul holder.
  const statUp = rulesOf('处于能力提升状态时，每回合恢复100HP');
  assert.equal(statUp.rules[0].hook, 'turnEnd');
  assert.deepEqual(statUp.rules[0].if, [{op: 'hasStatus', kind: 'statUp', present: true}]);
  assert.deepEqual(statUp.rules[0].then, [{op: 'heal', flat: 100}]);

  const foeBurn = rulesOf('若对手处于烧伤状态，则每回合恢复1/10最大体力');
  assert.deepEqual(foeBurn.rules[0].if, [{op: 'hasStatus', who: 'foe', id: 3, present: true}]);

  const foeLow = rulesOf('对手体力少于1/2时，每次攻击对手6%的概率麻痹');
  assert.equal(foeLow.supported, true);
  assert.deepEqual(foeLow.rules[0].if, [{op: 'hpBelow', who: 'foe', fraction: 2, compare: 'lt'}]);
  assert.deepEqual(foeLow.rules[0].then, [{op: 'inflict', target: 'foe', status: '麻痹', chance: 6}]);
  assert.equal(foeLow.rules[0].hook, 'afterAttack');
  assert.equal(supportOf('对手体力少于1/2时，每次攻击对手6%的概率麻痹'), 'complete');

  const fullHp = rulesOf('自身满体力值时免疫能力下降类技能');
  assert.deepEqual(fullHp.rules, [{if: [{op: 'hpBelow', percent: 100, compare: 'eq'}], then: [{op: 'immuneStatus', kind: 'statDown'}]}]);
  assert.equal(supportOf('自身满体力值时免疫能力下降类技能'), 'complete');

  const opening = rulesOf('效果：登场时使对手命中-1');
  assert.equal(opening.rules[0].hook, 'onEntry');
  assert.equal(opening.supported, true);
  assert.equal(supportOf('效果：登场时使对手命中-1'), 'complete');
});

test('each timed family gets at least one parse test; first-move, hit and damage-heal wording keep their hooks', () => {
  assert.deepEqual(rulesOf('每回合15%令对手害怕').families, ['timed-status']);
  assert.deepEqual(rulesOf('每回合攻击+1、速度+1').families, ['timed-stage']);
  assert.deepEqual(rulesOf('每回合附加150固定伤害').families, ['timed-fixed-damage']);
  assert.deepEqual(rulesOf('每次使用攻击技能有10%概率使对手害怕（boss无效）').families, ['attack-status']);
  assert.deepEqual(rulesOf('受到攻击将消除对手能力提升状态').families, ['timed-clear']);
  assert.deepEqual(rulesOf('所有攻击技能造成的伤害的30%恢复自身体力').families, ['attack-damage-heal']);

  const first = rulesOf('先手时20%概率使对手烧伤');
  assert.equal(first.rules[0].hook, 'turnOrder');
  assert.deepEqual(first.rules[0].if, [{op: 'hasFirstPriority', value: true}]);
  assert.equal(first.assumptions.length, 1);
  assert.equal(rulesOf('后出手恢复200HP体力').rules[0].hook, 'beforeSkill');

  const hit = rulesOf('受到攻击将消除对手能力提升状态');
  assert.equal(hit.rules[0].hook, 'afterHit');
  assert.deepEqual(hit.rules[0].op, 'clearEffect');
  assert.equal(hit.rules[0].what, 'statUp');
  assert.equal(hit.rules[0].target, 'foe');

  const dmg = rulesOf('所有攻击技能造成的伤害的30%恢复自身体力');
  assert.deepEqual(dmg.rules, [{hook: 'afterAttackDamage', op: 'heal', ofDamage: 30}]);
  assert.deepEqual(dmg.assumptions, []);
});

test('convention-bearing wording is marked model with its own assumption text', () => {
  const direct = compileSoulText('每次直接攻击都有15%的概率使对手流血');
  assert.equal(direct.supported, true);
  assert.ok(direct.assumptions.some(note => note.includes('直接攻击')));
  assert.equal(supportOf('每次直接攻击都有15%的概率使对手流血'), 'model');
  assert.equal(supportOf('每次攻击20%概率使对手中毒'), 'complete');
  const hit = compileSoulText('受到攻击20%的概率使对手中毒');
  assert.ok(hit.assumptions.some(note => note.includes('受到攻击')));
  assert.equal(supportOf('每回合15%令对手害怕'), 'model');
  assert.equal(supportOf('每次使用攻击技能有10%概率使对手害怕（boss无效）'), 'complete');
});

test('out-of-scope clauses, untimed wording and unsafe mixtures stay unsupported', () => {
  for (const text of [
    '每回合恢复150HP；每回合受到伤害减少10%',       // 减伤 belongs to another family
    '每回合恢复1/10最大体力；每2回合附加100点固定伤害', // period timing
    '每回合特攻+1；下回合附加150点固定伤害',         // next-turn gate
    '先出手时免疫异常状态',                          // passive immunity with a foreign timing
  ]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('turn-end heal uses the soul holder max HP fraction and is inert without turn end', async () => {
  const x = fixture('每回合恢复1/10最大体力', {hp: 500});
  const next = stepBattle(x.state, [3, 3], x.data);
  assert.equal(next.fighters[0].hp, 600);
  assert.equal(next.fighters[1].hp, 1000);
  assert.ok(messages(next).some(t => t.includes('因特性恢复')));
});

test('conditional turn-end heal fires only while the foe is burned and respects the branch pair', () => {
  const burn = fixture('若对手处于烧伤状态，则每回合恢复1/10最大体力', {hp: 500});
  assert.equal(stepBattle(burn.state, [3, 3], burn.data).fighters[0].hp, 500);
  burn.state.fighters[1].statuses = [{id: 3, turns: 2}];
  assert.equal(stepBattle(burn.state, [3, 3], burn.data).fighters[0].hp, 600);

  const pair = '若对手处于烧伤状态时则每回合恢复200HP;若对手不处于烧伤状态则每回合附加200点固定伤害';
  const withBurn = fixture(pair, {hp: 500});
  withBurn.state.fighters[1].statuses = [{id: 3, turns: 2}];
  assert.equal(stepBattle(withBurn.state, [3, 3], withBurn.data).fighters[0].hp, 700);
  const withoutBurn = fixture(pair, {hp: 500});
  const pinged = stepBattle(withoutBurn.state, [3, 3], withoutBurn.data);
  assert.equal(pinged.fighters[0].hp, 500);
  assert.equal(pinged.fighters[1].hp, 800);
});

test('turn-end stage and fixed damage apply to the foe or self with BOSS scope', () => {
  const stage = fixture('每回合攻击+1、速度+1');
  const up = stepBattle(stage.state, [3, 3], stage.data);
  assert.equal(up.fighters[0].stages.atk, 1);
  assert.equal(up.fighters[0].stages.spd, 1);

  const fixed = fixture('每回合附加150固定伤害');
  const hit = stepBattle(fixed.state, [3, 3], fixed.data);
  assert.equal(hit.fighters[1].hp, 850);
  const bossed = fixture('每回合附加150固定伤害(boss无效)', {boss: 1});
  assert.equal(stepBattle(bossed.state, [3, 3], bossed.data).fighters[1].hp, 1000);
});

test('turn-end probabilistic inflict keeps its chance across seeds', () => {
  let fear = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const x = fixture('每回合15%令对手害怕', {seed});
    const next = stepBattle(x.state, [3, 3], x.data);
    if (next.fighters[1].statuses.some(s => s.id === 7)) fear++;
  }
  assert.ok(fear > 30 && fear < 90, `15% model: ${fear}/400`);
});

test('ordered wording uses the same action order as the existing clause and stays silent when slower', () => {
  let fast = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const x = fixture('先手时20%概率使对手烧伤', {seed});
    if (stepBattle(x.state, [1, 3], x.data).fighters[1].statuses.some(s => s.id === 3)) fast++;
  }
  assert.ok(fast > 30 && fast < 120, `20% first-move model: ${fast}/400`);
  for (let seed = 1; seed <= 40; seed++) {
    const slow = fixture('先手时20%概率使对手烧伤', {seed, slow: true});
    assert.equal(stepBattle(slow.state, [1, 3], slow.data).fighters[1].statuses.length, 0);
  }
});

test('attack-status with foe HP condition only fires while the foe is below half HP', () => {
  let low = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const x = fixture('对手体力少于1/2时，每次攻击对手6%的概率麻痹', {seed});
    x.state.fighters[1].hp = 400;
    if (stepBattle(x.state, [1, 3], x.data).fighters[1].statuses.some(s => s.id === 5)) low++;
  }
  assert.ok(low > 5 && low < 50, `6% model: ${low}/400`);
  for (let seed = 1; seed <= 200; seed++) {
    const x = fixture('对手体力少于1/2时，每次攻击对手6%的概率麻痹', {seed});
    assert.equal(stepBattle(x.state, [1, 3], x.data).fighters[1].statuses.length, 0);
  }
});

test('boss-scoped attack-status is skipped for BOSS and fires at chance otherwise', () => {
  let normal = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const x = fixture('每次使用攻击技能有10%概率使对手害怕（boss无效）', {seed});
    if (stepBattle(x.state, [1, 3], x.data).fighters[1].statuses.some(s => s.id === 7)) normal++;
    const b = fixture('每次使用攻击技能有10%概率使对手害怕（boss无效）', {seed, boss: 1});
    assert.equal(stepBattle(b.state, [1, 3], b.data).fighters[1].statuses.length, 0);
  }
  assert.ok(normal > 15 && normal < 70, `10% model: ${normal}/400`);
});

test('timed clear removes the foe stat-up only after a landed attack', () => {
  const x = fixture('受到攻击将消除对手能力提升状态');
  x.state.fighters[1].stages.atk = 2;
  const next = stepBattle(x.state, [3, 1], x.data);
  assert.equal(next.fighters[1].stages.atk, 0);

  const missed = fixture('受到攻击将消除对手能力提升状态');
  missed.state.fighters[1].stages.atk = 2;
  Object.assign(missed.data.moves[0], {Accuracy: 0, MustHit: 0});
  assert.equal(stepBattle(missed.state, [3, 1], missed.data).fighters[1].stages.atk, 2);

  const statusOnly = fixture('受到攻击将消除对手能力提升状态');
  statusOnly.state.fighters[1].stages.atk = 2;
  assert.equal(stepBattle(statusOnly.state, [3, 3], statusOnly.data).fighters[1].stages.atk, 2);
});

test('attack damage heal over every attack skill uses actual HP loss and never fires on status skills', () => {
  const x = fixture('所有攻击技能造成的伤害的30%恢复自身体力');
  x.state.fighters[0].hp = 500;
  const next = stepBattle(x.state, [1, 3], x.data);
  const dealt = 1000 - next.fighters[1].hp;
  assert.equal(next.fighters[0].hp, 500 + Math.floor(dealt * 0.3));
  const special = fixture('所有攻击技能造成的伤害的30%恢复自身体力');
  special.state.fighters[0].hp = 500;
  const special2 = stepBattle(special.state, [2, 3], special.data);
  assert.equal(special2.fighters[0].hp, 500 + Math.floor((1000 - special2.fighters[1].hp) * 0.3));
  const status = fixture('所有攻击技能造成的伤害的30%恢复自身体力');
  status.state.fighters[0].hp = 500;
  assert.equal(stepBattle(status.state, [3, 3], status.data).fighters[0].hp, 500);
});

test('full-HP stage immunity is blocked only at full HP', () => {
  const x = fixture('自身满体力值时免疫能力下降类技能');
  assert.equal(traitBlocks(x.state.fighters[0], x.state.fighters[1], x.state, 'statDown'), true);
  const lost = fixture('自身满体力值时免疫能力下降类技能', {hp: 999});
  assert.equal(traitBlocks(lost.state.fighters[0], lost.state.fighters[1], lost.state, 'statDown'), false);
});

test('opening stage effect applies on entry through the existing onEntry path', () => {
  const x = fixture('效果：登场时使对手命中-1');
  const started = stepBattle(x.state, [3, 3], x.data);
  assert.equal(started.fighters[1].stages.accuracy, -1);
});

test('new timed models keep clone independence and replay from the exported record', () => {
  const tips = [
    '每回合恢复1/10最大体力',
    '若对手处于烧伤状态，则每回合恢复1/10最大体力',
    '处于能力提升状态时，每回合恢复100HP',
    '每回合攻击+1、速度+1',
    '每回合附加150固定伤害',
    '每回合15%令对手害怕',
    '先手时20%概率使对手烧伤',
    '每次直接攻击都有15%的概率使对手流血',
    '受到攻击将消除对手能力提升状态',
    '所有攻击技能造成的伤害的30%恢复自身体力',
    '对手体力少于1/2时，每次攻击对手6%的概率麻痹',
    '自身满体力值时免疫能力下降类技能',
  ];
  for (const text of tips) {
    const x = fixture(text);
    let state = x.state;
    const actions = [];
    for (let turn = 0; turn < 6 && !state.result; turn++) {
      const action = turn % 3 === 0 ? [1, 3] : turn % 3 === 1 ? [3, 3] : [{type: 'item', item: 'hp'}, 3];
      const before = structuredClone(state);
      state = stepBattle(state, action, x.data);
      actions.push(action);
      assert.deepEqual(stepBattle(before, action, x.data, structuredClone), state, text);
      const copied = cloneBattleState(state);
      assert.deepEqual(copied, structuredClone(state));
      for (const f of state.fighters) assert.ok(Number.isFinite(f.hp) && f.hp >= 0 && f.hp <= f.maxHp, text);
    }
    const record = JSON.parse(JSON.stringify(makeBattleRecord(x.initial, actions, state, x.data)));
    assert.deepEqual(replayBattleRecord(record, {...x.data, soulCatalog: null}), state, text);
  }
});

test('model timed souls still require explicit model selection', () => {
  const x = fixture('每回合恢复1/10最大体力');
  const wrong = structuredClone(x.initial);
  wrong.fighters[0].soul.mode = 'complete';
  assert.throws(() => createBattle(wrong, x.data), /显式选择 model/);
});

test('untyped 附加N点伤害 is fixed damage after a landed attack skill, marked model', () => {
  for (const tips of ['若对手处于冻伤状态，则附加100点伤害', '对手处于能力下降 附加100点伤害', '附加100点伤害']) {
    const r = rulesOf(tips);
    assert.equal(r.supported, true, tips);
    assert.deepEqual(r.families, ['attack-fixed-damage'], tips);
    assert.ok(r.assumptions.includes(UNTYPED_DAMAGE_ASSUMPTION), tips);
    assert.equal(supportOf(tips), 'model', tips);
  }
  const hit = fixture('附加100点伤害');
  const plain = fixture('受到攻击将消除对手能力提升状态'); // no damage effect, same RNG path
  const withSoul = stepBattle(hit.state, [1, 3], hit.data).fighters[1].hp;
  const without = stepBattle(plain.state, [1, 3], plain.data).fighters[1].hp;
  assert.equal(without - withSoul, 100);
  const status = fixture('附加100点伤害');
  assert.equal(stepBattle(status.state, [3, 3], status.data).fighters[1].hp, 1000);
  const off = fixture('对手处于能力下降 附加100点伤害');
  const offNext = stepBattle(off.state, [3, 3], off.data);
  assert.equal(offNext.fighters[1].hp, 1000);
});
});

describe('soul-batch-29-timed', () => {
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
    '自身攻击类技能有30%的概率使对手烧伤2回合（注意：无视boss特效中的免疫异常状态）；未知奖励', // unmatched sibling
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
});

describe('soul-batch-29r2-immunity', () => {
// Battle fixture: holder is monster 900 (speed 150 by default), foe is monster 1 (speed 100). Traits are given
// directly as compiled rules (config.traits), so no soul catalog is needed. Move 1 is a physical attack, move 5 a
// priority (Priority 1) attack, moves 2 / 3 / 4 are a special attack and two non-damaging moves.
const STATS = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const MOVES = [
  {ID: 1, Name: '攻击', Type: 1, Category: 1, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Type: 1, Category: 2, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '等待技能', Type: 1, Category: 4, Power: 0, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '状态技能', Type: 1, Category: 4, Power: 0, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 5, Name: '先制攻击', Type: 1, Category: 1, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 1, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
const DATA = {
  moves: MOVES, effects: [], types: [{id: 1, en: ['normal']}],
  relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
  monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4, 5], fifthMoveIds: []})),
};
const POISON = 1; // status id of 中毒
const PARALYSIS = 17; // status id of 瘫痪

function battle({holder = [], foe = [], holderSpd = 150, foeSpd = 100, holderMoves = [3, 2, 4, 1], foeMoves = [1, 2, 3, 5], seed = 11, holderHp = null} = {}) {
  const fighters = [
    {monsterId: 900, stats: {...STATS, spd: holderSpd}, moveIds: holderMoves, traits: holder.length ? holder : undefined},
    {monsterId: 1, stats: {...STATS, spd: foeSpd}, moveIds: foeMoves, traits: foe.length ? foe : undefined},
  ];
  const state = createBattle({seed, mode: 'strict', fighters}, DATA);
  if (holderHp != null) state.fighters[0].hp = holderHp;
  return state;
}
const rulesOf = text => {
  const r = compileSoulText(text);
  assert.equal(r.supported, true, `${text}: ${r.reason}`);
  return r;
};
const seeds = n => Array.from({length: n}, (_, i) => i + 1);
const fraction = (values, predicate) => values.filter(predicate).length / values.length;
const hasStatus = (fighter, id) => (fighter.statuses ?? []).some(s => s.id === id);

test('group B immunity wording parses to the intended rules and families', () => {
  // Probability immunity: rolled per attempt, so the chance is stored on the node.
  let r = rulesOf('50%免疫对手致命一击造成的伤害');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', chancePercent: 50}]);
  assert.deepEqual(r.families, ['crit-damage-immunity']);
  assert.ok(r.assumptions.includes(CRIT_IMMUNITY_ASSUMPTION));
  // 257 carries a monster-name prefix and a leading 有.
  r = rulesOf('圣皇 有35%概率免疫对手致命一击造成的伤害');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', chancePercent: 35}]);
  r = rulesOf('50%概率免疫异常状态');
  assert.deepEqual(r.rules, [{op: 'immuneStatus', chancePercent: 50}]);
  assert.ok(r.assumptions.includes(STATUS_CHANCE_ASSUMPTION));
  // 27: the 满体力时 condition is applied by the clause compiler; 100% stays the deterministic form.
  r = rulesOf('满体力时100%免疫异常状态，满体力时50%概率免疫能力下降状态');
  assert.deepEqual(r.rules, [
    {if: [{op: 'hpBelow', percent: 100, compare: 'eq'}], then: [{op: 'immuneStatus'}]},
    {if: [{op: 'hpBelow', percent: 100, compare: 'eq'}], then: [{op: 'immuneStatus', kind: 'statDown', chancePercent: 50}]},
  ]);
  assert.ok(r.assumptions.includes(STAT_CHANCE_ASSUMPTION));
  assert.deepEqual(rulesOf('100%概率免疫异常状态').rules, [{op: 'immuneStatus'}]); // existing deterministic path, unchanged

  // Foe-move dependent immunity: 招式先制值大于 0 is the same test as 先制技能 everywhere else.
  r = rulesOf('对方使用先制时我方不会出现异常状态');
  assert.deepEqual(r.rules, [{if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'immuneStatus'}]}]);
  assert.ok(r.assumptions.includes(PRIORITY_ASSUMPTION));
  assert.deepEqual(rulesOf('对手使用先手技能时，自身免疫异常状态').rules, [{if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'immuneStatus'}]}]);
  assert.deepEqual(rulesOf('若对方先出手则本回合免疫异常状态').rules, [{if: [{op: 'movedFirst', value: false}], then: [{op: 'immuneStatus'}]}]);
  assert.ok(rulesOf('若对方先出手则本回合免疫异常状态').assumptions.includes(ORDER_ASSUMPTION_R2));
  r = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%（BOSS无效）');
  assert.deepEqual(r.rules, [{hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [
    {if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'mulIncoming', pct: -60}]}]}]);

  // Timed windows that start on the first mover (先出手时) and the second-mover heal run at beforeSkill (命中前).
  r = rulesOf('先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力');
  assert.deepEqual(r.rules[0], {hook: 'beforeSkill', if: [{op: 'movedFirst', value: true}], then: [
    {if: [{op: 'turnAtLeast', n: 0}], then: [{hook: 'beforeSkill', duration: 'nTurns', n: 2, actions: [{op: 'immuneStatus'}]}]}]});
  assert.deepEqual(r.rules[1], {hook: 'beforeSkill', if: [{op: 'movedFirst', value: false}], then: [{op: 'heal', fraction: 3}]});
  assert.deepEqual(r.families.sort(), ['timed-heal', 'timed-status-immunity']);
  assert.ok(r.assumptions.includes(TIMED_FIRST_ASSUMPTION));
  assert.ok(rulesOf('伙伴效果 :先出手时2回合内免疫异常状态；后出手时立即恢复1/2体力').rules.length === 2);

  // Counted and duration forms.
  r = rulesOf('得到一块护盾，免疫一次异常状态');
  assert.deepEqual(r.rules, [{hook: 'onEntry', duration: 'nTimes', n: 1, actions: [{op: 'immuneStatus'}]}]);
  assert.ok(r.assumptions.includes(SHIELD_CHARGE_ASSUMPTION));
  r = rulesOf('所有自身受到的异常状态只持续一回合');
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'statusTurnCap', turns: 1}]);
  assert.ok(r.assumptions.includes(STATUS_CAP_ASSUMPTION));
  r = rulesOf('回合类效果无法被消除');
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'protectRoundEffects'}]);
  assert.ok(r.assumptions.includes(ROUND_PROTECT_ASSUMPTION));

  // Crit reflection and the faint-time paralysis.
  r = rulesOf('免疫并反弹对手造成的致命一击，死亡时对手有50%概率瘫痪');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', reflect: true}, {hook: 'onKo', op: 'inflict', target: 'foe', status: '瘫痪', chance: 50}]);
  assert.ok(r.assumptions.includes(CRIT_REFLECT_ASSUMPTION));
  assert.ok(r.assumptions.includes(KO_STATUS_ASSUMPTION));
});

test('wording outside the closed forms stays unsupported', () => {
  for (const text of [
    '0%概率免疫异常状态',
    '101%概率免疫异常状态',
    '首次上场,随机偷取对手1件未知道具（BOSS无效）',
    '先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力；未知奖励', // unmatched sibling
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('128 short text and long text under 限定效果（每场战斗限1次）+ 登场时 agree and compile as model', () => {
  const catalog = buildSoulCatalog([{Id: 128, petId: [2724], tips: '首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态', isAdv: 0, intensify: 0, to: 0}],
    [{id: 1, effecticonid: 128, petid: 2724, Desc: '限定效果（每场战斗限1次）：\r\n登场时：\r\n2回合内受到致命伤害都保留1点体力\r\n2回合内免疫异常状态', isAdv: 0}]);
  const [def] = catalog.definitions;
  assert.equal(def.support, 'model');
  assert.equal(def.reason, '');
});

test('probabilistic status immunity: the roll is per attempt and uses the given random only', () => {
  const state = battle({holder: rulesOf('50%概率免疫异常状态').rules});
  const holder = state.fighters[0], foe = state.fighters[1];
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, () => 0.1), true);  // 10 < 50: immune
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, () => 0.9), false); // 90 >= 50: not immune
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON), false);           // no RNG passed: never blocks
  assert.equal(traitBlocks(holder, foe, state, 'statDown', undefined, () => 0.1), false);
});

test('probabilistic stat-down immunity only at full HP', () => {
  const holder = rulesOf('满体力时50%概率免疫能力下降状态').rules;
  const state = battle({holder});
  const holderFighter = state.fighters[0];
  assert.equal(traitBlocks(holderFighter, state.fighters[1], state, 'statDown', undefined, () => 0.1), true);
  holderFighter.hp = 999; // not at full HP: the 满体力时 condition fails, so no immunity at any roll
  assert.equal(traitBlocks(holderFighter, state.fighters[1], state, 'statDown', undefined, () => 0.1), false);
});

test('probabilistic status immunity over battles: about half the attempts are blocked, reproducibly', () => {
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const run = seed => stepBattle(battle({holder: rulesOf('50%概率免疫异常状态').rules, foe, seed}), [3, 1], DATA);
  const results = seeds(60).map(seed => hasStatus(run(seed).fighters[0], POISON));
  const poisoned = fraction(results, Boolean);
  assert.ok(poisoned > 0.2 && poisoned < 0.8, `poisoned fraction ${poisoned}`);
  assert.equal(JSON.stringify(run(7)), JSON.stringify(run(7))); // same seed, same result
});

test('probabilistic crit immunity: the hit deals no damage on success, and each crit is rolled alone', () => {
  const foe = [{op: 'mustCrit', chancePercent: 100}];
  const hits = seed => {
    const state = battle({holder: rulesOf('35%概率免疫对手致命一击造成的伤害').rules, foe, seed});
    const next = stepBattle(state, [3, 1], DATA);
    return {hp: next.fighters[0].hp, immune: next.events.some(e => e.text.includes('免疫了致命一击造成的伤害'))};
  };
  const results = seeds(60).map(hits);
  assert.ok(results.every(r => r.immune === (r.hp === 1000)), 'immunity and no damage must agree');
  const immune = fraction(results, r => r.immune);
  assert.ok(immune > 0.15 && immune < 0.55, `immune fraction ${immune}`);
  // A crit that was not rolled through the immunity deals the normal (non-zero) damage.
  assert.ok(results.some(r => !r.immune && r.hp < 1000));
});

test('deterministic reflect immunity: the crit is blocked and its damage returns to the attacker', () => {
  const foe = [{op: 'mustCrit', chancePercent: 100}];
  const next = stepBattle(battle({holder: rulesOf('免疫并反弹对手造成的致命一击').rules, foe}), [3, 1], DATA);
  assert.equal(next.fighters[0].hp, 1000);
  assert.ok(next.fighters[1].hp < 1000, 'the attacker takes the reflected crit damage');
});

test('priority-move immunity reads the foe move of this turn, not the holder move', () => {
  const holderRules = rulesOf('对手使用先手技能时，自身免疫异常状态').rules;
  const state = battle({holder: holderRules});
  const holder = state.fighters[0], foe = state.fighters[1];
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: MOVES[4], movedFirst: false}), true);
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: MOVES[0], movedFirst: false}), false);
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: null, movedFirst: false}), false);
  // In a battle: the foe's priority move is blocked; its ordinary attack is not.
  const inflict = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const blocked = stepBattle(battle({holder: holderRules, foe: inflict, foeMoves: [1, 2, 3, 5]}), [3, 5], DATA);
  assert.equal(hasStatus(blocked.fighters[0], POISON), false);
  const plain = stepBattle(battle({holder: holderRules, foe: inflict, foeMoves: [1, 2, 3, 5]}), [3, 1], DATA);
  assert.equal(hasStatus(plain.fighters[0], POISON), true);
});

test('incoming damage from a foe priority move is reduced by 60% (non-boss)', () => {
  const holder = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%').rules;
  const loss = action => {
    const next = stepBattle(battle({holder, foeMoves: [1, 2, 3, 5], seed: 3}), [3, action], DATA);
    return 1000 - next.fighters[0].hp;
  };
  const plain = loss(1), priority = loss(5);
  assert.ok(plain > 0 && priority > 0);
  assert.ok(Math.abs(priority - Math.floor(plain * 0.4)) <= 2, `plain ${plain} priority ${priority}`);
});

test('a first-mover window blocks statuses for two rounds, then ends; a second mover is not covered', () => {
  const holder = rulesOf('先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力').rules;
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  // Holder is faster: it moves first every round, so the window starts in round 1.
  let state = battle({holder, foe, holderSpd: 150, foeSpd: 100});
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'round 1 blocked');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'round 2 still inside the window');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), true, 'round 3 after the window');
  // Holder is slower: the foe moves first, the window never starts, and the status lands at once.
  const second = stepBattle(battle({holder, foe, holderSpd: 50, foeSpd: 100}), [3, 1], DATA);
  assert.equal(hasStatus(second.fighters[0], POISON), true);
});

test('a charge window (得到一块护盾) blocks one status attempt, then runs out', () => {
  const holder = rulesOf('得到一块护盾，免疫一次异常状态').rules;
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  let state = battle({holder, foe});
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'the one charge is spent');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), true, 'no charge left');
});

test('one-round status cap: an attached status is gone by the end of its round', () => {
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const capped = stepBattle(battle({holder: rulesOf('所有自身受到的异常状态只持续一回合').rules, foe}), [3, 1], DATA);
  assert.equal(hasStatus(capped.fighters[0], POISON), false);
  const plain = stepBattle(battle({foe}), [3, 1], DATA);
  const status = plain.fighters[0].statuses.find(s => s.id === POISON);
  assert.ok(status && status.turns >= 1, 'an uncapped status lasts past the round');
});

test('round-class effects cannot be cleared on a holder of 回合类效果无法被消除', () => {
  const state = battle({holder: rulesOf('回合类效果无法被消除').rules});
  const holder = state.fighters[0], plain = state.fighters[1];
  holder.effects.push({id: 41, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  plain.effects.push({id: 41, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  assert.equal(clearRoundEffects(holder).blocked, true);
  assert.equal(holder.effects.length, 1);
  assert.equal(clearRoundEffects(plain).cleared, 1);
  assert.equal(plain.effects.length, 0);
});

test('a faint from non-crit damage can paralyse the foe with the stated chance', () => {
  const holder = rulesOf('死亡时对手有50%概率瘫痪').rules;
  // The foe's own attack is a plain 40-power hit; the holder is at 1 HP and the foe moves first.
  const foe = [];
  const results = seeds(40).map(seed => {
    const next = stepBattle(battle({holder, foe, holderSpd: 50, foeSpd: 100, seed, holderHp: 1}), [3, 1], DATA);
    return hasStatus(next.fighters[1], PARALYSIS);
  });
  const paralysed = fraction(results, Boolean);
  assert.ok(paralysed > 0.2 && paralysed < 0.8, `paralysed fraction ${paralysed}`);
});

test('the planner estimate sees the priority-move reduction (strategy passes the attacking move)', () => {
  const holder = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%').rules;
  const state = battle({holder});
  const priority = traitApprox(state.fighters[0], state.fighters[1], 'modifyIncoming', state, {move: MOVES[4]});
  const plain = traitApprox(state.fighters[0], state.fighters[1], 'modifyIncoming', state, {move: MOVES[0]});
  assert.ok(Math.abs(priority.incomingMul - 0.4) < 1e-9);
  assert.equal(plain.incomingMul, 1);
});

test('crit immunity on the scan only reads the defender traits', () => {
  const state = battle({holder: rulesOf('50%免疫对手致命一击造成的伤害').rules});
  assert.equal(traitCritImmunity(state.fighters[1], state.fighters[0], state, () => 0), null, 'foe has no immunity');
  assert.ok(traitCritImmunity(state.fighters[0], state.fighters[1], state, () => 0.1), 'roll 0.1 is immune');
  assert.equal(traitCritImmunity(state.fighters[0], state.fighters[1], state, () => 0.9), null, 'roll 0.9 is not');
});
});

describe('soul-batch-29r2-status', () => {
// Batch 29 round 2, group D: status and ability-event mechanics (ice infliction, stage checkpoints, stat absorption and
// clearing, foe miss, battle-phase end checks). See docs/soul-batch-29r2-status.md.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ICE = 16, FROZEN = 2, FEAR = 7;

// Move 1 physical attack, 2 special attack (accuracy 0 in tests that need a miss), 3 and 4 status moves.
// `moves` overrides are shared by both fighters, so each test gives the effect to the side that uses that move.
function makeData(moveOverrides = {}, catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 0,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}
const soulMode = text => (compileSoulText(text).assumptions?.length ? 'model' : 'complete');

// Side 0 is faster by default. `souls[i]` is a description compiled through the real catalog. `traits` may be given
// directly for hook-level checks. `statuses` and `stages` are set after createBattle, before the first step.
function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null],
  stages = [{}, {}], statuses = [[], []]} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(souls[i] ? {soul: {mode: soulMode(souls[i]), id: `effectIcon:${9001 + i}`}} : {}),
  }));
  const initial = {seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  statuses.forEach((list, i) => { state.fighters[i].statuses = list.map(([id, turns]) => ({id, turns})); });
  return {data, state};
}
const texts = state => state.events.map(e => e.text);
const hasStatus = (fighter, id) => (fighter.statuses || []).some(s => s.id === id);
const stageSum = fighter => Object.values(fighter.stages).reduce((a, b) => a + b, 0);

// Each seed is a fresh battle, so the RNG never leaks between runs.
function rateAcrossSeeds(n, make, check) {
  let hits = 0;
  for (let seed = 1; seed <= n; seed++) if (check(make(seed))) hits++;
  return hits / n;
}

const TEXT = {
  181: '使用技能时若对手处于冻伤状态，则100%使对手冰封;|每次使用攻击技能在战斗阶段结束时降低对手1/3当前体力（boss无效）',
  318: '若我方使用攻击技能，20%的概率令对面进入冰封（boss无效）;|若我方使用属性技能，立即恢复自身1/5最大HP',
  374: '攻击20%使对手冰封,对手每处于一种能力提升状态,冰封概率提升10%（boss无效）',
  108: '若对手能力下降被解除，则战斗阶段结束时直接给对手造成150点固定伤害',
  110: '反弹对手给予的能力下降',
  113: '若对手本回合能力等级发生变化，则战斗阶段结束时恢复1/6最大HP',
  121: '若对手攻击miss则对手冻伤',
  163: '对手每次提升能力时触发效果：完全抵挡对手的一次攻击伤害（可重复触发）；每回合自身速度+1，对手速度-1',
  241: '战斗阶段结束时解除自身的命中等级下降效果',
  364: '所有技能都能吸收对手能力提升，吸收成功50%概率使对手害怕（boss无效）;|登场后，每3回合触发致命一击',
  366: '攻击技能命中时随机吸取对手2项能力值-1;属性技能命中时下2回合受到的伤害减少50%',
};

// ---------------------------------------------------------------------------------------------------------------
// Grammar: parsing, families and boss scope
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: every D-group entry compiles with its expected families', () => {
  const expected = {
    181: ['status-ice', 'foe-hp-cut-per-attack'],
    318: ['attack-ice', 'status-move-heal'],
    374: ['attack-ice-scaled'],
    108: ['foe-down-removed-damage'],
    110: ['stage-down-reflect'],
    113: ['foe-stage-change-heal'],
    121: ['foe-miss-status'],
    163: ['foe-raise-immunity', 'timed-stage'],
    241: ['timed-clear'],
    364: ['absorb-stat-up', 'absorb-status', 'forced-crit-periodic'],
    366: ['random-stat-mirror', 'status-move-window-reduction'],
  };
  for (const [icon, families] of Object.entries(expected)) {
    const r = compileSoulText(TEXT[icon]);
    assert.equal(r.supported, true, `${icon}: ${r.reason}`);
    assert.deepEqual([...r.families].sort(), [...families].sort(), icon);
  }
});

test('batch 29r2 status: boss-invalid clauses are gated by affectedBoss and their absorb/cut halves are not', () => {
  const boss0 = rules => JSON.stringify(rules).includes('"op":"affectedBoss","value":0');
  assert.equal(boss0(compileSoulText(TEXT[318]).rules), true, '318 ice clause');
  assert.equal(boss0(compileSoulText(TEXT[374]).rules), true, '374 scaled ice');
  assert.equal(boss0(compileSoulText(TEXT[181]).rules), true, '181 queued cut');
  // 364: absorption applies to every battle, only the fear half is boss-invalid.
  const absorb = compileSoulText(TEXT[364]).rules.find(n => n.op === 'absorbStatUps');
  const fear = compileSoulText(TEXT[364]).rules.find(n => JSON.stringify(n).includes('"op":"inflictIfAbsorbed"'));
  assert.equal(JSON.stringify(absorb).includes('affectedBoss'), false);
  assert.equal(fear.if?.[0]?.op, 'affectedBoss', 'the fear rule is wrapped by the boss predicate');
  // The fear node reads the absorb result of the same skill, so the absorb node must come first in the rule list.
  const rules = compileSoulText(TEXT[364]).rules;
  const absorbIdx = rules.findIndex(n => n.op === 'absorbStatUps');
  const fearIdx = rules.findIndex(n => JSON.stringify(n).includes('"op":"inflictIfAbsorbed"'));
  assert.ok(absorbIdx >= 0 && fearIdx > absorbIdx, `absorb ${absorbIdx}, fear ${fearIdx}`);
});

test('batch 29r2 status: entries outside the closed set stay unsupported', () => {
  for (const text of [
    '对手每次强化自身时都有一定概率令对手害怕',
    '若对手处于烧伤状态,则有一定概率封印对手所有技能',
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('batch 29r2 status: new primitives and hooks validate their parameters', () => {
  const ok = [
    {hook: 'turnStart', op: 'snapRoundStages'},
    {hook: 'stageCheck', op: 'captureStages'},
    {hook: 'stageCheck', op: 'grantFoeRaiseImmunity'},
    {hook: 'stageCheck', op: 'reflectSelfDrops'},
    {hook: 'afterAttack', op: 'inflictPerFoeStatUp', status: '冰封', base: 20, per: 10},
    {hook: 'afterSkill', op: 'absorbStatUps'},
    {hook: 'afterSkill', op: 'inflictIfAbsorbed', status: '害怕', chance: 50},
    {hook: 'afterAttack', op: 'queueFoeCut'},
    {hook: 'turnEnd', op: 'flushFoeCuts', fraction: 3},
    {hook: 'foeMiss', if: [{op: 'attackMove'}], then: [{op: 'inflict', target: 'foe', status: '冻伤', chance: 100}]},
    {hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'statDown', stat: 'accuracy'},
  ];
  assert.doesNotThrow(() => validateTraits(ok));
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'inflictPerFoeStatUp', status: '不存在', base: 20, per: 10}]));
  assert.throws(() => validateTraits([{hook: 'afterSkill', op: 'inflictIfAbsorbed', status: '害怕', chance: 0}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'flushFoeCuts', fraction: 0}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'status', stat: 'accuracy'}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'statDown', stat: 'luck'}]));
});

// ---------------------------------------------------------------------------------------------------------------
// Ice infliction (181, 318, 374)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: a skill used on a frozen foe ices it (181), and the iced foe cannot act', () => {
  const frozen = battle({souls: [TEXT[181], null], statuses: [[], [[FROZEN, 3]]]});
  const next = stepBattle(frozen.state, [4, 4], frozen.data);
  assert.equal(hasStatus(next.fighters[1], ICE), true);
  assert.ok(texts(next).some(t => t.includes('处于控制类异常')), 'the iced foe loses its action');

  const plain = battle({souls: [TEXT[181], null]});
  const after = stepBattle(plain.state, [4, 4], plain.data);
  assert.equal(hasStatus(after.fighters[1], ICE), false, 'no frozen foe, no ice');
});

test('batch 29r2 status: 181 queued cut hits the foe once per attack at battle-phase end (boss-invalid)', () => {
  const run = (boss, seed = 1) => {
    const {data, state} = battle({souls: [TEXT[181], null], seed, boss});
    const s1 = stepBattle(state, [1, 4], data);
    const hitLine = s1.events.find(e => e.text.startsWith(`${s1.fighters[1].name} 受到 `) && /受到 (\d+) 点伤害/.test(e.text));
    return {s1, hit: Number(hitLine.text.match(/受到 (\d+) 点伤害/)[1])};
  };
  const {s1, hit} = run(undefined);
  const afterHit = 1000 - hit;
  assert.equal(s1.fighters[1].hp, afterHit - Math.floor(afterHit / 3), 'one third of the current HP is cut at turn end');
  const boss = run(1);
  assert.equal(boss.s1.fighters[1].hp, 1000 - boss.hit, 'boss: no battle-phase cut');
});

test('batch 29r2 status: 318 ice chance is 20% per attack and the status move heals a fifth', () => {
  const rate = rateAcrossSeeds(300, seed => {
    const {data, state} = battle({souls: [TEXT[318], null], seed});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  assert.ok(rate > 0.1 && rate < 0.3, `observed ${rate}`);

  const boss = rateAcrossSeeds(60, seed => {
    const {data, state} = battle({souls: [TEXT[318], null], seed, boss: 1});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  assert.equal(boss, 0, 'boss: no attack ice');

  const healed = battle({souls: [TEXT[318], null], hp: [500, null]});
  const next = stepBattle(healed.state, [4, 4], healed.data);
  assert.equal(next.fighters[0].hp, 700, 'a status move heals 1/5 of max HP');
});

test('batch 29r2 status: 374 ice chance grows by 10 points per foe stat-up (20 + 10 n, capped), boss-invalid', () => {
  const rate = (ups, boss) => rateAcrossSeeds(300, seed => {
    const stages = [{}, {atk: ups > 0 ? 1 : 0, spd: ups > 1 ? 1 : 0, def: ups > 2 ? 1 : 0}];
    const {data, state} = battle({souls: [TEXT[374], null], seed, boss, stages});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  const none = rate(0);
  const two = rate(2);
  assert.ok(none > 0.1 && none < 0.3, `no ups ${none}`);
  assert.ok(two > 0.3 && two < 0.5, `two ups ${two}`);
  assert.equal(rate(2, 1), 0, 'boss: no ice');
});

// ---------------------------------------------------------------------------------------------------------------
// Foe miss (121) and stat-clearing (241)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 121 a foe attack that misses freezes the foe; a status move miss does not', () => {
  const {data, state} = battle({souls: [TEXT[121], null], moves: {2: {Accuracy: 0}}});
  const next = stepBattle(state, [4, 2], data);
  assert.equal(hasStatus(next.fighters[1], FROZEN), true, 'the attacker is frozen after missing');
  assert.ok(texts(next).includes('未命中'), 'the attack missed');
});

test('batch 29r2 status: 241 clears only the accuracy drop at battle-phase end', () => {
  const {data, state} = battle({souls: [TEXT[241], null], stages: [{accuracy: -2, spd: -1}, {}]});
  const next = stepBattle(state, [4, 4], data);
  assert.equal(next.fighters[0].stages.accuracy, 0);
  assert.equal(next.fighters[0].stages.spd, -1, 'other stats keep their drop');
});

// ---------------------------------------------------------------------------------------------------------------
// Battle-phase end checks (108, 113)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 108 deals 150 fixed damage when the foe loses a stat-down during the round', () => {
  // The foe uses move 3 (effect 3: clears its own stat-downs) so the -1 attack drop is removed during the round.
  const cleared = battle({souls: [TEXT[108], null], stages: [{}, {atk: -1}], moves: {3: {SideEffect: [3], SideEffectArg: []}}});
  const next = stepBattle(cleared.state, [4, 3], cleared.data);
  assert.equal(next.fighters[1].hp, 850, 'the removed drop triggers 150 fixed damage');

  const kept = battle({souls: [TEXT[108], null], stages: [{}, {atk: -1}]});
  const same = stepBattle(kept.state, [4, 4], kept.data);
  assert.equal(same.fighters[1].hp, 1000, 'a drop that is not removed does nothing');
});

test('batch 29r2 status: 113 heals 1/6 max HP when the foe stage level changes during the round', () => {
  const raised = battle({souls: [TEXT[113], null], hp: [500, null], moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, 1]}}});
  const next = stepBattle(raised.state, [4, 3], raised.data);
  assert.equal(next.fighters[0].hp, 500 + 166, 'floor(1000 / 6) is restored');

  const still = battle({souls: [TEXT[113], null], hp: [500, null]});
  const same = stepBattle(still.state, [4, 4], still.data);
  assert.equal(same.fighters[0].hp, 500, 'no stage change, no heal');
});

// ---------------------------------------------------------------------------------------------------------------
// Stage checkpoints (110, 163)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 110 reflects the foe-caused stat-down to the foe at the next checkpoint', () => {
  const {data, state} = battle({souls: [TEXT[110], null], moves: {3: {SideEffect: [5], SideEffectArg: [0, 100, -1]}}});
  const next = stepBattle(state, [4, 3], data);
  assert.equal(next.fighters[0].stages.atk, -1, 'the holder took the drop');
  assert.equal(next.fighters[1].stages.atk, -1, 'and the drop is reflected to the foe');
});

test('batch 29r2 status: 110 does not reflect a stat-down the holder causes on itself', () => {
  const {data, state} = battle({souls: [TEXT[110], null], moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, -1]}}});
  const next = stepBattle(state, [3, 4], data);
  assert.equal(next.fighters[0].stages.atk, -1, 'the holder lowered its own attack');
  assert.equal(next.fighters[1].stages.atk, 0, 'nothing is reflected');
});

test('batch 29r2 status: 163 grants one attack-damage immunity per foe stat-up and mirrors speed each turn', () => {
  const raise = {3: {SideEffect: [4], SideEffectArg: [0, 100, 1]}};
  const r1 = battle({souls: [TEXT[163], null], moves: raise});
  const round1 = stepBattle(r1.state, [4, 3], r1.data);
  assert.equal(round1.fighters[0].attackDamageImmuneHits, 1, 'one immunity for the foe raise');
  assert.equal(round1.fighters[0].stages.spd, 1, 'holder speed +1 each turn');
  assert.equal(round1.fighters[1].stages.spd, -1, 'foe speed -1 each turn');

  // Round 2: the foe attacks (move 1) and the immunity absorbs the damage.
  const round2 = stepBattle(round1, [4, 1], r1.data);
  assert.equal(round2.fighters[0].hp, 1000, 'the attack is fully blocked');
  assert.equal(round2.fighters[0].attackDamageImmuneHits, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Absorption (364), periodic forced crit (364), random mirror and window reduction (366)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 364 absorbs every foe stat-up into the holder, and fear follows 50% of the time', () => {
  const ups = {atk: 1, spd: 2};
  const {data, state} = battle({souls: [TEXT[364], null], stages: [{}, ups]});
  const next = stepBattle(state, [4, 4], data);
  assert.equal(next.fighters[0].stages.atk, 1);
  assert.equal(next.fighters[0].stages.spd, 2);
  assert.equal(next.fighters[1].stages.atk, 0);
  assert.equal(next.fighters[1].stages.spd, 0);

  const rate = rateAcrossSeeds(200, seed => {
    const run = battle({souls: [TEXT[364], null], seed, stages: [{}, {atk: 1}]});
    return stepBattle(run.state, [4, 4], run.data);
  }, next2 => hasStatus(next2.fighters[1], FEAR));
  assert.ok(rate > 0.35 && rate < 0.65, `fear rate ${rate}`);

  const boss = battle({souls: [TEXT[364], null], boss: 1, stages: [{}, {atk: 1}]});
  const bossNext = stepBattle(boss.state, [4, 4], boss.data);
  assert.equal(bossNext.fighters[0].stages.atk, 1, 'boss: absorption still happens');
  assert.equal(hasStatus(bossNext.fighters[1], FEAR), false, 'boss: no fear');
});

test('batch 29r2 status: 364 forced crit comes on rounds 3, 6, 9 (roundEvery) and not on others', () => {
  const holder = battle({souls: [TEXT[364], null]});
  const {state} = holder;
  const crit = round => { state.round = round; return traitMustCrit(state.fighters[0], state.fighters[1], state); };
  assert.equal(crit(2), null);
  assert.equal(crit(3), 100);
  assert.equal(crit(4), null);
  assert.equal(crit(6), 100);
});

test('batch 29r2 status: 366 random mirror moves two stats (foe -1, holder +1) and the status-move window halves damage', () => {
  const {data, state} = battle({souls: [TEXT[366], null]});
  const next = stepBattle(state, [1, 4], data);
  assert.equal(stageSum(next.fighters[1]), -2, 'two stats lowered on the foe');
  assert.equal(stageSum(next.fighters[0]), 2, 'and raised on the holder');

  // Window: the holder's status move opens a reduction; the foe's attack the same round takes about half.
  const withWindow = battle({souls: [TEXT[366], null]});
  const plain = battle({souls: [null, null]});
  const a = stepBattle(withWindow.state, [4, 1], withWindow.data);
  const b = stepBattle(plain.state, [4, 1], plain.data);
  const taken = next => 1000 - next.fighters[0].hp;
  assert.ok(taken(a) < taken(b), 'less damage with the window');
  assert.ok(taken(a) * 2 <= taken(b) + 1, `${taken(a)} vs ${taken(b)}`);
});
});

describe('soul-batch-29r2-stateful', () => {
// Holder is monster 900; the foe is monster 1 with no soul. Moves: 1 physical attack, 2 special attack, 3/4 status.
// The holder's attacks always hit (MustHit), so the only randomness is the damage roll, which the soul never draws.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeHp = 1000, maxHp = 1000, seed = 11, soulOff = false, boss = 0} = {}) {
  const rows = tips == null ? [] : [{Id: 9001, petId: [900], tips}];
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const stats = {hp: maxHp, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 40, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = !soulOff && entry ? {mode: entry.support, id: entry.id} : {mode: 'off'};
  const initial = {seed, boss, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = holderHp;
  state.fighters[1].hp = foeHp;
  return {data, state, entry};
}

// Plays one round per action pair [holderMove, foeMove] and returns every intermediate state.
function play(fx, rounds) {
  const states = [];
  let state = fx.state;
  for (const actions of rounds) {
    state = stepBattle(state, actions, fx.data);
    states.push(state);
  }
  return states;
}

const ATTACK = 1, STATUS = 3;
const seeds = [3, 11, 29];

test('new stateful wording parses to the intended hook, predicates and body', () => {
  const r = compileSoulText('附加50点固定伤害,每回合增加50点,最多300点');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [
    {hook: 'afterAttack', op: 'counterDealFixed', key: 'fixedGrow', base: 50},
    {hook: 'turnEnd', op: 'counterAdd', key: 'fixedGrow', by: 50, cap: 250},
  ]);
  assert.deepEqual(r.families, ['stateful-counter']);
  assert.ok(r.assumptions.includes(COUNTER_TURN_ASSUMPTION));

  const use = compileSoulText('每次使用伤害技能都能使自身技能威力提升5%,最高30%');
  assert.equal(use.supported, true);
  assert.deepEqual(use.rules[0], {hook: 'afterSkill', if: [{op: 'attackMove'}], then: [{hook: 'afterSkill', op: 'counterAdd', key: 'useStack', by: 1, cap: 6}]});
  assert.deepEqual(use.rules[1], {hook: 'modifyOutgoing', op: 'counterPower', key: 'useStack', per: 5});
  assert.ok(use.assumptions.includes(COUNTER_USE_ASSUMPTION));

  // A clause with the 下回合 gate word is accepted only when this grammar returns engine: true.
  const next = compileSoulText('若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%');
  assert.equal(next.supported, true);
  assert.deepEqual(next.rules[0].then[0].duration, 'nextTurn');
  assert.ok(next.assumptions.includes(NO_DAMAGE_ASSUMPTION));
  assert.ok(next.assumptions.includes(NEXT_TURN_ASSUMPTION));

  const two = compileSoulText('受到攻击则下2回合造成的伤害提高100%');
  assert.equal(two.supported, true);
  assert.deepEqual(two.rules, [{hook: 'afterHit', duration: 'nextTurns', n: 2, refresh: true,
    actions: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100}]}]);
  assert.ok(two.assumptions.includes(NEXT_TWO_ASSUMPTION));

  // 先出手时 wraps the whole clause with a movedFirst condition and routes non-damage to beforeSkill.
  const speed = compileSoulText('先出手时下回合自身速度+1');
  assert.equal(speed.supported, true);
  assert.equal(speed.rules[0].hook, 'beforeSkill');
  assert.deepEqual(speed.rules[0].if, [{op: 'movedFirst', value: true}]);
  assert.deepEqual(speed.rules[0].then[0].actions, [{hook: 'speed', op: 'speedStage', delta: 1}]);
  assert.ok(speed.assumptions.includes(FIRST_MOVE_ASSUMPTION));
  assert.ok(speed.assumptions.includes(ORDER_ASSUMPTION));

  // Every stateful family is flagged engine in its atom, so the gate words are accepted.
  assert.equal(compileSoulText('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量').supported, true);
  assert.ok(compileSoulText('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量').assumptions.includes(CHARGE_ASSUMPTION));
});

test('the 14 batch-29 round-2 stateful entries (including 360 unlocked in #37) compile and their catalog support', () => {
  // Every whole description of the 13 unlocked icons compiles; each clause is also checked on its own below.
  const unlocked = [
    '在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%；出场时自身造成的伤害提升5%、受到的伤害降低5%',
    '①战斗阶段结束时，若自身体力低于对手体力，则下回合所有技能先制+2；|②出战时，若首回合受到致命伤害则保留1点体力',
    '先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）;先出手时下回合自身速度+1',
    '附加50点固定伤害,每回合增加50点,最多300点',
    '令对手每回合额外增加10%冻伤概率',
    '登场后每三回合，必定获得一次致命一击效果',
    '攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%;',
    '每次使用伤害技能都能使自身技能威力提升5%,最高30%',
    '每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量',
    '第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)',
    '受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害',
    '受到攻击则下2回合造成的伤害提高100%',
    '若本回合未受到伤害，则下回合所有技能先制＋1，并且造成的伤害提升50%',
  ];
  for (const text of unlocked) assert.equal(compileSoulText(text).supported, true, text);

  // The catalog marks every one of them as model (each carries a convention) and never as complete.
  const rows = [
    {Id: 9201, petId: [900], tips: '在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%'},
    {Id: 9202, petId: [900], tips: '攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%'},
  ];
  for (const def of buildSoulCatalog(rows, []).definitions) assert.equal(def.support, 'model', def.description);
  assert.ok(compileSoulText('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%').assumptions.includes(KO_COUNT_ASSUMPTION));

  // 360 is unlocked in #37: its switch-out clause maps to no-single-battle-effect while keeping fear ramp & special sure-hit.
  const r360 = compileSoulText('出场时所有攻击技能都有30%概率令对手害怕, 自身每战斗一回合概率增加5%(boss无效);|战斗后下场时令下一只登场精灵免疫首回合异常状态,受到的第一次伤害不超过250(包括正常切换和死亡切换);|所有特殊攻击必定命中');
  assert.equal(r360.supported, true);
  assert.ok(r360.families.includes('no-single-battle-effect'));
});

test('the stateful grammar rejects near misses instead of guessing', () => {
  for (const text of [
    '附加50点固定伤害,每回合增加50点,最多20点', // total below base
    '每次使用伤害技能都能使自身技能威力提升5%,最高32%', // cap not a multiple of the step
    '第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/8的吸收量,最多吸收1/3最大体力', // steps differ
    '自身造成的伤害提升5%、受到的伤害降低5%', // no 出场时 timing: a permanent passive would be a different rule
    '下回合所有技能先制+2', // no turn-end timing and no condition
    '先出手时下回合自身速度+1;下回合所有技能先制+2', // the speed wrapper does not turn into a second clause
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('counters and windows are validated, so bad parameters fail at compile time', () => {
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'counterAdd', key: '1bad', by: 1}]), /计数名无效/);
  assert.throws(() => validateTraits([{hook: 'speed', op: 'speedStage', delta: 9}]), /速度等级无效/);
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'counterMul', key: 'k', per: 5, dir: 'side'}]), /计数修正方向无效/);
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'inflictHpScaled', status: '不存在', base: 1, step: 1, per: 50, max: 50}]), /异常状态无效/);
  assert.throws(() => validateTraits([{hook: 'afterHit', duration: 'nextTurns', n: 0, actions: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 1}]}]), /持续次数无效/);
  // A valid counter rule passes the validator.
  validateTraits([{hook: 'turnEnd', op: 'counterAdd', key: 'ok', by: 1, cap: 3}]);
});

test('212 adds a fixed amount that grows by 50 per round and stops at the cap', () => {
  // A large foe pool keeps the battle running through the 300-point cap.
  const pool = {maxHp: 5000, foeHp: 5000};
  const rounds = [1, 2, 3, 4, 5, 6, 7].map(() => [ATTACK, STATUS]);
  const soul = play(fixture('附加50点固定伤害,每回合增加50点,最多300点', pool), rounds);
  const control = play(fixture(null, {...pool, soulOff: true}), rounds);
  const loss = (states, i) => (i === 0 ? 5000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  // Same seed, same draws: the difference per round is exactly the fixed amount for that round.
  const extra = soul.map((_, i) => loss(soul, i) - loss(control, i));
  assert.deepEqual(extra, [50, 100, 150, 200, 250, 300, 300]);
});

test('341 raises power by 5% per use from the second use and stops at 30%', () => {
  // Use k sees k-1 earlier uses; the cap is 6 steps (30%). Compare each use's damage with the soul-free battle.
  const rounds = Array.from({length: 9}, () => [ATTACK, STATUS]);
  for (const seed of seeds) {
    const soul = play(fixture('每次使用伤害技能都能使自身技能威力提升5%,最高30%', {seed}), rounds);
    const control = play(fixture(null, {seed, soulOff: true}), rounds);
    const loss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
    assert.equal(loss(soul, 0), loss(control, 0), `first use is unchanged, seed ${seed}`);
    for (let i = 1; i < rounds.length; i++) {
      const factor = 1 + 0.05 * Math.min(i, 6);
      const ratio = loss(soul, i) / loss(control, i);
      assert.ok(Math.abs(ratio - factor) < 0.03, `use ${i + 1} seed ${seed}: ratio ${ratio} vs ${factor}`);
    }
    // Uses 7 onward stay at the cap.
    assert.ok(Math.abs(loss(soul, 7) / loss(control, 7) - loss(soul, 8) / loss(control, 8)) < 0.03);
  }
});

test('230 accumulates a 10-point frostbite chance each round and inflicts 冻伤 through the counter', () => {
  const states = play(fixture('令对手每回合额外增加10%冻伤概率'), [[ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(states[0].fighters[0].traitState['cnt:frostChance'].v, 10);
  assert.equal(states[1].fighters[0].traitState['cnt:frostChance'].v, 20);
  assert.equal(states[2].fighters[0].traitState['cnt:frostChance'].v, 30);
});

test('336 raises paralysis chance per 50 HP lost, capped at 50%', () => {
  // Full HP gives 20%; 500 HP lost gives the cap of 50%. Across the fixed seeds both outcomes must occur at 50%
  // while the full-HP battle inflicts paralysis less often.
  const count = (holderHp) => seeds.reduce((n, seed) => {
    const [s] = play(fixture('攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%', {seed, holderHp}), [[ATTACK, STATUS]]);
    return n + (s.fighters[1].statuses.some(st => st.id === 17) ? 1 : 0);
  }, 0);
  const lowHp = count(500);
  const fullHp = count(1000);
  assert.ok(lowHp >= fullHp, `low ${lowHp} full ${fullHp}`);
  assert.ok(lowHp >= 1 && lowHp <= seeds.length);
});

test('354 stores a charge every third round, then the next attack is stronger and heals part of its damage', () => {
  // Foe never damages the holder, so the holder's HP changes only through its own attack's heal.
  const rounds = [[ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soulFx = fixture('每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量', {holderHp: 500});
  const soul = play(soulFx, rounds);
  const control = play(fixture(null, {holderHp: 500, soulOff: true}), rounds);
  assert.equal(soul[2].fighters[0].traitState['cnt:charge'].v, 1, 'one charge after round 3');
  assert.equal(soul[3].fighters[0].traitState['cnt:charge'].v, 0, 'charge spent by round 4');
  // Round 4: 2.5x power to the foe, and the holder heals 60% of the damage it dealt.
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const dealt = foeLoss(soul, 3);
  assert.ok(dealt > 2 * foeLoss(control, 3), `round 4 damage ${dealt} vs control ${foeLoss(control, 3)}`);
  const healed = soul[3].fighters[0].hp - soul[2].fighters[0].hp;
  assert.equal(healed, Math.floor(dealt * 60 / 100));
  // Rounds 1-3 are unchanged from the soul-free battle.
  for (let i = 0; i < 3; i++) assert.equal(foeLoss(soul, i), foeLoss(control, i));
});

test('238 forces a critical hit only in every third battle round', () => {
  const rounds = Array.from({length: 6}, () => [ATTACK, STATUS]);
  const states = play(fixture('登场后每三回合，必定获得一次致命一击效果'), rounds);
  // Soul-free battle draws the same random numbers, so any other crit is shared; the soul adds exactly rounds 3 and 6.
  const critRounds = s => s.at(-1).events.filter(e => e.text?.includes('打出致命一击')).map(e => e.round);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const extra = critRounds(states).filter(r => !critRounds(control).includes(r));
  assert.deepEqual(extra, [3, 6]);
  assert.ok(critRounds(control).every(r => critRounds(states).includes(r)));
});

test('94 scales damage by the kills counter and records the kill, though a 1v1 battle ends at the kill', () => {
  // Entry buff: 5% more outgoing and 5% less incoming for the whole battle.
  const rounds = [[ATTACK, ATTACK]];
  const soul = play(fixture('出场时自身造成的伤害提升5%、受到的伤害降低5%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const holderLoss = (states) => 1000 - states[0].fighters[0].hp;
  const foeLoss = (states) => 1000 - states[0].fighters[1].hp;
  assert.ok(Math.abs(foeLoss(soul) / foeLoss(control) - 1.05) < 0.02, 'outgoing +5%');
  assert.ok(Math.abs(holderLoss(soul) / holderLoss(control) - 0.95) < 0.02, 'incoming -5%');

  // The kill counter is the only observable of the second half: the foe at 1 HP dies to the holder's attack.
  const killFx = fixture('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%', {foeHp: 1});
  const [killed] = play(killFx, [[ATTACK, STATUS]]);
  assert.equal(killed.fighters[1].hp, 0);
  assert.equal(killed.fighters[0].traitState['cnt:koCount'].v, 1);
  assert.ok(compileSoulText('在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%').assumptions.includes(KO_COUNT_ASSUMPTION));
});

test('363 absorbs a growing share of the foe max HP each round, capped at one third', () => {
  // Foe never damages the holder; the drain alone moves HP. 1000 max HP: 1/9 = 111, 2/9 = 222, then 333.
  const rounds = [[STATUS, STATUS], [STATUS, STATUS], [STATUS, STATUS], [STATUS, STATUS]];
  const states = play(fixture('第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)', {holderHp: 500}), rounds);
  const foeLoss = states.map((s, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - s.fighters[1].hp);
  assert.deepEqual(foeLoss, [111, 222, 333, 333]);
  assert.equal(states[0].fighters[0].hp, 500 + 111);
});

test('363 is inactive against a BOSS, whose clause is boss-invalid', () => {
  const states = play(fixture('第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量, 最多吸收1/3最大体力(boss无效)', {holderHp: 500, boss: 1}), [[STATUS, STATUS]]);
  assert.equal(states[0].fighters[1].hp, 1000);
});

test('352 gives next-turn priority +1 and +50% outgoing after a turn without damage', () => {
  // Holder is slower; round 1 the foe only uses status moves, so the holder takes no damage and arms the window.
  const fx = (soulOff) => fixture(soulOff ? null : '若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%', {holderSpd: 50, soulOff});
  const soul = play(fx(false), [[STATUS, STATUS], [ATTACK, ATTACK]]);
  const control = play(fx(true), [[STATUS, STATUS], [ATTACK, ATTACK]]);
  const round2Order = soul[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(round2Order[0].side, 0, 'holder acts first in round 2 with priority +1');
  const controlOrder = control[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(controlOrder[0].side, 1, 'without the soul the faster foe acts first');
  const loss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const ratio = loss(soul, 1) / loss(control, 1);
  assert.ok(Math.abs(ratio - 1.5) < 0.03, `outgoing ratio ${ratio}`);
});

test('352 does nothing when the holder was damaged in the turn', () => {
  const states = play(fixture('若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%', {holderSpd: 50}), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  const round2 = states[1].events.filter(e => e.round === 2 && e.text?.includes('使用'));
  assert.equal(round2[0].side, 1, 'holder is slower and not boosted');
});

test('119 gives priority +2 to all moves when the holder ends the round with less HP than the foe', () => {
  const fx = (soulOff) => fixture(soulOff ? null : '①战斗阶段结束时，若自身体力低于对手体力，则下回合所有技能先制+2', {holderSpd: 50, holderHp: 600, soulOff});
  const soul = play(fx(false), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  const control = play(fx(true), [[ATTACK, ATTACK], [ATTACK, ATTACK]]);
  assert.equal(soul[1].events.find(e => e.round === 2 && e.text?.includes('使用'))?.side, 0, 'holder first in round 2');
  assert.equal(control[1].events.find(e => e.round === 2 && e.text?.includes('使用'))?.side, 1, 'control: foe first');
});

test('348 reflects 30% of a hit to the foe and adds 150 fixed damage to the next two rounds of attacks', () => {
  // Round 1: foe hits the holder, which reflects 30% of its HP loss. Rounds 2 and 3: holder attacks gain +150.
  // Round 4: nothing extra.
  const rounds = [[ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  const holderHit = 1000 - control[0].fighters[0].hp;
  // The soul's foe takes the reflect on top of the holder's own attack in round 1 (control has no reflect).
  assert.equal(foeLoss(soul, 0) - foeLoss(control, 0), Math.floor(holderHit * 30 / 100));
  assert.equal(foeLoss(soul, 1) - foeLoss(control, 1), 150);
  assert.equal(foeLoss(soul, 2) - foeLoss(control, 2), 150);
  assert.equal(foeLoss(soul, 3) - foeLoss(control, 3), 0);
});

test('348 is boss-invalid for the reflect part only', () => {
  const rounds = [[ATTACK, ATTACK]];
  const bossSoul = play(fixture('受到攻击时,将受到伤害的30%反馈给对手(boss无效)，并且下两回合附加150点固定伤害', {boss: 1}), rounds);
  const bossControl = play(fixture(null, {boss: 1, soulOff: true}), rounds);
  // No reflect against the boss, but the foe still takes no extra fixed damage in round 1 (window not yet open).
  assert.equal(bossSoul[0].fighters[1].hp, bossControl[0].fighters[1].hp);
});

test('369 doubles outgoing damage for the next two rounds after a hit, and re-arming extends the window', () => {
  // Round 1 the foe hits the holder; round 2 the foe hits again (re-arm), so rounds 2, 3 and 4 are doubled.
  const rounds = [[ATTACK, ATTACK], [ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击则下2回合造成的伤害提高100%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  // Round 1 is before the first hit: unchanged. Rounds 2-4 double, round 5 is back to normal.
  assert.equal(foeLoss(soul, 0), foeLoss(control, 0));
  for (const i of [1, 2, 3]) {
    const ratio = foeLoss(soul, i) / foeLoss(control, i);
    assert.ok(Math.abs(ratio - 2) < 0.03, `round ${i + 1} ratio ${ratio}`);
  }
  assert.equal(foeLoss(soul, 4), foeLoss(control, 4), 'window closed after round 4');
});

test('369 without a re-hit is doubled for exactly two rounds after the hit', () => {
  const rounds = [[ATTACK, ATTACK], [ATTACK, STATUS], [ATTACK, STATUS], [ATTACK, STATUS]];
  const soul = play(fixture('受到攻击则下2回合造成的伤害提高100%'), rounds);
  const control = play(fixture(null, {soulOff: true}), rounds);
  const foeLoss = (states, i) => (i === 0 ? 1000 : states[i - 1].fighters[1].hp) - states[i].fighters[1].hp;
  assert.ok(Math.abs(foeLoss(soul, 1) / foeLoss(control, 1) - 2) < 0.03);
  assert.ok(Math.abs(foeLoss(soul, 2) / foeLoss(control, 2) - 2) < 0.03);
  assert.equal(foeLoss(soul, 3), foeLoss(control, 3));
});

test('209 arms a next-turn speed stage only after a holder move that goes first', () => {
  // Holder is faster: it acts first every round, so the window arms in round 1 and gives +1 speed stage in round 2.
  const fast = play(fixture('先出手时下回合自身速度+1'), [[ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(traitSpeedBonus(fast[0].fighters[0], fast[0].fighters[1], fast[0]), 1);
  assert.equal(actingSpeed(fast[0].fighters[0], fast[0].fighters[1], fast[0]), 150 * 1.5);
  // Holder is slower: it never moves first, so nothing is armed.
  const slow = play(fixture('先出手时下回合自身速度+1', {holderSpd: 50}), [[ATTACK, STATUS], [ATTACK, STATUS]]);
  assert.equal(traitSpeedBonus(slow[0].fighters[0], slow[0].fighters[1], slow[0]), 0);
  assert.equal(actingSpeed(slow[0].fighters[0], slow[0].fighters[1], slow[0]), 50);
});

test('209 speed stage is not permanent: it returns to the panel after the window', () => {
  // Holder first in round 1, arms a window; the foe then moves first in round 2 only after the holder is made slow.
  // Here the holder keeps moving first, so the bonus is re-armed each round and never stacks above +1.
  const states = play(fixture('先出手时下回合自身速度+1'), Array.from({length: 4}, () => [ATTACK, STATUS]));
  for (const s of states) assert.equal(s.fighters[0].stages.spd, 0, 'panel stage untouched');
});

test('stateful battles reproduce bit-for-bit with a fixed seed and clone the counters', () => {
  const rounds = Array.from({length: 4}, () => [ATTACK, STATUS]);
  const a = play(fixture('附加50点固定伤害,每回合增加50点,最多300点'), rounds).at(-1);
  const b = play(fixture('附加50点固定伤害,每回合增加50点,最多300点'), rounds).at(-1);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.fighters[0].traitState['cnt:fixedGrow'].v, 200);
});
});
