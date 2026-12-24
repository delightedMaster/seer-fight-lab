// Consolidated test suite: equipment.test.mjs, cultivation.test.mjs, gems.test.mjs, suit-chenxi.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, previewTurnOrder, applyCritDamage, actingSpeed, defaultStats} from '../../engine.mjs';
import {loadData} from '../../data.mjs';
import {buildCatalog} from '../../catalog.mjs';
import {expectedDamage, actionPriorityValue, compactData} from '../../strategy.mjs';
import {expectedStepState} from '../../strategy-search.mjs';
import {runBattleSimulation} from '../../autoplay.mjs';
import {applyEquipment, applyMintmark, applyNature, buildPresetStats, defaultMintmarkForMonster, defaultNatureForMonster, MINTMARKS_HOLY_WAR_ALPHA, applyMintmarks} from '../../stat-presets.mjs';
import {HUANGYU_RETALIATION, HUANGYU_BOOST_PCT, HUANGYU_OPENING_HEAL_FRACTION, HUANGYU_QUIET_PERCENT, SUITS, GOGGLES, CHARACTERISTICS, FIXED_CHARACTERISTICS_36P, defaultCharacteristicFor, TITLES, titleById, resolveEquipment, DEFAULT_GEMS, listGems, listGemFamilies, gemById, PEAK_SKILL_STONE_KEYS, moveStoneIdForMonster, buildStoneMoveVariants, resolveMoveStoneMove, SELECTABLE_SUIT_IDS, listSuits, suitById, CHENXI_IGNORE_FOE_SPD, CHENXI_OUTGOING_BASE_PCT, CHENXI_OUTGOING_HIGH_PCT, CHENXI_FIXED_BASE, CHENXI_FIXED_HIGH, CHENXI_INCOMING_BASE_PCT, CHENXI_INCOMING_LOW_PCT, CHENXI_HEAL_BASE, CHENXI_HEAL_LOW} from '../../equipment/index.mjs';
import {peakResistance, normalizeResistance, RESISTANCE_CORE_NAMES, RESISTANCE_ALL_NAMES} from '../../resistance.mjs';
import {applyStatus} from '../../statuses.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {makeBattleRecord, replayBattleRecord} from '../../records.mjs';
import {SUIT_POOL, buildPeakFighterConfig, sampleTeamBuildConfigs} from '../../../rl/builds.mjs';

describe('equipment', () => {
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

test('mintmark bonuses sum to 230, plain matches defaultStats, and high-ID catalog presets match raw', () => {
  for (const mark of Object.values(MINTMARKS_HOLY_WAR_ALPHA)) {
    const sum = Object.values(mark.bonus).reduce((a, b) => a + b, 0);
    assert.equal(sum, 230);
  }
  const bub = {HP: 95, Atk: 109, Def: 105, SpAtk: 75, SpDef: 85, Spd: 56};
  assert.deepEqual(buildPresetStats(bub, {mode: 'plain'}), defaultStats(bub, {mode: 'plain'}));
  assert.equal(defaultMintmarkForMonster(bub), 'feng_alpha');

  const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));
  const clientMonsters = path.join(dataRoot, 'client-decoded', 'monsters.json');
  if (!fs.existsSync(clientMonsters)) return;
  const raw = loadData({dataRoot});
  const catalog = buildCatalog(raw);
  const gearCases = [null, {suit: 'huangyu_shenlin', goggles: null, title: null}, bothEquip];
  for (const id of [4439, 4774, 4778, 4440, 3138]) {
    const rm = raw.monsters.find((m) => m.ID === id);
    const cm = catalog.monsters.find((m) => m.ID === id);
    assert.ok(rm && cm, `monster ${id}`);
    assert.equal(defaultNatureForMonster(cm), defaultNatureForMonster(rm));
    assert.equal(defaultMintmarkForMonster(cm), defaultMintmarkForMonster(rm));
    for (const equipment of gearCases) {
      const opts = equipment ? {mode: 'pvp', equipment} : {mode: 'pvp'};
      assert.deepEqual(buildPresetStats(cm, opts), buildPresetStats(rm, opts), `${id} equipment ${JSON.stringify(equipment)}`);
    }
  }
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

  // 4) 固定特性表所有登记 ID 必须合法
  for (const chId of Object.values(FIXED_CHARACTERISTICS_36P)) {
    assert.ok(CHARACTERISTICS[chId], `unknown characteristic ${chId}`);
  }
});
});

describe('cultivation', () => {
const racial = {HP: 160, Atk: 140, Def: 110, SpAtk: 70, SpDef: 110, Spd: 130};

function makeLabWorld(movePatch = {}) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: ['普攻', '固伤', '睡眠', '等'][ID - 1],
    Category: ID <= 2 ? 1 : 4,
    Type: 1,
    MaxPP: 20,
    Power: ID === 1 ? 100 : 0,
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: ID === 2 ? [29] : [],
    SideEffectArg: ID === 2 ? [200] : [],
    ...(movePatch[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID) => ({
    ID, DefName: `精灵${ID}`, Type: 1, ...racial, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
  }));
  return {
    moves,
    effects: [{id: 29, argsNum: 1, info: '固定'}],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters,
  };
}

test('titles (神话 / 星光之旅 / 星光铸就者 + 别名) apply exact decoded client panel bonuses', () => {
  assert.deepEqual(TITLES.shenhua.bonus, {hp: 100, def: 25, spDef: 25});
  assert.deepEqual(TITLES.xingguang_zhilv.bonus, {hp: 40, atk: 30, def: 30, spAtk: 30, spDef: 30, spd: 25});
  assert.deepEqual(TITLES.xingguang_zhujiuzhe.bonus, {hp: 80, atk: 40, spAtk: 40, spd: 10});
  assert.equal(titleById('星光铸造者').id, 'xingguang_zhujiuzhe');
  assert.equal(titleById('神话').id, 'shenhua');

  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha'});
  const withStar = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkId: 'feng_alpha',
    equipment: {suit: null, goggles: null, title: '星光之旅'},
  });
  assert.equal(withStar.hp, bare.hp + 40);
  assert.equal(withStar.atk, bare.atk + 30);
  assert.equal(withStar.spd, bare.spd + 25);
});

