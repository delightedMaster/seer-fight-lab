// Peak 6v6 Cultivation & Build Archetype System (510 EVs + 3x Holy War α + Suits + Titles + Resistance).
// Designed for Bilevel Co-Evolution:
//   - Inner RL (Entity Transformer) trains over a mixture of builds (build-aware policy)
//   - Outer Co-Evolution optimizes (team_loadout: suit + title) x (per-monster archetype + 55%/18% resistance)
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildPresetStats, resolveRacialBases, resolveAwakenedMonster, PEAK_ACCOUNT_BONUS} from '../simulator/stat-presets.mjs';
export {PEAK_ACCOUNT_BONUS};
import {peakResistance, RESISTANCE_CORE_NAMES} from '../simulator/resistance.mjs';
import {defaultCharacteristicFor} from '../simulator/equipment/index.mjs';

const SPIRIT_LOADOUTS_PATH = fileURLToPath(new URL('../simulator/spirit-loadouts.json', import.meta.url));
const SPIRIT_LOADOUTS = JSON.parse(fs.readFileSync(SPIRIT_LOADOUTS_PATH, 'utf8')).spirits ?? {};
const LOADOUT_ENTRIES = Object.values(SPIRIT_LOADOUTS);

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
export const ARCHETYPE_IDS = ['atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk'];
export const CORE_RESIST_NAMES = [...RESISTANCE_CORE_NAMES]; // ['睡眠', '害怕', '疲惫', '麻痹', '冰封', '焚烬']
export const BUILD_MODES = Object.freeze({
  FIXED: 'fixed',
  RANDOM: 'random',
  RESIST_ONLY: 'resist_only',
});

export function normalizeBuildMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === BUILD_MODES.RANDOM) return BUILD_MODES.RANDOM;
  if (m === BUILD_MODES.RESIST_ONLY || m === 'resist-only' || m === 'lock_archetypes') {
    return BUILD_MODES.RESIST_ONLY;
  }
  return BUILD_MODES.FIXED;
}

