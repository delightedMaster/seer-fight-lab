// Batch 3: stage operations (能力强化操作): clear / take / reverse of the foe's stat-ups, random stat
// changes, ignoring the foe's stat-ups, and damage or effects that read the stat stages.
// Registered through conditional.mjs (single registration path). Same argument-kind letters as SHAPES.
//
// Assumptions (state these in the PR; see docs/simulator.md):
//  - 消除 (clear): every positive stage of the target becomes 0. Success = at least one stage was > 0.
//  - 吸取 (take): the target's positive stages are removed and the same amounts are added to self (clamped to +6
//    by applyStageVector). Success = something was taken.
//  - 反转 (reverse): positive <-> negative. Success = at least one stage flipped. A foe's drop is subject to immunity.
//  - 随机 (random): N distinct stats are picked with the battle RNG, only when the effect actually fires.
//  - 翻倍 (double): each positive stage of self is doubled, capped at +6.
//  - 无视对手能力提升 (ignore foe stat-ups): for this attack the defender's positive stages count as 0 in the
//    damage formula. Effects 195 (双防) and 494 (all stats) differ only in the text; damage reads def / spDef only.
import {STAT_KEYS, GAME_STAT_KEYS, applyOutgoingAmp} from './ops.mjs';
import {pickObservedStageKeys} from '../kernel/observed-reconcile.mjs';
import {clearStagesDetailed, doubleStages} from '../kernel/stage-pipeline.mjs';
import {hasLockStatDown, hasLockStatUp, procSpecStatUpCleared} from './spec-op-handlers.mjs';

export const STAGE_SHAPES = {
  911: 'd', 1338: 'd', 1020: 'd', 952: 'd',
  195: '', 494: '', 486: 't',
  425: 'qw', 198: 'qw', 446: '', 849: 'tq', 677: 't',
  143: '', 1061: '', 1232: '', 835: '', 1167: '',
  1044: 't', 1010: 'tp', 1012: 'n', 1025: 'f', 1062: 'f', 1022: 'n', 1052: 'd', 1009: 'd', 1170: 'n', 1261: 'n', 1199: 't',
  842: 'p', 1103: 'p', 1152: 'p', 1021: 'p', 1439: 'p', 1198: 'p', 431: '', 413: 'n', 808: 'n', 628: 'p',
  999: 'qp', 882: 'n', 1013: 'qn', 1129: 'cn', 1244: 'nnnn', 964: '', 709: '',
};

/** Effects that make the holder's strike ignore the defender's positive stages (read by engine.mjs). */
export const IGNORE_FOE_UP_IDS = new Set([195, 494, 2327]);

const count = map => Object.keys(map).length;
const positives = fighter => Object.fromEntries(STAT_KEYS.filter(k => fighter.stages[k] > 0).map(k => [k, fighter.stages[k]]));
const negatives = fighter => Object.fromEntries(STAT_KEYS.filter(k => fighter.stages[k] < 0).map(k => [k, -fighter.stages[k]]));
/** applyStageVector takes six deltas in game order (atk, def, spAtk, spDef, spd, accuracy). */
const gameVec = map => GAME_STAT_KEYS.map(key => map[key] ?? 0);
const selfUpCount = c => STAT_KEYS.filter(k => c.self.stages[k] > 0).length;

export function doubleUp(fighter) {
  return doubleStages(fighter, 'up');
}

/** Each op returns {stat: amount} for what it moved (empty when nothing happened). Logging happens inside. */
export function takeFoeUp(c) {
  if (hasLockStatUp(c.target)) { c.log(`${c.target.name} 的能力提升受到保护，无法被吸取`); return {}; }
  const { changed, clearedMap: got } = clearStagesDetailed(c.target, 'up', { ignoreLock: true, trackClearedCount: false });
  if (!changed) { c.log(`${c.target.name} 没有可吸取的能力提升`); return {}; }
  c.log(`${c.target.name} 的能力提升被吸取`);
  c.h.applyStageVector(c, c.self, gameVec(got));
  procSpecStatUpCleared(c.target, c.self, count(got), c);
  return got;
}

