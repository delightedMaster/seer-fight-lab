// Meta Batch 14 soul operations & helpers (Sparring +5):
// #4510 卫岳 (effectIcon:1723)
// #4840 霞冠·星礼 (effectIcon:2033)
// #4853 梅赫维特 (effectIcon:2038)
// #4355 终末大天使 (effectIcon:1579)
// #4648 星光·鲁斯王 (effectIcon:1848)
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {stealStatUps} from '../kernel/stage-pipeline.mjs';
import {STAT_KEYS, addStage, breakShield, clearStageSign, hasStatUp, applyOutgoingAmp, applyChanneledDamage, applyTypedSoulDamage, typeComponents} from '../effects/ops.mjs';
import {
  registerStayStateKeys, registerOnLeaveHandler,
  effectiveMaxHpOf, calcTypeEffectiveness, ensureTraitState as ensureTs,
  emitBattleLog as emitLog, getSelf, getFoe, getRound, healSafe, hasTraitOp,
  isPvpBattle as isPvp, isApprox,
} from './spirit-helpers.mjs';

registerStayStateKeys(['lusiwang:starSea', 'archangel:zeroAtk']);
registerOnLeaveHandler('b14:weiyue', f => weiyueClearOnLeave(f));
registerOnLeaveHandler('b14:mhwtOnLeave', (f, switchCtx) => {
  if (!switchCtx?.state) return;
  const reason = switchCtx.reason === 'ko' ? 'ko' : 'switch';
  if (reason === 'ko' && mhwtHasBao(f)) {
    f.vanished = true;
    emitLog(switchCtx.log, `${f.name} 因「曝」被击败并消逝`);
  }
  mhwtOnLeave(switchCtx.state, switchCtx.side ?? -1, f, switchCtx.foe, reason, switchCtx.log);
});
import {applyStatusResult} from '../statuses.mjs';
import {hasLockStatUp, hasLockStatDown} from '../effects/spec-op-handlers.mjs';
import {procStatUpClearedAuras} from '../effects/meta-batch1.mjs';

function sideOf(state, fighter) {
  if (!state?.fighters || !fighter) return -1;
  return state.fighters.indexOf(fighter);
}

function ensureSideStateLocal(state, side) {
  if (!state || side < 0) return null;
  if (!state.sideState) state.sideState = [{}, {}];
  if (!state.sideState[side]) state.sideState[side] = {};
  return state.sideState[side];
}

function restoreAllPp(fighter, data = null) {
  let restored = 0;
  for (const sl of fighter?.moves || []) {
    if (!sl || typeof sl.pp !== 'number') continue;
    const maxPp = sl.maxPp ?? sl.maxPP ?? data?.movesById?.get?.(sl.id)?.MaxPP ?? data?.moves?.find?.(m => m.ID === sl.id)?.MaxPP ?? null;
    if (maxPp != null && sl.pp < maxPp) {
      restored += maxPp - sl.pp;
      sl.pp = maxPp;
    }
  }
  return restored;
}

function addAllPp(fighter, delta, data = null) {
  let changed = 0;
  for (const sl of fighter?.moves || []) {
    if (!sl || typeof sl.pp !== 'number') continue;
    const maxPp = sl.maxPp ?? sl.maxPP ?? data?.movesById?.get?.(sl.id)?.MaxPP ?? data?.moves?.find?.(m => m.ID === sl.id)?.MaxPP ?? null;
    const next = maxPp != null ? Math.min(maxPp, sl.pp + delta) : sl.pp + delta;
    if (next !== sl.pp) {
      sl.pp = next;
      changed++;
    }
  }
  return changed;
}

function addShieldSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addShield === 'function') return ctx.addShield(fighter, amount);
  fighter.shield = (fighter.shield ?? 0) + amount;
  emitLog(ctx, `${fighter.name} 获得 ${amount} 点护盾（当前 ${fighter.shield}）`);
  return amount;
}

function addBarrierSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addBarrier === 'function') return ctx.addBarrier(fighter, amount);
  fighter.barrier = (fighter.barrier ?? 0) + amount;
  emitLog(ctx, `${fighter.name} 获得 ${amount} 点护罩（当前 ${fighter.barrier}）`);
  return amount;
}

// ===========================================================================
// #4510 卫岳 (effectIcon:1723) — boss无效
// ===========================================================================

export function isWeiyue1723(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'weiyueOnEntry')
    || (f.monsterId === 4510 && f.soul?.id === 'effectIcon:1723' && (f.traits?.length ?? 0) > 0);
}

export function weiyueHasYongjun(f) {
  return Boolean(f?.traitState?.['weiyue:yongjun']?.a === 1);
}

export function weiyueHasJueyuan(f) {
  return Boolean(f?.traitState?.['weiyue:jueyuan']?.a === 1);
}

export function weiyueApplyDefOverride(f) {
  if (!f?.stats || !isWeiyue1723(f)) return false;
  if (f._weiyueOrigDef == null) f._weiyueOrigDef = f.stats.def;
  if (f._weiyueOrigSpDef == null) f._weiyueOrigSpDef = f.stats.spDef;
  const lowAtk = Math.min(f.stats.atk ?? 0, f.stats.spAtk ?? 0);
  f.stats.def = lowAtk;
  f.stats.spDef = lowAtk;
  return true;
}

export function weiyueOpenYongjun(f, ctx) {
  if (!f || f.hp <= 0 || weiyueHasYongjun(f)) return false;
  const ts = ensureTs(f);
  ts['weiyue:yongjun'] = {k: 'state', a: 1, p: 0, l: 1, b: getRound(ctx), e: 0};
  addShieldSafe(ctx, f, 300);
  emitLog(ctx, `${f.name} 开启「拥君之盾」（+300 护盾，攻击伤害+50%，免疫臣服）`);
  return true;
}

