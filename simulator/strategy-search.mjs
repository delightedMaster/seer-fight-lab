/**
 * Multi-turn simultaneous-move search for planning (not used in stepBattle).
 */
import { cloneBattleState, stepBattle, parseEffects, previewTurnOrder } from './engine.mjs';
import {
  legalActions,
  solveMatrix,
  projectedScore,
  compactData,
  expectedDamage,
} from './strategy.mjs';
import { traitApprox, beginTraitTurn, endTraitTurn } from './traits/index.mjs';
import { hasPriorityBlock } from './statuses.mjs';
import { isControlled, blocksFifthSkill } from './statuses.mjs';
import { gameStatKey } from './effects/ops.mjs';

export const SEARCH_PLANNER_VERSION = 'global-search-0.1';

export const DEFAULT_SEARCH_OPTIONS = {
  dMax: 4,
  dEndgame: 5,
  beamWidth: 10,
  timeBudgetMs: 500,
  nodeBudget: 12000,
  matrixIterations: 4000,
  endgameHpSumRatio: 0.55,
  endgameRound: 8,
};

/** Stage hash order only. Effect 4/5 indices use gameStatKey (4 speed, 5 accuracy). */
const STAT_KEYS = ['atk', 'def', 'spAtk', 'spDef', 'accuracy', 'spd'];
const STAGE_CAP = 6;

function terminalOutcome(state) {
  if (state.result === 'A') return 1;
  if (state.result === 'B') return 0;
  if (state.result === 'draw') return 0.5;
  return null;
}

function bestDamagingMove(fighter, data) {
  let best = null;
  let score = -1;
  for (const slot of fighter.moves) {
    if (slot.pp <= 0) continue;
    const move = data.moves.find((m) => m.ID === slot.id);
    if (!move || ![1, 2].includes(move.Category) || !(move.Power > 0)) continue;
    const s = move.Power * (move.Category === 1 ? 1.02 : 1);
    if (s > score) {
      score = s;
      best = move;
    }
  }
  return best;
}

/** Leaf evaluation V(s) for side A win rate scale. */
export function evaluateStateValue(state, data) {
  const end = terminalOutcome(state);
  if (end != null) return end;
  const [a, b] = state.fighters;
  const health = (a.hp / a.maxHp - b.hp / b.maxHp) * 0.38;
  const preferA = bestDamagingMove(a, data);
  const preferB = bestDamagingMove(b, data);
  const stageWeight = (f, move) => {
    if (!move) return 0;
    const k = move.Category === 1 ? 'atk' : 'spAtk';
    return (f.stages[k] || 0) * 0.06;
  };
  const stages = stageWeight(a, preferA) - stageWeight(b, preferB);
  const pp = (f) => f.moves.reduce((s, m) => s + Math.min(5, m.pp), 0);
  const ppTerm = (pp(a) - pp(b)) * 0.003;
  const ttk = (self, foe, move) => {
    if (!move || foe.hp <= 0) return 0;
    const scale = (n) => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
    const atkKey = move.Category === 1 ? 'atk' : 'spAtk';
    const defKey = move.Category === 1 ? 'def' : 'spDef';
    const raw =
      ((self.level * 0.4 + 2) * move.Power * (self.stats[atkKey] * scale(self.stages[atkKey] || 0)) /
        (foe.stats[defKey] * scale(foe.stages[defKey] || 0)) /
        50 +
        2) *
      (236 / 255);
    const perTurn = Math.max(1, raw);
    return Math.min(3, foe.hp / perTurn) * 0.04;
  };
  const ttkTerm = ttk(b, a, preferB) - ttk(a, b, preferA);
  return Math.max(0.02, Math.min(0.98, 0.5 + health + stages + ppTerm + ttkTerm));
}

function moveById(data, id) {
  return data.moves.find((m) => m.ID === id);
}

function spendsPp(fighter, action) {
  if (!Number.isInteger(action) || isControlled(fighter)) return false;
  const slot = fighter.moves.find((m) => m.id === action);
  return !(slot?.fifth && blocksFifthSkill(fighter));
}

