// Batch 2: conditional damage (fixed / percent damage with 天敌, HP, streak and self-stat conditions).
// Registered through conditional.mjs (single registration path). Same argument-kind letters as SHAPES.
// Streak counting reuses effect 9's moveStreak (bumped on 'onUse', read after the attack or in the power hook).
import {bumpStreak, streakCount} from './conditional-heal.mjs';
import {stagedStatOf, applyOutgoingAmp, GAME_STAT_KEYS} from './ops.mjs';
import {registerStayStateKeys} from '../traits/spirit-helpers.mjs';

registerStayStateKeys(['se1163:uses']);

export const DAMAGE_SHAPES = {
  428: 'n', 990: 'n', 422: 'p', 534: '', 943: 'p', 459: 'p', 593: 'bsp', 455: 'fn', 774: 'f', 728: 'f',
  1155: 'ppp', 411: 'ppp', 1072: 'ppp', 1163: 'ppp', 429: 'nnn', 497: 'nnn',
  645: 'ff', 132: '', 845: 'fp', 1652: 'fn', 1443: 'pp', 1360: 'p', 488: 'np', 567: '', 1252: 'fnfn',
  611: 'tn', 1004: 'tn',
};

// Skill-gated fixed damage (611 / 1004). The spec runs on later skill uses by the holder (procSkillAuras).
// 611 (下N回合) grants N+1 and does not run on the applying move; 1004 (N回合内) uses skillGate (runs at once).
export function runFixedAura(h, spec, c) {
  if (spec.attackOnly && ![1, 2].includes(c.move?.Category)) return false;
  const shouldDouble = spec.dbl === 'selfLower' ? c.self.hp < c.target.hp : (spec.dbl && c.self.hp > c.target.hp);
  const amount = shouldDouble ? spec.a * 2 : spec.a;
  const channel = spec.channel === 'percent' ? 'percent' : 'fixed';
  const n = channel === 'percent'
    ? h.hurt(c, c.target, {percentMax: amount, of: 'target'}, 'percent')
    : h.hurt(c, c.target, {fixed: amount}, 'fixed');
  c.log(`${c.target.name} 受到 ${n} 点${channel === 'percent' ? '百分比' : '固定'}伤害`);
  return n > 0;
}

