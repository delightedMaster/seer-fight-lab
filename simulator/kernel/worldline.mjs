/**
 * Worldline / Uncertainty-Fact Determinization Kernel (`simulator/kernel/worldline.mjs`).
 *
 * Live observation replay cannot always tell which hidden branch actually happened
 * (e.g. whether a damage-immunity / break-immunity soul kicked in, or an invisible
 * end-of-turn probabilistic branch).  Instead of guessing a single truth, the
 * observation layer records plain-data descriptors in
 *
 *   state.uncertainties / liveView.uncertainties:
 *     { key, kind, scope, p, ... }
 *
 * where `p` is the probability that the branch is true, and `scope` identifies the
 * concrete target (recommended: `{ side: 0 | 1, slot: <team slot> }` with optional
 * `monsterId`).  `kind` selects a resolver registered by the engine / spirit plugin
 * through `registerWorldlineResolver(kind, resolver)`:
 *
 *   resolver(sim, value, fact, context)
 *
 * Resolvers mutate the determinized simulator `sim` in place by writing concrete
 * state fields (`fighter.traitState[...]`, `sim.sideState[...]`, `fighter.effects`,
 * etc.).  Functions never enter the serializable state itself, so
 * `cloneBattleState === structuredClone` invariants remain intact.
 *
 * `splitWorldlineFacts(facts, W)` spreads every uncertain fact across at most
 * `WORLDLINE_MAX_WORLDS` (= 8) deterministic worldlines.  It is balanced/stratified:
 *   - deterministic facts (p <= 0 or p >= 1) collapse to a single 0/1 value everywhere;
 *   - W = 1 picks the mode branch (`p >= 0.5 -> 1`) and reports the fact in
 *     `uncoveredKeys`;
 *   - W >= 2 guarantees both 0 and 1 appear for every uncertain fact, using a
 *     rotated balanced block assignment per fact (never 2^N worlds);
 *   - each worldline gets a `weight` (normalized across worlds, sum = 1) computed from
 *     the assigned branch shares `p / countTrue` or `(1 - p) / countFalse`, so a
 *     single binary fact at W = 2 yields exact weights `p` and `1 - p`.
 */

export const WORLDLINE_MAX_WORLDS = 8;

function clampProbability(raw) {
  const p = Number(raw);
  if (!Number.isFinite(p)) throw Error(`worldline fact requires a finite probability p, got ${raw}`);
  return Math.max(0, Math.min(1, p));
}

/**
 * Validate & normalize one plain-data uncertainty fact descriptor.
 * Extra fields are preserved; `scope` is shallow-cloned to keep callers' objects isolated.
 */
export function normalizeWorldlineFact(fact, index = 0) {
  if (!fact || typeof fact !== 'object') {
    throw Error(`worldline fact #${index} must be an object`);
  }
  if (fact.key == null || String(fact.key).length === 0) {
    throw Error(`worldline fact #${index} requires a non-empty string key`);
  }
  const key = String(fact.key);
  const kindRaw = fact.kind != null && String(fact.kind).length > 0 ? String(fact.kind) : key;
  const scope = fact.scope && typeof fact.scope === 'object'
    ? {...fact.scope}
    : (fact.scope ?? null);
  return {
    ...fact,
    key,
    kind: kindRaw,
    scope,
    p: clampProbability(fact.p),
  };
}

/**
 * Deterministically split binary uncertainty facts into `worldCount` weighted worldlines.
 *
 * @param {Array<{key:string, kind:string, scope?:any, p:number}>} facts
 * @param {number} [worldCount=1]
 * @returns {Array<{
 *   index: number,
 *   branches: Record<string, 0|1>,
 *   assignments: Array<{fact: Object, value: 0|1}>,
 *   weight: number,
 *   uncoveredKeys: string[],
 * }>} Weighted worldline descriptors with normalized weights summing to 1.
 */
