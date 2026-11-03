// Issue #29 round 2, group C (damage): parsing, engine behaviour and strategy approximation of the damage souls.
// Behaviour is compared with the same battle without the soul (mode 'off') on the same seed, so the battle RNG
// sequence is identical and any difference is the soul's own effect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {validateTraits, traitBlocks} from './traits/index.mjs';
import {applyStatusResult} from './statuses.mjs';
import {createBattle, stepBattle, cloneBattleState, attackRollRaw, attackStat, defenseStat, stabMultiplier} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';
import {expectedStepState} from './strategy-search.mjs';
import {
  CRIT_DAMAGE_ASSUMPTION, ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION, PP_REFUND_ASSUMPTION, FOE_HP_BASE_ASSUMPTION,
  FLAT_CUT_ASSUMPTION, ALL_DAMAGE_ASSUMPTION, DEF_IGNORE_ASSUMPTION, BOTH_DEFENSE_ASSUMPTION, PANEL_PCT_ASSUMPTION,
  POWER_FLOOR_ASSUMPTION, ONCE_TRIGGER_ASSUMPTION, GLYPH_ASSUMPTION,
} from './souls/grammar-damage-r2.mjs';
import {PROBABILITY_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION, HIT_DAMAGE_ASSUMPTION} from './souls/grammar-damage.mjs';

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

test('the 145 and 125 texts stay unsupported', () => {
  for (const text of [
    '体力低于1/2时自身恢复能力翻倍', // 恢复能力 has no defined scope
    '每回合若自身的属性技能失效，则自身受到的伤害不会超过270', // status-skill failure timing is not defined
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
    assert.equal(1000 - a.fighters[0].hp, Math.floor(plainHit * 0.95), `seed ${seed}`);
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
