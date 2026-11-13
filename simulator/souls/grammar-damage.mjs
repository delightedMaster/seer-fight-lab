// Batch 3 damage-modifier grammar. Closed patterns only: every number is a literal parameter.
// compile.mjs calls damagePrefix() for a leading condition and damageAtom() as the last atom fallback.
import {STATUS_DEFS} from '../statuses.mjs';

// Conventions for clauses whose source text does not settle the question. Any clause that uses one is `model`.
export const INCOMING_SCOPE_ASSUMPTION = '受到伤害减少未注明范围：只作用于攻击直接造成的伤害（与「受到攻击伤害减少」一致），固伤、粉伤、异常跳伤与反伤不受影响。';
export const OUTGOING_SCOPE_ASSUMPTION = '造成伤害提升未注明范围：只作用于攻击直接造成的伤害，并入攻击伤害乘区；固伤、粉伤与异常跳伤不受影响。';
export const POWER_STACK_ASSUMPTION = '威力翻倍与致命一击原文未说明叠加方式：威力先按乘区相乘进入伤害公式，致命一击的倍率在暴击判定后另行相乘。';
export const PROBABILITY_ASSUMPTION = '概率类效果在每次使用技能时独立判定一次；策略预测按期望值计入。';
export const FOE_HP_ASSUMPTION = '减少对手体力的伤害渠道源说明未区分：按粉伤管线结算（护罩可吸收，护盾不吸收）；比例基数为对手最大体力，或判定时的对手当前体力。';
export const CRIT_FRACTION_ASSUMPTION = '“致命一击概率上升1/N”按 100/N 个百分点加到暴击率上，与「致命一击概率提升N%」的加法口径一致。';
export const ALL_SKILL_ASSUMPTION = '“所有技能”指攻击技能与属性技能使用时都会触发（命中判定之前的 beforeSkill 时点），属性技能也计入；未命中或被对手魂印无效时也触发（「使用」包括 miss）。';
export const HIT_DAMAGE_ASSUMPTION = '“每次受到伤害”按攻击实际造成的 HP 损失计；护盾、护罩完全吸收或 0 伤害的命中不触发。具体游戏是否如此待实战核对。';
export const HIT_TIMING_ASSUMPTION = '“受到攻击”按攻击命中自身且自身仍存活后的时点结算（afterHit）；未命中、状态技能及自身已倒下时不触发。';
export const STRIKE_DAMAGE_ASSUMPTION = '“受到的攻击伤害”按攻击命中后、护盾与护罩吸收之后、体力截断之前的伤害值判断。';
export const DAMAGE_HEAL_VALUE_ASSUMPTION = '源说明写“造成伤害值”，未区分伤害类型；本模型只按攻击直接造成的实际 HP 损失回血，在技能附加效果前结算，不含护盾吸收、溢出伤害、粉伤、真伤及异常跳伤。';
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
  // Batch 29 step 2: 「处于能力提升时」 (no 状态) and 「满HP时」 (HP spelled out).
  {re: /^(?:自身|自己)?处于能力提升时[，,]?/, predicate: () => ({op: 'hasStatus', who: 'self', kind: 'statUp', present: true})},
  {re: /^(?:自身|自己)?满(?:体力|HP|hp|血量)时[，,]?/, predicate: () => ({op: 'hpBelow', who: 'self', percent: 100, compare: 'eq'})},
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
  if ((m = text.match(/^(?:自身|自己)?所有攻击技能的致命一击概率上升1\/(\d+)$/)))
    return passive('crit-chance-bonus', {hook: 'modifyOutgoing', op: 'critBonus', pct: 100 / Number(m[1])}, [CRIT_FRACTION_ASSUMPTION]);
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

// ---- Batch 29 step 2: whole-clause attack triggers and their conditions ----
// compile.mjs tries these after clause() and timedClause() have both rejected a clause, so existing forms keep
// their meaning. Each match returns {family, rules, assumptions}; conditions wrap the nodes in `if`.

// Monster names that prefix their own soul text (e.g. 混沌大天使自身处于…). Stripped only at the start of the text.
const SOUL_NAME_PREFIXES = ['混沌大天使', '神谕龙骑', '奥斯卡', '龙胆天神']; // 龙胆天神: batch 29 step 5
export function stripSoulNamePrefix(text) {
  for (const name of SOUL_NAME_PREFIXES) if (text.startsWith(name) && text.length > name.length) return text.slice(name.length);
  return text;
}