test('510 EVs and 3-slot Holy War α mintmarks stack accurately and reject invalid totals', () => {
  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: null});
  const ev255 = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkId: null,
    evs: {hp: 255, atk: 255},
  });
  // floor(255/4) = 63 HP; atk gets +63 before adamant ×1.1
  assert.equal(ev255.hp, bare.hp + 63);
  assert.ok(ev255.atk >= bare.atk + 69);

  const threeMarks = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkIds: ['feng_alpha', 'feng_alpha', 'dian_alpha'],
  });
  const expected = applyMintmarks(bare, ['feng_alpha', 'feng_alpha', 'dian_alpha']);
  assert.deepEqual(threeMarks, expected);
  const feng = MINTMARKS_HOLY_WAR_ALPHA.feng_alpha.bonus;
  const dian = MINTMARKS_HOLY_WAR_ALPHA.dian_alpha.bonus;
  assert.equal(threeMarks.hp, bare.hp + feng.hp * 2 + dian.hp);
  assert.equal(threeMarks.spd, bare.spd + feng.spd * 2 + dian.spd);

  assert.throws(() => buildPresetStats(racial, {evs: {hp: 255, atk: 255, spd: 4}}), /不能超过 510/);
  assert.throws(() => buildPresetStats(racial, {mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha', 'dian_alpha']}), /最多佩戴 3 颗/);
});

test('影翼裁决 (yingyi_caijue): panel +60/+60/+80, +40% attack dmg, 1st-turn barrier & boost, no-barrier pink reduction', () => {
  assert.deepEqual(SUITS.yingyi_caijue.bonus, {atk: 60, spAtk: 60, spd: 80});
  const eq = resolveEquipment({suit: 'yingyi_caijue', goggles: 'rover_ah', title: '星光铸就者'});
  assert.equal(eq.suit.id, 'yingyi_caijue');
  assert.equal(eq.title.id, 'xingguang_zhujiuzhe');

  const data = makeLabWorld();
  const basePanel = {hp: 1000, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 300};
  const bPlain = createBattle({
    seed: 7,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);
  const bYingyi = createBattle({
    seed: 7,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}, equipment: {suit: 'yingyi_caijue'}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);

  // Round 1: Yingyi deals ~1.4x attack damage vs plain
  const r1Plain = stepBattle(bPlain, [1, 4], data);
  const r1Yingyi = stepBattle(bYingyi, [1, 4], data);
  const dmgPlain = 1000 - r1Plain.fighters[1].hp;
  const dmgYingyi = 1000 - r1Yingyi.fighters[1].hp;
  assert.ok(dmgYingyi > dmgPlain * 1.32 && dmgYingyi < dmgPlain * 1.48, `expected ~1.4x damage, got ${dmgYingyi} vs ${dmgPlain}`);

  // Round 1 end with 40% lost HP -> gains 4*50 = 200 barrier & +40% extra boost!
  const bHurt = createBattle({
    seed: 9,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}, equipment: {suit: 'yingyi_caijue'}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);
  bHurt.fighters[0].hp = 600; // 40% lost -> floor(40/10)*50 = 200 barrier, floor(200/50)*10 = 40% boost
  const r1Hurt = stepBattle(bHurt, [4, 2], data); // foe deals 200 fixed dmg while Yingyi has no barrier!
  // At turnStart, 40% lost HP -> floor(40/15)*5 + 5 = 15% fixed dmg reduction -> 200 * 0.85 = 170!
  assert.equal(600 - r1Hurt.fighters[0].hp, 170, 'no-barrier Yingyi should reduce fixed damage by 15% at 40% missing HP');
  // At turnEnd, hp=430 (57% lost -> floor(57/10)*50 = 250 barrier, floor(250/50)*10 = 50 -> capped at 40% boost!)
  assert.equal(r1Hurt.fighters[0].barrier, 250);
  assert.equal(r1Hurt.fighters[0].traitState?.['yingyi:boost']?.n, 40);
});

test('Peak resistance: 35% fixed/percent/crit reduction + 55% primary / 18% secondary / 5% other status immunity', () => {
  assert.equal(RESISTANCE_CORE_NAMES.length, 6);
  assert.equal(RESISTANCE_ALL_NAMES.length, 10);
  assert.equal(normalizeResistance(null), null);

  const res = peakResistance({primary: '睡眠', secondary: '疲惫'});
  assert.equal(res.fixedPct, 35);
  assert.equal(res.percentPct, 35);
  assert.equal(res.critPct, 35);
  assert.equal(res.primary, 8); // 睡眠
  assert.equal(res.secondary, 6); // 疲惫

  // 1) 35% fixed damage reduction & 35% critResist auto-populated
  const data = makeLabWorld();
  const bRes = createBattle({
    seed: 5,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 300}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200}, resistance: res},
    ],
  }, data);
  assert.equal(bRes.fighters[1].critResist, 35);
  const r1 = stepBattle(bRes, [2, 4], data); // 200 fixed damage -> 200 * 0.65 = 130!
  assert.equal(1000 - r1.fighters[1].hp, 130, '35% fixed resistance should cut 200 fixed dmg to 130');

  // 2) Statistical check of 55% primary (睡眠=8), 18% secondary (疲惫=6), 5% other (麻痹=5), 0% positive (雷解=32)
  let seed = 1234567;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const trialBlocked = (statusId, N = 600) => {
    let blocked = 0;
    for (let i = 0; i < N; i++) {
      const f = {name: 'T', statuses: [], effects: [], resistance: res};
      const ok = applyStatus(f, statusId, 2, () => {}, null, false, rng);
      if (!ok) blocked++;
    }
    return blocked / N;
  };
  const bSleep = trialBlocked(8);
  const bTired = trialBlocked(6);
  const bPara = trialBlocked(5);
  const bPos = trialBlocked(32, 100);
  assert.ok(bSleep > 0.48 && bSleep < 0.62, `expected ~55% sleep resist, got ${(bSleep * 100).toFixed(1)}%`);
  assert.ok(bTired > 0.12 && bTired < 0.25, `expected ~18% tired resist, got ${(bTired * 100).toFixed(1)}%`);
  assert.ok(bPara > 0.02 && bPara < 0.09, `expected ~5% other resist, got ${(bPara * 100).toFixed(1)}%`);
  assert.equal(bPos, 0, 'positive buff status (雷解) must never be resisted');
});
});

describe('gems', () => {
const types = [
  {id: 1, en: ['normal'], cn: '普通'},
  {id: 2, en: ['fire'], cn: '火'},
  {id: 3, en: ['water'], cn: '水'},
  {id: 4, en: ['grass'], cn: '草'},
  {id: 5, en: ['ghost'], cn: '暗影'},
];

const MUL = {
  normal: {normal: 1, fire: 1, water: 1, grass: 1, ghost: 0},
  fire: {normal: 1, fire: 0.5, water: 0.5, grass: 2, ghost: 1},
  water: {normal: 1, fire: 2, water: 0.5, grass: 0.5, ghost: 1},
  grass: {normal: 1, fire: 0.5, water: 2, grass: 0.5, ghost: 1},
  ghost: {normal: 0, fire: 1, water: 1, grass: 1, ghost: 2},
};

const relations = Object.entries(MUL).map(([type, opp]) => ({
  type,
  Opponent: Object.entries(opp).map(([t, multiple]) => ({type: t, multiple})),
}));

function makeWorld(movePatch = {}, {A = {}, B = {}} = {}) {
  const moves = [1, 2, 3, 4, 5, 6].map(ID => ({
    ID,
    Name: ['固威攻', '变威攻', '属性技', '微弱火攻', '第五特攻', '无效普攻'][ID - 1],
    Category: ID === 3 ? 4 : 1,
    Type: [1, 1, 1, 2, 2, 1][ID - 1],
    MaxPP: 10,
    Power: [100, 0, 0, 100, 150, 100][ID - 1],
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: ID === 2 ? [118] : [],
    SideEffectArg: ID === 2 ? [100, 100] : [],
    ...(movePatch[ID] ?? {}),
  }));
  const stats = {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 250};
  const monsters = [1, 2].map(ID => ({
    ID,
    DefName: ID === 1 ? '甲方' : '乙方',
    Type: ID === 1 ? (A.Type ?? 1) : (B.Type ?? 1),
    regularMoveIds: [1, 2, 3, 4, 6],
    fifthMoveIds: [5],
    stats,
    ...(ID === 1 ? A : B),
  }));
  return {
    data: {
      types,
      relations,
      effects: [
        {id: 14, argsNum: 1, info: '冻伤'},
        {id: 29, argsNum: 1, info: '固伤'},
        {id: 118, argsNum: 2, info: '威力区间'},
        {id: 583, argsNum: 1, info: '归零PP'},
        {id: 756, argsNum: 2, info: '异常'},
        {id: 1237, argsNum: 0, info: '双方归零PP'},
        {id: 1528, argsNum: 1, info: '真伤'},
      ],
      moves,
      monsters,
      gems: DEFAULT_GEMS,
    },
    stats,
  };
}

function makePair(opts = {}) {
  const {data, stats} = makeWorld(opts.moves, opts.monsters);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1,
    moveIds: opts.moveIds?.[i] ?? [1, 2, 3, 4],
    stats: opts.panel?.[i] ?? stats,
    ...(opts.equipment?.[i] ? {equipment: opts.equipment[i]} : {}),
  }));
  const state = createBattle({seed: opts.seed ?? 1, challenger: 0, boss: opts.boss ?? 0, fighters}, data);
  return {state, data};
}

