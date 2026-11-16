/**
 * Simultaneous-Move Monte Carlo Tree Search (SM-MCTS) with Regret Matching and Chance State-Grouping.
 * Uses the real stochastic stepBattle engine directly at every tree transition.
 */
import { cloneBattleState, stepBattle } from './engine.mjs';
import {
  solveMatrix,
  compactData,
  resolveChallengerOption,
} from './strategy.mjs';
import {
  evaluateStateValue,
  expectedStepState,
  pruneLegalActions,
  applyDominatedPrune,
  compressStateKey,
  previewSplitTurnOrder,
} from './strategy-search.mjs';

export const MCTS_PLANNER_VERSION = 'sm-mcts-0.1';

export const DEFAULT_MCTS_OPTIONS = {
  simulations: 400,
  maxDepth: 6,
  cPuct: 0.85,
  epsilon: 0.15,
  priorWeight: 1.5,
  timeBudgetMs: 800,
  matrixIterations: 4000,
};

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6D2B79F5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function terminalOutcome(state) {
  if (state.result === 'A') return 1;
  if (state.result === 'B') return 0;
  if (state.result === 'draw') return 0.5;
  return null;
}

function regretPolicy(regrets) {
  const n = regrets.length;
  let sum = 0;
  const pos = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = regrets[i] > 0 ? regrets[i] : 0;
    pos[i] = r;
    sum += r;
  }
  if (sum <= 1e-12) return new Array(n).fill(1 / n);
  for (let i = 0; i < n; i++) pos[i] /= sum;
  return pos;
}

function createMctsNode(state, data, options, ctx, allowPrune = true) {
  const terminal = terminalOutcome(state);
  if (terminal != null) {
    return { state, terminal, totalVisits: 0 };
  }
  let actions = [
    pruneLegalActions(state, 0, data),
    pruneLegalActions(state, 1, data),
  ];
  if (!actions[0].length || !actions[1].length) {
    return { state, terminal: evaluateStateValue(state, data), totalVisits: 0 };
  }

  const rawN = actions[0].length;
  const rawM = actions[1].length;
  const quick = Array.from({ length: rawN }, () => new Array(rawM));
  for (let i = 0; i < rawN; i++) {
    for (let j = 0; j < rawM; j++) {
      ctx.stats.nodes++;
      const preview = expectedStepState(state, [actions[0][i], actions[1][j]], data);
      quick[i][j] = evaluateStateValue(preview, data);
    }
  }

  let priorMatrix = quick;
  let keepA = new Array(rawN).fill(true);
  let keepB = new Array(rawM).fill(true);
  if (allowPrune) {
    const pruned = applyDominatedPrune(actions, quick, data);
    actions = pruned.actions;
    priorMatrix = pruned.matrix;
    keepA = pruned.keepA;
    keepB = pruned.keepB;
  }

  const n = actions[0].length;
  const m = actions[1].length;
  const w0 = options.priorWeight ?? 1.5;
  const visits = Array.from({ length: n }, () => new Array(m).fill(0));
  const valueSums = Array.from({ length: n }, (_, i) =>
    Array.from({ length: m }, (__, j) => priorMatrix[i][j] * w0)
  );
  const qMatrix = priorMatrix.map((row) => [...row]);
  const children = Array.from({ length: n }, () =>
    Array.from({ length: m }, () => new Map())
  );

  const initialSol = solveMatrix(qMatrix, 160);
  const regretsA = new Array(n).fill(0);
  const regretsB = new Array(m).fill(0);
  const strategySumA = initialSol.a.map((p) => p * w0);
  const strategySumB = initialSol.b.map((p) => p * w0);

  return {
    state,
    terminal: null,
    actions,
    keepA,
    keepB,
    priorMatrix,
    visits,
    valueSums,
    qMatrix,
    children,
    visitsA: new Array(n).fill(0),
    visitsB: new Array(m).fill(0),
    totalVisits: 0,
    regretsA,
    regretsB,
    strategySumA,
    strategySumB,
    initialValue: initialSol.value,
  };
}

