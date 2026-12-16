const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
let fs = null;
let fileURLToPath = null;
if (IS_NODE) {
  fs = (await import('node:fs')).default;
  ({fileURLToPath} = await import('node:url'));
}

/**
 * Spirit Characteristic (精灵特性) system for Seer Peak PvP.
 *
 * Calibrated to real-game 3★/5★ tested mechanics (`docs/mechanics-reference/`):
 *   - jianying (坚硬, 3★/5★):  -10% incoming attack damage in `REDUCE_TRAIT` (multiplicative, red damage only).
 *   - qiangxi  (强袭, 5★):     +8% outgoing physical attack damage (multiplicative after REDUCE_TRAIT, works on variable power).
 *   - jingshen (精神, 5★):     +8% outgoing special attack damage (multiplicative after REDUCE_TRAIT, works on variable power).
 *   - jingzhun (精准, 5★):     ×1.10 multiplicative accuracy on all moves (e.g. 93% × 1.10 → 100%).
 *   - shunsha  (瞬杀, 5★):     3% instakill on connecting attack hit (disabled under DS-001 算力限制 unless lifted by 算力共振; 100% under 算力乱流);
 *                              resolves pre-red-damage so target `enduresLethal`/`soulSurvive` can respond.
 *   - zhanli   (颤栗, 5★):     8% active-toxic Fear (id 7) on connecting physical hit (100% under DS-001 算力乱流);
 *                              bypasses resistance, 次免, 弹控, 星执转化; blocked by non-reflecting round/closed-loop immunity.
 *   - jingdian (静电, 5★):     8% active-toxic Paralysis (id 5) on connecting physical hit (same rules as 颤栗).
 *   - huishen  (回神, 5★):     8% full HP heal when HP drops to <= 1/8 maxHp (disabled under DS-001 算力限制 unless lifted by 算力共振; 100% under 算力乱流).
 */

export const CHARACTERISTICS = Object.freeze({
  jianying: Object.freeze({
    id: 'jianying',
    name: '坚硬',
    star: 3,
    incomingMul: 0.9,
    description: '受到攻击伤害减少10%（独立乘区 REDUCE_TRAIT，不减固/粉/真伤）',
  }),
  qiangxi: Object.freeze({
    id: 'qiangxi',
    name: '强袭',
    star: 5,
    category: 1,
    outgoingMul: 1.08,
    description: '物理攻击伤害提升8%（乘算，对变威力生效）',
  }),
  jingshen: Object.freeze({
    id: 'jingshen',
    name: '精神',
    star: 5,
    category: 2,
    outgoingMul: 1.08,
    description: '特殊攻击伤害提升8%（乘算，对变威力生效）',
  }),
  jingzhun: Object.freeze({
    id: 'jingzhun',
    name: '精准',
    star: 5,
    accuracyMul: 1.1,
    description: '所有技能命中率×1.10（乘法叠加，93%命中可满命）',
  }),
  shunsha: Object.freeze({
    id: 'shunsha',
    name: '瞬杀',
    star: 5,
    instakillPct: 3,
    probabilistic: true,
    resonanceGroup: true,
    description: '攻击技能命中时3%概率瞬杀对手（DS-001 算力限制下失效；触发算力共振解除限制，算力乱流下100%）',
  }),
  zhanli: Object.freeze({
    id: 'zhanli',
    name: '颤栗',
    star: 5,
    category: 1,
    statusId: 7, // 害怕
    chancePct: 8,
    activeToxic: true,
    probabilistic: true,
    description: '物攻命中时8%令对手害怕（主动毒：穿抗性/次免/弹控/星执转化；算力乱流下100%）',
  }),
  jingdian: Object.freeze({
    id: 'jingdian',
    name: '静电',
    star: 5,
    category: 1,
    statusId: 5, // 麻痹
    chancePct: 8,
    activeToxic: true,
    probabilistic: true,
    description: '物攻命中时8%令对手麻痹（主动毒：穿抗性/次免/弹控/星执转化；算力乱流下100%）',
  }),
  huishen: Object.freeze({
    id: 'huishen',
    name: '回神',
    star: 5,
    chancePct: 8,
    probabilistic: true,
    resonanceGroup: true,
    description: '体力降至≤1/8时8%概率回满体力（DS-001 算力限制下失效；触发算力共振解除限制，算力乱流下100%）',
  }),
});

/** Default Peak characteristics loaded from simulator/spirit-loadouts.json (68 spirits with a curated characteristic; null/omitted stays unset). */
const SPIRIT_LOADOUTS = (() => {
  if (!IS_NODE) return {};
  try {
    const SPIRIT_LOADOUTS_PATH = fileURLToPath(new URL('../spirit-loadouts.json', import.meta.url));
    return JSON.parse(fs.readFileSync(SPIRIT_LOADOUTS_PATH, 'utf8')).spirits ?? {};
  } catch {
    return {};
  }
})();
export const FIXED_CHARACTERISTICS_36P = Object.freeze(Object.fromEntries(
  Object.values(SPIRIT_LOADOUTS)
    .filter((entry) => entry?.characteristic)
    .map((entry) => [Number(entry.id), entry.characteristic]),
));