test('DEFAULT_GEMS matches data/client-decoded/gems.json across all 36 families / 245 gems', () => {
  const jsonPath = 'data/client-decoded/gems.json';
  if (fs.existsSync(jsonPath)) {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).data.Gems.Gem;
    assert.equal(DEFAULT_GEMS.length, raw.length);
    for (let i = 0; i < raw.length; i++) {
      assert.equal(DEFAULT_GEMS[i].ID, raw[i].ID);
      assert.equal(DEFAULT_GEMS[i].Category, raw[i].Category);
      assert.equal(DEFAULT_GEMS[i].Lv, raw[i].Lv);
      assert.equal(DEFAULT_GEMS[i].Name, raw[i].Name);
      assert.equal(DEFAULT_GEMS[i].SkillEffects[0].Effect.EffectId, raw[i].SkillEffects[0].Effect.EffectId);
      assert.deepEqual(DEFAULT_GEMS[i].SkillEffects[0].Effect.Param ?? null, raw[i].SkillEffects[0].Effect.Param ?? null);
    }
  }
  assert.equal(listGems().length, 245);
  assert.equal(listGemFamilies().length, 36);
  assert.equal(gemById(1800130).name, '威力宝石Lv10');
});

test('gem slot validation: fifth skills and unequipped moves reject gems; records replay identically', () => {
  const {data, stats} = makeWorld();
  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4, 5], stats, equipment: {gems: {5: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /第五技能不能装备刻印宝石/);

  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {6: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /宝石只能绑定到已携带的普通技能/);

  const initial = {
    seed: 42,
    challenger: 0,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {1: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  };
  const b0 = createBattle(initial, data);
  const b1 = stepBattle(b0, [1, 3], data);
  const rec = makeBattleRecord(initial, [[1, 3]], b1, data);
  const replayed = replayBattleRecord(rec, data);
  assert.equal(replayed.fighters[1].hp, b1.fighters[1].hp);
  assert.equal(replayed.fighters[0].moves[0].gemId, 1800130);
});

test('威力宝石 (1402..1411) adds flat power exempt from burn/traits and ignores 变威力 & status moves', () => {
  // Burn reduces move Power (100 -> 50) BEFORE 威力宝石Lv10 (+30 -> 80).
  const fixedPlain = makePair({seed: 3});
  const fixedGem = makePair({seed: 3, equipment: [{gems: {1: 1800130}}, null]});
  applyStatus(fixedPlain.state.fighters[0], 3, 2, () => {});
  applyStatus(fixedGem.state.fighters[0], 3, 2, () => {});
  const rPlain = stepBattle(fixedPlain.state, [1, 3], fixedPlain.data);
  const rGem = stepBattle(fixedGem.state, [1, 3], fixedGem.data);
  const dPlain = 1000 - rPlain.fighters[1].hp;
  const dGem = 1000 - rGem.fighters[1].hp;
  // Same roll/seed: 50 power vs 80 power -> 80/50 boost!
  assert.ok(dGem > dPlain);
  // Compare exact ratio against expected power 80 with trait modifyOutgoing +50% power (which still scales base 100, NOT gem +30)
  const burnedTraitGem = makePair({seed: 3, equipment: [{gems: {1: 1800130}}, null]});
  burnedTraitGem.state.fighters[0].traits = [{op: 'mulPower', hook: 'modifyOutgoing', pct: 50}];
  applyStatus(burnedTraitGem.state.fighters[0], 3, 2, () => {});
  const rTraitGem = stepBattle(burnedTraitGem.state, [1, 3], burnedTraitGem.data);
  const dTraitGem = 1000 - rTraitGem.fighters[1].hp;
  // Base power: 100 * 0.5 * 1.5 = 75, then +30 = 105 (whereas if gem was scaled: (50+30)*1.5 = 120)
  assert.ok(dTraitGem > dGem && dTraitGem < Math.floor(dGem * 1.5));

  // Variable power (move 2: sideEffect 118 -> 100) MUST NOT gain 威力宝石 bonus.
  const varPlain = makePair({seed: 3});
  const varGem = makePair({seed: 3, equipment: [{gems: {2: 1800130}}, null]});
  assert.equal(
    stepBattle(varGem.state, [2, 3], varGem.data).fighters[1].hp,
    stepBattle(varPlain.state, [2, 3], varPlain.data).fighters[1].hp,
  );
});

test('绝命宝石 (1707) boosts super-effective hits including 变威力 (PVP only); 逆命宝石 (1712..1716) neutralizes weak fixed-power hits only', () => {
  // Monster B is Grass (4), Move 4 is Fire (2 -> 2x vs Grass). Move 2 override to Fire + sideEffect 118 (变威力).
  const moves = {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}};
  const base = makePair({seed: 5, moves, monsters: {B: {Type: 4}}, equipment: [null, null]});
  const gem = makePair({seed: 5, moves, monsters: {B: {Type: 4}}, equipment: [{gems: {2: 1800230}}, null]}); // 绝命宝石Ⅴ +25%
  const d0 = 1000 - stepBattle(base.state, [2, 3], base.data).fighters[1].hp;
  const d1 = 1000 - stepBattle(gem.state, [2, 3], gem.data).fighters[1].hp;
  assert.equal(d1, Math.floor(d0 * 1.25));

  // PVE (boss=1): 绝命宝石 is inactive
  const pve = makePair({seed: 5, boss: 1, moves, monsters: {B: {Type: 4}}, equipment: [{gems: {2: 1800230}}, null]});
  assert.equal(1000 - stepBattle(pve.state, [2, 3], pve.data).fighters[1].hp, d0);

  // 逆命宝石Ⅴ (1800225, 25%): Monster B is Water (3), Move 4 is Fire (2 -> 0.5x weak)
  // Find a seed whose random roll triggers 逆命 (<25). Fixed-power Move 4 turns 0.5x -> 1x; var-power Move 2 stays 0.5x!
  let foundSeed = null;
  for (let s = 1; s < 50; s++) {
    const t0 = makePair({seed: s, monsters: {B: {Type: 3}}, equipment: [null, null]});
    const t1 = makePair({seed: s, monsters: {B: {Type: 3}}, equipment: [{gems: {4: 1800225}}, null]});
    const dmg0 = 1000 - stepBattle(t0.state, [4, 3], t0.data).fighters[1].hp;
    const dmg1 = 1000 - stepBattle(t1.state, [4, 3], t1.data).fighters[1].hp;
    if (dmg1 > dmg0 * 1.5) { foundSeed = s; break; }
  }
  assert.ok(foundSeed != null, 'expected at least one seed to trigger 25% 逆命宝石');

  // On variable-power Fire move vs Water, 逆命宝石 MUST NOT neutralize
  const varWeak0 = makePair({seed: foundSeed, moves, monsters: {B: {Type: 3}}});
  const varWeak1 = makePair({seed: foundSeed, moves, monsters: {B: {Type: 3}}, equipment: [{gems: {2: 1800225}}, null]});
  assert.equal(
    1000 - stepBattle(varWeak1.state, [2, 3], varWeak1.data).fighters[1].hp,
    1000 - stepBattle(varWeak0.state, [2, 3], varWeak0.data).fighters[1].hp,
  );
});

