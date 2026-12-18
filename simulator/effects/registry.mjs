// Game skill SideEffect ids. Traits call the same apply() with their own hook.
import {
  STAT_KEYS, STAT_NAMES, GAME_STAT_KEYS, gameStatKey, gameStatName, healAmount, damageAmount,
  applyChanneledDamage, applyChanneledDamageResult, clearFoeStatUps, clearStageSign, addStage, hasStatUp, hasStatDown, applyOutgoingAmp,
  clearMoveSlotsPp, gloryLayers, gloryNoConsumeFifth, gainGloryLayers,
} from './ops.mjs';
import {
  applyStageDeltas,
  applyStageDeltaAll,
  reverseStatDowns,
  stealStatUps,
} from '../kernel/stage-pipeline.mjs';
import {pickObservedStageKeys, reconcileObservedHpCondition} from '../kernel/observed-reconcile.mjs';
import {GEM_POWER_BONUS, GEM_NI_MING, GEM_JI_FENG, GEM_XUN_LEI, GEM_ZHEN_MU, GEM_MI_ZHOU, isGen2ControlGemEffect} from '../equipment/gems.mjs';
import {parseEffects, registerEffectShape, unregisterEffectShape} from './validation.mjs';
import {STATUS_INFLICT, STATUS_DEFS, CLIENT_STATUS_NAMES, tryInflictFromEffect, applyStatus, clearStatuses, engineStatusFromClient} from '../statuses.mjs';
import {buildConditional} from './conditional.mjs';
import {registerUncertaintyKind} from '../kernel/worldline.mjs';
import {runHealSpec} from './conditional-heal.mjs';
import {runHitSpec, putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {EXECUTE_SPEC_OPS, runExecuteSpec} from './conditional-execute.mjs';
import {runFixedAura} from './conditional-damage.mjs';
import {runStageSpec} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {runMetaBatch2SkillAura} from './meta-batch2b.mjs';
import {lianzhuLayers, applyStarEmperorBlessings, triggerTaoBenchLianzhu} from './meta-batch3b.mjs';
import {isBenchHpLockedByWuxin} from './meta-batch4b.mjs';
import {RANDOM_STATUS_IDS, countStatusSkillBlocks} from './meta-batch7a.mjs';
import {tryHandle1089OnFoeAttack} from './meta-batch12b.mjs';
import {SPEC_OP_PHASES, hasSpecOp, runRegisteredSpecOp} from '../kernel/spec-op-registry.mjs';
import {RULE_CHANNELS, runRuleHooks} from '../kernel/rule-center.mjs';
import {qilingIsBenchHpProtected} from '../traits/meta-ops-b10a.mjs';
import {isSishaGuilingActive} from '../traits/meta-ops-b11a.mjs';

export const SKILL_EFFECTS = new Map();

function reg(id, def) {
  if (SKILL_EFFECTS.has(id)) throw Error(`技能效果 ${id} 重复注册`);
  SKILL_EFFECTS.set(id, def);
}

function skillHealBlocked(fighter, ctx = null) {
  if (isSishaGuilingActive(ctx?.state)) return true;
  if ((fighter.effects || []).some(effect => (effect.spec?.op === 'healBlock' || effect.spec?.op === 'healBlockPunish' || (effect.spec?.op === 'healReduce' && (effect.spec.pct ?? 0) >= 100)) && !effect.delay && (effect.turns == null || effect.turns > 0))) return true;
  if ((ctx?.state?.boss ?? 0) === 0 && lianzhuLayers(fighter) > 0 && ctx?.state?.fighters?.some(f => f && f !== fighter && f.hp > 0 && f.monsterId === 4950)) return true;
  return false;
}

function checkHealBlockPunish(fighter, attemptedAmount, ctx = null) {
  if (!fighter?.effects?.length) return {blocked: false, punishDmg: 0, dealt: 0};
  const fx = fighter.effects.find(e => e && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healBlockPunish');
  if (!fx) return {blocked: false, punishDmg: 0, dealt: 0};
  const res = runRegisteredSpecOp(fx.spec, {
    ...(ctx || {}),
    self: fighter,
    fighter,
    amount: attemptedAmount,
  });
  return {
    blocked: true,
    punishDmg: res?.punishDmg ?? 0,
    dealt: res?.dealt ?? 0,
    denom: res?.denom ?? (fx.spec.denom ?? 3),
  };
}

function skillHeal(ctx, fighter, amount) {
  if (fighter === ctx.self) {
    if (isSishaGuilingActive(ctx?.state)) {
      ctx.log(`${fighter.name} 处于「四杀鬼囹」，无法恢复体力`);
      return 0;
    }
    const punish = checkHealBlockPunish(fighter, amount, ctx);
    if (punish.blocked) {
      ctx.log(`${fighter.name} 无法通过自身技能恢复体力`);
      return 0;
    }
    if (punish.scale != null && punish.scale < 1) {
      amount = Math.floor(amount * punish.scale);
    }
    if (skillHealBlocked(fighter, ctx)) {
      ctx.log(`${fighter.name} 无法通过自身技能恢复体力`);
      return 0;
    }
  }
  return ctx.heal(fighter, amount);
}

function healed(ctx, fighter, spec) {
  return skillHeal(ctx, fighter, healAmount(fighter, spec, ctx.dealt));
}

function skillDrain(ctx, target, amount, channel = 'percent') {
  const effectiveChannel = channel === 'fixed' || channel === 'percent' || channel === 'direct' ? channel : 'percent';
  const damageResult = applyChanneledDamageResult(ctx, target, amount, effectiveChannel);
  const removed = damageResult.hpLoss;
  // 《术语一览·一》吸血：恢复量与造成粉伤单独结算，不因对手免粉、护罩、减粉或抗性而削减恢复量
  const gained = skillHeal(ctx, ctx.self, Math.max(0, Math.floor(amount)));
  return {removed, gained, damageResult};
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

reg(3, {hooks: ['skillEffect'], apply(ctx) {
  const changed=clearStageSign(ctx.self, 'down');
  ctx.log(`${ctx.self.name} 的能力下降被清除`); return changed;
}});

function applyStage(ctx, args, id) {
  if (!(ctx.random() * 100 < args[1])) return false;
  const fighter = id === 4 ? ctx.self : ctx.target;
  const delta = args[2];
  const blocked = !ctx.canStage(fighter, delta) || (delta < 0 && ctx.blocksStatDown?.(fighter));
  if (blocked) {
    ctx.log(`${fighter.name} ${delta < 0 ? '免疫能力下降' : '无法进行能力提升'}，${gameStatName(args[0])}变化未生效`);
    return false;
  }
  const key = gameStatKey(args[0]);
  if (!key) return false;
  const previous=fighter.stages[key];
  const value = addStage(fighter, key, delta);
  ctx.log(`${fighter.name} ${gameStatName(args[0])}等级变为 ${value}`); return value!==previous;
}
// 4 / 5 / 585「技能使用成功时 N% 改变能力等级」：「使用」包括 miss 和被对手魂印无效（#34，用户确认），这两种情况也结算。
reg(4, {hooks: ['afterAttack', 'miss', 'voided'], apply(ctx, args) { return applyStage(ctx, args, 4); }});
reg(5, {hooks: ['afterAttack', 'miss', 'voided'], apply(ctx, args) { return applyStage(ctx, args, 5); }});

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

reg(33, {hooks: ['skillEffect'], apply(ctx) {
  const res = clearFoeStatUps(ctx, ctx.target);
  ctx.log(`${ctx.target.name} 的能力提升被清除`);
  return res.changed;
}});

reg(40, {hooks: ['power'], apply(ctx) {
  if (ctx.turnIndex === 0) {ctx.power *= 2; return true;} return false;
}});

reg(37, {hooks: ['power'], apply(ctx, args) {
  if (ctx.self.hp < ctx.self.maxHp / args[0]) {
    ctx.power *= args[1];
    return true;
  }
  return false;
}});

/** Effect 35: +20 power per positive relevant foe stage. Physical and special use different keys. */
export function punishmentPowerBonus(move, target) {
  if (![1, 2].includes(move?.Category)) return 0;
  const keys = move.Category === 1
    ? ['atk', 'def', 'spd', 'accuracy']
    : ['spAtk', 'spDef', 'spd', 'accuracy'];
  let stages = 0;
  for (const key of keys) stages += Math.max(0, target?.stages?.[key] || 0);
  return 20 * stages;
}

reg(35, {hooks: ['power'], apply(ctx) {
  const bonus = punishmentPowerBonus(ctx.move, ctx.target);
  if (!bonus) return false;
  ctx.power += bonus;
  return true;
}});

reg(32, {hooks: ['afterAttack'], apply(ctx, args) {
  const labelTurns = args[0];
  grantTurn(ctx.self, 32, labelTurns + 1, {
    gate: 'skill',
    born: ctx.round,
    spec: {op: 'critAdd', a: 1 / 16},
  });
  announceTurn(ctx, ctx.self, 32, labelTurns);
  return true;
}});

reg(39, {hooks: ['skillEffect'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) return false;
  for (const slot of ctx.target.moves) slot.pp = Math.max(0, slot.pp - args[1]);
  ctx.log(`${ctx.target.name} 的全部技能 PP 减少了 ${args[1]} 点`);
  return true;
}});

reg(52, {hooks: ['afterAttack'], apply(ctx, args) {
  const labelTurns = args[0];
  grantTurn(ctx.self, 52, labelTurns + 1, {
    gate: 'skill',
    born: ctx.round,
    spec: {op: 'foeForceMiss'},
  });
  announceTurn(ctx, ctx.self, 52, labelTurns);
  return true;
}});

reg(53, {hooks: ['afterAttack'], apply(ctx, args) {
  const labelTurns = args[0];
  grantTurn(ctx.self, 53, labelTurns + 1, {
    gate: 'skill',
    born: ctx.round,
    spec: {op: 'outgoingMul', a: args[1], attacksOnly: true},
  });
  announceTurn(ctx, ctx.self, 53, labelTurns);
  return true;
}});

reg(54, {hooks: ['afterAttack'], apply(ctx, args) {
  const labelTurns = args[0];
  grantTurn(ctx.self, 54, labelTurns + 1, {
    born: ctx.round,
    spec: {op: 'outgoingMul', a: 1 / args[1], attacksOnly: true, actsOn: 'foe'},
  });
  announceTurn(ctx, ctx.target, 54, labelTurns);
  return true;
}});

const ELECTRIC_MOVE_TYPE = 5;

function rollTurns(min, max, random) {
  if (min === max) return min;
  return min + Math.floor(random() * (max - min + 1));
}

registerUncertaintyKind('randomTurnDuration', {
  materialize(state, value, fact) {
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f) return;
    const effectId = fact.meta?.effectId;
    if (effectId == null || !Array.isArray(f.effects)) return;
    const elapsed = Math.max(0, (state?.round ?? 0) - Number(fact.bornRound ?? 0));
    const remaining = Number(value) - elapsed;
    if (remaining <= 0) {
      f.effects = f.effects.filter(e => !(e && e.id === effectId));
    } else {
      for (const e of f.effects) if (e && e.id === effectId) e.turns = remaining;
    }
  },
  lifecycle: { tickTurns: true, clearOnSwitchOut: true },
});

function recordRandomTurnDuration(ctx, args, effectId) {
  if (!ctx?.observed || args[0] === args[1]) return;
  const minTurns = Number(args[0]);
  const maxTurns = Number(args[1]);
  const count = Math.max(1, maxTurns - minTurns + 1);
  const outcomes = [];
  for (let t = minTurns; t <= maxTurns; t++) outcomes.push({ value: t, p: 1 / count });
  ctx.recordUncertainty?.('randomTurnDuration', {
    side: ctx.side,
    slot: ctx.state?.active?.[ctx.side] ?? 0,
    bornRound: ctx.round,
    turns: maxTurns + 1,
    outcomes,
    meta: { effectId, minTurns, maxTurns },
  });
}

reg(21, {hooks: ['afterAttack'], apply(ctx, args) {
  const turns = rollTurns(args[0], args[1], ctx.random);
  const effect = grantTurn(ctx.self, 21, turns + 1, {
    gate: 'turn',
    born: ctx.round,
    spec: {op: 'damageReflect', divisor: args[2]},
  });
  recordRandomTurnDuration(ctx, args, 21);
  announceTurn(ctx, ctx.self, 21, turns);
  return true;
}});

reg(41, {hooks: ['afterAttack'], apply(ctx, args) {
  const turns = rollTurns(args[0], args[1], ctx.random);
  recordRandomTurnDuration(ctx, args, 41);
  return applyRound(ctx, [turns], 41);
}});

reg(42, {hooks: ['afterAttack'], apply(ctx, args) {
  const labelTurns = args[1];
  const effect = grantTurn(ctx.self, 42, labelTurns + 1, {
    gate: 'skill',
    born: ctx.round,
    spec: {op: 'outgoingMul', a: 2, attacksOnly: true, moveType: ELECTRIC_MOVE_TYPE},
  });
  announceTurn(ctx, ctx.self, 42, labelTurns);
  runSpec(effect.spec, ctx);
  return true;
}});

reg(174, {hooks: ['afterAttack'], apply(ctx, args) {
  const turns = args[0];
  const effect = grantTurn(ctx.self, 174, turns + 1, {
    gate: 'skill',
    born: ctx.round,
    spec: {
      op: 'statOnOppStatus',
      stat: args[1],
      chance: args[3],
      delta: args[4],
    },
  });
  announceTurn(ctx, ctx.self, 174, turns);
  return true;
}});

reg(88, {hooks: ['incoming'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) return false;
  ctx.incomingMul *= args[1];
  ctx.log(`${ctx.self.name} 的技能触发 ${args[0]}% 概率的 ${args[1]} 倍伤害`);
  return true;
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
  return tryInflictFromEffect({id: effectId, args: ctx._args}, ctx.self, ctx.target, ctx.random, ctx.log, ctx.onStatusChance);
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
  const created = ctx.createRound(id, args, {movedFirst: ctx.movedFirst === true});
  ctx.self.effects.push(created);
  ctx.log(`${ctx.self.name} 获得${ctx.describeRound(created)}`); return true;
}
for (const id of [44, 45, 46, 47, 48, 49, 50, 51, 821]) {
  reg(id, {hooks: ['afterAttack'], apply(ctx, args) { return applyRound(ctx, args, id); }});
}

reg(58, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantMustCrit(ctx.self, {turns: args[0], next: true}); return true;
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
  const basePct = Number(args[0]) || 0;
  const stepPct = Number(args[1]) || 0;
  const maxPct = Number(args[2]) || basePct;
  let pct = basePct;
  if (stepPct > 0 && maxPct > basePct && ctx.self) {
    const key = `se906:${ctx.move?.ID ?? 0}`;
    const ts = ctx.self.traitState ??= {};
    const used = Math.max(0, Number(ts[key]?.n ?? 0));
    pct = Math.min(maxPct, basePct + used * stepPct);
    if (!ctx.approx) {
      ts[key] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.round ?? 0, e: 0, n: used + 1};
    }
  }
  const n = hurt(ctx, ctx.target, {percentMax: pct, of: 'target'}, 'percent');
  ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（最大体力 ${pct}%）`); return n>0;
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
reg(180, {hooks: ['skillEffect'], apply(ctx, args) { return clearRounds(ctx, args, 180); }});
reg(856, {hooks: ['skillEffect'], apply(ctx, args) { return clearRounds(ctx, args, 856); }});

reg(1989, {hooks: ['skillEffect'], apply(ctx) {
  const had=ctx.target.shield>0||ctx.target.barrier>0;
  ctx.clearShieldBarrier(ctx.target); return had;
}});

reg(2301, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.grantAttackImmune(ctx.self, {turns: ctx.movedFirst === false ? args[0] + 1 : args[0]}); return true;
}});

function logDrain(ctx, removed, gained) {
  ctx.log(`${ctx.self.name} 吸取 ${removed} 点体力，恢复 ${gained}`);
}

reg(102, {hooks: ['power'], apply(ctx) {
  if (ctx.target.statuses?.some(status => status.id === 5)) {ctx.power *= 2;return true;} return false;
}});

reg(466, {hooks: ['afterAttack'], apply(ctx, args) {
  const n = skillHeal(ctx, ctx.self, args[0]);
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
  const gained = skillHeal(ctx, ctx.self, ctx.dealt * args[0] / 100);
  ctx.log(`${ctx.self.name} 因致命一击恢复 ${gained} 点体力`); return gained>0;
}});

reg(521, {hooks: ['skillEffect'], apply(ctx) {
  const { changed } = reverseStatDowns(ctx, ctx.self, { respectLock: true });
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
  const changed = clearMoveSlotsPp(ctx.target, chosen, ctx);
  ctx.log(`${ctx.target.name} 的 ${chosen.length} 个技能 PP 被归零`); return changed;
}});

reg(626, {hooks: ['afterAttack'], apply(ctx, args) {
  const chosen = pickObservedStageKeys(ctx, ctx.self, STAT_KEYS, args[0], args[1]);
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
    changed = applyStatus(ctx.target, id, null, ctx.log, ctx.self, false, ctx.random) || changed;
  }
  return changed;
}});

reg(870, {hooks: ['afterAttack'], apply(ctx, args) {
  const {removed, gained} = skillDrain(ctx, ctx.target, args[0], 'fixed');
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(963, {hooks: ['afterAttack'], apply(ctx, args) {
  if (!hasStatUp(ctx.self)) {
    ctx.log(`${ctx.self.name} 未处于能力提升，吸取未生效`);
    return false;
  }
  const {removed, gained} = skillDrain(ctx, ctx.target, ctx.target.maxHp / args[0]);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(977, {hooks: ['afterAttack'], apply(ctx, args) {
  let amount = ctx.target.maxHp / args[0];
  if (ctx.self.hp < ctx.self.maxHp / args[1]) amount *= 2;
  const {removed, gained} = skillDrain(ctx, ctx.target, amount);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1005, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = Math.floor(ctx.self.maxHp / args[0]);
  const gained = skillHeal(ctx, ctx.self, amount);
  ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  const n = gained > 0 ? applyChanneledDamage(ctx, ctx.target, gained, 'percent') : 0;
  if (n > 0) ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（吃月亮）`);
  return n > 0 || gained > 0;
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
  const {removed, gained} = skillDrain(ctx, ctx.target, amount, 'fixed');
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1254, {hooks: ['skillEffect'], apply(ctx, args) {
  if (ctx.turnIndex !== 0) return false;
  return clearRounds(ctx, args, 180);
}});

