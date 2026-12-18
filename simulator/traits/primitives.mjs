// Generic trait actions. Skill effects with the same math call effects/ops.mjs too.
import {healAmount, damageAmount, applyChanneledDamage, applyOutgoingAmp, breakShield, drainFrom, clearStageSign, addStage, resolveStageKey, STAT_KEYS, STAT_NAMES} from '../effects/ops.mjs';
import {applyStatusResult, clearStatuses, STATUS_DEFS, hasStatusImmunity} from '../statuses.mjs';
import {installEnginePrimitives, validateEnginePrimitive} from './engine-ops.mjs';
import {installDamageR2Primitives, validateDamageR2Primitive} from './damage-r2-ops.mjs'; // batch 29 r2 (damage)
import {installStatefulPrimitives, validateStatefulPrimitive} from './stateful-ops.mjs';
import {installMetaPrimitives, validateMetaPrimitive} from './meta-ops.mjs';
import {installMetaB2APrimitives} from './meta-ops-b2a.mjs';
import {installMetaB2BPrimitives} from './meta-ops-b2b.mjs';
import {installMetaB3APrimitives} from './meta-ops-b3a.mjs';
import {installMetaB3BPrimitives} from './meta-ops-b3b.mjs';
import {installMetaB4APrimitives} from './meta-ops-b4a.mjs';
import {installMetaB4BPrimitives} from './meta-ops-b4b.mjs';
import {installMetaB5Primitives} from './meta-ops-b5.mjs';
import {installMetaB7APrimitives} from './meta-ops-b7a.mjs';
import {installMetaB7BPrimitives} from './meta-ops-b7b.mjs';
import {installMetaB8Primitives} from './meta-ops-b8.mjs';
import {installMetaB9APrimitives} from './meta-ops-b9a.mjs';
import {installMetaB9BPrimitives} from './meta-ops-b9b.mjs';
import {installMetaB10APrimitives} from './meta-ops-b10a.mjs';
import {installMetaB10BPrimitives} from './meta-ops-b10b.mjs';
import {installMetaB11APrimitives} from './meta-ops-b11a.mjs';
import {installMetaB11BPrimitives} from './meta-ops-b11b.mjs';
import {installMetaB12APrimitives} from './meta-ops-b12a.mjs';
import {installMetaB12BPrimitives} from './meta-ops-b12b.mjs';
import {installMetaB13Primitives} from './meta-ops-b13.mjs';
import {installMetaB14Primitives} from './meta-ops-b14.mjs';
import {procStatUpClearedAuras} from '../effects/meta-batch1.mjs';

