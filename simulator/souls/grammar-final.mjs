// Batch 29 round 2 closing grammar (soul-rules-8): the remaining clauses that map onto existing primitives.
// Closed like the other grammars: a clause that does not match returns null. Matches are flagged `engine: true`.
import {STATUS_DEFS} from '../statuses.mjs';

export const FULL_HP_TURN_ASSUMPTION = '“每回合开始时，如果自身满体力”按回合开始时点判定（体力等于最大体力）；满足则对手防御等级 -N，每回合都可触发，效果在对手身上按能力等级规则生效。';
export const FOE_ABNORMAL_END_ASSUMPTION = '“每回合结束时，如果对手处于异常状态”按回合结束时点判定；满足则自身速度等级 +1，每回合都可累计。';
export const FIRST_TURN_PRIORITY_ASSUMPTION = '“出战时第一回合”指战斗第 1 回合：该回合持有者的所有技能（含状态技能）先制 +1，之后不生效。';
export const PERMANENT_ATTACK_ASSUMPTION = '“激活特效攻击力增加8%”按常驻效果理解：攻击类伤害 +8%（与“攻击伤害提升”同一规则），整场生效。';
export const SELF_PP_REFUND_ASSUMPTION = '“自身处于能力提升时使用技能不消耗PP”：使用技能时若持有者处于任一能力提升状态，本次出招消耗的 PP 全部返还（skillCast 后返还）。';
export const BOSS_TIER_IMMUNITY_ASSUMPTION = '“免疫所有异常状态（boss免疫）”按高级免疫理解（decision 2026-11-03）：与 boss 的免疫同级，无视免疫的效果（bypassTraitImmunity，如“无视boss特效中的免疫异常状态”）也无法穿透；其余“回合开始时免疫异常”等低级免疫仍可被无视。';
export const REFLECT_STATUS_ASSUMPTION = '“死亡时反弹自身所处的异常状态”：持有者被击败时，把它当时身上的异常状态依次施加给对手（走普通施加判定，受免疫与概率影响）。同条的“死亡时下一只出战精灵继承能力提升状态”在单挑中不结算（单挑在击败对手时结束），整条标为 model。';
export const LOST_HP_POWER_ASSUMPTION = '“体力每损失1%，技能伤害提升N%”（decision 2026-11-03）：已损失体力中前 50% 的部分每 1% 加 1%，超过 50% 的部分每 1% 加 2%；损失百分比按向下取整计，作为造成伤害的乘区，与其他伤害加成相乘。“每回合恢复150点体力”为回合结束回血。';
export const BURN_WINDOW_ASSUMPTION = '“当回合若自身/对手处于烧伤状态”以判定时点的烧伤状态为准：自身烧伤时造成的伤害 +50%；对手烧伤时，回合结束后自身恢复 1/3 最大体力。';

const statusId = name => Object.values(STATUS_DEFS).find(def => def.name === name)?.id;
const BURN = statusId('烧伤');