reg(1925, {hooks: ['afterAttack'], apply(ctx, args) {
  const {removed, gained} = skillDrain(ctx, ctx.target, ctx.target.maxHp / args[0]);
  logDrain(ctx, removed, gained); return removed>0 || gained>0;
}});

reg(1938, {hooks: ['afterAttack'], apply(ctx, args) {
  ctx.addShield(ctx.target, args[0]); return true;
}});

reg(2181, {hooks: ['afterAttack'], apply(ctx) {
  const had = clearStatuses(ctx.self, ctx).length;
  ctx.log(had ? `${ctx.self.name} 解除了异常状态` : `${ctx.self.name} 没有可解除的异常状态`); return had>0;
}});

reg(2183, {hooks: ['outgoing'], apply(ctx, args) {
  if (ctx.isGem && (ctx.state?.boss ?? 0) !== 0) return false;
  if (!hasStatUp(ctx.self)) return false;
  return applyOutgoingAmp(ctx, args[0]);
}});

reg(543, {hooks: ['outgoing'], apply(ctx, args) {
  if (!(args[0] > 0)) return false;
  ctx.critBonus = (ctx.critBonus ?? 0) + args[0] / 100;
  return true;
}});

for (const id of Object.keys(GEM_POWER_BONUS)) reg(Number(id), {hooks: [], apply() { return false; }});

reg(1703, {hooks: [], apply() { return false; }});

reg(1704, {hooks: ['afterAttack'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0 || !ctx.hit || ctx.target.hp <= 0) return false;
  if (ctx.random() * 100 >= args[0]) return false;
  let changed = false;
  for (const slot of ctx.target.moves) {
    if (slot.pp > 0) { slot.pp = Math.max(0, slot.pp - 1); changed = true; }
  }
  ctx.log(`${ctx.self.name} 触发活力消耗宝石，${ctx.target.name} 全技能 PP 减少 1 点`);
  return changed;
}});

reg(1705, {hooks: ['afterAttack'], apply(ctx, args) {
  if (!ctx.hit) return false;
  if (ctx.random() * 100 >= args[0]) return false;
  let changed = false;
  for (const slot of ctx.self.moves) {
    const cap = slot.maxPp ?? Infinity;
    if (slot.pp < cap) { slot.pp = Math.min(cap, slot.pp + 1); changed = true; }
  }
  ctx.log(`${ctx.self.name} 触发活力恢复宝石，全技能 PP 恢复 1 点`);
  return changed;
}});

