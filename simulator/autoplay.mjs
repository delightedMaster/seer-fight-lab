/** Per-turn auto-play: strategic plan (mixed strategy) vs Monte Carlo outcome averaging. */

import {
  stepBattle,
  cloneBattleState,
  previewTurnOrder,
  effectiveness,
  stabMultiplier,
} from './engine.mjs';
import { legalActions, resolveChallengerOption, trialSchedule } from './strategy.mjs';

export function samplePolicyIndex(probabilities, random = Math.random) {
  let r = random();
  for (let i = 0; i < probabilities.length; i++) {
    r -= probabilities[i];
    if (r <= 0) return i;
  }
  return probabilities.length - 1;
}

export function chooseFromStrategy(result, random = Math.random) {
  return result.actions.map((choices, side) =>
    structuredClone(choices[samplePolicyIndex(result.policies[side], random)])
  );
}

export function canReuseStrategyReport(report, battle, { samples, seed, approximate, challenger }) {
  if (!report) return false;
  const analysisSeed = (seed + battle.round) >>> 0;
  const mode = resolveChallengerOption(challenger);
  const reportMode = report.challengerMode ?? 'split';
  return (
    report.round === battle.round &&
    report.samples === samples &&
    report.seed === analysisSeed &&
    !!report.approximate === approximate &&
    reportMode === mode
  );
}

function actionPayoff(report, side, index) {
  if (side === 0) {
    return report.matrix[index].reduce((s, v, j) => s + v * report.policies[1][j], 0);
  }
  return report.matrix.reduce((s, row, i) => s + row[index] * report.policies[0][i], 0);
}

function actionTieScore(action, self, opponent, data) {
  if (action === null) return -1;
  if (typeof action === 'object') return -1e6;
  if (!self || !opponent || !data) return 0;
  const move = data.moves.find((m) => m.ID === action);
  if (!move) return 0;
  if (![1, 2].includes(move.Category)) return 0;
  const eff = effectiveness(move.Type, opponent.type, data);
  const stab = stabMultiplier(self.type, move.Type, data);
  return move.Power * eff * stab;
}

/** Pick argmax policy mass; include status/setup moves when they share the top mass. */
function mainLineCandidates(choices, pol, self, opponent, data) {
  const indices = choices.map((_, i) => i);
  const maxP = Math.max(...pol);
  const top = indices.filter((i) => pol[i] >= maxP - 1e-9);
  if (top.length <= 1) return top;
  const damaging = top.filter((i) => actionTieScore(choices[i], self, opponent, data) > 0);
  return damaging.length ? damaging : top;
}

export function mainLineActions(report, state, data) {
  const fighters = state?.fighters;
  return report.actions.map((choices, side) => {
    const pol = report.policies[side];
    const self = fighters?.[side];
    const opponent = fighters?.[1 - side];
    const candidates = mainLineCandidates(choices, pol, self, opponent, data);
    let best = candidates[0];
    for (let k = 1; k < candidates.length; k++) {
      const i = candidates[k];
      const payI = actionPayoff(report, side, i);
      const payB = actionPayoff(report, side, best);
      if (side === 0) {
        if (payI > payB + 1e-9) best = i;
        else if (Math.abs(payI - payB) <= 1e-9) {
          const sI = actionTieScore(choices[i], self, opponent, data);
          const sB = actionTieScore(choices[best], self, opponent, data);
          if (sI > sB) best = i;
        }
      } else {
        if (payI < payB - 1e-9) best = i;
        else if (Math.abs(payI - payB) <= 1e-9) {
          const sI = actionTieScore(choices[i], self, opponent, data);
          const sB = actionTieScore(choices[best], self, opponent, data);
          if (sI > sB) best = i;
        }
      }
    }
    return structuredClone(choices[best]);
  });
}

export function significantPolicyChoices(report, threshold = 0.25) {
  return report.actions.map((choices, side) =>
    choices
      .map((action, i) => ({ action, p: report.policies[side][i], index: i }))
      .filter((x) => x.p >= threshold)
      .sort((a, b) => b.p - a.p)
  );
}

export function isBranchingRound(report, threshold = 0.25) {
  const sig = significantPolicyChoices(report, threshold);
  return sig[0].length >= 2 || sig[1].length >= 2;
}

export function notableBranches(report, minProb = 0.05) {
  return significantPolicyChoices(report, minProb);
}

export function actionsEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a === 'object' && typeof b === 'object') {
    return a.type === b.type && a.item === b.item;
  }
  return a === b;
}

export function lineKey(line) {
  return JSON.stringify(line);
}

