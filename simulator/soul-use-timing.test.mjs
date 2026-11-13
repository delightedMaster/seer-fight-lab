// #34「使用」包括 miss: soul clauses worded 使用技能 / 使用攻击技能 / 所有技能 (and 每回合若自身后出手 PP drain) resolve on
// the holder's beforeSkill node — after PP is paid, before the hit check — so a miss or a skill voided by the foe's soul
// still triggers them. Hit-dependent clauses stay after the hit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
function battle({soul, foeSoul = null, miss = false, spd = [150, 100], side = null}) {
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 80 : 0, Type: 1, MaxPP: 40,
    Accuracy: ID === 1 && miss ? 0 : 100, MustHit: 0, Priority: 0, CritRate: 0,
    SideEffect: ID === 1 && side ? side.ids : [], SideEffectArg: ID === 1 && side ? side.args : []}));
  const rows = [{Id: 9001, petId: [1], tips: soul}, ...(foeSoul ? [{Id: 9002, petId: [2], tips: foeSoul}] : [])];
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: buildSoulCatalog(rows, [])};
  const mode = t => (compileSoulText(t).assumptions?.length ? 'model' : 'complete');
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(i === 0 ? {soul: {mode: mode(soul), id: 'effectIcon:9001'}} : foeSoul ? {soul: {mode: mode(foeSoul), id: 'effectIcon:9002'}} : {})}));
  return {state: createBattle({seed: 3, fighters}, data), data};
}
const statusOf = f => (f.statuses ?? []).map(s => s.id);

test('使用攻击技能时 100% status: applied even when the attack misses; not on a status move', () => {
  const soul = '使用攻击技能时有100%概率使对手冻伤';
  assert.equal(compileSoulText(soul).rules[0].hook, 'beforeSkill');
  const {state, data} = battle({soul, miss: true});
  const next = stepBattle(state, [1, 3], data);
  assert.ok(next.events.some(e => e.text === '未命中'));
  assert.ok(statusOf(next.fighters[1]).length > 0, 'frozen on a miss');
  const status = battle({soul});
  assert.equal(statusOf(stepBattle(status.state, [3, 3], status.data).fighters[1]).length, 0, 'status move is not an attack');
});

test('所有技能 / 使用技能时: a status move and a missed attack both trigger', () => {
  const stage = battle({soul: '使用技能时，100%概率使自身速度提升1个等级', miss: true});
  const s1 = stepBattle(stage.state, [1, 3], stage.data);
  assert.equal(s1.fighters[0].stages.spd, 1);
  assert.equal(stepBattle(s1, [3, 3], stage.data).fighters[0].stages.spd, 2);
});

test('a skill voided by the foe soul still triggers the holder\'s 使用 clause', () => {
  // Foe soul: round 1 voids every skill of the holder (engine grammar, beforeFoeSkill + roundIs 1).
  const foeSoul = '首次登场，对手当回合技能失效';
  assert.match(JSON.stringify(compileSoulText(foeSoul).rules), /negateFoeSkill/);
  const {state, data} = battle({soul: '使用攻击技能时有100%概率使对手冻伤', foeSoul});
  const next = stepBattle(state, [1, 3], data);
  assert.ok(next.events.some(e => e.text.includes('因对手魂印失效')));
  assert.ok(statusOf(next.fighters[1]).length > 0);
});

test('hit-dependent clauses stay after the hit', () => {
  assert.equal(compileSoulText('每次造成伤害高于200,则有50%概率使对手害怕').rules[0].hook, 'afterAttack');
  assert.equal(compileSoulText('每次攻击20%概率附加20点固定伤害').rules[0].hook, 'afterAttack');
});

test('每回合若自身后出手 PP drain resolves on use (beforeSkill) and only when moving second', () => {
  const soul = '每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2';
  assert.equal(compileSoulText(soul).rules[0].hook, 'beforeSkill');
  const slow = battle({soul, miss: true, spd: [50, 100]});
  const next = stepBattle(slow.state, [1, 3], slow.data);
  assert.ok(next.events.some(e => e.text === '未命中'));
  assert.ok(next.fighters[1].moves.every(m => m.pp <= 38), 'PP drained though the attack missed');
  const fast = battle({soul, spd: [150, 100]});
  assert.ok(stepBattle(fast.state, [1, 3], fast.data).fighters[1].moves.some(m => m.pp === 40));
});

test('skill side: a skill voided by the foe soul still resolves 4 (使用成功时); miss-only 1282 does not fire', () => {
  const foeSoul = '首次登场，对手当回合技能失效';
  const voided = battle({soul: '使用技能时，10%概率使自身速度提升1个等级', foeSoul, side: {ids: [4, 1282], args: [0, 100, 1, 100]}});
  const next = stepBattle(voided.state, [1, 3], voided.data);
  assert.ok(next.events.some(e => e.text.includes('因对手魂印失效')));
  assert.equal(next.fighters[0].stages.atk, 1, '4 resolves on a voided skill');
  assert.ok(next.fighters[0].hp > 0, '1282 (未命中则自身死亡) is miss-only');
});

// #34 时点词统一: 「自己出手时」 is every action by the holder (出手 = 成功使用技能), not 「先出手时」.
test('自己出手时 applies when the holder moves second too', () => {
  const soul = '自己出手时,若体力高于对手,则所有攻击技能威力翻倍';
  assert.doesNotMatch(JSON.stringify(compileSoulText(soul).rules), /movedFirst/);
  const slow = battle({soul, spd: [50, 100]});
  slow.state.fighters[1].hp = 900;
  // Control: same soul, condition false (holder HP below the foe's).
  const plain = battle({soul, spd: [50, 100]});
  plain.state.fighters[1].hp = 900; plain.state.fighters[0].hp = 800;
  const dealt = b => 900 - stepBattle(b.state, [1, 3], b.data).fighters[1].hp;
  assert.ok(dealt(slow) > dealt(plain) * 1.6, `${dealt(slow)} vs ${dealt(plain)}`);
});
