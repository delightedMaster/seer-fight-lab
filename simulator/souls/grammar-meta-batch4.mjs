// Meta Top 30 Batch 4 (4A & 4B) full-build soul compilers:
import {registerSoulCompiler} from './compiler-registry.mjs';
// 4A: 帝录天锋 (2090), 帝皇铠甲 (2125), 魂帝·天循道 (1620), 魔灵王·斯摩亚蒂 (847) (#3425 奥斯卡 -> simulator/spirits/3425-oscar.mjs)
// 4B: 天启帝君 (849), 星光·艾欧丽娅 (2097), 星辰万象·天启星魂 (1879), 镇世神岳·玄武 (2144), 湮灭之主·咤克斯 (1973)

function compileEmperorArmor2125(text) {
  if (!text.includes('金之肃革') || !text.includes('木之伸曲')) return null;
  return {
    supported: true,
    families: ['meta-emperor-armor-2125'],
    assumptions: ['帝皇铠甲（2125）：背包内按 4 项条件附加五行印记（金之肃革留5PP、木之伸曲阻≤50%异常、水之掩藏取消场下指向在场、火土之烈岩50%穿透减伤与唯一最高抗性100%）；登场附加全 4 印记，若此前场上已有印记则按新增数执行断回合/消强/解控并追控或补偿回血/封技。'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'emperorArmorEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'emperorArmorTurnStart'}]},
    ],
  };
}

function compileHundi1620(text) {
  if (!text.includes('100%的百分比伤害且100%令对手疲惫')) return null;
  return {
    supported: true,
    families: ['meta-hundi-1620'],
    assumptions: ['魂帝·天循道（1620）：回合初对手异常则当回合命中吸 1/3 体力；受攻伤>300消回合+100%粉伤反弹+疲惫，<300则下回合先+1且增伤100%；联动咽咎尸骸（2526）开局/登场召唤、致死伤害全能力+50及6异常消耗秒杀。'],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiPrio'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'hundiOutgoing'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiAfterAttack'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiAfterSkill'}]},
      {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hundiAfterHit'}]},
    ],
  };
}

function compileTianqi849(text) {
  if (!text.includes('帝君之罚') || !text.includes('帝君之御')) return null;
  return {
    supported: true,
    families: ['meta-tianqi-849'],
    assumptions: ['天启帝君（849）：登场对敌方场下 1/3（后续 1/9）真伤并回己方场下 1/3 血；免疫固伤/粉伤/异常；阵亡增减伤 ±10%/只；对方每只场下存活攻后回 1/10 血并附等量粉伤；阵亡 30% 斩杀敌方场下 1 只。'],
    rules: [
      {hook: 'onDeploy', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tianqiEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tianqiTurnStart'}]},
      {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tianqiDamageBlock'}]},
      {hook: 'modifyOutgoing', op: 'tianqiOutgoing'},
      {hook: 'modifyIncoming', op: 'tianqiIncoming'},
      {hook: 'afterSkill', op: 'tianqiAfterAttack'},
      {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tianqiOnKo'}]},
    ],
  };
}

function compileAiou2097(text) {
  if (!text.includes('骑士决斗') || !text.includes('失去170点速度')) return null;
  return {
    supported: true,
    families: ['meta-aiou-2097'],
    assumptions: ['星光·艾欧丽娅（2097）：登场双方无决斗类状态则挂骑士决斗（进场解异、强制下次技能转第五、无第五禁动；阵亡/主动下场转骑士决斗·落败，己方危机感+1、封击败/被击败类效果、最后1只失效、自身仅持续4回合）；高血回合初全属性+1且回4PP，低血先+1且无视对手强化；最后存活受致死牺牲170速度留1血。'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'aiouEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'aiouTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'aiouPrio'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'aiouOutgoing'}]},
      {hook: 'surviveLethal', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'aiouSurviveLethal'}]},
    ],
  };
}

function compileXuanwu2144(text) {
  if (!text.includes('自身双防值的15%提升至速度外的能力值') || !text.includes('八方真武帝')) return null;
  return {
    supported: true,
    families: ['meta-xuanwu-2144'],
    assumptions: ['镇世神岳·玄武（2144）：开局双防 15% 累加至速度外全能力；在包内双方主动下场视作驱逐且己方系别不可被剥离；无强化回合初免下 1 次异常且当回合免秒杀；对手执行<100%异常获气吞山河（±20%/层，满5层永久八方真武帝）；双方先手削最低PP首位（为0回满PP+2回合八方真武帝），双方后手回双防25%并附粉伤（免粉改石化+2回合八方真武帝）。'],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'xuanwuOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuIncoming'}]},
      {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuDamageBlock'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xuanwuAfterSkill'}]},
    ],
  };
}

export function compileMetaBatch4Soul(text) {
  return compileEmperorArmor2125(text)
    || compileHundi1620(text)
    || compileTianqi849(text)
    || compileAiou2097(text)
    || compileXuanwu2144(text);
}

registerSoulCompiler('meta-batch4', compileMetaBatch4Soul, {priority: 50});
