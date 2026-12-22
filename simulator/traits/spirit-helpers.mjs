/**
 * Shared, zero-dependency authoring helpers & extensible scoped-state lifecycle registry.
 *
 * Scopes aligned with Seer round timings (`docs/mechanics-reference/timings/时点一览.md`):
 *   - `skill` : cleared at the end of a single skill execution (`clearRegisteredSkillState`)
 *   - `turn`  : cleared at round-end (`clearRegisteredTurnState`)
 *   - `stay`  : cleared automatically when a fighter leaves the field (`runRegisteredOnLeave`)
 *   - `battle`: unregistered keys persist across switch-out for the whole match
 *
 * New spirit batches (Batch 15+) should register keys/handlers here in their own file
 * instead of adding imports or cleanup code to `simulator/engine.mjs`.
 */

/** @typedef {import('../types.mjs').Fighter} Fighter */
/** @typedef {import('../types.mjs').BattleState} BattleState */
/** @typedef {import('../types.mjs').TraitHookContext} TraitHookContext */
import { RULE_CHANNELS, queryRuleSum } from '../kernel/rule-center.mjs';

/** @type {Set<string>} */
export const STAY_STATE_KEYS = new Set();

/** @type {Set<string>} */
export const STAY_STATE_PREFIXES = new Set();

/** @type {Set<string>} */
export const TURN_STATE_KEYS = new Set();

/** @type {Set<string>} */
export const SKILL_STATE_KEYS = new Set();

/**
 * Named custom on-leave handlers executed automatically inside `resetFighterOnSwitchOut`.
 * Keyed by stable handler id so repeated imports/reloads are idempotent and collision-safe.
 * @type {Map<string, (fighter: Fighter, switchCtx: Object | null) => void>}
 */
const ON_LEAVE_HANDLERS = new Map();

function addKeys(targetSet, keys) {
  if (typeof keys === 'string') {
    if (keys.length > 0) targetSet.add(keys);
    return;
  }
  for (const key of keys || []) {
    if (typeof key === 'string' && key.length > 0) targetSet.add(key);
  }
}

/**
 * Register one or more `fighter.traitState` keys to be automatically deleted on switch-out (`scope: 'stay'`).
 * @param {string | Iterable<string>} keys
 */
export function registerStayStateKeys(keys) {
  addKeys(STAY_STATE_KEYS, keys);
}

/**
 * Register one or more `fighter.traitState` key prefixes (e.g. `'se906:'`) to be deleted on switch-out.
 * @param {string | Iterable<string>} prefixes
 */
export function registerStayStatePrefixes(prefixes) {
  addKeys(STAY_STATE_PREFIXES, prefixes);
}

/**
 * Register `fighter.traitState` keys to be automatically deleted at round-end (`scope: 'turn'`).
 * @param {string | Iterable<string>} keys
 */
export function registerTurnStateKeys(keys) {
  addKeys(TURN_STATE_KEYS, keys);
}

/**
 * Register `fighter.traitState` keys to be automatically deleted after a single skill resolves (`scope: 'skill'`).
 * @param {string | Iterable<string>} keys
 */
export function registerSkillStateKeys(keys) {
  addKeys(SKILL_STATE_KEYS, keys);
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
 * Unregister a custom on-leave handler by id (for plugin teardown / isolated tests).
 * @param {string} id
 * @returns {boolean}
 */
export function unregisterOnLeaveHandler(id) {
  return ON_LEAVE_HANDLERS.delete(id);
}

/**
 * List currently registered on-leave handler ids (for audit & diagnostics).
 * @returns {string[]}
 */
export function listOnLeaveHandlers() {
  return [...ON_LEAVE_HANDLERS.keys()];
}

/**
 * Clear all `scope: 'skill'` keys on `fighter.traitState`.
 * @param {Fighter | null | undefined} fighter
 */
export function clearRegisteredSkillState(fighter) {
  if (!SKILL_STATE_KEYS.size || !fighter?.traitState) return;
  for (const key of SKILL_STATE_KEYS) {
    if (key in fighter.traitState) delete fighter.traitState[key];
  }
}

/**
 * Clear all `scope: 'turn'` keys on `fighter.traitState`.
 * @param {Fighter | null | undefined} fighter
 */
export function clearRegisteredTurnState(fighter) {
  if (!TURN_STATE_KEYS.size || !fighter?.traitState) return;
  for (const key of TURN_STATE_KEYS) {
    if (key in fighter.traitState) delete fighter.traitState[key];
  }
}

/**
 * Execute all registered stay-state key/prefix cleanups and custom on-leave handlers.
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
    if (STAY_STATE_PREFIXES.size > 0) {
      for (const k of Object.keys(fighter.traitState)) {
        for (const prefix of STAY_STATE_PREFIXES) {
          if (k.startsWith(prefix)) {
            delete fighter.traitState[k];
            break;
          }
        }
      }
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
    : (ctxOrLog?.log ?? ctxOrLog?.state?.log ?? null);
  if (typeof log === 'function') {
    try {
      if (detail !== undefined) log(text, detail);
      else log(text);
    } catch { /* logging must never break battle flow */ }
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
const _traitOpCache = new WeakMap();

