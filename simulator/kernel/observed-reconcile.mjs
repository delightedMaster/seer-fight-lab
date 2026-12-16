/**
 * Generic Observed-Replay Stage/RNG Evidence Reconciler (`simulator/kernel/observed-reconcile.mjs`).
 *
 * Replaces ad-hoc per-spirit `if (ctx.observed)` snapshot lookups with two small,
 * spirit-agnostic kernel primitives:
 *   1. `pickObservedStageKeys` — selects `count` distinct stat keys matching observed stage
 *      deltas in observed replay, falling back to uniform Fisher-Yates `pickDistinct` in normal play.
 *   2. `reconcileObservedStageRoll` — resolves a probabilistic branch whose outcomes differ
 *      in stat-stage deltas by comparing L1 distance to the authoritative stage snapshot,
 *      falling back to `ctx.random() * 100 < chance` in normal play or on ties.
 *
 * Zero overhead and bit-identical RNG draws when `!ctx?.observed`.
 */

const BATTLE_STAGE_KEYS = ['atk', 'def', 'spAtk', 'spDef', 'spd'];

function readStageVal(stages, key) {
  if (!stages) return null;
  const raw = stages[key]
    ?? (key === 'spAtk' ? stages.sp_atk : key === 'spDef' ? stages.sp_def : key === 'accuracy' ? stages.acc : undefined);
  return raw == null ? 0 : Number(raw);
}

function clampStage(val) {
  return Math.max(-6, Math.min(6, Number(val || 0)));
}

/**
 * Standard uniform Fisher-Yates selection of `count` distinct items.
 * @template T
 * @param {readonly T[]} items
 * @param {number} count
 * @param {() => number} [random]
 * @returns {T[]}
 */
export function pickDistinct(items, count, random = Math.random) {
  const pool = items.slice();
  const n = Math.min(Math.max(0, count), pool.length);
  const chosen = [];
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
    chosen.push(pool[i]);
  }
  return chosen;
}

/**
 * Retrieve the authoritative observed stage snapshot for `fighter`, if available in `ctx`.
 * Prefers action-level `observedAttackerStages` when `fighter === ctx.self`, otherwise
 * falls back to `observedEndSnapshots[side].stages`.
 */
export function observedStageSnapshot(ctx, fighter) {
  if (!ctx?.observed || !fighter) return null;
  if (fighter === ctx.self && ctx.observedAttackerStages) return ctx.observedAttackerStages;
  const side = ctx.state?.fighters?.indexOf(fighter) ?? -1;
  return side >= 0 ? (ctx.observedEndSnapshots?.[side]?.stages ?? null) : null;
}

/**
 * Pick `count` distinct stat keys from `pool` to shift by `delta` on `fighter`.
 * In normal simulation (`!ctx?.observed`), performs a standard random draw via `pickDistinct`.
 * In observed replay, aligns the picked keys with the authoritative stage snapshot (and
 * optional `pairedTarget` / `pairedDelta` for steal/transfer mechanics).
 *
 * @param {Object} ctx
 * @param {Object} fighter
 * @param {readonly string[]} pool
 * @param {number} count
 * @param {number} delta
 * @param {{ pairedTarget?: Object|null, pairedDelta?: number }} [opts]
 * @returns {string[]}
 */