/** Returns {family, rules, assumptions, engine: true} or null. `hook` is the timing already consumed by compile.mjs. */
export function finalAtom(text, hook) {
  let m;
  // 97: 对手处于异常状态时则自身速度+1 (decision: 每回合结束时 check).
  if (!hook && (m = text.match(/^对手处于异常状态时则自身速度\+(\d+)$/))) {
    return {family: 'foe-abnormal-stage', engine: true, assumptions: [FOE_ABNORMAL_END_ASSUMPTION], rules: [
      {hook: 'turnEnd', if: [{op: 'hasStatus', who: 'foe', present: true}], then: [{op: 'stage', target: 'self', stat: 'spd', delta: Number(m[1])}]},
    ]};
  }
  // 243: 出战时第一回合自身所有技能先制 (decision: 先制 +1).
  if (hook === 'onEntry' && (m = text.match(/^第一回合自身所有技能先制(?:\+(\d+))?$/))) {
    const n = m[1] ? Number(m[1]) : 1;
    return {family: 'first-turn-priority', engine: true, assumptions: [FIRST_TURN_PRIORITY_ASSUMPTION], rules: [
      {hook: 'priority', if: [{op: 'battleRound', n: 1}], then: [{op: 'addPriority', n}]},
    ]};
  }
  // 273: 阿萨斯激活特效攻击力增加8% (decision: 常驻, attack-type damage +8%).
  if (!hook && (m = text.match(/^阿萨斯激活特效攻击力增加(\d+)%$/))) {
    return {family: 'permanent-attack-increase', engine: true, assumptions: [PERMANENT_ATTACK_ASSUMPTION], rules: [
      {hook: 'modifyOutgoing', op: 'mulOutgoing', pct: Number(m[1])},
    ]};
  }
  // 132: 自身处于能力提升时使用技能不消耗PP.
  if (!hook && (m = text.match(/^自身处于能力提升时使用技能不消耗PP$/))) {
    return {family: 'skill-pp-refund', engine: true, assumptions: [SELF_PP_REFUND_ASSUMPTION], rules: [
      {hook: 'skillCast', if: [{op: 'hasStatus', kind: 'statUp'}], then: [{op: 'refundPP'}]},
    ]};
  }
  // 134 (two clauses, one per text): 当回合若自身处于烧伤状态，则自身造成的伤害提升50%
  if (!hook && (m = text.match(/^当回合若自身处于烧伤状态[，,]则自身造成的伤害提升(\d+)%$/))) {
    return {family: 'burn-window', engine: true, assumptions: [BURN_WINDOW_ASSUMPTION], rules: [
      {hook: 'modifyOutgoing', if: [{op: 'hasStatus', who: 'self', id: BURN}], then: [{op: 'mulOutgoing', pct: Number(m[1])}]},
    ]};
  }
  // 134: 当回合若对手处于烧伤状态，则当回合结束后自身恢复1/3最大HP
  if (!hook && (m = text.match(/^当回合若对手处于烧伤状态[，,]则当回合结束后自身恢复1\/(\d+)最大HP$/))) {
    return {family: 'burn-window', engine: true, assumptions: [BURN_WINDOW_ASSUMPTION], rules: [
      {hook: 'turnEnd', if: [{op: 'hasStatus', who: 'foe', id: BURN}], then: [{op: 'heal', fraction: Number(m[1])}]},
    ]};
  }
  // 103 (second half): 死亡时反弹自身所处的异常状态; the first half is in compile.mjs (single-battle list).
  if (text === '死亡时反弹自身所处的异常状态' && (hook == null || hook === 'onKo')) {
    return {family: 'death-reflect-status', engine: true, assumptions: [REFLECT_STATUS_ASSUMPTION], rules: [
      {hook: 'onKo', op: 'reflectOwnStatus'},
    ]};
  }
  // 362: 体力每损失1%，技能伤害提升1% (first 50% of the lost HP) and 体力低于1/2后 ... 2% (beyond 50%).
  if (!hook && (m = text.match(/^体力每损失1%[，,]技能伤害提提?升1%$/))) {
    return {family: 'lost-hp-power', engine: true, assumptions: [LOST_HP_POWER_ASSUMPTION], rules: [
      {hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 1, from: 0, to: 50},
    ]};
  }
  if (!hook && (m = text.match(/^体力低于1\/2后[，,]体力每损失1%[，,]技能伤害提升2%$/))) {
    return {family: 'lost-hp-power', engine: true, assumptions: [LOST_HP_POWER_ASSUMPTION], rules: [
      {hook: 'modifyOutgoing', op: 'mulOutgoingPerMissing', per: 2, from: 50, to: 100},
    ]};
  }
  // 321: 免疫所有异常状态（boss免疫）: high-tier (高级) immunity, see BOSS_TIER_IMMUNITY_ASSUMPTION.
  if (!hook && text === '免疫所有异常状态（boss免疫）') {
    return {family: 'status-immunity-boss', engine: true, assumptions: [BOSS_TIER_IMMUNITY_ASSUMPTION], rules: [
      {op: 'immuneStatus', tier: 'boss'},
    ]};
  }
  return null;
}
