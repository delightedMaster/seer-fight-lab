// Shared mechanics for skill SideEffects and trait primitives.
// Logging stays with the caller so skill text can stay byte-for-byte.
import {gemById, GEM_PP_KEEP} from '../equipment/gems.mjs';
import {hasSubjugated} from '../statuses.mjs';
import {createDamageResult} from '../damage-result.mjs';
import {fighterSide as findFighterSide, effectiveMaxHpOf} from '../traits/spirit-helpers.mjs';
import {RULE_CHANNELS, queryRuleAny, runRuleHooks} from '../kernel/rule-center.mjs';
import {BATTLE_EVENTS, emitBattleEvent} from '../kernel/event-center.mjs';
export {effectiveMaxHpOf};
import {
  applyPinkOutgoingAmp,
  isOffFieldTargetBlocked,
  markPpCleared,
} from './spec-op-handlers.mjs';
import {
  STAT_KEYS,
  STAT_NAMES,
  GAME_STAT_KEYS,
  GAME_STAT_NAMES,
  gameStatKey,
  gameStatName,
  resolveStageKey,
  hasStatUp,
  hasStatDown,
  clearStageSign,
  clearStagesDetailed,
  addStage,
} from '../kernel/stage-pipeline.mjs';
export {
  STAT_KEYS,
  STAT_NAMES,
  GAME_STAT_KEYS,
  GAME_STAT_NAMES,
  gameStatKey,
  gameStatName,
  resolveStageKey,
  hasStatUp,
  hasStatDown,
  clearStageSign,
  addStage,
};

export function healAmount(fighter, spec, dealt = 0, roundDmg = 0) {
  if (spec.full) return fighter.maxHp - fighter.hp;
  if (spec.flat != null) return spec.flat;
  if (spec.fraction != null) return fighter.maxHp / spec.fraction;
  if (spec.percentMax != null) return fighter.maxHp * spec.percentMax / 100;
  if (spec.ofDamage != null) return dealt * spec.ofDamage / 100;
  if (spec.ofRoundDamage != null) return roundDmg * spec.ofRoundDamage / 100;
  throw Error('治疗参数无效');
}

export function damageAmount(self, target, spec, dealt = 0) {
  if (spec.fixed != null) return spec.fixed;
  if (spec.percentMax != null) {
    const base = spec.of === 'self' ? self.maxHp : target.maxHp;
    return base * spec.percentMax / 100;
  }
  if (spec.percentLost != null) {
    const who = spec.of === 'self' ? self : target;
    return (who.maxHp - who.hp) * spec.percentLost / 100;
  }
  if (spec.ofDamage != null) return dealt * spec.ofDamage / 100;
  if (spec.fractionOfDamage != null) return dealt / spec.fractionOfDamage;
  if (spec.fractionOfMax != null) return target.maxHp / spec.fractionOfMax;
  throw Error('伤害参数无效');
}

// Same-source shields replenish their own remaining points without capping other grants.
export function replenishGuards(ctx, source, shield, barrier) {
  const f = ctx.self;
  f.traitState ??= {};
  for (const [field, cap] of [['shield', shield], ['barrier', barrier]]) {
    const key = `guardSource:${source}:${field}`;
    const record = f.traitState[key] ??= {k: 'counter', a: 1, l: 0, b: 0, p: 0, e: 0, n: 0};
    record.n = Math.min(record.n, f[field] ?? 0);
    const gain = cap - record.n;
    if (gain > 0) record.n += (field === 'shield' ? ctx.addShield(f, gain) : ctx.addBarrier(f, gain)) ?? 0;
  }
}

/** Optional shield-break hook registered by meta-batch1b.mjs to avoid circular imports. */
let shieldBreakHandler = null;
export function registerShieldBreakHandler(fn) {
  shieldBreakHandler = typeof fn === 'function' ? fn : null;
}

/**
 * Standard in-battle shield clearing primitive (SYS-10).
 * Clears `fighter.shield` to 0 and triggers `procShieldBreakAuras` whenever shield transitioned from > 0 to 0.
 *
 * @param {object} fighter
 * @param {object | null} [foe=null]
 * @param {object | null} [ctx=null]
 * @param {{ triggerBreak?: boolean }} [options={}]
 * @returns {number} Previous shield points removed.
 */
export function breakShield(fighter, foe = null, ctx = null, { triggerBreak = true } = {}) {
  if (!fighter) return 0;
  const prev = fighter.shield ?? 0;
  fighter.shield = 0;
  if (triggerBreak && prev > 0 && ctx && shieldBreakHandler) {
    shieldBreakHandler(fighter, foe, ctx);
  }
  return prev;
}

