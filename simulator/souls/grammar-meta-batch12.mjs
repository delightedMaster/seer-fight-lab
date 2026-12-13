// Meta Batch 12 soul compiler (Sparring +8):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 对神兵器肯扎特 (4749 / effectIcon:1953), 瀚宇星皇 (3291 / effectIcon:622),
// 闪光皮神 (4732 / effectIcon:1930), 极度冰凌·阿克希亚 (4942 / effectIcon:2141),
// 空元行者 (4586 / effectIcon:1791), 格劳恩斯觉醒 (3407 / effectIcon:2093),
// 希拓 (4622 / effectIcon:1829), 琉梦 (4761 / effectIcon:1972).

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
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kenzhateTurnEnd'}]},
    ],
  };
}

function compileXinghuang3291(text) {
  if (!text.includes('星皇之怒') || !text.includes('星皇之赐') || !text.includes('星皇之佑')) return null;
  return {
    supported: true,
    families: ['meta-xinghuang-3291'],
    assumptions: [
      '瀚宇星皇（622）：免弱化（boss有效）、PVP免固伤/百分比伤害且固粉抗视为100%；技能无效且敌体力>0时50%触发星皇之怒额外行动；背包内己方拥有星皇之赐、首发拥有星皇之佑（boss有效）',
    ],
    rules: [
      {hook: 'onBattleStart', op: 'xinghuangBattleStart'},
      {hook: 'priority', op: 'xinghuangPriority'},
      {hook: 'modifyOutgoing', op: 'xinghuangModifyOutgoing'},
      {hook: 'modifyIncoming', op: 'xinghuangModifyIncoming'},
    ],
  };
}

function compilePishen4732(text) {
  if (!text.includes('7片神羽') || !text.includes('皮皮、比波、波克尔')) return null;
  return {
    supported: true,
    families: ['meta-pishen-4732'],
    assumptions: [
      '闪光皮神（1930）：己方每有1只其他存活精灵受攻-5%/攻伤+5%/吸伤5%（皮皮/比波/波克尔为10%/11%/12%，boss有效）；开战获7片神羽，每片回合末回50体，队友回合末体力<1/2且低于自身耗1片对齐体力，失尽神羽后攻技命中令敌睡眠（boss无效）',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'pishenBattleStart'}]},
      {hook: 'modifyOutgoing', op: 'pishenModifyOutgoing'},
      {hook: 'modifyIncoming', op: 'pishenModifyIncoming'},
      {hook: 'afterSkill', op: 'pishenAfterSkill'},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'pishenTurnEnd'}]},
    ],
  };
}

function compileAke4942(text) {
  if (!text.includes('霜域血装') || !text.includes('3回合冰呪')) return null;
  return {
    supported: true,
    families: ['meta-ake-4942'],
    assumptions: [
      '极度冰凌·阿克希亚（2141）：场下提供霜域血装支援，场上受攻伤与固伤-50%；回合初敌强化则己获3回合冰呪且当回合视敌强化为弱化，否则当回合攻伤+50%且无视自身弱化；被击败消回合令敌冰封，敌无回合则死切为下只队友附3回合冰呪（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'akeTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'akeModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'akeModifyIncoming'}]},
      {hook: 'onDefeated', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'akeOnDefeated'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'akeTurnEnd'}]},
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
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiTurnEnd'}]},
      {hook: 'onSwitchOut', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaonsiOnSwitchOut'}]},
    ],
  };
}

function compileXituo4622(text) {
  if (!text.includes('命运庇护') || !text.includes('战意') || !text.includes('烧伤')) return null;
  return {
    supported: true,
    families: ['meta-xituo-4622'],
    assumptions: [
      '希拓（1829）：回合初100%令敌烧伤；敌烧伤时无法回血且回合末附战意×10真伤；回合末获2层+场下火系衍生数战意（每层固粉减伤4%/攻伤+5%，限20层下场保留），满10层获命运庇护（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xituoTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xituoModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xituoModifyIncoming'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'xituoTurnEnd'}]},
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
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'liumengTurnEnd'}]},
    ],
  };
}

export function compileMetaBatch12Soul(text) {
  return (
    compileKenzhate4749(text)
    ?? compileXinghuang3291(text)
    ?? compilePishen4732(text)
    ?? compileAke4942(text)
    ?? compileKongyuan4586(text)
    ?? compileGelaonsi3407(text)
    ?? compileXituo4622(text)
    ?? compileLiumeng4761(text)
  );
}

registerSoulCompiler('meta-batch12', compileMetaBatch12Soul, {priority: 120});
