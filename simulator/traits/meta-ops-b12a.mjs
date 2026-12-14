// Meta Batch 12A Soul Primitives & Helpers:
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import { registerStayStateKeys } from './spirit-helpers.mjs';

registerStayStateKeys([
  'kenzhateImmRound', 'kenzhateEvadeRound', 'kenzhateClearRoundAtEnd', 'kenzhateBoostRound', 'kenzhateTurnEndRunRound',
  'xinghuangProtectActive', 'xinghuangProtectTurns',
]);
// 1. #4749 对神兵器肯扎特 (effectIcon:1953)
// 2. #3291 瀚宇星皇 (effectIcon:622)
// 3. #4732 闪光皮神 (effectIcon:1930)
// 4. #4942 极度冰凌·阿克希亚 (effectIcon:2141)
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  hasStatUp,
  stagedStatOf,
} from '../effects/ops.mjs';
import {STATUS_DEFS, applyStatusResult} from '../statuses.mjs';
import {effectiveMaxHpOf} from './spirit-helpers.mjs';
import {isSishaGuilingActive} from './meta-ops-b11a.mjs';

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
      self.statuses = [];
      ctx?.log?.(`${self.name} 战阶结束消除了 ${foe.name} 的回合类效果${hadStatus ? '，并解除自身全部异常状态' : ''}`);
      fired = true;
    }
  }

  return fired;
}

// ==================== 2. #3291 瀚宇星皇 (effectIcon:622) ====================

export function isXinghuangFighter(fighter) {
  return hasTraitOp(fighter, 'xinghuangBattleStart')
    || hasTraitOp(fighter, 'xinghuangModifyIncoming')
    || (fighter?.monsterId === 3291 && fighter?.soul?.id === 'effectIcon:622');
}

function teamHasXinghuang(state, side) {
  if (!state || side < 0 || side > 1) return false;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  return list.some((m) => m && isXinghuangFighter(m));
}

function teamHasDihuang4950(state, side) {
  if (!state || side < 0 || side > 1) return false;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  return list.some((m) => m && m.monsterId === 4950 && m.traits?.length > 0);
}

export function xinghuangBattleStart(...args) {
  const {ctx, self} = resolveArgs(...args);
  const state = ctx?.state ?? null;
  if (!self) return false;
  if (ctx?.approx) return false;

  const side = findSide(state, self);
  if (state && side >= 0) {
    // 4950 帝皇之戎在队时，星皇之赐/星皇之佑只能指定帝皇之戎为目标（由 4950 自身魂印结算翻倍星皇之赐与不减回合星皇之佑）
    if (teamHasDihuang4950(state, side)) {
      ctx?.log?.('瀚宇星皇支援生效：己方存在帝皇之戎，「星皇之赐」与「星皇之佑」仅指定帝皇之戎为目标');
      return true;
    }
    const ss = ensureSideState(state, side);
    ss.xinghuangBlessing = true;
    const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side] ?? self];
    for (const m of team) {
      if (m) ensureTs(m).xinghuangBlessing = true;
    }
    const lead = state.fighters?.[side] ?? team[0];
    if (lead) {
      const lts = ensureTs(lead);
      lts.xinghuangProtectActive = true;
      lts.xinghuangProtectTurns = 3;
      ctx?.log?.(`瀚宇星皇支援生效：己方全队获得「星皇之赐」，首发 ${lead.name} 获得 3 回合「星皇之佑」（不可断回合，离场失效）`);
    }
    return true;
  }

  // 无 state 兜底（孤立单测）
  const ts = ensureTs(self);
  ts.xinghuangBlessing = true;
  ts.xinghuangProtectActive = true;
  ts.xinghuangProtectTurns = 3;
  return true;
}

export function xinghuangHasBlessing(fighter, state = null) {
  if (!fighter || fighter.hp <= 0) return false;
  const side = findSide(state, fighter);
  // 4950 帝皇之戎在队时，星皇之赐只指定帝皇之戎（且其翻倍回血由 dihuangAfterSkill 独立结算，避免叠加成 3 倍）
  if (side >= 0 && teamHasDihuang4950(state, side)) return false;
  if (fighter.traitState?.xinghuangBlessing) return true;
  if (side >= 0) {
    if (state?.sideState?.[side]?.xinghuangBlessing) return true;
    if (teamHasXinghuang(state, side)) return true;
  }
  return false;
}

/**
 * 星皇之赐：行动结束后每回合恢复 floor(maxHp/8)，晚于封技能回血，仅受禁疗/减疗影响。
 */
