import {RULE_CHANNELS, registerRule, queryRuleAny, applyRuleMultipliers} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, addStage, applyChanneledDamage, clearStageSign,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS, applyStatus, applyStatusResult, clearStatus, engineStatusFromClient, hasXingshu,
} from '../statuses.mjs';
import { effectiveMaxHpOf } from './spirit-helpers.mjs';
import { registerStayStateKeys, registerOnLeaveHandler } from './spirit-helpers.mjs';

registerStayStateKeys(['bailuoMarks', 'bailuoCursePierce', 'bailuo2473Used', 'tiantangOptimalRound']);
registerOnLeaveHandler('b11a:keleifude', f => keleifudeClearOnLeave(f));

// ---------- 内部通用工具函数 ----------
function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}
function isPvp(ctx, state = null) {
  return ((state ?? ctx?.state)?.boss ?? 0) === 0;
}
function getFoe(ctx) {
  return ctx?.target ?? ctx?.foe ?? null;
}
function getRound(ctx) {
  return ctx?.state?.round ?? ctx?.round ?? 0;
}
function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state?.fighters)) {
    const i = state.fighters.indexOf(fighter);
    if (i !== -1) return i;
  }
  if (Array.isArray(state?.teams)) {
    for (let s = 0; s < 2; s++) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}
function hasTraitOp(fighter, op) {
  const check = (n) => {
    if (!n) return false;
    if (Array.isArray(n)) return n.some(check);
    if (typeof n !== 'object') return false;
    if (n.op === op) return true;
    if (n.then && check(n.then)) return true;
    if (n['else'] && check(n['else'])) return true;
    if (n.actions && check(n.actions)) return true;
    return false;
  };
  return check(fighter?.traits);
}
function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}
function calcTypeEffectiveness(attackType, defendType, data, ctx = null) {
  const ce = ctx?.effectiveness;
  if (typeof ce === 'number' && Number.isFinite(ce)) return ce;
  if (typeof ce === 'function') {
    try {
      const v = ce(attackType, defendType);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    } catch {}
  }
  if (attackType == null || defendType == null) return 1;
  const types = Array.isArray(data?.types) ? data.types : [];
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
  const relations = data?.relations;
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
  if (relations) {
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
    return 1;
  }
  // 无 relations 时的兜底：en 数组若为克制列表则按 2 处理
  if (Array.isArray(at?.en)) {
    const hit = at.en.some((e) => e === defendType || e === dt?.en || (Array.isArray(dt?.en) && dt.en.includes(e)));
    if (hit && at.en.includes(dt?.en ?? defendType)) return 2;
  }
  return 1;
}

