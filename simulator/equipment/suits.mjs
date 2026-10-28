/**
 * Suits (套装). Flat panel bonuses plus battle rules compiled into traits.
 * 漫游者-AH is NOT in this table; it is a goggles item.
 *
 * 皇御神临战甲 — change the constants below to retune the agreed interpretations.
 * The verbatim handbook line is `description`. Assumptions are listed for the UI and the PR.
 */
import {validateTraits} from '../traits/index.mjs';

/** Fixed retaliation when the connecting hit is strictly below this. */
export const HUANGYU_RETALIATION = 300;
/** Outgoing attack-damage percent added by the "next hit" charge. 40 → ×1.4. */
export const HUANGYU_BOOST_PCT = 40;
/** Opening-round heal is max HP / this (4 → 1/4). */
export const HUANGYU_OPENING_HEAL_FRACTION = 4;
/** Quiet-round follow-up, percent of the holder's own max HP. */
export const HUANGYU_QUIET_PERCENT = 15;
/** 1v1: the first round on the field is battle round 1. */
export const HUANGYU_FIRST_ROUND = 1;

const STRUCK = 'struck';

export const HUANGYU_ASSUMPTIONS = [
  '「受到攻击」只算伤害类攻击技能命中且实际扣了体力。未命中、属性技能、中毒烧伤等跳伤、反伤、固定或百分比附加伤害都不算。',
  '和 300 比较的是各段攻击在全部乘区之后、护盾与攻击免疫结算之后、按剩余体力截断之前的伤害之和（交给 hurt 的那个数）。正好 300 走 40% 分支。',
  '低于 300：受击者还活着时，立刻对对手造成 300 点固定伤害，走现有粉伤（吃护罩，不吃防御、属性和攻击乘区）。受击者被这一下打死则不反击，也不挂 40%。',
  '不低于 300：下一次进入伤害公式的伤害类攻击（物攻/特攻且威力 > 0）伤害 ×1.4，乘在暴击之前。用掉即消失，可再次挂上，不叠加。未命中、属性技能、吃药不消耗。',
  '登场首回合在 1v1 里就是第 1 回合。该回合受过攻击且回合结束时还活着，额外恢复最大体力的 1/4（先算 1/4，再按剩余空血封顶，向下取整）。',
  '回合结束时若本回合没受攻击，则下回合攻击技能命中结算后附加自身最大体力 15% 的百分比伤害（粉伤）。该回合没用上攻击技能就失效；若下回合又没受攻击，会重新预约再下一回合。模拟器始终是赛尔对战，因此这段始终启用。',
];

function huangyuRules() {
  return [
    {hook: 'afterDamage', op: 'markRound', key: STRUCK},
    {
      hook: 'afterDamage',
      if: [{op: 'strikeDamage', compare: 'lt', value: HUANGYU_RETALIATION}],
      then: [{op: 'dealDamage', fixed: HUANGYU_RETALIATION, channel: 'fixed', target: 'foe'}],
    },
    {
      hook: 'afterDamage',
      if: [{op: 'strikeDamage', compare: 'gte', value: HUANGYU_RETALIATION}],
      then: [{
        hook: 'afterDamage',
        duration: {kind: 'nTimes', n: 1, rearm: true},
        actions: [{
          hook: 'modifyOutgoing',
          if: [{op: 'damagingAttack'}],
          then: [{op: 'mulOutgoing', pct: HUANGYU_BOOST_PCT}],
        }],
      }],
    },
    {
      hook: 'turnEnd',
      if: [
        {op: 'roundIs', n: HUANGYU_FIRST_ROUND},
        {op: 'marked', key: STRUCK, present: true},
      ],
      then: [{op: 'heal', fraction: HUANGYU_OPENING_HEAL_FRACTION}],
    },
    {
      hook: 'turnEnd',
      if: [{op: 'marked', key: STRUCK, present: false}],
      then: [{
        hook: 'turnEnd',
        duration: {kind: 'nextTurn', refresh: true},
        actions: [{
          hook: 'afterAttack',
          op: 'dealDamage',
          percentMax: HUANGYU_QUIET_PERCENT,
          of: 'self',
          channel: 'percent',
          target: 'foe',
        }],
      }],
    },
  ];
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const huangyuCompiled = huangyuRules();
validateTraits(huangyuCompiled);

export const SUITS = {
  huangyu_shenlin: {
    id: 'huangyu_shenlin',
    name: '皇御神临战甲',
    pieces: ['皇御头盔', '皇御机甲', '皇御腰带', '皇御战靴'],
    bonus: {hp: 105, def: 55, spDef: 55, spd: 55},
    description: '己方背包内精灵双防+55，速度+55，体力+105；己方在场精灵受到攻击时，若受到的攻击伤害低于300则附加给对手300点固定伤害，若受到的攻击伤害不低于300则己方下1次造成的攻击伤害提升40%(切换则延续至下只精灵)，若登场首回合受到攻击则当回合结束时额外恢复自身最大体力的1/4；回合结束时，若己方在场精灵当回合未受到攻击，则下回合使用攻击技能后附加自身最大体力15%的百分比伤害(仅限赛尔与赛尔间对战)',
    assumptions: HUANGYU_ASSUMPTIONS,
    rules: freeze(huangyuCompiled),
    source: '手册截图：皇御神临战甲（四件套）',
  },
};

export function suitById(id) {
  if (id == null || id === '') return null;
  const row = SUITS[id];
  if (!row) throw Error(`未知套装 ${id}`);
  return row;
}

export function listSuits() {
  return Object.values(SUITS);
}
