import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLDLINE_MAX_WORLDS,
  splitUncertaintyWorlds,
  registerUncertaintyKind,
  unregisterUncertaintyKind,
  applyWorldlineAssignment,
  normalizeWorldWeights,
  weightedAverageWorlds,
  rollUncertaintyBranch,
} from '../../kernel/worldline.mjs';

const sumWeights = worlds => worlds.reduce((acc, w) => acc + w.weight, 0);

test('splitUncertaintyWorlds: single symmetric binary fact at W=2 covers both branches with 0.5/0.5 weights', () => {
  const worlds = splitUncertaintyWorlds([{key: 'f', kind: 'k', side: 0, slot: 0, p: 0.5}], 2);
  assert.equal(worlds.length, 2);
  assert.deepEqual(worlds.map(w => w.branches.f).sort(), [0, 1]);
  assert.ok(Math.abs(worlds[0].weight - 0.5) < 1e-12);
  assert.ok(Math.abs(worlds[1].weight - 0.5) < 1e-12);
  assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);
  assert.deepEqual(worlds[0].uncoveredKeys, []);
});

test('splitUncertaintyWorlds: asymmetric p=0.2 produces normalized 0.2/0.8 branch weights', () => {
  const worlds = splitUncertaintyWorlds([{key: 'f', kind: 'k', side: 0, slot: 0, p: 0.2}], 2);
  const trueWorld = worlds.find(w => w.branches.f === 1);
  const falseWorld = worlds.find(w => w.branches.f === 0);
  assert.ok(trueWorld && falseWorld, 'both branches must be present');
  assert.ok(Math.abs(trueWorld.weight - 0.2) < 1e-12);
  assert.ok(Math.abs(falseWorld.weight - 0.8) < 1e-12);
  assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);

  for (const p of [0.01, 0.9]) {
    const ws = splitUncertaintyWorlds([{key: 'f', kind: 'k', p}], 4);
    assert.equal(ws.length, 4);
    assert.deepEqual([...new Set(ws.map(w => w.branches.f))].sort(), [0, 1]);
    assert.ok(Math.abs(sumWeights(ws) - 1) < 1e-12);
    const marginal = ws.filter(w => w.branches.f === 1).reduce((acc, w) => acc + w.weight, 0);
    assert.ok(Math.abs(marginal - p) < 1e-9, `marginal true ${marginal} should equal ${p}`);
  }
});

test('splitUncertaintyWorlds: multi-fact W capped at 8, covers both values per fact, and weights normalize', () => {
  const facts = [
    {key: 'a', kind: 'k', p: 0.5},
    {key: 'b', kind: 'k', p: 0.2},
    {key: 'c', kind: 'k', p: 0.8},
    {key: 'd', kind: 'k', p: 0.35},
    {key: 'e', kind: 'k', p: 0.65},
  ];
  const worlds = splitUncertaintyWorlds(facts, 32);
  assert.equal(worlds.length, WORLDLINE_MAX_WORLDS);
  assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);
  assert.ok(worlds.every(w => w.weight > 0 && Number.isFinite(w.weight)));
  for (const fact of facts) {
    assert.deepEqual(
      [...new Set(worlds.map(w => w.branches[fact.key]))].sort(),
      [0, 1],
      `fact ${fact.key} must cover both branches under W=${worlds.length}`,
    );
  }
  const withDet = splitUncertaintyWorlds([
    {key: 'always1', kind: 'k', p: 1},
    {key: 'always0', kind: 'k', p: 0},
    {key: 'maybe', kind: 'k', p: 0.3},
  ], 4);
  assert.ok(withDet.every(w => w.branches.always1 === 1 && w.branches.always0 === 0));
  assert.deepEqual([...new Set(withDet.map(w => w.branches.maybe))].sort(), [0, 1]);
  assert.ok(Math.abs(sumWeights(withDet) - 1) < 1e-12);
});

test('splitUncertaintyWorlds: categorical outcomes are stratified across worlds', () => {
  const fact = {
    key: 'dur',
    kind: 'randomTurnDuration',
    outcomes: [
      {value: 1, p: 0.25},
      {value: 2, p: 0.25},
      {value: 3, p: 0.25},
      {value: 4, p: 0.25},
    ],
  };
  const worlds = splitUncertaintyWorlds([fact], 4);
  assert.deepEqual(worlds.map(w => w.branches.dur).sort(), [1, 2, 3, 4]);
  assert.ok(worlds.every(w => Math.abs(w.weight - 0.25) < 1e-12));
  assert.deepEqual(worlds[0].uncoveredKeys, []);

  const narrow = splitUncertaintyWorlds([fact], 2);
  assert.equal(narrow.length, 2);
  assert.deepEqual(narrow[0].uncoveredKeys, ['dur']);
});

