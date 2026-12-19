// Shared & non-core skill SideEffects retained from Batch 9A:
// - 1686 (shared: 4599 / 4808)
// - 1217 (shared: 3414 / 5000)
// - 1867 (shared: 3613 / 4421)
// - 1130, 1131 (non-core learnable moves on 3414)
// Exclusive Batch 9A SEs now live in `simulator/spirits/{4599,3414,3613}-*.mjs`.
import {
  STAT_KEYS, applyChanneledDamage, applyOutgoingAmp, clearStageSign, hasStatUp,
} from './ops.mjs';
import {hasLockStatUp} from './spec-op-handlers.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';

export const META_BATCH9A_SHAPES = {
  1686: 'pp',
  1217: 'n',
  1130: 'n',
  1131: 'nnnn',
  1867: 'f',
};

export function buildMetaBatch9A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // 1686: 先出手时伤害提升{0}%，若对手当前体力高于自身则额外提升{1}%（均加算）
    1686: out((c, a) => {
      if (c.turnIndex !== 0) return false;
      const pct = a[0] + (c.target && c.target.hp > c.self.hp ? a[1] : 0);
      if (pct <= 0) return false;
      applyOutgoingAmp(c, pct);
      c.log?.(`${c.self.name} 先出手攻击伤害提升 ${pct}%`);
      return true;
    }),

    // 1217: 消除对手能力提升状态，消除成功则对手下{0}次攻击技能无效（绑定双方）
    1217: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (!hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) return false;
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(c.target, 'up')) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
      procStatUpClearedAuras(c.target, c.self, count, c);
      if (c.target.hp > 0) {
        if (!Array.isArray(c.target.effects)) c.target.effects = [];
        c.target.effects = c.target.effects.filter(e => e.id !== 1217);
        c.target.effects.push({
          id: 1217, kind: 'turn', turns: null, hits: a[0], shield: null, bind: 'foe', countBased: true,
          spec: {op: 'blockAttack', boundToCaster: true},
        });
        c.log?.(`${c.target.name} 下 ${a[0]} 次攻击技能无效`);
      }
      return true;
    }),

    // 1130: 令对手全属性-{0}，若自身体力低于对手则效果翻倍
    1130: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (c.blocksStatDown?.(c.target)) {
        c.log?.(`${c.target.name} 免疫能力下降，全属性下降未生效`);
        return false;
      }
      const delta = -a[0] * (c.self.hp < c.target.hp ? 2 : 1);
      return h.buffAll(c, delta, c.target);
    }),

    // 1131: 附加{0}~{1}点固定伤害；若自身处于能力提升状态则改为{2}~{3}点
    1131: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [lo, hi] = hasStatUp(c.self) ? [a[2], a[3]] : [a[0], a[1]];
      const raw = lo + Math.floor(c.random() * (Math.max(lo, hi) - lo + 1));
      if (raw <= 0) return false;
      const dealt = applyChanneledDamage(c, c.target, raw, 'fixed');
      c.log?.(`${c.target.name} 受到 ${dealt} 点固定伤害`);
      return dealt > 0;
    }),

    // 1867: 先出手时吸取对手1/{0}最大体力，并令对手当回合无法造成攻击伤害（供 3613 & 4421 共用）
    1867: after((c, a) => {
      if (c.turnIndex !== 0 || !c.target || c.target.hp <= 0) return false;
      const amt = Math.floor(c.target.maxHp / a[0]);
      const {removed, gained} = h.skillDrain(c, c.target, amt);
      h.logDrain(c, removed, gained);
      if (c.target.hp > 0) {
        if (!Array.isArray(c.target.effects)) c.target.effects = [];
        c.target.effects = c.target.effects.filter(e => e.id !== 1867);
        c.target.effects.push({
          id: 1867, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'foe',
          spec: {op: 'noAtkDmg', ignoreClearFoeRound: true},
        });
        c.log?.(`${c.self.name} 先出手，令 ${c.target.name} 当回合无法造成攻击伤害`);
      }
      return true;
    }),
  };
}
