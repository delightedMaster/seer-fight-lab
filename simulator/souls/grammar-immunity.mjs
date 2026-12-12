// Batch 29 round 2, group B: immunity wording. `immunityAtom` is called from compile.mjs atom(); it returns null
// unless the whole clause is one of the closed forms below. Timing and BOSS qualifiers are applied by the caller
// (compile.mjs clause), so these forms never parse their own 满体力时 / 先出手时 / （BOSS无效）.
// Probability is rolled with the battle RNG at every attempt (traits/index.mjs traitBlocks / traitCritImmunity).

export const CRIT_IMMUNITY_ASSUMPTION = '致命一击免疫约定：对手的攻击在致命一击判定成立且造成伤害时，按概率掷一次，成功则该段伤害为 0（整段免疫，不只去掉致命一击的 2 倍加成）；未暴击或伤害为 0 时不掷骰；多段攻击每段独立判定；致命一击的防御强化清除因未造成伤害而不结算。';
export const STATUS_CHANCE_ASSUMPTION = '概率免疫异常约定：每次异常状态施加（技能、特性、魂印）前独立掷一次，成功则该次施加失败；先于施加概率与护盾等其他判定；转化类异常（感染、冰封等）不掷骰。';
export const STAT_CHANCE_ASSUMPTION = '概率免疫能力下降约定：每次能力下降结算前独立掷一次，成功则该次下降不生效；能力提升不受影响。';
export const PRIORITY_ASSUMPTION = '“先制技能”“先手技能”“带有先手效果的技能”均指招式先制值大于 0 的技能，与「先制技能」约定相同；判定的是对手本回合的招式，无论其先后手。';
export const ORDER_ASSUMPTION_R2 = '“对方先出手”按本回合实际先后出手（movedFirst）判断，仅在对方实际先于本方出招的时点生效，对方被控或放弃出手时不满足。';
export const TIMED_FIRST_ASSUMPTION = '“先出手时N回合内”：先出手一方完成出招的当回合起算，计为第 1 回合，共 N 个回合（含当回合）内有效，之后失效；对手的同类异常在窗口内施加时失败。';
export const SHIELD_CHARGE_ASSUMPTION = '“得到一块护盾，免疫一次异常状态”：原文未给出护盾点数，按一次异常状态免疫的次数计，不吸收伤害；原文未写获得时点，按登场时获得。';
export const STATUS_CAP_ASSUMPTION = '持续一回合约定：自身受到的异常状态（技能、特性、魂印施加，含被反弹到对手的部分）持续回合固定为 1，不论源文写明几回合，也不掷 2~3 回合；转化类异常与易燃等转化不受影响；原文未写时点，按登场时生效。';
export const ROUND_PROTECT_ASSUMPTION = '回合类效果保护约定：自身的回合类效果不可被消除（消回合、消除对手回合类效果均无效），与技能效果 821 一致；永久生效，不计次数。';
export const CRIT_REFLECT_ASSUMPTION = '致命一击反弹约定：免疫的致命一击伤害（倍率之后、护盾与减伤之前）原样反弹给攻击方，按直接扣血结算（不经护盾、护罩）；攻击方被击倒时按击倒结算。';
export const KO_STATUS_ASSUMPTION = '击倒时的异常约定：本方被击倒的那一刻，对手按概率被施加异常，判定与其他施加一致（独立掷骰、受对手免疫影响）。';

function percentOf(token) {
  const n = Number(token);
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
}

