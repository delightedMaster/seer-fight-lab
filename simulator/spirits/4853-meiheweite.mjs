/**
 * #4853 梅赫维特 (effectIcon:2038) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2038`）：
 *   1. 永沐：自身位于出战背包（未消逝，阵亡仍有效）时，对方执行概率 <= 50% 的异常状态附加效果则为对手附加「曝」
 *      （`ON_STATUS_CHANCE`；「曝」令持有者 <=50% 抗性 -20%、封锁被击败效果 `BLOCKS_KO_EFFECTS`、阵亡时消逝）；
 *   2. 朝曦：主动切换登场时当回合立即选择 1 号位技能并在回合末获得其唱词（`ON_VOLUNTARY_SWITCH_IN`）；
 *      登场时若对手拥有「曝」，恢复全部体力与 PP 且当回合免疫并反弹异常状态；
 *   3. 眷颂：使用技能的当回合结束时，未通过它法获词且对手当回合未使用技能则获得该技能对应唱词；
 *   4. 炽耀：每句唱词提供 15% 减伤；任意唱词满足条件时同时触发全部已持唱词（按句数叠加）；
 *      行动结束后唱词达到 4 句自动触发额外行动「破黯穿穹」（`ON_SKILL_USED_FINALLY`）；
 *   5. 余晖：离场时若对手拥有「曝」，下只登场队友获得 1 回合免疫并反弹异常状态（`state.onLeave`）。
 * - 专属核心技能 SideEffects（14 项）：
 *   - 2382 (烈焰赞颂): 对手拥有曝时先制 +1 且必定命中
 *   - 2384 (烈焰赞颂): 对手拥有曝时将对手烧伤转化为焚烬
 *   - 2372/2373/2374/2375: 四种唱词标识
 *   - 2096 (欢歌):     {0}% 令对手 {1}，未触发或对手处于 {2} 则 {3} 回合免攻
 *   - 1311 (欢歌):     {0} 回合内对手使用属性技能则对手全属性 -{1} (`onFoeStatusAllDown`)
 *   - 2376 (叙事诗):   全属性 +1，无唱词时翻倍
 *   - 955  (摇篮曲):   反转自身能力下降，成功则吸取对手 {0} 点固定体力
 *   - 2378 (常昼大诰): 随机获得 1 句未获得过的唱词
 *   - 2383 (常昼大诰): 无视对手护盾，每无视 {0} 点下次攻击伤害提升 {1}% (`ON_BEFORE_ATTACK_STRIKE`)
 *   - 1372 (常昼大诰): {0} 回合内对手使用攻击技能后 {1}% 令对手 {2}，未触发则断回合 (`onFoeAttackStatusOrClear`)
 *   - 2379 (常昼大诰): 下次被击败后下只精灵全伤害抗性提升 {0}%
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
  emitBattleLog,
  hasTraitOp,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  applyTypedSoulDamage,
  drainFrom,
  STAT_KEYS,
  addStage,
  hasStatUp,
  reverseStatDowns,
} from '../kernel/index.mjs';
import {
  fastGetMoveById,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { applyStatus, clearStatus, engineStatusFromClient } from '../statuses.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';

const MHWT_ID = 4853;
const eng = (idx) => engineStatusFromClient(idx);

export const MHWT_2038_ASSUMPTION =
  '梅赫维特（2038）：永沐背包挂曝、朝曦中切用1号位技能获词与遇曝满血满PP免弹控、眷颂补词、炽耀减伤与4词破黯穿穹、余晖接力免弹控（boss无效）';

function restoreAllPpFast(fighter, data = null) {
  let restored = 0;
  for (const sl of fighter?.moves || []) {
    if (!sl || typeof sl.pp !== 'number') continue;
    const maxPp = sl.maxPp ?? sl.maxPP ?? fastGetMoveById(data, sl.id)?.MaxPP ?? null;
    if (maxPp != null && sl.pp < maxPp) {
      restored += maxPp - sl.pp;
      sl.pp = maxPp;
    }
  }
  return restored;
}

function addAllPpFast(fighter, delta, data = null) {
  let changed = 0;
  for (const sl of fighter?.moves || []) {
    if (!sl || typeof sl.pp !== 'number') continue;
    const maxPp = sl.maxPp ?? sl.maxPP ?? fastGetMoveById(data, sl.id)?.MaxPP ?? null;
    const next = maxPp != null ? Math.min(maxPp, sl.pp + delta) : sl.pp + delta;
    if (next !== sl.pp) {
      sl.pp = next;
      changed++;
    }
  }
  return changed;
}

function grantTurnSafe(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
    ...(fields.countBased || turns == null ? { countBased: true } : {}),
    ...(fields.delay ? { delay: true } : {}),
    ...(fields.reflectStatus ? { reflectStatus: true } : {}),
    ...(fields.spec ? { spec: fields.spec } : {}),
  };
  fighter.effects = fighter.effects.filter((e) => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

// ==================== Exported Helpers ====================

export function isMhwt2038(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'spirit:4853:onEntry')
    || hasTraitOp(f, 'mhwtOnEntry')
    || (f.monsterId === MHWT_ID && f.soul?.id === 'effectIcon:2038' && (f.traits?.length ?? 0) > 0);
}

export function mhwtHasBao(f) {
  return Boolean(f?.traitState?.['mhwt:bao']?.a === 1);
}

export function mhwtInflictBao(target, state, log) {
  if (!target || target.hp <= 0 || (state?.boss ?? 0) !== 0) return false;
  const ts = ensureTraitState(target);
  const existed = ts['mhwt:bao']?.a === 1;
  ts['mhwt:bao'] = { k: 'state', a: 1, p: 0, l: 1, b: state?.round ?? 0, e: 0 };
  if (!existed) emitBattleLog(log, `${target.name} 被附加了「曝」`);
  return !existed;
}

export function mhwtLyricsOf(f) {
  const arr = f?.traitState?.mhwtLyrics;
  return Array.isArray(arr) ? arr : [];
}

/** Map a move to its lyric id (1=2372, 2=2373, 3=2374, 4=2375), or null. */
export function mhwtLyricIdForMove(move) {
  const se = move?.SideEffect;
  if (!Array.isArray(se)) return null;
  if (se.includes(2372)) return 1;
  if (se.includes(2373)) return 2;
  if (se.includes(2374)) return 3;
  if (se.includes(2375)) return 4;
  return null;
}

