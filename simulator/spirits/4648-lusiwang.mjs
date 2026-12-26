/**
 * #4648 星光·鲁斯王 (effectIcon:1848) — Single-file autonomous spirit plugin.
 *
 * - 魂印（boss 有效，`effectIcon:1848`）：
 *   1. 自身所有技能必定打出致命一击（`passives: [{ op: 'mustCrit', chancePercent: 100 }]`）；
 *   2. 自身为对手天敌时登场、以及每次使用攻击技能后（含未命中，`ON_SKILL_USED_FINALLY`），为对手附加 3 回合「星海之浸」
 *      （属性技能无效 `BLOCKS_STATUS_SKILL_PRE_HIT`；受攻击伤害后附加 50% 百分比伤，草系攻击改为 100% 真伤并爆裂消失）；
 *   3. 100 级每场限 1 次致死复活（`LETHAL_SURVIVE`）：消除对手能力提升与回合类效果，回满体力与 PP 并获得等量最大体力护盾与护罩。
 * - 专属核心技能 SideEffects（6 项）：
 *   - 1897 (星光·闪击):     消强成功令对手 {0} 回合攻伤不超过 {1} 点（`SKILL_DAMAGE_CAP`）；无强则 {2} 回合减疗 {3}%
 *   - 929  (星光·克制):     反弹 {0} 倍伤害并恢复等量体力
 *   - 1166 (浪涌·星光):     解除自身能力下降，成功则下 {0} 回合先制 +{1}
 *   - 1172 (星光·浪打千击): {0} 回合做 {1}~{2} 次攻击，每段 {3}% 概率强化 6 维向量
 *   - 2179 (星光·浪打千击): 对手处于星火之灼时攻伤 +{0}%，低血翻倍
 *   - 1206 (星光·浪打千击): 附加自身最大体力 {0}% 百分比伤害，每次使用 +{1}%，最高 {2}%
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  fighterSide,
  isApprox,
  emitBattleLog,
  hasTraitOp,
  getSelf,
  getFoe,
  effectiveMaxHpOf,
  calcTypeEffectiveness,
  STAT_KEYS,
  addStage,
  hasStatUp,
  clearStageSign,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  applyChanneledDamage,
  clearFoeStatUps,
  fastGetMoveById,
  typeComponents,
} from '../effects/ops.mjs';
import { hasLockStatUp, hasLockStatDown, isActiveEffect } from '../effects/spec-op-handlers.mjs';

const LUSIWANG_ID = 4648;

export const LUSIWANG_1848_ASSUMPTION =
  '星光·鲁斯王（1848）：全技能必爆、天敌登场/攻击后附3回合星海之浸、100级限1次致死满血满PP双100%盾罩复活（boss有效）';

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

export function isLusiwang1848(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'spirit:4648:onEntry')
    || hasTraitOp(f, 'lusiwangOnEntry')
    || (f.monsterId === LUSIWANG_ID && f.soul?.id === 'effectIcon:1848' && (f.traits?.length ?? 0) > 0);
}

export function hasStarSeaMark(f) {
  const rec = f?.traitState?.['lusiwang:starSea'];
  return Boolean(rec && rec.a === 1 && rec.l > 0);
}

export function applyStarSeaMark(target, state, log, turns = 3) {
  if (!target || target.hp <= 0) return false;
  const ts = ensureTraitState(target);
  ts['lusiwang:starSea'] = { k: 'turns', a: 1, p: 0, l: turns, b: state?.round ?? 0, e: 0 };
  emitBattleLog(log, `${target.name} 被附加了 ${turns} 回合「星海之浸」`);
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
    const td = damage(target, dealt, { channel: 'trueDamage', source: attacker });
    emitBattleLog(log, `${target.name} 的「星海之浸」爆裂消失，额外受到 ${td} 点真实伤害`);
    return td;
  }
  const pctAmt = Math.floor(dealt * 0.5);
  if (pctAmt <= 0) return 0;
  const pd = damage(target, pctAmt, { channel: 'percent', source: attacker });
  emitBattleLog(log, `${target.name} 受「星海之浸」影响，额外受到 ${pd} 点百分比伤害`);
  return pd;
}

/** 每场限 1 次（100 级）：受到致死伤害时清对手强化与回合类、回满血与 PP、获得等量最大体力护盾与护罩。 */
export function lusiwangTryLethalRevive(f, state, log, clearRoundFn, data = null) {
  if (!f || f.hp > 0 || !isLusiwang1848(f)) return false;
  if ((f.level ?? 100) !== 100) return false;
  const ts = ensureTraitState(f);
  if (ts.lusiwangReviveUsed) return false;
  ts.lusiwangReviveUsed = true;

  const mySide = fighterSide(state, f);
  const foe = mySide >= 0 ? state.fighters?.[1 - mySide] : null;
  if (foe && foe.hp > 0) {
    const clearBlocked = hasLockStatUp(foe)
      || queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, { victim: foe, target: foe, attacker: f, state, log });
    if (!clearBlocked) {
      clearStageSign(foe, 'up');
    }
    clearRoundFn?.(foe);
  }
  const fullHp = f.maxHp ?? effectiveMaxHpOf(f);
  f.hp = fullHp;
  restoreAllPpFast(f, data ?? state?.data ?? null);
  f.shield = (f.shield ?? 0) + fullHp;
  f.barrier = (f.barrier ?? 0) + fullHp;
  emitBattleLog(log, `${f.name} 触发魂印免死复活！消除对手强化与回合类效果，回满体力与 PP 并获得 ${fullHp} 点护盾与护罩`);
  return true;
}

