import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';

import {loadData, defaultDataRoot} from './data.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {metaBatch4BBlocks} from './traits/meta-ops-b4b.mjs';
import {resolveTianwuCategory} from './effects/meta-batch4b.mjs';
import {defaultCharacteristicFor} from './equipment/index.mjs';
import {FIGHTER_DIM} from '../rl/encoder.mjs';
import {
  MINTMARKS_HOLY_WAR_ALPHA,
  MINTMARKS_SPECIAL_ALPHA,
  MINTMARKS,
  mintmarkById,
  buildPresetStats,
} from './stat-presets.mjs';
import {
  ARCHETYPE_IDS,
  BUILD_ARCHETYPES,
  ALLOWED_ARCHETYPES_BY_ID,
  GOGGLES_DEFAULT,
  SUIT_POOL,
  TITLE_POOL,
  allowedArchetypesFor,
  defaultArchetypeFor,
  buildPeakFighterConfig,
  sampleTeamBuildConfigs,
} from '../rl/builds.mjs';
import {loadReadyRoster} from '../rl/roster.mjs';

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
  assert.deepEqual(BUILD_ARCHETYPES.bulk.resolve(true).mintmarkIds, ['jie_alpha', 'jie_alpha', 'jie_alpha']);
  assert.deepEqual(BUILD_ARCHETYPES.bulk.resolve(false).mintmarkIds, ['zhen_alpha', 'zhen_alpha', 'zhen_alpha']);
});

test('2. 3056 圣甲·盖亚与 3637 不灭地威·萨瑞卡在 fixed/random/非法流派下强制锁定 press_def + critPct=0 + 强袭', () => {
  for (const id of [3056, 3637]) {
    assert.deepEqual(allowedArchetypesFor(id), ['press_def']);
    assert.equal(defaultArchetypeFor(id), 'press_def');
    assert.equal(defaultCharacteristicFor(id), 'qiangxi');
    assert.notEqual(defaultCharacteristicFor(id), 'jianying');

    const {entry} = rosterById.get(id);
    assert.deepEqual(entry.archetypes, ['press_def']);

    // Fixed mode default config on roster
    const expectedFixed = buildPresetStats(entry.monster, {
      mode: 'pvp',
      evs: {atk: 255, hp: 255},
      natureId: 'adamant',
      mintmarkIds: ['heng_juren_alpha', 'heng_juren_alpha', 'heng_juren_alpha'],
      equipment: {suit: 'chenxi_zhixing', goggles: GOGGLES_DEFAULT, title: 'xingguang_zhilv'},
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
  const legacyProfilePath = fileURLToPath(new URL('../rl/build-profile-30p.json', import.meta.url));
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
    assert.equal(info.build_spaces.archetypes.length, 4);

    const byId = new Map(info.roster.map(r => [r.id, r]));
    assert.deepEqual(byId.get(3056).archetypes, ['press_def']);
    assert.deepEqual(byId.get(3637).archetypes, ['press_def']);
    assert.deepEqual(byId.get(4677).archetypes, ['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']);
    assert.deepEqual(byId.get(4186).archetypes, ['atk_spd', 'atk_hp', 'hp_spd', 'bulk']);
  } finally {
    rl.close();
    proc.kill();
  }
});
