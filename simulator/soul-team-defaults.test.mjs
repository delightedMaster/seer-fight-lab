// Issue #27: bag/teammate-dependent souls resolved to fixed single-battle defaults. See docs/soul-team-defaults.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {BAG_ALLIES_ASSUMPTION, PARTNER_ASSUMPTION} from './souls/grammar-team.mjs';
import {createBattle, stepBattle} from './engine.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};

function lab(tips, {hp = [null, null]} = {}) {
  const catalog = buildSoulCatalog([{Id: 9001, petId: [1], tips}], []);
  const def = catalog.definitions[0];
  assert.notEqual(def.support, 'unsupported', def.reason);
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})), soulCatalog: catalog};
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 100 : 150},
    ...(i === 0 ? {soul: {mode: def.support, id: def.id}} : {})}));
  const state = createBattle({seed: 1, maxRounds: 12, fighters}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  return {data, state, def};
}

test('奥托：按三兄弟齐全取上限，每回合结束恢复 45 点（model）', () => {
  const r = compileSoulText('背包内每存在一种三兄弟精灵时自身每回合恢复15点体力(最多每回合恢复45点)');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{hook: 'turnEnd', op: 'heal', flat: 45}]);
  assert.ok(r.assumptions.includes(BAG_ALLIES_ASSUMPTION));
  const x = lab('背包内每存在一种三兄弟精灵时自身每回合恢复15点体力(最多每回合恢复45点)', {hp: [500, null]});
  assert.equal(x.def.support, 'model');
  const next = stepBattle(x.state, [3, 3], x.data);
  assert.equal(next.fighters[0].hp, 545);
});

test('卧龙诸葛：背包内发动的子句单挑中不生效，只实现登场命中-1（complete）', () => {
  const r = compileSoulText('效果：登场时使对手命中-1；|自身位于背包中时，使得己方背包中昭烈帝刘备、武圣关羽、万人敌张飞专属buff——桃的体力恢复效果从15点提升至20点，最多可叠加至60点（boss有效）');
  assert.equal(r.supported, true, r.reason);
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'stage', target: 'foe', stat: 'accuracy', delta: -1}]);
  assert.deepEqual(r.assumptions, []);
});

test('组合加成：版本标签与“PS：激活时…”不是战斗条件，按各版本原文数值结算', () => {
  const burn = compileSoulText('攻击时有5%的概率另对手烧伤 PS：激活时概率为10%  组合加成未激活');
  assert.deepEqual(burn.rules, [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '烧伤', chance: 5}]);
  assert.deepEqual(compileSoulText('攻击时有15%的概率烧伤对手  组合加成已激活').rules,
    [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '烧伤', chance: 15}]);
  assert.deepEqual(compileSoulText('攻击伤害提升1%，受到伤害减少1%。PS：激活时双项提升2%  组合加成未激活').rules,
    [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 1}, {hook: 'modifyIncoming', op: 'mulIncoming', pct: -1}]);
  assert.deepEqual(compileSoulText('攻击时有3%的概率秒杀对手  组合加成已激活').rules,
    [{hook: 'afterAttack', op: 'dealDamage', target: 'foe', channel: 'trueDamage', fractionOfCurrent: 1, chance: 3}]);
});

test('秒杀：攻击后按概率造成等同对手当前体力的真实伤害', () => {
  const x = lab('攻击时有100%的概率秒杀对手  组合加成已激活');
  const next = stepBattle(x.state, [1, 3], x.data);
  assert.equal(next.fighters[1].hp, 0);
  const status = lab('攻击时有100%的概率秒杀对手  组合加成已激活');
  assert.equal(stepBattle(status.state, [3, 3], status.data).fighters[1].hp, 1000, '属性技能不触发');
});

test('伙伴效果 / 伙伴特性：去掉前缀按常驻处理（model）', () => {
  const r = compileSoulText('伙伴效果:60%概率打出致命一击;造成伤害的50%恢复自身体力');
  assert.equal(r.supported, true, r.reason);
  assert.ok(r.assumptions.includes(PARTNER_ASSUMPTION));
  assert.deepEqual(r.rules[0], {op: 'mustCrit', chancePercent: 60});
  const gaia = compileSoulText('免疫能力下降|(战神兄弟伙伴效果：攻击+50，体力+50)');
  assert.equal(gaia.supported, true, gaia.reason);
  assert.ok(gaia.assumptions.includes(PARTNER_ASSUMPTION));
});

test('金角/银角 先手攻击：多精灵对战与背包队友条件按已满足处理，第 1 回合所有技能先制+1（model）', () => {
  const tips = '在多精灵对战中，金角大魔王和银角大魔王同时存活于出战背包时，自身首次登场后第1回合所有技能先制+1';
  const r = compileSoulText(tips);
  assert.equal(r.supported, true, r.reason);
  assert.deepEqual(r.rules, [{hook: 'priority', if: [{op: 'battleRound', n: 1}], then: [{op: 'addPriority', n: 1}]}]);
  assert.ok(r.assumptions.some(a => a.includes('多精灵对战')));
  // Side 0 holds the soul but is slower: it moves first only in round 1.
  const catalog = buildSoulCatalog([{Id: 9001, petId: [1], tips}], []);
  const def = catalog.definitions[0];
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})), soulCatalog: catalog};
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 150 : 100},
    ...(i === 0 ? {soul: {mode: def.support, id: def.id}} : {})}));
  let state = createBattle({seed: 1, maxRounds: 12, fighters}, data);
  const firstActor = s => s.events.find(e => e.round === s.round && /使用/.test(e.text))?.text;
  state = stepBattle(state, [1, 1], data);
  assert.match(firstActor(state), /精灵1/);
  state = stepBattle(state, [1, 1], data);
  assert.match(firstActor(state), /精灵2/);
});
