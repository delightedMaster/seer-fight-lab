// 常驻能力值加成（面板数值，不是能力等级）。Batch 1 of the soul grammar.
// Only whole clauses that are a closed list of permanent panel bonuses match here.
// The bonus is a passive trait node that the engine adds to the panel at battle start,
// so 体力 raises both max HP and current HP (the fighter starts at its full panel HP).

export const PERMANENT_STAT_OP = 'permanentStat';
export const PERMANENT_STAT_PCT_OP = 'permanentStatPct'; // batch 29 r2: percent of the panel value
// “进化”标在强化后的魂印版本上（图鉴中与基础版并列，归属于已进化的精灵编号），不是战斗内条件。
// “创世六神兵合体特效”在活动中一次性激活后写入魂印，战斗中不再检查背包。

const PANEL_KEYS = {体力:'hp', 攻击:'atk', 防御:'def', 特攻:'spAtk', 特防:'spDef', 速度:'spd'};
const ALL_SIX = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'spd'];
const ITEM = '(?:体力|攻击|防御|特攻|特防|速度)\\+[1-9]\\d*';
const LIST = new RegExp(`^(?:${ITEM})(?:[、，,]?(?:${ITEM}))*$`);
const ITEM_G = /(体力|攻击|防御|特攻|特防|速度)\+([1-9]\d*)/g;

// Species label before 专属特性 is a name, not a rule. Only that exact suffix is stripped.
function stripLabel(text) {
  return text.replace(/^创世六神兵合体特效[，,]?/, '').replace(/^.{1,20}?专属特性/, '');
}

function listBonus(body) {
  const six = body.match(/^六项能力值全部\+([1-9]\d*)$/);
  if (six) return Object.fromEntries(ALL_SIX.map(key => [key, Number(six[1])]));
  if (!LIST.test(body)) return null;
  const bonus = {};
  for (const m of body.matchAll(ITEM_G)) {
    const key = PANEL_KEYS[m[1]];
    if (key in bonus) return null;
    bonus[key] = Number(m[2]);
  }
  return bonus;
}

// 在战斗中增加自身60点速度值、40点攻击值: the same panel bonus written as "N点XX值".
const GAIN = '\\d+点(?:体力|攻击|防御|特攻|特防|速度)值';
const GAIN_LIST = new RegExp(`^(?:${GAIN})(?:[、，,]?(?:${GAIN}))*$`);
const GAIN_G = /(\d+)点(体力|攻击|防御|特攻|特防|速度)值/g;
function gainBonus(text) {
  // 长说明写作“在战斗中自身提升”（batch 29 step 5），与短说明的“在战斗中增加自身”同义。
  const m = text.match(/^在战斗中(?:增加|提升)自身(.+)$/) ?? text.match(/^在战斗中自身(?:增加|提升)(.+)$/);
  if (!m || !GAIN_LIST.test(m[1])) return null;
  const bonus = {};
  for (const g of m[1].matchAll(GAIN_G)) {
    const key = PANEL_KEYS[g[2]];
    if (key in bonus || Number(g[1]) < 1) return null;
    bonus[key] = Number(g[1]);
  }
  return bonus;
}

/**
 * Parses one whole clause (already normalized: no spaces, full-width punctuation).
 * Returns null unless the clause is exactly a permanent panel bonus.
 */
export function parsePermanentStat(text) {
  let rest = stripLabel(text);
  if (rest.startsWith('进化')) rest = rest.slice(2);
  const hpCap = rest.match(/^(?:增加(\d+)点体力上限|[一-龥]+（体力上限\+(\d+)）)$/);
  if (hpCap) {
    const value = Number(hpCap[1] ?? hpCap[2]);
    if (!Number.isInteger(value) || value < 1) return null;
    return {family: 'max-hp-bonus', rules: [{op: PERMANENT_STAT_OP, bonus: {hp: value}}]};
  }
  const bonus = listBonus(rest) ?? gainBonus(rest);
  if (!bonus) return null;
  return {family: 'permanent-stat-bonus', rules: [{op: PERMANENT_STAT_OP, bonus}]};
}

/** Adds every permanent bonus in a trait list to a panel. Returns a new object. */
export function applyPermanentStats(stats, traits) {
  const out = {...stats};
  for (const node of traits ?? []) {
    // Batch 29 r2: a percent panel bonus rounds down on the panel value it multiplies.
    if (node?.op === PERMANENT_STAT_PCT_OP) {
      for (const [key, pct] of Object.entries(node.bonus)) out[key] = Math.floor(((out[key] ?? 0) * (100 + pct)) / 100);
      continue;
    }
    if (node?.op !== PERMANENT_STAT_OP) continue;
    for (const [key, value] of Object.entries(node.bonus)) out[key] = (out[key] ?? 0) + value;
  }
  return out;
}
