/**
 * #4125 洪荒·列奥尼达 (effectIcon:2051) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2051`，`boss无效`）：
 *   - S1-1 同类型技：与上次同类型则先制 +1 且通用增伤 +50%。
 *   - S1-2 异类型技（II 类吃月亮，Gap Audit L349 `SYS-02` 修复）：回最大体力 1/3 并按实际回复量 `gained`
 *     造成等量百分比伤害。
 *   - S1-3 无同/异记录获 1 层「旧日之晷」（上限 5，下场保留，严禁放入 `stay`）；有记录则随机附 1 种非限制类异常，
 *     未触发则吸取对手 1/3 最大体力（按实际伤害 `dealt` 回血，`SYS-02` 修复）。
 *   - S2-1 回合初有异常获 1/3 最大体力护盾并附 1 层「宙变之殢」（上限 5，下场清空），
 *     无异常则战阶末恢复双方护盾值体力；本次在场未获旧日之晷则战阶末令敌衰弱 1 回合，未触发附 3 层宙变之殢。
 *   - S3-1 旧日之晷：每层每次在场无效对手 PP=1 或与其同类型技能 1 次（`NEGATE_INCOMING_SKILL`）；
 *     ≥1 层且已损 PP ≥ `12 - 双方消逝数` 时回合初回满血/PP 且额外 +1 次无效。
 *   - S3-2 宙变之殢（Gap Audit L349 修复）：锁异常回合数；非真伤减半改按目标实际进场回合数
 *     （`attacker.turnsOnField <= k`）判定，避免站场多回合后首次挂宙变多算减半回合。
 * - 专属 SideEffects（7 项；共享 `1327` 留存 `meta-batch10b.mjs`）：
 *   - 1622 (初始之源, Gap Audit L349 `SYS-07` 修复): 修复持续回合数（移除后手 +1）；封属经 `NEGATE_INCOMING_SKILL`，
 *          回合末未触发减伤补偿经 `specOps.leoChanceBlockStatusOrGuard`（`SPEC_OP_PHASES.TURN_END`）。
 *   - 2396 (王·天衍星霜, Gap Audit L349 `SYS-04` 修复): 每次使用额外提升 30%（最高 120%），传 `{ extra: true }` 进乘算区。
 *   - 2397 (王·天衍星霜): 击败对手将宙变之殢转移并转化为星附属异常（`29/33/37`）。
 *   - 2398 (末法迪知): 全属性+1，自身异常回上只在场队友 1/3 体，无异常附 1 层宙变之殢。
 *   - 2399 (王·宿世归泯): 任一方封属时刷新敌衰弱回合数为 `1 + 旧日之晷`，无异常附 1 层宙变之殢。
 *   - 2400 (王·宿世归泯): 未击败对手消除当回合技能类型记录。
 *   - 2401 (王·宿世归泯): 双方每消逝 1 只，攻伤 +30%、吸取敌 10% 最大体力。
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
} from '../effects/ops.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';
import { countStatusSkillBlocks } from '../effects/meta-batch7a.mjs';
import {
  STATUS_DEFS,
  addWeaknessLayer,
  applyStatus,
  applyStatusResult,
  ensureStatuses,
} from '../statuses.mjs';

export const LEONIDA_4125_ID = 4125;

// Non-restricted abnormal status engine IDs (excludes restricted 17 瘫痪 / 27 魇昧 / 28 臣服 / 30 空定 and tab 3)
export const NON_RESTRICTED_STATUS_IDS = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 19, 20,
]);

const STAR_SUB_STATUS_IDS = Object.freeze([29, 33, 37]); // 星赐 / 星哲 / 星赎
const APPLIED_2399 = new WeakSet();

function slotCategory(slot, data) {
  if (!slot) return null;
  if (slot._cat != null) return Number(slot._cat);
  if (slot.Category != null) return Number(slot.Category);
  if (slot.move?.Category != null) return Number(slot.move.Category);
  if (slot.id != null && data?.moves) {
    const m = Array.isArray(data.moves)
      ? data.moves.find(x => x && Number(x.ID) === Number(slot.id))
      : data.moves[slot.id];
    if (m?.Category != null) return Number(m.Category);
  }
  return null;
}

function addPriorityDelta(ctx, delta) {
  if (!delta) return false;
  ctx.priorityAdd = (ctx.priorityAdd ?? 0) + delta;
  if (typeof ctx.priority === 'number') ctx.priority += delta;
  return true;
}

function grantShield(ctx, fighter, amount) {
  const n = Math.max(0, Math.floor(amount));
  if (!fighter || n <= 0) return 0;
  if (typeof ctx?.addShield === 'function') {
    ctx.addShield(fighter, n);
    return n;
  }
  fighter.shield = (fighter.shield ?? 0) + n;
  ctx?.log?.(`${fighter.name} 获得 ${n} 点护盾（当前 ${fighter.shield}）`);
  return n;
}

function inflictStatusViaSoul(ctx, source, victim, statusId, turns = null, extraOpts = {}) {
  if (!victim || victim.hp <= 0 || !STATUS_DEFS[statusId]) return false;
  const ignoreImmunity = Boolean(source?._shenhunIgnoreStatus);
  if (!ignoreImmunity && ctx?.blocksStatus?.(victim, statusId)) {
    ctx?.log?.(`${victim.name} 免疫异常，${STATUS_DEFS[statusId].name}未生效`);
    return false;
  }
  const rng = ctx?.random ?? Math.random;
  if (statusId === 11 && turns == null) {
    return addWeaknessLayer(victim, ctx?.log ?? (() => {}), source, false, rng, { ignoreImmunity });
  }
  return applyStatusResult(victim, statusId, turns, ctx?.log, source, rng, { ignoreImmunity, ...extraOpts }).succeeded;
}

function countTotalDeaths(state) {
  if (!state) return 0;
  if (Array.isArray(state.teams)) {
    let deaths = 0;
    for (let s = 0; s < 2; s++) {
      for (const m of state.teams[s] || []) {
        if (m && m.hp <= 0) deaths += 1;
      }
    }
    return deaths;
  }
  return (state.fighters || []).filter(f => f && f.hp <= 0).length;
}

function resolveSelfSide(c) {
  if (c.side === 0 || c.side === 1) return c.side;
  const idx = c.state?.fighters?.indexOf(c.self) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s++) {
      if (c.state.teams[s]?.includes(c.self)) return s;
    }
  }
  return -1;
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function isInAbnormalStatus(f, state) {
  if (!((f?.statuses?.length ?? 0) > 0)) return false;
  // Respect 4004 荣光之裁 without importing sibling spirit module directly
  return !((f?.traitState?.glRongguang || 0) > 0 && state?.boss !== 1);
}

function hasStatusSkillBlock(fighter) {
  if (!fighter) return false;
  if (countStatusSkillBlocks(fighter) > 0) return true;
  if ((fighter.traitState?.['counter:chiyong']?.n ?? 0) > 0) return true;
  return (fighter.effects || []).some(
    e => isActiveEffect(e) && e.spec?.op === 'leoChanceBlockStatusOrGuard',
  );
}

function pickDistinct(items, count, random = Math.random) {
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(random() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamage(c, target, amt, 'percent');
  const gained = removed > 0 && c.heal ? c.heal(c.self, removed) : 0;
  c.log?.(`${c.self.name} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function buffAllStats(h, c, delta, fighter = c.self) {
  if (h?.buffAll) return h.buffAll(c, delta, fighter);
  if (!fighter || !Number.isInteger(delta) || delta === 0) return false;
  if (delta < 0 && ((c.canStage && !c.canStage(fighter, delta)) || c.blocksStatDown?.(fighter))) {
    c.log?.(`${fighter.name} 免疫能力下降，全属性变化未生效`);
    return false;
  }
  if (delta > 0 && c.canStage && !c.canStage(fighter, delta)) {
    c.log?.(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
    return false;
  }
  let changed = false;
  for (const k of STAT_KEYS) {
    const before = fighter.stages?.[k] ?? 0;
    if (addStage(fighter, k, delta) !== before) changed = true;
  }
  c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
  return changed;
}

function grant1622Guard(holder, spec, ctx) {
  const hits = spec.guardHits ?? 1;
  const pct = spec.guardPct ?? 50;
  if (!holder || !(hits > 0) || !(pct > 0)) return false;
  if (!Array.isArray(holder.effects)) holder.effects = [];
  holder.effects.push({
    id: 162201,
    kind: 'turn',
    turns: null,
    hits,
    shield: null,
    bind: 'self',
    countBased: true,
    spec: { op: 'incoming', kind: 'attack', pct, left: hits },
  });
  ctx?.log?.(`${holder.name} 初始之源未触发封属，获得下 ${hits} 次受到的攻击伤害减少 ${pct}%`);
  return true;
}

function hasLeonidaSoulRule(defender) {
  if (!defender) return false;
  return hasTraitOp(defender, 'leonidaTurnStart')
    || hasTraitOp(defender, `spirit:${LEONIDA_4125_ID}:turnStart`)
    || (defender.monsterId === LEONIDA_4125_ID && defender.soul?.id === 'effectIcon:2051' && (defender.traits?.length ?? 0) > 0);
}

// ==================== #4125 洪荒·列奥尼达 Helpers ====================

export function leonidaSundialLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.leoSundial || 0));
}

export function leonidaZhoubianLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.leoZhoubian || 0));
}

export function leonidaAddZhoubian(target, n, state, log) {
  if (!target || !(n > 0)) return leonidaZhoubianLayers(target);
  const ts = ensureTraitState(target);
  const before = ts.leoZhoubian || 0;
  const next = Math.min(5, before + n);
  ts.leoZhoubian = next;
  if (next > 0 && ts.leoZhoubianEntryRound == null) {
    ts.leoZhoubianEntryRound = state?.round ?? 0;
  }
  if (next > before) {
    log?.(`${target.name} 被附加 ${next - before} 层「宙变之殢」（当前 ${next}/5）`);
  }
  return next;
}

export function leonidaClearZhoubianOnLeave(fighter) {
  if (!fighter?.traitState) return;
  delete fighter.traitState.leoZhoubian;
  delete fighter.traitState.leoZhoubianEntryRound;
}

export function leonidaShouldLockStatusTurns(fighter) {
  return (fighter?.traitState?.leoZhoubian || 0) >= 1;
}

/**
 * S3-2 (Gap Audit L349 修复): 按目标实际进场回合数（`turnsOnField <= k`）判定非真伤减半，
 * 避免目标站场多回合后首次被附加宙变之殢时多算减半回合。
 * 若单测未初始化 `turnsOnField`，回退至 `round - leoZhoubianEntryRound < k`。
 */
