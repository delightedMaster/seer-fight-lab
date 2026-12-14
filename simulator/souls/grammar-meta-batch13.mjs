// Meta Batch 13 soul compiler (Sparring +3):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 冰魄·柯尔德 (3886 / effectIcon:1971), 冥王·苍月影 (3507 / effectIcon:1718).
// (#4358 杰特洛 -> simulator/spirits/4358-jieteluo.mjs)

function compileKeerde3886(text) {
  if (!text.includes('寂杀之魄') || !text.includes('肃霜之禁') || !text.includes('自身受到的技能伤害额外减少60%')) return null;
  return {
    supported: true,
    families: ['meta-keerde-3886'],
    assumptions: [
      '冰魄·柯尔德（1971）：寂杀之魄与肃霜之禁，自身受到的技能伤害额外减少60%（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keerdeTurnStart'}]},
      {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keerdeModifyOutgoing'}]},
      {hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keerdeModifyIncoming'}]},
      {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keerdeAfterAttack'}]},
      {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'keerdeTurnEnd'}]},
    ],
  };
}

function compileCangyueying3507(text) {
  if (
    (!text.includes('若对手不处于冰封状态则当回合自身所有技能先制+1') && !text.includes('若对手不处于冰封状态，则当回合自身所有技能先制+1'))
    || !text.includes('吸取对手最大体力的1/3')
  ) return null;
  return {
    supported: true,
    families: ['meta-cangyueying-3507'],
    assumptions: [
      '冥王·苍月影（1718）：若对手不处于冰封状态则当回合自身所有技能先制+1，改为吸取对手最大体力的1/3（boss无效）',
    ],
    rules: [
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'cangyueyingTurnStart'}]},
      {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'cangyueyingPriority'}]},
    ],
  };
}

export function compileMetaBatch13Soul(text) {
  return (
    compileKeerde3886(text)
    ?? compileCangyueying3507(text)
  );
}

registerSoulCompiler('meta-batch13', compileMetaBatch13Soul, {priority: 130});
