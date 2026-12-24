// Consumption handlers for all 18 meta-skill dead spec.ops & marks.
// Kept isolated in this module so engine.mjs / damage-pipeline.mjs / statuses.mjs / ops.mjs / conditional-stage.mjs
// only need minimal single-line helper hooks.
import {applyStatus, consumeStatusChanceBoost, STATUS_DEFS} from '../statuses.mjs';
import {RULE_CHANNELS, queryRuleAny, queryRuleSum} from '../kernel/rule-center.mjs';
import {hasLockStatDownOn, hasLockStatUpOn} from '../kernel/stage-pipeline.mjs';
import {
  addStage,
  applyChanneledDamage,
  drainFrom,
  hasStatDown,
  stagedStatOf,
} from './ops.mjs';

export function isActiveEffect(e) {
  if (!e || e.delay) return false;
  if (e.turns != null && e.turns <= 0) return false;
  if (e.hits != null && e.hits <= 0) return false;
  if (e.spec?.left != null && e.spec.left <= 0) return false;
  return true;
}

export function consumeEffectCharge(fighter, effect) {
  if (!fighter || !effect) return;
  if (effect.spec?.left != null) {
    effect.spec.left -= 1;
    if (effect.spec.left <= 0) {
      fighter.effects = (fighter.effects || []).filter(e => e !== effect);
    }
  } else if (effect.hits != null) {
    effect.hits -= 1;
    if (effect.hits <= 0) {
      fighter.effects = (fighter.effects || []).filter(e => e !== effect);
    }
  }
}

/** 次数型受攻倍率：减伤可以被穿透，易伤仍生效。 */
export function consumeIncomingHalfHit(defender, amount, log = null, bypassReduce = false) {
  const effLog = typeof amount === 'function' ? amount : log;
  const hasAmount = typeof amount === 'number';
  let factor = 1;
  for (const fx of defender?.effects ?? []) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'incomingMul' || (fx.hits == null && fx.spec.left == null)) continue;
    const pct = fx.spec.pct;
    if (!pct || (bypassReduce && pct < 0)) continue;
    consumeEffectCharge(defender, fx);
    factor *= Math.max(0, 1 + pct / 100);
    effLog?.(`${defender.name} 本次受到的攻击伤害${pct > 0 ? '提升' : '减少'} ${Math.abs(pct)}%`);
  }
  if (!hasAmount) return factor;
  return Math.max(0, Math.floor(amount * factor));
}

/** Effect 761: apply active `healReduce` effects on a fighter to a heal amount. */
export function applyHealReduce(fighter, amount) {
  const raw = Math.max(0, Math.floor(amount ?? 0));
  if (!fighter || raw <= 0) return raw;
  let totalPct = 0;
  for (const e of fighter.effects || []) {
    if (isActiveEffect(e) && e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) > 0) {
      totalPct += e.spec.pct;
    }
  }
  if (totalPct <= 0) return raw;
  const clamped = Math.min(100, totalPct);
  return Math.max(0, Math.floor((raw * (100 - clamped)) / 100));
}

/** Effect 2034: aggregate active `incomingMul` effects on a defender. */
export function incomingMulFromSpecs(defender) {
  if (!defender?.effects?.length) return 1;
  let mul = 1;
  for (const e of defender.effects) {
    if (isActiveEffect(e) && e.spec?.op === 'incomingMul' && e.hits == null && e.spec?.left == null) {
      const pct = e.spec.pct ?? 0;
      mul *= Math.max(0, 1 + pct / 100);
    }
  }
  return mul;
}

// 1. lockStatDown (4000 2075 / 4676 1684) + existing forbidClearReverseStatDown
export function hasLockStatDown(fighter) {
  return hasLockStatDownOn(fighter);
}

// 2. lockStatUp (4946 1683 / 4500 1995 / 4643 2169)
export function hasLockStatUp(fighter) {
  return hasLockStatUpOn(fighter);
}

// 3. ignoreAttackImmune (4930 1926 / 13311 1926): 下 N 次攻击无视攻击免疫
export function consumeIgnoreAttackImmuneAura(self, log) {
  const fx = (self?.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'ignoreAttackImmune');
  if (!fx) return false;
  consumeEffectCharge(self, fx);
  log?.(`${self.name} 触发攻击无视免疫效果`);
  return true;
}

// 4. ignoreReduce (4950 2586): 下 N 次攻击无视对手伤害减免 pct%
export function consumeIgnoreReduceAura(self, strike, log) {
  const fxs = (self?.effects || []).filter(e => isActiveEffect(e) && e.spec?.op === 'ignoreReduce');
  if (!fxs.length) return 0;
  let pct = strike?.ignoreReduce ?? 0;
  for (const fx of fxs) {
    const p = fx.spec?.pct ?? 100;
    pct = Math.min(100, Math.max(pct, p));
    consumeEffectCharge(self, fx);
  }
  if (strike) strike.ignoreReduce = pct;
  if (pct > 0) log?.(`${self.name} 本次攻击无视对手 ${pct}% 的伤害减免效果`);
  return pct;
}

