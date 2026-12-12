// Batch 29 round 2 grammar (stateful): counting per turn / per use / per HP, and "next N rounds" windows.
// Closed like the other grammars: a clause that does not match returns null. Every match is flagged `engine: true`,
// which is the only way a clause may carry the 下回合 gate word that compile.mjs otherwise rejects.
// The counter and window primitives live in traits/stateful-ops.mjs (counters) and traits/index.mjs (nexts duration).
import {UNTIMED_ASSUMPTION} from './grammar-damage.mjs';
import {NEXT_TURN_ASSUMPTION, NO_DAMAGE_ASSUMPTION} from './grammar-engine.mjs';

const CHINESE_COUNT = {一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5};

export const COUNTER_TURN_ASSUMPTION = '“每回合”的计数在回合结束时点累加：第 1 回合为基础值（或 0 起算），之后每个回合结束累加一次，下一回合起生效。';
export const COUNTER_USE_ASSUMPTION = '“每次使用伤害技能”按攻击技能完成结算（afterSkill）计次，未命中不计；本次出招的威力不含本次计次的增益，下一次出招起生效。';
export const COUNTER_HIT_CHANCE_ASSUMPTION = '“每降低N点体力”按持有者当前最大体力与当前体力之差计：每满 N 点提升一档概率；攻击技能成功结算后判定（afterAttack），未命中不判定。';
export const COUNTER_FROST_ASSUMPTION = '源说明未写基础概率，“额外增加”按基础 0% 理解：每回合结束累加 10%（上限 100%），由持有者攻击技能命中对手后判定冻伤；状态技能与未命中不判定。';
export const CHARGE_ASSUMPTION = '“每经过N回合”按回合结束时点计：第 N、2N…回合结束各积蓄一次，可累计、不设上限；下一次结算成功的攻击技能消耗一次积蓄，威力提升 150%，并在伤害结算后按造成伤害恢复自身体力（先于消耗）；未命中不消耗。';
export const PERIOD_ASSUMPTION = '“登场后每N回合”按战斗回合计：第 N、2N…回合（登场所在回合为第 1 回合）内，持有者的攻击必定致命一击；单挑中登场即战斗开始。';
export const ENTRY_BUFF_ASSUMPTION = '“出场时”在单挑中等同于战斗开始：对伤害的增减在登场时点挂上，之后整场生效。';
export const KO_COUNT_ASSUMPTION = '“每击败一只精灵”以持有者攻击技能结算后对手体力归零计次。单挑中击败对手即战斗结束，计数不影响任何后续结算，此条在单挑中无可观察效果，仅保留计数以便多精灵场景核对。';
export const NEXT_TWO_ASSUMPTION = '“下两回合”从受到攻击之后的下一个完整回合起算，连续两个完整回合生效；再次受到攻击时刷新：窗口未结束则从当前回合起顺延至再两回合后（取并集，不叠加）；受到攻击时未结束的部分不回溯。';
export const FIRST_MOVE_ASSUMPTION = '“先出手”以本回合持有者的攻击技能完成结算（afterSkill）为准：未命中、被控制、技能被对手魂印令其失效或未出手的回合不计。“下回合速度+1”按速度等级 +1 计算（与能力等级变化同一倍率规则），仅影响下一回合的行动顺序。';
export const REFLECT_PERCENT_ASSUMPTION = '反馈按本次攻击造成的实际 HP 损失计（护盾完全吸收或 0 伤害不反馈），在受击伤害结算后判定；“（boss无效）”只限定反馈部分，固定伤害照常。';
export const ABSORB_STEP_ASSUMPTION = '“第一战斗阶段结束时”起每个回合结束时吸收：第 N 回合结束吸收对手最大体力的 min(N,上限)/单位，单位为 1/9，上限 1/3；吸收量向下取整，按整句 boss 限定（boss无效）。';

