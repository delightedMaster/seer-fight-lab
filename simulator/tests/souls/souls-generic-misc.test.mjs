// Consolidated test suite: soul-batch-29-misc.test.mjs, soul-batch-29-new.test.mjs, soul-batch-29r2-final.test.mjs, soul-batch-29r2-single.test.mjs, soul-batch-29r2-tier.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from '../../souls/compile.mjs';
import {buildSoulCatalog} from '../../souls/catalog.mjs';
import {createBattle, stepBattle, cloneBattleState} from '../../engine.mjs';
import {validateTraits, emit, traitHitModifiers, traitApprox, traitBlocks} from '../../traits/index.mjs';
import {expectedDamage} from '../../strategy.mjs';
import {STATUS_DEFS} from '../../statuses.mjs';
import {FULL_HP_TURN_ASSUMPTION, FOE_ABNORMAL_END_ASSUMPTION, FIRST_TURN_PRIORITY_ASSUMPTION, PERMANENT_ATTACK_ASSUMPTION, SELF_PP_REFUND_ASSUMPTION, BURN_WINDOW_ASSUMPTION, REFLECT_STATUS_ASSUMPTION, BOSS_TIER_IMMUNITY_ASSUMPTION} from '../../souls/grammar-final.mjs';

describe('soul-batch-29-misc', () => {
// Batch 29 step 5: misc closed forms (grammar-misc.mjs), the comma-joined clause fallback, and the small primitives and
// predicates they need (stage chance, scaled fixed damage, missing-HP scaling, HP-set, random status, damage thresholds).
// See docs/soul-batch-29-misc.md.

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
});

describe('soul-batch-29-new', () => {
// Batch 29 step 3: new rule families (evasion/misses, hit modifiers, PP reduction, random stat changes, first-round
// priority, current-HP and execute damage, KO HP cap). See docs/soul-batch-29-new.md.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Attacks never miss by default (accuracy 100, no MustHit), so a miss in these tests always comes from a soul.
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

// side 0 is faster by default. `souls[i]` is a description compiled through the real catalog.
function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null], stages = [{}, {}], traits = [null, null]} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(souls[i] ? {soul: {mode: soulMode(souls[i]), id: `effectIcon:${9001 + i}`}} : {}),
    ...(traits[i] ? {traits: traits[i]} : {}),
  }));
  const initial = {seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  return {data, state};
}
// Fighters must select the mode the soul was compiled with: complete (no assumptions) or model.
const soulMode = text => (compileSoulText(text).assumptions?.length ? 'model' : 'complete');
const texts = state => state.events.map(e => e.text);
const count = (state, part) => texts(state).filter(t => t.includes(part)).length;
const stageSum = fighter => Object.values(fighter.stages).reduce((a, b) => a + b, 0);
const ppOf = (fighter, id) => fighter.moves.find(slot => slot.id === id).pp;
const soulText = text => compileSoulText(text);

