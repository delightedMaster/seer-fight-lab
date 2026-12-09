import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';
import {expectedStepState} from './strategy-search.mjs';
import {runBattleSimulation} from './autoplay.mjs';
import {
  applyEquipment, applyMintmark, applyNature, buildPresetStats, MINTMARKS_HOLY_WAR_ALPHA,
} from './stat-presets.mjs';
import {
  HUANGYU_RETALIATION, HUANGYU_BOOST_PCT, HUANGYU_OPENING_HEAL_FRACTION, HUANGYU_QUIET_PERCENT,
  SUITS, GOGGLES, CHARACTERISTICS, FIXED_CHARACTERISTICS_36P, defaultCharacteristicFor,
} from './equipment/index.mjs';
import {peakResistance} from './resistance.mjs';

const racial = {HP: 100, Atk: 120, Def: 90, SpAtk: 80, SpDef: 85, Spd: 70};
const bothEquip = {suit: 'huangyu_shenlin', goggles: 'rover_ah', title: null};
const suitOnly = {suit: 'huangyu_shenlin', goggles: null, title: null};
const gogglesOnly = {suit: null, goggles: 'rover_ah', title: null};

test('handbook constants and reserved title example stay explicit', () => {
  assert.equal(HUANGYU_RETALIATION, 300);
  assert.equal(HUANGYU_BOOST_PCT, 40);
  assert.equal(HUANGYU_OPENING_HEAL_FRACTION, 4);
  assert.equal(HUANGYU_QUIET_PERCENT, 15);
  assert.equal(SUITS.huangyu_shenlin.bonus.hp, 105);
  assert.equal(SUITS.huangyu_shenlin.bonus.def, 55);
  assert.equal(SUITS.huangyu_shenlin.bonus.spDef, 55);
  assert.equal(SUITS.huangyu_shenlin.bonus.spd, 55);
  assert.equal(SUITS.huangyu_shenlin.bonus.atk ?? 0, 0);
  assert.deepEqual(SUITS.huangyu_shenlin.pieces, ['皇御头盔', '皇御机甲', '皇御腰带', '皇御战靴']);
  assert.equal(GOGGLES.rover_ah.bonus.hp, 40);
  assert.equal(GOGGLES.rover_ah.bonus.atk, 30);
  assert.equal(GOGGLES.rover_ah.bonus.spAtk, 30);
  assert.match(SUITS.huangyu_shenlin.description, /低于300/);
  assert.match(GOGGLES.rover_ah.description, /攻击\+30/);
});

test('suit, goggles, and both stack as flat points after nature and mintmark', () => {
  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha'});
  const suit = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha', equipment: suitOnly});
  const goggles = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha', equipment: gogglesOnly});
  const both = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha', equipment: bothEquip});
  assert.equal(suit.hp, bare.hp + 105);
  assert.equal(suit.def, bare.def + 55);
  assert.equal(suit.spDef, bare.spDef + 55);
  assert.equal(suit.spd, bare.spd + 55);
  assert.equal(suit.atk, bare.atk);
  assert.equal(suit.spAtk, bare.spAtk);
  assert.equal(goggles.hp, bare.hp + 40);
  assert.equal(goggles.atk, bare.atk + 30);
  assert.equal(goggles.spAtk, bare.spAtk + 30);
  assert.equal(goggles.def, bare.def);
  assert.equal(both.hp, bare.hp + 105 + 40);
  assert.equal(both.atk, bare.atk + 30);
  assert.equal(both.def, bare.def + 55);
  assert.equal(both.spAtk, bare.spAtk + 30);
  assert.equal(both.spDef, bare.spDef + 55);
  assert.equal(both.spd, bare.spd + 55);
  const plain = buildPresetStats(racial, {mode: 'plain'});
  const nature = applyNature(plain, 'adamant');
  const marked = applyMintmark(nature, 'feng_alpha');
  const manual = applyEquipment(marked, bothEquip);
  assert.deepEqual(both, manual);
  assert.equal(both.atk, nature.atk + MINTMARKS_HOLY_WAR_ALPHA.feng_alpha.bonus.atk + 30);
  assert.equal(buildPresetStats(racial, {mode: 'plain', equipment: gogglesOnly}).atk, plain.atk + 30);
  assert.equal(buildPresetStats(racial, {mode: 'plain', equipment: gogglesOnly}).def, plain.def);
});

