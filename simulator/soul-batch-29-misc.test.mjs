// Batch 29 step 5: misc closed forms (grammar-misc.mjs), the comma-joined clause fallback, and the small primitives and
// predicates they need (stage chance, scaled fixed damage, missing-HP scaling, HP-set, random status, damage thresholds).
// See docs/soul-batch-29-misc.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {validateTraits, emit} from './traits/index.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Attacks never miss (accuracy 100, no MustHit); a miss in these tests always comes from a soul.
function makeData(catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 0,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}

// side 0 is faster. `souls[0]` is compiled through the real catalog; the mode follows the compiled assumptions.
function battle({soul = null, spd = [150, 100], hp = [null, null], stages = [{}, {}], seed = 1} = {}) {
  const rows = soul ? [{Id: 9001, petId: [1], tips: soul}] : [];
  const catalog = buildSoulCatalog(rows, []);
  const data = makeData(catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(i === 0 && soul ? {soul: {mode: soulMode(soul), id: 'effectIcon:9001'}} : {}),
  }));
  const state = createBattle({seed, maxRounds: 12, fighters}, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  return {data, state};
}
const soulMode = text => (compileSoulText(text).assumptions?.length ? 'model' : 'complete');
const texts = state => state.events.map(e => e.text);
const has = (state, part) => texts(state).some(t => t.includes(part));

