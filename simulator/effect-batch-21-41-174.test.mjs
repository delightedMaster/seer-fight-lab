// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadData } from './data.mjs';
import { createBattle, stepBattle, parseEffects, skillPools } from './engine.mjs';

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../data', import.meta.url));

function fourMoves(monster, data, includeId) {
  const pools = skillPools(monster);
  const regular = pools.regular.includes(includeId)
    ? [includeId, ...pools.regular.filter((id) => id !== includeId).slice(0, 3)]
    : [...pools.regular.slice(0, 4)];
  return regular;
}

test('multi-effect SideEffectArg slices per effect width', () => {
  assert.deepEqual(parseEffects({ SideEffect: [44, 42], SideEffectArg: [3, 1, 1] }), [
    { id: 44, args: [3] },
    { id: 42, args: [1, 1] },
  ]);
  assert.deepEqual(parseEffects({ SideEffect: [5, 174], SideEffectArg: [5, 100, -2, 5, 4, -1, 100, 1] }), [
    { id: 5, args: [5, 100, -2] },
    { id: 174, args: [5, 4, -1, 100, 1] },
  ]);
});

test('effect 42 uses second arg as turn count and doubles electric damage', () => {
  const data = loadData({ dataRoot });
  const stats = { hp: 300, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 120 };
  const wait = { type: 'item', item: 'hp' };
  const mk = (seed) =>
    createBattle(
      {
        seed,
        mode: 'experimental',
        fighters: [
          { monsterId: 70, moveIds: [20006, 10168, 10166, 10167], stats },
          { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 50, def: 200, spDef: 200 } },
        ],
      },
      data
    );
  const buffed = stepBattle(stepBattle(mk(4), [20006, wait], data), [10168, wait], data);
  const plain = stepBattle(mk(4), [10168, wait], data);
  assert.ok(buffed.fighters[1].hp < plain.fighters[1].hp);
});

test('effect 21 reflects attack damage for rolled duration', () => {
  const data = loadData({ dataRoot });
  const mon = data.monsters.find((m) => m.ID === 286);
  const stats = { hp: 400, atk: 180, def: 80, spAtk: 80, spDef: 80, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const battle = createBattle(
    {
      seed: 7,
      mode: 'experimental',
      fighters: [
        { monsterId: 286, moveIds: fourMoves(mon, data, 20347), stats },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, atk: 220 } },
      ],
    },
    data
  );
  const after = stepBattle(stepBattle(battle, [20347, wait], data), [wait, 10004], data);
  assert.ok(after.events.some((e) => e.text.includes('反弹')));
});

test('effect 41 halves fire-type attack damage', () => {
  const data = loadData({ dataRoot });
  const fire = data.moves.find((m) => m.Type === 3 && m.Category === 1 && m.Power > 30);
  assert.ok(fire);
  const mon = data.monsters.find((m) => skillPools(m).regular.includes(fire.ID));
  assert.ok(mon);
  const stats = { hp: 500, atk: 100, def: 50, spAtk: 100, spDef: 50, spd: 80 };
  const wait = { type: 'item', item: 'hp' };
  const victimMoves = fourMoves(mon, data, fire.ID);
  const plain = createBattle(
    {
      seed: 2,
      mode: 'experimental',
      fighters: [
        { monsterId: mon.ID, moveIds: victimMoves, stats: { ...stats, spd: 200 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats },
      ],
    },
    data
  );
  const protectedBattle = structuredClone(plain);
  protectedBattle.fighters[1].effects = [{ id: 41, kind: 'round', turns: 3, hits: null, shield: null }];
  const a = stepBattle(plain, [fire.ID, wait], data);
  const b = stepBattle(protectedBattle, [fire.ID, wait], data);
  assert.ok(b.fighters[1].hp > a.fighters[1].hp);
});

test('effect 174 boosts self when opponent uses a status move', () => {
  const data = loadData({ dataRoot });
  const mon = data.monsters.find((m) => m.ID === 1428);
  const stats = { hp: 400, atk: 120, def: 100, spAtk: 120, spDef: 100, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const moves = fourMoves(mon, data, 21753);
  const battle = createBattle(
    {
      seed: 11,
      mode: 'experimental',
      fighters: [
        { monsterId: 1428, moveIds: moves, stats: { ...stats, spd: 50 } },
        { monsterId: 6, moveIds: [20003, 10004, 10005, 10018], stats: { ...stats, spd: 120 } },
      ],
    },
    data
  );
  const after = stepBattle(stepBattle(battle, [21753, wait], data), [wait, 20003], data);
  assert.ok(after.fighters[0].stages.spAtk > 0);
  assert.equal(after.fighters[0].stages.spd, 0);
});

