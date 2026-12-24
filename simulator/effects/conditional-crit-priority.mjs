// Batch 5: crit (致命一击) and priority (先制) effects.
// Registered through conditional.mjs; `CRIT_PRIORITY_SHAPES` is pure data as in the other batch modules.
//
// Runtime state (read by engine.mjs and strategy.mjs):
//   fighter.mustCritTurns / mustCritHits   existing must-crit counters (grantMustCrit, next: true = 下 N 回合)
//   strike.sureCrit                        set by 'outgoing' effects: this attack is a crit when it hits (no RNG draw)
//   strike.extraCritRate                   crit chance floor (0-1), existing (1315)
//   strike.critBonus / strike.critCap      additive crit bonus for this strike (fraction), total capped by critCap
//   spec.op === 'critUp'                   holder aura: additive crit bonus (fraction) for its attacks
//   spec.op === 'critAgainst'              holder aura: the attacker's hits are crits (2052)
//   spec.op === 'critImmune'               holder aura: crit does not double damage (662)
//   spec.op === 'forceFirst'               delayed aura (694): attacks act first; see FORCED_FIRST_BONUS
//   spec.op === 'priority'                 existing aura (auraPriority); foe-side ones are used by 619 / 867 / 868 / 1026
//
// Priority hooks ('priority') run when the order is decided, before either side moves. Their conditions
// read the state at that moment (HP, stat stages, statuses, shield, streak, foe counter). Conditions that
// need the actual order or the actual crit (movedFirst, crit) run on 'afterAttack' or 'outgoing' instead.
// `c.hook` tells a dual-hook effect which pass it is in: the priority pass has no hook, the others set it.
import {hasStatUp, hasStatDown} from './ops.mjs';
import {hasAbnormalStatus} from '../statuses.mjs';
import {bumpStreak, streakCount} from './conditional-heal.mjs';
import {takeFoeUp, reverseFoeUp, clearSelfDown} from './conditional-stage.mjs';

export const CRIT_PRIORITY_SHAPES = {
  681: 't', 1356: 'f', 1180: 't', 652: 't', 1395: '', 1527: '', 696: 'nnn', 620: 'tn', 498: 'tf', 95: 'n',
  540: 't', 731: 't', 1748: 't', 1722: 'tn', 555: 't', 662: 't', 2052: 't', 506: 'n', 1068: 'tn', 623: 't',
  1640: '', 1639: '', 1590: '', 1325: '', 1420: '', 1349: '',
  170: 'f', 664: '', 694: 't', 666: '', 83: '', 1552: '', 777: 't', 823: 't', 827: 'tt', 1310: 't', 1817: '',
  1251: '', 1634: '', 1412: '', 1630: 'cS', 801: 'tt', 619: 'tn', 1026: 'tn', 868: 'n', 867: 'n', 979: 'tn', 880: 'n', 1123: 'tn',
  743: 'tn', 1223: 'ntn',
  828: '', 1174: '', 2020: '', 1484: '', 1117: '', 1292: 'n', 616: 'fn', 454: 'fn', 954: '', 836: 'n',
  747: 'n', 1070: '', 1243: '', 1081: '', 779: '', 668: '', 1956: '', 1487: '', 2079: '', 539: '', 1491: '',
  610: 'n', 1080: '', 482: 'cn',
};

// 必先等级（PVE 百科「出手顺序」的必先优先级，从高到低）。数值越大越先。一个必先会给先制加 FORCED_FIRST_BONUS × 等级，
// 所以不同等级的必先按等级决定先后；同一等级由被挑战方先（engine sameForcedTier；华尔兹）。
// 「现代 boss 小翅膀必先」实际是先制 +300，不在这里。
export const FORCED_FIRST_BONUS = 1000;
export const FIRST_TIER = Object.freeze({
  ancientBoss: 12,        // 远古少量 boss 必先
  soul: 11,               // 魂印必先
  attackCondition: 10,    // 攻击条件必先
  bossOnHit: 9,           // 少量 boss 受击必先
  attackSelfKO: 8,        // 攻击自爆必先
  statusSelfKO: 7,        // 属性自爆必先
  didoSelfKO: 6,          // 蒂朵自爆必先
  statusNextRound: 5,     // 属性下回合无条件必先
  attackNextRound: 4,     // 攻击下回合无条件必先
  below200: 3,            // 低于 200 必先
  below250: 2,            // 低于 250 必先
  below300: 1,            // 低于 300 必先（1412）：PVE 百科未列；条件最宽，假设排在低于 250 之后
});
/** 必先等级 → 名称，用于日志和预览。 */
export const FIRST_TIER_NAMES = Object.freeze({12: '远古 boss 必先', 11: '魂印必先', 10: '攻击条件必先', 9: 'boss 受击必先',
  8: '攻击自爆必先', 7: '属性自爆必先', 6: '蒂朵自爆必先', 5: '属性下回合无条件必先', 4: '攻击下回合无条件必先', 3: '低于 200 必先',
  2: '低于 250 必先', 1: '低于 300 必先'});

