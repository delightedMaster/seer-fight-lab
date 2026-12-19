// Shared skill SideEffects retained from Batch 10B:
// - 817  (shared: 4808 / 4648): {0}回合内受到攻击则对手下回合受到的攻击伤害翻倍
// - 1327 (shared: 4125 / 4840): 造成的伤害低于{0}则吸取对手最大体力的1/{1}并为自身附加等量的护盾
// Exclusive Batch 10B SEs now live in `simulator/spirits/{4808,4125,4004}-*.mjs`.
import {applyChanneledDamage} from './ops.mjs';
import {isActiveEffect} from './spec-op-handlers.mjs';
import {RULE_CHANNELS, registerRule, queryRuleAny} from '../kernel/rule-center.mjs';
import {ensureTraitState as ensureTs} from '../traits/spirit-helpers.mjs';

export const META_BATCH10B_SHAPES = {
  817: 't',
  1327: 'nf',
};

function grantTurnEffect(h, fighter, id, turns, extra = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, extra);
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects = fighter.effects.filter(e => e.id !== id);
  fighter.effects.push({
    id,
    kind: 'turn',
    turns,
    hits: extra.hits ?? null,
    shield: null,
    bind: extra.bind ?? 'self',
    ...extra,
  });
  return fighter.effects[fighter.effects.length - 1];
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return {removed: 0, gained: 0};
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = typeof c.damage === 'function'
    ? applyChanneledDamage(c, target, amt, 'percent')
    : Math.min(target.hp, amt);
  if (typeof c.damage !== 'function') target.hp = Math.max(0, target.hp - removed);
  const gained = typeof c.heal === 'function' ? c.heal(c.self, removed) : 0;
  c.log?.(`${c.self.name} 吸取了 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return {removed, gained};
}

function grantShieldOn(c, fighter, amount) {
  const n = Math.max(0, Math.floor(amount));
  if (!fighter || n <= 0) return 0;
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter })) {
    c.log?.(`${fighter.name} 处于禁盾状态，无法获得护盾`);
    return 0;
  }
  fighter.shield = (fighter.shield ?? 0) + n;
  c.log?.(`${fighter.name} 获得 ${n} 点护盾（当前 ${fighter.shield}）`);
  return n;
}

/** Effect 817 incoming damage multiplier on the marked opponent (next turn ×2). */
export function mixiuli817IncomingMul(defender, state) {
  const r = defender?.traitState?.mxRecvDoubleRound;
  return r != null && r === state?.round ? 2 : 1;
}

export function tryHandle817OnAttacked(defender, attacker, move, ctx) {
  if (!defender || !move || ![1, 2].includes(Number(move.Category))) return false;
  const fx = (defender.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'mxHitDoubleNextTurn');
  if (!fx || !attacker) return false;
  const round = ctx?.state?.round ?? ctx?.round ?? 0;
  ensureTs(attacker).mxRecvDoubleRound = round + 1;
  ctx?.log?.(`${defender.name ?? '防御方'} 触发「不语子猫」，${attacker.name} 下回合受到的攻击伤害翻倍`);
  return true;
}

export function buildMetaBatch10B(h) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});

  return {
    // 817: {0}回合内受到攻击则对手下回合受到的伤害翻倍
    817: after((c, a) => {
      grantTurnEffect(h, c.self, 817, a[0], {spec: {op: 'mxHitDoubleNextTurn'}});
      c.log?.(`${c.self.name} ${a[0]} 回合内受到攻击则对手下回合受到的攻击伤害翻倍`);
      return true;
    }, '受击令对手下回合受攻翻倍'),

    // 1327: 造成的伤害低于{0}则吸取对手最大体力的1/{1}并为自身附加等量的护盾
    1327: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (!((c.dealt ?? 0) < a[0])) return false;
      const amt = Math.floor(c.target.maxHp / a[1]);
      if (amt <= 0) return false;
      drainPercent(h, c, c.target, amt);
      grantShieldOn(c, c.self, amt);
      return true;
    }),
  };
}

registerRule(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER, 'b10b:mixiuli817Incoming',
  ({ defender, state }) => mixiuli817IncomingMul(defender, state), { priority: 20 });