export function applyXinghuangBlessingHeal(fighter, state = null, ctx = null, log = null) {
  if (!fighter || fighter.hp <= 0) return 0;
  if (!xinghuangHasBlessing(fighter, state)) return 0;
  const effLog = log ?? ctx?.log ?? null;
  const round = getRound(ctx, state);
  const ts = ensureTs(fighter);
  if (round > 0 && ts.xinghuangBlessingHealedRound === round) return 0;
  if (round > 0) ts.xinghuangBlessingHealedRound = round;

  const raw = Math.floor((fighter.maxHp ?? 0) / 8);
  if (raw <= 0) return 0;
  if (isSishaGuilingActive(state ?? ctx?.state)) {
    effLog?.(`${fighter.name} 处于「四杀鬼囹」，星皇之赐无法恢复体力`);
    return 0;
  }

  // 若提供 ctx.heal（引擎 restoreWithTraits），其已处理禁疗/减疗且不吃 skillHealBlocked
  let gained = 0;
  if (typeof ctx?.heal === 'function') {
    gained = ctx.heal(fighter, raw);
  } else {
    // 兜底：手动检查禁疗/减疗效果（不吃「无法通过自身技能恢复体力」）
    let scale = 1;
    for (const fx of fighter.effects || []) {
      if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
      if (fx.spec?.op === 'healReduce' && fx.spec.pct > 0) {
        scale *= Math.max(0, 1 - fx.spec.pct / 100);
      }
    }
    const amt = Math.floor(raw * scale);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + amt);
    gained = fighter.hp - before;
  }
  if (gained > 0) effLog?.(`${fighter.name}「星皇之赐」恢复 ${gained} 点体力`);
  return gained;
}

export function xinghuangHasProtection(fighter, state = null) {
  if (!fighter || fighter.hp <= 0) return false;
  const ts = fighter.traitState;
  return Boolean(ts?.xinghuangProtectActive && (ts.xinghuangProtectTurns ?? 0) > 0);
}

export function clearXinghuangProtectionOnSwitch(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return false;
  const had = Boolean(ts.xinghuangProtectActive || (ts.xinghuangProtectTurns ?? 0) > 0);
  delete ts.xinghuangProtectActive;
  delete ts.xinghuangProtectTurns;
  return had;
}

export function xinghuangTickProtectionTurnEnd(fighter, state = null, log = null) {
  const ts = fighter?.traitState;
  if (!ts?.xinghuangProtectActive) return 0;
  const round = getRound(null, state);
  if (round > 0 && ts.xinghuangProtectTickedRound === round) return ts.xinghuangProtectTurns ?? 0;
  if (round > 0) ts.xinghuangProtectTickedRound = round;
  ts.xinghuangProtectTurns = Math.max(0, (ts.xinghuangProtectTurns ?? 0) - 1);
  if (ts.xinghuangProtectTurns <= 0) {
    ts.xinghuangProtectActive = false;
    log?.(`${fighter.name} 的「星皇之佑」结束`);
  }
  return ts.xinghuangProtectTurns;
}

export function xinghuangImmuneFixedPercent(fighter, state = null) {
  if (!isPvp(null, state)) return false;
  return Boolean(fighter && (fighter.hp == null || fighter.hp > 0) && isXinghuangFighter(fighter));
}

export function xinghuangImmuneStatDown(fighter) {
  return Boolean(fighter && (fighter.hp == null || fighter.hp > 0) && isXinghuangFighter(fighter));
}

export function xinghuangBlocksStatus(fighter, state = null) {
  return xinghuangHasProtection(fighter, state);
}

export function xinghuangBlocksStatDown(fighter, state = null) {
  return xinghuangImmuneStatDown(fighter) || xinghuangHasProtection(fighter, state);
}

export function xinghuangModifyIncoming(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self) return false;

  // 固伤/粉伤免疫（PvP）
  if ((ctx.channel === 'fixed' || ctx.channel === 'percent') && xinghuangImmuneFixedPercent(self, ctx.state)) {
    ctx.incomingMul = 0;
    return true;
  }

  // 1096 星皇之怒：下 2 次受到的攻击伤害额外减少 50%
  if (isAttackMove(ctx) && (ctx.incoming == null || ctx.incoming > 0)) {
    const ts = self.traitState;
    if ((ts?.xinghuang1096DefHits ?? 0) > 0) {
      if (!ctx.approx) ts.xinghuang1096DefHits -= 1;
      ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * 0.5;
      if (!ctx.approx) ctx.log?.(`${self.name}「命宇轮回·星皇之怒」生效，受到的攻击伤害额外减少 50%`);
      return true;
    }
  }
  return false;
}

export function xinghuangModifyOutgoing(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self) return false;
  if (!isAttackMove(ctx)) return false;

  const ts = self.traitState;
  const round = getRound(ctx);
  let fired = false;
  ensureOutgoingMul(ctx);

  // 1096 星皇之怒：下 2 回合自身造成的攻击伤害翻倍
  if (ts?.xinghuang1096DmgDoubleStart != null && round >= ts.xinghuang1096DmgDoubleStart && round <= ts.xinghuang1096DmgDoubleUntil) {
    applyOutgoingAmp(ctx, 100, {extra: true});
    fired = true;
  }

  // 1098 万皇宗魄决：暴击率累进（20%起每次+20%最高100%，与 SE 1098 防重复叠加）
  const mv = ctx.move;
  if (mv?.SideEffect?.includes?.(1098) && !ctx._xinghuang1098CritRateApplied) {
    const uses = ts?.xinghuang1098Uses || 0;
    const rate = Math.min(1, 0.2 * (uses + 1));
    ctx.critBonus = (ctx.critBonus ?? 0) + rate;
    if (rate >= 1) ctx.sureCrit = true;
    ctx._xinghuang1098CritRateApplied = true;
    fired = true;
  }
  return fired;
}

