// Batch 6: heal / drain / PP effects, skill-gated heal auras and 消除 conditions.
// Registered through conditional.mjs (single registration path). Specs stored on fighters are plain data
// ({op:'heal'|'drain'|...}) interpreted by `runHealSpec`, which registry.mjs calls from `runSpec`.
import {STAT_KEYS, hasStatUp, hasStatDown, clearFoeStatUps, clearStageSign, clearMoveSlotsPp} from './ops.mjs';
import {hasAbnormalStatus} from '../statuses.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {registerStayStatePrefixes} from '../traits/spirit-helpers.mjs';

registerStayStatePrefixes(['se1233:uses:']);

/** Same argument-kind letters as conditional.mjs SHAPES. */
export const HEAL_SHAPES = {
  1239: 'ff', 900: 'ff', 708: 'nf', 1075: 'ff', 704: 'nn', 799: 'ff', 997: 'ff', 1290: 'ff', 1461: 'f', 1135: 'f',
  1015: 'f', 1451: 'nf', 852: 'pf', 839: 'p', 1144: 'nn', 1137: 'ff', 1263: 'ff', 1371: 'f', 894: 'n', 1241: 'nf',
  1214: 'n', 1257: 'f', 1225: 'f', 541: 'nn', 844: 'f', 496: '', 770: '', 550: 'n', 554: '', 734: 'n', 558: 'n',
  509: 'f', 438: 'cf', 410: 'cf', 404: '', 1249: 'p', 1323: 'p', 671: 'p', 1415: 'pp', 837: 'nnn', 1233: 'ppp',
  1065: 'tff', 1875: 'tff', 971: 'tff', 1927: 'tnf', 1039: 'tff', 1067: 'tfff', 791: 'tf', 615: 'tnf', 1842: 'tnn',
  923: 'tn', 1924: 'tn', 1983: 'tn', 1396: 'tfff', 762: 'tp', 651: 'tnn', 796: 'tf', 417: 'tp', 89: 'tf', 153: 'tf',
  942: 'f', 945: '', 879: '', 485: '', 905: 't', 1114: 'q', 805: 'q', 548: 'n', 995: 'f', 1523: 'n', 959: 'd',
  913: 'p', 1124: 'tp', 1224: 't', 1423: 'cDf', 1471: 'cDf', 1297: 'Df', 1370: 'Dt', 1974: '', 1361: 't', 1877: 'nn',
  444: '', 87: '', 700: 'n', 1222: 'q', 1285: 'n', 2033: 'n', 1821: 'n', 134: 'nn', 1156: '', 1286: '', 656: 'cq',
  739: 'c', 1589: 'q', 2081: 'q', 912: 'q', 1557: 'q', 1689: 'nn', 1555: 'n', 1660: 'cDn', 1621: 'cn',
};

const lowTest = (c, low) => {
  if (!low) return false;
  if (low.frac != null) return c.self.hp < c.self.maxHp / low.frac;
  if (low.abs != null) return c.self.hp < low.abs;
  return Boolean(low.foe) && c.self.hp < c.target.hp;
};

function baseAmount(self, am) {
  if (am.frac != null) return self.maxHp / am.frac;
  if (am.pct != null) return self.maxHp * am.pct / 100;
  if (am.flat != null) return am.flat;
  if (am.lost != null) return (self.maxHp - self.hp) / am.lost;
  if (am.lostPct != null) return (self.maxHp - self.hp) * am.lostPct / 100;
  throw Error('恢复参数无效');
}

/**
 * o: {amt:{frac|pct|flat|lost|lostPct}, low?:{frac|abs|foe}, onLow?:'x2'|'full'|'drain', alt?:{frac},
 *     pink?:'always'|'low', fixed?:true}. Low-HP checks use HP before the heal.
 */
/** Effects here that can put PP back on the user's own slots (the coverage audit relaxes its PP check for them). */
export const SELF_PP_RESTORE_IDS = new Set([444, 87, 1821, 134, 1156, 1286, 1689, 1974]);

