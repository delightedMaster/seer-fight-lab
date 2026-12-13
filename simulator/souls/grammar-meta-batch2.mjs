// Meta Top 20 Batch 2 full-build soul compilers (4766, 3788, 4500, 4676, 4797, 3711, 4643).
import {registerSoulCompiler} from './compiler-registry.mjs';

export const GAIA_1967_ASSUMPTION = '灭战神决·盖亚（1967）：每次登场开启血之道武道，按血→邪→天→血轨迹衍化（完成一轮回满 PP）；血/邪/天三道分别在场前10回合、对手在场>2回合、非暴击时于规范挡伤时点抵挡攻击并衍化，逆转轨迹时改为挡伤并反弹当次攻击伤害 100% 的百分比伤害（不计入正转存伤）。';
export const HUNYUAN_1061_ASSUMPTION = '混元天尊（1061）：首发封切并 50% 驱逐对手；首次出战召唤等血「辛」分担 60% 伤害（每损 20% 增伤 10%，异常清 PP、弱化回合末 1/4 粉伤），辛死后即时驱逐对手并触发荒神融合（免固粉/免弱且固粉抗性视为 100%）；阵亡给己方 3 回合辛之印记（含固粉抗性 100%）；队死每只 +6% 闪避（对手为英雄圣殿成员翻倍）。';
export const WUXIN_1724_ASSUMPTION = '武心婵（1724）：在出战背包内全局阻断双方场下精灵体力与 PP 减少；龙系技能获本系 1.5 倍加成；首次登场获红/黄/蓝三色龙鳞（分别抵挡伤害/异常/能力下降并消对手回合/强化/护盾护罩），三鳞全失时限 1 次获 3 回合白色龙鳞并解封第五技能；白鳞消失或离场均消除对手回合类效果、能力提升及护盾护罩。';
export const MYSTIC_1878_ASSUMPTION = '神觉·米斯蒂克（1878）：登场令对手 2 回合属性技能无效且攻击技能无法附加异常与能力下降（未选技则回合末附 2 层蚩庸之锁）；对手使用技能时随机 2 项-1，未触发则当回合减伤 50% 并依攻/属技触发下回合先制+1必中或 1/3 粉伤+受攻伤翻倍；蚩庸之锁在场减命中、离场逐回合减层且封属性技及攻击技附加异常与能力下降。';
export const DS001_1987_ASSUMPTION = '极渊DS-001（1987）：登场获得 100 点算力与算力限制（自身瞬杀/回神/顽强失效），每回合开始耗 50 算力触发算力乱流（≤20% 特性概率提升至 100%），若对方队伍同具算力限制特性则触发算力共振（本次在场解除算力限制并 +10% 临时体力上限）；回合末 5 项 20% 收益全未触发时回 20 算力。';
export const MONICA_2072_ASSUMPTION = '圣光莫妮卡（2072 觉醒）：出战获得 4 道宁界之律（每道 25% 免控与免非同系攻击、受攻加算减伤 8%、攻击先制+1，且无视 PP 限制选技；5 道锁层且下场保留，己方在场按最优系别、场下免扣血扣 PP），并替上只存活精灵补满 0-PP 技能挂琼华之庇（清 PP 保 1/层并锁对手先制至下回合末，每 0-PP 技增攻伤 8%、减受攻伤 4%）。';
export const BELIANTE_1844_ASSUMPTION = '蓓丽安特（1844）：战斗开始开启星执（默认记录睡眠转 3 回合星赐）；阵亡化身为星执者（初始能量=最大体力，队友阵亡+300，技能后耗 15% 至少 150 造真伤，回合末耗 15% 至少 150 回血，异常全转星赐）。';

function compileGaia1967(text) {
  if (!text.includes('武道') || !text.includes('血之道') || !text.includes('邪之道')) return null;
  const rules = [
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967Entry'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967TurnStart'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967Outgoing'}]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967Incoming'}]},
    {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967AfterSkill'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia1967TurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-gaia-1967'], assumptions: [GAIA_1967_ASSUMPTION]};
}

function compileHunyuan1061(text) {
  if (!text.includes('辛之印记') || !text.includes('驱逐对手')) return null;
  const rules = [
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hunyuanEntry'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hunyuanTurnStart'}]},
    {hook: 'modifyOutgoing', op: 'hunyuanOutgoing'},
    {hook: 'modifyIncoming', op: 'hunyuanShareDamage'},
    {hook: 'modifyDamage', op: 'hunyuanShareDamage'},
    {hook: 'defendHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hunyuanDodge'}]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'hunyuanTurnEnd'}]},
    {hook: 'onKo', op: 'hunyuanOnKo'},
  ];
  return {supported: true, rules, families: ['meta-hunyuan-1061'], assumptions: [HUNYUAN_1061_ASSUMPTION]};
}

function compileWuxin1724(text) {
  if (!text.includes('红色龙鳞') || !text.includes('白色龙鳞')) return null;
  const rules = [
    {op: 'wuxinDragonStabPassive'},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuxinEntry'}]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuxinDamageBlock'}]},
    {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuxinDamageBlock'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuxinTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-wuxin-1724'], assumptions: [WUXIN_1724_ASSUMPTION]};
}

function compileMystic1878(text) {
  if (!text.includes('蚩庸之锁') || !text.includes('随机2项能力等级-1')) return null;
  const rules = [
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticEntry'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticTurnStart'}]},
    {hook: 'beforeFoeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticBeforeFoeSkill'}]},
    {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticHalfDamage'}]},
    {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticHalfDamage'}]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mysticTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-mystic-1878'], assumptions: [MYSTIC_1878_ASSUMPTION]};
}

function compileDs0011987(text) {
  if (!text.includes('算力乱流') || !text.includes('算力共振')) return null;
  const rules = [
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'ds001Entry'}]},
    {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'ds001TurnStart'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'ds001TurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-ds001-1987'], assumptions: [DS001_1987_ASSUMPTION]};
}

function compileMonica2072(text) {
  if (!text.includes('宁界之律') || !text.includes('琼华之庇')) return null;
  const rules = [
    {hook: 'onEntry', op: 'monicaEntry'},
    {hook: 'priority', op: 'monicaPrio'},
    {hook: 'modifyIncoming', op: 'monicaIncoming'},
    {hook: 'turnEnd', op: 'monicaTurnEnd'},
  ];
  return {supported: true, rules, families: ['meta-monica-2072'], assumptions: [MONICA_2072_ASSUMPTION]};
}

function compileBeliante1844(text) {
  if (!text.includes('星执者') || !text.includes('解放星执')) return null;
  const rules = [
    {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'belianteEntry'}]},
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'belianteOnKo'}]},
  ];
  return {supported: true, rules, families: ['meta-beliante-1844'], assumptions: [BELIANTE_1844_ASSUMPTION]};
}

export function compileMetaBatch2Soul(text) {
  return compileGaia1967(text)
    || compileHunyuan1061(text)
    || compileWuxin1724(text)
    || compileMystic1878(text)
    || compileDs0011987(text)
    || compileMonica2072(text)
    || compileBeliante1844(text);
}

registerSoulCompiler('meta-batch2', compileMetaBatch2Soul, {priority: 30});
