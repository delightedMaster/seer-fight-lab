// Batch 4: defensive effects (减伤 / 伤害上限 / 免疫阈值 / 闪避 / 必中 / 必定 MISS / 余下1点).
// Registered through conditional.mjs; `SHAPES` is pure data as in the other batch modules.
//
// Runtime state lives on fighters' `effects` as ordinary turn-kind entries with a `spec`:
//   spec.op === 'incoming' : damage modifiers for incoming damage. spec.kind is 'attack' (move hit)
//                            or 'pink' (fixed / percent barrier damage). Fields: pct, flat, cap,
//                            immuneBelow, immuneAbove, immuneAll, immuneChance, category, endure, left.
//   spec.op === 'evade'    : attacks aimed at the holder miss. dodge = chance (100 = always), category =
//                            attacker's move category filter. MustHit and sure-hit moves are never evaded
//                            (432 「必中技能有效」 included).
//   spec.op === 'sure'     : the holder's own attacks always hit (81, delayed aura, attacks only).
// `left` is a charge count ("下 N 次"): the entry is removed once it reaches 0.
//
// Order for one incoming attack (damage-pipeline.mjs REDUCE_FLAT -> REDUCE_PCT -> FLOOR -> CAP -> BLOCK):
//   attack damage -> flat reductions -> percent reductions (additive specs summed & clamped to ±100,
//   multiplied by extraMul such as 44/50/41/54 and soul mulIncoming) -> floor (447) -> cap (unless 697
//   ignoreCap) -> block immunities / thresholds (unless suppressBlock) -> shield (49 / resource shield).
// Fixed and percent (pink) damage use only the pct / cap / charge parts, before barrier absorption.
//
// Passive effects ("N 回合内") are granted by the applying action and count that round, like effect 52.
// Delayed ones ("下 N 回合") use delayedAura and start next round. Charges ("下 N 次") have no timer.
import {hasStatUp, clearStageSign, effectiveMaxHpOf} from './ops.mjs';
import {hasAbnormalStatus} from '../statuses.mjs';

export const DEFENSE_SHAPES = {
  128: 't',
  408: 'tn', 463: 'tn', 125: 'tn', 576: 'tn', 741: 'tn', 874: 'tn', 599: 'tAc', 127: 'ct', 525: 'tc',
  1475: 'tc', 491: 'tc', 2576: 'tn', 68: 't', 766: 'tn', 624: 'tn', 1153: 'tn', 1171: 'tn',
  665: 'ntn', 1548: 'c', 1584: 'c', 969: 'n', 1034: 't', 811: '', 1202: 'ntn', 1265: 'tc', 1121: 'tc',
  8: '',
  426: 'tc', 720: '', 78: 't', 106: 't', 432: 't', 721: 't', 950: 't', 568: 't', 81: 't',
  1860: '', 2000: '', 2072: '', 2170: '',
};

const ATTACK = 'attack';
const PINK = 'pink';
const live = e => e.kind === 'turn' && !e.delay && (e.turns == null || e.turns > 0);
const attackLike = move => [1, 2].includes(move?.Category);

export function collectIncomingDefenseSpecs(defender, kind, move = null) {
  const list = defender?.effects;
  if (!list?.length) return [];
  return list.filter(e => live(e) && e.spec?.op === 'incoming' && e.spec.kind === kind
    && (e.spec.category == null || e.spec.category === move?.Category));
}

export function consumeIncomingDefenseCharges(defender, specs) {
  const charged = specs.filter(e => e.spec?.left != null);
  if (!charged.length) return;
  for (const e of charged) e.spec.left -= 1;
  defender.effects = defender.effects.filter(e => !(e.spec?.left != null && e.spec.left <= 0));
}

export function applyDefenseFlat(specs, amount, extraFlat = 0) {
  let value = amount;
  if (extraFlat > 0) value = Math.max(0, value - extraFlat);
  for (const e of specs) if (e.spec.flat != null) value = Math.max(0, value - e.spec.flat);
  return value;
}

export function applyDefensePct(specs, amount, extraMul = 1, extraAddPct = 0) {
  let addPct = extraAddPct;
  for (const e of specs) if (e.spec.pct != null) addPct += e.spec.pct;
  const clampedPct = Math.max(-100, Math.min(100, addPct));
  const addFactor = 1 - clampedPct / 100;
  const totalFactor = addFactor * extraMul;
  if (totalFactor === 1) return amount;
  if (totalFactor <= 0) return 0;
  // 减伤结果入算（舍算减少量，时点一览 §5.1 第 12 步 & 术语一览·九），增伤/易伤仍舍算；先归一化消除 IEEE-754 浮点漂移。
  const raw = Math.round(amount * totalFactor * 1e9) / 1e9;
  return Math.max(0, totalFactor < 1 ? Math.ceil(raw) : Math.floor(raw));
}

