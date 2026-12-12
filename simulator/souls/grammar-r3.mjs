// Issue #37 soul grammar (soul-rules-10): closed forms covering remaining 1-2999 engine-tractable souls.
// Every match is flagged `engine: true` so timing, window, and model semantics stay explicit and audited.
import {STATUS_DEFS} from '../statuses.mjs';
import {WINDOW_CONVENTION} from './grammar-windows.mjs';
import {FOE_STATUS_TIMING_ASSUMPTION, DRAIN_ASSUMPTION} from './grammar-misc.mjs';
import {TURN_END_ASSUMPTION} from './grammar-timed.mjs';
import {FOE_HP_ASSUMPTION, PROBABILITY_ASSUMPTION} from './grammar-damage.mjs';
import {SURVIVE_ASSUMPTION, SKILL_DISABLE_ASSUMPTION} from './grammar-engine.mjs';
import {ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION} from './grammar-damage-r2.mjs';

const BURN_ID = Object.values(STATUS_DEFS).find(def => def.name === '烧伤')?.id;

export const HEAL_SKILL_ASSUMPTION = '“回血技能”按出招结算期间通过自身技能触发体力恢复（传入正恢复量且未被封疗，含满血时使用恢复技能与带吸血效果的攻击技能）在技能结算后（afterSkill）触发。';
export const CONVERT_DAMAGE_ASSUMPTION = '“将本回合受到的伤害转化为自身体力”在回合结束时（turnEnd，持有者仍存活）结算，按本回合累计实际失去的体力值等量恢复自身体力。';
export const ZERO_ATK_DAMAGE_ASSUMPTION = '“本回合自身造成的攻击伤害为0”指本回合持有者攻击技能对对手实际造成的红伤（HP损失）累计为0（含未使用攻击技能、未命中、技能失效、被免疫或被护盾完全吸收）；在回合结束时结算吸取。';
export const STATUS_FAIL_CAP_ASSUMPTION = '“属性技能失效”包括当回合使用属性技能后被对手魂印令其失效、失神/光环阻断或未命中；生效时当回合受到的攻击伤害（CAP 阶段，可被无视伤害限制穿透）及后续固定/百分比伤害不超过上限。';
export const ATTACK_QUEUE_END_ASSUMPTION = '“每次使用攻击技能…在战斗阶段结束时减少对手1/N最大HP”按攻击技能命中结算后登记（afterAttack），在同回合结束（turnEnd）按粉伤管线扣除；单挑中每回合出手一次。';
export const HEAL_DOUBLE_PASSIVE_ASSUMPTION = '“体力低于1/N时自身恢复能力翻倍”为常驻恢复倍率，按恢复前当前体力是否低于最大体力的 1/N 判定，对技能、吸血、魂印及体力药的恢复量均乘 2。';
export const TURN_ORDER_PENALTY_ASSUMPTION = '“若对手先出手则立即减少1/N HP”在双方先制与速度判定出先后手后、先手方行动前立即触发，按对手最大体力的 1/N 以粉伤管线扣除。';
export const BLOCK_FOE_STAT_UP_ASSUMPTION = '“无法强化自己 / 无法进行能力提升”阻止对手一切能力等级提升（delta > 0），对已有能力提升及能力下降无影响。';
export const IGNORE_DAMAGE_LIMIT_ASSUMPTION = '“无视任何伤害限制效果”按无视攻击伤害上限（CAP 阶段与锁伤效果，同效果 697）结算；对挡伤/免伤类触发不生效。';
export const REVERSE_UP_ASSUMPTION = '“翻转对手能力提升状态”将对手所有正能力等级翻转为等值负等级，受对手能力下降免疫影响；单挑中在开场时点结算。';
export const FIRST_ROUND_DISABLE_ASSUMPTION = '“首次上场、当回合”在单挑中等同第 1 回合。';
export const DEALT_REFLECT_WINDOW_ASSUMPTION = '“2回合内免疫并反弹异常状态（当回合生效）”指造成攻击实际 HP 损失超过阈值后挂上 2 回合效果 191（触发当回合剩余行动及下一完整回合有效）。';
export const FEAR_RAMP_ASSUMPTION = '“出场时所有攻击技能有N%概率令对手害怕，每战斗一回合增加M%”于开场初始化基础概率，并在每回合结束累加 M%（上限 100%），下回合起攻击命中结算后按当前概率判定害怕。';
export const SPEED_BUILD_HP_ASSUMPTION = '“所有对于速度能力的强化同时应用于体力（刻印、学习力）”在本模拟器预设面板下，将速度刻印加成及学习力（若指定）计算的速度增量等量附加到开场体力与体力上限。';
export const TURN_START_INCOMING_ASSUMPTION = '“回合开始时…减少N%受到的攻击伤害（包括固定伤害）”在回合开始判定并挂上当回合减伤窗口，作用于当回合受到的攻击伤害及通过 damage() 结算的固定/百分比等非攻击伤害。';
export const SELF_HP_ABOVE_ATK_FIXED_ASSUMPTION = '“自身体力高于1/N时每次使用攻击技能附加M点固定伤害”按攻击技能结算后（afterAttack）持有者当前体力判定。';

