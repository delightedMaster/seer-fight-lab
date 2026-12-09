// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadData } from './data.mjs';
import { createBattle, stepBattle, support, experimentalPlan, cat4TargetAtkTypeAllowed, skillPools } from './engine.mjs';

function fourMoves(monster, data, includeId) {
  const pools = skillPools(monster);
  const regular = pools.regular.includes(includeId)
    ? [includeId, ...pools.regular.filter((id) => id !== includeId).slice(0, 3)]
    : [...pools.regular.slice(0, 4)];
  return regular;
}

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../data', import.meta.url));

test('Category 4 AtkType 1/2/3 are allowed target markers in 1v1', () => {
  assert.ok(cat4TargetAtkTypeAllowed(4, 1));
  assert.ok(cat4TargetAtkTypeAllowed(4, 2));
  assert.ok(cat4TargetAtkTypeAllowed(4, 3));
  assert.equal(cat4TargetAtkTypeAllowed(4, 9), false);
});

test('AtkType 1 self and AtkType 2 foe skills pass strict support when effects are implemented', () => {
  const data = loadData({ dataRoot });
  for (const id of [20001, 20468, 20471]) {
    const move = data.moves.find((m) => m.ID === id);
    assert.equal(support(move, data).ok, true, id);
    assert.ok(!experimentalPlan(move, data).warnings.some((w) => w.includes('特殊目标选择')), id);
  }
});

test('AtkType 2 lowers opponent accuracy (game stat 5)', () => {
  const data = loadData({ dataRoot });
  const stats = { hp: 300, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const battle = createBattle(
    {
      seed: 3,
      mode: 'experimental',
      fighters: [
        { monsterId: 451, moveIds: fourMoves(data.monsters.find((m) => m.ID === 451), data, 20468), stats: { ...stats, spd: 120 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 80 } },
      ],
    },
    data
  );
  const after = stepBattle(battle, [20468, wait], data);
  assert.ok(after.fighters[1].stages.accuracy < 0);
});

test('AtkType 1 raises self defense', () => {
  const data = loadData({ dataRoot });
  const stats = { hp: 300, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const battle = createBattle(
    {
      seed: 2,
      mode: 'experimental',
      fighters: [
        { monsterId: 1, moveIds: fourMoves(data.monsters.find((m) => m.ID === 1), data, 20001), stats },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats },
      ],
    },
    data
  );
  const after = stepBattle(battle, [20001, wait], data);
  assert.ok(after.fighters[0].stages.def > 0);
});

test('effect 174 game stat 4 is speed (21535)', () => {
  const data = loadData({ dataRoot });
  const stats = { hp: 400, atk: 120, def: 100, spAtk: 120, spDef: 100, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const battle = createBattle(
    {
      seed: 20,
      mode: 'experimental',
      fighters: [
        { monsterId: 1263, moveIds: fourMoves(data.monsters.find((m) => m.ID === 1263), data, 21535), stats: { ...stats, spd: 50 } },
        { monsterId: 6, moveIds: [20003, 10004, 10005, 10018], stats: { ...stats, spd: 120 } },
      ],
    },
    data
  );
  const after = stepBattle(stepBattle(battle, [21535, wait], data), [wait, 20003], data);
  assert.ok(after.fighters[0].stages.spd > 0);
});