export function doHeal(h, c, o) {
  const low = lowTest(c, o.low);
  if (low && o.onLow === 'drain') return doDrain(h, c, {amt: o.alt});
  let amount = baseAmount(c.self, o.amt);
  if (low && o.onLow === 'x2') amount *= 2;
  if (low && o.onLow === 'full') amount = c.self.maxHp - c.self.hp;
  const n = h.skillHeal(c, c.self, amount);
  c.log(`${c.self.name} 恢复 ${n} 点体力`);
  let dmg = 0;
  if (o.pink === 'always' || (o.pink === 'low' && low)) {
    const pinkAmt = n;
    if (pinkAmt > 0) {
      if (o.fixed) {
        dmg = h.hurt(c, c.target, {fixed: pinkAmt}, 'fixed');
        c.log(`${c.target.name} 受到 ${dmg} 点固定伤害`);
      } else {
        dmg = h.applyPink(c, c.target, pinkAmt);
        c.log(`${c.target.name} 受到 ${dmg} 点百分比伤害（恢复量）`);
      }
    }
  }
  return n > 0 || dmg > 0;
}

/** o: {amt:{frac (foe max)|flat|cur (foe current)|pct (foe max %)}, low?, onLow?:'x2'|'swap', alt?:amt}. */
export function doDrain(h, c, o) {
  const low = lowTest(c, o.low);
  const am = low && o.onLow === 'swap' ? o.alt : o.amt;
  let amount = am.frac != null ? c.target.maxHp / am.frac
    : am.pct != null ? c.target.maxHp * am.pct / 100
      : am.cur != null ? c.target.hp / am.cur : am.flat;
  if (low && o.onLow === 'x2') amount *= 2;
  const channel = am.flat != null ? 'fixed' : 'percent';
  const {removed, gained} = h.skillDrain(c, c.target, amount, channel);
  c.log(`${c.self.name} 吸取 ${removed} 点体力，恢复 ${gained}`);
  return removed > 0 || gained > 0;
}

function healRand(h, c, lo, hi) {
  const n = h.skillHeal(c, c.self, lo + Math.floor(c.random() * (hi - lo + 1)));
  c.log(`${c.self.name} 恢复 ${n} 点体力`);
  return n > 0;
}

/** Interpreter for the heal ops stored on skill / turn auras. Unknown ops are ignored. */
export function runHealSpec(h, spec, ctx) {
  if (spec.op === 'heal') doHeal(h, ctx, spec.o);
  else if (spec.op === 'drain') doDrain(h, ctx, spec.o);
  else if (spec.op === 'healRand') healRand(h, ctx, spec.lo, spec.hi);
  else if (spec.op === 'drainIfFirst' && ctx.movedFirst === true) doDrain(h, ctx, spec.o);
}

/** Consecutive-use counter shared with effect 9 (`moveStreak`); bump on 'onUse', read after the attack. */
export function bumpStreak(c) {
  const prev = c.self.moveStreak;
  c.self.moveStreak = prev?.id === c.move.ID ? {id: c.move.ID, n: prev.n + 1} : {id: c.move.ID, n: 1};
  return true;
}
export const streakCount = c => (c.self.moveStreak?.id === c.move.ID ? c.self.moveStreak.n : 1);

const ppSlots = fighter => fighter.moves || [];

