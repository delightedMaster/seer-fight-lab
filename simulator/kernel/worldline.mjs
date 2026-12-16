/**
 * Worldline / Uncertainty-Fact Kernel (`simulator/kernel/worldline.mjs`).
 *
 * Observation replay cannot always tell which hidden probabilistic branch happened.
 * Instead of hard-coding one central switch per event type, simulator/plugin modules
 * declare a kind handler next to the rules that own the mechanic:
 *
 *   registerUncertaintyKind('myKind', {
 *     materialize(sim, value, fact, context) { ... },
 *     onObservedAction({state, fact, act, self, target, cat, ...}) -> undefined | {value} | {drop:true},
 *     lifecycle: { tickTurns: true, clearOnSwitchOut: true },
 *   });
 *
 * Recorded facts are plain JSON data stored in `state.uncertainties`:
 *
 *   { key, kind, side, slot, p, bornRound, turns?, meta?, outcomes? }
 *
 * Binary facts use `p` (probability of outcome value 1). Multi-outcome facts (e.g.
 * random turn durations) provide `outcomes: [{value, p}]`.
 *
 * `splitUncertaintyWorlds(facts, W)` deterministically stratifies facts across
 * weighted worlds (W clamped to 1..8), guaranteeing every positive binary outcome
 * appears when W >= 2 and preserving exact `p / 1-p` weights for the single-binary case.
 * `applyWorldlineAssignment(sim, worldEntry, context)` materializes a worldline's
 * branches through the registered kind handlers.
 */

export const WORLDLINE_MAX_WORLDS = 8;

/** @type {Map<string, {materialize?: Function, onObservedAction?: Function, lifecycle?: Object}>} */
const UNCERTAINTY_HANDLERS = new Map();

function clampProbability(raw) {
  const p = Number(raw);
  if (!Number.isFinite(p)) return 0;
  return Math.max(0, Math.min(1, p));
}

/**
 * Register the handler for an uncertainty kind. Handlers live in the module that owns
 * the underlying mechanic (spirit plugin / effect registry), never in a central switch.
 */
export function registerUncertaintyKind(kind, handler = {}) {
  const key = String(kind ?? '');
  if (!key) throw Error('uncertainty kind must be a non-empty string');
  if (!handler || typeof handler !== 'object') throw Error(`uncertainty handler '${key}' must be an object`);
  UNCERTAINTY_HANDLERS.set(key, handler);
  return () => {
    if (UNCERTAINTY_HANDLERS.get(key) === handler) UNCERTAINTY_HANDLERS.delete(key);
  };
}

export function unregisterUncertaintyKind(kind) {
  return UNCERTAINTY_HANDLERS.delete(String(kind));
}

export function getUncertaintyHandler(kind) {
  return UNCERTAINTY_HANDLERS.get(String(kind)) ?? null;
}

export function listUncertaintyKinds() {
  return [...UNCERTAINTY_HANDLERS.keys()];
}

function normalizeOutcomeEntries(raw, index = 0) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw Error(`uncertainty fact #${index} outcomes must be a non-empty array`);
  }
  const entries = raw.map((item, i) => {
    if (item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'value')) {
      const wRaw = item.p ?? item.prob ?? item.weight ?? 1;
      const w = Number(wRaw);
      return { value: item.value, weight: Number.isFinite(w) && w > 0 ? w : 0 };
    }
    return { value: item, weight: 1 };
  });
  const total = entries.reduce((acc, e) => acc + e.weight, 0);
  if (!(total > 0) || !Number.isFinite(total)) {
    throw Error(`uncertainty fact #${index} outcomes need positive probability mass`);
  }
  const positive = entries.filter(e => e.weight > 0).map(e => ({...e, weight: e.weight / total}));
  if (positive.length === 1) positive[0].weight = 1;
  return positive;
}

/**
 * Validate & normalize a plain-data uncertainty descriptor. Extra fields are preserved.
 */
export function normalizeUncertaintyFact(fact, index = 0) {
  if (!fact || typeof fact !== 'object') {
    throw Error(`uncertainty fact #${index} must be an object`);
  }
  const kind = String(fact.kind ?? fact.key ?? '');
  if (!kind) throw Error(`uncertainty fact #${index} requires a kind`);
  const side = fact.side ?? fact.scope?.side;
  const slot = fact.slot ?? fact.scope?.slot;
  const meta = fact.meta && typeof fact.meta === 'object'
    ? structuredClone(fact.meta)
    : {};
  const effectId = meta.effectId ?? fact.effectId ?? '';
  const key = fact.key != null && String(fact.key).length
    ? String(fact.key)
    : `${kind}:${side ?? ''}:${slot ?? ''}:${effectId}`;
  const out = {
    ...fact,
    key,
    kind,
    side,
    slot,
    meta,
  };
  delete out.scope;
  delete out.prob;
  delete out.effectId;
  if (fact.outcomes != null) {
    out.outcomes = normalizeOutcomeEntries(fact.outcomes, index);
    delete out.p;
  } else {
    out.p = clampProbability(fact.p ?? fact.prob ?? 0.5);
  }
  return out;
}

