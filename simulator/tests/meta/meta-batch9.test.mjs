import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, support, effectiveness} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {MINTMARKS, AWAKEN_RACES, buildPresetStats, resolveAwakenedMonster, PEAK_ACCOUNT_BONUS} from '../../stat-presets.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  ALLOWED_ARCHETYPES_BY_ID,
  FIXED_RESISTANCE_BY_ID,
  buildPeakFighterConfig,
  defaultArchetypeFor,
} from '../../../rl/builds.mjs';
import {
  getSuojieMingHun,
  getSuojie2108Buff,
  moruierCores,
  moruierPinkAmpPct,
} from '../../traits/meta-ops-b9a.mjs';
import {
  zhaoyunLongdan,
  zhaoyunHasWushuang,
  zhaoyunBlocksStatus,
  hasAnqiongDust,
  sateDustPriority,
  xieyanForm,
  xieyanBlocksStatus,
  getXieyanMarks,
  addXieyanMark,
} from '../../traits/meta-ops-b9b.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));

// Plain learnable moves of 4995 镇世神岳·玄武 (type 37 机械·地面):
//   10705: Power 70 plain attack (<=80)
//   11145: Power 150 plain attack (>80)
//   20276: plain status move (SE [4])
const DUMMY_LOW_ATK = 10705;  // Pow 70, no SideEffects
const DUMMY_HIGH_ATK = 11145; // Pow 150, no SideEffects
const DUMMY_STATUS = 20276;   // Cat 4, SE [4]
const DUMMY_4995_MOVES = [DUMMY_LOW_ATK, DUMMY_HIGH_ATK, DUMMY_STATUS, rosterById.get(4995).moveIds[0]];

// Plain learnable moves of 4126 乌拉诺斯 (type 5 电):
const URANUS_LOW_ATK = 10006;  // Pow 40 plain attack
const URANUS_HIGH_ATK = 13167; // Pow 100 plain attack
const URANUS_STATUS = 20196;   // Cat 4, SE [4]
const URANUS_PRIO3 = 34594;    // +3 prio attack
const URANUS_MOVES = [URANUS_LOW_ATK, URANUS_HIGH_ATK, URANUS_STATUS, URANUS_PRIO3, 34599];

const WAIT = {type: 'item', item: 'pp'}; // No-op action without accidental HP heal

function cfgFromRoster(id, extra = {}) {
  return {...structuredClone(rosterById.get(id).config), ...extra};
}

/** Strip equipment / resistance / characteristic for deterministic unit assertions. */
function cleanCfg(id, extra = {}) {
  return {
    ...cfgFromRoster(id),
    equipment: null,
    resistance: null,
    characteristic: null,
    ...extra,
  };
}

/** Generic punching-bag dummy with legal learnset and no soul/equipment/resistance. */
function dummyCfg(monsterId = 4995, extra = {}) {
  const defaultMoves = monsterId === 4995
    ? DUMMY_4995_MOVES
    : monsterId === 4126
      ? URANUS_MOVES
      : rosterById.get(monsterId).moveIds.slice();
  return {
    monsterId,
    moveIds: defaultMoves,
    stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200},
    soul: {mode: 'off'},
    equipment: null,
    resistance: null,
    characteristic: null,
    ...extra,
  };
}

/** Grant real 191 status-immunity turn effect (honored by applyStatus / blocksStatus). */
function grantStatusImmune(fighter, turns = 3) {
  fighter.effects.push({
    id: 191, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'reflectStatus'}, reflectStatus: true,
  });
}

// ============================================================================
// 0. Batch 9 Roster Readiness & Fixed Sparring Pool Config
// ============================================================================

test('Batch 9: 全部 6 只陪练池精灵魂印、4+1 核心配招、限数与支持度均 READY', () => {
  const expected = [
    [4599, 'effectIcon:1805', [37083, 28583, 28584, 37087, 37088], null],
    [3414, 'effectIcon:728',  [30992, 25604, 25605, 30994, 30995], null],
    [3613, 'effectIcon:1825', [37193, 28646, 26131, 37194, 37195], null],
    [4421, 'effectIcon:1638', [36127, 36130, 28088, 36131, 36132], null],
    [4354, 'effectIcon:2079', [35788, 27923, 27924, 38118, 38348], '限3'],
    [4554, 'effectIcon:1764', [36851, 28441, 28442, 36856, 36857], '限2'],
  ];

  for (const [id, soulId, expectedMoves, expectedLimit] of expected) {
    const entry = rosterById.get(id);
    assert.ok(entry, `roster missing ${id}`);
    assert.equal(entry.soulId, soulId, `${id} soulId mismatch`);
    assert.equal(entry.limit, expectedLimit, `${id} limit mismatch`);
    assert.deepEqual(entry.moveIds, expectedMoves, `${id} moveIds mismatch`);
    assert.deepEqual(defaultRegularMoveIds(monById.get(id), data), expectedMoves.slice(0, 4), `${id} default 4 moves mismatch`);
    const soul = soulOptions(data, id).find(s => s.id === soulId);
    assert.ok(soul && ['complete', 'model'].includes(soul.support), `${id} soul not ready`);
    for (const mid of expectedMoves) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      assert.equal(support(mv, data).ok, true, `move ${mid} (${mv.Name}) failed support: ${support(mv, data).reason}`);
    }
  }
});

test('Batch 9 陪练池固定配置集成验证：流派/特性/抗性/4+1配招、3414标准攻体三舞α、3613觉醒种族、4354奇数最大体力', () => {
  // Engine status IDs: 6=疲惫, 7=害怕, 8=睡眠
  const specs = [
    {id: 4599, arch: 'suojie_atk_bulk', char: 'jianying', prim: 8, sec: 7, moves: [37083, 28583, 28584, 37087, 37088]},
    {id: 3414, arch: 'atk_hp',    char: 'jingshen', prim: 8, sec: 6, moves: [30992, 25604, 25605, 30994, 30995]},
    {id: 3613, arch: 'atk_hp_hp',    char: 'jianying', prim: 8, sec: 7, moves: [37193, 28646, 26131, 37194, 37195]},
    {id: 4421, arch: 'atk_hp',       char: 'qiangxi',  prim: 8, sec: 6, moves: [36127, 36130, 28088, 36131, 36132]},
    {id: 4354, arch: 'atk_hp',       char: 'jingshen', prim: 6, sec: 7, moves: [35788, 27923, 27924, 38118, 38348]},
    {id: 4554, arch: 'bulk',         char: 'jianying', prim: 6, sec: 8, moves: [36851, 28441, 28442, 36856, 36857]},
  ];

  for (const sp of specs) {
    const entry = rosterById.get(sp.id);
    assert.deepEqual(ALLOWED_ARCHETYPES_BY_ID[sp.id], [sp.arch], `${sp.id} allowed archetype whitelist`);
    assert.equal(defaultArchetypeFor(sp.id), sp.arch, `${sp.id} default archetype`);
    assert.ok(FIXED_RESISTANCE_BY_ID[sp.id], `${sp.id} fixed resistance entry`);

    const cfg = buildPeakFighterConfig(entry, entry.monster);
    if (entry.role === 'sparring') {
      const fallbackCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'atk_spd'});
      assert.deepEqual(fallbackCfg.stats, cfg.stats, `${sp.id} disallowed archetype should fall back to ${sp.arch}`);
    } else {
      assert.ok(entry.archetypes.includes(sp.arch), `${sp.id} core archetype pool must include ${sp.arch}`);
      assert.ok(entry.archetypes.length >= 2, `${sp.id} core entry should be trainable across multiple archetypes`);
    }

    assert.equal(cfg.characteristic, sp.char, `${sp.id} characteristic`);
    assert.deepEqual(cfg.moveIds, sp.moves, `${sp.id} 4+1 moves`);
    assert.equal(cfg.resistance.fixedPct, 35);
    assert.equal(cfg.resistance.percentPct, 35);
    assert.equal(cfg.resistance.critPct, 35);
    assert.equal(cfg.resistance.primary, sp.prim);
    assert.equal(cfg.resistance.primaryPct, 55);
    assert.equal(cfg.resistance.secondary, sp.sec);
    assert.equal(cfg.resistance.secondaryPct, 18);
  }

  // 4599 special modest 3x hong_alpha bulk build verification
  const e4599 = rosterById.get(4599);
  const cfg4599 = buildPeakFighterConfig(e4599, e4599.monster);
  const expected4599Stats = buildPresetStats(e4599.monster, {
    mode: 'pvp',
    evs: {hp: 254, def: 128, spDef: 128},
    natureId: 'modest',
    mintmarkIds: ['hong_alpha', 'hong_alpha', 'hong_alpha'],
    equipment: cfg4599.equipment,
    accountBonus: PEAK_ACCOUNT_BONUS,
  });
  assert.deepEqual(cfg4599.stats, expected4599Stats, '4599 stats must use modest 254hp/128def/128spDef + 3x hong_alpha + PEAK_ACCOUNT_BONUS');

  // 3414 & 4947 exclusive mintmarks removed; both use standard atk_hp (3x wu_alpha / 3x feng_alpha)
  assert.equal(MINTMARKS.soren_exc, undefined, 'soren_exc exclusive mintmark should be removed');
  assert.equal(MINTMARKS.zhanhun_gaia_exc, undefined, 'zhanhun_gaia_exc exclusive mintmark should be removed');
  const e3414 = rosterById.get(3414);
  const cfg3414 = buildPeakFighterConfig(e3414, e3414.monster);
  const expected3414Stats = buildPresetStats(e3414.monster, {
    mode: 'pvp',
    evs: {spAtk: 255, hp: 255},
    natureId: 'modest',
    mintmarkIds: ['wu_alpha', 'wu_alpha', 'wu_alpha'],
    equipment: cfg3414.equipment,
    accountBonus: PEAK_ACCOUNT_BONUS,
  });
  assert.deepEqual(cfg3414.stats, expected3414Stats, '3414 stats must use standard atk_hp (3x wu_alpha) + PEAK_ACCOUNT_BONUS');

  // 3613 awakened race verification
  assert.deepEqual(AWAKEN_RACES[3613].race, {HP: 185, Atk: 80, Def: 125, SpAtk: 140, SpDef: 125, Spd: 135});
  const e3613 = rosterById.get(3613);
  const cfg3613Adv = buildPeakFighterConfig(e3613, e3613.monster);
  const cfg3613Old = buildPeakFighterConfig(e3613, e3613.monster, {isAdv: 0});
  assert.equal(cfg3613Adv.isAdv, 1, '3613 must default to isAdv=1');
  const awakenedMon = resolveAwakenedMonster(e3613.monster, {isAdv: 1, soulId: 'effectIcon:1825'});
  assert.equal(awakenedMon.HP, 185);
  assert.equal(awakenedMon.SpAtk, 140);
  assert.ok(cfg3613Adv.stats.hp > cfg3613Old.stats.hp, '3613 awakened HP must exceed unawakened HP');
  assert.ok(cfg3613Adv.stats.spAtk > cfg3613Old.stats.spAtk, '3613 awakened SpAtk must exceed unawakened SpAtk');

  // 4354 odd max HP verification across ALL its allowed archetypes
  const e4354 = rosterById.get(4354);
  for (const arch of e4354.archetypes) {
    const cfg4354 = buildPeakFighterConfig(e4354, e4354.monster, {archetype: arch});
    assert.equal(cfg4354.stats.hp % 2, 1, `4354 ${arch} max HP (${cfg4354.stats.hp}) must be odd`);
  }
});

// ============================================================================
// 1. #4599 灵巢之主·索杰德尔 (effectIcon:1805)
// ============================================================================