test('splitUncertaintyWorlds: no facts / deterministic-only keeps every world equally weighted', () => {
  for (const facts of [[], [{key: 'a', kind: 'k', p: 0}, {key: 'b', kind: 'k', p: 1}]]) {
    const worlds = splitUncertaintyWorlds(facts, 4);
    assert.equal(worlds.length, 4);
    assert.ok(worlds.every(w => Math.abs(w.weight - 0.25) < 1e-12));
    assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);
    assert.ok(worlds.every(w => w.uncoveredKeys.length === 0));
  }
});

test('splitUncertaintyWorlds: W=1 picks the mode branch and records uncertainty as uncovered', () => {
  const worlds = splitUncertaintyWorlds([
    {key: 'rare', kind: 'k', p: 0.2},
    {key: 'likely', kind: 'k', p: 0.8},
    {key: 'certain', kind: 'k', p: 1},
  ], 1);
  assert.equal(worlds.length, 1);
  assert.equal(worlds[0].branches.rare, 0);
  assert.equal(worlds[0].branches.likely, 1);
  assert.equal(worlds[0].branches.certain, 1);
  assert.equal(worlds[0].weight, 1);
  assert.deepEqual(worlds[0].uncoveredKeys.sort(), ['likely', 'rare']);
});

test('applyWorldlineAssignment resolves kind handler and skips unknown kinds', () => {
  const unregister = registerUncertaintyKind('test:flag', {
    materialize(sim, value, fact) {
      const side = Number(fact.side);
      const slot = fact.slot != null ? Number(fact.slot) : (sim.active?.[side] ?? 0);
      const fighter = sim.teams?.[side]?.[slot] ?? sim.fighters?.[side];
      if (!fighter) return;
      fighter.traitState ??= {};
      fighter.traitState['test:flag'] = value === 1;
    },
  });
  try {
    const sim = {
      teams: [[{monsterId: 11, traitState: {}}], [{monsterId: 22}]],
      active: [0, 0],
      fighters: [{monsterId: 11}, {monsterId: 22}],
    };
    const worlds = splitUncertaintyWorlds([
      {key: 'f', kind: 'test:flag', side: 0, slot: 0, p: 0.2},
    ], 2);
    const results = worlds.map(w => applyWorldlineAssignment(sim, w, {worldIndex: w.index}));
    assert.deepEqual(results.map(r => r.appliedKeys), [['f'], ['f']]);
    assert.equal(typeof sim.teams[0][0].traitState['test:flag'], 'boolean');

    const unknownWorlds = splitUncertaintyWorlds([
      {key: 'u', kind: 'test:missing', side: 0, slot: 0, p: 0.5},
    ], 2);
    const res = applyWorldlineAssignment(sim, unknownWorlds[0]);
    assert.deepEqual(res.appliedKeys, []);
    assert.deepEqual(res.skippedKeys, ['u']);
    assert.deepEqual(res.skippedKinds, ['test:missing']);
  } finally {
    unregister();
  }
});

test('rollUncertaintyBranch: observed records fact, normal rolls and materializes same branch semantics', () => {
  const seen = [];
  const unregister = registerUncertaintyKind('test:roll', {
    materialize(state, value, fact) {
      seen.push({value, kind: fact.kind, side: fact.side, slot: fact.slot});
    },
  });
  try {
    const state = {
      round: 3,
      active: [0, 0],
      teams: [[{monsterId: 11}], [{monsterId: 22}]],
      fighters: [{monsterId: 11}, {monsterId: 22}],
    };
    const recorded = [];
    const observedCtx = {
      observed: true,
      state,
      side: 0,
      recordUncertainty: (kind, fields) => recorded.push({kind, ...fields}),
    };
    const resObs = rollUncertaintyBranch(observedCtx, 'test:roll', 0.25, {side: 0, slot: 0});
    assert.equal(resObs, null);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].kind, 'test:roll');
    assert.equal(recorded[0].p, 0.25);
    assert.equal(recorded[0].bornRound, 3);
    assert.equal(seen.length, 0);

    const normalCtx = {observed: false, state, side: 0, random: () => 0.1};
    const resNormal = rollUncertaintyBranch(normalCtx, 'test:roll', 0.25, {side: 0, slot: 0});
    assert.equal(resNormal, 1);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].value, 1);
  } finally {
    unregister();
    unregisterUncertaintyKind('test:roll');
  }
});

