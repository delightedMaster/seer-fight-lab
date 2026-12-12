import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, support, effectiveness, skillPools} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {defaultCharacteristicFor} from '../../equipment/index.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  ALLOWED_ARCHETYPES_BY_ID,
  FIXED_RESISTANCE_BY_ID,
  buildPeakFighterConfig,
  defaultArchetypeFor,
} from '../../../rl/builds.mjs';
import {
  puniHasSoulAlwaysFirst,
  guangtangHasNextCrit,
  qilingIsBanished,
  qilingSacredMarkLayers,
  qilingIsBenchHpProtected,
  effectiveMaxHpOf,
  maluodisiHasNextCrit,
  META_B10A_PRIMITIVES,
} from '../../traits/meta-ops-b10a.mjs';
import {
  mixiuliHasCharm,
  mixiuliHasMustHit,
  leonidaSundialLayers,
  leonidaZhoubianLayers,
  gelaoruiRongguangLayers,
  gelaoruiTreatsAsNoStatus,
} from '../../traits/meta-ops-b10b.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));

// Plain learnable moves of 4995 镇世神岳·玄武 (type 37 机械·地面):
const DUMMY_LOW_ATK = 10705;  // Pow 70, no SideEffects
const DUMMY_HIGH_ATK = 11145; // Pow 150, no SideEffects
const DUMMY_STATUS = 20276;   // Cat 4, SE [4] (spAtk +1)
const DUMMY_4995_MOVES = [DUMMY_LOW_ATK, DUMMY_HIGH_ATK, DUMMY_STATUS, rosterById.get(4995).moveIds[0]];

// Plain learnable moves of 4126 乌拉诺斯 (type 5 电):
const URANUS_LOW_ATK = 10006;  // Pow 40 plain attack
const URANUS_HIGH_ATK = 13167; // Pow 100 plain attack
const URANUS_STATUS = 20196;   // Cat 4, SE [4]
const URANUS_PRIO3 = 34594;    // +3 prio attack
const URANUS_MOVES = [URANUS_LOW_ATK, URANUS_HIGH_ATK, URANUS_STATUS, URANUS_PRIO3, 34599];

const WAIT = {type: 'item', item: 'pp'};
const WAIT_HP = {type: 'item', item: 'hp'};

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
  let defaultMoves;
  if (monsterId === 4995) {
    defaultMoves = DUMMY_4995_MOVES.slice();
  } else if (monsterId === 4126) {
    defaultMoves = URANUS_MOVES.slice();
  } else if (rosterById.has(monsterId)) {
    defaultMoves = rosterById.get(monsterId).moveIds.slice();
  } else {
    const pools = skillPools(monById.get(monsterId));
    defaultMoves = pools.regular.slice(0, 4);
  }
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

function grantStatusImmune(fighter, turns = 4) {
  fighter.effects.push({
    id: 191, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'reflectStatus'}, reflectStatus: true,
  });
}

function grantAttackImmune(fighter, hits = 1) {
  fighter.attackImmuneHits = (fighter.attackImmuneHits ?? 0) + hits;
}

function grantDummyTurnEffect(fighter, turns = 3) {
  fighter.effects.push({
    id: 47, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'healTurn', frac: 3},
  });
}

// ============================================================================
// 0. Batch 10 Global Readiness & Build/Resistance/Characteristic Validation
// ============================================================================

test('Batch 10: 52+ READY 校验（7 只精灵全部在 meta-top20、魂印 model、核心 5 技全部 support.ok）', () => {
  assert.ok(roster.length >= 52, `expected >= 52 READY monsters in meta-top20, got ${roster.length}`);

  const expected = [
    [5000, 'effectIcon:753',  [31140, 25678, 31141, 25679, 31143], '限2', 'core'],
    [3577, 'effectIcon:881',  [31844, 26031, 26032, 31846, 31847], '限3', 'core'],
    [3986, 'effectIcon:1246', [33889, 27020, 27021, 33893, 33894], '限3', 'core'],
    [3739, 'effectIcon:1017', [32662, 26425, 29211, 32664, 32665], '限3', 'core'],
    [4808, 'effectIcon:1999', [38053, 29127, 29128, 38054, 38055], '限3', 'sparring'],
    [4125, 'effectIcon:2051', [38247, 29253, 38248, 27344, 38249], '限3', 'sparring'],
    [4004, 'effectIcon:2121', [38471, 29412, 27066, 38472, 38473], '限2', 'sparring'],
  ];

  for (const [id, soulId, expectedMoves, expectedLimit] of expected) {
    const entry = rosterById.get(id);
    assert.ok(entry, `roster missing ${id}`);
    assert.equal(entry.soulId, soulId, `${id} soulId mismatch`);
    assert.equal(entry.limit, expectedLimit, `${id} limit mismatch`);
    assert.ok(entry.role === 'core' || entry.role === 'sparring', `${id} invalid role: ${entry.role}`);
    assert.deepEqual(entry.moveIds, expectedMoves, `${id} moveIds mismatch`);
    assert.deepEqual(defaultRegularMoveIds(monById.get(id), data), expectedMoves.slice(0, 4), `${id} default 4 moves mismatch`);
    const soul = soulOptions(data, id).find(s => s.id === soulId);
    assert.ok(soul && soul.support === 'model', `${id} soul must compile as model, got ${soul?.support}`);
    for (const mid of expectedMoves) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      const sup = support(mv, data);
      assert.equal(sup.ok, true, `move ${mid} (${mv.Name}) failed support: ${sup.reason}`);
    }
  }
});

test('Batch 10: 刷法/抗性/特性配置校验（3739 面板 HP ≥ 1000 且临时上限 ≥ 210；3 陪练固定流派与满抗性、4004 不主抗麻痹；7 只默认特性）', () => {
  // 1. Default characteristics of all 7 spirits
  const expectedChars = {
    5000: 'jingshen',
    3577: 'qiangxi',
    3986: 'jianying',
    3739: 'jianying',
    4808: 'qiangxi',
    4125: 'qiangxi',
    4004: 'jianying',
  };
  for (const [idStr, expectedChar] of Object.entries(expectedChars)) {
    const id = Number(idStr);
    assert.equal(defaultCharacteristicFor(id), expectedChar, `${id} defaultCharacteristicFor mismatch`);
    const entry = rosterById.get(id);
    const cfg = buildPeakFighterConfig(entry, entry.monster);
    assert.equal(cfg.characteristic, expectedChar, `${id} buildPeakFighterConfig characteristic mismatch`);
  }

  // 2. 3739 玛洛迪斯 default archetype HP >= 1000 so floor(maxHp * 0.21) >= 210
  assert.deepEqual(ALLOWED_ARCHETYPES_BY_ID[3739], ['bulk', 'atk_hp_hp']);
  assert.equal(defaultArchetypeFor(3739), 'bulk');
  const e3739 = rosterById.get(3739);
  const cfg3739Bulk = buildPeakFighterConfig(e3739, e3739.monster, {archetype: 'bulk'});
  const cfg3739Atk = buildPeakFighterConfig(e3739, e3739.monster, {archetype: 'atk_hp_hp'});
  assert.ok(cfg3739Bulk.stats.hp >= 1000, `3739 default bulk HP (${cfg3739Bulk.stats.hp}) must be >= 1000`);
  assert.ok(Math.floor(cfg3739Bulk.stats.hp * 0.21) >= 210, '3739 21% tempMaxHp must be >= 210');
  assert.ok(cfg3739Atk.stats.hp >= 1000, `3739 atk_hp_hp HP (${cfg3739Atk.stats.hp}) must be >= 1000`);

  // 3. Three sparring spirits: fixed archetype whitelist, fixed full resistance (35/35/35 + 55/18), 4004 must NOT primary-resist Paralysis (ID 5)
  const sparringSpecs = [
    {id: 4808, arch: 'atk_hp_hp', prim: 8, sec: 7, isAdv: 0}, // 睡眠(8) / 害怕(7)
    {id: 4125, arch: 'atk_hp_hp', prim: 8, sec: 6, isAdv: 1}, // 睡眠(8) / 疲惫(6)
    {id: 4004, arch: 'atk_spd',   prim: 8, sec: 7, isAdv: 1}, // 睡眠(8) / 害怕(7) — NOT Paralysis(5)!
  ];
  for (const sp of sparringSpecs) {
    const entry = rosterById.get(sp.id);
    assert.deepEqual(ALLOWED_ARCHETYPES_BY_ID[sp.id], [sp.arch], `${sp.id} allowed archetype whitelist`);
    assert.equal(defaultArchetypeFor(sp.id), sp.arch, `${sp.id} default archetype`);
    assert.ok(FIXED_RESISTANCE_BY_ID[sp.id], `${sp.id} fixed resistance must exist`);
    const cfg = buildPeakFighterConfig(entry, entry.monster);
    const fallbackCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'hp_spd'});
    assert.deepEqual(fallbackCfg.stats, cfg.stats, `${sp.id} disallowed archetype must fall back to ${sp.arch}`);
    assert.equal(cfg.isAdv, sp.isAdv, `${sp.id} isAdv mismatch`);
    assert.equal(cfg.resistance.fixedPct, 35);
    assert.equal(cfg.resistance.percentPct, 35);
    assert.equal(cfg.resistance.critPct, 35);
    assert.equal(cfg.resistance.primary, sp.prim);
    assert.equal(cfg.resistance.primaryPct, 55);
    assert.equal(cfg.resistance.secondary, sp.sec);
    assert.equal(cfg.resistance.secondaryPct, 18);
    if (sp.id === 4004) {
      assert.notEqual(cfg.resistance.primary, 5, '4004 must NOT primary-resist Paralysis (ID 5)');
      assert.notEqual(cfg.resistance.secondary, 5, '4004 must NOT secondary-resist Paralysis (ID 5)');
    }
  }
});

// ============================================================================
// 1. #5000 圣灵谱尼 (effectIcon:753)
// ============================================================================

test('5000 圣灵谱尼: 圣洁常驻免控免弱（PvP 与 Boss 均有效）+ 元素登场消回合成功令对手下 1 次技能无效（对手切人保留）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 400}});
  const lead = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foeStatus = cleanCfg(4554, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}}); // 28441 = 100% Fear
  const foeStatDown = dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // 1a. 圣洁 immune to status & statDown in PvP (boss=0) AND Boss (boss=1)
  for (const bossMode of [0, 1]) {
    let st = createBattle({seed: 101 + bossMode, mode: 'experimental', boss: bossMode, fighters: [puni, foeStatus]}, data);
    st = stepBattle(st, [WAIT, 28441], data);
    assert.equal(st.fighters[0].statuses.length, 0, `boss=${bossMode}: 圣洁 must block Fear`);

    // 37193 (Moruier) lowers foe all stats -1 when foe has no boost; check statDown immunity
    const foeDrop = cleanCfg(3613, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});
    let stD = createBattle({seed: 103 + bossMode, mode: 'experimental', boss: bossMode, fighters: [puni, foeDrop]}, data);
    stD = stepBattle(stD, [WAIT, 37193], data);
    assert.equal(stD.fighters[0].stages.atk, 0, `boss=${bossMode}: 圣洁 must block statDown (atk)`);
    assert.equal(stD.fighters[0].stages.def, 0, `boss=${bossMode}: 圣洁 must block statDown (def)`);
  }

  // 1b. 元素 onEntry clears foe turn effect -> sets puniElemNullFoe = 1; persists even when foe switches to a new ally!
  let stE = createBattle({
    seed: 105,
    mode: 'experimental',
    teams: [[lead, puni], [foeStatDown, foeStatus]],
  }, data);
  grantDummyTurnEffect(stE.fighters[1], 3);
  // Round 1: Switch Puni in -> clears foeStatDown's turn effect -> arms puniElemNullFoe = 1
  stE = stepBattle(stE, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(stE.fighters[0].monsterId, 5000);
  assert.equal(stE.fighters[1].effects.some(e => e.id === 47), false, '元素 must clear foe turn effect on entry');
  assert.equal(stE.fighters[0].traitState?.puniElemNullFoe, 1, '元素 must arm puniElemNullFoe = 1');

  // Round 2: Opponent switches to foeStatus (slot 1) -> puniElemNullFoe MUST remain on Puni!
  stE = stepBattle(stE, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(stE.fighters[1].monsterId, 4554);
  assert.equal(stE.fighters[0].traitState?.puniElemNullFoe, 1, 'puniElemNullFoe must persist across foe switch');

  // Round 3: New foe uses a skill -> nullified by 元素!
  const puniHpBefore = stE.fighters[0].hp;
  const r3Start = stE.events.length;
  stE = stepBattle(stE, [WAIT, 36851], data);
  const r3Events = stE.events.slice(r3Start);
  assert.equal(stE.fighters[0].hp, puniHpBefore, '元素 must nullify new foe attack (0 damage)');
  assert.equal(stE.fighters[0].traitState?.puniElemNullFoe, 0, 'puniElemNullFoe must be consumed');
  assert.ok(r3Events.some(e => e.text?.includes('「元素」生效') && e.text?.includes('无效')));
});

test('5000 圣灵谱尼: 虚无（受红伤 > 0 挡下 1 次攻击红伤，不挡命中效果，不可被消回合）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200}});
  // Foe 4808 (soul off) has must-hit 38054 (嗜谎吻痕, MustHit=1, SE [1254] clears turn effects!)
  const foeClear = cleanCfg(4808, {
    soul: {mode: 'off'},
    stats: {hp: 2500, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });
  let st = createBattle({seed: 111, mode: 'experimental', fighters: [puni, foeClear]}, data);

  // Round 1: foe attacks with must-hit 38054 (dealt > 0) -> triggers 虚无 (puniXuwu = 1)
  st = stepBattle(st, [WAIT, 38054], data);
  assert.ok(st.fighters[1]._thisRoundAttackDmgDealt > 0);
  assert.equal(st.fighters[0].traitState?.puniXuwu, 1, 'taking red damage > 0 must arm 虚无');

  // Round 2: give Puni a turn effect; foe uses must-hit 38054 (SE 1254 clears turn effects!)
  // 虚无 blocks red damage (0 red dmg), is NOT wiped by turn-clear, and does NOT block 38054's hit effect (clearing Puni's turn effect)!
  grantDummyTurnEffect(st.fighters[0], 3);
  const puniHpBefore = st.fighters[0].hp;
  const r2Start = st.events.length;
  st = stepBattle(st, [WAIT, 38054], data);
  const r2Events = st.events.slice(r2Start);
  assert.equal(st.fighters[1]._thisRoundAttackDmgDealt, 0, '虚无 must block incoming attack red damage');
  assert.ok(r2Events.some(e => e.text?.includes('触发「虚无」')));
  assert.equal(st.fighters[0].traitState?.puniXuwu, 0, '虚无 should be consumed after blocking 1 attack');
  // 38054's hit effect (1254 clear turn effects) must still execute!
  assert.equal(st.fighters[0].effects.some(e => e.id === 47), false, '虚无 must NOT block attack hit effects (1254 still cleared turn effect)');
  // Sanity: Puni took 0 red dmg (and may have healed via 生命 at battlePhaseEnd)
  assert.ok(st.fighters[0].hp >= puniHpBefore);
});