/** Flat incoming reduction from spec.op === 'flatIncoming' (e.g. 3425 1226). */
export function extraFlatIncomingFromSpec(target) {
  let flat = 0;
  for (const e of target?.effects || []) {
    if (isActiveEffect(e) && e.spec?.op === 'flatIncoming' && (e.spec.amount ?? 0) > 0) {
      flat += e.spec.amount;
    }
  }
  return flat;
}

/**
 * Partial ignoreReduce (0 < pct < 100): restores `pct%` of the opponent-sourced reduction
 * between `preReduce` and `postReduce` (only when damage was actually reduced).
 */
export function applyPartialIgnoreReduce(preReduce, postReduce, ignoreReducePct) {
  if (!(ignoreReducePct > 0) || ignoreReducePct >= 100) return postReduce;
  if (!(preReduce > postReduce)) return postReduce;
  const reduced = preReduce - postReduce;
  return Math.min(preReduce, postReduce + Math.floor((reduced * ignoreReducePct) / 100));
}

// 5. pinkOutgoingAmp (4903 1469 / 3541 2458): 提升自身造成的固伤/百分比伤害
export function applyPinkOutgoingAmp(source, amount) {
  if (!source || !(amount > 0)) return amount;
  let totalPct = queryRuleSum(RULE_CHANNELS.PINK_OUTGOING_AMP_PCT, { source, amount });
  for (const e of source.effects || []) {
    if (isActiveEffect(e) && e.spec?.op === 'pinkOutgoingAmp' && (e.spec.pct ?? 0) !== 0) {
      totalPct += e.spec.pct;
    }
  }
  if (totalPct === 0) return amount;
  return Math.max(0, Math.floor((amount * (100 + totalPct)) / 100));
}

// 6. capAndReflectPink (4946 1834): 受攻红伤封顶并按超出部分比例反弹百分比伤害
export function applyCapAndReflectSpec(target, amount, {ignoreDamageCap = false, log = null} = {}) {
  if (!(amount > 0) || !target?.effects?.length) {
    return {amount, reflectPink: 0};
  }
  const fx = target.effects.find(e => isActiveEffect(e) && e.spec?.op === 'capAndReflectPink');
  if (!fx) return {amount, reflectPink: 0};
  if (ignoreDamageCap) return {amount, reflectPink: 0};
  consumeEffectCharge(target, fx);
  const cap = fx.spec?.cap ?? amount;
  const pct = fx.spec?.pct ?? 0;
  if (amount <= cap) return {amount, reflectPink: 0};
  const excess = amount - cap;
  const reflectPink = pct > 0 ? Math.floor((excess * pct) / 100) : 0;
  log?.(`${target.name} 将本次受到的攻击伤害限制为 ${cap} 点`);
  return {amount: cap, reflectPink};
}

// 7a. immuneReflectPink (4930 1818) & immunePink (4930 2527)
export function hasImmuneReflectPink(fighter) {
  return (fighter?.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'immuneReflectPink');
}

export function hasImmunePink(fighter) {
  return (fighter?.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'immunePink');
}

/**
 * Check pink-damage immunity / reflection in engine.mjs damage().
 * Returns true if damage was completely immunized (and reflected when applicable).
 */
export function handleImmunePinkOrReflect(victim, amount, meta, damageFn, applyPinkFn, log) {
  if (!(amount > 0)) return false;
  const channel = meta?.channel;
  if (channel !== 'fixed' && channel !== 'percent') return false;
  if (hasImmuneReflectPink(victim)) {
    const label = channel === 'percent' ? '百分比' : '固定';
    log?.(`${victim.name} 免疫并反弹了 ${amount} 点${label}伤害`);
    if (!meta?.reflected && meta?.source && meta.source !== victim && meta.source.hp > 0) {
      const reflectedAmt = applyPinkFn ? applyPinkFn(meta.source, amount) : amount;
      if (reflectedAmt > 0) {
        damageFn(meta.source, reflectedAmt, {
          channel,
          source: victim,
          reflected: true,
          _pinkAmped: true,
        });
      }
    }
    return true;
  }
  if (hasImmunePink(victim)) {
    const label = channel === 'percent' ? '百分比' : '固定';
    log?.(`${victim.name} 免疫了本次${label}伤害`);
    return true;
  }
  return false;
}

