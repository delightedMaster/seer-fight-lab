/**
 * Unified Stat-Stage Mutation Pipeline (`simulator/kernel/stage-pipeline.mjs`).
 *
 * Single source of truth for ALL stat-stage reads/writes across the simulator:
 *   - Guarded delta application (`applyStageDeltas`, `applyStageDeltaAll`, `applyRandomStageDeltas`)
 *   - Stage clearing (`clearStageSign`, `clearStagesDetailed`, `resetStages`)
 *   - Stage reversal (`reverseStatDowns`, `reverseStatUps`)
 *   - Stage stealing / reflection (`stealStatUps`, `reflectStatDowns`)
 *   - Direct stage adjustments (`addStage`, `setStage`, `doubleStages`, `copyStages`, `swapLowerStages`, `clampStageTo`)
 *
 * Enforced by `audit:static` (`rawStageWriteViolations`): no other simulator module
 * may directly assign `fighter.stages[key] = ...`.
 */
import { pickObservedStageKeys } from './observed-reconcile.mjs';

export const STAGE_MIN = -6;
export const STAGE_MAX = 6;

export const STAT_KEYS = Object.freeze(['atk', 'def', 'spAtk', 'spDef', 'accuracy', 'spd']);
export const STAT_NAMES = Object.freeze(['攻击', '防御', '特攻', '特防', '命中', '速度']);

/** Client ability index on skill effects 4 / 5 / 174 / 433 / 448 / 585: 0–3 atk–spDef, 4 speed, 5 accuracy. */
export const GAME_STAT_KEYS = Object.freeze(['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']);
export const GAME_STAT_NAMES = Object.freeze(['攻击', '防御', '特攻', '特防', '速度', '命中']);

export function gameStatKey(index) {
  if (!Number.isInteger(index) || index < 0 || index >= GAME_STAT_KEYS.length) return null;
  return GAME_STAT_KEYS[index];
}

export function gameStatName(index) {
  if (!Number.isInteger(index) || index < 0 || index >= GAME_STAT_NAMES.length) return `能力${index}`;
  return GAME_STAT_NAMES[index];
}

export function resolveStageKey(stat) {
  if (stat === 'all') return [...STAT_KEYS];
  if (stat === 'bothDefenses' || stat === 'both defenses') return ['def', 'spDef'];
  if (!STAT_KEYS.includes(stat)) throw Error(`能力项无效：${stat}`);
  return [stat];
}

export function clampStage(value) {
  return Math.max(STAGE_MIN, Math.min(STAGE_MAX, Number(value) || 0));
}

export function createEmptyStages() {
  return { atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0 };
}

export function ensureStages(fighter) {
  if (!fighter.stages) fighter.stages = createEmptyStages();
  return fighter.stages;
}

function isActiveStageEffect(e) {
  if (!e || e.delay) return false;
  if (e.turns != null && e.turns <= 0) return false;
  if (e.hits != null && e.hits <= 0) return false;
  if (e.spec?.left != null && e.spec.left <= 0) return false;
  return true;
}

export function hasLockStatDownOn(fighter) {
  const fx = fighter?.effects;
  if (!fx || fx.length === 0) return false;
  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (isActiveStageEffect(e) && (e.spec?.op === 'lockStatDown' || e.spec?.op === 'forbidClearReverseStatDown')) {
      return true;
    }
  }
  return false;
}

export function hasLockStatUpOn(fighter, opts) {
  const fx = fighter?.effects;
  if (!fx || fx.length === 0) return false;
  const includeClearOnly = Boolean(opts?.includeClearOnly);
  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (!e || e.delay) continue;
    if (isActiveStageEffect(e) && e.spec?.op === 'lockStatUp') return true;
    if (includeClearOnly && (e.turns == null || e.turns > 0) && e.spec?.op === 'lockStatUpClearOnly') return true;
  }
  return false;
}

export function hasStatUp(fighter) {
  const s = fighter?.stages;
  if (!s) return false;
  return s.atk > 0 || s.def > 0 || s.spAtk > 0 || s.spDef > 0 || s.accuracy > 0 || s.spd > 0;
}

export function hasStatDown(fighter) {
  const s = fighter?.stages;
  if (!s) return false;
  return s.atk < 0 || s.def < 0 || s.spAtk < 0 || s.spDef < 0 || s.accuracy < 0 || s.spd < 0;
}

export function getPositiveStages(fighter, keys = STAT_KEYS) {
  const out = {};
  if (!fighter?.stages) return out;
  for (const key of keys) {
    const val = fighter.stages[key] ?? 0;
    if (val > 0) out[key] = val;
  }
  return out;
}

export function getNegativeStages(fighter, keys = STAT_KEYS) {
  const out = {};
  if (!fighter?.stages) return out;
  for (const key of keys) {
    const val = fighter.stages[key] ?? 0;
    if (val < 0) out[key] = -val;
  }
  return out;
}

