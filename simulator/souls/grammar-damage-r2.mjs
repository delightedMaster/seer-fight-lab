// Batch 29 r2 (damage souls, group C). damageR2Atom() is called from compile.mjs atom() and returns null unless the
// whole clause is one of the closed forms below. Every number is a literal parameter. scopeBossParts() handles the
// boss qualifiers that the source writes as separate clauses (after `;`), before the clauses are compiled.
import {PROBABILITY_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION, HIT_DAMAGE_ASSUMPTION} from './grammar-damage.mjs';
import {HIT_ASSUMPTION} from './grammar-timed.mjs';
import {WINDOW_CONVENTION} from './grammar-windows.mjs';
import {SURVIVE_ASSUMPTION} from './grammar-engine.mjs';

export const TURN_END_CHANCE_ASSUMPTION = '“有N%概率”在回合结束时判定一次（每回合独立判定一次，与每次使用技能的判定相互独立）。';
export const ROUND_DAMAGE_ASSUMPTION ='“本回合受到的伤害”按本回合内自身实际失去的体力累计（攻击、固定伤害、百分比伤害、异常跳伤与反伤合计，护盾吸收之后、体力截断之前的实际损失），回合结束时判断。';
export const CRIT_DAMAGE_ASSUMPTION = '“致命一击造成的伤害提升N%”按暴击倍率 200% 加上 N 个百分点计，即 ×(2+N/100)，在暴击判定后直接乘入伤害，不与其他乘区相乘；原文未写是加法还是乘法口径，按加法理解。';
export const FOE_HP_BASE_ASSUMPTION = '“对手体力的1/N”的基数取攻击前对手的当前体力（不含本次伤害）；“造成伤害”指攻击实际造成的体力损失（护盾吸收后），未命中的攻击不判断。';
export const FLAT_CUT_ASSUMPTION = '“受到伤害大于N”按攻击基础伤害判断（致命一击加成与护盾吸收之前）；减伤为平伤，在致命一击加成之后、护盾之前扣除，与「本回合受到伤害减少N点」同一管线。';
export const ALL_DAMAGE_ASSUMPTION = '“受到所有伤害减少N%”对攻击伤害按攻击伤害乘区计入；对固定伤害、百分比伤害、异常跳伤与反伤等非攻击的体力损失，按减伤后仍为正的数值乘以 (1-N%) 后直接扣血（护罩吸收之后）。';
export const DEF_IGNORE_ASSUMPTION = '“无视对手N%的防御属性”按对手防御能力值乘以 (1-N%) 计入伤害公式的防御项（能力等级之后、伤害公式之前）。';
export const BOTH_DEFENSE_ASSUMPTION = '“对手双防值之和”取结算时对手防御与特防的当前能力值（含能力等级）之和；固定伤害向下取整，按固定伤害管线结算。';
export const PANEL_PCT_ASSUMPTION = '“双防能力值提升N%”按开场面板值乘以 (1+N%) 向下取整计入，与常驻面板加成同样在战斗开始时结算，不改变体力。';
export const POWER_FLOOR_ASSUMPTION = '“威力提升至N”按技能威力不低于 N 取值（基础威力已高于 N 时不变），在技能的威力乘区之后设定。';
export const PP_REFUND_ASSUMPTION = '“使用技能不消耗PP”按概率在技能出手并支付 PP 后返还本次消耗的 PP；每次使用独立判定，未命中或被失效的技能同样返还。策略预测不计 PP 返还。';
export const GLYPH_ASSUMPTION = '源说明“异常状>态”中的“>”为显示符号错误，按“异常状态”理解（免疫全部异常状态，与「免疫异常状态」相同）。';
export const ONCE_TRIGGER_ASSUMPTION ='“（触发一次）”指保留体力并清除对手能力提升与回合类效果的结算在整场战斗中只发生一次（首次致死时）；窗口内其他致死不再保留。';

