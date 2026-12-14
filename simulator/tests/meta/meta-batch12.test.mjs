import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {
  createBattle,
  stepBattle,
  support,
  effectiveness,
  skillPools,
  isSwitchBlocked,
} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {traitBlocks} from '../../traits/index.mjs';
import {statusResistancePct} from '../../resistance.mjs';
import {STATUS_DEFS, applyStatusResult} from '../../statuses.mjs';
import {devilCurseLayers} from '../../effects/meta-batch4b.mjs';
import {interceptInstantKill} from '../../traits/meta-ops-b4b.mjs';
import {
  kenzhateBlocksStatus,
  kenzhateBlocksStatDown,
  kenzhateShouldEvade,
  xinghuangHasBlessing,
  xinghuangHasProtection,
  xinghuangImmuneFixedPercent,
  xinghuangEffectiveFuryChance,
  pishenFeathersOf,
  pishenAliveAlliesBonusPct,
  hasAkeBenchFrostArmor,
  hasIceCurse,
  akeFixedDamageScale,
} from '../../traits/meta-ops-b12a.mjs';
import {
  ake2569AccuracyBonus,
  ake2569ShouldSavePp,
} from '../../effects/meta-batch12a.mjs';
import {
  kongyuanSlotIndex,
  kongyuanIgnoresPpForMove,
  kongyuanPoemCount,
  kongyuanAddPoems,
  kongyuanOnBenchDeathVanish,
  gelaonsiJiujieLayers,
  gelaonsiBailianLayers,
  gelaonsiGroups,
  gelaonsiImmuneStatus,
  gelaonsiFoeStatusPriorityDelta,
  liumengCrisis,
  liumengHasHopeFlower,
  liumengHopeFlowerDestroyed,
  liumengHasHope,
  liumengOnInstantKillDefeat,
} from '../../traits/meta-ops-b12b.mjs';
import {
  xituoWillLayers,
  xituoHasDestinyShelter,
  xituoBlocksFoeHeal,
  xituoPinkDamageScale,
} from '../../spirits/4622-xituo.mjs';
import {has2479FoeLowHpPriorityBlock} from '../../effects/meta-batch12b.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  BUILD_ARCHETYPES,
  SPARRING_ARCHETYPE_BY_ID,
  ALLOWED_ARCHETYPES_BY_ID,
  FIXED_RESISTANCE_BY_ID,
  FIXED_GEMS_BY_ID,
  buildPeakFighterConfig,
  defaultArchetypeFor,
} from '../../../rl/builds.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));

// Plain learnable moves of 4995 镇世神岳·玄武 (type 37 机械·地面)
const DUMMY_LOW_ATK = 10705;  // Pow 70, Prio +1, no SideEffects
const DUMMY_HIGH_ATK = 11145; // Pow 150, Prio 0, no SideEffects
const DUMMY_STATUS = 20276;   // Cat 4, SE [4] (spAtk +1)
const DUMMY_4995_MOVES = [DUMMY_LOW_ATK, DUMMY_HIGH_ATK, DUMMY_STATUS, rosterById.get(4995).moveIds[0]];

// Plain learnable moves of 4126 乌拉诺斯 (type 5 电)
const URANUS_LOW_ATK = 10006;  // Pow 40 plain attack
const URANUS_HIGH_ATK = 13167; // Pow 100 plain attack
const URANUS_STATUS = 20196;   // Cat 4, SE [4]
const URANUS_PRIO3 = 34594;    // +3 prio attack
const URANUS_MOVES = [URANUS_LOW_ATK, URANUS_HIGH_ATK, URANUS_STATUS, URANUS_PRIO3, 34599];

const WAIT = {type: 'item', item: 'pp'};

function cfgFromRoster(id, extra = {}) {
  return {...structuredClone(rosterById.get(id).config), ...extra};
}

function cleanCfg(id, extra = {}) {
  return {
    ...cfgFromRoster(id),
    equipment: null,
    resistance: null,
    characteristic: null,
    ...extra,
  };
}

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

function makeBattle(side0, side1, opts = {}) {
  const isTeam = Boolean(side0?.team || side1?.team);
  const spec = isTeam
    ? {teams: [side0.team ?? [side0], side1.team ?? [side1]]}
    : {fighters: [side0, side1]};
  return createBattle({mode: 'experimental', ...spec, ...opts}, data);
}

function grantPlainStatusImmune(fighter, turns = 4) {
  fighter.effects.push({
    id: 48, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
  });
}

function grantStatDownImmune(fighter, turns = 4) {
  fighter.effects.push({
    id: 47, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'statDownImmune'},
  });
}

function grantDummyTurnEffect(fighter, turns = 3) {
  fighter.effects.push({
    id: 9991, kind: 'turn', turns, hits: null, shield: null, bind: 'self',
    spec: {op: 'healTurn', frac: 8},
  });
}

// ============================================================================
// 0. Batch 12 Global Readiness & Fixed Builds / Gems / Resistances
// ============================================================================

