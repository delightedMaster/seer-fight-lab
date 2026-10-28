// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from './data.mjs';
import { createBattle, stepBattle, experimentalPlan, support } from './engine.mjs';
import { skillPools } from './engine.mjs';

function raikouAllSkills(data) {
  const m70 = data.monsters.find((m) => m.ID === 70);
  const set = new Set();
  const walk = (o) => {
    if (!o) return;
    if (Array.isArray(o)) o.forEach(walk);
    else if (typeof o === 'object') {
      if (Number.isInteger(o.ID)) set.add(o.ID);
      Object.values(o).forEach(walk);
    }
  };
  walk(m70.LearnableMoves);
  walk(m70.Move);
  walk(m70.ExtraMoves);
  return [...set];
}

function raikouRegularFour(data) {
  const m70 = data.monsters.find((m) => m.ID === 70);
  return skillPools(m70).regular.slice(0, 4);
}

test('Raikou learnset has no experimentalPlan warnings after effect support', () => {
  const data = loadData({ dataRoot: process.env.SEER_DATA_DIR || '/tmp/seer-data-lab' });
  const bad = [];
  for (const id of raikouAllSkills(data)) {
    const move = data.moves.find((m) => m.ID === id);
    const plan = experimentalPlan(move, data);
    if (plan.warnings.length) bad.push({ id, name: move.Name, warnings: plan.warnings });
    if (!support(move, data).ok) bad.push({ id, support: support(move, data) });
  }
  assert.deepEqual(bad, []);
});

test('effect 37 doubles power when attacker below half HP', () => {
  const data = loadData({ dataRoot: process.env.SEER_DATA_DIR || '/tmp/seer-data-lab' });
  const ids = [10168, 10170, 10166, 10167];
  const stats = { hp: 300, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const defStats = { ...stats, def: 200, spDef: 200 };
  const wait = { type: 'item', item: 'hp' };
  const mk = (attackerHp) => {
    const battle = createBattle(
      {
        seed: 99,
        mode: 'experimental',
        fighters: [
          { monsterId: 70, moveIds: ids, stats },
          { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: defStats },
        ],
      },
      data
    );
    battle.fighters[0].hp = attackerHp;
    battle.fighters[0].maxHp = stats.hp;
    return battle;
  };
  const low = stepBattle(mk(100), [10168, wait], data);
  const highHp = stepBattle(mk(280), [10168, wait], data);
  const dmgLow = defStats.hp - low.fighters[1].hp;
  const dmgHigh = defStats.hp - highHp.fighters[1].hp;
  assert.ok(dmgLow > dmgHigh * 1.5);
});

test('effect 42 charging boosts next electric attack (confirmed [1,1])', () => {
  const data = loadData({ dataRoot: process.env.SEER_DATA_DIR || '/tmp/seer-data-lab' });
  const charge = 20006;
  const zap = 10168;
  const moveIds = [charge, zap, 10166, 10167];
  const stats = { hp: 300, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 120 };
  const defStats = { ...stats, def: 200, spDef: 200, spd: 50 };
  const mk = (seed) =>
    createBattle(
      {
        seed,
        mode: 'experimental',
        fighters: [
          { monsterId: 70, moveIds, stats },
          { monsterId: 6, moveIds: [10004, 10005, 10018, 10019], stats: defStats },
        ],
      },
      data
    );
  const wait = { type: 'item', item: 'hp' };
  const buffed = stepBattle(stepBattle(mk(1), [charge, wait], data), [zap, wait], data);
  const plain = stepBattle(mk(1), [zap, wait], data);
  const d1 = plain.fighters[1].maxHp - plain.fighters[1].hp;
  const d2 = buffed.fighters[1].maxHp - buffed.fighters[1].hp;
  assert.ok(d2 > d1 * 1.5);
});