test('真目宝石 (2184..2188), 疾风宝石 (1912..1916), 迅雷宝石 (1917..1921)', () => {
  // 疾风Ⅴ (1800255: self hp < 150 -> prio +1) & 迅雷Ⅴ (1800260: target hp < 150 -> prio +1)
  const g1 = makePair({seed: 1, equipment: [{gems: {1: 1800255}}, null]});
  g1.state.fighters[0].hp = 120;
  g1.state.fighters[0].stats.spd = 100; // slower than B
  const pOrder = previewTurnOrder(g1.state, [1, 1], g1.data);
  assert.equal(pOrder.first, 0);
  const g1Step = stepBattle(g1.state, [1, 1], g1.data);
  assert.ok(g1Step.events[0].text.includes('甲方'));

  const g2 = makePair({seed: 1, equipment: [{gems: {1: 1800260}}, null]});
  g2.state.fighters[1].hp = 140;
  g2.state.fighters[0].stats.spd = 100;
  assert.equal(previewTurnOrder(g2.state, [1, 1], g2.data).first, 0);

  // 真目Ⅴ (1800270: +10% accuracy and ignore up to 5 negative accuracy stages in PVP)
  const accMoves = {1: {MustHit: false, Accuracy: 100}};
  let hitsBase = 0, hitsGem = 0;
  for (let s = 1; s <= 40; s++) {
    const b0 = makePair({seed: s, moves: accMoves});
    const b1 = makePair({seed: s, moves: accMoves, equipment: [{gems: {1: 1800270}}, null]});
    b0.state.fighters[0].stages.accuracy = -5;
    b1.state.fighters[0].stages.accuracy = -5;
    if (stepBattle(b0.state, [1, 3], b0.data).fighters[1].hp < 1000) hitsBase++;
    if (stepBattle(b1.state, [1, 3], b1.data).fighters[1].hp < 1000) hitsGem++;
  }
  assert.equal(hitsGem, 40);
  assert.ok(hitsBase < 30);
});

test('活力维持 (1703), 活力消耗 (1704), 活力恢复 (1705), 活力保留 (2517..2521), 竭力宝石 (2215)', () => {
  // 活力保留Ⅴ (1800305: 100% keep 2 PP for first 2 rounds when cleared by 583/1237)
  const movesZero = {3: {SideEffect: [583], SideEffectArg: [1]}};
  const keepBattle = makePair({
    seed: 1,
    moves: movesZero,
    equipment: [{gems: {1: 1800305}}, null],
  });
  // Only leave move 1 for A by zeroing others, or test 1237 (all moves cleared)
  keepBattle.data.moves[2].SideEffect = [1237];
  keepBattle.data.moves[2].SideEffectArg = [];
  const afterR1 = stepBattle(keepBattle.state, [1, 3], keepBattle.data);
  assert.equal(afterR1.fighters[0].moves[0].pp, 2); // retained 2 PP!
  assert.equal(afterR1.fighters[0].moves[1].pp, 0); // unbound move cleared to 0!

  // 竭力Ⅴ (1800285: +8% per 20% PP consumed) on move 1 (MaxPP 10 -> after consuming 1 PP, 10% = 0 steps; at pp=6 before cast -> 5/10=50% = 2 steps = +16%)
  const fullPp = makePair({seed: 9, equipment: [{gems: {1: 1800285}}, null]});
  const lowPp = makePair({seed: 9, equipment: [{gems: {1: 1800285}}, null]});
  lowPp.state.fighters[0].moves[0].pp = 6; // after cast pp=5 => 50% consumed => floor(50/20)=2 => +16%
  const dFull = 1000 - stepBattle(fullPp.state, [1, 3], fullPp.data).fighters[1].hp;
  const dLow = 1000 - stepBattle(lowPp.state, [1, 3], lowPp.data).fighters[1].hp;
  assert.equal(dLow, Math.floor(dFull * 1.16));

  // 活力消耗Ⅴ (1800210: 20%) & 活力恢复Ⅴ (1800215: 20%) & 活力维持Ⅴ (1800205: 25%)
  let savedPp = false, drainedOpp = false, restoredSelf = false;
  for (let s = 1; s <= 40; s++) {
    const m = makePair({seed: s, equipment: [{gems: {1: 1800205, 4: 1800210, 2: 1800215}}, null]});
    m.state.fighters[0].moves[1].pp = 5;
    const sA = stepBattle(m.state, [1, 3], m.data);
    if (sA.fighters[0].moves[0].pp === 10) savedPp = true;
    const m2 = makePair({seed: s, equipment: [{gems: {4: 1800210}}, null]});
    const sB = stepBattle(m2.state, [4, 3], m2.data);
    if (sB.fighters[1].moves[0].pp === 9) drainedOpp = true;
    const m3 = makePair({seed: s, equipment: [{gems: {2: 1800215}}, null]});
    m3.state.fighters[0].moves[0].pp = 5;
    const sC = stepBattle(m3.state, [2, 3], m3.data);
    if (sC.fighters[0].moves[0].pp === 6) restoredSelf = true;
  }
  assert.ok(savedPp && drainedOpp && restoredSelf);
});