/** Silent reset of shield (for switch-out / initialization; does NOT trigger break auras). */
export function resetShield(fighter) {
  if (fighter) fighter.shield = 0;
}

/** Optional stat-up-cleared reaction hook registered by meta-batch1.mjs to avoid circular imports. */
let statUpClearedHandler = null;
export function registerStatUpClearedHandler(fn) {
  statUpClearedHandler = typeof fn === 'function' ? fn : null;
}

/**
 * Standard opponent stat-up clearing primitive (SYS-05).
 * Enforces `ctx.blocksClearStatUp(target)` and `lockStatUp` / `lockStatUpClearOnly`,
 * and dispatches `procStatUpClearedAuras` + `procSpecStatUpCleared` once without double-firing.
 *
 * @param {object} ctx
 * @param {object} target
 * @param {{ keys?: string[], ignoreLock?: boolean, notifyAuras?: boolean, attacker?: object | null }} [options={}]
 * @returns {{ changed: boolean, blocked: boolean, count: number, clearedKeys: string[], clearedMap: object, totalStages: number }}
 */
export function clearFoeStatUps(ctx, target, options = {}) {
  if (!target?.stages) {
    return { changed: false, blocked: false, count: 0, clearedKeys: [], clearedMap: {}, totalStages: 0 };
  }
  const {
    keys = STAT_KEYS,
    ignoreLock = false,
    notifyAuras = true,
    attacker = ctx?.self ?? null,
  } = options ?? {};
  if (!ignoreLock && ctx?.blocksClearStatUp?.(target)) {
    return { changed: false, blocked: true, count: 0, clearedKeys: [], clearedMap: {}, totalStages: 0 };
  }
  const res = clearStagesDetailed(target, 'up', { keys, ignoreLock, trackClearedCount: false });
  const count = res.clearedKeys.length;
  if (notifyAuras && count > 0 && attacker && attacker !== target && statUpClearedHandler) {
    statUpClearedHandler(target, attacker, count, ctx);
  }
  return { ...res, count };
}

/** Canonical bench liveness guard (SYS-12): excludes KO'd and vanished (消逝) members. */
export function isBenchActive(member) {
  return Boolean(member && member.hp > 0 && !member.vanished);
}

// direct: plain HP. fixed/percent: pink (barrier). trueDamage: ignores shields.
export function applyChanneledDamage(ctx, target, amount, channel, extraMeta = null) {
  let effectiveChannel = channel;
  const engineHandlesChanneled = Boolean(ctx.state && (typeof ctx.damage?.detailed === 'function' || typeof ctx.damageDetailed === 'function'));
  if (!engineHandlesChanneled) {
    if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && hasSubjugated(ctx.self)) {
      ctx.log?.(`${ctx.self.name} 处于臣服状态，无法造成固定/百分比伤害`);
      return 0;
    }
    if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && ctx.self?.type === 223 && (ctx.self?.traitState?.['counter:shentu']?.n ?? 0) > 0) {
      effectiveChannel = 'trueDamage';
    }
  }
  const attSide = ctx.side ?? findFighterSide(ctx.state, ctx.self);
  const benchBypass = (effectiveChannel === 'fixed' || effectiveChannel === 'percent')
    && attSide >= 0
    && !isOffFieldTargetBlocked(ctx.state)
    && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state: ctx.state, side: attSide, channel: effectiveChannel });
  // 粉伤管线（抗性 → 免疫 → 免减 → 增粉 → 锁粉 → 护罩）由 engine.mjs damage() 统一按序执行；
  // 仅在无 engine state 的独立轻量单测 mock 中保留兜底增粉。
  let effectiveAmount = amount;
  let pinkAmped = false;
  if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && !ctx.state) {
    effectiveAmount = applyPinkOutgoingAmp(ctx.self, effectiveAmount);
    pinkAmped = true;
  }
  const meta = {
    channel: effectiveChannel,
    source: ctx.self,
    ...(pinkAmped ? {_pinkAmped: true} : {}),
    ...(benchBypass ? {ignoreImmunity: true, ignoreResistance: true} : {}),
    ...(extraMeta || {}),
  };
  if (effectiveChannel === 'trueDamage') return ctx.damage(target, ctx.applyTrue(target, effectiveAmount), meta);
  if (effectiveChannel === 'direct') return ctx.damage(target, effectiveAmount, meta);
  const rawPink = typeof ctx.applyPink === 'function' ? ctx.applyPink(target, effectiveAmount) : Math.max(0, Math.floor(effectiveAmount));
  const dealt = ctx.damage(target, rawPink, meta);
  if (!engineHandlesChanneled && effectiveChannel === 'fixed' && dealt > 0 && ctx.state) {
    ctx.state.roundFixedDmg = (ctx.state.roundFixedDmg ?? 0) + dealt;
  }
  return dealt;
}

