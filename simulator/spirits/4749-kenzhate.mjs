/**
 * #4749 对神兵器肯扎特 (effectIcon:1953) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1953` / `meta-kenzhate-4749`）：
 *   1. S1 常驻克制续航：自身克制对手时（`myMult > 1`），战斗阶段结束吸取对手所有技能 1 点 PP 并恢复自身最大体力 1/3。
 *   2. S2 常驻微弱增伤：对手对自身微弱时（`0 < foeMult < 1`），自身攻击伤害额外除以对手对自身的克制倍数（`AMP_EXTRA` 独立乘区 `{ extra: true }`）。
 *   3. S3 回合初互克/互微弱护体：回合开始时若双方互克或互微弱，当回合免疫异常状态（`BLOCKS_STATUS`）与能力下降（`BLOCKS_STAT_DOWN`）。
 *   4. S4 对手用技弱化与闪避反消（`ON_PRE_CAST_OBSERVE` `phase === 'preNegation'`）：
 *      - 对手使用技能时（命中前）令对手防御、速度等级 -1；
 *      - 任一项触发成功 → 下回合自身所有技能先制 +1 且攻击伤害 +100%（通用加算）；
 *      - 均未触发 → 当回合闪避对手的攻击（`defendHit` 100% 闪避），且战斗阶段结束消除对手回合类效果，消除成功则解除自身全部异常状态。
 * - 专属核心技能 SideEffects（4 项；共享 SE `1508` 与 `4355` 终末大天使共用，不在此重复注册）：
 *   - 1076 (意志模组·怒): 对手不处于能力提升状态时先制 +2
 *   - 692  (意志模组·怒): {0} 回合内免疫受到的致命一击伤害并直接扣除对手等量体力（`specOps.critImmuneReflectDirect`）
 *   - 1228 (升变模组·战): {0} 回合内对手使用攻击技能时随机附加 {1} 种异常，全未触发则消除对手回合类效果（`specOps.onFoeAtkRandomStatusOrClear`）
 *   - 2220 (灭神协议·袭): 将自身攻击和特攻中最高的能力值作为攻击能力值进行攻击
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  healSafe,
  calcTypeEffectiveness,
  addStage,
  hasStatUp,
} from '../kernel/index.mjs';
import { applyOutgoingAmp } from '../effects/ops.mjs';
import { putStatus, STATUS_LISTS } from '../effects/conditional-status.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';
import {
  CLIENT_STATUS_NAMES,
  clearStatuses,
  engineStatusFromClient,
} from '../statuses.mjs';

const KENZHATE_ID = 4749;

const RANDOM_STATUS_IDS = STATUS_LISTS[176].names
  .map((name) => engineStatusFromClient(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(Boolean);

export const KENZHATE_1953_ASSUMPTION =
  '对神兵器肯扎特（1953）：克制对手战阶末吸全技1PP并回1/3体；对手微弱自身时攻击伤害额外除以对手对己克制倍数；回合初互克/互微弱当回合免控免弱；对手用技降其防速-1，成功下回合全技先+1增伤100%，未触发当回合闪避且战阶末消回合成功解异常（boss无效）';

function isAttackMove(ctx, move = null) {
  const mv = move ?? ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') {
    const n = Number(mv);
    return n === 1 || n === 2;
  }
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return cat === 1 || cat === 2;
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function fallbackClearRound(fighter) {
  if (!fighter) return { cleared: 0, blocked: false, removed: [] };
  const protectedRound = (fighter.effects || []).some((e) => e.id === 821 && (e.turns == null || e.turns > 0))
    || fighter.traitState?.['guard:round']?.a === 1;
  if (protectedRound) return { cleared: 0, blocked: true, removed: [] };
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
  return { cleared: removed.length + counters, blocked: false, removed };
}

export function isKenzhateFighter(fighter) {
  return hasTraitOp(fighter, `spirit:${KENZHATE_ID}:turnStart`)
    || hasTraitOp(fighter, `spirit:${KENZHATE_ID}:modifyOutgoing`)
    || hasTraitOp(fighter, 'kenzhateTurnStart')
    || hasTraitOp(fighter, 'kenzhateModifyOutgoing')
    || (fighter?.monsterId === KENZHATE_ID && fighter?.soul?.id === 'effectIcon:1953');
}

export function kenzhateBlocksStatus(fighter, state = null) {
  if (!isPvpBattle(state) || !fighter || fighter.hp <= 0) return false;
  return fighter.traitState?.kenzhateImmRound === (state?.round ?? 0);
}

export function kenzhateBlocksStatDown(fighter, state = null) {
  if (!isPvpBattle(state) || !fighter || fighter.hp <= 0) return false;
  return fighter.traitState?.kenzhateImmRound === (state?.round ?? 0);
}

export function kenzhateShouldEvade(defender, _attacker, state = null) {
  if (!isPvpBattle(state) || !defender || defender.hp <= 0) return false;
  return defender.traitState?.kenzhateEvadeRound === (state?.round ?? 0);
}

/**
 * 4749 肯扎特魂印：对手使用技能时（命中前）调用。
 * 令对手防御、速度等级 -1；任一项触发成功 → 下回合全技先制+1且攻伤+100%；
 * 均未触发 → 当回合闪避对手攻击并标记战阶结束消对手回合类效果（成功则解自身全异常）。
 */
