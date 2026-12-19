// Meta Batch 12B soul trait primitives & helpers:
// 1. #4586 空元行者 (effectIcon:1791)
// 2. #3407 格劳恩斯（觉醒） (effectIcon:2093)
// 3. #4761 琉梦 (effectIcon:1972)
// (#4622 希拓已迁移至 simulator/spirits/4622-xituo.mjs)
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
} from '../effects/ops.mjs';
import {applyDamageResistance} from '../resistance.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  applyStatusResult,
  hasLeijie,
  clearStatuses,
} from '../statuses.mjs';
import {effectiveMaxHpOf} from './spirit-helpers.mjs';

// ---------- 内部通用工具 ----------
function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || side < 0) return null;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  if (!state.sideState[side]) state.sideState[side] = {};
  return state.sideState[side];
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
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      const team = state.teams[s];
      if (Array.isArray(team) && team.includes(fighter)) return s;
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
    if (n.else && check(n.else)) return true;
    if (n.actions && check(n.actions)) return true;
    return false;
  };
  return check(fighter?.traits);
}

function emitLog(log, message) {
  if (!log) return;
  try {
    if (typeof log === 'function') log(message);
    else if (Array.isArray(log)) log.push(message);
    else if (typeof log.push === 'function') log.push(message);
    else if (typeof log.log === 'function') log.log(message);
  } catch {
    // 日志失败不影响战斗逻辑
  }
}

function parsePrimArgs(args) {
  let self = null;
  let foe = null;
  let ctx = null;
  let skill = null;
  const fighters = [];
  for (const a of args) {
    if (!a || typeof a !== 'object') continue;
    // Skip AST trait node objects ({op: '...'}) passed as arg0 by traits/index.mjs
    if (typeof a.op === 'string' && a.state === undefined && a.self === undefined && a.hp === undefined) continue;
    const isSkillLike = (a.category !== undefined || a.Category !== undefined || a.skillCategory !== undefined)
      && a.hp === undefined && a.maxHp === undefined && a.moves === undefined
      && a.traits === undefined && a.state === undefined;
    if (isSkillLike) {
      skill = a;
      continue;
    }
    const isFighterLike = a.maxHp !== undefined || a.moves !== undefined || a.traits !== undefined
      || a.monsterId !== undefined || a.hp !== undefined || a.soul !== undefined;
    const isCtxLike = a.state !== undefined || a.log !== undefined || a.heal !== undefined
      || a.random !== undefined || a.outgoingMul !== undefined || a.incomingMul !== undefined
      || a.clearRound !== undefined || a.addShield !== undefined || a.self !== undefined
      || a.attacker !== undefined || a.user !== undefined || a.skill !== undefined || a.move !== undefined
      || a.selectedMove !== undefined || a.currentSkill !== undefined || a.currentMove !== undefined
      || a.usedSkill !== undefined || a.round !== undefined || a.blocksStatus !== undefined
      || a.target !== undefined || a.foe !== undefined || a.approx !== undefined || a.isApprox !== undefined
      || a.priorityAdd !== undefined;
    if (isCtxLike && !isFighterLike) {
      ctx = a;
      continue;
    }
    if (isFighterLike) {
      fighters.push(a);
      continue;
    }
    if (!ctx) {
      ctx = a;
      continue;
    }
    fighters.push(a);
  }
  if (fighters.length > 0) self = fighters[0];
  if (fighters.length > 1) foe = fighters[1];
  if (!ctx) ctx = {};
  if (ctx && typeof ctx === 'object') {
    if (!self) self = ctx.self ?? ctx.attacker ?? ctx.user ?? ctx.source ?? null;
    if (!foe) foe = getFoe(ctx);
    if (!skill) {
      skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? ctx.currentSkill ?? ctx.currentMove
        ?? ctx.usedSkill ?? ctx.usedMove ?? ctx.action?.skill ?? ctx.action?.move
        ?? ctx.currentAction?.skill ?? ctx.currentAction?.move ?? null;
    }
  }
  return {self, foe, ctx, skill};
}

function isAttackSkill(ctx, skill) {
  if (ctx?.isAttack === true || ctx?.isAttackSkill === true || ctx?.attackSkill === true) return true;
  if (ctx?.isAttack === false || ctx?.isAttackSkill === false || ctx?.attackSkill === false) return false;
  const s = skill ?? ctx?.move ?? ctx?.selectedMove ?? ctx?.skill ?? ctx?.currentSkill
    ?? ctx?.currentMove ?? ctx?.usedSkill ?? ctx?.usedMove ?? ctx?.action?.move ?? null;
  if (!s || typeof s !== 'object') return false;
  const cat = s.Category ?? s.category ?? s.cat ?? s.skillCategory
    ?? ctx?.skillCategory ?? ctx?.Category ?? ctx?.category ?? null;
  if (cat == null) return false;
  if (typeof cat === 'string') {
    const c = cat.trim().toLowerCase();
    if (c === 'physical' || c === 'special' || c === 'attack' || c === '1' || c === '2') return true;
    if (c === 'status' || c === '0' || c === '3' || c === '4' || c === 'other') return false;
    const n = Number(c);
    if (!Number.isNaN(n)) return n === 1 || n === 2;
    return false;
  }
  return cat === 1 || cat === 2;
}

function isStatusSkill(move) {
  if (!move || typeof move !== 'object') return false;
  const cat = move.Category ?? move.category ?? move.cat ?? move._cat ?? null;
  return Number(cat) === 4 || String(cat).trim().toLowerCase() === 'status';
}

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

function calcTypeEffectiveness(attackType, defendType, data = null, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  if (typeof ctx?.effectiveness === 'function') {
    try {
      const v = ctx.effectiveness(attackType, defendType);
      if (Number.isFinite(v)) return v;
    } catch {
      // fall through
    }
  }
  const resolvedData = data ?? ctx?.data ?? ctx?.state?.data ?? null;
  if (resolvedData?.types && resolvedData?.relations) {
    try {
      const a = resolvedData.types.find((t) => t.id === attackType);
      const b = resolvedData.types.find((t) => t.id === defendType);
      if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
        const rel = (x, y) => {
          const factor = resolvedData.relations.find((r) => r.type === x)?.Opponent?.find((o) => o.type === y)?.multiple;
          return Number.isFinite(factor) ? factor : 1;
        };
        if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
        if (a.en.length === 1) return combineRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
        const against = (y) => combineRelation(rel(a.en[0], y), rel(a.en[1], y));
        return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
      }
    } catch {
      return 1;
    }
  }
  return 1;
}

function inflictStatus(victim, source, statusId, ctx, turns = null, options = {}) {
  if (!victim || victim.hp <= 0 || statusId == null) return false;
  const rng = typeof ctx?.random === 'function' ? ctx.random : Math.random;
  const log = typeof ctx?.log === 'function' ? ctx.log : () => {};
  if (!options.convert && !options.ignoreImmunity && ctx?.blocksStatus?.(victim, statusId)) return false;
  return applyStatusResult(victim, statusId, turns, log, source, rng, options)?.succeeded ?? false;
}

function isKo(ctx, foe) {
  return !ctx?.koEffectsBlocked && (ctx?.targetHpBefore ?? 1) > 0 && foe != null && foe.hp <= 0;
}

function healSafe(ctx, fighter, amount) {
  const amt = Math.max(0, Math.floor(amount ?? 0));
  if (!fighter || fighter.hp <= 0 || amt <= 0) return 0;
  if (typeof ctx?.heal === 'function') return ctx.heal(fighter, amt);
  const cap = effectiveMaxHpOf(fighter) ?? fighter.maxHp ?? fighter.hp;
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + amt);
  return Math.max(0, fighter.hp - before);
}

function dealChanneledSafe(ctx, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount ?? 0));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof ctx?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof ctx.applyPink === 'function') && (!needTrue || typeof ctx.applyTrue === 'function')) {
      return applyChanneledDamage(ctx, target, amt, channel);
    }
    return ctx.damage(target, amt, {channel, source: ctx.self});
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function isApprox(ctx) {
  return Boolean(ctx?.approx || ctx?.isApprox || ctx?.isApproximate || ctx?.preview);
}

