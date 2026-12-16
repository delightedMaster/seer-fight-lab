import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLDLINE_MAX_WORLDS,
  splitWorldlineFacts,
  registerWorldlineResolver,
  applyWorldlineAssignment,
  resolveWorldlineScopeFighter,
  normalizeWorldWeights,
  weightedAverageWorlds,
} from '../../kernel/worldline.mjs';

const sumWeights = worlds => worlds.reduce((acc, w) => acc + w.weight, 0);

test('splitWorldlineFacts: single symmetric binary fact at W=2 covers both branches with 0.5/0.5 weights', () => {
  const worlds = splitWorldlineFacts([{key: 'f', kind: 'k', scope: {side: 0, slot: 0}, p: 0.5}], 2);
  assert.equal(worlds.length, 2);
  assert.deepEqual(worlds.map(w => w.branches.f).sort(), [0, 1]);
  assert.ok(Math.abs(worlds[0].weight - 0.5) < 1e-12);
  assert.ok(Math.abs(worlds[1].weight - 0.5) < 1e-12);
  assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);
  assert.deepEqual(worlds[0].uncoveredKeys, []);
});

test('splitWorldlineFacts: asymmetric p=0.2 produces normalized 0.2/0.8 branch weights', () => {
  const worlds = splitWorldlineFacts([{key: 'f', kind: 'k', scope: null, p: 0.2}], 2);
  const trueWorld = worlds.find(w => w.branches.f === 1);
  const falseWorld = worlds.find(w => w.branches.f === 0);
  assert.ok(trueWorld && falseWorld, 'both branches must be present');
  assert.ok(Math.abs(trueWorld.weight - 0.2) < 1e-12);
  assert.ok(Math.abs(falseWorld.weight - 0.8) < 1e-12);
  assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);

  // W >= 2 still represents both branches for extreme probabilities (0<p<1)
  for (const p of [0.01, 0.9]) {
    const ws = splitWorldlineFacts([{key: 'f', kind: 'k', scope: null, p}], 4);
    assert.equal(ws.length, 4);
    assert.deepEqual([...new Set(ws.map(w => w.branches.f))].sort(), [0, 1]);
    assert.ok(Math.abs(sumWeights(ws) - 1) < 1e-12);
    const marginal = ws.filter(w => w.branches.f === 1).reduce((acc, w) => acc + w.weight, 0);
    assert.ok(Math.abs(marginal - p) < 1e-9, `marginal true ${marginal} should equal ${p}`);
  }
});

test('splitWorldlineFacts: multi-fact W is capped at 8, covers both values per fact, and weights normalize', () => {
  const facts = [
    {key: 'a', kind: 'k', scope: null, p: 0.5},
    {key: 'b', kind: 'k', scope: null, p: 0.2},
    {key: 'c', kind: 'k', scope: null, p: 0.8},
    {key: 'd', kind: 'k', scope: null, p: 0.35},
    {key: 'e', kind: 'k', scope: null, p: 0.65},
  ];
  const worlds = splitWorldlineFacts(facts, 32);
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
  // Deterministic facts collapse to a single value while weights still cover uncertain ones
  const withDet = splitWorldlineFacts([
    {key: 'always1', kind: 'k', scope: null, p: 1},
    {key: 'always0', kind: 'k', scope: null, p: 0},
    {key: 'maybe', kind: 'k', scope: null, p: 0.3},
  ], 4);
  assert.ok(withDet.every(w => w.branches.always1 === 1 && w.branches.always0 === 0));
  assert.deepEqual([...new Set(withDet.map(w => w.branches.maybe))].sort(), [0, 1]);
  assert.ok(Math.abs(sumWeights(withDet) - 1) < 1e-12);
});

