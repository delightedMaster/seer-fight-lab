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

/** Fixed Peak characteristics for all 36 meta monsters (+ 13311 圣光灵神SP). */
export const FIXED_CHARACTERISTICS_36P = Object.freeze({
  // Top 30 READY Peak roster
  4186: 'jingshen',  // 镇世·乔特鲁德（特攻爆攻）
  4766: 'qiangxi',   // 灭战神决·盖亚（物攻导图强袭）
  3311: 'jianying',  // 圣光灵神（偏bulk坚硬）
  13311: 'jianying', // 圣光灵神SP
  4950: 'qiangxi',   // 帝皇之戎（物攻爆攻强袭）
  4000: 'jianying',  // 薇尔诗（盾体导图坚硬）
  3432: 'qiangxi',   // 柯尔霍德（攻体物攻强袭）
  4946: 'jianying',  // 万霆神律·雷伊（bulk坚硬）
  4800: 'qiangxi',   // 无极圣武（爆攻物攻强袭）
  3788: 'qiangxi',   // 混元天尊（攻体物攻强袭）
  3586: 'qiangxi',   // 战之狂热·英卡洛斯（用户拍板强袭）
  3673: 'jingzhun',  // 艾夏拉（用户拍板精准，净灵咒93%×1.1→100%）
  3516: 'jianying',  // 混沌地王莱茵哈特（炸盾导图必选坚硬）
  3056: 'qiangxi',   // 圣甲·盖亚（严禁坚硬，选强袭）
  4903: 'jingshen',  // 帝录天锋（攻70/特143特攻，选精神）
  4930: 'qiangxi',   // 帝皇铠甲（导图强袭）
  3847: 'qiangxi',   // 魂帝·天循道（严禁坚硬防卡300阈值，选强袭）
  4500: 'jingshen',  // 武心婵（特攻精神）
  3425: 'qiangxi',   // 圣灵守护奥斯卡（攻速物攻强袭）
  3541: 'jingshen',  // 魔灵王·斯摩亚蒂（特攻导图精神）
  4797: 'zhanli',    // 极渊DS-001（固定颤栗，算力乱流100%主动控）
  4676: 'jianying',  // 神觉·米斯蒂克（攻略首选坚硬）
  3550: 'jianying',  // 天启帝君（当前环境绝对主流坚硬）
  3711: 'jingshen',  // 圣光莫妮卡（165特攻导图精神）
  4911: 'jianying',  // 星光·艾欧丽娅（bulk坚硬）
  4677: 'jianying',  // 星辰万象·天启星魂（盾体叠盘坚硬）
  3896: 'jianying',  // 伽玛星魂（导图全套坚硬）
  4995: 'shunsha',   // 镇世神岳·玄武（用户拍板瞬杀）
  4643: 'jingshen',  // 蓓丽安特（导图精神）
  4762: 'jianying',  // 湮灭之主·咤克斯（严禁瞬杀，选坚硬）
  3524: 'qiangxi',   // 乔列尼德（导图强袭，吃5连击变威力）
  // Batch 7 (+6 monsters = 36 total)
  3637: 'qiangxi',   // 不灭地威·萨瑞卡（严禁坚硬防卡340/350阈值，选强袭）
  3740: 'jianying',  // 怒涛·沧岚（联防/失盾扛伤坚硬）
  4126: 'jingshen',  // 乌拉诺斯（极速特攻精神）
  4712: 'jianying',  // 龙琰（全属性直伤，必选坚硬）
  3741: 'jianying',  // 上古魔尊·库贝萨（盾体消耗坚硬）
  4971: 'jianying',  // 黄月英（配合负先制50%减伤选坚硬）
  // Batch 8 (+2 monsters = 39 total)
  4947: 'qiangxi',   // 不灭战魂·盖亚（物攻爆攻强袭）
  4661: 'jianying',  // 无为觉者（水桶六维站场坚硬）
  // Batch 9 (+6 monsters = 45 total)
  4599: 'jianying',  // 灵巢之主·索杰德尔（攻盾体坚硬）
  3414: 'jingshen',  // 混沌魔君索伦森（特攻精神）
  3613: 'jianying',  // 芳馨·茉蕊儿觉醒（攻盾体坚硬）
  4421: 'qiangxi',   // 赤胆游龙·赵云（物攻强袭）
  4354: 'jingshen',  // 狂沙之主·萨特进阶（特攻精神）
  4554: 'jianying',  // 圣谕邪魇（盾体坚硬）
  // Batch 10 (+7 monsters = 52 total)
  5000: 'jingshen',  // 圣灵谱尼（特攻精神）
  3577: 'qiangxi',   // 光之惩戒·英卡洛斯（物攻强袭）
  3986: 'jianying',  // 启灵元神（盾体坚硬）
  3739: 'jianying',  // 玛洛迪斯（树海盾体坚硬）
  4808: 'qiangxi',   // 讳迹·米修莉（物攻强袭）
  4125: 'qiangxi',   // 洪荒·列奥尼达进阶（物攻强袭）
  4004: 'jianying',  // 圣光格劳瑞进阶（坚硬）
  // Batch 12 (+8 monsters)
  4749: 'qiangxi',   // 对神兵器肯扎特（物攻强袭）
  3291: 'jianying',  // 瀚宇星皇（盾体坚硬）
  4732: 'jianying',  // 闪光皮神（站场坚硬）
  4942: 'jingshen',  // 极度冰凌·阿克希亚（特攻精神）
  4586: 'jingshen',  // 空元行者（特攻精神）
  3407: 'jianying',  // 格劳恩斯觉醒（压体攻盾坚硬）
  4622: 'jianying',  // 希拓（站场叠战意坚硬）
  4761: 'jianying',  // 琉梦（盾体坚硬）
  4358: 'jingshen',  // 杰特洛（特攻精神）
  3886: 'jianying',  // 冰魄·柯尔德（坚硬）
  3507: 'qiangxi',   // 冥王·苍月影（强袭）
  // Batch 14 (+5 sparring monsters = 75 total)
  4510: 'jianying',  // 卫岳（双攻均衡高双防站场坚硬）
  4840: 'jingshen',  // 霞冠·星礼（特攻精神）
  4853: 'jingshen',  // 梅赫维特（特攻精神）
  4355: 'jingshen',  // 终末大天使（特攻精神）
  4648: 'qiangxi',   // 星光·鲁斯王（全技能必爆物攻强袭）
});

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