export function applyDefenseCap(specs, amount, ignoreCap = false) {
  if (ignoreCap) return amount;
  let value = amount;
  for (const e of specs) if (e.spec.cap != null) value = Math.min(value, e.spec.cap);
  return value;
}

export function applyDefenseBlocks(specs, amount, {random = null, suppressBlock = false} = {}) {
  if (suppressBlock || !(amount > 0)) return amount;
  let value = amount;
  if (specs.some(e => e.spec.immuneAll)) return 0;
  if (specs.some(e => e.spec.immuneBelow != null && value < e.spec.immuneBelow)) return 0;
  if (specs.some(e => e.spec.immuneAbove != null && value > e.spec.immuneAbove)) return 0;
  for (const e of specs) {
    if (e.spec.immuneChance == null || value <= 0) continue;
    // Expected value when no random source is given (strategy approximation).
    if (random) {
      if (random() * 100 < e.spec.immuneChance) value = 0;
    } else {
      value = Math.floor(value * (1 - e.spec.immuneChance / 100));
    }
  }
  return value;
}

/** Incoming damage modifiers: REDUCE_FLAT -> REDUCE_PCT (additive clamped ±100) -> FLOOR -> CAP -> BLOCK. */
export function incomingAdjust(defender, {
  kind, amount, move = null, random = null, log = () => {},
  extraFlat = 0, extraMul = 1, floor = 0, ignoreCap = false, suppressBlock = false, ignoreImmunity = false,
}) {
  if (!(amount > 0)) return amount;
  const specs = collectIncomingDefenseSpecs(defender, kind, move);
  if (!specs.length && !extraFlat && extraMul === 1 && !(floor > 0)) return amount;
  let value = applyDefenseFlat(specs, amount, extraFlat);
  value = applyDefensePct(specs, value, extraMul);
  if (floor > 0 && value > 0) value = Math.max(value, floor);
  value = applyDefenseCap(specs, value, ignoreCap);
  value = applyDefenseBlocks(specs, value, {random, suppressBlock: suppressBlock || ignoreImmunity});
  consumeIncomingDefenseCharges(defender, specs);
  if (value === 0 || value < amount) {
    log(value === 0
      ? `${defender.name} 免疫了本次${kind === PINK ? '粉伤' : '攻击'}伤害`
      : `${defender.name} 受到的伤害减免为 ${value}（原 ${amount}）`);
  }
  return value;
}

// Endure (68 on the holder, 8 on the attacker): a lethal hit leaves the holder with 1 HP.
// `spec.endure` is true (keep 1 HP, effect 68) or a number of HP to keep (506 / 1068).
export function enduresLethal(defender, amount, {attackerEndure = false, treatAsLethal = false, log = () => {}} = {}) {
  const hp = defender.hp;
  if (!(amount > 0) || hp <= 0) return amount;
  const keeps = (defender.effects || [])
    .filter(e => live(e) && e.spec?.op === 'incoming' && e.spec.endure != null && e.spec.endure !== false)
    .map(e => (e.spec.endure === true ? 1 : e.spec.endure));
  const holderKeep = keeps.length ? Math.max(...keeps) : null;
  const lethal = (holderKeep != null && (amount >= hp || treatAsLethal)) || (attackerEndure && amount > hp);
  if (!lethal) return amount;
  const keep = holderKeep ?? 1;
  log(`${defender.name} 受到致死伤害，余下 ${keep} 点体力`);
  return Math.min(amount, Math.max(0, hp - keep));
}

/** Dodge chance (0-100) from the holder's evade effects against an attack move. MustHit is handled by the caller. */
export function missAvoidance(defender, move) {
  if (!attackLike(move)) return 0;
  let dodge = 0;
  for (const e of defender.effects || []) {
    if (!live(e) || (e.spec?.op !== 'evade' && e.spec?.op !== 'evadeOrCounterStatus')) continue;
    if (e.spec.category != null && e.spec.category !== move.Category) continue;
    dodge = Math.max(dodge, e.spec.dodge ?? e.spec.dodgePct ?? 0);
  }
  return dodge;
}

