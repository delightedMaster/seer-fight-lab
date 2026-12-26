/**
 * #3577 光之惩戒·英卡洛斯 (effectIcon:881) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-guangtang-3577`）：
 *   1. 常驻免疫能力下降；攻击克制倍数下限为 2；
 *   2. 攻击结束时，伤害 > 280 则附敌最大体力 1/3 百分比伤害并令对手下回合属性技能无效；
 *      伤害 < 280 则吸取对手最大体力 1/3 并令自身下回合攻击必定致命一击；
 *   3. 首次受致死伤害触发圣光庇佑：保留 1 点体力，战阶结束解除自身全部异常状态，
 *      下 3 次攻击伤害提升 150%。
 * - 专属核心技能 SideEffects：
 *   - 1255: 光之惩戒（回合内每回合概率异常，未触发则附百分比伤害）
 *   - 1258: 天河圣芒斩（造成的攻击伤害高于阈值则免疫下 N 次异常状态）
 *
 * 注意：engine.mjs 的 `missAfterOps` 仍按旧 primitive 名 `guangtangAfterSkill` 识别
 * 失手后仍需执行的 afterSkill 规则，因此这里使用 `primitives + soulRules` 保留原名称。
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  hasTraitOp,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
} from '../effects/ops.mjs';
import { engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

const GUANGTANG_ID = 3577;

export function hasGuangtangSoul(fighter) {
  return hasTraitOp(fighter, 'guangtangPriority');
}

/** 常驻免疫能力下降（PvP）。 */
export function guangtangBlocksStatDown(fighter, state = null) {
  return (state?.boss ?? 0) === 0 && hasGuangtangSoul(fighter);
}

/** 攻击克制倍数下限为 2（PvP）。 */
export function guangtangMinTypeMultiplier(attacker, state) {
  if ((state?.boss ?? 0) !== 0 || !hasGuangtangSoul(attacker)) return null;
  return 2;
}

/** 圣光庇佑免死（PvP，仅战斗阶段有效，每场 1 次，触发当回合内多次致死均锁 1 血）。 */
export function guangtangTryHolyBlessingSurvive(fighter, state, inBattlePhase, log) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !inBattlePhase || !hasGuangtangSoul(fighter)) return false;
  const ts = ensureTraitState(fighter);
  const round = state?.round ?? 0;
  if (ts.gtBlessArmedRound === round) {
    fighter.hp = 1;
    log?.(`${fighter.name} 圣光庇佑本回合持续生效，保留 1 点体力`);
    return true;
  }
  if (!ts.gtBlessUsed) {
    ts.gtBlessUsed = true;
    ts.gtBlessArmedRound = round;
    fighter.hp = 1;
    log?.(`${fighter.name} 触发圣光庇佑，受致命伤害保留 1 点体力`);
    return true;
  }
  return false;
}

/** 对手（光螳螂）上回合 >280 红伤令己方本回合属性技能无效（绑对手自身）。 */
export function guangtangFoeStatusBlocked(actor, _opponent, state) {
  if ((state?.boss ?? 0) !== 0 || !actor?.traitState || state?.round == null) return false;
  return actor.traitState.gtFoeStatusBlockRound === state.round;
}

/** 光螳螂上回合 <280 红伤令本回合攻击必定致命一击。 */
export function guangtangHasNextCrit(attacker, state) {
  if (!attacker?.traitState || state?.round == null) return false;
  return attacker.traitState.gtNextCritRound === state.round;
}

/** 离场清除光螳螂自身在场增益（封属标记绑对手，不随己方离场清除）。 */
export function guangtangClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  delete fighter.traitState.gtBlessAtkHits;
  delete fighter.traitState.gtNextCritRound;
  delete fighter.traitState.gtBlessArmedRound;
}

function isMovedLast(c) {
  return c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false;
}

function runGtEveryTurnSpec(spec, ctx) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = {...ctx, self, target, foe: target, log, random};
  switch (spec.op) {
    case 'gtEveryTurnStatusOrPct':
    case 'gtStatusEveryTurn': {
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      const round = ctx.state?.round ?? ctx.round;
      if (round != null && spec.lastFiredRound === round) return false;
      if (round != null) spec.lastFiredRound = round;

      const sid = engineStatusFromClient(spec.clientStatus ?? 20);
      const chance = spec.chance ?? 100;
      const rolled = rollStatusChance(safeCtx, chance);
      const inflicted = Boolean(sid && rolled && putStatus(safeCtx, 'foe', sid, null));
      if (!inflicted && target.hp > 0) {
        const denom = Math.max(1, spec.denom ?? 3);
        const raw = Math.floor(target.maxHp / denom);
        if (raw > 0) {
          const dealt = applyChanneledDamage(safeCtx, target, raw, 'percent');
          log(`${self.name}「光之惩戒」异常未触发，对 ${target.name} 附加 ${dealt} 点百分比伤害`);
          return dealt > 0;
        }
      }
      return inflicted;
    }
    default:
      return false;
  }
}