test('catalog plainStats path applies equipment once and does not re-apply nature', () => {
  const plain = buildPresetStats(racial, {mode: 'plain'});
  const pvp = buildPresetStats(racial, {natureId: 'modest', mintmarkId: 'wu_alpha'});
  const catalog = {plainStats: plain, stats: pvp, DefName: '目录'};
  const once = buildPresetStats(racial, {natureId: 'modest', mintmarkId: 'wu_alpha', equipment: bothEquip});
  const fromCatalog = buildPresetStats(catalog, {natureId: 'modest', mintmarkId: 'wu_alpha', equipment: bothEquip});
  assert.deepEqual(fromCatalog, once);
  assert.equal(fromCatalog.hp, pvp.hp + 145);
  assert.equal(fromCatalog.atk, pvp.atk + 30);
  assert.equal(buildPresetStats(catalog, {natureId: 'modest', mintmarkId: 'wu_alpha'}).hp, pvp.hp);
});

function world(movePatch = {}) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: ['弱攻', '强攻', '属性', '界攻'][ID - 1],
    Category: ID === 3 ? 4 : 1,
    Type: 2,
    MaxPP: 20,
    Power: [40, 180, 0, 100][ID - 1],
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...(movePatch[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID) => ({
    ID,
    DefName: ID === 1 ? '攻击方' : '套装方',
    Type: 1,
    HP: 100, Atk: 100, Def: 100, SpAtk: 80, SpDef: 80, Spd: 80,
    regularMoveIds: [1, 2, 3, 4],
    fifthMoveIds: [],
  }));
  const data = {
    moves,
    effects: [{id: 29, argsNum: 1, info: '固定'}],
    types: [{id: 1, en: ['a']}, {id: 2, en: ['b']}],
    relations: ['a', 'b'].map((type) => ({type, Opponent: [{type: 'a', multiple: 1}, {type: 'b', multiple: 1}]})),
    monsters,
  };
  return {data, monsters};
}

function battle(opts = {}) {
  const {data} = world(opts.moves);
  const panel = opts.panel ?? [
    {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
    {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
  ];
  const fighters = [0, 1].map((i) => ({
    monsterId: i + 1,
    moveIds: [1, 2, 3, 4],
    stats: panel[i],
    ...(opts.equipment?.[i] ? {equipment: opts.equipment[i]} : {}),
  }));
  const state = createBattle({seed: opts.seed ?? 1, fighters}, data);
  return {state, data};
}

function texts(state) {
  return state.events.map((event) => event.text);
}

function damageEvents(state) {
  return state.events.filter((event) => event.damage != null);
}

function traitDamage(state) {
  return state.events.filter((event) => event.text.includes('受到特性造成的')).map((event) => event.text);
}

test('raw fighters gain equipment once, and pre-baked stats are not boosted again', () => {
  const {data, monsters} = world();
  const equipment = bothEquip;
  const expected = buildPresetStats(monsters[0], {equipment});
  const raw = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], equipment},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 400, atk: 80, def: 80, spAtk: 80, spDef: 80, spd: 40}},
    ],
  }, data);
  assert.deepEqual(raw.fighters[0].stats, expected);
  assert.equal(raw.fighters[0].maxHp, expected.hp);
  assert.equal(raw.fighters[0].equipment.suit.name, '皇御神临战甲');
  assert.equal(raw.fighters[0].equipment.goggles.name, '漫游者-AH');
  assert.equal(raw.fighters[0].equipment.title, null);
  const baked = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], equipment, stats: {...expected}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 400, atk: 80, def: 80, spAtk: 80, spDef: 80, spd: 40}},
    ],
  }, data);
  assert.deepEqual(baked.fighters[0].stats, expected);
  assert.equal(baked.fighters[0].maxHp, expected.hp);
  assert.ok(baked.fighters[0].traits?.length);
  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], equipment: {suit: 'nope', goggles: null, title: null}, stats: {...expected}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 400, atk: 80, def: 80, spAtk: 80, spDef: 80, spd: 40}},
    ],
  }, data), /未知套装/);
});