export function xinghuangPriority(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self) return false;
  const ts = self.traitState;
  const round = getRound(ctx);
  let add = 0;

  // 1095 星皇之怒：下 2 回合自身所有技能先制 +2
  if (ts?.xinghuang1095PrioStart != null && round >= ts.xinghuang1095PrioStart && round <= ts.xinghuang1095PrioUntil) {
    add += 2;
  }
  // 1098 星皇之怒：下 2 次自身使用的攻击技能先制 +2
  if ((ts?.xinghuang1098AtkPrioHits ?? 0) > 0 && isAttackMove(ctx)) {
    add += 2;
  }

  if (add !== 0) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + add;
    return true;
  }
  return false;
}

export function consumeXinghuang1098AtkPrioHit(fighter, move, state = null) {
  if (!fighter || !move || !isAttackMove(null, move)) return false;
  const ts = fighter.traitState;
  if (!((ts?.xinghuang1098AtkPrioHits ?? 0) > 0)) return false;
  const round = getRound(null, state);
  if (round > 0 && ts.xinghuang1098AtkPrioConsumedRound === round) return false;
  if (round > 0) ts.xinghuang1098AtkPrioConsumedRound = round;
  ts.xinghuang1098AtkPrioHits = Math.max(0, ts.xinghuang1098AtkPrioHits - 1);
  return true;
}

/**
 * 计算星皇之怒触发概率（基础 50% + 1094 2回合+20%，再乘以 1096 下2次翻倍）。
 */
export function xinghuangEffectiveFuryChance(self, state = null, {baseChance = 50, consumeDouble = false} = {}) {
  const ts = self?.traitState;
  const round = getRound(null, state);
  let chance = baseChance;
  if (ts?.xinghuang1094ChanceStart != null && round >= ts.xinghuang1094ChanceStart && round <= ts.xinghuang1094ChanceUntil) {
    chance += 20;
  }
  if ((ts?.xinghuang1096DoubleChanceHits ?? 0) > 0) {
    if (consumeDouble) ts.xinghuang1096DoubleChanceHits -= 1;
    chance *= 2;
  }
  return Math.max(0, Math.min(100, chance));
}

function resolveFuryMoveId(move, opts) {
  if (opts?.furyId != null) return opts.furyId;
  const ses = move?.SideEffect || [];
  for (const id of [1094, 1095, 1096, 1097, 1098]) {
    if (ses.includes(id)) return id;
  }
  return null;
}

function grantSimpleTurnEffect(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  fighter.effects ??= [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
  };
  if (fields.delay) effect.delay = fields.delay;
  if (fields.spec) effect.spec = fields.spec;
  fighter.effects = fighter.effects.filter(
    (e) => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
  );
  fighter.effects.push(effect);
  return effect;
}

/**
 * 瀚宇星皇「星皇之怒」统一额外行动执行器（覆盖 1094–1098 及技能无效触发）。
 * - 概率：基础 50% + 1094(2回合+20%) × 1096(下2次翻倍)
 * - 攻击技能：以 50% 威力（或 1098 2次 100% 威力）额外攻击 1 次，继承自身增伤，
 *   无视对手一切减伤/锁伤/挡伤/狮盔/护盾/反伤/免死；
 * - 对手体力因本次额外攻击归 0 时标记 `killedByXinghuangFury` 屏蔽一切亡语与弹伤；
 * - 执行对应技能（1094–1098）的二段星皇之怒效果。
 */