export function splitWorldlineFacts(facts, worldCount = 1) {
  const rawW = Number(worldCount);
  const W = Math.max(1, Math.min(
    WORLDLINE_MAX_WORLDS,
    Number.isFinite(rawW) ? Math.floor(rawW) : 1,
  ));

  const list = Array.isArray(facts) ? facts : [];
  const normalized = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const fact = normalizeWorldlineFact(list[i], i);
    if (seen.has(fact.key)) throw Error(`worldline duplicate fact key '${fact.key}'`);
    seen.add(fact.key);
    normalized.push(fact);
  }

  const uncertain = [];
  for (let i = 0; i < normalized.length; i++) {
    const fact = normalized[i];
    if (fact.p > 0 && fact.p < 1) uncertain.push({fact, factIndex: i});
  }
  const uncoveredKeys = W === 1 ? uncertain.map(u => u.fact.key) : [];

  if (W === 1) {
    const branches = {};
    const assignments = [];
    for (const fact of normalized) {
      let value;
      if (fact.p >= 1) value = 1;
      else if (fact.p <= 0) value = 0;
      else value = fact.p >= 0.5 ? 1 : 0;
      branches[fact.key] = value;
      assignments.push({fact: {...fact}, value});
    }
    return [{
      index: 0,
      branches,
      assignments,
      weight: 1,
      uncoveredKeys,
    }];
  }

  // Build one [W] bit vector per fact. Deterministic facts are constant; uncertain facts
  // receive a rotated balanced block: countTrue in [1, W-1], so BOTH branches appear.
  const bitVectors = normalized.map((fact, factIdx) => {
    const bits = new Array(W).fill(0);
    if (fact.p >= 1) {
      bits.fill(1);
      return {bits, countTrue: W, countFalse: 0, uncertain: false};
    }
    if (fact.p <= 0) {
      return {bits, countTrue: 0, countFalse: W, uncertain: false};
    }
    const countTrue = Math.max(1, Math.min(W - 1, Math.round(W * fact.p)));
    const countFalse = W - countTrue;
    // Rotate using uncertain-fact ordinal so multiple facts diversify combos across worlds.
    const offset = uncertain.findIndex(u => u.factIndex === factIdx) % W;
    for (let t = 0; t < countTrue; t++) {
      bits[(offset + t) % W] = 1;
    }
    return {bits, countTrue, countFalse, uncertain: true};
  });

  // Per-world log weight = sum over uncertain facts of log(branchShare).
  // Equal raw weight when there are no uncertain facts (all worldlines stay equal).
  const logWeights = new Array(W).fill(0);
  for (let i = 0; i < normalized.length; i++) {
    const fact = normalized[i];
    const vec = bitVectors[i];
    if (!vec.uncertain) continue;
    const p = fact.p;
    const shareTrue = p / vec.countTrue;
    const shareFalse = (1 - p) / vec.countFalse;
    for (let w = 0; w < W; w++) {
      logWeights[w] += Math.log(vec.bits[w] ? shareTrue : shareFalse);
    }
  }
  let maxLog = -Infinity;
  for (let w = 0; w < W; w++) if (logWeights[w] > maxLog) maxLog = logWeights[w];
  const rawWeights = logWeights.map(v => Math.exp(v - maxLog));
  let sumRaw = 0;
  for (let w = 0; w < W; w++) sumRaw += rawWeights[w];
  if (!(sumRaw > 0) || !Number.isFinite(sumRaw)) {
    for (let w = 0; w < W; w++) rawWeights[w] = 1;
    sumRaw = W;
  }

  const out = [];
  for (let w = 0; w < W; w++) {
    const branches = {};
    const assignments = [];
    for (let i = 0; i < normalized.length; i++) {
      const fact = normalized[i];
      const value = bitVectors[i].bits[w] ? 1 : 0;
      branches[fact.key] = value;
      assignments.push({fact: {...fact}, value});
    }
    out.push({
      index: w,
      branches,
      assignments,
      weight: rawWeights[w] / sumRaw,
      uncoveredKeys: [],
    });
  }
  return out;
}

/** @type {Map<string, Function>} kind -> resolver(sim, value, fact, context) */
const WORLDLINE_RESOLVERS = new Map();

/**
 * Register the concrete-state resolver for an uncertainty fact `kind`.
 * Re-registering the same kind replaces the previous resolver.
 *
 * @param {string} kind
 * @param {(sim: Object, value: 0|1, fact: Object, context?: Object) => void} resolver
 * @returns {() => void} Unregister callback
 */
