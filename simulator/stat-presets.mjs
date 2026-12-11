/**
 * Default PvP stat presets: IV 31, EV 0, nature, Holy War α mintmarks, optional equipment.
 * Mintmark numbers verified on Seer wiki (wiki.biligame.com/seer), 2026-10-26.
 * Suit and goggles are flat points added after nature and mintmark. Title is reserved and ignored.
 */
import {applyEquipmentBonus} from './equipment/index.mjs';

/** @typedef {'hp'|'atk'|'def'|'spAtk'|'spDef'|'spd'} StatKey */

/**
 * Listed + hidden bonuses; each sums to total 230 (wiki「刻印总属性值」).
 * @see https://wiki.biligame.com/seer/%E5%88%BB%E5%8D%B0:42312 圣战之锋α
 * @see https://wiki.biligame.com/seer/%E5%88%BB%E5%8D%B0:42313 圣战之舞α
 * @see https://wiki.biligame.com/seer/%E5%88%BB%E5%8D%B0:42310 圣战之巅α
 * @see https://wiki.biligame.com/seer/%E5%88%BB%E5%8D%B0:42311 圣战之绝α
 */
export const MINTMARKS_HOLY_WAR_ALPHA = {
  feng_alpha: {
    id: 'feng_alpha',
    wikiPageId: 42312,
    name: '圣战之锋α',
    bonus: { hp: 82, atk: 60, def: 28, spAtk: 0, spDef: 28, spd: 32 },
    source:
      'wiki 42312: 体力80+2, 攻击55+5, 防御25+3, 特防25+3, 速度30+2, 总230',
  },
  wu_alpha: {
    id: 'wu_alpha',
    wikiPageId: 42313,
    name: '圣战之舞α',
    bonus: { hp: 82, atk: 0, def: 28, spAtk: 60, spDef: 28, spd: 32 },
    source:
      'wiki 42313: 体力80+2, 特攻55+5, 防御25+3, 特防25+3, 速度30+2, 总230',
  },
  dian_alpha: {
    id: 'dian_alpha',
    wikiPageId: 42310,
    name: '圣战之巅α',
    bonus: { hp: 88, atk: 46, def: 28, spAtk: 0, spDef: 28, spd: 40 },
    source:
      'wiki 42310: 体力85+3, 攻击46+0, 防御25+3, 特防25+3, 速度35+5, 总230',
  },
  jue_alpha: {
    id: 'jue_alpha',
    wikiPageId: 42311,
    name: '圣战之绝α',
    bonus: { hp: 88, atk: 0, def: 28, spAtk: 46, spDef: 28, spd: 40 },
    source:
      'wiki 42311: 体力85+3, 特攻46+0, 防御25+3, 特防25+3, 速度35+5, 总230',
  },
};

/**
 * Additional Peak PvP α mintmarks verified against `data/client-decoded/mintmark.json`
 * (`MaxAttriValue` + `ExtraAttriValue`, stat order `[Atk, Def, SpAtk, SpDef, Spd, HP]`).
 */
