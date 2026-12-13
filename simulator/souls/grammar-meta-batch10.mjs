// Meta Batch 10 soul compiler (Core +4, Sparring +3):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 圣灵谱尼 (5000 / effectIcon:753), 光之惩戒·英卡洛斯 (3577 / effectIcon:881),
// 启灵元神 (3986 / effectIcon:1246), 玛洛迪斯 (3739 / effectIcon:1017),
// 讳迹·米修莉 (4808 / effectIcon:1999), 洪荒·列奥尼达进阶 (4125 / effectIcon:2051),
// 圣光格劳瑞进阶 (4004 / effectIcon:2121).

function compilePuni5000(text) {
  if (!text.includes('虚无：') || !text.includes('轮回') || !text.includes('圣洁') || !text.includes('永恒：')) return null;
  return {
    supported: true,
    families: ['meta-puni-5000'],
    assumptions: [
      '圣灵谱尼（753）：虚无受攻伤后免疫下1次技能伤害；元素登场消回合，成功则敌下1次技能无效；能量战阶末附自身已损体力50%粉伤（boss有效）；生命战阶末回1/4最大体力并随机2个未满PP技回1PP（boss有效）；轮回首次于对手出手回合受致死伤保留并于回合末恢复体力/PP/能力至选招后状态；永恒回合初体力高于敌则必先；圣洁免疫异常与弱化（boss有效）',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'puniOnEntry'}]},
      {hook: 'turnStart', op: 'puniTurnStart'},
      {hook: 'onDamaged', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'puniOnDamaged'}]},
      {hook: 'battlePhaseEnd', op: 'puniBattlePhaseEnd'},
    ],
  };
}

function compileGuangtang3577(text) {
  if (!text.includes('光之惩戒形态') || !text.includes('圣光祝福')) return null;
  return {
    supported: true,
    families: ['meta-guangtang-3577'],
    assumptions: [
      '光之惩戒·英卡洛斯（881）：开战进入光之惩戒形态；自身攻击结束时，伤害>280则附敌1/3最大体力粉伤且令敌下回合属性技无效，伤害<280则吸敌1/3最大体力且下回合攻技必暴；首次受致死伤获圣光祝福',
    ],
    rules: [
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangPriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangBattlePhaseEnd'}]},
    ],
  };
}

function compileQiling3986(text) {
  if (!text.includes('神殇：') || !text.includes('神印：') || !text.includes('神启：')) return null;
  return {
    supported: true,
    families: ['meta-qiling-3986'],
    assumptions: [
      '启灵元神（1246）：神殇回合初创造神秘结界；神印背包中敌主动切宠登场附1层神印；神谕背包中己方不在场精灵体力<1/2时不会下降；神照背包中己方首发首次登场获自身最大体力30%护盾（boss有效）；神启回合初体力>1/2当回合免控免弱，<1/2获最大体力30%护盾（boss有效）',
    ],
    rules: [
      {hook: 'onBattleStart', op: 'qilingBattleStart'},
      {hook: 'onEntry', op: 'qilingOnEntry'},
      {hook: 'turnStart', op: 'qilingTurnStart'},
    ],
  };
}

function compileMaluodisi3739(text) {
  if (!(text.includes('自身死亡后50%的概率重生一次') || text.includes('苍茫树海')) || !text.includes('300')) return null;
  return {
    supported: true,
    families: ['meta-maluodisi-3739'],
    assumptions: [
      '玛洛迪斯（1017）：死亡后50%概率重生一次（消除对手强化与回合类效果），未重生则令对手3回合属性技无效；攻击伤害>300吸取300体力，<300则下回合必暴',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'maluodisiOnEntry'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'maluodisiAfterSkill'}]},
    ],
  };
}

function compileMixiuli4808(text) {
  if (!text.includes('吸取对手最大体力的50%') || !text.includes('入魅')) return null;
  return {
    supported: true,
    families: ['meta-mixiuli-4808'],
    assumptions: [
      '讳迹·米修莉（1999）：登场攻技先+3且用后吸敌50%最大体力，每回合末递减1先制与10%吸取换回240体（最多3次），递减前攻技消回合成功令敌流血；回合初体力<敌则属技先+1且回合末全技回1+敌属技数PP，>敌则攻技先+1且增伤20%×(1+敌攻技数)；未击败时敌流血则附入魅否则下回合必中',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliPriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliAfterSkill'}]},
      {hook: 'unbeatenEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliUnbeatenEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'mixiuliTurnEnd'}]},
    ],
  };
}

function compileLeonida4125(text) {
  if (!text.includes('旧日之晷') || !text.includes('宙变之殢')) return null;
  return {
    supported: true,
    families: ['meta-leonida-4125'],
    assumptions: [
      '洪荒·列奥尼达进阶（2051）：与上次同类型技能先+1增伤50%，不同则用后回1/3体并附等量粉伤；用无上述效果技获1层旧日之晷，有则随机附1种非限制类异常、未触发吸1/3最大体力；回合初场上有异常获1/3体护盾并附1层宙变之殢，否则战阶末回双方护盾值体力且未获过旧日之晷则令敌衰弱1回合、未触发附3层宙变之殢',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaOnEntry'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaPriority'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'leonidaBattlePhaseEnd'}]},
    ],
  };
}

function compileGelaorui4004(text) {
  if (!text.includes('神圣之霆') || !text.includes('荣光之裁')) return null;
  return {
    supported: true,
    families: ['meta-gelaorui-4004'],
    assumptions: [
      '圣光格劳瑞进阶（2121）：登场获1道神圣之霆并按层数附荣光之裁，挂敌下次攻技异常转三倍回合麻痹、下次属技麻痹1回合、下个未用技回合末令敌下回合攻技先制≤0；战阶末体力>1/2下次攻击增伤50%，<1/2令敌麻痹，若当回合敌免疫过或自身受过麻痹则回合末解自身异常并消敌回合与强化',
    ],
    rules: [
      {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaoruiOnEntry'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaoruiModifyOutgoing'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaoruiAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaoruiBattlePhaseEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gelaoruiTurnEnd'}]},
    ],
  };
}

export function compileMetaBatch10Soul(text) {
  return (
    compilePuni5000(text)
    ?? compileGuangtang3577(text)
    ?? compileQiling3986(text)
    ?? compileMaluodisi3739(text)
    ?? compileMixiuli4808(text)
    ?? compileLeonida4125(text)
    ?? compileGelaorui4004(text)
  );
}

registerSoulCompiler('meta-batch10', compileMetaBatch10Soul, {priority: 100});
