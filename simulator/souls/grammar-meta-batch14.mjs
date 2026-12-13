// Meta Batch 14 soul compiler (Sparring +5):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 4510 卫岳 (effectIcon:1723), 4840 霞冠·星礼 (effectIcon:2033),
// 4853 梅赫维特 (effectIcon:2038), 4355 终末大天使 (effectIcon:1579),
// 4648 星光·鲁斯王 (effectIcon:1848).

function compileWeiyue4510(text) {
  if (!text.includes('拥君之盾') || !text.includes('绝缘之罩') || !text.includes('防御、特防值等于攻击、特攻值中较低的一项')) return null;
  return {
    supported: true,
    families: ['meta-weiyue-4510'],
    assumptions: [
      '卫岳（1723）：双防等于双攻较低项、在场敌减疗50%、首回合响应开拥君之盾/绝缘之罩、破盾标记常驻、阵亡双解放（boss无效）',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueOnEntry'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueModifyOutgoing'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueTurnEnd'}]},
      {hook: 'onDefeated', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'weiyueOnDefeated'}]},
    ],
  };
}

function compileXingli4840(text) {
  if (!text.includes('技能PP值不高于1时') || !text.includes('不处于全能力提升状态则令自身全属性+1')) return null;
  return {
    supported: true,
    families: ['meta-xingli-4840'],
    assumptions: [
      '霞冠·星礼（2033）：常驻15%增伤/减伤/战阶回血（任一技能PP<=1翻倍并免控），回合初非全强+1且回PP/全强防消且攻击断回合吸强（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xingliTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xingliModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xingliModifyIncoming'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xingliBattlePhaseEnd'}]},
    ],
  };
}

function compileMhwt4853(text) {
  if (!text.includes('破黯穿穹') || !text.includes('朝曦') || !text.includes('唱词')) return null;
  return {
    supported: true,
    families: ['meta-mhwt-4853'],
    assumptions: [
      '梅赫维特（2038）：永沐背包挂曝、朝曦中切用1号位技能获词与遇曝满血满PP免弹控、眷颂补词、炽耀减伤与4词破黯穿穹、余晖接力免弹控（boss无效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mhwtOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mhwtTurnStart'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mhwtModifyIncoming'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mhwtBattlePhaseEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mhwtTurnEnd'}]},
    ],
  };
}

function compileArchangel4355(text) {
  if (!text.includes('诫罚之刻') || !text.includes('宽恕之刻')) return null;
  return {
    supported: true,
    families: ['meta-archangel-4355'],
    assumptions: [
      '终末大天使（1579）：无强100%闪避且触发诫罚之刻（敌攻提前触发）、低半血先制+2且触发宽恕之刻（敌攻命中提前触发）（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'archangelTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'archangelPriority'}]},
      {hook: 'defendHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'archangelDefendHit'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'archangelBattlePhaseEnd'}]},
    ],
  };
}

function compileLusiwang4648(text) {
  if (!text.includes('星海之浸') || !text.includes('自身所有技能必定打出致命一击')) return null;
  return {
    supported: true,
    families: ['meta-lusiwang-4648'],
    assumptions: [
      '星光·鲁斯王（1848）：全技能必爆、天敌登场/攻击后附3回合星海之浸、100级限1次致死满血满PP双100%盾罩复活（boss有效）',
    ],
    rules: [
      {op: 'mustCrit', chancePercent: 100},
      {hook: 'onBattleStart', op: 'lusiwangOnEntry'},
      {hook: 'onEntry', op: 'lusiwangOnEntry'},
    ],
  };
}

export function compileMetaBatch14Soul(text) {
  return (
    compileWeiyue4510(text)
    ?? compileXingli4840(text)
    ?? compileMhwt4853(text)
    ?? compileArchangel4355(text)
    ?? compileLusiwang4648(text)
  );
}

registerSoulCompiler('meta-batch14', compileMetaBatch14Soul, {priority: 140});