// 原语参数解析：兼容 (node,ctx) / (ctx,self,foe) / (self,foe,ctx) / (ctx) / ({ctx,self,foe}) 等调用形态
function resolveArgs(a, b, c) {
  // 引擎 PRIMITIVES(node, ctx) 标准调用形态
  if (a && typeof a === 'object' && typeof a.op === 'string' && !('state' in a) && !('self' in a) && b && typeof b === 'object') {
    return { ctx: b, self: b.self ?? null, foe: b.foe ?? b.target ?? null };
  }
  const isFighterLike = (x) => x && typeof x === 'object' && ('hp' in x || 'moves' in x || 'traitState' in x || 'monsterId' in x || 'maxHp' in x || 'statuses' in x || 'effects' in x || 'traits' in x);
  // 单对象解构形态 {ctx,self,foe}
  if (a && typeof a === 'object' && b === undefined && c === undefined && (a.ctx || a.self || a.foe) && !isFighterLike(a)) {
    if (a.ctx && typeof a.ctx === 'object') {
      return { ctx: a.ctx, self: a.self ?? a.ctx.self ?? null, foe: a.foe ?? a.ctx.foe ?? a.ctx.target ?? null };
    }
    if (a.self || a.foe || a.attacker || a.defender) {
      return { ctx: a, self: a.self ?? null, foe: a.foe ?? a.target ?? null };
    }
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
  return { ctx, self, foe };
}
function isAttackMove(ctx) {
  const mv = ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') return [1, 2].includes(Number(mv));
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return [1, 2].includes(cat);
}
function moveCategory(m) {
  if (!m || typeof m !== 'object') return NaN;
  return Number(m.Category ?? m.category ?? m.Cat ?? m.typeCategory ?? m._cat);
}

// ---------- 1. #4444 百罗鬼帝 (effectIcon:2085) ----------
export const GHOST_MARKS = ['chi', 'mei', 'wang', 'liang'];
export const GHOST_NAMES = { chi: '鬼祰·魑', mei: '鬼祰·魅', wang: '鬼祰·魍', liang: '鬼祰·魉' };

export function bailuoHasGhostMark(fighter, kind, state = null) {
  const exp = fighter?.traitState?.bailuoMarks?.[kind];
  if (exp == null) return false;
  if (state?.round != null) return exp >= state.round;
  return true;
}
export function bailuoAddGhostMark(fighter, kind, state = null, log = null) {
  if (!fighter || !GHOST_MARKS.includes(kind)) return false;
  const ts = ensureTs(fighter);
  if (!ts.bailuoMarks || typeof ts.bailuoMarks !== 'object') ts.bailuoMarks = {};
  ts.bailuoMarks[kind] = (state?.round ?? 0) + 1;
  log?.(`百罗鬼帝获得${GHOST_NAMES[kind]}`);
  return true;
}
export function bailuoAddMissingGhostMark(fighter, state = null, log = null) {
  const kind = GHOST_MARKS.find((k) => !bailuoHasGhostMark(fighter, k, state));
  if (!kind) return null;
  bailuoAddGhostMark(fighter, kind, state, log);
  return kind;
}
export function bailuoConsumeAllGhostMarks(fighter, state = null, log = null) {
  const count = GHOST_MARKS.filter((k) => bailuoHasGhostMark(fighter, k, state)).length;
  if (fighter?.traitState) fighter.traitState.bailuoMarks = {};
  else if (fighter) ensureTs(fighter).bailuoMarks = {};
  if (count > 0) log?.(`百罗鬼帝消耗${count}种鬼祰`);
  return count;
}
export function bailuoTryBlockAttackByMei(defender, state = null, log = null) {
  if (bailuoHasGhostMark(defender, 'mei', state) && isPvp(null, state)) {
    log?.('鬼祰·魅抵挡了对手的攻击');
    return true;
  }
  return false;
}
export function bailuoIgnoresDamageReduce(attacker) {
  return Boolean(attacker?.traitState?.bailuoCursePierce);
}
export function bailuoBlocksFoeKoEffects(attacker) {
  return Boolean(attacker?.traitState?.bailuoCursePierce);
}
export function bailuoIgnoresDamageCap(attacker, state = null) {
  return bailuoHasGhostMark(attacker, 'liang', state);
}
export function bailuoPercentDamageScale(defender, attacker, state = null) {
  if (bailuoHasGhostMark(attacker, 'wang', state)) return 1.25;
  return 1;
}
export function bailuoClearOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  delete ts.bailuoMarks;
  delete ts.bailuoCursePierce;
  delete ts.bailuo2473Used;
}
export function activateSishaGuiling(state, turns = 4, log = null) {
  if (!state) return false;
  state.sishaGuilingTurns = Math.max(state.sishaGuilingTurns || 0, turns);
  log?.(`四煞归灵开启，持续${turns}回合`);
  return true;
}
export function isSishaGuilingActive(state) {
  return (state?.sishaGuilingTurns ?? 0) > 0;
}
export function tickSishaGuilingTurnEnd(state, log = null) {
  if (state?.sishaGuilingTurns > 0) {
    state.sishaGuilingTurns -= 1;
    if (state.sishaGuilingTurns === 0) log?.('四煞归灵结束');
  }
  return state?.sishaGuilingTurns ?? 0;
}

