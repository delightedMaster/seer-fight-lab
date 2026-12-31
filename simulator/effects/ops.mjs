// Shared mechanics for skill SideEffects and trait primitives.
// Logging stays with the caller so skill text can stay byte-for-byte.
import {gemById, GEM_PP_KEEP} from '../equipment/gems.mjs';
import {hasSubjugated} from '../statuses.mjs';
import {createDamageResult} from '../damage-result.mjs';
import {fighterSide as findFighterSide, effectiveMaxHpOf} from '../traits/spirit-helpers.mjs';
import {RULE_CHANNELS, hasBattleRule, queryRuleAny, runRuleHooks} from '../kernel/rule-center.mjs';
import {BATTLE_EVENTS, emitBattleEvent} from '../kernel/event-center.mjs';
import {registerUncertaintyKind} from '../kernel/worldline.mjs';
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

const _opsDataIndexCache = new WeakMap();

function getOpsDataIndexes(data) {
  let idx = _opsDataIndexCache.get(data);
  if (idx) return idx;
  idx = {
    movesRef: null, movesLen: -1, moveById: null,
    typesRef: null, typesLen: -1, typeById: null,
    relsRef: null, relsLen: -1, rel0Len: -1, relMap: null,
    effCache: new Map(),
  };
  _opsDataIndexCache.set(data, idx);
  return idx;
}

/** O(1) WeakMap-indexed move lookup for spirit/effect modules (avoids O(40k) `data.moves.find` scans). */
export function fastGetMoveById(data, id) {
  if (!data || id == null) return undefined;
  const numId = Number(id);
  const byMap = data.movesById;
  if (byMap && typeof byMap.get === 'function') {
    const hit = byMap.get(numId) ?? byMap.get(id);
    if (hit !== undefined) return hit;
  }
  const arr = data.moves;
  if (!arr) return undefined;
  if (!Array.isArray(arr)) return arr[id] ?? arr[numId];
  if (arr.length <= 32) {
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      if (m && Number(m.ID) === numId) return m;
    }
    return undefined;
  }
  const idx = getOpsDataIndexes(data);
  if (idx.movesRef !== arr || idx.movesLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      if (m) map.set(Number(m.ID), m);
    }
    idx.movesRef = arr;
    idx.movesLen = arr.length;
    idx.moveById = map;
  }
  return idx.moveById.get(numId);
}

/** O(1) WeakMap-indexed type entry lookup on `data.types`. */
export function fastGetTypeById(data, id) {
  const arr = data?.types;
  if (!Array.isArray(arr) || id == null) return undefined;
  if (arr.length <= 16) {
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].id === id) return arr[i];
    }
    return undefined;
  }
  const idx = getOpsDataIndexes(data);
  if (idx.typesRef !== arr || idx.typesLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      if (t) map.set(t.id, t);
    }
    idx.typesRef = arr;
    idx.typesLen = arr.length;
    idx.typeById = map;
    idx.effCache.clear();
  }
  return idx.typeById.get(id);
}

function combineTypeRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