test('4599 索杰德尔: 开局 2:2 初始化 & 命诞如虚 (2106) 满血吃月亮 0 粉伤 / 残血按已损等量吃月亮', () => {
  const sj = cleanCfg(4599, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 600, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  let st = createBattle({seed: 11, mode: 'experimental', fighters: [sj, foe]}, data);

  // Battle start initializes 2:2
  assert.deepEqual(getSuojieMingHun(st.fighters[0]), {mq: 2, hl: 2});

  // Full HP: 28583 命诞如虚 (2106 arg=[1]) -> mq 2->3, hl 2->1; full HP moon-eating deals 0 percent damage
  const foeHp0 = st.fighters[1].hp;
  st = stepBattle(st, [28583, WAIT], data);
  assert.deepEqual(getSuojieMingHun(st.fighters[0]), {mq: 3, hl: 1});
  assert.equal(st.fighters[1].hp, foeHp0, 'full HP 2106 moon-eating must deal 0 free percent damage');

  // Residual HP (missing 180): heals 180 back to full, deals exact 180 percent damage
  st.fighters[0].traitState['suojie:mh'].mq = 2;
  st.fighters[0].traitState['suojie:mh'].hl = 2;
  st.fighters[0].hp = 1020; // missing = 180
  const foeHp1 = st.fighters[1].hp;
  st = stepBattle(st, [28583, WAIT], data);
  assert.equal(st.fighters[0].hp, 1200, 'missing 180 HP should heal back to full 1200');
  assert.equal(foeHp1 - st.fighters[1].hp, 180, 'residual HP moon-eating must deal exact missing HP (180) percent damage');

  // Larger missing HP (missing 500, 2106 arg=1 = 100% maxHp cap -> 500 heal & 500 percent dmg)
  st.fighters[0].traitState['suojie:mh'].mq = 2;
  st.fighters[0].traitState['suojie:mh'].hl = 2;
  st.fighters[0].hp = 700; // missing = 500
  const foeHp2 = st.fighters[1].hp;
  st = stepBattle(st, [28583, WAIT], data);
  assert.equal(st.fighters[0].hp, 1200);
  assert.equal(foeHp2 - st.fighters[1].hp, 500, 'missing 500 HP with 2106 (1/1) must deal exact 500 percent damage');
});

test('4599 索杰德尔: 命起威力阈值 (<=40*mq 减命起尝试睡眠，免控则穿盔免疫；>40*mq 无事发生)', () => {
  const sj = cleanCfg(4599, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 600, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 2000, atk: 450, def: 400, spAtk: 450, spDef: 400, spd: 500}});

  // Case A: mq=2 (threshold 80), foe uses Power 70 (<=80) attack without status immunity -> mq 2->1, foe sleeps
  let stA = createBattle({seed: 12, mode: 'experimental', fighters: [sj, foe]}, data);
  stA = stepBattle(stA, [WAIT, DUMMY_LOW_ATK], data);
  assert.deepEqual(getSuojieMingHun(stA.fighters[0]), {mq: 1, hl: 3}, 'power <= 40*mq must consume 1 mq');
  assert.ok(stA.fighters[1].statuses.some(s => s.id === 8), 'foe should be inflicted with Sleep (ID 8)');

  // Case B: mq=2, foe has real 191 status immunity -> Sleep fails -> attack blocked (0 red damage, pierceable!)
  let stB = createBattle({seed: 13, mode: 'experimental', fighters: [sj, foe]}, data);
  grantStatusImmune(stB.fighters[1], 3);
  const sjHpBefore = stB.fighters[0].hp;
  stB = stepBattle(stB, [WAIT, DUMMY_LOW_ATK], data);
  assert.deepEqual(getSuojieMingHun(stB.fighters[0]), {mq: 1, hl: 3});
  assert.equal(stB.fighters[0].hp, sjHpBefore, 'when sleep is blocked by status immunity, attack must be immune (0 dmg)');
  assert.ok(stB.events.some(e => e.text?.includes('免疫本次攻击')));

  // Case B2: pierceable check — 4554 in shengyu form (status-immune + entry ignoreAttackImmune) with 36851 (Pow 90) vs mq=3 (threshold 120) pierces the block!
  const foe4554 = cleanCfg(4554, {stats: {hp: 2000, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stB2 = createBattle({seed: 15, mode: 'experimental', fighters: [sj, foe4554]}, data);
  stB2.fighters[0].traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 3, hl: 1};
  stB2 = stepBattle(stB2, [WAIT, 36851], data);
  assert.deepEqual(getSuojieMingHun(stB2.fighters[0]), {mq: 2, hl: 2}, 'mq=3 threshold 120 triggers against Pow 90');
  assert.ok(stB2.events.some(e => e.text?.includes('无视了') && e.text?.includes('攻击免疫')), '4554 entry ignoreAttackImmune must log piercing Suojie mq attack immunity');
  assert.ok(stB2.fighters[1]._thisRoundAttackDmgDealt > 0, '4554 entry ignoreAttackImmune must deal red damage through Suojie mq attack immunity');

  // Case C: mq=2, foe uses Power 150 (>80) attack -> mq stays 2, no sleep, red damage lands
  let stC = createBattle({seed: 14, mode: 'experimental', fighters: [sj, foe]}, data);
  stC = stepBattle(stC, [WAIT, DUMMY_HIGH_ATK], data);
  assert.deepEqual(getSuojieMingHun(stC.fighters[0]), {mq: 2, hl: 2}, 'power > 40*mq must not consume mq');
  assert.equal(stC.fighters[1].statuses.some(s => s.id === 8), false, 'power > 40*mq must not inflict sleep');
  assert.ok(stC.fighters[1]._thisRoundAttackDmgDealt > 0, 'high-power attack must deal normal red damage');
});

test('4599 索杰德尔: 魂落威力阈值 (<=40*hl 减魂落尝试睡眠，未睡眠附1/3百伤) & 未击败 2:2 三档全触发', () => {
  const sj = cleanCfg(4599, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 350, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});

  // Case A: hl=3 (threshold 120), use 37083 (Power 90 <= 120) -> hl 3->2, mq 1->2, foe sleeps
  let stA = createBattle({seed: 21, mode: 'experimental', fighters: [sj, foe]}, data);
  stA.fighters[0].traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 1, hl: 3};
  stA.fighters[0].hp = 800; // pre-damage to check unbeatenEnd 1/4 heal
  stA.fighters[0].moves[1].pp = 2; // pre-spend PP to check unbeatenEnd +1 PP
  stA = stepBattle(stA, [37083, WAIT], data);
  assert.deepEqual(getSuojieMingHun(stA.fighters[0]), {mq: 2, hl: 2}, 'self attack <= 40*hl must shift hl 3->2, mq 1->2');
  assert.ok(stA.fighters[1].statuses.some(s => s.id === 8), 'hl threshold should inflict Sleep on foe');
  // At unbeatenEnd with mq=2, hl=2: ALL 3 tiers fire!
  assert.equal(stA.fighters[0].hp, 1100, 'mq>=hl unbeatenEnd should heal floor(1200/4)=300 (800->1100)');
  assert.equal(stA.fighters[0].moves[1].pp, 3, 'hl>=mq unbeatenEnd should restore +1 PP to all moves (2->3)');
  assert.ok((stA.sideState[0].teamImmuneStatusCharges ?? 0) >= 1, 'mq===hl unbeatenEnd should grant team 1-time status immunity');

  // Case B: hl=3, foe is 4554 in shengyu form (soul status-immune, NOT percent-immune) -> Sleep fails -> deals floor(3000/3) = 1000 percent damage!
  const foeImmSleep = cleanCfg(4554, {stats: {hp: 3000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});
  let stB = createBattle({seed: 22, mode: 'experimental', fighters: [sj, foeImmSleep]}, data);
  stB.fighters[0].traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 1, hl: 3};
  stB = stepBattle(stB, [37083, WAIT], data);
  assert.ok(stB.events.some(e => e.text?.includes('魂印睡眠未触发，附加 1000 点百分比伤害')), 'failed hl sleep must deal 1/3 maxHp (1000) percent damage');
});