export function weiyueOpenJueyuan(f, ctx) {
  if (!f || f.hp <= 0 || weiyueHasJueyuan(f)) return false;
  const ts = ensureTs(f);
  ts['weiyue:jueyuan'] = {k: 'state', a: 1, p: 0, l: 1, b: getRound(ctx), e: 0};
  addBarrierSafe(ctx, f, 300);
  emitLog(ctx, `${f.name} 开启「绝缘之罩」（+300 护罩，固伤/百分比伤害+25%，免疫麻痹）`);
  return true;
}

export function weiyueOnEntry(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isWeiyue1723(self)) return false;
  weiyueApplyDefOverride(self);
  const ts = ensureTs(self);
  ts.weiyueEntryRound = getRound(ctx);
  ts.weiyueFirstTurnReacted = 0;
  ts.weiyuePendingBothRound = -1;
  return true;
}

export function weiyueTurnStart(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isWeiyue1723(self)) return false;
  weiyueApplyDefOverride(self);
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (ts.weiyueEntryRound == null) {
    const tof = self.turnsOnField ?? 0;
    ts.weiyueEntryRound = tof > 1 ? Math.max(0, round - tof + 1) : round;
    ts.weiyueFirstTurnReacted = tof > 1 ? ts.weiyueEntryRound : 0;
  }
  if (ts.weiyuePendingBothRound === round) {
    ts.weiyuePendingBothRound = -1;
    weiyueOpenYongjun(self, ctx);
    weiyueOpenJueyuan(self, ctx);
  }
  return true;
}

/** Called right before opponent executes a skill (before hit check / initial damage). */
export function weiyueOnFoeBeforeSkill(self, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isWeiyue1723(self) || !move) return false;
  const ts = ensureTs(self);
  const round = state?.round ?? 0;
  const isFirstTurn = (self.turnsOnField ?? 1) <= 1 || ts.weiyueEntryRound === round;
  if (!isFirstTurn) return false;
  ts.weiyueFirstTurnReacted = round;
  const cat = Number(move.Category);
  if (cat === 1 || cat === 2) {
    return weiyueOpenYongjun(self, ctx);
  }
  if (cat === 4) {
    return weiyueOpenJueyuan(self, ctx);
  }
  return false;
}

export function weiyueTurnEnd(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isWeiyue1723(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const isFirstTurn = (self.turnsOnField ?? 1) <= 1 || ts.weiyueEntryRound === round;
  if (isFirstTurn && ts.weiyueFirstTurnReacted !== round) {
    ts.weiyuePendingBothRound = round + 1;
  }
  return true;
}

export function weiyueModifyOutgoing(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isWeiyue1723(self)) return false;
  if (weiyueHasYongjun(self)) {
    applyOutgoingAmp(ctx, 50);
    return true;
  }
  return false;
}

export function weiyueOnDefeated(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const state = ctx.state;
  if (!self || !state || !isWeiyue1723(self)) return false;
  const side = sideOf(state, self);
  if (side < 0) return false;
  const hasY = weiyueHasYongjun(self);
  const hasJ = weiyueHasJueyuan(self);
  if (!hasY && !hasJ) return false;
  const round = state.round ?? 0;
  const mySide = ensureSideStateLocal(state, side);
  const foeSide = ensureSideStateLocal(state, 1 - side);
  if (hasY) {
    mySide.weiyueAtkAmpUntil = Math.max(mySide.weiyueAtkAmpUntil ?? 0, round + 2);
    emitLog(ctx, `${self.name} 解放「拥君之盾」，2 回合内己方精灵造成的攻击伤害提升 100%`);
  }
  if (hasJ) {
    mySide.weiyuePinkAmpUntil = Math.max(mySide.weiyuePinkAmpUntil ?? 0, round + 2);
    emitLog(ctx, `${self.name} 解放「绝缘之罩」，2 回合内己方精灵造成的固定伤害、百分比伤害提升 50%`);
  }
  if (hasY && hasJ) {
    foeSide.weiyueHealZeroUntil = Math.max(foeSide.weiyueHealZeroUntil ?? 0, round + 2);
    emitLog(ctx, `${self.name} 双盾罩同时解放，2 回合内对方所有精灵体力恢复效果减少 100%`);
  }
  delete self.traitState['weiyue:yongjun'];
  delete self.traitState['weiyue:jueyuan'];
  return true;
}

export function weiyueClearOnLeave(f) {
  if (!f) return;
  if (f._weiyueOrigDef != null && f.stats) f.stats.def = f._weiyueOrigDef;
  if (f._weiyueOrigSpDef != null && f.stats) f.stats.spDef = f._weiyueOrigSpDef;
  if (f.traitState) {
    delete f.traitState['weiyue:yongjun'];
    delete f.traitState['weiyue:jueyuan'];
    delete f.traitState.weiyueEntryRound;
    delete f.traitState.weiyueFirstTurnReacted;
    delete f.traitState.weiyuePendingBothRound;
  }
}

export function weiyueBlocksStatus(fighter, statusId) {
  if (!fighter || !isWeiyue1723(fighter)) return false;
  if (statusId === 28 && weiyueHasYongjun(fighter)) return true; // 臣服
  if (statusId === 5 && weiyueHasJueyuan(fighter)) return true;  // 麻痹
  return false;
}