reg(1706, {hooks: ['afterAttack'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0 || !ctx.hit || ctx.target.hp <= 0) return false;
  if (![1, 2].includes(Number(ctx.move?.Category)) || (ctx.dealt ?? 0) !== 0) return false;
  const amount = Math.floor(ctx.target.maxHp * args[0] / 100);
  if (amount <= 0) return false;
  const {removed, gained} = skillDrain(ctx, ctx.target, amount);
  ctx.log(`${ctx.self.name} 触发追命宝石，吸取 ${ctx.target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return removed > 0 || gained > 0;
}});

reg(1707, {hooks: ['outgoing'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0 || ![1, 2].includes(Number(ctx.move?.Category))) return false;
  if (!((ctx.rawFactor ?? 1) > 1)) return false;
  return applyOutgoingAmp(ctx, args[0]);
}});

for (const [id, chance] of Object.entries(GEM_NI_MING)) {
  reg(Number(id), {hooks: ['outgoing'], apply(ctx) {
    if (![1, 2].includes(Number(ctx.move?.Category)) || ctx.variablePower) return false;
    const f = ctx.rawFactor ?? 1;
    if (!(f > 0 && f < 1)) return false;
    if (ctx.random() * 100 >= chance) return false;
    ctx.noWeak = true;
    ctx.log(`${ctx.self.name} 触发逆命宝石，微弱攻击克制关系变为普通`);
    return true;
  }});
}

for (const [id, threshold] of Object.entries(GEM_JI_FENG)) {
  reg(Number(id), {hooks: ['priority'], apply(ctx) {
    if (ctx.self.hp >= threshold) return false;
    ctx.priorityAdd += 1;
    return true;
  }});
}

for (const [id, threshold] of Object.entries(GEM_XUN_LEI)) {
  reg(Number(id), {hooks: ['priority'], apply(ctx) {
    if (ctx.target.hp >= threshold) return false;
    ctx.priorityAdd += 1;
    return true;
  }});
}

for (const id of Object.keys(GEM_ZHEN_MU)) reg(Number(id), {hooks: [], apply() { return false; }});

reg(2215, {hooks: ['outgoing'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0 || ![1, 2].includes(Number(ctx.move?.Category))) return false;
  const maxPp = ctx.slot?.maxPp ?? ctx.move?.MaxPP;
  const pp = ctx.slot?.pp;
  if (!(maxPp > 0) || pp == null) return false;
  const ratioPct = Math.max(0, maxPp - pp) / maxPp * 100;
  const steps = Math.floor((ratioPct + 1e-9) / 20);
  if (steps <= 0) return false;
  return applyOutgoingAmp(ctx, steps * args[0]);
}});

reg(2216, {hooks: ['outgoing'], apply(ctx, args) {
  if (ctx.isGem && (ctx.state?.boss ?? 0) !== 0) return false;
  if (!(args[0] > 0)) return false;
  ctx.critDamagePct = (ctx.critDamagePct ?? 0) + args[0];
  return true;
}});

for (const [id, rule] of Object.entries(GEM_MI_ZHOU)) {
  reg(Number(id), {hooks: ['onUse'], apply(ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    ctx.self.nextStatusBoost = {minChance: rule.minChance, boostPct: rule.boostPct};
    ctx.log(`${ctx.self.name} 触发秘咒宝石，下次 >${rule.minChance}% 异常附加概率 +${rule.boostPct}%`);
    return true;
  }});
}

reg(2516, {hooks: ['afterAttack', 'miss'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0) return false;
  let downLevels = 0;
  for (const key of STAT_KEYS) {
    const v = ctx.target.stages?.[key] ?? 0;
    if (v < 0) downLevels += -v;
  }
  const pct = Math.min(args[1], downLevels * args[0]);
  if (!(pct > 0)) return false;
  // 先出手时对手当回合尚未攻击（挂 1 回合覆盖当回合）；后出手时对手本回合已行动完毕，
  // 延长至 2 回合（当回合末扣减为 1 回合）以覆盖对手下 1 回合攻击，避免后手空转。
  const movedFirst = ctx.movedFirst === true;
  const turns = movedFirst ? 1 : 2;
  grantTurn(ctx.self, 2516, turns, {bind: 'self', spec: {op: 'outgoingMul', actsOn: 'foe', attacksOnly: true, a: Math.max(0, 1 - pct / 100)}});
  ctx.log(`${ctx.self.name} 触发失力宝石，${movedFirst ? '当回合' : '下回合'} ${ctx.target.name} 攻击伤害减少 ${pct}%`);
  return true;
}});

for (const id of [2517, 2518, 2519, 2520, 2521]) reg(id, {hooks: [], apply() { return false; }});

reg(2522, {hooks: ['afterAttack', 'miss'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0) return false;
  const lost = ctx.self.shieldLostLastRound ?? 0;
  const gain = Math.min(args[1], Math.floor(lost * args[0] / 100));
  if (!(gain > 0)) return false;
  ctx.addShield(ctx.self, gain);
  return true;
}});

reg(2523, {hooks: ['afterAttack', 'miss'], apply(ctx, args) {
  if ((ctx.state?.boss ?? 0) !== 0) return false;
  const lost = ctx.self.barrierLostLastRound ?? 0;
  const gain = Math.min(args[1], Math.floor(lost * args[0] / 100));
  if (!(gain > 0)) return false;
  ctx.addBarrier(ctx.self, gain);
  return true;
}});

const TURN_LABEL = {
  57: '技能恢复',
  60: '每回合固定伤害',
  77: '技能恢复',
  128: '伤害转化体力',
  164: '受击反制',
  191: '免疫并反弹异常',
  433: '每回合能力变化',
  448: '每回合对手能力变化',
  440: '对手 PP 消耗提高',
  481: '攻击先制提升',
  532: '技能恢复并造成百分比伤害',
  597: '技能吸取',
  679: '禁疗',
  693: '攻击伤害提升',
  707: '技能恢复',
  776: '攻击伤害翻倍',
  797: '禁疗',
  843: '全技能先制提升',
  861: '对手属性技能减PP',
  863: '攻击技能无效',
  864: '反弹伤害',
  42: '电系攻击伤害提升',
  21: '攻击伤害反弹',
  174: '对手属性技能触发强化',
  32: '击中要害率提升',
  52: '先手使对手攻击未命中',
  53: '攻击伤害提升',
  54: '攻击伤害降低',
  2516: '对手攻击伤害降低',
  // Second aura of an effect that grants two 下 N 回合 states (the first one uses the plain effect id).
  '827:dmg': '攻击伤害翻倍',
  '1552:sure': '攻击必定命中',
  '801:heal': '造成的伤害恢复自身体力',
};

export function turnEffectLabel(id) {
  return TURN_LABEL[id] || `效果${id}`;
}

function replaceEffect(fighter, effect) {
  fighter.effects = (fighter.effects || []).filter(entry => {
    if (entry.id !== effect.id) return true;
    if (effect.spec?.op && entry.spec?.op && (entry.spec.op !== effect.spec.op || entry.spec.kind !== effect.spec.kind)) return true;
    if (Boolean(effect.delay) && !entry.delay) {
      // Keep the active aura for the remainder of the delay window so it expires right as the new delayed aura activates,
      // preventing the old and new copies from overlapping and double-stacking on the next round.
      if (entry.turns != null) {
        entry.turns = Math.min(entry.turns, Number(effect.delay) || 1);
        return true;
      }
      return false;
    }
    return false;
  });
  fighter.effects.push(effect);
}

/**
 * Grant a 回合类 / 次数类 effect. `bind` is the side it is bound to, relative to the caster: 'self' (default) or 'foe'.
 * The effect is stored on the fighter it is bound to. Caster-bound effects that act on the foe are stored on the caster
 * with spec.actsOn === 'foe' and read from the foe's side. `turns == null` (下N次 / charges) makes it countBased.
 */
function grantTurn(fighter, id, turns, fields = {}) {
  const effect = {id, kind: 'turn', turns, hits: fields.hits ?? null, shield: null, bind: fields.bind ?? 'self'};
  if (turns == null || fields.countBased) effect.countBased = true;
  if (fields.delay) effect.delay = fields.delay;
  if (fields.gate) effect.gate = fields.gate;
  if (fields.born != null) effect.born = fields.born;
  if (fields.spec) effect.spec = fields.spec;
  if (fields.reflectStatus) effect.reflectStatus = true;
  replaceEffect(fighter, effect);
  return effect;
}

function announceTurn(ctx, fighter, id, turns, delayed) {
  const label = turnEffectLabel(id);
  ctx.log(delayed
    ? `${fighter.name} 下 ${turns} 回合${label}`
    : `${fighter.name} 获得${label}（剩余 ${turns} 回合）`);
}

function activeTurn(effect) {
  return effect.kind === 'turn' && !effect.delay && (effect.turns == null || effect.turns > 0);
}

/**
 * Client paramType 0: six stage deltas in game order (atk, def, spAtk, spDef, spd, accuracy).
 * Used by effects 433 / 448 / 585. Raises always apply; each drop is checked against immunity.
 */
function applyStageVector(ctx, fighter, vec) {
  const deltaMap = {};
  vec.forEach((delta, index) => {
    const key = GAME_STAT_KEYS[index];
    if (delta && key) deltaMap[key] = delta;
  });
  const { changed, blockedDown, blockedUp, applied } = applyStageDeltas(ctx, fighter, deltaMap);
  const parts = applied.map(({ key, delta }) => {
    const idx = GAME_STAT_KEYS.indexOf(key);
    return `${gameStatName(idx)}${delta > 0 ? '+' : ''}${delta}`;
  });
  if (blockedDown) ctx.log(`${fighter.name} 免疫能力下降，部分能力变化未生效`);
  if (blockedUp) ctx.log(`${fighter.name} 无法进行能力提升，部分能力变化未生效`);
  if (parts.length) ctx.log(`${fighter.name} ${parts.join('、')}`);
  return changed;
}

function resolveHitChild(spec, ctx) {
  const id = spec.childId;
  if (STATUS_DEFS[id]) {
    if (ctx.blocksStatus?.(ctx.target, id)) {
      ctx.log(`${ctx.target.name} 免疫异常，${STATUS_DEFS[id].name}未生效`);
      return;
    }
    applyStatus(ctx.target, id, null, ctx.log, ctx.self, false, ctx.random);
    return;
  }
  const def = SKILL_EFFECTS.get(id);
  if (def && def.width === 0) {
    def.apply(ctx, []);
    return;
  }
  ctx.log(`实验限制：效果 164 的嵌套 ${id} 未结算`, {kind: 'limitation', side: ctx.side, moveId: ctx.move?.ID});
}

function runSpec(spec, ctx) {
  if (!spec) return;
  if (spec.op === 'healFrac') {
    const gained = skillHeal(ctx, ctx.self, ctx.self.maxHp / spec.a);
    ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  } else if (spec.op === 'healFlat') {
    const gained = skillHeal(ctx, ctx.self, spec.a);
    ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  } else if (spec.op === 'healFracPink') {
    const amount = ctx.self.maxHp / spec.a;
    const gained = skillHeal(ctx, ctx.self, amount);
    ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
    const n = gained > 0 ? applyChanneledDamage(ctx, ctx.target, gained, 'percent') : 0;
    if (n > 0) ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害（恢复量）`);
  } else if (spec.op === 'drainFrac') {
    const {removed, gained} = skillDrain(ctx, ctx.target, ctx.target.maxHp / spec.a);
    logDrain(ctx, removed, gained);
  } else if (spec.op === 'fixed') {
    const n = hurt(ctx, ctx.target, {fixed: spec.a}, 'fixed');
    ctx.log(`${ctx.target.name} 受到 ${n} 点固定伤害`);
  } else if (spec.op === 'hpAtkPctDamage') {
    const raw = Math.floor(((ctx.self.maxHp + ctx.self.stats.atk) * spec.pct) / 100);
    const n = applyChanneledDamage(ctx, ctx.target, raw, 'percent');
    ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害`);
  } else if (spec.op === 'healFracLow') {
    let amount = ctx.self.maxHp / spec.a;
    if (ctx.self.hp < ctx.self.maxHp / spec.b) amount *= 2;
    const gained = skillHeal(ctx, ctx.self, amount);
    ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  } else if (spec.op === 'stageVec') {
    applyStageVector(ctx, spec.foe ? ctx.target : ctx.self, spec.vec);
  } else if (spec.op === 'fixedAura') {
    runFixedAura(CONDITIONAL_HELPERS, spec, ctx);
  } else if (spec.op === 'stageOps') {
    runStageSpec(CONDITIONAL_HELPERS, spec, ctx);
  } else if (spec.op === 'emperorDrain') {
    const fighter = ctx.self;
    const wasFull = fighter.hp >= fighter.maxHp;
    const amount = Math.floor(ctx.target.maxHp * (fighter.hp * 2 < fighter.maxHp ? 2 : 1) / 3);
    const {removed, gained} = skillDrain(ctx, ctx.target, amount, 'percent');
    ctx.log(`${fighter.name} 终焉时刻吸取对手 ${removed} 点体力并恢复 ${gained} 点体力`);
    if (wasFull) {
      for (const m of ctx.state?.teams?.[ctx.side] ?? []) {
        if (m !== fighter && m.hp > 0 && !m.vanished) ctx.heal(m, 100);
      }
    }
  } else if (spec.op === 'roundStatDownOrPercent') {
    const dropped = ctx.target?.hp > 0 ? applyStageVector(ctx, ctx.target, [0, -spec.def, 0, 0, -spec.spd, 0]) : false;
    if (!dropped && ctx.target?.hp > 0) {
      const n = applyChanneledDamage(ctx, ctx.target, Math.floor(ctx.target.maxHp / spec.frac), 'percent');
      ctx.log(`${ctx.target.name} 未触发降属性，受到 ${n} 点百分比伤害`);
    }
  } else if (EXECUTE_SPEC_OPS.has(spec.op)) {
    runExecuteSpec(CONDITIONAL_HELPERS, spec, ctx);
  } else if (hasSpecOp(spec.op, SPEC_OP_PHASES.RUN_SPEC)) {
    runRegisteredSpecOp(spec, ctx, CONDITIONAL_HELPERS);
  } else {
    runHealSpec(CONDITIONAL_HELPERS, spec, ctx);
  }
}

function skillGate(ctx, id, turns, spec) {
  const effect = grantTurn(ctx.self, id, turns, {gate: 'skill', born: ctx.round, spec});
  announceTurn(ctx, ctx.self, id, turns);
  if (!ctx.self?._actionSkillGateIds?.has(id)) {
    ctx.self?._actionSkillGateIds?.add(id);
    runSpec(effect.spec, ctx);
  }
  return true;
}

function turnGate(ctx, id, turns, spec) {
  const effect = grantTurn(ctx.self, id, turns, {gate: 'turn', born: ctx.round, spec});
  announceTurn(ctx, ctx.self, id, turns);
  runSpec(effect.spec, ctx);
  return true;
}

function delayedAura(ctx, id, turns, spec, fighter = ctx.self) {
  grantTurn(fighter, id, turns, {delay: 1, spec});
  // Caster-held foe auras are announced under the foe's name (the fighter they act on).
  announceTurn(ctx, spec?.actsOn === 'foe' ? ctx.target : fighter, id, turns, true);
  return true;
}

/** Per-round aura that first fires next round (does not run on the applying action). */
function turnAura(ctx, id, turns, spec) {
  grantTurn(ctx.self, id, turns + 1, {gate: 'turn', born: ctx.round, spec});
  announceTurn(ctx, ctx.self, id, turns, true);
  return true;
}

function buffAll(ctx, base, fighter = ctx.self, onDownBlocked) {
  const delta = base;
  if (!Number.isInteger(delta) || delta === 0) {
    ctx.log(`${fighter.name} 全属性没有变化`);
    return false;
  }
  const { changed, blockedDown, blockedUp } = applyStageDeltaAll(ctx, fighter, delta);
  if (blockedDown) {
    ctx.log(`${fighter.name} 免疫能力下降，全属性变化未生效`);
    onDownBlocked?.();
    return false;
  }
  if (blockedUp) {
    ctx.log(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
    return false;
  }
  ctx.log(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
  return changed;
}

reg(9, {hooks: ['onUse', 'power'], apply(ctx, args) {
  if (ctx.hook === 'onUse') {
    const prev = ctx.self.moveStreak;
    ctx.self.moveStreak = prev?.id === ctx.move.ID ? {id: ctx.move.ID, n: prev.n + 1} : {id: ctx.move.ID, n: 1};
    return true;
  }
  const n = ctx.self.moveStreak?.id === ctx.move.ID ? ctx.self.moveStreak.n : 1;
  const before = ctx.power;
  ctx.power = Math.min(args[1], ctx.power + (n - 1) * args[0]);
  return ctx.power !== before;
}});

reg(31, {hooks: [], hitCount(args, random) {
  return args[0] + Math.floor(random() * (args[1] - args[0] + 1));
}, apply(_ctx, args) { return args[1] > 1; }});

reg(57, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 57, args[0], {op: 'healFrac', a: args[1]});
}});

reg(60, {hooks: ['afterAttack'], apply(ctx, args) {
  return turnGate(ctx, 60, args[0], {op: 'fixed', a: args[1]});
}});

reg(77, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 77, args[0], {op: 'healFlat', a: args[1]});
}});

reg(85, {hooks: ['skillEffect'], apply(ctx) {
  if (ctx?.blocksClearStatUp?.(ctx.target)) {
    ctx.log(`${ctx.target.name} 的能力提升受到保护，无法被转移`);
    return false;
  }
  const upCount = STAT_KEYS.filter(k => (ctx.target.stages?.[k] ?? 0) > 0).length;
  const { moved, gainerBlocked } = stealStatUps(ctx, ctx.target, ctx.self, { respectLock: true });
  if (moved && upCount > 0) procStatUpClearedAuras(ctx.target, ctx.self, upCount, ctx);
  ctx.log(moved
    ? (!gainerBlocked ? `${ctx.target.name} 的能力提升转移到 ${ctx.self.name}` : `${ctx.target.name} 的能力提升被移除（${ctx.self.name} 无法进行能力提升）`)
    : `${ctx.target.name} 没有可转移的能力提升`);
  return moved;
}});

reg(93, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) {
    ctx.log('额外固定伤害未触发');
    return false;
  }
  const n = hurt(ctx, ctx.target, {fixed: args[1]}, 'fixed');
  ctx.log(`${ctx.target.name} 受到 ${n} 点固定伤害`);
  return n > 0;
}});

reg(101, {hooks: ['afterAttack'], apply(ctx, args) {
  const gained = skillHeal(ctx, ctx.self, ctx.dealt * args[0] / 100);
  ctx.log(`${ctx.self.name} 吸取恢复 ${gained} 点体力`);
  return gained > 0;
}});

reg(164, {hooks: ['afterAttack'], apply(ctx, args) {
  grantTurn(ctx.self, 164, args[0], {spec: {op: 'onHit', a: args[1], childId: args[2]}});
  announceTurn(ctx, ctx.self, 164, args[0]);
  return true;
}});

reg(191, {hooks: ['afterAttack'], apply(ctx, args) {
  grantTurn(ctx.self, 191, args[0], {reflectStatus: true, spec: {op: 'reflectStatus'}});
  announceTurn(ctx, ctx.self, 191, args[0]);
  return true;
}});

reg(433, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 433, args[0], {op: 'stageVec', vec: args.slice(1, 7)});
}});

reg(448, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 448, args[0], {op: 'stageVec', foe: true, vec: args.slice(1, 7)});
}});

reg(440, {hooks: ['afterAttack'], apply(ctx, args) {
  grantTurn(ctx.self, 440, args[0], {spec: {op: 'ppMul', a: args[1]}});
  announceTurn(ctx, ctx.self, 440, args[0]);
  return true;
}});

reg(447, {hooks: [], damageFloor(args) { return args[0]; }, apply(_ctx, args) { return args[0] > 0; }});

reg(450, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = args[0] + Math.floor(ctx.random() * (args[1] - args[0] + 1));
  const gained = skillHeal(ctx, ctx.self, amount);
  ctx.log(`${ctx.self.name} 恢复 ${gained} 点体力`);
  return gained > 0;
}});

reg(456, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.targetHpBefore == null || !(ctx.targetHpBefore < args[0])) {
    ctx.log(`${ctx.target.name} 体力不低于 ${args[0]}，秒杀未生效`);
    return false;
  }
  const n = applyChanneledDamage(ctx, ctx.target, ctx.target.hp, 'trueDamage');
  ctx.log(`${ctx.target.name} 被秒杀，失去 ${n} 点体力`);
  return n > 0;
}});

reg(481, {hooks: ['afterAttack'], apply(ctx, args) {
  return delayedAura(ctx, 481, args[0], {op: 'priority', a: args[1], attacksOnly: true});
}});

reg(532, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 532, args[0], {op: 'healFracPink', a: args[1]});
}});

reg(585, {hooks: ['afterAttack'], apply(ctx, args) {
  return applyStageVector(ctx, ctx.self, args.slice(0, 6));
}});

reg(597, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 597, args[0], {op: 'drainFrac', a: args[1]});
}});

reg(598, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) {
    ctx.log('PP 恢复未触发');
    return false;
  }
  let changed = false;
  for (const slot of ctx.self.moves) {
    const before = slot.pp;
    slot.pp = Math.min(slot.maxPp ?? Infinity, slot.pp + args[1]);
    changed = slot.pp !== before || changed;
  }
  ctx.log(`${ctx.self.name} 的技能 PP 各恢复 ${args[1]}`);
  return changed;
}});

reg(679, {hooks: ['afterAttack'], apply(ctx, args) {
  grantTurn(ctx.target, 679, args[0], {bind: 'foe', spec: {op: 'healBlock'}});
  announceTurn(ctx, ctx.target, 679, args[0]);
  return true;
}});

reg(683, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = args[0] + Math.floor(ctx.random() * (args[1] - args[0] + 1));
  const n = hurt(ctx, ctx.target, {fixed: amount}, 'fixed');
  ctx.log(`${ctx.target.name} 受到 ${n} 点固定伤害`);
  return n > 0;
}});

reg(693, {hooks: ['afterAttack'], apply(ctx, args) {
  return delayedAura(ctx, 693, args[0], {op: 'outgoingMul', a: 1 + args[1] / 100, attacksOnly: true, extra: true});
}});

reg(697, {hooks: ['outgoing'], ignoreDamageCap: true, apply(ctx) {
  if (ctx.hook !== 'outgoing') return false;
  ctx.ignoreDamageCap = true;
  ctx.log('效果 697：无视伤害限制生效', {side: ctx.side, moveId: ctx.move?.ID});
  return true;
}});

reg(707, {hooks: ['afterAttack'], apply(ctx, args) {
  return skillGate(ctx, 707, args[0], {op: 'healFracLow', a: args[1], b: args[2]});
}});

reg(749, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.random() * 100 >= args[0]) {
    ctx.log('全属性下降未触发');
    return false;
  }
  const delta = -Math.abs(args[1]);
  if (!ctx.canStage(ctx.target, delta) || ctx.blocksStatDown?.(ctx.target)) {
    ctx.log(`${ctx.target.name} 免疫能力下降，全属性变化未生效`);
    return false;
  }
  let changed = false;
  for (const key of STAT_KEYS) {
    const before = ctx.target.stages[key];
    changed = addStage(ctx.target, key, delta) !== before || changed;
  }
  ctx.log(`${ctx.target.name} 全属性变化 ${delta}`);
  return changed;
}});

reg(776, {hooks: ['afterAttack'], apply(ctx, args) {
  return delayedAura(ctx, 776, args[0], {op: 'outgoingMul', a: 2, attacksOnly: true, extra: true});
}});

reg(797, {hooks: ['skillEffect'], apply(ctx, args) {
  const result = ctx.clearRound(ctx.target);
  if (result.blocked) ctx.log(`${ctx.target.name} 的回合类效果受保护，消除失败`);
  else if (result.cleared === 0) ctx.log(`${ctx.target.name} 没有可消除的回合类效果`);
  else {
    ctx.log(`${ctx.target.name} 的 ${result.cleared} 个回合类效果被消除`);
    grantTurn(ctx.target, 797, args[0], {bind: 'foe', spec: {op: 'healBlock'}});
    announceTurn(ctx, ctx.target, 797, args[0]);
  }
  return result.cleared > 0;
}});

reg(843, {hooks: ['afterAttack'], apply(ctx, args) {
  return delayedAura(ctx, 843, args[0], {op: 'priority', a: args[1]});
}});

reg(807, {hooks: ['afterAttack'], apply(ctx) {
  const amount = ctx.target.lastDamageDealt ?? 0;
  if (!(amount > 0)) return false;
  const n = hurt(ctx, ctx.target, {fixed: amount}, 'fixed');
  ctx.log(`${ctx.target.name} 受到对手上次造成伤害等额的固定伤害 ${n} 点`);
  return n > 0;
}});

reg(860, {hooks: ['afterAttack'], apply(ctx, args) {
  return gainGloryLayers(ctx.self, args[0], ctx.log);
}});

reg(862, {hooks: ['power'], apply(ctx, args) {
  const layers = gloryLayers(ctx.self);
  if (layers <= 0) return false;
  const boost = layers * args[0];
  ctx.power += boost;
  const keepFifth = Boolean(ctx.slot?.fifth) && gloryNoConsumeFifth(ctx.self);
  if (!ctx.approx && !keepFifth) {
    ctx.self.gloryLayers = 0;
    ctx.log(`${ctx.self.name} 消耗了 ${layers} 层神耀能量，技能威力提升 ${boost}`);
  } else if (!ctx.approx && keepFifth) {
    ctx.log(`${ctx.self.name} 触发神耀能量 6 层效果，技能威力提升 ${boost}（不消耗层数）`);
  }
  return true;
}});

reg(863, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.movedFirst !== false) return false;
  return delayedAura(ctx, 863, args[0], {op: 'blockAttack', actsOn: 'foe'}, ctx.self);
}});

reg(864, {hooks: ['afterAttack'], apply(ctx, args) {
  if (ctx.target.hp <= 0) return false;
  return delayedAura(ctx, 864, args[0], {op: 'damageReflect', divisor: args[1]}, ctx.self);
}});

reg(865, {hooks: ['afterAttack'], apply(ctx, args) {
  if (!(ctx.target.hp <= 0 && (ctx.targetHpBefore ?? 1) > 0)) return false;
  return gainGloryLayers(ctx.self, args[0], ctx.log);
}});

reg(866, {hooks: ['afterAttack'], apply(ctx, args) {
  return gainGloryLayers(ctx.self, ctx.crit ? args[0] : args[1], ctx.log);
}});

reg(881, {hooks: ['priority'], apply(ctx) {
  if (!hasStatDown(ctx.self)) return false;
  ctx.priorityAdd += 3;
  return true;
}});

reg(885, {hooks: ['afterAttack'], apply(ctx, args) {
  const doubled = reconcileObservedHpCondition(
    ctx,
    (sh, th) => sh > th,
    [{fighter: ctx.self, delta: args[0] * 2}],
    [{fighter: ctx.self, delta: args[0]}],
  );
  return buffAll(ctx, doubled ? args[0] * 2 : args[0]);
}});

reg(925, {hooks: ['power'], apply(ctx, args) {
  if (ctx.self.hp !== ctx.self.maxHp) return false;
  const before = ctx.power;
  ctx.power *= 1 + args[0] / 100;
  return ctx.power !== before;
}});

reg(946, {hooks: ['afterAttack'], apply(ctx, args) {
  const doubled = reconcileObservedHpCondition(
    ctx,
    (sh, th) => sh < th,
    [{fighter: ctx.self, delta: args[0] * 2}],
    [{fighter: ctx.self, delta: args[0]}],
  );
  return buffAll(ctx, doubled ? args[0] * 2 : args[0]);
}});

reg(962, {hooks: ['afterAttack'], apply(ctx, args) {
  const delta = hasStatUp(ctx.self) ? args[0] : args[0] * 2;
  return buffAll(ctx, delta);
}});

reg(986, {hooks: ['outgoing'], apply(ctx, args) {
  if (!ctx.movedFirst) return false;
  return applyOutgoingAmp(ctx, args[0], {extra: true});
}});

reg(1001, {hooks: ['afterAttack'], apply(ctx, args) {
  const delta = ctx.target.statuses?.length ? args[0] * 2 : args[0];
  return buffAll(ctx, delta);
}});

reg(1048, {hooks: ['outgoing'], apply(ctx, args) {
  if (!ctx.target.statuses?.length) return false;
  return applyOutgoingAmp(ctx, args[0], {extra: true});
}});

reg(1084, {hooks: ['afterAttack'], apply(ctx, args) {
  const amount = ctx.target.statuses?.length ? args[0] * 2 : args[0];
  const n = hurt(ctx, ctx.target, {fixed: amount}, 'fixed');
  ctx.log(`${ctx.target.name} 受到 ${n} 点固定伤害`);
  return n > 0;
}});

reg(1220, {hooks: ['skillEffect'], apply(ctx, args) {
  if (!clearFoeStatUps(ctx, ctx.target).changed) {
    ctx.log(`${ctx.target.name} 没有可消除的能力提升`);
    return false;
  }
  ctx.log(`${ctx.target.name} 的能力提升被清除`);
  ctx.grantMustCrit(ctx.self, {turns: args[0], next: true});
  return true;
}});

// Condition -> action effects (先出手 / 击败 / 伤害阈值 ...), see conditional.mjs.
function queueTurnEnd(fighter, id, spec) {
  replaceEffect(fighter, {id, kind: 'pending', turns: null, hits: null, shield: null, spec});
}

/**
 * Defer a §10 KO/noKO skill effect check (`when: 'ko' | 'noko' | 'always'`) to the
 * unified §10 unbeatenEnd phase in engine.mjs. Stores only JSON-serializable state
 * (100% structuredClone-safe). Falls back immediately in isolated unit tests with no `ctx.state`.
 */
function scheduleUnbeaten(ctx, id, args, when = 'noko') {
  const targetHpBefore = ctx.targetHpBefore ?? (ctx.target?.hp ?? 1);
  if (!ctx?.state) {
    const ok = when === 'ko'
      ? (targetHpBefore > 0 && (ctx.target?.hp ?? 0) <= 0)
      : when === 'noko'
        ? (ctx.target?.hp ?? 0) > 0
        : true;
    if (!ok) return false;
    const def = SKILL_EFFECTS.get(id);
    return def ? Boolean(def.apply({...ctx, hook: 'unbeatenEnd', targetHpBefore}, args || [])) : false;
  }
  const fighter = ctx.self;
  if (!fighter) return false;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects.push({
    id,
    kind: 'pending',
    turns: null,
    hits: null,
    shield: null,
    spec: {op: 'unbeatenSkillEffect', effectId: id, args: Array.isArray(args) ? args.slice() : [], when, targetHpBefore},
  });
  return true;
}

/** Execute all queued §10 unbeatenEnd skill effects on `fighter` (called by engine.mjs §10 loop). */
export function resolvePendingUnbeatenSkillEffects(fighter, foe, ctx) {
  if (!fighter || fighter.hp <= 0 || !fighter.effects?.length) return false;
  const pending = fighter.effects.filter(e => e.kind === 'pending' && e.spec?.op === 'unbeatenSkillEffect');
  if (!pending.length) return false;
  fighter.effects = fighter.effects.filter(e => !(e.kind === 'pending' && e.spec?.op === 'unbeatenSkillEffect'));
  let fired = false;
  for (const fx of pending) {
    const {effectId, args, when, targetHpBefore} = fx.spec;
    const ok = when === 'ko'
      ? (targetHpBefore > 0 && (foe?.hp ?? 0) <= 0)
      : when === 'noko'
        ? (foe?.hp ?? 0) > 0
        : true;
    if (!ok) continue;
    const def = SKILL_EFFECTS.get(effectId);
    if (!def) continue;
    const res = def.apply({...ctx, self: fighter, target: foe, hook: 'unbeatenEnd', targetHpBefore}, args || []);
    if (res) fired = true;
  }
  return fired;
}

export const CONDITIONAL_HELPERS = {
  skillHeal, skillDrain, logDrain, hurt, runSpec, applyStageVector, buffAll, delayedAura, turnAura, pickSome,
  skillGate, turnGate, grantTurn, announceTurn, queueTurnEnd, scheduleUnbeaten,
  kill: ctx => (ctx.instantKill ? ctx.instantKill(ctx.target) : applyChanneledDamage(ctx, ctx.target, ctx.target.hp, 'trueDamage')),
  applyPink: (ctx, target, amount) => applyChanneledDamage(ctx, target, amount, 'percent'),
};
for (const [id, def] of buildConditional(CONDITIONAL_HELPERS)) {
  if (def.label) TURN_LABEL[id] = def.label;
  reg(id, def);
}

const SHORTHAND_HOOK_MAP = {
  before: 'before',
  after: 'afterAttack',
  afterAttack: 'afterAttack',
  priority: 'priority',
  outgoing: 'outgoing',
  onUse: 'onUse',
  skillEffect: 'skillEffect',
  power: 'power',
  crit: 'crit',
  accuracy: 'accuracy',
  actionEnd: 'actionEnd',
  turnEnd: 'turnEnd',
  unbeatenEnd: 'unbeatenEnd',
  onLethal: 'onLethal',
  miss: 'miss',
  voided: 'voided',
  trigger: 'trigger',
};

const DYNAMIC_EFFECT_SHAPES = new Set();

function normalizeSkillEffectDef(defOrFactory) {
  const raw = typeof defOrFactory === 'function' ? defOrFactory(CONDITIONAL_HELPERS) : defOrFactory;
  if (!raw || typeof raw !== 'object') throw Error('registerSkillEffect expects a definition object or factory');
  if (Array.isArray(raw.hooks) && typeof raw.apply === 'function') {
    return raw;
  }
  const hookFns = new Map();
  for (const [key, hookName] of Object.entries(SHORTHAND_HOOK_MAP)) {
    if (typeof raw[key] === 'function') hookFns.set(hookName, raw[key]);
  }
  if (hookFns.size === 0) {
    throw Error('registerSkillEffect requires {hooks, apply} or at least one shorthand hook (before/after/priority/...)');
  }
  const normalized = {
    hooks: [...hookFns.keys()],
    apply(ctx, args) {
      const fn = hookFns.get(ctx.hook);
      return fn ? fn(ctx, args, CONDITIONAL_HELPERS) : false;
    },
  };
  if (raw.label) normalized.label = raw.label;
  if (typeof raw.hitCount === 'function') normalized.hitCount = raw.hitCount;
  if (typeof raw.damageFloor === 'function') normalized.damageFloor = raw.damageFloor;
  return normalized;
}

/**
 * Dynamically register a skill SideEffect (used by single-file spirit plugins).
 * @param {number} id
 * @param {Object | ((h: typeof CONDITIONAL_HELPERS) => Object)} defOrFactory
 * @param {{shape?: string, replace?: boolean}} [opts]
 */
export function registerSkillEffect(id, defOrFactory, {shape, replace = false} = {}) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) throw Error(`技能效果 ID 无效: ${id}`);
  const def = normalizeSkillEffectDef(defOrFactory);
  const effectiveShape = shape ?? def.shape ?? (typeof defOrFactory === 'object' && defOrFactory !== null ? defOrFactory.shape : undefined);
  if (effectiveShape != null) {
    registerEffectShape(numId, effectiveShape);
    DYNAMIC_EFFECT_SHAPES.add(numId);
  }
  if (SKILL_EFFECTS.has(numId) && !replace) throw Error(`技能效果 ${numId} 重复注册`);
  if (def.label) TURN_LABEL[numId] = def.label;
  SKILL_EFFECTS.set(numId, def);
}

/**
 * Unregister a dynamically registered skill SideEffect (for plugin teardown / isolated tests).
 * @param {number} id
 * @returns {boolean}
 */
export function unregisterSkillEffect(id) {
  const numId = Number(id);
  const removed = SKILL_EFFECTS.delete(numId);
  delete TURN_LABEL[numId];
  if (DYNAMIC_EFFECT_SHAPES.has(numId)) {
    DYNAMIC_EFFECT_SHAPES.delete(numId);
    unregisterEffectShape(numId);
  }
  return removed;
}

export function applySkillHook(hook, effects, ctx) {
  for (const effect of effects) {
    const def = SKILL_EFFECTS.get(effect.id);
    if (!def) throw Error(`未注册技能效果 ${effect.id}`);
    if (isGen2ControlGemEffect(effect)) {
      if (hook !== 'actionEnd') continue;
      if (ctx.self?.hp <= 0 || ctx.target?.hp <= 0) continue;
    } else if (!def.hooks.includes(hook)) {
      continue;
    }
    const prev = ctx.hook;
    const prevGem = ctx.isGem;
    ctx.hook = hook;
    ctx.isGem = Boolean(effect.gem);
    def.apply(ctx, effect.args);
    ctx.isGem = prevGem;
    ctx.hook = prev;
  }
}

export function gemPowerBonus(effects) {
  let bonus = 0;
  for (const effect of effects || []) {
    const v = GEM_POWER_BONUS[effect.id];
    if (v) bonus += v;
  }
  return bonus;
}

export function gemAccuracyModifier(effects, isBoss = false) {
  if (isBoss) return {hitPct: 0, ignoreDrop: 0};
  let hitPct = 0;
  let ignoreDrop = 0;
  for (const effect of effects || []) {
    const rule = GEM_ZHEN_MU[effect.id];
    if (!rule) continue;
    hitPct += rule.hitPct;
    ignoreDrop = Math.max(ignoreDrop, rule.ignoreDrop);
  }
  return {hitPct, ignoreDrop};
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

export function skillEffectIgnoresDamageCap(effects) {
  return effects.some(effect => SKILL_EFFECTS.get(effect.id)?.ignoreDamageCap);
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

export function beginRoundAuras(fighters, round, makeCtx) {
  for (const fighter of fighters) {
    const due = [];
    for (const effect of fighter.effects || []) {
      if (effect.kind !== 'turn') continue;
      if (effect.delay) {
        delete effect.delay;
        continue;
      }
      if (effect.gate === 'turn' && activeTurn(effect) && effect.born !== round) due.push(effect);
    }
    if (!due.length || fighter.hp <= 0) continue;
    const ctx = makeCtx(fighter);
    for (const effect of due) {
      if (fighter.hp <= 0) break;
      runSpec(effect.spec, ctx);
    }
  }
}

/** Skill auras that act on a landed attack (heal from damage: 89 / 153 / 417; inflict on hit: 470 / 169 ...), run after the action's own effects. */
export function procDealtAuras(fighter, ctx) {
  if (fighter.hp <= 0 || !ctx.hit || ![1, 2].includes(ctx.move?.Category)) return;
  for (const effect of fighter.effects || []) {
    if (!activeTurn(effect)) continue;
    if (effect.spec?.op === 'healDealt') {
      if (!(ctx.dealt > 0)) continue;
      const gained = skillHeal(ctx, fighter, ctx.dealt * effect.spec.pct / 100);
      ctx.log(`${fighter.name} 因造成伤害恢复 ${gained} 点体力`);
    } else if (effect.spec?.op === 'directHitCutPct') {
      if (ctx.target?.hp > 0) {
        const n = hurt(ctx, ctx.target, {fixed: Math.floor(ctx.target.maxHp / effect.spec.frac)}, 'percent');
        ctx.log(`${ctx.target.name} 受到 ${n} 点百分比伤害`);
      }
    } else if (effect.spec?.op === 'inflictOnHit') runHitSpec(effect.spec, ctx);
    else if (effect.spec?.op === 'executeOnHit') runExecuteSpec(CONDITIONAL_HELPERS, effect.spec, ctx);
  }
}

export function hasSkillAura(fighter) {
  if (fighter?.traitState?.['dihuang:starEmperorJoined']?.a === 1) return true;
  if (fighter?.monsterId === 4950) return true;
  return (fighter.effects || []).some(effect => (effect.gate === 'skill' || effect.spec?.op === 'customSkillAura') && activeTurn(effect));
}

function observedStageSnapshot(ctx, fighter) {
  if (!ctx.observed || !fighter) return null;
  if (fighter === ctx.self && ctx.observedAttackerStages) return ctx.observedAttackerStages;
  const side = ctx.state?.fighters?.indexOf(fighter) ?? -1;
  return side >= 0 ? ctx.observedEndSnapshots?.[side]?.stages ?? null : null;
}

function observedStagesAlreadySettled(ctx, effect) {
  const holder = effect.spec?.foe ? ctx.target : ctx.self;
  const observed = observedStageSnapshot(ctx, holder);
  if (!holder || !observed) return false;
  return GAME_STAT_KEYS.every((key, index) => {
    if (!effect.spec.vec?.[index]) return true;
    const observedValue = observed[key]
      ?? (key === 'spAtk' ? observed.sp_atk : key === 'spDef' ? observed.sp_def : key === 'accuracy' ? observed.acc : undefined);
    return Number(holder.stages?.[key] ?? 0) === Number(observedValue ?? 0);
  });
}

export function procSkillAuras(fighter, ctx, {phase = 'preSkill'} = {}) {
  for (const effect of fighter.effects || []) {
    if (!activeTurn(effect)) continue;
    if (effect.spec?.attacksOnly && ![1, 2].includes(Number(ctx.move?.Category))) continue;
    // 433/448 stageVec 回合类效果在实机中位于「回合类效果(伤害前)生效」（晚于当回合技能的 1. 技能效果时点如 835 反转弱化与 812 快照，
    // 实机抓包 T142135 T16 实锤 835 速-2→+2 后再由 433 降至 +1），故在普通对战与观测回放中统一在 afterAttack 相位触发。
    const isStageVecGate = Boolean(effect.gate === 'skill' && effect.spec?.op === 'stageVec');
    if (effect.spec?.op === 'customSkillAura') {
      // `dropOrBlockAtk` (2320) & `lowHpHealAndPink` (927) resolve in afterAttack;
      // other customSkillAuras run in preSkill when already active before this action,
      // AND fire on their casting turn in afterAttack (tracked via `_actionSkillGateIds` so they never double-fire).
      const postOnly = effect.spec.kind === 'dropOrBlockAtk' || effect.spec.kind === 'lowHpHealAndPink' || effect.spec.phase === 'afterAttack';
      if (phase === 'preSkill') {
        if (postOnly) continue;
        fighter._actionSkillGateIds?.add(effect.id);
        runMetaBatch2SkillAura(effect, fighter, ctx, CONDITIONAL_HELPERS);
      } else if (phase === 'afterAttack') {
        if (fighter._actionSkillGateIds?.has(effect.id)) continue;
        fighter._actionSkillGateIds?.add(effect.id);
        runMetaBatch2SkillAura(effect, fighter, ctx, CONDITIONAL_HELPERS);
      }
    } else if (effect.gate === 'skill') {
      const effectPhase = isStageVecGate ? 'afterAttack' : 'preSkill';
      if (effectPhase !== phase) continue;
      // skillGate() already fired an aura granted by this action's own afterAttack hook.
      if (phase === 'afterAttack' && fighter._actionSkillGateIds?.has(effect.id)) continue;
      // Authoritative stage packets decide whether a persisted observed aura actually fired.
      // This avoids inventing another +1 when the server merely retained a stale effect record.
      if (phase === 'afterAttack' && observedStagesAlreadySettled(ctx, effect)) continue;
      fighter._actionSkillGateIds?.add(effect.id);
      runSpec(effect.spec, ctx);
    }
  }
  if (phase !== 'preSkill') return;
  // 帝皇之戎 (4950) 2584 瀚宇星皇支援：常驻星皇之佑（幂等补齐）；行动后星皇之赐（1/8×2=1/4）在 4950 拥有魂印时由 dihuangAfterSkill 统一结算，此处仅作无魂印兜底防双倍回血
  if (fighter.hp > 0 && fighter.traitState?.['dihuang:starEmperorJoined']?.a === 1) {
    applyStarEmperorBlessings(fighter, null);
    if (!(fighter.monsterId === 4950 && fighter.traits?.length)) {
      const frac = fighter.monsterId === 4950 ? 4 : 8;
      const g = skillHeal(ctx, fighter, Math.floor(fighter.maxHp / frac));
      if (g > 0) ctx.log(`${fighter.name} 触发「星皇之赐」（瀚宇星皇支援），恢复 ${g} 点体力`);
    }
  }
  // 帝皇之戎 (4950) 连诛 (ED 578)：拥有魂印时由 dihuangAfterAttack 统一结算场下 1/8 真伤，此处仅作无魂印兜底防双倍扣血
  if (fighter.monsterId === 4950 && !fighter.traits?.length && fighter.hp > 0 && [1, 2].includes(Number(ctx.move?.Category)) && ctx.state?.teams) {
    const foeSide = ctx.state.fighters?.indexOf(ctx.target) ?? -1;
    if (foeSide >= 0) {
      const act = ctx.state.active?.[foeSide];
      for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
        const m = ctx.state.teams[foeSide][k];
        if (k !== act && m.hp > 0 && lianzhuLayers(m) > 0) {
          const dmg = Math.max(1, Math.floor(m.maxHp / 8));
          m.hp = Math.max(0, m.hp - dmg);
          ctx.log(`${m.name}（场下·连诛）受到 ${fighter.name} 攻击波及，承受 ${dmg} 点真实伤害`);
        }
      }
    }
  }
}

export function procOnUse(effects, ctx) {
  applySkillHook('onUse', effects, ctx);
}

/** Caster-held auras that act on the foe (spec.actsOn === 'foe'), read while the foe acts. */
function foeActingAuras(foe, op) {
  return (foe?.effects || []).filter(effect => activeTurn(effect) && effect.spec?.op === op && effect.spec.actsOn === 'foe');
}

export function auraPriority(fighter, move, foe = null) {
  let bonus = 0;
  for (const effect of fighter.effects || []) {
    if (!activeTurn(effect) || effect.spec?.actsOn) continue;
    if (effect.spec?.op === 'priority') {
      if (effect.spec.attacksOnly && ![1, 2].includes(move?.Category)) continue;
      bonus += effect.spec.a;
    } else if (effect.spec?.op === 'priorityConditional') {
      const cur = (move?.Priority ?? 0) + bonus;
      bonus += cur > effect.spec.gt ? effect.spec.boosted : effect.spec.bonus;
    }
  }
  for (const effect of foeActingAuras(foe, 'priority')) {
    if (effect.spec.attacksOnly && ![1, 2].includes(move?.Category)) continue;
    bonus += effect.spec.a;
  }
  return bonus;
}

export function moveHasPriorityHook(move) {
  return (move?.SideEffect || []).some(id => SKILL_EFFECTS.get(id)?.hooks?.includes('priority'));
}

export function movePriorityAdd(move, ctx) {
  if (!moveHasPriorityHook(move)) return 0;
  const args = move.SideEffectArg || [];
  let offset = 0;
  const saved = ctx.priorityAdd;
  ctx.priorityAdd = 0;
  for (const id of move.SideEffect || []) {
    const def = SKILL_EFFECTS.get(id);
    if (def?.width == null) break;
    const values = args.slice(offset, offset + def.width);
    offset += def.width;
    if (def.hooks.includes('priority')) def.apply(ctx, values);
  }
  const add = ctx.priorityAdd;
  ctx.priorityAdd = saved;
  return add;
}

export function fighterCritBonus(fighter) {
  let bonus = 0;
  for (const effect of fighter.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'critAdd') continue;
    bonus += effect.spec.a;
  }
  return bonus;
}

/** 效果 52：本方当回合先手时，对手非必中攻击强制走未命中（PP 照常消耗）。 */
export function foeAuraForcesMiss(auraHolder, firstMoverIndex, auraHolderSide) {
  for (const effect of auraHolder?.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'foeForceMiss') continue;
    if (firstMoverIndex === auraHolderSide) return true;
  }
  return false;
}

export function procRoundStartSkillEffects(fs, selected, makeCtx, data, experimentalPlan, sides = [0, 1], blocked = () => false) {
  for (const side of sides) {
    const move = selected[side];
    if (!move || move.item || move.switch != null) continue;
    const self = fs[side];
    if (self.hp <= 0 || blocked(self)) continue;
    const target = fs[1 - side];
    const plan = self.experimental
      ? experimentalPlan(move, data)
      : { effects: parseEffects(move), warnings: [] };
    for (const effect of plan.effects) {
      const def = SKILL_EFFECTS.get(effect.id);
      if (!def?.hooks?.includes('roundStart')) continue;
      def.apply(makeCtx(self, target, { move, side }), effect.args);
    }
  }
}

/** 效果 195 / 494 / 486：本方出招时无视对手的能力提升（对手正向能力等级按 0 计算伤害与速度）。 */
export function auraIgnoresFoeUp(fighter) {
  return (fighter.effects || []).some(effect => activeTurn(effect) && effect.spec?.op === 'ignoreFoeUp');
}

const MOVE_IGNORE_FOE_UP_SE = new Set([2155, 2265, 2358, 2566]);

/**
 * Resolve read-only stat-stage view overrides (`ignoreFoeUp`, `invertFoeUp`, `invertSelfDown`, `ignoreSelfDown`)
 * from active turn auras (`SE#195/486/494`), selected move SEs (`1767/1874/2155/2265/2358/2566`),
 * and `RULE_CHANNELS.STAGE_VIEW` soul rules so `actingSpeed` and damage formulas share one source of truth.
 */
export function resolveMoveStageView(viewer, target, move, state) {
  const view = {
    viewer,
    target,
    move,
    state,
    ignoreFoeUp: false,
    invertFoeUp: false,
    invertSelfDown: false,
    ignoreSelfDown: false,
  };
  if (!viewer || viewer.hp <= 0) return view;
  const isSkill = Boolean(move && !move.item && move.switch == null);
  const isAtk = isSkill && [1, 2].includes(Number(move.Category));
  if (auraIgnoresFoeUp(viewer) && (!move || isSkill)) view.ignoreFoeUp = true;
  if (isSkill && Array.isArray(move.SideEffect)) {
    for (const sid of move.SideEffect) {
      if (sid === 1767 && isAtk) view.invertFoeUp = true;
      else if (sid === 1874 && isAtk && hasStatDown(viewer)) view.invertSelfDown = true;
      else if (MOVE_IGNORE_FOE_UP_SE.has(sid) && isAtk) view.ignoreFoeUp = true;
    }
  }
  runRuleHooks(RULE_CHANNELS.STAGE_VIEW, view);
  return view;
}

/**
 * Collect active `outgoingMul` turn auras affecting `fighter` vs `foe`, tagged with
 * `{id, factor, actsOn, extra}` so the damage pipeline routes generic boosts to AMP (additive),
 * 「额外」 boosts to AMP_EXTRA (multiplicative), and foe-acting debuffs (e.g. effect 54) to REDUCE_PCT.
 */
export function auraOutgoingEntries(fighter, move, foe = null) {
  const entries = [];
  const matches = spec => (!spec.attacksOnly || [1, 2].includes(move?.Category))
    && (spec.moveType == null || move?.Type === spec.moveType)
    && (spec.left == null || spec.left > 0);
  for (const effect of fighter.effects || []) {
    if (!activeTurn(effect) || effect.spec?.actsOn) continue;
    if (effect.spec?.op === 'statusBlockCountAmp') {
      const cnt = countStatusSkillBlocks(fighter) + countStatusSkillBlocks(foe);
      if (cnt > 0) entries.push({id: effect.id, factor: 1 + (cnt * effect.spec.pct) / 100, actsOn: null, extra: true});
      continue;
    }
    if (effect.spec?.op !== 'outgoingMul') continue;
    if (!matches(effect.spec)) continue;
    entries.push({id: effect.id, factor: effect.spec.a, actsOn: null, extra: Boolean(effect.spec.extra)});
  }
  for (const effect of foeActingAuras(foe, 'outgoingMul')) {
    if (!matches(effect.spec)) continue;
    entries.push({id: effect.id, factor: effect.spec.a, actsOn: effect.spec.actsOn, extra: Boolean(effect.spec.extra)});
  }
  return entries;
}

/** Consume count-based outgoing aura charges (e.g. 1179) after a hitting attack strike. */
export function consumeOutgoingAuraCharges(fighter, move) {
  if (!fighter?.effects?.length) return;
  const matches = spec => spec?.op === 'outgoingMul' && !spec.actsOn && spec.left != null
    && (!spec.attacksOnly || [1, 2].includes(move?.Category))
    && (spec.moveType == null || move?.Type === spec.moveType);
  const charged = fighter.effects.filter(effect => activeTurn(effect) && matches(effect.spec));
  if (!charged.length) return;
  for (const effect of charged) effect.spec.left -= 1;
  fighter.effects = fighter.effects.filter(effect => !(effect.spec?.op === 'outgoingMul' && effect.spec.left != null && effect.spec.left <= 0));
}

export function procTurnEndEffects(fighter, ctx) {
  if (!fighter?.effects?.length) return;
  for (const effect of [...fighter.effects]) {
    if (fighter.hp <= 0 || ctx.target.hp <= 0) break;
    if (activeTurn(effect) && effect.spec?.op === 'dihuangTao') {
      triggerTaoBenchLianzhu(ctx.state, fighter, ctx.log);
      continue;
    }
    if (activeTurn(effect) && effect.spec?.op === 'chenlvTurnEnd') {
      fighter.effects = fighter.effects.filter(e => e !== effect);
      const gainMark = fighter.traitState?.['leiyi:chenlvGain'];
      if (gainMark && gainMark.a === 0) continue;
      if (gainMark) gainMark.a = 0;
      ctx.clearRound?.(ctx.target);
      const upCount = STAT_KEYS.filter(k => (ctx.target.stages?.[k] ?? 0) > 0).length;
      if (clearStageSign(ctx.target, 'up') && upCount > 0) {
        procStatUpClearedAuras(ctx.target, fighter, upCount, ctx);
      }
      putStatus(ctx, 'foe', 5, null);
      ctx.log(`${fighter.name} 触发「辰律」回合末效果：消除 ${ctx.target.name} 回合类效果与能力提升并令其麻痹`);
      continue;
    }
    if (activeTurn(effect) && effect.spec?.op === 'turnEndStage') {
      applyStageVector(ctx, fighter, effect.spec.vec);
    }
    if (activeTurn(effect) && effect.spec?.op === 'turnEndReflectDown') {
      const vec = GAME_STAT_KEYS.map(k => (fighter.stages[k] < 0 ? fighter.stages[k] : 0));
      if (vec.some(v => v < 0)) {
        clearStageSign(fighter, 'down');
        applyStageVector(ctx, ctx.target, vec);
        ctx.log(`${fighter.name} 回合结束解除并反馈了自身能力下降状态`);
      }
    }
  }
  const due = fighter.effects.filter(effect => effect.kind === 'pending' && effect.spec?.op === 'turnEndCut');
  if (!due.length) return;
  fighter.effects = fighter.effects.filter(effect => effect.kind !== 'pending');
  for (const effect of due) {
    if (fighter.hp <= 0 || ctx.target.hp <= 0) break;
    if (!hasStatUp(fighter)) continue;
    const n = applyChanneledDamage(ctx, ctx.target, ctx.target.maxHp / effect.spec.denom, 'direct');
    ctx.log(`${ctx.target.name} 体力直接减少 ${n} 点`);
  }
}

export function clearPendingEffects(fighters) {
  for (const fighter of fighters) {
    if (fighter?.effects?.some(effect => effect.kind === 'pending')) {
      fighter.effects = fighter.effects.filter(effect => effect.kind !== 'pending');
    }
  }
}

export function auraOutgoingMul(fighter, move, foe = null) {
  let mul = 1;
  for (const entry of auraOutgoingEntries(fighter, move, foe)) mul *= entry.factor;
  return mul;
}

export function ppCost(foe) {
  let mul = 1;
  for (const effect of foe?.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'ppMul') continue;
    mul *= effect.spec.a;
  }
  if (mul === 1) return 1;
  return Math.max(1, Math.floor(mul));
}

export function hasOnHitAura(fighter) {
  return (fighter.effects || []).some(effect => activeTurn(effect) && effect.spec?.op === 'onHit');
}

export function procOnHit(defender, ctx) {
  for (const effect of defender.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'onHit') continue;
    if (ctx.random() * 100 >= effect.spec.a) continue;
    resolveHitChild(effect.spec, ctx);
  }
}

