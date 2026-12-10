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
          ? ['jie_alpha', 'jie_alpha', 'jie_alpha']
          : ['zhen_alpha', 'zhen_alpha', 'zhen_alpha'],
      };
    },
  },
  // ---- Special monster-exclusive archetypes ----
  press_def: {
    id: 'press_def',
    name: '压防攻体流',
    resolve() {
      return {
        evs: {atk: 255, hp: 255},
        natureId: 'adamant',
        mintmarkIds: ['heng_juren_alpha', 'heng_juren_alpha', 'heng_juren_alpha'],
        critPct: 0,
      };
    },
  },
  star_spec_bulk: {
    id: 'star_spec_bulk',
    name: '特攻三无限盾体',
    resolve() {
      return {
        evs: {hp: 255, def: 128, spDef: 127},
        natureId: 'quiet',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  star_phys_bulk: {
    id: 'star_phys_bulk',
    name: '物攻三无限盾体',
    resolve() {
      return {
        evs: {hp: 255, def: 128, spDef: 127},
        natureId: 'brave',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  star_pure_bulk: {
    id: 'star_pure_bulk',
    name: '狂妄纯盾体',
    resolve() {
      return {
        evs: {hp: 255, def: 128, spDef: 127},
        natureId: 'sassy',
        mintmarkIds: ['zhen_alpha', 'zhen_alpha', 'zhen_alpha'],
      };
    },
  },
  gaia4947_atk_hp: {
    id: 'gaia4947_atk_hp',
    name: '战魂专属攻体流',
    resolve() {
      return {
        evs: {atk: 255, hp: 255},
        natureId: 'adamant',
        mintmarkIds: ['zhanhun_gaia_exc', 'feng_alpha', 'feng_alpha'],
      };
    },
  },
  gaia4947_atk_spd: {
    id: 'gaia4947_atk_spd',
    name: '战魂专属攻速流',
    resolve() {
      return {
        evs: {atk: 255, spd: 255},
        natureId: 'jolly',
        mintmarkIds: ['zhanhun_gaia_exc', 'dian_alpha', 'dian_alpha'],
      };
    },
  },
  wuwei_sum: {
    id: 'wuwei_sum',
    name: '无为总和三无限流',
    resolve() {
      return {
        evs: {atk: 252, hp: 252, def: 4},
        natureId: 'adamant',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  suojie_atk_bulk: {
    id: 'suojie_atk_bulk',
    name: '灵巢攻盾体',
    resolve() {
      return {
        evs: {spAtk: 252, hp: 252, def: 4},
        natureId: 'modest',
        mintmarkIds: ['zhen_alpha', 'zhen_alpha', 'wu_alpha'],
      };
    },
  },
  soren_atk_hp: {
    id: 'soren_atk_hp',
    name: '索伦森专属攻体',
    resolve() {
      return {
        evs: {spAtk: 254, hp: 252, spd: 4},
        natureId: 'modest',
        mintmarkIds: ['soren_exc', 'wu_alpha', 'wu_alpha'],
      };
    },
  },
  moruier_atk_bulk: {
    id: 'moruier_atk_bulk',
    name: '草王攻盾三阵',
    resolve() {
      return {
        evs: {spAtk: 254, hp: 252, spd: 4},
        natureId: 'modest',
        mintmarkIds: ['zhen_alpha', 'zhen_alpha', 'zhen_alpha'],
      };
    },
  },
  zhaoyun_atk_hp: {
    id: 'zhaoyun_atk_hp',
    name: '赵云固执爆攻体',
    resolve() {
      return {
        evs: {atk: 252, hp: 252, spd: 4},
        natureId: 'adamant',
        mintmarkIds: ['feng_alpha', 'feng_alpha', 'dian_alpha'],
      };
    },
  },
  sate_odd_hp: {
    id: 'sate_odd_hp',
    name: '萨特奇数体攻体',
    resolve() {
      return {
        evs: {spAtk: 252, hp: 248, spd: 10},
        natureId: 'modest',
        mintmarkIds: ['wu_alpha', 'wu_alpha', 'jue_alpha'],
      };
    },
  },
};

/** Per-monster archetype whitelist overrides; unlisted monsters use the 4 standard `ARCHETYPE_IDS`. */
export const ALLOWED_ARCHETYPES_BY_ID = Object.freeze({
  3056: Object.freeze(['press_def']),                                       // 圣甲·盖亚（锁定压防攻体流）
  3637: Object.freeze(['press_def']),                                       // 不灭地威·萨瑞卡（锁定压防攻体流）
  4677: Object.freeze(['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']), // 星辰万象·天启星魂（专属3流派池）
  4947: Object.freeze(['gaia4947_atk_hp', 'gaia4947_atk_spd', 'bulk']),     // 不灭战魂·盖亚（专属刻印攻体/攻速/盾体）
  4661: Object.freeze(['wuwei_sum']),                                       // 无为觉者（最大化六维总和三无限流）
  4599: Object.freeze(['suojie_atk_bulk']),                                 // 灵巢之主·索杰德尔（灵巢攻盾体）
  3414: Object.freeze(['soren_atk_hp']),                                    // 混沌魔君索伦森（索伦森专属攻体）
  3613: Object.freeze(['moruier_atk_bulk']),                                // 芳馨·茉蕊儿觉醒（草王攻盾三阵）
  4421: Object.freeze(['zhaoyun_atk_hp']),                                  // 赤胆游龙·赵云（赵云固执爆攻体）
  4354: Object.freeze(['sate_odd_hp']),                                     // 狂沙之主·萨特进阶（萨特奇数体攻体）
  4554: Object.freeze(['bulk']),                                            // 圣谕邪魇（标准盾体流）
});

export function allowedArchetypesFor(monsterId) {
  const custom = ALLOWED_ARCHETYPES_BY_ID[Number(monsterId)];
  return custom ? [...custom] : [...ARCHETYPE_IDS];
}

/**
 * Per-monster fixed Peak resistance overrides (used in both fixed & random build sampling).
 * Ideal for sparring-pool monsters or specialized builds that should not waste build-search dims.
 */
export const FIXED_RESISTANCE_BY_ID = Object.freeze({
  4661: Object.freeze({primary: '疲惫', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 无为觉者（满35三伤抗 + 主疲惫55%/副害怕18%）
  4947: Object.freeze({primary: '害怕', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 不灭战魂·盖亚（满35三伤抗 + 主害怕55%/副疲惫18%）
  4599: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 灵巢之主·索杰德尔（满35三伤抗 + 主睡眠55%/副害怕18%）
  3414: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 混沌魔君索伦森（满35三伤抗 + 主睡眠55%/副疲惫18%）
  3613: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 芳馨·茉蕊儿觉醒（满35三伤抗 + 主睡眠55%/副害怕18%）
  4421: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 赤胆游龙·赵云（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4354: Object.freeze({primary: '疲惫', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 狂沙之主·萨特进阶（满35三伤抗 + 主疲惫55%/副害怕18%）
  4554: Object.freeze({primary: '疲惫', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}), // 圣谕邪魇（满35三伤抗 + 主疲惫55%/副睡眠18%）
});

export function fixedResistanceFor(monsterId) {
  const custom = FIXED_RESISTANCE_BY_ID[Number(monsterId)];
  return custom ? {...custom} : null;
}

/** Sensible per-monster default build archetype when buildMode === 'fixed'. */
const DEFAULT_ARCHETYPE_BY_ID = {
  3673: 'hp_spd',         // 艾夏拉
  3788: 'hp_spd',         // 混元天尊
  3056: 'press_def',      // 圣甲·盖亚（压双防攻体）
  3637: 'press_def',      // 不灭地威·萨瑞卡（压双防攻体）
  4677: 'star_spec_bulk', // 星辰万象·天启星魂（特攻三无限盾体；3专属流派均参与random/进化）
  3516: 'bulk',           // 混沌地王莱茵哈特
  4946: 'atk_spd',        // 万霆神律·雷伊
  4950: 'atk_spd',        // 帝皇之戎
  4800: 'atk_spd',        // 无极圣武
  4500: 'atk_spd',        // 武心婵
  3432: 'atk_spd',        // 柯尔霍德
  4126: 'atk_spd',        // 乌拉诺斯（极速爆攻，神王血契按面板速度70%结算）
  4712: 'bulk',           // 龙琰（盾体/慢速盾体）
  3741: 'bulk',           // 上古魔尊·库贝萨（盾体流）
  4971: 'hp_spd',         // 黄月英（体速/盾速流）
  4947: 'gaia4947_atk_hp',// 不灭战魂·盖亚（固执攻体 + 专属全能刻印）
  4661: 'wuwei_sum',      // 无为觉者（固执252攻252体4防 + 三无限α卷总和）
  4599: 'suojie_atk_bulk',// 灵巢之主·索杰德尔（灵巢攻盾体）
  3414: 'soren_atk_hp',   // 混沌魔君索伦森（索伦森专属攻体）
  3613: 'moruier_atk_bulk',// 芳馨·茉蕊儿觉醒（草王攻盾三阵）
  4421: 'zhaoyun_atk_hp', // 赤胆游龙·赵云（赵云固执爆攻体）
  4354: 'sate_odd_hp',    // 狂沙之主·萨特进阶（萨特奇数体攻体）
  4554: 'bulk',           // 圣谕邪魇（淘气盾体 + 三圣战之界α）
};

export function isPhysicalMonster(monster) {
  const race = resolveRacialBases(monster);
  if (!race) return true;
  return race.Atk >= race.SpAtk;
}

export function defaultArchetypeFor(monsterId) {
  return DEFAULT_ARCHETYPE_BY_ID[Number(monsterId)] ?? 'atk_hp';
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
  const allowed = allowedArchetypesFor(baseEntry.id);
  const archId = (spec.archetype && BUILD_ARCHETYPES[spec.archetype] && allowed.includes(spec.archetype))
    ? spec.archetype
    : defaultArchetypeFor(baseEntry.id);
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

  const monNumId = Number(baseEntry.id);
  const fixedRes = FIXED_RESISTANCE_BY_ID[monNumId] ?? null;
  const primaryRes = spec.primaryRes === undefined ? (fixedRes?.primary ?? '睡眠') : spec.primaryRes;
  const secondaryRes = spec.secondaryRes === undefined ? (fixedRes?.secondary ?? '疲惫') : spec.secondaryRes;
  const defaultCritPct = (archId === 'press_def' || arch.critPct === 0 || monNumId === 3056 || monNumId === 3637)
    ? 0
    : (fixedRes?.critPct ?? 35);
  const resistance = spec.resistance === null
    ? null
    : peakResistance({
        primary: primaryRes,
        secondary: secondaryRes === primaryRes ? null : secondaryRes,
        fixedPct: spec.fixedPct ?? fixedRes?.fixedPct ?? 35,
        percentPct: spec.percentPct ?? fixedRes?.percentPct ?? 35,
        critPct: spec.critPct ?? defaultCritPct,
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

function resolveArchetypeWeights(monProf, allowed) {
  const weights = monProf?.archetypeWeights;
  if (!Array.isArray(weights) || weights.length !== allowed.length) return null;
  if (Array.isArray(monProf.archetypes)) {
    if (monProf.archetypes.length !== allowed.length) return null;
    for (let i = 0; i < allowed.length; i++) {
      if (monProf.archetypes[i] !== allowed[i]) return null;
    }
    return weights;
  }
  // Legacy build_profile (no `archetypes` array): only apply weights when `allowed` matches default ARCHETYPE_IDS.
  if (allowed.length !== ARCHETYPE_IDS.length) return null;
  for (let i = 0; i < ARCHETYPE_IDS.length; i++) {
    if (allowed[i] !== ARCHETYPE_IDS[i]) return null;
  }
  return weights;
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
    const allowed = allowedArchetypesFor(entry.id);
    const archWeights = resolveArchetypeWeights(monProf, allowed);
    const archetype = pickWeighted(allowed, archWeights, rand);
    const fixedRes = fixedResistanceFor(entry.id);
    const primaryRes = fixedRes
      ? fixedRes.primary
      : pickWeighted(CORE_RESIST_NAMES, monProf?.primaryResWeights ?? profile?.primaryResWeights, rand);
    const secPool = CORE_RESIST_NAMES.filter(n => n !== primaryRes);
    const secondaryRes = fixedRes
      ? fixedRes.secondary
      : secPool[Math.floor(rand() * secPool.length)];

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
      ...(fixedRes ? {fixedPct: fixedRes.fixedPct, percentPct: fixedRes.percentPct, critPct: fixedRes.critPct} : {}),
      moveIds,
      gems,
    });
  });
}
