import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {traitBlocks, validateTraits} from './traits/index.mjs';
import {STATUS_DEFS} from './statuses.mjs';
import {BOSS_TIER_IMMUNITY_ASSUMPTION} from './souls/grammar-final.mjs';

const POISON = Object.values(STATUS_DEFS).find(def => def.name === '中毒').id;

// Batch 29 r2 (321): 免疫所有异常状态（boss免疫） is boss-tier (高级) immunity; a bypass note cannot pierce it.
test('321 parse: boss-tier immunity compiles to a tiered immuneStatus with its assumption', () => {
  const r = compileSoulText('免疫所有异常状态（boss免疫）');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{op: 'immuneStatus', tier: 'boss'}]);
  assert.ok(r.assumptions.includes(BOSS_TIER_IMMUNITY_ASSUMPTION));
  assert.throws(() => validateTraits([{op: 'immuneStatus', tier: 'high'}]), /免疫等级无效/);
});

test('321 battle rule: boss-tier immunity blocks status; a low-tier immunity is pierced by the bypass path', () => {
  const boss = compileSoulText('免疫所有异常状态（boss免疫）').rules;
  const low = [{op: 'immuneStatus'}];
  const holder = traits => ({traits, traitState: {}, hp: 100, maxHp: 100, stages: {}, statuses: []});
  const foe = {traits: [], traitState: {}, hp: 100, maxHp: 100};
  const battle = {round: 1, boss: 0};
  // Ordinary blocking: both tiers block.
  assert.equal(traitBlocks(holder(boss), foe, battle, 'status', POISON), true);
  assert.equal(traitBlocks(holder(low), foe, battle, 'status', POISON), true);
  // Bypass path (bossOnly): only the boss tier still blocks.
  assert.equal(traitBlocks(holder(boss), foe, battle, 'status', POISON, null, null, {bossOnly: true}), true);
  assert.equal(traitBlocks(holder(low), foe, battle, 'status', POISON, null, null, {bossOnly: true}), false);
});