test('致命一击 (543), 爆伤 (2216), 追命 (1706), 强能 (2183), 秘咒 (2511..2515), 失力 (2516), 护盾/护罩回溯 (2522/2523)', () => {
  // 追命Ⅴ (1800220: 20% maxHP drain when hit deals 0 attack dmg in PVP): ghost B immune to normal move 6
  const zm = makePair({seed: 2, moveIds: [[1, 2, 3, 6], [1, 2, 3, 4]], monsters: {B: {Type: 5}}, equipment: [{gems: {6: 1800220}}, null]});
  zm.state.fighters[0].hp = 500;
  const zmAfter = stepBattle(zm.state, [6, 3], zm.data);
  assert.equal(zmAfter.fighters[1].hp, 800); // drained 200 (20% of 1000)
  assert.equal(zmAfter.fighters[0].hp, 700);

  // 致命一击Lv10 (1800100: +8% crit rate) & 强能Ⅴ (1800275: +25% when statUp in PVP only)
  let critBase = 0, critGemCount = 0;
  for (let s = 1; s <= 120; s++) {
    const a0 = makePair({seed: s});
    const a1 = makePair({seed: s, equipment: [{gems: {1: 1800100}}, null]});
    if (stepBattle(a0.state, [1, 3], a0.data).events.some(e => e.crit)) critBase++;
    if (stepBattle(a1.state, [1, 3], a1.data).events.some(e => e.crit)) critGemCount++;
  }
  assert.ok(critGemCount > critBase);

  const qnBase = makePair({seed: 9});
  const qnGem = makePair({seed: 9, equipment: [{gems: {1: 1800275}}, null]});
  const qnPve = makePair({seed: 9, boss: 1, equipment: [{gems: {1: 1800275}}, null]});
  qnBase.state.fighters[0].stages.atk = 1;
  qnGem.state.fighters[0].stages.atk = 1;
  qnPve.state.fighters[0].stages.atk = 1;
  const q0 = 1000 - stepBattle(qnBase.state, [1, 3], qnBase.data).fighters[1].hp;
  const q1 = 1000 - stepBattle(qnGem.state, [1, 3], qnGem.data).fighters[1].hp;
  const qPve = 1000 - stepBattle(qnPve.state, [1, 3], qnPve.data).fighters[1].hp;
  assert.equal(q1, Math.floor(q0 * 1.25));
  assert.equal(qPve, q0);

  // 爆伤Ⅴ (1800290: +25% crit damage)
  const critPlain = makePair({seed: 7});
  const critGem = makePair({seed: 7, equipment: [{gems: {1: 1800290}}, null]});
  critPlain.state.fighters[0].mustCritHits = 1;
  critGem.state.fighters[0].mustCritHits = 1;
  const cp = 1000 - stepBattle(critPlain.state, [1, 3], critPlain.data).fighters[1].hp;
  const cg = 1000 - stepBattle(critGem.state, [1, 3], critGem.data).fighters[1].hp;
  // Base incoming = cp/2; with 225% crit damage it becomes Math.floor(incoming * 225 / 100)
  assert.equal(cg, applyCritDamage(Math.floor(cp / 2), 25, 0));

  // 秘咒Ⅴ (1800295: >50% chance status gets +25%; <=50% not boosted)
  const movesStatus = {
    3: {SideEffect: [756], SideEffectArg: [75, 1]}, // 75% freeze (>50%)
    4: {Category: 4, Power: 0, SideEffect: [756], SideEffectArg: [20, 1]}, // 20% (<=50%)
  };
  const mz = makePair({seed: 1, moves: movesStatus, equipment: [{gems: {1: 1800295}}, null]});
  const mz1 = stepBattle(mz.state, [1, 1], mz.data); // A uses move 1 -> gains nextStatusBoost
  assert.ok(mz1.fighters[0].nextStatusBoost);
  // First try <=50% status (move 4 -> 20%): does NOT consume nextStatusBoost
  const mz2 = stepBattle(mz1, [4, 1], mz.data);
  assert.ok(mz2.fighters[0].nextStatusBoost);
  // Next try >50% status (move 3 -> 75% + 25% = 100%): consumes nextStatusBoost and guaranteed freeze!
  const mz3 = stepBattle(mz2, [3, 1], mz.data);
  assert.ok(mz3.events.some(e => e.text.includes('秘咒宝石')));
  assert.equal(mz3.fighters[1].statuses.some(s => s.id === 1), true);
  assert.equal(mz3.fighters[0].nextStatusBoost, null);

  // 失力Ⅴ (1800300: foe -1 level => -4% atk dmg, max -40%): B has -6 total stages => -24% dmg when A acts first
  const shiliBase = makePair({seed: 4});
  const shiliGem = makePair({seed: 4, equipment: [{gems: {3: 1800300}}, null]});
  shiliBase.state.fighters[0].stats.spd = 400;
  shiliGem.state.fighters[0].stats.spd = 400;
  shiliBase.state.fighters[1].stages.atk = -3;
  shiliBase.state.fighters[1].stages.def = -3; // total 6 down => 24%
  shiliGem.state.fighters[1].stages.atk = -3;
  shiliGem.state.fighters[1].stages.def = -3;
  const dNoSl = 1000 - stepBattle(shiliBase.state, [3, 1], shiliBase.data).fighters[0].hp;
  const dWithSl = 1000 - stepBattle(shiliGem.state, [3, 1], shiliGem.data).fighters[0].hp;
  assert.equal(dWithSl, Math.ceil(Math.round(dNoSl * 0.76 * 1e9) / 1e9));

  // 护盾回溯Ⅴ (1800310) & 护罩回溯Ⅴ (1800315): 25% of previous round lost shield/barrier, max 120
  const backtrack = makePair({seed: 5, equipment: [{gems: {3: 1800310, 4: 1800315}}, null]});
  backtrack.state.fighters[0].shield = 200;
  backtrack.state.fighters[0].barrier = 800;
  const r1 = stepBattle(backtrack.state, [3, 1], backtrack.data);
  // B's attack absorbed some shield from A
  const shieldLost = r1.fighters[0].shieldLostThisRound;
  assert.ok(shieldLost > 0);
  // Clear barrier via pink/barrier damage? Test direct shieldLostThisRound & barrierLostThisRound on state directly:
  r1.fighters[0].barrierLostThisRound = 400;
  const r2 = stepBattle(r1, [3, 3], backtrack.data);
  const expectedShieldGain = Math.min(120, Math.floor(shieldLost * 25 / 100));
  assert.equal(r2.fighters[0].shield, (200 - shieldLost) + expectedShieldGain);
  const r3 = stepBattle(r2, [4, 3], backtrack.data);
  // On round 3, barrier backtrack happens only if lost in round 2; let's check move 4 on round 2:
  r1.fighters[0].barrier = 0;
  const r2Barrier = stepBattle(r1, [4, 3], backtrack.data);
  assert.equal(r2Barrier.fighters[0].barrier, 100); // floor(400 * 25 / 100) = 100
});

test('strategy.mjs aligns with gems: expectedDamage, actionPriorityValue, compactData', () => {
  const {data} = makeWorld({2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}});
  const {state} = makePair({
    seed: 1,
    moves: {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}},
    monsters: {B: {Type: 4}}, // B Grass -> Move 2 Fire is 2x
    equipment: [{gems: {1: 1800130, 2: 1800230, 3: 1800255}}, null],
  });
  const compacted = compactData(state, data);
  assert.equal(compacted.gems.length, 3);

  // 疾风Ⅴ priority in actionPriorityValue
  state.fighters[0].hp = 100;
  assert.equal(actionPriorityValue(state, 3, 0, compacted), 1);

  // 威力宝石Lv10 (+30) raises expectedDamage of fixed-power Move 1, NOT variable Move 2
  const basePair = makePair({seed: 1, moves: {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}}, monsters: {B: {Type: 4}}});
  const eFixed0 = expectedDamage(basePair.state.fighters[0], basePair.state.fighters[1], basePair.data.moves[0], basePair.data, basePair.state).dealt;
  const eFixed1 = expectedDamage(state.fighters[0], state.fighters[1], data.moves[0], compacted, state).dealt;
  assert.ok(eFixed1 > eFixed0);

  // 绝命Ⅴ (+25%) raises 变威力 super-effective expectedDamage
  const eVar0 = expectedDamage(basePair.state.fighters[0], basePair.state.fighters[1], basePair.data.moves[1], basePair.data, basePair.state).dealt;
  const eVar1 = expectedDamage(state.fighters[0], state.fighters[1], data.moves[1], compacted, state).dealt;
  assert.equal(eVar1, Math.floor(eVar0 * 1.25));
});

