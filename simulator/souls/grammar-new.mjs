// Batch 29 (step 3) grammar: new rule families. `newFamilyAtom` is called from compile.mjs atom() right after
// engineAtom. A clause it matches is closed (every number is a literal parameter) and flagged `engine: true`, because
// its timing and scope are part of the phrase. Anything it does not match returns null and stays unsupported.
import {STATUS_DEFS} from '../statuses.mjs';

export const EVADE_ASSUMPTION = '闪避约定：只作用于对手的攻击技能（物理、特殊），不影响属性技能；在对手出招的命中判定中结算，与原有闪避效果相加（上限 100%）；必中的技能不受闪避影响；“攻击落空”与“miss”按同一闪避机制结算。';
export const HIT_DELTA_ASSUMPTION = '命中率约定：按百分点从对手技能的命中率中扣除（下限 0），只作用于对手的命中判定；必中的技能不受影响。';
export const PRIORITY_DAMAGE_ASSUMPTION = '先制技能指招式先制值大于 0 的技能；减免作用于该技能对本方造成的攻击伤害。';
export const FIRST_ROUND_ASSUMPTION = '“登场首回合”“出战首回合”按战斗的第 1 回合处理；增加的致命一击概率按百分点计入本回合攻击。';
export const FIRST_ENTRY_ROUND_ASSUMPTION = '“首次登场后第1回合”按战斗的第 1 回合处理（单挑中只登场一次）；先制加值作用于该回合使用的所有技能。';
export const TURN_TIMING_ASSUMPTION = '“每回合”的结算时点按回合结束时（turnEnd）处理，与“每回合结束时”相同。';
export const PP_ASSUMPTION = 'PP 约定：对手每个技能的剩余 PP 减去指定值（不低于 0）；“每次使用攻击技能”指攻击类技能使用时（未命中也算）；“后出手”按《时点一览》§4 指本回合对手已实际先出手且自身实际后出招（beforeSkill 时点，未命中也算）。';
export const RANDOM_STAT_ASSUMPTION = '随机能力约定：从攻击、防御、特攻、特防、命中、速度六项中均匀随机抽取不重复的项目，各按同一幅度变化，等级上下限照常生效。';
export const MIRROR_ASSUMPTION = '“自身对应的能力值”指与对手被降低的为同一项；对手免疫该项能力下降时，两侧均不变化。';
export const CURRENT_HP_ASSUMPTION = '“当前体力”按攻击结算后的对手体力计算，伤害按固定伤害管线（粉伤）结算。';
export const EXECUTE_ASSUMPTION = '秒杀按真实伤害结算（等同对手当前体力），在攻击结算后判断；“直接秒杀”的体力条件同样按攻击结算后的对手体力判断。';
export const KO_ASSUMPTION = '“若被对手击败”按任何来源的致死触发（与重生一致），击败者即对手；对手体力降为不高于 1 点，清除双方能力提升在同一时点结算。';
export const PRIORITY_HP_ASSUMPTION = '“回合开始时体力低于对手”按先制排定时的体力比较（回合开始效果结算之后）判断。';
export const KILL_STAT_ASSUMPTION = '“每次击败对手”按攻击结算后对手体力为 0 判断，仅限攻击技能。';
export const HP_CONDITION_ASSUMPTION = '“攻击时若对手当前体力小于自身最大 HP 的几分之一”按攻击结算前的对手体力判断，满足则本次攻击对手受到的伤害提升。';

const BLIND_ID = Object.values(STATUS_DEFS).find(def => def.name === '失明')?.id;
const CN_COUNT = {一: 1, 两: 2, 二: 2, 1: 1, 2: 2, 3: 3};
const dodge = pct => ({hook: 'defendHit', op: 'dodgeChance', pct});

// A clause that is conditional on the foe's own boss flag keeps its hook outside and gates the body.
function gateBoss(rules) {
  return rules.map(node => {
    const {hook, ...body} = node;
    if (!hook) return node;
    return {hook, if: [{op: 'affectedBoss', value: 0}], then: [body]};
  });
}

function evadeClause(pct, extra = []) {
  return {family: 'evade-attack', assumptions: [EVADE_ASSUMPTION], rules: [dodge(pct), ...extra]};
}

