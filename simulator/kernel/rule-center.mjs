/**
 * Unified RuleCenter Kernel (`simulator/kernel/rule-center.mjs`).
 *
 * Centralizes shared cross-spirit rule queries so `engine.mjs` and `traits/index.mjs`
 * do NOT accumulate N×M hardcoded spirit imports as new batches (Batch 15+) are added.
 *
 * Design principle:
 *   "Will multiple unrelated engine primitives query this invariant?
 *    YES -> Register it as a RuleCenter channel; engine queries only the channel.
 *    NO  -> Keep it local data/program inside the spirit's own module."
 */

export const RULE_CHANNELS = Object.freeze({
  /** Status/statDown immunity checked BEFORE `fighter.traits` empty check (global field & inherited teammate blessings). */
  BLOCKS_STATUS_GLOBAL: 'blocksStatusGlobal',
  BLOCKS_STAT_DOWN_GLOBAL: 'blocksStatDownGlobal',
  /** Status/statDown immunity checked on fighters with active traits. */
  BLOCKS_STATUS: 'blocksStatus',
  BLOCKS_STAT_DOWN: 'blocksStatDown',
  /** Voluntary switch lock rules (queried by `isSwitchBlocked`). */
  BLOCKS_SWITCH: 'blocksSwitch',
  /** Total heal block rules (queried by `restoreWithTraits`). */
  BLOCKS_HEAL: 'blocksHeal',
  /** Multiplicative heal scaling factors (`Math.floor(amount * factor)`). */
  HEAL_MULTIPLIER: 'healMultiplier',
  /** Multiplicative incoming pink (fixed/percent) damage scaling factors. */
  PINK_INCOMING_SCALE: 'pinkIncomingScale',
  /** Multiplicative outgoing pink (fixed/percent) damage scaling factors. */
  PINK_OUTGOING_SCALE: 'pinkOutgoingScale',
  /** Caps opponent attack skill priority to <= 0. */
  CAP_FOE_ATK_PRIORITY_ZERO: 'capFoeAtkPriorityZero',
  /** Caps opponent skill priority to <= holder's priority. */
  CAP_FOE_PRIORITY_TO_SELF: 'capFoePriorityToSelf',
  /** Zeroes opponent priority (e.g. SE #2142, #2504, #2603, Leiyi Awakened, Keerde Jisha). */
  IGNORE_FOE_PRIORITY: 'ignoreFoePriority',
  /** Pre-commit minimum HP floor (locks HP >= floor uniformly across red & pink/true/direct damage). */
  HP_FLOOR: 'hpFloor',
  /** Ordered zero-HP lethal-survive / revive interceptors invoked right after HP hits 0. */
  LETHAL_SURVIVE: 'lethalSurvive',
  /** Returns true when non-red (pink/true/direct) lethal damage should also run `surviveLethal` soul hook. */
  NON_RED_SOUL_SURVIVE: 'nonRedSoulSurvive',
  /** Returns true when attacker's hit should be treated as lethal for `surviveLethal` / endure probes (e.g. 13311 SP). */
  TREAT_DAMAGE_AS_LETHAL: 'treatDamageAsLethal',
  /** Unified instant-kill / `forceHpToZero` immunity & conversion interceptors. */
  IMMUNE_INSTANT_KILL: 'immuneInstantKill',
  /** Treats fixed & percent damage resistance as 100% (e.g. 3291 Xinghuang, 3788 Hunyuan Xin-dead/Xin-mark). */
  FULL_PINK_RESIST: 'fullPinkResist',
  /** Direct immunity to fixed/percent (pink) damage (e.g. 3788 Xin-mark, 4554 Xieyan forms). */
  IMMUNE_PINK: 'immunePink',
  /** Unconditional guaranteed critical hit (queried on both normal hits and negated/armor crit defense-break). */
  FORCE_CRIT: 'forceCrit',
  /** Synchronous reaction hooks fired when a fighter's positive stat stages are cleared or stolen. */
  ON_STAT_UP_CLEARED: 'onStatUpCleared',
});

/** @type {Map<string, Array<{id: string, priority: number, order: number, fn: Function}>>} */
const CHANNELS = new Map();
let nextOrder = 0;

function getBucket(channel) {
  let list = CHANNELS.get(channel);
  if (!list) {
    list = [];
    CHANNELS.set(channel, list);
  }
  return list;
}

