// Meta Batch 8 skill SideEffects:
// 不灭战魂·盖亚 (4947): 2145, 1147, 2575, 1043, 1776
// 无为觉者 (4661): 179, 2163, 2190, 2099, 1604, 1711, 1868, 185, 1603
import {clearMoveSlotsPp, clearStageSign, hasStatDown, STAT_KEYS} from './ops.mjs';
import {STATUS_DEFS, engineStatusFromClient} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';
import {takeFoeUp, reverseSelfDown, clearSelfDown} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {fighterHasAnyWudao, clearFighterWudao} from '../traits/meta-ops-b8.mjs';

export const META_BATCH8_SHAPES = {
  // 不灭战魂·盖亚 (4947)
  2145: 't',
  1147: '',
  2575: 'tt',
  1043: 't',
  1776: 't',
  // 无为觉者 (4661)
  179: 'n',
  2163: 'n',
  2190: 'n',
  2099: 'tf',
  1604: 'cn',
  1711: 'cD',
  1868: 'cDcD',
  185: 'D',
  1603: 'cn',
};

const eng = idx => engineStatusFromClient(idx);
const roll = (c, p) => c.random() * 100 < p;

export function buildMetaBatch8(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // ==================== 不灭战魂·盖亚 (4947) ====================

    // 2145: 解除并附加给对手自身所处的异常状态，解除成功则对手{0}回合内技能命中效果失效
    2145: after((c, a) => {
      const negs = (c.self.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab !== 3);
      if (!negs.length) return false;
      c.self.statuses = (c.self.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab === 3);
      for (const st of negs) {
        if (c.target.hp > 0) putStatus(c, 'foe', st.id, st.turns ?? null);
      }
      if (c.target.hp > 0) {
        h.grantTurn(c.target, 2145, a[0], {spec: {op: 'disableHitEffects', attacksOnly: false}});
        c.log(`${c.self.name} 解除并转移自身异常状态，令 ${c.target.name} ${a[0]} 回合内技能命中效果失效`);
      }
      return true;
    }),

    // 1147: 未击败对手则消除对手能力提升状态
    1147: after((c) => {
      if (!c.target || c.target.hp <= 0) return false;
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!count) return false;
      const changed = clearStageSign(c.target, 'up');
      if (changed) {
        c.log(`${c.self.name} 未击败对手，消除了 ${c.target.name} 的能力提升状态`);
        procStatUpClearedAuras(c.target, c.self, count, c);
      }
      return changed;
    }),

    // 2575: 自身拥有武道时，消除对手的武道并令对手衰弱{0}回合，未触发则对手{1}回合内无法行动
    2575: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (fighterHasAnyWudao(c.self, c.state)) {
        clearFighterWudao(c.target, c.state, c.log);
        putStatus(c, 'foe', 11, a[0]); // 11 = 衰弱
        return true;
      }
      h.grantTurn(c.target, 2575, a[1], {spec: {op: 'immobilize'}});
      c.log(`${c.self.name} 未拥有武道，令 ${c.target.name} ${a[1]} 回合内无法行动`);
      return true;
    }),

    // 1043: 反转自身能力下降状态，反转成功则{0}回合受到的伤害转化为自身体力
    1043: after((c, a) => {
      if (!hasStatDown(c.self)) return false;
      const flipped = Object.values(reverseSelfDown({...c, h})).some(Boolean);
      if (!flipped) return false;
      h.grantTurn(c.self, 1043, a[0], {spec: {op: 'convertAttackDamage'}});
      c.log(`${c.self.name} 反转能力下降成功，${a[0]} 回合内受到的攻击伤害转化为自身体力`);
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

    // ==================== 无为觉者 (4661) ====================

    // 179: 若属性相同则技能威力提升{0}（实机为无条件变威力：move.Power + a[0]）
    179: pow((c, a) => {
      c.power = (c.power ?? c.move?.Power ?? 0) + a[0];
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

    // 1711: 解除自身能力下降状态，解除成功则{0}%令对手{1}（臣服）
    1711: after((c, a) => {
      const cleared = clearSelfDown({...c, h});
      if (!Object.keys(cleared).length) return false;
      const sid = eng(a[1]);
      if (sid && c.target?.hp > 0 && roll(c, a[0])) {
        putStatus(c, 'foe', sid, null);
      }
      return true;
    }),

    // 1868: 若对手当回合切换精灵则{0}%令对手{1}（臣服），未触发则{2}%令对手{3}（束缚）
    1868: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const foeSwitchedThisRound = c.target._switchedInRound === (c.state?.round ?? -1);
      if (foeSwitchedThisRound) {
        const sid = eng(a[1]);
        if (sid && roll(c, a[0])) return putStatus(c, 'foe', sid, null);
        return false;
      }
      const sid = eng(a[3]);
      if (sid && roll(c, a[2])) return putStatus(c, 'foe', sid, null);
      return false;
    }),

    // 185: 若击败{0}（臣服）的对手，则为对方下个出战精灵附加{0}
    185: after((c, a) => {
      if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked) return false;
      const sid = eng(a[0]);
      if (!sid) return false;
      const hadTargetStatus = (c.target.statuses || []).some(s => s.id === sid);
      if (!hadTargetStatus || !c.state) return false;
      const foeSide = c.side === 0 ? 1 : (c.side === 1 ? 0 : c.state.fighters?.indexOf(c.target));
      if (foeSide === 0 || foeSide === 1) {
        if (!c.state.sideState) c.state.sideState = [{}, {}];
        const list = c.state.sideState[foeSide].pendingEntryStatuses ?? [];
        list.push(sid);
        c.state.sideState[foeSide].pendingEntryStatuses = list;
        c.log(`${c.self.name} 击败处于「${STATUS_DEFS[sid]?.name ?? sid}」的对手，对方下只出战精灵将被附加该状态`);
        return true;
      }
      return false;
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