test('normalizeWorldWeights / weightedAverageWorlds handle non-equal, missing, and legacy weights', () => {
  const weighted = [{weight: 0.2}, {weight: 0.8}];
  const norm = normalizeWorldWeights(weighted);
  assert.ok(Math.abs(norm[0] - 0.2) < 1e-12 && Math.abs(norm[1] - 0.8) < 1e-12);
  assert.ok(Math.abs(normalizeWorldWeights([{weight: 2}, {weight: 6}])[0] - 0.25) < 1e-12);

  assert.ok(Math.abs(weightedAverageWorlds(weighted, w => (w.weight === 0.2 ? 1 : 0)) - 0.2) < 1e-12);
  assert.equal(weightedAverageWorlds([{}, {}], (_, idx) => (idx === 0 ? 1 : 0)), 0.5);
  assert.ok(Math.abs(weightedAverageWorlds(weighted, w => (w.weight === 0.2 ? NaN : 1)) - 1) < 1e-12);
  assert.equal(weightedAverageWorlds([], () => 1, {fallback: -1}), -1);
});

test('randomPpClear worldline: observed partial clear stratifies across worlds, skips self, and excludes proven-usable moves', async () => {
  const {clearMoveSlotsPp} = await import('../../effects/ops.mjs');
  const {getUncertaintyHandler} = await import('../../kernel/worldline.mjs');

  const mkSim = () => {
    const f0 = {monsterId: 11, name: 'Self', moves: [{id: 1, pp: 5}, {id: 2, pp: 5}, {id: 3, pp: 5}, {id: 4, pp: 5}, {id: 5, pp: 5}]};
    const f1 = {monsterId: 22, name: 'Foe', moves: [{id: 101, pp: 5}, {id: 102, pp: 5}, {id: 103, pp: 5}, {id: 104, pp: 5}, {id: 105, pp: 5}]};
    return {round: 1, rng: 77, active: [0, 0], teams: [[f0], [f1]], fighters: [f0, f1], uncertainties: []};
  };

  // Observed partial clear (2 of 5 moves) records randomPpClear without mutating target moves in place
  const obsState = mkSim();
  const recorded = [];
  clearMoveSlotsPp(obsState.fighters[1], [obsState.fighters[1].moves[0], obsState.fighters[1].moves[1]], {
    observed: true,
    state: obsState,
    self: obsState.fighters[0],
    recordUncertainty: (kind, fields) => {
      const f = {kind, ...fields};
      obsState.uncertainties = obsState.uncertainties.filter(e => e.key !== f.key);
      obsState.uncertainties.push(f);
      recorded.push(f);
    },
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].kind, 'randomPpClear');
  assert.equal(recorded[0].meta.clears, 2);
  assert.ok(obsState.fighters[1].moves.every(m => m.pp === 5), 'observed partial clear must not fake-zero a deterministic slot');

  // Evidence callback: foe casting 101 proves 101 was NOT cleared
  const handler = getUncertaintyHandler('randomPpClear');
  handler.onObservedAction({
    state: obsState,
    fact: obsState.uncertainties[0],
    act: {moveId: 101},
    self: obsState.fighters[1],
    selfSide: 1,
    selfSlot: 0,
  });
  assert.deepEqual(obsState.uncertainties[0].meta.excludedIds, [101]);

  // Materialize across W=4 existing worlds: each world clears exactly 2 non-101 moves, never touching self
  const worlds = splitUncertaintyWorlds(obsState.uncertainties, 4);
  const clearedSets = new Set();
  for (const w of worlds) {
    const sim = mkSim();
    applyWorldlineAssignment(sim, w, {sideIdx: 0, foeIdx: 1, worldIndex: w.index, seed: 1234 + w.index});
    const zeroed = sim.fighters[1].moves.filter(m => m.pp === 0).map(m => m.id);
    assert.equal(zeroed.length, 2, 'each world clears exact count=2 moves');
    assert.equal(zeroed.includes(101), false, 'proven-usable move 101 must never be cleared');
    clearedSets.add(zeroed.join(','));
  }
  assert.ok(clearedSets.size >= 2, 'stratified worlds must diversify cleared move combinations');

  // Self-side fact is skipped during materialization (own skill bar / 2505 PP is authoritative)
  const selfSim = mkSim();
  const selfWorlds = splitUncertaintyWorlds([{
    key: 'randomPpClear:0:0', kind: 'randomPpClear', side: 0, slot: 0,
    outcomes: [{value: 0, p: 0.5}, {value: 1, p: 0.5}], meta: {clears: 2, excludedIds: []},
  }], 2);
  applyWorldlineAssignment(selfSim, selfWorlds[0], {sideIdx: 0, foeIdx: 1, worldIndex: 0, seed: 1});
  assert.ok(selfSim.fighters[0].moves.every(m => m.pp === 5), 'self side must skip randomPpClear materialization');
});
