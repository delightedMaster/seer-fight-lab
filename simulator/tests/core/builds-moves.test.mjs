// Consolidated test suite: default-moves.test.mjs, special-builds.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {defaultRegularMoveIds, hasSelfStatBoost, inflictsOpponentAbnormal, extractLearnable, LOW_POWER_STATUS_ATTACK_THRESHOLD, preferredAttackStatIndex, pickSelfBuff, selfStageBoosts, pickLatestLearned} from '../../default-moves.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {createBattle, stepBattle} from '../../engine.mjs';
import {metaBatch4BBlocks} from '../../traits/meta-ops-b4b.mjs';
import {resolveTianwuCategory} from '../../effects/meta-batch4b.mjs';
import {defaultCharacteristicFor} from '../../equipment/index.mjs';
import {FIGHTER_DIM} from '../../../rl/encoder.mjs';
import {MINTMARKS_HOLY_WAR_ALPHA, MINTMARKS_SPECIAL_ALPHA, MINTMARKS, mintmarkById, buildPresetStats, PEAK_ACCOUNT_BONUS} from '../../stat-presets.mjs';
import {ARCHETYPE_IDS, BUILD_ARCHETYPES, ALLOWED_ARCHETYPES_BY_ID, GOGGLES_DEFAULT, SUIT_POOL, TITLE_POOL, allowedArchetypesFor, defaultArchetypeFor, buildPeakFighterConfig, sampleTeamBuildConfigs} from '../../../rl/builds.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';

describe('default-moves', () => {
function miniData(moves, monster) {
  return {
    moves,
    types: [{ id: 1, en: ['grass'] }, { id: 2, en: ['water'] }],
    relations: [
      { type: 'grass', Opponent: [{ type: 'water', multiple: 2 }] },
      { type: 'water', Opponent: [{ type: 'grass', multiple: 0.5 }] },
    ],
    effects: [{ id: 4, argsNum: 3, info: '能力' }, { id: 15, argsNum: 1, info: '睡眠' }],
    monsters: [monster],
  };
}

test('hasSelfStatBoost and inflictsOpponentAbnormal detect effect shapes', () => {
  const boost = { ID: 1, Category: 4, Power: 0, SideEffect: [4], SideEffectArg: [0, 100, 2], MaxPP: 10 };
  const sleep = { ID: 2, Category: 4, Power: 0, SideEffect: [15], SideEffectArg: [100], MaxPP: 10 };
  assert.ok(hasSelfStatBoost(boost));
  assert.ok(!hasSelfStatBoost(sleep));
  assert.ok(inflictsOpponentAbnormal(sleep));
});

test('defaultRegularMoveIds fills four role slots on a synthetic kit', () => {
  const monster = {
    ID: 1,
    DefName: '测试',
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    HP: 100,
    Def: 80,
    SpDef: 80,
    Spd: 100,
    LearnableMoves: {
      Move: [
        { ID: 101, LearningLv: 1 },
        { ID: 102, LearningLv: 20 },
        { ID: 103, LearningLv: 30 },
        { ID: 104, LearningLv: 40 },
        { ID: 105, LearningLv: 50 },
        { ID: 106, LearningLv: 60 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 101, Name: '重击', Category: 1, Power: 90, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 102, Name: '强化', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [4], SideEffectArg: [0, 100, 2] },
      { ID: 103, Name: '催眠', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [100] },
      { ID: 104, Name: '先手', Category: 2, Power: 40, Priority: 1, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 105, Name: '备用', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 106, Name: '最新', Category: 2, Power: 5, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  const ids = defaultRegularMoveIds(monster, data);
  assert.deepEqual(ids, [101, 102, 103, 104]);
});

test('LOW_POWER_STATUS_ATTACK_THRESHOLD is 30', () => {
  assert.equal(LOW_POWER_STATUS_ATTACK_THRESHOLD, 30);
});

test('self buff slot prefers boost to higher base attack stat', () => {
  const monster = {
    ID: 20,
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 501, LearningLv: 1 },
        { ID: 502, LearningLv: 40 },
        { ID: 503, LearningLv: 50 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 501, Name: '攻', Category: 1, Power: 50, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 502,
        Name: '物攻舞',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 2],
      },
      {
        ID: 503,
        Name: '铁壁',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [1, 100, 2],
      },
    ],
    monster
  );
  assert.equal(preferredAttackStatIndex(monster), 0);
  assert.deepEqual(defaultRegularMoveIds(monster, data), [501, 502, 503]);
});

test('buff and abnormal slots pick latest-learned among qualifiers, not strongest', () => {
  const monster = {
    ID: 22,
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 701, LearningLv: 1 },
        { ID: 702, LearningLv: 50 },
        { ID: 703, LearningLv: 60 },
        { ID: 704, LearningLv: 70 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 701, Name: '攻', Category: 1, Power: 40, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 702,
        Name: '弱物攻',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 1],
      },
      {
        ID: 703,
        Name: '强物攻',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 3],
      },
      {
        ID: 704,
        Name: '催眠晚',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [15],
        SideEffectArg: [100],
      },
    ],
    monster
  );
  const ordered = [{ id: 704, level: 70 }, { id: 703, level: 60 }, { id: 702, level: 50 }, { id: 701, level: 1 }];
  const moves = data.moves;
  const chosen = new Set([701]);
  assert.equal(pickSelfBuff(moves, monster, chosen, ordered).ID, 703);
  assert.equal(pickLatestLearned(moves.filter((m) => inflictsOpponentAbnormal(m)), ordered).ID, 704);
});

