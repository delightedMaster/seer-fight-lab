import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MINTMARKS_HOLY_WAR_ALPHA,
  applyEquipment,
  applyMintmark,
  applyNature,
  buildPresetStats,
  defaultMintmarkForMonster,
  defaultNatureForMonster,
} from '../../stat-presets.mjs';
import { createBattle, defaultStats } from '../../engine.mjs';
import { loadData } from '../../data.mjs';
import { buildCatalog } from '../../catalog.mjs';

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));
const clientMonsters = path.join(dataRoot, 'client-decoded', 'monsters.json');

/** Race values checked against the panels called out for 4439 / 4774 / 4778. */
const SAMPLE_RACES = {
  4439: { DefName: '厄塔沃姆', HP: 105, Atk: 85, Def: 90, SpAtk: 122, SpDef: 90, Spd: 108 },
  4774: { DefName: '多鲁特', HP: 100, Atk: 84, Def: 95, SpAtk: 98, SpDef: 99, Spd: 82 },
  4778: { DefName: '晶榴瑞特拉', HP: 128, Atk: 88, Def: 93, SpAtk: 118, SpDef: 96, Spd: 105 },
  4440: { DefName: '闪光猛虎王', HP: 130, Atk: 120, Def: 100, SpAtk: 70, SpDef: 90, Spd: 90 },
  3138: { DefName: '小优', HP: 130, Atk: 120, Def: 90, SpAtk: 75, SpDef: 90, Spd: 110 },
};

const SAMPLE_PANELS = {
  4439: { hp: 433, atk: 185, def: 244, spAtk: 368, spDef: 244, spd: 284 },
  4774: { hp: 423, atk: 183, def: 254, spAtk: 315, spDef: 262, spd: 232 },
  4778: { hp: 479, atk: 190, def: 250, spAtk: 359, spDef: 256, spd: 278 },
  4440: { hp: 483, atk: 363, def: 264, spAtk: 158, spDef: 244, spd: 248 },
  3138: { hp: 483, atk: 363, def: 244, spAtk: 167, spDef: 244, spd: 288 },
};

const EQUIPMENT_CASES = [
  null,
  { suit: 'huangyu_shenlin', goggles: null, title: null },
  { suit: null, goggles: 'rover_ah', title: null },
  { suit: 'huangyu_shenlin', goggles: 'rover_ah', title: '神话' },
];

function rawMonster(id) {
  const race = SAMPLE_RACES[id];
  return {
    ID: id,
    DefName: race.DefName,
    Type: 1,
    ...race,
    LearnableMoves: { Move: [1, 2, 3, 4].map((ID) => ({ ID })) },
  };
}

function labData(monsters) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: '技能' + ID,
    Category: 1,
    Type: 1,
    MaxPP: 20,
    Power: 40,
    Priority: 0,
    MustHit: 1,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: [],
    SideEffectArg: [],
  }));
  return {
    moves,
    effects: [],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters,
  };
}

function presetOptions(equipment) {
  return equipment ? { mode: 'pvp', equipment } : { mode: 'pvp' };
}

const bub = { HP: 95, Atk: 109, Def: 105, SpAtk: 75, SpDef: 85, Spd: 56 };
const bar = { HP: 84, Atk: 86, Def: 88, SpAtk: 111, SpDef: 101, Spd: 65 };

test('mintmark bonuses sum to 230', () => {
  for (const mark of Object.values(MINTMARKS_HOLY_WAR_ALPHA)) {
    const sum = Object.values(mark.bonus).reduce((a, b) => a + b, 0);
    assert.equal(sum, 230);
  }
});

test('plain base stats match legacy defaultStats formula', () => {
  const plain = buildPresetStats(bub, { mode: 'plain' });
  assert.deepEqual(plain, defaultStats(bub, { mode: 'plain' }));
});

test('布布花 / 巴鲁斯 preset stats', () => {
  assert.equal(defaultMintmarkForMonster(bub), 'feng_alpha');
  assert.equal(defaultMintmarkForMonster(bar), 'wu_alpha');
  const a = buildPresetStats(bub, { mode: 'pvp' });
  const b = buildPresetStats(bar, { mode: 'pvp' });
  assert.deepEqual(a, { hp: 413, atk: 339, def: 274, spAtk: 167, spDef: 234, spd: 180 });
  assert.deepEqual(b, { hp: 391, atk: 187, def: 240, spAtk: 343, spDef: 266, spd: 198 });
});

