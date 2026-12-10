// Consolidated test suite: atktype-cat4.test.mjs, effect-batch-21-41-174.test.mjs, effects-common-32-54.test.mjs, raikou-effects.test.mjs, effects-wing-of-rebirth.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, support, experimentalPlan, cat4TargetAtkTypeAllowed, skillPools, parseEffects} from '../../engine.mjs';
import {expectedDamage} from '../../strategy.mjs';

describe('atktype-cat4', () => {
// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.

function fourMoves(monster, data, includeId) {
  const pools = skillPools(monster);
  const regular = pools.regular.includes(includeId)
    ? [includeId, ...pools.regular.filter((id) => id !== includeId).slice(0, 3)]
    : [...pools.regular.slice(0, 4)];
  return regular;
}

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));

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
});

describe('effect-batch-21-41-174', () => {
// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));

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
});

describe('effects-common-32-54', () => {
// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));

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
});

describe('raikou-effects', () => {
// Requires SEER_DATA_DIR (or default data/) with client-decoded battle data; see docs/simulator.md.

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));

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
  const data = loadData({ dataRoot });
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
  const data = loadData({ dataRoot });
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
  const data = loadData({ dataRoot });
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
});

describe('effects-wing-of-rebirth', () => {
const TYPES = [{id: 1, en: ['normal']}];
const RELATIONS = [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}];
const STATS = {hp: 1000, atk: 150, def: 100, spAtk: 100, spDef: 100, spd: 100};

function makeLab({moveA = [], moveB = [], spd = [120, 90], isAdv = [0, 0], seed = 7, fifthA = [], traitsA} = {}) {
  const mkMove = (id, patch = {}) => ({
    ID: id, Name: `技能${id}`, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: 1,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [], ...patch,
  });
  const poolA = [1, 2, 3, 4, ...(fifthA.length ? [5] : [])].map((n, idx) => mkMove(n, moveA[idx]));
  const poolB = [11, 12, 13, 14].map((n, idx) => mkMove(n, moveB[idx]));
  const idsA = poolA.map(m => m.ID);
  const data = {
    moves: [...poolA, ...poolB],
    effects: [],
    types: TYPES,
    relations: RELATIONS,
    monsters: [
      {ID: 1, DefName: '翼测试A', Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: fifthA},
      {ID: 2, DefName: '翼测试B', Type: 1, stats: STATS, regularMoveIds: [11, 12, 13, 14], fifthMoveIds: []},
    ],
  };
  const state = createBattle({
    seed,
    fighters: [
      {monsterId: 1, moveIds: idsA, stats: {...STATS, spd: spd[0]}, isAdv: isAdv[0], ...(traitsA ? {traits: traitsA} : {})},
      {monsterId: 2, moveIds: [11, 12, 13, 14], stats: {...STATS, spd: spd[1]}, isAdv: isAdv[1]},
    ],
  }, data);
  return {state, data};
}

test('effect 128 converts incoming attack damage into self HP for N turns and expires after duration', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 4, Priority: 1, SideEffect: [128], SideEffectArg: [1]}, {Category: 4}],
    moveB: [{Category: 1, Power: 80}],
  });
  state.fighters[0].hp = 700;
  const r1 = stepBattle(state, [1, 11], data);
  assert.ok(r1.fighters[0].hp > 700, 'incoming attack heals instead of damaging');
  assert.equal(r1.fighters[0].effects.some(e => e.id === 128), false, '1-turn effect expires at end of round 1');

  const hpBeforeR2 = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [2, 11], data);
  assert.ok(r2.fighters[0].hp < hpBeforeR2, 'attack in round 2 damages normally');
});

test('effect 807 inflicts fixed damage equal to opponent last damage dealt, reset when opponent deals 0', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 1, Power: 60, SideEffect: [807], SideEffectArg: []}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
    spd: [90, 120],
  });
  const r1 = stepBattle(state, [1, 11], data);
  const dmgBDealt = 1000 - r1.fighters[0].hp;
  assert.ok(dmgBDealt > 0);
  const baseNo807 = makeLab({
    moveA: [{Category: 1, Power: 60}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
    spd: [90, 120],
  });
  const baseR1 = stepBattle(baseNo807.state, [1, 11], baseNo807.data);
  const redDealtByA = 1000 - baseR1.fighters[1].hp;
  assert.equal(1000 - r1.fighters[1].hp, redDealtByA + dmgBDealt, 'adds fixed damage equal to opponent last dealt');

  const r2 = stepBattle(r1, [1, 12], data); // B uses 0-damage status move first -> lastDamageDealt resets to 0
  assert.equal(r1.events.some(e => e.round === 1 && e.text.includes(`等额的固定伤害 ${dmgBDealt} 点`)), true);
  assert.equal(r2.events.some(e => e.round === 2 && e.text.includes('等额的固定伤害')), false, 'no extra 807 damage after 0-damage turn');
});

