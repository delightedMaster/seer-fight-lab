// Meta Batch 10B soul primitives & helpers:
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {registerStayStateKeys, registerOnLeaveHandler} from './spirit-helpers.mjs';

registerStayStateKeys(['leoZhoubian', 'leoZhoubianEntryRound']);
registerOnLeaveHandler('b10b:gelaorui', f => gelaoruiClearOnLeave(f));
// #4808 讳迹·米修莉 (effectIcon:1999)
// #4125 洪荒·列奥尼达进阶 (effectIcon:2051)
// #4004 圣光格劳瑞进阶 (effectIcon:2121)
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  addWeaknessLayer,
  applyStatus,
  applyStatusResult,
  engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';

export const SPIRIT_KING_IDS = Object.freeze(
  new Set([4004, 4186, 3516, 3740, 3711, 3613, 4676, 3432, 4125]),
);

// Non-restricted abnormal status engine IDs (excludes restricted 17 瘫痪 / 27 魇昧 / 28 臣服 / 30 空定 and tab 3)
export const NON_RESTRICTED_STATUS_IDS = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 19, 20,
]);

function ensureTs(f) {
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
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function hasTraitOp(fighter, op) {
  const walk = (nodes) => {
    if (!Array.isArray(nodes)) return false;
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.op === op) return true;
      if (walk(n.then) || walk(n.else) || walk(n.actions)) return true;
    }
    return false;
  };
  return walk(fighter?.traits);
}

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

function collectFighterMoveSlots(fighter) {
  const slots = Array.isArray(fighter?.moves) ? [...fighter.moves] : [];
  if (fighter?.fifthMove) {
    const fid = fighter.fifthMove.ID ?? fighter.fifthMove.id;
    const already = fid != null && slots.some(s => (s?.id ?? s?.ID) === fid);
    if (!already) {
      slots.push({
        id: fid,
        _cat: fighter.fifthMove.Category != null ? Number(fighter.fifthMove.Category) : undefined,
        move: fighter.fifthMove,
        fifth: true,
      });
    }
  }
  return slots;
}

function addPriorityDelta(ctx, delta) {
  if (!delta) return false;
  ctx.priorityAdd = (ctx.priorityAdd ?? 0) + delta;
  if (typeof ctx.priority === 'number') ctx.priority += delta;
  return true;
}

function clearTurnEffectsOn(ctx, target) {
  if (!target) return {cleared: 0, blocked: false};
  if (typeof ctx?.clearRound === 'function') return ctx.clearRound(target);
  if (typeof ctx?.clearTurnEffects === 'function') return ctx.clearTurnEffects(target);
  return {cleared: 0, blocked: false};
}

function wasTurnClearSuccess(res) {
  if (res === true) return true;
  return Boolean(res && !res.blocked && (res.cleared ?? 0) > 0);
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
    if (statusId === 5) gelaoruiRecordParalysisEvent(ctx?.state, victim, 5, false);
    return false;
  }
  const rng = ctx?.random ?? Math.random;
  let succeeded = false;
  if (statusId === 11 && turns == null) {
    succeeded = addWeaknessLayer(victim, ctx?.log ?? (() => {}), source, false, rng, {ignoreImmunity});
  } else {
    succeeded = applyStatusResult(victim, statusId, turns, ctx?.log, source, rng, {ignoreImmunity, ...extraOpts}).succeeded;
  }
  if (statusId === 5) gelaoruiRecordParalysisEvent(ctx?.state, victim, 5, succeeded);
  return succeeded;
}