// =========================================================================
// 1. #4586 空元行者 (effectIcon:1791)
// =========================================================================

export function isKongyuanFighter(fighter) {
  return hasTraitOp(fighter, 'kongyuanTurnStart')
    || hasTraitOp(fighter, 'kongyuanAfterSkill')
    || (fighter?.monsterId === 4586 && fighter?.soul?.id === 'effectIcon:1791');
}

/**
 * 返回 move 在 fighter.moves 中的槽位下标 0..4；第五技能固定返回 4。
 */
export function kongyuanSlotIndex(fighter, move) {
  if (!fighter || !move) return -1;
  const moveId = typeof move === 'number' ? move : (move.ID ?? move.id ?? null);
  const moves = fighter.moves;
  if (!Array.isArray(moves) || !moves.length) {
    return (move.fifth || move.isExtra) ? 4 : -1;
  }
  const idx = moves.findIndex((sl) => sl && (
    sl === move
    || (moveId != null && (sl.id === moveId || sl.ID === moveId))
  ));
  if (idx < 0) return (move.fifth || move.isExtra) ? 4 : -1;
  if (moves[idx]?.fifth || move.fifth || move.isExtra) return 4;
  return Math.min(4, idx);
}

/**
 * 2号位「叵」：不受 PP 值限制（0 PP 仍可选取与使用）。
 */
export function kongyuanIgnoresPpForMove(fighter, move, state = null) {
  if (!isKongyuanFighter(fighter)) return false;
  if (state && !isPvp(null, state)) return false;
  return kongyuanSlotIndex(fighter, move) === 1;
}

/** 当前空妄诗章篇数（0..12，下场保留）。 */
export function kongyuanPoemCount(fighter) {
  return Math.max(0, Math.min(12, fighter?.traitState?.kongyuanPoems ?? 0));
}

/** 增加/减少空妄诗章（上限 12，下限 0）。 */
export function kongyuanAddPoems(fighter, n, log = null) {
  if (!fighter || !Number.isFinite(n) || n === 0) return kongyuanPoemCount(fighter);
  const ts = ensureTs(fighter);
  const before = kongyuanPoemCount(fighter);
  const next = Math.max(0, Math.min(12, before + Math.trunc(n)));
  ts.kongyuanPoems = next;
  if (next !== before) {
    emitLog(log, `${fighter.name ?? '空元行者'} 空妄诗章 ${next > before ? `+${next - before}` : `${next - before}`}（当前 ${next} 篇）`);
  }
  return next;
}

/** 将空妄诗章补充至至少 minN 篇（上限 12）。 */
export function kongyuanSetMinPoems(fighter, minN, log = null) {
  if (!fighter || !Number.isFinite(minN)) return kongyuanPoemCount(fighter);
  const ts = ensureTs(fighter);
  const before = kongyuanPoemCount(fighter);
  const target = Math.max(0, Math.min(12, Math.floor(minN)));
  if (target <= before) return before;
  ts.kongyuanPoems = target;
  emitLog(log, `${fighter.name ?? '空元行者'} 空妄诗章补充至 ${target} 篇`);
  return target;
}

/**
 * 尝试抹除 1 篇空妄诗章以执行一次「空元之诗」额外行动。
 * 触发「空元之渎」后不再消耗且不受 0 限制，直接返回 true。
 */
export function kongyuanTrySpendPoemForExtraAction(fighter, log = null) {
  if (!fighter) return false;
  const ts = ensureTs(fighter);
  if (ts.kongyuanBlasphemy) {
    emitLog(log, `${fighter.name ?? '空元行者'} 处于「空元之渎」，无消耗触发空元之诗额外行动`);
    return true;
  }
  const cur = kongyuanPoemCount(fighter);
  if (cur <= 0) return false;
  ts.kongyuanPoems = cur - 1;
  emitLog(log, `${fighter.name ?? '空元行者'} 抹除 1 篇空妄诗章（剩余 ${ts.kongyuanPoems} 篇），触发空元之诗额外行动`);
  return true;
}

/**
 * 空元之渎：当回合免疫异常状态判定（供 traitBlocks / engine.mjs blocksStatus 查询）。
 */
export function kongyuanBlocksStatus(fighter, _statusId, state = null) {
  if (!isKongyuanFighter(fighter) || !isPvp(null, state)) return false;
  const round = state?.round;
  return round != null && fighter?.traitState?.kongyuanImmStatusRound === round;
}

/**
 * 空元之渎：每场首次受到致死伤害时触发：
 * 清零所有空妄诗章、解除全部异常状态、当回合保留 1 点体力并免疫异常状态，
 * 永久进入「空元之渎」（之后执行空元之诗不消耗诗章且不受 0 限制，回合末 -200 体力上限）。
 * 当回合后续致死伤害亦继续保留 1 血。
 */
export function kongyuanOnLethal(fighter, state = null, log = null) {
  if (!isKongyuanFighter(fighter) || !isPvp(null, state)) return false;
  const ts = ensureTs(fighter);
  const round = state?.round ?? 0;
  // 当回合内后续致死继续锁 1 血
  if (ts.kongyuanBlasphemy && ts.kongyuanEndureRound === round) {
    fighter.hp = Math.max(1, fighter.hp);
    emitLog(log, `${fighter.name ?? '空元行者'} 当回合受「空元之渎」庇护，保留 1 点体力`);
    return true;
  }
  if (ts.kongyuanBlasphemy) return false;
  ts.kongyuanBlasphemy = true;
  ts.kongyuanPoems = 0;
  ts.kongyuanEndureRound = round;
  ts.kongyuanImmStatusRound = round;
  clearStatuses(fighter, { state, log });
  fighter.hp = 1;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  if (!fighter.effects.some((e) => e && e.id === 48 && e.origin === 'trait' && e.turns === 1)) {
    fighter.effects.push({
      id: 48, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'trait',
      spec: {op: 'immuneStatus'},
    });
  }
  emitLog(log, `${fighter.name ?? '空元行者'} 触发「空元之渎」：失去所有空妄诗章并解除异常，当回合保留 1 点体力且免疫异常！`);
  return true;
}

/**
 * 空元之录：空元行者存活于出战背包时，任意精灵阵亡离场后（且尚未被其他机制消逝）
 * 令其消逝、空元行者获得 1 篇空妄诗章（上限 12）并永久增加其消逝前体力上限的 10%
 * （单次不超过空元行者当前最大体力的 10%）。
 */
export function kongyuanOnBenchDeathVanish(state, deadFighter, _deadSide = -1, log = null) {
  if (!state || !isPvp(null, state) || !deadFighter) return false;
  if (deadFighter.hp > 0 || deadFighter.vanished) return false;
  const candidates = [];
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      for (const m of state.teams[s] || []) {
        if (m && m !== deadFighter && m.hp > 0 && isKongyuanFighter(m)) candidates.push(m);
      }
    }
  } else if (Array.isArray(state.fighters)) {
    for (const m of state.fighters) {
      if (m && m !== deadFighter && m.hp > 0 && isKongyuanFighter(m)) candidates.push(m);
    }
  }
  if (!candidates.length) return false;
  const ky = candidates[0];
  deadFighter.vanished = true;
  const deadMaxBefore = Math.max(0, deadFighter.maxHp ?? 0);
  const kyMax = Math.max(0, ky.maxHp ?? 0);
  const gain = Math.min(Math.floor(deadMaxBefore * 0.1), Math.floor(kyMax * 0.1));
  kongyuanAddPoems(ky, 1, log);
  if (gain > 0) {
    ky.maxHp = kyMax + gain;
    ky.hp = Math.min(ky.maxHp, (ky.hp ?? 0) + gain);
  }
  emitLog(
    log,
    `「空元之录」：${deadFighter.name ?? '阵亡精灵'} 消逝转化为 1 篇空妄诗章，${ky.name ?? '空元行者'} 体力上限永久 +${gain}（当前上限 ${ky.maxHp}）`,
  );
  return true;
}

