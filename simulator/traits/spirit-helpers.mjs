/**
 * Shared, zero-dependency authoring helpers & extensible lifecycle registry for spirit modules.
 *
 * New spirit batches (Batch 15+) should import these helpers instead of duplicating
 * defensive ctx/state boilerplate or modifying `engine.mjs` for switch-out state cleanup.
 */

/** @typedef {import('../types.mjs').Fighter} Fighter */
/** @typedef {import('../types.mjs').BattleState} BattleState */
/** @typedef {import('../types.mjs').TraitHookContext} TraitHookContext */

/**
 * Declarative registry of `fighter.traitState` keys that must be cleared automatically
 * whenever a fighter leaves the field (voluntary switch or expel).
 * @type {Set<string>}
 */
export const STAY_STATE_KEYS = new Set();

/**
 * Named custom on-leave handlers executed automatically inside `resetFighterOnSwitchOut`.
 * Keyed by stable handler id so repeated imports/reloads are idempotent and collision-safe.
 * @type {Map<string, (fighter: Fighter, switchCtx: Object | null) => void>}
 */
const ON_LEAVE_HANDLERS = new Map();

/**
 * Register one or more `fighter.traitState` keys to be automatically deleted on switch-out.
 * @param {string | Iterable<string>} keys
 */
export function registerStayStateKeys(keys) {
  if (typeof keys === 'string') {
    STAY_STATE_KEYS.add(keys);
    return;
  }
  for (const key of keys || []) {
    if (typeof key === 'string' && key.length > 0) STAY_STATE_KEYS.add(key);
  }
}

/**
 * Register an idempotent custom cleanup hook invoked when any fighter switches out.
 * @param {string} id Unique handler identifier (e.g. 'b15:mySpiritOnLeave')
 * @param {(fighter: Fighter, switchCtx: Object | null) => void} handler
 */
export function registerOnLeaveHandler(id, handler) {
  if (typeof id !== 'string' || !id) throw Error('onLeave handler id must be a non-empty string');
  if (typeof handler !== 'function') throw Error(`onLeave handler '${id}' must be a function`);
  ON_LEAVE_HANDLERS.set(id, handler);
}

/**
 * List currently registered on-leave handler ids (for audit & diagnostics).
 * @returns {string[]}
 */
export function listOnLeaveHandlers() {
  return [...ON_LEAVE_HANDLERS.keys()];
}

/**
 * Execute all registered stay-state key cleanups and custom on-leave handlers.
 * Called once inside `resetFighterOnSwitchOut` in `simulator/engine.mjs`.
 * @param {Fighter} fighter
 * @param {Object | null} [switchCtx]
 */
export function runRegisteredOnLeave(fighter, switchCtx = null) {
  if (!fighter || typeof fighter !== 'object') return;
  if (fighter.traitState && typeof fighter.traitState === 'object') {
    for (const key of STAY_STATE_KEYS) {
      if (key in fighter.traitState) delete fighter.traitState[key];
    }
  }
  for (const handler of ON_LEAVE_HANDLERS.values()) {
    handler(fighter, switchCtx);
  }
}

/**
 * Ensure `fighter.traitState` exists and return it.
 * NEVER creates a `.ts` alias (which breaks `cloneBattleState` vs `structuredClone` parity).
 * @param {Fighter | null | undefined} fighter
 * @returns {Record<string, any>}
 */
export function ensureTraitState(fighter) {
  if (!fighter || typeof fighter !== 'object') return {};
  if (!fighter.traitState || typeof fighter.traitState !== 'object') {
    fighter.traitState = {};
  }
  return fighter.traitState;
}

/**
 * Return the side index (`0` or `1`) of a fighter in `state`, checking active slots then teams.
 * @param {BattleState | null | undefined} state
 * @param {Fighter | null | undefined} fighter
 * @returns {number}
 */
export function fighterSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (state.fighters?.[0] === fighter) return 0;
  if (state.fighters?.[1] === fighter) return 1;
  if (Array.isArray(state.teams)) {
    if (state.teams[0]?.includes(fighter)) return 0;
    if (state.teams[1]?.includes(fighter)) return 1;
  }
  return -1;
}

