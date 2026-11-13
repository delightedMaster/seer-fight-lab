/**
 * Multi-turn simultaneous-move search for planning (not used in stepBattle).
 */
import { cloneBattleState, stepBattle, parseEffects, previewTurnOrder, stageMultiplier, accuracyStageMultiplier, stagedStat, actingSpeed, attackRollRaw, actingOrder, challengerOf, bothForcedFirst, battleRandom, tickRoundEffects } from './engine.mjs';
import {
  legalActions,
  solveMatrix,
  projectedScore,
  compactData,
  expectedDamage,
  effectiveMovePower,
  actionPriorityValue,
  roundStartExpectation,
  resolveChallengerOption,
} from './strategy.mjs';
import { traitApprox, beginTraitTurn, endTraitTurn } from './traits/index.mjs';
import { isControlled, blocksFifthSkill } from './statuses.mjs';
import { foeAuraForcesMiss } from './effects/registry.mjs';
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
    if (!move || ![1, 2].includes(move.Category)) continue;
    const power = effectiveMovePower(move, fighter);
    if (!(power > 0)) continue;
    const s = power * (move.Category === 1 ? 1.02 : 1);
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
    const atkKey = move.Category === 1 ? 'atk' : 'spAtk';
    const defKey = move.Category === 1 ? 'def' : 'spDef';
    const raw = attackRollRaw(
      self.level,
      effectiveMovePower(move, self),
      self.stats[atkKey] * stageMultiplier(self.stages[atkKey] || 0),
      foe.stats[defKey] * stageMultiplier(foe.stages[defKey] || 0),
      1,
      1,
      236 / 255,
      1,
    );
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

/** Self stage changes from effect 4 and effect 585 (six-stat vector, game stat order). */
function selfStageChanges(effects) {
  const out = [];
  for (const e of effects) {
    if (e.id === 4) {
      const key = gameStatKey(e.args[0]);
      if (key && e.args[2]) out.push({key, delta: e.args[2], chance: (e.args[1] ?? 100) / 100});
    } else if (e.id === 585) {
      e.args.forEach((delta, index) => {
        if (delta) out.push({key: gameStatKey(index), delta, chance: 1});
      });
    }
  }
  return out;
}