// Matches the body of one clause (boss suffix already removed). Returns {family, rules, assumptions} or null.
function matchBody(text, hook) {
  let m;
  // --- evasion and misses against the foe's attacks ----------------------------------------------------------
  if ((m = text.match(/^(\d+)%(?:的)?闪避对手的攻击$/)) || (m = text.match(/^(\d+)%(?:的)?概率闪避对手的攻击$/)))
    return evadeClause(Number(m[1]));
  if ((m = text.match(/^每回合都有(\d+)%概率闪避对手攻击[，,]每回合受到的伤害增加(\d+)%$/)))
    return {family: 'evade-attack', assumptions: [EVADE_ASSUMPTION, '“每回合受到的伤害增加”为常驻乘区（同受到伤害增加类效果），每回合不重复叠加。'],
      rules: [dodge(Number(m[1])), {hook: 'modifyIncoming', op: 'mulIncoming', pct: Number(m[2])}]};
  if ((m = text.match(/^(\d+)%(?:的)?(?:概率)?使(?:敌方|对手)攻击(?:落空|miss)$/i)))
    return evadeClause(Number(m[1]));
  if ((m = text.match(/^自身处于强化状态或对手处于弱化状态时[，,]?(\d+)%(?:的)?(?:概率)?使对手攻击miss$/i)))
    return {family: 'evade-attack', assumptions: [EVADE_ASSUMPTION], rules: [{hook: 'defendHit',
      if: [{op: 'anyOf', of: [{op: 'hasStatus', who: 'self', kind: 'statUp', present: true}, {op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}]}],
      then: [{op: 'dodgeChance', pct: Number(m[1])}]}]};
  if ((m = text.match(/^受到伤害减少(\d+)%[，,]增加(\d+)%的闪避率$/)))
    return {family: 'evade-attack', assumptions: [EVADE_ASSUMPTION, '“受到伤害减少”按对手攻击造成的伤害结算（同受到攻击伤害减少）。'],
      rules: [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -Number(m[1])}, dodge(Number(m[2]))]};
  if ((m = text.match(/^使对手的命中率-(\d+)%$/)))
    return {family: 'foe-hit-down', assumptions: [HIT_DELTA_ASSUMPTION], rules: [{hook: 'defendHit', op: 'foeHitDelta', delta: -Number(m[1])}]};
  // --- priority and first-round edits ------------------------------------------------------------------------
  if ((m = text.match(/^受到先制技能的伤害减少(\d+)%$/)))
    return {family: 'priority-damage-reduction', assumptions: [PRIORITY_DAMAGE_ASSUMPTION],
      rules: [{hook: 'modifyIncoming', if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'mulIncoming', pct: -Number(m[1])}]}]};
  if ((m = text.match(/^登场首回合所有攻击先制\+(\d+)[，,]并且增加(\d+)%致命一击概率$/)))
    return {family: 'first-round-priority', assumptions: [FIRST_ROUND_ASSUMPTION], rules: [
      {hook: 'priority', if: [{op: 'battleRound', n: 1}, {op: 'attackMove'}], then: [{op: 'addPriority', n: Number(m[1])}]},
      {hook: 'modifyOutgoing', if: [{op: 'battleRound', n: 1}, {op: 'attackMove'}], then: [{op: 'critBonus', pct: Number(m[2])}]}]};
  if ((m = text.match(/^(?:自身)?(?:首次)?登场(?:后第1回合|首回合)所有技能先制\+(\d+)$/)))
    return {family: 'first-round-priority', assumptions: [FIRST_ENTRY_ROUND_ASSUMPTION], rules: [
      {hook: 'priority', if: [{op: 'battleRound', n: 1}], then: [{op: 'addPriority', n: Number(m[1])}]}]};
  if ((m = text.match(/^(?:回合开始时)?体力低于对手[，,]所有技能先制\+(\d+)$/)))
    return {family: 'first-round-priority', assumptions: [PRIORITY_HP_ASSUMPTION], rules: [
      {hook: 'priority', if: [{op: 'hpCompare', compare: 'lt'}], then: [{op: 'addPriority', n: Number(m[1])}]}]};
  if ((m = text.match(/^每次击败对手自身攻击\+(\d+)$/)))
    return {family: 'first-round-priority', assumptions: [KILL_STAT_ASSUMPTION], rules: [
      {hook: 'afterAttack', if: [{op: 'hpBelow', who: 'foe', percent: 0, compare: 'eq'}], then: [{op: 'stage', target: 'self', stat: 'atk', delta: Number(m[1])}]}]};
  if ((m = text.match(/^出战首回合所有技能必中[，,]出战首回合攻击技能造成的伤害提升(\d+)%$/)))
    return {family: 'first-round-hit', assumptions: [FIRST_ROUND_ASSUMPTION], rules: [
      {hook: 'hitCheck', if: [{op: 'battleRound', n: 1}], then: [{op: 'mustHitTrait'}]},
      {hook: 'modifyOutgoing', if: [{op: 'battleRound', n: 1}, {op: 'attackMove'}], then: [{op: 'mulOutgoing', pct: Number(m[1])}]}]};
  if (/^所有特殊攻击必定命中$/.test(text))
    return {family: 'sure-hit-special', rules: [{hook: 'hitCheck', if: [{op: 'moveCategory', value: 2}], then: [{op: 'mustHitTrait'}]}]};
  // --- damage against the foe ------------------------------------------------------------------------------------
  if ((m = text.match(/^攻击时若对手当前体力小于自身最大HP的1\/(\d+)[，,]则对手受到的伤害提升(\d+)%$/)))
    return {family: 'hp-conditional-power', assumptions: [HP_CONDITION_ASSUMPTION],
      rules: [{hook: 'modifyOutgoing', if: [{op: 'foeHpBelowOwnMax', fraction: Number(m[1])}], then: [{op: 'mulOutgoing', pct: Number(m[2])}]}]};
  if ((m = text.match(/^每次攻击都附加对手当前体力值(\d+)%的固定伤害$/)))
    return {family: 'current-hp-damage', assumptions: [CURRENT_HP_ASSUMPTION],
      rules: [{hook: 'afterAttack', op: 'dealDamage', fractionOfCurrent: 100 / Number(m[1]), channel: 'fixed', target: 'foe'}]};
  if ((m = text.match(/^对手体力少于(\d+)时[，,]?使用攻击技能直接秒杀对手$/)))
    return {family: 'attack-execute-hp', assumptions: [EXECUTE_ASSUMPTION], rules: [{hook: 'afterAttack',
      if: [{op: 'foeHpBelowFlat', n: Number(m[1])}], then: [{op: 'dealDamage', fractionOfCurrent: 1, channel: 'trueDamage', target: 'foe'}]}]};
  if ((m = text.match(/^(\d+)%秒杀对手$/)))
    return {family: 'attack-execute-chance', assumptions: [EXECUTE_ASSUMPTION, '未写触发技能，按攻击技能（物理、特殊）结算后判断。'],
      rules: [{hook: 'afterAttack', op: 'dealDamage', fractionOfCurrent: 1, channel: 'trueDamage', target: 'foe', chance: Number(m[1])}]};
  if ((m = text.match(/^每次使用攻击技能减少对手1\/(\d+)当前体力$/)))
    return {family: 'current-hp-damage', assumptions: [CURRENT_HP_ASSUMPTION],
      rules: [{hook: 'afterAttack', op: 'dealDamage', fractionOfCurrent: Number(m[1]), channel: 'fixed', target: 'foe'}]};
  if ((m = text.match(/^每次使用属性技能恢复(\d+)HP$/)))
    return {family: 'status-move-heal', rules: [{hook: 'afterSkill', if: [{op: 'statusMove'}], then: [{op: 'heal', flat: Number(m[1])}]}]};
  // --- PP reduction --------------------------------------------------------------------------------------------
  if ((m = text.match(/^每回合降低对手所有PP一点$/)) || (m = text.match(/^每回合[，,]?对手所有技能PP减少(\d+)点$/)) || (m = text.match(/^每回合降低对手所有技能(\d+)点PP$/))) {
    const n = m[1] ? Number(m[1]) : 1;
    return {family: 'foe-pp-reduce', assumptions: [PP_ASSUMPTION, TURN_TIMING_ASSUMPTION], rules: [{hook: 'turnEnd', op: 'reducePP', n}]};
  }
  if ((m = text.match(/^每次使用攻击技能消除对手回合类效果[，,]每次使用攻击技能降低对手所有PP(\d+)点$/)))
    return {family: 'foe-pp-reduce', assumptions: [PP_ASSUMPTION], rules: [
      {hook: 'afterAttack', op: 'clearEffect', target: 'foe', what: 'turnEffect'},
      {hook: 'afterAttack', op: 'reducePP', n: Number(m[1])}]};
  if ((m = text.match(/^每回合若自身后出手则有(\d+)%的概率使对手所有PP降低(\d+)点$/)))
    return {family: 'foe-pp-reduce', assumptions: [PP_ASSUMPTION], rules: [
      {hook: 'afterSkill', if: [{op: 'movedFirst', value: false}], then: [{op: 'reducePP', n: Number(m[2]), chancePercent: Number(m[1])}]}]};
  if ((m = text.match(/^每回合若自身后出手则100%使对手所有PP降低(\d+)点[，,]并恢复自身已损失体力的1\/(\d+)$/)))
    return {family: 'foe-pp-reduce', assumptions: [PP_ASSUMPTION], rules: [
      {hook: 'afterSkill', if: [{op: 'movedFirst', value: false}], then: [{op: 'reducePP', n: Number(m[1])}, {op: 'healMissing', fraction: Number(m[2])}]}]};
  // --- random stat changes ------------------------------------------------------------------------------------
  if ((m = text.match(/^(?:每次攻击|每次使用攻击技能)(?:随机使对手(一|两|二|\d)项|使对手随机(一|两|二|\d)项)能力值-1[，,]?(?:并)?自身对应(?:的)?(?:(一|两|二|\d)项)?能力值\+1$/))) {
    const count = CN_COUNT[m[1] ?? m[2]];
    if (m[3] != null && CN_COUNT[m[3]] !== count) return null;
    return {family: 'random-stat-mirror', assumptions: [MIRROR_ASSUMPTION, RANDOM_STAT_ASSUMPTION], rules: [{hook: 'afterAttack', op: 'randomMirror', count, delta: -1}]};
  }
  if ((m = text.match(/^(?:若|如)对手处于失明状态[，,]?则造成(?:的)?伤害提升(\d+)%$/)) && BLIND_ID != null)
    return {family: 'foe-status-power', rules: [{hook: 'modifyOutgoing', if: [{op: 'hasStatus', who: 'foe', id: BLIND_ID}], then: [{op: 'mulOutgoing', pct: Number(m[1])}]}]};
  if ((m = text.match(/^每次使用攻击技能都能使自身随机属性\+(\d+)$/)))
    return {family: 'random-stat-self', assumptions: [RANDOM_STAT_ASSUMPTION], rules: [{hook: 'afterAttack', op: 'randomStage', target: 'self', count: 1, delta: Number(m[1])}]};
  if ((m = text.match(/^每回合随机(\d)项属性\+(\d+)$/)))
    return {family: 'random-stat-self', assumptions: [RANDOM_STAT_ASSUMPTION, TURN_TIMING_ASSUMPTION], rules: [{hook: 'turnEnd', op: 'randomStage', target: 'self', count: Number(m[1]), delta: Number(m[2])}]};
  if ((m = text.match(/^免疫能力下降[，,]每回合使自身随机属性\+(\d+)$/)))
    return {family: 'random-stat-self', assumptions: [RANDOM_STAT_ASSUMPTION, TURN_TIMING_ASSUMPTION], rules: [
      {op: 'immuneStatus', kind: 'statDown'},
      {hook: 'turnEnd', op: 'randomStage', target: 'self', count: 1, delta: Number(m[1])}]};
  if (hook === 'turnEnd' && (m = text.match(/^恢复(\d+)(?:HP|体力)[，,]随机使自身(\d)项属性\+(\d+)$/)))
    return {family: 'random-stat-self', assumptions: [RANDOM_STAT_ASSUMPTION], rules: [
      {hook, op: 'heal', flat: Number(m[1])},
      {hook, op: 'randomStage', target: 'self', count: Number(m[2]), delta: Number(m[3])}]};
  if (hook === 'turnEnd' && (m = text.match(/^附加(\d+)点固定伤害[，,]随机使自身(\d)项属性\+(\d+)$/)))
    return {family: 'random-stat-self', assumptions: [RANDOM_STAT_ASSUMPTION], rules: [
      {hook, op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'},
      {hook, op: 'randomStage', target: 'self', count: Number(m[2]), delta: Number(m[3])}]};
  // --- on KO --------------------------------------------------------------------------------------------------
  if (/^若被对手击败则将对手的体力降为1点[，,]并清除双方所有能力提升状态$/.test(text))
    return {family: 'ko-foe-hp-cap', assumptions: [KO_ASSUMPTION], rules: [
      {hook: 'onKo', op: 'capFoeHp', hp: 1},
      {hook: 'onKo', op: 'clearEffect', target: 'self', what: 'statUp'},
      {hook: 'onKo', op: 'clearEffect', target: 'foe', what: 'statUp'}]};
  return null;
}

/**
 * Closed grammar for batch-29 families. Returns a clause {family, rules, assumptions, engine: true} or null.
 * `hook` is the timing already consumed by compile.mjs (e.g. 'turnEnd' from 每个战斗阶段结束时), or null.
 */
export function newFamilyAtom(text, hook) {
  const boss = text.match(/（(?:对)?boss(?:免疫|无效)）$/);
  const body = boss ? text.slice(0, -boss[0].length) : text;
  const matched = matchBody(body, hook);
  if (!matched) return null;
  const rules = boss ? gateBoss(matched.rules) : matched.rules;
  return {family: matched.family, rules, assumptions: matched.assumptions ?? [], engine: true};
}