/**
 * Safely ensure and return `state.sideState[side]`.
 * @param {BattleState | null | undefined} state
 * @param {number} side
 * @returns {Record<string, any> | null}
 */
export function ensureSideStateObj(state, side) {
  if (!state || (side !== 0 && side !== 1)) return null;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  if (!state.sideState[side] || typeof state.sideState[side] !== 'object') state.sideState[side] = {};
  return state.sideState[side];
}

/**
 * Canonical PVP check (`boss === 0` or unset).
 * @param {TraitHookContext | BattleState | null | undefined} ctxOrState
 * @returns {boolean}
 */
export function isPvpBattle(ctxOrState) {
  if (!ctxOrState || typeof ctxOrState !== 'object') return false;
  const st = 'state' in ctxOrState && ctxOrState.state ? ctxOrState.state : ctxOrState;
  return (st?.boss ?? 0) === 0;
}

/**
 * Canonical round accessor.
 * @param {TraitHookContext | BattleState | null | undefined} ctxOrState
 * @returns {number}
 */
export function currentRound(ctxOrState) {
  if (!ctxOrState || typeof ctxOrState !== 'object') return 0;
  const r = ctxOrState.state?.round ?? ctxOrState.round ?? 0;
  return typeof r === 'number' && Number.isFinite(r) ? r : 0;
}

/**
 * Safe battle log emitter.
 * @param {TraitHookContext | Function | Array | null | undefined} ctxOrLog
 * @param {string} text
 * @param {Object} [detail]
 */
export function emitBattleLog(ctxOrLog, text, detail) {
  if (!text) return;
  const log = typeof ctxOrLog === 'function' || Array.isArray(ctxOrLog)
    ? ctxOrLog
    : (ctxOrLog?.log ?? null);
  if (typeof log === 'function') {
    if (detail !== undefined) log(text, detail);
    else log(text);
  } else if (Array.isArray(log)) {
    log.push(detail ? { text, ...detail } : text);
  }
}

/**
 * Check whether a fighter carries a compiled trait node with the given primitive `op`.
 * @param {Fighter | null | undefined} fighter
 * @param {string} op
 * @returns {boolean}
 */
export function hasTraitOp(fighter, op) {
  if (!fighter || !Array.isArray(fighter.traits) || !op) return false;
  for (const node of fighter.traits) {
    if (!node || typeof node !== 'object') continue;
    if (node.op === op) return true;
    if (Array.isArray(node.then) && node.then.some(a => a?.op === op)) return true;
    if (Array.isArray(node.else) && node.else.some(a => a?.op === op)) return true;
    if (Array.isArray(node.actions) && node.actions.some(a => a?.op === op)) return true;
  }
  return false;
}

/**
 * Restore all move slots on `fighter` to their max PP.
 * @param {Fighter} fighter
 * @param {Object | null} [data]
 * @returns {number} Total PP restored
 */
export function restoreAllMovePp(fighter, data = null) {
  let restored = 0;
  for (const slot of fighter?.moves || []) {
    if (!slot || typeof slot.pp !== 'number') continue;
    const maxPp = slot.maxPp ?? data?.movesById?.get?.(slot.id)?.MaxPP ?? data?.moves?.find?.(m => m.ID === slot.id)?.MaxPP ?? null;
    if (maxPp != null && slot.pp < maxPp) {
      restored += maxPp - slot.pp;
      slot.pp = maxPp;
    }
  }
  return restored;
}

/**
 * Adjust all move slots on `fighter` by `delta` (clamped to `[0, maxPp]`).
 * @param {Fighter} fighter
 * @param {number} delta
 * @param {Object | null} [data]
 * @returns {number} Number of move slots changed
 */
export function adjustAllMovePp(fighter, delta, data = null) {
  let changed = 0;
  for (const slot of fighter?.moves || []) {
    if (!slot || typeof slot.pp !== 'number') continue;
    const maxPp = slot.maxPp ?? data?.movesById?.get?.(slot.id)?.MaxPP ?? data?.moves?.find?.(m => m.ID === slot.id)?.MaxPP ?? null;
    const unclamped = slot.pp + delta;
    const next = Math.max(0, maxPp != null ? Math.min(maxPp, unclamped) : unclamped);
    if (next !== slot.pp) {
      slot.pp = next;
      changed++;
    }
  }
  return changed;
}