export function onKenzhateFoeUseSkill(self, foe, move, state, _data, ctx = null) {
  if (!isPvpBattle(ctx ?? state)) return { triggered: false, evaded: false };
  if (!self || self.hp <= 0 || !foe || foe.hp <= 0) return { triggered: false, evaded: false };
  if (!move || move.switch != null || move.item != null) return { triggered: false, evaded: false };
  if (!isKenzhateFighter(self)) return { triggered: false, evaded: false };

  const ts = ensureTraitState(self);
  const round = (state ?? ctx?.state)?.round ?? ctx?.round ?? 0;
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
    return { triggered: true, evaded: false };
  }

  ts.kenzhateEvadeRound = round;
  ts.kenzhateClearRoundAtEnd = round;
  log?.(`${self.name} 魂印弱化未触发，当回合闪避对手攻击，战斗阶段结束将消除 ${foe.name} 回合类效果`);
  return { triggered: false, evaded: true };
}

/** 692 (意志模组·怒): 检查受击方是否持有「免疫致命一击伤害并直接扣除对手等量体力」效果。 */
export function hasCritImmuneReflectDirect(defender) {
  return (defender?.effects || []).some((e) => isActiveEffect(e) && e.spec?.op === 'critImmuneReflectDirect');
}

/**
 * 692 (意志模组·怒): 受暴击伤害时免伤并直接扣除对手等量体力（无视护盾/免粉，受霜域血装阻断体力直改约束）。
 * 返回 `{ blocked, reflected }`。
 */
export function applyCritImmuneReflectDirect(defender, attacker, critAmount, state = null, log = null) {
  if (!hasCritImmuneReflectDirect(defender) || !(critAmount > 0)) {
    return { blocked: false, reflected: 0 };
  }
  const amt = Math.max(0, Math.floor(critAmount));
  let reflected = 0;
  if (attacker && attacker.hp > 0 && amt > 0) {
    const attSide = state?.fighters?.indexOf(attacker) ?? -1;
    if (attSide >= 0 && queryRuleAny(RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE, { state, targetSide: attSide, target: attacker, source: defender, log })) {
      // Blocked by direct HP rewrite guard (logged by rule)
    } else {
      reflected = Math.min(attacker.hp, amt);
      attacker.hp = Math.max(0, attacker.hp - reflected);
      log?.(`${defender.name} 免疫了致命一击伤害，并直接扣除 ${attacker.name} ${reflected} 点体力`);
      if (attacker.hp <= 0 && reflected > 0 && state?.inBattlePhase) {
        const foeActed = attSide >= 0 && state._roundChoiceKinds?.[1 - attSide] !== 'none';
        queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, {
          fighter: attacker, state, foeActed, log, data: state.data,
        });
      }
    }
  } else {
    log?.(`${defender.name} 免疫了本次致命一击伤害`);
  }
  return { blocked: true, reflected };
}