export function mhwtGainLyric(self, lyricId, round, log, { isJuansong = false } = {}) {
  if (!self || lyricId == null || ![1, 2, 3, 4].includes(lyricId)) return false;
  const ts = ensureTraitState(self);
  if (!Array.isArray(ts.mhwtLyrics)) ts.mhwtLyrics = [];
  ts.mhwtLyrics.push(lyricId);
  if (!isJuansong) ts.mhwtGainedOtherRound = round;
  const names = { 1: '莎木斯的赞颂', 2: '霍尔希德的欢歌', 3: '拉的叙事诗', 4: '舍麦什的摇篮曲' };
  emitBattleLog(log, `${self.name} 获得唱词「${names[lyricId]}」（当前 ${ts.mhwtLyrics.length} 句）`);
  return true;
}

/** 永沐：自身位于出战背包时（含阵亡未消逝），对方执行概率 <= 50% 的异常状态附加效果则为对手附加「曝」。 */
export function mhwtObserveFoeStatusChance(state, attacker, chance, log) {
  if (!state || (state.boss ?? 0) !== 0 || !attacker || attacker.hp <= 0) return false;
  if (!(chance > 0 && chance <= 50)) return false;
  const atkSide = fighterSide(state, attacker);
  if (atkSide < 0) return false;
  const oppSide = 1 - atkSide;
  const team = Array.isArray(state.teams?.[oppSide]) ? state.teams[oppSide] : [state.fighters?.[oppSide]];
  const hasMhwt = team.some((m) => m && !m.vanished && isMhwt2038(m));
  if (!hasMhwt) return false;
  return mhwtInflictBao(attacker, state, log);
}

/** 朝曦：登场时若对手拥有「曝」则回满体力与 PP 并当回合免弹异常。 */
export function mhwtOnEntry(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  if (foe && mhwtHasBao(foe)) {
    const missing = Math.max(0, (self.maxHp ?? 0) - (self.hp ?? 0));
    if (missing > 0) healSafe(ctx, self, missing);
    restoreAllPpFast(self, ctx.data ?? ctx.state?.data ?? null);
    if (!Array.isArray(self.effects)) self.effects = [];
    self.effects = self.effects.filter((e) => !(e.id === 2038 && e.spec?.op === 'reflectStatus'));
    self.effects.push({
      id: 2038, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self',
      origin: 'soul', reflectStatus: true, spec: { op: 'reflectStatus' },
    });
    emitBattleLog(ctx, `${self.name} 触发「朝曦」，恢复全部体力与 PP 且当回合免疫并反弹异常状态`);
    return true;
  }
  return false;
}

