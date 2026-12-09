import { skillPools, defaultStats, parseEffects } from './engine.mjs';
import { STATUS_DEFS, STATUS_INFLICT } from './statuses.mjs';

/**
 * Node-side lookup of explicit peak coreMoveIds from meta-top20.json so callers passing raw
 * `loadData()` monsters (without `buildCatalog()`) still get the exact meta default 4 regular moves.
 * Skipped in browsers where `buildCatalog()` already attaches `monster.coreMoveIds`.
 */
let META_CORE_MOVES = null;
if (typeof process !== 'undefined' && process.versions?.node) {
  try {
    const fs = await import('node:fs');
    const meta = JSON.parse(fs.readFileSync(new URL('./meta-top20.json', import.meta.url), 'utf8'));
    META_CORE_MOVES = new Map(
      (meta.monsters || [])
        .filter((entry) => Array.isArray(entry.coreMoveIds) && entry.coreMoveIds.length)
        .map((entry) => [entry.id, entry.coreMoveIds]),
    );
  } catch {
    META_CORE_MOVES = null;
  }
}

/** effect 4 args[0] uses game numbering: 0 atk, 2 spAtk, 4 spd, 5 accuracy. */
const ATK_STAT_INDEX = 0;
const SPATK_STAT_INDEX = 2;

const PHYS = 1;
const SPEC = 2;
const STATUS_CAT = 4;

/** Damaging abnormal slot: only attacks below this power count as tier-2 candidates. */
export const LOW_POWER_STATUS_ATTACK_THRESHOLD = 30;

export function extractLearnable(monster) {
  const fifth = new Set(skillPools(monster).fifth);
  const levelById = new Map();
  const add = (id, level) => {
    if (!Number.isInteger(id) || fifth.has(id)) return;
    const lv = Number.isInteger(level) ? level : 0;
    const prev = levelById.get(id);
    if (prev === undefined || lv > prev) levelById.set(id, lv);
  };
  const walk = (src) => {
    if (!src) return;
    if (Array.isArray(src)) src.forEach(walk);
    else if (typeof src === 'object') {
      if (Number.isInteger(src.ID)) add(src.ID, src.LearningLv);
      else Object.values(src).forEach(walk);
    }
  };
  walk(monster.LearnableMoves);
  walk(monster.Move);
  return [...levelById.entries()]
    .map(([id, level]) => ({ id, level }))
    .sort((a, b) => b.level - a.level || a.id - b.id);
}

function learnableList(monster) {
  if (Array.isArray(monster.learnable) && monster.learnable.length) return monster.learnable;
  const extracted = extractLearnable(monster);
  if (extracted.length) return extracted;
  const regular = skillPools(monster).regular;
  return regular.map((id, index) => ({ id, level: regular.length - index }));
}

function isDamagingAttack(move) {
  return [PHYS, SPEC].includes(move.Category) && (move.Power ?? 0) > 0;
}

function attackCategoryFor(monster) {
  const stats = monster.stats || defaultStats(monster);
  return stats.atk >= stats.spAtk ? PHYS : SPEC;
}

export function preferredAttackStatIndex(monster) {
  const stats = monster.stats || defaultStats(monster);
  return stats.atk >= stats.spAtk ? ATK_STAT_INDEX : SPATK_STAT_INDEX;
}

/** Positive self effect-4 stage changes on status moves. */
export function selfStageBoosts(move, preferredStatIndex = null) {
  if (move.Category !== STATUS_CAT || (move.Power ?? 0) !== 0) return { preferred: 0, any: 0 };
  if (!(move.SideEffect || []).includes(4)) return { preferred: 0, any: 0 };
  try {
    let preferred = 0;
    let any = 0;
    for (const e of parseEffects(move)) {
      if (e.id !== 4 || e.args[2] <= 0) continue;
      any += e.args[2];
      if (preferredStatIndex != null && e.args[0] === preferredStatIndex) preferred += e.args[2];
    }
    return { preferred, any };
  } catch {
    return { preferred: 0, any: 0 };
  }
}

export function hasSelfStatBoost(move) {
  return selfStageBoosts(move).any > 0;
}

function rankByLearnLevel(pool, ordered, primaryCompare) {
  return [...pool].sort((a, b) => {
    const c = primaryCompare(a, b);
    if (c !== 0) return c;
    return learnLevel(b.ID, ordered) - learnLevel(a.ID, ordered) || b.ID - a.ID;
  });
}

/** Among qualifying moves, pick the highest learning level (attack slot uses power first). */
export function pickLatestLearned(pool, ordered) {
  if (!pool.length) return null;
  return rankByLearnLevel(pool, ordered, () => 0)[0];
}

