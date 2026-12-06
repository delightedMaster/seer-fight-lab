// Peak 6v6 Cultivation & Build Archetype System (510 EVs + 3x Holy War α + Suits + Titles + Resistance).
// Designed for Bilevel Co-Evolution:
//   - Inner RL (Entity Transformer) trains over a mixture of builds (build-aware policy)
//   - Outer Co-Evolution optimizes (team_loadout: suit + title) x (per-monster archetype + 55%/18% resistance)
import {buildPresetStats, resolveRacialBases} from '../simulator/stat-presets.mjs';
import {peakResistance, RESISTANCE_CORE_NAMES} from '../simulator/resistance.mjs';

export const SUIT_POOL = ['huangyu_shenlin', 'yingyi_caijue'];
export const TITLE_POOL = ['shenhua', 'xingguang_zhilv', 'xingguang_zhujiuzhe'];
export const GOGGLES_DEFAULT = 'rover_ah';
export const ARCHETYPE_IDS = ['atk_spd', 'atk_hp', 'hp_spd', 'bulk'];
export const CORE_RESIST_NAMES = [...RESISTANCE_CORE_NAMES]; // ['睡眠', '害怕', '疲惫', '麻痹', '冰封', '焚烬']

/** 4 mainstream Peak EV + Nature + 3x Holy War α mintmark templates. */
export const BUILD_ARCHETYPES = {
  atk_spd: {
    id: 'atk_spd',
    name: '攻速流',
    resolve(isPhys) {
      return {
        evs: isPhys ? {atk: 255, spd: 255} : {spAtk: 255, spd: 255},
        natureId: isPhys ? 'jolly' : 'timid',
        mintmarkIds: isPhys
          ? ['dian_alpha', 'dian_alpha', 'dian_alpha']
          : ['jue_alpha', 'jue_alpha', 'jue_alpha'],
      };
    },
  },
  atk_hp: {
    id: 'atk_hp',
    name: '攻体流',
    resolve(isPhys) {
      return {
        evs: isPhys ? {atk: 255, hp: 255} : {spAtk: 255, hp: 255},
        natureId: isPhys ? 'adamant' : 'modest',
        mintmarkIds: isPhys
          ? ['feng_alpha', 'feng_alpha', 'dian_alpha']
          : ['wu_alpha', 'wu_alpha', 'jue_alpha'],
      };
    },
  },
  hp_spd: {
    id: 'hp_spd',
    name: '体速流',
    resolve(isPhys) {
      return {
        evs: {hp: 255, spd: 255},
        natureId: isPhys ? 'jolly' : 'timid',
        mintmarkIds: isPhys
          ? ['dian_alpha', 'dian_alpha', 'dian_alpha']
          : ['jue_alpha', 'jue_alpha', 'jue_alpha'],
      };
    },
  },
  bulk: {
    id: 'bulk',
    name: '盾体流',
    resolve(isPhys) {
      return {
        evs: {hp: 255, def: 128, spDef: 127},
        natureId: isPhys ? 'impish' : 'calm',
        mintmarkIds: isPhys
          ? ['feng_alpha', 'feng_alpha', 'feng_alpha']
          : ['wu_alpha', 'wu_alpha', 'wu_alpha'],
      };
    },
  },
};

/** Sensible per-monster default build archetype when buildMode === 'fixed'. */
const DEFAULT_ARCHETYPE_BY_ID = {
  3673: 'hp_spd', // 艾夏拉
  3788: 'hp_spd', // 混元天尊
  3056: 'bulk',   // 圣甲·盖亚
  3516: 'bulk',   // 混沌地王莱茵哈特
  4946: 'atk_spd', // 万霆神律·雷伊
  4950: 'atk_spd', // 帝皇之戎
  4800: 'atk_spd', // 无极圣武
  4500: 'atk_spd', // 武心婵
  3432: 'atk_spd', // 柯尔霍德
};

