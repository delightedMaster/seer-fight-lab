// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadData } from './data.mjs';
import { createBattle, stepBattle, support, parseEffects, skillPools } from './engine.mjs';

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../data', import.meta.url));

function fourMoves(monster, data, includeId) {
  const pools = skillPools(monster);
  return pools.regular.includes(includeId)
    ? [includeId, ...pools.regular.filter((id) => id !== includeId).slice(0, 3)]
    : pools.regular.slice(0, 4);
}

test('parseEffects widths for 32/39/52/53/54 and zero-width 35', () => {
  assert.deepEqual(parseEffects({ SideEffect: [35, 32], SideEffectArg: [5] }), [
    { id: 35, args: [] },
    { id: 32, args: [5] },
  ]);
  assert.deepEqual(parseEffects({ SideEffect: [53, 54], SideEffectArg: [2, 2, 1, 2] }), [
    { id: 53, args: [2, 2] },
    { id: 54, args: [1, 2] },
  ]);
});

test('effect 35 punishment adds 20 per positive foe stage', () => {
  const data = loadData({ dataRoot });
  const mon9 = data.monsters.find((m) => m.ID === 9);
  const stats = { hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const wait = { type: 'item', item: 'hp' };
  const plainBattle = createBattle(
    {
      seed: 4,
      mode: 'experimental',
      fighters: [
        { monsterId: 9, moveIds: fourMoves(mon9, data, 10032), stats: { ...stats, spd: 120 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats },
      ],
    },
    data
  );
  Object.assign(plainBattle.fighters[1].stages, { atk: 0, def: 0 });
  const buffedBattle = createBattle(
    {
      seed: 4,
      mode: 'experimental',
      fighters: [
        { monsterId: 9, moveIds: fourMoves(mon9, data, 10032), stats: { ...stats, spd: 120 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats },
      ],
    },
    data
  );
  Object.assign(buffedBattle.fighters[1].stages, { atk: 2, def: 1, spd: 2 });
  const plain = stepBattle(plainBattle, [10032, wait], data);
  const buffed = stepBattle(buffedBattle, [10032, wait], data);
  const d0 = plain.fighters[1].maxHp - plain.fighters[1].hp;
  const d1 = buffed.fighters[1].maxHp - buffed.fighters[1].hp;
  assert.ok(d1 > d0 * 1.3);
});

test('effect 54 halves foe outgoing damage', () => {
  const data = loadData({ dataRoot });
  const stats = { hp: 500, atk: 200, def: 80, spAtk: 200, spDef: 80, spd: 80 };
  const wait = { type: 'item', item: 'hp' };
  const debuffAura = {
    id: 54,
    kind: 'turn',
    turns: 2,
    gate: 'skill',
    born: 0,
    spec: { op: 'outgoingMul', a: 0.5, attacksOnly: true },
  };
  const mk = (withAura) => {
    const battle = createBattle(
      {
        seed: 11,
        mode: 'experimental',
        fighters: [
          { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 60 } },
          { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 120 } },
        ],
      },
      data
    );
    if (withAura) battle.fighters[1].effects = [debuffAura];
    return battle;
  };
  const debuffed = stepBattle(mk(true), [wait, 10004], data);
  const plain = stepBattle(mk(false), [wait, 10004], data);
  const lossDebuffed = debuffed.fighters[0].maxHp - debuffed.fighters[0].hp;
  const lossPlain = plain.fighters[0].maxHp - plain.fighters[0].hp;
  assert.ok(lossDebuffed > 0 && lossPlain > lossDebuffed * 1.4);
});

test('effect 39 drains PP before turn order even when user is slower', () => {
  const data = loadData({ dataRoot });
  assert.ok(support(data.moves.find((m) => m.ID === 10220), data).ok);
  const mon79 = data.monsters.find((m) => m.ID === 79);
  const stats = { hp: 300, atk: 100, def: 100, spAtk: 200, spDef: 100, spd: 100 };
  const battle = createBattle(
    {
      seed: 7,
      mode: 'experimental',
      fighters: [
        { monsterId: 79, moveIds: fourMoves(mon79, data, 10220), stats: { ...stats, spd: 80 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 120 } },
      ],
    },
    data
  );
  battle.fighters[1].moves.forEach((s) => {
    s.pp = 1;
  });
  const after = stepBattle(battle, [10220, 10004], data);
  assert.ok(after.events.some((e) => e.text.includes('PP 减少')));
  const ppIdx = after.events.findIndex((e) => e.text.includes('PP 减少'));
  const foeMoveIdx = after.events.findIndex((e) => e.moveId === 10004);
  assert.ok(ppIdx >= 0 && (foeMoveIdx < 0 || ppIdx < foeMoveIdx));
  assert.ok(after.events.some((e) => e.text.includes('PP 已耗尽')));
  assert.ok(after.fighters[0].hp === after.fighters[0].maxHp);
});

test('effect 52 forces miss but still spends PP when aura side moved first', () => {
  const data = loadData({ dataRoot });
  const mon77 = data.monsters.find((m) => m.ID === 77);
  const stats = { hp: 300, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const battle = createBattle(
    {
      seed: 8,
      mode: 'experimental',
      fighters: [
        { monsterId: 77, moveIds: fourMoves(mon77, data, 20097), stats: { ...stats, spd: 120 } },
        { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: { ...stats, spd: 80 } },
      ],
    },
    data
  );
  const foePpBefore = battle.fighters[1].moves.find((s) => s.id === 10004).pp;
  const after = stepBattle(battle, [20097, 10004], data);
  const foeSlot = after.fighters[1].moves.find((s) => s.id === 10004);
  assert.ok(after.events.some((e) => e.text === '未命中'));
  assert.equal(foeSlot.pp, foePpBefore - 1);
});