test('4599 索杰德尔: 魂殒若梦 (2107) 轮回属伤吃克制 vs 消逝阵亡精灵；无念归空净 (1952) 无视强化+沉默 & 2006 吸盔', () => {
  // 2107 against 3788 (eff(224 -> 110) = 4.0) -> 200 * 4 = 800 attribute damage
  const sj = cleanCfg(4599, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe4x = dummyCfg(3788, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  assert.equal(effectiveness(224, monById.get(3788).Type, data), 4);
  let st1 = createBattle({seed: 31, mode: 'experimental', fighters: [sj, foe4x]}, data);
  st1 = stepBattle(st1, [28584, WAIT], data);
  assert.deepEqual(getSuojieMingHun(st1.fighters[0]), {mq: 1, hl: 3});
  assert.equal(2000 - st1.fighters[1].hp, 800, '2107 with no dead foes must deal 200 * 4 = 800 samsara attribute dmg');

  // 2107 with dead bench foe -> vanishes dead foe instead of dealing 200 attribute damage
  const deadBench = dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  let st2 = createBattle({seed: 32, mode: 'experimental', teams: [[sj], [foe4x, deadBench]]}, data);
  st2.teams[1][1].hp = 0;
  st2.teams[1][1].vanished = false;
  st2 = stepBattle(st2, [28584, WAIT], data);
  assert.equal(st2.teams[1][1].vanished, true, '2107 must vanish dead opponent pet');
  assert.equal(st2.fighters[1].hp, 2000, '2107 must not deal 200 attribute dmg when it vanished dead foes');

  // 1952: 无视对手强化 + 有强化令对手沉默 (ID 25)
  const foeBoosted = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st3a = createBattle({seed: 33, mode: 'experimental', fighters: [sj, foeBoosted]}, data);
  let st3b = createBattle({seed: 33, mode: 'experimental', fighters: [sj, foeBoosted]}, data);
  st3b.fighters[1].stages.spDef = 6; // +6 spDef must be ignored by 1952
  st3b.fighters[1].stages.def = 6;
  st3a = stepBattle(st3a, [37087, WAIT], data);
  st3b = stepBattle(st3b, [37087, WAIT], data);
  assert.equal(
    st3b.fighters[0]._thisRoundAttackDmgDealt,
    st3a.fighters[0]._thisRoundAttackDmgDealt,
    '1952 must ignore foe +6 spDef boost (exact same attack damage)',
  );
  assert.ok(st3b.fighters[1].statuses.some(s => s.id === 25), '1952 must inflict Silence (ID 25) when foe has stat up');
  assert.equal(st3a.fighters[1].statuses.some(s => s.id === 25), false, '1952 must not inflict Silence when foe has no stat up');

  // 2006: when 37087 is voided by blockAttack, grants 1-hit attackImmune that blocks next attack & boosts foe all stats +1
  let st4 = createBattle({seed: 34, mode: 'experimental', fighters: [sj, foeBoosted]}, data);
  st4.fighters[0].effects.push({id: 9993, kind: 'turn', turns: null, hits: 1, countBased: true, spec: {op: 'blockAttack'}});
  st4 = stepBattle(st4, [37087, WAIT], data);
  assert.ok(st4.fighters[0].effects.some(e => e.id === 2006 && e.spec?.op === 'attackImmune'), '2006 should grant attackImmune when move is voided');
  const sjHpBeforeBlock = st4.fighters[0].hp;
  st4 = stepBattle(st4, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st4.fighters[0].hp, sjHpBeforeBlock, '2006 attackImmune must block foe attack (0 red damage)');
  assert.equal(st4.fighters[1].stages.atk, 1, '2006 successful block must raise foe atk +1');
  assert.equal(st4.fighters[1].stages.spd, 1, '2006 successful block must raise foe spd +1');
});

test('4599 索杰德尔: 往生虚冥叹 (2108) 互换+变威力穿坚硬/先制 & 1779 切宠吸体 + 击败转移异常与弱化', () => {
  // 2108: start mq=1, hl=3 -> swaps to mq=3, hl=1 -> powerAdd=120, prioAdd=1; next attack ignores jianying & outspeeds faster foe
  const sj = cleanCfg(4599, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200}});
  const foeJianying = dummyCfg(4995, {
    characteristic: 'jianying',
    stats: {hp: 5000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });
  const foePlain = dummyCfg(4995, {
    characteristic: null,
    stats: {hp: 5000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });
  let st = createBattle({seed: 41, mode: 'experimental', fighters: [sj, foeJianying]}, data);
  let stNoJy = createBattle({seed: 41, mode: 'experimental', fighters: [sj, foePlain]}, data);
  st.fighters[0].traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 1, hl: 3};
  stNoJy.fighters[0].traitState['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 1, hl: 3};
  st = stepBattle(st, [37088, WAIT], data);
  stNoJy = stepBattle(stNoJy, [37088, WAIT], data);
  assert.deepEqual(getSuojieMingHun(st.fighters[0]), {mq: 3, hl: 1}, '2108 must swap mq/hl (1:3 -> 3:1)');
  assert.deepEqual(getSuojie2108Buff(st.fighters[0]), {powerAdd: 120, prioAdd: 1}, '2108 buff must be +40*mq power, +1*hl prio');

  // Round 2: slower sj (spd 200) uses 0-prio 37087 (+1 prio from 2108) vs faster foe (spd 500) 0-prio attack
  const r2Start = st.events.length;
  st = stepBattle(st, [37087, DUMMY_HIGH_ATK], data);
  stNoJy = stepBattle(stNoJy, [37087, DUMMY_HIGH_ATK], data);
  const r2Events = st.events.slice(r2Start);
  const firstActionR2 = r2Events.find(e => e.text?.includes('使用'));
  assert.ok(firstActionR2?.text?.includes('索杰德尔'), '2108 +1 prio must make slower Suojie move before faster foe');
  assert.equal(
    st.fighters[0]._thisRoundAttackDmgDealt,
    stNoJy.fighters[0]._thisRoundAttackDmgDealt,
    '2108 variable power (+120) must pierce jianying (same damage as vs non-jianying)',
  );
  assert.ok(st.fighters[0]._thisRoundAttackDmgDealt > 350, '2108 +120 power should significantly boost 37087 damage');

  // 1779 switch drain trap + KO transfer of status & statDown (bypassing immunity)
  const foeA = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const foeB = dummyCfg(4126, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
  const foeC = cleanCfg(4554, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}}); // 4554 shengyu is status-immune!
  let st2 = createBattle({seed: 42, mode: 'experimental', teams: [[sj], [foeA, foeB, foeC]]}, data);
  st2.fighters[0].hp = 900;
  st2 = stepBattle(st2, [28583, WAIT], data);
  assert.equal(st2.sideState[1].switchDrainCharges?.left, 2);
  st2 = stepBattle(st2, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(st2.fighters[1].hp, 1000, '1779 trap must drain 1/3 maxHp (500) from newly switched-in foeB');
  assert.equal(st2.sideState[1].switchDrainCharges?.left, 1);

  // KO foeB while foeB has Poison (1) and atk=-2, def=-2 -> transferred to foeC (4554) ignoring status/statDown immunity!
  st2.fighters[1].hp = 10;
  st2.fighters[1].statuses.push({id: 1, turns: 3});
  st2.fighters[1].stages.atk = -2;
  st2.fighters[1].stages.def = -2;
  st2 = stepBattle(st2, [37083, WAIT], data);
  assert.equal(st2.teams[1][1].hp, 0, 'foeB should be KOed');
  assert.ok(st2.sideState[1].pendingSuojieTransfer, 'KO must queue pendingSuojieTransfer');
  st2 = stepBattle(st2, [WAIT, {type: 'switch', slot: 2}], data);
  assert.equal(st2.fighters[1].monsterId, 4554);
  assert.ok(st2.fighters[1].statuses.some(s => s.id === 1), 'KO transfer must bypass 4554 status immunity');
  assert.equal(st2.fighters[1].stages.atk, -2, 'KO transfer must carry over atk -2');
  assert.equal(st2.fighters[1].stages.def, -2, 'KO transfer must carry over def -2');
});

// ============================================================================
// 2. #3414 混沌魔君索伦森 (effectIcon:728)
// ============================================================================

test('3414 索伦森: 登场消强成功 → 2 回合禁强 + 1 次封属（封掉对手下 1 次属性技能）', () => {
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 200}});
  const soren = cleanCfg(3414, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 650, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}});

  let st = createBattle({seed: 51, mode: 'experimental', teams: [[lead, soren], [foe]]}, data);
  st.fighters[1].stages.atk = 2;
  st.fighters[1].stages.spAtk = 2;

  // Round 1: Switch Soren in -> clears foe stat ups, grants 2-turn sorenForbidStatUp (ticks 2->1) & 1-hit sorenBlockFoeStatus
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st.fighters[0].monsterId, 3414);
  assert.equal(st.fighters[1].stages.atk, 0, 'Soren entry must clear foe atk boost');
  assert.equal(st.fighters[1].stages.spAtk, 0, 'Soren entry must clear foe spAtk boost');
  assert.ok(st.fighters[0].effects.some(e => e.spec?.op === 'sorenForbidStatUp' && e.turns === 1), 'entry must grant 2-turn sorenForbidStatUp (1 turn left after R1)');
  assert.ok(st.fighters[0].effects.some(e => e.spec?.op === 'sorenBlockFoeStatus' && e.hits === 1), 'entry must grant 1-hit sorenBlockFoeStatus');

  // Round 2 (while sorenForbidStatUp is active with 1 turn left):
  //   1) Even if Soren boosts +2, foe cannot hold positive stages (clamped to <= 0)
  //   2) Foe's status move (DUMMY_STATUS) is blocked by 1-hit sorenBlockFoeStatus!
  st.fighters[0].stages.atk = 2;
  st.fighters[1].stages.atk = 2;
  const r2Start = st.events.length;
  st = stepBattle(st, [WAIT, DUMMY_STATUS], data);
  const r2Events = st.events.slice(r2Start);
  assert.ok(st.fighters[1].stages.atk <= 0, 'sorenForbidStatUp must clamp foe stages to <= 0 even when Soren is boosted');
  assert.ok(r2Events.some(e => e.text?.includes('属性技能无效') || e.text?.includes('无效')), 'sorenBlockFoeStatus must block foe next status move');
  assert.equal(st.fighters[0].effects.some(e => e.spec?.op === 'sorenBlockFoeStatus'), false, '1-hit sorenBlockFoeStatus should be consumed');
});

test('3414 索伦森: 常驻压级含反向拉平到负数（无视对手免弱）', () => {
  const soren = cleanCfg(3414, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 650, spDef: 400, spd: 500}});
  // Use 4554 in xieyan form (genuinely immune to statDown via xieyanBlocksStatDown!)
  const foe4554 = cleanCfg(4554, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  let st = createBattle({seed: 52, mode: 'experimental', fighters: [soren, foe4554]}, data);
  st.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};

  // Soren has atk = -2, def = -1; xieyan foe (statDown-immune!) has atk = +1, def = 0
  st.fighters[0].stages.atk = -2;
  st.fighters[0].stages.def = -1;
  st.fighters[1].stages.atk = 1;
  st.fighters[1].stages.def = 0;

  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.fighters[1].stages.atk, -2, 'Soren stage clamp must pull foe atk (+1 -> -2) ignoring statDown immunity');
  assert.equal(st.fighters[1].stages.def, -1, 'Soren stage clamp must pull foe def (0 -> -1) ignoring statDown immunity');
});

test('3414 索伦森: 回合开始无强化 50% 免攻伤(穿盔可穿)/50% 减伤、战阶末有强化吃月亮 & 背弃圣灵 (1005) 满血 0 粉伤', () => {
  const soren = cleanCfg(3414, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 650, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 2500, atk: 450, def: 400, spAtk: 450, spDef: 400, spd: 500}});

  // 1. Find seeds triggering both branches of sorenTurnStart without stat up: atkBlock vs red50Round
  let sawBlockSeed = null;
  let sawRed50Seed = null;
  for (let seed = 1; seed <= 40; seed++) {
    let probe = createBattle({seed, mode: 'experimental', fighters: [soren, foe]}, data);
    probe = stepBattle(probe, [WAIT, WAIT], data);
    if (probe.fighters[0].traitState?.['soren:atkBlock']?.a === 1 && sawBlockSeed == null) sawBlockSeed = seed;
    if (probe.fighters[0].traitState?.['soren:red50Round'] === probe.round && sawRed50Seed == null) sawRed50Seed = seed;
    if (sawBlockSeed != null && sawRed50Seed != null) break;
  }
  assert.ok(sawBlockSeed != null && sawRed50Seed != null, 'both 50% turnStart branches must be reachable');

  // Verify atkBlock blocks normal attack (0 red dmg) AND is pierced by ignoreAttackImmune (4554 entry nextAtk)
  let stBlk = createBattle({seed: sawBlockSeed, mode: 'experimental', fighters: [soren, foe]}, data);
  stBlk = stepBattle(stBlk, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(stBlk.fighters[0].hp, 1200, 'soren:atkBlock must block normal incoming attack (0 red dmg)');

  const foePierce = cleanCfg(4554, {stats: {hp: 2000, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stPierce = createBattle({seed: sawBlockSeed, mode: 'experimental', fighters: [soren, foePierce]}, data);
  stPierce = stepBattle(stPierce, [WAIT, 36851], data);
  assert.ok(stPierce.fighters[0].hp < 1200, 'soren:atkBlock must be pierceable by ignoreAttackImmune');

  // Verify red50Round reduces incoming attack damage by 50% vs control with stat up (compare actual _thisRoundAttackDmgDealt!)
  let stRed = createBattle({seed: sawRed50Seed, mode: 'experimental', fighters: [soren, foe]}, data);
  let stCtrl = createBattle({seed: sawRed50Seed, mode: 'experimental', fighters: [soren, foe]}, data);
  stCtrl.fighters[0].stages.spd = 1; // has stat up -> skips turnStart 50% roll
  stRed = stepBattle(stRed, [WAIT, DUMMY_HIGH_ATK], data);
  stCtrl = stepBattle(stCtrl, [WAIT, DUMMY_HIGH_ATK], data);
  const dmgRed = stRed.fighters[1]._thisRoundAttackDmgDealt;
  const dmgCtrl = stCtrl.fighters[1]._thisRoundAttackDmgDealt;
  assert.ok(stRed.events.some(e => e.text?.includes('当回合受到的攻击伤害减少 50%')));
  assert.ok(dmgRed > 0 && dmgRed < dmgCtrl * 0.65, `red50Round attack dmg (${dmgRed}) should be <= 50% of normal dmg (${dmgCtrl})`);

  // 2. battlePhaseEnd with stat up: full HP -> 0 pink dmg; missing 200 -> 200 heal & 200 pink; missing 500 -> capped 400 (1200/3)
  let stBpe = createBattle({seed: 55, mode: 'experimental', fighters: [soren, foe]}, data);
  stBpe.fighters[0].stages.spAtk = 1;
  stBpe = stepBattle(stBpe, [WAIT, WAIT], data);
  assert.equal(stBpe.fighters[1].hp, 2500, 'full HP sorenBattlePhaseEnd must deal 0 percent damage');

  stBpe.fighters[0].hp = 1000; // missing 200 < 400
  stBpe = stepBattle(stBpe, [WAIT, WAIT], data);
  assert.equal(stBpe.fighters[0].hp, 1200);
  assert.equal(2500 - stBpe.fighters[1].hp, 200, 'sorenBattlePhaseEnd must deal missing HP (200) percent damage');

  stBpe.fighters[0].hp = 700; // missing 500 > floor(1200/3)=400
  const foeBeforeCap = stBpe.fighters[1].hp;
  stBpe = stepBattle(stBpe, [WAIT, WAIT], data);
  assert.equal(stBpe.fighters[0].hp, 1100, 'sorenBattlePhaseEnd heal capped at 1/3 maxHp (400)');
  assert.equal(foeBeforeCap - stBpe.fighters[1].hp, 400, 'sorenBattlePhaseEnd percent dmg capped at 1/3 maxHp (400)');

  // 3. 背弃圣灵 (25605 / SE 1005) at full HP -> 0 percent damage
  let st1005 = createBattle({seed: 56, mode: 'experimental', fighters: [soren, foe]}, data);
  const foeHp1005 = st1005.fighters[1].hp;
  st1005 = stepBattle(st1005, [25605, WAIT], data);
  assert.equal(st1005.fighters[1].hp, foeHp1005, 'full HP 背弃圣灵 (1005) must deal 0 free percent damage');
});

test('3414 索伦森: 烈火净世击 (1216) 反转回满血满PP & 混沌灭世决 (1217+1133) 消强2次攻无+6项同级720固伤', () => {
  const soren = cleanCfg(3414, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 500, spAtk: 300, spDef: 500, spd: 100}});

  // 1216 烈火净世击
  let st1 = createBattle({seed: 61, mode: 'experimental', fighters: [soren, foe]}, data);
  st1.fighters[0].stages.spAtk = 2;
  st1.fighters[0].stages.atk = 2;
  st1.fighters[1].stages.spAtk = 2;
  st1.fighters[1].stages.atk = 1;
  st1.fighters[0].hp = 300;
  for (const sl of st1.fighters[0].moves) sl.pp = 1;
  st1 = stepBattle(st1, [30994, WAIT], data);
  assert.equal(st1.fighters[1].stages.spAtk, -2, '1216 must reverse foe spAtk +2 -> -2');
  assert.equal(st1.fighters[1].stages.atk, -1, '1216 must reverse foe atk +1 -> -1');
  assert.equal(st1.fighters[0].hp, 1200, '1216 reverse success must heal Soren to full HP');
  // 自然扣 PP 位于行动结束时：1216 回满全部 PP 后，行动结束再扣本次使用技能 30994 的 1 点 PP
  for (const sl of st1.fighters[0].moves) {
    assert.equal(sl.pp, sl.id === 30994 ? sl.maxPp - 1 : sl.maxPp, `1216 reverse success must refill PP for move ${sl.id}`);
  }

  // 1217 混沌灭世决: clears foe stat ups & grants 2-hit blockAttack
  let st2 = createBattle({seed: 62, mode: 'experimental', fighters: [soren, foe]}, data);
  st2.fighters[0].stages.atk = 2;
  st2.fighters[0].stages.def = 2;
  st2.fighters[1].stages.atk = 2;
  st2.fighters[1].stages.def = 2;
  st2 = stepBattle(st2, [30995, WAIT], data);
  assert.equal(st2.fighters[1].stages.atk, 0, '1217 must clear foe atk boost');
  assert.equal(st2.fighters[1].stages.def, 0, '1217 must clear foe def boost');
  assert.ok(st2.fighters[1].effects.some(e => e.id === 1217 && e.spec?.op === 'blockAttack' && e.hits === 2), '1217 must grant 2-hit blockAttack');
  const sorenHpBeforeBlk = st2.fighters[0].hp;
  st2 = stepBattle(st2, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st2.fighters[0].hp, sorenHpBeforeBlk, '1217 hit 1 must block foe attack');
  st2 = stepBattle(st2, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st2.fighters[0].hp, sorenHpBeforeBlk, '1217 hit 2 must block foe attack');
  assert.equal(st2.fighters[1].effects.some(e => e.id === 1217), false, '1217 2-hit blockAttack should be exhausted');

  // 1133 all 6 stats equal (all 0 === all 0) -> 6 * 120 = 720 fixed damage!
  let st3 = createBattle({seed: 63, mode: 'experimental', fighters: [soren, foe]}, data);
  st3 = stepBattle(st3, [30995, WAIT], data);
  assert.ok(st3.events.some(e => e.text?.includes('与对手有 6 项能力等级相同，附加 720 点固定伤害')), '1133 must deal 6 * 120 = 720 fixed damage when all 6 stages match');
});

