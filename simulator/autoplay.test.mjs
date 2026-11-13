import test from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, stepBattle } from './engine.mjs';
import { makeBattleRecord, replayBattleRecord } from './records.mjs';
import {
  samplePolicyIndex,
  chooseFromStrategy,
  canReuseStrategyReport,
  runAutoPlayLoop,
  estimateRemainingMs,
  formatEta,
  mainLineActions,
  branchLineCandidates,
  mergeBranchCandidates,
  roundActionStats,
  simulateActionLine,
  coerceReplayActions,
  summarizeBranchDisplay,
  summarizeBranchDisplayForSide,
  perspectiveOutcomes,
  isBranchingRound,
} from './autoplay.mjs';

function fixture() {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: '技能' + ID,
    Category: 4,
    Type: 1,
    MaxPP: 10,
    Power: 0,
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    SideEffect: ID === 1 ? [29] : [],
    SideEffectArg: ID === 1 ? [120] : [],
  }));
  const stats = { hp: 100, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const data = {
    moves,
    effects: [{ id: 29, argsNum: 1, info: '固定伤害' }],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters: [1, 2].map((ID) => ({
      ID,
      DefName: '精灵' + ID,
      Type: 1,
      stats,
      regularMoveIds: [1, 2, 3, 4],
      fifthMoveIds: [],
    })),
  };
  const state = createBattle(
    {
      seed: 1,
      fighters: [
        { monsterId: 1, moveIds: [1, 2, 3, 4], stats },
        { monsterId: 2, moveIds: [1, 2, 3, 4], stats: { ...stats, spd: 50 } },
      ],
    },
    data
  );
  return { state, data };
}

function mockReport(overrides = {}) {
  return {
    actions: [[1, 2], [3, 4]],
    policies: [[0.7, 0.3], [0.6, 0.4]],
    matrix: [[0.9, 0.4], [0.5, 0.5]],
    cells: [
      [{ win: 8, draw: 0, loss: 0 }, { win: 4, draw: 0, loss: 4 }],
      [{ win: 4, draw: 0, loss: 4 }, { win: 0, draw: 8, loss: 0 }],
    ],
    samples: 8,
    round: 0,
    seed: 1,
    ...overrides,
  };
}

test('samplePolicyIndex follows cumulative probabilities', () => {
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0), 0);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.24), 0);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.26), 1);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.99), 2);
});

test('chooseFromStrategy clones the sampled action objects', () => {
  const result = {
    actions: [[1, 2], [3, 4]],
    policies: [[1, 0], [0, 1]],
  };
  const chosen = chooseFromStrategy(result, () => 0);
  assert.deepEqual(chosen, [1, 3]);
  chosen[0] = 99;
  assert.equal(result.actions[0][0], 1);
});

test('mainLineActions picks highest policy mass per side', () => {
  const main = mainLineActions(mockReport());
  assert.deepEqual(main, [1, 3]);
});

test('mainLineActions keeps highest-mass status move when it tops the policy', () => {
  const report = {
    actions: [[1, 2], [3]],
    policies: [[0.08, 0.92], [1]],
    matrix: [[0.4], [0.85]],
    cells: [[[0, 0, 0]], [[0, 0, 0]]],
    samples: 1,
  };
  const main = mainLineActions(report, null, null);
  assert.equal(main[0], 2);
});

test('mainLineActions breaks uniform policy ties using damage potential not list order', () => {
  const { state, data } = fixture();
  const report = {
    actions: [[10001, 10002, 10012], [10004]],
    policies: [[1 / 3, 1 / 3, 1 / 3], [1]],
    matrix: [[0.5], [0.5], [0.9]],
    cells: [[[0, 0, 0]], [[0, 0, 0]], [[0, 0, 0]]],
    samples: 1,
  };
  const main = mainLineActions(report, state, data);
  assert.equal(main[0], 10012);
});