test('catalog preset stats match raw racial path for high-ID monsters', { skip: !fs.existsSync(clientMonsters) }, () => {
  const raw = loadData({ dataRoot });
  const catalog = buildCatalog(raw);
  const ids = [4439, 4774, 4778, 4440, 3138];
  for (const id of ids) {
    const rawMonster = raw.monsters.find((m) => m.ID === id);
    const catalogMonster = catalog.monsters.find((m) => m.ID === id);
    assert.ok(rawMonster, `raw monster ${id}`);
    assert.equal(catalogMonster.Atk, rawMonster.Atk);
    assert.equal(catalogMonster.SpAtk, rawMonster.SpAtk);
    assert.equal(defaultNatureForMonster(catalogMonster), defaultNatureForMonster(rawMonster));
    assert.equal(defaultMintmarkForMonster(catalogMonster), defaultMintmarkForMonster(rawMonster));
    const physical = (rawMonster.Atk ?? 0) >= (rawMonster.SpAtk ?? 0);
    assert.equal(defaultNatureForMonster(catalogMonster), physical ? 'adamant' : 'modest');
    assert.equal(defaultMintmarkForMonster(catalogMonster), physical ? 'feng_alpha' : 'wu_alpha');
    for (const equipment of EQUIPMENT_CASES) {
      const fromRaw = buildPresetStats(rawMonster, presetOptions(equipment));
      const fromCatalog = buildPresetStats(catalogMonster, presetOptions(equipment));
      assert.deepEqual(fromCatalog, fromRaw, `${id} equipment ${JSON.stringify(equipment)}`);
    }
    if (SAMPLE_PANELS[id] && rawMonster.Atk === SAMPLE_RACES[id].Atk && rawMonster.SpAtk === SAMPLE_RACES[id].SpAtk) {
      assert.deepEqual(buildPresetStats(catalogMonster), SAMPLE_PANELS[id]);
    }
  }
  const eta = catalog.monsters.find((m) => m.ID === 4439);
  assert.equal(defaultNatureForMonster(eta), 'modest');
  assert.equal(defaultMintmarkForMonster(eta), 'wu_alpha');
  assert.deepEqual(buildPresetStats(eta), SAMPLE_PANELS[4439]);
  assert.notEqual(buildPresetStats(eta).atk, 286);
  assert.notEqual(buildPresetStats(eta).spAtk, 252);
  const du = catalog.monsters.find((m) => m.ID === 4774);
  assert.equal(buildPresetStats(du).atk, 183);
  assert.equal(buildPresetStats(du).spAtk, 315);
  assert.notEqual(buildPresetStats(du).atk, 284);
  assert.notEqual(buildPresetStats(du).spAtk, 208);
});

