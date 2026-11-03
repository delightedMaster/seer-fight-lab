// Batch 29 round 2, group D: status and ability-event mechanics (issue #29 round 2).
// statusAtom() is called from compile.mjs atom() right after engineAtom(). Each form is one whole clause and returns null
// otherwise. Numbers are literal parameters; nothing here reads free text. Timing words are consumed by compile.mjs before
// atom() runs, so a form that starts with a timing word checks `hook` itself.
import {PROBABILITY_ASSUMPTION, INCOMING_SCOPE_ASSUMPTION} from './grammar-damage.mjs';
import {ROUND_EVERY_ASSUMPTION} from './grammar-misc.mjs';
import {STATUS_DEFS} from '../statuses.mjs';

export const ICE_ASSUMPTION = '冰封按引擎既有的异常定义结算：未声明回合数时随机 2～3 回合，冰封期间无法出招，结束时转化为冻伤。';
export const FOE_UP_COUNT_ASSUMPTION = '“对手每处于一种能力提升状态”按对手每项能力等级为正计一种；冰封概率上限 100%。';
export const CUT_ASSUMPTION = '“降低对手1/N当前体力”按真实伤害结算（无视护盾与护罩）；每次攻击命中记一次，在战斗阶段结束时依次按当时对手的当前体力结算。';
export const FOE_MISS_ASSUMPTION = '“对手攻击miss”指对手攻击技能未命中本方（含闪避）；失明造成的落空与属性技能不计。';
export const FIXED_DIRECT_ASSUMPTION = '“直接给对手造成N点固定伤害”按固定伤害管线结算（与附加固定伤害相同），不附加其他条件。';
export const STAT_CHECK_ASSUMPTION = '能力变化的检查时点：对手每次行动前以及战斗阶段结束前，检查自上次检查以来的能力等级净变化；检查之间的变化按最后一次检查归属行动方。';
export const ROUND_STAT_ASSUMPTION = '“本回合能力等级发生变化”与“能力下降被解除”按回合开始时与战斗阶段结束时的能力等级净值比较：同回合内先变化后复原不计。';
export const RAISE_IMMUNITY_ASSUMPTION = '“每次提升能力”按每项能力在两次检查之间的净提升计一次；每次计一次抵挡一次攻击伤害，可累加。';
export const REFLECT_STAGE_ASSUMPTION = '“反弹对手给予的能力下降”指对手行动造成的自身能力等级下降（按项、净值）在下一次检查时按原数值反弹给对手；对手免疫能力下降时不生效。';
export const ABSORB_ASSUMPTION = '“吸收对手能力提升”按转移理解：对手每项能力等级为正的部分清零，并按相同等级数加到自身（与效果 85 相同）；技能结算后判断，对手无能力提升时不触发。';
export const EACH_TURN_ASSUMPTION = '源说明写“每回合”未注明时点，按回合开始时结算一次，能力等级持续累计。';
export const NEXT_TURNS_ASSUMPTION = '“下2回合”按重生后N回合的计时约定：命中所在回合的剩余部分也生效，之后再持续 2 个完整回合（计时使用 N+1），每次命中刷新。';
export const RANDOM_MIRROR_ASSUMPTION = '“随机吸取对手N项能力值-1”从六项能力中用战斗随机数不重复抽取：对手对应能力等级 -1，自身同项 +1（对手免疫能力下降的项不生效）。';

const bareOnly = hook => hook == null;
const statusIdOf = name => Object.values(STATUS_DEFS).find(def => def.name === name)?.id;