export function buildConditionalDamage(h, k) {
  const {clearedRound} = k;
  const A = i => (c, a) => a[i];
  const always = () => true;
  const foeCounter = c => c.foeCounters === true;
  const selfHigher = c => c.self.hp > c.target.hp;
  const selfLower = c => c.self.hp < c.target.hp;
  const lostHp = c => c.self.maxHp - c.self.hp;

  const fixed = amount => (c, a) => {
    const n = h.hurt(c, c.target, {fixed: amount(c, a)}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  };
  const pink = amount => (c, a) => {
    const n = h.applyPink(c, c.target, amount(c, a));
    c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
    return n > 0;
  };
  const defSum = fighter => stagedStatOf(fighter, 'def') + stagedStatOf(fighter, 'spDef');
  // Streak value: base + step per consecutive use, capped. The first use gets the base value.
  const ramp = (a, n) => Math.min(a[2], a[0] + (n - 1) * a[1]);

  // Plain afterAttack effects: [condition, action].
  const AFTER = {
    428: [foeCounter, fixed(A(0))],
    990: [clearedRound, fixed(A(0))],
    422: [always, fixed((c, a) => c.dealt * a[0] / 100)],
    534: [always, pink(c => defSum(c.self) * 10 / 100)],
    943: [always, pink((c, a) => defSum(c.self) * a[0] / 100)],
    459: [always, pink((c, a) => stagedStatOf(c.target, 'def') * a[0] / 100)],
    593: [always, pink((c, a) => stagedStatOf(a[0] === 0 ? c.self : c.target, GAME_STAT_KEYS[a[1]]) * a[2] / 100)],
    455: [always, fixed((c, a) => Math.floor(lostHp(c) / a[0]) * a[1])],
    774: [selfHigher, pink((c, a) => c.target.maxHp / a[0])],
  };
  // Escalating effects: a per-use value read from the streak counter (n = consecutive uses of this move).
  // 1155 / 411 / 1072 / 1163 ramp a percentage (a = [base%, step%, cap%]); 429 / 497 ramp flat damage.
  const STREAK = {
    1155: ['pink', (c, a, n) => c.self.maxHp * ramp(a, n) / 100],
    411: ['pink', (c, a, n) => c.target.hp * ramp(a, n) / 100],
    1072: ['pink', (c, a, n) => c.self.hp * ramp(a, n) / 100],
    429: ['fixed', (c, a, n) => ramp(a, n)],
    497: ['fixed', (c, a, n) => ramp(a, n) * (foeCounter(c) ? 2 : 1)],
  };

  const defs = new Map();
  // SE#1163: 累计在场使用次数（切招不重置，离场通过 stay 清理），按纯面板特攻+速度之和的百分比于技效时点造粉伤
  defs.set(1163, {
    hooks: ['onUse', 'skillEffect'],
    apply(c, a) {
      c.self.traitState ??= {};
      const key = 'se1163:uses';
      if (c.hook === 'onUse') {
        const rec = c.self.traitState[key] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        rec.n = (rec.n ?? 0) + 1;
        c.self.traitState[key] = rec;
        return true;
      }
      const uses = Math.max(1, c.self.traitState[key]?.n ?? 1);
      const panelSum = (c.self.stats?.spAtk ?? 0) + (c.self.stats?.spd ?? 0);
      const amt = panelSum * ramp(a, uses) / 100;
      const n = h.applyPink(c, c.target, amt);
      c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
      return n > 0;
    },
  });
  for (const [idText, [cond, act]] of Object.entries(AFTER)) {
    const id = Number(idText);
    defs.set(id, {hooks: [id === 990 ? 'skillEffect' : 'afterAttack'], apply(c, a) { return cond(c, a) && act(c, a); }});
  }
  // Streak effects need the 'onUse' bump before their own hook reads the counter.
  for (const [idText, [kind, amount]] of Object.entries(STREAK)) {
    const act = kind === 'pink' ? pink : fixed;
    const run = act((c, a) => amount(c, a, streakCount(c)));
    defs.set(Number(idText), {hooks: ['onUse', 'afterAttack'], apply(c, a) {
      if (c.hook === 'onUse') return bumpStreak(c);
      return run(c, a);
    }});
  }

  // Power hook (runs before outgoing multipliers, on the strike context).
  const POW = {
    132: [selfLower, c => { c.power *= 2; return true; }],
    845: [(c, a) => c.self.hp > c.self.maxHp / a[0], (c, a) => { c.power *= 1 + a[1] / 100; return true; }],
    1652: [always, (c, a) => {
      const steps = Math.floor((lostHp(c) / c.self.maxHp * 100) / a[0]);
      if (steps <= 0) return false;
      c.power += steps * a[1];
      return true;
    }],
  };
  for (const [idText, [cond, act]] of Object.entries(POW)) {
    defs.set(Number(idText), {hooks: ['power'], apply(c, a) { return cond(c, a) && act(c, a); }});
  }
  // 645: 伪变威力（低体力时额外乘算增伤，不触发 variablePower，保留常规 AMP 与威力宝石）
  defs.set(645, {hooks: ['outgoing'], label: '低血额外增伤', apply(c, a) {
    if (!(c.self.hp < c.self.maxHp / a[0])) return false;
    return applyOutgoingAmp(c, (a[1] - 1) * 100, { extra: true });
  }});
  // 1443: consecutive-use power ramp (streak bumped on 'onUse').
  defs.set(1443, {hooks: ['onUse', 'power'], apply(c, a) {
    if (c.hook === 'onUse') return bumpStreak(c);
    const pct = Math.min(a[1], a[0] * (streakCount(c) - 1));
    if (pct <= 0) return false;
    c.power *= 1 + pct / 100;
    return true;
  }});

  // Outgoing damage boosts (AMP phase, additive percentage).
  const OUT = {
    1360: [selfHigher, (c, a) => a[0]],
    488: [(c, a) => c.target.hp < a[0], (c, a) => a[1]],
    567: [foeCounter, () => 100],
  };
  for (const [idText, [cond, pct]] of Object.entries(OUT)) {
    defs.set(Number(idText), {hooks: ['outgoing'], apply(c, a) {
      if (!cond(c, a)) return false;
      return applyOutgoingAmp(c, pct(c, a));
    }});
  }
  defs.set(1252, {hooks: ['outgoing'], apply(c, a) {
    const ratio = c.self.hp / c.self.maxHp;
    const hit2 = ratio < 1 / a[2];
    const hit1 = ratio < 1 / a[0];
    let mul = null;
    if (hit2 && (!hit1 || a[2] >= a[0])) mul = a[3];
    else if (hit1) mul = a[1];
    if (mul == null || mul <= 1) return false;
    return applyOutgoingAmp(c, (mul - 1) * 100);
  }});
  defs.set(728, {hooks: ['afterAttack'], apply(c, a) {
    if (c.target.hp <= 0) return false;
    h.queueTurnEnd(c.self, 728, {op: 'turnEndCut', denom: a[0]});
    return true;
  }});

  // Skill-gated fixed damage for N rounds after the applying move (the applying move does not trigger it).
  const skillFixedAura = (spec, label) => {
    const act = (c, a, _k, id) => {
      h.grantTurn(c.self, id, a[0] + 1, {gate: 'skill', born: c.round, spec: spec(a)});
      h.announceTurn(c, c.self, id, a[0]);
      return true;
    };
    act.label = label;
    return act;
  };
  const auraDef = (id, act) => ({hooks: ['afterAttack'], label: act.label, apply(c, a) { return act(c, a, 1, id); }});
  defs.set(611, auraDef(611, skillFixedAura(a => ({op: 'fixedAura', a: a[1], attackOnly: true}), '攻击附加固定伤害')));
  // 1004: skillGate semantics (effect 57 convention): N turns, and it fires on the applying move too.
  defs.set(1004, {hooks: ['afterAttack'], label: '技能附加固定伤害', apply(c, a) {
    return h.skillGate(c, 1004, a[0], {op: 'fixedAura', a: a[1], dbl: 'selfHigher'});
  }});

  return defs;
}
