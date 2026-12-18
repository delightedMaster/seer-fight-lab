// Batch 7B (黄月英 4971 + shared 613) skill SideEffects (13 effects):
// 2625, 1438, 2624, 2482, 1284, 1083, 926, 2626, 2630, 2627, 2628, 2629, 613.
import {STAT_KEYS, clearStageSign, hasStatDown} from './ops.mjs';
import {reverseFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {addDongtianji, convertDongtianjiToBiantianji, getBiantianjiTurns, isHighestPpAttackMove} from '../traits/meta-ops-b7b.mjs';
import {setFighterType} from '../kernel/type-pipeline.mjs';
import { clearStatuses } from '../statuses.mjs';

export const META_BATCH7B_SHAPES = {
  // 黄月英 (4971)
  2625: 'n',
  1438: 't',
  2624: '',
  2482: 'np',
  1284: 't',
  1083: '',
  926: 'tn',
  2626: '',
  2630: 'ppp',
  2627: 'pp',
  2628: 'pp',
  2629: 'n',
  // shared optional
  613: 'tn',
};

function sumPositiveStages(fighter) {
  let sum = 0;
  for (const k of STAT_KEYS) {
    const v = fighter?.stages?.[k] ?? 0;
    if (v > 0) sum += v;
  }
  return sum;
}

export function isStatusSkillCurrentlyBlocked(fighter, foe = null) {
  if ((fighter?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'blockStatus' && !e.spec.actsOn)) {
    return true;
  }
  if ((foe?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.actsOn === 'foe' && (e.spec?.op === 'blockStatus' || e.spec?.op === 'kubesaRuneCurse'))) {
    return true;
  }
  if ((foe?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'kubesaRuneCurse')) {
    return true;
  }
  return false;
}

export function buildMetaBatch7B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});
  const onUse = apply => ({hooks: ['onUse'], apply});

  return {
    // 2625: 反转对手能力提升状态，反转成功则消除对手回合类效果，反转失败则消除对手能力提升状态，消除成功则对手下{0}次攻击技能无效
    2625: skillFx((c, a) => {
      const flipped = reverseFoeUp({...c, h});
      const revOk = Object.values(flipped).some(Boolean);
      let clearedOk = false;
      if (revOk) {
        const {cleared} = c.clearRound(c.target);
        clearedOk = cleared > 0;
      } else {
        clearedOk = clearStageSign(c.target, 'up');
      }
      if (clearedOk && c.target.hp > 0) {
        h.grantTurn(c.target, 2625, null, {hits: a[0], spec: {op: 'blockAttack'}});
        c.log(`${c.target.name} 下 ${a[0]} 次攻击技能无效`);
      }
      return revOk || clearedOk;
    }),

    // 1438: 若对手处于能力下降状态，则{0}回合内令对手使用的属性技能无效
    1438: after((c, a) => {
      if (!hasStatDown(c.target)) return false;
      h.grantTurn(c.target, 1438, a[0], {spec: {op: 'blockStatus', chance: 100}});
      c.log(`${c.target.name} ${a[0]} 回合内属性技能无效`);
      return true;
    }),

    // 2624: 获得1点洞天机，然后将自身的洞天机转化为等回合的变天机
    2624: after((c) => {
      addDongtianji(c.self, 1, c.log);
      return convertDongtianjiToBiantianji(c.self, c.log);
    }),

    // 2482: 解除自身所处的异常状态，每解除{0}项恢复自身最大体力的{1}%
    2482: after((c, a) => {
      const cnt = c.self.statuses?.length ?? 0;
      if (cnt <= 0) return false;
      clearStatuses(c.self, c);
      const steps = Math.floor(cnt / Math.max(1, a[0]));
      const amt = Math.floor((c.self.maxHp * (steps * a[1])) / 100);
      const gained = amt > 0 ? h.skillHeal(c, c.self, amt) : 0;
      c.log(`${c.self.name} 解除 ${cnt} 项异常，恢复 ${gained} 点体力`);
      return true;
    }),

    // 1284: 先出手时使对手{0}回合属性技能无效
    1284: after((c, a) => {
      if (c.movedFirst !== true) return false;
      h.grantTurn(c.target, 1284, a[0], {spec: {op: 'blockStatus', chance: 100}});
      c.log(`${c.target.name} ${a[0]} 回合内属性技能无效`);
      return true;
    }),

    // 1083: 若后出手则消除对手回合类效果
    1083: skillFx((c) => {
      if (c.movedFirst !== false) return false;
      const {cleared} = c.clearRound(c.target);
      if (cleared > 0) c.log(`${c.self.name} 后出手消除 ${c.target.name} 回合类效果`);
      return cleared > 0;
    }),

    // 926: 反转自身能力下降状态，反转成功则下{0}回合先制+{1}
    926: after((c, a) => {
      if (!Object.values(reverseSelfDown({...c, h})).some(Boolean)) return false;
      h.delayedAura(c, 926, a[0], {op: 'priority', a: a[1]});
      c.log(`${c.self.name} 反转成功，下 ${a[0]} 回合先制 +${a[1]}`);
      return true;
    }),

    // 2626: 对手的属性技能处于无效状态时，此技能使用时将对手的系别变为暗影系 (变天机: 最高PP攻技无视条件)
    2626: onUse((c) => {
      const biantianIgnore = getBiantianjiTurns(c.self) > 0 && isHighestPpAttackMove(c.self, c.slot);
      if ((!isStatusSkillCurrentlyBlocked(c.target, c.self) && !biantianIgnore) || c.target.hp <= 0) return false;
      const shiftRes = setFighterType(c.state, c.target, 13, {source: c.self, temp: true, log: c.log});
      if (!shiftRes.blocked) {
        c.log(`${c.target.name} ${biantianIgnore ? '触发变天机' : '属性技能处于无效状态'}，系别变为暗影系`);
      }
      return true;
    }),

    // 2630: 造成攻击伤害的{0}%额外恢复至自身体力，若对手的体力低于最大体力的{1}%则附加恢复量{2}%的百分比伤害
    2630: after((c, a) => {
      if (c.self.hp <= 0 || !(c.dealt > 0)) return false;
      const healAmt = Math.floor((c.dealt * a[0]) / 100);
      if (healAmt <= 0) return false;
      const gained = h.skillHeal(c, c.self, healAmt);
      c.log(`${c.self.name} 额外恢复 ${gained} 点体力`);
      if (gained > 0 && c.target.hp > 0 && c.target.hp < (c.target.maxHp * a[1]) / 100) {
        const pinkAmt = Math.floor((gained * a[2]) / 100);
        if (pinkAmt > 0) {
          const n = h.hurt(c, c.target, {fixed: pinkAmt}, 'percent');
          c.log(`${c.target.name} 体力低于 ${a[1]}%，附加 ${n} 点百分比伤害`);
        }
      }
      return true;
    }),

    // 2627: 对手每有1级能力提升状态，附加对手最大体力{0}%的百分比伤害，最高{1}%
    2627: after((c, a) => {
      const sum = sumPositiveStages(c.target);
      if (sum <= 0 || c.target.hp <= 0) return false;
      const pct = Math.min(a[1], sum * a[0]);
      const n = h.hurt(c, c.target, {fixed: Math.floor((c.target.maxHp * pct) / 100)}, 'percent');
      c.log(`${c.target.name} 有 ${sum} 级强化，受到 ${n} 点百分比伤害（${pct}%）`);
      return n > 0;
    }),

    // 2628: 对手每有1级能力提升状态，下一次受到的攻击伤害减少{0}%，最高{1}%
    2628: after((c, a) => {
      const sum = sumPositiveStages(c.target);
      if (sum <= 0) return false;
      const pct = Math.min(a[1], sum * a[0]);
      h.grantTurn(c.self, 2628, null, {hits: 1, spec: {op: 'incoming', kind: 'attack', pct}});
      c.log(`${c.self.name} 下次受到的攻击伤害减少 ${pct}%`);
      return true;
    }),

    // 2629: 击败对手时，自身获得{0}点洞天机
    2629: after((c, a) => {
      if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
      return addDongtianji(c.self, a[0], c.log);
    }),

    // 613: {0}回合内自身令对手使用的{1}系攻击技能无效
    613: after((c, a) => {
      h.grantTurn(c.self, 613, a[0], {spec: {op: 'blockAttackByType', typeId: a[1], actsOn: 'foe'}});
      c.log(`${c.self.name} ${a[0]} 回合内令对手使用的系别 ${a[1]} 攻击技能无效`);
      return true;
    }),
  };
}