function redundantSelfBuff(fighter, move) {
  if (move.Category !== 4 || (move.Power ?? 0) > 0) return false;
  try {
    const effects = parseEffects(move).filter((e) => e.id === 4);
    if (!effects.length) return false;
    return effects.every((e) => {
      const key = gameStatKey(e.args[0]);
      if (!key) return false;
      return (fighter.stages[key] || 0) >= STAGE_CAP;
    });
  } catch {
    return false;
  }
}

function uselessPotionFixed(fighter, action, data) {
  if (!action?.item) return false;
  if (action.item === 'hp') return fighter.hp >= fighter.maxHp;
  if (action.item === 'pp') {
    return fighter.moves.every((slot) => {
      const move = data.moves.find((m) => m.ID === slot.id);
      return !move || slot.pp >= move.MaxPP;
    });
  }
  return false;
}

function noEffectStatus(move, data) {
  if (move?.Category !== 4 || (move.Power ?? 0) > 0) return false;
  if (!move.SideEffect?.length) return true;
  try {
    parseEffects(move);
    return false;
  } catch {
    return true;
  }
}

export function pruneLegalActions(state, side, data) {
  const fighter = state.fighters[side];
  return legalActions(state, side).filter((action) => {
    if (action === null) return true;
    if (typeof action === 'object') return !uselessPotionFixed(fighter, action, data);
    const move = moveById(data, action);
    if (!move) return false;
    if (redundantSelfBuff(fighter, move)) return false;
    if (noEffectStatus(move, data)) return false;
    return true;
  });
}

function isDamagingAction(action, data) {
  if (!Number.isInteger(action)) return false;
  const move = moveById(data, action);
  return Boolean(move && [1, 2].includes(move.Category) && move.Power > 0);
}

export function eliminateDominated(matrix, { rowMask = null, colMask = null } = {}) {
  const n = matrix.length;
  const m = matrix[0]?.length ?? 0;
  const keepA = new Array(n).fill(true);
  const keepB = new Array(m).fill(true);
  for (let i = 0; i < n; i++) {
    for (let ip = 0; ip < n; ip++) {
      if (i === ip || !keepA[i] || !keepA[ip]) continue;
      if (rowMask && (!rowMask[i] || !rowMask[ip])) continue;
      let le = true;
      let strict = false;
      for (let j = 0; j < m; j++) {
        if (matrix[ip][j] < matrix[i][j] - 1e-9) {
          le = false;
          break;
        }
        if (matrix[ip][j] > matrix[i][j] + 1e-9) strict = true;
      }
      if (le && strict) keepA[i] = false;
    }
  }
  for (let j = 0; j < m; j++) {
    for (let jp = 0; jp < m; jp++) {
      if (j === jp || !keepB[j] || !keepB[jp]) continue;
      if (colMask && (!colMask[j] || !colMask[jp])) continue;
      let le = true;
      let strict = false;
      for (let i = 0; i < n; i++) {
        if (matrix[i][jp] > matrix[i][j] + 1e-9) {
          le = false;
          break;
        }
        if (matrix[i][jp] < matrix[i][j] - 1e-9) strict = true;
      }
      if (le && strict) keepB[j] = false;
    }
  }
  return { keepA, keepB };
}

function applyDominatedPrune(actions, matrix, data) {
  const rowMask = actions[0].map((a) => isDamagingAction(a, data));
  const colMask = actions[1].map((a) => isDamagingAction(a, data));
  const { keepA, keepB } = eliminateDominated(matrix, { rowMask, colMask });
  const a = actions[0].filter((_, i) => keepA[i]);
  const b = actions[1].filter((_, j) => keepB[j]);
  const newM = [];
  let ii = 0;
  for (let i = 0; i < actions[0].length; i++) {
    if (!keepA[i]) continue;
    const row = [];
    let jj = 0;
    for (let j = 0; j < actions[1].length; j++) {
      if (!keepB[j]) continue;
      row.push(matrix[i][j]);
      jj++;
    }
    newM.push(row);
    ii++;
  }
  return { actions: [a, b], matrix: newM };
}