/** Reverse the foe's stat-ups into stat-downs. The drop goes through applyStageVector, so immunity applies. */
export function reverseFoeUp(c) {
  if (hasLockStatUp(c.target)) { c.log(`${c.target.name} 的能力提升受到保护，无法被反转`); return {}; }
  const got = positives(c.target);
  if (!count(got)) { c.log(`${c.target.name} 没有可反转的能力提升`); return {}; }
  const delta = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, -2 * v]));
  if (!c.h.applyStageVector(c, c.target, gameVec(delta))) return {};
  return got;
}

/** Reverse the holder's stat-downs into stat-ups. Returns the amounts (positive) that now sit on self. */
export function reverseSelfDown(c) {
  if (hasLockStatDown(c.self)) {
    c.log(`${c.self.name} 当前无法反转能力下降状态`);
    return {};
  }
  const got = negatives(c.self);
  if (!count(got)) { c.log(`${c.self.name} 没有可反转的能力下降`); return {}; }
  const delta = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, 2 * v]));
  c.h.applyStageVector(c, c.self, gameVec(delta));
  c.log(`${c.self.name} 的能力下降被反转`);
  return got;
}

export function clearSelfDown(c) {
  if (hasLockStatDown(c.self)) {
    c.log(`${c.self.name} 当前无法解除能力下降状态`);
    return {};
  }
  const { changed, clearedMap } = clearStagesDetailed(c.self, 'down', { ignoreLock: true, trackClearedCount: false });
  if (!changed) { c.log(`${c.self.name} 没有可解除的能力下降`); return {}; }
  const got = Object.fromEntries(Object.entries(clearedMap).map(([k, v]) => [k, -v]));
  c.log(`${c.self.name} 的能力下降被解除`);
  return got;
}

/** Random N stats: foe loses M on each (and self gains M when `transfer`). The battle RNG is used only here. */
export function randomStatShift(c, n, m, transfer) {
  const chosen = pickObservedStageKeys(c, c.target, STAT_KEYS, n, -m, transfer ? {pairedTarget: c.self, pairedDelta: m} : {});
  const foeDelta = Object.fromEntries(chosen.map(k => [k, -m]));
  if (!c.h.applyStageVector(c, c.target, gameVec(foeDelta))) return false;
  if (transfer) {
    const selfDelta = Object.fromEntries(chosen.map(k => [k, m]));
    c.h.applyStageVector(c, c.self, gameVec(selfDelta));
  }
  return true;
}

/** Skill-gated stage op (677 / 849 / 198 style): the spec runs on each later skill use by the holder. */
export function runStageSpec(h, spec, ctx) {
  const c = {...ctx, h};
  if (spec.kind === 'takeFoeUp') takeFoeUp(c);
  else if (spec.kind === 'randomShift') randomStatShift(c, spec.n, spec.m, spec.transfer === true);
}

