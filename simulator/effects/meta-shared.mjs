/**
 * Shared Multi-Spirit Skill SideEffects (`simulator/effects/meta-shared.mjs`).
 *
 * Rule: Single-file spirit plugins (`simulator/spirits/<id>-<slug>.mjs`) MUST only register
 * `SideEffect` IDs exclusive to that spirit. Any `SideEffect` shared by >= 2 spirits in
 * `simulator/meta-top20.json` belongs here (or in the core `simulator/effects/conditional*.mjs`
 * modules) so spirit plugins never secretly depend on another spirit plugin's load order.
 */

import { putStatus } from './conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

export const META_SHARED_SHAPES = {
  // 547: 4358 杰特洛 / 4633 腐坏幽魔·克劳里菲 — 使敌我双方同时{0}{1}回合
  547: 'Dt',
  // 1165: 3788 混元天尊 / 4586 空元行者 / 3407 格劳恩斯 — N 回合内受攻击后令对手下 M 回合属性技能无效
  1165: 'tt',
  // 1215: 3788 混元天尊 / 3414 混沌魔君索伦森 — 消除对手护盾护罩，成功则对手全属性-N（低血翻倍）
  1215: 'd',
};

const after = fn => ({hooks: ['afterAttack'], apply: fn});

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
  };
}
