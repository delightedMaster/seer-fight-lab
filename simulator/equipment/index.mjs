/**
 * Equipment config: {suit, goggles, title, gems}.
 * Title is reserved and ignored. Goggles are stat-only. Suits may also compile traits.
 * `gems` optionally binds one gem ID to each regular move ID: { [moveId]: gemId }.
 */
import {gogglesById} from './goggles.mjs';
import {suitById} from './suits.mjs';
import {titleById} from './titles.mjs';
import {gemById, GEM_MI_ZHOU} from './gems.mjs';

export {GOGGLES, gogglesById, listGoggles} from './goggles.mjs';
export {TITLES, titleById, listTitles} from './titles.mjs';
export {
  SUITS, SELECTABLE_SUIT_IDS, suitById, listSuits,
  HUANGYU_RETALIATION, HUANGYU_BOOST_PCT, HUANGYU_OPENING_HEAL_FRACTION, HUANGYU_QUIET_PERCENT, HUANGYU_FIRST_ROUND,
  HUANGYU_ASSUMPTIONS,
  YINGYI_BASE_OUTGOING_PCT, YINGYI_BARRIER_STEP_LOSS_PCT, YINGYI_BARRIER_PER_STEP, YINGYI_BARRIER_MAX,
  YINGYI_BARRIER_BOOST_STEP, YINGYI_BARRIER_BOOST_PCT, YINGYI_BARRIER_BOOST_MAX_PCT,
  YINGYI_PINK_REDUCE_BASE, YINGYI_PINK_REDUCE_STEP_LOSS, YINGYI_PINK_REDUCE_STEP_PCT, YINGYI_PINK_REDUCE_MAX,
  CHENXI_IGNORE_FOE_SPD, CHENXI_OUTGOING_BASE_PCT, CHENXI_OUTGOING_HIGH_PCT,
  CHENXI_FIXED_BASE, CHENXI_FIXED_HIGH,
  CHENXI_INCOMING_BASE_PCT, CHENXI_INCOMING_LOW_PCT,
  CHENXI_HEAL_BASE, CHENXI_HEAL_LOW, CHENXI_ASSUMPTIONS,
} from './suits.mjs';
export {
  DEFAULT_GEMS,
  GEM_POWER_BONUS, GEM_NI_MING, GEM_JI_FENG, GEM_XUN_LEI,
  GEM_ZHEN_MU, GEM_MI_ZHOU, GEM_PP_KEEP,
  GEM_GEN2_CONTROL_EFFECT_ID, isGen2ControlGemEffect,
  gemById, listGems, listGemFamilies, resolveGemEffects,
} from './gems.mjs';
export {
  MOVE_STONE_ID_BASE, MOVE_STONE_ID_MAX,
  PEAK_SKILL_STONE_KEYS, PEAK_SKILL_STONES,
  isMoveStoneMoveId, encodeMoveStoneMoveId, decodeMoveStoneMoveId,
  listMoveStones, resolveMoveStoneMove, moveStoneIdForMonster, buildStoneMoveVariants,
} from './move-stones.mjs';
export {
  CHARACTERISTICS, FIXED_CHARACTERISTICS_36P,
  characteristicById, listCharacteristics, defaultCharacteristicFor,
  characteristicHardnessMul, characteristicOffenseMul, characteristicAccuracyMul,
  hasDs001Turbulence, hasDs001ResonanceMatch, isDs001ComputeLimited, isDs001ResonanceBlocked, effectiveCharacteristicChance,
} from './characteristics.mjs';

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

/** Active suit/goggles/title/gems, or null when empty. */
export function resolveEquipment(equipment, data) {
  const spec = readEquipment(equipment);
  const suit = spec.suit ? suitById(spec.suit) : null;
  const goggles = spec.goggles ? gogglesById(spec.goggles) : null;
  const title = spec.title ? titleById(spec.title) : null;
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
        gemAssumptions.push('秘咒宝石在防守方配置抗性时会按等级扣减对应异常抗性。');
      }
    }
  }
  if (!suit && !goggles && !title && !gems) return null;
  return {
    spec,
    suit,
    goggles,
    title,
    gems,
    rules: suit?.rules ?? [],
    meta: {
      suit: suit ? {id: suit.id, name: suit.name} : null,
      goggles: goggles ? {id: goggles.id, name: goggles.name} : null,
      title: title ? {id: title.id, name: title.name} : null,
      ...(gemsMeta ? {gems: gemsMeta} : {}),
    },
    assumptions: [...(suit?.assumptions ?? []), ...gemAssumptions],
  };
}

export function applyEquipmentBonus(stats, equipment) {
  const resolved = resolveEquipment(equipment);
  if (!resolved) return {...stats};
  const out = {...stats};
  for (const bonus of [resolved.suit?.bonus, resolved.goggles?.bonus, resolved.title?.bonus]) {
    if (!bonus) continue;
    for (const key of STAT_KEYS) if (bonus[key]) out[key] = (out[key] ?? 0) + bonus[key];
  }
  return out;
}
