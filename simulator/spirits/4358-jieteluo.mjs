/**
 * #4358 杰特洛 (effectIcon:1905) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 自身为对手天敌（克制倍数 m > 1）时，受到的攻击伤害额外除以 min(2, m)；
 *   2. 对手为自身天敌（克制倍数 n > 1）时，造成的攻击伤害额外乘以 min(2, n)；
 *   3. 回合初三项面板能力和比较（体+速、双攻、双防），低于对手则降对应双项 -1，
 *      每有 1 项不低于对手计 failCount +1：
 *      - failCount >= 1: 回合末恢复最大体力 × 20% × failCount；
 *      - failCount >= 2: 当回合先制 +failCount；
 *      - failCount === 3: 回合初消除对手回合类效果并吸取对手全技能 1 点 PP。
 * - 专属核心技能 SideEffects (SE #547 归入 effects/meta-shared.mjs):
 *   - 1140: {0} 回合内对手使用攻击技能则 {1} (`onFoeAttackInflictStatus`)
 *   - 2349: 对手处于能力下降状态时先制 +3
 *   - 1953: 对手处于能力下降状态则威力提升 {0}%
 *   - 1773: 附加双方能力下降等级总和 × {0} 固定伤害
 *   - 1772: 附加对手能力下降等级总和 × {0} 固定伤害（旧第五 35814）
 */