export function bailuoOnEntry(...args) {
  const { ctx, self, foe } = resolveArgs(...args);
  if (!self || !foe) return;
  const state = ctx?.state ?? null;
  if (!isPvp(ctx, state)) return;
  if (ctx?.approx || state?.approx || ctx?.isApprox || state?.isApprox) return;
  const log = ctx?.log ?? null;
  const statuses = Array.isArray(foe.statuses) ? [...foe.statuses] : [];
  if (statuses.length > 0) {
    let clearedAny = false;
    const toClear = statuses.filter((s) => STATUS_DEFS?.[s.id]?.tab === 3 && s.id !== 39);
    for (const s of toClear) {
      try { clearStatus(foe, s.id); clearedAny = true; } catch {}
    }
    if (clearedAny) {
      try { applyStatus(foe, engineStatusFromClient(23), 4, log ?? (() => {}), self, false, ctx?.random, {convert: true}); } catch {}
    }
  } else {
    const selfFifthPp = (self.moves || []).find((m) => m.fifth)?.pp ?? self.fifthMove?.pp ?? 0;
    const foeFifthPp = (foe.moves || []).find((m) => m.fifth)?.pp ?? foe.fifthMove?.pp ?? 0;
    const diff = selfFifthPp - foeFifthPp;
    if (diff > 0) {
      for (let i = 0; i < diff; i++) bailuoAddMissingGhostMark(self, state, log);
    } else if (diff < 0) {
      const ts = ensureTs(self);
      if (!ts.bailuoMarks) ts.bailuoMarks = {};
      for (let i = 0; i < -diff; i++) {
        const held = GHOST_MARKS.find((k) => bailuoHasGhostMark(self, k, state));
        if (!held) break;
        delete ts.bailuoMarks[held];
        log?.(`百罗鬼帝失去${GHOST_NAMES[held]}`);
      }
    }
  }
  const curseId = engineStatusFromClient(23);
  if (Array.isArray(foe.statuses) && foe.statuses.some((s) => s.id === curseId)) {
    ensureTs(self).bailuoCursePierce = true;
  }
}
export function bailuoModifyOutgoing(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx || !self) return;
  if (bailuoHasGhostMark(self, 'chi', ctx.state ?? null)) {
    ctx.outgoingMul = (typeof ctx.outgoingMul === 'number' ? ctx.outgoingMul : 1) * 2;
  }
}
export function bailuoAfterSkill(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx) return;
  const selfReal = self ?? ctx.attacker ?? ctx.self ?? ctx.source ?? null;
  if (!selfReal) return;
  if (!isAttackMove(ctx)) return;
  const dmg = ctx.dealt ?? 0;
  const state = ctx.state ?? null;
  const log = ctx.log ?? null;
  if (dmg < 300) bailuoAddGhostMark(selfReal, 'wang', state, log);
  if (dmg > 200) bailuoAddGhostMark(selfReal, 'liang', state, log);
}
export function bailuoOnDamaged(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx) return;
  const selfReal = self ?? ctx.defender ?? ctx.self ?? null;
  if (!selfReal) return;
  const mv = ctx.move;
  const isAttack = !mv || [1, 2].includes(Number(mv.Category ?? mv.category));
  if (!isAttack) return;
  const dmg = ctx.dealt ?? 0;
  const state = ctx.state ?? null;
  const log = ctx.log ?? null;
  if (dmg < 300) bailuoAddGhostMark(selfReal, 'chi', state, log);
  if (dmg > 200) bailuoAddGhostMark(selfReal, 'mei', state, log);
}
export function bailuoTurnEnd(...args) {
  const { ctx, self } = resolveArgs(...args);
  const selfReal = self ?? ctx?.defender ?? ctx?.self ?? null;
  const ts = selfReal?.traitState;
  if (!ts?.bailuoMarks) return;
  const round = getRound(ctx);
  for (const k of Object.keys(ts.bailuoMarks)) {
    if (ts.bailuoMarks[k] <= round) delete ts.bailuoMarks[k];
  }
}

