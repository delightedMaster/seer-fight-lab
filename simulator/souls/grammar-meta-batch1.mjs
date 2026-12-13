// Meta Top 20 Batch 1A full-build soul compilers (圣甲·盖亚 410, 艾夏拉 959, 伽玛星魂 1959, 柯尔霍德 2150).
import {registerSoulCompiler} from './compiler-registry.mjs';

export const GAIA_410_ASSUMPTION = '圣甲·盖亚（410）：仅战斗阶段内受致死伤害死亡时（100 级）立即附加等同当回合所受技能伤害（含致死一击、未截断溢出）的真实伤害，然后若对手体力为 0 则自身恢复 1 点体力（原文仅在死亡分支内，存活击杀不回血）；使用技能后每回合结束恢复 1/3。';
export const AISHALA_959_ASSUMPTION = '艾夏拉（959）：常之惩在自身阵亡时结算，消除对手回合类效果与能力提升并令其睡眠（1v1 中对手存活即分出胜负，6v6 下衔接队友登场）。';
export const GAMMA_1959_ASSUMPTION = '伽玛星魂（1959）：登场抵挡首次致命一击并免疫能力下降至触发，触发后解异常并进入 3 回合超频（先制+1、行动前满 PP、致死留 1 血并解超频外异常，结束转 1~2 回合瘫痪）。';
export const KORHODE_2150_ASSUMPTION = '柯尔霍德（2150 觉醒）：受伤减伤与造伤回血均按当前体力比例计算（上限 50%），累计每满 500 获 1 面弥沦之镜（上限 4 面）；没夜之月回合开始按剩余回合数附加魇昧并禁止对柯尔霍德附加非限制类异常。';
export const INKALOS_879_ASSUMPTION = '战之狂热·英卡洛斯（879）：出场进入战之狂热形态（受击克制上限 2 倍、固伤/百分比/暴击伤害抗性减免额外 +15%、免疫异常）；受击低于/高于 280 分别触发随机强化+清 PP 或弱化+下回合减伤 50%；死亡时得到 1 次圣战祝福（每场 1 次：恢复 1/2 最大体力复活、造成等量百分比伤害并消强消回合）。';
export const LINGSHEN_638_ASSUMPTION = '圣光灵神（638）：攻击结束附加自身上次受击伤害一半的固伤；首次死亡复活并消强消回合（成功免疫下 1 次异常）且 2 回合技能威力翻倍；携带神途之熠复活时解异常并转化为神灵系（双方无法主动切换精灵、固伤/粉伤转真伤、技能不受 PP 限制且不耗 PP、回合开始层数减半）。';
export const QIAOLIENIDE_2005_ASSUMPTION = '乔列尼德（2005 觉醒）：1v1 默认己方存活 1 只、阵亡 0 只（6v6 读 teamAlive/teamDead）；登场六档：每活 1 只 100 护盾、每活 2 只 1 次必暴+消回合、每活 3 只 1 次抵挡致命一击并消除自身回合类效果、每死 1 只攻击伤害 +10%、每死 2 只 1 次被攻击当回合非真伤减半、每死 3 只荒古之慑 +1 层；每满足 2 项 1 次进入衍化类异常（冰封/焚烬/诅咒/感染/空定）后立即结束之（正常转化）；按所选技能类型与上次同/不同触发先制+1/回血+粉伤及逆命之威/荒古之慑。';

function compileGaia410(text) {
  if (!text.includes('自身于战斗阶段内') || !text.includes('恢复1点体力') || !text.includes('最大体力的1/3')) return null;
  const rules = [
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}, {op: 'minLevel', level: 100}], then: [
      {op: 'gaiaDeathReflect'},
    ]},
    {hook: 'afterSkill', op: 'flagSet', key: 'gaiaActed'},
    {hook: 'turnEnd', if: [{op: 'flag', key: 'gaiaActed'}], then: [
      {hook: 'turnEnd', op: 'heal', fraction: 3},
    ]},
  ];
  return {supported: true, rules, families: ['meta-gaia-410'], assumptions: [GAIA_410_ASSUMPTION]};
}

function compileAishala959(text) {
  if (!text.includes('常之罚') || !text.includes('常之劫') || !text.includes('常之惩')) return null;
  const rules = [
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'movedFirst', value: true}], then: [
      {op: 'mulOutgoing', pct: 50},
    ]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}, {op: 'movedFirst', value: false}], then: [
      {op: 'mulIncoming', pct: -50, additive: true},
    ]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}, {op: 'hasStatus', who: 'foe', kind: 'statUp'}], then: [
      {op: 'clearEffect', target: 'foe', what: 'statUp'},
      {if: [{op: 'previousTriggered'}], then: [{op: 'inflict', target: 'foe', status: '睡眠', chance: 100}]},
    ], else: [
      {if: [{op: 'affectedBoss', value: 0}], then: [
        {duration: 'thisTurn', actions: [{hook: 'priority', op: 'addPriority', n: 1}]},
      ]},
    ]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [
      {op: 'aishalaDeathPunish'},
    ]},
  ];
  return {supported: true, rules, families: ['meta-aishala-959'], assumptions: [AISHALA_959_ASSUMPTION]};
}