/** Heal multiplier applied to `target` from opponent's 卫岳 on-field (-50%) and dual-release (-100%). */
export function weiyueHealFactor(target, state) {
  if (!target || !state || (state.boss ?? 0) !== 0) return 1;
  const side = sideOf(state, target);
  if (side < 0) return 1;
  const round = state.round ?? 0;
  if ((state.sideState?.[side]?.weiyueHealZeroUntil ?? 0) >= round && round > 0) return 0;
  const foe = state.fighters?.[1 - side];
  if (foe && foe.hp > 0 && isWeiyue1723(foe)) return 0.5;
  return 1;
}

/** Extra additive outgoing attack damage % from team's 拥君之盾 death-release (+100%). */
export function weiyueTeamAtkAmpPct(state, side) {
  if (!state || side < 0 || (state.boss ?? 0) !== 0) return 0;
  const round = state.round ?? 0;
  return (state.sideState?.[side]?.weiyueAtkAmpUntil ?? 0) >= round && round > 0 ? 100 : 0;
}

/** Multiplicative pink (fixed/percent) damage multiplier from 绝缘之罩 (+25%) and death-release (+50%). */
export function weiyuePinkDamageMul(source, state) {
  if (!source || (state?.boss ?? 0) !== 0) return 1;
  let mul = 1;
  if (isWeiyue1723(source) && weiyueHasJueyuan(source)) mul *= 1.25;
  const side = sideOf(state, source);
  const round = state?.round ?? 0;
  if (side >= 0 && (state.sideState?.[side]?.weiyuePinkAmpUntil ?? 0) >= round && round > 0) {
    mul *= 1.5;
  }
  return mul;
}

// ===========================================================================
// #4840 霞冠·星礼 (effectIcon:2033) — boss无效
// ===========================================================================

export function isXingli2033(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'xingliTurnStart')
    || (f.monsterId === 4840 && f.soul?.id === 'effectIcon:2033' && (f.traits?.length ?? 0) > 0);
}

export function isFullStatUp(f) {
  if (!f?.stages) return false;
  return STAT_KEYS.every(k => (f.stages[k] ?? 0) > 0);
}

export function xingliLowPpActive(self, foe) {
  const hasLow = (f) => Array.isArray(f?.moves) && f.moves.some(m => m && typeof m.pp === 'number' && m.pp <= 1);
  return hasLow(self) || hasLow(foe);
}

export function xingliBlocksStatUpClear(fighter, state) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !isXingli2033(fighter)) return false;
  const round = state?.round ?? 0;
  return fighter.traitState?.xingliFullUpRound === round && round > 0;
}

export function xingliBlocksStatus(fighter, foe, state) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !isXingli2033(fighter)) return false;
  const opp = foe ?? state?.fighters?.find(x => x && x !== fighter) ?? null;
  return xingliLowPpActive(fighter, opp);
}

export function xingliTurnStart(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isXingli2033(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (isFullStatUp(self)) {
    ts.xingliFullUpRound = round;
    ts.xingliPpHealRound = -1;
    if (!Array.isArray(self.effects)) self.effects = [];
    self.effects = self.effects.filter(e => !(e.id === 2033 && e.spec?.op === 'lockStatUpClearOnly'));
    self.effects.push({
      id: 2033, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self',
      origin: 'soul', spec: {op: 'lockStatUpClearOnly'},
    });
    emitLog(ctx, `${self.name} 处于全能力提升状态，当回合能力提升无法被消除，攻击时断回合且吸取对手能力提升`);
  } else {
    ts.xingliFullUpRound = -1;
    ts.xingliPpHealRound = round;
    for (const k of STAT_KEYS) addStage(self, k, 1);
    emitLog(ctx, `${self.name} 回合开始全属性 +1，战阶结束时所有技能恢复 1 点 PP`);
  }
  return true;
}

/** Called before hit roll when 霞冠·星礼 declares an attack skill (Cat 1/2) while full-up round is active. */
export function xingliOnBeforeAttack(self, foe, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || !foe || self.hp <= 0 || foe.hp <= 0) return false;
  if (!isXingli2033(self) || ![1, 2].includes(Number(move?.Category))) return false;
  const round = state?.round ?? 0;
  if (self.traitState?.xingliFullUpRound !== round) return false;
  // Clear foe round effects + steal foe stat-up
  ctx?.clearRound?.(foe);
  const { moved, count: stolen } = stealStatUps(ctx, foe, self, { respectLock: true, checkGainerCanUp: false });
  if (moved) emitLog(ctx, `${self.name} 魂印触发，消除 ${foe.name} 回合类效果并吸取了 ${stolen} 项能力提升`);
  return true;
}

export function xingliModifyOutgoing(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isXingli2033(self)) return false;
  const pct = xingliLowPpActive(self, foe) ? 30 : 15;
  applyOutgoingAmp(ctx, pct);
  return true;
}

export function xingliModifyIncoming(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isXingli2033(self)) return false;
  const pct = xingliLowPpActive(self, foe) ? 30 : 15;
  ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + pct;
  return true;
}

export function xingliBattlePhaseEnd(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isXingli2033(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const lowPp = xingliLowPpActive(self, foe);
  const pct = lowPp ? 0.3 : 0.15;
  const amt = Math.floor(effectiveMaxHpOf(self) * pct);
  if (amt > 0) {
    const healed = healSafe(ctx, self, amt);
    emitLog(ctx, `${self.name} 战阶结束魂印恢复 ${healed} 点体力（${lowPp ? '30%' : '15%'}）`);
  }
  if (ts.xingliPpHealRound === round) {
    ts.xingliPpHealRound = -1;
    addAllPp(self, 1, ctx.data ?? ctx.state?.data ?? null);
    emitLog(ctx, `${self.name} 战阶结束所有技能恢复 1 点 PP`);
  }
  return true;
}

// ===========================================================================
// #4853 梅赫维特 (effectIcon:2038) — boss无效
// ===========================================================================

export function isMhwt2038(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'mhwtOnEntry')
    || (f.monsterId === 4853 && f.soul?.id === 'effectIcon:2038' && (f.traits?.length ?? 0) > 0);
}