function applyExpectedStages(self, move, data) {
  if (!move || move.Category !== 4) return;
  try {
    const hit = move.MustHit
      ? 1
      : Math.min(1, Math.max(0, (move.Accuracy * (self.stages.accuracy >= 0 ? (2 + self.stages.accuracy) / 2 : 2 / (2 - self.stages.accuracy))) / 100));
    for (const e of parseEffects(move).filter((x) => x.id === 4)) {
      const delta = e.args[2];
      const chance = (e.args[1] ?? 100) / 100;
      const key = gameStatKey(e.args[0]);
      if (!key || !delta) continue;
      const applied = delta * hit * chance;
      const cur = self.stages[key] || 0;
      self.stages[key] = Math.max(-STAGE_CAP, Math.min(STAGE_CAP, cur + applied));
    }
  } catch {
    /* ignore */
  }
}

function spendPpSlot(fighter, action) {
  if (!spendsPp(fighter, action)) return;
  const slot = fighter.moves.find((m) => m.id === action);
  if (slot) slot.pp = Math.max(0, slot.pp - 1);
}

const scale = (n) => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
const statOf = (f, k) => f.stats[k] * scale(f.stages[k] || 0);

/** Expected one-turn transition for search only. */
export function expectedStepState(state, actions, data) {
  const next = cloneBattleState(state);
  if (next.result) return next;
  next.round += 1;
  beginTraitTurn(next.fighters);
  const hp = [next.fighters[0].hp, next.fighters[1].hp];
  for (let i = 0; i < 2; i++) {
    const fighter = next.fighters[i];
    if (!fighter.traits?.length) continue;
    const gained = traitApprox(fighter, next.fighters[1 - i], 'turnStart', next).heal;
    if (gained) hp[i] = Math.min(fighter.maxHp, hp[i] + gained);
  }
  const heal = [0, 0];
  const priority = actions.map((action, i) => {
    if (action?.item) return Infinity;
    if (Number.isInteger(action) && hasPriorityBlock(next.fighters[i])) return -999;
    let value = Number.isInteger(action) ? (moveById(data, action)?.Priority ?? -999) : -999;
    const fighter = next.fighters[i];
    if (Number.isInteger(action) && fighter.nextPriority) value += fighter.nextPriority;
    if (Number.isInteger(action) && fighter.traits?.length) {
      value += traitApprox(fighter, next.fighters[1 - i], 'priority', next).priorityAdd;
    }
    return value;
  });
  let order = [0, 1];
  const bothItems = actions.every((action) => action?.item);
  if (
    !bothItems &&
    (priority[0] < priority[1] ||
      (priority[0] === priority[1] && statOf(next.fighters[0], 'spd') < statOf(next.fighters[1], 'spd')))
  ) {
    order = [1, 0];
  }
  const struck = [false, false];
  for (const i of order) {
    if (hp[0] <= 0 || hp[1] <= 0) break;
    const action = actions[i];
    const self = next.fighters[i];
    const foe = next.fighters[1 - i];
    if (!action) continue;
    if (action.item === 'hp') {
      hp[i] = Math.min(self.maxHp, hp[i] + 250);
      continue;
    }
    if (action.item === 'pp') {
      for (const slot of self.moves) {
        const move = moveById(data, slot.id);
        if (move) slot.pp = Math.min(move.MaxPP, slot.pp + Math.min(20, move.MaxPP - slot.pp));
      }
      continue;
    }
    const move = moveById(data, action);
    if (!move) continue;
    spendPpSlot(self, action);
    applyExpectedStages(self, move, data);
    const blow = expectedDamage(self, foe, move, data, next, {armDurations: true, commitCharges: true});
    hp[1 - i] = Math.max(0, hp[1 - i] - blow.dealt);
    if (blow.recoil) hp[i] = Math.max(0, hp[i] - blow.recoil);
    if (blow.attacked) struck[1 - i] = true;
    heal[i] += blow.heal;
  }
  for (let i = 0; i < 2; i++) {
    const fighter = next.fighters[i];
    if (struck[i] && fighter.traits?.length) {
      if (!fighter.traitState) fighter.traitState = {};
      fighter.traitState['mark:struck'] = {k: 'mark', a: 1, p: 0, l: 0, b: next.round, e: 0};
    }
    if (hp[i] > 0 && fighter.traits?.length) {
      const end = traitApprox(fighter, next.fighters[1 - i], 'turnEnd', next, {armDurations: true});
      if (end.heal) hp[i] += end.heal;
    }
    hp[i] = Math.max(0, Math.min(fighter.maxHp, hp[i] + heal[i]));
    fighter.hp = hp[i];
  }
  endTraitTurn(next.fighters, next.round);
  if (hp[0] <= 0 && hp[1] <= 0) next.result = 'draw';
  else if (hp[0] <= 0) next.result = 'B';
  else if (hp[1] <= 0) next.result = 'A';
  else if (next.round >= (next.maxRounds ?? state.maxRounds ?? 10)) next.result = 'draw';
  next.events = [];
  return next;
}