const liveTurn = e => e.kind === 'turn' && !e.delay && (e.turns == null || e.turns > 0);
const hasAura = (fighter, op) => (fighter?.effects || []).some(e => liveTurn(e) && e.spec?.op === op);
const attackMove = move => [1, 2].includes(move?.Category);
const count = o => Object.keys(o).length;

/**
 * 694: this side's attack moves act first. Returns the highest 必先 tier the fighter holds for this move (0 = none);
 * the engine adds FORCED_FIRST_BONUS × tier to the move's priority. Auras saved before tiers existed count as
 * 攻击下回合无条件必先.
 */
export function forcedFirst(fighter, move) {
  if (!move || move.item || move.switch != null) return 0;
  let tier = 0;
  for (const e of fighter?.effects || []) {
    if (!liveTurn(e) || e.spec?.op !== 'forceFirst') continue;
    if (e.spec.attacksOnly !== false && !attackMove(move)) continue;
    tier = Math.max(tier, e.spec.tier ?? FIRST_TIER.attackNextRound);
  }
  return tier;
}

/** 662: the holder's crits do not double the damage it takes. */
export function critDamageImmune(defender) {
  return hasAura(defender, 'critImmune');
}

/** 4903 Tier-3: incoming critical hits deal 0 attack damage (block-phase crit immunity). */
export function critDamageZero(defender) {
  return hasAura(defender, 'critDamageZero');
}

/** 2052: every attack against the holder is a crit. */
export function forcedCritAgainst(defender) {
  return hasAura(defender, 'critAgainst');
}

/**
 * Additive crit bonuses (critUp auras of the attacker plus the strike's own bonus) on top of `chance`.
 * The total is capped by strike.critCap when one is set, and never drops below `chance`.
 * With no bonus the input is returned unchanged, so battles without these effects keep their numbers.
 */
export function critWithBonuses(chance, fighter, strike) {
  let bonus = strike.critBonus ?? 0;
  for (const e of fighter.effects || []) if (liveTurn(e) && e.spec?.op === 'critUp') bonus += e.spec.a;
  if (!(bonus > 0)) return chance;
  return Math.max(chance, Math.min(chance + bonus, strike.critCap ?? Infinity));
}