/** O(1) cached type effectiveness lookup for spirit/effect modules (matches `engine.mjs:effectiveness`). */
export function fastEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  const types = data?.types;
  const relations = data?.relations;
  if (Array.isArray(types) && Array.isArray(relations)) {
    try {
      const cacheable = types.length > 16 && relations.length > 10 && Number.isInteger(attackType) && Number.isInteger(defendType);
      if (cacheable) {
        const idx = getOpsDataIndexes(data);
        const r0Len = relations[0]?.Opponent?.length ?? 0;
        const typesValid = idx.typesRef === types && idx.typesLen === types.length;
        const relsValid = idx.relsRef === relations && idx.relsLen === relations.length && idx.rel0Len === r0Len;
        const key = (attackType << 16) | defendType;
        if (typesValid && relsValid) {
          const cached = idx.effCache.get(key);
          if (cached !== undefined) return cached;
        }
        const a = fastGetTypeById(data, attackType);
        const b = fastGetTypeById(data, defendType);
        if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
          if (!relsValid || !idx.relMap) {
            const relMap = new Map();
            for (let i = 0; i < relations.length; i++) {
              const r = relations[i];
              if (!r) continue;
              const inner = new Map();
              const opps = r.Opponent || [];
              for (let j = 0; j < opps.length; j++) {
                if (opps[j]) inner.set(opps[j].type, opps[j].multiple);
              }
              relMap.set(r.type, inner);
            }
            idx.relsRef = relations;
            idx.relsLen = relations.length;
            idx.rel0Len = r0Len;
            idx.relMap = relMap;
            idx.effCache.clear();
          }
          const relMap = idx.relMap;
          const rel = (x, y) => {
            const factor = relMap.get(x)?.get(y);
            return Number.isFinite(factor) ? factor : 1;
          };
          let res;
          if (a.en.length === 1 && b.en.length === 1) res = rel(a.en[0], b.en[0]);
          else if (a.en.length === 1) res = combineTypeRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
          else {
            const against = (y) => combineTypeRelation(rel(a.en[0], y), rel(a.en[1], y));
            res = b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
          }
          idx.effCache.set(key, res);
          return res;
        }
      } else {
        const a = types.find((t) => t.id === attackType);
        const b = types.find((t) => t.id === defendType);
        if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
          const rel = (x, y) => {
            const factor = relations.find((r) => r.type === x)?.Opponent?.find((o) => o.type === y)?.multiple;
            return Number.isFinite(factor) ? factor : 1;
          };
          if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
          if (a.en.length === 1) return combineTypeRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
          const against = (y) => combineTypeRelation(rel(a.en[0], y), rel(a.en[1], y));
          return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
        }
      }
    } catch {
      // fall through to ctx.effectiveness
    }
  }
  if (typeof ctx?.effectiveness === 'function') {
    try {
      return ctx.effectiveness(attackType, defendType);
    } catch {
      return 1;
    }
  }
  return 1;
}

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
const BENCH_OPTS_HP = Object.freeze({ channel: 'hp', benchFighter: null });
const BENCH_OPTS_PP = Object.freeze({ channel: 'pp', benchFighter: null });
const BENCH_OPTS_BOTH = Object.freeze({ channel: 'both', benchFighter: null });

export function isBenchProtected(state, side, opts = BENCH_OPTS_BOTH) {
  if (!state || side < 0 || side > 1) return false;
  if (!hasBattleRule(state, RULE_CHANNELS.BENCH_PROTECT_TEAM)) return false;
  const channel = opts?.channel ?? 'both';
  const benchFighter = opts?.benchFighter ?? null;
  return queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state, side, channel, benchFighter });
}

function populateBenchSnapshot(state, snap) {
  const teams = state.teams;
  const anyRule = hasBattleRule(state, RULE_CHANNELS.BENCH_PROTECT_TEAM);
  const trackPp = anyRule && (isBenchProtected(state, 0, BENCH_OPTS_PP) || isBenchProtected(state, 1, BENCH_OPTS_PP));
  snap.trackPp = trackPp;
  const active = state.active;
  for (let s = 0; s < 2; s++) {
    const act = active ? active[s] : undefined;
    const team = teams[s];
    const list = snap.sides[s];
    let w = 0;
    if (team) {
      for (let k = 0; k < team.length; k++) {
        if (k === act) continue;
        const m = team[k];
        let entry = list[w];
        if (entry) {
          entry.slot = k;
          entry.fighter = m;
          entry.hp = m.hp;
        } else {
          entry = { slot: k, fighter: m, hp: m.hp, pps: null };
          list.push(entry);
        }
        if (trackPp) {
          const moves = m.moves;
          const mLen = moves ? moves.length : 0;
          let pps = entry.pps;
          if (!pps) {
            pps = new Array(mLen);
            entry.pps = pps;
          } else {
            pps.length = mLen;
          }
          for (let j = 0; j < mLen; j++) pps[j] = moves[j].pp;
        } else if (entry.pps !== null) {
          entry.pps = null;
        }
        w++;
      }
    }
    list.length = w;
  }
  return snap;
}

/** Snapshot bench HP (all team battles, for SE 2532 offFieldDmgTaken) & move PP (when bench protection may apply). */
export function snapshotBenchResources(state) {
  if (!Array.isArray(state?.teams)) return null;
  const hasBench = (state.teams[0]?.length ?? 0) > 1 || (state.teams[1]?.length ?? 0) > 1;
  if (!hasBench) return null;
  return populateBenchSnapshot(state, { sides: [[], []], trackPp: false });
}

