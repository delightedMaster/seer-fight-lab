// Batch 5 grammar: engine mechanisms (rebirth, lethal survival, heal block, timed shield, skill lockout,
// forced-crit chain, stat-up counting, spirit damage formula, power edits). Closed grammar, parameterised numbers.
// `engineAtom` is called from compile.mjs atom(); a clause it matches is flagged `engine: true`, which is the only
// way a clause may contain the activation keywords that compile.mjs otherwise rejects (see GATE there).
import {STATUS_DEFS} from '../statuses.mjs';

const STATUS_WORD = '(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)';
const statusId = name => Object.values(STATUS_DEFS).find(def => def.name === name)?.id;

export const REBIRTH_ASSUMPTION = '重生约定：致死伤害结算后立即触发（任何来源，含反伤与异常伤害；先于胜负判定），整场最多一次，概率重生只在致死时掷一次；体力恢复至上限；清除双方全部能力提升与下降，不含回合类效果、异常状态与护盾；技能濒死保护（保留体力）先于重生结算；多段攻击打出重生后，其余段数不再命中；BOSS 模式不改变，除非原文注明。';
export const REBIRTH_POWER_ASSUMPTION = '“重生后N回合内”：重生所在回合的剩余部分不计入，之后的 N 个完整回合有效。';
export const SURVIVE_ASSUMPTION = '致死保留体力约定：只拦截攻击技能造成的红伤（在护盾吸收与技能濒死保护之后判断），不拦截固定/百分比伤害、反伤与异常伤害；原文未写次数时，窗口内每次致死都生效（多段攻击每段独立判断）；写明 N 次时整场共 N 次；保留体力不超过当前体力。';
export const NO_DAMAGE_ASSUMPTION = '“本回合没有受到伤害”按该回合内自身体力实际减少判断（攻击、固定伤害、反伤、异常跳伤；被护盾完全吸收不算），在回合结束时点评估，早于回合末的异常结算；体力药恢复不抵消。';
export const NEXT_TURN_ASSUMPTION = '“下回合”指下一个完整回合；每个满足条件的回合结束时重新武装，不叠加。';
export const FLAT_INCOMING_ASSUMPTION = '固定减伤约定：对每次攻击的红伤在致命一击加成之后、护盾吸收之前扣除，不低于 0；多段攻击每段独立扣除。';
export const HEAL_BLOCK_ASSUMPTION = '禁疗约定：对手本回合内通过自身技能（含吸血、吸取类效果）的体力恢复失败；体力药、魂印与特性恢复、异常结算不受影响；在触发方出招结算后生效，只影响此后的对手技能，不回溯。';
export const TIMED_SHIELD_ASSUMPTION = '限时护盾约定：点数并入通用护盾池，登场时获得则第 1 回合起算，持续 N 回合，到期时清除池中至多该次授予点数；被击破或被消除的部分不补回。“首次出场”在单挑中等同于登场。';
export const CRIT_CHAIN_ASSUMPTION = '必定致命一击链约定：登场时武装，直到下一次攻击技能结算后消耗；若该次攻击未致命或未造成伤害则再次武装，下一次攻击必定致命（可连续）；未命中不消耗也不武装。';
export const STAT_UP_COUNT_ASSUMPTION = '按能力提升种类计数约定：每有一项能力等级大于 0 的属性（含命中）附加一份固定伤害（粉伤管线，攻击技能结算后）；“未触发”按每回合结束时自身没有任何能力提升判断；“每回合”按回合结束时点。';
export const SKILL_DISABLE_ASSUMPTION = '技能失效约定：对手使用技能时判断（先于该技能的任何效果）；失效则整个技能无效果；概率在每次匹配范围的对手出招时掷一次；“属性技能”指技能类别 4；“对手先出手”按《时点一览》§4 指对手本回合实际先于本方出招（movedFirst）。';
export const SPIRIT_ASSUMPTION = '攻击与特攻均取两者面板较高值，能力等级仍分别按物攻、特攻计算；复制对手攻击力的效果优先。';
export const IGNORE_UP_ASSUMPTION = '“登场N回合内”：登场时起算，第 1 至第 N 回合有效；无视对手防御、特防的能力提升，能力下降照常生效。';
export const POWER_WINDOW_ASSUMPTION = '威力修正约定：回合开始时判断，本回合内生效；对手威力下降作用于对手出招的技能威力，与自身修正均为乘算，先于属性克制与暴击。';
export const RANDOM_POWER_ASSUMPTION = '随机附加威力：仅对威力大于 0 的攻击技能，每次出招在区间内均匀取整一次（多段攻击各段共用）。';

