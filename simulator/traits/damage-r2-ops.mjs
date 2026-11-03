// Batch 29 r2 (damage souls): primitives and predicates for crit damage, defence ignore, power floors, PP refund,
// per-round damage taken, damage-vs-foe-HP comparison and percent panel bonuses.
// Registered into PRIMITIVES / PREDICATES by install*; validators are called from primitives.mjs / predicates.mjs.

const COMPARE = {lt: (a, b) => a < b, gt: (a, b) => a > b};
const stageMul = n => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));

// HP the holder has lost in this round (engine loseHp writes roundDmg = {r, n}).
export function roundDamageOf(fighter, round) {
  const rec = fighter?.roundDmg;
  return rec && rec.r === round ? rec.n : 0;
}

// Sum of the defence and special defence after stage multipliers (双防值之和).
export function bothDefenseValue(fighter) {
  return fighter.stats.def * stageMul(fighter.stages?.def ?? 0) + fighter.stats.spDef * stageMul(fighter.stages?.spDef ?? 0);
}

export const PANEL_PCT_OP = 'permanentStatPct';

export function installDamageR2Primitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // modifyOutgoing (holder, on the strike): crit damage multiplier is 200% plus this many points.
    critDamage(node, ctx) {
      if (ctx.approx) return false;
      ctx.critDamagePct = (ctx.critDamagePct ?? 0) + node.pct;
      return node.pct !== 0;
    },
    // modifyOutgoing (holder, on the strike): the foe's defence stat is reduced by this percent for the strike.
    ignoreFoeDef(node, ctx) {
      ctx.defIgnorePct = (ctx.defIgnorePct ?? 0) + node.pct;
      return node.pct !== 0;
    },
    // modifyOutgoing: the move's power is raised to at least `value` (never lowered).
    powerAtLeast(node, ctx) {
      if ((ctx.power ?? 0) >= node.value) return false;
      ctx.power = node.value;
      return true;
    },
    // skillCast (holder, right after PP is paid): refunds the PP this use paid, with a chance.
    refundPP(node, ctx) {
      if (ctx.approx) return false;
      const chance = node.chance ?? 100;
      if (chance < 100 && ctx.random() * 100 >= chance) return false;
      const paid = ctx.ppPaid ?? 0;
      const slot = ctx.self.moves?.find(s => s.id === ctx.move?.ID);
      if (paid <= 0 || !slot) return false;
      const before = slot.pp;
      slot.pp = Math.min(slot.maxPp ?? before + paid, before + paid);
      if (slot.pp !== before) ctx.log?.(`${ctx.self.name} 的「${ctx.move.Name}」未消耗 PP`);
      return slot.pp !== before;
    },
    // Panel (passive, applied at battle start by applyPermanentStats): raises the listed stats by a percent.
    [PANEL_PCT_OP]() { return false; },
  });
}

export function installDamageR2Predicates(PREDICATES) {
  Object.assign(PREDICATES, {
    moveType(node, ctx) { return ctx.move?.Type === node.value; },
    moveName(node, ctx) { return ctx.move?.Name === node.value; },
    // Damage of this strike against the foe's HP before the strike (fraction = divisor of that HP).
    // Approximations read the expected strike (attackDealt) that strategy.mjs passes for afterAttack.
    dealtVsFoeHp(node, ctx) {
      if (ctx.targetHpBefore == null) return false;
      const dealt = ctx.approx ? (ctx.attackDealt ?? 0) : (ctx.dealt ?? 0);
      return COMPARE[node.compare ?? 'lt'](dealt, ctx.targetHpBefore / node.fraction);
    },
    // HP the holder has lost in this round (all sources, after shields). Checked at turn end.
    roundDamageTaken(node, ctx) {
      const round = ctx.state?.round ?? ctx.round ?? 0;
      return COMPARE[node.compare ?? 'lt'](roundDamageOf(ctx.self, round), node.value);
    },
  });
}

export function validateDamageR2Primitive(node) {
  const finite = (n, min = -Infinity, max = Infinity) => { if (!Number.isFinite(n) || n < min || n > max) throw Error('魂印参数无效'); };
  switch (node.op) {
    case 'critDamage': finite(node.pct, 0); break;
    case 'ignoreFoeDef': finite(node.pct, 0, 100); break;
    case 'powerAtLeast': finite(node.value, 0); break;
    case 'refundPP': if (node.chance != null) finite(node.chance, Number.MIN_VALUE, 100); break;
    case PANEL_PCT_OP: {
      // Percent panel bonuses never touch HP (only the attack and defence panel values are multiplied).
      const keys = ['atk', 'def', 'spAtk', 'spDef', 'spd'];
      if (!node.bonus || typeof node.bonus !== 'object' || !Object.keys(node.bonus).length) throw Error('常驻能力参数无效');
      for (const [k, v] of Object.entries(node.bonus)) { if (!keys.includes(k)) throw Error('常驻能力项无效'); finite(v, 1, 1000); }
      break;
    }
    default: break;
  }
}

export function validateDamageR2Predicate(node) {
  if (node.op === 'moveType' && (!Number.isInteger(node.value) || node.value < 1)) throw Error('招式属性条件无效');
  if (node.op === 'moveName' && (typeof node.value !== 'string' || !node.value)) throw Error('招式名称条件无效');
  if (node.op === 'dealtVsFoeHp') {
    if (!Number.isFinite(node.fraction) || node.fraction <= 0) throw Error('伤害条件分母无效');
    if (!Object.hasOwn(COMPARE, node.compare ?? 'lt')) throw Error('伤害条件比较符无效');
  }
  if (node.op === 'roundDamageTaken') {
    if (!Number.isFinite(node.value) || node.value < 0) throw Error('回合受伤条件阈值无效');
    if (!Object.hasOwn(COMPARE, node.compare ?? 'lt')) throw Error('回合受伤条件比较符无效');
  }
}
