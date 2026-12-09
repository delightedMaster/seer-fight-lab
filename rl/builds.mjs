// Peak 6v6 Cultivation & Build Archetype System (510 EVs + 3x Holy War α + Suits + Titles + Resistance).
// Designed for Bilevel Co-Evolution:
//   - Inner RL (Entity Transformer) trains over a mixture of builds (build-aware policy)
//   - Outer Co-Evolution optimizes (team_loadout: suit + title) x (per-monster archetype + 55%/18% resistance)
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildPresetStats, resolveRacialBases, resolveAwakenedMonster} from '../simulator/stat-presets.mjs';
import {peakResistance, RESISTANCE_CORE_NAMES} from '../simulator/resistance.mjs';
import {defaultCharacteristicFor} from '../simulator/equipment/index.mjs';

const DEFAULT_LOADOUT_PRESETS_PATH = fileURLToPath(new URL('./loadout-presets-30p.json', import.meta.url));
let _cachedLoadoutPresets = undefined;

/** Lazily load 1v1 pre-screened per-monster Skill Stone & Gem presets if available. */
export function loadLoadoutPresets(customPath = DEFAULT_LOADOUT_PRESETS_PATH) {
  if (customPath === DEFAULT_LOADOUT_PRESETS_PATH && _cachedLoadoutPresets !== undefined) {
    return _cachedLoadoutPresets;
  }
  let parsed = null;
  try {
    if (customPath && fs.existsSync(customPath)) {
      const raw = JSON.parse(fs.readFileSync(customPath, 'utf8'));
      const byId = {};
      for (const m of raw?.monsters || []) {
        if (m?.monsterId != null) byId[String(m.monsterId)] = m;
      }
      parsed = {raw, byId};
    }
  } catch {
    parsed = null;
  }
  if (customPath === DEFAULT_LOADOUT_PRESETS_PATH) _cachedLoadoutPresets = parsed;
  return parsed;
}

/** Sanitize a gem binding map against the fighter's active regular moveIds (slots 0..3, max 3 gems). */
export function sanitizeGemsForMoveIds(gems, moveIds) {
  if (!gems || typeof gems !== 'object') return null;
  const regSet = new Set((moveIds || []).slice(0, 4).map(Number));
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(gems)) {
    if (count >= 3) break;
    const mid = Number(k);
    const gid = Number(v);
    if (!regSet.has(mid) || !Number.isInteger(gid) || gid <= 0) continue;
    out[mid] = gid;
    count++;
  }
  return count > 0 ? out : null;
}

export const SUIT_POOL = ['chenxi_zhixing', 'yingyi_caijue'];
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
  4126: 'atk_spd', // 乌拉诺斯（极速爆攻，神王血契按面板速度70%结算）
  4712: 'bulk',   // 龙琰（盾体/慢速盾体）
  3741: 'bulk',   // 上古魔尊·库贝萨（盾体流）
  4971: 'hp_spd', // 黄月英（体速/盾速流）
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
  const isAdv = spec.isAdv ?? baseEntry.isAdv;
  const statsMonster = resolveAwakenedMonster(monster, {
    isAdv,
    soulId: spec.soulId ?? baseEntry.soulId,
    awakenDetails: spec.awakenDetails,
  });
  const isPhys = isPhysicalMonster(statsMonster);
  const archId = BUILD_ARCHETYPES[spec.archetype] ? spec.archetype : defaultArchetypeFor(baseEntry.id);
  const arch = BUILD_ARCHETYPES[archId].resolve(isPhys);
  const moveIds = Array.isArray(spec.moveIds) && [4, 5].includes(spec.moveIds.length)
    ? spec.moveIds.slice()
    : baseEntry.moveIds.slice();
  const suit = spec.suit === undefined ? 'chenxi_zhixing' : spec.suit;
  const title = spec.title === undefined ? 'xingguang_zhilv' : spec.title;
  const goggles = spec.goggles === undefined ? GOGGLES_DEFAULT : spec.goggles;
  const gems = sanitizeGemsForMoveIds(spec.gems, moveIds);
  const equipment = (suit || goggles || title || gems)
    ? {
        suit: suit || null,
        goggles: goggles || null,
        title: title || null,
        ...(gems ? {gems} : {}),
      }
    : null;

  const stats = buildPresetStats(statsMonster, {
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

  const characteristic = spec.characteristic !== undefined
    ? spec.characteristic
    : defaultCharacteristicFor(baseEntry.id);

  return {
    monsterId: baseEntry.id,
    moveIds,
    stats,
    soul: {mode: baseEntry.soulMode ?? 'model', id: baseEntry.soulId},
    ...(isAdv != null ? {isAdv} : {}),
    ...(equipment ? {equipment} : {}),
    ...(resistance ? {resistance} : {}),
    ...(characteristic ? {characteristic} : {}),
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
  const presets = loadLoadoutPresets();
  return teamIndices.map(idx => {
    const entry = roster[idx];
    const key = String(entry.id);
    const monProf = profile?.perMonster?.[key];
    const monPreset = presets?.byId?.[key];
    const archetype = pickWeighted(ARCHETYPE_IDS, monProf?.archetypeWeights, rand);
    const primaryRes = pickWeighted(CORE_RESIST_NAMES, monProf?.primaryResWeights ?? profile?.primaryResWeights, rand);
    const secPool = CORE_RESIST_NAMES.filter(n => n !== primaryRes);
    const secondaryRes = secPool[Math.floor(rand() * secPool.length)];

    // Optional Skill Stone variant & Gem preset sampling (from evolved build_profile or 1v1 loadout-presets)
    const stoneVariants = monProf?.stoneVariants ?? monPreset?.stoneVariants ?? null;
    const stoneChoice = stoneVariants?.length
      ? pickWeighted(stoneVariants, monProf?.stoneWeights, rand)
      : null;
    const moveIds = stoneChoice?.moveIds ?? entry.moveIds;

    const gemPresets = monProf?.gemPresets ?? monPreset?.gemPresets ?? null;
    const gemChoice = gemPresets?.length
      ? pickWeighted(gemPresets, monProf?.gemWeights, rand)
      : null;
    const gems = gemChoice?.gems ?? null;

    return buildPeakFighterConfig(entry, entry.monster, {
      suit,
      title,
      goggles: GOGGLES_DEFAULT,
      archetype,
      primaryRes,
      secondaryRes,
      moveIds,
      gems,
    });
  });
}
