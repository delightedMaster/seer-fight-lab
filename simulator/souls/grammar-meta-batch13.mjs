// Meta Batch 13 soul compiler (Sparring +3):
import {registerSoulCompiler} from './compiler-registry.mjs';
// 冰魄·柯尔德 (3886 / effectIcon:1971).
// (#4358 杰特洛 -> simulator/spirits/4358-jieteluo.mjs; #3507 冥王·苍月影 -> simulator/spirits/3507-cangyueying.mjs)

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

export function compileMetaBatch13Soul(text) {
  return compileKeerde3886(text);
}

registerSoulCompiler('meta-batch13', compileMetaBatch13Soul, {priority: 130});