test('5000 圣灵谱尼: 永恒（回合初 self.hp > foe.hp 触发魂印必先，凌驾常规先制 +3；hp <= foe.hp 不触发）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 100}});
  const fastFoe = dummyCfg(4126, {stats: {hp: 1000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600}});

  // Case A: Puni HP (1500) > Foe HP (1000) -> 永恒 triggers! Slow Puni 0-prio 31143 outspeeds fast foe +3 prio URANUS_PRIO3!
  let stA = createBattle({seed: 121, mode: 'experimental', fighters: [puni, fastFoe]}, data);
  const startA = stA.events.length;
  stA = stepBattle(stA, [31143, URANUS_PRIO3], data);
  const evA = stA.events.slice(startA);
  assert.equal(puniHasSoulAlwaysFirst(stA.fighters[0], stA.round), true, '永恒 must be active when self.hp > foe.hp');
  const firstUseA = evA.find(e => e.text?.includes('使用「'));
  assert.ok(firstUseA?.text?.includes('圣灵谱尼'), `永恒 must outspeed foe +3 prio, got: ${firstUseA?.text}`);

  // Case B: Puni HP (1000) === Foe HP (1000) -> 永恒 does NOT trigger; fast foe +3 prio moves first
  let stB = createBattle({seed: 122, mode: 'experimental', fighters: [puni, fastFoe]}, data);
  stB.fighters[0].hp = 1000;
  const startB = stB.events.length;
  stB = stepBattle(stB, [31143, URANUS_PRIO3], data);
  const evB = stB.events.slice(startB);
  assert.equal(puniHasSoulAlwaysFirst(stB.fighters[0], stB.round), false, '永恒 must NOT trigger when self.hp <= foe.hp');
  const firstUseB = evB.find(e => e.text?.includes('使用「'));
  assert.ok(firstUseB?.text?.includes('乌拉诺斯'), `without 永恒, foe +3 prio must move first, got: ${firstUseB?.text}`);
});

test('5000 圣灵谱尼: 能量 + 生命（战阶末先能量已损 50% 粉伤，再生命回 1/4 最大体力 + 随机最多 2 未满 PP 技各 +1 PP）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 400}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  let st = createBattle({seed: 131, mode: 'experimental', fighters: [puni, foe]}, data);

  // Set Puni HP to 400 (lost = 800 -> 能量 = floor(800 * 0.5) = 400 percent dmg BEFORE 生命 heals 300!)
  st.fighters[0].hp = 400;
  // Cast 25678 圣光吟诵 (slot 1, status move, 0 dmg, 0 heal) while slots 0, 2, 3 are depleted ->
  // after paying 1 PP on slot 1, slots 0, 1, 2, 3 are non-full, and 生命 restores +1 PP to exactly 2 distinct non-full slots!
  for (const idx of [0, 2, 3]) st.fighters[0].moves[idx].pp = 1;
  const ppBefore = st.fighters[0].moves.map(m => m.pp);

  const start = st.events.length;
  st = stepBattle(st, [25678, WAIT], data);
  const ev = st.events.slice(start);

  // Order check: 能量 event precedes 生命 event
  const idxEnergy = ev.findIndex(e => e.text?.includes('触发「能量」'));
  const idxLife = ev.findIndex(e => e.text?.includes('触发「生命」'));
  assert.ok(idxEnergy >= 0 && idxLife > idxEnergy, '能量 must resolve BEFORE 生命');

  // Exact damage & heal numbers (400 dmg from lost 800, NOT from post-heal lost 500!)
  assert.equal(3000 - st.fighters[1].hp, 400, '能量 must deal floor(800 * 0.5) = 400 percent dmg before 生命 heals');
  assert.equal(st.fighters[0].hp, 700, '生命 must heal floor(1200 / 4) = 300 (400 -> 700)');

  // Exactly 2 distinct non-full moves gained +1 PP (accounting for -1 PP cast cost on slot 1)
  let recoveredSlots = 0;
  for (let i = 0; i < st.fighters[0].moves.length; i++) {
    const base = i === 1 ? ppBefore[i] - 1 : ppBefore[i];
    const diff = st.fighters[0].moves[i].pp - base;
    if (i <= 3) {
      assert.ok(diff === 0 || diff === 1, `slot ${i} PP recovery must be 0 or 1, got ${diff}`);
      recoveredSlots += diff;
    } else {
      assert.equal(diff, 0, `full-PP slot ${i} must not change`);
    }
  }
  assert.equal(recoveredSlots, 2, '生命 must restore +1 PP to exactly 2 distinct non-full moves');
});

test('5000 圣灵谱尼: 轮回（对手出手回合致死锁 1 血，回合末无视封回血还原 HP/PP/能力快照；对手未出手回合不触发）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1000, atk: 200, def: 100, spAtk: 500, spDef: 100, spd: 100}});
  const heavyFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 1500, def: 400, spAtk: 1500, spDef: 400, spd: 500}});

  // Case A: Opponent attacks for lethal while Puni has healBlock (封回血) -> 轮回 survives at 1 HP & restores exact snapshots!
  let stA = createBattle({seed: 141, mode: 'experimental', fighters: [puni, heavyFoe]}, data);
  stA.fighters[0].hp = 720; // Round-start HP snapshot = 720
  stA.fighters[0].stages.spAtk = 2; // Post-selection stage snapshot = +2
  stA.fighters[0].moves[0].pp = 6;  // Post-selection PP snapshot for move 0 = 6
  // Apply forbidHeal / healBlock effect on Puni to verify 轮回 ignores heal block
  stA.fighters[0].effects.push({
    id: 9991, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: {op: 'forbidHeal'}, forbidHeal: true,
  });
  stA = stepBattle(stA, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(stA.fighters[0].traitState?.puniSamsaraUsed, true, '轮回 must mark puniSamsaraUsed = true');
  assert.equal(stA.fighters[0].hp, 720, '轮回 turn-end must reset HP to round-start snapshot (720), ignoring healBlock');
  assert.equal(stA.fighters[0].stages.spAtk, 2, '轮回 turn-end must restore stage snapshot');
  assert.equal(stA.fighters[0].moves[0].pp, 6, '轮回 turn-end must restore PP snapshot');

  // Case B: Opponent does NOT act with a skill (WAIT/item), and Puni takes lethal end-of-round/burn damage -> 轮回 does NOT trigger!
  let stB = createBattle({seed: 142, mode: 'experimental', fighters: [puni, heavyFoe]}, data);
  stB.fighters[0].hp = 50;
  // Force Burn status directly onto Puni (bypassing 圣洁 just to test non-foe-acted lethal)
  stB.fighters[0].statuses.push({id: 2, turns: 3}); // Burn deals 1/8 maxHp = 125 > 50 at turnEnd
  stB = stepBattle(stB, [WAIT, WAIT], data);
  assert.equal(stB.fighters[0].hp, 0, 'when foe did not use a skill, 轮回 must NOT trigger');
  assert.ok(!stB.fighters[0].traitState?.puniSamsaraUsed, 'puniSamsaraUsed must remain false');
});

test('5000 圣灵谱尼: 技能 1236 圣光吟诵（先吃 1/3 粉伤早于对手断回合）/ 1238 光荣之梦（非 222 翻倍 +2 vs 3414 纯混沌 +1）/ 1240 神灵救世光（未击败下次攻/属技附 1/3 粉伤）', () => {
  const puni = cleanCfg(5000, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 500}});

  // 1236 圣光吟诵: foe uses must-hit turn-clearing attack 38054 (嗜谎吻痕, SE 1254) -> foe eats 1/3 maxHp (1000) BEFORE its attack & turn-clear!
  const foeClear = cleanCfg(4808, {
    soul: {mode: 'off'},
    stats: {hp: 3000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100},
  });
  let st1236 = createBattle({seed: 151, mode: 'experimental', fighters: [puni, foeClear]}, data);
  // Give foeClear status immunity so 25678's Fatigue (936) does not prevent foeClear from attacking on Round 2
  grantStatusImmune(st1236.fighters[1], 4);
  st1236 = stepBattle(st1236, [25678, WAIT], data);
  assert.ok(st1236.fighters[0].effects.some(e => e.id === 1236 && e.spec?.op === 'puniFoeAtkPercent'));
  const foeHpBefore = st1236.fighters[1].hp;
  const r2Start = st1236.events.length;
  st1236 = stepBattle(st1236, [WAIT, 38054], data);
  const r2Ev = st1236.events.slice(r2Start);
  const idx1236 = r2Ev.findIndex(e => e.text?.includes('「圣光吟诵」触发') && e.text?.includes('1000'));
  const idxDmg = r2Ev.findIndex(e => e.text?.includes('圣灵谱尼 受到'));
  assert.ok(idx1236 >= 0 && (idxDmg < 0 || idx1236 < idxDmg), '1236 must trigger 1000 percent dmg BEFORE foe attack damage & turn clear');
  assert.ok(foeHpBefore - st1236.fighters[1].hp >= 1000, '1236 must deal floor(3000 / 3) = 1000 percent damage');

  // 1238 光荣之梦: vs non-222 (4995) -> all +2; vs 3414 (type 222 纯混沌) -> all +1
  const foeNonChaos = dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foeChaos3414 = cleanCfg(3414, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  assert.equal(monById.get(3414).Type, 222, '3414 must be pure Chaos type 222');
  let st1238a = createBattle({seed: 152, mode: 'experimental', fighters: [puni, foeNonChaos]}, data);
  st1238a = stepBattle(st1238a, [25679, WAIT], data);
  assert.equal(st1238a.fighters[0].stages.spAtk, 2, '1238 vs non-222 must double boost to +2');
  assert.equal(st1238a.fighters[0].stages.spd, 2);

  let st1238b = createBattle({seed: 153, mode: 'experimental', fighters: [puni, foeChaos3414]}, data);
  st1238b = stepBattle(st1238b, [25679, WAIT], data);
  assert.equal(st1238b.fighters[0].stages.spAtk, 1, '1238 vs 3414 (type 222) must boost only +1');
  assert.equal(st1238b.fighters[0].stages.spd, 1);

  // 1240 神灵救世光: fails to KO -> arms puni1240Charges=1 (NOT consumed on same turn!);
  // next turn using a STATUS move (25679) AND in a second test an ATTACK move (31140) deals floor(1200 / 3) = 400 percent dmg!
  const tankFoe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});
  let st1240s = createBattle({seed: 154, mode: 'experimental', fighters: [puni, tankFoe]}, data);
  st1240s = stepBattle(st1240s, [31143, WAIT], data);
  assert.equal(st1240s.fighters[0].traitState?.puni1240Charges, 1, '1240 must arm charge for NEXT skill (not self-consume)');
  const foeHpBeforeStatus = st1240s.fighters[1].hp;
  st1240s = stepBattle(st1240s, [25679, WAIT], data);
  assert.equal(foeHpBeforeStatus - st1240s.fighters[1].hp, 400, '1240 next status move must deal floor(1200 / 3) = 400 percent dmg');
  assert.equal(st1240s.fighters[0].traitState?.puni1240Charges, undefined, '1240 charge must be consumed');

  let st1240a = createBattle({seed: 155, mode: 'experimental', fighters: [puni, tankFoe]}, data);
  st1240a = stepBattle(st1240a, [31143, WAIT], data);
  assert.equal(st1240a.fighters[0].traitState?.puni1240Charges, 1);
  const r2AtkStart = st1240a.events.length;
  st1240a = stepBattle(st1240a, [31140, WAIT], data);
  assert.ok(
    st1240a.events.slice(r2AtkStart).some(e => e.text?.includes('「神灵救世光」后续生效') && e.text?.includes('400')),
    '1240 next attack move must deal 400 percent dmg',
  );
});

// ============================================================================
// 2. #3577 光之惩戒·英卡洛斯 (effectIcon:881)
// ============================================================================