export function mhwtHasBao(f) {
  return Boolean(f?.traitState?.['mhwt:bao']?.a === 1);
}

export function mhwtInflictBao(target, state, log) {
  if (!target || target.hp <= 0 || (state?.boss ?? 0) !== 0) return false;
  const ts = ensureTs(target);
  const existed = ts['mhwt:bao']?.a === 1;
  ts['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: state?.round ?? 0, e: 0};
  if (!existed) emitLog(log, `${target.name} 被附加了「曝」`);
  return !existed;
}

export function mhwtLyricsOf(f) {
  const arr = f?.traitState?.mhwtLyrics;
  return Array.isArray(arr) ? arr : [];
}

/** Map a move (or moveId via data) to its lyric id (1=2372, 2=2373, 3=2374, 4=2375), or null. */
export function mhwtLyricIdForMove(move) {
  const se = move?.SideEffect;
  if (!Array.isArray(se)) return null;
  if (se.includes(2372)) return 1;
  if (se.includes(2373)) return 2;
  if (se.includes(2374)) return 3;
  if (se.includes(2375)) return 4;
  return null;
}

export function mhwtGainLyric(self, lyricId, round, log, {isJuansong = false} = {}) {
  if (!self || lyricId == null || ![1, 2, 3, 4].includes(lyricId)) return false;
  const ts = ensureTs(self);
  if (!Array.isArray(ts.mhwtLyrics)) ts.mhwtLyrics = [];
  ts.mhwtLyrics.push(lyricId);
  if (!isJuansong) ts.mhwtGainedOtherRound = round;
  const names = {1: '莎木斯的赞颂', 2: '霍尔希德的欢歌', 3: '拉的叙事诗', 4: '舍麦什的摇篮曲'};
  emitLog(log, `${self.name} 获得唱词「${names[lyricId]}」（当前 ${ts.mhwtLyrics.length} 句）`);
  return true;
}

/** 永沐：自身位于出战背包时（含阵亡未消逝），对方执行概率 <= 50% 的异常状态附加效果则为对手附加「曝」。 */
export function mhwtObserveFoeStatusChance(state, attacker, chance, log) {
  if (!state || (state.boss ?? 0) !== 0 || !attacker || attacker.hp <= 0) return false;
  if (!(chance > 0 && chance <= 50)) return false;
  const atkSide = sideOf(state, attacker);
  if (atkSide < 0) return false;
  const oppSide = 1 - atkSide;
  const team = Array.isArray(state.teams?.[oppSide]) ? state.teams[oppSide] : [state.fighters?.[oppSide]];
  const hasMhwt = team.some(m => m && !m.vanished && isMhwt2038(m));
  if (!hasMhwt) return false;
  return mhwtInflictBao(attacker, state, log);
}

/** 朝曦：登场时若对手拥有「曝」则回满体力与 PP 并当回合免弹异常。 */
export function mhwtOnEntry(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  if (foe && mhwtHasBao(foe)) {
    const missing = Math.max(0, (self.maxHp ?? 0) - (self.hp ?? 0));
    if (missing > 0) healSafe(ctx, self, missing);
    restoreAllPp(self, ctx.data ?? ctx.state?.data ?? null);
    if (!Array.isArray(self.effects)) self.effects = [];
    self.effects = self.effects.filter(e => !(e.id === 2038 && e.spec?.op === 'reflectStatus'));
    self.effects.push({
      id: 2038, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self',
      origin: 'soul', reflectStatus: true, spec: {op: 'reflectStatus'},
    });
    emitLog(ctx, `${self.name} 触发「朝曦」，恢复全部体力与 PP 且当回合免疫并反弹异常状态`);
    return true;
  }
  return false;
}

export function mhwtTurnStart(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  ts.mhwtReduceRound = round;
  ts.mhwtReducePct = mhwtLyricsOf(self).length * 15;
  return true;
}

export function mhwtModifyIncoming(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isMhwt2038(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const pct = ts.mhwtReduceRound === round ? (ts.mhwtReducePct ?? 0) : mhwtLyricsOf(self).length * 15;
  if (pct > 0) {
    ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + pct;
    return true;
  }
  return false;
}

/** Fire all held lyrics (stacked by count) when any held lyric's trigger condition fires. */
export function mhwtFireAllHeldLyrics(self, foe, ctx) {
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  const lyrics = mhwtLyricsOf(self);
  if (!lyrics.length) return false;
  const ts = ensureTs(self);
  if (ts._mhwtFiringLyrics) return false;
  ts._mhwtFiringLyrics = true;
  try {
    const counts = {1: 0, 2: 0, 3: 0, 4: 0};
    for (const id of lyrics) if (counts[id] != null) counts[id]++;
    if (counts[1] > 0) {
      for (const k of STAT_KEYS) addStage(self, k, counts[1]);
      emitLog(ctx, `${self.name} 唱词「莎木斯的赞颂」×${counts[1]} 触发，全属性 +${counts[1]}`);
    }
    if (counts[2] > 0) {
      addAllPp(self, counts[2], ctx.data ?? ctx.state?.data ?? null);
      emitLog(ctx, `${self.name} 唱词「霍尔希德的欢歌」×${counts[2]} 触发，所有技能恢复 ${counts[2]} 点 PP`);
    }
    if (counts[3] > 0 && foe && foe.hp > 0) {
      if (!Array.isArray(foe.effects)) foe.effects = [];
      foe.effects.push({
        id: 2374, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'foe',
        delay: true, origin: 'soul', spec: {op: 'priority', a: -counts[3]},
      });
      emitLog(ctx, `${self.name} 唱词「拉的叙事诗」×${counts[3]} 触发，下回合 ${foe.name} 技能先制 -${counts[3]}`);
    }
    if (counts[4] > 0) {
      const healAmt = Math.floor(effectiveMaxHpOf(self) / 6) * counts[4];
      if (healAmt > 0) {
        const g = healSafe(ctx, self, healAmt);
        emitLog(ctx, `${self.name} 唱词「舍麦什的摇篮曲」×${counts[4]} 触发，恢复 ${g} 点体力`);
      }
    }
    return true;
  } finally {
    ts._mhwtFiringLyrics = false;
  }
}

export function mhwtOnAfterSkill(self, foe, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isMhwt2038(self)) return false;
  const ts = ensureTs(self);
  ts.mhwtLastUsedMoveId = move?.ID ?? null;
  ts.mhwtLastUsedRound = state?.round ?? 0;
  // Lyric 1 (2372): after self uses skill, if foe has any status
  if (mhwtLyricsOf(self).includes(1) && foe && (foe.statuses?.length ?? 0) > 0) {
    mhwtFireAllHeldLyrics(self, foe, ctx);
  }
  return true;
}

export function mhwtOnAttackDamaged(self, foe, dealt, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !(dealt > 0) || !isMhwt2038(self)) return false;
  // Lyric 3 (2374): after self takes attack damage, if foe has stat-up
  if (mhwtLyricsOf(self).includes(3) && foe && hasStatUp(foe)) {
    mhwtFireAllHeldLyrics(self, foe, ctx);
    return true;
  }
  return false;
}