// Battle outcomes over a range of seeds. Each seed is a fresh battle, so draws do not leak between runs.
function acrossSeeds(n, make, check) {
  let hits = 0;
  for (let seed = 1; seed <= n; seed++) if (check(make(seed))) hits++;
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------
// Grammar: parsing and families
// ---------------------------------------------------------------------------------------------------------------
const UNLOCKED = [
  ['10%闪避对手的攻击', 'evade-attack', 'model'],
  ['5%的概率使敌方攻击落空', 'evade-attack', 'model'],
  ['8%概率使对手攻击落空', 'evade-attack', 'model'],
  ['20%使对手攻击miss', 'evade-attack', 'model'],
  ['自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss', 'evade-attack', 'model'],
  ['50%概率闪避对手的攻击（boss无效）', 'evade-attack', 'model'],
  ['受到伤害减少15%，增加5%的闪避率', 'evade-attack', 'model'],
  ['每回合都有50%概率闪避对手攻击，每回合受到的伤害增加20%', 'evade-attack', 'model'],
  ['使对手的命中率-6%', 'foe-hit-down', 'model'],
  ['受到先制技能的伤害减少20%', 'priority-damage-reduction', 'model'],
  ['登场首回合所有攻击先制+1,并且增加10%致命一击概率', 'first-round-priority', 'model'],
  ['回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）', 'first-round-priority', 'model'],
  ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', 'first-round-hit', 'model'],
  ['所有特殊攻击必定命中', 'sure-hit-special', 'complete'],
  ['每次攻击都附加对手当前体力值10%的固定伤害', 'current-hp-damage', 'model'],
  ['每次使用攻击技能减少对手1/3当前体力（boss无效）', 'current-hp-damage', 'model'],
  ['每次使用属性技能恢复200HP', 'status-move-heal', 'complete'],
  ['对手体力少于200时，使用攻击技能直接秒杀对手', 'attack-execute-hp', 'model'],
  ['4%秒杀对手', 'attack-execute-chance', 'model'],
  ['攻击时若对手当前体力小于自身最大HP的1/2，则对手受到的伤害提升50%', 'hp-conditional-power', 'model'],
  ['每回合降低对手所有PP一点（boss免疫）', 'foe-pp-reduce', 'model'],
  ['每回合，对手所有技能PP减少1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每回合若自身后出手则有50%的概率使对手所有PP降低1点（boss无效）', 'foe-pp-reduce', 'model'],
  ['每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2（boss无效）', 'foe-pp-reduce', 'model'],
  ['每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1', 'random-stat-mirror', 'model'],
  ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', 'random-stat-mirror', 'model'],
  ['若对手处于失明状态则造成的伤害提升50%(boss无效)', 'foe-status-power', 'complete'],
  ['每次使用攻击技能都能使自身随机属性+1', 'random-stat-self', 'model'],
  ['每回合随机2项属性+1', 'random-stat-self', 'model'],
  ['免疫能力下降，每回合使自身随机属性+1', 'random-stat-self', 'model'],
  ['每个战斗阶段结束时恢复200HP,随机使自身3项属性+1', 'random-stat-self', 'model'],
  ['每个战斗阶段结束时附加200点固定伤害，随机使自身3项属性+1', 'random-stat-self', 'model'],
  ['若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)', 'ko-foe-hp-cap', 'model'],
  ['伙伴效果 :每回合，对手所有技能PP减少2点（boss无效）；免疫能力下降', 'foe-pp-reduce', 'model'],
];

test('batch 29 step 3 clauses compile to their family with the expected assumption level', () => {
  for (const [text, family, support] of UNLOCKED) {
    const r = soulText(text);
    assert.equal(r.supported, true, `${text}: ${r.reason}`);
    assert.ok(r.families.includes(family), `${text}: families ${r.families}`);
    if (support === 'complete') assert.deepEqual(r.assumptions ?? [], [], text);
    else assert.ok((r.assumptions ?? []).length > 0, `${text} should carry an assumption (model)`);
  }
});

test('batch 29 keeps out-of-scope and unparsable wording unsupported', () => {
  for (const text of [
    '每回合随机两项属性-1', // only the 2-stat foe form is wired through 154/355 wording; this bare form is not
    '每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1（boss无效）；每次使用攻击技能使对手随机两项能力值-1', // mismatched counts
  ]) {
    const r = soulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('batch 29 primitives are validated (bad parameters are rejected)', () => {
  assert.throws(() => validateTraits([{hook: 'defendHit', op: 'dodgeChance', pct: 150}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'reducePP', n: 0}]));
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'randomMirror', count: 7, delta: -1}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'randomStage', target: 'self', count: 1, delta: 0}]));
  assert.throws(() => validateTraits([{hook: 'defendHit', op: 'foeHitDelta', delta: -150}]));
  assert.throws(() => validateTraits([{hook: 'hitCheck', if: [{op: 'moveCategory', value: 3}], then: [{op: 'mustHitTrait'}]}]));
  assert.doesNotThrow(() => validateTraits([{hook: 'defendHit', op: 'dodgeChance', pct: 10}]));
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: evasion, misses, hit modifiers
// ---------------------------------------------------------------------------------------------------------------
test('闪避/落空只作用于攻击技能：100%闪避时攻击落空，属性技能照常命中', () => {
  const dodge = battle({souls: [null, '100%闪避对手的攻击'], moves: {1: {}, 4: {SideEffect: [], SideEffectArg: []}}});
  dodge.state = stepBattle(dodge.state, [1, 1], dodge.data);
  assert.equal(count(dodge.state, '未命中'), 1, 'the holder dodges the attack from side 0');
  assert.equal(dodge.state.fighters[1].hp, 1000);
  const status = battle({souls: [null, '100%闪避对手的攻击'], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  status.state = stepBattle(status.state, [4, 1], status.data);
  assert.equal(count(status.state, '未命中'), 0, 'a status move is not dodged');
});

test('概率闪避（50%）跨 40 个种子约半数落空；（boss无效）时 boss 不闪避', () => {
  const misses = acrossSeeds(40, seed => {
    const b = battle({seed, souls: [null, '50%概率闪避对手的攻击']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(misses >= 10 && misses <= 30, `misses ${misses}`);
  const boss = battle({seed: 3, boss: 1, souls: [null, '50%概率闪避对手的攻击（boss无效）']});
  boss.state = stepBattle(boss.state, [1, 3], boss.data);
  assert.equal(count(boss.state, '未命中'), 0);
});

test('8%概率使对手攻击落空：跨种子取值合理（与原有闪避叠加，上限 100）', () => {
  const misses = acrossSeeds(60, seed => {
    const b = battle({seed, souls: [null, '8%概率使对手攻击落空']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(misses >= 1 && misses <= 15, `misses ${misses}`);
});

test('自身强化或对手弱化时 30% 落空；两者都不满足时不闪避', () => {
  const up = acrossSeeds(60, seed => {
    const b = battle({seed, souls: [null, '自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss'], stages: [{}, {atk: 1}]});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.ok(up >= 6 && up <= 30, `up ${up}`);
  const none = acrossSeeds(20, seed => {
    const b = battle({seed, souls: [null, '自身处于强化状态或对手处于弱化状态时，30%概率使对手攻击miss']});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return count(b.state, '未命中') > 0;
  }, x => x);
  assert.equal(none, 0);
});

test('使对手的命中率-100%：对手的攻击全部落空，自身攻击不受影响', () => {
  const b = battle({souls: [null, '使对手的命中率-100%']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(count(b.state, '未命中'), 1, 'side 0 misses into the holder');
  // The holder's own attack is not affected: side 0's status move misses the holder, the holder's attack lands.
  const self = battle({souls: [null, '使对手的命中率-100%']});
  self.state = stepBattle(self.state, [3, 1], self.data);
  assert.equal(count(self.state, '未命中'), 1, 'only side 0 (status move) misses');
  assert.ok(self.state.fighters[0].hp < 1000, 'the holder attack lands on side 0');
});

test('必定命中：所有特殊攻击（类别 2）必中，即便命中率为 1', () => {
  const sure = battle({souls: ['所有特殊攻击必定命中', null], moves: {2: {Accuracy: 1}}});
  sure.state = stepBattle(sure.state, [2, 3], sure.data);
  assert.equal(count(sure.state, '未命中'), 0);
  const plain = battle({souls: [null, null], moves: {2: {Accuracy: 1}}});
  plain.state = stepBattle(plain.state, [2, 3], plain.data);
  assert.equal(count(plain.state, '未命中'), 1, 'control: a 1% move misses without the soul');
});

test('出战首回合必中，且首回合攻击伤害提升 15%', () => {
  const sure = battle({souls: ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', null], moves: {1: {Accuracy: 1}}, seed: 2});
  sure.state = stepBattle(sure.state, [1, 3], sure.data);
  assert.equal(count(sure.state, '未命中'), 0, 'round 1 is a sure hit');
  const plain = battle({souls: [null, null], seed: 2});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({souls: ['出战首回合所有技能必中,出战首回合攻击技能造成的伤害提升15%', null], seed: 2});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const loss = s => 1000 - s.fighters[1].hp;
  assert.ok(loss(soul.state) > loss(plain.state), 'the 15% bonus raises the first-round loss');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: PP reduction
// ---------------------------------------------------------------------------------------------------------------
test('每回合降低对手所有PP一点：回合结束时全部技能减 1；boss 免疫时不减', () => {
  const b = battle({souls: [ '每回合降低对手所有PP一点（boss免疫）', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  for (const id of [1, 2, 3, 4]) assert.equal(ppOf(b.state.fighters[1], id), id === 3 ? 38 : 39, `move ${id}`);
  const boss = battle({boss: 1, souls: ['每回合降低对手所有PP一点（boss免疫）', null]});
  boss.state = stepBattle(boss.state, [3, 3], boss.data);
  assert.equal(ppOf(boss.state.fighters[1], 1), 40, 'boss is immune');
});

test('每次使用攻击技能降低对手所有 PP 1 点（攻击后结算；状态技能不触发）', () => {
  const b = battle({souls: ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(ppOf(b.state.fighters[1], 1), 39, 'foe move 1 (not used) loses 1');
  assert.equal(ppOf(b.state.fighters[1], 3), 38, 'foe move 3 (used) loses its cost and then 1');
  const status = battle({souls: ['每次使用攻击技能消除对手回合类效果,每次使用攻击技能降低对手所有PP1点（boss无效）', null]});
  status.state = stepBattle(status.state, [3, 3], status.data);
  assert.equal(ppOf(status.state.fighters[1], 1), 40, 'no attack from the holder means no reduction');
});

test('后出手时按概率减对手 PP（50% 跨种子约半数）', () => {
  // Holder is slower, so it moves second and its afterSkill fires.
  const hits = acrossSeeds(40, seed => {
    const b = battle({seed, spd: [100, 150], souls: ['每回合若自身后出手则有50%的概率使对手所有PP降低1点（boss无效）', null]});
    b.state = stepBattle(b.state, [3, 3], b.data);
    return ppOf(b.state.fighters[1], 1) === 39;
  }, x => x);
  assert.ok(hits >= 8 && hits <= 32, `hits ${hits}`);
});

test('后出手时必减对手 PP 2 点，并恢复自身已损失体力的一半', () => {
  const b = battle({seed: 4, spd: [100, 150], hp: [600, null], souls: ['每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2（boss无效）', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  assert.equal(ppOf(b.state.fighters[1], 1), 38, 'foe PP minus 2');
  assert.equal(b.state.fighters[0].hp, 800, 'heals half of the 400 missing HP');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: random stat changes
// ---------------------------------------------------------------------------------------------------------------
test('每次使用攻击技能使对手随机一项-1，自身对应项+1', () => {
  const b = battle({souls: [ '每次使用攻击技能使对手随机一项能力值-1，自身对应的能力值+1', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), -1);
  assert.equal(stageSum(b.state.fighters[0]), 1);
  const key = Object.keys(b.state.fighters[1].stages).find(k => b.state.fighters[1].stages[k] === -1);
  assert.ok(key, 'one stat of the foe is lowered');
  assert.equal(b.state.fighters[0].stages[key], 1, 'the same stat of the user is raised');
});

test('每次攻击随机使对手2项-1，自身同两项+1（两者的项目相同）', () => {
  const b = battle({seed: 5, souls: ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', null]});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), -2);
  assert.equal(stageSum(b.state.fighters[0]), 2);
  for (const k of Object.keys(b.state.fighters[1].stages)) {
    assert.equal(b.state.fighters[0].stages[k], -b.state.fighters[1].stages[k] || 0, k);
  }
});

test('每次使用攻击技能使自身随机属性+1（攻击后才触发，属性技能不触发）', () => {
  const attack = battle({souls: [null, null]});
  attack.state = stepBattle(attack.state, [1, 3], attack.data);
  const soul = battle({souls: ['每次使用攻击技能都能使自身随机属性+1', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.equal(stageSum(soul.state.fighters[0]), 1);
  const status = battle({souls: ['每次使用攻击技能都能使自身随机属性+1', null]});
  status.state = stepBattle(status.state, [3, 3], status.data);
  assert.equal(stageSum(status.state.fighters[0]), 0);
});

test('每回合随机2项属性+1：回合结束时两项各+1，其它不变', () => {
  const b = battle({souls: ['每回合随机2项属性+1', null]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  const values = Object.values(b.state.fighters[0].stages);
  assert.equal(values.reduce((a, c) => a + c, 0), 2);
  assert.ok(values.every(v => v === 0 || v === 1));
  // Deterministic: the same seed picks the same stats.
  const again = battle({souls: ['每回合随机2项属性+1', null]});
  again.state = stepBattle(again.state, [3, 3], again.data);
  assert.deepEqual(again.state.fighters[0].stages, b.state.fighters[0].stages);
});

test('每个战斗阶段结束时：恢复 200 HP 并随机 3 项 +1；附加 200 点固定伤害并随机 3 项 +1', () => {
  const heal = battle({hp: [500, null], souls: ['每个战斗阶段结束时恢复200HP,随机使自身3项属性+1', null]});
  heal.state = stepBattle(heal.state, [3, 3], heal.data);
  assert.equal(heal.state.fighters[0].hp, 700);
  assert.equal(stageSum(heal.state.fighters[0]), 3);
  const dmg = battle({souls: [null, '每个战斗阶段结束时附加200点固定伤害，随机使自身3项属性+1']});
  dmg.state = stepBattle(dmg.state, [3, 3], dmg.data);
  assert.equal(dmg.state.fighters[0].hp, 800, 'holder (side 1) deals 200 fixed damage to the foe at turn end');
  assert.equal(stageSum(dmg.state.fighters[1]), 3, 'and randomly raises 3 of its own stats');
});

test('免疫能力下降 + 每回合随机1项+1：对手的能力下降被免疫，自身随机一项+1', () => {
  const b = battle({souls: [null, '免疫能力下降，每回合使自身随机属性+1'], stages: [{}, {}]});
  b.state = stepBattle(b.state, [3, 3], b.data);
  assert.equal(stageSum(b.state.fighters[1]), 1);
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: priority, first round
// ---------------------------------------------------------------------------------------------------------------
function firstMoveSide(state) {
  return state.events.find(e => e.side != null && e.text.includes('使用「'))?.side;
}

test('登场首回合所有攻击先制+1：慢速的持有者在第 1 回合先出手，之后按速度', () => {
  const b = battle({souls: [null, '登场首回合所有攻击先制+1,并且增加10%致命一击概率']});
  b.state = stepBattle(b.state, [1, 1], b.data);
  assert.equal(firstMoveSide(b.state), 1, 'round 1: the holder moves first');
  b.state = stepBattle(b.state, [1, 1], b.data);
  const round2 = b.state.events.filter(e => e.round === 2 && e.side != null && e.text.includes('使用「'));
  assert.equal(round2[0].side, 0, 'round 2: speed decides again');
});

test('回合开始时体力低于对手时所有技能先制+1；体力不低时不生效', () => {
  const low = battle({hp: [null, 500], souls: [null, '回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）']});
  low.state = stepBattle(low.state, [3, 3], low.data);
  assert.equal(firstMoveSide(low.state), 1);
  const equal = battle({souls: [null, '回合开始时体力低于对手，所有技能先制+1；每次击败对手自身攻击+2（boss无效）']});
  equal.state = stepBattle(equal.state, [3, 3], equal.data);
  assert.equal(firstMoveSide(equal.state), 0);
});

test('受到先制技能的伤害减少 20%：对手用先制招式打持有者，伤害低于无魂印时', () => {
  const moves = {2: {Priority: 1}};
  const plain = battle({seed: 6, moves, souls: [null, null]});
  plain.state = stepBattle(plain.state, [2, 3], plain.data);
  const soul = battle({seed: 6, moves, souls: [null, '受到先制技能的伤害减少20%']});
  soul.state = stepBattle(soul.state, [2, 3], soul.data);
  const lossPlain = 1000 - plain.state.fighters[1].hp;
  const lossSoul = 1000 - soul.state.fighters[1].hp;
  assert.ok(lossPlain > 0 && lossSoul > 0 && lossSoul < lossPlain, `${lossSoul} < ${lossPlain}`);
  assert.ok(Math.abs(lossSoul - lossPlain * 0.8) <= 2, 'about 80% of the plain damage');
});

test('登场首回合 / 命中修正等战斗中的先后手仍由同一套 stepBattle 结算（不会崩溃，且双方可复现）', () => {
  const b = battle({seed: 9, souls: [null, '登场首回合所有攻击先制+1,并且增加10%致命一击概率']});
  const once = stepBattle(b.state, [1, 1], b.data);
  const twice = stepBattle(cloneBattleState(b.state), [1, 1], b.data);
  assert.deepEqual(once.events.map(e => e.text), twice.events.map(e => e.text));
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: damage
// ---------------------------------------------------------------------------------------------------------------
test('每次攻击附加对手当前体力10%的固定伤害：比无魂印多出约十分之一的剩余体力', () => {
  const plain = battle({seed: 7, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 7, souls: ['每次攻击都附加对手当前体力值10%的固定伤害', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const extra = plain.state.fighters[1].hp - soul.state.fighters[1].hp;
  const remaining = plain.state.fighters[1].hp;
  assert.ok(extra > 0, 'extra damage');
  assert.ok(Math.abs(extra - Math.floor(remaining / 10)) <= 1, `extra ${extra} vs 10% of ${remaining}`);
});

test('每次使用攻击技能减少对手1/3当前体力；每次使用属性技能恢复200HP', () => {
  const plain = battle({seed: 8, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 8, souls: ['每次使用攻击技能减少对手1/3当前体力（boss无效）；每次使用属性技能恢复200HP', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.ok(soul.state.fighters[1].hp < plain.state.fighters[1].hp - 50, 'a third of the remaining HP is extra damage');
  const status = battle({hp: [500, null], souls: ['每次使用攻击技能减少对手1/3当前体力（boss无效）；每次使用属性技能恢复200HP', null], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  status.state = stepBattle(status.state, [4, 3], status.data);
  assert.equal(status.state.fighters[0].hp, 700);
});

test('对手体力少于200时，攻击技能直接秒杀对手；否则不生效', () => {
  const low = battle({seed: 10, hp: [null, 150], souls: [ '对手体力少于200时，使用攻击技能直接秒杀对手', null]});
  low.state = stepBattle(low.state, [1, 3], low.data);
  assert.equal(low.state.fighters[1].hp, 0);
  const high = battle({seed: 10, hp: [null, 900], souls: [ '对手体力少于200时，使用攻击技能直接秒杀对手', null]});
  high.state = stepBattle(high.state, [1, 3], high.data);
  assert.ok(high.state.fighters[1].hp > 0);
});

test('4%秒杀对手：跨 300 个种子约 12 次秒杀（区间检查）', () => {
  const kills = acrossSeeds(300, seed => {
    const b = battle({seed, souls: ['4%秒杀对手', null]});
    b.state = stepBattle(b.state, [1, 3], b.data);
    return b.state.fighters[1].hp === 0;
  }, x => x);
  assert.ok(kills >= 3 && kills <= 30, `kills ${kills}`);
});

test('对手当前体力小于自身最大 HP 的一半时，对手受到的伤害提升 50%', () => {
  const plain = battle({seed: 11, hp: [null, 400], souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 11, hp: [null, 400], souls: ['攻击时若对手当前体力小于自身最大HP的1/2，则对手受到的伤害提升50%', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  const lossPlain = 400 - plain.state.fighters[1].hp;
  const lossSoul = 400 - soul.state.fighters[1].hp;
  assert.ok(lossSoul > lossPlain, `${lossSoul} > ${lossPlain}`);
});

test('若对手处于失明状态则造成的伤害提升：无失明时不生效', () => {
  const plain = battle({seed: 12, souls: [null, null]});
  plain.state = stepBattle(plain.state, [1, 3], plain.data);
  const soul = battle({seed: 12, souls: ['若对手处于失明状态则造成的伤害提升50%（boss无效）', null]});
  soul.state = stepBattle(soul.state, [1, 3], soul.data);
  assert.equal(soul.state.fighters[1].hp, plain.state.fighters[1].hp, 'the foe is not blinded');
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour: on KO
// ---------------------------------------------------------------------------------------------------------------
test('若被对手击败则将对手体力降为 1 点，并清除双方能力提升状态', () => {
  const b = battle({seed: 13, hp: [null, 1], stages: [{atk: 2}, {spd: 1}], souls: [null, '若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(b.state.fighters[1].hp, 0, 'holder is down');
  assert.equal(b.state.fighters[0].hp, 1, 'killer is cut to 1 HP');
  assert.equal(b.state.fighters[0].stages.atk, 0, 'killer stat-up cleared');
  assert.equal(b.state.fighters[1].stages.spd, 0, 'holder stat-up cleared');
});

test('（对BOSS无效)：boss 战中 KO 不降低对手体力', () => {
  const b = battle({seed: 13, boss: 1, hp: [null, 1], souls: [null, '若被对手击败则将对手的体力降为1点，并清除双方所有能力提升状态（对BOSS无效)']});
  b.state = stepBattle(b.state, [1, 3], b.data);
  assert.equal(b.state.fighters[1].hp, 0, 'holder is down');
  assert.equal(b.state.fighters[0].hp, 1000, 'the boss keeps its HP');
});

// ---------------------------------------------------------------------------------------------------------------
// Determinism and strategy mirror
// ---------------------------------------------------------------------------------------------------------------
test('同一种子复现：随机能力变化的结果与事件文本一致（克隆与重放）', () => {
  const b = battle({seed: 21, souls: ['每次攻击随机使对手2项能力值-1，自身对应2项能力值+1', '每回合随机2项属性+1']});
  const first = stepBattle(b.state, [1, 1], b.data);
  const second = stepBattle(cloneBattleState(b.state), [1, 1], b.data);
  assert.deepEqual(first.events.map(e => e.text), second.events.map(e => e.text));
  assert.deepEqual(first.fighters.map(f => f.stages), second.fighters.map(f => f.stages));
});

test('策略预测镜像：100% 闪避与 -100% 命中时，expectedDamage 不再连接', () => {
  const dodge = battle({souls: [null, '100%闪避对手的攻击']});
  const plainAttack = expectedDamage(dodge.state.fighters[0], dodge.state.fighters[1], dodge.data.moves[0], dodge.data, dodge.state, {});
  assert.equal(plainAttack.connected, false);
  const miss = battle({souls: [null, '使对手的命中率-100%']});
  const predicted = expectedDamage(miss.state.fighters[0], miss.state.fighters[1], miss.data.moves[0], miss.data, miss.state, {});
  assert.equal(predicted.connected, false);
});

test('traitHitModifiers 只读取对应持有方的钩子，不抽取随机数', () => {
  const traits = [{hook: 'defendHit', op: 'dodgeChance', pct: 40}];
  validateTraits(traits);
  const holder = {traits, stages: {}, hp: 1, maxHp: 1};
  const attacker = {traits: []};
  const ctxFor = (self, foe) => ({self, foe, state: {}, move: {Category: 1}, approx: false, random: () => 0.5, log() {}});
  const result = traitHitModifiers(attacker, holder, ctxFor);
  assert.equal(result.dodgePct, 40);
  assert.equal(result.mustHit, false);
  assert.equal(result.hitDelta, 0);
});

test('turnAtLeast: a nextRound approximation sees the round about to be played, as the engine does', () => {
  const traits = [{hook: 'modifyOutgoing', if: [{op: 'turnAtLeast', n: 2}], then: [{op: 'mulOutgoing', pct: 50}]}];
  validateTraits(traits);
  const holder = {traits, stages: {}, hp: 100, maxHp: 100};
  const foe = {traits: [], stages: {}, hp: 100, maxHp: 100};
  // battle.round is the last finished round (1); the approximation is for round 2.
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 1}, {nextRound: true}).outgoingMul, 1.5);
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 1}).outgoingMul, 1);
  assert.equal(traitApprox(holder, foe, 'modifyOutgoing', {round: 0}, {nextRound: true}).outgoingMul, 1);
});

test('turnAtLeast: the predicted round-2 damage matches the engine settlement in round 2', () => {
  const traits = [{hook: 'modifyOutgoing', if: [{op: 'turnAtLeast', n: 2}], then: [{op: 'mulOutgoing', pct: 50}]}];
  validateTraits(traits);
  const run = withTrait => {
    const b = battle({traits: [withTrait ? traits : null, null], spd: [150, 100]});
    const r1 = stepBattle(b.state, [1, 1], b.data);
    const predicted = expectedDamage(r1.fighters[0], r1.fighters[1], b.data.moves[0], b.data, r1, {});
    const r2 = stepBattle(r1, [1, 1], b.data);
    const real = r1.fighters[1].hp - r2.fighters[1].hp;
    return {predicted: predicted.dealt, real};
  };
  const plain = run(false), boosted = run(true);
  // The boost must be visible in the real round-2 settlement and in the prediction for that round.
  assert.ok(boosted.real > plain.real, `real ${boosted.real} vs ${plain.real}`);
  assert.ok(boosted.predicted > plain.predicted, `predicted ${boosted.predicted} vs ${plain.predicted}`);
  assert.ok(Math.abs(boosted.predicted / plain.predicted - boosted.real / plain.real) < 0.1,
    `ratios: predicted ${boosted.predicted / plain.predicted}, real ${boosted.real / plain.real}`);
});
});

describe('soul-batch-29r2-final', () => {
const BURN = Object.values(STATUS_DEFS).find(def => def.name === '烧伤').id;
const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Same fixture style as soul-batch-29r2-stateful.test.mjs: holder is monster 900 (with the soul), foe is monster 1.
// Moves: 1 physical attack (power 40), 2 special attack, 3/4 status moves. Every move hits.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeHp = 1000, maxHp = 1000, seed = 11, soulOff = false} = {}) {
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
  const initial = {seed, boss: 0, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = holderHp;
  state.fighters[1].hp = foeHp;
  return {data, state, entry};
}

const holderOf = state => state.fighters[0];
const foeOf = state => state.fighters[1];

test('parse: each closing form compiles to a model clause with its assumption', () => {
  const cases = [
    ['满体力时对手防御-1', FULL_HP_TURN_ASSUMPTION],
    ['对手处于异常状态时则自身速度+1', FOE_ABNORMAL_END_ASSUMPTION],
    ['出战时第一回合自身所有技能先制', FIRST_TURN_PRIORITY_ASSUMPTION],
    ['阿萨斯激活特效攻击力增加8%', PERMANENT_ATTACK_ASSUMPTION],
    ['自身处于能力提升时使用技能不消耗PP', SELF_PP_REFUND_ASSUMPTION],
    ['当回合若自身处于烧伤状态，则自身造成的伤害提升50%', BURN_WINDOW_ASSUMPTION],
    ['当回合若对手处于烧伤状态，则当回合结束后自身恢复1/3最大HP', BURN_WINDOW_ASSUMPTION],
  ];
  for (const [text, assumption] of cases) {
    const r = compileSoulText(text);
    assert.equal(r.supported, true, text);
    assert.ok(r.rules.length > 0, text);
    assert.ok(r.assumptions.includes(assumption), text);
  }
});

test('parse: forms outside the closing scope stay unsupported', () => {
  for (const text of [
    '满体力时对手防御-1且速度+1', // extra clause
    '自身处于能力提升时使用技能消耗2PP', // not the PP refund
    '当回合若自身处于冻伤状态，则自身造成的伤害提升50%', // other status
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('battle: 满体力 holder lowers the foe defence at each turn start only while at full HP', () => {
  const fx = fixture('满体力时对手防御-1');
  let state = stepBattle(fx.state, [1, 1], fx.data);
  assert.equal(foeOf(state).stages.def, -1);
  // The holder is below full HP: no further drop next round.
  const fx2 = fixture('满体力时对手防御-1', {holderHp: 600});
  state = stepBattle(fx2.state, [1, 1], fx2.data);
  assert.equal(foeOf(state).stages.def, 0);
});

test('battle: 对手处于异常状态 raises the holder speed stage at round end', () => {
  const fx = fixture('对手处于异常状态时则自身速度+1');
  fx.state.fighters[1].statuses = [{id: POISON, turns: 5}];
  const state = stepBattle(fx.state, [3, 3], fx.data);
  assert.equal(holderOf(state).stages.spd, 1);
  // Without a status on the foe nothing changes.
  const plain = fixture('对手处于异常状态时则自身速度+1');
  assert.equal(holderOf(stepBattle(plain.state, [3, 3], plain.data)).stages.spd, 0);
});

test('battle: 第一回合 all-skill priority applies only in the first battle round', () => {
  // Holder is slower. Holder uses status move 3, foe uses status move 4 (both priority 0).
  const fx = fixture('出战时第一回合自身所有技能先制', {holderSpd: 50});
  fx.state.fighters[1].stats.spd = 150;
  const first = stepBattle(fx.state, [3, 4], fx.data);
  const usedIn = (state, round) => state.events.filter(e => e.round === round && /使用「/.test(e.text)).map(e => e.text);
  assert.match(usedIn(first, 1)[0], /技能3/, 'holder acts first in round 1');
  const second = stepBattle(first, [3, 4], fx.data);
  assert.match(usedIn(second, 2)[0], /技能4/, 'faster foe acts first in round 2');
});

test('battle: 阿萨斯 permanent attack increase raises outgoing damage over the same soulless attack', () => {
  const withSoul = fixture('阿萨斯激活特效攻击力增加8%');
  const without = fixture(null);
  const a = stepBattle(withSoul.state, [1, 1], withSoul.data);
  const b = stepBattle(without.state, [1, 1], without.data);
  const dmgSoul = 1000 - foeOf(a).hp;
  const dmgBase = 1000 - foeOf(b).hp;
  assert.ok(dmgBase > 0);
  assert.ok(dmgSoul > dmgBase, `soul ${dmgSoul} vs base ${dmgBase}`);
});

test('battle: 能力提升 holder keeps the PP of a skill it uses; without the stage it pays PP', () => {
  const fx = fixture('自身处于能力提升时使用技能不消耗PP');
  fx.state.fighters[0].stages.atk = 1;
  const after = stepBattle(fx.state, [1, 3], fx.data);
  assert.equal(holderOf(after).moves[0].pp, 40, 'PP kept while raised');
  const plain = fixture('自身处于能力提升时使用技能不消耗PP');
  const after2 = stepBattle(plain.state, [1, 3], plain.data);
  assert.equal(holderOf(after2).moves[0].pp, 39, 'PP paid without the raise');
});

test('battle: burn windows: foe burned -> holder heals 1/3 max HP at round end; holder burned -> +50% damage', () => {
  const heal = fixture('当回合若对手处于烧伤状态，则当回合结束后自身恢复1/3最大HP', {holderHp: 500});
  heal.state.fighters[1].statuses = [{id: BURN, turns: 5}];
  const healed = stepBattle(heal.state, [3, 3], heal.data);
  assert.ok(holderOf(healed).hp >= 500 + 333, `holder hp ${holderOf(healed).hp}`);
  // Both sides burned in the same way; only the soul differs, so the comparison isolates the +50%.
  const boost = fixture('当回合若自身处于烧伤状态，则自身造成的伤害提升50%');
  boost.state.fighters[0].statuses = [{id: BURN, turns: 5}];
  const burned = stepBattle(boost.state, [1, 3], boost.data);
  const plainFx = fixture('当回合若自身处于烧伤状态，则自身造成的伤害提升50%', {soulOff: true});
  plainFx.state.fighters[0].statuses = [{id: BURN, turns: 5}];
  const plain = stepBattle(plainFx.state, [1, 3], plainFx.data);
  assert.ok(1000 - foeOf(burned).hp > 1000 - foeOf(plain).hp, `soul ${1000 - foeOf(burned).hp} vs off ${1000 - foeOf(plain).hp}`);
});
});

describe('soul-batch-29r2-single', () => {
const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Same fixture style as the other r2 test files: holder is monster 900 (with the soul), foe is monster 1.
function fixture(tips, {holderSpd = 150, holderHp = 1000, foeSpd = 100, foeAtk = 100} = {}) {
  const rows = tips == null ? [] : [{Id: 9001, petId: [900], tips}];
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 40, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = entry ? {mode: entry.support, id: entry.id} : {mode: 'off'};
  const state = createBattle({seed: 11, boss: 0, fighters: [
    {monsterId: 900, stats: {...stats, spd: holderSpd}, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats: {...stats, spd: foeSpd, atk: foeAtk}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]}, data);
  state.fighters[0].hp = holderHp;
  return {data, state, entry};
}

test('82 parse: single-battle-only clause is complete with the no-single-battle-effect family and no rules', () => {
  const r = compileSoulText('若击败中毒的对手，则下一个出场的对手也进入中毒状态');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, []);
  assert.ok(r.families.includes('no-single-battle-effect'));
  assert.deepEqual(r.assumptions ?? [], []);
});

test('103 parse: the single-battle half is skipped and the reflect half compiles as a model clause', () => {
  const r = compileSoulText('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{hook: 'onKo', op: 'reflectOwnStatus'}]);
  assert.ok(r.families.includes('no-single-battle-effect'));
  assert.ok(r.families.includes('death-reflect-status'));
  assert.ok(r.assumptions.includes(REFLECT_STATUS_ASSUMPTION));
});

test('103 battle: a poisoned holder that is KO-ed passes its poison to the foe', () => {
  const fx = fixture('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态', {holderSpd: 50, holderHp: 1, foeSpd: 150});
  fx.state.fighters[0].statuses = [{id: POISON, turns: 5}];
  const after = stepBattle(fx.state, [3, 1], fx.data);
  assert.equal(after.fighters[0].hp <= 0, true, 'holder is KO-ed');
  assert.ok(after.fighters[1].statuses.some(s => s.id === POISON), 'foe receives the reflected poison');
});

test('103 battle: without an abnormal status on the holder nothing is reflected', () => {
  const fx = fixture('死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态', {holderSpd: 50, holderHp: 1, foeSpd: 150});
  const after = stepBattle(fx.state, [3, 1], fx.data);
  assert.equal(after.fighters[0].hp <= 0, true);
  assert.equal((after.fighters[1].statuses ?? []).length, 0);
});
});

describe('soul-batch-29r2-tier', () => {
const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Batch 29 r2 (321): 免疫所有异常状态（boss免疫） is boss-tier (高级) immunity; a bypass note cannot pierce it.
test('321 parse: boss-tier immunity compiles to a tiered immuneStatus with its assumption', () => {
  const r = compileSoulText('免疫所有异常状态（boss免疫）');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{op: 'immuneStatus', tier: 'boss'}]);
  assert.ok(r.assumptions.includes(BOSS_TIER_IMMUNITY_ASSUMPTION));
  assert.throws(() => validateTraits([{op: 'immuneStatus', tier: 'high'}]), /免疫等级无效/);
});

test('321 battle rule: boss-tier immunity blocks status; a low-tier immunity is pierced by the bypass path', () => {
  const boss = compileSoulText('免疫所有异常状态（boss免疫）').rules;
  const low = [{op: 'immuneStatus'}];
  const holder = traits => ({traits, traitState: {}, hp: 100, maxHp: 100, stages: {}, statuses: []});
  const foe = {traits: [], traitState: {}, hp: 100, maxHp: 100};
  const battle = {round: 1, boss: 0};
  // Ordinary blocking: both tiers block.
  assert.equal(traitBlocks(holder(boss), foe, battle, 'status', POISON), true);
  assert.equal(traitBlocks(holder(low), foe, battle, 'status', POISON), true);
  // Bypass path (bossOnly): only the boss tier still blocks.
  assert.equal(traitBlocks(holder(boss), foe, battle, 'status', POISON, null, null, {bossOnly: true}), true);
  assert.equal(traitBlocks(holder(low), foe, battle, 'status', POISON, null, null, {bossOnly: true}), false);
});
});