export const MINTMARKS_SPECIAL_ALPHA = {
  heng_juren_alpha: {
    id: 'heng_juren_alpha',
    wikiPageId: 41317,
    name: '衡·巨刃α',
    bonus: { hp: 115, atk: 58, def: 0, spAtk: 0, spDef: 0, spd: 0 },
    source:
      'mintmark.json 41317: 体力110+5, 攻击55+3, 总173（两角攻体刻印）',
  },
  wuxian_alpha: {
    id: 'wuxian_alpha',
    wikiPageId: 42319,
    name: '圣战之无限α',
    bonus: { hp: 113, atk: 50, def: 25, spAtk: 50, spDef: 25, spd: 0 },
    source:
      'mintmark.json 42319: 体力110+3, 攻击45+5, 防御25+0, 特攻45+5, 特防25+0, 总263',
  },
  jie_alpha: {
    id: 'jie_alpha',
    wikiPageId: 42316,
    name: '圣战之界α',
    bonus: { hp: 90, atk: 32, def: 40, spAtk: 0, spDef: 40, spd: 28 },
    source:
      'mintmark.json 42316: 体力85+5, 攻击30+2, 防御35+5, 特防35+5, 速度28+0, 总230（圣战物攻盾体刻印）',
  },
  zhen_alpha: {
    id: 'zhen_alpha',
    wikiPageId: 42317,
    name: '圣战之阵α',
    bonus: { hp: 90, atk: 0, def: 40, spAtk: 32, spDef: 40, spd: 28 },
    source:
      'mintmark.json 42317: 体力85+5, 特攻30+2, 防御35+5, 特防35+5, 速度28+0, 总230（圣战特攻盾体刻印）',
  },
  yuan_alpha: {
    id: 'yuan_alpha',
    wikiPageId: 42314,
    name: '圣战之渊α',
    bonus: { hp: 113, atk: 41, def: 30, spAtk: 0, spDef: 30, spd: 26 },
    source:
      'mintmark.json 42314: 体力110+3, 攻击40+1, 防御28+2, 特防28+2, 速度25+1, 总240（圣战物攻体力刻印）',
  },
  hong_alpha: {
    id: 'hong_alpha',
    wikiPageId: 42315,
    name: '圣战之鸿α',
    bonus: { hp: 113, atk: 0, def: 30, spAtk: 41, spDef: 30, spd: 26 },
    source:
      'mintmark.json 42315: 体力110+3, 特攻40+1, 防御28+2, 特防28+2, 速度25+1, 总240（圣战特攻体力刻印）',
  },
  yanyue_alpha: {
    id: 'yanyue_alpha',
    wikiPageId: 41325,
    name: '偃月之云α',
    bonus: { hp: 95, atk: 0, def: 52, spAtk: 0, spDef: 52, spd: 0 },
    source:
      'mintmark.json 41325: 体力90+5, 防御50+2, 特防50+2, 总199（纯三角盾体刻印）',
  },
  yanyue_hua_alpha: {
    id: 'yanyue_hua_alpha',
    wikiPageId: 41326,
    name: '偃月之华α',
    bonus: { hp: 0, atk: 78, def: 42, spAtk: 0, spDef: 42, spd: 0 },
    source:
      'mintmark.json 41326: 攻击75+3, 防御40+2, 特防40+2, 总162（0体攻盾压体刻印）',
  },
  long_yinyong: {
    id: 'long_yinyong',
    wikiPageId: 42355,
    name: '瓏·寅勇',
    bonus: { hp: 110, atk: 95, def: 0, spAtk: 0, spDef: 0, spd: 0 },
    source:
      'mintmark.json 42355: 攻击90+5, 体力100+10, 总205（两角攻体刻印，无极圣武双攻差特化）',
  },
  xinghui_xiangban: {
    id: 'xinghui_xiangban',
    wikiPageId: 42676,
    name: '星辉·相伴',
    bonus: { hp: 110, atk: 95, def: 0, spAtk: 0, spDef: 0, spd: 0 },
    source:
      'mintmark.json 42676: 攻击95, 体力110, 总205（两角攻体刻印，无极圣武双攻差特化）',
  },
};

/** Peak PvP account-level flat bonuses: 5-level clan +30 HP & annual VIP +10 all stats. */
export const PEAK_CLAN_BONUS = Object.freeze({ hp: 30, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0 });
export const PEAK_VIP_BONUS = Object.freeze({ hp: 10, atk: 10, def: 10, spAtk: 10, spDef: 10, spd: 10 });
export const PEAK_ACCOUNT_BONUS = Object.freeze({ hp: 40, atk: 10, def: 10, spAtk: 10, spDef: 10, spd: 10 });

/** Unified mintmark table (original 4 Holy War α + 3 special α mintmarks). */
export const MINTMARKS = {
  ...MINTMARKS_HOLY_WAR_ALPHA,
  ...MINTMARKS_SPECIAL_ALPHA,
};

export function mintmarkById(mintmarkId) {
  if (mintmarkId == null || mintmarkId === '') return null;
  if (MINTMARKS[mintmarkId]) return MINTMARKS[mintmarkId];
  const num = Number(mintmarkId);
  if (Number.isInteger(num)) {
    return Object.values(MINTMARKS).find((m) => m.wikiPageId === num) ?? null;
  }
  return null;
}