// 7b. onKoEntryStatus (4930 2162) & 17. onKoFullRestore (3847 2456)
export function procSpecOnFoeKo(state, victim, killer, ensureSideState, log) {
  if (!state || !victim || !killer || killer.hp <= 0) return;
  const koSide = state.fighters?.indexOf(victim) ?? -1;
  for (const fx of [...(killer.effects || [])]) {
    if (!isActiveEffect(fx)) continue;
    if (fx.spec?.op === 'onKoEntryStatus' && fx.spec.statusId != null && koSide >= 0) {
      consumeEffectCharge(killer, fx);
      ensureSideState(state, koSide).entryStatusId = fx.spec.statusId;
      const name = STATUS_DEFS[fx.spec.statusId]?.name ?? `异常${fx.spec.statusId}`;
      log?.(`${killer.name} 击败对手，令对方下只出战精灵登场时陷入${name}`);
    } else if (fx.spec?.op === 'onKoFullRestore') {
      consumeEffectCharge(killer, fx);
      killer.hp = killer.maxHp;
      for (const sl of killer.moves || []) {
        if (sl.maxPp != null) sl.pp = sl.maxPp;
      }
      log?.(`${killer.name} 击败对手，恢复全部体力与 PP`);
    }
  }
}

// 7b (entry half) & 11. nextFirstTurnBlockAtk (4995 2012)
export function applySpecEntryHandoffs(state, side, randomFn, log) {
  const ss = state?.sideState?.[side];
  const f = state?.fighters?.[side];
  if (!ss || !f) return;
  if (ss.entryStatusId != null) {
    const sid = ss.entryStatusId;
    ss.entryStatusId = null;
    if (f.hp > 0) {
      const opp = state.fighters?.[1 - side];
      applyStatus(f, sid, null, log, opp, false, randomFn);
    }
  }
  if (ss.nextFirstTurnBlockAtk) {
    ss.nextFirstTurnBlockAtk = false;
    if (f.hp > 0) {
      if (!Array.isArray(f.effects)) f.effects = [];
      f.effects.push({
        id: 2012,
        kind: 'turn',
        turns: 1,
        hits: null,
        shield: null,
        bind: 'self',
        spec: {op: 'blockAttack'},
      });
      log?.(`${f.name} 登场首回合攻击技能无效`);
    }
  }
  if (ss.pendingEntryPrioPenalty && ss.pendingEntryPrioPenalty.turns > 0) {
    const pen = ss.pendingEntryPrioPenalty;
    ss.pendingEntryPrioPenalty = null;
    if (f.hp > 0) {
      if (!Array.isArray(f.effects)) f.effects = [];
      f.effects.push({
        id: 934,
        kind: 'turn',
        turns: pen.turns,
        hits: null,
        shield: null,
        bind: 'self',
        spec: {op: 'priority', a: pen.delta ?? -2},
      });
      log?.(`${f.name} 登场受击杀威慑，${pen.turns} 回合内先制 ${pen.delta ?? -2}`);
    }
  }
}

// 7c. immuneAttackIfAnyStatDown (4930 2316)
export function checkImmuneAttackIfAnyStatDown(target, attacker, log) {
  if (!target?.effects?.length) return false;
  const hasAura = target.effects.some(e => isActiveEffect(e) && e.spec?.op === 'immuneAttackIfAnyStatDown');
  if (!hasAura) return false;
  if (hasStatDown(target) || (attacker && hasStatDown(attacker))) {
    log?.(`${target.name} 因任意一方处于能力下降状态，免疫了本次攻击`);
    return true;
  }
  return false;
}

// 7d. outgoingBonusPinkFromHeal (4930 2528): turnStart heal fallback + afterAttack bonus percent dmg
export function procSpecTurnStart(fighter, healFn, state, log) {
  if (!fighter || fighter.hp <= 0) return false;
  const st = fighter.traitState;
  if (st?.['armor:koHeal']?.a === 1) {
    const frac = st['armor:koHeal'].n || 1;
    st['armor:koHeal'].a = 0;
    const g = healFn(fighter, Math.floor(fighter.maxHp / Math.max(1, frac)));
    st['armor:lastHeal'] = {k: 'counter', a: 1, p: 0, l: 0, b: state?.round ?? 0, e: 0, n: g};
    log?.(`${fighter.name} 击败回血触发，恢复 ${g} 点体力`);
    return true;
  }
  return false;
}