// ============================================================================
// 3. #3613 芳馨·茉蕊儿觉醒 (effectIcon:1825)
// ============================================================================

test('3613 芳馨·茉蕊儿觉醒: 回合开始三分支（选攻清PP+锁1/3伤 / 选属免控免弱 / 未选技叠灵茉之芯上限3、增粉不增真伤）', () => {
  const moru = cleanCfg(3613, {stats: {hp: 1200, atk: 200, def: 300, spAtk: 550, spDef: 300, spd: 300}});
  const heavyFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 1200, def: 350, spAtk: 1200, spDef: 350, spd: 500}});

  // Branch 1: foe chooses attack -> 1 random move PP becomes 0 & skill attack damage capped at floor(1200/3) = 400
  let st1 = createBattle({seed: 71, mode: 'experimental', fighters: [moru, heavyFoe]}, data);
  const ppZeroBefore = st1.fighters[1].moves.filter(m => m.pp === 0).length;
  st1 = stepBattle(st1, [WAIT, DUMMY_HIGH_ATK], data);
  const ppZeroAfter = st1.fighters[1].moves.filter(m => m.pp === 0).length;
  assert.equal(ppZeroAfter, ppZeroBefore + 1, 'foe picking attack must zero 1 random foe move PP');
  assert.ok(1200 - st1.fighters[0].hp <= 400, `moruierDamageCap must cap skill attack damage at 1/3 maxHp (400), got ${1200 - st1.fighters[0].hp}`);

  // Branch 2: foe chooses status (4554 using 28441 100% Fear) -> immune to status & stat down for that round
  const statusFoe = cleanCfg(4554, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let st2 = createBattle({seed: 72, mode: 'experimental', fighters: [moru, statusFoe]}, data);
  st2 = stepBattle(st2, [WAIT, 28441], data);
  assert.equal(st2.fighters[0].traitState?.['moruier:statusImmRound'], st2.round);
  assert.equal(st2.fighters[0].statuses.length, 0, 'foe picking status grants Moruier status immunity that round');

  // Branch 3: foe picks no skill (item) 4 times -> cores stack 0 -> 1 -> 2 -> 3 -> 3 (capped)
  let st3 = createBattle({seed: 73, mode: 'experimental', fighters: [moru, heavyFoe]}, data);
  for (let i = 1; i <= 4; i++) {
    st3 = stepBattle(st3, [WAIT, WAIT], data);
    assert.equal(moruierCores(st3.fighters[0]), Math.min(3, i), `step ${i} cores should be ${Math.min(3, i)}`);
  }
  assert.equal(moruierPinkAmpPct(st3.fighters[0]), 30, '3 cores must give +30% fixed/percent amp');

  // Verify 3 cores amplify percent drain (2123) by +30% while NOT amplifying 200 trueDamage (1680)!
  const foeHpBefore = st3.fighters[1].hp; // 3000
  st3.fighters[1].effects.push({id: 9999, kind: 'turn', turns: 2, spec: {op: 'noop'}},
    {id: 2098, kind: 'turn', turns: null, countBased: true, spec: {op: 'immuneStatusCharges', left: 4}});
  st3 = stepBattle(st3, [37195, WAIT], data);
  assert.ok(st3.events.some(e => e.text?.includes('未处于异常状态，受到 200 点真实伤害')), '1680 trueDamage must stay 200 (not boosted by cores)');
  assert.ok(st3.events.some(e => e.text?.includes('吸取') && e.text?.includes('1300')), '2123 percent drain should be amplified +30% to 1300');
  assert.ok(st3.fighters[1].hp < foeHpBefore - 1400);
});

