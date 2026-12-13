// Meta Top 30 Batch 4 (4A & 4B) full-build soul compilers:
import {registerSoulCompiler} from './compiler-registry.mjs';
// 4A: 帝录天锋 (2090), 帝皇铠甲 (2125), 魂帝·天循道 (1620), 圣灵守护奥斯卡 (1030), 魔灵王·斯摩亚蒂 (847)
// 4B: 天启帝君 (849), 星光·艾欧丽娅 (2097), 星辰万象·天启星魂 (1879), 镇世神岳·玄武 (2144), 湮灭之主·咤克斯 (1973)

function compileDilu2090(text) {
  if (!text.includes('根据本场战斗自身的出战次数') || !text.includes('2回合内自身受到的技能伤害不超过自身最大体力的25%')) return null;
  return {
    supported: true,
    families: ['meta-dilu-2090'],
    assumptions: ['帝录天锋（2090）：按出场次数依次叠加 1~6 阶 2 回合登场增益（含第 6 阶固/粉伤 +30%，触发满 6 次锁登场、回合初未降弱可突破）；高血回合初降攻速（未触发重触登场+解异），低血先+1威力翻倍与0伤反吸；攻伤>300吸1/3，否则回合末特攻速度+1。'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluPrio'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'diluPower'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluIncoming'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluAfterAttack'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'diluTurnEnd'}]},
    ],
  };
}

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

function compileOscarSoul(text) {
  const healPart = text.includes('每次攻击造成伤害的50%恢复自身体力') || text.includes('造成的攻击伤害50%额外恢复至自身体力');
  const blockPart = text.includes('100%令对手的属性技能失效') || text.includes('100%令对手的属性技能无效');
  if (!healPart || !blockPart) return null;
  const is740 = text.includes('攻击伤害提升50%');
  const is1030 = text.includes('攻击伤害提升100%');
  if (!is740 && !is1030) return null;
  const ampPct = is740 ? 50 : 100;
  const soulId = is740 ? 740 : 1030;
  return {
    supported: true,
    families: [is740 ? 'meta-oscar-740' : 'meta-oscar-1030'],
    assumptions: [
      is740
        ? '圣灵守护奥斯卡（740）：攻伤 50% 回血（<300 则下回合增伤 50% 且吸血翻倍）；50% 封对手属性技（未触发则下回合必封，携带圣元遗光阵时恒定 100%）。'
        : '圣灵守护奥斯卡（1030）：攻伤 50% 回血（<300 则下回合增伤 100% 且吸血翻倍）；50% 封对手属性技（未触发则下次必封，携带圣元遗光阵时恒定 100%）。',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'oscarTurnStart', soulId, nextRoundOnly: is740}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'oscarOutgoing', ampPct}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'oscarAfterAttack'}]},
    ],
  };
}

function compileMoling847(text) {
  if (!text.includes('首次出战登场时，自身无效对手下次攻击技能') || !text.includes('以回合类效果的形式使自身当回合回合类效果无法被消除')) return null;
  return {
    supported: true,
    families: ['meta-moling-847'],
    assumptions: ['魔灵王·斯摩亚蒂（847）：首次登场挡下 1 次攻击+消回合（成功害怕）；高血回合初回合效果锁防消，低血先+1且回合末回 1/3 体力。'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'molingEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'molingTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'molingPrio'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'molingTurnEnd'}]},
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

function compileStarSoul1879(text) {
  if (!text.includes('天启星魂每次登场时进行星启') || !text.includes('转动星盘1刻')) return null;
  return {
    supported: true,
    families: ['meta-starsoul-1879'],
    assumptions: ['星辰万象·天启星魂（1879）：双攻合并计算，特攻先+1，物攻后吸对手双防 30%；登场星启（星赐免疲惫/星哲免害怕/双持免控）；异常流转转动星盘，12 刻进入回返免攻并每回合触发覆宙星回（120 神秘·轮回系伤害）。'],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'starSoulEntry'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'starSoulPrio'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'starSoulOutgoing'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'starSoulAfterAttack'}]},
      {hook: 'unbeatenEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'starSoulTurnEnd'}]},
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

function compileZhakesi1973(text) {
  if (!text.includes('魔王咒怨') || !text.includes('令对手的体力上限减少35%')) return null;
  return {
    supported: true,
    families: ['meta-zhakesi-1973'],
    assumptions: ['湮灭之主·咤克斯（1973）：开局对方每有1只瞬杀特性精灵获1层魔王咒怨；在包内对方秒杀改使自身获1层；触发秒杀额外选中对方所有同体力精灵；受击满血消对手回合与强化，残血获已损血 50% 护盾护罩且回合末回等量血；击败全能力+35 并获 2 层魔王咒怨；阵亡削对手 35% 体力上限。'],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiBattleStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}, {op: 'damagingAttack'}], then: [{op: 'zhakesiOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiIncoming'}]},
      {hook: 'beforeFoeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiAfterHit'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiAfterAttack'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiTurnEnd'}]},
      {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'zhakesiOnKo'}]},
    ],
  };
}

export function compileMetaBatch4Soul(text) {
  return compileDilu2090(text)
    || compileEmperorArmor2125(text)
    || compileHundi1620(text)
    || compileOscarSoul(text)
    || compileMoling847(text)
    || compileTianqi849(text)
    || compileAiou2097(text)
    || compileStarSoul1879(text)
    || compileXuanwu2144(text)
    || compileZhakesi1973(text);
}

registerSoulCompiler('meta-batch4', compileMetaBatch4Soul, {priority: 50});
