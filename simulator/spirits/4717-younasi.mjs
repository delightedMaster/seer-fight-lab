/**
 * #4717 原始黑洞·尤纳斯 (effectIcon:1919) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-younasi-4717`）：
 *   1. 未破功前常驻免疫对手的攻击技能（可被无视攻击免疫/穿盔穿透），且每回合开始时提升 1% 体力上限（同步增加等量当前体力）；
 *   2. 仅当自身首次受到**技能伤害**（即攻击技能红伤，不含固伤/真伤/百分比粉伤；实机 Loss #4 match_20261213_193727_08 T08-T27 证实），
 *      或回合开始时自身体力上限不低于己方所有存活精灵体力上限之和的一半时，本场战斗永久失去上述效果且每回合开始时减少 10% 体力上限。
 * - 专属核心技能 SideEffects (SE #2240 在 Batch 11A 注册):
 *   - 1209: 消除双方能力上升、下降状态，消除成功则附加消除总段数 × {0} 固定伤害
 *   - 2253: 附加双方体力值之差 {0}% 的 {1} 系属性伤害
 *   - 2034: 消除对手回合类效果，消除成功则 {0}% 令对手 {1}，未触发则 {2} 回合内自身受到的攻击伤害减少 {3}%
 *   - 2254: 消耗自身体力上限的 {0}%，每消耗 {1} 点本场战斗自身造成的攻击伤害提升 {2}%
 *   - 1960: 击败对手则令自身 {0} 回合内的能力提升状态无法被消除或吸取
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  hasTraitOp,
  calcTypeEffectiveness,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  applyChanneledDamage,
} from '../effects/ops.mjs';
import { clearStagesDetailed } from '../kernel/stage-pipeline.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

const eng = (idx) => engineStatusFromClient(idx);

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (state.fighters?.[0] === fighter) return 0;
  if (state.fighters?.[1] === fighter) return 1;
  if (state.teams?.[0]?.includes(fighter)) return 0;
  if (state.teams?.[1]?.includes(fighter)) return 1;
  return -1;
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safeRollStatusChance(c, baseChance, opts) {
  return rollStatusChance(safeStatusCtx(c), baseChance, opts);
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function applyChanneledDamageSafe(c, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof c?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof c.applyPink === 'function') && (!needTrue || typeof c.applyTrue === 'function')) {
      return applyChanneledDamage(c, target, amt, channel);
    }
    return c.damage(target, amt, { channel, source: c.self });
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function clearBothStageSignsAndCount(fighter, c, { isFoe = false } = {}) {
  if (!fighter?.stages) return { totalStages: 0, upKeys: 0 };
  const blockUp = Boolean(isFoe && c?.blocksClearStatUp?.(fighter));
  const res = clearStagesDetailed(fighter, blockUp ? 'down' : 'both');
  let upKeys = 0;
  for (const val of Object.values(res.clearedMap || {})) {
    if (val > 0) upKeys += 1;
  }
  return { totalStages: res.totalStages ?? 0, upKeys };
}

function clearFoeRoundEffects(c) {
  const target = c?.target;
  if (!target) return { cleared: false, blocked: false, count: 0 };
  if (typeof c.clearRound === 'function') {
    const res = c.clearRound(target);
    if (typeof res === 'boolean') {
      return { cleared: res, blocked: false, count: res ? 1 : 0 };
    }
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    if (blocked) c.log?.(`${target.name} 的回合类效果受保护，消除失败`);
    else if (count > 0) c.log?.(`${target.name} 的 ${count} 个回合类效果被消除`);
    else c.log?.(`${target.name} 没有可消除的回合类效果`);
    return { cleared: !blocked && count > 0, blocked, count };
  }
  const keep = [];
  let removed = 0;
  for (const e of target.effects || []) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null) {
      removed += 1;
    } else {
      keep.push(e);
    }
  }
  if (removed > 0) {
    target.effects = keep;
    c.log?.(`${target.name} 的 ${removed} 个回合类效果被消除`);
  }
  return { cleared: removed > 0, blocked: false, count: removed };
}

// ==================== Exported Helpers ====================

export function isYounasiFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:4717:turnStart')
    || hasTraitOp(fighter, 'younasiTurnStart')
    || (fighter?.monsterId === 4717 && fighter?.soul?.id === 'effectIcon:1919');
}

export function younasiIsAttackImmune(fighter, state = null) {
  return Boolean(
    isYounasiFighter(fighter)
    && isPvpBattle(state)
    && !fighter.traitState?.younasiBroken,
  );
}

export function younasiOnSkillDamaged(fighter, amount, state = null, log = null) {
  if (isYounasiFighter(fighter) && isPvpBattle(state) && !fighter.traitState?.younasiBroken && amount > 0) {
    ensureTraitState(fighter).younasiBroken = true;
    log?.('原始黑洞·尤纳斯 受到技能伤害，攻击免疫失效');
    return true;
  }
  return false;
}

/** Effect 2254: cumulative permanent outgoing attack damage multiplier from max-HP sacrifice. */
export function younasi2254OutgoingMul(attacker) {
  const pct = attacker?.traitState?.younasi2254AmpPct ?? 0;
  return pct > 0 ? 1 + pct / 100 : 1;
}

