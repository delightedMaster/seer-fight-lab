/**
 * Equipment config: {suit, goggles, title}.
 * Title is reserved and ignored. Goggles are stat-only. Suits may also compile traits.
 */
import {gogglesById} from './goggles.mjs';
import {suitById} from './suits.mjs';

export {GOGGLES, gogglesById, listGoggles} from './goggles.mjs';
export {
  SUITS, suitById, listSuits,
  HUANGYU_RETALIATION, HUANGYU_BOOST_PCT, HUANGYU_OPENING_HEAL_FRACTION, HUANGYU_QUIET_PERCENT, HUANGYU_FIRST_ROUND,
  HUANGYU_ASSUMPTIONS,
} from './suits.mjs';

const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'spd'];

export function readEquipment(equipment) {
  if (equipment == null) return {suit: null, goggles: null, title: null};
  if (typeof equipment !== 'object' || Array.isArray(equipment)) throw Error('装备配置无效');
  const suit = equipment.suit ?? null;
  const goggles = equipment.goggles ?? null;
  const title = equipment.title ?? null;
  if (suit != null && typeof suit !== 'string') throw Error('套装编号无效');
  if (goggles != null && typeof goggles !== 'string') throw Error('目镜编号无效');
  if (title != null && typeof title !== 'string') throw Error('称号编号无效');
  return {suit: suit || null, goggles: goggles || null, title: title || null};
}

/** Active suit/goggles, or null when both are empty. A reserved title alone changes nothing. */
export function resolveEquipment(equipment) {
  const spec = readEquipment(equipment);
  const suit = spec.suit ? suitById(spec.suit) : null;
  const goggles = spec.goggles ? gogglesById(spec.goggles) : null;
  if (!suit && !goggles) return null;
  return {
    spec,
    suit,
    goggles,
    rules: suit?.rules ?? [],
    meta: {
      suit: suit ? {id: suit.id, name: suit.name} : null,
      goggles: goggles ? {id: goggles.id, name: goggles.name} : null,
      title: null,
    },
    assumptions: suit?.assumptions ?? [],
  };
}

export function applyEquipmentBonus(stats, equipment) {
  const resolved = resolveEquipment(equipment);
  if (!resolved) return {...stats};
  const out = {...stats};
  for (const bonus of [resolved.suit?.bonus, resolved.goggles?.bonus]) {
    if (!bonus) continue;
    for (const key of STAT_KEYS) if (bonus[key]) out[key] = (out[key] ?? 0) + bonus[key];
  }
  return out;
}
