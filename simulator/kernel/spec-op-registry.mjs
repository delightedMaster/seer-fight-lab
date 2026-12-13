/**
 * Unified SpecOp Registry (`simulator/kernel/spec-op-registry.mjs`).
 *
 * Replaces per-batch `runMetaBatchNSpecOp` import/dispatch cascades in `engine.mjs`
 * and `effects/registry.mjs`. Each effect module registers its own `spec.op` handlers
 * (with optional hook phase tags) directly at module load time.
 */

export const SPEC_OP_PHASES = Object.freeze({
  RUN_SPEC: 'runSpec',
  FOE_STATUS_PRE: 'foeStatusPre',
  MISS: 'miss',
  FOE_ATTACK_PRE: 'foeAttackPre',
  HIT: 'hit',
  FOE_STATUS: 'foeStatus',
  FOE_ATTACK: 'foeAttack',
  FOE_ATTACK_TRIGGER: 'foeAttackTrigger',
  AFTER_ATTACK: 'afterAttack',
  TURN_END: 'turnEnd',
});

/** @type {Map<string, {fn: Function, phases: Set<string>}>} */
const REGISTRY = new Map();

/**
 * Register a single `spec.op` handler.
 * @param {string} op
 * @param {(spec: Object, ctx: Object, h?: Object | null) => any} fn
 * @param {{phases?: string[]}} [opts]
 */
export function registerSpecOp(op, fn, { phases = [] } = {}) {
  if (typeof op !== 'string' || !op) throw Error('SpecOpRegistry op must be a non-empty string');
  if (typeof fn !== 'function') throw Error(`SpecOpRegistry handler for '${op}' must be a function`);
  REGISTRY.set(op, { fn, phases: new Set(phases) });
}

/**
 * Register multiple `spec.op` names sharing a single dispatcher function.
 * @param {Iterable<string | [string, string[]]>} ops Either op names or `[opName, phases]` pairs
 * @param {(spec: Object, ctx: Object, h?: Object | null) => any} fn
 * @param {{phases?: string[]}} [opts]
 */
export function registerSpecOps(ops, fn, { phases = [] } = {}) {
  for (const item of ops) {
    if (Array.isArray(item)) {
      registerSpecOp(item[0], fn, { phases: item[1] });
    } else {
      registerSpecOp(item, fn, { phases });
    }
  }
}

/**
 * Remove a registered `spec.op` handler (mainly for isolated tests).
 * @param {string} op
 * @returns {boolean}
 */
export function unregisterSpecOp(op) {
  return REGISTRY.delete(op);
}

/**
 * Return true if `op` is registered (and, when `phase` is given, tagged for that phase).
 * @param {string | null | undefined} op
 * @param {string} [phase]
 * @returns {boolean}
 */
export function hasSpecOp(op, phase) {
  if (!op) return false;
  const entry = REGISTRY.get(op);
  if (!entry) return false;
  return phase ? entry.phases.has(phase) : true;
}

/**
 * Execute a registered `spec.op` handler, returning `false` if unregistered.
 * @param {Object | null | undefined} spec
 * @param {Object} ctx
 * @param {Object | null} [h]
 */
export function runRegisteredSpecOp(spec, ctx, h = null) {
  const op = spec?.op;
  if (!op) return false;
  const entry = REGISTRY.get(op);
  if (!entry) return false;
  return entry.fn(spec, ctx, h);
}

/**
 * Run all active non-delayed effects on `fighter` whose `spec.op` is registered for `phase`.
 * Preserves exact effect-array iteration order (`[...(fighter.effects || [])]`).
 * @param {Object | null | undefined} fighter
 * @param {string} phase
 * @param {Object} ctxOrFactory Context object or `() => ctx` lazy factory
 * @param {Object | null} [h]
 * @returns {number} Number of effects dispatched
 */
export function runRegisteredSpecOpsForPhase(fighter, phase, ctxOrFactory, h = null) {
  const effects = fighter?.effects;
  if (!effects?.length) return 0;
  let count = 0;
  let cachedCtx = typeof ctxOrFactory === 'function' ? null : ctxOrFactory;
  for (const fx of [...effects]) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    const op = fx.spec?.op;
    if (!op) continue;
    const entry = REGISTRY.get(op);
    if (!entry || !entry.phases.has(phase)) continue;
    const ctx = typeof ctxOrFactory === 'function' ? ctxOrFactory() : cachedCtx;
    entry.fn(fx.spec, ctx, h);
    count++;
  }
  return count;
}

/**
 * List registered `spec.op` names (optionally filtered by `phase`).
 * @param {string} [phase]
 * @returns {string[]}
 */
export function listSpecOps(phase) {
  if (!phase) return [...REGISTRY.keys()];
  const out = [];
  for (const [op, entry] of REGISTRY.entries()) {
    if (entry.phases.has(phase)) out.push(op);
  }
  return out;
}