export const UNTIMED_ASSUMPTION = '源说明未写“攻击时”等时点的固定伤害，按攻击技能成功结算后附加（afterAttack），状态技能不触发；与「攻击附加」同一结算点。';
export const UNTYPED_FIXED_ASSUMPTION ='源说明写“附加N点伤害”而未写“固定”，按固定伤害（粉伤管线）处理；未写时点，按攻击技能成功结算后附加，状态技能不触发。';

const INFLICT_ALT = STATUS_NAMES.slice(0, 10).join('|'); // the inflictable set of the closed grammar
const STATE_ALT = `异常|能力提升|能力下降|${STATUS_NAMES.join('|')}`;
const TRIGGER_STAT = {双防: 'bothDefenses', 攻击: 'atk', 防御: 'def', 特攻: 'spAtk', 特防: 'spDef', 速度: 'spd'};

function statePredicate(subject, word, present) {
  const who = subject === '对手' ? 'foe' : 'self';
  if (word === '异常') return {op: 'hasStatus', who, present};
  if (word === '能力提升') return {op: 'hasStatus', who, kind: 'statUp', present};
  if (word === '能力下降') return {op: 'hasStatus', who, kind: 'statDown', present};
  return {op: 'hasStatus', who, id: STATUS_NAMES.indexOf(word) + 1, present};
}

// One leading condition: {predicate, rest} or null.
function triggerCondition(text) {
  let m;
  if ((m = text.match(/^若?(?:打出|造成)致命一击(?:时|[，,]?则)?[，,]?/)))
    return {predicate: {op: 'crit', value: true}, rest: text.slice(m[0].length)};
  if ((m = text.match(/^若(?:受到的)?攻击伤害(大于|高于|小于|低于)(\d+)(?:[，,]?则|时)?[，,]?/)))
    return {predicate: {op: 'strikeDamage', value: Number(m[2]), compare: /大于|高于/.test(m[1]) ? 'gt' : 'lt'}, rest: text.slice(m[0].length)};
  // Requires 若, a subject, 处于 or 状态 so that a bare status word is never read as a condition.
  if ((m = text.match(new RegExp(`^(若)?(对手|自身|自己)?(不|未)?(?:处于)?(${STATE_ALT})(?:状态)?(?:时[，,]?(?:则)?|[，,]?则|[，,])?`)))) {
    if (!m[1] && !m[2] && !/处于|状态/.test(m[0])) return null;
    return {predicate: statePredicate(m[2] ?? '自身', m[4], !m[3]), rest: text.slice(m[0].length)};
  }
  return null;
}

// Bodies. `strike` bodies need the strike-size condition; others must not have one.
const TRIGGER_BODIES = [
  {re: /^(?:自身)?(?:每次攻击|每次使用攻击技能|攻击时)(?:都有|有|都会)?(\d+)%(?:的)?(?:概率)?附加(\d+)点(固定)?伤害$/,
    build: m => ({hook: 'afterAttack', family: 'attack-fixed-damage', chance: Number(m[1]), fixed: Number(m[2]), typed: !!m[3]}), probability: true},
  {re: /^(?:100%)?(攻击)?附加(\d+)点(固定)?伤害$/,
    build: m => ({hook: 'afterAttack', family: 'attack-fixed-damage', chance: 100, fixed: Number(m[2]), typed: !!m[3], untimed: !m[1]})},
  {re: /^每次受到伤害(?:则|时)?反弹对手(\d+)点固定伤害$/,
    build: m => ({hook: 'afterDamage', family: 'reflect-damage-fixed', chance: 100, fixed: Number(m[1]), typed: true, target: 'foe', channel: 'fixed', assumption: HIT_DAMAGE_ASSUMPTION})},
  {re: new RegExp(`^(?:所有|每次使用|每次)?攻击技能有(\\d+)%概率(?:令|使)对手(${INFLICT_ALT})$`),
    build: m => ({hook: 'afterAttack', family: 'attack-status', inflict: m[2], chance: Number(m[1])}), probability: true},
  {re: new RegExp(`^对手(\\d+)%概率(?:令|使)?(${INFLICT_ALT})$`),
    build: m => ({hook: 'afterAttack', family: 'attack-status', inflict: m[2], chance: Number(m[1])}), probability: true},
  {re: new RegExp(`^所有技能有(\\d+)%(?:的)?概率(?:令|使)对手(${INFLICT_ALT})$`),
    build: m => ({hook: 'afterSkill', family: 'skill-status-inflict', inflict: m[2], chance: Number(m[1]), assumption: ALL_SKILL_ASSUMPTION}), probability: true},
  {strike: true, re: new RegExp(`^(?:令|使)对手(${INFLICT_ALT})$`),
    build: m => ({hook: 'afterHit', family: 'timed-status', inflict: m[1], chance: 100, assumption: HIT_TIMING_ASSUMPTION})},
  {re: /^每次攻击造成伤害的(\d+)%恢复自身体力$/,
    build: m => ({hook: 'afterAttackDamage', family: 'attack-damage-heal', heal: {ofDamage: Number(m[1])}})},
  {re: /^造成伤害值的(\d+)%恢复自身体力$/,
    build: m => ({hook: 'afterAttackDamage', family: 'attack-damage-heal', heal: {ofDamage: Number(m[1])}, assumption: DAMAGE_HEAL_VALUE_ASSUMPTION})},
  {re: /^恢复1\/(\d+)最大(?:体力|HP|hp)$/,
    build: m => ({hook: 'afterAttackDamage', family: 'attack-heal', heal: {fraction: Number(m[1])}})},
  {re: /^恢复自身全部体力$/,
    build: () => ({hook: 'afterAttackDamage', family: 'attack-heal', heal: {full: true}})},
  {re: /^每次使用攻击技能(?:都有)?(\d+)%概率(?:减少|降低)对手1\/(\d+)最大HP$/,
    build: m => ({hook: 'afterAttack', family: 'foe-hp-reduce', chance: Number(m[1]), fractionOfMax: Number(m[2]), assumption: FOE_HP_ASSUMPTION}), probability: true},
  {re: /^每次使用攻击技能有(\d+)%概率消除对手回合类效果$/,
    build: m => ({hook: 'afterAttack', family: 'attack-clear', chance: Number(m[1]), clear: 'turnEffect'}), probability: true},
  {re: /^受到伤害(双防|攻击|防御|特攻|特防|速度)([+-]\d+)$/,
    build: m => ({hook: 'afterDamage', family: 'hit-trigger', stage: {stat: TRIGGER_STAT[m[1]], delta: Number(m[2])}, assumption: HIT_DAMAGE_ASSUMPTION})},
];

