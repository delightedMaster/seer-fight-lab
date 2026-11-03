import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {WINDOW_CONVENTION} from './souls/grammar-windows.mjs';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';

// One soul per source row. The description texts are the short effectIcon texts of the batch-four rows.
function fixture(tips, {boss = 0, spdA = 150, spdB = 50, seed = 7, hp = 1000, foeHp = 1000} = {}) {
  const catalog = buildSoulCatalog([{Id: 9001, petId: [901], tips}], []);
  const def = catalog.definitions[0];
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [901, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed, boss, fighters: [
    {monsterId: 901, stats: {...stats, spd: spdA}, moveIds: [1, 2, 3, 4], soul: {mode: def.support, id: def.id}},
    {monsterId: 1, stats: {...stats, spd: spdB}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = hp;
  state.fighters[1].hp = foeHp;
  return {data, initial, state, def, catalog};
}
const roundEvents = (state, round, needle) => state.events.filter(e => e.round === round && e.text.includes(needle));
const pinkEvents = (state, round) => roundEvents(state, round, '受到特性造成的');

test('batch-four grammar is closed: window words are accepted only with a supported body', () => {
  assert.match(WINDOW_CONVENTION, /第 1 回合/);
  const supported = [
    ['开场两回合内所有直接攻击都会使对手防御-1', 'attack-rider', 'entry-window'],
    ['开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'attack-rider'],
    ['首次登场3回合内所有直接攻击附加50点固定伤害', 'attack-rider'],
    ['登场3回合内受到攻击则对手能力增强效果消失', 'hit-trigger'],
    ['登场2回合内不会陷入能力下降状态', 'stage-immunity'],
    ['登场3回合内所有攻击造成伤害30%将恢复体力', 'attack-damage-heal'],
    ['首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）；每次受到伤害时双防+1', 'status-reflect-window'],
    ['首次出战时可以抵挡两次攻击伤害（boss无效）', 'hit-guard-count'],
  ];
  for (const [text] of supported) assert.equal(compileSoulText(text).supported, true, text);
  // Any unmatched clause keeps the whole description unsupported, even if another clause matches.
  for (const text of ['开场两回合内所有直接攻击都会使对手防御-1；未知奖励', '开场两回合内所有直接攻击都会使对手防御-1；所有攻击伤害提升5%',
    '登场两回合内使对手属性技能无效', '首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。',
    '首回合受到伤害减半，2回合内任何攻击技能都将附带100点固定伤害', '先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力',
    '开场两回合内所有直接攻击都会使对手防御-1 组合加成已激活', '首次登场前2回合受到致命伤害残留1点HP'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('gate narrowing keeps the still-unsupported markers blocked', () => {
  for (const text of ['攻击时有2%的概率秒杀对手组合加成已激活', '首次登场时复活一次', '重生之翼复活背包队友',
    '神耀能量层数越多获得越多效果', '替换为其他效果', '下回合所有技能先制+2', '当回合若自身处于烧伤状态，则自身造成的伤害提升50%',
    '回合结束时恢复250点体力；累计层数+1', '未触发时恢复100点体力'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('entry window parses to an onEntry duration of N rounds, counted from the entry round', () => {
  const r = compileSoulText('开场两回合内所有直接攻击都会使对手防御-1');
  assert.equal(r.supported, true);
  assert.equal(r.rules.length, 1);
  assert.deepEqual(r.rules[0], {hook: 'onEntry', duration: 'nTurns', n: 2, actions: [
    {hook: 'afterAttack', op: 'stage', target: 'foe', stat: 'def', delta: -1}]});
  assert.equal(compileSoulText('首次登场3回合内所有直接攻击附加50点固定伤害').rules[0].n, 3);
  assert.equal(compileSoulText('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）').rules[0].args[0], 2);
  assert.equal(compileSoulText('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）').rules[0].effectId, 191);
});

test('direct-attack riders need a window and carry the per-move assumption; only complete windows stay complete', () => {
  const rider = compileSoulText('开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤');
  assert.equal(rider.assumptions.length, 1);
  assert.match(rider.assumptions[0], /多段攻击按整招计一次/);
  assert.deepEqual(rider.rules[0].actions[0], {hook: 'afterAttack', op: 'inflict', target: 'foe', status: '冻伤', chance: 30});
  assert.equal(compileSoulText('所有直接攻击都会使对手防御-1').supported, false, 'a rider without a window is not permanent');
  assert.equal(compileSoulText('登场2回合内不会陷入能力下降状态').assumptions.length, 0);
  assert.equal(compileSoulText('登场3回合内受到攻击则对手能力增强效果消失').assumptions.length, 0);
  assert.equal(compileSoulText('每次受到伤害时双防+1').assumptions.length, 1);
  assert.equal(compileSoulText('首次出战时可以抵挡两次攻击伤害').assumptions.length, 1);
});

test('the window counts the entry round as round 1: rounds 1 and 2 apply, round 3 does not', () => {
  const {data, state} = fixture('开场两回合内所有直接攻击都会使对手防御-1', {spdA: 150, spdB: 50});
  let s = stepBattle(state, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -1, 'round 1 is inside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'round 2 is still inside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'round 3 is outside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'later rounds stay outside');
});

test('a three-round window applies a fixed-damage rider in rounds 1 to 3 only', () => {
  const {data, state} = fixture('首次登场3回合内所有直接攻击附加50点固定伤害');
  let s = state;
  for (let round = 1; round <= 4; round++) s = stepBattle(s, [1, 3], data);
  for (const round of [1, 2, 3]) assert.equal(pinkEvents(s, round).length, 1, `round ${round} in window`);
  assert.equal(pinkEvents(s, 4).length, 0, 'round 4 is outside the window');
  assert.ok(pinkEvents(s, 1)[0].text.includes('50 点'));
});

test('a window grants immunity to stat drops only while it is open', () => {
  const {data, state} = fixture('登场2回合内不会陷入能力下降状态');
  // The foe's damaging move 2 applies effect 5 (stat 1 = def) to its target, the soul holder, at 100%.
  data.moves[1] = {...data.moves[1], SideEffect: [5], SideEffectArg: [1, 100, -1]};
  let s = state;
  for (const round of [1, 2]) {
    s = stepBattle(s, [3, 2], data);
    assert.equal(s.fighters[0].stages.def, 0, `round ${round} blocks the drop`);
  }
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[0].stages.def, -1, 'round 3 is outside the window');
});

test('a hit trigger clears the foe stat rise on being attacked only inside the window', () => {
  const {data, state} = fixture('登场2回合内受到攻击则对手能力增强效果消失');
  let s = state;
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 0, 'round 1: being hit clears the foe atk rise');
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 0, 'round 2: still inside the window');
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 2, 'round 3 is outside the window');
});

test('window lifesteal recovers 30% of each landed attack for two rounds only', () => {
  const {data, state} = fixture('登场2回合内所有攻击造成伤害30%将恢复体力', {hp: 500});
  let s = state;
  for (const round of [1, 2, 3]) {
    const mine = s.fighters[0].hp, before = s.fighters[1].hp;
    s = stepBattle(s, [1, 3], data);
    const dealt = before - s.fighters[1].hp;
    assert.ok(dealt > 0, `round ${round} lands`);
    const expected = round <= 2 ? Math.min(1000, mine + Math.floor(dealt * 0.3)) : mine;
    assert.equal(s.fighters[0].hp, expected, `round ${round} heal`);
  }
});

test('status reflect from the entry window bounces foe statuses for two rounds, then expires', () => {
  const {data, state} = fixture('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）');
  data.moves[3] = {...data.moves[3], SideEffect: [11], SideEffectArg: [100]};
  let s = state;
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), false, 'round 1 reflected to the foe');
  assert.equal(s.fighters[1].statuses.some(x => x.id === 1), true, 'round 1 status lands on the foe');
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), false, 'round 2 still reflected');
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), true, 'round 3 is outside the window and the status lands');
});

test('hit guard counts only damaging hits and is boss-gated by its predicate', () => {
  const {data, state} = fixture('首次出战时可以抵挡两次攻击伤害（boss无效）');
  let s = state;
  const hp = [];
  for (let round = 1; round <= 3; round++) {
    s = stepBattle(s, [3, 1], data);
    hp.push(s.fighters[0].hp);
  }
  assert.equal(hp[0], 1000, 'first hit blocked');
  assert.equal(hp[1], 1000, 'second hit blocked');
  assert.ok(hp[2] < 1000, 'third hit lands');
  const boss = fixture('首次出战时可以抵挡两次攻击伤害（boss无效）', {boss: 1});
  const bossHit = stepBattle(boss.state, [3, 1], boss.data);
  assert.ok(bossHit.fighters[0].hp < 1000, 'boss ignores the guard');
});

test('batch-four windows reproduce identically through the soul catalog clone and replay path', () => {
  const {data, initial, state} = fixture('开场两回合内所有直接攻击都会使对手防御-1');
  const next = stepBattle(state, [1, 3], data);
  assert.deepEqual(cloneBattleState(state), structuredClone(state));
  const record = makeBattleRecord(initial, [[1, 3]], next, data);
  assert.ok(record.soulCatalog.definitions[0].rules);
  assert.equal(replayBattleRecord(record, data).fighters[1].stages.def, -1);
});

test('real-source rows: support decisions for the batch-four window entries', () => {
  // [monster id, effectIcon id, short description, expected support]
  const rows = [
    [2452, 11, '开场两回合内所有直接攻击都会使对手防御-1', 'model'],
    [2453, 12, '开场两回合内所有直接攻击都会使对手防御-1', 'model'],
    [2458, 14, '开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'model'],
    [2459, 15, '开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'model'],
    [2499, 30, '登场3回合内受到攻击则对手能力增强效果消失', 'complete'],
    [2509, 31, '登场3回合内所有攻击造成伤害30%将恢复体力', 'model'],
    [2521, 36, '登场2回合内不会陷入能力下降状态', 'complete'],
    [2476, 50, '登场2回合内不会陷入能力下降状态', 'complete'],
    [2422, 51, '首次登场3回合内所有直接攻击附加50点固定伤害', 'model'],
    [2800, 164, '首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）；每次受到伤害时双防+1', 'model'],
    [2868, 200, '首次出战时可以抵挡两次攻击伤害（boss无效）', 'model'],
  ];
  const catalog = buildSoulCatalog(rows.map(([monsterId, icon, tips]) => ({Id: icon, petId: [monsterId], tips})), []);
  rows.forEach(([monsterId, icon, tips, support]) => {
    const def = catalog.definitions.find(d => d.monsterId === monsterId && d.effectIconId === icon);
    assert.equal(def.support, support, tips);
  });
  assert.equal(catalog.definitions.filter(d => d.support !== 'unsupported').length, rows.length);
});

test('rows outside batch four stay unsupported, including the out-of-scope bodies of batch-four mechanisms', () => {
  for (const text of ['首回合受到伤害减半，2回合内任何攻击技能都将附带100点固定伤害',
    '首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', '上场后2回合内使对手属性技能无效 （只触发一次 ）',
    '登场3回合内无视对手的防御和特防能力提升状态', '首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态',
    '当回合若自身处于烧伤状态，则自身造成的伤害提升50%', '先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力',
    '攻击时有1%的概率秒杀对手组合加成未激活', '若对手处于能力提升状态受到伤害减少70%;首次上场两回合免疫异常状态'])
    assert.equal(compileSoulText(text).supported, false, text);
});
