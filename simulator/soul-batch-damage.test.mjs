// Batch 3 damage-modifier souls: parsing, exact damage, conditions, probability, BOSS, strategy agreement, and unsupported leftovers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {INCOMING_SCOPE_ASSUMPTION, OUTGOING_SCOPE_ASSUMPTION, POWER_STACK_ASSUMPTION, PROBABILITY_ASSUMPTION, FOE_HP_ASSUMPTION, REFLECT_ASSUMPTION} from './souls/grammar-damage.mjs';
import {createBattle, stepBattle, attackRollRaw, attackStat, defenseStat, stabMultiplier} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';
import {expectedStepState} from './strategy-search.mjs';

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
  const raw = attackRollRaw(self.level, power, atk, def, hit.factor, same, hit.roll, outgoingMul);
  let v = Math.max(1, Math.floor(raw));
  if (incomingMul !== 1) v = Math.floor(v * incomingMul);
  if (hit.crit) v = Math.floor(v * 2);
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
    '受到的伤害减少10%，每回合恢复150HP',
    '造成的伤害增加10%；限定效果：攻击时额外附加',
    '每次使用攻击技能都有50%概率减少对手1/3当前体力；每次使用属性技能恢复200HP',
    '回合开始时受到的伤害减少10%',
    '减少对手1/6最大HP',
    '受到所有伤害减少5%',
    '对手处于异常状态时威力翻倍，对手每回合减少100HP',
    '反弹1/3受到的伤害给对手；免疫低于300的攻击伤害',
    '每回合减少对手1/6最大HP',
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
    // Multiplier applies to the rolled value before the crit doubling, as in engine.mjs.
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
