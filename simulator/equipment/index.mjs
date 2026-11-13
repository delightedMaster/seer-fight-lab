/**
 * Equipment config: {suit, goggles, title, gems}.
 * Title is reserved and ignored. Goggles are stat-only. Suits may also compile traits.
 * `gems` optionally binds one gem ID to each regular move ID: { [moveId]: gemId }.
 */
import {gogglesById} from './goggles.mjs';
import {suitById} from './suits.mjs';
import {gemById, GEM_MI_ZHOU} from './gems.mjs';

export {GOGGLES, gogglesById, listGoggles} from './goggles.mjs';
export {
  SUITS, suitById, listSuits,
  HUANGYU_RETALIATION, HUANGYU_BOOST_PCT, HUANGYU_OPENING_HEAL_FRACTION, HUANGYU_QUIET_PERCENT, HUANGYU_FIRST_ROUND,
  HUANGYU_ASSUMPTIONS,
} from './suits.mjs';
export {
  DEFAULT_GEMS,
  GEM_POWER_BONUS, GEM_NI_MING, GEM_JI_FENG, GEM_XUN_LEI,
  GEM_ZHEN_MU, GEM_MI_ZHOU, GEM_PP_KEEP,
  gemById, listGems, listGemFamilies, resolveGemEffects,
} from './gems.mjs';

const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'spd'];

function readGems(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('宝石配置无效');
  const gems = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (v == null || v === '') continue;
    const moveId = Number(k);
    const gemId = Number(v);
    if (!Number.isInteger(moveId) || moveId <= 0) throw Error('宝石绑定的技能编号无效');
    if (!Number.isInteger(gemId) || gemId <= 0) throw Error('刻印宝石编号无效');
    gems[moveId] = gemId;
    count++;
  }
  return count ? gems : null;
}

export function readEquipment(equipment) {
  if (equipment == null) return {suit: null, goggles: null, title: null};
  if (typeof equipment !== 'object' || Array.isArray(equipment)) throw Error('装备配置无效');
  const suit = equipment.suit ?? null;
  const goggles = equipment.goggles ?? null;
  const title = equipment.title ?? null;
  if (suit != null && typeof suit !== 'string') throw Error('套装编号无效');
  if (goggles != null && typeof goggles !== 'string') throw Error('目镜编号无效');
  if (title != null && typeof title !== 'string') throw Error('称号编号无效');
  const gems = readGems(equipment.gems);
  return gems
    ? {suit: suit || null, goggles: goggles || null, title: title || null, gems}
    : {suit: suit || null, goggles: goggles || null, title: title || null};
}

/** Active suit/goggles/gems, or null when empty. A reserved title alone changes nothing. */
export function resolveEquipment(equipment, data) {
  const spec = readEquipment(equipment);
  const suit = spec.suit ? suitById(spec.suit) : null;
  const goggles = spec.goggles ? gogglesById(spec.goggles) : null;
  let gems = null;
  let gemsMeta = null;
  const gemAssumptions = [];
  if (spec.gems) {
    gems = {};
    gemsMeta = {};
    for (const [moveKey, gemId] of Object.entries(spec.gems)) {
      const resolved = gemById(gemId, data?.gems);
      if (!resolved) throw Error(`刻印宝石 ${gemId} 不存在`);
      gems[moveKey] = resolved;
      gemsMeta[moveKey] = {id: resolved.id, name: resolved.name, category: resolved.category, lv: resolved.lv};
      if (resolved.skillEffects.some(e => GEM_MI_ZHOU[e.id] != null) && !gemAssumptions.length) {
        gemAssumptions.push('秘咒宝石的忽略异常抗性部分尚未建模（引擎暂未接入异常抗性）。');
      }
    }
  }
  if (!suit && !goggles && !gems) return null;
  return {
    spec,
    suit,
    goggles,
    gems,
    rules: suit?.rules ?? [],
    meta: {
      suit: suit ? {id: suit.id, name: suit.name} : null,
      goggles: goggles ? {id: goggles.id, name: goggles.name} : null,
      title: null,
      ...(gemsMeta ? {gems: gemsMeta} : {}),
    },
    assumptions: [...(suit?.assumptions ?? []), ...gemAssumptions],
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