// Each form: [regex, builder(match, hook) -> {family, assumptions, rules} | null].
const FORMS = [
  // 19 / 257: a crit that lands on the holder deals no damage with the chance given (100% = deterministic).
  [/^(?:圣皇)?(?:有)?(?:(\d+)%(?:的)?(?:概率)?)?免疫对手致命一击造成的伤害$/, (m, hook) => {
    if (hook) return null;
    const p = m[1] == null ? 100 : percentOf(m[1]);
    if (p == null) return null;
    return {family: 'crit-damage-immunity', assumptions: [CRIT_IMMUNITY_ASSUMPTION],
      rules: [p === 100 ? {op: 'immuneFoeCrit'} : {op: 'immuneFoeCrit', chancePercent: p}]};
  }],
  // 25: status immunity rolled per attempt. 100% is compiled by compile.mjs as a deterministic immunity.
  [/^(\d+)%(?:的)?(?:概率)?免疫(?:受到的|所有)?异常状态$/, (m, hook) => {
    const p = percentOf(m[1]);
    if (hook || p == null || p === 100) return null;
    return {family: 'status-immunity-chance', assumptions: [STATUS_CHANCE_ASSUMPTION], rules: [{op: 'immuneStatus', chancePercent: p}]};
  }],
  // 27 (second clause): stat-down immunity rolled per drop; the 满体力时 condition is applied by the caller.
  [/^(\d+)%(?:的)?(?:概率)?免疫(?:受到的|所有)?能力下降(?:状态)?$/, (m, hook) => {
    const p = percentOf(m[1]);
    if (hook || p == null || p === 100) return null;
    return {family: 'stage-immunity-chance', assumptions: [STAT_CHANCE_ASSUMPTION], rules: [{op: 'immuneStatus', kind: 'statDown', chancePercent: p}]};
  }],
  // 76 / 240: immune to statuses while the foe uses a priority move (招式先制值大于 0).
  [/^(?:对方使用先制时[，,]?我方不会出现异常状态|对手使用先手技能时[，,]?自身免疫异常状态)$/, (m, hook) => {
    if (hook) return null;
    return {family: 'priority-status-immunity', assumptions: [PRIORITY_ASSUMPTION],
      rules: [{if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'immuneStatus'}]}]};
  }],
  // 353 (first clause): immune for the round when the foe acted first.
  [/^若对方先出手则本回合免疫异常状态$/, (m, hook) => {
    if (hook) return null;
    return {family: 'order-status-immunity', assumptions: [ORDER_ASSUMPTION_R2], rules: [{if: [{op: 'movedFirst', value: false}], then: [{op: 'immuneStatus'}]}]};
  }],
  // 353 (second clause): damage from a foe's priority move is reduced; the （BOSS无效） suffix is applied by the caller.
  [/^若对手使用带有先手效果的技能[，,]?则受到伤害减少(\d+)%$/, (m, hook) => {
    const pct = Number(m[1]);
    if (hook || !(pct > 0 && pct < 100)) return null;
    return {family: 'priority-incoming-reduction', assumptions: [PRIORITY_ASSUMPTION],
      rules: [{hook: 'modifyIncoming', if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'mulIncoming', pct: -pct}]}]};
  }],
  // 199 / 436 (first clause, after the caller strips 先出手时 and sets hook afterSkill and movedFirst): a window that
  // starts on the first mover's skill. The always-true guard keeps the timed node's own hook (conditional() strips the
  // hook of a direct body), so the immunity scan can see the running window.
  [/^(\d+)回合内免疫异常状态$/, (m, hook) => {
    const n = Number(m[1]);
    if ((hook !== 'afterSkill' && hook !== 'beforeSkill') || !(Number.isInteger(n) && n >= 1)) return null;
    return {family: 'timed-status-immunity', assumptions: [TIMED_FIRST_ASSUMPTION], engine: true,
      rules: [{hook, if: [{op: 'turnAtLeast', n: 0}], then: [{hook, duration: 'nTurns', n,
        actions: [{op: 'immuneStatus'}]}]}]};
  }],
  // 199 / 436 (second clause, after the caller strips 后出手时): heal a fraction of max HP right after the skill.
  [/^立即恢复1\/(\d+)体力$/, (m, hook) => {
    const n = Number(m[1]);
    if (hook !== 'afterSkill' || !(Number.isInteger(n) && n >= 1)) return null;
    return {family: 'timed-heal', assumptions: [], rules: [{hook: 'afterSkill', op: 'heal', fraction: n}]};
  }],
  // 49: one shield charge; each status attempt that the charge blocks consumes it.
  [/^得到一块护盾[，,]免疫一次异常状态$/, (m, hook) => {
    if (hook) return null;
    return {family: 'status-immunity-charge', assumptions: [SHIELD_CHARGE_ASSUMPTION],
      rules: [{hook: 'onEntry', duration: 'nTimes', n: 1, actions: [{op: 'immuneStatus'}]}]};
  }],
  // 32 / 48: statuses on the holder last one round.
  [/^所有自身受到的异常状态只持续一回合$/, (m, hook) => {
    if (hook) return null;
    return {family: 'status-duration-cap', assumptions: [STATUS_CAP_ASSUMPTION], rules: [{hook: 'onEntry', op: 'statusTurnCap', turns: 1}]};
  }],
  // 120: the holder's round-class effects cannot be cleared.
  [/^回合类效果无法被消除$/, (m, hook) => {
    if (hook) return null;
    return {family: 'round-effect-protect', assumptions: [ROUND_PROTECT_ASSUMPTION], rules: [{hook: 'onEntry', op: 'protectRoundEffects'}]};
  }],
  // 133 (first clause): the holder takes no damage from foe crits and reflects them.
  [/^免疫并反弹对手造成的致命一击$/, (m, hook) => {
    if (hook) return null;
    return {family: 'crit-reflect-immunity', assumptions: [CRIT_REFLECT_ASSUMPTION], rules: [{op: 'immuneFoeCrit', reflect: true}]};
  }],
  // 133 (second clause): on the holder's faint, the foe may be paralysed.
  [/^死亡时对手有(\d+)%概率瘫痪$/, (m, hook) => {
    const p = percentOf(m[1]);
    if (hook || p == null) return null;
    return {family: 'ko-status', assumptions: [KO_STATUS_ASSUMPTION], rules: [{hook: 'onKo', op: 'inflict', target: 'foe', status: '瘫痪', chance: p}]};
  }],
];

/** Returns {family, assumptions, rules, engine?} for an immunity clause, or null when the text is not one. */
export function immunityAtom(text, hook) {
  for (const [re, build] of FORMS) {
    const m = text.match(re);
    if (!m) continue;
    const built = build(m, hook);
    if (built) return built;
  }
  return null;
}
