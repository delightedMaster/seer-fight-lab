/**
 * #4355 终末大天使 (effectIcon:1579) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1579`）：
 *   1. 不处于能力提升状态时 100% 闪避对手攻击（`defendHit`），并触发「诫罚之刻」（每回合限 1 次，敌攻前提前触发，否则战阶末触发）：
 *      吸取对手护盾与护罩（可叠加）；对手有能力提升则令其双防 -2，若对手免弱则改为消强，消强成功令对手当/下回合双攻归 0（`archangel:zeroAtk`）；
 *   2. 体力低于最大体力 1/2 时当回合先制 +2（回合初快照 + `priority`），并触发「宽恕之刻」（每回合限 1 次，敌攻命中提前触发，否则战阶末触发）：
 *      恢复 1/3 最大体力，自身处于异常状态时恢复量翻倍（2/3）并解除疲惫与害怕。
 * - 专属核心技能 SideEffects（3 项）：
 *   - 1791 (终末圣裁): 消除双方护盾并附加护盾值总和 {0}% 百分比伤害，总和 > {1} 则改为 {2}%
 *   - 1792 (圣临巡礼): 造成 {0} 点光·暗影系属性伤害并获得等量不可叠加护盾，自身无护盾时翻倍
 *   - 1793 (终末·时之彼端): 下 {0} 次受到技能伤害高于 {1} 时主动恢复全部体力 (`healFullOnHighSkillDmg`)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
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
  applyTypedSoulDamage,
  STAT_KEYS,
  addStage,
  hasStatUp,
  clearStageSign,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  breakShield,
} from '../effects/ops.mjs';
import { hasLockStatUp, isActiveEffect, consumeEffectCharge } from '../effects/spec-op-handlers.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';

const ARCHANGEL_ID = 4355;

export const ARCHANGEL_1579_ASSUMPTION =
  '终末大天使（1579）：无强100%闪避且触发诫罚之刻（敌攻提前触发）、低半血先制+2且触发宽恕之刻（敌攻命中提前触发）（boss无效）';

function addShieldSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addShield === 'function') return ctx.addShield(fighter, amount);
  fighter.shield = (fighter.shield ?? 0) + amount;
  emitBattleLog(ctx, `${fighter.name} 获得 ${amount} 点护盾（当前 ${fighter.shield}）`);
  return amount;
}

function addBarrierSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addBarrier === 'function') return ctx.addBarrier(fighter, amount);
  fighter.barrier = (fighter.barrier ?? 0) + amount;
  emitBattleLog(ctx, `${fighter.name} 获得 ${amount} 点护罩（当前 ${fighter.barrier}）`);
  return amount;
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

export function isArchangel1579(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'spirit:4355:turnStart')
    || hasTraitOp(f, 'archangelTurnStart')
    || (f.monsterId === ARCHANGEL_ID && f.soul?.id === 'effectIcon:1579' && (f.traits?.length ?? 0) > 0);
}

export function archangelTurnStart(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  ts.archangelLowHpRound = (self.hp * 2 < effectiveMaxHpOf(self)) ? round : -1;
  return true;
}

export function archangelPriority(ctx) {
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const ts = ensureTraitState(self);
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
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isArchangel1579(self)) return false;
  if (!hasStatUp(self)) {
    ctx.dodgePct = Math.max(ctx.dodgePct ?? 0, 100);
    return true;
  }
  return false;
}

/** 诫罚之刻：吸对手护盾/护罩（可叠加）；对手有强化则双防-2，免弱则消强，消强成功则 1 回合对手攻/特攻=0。每回合最多 1 次。 */
export function archangelTriggerJiefa(self, foe, state, ctx, opts = null) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !foe || foe.hp <= 0 || !isArchangel1579(self)) return false;
  if (hasStatUp(self)) return false;
  const ts = ensureTraitState(self);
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
  emitBattleLog(ctx, `${self.name} 触发「诫罚之刻」${stolenSh || stolenBr ? `（夺取护盾 ${stolenSh}、护罩 ${stolenBr}）` : ''}`);

  if (hasStatUp(foe)) {
    const canDropFoe = ctx?.canStage ? ctx.canStage(foe, -2) : true;
    const immuneDown = !canDropFoe
      || Boolean(ctx?.blocksStatDown?.(foe))
      || Boolean(ctx?.blocks?.(foe, 'statDown'))
      || (!ctx?.canStage && (foe.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0)
        && (e.id === 47 || e.spec?.op === 'statDownImmune' || e.spec?.op === 'immuneStatDown')));
    if (immuneDown) {
      const foeUpCnt = STAT_KEYS.filter((k) => (foe.stages?.[k] ?? 0) > 0).length;
      const clearBlocked = Boolean(ctx?.blocksClearStatUp?.(foe))
        || hasLockStatUp(foe)
        || queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, { victim: foe, target: foe, attacker: self, state, log: ctx?.log });
      if (!clearBlocked && clearStageSign(foe, 'up')) {
        if (ctx && foeUpCnt > 0) procStatUpClearedAuras(foe, self, foeUpCnt, ctx);
        const isPreFoeAttack = opts?.fromBattlePhaseEnd === false
          || (opts?.fromBattlePhaseEnd !== true && [1, 2].includes(Number(ctx?.move?.Category)));
        const zeroAtkRound = isPreFoeAttack ? round : round + 1;
        const foeTs = ensureTraitState(foe);
        foeTs['archangel:zeroAtk'] = { k: 'this', a: 1, p: 0, l: 1, b: zeroAtkRound, e: 0 };
        emitBattleLog(ctx, `${self.name}「诫罚之刻」消除 ${foe.name} 能力提升，令其${isPreFoeAttack ? '当回合' : '下回合'}攻击、特攻值变为 0`);
      }
    } else if (canDropFoe) {
      addStage(foe, 'def', -2);
      addStage(foe, 'spDef', -2);
      emitBattleLog(ctx, `${self.name}「诫罚之刻」令 ${foe.name} 双防 -2`);
    }
  }
  return true;
}