test('3577 光之惩戒·英卡洛斯: 光之惩戒常驻形态（全技先+1、免弱、克制系数至少为 2 含 0 倍免疫与微弱，保留 4 倍）', () => {
  // Include learnable 10371 (type 12 光 -> 0x vs Grass 3613) and 10363 (type 11 战斗 -> 4x vs Mech-Dragon 1337)
  const gt = cleanCfg(3577, {
    moveIds: [31844, 10371, 10363, 31846, 31847],
    stats: {hp: 1200, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 100},
  });

  // 1) Priority +1: slow 3577 (spd 100) using 0-prio 31846 moves BEFORE fast foe (spd 500) using 0-prio DUMMY_HIGH_ATK
  const fastFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500}});
  let stP = createBattle({seed: 201, mode: 'experimental', fighters: [gt, fastFoe]}, data);
  const pStart = stP.events.length;
  stP = stepBattle(stP, [31846, DUMMY_HIGH_ATK], data);
  const firstUse = stP.events.slice(pStart).find(e => e.text?.includes('使用「'));
  assert.ok(firstUse?.text?.includes('英卡洛斯'), `常驻先制+1 must let slow 3577 outspeed fast foe, got: ${firstUse?.text}`);

  // 2) Permanent statDown immunity
  const foeDrop = cleanCfg(3613, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stImm = createBattle({seed: 202, mode: 'experimental', fighters: [gt, foeDrop]}, data);
  stImm = stepBattle(stImm, [WAIT, 37193], data);
  assert.equal(stImm.fighters[0].stages.atk, 0, '光之惩戒 must block statDown');
  assert.equal(stImm.fighters[0].stages.spd, 0);

  // 3) Type multiplier floor = 2:
  //    a) 0x immune: 10371 (Light 12) vs 3613 (Grass 1), raw eff === 0 -> lifted to ×2!
  assert.equal(effectiveness(12, 1, data), 0);
  const foeGrass = dummyCfg(3613, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st0x = createBattle({seed: 203, mode: 'experimental', fighters: [gt, foeGrass]}, data);
  st0x = stepBattle(st0x, [10371, WAIT], data);
  const hit0x = st0x.events.find(e => e.factor != null && e.damage != null);
  assert.equal(hit0x?.factor, 2, '0x immunity must be lifted to ×2 by 光之惩戒');
  assert.ok(hit0x.damage > 0, 'lifted 0x->2x hit must deal positive damage');

  //    b) 0.25x weak: 31846 (Light/Battle 59) vs 3613 (Grass 1), raw eff === 0.25 -> lifted to ×2!
  assert.equal(effectiveness(59, 1, data), 0.25);
  let stWeak = createBattle({seed: 204, mode: 'experimental', fighters: [gt, foeGrass]}, data);
  stWeak = stepBattle(stWeak, [31846, WAIT], data);
  const hitWeak = stWeak.events.find(e => e.factor != null && e.damage != null);
  assert.equal(hitWeak?.factor, 2, '0.25x weak matchup must be lifted to ×2');

  //    c) 4x super-effective: 10363 (Battle 11) vs 1337 (Mech/Dragon 39), raw eff === 4 -> preserved as ×4!
  assert.equal(effectiveness(11, 39, data), 4);
  const foe4x = dummyCfg(1337, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st4x = createBattle({seed: 205, mode: 'experimental', fighters: [gt, foe4x]}, data);
  st4x = stepBattle(st4x, [10363, WAIT], data);
  const hit4x = st4x.events.find(e => e.factor != null && e.damage != null);
  assert.equal(hit4x?.factor, 4, '4x super-effective matchup must be preserved (not lowered to 2)');
});

test('3577 光之惩戒·英卡洛斯: 红伤阈值三分支（>280 附 1/3 粉伤+封属 / <280 含 0 伤吸 1/3+必暴 / ===280 两侧不触发）', () => {
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: >280 -> deals floor(3000/3)=1000 percent dmg + blocks foe status move next round
  const strongGt = cleanCfg(3577, {stats: {hp: 1200, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 400}});
  let stHi = createBattle({seed: 211, mode: 'experimental', fighters: [strongGt, foe]}, data);
  stHi = stepBattle(stHi, [31846, WAIT], data);
  assert.ok(stHi.fighters[0]._thisRoundAttackDmgDealt > 280);
  assert.ok(stHi.events.some(e => e.text?.includes('攻击伤害高于 280') && e.text?.includes('1000')));
  assert.equal(stHi.fighters[0].traitState?.gtFoeStatusBlockRound, stHi.round + 1);
  // Next round: foe status move is blocked by 魂印封属! (Use 4554's 28441 or check negated + lastTurnSkillFailed)
  const r2Start = stHi.events.length;
  stHi = stepBattle(stHi, [WAIT, DUMMY_STATUS], data);
  assert.equal(stHi.lastTurnSkillFailed[1], true, 'gtFoeStatusBlockRound must mark foe status move failed');
  assert.ok(stHi.events.slice(r2Start).some(e => e.text?.includes('魂印封属生效')));

  // Case B: <280 (0 dmg via attackImmune!) -> drains 1000 HP + next round guaranteed crit
  let stLo = createBattle({seed: 212, mode: 'experimental', fighters: [strongGt, foe]}, data);
  stLo.fighters[0].hp = 400;
  grantAttackImmune(stLo.fighters[1], 1);
  stLo = stepBattle(stLo, [31846, WAIT], data);
  assert.equal(stLo.fighters[0]._thisRoundAttackDmgDealt, 0);
  assert.equal(stLo.fighters[0].hp, 1200, '0 dmg (<280) must drain 1000 HP and heal self to full');
  assert.equal(3000 - stLo.fighters[1].hp, 1000, '0 dmg (<280) must remove 1/3 maxHp (1000) from foe');
  assert.equal(guangtangHasNextCrit(stLo.fighters[0], {round: stLo.round + 1}), true);
  // Next round attack must crit!
  const r2CritStart = stLo.events.length;
  stLo = stepBattle(stLo, [31844, WAIT], data);
  assert.ok(stLo.events.slice(r2CritStart).some(e => e.crit === true), 'gtNextCritRound must force crit on next attack');

  // Case C: exact === 280 -> NEITHER branch triggers!
  const mockSelf = {name: '光之惩戒·英卡洛斯', hp: 1200, maxHp: 1200, traitState: {}};
  const mockFoe = {name: '测试靶', hp: 3000, maxHp: 3000};
  const fired = META_B10A_PRIMITIVES.guangtangAfterSkill.apply({}, {
    self: mockSelf,
    foe: mockFoe,
    target: mockFoe,
    move: {Category: 1},
    dealt: 280,
    state: {round: 1, boss: 0},
    approx: false,
  });
  assert.equal(fired, false, 'exact dealt === 280 must trigger neither branch');
  assert.equal(mockSelf.traitState.gtFoeStatusBlockRound, undefined);
  assert.equal(mockSelf.traitState.gtNextCritRound, undefined);
  assert.equal(mockFoe.hp, 3000);
});

test('3577 光之惩戒·英卡洛斯: 圣光祝福（战阶首次致死锁 1 血且同回合连续致死不死、战阶末解异常 + 下 3 次攻技 +150%，离场清零）', () => {
  const gt = cleanCfg(3577, {stats: {hp: 800, atk: 350, def: 100, spAtk: 200, spDef: 100, spd: 100}});
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  // Foe Soren 30995 deals heavy red dmg AND 720 fixed dmg in the SAME battle phase -> double lethal!
  const heavySoren = cleanCfg(3414, {
    soul: {mode: 'off'},
    stats: {hp: 4000, atk: 200, def: 400, spAtk: 1400, spDef: 400, spd: 500},
  });

  let st = createBattle({seed: 221, mode: 'experimental', teams: [[gt, ally], [heavySoren]]}, data);
  st.fighters[0].statuses.push({id: 1, turns: 3}); // Poison before lethal
  // Round 1: Soren uses 30995 (lethal red + 720 lethal fixed dmg in battle phase) -> 3577 survives BOTH at 1 HP!
  st = stepBattle(st, [WAIT, 30995], data);
  assert.equal(st.fighters[0].hp, 1, '圣光祝福 must lock 1 HP through consecutive lethal hits in the same battle phase');
  assert.equal(st.fighters[0].traitState?.gtBlessUsed, true);
  assert.equal(st.fighters[0].statuses.length, 0, '圣光祝福 battlePhaseEnd must clear all statuses');
  assert.equal(st.fighters[0].traitState?.gtBlessAtkHits, 3, '圣光祝福 battlePhaseEnd must grant 3 hits of +150% attack dmg');

  // Compare blessed attack damage (+150% -> ×2.5) vs unblessed control with identical seed/stats
  const ctrlGt = cleanCfg(3577, {stats: {hp: 800, atk: 350, def: 100, spAtk: 200, spDef: 100, spd: 500}});
  const calmFoe = dummyCfg(4995, {stats: {hp: 5000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stBoost = createBattle({seed: 222, mode: 'experimental', teams: [[ctrlGt, ally], [calmFoe]]}, data);
  let stPlain = createBattle({seed: 222, mode: 'experimental', teams: [[ctrlGt, ally], [calmFoe]]}, data);
  stBoost.fighters[0].traitState = {gtBlessAtkHits: 3};
  // Use non-variable-power attack 31846 (天河圣芒斩) to verify soul +150% outgoing amp (~2.5x)
  stBoost = stepBattle(stBoost, [31846, WAIT], data);
  stPlain = stepBattle(stPlain, [31846, WAIT], data);
  const ratio = stBoost.fighters[0]._thisRoundAttackDmgDealt / stPlain.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(ratio > 2.2 && ratio < 2.8, `圣光祝福 +150% must yield ~2.5x red dmg, got ratio ${ratio.toFixed(2)}`);
  assert.equal(stBoost.fighters[0].traitState?.gtBlessAtkHits, 2, 'using 1 attack must decrement gtBlessAtkHits 3 -> 2');

  // Leaving field clears gtBlessAtkHits!
  stBoost = stepBattle(stBoost, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(stBoost.teams[0][0].traitState?.gtBlessAtkHits, undefined, 'switching out must clear gtBlessAtkHits');
});

test('3577 光之惩戒·英卡洛斯: 技能 1255 光之惩戒（3 回合每回合用技 100% 失明[状态18非焚烬20]，当回合即触发，未触发附 1/3 粉伤）', () => {
  const gt = cleanCfg(3577, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: normal foe -> 26031 immediately inflicts Blind (engine ID 18, NOT Burn 20!) on cast turn
  let stA = createBattle({seed: 231, mode: 'experimental', fighters: [gt, foe]}, data);
  stA = stepBattle(stA, [26031, WAIT], data);
  assert.ok(stA.fighters[1].statuses.some(s => s.id === 18), '1255 must inflict Blind (engine status ID 18) on cast turn');
  assert.equal(stA.fighters[1].statuses.some(s => s.id === 20), false, '1255 must NOT inflict Burn/焚烬 (engine status ID 20)');

  // Case B: status-immune foe -> fails Blind -> immediately deals floor(3000/3) = 1000 percent dmg on cast turn AND next skill turn!
  let stB = createBattle({seed: 232, mode: 'experimental', fighters: [gt, foe]}, data);
  grantStatusImmune(stB.fighters[1], 4);
  stB = stepBattle(stB, [26031, WAIT], data);
  assert.equal(3000 - stB.fighters[1].hp, 1000, '1255 failed Blind on cast turn must deal 1/3 maxHp (1000) percent dmg');
  const r2StartB = stB.events.length;
  stB = stepBattle(stB, [26032, WAIT], data);
  assert.ok(
    stB.events.slice(r2StartB).some(e => e.text?.includes('「光之惩戒」异常未触发') && e.text?.includes('附加 1000 点百分比伤害')),
    '1255 failed Blind on round 2 skill must deal another 1000 percent dmg',
  );
});

test('3577 光之惩戒·英卡洛斯: 技能 1258 天河圣芒斩（红伤 > 280 获 1 次免控计数，<= 280 不获）', () => {
  const highGt = cleanCfg(3577, {stats: {hp: 1200, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const lowGt = cleanCfg(3577, {stats: {hp: 1200, atk: 80, def: 400, spAtk: 80, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 100}});

  let stHi = createBattle({seed: 241, mode: 'experimental', fighters: [highGt, foe]}, data);
  stHi = stepBattle(stHi, [31846, WAIT], data);
  assert.ok(stHi.fighters[0]._thisRoundAttackDmgDealt > 280);
  assert.ok(
    stHi.fighters[0].effects.some(e => e.id === 1258 && e.spec?.op === 'immuneStatusCharges' && e.spec?.left === 1),
    '1258 with dealt > 280 must grant 1-hit immuneStatusCharges',
  );

  let stLo = createBattle({seed: 242, mode: 'experimental', fighters: [lowGt, foe]}, data);
  stLo = stepBattle(stLo, [31846, WAIT], data);
  assert.ok(stLo.fighters[0]._thisRoundAttackDmgDealt <= 280);
  assert.equal(
    stLo.fighters[0].effects.some(e => e.id === 1258),
    false,
    '1258 with dealt <= 280 must NOT grant immuneStatus charge',
  );
});

// ============================================================================
// 3. #3986 启灵元神 (effectIcon:1246)
// ============================================================================

test('3986 启灵元神: 神照（首发与后台均在开局为己方首发附加启灵最大体力 30% 护盾）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 300}});
  const allyLead = dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}});
  const foe = dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}});

  // Case A: 3986 as lead -> gains floor(1000 * 0.3) = 300 shield at battle start
  const stLead = createBattle({seed: 301, mode: 'experimental', teams: [[ql, allyLead], [foe]]}, data);
  assert.equal(stLead.fighters[0].shield, 300, '神照 (lead) must grant 30% of Qiling maxHp (300) shield');

  // Case B: 3986 on bench -> allyLead gets floor(1000 * 0.3) = 300 shield at battle start!
  const stBench = createBattle({seed: 302, mode: 'experimental', teams: [[allyLead, ql], [foe]]}, data);
  assert.equal(stBench.fighters[0].monsterId, 4995);
  assert.equal(stBench.fighters[0].shield, 300, '神照 (bench) must grant 30% of Qiling maxHp (300) shield to lead ally');
});

test('3986 启灵元神: 神启（回合初 hp > maxHp/2 免控免弱 / hp < maxHp/2 获 30% 护盾不自叠 / hp === maxHp/2 两侧不触发）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200}});
  const foeFear = cleanCfg(4554, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // Case A: hp > maxHp/2 (600 > 500) -> immune to status & statDown
  let stHi = createBattle({seed: 311, mode: 'experimental', fighters: [ql, foeFear]}, data);
  stHi.fighters[0].hp = 600;
  stHi = stepBattle(stHi, [WAIT, 28441], data);
  assert.equal(stHi.fighters[0].statuses.length, 0, '神启 (>50% HP) must block Fear');

  // Case B: hp < maxHp/2 (400 < 500) -> NOT immune to Fear, gets 300 神启 shield (preserves 神照 300 -> 600, does NOT self-stack next turn!)
  let stLo = createBattle({seed: 312, mode: 'experimental', fighters: [ql, foeFear]}, data);
  stLo.fighters[0].hp = 400;
  stLo = stepBattle(stLo, [WAIT, WAIT], data);
  assert.equal(stLo.fighters[0].shield, 600, '神启 (<50% HP) grants 300 shield on top of 300 神照 shield');
  stLo = stepBattle(stLo, [WAIT, WAIT], data);
  assert.equal(stLo.fighters[0].shield, 600, '神启 shield must reset (not self-stack above 300+300)');
  stLo = stepBattle(stLo, [WAIT, 28441], data);
  assert.ok(stLo.fighters[0].statuses.some(s => s.id === 7), '神启 (<50% HP) must NOT grant status immunity');

  // Case C: hp === maxHp/2 (500 === 500) -> neither status immunity nor 神启 shield!
  let stEq = createBattle({seed: 313, mode: 'experimental', fighters: [ql, foeFear]}, data);
  stEq.fighters[0].hp = 500;
  stEq.fighters[0].shield = 0;
  stEq = stepBattle(stEq, [WAIT, 28441], data);
  assert.equal(stEq.fighters[0].shield, 0, '神启 (===50% HP) must NOT grant shield');
  assert.ok(stEq.fighters[0].statuses.some(s => s.id === 7), '神启 (===50% HP) must NOT grant status immunity');
});

test('3986 启灵元神: 神殇 6v6（放逐存活后台精灵受 alive-2 限制、禁主动切、死切不受限、启灵离场/阵亡立刻解除放逐）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 800, spDef: 400, spd: 500}});
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foes = [
    dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}}),
    dummyCfg(4126), dummyCfg(4995), dummyCfg(4126), dummyCfg(4995), dummyCfg(4126),
  ];

  let st = createBattle({seed: 321, mode: 'experimental', teams: [[ql, ally], foes]}, data);
  st = stepBattle(st, [WAIT, WAIT], data);

  const banishedSlots = st.qilingBanished?.[1] ?? [];
  assert.ok(banishedSlots.length >= 1 && banishedSlots.length <= 3, `6 alive foes must banish 1..3 bench slots, got ${banishedSlots.length}`);
  const bSlot = banishedSlots[0];
  assert.equal(qilingIsBanished(st, 1, bSlot), true);

  // Voluntary switch into banished slot must be rejected!
  assert.throws(
    () => stepBattle(st, [WAIT, {type: 'switch', slot: bSlot}], data),
    /放逐/,
    'voluntary switch into banished slot must throw',
  );

  // Death switch (forced) into banished slot IS allowed!
  st.fighters[1].hp = 10;
  st = stepBattle(st, [33889, WAIT], data);
  assert.equal(st.teams[1][0].hp, 0, 'foe0 should be KOed');
  // Re-ensure bSlot is still banished right before forced switch
  st.qilingBanished[1] = [bSlot];
  st = stepBattle(st, [WAIT, {type: 'switch', slot: bSlot}], data);
  assert.equal(st.active[1], bSlot, 'forced death switch must allow switching into banished slot');

  // Switching Qiling out immediately clears banish!
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.ok((st.qilingBanished?.[1]?.length ?? 0) >= 1, 'Qiling back on field should re-banish bench foes');
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st.qilingBanished?.[1]?.length ?? 0, 0, 'Qiling switching out must clear banish immediately');

  // Alive <= 2 cap check: with only 2 alive foes, cap = max(0, 2 - 2) = 0 -> 0 banished!
  let stCap = createBattle({seed: 322, mode: 'experimental', teams: [[ql], [foes[0], foes[1]]]}, data);
  stCap = stepBattle(stCap, [WAIT, WAIT], data);
  assert.equal(stCap.qilingBanished?.[1]?.length ?? 0, 0, 'aliveCount=2 must banish 0 (alive-2 = 0)');
});

test('3986 启灵元神: 神印 & 神谕 6v6（主动切入挂神印上限 3 下场保留且启灵阵亡仍有效，首战阶末结算 1/8、1/6、1/4 真伤；神谕保护后台低半血队友）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 300}});
  const allyA = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const allyB = dummyCfg(4126, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const foe0 = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe1 = dummyCfg(4126, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});

  // Put allyA as lead and ql on bench (killed later!) to test 神印 persistence even when Qiling is dead
  let st = createBattle({seed: 331, mode: 'experimental', teams: [[allyA, allyB, ql], [foe0, foe1]]}, data);

  // Switch 1 -> foe1 gets 1 layer 神印, takes floor(1200/8) = 150 trueDamage at battlePhaseEnd
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(qilingSacredMarkLayers(st.fighters[1]), 1);
  assert.equal(3000 - st.fighters[1].hp, 150, '1-layer 神印 must deal floor(1200 / 8) = 150 trueDamage');

  // Switch out to foe0, then KO Qiling on bench (normal death, not vanished), then switch foe1 back in!
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 0}], data);
  assert.equal(qilingSacredMarkLayers(st.teams[1][1]), 1, '神印 must be preserved on bench');
  st.teams[0][2].hp = 0; // Qiling died normally

  // Switch 2 (after Qiling dead!) -> foe1 gets 2nd layer, takes floor(1200/6) = 200 trueDamage!
  const hpBefore2 = st.teams[1][1].hp;
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(qilingSacredMarkLayers(st.fighters[1]), 2, '神印 must still stack after Qiling dies');
  assert.equal(hpBefore2 - st.fighters[1].hp, 200, '2-layer 神印 must deal floor(1200 / 6) = 200 trueDamage');

  // Switch 3 -> 3rd layer, takes floor(1200/4) = 300 trueDamage!
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 0}], data);
  const hpBefore3 = st.teams[1][1].hp;
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(qilingSacredMarkLayers(st.fighters[1]), 3, '神印 must reach 3 layers');
  assert.equal(hpBefore3 - st.fighters[1].hp, 300, '3-layer 神印 must deal floor(1200 / 4) = 300 trueDamage');

  // Switch 4 -> stays capped at 3 layers, takes 300 trueDamage!
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 0}], data);
  const hpBefore4 = st.teams[1][1].hp;
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(qilingSacredMarkLayers(st.fighters[1]), 3, '神印 must cap at 3 layers');
  assert.equal(hpBefore4 - st.fighters[1].hp, 300);

  // 神谕 bench HP protection: allyB hp < maxHp/2 (400 < 500) protected, hp >= maxHp/2 (500) NOT protected!
  st.teams[0][1].hp = 400;
  assert.equal(qilingIsBenchHpProtected(st, 0, st.teams[0][1]), true, '神谕 must protect bench ally with hp < maxHp/2 (even after Qiling dies)');
  st.teams[0][1].hp = 500;
  assert.equal(qilingIsBenchHpProtected(st, 0, st.teams[0][1]), false, '神谕 must NOT protect bench ally with hp >= maxHp/2');
});

