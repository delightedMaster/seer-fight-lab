import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MINTMARKS_HOLY_WAR_ALPHA,
  baseStatsAtLevel,
  buildPresetStats,
  defaultMintmarkForMonster,
} from './stat-presets.mjs';
import { defaultStats } from './engine.mjs';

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