// Drain removes HP directly and heals the attacker by the HP actually removed.
/**
 * Same channel/rules as `applyChanneledDamage`, returning a read-only `DamageResult`
 * so callers can distinguish immunity/resistance (`prevented`/`resisted`) from barrier absorption (`barrierAbsorbed`).
 */
export function applyChanneledDamageResult(ctx, target, amount, channel, extraMeta = null) {
  let effectiveChannel = channel;
  const engineHandlesChanneled = Boolean(ctx.state && (typeof ctx.damage?.detailed === 'function' || typeof ctx.damageDetailed === 'function'));
  if (!engineHandlesChanneled) {
    if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && hasSubjugated(ctx.self)) {
      ctx.log?.(`${ctx.self.name} 处于臣服状态，无法造成固定/百分比伤害`);
      return createDamageResult({channel: effectiveChannel, rawDamage: amount, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'subjugated'});
    }
    if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && ctx.self?.type === 223 && (ctx.self?.traitState?.['counter:shentu']?.n ?? 0) > 0) {
      effectiveChannel = 'trueDamage';
    }
  }
  const attSide = ctx.side ?? findFighterSide(ctx.state, ctx.self);
  const benchBypass = (effectiveChannel === 'fixed' || effectiveChannel === 'percent')
    && attSide >= 0
    && !isOffFieldTargetBlocked(ctx.state)
    && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state: ctx.state, side: attSide, channel: effectiveChannel });
  let effectiveAmount = amount;
  let pinkAmped = false;
  if ((effectiveChannel === 'fixed' || effectiveChannel === 'percent') && !ctx.state) {
    effectiveAmount = applyPinkOutgoingAmp(ctx.self, effectiveAmount);
    pinkAmped = true;
  }
  const meta = {
    channel: effectiveChannel,
    source: ctx.self,
    ...(pinkAmped ? {_pinkAmped: true} : {}),
    ...(benchBypass ? {ignoreImmunity: true, ignoreResistance: true} : {}),
    ...(extraMeta || {}),
  };
  const runDetailed = (tgt, amt) => {
    if (typeof ctx.damageDetailed === 'function') return ctx.damageDetailed(tgt, amt, meta);
    const hpLoss = ctx.damage(tgt, amt, meta);
    return createDamageResult({channel: effectiveChannel, rawDamage: amt, preShieldAmount: amt, dealtDamage: hpLoss, hpLoss, reason: hpLoss > 0 ? 'ok' : 'zero'});
  };
  if (effectiveChannel === 'trueDamage') return runDetailed(target, ctx.applyTrue(target, effectiveAmount));
  if (effectiveChannel === 'direct') return runDetailed(target, effectiveAmount);
  const rawPink = typeof ctx.applyPink === 'function' ? ctx.applyPink(target, effectiveAmount) : Math.max(0, Math.floor(effectiveAmount));
  const res = runDetailed(target, rawPink);
  if (!engineHandlesChanneled && effectiveChannel === 'fixed' && res.hpLoss > 0 && ctx.state) {
    ctx.state.roundFixedDmg = (ctx.state.roundFixedDmg ?? 0) + res.hpLoss;
  }
  return res;
}

/**
 * Drain HP from `target` through the specified pink/direct channel and heal `ctx.self`
 * independently by the nominal drain amount (per 《术语一览·一》吸血 & BWIKI《对战机制》:
 * opponent resistance, barrier, or pink immunity reduces damage taken without shrinking healing).
 *
 * @param {object} ctx
 * @param {object} target
 * @param {number} amount
 * @param {'percent' | 'fixed' | 'direct'} [channel='percent']
 * @param {object | null} [extraMeta=null]
 * @returns {{ removed: number, gained: number, damageResult: object }}
 */