/** Return normalized `[{value, weight}]` outcomes for a fact (binary p or categorical). */
export function uncertaintyOutcomeEntries(fact) {
  if (Array.isArray(fact?.outcomes) && fact.outcomes.length) {
    return normalizeOutcomeEntries(fact.outcomes, 0);
  }
  const p = clampProbability(fact?.p ?? 0.5);
  if (p >= 1) return [{value: 1, weight: 1}];
  if (p <= 0) return [{value: 0, weight: 1}];
  return [{value: 1, weight: p}, {value: 0, weight: 1 - p}];
}

/**
 * Deterministically stratify uncertainty facts into up to 8 weighted worldlines.
 * - Deterministic facts (single positive outcome) are assigned identically everywhere.
 * - W = 1 picks the modal outcome and reports the key in `uncoveredKeys`.
 * - W >= 2 guarantees every positive binary outcome appears; categorical outcomes get
 *   at least one world each when W >= outcome count, otherwise the top-W outcomes are kept.
 * - World weights are normalized shares (single binary fact at W = 2 => exact p / 1-p).
 */
export function splitUncertaintyWorlds(facts, worldCount = 1) {
  const rawW = Number(worldCount);
  const W = Math.max(1, Math.min(
    WORLDLINE_MAX_WORLDS,
    Number.isFinite(rawW) ? Math.floor(rawW) : 1,
  ));
  const list = Array.isArray(facts) ? facts : [];
  const normalized = list.map((fact, i) => normalizeUncertaintyFact(fact, i));
  const seen = new Set();
  for (const fact of normalized) {
    if (seen.has(fact.key)) throw Error(`duplicate uncertainty fact key '${fact.key}'`);
    seen.add(fact.key);
  }

  const uncoveredKeys = new Set();
  const assignmentsByWorld = Array.from({length: W}, () => []);
  const logWeights = new Array(W).fill(0);
  let uncertainOrdinal = 0;

  for (const fact of normalized) {
    const outcomes = uncertaintyOutcomeEntries(fact);
    const K = outcomes.length;
    const uncertain = K > 1;
    const counts = new Array(K).fill(0);
    const sequence = [];

    if (!uncertain) {
      counts[0] = W;
      for (let w = 0; w < W; w++) sequence.push(0);
    } else if (W === 1) {
      let best = 0;
      for (let i = 1; i < K; i++) {
        if (outcomes[i].weight > outcomes[best].weight + 1e-12) best = i;
      }
      counts[best] = 1;
      sequence.push(best);
      uncoveredKeys.add(fact.key);
    } else if (K <= W) {
      for (let i = 0; i < K; i++) counts[i] = 1;
      let remaining = W - K;
      while (remaining > 0) {
        let best = 0;
        let bestScore = -Infinity;
        for (let i = 0; i < K; i++) {
          const score = outcomes[i].weight * W - counts[i];
          if (score > bestScore + 1e-12) {
            bestScore = score;
            best = i;
          }
        }
        counts[best] += 1;
        remaining -= 1;
      }
      for (let i = 0; i < K; i++) {
        for (let t = 0; t < counts[i]; t++) sequence.push(i);
      }
    } else {
      const top = outcomes
        .map((_, i) => i)
        .sort((a, b) => outcomes[b].weight - outcomes[a].weight || a - b)
        .slice(0, W)
        .sort((a, b) => a - b);
      for (const i of top) {
        counts[i] = 1;
        sequence.push(i);
      }
      uncoveredKeys.add(fact.key);
    }

    const offset = uncertain ? (uncertainOrdinal % W) : 0;
    for (let w = 0; w < W; w++) {
      const oidx = sequence[(w + offset) % W];
      const outcome = outcomes[oidx];
      assignmentsByWorld[w].push({fact, value: outcome.value});
      if (uncertain && W > 1) {
        const share = outcome.weight / counts[oidx];
        logWeights[w] += Math.log(Math.max(share, Number.MIN_VALUE));
      }
    }
    if (uncertain) uncertainOrdinal += 1;
  }

  let weights;
  if (W === 1) {
    weights = [1];
  } else {
    let hasUncertain = false;
    for (let w = 0; w < W; w++) {
      if (logWeights[w] !== 0) { hasUncertain = true; break; }
    }
    if (!hasUncertain) {
      weights = new Array(W).fill(1 / W);
    } else {
      let maxLog = -Infinity;
      for (const v of logWeights) if (v > maxLog) maxLog = v;
      const raw = logWeights.map(v => Math.exp(v - maxLog));
      let sum = raw.reduce((acc, v) => acc + v, 0);
      if (!(sum > 0) || !Number.isFinite(sum)) {
        weights = new Array(W).fill(1 / W);
      } else {
        weights = raw.map(v => v / sum);
      }
    }
  }

  return Array.from({length: W}, (_, w) => {
    const assignments = assignmentsByWorld[w];
    const branches = {};
    for (const item of assignments) branches[item.fact.key] = item.value;
    return {
      index: w,
      assignments,
      branches,
      weight: weights[w],
      uncoveredKeys: [...uncoveredKeys],
    };
  });
}