test('Batch 12: 75/75 READY 校验（8 只新陪练精灵魂印 model、核心 5 技全 support.ok、4586 精确槽位序）', () => {
  assert.equal(roster.length, 75, `expected 75 READY monsters in meta-top20, got ${roster.length}`);

  const expected = [
    [4749, 'effectIcon:1953', [37881, 29025, 29026, 37882, 37883], null,  'sparring', 0],
    [3291, 'effectIcon:622',  [30376, 25294, 25295, 30380, 30381], null,  'sparring', 0],
    [4732, 'effectIcon:1930', [37812, 28976, 28977, 37813, 37815], null,  'sparring', 0],
    [4942, 'effectIcon:2141', [38522, 29444, 29445, 38523, 38524], null,  'sparring', 0],
    [4586, 'effectIcon:1791', [37004, 28535, 28534, 36998, 37005], '限3', 'sparring', 0],
    [3407, 'effectIcon:2093', [38407, 25584, 29361, 38408, 38409], null,  'sparring', 1],
    [4622, 'effectIcon:1829', [37218, 28659, 28660, 37221, 37222], '限2', 'sparring', 0],
    [4761, 'effectIcon:1972', [37928, 29055, 29056, 37929, 37930], null,  'sparring', 0],
  ];

  for (const [id, soulId, expectedMoves, expectedLimit, _expectedRole, expectedAdv] of expected) {
    const entry = rosterById.get(id);
    assert.ok(entry, `roster missing ${id}`);
    assert.equal(entry.soulId, soulId, `${id} soulId mismatch`);
    assert.equal(entry.limit, expectedLimit, `${id} limit mismatch`);
    assert.ok(entry.role === 'core' || entry.role === 'sparring', `${id} invalid role: ${entry.role}`);
    assert.equal(entry.config.isAdv, expectedAdv, `${id} isAdv mismatch`);
    assert.deepEqual(entry.moveIds, expectedMoves, `${id} moveIds mismatch`);
    assert.deepEqual(
      defaultRegularMoveIds(monById.get(id), data),
      expectedMoves.slice(0, 4),
      `${id} default 4 moves mismatch`,
    );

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

test('Batch 12: 固定培养流派 / 专属模板 / 特性 / 抗性 / 宝石全量验证', () => {
  const xhArch = BUILD_ARCHETYPES.xinghuang_shield_bulk.resolve(true);
  assert.deepEqual(xhArch, {
    evs: {hp: 254, def: 128, spDef: 128},
    natureId: 'impish',
    mintmarkIds: ['jie_alpha', 'jie_alpha', 'jie_alpha'],
  });
  const glArch = BUILD_ARCHETYPES.gelaonsi_press_hp.resolve(true);
  assert.deepEqual(glArch, {
    evs: {atk: 254, def: 128, spDef: 128},
    natureId: 'adamant',
    mintmarkIds: ['yanyue_hua_alpha', 'yanyue_hua_alpha', 'yanyue_hua_alpha'],
  });

  // Status IDs: 麻痹=5, 疲惫=6, 害怕=7, 睡眠=8
  const checks = [
    {
      id: 4749, arch: 'atk_hp', char: 'qiangxi',
      res: {primary: 6, secondary: 8, tertiary: 7}, resNames: ['疲惫', '睡眠', '害怕'],
      gems: undefined,
    },
    {
      id: 3291, arch: 'xinghuang_shield_bulk', char: 'jianying',
      res: {primary: 6, secondary: 5, tertiary: undefined}, resNames: ['疲惫', '麻痹'],
      gems: {30380: 1800205},
    },
    {
      id: 4732, arch: 'atk_hp_hp', char: 'jianying',
      res: {primary: 8, secondary: 6, tertiary: undefined}, resNames: ['睡眠', '疲惫'],
      gems: undefined,
    },
    {
      id: 4942, arch: 'atk_hp_hp', char: 'jingshen',
      res: {primary: 7, secondary: 8, tertiary: undefined}, resNames: ['害怕', '睡眠'],
      gems: {38523: 1800205},
    },
    {
      id: 4586, arch: 'atk_spd', char: 'jingshen',
      res: {primary: 8, secondary: 6, tertiary: undefined}, resNames: ['睡眠', '疲惫'],
      gems: undefined,
      moves: [37004, 28535, 28534, 36998, 37005],
    },
    {
      id: 3407, arch: 'gelaonsi_press_hp', char: 'jianying',
      res: {primary: 8, secondary: 7, tertiary: undefined}, resNames: ['睡眠', '害怕'],
      gems: undefined,
    },
    {
      id: 4622, arch: 'atk_hp_hp', char: 'jianying',
      res: {primary: 8, secondary: 6, tertiary: 7}, resNames: ['睡眠', '疲惫', '害怕'],
      gems: {37218: 1800016, 28659: 1800016, 28660: 1800016},
    },
    {
      id: 4761, arch: 'bulk', char: 'jianying',
      res: {primary: 8, secondary: 6, tertiary: undefined}, resNames: ['睡眠', '疲惫'],
      gems: {37928: 1800106, 29055: 1800106, 29056: 1800106},
    },
  ];

  for (const c of checks) {
    assert.equal(SPARRING_ARCHETYPE_BY_ID[c.id], c.arch, `${c.id} SPARRING_ARCHETYPE_BY_ID`);
    assert.equal(defaultArchetypeFor(c.id), c.arch, `${c.id} defaultArchetypeFor`);
    assert.deepEqual(ALLOWED_ARCHETYPES_BY_ID[c.id], [c.arch], `${c.id} ALLOWED_ARCHETYPES_BY_ID`);

    const fixedRes = FIXED_RESISTANCE_BY_ID[c.id];
    assert.equal(fixedRes.primary, c.resNames[0], `${c.id} fixed primary res`);
    assert.equal(fixedRes.secondary, c.resNames[1], `${c.id} fixed secondary res`);
    if (c.resNames[2]) assert.equal(fixedRes.tertiary, c.resNames[2], `${c.id} fixed tertiary res`);

    const entry = rosterById.get(c.id);
    const cfg = buildPeakFighterConfig(entry, entry.monster);
    assert.equal(cfg.characteristic, c.char, `${c.id} characteristic mismatch`);
    assert.equal(cfg.resistance.primary, c.res.primary, `${c.id} compiled primary status id`);
    assert.equal(cfg.resistance.secondary, c.res.secondary, `${c.id} compiled secondary status id`);
    if (c.res.tertiary != null) {
      assert.equal(cfg.resistance.tertiary, c.res.tertiary, `${c.id} compiled tertiary status id`);
    }
    if (c.gems) {
      assert.deepEqual(FIXED_GEMS_BY_ID[c.id], c.gems, `${c.id} FIXED_GEMS_BY_ID`);
      assert.deepEqual(cfg.equipment?.gems, c.gems, `${c.id} cfg.equipment.gems`);
    } else {
      assert.equal(cfg.equipment?.gems, undefined, `${c.id} should not have default gems`);
    }
    if (c.moves) {
      assert.deepEqual(cfg.moveIds, c.moves, `${c.id} exact move order mismatch`);
    }
  }

  // Verify 3407 press-HP stats: lower HP than atk_hp, high atk + def/spDef
  const entry3407 = rosterById.get(3407);
  const pressCfg = buildPeakFighterConfig(entry3407, entry3407.monster);
  const atkHpStats = buildPeakFighterConfig(
    {...entry3407, role: 'core'},
    entry3407.monster,
    {evs: {atk: 255, hp: 255}, natureId: 'adamant', mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha']},
  ).stats;
  assert.ok(pressCfg.stats.hp < atkHpStats.hp - 100, `3407 press-HP (${pressCfg.stats.hp}) must be notably lower than atk_hp (${atkHpStats.hp})`);
  assert.ok(pressCfg.stats.atk >= 700, `3407 press-HP atk (${pressCfg.stats.atk}) should be high`);
  assert.ok(pressCfg.stats.def > atkHpStats.def + 60, `3407 press-HP def (${pressCfg.stats.def}) should exceed atk_hp (${atkHpStats.def})`);
  assert.ok(pressCfg.stats.spDef > atkHpStats.spDef + 60, `3407 press-HP spDef (${pressCfg.stats.spDef}) should exceed atk_hp (${atkHpStats.spDef})`);
});

// ============================================================================
// 1. #4749 对神兵器肯扎特 (effectIcon:1953)
// ============================================================================

test('4749 对神兵器肯扎特: 魂印系别分支（互克/互微弱免控免弱 / 单向克制不免控 / 对手微弱增伤 / 自身克制回合末吸全技1PP+回1/3体）', () => {
  // 4749 (103 steel/fight) vs 4000 (223 holy/spirit): 4749->4000 = 1.5x, 4000->4749 = 0.5x (one-way!)
  assert.equal(effectiveness(monById.get(4749).Type, monById.get(4000).Type, data), 1.5);
  assert.equal(effectiveness(monById.get(4000).Type, monById.get(4749).Type, data), 0.5);

  let bSoul = makeBattle(
    cleanCfg(4749, {stats: {hp: 1500, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4000, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 101, maxRounds: 10},
  );
  let bNoSoul = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4000, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 101, maxRounds: 10},
  );

  bSoul.fighters[0].hp = 900; // room to heal 1/3 = 500
  const foePpsBefore = bSoul.fighters[1].moves.map(m => m.pp);

  bSoul = stepBattle(bSoul, [37881, WAIT], data);
  bNoSoul = stepBattle(bNoSoul, [37881, WAIT], data);

  // One-way 1.5x / 0.5x is NOT mutual (>1&&>1 or <1&&<1) => must NOT grant status/statDown immunity
  assert.equal(kenzhateBlocksStatus(bSoul.fighters[0], bSoul), false);
  assert.equal(kenzhateBlocksStatDown(bSoul.fighters[0], bSoul), false);

  // Mutual >1 / >1 (4749 vs 3056: 1.25x / 1.25x) => immune status & stat down on Round 1
  assert.equal(effectiveness(monById.get(4749).Type, monById.get(3056).Type, data), 1.25);
  assert.equal(effectiveness(monById.get(3056).Type, monById.get(4749).Type, data), 1.25);
  let bMutual = makeBattle(cleanCfg(4749), dummyCfg(3056), {seed: 101, maxRounds: 10});
  bMutual = stepBattle(bMutual, [WAIT, WAIT], data);
  assert.equal(kenzhateBlocksStatus(bMutual.fighters[0], bMutual), true);
  assert.equal(kenzhateBlocksStatDown(bMutual.fighters[0], bMutual), true);
  assert.equal(traitBlocks(bMutual.fighters[0], bMutual.fighters[1], bMutual, 'status', 8), true);
  assert.equal(traitBlocks(bMutual.fighters[0], bMutual.fighters[1], bMutual, 'statDown'), true);

  // Outgoing amp: foe->self is 0.5x => extra 1/0.5 = 2x damage
  const dmgSoul = 3000 - bSoul.fighters[1].hp;
  const dmgNoSoul = 3000 - bNoSoul.fighters[1].hp;
  assert.ok(dmgSoul >= Math.floor(dmgNoSoul * 1.75), `4749 weak-foe amp expected ~2x: soul=${dmgSoul} vs noSoul=${dmgNoSoul}`);

  // Turn end: drained 1 PP from all foe moves & healed floor(1500/3) = 500
  const foePpsAfter = bSoul.fighters[1].moves.map(m => m.pp);
  for (let k = 0; k < foePpsBefore.length; k++) {
    assert.equal(foePpsAfter[k], foePpsBefore[k] - 1, `foe move ${k} should lose 1 PP`);
  }
  assert.equal(bSoul.fighters[0].hp, 1400, '4749 should heal floor(1500/3)=500 at turnEnd');

  // Neutral side (4126 electric: check at least one side is 1.0x) => no mutual non-1x immunity
  const m1 = effectiveness(monById.get(4749).Type, monById.get(4126).Type, data);
  const m2 = effectiveness(monById.get(4126).Type, monById.get(4749).Type, data);
  assert.ok(m1 === 1 || m2 === 1, `expected neutral side against 4126, got ${m1}/${m2}`);
  let bNeutral = makeBattle(cleanCfg(4749), dummyCfg(4126), {seed: 102});
  bNeutral = stepBattle(bNeutral, [WAIT, WAIT], data);
  assert.equal(kenzhateBlocksStatus(bNeutral.fighters[0], bNeutral), false);
});

test('4749 对神兵器肯扎特: 对手用技弱化防速（成功下回合先+1且增伤100%；失败当回合闪避+回合末消回合解异常）', () => {
  // Branch A: foe can be lowered -> def/spd -1, next turn +1 prio & +100% attack dmg
  let bA = makeBattle(
    cleanCfg(4749, {stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 200}}),
    dummyCfg(4126, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500}}),
    {seed: 103, maxRounds: 10},
  );
  bA = stepBattle(bA, [WAIT, URANUS_LOW_ATK], data);
  assert.equal(bA.fighters[1].stages.def, -1, 'foe def should drop -1');
  assert.equal(bA.fighters[1].stages.spd, -1, 'foe spd should drop -1');
  assert.equal(bA.fighters[0].traitState.kenzhateBoostRound, 2);

  // Round 2: compare boosted 37882 damage vs no-soul baseline
  bA.fighters[1].stages.def = 0;
  bA.fighters[1].stages.spDef = 0;
  bA.fighters[1].stages.spd = 0;
  let bBase = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 200}}),
    dummyCfg(4126, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 500}}),
    {seed: 103, maxRounds: 10},
  );
  bBase = stepBattle(bBase, [WAIT, WAIT], data);
  const foeHpBefore2 = bA.fighters[1].hp;
  bA = stepBattle(bA, [37882, WAIT], data);
  bBase = stepBattle(bBase, [37882, WAIT], data);
  const dmgBoosted = foeHpBefore2 - bA.fighters[1].hp;
  const dmgNormal = 4000 - bBase.fighters[1].hp;
  assert.ok(dmgBoosted >= Math.floor(dmgNormal * 1.7), `boosted round2 dmg (${dmgBoosted}) should be ~2x normal (${dmgNormal})`);

  // Branch B: foe blocks stat down -> evades attack & turn-end clears foe round effects + cures self status
  let bB = makeBattle(
    cleanCfg(4749, {stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 200}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 500}}),
    {seed: 104, maxRounds: 10},
  );
  grantStatDownImmune(bB.fighters[1], 4);
  grantDummyTurnEffect(bB.fighters[1], 4);
  bB.fighters[0].statuses.push({id: 3, turns: 3}); // 烧伤

  bB = stepBattle(bB, [WAIT, URANUS_HIGH_ATK], data);
  assert.equal(kenzhateShouldEvade(bB.fighters[0], bB.fighters[1], bB), true);
  assert.equal(bB.fighters[0].statuses.length, 0, 'clearing foe round effects should cure 4749 statuses');
  assert.equal(bB.fighters[1].effects.some(e => e.id === 9991), false, 'foe round effect should be cleared');
});

