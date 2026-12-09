/**
 * Client gem catalog & rule tables (`data/client-decoded/gems.json`, 36 families / 245 gems).
 * Each gem binds to one regular skill slot (fifth skills cannot equip gems).
 */

const ROMAN = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ'];

export const GEM_POWER_BONUS = Object.freeze({
  1402: 1, 1403: 4, 1404: 7, 1405: 10, 1406: 14,
  1407: 17, 1408: 20, 1409: 24, 1410: 27, 1411: 30,
});

export const GEM_NI_MING = Object.freeze({
  1712: 5, 1713: 10, 1714: 15, 1715: 20, 1716: 25,
});

export const GEM_JI_FENG = Object.freeze({
  1916: 30, 1915: 60, 1914: 90, 1913: 120, 1912: 150,
});

export const GEM_XUN_LEI = Object.freeze({
  1921: 30, 1920: 60, 1919: 90, 1918: 120, 1917: 150,
});

export const GEM_ZHEN_MU = Object.freeze({
  2184: {hitPct: 1, ignoreDrop: 1},
  2185: {hitPct: 3, ignoreDrop: 2},
  2186: {hitPct: 5, ignoreDrop: 3},
  2187: {hitPct: 7, ignoreDrop: 4},
  2188: {hitPct: 10, ignoreDrop: 5},
});

export const GEM_MI_ZHOU = Object.freeze({
  2511: {minChance: 70, boostPct: 5},
  2512: {minChance: 65, boostPct: 10},
  2513: {minChance: 60, boostPct: 15},
  2514: {minChance: 55, boostPct: 20},
  2515: {minChance: 50, boostPct: 25},
});

export const GEM_PP_KEEP = Object.freeze({
  2517: {rounds: 1, chancePct: 50, keepPp: 1},
  2518: {rounds: 1, chancePct: 70, keepPp: 1},
  2519: {rounds: 1, chancePct: 100, keepPp: 1},
  2520: {rounds: 1, chancePct: 100, keepPp: 2},
  2521: {rounds: 2, chancePct: 100, keepPp: 2},
});

/** 二代控场宝石 (冰封/焚烬/感染/失明/失神) 对应效果 ID 756，于「行动结束时」结算（时点一览 §5.1）。 */
export const GEM_GEN2_CONTROL_EFFECT_ID = 756;

export function isGen2ControlGemEffect(effect) {
  return Boolean(effect?.gem && effect.id === GEM_GEN2_CONTROL_EFFECT_ID);
}

const PVP_ONLY_GEM_EFFECTS = new Set([
  1704, 1706, 1707, 2183, 2184, 2185, 2186, 2187, 2188,
  2215, 2216, 2511, 2512, 2513, 2514, 2515, 2516,
  2517, 2518, 2519, 2520, 2521, 2522, 2523,
]);

// Built-in fallback matching `data/client-decoded/gems.json` (used by unit tests without full data).
const STAGE_CHANCE = [3, 6, 9, 12, 15, 18, 21, 24, 27, 95];
const CRIT_CHANCE = [0, 1, 2, 3, 4, 4, 5, 6, 7, 8];
const POWER_VALS = [1, 4, 7, 10, 14, 17, 20, 24, 27, 30];
const SHILI_VALS = [[1, 20], [2, 25], [2, 30], [3, 35], [4, 40]];
const BACKTRACK_VALS = [[5, 40], [10, 60], [15, 80], [20, 100], [25, 120]];