/** 1023 (冰凌·拥天): 对手攻击 MISS 时，若自身持有 missHealDenom 闪避回血光环则恢复最大体力的 1/denom。 */
export function onEvadeMissHeal1023(defender, attacker, move, ctx = null) {
  if (!defender || defender.hp <= 0) return 0;
  if (move && ![1, 2].includes(Number(move.Category ?? move.category))) return 0;
  const fx = (defender.effects || []).find(
    (e) => live(e) && e.spec?.op === 'evade' && (e.spec.missHealDenom ?? 0) > 0,
  );
  if (!fx) return 0;
  const denom = Math.max(1, fx.spec.missHealDenom);
  const raw = Math.floor((defender.maxHp ?? 0) / denom);
  if (raw <= 0) return 0;
  const gained = typeof ctx?.heal === 'function'
    ? ctx.heal(defender, raw)
    : (() => {
      const cap = effectiveMaxHpOf(defender);
      const before = defender.hp;
      defender.hp = Math.min(cap, defender.hp + raw);
      return defender.hp - before;
    })();
  ctx?.log?.(`${defender.name} 闪避了 ${attacker?.name ?? '对手'} 的攻击，恢复 ${gained} 点体力`);
  return gained;
}

/** The attacker's own attacks always hit (81). */
export function sureHitAura(attacker, move) {
  return (attacker.effects || []).some(e => live(e) && e.spec?.op === 'sure' && (e.spec.allSkills || attackLike(move)));
}

// 解除自身能力下降（568 / 1153）：成功 = 确有负向等级被清除。
const clearSelfDown = c => {
  const changed = clearStageSign(c.self, 'down');
  c.log(changed ? `${c.self.name} 的能力下降被解除` : `${c.self.name} 没有可解除的能力下降`);
  return changed;
};

