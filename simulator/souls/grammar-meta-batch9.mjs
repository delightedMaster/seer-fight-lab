// Meta Batch 9 soul compiler (Sparring pool +6):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 灵巢之主·索杰德尔 (4599 / effectIcon:1805), 混沌魔君索伦森 (3414 / effectIcon:728),
// 芳馨·茉蕊儿觉醒 (3613 / effectIcon:1825), 赤胆游龙·赵云 (4421 / effectIcon:1638),
// 狂沙之主·萨特进阶 (4354 / effectIcon:2079), 圣谕邪魇 (4554 / effectIcon:1764).

function compileSuojie4599(text) {
  if (!text.includes('命起') || !text.includes('魂落')) return null;
  return {
    supported: true,
    families: ['meta-suojie-4599'],
    assumptions: [
      '灵巢之主·索杰德尔（1805）：开战获2层命起与2层魂落；出战2回合免疫己方上只下场异常（≥4种改为全免控）；敌用威力≤40×命起攻技消1层命起令其睡眠，未触发则免疫此次攻击；己用威力≤40×魂落攻技消1层魂落令其睡眠，未触发则附敌1/3最大体力粉伤；未击败时命起≥魂落回1/4体、魂落≥命起全技回1PP、相等则己方获1次免控；击败时将敌异常与弱化转移给下只对手',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'suojieBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'suojieOnEntry'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'suojiePriority'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'suojieAfterAttack'}]},
      {hook: 'unbeatenEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'suojieUnbeatenEnd'}]},
    ],
  };
}

function compileSoren3414(text) {
  if (!text.includes('消除对手能力提升状态') || !text.includes('高于自身的能力等级')) return null;
  return {
    supported: true,
    families: ['meta-soren-3414'],
    assumptions: [
      '混沌魔君索伦森（728）：登场消强，成功则以回合类效果封敌2回合强化并令敌下次属性技无效（boss无效）；每回合初至战阶末将敌高于自身的能力等级同步至自身（boss无效）；回合初未强化则50%免疫敌下次攻伤，未触发则当回合受攻-50%（boss有效）；战阶末处于强化则回1/3最大体力并附等量粉伤，上限为当前已损体力（boss有效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sorenOnEntry'}]},
      {hook: 'turnStart', op: 'sorenTurnStart'},
      {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sorenSyncStages'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sorenSyncStages'}]},
      {hook: 'afterFoeAction', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sorenSyncStages'}]},
      {hook: 'modifyIncoming', op: 'sorenModifyIncoming'},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sorenSyncStages'}]},
      {hook: 'battlePhaseEnd', op: 'sorenBattlePhaseEnd'},
    ],
  };
}

function compileMoruier3613(text) {
  if (!text.includes('灵茉之芯') || !text.includes('芳馨之祝')) return null;
  return {
    supported: true,
    families: ['meta-moruier-3613'],
    assumptions: [
      '芳馨·茉蕊儿觉醒（1825）：回合初按对手行动分流——选攻技则敌随机1技PP归零且当回合攻伤不超自身1/3最大体力；选属性技则当回合免控免弱；未选技则获1点灵茉之芯；自身被击败后使下只精灵获得芳馨之祝',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'moruierTurnStart'}]},
    ],
  };
}

function compileZhaoyun4421(text) {
  if (!text.includes('龙胆') || !(text.includes('攻击技能的附加效果失效') || text.includes('攻击技能的命中效果失效'))) return null;
  return {
    supported: true,
    families: ['meta-zhaoyun-4421'],
    assumptions: [
      '赤胆游龙·赵云（1638）：每次登场首回合免控并令对手攻击技能附加效果失效；回合初处于强化/弱化/异常则当回合全技先制+2；技能命中降敌3项能力-1并获等量强化，未触发则战阶末获当前弱化2倍强化，随后依强化得1枚龙胆、依弱化每项附30真伤且下回合降敌改为6项、依异常吸敌1/4最大体力',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhaoyunOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhaoyunTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhaoyunPriority'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhaoyunBattlePhaseEnd'}]},
    ],
  };
}

function compileSate4354(text) {
  if (!text.includes('黯穹之尘') || !text.includes('克制系数')) return null;
  return {
    supported: true,
    families: ['meta-sate-4354'],
    assumptions: [
      '狂沙之主·萨特进阶（2079）：登场获黯穹之尘，对手用技后若下次同类型则获1次免控、不同则战阶末获黯穹之尘；回合初体力>1/2则受技伤上限1/2（若克制系数>敌第五对己系数则改为1/4且限伤时回1/2体）；体力<1/2则全技先制+2（若自身对敌系数>己第五对己系数则解异常）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sateOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sateTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'satePriority'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'sateBattlePhaseEnd'}]},
    ],
  };
}

function compileXieyan4554(text) {
  if (!text.includes('圣谕形态') || !text.includes('邪魇形态')) return null;
  return {
    supported: true,
    families: ['meta-xieyan-4554'],
    assumptions: [
      '圣谕邪魇（1764）：开战进入圣谕形态；每次登场或切换形态时下次攻击先制+1、必中且无视攻击免疫；登场后己选技回合攻击命中附1层同形态圣诰/邪诲，敌未选技回合免疫消强/消回合/吸强并成功时附1层反形态圣诰/邪诲',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xieyanBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xieyanOnEntry'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xieyanPriority'}]},
      {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xieyanBeforeSkill'}]},
    ],
  };
}

export function compileMetaBatch9Soul(text) {
  return (
    compileSuojie4599(text)
    ?? compileSoren3414(text)
    ?? compileMoruier3613(text)
    ?? compileZhaoyun4421(text)
    ?? compileSate4354(text)
    ?? compileXieyan4554(text)
  );
}

registerSoulCompiler('meta-batch9', compileMetaBatch9Soul, {priority: 90});