export function pickObservedStageKeys(ctx, fighter, pool, count, delta, { pairedTarget = null, pairedDelta = 0 } = {}) {
  const rand = ctx?.random ?? Math.random;
  const n = Math.min(Math.max(0, count), pool.length);
  if (n === 0) return [];
  if (n >= pool.length) return pool.slice();
  if (!ctx?.observed || !fighter || !delta) {
    return pickDistinct(pool, n, rand);
  }
  const obs = observedStageSnapshot(ctx, fighter);
  const pairedObs = pairedTarget ? observedStageSnapshot(ctx, pairedTarget) : null;
  if (!obs && !pairedObs) {
    return pickDistinct(pool, n, rand);
  }
  const sign = Math.sign(delta);
  const pairedSign = Math.sign(pairedDelta);
  const scored = pool.map((key, idx) => {
    let primaryGap = 0;
    let rawPrimary = -Infinity;
    if (obs) {
      const cur = Number(fighter.stages?.[key] ?? 0);
      const target = readStageVal(obs, key);
      if (target != null) {
        const diff = (target - cur) * sign;
        rawPrimary = diff;
        if (diff > 0) primaryGap = diff;
      }
    }
    let pairedGap = 0;
    let rawPaired = -Infinity;
    if (pairedObs && pairedSign) {
      const cur = Number(pairedTarget.stages?.[key] ?? 0);
      const target = readStageVal(pairedObs, key);
      if (target != null) {
        const diff = (target - cur) * pairedSign;
        rawPaired = diff;
        if (diff > 0) pairedGap = diff;
      }
    }
    // Prefer keys where both primary and paired snapshots agree, then larger gap.
    const bothMatch = (primaryGap > 0 && pairedGap > 0) ? 1 : 0;
    const score = bothMatch * 100 + primaryGap * 10 + pairedGap;
    const rawScore = (rawPrimary > -Infinity ? rawPrimary * 10 : 0) + (rawPaired > -Infinity ? rawPaired : 0);
    const hasRaw = rawPrimary > -Infinity || rawPaired > -Infinity;
    return { key, score, rawScore, hasRaw, idx };
  });

  const matching = scored.filter(s => s.score > 0).sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  if (matching.length >= n) {
    return matching.slice(0, n).map(s => s.key);
  }
  // If all observed diffs were shifted negatively by a subsequent stage transfer/drop (e.g. -5 vs -6),
  // keys with strictly larger raw signed diff still reveal which stats received the earlier boost/drop.
  const rawVals = scored.filter(s => s.hasRaw).map(s => s.rawScore);
  const hasRelativeSignal = rawVals.length > 1 && Math.max(...rawVals) > Math.min(...rawVals);
  if (matching.length === 0 && !hasRelativeSignal) {
    return pickDistinct(pool, n, rand);
  }
  const picked = matching.map(s => s.key);
  const pickedSet = new Set(picked);
  const remaining = scored.filter(s => !pickedSet.has(s.key));
  if (hasRelativeSignal) {
    const sortedRem = remaining.sort((a, b) => (b.rawScore - a.rawScore) || (a.idx - b.idx));
    // Only take strictly differentiated top tiers deterministically; tie-break flat remainder via pickDistinct
    const need = n - picked.length;
    const cutoff = sortedRem[need - 1]?.rawScore;
    const strictlyAbove = sortedRem.filter(s => s.hasRaw && s.rawScore > cutoff);
    for (const s of strictlyAbove) picked.push(s.key);
    const stillNeed = n - picked.length;
    if (stillNeed > 0) {
      const tied = sortedRem.filter(s => !strictlyAbove.includes(s) && s.rawScore === cutoff).map(s => s.key);
      if (tied.length >= stillNeed) {
        picked.push(...pickDistinct(tied, stillNeed, rand));
      } else {
        picked.push(...tied);
        const restSet = new Set(picked);
        picked.push(...pickDistinct(pool.filter(k => !restSet.has(k)), n - picked.length, rand));
      }
    }
    return picked;
  }
  const rest = pool.filter(k => !pickedSet.has(k));
  picked.push(...pickDistinct(rest, n - picked.length, rand));
  return picked;
}

function branchL1Error(ctx, ops) {
  // Aggregate cumulative deltas per (fighter, key)
  const deltas = new Map();
  const fighters = new Set();
  for (const op of ops || []) {
    if (!op?.fighter || !op.delta) continue;
    fighters.add(op.fighter);
    const keys = op.keys ?? BATTLE_STAGE_KEYS;
    let map = deltas.get(op.fighter);
    if (!map) {
      map = new Map();
      deltas.set(op.fighter, map);
    }
    for (const k of keys) {
      map.set(k, (map.get(k) ?? 0) + Number(op.delta));
    }
  }
  return { deltas, fighters };
}