export function buildHealPp(h, k) {
  const {A, who, always, first, noko, ko, below, orElse, seq, inflict, damageAura, critTurns, allOf, roll, fail} = k;
  const foeStatus = c => hasAbnormalStatus(c.target, c.state);
  const noFoeStatus = c => !foeStatus(c);
  const selfStatus = c => hasAbnormalStatus(c.self, c.state);
  const crit = c => c.crit === true;
  const notCrit = c => !c.crit;
  const foeUp = c => hasStatUp(c.target);
  const noFoeUp = c => !foeUp(c);
  const foeDown = c => hasStatDown(c.target);
  const selfDown = c => hasStatDown(c.self);
  const selfFull = c => c.self.hp >= c.self.maxHp;
  const selfLowerThanFoe = c => c.self.hp < c.target.hp;
  const chance = i => (c, a) => roll(c, a[i]);
  const lowerThan = i => (c, a) => c.self.hp < c.self.maxHp / a[i];

  // clearing is the condition's side effect and runs once per apply
  const clearedRound = c => {
    const r = c.clearRound(c.target);
    if (r.blocked) c.log(`${c.target.name} 的回合类效果受保护，消除失败`);
    else if (r.cleared === 0) c.log(`${c.target.name} 没有可消除的回合类效果`);
    else c.log(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
    return !r.blocked && r.cleared > 0;
  };
  const clearedUp = c => {
    const res = clearFoeStatUps(c, c.target);
    if (!res.changed) {
      c.log(res.blocked ? `${c.target.name} 的能力提升受到保护，无法被消除` : `${c.target.name} 没有可消除的能力提升`);
      return false;
    }
    c.log(`${c.target.name} 的能力提升被清除`);
    return true;
  };

  const H = o => (c, a) => doHeal(h, c, o(a, c));
  const D = o => (c, a) => doDrain(h, c, o(a, c));
  const healFull = (c, a) => H(() => ({amt: {flat: 0}, low: {abs: Infinity}, onLow: 'full'}))(c, a);
  const drainFoe = frac => D(a => ({amt: {frac: frac(a)}}));
  const drainFlat = flat => D(a => ({amt: {flat: flat(a)}}));
  const healFlat = flat => H(a => ({amt: {flat: flat(a)}}));

  const healBlock = turns => {
    const act = (c, a, _k, id) => {
      h.grantTurn(c.target, id, turns(a), {bind: 'foe', spec: {op: 'healBlock'}});
      h.announceTurn(c, c.target, id, turns(a));
      return true;
    };
    act.label = '禁疗';
    return act;
  };
  const ifElse = (cond, act, alt) => (c, a, kk, id) => (cond(c, a) ? act(c, a, kk, id) : alt(c, a, kk, id));

  // PP actions. Restores are capped at slot.maxPp (no cap when undefined), drops floor at 0.
  const ppAdd = (side, delta, {chance: ch, x2} = {}) => (c, a, kk) => {
    if (ch && !roll(c, ch(a))) return fail(c, 'PP 变化');
    const fighter = who(side)(c);
    const d = delta(a) * (x2 ? kk : 1);
    let changed = false;
    for (const slot of ppSlots(fighter)) {
      const before = slot.pp;
      slot.pp = Math.max(0, Math.min(slot.maxPp ?? Infinity, slot.pp + d));
      changed = slot.pp !== before || changed;
    }
    c.log(`${fighter.name} 的全部技能 PP ${d >= 0 ? '+' : ''}${Number.isFinite(d) ? d : 0}`);
    return changed;
  };
  const ppFull = side => (c) => {
    const fighter = who(side)(c);
    let changed = false;
    for (const slot of ppSlots(fighter)) {
      const before = slot.pp;
      if (slot.maxPp != null) slot.pp = slot.maxPp;
      changed = slot.pp !== before || changed;
    }
    c.log(`${fighter.name} 的全部技能 PP 恢复`);
    return changed;
  };
  // No BOSS exemption: these templates either say （boss有效） (1114, 805) or say nothing.
  const ppZero = count => (c, a) => {
    const chosen = h.pickSome(c.target.moves, count(a), c.random);
    const changed = clearMoveSlotsPp(c.target, chosen, c);
    c.log(`${c.target.name} 的 ${chosen.length} 个技能 PP 被归零`);
    return changed;
  };
  const ppAll = -1e9;

  // Gated heal / drain auras. skillGate fires on the applying action and on later skill uses (effect 57);
  // turnGate fires immediately and at the start of each later round (effect 60).
  const aura = (gate, label, turns, spec) => {
    const act = (c, a, _k, id) => (gate === 'skill' ? h.skillGate : h.turnGate)(c, id, turns(a), spec(a));
    act.label = label;
    return act;
  };
  const healAura = (label, o, gate = 'skill') => aura(gate, label, A(0), a => ({op: 'heal', o: o(a)}));
  const drainAura = (label, o, gate = 'skill') => aura(gate, label, A(0), a => ({op: 'drain', o: o(a)}));
  const dealtAura = pct => aura('skill', '伤害恢复体力', A(0), a => ({op: 'healDealt', pct: pct(a)}));

  const T = {
    // direct heal with a low-HP modifier
    1239: [always, H(a => ({amt: {frac: a[0]}, low: {frac: a[1]}, pink: 'low', fixed: true}))],
    900: [always, H(a => ({amt: {frac: a[0]}, low: {frac: a[1]}, onLow: 'x2'}))],
    708: [always, H(a => ({amt: {flat: a[0]}, low: {frac: a[1]}, onLow: 'x2'}))],
    1075: [always, H(a => ({amt: {frac: a[0]}, low: {frac: a[1]}, onLow: 'full'}))],
    704: [always, H(a => ({amt: {flat: a[0]}, low: {abs: a[1]}, onLow: 'full'}))],
    799: [always, H(a => ({amt: {frac: a[0]}, low: {frac: a[1]}, onLow: 'x2', pink: 'always'}))],
    997: [lowerThan(0), H(a => ({amt: {frac: a[1]}, pink: 'always'}))],
    1290: [always, H(a => ({amt: {frac: a[0]}, low: {frac: a[1]}, pink: 'low'}))],
    1461: [always, H(a => ({amt: {frac: a[0]}, low: {foe: true}, pink: 'low'}))],
    1135: [always, H(a => ({amt: {flat: 0}, low: {frac: a[0]}, onLow: 'full', pink: 'low', fixed: true}))],
    1015: [selfLowerThanFoe, H(a => ({amt: {frac: a[0]}}))],
    852: [always, H(a => ({amt: {pct: a[0]}, low: {frac: a[1]}, onLow: 'x2', pink: 'always'}))],
    839: [always, H(a => ({amt: {pct: a[0]}, pink: 'always'}))],
    509: [always, H(a => ({amt: {lost: a[0]}}))],
    438: [chance(0), H(a => ({amt: {frac: a[1]}}))], 410: [chance(0), H(a => ({amt: {frac: a[1]}}))],
    541: [below(0), healFlat(A(1))],
    734: [c => !foeUp(c) && !foeDown(c), healFlat(A(0))],
    558: [c => !hasStatUp(c.self) && !selfDown(c), healFlat(A(0))],
    496: [crit, healFull], 770: [foeStatus, healFull], 550: [selfStatus, healFull], 554: [selfDown, healFull],
    404: [always, (c, a) => {
      const mine = healFull(c, a);
      const gained = c.heal(c.target, c.target.maxHp - c.target.hp);
      c.log(`${c.target.name} 恢复 ${gained} 点体力`);
      return mine || gained > 0;
    }],
    // damage-based heals
    1249: [always, H((a, c) => ({amt: {flat: c.dealt * a[0] / 100}, ...(foeStatus(c) ? {pink: 'always'} : {})}))],
    1323: [always, H((a, c) => ({amt: {flat: c.dealt * a[0] / 100}, ...(crit(c) ? {pink: 'always'} : {})}))],
    671: [foeStatus, H((a, c) => ({amt: {flat: c.dealt * a[0] / 100}}))],
    1415: [always, H((a, c) => ({amt: {flat: c.dealt * (selfLowerThanFoe(c) ? a[1] : a[0]) / 100}}))],
    // drains
    1137: [lowerThan(0), drainFoe(A(1))],
    1263: [always, D(a => ({amt: {frac: a[0]}, low: {foe: true}, onLow: 'swap', alt: {frac: a[1]}}))],
    1371: [c => c.self.hp < c.self.maxHp, drainFoe(A(0))],
    894: [always, D(a => ({amt: {flat: a[0]}, low: {foe: true}, onLow: 'x2'}))],
    1241: [always, D(a => ({amt: {flat: a[0]}, low: {frac: a[1]}, onLow: 'x2'}))],
    1214: [foeStatus, drainFlat(A(0))], 1257: [noFoeStatus, drainFoe(A(0))], 1225: [foeDown, drainFoe(A(0))],
    844: [notCrit, drainFoe(A(0))],
    1451: [always, (c, a) => {
      if (c.self.hp > c.target.hp) { c.addShield(c.self, a[0]); return true; }
      return c.self.hp < c.target.hp ? H(b => ({amt: {frac: b[1]}}))(c, a) : false;
    }],
    1144: [always, (c, a) => {
      const raw = a[0] + Math.floor(c.random() * (a[1] - a[0] + 1));
      const n = h.hurt(c, c.target, {fixed: raw}, 'fixed');
      c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
      const gained = h.skillHeal(c, c.self, raw);
      c.log(`${c.self.name} 恢复 ${gained} 点体力`);
      return n > 0 || gained > 0;
    }],
    // gated auras
    1065: [always, healAura('技能恢复并造成百分比伤害', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'x2', pink: 'always'}))],
    1875: [always, healAura('技能恢复并造成百分比伤害', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'x2', pink: 'always'}))],
    971: [always, drainAura('技能吸取', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'x2'}))],
    1927: [always, drainAura('技能吸取', a => ({amt: {flat: a[1]}, low: {frac: a[2]}, onLow: 'x2'}))],
    1039: [always, healAura('技能恢复', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'full'}))],
    1067: [always, healAura('技能恢复', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'drain', alt: {frac: a[3]}}))],
    791: [always, healAura('技能恢复', a => ({amt: {frac: a[1]}, low: {foe: true}, onLow: 'x2'}))],
    615: [always, healAura('技能恢复', a => ({amt: {flat: a[1]}, low: {frac: a[2]}, onLow: 'full'}))],
    1842: [always, drainAura('技能吸取', a => ({amt: {flat: a[1]}, low: {foe: true}, onLow: 'swap', alt: {flat: a[2]}}))],
    1924: [always, healAura('技能恢复并造成固定伤害', a => ({amt: {flat: a[1]}, pink: 'always', fixed: true}))],
    1983: [always, drainAura('技能吸取', a => ({amt: {flat: a[1]}}))],
    923: [always, aura('skill', '先出手吸取', A(0), a => ({op: 'drainIfFirst', o: {amt: {flat: a[1]}}}))],
    1396: [always, drainAura('每回合吸取', a => ({amt: {frac: a[1]}, low: {frac: a[2]}, onLow: 'swap', alt: {frac: a[3]}}), 'turn')],
    762: [always, healAura('每回合恢复', a => ({amt: {lostPct: a[1]}}), 'turn')],
    796: [always, drainAura('每回合吸取', a => ({amt: {cur: a[1]}}), 'turn')],
    651: [always, aura('turn', '每回合恢复', A(0), a => ({op: 'healRand', lo: a[1], hi: a[2]}))],
    417: [always, dealtAura(A(1))], 89: [always, dealtAura(a => 100 / a[1])], 153: [always, dealtAura(a => 100 / a[1])],
    // 消除 conditions
    942: [clearedRound, drainFoe(A(0))], 945: [clearedRound, healFull], 879: [clearedRound, healFull],
    485: [clearedUp, healFull], 905: [clearedUp, healBlock(A(0))],
    1114: [clearedRound, ppZero(A(0))], 805: [clearedUp, ppZero(A(0))],
    548: [clearedUp, healFlat(A(0))], 995: [clearedUp, drainFoe(A(0))], 1523: [clearedRound, drainFlat(A(0))],
    959: [clearedRound, allOf('self', A(0))],
    913: [clearedRound, damageAura(1, A(0), true)], 1124: [clearedRound, damageAura(A(0), A(1), true)],
    1224: [clearedRound, critTurns(A(0))],
    1423: [clearedRound, orElse(always, inflict('foe', A(1), {chance: A(0)}), H(a => ({amt: {frac: a[2]}})))],
    1471: [clearedUp, orElse(always, inflict('foe', A(1), {chance: A(0)}), H(a => ({amt: {frac: a[2]}})))],
    1297: [clearedRound, orElse(always, inflict('foe', A(0)), drainFoe(A(1)))],
    1370: [clearedRound, orElse(always, inflict('foe', A(0)), healBlock(A(1)))],
    1974: [clearedUp, ppFull('self')],
    1361: [always, ifElse(clearedUp, healFull, healBlock(A(0)))],
    1877: [always, (c, a) => {
      const ok = clearedRound(c);
      const mine = healFlat(A(0))(c, a);
      return (ok && drainFlat(A(1))(c, a)) || mine;
    }],
    // PP
    444: [always, seq(ppAdd('foe', () => -1), ppAdd('self', () => 1))],
    87: [always, ppFull('self')],
    700: [first, ppAdd('foe', a => -a[0])],
    1222: [first, ppZero(A(0))],
    1285: [noko, ppAdd('foe', a => -a[0])], 2033: [noko, ppAdd('foe', a => -a[0])],
    1821: [noko, ppAdd('self', A(0))],
    134: [below(0), ppAdd('self', A(1))],
    1156: [ko, seq(healFull, ppFull('self'))],
    1286: [ko, ppFull('self')],
    656: [chance(0), ppZero(A(1))],
    739: [noko, ppAdd('foe', () => ppAll, {chance: A(0)})],
    1589: [foeStatus, ppZero(A(0))], 2081: [noFoeStatus, ppZero(A(0))], 912: [foeDown, ppZero(A(0))],
    1557: [notCrit, ppZero(A(0))],
    1689: [notCrit, seq(ppAdd('self', A(0)), ppAdd('foe', a => -a[1]))],
    1555: [noFoeUp, ppAdd('foe', a => -a[0])],
    1660: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), ppAdd('foe', a => -a[2]))],
    1621: [always, ppAdd('foe', a => -a[1], {chance: A(0), x2: true}), selfFull],
  };

  // Escalating drains reuse effect 9's moveStreak (updated on 'onUse', read after the attack).
  const streakDef = amount => ({hooks: ['onUse', 'afterAttack'], apply(c, a) {
    if (c.hook === 'onUse') return bumpStreak(c);
    return doDrain(h, c, {amt: amount(a, streakCount(c))});
  }});
  // 1233: 累计使用次数（非连续 moveStreak）在 onUse 累加；afterAttack 按累计次数计算百分比吸血。
  const defs = new Map([
    [837, streakDef((a, n) => ({flat: Math.min(a[2], a[0] + (n - 1) * a[1])}))],
    [1233, {hooks: ['onUse', 'afterAttack'], apply(c, a) {
      c.self.traitState ??= {};
      const key = `se1233:uses:${c.move?.ID ?? 0}`;
      if (c.hook === 'onUse') {
        const rec = c.self.traitState[key] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        rec.n = (rec.n ?? 0) + 1;
        c.self.traitState[key] = rec;
        return true;
      }
      const uses = Math.max(1, c.self.traitState[key]?.n ?? 1);
      return doDrain(h, c, {amt: {pct: Math.min(a[2], a[0] + (uses - 1) * a[1])}});
    }}],
  ]);
  return {T, defs, conds: {clearedRound, clearedUp, foeStatus, noFoeStatus}};
}