// Closed-form parse tests: each new writing must compile to the family it was written for, at the right support level.
const PARSE = [
  ['使用所有技能都有10%的概率使对手冻伤', 'skill-status-inflict', 'model'],
  ['使用所有技能都有10%的概率使对手中毒', 'skill-status-inflict', 'model'],
  ['使用所有技能都有10%的概率使对手烧伤', 'skill-status-inflict', 'model'],
  ['每次使用技能都有30%令对手麻痹（boss无效）', 'skill-status-inflict', 'model'],
  ['10%令对手害怕', 'attack-status', 'model'],
  ['每次使用攻击技能都有40%的概率使对手害怕', 'attack-status', 'model'],
  ['自身处于强化状态时，每次攻击都有15%的概率使对手麻痹', 'attack-status', 'model'],
  ['每次使用攻击技能都会使对手烧伤,若对手未烧伤则自身攻击+2', 'attack-status', 'model'],
  ['每次造成伤害高于200,则有50%概率使对手害怕（boss无效）', 'attack-status', 'model'],
  ['每次使用技能有10%的概率提升速度等级1', 'skill-stage-chance', 'model'],
  ['使用技能时，10%概率使自身速度提升1个等级', 'skill-stage-chance', 'model'],
  ['受到攻击有20%概率使自身攻击+1（boss有效）', 'timed-stage', 'model'],
  ['对手处于能力下降状态时，则对手冻伤', 'timed-status', 'model'],
  ['若对手处于害怕状态则烧伤', 'timed-status', 'model'],
  ['龙胆天神若自己处于异常或者能力下降状态，恢复150点HP', 'timed-heal', 'model'],
  ['若对手处于能力提升状态受到伤害减少70%', 'incoming-damage-reduction', 'model'],
  ['若对手不处于能力下降状态则每回合减少1/4最大HP（boss无效）', 'foe-hp-reduce', 'model'],
  ['对手处于害怕状态时攻击威力翻倍', 'power-multiplier', 'model'],
  ['对手处于异常状态时自身攻击威力翻倍', 'power-multiplier', 'model'],
  ['自身攻击有1/6的概率威力翻倍（可以与暴击叠加）', 'power-multiplier', 'model'],
  ['使用攻击技能50%概率威力翻倍', 'power-multiplier', 'model'],
  ['对手每回合减少100HP', 'foe-hp-reduce', 'model'],
  ['当对手体力大于300时，所有攻击暴击概率提升25%', 'crit-chance-bonus', 'model'],
  ['每回合恢复最大体力值1/6', 'timed-heal', 'model'],
  ['每回合特攻+1、速度+1，每回合附加150点固定伤害（boss无效）', 'timed-stage', 'model'],
  ['若血量低于对手则受到的伤害减少150点', 'turn-start-flat-reduction', 'model'],
  ['若对手处于冻伤状态，则自身本回合受到的伤害减少100点', 'turn-start-flat-reduction', 'model'],
  ['若自身不处于异常状态，则对手每回合随机两项属性-1', 'random-stat-foe', 'model'],
  ['若自身处于异常状态，则获得一个可抵御300点伤害的护盾（仅1次）', 'timed-shield', 'model'],
  ['体力小于1/2时50%概率反弹对手的攻击伤害', 'reflect-damage-fraction', 'model'],
  ['每次使用攻击技能恢复120点HP；每次使用属性技能附加120点固定伤害', 'attack-heal', 'complete'],
  ['受到的伤害大于350，则恢复自身全部体力（boss无效）', 'hit-heal-full', 'model'],
  ['攻击时若造成伤害大于300则恢复150HP', 'attack-heal-conditional', 'model'],
  ['攻击时若造成伤害小于300则特攻+1、速度+1', 'attack-stage-conditional', 'model'],
  ['每次使用攻击技能附加自身已损失体力值50%的固定伤害', 'self-missing-fixed-damage', 'model'],
  ['所有技能附带自身最大体力15%的固定伤害，体力每减少10%，受到的伤害减少5%', 'self-max-fixed-damage', 'model'],
  ['自身HP每降低5%，则自身受到的伤害减少5%（上限50%）且致命一击概率上升2%（上限100%）', 'hp-missing-scaling', 'model'],
  ['自身HP每降低5%，则自身受到的伤害减少5%（上限50%）且致命一击概率上升2%', 'hp-missing-scaling', 'model'],
  ['战斗阶段结束时，附加自身当前速度能力值提升段数*100的固定伤害（boss无效）', 'stage-fixed-damage', 'model'],
  ['战斗阶段结束时若体力低于1/2，并且自身体力低于对手，则将对手的体力变成和自己的体力一致（boss无效）', 'set-foe-hp', 'model'],
  ['血量低于1/3时免疫一切攻击技能（boss无效）', 'evade-attack', 'model'],
  ['每个战斗阶段结束时恢复150HP', 'timed-heal', 'complete'],
  ['体力低于对手时每回合吸取对手1/4体力（boss无效）,体力高于对手时受到的伤害减少30%', 'timed-drain', 'model'],
  ['自己出手时,若体力高于对手,则所有攻击技能威力翻倍', 'power-multiplier', 'model'],
  ['自己出手时,若体力低于对手,则所有技能吸收对手1/4最大HP（boss无效）', 'timed-drain', 'model'],
  ['每2回合吸收对手1/3最大HP（boss无效）', 'timed-drain', 'model'],
  ['若对手使用攻击技能,恢复200HP', 'foe-attack-heal', 'model'],
  ['若对手使用属性技能,则特攻+1,速度+1', 'foe-status-stage', 'model'],
  ['当受到的伤害大于自身体力的1/2时，该伤害自动抵消60%（boss无效)', 'incoming-damage-reduction', 'model'],
  ['免疫低于300的攻击伤害', 'incoming-immunity', 'model'],
  ['反弹1/3对手造成的伤害（boss无效）', 'reflect-damage-fraction', 'model'],
  ['所有攻击无视对手双防提升', 'ignore-foe-up', 'model'],
  ['体力小于1/2时免疫异常状态（boss无效）', 'status-immunity', 'complete'],
  ['首回合受到伤害减半，2回合内任何攻击技能都将附带100点固定伤害', 'first-round-half-damage', 'model'],
  ['首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态', 'survive-lethal-hit', 'model'],
  ['上场后2回合内使对手属性技能无效（只触发一次）', 'skill-disable', 'model'],
  ['上场第一回合免疫并反弹所有异常状态（每场战斗只能触发一次）', 'status-reflect-window', 'model'],
  ['造成的伤害增加5%,速度+25', 'outgoing-damage-increase', 'model'],
  ['先出手时2回合内免疫异常状态', 'status-immunity', 'unsupported'],
  ['战斗阶段结束时若对手不处于能力下降状态则每回合减少1/4最大HP（boss无效）', 'foe-hp-reduce', 'model'],
];