export function mhwtOnSelfRoundCleared(self, foe, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isMhwt2038(self)) return false;
  // Lyric 4 (2375): when self round effects cleared, if foe has clearable round effects
  const foeHasRound = (foe?.effects || []).some(e => e.origin !== 'trait' && e.origin !== 'soul' && (e.kind === 'round' || (e.kind === 'turn' && !e.countBased && e.turns != null && e.turns > 0)));
  if (mhwtLyricsOf(self).includes(4) && foeHasRound) {
    mhwtFireAllHeldLyrics(self, foe, ctx);
    return true;
  }
  return false;
}

export function mhwtBattlePhaseEnd(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  // Lyric 2 (2373): battlePhaseEnd, if self HP < foe HP
  if (mhwtLyricsOf(self).includes(2) && foe && foe.hp > 0 && self.hp < foe.hp) {
    mhwtFireAllHeldLyrics(self, foe, ctx);
    return true;
  }
  return false;
}

/** 炽耀 · 破黯穿穹：自身行动阶段结束后，若唱词达到 4 句，进行一次额外行动。 */
export function mhwtTryPoAnChuanQiong(self, foe, state, ctx, getMoveById) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !foe || foe.hp <= 0 || !isMhwt2038(self)) return false;
  const ts = ensureTs(self);
  const lyrics = mhwtLyricsOf(self);
  if (lyrics.length < 4) return false;
  const consumed = lyrics.splice(0, lyrics.length);
  const uniqueCount = new Set(consumed).size;
  const dupCount = consumed.length - uniqueCount;
  emitLog(ctx, `${self.name} 唱词达到 4 句，触发额外行动「破黯穿穹」（不同 ${uniqueCount} 句 / 重复 ${dupCount} 句）`);
  if (uniqueCount > 0 && foe.hp > 0) {
    applyTypedSoulDamage(ctx, foe, uniqueCount * 50, 130, '破黯穿穹');
  }
  if (dupCount > 0 && state?.teams) {
    const mySide = sideOf(state, self);
    if (mySide >= 0) {
      const actSlot = state.active?.[mySide];
      const healAmt = dupCount * 50;
      for (let k = 0; k < state.teams[mySide].length; k++) {
        const ally = state.teams[mySide][k];
        if (k !== actSlot && ally && ally.hp > 0 && !ally.vanished) {
          const allyCap = effectiveMaxHpOf(ally) || ally.maxHp;
          ally.hp = Math.min(allyCap, ally.hp + healAmt);
        }
      }
      emitLog(ctx, `${self.name}「破黯穿穹」为己方不在场精灵恢复 ${healAmt} 点体力`);
    }
  }
  if (foe.hp > 0) {
    if (mhwtHasBao(foe)) {
      const slot4 = self.moves?.[3];
      const mv4 = slot4 ? (getMoveById?.(state.data, slot4.id) ?? null) : null;
      const lid4 = mhwtLyricIdForMove(mv4);
      if (lid4 != null) mhwtGainLyric(self, lid4, state.round ?? 0, ctx, {isJuansong: false});
    } else {
      mhwtInflictBao(foe, state, ctx);
    }
  }
  return true;
}