/** Non-neutral natures: ±10% on two non-HP stats (4399 / classic Seer formula). */
/** Twenty ±10% natures (excludes 害羞/认真/坦率/实干/平衡等无修正性格). */
export const NATURES = [
  { id: 'adamant', name: '固执', up: 'atk', down: 'spAtk' },
  { id: 'lonely', name: '孤独', up: 'atk', down: 'def' },
  { id: 'brave', name: '勇敢', up: 'atk', down: 'spd' },
  { id: 'naughty', name: '调皮', up: 'atk', down: 'spDef' },
  { id: 'bold', name: '大胆', up: 'def', down: 'atk' },
  { id: 'impish', name: '淘气', up: 'def', down: 'spAtk' },
  { id: 'relaxed', name: '悠闲', up: 'def', down: 'spd' },
  { id: 'lax', name: '无虑', up: 'def', down: 'spDef' },
  { id: 'modest', name: '保守', up: 'spAtk', down: 'atk' },
  { id: 'mild', name: '稳重', up: 'spAtk', down: 'def' },
  { id: 'quiet', name: '冷静', up: 'spAtk', down: 'spd' },
  { id: 'rash', name: '马虎', up: 'spAtk', down: 'spDef' },
  { id: 'calm', name: '沉着', up: 'spDef', down: 'atk' },
  { id: 'gentle', name: '温顺', up: 'spDef', down: 'def' },
  { id: 'careful', name: '慎重', up: 'spDef', down: 'spAtk' },
  { id: 'sassy', name: '狂妄', up: 'spDef', down: 'spd' },
  { id: 'timid', name: '胆小', up: 'spd', down: 'atk' },
  { id: 'hasty', name: '急躁', up: 'spd', down: 'def' },
  { id: 'jolly', name: '开朗', up: 'spd', down: 'spAtk' },
  { id: 'naive', name: '天真', up: 'spd', down: 'spDef' },
];

export const NEUTRAL_NATURE_IDS = new Set(['bashful', 'docile', 'hardy', 'quirky', 'serious']);

const NATURE_BY_ID = Object.fromEntries(NATURES.map((n) => [n.id, n]));

/**
 * Awakened racial bases (`NewRace`: [HP, Atk, Def, SpAtk, SpDef, Spd]) and awakened effectIcon IDs
 * from `data/client-decoded/awakendetail.json` (all 28 entries). Used as browser-safe / offline
 * fallback whenever `data.awakenDetails` is not explicitly supplied.
 */