/**
 * 空元之诗额外行动：按次元·龙系（type: 120，或 self.type）吃属性克制的系别额外行动伤害（非技能伤害）。
 */
export function kongyuanDealTypeExtraDamage(self, target, amount, state = null, data = null, label = '空元之诗', ctx = null) {
  if (!self || !target || target.hp <= 0 || !(amount > 0)) return 0;
  const resolvedData = data ?? ctx?.data ?? state?.data ?? null;
  const hasSelfType = self.type != null
    && (!resolvedData?.types || resolvedData.types.some((t) => t.id === self.type));
  // 次元·龙系在 data.types 中为 id: 120（空元行者 self.type === 120）
  const atkType = hasSelfType ? self.type : 120;
  const mult = calcTypeEffectiveness(atkType, target.type ?? target.typeId, resolvedData, ctx);
  const raw = Math.floor(amount * mult);
  if (raw <= 0) return 0;
  let dealt = 0;
  if (typeof ctx?.damage === 'function') {
    const pinkAmt = typeof ctx.applyPink === 'function' ? ctx.applyPink(target, raw) : raw;
    dealt = ctx.damage(target, pinkAmt, {
      channel: 'percent',
      source: self,
      extraAction: true,
      nonSkillDamage: true,
    });
  } else {
    dealt = Math.min(target.hp, raw);
    target.hp = Math.max(0, target.hp - dealt);
  }
  emitLog(
    ctx?.log,
    `${self.name ?? '空元行者'}「${label}」额外行动对 ${target.name ?? '对手'} 造成 ${dealt} 点次元·龙系伤害（克制 ×${mult}）`,
  );
  return dealt;
}

export function kongyuanTurnStart(...args) {
  const {self, ctx, skill} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  const slotIdx = kongyuanSlotIndex(self, skill);
  const ts = ensureTs(self);
  ts.kongyuanRoundSlot = slotIdx;
  ts.kongyuanRoundSlotRound = getRound(ctx);
  // 3号位「乂」：回合开始时解除自身的异常状态
  if (slotIdx === 2 && !isApprox(ctx) && Array.isArray(self.statuses) && self.statuses.length > 0) {
    clearStatuses(self, ctx);
    emitLog(ctx.log, `${self.name} 触发 3 号位铭文「乂」，回合开始解除自身全部异常状态`);
    return true;
  }
  return false;
}

export function kongyuanPriority(...args) {
  const {self, ctx, skill} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  // 1号位「仐」：先制 +1
  if (kongyuanSlotIndex(self, skill) === 0) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
    return true;
  }
  return false;
}

export function kongyuanModifyOutgoing(...args) {
  const {self, ctx, skill} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  let changed = false;
  // ① 1号位「仐」：无视对手能力提升与自身能力下降
  if (kongyuanSlotIndex(self, skill) === 0) {
    ctx.ignoreFoeUp = true;
    ctx.ignoreSelfDown = true;
    changed = true;
  }
  // ② 5号位「卪」永久增伤：+10% × stacks（通用加算 AMP）
  const jieStacks = self.traitState?.kongyuanJieStacks ?? 0;
  if (jieStacks > 0) {
    applyOutgoingAmp(ctx, 10 * jieStacks, {extra: false});
    changed = true;
  }
  // ③ 兜底处理 SE 2094 每篇诗章 +20% 伤害（与 SE 2094 outgoing hook 互斥防双算）
  const has2094 = Array.isArray(skill?.SideEffect) && skill.SideEffect.includes(2094);
  if (has2094 && !ctx._ky2094Applied) {
    const poems = kongyuanPoemCount(self);
    if (poems > 0) {
      ctx._ky2094Applied = true;
      ctx.outgoingMul = (ctx.outgoingMul ?? 1) * (1 + 0.2 * poems);
      changed = true;
    }
  }
  return changed;
}

export function kongyuanModifyIncoming(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  const ts = ensureTs(self);
  let changed = false;
  // ① 4号位「卌」挂的对手下次攻击伤害 -40%（通用加算减伤槽）
  if ((ts.kongyuanXiReduceHits ?? 0) > 0) {
    if (!isApprox(ctx)) {
      ts.kongyuanXiReduceHits -= 1;
      ts.kongyuanXiConsumedRound = getRound(ctx);
    }
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 40;
    emitLog(ctx.log, `${self.name} 触发「卌」减伤，本次受到的攻击伤害减少 40%`);
    changed = true;
  }
  // ② 5号位「卪」永久受攻伤 -10% × stacks（通用加算减伤槽）
  const jieStacks = ts.kongyuanJieStacks ?? 0;
  if (jieStacks > 0) {
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 10 * jieStacks;
    changed = true;
  }
  return changed;
}

export function kongyuanAfterSkill(...args) {
  const {self, foe, ctx, skill} = parsePrimArgs(args);
  if (!self || !isPvp(ctx) || isApprox(ctx)) return false;
  const ts = ensureTs(self);
  const slotIdx = kongyuanSlotIndex(self, skill);
  let changed = false;

  // ① 2号位「叵」：命中时吸取对手所有技能 1 点 PP（属性技在 engine 中 hit===attackResolved===false，故属性技视为已命中）
  if (slotIdx === 1 && (ctx.hit !== false || isStatusSkill(skill)) && foe && foe.hp > 0 && Array.isArray(foe.moves)) {
    let drainedCount = 0;
    for (const sl of foe.moves) {
      if (sl && (sl.pp ?? 0) > 0) {
        sl.pp -= 1;
        drainedCount += 1;
      }
    }
    if (drainedCount > 0 && Array.isArray(self.moves)) {
      for (const sl of self.moves) {
        if (!sl) continue;
        const cap = sl.maxPp ?? sl.MaxPP ?? 0;
        if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
      }
      emitLog(ctx.log, `${self.name} 触发 2 号位铭文「叵」，吸取 ${foe.name} 全技能 1 点 PP`);
      changed = true;
    }
  }

  // ② 4号位「卌」：使用后吸取对手最大体力的 40% 且减少对手下次攻击 40% 的伤害
  if (slotIdx === 3 && self.hp > 0) {
    if (foe && foe.hp > 0) {
      const drainAmt = Math.floor((foe.maxHp ?? 0) * 0.4);
      if (drainAmt > 0) {
        const removed = dealChanneledSafe(ctx, foe, drainAmt, 'percent');
        const gained = healSafe(ctx, self, drainAmt);
        emitLog(ctx.log, `${self.name} 触发 4 号位铭文「卌」，吸取 ${foe.name} ${removed} 点体力（恢复 ${gained} 点）并减少对手下次攻击 40% 伤害`);
      }
    }
    ts.kongyuanXiReduceHits = (ts.kongyuanXiReduceHits ?? 0) + 1;
    changed = true;
  }

  // ③ 5号位「卪」：击败对手后减自身当前体力上限 20% + 永久受攻伤 -10% / 造攻伤 +10%
  if (slotIdx === 4 && isKo(ctx, foe) && self.hp > 0) {
    const loss = Math.max(1, Math.floor((self.maxHp ?? 1) * 0.2));
    self.maxHp = Math.max(1, (self.maxHp ?? 1) - loss);
    self.hp = Math.min(self.hp, self.maxHp);
    ts.kongyuanJieStacks = (ts.kongyuanJieStacks ?? 0) + 1;
    emitLog(
      ctx.log,
      `${self.name} 触发 5 号位铭文「卪」击败对手：体力上限减少 ${loss}（当前 ${self.maxHp}），永久造攻伤 +${ts.kongyuanJieStacks * 10}%、受攻伤 -${ts.kongyuanJieStacks * 10}%`,
    );
    changed = true;
  }

  // ④ SE 2089「空元之诗·烙」挂的「下次击败对手恢复自身全部体力与 PP」
  if (ts.kongyuanLaoFullRestorePending && isKo(ctx, foe) && self.hp > 0) {
    ts.kongyuanLaoFullRestorePending = false;
    const capHp = effectiveMaxHpOf(self) ?? self.maxHp;
    if (capHp != null) self.hp = capHp;
    for (const sl of self.moves || []) {
      if (!sl) continue;
      const capPp = sl.maxPp ?? sl.MaxPP;
      if (capPp != null) sl.pp = capPp;
    }
    emitLog(ctx.log, `${self.name} 触发「空元之诗·烙」击杀回满：恢复自身全部体力与 PP`);
    changed = true;
  }

  return changed;
}