test('3613 芳馨·茉蕊儿觉醒: 阵亡遗愿「芳馨之祝」(+500盾/+500罩/+500临时上限不涨当前血/1+灵茉免控下场保留/到期扣500钳制)', () => {
  const moru = cleanCfg(3613, {stats: {hp: 500, atk: 200, def: 100, spAtk: 400, spDef: 100, spd: 100}});
  const allyA = dummyCfg(4995, {stats: {hp: 1000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}});
  const allyB = dummyCfg(4126, {stats: {hp: 1000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}});
  const foe = cleanCfg(4554, {stats: {hp: 2000, atk: 900, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  let st = createBattle({seed: 75, mode: 'experimental', teams: [[moru, allyA, allyB], [foe]]}, data);
  // Give Moruier 1 core -> blessing turns = 1 + 1 = 2 (also note: k:'turns' double-tick engine bug documented in report)
  st.fighters[0].traitState = {'moruier:cores': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
  st.fighters[0].hp = 50;

  // Round 1: Foe KOs Moruier -> queues pendingFangxinBlessing {turns: 2}
  st = stepBattle(st, [WAIT, 36856], data);
  assert.equal(st.teams[0][0].hp, 0);
  assert.equal(st.sideState[0].pendingFangxinBlessing?.turns, 2, '1 core must queue 1+1=2-turn Fangxin blessing');

  // Forced KO replacement switch-in of allyA -> gains +500 shield, +500 barrier, maxHp 1000->1500, hp stays 1000!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st.fighters[0].shield, 500, 'blessing must grant +500 shield');
  assert.equal(st.fighters[0].barrier, 500, 'blessing must grant +500 barrier');
  assert.equal(st.fighters[0].maxHp, 1500, 'blessing must add +500 temp maxHp');
  assert.equal(st.fighters[0].hp, 1000, 'blessing must NOT auto-raise current HP');
  assert.equal(st.fighters[0].traitState?.['moruier:blessing']?.l, 2);

  // Switch allyA out to allyB -> blessing preserved on bench!
  st = stepBattle(st, [{type: 'switch', slot: 2}, WAIT], data);
  assert.equal(st.teams[0][1].traitState?.['moruier:blessing']?.l, 2, 'blessing must be preserved on bench');

  // Switch allyA back in, heal to 1450 (> base 1000), and test 2 full rounds of status immunity + expiry clamping HP back to 1000!
  st.teams[0][1].hp = 1450;
  st.fighters[1].moves.find(m => m.id === 28441).pp = 5;
  st = stepBattle(st, [{type: 'switch', slot: 1}, 28441], data);
  assert.equal(st.fighters[0].statuses.length, 0, 'blessing round 1 must block Fear (status immunity)');
  assert.equal(st.fighters[0].traitState?.['moruier:blessing']?.l, 1, '2-turn blessing must decrement 2->1 after 1 round (no double-tick)');
  assert.equal(st.fighters[0].maxHp, 1500, 'temp maxHp remains 1500 while 1 turn left');

  // Round 2 on field: still immune to Fear, then blessing expires cleanly at round end!
  st = stepBattle(st, [WAIT, 28441], data);
  assert.equal(st.fighters[0].statuses.length, 0, 'blessing round 2 must still block Fear');
  assert.equal(st.fighters[0].traitState?.['moruier:blessing'], undefined, 'blessing should expire when turns reach 0');
  assert.equal(st.fighters[0].maxHp, 1000, 'blessing expiry must remove 500 temp maxHp');
  assert.equal(st.fighters[0].hp, 1000, 'blessing expiry must clamp current HP (1450->1000) to restored maxHp');
});

test('3613 芳馨·茉蕊儿觉醒: 琼林落英 (2122+1726) 300护罩破/消全技+5PP、有强吸强先-3 vs 无强全属-1', () => {
  const moru = cleanCfg(3613, {stats: {hp: 1500, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 900, def: 400, spAtk: 900, spDef: 400, spd: 200}});

  // Case A: 2122 300 barrier + 1726 steal foe boost & prio -3; then foe breaks barrier -> all moves +5 PP!
  let stA = createBattle({seed: 76, mode: 'experimental', fighters: [moru, foe]}, data);
  stA.fighters[1].stages.atk = 2;
  stA.fighters[1].stages.def = 1;
  stA.fighters[0].moves[1].pp = 0; // maxPp 5
  stA.fighters[0].moves[4].pp = 0; // maxPp 5
  // Round 1: Moruier uses 37193 (grants 300 barrier, steals atk+2/def+1, prio -3 for 2 turns)
  stA = stepBattle(stA, [37193, WAIT], data);
  assert.equal(stA.fighters[0].stages.atk, 2, '1726 must steal foe atk +2');
  assert.equal(stA.fighters[1].stages.atk, 0, '1726 must strip foe atk boost');
  assert.ok(stA.fighters[1].effects.some(e => e.id === 1726 && e.spec?.op === 'priority' && e.spec?.a === -3), '1726 must inflict 2-turn prio -3');
  assert.equal(stA.fighters[0].barrier, 300);

  // Round 2: Foe breaks the 300 barrier using fixed/percent damage (护罩 absorbs pink damage, e.g. Soren's 30995 = 720 fixed dmg!)
  const sorenFoe = cleanCfg(3414, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 200}});
  let brokenState = null;
  for (let seed = 1; seed <= 20; seed++) {
    let s = createBattle({seed, mode: 'experimental', fighters: [moru, sorenFoe]}, data);
    s.fighters[0].moves[1].pp = 0;
    s.fighters[0].moves[4].pp = 0;
    s = stepBattle(s, [37193, WAIT], data);
    s.fighters[0].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
    s.fighters[1].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
    s = stepBattle(s, [WAIT, 30995], data);
    if (s.fighters[0].barrier === 0) { brokenState = s; break; }
  }
  assert.ok(brokenState, 'foe fixed damage (720) must break 300 barrier when selected move PP was not zeroed');
  assert.equal(brokenState.fighters[0].moves[1].pp, 5, '2122 barrier break must restore +5 PP to all moves');
  assert.equal(brokenState.fighters[0].moves[4].pp, 5, '2122 barrier break must restore +5 PP to fifth move');

  // Case B: foe has NO stat up -> 1726 lowers foe all stats -1
  let stB = createBattle({seed: 77, mode: 'experimental', fighters: [moru, foe]}, data);
  stB = stepBattle(stB, [37193, WAIT], data);
  assert.equal(stB.fighters[1].stages.atk, -1, '1726 without foe boost must lower foe all stats -1');
  assert.equal(stB.fighters[1].stages.spd, -1);
});

test('3613 芳馨·茉蕊儿觉醒: 王·千春共绽 (2123+1680) 消回合挂感染+按灵茉追加中毒/睡眠/寄生 & 芳馨永存 (1109)', () => {
  const moru = cleanCfg(3613, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // 2123 clear round success with 3 cores -> Infection (13) + Poison (1) + Sleep (8) + Parasite (12)
  let st1 = createBattle({seed: 78, mode: 'experimental', fighters: [moru, foe]}, data);
  st1.fighters[0].traitState = {'moruier:cores': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3}};
  st1.fighters[1].effects.push({id: 5001, kind: 'turn', turns: 3, spec: {op: 'priority', a: 1}});
  st1 = stepBattle(st1, [37195, WAIT], data);
  const sids = new Set(st1.fighters[1].statuses.map(s => s.id));
  assert.ok(sids.has(13), '2123 clear round success must inflict Infection (13)');
  assert.ok(sids.has(1),  '2123 with 3 cores must inflict Poison (1)');
  assert.ok(sids.has(8),  '2123 with 3 cores must inflict Sleep (8)');
  assert.ok(sids.has(12), '2123 with 3 cores must inflict Parasite (12)');

  // 1109 芳馨永存 (26131): when Moruier's stat ups are cleared, drains 1/3 foe maxHp!
  const sorenBench = cleanCfg(3414, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 300}});
  let st2 = createBattle({seed: 79, mode: 'experimental', teams: [[moru], [foe, sorenBench]]}, data);
  st2.fighters[0].hp = 900;
  st2 = stepBattle(st2, [26131, WAIT], data);
  assert.ok(st2.fighters[0].effects.some(e => e.id === 1109 && e.spec?.op === 'onStatUpClearedDrain'), '26131 must grant 1109 aura');
  st2 = stepBattle(st2, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(1500 - st2.fighters[1].hp, 500, '1109 must drain 1/3 maxHp (500) from stat-up clearer Soren');
});

// ============================================================================
// 4. #4421 赤胆游龙·赵云 (effectIcon:1638)
// ============================================================================

test('4421 赤胆游龙·赵云: 登场首回合免控 + 令对手攻技命中效果失效(仍打红伤) & 回合开始有强/弱/异常先制+2', () => {
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  const zy = cleanCfg(4421, {stats: {hp: 1500, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe3613 = cleanCfg(3613, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});

  // Voluntary switch-in entry round: foe uses 37193 (attack move with 1726 all-stats -1 hit effect)
  // -> red damage still lands, but 1726 hit effect is disabled!
  let st = createBattle({seed: 81, mode: 'experimental', teams: [[lead, zy], [foe3613]]}, data);
  st = stepBattle(st, [{type: 'switch', slot: 1}, 37193], data);
  assert.equal(st.fighters[0].monsterId, 4421);
  assert.ok(st.fighters[0].hp < 1500, 'foe attack must still deal red damage on Zhao Yun entry round');
  assert.equal(st.fighters[0].stages.atk, 0, 'entry round must disable foe attack hit effects (no 1726 stat down)');
  assert.equal(st.fighters[0].stages.spd, 0);

  // Voluntary switch-in entry round status immunity against 4554's 28441 (100% Fear)
  const foe4554 = cleanCfg(4554, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stImm = createBattle({seed: 82, mode: 'experimental', teams: [[lead, zy], [foe4554]]}, data);
  stImm = stepBattle(stImm, [{type: 'switch', slot: 1}, 28441], data);
  assert.equal(stImm.fighters[0].statuses.length, 0, 'Zhao Yun must be immune to status on entry round');

  // Turn start with stat up / stat down / abnormal -> +2 priority this round (slower zy 0-prio outspeeds faster foe 0-prio)
  const fastDummy = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500}});
  let stPrio = createBattle({seed: 83, mode: 'experimental', fighters: [zy, fastDummy]}, data);
  stPrio.fighters[0].stages.atk = -1;
  stPrio = stepBattle(stPrio, [36132, DUMMY_HIGH_ATK], data);
  const firstUse = stPrio.events.find(e => e.text?.includes('使用'));
  assert.ok(firstUse?.text?.includes('赵云'), 'stat change at turnStart must grant +2 prio so slower Zhao Yun moves first');
});

test('4421 赤胆游龙·赵云: 技能命中(含属性技)吸3项能力、对手免弱战阶末2倍强化、3状态分支独立叠加与下回合吸6项', () => {
  const zy = cleanCfg(4421, {stats: {hp: 1500, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // Case A: status move 28088 长缨破阵 hits -> steals 3 distinct stat stages from foe!
  let stA = createBattle({seed: 84, mode: 'experimental', fighters: [zy, foe]}, data);
  stA = stepBattle(stA, [28088, WAIT], data);
  const foeNegSum = Object.values(stA.fighters[1].stages).reduce((s, v) => s + v, 0);
  assert.equal(foeNegSum, -3, 'status skill 28088 must steal 3 stat stages from foe');

  // Case B: foe is 4554 in xieyan form (genuinely blocks statDown!) -> steal fails (0), records zy:pending2x;
  //   ALL 3 branches fire independently:
  //   (1) atk=+1 -> +1 Longdan
  //   (2) def=-2, spDef=-1 (2 stat downs) -> 2*30 = 60 trueDamage + zy:steal6Round = round + 1
  //   (3) Poison (ID 1) -> drains floor(4000/4) = 1000 HP (note: xieyan blocks percent dmg, so check log / drain attempt, OR switch foe to shengyu next!)
  //   Wait: use 4554 xieyan for statDown immunity; xieyan blocks percent damage, so check trueDamage 60 + pending2x + Longdan +1, and test abnormal 1/4 drain cleanly against non-xieyan foe!
  const foeXieyan = cleanCfg(4554, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stB = createBattle({seed: 85, mode: 'experimental', fighters: [zy, foeXieyan]}, data);
  stB.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  stB.fighters[0].stages.atk = 1;
  stB.fighters[0].stages.def = -2;
  stB.fighters[0].stages.spDef = -1;
  stB.fighters[0].statuses.push({id: 1, turns: 3});
  stB.fighters[0].hp = 600;
  // Use 28088 (doesn't clear own stat downs before battlePhaseEnd, unlike 36127 which has 1441 clear self stat down!)
  stB = stepBattle(stB, [28088, WAIT], data);
  assert.equal(zhaoyunLongdan(stB.fighters[0]), 1, 'statUp branch must grant +1 Longdan even when steal failed');
  assert.ok(stB.events.some(e => e.text?.includes('处于 2 项能力下降状态') && e.text?.includes('60 点真实伤害')), 'statDown branch must deal 2*30=60 trueDamage');
  assert.ok(stB.events.some(e => e.text?.includes('处于异常状态，吸取')), 'abnormal branch must fire independently');
  assert.equal(stB.fighters[0].stages.def, 2, 'battlePhaseEnd pending2x must double def drop (-2 + 4 = +2)');
  assert.equal(stB.fighters[0].stages.spDef, 1, 'battlePhaseEnd pending2x must double spDef drop (-1 + 2 = +1)');

  // Case C: next round (zy:steal6Round), switch foe to shengyu (no statDown immunity!) -> steals all 6 stats AND drains 1/4 maxHp (1000) when abnormal!
  stB.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'shengyu'};
  stB.fighters[1].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  const r2Start = stB.events.length;
  stB = stepBattle(stB, [28088, WAIT], data);
  const foeNegSum6 = Object.values(stB.fighters[1].stages).reduce((s, v) => s + v, 0);
  assert.equal(foeNegSum6, -6, 'next round after statDown trueDamage must steal all 6 stats');
  assert.ok(stB.events.slice(r2Start).some(e => e.text?.includes('造成 1000 点百分比伤害')), 'abnormal branch must deal 1/4 maxHp (1000) percent drain');
});

test('4421 赤胆游龙·赵云: 7层龙胆「龙胆世无双」(免控含主动毒+技能不扣PP)、下场每回合-1、阵亡清零', () => {
  const zy = cleanCfg(4421, {stats: {hp: 1500, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const ally = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  const foe = cleanCfg(4554, {stats: {hp: 3000, atk: 1200, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  let st = createBattle({seed: 86, mode: 'experimental', teams: [[zy, ally], [foe]]}, data);
  st = stepBattle(st, [WAIT, WAIT], data);
  st.fighters[0].traitState['zy:ld'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 7};
  assert.equal(zhaoyunHasWushuang(st.fighters[0], st), true);
  assert.equal(zhaoyunBlocksStatus(st.fighters[0], st), true, '7-stack Longdan blocks status including active toxic');

  // Using 36132 (PP 5) must NOT deduct PP, AND foe's 28441 Fear must be blocked!
  const fifthSlot = st.fighters[0].moves.find(m => m.id === 36132);
  const ppBefore = fifthSlot.pp;
  st = stepBattle(st, [36132, 28441], data);
  assert.equal(fifthSlot.pp, ppBefore, '7-stack Longdan Wushuang must not deduct PP');
  assert.equal(st.fighters[0].statuses.length, 0, '7-stack Longdan Wushuang must block status');

  // Switch Zhao Yun to bench -> each turn end on bench loses 1 Longdan (7 -> 6 -> 5)
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(zhaoyunLongdan(st.teams[0][0]), 6, 'bench Zhao Yun must lose 1 Longdan at turn end (7->6)');
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(zhaoyunLongdan(st.teams[0][0]), 5, 'bench Zhao Yun must lose 1 Longdan next turn end (6->5)');

  // Bring Zhao Yun back at low HP and let foe KO -> Longdan resets to 0
  st.teams[0][0].hp = 10;
  st = stepBattle(st, [{type: 'switch', slot: 0}, 36856], data);
  assert.equal(st.teams[0][0].hp, 0, 'Zhao Yun should be KOed');
  assert.equal(zhaoyunLongdan(st.teams[0][0]), 0, 'KO must reset Zhao Yun Longdan to 0');
});

test('4421 赤胆游龙·赵云: 孤胆映青釭 (1450+1857) PP<2翻倍、长缨破阵 (1858) 龙胆固伤、赤胆缀银枪 (1859+1867+1736) 先/后手', () => {
  const zy = cleanCfg(4421, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 400, def: 500, spAtk: 400, spDef: 500, spd: 100}});

  // 1. 36130 孤胆映青釭 (1450 drain 250/500 + 1857 power +50%/+100% when any foe move PP < 2)
  let stHiPp = createBattle({seed: 87, mode: 'experimental', fighters: [zy, foe]}, data);
  let stLoPp = createBattle({seed: 87, mode: 'experimental', fighters: [zy, foe]}, data);
  stLoPp.fighters[1].moves[0].pp = 1; // < 2 -> doubles 1450 (250->500) & 1857 (+50%->+100%, power 135->180)
  stHiPp.fighters[0].hp = 800;
  stLoPp.fighters[0].hp = 800;
  // Use hp potion (not pp potion!) for foe so foe.moves[0].pp stays 1 (< 2)
  stHiPp = stepBattle(stHiPp, [36130, {type: 'item', item: 'hp'}], data);
  stLoPp = stepBattle(stLoPp, [36130, {type: 'item', item: 'hp'}], data);
  assert.equal(stHiPp.fighters[0].hp - 800, 250, '1450 normal drain = 250');
  assert.equal(stLoPp.fighters[0].hp - 800, 500, '1450 drain with foe move PP<2 = 500');
  assert.ok(
    stLoPp.fighters[0]._thisRoundAttackDmgDealt > stHiPp.fighters[0]._thisRoundAttackDmgDealt,
    '1857 must boost attack power (135->180) when foe has PP<2',
  );

  // 2. 28088 长缨破阵 (1858): max(up+down+abnormal, Longdan) * 50 fixed dmg
  // Use 4554 in xieyan form (blocks statDown so hit steal doesn't add 3 boosts; takes fixed damage normally!)
  const foeXieyan = cleanCfg(4554, {stats: {hp: 4000, atk: 400, def: 500, spAtk: 200, spDef: 500, spd: 100}});
  let st1858 = createBattle({seed: 88, mode: 'experimental', fighters: [zy, foeXieyan]}, data);
  st1858.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  st1858.fighters[0].traitState['zy:ld'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 5};
  st1858 = stepBattle(st1858, [28088, WAIT], data);
  assert.equal(4000 - st1858.fighters[1].hp, 250, '1858 with Longdan=5 and 0 states must deal 5*50=250 fixed dmg');

  let st1858b = createBattle({seed: 89, mode: 'experimental', fighters: [zy, foeXieyan]}, data);
  st1858b.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  st1858b.fighters[0].traitState['zy:ld'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
  st1858b.fighters[0].stages = {atk: 1, def: 1, spAtk: 1, spDef: -1, accuracy: -1, spd: 0};
  st1858b.fighters[0].statuses.push({id: 1, turns: 3});
  st1858b = stepBattle(st1858b, [28088, WAIT], data);
  assert.ok(st1858b.events.some(e => e.text?.includes('受到 300 点固定伤害')), '1858 with 6 states > Longdan must deal 6*50=300 fixed dmg');

  // 3. 36132 赤胆缀银枪:
  //   Moving first -> 1867 drains 1/4 maxHp (1000) & blocks foe attack dmg that round (noAtkDmg); 1859 clears round -> 250 trueDmg
  let stFirst = createBattle({seed: 90, mode: 'experimental', fighters: [zy, foe]}, data);
  stFirst.fighters[1].effects.push({id: 5002, kind: 'turn', turns: 2, spec: {op: 'priority', a: 0}});
  stFirst.fighters[0].hp = 1000;
  stFirst = stepBattle(stFirst, [36132, DUMMY_HIGH_ATK], data);
  assert.ok(stFirst.events.some(e => e.text?.includes('受到 250 点真实伤害')), '1859 clear round must deal 250 trueDamage');
  assert.equal(stFirst.fighters[0].hp, 1500, '1867 first-move drain heals & blocks foe attack damage that round');
  assert.ok(stFirst.events.some(e => e.text?.includes('当回合无法造成攻击伤害')));

  //   Moving second -> 1736 deducts 3 extra PP from the move foe used that turn!
  const slowZy = cleanCfg(4421, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4995, {stats: {hp: 4000, atk: 300, def: 500, spAtk: 300, spDef: 500, spd: 500}});
  let stSecond = createBattle({seed: 91, mode: 'experimental', fighters: [slowZy, fastFoe]}, data);
  const foePpBefore = stSecond.fighters[1].moves.find(m => m.id === DUMMY_HIGH_ATK).pp;
  stSecond = stepBattle(stSecond, [36132, DUMMY_HIGH_ATK], data);
  const foePpAfter = stSecond.fighters[1].moves.find(m => m.id === DUMMY_HIGH_ATK).pp;
  assert.equal(foePpAfter, foePpBefore - 4, '1736 moving second must deduct 1 (use) + 3 (extra) = 4 PP from foe used move');
});

// ============================================================================
// 5. #4354 狂沙之主·萨特进阶 (effectIcon:2079)
// ============================================================================

test('4354 狂沙之主·萨特进阶: 登场黯穹之尘(低半血消回合)、攻技先制+floor(eff)(对电/王/轮回+4)、全技+2PP、耗尘×1.8、同类/异类观测', () => {
  const sate = cleanCfg(4354, {stats: {hp: 957, atk: 200, def: 400, spAtk: 600, spDef: 400, spd: 200}});
  const uranus = dummyCfg(4126, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600}}); // 电

  // 1. Entry grants Anqiong Dust; dust priority is +4 against 电(4126), 王(4930), 轮回(4599)
  let st = createBattle({seed: 101, mode: 'experimental', fighters: [sate, uranus]}, data);
  assert.equal(hasAnqiongDust(st.fighters[0]), true, 'entry must grant Anqiong Dust');
  const mv38348 = moveById.get(38348);
  assert.equal(sateDustPriority(st.fighters[0], st.fighters[1], mv38348, data), 4, 'vs 电 (4126) dust prio must be +4');
  assert.equal(sateDustPriority(st.fighters[0], {type: monById.get(4930).Type}, mv38348, data), 4, 'vs 王 (4930) dust prio must be +4');
  assert.equal(sateDustPriority(st.fighters[0], {type: monById.get(4599).Type}, mv38348, data), 4, 'vs 轮回 (4599) dust prio must be +4');

  // Verify in battle: slower Sate 0-prio 38348 (+4 dust prio) outspeeds faster Uranus +3-prio 34594!
  st.fighters[0].moves[1].pp = 1; // maxPp 5
  st = stepBattle(st, [38348, URANUS_PRIO3], data);
  const firstUse = st.events.find(e => e.text?.includes('使用'));
  assert.ok(firstUse?.text?.includes('萨特'), '0-prio +4 dust prio must outspeed faster foe +3 prio move');
  assert.equal(st.fighters[0].moves[1].pp, 3, 'using attack with dust must restore +2 PP (1->3)');

  // 2. Hit with dust consumes dust & deals ×1.8 attack damage vs without dust (using 35788)
  const neutralFoe = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 450, spAtk: 200, spDef: 450, spd: 100}});
  let stDust = createBattle({seed: 102, mode: 'experimental', fighters: [sate, neutralFoe]}, data);
  let stNoDust = createBattle({seed: 102, mode: 'experimental', fighters: [sate, neutralFoe]}, data);
  stNoDust.fighters[0].traitState['sate:dust'].a = 0;
  stDust = stepBattle(stDust, [35788, WAIT], data);
  stNoDust = stepBattle(stNoDust, [35788, WAIT], data);
  assert.equal(hasAnqiongDust(stDust.fighters[0]), false, '35788 hit must consume Anqiong Dust');
  const dmgDust = stDust.fighters[0]._thisRoundAttackDmgDealt;
  const dmgNoDust = stNoDust.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(dmgDust > 0 && dmgNoDust > 0);
  const ratio = dmgDust / dmgNoDust;
  assert.ok(ratio >= 1.75 && ratio <= 1.85, `dust hit damage ratio should be ~1.8x, got ${ratio.toFixed(3)} (${dmgDust}/${dmgNoDust})`);

  // 3. Entry at low HP (<50%) immediately clears foe round effects!
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stLowEntry = createBattle({seed: 103, mode: 'experimental', teams: [[lead, sate], [neutralFoe]]}, data);
  stLowEntry.teams[0][1].hp = 300; // < 957/2
  stLowEntry.fighters[1].effects.push({id: 5003, kind: 'turn', turns: 3, spec: {op: 'priority', a: 1}});
  stLowEntry = stepBattle(stLowEntry, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(stLowEntry.fighters[1].effects.some(e => e.id === 5003), false, 'low-HP entry dust must immediately clear foe round effects');

  // 4. Observe foe skill category: same -> 1-time status immunity; different -> gain dust at battlePhaseEnd!
  let stObs = createBattle({seed: 104, mode: 'experimental', fighters: [sate, uranus]}, data);
  stObs.fighters[0].traitState['sate:dust'].a = 0;
  stObs = stepBattle(stObs, [WAIT, URANUS_LOW_ATK], data);
  assert.equal(stObs.fighters[0].traitState?.['sate:lastFoeCat'], 'attack');
  stObs = stepBattle(stObs, [WAIT, URANUS_LOW_ATK], data);
  assert.equal(stObs.fighters[0].traitState?.['sate:imm1']?.a, 1, 'consecutive same foe category must grant 1-time status immunity');
  stObs = stepBattle(stObs, [WAIT, URANUS_STATUS], data);
  assert.equal(hasAnqiongDust(stObs.fighters[0]), true, 'switching foe skill category must grant Anqiong Dust at battlePhaseEnd');
});

test('4354 狂沙之主·萨特进阶: 高半血锁伤 1/2 vs 克制更高/对手第五为属性技锁 1/4 且先回 1/2 体；低半血先+2且克制>1.125解控', () => {
  const sate = cleanCfg(4354, {stats: {hp: 1000, atk: 200, def: 150, spAtk: 600, spDef: 150, spd: 200}});

  // Case A: high HP (>500) vs 4995 whose attack (11145) has eff <= foe fifth eff -> capped at 1/2 maxHp (500)
  const foeWithAtkFifth = dummyCfg(4995, {
    moveIds: [...DUMMY_4995_MOVES, rosterById.get(4995).moveIds[4]],
    stats: {hp: 2000, atk: 1800, def: 400, spAtk: 1800, spDef: 400, spd: 500},
  });
  let stA = createBattle({seed: 105, mode: 'experimental', fighters: [sate, foeWithAtkFifth]}, data);
  stA.fighters[0].hp = 700; // > 500 (high HP)
  stA = stepBattle(stA, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(700 - stA.fighters[0].hp, 500, 'high-HP normal cap must limit incoming attack dmg to 1/2 maxHp (500)');

  // Case B: high HP (>500) vs 4500 武心婵 whose fifth move (28328) is Category 4 (status) ->
  //         heals 1/2 maxHp (500, capped at 1000 -> +400) FIRST, then caps attack dmg at 1/4 maxHp (250)!
  const foeCat4Fifth = dummyCfg(4500, {
    stats: {hp: 2000, atk: 1800, def: 400, spAtk: 1800, spDef: 400, spd: 500},
  });
  let stB = createBattle({seed: 106, mode: 'experimental', fighters: [sate, foeCat4Fifth]}, data);
  stB.fighters[0].hp = 600; // > 500; heal +400 -> 1000, then take 250 capped attack dmg (note: 4500's move also deals 150 fixed + 300 pct after)
  stB = stepBattle(stB, [WAIT, rosterById.get(4500).moveIds[3]], data);
  assert.ok(
    stB.events.some(e => e.text?.includes('先恢复 400 点体力，并将本次受到的攻击伤害限制为 250 点')),
    'enhanced high-HP cap must heal 1/2 maxHp first (600->1000, +400) then cap attack dmg at 1/4 maxHp (250)',
  );
  assert.equal(stB.fighters[1]._thisRoundAttackDmgDealt, 250, 'capped attack damage must be exactly 250');

  // Case C: low HP (<500) with Poison against 4126 (eff = 4 > 1.125) -> turnStart clears status & grants +2 prio!
  const uranus = dummyCfg(4126, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stC = createBattle({seed: 107, mode: 'experimental', fighters: [sate, uranus]}, data);
  stC.fighters[0].hp = 400; // < 500
  stC.fighters[0].traitState['sate:dust'].a = 0; // turn off dust so only low-HP +2 prio applies
  stC.fighters[0].statuses.push({id: 1, turns: 3});
  stC = stepBattle(stC, [27924, URANUS_HIGH_ATK], data); // 27924 is 0-prio status move
  assert.equal(stC.fighters[0].statuses.length, 0, 'low-HP vs eff > 1.125 must clear statuses at turnStart');
  const firstUseC = stC.events.find(e => e.text?.includes('使用'));
  assert.ok(firstUseC?.text?.includes('萨特'), 'low-HP turnStart +2 prio must let slower Sate move first even with status move');

  // Case D: low HP vs mirror 4354 (eff = 1.125, NOT > 1.125) -> status NOT cleared at turnStart
  const mirror = dummyCfg(4354, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stD = createBattle({seed: 108, mode: 'experimental', fighters: [sate, mirror]}, data);
  stD.fighters[0].hp = 400;
  stD.fighters[0].statuses.push({id: 1, turns: 3});
  stD = stepBattle(stD, [WAIT, WAIT], data);
  assert.ok(stD.fighters[0].statuses.some(s => s.id === 1), 'low-HP vs eff === 1.125 must NOT clear status');
});

test('4354 狂沙之主·萨特进阶: 枯骨遗沙镇 (2352+2354) 异常增伤/固吸 vs 无异常真伤汲取 & 天驳百洲禁 (2439+2438+1788+2440)', () => {
  const sate = cleanCfg(4354, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe4554 = cleanCfg(4554, {stats: {hp: 3000, atk: 200, def: 450, spAtk: 200, spDef: 450, spd: 100}});

  // 1. 38118 枯骨遗沙镇:
  //   (a) foe has NO abnormal -> 2352 +50% amp, 2354 deals 250 TRUE damage drain (bypasses 4554 shengyu fixed-dmg immunity!)
  let stNoAbn = createBattle({seed: 109, mode: 'experimental', fighters: [sate, foe4554]}, data);
  stNoAbn.fighters[0].traitState['sate:dust'].a = 0;
  stNoAbn.fighters[0].hp = 600;
  stNoAbn = stepBattle(stNoAbn, [38118, WAIT], data);
  assert.ok(stNoAbn.events.some(e => e.text?.includes('汲取') && e.text?.includes('250 点真实伤害')), '2354 without abnormal must deal 250 trueDamage drain');
  assert.equal(stNoAbn.fighters[0].hp, 850, '2354 trueDamage drain must heal 250');

  //   (b) foe HAS abnormal -> 2352 +100% amp (red dmg higher than +50%), 2354 uses fixed drain (blocked by 4554 shengyu!)
  let stAbn = createBattle({seed: 109, mode: 'experimental', fighters: [sate, foe4554]}, data);
  stAbn.fighters[0].traitState['sate:dust'].a = 0;
  stAbn.fighters[1].statuses.push({id: 1, turns: 3});
  stAbn = stepBattle(stAbn, [38118, WAIT], data);
  assert.ok(
    stAbn.fighters[0]._thisRoundAttackDmgDealt > stNoAbn.fighters[0]._thisRoundAttackDmgDealt,
    '2352 with foe abnormal (+100%) must deal more attack damage than without (+50%)',
  );
  assert.equal(stAbn.events.some(e => e.text?.includes('250 点真实伤害')), false, '2354 with foe abnormal must use fixed drain, not trueDamage');

  // 2. 38348 天驳百洲禁 (2439 + 2438 + 1788 + 2440):
  //   (a) low HP (<50%): 2438 inflicts Petrify (9) + Subjugate (28) unconditionally without foe round effects!
  const plainFoe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 450, spAtk: 200, spDef: 450, spd: 100}});
  let stLow = createBattle({seed: 110, mode: 'experimental', fighters: [sate, plainFoe]}, data);
  stLow.fighters[0].hp = 400; // < 50%
  stLow = stepBattle(stLow, [38348, WAIT], data);
  const lowSids = new Set(stLow.fighters[1].statuses.map(s => s.id));
  assert.ok(lowSids.has(9),  'low-HP 2438 must unconditionally inflict Petrify (9)');
  assert.ok(lowSids.has(28), 'low-HP 2438 must unconditionally inflict Subjugate (28)');

  //   (b) 1788 Bind fails (foe is 4554 shengyu: soul status-immune so 2438 cannot clear it, NOT percent-immune!) -> 30% maxHp (300) percent damage;
  //       if foe is ALSO immune to percent (4554 xieyan + count-based 2059 status immunity!) -> converts to 300 TRUE damage!
  let st1788Pct = createBattle({seed: 111, mode: 'experimental', fighters: [sate, foe4554]}, data);
  st1788Pct = stepBattle(st1788Pct, [38348, WAIT], data);
  assert.ok(st1788Pct.events.some(e => e.text?.includes('受到 300 点百分比伤害')), '1788 failed bind must deal 30% maxHp (300) percent damage');

  let st1788True = createBattle({seed: 112, mode: 'experimental', fighters: [sate, foe4554]}, data);
  st1788True.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  st1788True.fighters[1].effects.push({
    id: 2059, kind: 'turn', turns: null, hits: 2, shield: null, bind: 'self', countBased: true,
    spec: {op: 'immuneStatusDrain', drain: 200},
  });
  st1788True = stepBattle(st1788True, [38348, WAIT], data);
  assert.ok(st1788True.events.some(e => e.text?.includes('受到 300 点真实伤害')), '1788 failed bind vs percent-immune foe must convert to 300 trueDamage');

  //   (c) 2440 when 0 attack damage dealt (foe has count-based attackImmuneHits, which 2438 cannot clear) -> 2-turn switchBlock!
  let st2440 = createBattle({seed: 113, mode: 'experimental', fighters: [sate, plainFoe]}, data);
  st2440.fighters[1].attackImmuneHits = 1;
  st2440 = stepBattle(st2440, [38348, WAIT], data);
  assert.ok(st2440.fighters[1].effects.some(e => e.id === 2440 && e.spec?.op === 'switchBlock'), '2440 with 0 attack dmg must inflict 2-turn switchBlock');
});

// ============================================================================
// 6. #4554 圣谕邪魇 (effectIcon:1764)
// ============================================================================

test('4554 圣谕邪魇: 双形态切换与下场保留、登场/切形态下次攻击先+1/必中/无视攻免、对手未选技免消强/消回合+反挂反形态层数', () => {
  const xy = cleanCfg(4554, {stats: {hp: 1500, atk: 550, def: 450, spAtk: 200, spDef: 450, spd: 200}});
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});
  const foe3414 = cleanCfg(3414, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});
  const foe3613 = cleanCfg(3613, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});

  let st = createBattle({seed: 121, mode: 'experimental', teams: [[xy, ally], [foe3414, foe3613]]}, data);

  // 1. Battle start in shengyu form: blocks normal status, does NOT block active toxic, blocks fixed damage
  assert.equal(xieyanForm(st.fighters[0]), 'shengyu');
  assert.equal(xieyanBlocksStatus(st.fighters[0], st, {isActiveToxic: false}), true, 'shengyu blocks normal status');
  assert.equal(xieyanBlocksStatus(st.fighters[0], st, {isActiveToxic: true}), false, 'active toxic pierces shengyu status immunity');
  // Test entry xy:nextAtk (+1 prio, mustHit, ignoreAttackImmune) against faster foe with attackImmuneTurns=1
  st.fighters[1].attackImmuneTurns = 1;
  st = stepBattle(st, [36856, 30995], data);
  const firstUse = st.events.find(e => e.text?.includes('使用'));
  assert.ok(firstUse?.text?.includes('圣谕邪魇'), 'entry xy:nextAtk +1 prio must outspeed faster foe');
  assert.ok(st.fighters[0]._thisRoundAttackDmgDealt > 0, 'entry xy:nextAtk must ignore attackImmune');

  // Test shengyu blocks fixed damage (Soren's 30995 / 1133 = 720 fixed dmg -> 0!)
  st.fighters[0].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  st.fighters[1].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  st.fighters[1].statuses = [];
  const r2Start = st.events.length;
  st = stepBattle(st, [WAIT, 30995], data);
  assert.equal(st.events.slice(r2Start).some(e => e.text?.includes('附加 720 点固定伤害')), false, 'shengyu must immune fixed damage');

  // 2. Switch to xieyan via 28442 神明送葬 -> immune to statDown & percent damage, preserves form on bench!
  st = stepBattle(st, [28442, {type: 'switch', slot: 1}], data); // foe switches to 3613
  assert.equal(xieyanForm(st.fighters[0]), 'xieyan', '28442 must switch to xieyan form');
  assert.equal(st.fighters[0].traitState?.['xy:nextAtk']?.a, 1, 'switching form must refresh xy:nextAtk');

  // 3613 uses 37193 (1726 all stats -1 when target has no boost) -> blocked by xieyan statDown immunity!
  st.fighters[0].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  st = stepBattle(st, [WAIT, 37193], data);
  assert.equal(st.fighters[0].stages.atk, 0, 'xieyan form must block stat down');

  // Switch 4554 to bench and back -> still xieyan form!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(xieyanForm(st.teams[0][0]), 'xieyan', 'xieyan form must be preserved on bench');
  st = stepBattle(st, [{type: 'switch', slot: 0}, WAIT], data);
  assert.equal(xieyanForm(st.fighters[0]), 'xieyan', 'xieyan form must persist after re-entry');

  // 3. Foe switches (no skill selected) into Soren (3414) whose entry tries to clear 4554's stat ups ->
  //    4554 blocks stat-up clear AND inflicts 1 opposite-form mark (shenggao, since 4554 is in xieyan)!
  //    (Set Soren's own atk=2 so Soren's turnStart passive clamp doesn't mask the blocked stat-up clear.)
  st.fighters[0].stages.atk = 2;
  st.teams[1][0].stages.atk = 2;
  const sgBefore = getXieyanMarks(st.teams[1][0]).shenggao;
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 0}], data);
  assert.equal(st.fighters[0].stages.atk, 2, '4554 must block stat-up clear when foe did not select a skill (switched)');
  assert.equal(getXieyanMarks(st.fighters[1]).shenggao, sgBefore + 1, 'blocking clear in xieyan form must inflict 1 opposite mark (shenggao)');

  //    Also verify blocking round-effect clear when low-HP Sate (4354) switches in (no skill selected):
  const lowSate = cleanCfg(4354, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200}});
  let stClr = createBattle({seed: 131, mode: 'experimental', teams: [[xy], [foe3613, lowSate]]}, data);
  // First step with WAIT so _roundChoiceKinds is ['none', 'none'], then foe switches into low-HP Sate
  stClr = stepBattle(stClr, [WAIT, WAIT], data);
  stClr.fighters[0].effects.push({id: 5006, kind: 'turn', turns: 3, spec: {op: 'priority', a: 1}});
  stClr.teams[1][1].hp = 300; // < 50% -> entry Anqiong Dust attempts clearRound(4554)
  stClr = stepBattle(stClr, [WAIT, {type: 'switch', slot: 1}], data);
  assert.ok(stClr.fighters[0].effects.some(e => e.id === 5006), '4554 must block round-effect clear when foe switches');
  assert.equal(getXieyanMarks(stClr.fighters[1]).xiehui, 1, 'blocking clear in shengyu form must inflict 1 opposite mark (xiehui)');
});