test('splitWorldlineFacts: no facts / deterministic-only keeps every world equally weighted', () => {
  for (const facts of [[], [{key: 'a', kind: 'k', scope: null, p: 0}, {key: 'b', kind: 'k', scope: null, p: 1}]]) {
    const worlds = splitWorldlineFacts(facts, 4);
    assert.equal(worlds.length, 4);
    assert.ok(worlds.every(w => Math.abs(w.weight - 0.25) < 1e-12));
    assert.ok(Math.abs(sumWeights(worlds) - 1) < 1e-12);
    assert.ok(worlds.every(w => w.uncoveredKeys.length === 0));
  }
});

test('splitWorldlineFacts: W=1 picks the mode branch and records uncertainty as uncovered', () => {
  const worlds = splitWorldlineFacts([
    {key: 'rare', kind: 'k', scope: null, p: 0.2},
    {key: 'likely', kind: 'k', scope: null, p: 0.8},
    {key: 'certain', kind: 'k', scope: null, p: 1},
  ], 1);
  assert.equal(worlds.length, 1);
  assert.equal(worlds[0].branches.rare, 0);
  assert.equal(worlds[0].branches.likely, 1);
  assert.equal(worlds[0].branches.certain, 1);
  assert.equal(worlds[0].weight, 1);
  assert.deepEqual(worlds[0].uncoveredKeys.sort(), ['likely', 'rare']);
});

test('applyWorldlineAssignment resolves kind -> resolver with scope and skips unknown kinds', () => {
  const unregister = registerWorldlineResolver('test:flag', (sim, value, fact) => {
    const fighter = resolveWorldlineScopeFighter(sim, fact.scope);
    if (!fighter) return;
    fighter.traitState ??= {};
    fighter.traitState['test:flag'] = value === 1;
  });
  try {
    const sim = {
      teams: [[{monsterId: 11, traitState: {}}], [{monsterId: 22}]],
      active: [0, 0],
      fighters: [{monsterId: 11}, {monsterId: 22}],
    };
    const worlds = splitWorldlineFacts([
      {key: 'f', kind: 'test:flag', scope: {side: 0, slot: 0}, p: 0.2},
    ], 2);
    const results = worlds.map(w => applyWorldlineAssignment(sim, w, {worldIndex: w.index}));
    assert.deepEqual(results.map(r => r.appliedKeys), [['f'], ['f']]);
    assert.equal(typeof sim.teams[0][0].traitState['test:flag'], 'boolean');

    // Unknown kind is reported, not thrown
    const unknownWorlds = splitWorldlineFacts([
      {key: 'u', kind: 'test:missing', scope: {side: 0, slot: 0}, p: 0.5},
    ], 2);
    const res = applyWorldlineAssignment(sim, unknownWorlds[0]);
    assert.deepEqual(res.appliedKeys, []);
    assert.deepEqual(res.skippedKeys, ['u']);
    assert.deepEqual(res.skippedKinds, ['test:missing']);
  } finally {
    unregister();
  }
});

test('normalizeWorldWeights / weightedAverageWorlds handle non-equal, missing, and legacy weights', () => {
  const weighted = [{weight: 0.2}, {weight: 0.8}];
  const norm = normalizeWorldWeights(weighted);
  assert.ok(Math.abs(norm[0] - 0.2) < 1e-12 && Math.abs(norm[1] - 0.8) < 1e-12);
  assert.ok(Math.abs(normalizeWorldWeights([{weight: 2}, {weight: 6}])[0] - 0.25) < 1e-12);

  assert.ok(Math.abs(weightedAverageWorlds(weighted, w => (w.weight === 0.2 ? 1 : 0)) - 0.2) < 1e-12);
  // Legacy worlds without weight remain equal-weighted
  assert.equal(weightedAverageWorlds([{}, {}], (_, idx) => (idx === 0 ? 1 : 0)), 0.5);
  // Invalid values skip and remaining worlds renormalize
  assert.ok(Math.abs(weightedAverageWorlds(weighted, w => (w.weight === 0.2 ? NaN : 1)) - 1) < 1e-12);
  assert.equal(weightedAverageWorlds([], () => 1, {fallback: -1}), -1);
});