export function kongyuanTurnEnd(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx) || isApprox(ctx)) return false;
  if (!self.traitState?.kongyuanBlasphemy) return false;
  const before = self.maxHp ?? 1;
  self.maxHp = Math.max(1, before - 200);
  self.hp = Math.min(self.hp, self.maxHp);
  emitLog(ctx.log, `${self.name} 受「空元之渎」影响，回合结束体力上限减少 200（当前 ${self.maxHp}）`);
  return true;
}

// =========================================================================
// 2. #3407 格劳恩斯（觉醒 effectIcon:2093）
// =========================================================================

export function isGelaonsiAwakened(fighter) {
  return hasTraitOp(fighter, 'gelaonsiTurnStart')
    || hasTraitOp(fighter, 'gelaonsiTurnEnd')
    || (fighter?.monsterId === 3407 && fighter?.soul?.id === 'effectIcon:2093');
}

export function gelaonsiJiujieLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.glJiujie ?? 0));
}

export function gelaonsiBailianLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.glBailian ?? 0));
}

export function gelaonsiGroups(f) {
  return Math.min(gelaonsiJiujieLayers(f), gelaonsiBailianLayers(f));
}

function gelaonsiHasJiujie(f) {
  return gelaonsiJiujieLayers(f) > 0 || (f?.traitState?.glInheritedJiujieTurns ?? 0) > 0;
}

function gelaonsiHasBailian(f) {
  return gelaonsiBailianLayers(f) > 0 || (f?.traitState?.glInheritedBailianTurns ?? 0) > 0;
}

/** 追踪在场格劳恩斯（或继承百炼之炎的队友）与其在场对手的弱引用映射，供回合内 STATUS_REWRITE 实时查询。 */
const bailianFoeToHolder = new WeakMap();

function syncBailianOpponentLink(holder, foe, state = null) {
  if (!holder || !foe || holder === foe) return;
  if (state && (state.boss ?? 0) !== 0) return;
  bailianFoeToHolder.set(foe, { holder, state: state ?? null });
}

function hasActiveJiujie(f) {
  if (!f || (f.hp != null && f.hp <= 0)) return false;
  if ((f.traitState?.glInheritedJiujieTurns ?? 0) > 0) return true;
  return isGelaonsiAwakened(f) && gelaonsiJiujieLayers(f) > 0;
}

function hasActiveBailian(f) {
  if (!f || (f.hp != null && f.hp <= 0)) return false;
  if ((f.traitState?.glInheritedBailianTurns ?? 0) > 0) return true;
  return isGelaonsiAwakened(f) && gelaonsiBailianLayers(f) > 0;
}

function resolveBailianHolderForFoe(fighter, source) {
  if (source && source !== fighter && hasActiveBailian(source)) {
    return source;
  }
  const link = fighter ? bailianFoeToHolder.get(fighter) : null;
  if (!link) return null;
  const { holder, state } = link;
  if (!holder || holder === fighter) return null;
  if (state) {
    if ((state.boss ?? 0) !== 0) return null;
    if (!Array.isArray(state.fighters) || !state.fighters.includes(holder) || !state.fighters.includes(fighter)) {
      return null;
    }
  }
  return hasActiveBailian(holder) ? holder : null;
}

/**
 * S3-1 / S3-2 实时回合内异常改写（九劫之痕 / 百炼之炎）：
 * - 九劫之痕：持有者受到非限制类弱化异常（tab === 2 && !restricted）时实时改写为雷解（id 32）
 * - 百炼之炎：对手受到非限制类附属异常（tab === 3 && !restricted）时实时改写为烧伤（id 3）
 */
export function gelaonsiRewriteIncomingStatus(rw) {
  if (!rw || rw.nextStatusId != null || !rw.fighter || !rw.def || rw.def.restricted) return false;
  const { fighter, source, def } = rw;
  if (def.tab === 2 && hasActiveJiujie(fighter)) {
    rw.nextStatusId = 32;
    rw.message = `${fighter.name}「九劫之痕」将${def.name}实时改写为雷解`;
    return true;
  }
  if (def.tab === 3) {
    const holder = resolveBailianHolderForFoe(fighter, source);
    if (holder) {
      rw.nextStatusId = 3;
      rw.message = `${holder.name}「百炼之炎」将 ${fighter.name} 的${def.name}实时改写为烧伤`;
      return true;
    }
  }
  return false;
}

/**
 * SE 2487：未击败对手时，平均自身九劫之痕、百炼之炎的层数。
 */
export function gelaonsiAverageMarks(f, log = null) {
  if (!f) return {jiujie: 0, bailian: 0};
  const ts = ensureTs(f);
  const a = gelaonsiJiujieLayers(f);
  const b = gelaonsiBailianLayers(f);
  const sum = a + b;
  const hi = Math.min(3, Math.ceil(sum / 2));
  const lo = Math.min(3, Math.floor(sum / 2));
  const nextA = a >= b ? hi : lo;
  const nextB = a >= b ? lo : hi;
  ts.glJiujie = nextA;
  ts.glBailian = nextB;
  emitLog(log, `${f.name ?? '格劳恩斯'} 平均印记层数：九劫之痕 ${a}→${nextA}，百炼之炎 ${b}→${nextB}`);
  return {jiujie: nextA, bailian: nextB};
}

/**
 * 九劫之痕免疫麻痹 (id 5)，百炼之炎免疫焚烬 (id 20)（含下只出场队友继承的 1 回合）。
 */
export function gelaonsiImmuneStatus(fighter, statusId, state = null) {
  if (!fighter || !isPvp(null, state)) return false;
  if (statusId === 5 && gelaonsiHasJiujie(fighter)) return true;
  if (statusId === 20 && gelaonsiHasBailian(fighter)) return true;
  return false;
}

/**
 * 格劳恩斯回合末高体无雷解分支挂的「对手下 2 次属性技能先制 -2 且无法附加异常状态」：
 * 查询先制修正（供 engine.mjs resolveRoundPriorities 调用）。
 */
export function gelaonsiFoeStatusPriorityDelta(actor, move) {
  if (!actor || !isStatusSkill(move)) return 0;
  let delta = 0;
  for (const fx of actor.effects || []) {
    if (!fx || fx.delay || fx.spec?.op !== 'glFoeStatusDebuff') continue;
    if ((fx.spec.left ?? fx.hits ?? 0) > 0) delta += fx.spec.prioDelta ?? -2;
  }
  return delta;
}

/**
 * 格劳恩斯「对手下 2 次属性技能先制 -2 且无法附加异常状态」：
 * 对手使用属性技能时消耗 1 次并标记本次行动无法附加异常状态。
 */
export function gelaonsiConsumeFoeStatusDebuff(actor, move, log = null) {
  if (!actor || !isStatusSkill(move)) return false;
  const fx = (actor.effects || []).find(
    (e) => e && !e.delay && e.spec?.op === 'glFoeStatusDebuff' && (e.spec.left ?? e.hits ?? 0) > 0,
  );
  if (!fx) return false;
  if (fx.spec.left != null) fx.spec.left -= 1;
  if (fx.hits != null) fx.hits -= 1;
  if ((fx.spec.left ?? 1) <= 0 || (fx.hits ?? 1) <= 0) {
    actor.effects = (actor.effects || []).filter((e) => e !== fx);
  }
  actor._blockStatusInflict = true;
  emitLog(log, `${actor.name} 受格劳恩斯魂印影响，本次属性技能先制 -2 且无法附加异常状态`);
  return true;
}