function redundantSelfBuff(fighter, move) {
  if (move.Category !== 4 || (move.Power ?? 0) > 0) return false;
  try {
    const changes = selfStageChanges(parseEffects(move));
    if (!changes.length) return false;
    return changes.every(({key}) => (fighter.stages[key] || 0) >= STAGE_CAP);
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
  return Boolean(move && [1, 2].includes(move.Category) && effectiveMovePower(move) > 0);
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
  return { actions: [a, b], matrix: newM, keepA, keepB };
}

function applyExpectedStages(self, move, data) {
  if (!move || move.Category !== 4) return;
  try {
    const hit = move.MustHit
      ? 1
      : Math.min(1, Math.max(0, (move.Accuracy * accuracyStageMultiplier(self.stages.accuracy || 0)) / 100));
    for (const {key, delta, chance} of selfStageChanges(parseEffects(move))) {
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

function armExpectedEffects(self, foe, move, round) {
  let effects;
  try { effects = parseEffects(move); } catch { return; }
  const replace = (fighter, id, turns, spec) => {
    fighter.effects = (fighter.effects || []).filter((entry) => entry.id !== id);
    fighter.effects.push({id, kind: 'turn', turns, hits: null, shield: null, bind: 'self', gate: 'skill', born: round, spec});
  };
  for (const effect of effects) {
    if (effect.id === 41) {
      const turns = (effect.args[0] + effect.args[1]) / 2;
      self.effects = (self.effects || []).filter((entry) => entry.id !== 41);
      self.effects.push({id: 41, kind: 'round', turns, hits: null, shield: null, bind: 'self'});
    } else if (effect.id === 52) {
      replace(self, 52, effect.args[0] + 1, {op: 'foeForceMiss'});
    } else if (effect.id === 53) {
      replace(self, 53, effect.args[0] + 1, {op: 'outgoingMul', a: effect.args[1], attacksOnly: true});
    } else if (effect.id === 54) {
      replace(self, 54, effect.args[0] + 1, {op: 'outgoingMul', a: 1 / effect.args[1], attacksOnly: true, actsOn: 'foe'});
    }
  }
}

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
  const priority = actions.map((action, i) => actionPriorityValue(next, action, i, data, {
    commitNext: true,
    foeAction: actions[1 - i],
    random: () => battleRandom(next),
  }));
  const bothItems = actions.every((action) => action?.item);
  const spd0 = actingSpeed(next.fighters[0], next.fighters[1], next);
  const spd1 = actingSpeed(next.fighters[1], next.fighters[0], next);
  const tied = !bothItems && priority[0] === priority[1] && spd0 === spd1 && !bothForcedFirst(priority[0], priority[1]);
  const order = actingOrder(priority[0], priority[1], spd0, spd1, bothItems, tied ? battleRandom(next) : 1, challengerOf(next));
  const opening = roundStartExpectation(next.fighters, actions, data);
  for (let side = 0; side < 2; side++) {
    next.fighters[side].moves.forEach((slot, index) => { slot.pp = opening.pp[side][index]; });
  }
  const struck = [false, false];
  // Expected HP loss this round, mirrored into hpLostRound so damagedThisRound souls (33/104/105) see it at turn end.
  const lost = [false, false];
  // Batch 29 r2: expected HP each side loses this round, mirrored into roundDmg for roundDamageTaken (turn end).
  const taken = [0, 0];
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
    if (opening.act[i] <= 0) continue;
    const move = moveById(data, action);
    if (!move) continue;
    if (opening.act[i] >= 1) spendPpSlot(self, action);
    else {
      const slot = self.moves.find((entry) => entry.id === action);
      if (slot) slot.pp = Math.max(0, slot.pp - opening.act[i]);
    }
    const forceMiss = foeAuraForcesMiss(foe, order[0], 1 - i);
    const blow = expectedDamage(self, foe, move, data, next, {
      armDurations: true,
      commitCharges: opening.act[i] >= 1,
      forceMiss,
      movedFirst: order[0] === i,
    });
    if (blow.connected && opening.act[i] >= 1) {
      applyExpectedStages(self, move, data);
      armExpectedEffects(self, foe, move, next.round);
    }
    const scale = opening.act[i];
    hp[1 - i] = Math.max(0, hp[1 - i] - blow.dealt * scale);
    if (blow.dealt * scale > 0) lost[1 - i] = true;
    taken[1 - i] += blow.dealt * scale;
    if (blow.recoil) hp[i] = Math.max(0, hp[i] - blow.recoil * scale);
    if (blow.recoil * scale > 0) lost[i] = true;
    taken[i] += blow.recoil * scale;
    if (blow.attacked) struck[1 - i] = true;
    heal[i] += blow.heal * scale;
  }
  const endDamage = [0, 0];
  for (let i = 0; i < 2; i++) {
    const fighter = next.fighters[i];
    if (lost[i] && fighter.traits?.length) fighter.hpLostRound = next.round;
    if (fighter.traits?.length) fighter.roundDmg = {r: next.round, n: taken[i]};
    if (struck[i] && fighter.traits?.length) {
      if (!fighter.traitState) fighter.traitState = {};
      fighter.traitState['mark:struck'] = {k: 'mark', a: 1, p: 0, l: 0, b: next.round, e: 0};
    }
    if (hp[i] > 0 && fighter.traits?.length) {
      const end = traitApprox(fighter, next.fighters[1 - i], 'turnEnd', next, {armDurations: true, commitCounters: true});
      if (end.heal) hp[i] += end.heal;
      // Turn-end damage a trait deals to the foe (batch 3). Both sides' damage lands before the final clamp.
      endDamage[1 - i] += end.bonusDamage || 0;
    }
  }
  for (let i = 0; i < 2; i++) {
    const fighter = next.fighters[i];
    hp[i] = Math.max(0, Math.min(fighter.maxHp, hp[i] - endDamage[i] + heal[i]));
    fighter.hp = hp[i];
  }
  endTraitTurn(next.fighters, next.round);
  if (hp[0] > 0 && hp[1] > 0) tickRoundEffects(next.fighters, () => {});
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
  return `${state.round}|c${challengerOf(state)}|${f(state.fighters[0], 0)}|${f(state.fighters[1], 1)}`;
}

function adaptiveDepth(state, options) {
  const sumHp = state.fighters[0].hp + state.fighters[1].hp;
  const sumMax = state.fighters[0].maxHp + state.fighters[1].maxHp;
  if (state.round + 1 >= options.endgameRound || sumHp / sumMax <= options.endgameHpSumRatio) {
    return options.dEndgame;
  }
  return options.dMax;
}

/** Node budget always applies. Time budget is the default cutoff; pass null/Infinity to ignore the clock. */
function searchBudgetExhausted(options, ctx) {
  if (options.nodeBudget != null && ctx.stats.nodes >= options.nodeBudget) return true;
  if (options.timeBudgetMs == null || !Number.isFinite(options.timeBudgetMs)) return false;
  return performance.now() - ctx.stats.started > options.timeBudgetMs;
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

  if (searchBudgetExhausted(options, ctx)) {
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

function filterMatrixByMask(matrix, keepA, keepB) {
  const out = [];
  for (let i = 0; i < matrix.length; i++) {
    if (!keepA[i]) continue;
    const row = [];
    for (let j = 0; j < matrix[i].length; j++) if (keepB[j]) row.push(matrix[i][j]);
    out.push(row);
  }
  return out;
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

export function searchTurnReport(state, source, options = {}) {
  const opts = { ...DEFAULT_SEARCH_OPTIONS, ...options };
  const challengerMode = resolveChallengerOption(options.challenger);
  const data = compactData(state, source);
  const depth = options.depth ?? options.fixedDepth ?? adaptiveDepth(state, opts);
  const ctx = {
    tt: new Map(),
    stats: { nodes: 0, ttHits: 0, started: performance.now(), depth },
  };

  let actions = [pruneLegalActions(state, 0, data), pruneLegalActions(state, 1, data)];
  let matrix;
  let matrix0 = null;
  let matrix1 = null;

  if (challengerMode === 'split') {
    const state0 = { ...state, challenger: 0 };
    const state1 = { ...state, challenger: 1 };
    const quick0 = actions[0].map((a) => actions[1].map((b) => projectedScore(state0, data, a, b)));
    const quick1 = actions[0].map((a) => actions[1].map((b) => projectedScore(state1, data, a, b)));
    const quick = quick0.map((row, i) => row.map((v, j) => (v + quick1[i][j]) / 2));
    const pruned = applyDominatedPrune(actions, quick, data);
    actions = pruned.actions;
    matrix0 = filterMatrixByMask(quick0, pruned.keepA, pruned.keepB);
    matrix1 = filterMatrixByMask(quick1, pruned.keepA, pruned.keepB);
    matrix = pruned.matrix.map((row) => [...row]);
    const pairs = [];
    for (let i = 0; i < actions[0].length; i++) {
      for (let j = 0; j < actions[1].length; j++) pairs.push({ i, j, q: matrix[i][j] });
    }
    pairs.sort((x, y) => y.q - x.q);
    for (const { i, j } of pairs.slice(0, opts.beamWidth)) {
      ctx.stats.nodes++;
      const child0 = expectedStepState(state0, [actions[0][i], actions[1][j]], data);
      matrix0[i][j] = searchValue(child0, depth - 1, data, opts, ctx);
      ctx.stats.nodes++;
      const child1 = expectedStepState(state1, [actions[0][i], actions[1][j]], data);
      matrix1[i][j] = searchValue(child1, depth - 1, data, opts, ctx);
      matrix[i][j] = (matrix0[i][j] + matrix1[i][j]) / 2;
    }
  } else {
    const baseState = state.challenger === challengerMode ? state : { ...state, challenger: challengerMode };
    const quick = actions[0].map((a) => actions[1].map((b) => projectedScore(baseState, data, a, b)));
    const pruned = applyDominatedPrune(actions, quick, data);
    actions = pruned.actions;
    matrix = pruned.matrix.map((row) => [...row]);
    const pairs = [];
    for (let i = 0; i < actions[0].length; i++) {
      for (let j = 0; j < actions[1].length; j++) pairs.push({ i, j, q: matrix[i][j] });
    }
    pairs.sort((x, y) => y.q - x.q);
    for (const { i, j } of pairs.slice(0, opts.beamWidth)) {
      ctx.stats.nodes++;
      const child = expectedStepState(baseState, [actions[0][i], actions[1][j]], data);
      matrix[i][j] = searchValue(child, depth - 1, data, opts, ctx);
    }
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
    challengerMode,
    identityCounts,
    oddChallenger: null,
    byIdentity,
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

export function previewSplitTurnOrder(state, actions, data, challengerMode) {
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

export function planBattleWithSearch(startState, source, options = {}, hooks = {}) {
  const opts = { ...DEFAULT_SEARCH_OPTIONS, ...options };
  const challengerMode = resolveChallengerOption(options.challenger);
  let virtual = cloneBattleState(startState);
  if (challengerMode === 0 || challengerMode === 1) virtual.challenger = challengerMode;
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
    const report = searchTurnReport(virtual, source, { ...opts, challenger: challengerMode, depth, seed: (options.seed ?? 0) + virtual.round });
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
    const order = previewSplitTurnOrder(virtual, main, data, challengerMode);
    rounds.push({ round: virtual.round + 1, main, report, branches, order });
    line.push(main);
    virtual = stepBattle(virtual, main, data);
    hooks.onProgress?.({ phase: 'plan-step', round: virtual.round, endResult: virtual.result });
  }
  return { rounds, line, endOnMainLine: virtual, searchStats: stats, challengerMode };
}

function argmax(arr) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[best]) best = i;
  return best;
}

