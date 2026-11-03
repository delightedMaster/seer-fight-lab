// Batch 3 damage-modifier grammar. Closed patterns only: every number is a literal parameter.
// compile.mjs calls damagePrefix() for a leading condition and damageAtom() as the last atom fallback.
import {STATUS_DEFS} from '../statuses.mjs';

// Conventions for clauses whose source text does not settle the question. Any clause that uses one is `model`.
export const INCOMING_SCOPE_ASSUMPTION = '受到伤害减少未注明范围：只作用于攻击直接造成的伤害（与「受到攻击伤害减少」一致），固伤、粉伤、异常跳伤与反伤不受影响。';
export const OUTGOING_SCOPE_ASSUMPTION = '造成伤害提升未注明范围：只作用于攻击直接造成的伤害，并入攻击伤害乘区；固伤、粉伤与异常跳伤不受影响。';
export const POWER_STACK_ASSUMPTION = '威力翻倍与致命一击原文未说明叠加方式：威力先按乘区相乘进入伤害公式，致命一击的倍率在暴击判定后另行相乘。';
export const PROBABILITY_ASSUMPTION = '概率类效果在每次使用技能时独立判定一次；策略预测按期望值计入。';
export const FOE_HP_ASSUMPTION = '减少对手体力的伤害渠道源说明未区分：按粉伤管线结算（护罩可吸收，护盾不吸收）；比例基数为对手最大体力，或判定时的对手当前体力。';
export const REFLECT_ASSUMPTION = '反弹基数为攻击直接造成的实际体力损失（多段合计一次结算），不含护盾吸收与粉伤；反弹按直接扣血结算；受击方被击倒时不反弹；源文未写「受到」时按受到攻击理解。';

const STATUS_NAMES = ['中毒','冻伤','烧伤','流血','麻痹','疲惫','害怕','睡眠','石化','混乱','衰弱','寄生','感染','束缚','失神','冰封','瘫痪','失明','易燃','焚烬','诅咒','烈焰诅咒','致命诅咒','虚弱诅咒','沉默'];
const SUBJECT = {对手: 'foe', 自身: 'self', 自己: 'self'};
const SKILL = '(?:所有|全部)?(?:攻击|属性)?技能';
const statusIdOf = name => Object.values(STATUS_DEFS).find(def => def.name === name)?.id;

// Leading conditions. Each returns one hasStatus / hpBelow predicate; the caller wraps the atom with it.
const PREFIXES = [
  {re: /^速度处于提升状态时[，,]?/, predicate: () => ({op: 'hasStatus', who: 'self', kind: 'statUp', stat: 'spd', present: true})},
  {re: /^若?(对手|自身|自己)?能力不处于提升状态时[，,]?则?/, predicate: m => ({op: 'hasStatus', who: SUBJECT[m[1]] ?? 'self', kind: 'statUp', present: false})},
  {re: new RegExp(`^若?(对手|自身|自己)?处于(异常|能力提升|能力下降|${STATUS_NAMES.join('|')})状态(?:时|则|,则|，则)[，,]?`), predicate: m => {
    const who = SUBJECT[m[1]] ?? 'self', word = m[2];
    if (word === '异常') return {op: 'hasStatus', who, present: true};
    if (word === '能力提升') return {op: 'hasStatus', who, kind: 'statUp', present: true};
    if (word === '能力下降') return {op: 'hasStatus', who, kind: 'statDown', present: true};
    const id = statusIdOf(word);
    return id == null ? null : {op: 'hasStatus', who, id, present: true};
  }},
  {re: new RegExp(`^若(对手|自身|自己)?(${STATUS_NAMES.join('|')})则`), predicate: m => {
    const id = statusIdOf(m[2]);
    return id == null ? null : {op: 'hasStatus', who: SUBJECT[m[1]] ?? 'self', id, present: true};
  }},
  {re: /^(对手|自身|自己)?(?:体力|血量)(?:低于|小于)(?:最大体力的)?1\/(\d+)时[，,]?/, predicate: m => ({op: 'hpBelow', who: SUBJECT[m[1]] ?? 'self', fraction: Number(m[2]), compare: 'lt'})},
];

