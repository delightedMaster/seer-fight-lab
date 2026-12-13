// Issue #38: Wing of Rebirth (神耀能量 372/574) and verified classic/date/rebirth soul rules.
import {registerSoulCompiler} from './compiler-registry.mjs';

export const GLORY_INITIAL_ASSUMPTION = '“神耀能量”开局初始为 0 层，依赖技能效果叠加（5 技能及特定回合效果消耗或清零）；第 6 层“赛尔对战中击败对手后清零且下回合先制+3”按主动出招击败对手时触发（1v1 中对手体力归零随即分出胜负），非赛尔对战按维持 6 层满 4 个回合结束后清零并在下一回合先制+3。';
export const GLORY_REVIVE_ASSUMPTION = '“自身被击败后随机复活出战背包内已被击败的1只精灵”在 1v1 单挑中没有出战背包队友可复活，单挑中忽略该复活队友条款。';
export const DATE_BURST_ASSUMPTION = '“每当中秋节和每个月的22日，它将爆发出惊人的力量！”按用户确认（日期类魂印默认当作可触发）并结合 4399 实测数值处理：常驻攻击+50、特攻+50、速度+50。';
export const NINE_TAIL_REBIRTH_ASSUMPTION = '“九尾重生”按用户确认及 4399 资料按单挑二命处理：被击败时 100% 重生一次并恢复全部体力（不额外清除能力等级）。';

const stripBossNote = line => line
  .replace(/[（(]boss有效[）)]/gi, '')
  .replace(/[，,]boss有效(?=[）)])/gi, '')
  .replace(/[；;]+$/g, '')
  .trim();

const GLORY_HEADERS = new Set([
  '[辅助效果]:',
  '被击败效果：',
  '[神耀能量]:',
  '重生之翼依照神耀能量层数获得累计的效果:',
  '6层：',
]);

/**
 * Parses 重生之翼's whole soul description (372 / 574), accepting both `effectIcon.tips` (`|` separated)
 * and `petEffectIcon.Desc` (`\n` separated) to the exact same canonical rule list.
 */