export function isPhysicalMonster(monster) {
  const race = resolveRacialBases(monster);
  if (!race) return true;
  return race.Atk >= race.SpAtk;
}

export function defaultArchetypeFor(monsterId) {
  return DEFAULT_ARCHETYPE_BY_ID[monsterId] ?? 'atk_hp';
}

/**
 * Build a complete full-build Peak fighter config (510 EVs + 3x mintmarks + suit + goggles + title + resistance).
 */
export function buildPeakFighterConfig(baseEntry, monster, spec = {}) {
  const isPhys = isPhysicalMonster(monster);
  const archId = BUILD_ARCHETYPES[spec.archetype] ? spec.archetype : defaultArchetypeFor(baseEntry.id);
  const arch = BUILD_ARCHETYPES[archId].resolve(isPhys);
  const suit = spec.suit === undefined ? 'huangyu_shenlin' : spec.suit;
  const title = spec.title === undefined ? 'xingguang_zhilv' : spec.title;
  const goggles = spec.goggles === undefined ? GOGGLES_DEFAULT : spec.goggles;
  const equipment = (suit || goggles || title) ? {suit: suit || null, goggles: goggles || null, title: title || null} : null;

  const stats = buildPresetStats(monster, {
    mode: 'pvp',
    evs: spec.evs ?? arch.evs,
    natureId: spec.natureId ?? arch.natureId,
    mintmarkIds: spec.mintmarkIds ?? arch.mintmarkIds,
    equipment,
  });

  const primaryRes = spec.primaryRes === undefined ? '睡眠' : spec.primaryRes;
  const secondaryRes = spec.secondaryRes === undefined ? '疲惫' : spec.secondaryRes;
  const resistance = spec.resistance === null
    ? null
    : peakResistance({
        primary: primaryRes,
        secondary: secondaryRes === primaryRes ? null : secondaryRes,
        fixedPct: spec.fixedPct ?? 35,
        percentPct: spec.percentPct ?? 35,
        critPct: spec.critPct ?? 35,
      });

  return {
    monsterId: baseEntry.id,
    moveIds: baseEntry.moveIds.slice(),
    stats,
    soul: {mode: baseEntry.soulMode ?? 'model', id: baseEntry.soulId},
    ...(equipment ? {equipment} : {}),
    ...(resistance ? {resistance} : {}),
  };
}

function pickWeighted(items, weights, rand) {
  if (!weights || weights.length !== items.length) {
    return items[Math.floor(rand() * items.length)];
  }
  let sum = 0;
  for (const w of weights) sum += Math.max(0, w);
  if (!(sum > 0)) return items[Math.floor(rand() * items.length)];
  let r = rand() * sum;
  for (let i = 0; i < items.length; i++) {
    r -= Math.max(0, weights[i]);
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/**
 * Sample a team-level loadout (shared suit + title) and per-monster (archetype + 55%/18% resistance).
 * Optional `profile` JSON (from outer co-evolution) biases sampling toward the evolving meta distribution.
 */
export function sampleTeamBuildConfigs(roster, teamIndices, rand, profile = null) {
  const suit = pickWeighted(SUIT_POOL, profile?.suitWeights, rand);
  const title = pickWeighted(TITLE_POOL, profile?.titleWeights, rand);
  return teamIndices.map(idx => {
    const entry = roster[idx];
    const monProf = profile?.perMonster?.[String(entry.id)];
    const archetype = pickWeighted(ARCHETYPE_IDS, monProf?.archetypeWeights, rand);
    const primaryRes = pickWeighted(CORE_RESIST_NAMES, monProf?.primaryResWeights ?? profile?.primaryResWeights, rand);
    const secPool = CORE_RESIST_NAMES.filter(n => n !== primaryRes);
    const secondaryRes = secPool[Math.floor(rand() * secPool.length)];
    return buildPeakFighterConfig(entry, entry.monster, {
      suit,
      title,
      goggles: GOGGLES_DEFAULT,
      archetype,
      primaryRes,
      secondaryRes,
    });
  });
}