test('branchLineCandidates adds single-round deviations only', () => {
  const plan = {
    line: [[1, 3], [2, 4]],
    rounds: [
      { round: 1, report: mockReport({ policies: [[0.7, 0.3], [1, 0]] }) },
      { round: 2, report: mockReport({ policies: [[1, 0], [0.6, 0.4]] }) },
    ],
  };
  const candidates = branchLineCandidates(plan, 0.25);
  assert.equal(candidates[0].kind, 'main');
  assert.ok(candidates.some((c) => c.kind === 'branch' && c.round === 1));
  assert.ok(candidates.some((c) => c.kind === 'branch' && c.round === 2));
  assert.ok(candidates.length <= 4);
});

test('isBranchingRound respects threshold', () => {
  assert.ok(isBranchingRound(mockReport(), 0.25));
  assert.ok(!isBranchingRound(mockReport({ policies: [[1, 0], [1, 0]] }), 0.25));
});

test('roundActionStats computes marginal win rates from matrix cells', () => {
  const stats = roundActionStats(mockReport());
  assert.ok(stats.a[0].aWin > stats.a[1].aWin);
  assert.ok(Math.abs(stats.a[0].p - 0.7) < 1e-9);
});

test('simulateActionLine is deterministic for fixed seed', () => {
  const { state, data } = fixture();
  const line = [[1, 1]];
  const a = simulateActionLine(state, data, line, { repetitions: 16, seed: 99 });
  const b = simulateActionLine(state, data, line, { repetitions: 16, seed: 99 });
  assert.deepEqual(a.outcomes, b.outcomes);
  assert.deepEqual(a.trialSeeds, b.trialSeeds);
});

test('coerceReplayActions leaves planned moves when PP is available', () => {
  const { state, data } = fixture();
  const planned = [1, 2];
  assert.deepEqual(coerceReplayActions(state, planned, data), planned);
});

test('simulateActionLine coerces exhausted scripted moves during replay', () => {
  const { state, data } = fixture();
  state.fighters[0].moves.find((m) => m.id === 1).pp = 0;
  const coerced = coerceReplayActions(state, [1, 1], data);
  assert.notEqual(coerced[0], 1);
  assert.ok(
    Number.isInteger(coerced[0]) || coerced[0]?.item === 'pp',
    'expected another skill or PP potion'
  );
  const result = simulateActionLine(state, data, [[1, 1]], { repetitions: 8, seed: 9 });
  assert.equal(result.repetitions, 8);
  assert.ok(result.outcomes.win + result.outcomes.draw + result.outcomes.loss === 1);
});