const TURN = '(?:下(?:2|两|二)回合)';
/** Returns {family, rules, assumptions, engine: true} or null. `hook` is the timing already consumed by compile.mjs. */
export function statefulAtom(text, hook) {
  let m;
  // --- per-turn growth ------------------------------------------------------------------------------------------
  // 212: 附加50点固定伤害,每回合增加50点,最多300点 (the counter is the extra over the base; cap = total - base).
  if (!hook && (m = text.match(/^附加(\d+)点固定伤害[，,]每回合增加(\d+)点[，,]最多(\d+)点$/))) {
    const base = Number(m[1]), step = Number(m[2]), total = Number(m[3]);
    if (total < base || step <= 0) return null;
    return {family: 'stateful-counter', engine: true, assumptions: [UNTIMED_ASSUMPTION, COUNTER_TURN_ASSUMPTION], rules: [
      {hook: 'afterAttack', op: 'counterDealFixed', key: 'fixedGrow', base},
      {hook: 'turnEnd', op: 'counterAdd', key: 'fixedGrow', by: step, cap: total - base},
    ]};
  }
  // 363: 第一战斗阶段结束时吸收对手1/9最大体力,每回合增加1/9的吸收量,最多吸收1/3最大体力 (boss限定由 compile.mjs 包裹).
  if (!hook && (m = text.match(/^第一战斗阶段结束时吸收对手1\/(\d+)最大体力[，,]每回合增加1\/(\d+)的吸收量[，,]最多吸收1\/(\d+)最大体力$/))) {
    const unit = Number(m[1]), max = Number(m[3]);
    if (Number(m[2]) !== unit || unit % max !== 0) return null;
    return {family: 'stateful-counter', engine: true, assumptions: [ABSORB_STEP_ASSUMPTION], rules: [
      {hook: 'turnEnd', op: 'counterAdd', key: 'absorbStep', by: 1, cap: unit / max},
      {hook: 'turnEnd', op: 'counterDrain', key: 'absorbStep', div: unit},
    ]};
  }
  // 230: 令对手每回合额外增加10%冻伤概率 (base 0; see COUNTER_FROST_ASSUMPTION).
  if (!hook && (m = text.match(/^令对手每回合额外增加(\d+)%冻伤概率$/))) {
    return {family: 'stateful-chance', engine: true, assumptions: [COUNTER_FROST_ASSUMPTION], rules: [
      {hook: 'turnEnd', op: 'counterAdd', key: 'frostChance', by: Number(m[1]), cap: 100},
      {hook: 'afterAttack', op: 'counterInflict', key: 'frostChance', status: '冻伤'},
    ]};
  }
  // --- per use -----------------------------------------------------------------------------------------------------
  // 341: 每次使用伤害技能都能使自身技能威力提升5%,最高30%.
  if (!hook && (m = text.match(/^每次使用伤害技能都能使自身技能威力提升(\d+)%[，,]最高(\d+)%$/))) {
    const step = Number(m[1]), max = Number(m[2]);
    if (step <= 0 || max % step !== 0) return null;
    return {family: 'stateful-counter', engine: true, assumptions: [COUNTER_USE_ASSUMPTION], rules: [
      {hook: 'afterSkill', if: [{op: 'attackMove'}], then: [{hook: 'afterSkill', op: 'counterAdd', key: 'useStack', by: 1, cap: max / step}]},
      {hook: 'modifyOutgoing', op: 'counterPower', key: 'useStack', per: step},
    ]};
  }
  // --- per HP lost ---------------------------------------------------------------------------------------------------
  // 336: 攻击时有20%概率使对手瘫痪,每降低50点体力概率提升5%,最高50%.
  if (!hook && (m = text.match(/^攻击时有(\d+)%概率使对手(瘫痪)[，,]每降低(\d+)点体力概率提升(\d+)%[，,]最高(\d+)%$/))) {
    return {family: 'stateful-chance', engine: true, assumptions: [COUNTER_HIT_CHANCE_ASSUMPTION], rules: [
      {hook: 'afterAttack', op: 'inflictHpScaled', status: m[2], base: Number(m[1]), step: Number(m[4]), per: Number(m[3]), max: Number(m[5])},
    ]};
  }
  // --- periodic -------------------------------------------------------------------------------------------------------
  // 354: 每经过3回合，女警凯瑟琳会积蓄一次强力攻击，这次攻击威力将提升150%且造成伤害60%恢复自身血量.
  if (!hook && (m = text.match(/^每经过(\d+)回合[，,][^，,]*?会积蓄一次强力攻击[，,]这次攻击威力将提升(\d+)%且造成伤害(\d+)%恢复自身血量$/))) {
    const period = Number(m[1]);
    if (period < 1) return null;
    return {family: 'stateful-charge', engine: true, assumptions: [CHARGE_ASSUMPTION], rules: [
      {hook: 'turnEnd', if: [{op: 'roundEvery', n: period}], then: [{hook: 'turnEnd', op: 'counterAdd', key: 'charge', by: 1}]},
      {hook: 'modifyOutgoing', if: [{op: 'attackMove'}, {op: 'counterAtLeast', key: 'charge', n: 1}],
        then: [{hook: 'modifyOutgoing', op: 'powerPct', pct: Number(m[2])}]},
      {hook: 'afterAttackDamage', if: [{op: 'counterAtLeast', key: 'charge', n: 1}],
        then: [{hook: 'afterAttackDamage', op: 'heal', ofDamage: Number(m[3])}]},
      {hook: 'afterSkill', if: [{op: 'attackMove'}, {op: 'counterAtLeast', key: 'charge', n: 1}],
        then: [{hook: 'afterSkill', op: 'counterAdd', key: 'charge', by: -1, min: 0}]},
    ]};
  }
  // 238: 登场后每三回合，必定获得一次致命一击效果.
  if (!hook && (m = text.match(/^登场后每(\d+|[一二两三四五])回合[，,]必定获得一次致命一击效果$/))) {
    const period = CHINESE_COUNT[m[1]] ?? Number(m[1]);
    if (period < 1) return null;
    return {family: 'stateful-crit-period', engine: true, assumptions: [PERIOD_ASSUMPTION], rules: [
      {if: [{op: 'roundEvery', n: period}], then: [{op: 'mustCrit', chancePercent: 100}]},
    ]};
  }
  // --- kill count and entry buff (94) -----------------------------------------------------------------------------
  // 出场时自身造成的伤害提升5%、受到的伤害降低5%: a flag set on entry gates the two permanent modifiers.
  if (hook === 'onEntry' && (m = text.match(/^自身造成的伤害提升(\d+)%[、，,]受到的伤害降低(\d+)%$/))) {
    return {family: 'stateful-entry-buff', engine: true, assumptions: [ENTRY_BUFF_ASSUMPTION], rules: [
      {hook: 'onEntry', op: 'flagSet', key: 'entryBuff'},
      {hook: 'modifyOutgoing', if: [{op: 'flag', key: 'entryBuff'}], then: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: Number(m[1])}]},
      {hook: 'modifyIncoming', if: [{op: 'flag', key: 'entryBuff'}], then: [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -Number(m[2])}]},
    ]};
  }
  // 在一场战斗中，每击败一只精灵则自身造成的伤害提升10%、受到的伤害降低10%.
  if (!hook && (m = text.match(/^在一场战斗中[，,]每击败一只精灵则自身造成的伤害提升(\d+)%[、，,]受到的伤害降低(\d+)%$/))) {
    return {family: 'stateful-counter', engine: true, assumptions: [KO_COUNT_ASSUMPTION], rules: [
      {hook: 'afterAttack', if: [{op: 'foeHpBelowFlat', n: 1}], then: [{hook: 'afterAttack', op: 'counterAdd', key: 'koCount', by: 1}]},
      {hook: 'modifyOutgoing', op: 'counterMul', key: 'koCount', per: Number(m[1]), dir: 'out'},
      {hook: 'modifyIncoming', op: 'counterMul', key: 'koCount', per: Number(m[2]), dir: 'in'},
    ]};
  }
  // --- next-turn windows (119, 209, 352, 348, 369) ----------------------------------------------------------------
  // 119: 战斗阶段结束时，若自身体力低于对手体力，则下回合所有技能先制+2.
  if (hook === 'turnEnd' && (m = text.match(/^若自身体力低于对手体力[，,]则下回合所有技能先制\+(\d+)$/))) {
    return {family: 'stateful-next-turn', engine: true, assumptions: [NEXT_TURN_ASSUMPTION], rules: [
      {hook: 'turnEnd', if: [{op: 'hpCompare', compare: 'lt'}], then: [{hook: 'turnEnd', duration: 'nextTurn', refresh: true,
        actions: [{hook: 'priority', op: 'addPriority', n: Number(m[1])}]}]},
    ]};
  }
  // 352: 若本回合未受到伤害，则下回合所有技能先制+1，并且造成的伤害提升50%.
  if (!hook && (m = text.match(/^若本回合未受到伤害[，,]则下回合所有技能先制\+(\d+)[，,]并且造成的伤害提升(\d+)%$/))) {
    return {family: 'stateful-next-turn', engine: true, assumptions: [NO_DAMAGE_ASSUMPTION, NEXT_TURN_ASSUMPTION], rules: [
      {hook: 'turnEnd', if: [{op: 'damagedThisRound', present: false}], then: [{hook: 'turnEnd', duration: 'nextTurn', refresh: true, actions: [
        {hook: 'priority', op: 'addPriority', n: Number(m[1])},
        {hook: 'modifyOutgoing', op: 'mulOutgoing', pct: Number(m[2])},
      ]}]},
    ]};
  }
  // 209: 先出手时下回合自身速度+1 (the 先出手时 wrapper is applied by compile.mjs clause(), routed to beforeSkill).
  if ((hook === 'afterSkill' || hook === 'beforeSkill') && (m = text.match(/^下回合自身速度\+(\d+)$/))) {
    return {family: 'stateful-speed', engine: true, assumptions: [FIRST_MOVE_ASSUMPTION], rules: [
      {hook, duration: 'nextTurn', refresh: true, actions: [{hook: 'speed', op: 'speedStage', delta: Number(m[1])}]},
    ]};
  }
  // 348: 受到攻击时,将受到伤害的30%反馈给对手（boss无效），并且下两回合附加150点固定伤害.
  if (!hook && (m = text.match(/^受到攻击时[，,]将受到伤害的(\d+)%反馈给对手（boss无效）[，,]并且下两回合附加(\d+)点固定伤害$/))) {
    return {family: 'stateful-next-two', engine: true, assumptions: [REFLECT_PERCENT_ASSUMPTION, NEXT_TWO_ASSUMPTION], rules: [
      {hook: 'afterDamage', if: [{op: 'affectedBoss', value: 0}], then: [{hook: 'afterDamage', op: 'dealDamage', target: 'foe', channel: 'direct', ofDamage: Number(m[1])}]},
      {hook: 'afterHit', duration: 'nextTurns', n: 2, refresh: true, actions: [
        {hook: 'afterAttack', op: 'dealDamage', fixed: Number(m[2]), channel: 'fixed', target: 'foe'}]},
    ]};
  }
  // 369: 受到攻击则下2回合造成的伤害提高100%.
  if (!hook && (m = text.match(new RegExp(`^受到攻击则${TURN}造成的伤害提高(\\d+)%$`)))) {
    return {family: 'stateful-next-two', engine: true, assumptions: [NEXT_TWO_ASSUMPTION], rules: [
      {hook: 'afterHit', duration: 'nextTurns', n: 2, refresh: true, actions: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: Number(m[1])}]},
    ]};
  }
  return null;
}
