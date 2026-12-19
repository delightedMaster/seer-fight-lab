/**
 * #3414 混沌魔君索伦森 (effectIcon:728) — Single-file autonomous spirit plugin.
 *
 * - 魂印「源」（`effectIcon:728` / `effectId:1011`，部分 `boss有效`）：
 *   - S1 登场消强封属（`boss无效`）：登场消除对手能力提升，成功则挂 2 回合回合类压强化
 *     （`sorenForbidStatUp`）与 1 次非回合类次数封属（`sorenBlockFoeStatus`，接入
 *     `RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL`）。
 *   - S2 法则级压级（`boss无效`）：回合开始至战阶结束（含 `ON_PRE_CAST_OBSERVE` `preNegation`）
 *     将对手高于自身的能力等级同步拉平至自身等级。
 *   - S3 无强 50% 挡伤/减伤（`boss有效`，Gap Audit L345 修复）：
 *     1. 回合开始判定先经 `applyHeroPreceptChance` + `hasLiangjie`（4800 亮节 / 英雄之诫 ≤50% 归零）
 *        再交由 `rollUncertaintyBranch` 分流；
 *     2. `sorenTurnStart` 设为 `tickTurns: true` 并在 `postRound` / 跨回合查询时清理过期 `soren:atkBlock`，
 *        杜绝未使用攻技时挡伤跨回合残留。
 *   - S4 有强战阶末续航反粉（`boss有效`，Gap Audit L345 修复）：
 *     战阶结束处于强化时恢复 1/3 最大体力（上限当前已损体力），并按实际回复量 `gained`
 *     （而非理论值 `cap`）附加等量百分比伤害。
 * - 专属 SideEffects（2 项；共享 `1217` 留存 `meta-batch9a.mjs`，`1215` 留存 `meta-shared.mjs`，通用 `1021` 留存 `conditional-stage.mjs`）：
 *   - 1216 (烈火净世击): 反转对手能力提升成功则恢复全部体力与全部技能 PP（**MUST** 挂 `hooks: ['skillEffect']`）
 *   - 1133 (混沌灭世决): 双方每有 a[0] 项能力等级相同附加 a[1] 点固定伤害
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  STAT_KEYS,
  clampStageTo,
  clearStageSign,
  hasStatUp,
  registerUncertaintyKind,
  rollUncertaintyBranch,
} from '../kernel/index.mjs';
import { applyChanneledDamage } from '../effects/ops.mjs';
import { reverseFoeUp } from '../effects/conditional-stage.mjs';
import { hasLockStatUp } from '../effects/spec-op-handlers.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { applyHeroPreceptChance } from '../equipment/characteristics.mjs';
import { hasLiangjie } from '../statuses.mjs';

export const SOREN_3414_ID = 3414;

registerUncertaintyKind('sorenTurnStart', {
  materialize(state, value, fact, context = {}) {
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f) return;
    const ts = ensureTraitState(f);
    const round = Number(fact.bornRound ?? state?.round ?? 0);
    if (value) {
      ts['soren:atkBlock'] = { k: 'times', a: 1, p: 0, l: 1, b: round, e: 0 };
      context?.log?.(`${f.name} 回合开始无能力提升，免疫对手下 1 次攻击伤害`);
    } else {
      ts['soren:red50Round'] = round;
      context?.log?.(`${f.name} 回合开始无能力提升，本回合受到的攻击伤害降低 50%`);
    }
  },
  onObservedAction({ fact, act, cat, foeSide, foeSlot }) {
    if (fact.side !== foeSide || fact.slot !== foeSlot || !(cat === 1 || cat === 2) || act.failed) return;
    return { drop: true };
  },
  // Gap Audit L345 S3: 当回合有效，允许正常回合递减
  lifecycle: { tickTurns: true, clearOnSwitchOut: true },
});

// ==================== 混沌魔君索伦森 (3414 / effectIcon:728) Helpers ====================

export function hasSorenSoul(f, _state = null) {
  return Boolean(f && f.monsterId === SOREN_3414_ID && f.soul?.id === 'effectIcon:728' && f.traits?.length > 0);
}

export function sorenClampFoeStages(self, foe, state, log) {
  if (!hasSorenSoul(self) || !isPvpBattle(state) || !self || !foe || self.hp <= 0 || foe.hp <= 0) return false;
  const forbidUp = (self.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'sorenForbidStatUp',
  );
  let changed = false;
  for (const k of STAT_KEYS) {
    const selfStage = self.stages?.[k] ?? 0;
    const limit = forbidUp ? Math.min(selfStage, 0) : selfStage;
    if (clampStageTo(foe, k, limit)) {
      changed = true;
    }
  }
  if (changed) {
    log?.(`${self.name} 魂印压制生效，${foe.name} 能力等级被同步下压`);
  }
  return changed;
}

export function sorenBlocksIncomingAttackDmg(target, _attacker, amount, { state = null, ignoreAttackImmune = false, log = null } = {}) {
  if (!(amount > 0) || !target?.traitState) return { blocked: false };
  const blk = target.traitState['soren:atkBlock'];
  if (blk?.a !== 1) return { blocked: false };
  if (state?.round != null && blk.b != null && blk.b !== state.round) {
    delete target.traitState['soren:atkBlock'];
    return { blocked: false };
  }
  if (ignoreAttackImmune) return { blocked: false };
  blk.a = 0;
  delete target.traitState['soren:atkBlock'];
  log?.(`${target.name} 魂印免疫了本次攻击伤害`);
  return { blocked: true };
}

export function clearSorenStayState(f) {
  if (!f?.traitState) return;
  delete f.traitState['soren:atkBlock'];
  delete f.traitState['soren:red50Round'];
}

function resolveSorenBlockChancePct(self, log) {
  let pct = applyHeroPreceptChance(self, 50);
  if (pct > 0 && pct <= 50 && hasLiangjie(self)) {
    log?.(`${self.name} 处于亮节，${pct}% 的攻击免疫概率下降至 0`);
    pct = 0;
  }
  return pct;
}

// ==================== 单文件插件注册 ====================

export const suolunsen3414 = defineSpirit({
  id: SOREN_3414_ID,
  slug: 'suolunsen',
  name: '混沌魔君索伦森',
  soulId: 'effectIcon:728',
  coreMoveIds: [30992, 25604, 25605, 30994, 30995],
  soulTextIncludes: ['消除对手能力提升状态', '高于自身的能力等级'],
  families: ['meta-soren-3414'],
  assumptions: [
    '混沌魔君索伦森（728）：登场消强，成功则以回合类效果封敌2回合强化并令敌下次属性技无效（boss无效）；每回合初至战阶末将敌高于自身的能力等级同步至自身（boss无效）；回合初未强化则50%免疫敌下次攻伤，未触发则当回合受攻-50%（boss有效）；战阶末处于强化则回1/3最大体力并附等量粉伤，上限为当前已损体力（boss有效）',
  ],

  state: {
    stay: ['soren:atkBlock', 'soren:red50Round'],
  },

  rules: {
    // S2: 对手出手前（preNegation）执行法则级能力等级压制
    [RULE_CHANNELS.ON_PRE_CAST_OBSERVE]: {
      priority: 40,
      fn: ({ phase, target, self, state, log }) => {
        if (phase !== 'preNegation') return false;
        return sorenClampFoeStages(target, self, state, log);
      },
    },

    // S3: Phase 9 BLOCK 攻击伤害免疫（可被 ignoreAttackImmune 穿透）
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 40,
      fn: ({ target, attacker, amount, state, ignoreAttackImmune, log }) =>
        Boolean(sorenBlocksIncomingAttackDmg(target, attacker, amount, { state, ignoreAttackImmune, log }).blocked),
    },

    // S1: 登场消强附带的非回合类次数封属（令对手下 1 次属性技能无效）
    [RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL]: {
      priority: 40,
      fn: ({ opponent, move }) => {
        if (Number(move?.Category) !== 4 || !opponent?.effects?.length) return false;
        const fx = opponent.effects.find(
          (e) => !e.delay && e.spec?.op === 'sorenBlockFoeStatus' && (e.hits == null || e.hits > 0),
        );
        if (!fx) return false;
        fx.hits -= 1;
        if (fx.hits <= 0) opponent.effects = opponent.effects.filter((e) => e !== fx);
        return true;
      },
    },

    // S3 (Gap Audit L345): 回合结束时清理未消耗的当回合挡伤
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 40,
      fn: ({ phase, state, fs, endOrder }) => {
        if (phase !== 'postRound') return false;
        const round = state?.round ?? 0;
        const list = endOrder || fs || state?.fighters || [];
        let fired = false;
        for (const f of list) {
          const blk = f?.traitState?.['soren:atkBlock'];
          if (!blk) continue;
          if ((blk.l ?? 1) <= 1 && (blk.b == null || blk.b <= round)) {
            delete f.traitState['soren:atkBlock'];
            fired = true;
          } else if (blk.l > 1) {
            blk.l -= 1;
            fired = true;
          }
        }
        return fired;
      },
    },
  },

  timings: {
    onEntry(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0 || foe.hp <= 0 || isApprox(ctx)) return false;
      if (!isPvpBattle(ctx)) return false;
      if (!hasStatUp(foe) || ctx.blocksClearStatUp?.(foe) || hasLockStatUp(foe)) return false;

      const upCnt = STAT_KEYS.filter((k) => (foe.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(foe, 'up')) return false;
      ctx.log?.(`${self.name} 登场消除了 ${foe.name} 的能力提升状态`);
      procStatUpClearedAuras(foe, self, upCnt, ctx);

      if (!Array.isArray(self.effects)) self.effects = [];
      self.effects = self.effects.filter(
        (e) => !(e.id === 728 && (e.spec?.op === 'sorenForbidStatUp' || e.spec?.op === 'sorenBlockFoeStatus')),
      );
      // 回合类效果（可被对手消回合消除）
      self.effects.push({
        id: 728, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
        spec: { op: 'sorenForbidStatUp' },
      });
      // 非回合类次数封属（绑定在索伦森自身，对手切宠保留、索伦森下场消失）
      self.effects.push({
        id: 728, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', countBased: true,
        spec: { op: 'sorenBlockFoeStatus' },
      });
      ctx.log?.(`${self.name} 令对手 2 回合内无法处于能力提升状态，且下 1 次属性技能无效`);
      return true;
    },

    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const state = ctx.state;
      if (!self || self.hp <= 0 || isApprox(ctx)) return false;

      if (isPvpBattle(state)) {
        sorenClampFoeStages(self, foe, state, ctx.log);
      }
      if (!hasStatUp(self)) {
        const round = getRound(ctx);
        const effPct = resolveSorenBlockChancePct(self, ctx.log);
        rollUncertaintyBranch(ctx, 'sorenTurnStart', effPct / 100, {
          side: ctx.side,
          slot: state?.active?.[ctx.side] ?? 0,
          bornRound: round,
        });
      }
      return true;
    },

    beforeSkill(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      return sorenClampFoeStages(getSelf(ctx), getFoe(ctx), ctx.state, ctx.log);
    },

    afterSkill(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      return sorenClampFoeStages(getSelf(ctx), getFoe(ctx), ctx.state, ctx.log);
    },

    afterFoeAction(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      return sorenClampFoeStages(getSelf(ctx), getFoe(ctx), ctx.state, ctx.log);
    },

    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!self) return false;
      if (self.traitState?.['soren:red50Round'] === getRound(ctx)) {
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
        if (!isApprox(ctx)) ctx.log?.(`${self.name} 魂印生效，当回合受到的攻击伤害减少 50%`);
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx)) return false;

      let fired = false;
      if (isPvpBattle(ctx)) {
        fired = sorenClampFoeStages(self, foe, ctx.state, ctx.log) || fired;
      }
      if (!hasStatUp(self)) return fired;
      const missing = Math.max(0, self.maxHp - self.hp);
      const cap = Math.min(missing, Math.floor(self.maxHp / 3));
      if (cap <= 0) return fired;
      // S4 (Gap Audit L345): 吃月亮/粉伤必须使用实际回复量 gained
      const gained = ctx.heal(self, cap);
      let dealt = 0;
      if (gained > 0 && foe && foe.hp > 0) {
        dealt = applyChanneledDamage(ctx, foe, gained, 'percent');
      }
      ctx.log?.(`${self.name} 战阶结束魂印恢复 ${gained} 点体力并造成 ${dealt} 点百分比伤害`);
      return true;
    },
  },

  // 仅注册 2 项 3414 专属 SideEffect（共享 1217 留存 meta-batch9a.mjs，1215 留存 meta-shared.mjs，通用 1021 留存 conditional-stage.mjs）
  sideEffects: {
    // 1216 (烈火净世击): 反转对手能力提升状态，反转成功则恢复自身全部体力与全部技能PP（必须挂 skillEffect）
    1216: (h) => ({
      shape: '',
      label: '反强成功回满体与全PP',
      hooks: ['skillEffect'],
      apply(c) {
        const flipped = reverseFoeUp({ ...c, h });
        if (!Object.keys(flipped).length) return false;
        const gained = h.skillHeal(c, c.self, c.self.maxHp);
        for (const sl of c.self.moves || []) {
          if (sl.maxPp != null) sl.pp = sl.maxPp;
        }
        c.log?.(`${c.self.name} 反转对手强化成功，恢复全部体力（+${gained}）与全部技能 PP`);
        return true;
      },
    }),

    // 1133 (混沌灭世决): 双方每有{0}项能力等级相同，附加{1}点固定伤害
    1133: {
      shape: 'nn',
      label: '同级能力附加固定伤害',
      after(c, a) {
        if (!c.target || c.target.hp <= 0 || a[0] <= 0) return false;
        const same = STAT_KEYS.filter((k) => (c.self.stages?.[k] ?? 0) === (c.target.stages?.[k] ?? 0)).length;
        if (same < a[0]) return false;
        const dmg = Math.floor(same / a[0]) * a[1];
        if (dmg <= 0) return false;
        const dealt = applyChanneledDamage(c, c.target, dmg, 'fixed');
        c.log?.(`${c.self.name} 与对手有 ${same} 项能力等级相同，附加 ${dealt} 点固定伤害`);
        return dealt > 0;
      },
    },
  },
});

registerSpiritPlugin(suolunsen3414, { replace: true });
