// Shared skill SideEffects retained from Batch 10A:
// - 1695 (shared: 3739 / 4749 / 4355): {0}回合内每回合使用技能吃月亮（未满血回1/{1}并等量百分比伤，满血附加1/{2}百分比伤；后手+1）
// Exclusive Batch 10A SEs now live in `simulator/spirits/{5000,3986,3739}-*.mjs`.
import {applyChanneledDamage} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {effectiveMaxHpOf} from '../traits/spirit-helpers.mjs';

export const META_BATCH10A_SHAPES = {
  1695: 'tff',
};

const isMovedLast = c => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

export function runMetaBatch10ASpecOp(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = {...ctx, self, target, foe: target, log, random};

  switch (spec.op) {
    case 'haoYuEatMoon': {
      if (!self || self.hp <= 0) return false;
      const round = ctx.state?.round ?? ctx.round;
      if (round != null && spec.lastFiredRound === round) return false;
      if (round != null) spec.lastFiredRound = round;

      const effMax = effectiveMaxHpOf(self);
      if (self.hp < effMax) {
        const amt = Math.floor(self.maxHp / Math.max(1, spec.healDenom ?? 2));
        const gained = h?.skillHeal
          ? h.skillHeal(safeCtx, self, amt)
          : typeof ctx.heal === 'function'
            ? ctx.heal(self, amt)
            : (() => {
                const before = self.hp;
                self.hp = Math.min(effMax, self.hp + amt);
                return self.hp - before;
              })();
        let dealt = 0;
        if (target && target.hp > 0 && gained > 0) {
          dealt = applyChanneledDamage(safeCtx, target, gained, 'percent');
        }
        log(`${self.name}「浩域森罗」生效（未满体力），恢复 ${gained} 点体力并对 ${target?.name ?? '对手'} 附加 ${dealt} 点百分比伤害`);
        return gained > 0 || dealt > 0;
      }

      const amt = Math.floor(self.maxHp / Math.max(1, spec.fullDmgDenom ?? 3));
      let dealt = 0;
      if (target && target.hp > 0 && amt > 0) {
        dealt = applyChanneledDamage(safeCtx, target, amt, 'percent');
      }
      log(`${self.name}「浩域森罗」生效（满体力），对 ${target?.name ?? '对手'} 附加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    }

    case 'onFoeTurnClearedInflict':
    case 'haoYuClearConfuse': {
      if (!target || target.hp <= 0) return false;
      const sid = engineStatusFromClient(spec.clientStatus ?? 10);
      if (!sid) return false;
      const statusTurns = spec.statusTurns ?? 3;
      return putStatus(safeCtx, 'foe', sid, statusTurns);
    }

    default:
      return false;
  }
}

/** 2355 触发入口：当 victim 的回合类效果被成功消除时，检查对手 holder 是否持有 onFoeTurnClearedInflict。 */
export function procOnFoeTurnClearedAuras(holder, victim, ctx) {
  if (!holder || holder.hp <= 0 || !victim || victim.hp <= 0) return false;
  let fired = false;
  for (const fx of holder.effects || []) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'onFoeTurnClearedInflict' || fx.spec?.op === 'haoYuClearConfuse') {
      if (runMetaBatch10ASpecOp(fx.spec, {...ctx, self: holder, target: victim, foe: victim})) {
        fired = true;
      }
    }
  }
  return fired;
}

export function buildMetaBatch10A(h) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});

  return {
    // 1695 (浩域森罗 [4, 2, 3]): {0}回合内每回合使用技能吃月亮（未满血回1/{1}并等量百分比伤，满血附加1/{2}百分比伤；后手+1）
    1695: after((c, a) => {
      const turns = isMovedLast(c) ? a[0] + 1 : a[0];
      const spec = {
        op: 'haoYuEatMoon',
        healDenom: a[1],
        fullDmgDenom: a[2],
        lastFiredRound: null,
      };
      h.grantTurn(c.self, 1695, turns, {gate: 'skill', born: c.round ?? c.state?.round ?? 0, spec});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合浩域森罗（每回合使用技能吃月亮）`);
      runMetaBatch10ASpecOp(spec, c, h);
      return true;
    }, '浩域森罗'),
  };
}

registerSpecOps([
  ['haoYuEatMoon', [SPEC_OP_PHASES.RUN_SPEC]],
], runMetaBatch10ASpecOp);