/**
 * 格劳恩斯下场交接：己方下只出场精灵继承 1 回合九劫之痕与百炼之炎。
 */
export function gelaonsiApplyInheritedMarksOnEntry(fighter, state, side, log = null) {
  const ss = state?.sideState?.[side];
  if (!ss?.glInheritMarks || !fighter || fighter.hp <= 0) return false;
  ss.glInheritMarks = null;
  const ts = ensureTs(fighter);
  ts.glInheritedJiujieTurns = 1;
  ts.glInheritedBailianTurns = 1;
  const foe = state?.fighters?.[1 - side] ?? null;
  if (foe && isPvp(null, state)) syncBailianOpponentLink(fighter, foe, state);
  emitLog(log, `${fighter.name} 登场继承了 1 回合「九劫之痕」与「百炼之炎」`);
  return true;
}

/**
 * SE 2481：格劳恩斯击败对手后，对手下只精灵出战时按组数 k=1..3 依次附加束缚(14)/麻痹(5)/焚烬(20)
 * 并吸取其最大体力的 10% × k。
 */
export function gelaonsiOnFoeSwitchIn(state, side, newActive, _data = null, log = null, random = null, ops = null) {
  if (!state || !isPvp(null, state) || !newActive || newActive.hp <= 0) return false;
  const ss = state.sideState?.[side];
  const k = Math.max(0, Math.min(3, ss?.gl2481EntryGroups ?? 0));
  if (k <= 0) return false;
  ss.gl2481EntryGroups = 0;
  const opp = state.fighters?.[1 - side] ?? null;
  const rng = typeof random === 'function' ? random : Math.random;
  const logFn = typeof log === 'function' ? log : () => {};
  const seq = [14, 5, 20]; // 束缚、麻痹、焚烬
  for (let i = 0; i < k; i += 1) {
    if (ops?.blocksStatus?.(newActive, seq[i])) {
      emitLog(log, `${newActive.name} 免疫异常，${seq[i]} 未生效`);
      continue;
    }
    applyStatusResult(newActive, seq[i], null, logFn, opp, rng);
  }
  const drainAmt = Math.floor((newActive.maxHp ?? 0) * 0.1 * k);
  if (drainAmt > 0 && newActive.hp > 0) {
    let removed = 0;
    if (typeof ops?.damagePink === 'function') {
      removed = ops.damagePink(newActive, drainAmt, 'percent', opp);
    } else {
      let amt = applyDamageResistance(newActive, drainAmt, 'percent');
      if (newActive.barrier > 0 && amt > 0) {
        const ab = Math.min(newActive.barrier, amt);
        newActive.barrier -= ab;
        amt -= ab;
      }
      removed = Math.min(newActive.hp, Math.max(0, Math.floor(amt)));
      newActive.hp = Math.max(0, newActive.hp - removed);
    }
    let gained = 0;
    if (opp && opp.hp > 0) {
      if (typeof ops?.heal === 'function') {
        gained = ops.heal(opp, drainAmt);
      } else {
        const cap = effectiveMaxHpOf(opp) ?? opp.maxHp ?? opp.hp;
        const before = opp.hp;
        opp.hp = Math.min(cap, opp.hp + drainAmt);
        gained = Math.max(0, opp.hp - before);
      }
    }
    emitLog(log, `「王·焚罡九虺」(${k} 组)：对 ${newActive.name} 施加前 ${k} 种异常并吸取 ${removed} 点体力（恢复 ${gained} 点）`);
  }
  return true;
}

function gelaonsiHas2479PriorityNull(actor, foe) {
  if (!actor || !foe?.effects?.length || !(actor.maxHp > 0)) return false;
  for (const fx of foe.effects) {
    if (!fx || fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'foeLowHpPriorityBlock') {
      const hpPct = fx.spec.hpPct ?? 30;
      if (actor.hp * 100 < actor.maxHp * hpPct) return true;
    }
  }
  return false;
}

export function gelaonsiTurnStart(...args) {
  const {self, foe, ctx} = parsePrimArgs(args);
  if (!self || !foe || self.hp <= 0 || !isPvp(ctx)) return false;
  if (!isApprox(ctx)) syncBailianOpponentLink(self, foe, ctx?.state);
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (self.hp > foe.hp) {
    ts.glHighPrioRound = round;
    ts.glHighLeijieRound = round;
    emitLog(ctx.log, `${self.name} 回合开始体力高于对手：当回合攻击技能先制 +1 且使用时令自身雷解 3 回合`);
    return true;
  }
  return false;
}

export function gelaonsiPriority(...args) {
  const {self, foe, ctx, skill} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  // ③ 检查对手持有的 SE 2479 敌低血先制失效
  if (gelaonsiHas2479PriorityNull(self, foe)) {
    ctx.priorityNullified = true;
    return false;
  }
  const ts = ensureTs(self);
  const round = getRound(ctx);
  let bonus = 0;
  // ① 高体当回合攻技先制 +1
  if (ts.glHighPrioRound === round && isAttackSkill(ctx, skill)) {
    bonus += 1;
  }
  // ② 回合末低体分支挂的下 2 次攻技先制 +2
  if ((ts.glLowAtkCharges ?? 0) > 0 && isAttackSkill(ctx, skill)) {
    bonus += 2;
  }
  if (bonus !== 0) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + bonus;
    return true;
  }
  return false;
}

export function gelaonsiAfterSkill(...args) {
  const {self, foe, ctx, skill} = parsePrimArgs(args);
  if (!self || !isPvp(ctx) || isApprox(ctx)) return false;
  if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
  const ts = ensureTs(self);
  const round = getRound(ctx);
  let changed = false;

  // ① 高体用攻技时施加 3 回合雷解(32)：成功 +1 层九劫之痕(上限3)，未触发令对手焚烬(20) 3 回合
  if (ts.glHighLeijieRound === round && isAttackSkill(ctx, skill) && self.hp > 0) {
    ts.glHighLeijieRound = -1;
    const ok = inflictStatus(self, self, 32, ctx, 3);
    if (ok) {
      const next = Math.min(3, gelaonsiJiujieLayers(self) + 1);
      ts.glJiujie = next;
      emitLog(ctx.log, `${self.name} 雷解触发成功，获得 1 层「九劫之痕」（当前 ${next} 层）`);
    } else if (foe && foe.hp > 0) {
      inflictStatus(foe, self, 20, ctx, 3);
      emitLog(ctx.log, `${self.name} 雷解未触发，令 ${foe.name} 焚烬 3 回合`);
    }
    changed = true;
  }

  // ② 消耗低体下 2 次攻技先制 +2 充能，使用后令对手焚烬(20)
  if ((ts.glLowAtkCharges ?? 0) > 0 && isAttackSkill(ctx, skill)) {
    ts.glLowAtkCharges -= 1;
    if (foe && foe.hp > 0) {
      inflictStatus(foe, self, 20, ctx, null);
      emitLog(ctx.log, `${self.name} 消耗低体攻技先制充能（剩余 ${ts.glLowAtkCharges} 次），令 ${foe.name} 焚烬`);
    }
    changed = true;
  }

  // ③ SE 2481：击败对手时将当前组数写入对手侧待结算槽位
  if (ts.gl2481Pending && isKo(ctx, foe)) {
    ts.gl2481Pending = false;
    const mySide = findSide(ctx.state, self);
    const foeSide = mySide >= 0 ? 1 - mySide : findSide(ctx.state, foe);
    const groups = gelaonsiGroups(self);
    if (groups > 0 && foeSide >= 0 && ctx.state) {
      const ss = ensureSideState(ctx.state, foeSide);
      if (ss) {
        ss.gl2481EntryGroups = groups;
        emitLog(ctx.log, `${self.name} 击败对手，记录 ${groups} 组印记将于对方下只精灵出场时结算`);
      }
    }
    changed = true;
  }

  return changed;
}