export function drainFrom(ctx, target, amount, channel = 'percent', extraMeta = null) {
  const raw = Math.max(0, Math.floor(amount ?? 0));
  const effectiveChannel = channel === 'fixed' || channel === 'percent' || channel === 'direct' ? channel : 'percent';
  if (!target || target.hp <= 0 || raw <= 0) {
    return {
      removed: 0,
      gained: 0,
      damageResult: createDamageResult({channel: effectiveChannel, rawDamage: 0, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, reason: 'zero'}),
    };
  }
  const damageResult = applyChanneledDamageResult(ctx, target, raw, effectiveChannel, extraMeta);
  const removed = damageResult.hpLoss;
  const gained = typeof ctx.heal === 'function' ? ctx.heal(ctx.self, raw) : 0;
  return {removed, gained, damageResult};
}

// Same arithmetic as engine.mjs stagedStat (kept here because effects cannot import the engine).
export function stagedStatOf(fighter, key, foe) {
  const n = fighter.stages[key];
  const copyId = (key === 'atk' || key === 'spAtk') ? 51 : (key === 'def' || key === 'spDef') ? 45 : 0;
  const base = foe && copyId && fighter.effects?.some(e => e.id === copyId && e.turns > 0) ? foe.stats[key] : fighter.stats[key];
  return base * (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
}

/**
 * Record an outgoing damage boost into `ctx`. Generic boosts accumulate into additive
 * `ampAddPct` (AMP phase); extra boosts accumulate into multiplicative `ampExtraMuls`
 * (AMP_EXTRA phase). Also updates `ctx.outgoingMul` so isolated hook tests still observe it.
 */
export function applyOutgoingAmp(ctx, pct, opts = {}) {
  if (opts != null && typeof opts !== 'object') {
    throw new TypeError('applyOutgoingAmp third argument must be an options object like {extra: true}');
  }
  const {extra = false} = opts ?? {};
  if (!pct) return false;
  const factor = 1 + pct / 100;
  if (factor <= 0) return false;
  ctx.outgoingMul *= factor;
  ctx._trackedOutMul = (ctx._trackedOutMul ?? 1) * factor;
  if (extra) {
    if (!ctx.ampExtraMuls) ctx.ampExtraMuls = [];
    ctx.ampExtraMuls.push(factor);
  } else {
    ctx.ampAddPct = (ctx.ampAddPct ?? 0) + pct;
  }
  return true;
}

/**
 * True when bench fighters on `side` are protected from HP and PP reductions
 * (delegated to `RULE_CHANNELS.BENCH_PROTECT_TEAM`, e.g. 4500 武心婵 / 3711 圣光莫妮卡 5 层宁界).
 */
export function isBenchProtected(state, side, { channel = 'both', benchFighter = null } = {}) {
  if (!state || side < 0 || side > 1) return false;
  return queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state, side, channel, benchFighter });
}

/** Snapshot bench HP (all team battles, for SE 2532 offFieldDmgTaken) & move PP (when bench protection may apply). */
export function snapshotBenchResources(state) {
  if (!Array.isArray(state?.teams)) return null;
  const hasBench = (state.teams[0]?.length ?? 0) > 1 || (state.teams[1]?.length ?? 0) > 1;
  if (!hasBench) return null;
  const trackPp = isBenchProtected(state, 0, { channel: 'pp' }) || isBenchProtected(state, 1, { channel: 'pp' });
  const sides = [[], []];
  for (let s = 0; s < 2; s++) {
    const act = state.active?.[s];
    const team = state.teams[s] || [];
    for (let k = 0; k < team.length; k++) {
      if (k === act) continue;
      const m = team[k];
      sides[s].push({
        slot: k,
        fighter: m,
        hp: m.hp,
        pps: trackPp ? (m.moves || []).map(sl => sl.pp) : null,
      });
    }
  }
  return { sides, trackPp };
}