export const AWAKEN_RACES = Object.freeze({
  3156: { advEffectId: 1819, race: { HP: 168, Atk: 70,  Def: 114, SpAtk: 138, SpDef: 114, Spd: 136 } },
  3171: { advEffectId: 1918, race: { HP: 174, Atk: 133, Def: 112, SpAtk: 70,  SpDef: 112, Spd: 134 } },
  3311: { advEffectId: 638,  race: { HP: 180, Atk: 160, Def: 120, SpAtk: 80,  SpDef: 120, Spd: 140 } },
  3388: { advEffectId: 1697, race: { HP: 169, Atk: 140, Def: 110, SpAtk: 70,  SpDef: 110, Spd: 136 } },
  3407: { advEffectId: 2093, race: { HP: 163, Atk: 145, Def: 132, SpAtk: 80,  SpDef: 132, Spd: 138 } },
  3432: { advEffectId: 2150, race: { HP: 180, Atk: 143, Def: 124, SpAtk: 80,  SpDef: 124, Spd: 139 } },
  3506: { advEffectId: 1685, race: { HP: 175, Atk: 145, Def: 111, SpAtk: 70,  SpDef: 111, Spd: 138 } },
  3507: { advEffectId: 1718, race: { HP: 170, Atk: 141, Def: 112, SpAtk: 70,  SpDef: 112, Spd: 135 } },
  3514: { advEffectId: 1646, race: { HP: 173, Atk: 70,  Def: 110, SpAtk: 145, SpDef: 110, Spd: 132 } },
  3516: { advEffectId: 1985, race: { HP: 168, Atk: 130, Def: 141, SpAtk: 80,  SpDef: 141, Spd: 130 } },
  3524: { advEffectId: 2005, race: { HP: 183, Atk: 141, Def: 124, SpAtk: 80,  SpDef: 124, Spd: 138 } },
  3613: { advEffectId: 1825, race: { HP: 185, Atk: 80,  Def: 125, SpAtk: 140, SpDef: 125, Spd: 135 } },
  3623: { advEffectId: 1863, race: { HP: 167, Atk: 144, Def: 111, SpAtk: 70,  SpDef: 111, Spd: 137 } },
  3670: { advEffectId: 1710, race: { HP: 170, Atk: 70,  Def: 113, SpAtk: 144, SpDef: 113, Spd: 135 } },
  3704: { advEffectId: 1666, race: { HP: 169, Atk: 140, Def: 113, SpAtk: 70,  SpDef: 113, Spd: 135 } },
  3705: { advEffectId: 1781, race: { HP: 167, Atk: 70,  Def: 112, SpAtk: 138, SpDef: 115, Spd: 138 } },
  3711: { advEffectId: 2072, race: { HP: 175, Atk: 80,  Def: 118, SpAtk: 165, SpDef: 118, Spd: 134 } },
  3716: { advEffectId: 1769, race: { HP: 175, Atk: 72,  Def: 115, SpAtk: 134, SpDef: 115, Spd: 129 } },
  3724: { advEffectId: 1756, race: { HP: 182, Atk: 140, Def: 113, SpAtk: 70,  SpDef: 113, Spd: 132 } },
  3729: { advEffectId: 1900, race: { HP: 166, Atk: 142, Def: 112, SpAtk: 70,  SpDef: 112, Spd: 138 } },
  3740: { advEffectId: 1932, race: { HP: 182, Atk: 80,  Def: 120, SpAtk: 153, SpDef: 120, Spd: 135 } },
  3766: { advEffectId: 1952, race: { HP: 168, Atk: 137, Def: 110, SpAtk: 70,  SpDef: 115, Spd: 135 } },
  3886: { advEffectId: 1971, race: { HP: 175, Atk: 146, Def: 125, SpAtk: 80,  SpDef: 125, Spd: 139 } },
  3941: { advEffectId: 1834, race: { HP: 177, Atk: 80,  Def: 122, SpAtk: 152, SpDef: 122, Spd: 137 } },
  3954: { advEffectId: 1730, race: { HP: 170, Atk: 70,  Def: 112, SpAtk: 136, SpDef: 112, Spd: 135 } },
  4004: { advEffectId: 2121, race: { HP: 175, Atk: 151, Def: 122, SpAtk: 80,  SpDef: 122, Spd: 140 } },
  4125: { advEffectId: 2051, race: { HP: 177, Atk: 145, Def: 125, SpAtk: 80,  SpDef: 125, Spd: 138 } },
  4186: { advEffectId: 2028, race: { HP: 199, Atk: 80,  Def: 117, SpAtk: 141, SpDef: 117, Spd: 136 } },
});

const _awakenIndexCache = new WeakMap();
function getAwakenEntry(monsterId, awakenDetails) {
  if (Array.isArray(awakenDetails) && awakenDetails.length > 0) {
    let map = _awakenIndexCache.get(awakenDetails);
    if (!map) {
      map = new Map();
      for (const task of awakenDetails) {
        const adv = task?.Advances;
        const id = adv?.MonsterId;
        const nr = adv?.Race?.NewRace;
        if (!Number.isInteger(id) || !Array.isArray(nr) || nr.length < 6) continue;
        map.set(id, {
          advEffectId: adv?.AdvEffect?.Id ?? null,
          race: { HP: nr[0], Atk: nr[1], Def: nr[2], SpAtk: nr[3], SpDef: nr[4], Spd: nr[5] },
        });
      }
      _awakenIndexCache.set(awakenDetails, map);
    }
    const found = map.get(monsterId);
    if (found) return found;
  }
  return AWAKEN_RACES[monsterId] ?? null;
}

/**
 * Return a monster record with awakened `NewRace` applied when the configuration represents an
 * awakened form (`isAdv === 1`, awakened `soulId`, or awakened `effectIconIds`). Explicit `isAdv === 0`
 * keeps the unawakened `OldRace`.
 */
export function resolveAwakenedMonster(monster, { isAdv, soulId, effectIconIds, awakenDetails } = {}) {
  if (!monster || typeof monster !== 'object') return monster;
  if (isAdv === 0) return monster;
  const monsterId = monster.ID ?? monster.id;
  if (!Number.isInteger(monsterId)) return monster;
  const entry = getAwakenEntry(monsterId, awakenDetails);
  if (!entry) return monster;
  const matchedSoul = entry.advEffectId != null && (
    soulId === `effectIcon:${entry.advEffectId}`
    || (Array.isArray(effectIconIds) && effectIconIds.includes(entry.advEffectId))
  );
  if (isAdv !== 1 && !matchedSoul) return monster;
  return { ...monster, ...entry.race };
}