/**
 * Unified stage immunity check for a delta on `fighter`:
 * - Negative deltas check both `ctx.canStage(fighter, delta)` and `ctx.blocksStatDown(fighter)`.
 * - Positive deltas check `ctx.canStage(fighter, delta)` (e.g. `blockFoeStatUp`).
 */
export function isStageBlocked(ctx, fighter, delta) {
  if (!delta) return false;
  if (delta < 0) {
    return Boolean((ctx?.canStage && !ctx.canStage(fighter, delta)) || ctx?.blocksStatDown?.(fighter));
  }
  return Boolean(ctx?.canStage && !ctx.canStage(fighter, delta));
}

// =============================================================================
// Low-level / direct adjustment primitives (bypass immunity; clamped to [-6, 6])
// =============================================================================

export function addStage(fighter, key, delta) {
  const stages = ensureStages(fighter);
  stages[key] = clampStage((stages[key] ?? 0) + delta);
  return stages[key];
}

export function setStage(fighter, key, value) {
  const stages = ensureStages(fighter);
  const before = stages[key] ?? 0;
  const after = clampStage(value);
  stages[key] = after;
  return { before, after, changed: after !== before };
}

export function resetStages(fighter) {
  if (!fighter) return false;
  const stages = ensureStages(fighter);
  let changed = false;
  for (const key of STAT_KEYS) {
    if ((stages[key] ?? 0) !== 0) changed = true;
    stages[key] = 0;
  }
  return changed;
}

export function copyStages(source, target, keys = STAT_KEYS) {
  if (!source || !target) return false;
  const src = ensureStages(source);
  const dst = ensureStages(target);
  let changed = false;
  for (const key of keys) {
    const next = clampStage(src[key] ?? 0);
    if ((dst[key] ?? 0) !== next) changed = true;
    dst[key] = next;
  }
  return changed;
}

export function swapLowerStages(self, target, keys = STAT_KEYS) {
  if (!self || !target) return false;
  const s = ensureStages(self);
  const t = ensureStages(target);
  let changed = false;
  for (const key of keys) {
    const sv = s[key] ?? 0;
    const tv = t[key] ?? 0;
    if (sv < tv) {
      s[key] = tv;
      t[key] = sv;
      changed = true;
    }
  }
  return changed;
}

export function clampStageTo(fighter, key, maxVal) {
  if (!fighter) return false;
  const stages = ensureStages(fighter);
  const cur = stages[key] ?? 0;
  const limit = clampStage(maxVal);
  if (cur > limit) {
    stages[key] = limit;
    return true;
  }
  return false;
}

export function doubleStages(fighter, sign = 'up', keys = STAT_KEYS) {
  if (!fighter) return false;
  const stages = ensureStages(fighter);
  let changed = false;
  for (const key of keys) {
    const stage = stages[key] ?? 0;
    if (sign === 'down') {
      if (stage >= 0) continue;
      stages[key] = Math.max(STAGE_MIN, stage * 2);
    } else {
      if (stage <= 0) continue;
      stages[key] = Math.min(STAGE_MAX, stage * 2);
    }
    if (stages[key] !== stage) changed = true;
  }
  return changed;
}

// =============================================================================
// Guarded delta & random-selection primitives
// =============================================================================

/**
 * Apply a map of `{ [statKey]: delta }` to `fighter` with single-check stat-down immunity
 * across all negative entries in the batch.
 */
export function applyStageDeltas(ctx, fighter, deltaMap, { ignoreImmunity = false } = {}) {
  if (!fighter || !deltaMap) {
    return { changed: false, blockedDown: false, blockedUp: false, applied: [] };
  }
  const entries = Object.entries(deltaMap).filter(([, d]) => Boolean(d));
  if (!entries.length) {
    return { changed: false, blockedDown: false, blockedUp: false, applied: [] };
  }
  const hasNeg = entries.some(([, d]) => d < 0);
  const batchBlocksDown = !ignoreImmunity && hasNeg && isStageBlocked(ctx, fighter, -1);
  let changed = false;
  let blockedDown = false;
  let blockedUp = false;
  const applied = [];

  for (const [key, delta] of entries) {
    if (!STAT_KEYS.includes(key)) continue;
    if (!ignoreImmunity) {
      if (delta < 0 && (batchBlocksDown || (ctx?.canStage && !ctx.canStage(fighter, delta)))) {
        blockedDown = true;
        continue;
      }
      if (delta > 0 && ctx?.canStage && !ctx.canStage(fighter, delta)) {
        blockedUp = true;
        continue;
      }
    }
    const stages = ensureStages(fighter);
    const before = stages[key] ?? 0;
    const after = addStage(fighter, key, delta);
    if (after !== before) changed = true;
    applied.push({ key, delta, before, after });
  }
  return { changed, blockedDown, blockedUp, applied };
}