const FORMS = [
  // --- ice: skill use on a 冻伤 foe (181) and attack / skill chances (318, 374) --------------------------------------
  [/^使用技能时若对手处于冻伤状态[，,]则100%使对手冰封$/, (m, hook) => bareOnly(hook) && {family: 'status-ice',
    assumptions: [ICE_ASSUMPTION],
    rules: [{hook: 'afterSkill', if: [{op: 'hasStatus', who: 'foe', id: statusIdOf('冻伤')}],
      then: [{op: 'inflict', target: 'foe', status: '冰封', chance: 100}]}]}],
  [/^若我方使用攻击技能[，,](\d+)%的概率令对(?:手|面)进入冰封$/, (m, hook) => bareOnly(hook) && {family: 'attack-ice',
    assumptions: [ICE_ASSUMPTION, PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '冰封', chance: Number(m[1])}]}],
  [/^若我方使用属性技能[，,]立即恢复自身1\/(\d+)最大HP$/, (m, hook) => bareOnly(hook) && {family: 'status-move-heal',
    assumptions: [], rules: [{hook: 'afterSkill', if: [{op: 'statusMove'}], then: [{op: 'heal', fraction: Number(m[1])}]}]}],
  [/^攻击(\d+)%使对手冰封[，,]对手每处于一种能力提升状态[，,]冰封概率提升(\d+)%$/, (m, hook) => bareOnly(hook) && {family: 'attack-ice-scaled',
    assumptions: [ICE_ASSUMPTION, PROBABILITY_ASSUMPTION, FOE_UP_COUNT_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'inflictPerFoeStatUp', status: '冰封', base: Number(m[1]), per: Number(m[2])}]}],

  // --- foe miss (121) -----------------------------------------------------------------------------------------------
  [/^若对手攻击miss则对手冻伤$/, (m, hook) => bareOnly(hook) && {family: 'foe-miss-status',
    assumptions: [FOE_MISS_ASSUMPTION],
    rules: [{hook: 'foeMiss', if: [{op: 'attackMove'}], then: [{op: 'inflict', target: 'foe', status: '冻伤', chance: 100}]}]}],

  // --- battle-phase end checks on the round's net stage change (108, 113) -------------------------------------------
  [/^若对手能力下降被解除[，,]则战斗阶段结束时直接给对手造成(\d+)点固定伤害$/, (m, hook) => bareOnly(hook) && {family: 'foe-down-removed-damage',
    assumptions: [ROUND_STAT_ASSUMPTION, FIXED_DIRECT_ASSUMPTION],
    rules: [{hook: 'turnStart', op: 'snapRoundStages'},
      {hook: 'turnEnd', if: [{op: 'foeDownRemovedRound'}], then: [{op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]}]}],
  [/^若对手本回合能力等级发生变化[，,]则战斗阶段结束时恢复1\/(\d+)最大HP$/, (m, hook) => bareOnly(hook) && {family: 'foe-stage-change-heal',
    assumptions: [ROUND_STAT_ASSUMPTION],
    rules: [{hook: 'turnStart', op: 'snapRoundStages'},
      {hook: 'turnEnd', if: [{op: 'foeStageChangedRound'}], then: [{op: 'heal', fraction: Number(m[1])}]}]}],

  // --- stage checkpoints (110, 163) -----------------------------------------------------------------------------------
  [/^对手每次提升能力时触发效果[：:]完全抵挡对手的一次攻击伤害（可重复触发）$/, (m, hook) => bareOnly(hook) && {family: 'foe-raise-immunity',
    assumptions: [STAT_CHECK_ASSUMPTION, RAISE_IMMUNITY_ASSUMPTION],
    rules: [{hook: 'stageCheck', op: 'captureStages'}, {hook: 'stageCheck', op: 'grantFoeRaiseImmunity'}]}],
  [/^每回合自身速度\+(\d)[，,]对手速度-(\d)$/, (m, hook) => bareOnly(hook) && {family: 'timed-stage',
    assumptions: [EACH_TURN_ASSUMPTION],
    rules: [{hook: 'turnStart', op: 'stage', target: 'self', stat: 'spd', delta: Number(m[1])},
      {hook: 'turnStart', op: 'stage', target: 'foe', stat: 'spd', delta: -Number(m[2])}]}],
  [/^反弹对手给予的能力下降$/, (m, hook) => bareOnly(hook) && {family: 'stage-down-reflect',
    assumptions: [STAT_CHECK_ASSUMPTION, REFLECT_STAGE_ASSUMPTION],
    rules: [{hook: 'stageCheck', op: 'captureStages'}, {hook: 'stageCheck', op: 'reflectSelfDrops'}]}],

  // --- stat absorption and clearing (241, 364, 366) -----------------------------------------------------------------
  // The timing word of 241 is consumed by compile.mjs, so the clause reaches here as turnEnd.
  [/^解除自身的命中等级下降效果$/, (m, hook) => hook === 'turnEnd' && {family: 'timed-clear', assumptions: [],
    rules: [{hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'statDown', stat: 'accuracy'}]}],
  [/^所有技能都能吸收对手能力提升$/, (m, hook) => bareOnly(hook) && {family: 'absorb-stat-up',
    assumptions: [ABSORB_ASSUMPTION], rules: [{hook: 'afterSkill', op: 'absorbStatUps'}]}],
  // Joined after the absorb clause (compile's joinedClause keeps the order); reads the absorb result of the same skill.
  [/^吸收成功(\d+)%概率使对手害怕$/, (m, hook) => bareOnly(hook) && {family: 'absorb-status',
    assumptions: [PROBABILITY_ASSUMPTION],
    rules: [{hook: 'afterSkill', op: 'inflictIfAbsorbed', status: '害怕', chance: Number(m[1])}]}],
  [/^登场后[，,]每(\d+)回合触发致命一击$/, (m, hook) => bareOnly(hook) && {family: 'forced-crit-periodic',
    assumptions: [ROUND_EVERY_ASSUMPTION],
    rules: [{if: [{op: 'roundEvery', n: Number(m[1])}], then: [{op: 'mustCrit', chancePercent: 100}]}]}],
  [/^攻击技能命中时随机吸取对手(\d)项能力值-1$/, (m, hook) => bareOnly(hook) && {family: 'random-stat-mirror',
    assumptions: [RANDOM_MIRROR_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'randomMirror', count: Number(m[1]), delta: -1}]}],
  [/^属性技能命中时下2回合受到的伤害减少50%$/, (m, hook) => bareOnly(hook) && {family: 'status-move-window-reduction',
    assumptions: [NEXT_TURNS_ASSUMPTION, INCOMING_SCOPE_ASSUMPTION],
    rules: [{hook: 'afterSkill', if: [{op: 'statusMove'}], then: [{hook: 'afterSkill', duration: 'nTurns', n: 3, refresh: true,
      actions: [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -50}]}]}]}],

  // --- 181 second clause: queued 1/N cuts per attack, applied at battle-phase end -----------------------------------
  [/^每次使用攻击技能在战斗阶段结束时降低对手1\/(\d+)当前体力$/, (m, hook) => bareOnly(hook) && {family: 'foe-hp-cut-per-attack',
    assumptions: [CUT_ASSUMPTION],
    rules: [{hook: 'afterAttack', op: 'queueFoeCut'}, {hook: 'turnEnd', op: 'flushFoeCuts', fraction: Number(m[1])}]}],
];

/**
 * Status and ability-event forms for batch 29r2 group D. Returns {family, rules, assumptions, engine: true} or null.
 */
export function statusAtom(text, hook) {
  for (const [re, build] of FORMS) {
    const m = text.match(re);
    if (!m) continue;
    const out = build(m, hook ?? null);
    if (out) return {...out, engine: true};
  }
  return null;
}