/** Restore any decreased HP or PP on protected bench slots, accumulate actual off-field HP loss into sideState[s].offFieldDmgTaken (SE 2532), and return a refreshed snapshot. */
export function syncBenchGuard(state, snap, log) {
  if (snap && Array.isArray(state?.teams)) {
    for (let s = 0; s < 2; s++) {
      const hpProtected = isBenchProtected(state, s, { channel: 'hp' });
      const ppProtected = isBenchProtected(state, s, { channel: 'pp' });
      const curAct = state.active?.[s];
      let sideOffDmg = 0;
      for (const entry of snap.sides[s]) {
        if (entry.slot === curAct) continue;
        const m = entry.fighter;
        let hpBlocked = false;
        let ppBlocked = false;
        if (m.hp < entry.hp) {
          if (hpProtected || isBenchProtected(state, s, { channel: 'hp', benchFighter: m })) {
            m.hp = entry.hp;
            hpBlocked = true;
          } else {
            sideOffDmg += entry.hp - m.hp;
          }
        }
        if (ppProtected && entry.pps) {
          for (let j = 0; j < entry.pps.length; j++) {
            if (m.moves?.[j] && m.moves[j].pp < entry.pps[j]) {
              m.moves[j].pp = entry.pps[j];
              ppBlocked = true;
            }
          }
        }
        if (hpBlocked || ppBlocked) {
          const what = hpBlocked && ppBlocked ? '体力与 PP' : (hpBlocked ? '体力' : 'PP');
          log?.(`场下保护生效，阻止了 ${m.name} 场下${what}减少`);
        }
      }
      if (sideOffDmg > 0) {
        if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
        if (!state.sideState[s] || typeof state.sideState[s] !== 'object') state.sideState[s] = {};
        state.sideState[s].offFieldDmgTaken = (state.sideState[s].offFieldDmgTaken ?? 0) + sideOffDmg;
      }
    }
  }
  return snapshotBenchResources(state);
}

export function clearMoveSlotsPp(target, slots, ctx) {
  if (ctx?.state?.teams) {
    const tSide = findFighterSide(ctx.state, target);
    if (tSide >= 0 && target !== ctx.state.fighters?.[tSide] && isBenchProtected(ctx.state, tSide, { channel: 'pp' })) {
      ctx?.log?.(`场下保护生效，阻止了 ${target.name} 场下 PP 被清除`);
      return false;
    }
  }
  let changed = false;
  const pvp = (ctx?.state?.boss ?? 0) === 0;
  const turnsOnField = target.turnsOnField ?? ctx?.state?.round ?? 1;
  const gemsData = ctx?.state?.data?.gems;
  const random = ctx?.random ?? Math.random;
  const qhLayers = Math.max(0, Math.min(4, target?.traitState?.['counter:qionghua']?.n ?? 0));
  let qhTriggered = false;
  for (const slot of slots) {
    if (slot.pp <= 0) continue;
    let keep = 0;
    let keepByGem = false;
    let keepByQh = false;
    let keepByJin = false;
    if (pvp && slot.gemId) {
      const gem = gemById(slot.gemId, gemsData);
      for (const eff of gem?.skillEffects ?? []) {
        const rule = GEM_PP_KEEP[eff.id];
        if (rule && turnsOnField <= rule.rounds && random() * 100 < rule.chancePct) {
          const gKeep = Math.min(slot.pp, rule.keepPp);
          if (gKeep > keep) { keep = gKeep; keepByGem = true; }
        }
      }
    }
    if (qhLayers > 0) {
      const qKeep = Math.min(slot.pp, qhLayers);
      if (qKeep > 0) {
        if (qKeep >= keep) { keep = qKeep; keepByQh = true; keepByGem = false; }
        qhTriggered = true;
      }
    }
    const jinKeep = ctx?.onClearPpKeep ? ctx.onClearPpKeep(target, slot) : 0;
    if (jinKeep > keep) {
      keep = jinKeep;
      keepByJin = true;
      keepByQh = false;
      keepByGem = false;
    }
    if (keep > 0) {
      if (slot.pp > keep) { slot.pp = keep; changed = true; }
      if (keepByJin) ctx?.log?.(`${target.name} 的 ${slot.name || slot.id} 触发「金之肃革」，保留 ${slot.pp} 点 PP`);
      else if (keepByQh) ctx?.log?.(`${target.name} 的 ${slot.name || slot.id} 触发琼华之庇，保留 ${slot.pp} 点 PP`);
      else if (keepByGem) ctx?.log?.(`${target.name} 的 ${slot.name} 触发活力保留宝石，保留 ${slot.pp} 点 PP`);
    } else {
      slot.pp = 0;
      changed = true;
    }
  }
  if (qhTriggered) {
    const foe = (ctx?.self && ctx.self !== target)
      ? ctx.self
      : (ctx?.state?.fighters ? ctx.state.fighters.find(f => f && f !== target) : null);
    if (foe && foe.hp > 0) {
      if (!Array.isArray(foe.effects)) foe.effects = [];
      foe.effects.push({
        id: 2072, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
        spec: {op: 'priorityBlock'},
      });
      ctx?.log?.(`${target.name} 琼华之庇触发成功，${foe.name} 直到下回合结束先制效果失效`);
    }
  }
  if (changed && ctx?.self !== target) {
    markPpCleared(target, ctx?.state?.round ?? ctx?.round);
  }
  return changed;
}

