// Generic trait actions. Skill effects with the same math call effects/ops.mjs too.
import {healAmount, damageAmount, applyChanneledDamage, drainFrom, clearStageSign, addStage, resolveStageKey, STAT_KEYS, STAT_NAMES} from '../effects/ops.mjs';
import {applyStatus, STATUS_DEFS, hasStatusImmunity} from '../statuses.mjs';

function who(ctx, target) {
  if (target === 'foe') return ctx.foe;
  return ctx.self;
}

function statusId(value) {
  if (typeof value === 'number') return value;
  const found = Object.values(STATUS_DEFS).find(def => def.name === value);
  if (!found) throw Error(`未知异常 ${value}`);
  return found.id;
}

export const PRIMITIVES = {
  mulOutgoing(node, ctx) {
    const factor = 1 + node.pct / 100;
    ctx.outgoingMul *= factor;
    if (factor !== 1 && !ctx.approx) ctx.log?.(`特性：造成的伤害 ×${factor}`);
    return factor !== 1;
  },
  mulIncoming(node, ctx) {
    const factor = 1 + node.pct / 100;
    ctx.incomingMul *= factor;
    if (factor !== 1 && !ctx.approx) ctx.log?.(`特性：受到的伤害 ×${factor}`);
    return factor !== 1;
  },
  addPriority(node, ctx) {
    ctx.priorityAdd += node.n;
    return node.n !== 0;
  },
  heal(node, ctx) {
    const fighter = who(ctx, node.target);
    const amount = healAmount(fighter, node, ctx.dealt ?? 0);
    if (ctx.approx) {
      const gained = Math.max(0, Math.floor(amount));
      ctx.healTotal = (ctx.healTotal ?? 0) + gained;
      return gained > 0;
    }
    const gained = ctx.heal(fighter, amount);
    if (gained) ctx.log(`${fighter.name} 因特性恢复 ${gained} 点体力`);
    return gained > 0;
  },
  inflict(node, ctx) {
    if (ctx.approx) return false;
    const chance = node.chance ?? 100;
    if (chance <= 0) return false;
    if (chance < 100 && ctx.random() * 100 >= chance) return false;
    const victim = who(ctx, node.target ?? 'foe');
    const id = statusId(node.status);
    if (ctx.blocksStatus?.(victim, id) || hasStatusImmunity(victim)) {
      ctx.log(`${victim.name} 免疫异常，${STATUS_DEFS[id].name}未生效`);
      return false;
    }
    const source = victim === ctx.self ? ctx.foe : ctx.self;
    return applyStatus(victim, id, node.turns ?? null, ctx.log, source);
  },
  immuneStatus() {
    return false;
  },
  stage(node, ctx) {
    if (ctx.approx) return false;
    const fighter = who(ctx, node.target);
    const keys = resolveStageKey(node.stat);
    if (node.delta < 0 && (!ctx.canStage(fighter, node.delta) || ctx.blocksStatDown?.(fighter))) {
      ctx.log(`${fighter.name} 免疫能力下降，特性未生效`);
      return false;
    }
    for (const key of keys) addStage(fighter, key, node.delta);
    const label = keys.map(key => STAT_NAMES[STAT_KEYS.indexOf(key)]).join('、');
    ctx.log(`${fighter.name} 的${label}等级变化 ${node.delta > 0 ? '+' : ''}${node.delta}`);
    return true;
  },
  dealDamage(node, ctx) {
    if (ctx.approx) return false;
    const target = who(ctx, node.target ?? 'foe');
    const spec = {};
    if (node.fixed != null) spec.fixed = node.fixed;
    else if (node.percentMax != null) spec.percentMax = node.percentMax;
    else spec.ofDamage = node.ofDamage;
    const channel = node.channel === 'trueDamage' ? 'trueDamage' : node.channel === 'direct' ? 'direct' : 'fixed';
    const n = applyChanneledDamage(ctx, target, damageAmount(ctx.self, target, spec, ctx.dealt ?? 0), channel === 'fixed' && node.percentMax != null ? 'percent' : channel);
    if (n) ctx.log(`${target.name} 受到特性造成的 ${n} 点伤害`);
    return n > 0;
  },
  drain(node, ctx) {
    if (ctx.approx) return false;
    const amount = node.flat != null ? node.flat : ctx.foe.maxHp / node.fraction;
    const {removed, gained} = drainFrom(ctx, ctx.foe, amount);
    if (removed || gained) ctx.log(`${ctx.self.name} 吸取 ${removed} 点体力，恢复 ${gained}`);
    return removed > 0 || gained > 0;
  },
  clearEffect(node, ctx) {
    if (ctx.approx) return false;
    const fighter = who(ctx, node.target);
    let changed = false;
    if (node.what === 'statUp') changed = clearStageSign(fighter, 'up');
    else if (node.what === 'statDown') changed = clearStageSign(fighter, 'down');
    else if (node.what === 'status') {
      changed = (fighter.statuses?.length ?? 0) > 0;
      fighter.statuses = [];
    } else if (node.what === 'turnEffect') {
      const result = ctx.clearRound(fighter);
      changed = result.cleared > 0;
    } else if (node.what === 'shield') {
      changed = fighter.shield > 0;
      fighter.shield = 0;
    } else if (node.what === 'barrier') {
      changed = fighter.barrier > 0;
      fighter.barrier = 0;
    } else throw Error(`清除项无效：${node.what}`);
    const clearedName = {statUp:'能力提升', statDown:'能力下降', status:'异常状态', turnEffect:'回合类效果', shield:'护盾', barrier:'护罩'}[node.what];
    if (changed) ctx.log(`${fighter.name} 的${clearedName}被特性清除`);
    return changed;
  },
  mustCrit(node, ctx) {
    if (ctx.approx) return false;
    const chance = node.chancePercent;
    ctx.mustCritChance = ctx.mustCritChance == null ? chance : Math.max(ctx.mustCritChance, chance);
    return true;
  },
  shield(node, ctx) {
    if (ctx.approx) return false;
    ctx.addShield(ctx.self, node.points);
    return node.points > 0;
  },
};

export function knownPrimitive(op) {
  return Object.prototype.hasOwnProperty.call(PRIMITIVES, op);
}

export function statKeyList() {
  return STAT_KEYS;
}
