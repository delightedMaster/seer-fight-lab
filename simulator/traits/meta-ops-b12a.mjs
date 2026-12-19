// Meta Batch 12A Soul Primitives & Helpers:
import {RULE_CHANNELS, registerRule, queryRuleAny} from '../kernel/rule-center.mjs';
import { registerStayStateKeys } from './spirit-helpers.mjs';

registerStayStateKeys([
  'kenzhateImmRound', 'kenzhateEvadeRound', 'kenzhateClearRoundAtEnd', 'kenzhateBoostRound', 'kenzhateTurnEndRunRound',
]);
// 1. #4749 对神兵器肯扎特 (effectIcon:1953)
// (#3291 瀚宇星皇 -> simulator/spirits/3291-xinghuang.mjs)
// (#4732 闪光皮神 -> simulator/spirits/4732-pishen.mjs)
// (#4942 极度冰凌·阿克希亚 -> simulator/spirits/4942-akexiya.mjs)
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  hasStatUp,
  stagedStatOf,
} from '../effects/ops.mjs';
import {STATUS_DEFS, applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';
import {isOffFieldTargetBlocked} from '../effects/spec-op-handlers.mjs';
import {effectiveMaxHpOf} from './spirit-helpers.mjs';

// ==================== 内部通用工具 ====================

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || side < 0 || side > 1) return {};
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  while (state.sideState.length < 2) state.sideState.push({});
  if (!state.sideState[side] || typeof state.sideState[side] !== 'object') state.sideState[side] = {};
  return state.sideState[side];
}

function isPvp(ctx, state = null) {
  return ((state ?? ctx?.state)?.boss ?? 0) === 0;
}

function getFoe(ctx) {
  return ctx?.target ?? ctx?.foe ?? null;
}

function getRound(ctx, state = null) {
  return (state ?? ctx?.state)?.round ?? ctx?.round ?? 0;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const i = state.fighters.indexOf(fighter);
    if (i !== -1) return i;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

export function hasTraitOp(fighter, op) {
  const check = (n) => {
    if (!n) return false;
    if (Array.isArray(n)) return n.some(check);
    if (typeof n !== 'object') return false;
    if (n.op === op) return true;
    if (n.then && check(n.then)) return true;
    if (n.else && check(n.else)) return true;
    if (n.actions && check(n.actions)) return true;
    return false;
  };
  return check(fighter?.traits);
}

function isAttackMove(ctx, move = null) {
  const mv = move ?? ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') return [1, 2].includes(Number(mv));
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return [1, 2].includes(cat);
}

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

export function calcTypeEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  const ce = ctx?.effectiveness;
  if (typeof ce === 'function') {
    try {
      const v = ce(attackType, defendType);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    } catch {
      // fall through
    }
  }
  const resolvedData = data ?? ctx?.data ?? ctx?.state?.data ?? null;
  const types = Array.isArray(resolvedData?.types) ? resolvedData.types : [];
  const at = types.find((t) => t.id === attackType) || types.find((t) => String(t.id) === String(attackType));
  const dt = types.find((t) => t.id === defendType) || types.find((t) => String(t.id) === String(defendType));
  const toArr = (entry, fallback) => {
    if (!entry) return [fallback];
    if (Array.isArray(entry.en)) return entry.en.length ? entry.en : [fallback];
    if (entry.en != null) return [entry.en];
    if (Array.isArray(entry.enNames)) return entry.enNames.length ? entry.enNames : [fallback];
    return [fallback];
  };
  const aes = toArr(at, attackType);
  const des = toArr(dt, defendType);
  const relations = resolvedData?.relations;
  if (Array.isArray(relations)) {
    const rel = (x, y) => {
      const factor = relations.find((r) => r.type === x)?.Opponent?.find((o) => o.type === y)?.multiple;
      return typeof factor === 'number' && Number.isFinite(factor) ? factor : 1;
    };
    if (aes.length === 1 && des.length === 1) return rel(aes[0], des[0]);
    if (aes.length === 1) return combineRelation(rel(aes[0], des[0]), rel(aes[0], des[1]));
    const against = (y) => combineRelation(rel(aes[0], y), rel(aes[1], y));
    return des.length === 1 ? against(des[0]) : (against(des[0]) + against(des[1])) / 2;
  }
  if (relations && typeof relations === 'object') {
    let result = null;
    for (const ae of aes) {
      for (const de of des) {
        let rel = relations?.[ae]?.[de];
        if (rel == null) rel = relations?.[String(ae)]?.[String(de)];
        if (typeof rel === 'number' && Number.isFinite(rel)) {
          result = result === null ? rel : combineRelation(result, rel);
        }
      }
    }
    if (result !== null) return result;
    const rel2 = relations?.[attackType]?.[defendType];
    if (typeof rel2 === 'number' && Number.isFinite(rel2)) return rel2;
  }
  return 1;
}