export function countTotalDeaths(state) {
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

// ==================== 1. #4808 讳迹·米修莉 (effectIcon:1999) ====================

export function mixiuliApplyCharm(target, log) {
  if (!target) return false;
  ensureTs(target).mxCharmed = true;
  log?.(`${target.name} 陷入「入魅」标记（米修莉在场时下次技能转化为摸摸）`);
  return true;
}

export function mixiuliHasCharm(fighter) {
  return Boolean(fighter?.traitState?.mxCharmed);
}

export function mixiuliTryConsumeCharmForMove(actor, opponent, log) {
  if (!actor?.traitState?.mxCharmed) return null;
  if (!opponent || opponent.monsterId !== 4808 || opponent.hp <= 0) return null;
  actor.traitState.mxCharmed = false;
  log?.(`${actor.name} 受「入魅」影响，本次技能转化为「摸摸」并解除入魅`);
  return 13749;
}

export function mixiuliHasMustHit(fighter, state) {
  const r = fighter?.traitState?.mxMustHitRound;
  return r != null && r === state?.round;
}

// ==================== 2. #4125 洪荒·列奥尼达进阶 (effectIcon:2051) ====================

export function leonidaSundialLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.leoSundial || 0));
}

export function leonidaZhoubianLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.leoZhoubian || 0));
}

