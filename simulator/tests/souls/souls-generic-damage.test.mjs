// Consolidated test suite: soul-batch-damage.test.mjs, soul-batch-29-damage.test.mjs, soul-batch-29r2-damage.test.mjs, soul-batch-29r2-lost-hp.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from '../../souls/compile.mjs';
import {buildSoulCatalog} from '../../souls/catalog.mjs';
import {INCOMING_SCOPE_ASSUMPTION, OUTGOING_SCOPE_ASSUMPTION, POWER_STACK_ASSUMPTION, PROBABILITY_ASSUMPTION, FOE_HP_ASSUMPTION, REFLECT_ASSUMPTION, UNTIMED_ASSUMPTION, UNTYPED_FIXED_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION, HIT_DAMAGE_ASSUMPTION, HIT_TIMING_ASSUMPTION, ALL_SKILL_ASSUMPTION, CRIT_FRACTION_ASSUMPTION, DAMAGE_HEAL_VALUE_ASSUMPTION} from '../../souls/grammar-damage.mjs';
import {createBattle, stepBattle, attackRollRaw, attackStat, defenseStat, stabMultiplier, cloneBattleState} from '../../engine.mjs';
import {expectedDamage} from '../../strategy.mjs';
import {expectedStepState} from '../../strategy-search.mjs';
import {applyStatusResult} from '../../statuses.mjs';
import {validateTraits, traitBlocks} from '../../traits/index.mjs';
import {CRIT_DAMAGE_ASSUMPTION, ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION, PP_REFUND_ASSUMPTION, FOE_HP_BASE_ASSUMPTION, FLAT_CUT_ASSUMPTION, ALL_DAMAGE_ASSUMPTION, DEF_IGNORE_ASSUMPTION, BOTH_DEFENSE_ASSUMPTION, PANEL_PCT_ASSUMPTION, POWER_FLOOR_ASSUMPTION, ONCE_TRIGGER_ASSUMPTION, GLYPH_ASSUMPTION} from '../../souls/grammar-damage-r2.mjs';
import {LOST_HP_POWER_ASSUMPTION} from '../../souls/grammar-final.mjs';