export const kenzhate4749 = defineSpirit({
  id: KENZHATE_ID,
  slug: 'kenzhate',
  name: '对神兵器肯扎特',
  soulId: 'effectIcon:1953',
  coreMoveIds: [37881, 29025, 29026, 37882, 37883],
  soulTextIncludes: ['额外除以对手对自身的克制倍数', '防御、速度等级-1'],
  families: ['meta-kenzhate-4749'],
  assumptions: [KENZHATE_1953_ASSUMPTION],

  state: {
    stay: [
      'kenzhateImmRound',
      'kenzhateEvadeRound',
      'kenzhateClearRoundAtEnd',
      'kenzhateBoostRound',
      'kenzhateTurnEndRunRound',
    ],
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 110,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && kenzhateBlocksStatus(fighter, battle),
    },
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 100,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && kenzhateBlocksStatDown(fighter, battle),
    },
    // S4: 对手使用技能时（命中前 / preNegation）尝试令对手防御、速度等级 -1
    [RULE_CHANNELS.ON_PRE_CAST_OBSERVE]: {
      priority: 5,
      fn: ({ phase, state, self, target, move, foeCtx }) => {
        if (phase !== 'preNegation') return false;
        if (!target || target.hp <= 0 || !isKenzhateFighter(target)) return false;
        const ctx = typeof foeCtx === 'function' ? foeCtx(true) : null;
        const res = onKenzhateFoeUseSkill(target, self, move, state, state?.data ?? null, ctx);
        return Boolean(res?.triggered || res?.evaded);
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0) return false;
      const data = ctx.data ?? ctx.state?.data ?? null;
      const myMult = calcTypeEffectiveness(self.type, foe.type, data, ctx);
      const foeMult = calcTypeEffectiveness(foe.type, self.type, data, ctx);
      if ((myMult > 1 && foeMult > 1) || (myMult < 1 && foeMult < 1)) {
        ensureTraitState(self).kenzhateImmRound = getRound(ctx);
        ctx.log?.(`${self.name} 魂印生效（互克/互微弱），当回合免疫异常状态与能力下降`);
        return true;
      }
      return false;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      if (self.traitState?.kenzhateBoostRound === getRound(ctx)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx) || !isAttackMove(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self) return false;
      let fired = false;
      if (typeof ctx.outgoingMul !== 'number') ctx.outgoingMul = 1;

      // ① 对手对自身微弱 (0 < foeMult < 1) → 额外除以 foeMult（AMP_EXTRA）
      if (foe) {
        const data = ctx.data ?? ctx.state?.data ?? null;
        const foeMult = calcTypeEffectiveness(foe.type, self.type, data, ctx);
        if (foeMult > 0 && foeMult < 1) {
          const pct = (1 / foeMult - 1) * 100;
          applyOutgoingAmp(ctx, pct, { extra: true });
          fired = true;
        }
      }

      // ② 上回合敌弱化触发成功 → 本回合攻击伤害 +100%（通用加算）
      if (self.traitState?.kenzhateBoostRound === getRound(ctx)) {
        applyOutgoingAmp(ctx, 100);
        fired = true;
      }
      return fired;
    },

    defendHit(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      if (!ctx.move || ![1, 2].includes(Number(ctx.move.Category ?? ctx.move.category))) return false;
      if (self.traitState?.kenzhateEvadeRound === getRound(ctx)) {
        ctx.dodgePct = Math.max(ctx.dodgePct ?? 0, 100);
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (ts.kenzhateTurnEndRunRound === round) return false;
      ts.kenzhateTurnEndRunRound = round;

      let fired = false;
      const data = ctx.data ?? ctx.state?.data ?? null;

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
          const gained = healSafe(ctx, self, healAmt);
          ctx.log?.(`${self.name} 克制 ${foe.name}，战阶结束吸取对手全技能 1 点 PP 并恢复 ${gained} 点体力`);
          fired = true;
        }
      }

      // ② 本回合敌弱化未触发 → 战阶结束消除对手回合类效果，消除成功则解除自身全部异常状态
      if (ts.kenzhateClearRoundAtEnd === round && foe && foe.hp > 0) {
        const res = typeof ctx.clearRound === 'function' ? ctx.clearRound(foe) : fallbackClearRound(foe);
        if ((res?.cleared ?? 0) > 0) {
          const hadStatus = (self.statuses?.length ?? 0) > 0;
          clearStatuses(self, ctx);
          ctx.log?.(`${self.name} 战阶结束消除了 ${foe.name} 的回合类效果${hadStatus ? '，并解除自身全部异常状态' : ''}`);
          fired = true;
        }
      }

      return fired;
    },
  },

  specOps: {
    // 692 (意志模组·怒): 受暴击伤害时免伤并直接扣除对手等量体力
    critImmuneReflectDirect: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(_spec, ctx) {
        return applyCritImmuneReflectDirect(
          ctx?.self ?? ctx?.target,
          ctx?.attacker ?? ctx?.foe,
          ctx?.critAmount ?? ctx?.amount,
          ctx?.state ?? null,
          ctx?.log ?? null,
        );
      },
    },

    // 1228 (升变模组·战): 对手用攻技 → 随机给对手 count 种异常，全未触发则消除对手回合类效果
    onFoeAtkRandomStatusOrClear: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER],
      run(spec, ctx) {
        const self = ctx?.self;
        const target = ctx?.target ?? ctx?.foe;
        if (!target || target.hp <= 0) return false;
        const log = ctx.log ?? (() => {});
        const random = ctx.random ?? Math.random;
        const safeCtx = { ...ctx, self, target, foe: target, log, random };
        const count = Math.max(1, spec?.count ?? 2);
        const picks = sampleWithoutReplacement(RANDOM_STATUS_IDS, count, random);
        let anyInflicted = false;
        for (const sid of picks) {
          if (putStatus(safeCtx, 'foe', sid, null)) anyInflicted = true;
        }
        if (!anyInflicted && typeof safeCtx.clearRound === 'function') {
          const res = safeCtx.clearRound(target);
          log(`${self?.name ?? '自身'} 随机异常全部未触发，尝试消除 ${target.name} 回合类效果（消除 ${res?.cleared ?? 0} 个）`);
        }
        return true;
      },
    },
  },

  // 4749 专属 4 项 SE（共享 SE 1508 与 4355 终末大天使共用，不在单精灵插件中注册）
  sideEffects: {
    // 1076 (意志模组·怒 []): 对手不处于能力提升状态时先制+2
    1076: {
      shape: '',
      priority(c) {
        if (!c.target || hasStatUp(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 2;
        return true;
      },
    },

    // 692 (意志模组·怒 [turns]): {0}回合内免疫受到的致命一击伤害并直接扣除对手等量体力
    692: {
      shape: 't',
      label: '免暴反扣',
      after(c, a, h) {
        h.grantTurn(c.self, 692, a[0], { spec: { op: 'critImmuneReflectDirect' } });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合免暴反扣（免疫致命一击伤害并直接扣除对手等量体力）`);
        return true;
      },
    },

    // 1228 (升变模组·战 [turns, count]): {0}回合内对手用攻技随机给对手{1}种异常，全未触发消对手回合
    1228: {
      shape: 'tn',
      label: '受攻控场',
      after(c, a, h) {
        h.grantTurn(c.self, 1228, a[0], { spec: { op: 'onFoeAtkRandomStatusOrClear', count: a[1] } });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合受攻控场（对手使用攻击技能时随机附加 ${a[1]} 种异常，未触发则消回合）`);
        return true;
      },
    },

    // 2220 (灭神协议·袭 []): 将自身攻击和特攻中最高的能力值作为自己的能力值进行攻击
    2220: {
      shape: '',
      power(c) {
        c.useMaxAtk = true;
        return true;
      },
    },
  },
});

registerSpiritPlugin(kenzhate4749, { replace: true });
export default kenzhate4749;