const STATUS_INF = '(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)';

export function r3Atom(text, hook) {
  let m;

  // 96: 每次自身使用回血技能都会使自身防御+1，特防+1
  if (!hook && (m = text.match(/^每次自身使用回血技能都会使自身防御\+(\d+)[，,]特防\+(\d+)$/))) {
    return {
      family: 'heal-skill-stage',
      assumptions: [HEAL_SKILL_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'afterSkill',
        if: [{op: 'usedHealSkill'}],
        then: [
          {op: 'stage', target: 'self', stat: 'def', delta: Number(m[1])},
          {op: 'stage', target: 'self', stat: 'spDef', delta: Number(m[2])},
        ],
      }],
    };
  }

  // 99: 天邪龙王30%的概率将本回合受到的伤害转化为自身体力 (boss suffix stripped by compile.mjs)
  if (!hook && (m = text.match(/^(?:天邪龙王\s*)?(\d+)%(?:的)?概率将本回合受到的伤害转化为自身体力$/))) {
    return {
      family: 'round-damage-convert',
      assumptions: [ROUND_DAMAGE_ASSUMPTION, TURN_END_CHANCE_ASSUMPTION, CONVERT_DAMAGE_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'turnEnd',
        if: [{op: 'roundDamageTaken', value: 0, compare: 'gt'}],
        then: [{op: 'heal', ofRoundDamage: 100, chance: Number(m[1])}],
      }],
    };
  }

  // 116: 若本回合自身造成的攻击伤害为0，则本战斗阶段结束时吸取对手最大体力的1/3
  if (!hook && (m = text.match(/^若本回合自身造成的攻击伤害为0[，,]则本战斗阶段结束时吸取对手最大体力的1\/(\d+)$/))) {
    return {
      family: 'zero-attack-drain',
      assumptions: [ZERO_ATK_DAMAGE_ASSUMPTION, DRAIN_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'turnEnd',
        if: [{op: 'roundAttackDealt', value: 0, compare: 'eq'}],
        then: [{op: 'drain', fraction: Number(m[1])}],
      }],
    };
  }

  // 125: 每回合若自身的属性技能失效，则自身受到的伤害不会超过270
  if (!hook && (m = text.match(/^每回合若自身的属性技能失效[，,]则自身受到的伤害不会超过(\d+)$/))) {
    const max = Number(m[1]);
    return {
      family: 'status-fail-damage-cap',
      assumptions: [STATUS_FAIL_CAP_ASSUMPTION],
      engine: true,
      rules: [
        {hook: 'modifyIncoming', if: [{op: 'statusSkillFailedRound'}], then: [{op: 'damageCap', max}]},
        {hook: 'modifyDamage', if: [{op: 'statusSkillFailedRound'}], then: [{op: 'damageCap', max}]},
      ],
    };
  }

  // 128 long form under `登场时：` header (matches short form rules identically)
  if (hook === 'onEntry' && (m = text.match(/^(\d)回合内受到致命伤害(?:都)?保留1点(?:HP|体力)$/))) {
    return {
      family: 'survive-lethal-hit',
      assumptions: [WINDOW_CONVENTION, SURVIVE_ASSUMPTION],
      engine: true,
      rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]), actions: [{hook: 'surviveLethal', op: 'surviveLethal', keep: 1}]}],
    };
  }
  if (hook === 'onEntry' && (m = text.match(/^(\d)回合内免疫异常状态$/))) {
    return {
      family: 'status-immunity',
      assumptions: [WINDOW_CONVENTION],
      engine: true,
      rules: [{hook: 'onEntry', duration: 'nTurns', n: Number(m[1]), actions: [{op: 'immuneStatus'}]}],
    };
  }

  // 129: 每次使用攻击技能都有100%概率使对手在战斗阶段结束时减少1/5最大HP
  if (!hook && (m = text.match(/^每次使用攻击技能(?:都有)?(\d+)%概率使对手在战斗阶段结束时减少1\/(\d+)最大(?:HP|体力)$/))) {
    if (Number(m[1]) !== 100) return null;
    return {
      family: 'attack-turn-end-hp-cut',
      assumptions: [ATTACK_QUEUE_END_ASSUMPTION, FOE_HP_ASSUMPTION],
      engine: true,
      rules: [
        {hook: 'afterAttack', op: 'queueFoeCut', key: 'foeMaxCut'},
        {hook: 'turnEnd', op: 'flushFoeCuts', key: 'foeMaxCut', fraction: Number(m[2]), of: 'max', channel: 'fixed'},
      ],
    };
  }

  // 145: 自身体力高于1/2时每次使用攻击技能附加100点固定伤害；体力低于1/2时自身恢复能力翻倍
  if (!hook && (m = text.match(/^自身体力高于1\/(\d+)时[，,]?每次使用攻击技能附加(\d+)点固定伤害$/))) {
    return {
      family: 'hp-conditional-fixed-damage',
      assumptions: [SELF_HP_ABOVE_ATK_FIXED_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'afterAttack',
        if: [{op: 'hpBelow', fraction: Number(m[1]), compare: 'gt'}],
        then: [{op: 'dealDamage', fixed: Number(m[2]), channel: 'fixed', target: 'foe'}],
      }],
    };
  }
  // Note: compile.mjs clause() strips leading `体力低于1/2时` into an unhooked `hpBelow` wrapper.
  if (!hook && /^自身恢复能力翻倍$/.test(text)) {
    return {
      family: 'low-hp-heal-double',
      assumptions: [HEAL_DOUBLE_PASSIVE_ASSUMPTION],
      engine: true,
      rules: [{op: 'healMul', pct: 100}],
    };
  }

  // 151: 若对手先出手则立即减少1/3HP（boss无效）；若自己先出手则造成的伤害提升20%
  if (!hook && (m = text.match(/^若对手先出手则立即减少1\/(\d+)(?:HP|体力)$/))) {
    return {
      family: 'turn-order-penalty',
      assumptions: [TURN_ORDER_PENALTY_ASSUMPTION, FOE_HP_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'turnOrder',
        if: [{op: 'movedFirst', value: false}],
        then: [{op: 'dealDamage', target: 'foe', fractionOfMax: Number(m[1]), channel: 'fixed'}],
      }],
    };
  }
  if (!hook && (m = text.match(/^若自己先出手则造成的伤害提升(\d+)%$/))) {
    return {
      family: 'first-move-outgoing-boost',
      assumptions: [],
      engine: true,
      rules: [{
        hook: 'modifyOutgoing',
        if: [{op: 'movedFirst', value: true}],
        then: [{op: 'mulOutgoing', pct: Number(m[1])}],
      }],
    };
  }

  // 170: 对手无法强化自己（中途参战直接消除对手能力提升效果）
  if (!hook && /^对手无法强化自己(?:（中途参战直接消除对手能力提升效果）)?$/.test(text)) {
    return {
      family: 'block-foe-stat-up',
      assumptions: [BLOCK_FOE_STAT_UP_ASSUMPTION],
      engine: true,
      rules: [
        {op: 'blockFoeStatUp'},
        {hook: 'onEntry', op: 'clearEffect', target: 'foe', what: 'statUp'},
      ],
    };
  }

  // 309: 无视任何伤害限制效果；对方若使用属性技能则自身恢复1/2最大HP
  if (!hook && /^无视任何伤害限制效果$/.test(text)) {
    return {
      family: 'ignore-damage-limit',
      assumptions: [IGNORE_DAMAGE_LIMIT_ASSUMPTION],
      engine: true,
      rules: [{op: 'ignoreDamageCap'}],
    };
  }
  if (!hook && (m = text.match(/^对方若使用属性技能则自身恢复1\/(\d+)最大(?:HP|体力)$/))) {
    return {
      family: 'foe-status-move-heal',
      assumptions: [FOE_STATUS_TIMING_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'beforeFoeSkill',
        if: [{op: 'statusMove'}],
        then: [{op: 'heal', fraction: Number(m[1])}],
      }],
    };
  }

  // 335: 若对手处于烧伤状态,则无法进行能力提升并且每回合吸取对手1/4最大体力
  if (!hook && (m = text.match(/^若对手处于烧伤状态[，,]则无法进行能力提升并且每回合吸取对手1\/(\d+)最大体力$/))) {
    return {
      family: 'burn-block-up-drain',
      assumptions: [BLOCK_FOE_STAT_UP_ASSUMPTION, TURN_END_ASSUMPTION, DRAIN_ASSUMPTION],
      engine: true,
      rules: [
        {if: [{op: 'hasStatus', who: 'foe', id: BURN_ID, present: true}], then: [{op: 'blockFoeStatUp'}]},
        {hook: 'turnEnd', if: [{op: 'hasStatus', who: 'foe', id: BURN_ID, present: true}], then: [{op: 'drain', fraction: Number(m[1])}]},
      ],
    };
  }

  // 337: 首次上场,对手当回合技能失效并翻转对手能力提升状态
  if (!hook && /^首次上场[，,]对手当回合技能失效并翻转对手能力提升状态$/.test(text)) {
    return {
      family: 'entry-disable-reverse-up',
      assumptions: [SKILL_DISABLE_ASSUMPTION, FIRST_ROUND_DISABLE_ASSUMPTION, REVERSE_UP_ASSUMPTION],
      engine: true,
      rules: [
        {hook: 'beforeFoeSkill', if: [{op: 'turnsOnFieldIs', n: 1, firstEntry: true}], then: [{op: 'negateFoeSkill', scope: 'all'}]},
        {hook: 'onEntry', op: 'reverseFoeStatUp'},
      ],
    };
  }

  // 349: 若对对手造成伤害超过250,则2回合内免疫并反弹异常状态（当回合生效）
  if (!hook && (m = text.match(/^若对对手造成伤害超过(\d+)[，,]则(\d+)回合内免疫并反弹异常状态（当回合生效）$/))) {
    return {
      family: 'dealt-status-reflect-window',
      assumptions: [DEALT_REFLECT_WINDOW_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'afterAttackDamage',
        if: [{op: 'dealtDamage', value: Number(m[1]), compare: 'gt'}],
        then: [{effectId: 191, args: [Number(m[2])]}],
      }],
    };
  }

  // 360: 出场时所有攻击技能都有30%概率令对手害怕,自身每战斗一回合概率增加5%
  if ((!hook || hook === 'onEntry') && (m = text.match(new RegExp(`^(?:出场时)?所有攻击技能都有(\\d+)%概率令对手${STATUS_INF}[，,]自身每战斗一回合概率增加(\\d+)%$`)))) {
    return {
      family: 'entry-fear-ramp',
      assumptions: [FEAR_RAMP_ASSUMPTION, PROBABILITY_ASSUMPTION],
      engine: true,
      rules: [
        {hook: 'onEntry', op: 'counterAdd', key: 'fearChance', by: Number(m[1]), cap: 100},
        {hook: 'turnEnd', op: 'counterAdd', key: 'fearChance', by: Number(m[3]), cap: 100},
        {hook: 'afterAttack', op: 'counterInflict', key: 'fearChance', status: m[2]},
      ],
    };
  }

  // 373: 所有对于速度能力的强化同时应用于体力（刻印,学习力）; 回合开始时...
  if (!hook && /^所有对于速度能力的强化同时应用于体力（刻印[，,]学习力）$/.test(text)) {
    return {
      family: 'speed-build-to-hp',
      assumptions: [SPEED_BUILD_HP_ASSUMPTION],
      engine: true,
      rules: [{op: 'speedBuildToHp'}],
    };
  }
  if (hook === 'turnStart' && /^若自身体力高于对手则免疫受到的异常状态$/.test(text)) {
    return {
      family: 'hp-compare-status-immunity',
      assumptions: [],
      engine: true,
      rules: [{
        hook: 'turnStart',
        if: [{op: 'hpCompare', compare: 'gt'}],
        then: [{hook: 'turnStart', duration: 'thisTurn', actions: [{op: 'immuneStatus'}]}],
      }],
    };
  }
  if (hook === 'turnStart' && (m = text.match(/^若自身体力低于对手则减少(\d+)%受到的攻击伤害（包括固定伤害）$/))) {
    const pct = Number(m[1]);
    return {
      family: 'hp-compare-damage-reduction',
      assumptions: [TURN_START_INCOMING_ASSUMPTION],
      engine: true,
      rules: [{
        hook: 'turnStart',
        if: [{op: 'hpCompare', compare: 'lt'}],
        then: [{
          hook: 'turnStart',
          duration: 'thisTurn',
          actions: [
            {hook: 'modifyIncoming', op: 'mulIncoming', pct: -pct},
            {hook: 'modifyDamage', op: 'mulIncoming', pct: -pct},
          ],
        }],
      }],
    };
  }

  return null;
}
