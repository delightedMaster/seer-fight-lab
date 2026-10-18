// Game skill SideEffect ids. Traits call the same apply() with their own hook.
import {STAT_KEYS, STAT_NAMES, healAmount, damageAmount, applyChanneledDamage, drainFrom, clearStageSign, addStage, hasStatUp} from './ops.mjs';
import {parseEffects} from './validation.mjs';
import {STATUS_INFLICT, STATUS_DEFS, tryInflictFromEffect, applyStatus} from '../statuses.mjs';

export const SKILL_EFFECTS = new Map();

function reg(id, def) {
  if (SKILL_EFFECTS.has(id)) throw Error(`技能效果 ${id} 重复注册`);
  SKILL_EFFECTS.set(id, def);
}

function healed(ctx, fighter, spec) {
  return ctx.heal(fighter, healAmount(fighter, spec, ctx.dealt));
}

function hurt(ctx, target, spec, channel) {
  return applyChanneledDamage(ctx, target, damageAmount(ctx.self, ctx.target, spec, ctx.dealt), channel);
}

reg(1, {hooks: ['afterAttack'], apply(ctx) {
  const n=healed(ctx, ctx.self, {ofDamage:50});
  ctx.log(`${ctx.self.name} 吸取恢复 ${n} 点体力`); return n>0;
}});

reg(2, {hooks: ['power'], apply(ctx) {
  if (ctx.target.hp < ctx.target.maxHp / 2) {ctx.power *= 2; return true;} return false;
}});

reg(3, {hooks: ['afterAttack'], apply(ctx) {
  const changed=clearStageSign(ctx.self, 'down');
  ctx.log(`${ctx.self.name} 的能力下降被清除`); return changed;
}});

function applyStage(ctx, args, id) {
  if (!(ctx.random() * 100 < args[1])) return false;
  const fighter = id === 4 ? ctx.self : ctx.target;
  const delta = args[2];
  const blocked = !ctx.canStage(fighter, delta) || (delta < 0 && ctx.blocksStatDown?.(fighter));
  if (blocked) {
    ctx.log(`${fighter.name} 免疫能力下降，${STAT_NAMES[args[0]]}变化未生效`);
    return false;
  }
  const key = STAT_KEYS[args[0]];
  const previous=fighter.stages[key];
  const value = addStage(fighter, key, delta);
  ctx.log(`${fighter.name} ${STAT_NAMES[args[0]]}等级变为 ${value}`); return value!==previous;
}
reg(4, {hooks: ['afterAttack'], apply(ctx, args) { return applyStage(ctx, args, 4); }});
reg(5, {hooks: ['afterAttack'], apply(ctx, args) { return applyStage(ctx, args, 5); }});

reg(6, {hooks: ['afterAttack'], apply(ctx, args) {
  const n = applyChanneledDamage(ctx, ctx.self, damageAmount(ctx.self, ctx.target, {fractionOfDamage: args[0]}, ctx.dealt), 'direct');
  ctx.log(`${ctx.self.name} 受到 ${n} 点反伤`); return n>0;
}});

reg(29, {hooks: ['afterAttack'], apply(ctx, args) {
  const n = hurt(ctx, ctx.target, {fixed: args[0]}, 'fixed');
  ctx.log(`${ctx.target.name} 受到 ${n} 点固定伤害`); return n>0;
}});

reg(30, {hooks: ['power'], apply(ctx) {
  if (ctx.turnIndex === 1) {ctx.power *= 2; return true;} return false;
}});

reg(33, {hooks: ['afterAttack'], apply(ctx) {
  const changed=clearStageSign(ctx.target, 'up');
  ctx.log(`${ctx.target.name} 的能力提升被清除`); return changed;
}});

reg(40, {hooks: ['power'], apply(ctx) {
  if (ctx.turnIndex === 0) {ctx.power *= 2; return true;} return false;
}});

reg(43, {hooks: ['afterAttack'], apply(ctx, args) {
  const n=healed(ctx, ctx.self, {fraction:args[0]});
  ctx.log(`${ctx.self.name} 恢复 ${n} 点体力`); return n>0;
}});