/** 回合结束后处理：朝曦主动切换给1号位唱词 + 眷颂（未通过它法获词且对手未使用技能）。 */
export function mhwtTurnEnd(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const state = ctx.state;
  if (!self || self.hp <= 0 || !state || !isMhwt2038(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const data = ctx.data ?? state.data;
  const findMove = (id) => data?.moves?.find?.(m => m.ID === id) ?? null;

  // 朝曦：主动切换当回合结束获得 1 句 1 号位技能对应唱词
  if (ts.mhwtChaoxiRound === round && ts.mhwtChaoxiMoveId != null) {
    const lid = mhwtLyricIdForMove(findMove(ts.mhwtChaoxiMoveId));
    ts.mhwtChaoxiRound = -1;
    if (lid != null) mhwtGainLyric(self, lid, round, ctx, {isJuansong: false});
    return true;
  }

  // 眷颂：使用技能的当回合结束时，未通过它法获词且对手当回合未使用技能
  const mySide = sideOf(state, self);
  if (mySide >= 0 && ts.mhwtLastUsedRound === round && ts.mhwtLastUsedMoveId != null) {
    const foeUsedSkill = Boolean(state._roundActed?.[1 - mySide]);
    if (ts.mhwtGainedOtherRound !== round && !foeUsedSkill) {
      const lid = mhwtLyricIdForMove(findMove(ts.mhwtLastUsedMoveId));
      if (lid != null) mhwtGainLyric(self, lid, round, ctx, {isJuansong: true});
    }
  }
  return true;
}

/** 余晖 + 2379 下次被击败提升下只精灵全伤害抗性 + 切下清空唱词 */
export function mhwtOnLeave(state, side, self, foe, reason, log) {
  if (!state || !self) return;
  if (mhwtHasBao(self)) delete self.traitState['mhwt:bao'];
  if (!isMhwt2038(self) || (state.boss ?? 0) !== 0) return;
  const ss = ensureSideStateLocal(state, side);
  if (foe && mhwtHasBao(foe)) {
    ss.nextAllyReflectStatusTurns = Math.max(ss.nextAllyReflectStatusTurns ?? 0, 1);
    emitLog(log, `${self.name} 触发「余晖」，己方下只精灵登场 1 回合内免疫并反弹异常状态`);
  }
  if (reason === 'ko' && (self.traitState?.mhwt2379NextResistPct ?? 0) > 0) {
    ss.nextAllyExtraResistPct = (ss.nextAllyExtraResistPct ?? 0) + self.traitState.mhwt2379NextResistPct;
    emitLog(log, `${self.name} 遗留效果生效，己方下只精灵所有伤害抗性提升 ${self.traitState.mhwt2379NextResistPct}%`);
    delete self.traitState.mhwt2379NextResistPct;
  }
  if (self.traitState) {
    self.traitState.mhwtLyrics = [];
    delete self.traitState.mhwtReducePct;
    delete self.traitState.mhwtReduceRound;
    delete self.traitState.mhwtChaoxiRound;
    delete self.traitState.mhwtChaoxiMoveId;
  }
}

// ===========================================================================
// #4355 终末大天使 (effectIcon:1579) — boss无效
// ===========================================================================

export function isArchangel1579(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'archangelTurnStart')
    || (f.monsterId === 4355 && f.soul?.id === 'effectIcon:1579' && (f.traits?.length ?? 0) > 0);
}

export function archangelTurnStart(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  ts.archangelLowHpRound = (self.hp * 2 < effectiveMaxHpOf(self)) ? round : -1;
  return true;
}

export function archangelPriority(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const low = ts.archangelLowHpRound === round
    || (ts.archangelLowHpRound !== -1 && ts.archangelLowHpRound !== round && self.hp * 2 < effectiveMaxHpOf(self));
  if (low) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 2;
    return true;
  }
  return false;
}

export function archangelDefendHit(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  if (!hasStatUp(self)) {
    ctx.dodgePct = Math.max(ctx.dodgePct ?? 0, 100);
    return true;
  }
  return false;
}

/** 诫罚之刻：吸对手护盾/护罩（可叠加）；对手有强化则双防-2，免弱则消强，消强成功则1回合对手攻/特攻=0。每回合最多1次。 */
export function archangelTriggerJiefa(self, foe, state, ctx, opts = null) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !foe || foe.hp <= 0 || !isArchangel1579(self)) return false;
  if (hasStatUp(self)) return false;
  const ts = ensureTs(self);
  const round = state?.round ?? 0;
  if (ts.archangelJiefaRound === round) return false;
  ts.archangelJiefaRound = round;

  const stolenSh = foe.shield ?? 0;
  const stolenBr = foe.barrier ?? 0;
  if (stolenSh > 0) {
    breakShield(foe, self, ctx);
    addShieldSafe(ctx, self, stolenSh);
  }
  if (stolenBr > 0) {
    foe.barrier = 0;
    addBarrierSafe(ctx, self, stolenBr);
  }
  emitLog(ctx, `${self.name} 触发「诫罚之刻」${stolenSh || stolenBr ? `（夺取护盾 ${stolenSh}、护罩 ${stolenBr}）` : ''}`);

  if (hasStatUp(foe)) {
    const canDropFoe = ctx?.canStage ? ctx.canStage(foe, -2) : true;
    const immuneDown = !canDropFoe
      || Boolean(ctx?.blocksStatDown?.(foe))
      || Boolean(ctx?.blocks?.(foe, 'statDown'))
      || (!ctx?.canStage && (foe.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0)
        && (e.id === 47 || e.spec?.op === 'statDownImmune' || e.spec?.op === 'immuneStatDown')));
    if (immuneDown) {
      const foeUpCnt = STAT_KEYS.filter(k => (foe.stages?.[k] ?? 0) > 0).length;
      if (!ctx?.blocksClearStatUp?.(foe) && !hasLockStatUp(foe) && !xingliBlocksStatUpClear(foe, state) && clearStageSign(foe, 'up')) {
        if (ctx && foeUpCnt > 0) procStatUpClearedAuras(foe, self, foeUpCnt, ctx);
        const isPreFoeAttack = opts?.fromBattlePhaseEnd === false
          || (opts?.fromBattlePhaseEnd !== true && [1, 2].includes(Number(ctx?.move?.Category)));
        const zeroAtkRound = isPreFoeAttack ? round : round + 1;
        const foeTs = ensureTs(foe);
        foeTs['archangel:zeroAtk'] = {k: 'this', a: 1, p: 0, l: 1, b: zeroAtkRound, e: 0};
        emitLog(ctx, `${self.name}「诫罚之刻」消除 ${foe.name} 能力提升，令其${isPreFoeAttack ? '当回合' : '下回合'}攻击、特攻值变为 0`);
      }
    } else if (canDropFoe) {
      addStage(foe, 'def', -2);
      addStage(foe, 'spDef', -2);
      emitLog(ctx, `${self.name}「诫罚之刻」令 ${foe.name} 双防 -2`);
    }
  }
  return true;
}

