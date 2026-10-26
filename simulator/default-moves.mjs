import { skillPools, defaultStats, parseEffects } from './engine.mjs';
import { STATUS_INFLICT } from './statuses.mjs';

const PHYS = 1;
const SPEC = 2;
const STATUS_CAT = 4;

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

export function hasSelfStatBoost(move) {
  if (move.Category !== STATUS_CAT) return false;
  if (!(move.SideEffect || []).includes(4)) return false;
  try {
    return parseEffects(move).some((e) => e.id === 4 && e.args[2] > 0);
  } catch {
    return false;
  }
}

export function inflictsOpponentAbnormal(move) {
  return (move.SideEffect || []).some((id) => STATUS_INFLICT[id]?.target === 'opponent');
}

export function hasPositivePriority(move) {
  return (move.Priority ?? 0) > 0;
}

function pickAttack(moves, monster, chosen) {
  const prefer = attackCategoryFor(monster);
  const pool = moves.filter((m) => !chosen.has(m.ID) && isDamagingAttack(m));
  const inCat = pool.filter((m) => m.Category === prefer);
  const ranked = (inCat.length ? inCat : pool).sort((a, b) => b.Power - a.Power);
  return ranked[0] ?? null;
}

function pickFirst(moves, chosen, predicate) {
  return moves.find((m) => !chosen.has(m.ID) && predicate(m)) ?? null;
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

  take(pickAttack(moves, monster, chosen));
  take(pickFirst(moves, chosen, hasSelfStatBoost));
  take(pickFirst(moves, chosen, inflictsOpponentAbnormal));
  take(pickFirst(moves, chosen, hasPositivePriority));

  while (result.length < 4) {
    const move = pickLatestFallback(ordered, data, chosen, allowed);
    if (!move) break;
    take(move);
  }
  return result;
}