function selectActionPair(node, depth, options, random) {
  const n = node.actions[0].length;
  const m = node.actions[1].length;
  const sigmaA = regretPolicy(node.regretsA);
  const sigmaB = regretPolicy(node.regretsB);
  const eps = depth === 0 ? (options.epsilon ?? 0.15) : 0.03;
  const cPuct = depth === 0 ? (options.cPuct ?? 0.85) : 0.2;
  const sqrtTotal = Math.sqrt(1 + node.totalVisits);

  let bestI = 0;
  let bestScoreA = -Infinity;
  for (let i = 0; i < n; i++) {
    let ev = 0;
    for (let j = 0; j < m; j++) ev += node.qMatrix[i][j] * sigmaB[j];
    const prior = (1 - eps) * sigmaA[i] + eps / n;
    const bonus = cPuct * prior * (sqrtTotal / (1 + node.visitsA[i]));
    const jitter = random() * 0.005;
    const score = ev + bonus + jitter;
    if (score > bestScoreA) {
      bestScoreA = score;
      bestI = i;
    }
  }

  let bestJ = 0;
  let bestScoreB = -Infinity;
  for (let j = 0; j < m; j++) {
    let evB = 0;
    for (let i = 0; i < n; i++) evB += (1 - node.qMatrix[i][j]) * sigmaA[i];
    const prior = (1 - eps) * sigmaB[j] + eps / m;
    const bonus = cPuct * prior * (sqrtTotal / (1 + node.visitsB[j]));
    const jitter = random() * 0.005;
    const score = evB + bonus + jitter;
    if (score > bestScoreB) {
      bestScoreB = score;
      bestJ = j;
    }
  }

  return { i: bestI, j: bestJ, sigmaA, sigmaB };
}

function updateNodeBackup(node, i, j, value, sigmaA, sigmaB, options) {
  const n = node.actions[0].length;
  const m = node.actions[1].length;
  const w0 = options.priorWeight ?? 1.5;

  node.visits[i][j] += 1;
  node.valueSums[i][j] += value;
  node.qMatrix[i][j] = node.valueSums[i][j] / (w0 + node.visits[i][j]);
  node.visitsA[i] += 1;
  node.visitsB[j] += 1;
  node.totalVisits += 1;

  const va = new Array(n).fill(0);
  const vb = new Array(m).fill(0);
  let nodeVal = 0;
  for (let r = 0; r < n; r++) {
    let sum = 0;
    for (let c = 0; c < m; c++) sum += node.qMatrix[r][c] * sigmaB[c];
    va[r] = sum;
    nodeVal += sigmaA[r] * sum;
  }
  for (let c = 0; c < m; c++) {
    let sum = 0;
    for (let r = 0; r < n; r++) sum += node.qMatrix[r][c] * sigmaA[r];
    vb[c] = sum;
  }

  for (let r = 0; r < n; r++) {
    node.regretsA[r] += va[r] - nodeVal;
    node.strategySumA[r] += sigmaA[r];
  }
  for (let c = 0; c < m; c++) {
    node.regretsB[c] += nodeVal - vb[c];
    node.strategySumB[c] += sigmaB[c];
  }

  const nextSigmaA = regretPolicy(node.regretsA);
  const nextSigmaB = regretPolicy(node.regretsB);
  let eqVal = 0;
  for (let r = 0; r < n; r++) {
    let rowSum = 0;
    for (let c = 0; c < m; c++) rowSum += node.qMatrix[r][c] * nextSigmaB[c];
    eqVal += nextSigmaA[r] * rowSum;
  }
  return eqVal;
}

function simulateTrajectory(node, depth, data, options, ctx, random) {
  if (node.terminal != null) return node.terminal;
  if (depth >= options.maxDepth) return node.initialValue;

  const { i, j, sigmaA, sigmaB } = selectActionPair(node, depth, options, random);
  const actionA = node.actions[0][i];
  const actionB = node.actions[1][j];

  const trialSeed = Math.floor(random() * 0x100000000) >>> 0;
  const simState = cloneBattleState(node.state);
  simState.rng = trialSeed;
  ctx.stats.nodes++;
  const nextState = stepBattle(simState, [actionA, actionB], data, cloneBattleState, { silent: true });

  const end = terminalOutcome(nextState);
  let value;
  if (end != null) {
    value = end;
  } else if (depth + 1 >= options.maxDepth) {
    value = evaluateStateValue(nextState, data);
  } else {
    const key = compressStateKey(nextState);
    const bucket = node.children[i][j];
    let child = bucket.get(key);
    if (!child) {
      child = createMctsNode(nextState, data, options, ctx, true);
      bucket.set(key, child);
      ctx.stats.treeNodes++;
      value = child.terminal != null ? child.terminal : child.initialValue;
    } else {
      ctx.stats.ttHits++;
      value = simulateTrajectory(child, depth + 1, data, options, ctx, random);
    }
  }

  if (depth + 1 > ctx.stats.maxDepthReached) ctx.stats.maxDepthReached = depth + 1;
  return updateNodeBackup(node, i, j, value, sigmaA, sigmaB, options);
}

function runMctsForState(state, data, options, ctx, random) {
  const root = createMctsNode(state, data, options, ctx, true);
  if (root.terminal != null) return root;

  const sims = options.simulations ?? DEFAULT_MCTS_OPTIONS.simulations;
  for (let s = 0; s < sims; s++) {
    if (
      options.timeBudgetMs != null &&
      Number.isFinite(options.timeBudgetMs) &&
      performance.now() - ctx.stats.started > options.timeBudgetMs
    ) {
      break;
    }
    ctx.stats.simulations++;
    simulateTrajectory(root, 0, data, options, ctx, random);
  }
  return root;
}

