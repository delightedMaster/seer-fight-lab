/**
 * Shared Multi-Spirit Skill SideEffects (`simulator/effects/meta-shared.mjs`).
 *
 * Rule: Single-file spirit plugins (`simulator/spirits/<id>-<slug>.mjs`) MUST only register
 * `SideEffect` IDs exclusive to that spirit. Any `SideEffect` shared by >= 2 spirits in
 * `simulator/meta-top20.json` belongs here (or in the core `simulator/effects/conditional*.mjs`
 * modules) so spirit plugins never secretly depend on another spirit plugin's load order.
 */

import { putStatus } from './conditional-status.mjs';
import { clearStatuses, engineStatusFromClient } from '../statuses.mjs';

export const META_SHARED_SHAPES = {
  // 547: 4358 杰特洛 / 4633 腐坏幽魔·克劳里菲 — 使敌我双方同时{0}{1}回合
  547: 'Dt',
  // 613: 多精灵共享 — {0}回合内自身令对手使用的{1}系攻击技能无效
  613: 'tn',
  // 1083: 4971 黄月英 / 4661 / 4358 / 4633 — 若后出手则消除对手回合类效果
  1083: '',
  // 1165: 3788 混元天尊 / 4586 空元行者 / 3407 格劳恩斯 — N 回合内受攻击后令对手下 M 回合属性技能无效
  1165: 'tt',
  // 1215: 3788 混元天尊 / 3414 混沌魔君索伦森 — 消除对手护盾护罩，成功则对手全属性-N（低血翻倍）
  1215: 'd',
  // 1284: 4971 黄月英 / 4444 / 4358 — 先出手时使对手{0}回合属性技能无效
  1284: 't',
  // 1886: 13311 圣光灵神SP / 4732 闪光皮神 — {0}回合内若自身回合类效果被消除则对手下{1}回合造成的攻击伤害额外减少{2}%
  1886: 'ttp',
  // 2482: 4971 黄月英 / 3407 格劳恩斯 — 解除自身所处的异常状态，每解除{0}项恢复自身最大体力的{1}%
  2482: 'np',
};

const after = fn => ({hooks: ['afterAttack'], apply: fn});
const skillFx = fn => ({hooks: ['skillEffect'], apply: fn});

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

export function buildMetaShared(h) {
  return {
    547: after((c, a) => {
      if (!c.self || !c.target) return false;
      const sid = engineStatusFromClient(a[0]);
      const turns = a[1];
      if (sid == null) return false;
      const ctx = safeStatusCtx(c);
      const selfOk = c.self.hp > 0 ? putStatus(ctx, 'self', sid, turns) : false;
      const foeOk = c.target.hp > 0 ? putStatus(ctx, 'foe', sid, turns) : false;
      return selfOk || foeOk;
    }),
    1165: after((c, a) => {
      h.grantTurn(c.self, 1165, a[0], {
        spec: {op: 'onFoeAttackBlockStatus', blockTurns: a[1]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内受攻击后令对手下 ${a[1]} 回合属性技能无效`);
    }),
    1215: after((c, a) => {
      const cleared = c.clearShieldBarrier(c.target);
      if ((cleared.shield + cleared.barrier) > 0) {
        const mult = c.self.hp < c.target.hp ? 2 : 1;
        h.buffAll(c, -a[0] * mult, c.target);
      }
    }),
    613: after((c, a) => {
      h.grantTurn(c.self, 613, a[0], {spec: {op: 'blockAttackByType', typeId: a[1], actsOn: 'foe'}});
      c.log(`${c.self.name} ${a[0]} 回合内令对手使用的系别 ${a[1]} 攻击技能无效`);
      return true;
    }),
    1083: skillFx((c) => {
      if (c.movedFirst !== false) return false;
      const {cleared} = c.clearRound(c.target);
      if (cleared > 0) c.log(`${c.self.name} 后出手消除 ${c.target.name} 回合类效果`);
      return cleared > 0;
    }),
    1284: after((c, a) => {
      if (c.movedFirst !== true) return false;
      h.grantTurn(c.target, 1284, a[0], {spec: {op: 'blockStatus', chance: 100}});
      c.log(`${c.target.name} ${a[0]} 回合内属性技能无效`);
      return true;
    }),
    1886: after((c, a) => {
      h.grantTurn(c.self, 1886, a[0], {
        spec: {op: 'onRoundClearedReduceAtk', turns: a[1], pct: a[2]},
      });
      c.log(`${c.self.name} 获得 ${a[0]} 回合回合效果保护：若被消除则对手下 ${a[1]} 回合攻击伤害额外减少 ${a[2]}%`);
      return true;
    }),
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
  };
}
