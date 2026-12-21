/**
 * Single-File Autonomous Spirit Plugin: #3896 伽玛星魂 (effectIcon:1959)
 *
 * Self-contained module owning 3896's:
 *   - Exported helpers: `hasGammaCritGuard`, `consumeGammaCritGuard`
 *   - Soul matching (`3回合超频` & `70%的真实伤害`, boss无效) & AST rules:
 *       · 登场抵挡首次致命一击并免疫能力下降至触发，触发后解异常并进入 3 回合超频
 *       · 超频时致死保留 1 点体力并解除超频外所有异常
 *       · 回合开始低体先制+1 并使用时附 70% 体力差真伤；高体攻击后 100% 害怕未触发消回合；
 *         无法主动切换时重触发登场并附加/解除自身异常
 *   - RuleCenter channels:
 *       `BLOCKS_STAT_DOWN`      -> `(battle?.boss ?? 0) === 0 && hasGammaCritGuard(fighter)`
 *       `INTERCEPT_CRIT_GUARD`  -> 拦截首次致命一击并消耗 `gamma:critGuard`
 *       `NON_RED_SOUL_SURVIVE`  -> 超频状态受到非红伤致死（固伤/粉伤/真伤/吸体）时同样进入 `surviveLethal` 留 1 血解异常
 *       `ON_SKILL_USED_FINALLY` -> 3896 攻击技结束发射 `afterAttackAttempt`
 *   - Exclusive skill SideEffects ONLY (4): `1474, 1242, 1470, 1784`
 *     (shared SEs `1767, 1164, 852, 191, 849, 946, 532, 1322, 843, 781`
 *      and generic SEs `1484, 1214, 1106, 475, 683` stay in shared modules)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
} from '../kernel/index.mjs';
import { PRIMITIVES } from '../traits/primitives.mjs';
import { applyChanneledDamage, applyOutgoingAmp } from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  clearStatuses,
  hasOverclock,
} from '../statuses.mjs';

const GAMMA_ID = 3896;
const GAMMA_SOUL_ID = 'effectIcon:1959';

const roll = (c, p) => c.random() * 100 < p;

export const GAMMA_1959_ASSUMPTION = '伽玛星魂（1959）：登场抵挡首次致命一击并免疫能力下降至触发，触发后解异常并进入 3 回合超频（先制+1、行动前满 PP、致死留 1 血并解超频外异常，结束转 1~2 回合瘫痪）。';

/** Check if fighter has active 伽玛星魂 crit guard (blocks first crit + passive statDown immunity until triggered). */
export function hasGammaCritGuard(fighter) {
  return fighter?.traitState?.['gamma:critGuard']?.a === 1;
}

/** Triggered when 伽玛星魂 blocks its first incoming crit. */
export function consumeGammaCritGuard(target, log, random) {
  if (!hasGammaCritGuard(target)) return false;
  target.traitState['gamma:critGuard'].a = 0;
  const hadStatus = (target.statuses?.length ?? 0) > 0;
  clearStatuses(target, { log, random });
  if (hadStatus) log?.(`${target.name} 抵挡致命一击并解除了自身全部异常状态`);
  applyStatus(target, 26, 3, log, undefined, false, random, { convert: true });
  return true;
}