const bare = hook => hook == null;
const atHook = (hook, def) => hook == null || hook === def;
const INF = '(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)';
const GRASS = 1; // type id of 草 (skillTypes.json)

const FORMS = [
  // 38 / 39: crit damage multiplier
  [/^致命一击(?:造成的)?伤害(?:提升|提高|增加)(\d+)%$/, (m, hook) => bare(hook) && {family: 'crit-damage-increase',
    assumptions: [CRIT_DAMAGE_ASSUMPTION], rules: [{hook: 'modifyOutgoing', op: 'critDamage', pct: Number(m[1])}]}],
  // 118: turn-end status when the holder took little damage this round
  [new RegExp(`^自身受到的伤害不足(\\d+)[，,]?则战斗阶段结束时对手有(\\d+)%概率${INF}$`), (m, hook) => atHook(hook, 'turnEnd') && {
    family: 'turn-end-threshold-status', assumptions: [ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION], engine: true,
    rules: [{hook: 'turnEnd', if: [{op: 'roundDamageTaken', value: Number(m[1]), compare: 'lt'}],
      then: [{op: 'inflict', target: 'foe', status: m[3], chance: Number(m[2])}]}]}],
  // 167: heal after a heavy hit, and a PP refund on skill use
  [/^若对手造成的伤害超过(\d+)[，,]?则恢复(\d+)HP$/, (m, hook) => bare(hook) && {family: 'hit-heal-conditional',
    assumptions: [STRIKE_DAMAGE_ASSUMPTION, HIT_ASSUMPTION], engine: true,
    rules: [{hook: 'afterHit', if: [{op: 'strikeDamage', value: Number(m[1]), compare: 'gt'}], then: [{op: 'heal', flat: Number(m[2])}]}]}],
  [/^(\d+)%的概率使用技能不消耗PP$/, (m, hook) => bare(hook) && {family: 'pp-refund',
    assumptions: [PP_REFUND_ASSUMPTION, PROBABILITY_ASSUMPTION], engine: true,
    rules: [{hook: 'skillCast', op: 'refundPP', chance: Number(m[1])}]}],
  // 351: large hit is cut by a flat amount and clears the foe's turn effects
  [/^受到伤害大于(\d+)[，,]?则本次伤害减少(\d+)点且消除对手回合类效果$/, (m, hook) => bare(hook) && {family: 'incoming-flat-clear',
    assumptions: [FLAT_CUT_ASSUMPTION], engine: true, rules: [{hook: 'modifyIncoming',
      if: [{op: 'incomingCompare', value: Number(m[1]), compare: 'gt'}],
      then: [{op: 'flatIncoming', n: Number(m[2])}, {op: 'clearEffect', target: 'foe', what: 'turnEffect'}]}]}],
  // 338 / 554: threshold fixed damage, and threshold heal (both compare with the foe's HP before the strike)
  [/^若造成伤害小于对手体力的1\/(\d+)[，,]?则追加(\d+)点固定伤害$/, (m, hook) => atHook(hook, 'afterAttack') && {family: 'attack-threshold-fixed-damage',
    assumptions: [FOE_HP_BASE_ASSUMPTION], engine: true, rules: [{hook: 'afterAttack',
      if: [{op: 'dealtVsFoeHp', fraction: Number(m[1]), compare: 'lt'}],
      then: [{op: 'dealDamage', target: 'foe', fixed: Number(m[2]), channel: 'fixed'}]}]}],
  [/^若伤害大于对手体力1\/(\d+)[，,]?则造成伤害的(\d+)%恢复自身体力$/, (m, hook) => atHook(hook, 'afterAttackDamage') && {
    family: 'attack-threshold-heal', assumptions: [FOE_HP_BASE_ASSUMPTION], engine: true,
    rules: [{hook: 'afterAttackDamage', if: [{op: 'dealtVsFoeHp', fraction: Number(m[1]), compare: 'gt'}],
      then: [{op: 'heal', ofDamage: Number(m[2])}]}]}],
  // 340: turn-end heal of the missing HP, and a once-only lethal survival on entry
  [/^每次战斗阶段结束时[，,]?恢复自身已损失血量的(\d+)%（死亡则不恢复）$/, (m, hook) => {
    const pct = Number(m[1]);
    if (!atHook(hook, 'turnEnd') || !(pct > 0) || 100 % pct !== 0) return null;
    return {family: 'timed-heal-missing', assumptions: [], engine: true, rules: [{hook: 'turnEnd', op: 'healMissing', fraction: 100 / pct}]};
  }],
  [/^首次登场时(\d)回合内若受到致命伤害[，,]?则保留1点体力[，,]?同时消除对手能力提升和回合类效果（触发一次）$/, (m, hook) => bare(hook) && {
    family: 'survive-lethal-clear', assumptions: [WINDOW_CONVENTION, SURVIVE_ASSUMPTION, ONCE_TRIGGER_ASSUMPTION], engine: true,
    rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]), actions: [{hook: 'surviveLethal', duration: 'nTimes', n: 1, actions: [
      {op: 'surviveLethal', keep: 1},
      {op: 'clearEffect', target: 'foe', what: 'statUp'},
      {op: 'clearEffect', target: 'foe', what: 'turnEffect'}]}]}]}],
  // 342: ignore part of the foe's defence (boss qualifier attached by scopeBossParts)
  [/^无视对手(\d+)%的防御属性$/, (m, hook) => bare(hook) && {family: 'ignore-foe-defense',
    assumptions: [DEF_IGNORE_ASSUMPTION], rules: [{hook: 'modifyOutgoing', op: 'ignoreFoeDef', pct: Number(m[1])}]}],
  // 344: part of each hit returns as HP; immunity to status while the foe has a stat boost
  [/^每次受到攻击的(\d+)%转化为自身HP$/, (m, hook) => atHook(hook, 'afterDamage') && {family: 'hit-damage-heal',
    assumptions: [HIT_DAMAGE_ASSUMPTION], engine: true, rules: [{hook: 'afterDamage', op: 'heal', ofDamage: Number(m[1])}]}],
  // The source text of 344 contains a stray '>' inside 异常状态 (display artifact); it is read as 异常状态.
  [/^若对手处于能力提升状态则自身免疫异常状(>?)态$/, (m, hook) => bare(hook) && {family: 'status-immunity-conditional',
    assumptions: m[1] ? [GLYPH_ASSUMPTION] : [], rules: [{if: [{op: 'hasStatus', who: 'foe', kind: 'statUp', present: true}], then: [{op: 'immuneStatus'}]}]}],
  // 350: physical attack adds fixed damage, special attack heals (the 攻击特攻较高 part is in grammar-engine)
  [/^使用物理攻击追加(\d+)点固定伤害$/, (m, hook) => atHook(hook, 'afterAttack') && {family: 'attack-fixed-damage',
    assumptions: [], engine: true, rules: [{hook: 'afterAttack', if: [{op: 'moveCategory', value: 1}],
      then: [{op: 'dealDamage', target: 'foe', fixed: Number(m[1]), channel: 'fixed'}]}]}],
  [/^使用特殊攻击恢复(\d+)点固定HP$/, (m, hook) => atHook(hook, 'afterAttack') && {family: 'attack-heal',
    assumptions: [], engine: true, rules: [{hook: 'afterAttack', if: [{op: 'moveCategory', value: 2}], then: [{op: 'heal', flat: Number(m[1])}]}]}],
  // 371: fixed damage as a share of the foe's defence + special defence
  [/^攻击附加对手双防值之和(\d+)%的固定伤害$/, (m, hook) => atHook(hook, 'afterAttack') && {family: 'foe-defense-fixed-damage',
    assumptions: [BOTH_DEFENSE_ASSUMPTION], engine: true, rules: [{hook: 'afterAttack', op: 'dealFixedScaled', source: 'foeBothDefenses', pct: Number(m[1])}]}],
  // 210: panel percent for both defences (the 受到的伤害减少20% part is in the existing grammar)
  [/^自身的双防能力值提升(\d+)%$/, (m, hook) => bare(hook) && {family: 'permanent-stat-percent',
    assumptions: [PANEL_PCT_ASSUMPTION], rules: [{op: 'permanentStatPct', bonus: {def: Number(m[1]), spDef: Number(m[1])}}]}],
  // 226: a named move's power is raised to a floor
  [/^天光烈袭威力提升至(\d+)$/, (m, hook) => bare(hook) && {family: 'power-floor',
    assumptions: [POWER_FLOOR_ASSUMPTION], rules: [{hook: 'modifyOutgoing', if: [{op: 'moveName', value: '天光烈袭'}],
      then: [{op: 'powerAtLeast', value: Number(m[1])}]}]}],
  // 231: grass-type power boost
  [/^草系技能威力提升(\d+)%$/, (m, hook) => bare(hook) && {family: 'power-boost',
    assumptions: [], rules: [{hook: 'modifyOutgoing', if: [{op: 'moveType', value: GRASS}], then: [{op: 'mulPower', pct: Number(m[1])}]}]}],
  // 245: all damage taken is reduced (attack hits through modifyIncoming, the rest through modifyDamage)
  [/^受到所有伤害减少(\d+)%$/, (m, hook) => bare(hook) && {family: 'all-damage-reduction',
    assumptions: [ALL_DAMAGE_ASSUMPTION], rules: [
      {hook: 'modifyIncoming', op: 'mulIncoming', pct: -Number(m[1])},
      {hook: 'modifyDamage', op: 'mulIncoming', pct: -Number(m[1])}]}],
];