export function gelaonsiBattlePhaseEnd(...args) {
  const {self, foe, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx) || isApprox(ctx)) return false;
  if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
  const ts = ensureTs(self);
  // 战阶末低体 (self.hp < foe.hp)：100% 麻痹(5) 3 回合；成功则烧伤(3) 3 回合；未触发 +1 层百炼之炎(上限3)
  if (foe && foe.hp > 0 && self.hp < foe.hp) {
    const paralyzed = inflictStatus(foe, self, 5, ctx, 3);
    if (paralyzed) {
      inflictStatus(foe, self, 3, ctx, 3);
      emitLog(ctx.log, `${self.name} 体力低于对手：麻痹触发成功，追加令 ${foe.name} 烧伤 3 回合`);
    } else {
      const next = Math.min(3, gelaonsiBailianLayers(self) + 1);
      ts.glBailian = next;
      emitLog(ctx.log, `${self.name} 麻痹未触发，获得 1 层「百炼之炎」（当前 ${next} 层）`);
    }
    return true;
  }
  return false;
}

export function gelaonsiTurnEnd(...args) {
  const {self, foe, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx) || isApprox(ctx)) return false;
  if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
  const ts = ensureTs(self);
  const rng = typeof ctx?.random === 'function' ? ctx.random : Math.random;
  const logFn = typeof ctx?.log === 'function' ? ctx.log : () => {};
  let changed = false;

  // ② 回合末并行分支：
  // 2a. 任意一方处于异常状态 -> 恢复自身最大体力 1/3
  if ((self.statuses?.length ?? 0) > 0 || (foe?.statuses?.length ?? 0) > 0) {
    const gained = healSafe(ctx, self, Math.floor((self.maxHp ?? 0) / 3));
    if (gained > 0) emitLog(ctx.log, `${self.name} 回合结束因场上存在异常状态，恢复 ${gained} 点体力`);
    changed = true;
  }
  // 2b. 自身无雷解且高体 -> 对手下 2 次属性技能先制 -2 且无法附加异常状态
  if (foe && foe.hp > 0 && !hasLeijie(self) && self.hp > foe.hp) {
    if (!Array.isArray(foe.effects)) foe.effects = [];
    foe.effects = foe.effects.filter((e) => !(e && e.spec?.op === 'glFoeStatusDebuff'));
    foe.effects.push({
      id: 2093,
      kind: 'turn',
      turns: null,
      hits: 2,
      shield: null,
      bind: 'foe',
      countBased: true,
      origin: 'trait',
      spec: {op: 'glFoeStatusDebuff', prioDelta: -2, left: 2},
    });
    emitLog(ctx.log, `${self.name} 无雷解且体力高于对手，令 ${foe.name} 下 2 次属性技能先制 -2 且无法附加异常状态`);
    changed = true;
  }
  // 2c. 对手无烧伤且低体 -> 自身下 2 次攻击技能先制 +2 且使用后令对手焚烬
  if (foe && foe.hp > 0 && !(foe.statuses || []).some((s) => s.id === 3) && self.hp < foe.hp) {
    ts.glLowAtkCharges = 2;
    emitLog(ctx.log, `${self.name} 对手无烧伤且自身体力低于对手，自身下 2 次攻击技能先制 +2 且用后令对手焚烬`);
    changed = true;
  }

  // ③ 九劫之痕将自身弱化类异常(tab===2)转 3 回合雷解(32)；百炼之炎将对手附属类异常(tab===3)转 3 回合烧伤(3)
  if (gelaonsiHasJiujie(self) && Array.isArray(self.statuses) && self.statuses.some((s) => STATUS_DEFS[s.id]?.tab === 2)) {
    self.statuses = self.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 2);
    applyStatus(self, 32, 3, logFn, self, false, rng, {convert: true});
    emitLog(ctx.log, `${self.name}「九劫之痕」将自身弱化类异常转化为 3 回合雷解`);
    changed = true;
  }
  if (foe && foe.hp > 0 && gelaonsiHasBailian(self) && Array.isArray(foe.statuses) && foe.statuses.some((s) => STATUS_DEFS[s.id]?.tab === 3)) {
    foe.statuses = foe.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 3);
    applyStatus(foe, 3, 3, logFn, self, false, rng, {convert: true});
    emitLog(ctx.log, `${self.name}「百炼之炎」将 ${foe.name} 附属类异常转化为 3 回合烧伤`);
    changed = true;
  }

  // 递减继承印记回合
  if ((ts.glInheritedJiujieTurns ?? 0) > 0) ts.glInheritedJiujieTurns -= 1;
  if ((ts.glInheritedBailianTurns ?? 0) > 0) ts.glInheritedBailianTurns -= 1;

  return changed;
}

export function gelaonsiOnSwitchOut(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || !isPvp(ctx)) return false;
  const ts = ensureTs(self);
  const groups = gelaonsiGroups(self);
  ts.glJiujie = groups;
  ts.glBailian = groups;
  const mySide = findSide(ctx.state, self);
  const foe = getFoe(ctx) ?? (mySide >= 0 ? ctx?.state?.fighters?.[1 - mySide] : null);
  if (foe && bailianFoeToHolder.get(foe)?.holder === self) {
    bailianFoeToHolder.delete(foe);
  }
  if (groups > 0 && mySide >= 0 && ctx.state) {
    const ss = ensureSideState(ctx.state, mySide);
    if (ss) ss.glInheritMarks = {turns: 1};
  }
  emitLog(ctx.log, groups > 0
    ? `${self.name} 下场保留 ${groups} 组「九劫之痕 / 百炼之炎」，并赋予己方下只出场精灵 1 回合印记`
    : `${self.name} 下场时无成组印记，不赋予继承印记`);
  return true;
}

// =========================================================================
// 3. #4761 琉梦 (effectIcon:1972)
// =========================================================================

export function isLiumengFighter(fighter) {
  return hasTraitOp(fighter, 'liumengBattleStart')
    || hasTraitOp(fighter, 'liumengOnEntry')
    || (fighter?.monsterId === 4761 && fighter?.soul?.id === 'effectIcon:1972');
}

/** 己方当前危机感（恒常存在，初始为 1；叠加骑士决斗·落败等团队危机感）。 */
export function liumengCrisis(state, side) {
  if (!state || side < 0) return 1;
  const ss = state.sideState?.[side];
  const base = Math.max(1, ss?.liumengCrisis ?? 1);
  const duelExtra = Math.max(0, ss?.crisis ?? 0);
  return base + duelExtra;
}

/** 增加己方危机感（如 SE 2305）。 */
export function liumengAddCrisis(state, side, delta, log = null) {
  if (!state || side < 0 || !Number.isFinite(delta) || delta === 0) return liumengCrisis(state, side);
  const ss = ensureSideState(state, side);
  const cur = Math.max(1, ss.liumengCrisis ?? 1);
  ss.liumengCrisis = Math.max(1, cur + Math.trunc(delta));
  emitLog(log, `己方「危机感」+${Math.trunc(delta)}（当前 ${ss.liumengCrisis} 点）`);
  return ss.liumengCrisis;
}

/** 己方是否仍存在未转化且未被摧毁的「希望之花」。 */
export function liumengHasHopeFlower(state, side) {
  if (!state || side < 0 || !isPvp(null, state)) return false;
  const ss = state.sideState?.[side];
  return Boolean(ss?.liumengHopeFlowerActive && !ss?.liumengHopeFlowerDestroyed && !ss?.liumengHopeActive);
}

/** 己方的「希望之花」是否已被摧毁。 */
export function liumengHopeFlowerDestroyed(state, side) {
  if (!state || side < 0) return false;
  return Boolean(state.sideState?.[side]?.liumengHopeFlowerDestroyed);
}

/**
 * 团队永久「希望」（希望之花成长至 100 点转化）：
 * ① 免疫秒杀；② 受攻/固/粉伤额外 -25%；③ 每回合首次进入异常时消除对手回合类效果。
 */
export function liumengHasHope(state, side) {
  if (!state || side < 0 || !isPvp(null, state)) return false;
  return Boolean(state.sideState?.[side]?.liumengHopeActive === true);
}

/**
 * 希望效果 ③：己方精灵每回合首次进入异常状态时消除对手回合类效果。
 */