function evalMatrixPolicy(matrix, polA, polB) {
  let total = 0;
  for (let i = 0; i < matrix.length; i++) {
    let rowSum = 0;
    for (let j = 0; j < matrix[i].length; j++) rowSum += matrix[i][j] * polB[j];
    total += polA[i] * rowSum;
  }
  return total;
}

export function mctsTurnReport(state, source, options = {}) {
  const opts = { ...DEFAULT_MCTS_OPTIONS, ...options };
  const challengerMode = resolveChallengerOption(options.challenger);
  const data = compactData(state, source);
  const seed = ((options.seed ?? 20261009) + state.round * 0x9E3779B9) >>> 0;
  const random = mulberry32(seed);
  const ctx = {
    stats: {
      nodes: 0,
      simulations: 0,
      treeNodes: 1,
      ttHits: 0,
      maxDepthReached: 1,
      started: performance.now(),
    },
  };

  let actions;
  let matrix;
  let matrix0 = null;
  let matrix1 = null;

  if (challengerMode === 'split') {
    const state0 = { ...state, challenger: 0 };
    const state1 = { ...state, challenger: 1 };
    const halfOptions = {
      ...opts,
      simulations: Math.max(1, Math.floor(opts.simulations / 2)),
      timeBudgetMs: opts.timeBudgetMs != null ? opts.timeBudgetMs / 2 : null,
    };
    const root0 = createMctsNode(state0, data, halfOptions, ctx, false);
    const root1 = createMctsNode(state1, data, halfOptions, ctx, false);
    const avgPrior = root0.priorMatrix.map((row, i) =>
      row.map((v, j) => (v + root1.priorMatrix[i][j]) / 2)
    );
    const pruned = applyDominatedPrune(root0.actions, avgPrior, data);
    actions = pruned.actions;

    const filterRoot = (root) => {
      const keepA = pruned.keepA;
      const keepB = pruned.keepB;
      const fMat = (mat) =>
        mat
          .filter((_, i) => keepA[i])
          .map((row) => row.filter((__, j) => keepB[j]));
      root.actions = actions;
      root.priorMatrix = fMat(root.priorMatrix);
      root.visits = fMat(root.visits);
      root.valueSums = fMat(root.valueSums);
      root.qMatrix = fMat(root.qMatrix);
      root.children = fMat(root.children);
      root.visitsA = root.visitsA.filter((_, i) => keepA[i]);
      root.visitsB = root.visitsB.filter((_, j) => keepB[j]);
      root.regretsA = root.regretsA.filter((_, i) => keepA[i]);
      root.regretsB = root.regretsB.filter((_, j) => keepB[j]);
      root.strategySumA = root.strategySumA.filter((_, i) => keepA[i]);
      root.strategySumB = root.strategySumB.filter((_, j) => keepB[j]);
    };
    filterRoot(root0);
    filterRoot(root1);

    const halfSims = halfOptions.simulations;
    for (let s = 0; s < halfSims; s++) {
      if (
        opts.timeBudgetMs != null &&
        Number.isFinite(opts.timeBudgetMs) &&
        performance.now() - ctx.stats.started > opts.timeBudgetMs
      ) {
        break;
      }
      ctx.stats.simulations += 2;
      simulateTrajectory(root0, 0, data, opts, ctx, random);
      simulateTrajectory(root1, 0, data, opts, ctx, random);
    }
    matrix0 = root0.qMatrix;
    matrix1 = root1.qMatrix;
    matrix = matrix0.map((row, i) => row.map((v, j) => (v + matrix1[i][j]) / 2));
  } else {
    const baseState = state.challenger === challengerMode ? state : { ...state, challenger: challengerMode };
    const root = runMctsForState(baseState, data, opts, ctx, random);
    actions = root.actions;
    matrix = root.qMatrix;
  }

  const solution = solveMatrix(matrix, opts.matrixIterations);
  const samples = 1000;
  let cells;
  let identityCounts;
  let byIdentity;

  if (challengerMode === 'split') {
    const half = 500;
    const v0 = evalMatrixPolicy(matrix0, solution.a, solution.b);
    const v1 = evalMatrixPolicy(matrix1, solution.a, solution.b);
    identityCounts = [half, half];
    byIdentity = [
      { challenger: 0, count: half, outcomes: { win: v0, draw: 0, loss: 1 - v0 } },
      { challenger: 1, count: half, outcomes: { win: v1, draw: 0, loss: 1 - v1 } },
    ];
    cells = matrix.map((row, i) =>
      row.map((_, j) => {
        const w0 = Math.round(matrix0[i][j] * half);
        const w1 = Math.round(matrix1[i][j] * half);
        return {
          win: w0 + w1,
          draw: 0,
          loss: (half - w0) + (half - w1),
          byIdentity: [
            { win: w0, draw: 0, loss: half - w0, n: half },
            { win: w1, draw: 0, loss: half - w1, n: half },
          ],
        };
      })
    );
  } else {
    identityCounts = challengerMode === 0 ? [samples, 0] : [0, samples];
    byIdentity = [0, 1].map((c) =>
      c === challengerMode
        ? { challenger: c, count: samples, outcomes: { win: solution.value, draw: 0, loss: 1 - solution.value } }
        : { challenger: c, count: 0, outcomes: null }
    );
    cells = matrix.map((row) =>
      row.map((v) => {
        const w = Math.round(v * samples);
        const l = samples - w;
        return {
          win: w,
          draw: 0,
          loss: l,
          byIdentity: [0, 1].map((c) =>
            c === challengerMode ? { win: w, draw: 0, loss: l, n: samples } : { win: 0, draw: 0, loss: 0, n: 0 }
          ),
        };
      })
    );
  }

  return {
    version: MCTS_PLANNER_VERSION,
    planner: 'mcts',
    rules: state.rules,
    round: state.round,
    seed: options.seed ?? 0,
    samples,
    simulations: ctx.stats.simulations,
    actions,
    policies: [solution.a, solution.b],
    matrix,
    cells,
    outcomes: { win: solution.value, draw: 0, loss: 1 - solution.value },
    challengerMode,
    identityCounts,
    oddChallenger: null,
    byIdentity,
    value: solution.value,
    lower: solution.lower,
    upper: solution.upper,
    gap: solution.gap,
    searchDepth: ctx.stats.maxDepthReached,
    searchStats: {
      nodes: ctx.stats.nodes,
      simulations: ctx.stats.simulations,
      treeNodes: ctx.stats.treeNodes,
      ttHits: ctx.stats.ttHits,
      maxDepthReached: ctx.stats.maxDepthReached,
      ms: performance.now() - ctx.stats.started,
    },
    continuation: `同步蒙特卡洛树搜索 SM-MCTS（模拟 ${ctx.stats.simulations} 局，最大深度 ${ctx.stats.maxDepthReached}，真实 stepBattle 采样）。`,
    limitations: state.limitations || [],
    notice: 'SM-MCTS 直接调用真实 stepBattle 采样概率分支（暴击/控场/命中），并通过遗憾匹配收敛混合策略。',
  };
}

