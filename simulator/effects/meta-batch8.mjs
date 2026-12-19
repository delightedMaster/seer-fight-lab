// Meta Batch 8 shared skill SideEffects (4947/4661 exclusive SEs migrated to spirits/4947-bumie-gaia.mjs & spirits/4661-wuwei.mjs).
import {clearMoveSlotsPp} from './ops.mjs';
import {clearStatuses} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';

export const META_BATCH8_SHAPES = {
  // 共享 SE（原 Batch 8）
  2145: 't',
  1776: 't',
  2163: 'n',
  2190: 'n',
  2099: 'tf',
  1604: 'cn',
  1603: 'cn',
};

const roll = (c, p) => c.random() * 100 < p;

export function buildMetaBatch8(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});

  return {
    // ==================== 共享 SE（原 Batch 8） ====================

    // 2145: 解除并附加给对手自身所处的异常状态，解除成功则对手{0}回合内技能命中效果失效
    2145: after((c, a) => {
      const sts = clearStatuses(c.self, c);
      if (!sts.length) return false;
      for (const st of sts) {
        if (c.target.hp > 0) putStatus(c, 'foe', st.id, st.turns ?? null);
      }
      if (c.target.hp > 0) {
        h.grantTurn(c.target, 2145, a[0], {spec: {op: 'disableHitEffects', attacksOnly: false}});
        c.log(`${c.self.name} 解除并转移自身异常状态，令 ${c.target.name} ${a[0]} 回合内技能命中效果失效`);
      }
      return true;
    }),

    // 1776: 吸取对手能力提升状态，吸取成功则{0}回合内对手攻击技能无法造成伤害且命中效果失效
    1776: after((c, a) => {
      const took = takeFoeUp({...c, h});
      if (!Object.keys(took).length) return false;
      if ((c.state?.boss ?? 0) === 0 && c.target?.hp > 0) {
        h.grantTurn(c.target, 1776, a[0], {spec: {op: 'noAtkDmg'}});
        h.grantTurn(c.target, 1776, a[0], {spec: {op: 'disableHitEffects', attacksOnly: true}});
        c.log(`${c.self.name} 吸取强化成功，令 ${c.target.name} ${a[0]} 回合内攻击技能无法造成伤害且命中效果失效`);
      }
      return true;
    }),

    // 2163: 消除对手回合类效果，若无法被消除则对手{0}技能PP归0（a[0]=5 表示所有技能）
    2163: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const res = c.clearRound(c.target);
      if (res?.blocked) {
        const avail = (c.target.moves || []).filter(m => m.pp > 0);
        const picked = a[0] >= 5 ? avail : h.pickSome(avail, a[0], c.random);
        if (picked.length) {
          clearMoveSlotsPp(c.target, picked, c);
          c.log(`${c.target.name} 回合类效果无法被消除，${picked.length} 个技能 PP 归零`);
        }
        return true;
      }
      return (res?.cleared ?? 0) > 0;
    }),

    // 2190: 无为（不随技能命中直接生效，由无为觉者魂印在战阶结束时统一结算）
    2190: after(() => false),

    // 2099: {0}回合内对手使用属性技能后，自身恢复最大体力的1/{1}并造成等量百分比伤害
    2099: after((c, a) => {
      h.grantTurn(c.self, 2099, a[0], {spec: {op: 'wuweiFoeStatusCounter', frac: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手使用属性技能后恢复 1/${a[1]} 最大体力并造成等量百分比伤害`);
      return true;
    }),

    // 1604: {0}%恢复自身所有技能PP值{1}点
    1604: after((c, a) => {
      if (!roll(c, a[0])) return false;
      let changed = false;
      for (const sl of c.self.moves || []) {
        const cap = sl.maxPp ?? sl.pp;
        if (cap > 0 && sl.pp < cap) {
          sl.pp = Math.min(cap, sl.pp + a[1]);
          changed = true;
        }
      }
      if (changed) c.log(`${c.self.name} 所有技能 PP 恢复 ${a[1]} 点`);
      return changed;
    }),

    // 1603: {0}%降低对手所有技能PP值{1}点
    1603: after((c, a) => {
      if (!c.target || c.target.hp <= 0 || !roll(c, a[0])) return false;
      let drained = false;
      for (const sl of c.target.moves || []) {
        if (sl.pp > 0) {
          sl.pp = Math.max(0, sl.pp - a[1]);
          drained = true;
        }
      }
      if (drained) c.log(`${c.target.name} 的全部技能 PP 减少了 ${a[1]} 点`);
      return drained;
    }),
  };
}