/**
 * Closed damage-r2 grammar. Returns {family, rules, assumptions} or null. `hook` is the timing already consumed by
 * compile.mjs (or null). Forms that carry their own timing accept only null or that timing.
 */
export function damageR2Atom(text, hook) {
  for (const [re, build] of FORMS) {
    const m = text.match(re);
    if (!m) continue;
    const out = build(m, hook ?? null);
    if (out) return out;
  }
  return null;
}

const BOSS_ONLY = /^（boss无效）$/;
const BOSS_SPLIT = /^（固定伤害对boss无效[，,]回血对boss有效）$/;
const BOSS_SUFFIX = /（boss(?:无效|有效)）$/;

/**
 * Boss qualifiers written as their own clause. Returns the clause list with them folded into the clauses they qualify:
 * - a standalone （boss无效）（after `;`）applies to every earlier clause of the soul that is not a timing header;
 * - （固定伤害对boss无效，回血对boss有效）applies boss无效 only to the clauses that deal fixed damage (healing stays).
 * `isHeader(part)` tells timing headers apart. Clauses without a qualifier are returned unchanged.
 */
export function scopeBossParts(parts, isHeader = () => false) {
  const out = parts.slice();
  for (let i = 0; i < out.length; i++) {
    if (BOSS_ONLY.test(out[i])) {
      for (let j = 0; j < i; j++) {
        if (!out[j] || isHeader(out[j]) || BOSS_SUFFIX.test(out[j])) continue;
        out[j] = out[j].replace(/[，,]$/, '') + '（boss无效）';
      }
      out[i] = null;
    } else if (BOSS_SPLIT.test(out[i])) {
      for (let j = 0; j < out.length; j++) {
        if (j === i || !out[j] || !out[j].includes('固定伤害') || BOSS_SUFFIX.test(out[j])) continue;
        out[j] = out[j].replace(/[，,]$/, '') + '（boss无效）';
      }
      out[i] = null;
    }
  }
  return out.filter(Boolean);
}