test('battles without a suit or goggles stay bit-identical, including a reserved title', () => {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID, Name: '技能' + ID, Category: ID === 3 ? 4 : 1, Type: 1, MaxPP: 20, Power: ID === 3 ? 0 : 40, Priority: 0,
    MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: ID === 1 ? [29] : [], SideEffectArg: ID === 1 ? [15] : [],
  }));
  const base = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [{id: 29, argsNum: 1, info: '固定'}], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map((ID) => ({ID, DefName: '精灵' + ID, Type: 1, stats: base, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const fighters = [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...base, spd: 110}},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...base, spd: 90}},
  ];
  const plain = createBattle({seed: 11, fighters}, data);
  const empty = createBattle({seed: 11, fighters: fighters.map((f) => ({...f, equipment: {suit: null, goggles: null, title: null}}))}, data);
  let a = plain;
  let c = empty;
  for (const actions of [[1, 2], [2, 1], [3, 3]]) {
    a = stepBattle(a, actions, data);
    c = stepBattle(c, actions, data);
  }
  assert.deepEqual(c, a);
  assert.equal(a.fighters[0].traits, undefined);
  assert.equal(a.fighters[0].equipment, undefined);
  assert.deepEqual(a.fighters.map((f) => f.hp), [172, 166]); // step rounding: the 2nd hit is 61, was 62 (see docs/battle-mechanism-findings.md 2026-11-05)
  assert.equal(a.rng, 1767624627);
  assert.deepEqual(cloneBattleState(a), structuredClone(a));
});

test('goggles alone do not add battle traits or change the damage stream', () => {
  const off = battle({seed: 4});
  const on = battle({seed: 4, equipment: [gogglesOnly, null]});
  assert.equal(on.state.fighters[0].traits, undefined);
  assert.equal(on.state.fighters[0].stats.hp, off.state.fighters[0].stats.hp);
  const a = stepBattle(off.state, [1, 3], off.data);
  const b = stepBattle(on.state, [1, 3], on.data);
  assert.deepEqual(b.fighters.map((f) => f.hp), a.fighters.map((f) => f.hp));
  assert.equal(b.rng, a.rng);
  assert.deepEqual(texts(b).filter((t) => !t.includes('尚未实战校准') && !t.includes('目镜')), texts(a));
});