export function buildConditionalDefense(h, {clearedRound, clearedUp}) {
  const defs = new Map();
  const noko = c => c.target.hp > 0;
  const hit = c => c.hit === true;
  const roll = (c, p) => c.random() * 100 < p;

  // "N 回合内": granted to the user now, counts this round.
  const lasting = (id, label, {turns, spec, cond = () => true, hooks = ['afterAttack']}) => defs.set(id, {hooks, label, apply(c, a) {
    if (!cond(c, a)) return false;
    h.grantTurn(c.self, id, turns(a), {spec: spec(a, c)});
    h.announceTurn(c, c.self, id, turns(a));
    return true;
  }});
  // "下 N 回合": starts next round.
  const next = (id, label, {turns, spec, cond = () => true, hooks = ['afterAttack']}) => defs.set(id, {hooks, label, apply(c, a) {
    if (!cond(c, a)) return false;
    h.delayedAura(c, id, turns(a), spec(a, c), c.self);
    return true;
  }});
  // "下 N 次": charges with no timer. count(a) hits, each spent by an incoming hit.
  const charges = (id, label, {count, spec, cond = () => true, hooks = ['afterAttack']}) => defs.set(id, {hooks, label, apply(c, a) {
    if (!cond(c, a)) return false;
    const n = count(a);
    if (!(n > 0)) return false;
    h.grantTurn(c.self, id, null, {spec: {...spec(a, c), left: n}});
    c.log(`${c.self.name} 准备好下 ${n} 次受到伤害的减免`);
    return true;
  }});
  const inc = fields => ({op: 'incoming', ...fields});
  const evade = fields => ({op: 'evade', ...fields});
  const A = i => a => a[i];

  // ---- mitigation: incoming attack damage (kind attack) unless noted
  lasting(128, '伤害转化体力', {turns: A(0), spec: () => ({op: 'convertAttackDamage'})});
  lasting(408, '所受伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, flat: a[1]})});
  lasting(463, '每回合所受伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, flat: a[1]})});
  lasting(125, '被攻击伤害上限', {turns: A(0), spec: a => inc({kind: ATTACK, cap: a[1]})});
  lasting(576, '免疫低于阈值的攻击伤害', {turns: A(0), spec: a => inc({kind: ATTACK, immuneBelow: a[1]})});
  lasting(741, '免疫高于阈值的攻击伤害', {turns: A(0), spec: a => inc({kind: ATTACK, immuneAbove: a[1]})});
  lasting(874, '免疫低于阈值的伤害', {turns: A(0), spec: a => inc({kind: ATTACK, immuneBelow: a[1]})});
  // Category 0 means every attack ("受到伤害减少": a 100% cut is only sensible for all categories), 1 / 2 one category.
  lasting(599, '指定类别伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, category: a[1] || null, pct: a[2]})});
  lasting(525, '概率免疫攻击伤害', {turns: A(0), spec: a => inc({kind: ATTACK, immuneChance: a[1]})});
  lasting(1475, '固定与百分比伤害减少', {turns: A(0), spec: a => inc({kind: PINK, pct: a[1]})});
  // 2228 已迁至 simulator/spirits/4000-weiershi.mjs
  lasting(491, '对手伤害降低', {turns: A(0), spec: a => inc({kind: ATTACK, pct: a[1]})});
  lasting(2576, '固定与百分比伤害上限', {turns: A(0), spec: a => inc({kind: PINK, cap: a[1]})});
  lasting(68, '致死时余下1点体力', {turns: A(0), spec: () => inc({kind: ATTACK, endure: true})});
  lasting(766, '对手攻击伤害上限', {turns: A(0), spec: a => inc({kind: ATTACK, cap: a[1]}),
    cond: c => clearedUp(c)});
  lasting(624, '受到伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, flat: a[1]}),
    cond: c => clearedUp(c)});
  // 127: the chance is rolled once, when the effect is used.
  defs.set(127, {hooks: ['afterAttack'], label: '受到伤害减半', apply(c, a) {
    if (!roll(c, a[0])) return false;
    h.grantTurn(c.self, 127, a[1], {spec: inc({kind: ATTACK, pct: 50})});
    h.announceTurn(c, c.self, 127, a[1]);
    return true;
  }});
  lasting(665, '受到伤害减少', {turns: A(1), spec: a => inc({kind: ATTACK, flat: a[2]}),
    cond: (c, a) => hit(c) && c.dealt < a[0]});
  next(1171, '受到伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, flat: a[1]}), cond: noko});
  next(1153, '受到伤害减少', {turns: A(0), spec: a => inc({kind: ATTACK, flat: a[1]}), cond: clearSelfDown});
  next(1548, '下回合受到伤害降低', {turns: () => 1, spec: a => inc({kind: ATTACK, pct: a[0]}), cond: noko});
  next(1584, '下回合受到攻击伤害减少', {turns: () => 1, spec: a => inc({kind: ATTACK, pct: a[0]}),
    cond: c => c.self.hp < c.self.maxHp});
  next(969, '下回合受到伤害降低', {turns: () => 1, spec: a => inc({kind: ATTACK, flat: a[0]}),
    cond: c => c.movedFirst === false});
  next(1034, '免疫攻击伤害', {turns: A(0), spec: () => inc({kind: ATTACK, immuneAll: true}), cond: c => clearedRound(c), hooks: ['skillEffect']});
  charges(811, '下次受伤减免', {count: () => 1, spec: (a, c) => inc({kind: ATTACK, flat: c.dealt}), cond: c => c.dealt > 0});
  charges(1202, '下次受伤降低', {count: A(1), spec: a => inc({kind: ATTACK, flat: a[2]}),
    cond: (c, a) => hit(c) && c.dealt < a[0]});
  charges(1265, '下次攻击伤害减少', {count: A(0), spec: a => inc({kind: ATTACK, pct: a[1]})});
  charges(1121, '下次固定与百分比伤害减少', {count: A(0), spec: a => inc({kind: PINK, pct: a[1]})});
  // 8: the user's hit leaves the foe at 1 HP when the damage exceeds the foe's HP. Read by engine strikes.
  defs.set(8, {hooks: ['outgoing'], label: '对手余下1点体力', apply(c) {
    c.enduresFoe = true;
    return true;
  }});

  // ---- accuracy: misses / dodges / sure hits
  lasting(426, '每回合闪避攻击', {turns: A(0), spec: a => evade({dodge: a[1]})});
  lasting(720, '先出手时闪避攻击', {turns: () => 1, spec: () => evade({dodge: 100}), cond: c => c.movedFirst === true});
  lasting(78, '物理攻击必定 MISS', {turns: A(0), spec: () => evade({dodge: 100, category: 1})});
  lasting(106, '特殊攻击必定 MISS', {turns: A(0), spec: () => evade({dodge: 100, category: 2})});
  lasting(432, '对手攻击必定 MISS（必中技能有效）', {turns: A(0), spec: () => evade({dodge: 100})});
  next(721, '对手攻击 MISS', {turns: A(0), spec: () => evade({dodge: 100}), cond: c => c.movedFirst === false});
  lasting(950, '对手攻击 MISS', {turns: A(0), spec: () => evade({dodge: 100}), cond: c => clearedRound(c), hooks: ['skillEffect']});
  lasting(568, '躲避所有攻击', {turns: A(0), spec: () => evade({dodge: 100}), cond: clearSelfDown});
  next(81, '自身攻击必定命中', {turns: A(0), spec: () => ({op: 'sure', attacksOnly: true})});

  // Priority +1 and must-hit for the move itself. The 'accuracy' hook sets mustHit; 'priority' adds the bonus.
  const sureFirst = (id, label, cond) => defs.set(id, {hooks: ['priority', 'accuracy'], label, apply(c) {
    if (!cond(c)) return false;
    c.priorityAdd += 1;
    c.mustHit = true;
    return true;
  }});
  sureFirst(1860, '先制+1且必定命中', c => !hasStatUp(c.self));
  sureFirst(2000, '先制+1且必定命中', c => hasStatUp(c.target));
  sureFirst(2072, '先制+1且必定命中', c => hasAbnormalStatus(c.self, c.state));
  sureFirst(2170, '先制+1且必定命中', c => !hasAbnormalStatus(c.target, c.state));

  return defs;
}
