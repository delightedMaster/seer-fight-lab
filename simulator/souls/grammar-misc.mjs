// Batch 29 (step 5) misc grammar. miscAtom() is called from compile.mjs atom() after the other families; it returns
// null unless the whole clause is one of the closed forms below. joinedClause() handles two clauses written with a
// comma between them (both halves must compile on their own). Every match is flagged engine: true because its timing
// and scope are written in the phrase. Numbers are literal parameters; nothing here reads free text.
import {STATUS_DEFS} from '../statuses.mjs';
import {
  ALL_SKILL_ASSUMPTION, PROBABILITY_ASSUMPTION, POWER_STACK_ASSUMPTION, INCOMING_SCOPE_ASSUMPTION,
  FOE_HP_ASSUMPTION, REFLECT_ASSUMPTION, STRIKE_DAMAGE_ASSUMPTION,
} from './grammar-damage.mjs';
import {HIT_ASSUMPTION, TURN_END_ASSUMPTION, DIRECT_ATTACK_ASSUMPTION} from './grammar-timed.mjs';
import {WINDOW_CONVENTION} from './grammar-windows.mjs';
import {SURVIVE_ASSUMPTION, SKILL_DISABLE_ASSUMPTION, IGNORE_UP_ASSUMPTION} from './grammar-engine.mjs';
import {RANDOM_STAT_ASSUMPTION, EXECUTE_ASSUMPTION} from './grammar-new.mjs';

export const COND_TURN_END_ASSUMPTION = '源说明未写时点的条件效果，按回合结束时点判断（与「每回合结束时」相同）。';
export const COND_TURN_START_ASSUMPTION = '源说明未写时点的条件效果，按回合开始时点判断，效果在本回合内有效（与「回合开始时」相同）。';
export const ONCE_ASSUMPTION = '“仅1次”“只触发一次”指该效果在窗口内（或整场战斗中）最多结算一次。';
export const SET_HP_ASSUMPTION = '“将对手的体力变成和自己的体力一致”直接把对手当前体力设为自身当前体力，不计为伤害，不触发护盾与反伤。';
export const RANDOM_STATUS_ASSUMPTION = '“随机异常状态”从中毒至混乱十种可施加的异常状态中均匀抽取一种，再按常规施加判定（免疫则不生效）。';
export const SCALED_ASSUMPTION = '“每降低N%”按已损失体力占最大体力的整数倍计（向下取整），效果按判断时的自身当前体力结算；上限按最终数值封顶。';
export const SCALED_FIXED_ASSUMPTION = '按比例取值的固定伤害（自身最大体力、已损失体力或速度提升段数）在结算时取当时的数值，按固定伤害管线结算。';
export const DRAIN_ASSUMPTION = '“吸取/吸收对手1/N体力”按对手最大体力的 1/N 计，与「吸取对手最大体力的1/N」相同。';
export const ROUND_EVERY_ASSUMPTION = '“每N回合”指第 N、2N、3N……回合，在该回合的回合结束时点结算。';
export const DEALT_ASSUMPTION = '“造成伤害”指攻击实际造成的 HP 损失（护盾吸收后）；未命中的攻击不判断。';
export const PRE_CRIT_ASSUMPTION = '受伤阈值按攻击基础伤害判断（致命一击加成与护盾吸收之前）；“自身体力的几分之一”按判断时的自身当前体力计。';
export const STRENGTH_ASSUMPTION = '“强化状态”按能力提升状态（任一项能力等级为正）理解。';
export const ORDER_SELF_ASSUMPTION = '“自己出手时”按本回合自身先出手理解（与「先出手时」相同）。';
export const IMMUNE_ATTACK_ASSUMPTION = '“免疫一切攻击技能”按攻击落空（闪避率 100%）结算，与闪避效果同机制；属性技能不受影响。';
export const LOW_HP_PRIORITY_ASSUMPTION = '“所有攻击技能先制”指攻击类技能获得先制加值；条件按出招时的自身当前体力判断。';
export const FOE_STATUS_TIMING_ASSUMPTION = '“若对手使用属性技能”按对手出招前（beforeFoeSkill）判断并结算；“若对手使用攻击技能”按攻击命中自身后结算（afterHit）。';
export const AFTER_INFLICT_ASSUMPTION = '“若对手未（某状态）”在本次施加判定之后判断：已被施加或免疫时按已有或未有该状态分别处理。';
export const ATTACK_TRIGGER_ASSUMPTION = '未写触发技能，按攻击技能（物理、特殊）结算后判断。';
export const SKILL_TIMING_ASSUMPTION = '“回合开始时”的体力条件在每次技能结算后按对手当时的体力判断（攻击与属性技能均触发）。';
export const HP_CONDITION_ASSUMPTION = '“当对手体力大于N时”按攻击时对手当前体力判断。';
export const FLAT_THIS_TURN_ASSUMPTION = '“本回合受到的伤害减少N点”为平伤，每次攻击在护盾吸收前扣除，效果持续到本回合结束；条件按回合开始时判断。';

