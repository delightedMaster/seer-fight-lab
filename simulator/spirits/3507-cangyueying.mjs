/**
 * #3507 冥王·苍月影 (effectIcon:1718) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-cangyueying-3507`）：
 *   1. 回合开始时记录对手是否处于冰封：未冰封则当回合自身所有技能先制 +1；
 *   2. 出招前（`cangyueyingPreSkill`，由 engine 在出招中段调用）：50% 令对手冰封，
 *      未冰封则消除对手回合类效果；攻击技能命中前吸取对手最大体力 1/3（percent 通道），
 *      对手已处于冰封时改为附加等量百分比伤害。
 * - 专属核心技能 SideEffect：
 *   - 1980: 造成的攻击伤害低于 {0} 则 {1} 回合内免疫并反弹自身受到的异常状态
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  emitBattleLog,
  hasTraitOp,
  isPvpBattle,
  isApprox,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  drainFrom,
} from '../effects/ops.mjs';
import { applyStatusResult } from '../statuses.mjs';
import { rollStatusChance } from '../effects/conditional-status.mjs';

const CANGYUEYING_ID = 3507;

export function isCangyueying1718(f) {
  return hasTraitOp(f, 'spirit:3507:turnStart')
    || hasTraitOp(f, 'cangyueyingTurnStart')
    || (f?.monsterId === CANGYUEYING_ID && f?.soul?.id === 'effectIcon:1718');
}

export function cangyueyingPreSkill(state, self, foe, move, {log, random, damage, heal, clearRound, blocksStatus, approx, strike} = {}) {
  if (!self || !foe || !isCangyueying1718(self)) return false;
  if (!isPvpBattle(state)) return false;
  if (approx) return false;
  if (!(foe.hp > 0)) return false;

  const rollCtx = strike ?? {
    self,
    target: foe,
    log: typeof log === 'function' ? log : () => {},
    random: typeof random === 'function' ? random : Math.random,
  };
  let froze = false;
  if (rollStatusChance(rollCtx, 50, { attacker: self, victim: foe, statusId: 16 })) {
    if (!blocksStatus?.(foe, 16)) {
      const res = applyStatusResult(foe, 16, null, log ?? null, self, random ?? null);
      froze = Boolean(res?.succeeded);
    } else if (self._miZhouResistCap) {
      self._miZhouResistCap = 0;
    }
  }
  if (!froze) {
    clearRound?.(foe);
    if (Number(move?.Category) !== 4 && foe.hp > 0) {
      const amt = Math.floor((foe.maxHp ?? 0) / 3);
      if (amt > 0) {
        if ((foe.statuses || []).some((s) => s.id === 16)) {
          const dealt = applyChanneledDamage({damage, self, foe, log, state}, foe, amt, 'percent');
          if (dealt > 0) emitBattleLog(log, `${self.name} 魂印触发，对冰封的 ${foe.name} 附加 ${dealt} 点百分比伤害`);
        } else if (typeof damage === 'function') {
          // 实机抓包验证：吸取对手最大体力 1/3 走 percent 通道（受百分比伤害抗性与护罩影响），
          // 回复量按原始量 amt 独立结算。
          const {removed: d, gained} = drainFrom({damage, heal, self, foe, log, state}, foe, amt, 'percent');
          if (d > 0 || gained > 0) emitBattleLog(log, `${self.name} 魂印吸取 ${foe.name} ${d} 点体力（恢复 ${gained} 点）`);
        }
      }
    }
  }
  return froze;
}

export const cangyueying3507 = defineSpirit({
  id: CANGYUEYING_ID,
  slug: 'cangyueying',
  name: '冥王·苍月影',
  soulId: 'effectIcon:1718',
  coreMoveIds: [36573, 25848, 25849, 36574, 31481],
  families: ['meta-cangyueying-3507'],
  assumptions: [
    '冥王·苍月影（1718）：若对手不处于冰封状态则当回合自身所有技能先制+1，改为吸取对手最大体力的1/3（boss无效）',
  ],
  soulMatch: (text) => typeof text === 'string'
    && (text.includes('若对手不处于冰封状态则当回合自身所有技能先制+1')
      || text.includes('若对手不处于冰封状态，则当回合自身所有技能先制+1'))
    && text.includes('吸取对手最大体力的1/3'),

  rules: {
    [RULE_CHANNELS.PRE_SKILL_HIT]: {
      priority: 20,
      fn: ({ state, self, target, move, strike, log, random, damage, heal, clearRound, blocksStatus, approx }) => {
        if (!isPvpBattle(state) || !isCangyueying1718(self) || !(self.hp > 0) || !(target?.hp > 0)) return false;
        cangyueyingPreSkill(state, self, target, move, { strike, log, random, damage, heal, clearRound, blocksStatus, approx });
        return true;
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (!self || !isCangyueying1718(self)) return false;
      const ts = ensureTraitState(self);
      const round = ctx.state?.round ?? ctx.round ?? 0;
      ts.cyyPrioRound = (foe?.statuses || []).some((s) => s.id === 16) ? -1 : round;
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (!self || !isCangyueying1718(self)) return false;
      const ts = ensureTraitState(self);
      const round = ctx.state?.round ?? ctx.round ?? 0;
      const active = ts.cyyPrioRound === round
        || (ts.cyyPrioRound !== -1 && ts.cyyPrioRound !== round && foe && !(foe.statuses || []).some((s) => s.id === 16));
      if (active) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 1980: 造成的攻击伤害若低于{0}则{1}回合内免疫并反弹自身受到的异常状态
    1980: {
      shape: 'nt',
      label: '低伤免疫并反弹异常',
      after(c, a, h) {
        if (!c.self || c.hit === false) return false;
        const dealt = c.dealt ?? c.attackDamage ?? 0;
        if (!(dealt < a[0])) return false;
        h.grantTurn(c.self, 191, a[1], {
          reflectStatus: true,
          spec: {op: 'reflectStatus'},
        });
        c.log?.(`${c.self.name} 造成的攻击伤害低于 ${a[0]}，${a[1]} 回合内免疫并反弹自身受到的异常状态`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(cangyueying3507);
export default cangyueying3507;