test('3986 启灵元神: 技能 1500 涤罪（无盾 3-5 / 有盾 3-8 变威力连击）+ 1529 消强附 200 真伤 + 1536 神之宣告（有神印 +2 / 无神印 +1）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 450, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1500 without shield -> hit count strictly in 3..5 (total power 60..100); with shield -> reaches 6..8 (120..160)
  const unshieldedCounts = new Set();
  const shieldedCounts = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    let s0 = createBattle({seed, mode: 'experimental', fighters: [ql, foe]}, data);
    s0.fighters[0].shield = 0;
    s0 = stepBattle(s0, [33889, WAIT], data);
    const m0 = s0.events.find(e => e.text?.includes('连击'))?.text?.match(/连击 (\d+) 次/);
    if (m0) unshieldedCounts.add(Number(m0[1]));

    let s1 = createBattle({seed, mode: 'experimental', fighters: [ql, foe]}, data);
    s1.fighters[0].shield = 300;
    s1 = stepBattle(s1, [33889, WAIT], data);
    const m1 = s1.events.find(e => e.text?.includes('连击'))?.text?.match(/连击 (\d+) 次/);
    if (m1) shieldedCounts.add(Number(m1[1]));
  }
  assert.ok([...unshieldedCounts].every(k => k >= 3 && k <= 5), `unshielded 1500 must be 3..5, got ${[...unshieldedCounts]}`);
  assert.ok([...shieldedCounts].every(k => k >= 3 && k <= 8), `shielded 1500 must be 3..8, got ${[...shieldedCounts]}`);
  assert.ok([...shieldedCounts].some(k => k >= 6), `shielded 1500 must reach 6..8, got ${[...shieldedCounts]}`);

  // 1529 on 33889: clears foe statUp & deals 200 trueDamage
  let st1529 = createBattle({seed: 341, mode: 'experimental', fighters: [ql, foe]}, data);
  st1529.fighters[1].stages.atk = 2;
  st1529 = stepBattle(st1529, [33889, WAIT], data);
  assert.equal(st1529.fighters[1].stages.atk, 0, '1529 must clear foe statUp');
  assert.ok(st1529.events.some(e => e.text?.includes('消强成功') && e.text?.includes('200 点真实伤害')), '1529 must deal 200 trueDamage');

  // 1536 神之宣告 (27021): 0 神印 -> all +1; >=1 神印 -> all +2
  let st1536a = createBattle({seed: 342, mode: 'experimental', fighters: [ql, foe]}, data);
  st1536a = stepBattle(st1536a, [27021, WAIT], data);
  assert.equal(st1536a.fighters[0].stages.spAtk, 1, '1536 without 神印 must boost +1');

  let st1536b = createBattle({seed: 343, mode: 'experimental', fighters: [ql, foe]}, data);
  st1536b.fighters[1].traitState = {qilingSacredMarks: 2};
  st1536b = stepBattle(st1536b, [27021, WAIT], data);
  assert.equal(st1536b.fighters[0].stages.spAtk, 2, '1536 with 神印 must double boost to +2');
});

test('3986 启灵元神: 技能 1532 神游·浩渺星河（无神印必暴 / 有 n 层清 n 技 PP）+ 1533/1534 神游·众生归渺（0<红伤<350 附真伤、0 伤不触发；减被放逐/当前对手全 PP-1）', () => {
  const ql = cleanCfg(3986, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 260, spDef: 400, spd: 500}});
  const foe0 = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 700, spAtk: 200, spDef: 700, spd: 100}});
  const foe1 = dummyCfg(4126, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foe2 = dummyCfg(4995, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // 1532 (33893): 0 神印 -> guaranteed crit
  let st1532a = createBattle({seed: 351, mode: 'experimental', fighters: [ql, foe0]}, data);
  st1532a = stepBattle(st1532a, [33893, WAIT], data);
  assert.ok(st1532a.events.some(e => e.crit === true), '1532 with 0 神印 must guarantee crit');

  // 1532 (33893): 2 神印 -> clears PP of 2 foe moves to 0
  let st1532b = createBattle({seed: 352, mode: 'experimental', fighters: [ql, foe0]}, data);
  st1532b.fighters[1].traitState = {qilingSacredMarks: 2};
  st1532b = stepBattle(st1532b, [33893, WAIT], data);
  const zeroCount = st1532b.fighters[1].moves.filter(m => m.pp === 0).length;
  assert.equal(zeroCount, 2, '1532 with 2 神印 must zero PP on 2 foe moves');

  // 1533 (33894): 0 < dealt < 350 -> deals exact floor((350 - dealt) * 1.2) trueDamage
  let st1533 = createBattle({seed: 353, mode: 'experimental', fighters: [ql, foe0]}, data);
  st1533 = stepBattle(st1533, [33894, WAIT], data);
  const dealt1533 = st1533.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(dealt1533 > 0 && dealt1533 < 350, `expected 0 < dealt < 350, got ${dealt1533}`);
  const expectedTd = Math.floor((350 - dealt1533) * 1.2);
  assert.equal(4000 - st1533.fighters[1].hp, dealt1533 + expectedTd, '1533 must deal exact floor((350 - dealt) * 1.2) trueDamage');

  // 1533 (33894): blocked (dealt === 0) -> MUST NOT trigger!
  let st1533Zero = createBattle({seed: 354, mode: 'experimental', fighters: [ql, foe0]}, data);
  grantAttackImmune(st1533Zero.fighters[1], 1);
  st1533Zero = stepBattle(st1533Zero, [33894, WAIT], data);
  assert.equal(st1533Zero.fighters[0]._thisRoundAttackDmgDealt, 0);
  assert.equal(st1533Zero.fighters[1].hp, 4000, '1533 must NOT trigger when dealt === 0');

  // 1534 (33894): Case A with banished bench foe -> 1 banished foe loses 1 PP on all moves, active foe unaffected
  let st1534a = createBattle({seed: 355, mode: 'experimental', teams: [[ql], [foe0, foe1, foe2]]}, data);
  const actPpBefore = st1534a.teams[1][0].moves.map(m => m.pp);
  const bench1Before = st1534a.teams[1][1].moves.map(m => m.pp);
  const bench2Before = st1534a.teams[1][2].moves.map(m => m.pp);
  st1534a = stepBattle(st1534a, [33894, WAIT], data);
  assert.deepEqual(st1534a.teams[1][0].moves.map(m => m.pp), actPpBefore, '1534 with banished foes must NOT reduce active foe PP');
  const b1Dropped = st1534a.teams[1][1].moves.every((m, idx) => m.pp === bench1Before[idx] - 1);
  const b2Dropped = st1534a.teams[1][2].moves.every((m, idx) => m.pp === bench2Before[idx] - 1);
  assert.ok(b1Dropped !== b2Dropped, '1534 must reduce all move PPs by 1 on exactly 1 banished bench foe');

  // 1534 (33894): Case B no banished foes (1v1) -> active foe loses 1 PP on all moves
  let st1534b = createBattle({seed: 356, mode: 'experimental', fighters: [ql, foe0]}, data);
  const pp0Before = st1534b.fighters[1].moves.map(m => m.pp);
  st1534b = stepBattle(st1534b, [33894, WAIT], data);
  assert.deepEqual(
    st1534b.fighters[1].moves.map(m => m.pp),
    pp0Before.map(p => p - 1),
    '1534 with no banished foes must reduce active foe all move PPs by 1',
  );
});

// ============================================================================
// 4. #3739 玛洛迪斯 (effectIcon:1017 + 苍茫树海)
// ============================================================================

test('3739 玛洛迪斯: 携带 29211 登场展开苍茫树海（+21% 临时上限并回等量血、下场保留；面板 ≥1000 时 floor(tempMaxHp/210) ≥ 1）', () => {
  const full3739 = cfgFromRoster(3739); // default build HP >= 1000
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  let st = createBattle({seed: 401, mode: 'experimental', teams: [[full3739, ally], [foe]]}, data);
  const baseMax = st.fighters[0].maxHp;
  const expectedTemp = Math.floor(baseMax * 0.21);
  assert.ok(baseMax >= 1000, `default 3739 maxHp (${baseMax}) must be >= 1000`);
  assert.ok(expectedTemp >= 210 && Math.floor(expectedTemp / 210) >= 1);
  assert.equal(st.treeSea?.[0]?.active, true, '3739 with 29211 must create 苍茫树海 on entry');
  assert.equal(st.fighters[0].tempMaxHp, expectedTemp);
  assert.equal(st.fighters[0].hp, baseMax + expectedTemp, 'entry must also heal by tempMaxHp');

  // Switching out preserves 苍茫树海!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st.treeSea?.[0]?.active, true, '苍茫树海 must persist when 3739 switches to bench');

  // Without 29211 (4 legal regular moves + 1 fifth move) -> does NOT create 苍茫树海
  const noTree3739 = cleanCfg(3739, {moveIds: [32662, 26425, 32663, 32664, 32665]});
  const stNo = createBattle({seed: 402, mode: 'experimental', fighters: [noTree3739, foe]}, data);
  assert.ok(!stNo.treeSea?.[0]?.active, '3739 without 29211 must not create 苍茫树海');
});

test('3739 玛洛迪斯: 树海联动（真伤实时消回合消强、对手用攻技受威力值真伤[场下锁1血]+苍茫之森、回合末回 2 PP+灵魂指引、hp<=maxHp 消失移 2190 上限）', () => {
  const maluo = cleanCfg(3739, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200}}); // tempMaxHp = 210 (n = 1)
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // 1) On-field foe uses 150-power attack (DUMMY_HIGH_ATK) -> 3739 takes 150 trueDamage -> realtime clears foe turn effects & boosts!
  //    PLUS 苍茫之森 lowers foe spDef -2, spd -1! PLUS turn end restores +2 PP and fires 灵魂指引!
  let st = createBattle({seed: 411, mode: 'experimental', teams: [[maluo, ally], [foe]]}, data);
  assert.equal(st.fighters[0].tempMaxHp, 210);
  assert.equal(st.fighters[0].hp, 1210);
  grantDummyTurnEffect(st.fighters[1], 3);
  st.fighters[1].stages.atk = 2;
  st.fighters[0].moves[1].pp = 1; // maxPp 5 -> should recover +2 -> 3 at turnEnd

  const r1Start = st.events.length;
  // Use WAIT_HP (does not refill PP!) so we accurately verify treeSea turnEnd +2 PP recovery on slot 1 (1 -> 3)
  st = stepBattle(st, [WAIT_HP, DUMMY_HIGH_ATK], data);
  const r1Ev = st.events.slice(r1Start);
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), false, 'treeSea trueDmg must realtime clear foe turn effects');
  assert.equal(st.fighters[1].stages.atk, 0, 'treeSea trueDmg must realtime clear foe stat ups');
  assert.equal(st.fighters[1].stages.spDef, -2, '苍茫之森 must lower foe spDef -2');
  assert.equal(st.fighters[1].stages.spd, -1, '苍茫之森 must lower foe spd -1');
  assert.equal(st.fighters[0].moves[1].pp, 3, 'treeSea turnEnd must restore +2 PP while 3739 is on field');
  assert.ok(r1Ev.some(e => e.text?.includes('「灵魂指引」') && e.text?.includes('恢复')), '灵魂指引 must heal active ally');
  assert.ok(r1Ev.some(e => e.text?.includes('「灵魂指引」') && e.text?.includes('固定伤害')), '灵魂指引 must deal fixed dmg to foe');
  assert.ok(3000 - st.fighters[1].hp >= 100 && 3000 - st.fighters[1].hp <= 200);

  // 2) Bench 3739 with low HP (50): foe uses 150-power attack -> bench 3739 locks at 1 HP (cannot die from bench treeSea trueDmg)
  let stB = createBattle({seed: 412, mode: 'experimental', teams: [[maluo, ally], [foe]]}, data);
  stB = stepBattle(stB, [{type: 'switch', slot: 1}, WAIT], data);
  stB.teams[0][0].hp = 50; // below maxHp, will also cause treeSea disappearance after turnEnd!
  stB = stepBattle(stB, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(stB.teams[0][0].hp, 1, 'bench 3739 taking lethal treeSea power trueDmg must lock at 1 HP');
  // After turn end, hp (1) <= maxHp (1000) -> treeSea disappears & removes 2190 tempMaxHp!
  assert.equal(stB.treeSea?.[0], null, 'when 3739 hp <= maxHp after turnEnd, treeSea must disappear');
  assert.equal(stB.teams[0][0].tempMaxHp, 0, 'disappearing treeSea must remove 2190 tempMaxHp');
});

test('3739 玛洛迪斯: 魂印 >300 吸 300 固伤 / <300（含属性技 0 伤）下回合必暴 + 死亡 50% 重生（满血满 PP 消强消回合）/ 50% 未重生对手 3 回合封属', () => {
  const maluo = cleanCfg(3739, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 550, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 350, spAtk: 200, spDef: 350, spd: 100}});

  // Case A: >300 attack dmg -> drains 300 fixed dmg & heals 300
  let stHi = createBattle({seed: 421, mode: 'experimental', fighters: [maluo, foe]}, data);
  stHi.fighters[0].hp = 700; // below effMax
  stHi = stepBattle(stHi, [32665, WAIT], data);
  assert.ok(stHi.fighters[0]._thisRoundAttackDmgDealt > 300);
  assert.ok(stHi.events.some(e => e.text?.includes('伤害高于 300，吸取') && e.text?.includes('300 点体力')));

  // Case B: <300 via status move (26425, 0 dmg) -> sets maluoNextCritRound = round + 1 -> next attack crits!
  let stLo = createBattle({seed: 422, mode: 'experimental', fighters: [maluo, foe]}, data);
  stLo = stepBattle(stLo, [26425, WAIT], data);
  assert.equal(maluodisiHasNextCrit(stLo.fighters[0], {round: stLo.round + 1}), true, 'status move (0 < 300) must arm next-round crit');
  const r2Start = stLo.events.length;
  stLo = stepBattle(stLo, [32662, WAIT], data);
  assert.ok(stLo.events.slice(r2Start).some(e => e.crit === true), 'maluoNextCritRound must force crit');

  // Case C: Death 50% rebirth vs 50% no-rebirth (3-turn blockStatus)
  const fragileMaluo = cleanCfg(3739, {stats: {hp: 1000, atk: 200, def: 100, spAtk: 400, spDef: 100, spd: 100}});
  const killerFoe = dummyCfg(4995, {stats: {hp: 3000, atk: 1600, def: 400, spAtk: 1600, spDef: 400, spd: 500}});
  let rebornSt = null;
  let deadSt = null;
  for (let seed = 1; seed <= 40; seed++) {
    let s = createBattle({seed, mode: 'experimental', fighters: [fragileMaluo, killerFoe]}, data);
    s.fighters[0].hp = 100;
    s.fighters[0].moves[1].pp = 0;
    s.fighters[1].stages.atk = 3;
    grantDummyTurnEffect(s.fighters[1], 3);
    s = stepBattle(s, [WAIT, DUMMY_HIGH_ATK], data);
    if (s.fighters[0].hp > 0 && !rebornSt) rebornSt = s;
    if (s.fighters[0].hp === 0 && !deadSt) deadSt = s;
    if (rebornSt && deadSt) break;
  }
  assert.ok(rebornSt, '50% rebirth branch must be reachable');
  assert.ok(deadSt, '50% non-rebirth branch must be reachable');
  // Rebirth assertions: full HP (incl. tempMaxHp), full PP, foe statUps & turn effects cleared
  assert.equal(rebornSt.fighters[0].hp, effectiveMaxHpOf(rebornSt.fighters[0]), 'rebirth must restore full HP incl. tempMaxHp');
  assert.equal(rebornSt.fighters[0].moves[1].pp, rebornSt.fighters[0].moves[1].maxPp, 'rebirth must restore full PP');
  assert.equal(rebornSt.fighters[1].stages.atk, 0, 'rebirth must clear foe stat ups');
  assert.equal(rebornSt.fighters[1].effects.some(e => e.id === 47), false, 'rebirth must clear foe turn effects');
  // Non-rebirth assertions: foe has 1017 blockStatus (initially 3 turns, ticks 3->2 after round end)
  assert.ok(
    deadSt.fighters[1].effects.some(e => e.id === 1017 && e.spec?.op === 'blockStatus' && e.turns >= 2),
    'non-rebirth must apply 3-turn blockStatus (id 1017) on foe',
  );
});