export function leonidaNonTrueDmgScale(attacker, state) {
  const k = attacker?.traitState?.leoZhoubian || 0;
  if (k <= 0) return 1;
  if (attacker.turnsOnField != null) {
    return attacker.turnsOnField <= k ? 0.5 : 1;
  }
  const round = state?.round ?? 0;
  const entryRound = attacker.traitState?.leoZhoubianEntryRound ?? round;
  return (round - entryRound) < k ? 0.5 : 1;
}

export function leonidaTrySundialNullify(actor, move, defender, state, log) {
  if (!actor || !move || !defender || defender.hp <= 0) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (!hasLeonidaSoulRule(defender)) return false;

  const ts = ensureTraitState(defender);
  const totalCap = Math.min(10, (ts.leoSundial || 0) + (ts.leoSundialBonusNulls || 0));
  const used = ts.leoSundialNullUsed || 0;
  if (totalCap - used <= 0) return false;

  const data = state?.data;
  const moveCat = move.Category != null ? Number(move.Category) : null;
  const slots = Array.isArray(actor.moves) ? actor.moves : [];
  const onePpSlots = slots.filter(sl => sl && sl.pp === 1);
  if (!onePpSlots.length && move.pp !== 1 && move.ppBefore !== 1) return false;

  const currentSlot = slots.find(sl => sl && (sl.id === move.ID || sl.ID === move.ID));
  const isSelfOnePp = move.pp === 1 || move.ppBefore === 1 || currentSlot?.pp === 1;
  const matchesOnePpCat = moveCat != null
    && onePpSlots.some(sl => slotCategory(sl, data) === moveCat);

  if (!isSelfOnePp && !matchesOnePpCat) return false;

  ts.leoSundialNullUsed = used + 1;
  log?.(`${defender.name} 触发「旧日之晷」，无效 ${actor.name} 的「${move.Name ?? move.ID}」（本次在场已无效 ${ts.leoSundialNullUsed}/${totalCap} 次）`);
  return true;
}