export function leonidaAddZhoubian(target, n, state, log) {
  if (!target || !(n > 0)) return leonidaZhoubianLayers(target);
  const ts = ensureTs(target);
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

export function leonidaTrySundialNullify(actor, move, defender, state, log) {
  if (!actor || !move || !defender || defender.hp <= 0) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  const hasLeoRule = hasTraitOp(defender, 'leonidaTurnStart')
    || (defender.monsterId === 4125 && defender.soul?.id === 'effectIcon:2051' && (defender.traits?.length ?? 0) > 0);
  if (!hasLeoRule) return false;

  const ts = ensureTs(defender);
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

export function leonidaShouldLockStatusTurns(fighter) {
  return (fighter?.traitState?.leoZhoubian || 0) >= 1;
}

export function leonidaNonTrueDmgScale(attacker, state) {
  const k = attacker?.traitState?.leoZhoubian || 0;
  if (k <= 0) return 1;
  const round = state?.round ?? 0;
  const entryRound = attacker.traitState?.leoZhoubianEntryRound ?? round;
  return (round - entryRound) < k ? 0.5 : 1;
}

// ==================== 3. #4004 圣光格劳瑞进阶 (effectIcon:2121) ====================

export function gelaoruiAddDivineThunder(fighter, baseN = 1, log) {
  if (!fighter || !(baseN > 0)) return fighter?.traitState?.glThunder || 0;
  const ts = ensureTs(fighter);
  const before = ts.glThunder || 0;
  const gain = baseN + (ts.glThunderGainBonus || 0);
  const next = Math.min(6, before + gain);
  ts.glThunder = next;
  log?.(`${fighter.name} 获得 ${gain} 道「神圣之霆」（当前 ${next}/6${next >= 6 ? '·永固' : ''}）`);
  return next;
}

export function gelaoruiAddRongguang(target, n = 1, log) {
  if (!target || !(n > 0)) {
    return {added: 0, overflowed: false, layers: target?.traitState?.glRongguang || 0};
  }
  const ts = ensureTs(target);
  const before = ts.glRongguang || 0;
  const raw = before + n;
  const next = Math.min(3, raw);
  const added = next - before;
  const overflowed = raw > 3;
  ts.glRongguang = next;
  if (added > 0) {
    log?.(`${target.name} 被附加 ${added} 层「荣光之裁」（当前 ${next}/3${overflowed ? '，已溢出' : ''}）`);
  } else if (overflowed) {
    log?.(`${target.name} 的「荣光之裁」已达上限 3 层（溢出）`);
  }
  return {added, overflowed, layers: next};
}

export function gelaoruiRongguangLayers(fighter) {
  return Math.max(0, Math.min(3, fighter?.traitState?.glRongguang || 0));
}

export function gelaoruiTryBreakAttackImmunity(defender, log) {
  if (!defender?.traitState || !(defender.traitState.glRongguang > 0)) return false;
  defender.traitState.glRongguang -= 1;
  log?.(`${defender.name} 消耗 1 层「荣光之裁」（剩余 ${defender.traitState.glRongguang}/3），本次攻击免疫失效`);
  return true;
}

export function gelaoruiTreatsAsNoStatus(fighter) {
  return (fighter?.traitState?.glRongguang || 0) > 0;
}

export function gelaoruiClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  fighter.traitState.glOwnerEntryAtkConvert = false;
  fighter.traitState.glOwnerEntryStatusPara = false;
  fighter.traitState.glEntryNoSkillWatch = false;
  if ((fighter.traitState.glThunder || 0) < 6) {
    fighter.traitState.glThunder = 0;
    fighter.traitState.glLockFoeStatusHit = false;
    delete fighter.traitState.glLockFoeStatusHitTarget;
    delete fighter.traitState.glLockFoeStatusHitKoVictim;
  }
}

export function gelaoruiRecordParalysisEvent(state, target, statusId, succeeded) {
  if (statusId !== 5 || !state || (state.boss ?? 0) !== 0) return;
  const round = state.round ?? 0;
  for (const f of state.fighters || []) {
    if (!f || f.hp <= 0) continue;
    const isGl = (f.monsterId === 4004 && f.soul?.id === 'effectIcon:2121' && (f.traits?.length ?? 0) > 0)
      || hasTraitOp(f, 'gelaoruiBattlePhaseEnd');
    if (!isGl) continue;
    if (target === f) {
      if (succeeded) ensureTs(f).glSelfGotParaRound = round;
    } else if (target && target !== f) {
      if (!succeeded) ensureTs(f).glOppImmuneParaRound = round;
    }
  }
}

export function gelaoruiOnFoeSkillTrigger(actor, move, defender, ctx) {
  if (!actor || !move || actor.hp <= 0) return false;
  if (!isPvp(ctx, ctx?.state)) return false;
  const ats = actor.traitState;
  const dts = defender?.traitState;
  if (!ats && !dts) return false;
  const cat = Number(move.Category);

  if ((cat === 1 || cat === 2) && (ats?.glEntryAtkConvert || dts?.glOwnerEntryAtkConvert)) {
    if (ats) ats.glEntryAtkConvert = false;
    if (dts) dts.glOwnerEntryAtkConvert = false;
    const statuses = actor.statuses || [];
    if (!statuses.length) return false;
    const totalTurns = statuses.reduce((acc, s) => acc + Math.max(1, s.turns ?? 1), 0);
    if (totalTurns <= 0) return false;
    clearStatuses(actor, ctx);
    const paraTurns = totalTurns * 3;
    const applied = applyStatus(
      actor,
      5,
      paraTurns,
      ctx?.log ?? (() => {}),
      defender,
      false,
      ctx?.random ?? Math.random,
      {convert: true},
    );
    ctx?.log?.(`${actor.name} 使用攻击技能触发格劳瑞登场效果，所有异常转化为 ${paraTurns} 回合麻痹`);
    gelaoruiRecordParalysisEvent(ctx?.state, actor, 5, applied);
    return true;
  }

  if (cat === 4 && (ats?.glEntryStatusPara || dts?.glOwnerEntryStatusPara)) {
    if (ats) ats.glEntryStatusPara = false;
    if (dts) dts.glOwnerEntryStatusPara = false;
    ctx?.log?.(`${actor.name} 使用属性技能触发格劳瑞登场效果，尝试附加 1 回合麻痹`);
    inflictStatusViaSoul(ctx, defender, actor, 5, 1);
    return true;
  }

  return false;
}

export function gelaoruiBlocksFoeStatusHitEffects(actor, opponent) {
  if (!actor || !opponent?.traitState?.glLockFoeStatusHit) return false;
  const ts = opponent.traitState;
  const actorKey = actor.monsterId ?? actor.name;
  if (ts.glLockFoeStatusHitKoVictim != null && actorKey === ts.glLockFoeStatusHitKoVictim) return false;
  if (ts.glLockFoeStatusHitTarget != null) {
    return ts.glLockFoeStatusHitTarget === actorKey;
  }
  ts.glLockFoeStatusHitTarget = actorKey;
  return true;
}

export function gelaoruiFoeAtkPriCappedZero(actor, state) {
  const r = actor?.traitState?.glAtkPriCapZeroRound;
  return r != null && r === state?.round;
}

// ==================== META_B10B_PRIMITIVES ====================

export const META_B10B_PRIMITIVES = {
  // ---------- #4808 讳迹·米修莉 (effectIcon:1999) ----------
  mixiuliOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      ensureTs(self).mxDecayCount = 0;
      ctx.log?.(`${self.name} 登场，攻击先制 +3 与 50% 吸体衰减计数重置`);
      return true;
    },
  },

  mixiuliTurnStart: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || ctx.approx || !isPvp(ctx)) return false;
      const data = ctx.data ?? ctx.state?.data;
      const slots = collectFighterMoveSlots(foe);
      let attrCount = 0;
      let atkCount = 0;
      for (const sl of slots) {
        const cat = slotCategory(sl, data);
        if (cat === 4) attrCount += 1;
        else if (cat === 1 || cat === 2) atkCount += 1;
      }
      const round = getRound(ctx);
      const ts = ensureTs(self);
      if (self.hp < foe.hp) {
        ts.mxLowHpRound = round;
        ts.mxFoeAttrCount = attrCount;
        if (ts.mxHighHpRound === round) delete ts.mxHighHpRound;
        ctx.log?.(`${self.name} 回合初体力低于对手（对手属性技 ${attrCount} 个）：本回合属性技先制 +1，回合末全技能回 ${1 + attrCount} PP`);
        return true;
      }
      if (self.hp > foe.hp) {
        ts.mxHighHpRound = round;
        ts.mxFoeAtkCount = atkCount;
        if (ts.mxLowHpRound === round) delete ts.mxLowHpRound;
        ctx.log?.(`${self.name} 回合初体力高于对手（对手攻击技 ${atkCount} 个）：本回合攻击技先制 +1 且攻伤 +${20 + 20 * atkCount}%`);
        return true;
      }
      if (ts.mxLowHpRound === round) delete ts.mxLowHpRound;
      if (ts.mxHighHpRound === round) delete ts.mxHighHpRound;
      return false;
    },
  },

  mixiuliPriority: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || !ctx.move || !isPvp(ctx)) return false;
      const cat = Number(ctx.move.Category);
      const round = getRound(ctx);
      const ts = self.traitState || {};
      let delta = 0;
      if (cat === 1 || cat === 2) {
        delta += Math.max(0, 3 - (ts.mxDecayCount || 0));
        if (ts.mxHighHpRound === round) delta += 1;
      } else if (cat === 4) {
        if (ts.mxLowHpRound === round) delta += 1;
      }
      return addPriorityDelta(ctx, delta);
    },
  },

  mixiuliModifyOutgoing: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || !ctx.move || !isPvp(ctx)) return false;
      const cat = Number(ctx.move.Category);
      if (cat !== 1 && cat !== 2) return false;
      const round = getRound(ctx);
      const ts = self.traitState || {};
      if (ts.mxHighHpRound !== round) return false;
      const pct = 20 + 20 * (ts.mxFoeAtkCount || 0);
      return applyOutgoingAmp(ctx, pct);
    },
  },

  mixiuliAfterSkill: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || ctx.approx || !isPvp(ctx)) return false;
      const cat = Number(ctx.move?.Category);
      if (cat !== 1 && cat !== 2) return false;

      const decay = self.traitState?.mxDecayCount || 0;
      const pct = Math.max(0, 50 - 10 * decay);
      const dmgCtx = ctx.self === self ? ctx : {...ctx, self};
      let fired = false;

      if (pct > 0 && foe.hp > 0) {
        const amt = Math.floor((foe.maxHp * pct) / 100);
        if (amt > 0) {
          const dealt = applyChanneledDamage(dmgCtx, foe, amt, 'percent');
          const gained = ctx.heal ? ctx.heal(self, amt) : 0;
          ctx.log?.(`${self.name} 魂印吸取 ${foe.name} 最大体力的 ${pct}%（造成 ${dealt} 点百分比伤害，恢复 ${gained} 点体力）`);
          fired = true;
        }
      }

      if (decay < 3 && foe.hp > 0) {
        const res = clearTurnEffectsOn(ctx, foe);
        if (wasTurnClearSuccess(res)) {
          const bleedId = engineStatusFromClient(16) ?? 4;
          ctx.log?.(`${self.name} 消除 ${foe.name} 回合类效果成功，尝试附加流血`);
          inflictStatusViaSoul(ctx, self, foe, bleedId, null);
          fired = true;
        }
      }

      return fired;
    },
  },

  mixiuliUnbeatenEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || ctx.approx || !isPvp(ctx)) return false;
      const bleedId = engineStatusFromClient(16) ?? 4;
      const foeBleeding = (foe.statuses || []).some(s => s.id === bleedId);
      if (foeBleeding) {
        mixiuliApplyCharm(foe, ctx.log);
      } else {
        const nextRound = getRound(ctx) + 1;
        ensureTs(self).mxMustHitRound = nextRound;
        ctx.log?.(`${self.name} 未击败对手且对手未流血，下回合所有技能必定命中`);
      }
      return true;
    },
  },

  mixiuliTurnEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      let fired = false;

      if ((ts.mxDecayCount || 0) < 3) {
        ts.mxDecayCount = (ts.mxDecayCount || 0) + 1;
        if (self.hp > 0) {
          const gained = ctx.heal ? ctx.heal(self, 240) : 0;
          ctx.log?.(`${self.name} 回合结束衰减（${ts.mxDecayCount}/3），恢复 ${gained} 点体力`);
        }
        fired = true;
      }

      if (ts.mxLowHpRound === round && self.hp > 0) {
        const ppAdd = 1 + (ts.mxFoeAttrCount || 0);
        let changed = false;
        for (const sl of self.moves || []) {
          if (!sl) continue;
          const cap = sl.maxPp ?? sl.pp;
          if (cap > 0 && sl.pp < cap) {
            sl.pp = Math.min(cap, sl.pp + ppAdd);
            changed = true;
          }
        }
        if (changed) {
          ctx.log?.(`${self.name} 回合结束恢复所有技能 ${ppAdd} 点 PP`);
        }
        fired = true;
      }

      return fired;
    },
  },

  // ---------- #4125 洪荒·列奥尼达进阶 (effectIcon:2051) ----------
  leonidaOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      ts.leoLastMoveCat = null;
      ts.leoGainedSundialThisEntry = false;
      ts.leoSundialNullUsed = 0;
      ts.leoSundialBonusNulls = 0;
      delete ts.leoPrevMoveCatBefore2400;
      delete ts.leoClearRecordRound;
      return true;
    },
  },

  leonidaTurnStart: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      let fired = false;

      // 1. 旧日之晷回满血回满PP (TapTap 2026-05-08: 0 layers does not trigger)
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

      // 2. 回合初异常分支（直接看双方实际 statuses.length）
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
  },

  leonidaPriority: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || !ctx.move || !isPvp(ctx)) return false;
      const ts = self.traitState;
      if (ts?.leoLastMoveCat == null) return false;
      if (Number(ctx.move.Category) !== ts.leoLastMoveCat) return false;
      ts.leoSameCatRound = getRound(ctx);
      return addPriorityDelta(ctx, 1);
    },
  },

  leonidaModifyOutgoing: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || !ctx.move || !isPvp(ctx)) return false;
      const ts = self.traitState;
      if (ts?.leoLastMoveCat == null) return false;
      if (Number(ctx.move.Category) !== ts.leoLastMoveCat) return false;
      return applyOutgoingAmp(ctx, 50);
    },
  },

  leonidaAfterSkill: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      const clearedBy2400 = ts.leoClearRecordRound === round;
      const prev = clearedBy2400 && Object.prototype.hasOwnProperty.call(ts, 'leoPrevMoveCatBefore2400')
        ? ts.leoPrevMoveCatBefore2400
        : ts.leoLastMoveCat;
      delete ts.leoPrevMoveCatBefore2400;

      const cur = ctx.move?.Category != null ? Number(ctx.move.Category) : null;
      const dmgCtx = ctx.self === self ? ctx : {...ctx, self};

      if (prev == null) {
        ts.leoSundial = Math.min(5, (ts.leoSundial || 0) + 1);
        ts.leoGainedSundialThisEntry = true;
        ctx.log?.(`${self.name} 使用无同/不同记录技能，获得 1 层「旧日之晷」（当前 ${ts.leoSundial}/5）`);
      } else {
        if (cur !== prev) {
          const amt = Math.floor(self.maxHp / 3);
          const gained = ctx.heal ? ctx.heal(self, amt) : 0;
          const pinkAmt = gained;
          let dealt = 0;
          if (foe && foe.hp > 0 && pinkAmt > 0) {
            dealt = applyChanneledDamage(dmgCtx, foe, pinkAmt, 'percent');
          }
          ctx.log?.(`${self.name} 使用不同类型技能，恢复 ${gained} 点体力并对 ${foe?.name ?? '对手'} 造成 ${dealt} 点百分比伤害`);
        }

        if (foe && foe.hp > 0) {
          const rng = ctx.random ?? Math.random;
          const pickIdx = Math.floor(rng() * NON_RESTRICTED_STATUS_IDS.length);
          const pickedId = NON_RESTRICTED_STATUS_IDS[pickIdx];
          const ok = inflictStatusViaSoul(ctx, self, foe, pickedId, null);
          if (!ok && foe.hp > 0) {
            const drainAmt = Math.floor(foe.maxHp / 3);
            if (drainAmt > 0) {
              const dealt = applyChanneledDamage(dmgCtx, foe, drainAmt, 'percent');
              const gained = ctx.heal ? ctx.heal(self, drainAmt) : 0;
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
  },

  leonidaBattlePhaseEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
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
        const ok = inflictStatusViaSoul(ctx, self, foe, 11, 1, {skipTickRound: round});
        if (!ok) {
          leonidaAddZhoubian(foe, 3, ctx.state, ctx.log);
        }
        fired = true;
      }

      return fired;
    },
  },

  // ---------- #4004 圣光格劳瑞进阶 (effectIcon:2121) ----------
  gelaoruiOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      const layers = gelaoruiAddDivineThunder(self, 1, ctx.log);
      const ts = ensureTs(self);
      ts.glOwnerEntryAtkConvert = true;
      ts.glOwnerEntryStatusPara = true;
      ts.glEntryNoSkillWatch = true;
      if (foe && foe.hp > 0) {
        if (layers > 0) gelaoruiAddRongguang(foe, layers, ctx.log);
        const fts = ensureTs(foe);
        fts.glEntryAtkConvert = true;
        fts.glEntryStatusPara = true;
        fts.glEntryNoSkillWatch = true;
        ctx.log?.(`${self.name} 登场对 ${foe.name} 挂载 3 项独立触发监视`);
      }
      return true;
    },
  },

  gelaoruiModifyOutgoing: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || !ctx.move || !isPvp(ctx)) return false;
      const cat = Number(ctx.move.Category);
      if (cat !== 1 && cat !== 2) return false;
      if (!self.traitState?.glNextAtkAmp50) return false;
      if (!ctx.approx) self.traitState.glNextAtkAmp50 = false;
      return applyOutgoingAmp(ctx, 50);
    },
  },

  gelaoruiAfterSkill: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || ctx.approx || !isPvp(ctx)) return false;
      const cat = Number(ctx.move?.Category);
      if (cat !== 1 && cat !== 2) return false;
      const ts = ensureTs(self);
      const n = ts.glThunder || 0;
      if (n <= 0) return false;

      if (n < 6) {
        ts.glThunder = 0;
        if (ts.glLockFoeStatusHit) {
          ts.glLockFoeStatusHit = false;
          delete ts.glLockFoeStatusHitTarget;
          delete ts.glLockFoeStatusHitKoVictim;
        }
        ctx.log?.(`${self.name} 消耗 ${n} 道「神圣之霆」，依次判定 ${n} 次麻痹`);
      } else {
        ctx.log?.(`${self.name} 持有 6 道「神圣之霆」（永固不减），依次判定 ${n} 次麻痹`);
      }

      if (foe && foe.hp > 0) {
        for (let k = 0; k < n; k++) {
          if (foe.hp <= 0) break;
          const ok = inflictStatusViaSoul(ctx, self, foe, 5, null);
          if (ok) {
            ts.glThunderGainBonus = (ts.glThunderGainBonus || 0) + 1;
            ctx.log?.(`${self.name} 麻痹触发成功，本场获取神圣之霆数量永久 +1（当前 +${ts.glThunderGainBonus}）`);
          } else {
            gelaoruiAddRongguang(foe, 1, ctx.log);
          }
        }
      }

      return true;
    },
  },

  gelaoruiBattlePhaseEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      let fired = false;

      if (self.hp > self.maxHp / 2) {
        ts.glNextAtkAmp50 = true;
        ctx.log?.(`${self.name} 战阶结束体力高于半血，下次攻击造成的伤害提升 50%`);
        fired = true;
      } else if (self.hp < self.maxHp / 2 && foe && foe.hp > 0) {
        inflictStatusViaSoul(ctx, self, foe, 5, null);
        fired = true;
      }

      if (ts.glOppImmuneParaRound === round || ts.glSelfGotParaRound === round) {
        ts.glPurifyTurnEndRound = round;
        ctx.log?.(`${self.name} 当回合存在麻痹免疫或受麻痹事件，回合末将净化自身并消回消强`);
        fired = true;
      }

      return fired;
    },
  },

  gelaoruiTurnEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = getFoe(ctx);
      if (!self || ctx.approx || !isPvp(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      let fired = false;

      if (ts.glPurifyTurnEndRound === round && self.hp > 0) {
        clearStatuses(self, ctx);
        if (foe && foe.hp > 0) {
          clearTurnEffectsOn(ctx, foe);
          clearStageSign(foe, 'up');
        }
        ctx.log?.(`${self.name} 回合末解除自身异常状态并消除对手回合类效果与能力提升`);
        fired = true;
      }

      if (foe && (foe.traitState?.glEntryNoSkillWatch || ts.glEntryNoSkillWatch)) {
        const selfSide = ctx.side != null && ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
        const foeSide = selfSide === 0 ? 1 : selfSide === 1 ? 0 : findSide(ctx.state, foe);
        const choiceKind = foeSide >= 0 ? ctx.state?._roundChoiceKinds?.[foeSide] : null;
        // engine.mjs writes 'attack' | 'status' | 'none'; tests may also write 'move' | 'switch' | 'item' | 'none'.
        const didNotUseSkill = choiceKind != null
          && choiceKind !== 'move'
          && choiceKind !== 'attack'
          && choiceKind !== 'status';
        if (didNotUseSkill) {
          ensureTs(foe).glEntryNoSkillWatch = false;
          ts.glEntryNoSkillWatch = false;
          foe.traitState.glAtkPriCapZeroRound = round + 1;
          ctx.log?.(`${foe.name} 本回合未使用技能，下回合攻击技能先制无法高于 0`);
          fired = true;
        }
      }

      return fired;
    },
  },
};

export function installMetaB10BPrimitives(PRIMITIVES) {
  for (const [name, def] of Object.entries(META_B10B_PRIMITIVES)) {
    PRIMITIVES[name] = (node, ctx) => def.apply(node, ctx);
  }
}

registerRule(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, 'b10b:gelaorui',
  ({ fighter, state }) => gelaoruiFoeAtkPriCappedZero(fighter, state), { priority: 10 });
registerRule(RULE_CHANNELS.FORCE_MUST_HIT, 'b10b:mixiuliMustHit',
  ({ fighter, state }) => mixiuliHasMustHit(fighter, state), { priority: 30 });