export function buildConditionalStage(h, k) {
  const A = i => a => a[i];
  const always = () => true;
  const foeUp = c => STAT_KEYS.some(key => c.target.stages[key] > 0);
  const foeDown = c => STAT_KEYS.some(key => c.target.stages[key] < 0);
  const selfUp = c => STAT_KEYS.some(key => c.self.stages[key] > 0);
  const selfNotUp = c => !selfUp(c);
  const foeNotUp = c => !foeUp(c);
  const foeNotDown = c => !foeDown(c);
  const ko = c => c.targetHpBefore > 0 && c.target.hp <= 0;
  const noko = c => c.target.hp > 0;
  const wrap = c => (c.h ? c : {...c, h});
  // 消除 reuses batch 6's condition helper (logs, clears every positive stage; success = something was cleared).
  const clearFoeUp = c => (k.clearedUp(c) ? {clear: 1} : {});

  // Actions read the stage op result: {} means nothing happened, so the follow-up does not run.
  const onSuccess = (op, next) => (c, a, _k, id) => {
    const got = op(wrap(c));
    if (!count(got)) return false;
    return next(c, a, id, got);
  };
  const heal = amount => (c, a) => {
    const n = h.skillHeal(c, c.self, amount(c, a));
    c.log(`${c.self.name} 恢复 ${n} 点体力`);
    return n > 0;
  };
  const healFull = (c, a) => heal(c2 => c2.self.maxHp - c2.self.hp)(c, a);
  const drain = (amount, channel = 'percent') => (c, a) => {
    const {removed, gained} = h.skillDrain(c, c.target, amount(c, a), channel);
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  };
  const fixed = amount => (c, a) => {
    const n = h.hurt(c, c.target, {fixed: amount(c, a)}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  };
  const delayedMul = (turns, mul, extra = false) => (c, a, _k, id) => {
    h.delayedAura(c, id, turns(a), {op: 'outgoingMul', a: mul(a), attacksOnly: true, ...(extra ? {extra: true} : {})});
    return true;
  };

  const defs = new Map();
  // afterAttack actions only mutate fighters and log, so they get a copy carrying `h`.
  const AFTER = (id, act, label) => defs.set(id, {hooks: ['afterAttack'], label, apply(c, a) {
    return act(wrap(c), a, 1, id);
  }});
  const OUT = (id, cond, pct, extra = false) => defs.set(id, {hooks: ['outgoing'], apply(c, a) {
    if (!cond(c, a)) return false;
    return applyOutgoingAmp(c, pct(c, a), {extra});
  }});
  const POW = (id, cond, act) => defs.set(id, {hooks: ['power'], apply(c, a) {
    return cond(c, a) && act(c, a);
  }});
  const AFTER_IF = (id, cond, act) => AFTER(id, (c, a, k, i) => (cond(c, a) ? act(c, a, k, i) : false));

  // 全属性+N, doubled by a stage condition. Doubling reads the same condition on the applying action.
  const allDoubled = (id, cond) => AFTER(id, (c, a) => h.buffAll(c, a[0] * (cond(c, a) ? 2 : 1), c.self));
  allDoubled(911, selfUp);
  allDoubled(1338, foeDown);
  allDoubled(1020, foeNotUp);
  allDoubled(952, foeDown);

  // Ignore the defender's stat-ups for this attack. 195 / 494 act on the strike; 486 is a holder aura for N rounds.
  POW(195, always, c => { c.ignoreFoeUp = true; return true; });
  POW(494, always, c => { c.ignoreFoeUp = true; return true; });
  AFTER(486, (c, a, _k, id) => {
    h.turnAura(c, id, a[0], {op: 'ignoreFoeUp'});
    return true;
  }, '无视对手能力提升');

  // Random stats.
  // Arg 1 is the stage delta for the foe. Real data writes it as a negative number ("-2"), so the magnitude is
  // taken with abs: the foe loses that many levels on each picked stat, and 425 gives self the same amount back.
  // 吸取：先吸取强化，再结算伤害（#34，用户确认）——挂在命中后、伤害前的 power 节点。
  defs.set(425, {hooks: ['power'], apply(c, a) { return randomStatShift(wrap(c), a[0], Math.abs(a[1]), true); }});
  AFTER(198, (c, a) => randomStatShift(c, a[0], Math.abs(a[1]), false));
  AFTER(446, c => {
    const chosen = pickObservedStageKeys(c, c.self, STAT_KEYS, 3, 1);
    const delta = Object.fromEntries(chosen.map(k => [k, 1]));
    return h.applyStageVector(c, c.self, gameVec(delta));
  });
  defs.set(849, {hooks: ['afterAttack'], label: '每回合随机吸取', apply(c, a) {
    return h.skillGate(c, 849, a[0], {op: 'stageOps', kind: 'randomShift', n: a[1], m: 1, transfer: true});
  }});
  defs.set(677, {hooks: ['afterAttack'], label: '每回合吸取能力提升', apply(c, a) {
    return h.skillGate(c, 677, a[0], {op: 'stageOps', kind: 'takeFoeUp'});
  }});

  // Reverse / clear on the holder's own stat-downs, and the foe's stat-ups.
  AFTER(143, c => count(reverseFoeUp(c)) > 0);
  AFTER(1061, c => {
    const got = reverseFoeUp(c);
    if (count(got)) {
      h.applyStageVector(c, c.self, gameVec(got));
      return true;
    }
    return count(clearFoeUp(c)) > 0;
  });
  AFTER(1232, onSuccess(reverseSelfDown, (c, a, id, got) => {
    const drop = Object.fromEntries(Object.entries(got).map(([key, v]) => [key, -v]));
    h.applyStageVector(c, c.target, gameVec(drop));
    return true;
  }));
  AFTER(835, onSuccess(reverseSelfDown, (c, a) => healFull(c, a)));
  AFTER(1167, onSuccess(clearSelfDown, (c, a) => healFull(c, a)));

  // Take / clear the foe's stat-ups, then a follow-up on success.
  AFTER(1044, onSuccess(takeFoeUp, (c, a, id) => delayedMul(A(0), () => 2, true)(c, a, 1, id)));
  AFTER(1010, onSuccess(clearFoeUp, (c, a, id) => delayedMul(A(0), x => 1 + x[1] / 100)(c, a, 1, id)));
  AFTER(1012, onSuccess(takeFoeUp, (c, a) => { c.addShield(c.self, a[0]); return true; }));
  AFTER(1025, onSuccess(takeFoeUp, (c, a) => heal((c2, x) => c2.self.maxHp / x[0])(c, a)));
  AFTER(1062, onSuccess(takeFoeUp, (c, a) => drain((c2, x) => c2.target.maxHp / x[0], 'percent')(c, a)));
  AFTER(1022, onSuccess(takeFoeUp, (c, a) => drain((c2, x) => x[0], 'fixed')(c, a)));
  AFTER(1261, onSuccess(takeFoeUp, (c, a) => fixed((c2, x) => x[0])(c, a)));
  AFTER(1052, onSuccess(clearFoeUp, (c, a) => h.buffAll(c, a[0], c.self)));
  AFTER(1009, onSuccess(clearFoeUp, (c, a) => h.buffAll(c, -a[0], c.target)));
  AFTER(1170, onSuccess(clearFoeUp, (c, a) => fixed((c2, x) => x[0])(c, a)));
  AFTER(1199, onSuccess(takeFoeUp, (c, a, id) => {
    h.grantTurn(c.target, id, a[0], {bind: 'foe', spec: {op: 'healBlock'}});
    h.announceTurn(c, c.target, id, a[0]);
    return true;
  }));

  // Damage and effects that read the stages (outgoing boosts, power, afterAttack).
  // 842 / 1103 read 「额外提升」 (AMP_EXTRA); the rest accumulate in AMP.
  OUT(842, selfUp, (c, a) => a[0], true);
  OUT(1103, foeUp, (c, a) => a[0], true);
  OUT(1152, selfNotUp, (c, a) => a[0]);
  OUT(1021, foeNotUp, (c, a) => a[0]);
  OUT(1439, foeDown, (c, a) => a[0]);
  OUT(1198, foeNotDown, (c, a) => a[0]);
  defs.set(999, {hooks: ['outgoing'], apply(c, a) {
    const steps = Math.floor(selfUpCount(c) / a[0]);
    if (steps <= 0) return false;
    return applyOutgoingAmp(c, steps * a[1]);
  }});
  POW(431, foeDown, c => { c.power *= 2; return true; });
  POW(882, selfUp, (c, a) => { c.power += a[0] * selfUpCount(c); return true; });
  POW(1129, always, (c, a) => {
    const chance = Math.min(100, a[0] * (selfUp(c) ? 2 : 1));
    if (!(c.random() * 100 < chance)) return false;
    c.power *= a[1];
    return true;
  });
  AFTER_IF(413, foeUp, (c, a) => fixed((c2, x) => x[0])(c, a));
  AFTER_IF(808, selfUp, (c, a) => fixed(() => a[0] * selfUpCount(c))(c, a));
  AFTER_IF(628, foeDown, (c, a) => heal(c2 => c2.dealt * a[0] / 100)(c, a));
  defs.set(1013, {hooks: ['afterAttack'], apply(c, a) {
    const steps = Math.floor(selfUpCount(c) / a[0]);
    if (steps <= 0) return false;
    c.addShield(c.self, steps * a[1]);
    return true;
  }});
  AFTER_IF(1244, always, (c, a) => fixed(() => {
    const [lo, hi] = foeDown(c) ? [a[2], a[3]] : [a[0], a[1]];
    return lo + Math.floor(c.random() * (hi - lo + 1));
  })(c, a));

  // Self-stage doubling on the applying action (964: not KO; 709: KO).
  AFTER_IF(964, noko, c => {
    if (!c.canStage(c.self, 1)) { c.log(`${c.self.name} 无法进行能力提升`); return false; }
    c.log(`${c.self.name} 的能力提升翻倍`); return doubleUp(c.self);
  });
  AFTER_IF(709, ko, c => (selfUp(c) ? (c.canStage(c.self, 1) ? (c.log(`${c.self.name} 的能力提升翻倍`), doubleUp(c.self)) : (c.log(`${c.self.name} 无法进行能力提升`), false)) : false));
  return defs;
}