test('3739 玛洛迪斯: 技能 1296 逆界灵光（受击触发自然庇佑回 200/300/400 HP）+ 2355 浩域森罗（消对手回合类效果令对手混乱 3 回合）', () => {
  const maluo = cleanCfg(3739, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 350, def: 400, spAtk: 350, spDef: 400, spd: 100}});

  // 1296 逆界灵光 (32662): when attacked, heals 200 / 300 / 400
  const healedSet = new Set();
  for (let seed = 1; seed <= 25; seed++) {
    let s = createBattle({seed, mode: 'experimental', fighters: [maluo, foe]}, data);
    s.fighters[0].hp = 500;
    s = stepBattle(s, [32662, DUMMY_LOW_ATK], data);
    const ev = s.events.find(e => e.text?.includes('触发「自然庇佑」'));
    assert.ok(ev, '1296 must trigger 自然庇佑 when hit by foe attack');
    const m = ev.text.match(/恢复 (\d+) 点体力/);
    assert.ok(m);
    const amt = Number(m[1]);
    assert.ok([200, 300, 400].includes(amt), `自然庇佑 heal must be 200/300/400, got ${amt}`);
    healedSet.add(amt);
  }
  assert.ok(healedSet.size >= 2, '自然庇佑 should sample across 200/300/400 tiers');

  // 2355 浩域森罗 (29211): clearing foe turn effect within 4 turns inflicts Confusion (ID 10, 3 turns)
  let st2355 = createBattle({seed: 432, mode: 'experimental', fighters: [maluo, foe]}, data);
  st2355 = stepBattle(st2355, [29211, WAIT], data);
  grantDummyTurnEffect(st2355.fighters[1], 3);
  // 32665 苍茫归元息 has SE 928 (clear foe turn effects)
  st2355 = stepBattle(st2355, [32665, WAIT], data);
  const conf = st2355.fighters[1].statuses.find(s => s.id === 10);
  assert.ok(conf, '2355 must inflict Confusion (ID 10) when foe turn effect is cleared');
  assert.ok(conf.turns >= 2, `3-turn Confusion should remain >=2 after round tick, got ${conf.turns}`);
});

test('3739 玛洛迪斯: 技能 1695 浩域森罗（非满血回 1/2 并附等量粉伤，满血转附自身最大体力 1/3 粉伤）', () => {
  // Remove 29211? No, 1695 IS on 29211! Use base maxHp = 1200 (tempMaxHp = 252, effMax = 1452)
  const maluo = cleanCfg(3739, {stats: {hp: 1200, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: Non-full HP (hp = 500 < effMax 1452) -> heals floor(1200/2) = 600 and deals 600 percent dmg!
  let stLow = createBattle({seed: 441, mode: 'experimental', fighters: [maluo, foe]}, data);
  stLow.fighters[0].hp = 500;
  stLow = stepBattle(stLow, [29211, WAIT], data);
  assert.ok(
    stLow.events.some(e => e.text?.includes('「浩域森罗」生效（未满体力）') && e.text?.includes('恢复 600 点体力') && e.text?.includes('附加 600 点百分比伤害')),
    '1695 non-full HP must heal 1/2 maxHp (600) and deal 600 percent damage',
  );

  // Case B: Full HP (hp === effMax 1452) -> deals floor(1200/3) = 400 percent dmg!
  let stFull = createBattle({seed: 442, mode: 'experimental', fighters: [maluo, foe]}, data);
  assert.equal(stFull.fighters[0].hp, effectiveMaxHpOf(stFull.fighters[0]));
  stFull = stepBattle(stFull, [29211, WAIT], data);
  assert.ok(
    stFull.events.some(e => e.text?.includes('「浩域森罗」生效（满体力）') && e.text?.includes('附加 400 点百分比伤害')),
    '1695 full HP must deal 1/3 maxHp (400) percent damage',
  );
});

// ============================================================================
// 5. #4808 讳迹·米修莉 (effectIcon:1999)
// ============================================================================

test('4808 讳迹·米修莉: 登场递减（首回合攻技先+3/吸 50%/消回合成功流血；每回合末衰减并回 240 HP 最多 3 次；第 4 回合先+0 吸 20% 不消回合不回血；重上重置）', () => {
  const mx = cleanCfg(4808, {stats: {hp: 1000, atk: 250, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 500}});

  let st = createBattle({seed: 501, mode: 'experimental', teams: [[mx, ally], [foe]]}, data);
  st.fighters[0].hp = 500; // missing HP to verify 240 heal & drain
  grantDummyTurnEffect(st.fighters[1], 4);

  // Round 1 (decay=0): slow 4808 0-prio 38055 (no built-in turn clear) gets +3 prio -> outspeeds fast foe 0-prio DUMMY_HIGH_ATK!
  // Drains 50% of 4000 (2000), soul clears foe turn effect -> inflicts Bleed (status 4), turnEnd heals +240 & decay 0->1
  const r1Start = st.events.length;
  st = stepBattle(st, [38055, DUMMY_HIGH_ATK], data);
  const r1Ev = st.events.slice(r1Start);
  assert.ok(r1Ev.find(e => e.text?.includes('使用「'))?.text?.includes('米修莉'), 'Round 1 attack +3 prio must outspeed fast foe');
  assert.ok(r1Ev.some(e => e.text?.includes('魂印吸取') && e.text?.includes('50%')), 'Round 1 must drain 50%');
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), false, 'Round 1 (decay<3) must clear foe turn effect');
  assert.ok(st.fighters[1].statuses.some(s => s.id === 4), 'turn clear success must inflict Bleed (status ID 4)');
  assert.equal(st.fighters[0].traitState?.mxDecayCount, 1);

  // Advance Rounds 2 and 3 to reach decay=3
  st = stepBattle(st, [WAIT, WAIT], data); // decay 1->2
  assert.equal(st.fighters[0].traitState?.mxDecayCount, 2);
  st = stepBattle(st, [WAIT, WAIT], data); // decay 2->3
  assert.equal(st.fighters[0].traitState?.mxDecayCount, 3);

  // Round 4 (decay===3): attack prio bonus is 0 (fast foe 0-prio DUMMY_HIGH_ATK moves first!), drain is 20%, NO turn clear, NO 240 heal!
  st.fighters[0].hp = 600;
  st.fighters[1].hp = 4000;
  st.fighters[1].statuses = [];
  grantDummyTurnEffect(st.fighters[1], 3);
  const r4Start = st.events.length;
  st = stepBattle(st, [38055, DUMMY_HIGH_ATK], data);
  const r4Ev = st.events.slice(r4Start);
  assert.ok(r4Ev.find(e => e.text?.includes('使用「'))?.text?.includes('玄武'), 'Round 4 (decay=3) prio bonus is 0 -> fast foe moves first');
  assert.ok(r4Ev.some(e => e.text?.includes('魂印吸取') && e.text?.includes('20%')), 'Round 4 must drain 20%');
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), true, 'Round 4 (decay=3) must NOT clear foe turn effect');
  assert.equal(r4Ev.some(e => e.text?.includes('回合结束衰减')), false, 'Round 4 (decay=3) must NOT heal 240 or decay further');

  // Switch out and back in -> mxDecayCount resets to 0!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  st = stepBattle(st, [{type: 'switch', slot: 0}, WAIT], data);
  assert.equal(st.fighters[0].traitState?.mxDecayCount, 1, 're-entry resets mxDecayCount to 0 (then 1 after turnEnd)');
});