// ---------- 2. #4258 环·源 觉醒 (effectIcon:2139) ----------
export function ensureHuanyuanState(state) {
  if (!state || typeof state !== 'object') return state;
  state.huanyuanExecutors ??= [0, 0];
  state.huanyuanTransferred ??= [false, false];
  state.huanyuanArrayCd ??= [0, 0];
  state.huanyuanArrayTriggers ??= [0, 0];
  state.huanyuanDestroyAtEnd ??= [false, false];
  const pad = (arr, def) => { while (Array.isArray(arr) && arr.length < 2) arr.push(def); };
  pad(state.huanyuanExecutors, 0);
  pad(state.huanyuanTransferred, false);
  pad(state.huanyuanArrayCd, 0);
  pad(state.huanyuanArrayTriggers, 0);
  pad(state.huanyuanDestroyAtEnd, false);
  return state;
}
export function isHuanyuanAwakened(fighter) {
  return hasTraitOp(fighter, 'huanyuanBattleStart') || (fighter?.monsterId === 4258 && fighter?.soul?.id === 'effectIcon:2139');
}
export function huanyuanExecutorCount(state, side) {
  return state?.huanyuanExecutors?.[side] ?? 0;
}
export function huanyuanHasMustHit(fighter, state) {
  if (!isHuanyuanAwakened(fighter) || !isPvp(null, state)) return false;
  const side = findSide(state, fighter);
  return huanyuanExecutorCount(state, side) > 0;
}
export function huanyuanStatBonus(fighter, state) {
  if (!isHuanyuanAwakened(fighter) || !isPvp(null, state)) return 0;
  const side = findSide(state, fighter);
  return fighter.hp > 0 ? huanyuanExecutorCount(state, side) * 8 : 0;
}
export function huanyuanHasExecImmunityThisTurn(fighter, state) {
  return Boolean(fighter && state && fighter.traitState?.huanyuanExecImmRound === state.round);
}
export function huanyuanOnDeath(fighter, state, side, log = null) {
  if (!fighter || !state) return false;
  if (isHuanyuanAwakened(fighter) && isPvp(null, state)) {
    ensureHuanyuanState(state);
    const s = (side === 0 || side === 1) ? side : findSide(state, fighter);
    if (s >= 0 && huanyuanExecutorCount(state, s) > 0) {
      state.huanyuanTransferred[s] = true;
      log?.('环·源执行者转移');
      return true;
    }
  }
  return false;
}
function foeHasTraitDamageImmunity(foe) {
  if (!foe || foe.monsterId === 4258) return false;
  try {
    return Boolean(
      hasTraitOp(foe, 'puniOnDamaged')
      || hasTraitOp(foe, 'spirit:4717:turnStart')
      || hasTraitOp(foe, 'younasiTurnStart')
      || (foe.traits || []).some((t) => { try { const s = JSON.stringify(t); return s.includes('attackImmune') || s.includes('shield'); } catch { return false; } })
      || (foe.effects || []).some((e) => !e.delay && ['immuneAttack', 'blockAttack', 'immuneFixed', 'immunePercent'].includes(e.spec?.op))
      || (foe.shield || 0) > 0
      || (foe.barrier || 0) > 0,
    );
  } catch {
    return false;
  }
}
function runExecutorTurnStart(state, side, log) {
  if (!state || side < 0) return;
  ensureHuanyuanState(state);
  const count = huanyuanExecutorCount(state, side);
  if (count > 1) {
    const ally = state.fighters?.[side];
    const foe = state.fighters?.[1 - side];
    if (ally && (ally.hp == null || ally.hp > 0) && foe && foeHasTraitDamageImmunity(foe)) {
      ally.effects ??= [];
      ally.effects.push({ id: 2139, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', spec: { op: 'immuneAttack' } });
      ensureTs(ally).huanyuanExecImmRound = state.round;
      state.huanyuanDestroyAtEnd[side] = true;
      log?.('环·源执行者获得攻击免疫');
    }
  }
}
function runExecutorTurnEnd(state, side, log) {
  if (!state || side < 0) return;
  ensureHuanyuanState(state);
  if (state.huanyuanDestroyAtEnd[side]) {
    state.huanyuanExecutors[side] = Math.max(0, (state.huanyuanExecutors[side] ?? 0) - 1);
    state.huanyuanDestroyAtEnd[side] = false;
    log?.('环·源执行者销毁一架');
  }
  if (state.huanyuanArrayCd[side] > 0) {
    state.huanyuanArrayCd[side] -= 1;
  } else if (!(state.roundUsedSkill?.[0] && state.roundUsedSkill?.[1]) && state.huanyuanExecutors[side] < 5) {
    state.huanyuanExecutors[side] += 1;
    state.huanyuanArrayTriggers[side] += 1;
    state.huanyuanArrayCd[side] = Math.min(4, state.huanyuanArrayTriggers[side]);
    log?.('源式阵列生成执行者');
  }
}
export function huanyuanRunTransferredTurnStart(state, side, log) {
  if (isPvp(null, state) && state?.huanyuanTransferred?.[side]) runExecutorTurnStart(state, side, log);
}
export function huanyuanRunTransferredTurnEnd(state, side, log) {
  if (isPvp(null, state) && state?.huanyuanTransferred?.[side]) runExecutorTurnEnd(state, side, log);
}

export function huanyuanBattleStart(...args) {
  const { ctx, self } = resolveArgs(...args);
  const state = ctx?.state ?? null;
  if (!state || !self) return;
  ensureHuanyuanState(state);
  const side = findSide(state, self);
  if (side < 0) return;
  state.huanyuanExecutors[side] = 5;
  ctx?.log?.('环·源觉醒，执行者就绪');
}
export function huanyuanTurnStart(...args) {
  const { ctx, self } = resolveArgs(...args);
  const state = ctx?.state ?? null;
  if (!state || !self) return;
  const side = findSide(state, self);
  if (side < 0) return;
  runExecutorTurnStart(state, side, ctx?.log ?? null);
}
export function huanyuanAfterSkill(...args) {
  const { ctx, self, foe } = resolveArgs(...args);
  if (!ctx) return;
  const selfReal = self ?? ctx.attacker ?? ctx.self ?? ctx.source ?? null;
  const foeReal = foe ?? getFoe(ctx) ?? ctx.defender ?? null;
  if (!selfReal) return;
  if (!isAttackMove(ctx)) return;
  const dmg = ctx.dealt ?? 0;
  const td = Math.floor(dmg * 0.4);
  if (td > 0 && foeReal) {
    try { applyChanneledDamage(ctx, foeReal, td, 'trueDamage'); } catch {}
  }
  const hl = Math.floor(dmg * 0.8);
  if (hl > 0) ctx.heal?.(selfReal, hl);
  if (foeReal) {
    foeReal.effects ??= [];
    if (dmg > 300) {
      foeReal.effects.push({ id: 2139, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe', spec: { op: 'blockAttack', chance: 100 } });
    } else {
      foeReal.effects.push({ id: 2139, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
    }
  }
}
export function huanyuanOnDamaged(...args) {
  const { ctx, self, foe } = resolveArgs(...args);
  if (!ctx) return;
  const selfReal = self ?? ctx.defender ?? ctx.self ?? null;
  const foeReal = foe ?? ctx.attacker ?? getFoe(ctx) ?? null;
  if (!selfReal) return;
  if (!isAttackMove(ctx)) return;
  const dmg = ctx.dealt ?? 0;
  const round = getRound(ctx);
  if (dmg <= 300) ensureTs(selfReal).huanyuanRestorePpRound = round;
  if (dmg > 300 && foeReal) {
    foeReal.effects ??= [];
    foeReal.effects.push({ id: 2139, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'priority', a: -1, delta: -1 } });
  }
}
export function huanyuanTurnEnd(...args) {
  const { ctx, self } = resolveArgs(...args);
  const selfReal = self ?? ctx?.self ?? ctx?.attacker ?? ctx?.defender ?? null;
  if (!selfReal) return;
  const round = getRound(ctx);
  if (selfReal.traitState?.huanyuanRestorePpRound === round && Array.isArray(selfReal.moves)) {
    for (const m of selfReal.moves) {
      const maxPp = m.maxPp ?? m.MaxPP ?? 5;
      const amt = Math.max(1, Math.floor(maxPp * 0.4));
      m.pp = Math.min(maxPp, (typeof m.pp === 'number' ? m.pp : 0) + amt);
    }
  }
  const state = ctx?.state ?? null;
  if (state) {
    const side = findSide(state, selfReal);
    if (side >= 0) runExecutorTurnEnd(state, side, ctx?.log ?? null);
  }
}

// ---------- 3. #4644 克雷弗德 (effectIcon:1845) ----------
export function keleifudeGrantConstruct(fighter, num, log = null) {
  if (!fighter || !(num >= 1 && num <= 4)) return false;
  const ts = ensureTs(fighter);
  if (!Array.isArray(ts.keleifudeConstructs)) ts.keleifudeConstructs = [];
  if (ts.keleifudeConstructs.includes(num)) return false;
  ts.keleifudeConstructs.push(num);
  log?.(`克雷弗德获得构造${num}`);
  return true;
}
export function keleifudeConstructCount(fighter) {
  return (fighter?.traitState?.keleifudeConstructs || []).length;
}
export function keleifudeHasConstruct(fighter, num) {
  return (fighter?.traitState?.keleifudeConstructs || []).includes(num);
}
export function keleifudeIsExcited(fighter) {
  return keleifudeConstructCount(fighter) >= 2;
}
export function keleifudeClearOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  ts.keleifudeConstructs = [];
  delete ts.keleifudeTurnMode;
  delete ts.keleifudeTurnCount;
}
function keleifudeMode(fighter) {
  const mode = fighter?.traitState?.keleifudeTurnMode;
  if (mode != null) {
    if (mode === true || mode === 1) return 'excited';
    if (typeof mode === 'string') {
      const m = mode.toLowerCase();
      if (m.includes('excit') || m.includes('激') || m.includes('offens') || m === 'attack') return 'excited';
      if (m.includes('defens') || m.includes('守') || m.includes('guard')) return 'defensive';
      return mode;
    }
    return mode;
  }
  return keleifudeIsExcited(fighter) ? 'excited' : 'defensive';
}
function keleifudeTurnCountOf(fighter) {
  const c = fighter?.traitState?.keleifudeTurnCount;
  if (typeof c === 'number' && Number.isFinite(c)) return c;
  return keleifudeConstructCount(fighter);
}
export function keleifudeTriggerExtraAction(self, foe, state, ctx, log = null) {
  if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || !isPvp(ctx, state)) return false;
  const effLog = log ?? ctx?.log ?? null;
  const effState = state ?? ctx?.state ?? null;
  if (keleifudeIsExcited(self)) {
    let bestMult = 0;
    for (const t of [5, 6, 122]) {
      const m = calcTypeEffectiveness(t, foe.type ?? foe.Type, ctx?.data ?? effState?.data, ctx);
      if (typeof m === 'number' && Number.isFinite(m)) bestMult = Math.max(bestMult, m);
    }
    bestMult = Math.max(0, bestMult);
    const dmg = Math.floor(300 * bestMult);
    const safeCtx = ctx && typeof ctx === 'object' ? { ...ctx, self: ctx.self ?? self } : { self, state: effState, log: effLog };
    if (!safeCtx.state && effState) safeCtx.state = effState;
    if (!safeCtx.log && effLog) safeCtx.log = effLog;
    if (typeof safeCtx.damage === 'function' && typeof safeCtx.applyPink === 'function') {
      try { applyChanneledDamage(safeCtx, foe, dmg, 'fixed'); } catch {}
    } else if (dmg > 0) {
      foe.hp = Math.max(0, foe.hp - dmg);
    }
    effLog?.(`克雷弗德核威强袭造成${dmg}点固定伤害`);
    return true;
  }
  const paraId = engineStatusFromClient(0);
  if (!ctx?.blocksStatus?.(foe, paraId)) {
    try { applyStatusResult(foe, paraId, null, effLog, self, ctx?.random); } catch {}
  }
  if (ctx?.addShield) ctx.addShield(self, 300);
  else self.shield = (self.shield || 0) + 300;
  effLog?.('克雷弗德激鸣雷封使对手麻痹并获得300点护盾');
  return true;
}
export function keleifudeActionPhaseEnd(self, foe, state, choseSkill, acted, ctx, log = null) {
  if (choseSkill && !acted && hasTraitOp(self, 'keleifudeOnEntry')) {
    return keleifudeTriggerExtraAction(self, foe, state, ctx, log);
  }
  return false;
}

export function keleifudeOnEntry(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!self) return;
  const ts = ensureTs(self);
  ts.keleifudeConstructs = [];
  delete ts.keleifudeTurnMode;
  delete ts.keleifudeTurnCount;
  ctx?.log?.('克雷弗德入场，构造重置');
}
export function keleifudeTurnStart(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!self) return;
  const ts = ensureTs(self);
  const count = typeof ctx?.constructCount === 'number' ? ctx.constructCount : keleifudeConstructCount(self);
  ts.keleifudeTurnCount = count;
  ts.keleifudeTurnMode = ctx?.turnMode ?? (count >= 2 ? 'excited' : 'defensive');
}
export function keleifudePriority(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx || !self) return;
  if (keleifudeMode(self) !== 'excited') return;
  if (!isAttackMove(ctx)) return;
  ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
}
export function keleifudeModifyOutgoing(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx || !self) return;
  if (keleifudeMode(self) !== 'excited') return;
  const count = keleifudeTurnCountOf(self);
  ctx.outgoingMul = (typeof ctx.outgoingMul === 'number' ? ctx.outgoingMul : 1) * (1 + 0.15 * count);
}
export function keleifudeModifyIncoming(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!ctx || !self) return;
  if (keleifudeMode(self) !== 'defensive') return;
  const count = keleifudeTurnCountOf(self);
  ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * Math.max(0, 1 - 0.1 * (4 - count));
}
export function keleifudeTurnEnd(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!self) return;
  if (keleifudeMode(self) !== 'defensive') return;
  for (const m of self.moves || []) {
    if ([1, 2].includes(moveCategory(m))) {
      const maxPp = m.maxPp ?? m.MaxPP ?? 5;
      if (typeof m.pp === 'number') m.pp = Math.min(maxPp, m.pp + 1);
    }
  }
}