export const guangtang3577 = defineSpirit({
  id: GUANGTANG_ID,
  slug: 'guangtang-inkalos',
  name: '光之惩戒·英卡洛斯',
  soulId: 'effectIcon:881',
  coreMoveIds: [31844, 26031, 26032, 31846, 31847],
  families: ['meta-guangtang-3577'],
  assumptions: [
    '光之惩戒·英卡洛斯（881）：开战进入光之惩戒形态；自身攻击结束时，伤害>280则附敌1/3最大体力粉伤且令敌下回合属性技无效，伤害<280则吸敌1/3最大体力且下回合攻技必暴；首次受致死伤获圣光祝福',
  ],
  soulMatch: (text) => typeof text === 'string'
    && text.includes('光之惩戒形态')
    && text.includes('圣光祝福'),

  state: {
    stay: ['gtBlessAtkHits', 'gtFoeStatusBlockRound', 'gtNextCritRound', 'gtBlessArmedRound'],
  },

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.reviveAvailable = ts?.gtBlessUsed ? 0 : 1;
    out.s0 = ts?.gtNextCritRound === r ? 1 : 0;
    out.s1 = ts?.gtFoeStatusBlockRound === r ? 1 : 0;
    out.s2 = Math.min(1, (ts?.gtBlessAtkHits ?? 0) * 0.5);
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 90,
      fn: ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && guangtangBlocksStatDown(fighter, battle),
    },
    [RULE_CHANNELS.LETHAL_SURVIVE]: {
      priority: 20,
      fn: ({ fighter, state, log }) => guangtangTryHolyBlessingSurvive(fighter, state, Boolean(state?.inBattlePhase), log),
    },
    [RULE_CHANNELS.FORCE_CRIT]: {
      priority: 30,
      fn: ({ fighter, state }) => guangtangHasNextCrit(fighter, state),
    },
    [RULE_CHANNELS.MIN_TYPE_MULTIPLIER]: {
      priority: 20,
      fn: ({ attacker, state }) => guangtangMinTypeMultiplier(attacker, state) ?? 0,
    },
    [RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL]: {
      priority: 20,
      fn: ({ actor, opponent, state }) => guangtangFoeStatusBlocked(actor, opponent, state),
    },
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 20,
      fn: ({ self, move, state, strike, log, applyOutgoingAmp: applyAmp }) => {
        if ((state?.boss ?? 0) !== 0 || !self || !hasGuangtangSoul(self)) return false;
        if (![1, 2].includes(Number(move?.Category))) return false;
        if ((self.traitState?.gtBlessAtkHits ?? 0) <= 0) return false;
        if (!strike) return false;
        const ampFn = applyAmp ?? applyOutgoingAmp;
        ampFn(strike, 150);
        if (!strike?.approx) log?.(`${self.name} 圣光庇佑生效，本次攻击伤害提升 150%`);
        return true;
      },
    },
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 100,
      fn: ({ self, state, ctx, reason }) => {
        if ((reason !== 'miss' && reason !== 'voided') || !self || self.hp <= 0 || (state?.boss ?? 0) !== 0) return false;
        if (!hasGuangtangSoul(self)) return false;
        return guangtang3577.primitives.guangtangAfterSkill(null, ctx);
      },
    },
  },

  primitives: {
    guangtangPriority(_node, ctx) {
      if (!ctx.self) return false;
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
      if (typeof ctx.priority === 'number') ctx.priority += 1;
      return true;
    },

    guangtangModifyOutgoing(_node, ctx) {
      const self = ctx.self;
      if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
      if ((self.traitState?.gtBlessAtkHits ?? 0) > 0) {
        applyOutgoingAmp(ctx, 150);
        if (!ctx.approx) ctx.log?.(`${self.name} 圣光庇佑生效，本次攻击伤害提升 150%`);
        return true;
      }
      return false;
    },

    guangtangAfterSkill(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || ctx.approx) return false;
      if (![1, 2].includes(Number(ctx.move?.Category))) return false;

      const ts = ensureTraitState(self);
      let consumedBless = false;
      if ((ts.gtBlessAtkHits ?? 0) > 0) {
        ts.gtBlessAtkHits = Math.max(0, ts.gtBlessAtkHits - 1);
        consumedBless = true;
      }

      if (self.hp <= 0) return consumedBless;
      const dealt = ctx.dealt ?? 0;
      const round = ctx.state?.round ?? 0;

      if (dealt > 280) {
        if (foe && foe.hp > 0) {
          const amt = Math.floor(foe.maxHp / 3);
          if (amt > 0) {
            const n = applyChanneledDamage(ctx, foe, amt, 'percent');
            ctx.log?.(`${self.name} 攻击伤害高于 280，对 ${foe.name} 附加 ${n} 点百分比伤害`);
          }
          if (foe.hp > 0) {
            ensureTraitState(foe).gtFoeStatusBlockRound = round + 1;
            ctx.log?.(`${self.name} 令 ${foe.name} 下回合属性技能无效`);
          }
        }
        return true;
      }

      if (dealt < 280) {
        if (foe && foe.hp > 0) {
          const amt = Math.floor(foe.maxHp / 3);
          if (amt > 0) {
            const removed = applyChanneledDamage(ctx, foe, amt, 'percent');
            const gained = typeof ctx.heal === 'function'
              ? ctx.heal(self, amt)
              : (() => {
                  const before = self.hp;
                  self.hp = Math.min(self.maxHp, self.hp + amt);
                  return self.hp - before;
                })();
            ctx.log?.(`${self.name} 攻击伤害低于 280，吸取 ${foe.name} ${removed} 点体力（恢复 ${gained} 点）`);
          }
        }
        ts.gtNextCritRound = round + 1;
        ctx.log?.(`${self.name} 下回合攻击必定致命一击`);
        return true;
      }

      return consumedBless;
    },

    guangtangBattlePhaseEnd(_node, ctx) {
      const self = ctx.self;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      const ts = self.traitState;
      const round = ctx.state?.round ?? 0;
      if (ts?.gtBlessArmedRound === round) {
        clearStatuses(self, ctx);
        ts.gtBlessAtkHits = 3;
        delete ts.gtBlessArmedRound;
        ctx.log?.(`${self.name} 圣光庇佑战阶结束结算：解除自身全部异常状态，下 3 次攻击伤害提升 150%`);
        return true;
      }
      return false;
    },
  },

  soulRules: [
    {hook: 'priority', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangPriority'}]},
    {hook: 'actionEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangAfterSkill'}]},
    {hook: 'battlePhaseEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'guangtangBattlePhaseEnd'}]},
  ],

  specOps: {
    gtEveryTurnStatusOrPct: {
      phases: [SPEC_OP_PHASES.MISS, SPEC_OP_PHASES.AFTER_ATTACK],
      run(spec, ctx) {
        return runGtEveryTurnSpec(spec, ctx);
      },
    },
  },

  sideEffects: {
    // 1255 (光之惩戒 [3, 100, 20, 3]): {0}回合内每回合使用技能{1}%令对手{2}，未触发则附加对手最大体力1/{3}百分比伤害（后手+1，释放当回合立即触发1次）
    1255: {
      shape: 'tcDf',
      label: '光之惩戒',
      after(c, a, h) {
        const turns = isMovedLast(c) ? a[0] + 1 : a[0];
        const spec = {
          op: 'gtEveryTurnStatusOrPct',
          chance: a[1],
          clientStatus: a[2],
          denom: a[3],
          lastFiredRound: null,
        };
        h.grantTurn(c.self, 1255, turns, {born: c.round ?? c.state?.round ?? 0, spec});
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合光之惩戒效果`);
        runGtEveryTurnSpec(spec, c);
        return true;
      },
    },

    // 1258 (天河圣芒斩 [280, 1]): 造成的攻击伤害若高于{0}则自身免疫下{1}次受到的异常状态（与 1440 次数免控一致）
    1258: {
      shape: 'nn',
      after(c, a, h) {
        if (!c.self || c.self.hp <= 0) return false;
        if (!((c.dealt ?? 0) > a[0])) return false;
        if (!(a[1] > 0)) return false;
        h.grantTurn(c.self, 1258, null, {spec: {op: 'immuneStatusCharges', left: a[1]}});
        c.log(`${c.self.name} 免疫下 ${a[1]} 次受到的异常状态`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(guangtang3577);
export default guangtang3577;