/** Level-100, IV 31, EV 0; matches existing engine `defaultStats` before nature/mintmark. */
function hasRacialBases(monster) {
  return monster != null && (monster.HP != null || monster.Hp != null || monster.Atk != null || monster.SpAtk != null);
}

/**
 * Race fields live on the raw monster record. Catalog entries copy those fields;
 * older catalog rows may only have plainStats (same ordering: level 100, IV 31, EV 0).
 * @returns {{ HP: number, Atk: number, Def: number, SpAtk: number, SpDef: number, Spd: number } | null}
 */
export function resolveRacialBases(monster) {
  if (monster == null || typeof monster !== 'object') return null;
  const nested = [monster, monster.race, monster.base, monster.raw].find((src) => hasRacialBases(src));
  if (!nested) return null;
  return {
    HP: nested.HP ?? nested.Hp ?? 80,
    Atk: nested.Atk ?? 80,
    Def: nested.Def ?? 80,
    SpAtk: nested.SpAtk ?? 80,
    SpDef: nested.SpDef ?? 80,
    Spd: nested.Spd ?? 80,
  };
}

/** Atk vs SpAtk used to pick a stat-changing nature and a Holy War α imprint. */
function offensiveBases(monster) {
  const race = resolveRacialBases(monster);
  if (race) return { atk: race.Atk, spAtk: race.SpAtk };
  // plainStats = 2×race+36 at the preset level, so the comparison matches the raw record.
  if (monster?.plainStats && (monster.plainStats.atk != null || monster.plainStats.spAtk != null)) {
    return { atk: monster.plainStats.atk ?? 0, spAtk: monster.plainStats.spAtk ?? 0 };
  }
  return { atk: 0, spAtk: 0 };
}

const EV_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'spd'];

function resolveEvMap(ev) {
  if (ev == null || ev === 0) return {hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0};
  if (typeof ev === 'number') {
    return {hp: ev, atk: ev, def: ev, spAtk: ev, spDef: ev, spd: ev};
  }
  const out = {hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0};
  let sum = 0;
  for (const k of EV_KEYS) {
    const v = ev[k] ?? 0;
    if (!Number.isInteger(v) || v < 0 || v > 255) throw Error(`学习力 ${k} 需为 0–255 的整数`);
    out[k] = v;
    sum += v;
  }
  if (sum > 510) throw Error(`学习力总和不能超过 510（当前 ${sum}）`);
  return out;
}

export function baseStatsAtLevel(monster, level = 100, iv = 31, ev = 0) {
  if (!monster) throw Error('精灵数据缺失');
  const race = resolveRacialBases(monster);
  if (!race) {
    if (monster.stats) return { ...monster.stats };
    throw Error('精灵缺少种族值，无法计算面板');
  }
  if (!Number.isInteger(level) || level < 1 || level > 100) throw Error('等级需为 1–100');
  const evs = resolveEvMap(ev);
  const hp = Math.floor(((race.HP * 2 + iv + Math.floor(evs.hp / 4)) * level) / 100) + level + 10;
  const other = (base, k) => Math.floor(((base * 2 + iv + Math.floor(evs[k] / 4)) * level) / 100 + 5);
  return {
    hp,
    atk: other(race.Atk, 'atk'),
    def: other(race.Def, 'def'),
    spAtk: other(race.SpAtk, 'spAtk'),
    spDef: other(race.SpDef, 'spDef'),
    spd: other(race.Spd, 'spd'),
  };
}

export function applyNature(stats, natureId) {
  const nature = NATURE_BY_ID[natureId];
  if (!nature || NEUTRAL_NATURE_IDS.has(natureId)) return { ...stats };
  const out = { ...stats };
  out[nature.up] = Math.floor(out[nature.up] * 1.1);
  out[nature.down] = Math.floor(out[nature.down] * 0.9);
  return out;
}

export function applyMintmark(stats, mintmarkId) {
  const mark = mintmarkById(mintmarkId);
  if (!mark) return { ...stats };
  const out = { ...stats };
  for (const k of Object.keys(mark.bonus)) out[k] = (out[k] ?? 0) + (mark.bonus[k] ?? 0);
  return out;
}