test('max 3 gems per fighter, Peak Skill Stones (神秘-S/机械-S/电-S), and 秘咒Ⅴ on 1365 + 18% resist pierce', () => {
  const {data, stats} = makeWorld({
    // Add 1365 (艾夏拉净灵咒式 80% 睡眠) on move 1 & priority +3 on move 4
    1: {SideEffect: [1365], SideEffectArg: [80, 8, 20, 5]},
    4: {Priority: 3},
  });
  data.effects.push({id: 1365, argsNum: 4, info: '净灵咒概率睡眠'});
  // Make types 5(电), 6(机械), 14(神秘) exist in synthetic world
  data.types.push({id: 5, en: ['elec']}, {id: 6, en: ['mech']}, {id: 14, en: ['myst']});
  for (const t of ['elec', 'mech', 'myst']) {
    data.relations.push({type: t, Opponent: data.types.map(x => ({type: x.en[0], multiple: 1}))});
  }

  // 1) 单宠至多 3 颗宝石硬校验
  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {1: 1800126, 2: 1800265, 3: 1800205, 4: 1800255}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /至多给 3 个普通技能装备刻印宝石/);

  // 2) 技能石：神秘-S / 机械-S / 电-S 自动按物/特攻匹配，可装宝石，单宠至多 1 颗
  const physMon = {...data.monsters[0], Atk: 150, SpAtk: 80};
  const spMon = {...data.monsters[0], Atk: 80, SpAtk: 150};
  const shenmiPhys = moveStoneIdForMonster('shenmi_s', physMon);
  const jixieSp = moveStoneIdForMonster('jixie_s', spMon);
  const dianPhys = moveStoneIdForMonster('dian_s', physMon);
  assert.equal(resolveMoveStoneMove(shenmiPhys).Category, 1);
  assert.equal(resolveMoveStoneMove(shenmiPhys).Power, 160);
  assert.equal(resolveMoveStoneMove(shenmiPhys).MaxPP, 2);
  assert.equal(resolveMoveStoneMove(jixieSp).Category, 2);
  assert.equal(resolveMoveStoneMove(dianPhys).Type, 5);

  // buildStoneMoveVariants 保留先3（move 4），只替换槽 0/1/2 => 1 + 3*3 = 10 种
  const variants = buildStoneMoveVariants([1, 2, 3, 4, 5], physMon, data, PEAK_SKILL_STONE_KEYS);
  assert.equal(variants.length, 10);
  assert.ok(variants.every(v => v.moveIds[3] === 4 && v.moveIds[4] === 5));

  // 允许带 1 颗技能石并给技能石绑宝石
  const stoneState = createBattle({
    seed: 2,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, shenmiPhys, 4, 5], stats, equipment: {gems: {[shenmiPhys]: 1800205}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data);
  const afterStone = stepBattle(stoneState, [shenmiPhys, 3], data);
  assert.ok(afterStone.fighters[1].hp < 1000, 'skill stone deals attack damage');
  assert.throws(() => createBattle({
    seed: 2,
    fighters: [
      {monsterId: 1, moveIds: [shenmiPhys, dianPhys, 3, 4], stats},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /至多携带 1 颗技能石/);

  // 3) 秘咒Ⅴ 绑定在 1365（80% 睡眠）上：80%+25% -> 100%，且击穿 18% 副抗 -> 20 个不同种子全部 100% 命中睡眠！
  const secSleepRes = peakResistance({primary: '疲惫', secondary: '睡眠'}); // 睡眠 18% 副抗
  let sleepWithMz = 0;
  let sleepPlain = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const sMz = createBattle({
      seed,
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: 300}, equipment: {gems: {1: 1800295}}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats, resistance: secSleepRes},
      ],
    }, data);
    const nMz = stepBattle(sMz, [1, 3], data);
    if (nMz.fighters[1].statuses.some(s => s.id === 8)) sleepWithMz++;

    const sPlain = createBattle({
      seed,
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: 300}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats, resistance: secSleepRes},
      ],
    }, data);
    const nPlain = stepBattle(sPlain, [1, 3], data);
    if (nPlain.fighters[1].statuses.some(s => s.id === 8)) sleepPlain++;
  }
  assert.equal(sleepWithMz, 30, '秘咒Ⅴ on 1365 must boost 80%->100% and pierce 18% secondary resistance (30/30)');
  assert.ok(sleepPlain < 30, 'without 秘咒Ⅴ, 80% * 82% = 65.6% should miss sleep on some seeds');
});
});

describe('suit-chenxi', () => {
const chenxiEquip = {suit: 'chenxi_zhixing', goggles: null, title: null};
const yingyiEquip = {suit: 'yingyi_caijue', goggles: null, title: null};

function world(movePatch = {}) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: ['弱攻', '强攻', '属性', '微攻'][ID - 1],
    Category: ID === 3 ? 4 : 1,
    Type: 2,
    MaxPP: 20,
    Power: [100, 180, 0, 40][ID - 1],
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
    DefName: ID === 1 ? '晨曦方' : '对手方',
    Type: 1,
    HP: 100, Atk: 100, Def: 100, SpAtk: 80, SpDef: 80, Spd: 80,
    regularMoveIds: [1, 2, 3, 4],
    fifthMoveIds: [],
  }));
  const data = {
    moves,
    effects: [
      {id: 46, argsNum: 1, info: '抵挡1次攻击'},
      {id: 491, argsNum: 2, info: '减伤'},
    ],
    types: [{id: 1, en: ['a']}, {id: 2, en: ['b']}],
    relations: ['a', 'b'].map((type) => ({type, Opponent: [{type: 'a', multiple: 1}, {type: 'b', multiple: 1}]})),
    monsters,
  };
  return {data, monsters};
}

function makeBattle(opts = {}) {
  const {data} = world(opts.moves);
  const panel = opts.panel ?? [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 200},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 100},
  ];
  const fighters = [0, 1].map((i) => ({
    monsterId: i + 1,
    moveIds: [1, 2, 3, 4],
    stats: panel[i],
    ...(opts.equipment?.[i] ? {equipment: opts.equipment[i]} : {}),
  }));
  const state = createBattle({seed: opts.seed ?? 1, boss: opts.boss ?? 0, challenger: opts.challenger ?? 0, fighters}, data);
  return {state, data};
}