/**
 * Materialize a single worldline's assignments into `state` using the registered
 * kind handlers. Unknown kinds are skipped and reported (never crash search).
 */
export function applyWorldlineAssignment(state, worldEntry, context = {}) {
  const appliedKeys = [];
  const skippedKeys = [];
  const skippedKinds = [];
  for (const item of worldEntry?.assignments || []) {
    const fact = item?.fact;
    if (!fact) continue;
    const handler = UNCERTAINTY_HANDLERS.get(String(fact.kind));
    if (!handler || typeof handler.materialize !== 'function') {
      skippedKeys.push(String(fact.key ?? ''));
      if (!skippedKinds.includes(String(fact.kind))) skippedKinds.push(String(fact.kind));
      continue;
    }
    handler.materialize(state, item.value, fact, {...context, mode: context.mode ?? 'world'});
    appliedKeys.push(String(fact.key ?? ''));
  }
  return {appliedKeys, skippedKeys, skippedKinds};
}

/** Apply one branch value of a registered kind directly (normal battle / evidence). */
export function materializeUncertainty(state, kind, value, fact, context = {}) {
  const handler = UNCERTAINTY_HANDLERS.get(String(kind));
  if (!handler || typeof handler.materialize !== 'function') return false;
  handler.materialize(state, value, fact, context);
  return true;
}

/**
 * Unified normal/observed probabilistic branch helper.
 *
 * - Observed mode: records a descriptor in `state.uncertainties` via `ctx.recordUncertainty`
 *   and returns null (actual branch is deferred to worldlines).
 * - Normal mode: rolls `ctx.random()` and immediately calls the kind's `materialize`.
 *
 * `spec` is either a probability (0..1; outcome value 1 = success) or a categorical
 * outcomes array accepted by `normalizeOutcomeEntries`.
 */
export function rollUncertaintyBranch(ctx, kind, spec, fields = {}) {
  const state = ctx?.state ?? null;
  const side = fields.side ?? ctx?.side;
  const slot = fields.slot ?? (side != null && state?.active ? (state.active[side] ?? 0) : 0);
  const factFields = {
    ...fields,
    side,
    slot,
    bornRound: fields.bornRound ?? state?.round ?? 0,
  };

  if (ctx?.observed) {
    if (typeof ctx.recordUncertainty !== 'function') return null;
    if (Array.isArray(spec)) {
      ctx.recordUncertainty(kind, {...factFields, outcomes: spec});
    } else {
      ctx.recordUncertainty(kind, {...factFields, p: Number(spec)});
    }
    return null;
  }

  const normalized = normalizeUncertaintyFact({
    ...factFields,
    kind,
    ...(Array.isArray(spec) ? {outcomes: spec} : {p: Number(spec)}),
  }, 0);
  const randomValue = Number(typeof ctx?.random === 'function' ? ctx.random() : Math.random());
  let value;
  if (Array.isArray(spec)) {
    const outcomes = uncertaintyOutcomeEntries(normalized);
    let acc = 0;
    let chosen = outcomes[outcomes.length - 1].value;
    for (const outcome of outcomes) {
      acc += outcome.weight;
      if (randomValue < acc) { chosen = outcome.value; break; }
    }
    value = chosen;
  } else {
    value = randomValue < normalized.p ? 1 : 0;
  }
  materializeUncertainty(state, kind, value, normalized, {
    mode: 'live',
    log: ctx?.log,
    state,
  });
  return value;
}

/** Normalize world weights to sum to 1 (missing weights default to 1 => legacy equal-weight). */
export function normalizeWorldWeights(worlds) {
  if (!Array.isArray(worlds) || worlds.length === 0) return [];
  const raw = worlds.map(world => {
    if (world == null) return 0;
    if (world.weight == null) return 1;
    const n = Number(world.weight);
    if (!Number.isFinite(n)) return 1;
    return Math.max(0, n);
  });
  let sum = 0;
  for (const v of raw) sum += v;
  if (!(sum > 0) || !Number.isFinite(sum)) return raw.map(() => 1 / raw.length);
  return raw.map(v => v / sum);
}

/** Weighted average across worlds; missing weights keep legacy equal weighting. */
export function weightedAverageWorlds(worlds, valueOf, options = {}) {
  const fallback = options.fallback ?? null;
  if (!Array.isArray(worlds) || worlds.length === 0) return fallback;
  const weights = normalizeWorldWeights(worlds);
  let sum = 0;
  let weightSum = 0;
  for (let i = 0; i < worlds.length; i++) {
    const raw = valueOf(worlds[i], i);
    if (raw == null) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const w = weights[i];
    if (!(w > 0)) continue;
    sum += value * w;
    weightSum += w;
  }
  return weightSum > 0 ? sum / weightSum : fallback;
}