const FAMILY_SPECS = [
  {cat: 1, startId: 1800001, tiers: 10, base: '冻伤宝石', des: '命中后3%/6%/9%/12%/15%/18%/21%/24%/27%/30%令对方冻伤', eff: lv => ({EffectId: 14, Param: [lv * 3]})},
  {cat: 2, startId: 1800011, tiers: 10, base: '烧伤宝石', des: '命中后3%/6%/9%/12%/15%/18%/21%/24%/27%/30%令对方烧伤', eff: lv => ({EffectId: 12, Param: [lv * 3]})},
  {cat: 3, startId: 1800021, tiers: 10, base: '中毒宝石', des: '命中后3%/6%/9%/12%/15%/18%/21%/24%/27%/30%令对方中毒', eff: lv => ({EffectId: 11, Param: [lv * 3]})},
  {cat: 4, startId: 1800031, tiers: 10, base: '速度+1宝石', des: '技能使用成功3%/6%/9%/12%/15%/18%/21%/24%/27%/95%改变自身速度等级+1', eff: lv => ({EffectId: 4, Param: [4, STAGE_CHANCE[lv - 1], 1]})},
  {cat: 5, startId: 1800041, tiers: 10, base: '攻击+1宝石', des: '技能使用成功3%/6%/9%/12%/15%/18%/21%/24%/27%/95%改变自身攻击等级+1', eff: lv => ({EffectId: 4, Param: [0, STAGE_CHANCE[lv - 1], 1]})},
  {cat: 6, startId: 1800051, tiers: 10, base: '特攻+1宝石', des: '技能使用成功3%/6%/9%/12%/15%/18%/21%/24%/27%/95%改变自身特攻等级+1', eff: lv => ({EffectId: 4, Param: [2, STAGE_CHANCE[lv - 1], 1]})},
  {cat: 7, startId: 1800061, tiers: 10, base: '防御+1宝石', des: '技能使用成功3%/6%/9%/12%/15%/18%/21%/24%/27%/95%改变自身防御等级+1', eff: lv => ({EffectId: 4, Param: [1, STAGE_CHANCE[lv - 1], 1]})},
  {cat: 8, startId: 1800071, tiers: 10, base: '特防+1宝石', des: '技能使用成功3%/6%/9%/12%/15%/18%/21%/24%/27%/95%改变自身特防等级+1', eff: lv => ({EffectId: 4, Param: [3, STAGE_CHANCE[lv - 1], 1]})},
  {cat: 9, startId: 1800081, tiers: 10, base: '固定伤害宝石', name: lv => `固定伤害${lv * 3}宝石Lv${lv}`, des: '额外增加3/6/9/12/15/18/21/24/27/30点固定伤害', eff: lv => ({EffectId: 29, Param: [lv * 3]})},
  {cat: 10, startId: 1800091, tiers: 10, base: '致命一击宝石', des: '增加致命一击的概率', eff: lv => ({EffectId: 543, Param: [CRIT_CHANCE[lv - 1]]})},
  {cat: 11, startId: 1800101, tiers: 10, base: '疲惫宝石', des: '命中时2%/4%/6%/8%/10%/12%/14%/16%/18%/20%令对方疲惫，1回合无法攻击', eff: lv => ({EffectId: 22, Param: [lv * 2, 1]})},
  {cat: 12, startId: 1800111, tiers: 10, base: '麻痹宝石', des: '命中后2%/4%/6%/8%/10%/12%/14%/16%/18%/20%令对方麻痹', eff: lv => ({EffectId: 10, Param: [lv * 2]})},
  {cat: 13, startId: 1800121, tiers: 10, base: '威力宝石', des: '技能威力提升1/4/7/10/14/17/20/24/27/30点，不受威力提升/下降效果加成', eff: lv => ({EffectId: 1401 + lv, Param: [POWER_VALS[lv - 1]]})},
  {cat: 101, startId: 1800201, tiers: 5, base: '活力维持宝石', des: '使用技能5%/10%/15%/20%/25%不消耗PP值', eff: lv => ({EffectId: 1703, Param: [lv * 5]})},
  {cat: 102, startId: 1800206, tiers: 5, base: '活力消耗宝石', des: '命中后4%/8%/12%/16%/20%降低对手所有PP值1点（仅限PVP）', eff: lv => ({EffectId: 1704, Param: [lv * 4]})},
  {cat: 103, startId: 1800211, tiers: 5, base: '活力恢复宝石', des: '命中后4%/8%/12%/16%/20%恢复自身所有PP值1点', eff: lv => ({EffectId: 1705, Param: [lv * 4]})},
  {cat: 104, startId: 1800216, tiers: 5, base: '追命宝石', des: '命中后造成的攻击伤害为0时吸取对手最大体力的4%/8%/12%/16%/20%（仅限PVP）', eff: lv => ({EffectId: 1706, Param: [lv * 4]})},
  {cat: 105, startId: 1800221, tiers: 5, base: '逆命宝石', des: '本次攻击微弱对手时5%/10%/15%/20%/25%变为普通', eff: lv => ({EffectId: 1711 + lv, Param: [lv * 5]})},
  {cat: 106, startId: 1800226, tiers: 5, base: '绝命宝石', des: '本次攻击克制对手时伤害提升5%/10%/15%/20%/25%（仅限PVP）', eff: lv => ({EffectId: 1707, Param: [lv * 5]})},
  {cat: 107, startId: 1800231, tiers: 5, base: '失明宝石', des: '命中后5%/10%/15%/20%/25%令对方失明', eff: lv => ({EffectId: 756, Param: [lv * 5, 20]})},
  {cat: 108, startId: 1800236, tiers: 5, base: '失神宝石', des: '命中后5%/10%/15%/20%/25%令对方失神', eff: lv => ({EffectId: 756, Param: [lv * 5, 29]})},
  {cat: 109, startId: 1800241, tiers: 5, base: '冰封宝石', des: '命中后4%/8%/12%/16%/20%令对方冰封', eff: lv => ({EffectId: 756, Param: [lv * 4, 15]})},
  {cat: 110, startId: 1800246, tiers: 5, base: '焚烬宝石', des: '命中后4%/8%/12%/16%/20%令对方焚烬', eff: lv => ({EffectId: 756, Param: [lv * 4, 22]})},
  {cat: 111, startId: 1800251, tiers: 5, base: '疾风宝石', des: '自身当前体力低于30/60/90/120/150时先制+1', eff: lv => ({EffectId: 1917 - lv, Param: null})},
  {cat: 112, startId: 1800256, tiers: 5, base: '迅雷宝石', des: '对手当前体力低于30/60/90/120/150时先制+1', eff: lv => ({EffectId: 1922 - lv, Param: null})},
  {cat: 113, startId: 1800261, tiers: 5, base: '真实伤害宝石', des: '命中后附加10/20/30/40/50点真实伤害', eff: lv => ({EffectId: 1528, Param: [lv * 10]})},
  {cat: 114, startId: 1800266, tiers: 5, base: '真目宝石', des: '命中率提升1%/3%/5%/7%/10%并无视自身1/2/3/4/5级命中能力下降状态（仅限PVP）', eff: lv => ({EffectId: 2183 + lv, Param: null})},
  {cat: 115, startId: 1800271, tiers: 5, base: '强能宝石', des: '自身处于能力提升状态时造成的攻击伤害提升5%/10%/15%/20%/25%（仅限PVP）', eff: lv => ({EffectId: 2183, Param: [lv * 5]})},
  {cat: 116, startId: 1800276, tiers: 5, base: '感染宝石', des: '命中后4%/8%/12%/16%/20%令对方感染', eff: lv => ({EffectId: 756, Param: [lv * 4, 27]})},
  {cat: 117, startId: 1800281, tiers: 5, base: '竭力宝石', des: '每消耗20%的PP值则造成的攻击伤害提升2%/4%/5%/6%/8%（仅限PVP）', eff: lv => ({EffectId: 2215, Param: [[2, 4, 5, 6, 8][lv - 1]]})},
  {cat: 118, startId: 1800286, tiers: 5, base: '爆伤宝石', des: '打出致命一击时造成的攻击伤害提升5%/10%/15%/20%/25%（仅限PVP）', eff: lv => ({EffectId: 2216, Param: [lv * 5]})},
  {cat: 119, startId: 1800291, tiers: 5, base: '秘咒宝石', des: '使用时，下次附加概率高于70%/65%/60%/55%/50%的异常状态附加概率提升5%/10%/15%/20%/25%，若对手对此异常状态的抗性不高于5%/10%/15%/20%/25%则额外忽略5%/10%/15%/20%/25%（仅限PVP）', eff: lv => ({EffectId: 2510 + lv, Param: null})},
  {cat: 120, startId: 1800296, tiers: 5, base: '失力宝石', des: '对手每处于1级能力下降状态，当回合对手造成的攻击伤害减少1%/2%/2%/3%/4%，最高20%/25%/30%/35%/40%（仅限PVP）', eff: lv => ({EffectId: 2516, Param: SHILI_VALS[lv - 1]})},
  {cat: 121, startId: 1800301, tiers: 5, base: '活力保留宝石', des: '自身每次在场的前1/1/1/1/2回合，此技能PP值被清除时50%/70%/100%/100%/100%保留1/1/1/2/2点PP值（仅限PVP）', eff: lv => ({EffectId: 2516 + lv, Param: null})},
  {cat: 122, startId: 1800306, tiers: 5, base: '护盾回溯宝石', des: '获得自身上回合失去护盾的5%/10%/15%/20%/25%，最高40/60/80/100/120点（仅限PVP）', eff: lv => ({EffectId: 2522, Param: BACKTRACK_VALS[lv - 1]})},
  {cat: 123, startId: 1800311, tiers: 5, base: '护罩回溯宝石', des: '获得自身上回合失去护罩的5%/10%/15%/20%/25%，最高40/60/80/100/120点（仅限PVP）', eff: lv => ({EffectId: 2523, Param: BACKTRACK_VALS[lv - 1]})},
];