test('4554 圣谕邪魇: 圣诰/邪诲挂层、队友攻击共享触发 (70%疲惫 / 70%红伤百伤吸取) 及红伤>威力掉层 / <=威力不掉层', () => {
  const xy = cleanCfg(4554, {stats: {hp: 1500, atk: 500, def: 450, spAtk: 200, spDef: 450, spd: 500}});
  // weakAlly uses DUMMY_HIGH_ATK (Power 150) with low atk -> redDmg <= 150
  const weakAlly = dummyCfg(4995, {stats: {hp: 2000, atk: 70, def: 400, spAtk: 70, spDef: 400, spd: 500}});
  // strongAlly uses URANUS_LOW_ATK (Power 40) with high atk -> redDmg > 40
  const strongAlly = dummyCfg(4126, {stats: {hp: 2000, atk: 800, def: 400, spAtk: 800, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 100}});

  let st = createBattle({seed: 122, mode: 'experimental', teams: [[xy, weakAlly, strongAlly], [foe]]}, data);

  // 4554 in shengyu attacks with 36851 (Power 90) -> applies 1 shenggao before post-damage resolution
  st = stepBattle(st, [36851, WAIT], data);
  assert.ok(st.events.some(e => e.text?.includes('被附加 1 层「圣诰」')), '4554 attack in shengyu must apply 1 shenggao');

  // Preload 2 shenggao + 2 xiehui on foe, switch to weakAlly (redDmg <= move.Power 150)
  st.fighters[1].statuses = [];
  st.fighters[1].traitState = {'xy:marks': {shenggao: 2, xiehui: 2, pendingDec: 0}};
  st.teams[0][1].hp = 1200; // damaged ally so we can observe xiehui heal!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  st = stepBattle(st, [DUMMY_HIGH_ATK, WAIT], data);
  const redWeak = st.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(redWeak > 0 && redWeak <= 150, `expected weak ally redDmg (${redWeak}) <= Power (150)`);
  assert.ok(st.fighters[0].hp > 1200, 'xiehui must heal attacking ally by 70% redDmg per layer');
  assert.deepEqual(
    {sg: getXieyanMarks(st.fighters[1]).shenggao, xh: getXieyanMarks(st.fighters[1]).xiehui},
    {sg: 2, xh: 2},
    'when redDmg <= move.Power, mark layers must NOT decrement',
  );
  assert.ok(st.fighters[1].statuses.some(s => s.id === 6), 'ally attack must trigger shenggao 70% Fatigue (ID 6) on foe');

  // Switch to strongAlly (redDmg > move.Power 40) -> marks decrement by 1 (2/2 -> 1/1)!
  st.fighters[1].statuses = [];
  st = stepBattle(st, [{type: 'switch', slot: 2}, WAIT], data);
  st = stepBattle(st, [URANUS_LOW_ATK, WAIT], data);
  const redStrong = st.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(redStrong > 40, `expected strong ally redDmg (${redStrong}) > Power (40)`);
  assert.deepEqual(
    {sg: getXieyanMarks(st.fighters[1]).shenggao, xh: getXieyanMarks(st.fighters[1]).xiehui},
    {sg: 1, xh: 1},
    'when redDmg > move.Power, shenggao & xiehui must each drop by 1 (2/2 -> 1/1)',
  );
});