export function hasTraitOp(fighter, op) {
  const traits = fighter?.traits;
  if (!traits || !traits.length || !op) return false;
  let ops = _traitOpCache.get(traits);
  if (ops !== undefined) return ops.has(op);
  if (Object.isFrozen(traits)) {
    ops = new Set();
    for (let i = 0; i < traits.length; i++) {
      const node = traits[i];
      if (!node || typeof node !== 'object') continue;
      if (node.op) ops.add(node.op);
      if (Array.isArray(node.then)) for (let j = 0; j < node.then.length; j++) if (node.then[j]?.op) ops.add(node.then[j].op);
      if (Array.isArray(node.else)) for (let j = 0; j < node.else.length; j++) if (node.else[j]?.op) ops.add(node.else[j].op);
      if (Array.isArray(node.actions)) for (let j = 0; j < node.actions.length; j++) if (node.actions[j]?.op) ops.add(node.actions[j].op);
    }
    _traitOpCache.set(traits, ops);
    return ops.has(op);
  }
  for (let i = 0; i < traits.length; i++) {
    const node = traits[i];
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

/**
 * Effective max HP including temporary max-HP buffs (e.g. 3739 玛洛迪斯 `tempMaxHp`).
 * @param {Fighter | null | undefined} fighter
 * @returns {number}
 */
export function effectiveMaxHpOf(fighter) {
  if (!fighter) return 0;
  const base = (fighter.maxHp || 0) + (fighter.tempMaxHp || 0);
  const bonus = queryRuleSum(RULE_CHANNELS.FLAT_STAT_BONUS, { fighter, stat: 'maxHp' });
  return base + (Number.isFinite(bonus) ? bonus : 0);
}

/**
 * True when executing inside a dry-run / heuristic approximation context.
 * @param {TraitHookContext | Object | null | undefined} ctx
 * @returns {boolean}
 */
export function isApprox(ctx) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (typeof ctx.approx === 'boolean') return ctx.approx;
  if (ctx.state && typeof ctx.state.approx === 'boolean') return ctx.state.approx;
  return false;
}

/**
 * Extract the acting/owner fighter from a hook context.
 * @param {Object | null | undefined} ctx
 * @returns {Fighter | null}
 */
export function getSelf(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  return ctx.self ?? ctx.attacker ?? ctx.source ?? ctx.owner ?? ctx.fighter ?? null;
}

/**
 * Extract the opposing fighter from a hook context.
 * @param {Object | null | undefined} ctx
 * @returns {Fighter | null}
 */
export function getFoe(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  return ctx.foe ?? ctx.defender ?? ctx.target ?? ctx.opponent ?? null;
}

/**
 * Flexible round accessor supporting both `ctx.round` and `ctx.state.round`.
 * @param {Object | null | undefined} ctx
 * @returns {number}
 */
export function getRound(ctx) {
  if (!ctx || typeof ctx !== 'object') return 0;
  const r = ctx.round ?? ctx.turn ?? ctx.state?.round ?? ctx.state?.turn ?? ctx.state?.currentRound ?? 0;
  return typeof r === 'number' && Number.isFinite(r) ? r : 0;
}

/**
 * Safe HP restoration via `ctx.heal`, falling back to clamping against `effectiveMaxHpOf(target)`.
 * @param {Object | null | undefined} ctx
 * @param {Fighter | null | undefined} target
 * @param {number} amt
 * @returns {number}
 */
export function healSafe(ctx, target, amt) {
  if (!target || !(amt > 0)) return 0;
  if (typeof ctx?.healSafe === 'function') {
    try {
      const r = ctx.healSafe(target, amt);
      return typeof r === 'number' && Number.isFinite(r) ? r : amt;
    } catch {
      return 0;
    }
  }
  if (typeof ctx?.heal === 'function') {
    try {
      const r = ctx.heal(target, amt);
      return typeof r === 'number' && Number.isFinite(r) ? r : amt;
    } catch {
      return 0;
    }
  }
  if (typeof ctx?.state?.heal === 'function') {
    try {
      const r = ctx.state.heal(target, amt);
      return typeof r === 'number' && Number.isFinite(r) ? r : amt;
    } catch {
      return 0;
    }
  }
  try {
    const max = effectiveMaxHpOf(target) || target.maxHp || 0;
    const before = target.hp ?? 0;
    target.hp = max > 0 ? Math.min(max, before + amt) : before + amt;
    return Math.max(0, (target.hp ?? 0) - before);
  } catch {
    return 0;
  }
}

/**
 * Resolve type effectiveness multiplier from `ctx.effectiveness` or `data` type tables.
 * @param {any} atkType
 * @param {any} defType
 * @param {Object | null | undefined} data
 * @param {Object | null | undefined} ctx
 * @returns {number}
 */
export function calcTypeEffectiveness(atkType, defType, data, ctx) {
  const eff = ctx?.effectiveness;
  if (typeof eff === 'number' && Number.isFinite(eff)) return eff;
  if (typeof eff === 'function') {
    try {
      const v = eff(atkType, defType, data);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    } catch { /* fall through */ }
  }
  if (atkType == null || defType == null) return 1;

  // Seer unpacked data format: `types` / `relations` arrays with per-type `en` aliases.
  if (Array.isArray(data?.types) && Array.isArray(data?.relations)) {
    try {
      const combineRelation = (x, y) => {
        if (x === 2 && y === 2) return 4;
        if (x === 0 || y === 0) return (x + y) / 4;
        return (x + y) / 2;
      };
      const types = data.types;
      const at = types.find(t => t.id === atkType) || types.find(t => String(t.id) === String(atkType));
      const dt = types.find(t => t.id === defType) || types.find(t => String(t.id) === String(defType));
      const toArr = (entry, fallback) => {
        if (!entry) return [fallback];
        if (Array.isArray(entry.en)) return entry.en.length ? entry.en : [fallback];
        if (entry.en != null) return [entry.en];
        if (Array.isArray(entry.enNames)) return entry.enNames.length ? entry.enNames : [fallback];
        return [fallback];
      };
      const aes = toArr(at, atkType);
      const des = toArr(dt, defType);
      const relations = data.relations;
      const rel = (x, y) => {
        const factor = relations.find(r => r.type === x)?.Opponent?.find(o => o.type === y)?.multiple;
        return typeof factor === 'number' && Number.isFinite(factor) ? factor : 1;
      };
      if (aes.length === 1 && des.length === 1) return rel(aes[0], des[0]);
      if (aes.length === 1) return combineRelation(rel(aes[0], des[0]), rel(aes[0], des[1]));
      const against = y => combineRelation(rel(aes[0], y), rel(aes[1], y));
      return des.length === 1 ? against(des[0]) : (against(des[0]) + against(des[1])) / 2;
    } catch {
      return 1;
    }
  }

  const tables = [data?.effectiveness, data?.typeEffectiveness, data?.relations, data?.typeRelations];
  for (const table of tables) {
    if (!table || typeof table !== 'object') continue;
    const row = table[atkType] ?? table[String(atkType)];
    const v = row?.[defType] ?? row?.[String(defType)];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v && typeof v === 'object' && typeof v.multiplier === 'number') return v.multiplier;
    if (v && typeof v === 'object' && typeof v.value === 'number') return v.value;
  }

  const types = data?.types;
  if (types && typeof types === 'object') {
    const defInfo = types[defType] ?? types[String(defType)];
    const rel = defInfo?.relations ?? defInfo?.relation ?? null;
    if (rel && typeof rel === 'object') {
      const immune = rel.immuneTo ?? rel.immune ?? rel.noEffect ?? [];
      const weak = rel.weakTo ?? rel.weaknesses ?? rel.weak ?? [];
      const resist = rel.resistTo ?? rel.resistances ?? rel.resist ?? [];
      const includes = (arr, x) => Array.isArray(arr) && arr.some((e) => String(e) === String(x));
      if (includes(immune, atkType)) return 0;
      if (includes(weak, atkType)) return 2;
      if (includes(resist, atkType)) return 0.5;
    }
    const atkInfo = types[atkType] ?? types[String(atkType)];
    const atkRel = atkInfo?.relations ?? atkInfo?.relation ?? null;
    if (atkRel && typeof atkRel === 'object') {
      const includes = (arr, x) => Array.isArray(arr) && arr.some((e) => String(e) === String(x));
      if (includes(atkRel.immuneTo ?? atkRel.immune ?? [], defType)) return 0;
      if (includes(atkRel.strongAgainst ?? atkRel.strong ?? atkRel.superEffectiveAgainst ?? [], defType)) return 2;
      if (includes(atkRel.weakAgainst ?? atkRel.resistedBy ?? atkRel.notVeryEffectiveAgainst ?? [], defType)) return 0.5;
    }
    const flat = atkInfo?.[defType];
    if (typeof flat === 'number' && Number.isFinite(flat)) return flat;
  }

  const relMap = data?.relations;
  if (relMap && typeof relMap === 'object' && !Array.isArray(relMap)) {
    const keys = [`${atkType}>${defType}`, `${atkType}:${defType}`, `${atkType}|${defType}`, `${atkType}_${defType}`];
    for (const k of keys) {
      if (typeof relMap[k] === 'number') return relMap[k];
    }
  }
  return 1;
}
