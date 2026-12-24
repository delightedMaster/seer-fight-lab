/**
 * Unified Fighter Type-Change Pipeline (`simulator/kernel/type-pipeline.mjs`).
 *
 * Single source of truth for all fighter elemental-type mutations (`fighter.type`):
 *   - Centralizes `typeLocked` and `RULE_CHANNELS.BLOCK_TYPE_CHANGE` (e.g. 4995 玄武)
 *     at the write boundary instead of repeating save/rollback checks across `engine.mjs`.
 *   - Automatically protects both normal simulation (`stepBattle`) and observed replay
 *     (`replayObservedTurn`).
 *   - Unifies `counter:shentu` (3311 圣光灵神) type-decay reversion across all engines.
 *
 * Static invariant: direct `fighter.type = ...` mutations outside this module are
 * forbidden and enforced by `simulator/audit-static.mjs` (`rawTypeWriteViolations`).
 */
import { RULE_CHANNELS, hasBattleRule, queryRuleAny } from './rule-center.mjs';

export function isTypeChangeBlocked(state, target, source = null, { ignoreBlock = false, ignoreTypeLock = false } = {}) {
  if (!target) return true;
  if (!ignoreTypeLock && target.typeLocked) return true;
  if (!ignoreBlock && hasBattleRule(state, RULE_CHANNELS.BLOCK_TYPE_CHANGE)
    && queryRuleAny(RULE_CHANNELS.BLOCK_TYPE_CHANGE, { state, target, source })) return true;
  return false;
}

/**
 * Set a fighter's battle elemental type through the guarded pipeline.
 * Preserves `baseType` on first shift; sets `_tempDragonType` when `temp: true`.
 */
export function setFighterType(state, target, newType, {
  source = null,
  temp = false,
  ignoreBlock = false,
  ignoreTypeLock = false,
  log = null,
  blockMsg = null,
} = {}) {
  if (!target) return { changed: false, blocked: true, prevType: null, type: null };
  const nextType = Number(newType);
  const prevType = target.type;
  if (!Number.isFinite(nextType) || nextType <= 0) {
    return { changed: false, blocked: false, prevType, type: prevType };
  }
  if (isTypeChangeBlocked(state, target, source, { ignoreBlock, ignoreTypeLock })) {
    if (log) log(blockMsg ?? `${target.name} 受镇世神岳·玄武庇护，系别无法被对手剥离`);
    return { changed: false, blocked: true, prevType, type: prevType };
  }
  if (target.baseType == null) target.baseType = prevType;
  target.type = nextType;
  if (temp) target._tempDragonType = true;
  return { changed: prevType !== nextType, blocked: false, prevType, type: nextType };
}

/**
 * Revert a fighter's battle elemental type back to its `baseType` (or explicit `fallbackType`).
 */
export function revertFighterType(target, { fallbackType = null, clearTemp = true, log = null, message = null } = {}) {
  if (!target) return { changed: false, prevType: null, type: null };
  const prevType = target.type;
  const revertTo = target.baseType ?? fallbackType;
  if (clearTemp) delete target._tempDragonType;
  if (revertTo == null || !Number.isFinite(Number(revertTo))) {
    return { changed: false, prevType, type: prevType };
  }
  const nextType = Number(revertTo);
  target.type = nextType;
  if (prevType !== nextType && log && message) log(message);
  return { changed: prevType !== nextType, prevType, type: nextType };
}

/**
 * Authoritative live-packet type sync for observed replay.
 * Only updates `fighter.type` when the server packet explicitly observed a type.
 */
export function syncObservedType(fighter, observedType) {
  if (!fighter) return false;
  const nextType = Number(observedType);
  if (!Number.isFinite(nextType) || nextType <= 0) return false;
  if (fighter.type && fighter.type !== nextType && fighter.baseType == null) {
    fighter.baseType = fighter.type;
  }
  fighter.type = nextType;
  return true;
}

/**
 * Shared start-of-turn `counter:shentu` (3311 圣光灵神) halving & divine-type reversion.
 * Used identically by `stepBattle`, `previewTurnOrder`, and `replayObservedTurn`.
 */
export function tickShentuTypeDecay(fighter, { log = null } = {}) {
  if (!fighter || fighter.type !== 223 || !fighter.traitState?.['counter:shentu']) return false;
  const cur = fighter.traitState['counter:shentu'].n ?? 0;
  const prevMax = fighter.traitState['counter:shentuMax']?.n ?? 0;
  if (cur > prevMax) {
    fighter.traitState['counter:shentuMax'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: cur};
  }
  const next = Math.floor(cur / 2);
  fighter.traitState['counter:shentu'].n = next;
  if (next <= 0) {
    const fallbackType = fighter.monsterId === 3311 ? 65 : null;
    const res = revertFighterType(fighter, {
      fallbackType,
      clearTemp: false,
      log,
      message: `${fighter.name} 失去全部神途之熠，还原为原属性`,
    });
    return res.changed;
  }
  return false;
}