/** 宽恕之刻：回 1/3 最大体力；自身有异常则翻倍（2/3）且解除疲惫、害怕。每回合最多 1 次。 */
export function archangelTriggerKuanshu(self, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isArchangel1579(self)) return false;
  const maxHp = effectiveMaxHpOf(self);
  if (!(self.hp * 2 < maxHp)) return false;
  const ts = ensureTraitState(self);
  const round = state?.round ?? 0;
  if (ts.archangelKuanshuRound === round) return false;
  ts.archangelKuanshuRound = round;

  const hasAbnormal = (self.statuses || []).length > 0;
  const amt = Math.floor(maxHp / 3) * (hasAbnormal ? 2 : 1);
  const g = healSafe(ctx, self, amt);
  if (hasAbnormal && Array.isArray(self.statuses)) {
    self.statuses = self.statuses.filter((s) => s.id !== 6 && s.id !== 7); // 疲惫=6, 害怕=7
  }
  emitBattleLog(ctx, `${self.name} 触发「宽恕之刻」，恢复 ${g} 点体力${hasAbnormal ? '并解除疲惫、害怕状态' : ''}`);
  return true;
}

export function archangelBattlePhaseEnd(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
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

/** Effect 1793: next time holder takes skill attack damage > threshold, heal full HP (even saving from lethal!). */
export function tryHandle1793HighSkillDmgHeal(holder, skillDmgAmt, healFn, log) {
  if (!holder || !(skillDmgAmt > 0) || !holder.effects?.length) return false;
  const fx = holder.effects.find((e) => isActiveEffect(e) && e.spec?.op === 'healFullOnHighSkillDmg');
  if (!fx) return false;
  consumeEffectCharge(holder, fx);
  if (skillDmgAmt > (fx.spec.threshold ?? 777)) {
    const healed = healFn ? healFn(holder, holder.maxHp, { allowZeroHp: true }) : 0;
    if (healed > 0) {
      log?.(`${holder.name} 受到高于 ${fx.spec.threshold} 的技能伤害，触发「终末·时之彼端」主动恢复全部体力（+${healed}）`);
      return true;
    }
  }
  return false;
}

// ==================== Plugin Definition ====================

export const zhongmodatianshi4355 = defineSpirit({
  id: ARCHANGEL_ID,
  slug: 'zhongmodatianshi',
  name: '终末大天使',
  soulId: 'effectIcon:1579',
  coreMoveIds: [35796, 27925, 27926, 35794, 35797],
  soulTextIncludes: ['诫罚之刻', '宽恕之刻'],
  families: ['meta-archangel-4355'],
  assumptions: [ARCHANGEL_1579_ASSUMPTION],

  state: {
    stay: ['archangel:zeroAtk'],
  },

  rules: {
    [RULE_CHANNELS.ON_BEFORE_HIT_CHECK]: {
      priority: 20,
      fn: ({ target, self, move, state, preDefCtx }) => {
        if (![1, 2].includes(Number(move?.Category))) return false;
        return archangelTriggerJiefa(target, self, state, preDefCtx);
      },
    },
    [RULE_CHANNELS.ON_ATTACK_HIT_PRE_DAMAGE]: {
      priority: 20,
      fn: ({ target, state, onHitDefCtx }) => archangelTriggerKuanshu(target, state, onHitDefCtx),
    },
    [RULE_CHANNELS.ATTACK_STAT_OVERRIDE]: {
      priority: 20,
      fn: ({ fighter, state }) => (archangelHasZeroAtk(fighter, state) ? 0 : undefined),
    },
    [RULE_CHANNELS.ON_RED_DAMAGE_COMMITTED]: {
      priority: 10,
      fn: ({ target, effectivePipeAmt, heal, log }) => {
        if (!(effectivePipeAmt > 0)) return false;
        return tryHandle1793HighSkillDmgHeal(target, effectivePipeAmt, heal, log);
      },
    },
  },

  timings: {
    turnStart(ctx) {
      return archangelTurnStart(ctx);
    },
    priority(ctx) {
      return archangelPriority(ctx);
    },
    defendHit(ctx) {
      return archangelDefendHit(ctx);
    },
    battlePhaseEnd(ctx) {
      return archangelBattlePhaseEnd(ctx);
    },
  },

  sideEffects: {
    // 1791: 消除双方护盾并附加护盾值{0}%的百分比伤害，若护盾值总和超过{1}点则转变为附加护盾值{2}%的百分比伤害 (35794: [50,600,100])
    1791: {
      shape: 'pnp',
      label: '消双方护盾并附加百分比伤害',
      skillEffect(c, a) {
        if (!c.self || !c.target) return false;
        const [basePct, threshold, highPct] = a;
        const total = (c.self.shield ?? 0) + (c.target.shield ?? 0);
        breakShield(c.self, c.target, c);
        breakShield(c.target, c.self, c);
        if (total <= 0 || c.target.hp <= 0) return total > 0;
        const pct = total > threshold ? highPct : basePct;
        const amt = Math.floor((total * pct) / 100);
        const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
        c.log?.(`${c.self.name} 消除双方共 ${total} 点护盾，附加 ${dealt} 点百分比伤害（${pct}%）`);
        return true;
      },
    },

    // 1792: 使对手直接受到{0}点光·暗影系伤害并获得等量护盾（不可叠加），若自身没有护盾则效果翻倍 (27925: [150])
    1792: {
      shape: 'n',
      label: '光暗影系属伤并获不可叠加护盾',
      after(c, a) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const noShield = (c.self.shield ?? 0) <= 0;
        const baseVal = noShield ? a[0] * 2 : a[0];
        applyTypedSoulDamage(c, c.target, baseVal, 69, '圣临巡礼');
        if (c.self.hp > 0 && !queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter: c.self })) {
          if ((c.self.shield ?? 0) < baseVal) {
            c.self.shield = baseVal;
            c.log?.(`${c.self.name} 获得 ${baseVal} 点护盾（不可叠加）`);
          }
        }
        return true;
      },
    },

    // 1793: 下{0}次受到技能伤害时，若伤害高于{1}，则自身主动恢复全部体力 (35796: [1,777])
    1793: {
      shape: 'nn',
      label: '受高额技能伤害时主动回满体力',
      after(c, a, h) {
        if (!c.self) return false;
        grantTurnSafe(h, c.self, 1793, null, {
          countBased: true,
          hits: a[0],
          spec: { op: 'healFullOnHighSkillDmg', left: a[0], threshold: a[1] },
        });
        c.log?.(`${c.self.name} 下 ${a[0]} 次受到高于 ${a[1]} 的技能伤害时恢复全部体力`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(zhongmodatianshi4355, { replace: true });
export default zhongmodatianshi4355;