function engineRng(seed) {
  let rng = seed >>> 0;
  return () => {
    rng = (rng + 0x6D2B79F5) >>> 0;
    let t = rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function connectingDamage(power, atk, def, roll) {
  const raw = ((100 * 0.4 + 2) * power * atk / def / 50 + 2) * roll;
  return Math.max(1, Math.floor(raw));
}

function findBoundarySeed(target) {
  for (let seed = 1; seed < 40000; seed++) {
    const random = engineRng(seed);
    const roll = (217 + Math.floor(random() * 39)) / 255;
    const crit = random() < 1 / 16;
    if (crit) continue;
    const damage = connectingDamage(100, 100, 26, roll);
    if (damage === target) return {seed, roll, damage};
  }
  return null;
}

test('huangyu retaliation uses the pre-HP-cap hit: below 300, exactly 300, and above', () => {
  const below = findBoundarySeed(299);
  const exact = findBoundarySeed(300);
  const above = findBoundarySeed(301) ?? findBoundarySeed(302);
  assert.ok(below && exact && above, 'no non-crit seed landed on the 300 boundary');
  const panel = [
    {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
    {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
  ];
  panel[1].def = 26;
  const run = (found) => {
    const built = battle({seed: found.seed, panel, equipment: [null, suitOnly]});
    const next = stepBattle(built.state, [4, 3], built.data);
    const hit = damageEvents(next)[0];
    assert.equal(hit.damage, found.damage);
    assert.equal(hit.crit, false);
    return next;
  };
  const low = run(below);
  assert.ok(traitDamage(low).some((line) => line.includes('300')));
  assert.equal(low.fighters[0].hp, 2000 - 300);
  const same = run(exact);
  assert.equal(traitDamage(same).filter((line) => line.includes('300')).length, 0);
  assert.equal(same.fighters[0].hp, 2000);
  const high = run(above);
  assert.equal(traitDamage(high).filter((line) => line.includes('300')).length, 0);
  const boosted = stepBattle(high, [3, 1], high && battle({seed: above.seed, panel, equipment: [null, suitOnly]}).data);
  assert.ok(texts(boosted).some((line) => line.includes('×1.4')));
});

test('a sub-300 hit retaliates 300 and does not arm the 40% charge', () => {
  const suited = battle({equipment: [null, suitOnly]});
  const plain = battle();
  let s = stepBattle(suited.state, [1, 3], suited.data);
  let p = stepBattle(plain.state, [1, 3], plain.data);
  assert.ok(traitDamage(s).some((line) => line.includes('300')));
  assert.equal(s.fighters[0].hp, p.fighters[0].hp - 300);
  s = stepBattle(s, [3, 1], suited.data);
  p = stepBattle(p, [3, 1], plain.data);
  const sHit = damageEvents(s).at(-1);
  const pHit = damageEvents(p).at(-1);
  assert.equal(sHit.damage, pHit.damage);
  assert.equal(texts(s).some((line) => line.includes('×1.4')), false);
});

test('300 fixed damage is skipped when the hit knocks the holder out', () => {
  const built = battle({
    panel: [
      {hp: 500, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 30, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const next = stepBattle(built.state, [1, 1], built.data);
  assert.equal(next.fighters[1].hp, 0);
  assert.equal(next.fighters[0].hp, 500);
  assert.equal(traitDamage(next).length, 0);
  assert.equal(next.fighters[1].moves[0].pp, 20);
  assert.equal(next.result, 'A');
});

// Step-wise rounding for this panel (atk 120, def 40, power 40, level 100): floor the base, then floor(base × R/255).
const stepRollBase = (roll) => Math.floor(Math.floor((100 * 0.4 + 2) * 40 * 120 / 40 / 50 + 2) * Math.round(roll * 255) / 255);
test('a hit of at least 300 arms ×1.4 once, across a status round, and does not stack', () => {
  const panel = [
    {hp: 4000, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 200},
    {hp: 4000, atk: 120, def: 40, spAtk: 80, spDef: 80, spd: 50},
  ];
  const play = (equipment) => {
    const built = battle({seed: 9, panel, equipment});
    let state = built.state;
    state = stepBattle(state, [2, 3], built.data);
    state = stepBattle(state, [2, 3], built.data);
    state = stepBattle(state, [3, 1], built.data);
    state = stepBattle(state, [3, 1], built.data);
    return state;
  };
  const suited = play([null, suitOnly]);
  const plain = play(null);
  const suitedHits = damageEvents(suited);
  const plainHits = damageEvents(plain);
  assert.equal(suitedHits[0].damage, plainHits[0].damage);
  assert.equal(suitedHits[1].damage, plainHits[1].damage);
  const boosted = suitedHits[2];
  const control = plainHits[2];
  const raw = stepRollBase(boosted.roll);
  const withBoost = Math.floor(raw * (1 + HUANGYU_BOOST_PCT / 100));
  const expected = boosted.crit ? Math.floor(withBoost * 2) : withBoost;
  assert.equal(boosted.damage, expected);
  assert.ok(boosted.damage > control.damage);
  assert.equal(suitedHits[3].damage, plainHits[3].damage);
  assert.equal(texts(suited).filter((line) => line.includes('×1.4')).length, 1);
  const again = stepBattle(stepBattle(suited, [2, 3], battle({seed: 9, panel, equipment: [null, suitOnly]}).data), [3, 1], battle({seed: 9, panel, equipment: [null, suitOnly]}).data);
  const rearmed = damageEvents(again).at(-1);
  const reRaw = stepRollBase(rearmed.roll);
  const reBoost = Math.floor(reRaw * (1 + HUANGYU_BOOST_PCT / 100));
  assert.equal(rearmed.damage, rearmed.crit ? Math.floor(reBoost * 2) : reBoost);
  assert.equal(texts(again).filter((line) => line.includes('×1.4')).length, 2);
});

test('fixed side damage and a miss do not count as the attack for the 300 check', () => {
  const sided = battle({
    moves: {1: {SideEffect: [29], SideEffectArg: [250]}},
    equipment: [null, suitOnly],
  });
  const hit = stepBattle(sided.state, [1, 3], sided.data);
  assert.ok(texts(hit).some((line) => line.includes('固定伤害')));
  assert.ok(traitDamage(hit).some((line) => line.includes('300')));
  const later = stepBattle(hit, [3, 1], sided.data);
  assert.equal(texts(later).some((line) => line.includes('×1.4')), false);

  const missed = battle({
    seed: 2,
    moves: {2: {MustHit: false, Accuracy: 0}},
    equipment: [null, suitOnly],
  });
  const whiff = stepBattle(missed.state, [2, 3], missed.data);
  assert.ok(texts(whiff).includes('未命中'));
  assert.equal(traitDamage(whiff).length, 0);
  assert.equal(whiff.fighters[1].hp, 2000);
});

test('opening-round heal is 1/4 max HP only if the holder was attacked and lived', () => {
  const attacked = battle({
    panel: [
      {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 500, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const next = stepBattle(attacked.state, [1, 3], attacked.data);
  const dmg = damageEvents(next)[0].damage;
  const heal = Math.floor(500 / HUANGYU_OPENING_HEAL_FRACTION);
  assert.equal(next.fighters[1].hp, 500 - dmg - 0 + Math.min(heal, dmg + 0));
  assert.ok(texts(next).some((line) => line.includes('因特性恢复')));
  assert.equal(next.fighters[1].hp, Math.min(500, 500 - dmg + heal));

  const quiet = battle({
    panel: [
      {hp: 500, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 500, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const rested = stepBattle(quiet.state, [3, 3], quiet.data);
  assert.equal(rested.fighters[1].hp, 500);
  assert.equal(texts(rested).some((line) => line.includes('因特性恢复')), false);
});

test('a quiet round arms 15% of the holder max HP on the next attack, once', () => {
  const panel = [
    {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
    {hp: 400, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
  ];
  const suited = battle({seed: 6, panel, equipment: [null, suitOnly]});
  const plain = battle({seed: 6, panel});
  let s = stepBattle(suited.state, [3, 3], suited.data);
  let p = stepBattle(plain.state, [3, 3], plain.data);
  assert.equal(s.fighters[1].hp, 400);
  s = stepBattle(s, [3, 1], suited.data);
  p = stepBattle(p, [3, 1], plain.data);
  const extra = Math.floor(400 * HUANGYU_QUIET_PERCENT / 100);
  assert.equal(extra, 60);
  assert.equal(traitDamage(s).filter((line) => line.includes(` ${extra} `)).length, 1);
  assert.equal(s.fighters[0].hp, p.fighters[0].hp - extra);

  const once = battle({seed: 6, panel, equipment: [null, suitOnly]});
  let fired = stepBattle(once.state, [3, 3], once.data);
  fired = stepBattle(fired, [1, 1], once.data);
  fired = stepBattle(fired, [3, 1], once.data);
  assert.equal(traitDamage(fired).filter((line) => line.includes(` ${extra} `)).length, 1);

  const spent = battle({seed: 6, panel, equipment: [null, suitOnly]});
  let quiet = stepBattle(spent.state, [3, 3], spent.data);
  quiet = stepBattle(quiet, [1, 3], spent.data);
  quiet = stepBattle(quiet, [3, 1], spent.data);
  assert.equal(traitDamage(quiet).filter((line) => line.includes(` ${extra} `)).length, 0);
});

test('retaliation that drops the attacker cancels the holder action, and pink barrier absorbs the 300', () => {
  const built = battle({
    panel: [
      {hp: 200, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const next = stepBattle(built.state, [1, 2], built.data);
  assert.equal(next.fighters[0].hp, 0);
  assert.equal(next.fighters[1].moves.find((m) => m.id === 2).pp, 20);
  assert.equal(next.result, 'B');

  const shielded = battle({equipment: [null, suitOnly]});
  shielded.state.fighters[0].barrier = 80;
  const blocked = stepBattle(shielded.state, [1, 3], shielded.data);
  assert.ok(texts(blocked).some((line) => line.includes('护罩吸收 80')));
  assert.ok(traitDamage(blocked).some((line) => line.includes('220')));
  assert.equal(blocked.fighters[0].hp, 2000 - 220);
});

test('expectedDamage and the search step see suit retaliation without throwing', async () => {
  const built = battle({
    panel: [
      {hp: 500, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 400, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const move = built.data.moves.find((m) => m.ID === 1);
  const blow = expectedDamage(built.state.fighters[0], built.state.fighters[1], move, built.data, built.state);
  assert.equal(blow.recoil, 300);
  assert.equal(blow.attacked, true);
  assert.equal(built.state.fighters[1].traitState, undefined);
  const stepped = expectedStepState(built.state, [1, 3], built.data);
  assert.equal(stepped.fighters[0].hp, 200);
  assert.ok(stepped.fighters[1].hp > 400 - 80);
  const quiet = battle({
    seed: 6,
    panel: [
      {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 400, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const armed = expectedStepState(quiet.state, [3, 3], quiet.data);
  const follow = expectedStepState(armed, [3, 1], quiet.data);
  const plainFollow = expectedStepState(expectedStepState(battle({
    seed: 6,
    panel: [
      {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200},
      {hp: 400, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50},
    ],
  }).state, [3, 3], quiet.data), [3, 1], quiet.data);
  assert.equal(Math.round(plainFollow.fighters[0].hp - follow.fighters[0].hp), 60);
  const strong = built.data.moves.find((m) => m.ID === 2);
  const heavy = battle({
    panel: [
      {hp: 4000, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 200},
      {hp: 4000, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 50},
    ],
    equipment: [null, suitOnly],
  });
  const big = expectedDamage(heavy.state.fighters[0], heavy.state.fighters[1], strong, heavy.data, heavy.state);
  assert.equal(big.recoil, 0);
  assert.ok(big.strikeDamage >= 300);
  const sim = await runBattleSimulation({
    startState: built.state,
    data: built.data,
    analyze: async () => { throw Error('legacy analyze should not run'); },
    repetitions: 1,
    monteCarloSeed: 3,
    planner: 'global-search',
    maxRounds: 2,
    searchOptions: {fixedDepth: 1, seed: 3, timeBudgetMs: 2000, nodeBudget: 500, beamWidth: 3, matrixIterations: 40},
  });
  assert.ok(sim.plan.line.length >= 1 && sim.plan.line.length <= 2);
  assert.equal(sim.plan.endOnMainLine.round, sim.plan.line.length);
  assert.equal(sim.evaluated.length >= 1, true);
  assert.equal(sim.evaluated[0].aggregate.repetitions, 1);
  assert.ok(sim.evaluated[0].aggregate.meanHpPerRound[0].a < built.state.fighters[0].maxHp);
  assert.ok(sim.plan.rounds.every((round) => round.main.length === 2));
});

test('yingyi_caijue: unbeatenEnd still grants turn-1 barrier and field boost when opponent is KOed', () => {
  const {data} = world({
    1: {Power: 180},
    2: {Power: 250},
  });
  const state = createBattle({
    seed: 1,
    teams: [
      [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 150, atk: 180, def: 40, spAtk: 80, spDef: 80, spd: 200}},
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50}},
      ],
      [
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 50}, equipment: {suit: 'yingyi_caijue', goggles: null, title: null}},
      ],
    ],
  }, data);
  // 攻击方先手打掉影翼方 20%+ 体力，随后影翼方反手击杀对手首宠
  const next = stepBattle(state, [1, 2], data);
  const yingyi = next.fighters[1];
  assert.equal(next.teams[0][0].hp, 0, 'opponent lead should be KOed');
  assert.ok(yingyi.hp > 0 && yingyi.hp < yingyi.maxHp, 'yingyi holder took damage and survived');
  assert.ok(yingyi.barrier > 0, 'unbeatenEnd must still fire and grant turn-1 barrier even when opponent died');
  assert.ok((yingyi.traitState?.['yingyi:boost']?.n ?? 0) > 0, 'unbeatenEnd must also arm field-stay outgoing boost');
});

test('huangyu_shenlin: lethal hit >= 300 still arms transferable +40% boost for next teammate', () => {
  const {data} = world({2: {Power: 220}});
  const state = createBattle({
    seed: 1,
    teams: [
      [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 180, def: 80, spAtk: 80, spDef: 80, spd: 200}},
      ],
      [
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 100, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 50}, equipment: suitOnly},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 120, def: 100, spAtk: 80, spDef: 80, spd: 50}, equipment: suitOnly},
      ],
    ],
  }, data);
  // 首宠仅 100+105=205 HP，被 >=300 攻击直接秒杀
  const next = stepBattle(state, [2, 3], data);
  assert.equal(next.teams[1][0].hp, 0);
  assert.equal(next.sideState[1].huangyuBoostPct, 40, 'lethal >= 300 hit must still arm +40% boost for next sprite');
});

test('huangyu_shenlin: < 300 retaliation runs after attacker skill afterAttack effects', () => {
  const {data} = world({
    // 技能 1（弱攻，<300 伤害）附带效果 1（吸血恢复伤害的 1/2，在 afterAttack 结算）
    1: {Power: 90, SideEffect: [1], SideEffectArg: []},
  });
  data.effects.push({id: 1, argsNum: 0, info: '吸血'});
  const state = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 160, def: 100, spAtk: 80, spDef: 80, spd: 200}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50}, equipment: suitOnly},
    ],
  }, data);
  // 将攻击方压到 270 HP：弱攻命中造成 ~90-140 伤害并先吸血抬过 300 HP，随后才吃皇御 300 固伤并存活
  state.fighters[0].hp = 270;
  const next = stepBattle(state, [1, 3], data);
  assert.ok(next.fighters[0].hp > 0, 'attacker should heal via afterAttack before taking huangyu 300 fixed retaliation');
  assert.ok(next.fighters[0].hp < 100, 'attacker should still have taken the 300 fixed retaliation after healing');
});

test('huangyu_shenlin: endure-truncated >= 300 hit triggers +40% boost instead of < 300 retaliation', () => {
  const {data} = world({
    2: {Power: 220},
    // 技能 3 挂 1 回合 100% 保命（effect 68: 致死时余下 1 点体力）
    3: {Category: 4, Priority: 4, SideEffect: [68], SideEffectArg: [1]},
  });
  data.effects.push({id: 68, argsNum: 1, info: '致死留1血'});
  const state = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 180, def: 80, spAtk: 80, spDef: 80, spd: 200}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 50}, equipment: suitOnly},
    ],
  }, data);
  // 受击方仅剩 100 HP，但先制保命将 >=400 的伤害截断为 99 点实际扣血；皇御应按保命前 >=300 判定
  state.fighters[1].hp = 100;
  const next = stepBattle(state, [2, 3], data);
  assert.ok(next.events.some((e) => e.text.includes('余下 1 点体力')), 'defender endured the lethal hit at 1 HP');
  assert.equal(next.fighters[1].hp, 1 + Math.floor(next.fighters[1].maxHp / 4), 'defender endured to 1 HP then healed 1/4 maxHp on turn 1');
  assert.equal(next.fighters[0].hp, 2000, 'must NOT misclassify endured >=300 hit as <300 retaliation');
  assert.equal(next.sideState[1].huangyuBoostPct, 40, 'must arm +40% boost based on pre-endure strikeDamage');
});

test('huangyu_shenlin is PvP-only (boss !== 0 disabled) and yingyi uses exact integer pct boundaries', () => {
  const {data} = world({1: {Power: 40}, 2: {Power: 220}});
  const bossBattle = createBattle({
    seed: 1,
    boss: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 180, def: 80, spAtk: 80, spDef: 80, spd: 200}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 100, def: 40, spAtk: 80, spDef: 80, spd: 50}, equipment: suitOnly},
    ],
  }, data);
  const b1 = stepBattle(bossBattle, [1, 3], data);
  assert.equal(b1.fighters[0].hp, 2000, 'huangyu <300 retaliation disabled vs boss');
  const b2 = stepBattle(b1, [2, 3], data);
  assert.equal(b2.sideState?.[1]?.huangyuBoostPct ?? 0, 0, 'huangyu >=300 boost disabled vs boss');

  // 影翼精确整除边界：maxHp=700，失血 315 = 精确 45% -> 粉伤减伤 5 + 3*5 = 20%，首回合护罩 4*50 = 200
  const yingyiState = createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 200}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 2000, atk: 100, def: 100, spAtk: 80, spDef: 80, spd: 50}, equipment: {suit: 'yingyi_caijue', goggles: null, title: null}},
    ],
  }, data);
  yingyiState.fighters[1].maxHp = 700;
  yingyiState.fighters[1].hp = 385; // 失血 315 / 700 = 精确 45%
  const y1 = stepBattle(yingyiState, [3, 3], data);
  assert.equal(y1.fighters[1].traitState?.['yingyi:pinkReduce']?.n, 20, 'exact 45% lost HP -> 20% pink reduction');
  assert.equal(y1.fighters[1].barrier, 200, 'exact 45% lost HP -> 4 * 50 = 200 turn-1 barrier');
});