test('batch 29 step 5 misc forms compile to their family with the expected support level', () => {
  for (const [text, family, support] of PARSE) {
    const r = compileSoulText(text);
    if (support === 'unsupported') {
      assert.equal(r.supported, false, text);
      continue;
    }
    assert.equal(r.supported, true, `${text}: ${r.reason}`);
    assert.ok(r.families.includes(family), `${text}: families ${r.families}`);
    assert.equal(r.assumptions?.length ? 'model' : 'complete', support, text);
  }
});

test('comma-joined clauses compile only when both halves compile on their own', () => {
  assert.equal(compileSoulText('首回合受到伤害减半，2回合内任何攻击技能都将附带100点固定伤害').supported, true);
  assert.equal(compileSoulText('后出手时恢复150点体力，先出手时所有攻击附加100点固定伤害').supported, true);
  assert.equal(compileSoulText('每次使用攻击技能恢复120点HP，不存在的效果').supported, false);
  assert.equal(compileSoulText('每次使用攻击技能恢复120点HP').supported, true);
});

test('timing: a bare condition takes the convention hook and states it; a named timing must match the form', () => {
  const bare = compileSoulText('对手处于能力下降状态时，则对手冻伤');
  assert.equal(bare.rules[0].hook, 'turnEnd');
  assert.ok(bare.assumptions.some(note => note.includes('回合结束时点')));
  // The 回合开始时 wording of this condition is not in the closed grammar; the turnEnd convention form must not catch it.
  assert.equal(compileSoulText('回合开始时，对手处于能力下降状态时，则对手冻伤').supported, false);
});