export function run1622SpecOp(spec, ctx) {
  if (!spec || !ctx) return { handled: false };
  const holder = ctx.self;
  const opponent = ctx.target ?? ctx.foe;
  const round = ctx.state?.round ?? ctx.round ?? 0;
  const phase = ctx.phase ?? (Number(ctx.move?.Category) === 4 ? 'foeStatus' : 'turnEnd');
  if (phase === 'foeStatus') {
    if (Number(ctx.move?.Category) !== 4) return { handled: true, blocked: false, guarded: false };
    const chance = spec.chance ?? 50;
    const rng = ctx.random ?? Math.random;
    if (chance >= 100 || rng() * 100 < chance) {
      spec.triggeredRound = round;
      ctx.log?.(`${holder?.name ?? '防御方'} 触发「初始之源」，令 ${opponent?.name ?? '对手'} 的属性技能无效`);
      return { handled: true, blocked: true, guarded: false };
    }
    if (spec.guardGrantedRound !== round) {
      spec.guardGrantedRound = round;
      grant1622Guard(holder, spec, ctx);
      return { handled: true, blocked: false, guarded: true };
    }
    return { handled: true, blocked: false, guarded: false };
  }
  if (spec.triggeredRound !== round && spec.guardGrantedRound !== round && holder?.hp > 0) {
    spec.guardGrantedRound = round;
    grant1622Guard(holder, spec, ctx);
    return { handled: true, blocked: false, guarded: true };
  }
  return { handled: true, blocked: false, guarded: false };
}