function applyInflict(ctx, effectId) {
  const spec = STATUS_INFLICT[effectId];
  const victim = spec.target === 'self' ? ctx.self : ctx.target;
  if (ctx.blocksStatus?.(victim, spec.statusId)) {
    ctx.log(`${victim.name} 免疫异常，${STATUS_DEFS[spec.statusId].name}未生效`);
    return {processed:true,succeeded:false,reason:'immune'};
  }
  return tryInflictFromEffect({id: effectId, args: ctx._args}, ctx.self, ctx.target, ctx.random, ctx.log);
}
for (const idText of Object.keys(STATUS_INFLICT)) {
  const effectId = Number(idText);
  reg(effectId, {hooks: ['afterAttack'], apply(ctx, args) {
    ctx._args = args;
    return applyInflict(ctx, effectId);
  }});
}

function applyRound(ctx, args, id) {
  ctx.self.effects = ctx.self.effects.filter(effect => effect.id !== id);
  const created = ctx.createRound(id, args);
  ctx.self.effects.push(created);
  ctx.log(`${ctx.self.name} 获得${ctx.describeRound(created)}`); return true;
}
for (const id of [44, 46, 47, 48, 49, 50, 821]) {
  reg(id, {hooks: ['afterAttack'], apply(ctx, args) { return applyRound(ctx, args, id); }});
}

reg(58, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantMustCrit(ctx.self, {turns: args[0]}); return true;
}});

function pinkLost(ctx, who, percent) {
  const n = hurt(ctx, ctx.target, {percentLost: percent, of: who}, 'percent');
  ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（已损失体力）`); return n>0;
}
reg(436, {hooks: ['afterAttack'], apply(ctx, args) { return pinkLost(ctx, 'self', args[0]); }});
reg(514, {hooks: ['afterAttack'], apply(ctx, args) { return pinkLost(ctx, 'target', args[0]); }});
reg(1844, {hooks: ['afterAttack'], apply(ctx, args) { return pinkLost(ctx, 'target', args[0]); }});

reg(570, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantAttackImmune(ctx.self, {hits: args[0]}); return true;
}});

reg(831, {hooks: ['afterAttack'], apply(ctx, args) {
  const n = hurt(ctx, ctx.target, {percentMax: args[0], of: 'self'}, 'percent');
  ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（最大体力）`); return n>0;
}});

reg(847, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.addShield(ctx.self, args[0]); return true;
}});