export function mhwtTurnStart(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isMhwt2038(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  ts.mhwtReduceRound = round;
  ts.mhwtReducePct = mhwtLyricsOf(self).length * 15;
  return true;
}

export function mhwtModifyIncoming(ctx) {
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isMhwt2038(self)) return false;
  const ts = ensureTraitState(self);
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
  const ts = ensureTraitState(self);
  if (ts._mhwtFiringLyrics) return false;
  ts._mhwtFiringLyrics = true;
  try {
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const id of lyrics) if (counts[id] != null) counts[id]++;
    if (counts[1] > 0) {
      for (const k of STAT_KEYS) addStage(self, k, counts[1]);
      emitBattleLog(ctx, `${self.name} 唱词「莎木斯的赞颂」×${counts[1]} 触发，全属性 +${counts[1]}`);
    }
    if (counts[2] > 0) {
      addAllPpFast(self, counts[2], ctx.data ?? ctx.state?.data ?? null);
      emitBattleLog(ctx, `${self.name} 唱词「霍尔希德的欢歌」×${counts[2]} 触发，所有技能恢复 ${counts[2]} 点 PP`);
    }
    if (counts[3] > 0 && foe && foe.hp > 0) {
      if (!Array.isArray(foe.effects)) foe.effects = [];
      foe.effects.push({
        id: 2374, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'foe',
        delay: true, origin: 'soul', spec: { op: 'priority', a: -counts[3] },
      });
      emitBattleLog(ctx, `${self.name} 唱词「拉的叙事诗」×${counts[3]} 触发，下回合 ${foe.name} 技能先制 -${counts[3]}`);
    }
    if (counts[4] > 0) {
      const healAmt = Math.floor(effectiveMaxHpOf(self) / 6) * counts[4];
      if (healAmt > 0) {
        const g = healSafe(ctx, self, healAmt);
        emitBattleLog(ctx, `${self.name} 唱词「舍麦什的摇篮曲」×${counts[4]} 触发，恢复 ${g} 点体力`);
      }
    }
    return true;
  } finally {
    ts._mhwtFiringLyrics = false;
  }
}

export function mhwtOnAfterSkill(self, foe, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isMhwt2038(self)) return false;
  const ts = ensureTraitState(self);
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
  const foeHasRound = (foe?.effects || []).some(
    (e) => e.origin !== 'trait' && e.origin !== 'soul' && (e.kind === 'round' || (e.kind === 'turn' && !e.countBased && e.turns != null && e.turns > 0)),
  );
  if (mhwtLyricsOf(self).includes(4) && foeHasRound) {
    mhwtFireAllHeldLyrics(self, foe, ctx);
    return true;
  }
  return false;
}

export function mhwtBattlePhaseEnd(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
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
export function mhwtTryPoAnChuanQiong(self, foe, state, ctx, getMoveById = fastGetMoveById) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !foe || foe.hp <= 0 || !isMhwt2038(self)) return false;
  const lyrics = mhwtLyricsOf(self);
  if (lyrics.length < 4) return false;
  const consumed = lyrics.splice(0, lyrics.length);
  const uniqueCount = new Set(consumed).size;
  const dupCount = consumed.length - uniqueCount;
  emitBattleLog(ctx, `${self.name} 唱词达到 4 句，触发额外行动「破黯穿穹」（不同 ${uniqueCount} 句 / 重复 ${dupCount} 句）`);
  if (uniqueCount > 0 && foe.hp > 0) {
    applyTypedSoulDamage(ctx, foe, uniqueCount * 50, 130, '破黯穿穹');
  }
  if (dupCount > 0 && state?.teams) {
    const mySide = fighterSide(state, self);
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
      emitBattleLog(ctx, `${self.name}「破黯穿穹」为己方不在场精灵恢复 ${healAmt} 点体力`);
    }
  }
  if (foe.hp > 0) {
    if (mhwtHasBao(foe)) {
      const slot4 = self.moves?.[3];
      const mv4 = slot4 ? (getMoveById?.(state.data, slot4.id) ?? null) : null;
      const lid4 = mhwtLyricIdForMove(mv4);
      if (lid4 != null) mhwtGainLyric(self, lid4, state.round ?? 0, ctx, { isJuansong: false });
    } else {
      mhwtInflictBao(foe, state, ctx);
    }
  }
  return true;
}