export function applyStageDeltaAll(ctx, fighter, delta, opts = {}) {
  if (!Number.isInteger(delta) || delta === 0) {
    return { changed: false, blockedDown: false, blockedUp: false, applied: [] };
  }
  const map = {};
  for (const key of STAT_KEYS) map[key] = delta;
  return applyStageDeltas(ctx, fighter, map, opts);
}

/**
 * Pick `count` distinct stats (using `pickObservedStageKeys` in observed replay) and apply `delta`.
 * When `pairedTarget` & `pairedDelta` are supplied, applies `pairedDelta` to the same picked keys
 * on `pairedTarget` only if the primary application was not completely blocked.
 */
export function applyRandomStageDeltas(
  ctx,
  fighter,
  count,
  delta,
  { pool = STAT_KEYS, pairedTarget = null, pairedDelta = 0, ignoreImmunity = false } = {},
) {
  const chosen = pickObservedStageKeys(
    ctx,
    fighter,
    pool,
    count,
    delta,
    pairedTarget ? { pairedTarget, pairedDelta } : {},
  );
  const primaryMap = Object.fromEntries(chosen.map((k) => [k, delta]));
  const primary = applyStageDeltas(ctx, fighter, primaryMap, { ignoreImmunity });
  let paired = null;
  if (pairedTarget && pairedDelta && primary.applied.length > 0) {
    const pairedMap = Object.fromEntries(primary.applied.map((a) => [a.key, pairedDelta]));
    paired = applyStageDeltas(ctx, pairedTarget, pairedMap, { ignoreImmunity });
  }
  return { chosen, ...primary, paired };
}

// =============================================================================
// Clear / Reverse / Steal / Reflect primitives
// =============================================================================

export function clearStagesDetailed(
  fighter,
  direction = 'up',
  { keys = STAT_KEYS, ignoreLock = false, trackClearedCount = true } = {},
) {
  if (!fighter?.stages) {
    return { changed: false, blocked: false, clearedKeys: [], clearedMap: {}, totalStages: 0 };
  }
  if (!ignoreLock) {
    if (direction === 'down' && hasLockStatDownOn(fighter)) {
      return { changed: false, blocked: true, clearedKeys: [], clearedMap: {}, totalStages: 0 };
    }
    if (direction === 'up' && hasLockStatUpOn(fighter, { includeClearOnly: true })) {
      return { changed: false, blocked: true, clearedKeys: [], clearedMap: {}, totalStages: 0 };
    }
  }
  const stages = fighter.stages;
  const clearedKeys = [];
  const clearedMap = {};
  let totalStages = 0;
  let upClearedCount = 0;

  for (const key of keys) {
    const val = stages[key] ?? 0;
    const drop = direction === 'both'
      ? val !== 0
      : direction === 'down'
        ? val < 0
        : val > 0;
    if (!drop) continue;
    if (direction === 'both' && !ignoreLock) {
      if (val > 0 && hasLockStatUpOn(fighter, { includeClearOnly: true })) continue;
      if (val < 0 && hasLockStatDownOn(fighter)) continue;
    }
    stages[key] = 0;
    clearedKeys.push(key);
    clearedMap[key] = val;
    totalStages += Math.abs(val);
    if (val > 0) upClearedCount += 1;
  }

  if (trackClearedCount && upClearedCount > 0 && (direction === 'up' || direction === 'both')) {
    fighter._statUpClearedCount = (fighter._statUpClearedCount ?? 0) + upClearedCount;
  }
  return {
    changed: clearedKeys.length > 0,
    blocked: false,
    clearedKeys,
    clearedMap,
    totalStages,
  };
}

export function clearStageSign(fighter, direction, opts = {}) {
  return clearStagesDetailed(fighter, direction, opts).changed;
}

/**
 * Reverse all negative stat stages on `fighter` into positive stages.
 * Respects `lockStatDown` when `respectLock` is true.
 * When `checkCanUp` is true and `fighter` cannot boost, zeroes the stat if `zeroIfCannotUp` is true.
 */
export function reverseStatDowns(
  ctx,
  fighter,
  { respectLock = true, checkCanUp = false, zeroIfCannotUp = true, keys = STAT_KEYS } = {},
) {
  if (!fighter?.stages) {
    return { changed: false, blocked: false, count: 0, flippedMap: {} };
  }
  if (respectLock && hasLockStatDownOn(fighter)) {
    return { changed: false, blocked: true, count: 0, flippedMap: {} };
  }
  const canUp = !checkCanUp || !ctx?.canStage || Boolean(ctx.canStage(fighter, 1));
  const stages = fighter.stages;
  const flippedMap = {};
  let count = 0;

  for (const key of keys) {
    const val = stages[key] ?? 0;
    if (val < 0) {
      if (canUp) {
        stages[key] = clampStage(-val);
      } else if (zeroIfCannotUp) {
        stages[key] = 0;
      } else {
        continue;
      }
      flippedMap[key] = -val;
      count += 1;
    }
  }
  return { changed: count > 0, blocked: false, count, flippedMap };
}