function calcStabMultiplier(fighterType, moveType, data) {
  if (fighterType == null || moveType == null) return 1;
  if (fighterType === moveType) return 1.5;
  const types = Array.isArray(data?.types) ? data.types : [];
  const ft = types.find((t) => t.id === fighterType);
  const mt = types.find((t) => t.id === moveType);
  if (ft?.en?.length && mt?.en?.length && mt.en.some((e) => ft.en.includes(e))) return 1.5;
  return 1;
}

function safeHeal(ctx, fighter, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || raw <= 0) return 0;
  if (typeof ctx?.heal === 'function') return ctx.heal(fighter, raw);
  const cap = effectiveMaxHpOf(fighter);
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + raw);
  return fighter.hp - before;
}

function ensureOutgoingMul(ctx) {
  if (ctx && typeof ctx.outgoingMul !== 'number') ctx.outgoingMul = 1;
}

function resolveArgs(a, b, c) {
  if (a && typeof a === 'object' && typeof a.op === 'string' && !('state' in a) && !('self' in a) && b && typeof b === 'object') {
    return {ctx: b, self: b.self ?? null, foe: b.foe ?? b.target ?? null};
  }
  const isFighterLike = (x) => x && typeof x === 'object' && ('hp' in x || 'moves' in x || 'traitState' in x || 'monsterId' in x || 'maxHp' in x || 'statuses' in x || 'effects' in x || 'traits' in x);
  if (a && typeof a === 'object' && b === undefined && c === undefined && (a.ctx || a.self || a.foe) && !isFighterLike(a)) {
    if (a.ctx && typeof a.ctx === 'object') {
      return {ctx: a.ctx, self: a.self ?? a.ctx.self ?? null, foe: a.foe ?? a.ctx.foe ?? a.ctx.target ?? null};
    }
    return {ctx: a, self: a.self ?? null, foe: a.foe ?? a.target ?? null};
  }
  let ctx = null; let self = null; let foe = null;
  if (isFighterLike(a) && isFighterLike(b)) {
    self = a; foe = b; ctx = c ?? null;
  } else if (isFighterLike(b)) {
    ctx = a ?? null; self = b; foe = c ?? null;
  } else if (isFighterLike(a)) {
    self = a; ctx = b ?? c ?? null; foe = c ?? null;
    if (ctx && isFighterLike(ctx)) { foe = ctx; ctx = null; }
  } else {
    ctx = a ?? null; self = b ?? null; foe = c ?? null;
  }
  if (ctx && typeof ctx === 'object') {
    if (!self) self = ctx.self ?? null;
    if (!foe) foe = ctx.foe ?? ctx.target ?? null;
  }
  return {ctx, self, foe};
}

function hasClearableRoundEffects(fighter) {
  if (!fighter) return false;
  const hasFx = (fighter.effects || []).some(
    (e) => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && !e.spec?.ignoreClearFoeRound,
  );
  if (hasFx) return true;
  return (fighter.attackImmuneTurns ?? 0) > 0
    || (fighter.attackDamageImmuneTurns ?? 0) > 0
    || (fighter.mustCritTurns ?? 0) > 0;
}

function fallbackClearRound(fighter) {
  if (!fighter) return {cleared: 0, blocked: false, removed: []};
  const protectedRound = (fighter.effects || []).some((e) => e.id === 821 && (e.turns == null || e.turns > 0))
    || fighter.traitState?.['guard:round']?.a === 1;
  if (protectedRound) return {cleared: 0, blocked: true, removed: []};
  const clearable = (e) => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && !e.spec?.ignoreClearFoeRound;
  const removed = (fighter.effects || []).filter(clearable);
  fighter.effects = (fighter.effects || []).filter((e) => !clearable(e));
  let counters = 0;
  for (const field of ['attackImmuneTurns', 'attackDamageImmuneTurns', 'mustCritTurns']) {
    if ((fighter[field] ?? 0) > 0) {
      fighter[field] = 0;
      counters += 1;
    }
  }
  return {cleared: removed.length + counters, blocked: false, removed};
}