export function registerWorldlineResolver(kind, resolver) {
  if (typeof kind !== 'string' || kind.length === 0) {
    throw Error('worldline resolver kind must be a non-empty string');
  }
  if (typeof resolver !== 'function') {
    throw Error(`worldline resolver '${kind}' must be a function`);
  }
  WORLDLINE_RESOLVERS.set(kind, resolver);
  return () => {
    if (WORLDLINE_RESOLVERS.get(kind) === resolver) WORLDLINE_RESOLVERS.delete(kind);
  };
}

export function unregisterWorldlineResolver(kind) {
  return WORLDLINE_RESOLVERS.delete(String(kind));
}

export function getWorldlineResolver(kind) {
  return WORLDLINE_RESOLVERS.get(String(kind)) ?? null;
}

export function listWorldlineResolvers() {
  return [...WORLDLINE_RESOLVERS.keys()];
}

/**
 * Resolve a recommended `{side, slot}` / `{side, monsterId}` scope to a live fighter on `sim`.
 * `scope.side` is the absolute simulator side index (0 or 1).
 */
export function resolveWorldlineScopeFighter(sim, scope) {
  if (!sim || !scope || typeof scope !== 'object') return null;
  const side = Number(scope.side);
  if (side !== 0 && side !== 1) return null;
  const team = sim.teams?.[side];
  let target = null;
  if (scope.slot != null) {
    const slot = Number(scope.slot);
    if (!Number.isInteger(slot) || slot < 0) return null;
    target = team?.[slot] ?? null;
  }
  if (!target && scope.monsterId != null && Array.isArray(team)) {
    target = team.find(f => f && Number(f.monsterId) === Number(scope.monsterId)) ?? null;
  }
  if (!target) {
    const activeSlot = sim.active?.[side] ?? 0;
    target = sim.fighters?.[side] ?? team?.[activeSlot] ?? null;
  }
  if (!target) return null;
  if (scope.monsterId != null && Number(target.monsterId) !== Number(scope.monsterId)) {
    return null;
  }
  return target;
}

/**
 * Apply one worldline's assignments to a determinized simulator state through the
 * registered `kind -> resolver` table. Unknown kinds are skipped (reported in
 * `skippedKeys`) so live search never crashes on an unregistered observation fact.
 *
 * @param {Object} sim Determinized simulator state (mutated in place)
 * @param {{assignments?: Array<{fact: Object, value: 0|1}>}} worldlineEntry
 * @param {Object} [context] Forwarded to resolvers (e.g. {sideIdx, worldIndex, liveView})
 * @returns {{appliedKeys: string[], skippedKeys: string[], skippedKinds: string[]}}
 */
export function applyWorldlineAssignment(sim, worldlineEntry, context = {}) {
  const appliedKeys = [];
  const skippedKeys = [];
  const skippedKinds = [];
  const assignments = Array.isArray(worldlineEntry?.assignments) ? worldlineEntry.assignments : [];
  for (const item of assignments) {
    const fact = item?.fact;
    if (!fact) continue;
    const value = item.value ? 1 : 0;
    const resolver = WORLDLINE_RESOLVERS.get(String(fact.kind));
    if (!resolver) {
      skippedKeys.push(String(fact.key));
      if (!skippedKinds.includes(String(fact.kind))) skippedKinds.push(String(fact.kind));
      continue;
    }
    resolver(sim, value, fact, context);
    appliedKeys.push(String(fact.key));
  }
  return {appliedKeys, skippedKeys, skippedKinds};
}

/**
 * Normalize world weights into probabilities summing to 1.
 * Missing / non-finite weights default to 1; negative weights clamp to 0; null entries weigh 0.
 * Legacy worlds without a `weight` field therefore behave exactly like equal-weight worlds.
 */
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
  if (!(sum > 0) || !Number.isFinite(sum)) {
    return raw.map(() => 1 / raw.length);
  }
  return raw.map(v => v / sum);
}

/**
 * Weighted average of a value getter across worlds. Worlds without `weight` are
 * equal-weighted (legacy compatibility); non-finite values are skipped and remaining
 * weights renormalized. Returns `options.fallback` (default null) if nothing is valid.
 */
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