export function tryHandle1622FoeStatus(defender, attacker, move, ctx) {
  if (!defender || !move || Number(move.Category) !== 4) return false;
  const fx = (defender.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'leoChanceBlockStatusOrGuard');
  if (!fx) return false;
  const res = run1622SpecOp(fx.spec, {
    ...ctx, self: defender, target: attacker, foe: attacker, move, phase: 'foeStatus',
  });
  return Boolean(res.blocked);
}

function apply2397TransferZhoubian(c) {
  if (!isKo(c) || !c.self || c.self.hp <= 0) return false;
  const k = leonidaZhoubianLayers(c.target)
    || Math.max(0, Math.min(5, c.target?.traitState?._leoZhoubianOnKo || 0));
  if (k <= 0) return false;
  if (c.target.traitState) {
    c.target.traitState.leoZhoubian = 0;
    delete c.target.traitState.leoZhoubianEntryRound;
    delete c.target.traitState._leoZhoubianOnKo;
  }

  const rng = c.random ?? Math.random;
  const distinctCount = Math.min(STAR_SUB_STATUS_IDS.length, k);
  const picked = pickDistinct(STAR_SUB_STATUS_IDS, distinctCount, rng);
  const turnsMap = new Map(picked.map(id => [id, 3]));
  const overflow = Math.max(0, k - STAR_SUB_STATUS_IDS.length);
  for (let i = 0; i < overflow; i++) {
    const targetId = picked[Math.floor(rng() * picked.length)];
    turnsMap.set(targetId, (turnsMap.get(targetId) ?? 3) + 3);
  }

  ensureStatuses(c.self);
  for (const [sid, addTurns] of turnsMap.entries()) {
    const existing = c.self.statuses.find(s => s.id === sid);
    if (existing) {
      existing.turns = (existing.turns ?? 0) + addTurns;
      c.log?.(`${c.self.name} 延长星附属异常（ID ${sid}）至 ${existing.turns} 回合`);
    } else if (STATUS_DEFS[sid]) {
      applyStatus(c.self, sid, addTurns, c.log ?? (() => {}), c.self, false, rng, {
        convert: true,
        ignoreImmunity: true,
      });
    } else {
      c.self.statuses.push({ id: sid, turns: addTurns });
      c.log?.(`${c.self.name} 转化获得星附属异常（ID ${sid}，剩余 ${addTurns} 回合）`);
    }
  }
  c.log?.(`${c.self.name} 击败对手，将 ${k} 层「宙变之殢」转化为星附属异常状态`);
  return true;
}

