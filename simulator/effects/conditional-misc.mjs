// Batch 10: misc conditional effects (全属性+N doubled by an HP / guard state, 微弱 removal for this attack,
// per-use damage ramp, and a foe-HP-compare outgoing multiplier). Registered through conditional.mjs.
// Same argument-kind letters as SHAPES.
//
// Assumptions (state these in the PR; see docs/simulator.md):
//  - 1014 / 893 / 1397 / 1326 / 1910: the condition is read when the effect resolves (afterAttack, after this move's
//    damage and self-cost). 893 满体力 = HP equal to max HP. 1326 护盾状态 = fighter.shield > 0; 1910 护罩 = fighter.barrier > 0.
//  - 760 (no 微弱): the strike is flagged `noWeak` on the power hook. The engine (strikeEffectiveness) turns a relation with
//    0 < factor < 1 into 1 after the combined multi-type factor. Immunity (0) is kept.
//  - 795 (per-use ramp): the streak is the shared moveStreak (bumped on 'onUse', like 1443). The count includes the current
//    use, so the first use already gets one step: extra% = min(cap, step × uses). Unlike 1443 (which starts at 0), the text
//    "每次使用则" applies on each use. Streaks reset when another move is used (effect 9 convention).
//  - 1086: outgoing multiplier while the user's HP is below the foe's (read at the strike, like 1360).
import {applyOutgoingAmp} from './ops.mjs';
import {bumpStreak, streakCount} from './conditional-heal.mjs';
import {reconcileObservedHpCondition} from '../kernel/observed-reconcile.mjs';

export const MISC_SHAPES = {
  1014: 'df', 893: 'd', 1397: 'df', 1326: 'd', 1910: 'd', 760: '', 795: 'pp', 1086: 'p',
};

export function buildConditionalMisc(h) {
  const defs = new Map();

  // 全属性+N on the applying move; doubled when the holder meets the condition (positive, so no drop immunity path).
  const allDoubled = (id, cond) => defs.set(id, {hooks: ['afterAttack'], label: '全属性变化', apply(c, a) {
    return h.buffAll(c, a[0] * (cond(c, a) ? 2 : 1), c.self);
  }});
  const allDoubledHp = (id, hpPred) => defs.set(id, {hooks: ['afterAttack'], label: '全属性变化', apply(c, a) {
    const doubled = reconcileObservedHpCondition(
      c,
      (sh, th) => hpPred(sh, th, c, a),
      [{fighter: c.self, delta: a[0] * 2}],
      [{fighter: c.self, delta: a[0]}],
    );
    return h.buffAll(c, a[0] * (doubled ? 2 : 1), c.self);
  }});
  allDoubledHp(1014, (sh, _th, c, a) => sh > c.self.maxHp / a[1]);
  allDoubledHp(893, (sh, _th, c) => sh === c.self.maxHp);
  allDoubledHp(1397, (sh, _th, c, a) => sh < c.self.maxHp / a[1]);
  allDoubled(1326, c => c.self.shield > 0);
  allDoubled(1910, c => c.self.barrier > 0);

  // 760: this strike's type factor is never weak (0 < factor < 1 counts as 1). Read by engine.mjs strikeEffectiveness.
  defs.set(760, {hooks: ['power'], label: '攻击不出现微弱', apply(c) {
    c.noWeak = true;
    return true;
  }});

  // 795: streak counter bumped on 'onUse'; the power hook reads it (count includes this use).
  defs.set(795, {hooks: ['onUse', 'power'], label: '连续使用攻击伤害提升', apply(c, a) {
    if (c.hook === 'onUse') return bumpStreak(c);
    const pct = Math.min(a[1], a[0] * streakCount(c));
    if (pct <= 0) return false;
    c.power *= 1 + pct / 100;
    return true;
  }});

  // 1086: outgoing damage up while the holder's HP is below the foe's (AMP phase).
  defs.set(1086, {hooks: ['outgoing'], label: '低血攻击伤害提升', apply(c, a) {
    if (!(c.self.hp < c.target.hp)) return false;
    return applyOutgoingAmp(c, a[0]);
  }});

  return defs;
}