// ==================== 1. #4749 对神兵器肯扎特 (effectIcon:1953) ====================

export function isKenzhateFighter(fighter) {
  return hasTraitOp(fighter, 'kenzhateTurnStart')
    || hasTraitOp(fighter, 'kenzhateModifyOutgoing')
    || (fighter?.monsterId === 4749 && fighter?.soul?.id === 'effectIcon:1953');
}

export function kenzhateBlocksStatus(fighter, state = null) {
  if (!isPvp(null, state) || !fighter || fighter.hp <= 0) return false;
  return fighter.traitState?.kenzhateImmRound === getRound(null, state);
}

export function kenzhateBlocksStatDown(fighter, state = null) {
  if (!isPvp(null, state) || !fighter || fighter.hp <= 0) return false;
  return fighter.traitState?.kenzhateImmRound === getRound(null, state);
}

export function kenzhateShouldEvade(defender, attacker, state = null) {
  if (!isPvp(null, state) || !defender || defender.hp <= 0) return false;
  return defender.traitState?.kenzhateEvadeRound === getRound(null, state);
}

export function kenzhateClearOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  delete ts.kenzhateImmRound;
  delete ts.kenzhateEvadeRound;
  delete ts.kenzhateClearRoundAtEnd;
  delete ts.kenzhateBoostRound;
  delete ts.kenzhateTurnEndRunRound;
}

/**
 * 4749 肯扎特魂印：对手使用技能时（命中前）调用。
 * 令对手防御、速度等级 -1；任一项触发成功 → 下回合全技先制+1且攻伤+100%；
 * 均未触发 → 当回合闪避对手攻击并标记战阶结束消对手回合类效果（成功则解自身全异常）。
 */
export function onKenzhateFoeUseSkill(self, foe, move, state, data, ctx = null) {
  if (!isPvp(ctx, state)) return {triggered: false, evaded: false};
  if (!self || self.hp <= 0 || !foe || foe.hp <= 0) return {triggered: false, evaded: false};
  if (!move || move.switch != null || move.item != null) return {triggered: false, evaded: false};
  if (!isKenzhateFighter(self)) return {triggered: false, evaded: false};

  const ts = ensureTs(self);
  const round = getRound(ctx, state);
  const log = ctx?.log ?? null;

  const statDownBlocked = Boolean(
    (ctx?.canStage && !ctx.canStage(foe, -1))
    || ctx?.blocksStatDown?.(foe)
    || (!ctx?.canStage && (foe.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 47 || e.spec?.op === 'statDownImmune'))),
  );

  let anyLowered = false;
  if (!statDownBlocked && foe.stages) {
    for (const key of ['def', 'spd']) {
      const before = foe.stages[key] ?? 0;
      const after = addStage(foe, key, -1);
      if (after !== before) anyLowered = true;
    }
  }

  if (anyLowered) {
    ts.kenzhateBoostRound = round + 1;
    log?.(`${self.name} 魂印触发，令 ${foe.name} 防御、速度等级下降；下回合自身所有技能先制+1且攻击伤害提升100%`);
    return {triggered: true, evaded: false};
  }

  ts.kenzhateEvadeRound = round;
  ts.kenzhateClearRoundAtEnd = round;
  log?.(`${self.name} 魂印弱化未触发，当回合闪避对手攻击，战斗阶段结束将消除 ${foe.name} 回合类效果`);
  return {triggered: false, evaded: true};
}

export function kenzhateTurnStart(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!self || !foe || self.hp <= 0 || !isPvp(ctx)) return false;
  if (ctx?.approx) return false;
  const data = ctx?.data ?? ctx?.state?.data ?? null;
  const myMult = calcTypeEffectiveness(self.type, foe.type, data, ctx);
  const foeMult = calcTypeEffectiveness(foe.type, self.type, data, ctx);
  if ((myMult > 1 && foeMult > 1) || (myMult < 1 && foeMult < 1)) {
    const round = getRound(ctx);
    ensureTs(self).kenzhateImmRound = round;
    ctx?.log?.(`${self.name} 魂印生效（互克/互微弱），当回合免疫异常状态与能力下降`);
    return true;
  }
  return false;
}

export function kenzhatePriority(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self || !isPvp(ctx)) return false;
  const round = getRound(ctx);
  if (self.traitState?.kenzhateBoostRound === round) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
    return true;
  }
  return false;
}