export function triggerXinghuangFury(self, target, move, state, data, opts = {}) {
  if (!self || self.hp <= 0 || !target || target.hp <= 0) {
    return {triggered: false, chance: 0, dealt: 0, killed: false, furyId: null};
  }
  if (!isXinghuangFighter(self)) {
    return {triggered: false, chance: 0, dealt: 0, killed: false, furyId: null};
  }

  const ts = ensureTs(self);
  const ctx = opts.ctx ?? null;
  const round = getRound(ctx, state);
  const rng = opts.random ?? ctx?.random ?? Math.random;
  const log = opts.log ?? ctx?.log ?? null;
  const resolvedData = data ?? ctx?.data ?? state?.data ?? null;
  const furyId = resolveFuryMoveId(move, opts);

  const chance = xinghuangEffectiveFuryChance(self, state, {
    baseChance: opts.baseChance ?? 50,
    consumeDouble: opts.consumeDoubleChance !== false,
  });

  if (chance < 100 && rng() * 100 >= chance) {
    log?.(`${self.name} 未触发星皇之怒（概率 ${chance}%）`);
    return {triggered: false, chance, dealt: 0, killed: false, furyId};
  }

  log?.(`${self.name} 触发「星皇之怒」（概率 ${chance}%），进行额外行动！`);

  // ---- Part A: 攻击技能额外攻击（50% 威力或 1098 100% 威力），无视对手一切减伤/锁伤/挡伤/狮盔/护盾/反伤/免死 ----
  let dealt = 0;
  let killed = false;
  const cat = Number(move?.Category ?? move?.category);
  const basePower = Number(move?.Power ?? move?.power ?? 0);
  if ([1, 2].includes(cat) && basePower > 0 && target.hp > 0) {
    let powerRatio = 0.5;
    if ((ts.xinghuang1098FullDmgHits ?? 0) > 0) {
      ts.xinghuang1098FullDmgHits -= 1;
      powerRatio = 1.0;
      log?.(`${self.name}「万皇宗魄决」暴击强化生效，星皇之怒二次伤害不减少（100%威力）`);
    }
    const effPower = Math.max(1, Math.floor(basePower * powerRatio));
    const factor = calcTypeEffectiveness(move?.Type ?? self.type, target.type, resolvedData, ctx);
    const stab = calcStabMultiplier(self.type, move?.Type ?? self.type, resolvedData);
    const atkKey = cat === 1 ? 'atk' : 'spAtk';
    const defKey = cat === 1 ? 'def' : 'spDef';
    const atkVal = Math.max(1, stagedStatOf(self, atkKey, target));
    const defVal = Math.max(1, stagedStatOf(target, defKey, self));
    const level = self.level ?? 100;
    const roll = (217 + Math.floor(rng() * 39)) / 255;

    let dmg = 0;
    if (factor > 0) {
      const base = ((level * 0.4 + 2) * effPower * atkVal) / defVal / 50 + 2;
      const typed = Math.floor(base * factor * stab);
      dmg = Math.max(1, Math.floor(typed * roll));

      // 继承攻击方自身增伤（AMP 加算 + AMP_EXTRA 乘算 + 1096 翻倍光环）
      const ampAddPct = opts.ampAddPct ?? ctx?.ampAddPct ?? 0;
      if (ampAddPct > 0) dmg = Math.floor((dmg * (100 + ampAddPct)) / 100);
      let extraMul = 1;
      const extraMuls = opts.ampExtraMuls ?? ctx?.ampExtraMuls;
      if (Array.isArray(extraMuls)) {
        for (const m of extraMuls) {
          if (typeof m === 'number' && m > 0) extraMul *= m;
        }
      } else if (ts.xinghuang1096DmgDoubleStart != null && round >= ts.xinghuang1096DmgDoubleStart && round <= ts.xinghuang1096DmgDoubleUntil) {
        extraMul *= 2;
      }
      if (extraMul !== 1) dmg = Math.max(1, Math.floor(dmg * extraMul));
    }

    if (dmg > 0) {
      dealt = Math.min(target.hp, dmg);
      target.hp = Math.max(0, target.hp - dealt);
      log?.(`${self.name}「星皇之怒」额外攻击（${Math.round(powerRatio * 100)}%威力）对 ${target.name} 造成 ${dealt} 点无法响应的伤害`);
      if (target.hp <= 0) {
        killed = true;
        target.killedByXinghuangFury = true;
        ensureTs(target).killedByXinghuangFury = true;
        if (state) state.lastKoByXinghuangFury = true;
        log?.(`${target.name} 因「星皇之怒」体力归零，无法触发任何亡语与弹伤效果`);
      }
    }
  }

  // ---- Part B: 对应技能二段星皇之怒效果 ----
  const pvp = isPvp(ctx, state);
  const movedLast = opts.movedLast === true || (opts.turnIndex != null ? opts.turnIndex > 0 : opts.movedFirst === false);

  switch (furyId) {
    case 1094: {
      // 若对手不处于能力提升状态则附加对手最大体力 1/3 的百分比伤害（boss无效）
      if (pvp && target.hp > 0 && !hasStatUp(target)) {
        const raw = Math.floor((target.maxHp ?? 0) / 3);
        if (raw > 0) {
          let pctDealt = 0;
          if (ctx && typeof ctx.damage === 'function' && typeof ctx.applyPink === 'function') {
            pctDealt = applyChanneledDamage(ctx, target, raw, 'percent');
          } else {
            pctDealt = Math.min(target.hp, raw);
            target.hp = Math.max(0, target.hp - pctDealt);
          }
          log?.(`${self.name}「圣世惩杀·星皇之怒」附加 ${pctDealt} 点百分比伤害`);
        }
      }
      break;
    }
    case 1095: {
      // 令自身 2 回合内回合类效果无法被消除（后出手延续至下 2 回合）；下 2 回合自身所有技能先制 +2（boss无效）
      const protectTurns = movedLast ? 3 : 2;
      grantSimpleTurnEffect(self, 821, protectTurns, {bind: 'self'});
      if (pvp) {
        ts.xinghuang1095PrioStart = round + 1;
        ts.xinghuang1095PrioUntil = round + 2;
      }
      log?.(`${self.name}「瀚空之门·星皇之怒」获得 ${protectTurns} 回合回合类效果保护${pvp ? '，且下 2 回合全技能先制+2' : ''}`);
      break;
    }
    case 1096: {
      // 下 2 回合自身造成的攻击伤害翻倍；下 2 次自身受到的攻击伤害额外减少 50%
      ts.xinghuang1096DmgDoubleStart = round + 1;
      ts.xinghuang1096DmgDoubleUntil = round + 2;
      ts.xinghuang1096DefHits = 2;
      log?.(`${self.name}「命宇轮回·星皇之怒」下 2 回合攻击伤害翻倍，且下 2 次受到的攻击伤害额外减少 50%`);
      break;
    }
    case 1097: {
      // 50% 令对手失明 (id 18)，未触发则 2 回合内令对手使用的属性技能无效
      if (target.hp > 0) {
        const blindId = 18;
        const rolled = rng() * 100 < 50;
        let inflicted = false;
        if (rolled && !ctx?.blocksStatus?.(target, blindId)) {
          const res = applyStatusResult(target, blindId, null, log ?? (() => {}), self, rng);
          inflicted = Boolean(res?.succeeded);
        }
        if (!inflicted) {
          grantSimpleTurnEffect(target, 109702, 2, {bind: 'foe', spec: {op: 'blockStatus', chance: 100}});
          log?.(`${self.name}「亘古圣辰决·星皇之怒」失明未触发，令 ${target.name} 2 回合内使用的属性技能无效`);
        }
      }
      break;
    }
    case 1098: {
      // 下 2 次自身使用的攻击技能先制 +2
      ts.xinghuang1098AtkPrioHits = 2;
      delete ts.xinghuang1098AtkPrioConsumedRound;
      log?.(`${self.name}「万皇宗魄决·星皇之怒」下 2 次使用的攻击技能先制+2`);
      break;
    }
    default:
      break;
  }

  return {triggered: true, chance, dealt, killed, furyId};
}

