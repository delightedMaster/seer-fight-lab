// Meta Batch 12 soul compiler:
import {registerSoulCompiler} from './compiler-registry.mjs';
// 对神兵器肯扎特 (4749 / effectIcon:1953), 空元行者 (4586 / effectIcon:1791),
// 格劳恩斯觉醒 (3407 / effectIcon:2093), 琉梦 (4761 / effectIcon:1972).
// (#3291 瀚宇星皇 -> simulator/spirits/3291-xinghuang.mjs; #4622 希拓 -> simulator/spirits/4622-xituo.mjs;
//  #4732 闪光皮神 -> simulator/spirits/4732-pishen.mjs; #4942 极度冰凌·阿克希亚 -> simulator/spirits/4942-akexiya.mjs)

function compileKenzhate4749(text) {
  if (!text.includes('额外除以对手对自身的克制倍数') || !text.includes('防御、速度等级-1')) return null;
  return {
    supported: true,
    families: ['meta-kenzhate-4749'],
    assumptions: [
      '对神兵器肯扎特（1953）：克制对手战阶末吸全技1PP并回1/3体；对手微弱自身时攻击伤害额外除以对手对己克制倍数；回合初互克/互微弱当回合免控免弱；对手用技降其防速-1，成功下回合全技先+1增伤100%，未触发当回合闪避且战阶末消回合成功解异常（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kenzhateTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kenzhatePriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kenzhateModifyOutgoing'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kenzhateBattlePhaseEnd'}]},
    ],
  };
}

function compileKongyuan4586(text) {
  if (!text.includes('空元之铭') || !text.includes('空元之诗') || !text.includes('空妄诗章')) return null;
  return {
    supported: true,
    families: ['meta-kongyuan-4586'],
    assumptions: [
      '空元行者（1791）：空元之铭按1~5号位赋仐/叵/乂/卌/卪铭文；空元之诗抹除空妄诗章触发额外行动；空元之录转化双方场下阵亡精灵为诗章并汲取10%体力上限；空元之渎首次致死清诗章解异常保1血免控并解除诗章消耗限制，每回合末扣200体力上限（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanPriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanModifyIncoming'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanAfterSkill'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kongyuanTurnEnd'}]},
    ],
  };
}

function compileGelaonsi3407(text) {
  if (!text.includes('九劫之痕') || !text.includes('百炼之炎')) return null;
  return {
    supported: true,
    families: ['meta-gelaonsi-3407'],
    assumptions: [
      '格劳恩斯觉醒（2093）：体力高于敌则回合初攻技先+1且用后令己雷解3回合（成功得1层九劫之痕，未触发令敌焚烬3回合）；体力低于敌则战阶末令敌麻痹3回合（成功令敌烧伤3回合，未触发得1层百炼之炎）；回合末任一方异常回1/3体，非雷解高体封敌下2次属技先-2且禁控，敌非烧伤低体己下2次攻技先+2且用后焚烬（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiPriority'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiBattlePhaseEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiTurnEnd'}]},
      {hook: 'onSwitchOut', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiOnSwitchOut'}]},
    ],
  };
}

function compileLiumeng4761(text) {
  if (!text.includes('希望之花') || !text.includes('危机感+1')) return null;
  return {
    supported: true,
    families: ['meta-liumeng-4761'],
    assumptions: [
      '琉梦（1972）：开战种下希望之花并按敌方含秒杀特性数提升危机感；登场1回合免弹异常，战阶末未免疫则回1/3体；回合初敌为天敌当回合受攻-50%，己为天敌全技回1PP且先+1；希望之花满100转为希望（boss无效）',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengPriority'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengModifyIncoming'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengBattlePhaseEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengTurnEnd'}]},
    ],
  };
}

export function compileMetaBatch12Soul(text) {
  return (
    compileKenzhate4749(text)
    ?? compileKongyuan4586(text)
    ?? compileGelaonsi3407(text)
    ?? compileLiumeng4761(text)
  );
}

registerSoulCompiler('meta-batch12', compileMetaBatch12Soul, {priority: 120});
