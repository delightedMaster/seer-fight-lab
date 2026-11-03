import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {EVOLVED_FORM_ASSUMPTION} from './souls/grammar-stat-bonus.mjs';
import {createBattle, stepBattle} from './engine.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const PET = 1001;

function definition(text) {
  return buildSoulCatalog([{Id: 9100, petId: [PET], tips: text}], []).definitions[0];
}

function setup(text, {mode = 'complete', stats = BASE} = {}) {
  const catalog = buildSoulCatalog([{Id: 9100, petId: [PET], tips: text}], []);
  const entry = catalog.definitions[0];
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID === 1 ? 1 : 4, Power: ID === 1 ? 40 : 0,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [PET, 2].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed: 7, fighters: [
    {monsterId: PET, stats, moveIds: [1, 2, 3, 4], soul: {mode, id: entry.id}},
    {monsterId: 2, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  return {data, initial, entry, state: createBattle(initial, data)};
}

test('parses a whole permanent panel bonus into literal parameters', () => {
  const r = compileSoulText('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['permanent-stat-bonus']);
  assert.deepEqual(r.rules, [{op: 'permanentStat', bonus: {hp: 15, atk: 10, def: 10, spDef: 10, spd: 10, spAtk: 10}}]);
  assert.deepEqual(compileSoulText('体力+40 防御+16 特防+16').rules[0].bonus, {hp: 40, def: 16, spDef: 16});
  assert.deepEqual(compileSoulText('特攻+10,体力+10').rules[0].bonus, {spAtk: 10, hp: 10});
  assert.deepEqual(compileSoulText('攻击+15，特防+5').rules[0].bonus, {atk: 15, spDef: 5});
});

test('six-stat shorthand, N点XX值 phrasing and the 常驻 header all compile to panel bonuses', () => {
  assert.deepEqual(compileSoulText('六项能力值全部+5').rules[0].bonus,
    {hp: 5, atk: 5, def: 5, spAtk: 5, spDef: 5, spd: 5});
  assert.deepEqual(compileSoulText('在战斗中增加自身60点速度值、60点体力值、40点攻击值').rules[0].bonus,
    {spd: 60, hp: 60, atk: 40});
  const header = compileSoulText('常驻效果：\n体力+40 防御+16 特防+16');
  assert.equal(header.supported, true);
  assert.deepEqual(header.rules[0].bonus, {hp: 40, def: 16, spDef: 16});
});

test('max HP cap bonuses are a separate family that raises only hp', () => {
  const r = compileSoulText('增加250点体力上限');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['max-hp-bonus']);
  assert.deepEqual(r.rules[0].bonus, {hp: 250});
  const named = compileSoulText('血狼一族（体力上限+50）');
  assert.deepEqual(named.families, ['max-hp-bonus']);
  assert.deepEqual(named.rules[0].bonus, {hp: 50});
});

test('species labels before 专属特性 are dropped, the numbers are not', () => {
  const r = compileSoulText('天府星守护者阿苏亚专属特性 攻击+10，防御+10');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules[0].bonus, {atk: 10, def: 10});
  assert.deepEqual(compileSoulText('法里德专属特性  防御+10 特防+10').rules[0].bonus, {def: 10, spDef: 10});
});

test('catalog marks plain panel bonuses complete and keeps the rule in the definition', () => {
  const entry = definition('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  assert.equal(entry.support, 'complete');
  assert.deepEqual(entry.families, ['permanent-stat-bonus']);
  assert.deepEqual(entry.assumptions, []);
  assert.equal(entry.rules[0].op, 'permanentStat');
});

test('an evolved-form bonus is model with the form in requirements and an explicit assumption', () => {
  const entry = definition('天府星守护者阿苏亚专属特性 进化 攻击+10 速度+10 防御+10 特防+10');
  assert.equal(entry.support, 'model');
  assert.deepEqual(entry.requirements, ['form.evolved']);
  assert.ok(entry.assumptions.includes(EVOLVED_FORM_ASSUMPTION));
  assert.equal(entry.rules[0].form, 'evolved');
});

test('timed, conditional, partner, combination and mixed clauses stay unsupported', () => {
  for (const text of [
    '造成的伤害增加5%,速度+25',                              // outgoing-damage clause has no grammar here
    '体力+20、防御+10、特防+10、速度+10、特攻+10,每当中秋节和每个月的22日，它将爆发出惊人的力量！',
    '创世六神兵合体特效，六项能力值全部+5',                   // combination (合体) effect
    '速度+10；造成的伤害增加5%',                               // a family outside this batch in the same soul
    '登场时体力+10',                                          // timed panel change is not a passive bonus
    '速度+10（boss无效）',                                    // a boss exclusion cannot be honored on a passive bonus
    '攻击+10，队友速度+10',                                    // teammate scope
    '攻击+10，攻击+5',                                        // duplicate stat
    '速度-10',                                               // debuff is not a bonus here
    '体力+0',
    '在战斗中增加自身60点速度值；战斗阶段结束时，附加自身当前速度能力值提升段数*100的固定伤害（boss无效）',
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
    assert.equal(definition(text).support, 'unsupported', text);
  }
});

test('boss-effective annotation is unconditional, boss-ineffective is not supported', () => {
  assert.deepEqual(compileSoulText('速度+10（boss有效）').rules[0].bonus, {spd: 10});
  assert.deepEqual(compileSoulText('速度+10（boss有效）').rules[0].if, undefined);
});

test('the panel is raised and the starting HP follows the raised max HP', () => {
  const {state} = setup('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  const f = state.fighters[0];
  assert.deepEqual(f.stats, {hp: 1015, atk: 110, def: 110, spAtk: 110, spDef: 110, spd: 110});
  assert.equal(f.maxHp, 1015);
  assert.equal(f.hp, 1015);
  assert.equal(state.fighters[1].maxHp, 1000);
});

test('max HP cap bonus raises max HP and current HP together', () => {
  const {state} = setup('增加250点体力上限');
  assert.equal(state.fighters[0].maxHp, 1250);
  assert.equal(state.fighters[0].hp, 1250);
  assert.equal(state.fighters[0].stats.atk, 100);
});

test('the raised attack changes real damage, not only the displayed panel', () => {
  const soul = setup('攻击+100', {mode: 'complete'});
  const off = structuredClone(soul.initial);
  off.fighters[0].soul = {mode: 'off'};
  const plainFoe = stepBattle(createBattle(off, soul.data), [1, 1], soul.data).fighters[1].hp;
  const boostedFoe = stepBattle(soul.state, [1, 1], soul.data).fighters[1].hp;
  assert.ok(boostedFoe < plainFoe, 'a +100 attack bonus must deal more damage than no bonus');
});

test('a model entry is only accepted when model mode is selected and reports the form limitation', () => {
  const text = '天府星守护者阿苏亚专属特性 进化 攻击+10 速度+10 防御+10 特防+10';
  assert.throws(() => setup(text, {mode: 'complete'}), /显式选择 model/);
  const {state} = setup(text, {mode: 'model'});
  assert.equal(state.fighters[0].stats.atk, 110);
  assert.ok(state.limitations.some(l => l.kind === 'soul-input' && l.warnings.some(w => w.includes('进化形态'))));
});
