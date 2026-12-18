// Meta BP Batch 3 full-build soul compiler (4950; 4946/4000/4186/4800/3516 migrated to simulator/spirits/).
import {registerSoulCompiler} from './compiler-registry.mjs';

export const DIHUANG_2149_ASSUMPTION = '帝皇之戎（2149）：战斗开始时首发精灵主位帝皇之钺（+100攻、攻击先制+1、增伤50%；副位御登场解异常+2回合免控+2先制），非首发主位帝皇之御（+100速、受攻反100%真伤；副位钺累计 300 伤回合末随机控）；副位非空免疫致命一击伤害、无视护盾并挂「讨」（场下精灵以讨持有者为目标时获连诛；连诛场下受 1/8 真伤、在场无法回血）；己方瀚宇星皇的星皇之佑只指定自身且不减回合、星皇之赐翻倍。';

function compileDihuang2149(text) {
  if (!text.includes('帝皇之钺') || !text.includes('帝皇之御')) return null;
  const rules = [
    {hook: 'onBattleStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangBattleStart'}]},
    {hook: 'onEntry', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangEntry'}]},
    // 副位没有空缺时免疫受到的致命一击伤害
    {if: [{op: 'affectedBoss', value: 0}], then: [{op: 'immuneFoeCrit'}]},
    {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangPrio'}]},
    {hook: 'modifyOutgoing', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangOutgoing'}]},
    {hook: 'afterAttack', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterAttack'}]},
    {hook: 'afterSkill', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterSkill'}]},
    {hook: 'afterHit', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangAfterHit'}]},
    {hook: 'onKo', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangOnKo'}]},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'dihuangTurnEnd'}]},
  ];
  return {supported: true, rules, families: ['meta-dihuang-2149'], assumptions: [DIHUANG_2149_ASSUMPTION]};
}

export function compileMetaBatch3Soul(text) {
  return compileDihuang2149(text);
}

registerSoulCompiler('meta-batch3', compileMetaBatch3Soul, {priority: 40});