export function lineWithDeviation(baseLine, roundIndex, side, action) {
  const line = baseLine.map((pair) => [structuredClone(pair[0]), structuredClone(pair[1])]);
  line[roundIndex][side] = structuredClone(action);
  return line;
}

/**
 * Single-round deviations from the main script (later rounds keep main-line actions).
 * Does not enumerate joint combinations across sides.
 */
export function branchLineCandidates(plan, threshold = 0.25) {
  const candidates = [
    { id: 'main', kind: 'main', label: '主线', line: plan.line.map((p) => [p[0], p[1]]), mass: 1 },
  ];
  const seen = new Set([lineKey(candidates[0].line)]);
  for (let r = 0; r < plan.rounds.length; r++) {
    const report = plan.rounds[r].report;
    if (!isBranchingRound(report, threshold)) continue;
    const sig = significantPolicyChoices(report, threshold);
    const mainPair = plan.line[r];
    for (let side = 0; side < 2; side++) {
      if (sig[side].length < 2) continue;
      for (const alt of sig[side]) {
        if (actionsEqual(alt.action, mainPair[side])) continue;
        const line = lineWithDeviation(plan.line, r, side, alt.action);
        const key = lineKey(line);
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          id: `deviate-r${r + 1}-s${side}-i${alt.index}`,
          kind: 'branch',
          label: `第 ${r + 1} 回合 · ${side ? 'B' : 'A'} 方改为次优行动（约 ${(alt.p * 100).toFixed(0)}%）`,
          line,
          mass: alt.p,
          round: r + 1,
          side,
        });
      }
    }
  }
  return candidates;
}

export function roundActionStats(report) {
  const samples = report.samples;
  const a = report.actions[0].map((action, i) => {
    let aWin = 0;
    let draw = 0;
    let bWin = 0;
    for (let j = 0; j < report.actions[1].length; j++) {
      const w = report.policies[1][j];
      const c = report.cells[i][j];
      aWin += w * (c.win / samples);
      draw += w * (c.draw / samples);
      bWin += w * (c.loss / samples);
    }
    return { action, p: report.policies[0][i], aWin, draw, bWin, aScore: aWin + draw * 0.5 };
  });
  const b = report.actions[1].map((action, j) => {
    let aWin = 0;
    let draw = 0;
    let bWin = 0;
    for (let i = 0; i < report.actions[0].length; i++) {
      const w = report.policies[0][i];
      const c = report.cells[i][j];
      aWin += w * (c.win / samples);
      draw += w * (c.draw / samples);
      bWin += w * (c.loss / samples);
    }
    return { action, p: report.policies[1][j], aWin, draw, bWin, aScore: aWin + draw * 0.5 };
  });
  return { a, b };
}