reg(906, {hooks: ['afterAttack'], apply(ctx, args) {
  if (args[1] || args[2] !== args[0]) {
    ctx.log('实验限制：效果 906 的连续提升未结算，仅用基础百分比', {kind: 'limitation', side: ctx.side, moveId: ctx.move?.ID});
  }
  const n = hurt(ctx, ctx.target, {percentMax: args[0], of: 'target'}, 'percent');
  ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（最大体力）`); return n>0;
}});

reg(972, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.self.hp < ctx.target.hp) {ctx.grantAttackDamageImmune(ctx.self, {hits: args[0]}); return true;}
  else ctx.log(`${ctx.self.name} 体力不低于对手，免疫攻击伤害未生效`); return false;
}});

reg(1204, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantMustCrit(ctx.self, {hits: args[0]}); return true;
}});

reg(1315, {hooks: [], critChance(args) { return args[0] / 100; }, apply(ctx, args) {
  const rate = args[0] / 100;
  ctx.extraCritRate = ctx.extraCritRate == null ? rate : Math.max(ctx.extraCritRate, rate); return true;
}});

reg(1342, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.addBarrier(ctx.self, args[0]); return true;
}});

reg(1528, {hooks: ['afterAttack'], apply(ctx, args) {
  const n = hurt(ctx, ctx.target, {fixed: args[0]}, 'trueDamage');
  ctx.log(`${ctx.target.name} 受到 ${n} 点真实伤害`); return n>0;
}});

reg(1568, {hooks: ['afterAttack'], ignoreShield: true, apply(ctx) {
  ctx.ignoreShield=true;
  ctx.log(`${ctx.self.name} 的攻击无视护盾`); return true;
}});

function clearRounds(ctx, args, id) {
  const result = ctx.clearRound(ctx.target);
  if (result.blocked) ctx.log(`${ctx.target.name} 的回合类效果受保护，消除失败`);
  else if (result.cleared === 0) ctx.log(`${ctx.target.name} 没有可消除的回合类效果`);
  else {
    ctx.log(`${ctx.target.name} 的 ${result.cleared} 个回合类效果被消除`);
    if (id === 856) ctx.log(`${ctx.self.name} 因消除成功恢复 ${healed(ctx, ctx.self, {fraction: args[0]})} 点体力`);
  }
  return result.cleared>0;
}
reg(180, {hooks: ['afterAttack'], apply(ctx, args) { return clearRounds(ctx, args, 180); }});
reg(856, {hooks: ['afterAttack'], apply(ctx, args) { return clearRounds(ctx, args, 856); }});

reg(1989, {hooks: ['afterAttack'], apply(ctx) {
  const had=ctx.target.shield>0||ctx.target.barrier>0;
  ctx.clearShieldBarrier(ctx.target); return had;
}});

reg(2301, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantAttackImmune(ctx.self, {turns: args[0]}); return true;
}});

function logDrain(ctx, removed, gained) {
  ctx.log(`${ctx.self.name} 吸取 ${removed} 点体力，恢复 ${gained}`);
}

reg(102, {hooks: ['power'], apply(ctx) {
  if (ctx.target.statuses?.some(status => status.id === 5)) {ctx.power *= 2;return true;} return false;
}});

reg(466, {hooks: ['afterAttack'], apply(ctx, args) {
  const n=ctx.heal(ctx.self,args[0]);
  ctx.log(`${ctx.self.name} 恢复 ${n} 点体力`); return n>0;
}});

reg(471, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.turnIndex !== 0) return false;
  return applyRound(ctx, [args[0]], 48);
}});

reg(499, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.turnIndex !== 1) return false;
  ctx.self.nextPriority = Math.max(ctx.self.nextPriority || 0, args[0]);
  ctx.log(`${ctx.self.name} 下回合技能先制 +${args[0]}`); return true;
}});

reg(505, {hooks: ['afterAttack'], apply(ctx, args) {
  if (!ctx.crit) return false;
  const gained = ctx.heal(ctx.self, ctx.dealt * args[0] / 100);
  ctx.log(`${ctx.self.name} 因致命一击恢复 ${gained} 点体力`); return gained>0;
}});

reg(521, {hooks: ['afterAttack'], apply(ctx) {
  let changed = false;
  for (const key of STAT_KEYS) if (ctx.self.stages[key] < 0) {
    ctx.self.stages[key] = -ctx.self.stages[key];
    changed = true;
  }
  ctx.log(changed ? `${ctx.self.name} 的能力下降被反转` : `${ctx.self.name} 没有可反转的能力下降`); return changed;
}});

function pickSome(items, count, random) {
  const pool = items.slice();
  const n = Math.min(count, pool.length);
  const chosen = [];
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    const swap = pool[i]; pool[i] = pool[j]; pool[j] = swap;
    chosen.push(pool[i]);
  }
  return chosen;
}

reg(583, {hooks: ['afterAttack'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0) {
    ctx.log('实验限制：效果 583 对 BOSS 无效');
    return false;
  }
  const chosen = pickSome(ctx.target.moves, args[0], ctx.random);
  const changed=chosen.some(slot=>slot.pp>0);
  for (const slot of chosen) slot.pp = 0;
  ctx.log(`${ctx.target.name} 的 ${chosen.length} 个技能 PP 被归零`); return changed;
}});

reg(626, {hooks: ['afterAttack'], apply(ctx, args) {
  const chosen = pickSome(STAT_KEYS, args[0], ctx.random);
  if(args[1]<0&&(!ctx.canStage(ctx.self,args[1])||ctx.blocksStatDown?.(ctx.self)))return false;
  let changed=false; for (const key of chosen) {const before=ctx.self.stages[key];changed=addStage(ctx.self,key,args[1])!==before||changed;}
  ctx.log(`${ctx.self.name} 的 ${chosen.length} 项能力变化 ${args[1] > 0 ? '+' : ''}${args[1]}`); return changed;
}});

reg(691, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) {
    ctx.log('秒杀未触发');
    return false;
  }
  const n = applyChanneledDamage(ctx, ctx.target, ctx.target.hp, 'trueDamage');
  ctx.log(`${ctx.target.name} 被秒杀，失去 ${n} 点体力`); return n>0;
}});

reg(699, {hooks: ['afterAttack'], ignoreAttackImmune: true, apply(ctx) {
  ctx.ignoreAttackImmune=true;
  ctx.log(`${ctx.self.name} 的攻击无视攻击免疫`); return true;
}});

reg(846, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) {
    ctx.log('控制类异常未触发');
    return false;
  }
  const controls = Object.values(STATUS_DEFS).filter(def => def.control).map(def => def.id);
  let changed=false;
  for (const id of pickSome(controls, args[1], ctx.random)) {
    if (ctx.blocksStatus?.(ctx.target, id)) {
      ctx.log(`${ctx.target.name} 免疫异常，${STATUS_DEFS[id].name}未生效`);
      continue;
    }
    changed=applyStatus(ctx.target, id, null, ctx.log)||changed;
  }
  return changed;
}});

reg(870, {hooks: ['afterAttack'], apply(ctx, args) {
  const {removed, gained} = drainFrom(ctx, ctx.target, args[0]);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(963, {hooks: ['afterAttack'], apply(ctx, args) {
  if (!hasStatUp(ctx.self)) {
    ctx.log(`${ctx.self.name} 未处于能力提升，吸取未生效`);
    return false;
  }
  const {removed, gained} = drainFrom(ctx, ctx.target, ctx.target.maxHp / args[0]);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(977, {hooks: ['afterAttack'], apply(ctx, args) {
  let amount = ctx.target.maxHp / args[0];
  if (ctx.self.hp < ctx.self.maxHp / args[1]) amount *= 2;
  const {removed, gained} = drainFrom(ctx, ctx.target, amount);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1005, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = ctx.self.maxHp / args[0];
  const gained=ctx.heal(ctx.self, amount);
  ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  const n = applyChanneledDamage(ctx, ctx.target, amount, 'percent');
  ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（最大体力）`); return n>0 || gained>0;
}});