function evaluateBranchChoice(ctx, branchTrue, branchFalse) {
  const tInfo = branchL1Error(ctx, branchTrue);
  const fInfo = branchL1Error(ctx, branchFalse);
  const involvedFighters = new Set([...tInfo.fighters, ...fInfo.fighters]);
  if (involvedFighters.size === 0) return null;

  let errTrue = 0;
  let errFalse = 0;
  let hasEvidence = false;

  for (const fighter of involvedFighters) {
    const obs = observedStageSnapshot(ctx, fighter);
    if (!obs) continue;
    const tMap = tInfo.deltas.get(fighter);
    const fMap = fInfo.deltas.get(fighter);
    for (const k of BATTLE_STAGE_KEYS) {
      const dt = tMap?.get(k) ?? 0;
      const df = fMap?.get(k) ?? 0;
      if (dt === df) continue;
      const obsVal = readStageVal(obs, k);
      if (obsVal == null) continue;
      hasEvidence = true;
      const cur = Number(fighter.stages?.[k] ?? 0);
      errTrue += Math.abs(clampStage(cur + dt) - obsVal);
      errFalse += Math.abs(clampStage(cur + df) - obsVal);
    }
  }

  if (!hasEvidence || errTrue === errFalse) return null;
  return errTrue < errFalse;
}

/**
 * Reconcile a probabilistic roll (`chance`%) between two candidate stage-change branches
 * (`branchTrue` when the roll succeeds vs `branchFalse` when it fails).
 *
 * Each branch is an array of `{ fighter, delta, keys? }` descriptors (omitted `keys` means
 * all 5 authoritative battle stats: atk/def/spAtk/spDef/spd).
 *
 * Returns a boolean matching `ctx.random() * 100 < chance` in normal simulation; in observed
 * replay, chooses the branch whose resulting stages have strictly smaller L1 distance to the
 * authoritative observed stage snapshot (falling back to the normal roll on tie/no snapshot).
 *
 * @param {Object} ctx
 * @param {number} chance 0..100
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} branchTrue
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} [branchFalse]
 * @returns {boolean}
 */
export function reconcileObservedStageRoll(ctx, chance, branchTrue, branchFalse = []) {
  const rand = ctx?.random ?? Math.random;
  if (!ctx?.observed) return rand() * 100 < chance;
  if (chance <= 0) return false;
  if (chance >= 100) return true;

  const choice = evaluateBranchChoice(ctx, branchTrue, branchFalse);
  return choice == null ? (rand() * 100 < chance) : choice;
}

/**
 * Reconcile a deterministic binary condition whose inputs (e.g. mid-turn HP before/after
 * unobserved heal/pink damage) are ambiguous in observed replay.
 *
 * Only consults the authoritative stage snapshot when at least one plausible alternative
 * condition value disagrees with `detCond`. Falls back to `detCond` on ties or missing snapshots.
 *
 * @param {Object} ctx
 * @param {boolean} detCond
 * @param {boolean | readonly boolean[]} altConds
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} branchTrue
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} [branchFalse]
 * @returns {boolean}
 */
export function reconcileObservedBinaryCondition(ctx, detCond, altConds, branchTrue, branchFalse = []) {
  const det = Boolean(detCond);
  if (!ctx?.observed) return det;
  const ambiguous = Array.isArray(altConds)
    ? altConds.some(v => Boolean(v) !== det)
    : Boolean(altConds) !== det;
  if (!ambiguous) return det;
  const choice = evaluateBranchChoice(ctx, branchTrue, branchFalse);
  return choice == null ? det : choice;
}

/**
 * Evaluate an HP-threshold predicate `evalFn(selfHp, targetHp)` with observed-replay ambiguity
 * reconciliation across plausible pre-round / mid-turn / post-turn HP candidates supplied by
 * `ctx.observedHpCandidates`.
 *
 * @param {Object} ctx
 * @param {(selfHp: number, targetHp: number) => boolean} evalFn
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} branchTrue
 * @param {Array<{fighter: Object, delta: number, keys?: readonly string[]}>} [branchFalse]
 * @returns {boolean}
 */
export function reconcileObservedHpCondition(ctx, evalFn, branchTrue, branchFalse = []) {
  const det = Boolean(evalFn(ctx.self.hp, ctx.target.hp));
  if (!ctx?.observed || !ctx.observedHpCandidates) return det;
  const selfHps = ctx.observedHpCandidates.self || [ctx.self.hp];
  const targetHps = ctx.observedHpCandidates.target || [ctx.target.hp];
  let ambiguous = false;
  for (const sh of selfHps) {
    for (const th of targetHps) {
      if (Boolean(evalFn(sh, th)) !== det) {
        ambiguous = true;
        break;
      }
    }
    if (ambiguous) break;
  }
  if (!ambiguous) return det;
  const choice = evaluateBranchChoice(ctx, branchTrue, branchFalse);
  return choice == null ? det : choice;
}