export function procDamageReflect(target, attacker, amount, ctx) {
  if (amount <= 0 || attacker.hp <= 0) return;
  for (const effect of target.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'damageReflect') continue;
    const bounced = Math.floor(amount / effect.spec.divisor);
    if (bounced <= 0) continue;
    const actual = ctx.damage(attacker, bounced);
    ctx.log(`${attacker.name} 受到 ${actual} 点反弹伤害`);
  }
}

/**
 * 属性技能无效（478 / 695 / 781 / 1019 / 936）: the restriction is caster-bound. It sits on the caster (foe argument)
 * as a foe-acting aura, and a Category 4 move by `fighter` does nothing while it is live.
 */
export function statusMoveBlockedByAura(fighter, move, random, log, foe = null) {
  if (Number(move?.Category) !== 4) return false;
  const selfAuras = (fighter?.effects || []).filter(e => activeTurn(e) && e.spec?.op === 'blockStatus' && !e.spec.actsOn);
  for (const effect of selfAuras) {
    if ((effect.spec.chance ?? 100) < 100 && random() * 100 >= effect.spec.chance) continue;
    if (effect.spec.left != null) {
      effect.spec.left -= 1;
      if (effect.spec.left <= 0) fighter.effects = fighter.effects.filter(e => e !== effect);
    } else if (effect.hits != null) {
      effect.hits -= 1;
      if (effect.hits <= 0) fighter.effects = fighter.effects.filter(e => e !== effect);
    }
    log(`${fighter.name} 因属性技能无效，「${move.Name}」未生效`);
    return true;
  }
  for (const effect of foeActingAuras(foe, 'blockStatus')) {
    if ((effect.spec.chance ?? 100) < 100 && random() * 100 >= effect.spec.chance) continue;
    if (effect.spec.left != null) {
      effect.spec.left -= 1;
      if (effect.spec.left <= 0 && foe) foe.effects = foe.effects.filter(e => e !== effect);
    } else if (effect.hits != null) {
      effect.hits -= 1;
      if (effect.hits <= 0 && foe) foe.effects = foe.effects.filter(e => e !== effect);
    }
    log(`${fighter.name} 因属性技能无效，「${move.Name}」未生效`);
    return true;
  }
  const curseFx = (foe?.effects || []).find(e => activeTurn(e) && e.spec?.op === 'kubesaRuneCurse');
  if (curseFx) {
    foe.effects = foe.effects.filter(e => e !== curseFx);
    log(`${fighter.name} 受「符文咒印」影响，「${move.Name}」无效（符文咒印消失）`);
    return true;
  }
  return false;
}