describe('soul-batch-damage', () => {
// Batch 3 damage-modifier souls: parsing, exact damage, conditions, probability, BOSS, strategy agreement, and unsupported leftovers.

const PET = 901, FOE = 902;
const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const MOVES = [
  {ID: 1, Name: '物攻', Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Category: 2, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '属性', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '物攻2', Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
let nextIconId = 9300;

// One soul on side 0 (the reflector / self) unless `who` moves it. Speed: side 0 faster unless `slow`.
function fixture(text, {seed = 11, boss = 0, hp, who = 0, mode, slow = false} = {}) {
  const Id = nextIconId++;
  const catalog = buildSoulCatalog([{Id, petId: [PET], tips: text}], []);
  const entry = catalog.definitions[0];
  const data = {soulCatalog: catalog, moves: MOVES.map(m => ({...m})), effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [PET, FOE].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = (mode ?? entry.support) === 'off' ? {mode: 'off'} : {mode: mode ?? entry.support, id: entry.id};
  const fighters = [
    {monsterId: PET, stats: {...BASE, spd: slow ? 50 : 150}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
    {monsterId: FOE, stats: {...BASE, spd: slow ? 150 : 50}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ];
  fighters[who].soul = soul;
  const initial = {seed, boss, fighters};
  const state = createBattle(initial, data);
  if (hp != null) state.fighters[who].hp = hp;
  return {data, initial, state, entry, catalog};
}
const lastHit = state => [...state.events].reverse().find(e => typeof e.roll === 'number');
// Exact attack damage from the logged roll: the same left-to-right arithmetic as engine.mjs. Attacker/defender are fighter indexes.
function expectedHit(state, data, hit, {attacker = 0, power = 100, outgoingMul = 1, incomingMul = 1} = {}) {
  const self = state.fighters[attacker], foe = state.fighters[1 - attacker];
  const physical = MOVES[0].Category === 1;
  const atk = attackStat(self, physical ? 'atk' : 'spAtk', foe), def = defenseStat(foe, physical ? 'def' : 'spDef', false, self);
  const same = stabMultiplier(self.type, MOVES[0].Type, data);
  const raw = attackRollRaw(self.level, power, atk, def, hit.factor, same, hit.roll, 1);
  let v = Math.max(1, Math.floor(raw));
  if (hit.crit) v = Math.floor(v * 2);
  if (outgoingMul !== 1) v = Math.floor(v * outgoingMul);
  if (incomingMul !== 1) {
    const scaled = Math.round(v * incomingMul * 1e9) / 1e9;
    v = incomingMul < 1 ? Math.ceil(scaled) : Math.floor(scaled);
  }
  return v;
}
const limitationWarnings = state => state.limitations.flatMap(l => l.warnings ?? []);

test('batch-3 phrases compile to the intended families with exact assumptions', () => {
  const incoming = compileSoulText('受到的伤害减少10%');
  assert.equal(incoming.supported, true);
  assert.deepEqual(incoming.families, ['incoming-damage-reduction']);
  assert.deepEqual(incoming.rules, [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -10}]);
  assert.deepEqual(incoming.assumptions, [INCOMING_SCOPE_ASSUMPTION]);
  assert.equal(compileSoulText('减少15%受到伤害').rules[0].pct, -15);
  assert.equal(compileSoulText('自身受到伤害减少30%').rules[0].pct, -30);

  const outgoing = compileSoulText('造成的伤害增加10%');
  assert.deepEqual(outgoing.families, ['outgoing-damage-increase']);
  assert.deepEqual(outgoing.rules, [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 10}]);
  assert.deepEqual(outgoing.assumptions, [OUTGOING_SCOPE_ASSUMPTION]);

  const power = compileSoulText('对手处于异常状态时威力翻倍');
  assert.deepEqual(power.families, ['power-multiplier']);
  assert.deepEqual(power.rules, [{hook: 'modifyOutgoing', if: [{op: 'hasStatus', who: 'foe', present: true}], then: [{op: 'mulPower', pct: 100}]}]);
  assert.deepEqual(power.assumptions, [POWER_STACK_ASSUMPTION]);

  const crit = compileSoulText('处于能力提升状态时，致命一击的概率提升8%');
  assert.deepEqual(crit.assumptions, []);
  assert.deepEqual(crit.rules[0].then, [{op: 'critBonus', pct: 8}]);

  const reflect = compileSoulText('反弹1/3受到的伤害给对手（boss无效）');
  assert.deepEqual(reflect.families, ['reflect-damage-fraction']);
  assert.deepEqual(reflect.assumptions, [REFLECT_ASSUMPTION]);
  assert.equal(reflect.rules[0].if[0].op, 'affectedBoss');
  assert.equal(reflect.rules[0].then[0].fractionOfDamage, 3);
  assert.equal(compileSoulText('反弹1/8伤害').rules[0].fractionOfDamage, 8);
});

test('catalog labels: complete for unambiguous rules, model for scope, stacking, probability and channel conventions', () => {
  const label = text => buildSoulCatalog([{Id: nextIconId++, petId: [PET], tips: text}], []).definitions[0];
  assert.equal(label('处于能力提升状态时，致命一击的概率提升8%').support, 'complete');
  assert.equal(label('血量低于1/2时,技能威力提升40%').support, 'complete');
  assert.equal(label('受到的伤害减少10%').support, 'model');
  assert.equal(label('对手处于异常状态时威力翻倍').support, 'model');
  assert.equal(label('每次使用攻击技能都有50%概率减少对手1/3当前体力（boss无效）').support, 'model');
  assert.equal(label('速度处于提升状态时，回合结束减少对手1/6最大HP').support, 'model');
  assert.ok(label('受到的伤害减少10%').assumptions.includes(INCOMING_SCOPE_ASSUMPTION));
  assert.ok(label('6%的概率使自己技能威力翻倍').assumptions.includes(PROBABILITY_ASSUMPTION));
  assert.ok(label('速度处于提升状态时，回合结束减少对手1/6最大HP').assumptions.includes(FOE_HP_ASSUMPTION));
});

test('mixed clauses with out-of-scope parts, missing timing, or the "all damage" scope stay unsupported', () => {
  for (const text of [
    '造成的伤害增加10%；限定效果：攻击时额外附加',
    '回合开始时受到的伤害减少10%',
    '减少对手1/6最大HP',
  ]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('model mode must be selected explicitly for the new model rules', () => {
  const x = fixture('受到的伤害减少10%');
  assert.throws(() => createBattle({...x.initial, fighters: [{...x.initial.fighters[0], soul: {mode: 'complete', id: x.entry.id}}, x.initial.fighters[1]]}, x.data), /对应模式/);
  assert.ok(limitationWarnings(x.state).some(w => w.includes('未注明范围')));
});

test('incoming reduction floors the attack after the roll, only for direct attacks', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const soul = fixture('受到的伤害减少10%', {seed, who: 0});
    const base = fixture('受到的伤害减少10%', {seed, who: 0, mode: 'off'});
    const hitSoul = stepBattle(soul.state, [3, 1], soul.data);
    const hitBase = stepBattle(base.state, [3, 1], base.data);
    const hit = lastHit(hitSoul);
    // Unified #41 pipeline applies REDUCE_PCT (mulIncoming) after crit doubling, matching engine.mjs.
    assert.equal(1000 - hitSoul.fighters[0].hp, expectedHit(soul.state, soul.data, hit, {attacker: 1, incomingMul: 0.9}), `seed ${seed}`);
    assert.equal(hitBase.fighters[0].hp, 1000 - lastHit(hitBase).damage, `seed ${seed}`);
  }
  // A status move from the foe deals no attack damage, so the attack-only reduction has nothing to act on.
  const status = fixture('受到的伤害减少10%');
  assert.equal(stepBattle(status.state, [3, 3], status.data).fighters[0].hp, 1000);
});

test('outgoing increase multiplies the attack roll before flooring', () => {
  for (const seed of [3, 4, 5, 6]) {
    const x = fixture('造成的伤害增加10%', {seed});
    const next = stepBattle(x.state, [1, 3], x.data);
    const hit = lastHit(next);
    assert.equal(hit.damage, expectedHit(x.state, x.data, hit, {outgoingMul: 1.1}), `seed ${seed}`);
    assert.equal(next.fighters[1].hp, 1000 - hit.damage);
  }
});

test('power doubling is conditional on the foe status and multiplies the roll before the crit step', () => {
  const on = fixture('对手处于异常状态时威力翻倍', {seed: 9});
  on.state.fighters[1].statuses = [{id: 1, turns: 3}];
  const hitOn = lastHit(stepBattle(on.state, [1, 3], on.data));
  assert.equal(hitOn.damage, expectedHit(on.state, on.data, hitOn, {power: 200}));

  const off = fixture('对手处于异常状态时威力翻倍', {seed: 9});
  const hitOff = lastHit(stepBattle(off.state, [1, 3], off.data));
  assert.equal(hitOff.damage, expectedHit(off.state, off.data, hitOff, {power: 100}));
  assert.ok(hitOn.damage > hitOff.damage);
});

test('foe-hp-based power doubling reads the foe HP fraction', () => {
  const low = fixture('对手体力低于1/3时自身技能威力翻倍', {seed: 4});
  low.state.fighters[1].hp = 300;
  const hitLow = lastHit(stepBattle(low.state, [1, 3], low.data));
  assert.equal(hitLow.damage, expectedHit(low.state, low.data, hitLow, {power: 200}));
  const high = fixture('对手体力低于1/3时自身技能威力翻倍', {seed: 4});
  high.state.fighters[1].hp = 400;
  const hitHigh = lastHit(stepBattle(high.state, [1, 3], high.data));
  assert.equal(hitHigh.damage, expectedHit(high.state, high.data, hitHigh, {power: 100}));
});

test('self-HP power boost applies a percent to the power (血量低于1/2时, 技能威力提升40%)', () => {
  const low = fixture('血量低于1/2时,技能威力提升40%', {seed: 5, hp: 400});
  const hitLow = lastHit(stepBattle(low.state, [1, 3], low.data));
  assert.equal(hitLow.damage, expectedHit(low.state, low.data, hitLow, {power: 100 * (1 + 40 / 100)}));
  const high = fixture('血量低于1/2时,技能威力提升40%', {seed: 5, hp: 600});
  const hitHigh = lastHit(stepBattle(high.state, [1, 3], high.data));
  assert.equal(hitHigh.damage, expectedHit(high.state, high.data, hitHigh, {power: 100}));
});

test('power doubling with a per-use chance is rolled on each use (about 6 percent)', () => {
  let doubled = 0, total = 400;
  for (let seed = 1; seed <= total; seed++) {
    const x = fixture('6%的概率使自己技能威力翻倍', {seed});
    const hit = lastHit(stepBattle(x.state, [1, 3], x.data));
    const twice = expectedHit(x.state, x.data, hit, {power: 200});
    const once = expectedHit(x.state, x.data, hit, {power: 100});
    if (twice !== once) {
      assert.ok(hit.damage === twice || hit.damage === once, `seed ${seed}`);
      if (hit.damage === twice) doubled++;
    }
  }
  assert.ok(doubled > 8 && doubled < 48, String(doubled));
});

test('crit-rate bonus applies only while self has a stat-up stage, as additive points', () => {
  const count = (text, {stage = false, mode} = {}) => {
    let crits = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const x = fixture(text, {seed, mode});
      if (stage) x.state.fighters[0].stages.spd = 1;
      const hit = lastHit(stepBattle(x.state, [1, 3], x.data));
      if (hit.crit) crits++;
    }
    return crits;
  };
  const withUp = count('处于能力提升状态时，致命一击的概率提升8%', {stage: true});
  const withoutUp = count('处于能力提升状态时，致命一击的概率提升8%');
  const plain = count('处于能力提升状态时，致命一击的概率提升8%', {mode: 'off'});
  assert.ok(withUp > withoutUp * 1.5, `${withUp} vs ${withoutUp}`);
  assert.ok(Math.abs(withoutUp - plain) < 25, `${withoutUp} vs ${plain}`);
});

test('reflect 1/3 returns floor(damage taken / 3) to the attacker, and not when BOSS', () => {
  const x = fixture('每次受到攻击都会反馈给对手1/3的伤害', {seed: 8, who: 0});
  const next = stepBattle(x.state, [3, 1], x.data);
  const hit = lastHit(next);
  assert.equal(next.fighters[0].hp, 1000 - hit.damage);
  assert.equal(next.fighters[1].hp, 1000 - Math.floor(hit.damage / 3));

  const boss = fixture('反弹1/3受到的伤害给对手（boss无效）', {seed: 8, who: 0, boss: 1});
  assert.equal(stepBattle(boss.state, [3, 1], boss.data).fighters[1].hp, 1000);
  const normal = fixture('反弹1/3受到的伤害给对手（boss无效）', {seed: 8, who: 0, boss: 0});
  const hitNormal = lastHit(stepBattle(normal.state, [3, 1], normal.data));
  assert.equal(stepBattle(normal.state, [3, 1], normal.data).fighters[1].hp, 1000 - Math.floor(hitNormal.damage / 3));
});

test('per-use foe-HP reduction takes 1/3 of the foe current HP after the attack, with a 50 percent chance', () => {
  let triggered = 0, total = 300;
  for (let seed = 1; seed <= total; seed++) {
    const x = fixture('每次使用攻击技能都有50%概率减少对手1/3当前体力(boss无效)', {seed});
    const next = stepBattle(x.state, [1, 3], x.data);
    const hit = lastHit(next);
    const after = 1000 - hit.damage;
    assert.ok(next.fighters[1].hp === after || next.fighters[1].hp === after - Math.floor(after / 3), `seed ${seed}`);
    if (next.fighters[1].hp !== after) triggered++;
  }
  assert.ok(triggered > 110 && triggered < 190, String(triggered));

  const boss = fixture('每次使用攻击技能都有50%概率减少对手1/3当前体力(boss无效)', {seed: 2, boss: 1});
  const hitBoss = lastHit(stepBattle(boss.state, [1, 3], boss.data));
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, 1000 - hitBoss.damage);
});

test('turn-end foe HP reduction needs the speed-up condition and takes 1/6 of max HP', () => {
  const on = fixture('速度处于提升状态时，回合结束减少对手1/6最大HP', {seed: 2});
  on.state.fighters[0].stages.spd = 1;
  const nextOn = stepBattle(on.state, [3, 3], on.data);
  assert.equal(nextOn.fighters[1].hp, 1000 - Math.floor(1000 / 6));
  assert.equal(nextOn.fighters[0].hp, 1000);
  const off = fixture('速度处于提升状态时，回合结束减少对手1/6最大HP', {seed: 2});
  assert.equal(stepBattle(off.state, [3, 3], off.data).fighters[1].hp, 1000);
  // Strategy projection of the same turn-end damage agrees with the engine.
  assert.equal(expectedStepState(on.state, [3, 3], on.data).fighters[1].hp, nextOn.fighters[1].hp);
});

test('strategy predicts incoming reduction, outgoing increase and power multipliers as the same multipliers on the roll', async () => {
  const inc = fixture('受到的伤害减少10%', {seed: 3});
  const incBase = fixture('受到的伤害减少10%', {seed: 3, mode: 'off'});
  const predSoul = expectedDamage(incBase.state.fighters[1], inc.state.fighters[0], MOVES[0], inc.data, inc.state);
  const predBase = expectedDamage(incBase.state.fighters[1], incBase.state.fighters[0], MOVES[0], incBase.data, incBase.state);
  assert.ok(Math.abs(predSoul.dealt - predBase.dealt * 0.9) < 1.5, `${predSoul.dealt} vs ${predBase.dealt}`);

  const out = fixture('造成的伤害增加10%', {seed: 3});
  const outBase = fixture('造成的伤害增加10%', {seed: 3, mode: 'off'});
  const pOut = expectedDamage(out.state.fighters[0], out.state.fighters[1], MOVES[0], out.data, out.state);
  const bOut = expectedDamage(outBase.state.fighters[0], outBase.state.fighters[1], MOVES[0], outBase.data, outBase.state);
  assert.ok(Math.abs(pOut.dealt - bOut.dealt * 1.1) < 1.5, `${pOut.dealt} vs ${bOut.dealt}`);

  const pw = fixture('对手处于异常状态时威力翻倍', {seed: 3});
  pw.state.fighters[1].statuses = [{id: 1, turns: 3}];
  const pwBase = fixture('对手处于异常状态时威力翻倍', {seed: 3, mode: 'off'});
  pwBase.state.fighters[1].statuses = [{id: 1, turns: 3}];
  const pPw = expectedDamage(pw.state.fighters[0], pw.state.fighters[1], MOVES[0], pw.data, pw.state);
  // The formula has a constant +2 before the power product, so compare with the same move at doubled power, not with 2x.
  const doubled = {...MOVES[0], Power: 200};
  const bPw = expectedDamage(pwBase.state.fighters[0], pwBase.state.fighters[1], doubled, pwBase.data, pwBase.state);
  assert.ok(Math.abs(pPw.dealt - bPw.dealt) < 1.5, `${pPw.dealt} vs ${bPw.dealt}`);
});

test('strategy predicts per-use foe-HP reduction and reflection with the engine rule', () => {
  const x = fixture('每次使用攻击技能都有50%概率减少对手1/3当前体力(boss无效)', {seed: 3});
  const base = fixture('每次使用攻击技能都有50%概率减少对手1/3当前体力(boss无效)', {seed: 3, mode: 'off'});
  const withSoul = expectedDamage(x.state.fighters[0], x.state.fighters[1], MOVES[0], x.data, x.state);
  const without = expectedDamage(base.state.fighters[0], base.state.fighters[1], MOVES[0], base.data, base.state);
  assert.equal(withSoul.dealt - without.dealt, Math.floor(((1000 - withSoul.strikeDamage) / 3) * 0.5));

  const r = fixture('每次受到攻击都会反馈给对手1/3的伤害', {seed: 3, who: 0});
  const pred = expectedDamage(r.state.fighters[1], r.state.fighters[0], MOVES[0], r.data, r.state);
  assert.equal(pred.recoil, Math.floor(pred.strikeDamage / 3));
});

test('incoming reduction has no BOSS clause, so it still applies in BOSS battles', () => {
  const x = fixture('受到的伤害减少10%', {seed: 5, boss: 1});
  const next = stepBattle(x.state, [3, 1], x.data);
  assert.equal(next.fighters[0].hp, 1000 - expectedHit(x.state, x.data, lastHit(next), {attacker: 1, incomingMul: 0.9}));
});
});

describe('soul-batch-29-damage', () => {
// Issue #29 step 2 damage souls: attack-linked riders, crit conditions, HP and strike-size thresholds.
// Parsing is asserted for every new form; a representative subset is also run through the engine and the strategy.

const PET = 931, FOE = 932;
const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const MOVES = [
  {ID: 1, Name: '物攻', Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Category: 2, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '属性', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '物攻2', Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
const BURN = 3, PARALYSIS = 5, SLEEP = 8;
let nextIconId = 9500;

// One soul on side `who` (0 = the soul holder PET, 1 = the foe). Speed: side 0 faster unless `slow`.
function fixture(text, {seed = 11, boss = 0, hp, who = 0, mode, slow = false} = {}) {
  const Id = nextIconId++;
  const catalog = buildSoulCatalog([{Id, petId: [PET], tips: text}], []);
  const entry = catalog.definitions[0];
  const data = {soulCatalog: catalog, moves: MOVES.map(m => ({...m})), effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [PET, FOE].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = (mode ?? entry.support) === 'off' ? {mode: 'off'} : {mode: mode ?? entry.support, id: entry.id};
  const fighters = [
    {monsterId: PET, stats: {...BASE, spd: slow ? 50 : 150}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
    {monsterId: FOE, stats: {...BASE, spd: slow ? 150 : 50}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ];
  fighters[who].soul = soul;
  const initial = {seed, boss, fighters};
  const state = createBattle(initial, data);
  if (hp != null) state.fighters[who].hp = hp;
  return {data, initial, state, entry, catalog};
}
const lastHit = state => [...state.events].reverse().find(e => typeof e.roll === 'number');
const hasStatus = (fighter, id) => (fighter.statuses ?? []).some(s => s.id === id);

// Exact attack damage from the logged roll, using the same arithmetic as engine.mjs.
function expectedHit(state, data, hit, {attacker = 0, power = 100, outgoingMul = 1} = {}) {
  const self = state.fighters[attacker], foe = state.fighters[1 - attacker];
  const atk = attackStat(self, 'atk', foe), def = defenseStat(foe, 'def', false, self);
  const same = stabMultiplier(self.type, MOVES[0].Type, data);
  const raw = attackRollRaw(self.level, power, atk, def, hit.factor, same, hit.roll, outgoingMul);
  let v = Math.max(1, Math.floor(raw));
  if (hit.crit) v = Math.floor(v * 2);
  return v;
}

test('new forms compile to the intended rules and assumptions', () => {
  const fixed = compileSoulText('每次攻击20%概率附加20点固定伤害');
  assert.deepEqual(fixed.families, ['attack-fixed-damage']);
  assert.deepEqual(fixed.rules, [{hook: 'afterAttack', op: 'dealDamage', target: 'foe', fixed: 20, channel: 'fixed', chance: 20}]);
  assert.deepEqual(fixed.assumptions, [PROBABILITY_ASSUMPTION]);

  // No timing word: an assumption is recorded and the fixed damage hangs on the attack.
  const paralysed = compileSoulText('若对手麻痹,附加150点固定伤害');
  assert.deepEqual(paralysed.rules, [{hook: 'afterAttack', if: [{op: 'hasStatus', who: 'foe', id: PARALYSIS, present: true}], then: [{op: 'dealDamage', target: 'foe', fixed: 150, channel: 'fixed'}]}]);
  assert.deepEqual(paralysed.assumptions, [UNTIMED_ASSUMPTION]);
  assert.equal(compileSoulText('对手处于烧伤状态时附加100点固定伤害').rules[0].if[0].id, BURN);
  // 100% prefix on a sleep condition is certain, not a probability.
  const sleep = compileSoulText('若对手处于睡眠状态，则100%附加100点固定伤害');
  assert.equal(sleep.rules[0].if[0].id, SLEEP);
  assert.equal(sleep.rules[0].then[0].chance, undefined);
  assert.deepEqual(compileSoulText('攻击附加100点固定伤害').assumptions, []);
  // Untyped wording is already handled by the existing timed grammar, whose note also states the timing.
  assert.deepEqual(compileSoulText('附加100点伤害').assumptions, [UNTYPED_FIXED_ASSUMPTION]);

  const strike = compileSoulText('若受到的攻击伤害大于350，则令对手烧伤');
  assert.deepEqual(strike.rules, [{hook: 'afterHit', if: [{op: 'strikeDamage', value: 350, compare: 'gt'}], then: [{op: 'inflict', target: 'foe', status: '烧伤', chance: 100}]}]);
  assert.deepEqual(strike.assumptions, [HIT_TIMING_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION]);

  const reflect = compileSoulText('每次受到伤害则反弹对手60点固定伤害');
  assert.deepEqual(reflect.rules, [{hook: 'afterDamage', op: 'dealDamage', target: 'foe', fixed: 60, channel: 'fixed'}]);
  assert.deepEqual(reflect.assumptions, [HIT_DAMAGE_ASSUMPTION]);

  const crit = compileSoulText('若打出致命一击则对手30%概率害怕');
  assert.deepEqual(crit.rules, [{hook: 'afterAttack', if: [{op: 'crit', value: true}], then: [{op: 'inflict', target: 'foe', status: '害怕', chance: 30}]}]);
  assert.deepEqual(crit.assumptions, [PROBABILITY_ASSUMPTION]);

  const bossLimited = compileSoulText('对手处于能力下降状态时，所有攻击技能有30%概率使对手麻痹（boss免疫)');
  // 2026-11-05 (#34「使用」包括 miss): 所有攻击技能 resolves on beforeSkill, gated to attack moves.
  assert.equal(bossLimited.rules[0].hook, 'beforeSkill');
  assert.deepEqual(bossLimited.rules[0].if, [{op: 'attackMove'}, {op: 'affectedBoss', value: 0}, {op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}]);
  assert.equal(bossLimited.rules[0].then[0].chance, 30);

  const skill = compileSoulText('所有技能有25%概率令对手麻痹（boss无效）;造成伤害的25%恢复自身体力');
  assert.deepEqual(skill.families, ['skill-status-inflict', 'attack-damage-heal']);
  assert.equal(skill.rules[0].hook, 'beforeSkill');
  assert.ok(skill.assumptions.includes(ALL_SKILL_ASSUMPTION));

  const fraction = compileSoulText('每次使用攻击技能都有50%概率降低对手1/5最大HP（boss无效）');
  assert.deepEqual(fraction.rules, [{hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dealDamage', target: 'foe', channel: 'percent', fractionOfMax: 5, chance: 50}]}]);
  assert.ok(fraction.assumptions.includes(FOE_HP_ASSUMPTION));

  assert.deepEqual(compileSoulText('每次使用攻击技能有50%概率消除对手回合类效果').rules, [{hook: 'afterAttack', op: 'clearEffect', target: 'foe', what: 'turnEffect', chance: 50}]);
  assert.deepEqual(compileSoulText('受到伤害双防+1').rules, [{hook: 'afterDamage', op: 'stage', target: 'self', stat: 'bothDefenses', delta: 1}]);

  const fractionCrit = compileSoulText('奥斯卡自身所有攻击技能的致命一击概率上升1/16');
  assert.deepEqual(fractionCrit.rules, [{hook: 'modifyOutgoing', op: 'critBonus', pct: 6.25}]);
  assert.deepEqual(fractionCrit.assumptions, [CRIT_FRACTION_ASSUMPTION]);

  // Monster names that prefix their own text are dropped; the rest is the same rule.
  assert.deepEqual(compileSoulText('混沌大天使 自身处于能力提升状态时，造成伤害的30%恢复自身体力').rules, compileSoulText('自身处于能力提升状态时，造成伤害的30%恢复自身体力').rules);
  assert.deepEqual(compileSoulText('神谕龙骑 满HP时造成的伤害提升10%').rules[0].if, [{op: 'hpBelow', who: 'self', percent: 100, compare: 'eq'}]);

  assert.deepEqual(compileSoulText('造成致命一击时恢复自身全部体力！').rules, [{hook: 'afterAttackDamage', if: [{op: 'crit', value: true}], then: [{op: 'heal', full: true}]}]);
  assert.deepEqual(compileSoulText('打出致命一击时恢复1/2最大HP').rules, [{hook: 'afterAttackDamage', if: [{op: 'crit', value: true}], then: [{op: 'heal', fraction: 2}]}]);
  assert.deepEqual(compileSoulText('若打出致命一击，则造成伤害值的30%恢复自身体力').assumptions, [DAMAGE_HEAL_VALUE_ASSUMPTION]);

  const boost = compileSoulText('自身处于能力提升时攻击技能威力提升50%;每次攻击造成伤害的50%恢复自身体力');
  assert.deepEqual(boost.families, ['power-boost', 'attack-damage-heal']);
  assert.deepEqual(boost.rules[1], {hook: 'afterAttackDamage', op: 'heal', ofDamage: 50});
});

test('forms outside the step-2 scope stay unsupported', () => {
  for (const text of [
    '若受到的攻击伤害大于350，则造成伤害的50%恢复自身体力', // strike-size condition pairs only with afterHit
    '先出手时一定概率造成双倍伤害',                       // undefined probability stays unsupported
    '受到的伤害大于400则伤害减少350点',
  ]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, false, text);
    assert.deepEqual(r.rules, [], text);
  }
});

test('the attack-linked fixed rider on a chance hits only when the roll passes and never flips the attack', () => {
  let hits = 0;
  for (let seed = 1; seed <= 30; seed += 1) {
    const soul = fixture('每次攻击20%概率附加20点固定伤害', {seed});
    const base = fixture('每次攻击20%概率附加20点固定伤害', {seed, mode: 'off'});
    const a = stepBattle(soul.state, [1, 1], soul.data);
    const b = stepBattle(base.state, [1, 1], base.data);
    const extra = b.fighters[1].hp - a.fighters[1].hp;
    assert.ok(extra === 0 || extra === 20, `seed ${seed}: ${extra}`);
    if (extra === 20) hits += 1;
  }
  assert.ok(hits > 0 && hits < 30, `hits ${hits}`);
});

test('paralysis-gated and burn-gated fixed damage adds exactly its value when the condition holds', () => {
  for (const [text, status, value] of [
    ['若对手麻痹,附加150点固定伤害', PARALYSIS, 150],
    ['对手处于烧伤状态时附加100点固定伤害', BURN, 100],
  ]) {
    const soul = fixture(text, {seed: 4});
    const base = fixture(text, {seed: 4, mode: 'off'});
    for (const x of [soul, base]) applyStatusResult(x.state.fighters[1], status, null, () => {}, x.state.fighters[0], () => 0.5);
    const a = stepBattle(soul.state, [1, 1], soul.data);
    const b = stepBattle(base.state, [1, 1], base.data);
    assert.equal(b.fighters[1].hp - a.fighters[1].hp, value, text);
  }
  // Without the condition the same attack adds nothing.
  const off = fixture('若对手麻痹,附加150点固定伤害', {seed: 4});
  const plain = fixture('若对手麻痹,附加150点固定伤害', {seed: 4, mode: 'off'});
  assert.equal(stepBattle(off.state, [1, 1], off.data).fighters[1].hp, stepBattle(plain.state, [1, 1], plain.data).fighters[1].hp);
});

test('a strike-size condition inflicts burn on the attacker only when the hit is large enough', () => {
  const big = fixture('若受到的攻击伤害大于10，则令对手烧伤', {seed: 3});
  const small = fixture('若受到的攻击伤害大于100000，则令对手烧伤', {seed: 3});
  // The soul holder is faster and uses a status move, so only the foe's attack lands.
  assert.ok(hasStatus(stepBattle(big.state, [3, 1], big.data).fighters[1], BURN));
  assert.ok(!hasStatus(stepBattle(small.state, [3, 1], small.data).fighters[1], BURN));
});

test('reflect of a fixed amount adds exactly 60 to the attacker', () => {
  const soul = fixture('每次受到伤害则反弹对手60点固定伤害', {seed: 3});
  const base = fixture('每次受到伤害则反弹对手60点固定伤害', {seed: 3, mode: 'off'});
  const a = stepBattle(soul.state, [3, 1], soul.data);
  const b = stepBattle(base.state, [3, 1], base.data);
  assert.equal(b.fighters[1].hp - a.fighters[1].hp, 60);
});

test('HP-full condition applies the outgoing multiplier only at full HP', () => {
  const full = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3});
  const fullNext = stepBattle(full.state, [1, 3], full.data);
  assert.equal(1000 - fullNext.fighters[1].hp, expectedHit(full.state, full.data, lastHit(fullNext), {outgoingMul: 1.1}));

  // Below full HP the condition is false, so the result matches the same battle with no soul.
  const hurt = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3, hp: 900});
  const hurtOff = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3, hp: 900, mode: 'off'});
  assert.equal(stepBattle(hurt.state, [1, 3], hurt.data).fighters[1].hp, stepBattle(hurtOff.state, [1, 3], hurtOff.data).fighters[1].hp);
});

test('crit-gated full heal and half-HP heal fire only on a critical hit', () => {
  let crits = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const full = fixture('造成致命一击时恢复自身全部体力', {seed, hp: 500});
    const next = stepBattle(full.state, [1, 3], full.data);
    const hit = lastHit(next);
    if (hit?.crit) {
      crits += 1;
      assert.equal(next.fighters[0].hp, 1000, `seed ${seed}`);
    } else {
      assert.equal(next.fighters[0].hp, 500, `seed ${seed}`);
    }
  }
  assert.ok(crits > 0);
  for (let seed = 1; seed <= 40; seed += 1) {
    const half = fixture('打出致命一击时恢复1/2最大HP', {seed, hp: 200});
    const next = stepBattle(half.state, [1, 3], half.data);
    assert.equal(next.fighters[0].hp, lastHit(next)?.crit ? 700 : 200, `seed ${seed}`);
  }
});

test('stage-up gated heal and chance fixed damage read the current stages and the attack result', () => {
  const x = fixture('自身处于能力提升时攻击技能威力提升50%;每次攻击造成伤害的50%恢复自身体力', {seed: 6, hp: 500});
  x.state.fighters[0].stages.atk = 1;
  const next = stepBattle(x.state, [1, 3], x.data);
  const hit = lastHit(next);
  assert.equal(next.fighters[0].hp, 500 + Math.floor(hit.damage * 50 / 100));
});

test('an attack-triggered fraction-of-max reduction is blocked by BOSS and applies on the rolled chance otherwise', () => {
  const boss = fixture('每次使用攻击技能都有50%概率降低对手1/5最大HP（boss无效）', {seed: 9, boss: 1});
  const bossBase = fixture('每次使用攻击技能都有50%概率降低对手1/5最大HP（boss无效）', {seed: 9, boss: 1, mode: 'off'});
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, stepBattle(bossBase.state, [1, 3], bossBase.data).fighters[1].hp);
  let applied = 0;
  for (let seed = 1; seed <= 30; seed += 1) {
    const x = fixture('每次使用攻击技能都有50%概率降低对手1/5最大HP（boss无效）', {seed});
    const base = fixture('每次使用攻击技能都有50%概率降低对手1/5最大HP（boss无效）', {seed, mode: 'off'});
    const extra = stepBattle(base.state, [1, 3], base.data).fighters[1].hp - stepBattle(x.state, [1, 3], x.data).fighters[1].hp;
    assert.ok(extra === 0 || extra === 200, `seed ${seed}: ${extra}`);
    if (extra === 200) applied += 1;
  }
  assert.ok(applied > 0 && applied < 30);
});

test('a stat-down gated paralysis chance is blocked by BOSS and needs the condition', () => {
  let paralysed = 0;
  for (let seed = 1; seed <= 20; seed += 1) {
    const x = fixture('对手处于能力下降状态时，所有攻击技能有30%概率使对手麻痹（boss免疫)', {seed});
    x.state.fighters[1].stages.spd = -1;
    const next = stepBattle(x.state, [1, 1], x.data);
    if (hasStatus(next.fighters[1], PARALYSIS)) paralysed += 1;
    const bossed = fixture('对手处于能力下降状态时，所有攻击技能有30%概率使对手麻痹（boss免疫)', {seed, boss: 1});
    bossed.state.fighters[1].stages.spd = -1;
    assert.ok(!hasStatus(stepBattle(bossed.state, [1, 1], bossed.data).fighters[1], PARALYSIS), `boss seed ${seed}`);
    // Without the stat-down condition the attack never inflicts paralysis.
    const plain = fixture('对手处于能力下降状态时，所有攻击技能有30%概率使对手麻痹（boss免疫)', {seed});
    assert.ok(!hasStatus(stepBattle(plain.state, [1, 1], plain.data).fighters[1], PARALYSIS), `plain seed ${seed}`);
  }
  assert.ok(paralysed > 0 && paralysed < 20);
});

test('strategy predicts the HP-full outgoing multiplier and the chance rider as the engine does on the expected value', () => {
  const full = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3});
  const base = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3, mode: 'off'});
  const pSoul = expectedDamage(full.state.fighters[0], full.state.fighters[1], MOVES[0], full.data, full.state);
  const pBase = expectedDamage(base.state.fighters[0], base.state.fighters[1], MOVES[0], base.data, base.state);
  assert.ok(Math.abs(pSoul.dealt - pBase.dealt * 1.1) < 1.5, `${pSoul.dealt} vs ${pBase.dealt}`);

  const hurt = fixture('神谕龙骑满HP时造成的伤害提升10%', {seed: 3, hp: 900});
  const pHurt = expectedDamage(hurt.state.fighters[0], hurt.state.fighters[1], MOVES[0], hurt.data, hurt.state);
  assert.equal(pHurt.dealt, pBase.dealt);

  // A 20% fixed rider adds its expected value: 20 x 20% = 4 on the strategy's damage estimate.
  const rider = fixture('每次攻击20%概率附加20点固定伤害', {seed: 3});
  const riderBase = fixture('每次攻击20%概率附加20点固定伤害', {seed: 3, mode: 'off'});
  const pRider = expectedDamage(rider.state.fighters[0], rider.state.fighters[1], MOVES[0], rider.data, rider.state);
  const bRider = expectedDamage(riderBase.state.fighters[0], riderBase.state.fighters[1], MOVES[0], riderBase.data, riderBase.state);
  assert.ok(Math.abs(pRider.dealt - bRider.dealt - 4) < 1e-9, `${pRider.dealt} vs ${bRider.dealt}`);
});
});

