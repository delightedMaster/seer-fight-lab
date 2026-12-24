/**
 * #4840 霞冠·星礼 (effectIcon:2033) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2033`）：
 *   1. 常驻造成攻击伤害 +15%、受到攻击伤害 -15%、战斗阶段结束恢复 15% 最大体力；
 *      双方任意在场精灵存在技能 PP <= 1 时上述效果翻倍（30%）且自身免疫异常状态（`BLOCKS_STATUS`）；
 *   2. 回合开始时：
 *      - 若处于全能力提升状态：当回合自身能力提升无法被消除（`BLOCKS_CLEAR_STAT_UP` + `lockStatUpClearOnly`），
 *        且使用攻击技能前消除对手回合类效果并吸取对手能力提升（`xingliOnBeforeAttack`）；
 *      - 若不处于全能力提升状态：自身全属性 +1，战斗阶段结束时所有技能恢复 1 点 PP。
 * - 专属核心技能 SideEffect（1 项）：
 *   - 2100 (玉羽承华): 自身处于护盾状态时造成的攻击伤害翻倍 (`AMP_EXTRA`)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  emitBattleLog,
  hasTraitOp,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  STAT_KEYS,
  addStage,
  stealStatUps,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  fastGetMoveById,
} from '../effects/ops.mjs';

const XINGLI_ID = 4840;

export const XINGLI_2033_ASSUMPTION =
  '霞冠·星礼（2033）：常驻15%增伤/减伤/战阶回血（任一技能PP<=1翻倍并免控），回合初非全强+1且回PP/全强防消且攻击断回合吸强（boss无效）';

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

// ==================== Exported Helpers ====================

export function isXingli2033(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'spirit:4840:turnStart')
    || hasTraitOp(f, 'xingliTurnStart')
    || (f.monsterId === XINGLI_ID && f.soul?.id === 'effectIcon:2033' && (f.traits?.length ?? 0) > 0);
}

export function isFullStatUp(f) {
  if (!f?.stages) return false;
  return STAT_KEYS.every((k) => (f.stages[k] ?? 0) > 0);
}

export function xingliLowPpActive(self, foe) {
  const hasLow = (f) => Array.isArray(f?.moves) && f.moves.some((m) => m && typeof m.pp === 'number' && m.pp <= 1);
  return hasLow(self) || hasLow(foe);
}

export function xingliBlocksStatUpClear(fighter, state) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !isXingli2033(fighter)) return false;
  const round = state?.round ?? 0;
  return fighter.traitState?.xingliFullUpRound === round && round > 0;
}

export function xingliBlocksStatus(fighter, foe, state) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !isXingli2033(fighter)) return false;
  const opp = foe ?? state?.fighters?.find((x) => x && x !== fighter) ?? null;
  return xingliLowPpActive(fighter, opp);
}

export function xingliTurnStart(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isXingli2033(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  if (isFullStatUp(self)) {
    ts.xingliFullUpRound = round;
    ts.xingliPpHealRound = -1;
    if (!Array.isArray(self.effects)) self.effects = [];
    self.effects = self.effects.filter((e) => !(e.id === 2033 && e.spec?.op === 'lockStatUpClearOnly'));
    self.effects.push({
      id: 2033, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self',
      origin: 'soul', spec: { op: 'lockStatUpClearOnly' },
    });
    emitBattleLog(ctx, `${self.name} 处于全能力提升状态，当回合能力提升无法被消除，攻击时断回合且吸取对手能力提升`);
  } else {
    ts.xingliFullUpRound = -1;
    ts.xingliPpHealRound = round;
    for (const k of STAT_KEYS) addStage(self, k, 1);
    emitBattleLog(ctx, `${self.name} 回合开始全属性 +1，战阶结束时所有技能恢复 1 点 PP`);
  }
  return true;
}

/** Called before hit roll when 霞冠·星礼 declares an attack skill (Cat 1/2) while full-up round is active. */
export function xingliOnBeforeAttack(self, foe, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || !foe || self.hp <= 0 || foe.hp <= 0) return false;
  if (!isXingli2033(self) || ![1, 2].includes(Number(move?.Category))) return false;
  const round = state?.round ?? 0;
  if (self.traitState?.xingliFullUpRound !== round) return false;
  ctx?.clearRound?.(foe);
  const { moved, count: stolen } = stealStatUps(ctx, foe, self, { respectLock: true, checkGainerCanUp: false });
  if (moved) emitBattleLog(ctx, `${self.name} 魂印触发，消除 ${foe.name} 回合类效果并吸取了 ${stolen} 项能力提升`);
  return true;
}