export const gamma3896 = defineSpirit({
  id: GAMMA_ID,
  slug: 'gamma',
  name: '伽玛星魂',
  soulId: GAMMA_SOUL_ID,
  coreMoveIds: [37872, 33463, 33462, 26810, 26809, 33461],
  soulTextIncludes: ['3回合超频', '70%的真实伤害'],
  families: ['meta-gamma-1959'],
  assumptions: [GAMMA_1959_ASSUMPTION],
  compilerPriority: 200,

  rules: {
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 10,
      fn: ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && hasGammaCritGuard(fighter),
    },
    [RULE_CHANNELS.INTERCEPT_CRIT_GUARD]: {
      priority: 10,
      fn: ({ target, state, critSuppressed, ignoreAttackImmune, log, random }) => {
        if ((state?.boss ?? 0) !== 0 || ignoreAttackImmune || !hasGammaCritGuard(target)) return null;
        if (!critSuppressed) consumeGammaCritGuard(target, log, random);
        return { op: 'gammaCritGuard' };
      },
    },
    [RULE_CHANNELS.NON_RED_SOUL_SURVIVE]: {
      priority: 10,
      fn: ({ fighter, amount, hpBefore, state }) => Boolean(
        (state?.boss ?? 0) === 0
        && fighter?.monsterId === GAMMA_ID
        && fighter.traits?.length > 0
        && hasOverclock(fighter)
        && amount >= hpBefore
      ),
    },
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 10,
      fn: ({ self, target, side, move, makeCtx, emitTrait }) => {
        if (self?.monsterId === GAMMA_ID && self.hp > 0 && target?.hp > 0 && [1, 2].includes(Number(move?.Category)) && self.traits?.length) {
          emitTrait?.('afterAttackAttempt', makeCtx(self, target, { side }), self.traits);
        }
      },
    },
  },

  soulRules: [
    { op: 'gammaCritGuardPassive' },
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gammaArmEntry' }] },
    { hook: 'surviveLethal', if: [{ op: 'affectedBoss', value: 0 }, { op: 'hasOverclock' }], then: [{ op: 'gammaOverclockEndure' }] },
    {
      hook: 'turnStart',
      if: [{ op: 'affectedBoss', value: 0 }],
      then: [
        { op: 'gammaSwitchLockTrigger' },
        {
          if: [{ op: 'hpCompare', rel: 'lt' }],
          then: [
            {
              duration: 'thisTurn',
              actions: [
                { hook: 'priority', if: [{ op: 'attackMove' }], then: [{ op: 'addPriority', n: 1 }] },
                { hook: 'beforeSkill', if: [{ op: 'attackMove' }], then: [{ op: 'gammaHpDiffTrue', pct: 70 }] },
              ],
            },
          ],
        },
        {
          if: [{ op: 'hpCompare', rel: 'gt' }],
          then: [
            {
              duration: 'thisTurn',
              actions: [
                {
                  hook: 'afterAttackAttempt',
                  if: [{ op: 'attackMove' }],
                  then: [
                    { op: 'inflict', target: 'foe', status: '害怕', chance: 100 },
                    { if: [{ op: 'untriggered' }], then: [{ op: 'clearEffect', target: 'foe', what: 'turnEffect' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],

  primitives: {
    gammaCritGuardPassive() {
      return false;
    },

    // 伽玛星魂 (1959) 登场武装首次暴击抵挡+免弱
    gammaArmEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTraitState(ctx.self);
      st['gamma:critGuard'] = { k: 'mark', a: 1, p: 0, l: 1, b: ctx.state?.round ?? 0, e: 0 };
      return true;
    },

    // 伽玛星魂 (1959) 超频锁血：保留1点体力并解除超频外所有异常
    gammaOverclockEndure(_node, ctx) {
      if (ctx.approx || !hasOverclock(ctx.self)) return false;
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, 1);
      const before = ctx.self.statuses?.length ?? 0;
      ctx.self.statuses = (ctx.self.statuses || []).filter((s) => s.id === 26);
      if (ctx.self.statuses.length !== before) {
        ctx.log?.(`${ctx.self.name} 处于超频，保留 1 点体力并解除了超频外的异常状态`);
      }
      return true;
    },

    // 伽玛星魂 (1959) 体力低于对手时攻击附加双方体力差 70% 真伤
    gammaHpDiffTrue(node, ctx) {
      if (ctx.approx) return false;
      const diff = Math.abs((ctx.self?.hp ?? 0) - (ctx.foe?.hp ?? 0));
      const amount = Math.floor((diff * (node.pct ?? 70)) / 100);
      if (!(amount > 0) || !ctx.foe || ctx.foe.hp <= 0) return false;
      const dealt = applyChanneledDamage(ctx, ctx.foe, amount, 'trueDamage');
      ctx.log?.(`${ctx.self.name} 附加双方体力差 ${node.pct ?? 70}% 的 ${dealt} 点真实伤害`);
      return dealt > 0;
    },

    // 伽玛星魂 (1959) 无法主动切换精灵时重触发登场并转移自身异常
    gammaSwitchLockTrigger(_node, ctx) {
      if (ctx.approx) return false;
      const locked = (ctx.self.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn !== 'foe')
        || (ctx.foe?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn === 'foe')
        || (ctx.self.statuses || []).some((s) => s.id === 17 || s.id === 38);
      if (!locked) return false;
      PRIMITIVES.gammaArmEntry(_node, ctx);
      const own = [...(ctx.self.statuses || [])];
      if (own.length) {
        for (const s of own) {
          if (STATUS_DEFS[s.id]) PRIMITIVES.inflict({ op: 'inflict', target: 'foe', status: STATUS_DEFS[s.id].name, chance: 100 }, ctx);
        }
        clearStatuses(ctx.self, ctx);
        ctx.log?.(`${ctx.self.name} 无法切换精灵，重触发登场效果并转移解除了自身异常状态`);
      }
      return true;
    },
  },

  sideEffects: {
    // 1474 (空间游离): N回合内能力提升被消除时按项数附加固伤
    1474: (h) => ({
      shape: 'tn',
      label: 'N回合内能力提升被消除时按项数附加固伤',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 1474, a[0], { spec: { op: 'onStatUpCleared', fixedPerStat: a[1] } });
        h.announceTurn(c, c.self, 1474, a[0]);
        return true;
      },
    }),

    // 1242 (魔钢碎魂击): 概率伤害翻倍，未触发则下次概率与倍率递增
    1242: {
      shape: 'cpcp',
      label: '概率伤害翻倍，未触发则下次概率与倍率递增',
      hooks: ['outgoing'],
      apply(c, a) {
        const ts = ensureTraitState(c.self);
        const rec = ts['ramp:1242'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const misses = rec.n ?? 0;
        const chance = Math.min(100, a[0] + misses * a[2]);
        const mult = misses > 0 ? a[3] : a[1];
        if (roll(c, chance)) {
          rec.n = 0;
          ts['ramp:1242'] = rec;
          c.log?.(`${c.self.name} 触发 ${mult} 倍伤害（概率 ${chance}%）`);
          return applyOutgoingAmp(c, (mult - 1) * 100, { extra: true });
        }
        rec.n = misses + 1;
        ts['ramp:1242'] = rec;
        c.log?.(`${c.self.name} 翻倍未触发，下次概率提升至 ${Math.min(100, a[0] + rec.n * a[2])}%（${a[3]}倍）`);
        return false;
      },
    },

    // 1470 (魂·十重次元): 天赋值越高技能威力越大
    1470: {
      shape: '',
      label: '天赋值越高技能威力越大',
      hooks: ['power'],
      apply(c) {
        const iv = Number.isInteger(c.self.iv) ? c.self.iv : 31;
        c.power = Math.max(1, Math.floor((180 * iv) / 31));
        return true;
      },
    },

    // 1784 (二律背反): 1回合内免疫下1次非致命一击攻击伤害（后手延至下回合）
    1784: (h) => ({
      shape: 't',
      label: '免疫下1次非致命一击攻击伤害',
      hooks: ['afterAttack'],
      apply(c, a) {
        // 实测：非先出手（对手本回合不再行动）时延续到下回合；通用挡伤（可被穿盔）
        const turns = c.movedFirst !== true ? a[0] + 1 : a[0];
        h.grantTurn(c.self, 1784, turns, { hits: 1, spec: { op: 'nonCritBlock' } });
        c.log?.(`${c.self.name} 获得 ${turns} 回合免疫下 1 次非致命一击攻击伤害`);
        return true;
      },
    }),
  },
});

registerSpiritPlugin(gamma3896, { replace: true });