describe('soul-batch-29r2-damage', () => {
// Issue #29 round 2, group C (damage): parsing, engine behaviour and strategy approximation of the damage souls.
// Behaviour is compared with the same battle without the soul (mode 'off') on the same seed, so the battle RNG
// sequence is identical and any difference is the soul's own effect.

const PET = 931, FOE = 932;
const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const BURN = 3, POISON = 1, PARALYSIS = 5;
const MOVES = [
  {ID: 1, Name: '物攻', Category: 1, Power: 100, Type: 8, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Category: 2, Power: 100, Type: 8, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '属性', Category: 4, Power: 0, Type: 8, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '草攻', Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 5, Name: '天光烈袭', Category: 1, Power: 150, Type: 8, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 6, Name: '弱攻', Category: 1, Power: 40, Type: 8, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
let nextIconId = 9700;

// One soul on side `who` (0 = the soul holder PET, 1 = the foe). The holder is faster unless `slow`.
// `moves` is the four-move set of both fighters (the engine allows exactly four regular moves).
function fixture(text, {seed = 11, boss = 0, hp, foeHp, who = 0, mode, slow = false, holderStats = {}, foeStats = {}, moves = [1, 2, 3, 4]} = {}) {
  const Id = nextIconId++;
  const catalog = buildSoulCatalog([{Id, petId: [PET], tips: text}], []);
  const entry = catalog.definitions[0];
  const data = {
    soulCatalog: catalog, moves: MOVES.map(m => ({...m})), effects: [], types: [{id: 1, en: ['grass']}, {id: 8, en: ['normal']}],
    relations: [{type: 'grass', Opponent: [{type: 'normal', multiple: 1}]}, {type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [PET, FOE].map(ID => ({ID, DefName: String(ID), Type: 8, stats: BASE, regularMoveIds: [1, 2, 3, 4, 5, 6], fifthMoveIds: []})),
  };
  const soul = (mode ?? entry.support) === 'off' ? {mode: 'off'} : {mode: mode ?? entry.support, id: entry.id};
  const fighters = [
    {monsterId: PET, stats: {...BASE, spd: slow ? 50 : 150, ...holderStats}, moveIds: moves, soul: {mode: 'off'}},
    {monsterId: FOE, stats: {...BASE, spd: slow ? 150 : 50, ...foeStats}, moveIds: moves, soul: {mode: 'off'}},
  ];
  fighters[who].soul = soul;
  const state = createBattle({seed, boss, fighters}, data);
  if (hp != null) state.fighters[0].hp = hp;
  if (foeHp != null) state.fighters[1].hp = foeHp;
  return {data, state, entry};
}
const lastHit = state => [...state.events].reverse().find(e => typeof e.roll === 'number');
const hasStatus = (fighter, id) => (fighter.statuses ?? []).some(s => s.id === id);

// Damage of one hit from the logged roll (same arithmetic as the engine), with the crit doubling when the hit crit.
function rawHit(state, data, hit, {power = 100, def: defMul = 1, attacker = 0, moveId = 1} = {}) {
  const self = state.fighters[attacker], foe = state.fighters[1 - attacker];
  const move = data.moves.find(m => m.ID === moveId);
  const category = move.Category;
  const atk = attackStat(self, category === 1 ? 'atk' : 'spAtk', foe);
  const def = defenseStat(foe, category === 1 ? 'def' : 'spDef', false, self) * defMul;
  const same = stabMultiplier(self.type, move.Type, data);
  const pre = Math.max(1, Math.floor(attackRollRaw(self.level, power, atk, def, hit.factor, same, hit.roll, 1)));
  return hit.crit ? Math.floor(pre * 2) : pre;
}

test('new forms compile to the intended rules and assumptions', () => {
  assert.deepEqual(compileSoulText('致命一击造成的伤害提升10%').rules, [{hook: 'modifyOutgoing', op: 'critDamage', pct: 10}]);
  assert.deepEqual(compileSoulText('致命一击造成的伤害提升20%').assumptions, [CRIT_DAMAGE_ASSUMPTION]);

  const turnEnd = compileSoulText('自身受到的伤害不足250，则战斗阶段结束时对手有30%概率流血');
  assert.deepEqual(turnEnd.rules, [{hook: 'turnEnd', if: [{op: 'roundDamageTaken', value: 250, compare: 'lt'}], then: [{op: 'inflict', target: 'foe', status: '流血', chance: 30}]}]);
  assert.deepEqual(turnEnd.assumptions, [ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION]);

  const heal = compileSoulText('若对手造成的伤害超过300则恢复200HP；50%的概率使用技能不消耗PP');
  assert.deepEqual(heal.rules, [
    {hook: 'afterHit', if: [{op: 'strikeDamage', value: 300, compare: 'gt'}], then: [{op: 'heal', flat: 200}]},
    {hook: 'skillCast', op: 'refundPP', chance: 50},
  ]);
  assert.ok(heal.assumptions.includes(PP_REFUND_ASSUMPTION) && heal.assumptions.includes(STRIKE_DAMAGE_ASSUMPTION) && heal.assumptions.includes(PROBABILITY_ASSUMPTION));

  assert.deepEqual(compileSoulText('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果').rules, [{hook: 'modifyIncoming',
    if: [{op: 'incomingCompare', value: 400, compare: 'gt'}], then: [{op: 'flatIncoming', n: 350}, {op: 'clearEffect', target: 'foe', what: 'turnEffect'}]}]);
  assert.ok(compileSoulText('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果').assumptions.includes(FLAT_CUT_ASSUMPTION));

  const ratio = compileSoulText('若造成伤害小于对手体力的1/2,则追加250点固定伤害;若伤害大于对手体力1/2,则造成伤害的50%恢复自身体力');
  assert.deepEqual(ratio.rules, [
    {hook: 'afterAttack', if: [{op: 'dealtVsFoeHp', fraction: 2, compare: 'lt'}], then: [{op: 'dealDamage', target: 'foe', fixed: 250, channel: 'fixed'}]},
    {hook: 'afterAttackDamage', if: [{op: 'dealtVsFoeHp', fraction: 2, compare: 'gt'}], then: [{op: 'heal', ofDamage: 50}]},
  ]);
  assert.ok(ratio.assumptions.includes(FOE_HP_BASE_ASSUMPTION));
  // The partner (伙伴特性) wording is read as the same permanent rider.
  assert.deepEqual(compileSoulText('伙伴特性 若造成伤害小于对手体力的1/2,则追加350点固定伤害;若伤害大于对手体力1/2,则造成伤害的60%恢复自身体力').rules,
    [...compileSoulText('若造成伤害小于对手体力的1/2,则追加350点固定伤害').rules, ...compileSoulText('若伤害大于对手体力1/2,则造成伤害的60%恢复自身体力').rules]);

  assert.deepEqual(compileSoulText('受到所有伤害减少5%').rules, [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -5}, {hook: 'modifyDamage', op: 'mulIncoming', pct: -5}]);
  assert.ok(compileSoulText('受到所有伤害减少5%').assumptions.includes(ALL_DAMAGE_ASSUMPTION));
  assert.deepEqual(compileSoulText('草系技能威力提升5%').rules, [{hook: 'modifyOutgoing', if: [{op: 'moveType', value: 1}], then: [{op: 'mulPower', pct: 5}]}]);
  assert.deepEqual(compileSoulText('天光烈袭威力提升至160').rules, [{hook: 'modifyOutgoing', if: [{op: 'moveName', value: '天光烈袭'}], then: [{op: 'powerAtLeast', value: 160}]}]);
  assert.ok(compileSoulText('天光烈袭威力提升至160').assumptions.includes(POWER_FLOOR_ASSUMPTION));
  assert.deepEqual(compileSoulText('自身的双防能力值提升30%').rules, [{op: 'permanentStatPct', bonus: {def: 30, spDef: 30}}]);
  assert.ok(compileSoulText('自身的双防能力值提升30%').assumptions.includes(PANEL_PCT_ASSUMPTION));
  assert.deepEqual(compileSoulText('无视对手20%的防御属性（boss无效）').rules, [{hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'ignoreFoeDef', pct: 20}]}]);
  assert.ok(compileSoulText('无视对手20%的防御属性').assumptions.includes(DEF_IGNORE_ASSUMPTION));
  assert.deepEqual(compileSoulText('攻击附加对手双防值之和30%的固定伤害').rules, [{hook: 'afterAttack', op: 'dealFixedScaled', source: 'foeBothDefenses', pct: 30}]);
  assert.ok(compileSoulText('攻击附加对手双防值之和30%的固定伤害').assumptions.includes(BOTH_DEFENSE_ASSUMPTION));
  assert.ok(compileSoulText('若对手处于能力提升状态则自身免疫异常状>态').assumptions.includes(GLYPH_ASSUMPTION));
  assert.ok(compileSoulText('首次登场时2回合内若受到致命伤害，则保留1点体力，同时消除对手能力提升和回合类效果（触发一次）').assumptions.includes(ONCE_TRIGGER_ASSUMPTION));
});

test('unbounded / undefined damage and recovery wordings stay unsupported', () => {
  for (const text of [
    '恢复能力随未知层数翻倍',
    '每回合若自身的未知状态触发，则自身受到的伤害不会超过270',
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('boss qualifiers written as their own clause fold into the clauses they qualify', () => {
  const fixed = compileSoulText('使用物理攻击追加120点固定伤害,|使用特殊攻击恢复250点固定HP;（固定伤害对boss无效,回血对boss有效）');
  assert.equal(fixed.supported, true);
  const fixedRule = fixed.rules.find(r => JSON.stringify(r).includes('"fixed":120'));
  assert.deepEqual(fixedRule.if, [{op: 'affectedBoss', value: 0}]);
  assert.deepEqual(fixedRule.then[0].if, [{op: 'moveCategory', value: 1}]);
  const healRule = fixed.rules.find(r => JSON.stringify(r).includes('"flat":250'));
  assert.equal(JSON.stringify(healRule).includes('affectedBoss'), false);
  // The standalone qualifier also applies to every earlier clause of the same soul.
  const scoped = compileSoulText('每次受到攻击的40%转化为自身HP;若对手处于能力提升状态则自身免疫异常状态;（boss无效）');
  assert.equal(scoped.supported, true);
  assert.ok(scoped.rules.every(r => JSON.stringify(r).includes('affectedBoss')));
});

test('the validators reject out-of-range values and accept the new hooks', () => {
  validateTraits([{hook: 'modifyDamage', op: 'mulIncoming', pct: -5}, {hook: 'skillCast', op: 'refundPP', chance: 50}]);
  assert.throws(() => validateTraits([{hook: 'skillCast', op: 'refundPP', chance: 150}]));
  assert.throws(() => validateTraits([{hook: 'modifyOutgoing', op: 'ignoreFoeDef', pct: 120}]));
  assert.throws(() => validateTraits([{hook: 'modifyOutgoing', op: 'critDamage', pct: -1}]));
  assert.throws(() => validateTraits([{hook: 'afterHit', if: [{op: 'dealtVsFoeHp', fraction: 0, compare: 'lt'}], then: [{op: 'heal', flat: 1}]}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', if: [{op: 'roundDamageTaken', value: -1, compare: 'lt'}], then: [{op: 'heal', flat: 1}]}]));
  assert.throws(() => validateTraits([{hook: 'modifyOutgoing', if: [{op: 'moveType', value: 0}], then: [{op: 'mulPower', pct: 5}]}]));
  assert.throws(() => validateTraits([{op: 'permanentStatPct', bonus: {hp: 30}}]));
});

test('crit damage multiplier: 200% plus the soul points, applied after the crit roll', () => {
  for (const [text, pct] of [['致命一击造成的伤害提升10%', 10], ['致命一击造成的伤害提升20%', 20]]) {
    for (let seed = 1; seed <= 6; seed += 1) {
      const base = fixture('100%打出致命一击', {seed});
      const soul = fixture(`100%打出致命一击;${text}`, {seed});
      const a = stepBattle(base.state, [1, 3], base.data);
      const b = stepBattle(soul.state, [1, 3], soul.data);
      const plain = 1000 - a.fighters[1].hp;
      const boosted = 1000 - b.fighters[1].hp;
      assert.equal(lastHit(a).crit, true, `seed ${seed} crits`);
      // The pre-crit value is recovered as half of the x2 result; the boosted crit is floor(v * (200+pct) / 100).
      assert.equal(boosted, Math.floor((plain / 2) * (200 + pct) / 100), `${text} seed ${seed}`);
    }
  }
});

test('turn-end status depends on the holder damage taken this round', () => {
  const BLEED = 4;
  // Weak foe attacks: the holder takes under 250, so the 30% roll happens and bleed lands on some seeds.
  let bled = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const soul = fixture('自身受到的伤害不足250，则战斗阶段结束时对手有30%概率流血', {seed});
    const next = stepBattle(soul.state, [3, 1], soul.data);
    assert.ok(next.fighters[0].roundDmg.n < 250, `seed ${seed} weak`);
    if (hasStatus(next.fighters[1], BLEED)) bled += 1;
  }
  assert.ok(bled > 0 && bled < 60, `bled ${bled}`);
  // A heavy foe hit pushes the holder over 250: the status never lands.
  for (let seed = 1; seed <= 20; seed += 1) {
    const soul = fixture('自身受到的伤害不足250，则战斗阶段结束时对手有30%概率流血', {seed, foeStats: {atk: 400}});
    const next = stepBattle(soul.state, [3, 1], soul.data);
    assert.ok(next.fighters[0].roundDmg.n >= 250, `seed ${seed} heavy`);
    assert.ok(!hasStatus(next.fighters[1], BLEED), `seed ${seed}`);
  }
});

test('heal after a heavy hit, and PP is refunded on half of the uses', () => {
  const soul = fixture('若对手造成的伤害超过300则恢复200HP；50%的概率使用技能不消耗PP', {seed: 3, hp: 1000, foeStats: {atk: 500}});
  const next = stepBattle(soul.state, [3, 1], soul.data);
  const dmg = lastHit(next).damage;
  assert.ok(dmg > 300, `dmg ${dmg}`);
  assert.equal(next.fighters[0].hp, Math.min(1000, 1000 - dmg + 200));
  // Under 300 the heal does not fire.
  const weak = fixture('若对手造成的伤害超过300则恢复200HP；50%的概率使用技能不消耗PP', {seed: 3, hp: 1000});
  const weakNext = stepBattle(weak.state, [3, 1], weak.data);
  assert.equal(weakNext.fighters[0].hp, 1000 - lastHit(weakNext).damage);

  const seen = new Set();
  for (let seed = 1; seed <= 40; seed += 1) {
    const refund = fixture('50%的概率使用技能不消耗PP', {seed});
    const plain = fixture('50%的概率使用技能不消耗PP', {seed, mode: 'off'});
    const pp = state => state.fighters[0].moves.find(m => m.id === 1).pp;
    const a = stepBattle(refund.state, [1, 3], refund.data);
    const b = stepBattle(plain.state, [1, 3], plain.data);
    assert.equal(pp(b), 19, 'without the soul the use costs one PP');
    assert.ok(pp(a) === 19 || pp(a) === 20, `seed ${seed}: ${pp(a)}`);
    seen.add(pp(a));
  }
  assert.deepEqual([...seen].sort(), [19, 20]);
});

test('all-damage reduction covers poison ticks (fixed-channel HP loss) at 5%', () => {
  for (let seed = 1; seed <= 4; seed += 1) {
    const soul = fixture('受到所有伤害减少5%', {seed});
    const base = fixture('受到所有伤害减少5%', {seed, mode: 'off'});
    for (const x of [soul, base]) applyStatusResult(x.state.fighters[0], POISON, null, () => {}, x.state.fighters[1], () => 0.5);
    const a = stepBattle(soul.state, [3, 3], soul.data);
    const b = stepBattle(base.state, [3, 3], base.data);
    const loss = 1000 - b.fighters[0].hp;
    assert.ok(loss > 0, 'poison ticks');
    assert.equal(1000 - a.fighters[0].hp, Math.floor(loss * 0.95), `seed ${seed}`);
  }
});

test('all-damage reduction on attack hits uses the attack multiplier once', () => {
  let checked = 0;
  for (let seed = 1; seed <= 12; seed += 1) {
    const soul = fixture('受到所有伤害减少5%', {seed});
    const base = fixture('受到所有伤害减少5%', {seed, mode: 'off'});
    const a = stepBattle(soul.state, [3, 1], soul.data);
    const b = stepBattle(base.state, [3, 1], base.data);
    // The attack reduction runs before the crit doubling, so the check is exact on a non-crit hit.
    if (lastHit(b).crit) continue;
    checked += 1;
    const plainHit = 1000 - b.fighters[0].hp;
    assert.equal(1000 - a.fighters[0].hp, Math.ceil(Math.round(plainHit * 0.95 * 1e9) / 1e9), `seed ${seed}`);
  }
  assert.ok(checked > 0);
});

test('power of grass moves rises by 5%, other types are unchanged', () => {
  const grass = fixture('草系技能威力提升5%', {seed: 2});
  const grassBase = fixture('草系技能威力提升5%', {seed: 2, mode: 'off'});
  const next = stepBattle(grass.state, [4, 3], grass.data);
  const plainNext = stepBattle(grassBase.state, [4, 3], grassBase.data);
  const hit = lastHit(next);
  assert.equal(1000 - next.fighters[1].hp, rawHit({...grass.state, events: []}, grass.data, hit, {power: 100 * (1 + 5 / 100), moveId: 4}));
  assert.ok(1000 - next.fighters[1].hp > 1000 - plainNext.fighters[1].hp);

  const normal = fixture('草系技能威力提升5%', {seed: 2});
  const normalBase = fixture('草系技能威力提升5%', {seed: 2, mode: 'off'});
  assert.equal(stepBattle(normal.state, [1, 3], normal.data).fighters[1].hp, stepBattle(normalBase.state, [1, 3], normalBase.data).fighters[1].hp);
});

test('a named move reaches the power floor of 160 (the move has 150 base power)', () => {
  const moves = [5, 2, 3, 4];
  const soul = fixture('天光烈袭威力提升至160', {seed: 6, moves});
  const base = fixture('天光烈袭威力提升至160', {seed: 6, mode: 'off', moves});
  const next = stepBattle(soul.state, [5, 3], soul.data);
  const plain = stepBattle(base.state, [5, 3], base.data);
  const hit = lastHit(next);
  assert.equal(1000 - next.fighters[1].hp, rawHit({...soul.state, events: []}, soul.data, hit, {power: 160, moveId: 5}));
  assert.equal(1000 - plain.fighters[1].hp, rawHit({...base.state, events: []}, base.data, lastHit(plain), {power: 150, moveId: 5}));
  // Another move (the special attack, move 2) keeps its own power.
  const other = fixture('天光烈袭威力提升至160', {seed: 6, moves});
  const otherBase = fixture('天光烈袭威力提升至160', {seed: 6, mode: 'off', moves});
  assert.equal(stepBattle(other.state, [2, 3], other.data).fighters[1].hp, stepBattle(otherBase.state, [2, 3], otherBase.data).fighters[1].hp);
});

test('the panel gains 30% on both defences at battle start, rounded down', () => {
  const soul = fixture('自身的双防能力值提升30%', {seed: 1});
  assert.equal(soul.state.fighters[0].stats.def, 130);
  assert.equal(soul.state.fighters[0].stats.spDef, 130);
  assert.equal(soul.state.fighters[0].stats.atk, 100);
  assert.equal(soul.state.fighters[1].stats.def, 100);
  const odd = fixture('自身的双防能力值提升30%', {seed: 1, holderStats: {def: 111}});
  assert.equal(odd.state.fighters[0].stats.def, Math.floor(111 * 1.3));
});

test('defence ignore lowers the foe defence by the percent, except against a boss', () => {
  let checked = 0;
  for (let seed = 1; seed <= 10; seed += 1) {
    const soul = fixture('无视对手20%的防御属性（boss无效）', {seed});
    const base = fixture('无视对手20%的防御属性（boss无效）', {seed, mode: 'off'});
    const next = stepBattle(soul.state, [1, 3], soul.data);
    const plain = stepBattle(base.state, [1, 3], base.data);
    const hit = lastHit(next);
    if (hit.crit) continue;
    checked += 1;
    assert.equal(1000 - next.fighters[1].hp, rawHit({...soul.state, events: []}, soul.data, hit, {def: 0.8}));
    assert.ok(1000 - next.fighters[1].hp >= 1000 - plain.fighters[1].hp);
  }
  assert.ok(checked > 0);
  const boss = fixture('无视对手20%的防御属性（boss无效）', {seed: 4, boss: 1});
  const bossBase = fixture('无视对手20%的防御属性（boss无效）', {seed: 4, boss: 1, mode: 'off'});
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, stepBattle(bossBase.state, [1, 3], bossBase.data).fighters[1].hp);
});

test('fixed damage equal to 30% of the foe defence sum lands on each attack', () => {
  const soul = fixture('攻击附加对手双防值之和30%的固定伤害', {seed: 8});
  const base = fixture('攻击附加对手双防值之和30%的固定伤害', {seed: 8, mode: 'off'});
  const a = stepBattle(soul.state, [1, 3], soul.data);
  const b = stepBattle(base.state, [1, 3], base.data);
  assert.equal((1000 - a.fighters[1].hp) - (1000 - b.fighters[1].hp), Math.floor((100 + 100) * 30 / 100));
});

test('threshold fixed damage adds 250 when the hit is under half of the foe HP, and heal when over half', () => {
  const low = fixture('若造成伤害小于对手体力的1/2,则追加250点固定伤害', {seed: 3});
  const lowBase = fixture('若造成伤害小于对手体力的1/2,则追加250点固定伤害', {seed: 3, mode: 'off'});
  const a = stepBattle(low.state, [1, 3], low.data);
  const b = stepBattle(lowBase.state, [1, 3], lowBase.data);
  assert.equal((1000 - a.fighters[1].hp) - (1000 - b.fighters[1].hp), 250);

  // The foe has 100 HP: the hit is over half of it, so the holder heals half of the damage it dealt.
  const high = fixture('若伤害大于对手体力1/2,则造成伤害的50%恢复自身体力', {seed: 3, hp: 500, foeHp: 100});
  const next = stepBattle(high.state, [1, 3], high.data);
  const dealt = lastHit(next).damage;
  assert.ok(dealt > 50 && dealt <= 100, `dealt ${dealt}`);
  assert.equal(next.fighters[0].hp, 500 + Math.floor(dealt * 50 / 100));
});

test('partner threshold riders behave like the plain riders', () => {
  const soul = fixture('伙伴特性 若造成伤害小于对手体力的1/2,则追加350点固定伤害', {seed: 3});
  const base = fixture('若造成伤害小于对手体力的1/2,则追加350点固定伤害', {seed: 3});
  assert.equal(stepBattle(soul.state, [1, 3], soul.data).fighters[1].hp, stepBattle(base.state, [1, 3], base.data).fighters[1].hp);
});

test('after the first-turn lethal hit the holder survives once and clears the foe boosts', () => {
  const soul = fixture('首次登场时2回合内若受到致命伤害，则保留1点体力，同时消除对手能力提升和回合类效果（触发一次）', {seed: 4, foeStats: {atk: 5000}});
  soul.state.fighters[1].stages.atk = 2;
  const first = stepBattle(soul.state, [3, 1], soul.data);
  assert.equal(first.fighters[0].hp, 1, 'the lethal hit leaves 1 HP');
  assert.equal(first.fighters[1].stages.atk, 0, 'foe attack boost cleared by the survive');
  const second = stepBattle(first, [3, 1], soul.data);
  assert.equal(second.fighters[0].hp, 0, 'the once-only survive is spent');
});

test('turn-end heal returns half of the missing HP', () => {
  const soul = fixture('每次战斗阶段结束时，恢复自身已损失血量的50%（死亡则不恢复）', {seed: 2, hp: 500});
  const next = stepBattle(soul.state, [3, 3], soul.data);
  assert.equal(next.fighters[0].hp, 750);
});

test('a hit is reduced by the holder percent-of-hit heal, and status is blocked only while the foe has a stat boost', () => {
  const soul = fixture('每次受到攻击的40%转化为自身HP;若对手处于能力提升状态则自身免疫异常状态（boss无效）', {seed: 5, hp: 500});
  const next = stepBattle(soul.state, [3, 1], soul.data);
  const dealt = lastHit(next).damage;
  assert.equal(next.fighters[0].hp, 500 - dealt + Math.floor(dealt * 40 / 100));

  const id = BURN;
  const holder = fixture('若对手处于能力提升状态则自身免疫异常状态（boss无效）', {seed: 5});
  assert.equal(traitBlocks(holder.state.fighters[0], holder.state.fighters[1], holder.state, 'status', id), false);
  holder.state.fighters[1].stages.atk = 1;
  assert.equal(traitBlocks(holder.state.fighters[0], holder.state.fighters[1], holder.state, 'status', id), true);
  const bossHolder = fixture('若对手处于能力提升状态则自身免疫异常状态（boss无效）', {seed: 5, boss: 1});
  bossHolder.state.fighters[1].stages.atk = 1;
  assert.equal(traitBlocks(bossHolder.state.fighters[0], bossHolder.state.fighters[1], bossHolder.state, 'status', id), false);
});

test('physical attack adds fixed damage (not vs boss), special attack heals 250', () => {
  const soul = fixture('使用物理攻击追加120点固定伤害,|使用特殊攻击恢复250点固定HP;（固定伤害对BOSS无效,回血对BOSS有效）', {seed: 3});
  const base = fixture('攻击特攻等于较高的一项', {seed: 3, mode: 'off'});
  const a = stepBattle(soul.state, [1, 3], soul.data);
  const b = stepBattle(base.state, [1, 3], base.data);
  assert.equal((1000 - a.fighters[1].hp) - (1000 - b.fighters[1].hp), 120);

  const boss = fixture('使用物理攻击追加120点固定伤害,|使用特殊攻击恢复250点固定HP;（固定伤害对BOSS无效,回血对BOSS有效）', {seed: 3, boss: 1});
  const bossBase = fixture('攻击特攻等于较高的一项', {seed: 3, boss: 1, mode: 'off'});
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, stepBattle(bossBase.state, [1, 3], bossBase.data).fighters[1].hp);

  const special = fixture('使用物理攻击追加120点固定伤害,|使用特殊攻击恢复250点固定HP;（固定伤害对BOSS无效,回血对BOSS有效）', {seed: 3, hp: 500});
  assert.equal(stepBattle(special.state, [2, 3], special.data).fighters[0].hp, 750);
});

test('attack-hit reduction on a large hit (flat 350, pre-crit threshold 400) and no change on a small hit', () => {
  for (let seed = 1; seed <= 8; seed += 1) {
    const soul = fixture('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果', {seed, holderStats: {hp: 5000}, foeStats: {atk: 1000}});
    const base = fixture('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果', {seed, holderStats: {hp: 5000}, foeStats: {atk: 1000}, mode: 'off'});
    const a = stepBattle(soul.state, [3, 1], soul.data);
    const b = stepBattle(base.state, [3, 1], base.data);
    const plain = 5000 - b.fighters[0].hp;
    const cut = 5000 - a.fighters[0].hp;
    assert.equal(plain - cut, Math.min(350, plain), `seed ${seed}`);
  }
  const small = fixture('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果', {seed: 2, moves: [6, 2, 3, 4]});
  const smallBase = fixture('受到伤害大于400,则本次伤害减少350点且消除对手回合类效果', {seed: 2, mode: 'off', moves: [6, 2, 3, 4]});
  assert.equal(stepBattle(small.state, [6, 3], small.data).fighters[0].hp, stepBattle(smallBase.state, [6, 3], smallBase.data).fighters[0].hp);
});

test('the holder keeps round damage in clones and in the strategy transition', () => {
  const soul = fixture('自身受到的伤害不足250，则战斗阶段结束时对手有30%概率流血', {seed: 3});
  const next = stepBattle(soul.state, [3, 1], soul.data);
  const copy = cloneBattleState(next);
  assert.deepEqual(copy.fighters[0].roundDmg, next.fighters[0].roundDmg);
  assert.notEqual(copy.fighters[0].roundDmg, next.fighters[0].roundDmg);
  const expected = expectedStepState(soul.state, [3, 1], soul.data);
  assert.equal(expected.fighters[0].roundDmg.r, expected.round);
  assert.ok(expected.fighters[0].roundDmg.n >= 0);
});

test('strategy approximation applies defence ignore and the grass boost', () => {
  const soul = fixture('无视对手20%的防御属性（boss无效）', {seed: 3});
  const base = fixture('无视对手20%的防御属性（boss无效）', {seed: 3, mode: 'off'});
  const move = soul.data.moves.find(m => m.ID === 1);
  const withSoul = expectedDamage(soul.state.fighters[0], soul.state.fighters[1], move, soul.data, soul.state);
  const withoutSoul = expectedDamage(base.state.fighters[0], base.state.fighters[1], move, base.data, base.state);
  assert.ok(withSoul.strikeDamage > withoutSoul.strikeDamage);

  const grass = fixture('草系技能威力提升5%', {seed: 3});
  const grassBase = fixture('草系技能威力提升5%', {seed: 3, mode: 'off'});
  const grassMove = grass.data.moves.find(m => m.ID === 4);
  assert.ok(expectedDamage(grass.state.fighters[0], grass.state.fighters[1], grassMove, grass.data, grass.state).strikeDamage
    > expectedDamage(grassBase.state.fighters[0], grassBase.state.fighters[1], grassMove, grassBase.data, grassBase.state).strikeDamage);
});
});

describe('soul-batch-29r2-lost-hp', () => {
const TEXT = '每回合恢复150点体力;体力每损失1%,技能伤害提提升1%;|体力低于1/2后,体力每损失1%,技能伤害提升2%';

// Same fixture style as the other r2 test files: holder is monster 900 (with the soul), foe is monster 1.
function fixture(tips, {holderHp = 1000} = {}) {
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
    {monsterId: 900, stats, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]}, data);
  state.fighters[0].hp = holderHp;
  return {data, state, entry};
}

test('362 parse: both 损失 clauses and the per-turn heal compile; the whole soul is a model entry', () => {
  const full = compileSoulText(TEXT);
  assert.equal(full.supported, true);
  assert.ok(full.assumptions.includes(LOST_HP_POWER_ASSUMPTION));
  const first = compileSoulText('体力每损失1%,技能伤害提提升1%');
  assert.deepEqual(first.rules, [{hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 1, from: 0, to: 50}]);
  const second = compileSoulText('体力低于1/2后,体力每损失1%,技能伤害提升2%');
  assert.deepEqual(second.rules, [{hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 2, from: 50, to: 100}]);
});

test('362 battle: no bonus at full HP; the segmented bonus grows with lost HP', () => {
  const base = fixture(null);
  const full = fixture(TEXT);
  const dmg = fx => 1000 - stepBattle(fx.state, [1, 1], fx.data).fighters[1].hp;
  // Full HP: identical to the soulless attack.
  assert.equal(dmg(full), dmg(base));
  // Lost 80%: first half 50% + next 30 points at 2% = 110% total, so about x2.1 of the base damage.
  const lost = fixture(TEXT, {holderHp: 200});
  const baseLost = fixture(null, {holderHp: 200});
  const ratio = dmg(lost) / dmg(baseLost);
  assert.ok(ratio > 2.0 && ratio < 2.2, `ratio ${ratio}`);
});

test('362 battle: lost 40% gives +40% and no more than 50% of the lost-HP bonus at 50%', () => {
  const lost = fixture(TEXT, {holderHp: 600});
  const baseLost = fixture(null, {holderHp: 600});
  const dmg = fx => 1000 - stepBattle(fx.state, [1, 1], fx.data).fighters[1].hp;
  const ratio = dmg(lost) / dmg(baseLost);
  assert.ok(ratio > 1.35 && ratio < 1.45, `ratio ${ratio}`);
});
});