// ==================== 3. #4732 闪光皮神 (effectIcon:1930) ====================

export function isPishenFighter(fighter) {
  return hasTraitOp(fighter, 'pishenBattleStart')
    || hasTraitOp(fighter, 'pishenModifyOutgoing')
    || (fighter?.monsterId === 4732 && fighter?.soul?.id === 'effectIcon:1930');
}

/**
 * 统计己方其他存活精灵带来的增伤/减伤/吸血百分比总和（boss有效）：
 * 常规队友 +5%/只（常规5只最高 25%）；皮皮 +10%、比波 +11%、波克尔 +12%。
 */
export function pishenAliveAlliesBonusPct(self, state = null) {
  if (!self || !state) return 0;
  const side = findSide(state, self);
  if (side < 0 || !Array.isArray(state.teams?.[side])) return 0;
  let sum = 0;
  for (const m of state.teams[side]) {
    if (!m || m === self || m.hp <= 0) continue;
    if (m.monsterId === 10 || m.monsterId === 3295 || m.name === '皮皮') sum += 10;
    else if (m.monsterId === 11 || m.name === '比波') sum += 11;
    else if (m.monsterId === 12 || m.name === '波克尔') sum += 12;
    else sum += 5;
  }
  return sum;
}

export function pishenFeathersOf(state, side) {
  return state?.sideState?.[side]?.pishenFeathers ?? 0;
}

export function pishenBattleStart(...args) {
  const {ctx, self} = resolveArgs(...args);
  const state = ctx?.state ?? null;
  if (!self || !state || !isPvp(ctx, state)) return false;
  if (ctx?.approx) return false;
  const side = findSide(state, self);
  if (side < 0) return false;
  const ss = ensureSideState(state, side);
  ss.pishenFeathers = 7;
  ss.pishenFeathersInit = true;
  ctx?.log?.(`${self.name} 战斗开始获得 7 片神羽`);
  return true;
}

export function pishenModifyOutgoing(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self || !isAttackMove(ctx)) return false;
  const pct = pishenAliveAlliesBonusPct(self, ctx.state);
  if (!(pct > 0)) return false;
  ensureOutgoingMul(ctx);
  applyOutgoingAmp(ctx, pct, {extra: true});
  return true;
}

export function pishenModifyIncoming(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self || !isAttackMove(ctx)) return false;
  const pct = pishenAliveAlliesBonusPct(self, ctx.state);
  if (!(pct > 0)) return false;
  ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * Math.max(0, 1 - pct / 100);
  return true;
}