export function buildConditionalCritPriority(h, {clearedRound, clearedUp, inflict}) {
  const defs = new Map();
  const def = (id, label, hooks, apply) => defs.set(id, {hooks, label, apply});
  const critNext = (c, turns) => { c.grantMustCrit(c.self, {turns, next: true}); return true; };
  // 「N 回合内」: granted now, counts this round (like effect 52).
  const lasting = (id, label, turns, spec, cond = () => true, hooks = ['afterAttack']) => def(id, label, hooks, (c, a) => {
    if (!cond(c, a)) return false;
    h.grantTurn(c.self, id, turns(a), {spec: spec(a)});
    h.announceTurn(c, c.self, id, turns(a));
    return true;
  });
  // 「下 N 回合」 on the holder / foe: starts next round.
  const delayed = (id, label, turns, amount, {fighter = 'self', attacksOnly = false, cond = () => true, hooks = ['afterAttack']} = {}) =>
    def(id, label, hooks, (c, a) => {
      if (!cond(c, a)) return false;
      // 「对手下回合先制」 is caster-bound: stored on the caster, read while the foe acts (actsOn 'foe').
      const foeActs = fighter === 'foe' ? {actsOn: 'foe'} : {};
      h.delayedAura(c, id, turns(a), {op: 'priority', a: amount(a), ...(attacksOnly ? {attacksOnly: true} : {}), ...foeActs}, c.self);
      return true;
    });
  const A = i => a => a[i];
  const ONE = () => 1;
  const selfUp = c => hasStatUp(c.self);
  const foeUp = c => hasStatUp(c.target);
  const selfDown = c => hasStatDown(c.self);
  const foeDown = c => hasStatDown(c.target);
  const selfStatus = c => hasAbnormalStatus(c.self, c.state);
  const foeNoStatus = c => !hasAbnormalStatus(c.target, c.state);
  const foeShield = c => (c.target.shield ?? 0) > 0;
  const selfHigher = c => c.self.hp > c.target.hp;
  const selfLower = c => c.self.hp < c.target.hp;
  const foeCounter = c => c.foeCounters === true;
  const streakOn = c => c.self.moveStreak?.id === c.move?.ID;
  // Priority added at order time (no hook argument needed).
  const priorityAdd = (id, label, cond, amount = () => 1) => def(id, label, ['priority'], (c, a) => {
    if (!cond(c, a)) return false;
    c.priorityAdd += amount(a);
    return true;
  });
  // Outgoing-only effects: they set strike fields read by the engine's crit roll.
  const outgoing = (id, label, apply) => def(id, label, ['outgoing'], apply);
  const sureCritIf = (id, label, cond) => outgoing(id, label, (c, a) => {
    if (!cond(c, a)) return false;
    c.sureCrit = true;
    return true;
  });
  const critFloorIf = (id, label, cond, rate) => outgoing(id, label, (c, a) => {
    if (!cond(c, a)) return false;
    const r = rate(a);
    c.extraCritRate = c.extraCritRate == null ? r : Math.max(c.extraCritRate, r);
    return true;
  });

  // ---- crit
  def(681, '下N回合攻击必定致命且必定命中', ['afterAttack'], (c, a) => {
    c.grantMustCrit(c.self, {turns: a[0], next: true});
    h.delayedAura(c, 681, a[0], {op: 'sure', attacksOnly: true}, c.self);
    return true;
  });
  def(1356, '致命一击附加百分比伤害', ['afterAttack'], (c, a) => {
    if (c.crit !== true) return false;
    const n = h.applyPink(c, c.target, c.target.maxHp / a[0]);
    c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
    return n > 0;
  });
  const stole1180Map = new WeakMap();
  const stole1310Map = new WeakMap();
  // 1180: the steal resolves before damage (#34: 先吸取强化，再结算伤害); the 必定致命 grant stays after the attack
  // so this hit does not consume it. The success flag lives only within this action.
  def(1180, '吸取能力提升后必定致命', ['power', 'skillEffect'], (c, a) => {
    if (c.hook === 'power') {
      const stole = count(takeFoeUp({...c, h})) > 0;
      stole1180Map.set(c.self, stole);
      return stole;
    }
    const stole = stole1180Map.get(c.self) === true;
    stole1180Map.delete(c.self);
    return stole ? critNext(c, a[0]) : false;
  });
  def(652, '消除能力提升后必定暴击', ['afterAttack'], (c, a) => (clearedUp(c) ? critNext(c, a[0]) : false));
  def(623, '解除能力下降后直接攻击必定暴击', ['afterAttack'], (c, a) => (count(clearSelfDown({...c, h})) ? critNext(c, a[0]) : false));
  sureCritIf(1395, '若先出手则必定致命', c => c.movedFirst === true);
  sureCritIf(1527, '后出手则必定致命', c => c.movedFirst === false);
  // 696: streak counter bumped on 'onUse' (shared with effect 9); the bonus grows per consecutive use, capped.
  def(696, '暴击率随连续使用提升', ['onUse', 'outgoing'], (c, a) => {
    if (c.hook === 'onUse') return bumpStreak(c);
    const n = streakCount(c);
    c.critBonus = (c.critBonus ?? 0) + Math.min(a[2], a[0] + (n - 1) * a[1]) / 100;
    c.critCap = Math.min(c.critCap ?? Infinity, a[2] / 100);
    return true;
  });
  lasting(620, '致命一击率提升', A(0), a => ({op: 'critUp', a: a[1] / 16}));
  lasting(498, '致命一击率提升', A(0), a => ({op: 'critUp', a: 1 / a[1]}));
  outgoing(95, '对手睡眠时致命一击率提升', (c, a) => {
    if (!(c.target.statuses || []).some(s => s.id === 8)) return false;
    c.critBonus = (c.critBonus ?? 0) + a[0] / 100;
    return true;
  });
  def(540, '后出手则下N回合必定致命', ['afterAttack'], (c, a) => (c.movedFirst === false ? critNext(c, a[0]) : false));
  def(731, '本回合致命则下N回合攻击必定致命', ['afterAttack'], (c, a) => (c.crit === true ? critNext(c, a[0]) : false));
  def(1748, '本回合未致命则下N回合攻击必定致命', ['afterAttack'], (c, a) => (c.crit !== true ? critNext(c, a[0]) : false));
  def(1722, '未致命则下N回合攻击额外先制', ['afterAttack'], (c, a) => {
    if (c.crit === true) return false;
    h.delayedAura(c, 1722, a[0], {op: 'priority', a: a[1], attacksOnly: true}, c.self);
    return true;
  });
  // 555: effect 48 (round-class immunity) for N rounds, same entry as 471.
  def(555, '致命一击后免疫异常', ['afterAttack'], (c, a) => {
    if (c.crit !== true) return false;
    c.self.effects = c.self.effects.filter(e => e.id !== 48);
    const created = c.createRound(48, [a[0]]);
    c.self.effects.push(created);
    c.log(`${c.self.name} 获得${c.describeRound(created)}`);
    return true;
  });
  lasting(662, '免疫致命一击伤害', A(0), () => ({op: 'critImmune'}));
  lasting(2052, '对手必定致命一击', A(0), () => ({op: 'critAgainst'}));
  // 506 / 1068: the next N rounds' lethal hits leave `keep` HP (endure in conditional-defense.mjs).
  def(506, '下回合致命伤害残留体力', ['afterAttack'], (c, a) => {
    h.delayedAura(c, 506, 1, {op: 'incoming', kind: 'attack', endure: a[0], actionEndEndure: true}, c.self);
    return true;
  });
  def(1068, '下N回合致命伤害残留体力', ['afterAttack'], (c, a) => {
    h.delayedAura(c, 1068, a[0], {op: 'incoming', kind: 'attack', endure: a[1], actionEndEndure: true}, c.self);
    return true;
  });
  sureCritIf(1640, '满体力时必定致命', c => c.self.hp >= c.self.maxHp);
  sureCritIf(1639, '自身能力提升时必定致命', selfUp);
  sureCritIf(1590, '自身体力低于对手时必定致命', selfLower);
  sureCritIf(1325, '对手无能力下降时必定致命', c => !foeDown(c));
  critFloorIf(1420, '自身能力提升时 50% 致命', selfUp, () => 0.5);
  critFloorIf(1349, '自身能力提升时 80% 致命', selfUp, () => 0.8);

  // ---- priority: foe-side auras (delayed, all skills unless noted)
  // ---- 必先 grants (下回合起). Tier follows the granting move: status → 属性下回合无条件必先, attack → 攻击下回合无条件必先.
  // `allSkills` grants cover every skill (「必定先出手」/「技能必定先手」); the others only attacks (「攻击必定先手」).
  const nextTier = c => (Number(c.move?.Category) === 4 ? FIRST_TIER.statusNextRound : FIRST_TIER.attackNextRound);
  const grantFirst = (c, id, turns, {allSkills = false} = {}) => {
    h.delayedAura(c, id, turns, {op: 'forceFirst', attacksOnly: !allSkills, tier: nextTier(c)}, c.self);
    return true;
  };
  def(666, '攻击必定先手', ['afterAttack'], c => { grantFirst(c, 666, 1); return critNext(c, 1); });
  def(1552, '攻击必定先手', ['afterAttack'], c => {
    grantFirst(c, 1552, 2);
    h.delayedAura(c, '1552:sure', 2, {op: 'sure', attacksOnly: true}, c.self);
    return critNext(c, 2);
  });
  // 83: male → 下两回合必定先手 (all skills); female → 下两回合必定致命一击; unset gender → nothing (logged).
  def(83, '必定先手', ['afterAttack'], c => {
    if (c.self.gender === 'male') return grantFirst(c, 83, 2, {allSkills: true});
    if (c.self.gender === 'female') return critNext(c, 2);
    c.log(`${c.self.name} 未设置性别，效果 83 不生效`);
    return false;
  });
  def(777, '必定先出手', ['afterAttack'], (c, a) => (clearedUp(c) ? grantFirst(c, 777, a[0], {allSkills: true}) : false));
  def(827, '必定先出手', ['afterAttack'], (c, a) => {
    if (!clearedUp(c)) return false;
    grantFirst(c, 827, a[0], {allSkills: true});
    h.delayedAura(c, '827:dmg', a[1], {op: 'outgoingMul', a: 2, attacksOnly: true}, c.self);
    return true;
  });
  // 801: the heal is the full damage dealt (「造成的伤害恢复自身体力」 gives no fraction; assumption: 100%).
  def(801, '必定先出手', ['afterAttack'], (c, a) => {
    if (!clearedUp(c)) return false;
    grantFirst(c, 801, a[0], {allSkills: true});
    h.delayedAura(c, '801:heal', a[1], {op: 'healDealt', pct: 100}, c.self);
    return true;
  });
  def(1310, '必定先出手', ['power', 'afterAttack'], (c, a) => {
    // The steal happens before damage (#34); the grant after the attack, like 1180.
    if (c.hook === 'power') {
      const stole = count(takeFoeUp({...c, h})) > 0;
      stole1310Map.set(c.self, stole);
      return stole;
    }
    const stole = stole1310Map.get(c.self) === true;
    stole1310Map.delete(c.self);
    return stole ? grantFirst(c, 1310, a[0], {allSkills: true}) : false;
  });
  def(1817, '技能必定先手', ['skillEffect'], c => (clearedRound(c) ? grantFirst(c, 1817, 1, {allSkills: true}) : false));
  def(823, '必定先出手', ['afterAttack'], (c, a) => (c.target.hp > 0 ? grantFirst(c, 823, a[0], {allSkills: true}) : false));
  // ---- same-round 必先 on this move: checked when the order is decided (priority pass).
  const firstIf = (id, label, cond, tier) => def(id, label, ['priority'], c => {
    if (!cond(c)) return false;
    c.forcedTier = Math.max(c.forcedTier ?? 0, tier);
    return true;
  });
  firstIf(1251, '自身体力低于200时必定先手', c => c.self.hp < 200, FIRST_TIER.below200);
  firstIf(1634, '自身体力低于250时必定先手', c => c.self.hp < 250, FIRST_TIER.below250);
  firstIf(1412, '自身体力低于300时必定先手', c => c.self.hp < 300, FIRST_TIER.below300);
  // 1630: if the foe's move this round is an attack, this move is 攻击条件必先 and, on a hit, X% inflicts a status.
  // Both parts read the foe's chosen action (engine ctx.foeMove; strategy passes the foe action).
  const foeAttacks = c => [1, 2].includes(Number(c.foeMove?.Category));
  const on1630 = inflict('foe', a => a[1], {chance: a => a[0]});
  def(1630, '对手使用攻击技能时必定先出手', ['priority', 'afterAttack'], (c, a) => {
    if (!foeAttacks(c)) return false;
    if (c.hook !== 'afterAttack') {
      c.forcedTier = Math.max(c.forcedTier ?? 0, FIRST_TIER.attackCondition);
      return true;
    }
    return c.hit === true ? on1630(c, a) : false;
  });

  def(694, '攻击必定先出手', ['afterAttack'], (c, a) => {
    // Granted by a status skill → 属性下回合无条件必先; by an attack → 攻击下回合无条件必先.
    const tier = Number(c.move?.Category) === 4 ? FIRST_TIER.statusNextRound : FIRST_TIER.attackNextRound;
    h.delayedAura(c, 694, a[0], {op: 'forceFirst', attacksOnly: true, tier}, c.self);
    return true;
  });
  delayed(619, '令对手先制下降', A(0), a => -a[1], {fighter: 'foe'});
  delayed(1026, '令对手先制下降', A(0), a => -a[1], {fighter: 'foe'});
  delayed(868, '对手下回合先制下降', ONE, a => -a[0], {fighter: 'foe', cond: c => clearedUp(c)});
  delayed(867, '对手下回合先制下降', ONE, a => -a[0], {fighter: 'foe', cond: c => clearedRound(c), hooks: ['skillEffect']});
  // ---- priority: self auras after a stage / effect operation
  delayed(979, '所有技能先制提升', A(0), a => a[1], {cond: c => clearedRound(c), hooks: ['skillEffect']});
  delayed(880, '下回合所有技能先制提升', ONE, a => a[0], {cond: c => clearedRound(c), hooks: ['skillEffect']});
  delayed(1123, '所有技能先制提升', A(0), a => a[1], {cond: c => count(takeFoeUp({...c, h})) > 0});
  delayed(743, '先制提升', A(0), a => a[1], {cond: c => count(reverseFoeUp({...c, h})) > 0});
  delayed(1223, '所有技能先制提升', A(1), a => a[2], {cond: (c, a) => c.dealt > a[0]});
  def(170, '先出手则免疫伤害并回复', ['afterAttack'], (c, a) => {
    if (c.movedFirst !== true) return false;
    c.grantAttackDamageImmune(c.self, {turns: 1});
    const n = h.skillHeal(c, c.self, c.self.maxHp / a[0]);
    c.log(`${c.self.name} 恢复 ${n} 点体力`);
    return true;
  });
  def(664, '先出手则免疫当回合攻击伤害', ['afterAttack'], (c) => {
    if (c.movedFirst !== true) return false;
    c.grantAttackDamageImmune(c.self, {turns: 1});
    return true;
  });

  // ---- priority: conditions evaluated at order time
  priorityAdd(828, '自身能力提升时先制+1', selfUp);
  priorityAdd(1174, '自身能力提升时先制+2', selfUp, () => 2);
  priorityAdd(2020, '自身异常时先制+3', selfStatus, () => 3);
  priorityAdd(1484, '体力低于一半时先制+1', c => c.self.hp < c.self.maxHp / 2);
  priorityAdd(1117, '体力低于一半时先制+2', c => c.self.hp < c.self.maxHp / 2, () => 2);
  priorityAdd(1292, '体力低于对手时先制', selfLower, A(0));
  priorityAdd(954, '体力低于对手时先制+1', selfLower);
  priorityAdd(836, '体力高于对手时先制', selfHigher, A(0));
  priorityAdd(616, '体力低于 1/N 时先制', (c, a) => c.self.hp < c.self.maxHp / a[0], A(1));
  priorityAdd(454, '体力低于 1/N 时先制', (c, a) => c.self.hp < c.self.maxHp / a[0], A(1));
  priorityAdd(747, '自身能力下降时先制', selfDown, A(0));
  priorityAdd(1070, '对手能力下降时先制+1', foeDown);
  priorityAdd(1243, '对手能力下降时先制+1', foeDown);
  priorityAdd(1081, '对手能力提升时先制+1', foeUp);
  priorityAdd(779, '对手能力提升时先制+2', foeUp, () => 2);
  priorityAdd(668, '对手能力提升时先制+1', foeUp);
  priorityAdd(1956, '对手无异常时先制+1', foeNoStatus);
  priorityAdd(1487, '自身护盾时先制+1', c => (c.self.shield ?? 0) > 0);
  priorityAdd(1491, '遇到天敌时先制+1', foeCounter);
  priorityAdd(610, '遇到天敌时先制', foeCounter, A(0));
  // 1080: the streak counter is bumped on 'onUse' (shared with effect 9); the priority pass reads it before that bump.
  def(1080, '连续使用时先制+1', ['onUse', 'priority'], (c) => {
    if (c.hook === 'onUse') return bumpStreak(c);
    if (!streakOn(c)) return false;
    c.priorityAdd += 1;
    return true;
  });
  // 2079: +1 priority and the strike ignores the foe's shield (read by the engine as strike.ignoreShield).
  def(2079, '对手护盾时先制+1并无视护盾', ['priority', 'outgoing'], (c) => {
    if (!foeShield(c)) return false;
    if (c.hook === 'outgoing') c.ignoreShield = true;
    else c.priorityAdd += 1;
    return true;
  });
  // 539: +1 priority, and the power doubles on the strike when the foe has a stat-up (power pass).
  def(539, '对手能力提升时先制+1且威力翻倍', ['priority', 'power'], (c) => {
    if (!foeUp(c)) return false;
    if (c.hook === 'power') c.power *= 2;
    else c.priorityAdd += 1;
    return true;
  });
  // 482: a percent chance, rolled only when the order is decided. The strategy approximation (c.approx) counts it
  // when the chance is at least 50.
  def(482, '概率先制', ['priority'], (c, a) => {
    const hit = c.approx ? a[0] >= 50 : c.random() * 100 < a[0];
    if (!hit) return false;
    c.priorityAdd += a[1];
    return true;
  });
  return defs;
}
