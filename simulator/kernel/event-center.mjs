/**
 * Pure-Enqueue EventCenter Kernel (`simulator/kernel/event-center.mjs`).
 *
 * Adapted for Seer's deterministic timing model (`docs/mechanics-reference/timings/时点一览.md`):
 *   - `emitBattleEvent(state, type, payload)` ONLY enqueues an event; it NEVER runs callbacks inline.
 *   - `drainBattleEvents(state, ctx)` delivers queued events at fixed, deterministic engine checkpoints
 *     with a re-entrancy depth budget (`maxDepth = 8`) to prevent mutual-trigger infinite loops.
 *   - Queues live in a `WeakMap<BattleState, ...>`, so `BattleState` serialization, `cloneBattleState`,
 *     and `structuredClone` remain 100% untouched and zero-bloat.
 */

export const BATTLE_EVENTS = Object.freeze({
  ROUND_CLEARED: 'round_cleared',
  STATUS_APPLIED: 'status_applied',
  SHIELD_BROKEN: 'shield_broken',
  BARRIER_BROKEN: 'barrier_broken',
  DAMAGE_COMMITTED: 'damage_committed',
  HP_FLOOR_TRIGGERED: 'hp_floor_triggered',
  INSTANT_KILL_RESOLVED: 'instant_kill_resolved',
  SWITCH_OUT: 'switch_out',
  SWITCH_IN: 'switch_in',
  KO: 'ko',
  HEAL_APPLIED: 'heal_applied',
  TURN_END: 'turn_end',
  TEAM_TURN_END: 'team_turn_end',
});

/** @type {Map<string, Array<{id: string, priority: number, order: number, fn: Function}>>} */
const STATIC_WATCHERS = new Map();
let nextWatcherOrder = 0;

/** @type {WeakMap<Object, Array<{type: string, round: number, payload: Object}>>} */
const PENDING_QUEUES = new WeakMap();

/** @type {WeakMap<Object, Map<string, Array<{id: string, once: boolean, expiresRound: number | null, fn: Function}>>>} */
const BATTLE_WATCHERS = new WeakMap();

/**
 * Register a global (spirit/module-level) watcher for `eventType`.
 * @param {string} eventType One of `BATTLE_EVENTS`
 * @param {string} id Unique watcher id (e.g. 'b15:mySpiritOnShieldBreak')
 * @param {(event: {type: string, round: number, payload: Object}, ctx: Object) => void} fn
 * @param {{priority?: number}} [opts]
 */
export function registerEventWatcher(eventType, id, fn, { priority = 100 } = {}) {
  if (typeof eventType !== 'string' || !eventType) throw Error('EventCenter eventType must be a non-empty string');
  if (typeof id !== 'string' || !id) throw Error(`EventCenter watcher id on '${eventType}' must be a non-empty string`);
  if (typeof fn !== 'function') throw Error(`EventCenter watcher '${eventType}/${id}' must be a function`);
  let list = STATIC_WATCHERS.get(eventType);
  if (!list) {
    list = [];
    STATIC_WATCHERS.set(eventType, list);
  }
  const idx = list.findIndex(w => w.id === id);
  const order = idx >= 0 ? list[idx].order : nextWatcherOrder++;
  const entry = { id, priority, order, fn };
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  list.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
}

/**
 * Remove a registered global watcher by `(eventType, id)`.
 * @param {string} eventType
 * @param {string} id
 * @returns {boolean}
 */
export function unregisterEventWatcher(eventType, id) {
  const list = STATIC_WATCHERS.get(eventType);
  if (!list) return false;
  const idx = list.findIndex(w => w.id === id);
  if (idx < 0) return false;
  list.splice(idx, 1);
  if (list.length === 0) STATIC_WATCHERS.delete(eventType);
  return true;
}

/**
 * Attach a transient per-battle watcher (lives only for the current `stepBattle` execution on `state`).
 * @param {Object} state
 * @param {string} eventType
 * @param {string} id
 * @param {(event: {type: string, round: number, payload: Object}, ctx: Object) => void} fn
 * @param {{once?: boolean, expiresRound?: number | null}} [opts]
 */
