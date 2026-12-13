// Meta Batch 7 soul compiler:
import {registerSoulCompiler} from './compiler-registry.mjs';
// 萨瑞卡 (3637 / 928, 1474), 怒涛·沧岚 (3740 / 1014, 1932), 乌拉诺斯 (4126 / 1357),
// 龙琰 (4712 / 1914), 上古魔尊·库贝萨 (3741 / 1016), 黄月英 (4971 / 2172).

function compileSaruika(text) {
  const m = text.match(/自身受到的攻击伤害大于(\d+)则恢复自身全部体力[，,;；\s]*自身受到的攻击伤害小于\1则(?:附加|反弹给对手造成)伤害50%的(?:百分比伤害|固定伤害)/);
  if (!m || !text.includes('防御+1')) return null;
  const threshold = Number(m[1]);
  return {
    supported: true,
    families: ['meta-saruika'],
    assumptions: [`萨瑞卡（${threshold}）：回合开始双防/速度各+1且对手各-1；按时点一览 §5.1 第 8 步 GUARD_DETECT（衰弱/坚硬后、强袭/魂印/套装/693 等增伤前基础红伤，可被穿挡伤/水王四泪跳过）判定阈值：存活受攻基础红伤>${threshold}全回复，<${threshold}附加伤害50%的百分比伤害（恰好等于${threshold}两支均不触发）`],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'saruikaTurnStart'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'saruikaDetect', threshold}]},
      {hook: 'onDamaged', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'saruikaOnHit', threshold}]},
    ],
  };
}

function compileCanglan1932(text) {
  if (!text.includes('永恒之水') || !text.includes('蚀砚之泪')) return null;
  return {
    supported: true,
    families: ['meta-canglan-1932'],
    assumptions: ['怒涛·沧岚（1932）：登场+400护盾且持盾期间限制粉伤不超护盾值；持盾全技先制+1且攻击得永恒之水(+25%/层，8层离场保留)；失盾全技0PP且攻后加蚀砚之泪(3禁用盾，4不可免疫/转化)；战阶末未受攻回25%+等量粉伤，受攻+1次免攻；双方各>=1则2回合禁消反弱化'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932Entry'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932Priority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932ModifyOutgoing'}]},
      {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932BeforeSkill'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932AfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1932BattleEnd'}]},
    ],
  };
}

function compileCanglan1014(text) {
  if (!text.includes('登场时获得400点护盾') || !text.includes('本次在场造成的攻击伤害提升25%')) return null;
  return {
    supported: true,
    families: ['meta-canglan-1014'],
    assumptions: ['沧岚（1014）：登场+400护盾；持盾全技先制+1；每次攻技+25%攻击伤害(上限100%)；战阶末未受攻回250体力并造成等量固伤，受攻则下1次免疫攻击伤害'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1014Entry'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1014Priority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1014ModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1014AfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'canglan1014BattleEnd'}]},
    ],
  };
}

function compileUranus1357(text) {
  if (!text.includes('神王血契') || !(text.includes('神王血盾') || text.includes('神王血咒'))) return null;
  return {
    supported: true,
    families: ['meta-uranus-1357'],
    assumptions: ['乌拉诺斯（1357）：回合初对手麻痹则攻技附加1/3百分比伤害，战阶末未麻痹下回合全技先制+1；主动下场传神王血契(首回合免控，3回合攻技先制+2且附70%面板速度百分比伤害/属性消随机1技能PP并回70%面板速度体力)；主动上场自身获神王血盾(首回合受攻随机减伤25%-50%)；死亡退场下只同时获得血契与血盾'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'uranusEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'uranusTurnStart'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'uranusAfterAttack'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'uranusBattleEnd'}]},
      {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'uranusKoSwitch'}]},
    ],
  };
}

function compileLongyan1914(text) {
  if (!text.includes('虐龙古咒') || !text.includes('冥龙之契')) return null;
  return {
    supported: true,
    families: ['meta-longyan-1914'],
    assumptions: ['龙琰（1914）：登场重置虐龙古咒(奇数次属性技对敌造成250龙系伤害并清回合，偶数次造成250邪灵系伤害并消强)；回合初体力未高于上回合初(非首回合)则本回合免控且回合末回1/3体力；战始若队中有龙焉(4373)则龙焉全属性面板+70且攻击无视护盾'],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'longyanBattleStart'}]},
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'longyanEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'longyanTurnStart'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'longyanTurnEnd'}]},
    ],
  };
}

function compileKubesa1016(text) {
  if (!(text.includes('残留1点体力') || text.includes('保留1点体力')) || !text.includes('200-400')) return null;
  return {
    supported: true,
    families: ['meta-kubesa-1016'],
    assumptions: ['上古魔尊·库贝萨（1016）：未带荒予咒缚(29246)按回合开始时判定异常死残1血解异常(boss无效)、高血+50%攻伤且附20%-40%已损百分比伤害(boss有效)、低血-50%受攻且战阶末回200-400体力(boss有效)；携带29246时移除“回合开始时”限制改为上述条件实时判定，并将符文锁链升级为3回合单次触发符文咒印'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kubesaEntry'}]},
      {hook: 'turnStart', op: 'kubesaTurnStart'},
      {hook: 'surviveLethal', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'kubesaSurviveLethal'}]},
      {hook: 'modifyOutgoing', op: 'kubesaModifyOutgoing'},
      {hook: 'modifyIncoming', op: 'kubesaModifyIncoming'},
      {hook: 'afterSkill', op: 'kubesaAfterSkill'},
      {hook: 'battlePhaseEnd', op: 'kubesaBattleEnd'},
    ],
  };
}

function compileHuangyueying2172(text) {
  if (!text.includes('洞天机') || !text.includes('循天机')) return null;
  return {
    supported: true,
    families: ['meta-huangyueying-2172'],
    assumptions: ['黄月英（2172）：登场若上回合己方攻伤被免疫则2回合封敌攻击技，否则消敌强化/护盾/护罩/异常并按项得洞天机+1回合封敌属性技；己方负先制或弱化受攻-50%；敌方正先制或强化战阶末回1/3体力；存活于队则敌登场按攻击技系别数得天机(上限7)；战阶前动态记录循天机最新异常并在黄月英在场期间令双方免疫直到下场；非同系免当回合攻伤、非本系害怕；洞天机穿透敌最低PP攻技，变天机令己最高PP攻技响应天机'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yueyingEntry'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yueyingModifyIncoming'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'yueyingBattleEnd'}]},
    ],
  };
}

export function compileMetaBatch7Soul(text) {
  return compileSaruika(text)
    ?? compileCanglan1932(text)
    ?? compileCanglan1014(text)
    ?? compileUranus1357(text)
    ?? compileLongyan1914(text)
    ?? compileKubesa1016(text)
    ?? compileHuangyueying2172(text);
}

registerSoulCompiler('meta-batch7', compileMetaBatch7Soul, {priority: 70});