test('4554 圣谕邪魇: 墟埪 (2062) 双状态/单失败触发1次湮灭 & 圣邪之虚妄 (2066) 连爆至多3次湮灭', () => {
  const xy = cleanCfg(4554, {stats: {hp: 1500, atk: 300, def: 450, spAtk: 200, spDef: 450, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 100}});

  // Case A: 36851 墟埪 grabs BOTH round effect AND stat up -> +1 shenggao, +1 xiehui, triggers 1 Annihilate (238 trueDmg + immobilize + healBlock)
  let stA = createBattle({seed: 123, mode: 'experimental', fighters: [xy, foe]}, data);
  stA.fighters[1].effects.push({id: 5004, kind: 'turn', turns: 3, spec: {op: 'priority', a: 1}});
  stA.fighters[1].stages.atk = 2;
  stA = stepBattle(stA, [36851, DUMMY_HIGH_ATK], data);
  assert.ok(stA.events.some(e => e.text?.includes('触发第 1 次「湮灭」') && e.text?.includes('238 点真实伤害')), '2062 both states must trigger 1 Annihilate');
  assert.ok(stA.events.some(e => e.text?.includes('无法行动')), 'Annihilate must immobilize foe that round');
  assert.ok(stA.events.some(e => e.text?.includes('回合结束结算湮灭扣层（-1）')), 'round end must flush pendingDec -1');

  // Case B: 36851 墟埪 with ONLY stat up, AND foe is 4554 in xieyan form (reverse fails due to statDown immunity!) + pre-existing 1 shenggao -> triggers 1 Annihilate!
  const foeXieyan = cleanCfg(4554, {stats: {hp: 5000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 100}});
  let stB = createBattle({seed: 124, mode: 'experimental', fighters: [xy, foeXieyan]}, data);
  stB.fighters[1].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  stB.fighters[1].stages.atk = 2;
  addXieyanMark(stB.fighters[1], 'shenggao', 1);
  stB = stepBattle(stB, [36851, WAIT], data);
  assert.ok(stB.events.some(e => e.text?.includes('触发第 1 次「湮灭」')), '2062 single reverse failure must trigger 1 Annihilate');

  // Case C: 36857 圣邪之虚妄 (2066) with 3 shenggao + 3 xiehui -> bursts 3 Annihilates (3 * 238 = 714 trueDmg), round end deducts 3!
  let stC = createBattle({seed: 125, mode: 'experimental', fighters: [xy, foe]}, data);
  stC.fighters[0].stats.atk = 120; // keep redDmg <= 180 (Power of 36857)
  stC.fighters[1].traitState = {'xy:marks': {shenggao: 3, xiehui: 3, pendingDec: 0}};
  stC = stepBattle(stC, [36857, WAIT], data);
  const annihLogs = stC.events.filter(e => e.text?.includes('「湮灭」：'));
  assert.equal(annihLogs.length, 3, '2066 with 3/3 marks must burst 3 Annihilates');
  assert.equal(getXieyanMarks(stC.fighters[1]).shenggao, 0, 'round end must flush 3 shenggao layers');
  assert.equal(getXieyanMarks(stC.fighters[1]).xiehui, 0, 'round end must flush 3 xiehui layers');
});

