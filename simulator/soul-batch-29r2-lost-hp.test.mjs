import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {LOST_HP_POWER_ASSUMPTION} from './souls/grammar-final.mjs';

const TEXT = '每回合恢复150点体力;体力每损失1%,技能伤害提提升1%;|体力低于1/2后,体力每损失1%,技能伤害提升2%';

// Same fixture style as the other r2 test files: holder is monster 900 (with the soul), foe is monster 1.
function fixture(tips, {holderHp = 1000} = {}) {
  const rows = tips == null ? [] : [{Id: 9001, petId: [900], tips}];
  const catalog = buildSoulCatalog(rows, []);
  const entry = catalog.definitions.find(d => d.monsterId === 900);
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0,
    MaxPP: 40, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const soul = entry ? {mode: entry.support, id: entry.id} : {mode: 'off'};
  const state = createBattle({seed: 11, boss: 0, fighters: [
    {monsterId: 900, stats, moveIds: [1, 2, 3, 4], soul},
    {monsterId: 1, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]}, data);
  state.fighters[0].hp = holderHp;
  return {data, state, entry};
}

test('362 parse: both 损失 clauses and the per-turn heal compile; the whole soul is a model entry', () => {
  const full = compileSoulText(TEXT);
  assert.equal(full.supported, true);
  assert.ok(full.assumptions.includes(LOST_HP_POWER_ASSUMPTION));
  const first = compileSoulText('体力每损失1%,技能伤害提提升1%');
  assert.deepEqual(first.rules, [{hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 1, from: 0, to: 50}]);
  const second = compileSoulText('体力低于1/2后,体力每损失1%,技能伤害提升2%');
  assert.deepEqual(second.rules, [{hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 2, from: 50, to: 100}]);
});

test('362 battle: no bonus at full HP; the segmented bonus grows with lost HP', () => {
  const base = fixture(null);
  const full = fixture(TEXT);
  const dmg = fx => 1000 - stepBattle(fx.state, [1, 1], fx.data).fighters[1].hp;
  // Full HP: identical to the soulless attack.
  assert.equal(dmg(full), dmg(base));
  // Lost 80%: first half 50% + next 30 points at 2% = 110% total, so about x2.1 of the base damage.
  const lost = fixture(TEXT, {holderHp: 200});
  const baseLost = fixture(null, {holderHp: 200});
  const ratio = dmg(lost) / dmg(baseLost);
  assert.ok(ratio > 2.0 && ratio < 2.2, `ratio ${ratio}`);
});

test('362 battle: lost 40% gives +40% and no more than 50% of the lost-HP bonus at 50%', () => {
  const lost = fixture(TEXT, {holderHp: 600});
  const baseLost = fixture(null, {holderHp: 600});
  const dmg = fx => 1000 - stepBattle(fx.state, [1, 1], fx.data).fighters[1].hp;
  const ratio = dmg(lost) / dmg(baseLost);
  assert.ok(ratio > 1.35 && ratio < 1.45, `ratio ${ratio}`);
});
