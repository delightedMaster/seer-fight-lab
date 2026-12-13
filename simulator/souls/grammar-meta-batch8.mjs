// Meta Batch 8 soul compiler:
import {registerSoulCompiler} from './compiler-registry.mjs';
// 不灭战魂·盖亚 (4947 / effectIcon:2147), 无为觉者 (4661 / effectIcon:1862).

function compileGaia4947(text) {
  if (!text.includes('不武') || !text.includes('胜之道')) return null;
  return {
    supported: true,
    families: ['meta-gaia-4947'],
    assumptions: [
      '不灭战魂·盖亚（2147）：存活于场下时对方每次触发<=10%抗性或执行<=10%概率特性获1分不武(上限4分，当回合末消回合/消强并令其害怕，额外视为武道)；在场攻击无视对手强化且对手无强化则下回合攻技先制+2；回合初异常则2回合受攻-50%，无异常则2回合战阶末回30%体，场上存在武道则开胜之道(抵挡武道对手攻击后关闭)并减对方1分不武；战阶末若当回合有攻技则记录双方攻伤和，下回合攻技附50%记录粉伤，记录<200则攻伤+100%',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947TurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947Priority'}]},
      {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947BeforeSkill'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947ModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947ModifyIncoming'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947AfterAttack'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947BattlePhaseEnd'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'gaia4947TurnEnd'}]},
    ],
  };
}

function compileWuwei4661(text) {
  if (!text.includes('万相乖离') || !text.includes('无为效果')) return null;
  return {
    supported: true,
    families: ['meta-wuwei-4661'],
    assumptions: [
      '无为觉者（1862）：开战时六维全部变为六维总和的一半；选招无视PP限制且行动后PP消耗改为当前PP与已损PP反转；使用非0PP技能命中前解异常并获1次免控；使用0PP技能必中、强制执行命中效果(无相谛变威力可穿盔/龙威)且使用后叠1层万相乖离(1~6层依次进化第五技至五衰，击败对手后重置并令敌阵亡精灵消逝)；当回合未使用技能则战阶末结算所有满足条件的无为效果并耗尽对应技能PP',
    ],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuweiBattleStart'}]},
      {hook: 'beforeSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuweiBeforeSkill'}]},
      {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuweiAfterSkill'}]},
      {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'wuweiBattlePhaseEnd'}]},
    ],
  };
}

export function compileMetaBatch8Soul(text) {
  return compileGaia4947(text) ?? compileWuwei4661(text);
}

registerSoulCompiler('meta-batch8', compileMetaBatch8Soul, {priority: 80});