/** 宽恕之刻：回 1/3 最大体力；自身有异常则翻倍（2/3）且解除疲惫、害怕。每回合最多1次。 */
export function archangelTriggerKuanshu(self, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const maxHp = effectiveMaxHpOf(self);
  if (!(self.hp * 2 < maxHp)) return false;
  const ts = ensureTs(self);
  const round = state?.round ?? 0;
  if (ts.archangelKuanshuRound === round) return false;
  ts.archangelKuanshuRound = round;

  const hasAbnormal = (self.statuses || []).length > 0;
  const amt = Math.floor(maxHp / 3) * (hasAbnormal ? 2 : 1);
  const g = healSafe(ctx, self, amt);
  if (hasAbnormal && Array.isArray(self.statuses)) {
    self.statuses = self.statuses.filter(s => s.id !== 6 && s.id !== 7); // 疲惫=6, 害怕=7
  }
  emitLog(ctx, `${self.name} 触发「宽恕之刻」，恢复 ${g} 点体力${hasAbnormal ? '并解除疲惫、害怕状态' : ''}`);
  return true;
}

export function archangelBattlePhaseEnd(ctx) {
  if (!isPvp(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const r1 = foe ? archangelTriggerJiefa(self, foe, ctx.state, ctx, { fromBattlePhaseEnd: true }) : false;
  const r2 = archangelTriggerKuanshu(self, ctx.state, ctx);
  return r1 || r2;
}

export function archangelHasZeroAtk(f, state) {
  if (!f || (state?.boss ?? 0) !== 0) return false;
  const rec = f.traitState?.['archangel:zeroAtk'];
  return Boolean(rec && rec.a === 1 && rec.b === (state?.round ?? 0));
}

// ===========================================================================
// #4648 星光·鲁斯王 (effectIcon:1848) — boss有效
// ===========================================================================

export function isLusiwang1848(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'lusiwangOnEntry')
    || (f.monsterId === 4648 && f.soul?.id === 'effectIcon:1848' && (f.traits?.length ?? 0) > 0);
}

export function hasStarSeaMark(f) {
  const rec = f?.traitState?.['lusiwang:starSea'];
  return Boolean(rec && rec.a === 1 && rec.l > 0);
}

export function applyStarSeaMark(target, state, log, turns = 3) {
  if (!target || target.hp <= 0) return false;
  const ts = ensureTs(target);
  ts['lusiwang:starSea'] = {k: 'turns', a: 1, p: 0, l: turns, b: state?.round ?? 0, e: 0};
  emitLog(log, `${target.name} 被附加了 ${turns} 回合「星海之浸」`);
  return true;
}

export function lusiwangOnEntry(ctx) {
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || !isLusiwang1848(self)) return false;
  const data = ctx.data ?? ctx.state?.data ?? null;
  const eff = calcTypeEffectiveness(self.type, foe.type, data, ctx);
  if (eff > 1) {
    return applyStarSeaMark(foe, ctx.state, ctx, 3);
  }
  return false;
}

/** 自身每次使用攻击技能后（含未命中）为对手附加 3 回合星海之浸。 */
export function lusiwangAfterAttackAttempt(self, foe, move, state, log) {
  if (!self || !foe || foe.hp <= 0 || !isLusiwang1848(self)) return false;
  if (![1, 2].includes(Number(move?.Category))) return false;
  return applyStarSeaMark(foe, state, log, 3);
}

/** 星海之浸受击追伤：每次受到攻击伤害后额外受 50% 百分比伤害；若对手为草系则星海之浸消失并改为 100% 真实伤害。 */
export function procStarSeaOnAttackDamage(attacker, target, dealt, state, data, damage, log) {
  if (!target || target.hp <= 0 || !(dealt > 0) || !hasStarSeaMark(target)) return 0;
  const types = data?.types ?? state?.data?.types ?? null;
  const isGrass = (t) => t != null && (t === 1 || typeComponents(t, types).includes(1));
  if (isGrass(attacker?.type)) {
    delete target.traitState['lusiwang:starSea'];
    const td = damage(target, dealt, {channel: 'trueDamage', source: attacker});
    emitLog(log, `${target.name} 的「星海之浸」爆裂消失，额外受到 ${td} 点真实伤害`);
    return td;
  }
  const pctAmt = Math.floor(dealt * 0.5);
  if (pctAmt <= 0) return 0;
  const pd = damage(target, pctAmt, {channel: 'percent', source: attacker});
  emitLog(log, `${target.name} 受「星海之浸」影响，额外受到 ${pd} 点百分比伤害`);
  return pd;
}