/** 5 mainstream Peak EV + Nature + 3x Holy War α mintmark templates (2+2+1). */
export const BUILD_ARCHETYPES = {
  atk_spd: {
    id: 'atk_spd',
    name: '攻速三速',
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
  atk_spd_atk: {
    id: 'atk_spd_atk',
    name: '攻速三攻',
    resolve(isPhys) {
      return {
        evs: isPhys ? {atk: 255, spd: 255} : {spAtk: 255, spd: 255},
        natureId: isPhys ? 'adamant' : 'modest',
        mintmarkIds: isPhys
          ? ['feng_alpha', 'feng_alpha', 'feng_alpha']
          : ['wu_alpha', 'wu_alpha', 'wu_alpha'],
      };
    },
  },
  atk_hp: {
    id: 'atk_hp',
    name: '攻体三攻',
    resolve(isPhys) {
      return {
        evs: isPhys ? {atk: 255, hp: 255} : {spAtk: 255, hp: 255},
        natureId: isPhys ? 'adamant' : 'modest',
        mintmarkIds: isPhys
          ? ['feng_alpha', 'feng_alpha', 'feng_alpha']
          : ['wu_alpha', 'wu_alpha', 'wu_alpha'],
      };
    },
  },
  atk_hp_hp: {
    id: 'atk_hp_hp',
    name: '攻体三体',
    resolve(isPhys) {
      return {
        evs: isPhys ? {atk: 255, hp: 255} : {spAtk: 255, hp: 255},
        natureId: isPhys ? 'adamant' : 'modest',
        mintmarkIds: isPhys
          ? ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']
          : ['hong_alpha', 'hong_alpha', 'hong_alpha'],
      };
    },
  },
  bulk: {
    id: 'bulk',
    name: '防体三体',
    resolve(isPhys) {
      return {
        evs: {hp: 254, def: 128, spDef: 128},
        natureId: isPhys ? 'impish' : 'calm',
        mintmarkIds: isPhys
          ? ['yuan_alpha', 'yuan_alpha', 'yuan_alpha']
          : ['hong_alpha', 'hong_alpha', 'hong_alpha'],
      };
    },
  },
  // Legacy compatibility entry (not in ARCHETYPE_IDS standard sampling pool)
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
    name: '战魂攻体流(旧)',
    resolve() {
      return {
        evs: {atk: 255, hp: 255},
        natureId: 'adamant',
        mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha'],
      };
    },
  },
  gaia4947_atk_spd: {
    id: 'gaia4947_atk_spd',
    name: '战魂攻速流(旧)',
    resolve() {
      return {
        evs: {atk: 255, spd: 255},
        natureId: 'jolly',
        mintmarkIds: ['dian_alpha', 'dian_alpha', 'dian_alpha'],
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
  weiyue_dual_atk: {
    id: 'weiyue_dual_atk',
    name: '卫岳双攻均衡三无限流',
    resolve() {
      return {
        evs: {atk: 200, spAtk: 254, hp: 56},
        natureId: 'lonely',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  suojie_atk_bulk: {
    id: 'suojie_atk_bulk',
    name: '灵巢保守三鸿盾体',
    resolve() {
      return {
        evs: {hp: 254, def: 128, spDef: 128},
        natureId: 'modest',
        mintmarkIds: ['hong_alpha', 'hong_alpha', 'hong_alpha'],
      };
    },
  },
  soren_atk_hp: {
    id: 'soren_atk_hp',
    name: '索伦森攻体(旧)',
    resolve() {
      return {
        evs: {spAtk: 255, hp: 255},
        natureId: 'modest',
        mintmarkIds: ['wu_alpha', 'wu_alpha', 'wu_alpha'],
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
  maluodisi_tree_bulk: {
    id: 'maluodisi_tree_bulk',
    name: '树海三无限盾体',
    resolve() {
      return {
        evs: {hp: 255, def: 128, spDef: 127},
        natureId: 'calm',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  maluodisi_tree_atk: {
    id: 'maluodisi_tree_atk',
    name: '树海三无限攻体',
    resolve() {
      return {
        evs: {spAtk: 255, hp: 255},
        natureId: 'modest',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  mixiuli_atk_hp: {
    id: 'mixiuli_atk_hp',
    name: '米修莉固执攻体',
    resolve() {
      return {
        evs: {atk: 254, hp: 252, spd: 4},
        natureId: 'adamant',
        mintmarkIds: ['feng_alpha', 'feng_alpha', 'dian_alpha'],
      };
    },
  },
  leonida_atk_hp: {
    id: 'leonida_atk_hp',
    name: '古王固执攻体',
    resolve() {
      return {
        evs: {atk: 254, hp: 252, spd: 4},
        natureId: 'adamant',
        mintmarkIds: ['feng_alpha', 'feng_alpha', 'jie_alpha'],
      };
    },
  },
  gelaorui_atk_spd: {
    id: 'gelaorui_atk_spd',
    name: '雷王开朗攻速',
    resolve() {
      return {
        evs: {atk: 255, spd: 255},
        natureId: 'jolly',
        mintmarkIds: ['dian_alpha', 'dian_alpha', 'dian_alpha'],
      };
    },
  },
  tiantang_wuxian_hp: {
    id: 'tiantang_wuxian_hp',
    name: '天堂三无限攻体',
    resolve() {
      return {
        evs: {atk: 254, hp: 252, spd: 4},
        natureId: 'adamant',
        mintmarkIds: ['wuxian_alpha', 'wuxian_alpha', 'wuxian_alpha'],
      };
    },
  },
  wuji_twocorner: {
    id: 'wuji_twocorner',
    name: '无极两角攻体',
    resolve() {
      return {
        evs: {atk: 254, hp: 252, spd: 4},
        natureId: 'adamant',
        mintmarkIds: ['long_yinyong', 'long_yinyong', 'xinghui_xiangban'],
      };
    },
  },
  xuanwu_def: {
    id: 'xuanwu_def',
    name: '玄武纯双防三界',
    resolve() {
      return {
        evs: {def: 254, spDef: 252, hp: 4},
        natureId: 'impish',
        mintmarkIds: ['jie_alpha', 'jie_alpha', 'jie_alpha'],
      };
    },
  },
  xinghuang_shield_bulk: {
    id: 'xinghuang_shield_bulk',
    name: '星皇盾体三界',
    resolve() {
      return {
        evs: {hp: 254, def: 128, spDef: 128},
        natureId: 'impish',
        mintmarkIds: ['jie_alpha', 'jie_alpha', 'jie_alpha'],
      };
    },
  },
  gelaonsi_press_hp: {
    id: 'gelaonsi_press_hp',
    name: '火电压体攻盾',
    resolve() {
      return {
        evs: {atk: 254, def: 128, spDef: 128},
        natureId: 'adamant',
        mintmarkIds: ['yanyue_hua_alpha', 'yanyue_hua_alpha', 'yanyue_hua_alpha'],
      };
    },
  },
};

/**
 * Mechanism-level hard constraints that apply in BOTH `core` and `sparring` pools.
 * Only put true mechanic/exclusive-mintmark requirements here (NOT sparring locks).
 */
export const MECHANIC_CONSTRAINTS_BY_ID = Object.freeze(Object.fromEntries(
  LOADOUT_ENTRIES.map((entry) => {
    const out = {};
    if (entry.build?.allowedArchetypes?.length) out.archetypes = [...entry.build.allowedArchetypes];
    if (entry.build?.constraints) Object.assign(out, entry.build.constraints);
    return Object.keys(out).length ? [Number(entry.id), Object.freeze(out)] : null;
  }).filter(Boolean),
));

/**
 * Sparring-mode single-archetype lock overrides (applied ONLY when `role === 'sparring'` or `buildLock === true`).
 * Sparring monsters unlisted here automatically lock to `[defaultArchetypeFor(id)]`.
 */
export const SPARRING_ARCHETYPE_BY_ID = Object.freeze(Object.fromEntries(
  LOADOUT_ENTRIES.filter((entry) => entry.build?.archetype).map((entry) => [Number(entry.id), entry.build.archetype]),
));

/**
 * Legacy/reference per-monster archetype table (kept for backward compatibility with existing tests).
 * Prefer `allowedArchetypesFor(monsterId, roleOrEntry)` for role-aware resolution.
 */
export const ALLOWED_ARCHETYPES_BY_ID = Object.freeze({
  3056: Object.freeze(['press_def']),                                       // 圣甲·盖亚（锁定压防攻体流）
  3637: Object.freeze(['press_def']),                                       // 不灭地威·萨瑞卡（锁定压防攻体流）
  4677: Object.freeze(['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']), // 星辰万象·天启星魂（专属3流派池）
  4800: Object.freeze(['wuji_twocorner', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']), // 无极圣武（两角攻体 + 标准5套）
  4995: Object.freeze(['bulk']),                                            // 镇世神岳·玄武（标准盾体 bulk）
  3986: Object.freeze(['bulk', 'hp_spd', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp']), // 启灵元神（标准5套 + 体速流分支）
  4947: Object.freeze(['atk_hp']),                                          // 不灭战魂·盖亚（标准攻体三攻：三锋α）
  4661: Object.freeze(['wuwei_sum']),                                       // 无为觉者（最大化六维总和三无限流）
  4599: Object.freeze(['suojie_atk_bulk']),                                 // 灵巢之主·索杰德尔（特殊保守三鸿盾体：254体/128双防 + 三鸿α）
  3414: Object.freeze(['atk_hp']),                                          // 混沌魔君索伦森（标准攻体三攻：三舞α）
  3613: Object.freeze(['atk_hp_hp']),                                       // 芳馨·茉蕊儿觉醒（标准攻体三体：三鸿α）
  4421: Object.freeze(['atk_hp']),                                          // 赤胆游龙·赵云（标准攻体三攻：三锋α）
  4354: Object.freeze(['atk_hp']),                                          // 狂沙之主·萨特进阶（默认/陪练：标准攻体三攻 + 自动奇数最大体力）
  4554: Object.freeze(['bulk']),                                            // 圣谕邪魇（标准防体三体：三渊α）
  3739: Object.freeze(['bulk', 'atk_hp_hp']),                               // 玛洛迪斯（树海高体：标准防体三体 / 攻体三体，均三鸿α）
  4808: Object.freeze(['atk_hp_hp']),                                       // 讳迹·米修莉（标准攻体三体：三渊α）
  4125: Object.freeze(['atk_hp_hp']),                                       // 洪荒·列奥尼达进阶（标准攻体三体：三渊α）
  4004: Object.freeze(['atk_spd']),                                         // 圣光格劳瑞进阶（标准攻速三速：三巅α）
  4444: Object.freeze(['atk_hp_hp']),                                       // 百罗鬼帝（标准攻体三体：三渊α）
  4258: Object.freeze(['atk_hp_hp']),                                       // 环·源进阶（标准攻体三体：三鸿α，保守高体）
  4644: Object.freeze(['atk_hp_hp']),                                       // 克雷弗德（标准攻体三体：三渊α）
  4921: Object.freeze(['atk_hp_hp']),                                       // 天堂极龙兽（标准攻体三体：三渊α）
  4468: Object.freeze(['atk_spd']),                                         // 始皇帝·嬴政（标准攻速三速：三绝α）
  4717: Object.freeze(['atk_hp_hp']),                                       // 原始黑洞·尤纳斯（标准攻体三体：三鸿α）
  4163: Object.freeze(['bulk']),                                            // 逆魂·佩特菲德进阶（标准防体三体：三渊α）
  4749: Object.freeze(['atk_hp']),                                          // 对神兵器肯扎特（标准攻体三攻：三锋α）
  3291: Object.freeze(['xinghuang_shield_bulk']),                           // 瀚宇星皇（星皇盾体三界：三界α）
  4732: Object.freeze(['atk_hp_hp']),                                       // 闪光皮神（标准攻体三体：三渊α）
  4942: Object.freeze(['atk_hp_hp']),                                       // 极度冰凌·阿克希亚（标准攻体三体：三鸿α）
  4586: Object.freeze(['atk_spd']),                                         // 空元行者（标准攻速三速：三绝α）
  3407: Object.freeze(['gelaonsi_press_hp']),                               // 格劳恩斯觉醒（火电压体攻盾：三偃月之华α）
  4622: Object.freeze(['atk_hp_hp']),                                       // 希拓（标准攻体三体：三渊α）
  4761: Object.freeze(['bulk']),                                            // 琉梦（标准防体三体：三鸿α）
});

/** Whether a roster entry or role has its build locked (sparring defaults to locked, core defaults to trainable). */
export function isBuildLocked(roleOrEntry = 'core') {
  if (roleOrEntry && typeof roleOrEntry === 'object') {
    if (roleOrEntry.buildLock === true) return true;
    if (roleOrEntry.buildLock === false) return false;
    return String(roleOrEntry.role || '').toLowerCase() === 'sparring';
  }
  return String(roleOrEntry || '').toLowerCase() === 'sparring';
}

export function mechanicConstraintsFor(monsterId) {
  return MECHANIC_CONSTRAINTS_BY_ID[Number(monsterId)] ?? null;
}

export function forbiddenPrimaryResFor(monsterId) {
  const c = mechanicConstraintsFor(monsterId);
  return c?.forbiddenPrimaryRes ? [...c.forbiddenPrimaryRes] : [];
}

export function forbiddenSecondaryResFor(monsterId) {
  const c = mechanicConstraintsFor(monsterId);
  return c?.forbiddenSecondaryRes ? [...c.forbiddenSecondaryRes] : [];
}

/**
 * Role-aware archetype pool:
 *   - Core (trainable): mechanic archetype pool if defined, else the 5 standard `ARCHETYPE_IDS`.
 *   - Sparring (locked): single fixed sparring archetype (or `defaultArchetypeFor(id)`).
 */
export function allowedArchetypesFor(monsterId, roleOrEntry = 'core') {
  const id = Number(monsterId);
  const constraint = MECHANIC_CONSTRAINTS_BY_ID[id];
  if (isBuildLocked(roleOrEntry)) {
    const lockedArch = SPARRING_ARCHETYPE_BY_ID[id] ?? defaultArchetypeFor(id);
    if (constraint?.archetypes && !constraint.archetypes.includes(lockedArch)) {
      return [constraint.archetypes[0]];
    }
    return [lockedArch];
  }
  return constraint?.archetypes ? [...constraint.archetypes] : [...ARCHETYPE_IDS];
}

/**
 * Per-monster curated Peak resistance presets:
 *   - When `role === 'sparring'` (locked): strictly enforced in both fixed & random sampling.
 *   - When `role === 'core'` (trainable): used only as default in `fixed` mode; unlocked for random/co-evolution!
 */
export const FIXED_RESISTANCE_BY_ID = Object.freeze(Object.fromEntries(
  LOADOUT_ENTRIES.filter((entry) => entry.resistance).map((entry) => [Number(entry.id), Object.freeze({...entry.resistance})]),
));

/**
 * Per-monster curated fixed gem bindings (regular move slots 0..3, max 3 gems).
 * Applied automatically in `buildPeakFighterConfig` when `spec.gems === undefined`.
 */
export const FIXED_GEMS_BY_ID = Object.freeze(Object.fromEntries(
  LOADOUT_ENTRIES.filter((entry) => entry.gems && Object.keys(entry.gems).length).map((entry) => [Number(entry.id), Object.freeze({...entry.gems})]),
));

/**
 * Role-aware fixed gem resolver:
 *   - Core (trainable): returns `null` so gem presets remain freely sampled/evolved.
 *   - Sparring (locked): returns curated gem bindings from `FIXED_GEMS_BY_ID`, or `null` if none.
 */
export function fixedGemsFor(monsterId, roleOrEntry = 'sparring') {
  const id = Number(monsterId);
  if (!isBuildLocked(roleOrEntry)) return null;
  const custom = FIXED_GEMS_BY_ID[id];
  return custom ? {...custom} : null;
}

/**
 * Role-aware fixed resistance resolver:
 *   - Core (trainable): returns `null` so primary/secondary resistances are freely sampled & evolved.
 *   - Sparring (locked): returns curated preset from `FIXED_RESISTANCE_BY_ID`, or a standard 睡眠/害怕 fallback.
 */
export function fixedResistanceFor(monsterId, roleOrEntry = 'sparring') {
  const id = Number(monsterId);
  if (!isBuildLocked(roleOrEntry)) return null;
  const custom = FIXED_RESISTANCE_BY_ID[id];
  if (custom) return {...custom};
  const constraint = MECHANIC_CONSTRAINTS_BY_ID[id];
  const forbidPrim = new Set(constraint?.forbiddenPrimaryRes ?? []);
  const forbidSec = new Set(constraint?.forbiddenSecondaryRes ?? []);
  const primary = CORE_RESIST_NAMES.find(n => !forbidPrim.has(n)) ?? '睡眠';
  const secondary = CORE_RESIST_NAMES.find(n => n !== primary && !forbidSec.has(n)) ?? '疲惫';
  return {
    primary,
    secondary,
    fixedPct: 35,
    percentPct: 35,
    critPct: constraint?.critPct ?? 35,
  };
}

export function allowedPrimaryResFor(monsterId, roleOrEntry = 'core') {
  const lockedRes = fixedResistanceFor(monsterId, roleOrEntry);
  if (lockedRes) return [lockedRes.primary];
  const forbid = new Set(forbiddenPrimaryResFor(monsterId));
  return CORE_RESIST_NAMES.filter(n => !forbid.has(n));
}

/** Sensible per-monster default build archetype when buildMode === 'fixed'. */
const DEFAULT_ARCHETYPE_BY_ID = Object.freeze(Object.fromEntries(
  LOADOUT_ENTRIES.filter((entry) => entry.build?.archetype).map((entry) => [Number(entry.id), entry.build.archetype]),
));

export function isPhysicalMonster(monster) {
  const race = resolveRacialBases(monster);
  if (!race) return true;
  return race.Atk >= race.SpAtk;
}

export function defaultArchetypeFor(monsterId) {
  return DEFAULT_ARCHETYPE_BY_ID[Number(monsterId)] ?? 'atk_hp';
}

/** Curated default EV/nature/mintmark archetype constrained to the monster's legal archetype pool. */
export function defaultOrAllowedArchetypeFor(monsterId, roleOrEntry = 'core') {
  const allowed = allowedArchetypesFor(monsterId, roleOrEntry);
  const def = defaultArchetypeFor(monsterId);
  return allowed.includes(def) ? def : allowed[0];
}

/** Adjust HP EVs by +-4 (keeping total EVs <= 510 and minimal/zero stat loss) so Lv.100 max HP is odd. */
function adjustEvsForOddHp(baseEvs) {
  const evs = {...baseEvs};
  const hpEv = Number(evs.hp ?? 0);
  if (hpEv >= 4) {
    // Move 4 EVs from HP (-1 maxHP) to spd/def without exceeding 255
    const nextHp = hpEv >= 252 ? 248 : hpEv - 4;
    const freed = hpEv - nextHp;
    evs.hp = nextHp;
    for (const k of ['spd', 'def', 'spDef', 'spAtk', 'atk']) {
      if ((evs[k] ?? 0) + freed <= 255) {
        evs[k] = (evs[k] ?? 0) + freed;
        break;
      }
    }
    return evs;
  }
  // hpEv < 4 (e.g. atk_spd with 255/255): trim 255 -> 252 (0 stat loss at Lv.100!) to free 4 EVs for HP (+1 maxHP)
  let total = Object.values(evs).reduce((a, b) => a + (Number(b) || 0), 0);
  const need = Math.max(0, total + 4 - 510);
  if (need > 0) {
    let rem = need;
    for (const k of ['spd', 'atk', 'spAtk', 'def', 'spDef']) {
      const v = Number(evs[k] ?? 0);
      if (v > 252 && rem > 0) {
        const take = Math.min(v - 252, rem);
        evs[k] = v - take;
        rem -= take;
      }
    }
    for (const k of ['def', 'spDef', 'spd', 'atk', 'spAtk']) {
      const v = Number(evs[k] ?? 0);
      if (v >= 4 && rem > 0) {
        const take = Math.min(v, rem);
        evs[k] = v - take;
        rem -= take;
      }
    }
  }
  evs.hp = hpEv + 4;
  return evs;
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
  const monNumId = Number(baseEntry.id);
  const constraint = MECHANIC_CONSTRAINTS_BY_ID[monNumId] ?? null;
  const allowed = allowedArchetypesFor(monNumId, baseEntry);
  const defaultArch = defaultArchetypeFor(monNumId);
  const fallbackArch = allowed.includes(defaultArch) ? defaultArch : allowed[0];
  const archId = (spec.archetype && BUILD_ARCHETYPES[spec.archetype] && allowed.includes(spec.archetype))
    ? spec.archetype
    : fallbackArch;
  const arch = BUILD_ARCHETYPES[archId].resolve(isPhys);
  const moveIds = Array.isArray(spec.moveIds) && [4, 5].includes(spec.moveIds.length)
    ? spec.moveIds.slice()
    : baseEntry.moveIds.slice();
  const suit = spec.suit === undefined ? 'chenxi_zhixing' : spec.suit;
  const title = spec.title === undefined ? 'xingguang_zhilv' : spec.title;
  const goggles = spec.goggles === undefined ? GOGGLES_DEFAULT : spec.goggles;
  const rawGems = spec.gems === undefined ? (FIXED_GEMS_BY_ID[monNumId] ?? null) : spec.gems;
  const gems = sanitizeGemsForMoveIds(rawGems, moveIds);
  const equipment = (suit || goggles || title || gems)
    ? {
        suit: suit || null,
        goggles: goggles || null,
        title: title || null,
        ...(gems ? {gems} : {}),
      }
    : null;

  const accountBonus = spec.accountBonus === undefined ? PEAK_ACCOUNT_BONUS : spec.accountBonus;
  let evs = spec.evs ?? arch.evs;
  let stats = buildPresetStats(statsMonster, {
    mode: 'pvp',
    evs,
    natureId: spec.natureId ?? arch.natureId,
    mintmarkIds: spec.mintmarkIds ?? arch.mintmarkIds,
    equipment,
    accountBonus,
  });
  if (!spec.evs && constraint?.requireOddHp && stats.hp % 2 === 0) {
    evs = adjustEvsForOddHp(evs);
    stats = buildPresetStats(statsMonster, {
      mode: 'pvp',
      evs,
      natureId: spec.natureId ?? arch.natureId,
      mintmarkIds: spec.mintmarkIds ?? arch.mintmarkIds,
      equipment,
      accountBonus,
    });
  }

  const presetRes = FIXED_RESISTANCE_BY_ID[monNumId] ?? null;
  const primaryRes = spec.primaryRes === undefined ? (presetRes?.primary ?? '睡眠') : spec.primaryRes;
  const secondaryRes = spec.secondaryRes === undefined ? (presetRes?.secondary ?? '疲惫') : spec.secondaryRes;
  const tertiaryRes = spec.tertiaryRes !== undefined
    ? spec.tertiaryRes
    : (spec.tertiary !== undefined ? spec.tertiary : (presetRes?.tertiary ?? null));
  const tertiaryPct = spec.tertiaryPct !== undefined ? spec.tertiaryPct : presetRes?.tertiaryPct;
  const defaultCritPct = (archId === 'press_def' || arch.critPct === 0 || constraint?.critPct === 0)
    ? 0
    : (presetRes?.critPct ?? 35);
  const resistance = spec.resistance === null
    ? null
    : peakResistance({
        primary: primaryRes,
        secondary: secondaryRes === primaryRes ? null : secondaryRes,
        ...(tertiaryRes != null && tertiaryRes !== primaryRes && tertiaryRes !== secondaryRes
          ? {tertiary: tertiaryRes}
          : {}),
        ...(tertiaryPct != null ? {tertiaryPct} : {}),
        fixedPct: spec.fixedPct ?? presetRes?.fixedPct ?? 35,
        percentPct: spec.percentPct ?? presetRes?.percentPct ?? 35,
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
 * When `options.lockArchetypes` (or `profile.lockArchetypes`) is true (`--build-mode resist_only`),
 * every monster keeps its curated default EV/nature/mintmark archetype while resistance, suit, and title
 * remain freely sampled & co-evolved.
 */
export function sampleTeamBuildConfigs(roster, teamIndices, rand, profile = null, options = null) {
  const suit = pickWeighted(SUIT_POOL, profile?.suitWeights, rand);
  const title = pickWeighted(TITLE_POOL, profile?.titleWeights, rand);
  const lockArchetypes = Boolean(options?.lockArchetypes ?? profile?.lockArchetypes);
  const presets = loadLoadoutPresets();
  return teamIndices.map(idx => {
    const entry = roster[idx];
    const key = String(entry.id);
    const monProf = profile?.perMonster?.[key];
    const monPreset = presets?.byId?.[key];
    const allowed = allowedArchetypesFor(entry.id, entry);
    const locked = isBuildLocked(entry);
    let archetype;
    if (lockArchetypes) {
      archetype = entry.defaultArchetype && allowed.includes(entry.defaultArchetype)
        ? entry.defaultArchetype
        : defaultOrAllowedArchetypeFor(entry.id, entry);
    } else {
      const archWeights = locked ? null : resolveArchetypeWeights(monProf, allowed);
      archetype = pickWeighted(allowed, archWeights, rand);
    }
    const fixedRes = fixedResistanceFor(entry.id, entry);
    let primaryRes, secondaryRes, tertiaryRes;
    if (fixedRes) {
      primaryRes = fixedRes.primary;
      secondaryRes = fixedRes.secondary;
      tertiaryRes = fixedRes.tertiary ?? null;
    } else {
      const primPool = allowedPrimaryResFor(entry.id, entry);
      const rawWeights = monProf?.primaryResWeights ?? profile?.primaryResWeights;
      const primWeights = Array.isArray(rawWeights) && rawWeights.length === CORE_RESIST_NAMES.length
        ? primPool.map(n => rawWeights[CORE_RESIST_NAMES.indexOf(n)])
        : null;
      primaryRes = pickWeighted(primPool, primWeights, rand);
      const forbidSec = new Set(forbiddenSecondaryResFor(entry.id));
      const secPool = CORE_RESIST_NAMES.filter(n => n !== primaryRes && !forbidSec.has(n));
      secondaryRes = secPool[Math.floor(rand() * secPool.length)];
    }

    // Optional Skill Stone variant & Gem preset sampling (disabled when build is locked for sparring)
    const stoneVariants = locked ? null : (monProf?.stoneVariants ?? monPreset?.stoneVariants ?? null);
    const stoneChoice = stoneVariants?.length
      ? pickWeighted(stoneVariants, monProf?.stoneWeights, rand)
      : null;
    const moveIds = stoneChoice?.moveIds ?? entry.moveIds;

    const gemPresets = locked ? null : (monProf?.gemPresets ?? monPreset?.gemPresets ?? null);
    const gemChoice = gemPresets?.length
      ? pickWeighted(gemPresets, monProf?.gemWeights, rand)
      : null;
    const gems = gemChoice ? (gemChoice.gems ?? null) : undefined;

    return buildPeakFighterConfig(entry, entry.monster, {
      suit,
      title,
      goggles: GOGGLES_DEFAULT,
      archetype,
      primaryRes,
      secondaryRes,
      ...(tertiaryRes != null ? {tertiaryRes} : {}),
      ...(fixedRes ? {
        fixedPct: fixedRes.fixedPct,
        percentPct: fixedRes.percentPct,
        critPct: fixedRes.critPct,
        ...(fixedRes.tertiaryPct != null ? {tertiaryPct: fixedRes.tertiaryPct} : {}),
      } : {}),
      moveIds,
      gems,
    });
  });
}