test('4554 圣谕邪魇: 净世新生 (2063+2059+2068+2067)、神明送葬 (2064+2077) 与此身即无间 (2065+2078)', () => {
  const xy = cleanCfg(4554, {stats: {hp: 1500, atk: 450, def: 450, spAtk: 200, spDef: 450, spd: 500}});
  const foeMirror = cleanCfg(4554, {stats: {hp: 3000, atk: 300, def: 500, spAtk: 200, spDef: 500, spd: 100}});

  // 1a. 28441 净世新生: 2068 failed Fear -> turnEnd clears foe round; 2067 3-turn 100% dodge -> natural expiry full HP & PP!
  let st1 = createBattle({seed: 126, mode: 'experimental', fighters: [xy, foeMirror]}, data);
  st1.fighters[1].effects.push({id: 5005, kind: 'turn', turns: 3, spec: {op: 'priority', a: 1}});
  st1.fighters[0].hp = 700;
  st1.fighters[0].moves[4].pp = 1; // maxPp 5
  // Round 1: cast 28441 -> 2068 Fear blocked by foe shengyu -> turnEnd clears 5005; 2067 ticks 3->2
  st1 = stepBattle(st1, [28441, WAIT], data);
  assert.equal(st1.fighters[1].effects.some(e => e.id === 5005), false, '2068 failed Fear must clear foe round effect at turn end');
  assert.ok(st1.fighters[0].effects.some(e => e.id === 2059 && e.hits === 2), '2059 must grant 2-hit status immunity drain');
  // Round 2: foe attacks (clear entry mustHit) -> dodged by 2067 100% evade! 2067 ticks 2->1
  st1.fighters[1].traitState['xy:nextAtk'].a = 0;
  const r2Start = st1.events.length;
  st1 = stepBattle(st1, [WAIT, 36851], data);
  assert.ok(st1.events.slice(r2Start).some(e => e.text?.includes('未命中') || e.text?.includes('闪避')), '2067 100% evade must dodge foe attack');
  // Round 3: 2067 expires naturally (1->0) -> restores full HP (1500) & full PP (5)!
  st1 = stepBattle(st1, [WAIT, WAIT], data);
  assert.equal(st1.fighters[0].hp, 1500, '2067 natural 3-turn expiry must restore full HP');
  assert.equal(st1.fighters[0].moves[4].pp, 5, '2067 natural 3-turn expiry must restore full PP');

  // 1b. 2059: 2-hit status immunity draining 200 HP from foe (tested in xieyan form so 2059 consumes & drains!)
  let st2059 = createBattle({seed: 130, mode: 'experimental', fighters: [xy, foeMirror]}, data);
  st2059 = stepBattle(st2059, [28441, WAIT], data); // grants 2059 (2 hits)
  st2059 = stepBattle(st2059, [28442, WAIT], data); // switches to xieyan
  const foeHpBefore2059 = st2059.fighters[1].hp;
  st2059.fighters[0].hp = 600;
  st2059 = stepBattle(st2059, [WAIT, 28441], data); // foe casts 28441 100% Fear -> 2059 blocks & drains 200!
  assert.equal(foeHpBefore2059 - st2059.fighters[1].hp, 200, '2059 status immunity block must drain 200 HP from foe');
  assert.equal(st2059.fighters[0].statuses.length, 0, '2059 must block foe Fear');

  // 2. 28442 神明送葬 (2077): next skill (e.g. 36851) drains 280; if foe loses < 180 (e.g. 3741 库贝萨 at 100 HP endures lethal at 1 HP -> lost = 99 < 180),
  //    deals 180 trueDamage + adds 1 same-form mark (xiehui)!
  const foeKubesa = cleanCfg(3741, {stats: {hp: 1500, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});
  let st2 = createBattle({seed: 127, mode: 'experimental', fighters: [xy, foeKubesa]}, data);
  st2 = stepBattle(st2, [28442, WAIT], data);
  assert.equal(xieyanForm(st2.fighters[0]), 'xieyan');
  // Use status move 28441 so 36851 red dmg doesn't kill foe before 2077 drain; 28441 switches to shengyu -> same-form mark is shenggao!
  st2.fighters[1].hp = 100; // Kubesa soul endures lethal 280 drain at 1 HP -> lost = 99 < 180!
  st2 = stepBattle(st2, [28441, WAIT], data);
  assert.ok(
    st2.events.some(e => e.text?.includes('吸取不足 180 点，附加') && e.text?.includes('真实伤害并追加 1 层圣诰')),
    '2077 drain <180 must deal trueDmg + 1 same-form mark',
  );
  assert.equal(getXieyanMarks(st2.fighters[1]).shenggao, 1);

  // 3. 36856 此身即无间 (2065 + 2078):
  //   - In shengyu: 2065 zeroes 2 random foe move PPs; 2078 drain <180 (vs fixed-immune foe) adds 1 opposite mark (xiehui)!
  let st3a = createBattle({seed: 128, mode: 'experimental', fighters: [xy, foeMirror]}, data);
  st3a.fighters[0].stats.atk = 100; // keep redDmg <= 150 so mark doesn't drop
  st3a = stepBattle(st3a, [36856, WAIT], data);
  const zeroedCnt = st3a.fighters[1].moves.filter(m => m.pp === 0).length;
  assert.equal(zeroedCnt, 2, '2065 in shengyu form must zero 2 random foe move PPs');
  assert.equal(getXieyanMarks(st3a.fighters[1]).xiehui, 1, '2078 drain <180 in shengyu must add 1 opposite mark (xiehui)');

  //   - In xieyan: 2065 blocks foe status moves for 2 turns; 2078 drain <180 adds 1 opposite mark (shenggao)!
  let st3b = createBattle({seed: 129, mode: 'experimental', fighters: [xy, foeMirror]}, data);
  st3b.fighters[0].stats.atk = 100;
  st3b.fighters[0].traitState['xy:form'] = {k: 'state', a: 1, v: 'xieyan'};
  st3b = stepBattle(st3b, [36856, WAIT], data);
  assert.ok(st3b.fighters[1].effects.some(e => e.id === 2065 && e.spec?.op === 'blockStatus'), '2065 in xieyan must grant 2-turn blockStatus');
  assert.equal(getXieyanMarks(st3b.fighters[1]).shenggao, 1, '2078 drain <180 in xieyan must add 1 opposite mark (shenggao)');
});