test('mergeBranchCandidates merges overlapping Wilson intervals', () => {
  const mk = (id, win, n) => ({
    id,
    kind: 'branch',
    label: id,
    mass: 0.3,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.05, high: win + 0.05 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const merged = mergeBranchCandidates([mk('a', 0.5, 32), mk('b', 0.52, 32)]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].mergedIds.length, 2);
});

test('perspectiveOutcomes maps B-side win rate from aggregate loss', () => {
  const agg = {
    outcomes: { win: 0.6, draw: 0.1, loss: 0.3 },
    ci: { win: { low: 0.5, high: 0.7 }, loss: { low: 0.2, high: 0.4 }, draw: { low: 0, high: 0.2 } },
  };
  assert.equal(perspectiveOutcomes(agg, 1).win, 0.3);
  assert.equal(perspectiveOutcomes(agg, 0).win, 0.6);
});

test('summarizeBranchDisplayForSide only includes branches for that side', () => {
  const mk = (id, side, win) => ({
    id,
    kind: 'branch',
    side,
    label: id,
    mass: 0.3,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.02, high: win + 0.02 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const evaluated = [
    { id: 'main', kind: 'main', aggregate: mk('main', 0, 0.5).aggregate },
    mk('a1', 0, 0.45),
    mk('b1', 1, 0.55),
  ];
  const aView = summarizeBranchDisplayForSide(evaluated, 0, { topN: 3 });
  const bView = summarizeBranchDisplayForSide(evaluated, 1, { topN: 3 });
  assert.equal(aView.topBranches.length, 1);
  assert.equal(bView.topBranches.length, 1);
  assert.equal(aView.topBranches[0].side, 0);
  assert.equal(bView.topBranches[0].side, 1);
});

test('summarizeBranchDisplay keeps top three branch buckets', () => {
  const mk = (id, win) => ({
    id,
    kind: id === 'main' ? 'main' : 'branch',
    side: 0,
    label: id,
    mass: 0.2,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.01, high: win + 0.01 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const evaluated = ['main', 'b1', 'b2', 'b3', 'b4', 'b5'].map((id, i) =>
    mk(id, 0.9 - i * 0.05)
  );
  const { topBranches, restSummary } = summarizeBranchDisplay(evaluated, { topN: 3 });
  assert.equal(topBranches.length, 3);
  assert.ok(restSummary && restSummary.count >= 1);
});

test('formatEta does not print sub-second milliseconds as seconds', () => {
  assert.equal(formatEta(null), '');
  assert.equal(formatEta(500), '不到 1 秒');
  assert.equal(formatEta(999), '不到 1 秒');
  assert.equal(formatEta(1000), '约 1 秒剩余');
  assert.equal(formatEta(59_400), '约 59 秒剩余');
  assert.equal(formatEta(60_000), '约 1 分钟剩余');
});

test('canReuseStrategyReport matches round-adjusted analysis seed', () => {
  const battle = { round: 2 };
  const report = { round: 2, samples: 8, seed: (20261009 + 2) >>> 0, approximate: false };
  assert.ok(canReuseStrategyReport(report, battle, { samples: 8, seed: 20261009, approximate: false }));
  assert.ok(!canReuseStrategyReport(report, battle, { samples: 32, seed: 20261009, approximate: false }));
});

test('runAutoPlayLoop steps battle until result and records each turn', async () => {
  const { state, data } = fixture();
  let battle = state;
  const { roundLog } = await runAutoPlayLoop({
    getBattle: () => battle,
    shouldContinue: () => true,
    analyze: async () => ({
      actions: [[1], [1]],
      policies: [[1], [1]],
      outcomes: { win: 1, draw: 0, loss: 0 },
      round: battle.round,
    }),
    step: (submitted) => {
      battle = stepBattle(battle, submitted, data);
    },
  });
  assert.ok(battle.result);
  assert.ok(roundLog.length >= 1);
});

test('estimateRemainingMs averages completed turn durations', () => {
  assert.equal(estimateRemainingMs({ completedTurnMs: [], roundsDone: 0 }), null);
  assert.equal(
    estimateRemainingMs({ completedTurnMs: [1000, 2000], roundsDone: 2, maxRounds: 10 }),
    8 * 1500
  );
});

test('simulateActionLine splits challenger identity evenly, handles odd reps, and maps perspectiveOutcomes (#40)', () => {
  const moves = [1, 2, 3, 4].map((ID) => ({ ID, Name: '猛击' + ID, Category: 1, Type: 1, MaxPP: 10, Power: 120, Priority: 0, MustHit: true, Accuracy: 100, SideEffect: [], SideEffectArg: [] }));
  const stats = { hp: 50, atk: 200, def: 50, spAtk: 100, spDef: 50, spd: 100 };
  const data = {
    moves,
    effects: [],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters: [1, 2].map((ID) => ({ ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [] })),
  };
  const state = createBattle({
    seed: 10,
    mode: 'experimental',
    fighters: [
      { monsterId: 1, moveIds: [1, 2, 3, 4], stats },
      { monsterId: 2, moveIds: [1, 2, 3, 4], stats },
    ],
  }, data);
  const forcedAura = { id: 694, kind: 'turn', turns: 3, hits: null, shield: null, spec: { op: 'forceFirst', attacksOnly: true, tier: 1 } };
  state.fighters.forEach((f) => { f.effects = [{ ...forcedAura }]; });

  const even = simulateActionLine(state, data, [[1, 1]], { repetitions: 10, seed: 55 });
  assert.equal(even.challengerMode, 'split');
  assert.deepEqual(even.identityCounts, [5, 5]);
  assert.equal(even.oddChallenger, null);
  assert.equal(even.outcomes.win, 0.5);
  assert.equal(even.byIdentity[0].outcomes.win, 0);
  assert.equal(even.byIdentity[1].outcomes.win, 1);

  const viewA = perspectiveOutcomes(even, 0);
  const viewB = perspectiveOutcomes(even, 1);
  assert.equal(viewA.byIdentity[0].role, 'challenger');
  assert.equal(viewA.byIdentity[0].outcomes.win, 0);
  assert.equal(viewA.byIdentity[1].role, 'challenged');
  assert.equal(viewA.byIdentity[1].outcomes.win, 1);
  // For side B: B is challenger when challenger === 1 (where B loses), and B is challenged when challenger === 0 (where B wins).
  assert.equal(viewB.byIdentity[0].role, 'challenger');
  assert.equal(viewB.byIdentity[0].outcomes.win, 0);
  assert.equal(viewB.byIdentity[1].role, 'challenged');
  assert.equal(viewB.byIdentity[1].outcomes.win, 1);

  const odd = simulateActionLine(state, data, [[1, 1]], { repetitions: 5, seed: 55 });
  assert.equal(odd.challengerMode, 'split');
  assert.ok(odd.oddChallenger === 0 || odd.oddChallenger === 1);
  assert.equal(odd.identityCounts[odd.oddChallenger], 3);
  assert.equal(odd.identityCounts[1 - odd.oddChallenger], 2);

  const fixed = simulateActionLine(state, data, [[1, 1]], { repetitions: 6, seed: 55, challenger: 1 });
  assert.equal(fixed.challengerMode, 1);
  assert.deepEqual(fixed.identityCounts, [0, 6]);
  assert.equal(fixed.outcomes.win, 1);

  assert.ok(!canReuseStrategyReport({ round: 0, samples: 8, seed: 20261009, approximate: false, challengerMode: 0 }, { round: 0 }, { samples: 8, seed: 20261009, approximate: false, challenger: 'split' }));
});

test('makeBattleRecord includes challenger identity and remains replayable (#40)', () => {
  const { state, data } = fixture();
  const initialUnknown = {
    seed: 1,
    fighters: [
      { monsterId: 1, moveIds: [1, 2, 3, 4], stats: state.fighters[0].stats },
      { monsterId: 2, moveIds: [1, 2, 3, 4], stats: state.fighters[1].stats },
    ],
  };
  const bUnknown = createBattle(initialUnknown, data);
  const recUnknown = makeBattleRecord(initialUnknown, [[1, 1]], stepBattle(bUnknown, [1, 1], data), data);
  assert.equal(recUnknown.challenger, 1);
  assert.equal(recUnknown.identity.source, 'seed');
  assert.equal(recUnknown.identity.challengerSide, 'B');
  assert.match(recUnknown.identity.label, /未知身份/);
  assert.equal(replayBattleRecord(recUnknown, data).challenger, 1);

  const initialFixed = { ...initialUnknown, challenger: 0 };
  const bFixed = createBattle(initialFixed, data);
  const recFixed = makeBattleRecord(initialFixed, [[1, 1]], stepBattle(bFixed, [1, 1], data), data);
  assert.equal(recFixed.challenger, 0);
  assert.equal(recFixed.identity.source, 'fixed');
  assert.equal(recFixed.identity.challengerSide, 'A');
  assert.match(recFixed.identity.label, /手动指定/);
  assert.equal(replayBattleRecord(recFixed, data).challenger, 0);
});