test('4808 讳迹·米修莉: 回合初血量比较（self < foe 属技先+1 且回 1+对手属技数 PP；self > foe 攻技先+1 且增伤 +20%*(1+对手攻技数含第五)）', () => {
  // Foe 4126 URANUS_MOVES = [10006(atk), 13167(atk), 20196(status), 34594(atk), 34599(fifth atk)] -> 4 atk moves, 1 status move!
  // Let's also make a 2-status-move foe for Case A: 3577 has [31844(atk), 26031(status), 26032(status), 31846(atk), 31847(atk)] -> 2 status, 3 atk!
  const mx = cleanCfg(4808, {stats: {hp: 1500, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const foe3577 = cleanCfg(3577, {
    soul: {mode: 'off'},
    stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });

  // Case A: self.hp (1000) < foe.hp (2000) -> 4808 status move (29127) gets +1 prio (outspeeds fast foe's 0-prio 31846) & recovers 1+2=3 PP!
  let stLo = createBattle({seed: 511, mode: 'experimental', fighters: [mx, foe3577]}, data);
  stLo.fighters[0].hp = 1000;
  stLo.fighters[0].moves[0].pp = 1; // maxPp 20 -> 1 + 3 = 4
  const startLo = stLo.events.length;
  stLo = stepBattle(stLo, [29127, 31846], data);
  const evLo = stLo.events.slice(startLo);
  assert.ok(evLo.find(e => e.text?.includes('使用「'))?.text?.includes('米修莉'), 'self.hp < foe.hp must give status move +1 prio');
  assert.equal(stLo.fighters[0].moves[0].pp, 4, 'self.hp < foe.hp must restore 1 + 2(foe status moves) = 3 PP');

  // Case B: self.hp (1500) > foe.hp (1000) vs 4126 (4 attack moves incl. fifth!) -> +20% * (1 + 4) = +100% attack dmg (2x) vs equal HP control!
  const foe4126 = dummyCfg(4126, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  let stHi = createBattle({seed: 512, mode: 'experimental', fighters: [mx, foe4126]}, data);
  let stEq = createBattle({seed: 512, mode: 'experimental', fighters: [mx, foe4126]}, data);
  stHi.fighters[0].hp = 1500;
  stHi.fighters[1].hp = 1000; // self > foe
  stEq.fighters[0].hp = 1500;
  stEq.fighters[1].hp = 1500; // self === foe (no bonus)
  // Set decay=3 so attack prio is purely from high-HP +1; use 38055 (no move-first amp) vs 0-prio URANUS_HIGH_ATK!
  stHi.fighters[0].traitState.mxDecayCount = 3;
  stEq.fighters[0].traitState.mxDecayCount = 3;
  const startHi = stHi.events.length;
  stHi = stepBattle(stHi, [38055, URANUS_HIGH_ATK], data);
  stEq = stepBattle(stEq, [38055, URANUS_HIGH_ATK], data);
  assert.ok(stHi.events.slice(startHi).find(e => e.text?.includes('使用「'))?.text?.includes('米修莉'), 'self.hp > foe.hp must give attack +1 prio');
  // For clean damage comparison without 2328 move-last power +60% difference, compare both using 38053 (always moves first vs WAIT)!
  let stHiDmg = createBattle({seed: 513, mode: 'experimental', fighters: [mx, foe4126]}, data);
  let stEqDmg = createBattle({seed: 513, mode: 'experimental', fighters: [mx, foe4126]}, data);
  stHiDmg.fighters[0].hp = 1500; stHiDmg.fighters[1].hp = 1000;
  stEqDmg.fighters[0].hp = 1500; stEqDmg.fighters[1].hp = 1500;
  stHiDmg = stepBattle(stHiDmg, [38053, WAIT], data);
  stEqDmg = stepBattle(stEqDmg, [38053, WAIT], data);
  const ratio = stHiDmg.fighters[0]._thisRoundAttackDmgDealt / stEqDmg.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(ratio > 1.8 && ratio < 2.2, `4 foe atk moves (incl. fifth) must give +100% dmg (~2.0x), got ratio ${ratio.toFixed(2)}`);
});

test('4808 讳迹·米修莉: 未击败判定（流血附入魅不可免控 / 否则下回合全技必中）+ 入魅转化 13749 摸摸（扣原技 1 PP、自回 88-331 血并清入魅）', () => {
  const mx = cleanCfg(4808, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // Case A: foe NOT bleeding -> unbeatenEnd grants mxMustHitRound = round + 1
  let stA = createBattle({seed: 521, mode: 'experimental', fighters: [mx, foe]}, data);
  stA = stepBattle(stA, [WAIT, WAIT], data);
  assert.equal(mixiuliHasCharm(stA.fighters[1]), false);
  assert.equal(mixiuliHasMustHit(stA.fighters[0], {round: stA.round + 1}), true, 'non-bleeding foe unbeatenEnd must arm must-hit next round');

  // Case B: foe IS bleeding AND has status immunity -> unbeatenEnd STILL applies 入魅 (unblockable spirit mark)!
  let stB = createBattle({seed: 522, mode: 'experimental', fighters: [mx, foe]}, data);
  stB.fighters[1].statuses.push({id: 4, turns: 3}); // Bleed
  grantStatusImmune(stB.fighters[1], 4);
  stB = stepBattle(stB, [WAIT, WAIT], data);
  assert.equal(mixiuliHasCharm(stB.fighters[1]), true, '入魅 mark must bypass status immunity when foe is bleeding');

  // Next round: charmed foe attempts DUMMY_HIGH_ATK while 4808 is on field ->
  // original move loses 1 PP, converts into 13749 摸摸, heals foe 88..331 HP, deals 0 to 4808, clears 入魅!
  stB.fighters[1].hp = 2000;
  stB.fighters[1].statuses = []; // clear Bleed so DoT doesn't shift HP
  const origPpBefore = stB.fighters[1].moves.find(m => m.id === DUMMY_HIGH_ATK).pp;
  const mxHpBefore = stB.fighters[0].hp;
  const r2Start = stB.events.length;
  stB = stepBattle(stB, [WAIT, DUMMY_HIGH_ATK], data);
  const r2Ev = stB.events.slice(r2Start);
  assert.equal(stB.fighters[1].moves.find(m => m.id === DUMMY_HIGH_ATK).pp, origPpBefore - 1, 'charmed move must still deduct 1 PP from original skill');
  assert.ok(r2Ev.some(e => e.text?.includes('使用「摸摸」')), 'charmed move must convert to 13749 摸摸');
  assert.equal(stB.fighters[0].hp >= mxHpBefore, true, '摸摸 must not damage 4808');
  const healed = stB.fighters[1].hp - 2000;
  assert.ok(healed >= 88 && healed <= 331, `摸摸 must heal foe itself by 88..331 HP, got ${healed}`);
  assert.equal(mixiuliHasCharm(stB.fighters[1]), false, '入魅 must be cleared after converting');
});

test('4808 讳迹·米修莉: 技能 817 不语子猫（受击下回合对手受红伤翻倍）+ 1011 步夜之靴（免疫非消回合攻技并直接扣对手等量血；遇消回合攻技当回合直接失效）', () => {
  const mx = cleanCfg(4808, {stats: {hp: 1500, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 100}});

  // 817 不语子猫 (29127): foe attacks 4808 -> next round foe takes 2x red damage vs control!
  let st817 = createBattle({seed: 531, mode: 'experimental', fighters: [mx, foe]}, data);
  let stCtrl = createBattle({seed: 531, mode: 'experimental', fighters: [mx, foe]}, data);
  st817 = stepBattle(st817, [29127, DUMMY_LOW_ATK], data);
  stCtrl = stepBattle(stCtrl, [WAIT, DUMMY_LOW_ATK], data);
  assert.equal(st817.fighters[1].traitState?.mxRecvDoubleRound, st817.round + 1);
  // Equalize HP & stages for exact damage comparison on Round 2
  st817.fighters[0].hp = 1500; st817.fighters[1].hp = 3500;
  stCtrl.fighters[0].hp = 1500; stCtrl.fighters[1].hp = 3500;
  st817.fighters[0].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  stCtrl.fighters[0].stages = {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  st817 = stepBattle(st817, [38053, WAIT], data);
  stCtrl = stepBattle(stCtrl, [38053, WAIT], data);
  const ratio = st817.fighters[0]._thisRoundAttackDmgDealt / stCtrl.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(ratio > 1.85 && ratio < 2.15, `817 must double foe incoming red dmg (~2x), got ${ratio.toFixed(2)}`);

  // 1011 步夜之靴 (29128) Case A: non-turn-clearing attack (DUMMY_HIGH_ATK) -> 0 dmg to 4808 AND direct equal HP loss on foe!
  let st1011a = createBattle({seed: 532, mode: 'experimental', fighters: [mx, foe]}, data);
  st1011a = stepBattle(st1011a, [29128, DUMMY_HIGH_ATK], data);
  assert.equal(st1011a.fighters[1]._thisRoundAttackDmgDealt, 0, '1011 must immune non-turn-clearing attack red dmg');
  assert.ok(st1011a.fighters[1].hp < 4000, '1011 must directly deduct equal HP from attacker');
  assert.ok(st1011a.events.some(e => e.text?.includes('触发「步夜之靴」') && e.text?.includes('直接扣除')));

  // 1011 步夜之靴 (29128) Case B: cast 29128 on Round 1 (so 1011 is active!), then Round 2 foe uses must-hit turn-clearing attack 38054 (SE 1254) -> 1011 invalidated immediately!
  const foeClear = cleanCfg(4808, {
    soul: {mode: 'off'},
    stats: {hp: 4000, atk: 550, def: 400, spAtk: 200, spDef: 400, spd: 100},
  });
  let st1011b = createBattle({seed: 533, mode: 'experimental', fighters: [mx, foeClear]}, data);
  st1011b = stepBattle(st1011b, [29128, WAIT], data);
  const foeHpR2 = st1011b.fighters[1].hp;
  const r2Start1011 = st1011b.events.length;
  st1011b = stepBattle(st1011b, [WAIT, 38054], data);
  assert.ok(st1011b.fighters[1]._thisRoundAttackDmgDealt > 0, 'turn-clearing attack must invalidate 1011 immediately and deal red dmg');
  assert.equal(st1011b.fighters[1].hp, foeHpR2, 'invalidated 1011 must NOT reflect damage to attacker');
  assert.equal(st1011b.fighters[0].effects.some(e => e.id === 1011), false, '1011 must be cleared before BLOCK by 1254');
  assert.ok(st1011b.events.slice(r2Start1011).some(e => e.text?.includes('回合类效果被消除')));
});

test('4808 讳迹·米修莉: 技能 978+2328 不昼狂欢曲（后手吸强反转先于算伤 + 威力 +60%）+ 2326（击败为对方下只附加入魅）', () => {
  const mxSlow = cleanCfg(4808, {stats: {hp: 1500, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const mxFast = cleanCfg(4808, {stats: {hp: 1500, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  const foeBoosted = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 300}});

  // Set decay=3 and equal HP so speed solely decides turn order!
  let stLast = createBattle({seed: 541, mode: 'experimental', fighters: [mxSlow, foeBoosted]}, data);
  let stFirst = createBattle({seed: 541, mode: 'experimental', fighters: [mxFast, foeBoosted]}, data);
  for (const s of [stLast, stFirst]) {
    s.fighters[0].traitState.mxDecayCount = 3;
    s.fighters[1].hp = 1500;
    s.fighters[1].stages.def = 2;
    s.fighters[1].stages.atk = 2;
  }
  // Use 0-prio DUMMY_HIGH_ATK (11145) so speed solely decides who moves first vs last!
  stLast = stepBattle(stLast, [38055, DUMMY_HIGH_ATK], data);
  stFirst = stepBattle(stFirst, [38055, DUMMY_HIGH_ATK], data);
  assert.equal(stLast.fighters[0].stages.atk, 2, '978 must steal foe +2 atk');
  assert.equal(stLast.fighters[1].stages.def, -2, '978 must reverse foe +2 def to -2');
  assert.ok(
    stLast.fighters[0]._thisRoundAttackDmgDealt > stFirst.fighters[0]._thisRoundAttackDmgDealt * 2.5,
    'moving last (978 pre-damage steal/reverse + 2328 +60% power) must deal vastly more red damage than moving first',
  );

  // 2326: KOing foe0 queues charm for foe1 on next switch-in!
  const foeA = dummyCfg(4995, {stats: {hp: 50, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100}});
  const foeB = dummyCfg(4126, {stats: {hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let stKo = createBattle({seed: 542, mode: 'experimental', teams: [[mxFast], [foeA, foeB]]}, data);
  stKo = stepBattle(stKo, [38055, WAIT], data);
  assert.equal(stKo.teams[1][0].hp, 0);
  assert.equal(stKo.pendingNextEntryCharm?.[1], true, '2326 KO must arm pendingNextEntryCharm for opponent side');
  stKo = stepBattle(stKo, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(mixiuliHasCharm(stKo.fighters[1]), true, 'foe next switch-in must receive 入魅 from 2326');
});

// ============================================================================
// 6. #4125 洪荒·列奥尼达进阶 (effectIcon:2051)
// ============================================================================

test('4125 洪荒·列奥尼达: 同类型先+1 增伤 50% vs 不同类型回 1/3 血附等量粉伤；首次获旧日之晷（上限 5 下场保留）；有记录随机非限制异常/未触发吸 1/3', () => {
  const leo = cleanCfg(4125, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  const ally = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500}});

  // Round 1 (no prior move record): uses attack 38248 -> gains 1 layer 旧日之晷 (preserved on switch!)
  let st = createBattle({seed: 601, mode: 'experimental', teams: [[leo, ally], [foe]]}, data);
  st = stepBattle(st, [38248, WAIT], data);
  assert.equal(leonidaSundialLayers(st.fighters[0]), 1, 'first move without record must grant 1 旧日之晷');
  // Note: 38248 has 2400 (clears record when not KO), so test 38249 (no 2400) for same/different category chaining!
  let stChain = createBattle({seed: 602, mode: 'experimental', teams: [[leo, ally], [foe]]}, data);
  stChain = stepBattle(stChain, [38249, WAIT], data); // Cat 1 -> leoLastMoveCat = 1, sundial = 1
  assert.equal(leonidaSundialLayers(stChain.fighters[0]), 1);
  assert.equal(stChain.fighters[0].traitState?.leoLastMoveCat, 1);

  // Round 2: Same category (Cat 1: 0-prio 38248 [no turn-clear] vs fast foe 0-prio DUMMY_HIGH_ATK!) ->
  // +1 prio outspeeds fast foe, +50% dmg, AND attempts random non-restricted status (foe has 191 status immune -> drains 1/3)!
  grantStatusImmune(stChain.fighters[1], 4);
  stChain.fighters[0].hp = 700;
  const r2Start = stChain.events.length;
  // Use 38247 (+3 prio? No, check prio with 38249 first, and check failed random status with 38248? Wait: 38248 has 2400!)
  // Better: test same-cat +1 prio with 38249 vs fast 0-prio DUMMY_HIGH_ATK, AND test failed random status vs 5000 Puni (soul status-immune, uncancellable by 797)!
  stChain.fighters[0].traitState.leo2396Stacks = 0;
  stChain = stepBattle(stChain, [38249, DUMMY_HIGH_ATK], data);
  const r2Ev = stChain.events.slice(r2Start);
  assert.ok(r2Ev.find(e => e.text?.includes('使用「'))?.text?.includes('列奥尼达'), 'same-category +1 prio must outspeed fast foe');

  // Verify failed random status drains 1/3 maxHp against soul-status-immune 5000 Puni!
  const puniImm = cleanCfg(5000, {stats: {hp: 3000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});
  let stDrain = createBattle({seed: 603, mode: 'experimental', fighters: [leo, puniImm]}, data);
  stDrain = stepBattle(stDrain, [38249, WAIT], data); // sets leoLastMoveCat = 1
  stDrain.fighters[0].hp = 500;
  const dStart = stDrain.events.length;
  stDrain = stepBattle(stDrain, [38249, WAIT], data);
  assert.ok(
    stDrain.events.slice(dStart).some(e => e.text?.includes('随机异常未触发，吸取') && e.text?.includes('1/3')),
    'failed random status must drain 1/3 foe maxHp',
  );

  // Round 3: Different category (Cat 4: 27344 初始之源 [no instant heal] after Cat 1) -> heals 1/3 self maxHp (400) & deals equal percent dmg!
  stChain.fighters[0].hp = 600;
  const r3Start = stChain.events.length;
  stChain = stepBattle(stChain, [27344, WAIT], data);
  const r3Ev = stChain.events.slice(r3Start);
  assert.ok(
    r3Ev.some(e => e.text?.includes('使用不同类型技能，恢复 400 点体力') && e.text?.includes('400 点百分比伤害')),
    'different-category move must heal 1/3 maxHp (400) and deal equal percent damage',
  );

  // Switch out and back in -> leoSundial preserved!
  stChain = stepBattle(stChain, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(leonidaSundialLayers(stChain.teams[0][0]), 1, '旧日之晷 must be preserved on bench');
});

test('4125 洪荒·列奥尼达: 旧日之晷（实时无效对手 1PP 或同类型技能；>=1 层且已损 PP >= max(1, 12-deaths) 回满血满 PP 且无效次数 +1；0 层不触发）', () => {
  const leo = cleanCfg(4125, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const deadAlly1 = dummyCfg(4995);
  const deadAlly2 = dummyCfg(4126);
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500}});

  // Case A: 0 layers of 旧日之晷 with 15 lost PP -> MUST NOT trigger full heal / PP refill!
  // Use WAIT_HP on 4125 (avoid WAIT which is a PP potion!) and check slot 0 PP stays 5
  let st0 = createBattle({seed: 611, mode: 'experimental', fighters: [leo, foe]}, data);
  st0.fighters[0].hp = 400;
  st0.fighters[0].moves[0].pp = 5; // maxPp 20 -> lost 15 PP
  st0 = stepBattle(st0, [WAIT_HP, WAIT], data);
  assert.equal(st0.fighters[0].hp, 650, '0 layers 旧日之晷 must NOT trigger full HP heal (only 250 from hp item)');
  assert.equal(st0.fighters[0].moves[0].pp, 5, '0 layers 旧日之晷 must NOT trigger PP refill');

  // Case B: 1 layer + 2 dead pets (threshold = max(1, 12-2) = 10) + lost 10 PP -> heals to full, refills all PP, bonusNulls +1 (total cap 2)!
  let st1 = createBattle({seed: 612, mode: 'experimental', teams: [[leo, deadAlly1, deadAlly2], [foe]]}, data);
  st1.teams[0][1].hp = 0;
  st1.teams[0][2].hp = 0;
  st1.fighters[0].traitState.leoSundial = 1;
  st1.fighters[0].hp = 350;
  st1.fighters[0].moves[0].pp = 10; // maxPp 20 -> lost exactly 10 PP === threshold
  st1 = stepBattle(st1, [WAIT, WAIT], data);
  assert.equal(st1.fighters[0].hp, 1200, '旧日之晷 >=1 layer at threshold must heal to full HP');
  assert.equal(st1.fighters[0].moves[0].pp, 20, '旧日之晷 >=1 layer at threshold must refill all PP');
  assert.equal(st1.fighters[0].traitState?.leoSundialBonusNulls, 1, 'bonus nullify count must increment by 1');

  // Case C: Real-time nullify of 1PP or same-category moves, NOT different category!
  // Foe has DUMMY_LOW_ATK (Cat 1) at pp=1; casting DUMMY_HIGH_ATK (Cat 1, same category!) is nullified (1/2)!
  // Casting DUMMY_LOW_ATK? Wait: casting DUMMY_STATUS (Cat 4, different category!) is NOT nullified!
  st1.fighters[1].moves.find(m => m.id === DUMMY_LOW_ATK).pp = 1;
  const leoHp0 = st1.fighters[0].hp;
  const rNullStart = st1.events.length;
  st1 = stepBattle(st1, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st1.fighters[0].hp, leoHp0, 'same-category attack matching a 1-PP slot must be nullified');
  assert.ok(st1.events.slice(rNullStart).some(e => e.text?.includes('触发「旧日之晷」，无效')));
  assert.equal(st1.fighters[0].traitState?.leoSundialNullUsed, 1);

  // Different category (Cat 4 DUMMY_STATUS -> spAtk +1) is NOT nullified -> foe spAtk boosts +1
  st1 = stepBattle(st1, [WAIT, DUMMY_STATUS], data);
  assert.equal(st1.fighters[1].stages.spAtk, 1, 'different category move must NOT be nullified');
});

test('4125 洪荒·列奥尼达: 宙变之殢（上限 5 下场清零；异常回合不减；前 k 回合非真伤减半；回合初有/无异常分支；未获日晷战阶末衰弱/3 层宙变之殢）', () => {
  const leo = cleanCfg(4125, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  const foe0 = dummyCfg(4995, {stats: {hp: 3000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 500}});
  const foe1 = dummyCfg(4126, {stats: {hp: 3000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 500}});

  // Case A: Round start WITH status on field -> 4125 gets 1/3 shield (400), foe gets +1 宙变之殢;
  //         foe status duration does NOT decrement while 宙变之殢 >= 1;
  //         foe red damage is halved during first k rounds; switching foe out clears 宙变之殢!
  let stZb = createBattle({seed: 621, mode: 'experimental', teams: [[leo], [foe0, foe1]]}, data);
  let stPlain = createBattle({seed: 621, mode: 'experimental', teams: [[leo], [foe0, foe1]]}, data);
  stZb.fighters[1].statuses.push({id: 1, turns: 3}); // Poison 3 turns
  stZb.fighters[0].traitState.leoGainedSundialThisEntry = true; // isolate turnStart 宙变之殢
  stPlain.fighters[0].traitState.leoGainedSundialThisEntry = true;
  stZb = stepBattle(stZb, [WAIT, DUMMY_HIGH_ATK], data);
  stPlain = stepBattle(stPlain, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(leonidaZhoubianLayers(stZb.fighters[1]), 1, 'turnStart with status on field must add 1 宙变之殢');
  assert.equal(stZb.fighters[1].statuses.find(s => s.id === 1)?.turns, 3, '宙变之殢 must lock foe status duration (3 -> 3)');
  // Total red damage dealt by foe0 = shield absorbed (400 - remaining shield) + HP dealt
  const totalZbRed = (400 - (stZb.fighters[0].shield ?? 0)) + stZb.fighters[1]._thisRoundAttackDmgDealt;
  const totalPlainRed = stPlain.fighters[1]._thisRoundAttackDmgDealt;
  const ratio = totalZbRed / totalPlainRed;
  assert.ok(ratio > 0.42 && ratio < 0.58, `宙变之殢 must halve foe non-true red dmg (~0.5x), got ${totalZbRed}/${totalPlainRed} = ${ratio.toFixed(2)}`);

  // Switching foe out clears 宙变之殢
  stZb = stepBattle(stZb, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(leonidaZhoubianLayers(stZb.teams[1][0]), 0, 'leaving field must clear 宙变之殢');

  // Case B: Round start WITHOUT status on field + leoGainedSundialThisEntry === false ->
  //         battlePhaseEnd heals BOTH sides by their current shield value, AND attempts Weakness (ID 11, 1 turn);
  //         if foe is status-immune -> adds 3 layers of 宙变之殢!
  let stNoSt = createBattle({seed: 622, mode: 'experimental', fighters: [leo, foe0]}, data);
  stNoSt.fighters[0].hp = 700;
  stNoSt.fighters[0].shield = 250;
  stNoSt.fighters[1].hp = 2000;
  stNoSt.fighters[1].shield = 300;
  grantStatusImmune(stNoSt.fighters[1], 3);
  stNoSt = stepBattle(stNoSt, [WAIT, WAIT], data);
  assert.equal(stNoSt.fighters[0].hp, 950, 'no-status battlePhaseEnd must heal self by shield value (700+250=950)');
  assert.equal(stNoSt.fighters[1].hp, 2300, 'no-status battlePhaseEnd must heal foe by shield value (2000+300=2300)');
  assert.equal(leonidaZhoubianLayers(stNoSt.fighters[1]), 3, 'failed Weakness without sundial this entry must add 3 宙变之殢');
});

test('4125 洪荒·列奥尼达: 技能 1327 荒墟辟易（伤 <300 吸 1/3 并附等量护盾）+ 2398 末法迪知（有异常奶上只在场队友 / 无异常附 1 层宙变之殢）', () => {
  const leoWeak = cleanCfg(4125, {stats: {hp: 1200, atk: 120, def: 400, spAtk: 100, spDef: 400, spd: 500}});
  const prevAlly = dummyCfg(4995, {stats: {hp: 1500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 600, spAtk: 200, spDef: 600, spd: 100}});

  // 1327 (38247): dealt < 300 -> drains floor(3000/3) = 1000 & grants 1000 shield
  let st1327 = createBattle({seed: 631, mode: 'experimental', fighters: [leoWeak, foe]}, data);
  st1327.fighters[0].hp = 400;
  st1327 = stepBattle(st1327, [38247, WAIT], data);
  assert.ok(st1327.fighters[0]._thisRoundAttackDmgDealt < 300);
  assert.equal(st1327.fighters[0].shield, 1000, '1327 (<300 dmg) must grant 1/3 foe maxHp (1000) shield');
  assert.equal(st1327.fighters[0].hp, 1200, '1327 must heal via drain');

  // 2398 (29253) Case A: self NO status -> all stats +1 and +1 宙变之殢 on foe
  let st2398a = createBattle({seed: 632, mode: 'experimental', fighters: [leoWeak, foe]}, data);
  st2398a = stepBattle(st2398a, [29253, WAIT], data);
  assert.equal(st2398a.fighters[0].stages.atk, 1);
  assert.equal(leonidaZhoubianLayers(st2398a.fighters[1]), 1, '2398 without self status must add 1 宙变之殢');

  // 2398 (29253) Case B: switch from damaged prevAlly -> 4125 has status -> heals prevAlly by floor(1500/3) = 500!
  let st2398b = createBattle({seed: 633, mode: 'experimental', teams: [[prevAlly, leoWeak], [foe]]}, data);
  st2398b.teams[0][0].hp = 600; // prevAlly damaged
  st2398b = stepBattle(st2398b, [{type: 'switch', slot: 1}, WAIT], data);
  st2398b.fighters[0].statuses.push({id: 1, turns: 3}); // 4125 has Poison
  st2398b = stepBattle(st2398b, [29253, WAIT], data);
  assert.equal(st2398b.teams[0][0].hp, 1100, '2398 with self status must heal previous on-field ally by 1/3 maxHp (600+500=1100)');
});

test('4125 洪荒·列奥尼达: 技能 2399/2401/2400 王·宿世归泯（封属刷新衰弱为 1+日晷回合、消逝增伤+30%/吸 10%、未击败清技能记录再拿日晷）', () => {
  const leo = cleanCfg(4125, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const dead1 = dummyCfg(4995);
  const dead2 = dummyCfg(4126);
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}});

  // 2399 + 2401 + 2400 on 38248:
  //   - 2 dead pets -> 2401 gives +60% outgoing dmg & drains 20% foe maxHp (800)
  //   - 1622 active on 4125 (status-skill block!) + foe has Weakness(11) + 4125 has 2 旧日之晷 -> 2399 refreshes Weakness to 1+2 = 3 turns!
  //   - 2400 (not KO) clears leoLastMoveCat to null so NEXT move gains +1 旧日之晷!
  let st = createBattle({seed: 641, mode: 'experimental', teams: [[leo, dead1, dead2], [foe]]}, data);
  st.teams[0][1].hp = 0;
  st.teams[0][2].hp = 0;
  st.fighters[0].traitState.leoSundial = 2;
  st.fighters[0].traitState.leoLastMoveCat = 1;
  st.fighters[0].traitState.leoGainedSundialThisEntry = true; // prevent battlePhaseEnd 1-turn Weakness from overwriting 2399's 3-turn Weakness!
  st.fighters[0].effects.push({
    id: 1622, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: {op: 'leoChanceBlockStatusOrGuard', chance: 50, guardHits: 1, guardPct: 50},
  });
  st.fighters[1].statuses.push({id: 11, turns: 1}); // Weakness 1 turn
  // Lock status turn tick via 1 宙变之殢 so we see exact 2399 refreshed value (3) after round end!
  st.fighters[1].traitState = {leoZhoubian: 1, leoZhoubianEntryRound: 1};

  const r1Start = st.events.length;
  st = stepBattle(st, [38248, WAIT], data);
  const r1Ev = st.events.slice(r1Start);
  assert.equal(st.fighters[1].statuses.find(s => s.id === 11)?.turns, 3, '2399 must refresh Weakness to 1 + 2(sundial) = 3 turns');
  assert.ok(r1Ev.some(e => e.text?.includes('吸取') && e.text?.includes('800')), '2401 with 2 deaths must drain 20% of 4000 = 800');
  assert.equal(st.fighters[0].traitState?.leoLastMoveCat, null, '2400 must clear leoLastMoveCat when not KO');

  // Next move (since leoLastMoveCat === null) must grant +1 旧日之晷 (2 -> 3)!
  st = stepBattle(st, [29253, WAIT], data);
  assert.equal(leonidaSundialLayers(st.fighters[0]), 3, 'move after 2400 clear must grant +1 旧日之晷 (2->3)');
});

test('4125 洪荒·列奥尼达: 技能 1622 初始之源（50% 封属 / 未触发下 1 次受攻 -50%）+ 2396/2397 王·天衍星霜（叠伤至 120% + 击败转移宙变之殢为星附属异常 29/33/37）', () => {
  const leo = cleanCfg(4125, {stats: {hp: 1500, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 450, def: 400, spAtk: 450, spDef: 400, spd: 100}});

  // 1622 (27344): across seeds, verify BOTH foeStatus blocked AND failed -> 1-hit -50% guard (id 162201)
  let sawBlocked = false;
  let sawGuarded = false;
  for (let seed = 1; seed <= 30; seed++) {
    let s = createBattle({seed, mode: 'experimental', fighters: [leo, foe]}, data);
    s = stepBattle(s, [27344, DUMMY_STATUS], data);
    if (s.events.some(e => e.text?.includes('触发「初始之源」，令') && e.text?.includes('属性技能无效'))) sawBlocked = true;
    if (s.fighters[0].effects.some(e => e.id === 162201 && e.spec?.op === 'incoming' && e.spec?.pct === 50)) sawGuarded = true;
    if (sawBlocked && sawGuarded) break;
  }
  assert.ok(sawBlocked && sawGuarded, '1622 must reach both 50% blockStatus and -50% incoming guard branches');

  // 2396 (38249): stacks 1 -> 2 -> 3 -> 4 -> 4 (cap +120%)
  let st2396 = createBattle({seed: 651, mode: 'experimental', fighters: [leo, foe]}, data);
  for (let i = 1; i <= 5; i++) {
    st2396.fighters[1].hp = 4000;
    st2396 = stepBattle(st2396, [38249, WAIT], data);
    assert.equal(st2396.fighters[0].traitState?.leo2396Stacks, Math.min(4, i), `2396 stacks after use ${i} must be ${Math.min(4, i)}`);
  }

  // 2397 (38249): KO foe with 2 layers of 宙变之殢 -> strips foe's 宙变之殢 & converts into 2 distinct star sub-statuses (29/33/37) on 4125!
  let st2397 = createBattle({seed: 652, mode: 'experimental', fighters: [leo, foe]}, data);
  st2397.fighters[1].hp = 10;
  st2397.fighters[1].traitState = {leoZhoubian: 2, leoZhoubianEntryRound: 1};
  st2397 = stepBattle(st2397, [38249, WAIT], data);
  assert.equal(st2397.fighters[1].hp, 0);
  assert.equal(leonidaZhoubianLayers(st2397.fighters[1]), 0, '2397 KO must strip foe 宙变之殢');
  const starStatuses = st2397.fighters[0].statuses.filter(s => [29, 33, 37].includes(s.id));
  assert.equal(starStatuses.length, 2, `2 layers of 宙变之殢 must convert into 2 distinct star sub-statuses (29/33/37), got ${starStatuses.map(s => s.id)}`);
});

// ============================================================================
// 7. #4004 圣光格劳瑞进阶 (effectIcon:2121)
// ============================================================================

test('4004 圣光格劳瑞: 登场获神圣之霆并按层数附荣光之裁（下场保留）+ 3 个单次触发器（攻技转 3 倍麻痹 / 属技麻痹 1 回合 / 未用技下回合攻技先制 ≤ 0）', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe0 = dummyCfg(4126, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});
  const foe1 = dummyCfg(4995, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}});

  // Entry: gains 1 glThunder, gives foe 1 glRongguang (persists on bench!), arms all 3 independent watches
  let st = createBattle({seed: 701, mode: 'experimental', teams: [[gl], [foe0, foe1]]}, data);
  assert.equal(st.fighters[0].traitState?.glThunder, 1, 'entry must grant 1 神圣之霆');
  assert.equal(gelaoruiRongguangLayers(st.fighters[1]), 1, 'entry must apply 1 荣光之裁');
  assert.equal(st.fighters[1].traitState?.glEntryAtkConvert, true);
  assert.equal(st.fighters[1].traitState?.glEntryStatusPara, true);
  assert.equal(st.fighters[1].traitState?.glEntryNoSkillWatch, true);

  // Trigger 3 (no skill used -> turnEnd caps foe next-round attack priority <= 0) + bench preservation of 荣光之裁!
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.fighters[1].traitState?.glEntryNoSkillWatch, false);
  assert.equal(st.fighters[1].traitState?.glAtkPriCapZeroRound, st.round + 1);
  // Next round: foe0 uses +3 prio URANUS_PRIO3, capped to 0 -> faster 4004 (spd 500) using 0-prio 27066 goes FIRST!
  const r2Start = st.events.length;
  st = stepBattle(st, [27066, URANUS_PRIO3], data);
  const firstR2 = st.events.slice(r2Start).find(e => e.text?.includes('使用「'));
  assert.ok(firstR2?.text?.includes('格劳瑞'), `glAtkPriCapZeroRound must cap foe +3 prio attack to 0, got: ${firstR2?.text}`);

  // Switch foe0 out -> 荣光之裁 preserved on bench!
  st = stepBattle(st, [WAIT, {type: 'switch', slot: 1}], data);
  assert.equal(gelaoruiRongguangLayers(st.teams[1][0]), 1, '荣光之裁 must persist when foe switches to bench');

  // Trigger 1 (foe with 2-turn Poison uses attack -> converts to 2*3 = 6-turn Paralysis!)
  let stT1 = createBattle({seed: 702, mode: 'experimental', fighters: [gl, foe0]}, data);
  stT1.fighters[1].statuses.push({id: 1, turns: 2});
  stT1 = stepBattle(stT1, [WAIT, URANUS_LOW_ATK], data);
  const para1 = stT1.fighters[1].statuses.find(s => s.id === 5);
  assert.ok(para1, 'Trigger 1 must convert foe status into Paralysis (ID 5)');
  assert.ok(para1.turns >= 5, `2-turn status converted to 3x (6 turns, >=5 after tick), got ${para1.turns}`);

  // Trigger 2 (foe uses status move -> 1-turn Paralysis!)
  let stT2 = createBattle({seed: 703, mode: 'experimental', fighters: [gl, foe0]}, data);
  stT2 = stepBattle(stT2, [WAIT, URANUS_STATUS], data);
  assert.ok(
    stT2.events.some(e => e.text?.includes('触发格劳瑞登场效果，尝试附加 1 回合麻痹')),
    'Trigger 2 must inflict 1-turn Paralysis when foe uses status move',
  );
});

test('4004 圣光格劳瑞: 攻技消耗神圣之霆判定麻痹（成功永久加获取量 / 失败加荣光之裁；满 6 道永固不减）+ 荣光之裁破攻击免疫（消 1 层）', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: <6 神圣之霆 vs normal foe -> consumed to 0, paralysis succeeds -> permanent glThunderGainBonus++
  let stA = createBattle({seed: 711, mode: 'experimental', fighters: [gl, foe]}, data);
  stA.fighters[0].traitState.glThunder = 2;
  stA = stepBattle(stA, [38471, WAIT], data);
  assert.equal(stA.fighters[0].traitState?.glThunder, 0, '<6 神圣之霆 must be consumed to 0 after attack');
  assert.ok((stA.fighters[0].traitState?.glThunderGainBonus ?? 0) >= 1, 'successful paralysis must permanently increase glThunderGainBonus');

  // Case B: vs status-immune foe -> paralysis fails -> adds 荣光之裁!
  let stB = createBattle({seed: 712, mode: 'experimental', fighters: [gl, foe]}, data);
  grantStatusImmune(stB.fighters[1], 4);
  stB.fighters[0].traitState.glThunder = 2;
  stB.fighters[1].traitState.glRongguang = 0;
  stB = stepBattle(stB, [38471, WAIT], data);
  assert.equal(gelaoruiRongguangLayers(stB.fighters[1]), 2, '2 failed paralysis rolls must add 2 layers of 荣光之裁');

  // Case C: 6 神圣之霆 -> PERMANENT (does NOT decrease after attack!)
  let st6 = createBattle({seed: 713, mode: 'experimental', fighters: [gl, foe]}, data);
  st6.fighters[0].traitState.glThunder = 6;
  st6 = stepBattle(st6, [38471, WAIT], data);
  assert.equal(st6.fighters[0].traitState?.glThunder, 6, 'full 6 神圣之霆 must stay at 6 (永固不减)');

  // Case D: 荣光之裁 breaks opponent attackImmune (狮盔) by consuming 1 layer!
  let stBrk = createBattle({seed: 714, mode: 'experimental', fighters: [gl, foe]}, data);
  grantAttackImmune(stBrk.fighters[1], 1);
  stBrk.fighters[0].traitState.glThunder = 0; // avoid extra stacks after attack
  stBrk.fighters[1].traitState.glRongguang = 2;
  stBrk = stepBattle(stBrk, [38473, WAIT], data);
  assert.ok(stBrk.fighters[0]._thisRoundAttackDmgDealt > 0, '荣光之裁 must break attackImmune so attack deals red damage');
  assert.equal(gelaoruiRongguangLayers(stBrk.fighters[1]), 1, 'breaking attackImmune must consume 1 layer of 荣光之裁 (2->1)');
});

test('4004 圣光格劳瑞: 战阶结束（高半血下次攻伤 +50% / 低半血麻痹对手）+ 对手免疫或自身受麻痹 → 回合末解自身异常并消对手回合与强化', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});

  // Case A: hp > maxHp/2 -> glNextAtkAmp50 = true -> next attack deals +50% damage vs control!
  let stHi = createBattle({seed: 721, mode: 'experimental', fighters: [gl, foe]}, data);
  stHi = stepBattle(stHi, [WAIT, WAIT], data);
  assert.equal(stHi.fighters[0].traitState?.glNextAtkAmp50, true);
  let stCtrl = createBattle({seed: 722, mode: 'experimental', fighters: [gl, foe]}, data);
  let stAmp = createBattle({seed: 722, mode: 'experimental', fighters: [gl, foe]}, data);
  stAmp.fighters[0].traitState.glNextAtkAmp50 = true;
  stAmp = stepBattle(stAmp, [38471, WAIT], data);
  stCtrl = stepBattle(stCtrl, [38471, WAIT], data);
  const ratio = stAmp.fighters[0]._thisRoundAttackDmgDealt / stCtrl.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(ratio > 1.4 && ratio < 1.65, `glNextAtkAmp50 must boost attack by +50% (~1.5x), got ${ratio.toFixed(2)}`);

  // Case B: hp < maxHp/2 -> battlePhaseEnd attempts to paralyze foe;
  //         when foe is immune to paralysis -> turnEnd clears 4004's own statuses AND clears foe's turn effects & stat ups!
  let stLo = createBattle({seed: 723, mode: 'experimental', fighters: [gl, foe]}, data);
  stLo.fighters[0].hp = 400; // < 600
  stLo.fighters[0].statuses.push({id: 1, turns: 3}); // Poison on 4004
  stLo.fighters[1].stages.atk = 3;
  grantDummyTurnEffect(stLo.fighters[1], 3);
  grantStatusImmune(stLo.fighters[1], 3); // foe blocks paralysis -> glOppImmuneParaRound triggers turnEnd purify!
  stLo = stepBattle(stLo, [WAIT, WAIT], data);
  assert.equal(stLo.fighters[0].statuses.length, 0, 'turnEnd purify must clear 4004 own statuses');
  assert.equal(stLo.fighters[1].stages.atk, 0, 'turnEnd purify must clear foe stat ups');
  assert.equal(stLo.fighters[1].effects.some(e => e.id === 47), false, 'turnEnd purify must clear foe turn effects');
});

test('4004 圣光格劳瑞: 技能 994 神驰万钧（消强下 1 次先+3）+ 2549（先手麻痹 / 未触发当回合受攻 -70%）+ 2550 辉荣不泯（3 层溢出下 2 回合必暴）', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 450, def: 400, spAtk: 200, spDef: 400, spd: 400}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 600, def: 400, spAtk: 600, spDef: 400, spd: 100}});

  // 994 + 2549 on 38471:
  //   - clears foe stat up -> nextSkillPriorityBonus = {hits: 1, delta: 3}
  //   - moving first vs status-immune foe -> 2549 fails paralysis -> arms -70% incoming attack dmg that round!
  let st = createBattle({seed: 731, mode: 'experimental', fighters: [gl, foe]}, data);
  let stPlain = createBattle({seed: 731, mode: 'experimental', fighters: [gl, foe]}, data);
  st.fighters[1].stages.spAtk = 2;
  grantStatusImmune(st.fighters[1], 4);
  st = stepBattle(st, [38471, DUMMY_HIGH_ATK], data);
  stPlain = stepBattle(stPlain, [WAIT, DUMMY_HIGH_ATK], data);
  assert.equal(st.fighters[1].stages.spAtk, 0, '994 must clear foe stat up');
  assert.deepEqual(st.fighters[0].traitState?.nextSkillPriorityBonus, {hits: 1, delta: 3}, '994 must arm next-skill prio +3');
  const dmgRatio = st.fighters[1]._thisRoundAttackDmgDealt / stPlain.fighters[1]._thisRoundAttackDmgDealt;
  assert.ok(dmgRatio > 0.2 && dmgRatio < 0.4, `2549 failed paralysis must cut incoming atk dmg by 70% (~0.3x), got ${dmgRatio.toFixed(2)}`);

  // Next round: 4004 (slowed below fast foe) using 0-prio 29412 gets +3 prio from 994 -> outspeeds faster foe!
  st.fighters[0].stats.spd = 100;
  st.fighters[1].stats.spd = 600;
  const r2Start = st.events.length;
  st = stepBattle(st, [29412, DUMMY_LOW_ATK], data);
  assert.ok(st.events.slice(r2Start).find(e => e.text?.includes('使用「'))?.text?.includes('格劳瑞'), '994 +3 prio must outspeed faster foe');
  assert.equal(st.fighters[0].traitState?.nextSkillPriorityBonus, undefined, '994 1-hit prio bonus must be consumed');

  // 2550 (29412): foe already at 3 荣光之裁 -> overflow grants 2-turn must-crit!
  let st2550 = createBattle({seed: 732, mode: 'experimental', fighters: [gl, foe]}, data);
  st2550.fighters[1].traitState.glRongguang = 3;
  st2550 = stepBattle(st2550, [29412, WAIT], data);
  assert.equal(gelaoruiRongguangLayers(st2550.fighters[1]), 3);
  assert.ok(st2550.events.some(e => e.text?.includes('荣光之裁溢出，下 2 回合攻击必定打出致命一击')));
  const rCritStart = st2550.events.length;
  st2550 = stepBattle(st2550, [38471, WAIT], data);
  assert.ok(st2550.events.slice(rCritStart).some(e => e.crit === true), '2550 overflow must force crit');
});