test('chenxi_zhixing metadata, panel bonus (+60 HP / +60 Spd), and 晨曦/影翼 two-way selection pool', () => {
  assert.equal(CHENXI_IGNORE_FOE_SPD, 10);
  assert.equal(CHENXI_OUTGOING_BASE_PCT, 10);
  assert.equal(CHENXI_OUTGOING_HIGH_PCT, 20);
  assert.equal(CHENXI_FIXED_BASE, 100);
  assert.equal(CHENXI_FIXED_HIGH, 200);
  assert.equal(CHENXI_INCOMING_BASE_PCT, 10);
  assert.equal(CHENXI_INCOMING_LOW_PCT, 20);
  assert.equal(CHENXI_HEAL_BASE, 100);
  assert.equal(CHENXI_HEAL_LOW, 200);

  const suit = SUITS.chenxi_zhixing;
  assert.equal(suit.id, 'chenxi_zhixing');
  assert.equal(suit.suitId, 447);
  assert.equal(suit.name, '晨曦之星战甲');
  assert.deepEqual(suit.pieces, ['晨曦战盔', '晨曦机甲', '晨曦束腰', '晨曦战靴']);
  assert.deepEqual(suit.bonus, {hp: 60, spd: 60});
  assert.match(suit.description, /速度、体力\+60/);
  assert.match(suit.description, /忽略对手10点速度/);
  assert.match(suit.description, /附加100点固定伤害/);
  assert.match(suit.description, /恢复100点体力/);

  // 选择池去掉皇御，仅保留晨曦与影翼二选一
  assert.deepEqual(SELECTABLE_SUIT_IDS, ['chenxi_zhixing', 'yingyi_caijue']);
  assert.deepEqual(listSuits().map((s) => s.id), ['chenxi_zhixing', 'yingyi_caijue']);
  assert.deepEqual(SUIT_POOL, ['chenxi_zhixing', 'yingyi_caijue']);
  assert.ok(!listSuits().some((s) => s.id === 'huangyu_shenlin'), 'listSuits must exclude huangyu_shenlin');
  // 底层 suitById 保留历史兼容
  assert.equal(suitById('huangyu_shenlin').id, 'huangyu_shenlin');

  // 面板加成测试：+60 HP, +60 Spd，不影响双攻双防
  const racial = {HP: 140, Atk: 130, Def: 110, SpAtk: 80, SpDef: 105, Spd: 135};
  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha'});
  const withChenxi = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha', equipment: chenxiEquip});
  assert.equal(withChenxi.hp, bare.hp + 60);
  assert.equal(withChenxi.spd, bare.spd + 60);
  assert.equal(withChenxi.atk, bare.atk);
  assert.equal(withChenxi.def, bare.def);
  assert.equal(withChenxi.spAtk, bare.spAtk);
  assert.equal(withChenxi.spDef, bare.spDef);

  // RL buildPeakFighterConfig 默认套装为晨曦，sampleTeamBuildConfigs 仅采样晨曦与影翼
  const {monsters} = world();
  const entry = {id: 1, moveIds: [1, 2, 3, 4], soulMode: 'off', monster: monsters[0]};
  const defaultCfg = buildPeakFighterConfig(entry, monsters[0]);
  assert.equal(defaultCfg.equipment.suit, 'chenxi_zhixing');
  const seen = new Set();
  let rngState = 12345;
  const rand = () => { rngState = (rngState * 1664525 + 1013904223) >>> 0; return rngState / 0x100000000; };
  for (let i = 0; i < 40; i++) {
    const team = sampleTeamBuildConfigs([entry], [0], rand, {suitWeights: [0.5, 0.5]});
    seen.add(team[0].equipment.suit);
  }
  assert.deepEqual([...seen].sort(), ['chenxi_zhixing', 'yingyi_caijue']);
});

test('chenxi_zhixing: turnStart ignores 10 foe speed only when self has no abnormal status', () => {
  // 晨曦方速度 300，对手方速度 309（快 9 点）-> 晨曦方无异常忽略对手 10 速，有效速度 300 vs 299，晨曦方先手！
  const {state: sOutspeed, data} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 309},
    ],
    equipment: [chenxiEquip, null],
  });
  assert.equal(actingSpeed(sOutspeed.fighters[0], sOutspeed.fighters[1], sOutspeed), 300);
  assert.equal(actingSpeed(sOutspeed.fighters[1], sOutspeed.fighters[0], sOutspeed), 299);
  assert.equal(previewTurnOrder(sOutspeed, [1, 1], data).first, 0);

  // 让对手使用强攻（先杀掉血线测试顺序：先手方先在事件日志中出手）
  const r1 = stepBattle(sOutspeed, [1, 1], data);
  const atkEvents = r1.events.filter((e) => e.damage != null);
  assert.equal(atkEvents.length, 2);
  assert.match(atkEvents[0].text, /^对手方 受到/, 'unstatused chenxi holder (300 spd) must act before 309 spd foe');

  // 恰好快 10 点（300 vs 310）-> 扣 10 后同速 (300 vs 300)
  const {state: sTie} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 310},
    ],
    equipment: [chenxiEquip, null],
  });
  assert.equal(previewTurnOrder(sTie, [1, 1], data).speedTie, true);

  // 晨曦方处于异常状态（例如烧伤 id=3）时，不忽略对手 10 速 -> 309 速对手先手
  const {state: sStatused} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 309},
    ],
    equipment: [chenxiEquip, null],
  });
  sStatused.fighters[0].statuses.push({id: 3, name: '烧伤', turns: 2});
  assert.equal(actingSpeed(sStatused.fighters[1], sStatused.fighters[0], sStatused), 309);
  assert.equal(previewTurnOrder(sStatused, [1, 1], data).first, 1);
  const rStatused = stepBattle(sStatused, [1, 1], data);
  const statusedAtkEvents = rStatused.events.filter((e) => e.damage != null);
  assert.match(statusedAtkEvents[0].text, /^晨曦方 受到/, 'statused chenxi holder must NOT ignore foe 10 speed');

  // 双方均穿晨曦且无异常，同速 300 vs 300 相互抵消仍为同速
  const {state: sMirror} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
    ],
    equipment: [chenxiEquip, chenxiEquip],
  });
  assert.equal(actingSpeed(sMirror.fighters[0], sMirror.fighters[1], sMirror), 290);
  assert.equal(actingSpeed(sMirror.fighters[1], sMirror.fighters[0], sMirror), 290);
  assert.equal(previewTurnOrder(sMirror, [1, 1], data).speedTie, true);
});

test('chenxi_zhixing: outgoing +10%/+20% (strictly >1/2 HP) and afterAttack 100/200 fixed damage (incl. 0-red, excl. status/miss)', () => {
  const {state: sBase, data} = makeBattle({seed: 7});
  const baseRes = stepBattle(sBase, [1, 3], data);
  const baseRed = baseRes.events.find((e) => e.damage != null).damage;

  // 1) 高于 1/2 体力 (1001/2000): 红伤 +20%，攻击后附加 200 固定伤害
  const {state: sHigh} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sHigh.fighters[0].hp = 1001;
  const highRes = stepBattle(sHigh, [1, 3], data);
  const highRed = highRes.events.find((e) => e.damage != null).damage;
  assert.equal(highRed, Math.floor(baseRed * 1.2), 'HP > 1/2 should boost outgoing attack damage by +20%');
  assert.equal(2000 - highRes.fighters[1].hp, highRed + 200, 'HP > 1/2 should deal 200 afterAttack fixed damage');

  // 2) 恰好 1/2 体力 (1000/2000): 不满足“高于1/2”，保持基础 +10% 红伤与 100 固伤
  const {state: sExactHalf} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sExactHalf.fighters[0].hp = 1000;
  const halfRes = stepBattle(sExactHalf, [1, 3], data);
  const halfRed = halfRes.events.find((e) => e.damage != null).damage;
  assert.equal(halfRed, Math.floor(baseRed * 1.1), 'HP === 1/2 must use base +10% outgoing boost');
  assert.equal(2000 - halfRes.fighters[1].hp, halfRed + 100, 'HP === 1/2 must use base 100 fixed damage');

  // 3) 低于 1/2 体力 (999/2000): +10% 红伤与 100 固伤
  const {state: sLow} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sLow.fighters[0].hp = 999;
  const lowRes = stepBattle(sLow, [1, 3], data);
  const lowRed = lowRes.events.find((e) => e.damage != null).damage;
  assert.equal(lowRed, Math.floor(baseRed * 1.1));
  assert.equal(2000 - lowRes.fighters[1].hp, lowRed + 100);

  // 4) 0红攻击（对手开攻击免疫 / 狮盔）仍触发 200 晨曦粉伤，且粉伤走护罩通道
  const {state: sZeroRed} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sZeroRed.fighters[1].attackDamageImmuneHits = 1;
  sZeroRed.fighters[1].barrier = 50;
  const zeroRes = stepBattle(sZeroRed, [1, 3], data);
  assert.equal(zeroRes.events.find((e) => e.damage != null).damage, 0, 'red hit blocked to 0');
  assert.equal(zeroRes.fighters[1].barrier, 0, '200 fixed damage must consume 50 barrier');
  assert.equal(2000 - zeroRes.fighters[1].hp, 150, '0-red attack still deals 200 chenxi fixed damage (minus 50 barrier)');

  // 5) 使用属性技能或未命中不触发晨曦粉伤
  const {state: sStatusMove} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  const statusMoveRes = stepBattle(sStatusMove, [3, 3], data);
  assert.equal(statusMoveRes.fighters[1].hp, 2000, 'status move must not trigger chenxi fixed damage');

  const {state: sMiss, data: missData} = makeBattle({
    seed: 7,
    moves: {1: {MustHit: false, Accuracy: 0}},
    equipment: [chenxiEquip, null],
  });
  const missRes = stepBattle(sMiss, [1, 3], missData);
  assert.equal(missRes.fighters[1].hp, 2000, 'missed attack must not trigger chenxi fixed damage');
});