export function damagePrefix(text) {
  for (const {re, predicate} of PREFIXES) {
    const m = text.match(re);
    if (!m) continue;
    const node = predicate(m);
    if (!node) return null;
    return {predicates: [node], rest: text.slice(m[0].length)};
  }
  return null;
}

const passive = (family, rule, assumptions = []) => ({family, rules: [rule], assumptions});

// Returns {family, rules, assumptions} or null. Timed rules carry their own hook; clause() rejects a mismatch.
export function damageAtom(text, hook) {
  let m;
  if ((m = text.match(new RegExp(`^(\\d+)%的概率使(?:自身|自己)?${SKILL}威力翻倍$`))))
    return passive('power-multiplier', {hook: 'modifyOutgoing', op: 'mulPower', pct: 100, chance: Number(m[1])}, [POWER_STACK_ASSUMPTION, PROBABILITY_ASSUMPTION]);
  if ((m = text.match(new RegExp(`^(?:(?:自身|自己)?${SKILL})?威力翻倍$`))))
    return passive('power-multiplier', {hook: 'modifyOutgoing', op: 'mulPower', pct: 100}, [POWER_STACK_ASSUMPTION]);
  if ((m = text.match(new RegExp(`^(?:自身|自己)?${SKILL}威力提升(\\d+)%$`))))
    return passive('power-boost', {hook: 'modifyOutgoing', op: 'mulPower', pct: Number(m[1])});
  if ((m = text.match(/^(?:自身|自己)?(?:造成的)?伤害(?:提升|提高|增加)(\d+)%$/)))
    return passive('outgoing-damage-increase', {hook: 'modifyOutgoing', op: 'mulOutgoing', pct: Number(m[1])}, [OUTGOING_SCOPE_ASSUMPTION]);
  if ((m = text.match(/^(?:自身|自己)?受到的?伤害减少(\d+)%$|^减少(\d+)%受到伤害$/)))
    return passive('incoming-damage-reduction', {hook: 'modifyIncoming', op: 'mulIncoming', pct: -Number(m[1] ?? m[2])}, [INCOMING_SCOPE_ASSUMPTION]);
  if ((m = text.match(/^致命一击(?:的)?概率提升(\d+)%$/)))
    return passive('crit-chance-bonus', {hook: 'modifyOutgoing', op: 'critBonus', pct: Number(m[1])});
  if ((m = text.match(/^(回合结束(?:时)?|(?:每个)?战斗阶段结束时)?减少对手1\/(\d+)最大HP$/))) {
    // Without its own timing word the clause must already have been given the turn-end hook.
    if (!m[1] && hook !== 'turnEnd') return null;
    return {family: 'foe-hp-reduce', assumptions: [FOE_HP_ASSUMPTION], rules: [{hook: 'turnEnd', op: 'dealDamage', target: 'foe', channel: 'percent', fractionOfMax: Number(m[2])}]};
  }
  if ((m = text.match(/^每次使用攻击技能(?:都有)?(\d+)%概率减少对手1\/(\d+)当前体力$/)))
    return {family: 'foe-hp-reduce', assumptions: [FOE_HP_ASSUMPTION, PROBABILITY_ASSUMPTION], rules: [{hook: 'afterAttack', op: 'dealDamage', target: 'foe', channel: 'percent', fractionOfCurrent: Number(m[2]), chance: Number(m[1])}]};
  if ((m = text.match(/^每次(?:受到|收到)攻击(?:都会|则)?反馈给对手1\/(\d+)的伤害$/)) || (m = text.match(/^反弹1\/(\d+)(?:受到的)?伤害(?:给对手)?$/)))
    return {family: 'reflect-damage-fraction', assumptions: [REFLECT_ASSUMPTION], rules: [{hook: 'afterDamage', op: 'dealDamage', target: 'foe', channel: 'direct', fractionOfDamage: Number(m[1])}]};
  return null;
}