test('4749 技能副作用: SE 692 免暴反扣 / SE 2220 取最高攻 / SE 1508 先手无视攻免 / SE 1076 敌无强先+2 / SE 1228 受攻随机2异常或消回合', () => {
  // SE 692 (29025) & SE 1076 (29025): +2 prio when foe has no stat-up; crit immune + reflects direct dmg
  let b692 = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 200}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 600, def: 400, spAtk: 300, spDef: 400, spd: 500}}),
    {seed: 105},
  );
  b692.fighters[1].mustCritTurns = 3;
  b692 = stepBattle(b692, [29025, URANUS_HIGH_ATK], data);
  assert.equal(b692.fighters[0].hp, 2000, '692 should immune crit damage on 4749');
  assert.ok(b692.fighters[1].hp < 2000, `692 should directly deduct reflected crit damage from attacker (foe hp=${b692.fighters[1].hp})`);

  // SE 2220 (37882 灭神协议·袭 Cat 2 special move): uses max(atk, spAtk)
  let bHiAtk = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 700, def: 400, spAtk: 150, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}}),
    {seed: 106},
  );
  let bLoAtk = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 150, def: 400, spAtk: 150, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}}),
    {seed: 106},
  );
  bHiAtk = stepBattle(bHiAtk, [37882, WAIT], data);
  bLoAtk = stepBattle(bLoAtk, [37882, WAIT], data);
  const dHi = 3000 - bHiAtk.fighters[1].hp;
  const dLo = 3000 - bLoAtk.fighters[1].hp;
  assert.ok(dHi > dLo * 3, `SE 2220 should use atk=700 instead of spAtk=150: dHi=${dHi}, dLo=${dLo}`);

  // SE 1508 (37881 弑神协议·瞬): moving first ignores attackImmuneTurns
  let b1508 = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}}),
    {seed: 107},
  );
  b1508.fighters[0].stages.accuracy = 6;
  b1508.fighters[1].attackImmuneTurns = 3;
  b1508 = stepBattle(b1508, [37881, URANUS_LOW_ATK], data);
  assert.ok(b1508.fighters[1].hp < 2000, 'SE 1508 should bypass attackImmuneTurns when moving first');

  // SE 1228 (29026 升变模组·战): foe attack triggers 2 random statuses; if all immune, clears foe round effects
  let b1228 = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}}),
    {seed: 108},
  );
  b1228 = stepBattle(b1228, [29026, WAIT], data);
  b1228 = stepBattle(b1228, [WAIT, URANUS_LOW_ATK], data);
  assert.ok(b1228.fighters[1].statuses.length >= 1, 'SE 1228 should inflict random statuses on foe attack');

  let b1228Clear = makeBattle(
    cleanCfg(4749, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}}),
    {seed: 109},
  );
  b1228Clear = stepBattle(b1228Clear, [29026, WAIT], data);
  grantPlainStatusImmune(b1228Clear.fighters[1], 4);
  grantDummyTurnEffect(b1228Clear.fighters[1], 4);
  b1228Clear = stepBattle(b1228Clear, [WAIT, URANUS_LOW_ATK], data);
  assert.equal(b1228Clear.fighters[1].effects.some(e => e.id === 9991), false, 'SE 1228 should clear foe round effects when statuses all fail');
});

// ============================================================================
// 2. #3291 瀚宇星皇 (effectIcon:622)
// ============================================================================

test('3291 瀚宇星皇: 背包支援「星皇之佑」(首发3回合免控免弱/离场失效) 与「星皇之赐」(每回合回1/8体)', () => {
  let b = makeBattle(
    {team: [dummyCfg(4995, {stats: {hp: 1600, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}}), cleanCfg(3291)]},
    {team: [dummyCfg(4126), dummyCfg(4995)]},
    {seed: 201, maxRounds: 10},
  );
  assert.equal(xinghuangHasBlessing(b.fighters[0], b), true, 'lead should receive 星皇之赐');
  assert.equal(xinghuangHasProtection(b.fighters[0], b), true, 'lead should receive 星皇之佑');
  assert.equal(b.fighters[0].traitState.xinghuangProtectTurns, 3);
  assert.equal(traitBlocks(b.fighters[0], b.fighters[1], b, 'status', 8), true, '星皇之佑 blocks status');
  assert.equal(traitBlocks(b.fighters[0], b.fighters[1], b, 'statDown'), true, '星皇之佑 blocks statDown');

  // Round 1: hurt lead to 1000 -> 星皇之赐 heals floor(1600/8)=200; 星皇之佑 ticks 3 -> 2
  b.fighters[0].hp = 1000;
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(b.fighters[0].hp, 1200, '星皇之赐 should heal floor(1600/8)=200');
  assert.equal(b.fighters[0].traitState.xinghuangProtectTurns, 2);

  // Switch out lead -> 星皇之佑 immediately cleared
  b = stepBattle(b, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(xinghuangHasProtection(b.teams[0][0], b), false, '星皇之佑 must clear on switch out');
  assert.equal(xinghuangHasBlessing(b.fighters[0], b), true, 'switched-in teammate still has 星皇之赐');
});

test('3291 瀚宇星皇: 免固/粉伤 + 技能无效触发星皇之怒 + killedByXinghuangFury 屏蔽亡语', () => {
  let b = makeBattle(
    cleanCfg(3291, {stats: {hp: 1500, atk: 550, def: 450, spAtk: 250, spDef: 450, spd: 500}}),
    cleanCfg(4942, {stats: {hp: 120, atk: 250, def: 300, spAtk: 500, spDef: 300, spd: 200}}),
    {seed: 202, maxRounds: 10},
  );
  assert.equal(xinghuangImmuneFixedPercent(b.fighters[0], b), true);
  assert.equal(traitBlocks(b.fighters[0], b.fighters[1], b, 'statDown'), true, '3291 immune statDown');

  // Voided skill triggers 星皇之怒 (force 100% chance via xinghuang1096DoubleChanceHits)
  b.fighters[0].traitState.xinghuang1096DoubleChanceHits = 2;
  b.fighters[0]._nextSkillNegated = true;
  b = stepBattle(b, [30376, WAIT], data);
  assert.equal(b.fighters[1].hp, 0, 'voided skill fury extra attack should KO low-HP foe');
  assert.equal(b.fighters[1].killedByXinghuangFury, true, 'target must be flagged killedByXinghuangFury');
  assert.equal(b.sideState?.[1]?.nextEntryIceCurse ?? 0, 0, 'killedByXinghuangFury must block foe onDefeated');
  assert.equal(b.fighters[0].statuses.length, 0, 'killedByXinghuangFury must prevent foe KO freeze');
});

test('3291 技能副作用: SE 1094–1098 全套机制验证（含 1096 吸血/翻倍概率与 1098 暴击累进/先制+2）', () => {
  // SE 1096: all stats +1 (doubled < 50% HP), 4-turn skill drain 1/3, double fury chance (100%!)
  let b = makeBattle(
    cleanCfg(3291, {stats: {hp: 1600, atk: 550, def: 450, spAtk: 250, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 10000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 200}}),
    {seed: 203, maxRounds: 10},
  );
  b.fighters[0].hp = 700; // < 50% HP => +2 all stats
  assert.equal(xinghuangEffectiveFuryChance(b.fighters[0], b), 50);
  b = stepBattle(b, [25295, WAIT], data);
  assert.equal(b.fighters[0].stages.atk, 2, '1096 below 50% HP should boost all stats +2');
  assert.equal(b.fighters[0].traitState.xinghuang1096DoubleChanceHits, 2, '1096 grants 2 double-chance fury uses');
  assert.equal(xinghuangEffectiveFuryChance(b.fighters[0], b), 100, 'double-chance makes fury 100%');

  // Next turn use 30381 (SE 1098): guaranteed fury triggers -> sets xinghuang1098AtkPrioHits = 2
  const foeHpPre = b.fighters[1].hp;
  b = stepBattle(b, [30381, WAIT], data);
  assert.ok(b.fighters[1].hp < foeHpPre - 500, '1096 skill drain + 1098 attack + fury should deal heavy damage');
  assert.equal(b.fighters[0].traitState.xinghuang1098Uses, 1);
  assert.equal(b.fighters[0].traitState.xinghuang1098AtkPrioHits, 2, '1098 fury grants next 2 attack skills +2 priority');

  // SE 1094: clear round (zeroes 2 foe moves PP) + clear stat-up (+20% fury chance)
  let b1094 = makeBattle(
    cleanCfg(3291, {stats: {hp: 1600, atk: 550, def: 450, spAtk: 250, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 204},
  );
  grantDummyTurnEffect(b1094.fighters[1], 4);
  b1094.fighters[1].stages.atk = 2;
  b1094 = stepBattle(b1094, [30376, WAIT], data);
  assert.equal(b1094.fighters[1].stages.atk, 0, '1094 clears foe stat-up');
  assert.equal(b1094.fighters[1].moves.filter(m => m.pp === 0).length, 2, '1094 clear-round success zeroes 2 random foe moves PP');
  assert.equal(b1094.fighters[0].traitState.xinghuang1094ChanceStart, 2);

  // SE 1095: 3-turn foe status move drains 1-3 PP, foe attack move takes 1/3 percent dmg
  let b1095 = makeBattle(
    cleanCfg(3291, {stats: {hp: 1600, atk: 500, def: 450, spAtk: 250, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 205},
  );
  b1095 = stepBattle(b1095, [25294, WAIT], data);
  const foeHpBeforeAtk = b1095.fighters[1].hp;
  b1095 = stepBattle(b1095, [WAIT, URANUS_LOW_ATK], data);
  assert.equal(b1095.fighters[1].hp, foeHpBeforeAtk - 1000, '1095 foe attack deals 1/3 maxHp percent dmg');
  const ppSumBefore = b1095.fighters[1].moves.reduce((s, m) => s + m.pp, 0);
  b1095 = stepBattle(b1095, [WAIT, URANUS_STATUS], data);
  const ppSumAfter = b1095.fighters[1].moves.reduce((s, m) => s + m.pp, 0);
  assert.ok(ppSumAfter <= ppSumBefore - 5, `1095 foe status move drains 1-3 PP per move (${ppSumBefore} -> ${ppSumAfter})`);

  // SE 1097: dmg < 280 inflicts 疲惫(6), non-KO blocks foe attack next turn
  let b1097 = makeBattle(
    cleanCfg(3291, {stats: {hp: 1600, atk: 120, def: 450, spAtk: 120, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 1200, spAtk: 300, spDef: 1200, spd: 200}}),
    {seed: 206},
  );
  b1097 = stepBattle(b1097, [30380, WAIT], data);
  assert.ok(b1097.fighters[1].statuses.some(s => s.id === 6), '1097 dmg < 280 should inflict 疲惫(6)');
  assert.ok(b1097.fighters[1].effects.some(e => e.id === 109701 && e.spec?.op === 'blockAttack'), '1097 non-KO grants next-turn blockAttack');
});

// ============================================================================
// 3. #4732 闪光皮神 (effectIcon:1930)
// ============================================================================

test('4732 闪光皮神: 开局7片神羽 / 场下神羽救援无视禁疗 / 0神羽攻技必睡眠 / 队友数量+皮皮加成', () => {
  let b = makeBattle(
    {
      team: [
        dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}}),
        cleanCfg(4732, {stats: {hp: 1200, atk: 550, def: 400, spAtk: 250, spDef: 400, spd: 450}}),
        dummyCfg(10, {stats: {hp: 800, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200}}), // 皮皮 (+10%)
      ],
    },
    {team: [dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}})]},
    {seed: 301, maxRounds: 10},
  );

  assert.equal(pishenFeathersOf(b, 0), 7);
  // Alive allies bonus: 4995 (+5%) + 皮皮 10 (+10%) = 15%
  assert.equal(pishenAliveAlliesBonusPct(b.teams[0][1], b), 15);

  // Active teammate below 1/2 HP (< 750) AND below 4732's HP (1200), even under healBlock!
  b.fighters[0].hp = 500;
  b.fighters[0].effects.push({id: 209301, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'foe', spec: {op: 'healBlock'}});
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(pishenFeathersOf(b, 0), 6, 'bench feather rescue consumes 1 feather');
  assert.equal(b.fighters[0].hp, 1200, 'feather rescue sets active HP equal to 4732 HP ignoring healBlock');

  // Switch 4732 in: turn-end heals 50 * 6 = 300 HP
  b.teams[0][1].hp = 800;
  b = stepBattle(b, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(b.fighters[0].hp, 1100, '4732 heals 50 * 6 = 300 HP at turn end');

  // 0 feathers -> attack hit inflicts 100% 睡眠(8)
  b.sideState[0].pishenFeathers = 0;
  b = stepBattle(b, [37812, WAIT], data);
  assert.ok(b.fighters[1].statuses.some(s => s.id === 8), '0 feathers attack hit must inflict 睡眠(8)');
});