export function procAfterAttackSpecOps(self, target, actx, attackResolved) {
  if (!self?.effects?.length || self.hp <= 0) return;
  for (const fx of [...self.effects]) {
    if (!isActiveEffect(fx)) continue;
    // 2077 (神明送葬): 5 回合内使用技能（含释放当回合及属性技能）吸取对手 280 体力（低半血翻倍），对手掉血 <180 则补 180 真伤+1层同形态标记
    if (fx.spec?.op === 'xieyan2077Drain') {
      if (target && target.hp > 0) {
        const base = fx.spec.amount ?? 280;
        const halfDenom = fx.spec.halfDenom ?? 2;
        const thresh = fx.spec.thresh ?? 180;
        const amt = self.hp * halfDenom < self.maxHp ? base * 2 : base;
        const hpBefore = target.hp;
        const removed = applyChanneledDamage(actx, target, amt, 'fixed');
        const gained = actx.heal ? actx.heal(self, amt) : 0;
        actx.log?.(`${self.name} 神明送葬光环吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
        const lost = Math.max(0, hpBefore - target.hp);
        if (lost < thresh && target.hp > 0) {
          const td = applyChanneledDamage(actx, target, thresh, 'trueDamage');
          const form = self.traitState?.['xy:form']?.v ?? 'shengyu';
          const markKind = form === 'shengyu' ? 'shenggao' : 'xiehui';
          if (!target.traitState) target.traitState = {};
          const m = target.traitState['xy:marks'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, shenggao: 0, xiehui: 0, pendingDec: 0};
          m[markKind] = Math.min(3, (m[markKind] ?? 0) + 1);
          target.traitState['xy:marks'] = m;
          actx.log?.(`${self.name} 吸取不足 ${thresh} 点，附加 ${td} 点真实伤害并追加 1 层${markKind === 'shenggao' ? '圣诰' : '邪诲'}`);
        }
      }
      continue;
    }
    if (!attackResolved || fx.spec?.op !== 'outgoingBonusPinkFromHeal') continue;
    consumeEffectCharge(self, fx);
    const rec = self.traitState?.['armor:lastHeal'];
    const healAmt = rec != null
      ? (rec.n ?? 0)
      : (fx.spec?.healAmount ?? (fx.spec?.healFrac > 0 ? Math.floor(self.maxHp / fx.spec.healFrac) : 0));
    if (rec) rec.a = 0;
    const pct = fx.spec?.pct ?? 100;
    const bonus = Math.floor((healAmt * pct) / 100);
    if (bonus > 0 && target?.hp > 0) {
      const dealt = applyChanneledDamage(actx, target, bonus, 'percent');
      actx.log?.(`${self.name} 附加恢复量 ${pct}% 的百分比伤害 ${dealt} 点`);
    }
  }
}

// 8. blockOffFieldTarget (4946 2574) & OFF_FIELD_BLOCKED channel (4000 薇尔诗): 双方在场精灵无法成为场下精灵的效果目标
export function isOffFieldTargetBlocked(state) {
  if (!state?.fighters) return false;
  if (state.fighters.some(
    f => f && f.hp > 0 && (f.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'blockOffFieldTarget'),
  )) return true;
  return queryRuleAny(RULE_CHANNELS.OFF_FIELD_BLOCKED, { state });
}

/** True when `source` is a benched fighter (in state.teams, not on-field) targeting an on-field `victim`. */
export function isBlockedOffFieldToOnField(state, source, victim) {
  if (!state || !source || !victim || !isOffFieldTargetBlocked(state)) return false;
  if (!state.fighters?.includes(victim)) return false;
  if (state.fighters.includes(source)) return false;
  if (!Array.isArray(state.teams)) return false;
  return state.teams[0]?.includes(source) || state.teams[1]?.includes(source);
}

// 9. priorityBlock (4500 1994 / 4946 2017): 先制效果失效
export function hasPriorityBlockAura(fighter, foe = null) {
  return (fighter?.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'priorityBlock' && e.spec?.actsOn !== 'foe')
    || (foe?.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'priorityBlock' && e.spec?.actsOn === 'foe');
}

// 10. blockStatusHits (3740/4126 1399): 按次数抵挡异常状态
export function consumeBlockStatusHits(fighter, log, statusName) {
  const fx = (fighter?.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'blockStatusHits');
  if (!fx) return false;
  consumeEffectCharge(fighter, fx);
  log?.(`${fighter.name} 免疫了本次异常状态，${statusName}未生效`);
  return true;
}

// 13. onStatUpClearedStatusOrCrit (4995 2271) & onStatUpClearedStatusOrImmune (4911 2039)
export function procSpecStatUpCleared(victim, attacker, clearedCount, ctx) {
  if (!(clearedCount > 0) || !victim || victim.hp <= 0 || !attacker) return false;
  let fired = false;
  const random = ctx?.random ?? Math.random;
  const log = ctx?.log ?? (() => {});
  for (const fx of [...(victim.effects || [])]) {
    if (!isActiveEffect(fx)) continue;
    const op = fx.spec?.op;
    if (op !== 'onStatUpClearedStatusOrCrit' && op !== 'onStatUpClearedStatusOrImmune') continue;
    const rawChance = fx.spec?.chance ?? 100;
    const sid = fx.spec?.statusId;
    const hits = fx.spec?.hits ?? 1;
    let inflicted = false;
    if (attacker.hp > 0 && sid != null) {
      if (ctx?.observed) {
        inflicted = Boolean(ctx.observedStatusSucceeded?.(attacker, sid));
      } else {
        const chance = rawChance < 100 ? consumeStatusChanceBoost(victim, rawChance, log) : rawChance;
        const blocked = rawChance < 100 && Boolean(ctx?.onStatusChance?.(victim, attacker, chance)?.blocked);
        if (!blocked && random() * 100 < chance && !ctx?.blocksStatus?.(attacker, sid)) {
          inflicted = applyStatus(attacker, sid, null, log, victim, false, random);
        } else if (victim?._miZhouResistCap) {
          victim._miZhouResistCap = 0;
        }
      }
    }
    if (!inflicted) {
      if (op === 'onStatUpClearedStatusOrCrit') {
        if (ctx?.grantMustCrit) ctx.grantMustCrit(victim, {hits});
        else victim.mustCritHits = (victim.mustCritHits ?? 0) + hits;
        log(`${victim.name} 异常未触发，下 ${hits} 次攻击必定致命一击`);
      } else {
        if (ctx?.grantAttackImmune) ctx.grantAttackImmune(victim, {hits});
        else victim.attackImmuneHits = (victim.attackImmuneHits ?? 0) + hits;
        log(`${victim.name} 异常未触发，免疫下 ${hits} 次受到的攻击`);
      }
    }
    fired = true;
  }
  return fired;
}

export function flushSpecStatUpCleared(victim, attacker, ctx) {
  if (!victim || !(victim._statUpClearedCount > 0)) return false;
  const count = victim._statUpClearedCount;
  victim._statUpClearedCount = 0;
  return procSpecStatUpCleared(victim, attacker, count, ctx);
}

// 14b. onFoeAttackDefPink (3541 944): 对手使用攻击技能时受到自身防御、特防总和 pct% 的百分比伤害
export function procSpecTriggers(holder, ctx, on) {
  if (!holder || holder.hp <= 0 || !holder.effects?.length) return;
  for (const effect of [...holder.effects]) {
    if (holder.hp <= 0 || !ctx.target || ctx.target.hp <= 0) break;
    if (!isActiveEffect(effect)) continue;
    if (on === 'foeAttack' && effect.spec?.op === 'onFoeAttackDefPink') {
      const defSum = stagedStatOf(holder, 'def', ctx.target) + stagedStatOf(holder, 'spDef', ctx.target);
      const pct = effect.spec.pct ?? 0;
      const amt = Math.floor((defSum * pct) / 100);
      if (amt > 0) {
        const dealt = applyChanneledDamage(ctx, ctx.target, amt, 'percent');
        ctx.log?.(`${holder.name} 触发防特防反制，对 ${ctx.target.name} 造成 ${dealt} 点百分比伤害`);
      }
    }
    if (on === 'foeStatus' && effect.spec?.op === 'wuweiFoeStatusCounter') {
      const frac = Math.max(1, effect.spec.frac ?? 3);
      const amt = Math.floor((holder.maxHp ?? 0) / frac);
      if (amt > 0) {
        const gained = ctx.heal?.(holder, amt) ?? 0;
        const dealt = gained > 0 ? applyChanneledDamage(ctx, ctx.target, gained, 'percent') : 0;
        ctx.log?.(`${holder.name} 反制对手属性技能，恢复 ${gained} 点体力并对 ${ctx.target.name} 造成 ${dealt} 点百分比伤害`);
      }
    }
  }
}

// 12. turnEndDefBuff (4995 165)
// 14a. delayedFixedBomb (3541 571)
// 14c. hitStatusOrFlatGuard (3541 1162)
// 15. turnEndRestoreAllPp (4903 1655)
// 16. turnEndNoHitDrain (3425 1226)
export function procTimedSpecEffects(fighter, ctx, timing) {
  if (!fighter || fighter.hp <= 0 || !fighter.effects?.length) return;
  for (const effect of [...fighter.effects]) {
    if (fighter.hp <= 0) break;
    if (!isActiveEffect(effect)) continue;
    const op = effect.spec?.op;
    if ((timing === 'hit') !== (op === 'hitStatusOrFlatGuard')) continue;

    if (op === 'turnEndDefBuff') {
      const delta = effect.spec.delta ?? 1;
      if (delta !== 0 && ctx.canStage?.(fighter, delta) !== false) {
        const d = addStage(fighter, 'def', delta);
        const sd = addStage(fighter, 'spDef', delta);
        ctx.log?.(`${fighter.name} 回合结束双防提升，防御等级变为 ${d}，特防等级变为 ${sd}`);
      }
      continue;
    }

    if (op === 'delayedFixedBomb') {
      // Caster-bound (`actsOn: 'foe'`) bombs detonate on caster's T+a[0] action in procSkillAuras;
      // target-bound bombs (legacy/test direct push) detonate on final turnEnd before 1 -> 0.
      if (effect.spec?.actsOn === 'foe') continue;
      if (effect.turns === 1 && !effect._detonated) {
        effect._detonated = true;
        const amt = effect.spec.amount ?? 0;
        if (amt > 0) {
          const caster = (effect.spec.sourceSide != null && ctx.state?.fighters?.[effect.spec.sourceSide])
            ? ctx.state.fighters[effect.spec.sourceSide]
            : ctx.target;
          const bombCtx = {...ctx, self: caster, target: fighter};
          const dealt = applyChanneledDamage(bombCtx, fighter, amt, 'fixed');
          ctx.log?.(`${fighter.name} 受到延迟引爆的 ${dealt} 点固定伤害`);
        }
      }
      continue;
    }

    if (op === 'hitStatusOrFlatGuard') {
      const rawChance = effect.spec.chance ?? 100;
      const sid = effect.spec.statusId;
      const hits = effect.spec.hits ?? 1;
      const reduce = effect.spec.reduce ?? 0;
      let inflicted = false;
      if (ctx.target?.hp > 0 && sid != null) {
        if (ctx.observed) {
          inflicted = Boolean(ctx.observedStatusSucceeded?.(ctx.target, sid));
        } else {
          const chance = rawChance < 100 ? consumeStatusChanceBoost(fighter, rawChance, ctx.log) : rawChance;
          const blocked = rawChance < 100 && Boolean(ctx.onStatusChance?.(fighter, ctx.target, chance)?.blocked);
          if (!blocked && ctx.random() * 100 < chance && !ctx.blocksStatus?.(ctx.target, sid)) {
            inflicted = applyStatus(ctx.target, sid, null, ctx.log, fighter, false, ctx.random);
          } else if (fighter?._miZhouResistCap) {
            fighter._miZhouResistCap = 0;
          }
        }
      }
      if (!inflicted && reduce > 0) {
        fighter.effects.push({
          id: effect.id ?? 1162,
          kind: 'turn',
          turns: null,
          hits: null,
          shield: null,
          bind: 'self',
          spec: {op: 'incoming', kind: 'attack', flat: reduce, left: hits},
        });
        ctx.log?.(`${fighter.name} 命中后异常未触发，下 ${hits} 次受到的攻击伤害减少 ${reduce} 点`);
      }
      continue;
    }

    if (op === 'turnEndRestoreAllPp') {
      const amount = effect.spec.amount ?? 0;
      if (amount > 0) {
        let restoredTotal = 0;
        for (const sl of fighter.moves || []) {
          const cap = sl.maxPp ?? sl.pp;
          const add = Math.min(amount, Math.max(0, cap - sl.pp));
          if (add > 0) {
            sl.pp += add;
            restoredTotal += add;
          }
        }
        if (restoredTotal > 0) {
          ctx.log?.(`${fighter.name} 回合结束恢复全技能各 ${amount} 点 PP`);
        }
      }
      const foeDrain = effect.spec.foeDrain ?? effect.spec.foePpDrain ?? effect.spec.foeCost ?? effect.spec.drainFoe ?? 0;
      if (foeDrain > 0 && ctx.target?.hp > 0) {
        let drainedAny = false;
        for (const sl of ctx.target.moves || []) {
          if (sl.pp > 0) {
            sl.pp = Math.max(0, sl.pp - foeDrain);
            drainedAny = true;
          }
        }
        if (drainedAny) {
          markPpCleared(ctx.target, ctx.state?.round ?? ctx.round);
          ctx.log?.(`${fighter.name} 回合结束扣除 ${ctx.target.name} 全技能 ${foeDrain} 点 PP`);
        }
      }
      continue;
    }

    if (op === 'turnEndClearFoeRound') {
      fighter.effects = fighter.effects.filter(e => e !== effect);
      if (ctx.target?.hp > 0) {
        const res = ctx.clearRound?.(ctx.target);
        if ((res?.cleared ?? 0) > 0) {
          ctx.log?.(`${fighter.name} 回合结束消除了 ${ctx.target.name} 的回合类效果`);
        }
      }
      continue;
    }

    if (op === 'turnEndNoHitDrain') {
      const round = ctx.state?.round;
      const tookAttackHit = round != null && fighter.lastAttackTakenRound === round;
      if (!tookAttackHit && ctx.target?.hp > 0) {
        const amt = effect.spec.amount ?? 0;
        if (amt > 0) {
          const {removed, gained} = drainFrom(ctx, ctx.target, amt, 'fixed');
          ctx.log?.(`${fighter.name} 当回合未受到攻击伤害，吸取 ${ctx.target.name} ${removed} 点体力并恢复 ${gained} 点体力`);
        }
      }
      continue;
    }
  }
}

// 18. mark:ppCleared (4000 2491 自由之荣光)
export function markPpCleared(target, round) {
  if (!target || round == null) return;
  if (!target.traitState) target.traitState = {};
  target.traitState['mark:ppCleared'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
}

export function snapshotMovePps(fighter) {
  if (!fighter?.moves?.length) return null;
  return fighter.moves.map(m => m.pp ?? 0);
}

export function checkFoePpDropAndMark(fighter, beforePps, round) {
  if (!fighter?.moves?.length || !beforePps || round == null) return false;
  for (let idx = 0; idx < fighter.moves.length && idx < beforePps.length; idx++) {
    if ((fighter.moves[idx].pp ?? 0) < beforePps[idx]) {
      markPpCleared(fighter, round);
      return true;
    }
  }
  return false;
}

const CARRIED_HOOK_BITS = Object.freeze({
  onBattleStart: 1,
  onEntry: 2,
  onLethal: 4,
  actionEnd: 8,
  turnEnd: 16,
});

const _moveCarriedHookCache = new WeakMap();
const _dataCarriedHookCache = new WeakMap();
const _movesCarriedMaskCache = new WeakMap();

function getMoveCarriedHookInfo(mv, SKILL_EFFECTS) {
  if (!mv?.SideEffect?.length) return null;
  let rec = _moveCarriedHookCache.get(mv);
  const regSize = SKILL_EFFECTS.size;
  if (rec !== undefined && rec.regSize === regSize && rec.regRef === SKILL_EFFECTS) {
    return rec.hooks;
  }
  let hooks = null;
  const se = mv.SideEffect;
  for (let i = 0; i < se.length; i++) {
    const def = SKILL_EFFECTS.get(se[i]);
    if (!def?.hooks?.length) continue;
    if (!hooks) hooks = new Set();
    for (let j = 0; j < def.hooks.length; j++) hooks.add(def.hooks[j]);
  }
  _moveCarriedHookCache.set(mv, {regSize, regRef: SKILL_EFFECTS, hooks});
  return hooks;
}

function getDataCarriedCache(data, SKILL_EFFECTS) {
  const arr = data.moves;
  const regSize = SKILL_EFFECTS.size;
  let dc = _dataCarriedHookCache.get(data);
  if (dc && dc.regSize === regSize && dc.regRef === SKILL_EFFECTS && dc.movesRef === arr && dc.movesLen === arr.length) {
    return dc;
  }
  dc = {
    regSize,
    regRef: SKILL_EFFECTS,
    movesRef: arr,
    movesLen: arr.length,
    maskByMoveId: new Map(),
    extraByMoveId: new Map(),
  };
  _dataCarriedHookCache.set(data, dc);
  return dc;
}

function getMoveIdCarriedMask(dc, id, data, getMoveById, SKILL_EFFECTS) {
  let mask = dc.maskByMoveId.get(id);
  if (mask !== undefined) return mask;
  const mv = getMoveById(data, id);
  mask = 0;
  const se = mv?.SideEffect;
  if (se?.length) {
    let extra = null;
    for (let i = 0; i < se.length; i++) {
      const def = SKILL_EFFECTS.get(se[i]);
      const hooks = def?.hooks;
      if (!hooks?.length) continue;
      for (let j = 0; j < hooks.length; j++) {
        const hName = hooks[j];
        const bit = CARRIED_HOOK_BITS[hName];
        if (bit) mask |= bit;
        else {
          if (!extra) extra = new Set();
          extra.add(hName);
        }
      }
    }
    if (extra) dc.extraByMoveId.set(id, extra);
  }
  dc.maskByMoveId.set(id, mask);
  return mask;
}

function getFighterCarriedMaskRec(moves, data, getMoveById, SKILL_EFFECTS) {
  const dc = getDataCarriedCache(data, SKILL_EFFECTS);
  const len = moves.length;
  let rec = _movesCarriedMaskCache.get(moves);
  if (rec && rec.dc === dc && rec.len === len) {
    if (len <= 5) {
      if (
        (len < 1 || rec.id0 === moves[0].id)
        && (len < 2 || rec.id1 === moves[1].id)
        && (len < 3 || rec.id2 === moves[2].id)
        && (len < 4 || rec.id3 === moves[3].id)
        && (len < 5 || rec.id4 === moves[4].id)
      ) {
        return rec;
      }
    } else {
      let match = true;
      for (let i = 0; i < len; i++) {
        if (rec.ids[i] !== moves[i].id) { match = false; break; }
      }
      if (match) return rec;
    }
  }
  let mask = 0;
  let extra = null;
  for (let i = 0; i < len; i++) {
    const id = moves[i].id;
    mask |= getMoveIdCarriedMask(dc, id, data, getMoveById, SKILL_EFFECTS);
    if (dc.extraByMoveId.size > 0) {
      const ex = dc.extraByMoveId.get(id);
      if (ex) {
        if (!extra) extra = new Set(ex);
        else for (const hName of ex) extra.add(hName);
      }
    }
  }
  if (len <= 5) {
    rec = {
      dc,
      len,
      id0: len > 0 ? moves[0].id : 0,
      id1: len > 1 ? moves[1].id : 0,
      id2: len > 2 ? moves[2].id : 0,
      id3: len > 3 ? moves[3].id : 0,
      id4: len > 4 ? moves[4].id : 0,
      ids: null,
      mask,
      extra,
    };
  } else {
    const ids = new Array(len);
    for (let i = 0; i < len; i++) ids[i] = moves[i].id;
    rec = { dc, len, id0: 0, id1: 0, id2: 0, id3: 0, id4: 0, ids, mask, extra };
  }
  _movesCarriedMaskCache.set(moves, rec);
  return rec;
}

/** Generic carried-skill passive hook dispatcher (onBattleStart / onEntry / onLethal / actionEnd / turnEnd). */
export function hasCarriedSkillHook(fighter, hookName, data, getMoveById, _parseEffects, SKILL_EFFECTS) {
  const moves = fighter?.moves;
  if (!moves?.length || !data) return false;
  if (data.moves?.length > 32) {
    const rec = getFighterCarriedMaskRec(moves, data, getMoveById, SKILL_EFFECTS);
    const bit = CARRIED_HOOK_BITS[hookName];
    if (bit) return (rec.mask & bit) !== 0;
    return Boolean(rec.extra && rec.extra.has(hookName));
  }
  for (let i = 0; i < moves.length; i++) {
    const mv = getMoveById(data, moves[i].id);
    if (!mv?.SideEffect?.length) continue;
    const hooks = getMoveCarriedHookInfo(mv, SKILL_EFFECTS);
    if (hooks && hooks.has(hookName)) return true;
  }
  return false;
}

/**
 * Dispatch carried-skill passive hook on `owner`.
 * `ctxOrFactory` may be a pre-built context object OR a zero-arg factory `() => ctx`
 * that is invoked lazily ONLY when at least one carried move matches `hookName`.
 */
export function dispatchCarriedSkillHook(hookName, owner, ctxOrFactory, data, getMoveById, parseEffects, SKILL_EFFECTS) {
  const moves = owner?.moves;
  if (!moves?.length || !data) return false;
  const useFastCache = data.moves?.length > 32;
  let dc = null;
  const bit = CARRIED_HOOK_BITS[hookName] || 0;
  if (useFastCache) {
    const rec = getFighterCarriedMaskRec(moves, data, getMoveById, SKILL_EFFECTS);
    if (bit ? (rec.mask & bit) === 0 : !(rec.extra && rec.extra.has(hookName))) {
      return false;
    }
    dc = rec.dc;
  }
  let ctx = null;
  let fired = false;
  for (let i = 0; i < moves.length; i++) {
    const sl = moves[i];
    if (useFastCache) {
      const mMask = getMoveIdCarriedMask(dc, sl.id, data, getMoveById, SKILL_EFFECTS);
      if (bit ? (mMask & bit) === 0 : !(dc.extraByMoveId.get(sl.id)?.has(hookName))) continue;
    }
    const mv = getMoveById(data, sl.id);
    if (!mv?.SideEffect?.length) continue;
    if (!useFastCache) {
      const hooks = getMoveCarriedHookInfo(mv, SKILL_EFFECTS);
      if (!hooks || !hooks.has(hookName)) continue;
    }
    let parsed;
    try {
      parsed = parseEffects(mv);
    } catch {
      continue;
    }
    for (let j = 0; j < parsed.length; j++) {
      const eff = parsed[j];
      const def = SKILL_EFFECTS.get(eff.id);
      if (!def?.hooks?.includes(hookName)) continue;
      if (ctx === null) ctx = typeof ctxOrFactory === 'function' ? ctxOrFactory() : ctxOrFactory;
      def.apply({...ctx, hook: hookName, owner, move: ctx.move ?? mv, slot: ctx.slot ?? sl}, eff.args);
      fired = true;
    }
  }
  return fired;
}