test('effects 860, 862, 865, 866 gain and consume 神耀能量 layers without mutating state during strategy preview', () => {
  const {state, data} = makeLab({
    moveA: [
      {Category: 4, SideEffect: [860], SideEffectArg: [2]}, // +2
      {Category: 1, Power: 85, CritRate: 0, SideEffect: [866], SideEffectArg: [2, 1]}, // +1 non-crit / +2 crit
      {Category: 4},
      {Category: 1, Power: 150, SideEffect: [865], SideEffectArg: [2]}, // KO +2
      {Category: 1, Power: 170, SideEffect: [862], SideEffectArg: [50]}, // fifth: consumes all layers, +50 power/layer
    ],
    moveB: [{Category: 4}],
    fifthA: [5],
    seed: 1,
  });
  let s = stepBattle(state, [1, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 2);

  // Tests both branches of 866 (+1 non-crit -> 3, then forced crit +2 -> 5, capped at 5).
  s = stepBattle(s, [2, 11], data);
  const rolledCrit = s.events.some(e => e.round === 2 && e.crit);
  assert.equal(s.fighters[0].gloryLayers, rolledCrit ? 4 : 3);
  s.fighters[0].mustCritHits = 1;
  s = stepBattle(s, [2, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 5);
  s = stepBattle(s, [1, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 5, 'default cap stays 5 without adv');

  // Strategy expectedDamage must read gloryLayers without consuming them.
  s.fighters[1].hp = 1000;
  const est = expectedDamage(s.fighters[0], s.fighters[1], data.moves[4], data, s);
  assert.equal(s.fighters[0].gloryLayers, 5, 'expectedDamage preview preserves gloryLayers');
  assert.ok(est.dealt > 600);

  const beforeHitHp = s.fighters[1].hp;
  s = stepBattle(s, [5, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 0, '862 consumes all layers');
  assert.ok(beforeHitHp - s.fighters[1].hp >= Math.floor(est.dealt * 0.7), '5 layers add +250 power to 170 base');

  // Revive B at low HP so 865 KO grants +2 layers
  s.result = null;
  s.fighters[1].hp = 10;
  s = stepBattle(s, [4, 11], data);
  assert.equal(s.fighters[1].hp, 0);
  assert.equal(s.fighters[0].gloryLayers, 2, 'KO awards +2 layers via 865');
});

test('effect 861 reduces all opponent move PP on status moves for N rounds', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 4, Priority: 1, SideEffect: [861], SideEffectArg: [4, 2]}],
    moveB: [{Category: 4}, {Category: 1, Power: 50}],
  });
  const r1 = stepBattle(state, [1, 11], data);
  assert.deepEqual(r1.fighters[1].moves.map(m => m.pp), [17, 18, 18, 18], 'status move spent 1 + drained 2 on all slots');

  const r2 = stepBattle(r1, [1, 12], data);
  assert.deepEqual(r2.fighters[1].moves.map(m => m.pp), [17, 17, 18, 18], 'attack move does not trigger 861');
});

test('effect 863 blocks opponent attack moves next round only when user moved last', () => {
  const slow = makeLab({
    moveA: [{Category: 1, Power: 170, SideEffect: [863], SideEffectArg: [1]}],
    moveB: [{Category: 1, Power: 80}, {Category: 4}],
    spd: [90, 120],
  });
  const r1 = stepBattle(slow.state, [1, 11], slow.data);
  const hpAfterR1 = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [1, 11], slow.data);
  assert.equal(r2.fighters[0].hp, hpAfterR1, 'opponent attack skill negated next round after moving second');

  const fast = makeLab({
    moveA: [{Category: 1, Power: 170, SideEffect: [863], SideEffectArg: [1]}],
    moveB: [{Category: 1, Power: 80}],
    spd: [150, 90],
  });
  const f1 = stepBattle(fast.state, [1, 11], fast.data);
  assert.equal(f1.fighters[0].effects.some(e => e.id === 863), false, 'does not arm 863 when moving first');
});

test('effect 864 reflects fraction of attack damage next round only if opponent survives', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 1, Power: 150, SideEffect: [864], SideEffectArg: [1, 2]}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
  });
  const r1 = stepBattle(state, [1, 12], data);
  assert.ok(r1.fighters[0].effects.some(e => e.id === 864 && e.delay === 1), 'armed delayed reflect when target survived');
  const hpBStartR2 = r1.fighters[1].hp;
  const r2 = stepBattle(r1, [1, 11], data);
  const dmgToA = r1.fighters[0].hp - r2.fighters[0].hp;
  assert.ok(dmgToA > 0);
  // B took attack damage from A plus Math.floor(dmgToA / 2) reflected back
  assert.ok(r2.events.some(e => e.text.includes(`受到 ${Math.floor(dmgToA / 2)} 点反弹伤害`)));
  assert.ok(hpBStartR2 - r2.fighters[1].hp > Math.floor(dmgToA / 2));
});

test('real monster 2987 重生之翼 moves are all supported in client data', async () => {
  const data = await loadData();
  const monster = data.monsters.find(m => m.ID === 2987);
  assert.ok(monster);
  const byId = new Map(data.moves.map(m => [m.ID, m]));
  for (const id of [19100, 24638, 19101, 24639, 24640, 19102, 19103]) {
    const check = support(byId.get(id), data);
    assert.deepEqual(check, {ok: true, reasons: []}, `move ${id} supported`);
  }
});
});