test('4732 技能副作用: SE 1719 击败增伤(暴击额外+) 与 SE 1279 反转弱化封对手下1次技能', () => {
  // SE 1719 (37812 神光): KO grants +50% (+50% extra on crit) next 2 turns
  let b1719 = makeBattle(
    cleanCfg(4732, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 600, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    {team: [dummyCfg(4126, {stats: {hp: 50, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 200}}), dummyCfg(4126)]},
    {seed: 302},
  );
  b1719.fighters[0].mustCritTurns = 2;
  b1719 = stepBattle(b1719, [37812, WAIT], data);
  const fx1719 = b1719.fighters[0].effects.find(e => e.id === 1719);
  assert.ok(fx1719, 'SE 1719 should grant outgoingMul buff on KO');
  assert.equal(fx1719.spec.a, 2, 'crit KO should give +100% (a=2.0) outgoingMul');

  // SE 1279 (37813 神返): reverses own stat-down & blocks foe's next 1 skill
  let b1279 = makeBattle(
    cleanCfg(4732, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 303},
  );
  b1279.fighters[0].stages.atk = -2;
  b1279 = stepBattle(b1279, [37813, WAIT], data);
  assert.equal(b1279.fighters[0].stages.atk, 2, 'SE 1279 reverses self stat-down');
  assert.ok(b1279.fighters[1].effects.some(e => e.id === 1279 && e.spec?.op === 'blockAnySkill'));
  const hpBeforeBlocked = b1279.fighters[0].hp;
  b1279 = stepBattle(b1279, [WAIT, URANUS_HIGH_ATK], data);
  assert.equal(b1279.fighters[0].hp, hpBeforeBlocked, 'SE 1279 blockAnySkill voids foe attack');
});

// ============================================================================
// 4. #4942 极度冰凌·阿克希亚 (effectIcon:2141)
// ============================================================================

test('4942 极度冰凌·阿克希亚: 冰呪叠层与单回合精准递减 / onDefeated 死切冰呪 / 场下霜域血装阻断 postEndSetHpPct / 固伤减半', () => {
  // Part A: foe has stat-up -> 3-turn 冰呪 (must tick 3 -> 2, NOT double-tick!)
  let bA = makeBattle(
    cleanCfg(4942, {stats: {hp: 1600, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 401, maxRounds: 10},
  );
  assert.equal(akeFixedDamageScale(bA.fighters[0], bA), 0.5);
  bA.fighters[1].stages.spDef = 2;
  bA = stepBattle(bA, [38522, WAIT], data);
  assert.equal(hasIceCurse(bA.fighters[0]), true);
  assert.equal(bA.fighters[0].traitState.iceCurseTurns, 2, '3-turn 冰呪 must tick down by exactly 1 to 2 at round end');

  // Part B: onDefeated when foe has no round effects -> nextEntryIceCurse = 3 -> inherited by replacement
  let bB = makeBattle(
    {team: [cleanCfg(4942, {stats: {hp: 10, atk: 250, def: 200, spAtk: 500, spDef: 200, spd: 100}}), dummyCfg(4995)]},
    {team: [dummyCfg(4126, {stats: {hp: 2000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 500}})]},
    {seed: 402, maxRounds: 10},
  );
  bB = stepBattle(bB, [WAIT, URANUS_HIGH_ATK], data);
  assert.equal(bB.fighters[0].hp, 0);
  assert.equal(bB.sideState[0].nextEntryIceCurse, 3, '4942 KO with no foe round effects records nextEntryIceCurse=3');
  bB = stepBattle(bB, [{type: 'switch', slot: 1}, null], data);
  assert.equal(hasIceCurse(bB.fighters[0]), true, 'replacement teammate receives 3-turn 冰呪 on entry');
  assert.equal(bB.fighters[0].traitState.iceCurseTurns, 3);

  // Part C: bench 霜域血装 blocks foe-originated postEndSetHpPct HP reset
  let bC = makeBattle(
    {team: [dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 300}}), cleanCfg(4942)]},
    {team: [dummyCfg(4126)]},
    {seed: 403, maxRounds: 10},
  );
  assert.equal(hasAkeBenchFrostArmor(bC, 0), true);
  bC.fighters[0].hp = 1200;
  bC.fighters[0].effects.push({
    id: 9998, kind: 'pending', turns: 1, hits: null, shield: null, bind: 'foe',
    spec: {op: 'postEndSetHpPct', pct: 20, fromFoe: true},
  });
  bC = stepBattle(bC, [WAIT, WAIT], data);
  assert.equal(bC.fighters[0].hp, 1200, 'bench 霜域血装 must block foe postEndSetHpPct HP reset');
});

test('4942 技能副作用: SE 2569 瞬杀检测命中+100/省PP / SE 1101 秒杀与MISS自爆 / SE 1055/2568/1023/2567/2280', () => {
  // SE 2569 + SE 1101 (38523 极度·冰点): foe with 5 shunsha -> +500 acc, 100% PP-save, instant-kill
  let b2569 = makeBattle(
    cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1600, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 500}}),
    {
      team: [
        dummyCfg(4126, {characteristic: 'shunsha'}),
        dummyCfg(4995, {characteristic: 'shunsha'}),
        dummyCfg(4126, {characteristic: 'shunsha'}),
        dummyCfg(4995, {characteristic: 'shunsha'}),
        dummyCfg(4126, {characteristic: 'shunsha'}),
      ],
    },
    {seed: 404},
  );
  const mv38523 = moveById.get(38523);
  assert.equal(ake2569AccuracyBonus(b2569.fighters[0], b2569.fighters[1], b2569, mv38523), 500);
  assert.equal(ake2569ShouldSavePp(b2569.fighters[0], b2569.fighters[1], b2569, () => 0.99, mv38523), true);
  b2569 = stepBattle(b2569, [38523, WAIT], data);
  assert.equal(b2569.fighters[1].hp, 0, 'SE 1101 hit should instant-kill target');
  const slot38523 = b2569.fighters[0].moves.find(m => m.id === 38523);
  assert.equal(slot38523.pp, 1, '5 shunsha on foe team guarantees 100% PP save on 38523');

  // SE 1101 MISS: self KO + zeroes 3 foe moves PP + foe all stats -1
  let bMiss = makeBattle(
    cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1600, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 405},
  );
  bMiss.fighters[1].effects.push({id: 1023, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'evade', dodge: 100}});
  bMiss = stepBattle(bMiss, [38523, WAIT], data);
  assert.equal(bMiss.fighters[0].hp, 0, 'SE 1101 miss must self-KO');
  assert.equal(bMiss.fighters[1].stages.atk, -1, 'SE 1101 miss drops foe all stats -1');
  assert.equal(bMiss.fighters[1].moves.filter(m => m.pp === 0).length, 3, 'SE 1101 miss zeroes 3 foe moves PP');

  // SE 1023 (29444 冰凌·拥天): 100% evade & heals floor(maxHp/3) on foe attack miss
  let b1023 = makeBattle(
    cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 200}}),
    {seed: 406},
  );
  b1023.fighters[0].hp = 900;
  grantPlainStatusImmune(b1023.fighters[1], 4); // prevent 29444 SE 1003 freeze from cancelling foe attack
  b1023 = stepBattle(b1023, [29444, URANUS_HIGH_ATK], data);
  assert.equal(b1023.fighters[0].hp, 1400, 'SE 1023 evade miss should heal floor(1500/3)=500');

  // SE 2567 (29445 冰凌·雪舞) + SE 1055/2568 (38522) + SE 2280 (38524 voided -> switchBlock)
  let bFx = makeBattle(
    cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 407, maxRounds: 10},
  );
  bFx = stepBattle(bFx, [29445, WAIT], data);
  assert.equal(hasIceCurse(bFx.fighters[0]), true, 'SE 2567 grants 冰呪');
  // Clear 29445's 433 per-turn +1 aura before verifying SE 2568 exact -2 -> +2 reversal
  bFx.fighters[0].effects = [];
  bFx.fighters[0].stages.spAtk = -2;
  bFx.fighters[1].stages.atk = 2;
  bFx = stepBattle(bFx, [38522, WAIT], data);
  assert.equal(bFx.fighters[1].stages.atk, 0, 'SE 1055 clears foe stat-up');
  assert.equal(bFx.fighters[0].stages.spAtk, 2, 'SE 2568 reverses self stat-down');
  assert.ok(bFx.fighters[1].effects.some(e => e.id === 1055 && e.spec?.op === 'blockAttack'));
  assert.ok(bFx.fighters[1].effects.some(e => e.id === 2568 && e.spec?.op === 'blockStatus'));

  bFx.fighters[0]._nextSkillNegated = true;
  bFx = stepBattle(bFx, [38524, WAIT], data);
  assert.ok(bFx.fighters[1].effects.some(e => e.id === 2280 && e.spec?.op === 'switchBlock'), 'SE 2280 voided applies switchBlock');
});