function compileGamma1959(text) {
  if (!text.includes('3回合超频') || !text.includes('70%的真实伤害')) return null;
  const rules = [
    {op: 'gammaCritGuardPassive'},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gammaArmEntry'}]},
    {hook: 'surviveLethal', if: [{op: 'affectedBoss', value: 0}, {op: 'hasOverclock'}], then: [{op: 'gammaOverclockEndure'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [
      {op: 'gammaSwitchLockTrigger'},
      {if: [{op: 'hpCompare', rel: 'lt'}], then: [
        {duration: 'thisTurn', actions: [
          {hook: 'priority', if: [{op: 'attackMove'}], then: [{op: 'addPriority', n: 1}]},
          {hook: 'beforeSkill', if: [{op: 'attackMove'}], then: [{op: 'gammaHpDiffTrue', pct: 70}]},
        ]},
      ]},
      {if: [{op: 'hpCompare', rel: 'gt'}], then: [
        {duration: 'thisTurn', actions: [
          {hook: 'afterAttackAttempt', if: [{op: 'attackMove'}], then: [
            {op: 'inflict', target: 'foe', status: '害怕', chance: 100},
            {if: [{op: 'untriggered'}], then: [{op: 'clearEffect', target: 'foe', what: 'turnEffect'}]},
          ]},
        ]},
      ]},
    ]},
  ];
  return {supported: true, rules, families: ['meta-gamma-1959'], assumptions: [GAMMA_1959_ASSUMPTION]};
}

function compileKorhode2150(text) {
  if (!text.includes('弥沦之镜') || !text.includes('没夜之月')) return null;
  const rules = [
    {op: 'korhodeMirrorPassive'},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'korhodeIncomingReduce'}]},
    {hook: 'afterAttackDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'korhodeOutgoingHeal'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [
      {if: [{op: 'hpBelow', fraction: 2, rel: 'lt'}], then: [
        {duration: 'thisTurn', actions: [
          {hook: 'priority', op: 'addPriority', n: 1},
          {hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100},
        ]},
      ]},
      {if: [{op: 'hpBelow', fraction: 2, rel: 'gt'}], then: [
        {op: 'markRound', key: 'korhodeHigh'},
      ]},
    ]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'korhodeTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-korhode-2150'], assumptions: [KORHODE_2150_ASSUMPTION]};
}

function compileInkalos879(text) {
  if (!text.includes('战之狂热形态') || !text.includes('圣战祝福')) return null;
  const rules = [
    {op: 'inkalosTypeCapPassive'},
    {if: [{op: 'affectedBoss', value: 0}], then: [{op: 'immuneStatus'}]},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'inkalosFrenzyEntry', pct: 15}]},
    {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'inkalosHitCounter'}]},
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'inkalosHolyBlessing'}]},
  ];
  return {supported: true, rules, families: ['meta-inkalos-879'], assumptions: [INKALOS_879_ASSUMPTION]};
}

function compileLingshen638(text) {
  if (!text.includes('上次受到攻击伤害一半') || !text.includes('2回合内所有技能威力翻倍')) return null;
  const rules = [
    {hook: 'afterAttack', op: 'lingshenHalfLastHit'},
    {hook: 'onKo', op: 'lingshenRebirth'},
    {hook: 'modifyOutgoing', op: 'lingshenPowerBoost'},
  ];
  return {supported: true, rules, families: ['meta-lingshen-638'], assumptions: [LINGSHEN_638_ASSUMPTION]};
}

function compileQiaolienide2005(text) {
  if (!text.includes('逆命之威') || !text.includes('荒古之慑')) return null;
  const rules = [
    {op: 'qiaolienideNimingPassive'},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideEntry'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideTurnStart'}]},
    {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienidePrio'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideOutgoing'}]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideIncoming'}]},
    {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideModifyDamage'}]},
    {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideBeforeSkill'}]},
    {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideAfterSelfSkill'}]},
    {hook: 'afterFoeAction', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'qiaolienideAfterFoeAction'}]},
  ];
  return {supported: true, rules, families: ['meta-qiaolienide-2005'], assumptions: [QIAOLIENIDE_2005_ASSUMPTION]};
}

export function compileMetaBatch1Soul(text) {
  return compileGaia410(text)
    || compileAishala959(text)
    || compileGamma1959(text)
    || compileKorhode2150(text)
    || compileInkalos879(text)
    || compileLingshen638(text)
    || compileQiaolienide2005(text);
}

registerSoulCompiler('meta-batch1', compileMetaBatch1Soul, {priority: 20});