// ---------- 4. #4921 天堂极龙兽 (effectIcon:2117) ----------
export function isTiantangFighter(fighter) {
  return hasTraitOp(fighter, 'tiantangBattleStart') || (fighter?.monsterId === 4921 && fighter?.soul?.id === 'effectIcon:2117');
}
export function tiantangClearOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  delete ts.tiantangOptimalRound;
}
export function tiantangOnStatusApplied(state, victim, statusId, applied, log = null) {
  if (!applied || !isTiantangFighter(victim) || !isPvp(null, state)) return false;
  const res = victim.resistance;
  const side = findSide(state, victim);
  const foe = side >= 0 ? state.fighters?.[1 - side] : null;
  const ts = ensureTs(victim);
  let matched = false;
  if (res?.primary === statusId) {
    for (const m of victim.moves || []) {
      const maxPp = m.maxPp ?? m.MaxPP ?? m.pp ?? 5;
      if (maxPp != null) m.pp = maxPp;
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，技能PP恢复');
  }
  if (res?.secondary === statusId) {
    if (foe) {
      foe.effects ??= [];
      foe.effects.push({ id: 2117, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，封锁对手异常');
  }
  if (res?.tertiary === statusId) {
    if (foe) {
      foe.effects ??= [];
      foe.effects.push({ id: 2117, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'blockAttack', chance: 100 } });
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，封锁对手攻击');
  }
  return matched;
}
export function tiantangOptimalOffenseMult(attacker, defender, data, baseMult, state = null) {
  if (!isTiantangFighter(attacker) || attacker.traitState?.tiantangOptimalRound !== state?.round) return baseMult;
  const defType = defender?.type ?? defender?.Type;
  const mults = [16, 12, 52].map((t) => calcTypeEffectiveness(t, defType, data, null));
  return Math.max(baseMult, ...mults);
}
export function tiantangOptimalDefenseMult(attacker, defender, attackType, data, baseMult, state = null) {
  if (!isTiantangFighter(defender) || defender.traitState?.tiantangOptimalRound !== state?.round) return baseMult;
  const mults = [16, 12, 52].map((t) => calcTypeEffectiveness(attackType, t, data, null));
  return Math.min(baseMult, ...mults);
}

export function tiantangBattleStart(...args) {
  const { ctx, self } = resolveArgs(...args);
  if (!self) return;
  const ts = ensureTs(self);
  if (!ts.tiantangInitDone) {
    ts.tiantangInitDone = true;
    ts.tiantangProcs = 0;
    const delta = Math.floor((self.maxHp ?? 0) * 0.2);
    self.maxHp = Math.max(1, (self.maxHp ?? 1) - delta);
    self.hp = Math.min(self.hp ?? self.maxHp, self.maxHp);
    ts.tiantangRecordMaxHp = self.maxHp;
    self.stats ??= {};
    for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
      self.stats[k] = (self.stats?.[k] ?? 0) + delta;
    }
    ctx?.log?.('天堂极龙兽入场调整');
  }
}
export function tiantangOnEntry(...args) {
  const { ctx, self, foe } = resolveArgs(...args);
  const selfReal = self ?? ctx?.self ?? null;
  const foeReal = foe ?? getFoe(ctx) ?? null;
  if (!selfReal || !foeReal) return;
  const ts = ensureTs(selfReal);
  if (ts.tiantangRecordMaxHp > 0 && foeReal.maxHp < ts.tiantangRecordMaxHp) {
    const delta = Math.floor(foeReal.maxHp * 0.2);
    foeReal.maxHp += delta;
    foeReal.hp = (foeReal.hp ?? 0) + delta;
    foeReal.stats ??= {};
    for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
      foeReal.stats[k] = Math.max(1, (foeReal.stats?.[k] ?? 1) - delta);
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    ctx?.log?.('天堂极龙兽入场调整对手');
  }
}
export function tiantangBattlePhaseEnd(...args) {
  const { ctx, self } = resolveArgs(...args);
  const selfReal = self ?? ctx?.self ?? ctx?.attacker ?? ctx?.defender ?? null;
  if (!selfReal || (selfReal.hp ?? 0) <= 0) return;
  const ts = ensureTs(selfReal);
  let effMax;
  try { effMax = effectiveMaxHpOf(selfReal); } catch { effMax = selfReal.maxHp ?? 0; }
  if (typeof effMax !== 'number' || !Number.isFinite(effMax)) effMax = (selfReal.maxHp ?? 0) + (selfReal.tempMaxHp || 0);
  const healRaw = Math.floor(effMax * (1 + (ts.tiantangProcs || 0)) / 4);
  const state = ctx?.state ?? null;
  let effectiveHeal = healRaw;
  if (effectiveHeal > 0 && state && queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, {fighter: selfReal, state})) {
    effectiveHeal = 0;
  }
  if (effectiveHeal > 0) {
    let reducePct = 0;
    for (const e of selfReal.effects || []) {
      if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) > 0) {
        reducePct += e.spec.pct;
      }
    }
    if (reducePct > 0) {
      effectiveHeal = Math.max(0, Math.floor((effectiveHeal * (100 - Math.min(100, reducePct))) / 100));
    }
  }
  if (effectiveHeal > 0 && state) {
    effectiveHeal = applyRuleMultipliers(RULE_CHANNELS.HEAL_MULTIPLIER, {fighter: selfReal, state}, effectiveHeal);
    const mySide = findSide(state, selfReal);
    const foeF = mySide >= 0 ? state.fighters?.[1 - mySide] : getFoe(ctx);
    if (foeF?.effects?.some(e => e.spec?.op === 'reduceFoeHealing' && !e.delay && e.turns > 0)) {
      effectiveHeal = Math.floor(effectiveHeal / 2);
    }
  }
  if (effectiveHeal > 0 && hasXingshu(selfReal)) {
    effectiveHeal = Math.floor(effectiveHeal * 1.3);
  }
  const hpBefore = selfReal.hp ?? 0;
  const missing = Math.max(0, effMax - hpBefore);
  let actualHealed;
  if (ctx && typeof ctx.heal === 'function') {
    const ret = ctx.heal(selfReal, healRaw);
    actualHealed = typeof ret === 'number' && Number.isFinite(ret) ? ret : Math.max(0, (selfReal.hp ?? 0) - hpBefore);
  } else {
    const clamped = Math.min(missing, effectiveHeal);
    selfReal.hp = hpBefore + clamped;
    actualHealed = clamped;
  }
  if ((selfReal.hp ?? 0) <= 0) return;
  const overflow = missing > 0
    ? (actualHealed >= missing ? Math.max(0, effectiveHeal - missing) : 0)
    : Math.max(0, effectiveHeal);
  if (overflow > 0) {
    const capRoom = Math.max(0, (ts.tiantangRecordMaxHp || selfReal.maxHp) - (selfReal.tempMaxHp || 0));
    const gain = Math.min(overflow, capRoom);
    if (gain > 0) {
      selfReal.tempMaxHp = (selfReal.tempMaxHp || 0) + gain;
      selfReal.hp = Math.min((selfReal.maxHp ?? 0) + selfReal.tempMaxHp, (selfReal.hp ?? 0) + gain);
    }
  } else {
    ts.tiantangOptimalRound = getRound(ctx) + 1;
  }
}