function compressStateKey(state) {
  const bucket = (hp, max) => Math.min(10, Math.floor((hp / max) * 10));
  const f = (fighter, side) =>
    `${side}:${bucket(fighter.hp, fighter.maxHp)}:${STAT_KEYS.map((k) => fighter.stages[k] || 0).join(',')}:${fighter.moves.map((m) => m.pp).join(',')}`;
  return `${state.round}|${f(state.fighters[0], 0)}|${f(state.fighters[1], 1)}`;
}

function adaptiveDepth(state, options) {
  const sumHp = state.fighters[0].hp + state.fighters[1].hp;
  const sumMax = state.fighters[0].maxHp + state.fighters[1].maxHp;
  if (state.round + 1 >= options.endgameRound || sumHp / sumMax <= options.endgameHpSumRatio) {
    return options.dEndgame;
  }
  return options.dMax;
}

function searchValue(state, depth, data, options, ctx) {
  const end = terminalOutcome(state);
  if (end != null) return end;
  if (depth <= 0) return evaluateStateValue(state, data);

  const key = `${compressStateKey(state)}|d${depth}`;
  const cached = ctx.tt.get(key);
  if (cached != null) {
    ctx.stats.ttHits++;
    return cached;
  }

  if (ctx.stats.nodes >= options.nodeBudget || performance.now() - ctx.stats.started > options.timeBudgetMs) {
    return evaluateStateValue(state, data);
  }

  let actions = [
    pruneLegalActions(state, 0, data),
    pruneLegalActions(state, 1, data),
  ];
  if (!actions[0].length || !actions[1].length) return evaluateStateValue(state, data);

  const quick = actions[0].map((a) => actions[1].map((b) => projectedScore(state, data, a, b)));
  const pruned = applyDominatedPrune(actions, quick, data);
  actions = pruned.actions;
  const matrix = pruned.matrix.map((row) => [...row]);

  const pairs = [];
  for (let i = 0; i < actions[0].length; i++) {
    for (let j = 0; j < actions[1].length; j++) pairs.push({ i, j, q: matrix[i][j] });
  }
  pairs.sort((x, y) => y.q - x.q);

  for (const { i, j } of pairs.slice(0, options.beamWidth)) {
    ctx.stats.nodes++;
    const child = expectedStepState(state, [actions[0][i], actions[1][j]], data);
    matrix[i][j] = searchValue(child, depth - 1, data, options, ctx);
  }

  const solution = solveMatrix(matrix, options.matrixIterations);
  ctx.tt.set(key, solution.value);
  return solution.value;
}