function buildFallbackCatalog() {
  const list = [];
  for (const f of FAMILY_SPECS) {
    for (let lv = 1; lv <= f.tiers; lv++) {
      const id = f.startId + lv - 1;
      const name = f.name ? f.name(lv) : `${f.base}${f.tiers === 10 ? `Lv${lv}` : ROMAN[lv - 1]}`;
      list.push({
        ID: id,
        Category: f.cat,
        Lv: lv,
        Name: name,
        Des: lv === 1 ? f.des : '',
        SkillEffects: [{Effect: f.eff(lv)}],
      });
    }
  }
  return list;
}

export const DEFAULT_GEMS = Object.freeze(buildFallbackCatalog());

function normalizeGemRecord(raw, familyDes) {
  const skillEffects = (raw.SkillEffects || []).map(entry => {
    const eff = entry?.Effect ?? entry;
    const id = Number(eff?.EffectId);
    // 1402..1411 / 1712..1716 carry Param values in gems.json even though skill_effect has argsNum=0.
    const zeroArgInEngine = GEM_POWER_BONUS[id] != null || GEM_NI_MING[id] != null;
    const args = zeroArgInEngine || !Array.isArray(eff?.Param) ? [] : eff.Param.slice();
    return {id, args, gem: true};
  });
  const des = raw.Des || familyDes || '';
  return {
    id: raw.ID,
    category: raw.Category,
    lv: raw.Lv,
    name: raw.Name,
    description: des,
    pvpOnly: skillEffects.some(e => PVP_ONLY_GEM_EFFECTS.has(e.id)) || des.includes('仅限PVP'),
    skillEffects,
  };
}