// Same shape as compile.mjs conditional(): the hook stays outside, the predicates gate the body.
function gateNode(node, predicates) {
  if (!predicates.length) return node;
  const {hook, ...body} = node;
  return {...(hook ? {hook} : {}), if: predicates, then: [body]};
}

function bodyNode(body) {
  const {hook} = body;
  if (body.inflict) return {hook, op: 'inflict', target: 'foe', status: body.inflict, chance: body.chance};
  if (body.clear) return {hook, op: 'clearEffect', target: 'foe', what: body.clear, chance: body.chance};
  if (body.stage) return {hook, op: 'stage', target: 'self', stat: body.stage.stat, delta: body.stage.delta};
  if (body.heal) return {hook, op: 'heal', ...body.heal};
  if (body.fractionOfMax != null) return {hook, op: 'dealDamage', target: 'foe', channel: 'percent', fractionOfMax: body.fractionOfMax, chance: body.chance};
  return {hook, op: 'dealDamage', target: body.target ?? 'foe', fixed: body.fixed, channel: body.channel ?? 'fixed', ...(body.chance < 100 ? {chance: body.chance} : {})};
}

// Whole-clause attack trigger. Returns null for anything outside the listed forms.
export function triggerClause(source, inheritedHook) {
  if (inheritedHook) return null;
  let text = source.replace(/[！!]$/, '');
  const predicates = [];
  const boss = text.match(/（boss(无效|免疫)）$/);
  if (boss) {
    text = text.slice(0, -boss[0].length);
    predicates.push({op: 'affectedBoss', value: 0});
  }
  const cond = triggerCondition(text);
  if (cond) {
    predicates.push(cond.predicate);
    text = cond.rest;
  }
  const strikeGate = predicates.some(p => p.op === 'strikeDamage');
  const critGate = predicates.some(p => p.op === 'crit');
  for (const entry of TRIGGER_BODIES) {
    if (Boolean(entry.strike) !== strikeGate) continue;
    const m = text.match(entry.re);
    if (!m) continue;
    const body = entry.build(m);
    if (critGate && !['afterAttack', 'afterAttackDamage'].includes(body.hook)) return null;
    const notes = [];
    if (entry.probability) notes.push(PROBABILITY_ASSUMPTION);
    if (body.assumption) notes.push(body.assumption);
    if (body.family === 'attack-fixed-damage' && !body.typed) notes.push(UNTYPED_FIXED_ASSUMPTION);
    if (body.untimed) notes.push(UNTIMED_ASSUMPTION);
    if (strikeGate) notes.push(STRIKE_DAMAGE_ASSUMPTION);
    const node = bodyNode(body);
    return {family: body.family, assumptions: [...new Set(notes)], rules: [gateNode(node, predicates)]};
  }
  return null;
}