/** 效果 863 / 1128 / 不可穿盔攻击技能无效：检查自身被挂的 blockAttack 与对手持有的 actsOn='foe' blockAttack。 */
export function attackMoveBlockedByAura(fighter, move, log, foe = null) {
  if (![1, 2].includes(Number(move?.Category))) return false;
  const selfHit = (fighter?.effects || []).find(
    e => activeTurn(e) && e.spec?.op === 'blockAttack' && !e.spec.actsOn
  );
  const foeHit = !selfHit ? foeActingAuras(foe, 'blockAttack')[0] : null;
  const hit = selfHit || foeHit;
  if (hit) {
    const holder = selfHit ? fighter : foe;
    if (hit.spec.left != null) {
      hit.spec.left -= 1;
      if (hit.spec.left <= 0 && holder) holder.effects = holder.effects.filter(e => e !== hit);
    } else if (hit.hits != null) {
      hit.hits -= 1;
      if (hit.hits <= 0 && holder) holder.effects = holder.effects.filter(e => e !== hit);
    }
    log?.(`${fighter.name} 因攻击技能无效，「${move.Name}」未生效`);
    return true;
  }
  const typeBlock = foeActingAuras(foe, 'blockAttackByType').find(e => Number(move?.Type) === e.spec.typeId);
  if (typeBlock) {
    log?.(`${fighter.name} 因系别攻击无效，「${move.Name}」未生效`);
    return true;
  }
  return false;
}