// ==================== 单文件插件注册 ====================

export const leonida4125 = defineSpirit({
  id: LEONIDA_4125_ID,
  slug: 'leonida',
  name: '洪荒·列奥尼达',
  soulId: 'effectIcon:2051',
  coreMoveIds: [38249, 38248, 38247, 29253, 27344],
  compilerPriority: 200,
  soulTextIncludes: ['旧日之晷', '宙变之殢'],
  families: ['meta-leonida-4125'],
  assumptions: [
    '洪荒·列奥尼达进阶（2051）：与上次同类型技能先+1增伤50%，不同则用后回1/3体并附实际恢复量等量粉伤；用无上述效果技获1层旧日之晷（下场保留），有则随机附1种非限制类异常、未触发吸1/3最大体力（按实际伤害回血）；回合初场上有异常获1/3体护盾并附1层宙变之殢（按目标实际进场回合前k回合非真伤减半），否则战阶末回双方护盾值体力且未获过旧日之晷则令敌衰弱1回合、未触发附3层宙变之殢',
  ],

  // 严禁把 leoSundial（下场保留）放进 stay！仅宙变之殢随目标离场清空。
  state: {
    stay: ['leoZhoubian', 'leoZhoubianEntryRound'],
  },

  rules: {
    // 首发印记分发（供 4004 SE#2553 精灵王团队技能经 GRANT_PRIMARY_MARK 通道调用，零硬编码）
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== LEONIDA_4125_ID) return false;
        const ts = ensureTraitState(fighter);
        const before = ts.leoSundial || 0;
        ts.leoSundial = Math.min(5, before + 1);
        if (ts.leoSundial > before) {
          log?.(`${fighter.name} 获得 1 层「旧日之晷」（当前 ${ts.leoSundial}/5）`);
          return true;
        }
        return false;
      },
    },

    // S3-2: 宙变之殢在场前 k 回合粉伤/固伤减半（通过 PINK_OUTGOING_SCALE 取代 engine.mjs 硬编码）
    [RULE_CHANNELS.PINK_OUTGOING_SCALE]: {
      priority: 50,
      fn: ({ source, state, meta }) => {
        if (!source || meta?._zhoubianApplied) return 1;
        return leonidaNonTrueDmgScale(source, state);
      },
    },

    // S3-2 (Gap Audit L349): 宙变之殢非真伤减半（按实际进场 turnsOnField <= k 判定）
    [RULE_CHANNELS.SELF_ATTACK_PENALTY_MUL]: {
      priority: 30,
      fn: ({ attacker, state }) => {
        const scale = leonidaNonTrueDmgScale(attacker, state);
        return scale !== 1 ? scale : null;
      },
    },

    // S3-1 旧日之晷 + SE#1622 初始之源概率封属
    [RULE_CHANNELS.NEGATE_INCOMING_SKILL]: {
      priority: 30,
      fn: ({ actor, opponent, move, slot, ppBefore, state, log, foeCtx }) => {
        if (leonidaTrySundialNullify(actor, { ...move, pp: slot?.pp, ppBefore }, opponent, state, log)) {
          return true;
        }
        if (Number(move?.Category) === 4) {
          const ctx = typeof foeCtx === 'function' ? foeCtx(true) : foeCtx;
          if (tryHandle1622FoeStatus(opponent, actor, move, ctx)) return true;
        }
        return false;
      },
    },
  },

  // SE#1622 回合结束未触发封属减伤补偿（由 turn-phases.mjs runRegisteredSpecOpsForPhase 驱动）
  specOps: {
    leoChanceBlockStatusOrGuard: {
      phases: [SPEC_OP_PHASES.TURN_END],
      run(spec, ctx) {
        return run1622SpecOp(spec, { ...ctx, phase: ctx.phase ?? 'turnEnd' });
      },
    },
  },

  timings: {
    onEntry(ctx) {
      const self = getSelf(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      ts.leoLastMoveCat = null;
      ts.leoGainedSundialThisEntry = false;
      ts.leoSundialNullUsed = 0;
      ts.leoSundialBonusNulls = 0;
      delete ts.leoPrevMoveCatBefore2400;
      delete ts.leoClearRecordRound;
      return true;
    },

    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let fired = false;

      // 1. 旧日之晷回满血回满PP（0 层不触发）
      if ((ts.leoSundial || 0) >= 1) {
        let lostPp = 0;
        for (const sl of self.moves || []) {
          if (sl && sl.maxPp != null) {
            lostPp += Math.max(0, sl.maxPp - (sl.pp ?? 0));
          }
        }
        const totalDeaths = countTotalDeaths(ctx.state);
        const threshold = Math.max(1, 12 - totalDeaths);
        if (lostPp >= threshold) {
          const maxHp = self.effectiveMaxHp ?? self.maxHp;
          const missing = Math.max(0, maxHp - self.hp);
          if (missing > 0) {
            if (ctx.heal) ctx.heal(self, missing);
            else self.hp = maxHp;
          }
          for (const sl of self.moves || []) {
            if (sl && sl.maxPp != null) sl.pp = sl.maxPp;
          }
          ts.leoSundialBonusNulls = (ts.leoSundialBonusNulls || 0) + 1;
          ctx.log?.(`${self.name} 触发「旧日之晷」（已损 PP ${lostPp} ≥ ${threshold}）：恢复全部体力与 PP，可无效次数 +1`);
          fired = true;
        }
      }

      // 2. 回合初异常分支
      const anyStatus = ((self.statuses?.length ?? 0) > 0) || ((foe?.statuses?.length ?? 0) > 0);
      if (anyStatus) {
        grantShield(ctx, self, Math.floor(self.maxHp / 3));
        if (foe && foe.hp > 0) {
          leonidaAddZhoubian(foe, 1, ctx.state, ctx.log);
        }
        fired = true;
      } else {
        ts.leoNoStatusHealRound = round;
        ctx.log?.(`${self.name} 回合初场上无异常状态，战阶结束双方将恢复当前护盾值体力`);
        fired = true;
      }

      return fired;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      if (!self || !ctx.move || !isPvpBattle(ctx)) return false;
      const ts = self.traitState;
      if (ts?.leoLastMoveCat == null) return false;
      if (Number(ctx.move.Category) !== ts.leoLastMoveCat) return false;
      ts.leoSameCatRound = getRound(ctx);
      return addPriorityDelta(ctx, 1);
    },

    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      if (!self || !ctx.move || !isPvpBattle(ctx)) return false;
      const ts = self.traitState;
      if (ts?.leoLastMoveCat == null) return false;
      if (Number(ctx.move.Category) !== ts.leoLastMoveCat) return false;
      return applyOutgoingAmp(ctx, 50);
    },

    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      const clearedBy2400 = ts.leoClearRecordRound === round;
      const prev = clearedBy2400 && Object.prototype.hasOwnProperty.call(ts, 'leoPrevMoveCatBefore2400')
        ? ts.leoPrevMoveCatBefore2400
        : ts.leoLastMoveCat;
      delete ts.leoPrevMoveCatBefore2400;

      const cur = ctx.move?.Category != null ? Number(ctx.move.Category) : null;
      const dmgCtx = ctx.self === self ? ctx : { ...ctx, self };

      if (prev == null) {
        ts.leoSundial = Math.min(5, (ts.leoSundial || 0) + 1);
        ts.leoGainedSundialThisEntry = true;
        ctx.log?.(`${self.name} 使用无同/不同记录技能，获得 1 层「旧日之晷」（当前 ${ts.leoSundial}/5）`);
      } else {
        // S1-2 (Gap Audit L349, SYS-02): II 类吃月亮按实际回复量 gained 结算粉伤
        if (cur !== prev) {
          const amt = Math.floor(self.maxHp / 3);
          const gained = ctx.heal ? ctx.heal(self, amt) : 0;
          let dealt = 0;
          if (foe && foe.hp > 0 && gained > 0) {
            dealt = applyChanneledDamage(dmgCtx, foe, gained, 'percent');
          }
          ctx.log?.(`${self.name} 使用不同类型技能，恢复 ${gained} 点体力并对 ${foe?.name ?? '对手'} 造成 ${dealt} 点百分比伤害`);
        }

        // S1-3 (Gap Audit L349, SYS-02): 未触发随机异常吸取 1/3 最大体力，按实际伤害 dealt 回血
        if (foe && foe.hp > 0) {
          const rng = ctx.random ?? Math.random;
          const pickIdx = Math.floor(rng() * NON_RESTRICTED_STATUS_IDS.length);
          const pickedId = NON_RESTRICTED_STATUS_IDS[pickIdx];
          const ok = inflictStatusViaSoul(ctx, self, foe, pickedId, null);
          if (!ok && foe.hp > 0) {
            const drainAmt = Math.floor(foe.maxHp / 3);
            if (drainAmt > 0) {
              const dealt = applyChanneledDamage(dmgCtx, foe, drainAmt, 'percent');
              const gained = dealt > 0 && ctx.heal ? ctx.heal(self, dealt) : 0;
              ctx.log?.(`${self.name} 随机异常未触发，吸取 ${foe.name} 1/3 最大体力（造成 ${dealt} 点百分比伤害，恢复 ${gained} 点体力）`);
            }
          }
        }
      }

      if (clearedBy2400) {
        ts.leoLastMoveCat = null;
      } else if (cur != null) {
        ts.leoLastMoveCat = cur;
      }
      return true;
    },

    battlePhaseEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let fired = false;

      if (ts.leoNoStatusHealRound === round) {
        for (const f of [self, foe]) {
          if (f && f.hp > 0 && (f.shield || 0) > 0) {
            const amt = Math.floor(f.shield);
            const gained = ctx.heal ? ctx.heal(f, amt) : 0;
            ctx.log?.(`${f.name} 战阶结束恢复当前护盾值体力（${gained} 点）`);
            fired = true;
          }
        }
      }

      if (!ts.leoGainedSundialThisEntry && self.hp > 0 && foe && foe.hp > 0) {
        const ok = inflictStatusViaSoul(ctx, self, foe, 11, 1, { skipTickRound: round });
        if (!ok) {
          leonidaAddZhoubian(foe, 3, ctx.state, ctx.log);
        }
        fired = true;
      }

      return fired;
    },
  },

  // 仅注册 7 项 4125 专属 SideEffects（共享 1327 留存 meta-batch10b.mjs）
  sideEffects: {
    // 1622 (初始之源, Gap Audit L349 `SYS-07`): {0}回合内每回合{1}%对手属性技能无效，未触发则下{2}次受攻减伤{3}%（无后手+1）
    1622: (h) => ({
      shape: 'tcnp',
      label: '概率封属或减伤',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 1622, a[0], {
          spec: { op: 'leoChanceBlockStatusOrGuard', chance: a[1], guardHits: a[2], guardPct: a[3] },
        });
        c.log?.(`${c.self.name} ${a[0]} 回合内每回合 ${a[1]}% 令对手属性技能无效，未触发则下 ${a[2]} 次受攻减伤 ${a[3]}%`);
        return true;
      },
    }),

    // 2396 (王·天衍星霜, Gap Audit L349 `SYS-04`): 每次使用后攻伤额外提升 30%（乘算），最高 120%
    2396: {
      shape: '',
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const ts = ensureTraitState(c.self);
        if (c.hook === 'outgoing') {
          const stacks = Math.max(0, Math.min(4, ts.leo2396Stacks || 0));
          if (stacks <= 0) return false;
          return applyOutgoingAmp(c, 30 * stacks, { extra: true });
        }
        const next = Math.min(4, (ts.leo2396Stacks || 0) + 1);
        ts.leo2396Stacks = next;
        c.log?.(`${c.self.name} 累积「王·天衍星霜」层数（${next}/4，下次攻伤额外 +${30 * next}%）`);
        return true;
      },
    },

    // 2397 (王·天衍星霜): 击败对手时，将对手的宙变之殢转移给自身并转化为等量的星附属异常状态
    2397: (h) => ({
      shape: '',
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack' && c.target && c.target.hp > 0 && h?.scheduleUnbeaten) {
          return h.scheduleUnbeaten(c, 2397, a, 'ko');
        }
        return apply2397TransferZhoubian(c);
      },
    }),

    // 2398 (末法迪知): 全属性+{0}，自身处于异常状态时恢复己方上只在场精灵自身最大体力的1/{1}，否则附加1层宙变之殢
    2398: (h) => ({
      shape: 'nf',
      hooks: ['afterAttack'],
      apply(c, a) {
        buffAllStats(h, c, a[0], c.self);
        if (isInAbnormalStatus(c.self, c.state)) {
          const mySide = resolveSelfSide(c);
          const lastSlot = mySide >= 0 ? c.state?.sideState?.[mySide]?.lastOutSlot : null;
          const prevAlly = (lastSlot != null && Array.isArray(c.state?.teams?.[mySide]))
            ? c.state.teams[mySide][lastSlot]
            : null;
          if (prevAlly && prevAlly !== c.self && prevAlly.hp > 0) {
            const healAmt = Math.floor(prevAlly.maxHp / a[1]);
            const before = prevAlly.hp;
            prevAlly.hp = Math.min(prevAlly.maxHp, prevAlly.hp + healAmt);
            const gained = prevAlly.hp - before;
            c.log?.(`${c.self.name} 处于异常状态，为上一只在场队友 ${prevAlly.name} 恢复 ${gained} 点体力`);
          }
        } else if (c.target && c.target.hp > 0) {
          leonidaAddZhoubian(c.target, 1, c.state, c.log);
        }
        return true;
      },
    }),

    // 2399 (王·宿世归泯): 任一方处于封属效果时，令对手衰弱回合数归1，自身每有1层旧日之晷+1；若对手无异常则附加1层宙变之殢
    2399: {
      shape: '',
      hooks: ['beforeAttack'],
      apply(c) {
        if (!c.target || c.target.hp <= 0) return false;
        if (APPLIED_2399.has(c)) return false;
        if (!hasStatusSkillBlock(c.self) && !hasStatusSkillBlock(c.target)) return false;
        APPLIED_2399.add(c);

        let fired = false;
        const weakness = (c.target.statuses || []).find(s => s.id === 11);
        if (weakness) {
          weakness.turns = 1 + leonidaSundialLayers(c.self);
          c.log?.(`${c.self.name} 刷新 ${c.target.name} 的衰弱回合数为 ${weakness.turns} 回合`);
          fired = true;
        }
        if (!isInAbnormalStatus(c.target, c.state)) {
          leonidaAddZhoubian(c.target, 1, c.state, c.log);
          fired = true;
        }
        return fired;
      },
    },

    // 2400 (王·宿世归泯): 未击败对手时，消除自身当回合所使用技能的记录
    2400: {
      shape: '',
      hooks: ['afterAttack'],
      apply(c) {
        if (!c.target || c.target.hp <= 0) return false;
        const ts = ensureTraitState(c.self);
        const round = c.state?.round ?? c.round ?? 0;
        ts.leoPrevMoveCatBefore2400 = ts.leoLastMoveCat ?? null;
        ts.leoClearRecordRound = round;
        ts.leoLastMoveCat = null;
        c.log?.(`${c.self.name} 未击败对手，消除当回合所使用技能的类型记录`);
        return true;
      },
    },

    // 2401 (王·宿世归泯): 本场战斗双方每使1只精灵消逝，此技能造成的攻击伤害提升30%、吸取对手最大体力的10%
    2401: (h) => ({
      shape: '',
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const d = countTotalDeaths(c.state);
        if (d <= 0) return false;
        if (c.hook === 'outgoing') {
          return applyOutgoingAmp(c, 30 * d);
        }
        if (!c.target || c.target.hp <= 0) return false;
        const pct = Math.min(100, 10 * d);
        const amt = Math.floor((c.target.maxHp * pct) / 100);
        if (amt <= 0) return false;
        drainPercent(h, c, c.target, amt);
        return true;
      },
    }),
  },
});

registerSpiritPlugin(leonida4125, { replace: true });
