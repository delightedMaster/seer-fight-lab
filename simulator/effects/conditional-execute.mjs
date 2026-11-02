// Batch 9: execute (秒杀 / 换血) and zero-power special damage (威力设定 / 固定伤害).
// Registered through conditional.mjs. Zero-power moves resolve through the normal battle loop:
// power-setting effects (61 / 70 / 118 / 604) set the power in the 'power' hook, so the normal formula runs;
// fixed-damage effects (423 / 1282 / 1673 floor) apply their own damage in afterAttack or miss.
import {stagedStatOf} from './ops.mjs';
import {bumpStreak, streakCount} from './conditional-heal.mjs';

// argument kinds as in conditional.mjs (c chance, t turns, n number, '' none)
export const EXECUTE_SHAPES = {
  36: 'c', 584: 'tc', 1318: 'cn', 1591: 'cn', 1673: 'cn', 773: '', 705: '', 529: '', 62: 't', 556: '', 1282: 'n',
  7: '', 61: '', 70: '', 118: 'nn', 604: 'nnnn', 423: '',
};

// Spec ops that run from the registry's aura loops (skill-gated / turn-gated / on dealt damage), not from afterAttack.
export const EXECUTE_SPEC_OPS = new Set(['executeOnHit', 'delayedKill']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Aura interpreter: 584 (an attack that lands rolls the kill chance) and 62 (the foe dies at round `at` if the holder is alive). */
export function runExecuteSpec(h, spec, ctx) {
  if (spec.op === 'delayedKill') {
    if (ctx.round < spec.at || ctx.target.hp <= 0) return;
    ctx.log(`${ctx.self.name} 的延迟秒杀生效`);
    h.kill(ctx);
    ctx.log(`${ctx.target.name} 被秒杀`);
    return;
  }
  if (ctx.target.hp <= 0 || spec.born === ctx.round) return;
  if (!(ctx.random() * 100 < spec.chance)) return;
  h.kill(ctx);
  ctx.log(`${ctx.target.name} 被秒杀`);
}

/** 互换当前体力: each side takes the other's current HP, clamped to its own max HP. */
function swapHp(c) {
  const mine = c.self.hp, theirs = c.target.hp;
  if (mine <= 0 || theirs <= 0 || mine === theirs) return false;
  c.self.hp = Math.min(theirs, c.self.maxHp);
  c.target.hp = Math.min(mine, c.target.maxHp);
  c.log(`${c.self.name} 与 ${c.target.name} 互换体力`);
  return true;
}

/** 体力百分比对调: each side takes the other's HP percentage of its own max HP (at least 1 HP while alive). */
function swapPercent(c) {
  const mine = c.self.hp, theirs = c.target.hp;
  if (mine <= 0 || theirs <= 0) return false;
  const newSelf = clamp(Math.floor(theirs * c.self.maxHp / c.target.maxHp), 1, c.self.maxHp);
  const newFoe = clamp(Math.floor(mine * c.target.maxHp / c.self.maxHp), 1, c.target.maxHp);
  if (newSelf === mine && newFoe === theirs) return false;
  c.self.hp = newSelf;
  c.target.hp = newFoe;
  c.log(`${c.self.name} 与 ${c.target.name} 的体力百分比对调`);
  return true;
}

export function buildConditionalExecute(h) {
  const roll = (c, pct) => c.random() * 100 < pct;
  const foeAlive = c => c.target.hp > 0;
  const killFoe = c => {
    const n = h.kill(c);
    c.log(`${c.target.name} 被秒杀，失去 ${n} 点体力`);
    return n > 0;
  };
  // "X% 秒杀对手，未触发则 …": the kill roll decides, the alternative runs when it fails.
  const killOr = (pct, alt) => (c, a) => {
    if (!foeAlive(c)) return false;
    if (roll(c, pct(a))) return killFoe(c);
    c.log('秒杀未触发');
    return alt(c, a);
  };
  const power = fn => ({hooks: ['power'], apply(c, a) { c.power = fn(c, a); return true; }});
  const defs = new Map();

  // 36: 命中时 X% 秒杀
  defs.set(36, {hooks: ['afterAttack'], apply(c, a) {
    if (!foeAlive(c)) return false;
    if (!roll(c, a[0])) { c.log('秒杀未触发'); return false; }
    return killFoe(c);
  }});
  // 1318: X% 秒杀，未触发则对手全属性 -Y
  defs.set(1318, {hooks: ['afterAttack'], apply: killOr(a => a[0], (c, a) => h.buffAll(c, -a[1], c.target))});
  // 1591: X% 秒杀，未触发则自身全属性 +Y
  defs.set(1591, {hooks: ['afterAttack'], apply: killOr(a => a[0], (c, a) => h.buffAll(c, a[1], c.self))});
  // 1673: 命中后 X% 秒杀，未触发则造成的伤害不少于 Y（补足差值，按固定伤害结算）
  defs.set(1673, {hooks: ['afterAttack'], apply: killOr(a => a[0], (c, a) => {
    const top = a[1] - c.dealt;
    if (top <= 0) return false;
    const n = h.hurt(c, c.target, {fixed: top}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害（伤害不少于 ${a[1]}）`);
    return n > 0;
  })});
  // 584: N 回合内自身攻击技能命中时附带 X% 秒杀（下一回合起，见 procDealtAuras）
  defs.set(584, {hooks: ['afterAttack'], label: '攻击附加秒杀', apply(c, a, _k, id) {
    h.grantTurn(c.self, 584, a[0] + 1, {spec: {op: 'executeOnHit', chance: a[1], born: c.round}});
    h.announceTurn(c, c.self, 584, a[0], true);
    return true;
  }});
  // 62: N 回合后，若对方没有将自己击败，则对方死亡（自身先被击败时取消，见 beginRoundAuras）
  defs.set(62, {hooks: ['afterAttack'], label: '延迟秒杀', apply(c, a) {
    h.grantTurn(c.self, 62, a[0] + 1, {gate: 'turn', born: c.round, spec: {op: 'delayedKill', at: c.round + a[0]}});
    h.announceTurn(c, c.self, 62, a[0], true);
    return true;
  }});
  // 773 / 705 / 529: HP swaps
  defs.set(773, {hooks: ['afterAttack'], apply: (c) => (c.self.hp < c.target.hp ? swapHp(c) : false)});
  defs.set(705, {hooks: ['afterAttack'], apply: swapHp});
  defs.set(529, {hooks: ['afterAttack'], apply: swapPercent});
  // 556: 命中后自身体力降为 1
  defs.set(556, {hooks: ['afterAttack'], apply(c) {
    if (c.self.hp <= 1) return false;
    c.self.hp = 1;
    c.log(`${c.self.name} 的体力降为 1`);
    return true;
  }});
  // 1282: 命中后对手受到 X 点固定伤害；未命中则自身死亡（miss hook）
  defs.set(1282, {hooks: ['afterAttack', 'miss'], apply(c, a) {
    if (c.hook === 'miss') {
      if (c.self.hp <= 0) return false;
      c.log(`${c.self.name} 未命中，自身死亡`);
      c.damage(c.self, c.self.hp);
      return true;
    }
    if (!foeAlive(c)) return false;
    const n = h.hurt(c, c.target, {fixed: a[0]}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  }});
  // 7: 对方体力高于自己时才能命中（accuracy hook 强制未命中），命中后将对方体力减到与自己相同
  defs.set(7, {hooks: ['accuracy', 'afterAttack'], apply(c) {
    if (c.hook === 'accuracy') {
      if (c.target.hp > c.self.hp) return false;
      c.mustMiss = true;
      return true;
    }
    if (c.target.hp <= c.self.hp) return false;
    const n = c.damage(c.target, c.target.hp - c.self.hp);
    c.log(`${c.target.name} 的体力减到与 ${c.self.name} 相同（减少 ${n} 点）`);
    return n > 0;
  }});
  // 61 / 70 / 118: power is set before the formula; the formula runs with that power (zero-power move)
  defs.set(61, power(c => 50 + Math.floor(c.random() * 101)));
  defs.set(70, power(c => 150 + Math.floor(c.random() * 71)));
  defs.set(118, power((c, a) => a[0] + Math.floor(c.random() * (a[1] - a[0] + 1))));
  // 604: random power in [a0, a1]; each consecutive use of the same move adds a2, capped at a3 (effect 9 streak)
  defs.set(604, {hooks: ['onUse', 'power'], apply(c, a) {
    if (c.hook === 'onUse') return bumpStreak(c);
    const base = a[0] + Math.floor(c.random() * (a[1] - a[0] + 1));
    c.power = Math.min(a[3], base + (streakCount(c) - 1) * a[2]);
    return true;
  }});
  // 423: 直接造成等同于对手防御值的固定伤害（物理用防御，特殊用特防）
  defs.set(423, {hooks: ['afterAttack'], apply(c) {
    if (!foeAlive(c)) return false;
    const amount = Math.floor(stagedStatOf(c.target, c.move.Category === 2 ? 'spDef' : 'def'));
    const n = h.hurt(c, c.target, {fixed: amount}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  }});
  return defs;
}