const INF = '(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)';
const CN_COUNT = {一: 1, 二: 2, 两: 2, 三: 3};
const cnCount = token => (/^\d+$/.test(token) ? Number(token) : CN_COUNT[token]);
const statusIdOf = name => Object.values(STATUS_DEFS).find(def => def.name === name)?.id;
const bare = hook => hook == null;
// Timing for a form that may name no timing word. Named timing must equal `def`; a bare form takes `def` and a note.
function timing(hook, def, note) {
  if (hook == null) return {hook: def, notes: [note]};
  return hook === def ? {hook, notes: []} : null;
}
// Timing for a form whose timing word the compiler already consumed (e.g. 战斗阶段结束时).
const explicit = (hook, def) => (hook === def ? {hook, notes: []} : null);
const hasStatusId = (id, present = true) => ({op: 'hasStatus', who: 'foe', id, present});

const FORMS = [
  // --- status infliction on every skill / attack ------------------------------------------------------------------
  [new RegExp(`^使用所有技能都有(\\d+)%的概率使对手${INF}$`), (m, hook) => bare(hook) && {family: 'skill-status-inflict',
    assumptions: [ALL_SKILL_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterSkill', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]}],
  [new RegExp(`^每次使用技能都有(\\d+)%(?:的概率)?(?:令|使)对手${INF}$`), (m, hook) => bare(hook) && {family: 'skill-status-inflict',
    assumptions: [ALL_SKILL_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterSkill', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]}],
  [new RegExp(`^(\\d+)%令对手${INF}$`), (m, hook) => bare(hook) && {family: 'attack-status',
    assumptions: [ATTACK_TRIGGER_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]}],
  [new RegExp(`^每次使用攻击技能都有(\\d+)%的概率使对手${INF}$`), (m, hook) => bare(hook) && {family: 'attack-status',
    assumptions: [PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]}],
  [new RegExp(`^自身处于强化状态时[，,]每次攻击都有(\\d+)%的概率使对手${INF}$`), (m, hook) => bare(hook) && {family: 'attack-status',
    assumptions: [STRENGTH_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', if: [{op: 'hasStatus', who: 'self', kind: 'statUp', present: true}],
      then: [{op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]}]}],
  [new RegExp(`^每次使用攻击技能都会使对手${INF}[，,]若对手未\\1则自身攻击\\+(\\d+)$`), (m, hook) => {
    const id = statusIdOf(m[1]);
    return bare(hook) && id != null && {family: 'attack-status', assumptions: [AFTER_INFLICT_ASSUMPTION],
      rules: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[1], chance: 100},
        {hook: 'afterAttack', if: [hasStatusId(id, false)], then: [{op: 'stage', target: 'self', stat: 'atk', delta: Number(m[2])}]}]};
  }],
  [/^受到攻击有(\d+)%概率使自身攻击\+(\d)$/, (m, hook) => bare(hook) && {family: 'timed-stage',
    assumptions: [HIT_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterHit', op: 'stage', target: 'self', stat: 'atk', delta: Number(m[2]), chance: Number(m[1])}]}],
  [new RegExp(`^每次使用技能(?:都)?有(\\d+)%的概率提升速度等级(\\d)$`), (m, hook) => bare(hook) && {family: 'skill-stage-chance',
    assumptions: [ALL_SKILL_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterSkill', op: 'stage', target: 'self', stat: 'spd', delta: Number(m[2]), chance: Number(m[1])}]}],
  [/^使用技能时[，,]?(\d+)%概率使自身速度提升(\d)个等级$/, (m, hook) => bare(hook) && {family: 'skill-stage-chance',
    assumptions: [ALL_SKILL_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterSkill', op: 'stage', target: 'self', stat: 'spd', delta: Number(m[2]), chance: Number(m[1])}]}],
  [new RegExp(`^受到攻击时(\\d+)%令对手${INF}[，,]若当前体力低于对手则概率提升至100%$`), (m, hook) => bare(hook) && {family: 'timed-status',
    assumptions: [HIT_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterHit', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])},
      {hook: 'afterHit', if: [{op: 'hpCompare', compare: 'lt'}], then: [{op: 'inflict', target: 'foe', status: m[2], chance: 100}]}]}],
  [new RegExp(`^自身受到攻击时(\\d+)%令对手${INF}[，,]若当前体力低于对手则概率提升至100%$`), (m, hook) => bare(hook) && {family: 'timed-status',
    assumptions: [HIT_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterHit', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])},
      {hook: 'afterHit', if: [{op: 'hpCompare', compare: 'lt'}], then: [{op: 'inflict', target: 'foe', status: m[2], chance: 100}]}]}],
  [new RegExp(`^每次造成伤害高于(\\d+)[，,]则有(\\d+)%概率使对手${INF}$`), (m, hook) => bare(hook) && {family: 'attack-status',
    assumptions: [DEALT_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', if: [{op: 'dealtDamage', value: Number(m[1]), compare: 'gt'}],
      then: [{op: 'inflict', target: 'foe', status: m[3], chance: Number(m[2])}]}]}],
  // --- status-driven conditions ------------------------------------------------------------------------------------
  [new RegExp(`^对手处于能力下降状态时[，,]则对手${INF}$`), (m, hook) => {
    const t = timing(hook, 'turnEnd', COND_TURN_END_ASSUMPTION);
    return t && {family: 'timed-status', assumptions: t.notes, rules: [{hook: t.hook,
      if: [{op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}], then: [{op: 'inflict', target: 'foe', status: m[1], chance: 100}]}]};
  }],
  [new RegExp(`^若对手处于${INF}状态则${INF}$`), (m, hook) => {
    const t = timing(hook, 'turnEnd', COND_TURN_END_ASSUMPTION);
    const id = statusIdOf(m[1]);
    return t && id != null && {family: 'timed-status', assumptions: t.notes, rules: [{hook: t.hook,
      if: [hasStatusId(id)], then: [{op: 'inflict', target: 'foe', status: m[2], chance: 100}]}]};
  }],
  [/^若自己处于异常或者能力下降状态[，,]恢复(\d+)点HP$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', COND_TURN_END_ASSUMPTION);
    return t && {family: 'timed-heal', assumptions: t.notes, rules: [{hook: t.hook,
      if: [{op: 'anyOf', of: [{op: 'hasStatus', who: 'self'}, {op: 'hasStatus', who: 'self', kind: 'statDown'}]}],
      then: [{op: 'heal', flat: Number(m[1])}]}]};
  }],
  [/^若对手处于能力提升状态受到伤害减少(\d+)%$/, (m, hook) => bare(hook) && {family: 'incoming-damage-reduction',
    assumptions: [INCOMING_SCOPE_ASSUMPTION],
    rules: [{hook: 'modifyIncoming', if: [{op: 'hasStatus', who: 'foe', kind: 'statUp', present: true}], then: [{op: 'mulIncoming', pct: -Number(m[1])}]}]}],
  [/^若对手不处于能力下降状态则每回合减少1\/(\d+)最大HP$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'foe-hp-reduce', assumptions: [FOE_HP_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      if: [{op: 'hasStatus', who: 'foe', kind: 'statDown', present: false}],
      then: [{op: 'dealDamage', target: 'foe', channel: 'percent', fractionOfMax: Number(m[1])}]}]};
  }],
  [/^(?:自身|自己)?攻击威力翻倍$/, (m, hook) => bare(hook) && {family: 'power-multiplier',
    assumptions: [POWER_STACK_ASSUMPTION], rules: [{hook: 'modifyOutgoing', op: 'mulPower', pct: 100}]}],
  [/^当对手体力大于(\d+)时[，,]所有攻击暴击概率提升(\d+)%$/, (m, hook) => bare(hook) && {family: 'crit-chance-bonus',
    assumptions: [HP_CONDITION_ASSUMPTION], rules: [{hook: 'modifyOutgoing',
      if: [{op: 'foeHpAboveFlat', n: Number(m[1])}, {op: 'attackMove'}], then: [{op: 'critBonus', pct: Number(m[2])}]}]}],
  [/^若对手体力低于25%[，,]则所有技能必定瞬杀对手$/, (m, hook) => {
    const t = explicit(hook, 'turnStart');
    // #34: the HP check is taken at round start (flag), not after each skill; a foe pushed below 25% mid-round is
    // not executed until the next round start sees it.
    return t && {family: 'attack-execute-hp', assumptions: [EXECUTE_ASSUMPTION, ALL_SKILL_ASSUMPTION, SKILL_TIMING_ASSUMPTION], rules: [
      {hook: 'turnStart', op: 'flagClear', key: 'executeBelow25'},
      {hook: 'turnStart', if: [{op: 'hpBelow', who: 'foe', percent: 25, compare: 'lt'}], then: [{op: 'flagSet', key: 'executeBelow25'}]},
      {hook: 'afterSkill', if: [{op: 'flag', key: 'executeBelow25'}],
        then: [{op: 'dealDamage', fractionOfCurrent: 1, channel: 'trueDamage', target: 'foe'}]}]};
  }],
  // --- panel/order conditions and HP comparisons -------------------------------------------------------------------
  [/^若血量低于对手则受到的伤害减少(\d+)点$/, (m, hook) => {
    const t = timing(hook, 'turnStart', COND_TURN_START_ASSUMPTION);
    return t && {family: 'turn-start-flat-reduction', assumptions: [...t.notes, FLAT_THIS_TURN_ASSUMPTION], rules: [{hook: t.hook,
      if: [{op: 'hpCompare', compare: 'lt'}],
      then: [{hook: t.hook, duration: 'thisTurn', actions: [{hook: 'modifyIncoming', op: 'flatIncoming', n: Number(m[1])}]}]}]};
  }],
  [/^若对手处于冻伤状态[，,]则自身本回合受到的伤害减少(\d+)点$/, (m, hook) => {
    const t = timing(hook, 'turnStart', COND_TURN_START_ASSUMPTION);
    const id = statusIdOf('冻伤');
    return t && id != null && {family: 'turn-start-flat-reduction', assumptions: [...t.notes, FLAT_THIS_TURN_ASSUMPTION], rules: [{hook: t.hook,
      if: [hasStatusId(id)],
      then: [{hook: t.hook, duration: 'thisTurn', actions: [{hook: 'modifyIncoming', op: 'flatIncoming', n: Number(m[1])}]}]}]};
  }],
  [/^体力高于对手时受到的伤害减少(\d+)%$/, (m, hook) => bare(hook) && {family: 'incoming-damage-reduction',
    assumptions: [INCOMING_SCOPE_ASSUMPTION], rules: [{hook: 'modifyIncoming', if: [{op: 'hpCompare', compare: 'gt'}],
      then: [{op: 'mulIncoming', pct: -Number(m[1])}]}]}],
  [/^体力低于对手时每回合吸取对手1\/(\d+)体力$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'timed-drain', assumptions: [DRAIN_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      if: [{op: 'hpCompare', compare: 'lt'}], then: [{op: 'drain', fraction: Number(m[1])}]}]};
  }],
  [/^若对手使用攻击技能[，,]?恢复(\d+)HP$/, (m, hook) => bare(hook) && {family: 'foe-attack-heal',
    assumptions: [HIT_ASSUMPTION, FOE_STATUS_TIMING_ASSUMPTION], rules: [{hook: 'afterHit', op: 'heal', flat: Number(m[1])}]}],
  [/^若对手使用属性技能[，,]?则特攻\+(\d+)[，,]速度\+(\d+)$/, (m, hook) => bare(hook) && {family: 'foe-status-stage',
    assumptions: [FOE_STATUS_TIMING_ASSUMPTION], rules: [{hook: 'beforeFoeSkill', if: [{op: 'statusMove'}], then: [
      {op: 'stage', target: 'self', stat: 'spAtk', delta: Number(m[1])},
      {op: 'stage', target: 'self', stat: 'spd', delta: Number(m[2])}]}]}],
  [/^自己出手时[，,]若体力高于对手[，,]则所有攻击技能威力翻倍$/, (m, hook) => bare(hook) && {family: 'power-multiplier',
    assumptions: [ORDER_SELF_ASSUMPTION, POWER_STACK_ASSUMPTION], rules: [{hook: 'modifyOutgoing',
      if: [{op: 'movedFirst', value: true}, {op: 'hpCompare', compare: 'gt'}], then: [{op: 'mulPower', pct: 100}]}]}],
  [/^自己出手时[，,]若体力低于对手[，,]则所有技能吸收对手1\/(\d+)最大HP$/, (m, hook) => bare(hook) && {family: 'timed-drain',
    assumptions: [ORDER_SELF_ASSUMPTION, ALL_SKILL_ASSUMPTION, DRAIN_ASSUMPTION], rules: [{hook: 'afterSkill',
      if: [{op: 'movedFirst', value: true}, {op: 'hpCompare', compare: 'lt'}], then: [{op: 'drain', fraction: Number(m[1])}]}]}],
  [/^血量低于1\/(\d+)时免疫一切攻击技能$/, (m, hook) => bare(hook) && {family: 'evade-attack',
    assumptions: [IMMUNE_ATTACK_ASSUMPTION], rules: [{hook: 'defendHit',
      if: [{op: 'hpBelow', who: 'self', fraction: Number(m[1]), compare: 'lt'}], then: [{op: 'dodgeChance', pct: 100}]}]}],
  // The "自身体力小于1/N时" condition is consumed by clause() (predicate hpBelow), which leaves the comma behind.
  [/^[，,]所有攻击技能先制\+(\d+)$/, (m, hook) => bare(hook) && {family: 'low-hp-priority',
    assumptions: [LOW_HP_PRIORITY_ASSUMPTION], rules: [{hook: 'priority', if: [{op: 'attackMove'}], then: [{op: 'addPriority', n: Number(m[1])}]}]}],
  [/^若体力低于1\/(\d+)[，,]并且自身体力低于对手[，,]则将对手的体力变成和自己的体力一致$/, (m, hook) => {
    const t = explicit(hook, 'turnEnd');
    return t && {family: 'set-foe-hp', assumptions: [SET_HP_ASSUMPTION], rules: [{hook: t.hook,
      if: [{op: 'hpBelow', who: 'self', fraction: Number(m[1]), compare: 'lt'}, {op: 'hpCompare', compare: 'lt'}],
      then: [{op: 'setFoeHpToSelf'}]}]};
  }],
  [/^当受到的伤害大于自身体力的1\/(\d+)时[，,]该伤害自动抵消(\d+)%$/, (m, hook) => bare(hook) && {family: 'incoming-damage-reduction',
    assumptions: [INCOMING_SCOPE_ASSUMPTION, PRE_CRIT_ASSUMPTION], rules: [{hook: 'modifyIncoming',
      if: [{op: 'incomingCompare', fraction: Number(m[1]), compare: 'gt'}], then: [{op: 'mulIncoming', pct: -Number(m[2])}]}]}],
  [/^免疫低于(\d+)的攻击伤害$/, (m, hook) => bare(hook) && {family: 'incoming-immunity',
    assumptions: [PRE_CRIT_ASSUMPTION], rules: [{hook: 'modifyIncoming',
      if: [{op: 'incomingCompare', value: Number(m[1]), compare: 'lt'}], then: [{op: 'mulIncoming', pct: -100}]}]}],
  // The partner (伙伴) wording drops the crit cap; it then reads as the 100% cap of probability.
  [/^自身HP每降低(\d+)%[，,]则自身受到的伤害减少(\d+)%（上限(\d+)%）且致命一击概率上升(\d+)%(?:（上限(\d+)%）)?$/, (m, hook) => bare(hook) && {
    family: 'hp-missing-scaling', assumptions: [SCALED_ASSUMPTION], rules: [
      {hook: 'modifyIncoming', op: 'mulIncomingPerMissing', per: Number(m[1]), pct: Number(m[2]), cap: Number(m[3])},
      {hook: 'modifyOutgoing', op: 'critPerMissing', per: Number(m[1]), pct: Number(m[4]), cap: m[5] == null ? 100 : Number(m[5])}]}],
  [/^体力每减少(\d+)%[，,]受到的伤害减少(\d+)%$/, (m, hook) => bare(hook) && {family: 'hp-missing-scaling',
    assumptions: [INCOMING_SCOPE_ASSUMPTION, SCALED_ASSUMPTION], rules: [
      {hook: 'modifyIncoming', op: 'mulIncomingPerMissing', per: Number(m[1]), pct: Number(m[2]), cap: 100}]}],
  [/^所有技能附带自身最大体力(\d+)%的固定伤害$/, (m, hook) => bare(hook) && {family: 'self-max-fixed-damage',
    assumptions: [ALL_SKILL_ASSUMPTION, SCALED_FIXED_ASSUMPTION], rules: [{hook: 'afterSkill', op: 'dealFixedScaled', source: 'selfMax', pct: Number(m[1])}]}],
  [/^每次使用攻击技能附加自身已损失体力值(\d+)%的固定伤害$/, (m, hook) => bare(hook) && {family: 'self-missing-fixed-damage',
    assumptions: [SCALED_FIXED_ASSUMPTION], rules: [{hook: 'afterAttack', op: 'dealFixedScaled', source: 'selfMissing', pct: Number(m[1])}]}],
  [/^附加自身当前速度能力(?:值|提升状态)?(?:提升)?段数\*(\d+)的固定伤害$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'stage-fixed-damage', assumptions: [SCALED_FIXED_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      op: 'dealFixedScaled', source: 'selfSpdStage', per: Number(m[1])}]};
  }],
  // --- combined and whole-clause forms -----------------------------------------------------------------------------
  [/^每次直接攻击都有(\d+)%概率使对手进入随机异常状态$/, (m, hook) => bare(hook) && {family: 'attack-status-random',
    assumptions: [DIRECT_ATTACK_ASSUMPTION, RANDOM_STATUS_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'inflictRandom', chance: Number(m[1])}]}],
  [/^(?:每次使用)?(?:攻击技能)?攻击时若造成伤害(大于|小于)(\d+)则恢复(\d+)点?HP$/, (m, hook) => bare(hook) && {family: 'attack-heal-conditional',
    assumptions: [DEALT_ASSUMPTION], rules: [{hook: 'afterAttack',
      if: [{op: 'dealtDamage', value: Number(m[2]), compare: m[1] === '大于' ? 'gt' : 'lt'}], then: [{op: 'heal', flat: Number(m[3])}]}]}],
  [/^攻击时若造成伤害小于(\d+)则特攻\+(\d+)、速度\+(\d+)$/, (m, hook) => bare(hook) && {family: 'attack-stage-conditional',
    assumptions: [DEALT_ASSUMPTION], rules: [{hook: 'afterAttack', if: [{op: 'dealtDamage', value: Number(m[1]), compare: 'lt'}], then: [
      {op: 'stage', target: 'self', stat: 'spAtk', delta: Number(m[2])},
      {op: 'stage', target: 'self', stat: 'spd', delta: Number(m[3])}]}]}],
  [/^受到的伤害大于(\d+)[，,]?则恢复自身全部体力$/, (m, hook) => bare(hook) && {family: 'hit-heal-full',
    assumptions: [STRIKE_DAMAGE_ASSUMPTION, HIT_ASSUMPTION], rules: [{hook: 'afterHit',
      if: [{op: 'strikeDamage', value: Number(m[1]), compare: 'gt'}], then: [{op: 'heal', full: true}]}]}],
  [/^使用攻击技能(\d+)%概率威力翻倍$/, (m, hook) => bare(hook) && {family: 'power-multiplier',
    assumptions: [POWER_STACK_ASSUMPTION, PROBABILITY_ASSUMPTION], rules: [{hook: 'modifyOutgoing', op: 'mulPower', pct: 100, chance: Number(m[1])}]}],
  [/^自身攻击有1\/(\d+)的概率威力翻倍（可以与暴击叠加）$/, (m, hook) => bare(hook) && {family: 'power-multiplier',
    assumptions: [POWER_STACK_ASSUMPTION, PROBABILITY_ASSUMPTION], rules: [{hook: 'modifyOutgoing', op: 'mulPower', pct: 100, chance: 100 / Number(m[1])}]}],
  [/^对手每回合减少(\d+)HP$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'foe-hp-reduce', assumptions: [FOE_HP_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      op: 'dealDamage', target: 'foe', fixed: Number(m[1]), channel: 'fixed'}]};
  }],
  [/^每回合恢复最大体力值1\/(\d+)$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'timed-heal', assumptions: t.notes, rules: [{hook: t.hook, op: 'heal', fraction: Number(m[1])}]};
  }],
  [/^若自身不处于异常状态[，,]则对手每回合随机(两|二|\d)项属性-1$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', COND_TURN_END_ASSUMPTION);
    const count = cnCount(m[1]);
    return t && count && {family: 'random-stat-foe', assumptions: [RANDOM_STAT_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      if: [{op: 'hasStatus', who: 'self', present: false}], then: [{op: 'randomStage', target: 'foe', count, delta: -1}]}]};
  }],
  // The partner (伙伴) wording drops （仅1次）; it is read as the same once-per-battle grant.
  [/^若自身处于异常状态[，,]则获得一个可抵御(\d+)点伤害的护盾(?:（仅1次）)?$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', COND_TURN_END_ASSUMPTION);
    return t && {family: 'timed-shield', assumptions: [...t.notes, ONCE_ASSUMPTION], rules: [{hook: t.hook,
      if: [{op: 'hasStatus', who: 'self', present: true}],
      then: [{hook: t.hook, duration: 'nTimes', n: 1, actions: [{op: 'shield', points: Number(m[1])}]}]}]};
  }],
  [/^(\d+)%概率反弹对手的攻击伤害$/, (m, hook) => bare(hook) && {family: 'reflect-damage-fraction',
    assumptions: [REFLECT_ASSUMPTION, PROBABILITY_ASSUMPTION], rules: [{hook: 'afterDamage', op: 'dealDamage', target: 'foe',
      channel: 'direct', fractionOfDamage: 1, chance: Number(m[1])}]}],
  [/^反弹1\/(\d+)对手造成的伤害$/, (m, hook) => bare(hook) && {family: 'reflect-damage-fraction',
    assumptions: [REFLECT_ASSUMPTION], rules: [{hook: 'afterDamage', op: 'dealDamage', target: 'foe', channel: 'direct',
      fractionOfDamage: Number(m[1])}]}],
  [/^每次使用攻击技能恢复(\d+)点?HP$/, (m, hook) => bare(hook) && {family: 'attack-heal',
    assumptions: [], rules: [{hook: 'afterAttack', op: 'heal', flat: Number(m[1])}]}],
  [/^每次使用属性技能附加(\d+)点固定伤害$/, (m, hook) => bare(hook) && {family: 'status-move-fixed-damage',
    assumptions: [], rules: [{hook: 'afterSkill', if: [{op: 'statusMove'}],
      then: [{op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]}]}],
  [/^所有攻击附加(\d+)点固定伤害$/, (m, hook) => (hook == null || hook === 'afterSkill') && {family: 'attack-fixed-damage',
    assumptions: [], rules: [{hook: 'afterAttack', op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]}],
  [/^每(\d+)回合吸收对手1\/(\d+)最大HP$/, (m, hook) => {
    const t = timing(hook, 'turnEnd', TURN_END_ASSUMPTION);
    return t && {family: 'timed-drain', assumptions: [ROUND_EVERY_ASSUMPTION, DRAIN_ASSUMPTION, ...t.notes], rules: [{hook: t.hook,
      if: [{op: 'roundEvery', n: Number(m[1])}], then: [{op: 'drain', fraction: Number(m[2])}]}]};
  }],
  [/^恢复(\d+)点?HP$/, (m, hook) => {
    const t = explicit(hook, 'turnEnd');
    return t && {family: 'timed-heal', assumptions: [], rules: [{hook: t.hook, op: 'heal', flat: Number(m[1])}]};
  }],
  [/^所有攻击无视对手双防提升$/, (m, hook) => bare(hook) && {family: 'ignore-foe-up',
    assumptions: [IGNORE_UP_ASSUMPTION], rules: [{op: 'ignoreFoeUp'}]}],
  [/^(?:上场|登场|出场|出战|首次登场|首次上场)第一回合免疫并反弹所有异常状态（每场战斗只能触发一次）$/, (m, hook) => bare(hook) && {
    family: 'status-reflect-window', assumptions: [WINDOW_CONVENTION], rules: [{hook: 'onEntry', effectId: 191, args: [1]}]}],
  [/^首回合受到伤害减半$/, (m, hook) => bare(hook) && {family: 'first-round-half-damage',
    assumptions: [WINDOW_CONVENTION, INCOMING_SCOPE_ASSUMPTION], rules: [{hook: 'onEntry', duration: 'nTurns', n: 1,
      actions: [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -50}]}]}],
  [/^(\d)回合内任何攻击技能都将附带(\d+)点固定伤害$/, (m, hook) => bare(hook) && {family: 'window-attack-fixed-damage',
    assumptions: [WINDOW_CONVENTION], rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]),
      actions: [{hook: 'afterAttack', op: 'dealDamage', fixed: Number(m[2]), channel: 'fixed', target: 'foe'}]}]}],
  [/^首次(?:登场|出场|出战|上场)前(\d)回合受到致命伤害残留1点HP$/, (m, hook) => bare(hook) && {family: 'survive-lethal-hit',
    assumptions: [WINDOW_CONVENTION, SURVIVE_ASSUMPTION], rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]),
      actions: [{hook: 'surviveLethal', op: 'surviveLethal', keep: 1}]}]}],
  [/^上场后(\d)回合内使对手属性技能无效（只触发一次）$/, (m, hook) => bare(hook) && {family: 'skill-disable',
    assumptions: [WINDOW_CONVENTION, SKILL_DISABLE_ASSUMPTION, ONCE_ASSUMPTION], rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]),
      actions: [{hook: 'beforeFoeSkill', duration: 'nTimes', n: 1, actions: [{op: 'negateFoeSkill', scope: 'status'}]}]}]}],
];