// ============================================================================
// 5. #4586 空元行者 (effectIcon:1791)
// ============================================================================

test('4586 空元行者: 1~5号位铭文(仐/叵/乂/卌/卪) / 空元之录(消逝+诗章+上限) / 空元之渎(保1血+免控+无限诗章+扣200上限)', () => {
  let b = makeBattle(
    {
      team: [
        cleanCfg(4586, {stats: {hp: 1500, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 550}}),
        dummyCfg(4995, {stats: {hp: 1000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
      ],
    },
    {
      team: [
        dummyCfg(4126, {stats: {hp: 3000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 400}}),
        dummyCfg(4995, {stats: {hp: 1000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
      ],
    },
    {seed: 501, maxRounds: 12},
  );
  assert.equal(kongyuanSlotIndex(b.fighters[0], moveById.get(37004)), 0, 'slot 0 仐');
  assert.equal(kongyuanSlotIndex(b.fighters[0], moveById.get(28535)), 1, 'slot 1 叵');
  assert.equal(kongyuanSlotIndex(b.fighters[0], moveById.get(28534)), 2, 'slot 2 乂');
  assert.equal(kongyuanSlotIndex(b.fighters[0], moveById.get(36998)), 3, 'slot 3 卌');
  assert.equal(kongyuanSlotIndex(b.fighters[0], moveById.get(37005)), 4, 'slot 4 卪');

  // Slot 1 (叵, 28535): usable at 0 PP & drains 1 PP from all foe moves
  b.fighters[0].moves[1].pp = 0;
  assert.equal(kongyuanIgnoresPpForMove(b.fighters[0], b.fighters[0].moves[1], b), true);
  const foePpPre = b.fighters[1].moves.map(m => m.pp);
  b = stepBattle(b, [28535, WAIT], data);
  assert.deepEqual(
    b.fighters[1].moves.map(m => m.pp),
    foePpPre.map(p => p - 1),
    'slot 1 叵 must work at 0 PP and drain 1 PP from all foe moves',
  );

  // Slot 2 (乂, 28534): clears self statuses at turn start
  b.fighters[0].statuses.push({id: 3, turns: 3});
  b = stepBattle(b, [28534, WAIT], data);
  assert.equal(b.fighters[0].statuses.length, 0, 'slot 2 乂 clears self statuses at turnStart');

  // Slot 3 (卌, 36998): drains 40% foe maxHp & reduces next foe attack by 40%
  b.fighters[0].hp = 500;
  const foeHpPreXi = b.fighters[1].hp;
  b = stepBattle(b, [36998, WAIT], data);
  assert.ok(b.fighters[0].hp > 1000, 'slot 3 卌 heals from 40% foe maxHp drain');
  assert.ok(b.fighters[1].hp <= foeHpPreXi - 1200, 'slot 3 卌 drains 40% of 3000 = 1200 HP');
  assert.ok((b.fighters[0].traitState.kongyuanXiReduceHits ?? 0) >= 1, 'slot 3 卌 grants next attack -40% charge');

  // 空元之录: bench death vanish grants +1 poem & +min(10% deadMax, 10% kyMax) maxHp
  const deadAlly = b.teams[1][1];
  deadAlly.hp = 0;
  const poemsPre = kongyuanPoemCount(b.fighters[0]);
  const maxHpPre = b.fighters[0].maxHp;
  assert.equal(kongyuanOnBenchDeathVanish(b, deadAlly, 1), true);
  assert.equal(deadAlly.vanished, true);
  assert.equal(kongyuanPoemCount(b.fighters[0]), poemsPre + 1);
  assert.equal(b.fighters[0].maxHp, maxHpPre + 100, '空元之录 gains 10% of dead 1000 maxHp = +100');

  // 空元之渎: first lethal hit survives at 1 HP, clears poems & statuses, -200 maxHp at turn end
  let bLethal = makeBattle(
    cleanCfg(4586, {stats: {hp: 1000, atk: 250, def: 200, spAtk: 600, spDef: 200, spd: 200}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 900, def: 400, spAtk: 900, spDef: 400, spd: 500}}),
    {seed: 502, maxRounds: 10},
  );
  kongyuanAddPoems(bLethal.fighters[0], 4);
  bLethal.fighters[0].statuses.push({id: 3, turns: 3});
  bLethal.fighters[0].hp = 10;
  bLethal = stepBattle(bLethal, [WAIT, URANUS_HIGH_ATK], data);
  assert.equal(bLethal.fighters[0].traitState.kongyuanBlasphemy, true, '空元之渎 triggers on first lethal hit');
  assert.equal(bLethal.fighters[0].hp, 1, '空元之渎 survives at 1 HP');
  assert.equal(kongyuanPoemCount(bLethal.fighters[0]), 0, '空元之渎 clears all poems');
  assert.equal(bLethal.fighters[0].statuses.length, 0, '空元之渎 cures all statuses');
  assert.equal(bLethal.fighters[0].maxHp, 800, '空元之渎 reduces maxHp by 200 at turn end');
});

test('4586 技能副作用: SE 2086–2090 空元之诗与 SE 2092/2094/2095/2097', () => {
  let b = makeBattle(
    cleanCfg(4586, {stats: {hp: 1500, atk: 250, def: 400, spAtk: 600, spDef: 400, spd: 600}}),
    dummyCfg(4126, {stats: {hp: 4000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 503, maxRounds: 15},
  );

  // SE 2092 (28535): 0 poems -> +1 all stats & +1 extra poem; with poems -> +2 all stats!
  b = stepBattle(b, [28535, WAIT], data);
  assert.equal(b.fighters[0].stages.spAtk, 1, 'SE 2092 with 0 poems boosts +1');
  assert.equal(kongyuanPoemCount(b.fighters[0]), 1, 'SE 2092 with 0 poems writes +1 poem');

  b = stepBattle(b, [28535, WAIT], data);
  assert.equal(b.fighters[0].stages.spAtk, 3, 'SE 2092 with >=1 poems doubles boost to +2');

  // SE 2086 (36998 阅世): voided with poem -> spends 1 poem, clears foe round & stat-up, inflicts 诅咒(21)
  kongyuanAddPoems(b.fighters[0], 3);
  const poemsBefore2086 = kongyuanPoemCount(b.fighters[0]);
  grantDummyTurnEffect(b.fighters[1], 4);
  b.fighters[1].stages.atk = 2;
  b.fighters[0]._nextSkillNegated = true;
  b = stepBattle(b, [36998, WAIT], data);
  assert.equal(kongyuanPoemCount(b.fighters[0]), poemsBefore2086 - 1, 'SE 2086 spends 1 poem');
  assert.equal(b.fighters[1].stages.atk, 0, 'SE 2086 clears foe stat-up');
  assert.ok(b.fighters[1].statuses.some(s => s.id === 21), 'SE 2086 inflicts 诅咒(21)');

  // SE 2087 (28534): foe controlled -> spends 1 poem, grants 2 teamImmuneStatusCharges
  b.fighters[1].statuses = [{id: 8, turns: 2}]; // 睡眠 (control)
  const poemsBefore2087 = kongyuanPoemCount(b.fighters[0]);
  b = stepBattle(b, [28534, WAIT], data);
  assert.equal(kongyuanPoemCount(b.fighters[0]), poemsBefore2087 - 1, 'SE 2087 spends 1 poem');
  assert.equal(b.sideState[0].teamImmuneStatusCharges, 2, 'SE 2087 grants 2 team status-immune charges');

  // SE 2094 + SE 2095 + SE 2097 + SE 2090 (37005 遗典·妄世律裁)
  kongyuanAddPoems(b.fighters[0], 5);
  b.fighters[0].hp = 1000; // not full HP -> SE 2097 blocks foe status skills 2 turns, SE 2095 falls back to -1 foe prio 2 turns
  const foeHpPre2094 = b.fighters[1].hp;
  b = stepBattle(b, [37005, WAIT], data);
  assert.ok(b.fighters[1].hp < foeHpPre2094 - 400, '37005 with poems deals boosted dmg + true dmg + SE 2090 extra dmg');
  assert.ok(b.fighters[1].effects.some(e => e.id === 2097 && e.spec?.op === 'blockStatus'), 'SE 2097 blocks foe status skills when not full HP');
  assert.ok(b.fighters[1].effects.some(e => e.id === 2095 && e.spec?.op === 'priority' && e.spec?.a === -1), 'SE 2095 fallback drops foe priority');
});

// ============================================================================
// 6. #3407 格劳恩斯（觉醒 effectIcon:2093）
// ============================================================================

test('3407 格劳恩斯觉醒: 高体雷解获九劫之痕 / 低体麻痹未触发获百炼之炎 / 敌属技先-2 / 下场继承给下只队友', () => {
  // High HP: self.hp (1500) > foe.hp (1000) -> +1 atk prio & self 雷解(32) -> +1 九劫之痕 (immune 麻痹 id 5)
  let bHi = makeBattle(
    {team: [cleanCfg(3407, {stats: {hp: 1500, atk: 500, def: 450, spAtk: 250, spDef: 450, spd: 300}}), dummyCfg(4995)]},
    {team: [dummyCfg(4126, {stats: {hp: 1000, atk: 300, def: 450, spAtk: 300, spDef: 450, spd: 300}})]},
    {seed: 601, maxRounds: 10},
  );
  bHi = stepBattle(bHi, [38407, WAIT], data);
  assert.equal(gelaonsiJiujieLayers(bHi.fighters[0]), 1, 'high-HP attack triggers 雷解 and grants 1 九劫之痕');
  assert.equal(gelaonsiImmuneStatus(bHi.fighters[0], 5, bHi), true, '九劫之痕 grants 麻痹(5) immunity');

  // High HP without 雷解 at turnEnd -> glFoeStatusDebuff (-2 prio on foe status moves)
  bHi.fighters[0].statuses = [];
  bHi = stepBattle(bHi, [WAIT, WAIT], data);
  assert.equal(gelaonsiFoeStatusPriorityDelta(bHi.fighters[1], moveById.get(URANUS_STATUS)), -2, 'high-HP non-雷解 applies -2 prio to foe status moves');

  // Low HP: self.hp (800) < foe.hp (2500), foe immune status -> 麻痹 fails -> +1 百炼之炎 (immune 焚烬 id 20)
  let bLo = makeBattle(
    {team: [cleanCfg(3407, {stats: {hp: 1500, atk: 500, def: 450, spAtk: 250, spDef: 450, spd: 300}}), dummyCfg(4995)]},
    {team: [dummyCfg(4126, {stats: {hp: 2500, atk: 300, def: 450, spAtk: 300, spDef: 450, spd: 300}})]},
    {seed: 602, maxRounds: 10},
  );
  bLo.fighters[0].hp = 800;
  grantPlainStatusImmune(bLo.fighters[1], 4);
  bLo = stepBattle(bLo, [WAIT, WAIT], data);
  assert.equal(gelaonsiBailianLayers(bLo.fighters[0]), 1, 'low-HP blocked 麻痹 grants 1 百炼之炎');
  assert.equal(gelaonsiImmuneStatus(bLo.fighters[0], 20, bLo), true, '百炼之炎 grants 焚烬(20) immunity');
  assert.equal(bLo.fighters[0].traitState.glLowAtkCharges, 2, 'low-HP & foe unburned grants 2 atk +2 prio charges');

  // Switch out inheritance: keeps min(jiujie, bailian) groups & passes 1-turn inherited marks to next teammate
  bLo.fighters[0].traitState.glJiujie = 2;
  bLo.fighters[0].traitState.glBailian = 1;
  bLo = stepBattle(bLo, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(gelaonsiJiujieLayers(bLo.teams[0][0]), 1, 'switch-out trims marks to min groups (1)');
  assert.equal(gelaonsiBailianLayers(bLo.teams[0][0]), 1);
  assert.ok(bLo.events.some(e => e.text?.includes('登场继承了 1 回合「九劫之痕」与「百炼之炎」')));
});

test('3407 技能副作用: SE 1089 / 1229 / 2478–2487 全套关键分支', () => {
  // SE 1229 (38407): self HP > foe HP adds floor(self.hp / 3) percent damage
  let b1229 = makeBattle(
    cleanCfg(3407, {soul: {mode: 'off'}, stats: {hp: 1800, atk: 300, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 1500, atk: 300, def: 900, spAtk: 300, spDef: 900, spd: 200}}),
    {seed: 604},
  );
  b1229 = stepBattle(b1229, [38407, WAIT], data);
  assert.ok(b1229.fighters[1].hp <= 1500 - 600, 'SE 1229 should deal floor(1800/3)=600 percent damage');

  // SE 1089 (25584): foe attack triggers 2 random statuses
  let b1089 = makeBattle(
    cleanCfg(3407, {soul: {mode: 'off'}, stats: {hp: 1800, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 605},
  );
  b1089 = stepBattle(b1089, [25584, URANUS_LOW_ATK], data);
  assert.ok(b1089.fighters[1].statuses.length >= 1, 'SE 1089 inflicts random statuses on foe attack');

  // SE 2479 (29361): foe < 30% HP nullifies foe positive priority
  let b2479 = makeBattle(
    cleanCfg(3407, {soul: {mode: 'off'}, stats: {hp: 1800, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 606},
  );
  b2479 = stepBattle(b2479, [29361, WAIT], data);
  b2479.fighters[1].hp = 500; // 25% < 30%
  assert.equal(has2479FoeLowHpPriorityBlock(b2479.fighters[1], b2479.fighters[0]), true);

  // SE 2480 / 2483 / 2484 / 2485 / 2486 (38408 王·祭炼昭灼)
  let b38408 = makeBattle(
    cleanCfg(3407, {soul: {mode: 'off'}, stats: {hp: 1800, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 607},
  );
  b38408.fighters[1].shield = 500;
  b38408.fighters[1].barrier = 500;
  b38408.fighters[0].moves[0].pp = 1;
  b38408 = stepBattle(b38408, [38408, WAIT], data);
  assert.equal(b38408.fighters[1].shield, 0, 'SE 2485 clears foe shield');
  assert.equal(b38408.fighters[1].barrier, 0, 'SE 2485 clears foe barrier');
  assert.ok(b38408.fighters[1].statuses.length >= 2, 'SE 2485 inflicts dual statuses after clearing shield+barrier');

  // SE 2487 (average marks on non-KO) & SE 2481 (KO records groups -> applies statuses & drains on foe switch-in)
  let b38409 = makeBattle(
    cleanCfg(3407, {soul: {mode: 'off'}, stats: {hp: 1800, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    {team: [dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}), dummyCfg(4995, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}})]},
    {seed: 608},
  );
  b38409.fighters[0].traitState ??= {};
  b38409.fighters[0].traitState.glJiujie = 3;
  b38409.fighters[0].traitState.glBailian = 1;
  b38409 = stepBattle(b38409, [38409, WAIT], data);
  assert.equal(gelaonsiJiujieLayers(b38409.fighters[0]), 2, 'SE 2487 averages 3 & 1 -> 2');
  assert.equal(gelaonsiBailianLayers(b38409.fighters[0]), 2, 'SE 2487 averages 3 & 1 -> 2');
  assert.equal(gelaonsiGroups(b38409.fighters[0]), 2);

  // Now KO foe -> gl2481EntryGroups = 2 -> switch in teammate takes 20% drain & 束缚(14) + 麻痹(5)
  b38409.fighters[1].hp = 10;
  b38409 = stepBattle(b38409, [38409, WAIT], data);
  assert.equal(b38409.sideState[1].gl2481EntryGroups, 2);
  b38409 = stepBattle(b38409, [null, {type: 'switch', slot: 1}], data);
  assert.equal(b38409.fighters[1].hp, 1600, 'SE 2481 drains 20% of 2000 = 400 HP on foe switch-in');
  assert.ok(b38409.fighters[1].statuses.some(s => s.id === 14), 'SE 2481 inflicts 束缚(14)');
  assert.ok(b38409.fighters[1].statuses.some(s => s.id === 5), 'SE 2481 inflicts 麻痹(5)');
});

// ============================================================================
// 7. #4622 希拓 (effectIcon:1829)
// ============================================================================

test('4622 希拓: 烧伤封回血+战意真伤 / 场下火系加速叠战意 / 10层永久命运庇护(全>0抗100%, otherPct=0) / 粉伤减免', () => {
  const entry4622 = rosterById.get(4622);
  const peak4622 = buildPeakFighterConfig(entry4622, entry4622.monster);
  assert.deepEqual(peak4622.equipment.gems, {37218: 1800016, 28659: 1800016, 28660: 1800016});

  let b = makeBattle(
    {
      team: [
        cleanCfg(4622, {
          stats: {hp: 1500, atk: 550, def: 400, spAtk: 250, spDef: 400, spd: 400},
          resistance: peak4622.resistance, // primary 8 (55%), secondary 6 (18%), otherPct 5%
        }),
        dummyCfg(3407), // electric/fire (fire-type!)
        dummyCfg(4622), // myth/fire (fire-type!)
      ],
    },
    {team: [dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}})]},
    {seed: 701, maxRounds: 15},
  );

  // Round 1: turnStart 100% burns foe; turnEnd gains 2 + 2 bench fire = 4 will
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.ok(b.fighters[1].statuses.some(s => s.id === 3), '4622 turnStart inflicts 烧伤(3) on foe');
  assert.equal(xituoBlocksFoeHeal(b.fighters[1], b), true, 'burned foe is heal-blocked while 4622 alive');
  assert.equal(xituoWillLayers(b.fighters[0]), 4, '2 base + 2 bench fire allies = 4 will layers');
  assert.equal(xituoPinkDamageScale(b.fighters[0], 'fixed', b), 0.84, '4 layers = 16% fixed/percent dmg reduction');
  assert.equal(xituoHasDestinyShelter(b.fighters[0]), false);

  // Round 2: foe burned takes 4 * 10 = 40 true dmg (plus burn tick); will 4 -> 8
  const foeHpR1 = b.fighters[1].hp;
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(xituoWillLayers(b.fighters[0]), 8);
  assert.ok(b.fighters[1].hp < foeHpR1, 'foe takes will*10 true damage at turn end');

  // Round 3: will 8 -> 12 (>= 10) -> permanent 命运庇护!
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(xituoWillLayers(b.fighters[0]), 12);
  assert.equal(xituoHasDestinyShelter(b.fighters[0]), true, 'will >= 10 grants permanent 命运庇护');

  // Verify 命运庇护 boosts primary(8)/secondary(6) to 100% and zeroes otherPct (e.g. 麻痹 id 5 -> 0%)
  assert.equal(statusResistancePct(b.fighters[0], 8), 100, '命运庇护 elevates >0 primary status resist to 100%');
  assert.equal(statusResistancePct(b.fighters[0], 6), 100, '命运庇护 elevates >0 secondary status resist to 100%');
  assert.equal(statusResistancePct(b.fighters[0], 5), 0, '命运庇护 zeroes otherPct status resist');

  // Verify actual applyStatusResult respects 命运庇护 (status 8 always blocked even with rng=0.99)
  const blockedRes = applyStatusResult(b.fighters[0], 8, null, () => {}, b.fighters[1], () => 0.99);
  assert.equal(blockedRes.succeeded, false, '命运庇护 100% resists primary status 8');
});

test('4622 技能副作用: SE 1287 吸强成功减下次攻伤50% 与 SE 2126 技能无效消回合消强并焚烬', () => {
  let b = makeBattle(
    cleanCfg(4622, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 550, def: 400, spAtk: 250, spDef: 400, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 702},
  );
  // SE 1287: steal foe stat-up -> next 1 incoming attack -50%
  b.fighters[1].stages.atk = 2;
  b = stepBattle(b, [37218, WAIT], data);
  assert.equal(b.fighters[1].stages.atk, 0, 'SE 1287 steals foe stat-up');
  assert.equal(b.fighters[0].stages.atk, 2, 'SE 1287 transfers stat-up to self');
  assert.ok(b.fighters[0].effects.some(e => e.id === 1287 && e.spec?.pct === 50));

  // SE 2126: voided -> clears foe round & stat-up + inflicts 焚烬(20)
  grantDummyTurnEffect(b.fighters[1], 4);
  b.fighters[1].stages.def = 2;
  b.fighters[0]._nextSkillNegated = true;
  b = stepBattle(b, [37218, WAIT], data);
  assert.equal(b.fighters[1].stages.def, 0, 'SE 2126 clears foe stat-up on voided');
  assert.equal(b.fighters[1].effects.some(e => e.id === 9991), false, 'SE 2126 clears foe round effects on voided');
  assert.ok(b.fighters[1].statuses.some(s => s.id === 20), 'SE 2126 inflicts 焚烬(20) on voided');
});

// ============================================================================
// 8. #4761 琉梦 (effectIcon:1972)
// ============================================================================

test('4761 琉梦: 希望之花种植(瞬杀+危机感) / 成长转化永久「希望」(免秒杀/-25%三伤/首控消回合) / 被秒杀摧毁清敌全PP', () => {
  // Side 1 has 2 shunsha spirits => initial crisis = 1 + 2 = 3
  let b = makeBattle(
    {team: [cleanCfg(4761, {stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 400}}), dummyCfg(4995)]},
    {team: [dummyCfg(4126, {characteristic: 'shunsha'}), dummyCfg(4995, {characteristic: 'shunsha'})]},
    {seed: 801, maxRounds: 20},
  );
  assert.equal(liumengHasHopeFlower(b, 0), true);
  assert.equal(liumengCrisis(b, 0), 3, 'base 1 + 2 foe shunsha = crisis 3');

  // Round 1: flower grows by crisis * 2 = 6
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(b.sideState[0].liumengHopeFlowerGrowth, 6);

  // Set growth to 96 -> next turn reaches 100 and transforms into permanent team 「希望」
  b.sideState[0].liumengHopeFlowerGrowth = 96;
  b = stepBattle(b, [WAIT, WAIT], data);
  assert.equal(liumengHasHopeFlower(b, 0), false);
  assert.equal(liumengHasHope(b, 0), true, 'growth 100 transforms flower into permanent team 希望');

  // Team 「希望」 ① immune instant-kill via interceptInstantKill
  assert.equal(interceptInstantKill(b, b.fighters[1], b.fighters[0], () => {}), true, '希望 intercepts instant-kill');

  // Team 「希望」 ③ first status each round clears foe round effects (live via 4622 turnStart burn)
  let bHopeClear = makeBattle(
    {team: [cleanCfg(4761, {soul: {mode: 'off'}})]},
    {team: [cleanCfg(4622)]},
    {seed: 802},
  );
  bHopeClear.sideState[0].liumengHopeActive = true;
  grantDummyTurnEffect(bHopeClear.fighters[1], 4);
  bHopeClear = stepBattle(bHopeClear, [WAIT, WAIT], data);
  assert.equal(bHopeClear.fighters[1].effects.some(e => e.id === 9991), false, '希望 clears foe round effects on first status inflicted');

  // Instant-kill defeat while flower active destroys flower & zeroes killer's all PP
  const bKill = makeBattle(
    {team: [cleanCfg(4761), dummyCfg(4995)]},
    {team: [dummyCfg(4126)]},
    {seed: 803},
  );
  assert.equal(liumengHasHopeFlower(bKill, 0), true);
  assert.equal(liumengOnInstantKillDefeat(bKill, 0, bKill.fighters[1]), true);
  assert.equal(liumengHasHopeFlower(bKill, 0), false);
  assert.equal(liumengHopeFlowerDestroyed(bKill, 0), true);
  assert.ok(bKill.fighters[1].moves.every(m => m.pp === 0), 'destroying flower zeroes all killer move PP');
});

test('4761 琉梦: 登场1回合免弹异常与未触发回1/3体 / 互克双触发(先+1+全技回1PP + 受攻-50%)', () => {
  // Entry heal when no status immunity triggered (validates battle-start round-0 entry fix!)
  let bHeal = makeBattle(
    cleanCfg(4761, {stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 400}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 804},
  );
  bHeal.fighters[0].hp = 900;
  bHeal = stepBattle(bHeal, [WAIT, WAIT], data);
  assert.equal(bHeal.fighters[0].hp, 1400, 'lead 4761 not hit by status on Round 1 heals floor(1500/3)=500');

  // Entry reflect status triggered (vs 4622 turnStart burn) -> reflects burn & skips 1/3 heal
  let bRefl = makeBattle(
    cleanCfg(4761, {stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 400}}),
    cleanCfg(4622, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 805},
  );
  bRefl.fighters[0].hp = 900;
  bRefl = stepBattle(bRefl, [WAIT, WAIT], data);
  assert.equal(bRefl.fighters[0].statuses.length, 0, 'entry reflectStatus blocks 4622 burn');
  assert.ok(bRefl.fighters[1].statuses.some(s => s.id === 3), 'entry reflectStatus reflects burn back to 4622');
  assert.equal(bRefl.fighters[0].hp, 900, 'skip 1/3 heal when entry immunity was triggered');

  // Mutual type counter: 4761 vs 5000 (1.5x vs 1.5x) => BOTH self-counter (+1 PP, +1 prio) AND foe-counter (-50% incoming atk)
  assert.equal(effectiveness(monById.get(4761).Type, monById.get(5000).Type, data), 1.5);
  assert.equal(effectiveness(monById.get(5000).Type, monById.get(4761).Type, data), 1.5);
  let bMut = makeBattle(
    cleanCfg(4761, {stats: {hp: 2000, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 200}}),
    dummyCfg(5000, {moveIds: [31140, 25678, 31141, 25679, 31143], stats: {hp: 2000, atk: 300, def: 400, spAtk: 500, spDef: 400, spd: 500}}),
    {seed: 806},
  );
  let bNoSoul = makeBattle(
    cleanCfg(4761, {soul: {mode: 'off'}, stats: {hp: 2000, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 200}}),
    dummyCfg(5000, {moveIds: [31140, 25678, 31141, 25679, 31143], stats: {hp: 2000, atk: 300, def: 400, spAtk: 500, spDef: 400, spd: 500}}),
    {seed: 806},
  );
  bMut.fighters[0].moves[1].pp = 2; // non-used slot to verify +1 PP from mutual counter (avoid PP potion WAIT)
  bMut = stepBattle(bMut, [37928, 31143], data);
  bNoSoul = stepBattle(bNoSoul, [37928, 31143], data);
  assert.equal(bMut.fighters[0].moves[1].pp, 3, 'mutual counter restores +1 PP to 4761 moves');
  assert.equal(bMut.fighters[0].traitState.liumengSelfCounterRound, 1);
  assert.equal(bMut.fighters[0].traitState.liumengFoeCounterRound, 1);
  assert.ok(bMut.fighters[0].hp > bNoSoul.fighters[0].hp, 'mutual counter -50% incoming dmg must leave 4761 healthier');
});

test('4761 技能副作用: SE 2304 无效控/封属重触登场 / SE 2305 献祭+危机感或10层魔王咒怨(免控!) / SE 2200/1687/2173/2158/1785/2302', () => {
  // SE 2304 (37929 倒错之呓语): voided clears foe round, tries crisis control statuses; failed -> blockStatus & retrigger entry
  let b2304 = makeBattle(
    cleanCfg(4761, {stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 500}}),
    dummyCfg(4126, {characteristic: 'shunsha', stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 807},
  );
  // crisis = 2; give foe plain status immune (id 48) with origin='trait' so it isn't cleared by clearRound -> both controls fail!
  b2304.fighters[1].effects.push({id: 48, kind: 'turn', turns: 4, hits: null, shield: null, bind: 'self', origin: 'trait'});
  b2304.fighters[0]._nextSkillNegated = true;
  b2304 = stepBattle(b2304, [37929, WAIT], data);
  const fx2304 = b2304.fighters[1].effects.find(e => e.id === 2304 && e.spec?.op === 'blockStatus');
  assert.ok(fx2304, 'SE 2304 fallback applies blockStatus when control statuses fail');
  assert.ok(b2304.fighters[0].effects.some(e => e.id === 1972 && e.reflectStatus === true), 'SE 2304 retriggers entry reflectStatus');

  // SE 2305 (37930 无觉之长梦) Branch A: flower alive -> sacrifices HP to 0 for +1 crisis (once per battle!)
  let b2305A = makeBattle(
    {team: [cleanCfg(4761), dummyCfg(4995)]},
    {team: [dummyCfg(4126)]},
    {seed: 808},
  );
  assert.equal(liumengCrisis(b2305A, 0), 1);
  b2305A = stepBattle(b2305A, [37930, WAIT], data);
  assert.equal(b2305A.fighters[0].hp, 0, 'SE 2305 sacrifices all HP when flower alive');
  assert.equal(liumengCrisis(b2305A, 0), 2, 'SE 2305 raises crisis by +1');
  assert.equal(b2305A.liumeng2305Used, true, 'SE 2305 marks once-per-battle flag');

  // SE 2305 Branch B: flower destroyed -> gains 10 layers devilCurse -> grants CONTROL IMMUNITY on 4761!
  let b2305B = makeBattle(
    {team: [cleanCfg(4761), dummyCfg(4995)]},
    {team: [dummyCfg(4126)]},
    {seed: 809},
  );
  liumengOnInstantKillDefeat(b2305B, 0, b2305B.fighters[1]);
  assert.equal(liumengHopeFlowerDestroyed(b2305B, 0), true);
  b2305B = stepBattle(b2305B, [37930, WAIT], data);
  assert.equal(devilCurseLayers(b2305B.fighters[0]), 10, 'SE 2305 grants 10 layers 魔王咒怨 when flower destroyed');
  assert.equal(STATUS_DEFS[8].control, true);
  assert.equal(traitBlocks(b2305B.fighters[0], b2305B.fighters[1], b2305B, 'status', 8), true, '10 layers 魔王咒怨 grants control immunity on 4761');
  assert.equal(traitBlocks(b2305B.fighters[0], b2305B.fighters[1], b2305B, 'status', 3), false, '魔王咒怨 only blocks control statuses, not non-control burn');

  // SE 2200 (37928): inflicts 睡眠(8) on both; if either fails (self immune), inflicts fallback status on foe
  let b2200 = makeBattle(
    cleanCfg(4761, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 810},
  );
  grantPlainStatusImmune(b2200.fighters[0], 3);
  b2200 = stepBattle(b2200, [37928, WAIT], data);
  assert.ok(b2200.fighters[1].statuses.length >= 1, 'SE 2200 inflicts status on foe (plus fallback when self immune)');

  // SE 1687 + 2173 + 2158 (29055 怀晦之亟盼)
  let b29055 = makeBattle(
    cleanCfg(4761, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 500}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}}),
    {seed: 811},
  );
  b29055.fighters[1].statuses.push({id: 3, turns: 3});
  b29055 = stepBattle(b29055, [29055, WAIT], data);
  assert.ok(b29055.fighters[0].effects.some(e => e.id === 1687 && e.spec?.op === 'immuneReflectControl'), 'SE 1687 grants immuneReflectControl');
  assert.equal(b29055.fighters[1].moves.filter(m => m.pp === 0).length, 1, 'SE 2173 zeroes 1 foe move PP per transferred status');
  assert.equal(b29055.fighters[0].statuses.length, 0, 'SE 2158 cures self statuses');
  assert.ok(b29055.fighters[1].statuses.length >= 1, 'SE 2158 inflicts status on foe after curing self');

  // SE 1785 (29056 绝念之先驱): drain 1/3 + when full HP heals bench allies 100 HP
  let b1785 = makeBattle(
    {team: [cleanCfg(4761, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 500}}), dummyCfg(4995, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}})]},
    {team: [dummyCfg(4126, {stats: {hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200}})]},
    {seed: 812},
  );
  b1785.teams[0][1].hp = 1000;
  b1785 = stepBattle(b1785, [29056, WAIT], data);
  b1785 = stepBattle(b1785, [37928, WAIT], data);
  assert.equal(b1785.teams[0][1].hp, 1100, 'SE 1785 heals bench ally +100 HP when 4761 is full HP');

  // SE 2302 (37929 倒错之呓语): +1 priority per foe move with PP < 3
  let b2302 = makeBattle(
    cleanCfg(4761, {soul: {mode: 'off'}, stats: {hp: 1500, atk: 250, def: 450, spAtk: 500, spDef: 450, spd: 100}}),
    dummyCfg(4126, {stats: {hp: 2000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600}}),
    {seed: 813},
  );
  b2302.fighters[1].moves[0].pp = 2;
  b2302.fighters[1].moves[1].pp = 1;
  b2302 = stepBattle(b2302, [37929, URANUS_PRIO3], data);
  const idx4761 = b2302.events.findIndex(e => e.text?.includes('倒错之呓语'));
  const idxFoe = b2302.events.findIndex(e => e.side === 1 && e.moveId === URANUS_PRIO3);
  assert.ok(idx4761 >= 0 && (idxFoe < 0 || idx4761 < idxFoe), 'SE 2302 bonus priority lets slower 4761 outspeed +3 prio foe');
});

// ============================================================================
// 9. 6v6 Smoke Battle featuring all 8 Batch 12 spirits
// ============================================================================

test('Batch 12: 6v6 完整实测冒烟对局（8 只新精灵全出场 + 固定顶配构筑，零异常且全员 HP/PP 有限合法）', () => {
  const side0Ids = [4749, 3291, 4732, 4942, 4586, 3407];
  const side1Ids = [4622, 4761, 4186, 5000, 3311, 4950];
  const buildTeam = (ids) => ids.map(id => {
    const entry = rosterById.get(id);
    return buildPeakFighterConfig(entry, entry.monster);
  });

  let battle = makeBattle(
    {team: buildTeam(side0Ids)},
    {team: buildTeam(side1Ids)},
    {seed: 1212, maxRounds: 40},
  );

  const pickAction = (state, side, turn) => {
    if (state.pendingSwitch?.[side]) {
      const aliveSlot = state.teams[side].findIndex((m, idx) => idx !== state.active[side] && m.hp > 0);
      return aliveSlot >= 0 ? {type: 'switch', slot: aliveSlot} : null;
    }
    if (state.pendingSwitch?.[0] || state.pendingSwitch?.[1]) return null;
    const f = state.fighters[side];
    if (turn % 5 === 4 && !isSwitchBlocked(f, state)) {
      const nextSlot = state.teams[side].findIndex((m, idx) => idx !== state.active[side] && m.hp > 0);
      if (nextSlot >= 0) return {type: 'switch', slot: nextSlot};
    }
    const usable = f.moves.filter(sl => sl.pp > 0 || kongyuanIgnoresPpForMove(f, sl, state));
    if (usable.length === 0) return WAIT;
    return usable[turn % usable.length].id;
  };

  for (let t = 0; t < 25 && !battle.result; t++) {
    const a0 = pickAction(battle, 0, t);
    const a1 = pickAction(battle, 1, t);
    battle = stepBattle(battle, [a0, a1], data);

    for (let s = 0; s < 2; s++) {
      for (const m of battle.teams[s]) {
        assert.ok(Number.isFinite(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${m.name} invalid hp=${m.hp}/${m.maxHp}`);
        assert.ok(Number.isFinite(m.maxHp) && m.maxHp > 0, `${m.name} invalid maxHp=${m.maxHp}`);
        for (const sl of m.moves) {
          assert.ok(Number.isFinite(sl.pp) && sl.pp >= 0, `${m.name} move ${sl.id} invalid pp=${sl.pp}`);
        }
      }
    }
  }
  assert.ok(battle.round >= 5, `smoke battle should progress smoothly (reached round ${battle.round})`);
});

test('SE 2532 offFieldDmgTaken: 阿克希亚(4942 冰凌·拥天) & 帝皇铠甲(4930 帝皇降魔歼灭斩) 场下受伤害累加与武心婵防护', () => {
  // 1) 天启帝君(3550)切入触发「帝君之罚」扣敌方 5 只后场 1/3 体力 -> sideState[1].offFieldDmgTaken 累加
  //    随后 4942 冰凌·拥天(29444 / SE 2532 [260,260,100]) 直接汲取 100% 血量秒杀满血天启帝君（穿透帝君之御与抗性）并回复己方场下
  const tianqiEntry = rosterById.get(3550);
  const tianqiCfg = buildPeakFighterConfig(tianqiEntry, tianqiEntry.monster);
  tianqiCfg.stats = {...tianqiCfg.stats, hp: 1050, spd: 200};

  const akeTeam = [
    cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1000, atk: 250, def: 400, spAtk: 500, spDef: 400, spd: 600}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
  ];

  let bAke = makeBattle(
    {team: [dummyCfg(4126, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}), tianqiCfg]},
    {team: akeTeam},
    {seed: 25321, maxRounds: 10},
  );
  assert.equal(bAke.sideState?.[1]?.offFieldDmgTaken ?? 0, 0, 'opening offFieldDmgTaken starts at 0');

  // Side 0 voluntarily switches into 天启帝君 (slot 1); Side 1 waits
  bAke = stepBattle(bAke, [{type: 'switch', slot: 1}, WAIT], data);
  const expectedOffDmg = 5 * Math.floor(1000 / 3); // 5 * 333 = 1665
  assert.equal(
    bAke.sideState?.[1]?.offFieldDmgTaken,
    expectedOffDmg,
    `天启帝君登场帝君之罚应累加敌方 offFieldDmgTaken=${expectedOffDmg}`,
  );
  assert.equal(bAke.teams[1][1].hp, 1000 - 333, '敌方后场应真实掉血 333');

  // Side 1 阿克希亚 uses 冰凌·拥天 (29444): floor(1665/260)*260 = 1560, capped at 100% of 1050 = 1050 -> OHKO 天启帝君!
  bAke = stepBattle(bAke, [WAIT, 29444], data);
  assert.equal(bAke.teams[0][1].hp, 0, '冰凌·拥天 SE 2532 应穿透帝君之御与抗性，100% 满额汲取秒杀天启帝君');
  assert.equal(bAke.teams[1][1].hp, 1000, 'SE 2532 汲取体力应回复己方后场精灵至满血');

  // 2) 帝皇铠甲 (4930) 帝皇降魔歼灭斩 (38485 / SE 2532 [100,100,50]): 上限 50% 目标最大体力
  const empEntry = rosterById.get(4930);
  const empCfg = buildPeakFighterConfig(empEntry, empEntry.monster);
  empCfg.soul = {mode: 'off'};
  empCfg.stats = {...empCfg.stats, hp: 1200, atk: 100, spAtk: 100, spd: 600};
  const empTeam = [
    empCfg,
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
    dummyCfg(4995, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}),
  ];
  const tianqiCfg2 = buildPeakFighterConfig(tianqiEntry, tianqiEntry.monster);
  tianqiCfg2.stats = {...tianqiCfg2.stats, hp: 1200, def: 1000, spDef: 1000, spd: 100};

  let bEmp = makeBattle(
    {team: [dummyCfg(4126, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}), tianqiCfg2]},
    {team: empTeam},
    {seed: 25322, maxRounds: 10},
  );
  bEmp = stepBattle(bEmp, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(bEmp.sideState?.[1]?.offFieldDmgTaken, 2 * 333, '帝皇铠甲侧应累加 2 只后场受伤害 666');
  const hpBeforeEmp = bEmp.fighters[0].hp;
  bEmp = stepBattle(bEmp, [WAIT, 38485], data);
  // floor(666/100)*100 = 600, cap = 50% of 1200 = 600 -> drains at least 600 (plus attack damage) and heals bench to full
  assert.ok(bEmp.fighters[0].hp <= hpBeforeEmp - 600, `帝皇降魔歼灭斩 SE 2532 应至少汲取 600 体力 (after=${bEmp.fighters[0].hp})`);
  assert.equal(bEmp.teams[1][1].hp, 1000, '帝皇降魔歼灭斩 SE 2532 应回复己方场下精灵体力');

  // 3) 武心婵 (4500) 场下保护时，后场不掉血 -> offFieldDmgTaken 必须为 0
  const wuxinEntry = rosterById.get(4500);
  const wuxinCfg = buildPeakFighterConfig(wuxinEntry, wuxinEntry.monster);
  let bProt = makeBattle(
    {team: [dummyCfg(4126, {stats: {hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 200}}), tianqiCfg]},
    {team: [cleanCfg(4942, {soul: {mode: 'off'}, stats: {hp: 1000, atk: 250, def: 400, spAtk: 500, spDef: 400, spd: 600}}), wuxinCfg]},
    {seed: 25323, maxRounds: 10},
  );
  bProt = stepBattle(bProt, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(bProt.sideState?.[1]?.offFieldDmgTaken ?? 0, 0, '武心婵场下保护生效时，offFieldDmgTaken 应保持为 0');
});