export function kenzhateModifyOutgoing(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!ctx || !self || !isPvp(ctx)) return false;
  if (!isAttackMove(ctx)) return false;
  let fired = false;
  ensureOutgoingMul(ctx);

  // ① 对手对自身微弱 (0 < foeMult < 1) → 额外除以 foeMult
  if (foe) {
    const data = ctx.data ?? ctx.state?.data ?? null;
    const foeMult = calcTypeEffectiveness(foe.type, self.type, data, ctx);
    if (foeMult > 0 && foeMult < 1) {
      const pct = (1 / foeMult - 1) * 100;
      applyOutgoingAmp(ctx, pct, {extra: true});
      fired = true;
    }
  }

  // ② 上回合敌弱化触发成功 → 本回合攻击伤害 +100%
  const round = getRound(ctx);
  if (self.traitState?.kenzhateBoostRound === round) {
    applyOutgoingAmp(ctx, 100);
    fired = true;
  }
  return fired;
}

export function kenzhateTurnEnd(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  if (ctx?.approx) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (ts.kenzhateTurnEndRunRound === round) return false;
  ts.kenzhateTurnEndRunRound = round;

  let fired = false;
  const data = ctx?.data ?? ctx?.state?.data ?? null;

  // ① 自身克制对手 (myMult > 1) → 吸取对手所有技能 1 点 PP 并恢复最大体力 1/3
  if (foe && foe.hp > 0) {
    const myMult = calcTypeEffectiveness(self.type, foe.type, data, ctx);
    if (myMult > 1) {
      let drainedAny = false;
      for (const sl of foe.moves || []) {
        if (sl && typeof sl.pp === 'number' && sl.pp > 0) {
          sl.pp = Math.max(0, sl.pp - 1);
          drainedAny = true;
        }
      }
      if (drainedAny) {
        for (const sl of self.moves || []) {
          if (sl && typeof sl.pp === 'number') {
            const cap = sl.maxPp ?? sl.MaxPP ?? sl.pp + 1;
            sl.pp = Math.min(cap, sl.pp + 1);
          }
        }
      }
      const healAmt = Math.floor((self.maxHp ?? 0) / 3);
      const gained = safeHeal(ctx, self, healAmt);
      ctx?.log?.(`${self.name} 克制 ${foe.name}，战阶结束吸取对手全技能 1 点 PP 并恢复 ${gained} 点体力`);
      fired = true;
    }
  }

  // ② 本回合敌弱化未触发 → 战阶结束消除对手回合类效果，消除成功则解除自身全部异常状态
  if (ts.kenzhateClearRoundAtEnd === round && foe && foe.hp > 0) {
    const res = typeof ctx?.clearRound === 'function' ? ctx.clearRound(foe) : fallbackClearRound(foe);
    if ((res?.cleared ?? 0) > 0) {
      const hadStatus = (self.statuses?.length ?? 0) > 0;
      clearStatuses(self, ctx);
      ctx?.log?.(`${self.name} 战阶结束消除了 ${foe.name} 的回合类效果${hadStatus ? '，并解除自身全部异常状态' : ''}`);
      fired = true;
    }
  }

  return fired;
}

// (#3291 瀚宇星皇 -> simulator/spirits/3291-xinghuang.mjs)
// (#4732 闪光皮神 -> simulator/spirits/4732-pishen.mjs)
// (#4942 极度冰凌·阿克希亚 -> simulator/spirits/4942-akexiya.mjs)

// ==================== 5. 原语映射与安装器 ====================

const wrap = (fn) => (_node, ctx) => fn(ctx);

export const META_B12A_PRIMITIVES = {
  // #4749 肯扎特 (1953)
  kenzhateTurnStart: wrap(kenzhateTurnStart),
  kenzhatePriority: wrap(kenzhatePriority),
  kenzhateModifyOutgoing: wrap(kenzhateModifyOutgoing),
  kenzhateTurnEnd: wrap(kenzhateTurnEnd),
  kenzhateBattlePhaseEnd: wrap(kenzhateTurnEnd),
};

export function installMetaB12APrimitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  Object.assign(PRIMITIVES, META_B12A_PRIMITIVES);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b12a:kenzhate',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && kenzhateBlocksStatus(fighter, battle), { priority: 110 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b12a:kenzhate',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && kenzhateBlocksStatDown(fighter, battle), { priority: 100 });