export function xingliModifyOutgoing(ctx) {
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isXingli2033(self)) return false;
  const pct = xingliLowPpActive(self, foe) ? 30 : 15;
  applyOutgoingAmp(ctx, pct);
  return true;
}

export function xingliModifyIncoming(ctx) {
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isXingli2033(self)) return false;
  const pct = xingliLowPpActive(self, foe) ? 30 : 15;
  ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + pct;
  return true;
}

export function xingliBattlePhaseEnd(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !isXingli2033(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  const lowPp = xingliLowPpActive(self, foe);
  const pct = lowPp ? 0.3 : 0.15;
  const amt = Math.floor(effectiveMaxHpOf(self) * pct);
  if (amt > 0) {
    const healed = healSafe(ctx, self, amt);
    emitBattleLog(ctx, `${self.name} 战阶结束魂印恢复 ${healed} 点体力（${lowPp ? '30%' : '15%'}）`);
  }
  if (ts.xingliPpHealRound === round) {
    ts.xingliPpHealRound = -1;
    addAllPpFast(self, 1, ctx.data ?? ctx.state?.data ?? null);
    emitBattleLog(ctx, `${self.name} 战阶结束所有技能恢复 1 点 PP`);
  }
  return true;
}

// ==================== Plugin Definition ====================

export const xingli4840 = defineSpirit({
  id: XINGLI_ID,
  slug: 'xingli',
  name: '霞冠·星礼',
  soulId: 'effectIcon:2033',
  coreMoveIds: [38161, 29197, 29198, 38162, 38163],
  soulTextIncludes: ['技能PP值不高于1时', '不处于全能力提升状态则令自身全属性+1'],
  families: ['meta-xingli-4840'],
  assumptions: [XINGLI_2033_ASSUMPTION],

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 130,
      fn: ({ fighter, foe, battle }) => (battle?.boss ?? 0) === 0 && xingliBlocksStatus(fighter, foe, battle),
    },
    [RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP]: {
      priority: 50,
      fn: ({ victim, state }) => xingliBlocksStatUpClear(victim, state),
    },
    [RULE_CHANNELS.ON_BEFORE_HIT_CHECK]: {
      priority: 30,
      fn: ({ self, target, move, state, preAtkCtx }) => xingliOnBeforeAttack(self, target, move, state, preAtkCtx),
    },
  },

  timings: {
    turnStart(ctx) {
      return xingliTurnStart(ctx);
    },
    modifyOutgoing(ctx) {
      return xingliModifyOutgoing(ctx);
    },
    modifyIncoming(ctx) {
      return xingliModifyIncoming(ctx);
    },
    battlePhaseEnd(ctx) {
      return xingliBattlePhaseEnd(ctx);
    },
  },

  sideEffects: {
    // 2100 (玉羽承华): 自身处于护盾状态时造成的攻击伤害翻倍（乘算 ×2）(38162)
    2100: {
      shape: '',
      label: '护盾下攻击伤害翻倍',
      outgoing(c) {
        if (!((c.self?.shield ?? 0) > 0)) return false;
        return applyOutgoingAmp(c, 100, { extra: true });
      },
    },
  },
});

registerSpiritPlugin(xingli4840, { replace: true });
export default xingli4840;