/** Restore any decreased HP or PP on protected bench slots, accumulate actual off-field HP loss into sideState[s].offFieldDmgTaken (SE 2532), and refresh snapshot in place. */
export function syncBenchGuard(state, snap, log) {
  const teams = state?.teams;
  const hasTeams = Array.isArray(teams);
  if (snap && hasTeams) {
    const active = state.active;
    const snapTrackPp = snap.trackPp;
    const anyRule = hasBattleRule(state, RULE_CHANNELS.BENCH_PROTECT_TEAM);
    for (let s = 0; s < 2; s++) {
      const list = snap.sides[s];
      if (!list.length) continue;
      const hpProtected = anyRule && isBenchProtected(state, s, BENCH_OPTS_HP);
      const ppProtected = anyRule && snapTrackPp && isBenchProtected(state, s, BENCH_OPTS_PP);
      const curAct = active ? active[s] : undefined;
      let sideOffDmg = 0;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.slot === curAct) continue;
        const m = entry.fighter;
        let hpBlocked = false;
        let ppBlocked = false;
        if (m.hp < entry.hp) {
          if (hpProtected || (anyRule && isBenchProtected(state, s, { channel: 'hp', benchFighter: m }))) {
            m.hp = entry.hp;
            hpBlocked = true;
          } else {
            sideOffDmg += entry.hp - m.hp;
          }
        }
        if (ppProtected && entry.pps) {
          const pps = entry.pps;
          const moves = m.moves;
          if (moves) {
            for (let j = 0; j < pps.length; j++) {
              const sl = moves[j];
              if (sl && sl.pp < pps[j]) {
                sl.pp = pps[j];
                ppBlocked = true;
              }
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
    if ((teams[0]?.length ?? 0) > 1 || (teams[1]?.length ?? 0) > 1) {
      return populateBenchSnapshot(state, snap);
    }
    return null;
  }
  return snapshotBenchResources(state);
}

const RANDOM_PP_CLEAR_OUTCOMES = [
  {value: 0, p: 0.2},
  {value: 1, p: 0.2},
  {value: 2, p: 0.2},
  {value: 3, p: 0.2},
  {value: 4, p: 0.2},
];

// Lightweight zero-extra-world belief for partial random PP clears against an opponent.
// Piggybacks on existing `numWorlds` via stratified primary slot index + deterministic secondary draw.
registerUncertaintyKind('randomPpClear', {
  lifecycle: {tickTurns: false, clearOnSwitchOut: false},
  onObservedAction({state, fact, act, self, selfSide, selfSlot}) {
    if (fact.side !== selfSide || fact.slot !== selfSlot) return undefined;
    const moveId = Number(act?.moveId ?? 0);
    if (!moveId) return undefined;
    const slot = (self?.moves || []).find(m => Number(m?.id) === moveId);
    // Free-PP moves and zero-PP forced-execution rules (e.g. #4661) can execute at 0 PP, so skip exclusion.
    if (slot?.freePp || queryRuleAny(RULE_CHANNELS.FORCES_ZERO_PP_EXEC, {fighter: self, slot, state})) return undefined;
    fact.meta ??= {};
    const excl = Array.isArray(fact.meta.excludedIds) ? fact.meta.excludedIds : (fact.meta.excludedIds = []);
    if (!excl.includes(moveId)) excl.push(moveId);
    if (Number(fact.meta.clears ?? 0) <= 0) return {drop: true};
    return undefined;
  },
  materialize(sim, value, fact, context = {}) {
    // Self PP is already authoritative from own skill bar / 2505; only apply to opponent side.
    if (context.sideIdx != null && Number(fact.side) === Number(context.sideIdx)) return;
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (sim.active?.[side] ?? 0);
    const fighter = sim.teams?.[side]?.[slot] ?? sim.fighters?.[side];
    if (!fighter || !Array.isArray(fighter.moves) || !fighter.moves.length) return;
    const clears = Math.max(0, Math.min(5, Number(fact.meta?.clears ?? 1)));
    if (!clears) return;
    const excluded = new Set((fact.meta?.excludedIds || []).map(Number));
    const eligible = fighter.moves.filter(m => m && m.pp > 0 && !excluded.has(Number(m.id)));
    if (!eligible.length) return;
    if (clears >= eligible.length) {
      for (const m of eligible) m.pp = 0;
      return;
    }
    const n = eligible.length;
    const vNum = Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0;
    const primaryIdx = ((vNum % n) + n) % n;
    eligible[primaryIdx].pp = 0;
    if (clears > 1) {
      const rest = eligible.filter((_, i) => i !== primaryIdx);
      let h = ((((context.seed ?? sim.rng ?? 1) >>> 0) ^ Math.imul(((context.worldIndex ?? 0) + 1) >>> 0, 2654435761)) >>> 0) || 1;
      for (let c = 1; c < clears && rest.length > 0; c++) {
        h = (Math.imul(h ^ (h >>> 15), 0x85ebca6b) + 0xc2b2ae35) >>> 0;
        const pick = h % rest.length;
        rest[pick].pp = 0;
        rest.splice(pick, 1);
      }
    }
  },
});

export function clearMoveSlotsPp(target, slots, ctx) {
  let tSide = -1;
  if (ctx?.state?.teams) {
    tSide = findFighterSide(ctx.state, target);
    if (tSide >= 0 && target !== ctx.state.fighters?.[tSide] && isBenchProtected(ctx.state, tSide, { channel: 'pp' })) {
      ctx?.log?.(`场下保护生效，阻止了 ${target.name} 场下 PP 被清除`);
      return false;
    }
  } else if (ctx?.state?.fighters) {
    tSide = ctx.state.fighters.indexOf(target);
  }
  const positiveMoves = (target?.moves || []).filter(m => m && m.pp > 0);
  const requestedPositive = (slots || []).filter(s => s && s.pp > 0);
  const isObservedPartialClear = Boolean(
    ctx?.observed
    && ctx?.state
    && requestedPositive.length > 0
    && requestedPositive.length < positiveMoves.length,
  );
  let changed = false;
  const pvp = (ctx?.state?.boss ?? 0) === 0;
  const turnsOnField = target.turnsOnField ?? ctx?.state?.round ?? 1;
  const gemsData = ctx?.state?.data?.gems;
  const random = ctx?.random ?? Math.random;
  const qhLayers = Math.max(0, Math.min(4, target?.traitState?.['counter:qionghua']?.n ?? 0));
  let qhTriggered = false;
  if (isObservedPartialClear) {
    // Under live Fog-of-War, partial random PP clear must NOT fabricate a deterministic slot choice;
    // still fire side-effect hooks (e.g. 4930 金之肃革 / 3711 琼华之庇), then record a lightweight
    // stratified uncertainty fact if PP was not protected from being zeroed.
    if (qhLayers > 0) qhTriggered = true;
    let protectedFromZero = qhLayers > 0;
    if (ctx?.onClearPpKeep) {
      for (const slot of requestedPositive) {
        if (ctx.onClearPpKeep(target, slot) > 0) protectedFromZero = true;
      }
    }
    changed = true;
    if (!protectedFromZero && typeof ctx.recordUncertainty === 'function' && tSide >= 0) {
      const team = ctx.state.teams?.[tSide];
      const tSlot = Array.isArray(team) ? team.indexOf(target) : (ctx.state.active?.[tSide] ?? 0);
      const slotIdx = tSlot >= 0 ? tSlot : (ctx.state.active?.[tSide] ?? 0);
      const key = `randomPpClear:${tSide}:${slotIdx}`;
      const existing = (ctx.state.uncertainties || []).find(e => e && e.key === key);
      const prevClears = Number(existing?.meta?.clears ?? 0);
      const totalClears = Math.min(5, prevClears + requestedPositive.length);
      ctx.recordUncertainty('randomPpClear', {
        key,
        side: tSide,
        slot: slotIdx,
        outcomes: RANDOM_PP_CLEAR_OUTCOMES,
        meta: {clears: totalClears, excludedIds: []},
      });
    }
  } else {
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
    // Full deterministic clear supersedes any prior partial randomPpClear uncertainty on this slot.
    if (ctx?.observed && changed && tSide >= 0 && Array.isArray(ctx.state?.uncertainties)) {
      const team = ctx.state.teams?.[tSide];
      const tSlot = Array.isArray(team) ? team.indexOf(target) : (ctx.state.active?.[tSide] ?? 0);
      const slotIdx = tSlot >= 0 ? tSlot : (ctx.state.active?.[tSide] ?? 0);
      const key = `randomPpClear:${tSide}:${slotIdx}`;
      ctx.state.uncertainties = ctx.state.uncertainties.filter(e => e && e.key !== key);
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