export function pishenAfterSkill(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!ctx) return false;
  const selfReal = self ?? ctx.attacker ?? ctx.self ?? null;
  const foeReal = foe ?? getFoe(ctx) ?? ctx.defender ?? null;
  if (!selfReal || !isAttackMove(ctx)) return false;

  let fired = false;
  // ① 红伤吸血（boss有效）：floor(dealt * sumPct / 100)
  const dealt = ctx.dealt ?? 0;
  const pct = pishenAliveAlliesBonusPct(selfReal, ctx.state);
  if (dealt > 0 && pct > 0 && selfReal.hp > 0) {
    const healAmt = Math.floor((dealt * pct) / 100);
    if (healAmt > 0) {
      const gained = safeHeal(ctx, selfReal, healAmt);
      if (gained > 0) ctx.log?.(`${selfReal.name} 魂印吸取恢复 ${gained} 点体力`);
      fired = true;
    }
  }

  // ② 神羽为 0 且为攻击技能，命中后 100% 令对手睡眠 (status 8)（PvP）
  const state = ctx.state ?? null;
  if (isPvp(ctx, state) && ctx.hit !== false && foeReal && foeReal.hp > 0) {
    const side = findSide(state, selfReal);
    const ss = side >= 0 ? state?.sideState?.[side] : null;
    if (ss && ss.pishenFeathersInit && (ss.pishenFeathers ?? 0) === 0) {
      const sleepId = 8;
      if (!ctx.blocksStatus?.(foeReal, sleepId)) {
        const res = applyStatusResult(foeReal, sleepId, null, ctx.log ?? (() => {}), selfReal, ctx.random ?? Math.random);
        if (res?.succeeded) fired = true;
      } else {
        ctx.log?.(`${foeReal.name} 免疫异常，${STATUS_DEFS[sleepId]?.name ?? '睡眠'}未生效`);
      }
    }
  }
  return fired;
}

export function pishenTurnEnd(...args) {
  const {ctx, self} = resolveArgs(...args);
  const state = ctx?.state ?? null;
  if (!self || self.hp <= 0 || !state || !isPvp(ctx, state)) return false;
  if (ctx?.approx) return false;
  const side = findSide(state, self);
  if (side < 0) return false;
  const feathers = pishenFeathersOf(state, side);
  if (!(feathers > 0)) return false;
  const gained = safeHeal(ctx, self, 50 * feathers);
  if (gained > 0) ctx?.log?.(`${self.name} 凭借 ${feathers} 片神羽恢复 ${gained} 点体力`);
  return gained > 0;
}

/**
 * 闪光皮神场下神羽救援（回合结束阶段由 engine.mjs 调用）：
 * 若己方背包有皮神存活且不在场，且在场队友 0 < active.hp < active.maxHp / 2 且 active.hp < ppi.hp 且 feathers >= 1，
 * 消耗 1 片神羽将 active.hp 直接增至 Math.min(active.maxHp, ppi.hp)（无视禁疗/减疗）。
 */
export function runPishenBenchFeatherRescue(state, side, log = null) {
  if (!state || side < 0 || side > 1 || !isPvp(null, state)) return false;
  const ss = state.sideState?.[side];
  const feathers = ss?.pishenFeathers ?? 0;
  if (feathers < 1) return false;

  const active = state.fighters?.[side];
  if (!active || active.hp <= 0) return false;
  const team = state.teams?.[side];
  if (!Array.isArray(team)) return false;

  const ppi = team.find((m) => m && m !== active && m.hp > 0 && isPishenFighter(m));
  if (!ppi) return false;

  if (active.hp * 2 >= active.maxHp || active.hp >= ppi.hp) return false;

  ss.pishenFeathers = feathers - 1;
  const targetHp = Math.min(effectiveMaxHpOf(active), ppi.hp);
  const gain = Math.max(0, targetHp - active.hp);
  active.hp = targetHp;
  log?.(`${ppi.name} 消耗 1 片神羽（剩余 ${ss.pishenFeathers}），将 ${active.name} 体力直接增加至 ${active.hp}（+${gain}，无视禁疗/减疗）`);
  return true;
}

// ==================== 4. #4942 极度冰凌·阿克希亚 (effectIcon:2141) ====================

export function isAkeFighter(fighter) {
  return hasTraitOp(fighter, 'akeTurnStart')
    || hasTraitOp(fighter, 'akeModifyIncoming')
    || (fighter?.monsterId === 4942 && fighter?.soul?.id === 'effectIcon:2141');
}

/**
 * 己方场下有存活 4942 时，为在场精灵提供霜域血装——阻断对手非伤害/非恢复形式的体力直改（boss无效）。
 */
export function hasAkeBenchFrostArmor(state, side) {
  if (!state || side < 0 || side > 1 || !isPvp(null, state)) return false;
  const active = state.fighters?.[side];
  const team = state.teams?.[side];
  if (!Array.isArray(team)) return false;
  return team.some((m) => m && m !== active && m.hp > 0 && isAkeFighter(m));
}