/** 效果 128：{0}回合内将受到的攻击伤害转化为自身体力。 */
export function convertAttackDamageActive(fighter) {
  return (fighter?.effects || []).some(effect => activeTurn(effect) && effect.spec?.op === 'convertAttackDamage');
}

/**
 * Triggered auras (conditional-triggered.mjs): `on` is 'foeStatus' / 'foeAttack' (the foe's resolved move, holder = ctx.self)
 * or 'hit' (the holder was attacked and is alive). ctx must have self = holder and target = the other side.
 * Runs the effect's action half (ctx.hook = 'trigger') in aura order; a consume aura ends after it fires.
 */
export function procTriggers(holder, ctx, on) {
  for (const effect of [...(holder.effects || [])]) {
    if (holder.hp <= 0 && !effect.spec?.allowDead) continue;
    if (!activeTurn(effect)) continue;
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackBlockStatus') {
      CONDITIONAL_HELPERS.delayedAura(ctx, 1165, effect.spec.blockTurns, {op: 'blockStatus', chance: 100}, ctx.target);
      ctx.log(`${ctx.target.name} 下 ${effect.spec.blockTurns} 回合属性技能无效`);
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackDrain') {
      const {removed, gained} = CONDITIONAL_HELPERS.skillDrain(ctx, ctx.target, Math.floor(ctx.target.maxHp / effect.spec.frac));
      CONDITIONAL_HELPERS.logDrain(ctx, removed, gained);
      continue;
    }
    if (on === 'foeStatus' && effect.spec?.op === 'onFoeStatusBlockAtk') {
      CONDITIONAL_HELPERS.delayedAura(ctx, 738, effect.spec.blockTurns, {op: 'blockAttack'}, ctx.target);
      ctx.log(`${ctx.target.name} 下 ${effect.spec.blockTurns} 回合攻击技能无效`);
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackStatus') {
      const sid = engineStatusFromClient(effect.spec.statusIdx);
      if (sid && rollStatusChance(ctx, effect.spec.chance)) {
        putStatus(ctx, 'foe', sid, null);
      }
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackStatusOrBlock') {
      const sid = engineStatusFromClient(effect.spec.statusIdx);
      if (!sid || !putStatus(ctx, 'foe', sid, null)) {
        CONDITIONAL_HELPERS.delayedAura(ctx, 1077, effect.spec.blockTurns, {op: 'blockStatus', chance: 100}, ctx.target);
      }
      continue;
    }
    if (on === 'foeStatus' && effect.spec?.op === 'onFoeStatusRandomStatus') {
      for (const sid of CONDITIONAL_HELPERS.pickSome(RANDOM_STATUS_IDS, effect.spec.count ?? 1, ctx.random)) {
        putStatus(ctx, 'foe', sid, null);
      }
      continue;
    }
    if (on === 'foeStatus' && effect.spec?.op === 'onFoeStatusRandomStatusOrClear') {
      let any = false;
      for (const sid of CONDITIONAL_HELPERS.pickSome(RANDOM_STATUS_IDS, effect.spec.count ?? 1, ctx.random)) {
        if (putStatus(ctx, 'foe', sid, null)) any = true;
      }
      if (!any && ctx.target?.hp > 0) {
        ctx.clearRound(ctx.target);
        ctx.log(`${holder.name} 未能附加异常，消除 ${ctx.target.name} 回合类效果`);
      }
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'kubesaRuneCurse') {
      if ((ctx.dealt ?? 0) > 0) {
        holder.effects = (holder.effects || []).filter(e => e !== effect);
        if (ctx.target?.hp > 0) {
          const rd = ctx.damage(ctx.target, ctx.dealt, {channel: 'trueDamage', source: holder, reflected: true});
          ctx.log(`${holder.name} 触发「符文咒印」，对 ${ctx.target.name} 造成 ${rd} 点真实伤害（符文咒印消失）`);
        }
      }
      continue;
    }
    if (on === 'hit' && effect.spec?.op === 'onHitClearUp') {
      clearStageSign(ctx.target, 'up');
      continue;
    }
    if (on === 'hit' && effect.spec?.op === 'onHighHitStatusOrClear') {
      if ((ctx.dealt ?? 0) > (effect.spec.thresh ?? 280)) {
        const pool = STATUS_LISTS[176].names
          .map(name => engineStatusFromClient(CLIENT_STATUS_NAMES.indexOf(name)))
          .filter(Boolean);
        const picked = CONDITIONAL_HELPERS.pickSome(pool, effect.spec.count ?? 2, ctx.random);
        let anyInflicted = false;
        for (const sid of picked) {
          if (putStatus(ctx, 'foe', sid, null)) anyInflicted = true;
        }
        if (!anyInflicted) {
          ctx.clearRound(ctx.target);
          ctx.log(`${holder.name} 轮回之狱异常未触发，消除 ${ctx.target.name} 回合类效果`);
        }
      }
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'tianqiPrisonAura') {
      if ((ctx.dealt ?? 0) < 300 && ctx.state?.teams && !isBenchHpLockedByWuxin(ctx.state)) {
        const foeSide = ctx.state.fighters.indexOf(ctx.target);
        if (foeSide >= 0) {
          const act = ctx.state.active?.[foeSide];
          let hitCnt = 0;
          for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
            const m = ctx.state.teams[foeSide][k];
            if (k !== act && m.hp > 1 && !qilingIsBenchHpProtected(ctx.state, foeSide, m)) {
              m.hp = Math.max(1, m.hp - 100);
              hitCnt++;
            }
          }
          if (hitCnt > 0) ctx.log(`${holder.name} 轮回之狱触发，削减敌方 ${hitCnt} 只不在场精灵 100 点体力`);
        }
      }
      continue;
    }
    if (on === 'foeStatus' && effect.spec?.op === 'tianqiPrisonAura') {
      if (ctx.state?.teams) {
        const mySide = ctx.state.fighters.indexOf(holder);
        if (mySide >= 0) {
          const act = ctx.state.active?.[mySide];
          let healCnt = 0;
          for (let k = 0; k < ctx.state.teams[mySide].length; k++) {
            const m = ctx.state.teams[mySide][k];
            if (k !== act && m.hp > 0) {
              m.hp = Math.min(m.maxHp, m.hp + 100);
              healCnt++;
            }
          }
          if (healCnt > 0) ctx.log(`${holder.name} 轮回之狱触发，为己方 ${healCnt} 只不在场精灵恢复 100 点体力`);
        }
      }
      continue;
    }
    if (on === 'foeAttack' && hasSpecOp(effect.spec?.op, SPEC_OP_PHASES.FOE_ATTACK_TRIGGER)) {
      runRegisteredSpecOp(effect.spec, ctx, CONDITIONAL_HELPERS);
      continue;
    }
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackRandomStatus') {
      tryHandle1089OnFoeAttack(holder, ctx.target, ctx);
      continue;
    }
    const matchesOn = effect.spec?.on === on || (on === 'attackMiss' && effect.spec?.triggerOnMiss === true);
    if (!matchesOn || !effect.spec?.id) continue;
    const def = SKILL_EFFECTS.get(effect.spec.id);
    const prev = ctx.hook;
    ctx.hook = 'trigger';
    const fired = def.apply(ctx, effect.spec.args);
    ctx.hook = prev;
    if (fired && effect.spec.consume) effect.turns = 0;
  }
}