/** Apply 1–3 mintmarks (e.g. Peak full 3-slot Holy War α imprints). */
export function applyMintmarks(stats, mintmarkIds) {
  if (!Array.isArray(mintmarkIds) || !mintmarkIds.length) return { ...stats };
  if (mintmarkIds.length > 3) throw Error(`单只精灵最多佩戴 3 颗刻印（当前 ${mintmarkIds.length}）`);
  let out = { ...stats };
  for (const id of mintmarkIds) out = applyMintmark(out, id);
  return out;
}

/** Flat suit + goggles. Does not re-apply nature or mintmark. Empty equipment returns a copy. */
export function applyEquipment(stats, equipment) {
  return applyEquipmentBonus(stats, equipment);
}

export function defaultMintmarkForMonster(monster) {
  const id = Number(monster?.ID ?? monster?.id ?? 0);
  if (id === 4661) return 'wuxian_alpha';
  const { atk, spAtk } = offensiveBases(monster);
  return atk >= spAtk ? 'feng_alpha' : 'wu_alpha';
}

export function defaultNatureForMonster(monster) {
  const { atk, spAtk } = offensiveBases(monster);
  return atk >= spAtk ? 'adamant' : 'modest';
}

function resolveMintmarkId(monster, options = {}) {
  return options.mintmarkId === null
    ? null
    : options.mintmarkId ?? (options.autoMintmark !== false ? defaultMintmarkForMonster(monster) : null);
}

function resolveMintmarkIds(monster, options = {}) {
  if (Array.isArray(options.mintmarkIds)) return options.mintmarkIds.filter(Boolean);
  const single = resolveMintmarkId(monster, options);
  return single ? [single] : [];
}

/**
 * Speed bonus contributed by mintmarks and EVs (used by soul effects mirroring speed build into HP).
 * Default PvP presets use EV 0 unless `options.evs?.spd` or `options.ev` is provided.
 */
export function speedBuildBonus(monster, options = {}) {
  if (!monster || options.mode === 'plain') return 0;
  const level = options.level ?? 100;
  const markIds = resolveMintmarkIds(monster, options);
  const markSpd = markIds.reduce((s, id) => s + (mintmarkById(id)?.bonus?.spd ?? 0), 0);
  const evSpd = options.evs?.spd ?? options.ev ?? 0;
  const evBonus = evSpd > 0 ? Math.floor((Math.floor(evSpd / 4) * level) / 100) : 0;
  return markSpd + evBonus;
}

/**
 * @param {object} monster catalog/raw monster with HP, Atk, ...
 * @param {{ mode?: 'plain'|'pvp', level?: number, iv?: number, evs?: Partial<Record<StatKey, number>>, ev?: number, mintmarkId?: string|null, mintmarkIds?: string[], natureId?: string|null, autoMintmark?: boolean, autoNature?: boolean, equipment?: {suit?: string|null, goggles?: string|null, title?: string|null}|null }} options
 */
export function buildPresetStats(monster, options = {}) {
  if (!monster) throw Error('精灵数据缺失');
  const mode = options.mode ?? 'pvp';
  const level = options.level ?? 100;
  const iv = options.iv ?? 31;
  const finish = (stats) => {
    let out = options.equipment ? applyEquipment(stats, options.equipment) : { ...stats };
    if (options.accountBonus) {
      for (const k of EV_KEYS) {
        if (options.accountBonus[k]) out[k] = (out[k] ?? 0) + options.accountBonus[k];
      }
    }
    return out;
  };
  // Catalog rows keep plainStats plus the raw race fields. Prefer the raw record so
  // nature and imprint match the raw path, then apply each modifier once.
  const race = resolveRacialBases(monster);
  let stats;
  if (race) {
    stats = baseStatsAtLevel(race, level, iv, options.evs ?? options.ev ?? 0);
  } else if (monster.plainStats) {
    stats = { ...monster.plainStats };
  } else if (monster.stats) {
    // Already a final panel (no racial base, no plainStats). Do not re-apply nature or mintmark.
    return finish({ ...monster.stats });
  } else {
    throw Error('精灵缺少种族值，无法计算面板');
  }
  if (mode === 'plain') return finish(stats);

  const markIds = resolveMintmarkIds(monster, options);
  const natureId =
    options.natureId === null
      ? null
      : options.natureId ?? (options.autoNature !== false ? defaultNatureForMonster(monster) : null);

  if (natureId) stats = applyNature(stats, natureId);
  if (markIds.length) stats = applyMintmarks(stats, markIds);
  return finish(stats);
}