export function akeFixedDamageScale(defender, state = null) {
  if (!isPvp(null, state) || !defender || defender.hp <= 0) return 1;
  return isAkeFighter(defender) ? 0.5 : 1;
}

export function hasIceCurse(fighter) {
  return (fighter?.traitState?.iceCurseTurns ?? 0) > 0;
}

export function grantIceCurse(fighter, turns = 3, log = null) {
  if (!fighter || !(turns > 0)) return false;
  const ts = ensureTs(fighter);
  ts.iceCurseTurns = Math.max(ts.iceCurseTurns || 0, turns);
  log?.(`${fighter.name} 获得 ${ts.iceCurseTurns} 回合「冰呪」（攻击必定致命且无视对手 20% 伤害减免）`);
  return true;
}

export function applyNextEntryIceCurse(fighter, state, side, log = null) {
  if (!fighter || fighter.hp <= 0 || !state || side < 0 || side > 1) return false;
  const ss = state.sideState?.[side];
  const turns = ss?.nextEntryIceCurse ?? 0;
  if (!(turns > 0)) return false;
  ss.nextEntryIceCurse = 0;
  return grantIceCurse(fighter, turns, log);
}

/**
 * 通用冰呪攻方修正（可由 engine.mjs 为任意持有冰呪的队友调用，与 akeModifyOutgoing 防重复）。
 */
export function applyIceCurseStrikeMods(attacker, strike) {
  if (!attacker || !strike || strike._iceCurseApplied || !hasIceCurse(attacker)) return false;
  strike._iceCurseApplied = true;
  strike.sureCrit = true;
  strike.ignoreReduce = Math.max(strike.ignoreReduce ?? 0, 20);
  return true;
}

export function tickIceCurseTurnEnd(fighter, state = null, log = null) {
  const ts = fighter?.traitState;
  if (!((ts?.iceCurseTurns ?? 0) > 0)) return 0;
  const round = getRound(null, state);
  if (round > 0 && ts.iceCurseTickedRound === round) return ts.iceCurseTurns;
  if (round > 0) ts.iceCurseTickedRound = round;
  ts.iceCurseTurns = Math.max(0, ts.iceCurseTurns - 1);
  if (ts.iceCurseTurns === 0) log?.(`${fighter.name} 的「冰呪」结束`);
  return ts.iceCurseTurns;
}

/**
 * 极度冰凌·阿克希亚被击败效果（也供 SE 2569 取消被击败要求直接触发）：
 * - 对手有回合类效果 → 消除对手回合类效果 + 100% 令对手冰封 (status 16)
 * - 对手无回合类效果 → 记入 sideState[side].nextEntryIceCurse = 3（下只出战精灵登场获 3 回合冰呪）
 */
export function triggerAkeDefeatedEffect(self, foe, state, data, ctx = null) {
  if (!self || !isPvp(ctx, state)) return {branch: null};
  const log = ctx?.log ?? null;
  const rng = ctx?.random ?? Math.random;
  const foeHadRound = hasClearableRoundEffects(foe);

  if (foe && foeHadRound) {
    const res = typeof ctx?.clearRound === 'function' ? ctx.clearRound(foe) : fallbackClearRound(foe);
    if ((res?.cleared ?? 0) > 0) {
      log?.(`${self.name} 被击败效果触发，消除了 ${foe.name} 的回合类效果`);
    }
    if (foe.hp > 0) {
      const iceId = 16;
      if (!ctx?.blocksStatus?.(foe, iceId)) {
        applyStatusResult(foe, iceId, null, log ?? (() => {}), self, rng);
      } else {
        log?.(`${foe.name} 免疫异常，${STATUS_DEFS[iceId]?.name ?? '冰封'}未生效`);
      }
    }
    return {branch: 'clearAndFreeze', cleared: res?.cleared ?? 0};
  }

  const side = findSide(state, self);
  if (state && side >= 0) {
    const ss = ensureSideState(state, side);
    ss.nextEntryIceCurse = Math.max(ss.nextEntryIceCurse || 0, 3);
    log?.(`${self.name} 被击败效果触发（对手无回合类效果），己方下只出战精灵登场将获得 3 回合「冰呪」`);
  }
  return {branch: 'nextEntryIceCurse', turns: 3};
}

export function akeTurnStart(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!self || !foe || self.hp <= 0 || !isPvp(ctx)) return false;
  if (ctx?.approx) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);

  if (hasStatUp(foe)) {
    grantIceCurse(self, 3, ctx?.log);
    ts.akeInvertFoeUpRound = round;
    delete ts.akeNoFoeUpRound;
    ctx?.log?.(`${self.name} 魂印生效（对手有强化）：当回合视对手能力提升为能力下降`);
    return true;
  }

  ts.akeNoFoeUpRound = round;
  delete ts.akeInvertFoeUpRound;
  ctx?.log?.(`${self.name} 魂印生效（对手无强化）：当回合攻击伤害提升 50% 且无视自身能力下降`);
  return true;
}