test('self buff falls back to any self boost when preferred stat has none', () => {
  const monster = {
    ID: 21,
    Type: 1,
    Atk: 80,
    SpAtk: 120,
    LearnableMoves: {
      Move: [
        { ID: 601, LearningLv: 1 },
        { ID: 602, LearningLv: 30 },
        { ID: 603, LearningLv: 40 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 601, Name: '特攻', Category: 2, Power: 80, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 602,
        Name: '剑舞',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 2],
      },
      {
        ID: 603,
        Name: '虚张',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [1, 100, 2],
      },
    ],
    monster
  );
  assert.equal(preferredAttackStatIndex(monster), 2);
  assert.equal(selfStageBoosts(data.moves[1], 2).preferred, 0);
  assert.deepEqual(defaultRegularMoveIds(monster, data), [601, 603, 602]);
});

test('abnormal slot prefers status-category inflict over low-power attack', () => {
  const monster = {
    ID: 10,
    Type: 1,
    Atk: 100,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 301, LearningLv: 1 },
        { ID: 302, LearningLv: 10 },
        { ID: 303, LearningLv: 20 },
        { ID: 304, LearningLv: 30 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 301, Name: '攻', Category: 1, Power: 50, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 302, Name: '强', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [4], SideEffectArg: [0, 100, 2] },
      { ID: 303, Name: '催眠', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [100] },
      { ID: 304, Name: '弱异常', Category: 2, Power: 15, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [30] },
    ],
    monster
  );
  assert.deepEqual(defaultRegularMoveIds(monster, data), [301, 302, 303, 304]);
});

