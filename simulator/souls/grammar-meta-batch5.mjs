// Meta Batch 5 full-build soul compiler: 圣光灵神SP (13311 / effectIcon:2162).
import {registerSoulCompiler} from './compiler-registry.mjs';

export const LINGSHEN_SP_2162_ASSUMPTION =
  '圣光灵神SP（2162）：开场己方获得神魂之器 [异常状态, 能力下降状态, 百分比伤害, 固定伤害]；非神灵系时免疫致死并本次在场转神灵系且弹出末尾记录；神灵系时免疫器内现存项；场下存活时队友附加已移除项无视对手对应免疫与抗性；场上造成的伤害视为致死且真致死获 1 次免攻；每回合初按现存项数令下回合前 N 个普通技能槽位免 PP 限制；每被移除过 1 项，免疫伤害后额外受到免疫量 25%×已移除数 的真实伤害（封顶自身最大体力 25%）。';

function compileLingshenSp2162(text) {
  if (!text.includes('神魂之器') || !text.includes('最高不超过自身最大体力值的25%')) return null;
  return {
    supported: true,
    families: ['meta-lingshen-sp-2162'],
    assumptions: [LINGSHEN_SP_2162_ASSUMPTION],
    rules: [
      {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'shenhunBattleStart'}]},
      {hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'shenhunTurnStart'}]},
      {hook: 'surviveLethal', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'shenhunSurviveLethal'}]},
      {hook: 'modifyDamage', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'shenhunModifyDamage'}]},
    ],
  };
}

export function compileMetaBatch5Soul(text) {
  return compileLingshenSp2162(text);
}

registerSoulCompiler('meta-batch5', compileMetaBatch5Soul, {priority: 60});