test('4004 圣光格劳瑞: 技能 2553 王·天冕奉世（自爆 + 敌下 1 次技能无效 + 奶后台精灵王 + 5/6 只精灵王阈值分支）', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500}});
  const k4125 = cleanCfg(4125);
  const k3613 = cleanCfg(3613);
  const k3711 = cleanCfg(3711);
  const k3516 = cleanCfg(3516);
  const k3740 = cleanCfg(3740);
  const foe = dummyCfg(4995, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});

  // Case A: 2 Spirit Kings (totalKings = 2 < 5) -> 4004 self-KOs (hp=0), foe next skill nullified, bench 4125 healed full HP/PP, no first-mark
  let st2 = createBattle({seed: 741, mode: 'experimental', teams: [[gl, k4125], [foe]]}, data);
  st2.teams[0][1].hp = 100;
  st2.teams[0][1].moves[0].pp = 0;
  const r1Start2 = st2.events.length;
  st2 = stepBattle(st2, [38472, DUMMY_HIGH_ATK], data);
  assert.equal(st2.teams[0][0].hp, 0, '2553 with <6 Spirit Kings must self-KO (hp=0)');
  assert.equal(st2.teams[0][1].hp, st2.teams[0][1].maxHp, '2553 must heal bench Spirit King to full HP');
  assert.equal(st2.teams[0][1].moves[0].pp, st2.teams[0][1].moves[0].maxPp, '2553 must refill bench Spirit King PP');
  assert.equal(leonidaSundialLayers(st2.teams[0][1]), 0, 'totalKings < 5 must NOT grant first-mark');
  // Since 4004 moved first (+3 prio) and self-KO'd, foe's gl2553NullNextSkill is armed for next skill (or consumed if foe acted)
  assert.ok(
    st2.fighters[1].traitState?.gl2553NullNextSkill === 1
      || st2.events.slice(r1Start2).some(e => e.text?.includes('受「王·天冕奉世」影响，本次技能无效')),
    '2553 must arm/consume foe next-skill nullification',
  );

  // Case B: 5 Spirit Kings (unentered 4 + self = 5) -> self-KO (hp=0) AND grants first marks to bench Spirit Kings!
  let st5 = createBattle({seed: 742, mode: 'experimental', teams: [[gl, k4125, k3613, k3711, k3516], [foe]]}, data);
  st5 = stepBattle(st5, [38472, WAIT], data);
  assert.equal(st5.teams[0][0].hp, 0, 'totalKings === 5 must self-KO (hp=0)');
  assert.equal(leonidaSundialLayers(st5.teams[0][1]), 1, 'totalKings >= 5 must grant 4125 1 旧日之晷');
  assert.equal(st5.teams[0][2].traitState?.['moruier:cores']?.n, 1, 'totalKings >= 5 must grant 3613 1 灵茉之芯');
  assert.equal(st5.teams[0][3].traitState?.['counter:ningjie']?.n, 1, 'totalKings >= 5 must grant 3711 1 宁界之律');
  assert.equal(st5.teams[0][4].traitState?.['counter:fengxie']?.n, 1, 'totalKings >= 5 must grant 3516 1 封邪之嶂');

  // Case C: 6 Spirit Kings (unentered 5 + self = 6 > 5) -> 4004 stays alive at 1 HP AND nullifies foe's skill that turn!
  // Give foe status immunity so 4004's glThunder paralysis doesn't skip foe before 2553's nullification fires!
  let st6 = createBattle({seed: 743, mode: 'experimental', teams: [[gl, k4125, k3613, k3711, k3516, k3740], [foe]]}, data);
  grantStatusImmune(st6.fighters[1], 4);
  const r1Start6 = st6.events.length;
  st6 = stepBattle(st6, [38472, DUMMY_HIGH_ATK], data);
  assert.equal(st6.teams[0][0].hp, 1, 'totalKings === 6 (>5) must leave 4004 at 1 HP instead of self-KO');
  assert.ok(st6.events.slice(r1Start6).some(e => e.text?.includes('受「王·天冕奉世」影响，本次技能无效')), 'foe attack must be nullified by 2553');
  assert.equal(st6.teams[0][5].traitState?.['canglan:eternalWater']?.n, 1, 'totalKings >= 5 must also grant 3740 1 沧海永流');
});