export function searchTurnReport(state, source, options = {}) {
  const opts = { ...DEFAULT_SEARCH_OPTIONS, ...options };
  const data = compactData(state, source);
  const depth = options.depth ?? adaptiveDepth(state, opts);
  const ctx = {
    tt: new Map(),
    stats: { nodes: 0, ttHits: 0, started: performance.now(), depth },
  };

  let actions = [pruneLegalActions(state, 0, data), pruneLegalActions(state, 1, data)];
  const quick = actions[0].map((a) => actions[1].map((b) => projectedScore(state, data, a, b)));
  const pruned = applyDominatedPrune(actions, quick, data);
  actions = pruned.actions;
  const matrix = pruned.matrix.map((row) => [...row]);
  const pairs = [];
  for (let i = 0; i < actions[0].length; i++) {
    for (let j = 0; j < actions[1].length; j++) pairs.push({ i, j, q: matrix[i][j] });
  }
  pairs.sort((x, y) => y.q - x.q);

  for (const { i, j } of pairs.slice(0, opts.beamWidth)) {
    ctx.stats.nodes++;
    const child = expectedStepState(state, [actions[0][i], actions[1][j]], data);
    matrix[i][j] = searchValue(child, depth - 1, data, opts, ctx);
  }

  const solution = solveMatrix(matrix, opts.matrixIterations);
  const cells = matrix.map((row) =>
    row.map((v) => ({
      win: Math.round(v * 1000),
      draw: 0,
      loss: Math.round((1 - v) * 1000),
    }))
  );
  const samples = 1000;
  const report = {
    version: SEARCH_PLANNER_VERSION,
    planner: 'global-search',
    rules: state.rules,
    round: state.round,
    seed: options.seed ?? 0,
    samples,
    simulations: actions[0].length * actions[1].length,
    actions,
    policies: [solution.a, solution.b],
    matrix,
    cells,
    outcomes: { win: solution.value, draw: 0, loss: 1 - solution.value },
    value: solution.value,
    lower: solution.lower,
    upper: solution.upper,
    gap: solution.gap,
    searchDepth: depth,
    searchStats: {
      nodes: ctx.stats.nodes,
      ttHits: ctx.stats.ttHits,
      ms: performance.now() - ctx.stats.started,
    },
    continuation: `多回合搜索（深度 ${depth}，期望一步转移）；叶节点用 V(s)。`,
    limitations: state.limitations || [],
    notice: '规划用期望转移与 V(s)；Monte Carlo 仍用完整 stepBattle。',
  };
  return report;
}

export function planBattleWithSearch(startState, source, options = {}, hooks = {}) {
  const opts = { ...DEFAULT_SEARCH_OPTIONS, ...options };
  let virtual = cloneBattleState(startState);
  const data = source;
  const rounds = [];
  const line = [];
  const stats = { nodes: 0, ms: 0, turns: 0 };
  const branchMinProb = options.branchMinProb ?? 0.25;
  const mainLineActions = hooks.mainLineActions;
  const significantPolicyChoices = hooks.significantPolicyChoices;

  const maxRounds = options.maxRounds ?? startState.maxRounds ?? 10;
  while (!virtual.result && virtual.round < maxRounds) {
    if (hooks.shouldContinue && !hooks.shouldContinue()) break;
    hooks.onProgress?.({ phase: 'plan-analyzing', round: virtual.round + 1 });
    const depth = options.fixedDepth ?? adaptiveDepth(virtual, opts);
    const report = searchTurnReport(virtual, source, { ...opts, depth, seed: (options.seed ?? 0) + virtual.round });
    stats.nodes += report.searchStats.nodes;
    stats.ms += report.searchStats.ms;
    stats.turns++;
    const main = mainLineActions
      ? mainLineActions(report, virtual, data)
      : [
          structuredClone(report.actions[0][argmax(report.policies[0])]),
          structuredClone(report.actions[1][argmax(report.policies[1])]),
        ];
    const branches = significantPolicyChoices ? significantPolicyChoices(report, branchMinProb) : [];
    const order = previewTurnOrder(virtual, main, data);
    rounds.push({ round: virtual.round + 1, main, report, branches, order });
    line.push(main);
    virtual = stepBattle(virtual, main, data);
    hooks.onProgress?.({ phase: 'plan-step', round: virtual.round, endResult: virtual.result });
  }
  return { rounds, line, endOnMainLine: virtual, searchStats: stats };
}

function argmax(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