/**
 * Register (or replace by id) a deterministic rule callback on a channel.
 * Lower `priority` runs first; ties preserve registration order.
 * @param {string} channel
 * @param {string} id Unique rule id (e.g. 'b14:weiyueHealFactor')
 * @param {Function} fn
 * @param {{priority?: number}} [opts]
 */
export function registerRule(channel, id, fn, { priority = 100 } = {}) {
  if (typeof channel !== 'string' || !channel) throw Error('RuleCenter channel must be a non-empty string');
  if (typeof id !== 'string' || !id) throw Error(`RuleCenter rule id on '${channel}' must be a non-empty string`);
  if (typeof fn !== 'function') throw Error(`RuleCenter rule '${channel}/${id}' must be a function`);
  const list = getBucket(channel);
  const existingIdx = list.findIndex(entry => entry.id === id);
  const order = existingIdx >= 0 ? list[existingIdx].order : nextOrder++;
  const rec = { id, priority, order, fn };
  if (existingIdx >= 0) list[existingIdx] = rec;
  else list.push(rec);
  list.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
}

/**
 * Remove a registered rule by `(channel, id)` (mainly for isolated tests).
 * @param {string} channel
 * @param {string} id
 * @returns {boolean}
 */
export function unregisterRule(channel, id) {
  const list = CHANNELS.get(channel);
  if (!list) return false;
  const idx = list.findIndex(e => e.id === id);
  if (idx < 0) return false;
  list.splice(idx, 1);
  return true;
}

/**
 * Return true if ANY registered rule on `channel` returns truthy for `query` (short-circuits).
 * @param {string} channel
 * @param {Object} query
 * @returns {boolean}
 */
export function queryRuleAny(channel, query) {
  const list = CHANNELS.get(channel);
  if (!list || list.length === 0) return false;
  for (let i = 0; i < list.length; i++) {
    if (list[i].fn(query)) return true;
  }
  return false;
}

/**
 * Return the maximum positive finite integer returned by registered rules on `channel` (0 if none).
 * Used by `RULE_CHANNELS.HP_FLOOR` so multiple HP-lock sources take the highest retained HP.
 * @param {string} channel
 * @param {Object} query
 * @returns {number}
 */
export function queryRuleMax(channel, query) {
  const list = CHANNELS.get(channel);
  if (!list || list.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < list.length; i++) {
    const val = list[i].fn(query);
    if (typeof val === 'number' && Number.isFinite(val) && val > best) {
      best = Math.floor(val);
    }
  }
  return best;
}

/**
 * Sequentially apply multiplicative factors returned by rules on `channel` using `Math.floor(amount * factor)`.
 * Rules returning `null`, `undefined`, or `1` are skipped.
 * @param {string} channel
 * @param {Object} query
 * @param {number} amount
 * @returns {number}
 */
export function applyRuleMultipliers(channel, query, amount) {
  const list = CHANNELS.get(channel);
  if (!list || list.length === 0 || !(amount > 0)) return amount;
  let cur = amount;
  for (let i = 0; i < list.length; i++) {
    const factor = list[i].fn(query);
    if (typeof factor === 'number' && factor !== 1 && Number.isFinite(factor)) {
      cur = Math.max(0, Math.floor(cur * factor));
      if (cur <= 0) return 0;
    }
  }
  return cur;
}

/**
 * Run ALL registered rules on `channel` (without short-circuiting) and return true if any returned truthy.
 * Used for synchronous reaction channels like `RULE_CHANNELS.ON_STAT_UP_CLEARED`.
 * @param {string} channel
 * @param {Object} query
 * @returns {boolean}
 */
export function runRuleHooks(channel, query) {
  const list = CHANNELS.get(channel);
  if (!list || list.length === 0) return false;
  let fired = false;
  for (let i = 0; i < list.length; i++) {
    if (list[i].fn(query)) fired = true;
  }
  return fired;
}

/**
 * List registered rule ids for a channel (or all channels if omitted).
 * @param {string} [channel]
 */
export function listRules(channel) {
  if (channel) return (CHANNELS.get(channel) || []).map(e => e.id);
  const out = {};
  for (const [ch, list] of CHANNELS.entries()) out[ch] = list.map(e => e.id);
  return out;
}