test('4004 圣光格劳瑞: 技能 2548/2552/2551 王·圣鸣净界（2548 解异常真伤 + 荣光之裁双吃吸体；2552 属技消荣光附速度 30% 电·圣灵伤；2551 击败锁下只属技命中效果至神圣之霆减少）', () => {
  const gl = cleanCfg(4004, {stats: {hp: 1200, atk: 350, def: 400, spAtk: 200, spDef: 400, spd: 600}});
  const foe = dummyCfg(4995, {stats: {hp: 4000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100}}); // def+spDef = 1000 -> 35% = 350

  // 2548 Case A: foe has Poison AND 0 荣光之裁 -> clears Poison, deals 350 trueDamage, does NOT drain 350!
  let st2548a = createBattle({seed: 751, mode: 'experimental', fighters: [gl, foe]}, data);
  st2548a.fighters[0].traitState.glThunder = 0;
  st2548a.fighters[1].traitState.glRongguang = 0;
  st2548a.fighters[1].statuses.push({id: 1, turns: 3});
  st2548a.fighters[0].hp = 700;
  st2548a = stepBattle(st2548a, [38473, WAIT], data);
  assert.equal(st2548a.fighters[1].statuses.length, 0, '2548 must clear foe status');
  assert.ok(st2548a.events.some(e => e.text?.includes('解除双方异常成功') && e.text?.includes('350 点真实伤害')));
  assert.equal(st2548a.fighters[0].hp, 700, '2548 without 荣光之裁 when foe was abnormal must NOT double-dip drain');

  // 2548 Case B: foe has Poison AND 1 荣光之裁 (disguised as no-status!) -> clears Poison, deals 350 trueDamage AND drains 350 HP (双吃)!
  let st2548b = createBattle({seed: 752, mode: 'experimental', fighters: [gl, foe]}, data);
  st2548b.fighters[0].traitState.glThunder = 0;
  st2548b.fighters[1].traitState.glRongguang = 1;
  assert.equal(gelaoruiTreatsAsNoStatus(st2548b.fighters[1]), true);
  st2548b.fighters[1].statuses.push({id: 1, turns: 3});
  st2548b.fighters[0].hp = 700;
  st2548b = stepBattle(st2548b, [38473, WAIT], data);
  assert.ok(st2548b.events.some(e => e.text?.includes('解除双方异常成功') && e.text?.includes('350 点真实伤害')));
  assert.equal(st2548b.fighters[0].hp, 1050, '2548 with 荣光之裁 must double-dip and heal 350 (700 -> 1050)');

  // 2552: 38473 did not KO -> gl2552ArmedPct === 30; next turn status move 27066 consumes 1 荣光之裁 and deals floor(600 * 0.30 * eff(80->37)) 电·圣灵 dmg!
  assert.equal(st2548b.fighters[0].traitState?.gl2552ArmedPct, 30);
  const eff80 = effectiveness(80, monById.get(4995).Type, data);
  const expected2552 = Math.floor(600 * 0.3 * eff80);
  const foeHpBefore2552 = st2548b.fighters[1].hp;
  st2548b = stepBattle(st2548b, [27066, WAIT], data);
  assert.equal(gelaoruiRongguangLayers(st2548b.fighters[1]), 0, '2552 status move must consume 1 荣光之裁');
  assert.equal(foeHpBefore2552 - st2548b.fighters[1].hp, expected2552, `2552 must deal exact 电·圣灵 dmg (${expected2552})`);

  // 2551: KO foe1 (4995) -> gains 神圣之霆 & locks next foe (foe2 = 4126, distinct monsterId!) status move hit effects until 神圣之霆 decreases!
  const foeWeak = dummyCfg(4995, {stats: {hp: 10, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100}});
  const foeNext = dummyCfg(4126, {stats: {hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100}});
  let st2551 = createBattle({seed: 753, mode: 'experimental', teams: [[gl], [foeWeak, foeNext]]}, data);
  st2551.fighters[0].traitState.glThunder = 0; // avoid consuming during KO so 2551 cleanly sets 1
  st2551 = stepBattle(st2551, [38473, WAIT], data);
  assert.equal(st2551.teams[1][0].hp, 0);
  assert.equal(st2551.fighters[0].traitState?.glThunder, 1, '2551 KO must grant 1 神圣之霆');
  assert.equal(st2551.fighters[0].traitState?.glLockFoeStatusHit, true);

  // Switch foeNext (4126) in -> foeNext uses URANUS_STATUS -> hit effects disabled!
  st2551 = stepBattle(st2551, [WAIT, {type: 'switch', slot: 1}], data);
  const rLockStart = st2551.events.length;
  st2551 = stepBattle(st2551, [WAIT, URANUS_STATUS], data);
  assert.ok(
    st2551.events.slice(rLockStart).some(e => e.text?.includes('本次技能命中效果失效')),
    '2551 lock must disable next foe status move hit effects while 神圣之霆 has not decreased',
  );
  assert.equal(Object.values(st2551.fighters[1].stages).every(v => v === 0), true, 'locked status move must not change stages');

  // Now 4004 uses an attack (38471) -> consumes 神圣之霆 (1 -> 0) -> releases glLockFoeStatusHit -> foeNext URANUS_STATUS works!
  // Give foeNext status immunity so 38471 does not paralyze foeNext before next round's URANUS_STATUS check
  grantStatusImmune(st2551.fighters[1], 4);
  st2551 = stepBattle(st2551, [38471, WAIT], data);
  assert.equal(st2551.fighters[0].traitState?.glThunder, 0);
  assert.equal(st2551.fighters[0].traitState?.glLockFoeStatusHit, false, 'decreasing 神圣之霆 must release 2551 lock');
  st2551 = stepBattle(st2551, [WAIT, URANUS_STATUS], data);
  assert.equal(Object.values(st2551.fighters[1].stages).some(v => v > 0), true, 'after 神圣之霆 decreases, foe status move hit effects work again');
});