const hookIs = (hook, ...allowed) => !hook || allowed.includes(hook);

export function engineAtom(text, hook) {
  let m;
  // --- rebirth ---------------------------------------------------------------------------------------------
  if ((m = text.match(/^(?:受到致死攻击时)?(\d+)%(?:概率)?重生(?:一次)?[，,]?重生(?:同时|时)清除(?:敌我)?双方的?能力(?:提升|上升)(?:、|和)下降状态(?:[，,]重生后(\d+)回合内所有技能威力提升(\d+)%)?$/)) && hookIs(hook, 'onKo')) {
    const rules = [{hook: 'onKo', duration: 'nTimes', n: 1, actions: [{op: 'rebirth', chancePercent: Number(m[1]), clearStages: true}]}];
    const notes = [REBIRTH_ASSUMPTION];
    if (m[2]) {
      // #34: the rebirth round's remainder does not count (REBIRTH_POWER_ASSUMPTION): the next N full rounds.
      rules.push({hook: 'onKo', if: [{op: 'previousTriggered'}], then: [{hook: 'onKo', duration: 'nextTurns', n: Number(m[2]),
        actions: [{hook: 'modifyOutgoing', op: 'powerPct', pct: Number(m[3])}]}]});
      notes.push(REBIRTH_POWER_ASSUMPTION, POWER_WINDOW_ASSUMPTION);
    }
    return {family: 'rebirth-on-ko', rules, assumptions: notes, engine: true};
  }
  // --- lethal-hit survival ---------------------------------------------------------------------------------
  if ((m = text.match(/^受到(?:致命伤害|致死攻击)时(?:有(\d+)次机会)?(?:残留|保留)1点(?:体力|HP)$/)) && hookIs(hook)) {
    const body = {op: 'surviveLethal', keep: 1};
    const rule = m[1] ? {hook: 'surviveLethal', duration: 'nTimes', n: Number(m[1]), actions: [body]} : {hook: 'surviveLethal', ...body};
    return {family: 'survive-lethal-hit', rules: [rule], assumptions: [SURVIVE_ASSUMPTION], engine: true};
  }
  if ((m = text.match(/^受到致死攻击时若对手体力(?:不足|低于)1\/(\d+)(?:时)?(?:残留|保留)1点体力$/)) && hookIs(hook)) {
    return {family: 'survive-lethal-hit', assumptions: [SURVIVE_ASSUMPTION], engine: true,
      rules: [{hook: 'surviveLethal', if: [{op: 'hpBelow', who: 'foe', fraction: Number(m[1]), compare: 'lt'}], then: [{op: 'surviveLethal', keep: 1}]}]};
  }
  if (/^若首回合受到致命伤害则保留1点体力$/.test(text) && hookIs(hook, 'onEntry')) {
    return {family: 'survive-lethal-hit', assumptions: [SURVIVE_ASSUMPTION], engine: true,
      rules: [{hook: 'surviveLethal', if: [{op: 'turnsOnFieldIs', n: 1}], then: [{op: 'surviveLethal', keep: 1}]}]};
  }
  // --- no damage taken this turn ---------------------------------------------------------------------------
  if ((m = text.match(/^若(?:本)?回合内?没有受到伤害[，,]?则恢复(\d+)点体力$/)) && hookIs(hook, 'turnEnd')) {
    return {family: 'no-damage-this-turn', assumptions: [NO_DAMAGE_ASSUMPTION], engine: true,
      rules: [{hook: 'turnEnd', if: [{op: 'damagedThisRound', present: false}], then: [{op: 'heal', flat: Number(m[1])}]}]};
  }
  if ((m = text.match(/^若本回合没有受到伤害[，,]?则下回合受到的伤害减少(\d+)点$/)) && hookIs(hook, 'turnEnd')) {
    return {family: 'no-damage-this-turn', assumptions: [NO_DAMAGE_ASSUMPTION, NEXT_TURN_ASSUMPTION, FLAT_INCOMING_ASSUMPTION], engine: true,
      rules: [{hook: 'turnEnd', if: [{op: 'damagedThisRound', present: false}],
        then: [{hook: 'turnEnd', duration: 'nextTurn', refresh: true, actions: [{hook: 'modifyIncoming', op: 'flatIncoming', n: Number(m[1])}]}]}]};
  }
  // --- heal block ------------------------------------------------------------------------------------------
  if (/^对手本回合无法通过自身技能恢复自身体力$/.test(text) && hook) {
    return {family: 'heal-block', rules: [{hook, op: 'healBlock', target: 'foe'}], assumptions: [HEAL_BLOCK_ASSUMPTION], engine: true};
  }
  // --- timed shield ----------------------------------------------------------------------------------------
  if ((m = text.match(/^(?:(?:首次)?(?:出场|登场|出战)时)?带有能抵挡(\d+)点伤害的(护盾|护罩)[，,]该(?:护盾|护罩)持续(\d+)回合$/))) {
    const prefixed = /^(?:首次)?(?:出场|登场|出战)时/.test(text);
    if (prefixed ? hookIs(hook) : hook === 'onEntry')
      return {family: 'timed-shield', rules: [{hook: 'onEntry', op: 'timedShield', points: Number(m[1]), turns: Number(m[3]), kind: m[2] === '护罩' ? 'barrier' : 'shield'}],
        assumptions: [TIMED_SHIELD_ASSUMPTION], engine: true};
  }
  if ((m = text.match(/^(?:获得|为自身附加)(\d+)点(护盾|护罩)[，,]持续(\d+)回合$/)) && hook) {
    return {family: 'timed-shield', rules: [{hook, op: 'timedShield', points: Number(m[1]), turns: Number(m[3]), kind: m[2] === '护罩' ? 'barrier' : 'shield'}],
      assumptions: [TIMED_SHIELD_ASSUMPTION], engine: true};
  }
  // --- forced crit chain -----------------------------------------------------------------------------------
  const critPassive = {if: [{op: 'flag', key: 'critNext'}], then: [{op: 'mustCrit', chancePercent: 100}]};
  const critClear = {hook: 'afterAttack', op: 'flagClear', key: 'critNext'};
  if (/^登场后[，,]第一次攻击必定致命一击$/.test(text) && hookIs(hook)) {
    return {family: 'forced-crit-chain', assumptions: [CRIT_CHAIN_ASSUMPTION], engine: true,
      rules: [{hook: 'onEntry', op: 'flagSet', key: 'critNext'}, critPassive, critClear]};
  }
  if (/^若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击$/.test(text) && hookIs(hook)) {
    return {family: 'forced-crit-chain', assumptions: [CRIT_CHAIN_ASSUMPTION], engine: true,
      rules: [critPassive, critClear, {hook: 'afterAttack', if: [{op: 'attackFailedCrit'}], then: [{op: 'flagSet', key: 'critNext'}]}]};
  }
  // --- stat-up counting ------------------------------------------------------------------------------------
  if ((m = text.match(/^(?:自身)?每处于一种能力提升状态则附加(\d+)点固定伤害[，,]若未触发则每回合吸取对手(\d+)点体力$/)) && hookIs(hook)) {
    return {family: 'stat-up-count-scaling', assumptions: [STAT_UP_COUNT_ASSUMPTION], engine: true,
      rules: [{hook: 'afterAttack', op: 'fixedPerStatUp', perStat: Number(m[1])},
        {hook: 'turnEnd', if: [{op: 'hasStatus', who: 'self', kind: 'statUp', present: false}], then: [{op: 'drain', flat: Number(m[2])}]}]};
  }
  // --- foe skill lockout -----------------------------------------------------------------------------------
  if ((m = text.match(/^若每回合对手先出手[，,]?则(\d+)%(?:概率)?使对手技能失效$/)) && hookIs(hook)) {
    return {family: 'skill-disable', assumptions: [SKILL_DISABLE_ASSUMPTION], engine: true,
      rules: [{hook: 'beforeFoeSkill', if: [{op: 'movedFirst', value: false}], then: [{op: 'negateFoeSkill', scope: 'all', chancePercent: Number(m[1])}]}]};
  }
  if ((m = text.match(new RegExp(`^若对手处于${STATUS_WORD}状态[，,]?则对手(?:释放的所有|无法使用)属性技能(?:失效)?$`))) && hookIs(hook)) {
    return {family: 'skill-disable', assumptions: [SKILL_DISABLE_ASSUMPTION], engine: true,
      rules: [{hook: 'beforeFoeSkill', if: [{op: 'hasStatus', who: 'foe', id: statusId(m[1])}], then: [{op: 'negateFoeSkill', scope: 'status'}]}]};
  }
  if ((m = text.match(/^(\d+)%(?:的)?概率(?:令|使)对手(?:的)?属性技能失效$/)) && hookIs(hook)) {
    return {family: 'skill-disable', assumptions: [SKILL_DISABLE_ASSUMPTION], engine: true,
      rules: [{hook: 'beforeFoeSkill', op: 'negateFoeSkill', scope: 'status', chancePercent: Number(m[1])}]};
  }
  if (/^首次(?:上场|出场|登场)[，,]对手当回合技能失效$/.test(text) && hookIs(hook)) {
    return {family: 'skill-disable', assumptions: [SKILL_DISABLE_ASSUMPTION, '“首次上场、当回合”按《时点一览》§2 + §7.③ 在该精灵首次登场当回合（turnsOnField === 1 && entryCount === 1）生效。'], engine: true,
      rules: [{hook: 'beforeFoeSkill', if: [{op: 'turnsOnFieldIs', n: 1, firstEntry: true}], then: [{op: 'negateFoeSkill', scope: 'all'}]}]};
  }
  // --- spirit damage formula ---------------------------------------------------------------------------------
  if (/^(?:在战斗中)?攻击(?:和)?特攻等于(?:其中)?较高的一项$/.test(text) && hookIs(hook)) {
    return {family: 'spirit-damage-formula', rules: [{op: 'highAttack'}], assumptions: [SPIRIT_ASSUMPTION], engine: true};
  }
  if ((m = text.match(/^登场(\d+)回合内无视对手的防御和特防能力提升状态$/)) && hookIs(hook)) {
    return {family: 'spirit-damage-formula', assumptions: [IGNORE_UP_ASSUMPTION], engine: true,
      rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]), actions: [{op: 'ignoreFoeUp'}]}]};
  }
  // --- power edits -------------------------------------------------------------------------------------------
  if ((m = text.match(/^若对方血量高于自身[，,]则本回合内自身技能威力提升(\d+)%[，,]对方技能威力下降(\d+)%$/)) && hook === 'turnStart') {
    return {family: 'power-modifier', assumptions: [POWER_WINDOW_ASSUMPTION], engine: true,
      rules: [{hook: 'turnStart', if: [{op: 'hpCompare', compare: 'lt'}], then: [{hook: 'turnStart', duration: 'thisTurn', actions: [
        {hook: 'modifyOutgoing', op: 'powerPct', pct: Number(m[1])}, {hook: 'modifyFoeOutgoing', op: 'foePowerPct', pct: -Number(m[2])}]}]}]};
  }
  if ((m = text.match(/^攻击技能随机附加(\d+)[~～](\d+)点威力$/)) && hookIs(hook)) {
    const min = Number(m[1]), max = Number(m[2]);
    if (max >= min) return {family: 'power-modifier', assumptions: [RANDOM_POWER_ASSUMPTION], engine: true,
      rules: [{hook: 'modifyOutgoing', op: 'powerAddRandom', min, max}]};
  }
  return null;
}
