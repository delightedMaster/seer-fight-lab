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

const _hasOwn = Object.prototype.hasOwnProperty;

/**
 * Clear all `scope: 'skill'` keys on `fighter.traitState`.
 * Iterates `fighter.traitState` (typically 0-4 keys) instead of all registered keys across all spirits.
 * @param {Fighter | null | undefined} fighter
 */
export function clearRegisteredSkillState(fighter) {
  const ts = fighter?.traitState;
  if (!SKILL_STATE_KEYS.size || !ts) return;
  for (const key in ts) {
    if (_hasOwn.call(ts, key) && SKILL_STATE_KEYS.has(key)) delete ts[key];
  }
}

/**
 * Clear all `scope: 'turn'` keys on `fighter.traitState`.
 * @param {Fighter | null | undefined} fighter
 */
export function clearRegisteredTurnState(fighter) {
  const ts = fighter?.traitState;
  if (!TURN_STATE_KEYS.size || !ts) return;
  for (const key in ts) {
    if (_hasOwn.call(ts, key) && TURN_STATE_KEYS.has(key)) delete ts[key];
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
  const ts = fighter.traitState;
  if (ts && typeof ts === 'object') {
    const hasKeys = STAY_STATE_KEYS.size > 0;
    const hasPrefixes = STAY_STATE_PREFIXES.size > 0;
    if (hasKeys || hasPrefixes) {
      for (const k in ts) {
        if (!_hasOwn.call(ts, k)) continue;
        if (hasKeys && STAY_STATE_KEYS.has(k)) {
          delete ts[k];
          continue;
        }
        if (hasPrefixes) {
          for (const prefix of STAY_STATE_PREFIXES) {
            if (k.startsWith(prefix)) {
              delete ts[k];
              break;
            }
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
 * Uses a 2-slot active-fighter reference cache + WeakMap of null-prototype op dicts
 * for frozen `traits` arrays (recursively traversing `then`/`else`/`actions`), so
 * repeated calls across active fighters are O(1) pointer-equality + property lookups.
 * @param {Fighter | null | undefined} fighter
 * @param {string} op
 * @returns {boolean}
 */
const _traitOpCache = new WeakMap();
let _lastOpsTraits0 = null;
let _lastOpsDict0 = null;
let _lastOpsTraits1 = null;
let _lastOpsDict1 = null;

function collectTraitOpsRec(nodes, dict) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node !== 'object') continue;
    if (node.op) dict[node.op] = true;
    if (Array.isArray(node.then)) collectTraitOpsRec(node.then, dict);
    if (Array.isArray(node.else)) collectTraitOpsRec(node.else, dict);
    if (Array.isArray(node.actions)) collectTraitOpsRec(node.actions, dict);
  }
}

function hasTraitOpMutable(nodes, op) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || typeof node !== 'object') continue;
    if (node.op === op) return true;
    if (Array.isArray(node.then) && hasTraitOpMutable(node.then, op)) return true;
    if (Array.isArray(node.else) && hasTraitOpMutable(node.else, op)) return true;
    if (Array.isArray(node.actions) && hasTraitOpMutable(node.actions, op)) return true;
  }
  return false;
}

export function getFrozenTraitOps(traits) {
  if (traits === _lastOpsTraits0) return _lastOpsDict0;
  if (traits === _lastOpsTraits1) return _lastOpsDict1;
  let dict = _traitOpCache.get(traits);
  if (dict === undefined) {
    if (!Object.isFrozen(traits)) return null;
    dict = Object.create(null);
    collectTraitOpsRec(traits, dict);
    _traitOpCache.set(traits, dict);
  }
  _lastOpsTraits1 = _lastOpsTraits0;
  _lastOpsDict1 = _lastOpsDict0;
  _lastOpsTraits0 = traits;
  _lastOpsDict0 = dict;
  return dict;
}

export function hasTraitOp(fighter, op) {
  const traits = fighter?.traits;
  if (!traits || !traits.length || !op) return false;
  if (traits === _lastOpsTraits0) return _lastOpsDict0[op] === true;
  if (traits === _lastOpsTraits1) return _lastOpsDict1[op] === true;
  const dict = getFrozenTraitOps(traits);
  if (dict !== null) return dict[op] === true;
  return hasTraitOpMutable(traits, op);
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

const _typeIndexCache = new WeakMap();

function combineTypeRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

function getTypeIndex(data) {
  if (!data || !Array.isArray(data.types)) return null;
  let idx = _typeIndexCache.get(data);
  if (idx !== undefined) return idx;
  const enById = new Map();
  const enByStr = new Map();
  for (let i = 0; i < data.types.length; i++) {
    const t = data.types[i];
    if (!t) continue;
    let en = null;
    if (Array.isArray(t.en) && t.en.length) en = t.en;
    else if (t.en != null && !Array.isArray(t.en)) en = [t.en];
    else if (Array.isArray(t.enNames) && t.enNames.length) en = t.enNames;
    if (en) {
      enById.set(t.id, en);
      enByStr.set(String(t.id), en);
    }
  }
  let relMap = null;
  if (Array.isArray(data.relations)) {
    relMap = new Map();
    for (let i = 0; i < data.relations.length; i++) {
      const r = data.relations[i];
      if (!r || !Array.isArray(r.Opponent)) continue;
      const oppMap = new Map();
      for (let j = 0; j < r.Opponent.length; j++) {
        const o = r.Opponent[j];
        if (o && typeof o.multiple === 'number' && Number.isFinite(o.multiple)) {
          oppMap.set(o.type, o.multiple);
        }
      }
      relMap.set(r.type, oppMap);
    }
  }
  idx = { enById, enByStr, relMap, pairCache: new Map() };
  _typeIndexCache.set(data, idx);
  return idx;
}

/**
 * O(1) lookup for a type's elemental `en` component list (e.g. `['fire', 'dark']`).
 * @param {any} typeId
 * @param {Object | null | undefined} data
 * @returns {string[] | null}
 */
export function getTypeEnList(typeId, data) {
  const idx = getTypeIndex(data);
  if (!idx) return null;
  return idx.enById.get(typeId) ?? idx.enByStr.get(String(typeId)) ?? null;
}

/**
 * Resolve type effectiveness multiplier from `ctx.effectiveness` or `data` type tables.
 * Uses a cached WeakMap index for Seer's `data.types`/`data.relations` tables (O(1) per pair).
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

  const resolvedData = data ?? ctx?.data ?? ctx?.state?.data ?? null;

  // Fast O(1) cached path for Seer unpacked data format (`types` + `relations` arrays)
  const typeIdx = getTypeIndex(resolvedData);
  if (typeIdx && typeIdx.relMap) {
    const pairKey = (typeof atkType === 'number' && typeof defType === 'number' && atkType >= 0 && atkType < 65536 && defType >= 0 && defType < 65536)
      ? ((atkType << 16) | defType)
      : `${atkType}:${defType}`;
    const cached = typeIdx.pairCache.get(pairKey);
    if (cached !== undefined) return cached;
    const aes = typeIdx.enById.get(atkType) ?? typeIdx.enByStr.get(String(atkType)) ?? [atkType];
    const des = typeIdx.enById.get(defType) ?? typeIdx.enByStr.get(String(defType)) ?? [defType];
    const relMap = typeIdx.relMap;
    const rel = (x, y) => relMap.get(x)?.get(y) ?? 1;
    let res;
    if (aes.length === 1 && des.length === 1) res = rel(aes[0], des[0]);
    else if (aes.length === 1) res = combineTypeRelation(rel(aes[0], des[0]), rel(aes[0], des[1]));
    else {
      const a0 = combineTypeRelation(rel(aes[0], des[0]), rel(aes[1], des[0]));
      res = des.length === 1 ? a0 : (a0 + combineTypeRelation(rel(aes[0], des[1]), rel(aes[1], des[1]))) / 2;
    }
    typeIdx.pairCache.set(pairKey, res);
    return res;
  }

  // Object-shaped `relations` with array `types` (synthetic unit tests)
  if (typeIdx && resolvedData?.relations && typeof resolvedData.relations === 'object' && !Array.isArray(resolvedData.relations)) {
    const aes = typeIdx.enById.get(atkType) ?? typeIdx.enByStr.get(String(atkType)) ?? [atkType];
    const des = typeIdx.enById.get(defType) ?? typeIdx.enByStr.get(String(defType)) ?? [defType];
    const relations = resolvedData.relations;
    let result = null;
    for (let i = 0; i < aes.length; i++) {
      for (let j = 0; j < des.length; j++) {
        let rel = relations[aes[i]]?.[des[j]];
        if (rel == null) rel = relations[String(aes[i])]?.[String(des[j])];
        if (typeof rel === 'number' && Number.isFinite(rel)) {
          result = result === null ? rel : combineTypeRelation(result, rel);
        }
      }
    }
    if (result !== null) return result;
  }

  const tables = [resolvedData?.effectiveness, resolvedData?.typeEffectiveness, resolvedData?.relations, resolvedData?.typeRelations];
  for (const table of tables) {
    if (!table || typeof table !== 'object') continue;
    const row = table[atkType] ?? table[String(atkType)];
    const v = row?.[defType] ?? row?.[String(defType)];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v && typeof v === 'object' && typeof v.multiplier === 'number') return v.multiplier;
    if (v && typeof v === 'object' && typeof v.value === 'number') return v.value;
  }

  const types = resolvedData?.types;
  if (types && typeof types === 'object' && !Array.isArray(types)) {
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

  const relMap = resolvedData?.relations;
  if (relMap && typeof relMap === 'object' && !Array.isArray(relMap)) {
    const keys = [`${atkType}>${defType}`, `${atkType}:${defType}`, `${atkType}|${defType}`, `${atkType}_${defType}`];
    for (const k of keys) {
      if (typeof relMap[k] === 'number') return relMap[k];
    }
  }
  return 1;
}