/** 回合结束后处理：朝曦主动切换给 1 号位唱词 + 眷颂（未通过它法获词且对手未使用技能）。 */
export function mhwtTurnEnd(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const state = ctx.state;
  if (!self || self.hp <= 0 || !state || !isMhwt2038(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  const data = ctx.data ?? state.data;

  // 朝曦：主动切换当回合结束获得 1 句 1 号位技能对应唱词
  if (ts.mhwtChaoxiRound === round && ts.mhwtChaoxiMoveId != null) {
    const lid = mhwtLyricIdForMove(fastGetMoveById(data, ts.mhwtChaoxiMoveId));
    ts.mhwtChaoxiRound = -1;
    if (lid != null) mhwtGainLyric(self, lid, round, ctx, { isJuansong: false });
    return true;
  }

  // 眷颂：使用技能的当回合结束时，未通过它法获词且对手当回合未使用技能
  const mySide = fighterSide(state, self);
  if (mySide >= 0 && ts.mhwtLastUsedRound === round && ts.mhwtLastUsedMoveId != null) {
    const foeUsedSkill = Boolean(state._roundActed?.[1 - mySide]);
    if (ts.mhwtGainedOtherRound !== round && !foeUsedSkill) {
      const lid = mhwtLyricIdForMove(fastGetMoveById(data, ts.mhwtLastUsedMoveId));
      if (lid != null) mhwtGainLyric(self, lid, round, ctx, { isJuansong: true });
    }
  }
  return true;
}

/** 余晖 + 2379 下次被击败提升下只精灵全伤害抗性 + 切下清空唱词 */
export function mhwtOnLeave(state, side, self, foe, reason, log) {
  if (!state || !self) return;
  if (mhwtHasBao(self)) delete self.traitState['mhwt:bao'];
  if (!isMhwt2038(self) || (state.boss ?? 0) !== 0) return;
  const ss = ensureSideStateObj(state, side);
  if (foe && mhwtHasBao(foe) && ss) {
    ss.nextAllyReflectStatusTurns = Math.max(ss.nextAllyReflectStatusTurns ?? 0, 1);
    emitBattleLog(log, `${self.name} 触发「余晖」，己方下只精灵登场 1 回合内免疫并反弹异常状态`);
  }
  if (reason === 'ko' && (self.traitState?.mhwt2379NextResistPct ?? 0) > 0 && ss) {
    ss.nextAllyExtraResistPct = (ss.nextAllyExtraResistPct ?? 0) + self.traitState.mhwt2379NextResistPct;
    emitBattleLog(log, `${self.name} 遗留效果生效，己方下只精灵所有伤害抗性提升 ${self.traitState.mhwt2379NextResistPct}%`);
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

/** Effect 1311: holder's aura punishes foe using a status move (Cat 4) with foe all stages -delta. */
export function tryHandle1311OnFoeStatusMove(holder, foe, ctx) {
  if (!holder || holder.hp <= 0 || !foe || foe.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeStatusAllDown') continue;
    if (ctx?.blocksStatDown?.(foe) || ctx?.blocks?.(foe, 'statDown')) continue;
    const delta = fx.spec.delta ?? 1;
    for (const k of STAT_KEYS) addStage(foe, k, -delta);
    ctx.log?.(`${holder.name} 光环触发，令使用属性技能的 ${foe.name} 全属性 -${delta}`);
    fired = true;
  }
  return fired;
}

/** Effect 1372: holder's aura punishes foe after using attack move -> chance% status, else clear foe round. */
export function tryHandle1372OnFoeAttack(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeAttackStatusOrClear') continue;
    const sCtx = { ...ctx, self: holder, target: attacker };
    const sid = fx.spec.statusId;
    const ok = sid != null && rollStatusChance(sCtx, fx.spec.chance ?? 100) && putStatus(sCtx, 'foe', sid, null);
    if (!ok) {
      ctx.clearRound?.(attacker);
      ctx.log?.(`${holder.name} 反制异常未触发，消除 ${attacker.name} 回合类效果`);
    }
    fired = true;
  }
  return fired;
}

/** Effect 2383: consume pending next-attack outgoing amp % earned from ignoring shield. */
export function consume2383NextAtkAmpPct(attacker) {
  const ts = attacker?.traitState;
  if (!ts || !(ts.mhwt2383NextAmpPct > 0)) return 0;
  const pct = ts.mhwt2383NextAmpPct;
  delete ts.mhwt2383NextAmpPct;
  return pct;
}

// ==================== Plugin Definition ====================

export const meiheweite4853 = defineSpirit({
  id: MHWT_ID,
  slug: 'meiheweite',
  name: '梅赫维特',
  soulId: 'effectIcon:2038',
  coreMoveIds: [29215, 38171, 29216, 38172, 38173],
  soulTextIncludes: ['破黯穿穹', '朝曦', '唱词'],
  families: ['meta-mhwt-4853'],
  assumptions: [MHWT_2038_ASSUMPTION],

  state: {
    onLeave(f, switchCtx) {
      if (!switchCtx?.state) return;
      const reason = switchCtx.reason === 'ko' ? 'ko' : 'switch';
      if (reason === 'ko' && mhwtHasBao(f)) {
        f.vanished = true;
        emitBattleLog(switchCtx.log, `${f.name} 因「曝」被击败并消逝`);
      }
      mhwtOnLeave(switchCtx.state, switchCtx.side ?? -1, f, switchCtx.foe, reason, switchCtx.log);
    },
  },

  rules: {
    [RULE_CHANNELS.ON_STATUS_CHANCE]: {
      priority: 20,
      fn: ({ state, attacker, chance, log }) => mhwtObserveFoeStatusChance(state, attacker, chance, log),
    },
    // 曝：封锁被击败方 KO 效果（仅在死亡结算携带 attacker 时生效）
    [RULE_CHANNELS.BLOCKS_KO_EFFECTS]: {
      priority: 30,
      fn: (q) => Boolean(q && 'attacker' in q && mhwtHasBao(q.fighter)),
    },
    // SE#2383：消费穿盾累积的下次攻击通用增伤 %
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 30,
      fn: ({ attacker, self, move, strike, applyOutgoingAmp: applyAmp }) => {
        const actor = attacker ?? self;
        if (!((move?.Power ?? 0) > 0 || (strike?.power ?? 0) > 0)) return false;
        const pct = consume2383NextAtkAmpPct(actor);
        if (pct > 0 && strike && typeof applyAmp === 'function') {
          applyAmp(strike, pct);
          return true;
        }
        return false;
      },
    },
    // SE#1311 (敌用属性技全降) & SE#1372 (敌攻后附异常或断回合)
    [RULE_CHANNELS.ON_FOE_SKILL_COMPLETE]: {
      priority: 100,
      fn: ({ self, foe, move, ctx }) => {
        if (!self || self.hp <= 0 || !self.effects?.length) return false;
        const cat = Number(move?.Category);
        if (cat === 4) return tryHandle1311OnFoeStatusMove(self, foe, ctx);
        if (cat === 1 || cat === 2) return tryHandle1372OnFoeAttack(self, foe, ctx);
        return false;
      },
    },
    // 炽耀 · 破黯穿穹：自身行动结束后唱词满 4 句触发额外行动
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 70,
      fn: ({ state, self, target, side, makeCtx }) => {
        if (!(self?.hp > 0 && target?.hp > 0 && isMhwt2038(self))) return false;
        return mhwtTryPoAnChuanQiong(self, target, state, makeCtx(self, target, { side }), fastGetMoveById);
      },
    },
    // 朝曦：主动切换登场时当回合立即选择 1 号位技能（Phase 2 透传 selected/data 后自动生效）
    [RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN]: {
      priority: 50,
      fn: ({ state, side, incoming, selected, data, silent, log }) => {
        if (!selected || !isPvpBattle(state) || !isMhwt2038(incoming) || !(incoming.hp > 0)) return false;
        const slot1 = incoming.moves?.[0];
        const mv1 = slot1 ? fastGetMoveById(data ?? state.data, slot1.id) : null;
        if (!mv1) return false;
        selected[side] = mv1;
        if (state._roundChoiceKinds) {
          state._roundChoiceKinds[side] = Number(mv1.Category) === 4 ? 'status' : 'attack';
        }
        const ts = ensureTraitState(incoming);
        ts.mhwtChaoxiMoveId = mv1.ID;
        ts.mhwtChaoxiRound = state.round;
        if (!silent) {
          emitBattleLog(log, `${incoming.name} 触发「朝曦」，主动切换立即选择 1 号位技能「${mv1.Name}」`, { side, moveId: mv1.ID });
        }
        return true;
      },
    },
    [RULE_CHANNELS.ON_ROUND_CLEARED]: {
      priority: 20,
      fn: ({ target, foe, state, ctx }) => mhwtOnSelfRoundCleared(target, foe, state, ctx),
    },
    [RULE_CHANNELS.ON_RED_DAMAGE_COMMITTED]: {
      priority: 30,
      fn: ({ target, self, dealt, state, makeDefCtx }) => {
        if (!(dealt > 0)) return false;
        return mhwtOnAttackDamaged(target, self, dealt, state, typeof makeDefCtx === 'function' ? makeDefCtx() : null);
      },
    },
  },

  timings: {
    onEntry(ctx) {
      return mhwtOnEntry(ctx);
    },
    turnStart(ctx) {
      return mhwtTurnStart(ctx);
    },
    modifyIncoming(ctx) {
      return mhwtModifyIncoming(ctx);
    },
    afterSkill(ctx) {
      return mhwtOnAfterSkill(ctx.self, ctx.foe, ctx.move, ctx.state, ctx);
    },
    battlePhaseEnd(ctx) {
      return mhwtBattlePhaseEnd(ctx);
    },
    turnEnd(ctx) {
      return mhwtTurnEnd(ctx);
    },
  },

  sideEffects: {
    // 2382: 对手拥有曝时先制+1且必定命中 (38171)
    2382: {
      shape: '',
      label: '敌有曝时先制+1且必中',
      priority(c) {
        if (!mhwtHasBao(c.target)) return false;
        c.priority = (c.priority ?? 0) + 1;
        c.priorityAdd = (c.priorityAdd ?? 0) + 1;
        return true;
      },
      accuracy(c) {
        if (!mhwtHasBao(c.target)) return false;
        c.mustHit = true;
        return true;
      },
    },

    // 2384: 对手拥有曝时将对手的烧伤转化为焚烬 (38171)
    2384: {
      shape: '',
      label: '敌有曝时烧伤转焚烬',
      after(c) {
        if (!c.target || c.target.hp <= 0 || !mhwtHasBao(c.target)) return false;
        const burn = (c.target.statuses || []).find((s) => s.id === 3);
        if (!burn) return false;
        if (c.blocksStatus?.(c.target, 20)) return false;
        clearStatus(c.target, 3, c, { triggerEnd: true });
        const res = applyStatus(c.target, 20, burn.turns ?? null, c.log, c.self, false, c.random, { convert: true });
        if (res) c.log?.(`${c.self.name} 将 ${c.target.name} 的烧伤转化为焚烬`);
        return Boolean(res);
      },
    },

    // 2372/2373/2374/2375: 唱词元数据标识（实际触发由魂印唱词池统一管理）
    2372: { shape: '', label: '唱词：莎木斯的赞颂', after: () => false },
    2373: { shape: '', label: '唱词：霍尔希德的欢歌', after: () => false },
    2374: { shape: '', label: '唱词：拉的叙事诗', after: () => false },
    2375: { shape: '', label: '唱词：舍麦什的摇篮曲', after: () => false },

    // 2096: {0}%令对手{1}，未触发或对手处于{2}状态则{3}回合内免疫对手的攻击 (29215: [100,22,2,2])
    2096: {
      shape: 'cDDt',
      label: '概率附异常否则/或敌带状态免攻',
      after(c, a, h) {
        if (!c.self || !c.target) return false;
        const [chance, stIdx, condStIdx, immTurns] = a;
        const condSid = eng(condStIdx);
        const hadCond = condSid != null && (c.target.statuses || []).some((s) => s.id === condSid);
        const sid = eng(stIdx);
        let inflicted = false;
        if (sid != null && c.target.hp > 0 && rollStatusChance(c, chance)) {
          inflicted = putStatus(c, 'foe', sid, null);
        }
        if (!inflicted || hadCond) {
          c.self.attackImmuneTurns = Math.max(c.self.attackImmuneTurns ?? 0, immTurns);
          grantTurnSafe(h, c.self, 2096, immTurns, { spec: { op: 'attackImmune' } });
          c.log?.(`${c.self.name} ${immTurns} 回合内免疫对手的攻击`);
          return true;
        }
        return inflicted;
      },
    },

    // 1311: {0}回合内，对手使用属性技能则对手全属性-{1} (29215: [3,1])
    1311: {
      shape: 'tn',
      label: '敌用属性技全属性下降光环',
      after(c, a, h) {
        if (!c.self) return false;
        grantTurnSafe(h, c.self, 1311, a[0], { spec: { op: 'onFoeStatusAllDown', delta: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内对手使用属性技能则对手全属性 -${a[1]}`);
        return true;
      },
    },

    // 2376: 全属性+1，自身没有唱词时强化效果翻倍 (29216)
    2376: {
      shape: '',
      label: '全属性+1无唱词翻倍',
      after(c) {
        if (!c.self) return false;
        const delta = mhwtLyricsOf(c.self).length === 0 ? 2 : 1;
        for (const k of STAT_KEYS) addStage(c.self, k, delta);
        c.log?.(`${c.self.name} 全属性 +${delta}`);
        return true;
      },
    },

    // 955: 反转自身能力下降状态，反转成功则吸取对手{0}点体力 (38172: [300])
    955: {
      shape: 'n',
      label: '反转自身能力下降并吸取体力',
      skillEffect(c, a, h) {
        if (!c.self) return false;
        const { count: reversed } = reverseStatDowns(c, c.self, { respectLock: true });
        if (reversed === 0) return false;
        c.log?.(`${c.self.name} 反转了 ${reversed} 项能力下降状态`);
        if (c.target && c.target.hp > 0 && a[0] > 0) {
          const { removed, gained } = h?.skillDrain
            ? h.skillDrain(c, c.target, a[0], 'fixed')
            : drainFrom(c, c.target, a[0], 'fixed');
          c.log?.(`${c.self.name} 吸取 ${c.target.name} ${removed} 点体力（恢复 ${gained} 点）`);
        }
        return true;
      },
    },

    // 2378: 随机获得1句自身未获得过的唱词 (38173)
    2378: {
      shape: '',
      label: '随机获得1句未获得过的唱词',
      after(c) {
        if (!c.self || c.self.hp <= 0) return false;
        const held = new Set(mhwtLyricsOf(c.self));
        const pool = [1, 2, 3, 4].filter((id) => !held.has(id));
        if (!pool.length) return false;
        const rand = typeof c.random === 'function' ? c.random() : Math.random();
        const pick = pool[Math.floor(rand * pool.length)];
        return mhwtGainLyric(c.self, pick, c.state?.round ?? 0, c.log, { isJuansong: false });
      },
    },

    // 2383: 无视对手护盾承伤效果，每无视{0}点自身下1次攻击造成的伤害提升{1}% (38173: [50,25])
    2383: {
      shape: 'np',
      label: '穿盾并按无视护盾值提升下次攻击伤害',
      outgoing(c, a) {
        c.ignoreShield = true;
        c._ignoreShield2383 = { step: Math.max(1, a[0] ?? 50), pct: a[1] ?? 25 };
        return true;
      },
    },

    // 1372: {0}回合内对手使用攻击技能后{1}%令对手{2}，未触发则消除对手回合类效果 (38173: [3,100,22])
    1372: {
      shape: 'tcD',
      label: '敌攻后附异常未触发断回合光环',
      after(c, a, h) {
        if (!c.self) return false;
        grantTurnSafe(h, c.self, 1372, a[0], {
          spec: { op: 'onFoeAttackStatusOrClear', chance: a[1], statusId: eng(a[2]) },
        });
        c.log?.(`${c.self.name} ${a[0]} 回合内对手使用攻击技能后追加异常或断回合`);
        return true;
      },
    },

    // 2379: 自身下次被击败后，下只精灵所有伤害抗性提升{0}% (38173: [15])
    2379: {
      shape: 'p',
      label: '下次被击败后下只精灵全伤害抗性提升',
      after(c, a) {
        if (!c.self) return false;
        const ts = ensureTraitState(c.self);
        ts.mhwt2379NextResistPct = Math.max(ts.mhwt2379NextResistPct ?? 0, a[0]);
        c.log?.(`${c.self.name} 预备遗愿：下次被击败后下只精灵所有伤害抗性 +${a[0]}%`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(meiheweite4853, { replace: true });
export default meiheweite4853;