test('new primitive and predicate validators reject bad parameters', () => {
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'stage', target: 'self', stat: 'atk', delta: 1, chance: 0}]));
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'dealFixedScaled', source: 'selfMax', pct: 10}, {hook: 'afterAttack', op: 'dealFixedScaled', source: 'bogus', pct: 1}]));
  assert.throws(() => validateTraits([{hook: 'modifyIncoming', if: [{op: 'incomingCompare', value: 3, fraction: 2}], then: [{op: 'mulIncoming', pct: -10}]}]));
  assert.throws(() => validateTraits([{hook: 'modifyIncoming', if: [{op: 'incomingCompare'}], then: [{op: 'mulIncoming', pct: -10}]}]));
  assert.throws(() => validateTraits([{hook: 'afterAttack', if: [{op: 'dealtDamage', value: 10, compare: 'bogus'}], then: [{op: 'heal', flat: 1}]}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', if: [{op: 'roundEvery', n: 0}], then: [{op: 'drain', fraction: 3}]}]));
  assert.throws(() => validateTraits([{hook: 'modifyIncoming', op: 'mulIncomingPerMissing', per: 0, pct: 5}]));
  assert.doesNotThrow(() => validateTraits([{hook: 'afterAttack', op: 'inflictRandom', chance: 15}]));
});

test('missing-HP scaling: damage taken falls and crit rises by the step per 5% lost, capped', () => {
  const rules = compileSoulText('自身HP每降低5%，则自身受到的伤害减少5%（上限50%）且致命一击概率上升2%（上限100%）').rules;
  const ctx = {self: {maxHp: 100, hp: 70}, foe: {maxHp: 100, hp: 100}, incomingMul: 1, critBonus: 0, log() {}, random: () => 0.5};
  emit('modifyIncoming', ctx, rules);
  assert.ok(Math.abs(ctx.incomingMul - 0.7) < 1e-9, `incomingMul ${ctx.incomingMul}`); // 30% lost = 6 steps = 30%
  emit('modifyOutgoing', ctx, rules);
  assert.ok(Math.abs(ctx.critBonus - 0.12) < 1e-9, `critBonus ${ctx.critBonus}`); // 6 steps × 2 points
  const low = {self: {maxHp: 100, hp: 10}, foe: {maxHp: 100, hp: 100}, incomingMul: 1, critBonus: 0, log() {}, random: () => 0.5};
  emit('modifyIncoming', low, rules);
  assert.ok(Math.abs(low.incomingMul - 0.5) < 1e-9, 'reduction is capped at 50%');
});

test('damage thresholds read the incoming attack value on modifyIncoming contexts', () => {
  const rules = compileSoulText('免疫低于300的攻击伤害').rules;
  const weak = {self: {maxHp: 1000, hp: 900}, foe: {maxHp: 1000, hp: 900}, incoming: 200, incomingMul: 1, log() {}, random: () => 0.5};
  emit('modifyIncoming', weak, rules);
  assert.equal(weak.incomingMul, 0);
  const strong = {self: {maxHp: 1000, hp: 900}, foe: {maxHp: 1000, hp: 900}, incoming: 400, incomingMul: 1, log() {}, random: () => 0.5};
  emit('modifyIncoming', strong, rules);
  assert.equal(strong.incomingMul, 1);
});

test('stage chance: a 100% stage rule always applies after the user acts', () => {
  const {data, state} = battle({soul: '每次使用技能都有100%的概率提升速度等级1'});
  const next = stepBattle(state, [4, 4], data);
  assert.ok(next.fighters[0].stages.spd >= 1, `speed stage ${next.fighters[0].stages.spd}`);
});

test('set-foe-HP: at turn end the foe HP is set to the user HP when the user is low and below the foe', () => {
  const soul = '战斗阶段结束时若体力低于1/2，并且自身体力低于对手，则将对手的体力变成和自己的体力一致（boss无效）';
  const {data, state} = battle({soul, hp: [300, 900]});
  const next = stepBattle(state, [4, 4], data);
  assert.equal(next.fighters[1].hp, next.fighters[0].hp);
  assert.equal(next.fighters[1].hp, 300);
});

test('scaled fixed damage: a missing-HP share lands on the foe as fixed damage', () => {
  const soul = '每次使用攻击技能附加自身已损失体力值50%的固定伤害';
  const {data, state} = battle({soul, hp: [400, 1000]});
  const next = stepBattle(state, [1, 4], data);
  assert.ok(has(next, '受到特性造成的 300 点伤害'), texts(next).join('\n'));
});

test('stat-speed scaled damage: fixed damage per speed stage at turn end', () => {
  const soul = '战斗阶段结束时，附加自身当前速度能力值提升段数*100的固定伤害（boss无效）';
  const {data, state} = battle({soul, stages: [{spd: 2}, {}]});
  const next = stepBattle(state, [4, 4], data);
  assert.ok(has(next, '受到特性造成的 200 点伤害'), texts(next).join('\n'));
});

test('status-move fixed damage and attack heal: 186 pattern lands 120 fixed damage on a status move', () => {
  const soul = '每次使用攻击技能恢复120点HP；每次使用属性技能附加120点固定伤害';
  const {data, state} = battle({soul, hp: [1000, 1000]});
  const next = stepBattle(state, [4, 4], data);
  assert.ok(has(next, '受到特性造成的 120 点伤害'), texts(next).join('\n'));
});

test('attack-applied burn with a conditional self attack rise: the rise is skipped once the foe is burned', () => {
  const soul = '每次使用攻击技能都会使对手烧伤,若对手未烧伤则自身攻击+2';
  const {data, state} = battle({soul});
  const next = stepBattle(state, [1, 4], data);
  assert.equal(next.fighters[0].stages.atk, 0);
  assert.ok(next.fighters[1].statuses.some(status => status.id === 3), 'foe burned');
});


test('comma join keeps scope: no split under a timed header, and a leading condition is not dropped from the right half', () => {
  // Each half compiles on its own, so the joined form is accepted without context.
  assert.equal(compileSoulText('造成的伤害增加5%,速度+25').supported, true);
  // Under 回合结束效果： the halves would lose the inherited turn-end timing.
  const headed = compileSoulText('回合结束效果：|造成的伤害增加5%,速度+25');
  assert.equal(headed.supported, false);
  // 满体力时A，B: the condition may scope B as well, so the split is refused.
  const scoped = compileSoulText('满体力时受到的伤害减少30%，速度+25');
  assert.equal(scoped.supported, false);
});