export function liumengOnHopeStatusInflicted(state, victimSide, clearRoundFn, log = null) {
  if (!liumengHasHope(state, victimSide)) return false;
  const ss = state.sideState[victimSide];
  const round = state.round ?? 0;
  if (ss.liumengHopeClearRound === round) return false;
  ss.liumengHopeClearRound = round;
  const foe = state.fighters?.[1 - victimSide];
  if (foe && foe.hp > 0 && typeof clearRoundFn === 'function') {
    clearRoundFn(foe);
  }
  emitLog(log, `「希望」生效：己方本回合首次进入异常状态，消除 ${foe?.name ?? '对手'} 回合类效果`);
  return true;
}

/**
 * 希望之花被秒杀摧毁：若己方希望之花未转化前有己方精灵被秒杀击败，
 * 摧毁希望之花并令对手场上精灵所有技能 PP 归 0。
 */
export function liumengOnInstantKillDefeat(state, deadSide, killer = null, log = null) {
  if (!liumengHasHopeFlower(state, deadSide)) return false;
  const ss = state.sideState[deadSide];
  ss.liumengHopeFlowerActive = false;
  ss.liumengHopeFlowerDestroyed = true;
  const foeActive = killer ?? state.fighters?.[1 - deadSide] ?? null;
  if (foeActive && Array.isArray(foeActive.moves)) {
    for (const sl of foeActive.moves) {
      if (sl) sl.pp = 0;
    }
  }
  emitLog(log, `己方精灵被秒杀效果击败，「希望之花」被摧毁，${foeActive?.name ?? '对手'} 所有技能 PP 归 0！`);
  return true;
}

/**
 * 登场回合免疫/反弹异常时调用，取消战阶末 1/3 回血。
 */
export function liumengMarkImmunityTriggered(fighter, state = null) {
  if (!fighter?.traitState) return false;
  const ts = fighter.traitState;
  const round = state?.round ?? null;
  if (!ts.liumengEntryActive && (round == null || ts.liumengEntryRound !== round)) return false;
  ts.liumengEntryImmTriggered = true;
  return true;
}

/**
 * 重新触发琉梦登场效果（1 回合免疫并反弹全部异常 + 战阶末未免疫回 1/3 体力），供 SE 2304 调用。
 */
export function liumengRetriggerEntry(fighter, state = null, log = null, turns = 1) {
  if (!fighter || fighter.hp <= 0) return false;
  const ts = ensureTs(fighter);
  const round = state?.round ?? 0;
  const dur = Math.max(1, Math.floor(turns || 1));
  ts.liumengEntryActive = true;
  ts.liumengEntryRound = round;
  ts.liumengEntryImmTriggered = false;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects = fighter.effects.filter((e) => !(e && e.id === 1972 && e.origin === 'trait'));
  fighter.effects.push({
    id: 1972,
    kind: 'turn',
    turns: dur,
    hits: null,
    shield: null,
    bind: 'self',
    origin: 'trait',
    reflectStatus: true,
    spec: {op: 'reflectStatus'},
  });
  emitLog(log, `${fighter.name} 触发登场效果：${dur} 回合内免疫并反弹受到的异常状态`);
  return true;
}

function tickHopeFlowerForSide(state, side, log = null) {
  if (!liumengHasHopeFlower(state, side)) return false;
  const ss = state.sideState[side];
  const round = state.round ?? 0;
  if (ss.liumengHopeTickedRound === round) return false;
  ss.liumengHopeTickedRound = round;
  const crisis = liumengCrisis(state, side);
  const add = crisis * 2;
  ss.liumengHopeFlowerGrowth = Math.min(100, (ss.liumengHopeFlowerGrowth ?? 0) + add);
  emitLog(log, `「希望之花」成长 +${add}（当前 ${ss.liumengHopeFlowerGrowth}/100，危机感 ${crisis}）`);
  if (ss.liumengHopeFlowerGrowth >= 100) {
    ss.liumengHopeFlowerActive = false;
    ss.liumengHopeActive = true;
    emitLog(log, '「希望之花」成长至 100 点，转化为永久团队效果「希望」！');
  }
  return true;
}

/**
 * 队伍级希望之花回合末成长（即便琉梦下场或阵亡也持续推进，每回合幂等）。
 */
export function liumengTickHopeFlowerTeam(state, log = null) {
  if (!state || !isPvp(null, state)) return false;
  let any = false;
  for (let side = 0; side < 2; side += 1) {
    if (tickHopeFlowerForSide(state, side, log)) any = true;
  }
  return any;
}

export function liumengBattleStart(...args) {
  const {self, foe, ctx} = parsePrimArgs(args);
  if (!self || !isPvp(ctx) || isApprox(ctx)) return false;
  const mySide = findSide(ctx.state, self);
  if (mySide < 0 || !ctx.state) return false;
  const ss = ensureSideState(ctx.state, mySide);
  if (ss.liumengBattleStartInit) return false;
  ss.liumengBattleStartInit = true;
  ss.liumengHopeFlowerActive = true;
  ss.liumengHopeFlowerGrowth = ss.liumengHopeFlowerGrowth ?? 0;
  ss.liumengHopeFlowerDestroyed = false;
  ss.liumengHopeActive = false;

  const foeTeam = Array.isArray(ctx.state.teams?.[1 - mySide])
    ? ctx.state.teams[1 - mySide]
    : (foe ? [foe] : []);
  const soulDefs = ctx?.data?.soulCatalog?.definitions ?? ctx.state?.data?.soulCatalog?.definitions ?? null;
  const soulDescById = new Map();
  if (Array.isArray(soulDefs)) {
    for (const def of soulDefs) {
      if (def?.id && def.description) soulDescById.set(def.id, def.description);
    }
  }
  let shunshaCount = 0;
  for (const m of foeTeam) {
    if (!m) continue;
    const ch = m.characteristic ?? m.equipment?.characteristic ?? '';
    if (ch === 'shunsha' || String(ch).includes('瞬杀') || String(ch).includes('秒杀')) {
      shunshaCount += 1;
    }
    // 魂印基础文本含“秒杀”（排除琉梦自身 effectIcon:1972“除此特性外”）
    const soulId = m.soul?.id ?? null;
    if (soulId && soulId !== 'effectIcon:1972' && m.soul?.mode !== 'off') {
      const soulText = String(m.soul?.text ?? m.soul?.description ?? soulDescById.get(soulId) ?? '');
      if (soulText.includes('秒杀')) shunshaCount += 1;
    }
  }
  const baseCrisis = Math.max(1, ss.liumengCrisis ?? 1);
  ss.liumengCrisis = baseCrisis + shunshaCount;
  emitLog(
    ctx.log,
    `${self.name} 种下「希望之花」（对方瞬杀特性 ${shunshaCount} 个，己方初始危机感 ${ss.liumengCrisis}）`,
  );
  return true;
}

export function liumengOnEntry(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx) || isApprox(ctx)) return false;
  return liumengRetriggerEntry(self, ctx.state, ctx.log, 1);
}

export function liumengTurnStart(...args) {
  const {self, foe, ctx} = parsePrimArgs(args);
  if (!self || !foe || self.hp <= 0 || !isPvp(ctx)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const data = ctx.data ?? ctx.state?.data ?? null;
  const foeCountersSelf = ctx.foeCounters === true
    || calcTypeEffectiveness(foe.type, self.type, data, ctx) > 1;
  const selfCountersFoe = ctx.countersFoe === true
    || calcTypeEffectiveness(self.type, foe.type, data, ctx) > 1;
  let changed = false;

  // 互克双生效！
  if (foeCountersSelf) {
    ts.liumengFoeCounterRound = round;
    emitLog(ctx.log, `${self.name} 面对天敌 ${foe.name}：当回合受到的攻击伤害减少 50%`);
    changed = true;
  }
  if (selfCountersFoe) {
    ts.liumengSelfCounterRound = round;
    if (!isApprox(ctx) && Array.isArray(self.moves)) {
      for (const sl of self.moves) {
        if (!sl) continue;
        const cap = sl.maxPp ?? sl.MaxPP ?? 0;
        if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
      }
    }
    emitLog(ctx.log, `${self.name} 克制 ${foe.name}：全技能恢复 1 点 PP 且当回合先制 +1`);
    changed = true;
  }
  return changed;
}

export function liumengPriority(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  if (self.traitState?.liumengSelfCounterRound === getRound(ctx)) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
    return true;
  }
  return false;
}