const cache = new WeakMap();
function getIndex(gemsData) {
  const source = Array.isArray(gemsData) && gemsData.length ? gemsData : DEFAULT_GEMS;
  const hit = cache.get(source);
  if (hit) return hit;
  const familyDes = new Map();
  for (const g of source) {
    if (g.Des && !familyDes.has(g.Category)) familyDes.set(g.Category, g.Des);
  }
  const byId = new Map();
  const familiesMap = new Map();
  for (const raw of source) {
    const gem = normalizeGemRecord(raw, familyDes.get(raw.Category));
    byId.set(gem.id, gem);
    let fam = familiesMap.get(gem.category);
    if (!fam) {
      const baseName = gem.name.replace(/(Lv\d+|[ⅠⅡⅢⅣⅤ]+)$/, '').replace(/\d+宝石$/, '宝石');
      fam = {category: gem.category, name: baseName, description: gem.description, pvpOnly: gem.pvpOnly, tiers: []};
      familiesMap.set(gem.category, fam);
    }
    fam.tiers.push(gem);
  }
  const built = {
    byId,
    list: [...byId.values()],
    families: [...familiesMap.values()].sort((a, b) => a.category - b.category),
  };
  cache.set(source, built);
  return built;
}

export function gemById(id, gemsData) {
  if (!Number.isInteger(id)) return null;
  return getIndex(gemsData).byId.get(id) ?? null;
}

export function listGems(gemsData) {
  return getIndex(gemsData).list;
}

export function listGemFamilies(gemsData) {
  return getIndex(gemsData).families;
}

export function resolveGemEffects(gemId, gemsData) {
  const gem = gemById(gemId, gemsData);
  return gem ? gem.skillEffects : [];
}