export function characteristicById(id) {
  if (id == null || id === '') return null;
  const row = CHARACTERISTICS[id];
  if (!row) throw Error(`未知特性 ${id}`);
  return row;
}

export function listCharacteristics() {
  return Object.values(CHARACTERISTICS);
}

export function defaultCharacteristicFor(monsterId) {
  return FIXED_CHARACTERISTICS_36P[Number(monsterId)] ?? null;
}

export function characteristicHardnessMul(target) {
  return target?.characteristic === 'jianying' ? CHARACTERISTICS.jianying.incomingMul : 1;
}

export function characteristicOffenseMul(self, moveCategory) {
  const ch = self?.characteristic ? CHARACTERISTICS[self.characteristic] : null;
  if (!ch || !ch.outgoingMul) return 1;
  return Number(moveCategory) === ch.category ? ch.outgoingMul : 1;
}

export function characteristicAccuracyMul(self) {
  return self?.characteristic === 'jingzhun' ? CHARACTERISTICS.jingzhun.accuracyMul : 1;
}

/** Whether 极渊DS-001 (4797) currently has 算力乱流 active this round (boosts probabilistic characteristics to 100%). */
export function hasDs001Turbulence(fighter, state) {
  if (!fighter || fighter.monsterId !== 4797) return false;
  const mark = fighter.traitState?.['ds:turbulence'];
  return Boolean(mark && mark.a === 1 && mark.b === (state?.round ?? 0));
}

/**
 * 极渊DS-001 算力共振判定（effectDes 295）：
 * 己方 DS-001 携带瞬杀/回神/顽强，且对方队伍（场上或场下）中存在同特性精灵时满足共振条件；
 * 触发算力共振后，本次在场解除算力限制并获得 +10% 临时体力上限直到下场。
 */
export function hasDs001ResonanceMatch(fighter, state, side) {
  if (!fighter || fighter.monsterId !== 4797) return false;
  const ch = fighter.characteristic ? CHARACTERISTICS[fighter.characteristic] : null;
  if (!ch?.resonanceGroup) return false;
  const foeSide = side != null ? 1 - side : (state?.fighters ? 1 - state.fighters.indexOf(fighter) : -1);
  if (foeSide < 0 || foeSide > 1) return false;
  const foeList = Array.isArray(state?.teams?.[foeSide])
    ? state.teams[foeSide]
    : (state?.fighters?.[foeSide] ? [state.fighters[foeSide]] : []);
  return foeList.some(f => f && f.characteristic === ch.id);
}

/**
 * 极渊DS-001 算力限制判定（effectDes 293）：
 * 处于算力限制时，自身的瞬杀/回神/顽强特性失效；仅在触发算力共振解除算力限制后方可生效。
 * 若单测未挂载 1987 魂印（无 ds:limit 标记），则默认 DS-001 受算力限制、对方存在同特性触发共振时解除。
 */
export function isDs001ComputeLimited(fighter, state, side) {
  if (!fighter || fighter.monsterId !== 4797) return false;
  const ch = fighter.characteristic ? CHARACTERISTICS[fighter.characteristic] : null;
  if (!ch?.resonanceGroup) return false;
  const limitMark = fighter.traitState?.['ds:limit'];
  if (limitMark) return limitMark.a === 1;
  return !hasDs001ResonanceMatch(fighter, state, side);
}

/** @deprecated Alias kept for backward compatibility; returns whether DS-001's characteristic is disabled by 算力限制. */
export function isDs001ResonanceBlocked(fighter, state, side) {
  return isDs001ComputeLimited(fighter, state, side);
}

/** 英雄之诫（4800 耀武辉遗，下场保留）：所有特性中概率 ≤50% 的效果降至 0%，>50% 的效果提至 100%。 */
export function hasHeroPrecept(fighter) {
  return fighter?.traitState?.['wuji:heroPrecept']?.a === 1;
}

export function applyHeroPreceptChance(fighter, chance) {
  if (!hasHeroPrecept(fighter)) return chance;
  return chance <= 50 ? 0 : 100;
}

/** Effective trigger chance (0..100) for probabilistic characteristics (瞬杀 / 颤栗 / 静电 / 回神). */
export function effectiveCharacteristicChance(fighter, state, side) {
  const ch = fighter?.characteristic ? CHARACTERISTICS[fighter.characteristic] : null;
  if (!ch?.probabilistic) return 0;
  if (isDs001ComputeLimited(fighter, state, side)) return 0;
  const base = hasDs001Turbulence(fighter, state) ? 100 : (ch.instakillPct ?? ch.chancePct ?? 0);
  return applyHeroPreceptChance(fighter, base);
}