export function compileGlorySoul(text) {
  if (!text.includes('神耀能量')) return null;
  const rawLines = text
    .split(/[\r\n|]+/)
    .map(stripBossNote)
    .filter(line => line && !GLORY_HEADERS.has(line));

  let revived = false;
  let cap = null;
  let dmgRedPer = null;
  let hasTier2 = false;
  let healFraction = null;
  let hasTier4 = false;
  let tier5Prio = null;
  let tier6DmgPct = null;
  let resetCfg = null;

  for (const line of rawLines) {
    let m;
    if (/^(?:自身)?被击败后[，,]?(?:有?\d+%(?:概率)?)?(?:随机)?复活出战(?:背包|阵容)[内中]的?(?:1只阵亡且专属特性中没有此效果的|已被击败的1只)精灵[，,]?(?:[（(]?无法复活重生之翼[）)]?)?$/.test(line)) {
      revived = true;
      continue;
    }
    if ((m = line.match(/^(?:自身可以(?:储存|拥有)最多|神耀能量[（(]上限)(\d+)层(?:神耀能量.*|[，,]下场保留[）)]：)$/))) {
      cap = Number(m[1]);
      continue;
    }
    if ((m = line.match(/^1层[:：](?:(?:额外)?减少自身受到伤害的(\d+)%[，,]每增加1层额外获得(\d+)%的减伤|每有1层神耀能量自身受到的攻击伤害额外减少(\d+)%)$/))) {
      if (m[3] != null) {
        dmgRedPer = Number(m[3]);
      } else {
        if (m[1] !== m[2]) return null;
        dmgRedPer = Number(m[1]);
      }
      continue;
    }
    if (/^2层[:：]免疫(?:所有异常状态[、，,]免疫所有能力下降状态|受到的异常状态与能力下降状态)$/.test(line)) {
      hasTier2 = true;
      continue;
    }
    if ((m = line.match(/^3层[:：]自身(?:出手(?:起则|后[，,]当次在场)|使用技能之后)每回合结束后恢复自身最大体力的1\/(\d+)$/))) {
      healFraction = Number(m[1]);
      continue;
    }
    if (/^4层[:：]免疫并反弹自身受到的固定伤害$/.test(line)) {
      hasTier4 = true;
      continue;
    }
    if ((m = line.match(/^5层[:：](?:所有)?攻击技能先制(?:额外)?\+(\d+)$/))) {
      tier5Prio = Number(m[1]);
      continue;
    }
    if ((m = line.match(/^(?:6层[:：])?(?:自身所有攻击技能|自身造成的攻击|造成的攻击)伤害提升(\d+)%且第五技能威力提升不再消耗(?:自身)?神耀能量(?:[，,](.+))?$/))) {
      tier6DmgPct = Number(m[1]);
      if (m[2]) {
        const rm = m[2].match(/^(?:赛尔|非PVE)对战中击败对手后自身神耀能量(?:层数归0|清零)且下回合(?:技能)?先制(?:额外)?\+(\d+)[，,](?:非赛尔|PVE)对战中?(\d+)回合后自身神耀能量(?:层数归0|清零)且下回合(?:技能)?先制(?:额外)?\+(\d+)$/);
        if (!rm) return null;
        resetCfg = {pvpPrio: Number(rm[1]), pveTurns: Number(rm[2]), pvePrio: Number(rm[3])};
      }
      continue;
    }
    if ((m = line.match(/^(?:赛尔|非PVE)对战中击败对手后自身神耀能量(?:层数归0|清零)且下回合(?:技能)?先制(?:额外)?\+(\d+)[，,](?:非赛尔|PVE)对战中?(\d+)回合后自身神耀能量(?:层数归0|清零)且下回合(?:技能)?先制(?:额外)?\+(\d+)$/))) {
      resetCfg = {pvpPrio: Number(m[1]), pveTurns: Number(m[2]), pvePrio: Number(m[3])};
      continue;
    }
    return null;
  }

  if (!revived || cap == null || dmgRedPer == null || !hasTier2 || healFraction == null || !hasTier4 || tier5Prio == null) {
    return null;
  }
  const hasTier6 = tier6DmgPct != null && resetCfg != null;
  if ((cap >= 6) !== hasTier6) return null;

  const rules = [
    {op: 'glorySoul', cap, noConsumeFifthAtMax: hasTier6},
    {hook: 'modifyIncoming', op: 'counterMul', key: 'glory', per: dmgRedPer, dir: 'in'},
    {if: [{op: 'counterAtLeast', key: 'glory', n: 2}], then: [{op: 'immuneStatus'}, {op: 'immuneStatus', kind: 'statDown'}]},
    {hook: 'afterSkill', op: 'flagSet', key: 'gloryActed'},
    {hook: 'turnEnd', if: [{op: 'flag', key: 'gloryActed'}, {op: 'counterAtLeast', key: 'glory', n: 3}], then: [
      {hook: 'turnEnd', op: 'heal', fraction: healFraction},
    ]},
    {hook: 'modifyDamage', if: [{op: 'damageChannel', value: 'fixed'}, {op: 'counterAtLeast', key: 'glory', n: 4}], then: [
      {hook: 'modifyDamage', op: 'immuneReflectDamage'},
    ]},
    {hook: 'priority', if: [{op: 'attackMove'}, {op: 'counterAtLeast', key: 'glory', n: 5}], then: [
      {hook: 'priority', op: 'addPriority', n: tier5Prio},
    ]},
  ];

  if (hasTier6) {
    rules.push(
      {hook: 'modifyOutgoing', if: [{op: 'attackMove'}, {op: 'counterAtLeast', key: 'glory', n: 6}], then: [
        {hook: 'modifyOutgoing', op: 'mulOutgoing', pct: tier6DmgPct},
      ]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}, {op: 'counterAtLeast', key: 'glory', n: 6}, {op: 'foeHpBelowFlat', n: 1}], then: [
        {hook: 'afterSkill', op: 'gloryReset'},
        {hook: 'afterSkill', duration: 'nextTurn', refresh: true, actions: [{hook: 'priority', op: 'addPriority', n: resetCfg.pvpPrio}]},
      ]},
      {hook: 'turnEnd', if: [{op: 'anyOf', of: [{op: 'affectedBoss', value: 1}, {op: 'affectedBoss', value: 2}]}], then: [
        {hook: 'turnEnd', op: 'glorySixTick', turns: resetCfg.pveTurns},
        {hook: 'turnEnd', if: [{op: 'previousTriggered'}], then: [
          {hook: 'turnEnd', duration: 'nextTurn', refresh: true, actions: [{hook: 'priority', op: 'addPriority', n: resetCfg.pvePrio}]},
        ]},
      ]},
    );
  }

  return {
    supported: true,
    rules,
    families: ['no-single-battle-effect', 'glory-energy'],
    assumptions: [GLORY_REVIVE_ASSUMPTION, GLORY_INITIAL_ASSUMPTION],
  };
}

/** Handles verified #38 single clauses without disturbing earlier grammars. */
export function classicSoulAtom(text, hook) {
  let m;
  if (!hook && /^每当中秋节和每个月的22日[，,]它将爆发出惊人的力量[！!]?$/.test(text)) {
    return {
      family: 'date-burst-stat-bonus',
      engine: true,
      assumptions: [DATE_BURST_ASSUMPTION],
      rules: [{op: 'permanentStat', bonus: {atk: 50, spAtk: 50, spd: 50}}],
    };
  }
  if (!hook && (m = text.match(/^(\d+)%重生一次[，,]恢复全部体力$/))) {
    return {
      family: 'rebirth-on-ko',
      engine: true,
      assumptions: [NINE_TAIL_REBIRTH_ASSUMPTION],
      rules: [{hook: 'onKo', duration: 'nTimes', n: 1, actions: [{op: 'rebirth', chancePercent: Number(m[1])}]}],
    };
  }
  return null;
}

registerSoulCompiler('glory', compileGlorySoul, {priority: 10});