export const GLORY_DEFAULT_CAP = 5;

export function gloryLayers(fighter) {
  return fighter?.gloryLayers ?? 0;
}

export function gloryCap(fighter) {
  const node = (fighter?.traits || []).find(n => n.op === 'glorySoul');
  if (node?.cap != null) return node.cap;
  return fighter?.isAdv === 1 ? 6 : GLORY_DEFAULT_CAP;
}

export function gloryNoConsumeFifth(fighter) {
  const cap = gloryCap(fighter);
  return gloryLayers(fighter) >= cap && (fighter?.traits || []).some(n => n.op === 'glorySoul' && n.noConsumeFifthAtMax);
}

export function gainGloryLayers(fighter, amount, log) {
  if (!fighter || !(amount > 0)) return false;
  const before = gloryLayers(fighter);
  const cap = gloryCap(fighter);
  const next = Math.min(cap, before + amount);
  fighter.gloryLayers = next;
  log?.(`${fighter.name} 获得 ${amount} 层神耀能量（当前 ${next}/${cap} 层）`);
  return next > before;
}

export function typeComponents(typeId, types) {
  if (typeId == null || !Array.isArray(types)) return [];
  const rec = types.find(t => t.id === typeId);
  return Array.isArray(rec?.en) ? rec.en : [];
}

/** Shared counter helpers for effectDes 292 「魔王咒怨」 (4762 咤克斯 & 4761 琉梦 SE #2305). */
export function devilCurseLayers(f) {
  return Math.max(0, f?.traitState?.['counter:devilCurse']?.n ?? 0);
}

export function addDevilCurse(f, delta, log) {
  if (!(delta > 0)) return 0;
  if (!f.traitState) f.traitState = {};
  const rec = f.traitState['counter:devilCurse'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n += delta;
  f.traitState['counter:devilCurse'] = rec;
  log?.(`${f.name} 获得 ${delta} 层「魔王咒怨」（当前 ${rec.n} 层）`);
  return rec.n;
}

/**
 * Apply typed attribute-scaled soul/skill damage (scaled by type effectiveness, settled via attribute channel).
 */
export function applyTypedSoulDamage(ctx, target, baseAmount, typeId, label) {
  if (!target || target.hp <= 0 || baseAmount <= 0) return 0;
  const mult = ctx.effectiveness ? ctx.effectiveness(typeId, target.type) : 1;
  const raw = Math.floor(baseAmount * mult);
  if (raw <= 0) return 0;
  const dealt = ctx.damage(target, raw, {channel: 'attribute', source: ctx.self, moveType: typeId});
  ctx.log?.(`${ctx.self.name}「${label}」对 ${target.name} 造成 ${dealt} 点属性伤害（克制 ×${mult}）`);
  return dealt;
}

/**
 * Query whether an instant-kill / `forceHpToZero` attempt against `target` is intercepted.
 */
export function interceptInstantKill(state, attacker, target, log) {
  if (!target || target.hp <= 0) return true;
  const tgtSide = findFighterSide(state, target);
  return queryRuleAny(RULE_CHANNELS.IMMUNE_INSTANT_KILL, { state, attacker, target, tgtSide, log });
}

/**
 * Unified instant-kill execution pipeline honoring `IMMUNE_INSTANT_KILL`,
 * `ON_INSTANT_KILL_DEFEAT`, and `BATTLE_EVENTS.INSTANT_KILL_RESOLVED`.
 */
export function executeInstantKill(state, attacker, target, log, {syncTeamCountsFn = null, noteKoFn = null} = {}) {
  if (!target || target.hp <= 0) return 0;
  const tgtSide = findFighterSide(state, target);
  if (interceptInstantKill(state, attacker, target, log)) {
    emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker, target, origHp: target.hp, tgtSide, blocked: true });
    return 0;
  }
  const origHp = target.hp;
  target.hp = 0;
  log?.(`${target.name} 被秒杀（体力归 0）`);
  noteKoFn?.(target);
  if ((state?.boss ?? 0) === 0 && tgtSide >= 0) {
    runRuleHooks(RULE_CHANNELS.ON_INSTANT_KILL_DEFEAT, { state, tgtSide, attacker, target, log });
  }
  syncTeamCountsFn?.(state);
  emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker, target, origHp, tgtSide, blocked: false });
  return origHp;
}



