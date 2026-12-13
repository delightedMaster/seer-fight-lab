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
export const MECHANIC_CONSTRAINTS_BY_ID = Object.freeze({
  3056: Object.freeze({
    archetypes: Object.freeze(['press_def']),
    critPct: 0,
  }), // 圣甲·盖亚（压防反伤机制刚需）
  3637: Object.freeze({
    archetypes: Object.freeze(['press_def']),
    critPct: 0,
  }), // 不灭地威·萨瑞卡（压防机制刚需）
  4677: Object.freeze({
    archetypes: Object.freeze(['star_spec_bulk', 'star_phys_bulk', 'star_pure_bulk']),
  }), // 星辰万象·天启星魂（专属三无限/低速机制流派池）
  4800: Object.freeze({
    archetypes: Object.freeze(['wuji_twocorner', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']),
  }), // 无极圣武（破例两角攻体 + 5 大标准流派）
  4995: Object.freeze({
    archetypes: Object.freeze(['bulk']),
  }), // 镇世神岳·玄武（标准盾体 bulk）
  3986: Object.freeze({
    archetypes: Object.freeze(['bulk', 'hp_spd', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp']),
  }), // 启灵元神（标准 5 套 + 体速流分支）
  3739: Object.freeze({
    archetypes: Object.freeze(['bulk', 'atk_hp_hp']),
  }), // 玛洛迪斯（树海机制刚需高体力 >= 1000：限定防体三体 / 攻体三体两套三鸿α标准流派）
  4661: Object.freeze({
    archetypes: Object.freeze(['wuwei_sum', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']),
  }), // 无为觉者（进核心池可训练三无限总和流 + 5 大标准流派）
  4599: Object.freeze({
    archetypes: Object.freeze(['suojie_atk_bulk', 'atk_spd', 'atk_spd_atk', 'atk_hp', 'atk_hp_hp', 'bulk']),
  }), // 灵巢之主·索杰德尔（特殊保守三鸿盾体 + 5 大标准流派）
  4354: Object.freeze({
    requireOddHp: true,
  }), // 狂沙之主·萨特进阶（魂印 1/2 血线机制刚需：5 大标准流派均自动微调 EV 保持奇数最大体力）
  4903: Object.freeze({
    requireOddHp: true,
  }), // 帝录天锋（魂印 1/2 血线 + 150 耗半血机制刚需：5 大标准流派均自动微调 EV 保持奇数最大体力）
  4004: Object.freeze({
    forbiddenPrimaryRes: Object.freeze(['麻痹']),
    forbiddenSecondaryRes: Object.freeze(['麻痹']),
  }), // 圣光格劳瑞进阶（切忌抗麻痹）
  3291: Object.freeze({
    archetypes: Object.freeze(['xinghuang_shield_bulk', 'bulk']),
  }), // 瀚宇星皇（盾体三界 / 防体三体）
  3407: Object.freeze({
    archetypes: Object.freeze(['gelaonsi_press_hp']),
    forbiddenPrimaryRes: Object.freeze(['麻痹', '焚烬']),
    forbiddenSecondaryRes: Object.freeze(['麻痹', '焚烬']),
  }), // 格劳恩斯觉醒（火电压体攻盾，切忌抗麻痹/焚烬）
});

/**
 * Sparring-mode single-archetype lock overrides (applied ONLY when `role === 'sparring'` or `buildLock === true`).
 * Sparring monsters unlisted here automatically lock to `[defaultArchetypeFor(id)]`.
 */
export const SPARRING_ARCHETYPE_BY_ID = Object.freeze({
  4995: 'bulk',
  3541: 'atk_spd',
  3740: 'atk_hp_hp',
  13311: 'atk_spd_atk',
  4947: 'atk_hp',
  4661: 'wuwei_sum',
  4599: 'suojie_atk_bulk',
  3414: 'atk_hp',
  3613: 'atk_hp_hp',
  4421: 'atk_hp',
  4354: 'atk_hp',
  4554: 'bulk',
  4808: 'atk_hp_hp',
  4125: 'atk_hp_hp',
  4004: 'atk_spd',
  4444: 'atk_hp_hp',
  4258: 'atk_spd',
  4644: 'atk_hp_hp',
  4921: 'atk_hp_hp',
  4468: 'atk_spd',
  4717: 'atk_hp_hp',
  4163: 'bulk',
  4749: 'atk_hp',
  3291: 'xinghuang_shield_bulk',
  4732: 'atk_hp_hp',
  4942: 'atk_hp_hp',
  4586: 'atk_spd',
  3407: 'gelaonsi_press_hp',
  4622: 'atk_hp_hp',
  4761: 'bulk',
  // Batch 13 陪练池（3 只，结合 2026-12-12 实机抓包校准）
  4358: 'bulk',        // 杰特洛（实机 3/3 场均刷盾体：高双防稳定保双防面板和触发回血）
  3886: 'atk_spd_atk', // 冰魄·柯尔德（实机 2/2 场均刷攻速：抢先手王·苍银之棺凝滞+挂200肃霜）
  3507: 'atk_spd',     // 冥王·苍月影（开朗攻速三影α）
  // Batch 14 陪练池（5 只，结合实战抓包校准）
  4510: 'weiyue_dual_atk', // 卫岳（孤独双攻均衡三无限α：最大化 min(atk,spAtk) 转双防）
  4840: 'atk_spd',         // 霞冠·星礼（胆小攻速三绝α）
  4853: 'atk_spd',         // 梅赫维特（胆小攻速三绝α，1号位灼目天星中切控场）
  4355: 'atk_hp_hp',       // 终末大天使（保守攻体三鸿α，最大化吃月亮/弹伤/宽恕容错）
  4648: 'atk_hp_hp',       // 星光·鲁斯王（固执攻体三元α，最大化100级复活双100%盾罩与克制反杀）
});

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
  4258: Object.freeze(['atk_spd']),                                         // 环·源进阶（标准攻速三速：三绝α）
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
export const FIXED_RESISTANCE_BY_ID = Object.freeze({
  4661: Object.freeze({primary: '疲惫', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 无为觉者（满35三伤抗 + 主疲惫55%/副害怕18%）
  4947: Object.freeze({primary: '害怕', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 不灭战魂·盖亚（满35三伤抗 + 主害怕55%/副疲惫18%）
  4599: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 灵巢之主·索杰德尔（满35三伤抗 + 主睡眠55%/副害怕18%）
  3414: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 混沌魔君索伦森（满35三伤抗 + 主睡眠55%/副疲惫18%）
  3613: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 芳馨·茉蕊儿觉醒（满35三伤抗 + 主睡眠55%/副害怕18%）
  4421: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 赤胆游龙·赵云（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4354: Object.freeze({primary: '疲惫', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 狂沙之主·萨特进阶（默认/陪练：满35三伤抗 + 主疲惫55%/副害怕18%）
  4554: Object.freeze({primary: '疲惫', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}), // 圣谕邪魇（满35三伤抗 + 主疲惫55%/副睡眠18%）
  4808: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 讳迹·米修莉（满35三伤抗 + 主睡眠55%/副害怕18%）
  4125: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 洪荒·列奥尼达进阶（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4004: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 圣光格劳瑞进阶（满35三伤抗 + 主睡眠55%/副害怕18%，切忌主抗麻痹）
  4444: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 百罗鬼帝（满35三伤抗 + 主睡眠55%/副害怕18%）
  4258: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 环·源进阶（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4644: Object.freeze({primary: '麻痹', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 克雷弗德（满35三伤抗 + 主麻痹55%/副疲惫18%）
  4921: Object.freeze({primary: '睡眠', secondary: '疲惫', tertiary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 天堂极龙兽（满35三伤抗 + 1号睡眠/2号疲惫/3号害怕）
  4468: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 始皇帝·嬴政（满35三伤抗 + 主睡眠55%/副害怕18%）
  4717: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 原始黑洞·尤纳斯（满35三伤抗 + 主睡眠55%/副害怕18%）
  4163: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 逆魂·佩特菲德进阶（满35三伤抗 + 主睡眠55%/副害怕18%）
  4749: Object.freeze({primary: '疲惫', secondary: '睡眠', tertiary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 对神兵器肯扎特（满35三伤抗 + 疲惫/睡眠/害怕）
  3291: Object.freeze({primary: '疲惫', secondary: '麻痹', fixedPct: 35, percentPct: 35, critPct: 35}), // 瀚宇星皇（满35三伤抗 + 主疲惫55%/副麻痹18%）
  4732: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 闪光皮神（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4942: Object.freeze({primary: '害怕', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}), // 极度冰凌·阿克希亚（满35三伤抗 + 主害怕55%/副睡眠18%）
  4586: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 空元行者（满35三伤抗 + 主睡眠55%/副疲惫18%）
  3407: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 格劳恩斯觉醒（满35三伤抗 + 主睡眠55%/副害怕18%，切忌抗麻痹/焚烬）
  4622: Object.freeze({primary: '睡眠', secondary: '疲惫', tertiary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}), // 希拓（满35三伤抗 + 睡眠/疲惫/害怕）
  4761: Object.freeze({primary: '睡眠', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}), // 琉梦（满35三伤抗 + 主睡眠55%/副疲惫18%）
  4358: Object.freeze({primary: '睡眠', secondary: '害怕', fixedPct: 35, percentPct: 35, critPct: 35}),
  3886: Object.freeze({primary: '睡眠', secondary: '麻痹', fixedPct: 35, percentPct: 35, critPct: 35}),
  3507: Object.freeze({primary: '睡眠', secondary: '麻痹', fixedPct: 35, percentPct: 35, critPct: 35}),
  4510: Object.freeze({primary: '害怕', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}),
  4840: Object.freeze({primary: '害怕', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}),
  4853: Object.freeze({primary: '害怕', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}),
  4355: Object.freeze({primary: '麻痹', secondary: '睡眠', fixedPct: 35, percentPct: 35, critPct: 35}),
  4648: Object.freeze({primary: '害怕', secondary: '疲惫', fixedPct: 35, percentPct: 35, critPct: 35}),
});

/**
 * Per-monster curated fixed gem bindings (regular move slots 0..3, max 3 gems).
 * Applied automatically in `buildPeakFighterConfig` when `spec.gems === undefined`.
 */
export const FIXED_GEMS_BY_ID = Object.freeze({
  3291: Object.freeze({ 30380: 1800205 }), // 瀚宇星皇：亘古圣辰决绑活力维持宝石Ⅴ（二代最高Ⅴ级）
  4942: Object.freeze({ 38523: 1800205 }), // 极度冰凌·阿克希亚：极度·冰点绑活力维持宝石Ⅴ（二代最高Ⅴ级）
  4622: Object.freeze({ 37218: 1800016, 28659: 1800016, 28660: 1800016 }), // 希拓：三技能绑烧伤宝石Lv6
  4761: Object.freeze({ 37928: 1800106, 29055: 1800106, 29056: 1800106 }), // 琉梦：三技能绑疲惫宝石Lv6
});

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
const DEFAULT_ARCHETYPE_BY_ID = {
  4186: 'atk_hp_hp',      // 镇世·乔特鲁德（攻体三鸿α，冲高体）
  4000: 'atk_hp_hp',      // 薇尔诗（攻体三鸿α，稳过 520 特攻档）
  3673: 'atk_hp_hp',      // 艾夏拉（攻体三鸿α，不刷速）
  3788: 'atk_hp_hp',      // 混元天尊（攻体三渊α，双倍辛血池）
  3056: 'press_def',      // 圣甲·盖亚（压双防攻体）
  3637: 'press_def',      // 不灭地威·萨瑞卡（压双防攻体）
  4677: 'star_spec_bulk', // 星辰万象·天启星魂（特攻三无限盾体；3专属流派均参与random/进化）
  3516: 'bulk',           // 混沌地王莱茵哈特（标准防体三体）
  3586: 'bulk',           // 战之狂热·英卡洛斯（标准防体三体）
  3550: 'bulk',           // 天启帝君（标准防体三体）
  4762: 'bulk',           // 湮灭之主·咤克斯（高体盾体三鸿α）
  4946: 'atk_spd',        // 万霆神律·雷伊
  4950: 'atk_spd_atk',    // 帝皇之戎（固执攻速三锋α）
  4800: 'wuji_twocorner', // 无极圣武（破例两角攻体：双瓏·寅勇 + 星辉·相伴）
  4995: 'bulk',           // 镇世神岳·玄武（标准盾体 bulk）
  4500: 'atk_hp_hp',      // 武心婵（攻体三鸿α）
  3425: 'atk_spd',        // 圣灵守护奥斯卡（开朗攻速双封）
  3541: 'atk_spd',        // 魔灵王·斯摩亚蒂（胆小攻速爆速）
  4643: 'atk_hp_hp',      // 蓓丽安特（攻体三鸿α，跨 1059 星执者血线）
  3432: 'atk_spd',        // 柯尔霍德
  3740: 'atk_hp_hp',      // 怒涛·沧岚（攻体三鸿α）
  4126: 'atk_spd',        // 乌拉诺斯（极速爆攻，神王血契按面板速度70%结算）
  4712: 'bulk',           // 龙琰（标准防体三体）
  3741: 'atk_hp_hp',      // 上古魔尊·库贝萨（攻体三渊α，高体荒予）
  4971: 'atk_hp_hp',      // 黄月英（攻体三鸿α，主力先-1 禁攻速）
  13311: 'atk_spd_atk',   // 圣光灵神SP（固执攻速三锋α，承影拼速）
  4947: 'atk_hp',         // 不灭战魂·盖亚（标准攻体三攻：三锋α）
  4661: 'wuwei_sum',      // 无为觉者（固执252攻252体4防 + 三无限α卷总和）
  4599: 'suojie_atk_bulk',// 灵巢之主·索杰德尔（特殊保守三鸿盾体：254体/128双防 + 三鸿α）
  3414: 'atk_hp',         // 混沌魔君索伦森（标准攻体三攻：三舞α）
  3613: 'atk_hp_hp',      // 芳馨·茉蕊儿觉醒（标准攻体三体：三鸿α）
  4421: 'atk_hp',         // 赤胆游龙·赵云（标准攻体三攻：三锋α）
  4354: 'atk_hp',         // 狂沙之主·萨特进阶（标准攻体三攻 + 自动奇数最大体力）
  4554: 'bulk',           // 圣谕邪魇（标准防体三体：三渊α）
  5000: 'atk_hp_hp',      // 圣灵谱尼（标准攻体三体：三鸿α）
  3577: 'atk_spd',        // 光之惩戒·英卡洛斯（标准攻速三速）
  3986: 'bulk',           // 启灵元神（标准防体三体，核心池另带 hp_spd 体速分支）
  3739: 'bulk',           // 玛洛迪斯（树海高体：标准防体三体三鸿α，默认 maxHP >= 1000）
  4808: 'atk_hp_hp',      // 讳迹·米修莉（标准攻体三体：三渊α）
  4125: 'atk_hp_hp',      // 洪荒·列奥尼达进阶（标准攻体三体：三渊α）
  4004: 'atk_spd',        // 圣光格劳瑞进阶（标准攻速三速：三巅α）
  4444: 'atk_hp_hp',      // 百罗鬼帝（标准攻体三体：三渊α）
  4258: 'atk_spd',        // 环·源进阶（标准攻速三速：三绝α）
  4644: 'atk_hp_hp',      // 克雷弗德（标准攻体三体：三渊α）
  4921: 'atk_hp_hp',      // 天堂极龙兽（标准攻体三体：三渊α）
  4468: 'atk_spd',        // 始皇帝·嬴政（标准攻速三速：三绝α）
  4717: 'atk_hp_hp',      // 原始黑洞·尤纳斯（标准攻体三体：三鸿α）
  4163: 'bulk',           // 逆魂·佩特菲德进阶（标准防体三体：三渊α）
  4749: 'atk_hp',         // 对神兵器肯扎特（标准攻体三攻：三锋α）
  3291: 'xinghuang_shield_bulk', // 瀚宇星皇（星皇盾体三界：三界α）
  4732: 'atk_hp_hp',      // 闪光皮神（标准攻体三体：三渊α）
  4942: 'atk_hp_hp',      // 极度冰凌·阿克希亚（标准攻体三体：三鸿α）
  4586: 'atk_spd',        // 空元行者（标准攻速三速：三绝α）
  3407: 'gelaonsi_press_hp', // 格劳恩斯觉醒（火电压体攻盾：三偃月之华α）
  4622: 'atk_hp_hp',      // 希拓（标准攻体三体：三渊α）
  4761: 'bulk',           // 琉梦（标准防体三体：三鸿α）
  // Batch 13 陪练池（3 只，结合 2026-12-12 实机抓包校准）
  4358: 'bulk',        // 杰特洛（实机 3/3 场均刷盾体：高双防稳定保双防面板和触发回血）
  3886: 'atk_spd_atk', // 冰魄·柯尔德（实机 2/2 场均刷攻速：抢先手王·苍银之棺凝滞+挂200肃霜）
  3507: 'atk_spd',     // 冥王·苍月影（开朗攻速三影α）
  // Batch 14 陪练池（5 只，结合实战抓包校准）
  4510: 'weiyue_dual_atk', // 卫岳（孤独双攻均衡三无限α：最大化 min(atk,spAtk) 转双防）
  4840: 'atk_spd',         // 霞冠·星礼（胆小攻速三绝α）
  4853: 'atk_spd',         // 梅赫维特（胆小攻速三绝α，1号位灼目天星中切控场）
  4355: 'atk_hp_hp',       // 终末大天使（保守攻体三鸿α，最大化吃月亮/弹伤/宽恕容错）
  4648: 'atk_hp_hp',       // 星光·鲁斯王（固执攻体三元α，最大化100级复活双100%盾罩与克制反杀）
};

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