test('chenxi_zhixing: incoming -10%/-20% additive reduction and foe-attack +100/+200 heal with dynamic single-turn threshold crossing', () => {
  // 对手先手攻击晨曦方
  const panel = [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 50},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
  ];
  const {state: sBase, data} = makeBattle({seed: 9, panel});
  const baseDmg = stepBattle(sBase, [3, 1], data).events.find((e) => e.damage != null).damage;

  // 1) 高于 1/2 体力 (1800/2000): 减伤 10%，受击后若仍 >=1/2 则回血 100
  const {state: sHighDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sHighDef.fighters[0].hp = 1800;
  const highDefRes = stepBattle(sHighDef, [3, 1], data);
  const highTaken = highDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(highTaken, Math.ceil(Math.round(baseDmg * 0.9 * 1e9) / 1e9), 'HP >= 1/2 reduces incoming attack damage by 10%');
  assert.equal(highDefRes.fighters[0].hp, 1800 - highTaken + 100, 'HP >= 1/2 after hit heals 100 HP');

  // 2) 恰好 1/2 体力 (1000/2000): 受击判定时不是严格低于 1/2 -> 减伤 10%；但扣血后低于 1/2 -> 即时回血 200！
  const {state: sExactHalfDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sExactHalfDef.fighters[0].hp = 1000;
  const halfDefRes = stepBattle(sExactHalfDef, [3, 1], data);
  const halfTaken = halfDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(halfTaken, Math.ceil(Math.round(baseDmg * 0.9 * 1e9) / 1e9), 'HP === 1/2 uses base 10% incoming reduction');
  assert.equal(halfDefRes.fighters[0].hp, 1000 - halfTaken + 200, 'dropping strictly below 1/2 triggers doubled 200 heal');

  // 3) 低于 1/2 体力 (999/2000): 减伤 20% 且受击后回血 200；并且验证通用加算减伤（与 50% 通用减伤效果叠加为 70%）
  const {state: sLowDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sLowDef.fighters[0].hp = 999;
  const lowDefRes = stepBattle(sLowDef, [3, 1], data);
  const lowTaken = lowDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(lowTaken, Math.ceil(Math.round(baseDmg * 0.8 * 1e9) / 1e9), 'HP < 1/2 reduces incoming attack damage by 20%');
  assert.equal(lowDefRes.fighters[0].hp, 999 - lowTaken + 200, 'HP < 1/2 heals 200 HP after foe attack');

  const {state: sAddStack} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sAddStack.fighters[0].hp = 999;
  sAddStack.fighters[0].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  const stackTaken = stepBattle(sAddStack, [3, 1], data).events.find((e) => e.damage != null).damage;
  assert.equal(stackTaken, Math.ceil(Math.round(baseDmg * 0.3 * 1e9) / 1e9), 'chenxi -20% stacks additively with 50% generic reduction -> 70% total');

  // 4) 单回合动态跨血线联动：
  // 晨曦方先处于 1050/2000，对手先手微攻打到 960 (<1/2) -> 晨曦即时回血 200 回到 1160 (>1/2) -> 晨曦方同回合后手攻击享 +20% 增伤与 200 固伤！
  const {state: sCross} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sCross.fighters[0].hp = 1050;
  const crossRes = stepBattle(sCross, [1, 4], data);
  const crossHits = crossRes.events.filter((e) => e.damage != null);
  assert.equal(crossHits.length, 2);
  const crossTaken = crossHits[0].damage;
  assert.ok(1050 - crossTaken < 1000, 'foe first hit must push holder strictly below 1/2 HP');
  assert.equal(crossRes.fighters[0].hp, 1050 - crossTaken + 200, 'holder heals 200 back above 1/2 HP');
  assert.ok(crossRes.fighters[0].hp > 1000, 'holder is now strictly above 1/2 HP');
  assert.equal(2000 - crossRes.fighters[1].hp, crossHits[1].damage + 200, 'holder counter-attack in same turn gets doubled 200 fixed damage');

  // 5) 对手 0 红攻击仍触发晨曦回血；对手属性技 / 未命中 / 致死击杀不触发回血
  const {state: sZeroHeal} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sZeroHeal.fighters[0].hp = 800;
  sZeroHeal.fighters[0].attackDamageImmuneHits = 1;
  const zeroHealRes = stepBattle(sZeroHeal, [3, 1], data);
  assert.equal(zeroHealRes.fighters[0].hp, 1000, '0-red foe attack still triggers 200 chenxi heal when HP < 1/2');

  const {state: sFoeStatus} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sFoeStatus.fighters[0].hp = 800;
  assert.equal(stepBattle(sFoeStatus, [3, 3], data).fighters[0].hp, 800, 'foe status move must not trigger chenxi heal');

  const {state: sLethal} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sLethal.fighters[0].hp = 50;
  assert.equal(stepBattle(sLethal, [3, 2], data).fighters[0].hp, 0, 'KOed holder must not revive via chenxi heal');
});

test('chenxi_zhixing is PvP-only (boss !== 0 disables all combat rules) and strategy expectedDamage works', () => {
  const panel = [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 305},
  ];
  const {state: sBare, data} = makeBattle({seed: 3, boss: 1, panel});
  const bareRes = stepBattle(sBare, [1, 1], data);

  const {state: sPve} = makeBattle({seed: 3, boss: 1, panel, equipment: [chenxiEquip, null]});
  assert.equal(actingSpeed(sPve.fighters[1], sPve.fighters[0], sPve), 305, 'PvE disables 10 speed ignore');
  const pveRes = stepBattle(sPve, [1, 1], data);
  assert.equal(pveRes.fighters[0].hp, bareRes.fighters[0].hp, 'PvE disables chenxi incoming reduction & heal');
  assert.equal(pveRes.fighters[1].hp, bareRes.fighters[1].hp, 'PvE disables chenxi outgoing boost & fixed damage');

  // strategy expectedDamage 正常估值（高血量晨曦预期伤害 > 无套装）
  const {state: sPvpBare} = makeBattle({seed: 3, boss: 0, panel});
  const {state: sPvpChenxi} = makeBattle({seed: 3, boss: 0, panel, equipment: [chenxiEquip, yingyiEquip]});
  const expBare = expectedDamage(sPvpBare.fighters[0], sPvpBare.fighters[1], data.moves[0], data, sPvpBare).dealt;
  const expChenxi = expectedDamage(sPvpChenxi.fighters[0], sPvpChenxi.fighters[1], data.moves[0], data, sPvpChenxi).dealt;
  assert.ok(expChenxi > expBare + 150, `expectedDamage should reflect chenxi +20% & +200 fixed (${expChenxi} vs ${expBare})`);
});
});