export function liumengModifyIncoming(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx)) return false;
  if (self.traitState?.liumengFoeCounterRound === getRound(ctx)) {
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
    return true;
  }
  return false;
}

export function liumengBattlePhaseEnd(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || self.hp <= 0 || !isPvp(ctx) || isApprox(ctx)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  // 登场回合战阶末若未免疫过异常 -> 恢复最大体力 1/3
  if (ts.liumengEntryActive || ts.liumengEntryRound === round) {
    const immTriggered = Boolean(ts.liumengEntryImmTriggered);
    ts.liumengEntryActive = false;
    ts.liumengEntryRound = -1;
    if (!immTriggered) {
      const gained = healSafe(ctx, self, Math.floor((self.maxHp ?? 0) / 3));
      if (gained > 0) {
        emitLog(ctx.log, `${self.name} 登场回合未免疫异常，恢复 ${gained} 点体力`);
        return true;
      }
    }
  }
  return false;
}

export function liumengTurnEnd(...args) {
  const {self, ctx} = parsePrimArgs(args);
  if (!self || !isPvp(ctx) || isApprox(ctx)) return false;
  let changed = false;
  // 己方存在希望之花 -> 成长 + crisis * 2，达 100 转化为希望（每回合幂等）
  const mySide = findSide(ctx.state, self);
  if (mySide >= 0 && tickHopeFlowerForSide(ctx.state, mySide, ctx.log)) {
    changed = true;
  }
  return changed;
}

// =========================================================================
// 5. 原语注册表 & 安装器
// =========================================================================

const wrap = (fn) => (_node, ctx) => fn(ctx);

export const META_B12B_PRIMITIVES = {
  // #4586 空元行者
  kongyuanTurnStart: wrap(kongyuanTurnStart),
  kongyuanPriority: wrap(kongyuanPriority),
  kongyuanModifyOutgoing: wrap(kongyuanModifyOutgoing),
  kongyuanModifyIncoming: wrap(kongyuanModifyIncoming),
  kongyuanAfterSkill: wrap(kongyuanAfterSkill),
  kongyuanTurnEnd: wrap(kongyuanTurnEnd),
  // #3407 格劳恩斯（觉醒）
  gelaonsiTurnStart: wrap(gelaonsiTurnStart),
  gelaonsiPriority: wrap(gelaonsiPriority),
  gelaonsiAfterSkill: wrap(gelaonsiAfterSkill),
  gelaonsiBattlePhaseEnd: wrap(gelaonsiBattlePhaseEnd),
  gelaonsiTurnEnd: wrap(gelaonsiTurnEnd),
  gelaonsiOnSwitchOut: wrap(gelaonsiOnSwitchOut),
  // #4761 琉梦
  liumengBattleStart: wrap(liumengBattleStart),
  liumengOnEntry: wrap(liumengOnEntry),
  liumengTurnStart: wrap(liumengTurnStart),
  liumengPriority: wrap(liumengPriority),
  liumengModifyIncoming: wrap(liumengModifyIncoming),
  liumengBattlePhaseEnd: wrap(liumengBattlePhaseEnd),
  liumengTurnEnd: wrap(liumengTurnEnd),
};

export function installMetaB12BPrimitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  Object.assign(PRIMITIVES, META_B12B_PRIMITIVES);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b12b:gelaonsiInherited',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && gelaonsiImmuneStatus(fighter, id, battle), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b12b:kongyuan',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && kongyuanBlocksStatus(fighter, battle), { priority: 120 });
registerRule(RULE_CHANNELS.PINK_INCOMING_SCALE, 'b12b:liumengHope',
  ({ fSide, state, benchBypass }) => (!benchBypass && fSide >= 0 && liumengHasHope(state, fSide) ? 0.75 : 1), { priority: 30 });
registerRule(RULE_CHANNELS.LETHAL_SURVIVE, 'b12b:kongyuanLethal',
  ({ fighter, state, log }) => kongyuanOnLethal(fighter, state, log), { priority: 30 });
registerRule(RULE_CHANNELS.IMMUNE_INSTANT_KILL, 'b12b:liumengHope',
  ({ state, target, tgtSide, log }) => {
    if ((state?.boss ?? 0) !== 0 || tgtSide < 0 || !liumengHasHope(state, tgtSide)) return false;
    log?.(`${target.name} 受己方「希望」保护，免疫秒杀！`);
    return true;
  }, { priority: 20 });
registerRule(RULE_CHANNELS.PRIORITY_DELTA, 'b12b:gelaonsiFoeStatus',
  ({ fighter, move }) => gelaonsiFoeStatusPriorityDelta(fighter, move), { priority: 20 });
registerRule(RULE_CHANNELS.STATUS_REWRITE, 'b12b:gelaonsiStatusRewrite',
  (rw) => gelaonsiRewriteIncomingStatus(rw), { priority: 20 });
registerRule(RULE_CHANNELS.ON_INSTANT_KILL_DEFEAT, 'b12b:liumengInstantKillDefeat',
  ({ state, tgtSide, attacker, log }) => liumengOnInstantKillDefeat(state, tgtSide, attacker, log), { priority: 20 });
registerRule(RULE_CHANNELS.STAGE_VIEW, 'b12b:kongyuanSlot1StageView', (view) => {
  const { viewer, move, state } = view;
  if (!viewer || viewer.hp <= 0 || (state?.boss ?? 0) !== 0) return false;
  if (!move || move.item || move.switch != null) return false;
  if (!isKongyuanFighter(viewer)) return false;
  if (kongyuanSlotIndex(viewer, move) === 0) {
    view.ignoreFoeUp = true;
    view.ignoreSelfDown = true;
    return true;
  }
  return false;
}, { priority: 60 });
registerRule(RULE_CHANNELS.ON_KO_TEAM_EFFECT, 'b12b:gelaonsi2481AnyKo', ({ phase, state, fighter, koSide, log }) => {
  if (phase !== 'postDeath' || !state || !fighter || fighter.hp > 0 || (koSide !== 0 && koSide !== 1)) return false;
  if (!isPvp(null, state)) return false;
  const killer = state.fighters?.[1 - koSide] ?? null;
  if (!killer || killer.hp <= 0 || !killer.traitState?.gl2481Pending) return false;
  killer.traitState.gl2481Pending = false;
  const groups = gelaonsiGroups(killer);
  if (groups > 0) {
    const ss = ensureSideState(state, koSide);
    if (ss) {
      ss.gl2481EntryGroups = groups;
      emitLog(log, `${killer.name} 击败对手，记录 ${groups} 组印记将于对方下只精灵出场时结算`);
    }
  }
  return true;
}, { priority: 50 });

// 4586 S1-4 (卌): 对手攻击未命中/无效时也消耗 1 次「卌」减伤计数
registerRule(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, 'b12b:kongyuanXiMissConsume', ({ phase, state, defender, move, log }) => {
  if (phase !== 'failed' || !state || !defender || defender.hp <= 0) return false;
  if (!isPvp(null, state) || !move || ![1, 2].includes(Number(move.Category))) return false;
  const ts = defender.traitState;
  if (!ts || !((ts.kongyuanXiReduceHits ?? 0) > 0)) return false;
  const round = state.round ?? 0;
  if (ts.kongyuanXiConsumedRound === round) return false;
  ts.kongyuanXiReduceHits -= 1;
  ts.kongyuanXiConsumedRound = round;
  emitLog(log, `${defender.name} 的「卌」减伤因对手使用攻击技能（未命中/无效）消耗 1 次`);
  return true;
}, { priority: 50 });