export function wilsonInterval(successes, n, z = 1.96) {
  if (!n) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

export function perspectiveOutcomes(aggregate, side) {
  const mapOutcome = (o) =>
    o ? (side === 0 ? { ...o } : { win: o.loss, draw: o.draw, loss: o.win }) : null;
  const mapCi = (ci) => (ci ? (side === 0 ? ci.win : ci.loss) : null);
  const byIdentity = aggregate.byIdentity
    ? [0, 1].map((role) => {
        const entry = aggregate.byIdentity[role === 0 ? side : 1 - side];
        if (!entry) return null;
        return {
          challenger: entry.challenger,
          role: role === 0 ? 'challenger' : 'challenged',
          count: entry.count,
          outcomes: mapOutcome(entry.outcomes),
          ciSelf: mapCi(entry.ci),
        };
      })
    : null;
  if (side === 0) {
    return {
      win: aggregate.outcomes.win,
      draw: aggregate.outcomes.draw,
      loss: aggregate.outcomes.loss,
      ciSelf: aggregate.ci.win,
      byIdentity,
    };
  }
  return {
    win: aggregate.outcomes.loss,
    draw: aggregate.outcomes.draw,
    loss: aggregate.outcomes.win,
    ciSelf: aggregate.ci.loss,
    byIdentity,
  };
}

export function winIntervalsOverlap(a, b) {
  return !(a.ci.win.high < b.ci.win.low || b.ci.win.high < a.ci.win.low);
}

export function perspectiveIntervalsOverlap(aAgg, bAgg, side) {
  const ca = perspectiveOutcomes(aAgg, side).ciSelf;
  const cb = perspectiveOutcomes(bAgg, side).ciSelf;
  return !(ca.high < cb.low || cb.high < ca.low);
}

/** Merge branch candidates whose A-win Wilson intervals overlap (statistically tied). */
export function mergeBranchCandidates(evaluatedBranches) {
  const sorted = [...evaluatedBranches].sort(
    (x, y) => y.aggregate.outcomes.win - x.aggregate.outcomes.win
  );
  const merged = [];
  for (const entry of sorted) {
    const bucket = merged.find((m) => winIntervalsOverlap(m.aggregate, entry.aggregate));
    if (!bucket) {
      merged.push({
        ...entry,
        mergedIds: [entry.id],
        mergedMass: entry.mass ?? 0,
      });
      continue;
    }
    bucket.mergedIds.push(entry.id);
    bucket.mergedMass += entry.mass ?? 0;
    bucket.label =
      bucket.mergedIds.length > 1
        ? `${bucket.label} 等 ${bucket.mergedIds.length} 条相近分支（已合并）`
        : bucket.label;
  }
  return merged;
}

export function mergeBranchCandidatesForSide(evaluatedBranches, side) {
  const sorted = [...evaluatedBranches].sort(
    (x, y) =>
      perspectiveOutcomes(y.aggregate, side).win - perspectiveOutcomes(x.aggregate, side).win
  );
  const merged = [];
  for (const entry of sorted) {
    const bucket = merged.find((m) =>
      perspectiveIntervalsOverlap(m.aggregate, entry.aggregate, side)
    );
    if (!bucket) {
      merged.push({
        ...entry,
        mergedIds: [entry.id],
        mergedMass: entry.mass ?? 0,
      });
      continue;
    }
    bucket.mergedIds.push(entry.id);
    bucket.mergedMass += entry.mass ?? 0;
    bucket.label =
      bucket.mergedIds.length > 1
        ? `${bucket.label} 等 ${bucket.mergedIds.length} 条相近分支（已合并）`
        : bucket.label;
  }
  return merged;
}

export function summarizeBranchDisplay(evaluated, { topN = 3 } = {}) {
  return summarizeBranchDisplayForSide(evaluated, 0, { topN });
}

export function summarizeBranchDisplayForSide(evaluated, side, { topN = 3 } = {}) {
  const main = evaluated.find((c) => c.kind === 'main');
  const branches = evaluated.filter((c) => c.kind === 'branch' && c.side === side);
  const merged = mergeBranchCandidatesForSide(branches, side);
  merged.sort(
    (a, b) =>
      perspectiveOutcomes(b.aggregate, side).win - perspectiveOutcomes(a.aggregate, side).win
  );
  const top = merged.slice(0, topN);
  const rest = merged.slice(topN);
  let restSummary = null;
  if (rest.length) {
    const mass = rest.reduce((s, c) => s + (c.mergedMass ?? c.mass ?? 0), 0);
    const weightSum = rest.reduce((s, c) => s + (c.mergedMass ?? c.mass ?? 1), 0);
    const avgWin =
      rest.reduce(
        (s, c) =>
          s + perspectiveOutcomes(c.aggregate, side).win * (c.mergedMass ?? c.mass ?? 1),
        0
      ) / weightSum;
    restSummary = { count: rest.length, mass, avgWin };
  }
  return { side, main, topBranches: top, restSummary };
}

/** When RNG diverges from planning, a scripted move may lack PP; fall back per lab potion rules. */
export function coerceReplayActions(state, planned, data) {
  return planned.map((action, side) => {
    if (action === null) return null;
    if (typeof action === 'object' && action?.item) return structuredClone(action);
    if (!Number.isInteger(action)) return action;
    const slot = state.fighters[side].moves.find((m) => m.id === action);
    if (slot && slot.pp > 0) return action;
    const legal = legalActions(state, side);
    if (legal.some((a) => a === action)) return action;
    const ppItem = legal.find((a) => a?.item === 'pp');
    if (ppItem) return { type: 'item', item: 'pp' };
    const otherSkill = legal.find((a) => Number.isInteger(a));
    if (otherSkill != null) return otherSkill;
    const hpItem = legal.find((a) => a?.item === 'hp');
    if (hpItem) return { type: 'item', item: 'hp' };
    return null;
  });
}

/**
 * Replay a fixed per-round action line with common random numbers across trials.
 */
export function simulateActionLine(start, data, line, { repetitions, seed, challenger }) {
  if (!Number.isInteger(repetitions) || repetitions < 1) throw Error('重复次数无效');
  const schedule = trialSchedule(repetitions, seed >>> 0, challenger);
  const trialSeeds = schedule.seeds;
  let win = 0;
  let draw = 0;
  let loss = 0;
  const countsByIdentity = [
    { win: 0, draw: 0, loss: 0, n: 0 },
    { win: 0, draw: 0, loss: 0, n: 0 },
  ];
  const rounds = line.length;
  const hpSumA = Array(rounds).fill(0);
  const hpSumB = Array(rounds).fill(0);

  for (let k = 0; k < repetitions; k++) {
    const trial = trialSeeds[k];
    const trialChallenger = schedule.challengers[k];
    let state = cloneBattleState(start);
    state.rng = trial;
    state.challenger = trialChallenger;
    state.events = [];
    for (let r = 0; r < line.length && !state.result; r++) {
      const actions = coerceReplayActions(state, line[r], data);
      state = stepBattle(state, actions, data);
      hpSumA[r] += state.fighters[0].hp;
      hpSumB[r] += state.fighters[1].hp;
    }
    const bucket = countsByIdentity[trialChallenger];
    bucket.n++;
    if (state.result === 'A') {
      win++;
      bucket.win++;
    } else if (state.result === 'B') {
      loss++;
      bucket.loss++;
    } else {
      draw++;
      bucket.draw++;
    }
  }

  const byIdentity = [0, 1].map((c) => {
    const b = countsByIdentity[c];
    if (!b.n) {
      return {
        challenger: c,
        count: 0,
        counts: { win: 0, draw: 0, loss: 0 },
        outcomes: null,
        ci: null,
      };
    }
    return {
      challenger: c,
      count: b.n,
      counts: { win: b.win, draw: b.draw, loss: b.loss },
      outcomes: { win: b.win / b.n, draw: b.draw / b.n, loss: b.loss / b.n },
      ci: {
        win: wilsonInterval(b.win, b.n),
        draw: wilsonInterval(b.draw, b.n),
        loss: wilsonInterval(b.loss, b.n),
      },
    };
  });

  return {
    repetitions,
    seed: seed >>> 0,
    trialSeeds,
    challengerMode: schedule.mode,
    identityCounts: [countsByIdentity[0].n, countsByIdentity[1].n],
    oddChallenger: schedule.oddChallenger,
    byIdentity,
    outcomes: { win: win / repetitions, draw: draw / repetitions, loss: loss / repetitions },
    counts: { win, draw, loss },
    ci: {
      win: wilsonInterval(win, repetitions),
      draw: wilsonInterval(draw, repetitions),
      loss: wilsonInterval(loss, repetitions),
    },
    meanHpPerRound: Array.from({ length: rounds }, (_, r) => ({
      a: hpSumA[r] / repetitions,
      b: hpSumB[r] / repetitions,
      aMax: start.fighters[0].maxHp,
      bMax: start.fighters[1].maxHp,
    })),
  };
}

export function evaluateLineCatalog(startState, data, candidates, { repetitions, seed, challenger }) {
  return candidates.map((candidate) => ({
    ...candidate,
    aggregate: simulateActionLine(startState, data, candidate.line, { repetitions, seed, challenger }),
  }));
}

function previewPlanOrder(state, actions, data, challengerMode) {
  if (challengerMode === 0 || challengerMode === 1) {
    const fixed = state.challenger === challengerMode ? state : { ...state, challenger: challengerMode };
    return previewTurnOrder(fixed, actions, data);
  }
  const o0 = previewTurnOrder({ ...state, challenger: 0 }, actions, data);
  const o1 = previewTurnOrder({ ...state, challenger: 1 }, actions, data);
  if (o0.first === o1.first && o0.second === o1.second && o0.label === o1.label) return o0;
  return {
    ...o0,
    first: null,
    second: null,
    identityDependent: true,
    label: `${o0.label.split('：')[0]}：视挑战方身份而定`,
  };
}

export async function buildStrategicPlan({
  startState,
  data,
  analyze,
  shouldContinue = () => true,
  maxRounds = 10,
  branchMinProb = 0.25,
  onProgress = () => {},
  planner = 'global-search',
  searchOptions = {},
  challenger,
}) {
  const challengerMode = resolveChallengerOption(challenger ?? searchOptions.challenger);
  if (planner === 'mcts') {
    const { planBattleWithMcts } = await import('./strategy-mcts.mjs');
    return planBattleWithMcts(
      startState,
      data,
      { ...searchOptions, challenger: challengerMode, branchMinProb, seed: searchOptions.seed, maxRounds },
      {
        shouldContinue,
        onProgress,
        mainLineActions,
        significantPolicyChoices,
      }
    );
  }
  if (planner === 'global-search') {
    const { planBattleWithSearch } = await import('./strategy-search.mjs');
    return planBattleWithSearch(
      startState,
      data,
      { ...searchOptions, challenger: challengerMode, branchMinProb, seed: searchOptions.seed, maxRounds },
      {
        shouldContinue,
        onProgress,
        mainLineActions,
        significantPolicyChoices,
      }
    );
  }
  let virtual = cloneBattleState(startState);
  if (challengerMode === 0 || challengerMode === 1) virtual.challenger = challengerMode;
  const rounds = [];
  const line = [];
  while (!virtual.result && virtual.round < maxRounds) {
    if (!shouldContinue()) break;
    onProgress({ phase: 'plan-analyzing', round: virtual.round + 1 });
    const report = await analyze(virtual);
    if (!shouldContinue()) break;
    const main = mainLineActions(report, virtual, data);
    const branches = significantPolicyChoices(report, branchMinProb);
    const order = previewPlanOrder(virtual, main, data, challengerMode);
    rounds.push({ round: virtual.round + 1, main, branches, order, report });
    line.push(main);
    virtual = stepBattle(virtual, main, data);
    onProgress({ phase: 'plan-step', round: virtual.round, endResult: virtual.result });
  }
  return { rounds, line, endOnMainLine: virtual, challengerMode };
}

export async function runBattleSimulation({
  startState,
  data,
  analyze,
  shouldContinue = () => true,
  repetitions,
  monteCarloSeed,
  branchThreshold = 0.25,
  onProgress = () => {},
  planner = 'global-search',
  searchOptions = {},
  maxRounds = 10,
  challenger,
}) {
  const challengerMode = resolveChallengerOption(challenger ?? searchOptions.challenger);
  const plan = await buildStrategicPlan({
    startState,
    data,
    analyze,
    shouldContinue,
    branchMinProb: branchThreshold,
    onProgress: (p) => onProgress({ ...p, stage: 'plan' }),
    planner,
    searchOptions,
    challenger: challengerMode,
    maxRounds: searchOptions.maxRounds ?? maxRounds ?? startState.maxRounds ?? 10,
  });
  if (!shouldContinue() || !plan.line.length) return { plan, evaluated: [], display: null, challengerMode };

  const candidates = branchLineCandidates(plan, branchThreshold);
  onProgress({ stage: 'monte-carlo', phase: 'start', total: candidates.length, repetitions });
  const evaluated = [];
  for (let i = 0; i < candidates.length; i++) {
    if (!shouldContinue()) break;
    onProgress({ stage: 'monte-carlo', phase: 'line', index: i + 1, total: candidates.length });
    evaluated.push({
      ...candidates[i],
      aggregate: simulateActionLine(startState, data, candidates[i].line, {
        repetitions,
        seed: monteCarloSeed,
        challenger: challengerMode,
      }),
    });
  }
  onProgress({ stage: 'monte-carlo', phase: 'done' });
  const displayBySide = [0, 1].map((side) =>
    summarizeBranchDisplayForSide(evaluated, side, { topN: 3 })
  );
  return { plan, evaluated, displayBySide, challengerMode };
}

export async function runAutoPlayLoop({
  getBattle,
  shouldContinue,
  analyze,
  step,
  onProgress = () => {},
  roundLog: externalLog,
}) {
  const roundLog = externalLog ?? [];
  while (shouldContinue() && !getBattle().result) {
    const battle = getBattle();
    const roundIndex = battle.round;
    onProgress({ phase: 'analyzing', round: roundIndex + 1 });
    const report = await analyze();
    if (!shouldContinue()) break;
    const submitted = chooseFromStrategy(report);
    roundLog.push({
      round: roundIndex + 1,
      submitted,
      outcomes: { ...report.outcomes },
      report,
    });
    onProgress({ phase: 'settling', round: roundIndex + 1, submitted });
    step(submitted);
    if (!shouldContinue()) break;
  }
  return { battle: getBattle(), roundLog };
}

export function estimateRemainingMs({ completedTurnMs, roundsDone, maxRounds = 10 }) {
  if (!completedTurnMs.length) return null;
  const avg = completedTurnMs.reduce((s, n) => s + n, 0) / completedTurnMs.length;
  const remaining = Math.max(0, maxRounds - roundsDone);
  return Math.round(avg * remaining);
}

/** `estimateRemainingMs` returns milliseconds. Sub-second values are not whole seconds. */
export function formatEta(ms) {
  if (ms == null || !Number.isFinite(ms)) return '';
  if (ms < 1000) return '不到 1 秒';
  const s = Math.round(ms / 1000);
  return s < 60 ? `约 ${s} 秒剩余` : `约 ${Math.ceil(s / 60)} 分钟剩余`;
}