export function watchBattleEvent(state, eventType, id, fn, { once = false, expiresRound = null } = {}) {
  if (!state || typeof state !== 'object') return;
  let byType = BATTLE_WATCHERS.get(state);
  if (!byType) {
    byType = new Map();
    BATTLE_WATCHERS.set(state, byType);
  }
  let list = byType.get(eventType);
  if (!list) {
    list = [];
    byType.set(eventType, list);
  }
  const idx = list.findIndex(w => w.id === id);
  const entry = { id, once: Boolean(once), expiresRound, fn };
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
}

/**
 * Fast check whether any watcher (global or per-battle) listens to `eventType`.
 * Keeps RL rollout overhead near zero when no watchers are registered.
 * @param {Object} state
 * @param {string} eventType
 * @returns {boolean}
 */
export function hasEventWatchers(state, eventType) {
  if ((STATIC_WATCHERS.get(eventType)?.length ?? 0) > 0) return true;
  if (!state || typeof state !== 'object') return false;
  return (BATTLE_WATCHERS.get(state)?.get(eventType)?.length ?? 0) > 0;
}

/**
 * Pure enqueue: appends an event to `state`'s transient queue without invoking any handler inline.
 * @param {Object} state
 * @param {string} type
 * @param {Object} [payload]
 */
export function emitBattleEvent(state, type, payload = {}) {
  if (!state || typeof state !== 'object' || !hasEventWatchers(state, type)) return;
  let q = PENDING_QUEUES.get(state);
  if (!q) {
    q = [];
    PENDING_QUEUES.set(state, q);
  }
  q.push({ type, round: state.round ?? 0, payload });
}

/**
 * Drain all pending events on `state` at a deterministic FSM checkpoint.
 * Any events emitted by watchers run in subsequent drain waves up to `maxDepth` (cycle breaker).
 * @param {Object} state
 * @param {Object} [ctx]
 * @param {{maxDepth?: number}} [opts]
 * @returns {{delivered: number, truncated: boolean}}
 */
export function drainBattleEvents(state, ctx = null, { maxDepth = 8 } = {}) {
  if (!state || typeof state !== 'object') return { delivered: 0, truncated: false };
  let delivered = 0;
  let depth = 0;
  while (depth < maxDepth) {
    const q = PENDING_QUEUES.get(state);
    if (!q || q.length === 0) return { delivered, truncated: false };
    // Swap out current wave so watcher-emitted events enqueue into the next wave cleanly
    PENDING_QUEUES.set(state, []);
    depth++;
    const curRound = state.round ?? 0;
    for (let i = 0; i < q.length; i++) {
      const ev = q[i];
      const globals = STATIC_WATCHERS.get(ev.type);
      if (globals && globals.length) {
        for (let j = 0; j < globals.length; j++) {
          globals[j].fn(ev, ctx);
          delivered++;
        }
      }
      const localList = BATTLE_WATCHERS.get(state)?.get(ev.type);
      if (localList && localList.length) {
        const keep = [];
        for (let j = 0; j < localList.length; j++) {
          const w = localList[j];
          if (w.expiresRound != null && curRound > w.expiresRound) continue;
          w.fn(ev, ctx);
          delivered++;
          if (!w.once) keep.push(w);
        }
        BATTLE_WATCHERS.get(state).set(ev.type, keep);
      }
    }
  }
  const leftover = PENDING_QUEUES.get(state);
  const truncated = Boolean(leftover && leftover.length > 0);
  if (truncated) PENDING_QUEUES.set(state, []);
  return { delivered, truncated };
}

/**
 * Inspect registered global watcher ids (for audit & diagnostics).
 * @param {string} [eventType]
 */
export function listEventWatchers(eventType) {
  if (eventType) return (STATIC_WATCHERS.get(eventType) || []).map(w => w.id);
  const out = {};
  for (const [k, list] of STATIC_WATCHERS.entries()) out[k] = list.map(w => w.id);
  return out;
}