test('catalog auto nature matches raw panels, including equipment, and is not applied twice', () => {
  const ids = Object.keys(SAMPLE_RACES).map(Number);
  const monsters = ids.map(rawMonster);
  const raw = labData(monsters);
  const catalog = buildCatalog(raw);
  const both = EQUIPMENT_CASES[3];
  for (const id of ids) {
    const rawRow = monsters.find((m) => m.ID === id);
    const catalogRow = catalog.monsters.find((m) => m.ID === id);
    const stripped = {
      ID: catalogRow.ID,
      DefName: catalogRow.DefName,
      Type: catalogRow.Type,
      plainStats: catalogRow.plainStats,
      stats: catalogRow.stats,
    };
    assert.equal(catalogRow.Atk, rawRow.Atk);
    assert.equal(catalogRow.SpAtk, rawRow.SpAtk);
    assert.equal(defaultNatureForMonster(catalogRow), defaultNatureForMonster(rawRow));
    assert.equal(defaultMintmarkForMonster(stripped), defaultMintmarkForMonster(rawRow));
    assert.deepEqual(buildPresetStats(catalogRow), SAMPLE_PANELS[id]);
    assert.deepEqual(buildPresetStats(rawRow), SAMPLE_PANELS[id]);
    assert.deepEqual(buildPresetStats(stripped), SAMPLE_PANELS[id]);
    const plain = buildPresetStats(rawRow, { mode: 'plain' });
    const once = applyMintmark(applyNature(plain, defaultNatureForMonster(rawRow)), defaultMintmarkForMonster(rawRow));
    assert.deepEqual(once, SAMPLE_PANELS[id]);
    const doubled = applyMintmark(applyNature(once, defaultNatureForMonster(rawRow)), defaultMintmarkForMonster(rawRow));
    assert.notDeepEqual(doubled, once);
    for (const equipment of EQUIPMENT_CASES) {
      const expected = equipment ? applyEquipment(once, equipment) : once;
      assert.deepEqual(buildPresetStats(rawRow, presetOptions(equipment)), expected);
      assert.deepEqual(buildPresetStats(catalogRow, presetOptions(equipment)), expected);
      assert.deepEqual(buildPresetStats(stripped, presetOptions(equipment)), expected);
      const manual = applyEquipment(
        applyMintmark(applyNature(plain, defaultNatureForMonster(rawRow)), defaultMintmarkForMonster(rawRow)),
        equipment ?? {},
      );
      assert.deepEqual(buildPresetStats(catalogRow, presetOptions(equipment)), equipment ? manual : once);
    }
    const withGear = buildPresetStats(catalogRow, { equipment: both });
    // 皇御神临 (+105 hp, +55 def/spDef/spd) + 漫游者-AH (+40 hp, +30 atk/spAtk) + 神话称号 (+100 hp, +25 def/spDef)
    assert.equal(withGear.hp, once.hp + 245);
    assert.equal(withGear.atk, once.atk + 30);
    assert.equal(withGear.def, once.def + 80);
    assert.equal(withGear.spAtk, once.spAtk + 30);
    assert.equal(withGear.spDef, once.spDef + 80);
    assert.equal(withGear.spd, once.spd + 55);
    assert.notEqual(withGear.atk, once.atk + 30 + 30);
  }
  assert.equal(SAMPLE_PANELS[4439].atk, 185);
  assert.equal(SAMPLE_PANELS[4439].spAtk, 368);
  assert.notEqual(SAMPLE_PANELS[4439].atk, 286);
  assert.notEqual(SAMPLE_PANELS[4439].spAtk, 252);
  assert.equal(SAMPLE_PANELS[4774].atk, 183);
  assert.equal(SAMPLE_PANELS[4774].spAtk, 315);
  assert.notEqual(SAMPLE_PANELS[4774].atk, 284);
  assert.notEqual(SAMPLE_PANELS[4774].spAtk, 208);
});

test('engine catalog fighters without config.stats match the raw preset, equipment included once', () => {
  const ids = Object.keys(SAMPLE_RACES).map(Number);
  const monsters = ids.map(rawMonster);
  const raw = labData(monsters);
  const catalog = buildCatalog(raw);
  const both = EQUIPMENT_CASES[3];
  const bare = EQUIPMENT_CASES[0];
  const foe = { monsterId: 3138, moveIds: [1, 2, 3, 4] };
  for (const id of [4439, 4774, 4778, 4440]) {
    for (const equipment of [bare, both, EQUIPMENT_CASES[1], EQUIPMENT_CASES[2]]) {
      const fighter = { monsterId: id, moveIds: [1, 2, 3, 4], ...(equipment ? { equipment } : {}) };
      const fromRaw = createBattle({ seed: 1, fighters: [fighter, foe] }, raw);
      const fromCatalog = createBattle({ seed: 1, fighters: [fighter, foe] }, catalog);
      const expected = buildPresetStats(monsters.find((m) => m.ID === id), presetOptions(equipment));
      assert.deepEqual(fromRaw.fighters[0].stats, expected);
      assert.deepEqual(fromCatalog.fighters[0].stats, expected);
      assert.equal(fromCatalog.fighters[0].maxHp, expected.hp);
      assert.deepEqual(fromCatalog.fighters[1].stats, SAMPLE_PANELS[3138]);
      const baked = createBattle({
        seed: 1,
        fighters: [{ ...fighter, stats: { ...expected } }, foe],
      }, catalog);
      assert.deepEqual(baked.fighters[0].stats, expected);
      assert.equal(baked.fighters[0].maxHp, expected.hp);
    }
  }
});
