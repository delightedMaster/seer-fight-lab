/**
 * #4163 逆魂·佩特菲德 (effectIcon:1690) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 登场时自身防御、特防 +1；
 *   2. 能力提升被消除或吸取时 100% 令对手石化 (9)，未触发则消除对手回合类效果并获得 1/3 最大体力护盾；
 *   3. 使用攻击技能后：拥有护盾时吸取等同护盾值 70% 体力并 70% 令对手石化，未触发则全属性 +1；
 *      随后附加自身能力提升总段数 × 30 固定伤害；
 *   4. 战斗阶段末若自身不处于能力提升状态则解除自身异常状态。
 * - 专属核心技能 SideEffects:
 *   - 1641: 自身处于能力提升状态时造成伤害的 {0}% 恢复自身体力，当前体力低于 1/{1} 时附加等量百分比伤害
 *   - 1449: {0} 回合内对手无法通过自身技能恢复体力且受到原恢复量 1/{1} 的百分比伤害 (`healBlockPunish`)
 *   - 1617: {0} 回合内受到攻击后 {1}% 使对手 {2}，未触发则自身全属性 +{3} (`onHitStatusOrAllUp`)
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  runRegisteredSpecOp,
  isPvpBattle,
  hasTraitOp,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  hasStatUp,
} from '../effects/ops.mjs';
import {
  applyStatusResult,
  engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

const eng = (idx) => engineStatusFromClient(idx);

export function isPeiteAwakened(fighter) {
  return hasTraitOp(fighter, 'spirit:4163:onEntry')
    || hasTraitOp(fighter, 'peiteOnEntry')
    || (fighter?.monsterId === 4163 && fighter?.soul?.id === 'effectIcon:1690');
}

function inflictStatus(victim, source, statusId, ctx, turns = null) {
  if (!victim || victim.hp <= 0 || statusId == null) return false;
  if (ctx?.blocksStatus?.(victim, statusId)) return false;
  return applyStatusResult(victim, statusId, turns, ctx?.log, source, ctx?.random)?.succeeded ?? false;
}

function isAttackSkill(ctx) {
  if (ctx?.isAttack === true || ctx?.isAttackSkill === true || ctx?.attackSkill === true) return true;
  if (ctx?.isAttack === false || ctx?.isAttackSkill === false || ctx?.attackSkill === false) return false;
  const s = ctx?.skill ?? ctx?.move ?? ctx?.currentSkill ?? ctx?.currentMove
    ?? ctx?.usedSkill ?? ctx?.usedMove ?? ctx?.action?.skill ?? ctx?.action?.move ?? null;
  if (!s || typeof s !== 'object') return true;
  const cat = s.category ?? s.Category ?? s.cat ?? s.skillCategory
    ?? ctx?.skillCategory ?? ctx?.category ?? ctx?.Category ?? null;
  if (cat == null) return true;
  if (typeof cat === 'string') {
    const c = cat.trim().toLowerCase();
    if (c === 'physical' || c === 'special' || c === 'attack' || c === '1' || c === '2') return true;
    if (c === 'status' || c === '0' || c === '3' || c === '4' || c === 'other') return false;
    const n = Number(c);
    if (!Number.isNaN(n)) return n === 1 || n === 2;
    return true;
  }
  return cat === 1 || cat === 2;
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

function skillHealSafe(h, c, fighter, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || amt <= 0) return 0;
  if (h?.skillHeal) return h.skillHeal(c, fighter, amt);
  if (queryRuleAny(RULE_CHANNELS.GLOBAL_EFFECT_SILENCE, { state: c?.state })) {
    c?.log?.(`${fighter.name} 处于「四杀鬼囹」，无法恢复体力`);
    return 0;
  }
  const punishFx = (fighter.effects || []).find(
    (e) => e && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healBlockPunish',
  );
  if (punishFx) {
    runRegisteredSpecOp(punishFx.spec, { ...(c || {}), self: fighter, fighter, amount: amt });
    c?.log?.(`${fighter.name} 无法通过自身技能恢复体力`);
    return 0;
  }
  const blocked = (fighter.effects || []).some(
    (e) => e && !e.delay && (e.turns == null || e.turns > 0)
      && (e.spec?.op === 'healBlock' || (e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) >= 100)),
  ) || queryRuleAny(RULE_CHANNELS.BLOCKS_SKILL_HEAL, { fighter, ctx: c });
  if (blocked) {
    c?.log?.(`${fighter.name} 无法通过自身技能恢复体力`);
    return 0;
  }
  if (typeof c?.heal === 'function') return c.heal(fighter, amt);
  const cap = effectiveMaxHpOf(fighter) ?? fighter.maxHp ?? fighter.hp;
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + amt);
  return Math.max(0, fighter.hp - before);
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

export function peiteOnStatUpClearedOrStolen(victim, attacker, clearedCount, ctx) {
  if (!isPeiteAwakened(victim) || !isPvpBattle(ctx) || !(clearedCount > 0)
    || victim.hp <= 0 || !attacker || attacker.hp <= 0) return false;
  const succeeded = inflictStatus(attacker, victim, eng(9), ctx);
  if (!succeeded) {
    ctx?.clearRound?.(attacker);
    const amt = Math.floor((victim.maxHp ?? 0) / 3);
    if (typeof ctx?.addShield === 'function') {
      ctx.addShield(victim, amt);
    } else {
      victim.shield = (victim.shield || 0) + amt;
    }
  }
  return true;
}

export const peitefeide4163 = defineSpirit({
  id: 4163,
  slug: 'peitefeide',
  name: '逆魂·佩特菲德',
  soulId: 'effectIcon:1690',
  coreMoveIds: [34774, 27437, 27438, 34778, 34779],
  soulTextIncludes: ['防御、特防+1', '等同于自身护盾值70%', '70%令对手石化'],
  families: ['meta-peite-4163'],
  assumptions: [
    '逆魂·佩特菲德觉醒/进阶（1690）：防御特防+1、护盾值70%与石化相关魂印（boss无效）',
  ],

  timings: {
    onEntry(ctx) {
      const { self } = ctx;
      if (!self || !isPvpBattle(ctx)) return false;
      addStage(self, 'def', 1);
      addStage(self, 'spDef', 1);
      return true;
    },

    afterSkill(ctx) {
      const { self } = ctx;
      const foe = ctx.target ?? ctx.foe;
      if (!self || !foe || !isPvpBattle(ctx)) return false;
      if (!isAttackSkill(ctx)) return false;
      const shieldVal = (self.shield || 0)
        + (self.effects || []).filter((e) => e && !e.delay && (e.shield ?? 0) > 0).reduce((s, e) => s + e.shield, 0);
      if (shieldVal > 0) {
        const drain = Math.floor(shieldVal * 0.7);
        applyChanneledDamage(ctx, foe, drain, 'percent');
        skillHealSafe(null, ctx, self, drain);
        let petrified = false;
        const petrifyId = eng(9);
        if (safeRollStatusChance(ctx, 70, { statusId: petrifyId })) {
          petrified = inflictStatus(foe, self, petrifyId, ctx);
        }
        if (!petrified) {
          for (const k of STAT_KEYS) addStage(self, k, 1);
        }
      }
      const totalUp = STAT_KEYS.reduce((acc, k) => acc + Math.max(0, self.stages?.[k] ?? 0), 0);
      if (totalUp > 0) {
        applyChanneledDamage(ctx, foe, totalUp * 30, 'fixed');
      }
      return true;
    },

    battlePhaseEnd(ctx) {
      const { self } = ctx;
      if (!self || !isPvpBattle(ctx)) return false;
      if (!hasStatUp(self) && (self.statuses?.length ?? 0) > 0) {
        clearStatuses(self, ctx);
        return true;
      }
      return false;
    },
  },

  rules: {
    [RULE_CHANNELS.ON_STAT_UP_CLEARED]: {
      priority: 20,
      fn: ({ victim, attacker, clearedCount, ctx }) =>
        peiteOnStatUpClearedOrStolen(victim, attacker, clearedCount, ctx),
    },
  },

  sideEffects: {
    // 1641: 自身处于能力提升状态时造成伤害的{0}%恢复自身体力值，当前体力低于最大体力的1/{1}时附加等量百分比伤害
    1641: {
      shape: 'pf',
      label: '强化吸血低血补粉伤',
      after(c, a, h) {
        if (!c.self || c.self.hp <= 0 || !hasStatUp(c.self)) return false;
        const [pct, hpDenom] = a;
        const amt = Math.floor(((c.dealt ?? 0) * pct) / 100);
        if (amt <= 0) return false;
        const belowHalf = c.self.hp < c.self.maxHp / hpDenom;
        const gained = skillHealSafe(h, c, c.self, amt);
        c.log?.(`${c.self.name} 处于能力提升状态，恢复 ${gained} 点体力`);
        if (belowHalf && gained > 0 && c.target && c.target.hp > 0) {
          const dealt = applyChanneledDamageSafe(c, c.target, gained, 'percent');
          c.log?.(`${c.self.name} 体力低于最大体力的 1/${hpDenom}，额外对 ${c.target.name} 附加 ${dealt} 点百分比伤害`);
        }
        return true;
      },
    },

    // 1449: {0}回合内对手无法通过自身技能恢复体力且受到原本恢复量1/{1}的百分比伤害
    1449: {
      shape: 'tf',
      label: '禁疗并按原恢复量比例反伤',
      after(c, a, h) {
        if (!c.target) return false;
        const [turns, dmgDenom] = a;
        h.grantTurn(c.target, 1449, turns, {
          bind: 'foe',
          spec: { op: 'healBlockPunish', denom: dmgDenom },
        });
        c.log?.(`${c.target.name} ${turns} 回合内无法通过自身技能恢复体力，否则受到原恢复量 1/${dmgDenom} 的百分比伤害`);
        return true;
      },
    },

    // 1617: {0}回合内受到攻击后{1}%使对手{2}，未触发则自身全属性+{3}
    1617: {
      shape: 'tcDd',
      label: '受击概率异常否则全属性强化',
      after(c, a, h) {
        const [turns, chance, st, delta] = a;
        h.grantTurn(c.self, 1617, turns, {
          bind: 'self',
          spec: { op: 'onHitStatusOrAllUp', chance, status: st, delta },
        });
        c.log?.(`${c.self.name} ${turns} 回合内受到攻击后 ${chance}% 使对手陷入异常，未触发则自身全属性 +${delta}`);
        return true;
      },
    },
  },

  specOps: {
    healBlockPunish: {
      phases: [],
      run(spec, ctx) {
        const holder = ctx.self ?? ctx.fighter;
        const attempted = Math.max(0, Math.floor(ctx.amount ?? ctx.healAmount ?? 0));
        const denom = Math.max(1, spec.denom ?? 3);
        const punishAmt = Math.floor(attempted / denom);
        let dealt = 0;
        if (holder && holder.hp > 0 && punishAmt > 0) {
          const source = (ctx.target && ctx.target !== holder)
            ? ctx.target
            : (ctx.foe && ctx.foe !== holder)
              ? ctx.foe
              : (ctx.state?.fighters?.find((f) => f && f !== holder) ?? null);
          const dmgCtx = { ...ctx, self: source ?? ctx.self, target: holder };
          dealt = applyChanneledDamageSafe(dmgCtx, holder, punishAmt, 'percent');
        }
        ctx.log?.(`${holder?.name ?? '目标'} 无法通过自身技能恢复体力，受到 ${dealt} 点百分比伤害`);
        return { handled: true, blocked: true, punishDmg: punishAmt, dealt, denom };
      },
    },

    onHitStatusOrAllUp: {
      phases: [SPEC_OP_PHASES.HIT, SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx) {
        const holder = ctx.self;
        const attacker = ctx.target ?? ctx.foe;
        if (!holder || holder.hp <= 0) {
          return { handled: true, triggered: false, inflicted: false, buffed: false };
        }
        const hitCtx = safeStatusCtx({ ...ctx, self: holder, target: attacker });
        const chance = spec.chance ?? 100;
        const sid = eng(spec.status);
        let inflicted = false;
        if (attacker && attacker.hp > 0 && sid != null && safeRollStatusChance(hitCtx, chance)) {
          inflicted = safePutStatus(hitCtx, 'foe', sid, null);
        }
        if (inflicted) {
          return { handled: true, triggered: true, inflicted: true, buffed: false };
        }
        const delta = spec.delta ?? 1;
        const buffed = buffAllStats(null, hitCtx, delta, holder);
        return { handled: true, triggered: true, inflicted: false, buffed };
      },
    },
  },
});

registerSpiritPlugin(peitefeide4163);