// ==================== Plugin Definition ====================

export const younasi4717 = defineSpirit({
  id: 4717,
  slug: 'younasi',
  name: '原始黑洞·尤纳斯',
  soulId: 'effectIcon:1919',
  coreMoveIds: [37749, 28941, 37751, 28942, 37752],
  soulTextIncludes: ['免疫对手的攻击技能', '提升1%的体力上限', '减少自身10%的体力上限'],
  families: ['meta-younasi-4717'],
  assumptions: [
    '原始黑洞·尤纳斯（1919）：免疫对手攻击技能与体力上限增减相关魂印（boss无效）',
  ],

  rules: {
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 30,
      fn: ({ attacker, self, strike, applyOutgoingAmp }) => {
        const actor = attacker ?? self;
        const pct = actor?.traitState?.younasi2254AmpPct ?? 0;
        if (pct > 0 && strike && typeof applyOutgoingAmp === 'function') {
          applyOutgoingAmp(strike, pct);
          return true;
        }
        return false;
      },
    },
    [RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT]: {
      priority: 45,
      fn: ({ target }) => {
        if (!target?.effects?.length) return 0;
        let sum = 0;
        for (const e of target.effects) {
          if (e && !e.delay && (e.turns == null || e.turns > 0) && e.id === 2034 && e.spec?.op === 'reduceAddPct' && e.spec.pct > 0) {
            sum += e.spec.pct;
          }
        }
        return sum;
      },
    },
    [RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE]: {
      priority: 20,
      fn: ({ target, attacker, state, log }) => {
        if (!younasiIsAttackImmune(target, state)) return false;
        log?.(`${target.name} 魂印生效，免疫了 ${attacker.name} 的攻击技能`);
        return true;
      },
    },
    // 属性技能伤害（channel === 'attribute'，如 SE#2253）亦属技能伤害，触发破功
    [RULE_CHANNELS.ON_ATTRIBUTE_DAMAGE_TAKEN]: {
      priority: 50,
      fn: ({ fighter, amount, state, log }) => {
        if (!fighter || !isPvpBattle(state) || !isYounasiFighter(fighter)) return false;
        return younasiOnSkillDamaged(fighter, amount ?? 0, state, log);
      },
    },
  },

  timings: {
    turnStart(ctx) {
      const { self } = ctx;
      if (!self || !isPvpBattle(ctx)) return false;
      if (ctx.approx || ctx.isApprox || ctx.isApproximate || ctx.preview) return false;
      const ts = ensureTraitState(self);
      if (!ts.younasiBroken) {
        const side = findSide(ctx.state, self);
        const team = side >= 0 ? ctx.state?.teams?.[side] : undefined;
        let teamTotal;
        if (Array.isArray(team)) {
          teamTotal = team.filter((m) => m && m.hp > 0).reduce((sum, m) => sum + (m.maxHp ?? 0), 0);
        } else {
          teamTotal = self.maxHp ?? 0;
        }
        if ((self.maxHp ?? 0) * 2 >= teamTotal) ts.younasiBroken = true;
      }
      if (!ts.younasiBroken) {
        const gain = Math.max(1, Math.floor((self.maxHp ?? 0) * 0.01));
        self.maxHp = (self.maxHp ?? 0) + gain;
        self.hp = (self.hp ?? 0) + gain;
      } else {
        const loss = Math.max(1, Math.floor((self.maxHp ?? 0) * 0.1));
        self.maxHp = Math.max(1, (self.maxHp ?? 1) - loss);
        self.hp = Math.min(self.hp ?? self.maxHp, self.maxHp);
      }
      return true;
    },

    // 仅攻击技能红伤（dealt > 0）触发破功；固伤/真伤/百分比粉伤不会触发 onDamaged，故不破功
    onDamaged(ctx) {
      const { self } = ctx;
      if (!self || !isPvpBattle(ctx)) return false;
      const cat = Number(ctx.move?.Category ?? 1);
      if (cat !== 1 && cat !== 2) return false;
      return younasiOnSkillDamaged(self, ctx.dealt ?? 0, ctx.state, ctx.log);
    },
  },

  sideEffects: {
    // 1209: 消除双方能力上升、下降状态，消除成功则附加消除总段数乘以{0}的固定伤害（skillEffect + 锁强/锁弱/免消强守卫）
    1209: {
      shape: 'n',
      label: '消双方能力按段数固伤',
      skillEffect(c, a) {
        const [perStage] = a;
        const selfRes = clearBothStageSignsAndCount(c.self, c, { isFoe: false });
        const foeRes = clearBothStageSignsAndCount(c.target, c, { isFoe: true });
        if (foeRes.upKeys > 0 && c.target) {
          procStatUpClearedAuras(c.target, c.self, foeRes.upKeys, safeStatusCtx(c));
        }
        const totalStages = selfRes.totalStages + foeRes.totalStages;
        if (totalStages <= 0) return false;
        const dmg = totalStages * perStage;
        let dealt = 0;
        if (dmg > 0 && c.target && c.target.hp > 0) {
          dealt = applyChanneledDamageSafe(c, c.target, dmg, 'fixed');
        }
        c.log?.(`${c.self.name} 清除双方共 ${totalStages} 段能力变化，对 ${c.target?.name ?? '对手'} 附加 ${dealt} 点固定伤害`);
        return true;
      },
    },

    // 2253: 附加双方体力值之差{0}%的{1}系伤害
    2253: {
      shape: 'pn',
      label: '双方体力差系别固伤',
      after(c, a) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const [pct, typeId] = a;
        const diff = Math.abs((c.self.hp ?? 0) - (c.target.hp ?? 0));
        if (diff <= 0) return false;
        const foeType = c.target.type ?? c.target.typeId;
        const mult = calcTypeEffectiveness(typeId, foeType, c.data ?? c.state?.data, c);
        const dmg = Math.floor(diff * (pct / 100) * mult);
        if (dmg <= 0) return false;
        const dealt = applyChanneledDamageSafe(c, c.target, dmg, 'attribute');
        c.log?.(`${c.self.name} 附加双方体力差 ${diff} × ${pct}% × 克制 ${mult} = ${dealt} 点属性伤害`);
        return true;
      },
    },

    // 2034: 消除对手回合类效果，消除成功则{0}%令对手{1}，未触发则{2}回合内自身受到的攻击伤害减少{3}%
    2034: {
      shape: 'cDtp',
      label: '消回合概率异常否则受攻减伤',
      skillEffect(c, a, h) {
        const [chance, st, turns, reducePct] = a;
        const { cleared } = clearFoeRoundEffects(c);
        if (!cleared) return false;
        let inflicted = false;
        if (cleared && c.target && c.target.hp > 0) {
          const sid = eng(st);
          if (sid != null && safeRollStatusChance(c, chance)) {
            inflicted = safePutStatus(c, 'foe', sid, null);
          }
        }
        if (cleared && inflicted) return true;
        h.grantTurn(c.self, 2034, turns, {
          bind: 'self',
          spec: { op: 'reduceAddPct', pct: reducePct },
        });
        c.log?.(`${c.self.name} 异常未触发，${turns} 回合内自身受到的攻击伤害减少 ${reducePct}%`);
        return true;
      },
    },

    // 2254: 消耗自身体力上限的{0}%，每消耗{1}点本场战斗自身造成的攻击伤害提升{2}%
    2254: {
      shape: 'pnp',
      label: '耗体力上限永久增伤',
      after(c, a) {
        if (!c.self || c.self.hp <= 0) return false;
        const [consumePct, perHp, ampPct] = a;
        const loss = Math.max(1, Math.floor((c.self.maxHp * consumePct) / 100));
        c.self.maxHp = Math.max(1, c.self.maxHp - loss);
        c.self.hp = Math.min(c.self.hp, c.self.maxHp);
        const gainPct = Math.floor(loss / Math.max(1, perHp)) * ampPct;
        const ts = ensureTraitState(c.self);
        ts.younasi2254AmpPct = (ts.younasi2254AmpPct ?? 0) + gainPct;
        c.log?.(`${c.self.name} 消耗 ${loss} 点体力上限（当前上限 ${c.self.maxHp}），本场战斗攻击伤害提升 +${gainPct}%（累计 +${ts.younasi2254AmpPct}%）`);
        return true;
      },
    },

    // 1960: 击败对手则令自身{0}回合内的能力提升状态无法被消除或吸取
    1960: {
      shape: 't',
      label: '击败锁定能力提升',
      after(c, a, h) {
        if (!isKo(c) || !c.self || c.self.hp <= 0) return false;
        const [turns] = a;
        h.grantTurn(c.self, 1960, turns, {
          bind: 'self',
          spec: { op: 'lockStatUp' },
        });
        c.log?.(`${c.self.name} 击败对手，${turns} 回合内自身能力提升状态无法被消除或吸取`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(younasi4717);