test('abnormal slot skips high-power inflict and uses latest-learned fallback', () => {
  const monster = {
    ID: 11,
    Type: 1,
    Atk: 100,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 401, LearningLv: 1 },
        { ID: 402, LearningLv: 50 },
        { ID: 403, LearningLv: 60 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 401, Name: '攻', Category: 1, Power: 90, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 402, Name: '齿突类', Category: 1, Power: 60, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [5] },
      { ID: 403, Name: '补位', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  assert.deepEqual(defaultRegularMoveIds(monster, data), [401, 403, 402]);
});

test('missing slot falls back to highest learning level move', () => {
  const monster = {
    ID: 2,
    DefName: '测试2',
    Type: 1,
    Atk: 50,
    SpAtk: 120,
    HP: 100,
    Def: 80,
    SpDef: 80,
    Spd: 100,
    LearnableMoves: { Move: [{ ID: 201, LearningLv: 1 }, { ID: 202, LearningLv: 99 }] },
  };
  const data = miniData(
    [
      { ID: 201, Name: '特攻', Category: 2, Power: 80, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 202, Name: '高等级', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  const ids = defaultRegularMoveIds(monster, data);
  assert.equal(ids[0], 201);
  assert.equal(ids[1], 202);
});

test('real data: 布布花 and 巴鲁斯 default kits', () => {
  const root = process.env.SEER_DATA_DIR;
  if (!root) return;
  const data = loadData({ dataRoot: root });
  const names = (ids) => ids.map((id) => data.moves.find((m) => m.ID === id).Name);
  const bubuhua = data.monsters.find((m) => m.ID === 3);
  const barbus = data.monsters.find((m) => m.ID === 6);
  const a = defaultRegularMoveIds(bubuhua, data);
  const b = defaultRegularMoveIds(barbus, data);
  assert.equal(a.length, 4);
  assert.equal(b.length, 4);
  assert.deepEqual(names(a), ['舍身撞击', '诅咒', '飞叶风暴', '超级吸取']);
  assert.deepEqual(names(b), ['高压水枪', '虚张声势', '漩涡', '水流喷射']);
  assert.ok(extractLearnable(bubuhua).length > 0);
});
});

describe('special-builds', () => {
const dataRoot = defaultDataRoot();
const data = loadData({dataRoot});
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map((r, idx) => [r.id, {entry: r, idx}]));

function makeRng(seed = 20261209) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function statsEqual(a, b) {
  return a.hp === b.hp
    && a.atk === b.atk
    && a.def === b.def
    && a.spAtk === b.spAtk
    && a.spDef === b.spDef
    && a.spd === b.spd;
}

test('1. 3 颗新刻印数值精准对齐 mintmark.json 且保持 MINTMARKS_HOLY_WAR_ALPHA 不变', () => {
  assert.deepEqual(
    Object.keys(MINTMARKS_HOLY_WAR_ALPHA).sort(),
    ['dian_alpha', 'feng_alpha', 'jue_alpha', 'wu_alpha'],
  );
  for (const m of Object.values(MINTMARKS_HOLY_WAR_ALPHA)) {
    const sum = Object.values(m.bonus).reduce((a, b) => a + b, 0);
    assert.equal(sum, 230);
  }

  const expected = {
    heng_juren_alpha: {wikiPageId: 41317, name: '衡·巨刃α', bonus: {hp: 115, atk: 58, def: 0, spAtk: 0, spDef: 0, spd: 0}},
    wuxian_alpha: {wikiPageId: 42319, name: '圣战之无限α', bonus: {hp: 113, atk: 50, def: 25, spAtk: 50, spDef: 25, spd: 0}},
    jie_alpha: {wikiPageId: 42316, name: '圣战之界α', bonus: {hp: 90, atk: 32, def: 40, spAtk: 0, spDef: 40, spd: 28}},
    zhen_alpha: {wikiPageId: 42317, name: '圣战之阵α', bonus: {hp: 90, atk: 0, def: 40, spAtk: 32, spDef: 40, spd: 28}},
    yanyue_alpha: {wikiPageId: 41325, name: '偃月之云α', bonus: {hp: 95, atk: 0, def: 52, spAtk: 0, spDef: 52, spd: 0}},
  };

  const mintmarkPath = path.join(dataRoot, 'client-decoded', 'mintmark.json');
  const rawMintmarks = fs.existsSync(mintmarkPath)
    ? JSON.parse(fs.readFileSync(mintmarkPath, 'utf8')).data.MintMarks.MintMark
    : null;

  for (const [id, spec] of Object.entries(expected)) {
    const row = MINTMARKS_SPECIAL_ALPHA[id];
    assert.ok(row, `MINTMARKS_SPECIAL_ALPHA missing ${id}`);
    assert.equal(row.id, id);
    assert.equal(row.wikiPageId, spec.wikiPageId);
    assert.equal(row.name, spec.name);
    assert.deepEqual(row.bonus, spec.bonus);
    assert.equal(MINTMARKS[id], row);
    assert.equal(mintmarkById(id), row);
    assert.equal(mintmarkById(spec.wikiPageId), row);

    if (rawMintmarks) {
      const raw = rawMintmarks.find(m => Number(m.ID) === spec.wikiPageId);
      assert.ok(raw, `mintmark.json missing ID ${spec.wikiPageId}`);
      assert.equal(raw.Des, spec.name);
      // Client array order: [Atk, Def, SpAtk, SpDef, Spd, HP]
      const max = raw.MaxAttriValue;
      const ext = raw.ExtraAttriValue;
      const decoded = {
        atk: (max?.[0] ?? 0) + (ext?.[0] ?? 0),
        def: (max?.[1] ?? 0) + (ext?.[1] ?? 0),
        spAtk: (max?.[2] ?? 0) + (ext?.[2] ?? 0),
        spDef: (max?.[3] ?? 0) + (ext?.[3] ?? 0),
        spd: (max?.[4] ?? 0) + (ext?.[4] ?? 0),
        hp: (max?.[5] ?? 0) + (ext?.[5] ?? 0),
      };
      assert.deepEqual(row.bonus, decoded, `${id} (${spec.wikiPageId}) bonus must match mintmark.json`);
    }
  }

  // buildPresetStats recognizes jie_alpha / zhen_alpha and standard bulk uses 3x 圣战盾印
  const mon4677 = rosterById.get(4677).entry.monster;
  const baseNoMark = buildPresetStats(mon4677, {mode: 'pvp', natureId: 'sassy', mintmarkIds: [], evs: {hp: 255, def: 128, spDef: 127}});
  const with3Zhen = buildPresetStats(mon4677, {
    mode: 'pvp',
    natureId: 'sassy',
    mintmarkIds: ['zhen_alpha', 'zhen_alpha', 'zhen_alpha'],
    evs: {hp: 255, def: 128, spDef: 127},
  });
  assert.equal(with3Zhen.hp, baseNoMark.hp + 90 * 3);
  assert.equal(with3Zhen.def, baseNoMark.def + 40 * 3);
  assert.equal(with3Zhen.spDef, baseNoMark.spDef + 40 * 3);
  assert.equal(with3Zhen.atk, baseNoMark.atk);
  assert.equal(with3Zhen.spAtk, baseNoMark.spAtk + 32 * 3);
  assert.equal(with3Zhen.spd, baseNoMark.spd + 28 * 3);
  // Standard bulk uses 3x 圣战体力印 (三渊α / 三鸿α) with 254体/128防/128特防
  assert.deepEqual(BUILD_ARCHETYPES.bulk.resolve(true).mintmarkIds, ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']);
  assert.deepEqual(BUILD_ARCHETYPES.bulk.resolve(false).mintmarkIds, ['hong_alpha', 'hong_alpha', 'hong_alpha']);
  assert.deepEqual(BUILD_ARCHETYPES.atk_spd_atk.resolve(true), {
    evs: {atk: 255, spd: 255}, natureId: 'adamant', mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha'],
  });
  assert.deepEqual(BUILD_ARCHETYPES.atk_hp_hp.resolve(false), {
    evs: {spAtk: 255, hp: 255}, natureId: 'modest', mintmarkIds: ['hong_alpha', 'hong_alpha', 'hong_alpha'],
  });
});

test('2. 3056 圣甲·盖亚与 3637 不灭地威·萨瑞卡在 fixed/random/非法流派下强制锁定 press_def + critPct=0 + 强袭', () => {
  for (const id of [3056, 3637]) {
    assert.deepEqual(allowedArchetypesFor(id), ['press_def']);
    assert.equal(defaultArchetypeFor(id), 'press_def');
    assert.equal(defaultCharacteristicFor(id), 'qiangxi');
    assert.notEqual(defaultCharacteristicFor(id), 'jianying');

    const {entry} = rosterById.get(id);
    assert.deepEqual(entry.archetypes, ['press_def']);

    // Fixed mode default config on roster (includes PEAK_ACCOUNT_BONUS: clan +30 HP & VIP +10 all)
    const expectedFixed = buildPresetStats(entry.monster, {
      mode: 'pvp',
      evs: {atk: 255, hp: 255},
      natureId: 'adamant',
      mintmarkIds: ['heng_juren_alpha', 'heng_juren_alpha', 'heng_juren_alpha'],
      equipment: {suit: 'chenxi_zhixing', goggles: GOGGLES_DEFAULT, title: 'xingguang_zhilv'},
      accountBonus: PEAK_ACCOUNT_BONUS,
    });
    assert.deepEqual(entry.config.stats, expectedFixed, `${id} fixed stats should match 3x 衡·巨刃α + 固执 + 攻体255`);
    assert.equal(entry.config.resistance.critPct, 0, `${id} critPct must be locked to 0`);
    assert.equal(entry.config.resistance.fixedPct, 35, `${id} fixedPct remains 35`);
    assert.equal(entry.config.resistance.percentPct, 35, `${id} percentPct remains 35`);
    assert.equal(entry.config.characteristic, 'qiangxi', `${id} characteristic must be qiangxi`);

    // Illegal archetype specs must fall back to press_def
    for (const badArch of ['bulk', 'atk_spd', 'atk_hp', 'hp_spd', 'star_spec_bulk', 'nonexistent']) {
      const cfg = buildPeakFighterConfig(entry, entry.monster, {archetype: badArch});
      assert.deepEqual(cfg.stats, expectedFixed, `${id} illegal archetype ${badArch} must fall back to press_def`);
      assert.equal(cfg.resistance.critPct, 0, `${id} illegal archetype ${badArch} must still lock critPct=0`);
      assert.equal(cfg.characteristic, 'qiangxi');
    }

    // Verify press_def has strictly lower Def/SpDef than legacy bulk (3x feng_alpha adds +84 Def/SpDef)
    const hypotheticalBulk = buildPresetStats(entry.monster, {
      mode: 'pvp',
      evs: {hp: 255, def: 128, spDef: 127},
      natureId: 'impish',
      mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha'],
      equipment: {suit: 'chenxi_zhixing', goggles: GOGGLES_DEFAULT, title: 'xingguang_zhilv'},
      accountBonus: PEAK_ACCOUNT_BONUS,
    });
    assert.ok(entry.config.stats.def < hypotheticalBulk.def - 100, `${id} press_def must significantly suppress Def`);
    assert.ok(entry.config.stats.spDef < hypotheticalBulk.spDef - 100, `${id} press_def must significantly suppress SpDef`);
  }

  // Normal monster retains default 4 archetypes and critPct=35
  const normalEntry = rosterById.get(4186).entry;
  assert.deepEqual(allowedArchetypesFor(4186), ARCHETYPE_IDS);
  assert.deepEqual(normalEntry.archetypes, ARCHETYPE_IDS);
  assert.equal(normalEntry.config.resistance.critPct, 35);
});

test('3. 4677 星辰万象·天启星魂 3 套专属流派在晨曦与影翼下双攻关系及实战星启/第五技能转化严格生效', () => {
  const {entry} = rosterById.get(4677);
  assert.deepEqual(allowedArchetypesFor(4677), ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']);
  assert.deepEqual(entry.archetypes, ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']);
  assert.ok(allowedArchetypesFor(4677).includes(defaultArchetypeFor(4677)));
  assert.equal(defaultCharacteristicFor(4677), 'jianying');

  // Illegal archetypes fall back to defaultArchetypeFor(4677)
  const defaultCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: defaultArchetypeFor(4677)});
  for (const badArch of ['bulk', 'atk_spd', 'atk_hp', 'hp_spd', 'press_def']) {
    const cfg = buildPeakFighterConfig(entry, entry.monster, {archetype: badArch});
    assert.deepEqual(cfg.stats, defaultCfg.stats, `4677 illegal archetype ${badArch} must fall back to default`);
  }

  const foeEntry = rosterById.get(4186).entry;
  const foeCfg = buildPeakFighterConfig(foeEntry, foeEntry.monster, {
    archetype: 'bulk',
    suit: 'chenxi_zhixing',
    title: 'shenhua',
  });

  for (const suit of SUIT_POOL) {
    for (const title of TITLE_POOL) {
      const specCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_spec_bulk', suit, title});
      const physCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_phys_bulk', suit, title});
      const pureCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_pure_bulk', suit, title});

      // Strict Atk vs SpAtk invariants across all suits & titles
      assert.ok(specCfg.stats.spAtk > specCfg.stats.atk, `4677 star_spec_bulk (${suit}/${title}): spAtk ${specCfg.stats.spAtk} > atk ${specCfg.stats.atk}`);
      assert.ok(physCfg.stats.atk > physCfg.stats.spAtk, `4677 star_phys_bulk (${suit}/${title}): atk ${physCfg.stats.atk} > spAtk ${physCfg.stats.spAtk}`);
      assert.ok(pureCfg.stats.spAtk > pureCfg.stats.atk, `4677 star_pure_bulk (${suit}/${title}): 3x 圣战之阵α spAtk ${pureCfg.stats.spAtk} > atk ${pureCfg.stats.atk}`);
      assert.equal(pureCfg.stats.spAtk - pureCfg.stats.atk, 32 * 3, `4677 star_pure_bulk (${suit}/${title}) spAtk leads atk by exactly 96`);
      assert.ok(pureCfg.stats.def > specCfg.stats.def && pureCfg.stats.spDef > specCfg.stats.spDef, `4677 star_pure_bulk (${suit}/${title}) has higher dual Def`);
      assert.equal(specCfg.stats.atk + specCfg.stats.spAtk, physCfg.stats.atk + physCfg.stats.spAtk, 'star_spec_bulk & star_phys_bulk have identical dual-attack sum');
      assert.equal(specCfg.resistance.critPct, 35);
      assert.equal(physCfg.resistance.critPct, 35);
      assert.equal(pureCfg.resistance.critPct, 35);
    }

    // Live battle verification under both suits (chenxi_zhixing & yingyi_caijue)
    const specCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_spec_bulk', suit, title: 'xingguang_zhilv'});
    const physCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_phys_bulk', suit, title: 'xingguang_zhilv'});
    const pureCfg = buildPeakFighterConfig(entry, entry.monster, {archetype: 'star_pure_bulk', suit, title: 'xingguang_zhilv'});

    // (a) star_spec_bulk: 开局星启单星哲(33)，第五 28810 转特攻(Category 2)且享先制 +1
    const bSpec = createBattle({seed: 701, mode: 'experimental', fighters: [specCfg, structuredClone(foeCfg)]}, data);
    const fSpec = bSpec.fighters[0];
    assert.ok(fSpec.statuses.some(s => s.id === 33), `star_spec_bulk (${suit}) entry must grant 星哲(33)`);
    assert.equal(fSpec.statuses.some(s => s.id === 29), false, `star_spec_bulk (${suit}) entry must NOT grant 星赐(29)`);
    assert.equal(resolveTianwuCategory(fSpec), 2, `star_spec_bulk (${suit}) fifth move 28810 converts to Special(2)`);
    // Make foe much faster (spd=999) and use a priority 0 move; star_spec_bulk's fifth 28810 gets +1 prio from starSoulPrio -> acts FIRST!
    bSpec.fighters[1].stats.spd = 999;
    bSpec.fighters[0].stats.spd = 100;
    const foePrio0Move = bSpec.fighters[1].moves.find(m => {
      const mv = data.moves.find(x => x.ID === m.id);
      return mv && (mv.Priority ?? 0) === 0;
    })?.id ?? bSpec.fighters[1].moves[0].id;
    const bSpec1 = stepBattle(bSpec, [28810, foePrio0Move], data);
    const firstMoveEvent = bSpec1.events.find(e => e.type === 'move' || e.text?.includes('使用'));
    assert.ok(firstMoveEvent?.text?.includes('天启星魂') || bSpec1.events.some(e => e.text?.includes('魂·天忤太虚')), `star_spec_bulk (${suit}) 28810 resolved`);
    // Verify 4677 acted before foe despite 100 vs 999 speed (confirming special priority +1!)
    const starActIdx = bSpec1.events.findIndex(e => e.text?.includes('魂·天忤太虚'));
    const foeActIdx = bSpec1.events.findIndex(e => e.text?.includes(bSpec.fighters[1].name) && e.text?.includes('使用'));
    assert.ok(starActIdx >= 0 && (foeActIdx < 0 || starActIdx < foeActIdx), `star_spec_bulk (${suit}) 28810 (+1 prio) must act before faster prio-0 foe`);

    // (b) star_phys_bulk: 开局星启单星赐(29)，第五 28810 转物攻(Category 1) -> 无先制+1，且触发 starSoulAfterAttack 吸双防 30%
    const bPhys = createBattle({seed: 702, mode: 'experimental', fighters: [physCfg, structuredClone(foeCfg)]}, data);
    const fPhys = bPhys.fighters[0];
    assert.ok(fPhys.statuses.some(s => s.id === 29), `star_phys_bulk (${suit}) entry must grant 星赐(29)`);
    assert.equal(fPhys.statuses.some(s => s.id === 33), false, `star_phys_bulk (${suit}) entry must NOT grant 星哲(33)`);
    assert.equal(resolveTianwuCategory(fPhys), 1, `star_phys_bulk (${suit}) fifth move 28810 converts to Physical(1)`);
    bPhys.fighters[1].stats.spd = 999;
    bPhys.fighters[0].stats.spd = 100;
    const bPhys1 = stepBattle(bPhys, [28810, foePrio0Move], data, undefined, {meanRoll: true});
    const physStarActIdx = bPhys1.events.findIndex(e => e.text?.includes('魂·天忤太虚'));
    const physFoeActIdx = bPhys1.events.findIndex(e => e.text?.includes(bPhys.fighters[1].name) && e.text?.includes('使用'));
    assert.ok(physFoeActIdx >= 0 && physStarActIdx > physFoeActIdx, `star_phys_bulk (${suit}) 28810 (Physical) must NOT get +1 prio over faster foe`);

    // Verify starSoulAfterAttack (30% foe def+spDef drain) and starSoulOutgoing (atk+spAtk dual-attack sum) on converted 28810
    const makePunchBag = () => ({
      monsterId: foeEntry.id,
      moveIds: foeEntry.moveIds.slice(),
      stats: {hp: 5000, atk: 100, def: 400, spAtk: 100, spDef: 400, spd: 50},
      resistance: null,
    });
    const bPhysDrain = createBattle({seed: 704, mode: 'experimental', fighters: [structuredClone(physCfg), makePunchBag()]}, data);
    const bPhysZeroSp = createBattle({seed: 704, mode: 'experimental', fighters: [structuredClone(physCfg), makePunchBag()]}, data);
    bPhysZeroSp.fighters[0].stats.spAtk = 0; // Keep 星赐(29) from entry, zero out spAtk to compare single-atk vs dual-atk sum
    const rPhysDual = stepBattle(bPhysDrain, [28810, {type: 'item', item: 'hp'}], data, undefined, {meanRoll: true});
    const rPhysSingle = stepBattle(bPhysZeroSp, [28810, {type: 'item', item: 'hp'}], data, undefined, {meanRoll: true});
    const redDualPhys = rPhysDual.events.find(e => e.damage != null)?.damage ?? 0;
    const redSinglePhys = rPhysSingle.events.find(e => e.damage != null)?.damage ?? 0;
    assert.ok(
      redDualPhys > redSinglePhys * 1.5,
      `star_phys_bulk (${suit}) 28810 must trigger starSoulOutgoing dual-attack sum (dual=${redDualPhys} vs single=${redSinglePhys})`,
    );

    // Same dual-attack sum check for star_spec_bulk (zero out atk while keeping 星哲(33))
    const bSpecDual = createBattle({seed: 704, mode: 'experimental', fighters: [structuredClone(specCfg), makePunchBag()]}, data);
    const bSpecZeroAtk = createBattle({seed: 704, mode: 'experimental', fighters: [structuredClone(specCfg), makePunchBag()]}, data);
    bSpecZeroAtk.fighters[0].stats.atk = 0;
    const rSpecDual = stepBattle(bSpecDual, [28810, {type: 'item', item: 'hp'}], data, undefined, {meanRoll: true});
    const rSpecSingle = stepBattle(bSpecZeroAtk, [28810, {type: 'item', item: 'hp'}], data, undefined, {meanRoll: true});
    const redDualSpec = rSpecDual.events.find(e => e.damage != null)?.damage ?? 0;
    const redSingleSpec = rSpecSingle.events.find(e => e.damage != null)?.damage ?? 0;
    assert.ok(
      redDualSpec > redSingleSpec * 1.5,
      `star_spec_bulk (${suit}) 28810 must trigger starSoulOutgoing dual-attack sum (dual=${redDualSpec} vs single=${redSingleSpec})`,
    );
    // Physical 28810 triggers starSoulAfterAttack 30% foe (def+spDef) = floor((400+400)*0.30) = 240 extra drain vs Special 28810
    assert.equal(
      rSpecDual.fighters[1].hp - rPhysDual.fighters[1].hp,
      240,
      `star_phys_bulk (${suit}) 28810 (Physical) must drain exact 240 (30% of 400+400) compared to star_spec_bulk (Special)`,
    );

    // (c) star_pure_bulk: 狂妄 + 3×圣战之阵α，特攻偏高 -> 开局星启单星哲(33)，第五 28810 转特攻(Category 2)且享先制 +1
    const bPure = createBattle({seed: 703, mode: 'experimental', fighters: [pureCfg, structuredClone(foeCfg)]}, data);
    const fPure = bPure.fighters[0];
    assert.ok(fPure.statuses.some(s => s.id === 33), `star_pure_bulk (${suit}) entry must grant 星哲(33)`);
    assert.equal(fPure.statuses.some(s => s.id === 29), false, `star_pure_bulk (${suit}) entry must NOT grant 星赐(29)`);
    assert.equal(resolveTianwuCategory(fPure), 2, `star_pure_bulk (${suit}) fifth move 28810 converts to Special(2)`);
    assert.equal(metaBatch4BBlocks(fPure, 'status', 7), true, `star_pure_bulk (${suit}) 星哲 must block 害怕(7)`);
    bPure.fighters[1].stats.spd = 999;
    bPure.fighters[0].stats.spd = 100;
    const bPure1 = stepBattle(bPure, [28810, foePrio0Move], data, undefined, {meanRoll: true});
    const pureStarActIdx = bPure1.events.findIndex(e => e.text?.includes('魂·天忤太虚'));
    const pureFoeActIdx = bPure1.events.findIndex(e => e.text?.includes(bPure.fighters[1].name) && e.text?.includes('使用'));
    assert.ok(pureStarActIdx >= 0 && (pureFoeActIdx < 0 || pureStarActIdx < pureFoeActIdx), `star_pure_bulk (${suit}) 28810 (+1 prio) must act before faster prio-0 foe`);

    // (d) 边界核验：双攻严格相等（atk === spAtk）时星启不附加星赐(29)也不附加星哲(33)
    const equalCfg = structuredClone(pureCfg);
    equalCfg.stats.spAtk = equalCfg.stats.atk;
    const bEq = createBattle({seed: 705, mode: 'experimental', fighters: [equalCfg, structuredClone(foeCfg)]}, data);
    const fEq = bEq.fighters[0];
    assert.equal(fEq.statuses.some(s => s.id === 29), false, `4677 equal atk===spAtk (${suit}) must NOT grant 星赐(29)`);
    assert.equal(fEq.statuses.some(s => s.id === 33), false, `4677 equal atk===spAtk (${suit}) must NOT grant 星哲(33)`);
    assert.equal(resolveTianwuCategory(fEq), null, `4677 equal atk===spAtk (${suit}) must NOT convert 28810`);
  }
});

test('4. sampleTeamBuildConfigs 兼容旧 build-profile-30p.json (4维权重) 且严格遵守 3056/3637/4677 白名单', () => {
  const legacyProfilePath = fileURLToPath(new URL('../../../rl/build-profile-30p.json', import.meta.url));
  const legacyProfile = JSON.parse(fs.readFileSync(legacyProfilePath, 'utf8'));

  const i3056 = rosterById.get(3056).idx;
  const i3637 = rosterById.get(3637).idx;
  const i4677 = rosterById.get(4677).idx;
  const i4186 = rosterById.get(4186).idx;
  const i3311 = rosterById.get(3311).idx;
  const i4950 = rosterById.get(4950).idx;
  const team = [i3056, i3637, i4677, i4186, i3311, i4950];

  const rng = makeRng(20261209);
  const seen4677 = new Set();

  for (let t = 0; t < 120; t++) {
    const cfgs = sampleTeamBuildConfigs(roster, team, rng, legacyProfile);
    assert.equal(cfgs.length, 6);
    const suit = cfgs[0].equipment.suit;
    const title = cfgs[0].equipment.title;

    // 3056 & 3637 must ALWAYS match press_def for the sampled (suit, title)
    for (const [k, id] of [[0, 3056], [1, 3637]]) {
      const entry = rosterById.get(id).entry;
      const expected = buildPeakFighterConfig(entry, entry.monster, {archetype: 'press_def', suit, title});
      assert.deepEqual(cfgs[k].stats, expected.stats, `legacy profile sample #${t}: ${id} must stay press_def`);
      assert.equal(cfgs[k].resistance.critPct, 0);
      assert.equal(cfgs[k].characteristic, 'qiangxi');
    }

    // 4677 must strictly match one of its 3 exclusive archetypes
    const e4677 = rosterById.get(4677).entry;
    const matched = ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk'].find(arch => {
      const ref = buildPeakFighterConfig(e4677, e4677.monster, {archetype: arch, suit, title});
      return statsEqual(cfgs[2].stats, ref.stats);
    });
    assert.ok(matched, `legacy profile sample #${t}: 4677 stats must belong to its 3 exclusive archetypes`);
    seen4677.add(matched);
  }
  assert.deepEqual(
    [...seen4677].sort(),
    ['star_phys_bulk', 'star_pure_bulk', 'star_spec_bulk'],
    '4677 must sample all 3 exclusive archetypes under legacy profile fallback',
  );

  // New-format profile with explicit `archetypes` biases 4677 toward star_pure_bulk
  const newProfile = {
    suitWeights: [1, 0],
    titleWeights: [1, 0, 0],
    perMonster: {
      '4677': {
        archetypes: ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk'],
        archetypeWeights: [0, 0, 1],
      },
    },
  };
  const rng2 = makeRng(999);
  const e4677 = rosterById.get(4677).entry;
  const expectedPure = buildPeakFighterConfig(e4677, e4677.monster, {
    archetype: 'star_pure_bulk',
    suit: 'chenxi_zhixing',
    title: 'shenhua',
  });
  for (let t = 0; t < 20; t++) {
    const [cfg4677] = sampleTeamBuildConfigs(roster, [i4677], rng2, newProfile);
    assert.deepEqual(cfg4677.stats, expectedPure.stats, 'new profile weight [0,0,1] must select star_pure_bulk');
  }
});

test('5. rl/bridge.mjs info 透传精灵级 archetypes 且保持 FIGHTER_DIM=112 不变', async () => {
  const proc = spawn(process.execPath, ['rl/bridge.mjs', '--envs', '2', '--team-size', '6', '--build-mode', 'random'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = readline.createInterface({input: proc.stdout});
  try {
    const info = await new Promise((resolve, reject) => {
      const onErr = (chunk) => reject(new Error(chunk.toString()));
      proc.stderr.once('data', onErr);
      rl.once('line', (line) => {
        proc.stderr.off('data', onErr);
        resolve(JSON.parse(line));
      });
      proc.stdin.write(JSON.stringify({cmd: 'info'}) + '\n');
    });
    assert.equal(info.ok, true);
    assert.equal(info.dims.fighter, FIGHTER_DIM);
    assert.equal(info.build_spaces.archetypes.length, 5);

    const byId = new Map(info.roster.map(r => [r.id, r]));
    assert.deepEqual(byId.get(3056).archetypes, ['press_def']);
    assert.deepEqual(byId.get(3637).archetypes, ['press_def']);
    assert.deepEqual(byId.get(4677).archetypes, ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']);
    assert.deepEqual(byId.get(4800).archetypes, ['wuji_twocorner', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']);
    assert.ok(byId.get(4995).archetypes.includes('xuanwu_def'));
    assert.deepEqual(byId.get(3986).archetypes, ['bulk', 'hp_spd', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp']);
    assert.deepEqual(byId.get(4186).archetypes, ['atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']);
  } finally {
    rl.close();
    proc.kill();
  }
});

test('6. Peak 账号加成（战队+30体/年费+10全属性）、4800 两角、4995 纯双防三界、3986 体速分支、4903 奇数体', () => {
  // PEAK_ACCOUNT_BONUS (+40 hp, +10 other stats) applied by default in buildPeakFighterConfig
  const e4186 = rosterById.get(4186).entry;
  const withBonus = buildPeakFighterConfig(e4186, e4186.monster);
  const noBonus = buildPeakFighterConfig(e4186, e4186.monster, {accountBonus: null});
  assert.equal(withBonus.stats.hp - noBonus.stats.hp, 40);
  assert.equal(withBonus.stats.atk - noBonus.stats.atk, 10);
  assert.equal(withBonus.stats.def - noBonus.stats.def, 10);
  assert.equal(withBonus.stats.spAtk - noBonus.stats.spAtk, 10);
  assert.equal(withBonus.stats.spDef - noBonus.stats.spDef, 10);
  assert.equal(withBonus.stats.spd - noBonus.stats.spd, 10);

  // 4800 无极圣武: two-corner mintmarks (2x long_yinyong + xinghui_xiangban)
  assert.deepEqual(MINTMARKS.long_yinyong.bonus, {hp: 110, atk: 95, def: 0, spAtk: 0, spDef: 0, spd: 0});
  assert.deepEqual(MINTMARKS.xinghui_xiangban.bonus, {hp: 110, atk: 95, def: 0, spAtk: 0, spDef: 0, spd: 0});
  assert.equal(defaultArchetypeFor(4800), 'wuji_twocorner');
  const e4800 = rosterById.get(4800).entry;
  assert.deepEqual(e4800.archetypes, ['wuji_twocorner', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']);
  const cfg4800Two = buildPeakFighterConfig(e4800, e4800.monster);
  const cfg4800Std = buildPeakFighterConfig(e4800, e4800.monster, {archetype: 'atk_hp'});
  assert.ok(cfg4800Two.stats.atk > cfg4800Std.stats.atk + 90, '4800 wuji_twocorner must have >90 higher Atk than atk_hp');
  assert.ok(cfg4800Two.stats.hp > cfg4800Std.stats.hp + 70, '4800 wuji_twocorner must have >70 higher HP than atk_hp');

  // 4995 镇世神岳·玄武: pure dual-def 3x jie_alpha default build (role-agnostic)
  assert.equal(defaultArchetypeFor(4995), 'xuanwu_def');
  const e4995 = rosterById.get(4995).entry;
  assert.ok(e4995.archetypes.includes('xuanwu_def'));
  const expected4995 = buildPresetStats(e4995.monster, {
    mode: 'pvp',
    evs: {def: 254, spDef: 252, hp: 4},
    natureId: 'impish',
    mintmarkIds: ['jie_alpha', 'jie_alpha', 'jie_alpha'],
    equipment: {suit: 'chenxi_zhixing', goggles: GOGGLES_DEFAULT, title: 'xingguang_zhilv'},
    accountBonus: PEAK_ACCOUNT_BONUS,
  });
  assert.deepEqual(e4995.config.stats, expected4995);

  // 3986 启灵元神: default bulk + hp_spd branch in core
  assert.equal(defaultArchetypeFor(3986), 'bulk');
  const e3986 = rosterById.get(3986).entry;
  assert.deepEqual(e3986.archetypes, ['bulk', 'hp_spd', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp']);
  const cfg3986Spd = buildPeakFighterConfig(e3986, e3986.monster, {archetype: 'hp_spd'});
  const cfg3986Bulk = buildPeakFighterConfig(e3986, e3986.monster, {archetype: 'bulk'});
  assert.ok(cfg3986Spd.stats.spd > cfg3986Bulk.stats.spd + 100, '3986 hp_spd must be >100 faster than bulk');

  // 4903 帝录天锋: requireOddHp across all 5 standard archetypes x 2 suits x 3 titles
  const e4903 = rosterById.get(4903).entry;
  assert.deepEqual(e4903.archetypes, ARCHETYPE_IDS);
  for (const arch of ARCHETYPE_IDS) {
    for (const suit of SUIT_POOL) {
      for (const title of TITLE_POOL) {
        const cfg = buildPeakFighterConfig(e4903, e4903.monster, {archetype: arch, suit, title});
        assert.equal(cfg.stats.hp % 2, 1, `4903 ${arch}/${suit}/${title} maxHP (${cfg.stats.hp}) must stay odd`);
      }
    }
  }
});
});