import {
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  calcTypeEffectiveness,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

const eng = (idx) => engineStatusFromClient(idx);

function typeOf(f) {
  if (!f || typeof f !== 'object') return null;
  if (f.type != null) return f.type;
  if (Array.isArray(f.types) && typeof f.types[0] === 'string') return f.types[0];
  if (typeof f.types === 'string') return f.types;
  if (typeof f.element === 'string') return f.element;
  if (typeof f.species?.type === 'string') return f.species.type;
  if (Array.isArray(f.species?.types) && typeof f.species.types[0] === 'string') return f.species.types[0];
  return null;
}

function movesOf(f) {
  if (!f || typeof f !== 'object') return [];
  const m = f.moves ?? f.skills ?? f.moveList ?? f.skillList ?? [];
  return Array.isArray(m) ? m : [];
}

function maxPpOf(move) {
  const v = move?.maxPp ?? move?.maxPP ?? move?.ppMax ?? move?.maxpp ?? move?.ppTotal;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// 实机抓包验证（match_20261212_195807_01 T20-T21 艾夏拉 +1 双防未被降）：
// 杰特洛魂印三项数值和比较使用的是面板能力值（不含能力等级倍率）。
function effStat(f, k) {
  return Math.floor(f?.stats?.[k] ?? 0);
}

function tryDropPair(foe, k1, k2, ctx) {
  if (ctx.blocksStatDown?.(foe)) return false;
  if (ctx.blocks?.(foe, 'statDown')) return false;
  if ((foe.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 47 || e.spec?.op === 'immuneStatDown'))) return false;
  const b1 = foe.stages?.[k1] ?? 0;
  const b2 = foe.stages?.[k2] ?? 0;
  addStage(foe, k1, -1);
  addStage(foe, k2, -1);
  return (foe.stages?.[k1] ?? 0) < b1 || (foe.stages?.[k2] ?? 0) < b2;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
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

function negativeStageTotal(fighter) {
  if (!fighter) return 0;
  let total = 0;
  for (const k of STAT_KEYS) {
    total += Math.max(0, -(fighter.stages?.[k] ?? 0));
  }
  return total;
}

function hasAnyStageDown(fighter) {
  return STAT_KEYS.some((k) => (fighter?.stages?.[k] ?? 0) < 0);
}

export const jieteluo4358 = defineSpirit({
  id: 4358,
  slug: 'jieteluo',
  name: '杰特洛',
  soulId: 'effectIcon:1905',
  coreMoveIds: [35809, 27933, 27934, 35813, 38358],
  soulMatch: (text) => text.includes('自身为对手天敌时') && text.includes('除以m') && text.includes('消除对手回合类效果'),
  families: ['meta-jieteluo-4358'],
  assumptions: [
    '杰特洛（1583/1905）：天敌互克减/增伤（除以 m / 乘以 n，上限 2）；回合初按体力+速度、双攻、双防三项和低于对手施加对应双项 -1；基础魂印 1583（effect_id:1942）免弱计入未触发，≥1 项回 1/3、≥2 项先制 +1、3 项消回合不吸 PP；强化魂印 1905（effect_id:2304）每项回 20%、≥2 项每项先制 +1、3 项消回合且吸取对手全技能 1 点 PP（boss 无效）',
  ],

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe) return false;
      if (!(self.hp > 0) || !(foe.hp > 0)) return false;
      const round = getRound(ctx);
      const ts = ensureTraitState(self);
      const isBase1583 = self.soul?.id === 'effectIcon:1583';

      let failCount = 0;

      // 基础魂印 1583（effect_id:1942，全抓包 9/9 实机杰特洛）：「未满足条件或未触发」包含被对手免弱挡掉的情况
      // （133036 T5/T6/T10/T16/T22/T23/T35、185940 T6 实机验证：3577 光之惩戒免弱 -> failCount=3 消回合但不吸 PP、仅先制+1）。
      // 伙伴强化魂印 1905（effect_id:2304）：保留原回归用例语义，被动免弱不计入 failCount。
      // (1) HP + SPD comparison -> drop foe SPD / accuracy
      if ((effectiveMaxHpOf(self) + effStat(self, 'spd')) < (effectiveMaxHpOf(foe) + effStat(foe, 'spd'))) {
        const dropped = tryDropPair(foe, 'spd', 'accuracy', ctx);
        if (isBase1583 && !dropped) failCount += 1;
      } else {
        failCount += 1;
      }

      // (2) ATK + SpAtk comparison -> drop foe ATK / SpAtk
      if ((effStat(self, 'atk') + effStat(self, 'spAtk')) < (effStat(foe, 'atk') + effStat(foe, 'spAtk'))) {
        const dropped = tryDropPair(foe, 'atk', 'spAtk', ctx);
        if (isBase1583 && !dropped) failCount += 1;
      } else {
        failCount += 1;
      }

      // (3) DEF + SpDef comparison -> drop foe DEF / SpDef
      if ((effStat(self, 'def') + effStat(self, 'spDef')) < (effStat(foe, 'def') + effStat(foe, 'spDef'))) {
        const dropped = tryDropPair(foe, 'def', 'spDef', ctx);
        if (isBase1583 && !dropped) failCount += 1;
      } else {
        failCount += 1;
      }

      ts.jieteluoRound = round;
      ts.jieteluoFailCount = failCount;

      if (failCount === 3) {
        ctx.clearRound?.(foe);
        if (!isBase1583) {
          let drained = 0;
          for (const mv of movesOf(foe)) {
            if (mv && typeof mv.pp === 'number' && mv.pp > 0) {
              mv.pp -= 1;
              drained += 1;
            }
          }
          if (drained > 0) {
            for (const mv of movesOf(self)) {
              if (!mv || typeof mv.pp !== 'number') continue;
              const maxPp = maxPpOf(mv);
              if (maxPp == null || mv.pp < maxPp) mv.pp += 1;
            }
          }
        }
      }
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (ts.jieteluoRound === round && ts.jieteluoFailCount >= 2) {
        const isBase1583 = self.soul?.id === 'effectIcon:1583';
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + (isBase1583 ? 1 : ts.jieteluoFailCount);
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe) return false;
      const data = ctx.data ?? ctx.state?.data ?? null;
      const eff = calcTypeEffectiveness(typeOf(foe), typeOf(self), data, ctx);
      if (eff > 1) {
        ctx.outgoingMul = (ctx.outgoingMul ?? 1) * Math.min(2, eff);
        return true;
      }
      return false;
    },

    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe) return false;
      const data = ctx.data ?? ctx.state?.data ?? null;
      const eff = calcTypeEffectiveness(typeOf(self), typeOf(foe), data, ctx);
      if (eff > 1) {
        ctx.incomingMul = (ctx.incomingMul ?? 1) / Math.min(2, eff);
        return true;
      }
      return false;
    },

    turnEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || !(self.hp > 0)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (ts.jieteluoRound === round && ts.jieteluoFailCount >= 1) {
        const isBase1583 = self.soul?.id === 'effectIcon:1583';
        const amt = isBase1583
          ? Math.floor(effectiveMaxHpOf(self) / 3)
          : Math.floor(effectiveMaxHpOf(self) * 0.2 * ts.jieteluoFailCount);
        ts.jieteluoRound = -1;
        healSafe(ctx, self, amt);
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 1140: {0}回合内对手使用攻击技能则{1} (27933: [3, 0] -> 3t foe attack => 麻痹)
    1140: {
      shape: 'tD',
      label: '敌攻后附异常光环',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns, stIdx] = a;
        h.grantTurn(c.self, 1140, turns, {
          bind: 'self',
          spec: { op: 'onFoeAttackInflictStatus', statusId: eng(stIdx) },
        });
        c.log?.(`${c.self.name} ${turns} 回合内对手使用攻击技能则陷入异常状态`);
        return true;
      },
    },

    // 2349: 对手处于能力下降状态时先制+3 (38358)
    2349: {
      shape: '',
      hooks: ['priority'],
      label: '敌能力下降时先制+3',
      apply(c) {
        if (!hasAnyStageDown(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 3;
        return true;
      },
    },

    // 1953: 对手处于能力下降状态则威力提升{0}% (38358: [60])
    1953: {
      shape: 'p',
      hooks: ['outgoing'],
      label: '敌能力下降时增伤',
      apply(c, a) {
        if (!hasAnyStageDown(c.target)) return false;
        return applyOutgoingAmp(c, a[0]);
      },
    },

    // 1773: 附加双方能力下降等级总和X{0}的固定伤害 (38358: [70])
    1773: {
      shape: 'n',
      label: '按双方能力下降总和附固定伤害',
      after(c, a) {
        if (c.hit === false || !c.target || c.target.hp <= 0) return false;
        const total = negativeStageTotal(c.self) + negativeStageTotal(c.target);
        if (total <= 0) return false;
        const amt = total * a[0];
        if (!(amt > 0)) return false;
        const dealt = applyChanneledDamageSafe(c, c.target, amt, 'fixed');
        c.log?.(`${c.self.name} 按双方能力下降等级总和 ${total} 附加 ${dealt} 点固定伤害`);
        return dealt > 0;
      },
    },

    // 1772: 附加对手能力下降等级总和X{0}的固定伤害 (旧第五 35814: [50])
    1772: {
      shape: 'n',
      label: '按对手能力下降总和附固定伤害',
      after(c, a) {
        if (c.hit === false || !c.target || c.target.hp <= 0) return false;
        const total = negativeStageTotal(c.target);
        if (total <= 0) return false;
        const amt = total * a[0];
        if (!(amt > 0)) return false;
        const dealt = applyChanneledDamageSafe(c, c.target, amt, 'fixed');
        c.log?.(`${c.self.name} 按对手能力下降等级总和 ${total} 附加 ${dealt} 点固定伤害`);
        return dealt > 0;
      },
    },
  },

  specOps: {
    onFoeAttackInflictStatus: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK],
      run(spec, ctx) {
        const holder = ctx.self;
        const attacker = ctx.target ?? ctx.foe;
        if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0) {
          return { handled: true, triggered: false, inflicted: 0 };
        }
        const sid = spec.statusId ?? null;
        const statusCtx = safeStatusCtx({ ...ctx, self: holder, target: attacker });
        const inflicted = sid != null ? safePutStatus(statusCtx, 'foe', sid, null) : false;
        if (inflicted) {
          ctx.log?.(`${holder.name} 触发反制光环，令使用攻击技能的 ${attacker.name} 陷入异常状态`);
        }
        return { handled: true, triggered: inflicted, inflicted: inflicted ? 1 : 0 };
      },
    },
  },
});

registerSpiritPlugin(jieteluo4358);