/** 每场限 1 次（100 级）：受到致死伤害时清对手强化与回合类、回满血与 PP、获得等量最大体力护盾与护罩。 */
export function lusiwangTryLethalRevive(f, state, log, clearRoundFn, data = null) {
  if (!f || f.hp > 0 || !isLusiwang1848(f)) return false;
  if ((f.level ?? 100) !== 100) return false;
  const ts = ensureTs(f);
  if (ts.lusiwangReviveUsed) return false;
  ts.lusiwangReviveUsed = true;

  const mySide = sideOf(state, f);
  const foe = mySide >= 0 ? state.fighters?.[1 - mySide] : null;
  if (foe && foe.hp > 0) {
    if (!hasLockStatUp(foe) && !xingliBlocksStatUpClear(foe, state)) {
      clearStageSign(foe, 'up');
    }
    clearRoundFn?.(foe);
  }
  const fullHp = f.maxHp ?? effectiveMaxHpOf(f);
  f.hp = fullHp;
  restoreAllPp(f, data ?? state?.data ?? null);
  f.shield = (f.shield ?? 0) + fullHp;
  f.barrier = (f.barrier ?? 0) + fullHp;
  emitLog(log, `${f.name} 触发魂印免死复活！消除对手强化与回合类效果，回满体力与 PP 并获得 ${fullHp} 点护盾与护罩`);
  return true;
}

// ===========================================================================
// Shared traitBlocks dispatcher & primitive installation
// ===========================================================================

export function metaBatch14Blocks(fighter, foe, battle, kind, id) {
  if (kind !== 'status') return false;
  if ((battle?.boss ?? 0) !== 0) return false;
  if (weiyueBlocksStatus(fighter, id)) return true;
  if (xingliBlocksStatus(fighter, foe, battle)) return true;
  return false;
}

const wrap = (fn) => (_node, ctx) => fn(ctx);

export const META_B14_PRIMITIVES = {
  weiyueOnEntry: wrap(weiyueOnEntry),
  weiyueTurnStart: wrap(weiyueTurnStart),
  weiyueModifyOutgoing: wrap(weiyueModifyOutgoing),
  weiyueTurnEnd: wrap(weiyueTurnEnd),
  weiyueOnDefeated: wrap(weiyueOnDefeated),

  xingliTurnStart: wrap(xingliTurnStart),
  xingliModifyOutgoing: wrap(xingliModifyOutgoing),
  xingliModifyIncoming: wrap(xingliModifyIncoming),
  xingliBattlePhaseEnd: wrap(xingliBattlePhaseEnd),

  mhwtOnEntry: wrap(mhwtOnEntry),
  mhwtTurnStart: wrap(mhwtTurnStart),
  mhwtModifyIncoming: wrap(mhwtModifyIncoming),
  mhwtBattlePhaseEnd: wrap(mhwtBattlePhaseEnd),
  mhwtTurnEnd: wrap(mhwtTurnEnd),

  archangelTurnStart: wrap(archangelTurnStart),
  archangelPriority: wrap(archangelPriority),
  archangelDefendHit: wrap(archangelDefendHit),
  archangelBattlePhaseEnd: wrap(archangelBattlePhaseEnd),

  lusiwangOnEntry: wrap(lusiwangOnEntry),
};

export function installMetaB14Primitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  Object.assign(PRIMITIVES, META_B14_PRIMITIVES);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b14:blocks',
  ({ fighter, foe, id, battle }) => (battle?.boss ?? 0) === 0 && metaBatch14Blocks(fighter, foe, battle, 'status', id),
  { priority: 130, spiritIds: [4510, 4840], soulIds: ['effectIcon:1723', 'effectIcon:2033'] });
registerRule(RULE_CHANNELS.HEAL_MULTIPLIER, 'b14:weiyue',
  ({ fighter, state }) => weiyueHealFactor(fighter, state),
  { priority: 10, spiritId: 4510, soulId: 'effectIcon:1723' });
registerRule(RULE_CHANNELS.PINK_OUTGOING_SCALE, 'b14:weiyue',
  ({ source, state }) => weiyuePinkDamageMul(source, state),
  { priority: 10, spiritId: 4510, soulId: 'effectIcon:1723' });
registerRule(RULE_CHANNELS.LETHAL_SURVIVE, 'b14:lusiwangRevive',
  ({ fighter, state, log, clearRound, data }) => lusiwangTryLethalRevive(fighter, state, log, clearRound, data),
  { priority: 40, spiritId: 4648, soulId: 'effectIcon:1848' });
registerRule(RULE_CHANNELS.ON_STATUS_CHANCE, 'b14:mhwtStatusChance',
  ({ state, attacker, chance, log }) => mhwtObserveFoeStatusChance(state, attacker, chance, log),
  { priority: 20, spiritId: 4853, soulId: 'effectIcon:2038' });
registerRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, 'b14:xingliClearBlock',
  ({ victim, state }) => xingliBlocksStatUpClear(victim, state),
  { priority: 50, spiritId: 4840, soulId: 'effectIcon:2033' });
registerRule(RULE_CHANNELS.DEFENSE_STAT_OVERRIDE, 'b14:weiyueDynamicDef',
  ({ fighter, foe, state, attackStat }) => {
    if (!fighter || (state?.boss ?? 0) !== 0 || !isWeiyue1723(fighter) || typeof attackStat !== 'function') return undefined;
    const atk = attackStat(fighter, 'atk', foe, false, state);
    const spAtk = attackStat(fighter, 'spAtk', foe, false, state);
    return Math.min(atk, spAtk);
  }, { priority: 30, spiritId: 4510, soulId: 'effectIcon:1723' });