/** Effect 1897: turn-based foe attack damage cap (non-charge, lasts N turns). */
export function foeAtkTurnCap(attacker) {
  let cap = null;
  for (const fx of attacker?.effects || []) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'foeAtkTurnCap') continue;
    const v = fx.spec.cap;
    if (v != null && (cap == null || v < cap)) cap = v;
  }
  return cap;
}

// ==================== Plugin Definition ====================

export const lusiwang4648 = defineSpirit({
  id: LUSIWANG_ID,
  slug: 'lusiwang',
  name: '星光·鲁斯王',
  soulId: 'effectIcon:1848',
  coreMoveIds: [37383, 28738, 10020, 37387, 37381, 28737, 37385],
  soulTextIncludes: ['星海之浸', '自身所有技能必定打出致命一击'],
  families: ['meta-lusiwang-4648'],
  assumptions: [LUSIWANG_1848_ASSUMPTION],
  passives: [{ op: 'mustCrit', chancePercent: 100 }],

  observe(f, _ctx, out) {
    out.reviveAvailable = f.traitState?.lusiwangReviveUsed ? 0 : 1;
    out.reflectActive = f.traitState?.['lusiwang:starSea']?.a === 1 ? 0.5 : 0;
  },

  state: {
    stay: ['lusiwang:starSea'],
  },

  rules: {
    [RULE_CHANNELS.LETHAL_SURVIVE]: {
      priority: 40,
      fn: ({ fighter, state, log, clearRound, data }) =>
        lusiwangTryLethalRevive(fighter, state, log, clearRound, data),
    },
    // 星海之浸：持有者属性技能无效
    [RULE_CHANNELS.BLOCKS_STATUS_SKILL_PRE_HIT]: {
      priority: 20,
      fn: ({ attacker, log }) => {
        if (!hasStarSeaMark(attacker)) return false;
        log?.(`${attacker.name} 受「星海之浸」影响，属性技能无效`);
        return true;
      },
    },
    // SE#1897 星光·闪击：回合型攻击伤害上限（可被无视伤害限制穿透）
    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 115,
      fn: ({ attacker, channel, amount, ignoreDamageCap, log }) => {
        if (channel !== 'attack' && channel !== 'red') return null;
        const cap = foeAtkTurnCap(attacker);
        if (cap == null) return null;
        if (!ignoreDamageCap && amount > cap) {
          log?.(`${attacker.name} 受「星光·闪击」限伤，本次攻击伤害不超过 ${cap} 点`);
        }
        return { cap, capPresent: true };
      },
    },
    // 每次使用攻击技能后（含未命中）附加 3 回合星海之浸
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 60,
      fn: ({ state, self, target, move, log }) => {
        if (self?.hp > 0 && target?.hp > 0 && [1, 2].includes(Number(move?.Category))) {
          return lusiwangAfterAttackAttempt(self, target, move, state, log);
        }
        return false;
      },
    },
    // 星海之浸受攻伤害反制（50% 百分比伤，草系攻击改为 100% 真伤并爆裂消失）
    [RULE_CHANNELS.ON_RED_DAMAGE_COMMITTED]: {
      priority: 20,
      fn: ({ self, target, dealt, state, data, damage, log }) => {
        if (!(dealt > 0)) return false;
        return procStarSeaOnAttackDamage(self, target, dealt, state, data, damage, log);
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      return lusiwangOnEntry(ctx);
    },
    onEntry(ctx) {
      return lusiwangOnEntry(ctx);
    },
  },

  sideEffects: {
    // 1897: 消除对手能力提升状态，消除成功则{0}回合内对手造成的攻击伤害不超过{1}点，若对手不处于能力提升状态则{2}回合内对手所有体力恢复效果减少{3}% (37383: [2,200,2,50])
    1897: {
      shape: 'tntp',
      label: '消强限伤或无强减疗',
      skillEffect(c, a, h) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const [capTurns, capAmt, healTurns, healPct] = a;
        if (hasStatUp(c.target)) {
          if (clearFoeStatUps(c, c.target).changed) {
            grantTurnSafe(h, c.target, 1897, capTurns, {
              bind: 'foe',
              spec: { op: 'foeAtkTurnCap', cap: capAmt },
            });
            c.log?.(`${c.self.name} 消除 ${c.target.name} 能力提升，${capTurns} 回合内其攻击伤害不超过 ${capAmt} 点`);
            return true;
          }
          return false;
        }
        grantTurnSafe(h, c.target, 1897, healTurns, {
          bind: 'foe',
          spec: { op: 'healReduce', pct: healPct },
        });
        c.log?.(`${c.target.name} 不处于能力提升状态，${healTurns} 回合内所有体力恢复效果减少 ${healPct}%`);
        return true;
      },
    },

    // 929: 反弹{0}倍的伤害给对手并使自身恢复等量体力 (37385: [2])
    929: {
      shape: 'n',
      label: '克制反弹并恢复等量体力',
      after(c) {
        if (!c.self || c.self.hp <= 0) return false;
        const dealt = c.dealt ?? 0;
        if (dealt > 0 && typeof c.heal === 'function') {
          const g = c.heal(c.self, dealt);
          c.log?.(`${c.self.name}「星光·克制」恢复 ${g} 点体力`);
          return g > 0;
        }
        return false;
      },
    },

    // 1166: 解除自身能力下降效果，解除成功则下{0}回合先制+{1} (28737: [2,2])
    1166: {
      shape: 'tn',
      label: '解弱成功下N回合先制提升',
      after(c, a, h) {
        if (!c.self || hasLockStatDown(c.self)) return false;
        if (!clearStageSign(c.self, 'down')) return false;
        if (h?.delayedAura) {
          h.delayedAura(c, 1166, a[0], { op: 'priority', a: a[1] }, c.self);
        } else {
          grantTurnSafe(h, c.self, 1166, a[0], { delay: true, spec: { op: 'priority', a: a[1] } });
        }
        c.log?.(`${c.self.name} 解除自身能力下降，下 ${a[0]} 回合先制 +${a[1]}`);
        return true;
      },
    },

    // 1172: {0}回合做{1}~{2}次攻击，每次攻击都有{3}%的概率令自身能力变化（args[4..9] 6维掩码）(37381: [1,5,10,20,1,0,0,0,1,1])
    1172: {
      shape: 'nnncvvvvvv',
      hooks: ['hitCount', 'afterAttack'],
      label: '多段连击每段概率强化',
      hitCount(args, rand) {
        const minH = args[1] ?? 5;
        const maxH = args[2] ?? 10;
        const r = typeof rand === 'function' ? rand() : Math.random();
        return minH + Math.floor(r * (maxH - minH + 1));
      },
      apply(c, a) {
        if (c.hook !== 'afterAttack' || c.hit === false || !c.self || c.self.hp <= 0) return false;
        const hits = c.hitCount ?? c.strike?.hitCount ?? a[1] ?? 5;
        const chance = a[3] ?? 20;
        const vec = a.slice(4, 10);
        let procs = 0;
        for (let k = 0; k < hits; k++) {
          const r = typeof c.random === 'function' ? c.random() * 100 : Math.random() * 100;
          if (r < chance) procs++;
        }
        if (procs <= 0) return false;
        for (let idx = 0; idx < STAT_KEYS.length; idx++) {
          const step = vec[idx] ?? 0;
          if (step !== 0) addStage(c.self, STAT_KEYS[idx], step * procs);
        }
        c.log?.(`${c.self.name}「星光·浪打千击」连击 ${hits} 次触发 ${procs} 次能力强化`);
        return true;
      },
    },

    // 2179: 对手处于星火之灼时造成的攻击伤害提升{0}%，若自身体力低于对手则效果翻倍 (37381: [75])
    2179: {
      shape: 'p',
      label: '敌处星火之灼时增伤',
      outgoing(c, a) {
        const hasStarFire = c.target?.traitState?.['chiyan:starFire']?.a === 1
          || (c.target?.effects || []).some((e) => isActiveEffect(e) && e.spec?.op === 'starFire');
        if (!hasStarFire) return false;
        const pct = (c.self?.hp ?? 0) < (c.target?.hp ?? 0) ? a[0] * 2 : a[0];
        return applyOutgoingAmp(c, pct);
      },
    },

    // 1206: 附加自身最大体力{0}%的百分比伤害，每次使用增加{1}%，最高{2}% (37381: [20,10,40])
    1206: {
      shape: 'ppp',
      label: '递增自身最大体力百分比伤害',
      after(c, a) {
        if (c.hit === false || !c.self || !c.target || c.target.hp <= 0) return false;
        const [basePct, stepPct, maxPct] = a;
        const ts = ensureTraitState(c.self);
        const key = `streak1206:${c.move?.ID ?? 1206}`;
        const used = ts[key] ?? 0;
        const pct = Math.min(maxPct, basePct + used * stepPct);
        ts[key] = used + 1;
        const amt = Math.floor((effectiveMaxHpOf(c.self) * pct) / 100);
        if (!(amt > 0)) return false;
        const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
        c.log?.(`${c.self.name} 附加自身最大体力 ${pct}% 的百分比伤害（${dealt} 点）`);
        return dealt > 0;
      },
    },
  },
});

registerSpiritPlugin(lusiwang4648, { replace: true });
export default lusiwang4648;