export function akeModifyOutgoing(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self || !isPvp(ctx)) return false;
  if (!isAttackMove(ctx)) return false;

  const ts = self.traitState;
  const round = getRound(ctx);
  let fired = false;

  // 冰呪：必暴 + 无视对手 20% 伤害减免
  if (applyIceCurseStrikeMods(self, ctx)) fired = true;

  // 对手有强化回合：视强为弱
  if (ts?.akeInvertFoeUpRound === round) {
    ctx.invertFoeUp = true;
    fired = true;
  }

  // 对手无强化回合：攻伤 +50% + 无视自身能力下降
  if (ts?.akeNoFoeUpRound === round) {
    ensureOutgoingMul(ctx);
    applyOutgoingAmp(ctx, 50);
    ctx.ignoreSelfDown = true;
    fired = true;
  }
  return fired;
}

export function akeModifyIncoming(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!ctx || !self || self.hp <= 0 || !isPvp(ctx)) return false;

  // 在场受攻伤 -50% 通用减伤 + 固伤 -50%（不减粉伤/真伤）
  if (ctx.channel === 'fixed') {
    ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * 0.5;
    return true;
  }
  if (ctx.channel === 'percent' || ctx.channel === 'trueDamage') {
    return false;
  }
  if (isAttackMove(ctx)) {
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
    return true;
  }
  return false;
}

export function akeOnDefeated(...args) {
  const {ctx, self, foe} = resolveArgs(...args);
  if (!self || !isPvp(ctx)) return false;
  const state = ctx?.state ?? null;
  const data = ctx?.data ?? state?.data ?? null;
  const res = triggerAkeDefeatedEffect(self, foe ?? getFoe(ctx), state, data, ctx);
  return Boolean(res?.branch);
}

export function akeTurnEnd(...args) {
  const {ctx, self} = resolveArgs(...args);
  if (!self || self.hp <= 0) return false;
  const before = self.traitState?.iceCurseTurns ?? 0;
  const after = tickIceCurseTurnEnd(self, ctx?.state ?? null, ctx?.log ?? null);
  return after !== before;
}

// ==================== 5. 原语映射与安装器 ====================

const wrap = (fn) => (_node, ctx) => fn(ctx);

export const META_B12A_PRIMITIVES = {
  // #4749 肯扎特 (1953)
  kenzhateTurnStart: wrap(kenzhateTurnStart),
  kenzhatePriority: wrap(kenzhatePriority),
  kenzhateModifyOutgoing: wrap(kenzhateModifyOutgoing),
  kenzhateTurnEnd: wrap(kenzhateTurnEnd),
  // #3291 瀚宇星皇 (622)
  xinghuangBattleStart: wrap(xinghuangBattleStart),
  xinghuangModifyIncoming: wrap(xinghuangModifyIncoming),
  xinghuangModifyOutgoing: wrap(xinghuangModifyOutgoing),
  xinghuangPriority: wrap(xinghuangPriority),
  // #4732 闪光皮神 (1930)
  pishenBattleStart: wrap(pishenBattleStart),
  pishenModifyOutgoing: wrap(pishenModifyOutgoing),
  pishenModifyIncoming: wrap(pishenModifyIncoming),
  pishenAfterSkill: wrap(pishenAfterSkill),
  pishenTurnEnd: wrap(pishenTurnEnd),
  // #4942 极度冰凌·阿克希亚 (2141)
  akeTurnStart: wrap(akeTurnStart),
  akeModifyOutgoing: wrap(akeModifyOutgoing),
  akeModifyIncoming: wrap(akeModifyIncoming),
  akeOnDefeated: wrap(akeOnDefeated),
  akeTurnEnd: wrap(akeTurnEnd),
};

export function installMetaB12APrimitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  Object.assign(PRIMITIVES, META_B12A_PRIMITIVES);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b12a:xinghuangBlessing',
  ({ fighter, battle }) => xinghuangBlocksStatus(fighter, battle), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, 'b12a:xinghuangBlessing',
  ({ fighter, battle }) => xinghuangBlocksStatDown(fighter, battle), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b12a:kenzhate',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && kenzhateBlocksStatus(fighter, battle), { priority: 110 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b12a:kenzhate',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && kenzhateBlocksStatDown(fighter, battle), { priority: 100 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b12a:akeFixed',
  ({ fighter, channel, state, benchBypass }) => (!benchBypass && channel === 'fixed' ? akeFixedDamageScale(fighter, state) : 1), { priority: 20 });
registerRule(RULE_CHANNELS.FULL_PINK_RESIST, 'b12a:xinghuang',
  ({ fighter, state, meta, log }) => {
    if (meta?._xinghuangFuryBypass || !xinghuangImmuneFixedPercent(fighter, state)) return false;
    log?.(`${fighter.name} 免疫固定与百分比伤害（抗性视为 100%）`);
    return true;
  }, { priority: 10 });
