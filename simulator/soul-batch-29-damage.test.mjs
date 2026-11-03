// Issue #29 step 2 damage souls: attack-linked riders, crit conditions, HP and strike-size thresholds.
// Parsing is asserted for every new form; a representative subset is also run through the engine and the strategy.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {applyStatusResult} from './statuses.mjs';
import {createBattle, stepBattle, attackRollRaw, attackStat, defenseStat, stabMultiplier} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';
import {PROBABILITY_ASSUMPTION, UNTIMED_ASSUMPTION, UNTYPED_FIXED_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION, HIT_DAMAGE_ASSUMPTION, HIT_TIMING_ASSUMPTION, ALL_SKILL_ASSUMPTION, CRIT_FRACTION_ASSUMPTION, FOE_HP_ASSUMPTION, DAMAGE_HEAL_VALUE_ASSUMPTION} from './souls/grammar-damage.mjs';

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
  assert.deepEqual(bossLimited.rules[0].if, [{op: 'affectedBoss', value: 0}, {op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}]);
  assert.equal(bossLimited.rules[0].then[0].chance, 30);

  const skill = compileSoulText('所有技能有25%概率令对手麻痹（boss无效）;造成伤害的25%恢复自身体力');
  assert.deepEqual(skill.families, ['skill-status-inflict', 'attack-damage-heal']);
  assert.equal(skill.rules[0].hook, 'afterSkill');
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
    '每次使用属性技能附加120点固定伤害',                // status-skill trigger
    '每次使用攻击技能恢复120点HP；每次使用属性技能附加120点固定伤害', // second clause is the status-skill trigger
    '若造成伤害小于对手体力的1/2,则追加250点固定伤害',    // damage-ratio condition
    '50%免疫对手致命一击造成的伤害',                    // random immunity
    '若对手先出手则立即减少1/3HP（boss无效）',          // first-strike immediate effect
    '攻击时若造成伤害大于300则恢复150HP',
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
