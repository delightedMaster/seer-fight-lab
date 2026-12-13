// Meta BP Batch 3 full-build soul compilers (4186, 4800, 3516, 4950, 4000, 4946).
import {registerSoulCompiler} from './compiler-registry.mjs';

export const QIAO_2028_ASSUMPTION = '镇世·乔特鲁德（2028 觉醒）：战斗开始金祖之龍与玄源之㡣入队（登场护盾按存活+龙系计数，攻伤按阵亡+龙系×10%）；有/无异常回合分别触发回合末回 20% 血或受击 20% 粉伤并吸全技能 1 PP（归零封攻）；金祖牺牲保 20% 血并减非真伤 20%，玄源牺牲斩杀残血并增 20% 血上限。';
export const WUJI_2009_ASSUMPTION = '无极圣武（2009）：获得英雄之耀（叠加双攻差至防速，登场挂武诛）；登场附 1 回合砥砺（失败挂 3 回合威怯 -60% 非真伤）；攻击无视强化、护盾与免疫，重复命中引爆武诛（每回合 +20% 增伤 + 护盾增伤，破免挂 3 回合威怯）。';
export const LAI_1985_ASSUMPTION = '混沌地王莱茵哈特（1985 觉醒）：回合开始有强化获 400 护盾，无强化回合末吸 1/3 血并获盾；护盾击破附 1/3 粉伤并下次受攻-50%；消强获封邪之嶂+400 护盾；受高额固粉伤按护盾回血；护盾为 400 倍数种留魂之蛊（每回合汲取 40×只数）。';
export const DIHUANG_2149_ASSUMPTION = '帝皇之戎（2149）：战斗开始时首发精灵主位帝皇之钺（+100攻、攻击先制+1、增伤50%；副位御登场解异常+2回合免控+2先制），非首发主位帝皇之御（+100速、受攻反100%真伤；副位钺累计 300 伤回合末随机控）；副位非空免疫致命一击伤害、无视护盾并挂「讨」（场下精灵以讨持有者为目标时获连诛；连诛场下受 1/8 真伤、在场无法回血）；己方瀚宇星皇的星皇之佑只指定自身且不减回合、星皇之赐翻倍。';
export const WEIERSHI_2098_ASSUMPTION = '薇尔诗（2098）：按队伍相邻/隔位/首位/末位存活或阵亡状态动态激活受击回血溢出真伤/免弱、登场双免1次异常/免异常、损血增伤/免粉伤、受击全技能+1PP/免固伤。';
export const LEIYI_2146_ASSUMPTION = '万霆神律·雷伊（2146）：全「雷」冠名时场下对方每次执行概率低于自身体力%的异常附加己方得 1 点辰律（当回合末消对手回合与强化并麻痹），在场攻击按体力%概率麻痹，未触发吸取 70% 体力（免疫粉伤改汲取）；回合开始对手有强化每项附 70 固伤，无强化攻击先制+1且对手减伤不超过 30%，并将辰律以“ㄣ”形转化为自身雷辰；战阶末血量 <1/3 限 1 次满血消回合消盾并点亮 4 颗“ㄣ”形雷辰；4 颗雷辰“ㄣ”形回合末进入 3 回合觉醒（免控免弱、先制+1、无视对手先制、必暴、必中且命中效果强制生效、伤转血、免PP），非“ㄣ”形回满并重置。';

function compileQiao2028(text) {
  if (!text.includes('金祖之龍') || !text.includes('玄源之㡣')) return null;
  const rules = [
    {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028BattleStart'}]},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028Entry'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028Outgoing'}]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028Incoming'}]},
    {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028Incoming'}]},
    {hook: 'surviveLethal', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028SurviveLethal'}]},
    {hook: 'beforeFoeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028BeforeFoeSkill'}]},
    {hook: 'unbeatenEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiao2028TurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-qiao-2028'], assumptions: [QIAO_2028_ASSUMPTION]};
}

function compileWuji2009(text) {
  if (!text.includes('英雄之耀') || !text.includes('武诛')) return null;
  const rules = [
    {op: 'wujiIgnorePassive'},
    {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wujiBattleStart'}]},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wujiEntry'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wujiOutgoing'}]},
    {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wujiAfterAttack'}]},
  ];
  return {supported: true, rules, families: ['meta-wuji-2009'], assumptions: [WUJI_2009_ASSUMPTION]};
}

function compileLai1985(text) {
  if (!text.includes('封邪之嶂') || !text.includes('留魂之蛊')) return null;
  const rules = [
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'laiyinhateTurnStart'}]},
    {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'laiyinhateAfterHit'}]},
    {hook: 'afterDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'laiyinhateAfterDamage'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'laiyinhateTurnEnd'}]},
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'laiyinhateOnKo'}]},
  ];
  return {supported: true, rules, families: ['meta-lai-1985'], assumptions: [LAI_1985_ASSUMPTION]};
}

function compileDihuang2149(text) {
  if (!text.includes('帝皇之钺') || !text.includes('帝皇之御')) return null;
  const rules = [
    {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangBattleStart'}]},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangEntry'}]},
    // 副位没有空缺时免疫受到的致命一击伤害
    {if: [{op: 'affectedBoss', value: 0}], then: [{op: 'immuneFoeCrit'}]},
    {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangPrio'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangOutgoing'}]},
    {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterAttack'}]},
    {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterSkill'}]},
    {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterHit'}]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-dihuang-2149'], assumptions: [DIHUANG_2149_ASSUMPTION]};
}

function compileWeiershi2098(text) {
  if (!text.includes('黄金万象') || !text.includes('自身相邻的精灵存活时')) return null;
  const rules = [
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiershiEntry'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiershiOutgoing'}]},
    {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiershiDamageBlock'}]},
    {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiershiAfterHit'}]},
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiershiOnKo'}]},
  ];
  return {supported: true, rules, families: ['meta-weiershi-2098'], assumptions: [WEIERSHI_2098_ASSUMPTION]};
}

function compileLeiyi2146(text) {
  if (!text.includes('点亮的雷辰') || !text.includes('辰律')) return null;
  const rules = [
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiTurnStart'}]},
    {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiPrio'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiOutgoing'}]},
    {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiAfterAttack'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiBattlePhaseEnd'}]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leiyiTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-leiyi-2146'], assumptions: [LEIYI_2146_ASSUMPTION]};
}

export function compileMetaBatch3Soul(text) {
  return compileQiao2028(text)
    || compileWuji2009(text)
    || compileLai1985(text)
    || compileDihuang2149(text)
    || compileWeiershi2098(text)
    || compileLeiyi2146(text);
}

registerSoulCompiler('meta-batch3', compileMetaBatch3Soul, {priority: 40});