/**
 * Closed misc grammar. Returns {family, rules, assumptions, engine: true} or null. `hook` is the timing already consumed
 * by compile.mjs (e.g. 'turnEnd' from 战斗阶段结束时), or null.
 */
export function miscAtom(text, hook) {
  for (const [re, build] of FORMS) {
    const m = text.match(re);
    if (!m) continue;
    const out = build(m, hook ?? null);
    if (out) return {...out, engine: true};
  }
  return null;
}

/**
 * Two clauses joined by a comma: each half must compile on its own. `compile` is compileSoulText. Returns the merged
 * {rules, families, assumptions} or null. Callers try this only after the whole part is unsupported.
 */
export function joinedClause(part, compile) {
  for (let i = 0; i < part.length; i++) {
    if (part[i] !== '，' && part[i] !== ',') continue;
    const left = compile(part.slice(0, i));
    if (!left.supported) continue;
    const right = compile(part.slice(i + 1));
    if (!right.supported) continue;
    // Two panel bonuses would add up across the comma; the panel grammar rejects repeated keys, so do the same here.
    const panel = side => side.rules.filter(node => node.op === 'permanentStat').length;
    if (panel(left) && panel(right)) continue;
    // A leading condition (e.g. 满体力时A，B) may scope both halves; joining would drop it from B, so reject the split.
    // attackMove only narrows the move type of a 「使用攻击技能」 clause (beforeSkill), it scopes nothing else.
    const conditioned = side => side.rules.some(node => node.if?.some(p => p.op !== 'affectedBoss' && p.op !== 'attackMove'));
    if (conditioned(left) && !conditioned(right)) continue;
    return {
      rules: [...left.rules, ...right.rules],
      families: [...left.families, ...right.families],
      assumptions: [...(left.assumptions ?? []), ...(right.assumptions ?? [])],
    };
  }
  return null;
}
