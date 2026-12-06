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
  const mark = MINTMARKS_HOLY_WAR_ALPHA[mintmarkId];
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
  const markSpd = markIds.reduce((s, id) => s + (MINTMARKS_HOLY_WAR_ALPHA[id]?.bonus?.spd ?? 0), 0);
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
  const finish = (stats) => (options.equipment ? applyEquipment(stats, options.equipment) : stats);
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
