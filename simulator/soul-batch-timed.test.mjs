import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {traitBlocks} from './traits/index.mjs';
import {UNTYPED_DAMAGE_ASSUMPTION} from './souls/grammar-timed.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';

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
  assert.equal(first.rules[0].hook, 'afterSkill');
  assert.deepEqual(first.rules[0].if, [{op: 'movedFirst', value: true}]);
  assert.equal(first.assumptions.length, 1);
  assert.equal(rulesOf('后出手恢复200HP体力').rules[0].hook, 'afterSkill');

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
    '每回合特攻+1、速度+1，每回合附加150点固定伤害(boss无效)', // comma-joined per-turn clauses
    '每回合特攻+1；下回合附加150点固定伤害',         // next-turn gate
    '每回合恢复150HP；伙伴效果：每回合双防+2',        // partner effect
    '对手处于烧伤状态时附加100点固定伤害',            // fixed damage with no timing
    '每次攻击20%概率附加20点固定伤害',               // chance on fixed damage
    '满体力时对手防御-1',                           // stage without a timing word
    '攻击时若造成伤害大于300则恢复150HP',            // damage-threshold condition
    '若打出致命一击，则造成伤害值的30%恢复自身体力',   // crit condition
    '后出手时恢复150点体力，先出手时所有攻击附加100点固定伤害', // all-attacks scope
    '每次使用攻击技能有50%概率消除对手回合类效果',    // chance on clear
    '出战时，首回合免疫所有异常状态',                // first-turn scope
    '先出手时免疫异常状态',                          // passive immunity with a foreign timing
    '每回合恢复1/10最大体力，免疫异常状态',            // malformed mixture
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