// ---------- 5. 安装原语 ----------
export function installMetaB11APrimitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  const wrap = (fn) => (_node, ctx) => fn(ctx);
  PRIMITIVES.bailuoOnEntry = wrap(bailuoOnEntry);
  PRIMITIVES.bailuoModifyOutgoing = wrap(bailuoModifyOutgoing);
  PRIMITIVES.bailuoAfterSkill = wrap(bailuoAfterSkill);
  PRIMITIVES.bailuoOnDamaged = wrap(bailuoOnDamaged);
  PRIMITIVES.bailuoTurnEnd = wrap(bailuoTurnEnd);
  PRIMITIVES.huanyuanBattleStart = wrap(huanyuanBattleStart);
  PRIMITIVES.huanyuanTurnStart = wrap(huanyuanTurnStart);
  PRIMITIVES.huanyuanAfterSkill = wrap(huanyuanAfterSkill);
  PRIMITIVES.huanyuanOnDamaged = wrap(huanyuanOnDamaged);
  PRIMITIVES.huanyuanTurnEnd = wrap(huanyuanTurnEnd);
  PRIMITIVES.keleifudeOnEntry = wrap(keleifudeOnEntry);
  PRIMITIVES.keleifudeTurnStart = wrap(keleifudeTurnStart);
  PRIMITIVES.keleifudePriority = wrap(keleifudePriority);
  PRIMITIVES.keleifudeModifyOutgoing = wrap(keleifudeModifyOutgoing);
  PRIMITIVES.keleifudeModifyIncoming = wrap(keleifudeModifyIncoming);
  PRIMITIVES.keleifudeTurnEnd = wrap(keleifudeTurnEnd);
  PRIMITIVES.tiantangBattleStart = wrap(tiantangBattleStart);
  PRIMITIVES.tiantangOnEntry = wrap(tiantangOnEntry);
  PRIMITIVES.tiantangBattlePhaseEnd = wrap(tiantangBattlePhaseEnd);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b11a:sishaGuiling',
  ({ battle }) => (battle?.boss ?? 0) === 0 && isSishaGuilingActive(battle), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b11a:sishaGuiling',
  ({ state }) => Boolean(state && isSishaGuilingActive(state)), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b11a:sishaGuiling',
  ({ state }) => isSishaGuilingActive(state), { priority: 20 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b11a:bailuoPercent',
  ({ fighter, source, channel, state }) => (channel === 'percent' && source ? bailuoPercentDamageScale(fighter, source, state) : 1), { priority: 40 });
registerRule(RULE_CHANNELS.FORCE_MUST_HIT, 'b11a:huanyuanMustHit',
  ({ fighter, state }) => huanyuanHasMustHit(fighter, state), { priority: 40 });
