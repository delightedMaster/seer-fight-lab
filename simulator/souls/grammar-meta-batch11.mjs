// Meta Batch 11 soul compiler (Sparring +7):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 百罗鬼帝 (4444 / effectIcon:2085), 环·源觉醒/进阶 (4258 / effectIcon:2139),
// 克雷弗德 (4644 / effectIcon:1845), 天堂极龙兽 (4921 / effectIcon:2117),
// 始皇帝·嬴政 (4468 / effectIcon:1678), 原始黑洞·尤纳斯 (4717 / effectIcon:1919),
// 逆魂·佩特菲德觉醒/进阶 (4163 / effectIcon:1690).

function compileBailuo4444(text) {
  if (!((text.includes('鬼祰·魑') && text.includes('鬼祰·魉')) || (text.includes('转化为4回合诅咒') && text.includes('鬼祰')))) return null;
  return {
    supported: true,
    families: ['meta-bailuo-4444'],
    assumptions: [
      '百罗鬼帝（2085）：鬼祰·魑/魉相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'bailuoOnEntry'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'bailuoModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'bailuoAfterSkill'}]},
      {hook: 'onDamaged', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'bailuoOnDamaged'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'bailuoTurnEnd'}]},
    ],
  };
}

function compileHuanyuan4258(text) {
  if (!text.includes('5架执行者') || !text.includes('源式崩坏')) return null;
  return {
    supported: true,
    families: ['meta-huanyuan-4258'],
    assumptions: [
      '环·源觉醒/进阶（2139）：5架执行者与源式崩坏相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'huanyuanBattleStart'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'huanyuanTurnStart'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'huanyuanAfterSkill'}]},
      {hook: 'onDamaged', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'huanyuanOnDamaged'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'huanyuanTurnEnd'}]},
    ],
  };
}

function compileKeleifude4644(text) {
  if (!text.includes('德莱赫默') || !text.includes('核威强袭')) return null;
  return {
    supported: true,
    families: ['meta-keleifude-4644'],
    assumptions: [
      '克雷弗德（1845）：德莱赫默与核威强袭相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudeOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudeTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudePriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudeModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudeModifyIncoming'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keleifudeTurnEnd'}]},
    ],
  };
}

function compileTiantang4921(text) {
  if (!text.includes('消耗20%的体力上限') || !text.includes('异常状态抗性的1号位')) return null;
  return {
    supported: true,
    families: ['meta-tiantang-4921'],
    assumptions: [
      '天堂极龙兽（2117）：消耗20%体力上限与异常状态抗性1号位相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tiantangBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tiantangOnEntry'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'tiantangBattlePhaseEnd'}]},
    ],
  };
}

function compileYingzheng4468(text) {
  if (!text.includes('永昌玺') || !text.includes('免疫臣服')) return null;
  return {
    supported: true,
    families: ['meta-yingzheng-4468'],
    assumptions: [
      '始皇帝·嬴政（1678）：永昌玺与免疫臣服相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yingzhengOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yingzhengTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yingzhengModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yingzhengAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yingzhengBattlePhaseEnd'}]},
    ],
  };
}

function compileYounasi4717(text) {
  if (!text.includes('免疫对手的攻击技能') || !text.includes('提升1%的体力上限') || !text.includes('减少自身10%的体力上限')) return null;
  return {
    supported: true,
    families: ['meta-younasi-4717'],
    assumptions: [
      '原始黑洞·尤纳斯（1919）：免疫对手攻击技能与体力上限增减相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'younasiTurnStart'}]},
    ],
  };
}

function compilePeite4163(text) {
  if (!text.includes('防御、特防+1') || !text.includes('等同于自身护盾值70%') || !text.includes('70%令对手石化')) return null;
  return {
    supported: true,
    families: ['meta-peite-4163'],
    assumptions: [
      '逆魂·佩特菲德觉醒/进阶（1690）：防御特防+1、护盾值70%与石化相关魂印（boss无效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'peiteOnEntry'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'peiteAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'peiteBattlePhaseEnd'}]},
    ],
  };
}

export function compileMetaBatch11Soul(text) {
  return (
    compileBailuo4444(text)
    ?? compileHuanyuan4258(text)
    ?? compileKeleifude4644(text)
    ?? compileTiantang4921(text)
    ?? compileYingzheng4468(text)
    ?? compileYounasi4717(text)
    ?? compilePeite4163(text)
  );
}

registerSoulCompiler('meta-batch11', compileMetaBatch11Soul, {priority: 110});