function who(ctx, target) {
  if (target === 'foe') return ctx.foe;
  if (target != null && target !== 'self') throw Error('魂印目标无效');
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
  // Batch 29 r2 (362): outgoing damage +per% for each 1% of max HP the holder has lost, counted only between from% and to%.
  // Approximations return nothing (strategy prediction does not model this yet).
  mulOutgoingPerMissing(node, ctx) {
    if (ctx.approx) return false;
    const self = ctx.self;
    const lost = Math.floor(((self.maxHp - self.hp) * 100) / self.maxHp);
    const steps = Math.max(0, Math.min(lost, node.to) - node.from);
    const bonus = steps * node.per;
    if (bonus <= 0) return false;
    // The segments add up (not multiply): the holder's total lost-HP bonus so far lives on this emission's ctx, and each
    // rule multiplies only the difference, so two clauses of one soul give 1 + (A + B) / 100 in total.
    const prior = ctx.lostHpBonus ?? 0;
    const next = prior + bonus;
    ctx.outgoingMul *= (1 + next / 100) / (1 + prior / 100);
    ctx.lostHpBonus = next;
    return true;
  },
  mulIncoming(node, ctx) {
    if (node.additive) {
      const cut = -(node.pct ?? 0);
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + cut;
      if (cut !== 0 && !ctx.approx) ctx.log?.(`特性：受到的伤害通用减免 ${cut}%`);
      return cut !== 0;
    }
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
    if (node.chance != null) {
      if (ctx.approx || (node.chance < 100 && ctx.random() * 100 >= node.chance)) return false;
    }
    const fighter = who(ctx, node.target);
    const amount = healAmount(fighter, node, ctx.dealt ?? 0, ctx.roundDmg ?? 0);
    if (ctx.approx) {
      const gained = Math.max(0, Math.floor(amount));
      ctx.healTotal = (ctx.healTotal ?? 0) + gained;
      return gained > 0;
    }
    const gained = ctx.heal(fighter, amount);
    if (gained) ctx.log(`${fighter.name} 因特性恢复 ${gained} 点体力`);
    return gained > 0;
  },
  // Batch 29 r2 (103): on the holder's KO, each of its own abnormal statuses is applied to the foe through inflict
  // (so immunity and the usual apply checks still run). Approximations do not apply statuses.
  reflectOwnStatus(node, ctx) {
    const foe = who(ctx, 'foe');
    if (ctx.approx || foe.hp <= 0) return false;
    let any = false;
    for (const status of [...(ctx.self.statuses || [])]) {
      const def = STATUS_DEFS[status.id];
      if (!def) continue;
      if (PRIMITIVES.inflict({op: 'inflict', target: 'foe', status: def.name}, ctx)) any = true;
    }
    return any;
  },
  inflict(node, ctx) {
    if (ctx.approx) return false;
    const chance = node.chance ?? 100;
    if (chance <= 0) return false;
    const victim = who(ctx, node.target ?? 'foe');
    if (victim.hp <= 0) return false;
    const source = victim === ctx.self ? ctx.foe : ctx.self;
    if (chance < 100 && victim !== source && ctx.onStatusChance?.(source, victim, chance)?.blocked) return false;
    if (chance < 100 && ctx.random() * 100 >= chance) return false;
    const id = statusId(node.status);
    // bypassTraitImmunity (soul note "无视boss特效中的免疫异常状态") skips only trait/soul immunity, not skill effects.
    // Batch 29 r2 (321): a boss-tier (高级) immunity is not bypassed; only low-tier immunity is.
    const ignoreImmunity = Boolean(source?._shenhunIgnoreStatus);
    const blocked = ignoreImmunity
      ? false
      : (node.bypassTraitImmunity ? ctx.blocksStatus?.(victim, id, {bossOnly: true}) : ctx.blocksStatus?.(victim, id));
    if (blocked) {
      ctx.log(`${victim.name} 免疫异常，${STATUS_DEFS[id].name}未生效`);
      return false;
    }
    return applyStatusResult(victim, id, node.turns ?? null, ctx.log, source, ctx.random, {ignoreImmunity}).succeeded;
  },
  immuneStatus() {
    return false;
  },
  // Passive crit immunity: read by traitCritImmunity on the crit path of engine.mjs (defender side).
  immuneFoeCrit() {
    return false;
  },
  // Batch 29 r2 (group B): the holder's status duration is capped at node.turns. Set at entry; read by applyStatus.
  statusTurnCap(node, ctx) {
    if (ctx.approx) return false;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    ctx.self.traitState['cap:status'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0, turns: node.turns};
    return true;
  },
  // Batch 29 r2 (group B): the holder's round-class effects cannot be cleared; read by hasRoundProtect (engine.mjs).
  protectRoundEffects(node, ctx) {
    if (ctx.approx) return false;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    ctx.self.traitState['guard:round'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
    return true;
  },
  // Passive panel bonus: applied to the panel at battle start (see souls/grammar-stat-bonus.mjs), not per hook.
  permanentStat() {
    return false;
  },
  stage(node, ctx) {
    if (ctx.approx) return false;
    // Optional per-use chance (batch 29 step 5), read the same way as inflict.
    if (node.chance != null && node.chance < 100 && ctx.random() * 100 >= node.chance) return false;
    const fighter = who(ctx, node.target);
    const keys = resolveStageKey(node.stat);
    if (node.delta < 0 && (!ctx.canStage(fighter, node.delta) || ctx.blocksStatDown?.(fighter))) {
      ctx.log(`${fighter.name} 免疫能力下降，特性未生效`);
      return false;
    }
    if (node.delta > 0 && !ctx.canStage(fighter, node.delta)) {
      ctx.log(`${fighter.name} 无法进行能力提升，特性未生效`);
      return false;
    }
    let changed = false;
    for (const key of keys) { const before=fighter.stages[key]; changed = addStage(fighter, key, node.delta)!==before || changed; }
    const label = keys.map(key => STAT_NAMES[STAT_KEYS.indexOf(key)]).join('、');
    ctx.log(`${fighter.name} 的${label}等级变化 ${node.delta > 0 ? '+' : ''}${node.delta}`);
    return changed;
  },
  dealDamage(node, ctx) {
    const target = who(ctx, node.target ?? 'foe');
    // Optional per-use chance (batch 3). Approx mode uses the expected value and never rolls.
    const chance = (node.chance ?? 100) / 100;
    if (!ctx.approx && chance < 1 && ctx.random() >= chance) return false;
    const spec = {};
    if (node.fixed != null) spec.fixed = node.fixed;
    else if (node.percentMax != null) {
      spec.percentMax = node.percentMax;
      if (node.of) spec.of = node.of;
    } else if (node.fractionOfMax != null) spec.fractionOfMax = node.fractionOfMax;
    else if (node.fractionOfDamage != null) spec.fractionOfDamage = node.fractionOfDamage;
    else if (node.fractionOfCurrent == null) spec.ofDamage = node.ofDamage;
    // Current HP is read at resolution time; approx reads the post-attack estimate when the caller gives one.
    const hpNow = ctx.approx && ctx.targetHpAfter != null ? ctx.targetHpAfter : target.hp;
    const amount = node.fractionOfCurrent != null ? hpNow / node.fractionOfCurrent : damageAmount(ctx.self, target, spec, ctx.dealt ?? 0);
    if (ctx.approx) {
      const n = Math.max(0, Math.floor(amount * chance));
      ctx.bonusDamage = (ctx.bonusDamage ?? 0) + n;
      return n > 0;
    }
    const channel = node.channel === 'trueDamage' ? 'trueDamage' : node.channel === 'direct' ? 'direct' : 'fixed';
    const n = applyChanneledDamage(ctx, target, amount, channel === 'fixed' && node.percentMax != null ? 'percent' : channel);
    if (n) ctx.log(`${target.name} 受到特性造成的 ${n} 点伤害`);
    return n > 0;
  },
  // Multiplies the skill's power (威力乘区). Approx uses the expected multiplier of a per-use chance.
  mulPower(node, ctx) {
    const chance = (node.chance ?? 100) / 100;
    const factor = 1 + node.pct / 100;
    if (ctx.approx) {
      const expected = 1 + chance * (factor - 1);
      ctx.power = (ctx.power ?? 0) * expected;
      return expected !== 1;
    }
    if (chance < 1 && ctx.random() >= chance) return false;
    ctx.power = (ctx.power ?? 0) * factor;
    return factor !== 1;
  },
  // Additive crit-rate percentage points, read by critWithBonuses on the same strike.
  critBonus(node, ctx) {
    if (ctx.approx) return false;
    ctx.critBonus = (ctx.critBonus ?? 0) + node.pct / 100;
    return true;
  },
  drain(node, ctx) {
    if (ctx.approx) return false;
    const isFlat = node.flat != null;
    const amount = isFlat ? node.flat : ctx.foe.maxHp / node.fraction;
    const channel = node.channel ?? (isFlat ? 'fixed' : 'percent');
    const {removed, gained} = drainFrom(ctx, ctx.foe, amount, channel);
    if (removed || gained) ctx.log(`${ctx.self.name} 吸取 ${removed} 点体力，恢复 ${gained}`);
    return removed > 0 || gained > 0;
  },
  clearEffect(node, ctx) {
    if (ctx.approx) return false;
    // Optional per-use chance (batch 29 step 2), read the same way as inflict.
    if (node.chance != null && node.chance < 100 && ctx.random() * 100 >= node.chance) return false;
    const fighter = who(ctx, node.target);
    let changed = false;
    // Batch 29r2: with `stat`, only that one ability's stage is cleared (e.g. the accuracy drop only).
    if (node.stat != null) {
      changed = clearStageSign(fighter, node.what === 'statUp' ? 'up' : 'down', {
        keys: [node.stat],
        ignoreLock: true,
        trackClearedCount: false,
      });
    }
    else if (node.what === 'statUp') {
      const upCount = STAT_KEYS.filter(k => fighter.stages[k] > 0).length;
      changed = clearStageSign(fighter, 'up');
      if (changed && upCount > 0 && fighter === ctx.foe) procStatUpClearedAuras(fighter, ctx.self, upCount, ctx);
    }
    else if (node.what === 'statDown') changed = clearStageSign(fighter, 'down');
    else if (node.what === 'status') {
      changed = clearStatuses(fighter, ctx).length > 0;
    } else if (node.what === 'turnEffect') {
      const result = ctx.clearRound(fighter);
      changed = result.cleared > 0;
    } else if (node.what === 'shield') {
      const other = fighter === ctx.self ? ctx.foe : ctx.self;
      changed = breakShield(fighter, other, ctx) > 0;
    } else if (node.what === 'barrier') {
      changed = fighter.barrier > 0;
      fighter.barrier = 0;
    } else throw Error(`清除项无效：${node.what}`);
    const clearedName = {statUp:'能力提升', statDown:'能力下降', status:'异常状态', turnEffect:'回合类效果', shield:'护盾', barrier:'护罩'}[node.what];
    if (node.stat != null) {
      if (changed) ctx.log(`${fighter.name} 的${STAT_NAMES[STAT_KEYS.indexOf(node.stat)]}${clearedName}被特性清除`);
      return changed;
    }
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
    if (node.kind === 'barrier') ctx.addBarrier(ctx.self, node.points);
    else ctx.addShield(ctx.self, node.points);
    return node.points > 0;
  },
  markRound(node, ctx) {
    if (ctx.approx) return true;
    const round = ctx.state?.round ?? ctx.round ?? 0;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    ctx.self.traitState[`mark:${node.key}`] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
    return true;
  },
  // 皇御神临战甲：受击≥300 预约己方下次攻击增伤 40%（加算，切换延续至下只精灵）
  huangyuArmBoost(node, ctx) {
    if (ctx.approx || !ctx.state) return false;
    const side = ctx.side ?? ctx.state.fighters?.indexOf(ctx.self);
    if (side < 0) return false;
    if (!ctx.state.sideState) ctx.state.sideState = [{}, {}];
    ctx.state.sideState[side].huangyuBoostPct = node.pct ?? 40;
    return true;
  },
  huangyuConsumeBoost(_node, ctx) {
    if (!ctx.state) return false;
    const side = ctx.side ?? ctx.state.fighters?.indexOf(ctx.self);
    if (side < 0) return false;
    const pct = ctx.state.sideState?.[side]?.huangyuBoostPct ?? 0;
    if (!(pct > 0)) return false;
    applyOutgoingAmp(ctx, pct, {extra: false});
    if (!ctx.approx) {
      ctx.state.sideState[side].huangyuBoostPct = 0;
      ctx.log?.(`${ctx.self.name} 皇御神临战甲触发：本次攻击通用增伤 +${pct}%（×${(100 + pct) / 100}）`);
    }
    return true;
  },
  // 影翼裁决套装 (SuitID=462): 仅限赛尔间对战 (boss === 0)
  yingyiEntry(_node, ctx) {
    if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    // Reset field-stay barrier outgoing boost on every entry
    ctx.self.traitState['yingyi:boost'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
    return true;
  },
  yingyiTurnStart(_node, ctx) {
    if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    const round = ctx.state?.round ?? 0;
    if ((ctx.self.barrier ?? 0) <= 0) {
      const lost = Math.max(0, ctx.self.maxHp - ctx.self.hp);
      const steps = Math.floor((lost * 100) / (Math.max(1, ctx.self.maxHp) * 15));
      const pct = Math.min(25, 5 + steps * 5);
      ctx.self.traitState['yingyi:pinkReduce'] = {k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: pct};
      return true;
    }
    ctx.self.traitState['yingyi:pinkReduce'] = {k: 'counter', a: 0, p: 0, l: 0, b: -1, e: 0, n: 0};
    return false;
  },
  yingyiOutgoing(_node, ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    const extra = Math.min(40, Math.max(0, ctx.self.traitState?.['yingyi:boost']?.n ?? 0));
    // 《套装_影翼裁决》导图：常驻 40% + 首回合护罩增伤最高 40% 均为通用加算增伤（合计最高 80%）
    applyOutgoingAmp(ctx, 40 + extra, {extra: false});
    return true;
  },
  yingyiFirstTurnEnd(_node, ctx) {
    if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
    if ((ctx.self.turnsOnField ?? 0) !== 1) return false;
    const lost = Math.max(0, ctx.self.maxHp - ctx.self.hp);
    const gain = Math.min(300, Math.floor((lost * 100) / (Math.max(1, ctx.self.maxHp) * 10)) * 50);
    if (gain > 0) ctx.addBarrier(ctx.self, gain);
    const boost = Math.min(40, Math.floor((ctx.self.barrier ?? 0) / 50) * 10);
    if (!ctx.self.traitState) ctx.self.traitState = {};
    ctx.self.traitState['yingyi:boost'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: boost};
    if (gain > 0 || boost > 0) {
      ctx.log?.(`${ctx.self.name} 影翼裁决首回合获得 ${gain} 点护罩，本次在场攻击伤害额外 +${boost}%`);
    }
    return gain > 0 || boost > 0;
  },
  // 晨曦之星战甲套装 (SuitID=447): 仅限赛尔间对战 (boss === 0)
  chenxiTurnStart(_node, ctx) {
    if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
    if (!ctx.self.traitState) ctx.self.traitState = {};
    const round = ctx.state?.round ?? 0;
    const noStatus = (ctx.self.statuses?.length ?? 0) === 0;
    // k:'this', a:1, l:1 expires automatically in endTraitTurn so preview checks fall back to live status.
    ctx.self.traitState['chenxi:ignoreFoeSpd'] = {k: 'this', a: 1, p: 0, l: 1, b: round, e: 0, n: noStatus ? 10 : 0};
    return noStatus;
  },
  chenxiOutgoing(_node, ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    const pct = ctx.self.hp * 2 > ctx.self.maxHp ? 20 : 10;
    applyOutgoingAmp(ctx, pct, {extra: false});
    return true;
  },
  chenxiAfterAttack(_node, ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    if (![1, 2].includes(Number(ctx.move?.Category))) return false;
    if (ctx.self.hp <= 0) return false;
    const amt = ctx.self.hp * 2 > ctx.self.maxHp ? 200 : 100;
    if (ctx.approx) {
      if (ctx.targetHpAfter != null && ctx.targetHpAfter <= 0) return false;
      ctx.bonusDamage = (ctx.bonusDamage ?? 0) + amt;
      return true;
    }
    if (!ctx.foe || ctx.foe.hp <= 0) return false;
    const dealt = applyChanneledDamage(ctx, ctx.foe, amt, 'fixed');
    if (dealt > 0) ctx.log?.(`${ctx.foe.name} 受到 ${ctx.self.name} 晨曦之星战甲附加的 ${dealt} 点固定伤害`);
    return dealt > 0;
  },
  chenxiIncoming(_node, ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    if (ctx.move && ![1, 2].includes(Number(ctx.move.Category))) return false;
    const cut = ctx.self.hp * 2 < ctx.self.maxHp ? 20 : 10;
    if (ctx.approx) {
      ctx.incomingMul *= (100 - cut) / 100;
      return true;
    }
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + cut;
    return true;
  },
  chenxiAfterFoeAttack(_node, ctx) {
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    if (![1, 2].includes(Number(ctx.move?.Category))) return false;
    if (ctx.self.hp <= 0) return false;
    const amt = ctx.self.hp * 2 < ctx.self.maxHp ? 200 : 100;
    if (ctx.approx) {
      ctx.healTotal = (ctx.healTotal ?? 0) + amt;
      return true;
    }
    const gained = ctx.heal(ctx.self, amt);
    if (gained > 0) ctx.log?.(`${ctx.self.name} 晨曦之星战甲触发：对手攻击后恢复 ${gained} 点体力`);
    return gained > 0;
  },
};

installEnginePrimitives(PRIMITIVES); // batch 5: rebirth, survive, lockout, timed shield, power edits
installDamageR2Primitives(PRIMITIVES); // batch 29 r2: crit damage, defence ignore, power floor, PP refund, panel percent
installStatefulPrimitives(PRIMITIVES); // batch 29 round 2: counters and speed stage (stateful-ops.mjs)
installMetaPrimitives(PRIMITIVES); // meta top 20 souls (meta-ops.mjs)
installMetaB2APrimitives(PRIMITIVES); // meta top 20 batch 2A souls
installMetaB2BPrimitives(PRIMITIVES); // meta top 20 batch 2B souls
installMetaB3APrimitives(PRIMITIVES); // meta BP batch 3A souls
installMetaB3BPrimitives(PRIMITIVES); // meta BP batch 3B souls
installMetaB4APrimitives(PRIMITIVES); // meta Top 30 batch 4A souls
installMetaB4BPrimitives(PRIMITIVES); // meta Top 30 batch 4B souls
installMetaB5Primitives(PRIMITIVES); // 圣光灵神SP (13311) soul
installMetaB7APrimitives(PRIMITIVES); // meta batch 7A souls
installMetaB7BPrimitives(PRIMITIVES); // meta batch 7B souls
installMetaB8Primitives(PRIMITIVES); // meta batch 8 souls (4947, 4661)
installMetaB9APrimitives(PRIMITIVES); // meta batch 9A souls (4599, 3414, 3613)
installMetaB9BPrimitives(PRIMITIVES); // meta batch 9B souls (4421, 4354, 4554)
installMetaB10APrimitives(PRIMITIVES); // meta batch 10A core souls (5000, 3577, 3986, 3739)
installMetaB10BPrimitives(PRIMITIVES); // meta batch 10B sparring souls (4808, 4125, 4004)
installMetaB11APrimitives(PRIMITIVES); // meta batch 11A sparring souls (4444, 4258, 4644, 4921)
installMetaB11BPrimitives(PRIMITIVES); // meta batch 11B sparring souls (4468, 4717, 4163)
installMetaB12APrimitives(PRIMITIVES); // meta batch 12A sparring souls (4749, 3291, 4732, 4942)
installMetaB12BPrimitives(PRIMITIVES); // meta batch 12B sparring souls (4586, 3407, 4622, 4761)
installMetaB13Primitives(PRIMITIVES);
installMetaB14Primitives(PRIMITIVES); // meta batch 14 sparring souls (4510, 4840, 4853, 4355, 4648)

export function knownPrimitive(op) {
  return Object.prototype.hasOwnProperty.call(PRIMITIVES, op);
}

export function validatePrimitive(node) {
  validateEnginePrimitive(node);
  validateDamageR2Primitive(node);
  validateStatefulPrimitive(node);
  validateMetaPrimitive(node);
  if (node.target != null && !['self', 'foe'].includes(node.target)) throw Error('魂印目标无效');
  const finite = (n, min = 0) => { if (!Number.isFinite(n) || n < min) throw Error('魂印参数无效'); };
  const integer = (n, min = 0) => { finite(n,min); if (!Number.isInteger(n)) throw Error('魂印整数参数无效'); };
  const amount = keys => {
    const present=keys.filter(k => node[k]!=null);
    if(present.length!==1) throw Error('魂印数值参数须且只能指定一项');
    const k=present[0];
    if(k==='full') {if(node.full!==true) throw Error('恢复全部体力参数无效');}
    else finite(node[k], (k==='fraction'||k.startsWith('fractionOf')) ? Number.MIN_VALUE : 0);
  };
  if (['mulOutgoing','mulIncoming'].includes(node.op)) finite(node.pct,-100);
  if (node.op==='addPriority') integer(node.n,-10000);
  if (node.op==='heal') {
    amount(['flat','fraction','percentMax','full','ofDamage','ofRoundDamage']);
    if(node.chance!=null&&(!Number.isFinite(node.chance)||node.chance<=0||node.chance>100)) throw Error('恢复概率无效');
  }
  if (node.op==='drain') {
    amount(['flat','fraction']);
    if (node.channel!=null&&!['fixed','percent','direct'].includes(node.channel)) throw Error('吸取伤害类型无效');
  }
  if (node.op==='mulPower') {
    finite(node.pct,-100);
    if(node.chance!=null&&(!Number.isFinite(node.chance)||node.chance<=0||node.chance>100)) throw Error('威力概率无效');
  }
  if (node.op==='critBonus') finite(node.pct,0);
  if (node.op==='dealDamage') {
    amount(['fixed','percentMax','ofDamage','fractionOfMax','fractionOfCurrent','fractionOfDamage']);
    if(node.chance!=null&&(!Number.isFinite(node.chance)||node.chance<=0||node.chance>100)) throw Error('伤害概率无效');
    if(node.channel!=null&&!['fixed','percent','trueDamage','direct'].includes(node.channel)) throw Error('伤害类型无效');
    if(node.of!=null&&!['self','foe'].includes(node.of)) throw Error('伤害基数对象无效');
  }
  if (node.op==='markRound'&&(typeof node.key!=='string'||!/^[A-Za-z][\w-]*$/.test(node.key))) throw Error('标记名无效');
  if (node.op==='stage') {
    resolveStageKey(node.stat);integer(node.delta,-10000);
    if(node.chance!=null&&(!Number.isFinite(node.chance)||node.chance<=0||node.chance>100)) throw Error('能力概率无效');
  }
  if (node.op==='inflict') {
    const id=statusId(node.status); if(!STATUS_DEFS[id]) throw Error('异常状态无效');
    if(node.chance!=null) {finite(node.chance); if(node.chance>100) throw Error('异常概率无效');}
    if(node.turns!=null) integer(node.turns,1);
  }
  if (node.op==='permanentStat') {
    const keys=['hp','atk','def','spAtk','spDef','spd'];
    if(!node.bonus||typeof node.bonus!=='object'||!Object.keys(node.bonus).length) throw Error('常驻能力参数无效');
    for(const [k,v] of Object.entries(node.bonus)){if(!keys.includes(k))throw Error('常驻能力项无效');integer(v,1);}
  }
  if (node.op==='mustCrit') {finite(node.chancePercent);if(node.chancePercent>100)throw Error('致命概率无效');}
  if (node.op==='mulOutgoingPerMissing') {
    integer(node.per, 1);
    if (!Number.isInteger(node.from) || !Number.isInteger(node.to) || node.from < 0 || node.to > 100 || node.from >= node.to) throw Error('按损失体力区间无效');
  }
  if (node.op==='immuneStatus') {
    if(node.kind!=null&&node.kind!=='statDown') throw Error('免疫类别无效');
    if(node.status!=null&&node.status!=='statDown'&&!STATUS_DEFS[node.status]) throw Error('免疫异常编号无效');
    if(node.chancePercent!=null&&(!Number.isFinite(node.chancePercent)||node.chancePercent<=0||node.chancePercent>=100)) throw Error('免疫概率无效');
    if(node.tier!=null&&!['boss','low'].includes(node.tier)) throw Error('免疫等级无效');
  }
  if (node.op==='immuneFoeCrit') {
    if(node.chancePercent!=null&&(!Number.isFinite(node.chancePercent)||node.chancePercent<=0||node.chancePercent>100)) throw Error('免疫致命概率无效');
    if(node.reflect!=null&&typeof node.reflect!=='boolean') throw Error('反弹标记无效');
  }
  if (node.op==='statusTurnCap') integer(node.turns, 1);
  if (node.op==='shield') {integer(node.points);if(node.kind!=null&&!['shield','barrier'].includes(node.kind))throw Error('护盾类型无效');}
  if (node.op==='clearEffect'&&node.chance!=null&&(!Number.isFinite(node.chance)||node.chance<=0||node.chance>100)) throw Error('清除概率无效');
  if (node.op==='clearEffect'&&!['statUp','statDown','status','turnEffect','shield','barrier'].includes(node.what)) throw Error('清除类别无效');
  if (node.op==='clearEffect'&&node.stat!=null&&(!['statUp','statDown'].includes(node.what)||!STAT_KEYS.includes(node.stat))) throw Error('清除能力项无效');
}

export function statKeyList() {
  return STAT_KEYS;
}