export function procStatOnOpponentStatus(holder, move, ctx) {
  if (!move || Number(move.Category) !== 4 || holder.hp <= 0) return;
  if (move.item != null || move.switch != null) return;
  for (const effect of holder.effects || []) {
    if (!activeTurn(effect) || effect.spec?.op !== 'statOnOppStatus') continue;
    if (effect.spec.chance < 100 && ctx.random() * 100 >= effect.spec.chance) continue;
    const key = gameStatKey(effect.spec.stat);
    if (!key) continue;
    const delta = effect.spec.delta;
    if (delta < 0 && ctx.blocksStatDown?.(holder)) {
      ctx.log(`${holder.name} 免疫能力下降，${gameStatName(effect.spec.stat)}变化未生效`);
      continue;
    }
    if (!ctx.canStage(holder, delta)) {
      ctx.log(`${holder.name} 无法提升${gameStatName(effect.spec.stat)}（能力变化被阻止）`);
      continue;
    }
    const before = holder.stages[key];
    const value = addStage(holder, key, delta);
    if (value !== before) ctx.log(`${holder.name} ${gameStatName(effect.spec.stat)}等级变为 ${value}`);
  }
}

/** True when any parsed skill effect registers the given hook (e.g. 'accuracy'). */
export function effectsHaveHook(effects, hook) {
  return (effects || []).some(effect => (
    isGen2ControlGemEffect(effect)
      ? hook === 'actionEnd'
      : SKILL_EFFECTS.get(effect.id)?.hooks?.includes(hook)
  ));
}

export function skillHitCount(move, effects, random, effectivePrio = 0, self = null, target = null) {
  for (const effect of effects || []) {
    const read = SKILL_EFFECTS.get(effect.id)?.hitCount;
    if (read) return Math.max(1, read(effect.args, random, effectivePrio, self, target));
  }
  const n = move?.AtkNum;
  if (Number.isInteger(n) && n > 1) return n;
  return 1;
}

export function attackDamageFloor(effects, self = null) {
  let floor = 0;
  for (const effect of effects || []) {
    const read = SKILL_EFFECTS.get(effect.id)?.damageFloor;
    if (!read) continue;
    floor = Math.max(floor, read(effect.args));
  }
  for (const fx of self?.effects || []) {
    if (activeTurn(fx) && fx.spec?.op === 'damageFloor' && fx.spec.floor > 0) {
      floor = Math.max(floor, fx.spec.floor);
    }
  }
  return floor;
}