export function pickSelfBuff(moves, monster, chosen, ordered) {
  const preferStat = preferredAttackStatIndex(monster);
  const eligible = moves.filter((m) => !chosen.has(m.ID) && isNonDamagingStatusMove(m));
  const tier1 = eligible.filter((m) => selfStageBoosts(m, preferStat).preferred > 0);
  if (tier1.length) return pickLatestLearned(tier1, ordered);
  const tier2 = eligible.filter((m) => selfStageBoosts(m).any > 0);
  if (tier2.length) return pickLatestLearned(tier2, ordered);
  return null;
}

export function inflictsOpponentAbnormal(move) {
  return (move.SideEffect || []).some((id) => STATUS_INFLICT[id]?.target === 'opponent');
}

function learnLevel(moveId, ordered) {
  return ordered.find((e) => e.id === moveId)?.level ?? 0;
}

export function opponentAbnormalInflictScore(move) {
  if (!inflictsOpponentAbnormal(move)) return -1;
  try {
    const effects = parseEffects(move).filter((e) => STATUS_INFLICT[e.id]?.target === 'opponent');
    if (!effects.length) return -1;
    return Math.max(
      ...effects.map((e) => {
        const spec = STATUS_INFLICT[e.id];
        const chance = Number(e.args[spec.chanceIndex]) || 0;
        const def = STATUS_DEFS[spec.statusId];
        const strength = def?.control ? 200 : def?.tab === 1 ? 100 : 0;
        return chance + strength;
      })
    );
  } catch {
    return -1;
  }
}

function isNonDamagingStatusMove(move) {
  return move.Category === STATUS_CAT && (move.Power ?? 0) === 0;
}

function isLowPowerAbnormalAttack(move) {
  return (
    inflictsOpponentAbnormal(move) &&
    isDamagingAttack(move) &&
    (move.Power ?? 0) < LOW_POWER_STATUS_ATTACK_THRESHOLD
  );
}

export function pickOpponentAbnormal(moves, chosen, ordered) {
  const tier1 = moves.filter((m) => !chosen.has(m.ID) && isNonDamagingStatusMove(m) && inflictsOpponentAbnormal(m));
  if (tier1.length) return pickLatestLearned(tier1, ordered);
  const tier2 = moves.filter((m) => !chosen.has(m.ID) && isLowPowerAbnormalAttack(m));
  if (tier2.length) return pickLatestLearned(tier2, ordered);
  return null;
}

export function hasPositivePriority(move) {
  return (move.Priority ?? 0) > 0;
}

function pickAttack(moves, monster, chosen, ordered) {
  const prefer = attackCategoryFor(monster);
  const pool = moves.filter((m) => !chosen.has(m.ID) && isDamagingAttack(m));
  const inCat = pool.filter((m) => m.Category === prefer);
  return rankByLearnLevel(inCat.length ? inCat : pool, ordered, (a, b) => b.Power - a.Power)[0] ?? null;
}

function pickPositivePriority(moves, chosen, ordered) {
  const pool = moves.filter((m) => !chosen.has(m.ID) && hasPositivePriority(m));
  return pickLatestLearned(pool, ordered);
}

function pickLatestFallback(ordered, data, chosen, allowed) {
  for (const entry of ordered) {
    if (chosen.has(entry.id)) continue;
    const move = data.moves.find((m) => m.ID === entry.id);
    if (move && allowed(move)) return move;
  }
  return null;
}

/**
 * Default four regular skills when the UI has not chosen a set explicitly.
 * Does not run during battle resolution — only for configuration defaults.
 */
export function defaultRegularMoveIds(monster, data, { allowed = () => true } = {}) {
  const regular = new Set(skillPools(monster).regular);
  const ordered = learnableList(monster).filter((e) => regular.has(e.id));
  const moves = ordered
    .map((e) => data.moves.find((m) => m.ID === e.id))
    .filter((m) => m && allowed(m));
  const chosen = new Set();
  const result = [];

  const take = (move) => {
    if (!move || chosen.has(move.ID)) return;
    chosen.add(move.ID);
    result.push(move.ID);
  };

  const coreMoveIds = Array.isArray(monster.coreMoveIds)
    ? monster.coreMoveIds
    : META_CORE_MOVES?.get(monster.ID);
  if (Array.isArray(coreMoveIds) && coreMoveIds.length) {
    const moveById = new Map(data.moves.map((m) => [m.ID, m]));
    for (const id of coreMoveIds) {
      if (!regular.has(id) || chosen.has(id)) continue;
      const move = moveById.get(id);
      if (move && allowed(move)) {
        take(move);
        if (result.length === 4) return result;
      }
    }
  }

  take(pickAttack(moves, monster, chosen, ordered));
  take(pickSelfBuff(moves, monster, chosen, ordered));
  take(pickOpponentAbnormal(moves, chosen, ordered));
  take(pickPositivePriority(moves, chosen, ordered));

  while (result.length < 4) {
    const move = pickLatestFallback(ordered, data, chosen, allowed);
    if (!move) break;
    take(move);
  }
  return result;
}