test('characteristics: 坚硬(-10%), 强袭/精神(+8%), 精准(×1.10), 瞬杀+保命, 颤栗+DS001算力乱流/共振, and 36-pet map', () => {
  const {data} = world({
    1: {Category: 1, Power: 150, Accuracy: 100, MustHit: true},
    2: {Category: 2, Power: 150, Accuracy: 93, MustHit: false},
    3: {Category: 4, Priority: 4, SideEffect: [68], SideEffectArg: [1]}, // 保命留1血
    4: {Category: 4, Priority: 4, SideEffect: [29], SideEffectArg: [200]}, // 200固伤
  });
  data.effects.push({id: 68, argsNum: 1, info: '留1血'});
  const basePanel = {hp: 2000, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 200};
  const slowPanel = {hp: 2000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 50};

  // 1) 坚硬 -10% 攻击伤（不减固伤）& 强袭 +8% 物攻 / 精神 +8% 特攻
  const sBase = createBattle({seed: 1, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: basePanel},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel},
  ]}, data);
  const sHard = createBattle({seed: 1, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: basePanel},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel, characteristic: 'jianying'},
  ]}, data);
  const sQiang = createBattle({seed: 1, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'qiangxi'},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel},
  ]}, data);
  const dBase = 2000 - stepBattle(sBase, [1, 3], data).fighters[1].hp;
  const dHard = 2000 - stepBattle(sHard, [1, 3], data).fighters[1].hp;
  const dQiang = 2000 - stepBattle(sQiang, [1, 3], data).fighters[1].hp;
  assert.equal(dHard, Math.floor(dBase * 0.9), '坚硬 reduces red attack damage by 10%');
  assert.equal(dQiang, Math.floor(dBase * 1.08), '强袭 boosts physical attack damage by 8%');
  // 坚硬不减固伤
  assert.equal(2000 - stepBattle(sHard, [4, 3], data).fighters[1].hp, 200, '坚硬 must not reduce fixed damage');
  // 精神仅增特攻，不增物攻
  const sJing = createBattle({seed: 1, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'jingshen'},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel},
  ]}, data);
  assert.equal(2000 - stepBattle(sJing, [1, 3], data).fighters[1].hp, dBase, '精神 does not boost physical attack');

  // 2) 精准 ×1.10：93% 命中技能 30 种子 100% 命中
  let hitCount = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const sAcc = createBattle({seed, fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'jingzhun'},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel},
    ]}, data);
    if (stepBattle(sAcc, [2, 4], data).fighters[1].hp < 2000) hitCount++;
  }
  assert.equal(hitCount, 30, '精准(×1.10) makes 93%-accuracy move hit 30/30');

  // 3) DS-001 算力乱流：颤栗 100% 穿透 55% 害怕主抗；算力限制下瞬杀失效；对手同带瞬杀触发算力共振解除限制，100%瞬杀被留1血保命响应
  const dsWorld = world({1: {Category: 1, Power: 80, MustHit: true}, 3: {Category: 4, Priority: 4, SideEffect: [68], SideEffectArg: [1]}});
  dsWorld.data.effects.push({id: 68, argsNum: 1, info: '留1血'});
  dsWorld.data.monsters[0].ID = 4797;
  const sZhanli = createBattle({seed: 1, fighters: [
    {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'zhanli'},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel, resistance: peakResistance({primary: '害怕', secondary: '睡眠'})},
  ]}, dsWorld.data);
  sZhanli.fighters[0].traitState = {'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const afterZhanli = stepBattle(sZhanli, [1, 4], dsWorld.data);
  assert.ok(afterZhanli.fighters[1].statuses.some(s => s.id === 7), 'DS-001 算力乱流+颤栗 100% 穿透 55% 害怕主抗');

  // 算力限制：对手未带瞬杀时不触发算力共振，DS-001 自身瞬杀失效
  const sLimited = createBattle({seed: 1, fighters: [
    {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'shunsha'},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel},
  ]}, dsWorld.data);
  sLimited.fighters[0].traitState = {'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const afterLimited = stepBattle(sLimited, [1, 4], dsWorld.data);
  assert.ok(afterLimited.fighters[1].hp > 500, '算力限制应使 DS-001 自身瞬杀失效');

  // 算力共振：对手也带瞬杀时解除算力限制，算力乱流 + 瞬杀 100% 触发并被留1血保命响应
  const sResonance = createBattle({seed: 1, fighters: [
    {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: basePanel, characteristic: 'shunsha'},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: slowPanel, characteristic: 'shunsha'},
  ]}, dsWorld.data);
  sResonance.fighters[0].traitState = {'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const afterResEndure = stepBattle(sResonance, [1, 3], dsWorld.data);
  assert.equal(afterResEndure.fighters[1].hp, 1, '算力共振解除限制后瞬杀触发在红伤保命之前，应被留1血响应');

  // 4) 36 宠固定特性表关键约束验收
  assert.equal(defaultCharacteristicFor(3673), 'jingzhun');
  assert.equal(defaultCharacteristicFor(3586), 'qiangxi');
  assert.equal(defaultCharacteristicFor(4995), 'shunsha');
  assert.equal(defaultCharacteristicFor(4797), 'zhanli');
  assert.notEqual(defaultCharacteristicFor(3056), 'jianying');
  assert.notEqual(defaultCharacteristicFor(3847), 'jianying');
  assert.notEqual(defaultCharacteristicFor(3637), 'jianying');
  assert.notEqual(defaultCharacteristicFor(4762), 'shunsha');
  for (const chId of Object.values(FIXED_CHARACTERISTICS_36P)) {
    assert.ok(CHARACTERISTICS[chId], `unknown characteristic ${chId}`);
  }
});