/**
 * Reverse all positive stat stages on `fighter` into negative stages (`-v`).
 * Respects `lockStatUp` when `respectLock` is true, and stat-down immunity unless `ignoreImmunity` is true.
 */
export function reverseStatUps(
  ctx,
  fighter,
  { respectLock = true, ignoreImmunity = false, keys = STAT_KEYS } = {},
) {
  if (!fighter?.stages) {
    return { changed: false, blocked: false, blockedDown: false, count: 0, reversedMap: {} };
  }
  if (respectLock && hasLockStatUpOn(fighter)) {
    return { changed: false, blocked: true, blockedDown: false, count: 0, reversedMap: {} };
  }
  const positives = getPositiveStages(fighter, keys);
  const posKeys = Object.keys(positives);
  if (!posKeys.length) {
    return { changed: false, blocked: false, blockedDown: false, count: 0, reversedMap: {} };
  }
  if (!ignoreImmunity && isStageBlocked(ctx, fighter, -1)) {
    return { changed: false, blocked: false, blockedDown: true, count: 0, reversedMap: {} };
  }
  const stages = fighter.stages;
  for (const key of posKeys) {
    stages[key] = clampStage(-positives[key]);
  }
  return { changed: true, blocked: false, blockedDown: false, count: posKeys.length, reversedMap: positives };
}

/**
 * Steal positive stat stages from `from` and optionally add `val * mult` onto `to`.
 * Respects `lockStatUp` on `from` when `respectLock` is true.
 */
export function stealStatUps(
  ctx,
  from,
  to,
  { respectLock = true, mult = 1, checkGainerCanUp = true, keys = STAT_KEYS } = {},
) {
  if (!from?.stages) {
    return { moved: false, blocked: false, count: 0, stolenMap: {}, gainerBlocked: false };
  }
  if (respectLock && hasLockStatUpOn(from)) {
    return { moved: false, blocked: true, count: 0, stolenMap: {}, gainerBlocked: false };
  }
  const stolenMap = getPositiveStages(from, keys);
  const posKeys = Object.keys(stolenMap);
  if (!posKeys.length) {
    return { moved: false, blocked: false, count: 0, stolenMap: {}, gainerBlocked: false };
  }
  const canBoostTo = !checkGainerCanUp || !to || !ctx?.canStage || Boolean(ctx.canStage(to, 1));
  for (const key of posKeys) {
    from.stages[key] = 0;
    if (to && canBoostTo) {
      addStage(to, key, stolenMap[key] * mult);
    }
  }
  return {
    moved: true,
    blocked: false,
    count: posKeys.length,
    stolenMap,
    gainerBlocked: Boolean(to && !canBoostTo),
  };
}

/**
 * Reflect negative stat stages from `from` onto `to` (zeroing `from`'s negative stages).
 */
export function reflectStatDowns(ctx, from, to, { mult = 1, keys = STAT_KEYS } = {}) {
  if (!from?.stages) return { changed: false, count: 0, reflectedMap: {} };
  const reflectedMap = {};
  let count = 0;
  for (const key of keys) {
    const val = from.stages[key] ?? 0;
    if (val < 0) {
      from.stages[key] = 0;
      const delta = val * mult;
      if (to && (!ctx?.canStage || ctx.canStage(to, delta) !== false)) {
        addStage(to, key, delta);
        reflectedMap[key] = delta;
        count += 1;
      }
    }
  }
  return { changed: count > 0, count, reflectedMap };
}

/**
 * Effective stat-stage view accounting for inverted-down floor counters (`counter:niming`)
 * and mirror-copy stage counters (`counter:mirror`). Pure stage-view math with no spirit IDs.
 */
export function mirrorEffectiveStage(fighter, foe, key, rawStage) {
  if (!fighter) return rawStage;
  let stage = rawStage;
  const niming = Math.max(0, Math.min(5, fighter?.traitState?.['counter:niming']?.n ?? 0));
  if (niming > 0 && stage < 0) {
    stage = Math.min(6, Math.max(-stage, niming));
  }
  if (!foe) return stage;
  const mirrors = Math.max(0, Math.min(4, fighter?.traitState?.['counter:mirror']?.n ?? 0));
  if (mirrors <= 0) return stage;
  const foeStage = foe.stages?.[key] ?? 0;
  if (!(stage < foeStage)) return stage;
  return Math.min(6, Math.max(stage, Math.max(mirrors, Math.max(0, foeStage))));
}