reg(1145, {hooks: ['afterAttack'], apply(ctx, args) {
  let changed=false;
  for (const fighter of [ctx.self, ctx.target]) {
    if(args[0]<0&&(!ctx.canStage(fighter,args[0])||ctx.blocksStatDown?.(fighter)))continue;
    for (const key of STAT_KEYS) {const before=fighter.stages[key];changed=addStage(fighter,key,args[0])!==before||changed;}
    ctx.log(`${fighter.name} 全属性变化 ${args[0] > 0 ? '+' : ''}${args[0]}`);
  }
  return changed;
}});

reg(1148, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = args[0] + Math.floor(ctx.random() * (args[1] - args[0] + 1));
  const {removed, gained} = drainFrom(ctx, ctx.target, amount);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1254, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.turnIndex !== 0) return false;
  return clearRounds(ctx, args, 180);
}});

reg(1925, {hooks: ['afterAttack'], apply(ctx, args) {
  const {removed, gained} = drainFrom(ctx, ctx.target, ctx.target.maxHp / args[0]);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1938, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.addShield(ctx.target, args[0]); return true;
}});

reg(2181, {hooks: ['afterAttack'], apply(ctx) {
  const had = ctx.self.statuses?.length ?? 0;
  ctx.self.statuses = [];
  ctx.log(had ? `${ctx.self.name} 解除了异常状态` : `${ctx.self.name} 没有可解除的异常状态`); return had>0;
}});

reg(2183, {hooks: ['outgoing'], apply(ctx, args) {
  if (hasStatUp(ctx.self)) {ctx.outgoingMul *= 1 + args[0] / 100;return true;} return false;
}});

export function applySkillHook(hook, effects, ctx) {
  for (const effect of effects) {
    const def = SKILL_EFFECTS.get(effect.id);
    if (!def) throw Error(`未注册技能效果 ${effect.id}`);
    if (def.hooks.includes(hook)) def.apply(ctx, effect.args);
  }
}

export function invokeSkillEffect(id, args, ctx) {
  const def = SKILL_EFFECTS.get(id);
  if (!def) throw Error(`未注册技能效果 ${id}`);
  parseEffects({SideEffect:[id],SideEffectArg:args});
  const applied=def.apply(ctx, args);
  return typeof applied==='object' && applied!==null ? applied : {processed:true,succeeded:typeof applied==='boolean'?applied:null,reason:applied===true?'applied':applied===false?'no-effect':'unreported'};
}

export function skillEffectIgnoresShield(effects) {
  return effects.some(effect => SKILL_EFFECTS.get(effect.id)?.ignoreShield);
}

export function skillEffectIgnoresAttack(effects) {
  return effects.some(effect => SKILL_EFFECTS.get(effect.id)?.ignoreAttackImmune);
}

export function skillCritChance(effects) {
  let extra = null;
  for (const effect of effects) {
    const read = SKILL_EFFECTS.get(effect.id)?.critChance;
    if (!read) continue;
    const rate = read(effect.args);
    extra = extra == null ? rate : Math.max(extra, rate);
  }
  return extra;
}