function argmax(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

export function planBattleWithMcts(startState, source, options = {}, hooks = {}) {
  const opts = { ...DEFAULT_MCTS_OPTIONS, ...options };
  const challengerMode = resolveChallengerOption(options.challenger);
  let virtual = cloneBattleState(startState);
  if (challengerMode === 0 || challengerMode === 1) virtual.challenger = challengerMode;
  const data = source;
  const rounds = [];
  const line = [];
  const stats = { nodes: 0, simulations: 0, ms: 0, turns: 0 };
  const branchMinProb = options.branchMinProb ?? 0.25;
  const mainLineActions = hooks.mainLineActions;
  const significantPolicyChoices = hooks.significantPolicyChoices;

  const maxRounds = options.maxRounds ?? startState.maxRounds ?? 10;
  while (!virtual.result && virtual.round < maxRounds) {
    if (hooks.shouldContinue && !hooks.shouldContinue()) break;
    hooks.onProgress?.({ phase: 'plan-analyzing', round: virtual.round + 1 });
    const report = mctsTurnReport(virtual, source, {
      ...opts,
      challenger: challengerMode,
      seed: (options.seed ?? 0) + virtual.round,
    });
    stats.nodes += report.searchStats.nodes;
    stats.simulations += report.searchStats.simulations;
    stats.ms += report.searchStats.ms;
    stats.turns++;
    const main = mainLineActions
      ? mainLineActions(report, virtual, data)
      : [
          structuredClone(report.actions[0][argmax(report.policies[0])]),
          structuredClone(report.actions[1][argmax(report.policies[1])]),
        ];
    const branches = significantPolicyChoices ? significantPolicyChoices(report, branchMinProb) : [];
    const order = previewSplitTurnOrder(virtual, main, data, challengerMode);
    rounds.push({ round: virtual.round + 1, main, report, branches, order });
    line.push(main);
    virtual = stepBattle(virtual, main, data);
    hooks.onProgress?.({ phase: 'plan-step', round: virtual.round, endResult: virtual.result });
  }
  return { rounds, line, endOnMainLine: virtual, searchStats: stats, challengerMode };
}
