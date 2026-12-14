/**
 * #4622 希拓 (effectIcon:1829) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 回合初 100% 令对手烧伤 (id 3)；对手烧伤且希拓在场存活时无法恢复体力；
 *   2. 回合末对手处于烧伤则附加 战意×10 点真实伤害；
 *   3. 回合末获得 2 + 己方场下存活含火系衍生精灵数 层战意（上限 20，下场保留）；
 *      每层战意：固定/百分比伤害减伤 4%、攻击伤害 +5%；
 *   4. 战意达 10 层后永久获得「命运庇护」（下场保留）。
 * - 专属核心技能 SideEffects:
 *   - 1287: 吸取对手能力提升，吸取成功则下 {0} 次受到的攻击伤害减少 {1}%
 *   - 2126: 技能无效时消除对手回合类效果、能力提升效果，令对手焚烬 (20)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  fighterSide,
  isPvpBattle,
  emitBattleLog,
  hasTraitOp,
  isApprox,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  clearStageSign,
} from '../effects/ops.mjs';
import {
  applyStatusResult,
  isFireTypeId,
} from '../statuses.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import { hasLockStatUp } from '../effects/spec-op-handlers.mjs';

export function isXituoFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:4622:turnStart')
    || hasTraitOp(fighter, 'spirit:4622:turnEnd')
    || hasTraitOp(fighter, 'xituoTurnStart')
    || hasTraitOp(fighter, 'xituoTurnEnd')
    || (fighter?.monsterId === 4622 && fighter?.soul?.id === 'effectIcon:1829');
}

/** 战意层数（0..20，下场保留）。 */
export function xituoWillLayers(f) {
  return Math.max(0, Math.min(20, f?.traitState?.xituoWill ?? 0));
}

/** 命运庇护（战意 >= 10 后永久获得，下场保留）：所有 >0 异常抗性提至 100%，全免抗性归 0。 */
export function xituoHasDestinyShelter(f) {
  return Boolean(f?.traitState?.xituoDestinyShelter || f?.traitState?.['xituo:destinyShelter']?.a === 1);
}

/** 常驻效果：希拓在场存活且对手处于烧伤 (id 3) 状态 → 对手无法恢复体力。 */
export function xituoBlocksFoeHeal(target, state = null) {
  if (!target || !state || !isPvpBattle(state)) return false;
  if (!(target.statuses || []).some((s) => s.id === 3)) return false;
  const tSide = fighterSide(state, target);
  const opp = tSide >= 0
    ? state.fighters?.[1 - tSide]
    : state.fighters?.find((f) => f && f !== target);
  return Boolean(opp && opp.hp > 0 && isXituoFighter(opp));
}

/** 战意粉伤减免倍率：每层减少固定/百分比伤害 4%（20 层减 80%）。 */
export function xituoPinkDamageScale(defender, channel, state = null) {
  if (!isXituoFighter(defender) || (state && !isPvpBattle(state))) return 1;
  if (channel !== 'fixed' && channel !== 'percent') return 1;
  const layers = xituoWillLayers(defender);
  if (layers <= 0) return 1;
  return Math.max(0, 1 - 0.04 * layers);
}

function inflictStatus(victim, source, statusId, ctx, turns = null) {
  if (!victim || victim.hp <= 0 || statusId == null) return false;
  const rng = typeof ctx?.random === 'function' ? ctx.random : Math.random;
  const log = typeof ctx?.log === 'function' ? ctx.log : () => {};
  if (ctx?.blocksStatus?.(victim, statusId)) return false;
  return applyStatusResult(victim, statusId, turns, log, source, rng)?.succeeded ?? false;
}

function dealChanneledSafe(ctx, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount ?? 0));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof ctx?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof ctx.applyPink === 'function') && (!needTrue || typeof ctx.applyTrue === 'function')) {
      return applyChanneledDamage(ctx, target, amt, channel);
    }
    return ctx.damage(target, amt, { channel, source: ctx.self });
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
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

function stealFoeUpSafe(h, c) {
  if (!c?.target || !c?.self) return false;
  if (h?.applyStageVector) {
    const got = takeFoeUp({ ...c, h });
    return Object.keys(got).length > 0;
  }
  if (hasLockStatUp(c.target)) {
    c.log?.(`${c.target.name} 的能力提升受到保护，无法被吸取`);
    return false;
  }
  let stolenCount = 0;
  for (const k of STAT_KEYS) {
    const v = c.target.stages?.[k] ?? 0;
    if (v > 0) {
      c.target.stages[k] = 0;
      if (!c.canStage || c.canStage(c.self, v)) addStage(c.self, k, v);
      stolenCount += 1;
    }
  }
  if (stolenCount > 0) {
    c.log?.(`${c.self.name} 吸取了 ${c.target.name} 的能力提升`);
    procStatUpClearedAuras(c.target, c.self, stolenCount, safeStatusCtx(c));
    return true;
  }
  return false;
}

function clearFoeRoundEffects(c) {
  const target = c?.target;
  if (!target) return { cleared: false, blocked: false, count: 0 };
  if (typeof c.clearRound === 'function') {
    const res = c.clearRound(target);
    if (typeof res === 'boolean') return { cleared: res, blocked: false, count: res ? 1 : 0 };
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    return { cleared: !blocked && count > 0, blocked, count };
  }
  const keep = [];
  let removed = 0;
  for (const e of target.effects || []) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null && e.origin !== 'trait') {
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

function clearFoeStatUpsSafe(c) {
  const target = c?.target;
  if (!target) return false;
  const upKeys = STAT_KEYS.filter((k) => (target.stages?.[k] ?? 0) > 0).length;
  if (upKeys <= 0) return false;
  const changed = clearStageSign(target, 'up');
  if (changed) {
    c.log?.(`${target.name} 的能力提升状态被消除`);
    procStatUpClearedAuras(target, c.self, upKeys, safeStatusCtx(c));
  }
  return changed;
}

export const xituo4622 = defineSpirit({
  id: 4622,
  slug: 'xituo',
  name: '希拓',
  soulId: 'effectIcon:1829',
  coreMoveIds: [37218, 28659, 28660, 37221, 37222],
  soulTextIncludes: ['命运庇护', '战意', '烧伤'],
  families: ['meta-xituo-4622'],
  assumptions: [
    '希拓（1829）：回合初100%令敌烧伤；敌烧伤时无法回血且回合末附战意×10真伤；回合末获2层+场下火系衍生数战意（每层固粉减伤4%/攻伤+5%，限20层下场保留），满10层获命运庇护（boss无效）',
  ],

  timings: {
    turnStart(ctx) {
      const { self } = ctx;
      const foe = ctx.target ?? ctx.foe;
      if (!self || !foe || self.hp <= 0 || foe.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      return inflictStatus(foe, self, 3, ctx, null);
    },

    modifyOutgoing(ctx) {
      const { self } = ctx;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      const layers = xituoWillLayers(self);
      if (layers <= 0) return false;
      ctx.outgoingMul = (ctx.outgoingMul ?? 1) * (1 + 0.05 * layers);
      return true;
    },

    modifyIncoming(ctx) {
      const { self } = ctx;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      // 战意仅减固定伤害与百分比伤害，不减红伤
      if (ctx.channel !== 'fixed' && ctx.channel !== 'percent') return false;
      const layers = xituoWillLayers(self);
      if (layers <= 0) return false;
      ctx.incomingMul = (ctx.incomingMul ?? 1) * Math.max(0, 1 - 0.04 * layers);
      return true;
    },

    turnEnd(ctx) {
      const { self } = ctx;
      const foe = ctx.target ?? ctx.foe;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const ts = ensureTraitState(self);
      const currentWill = xituoWillLayers(self);

      // ① 若对手处于烧伤 -> 附加 战意×10 点真实伤害
      if (foe && foe.hp > 0 && (foe.statuses || []).some((s) => s.id === 3) && currentWill > 0) {
        const dmg = currentWill * 10;
        const dealt = dealChanneledSafe(ctx, foe, dmg, 'trueDamage');
        emitBattleLog(ctx.log, `${self.name} 战意（${currentWill} 层）灼烧 ${foe.name}，附加 ${dealt} 点真实伤害`);
      }

      // ② 获得 2 + 己方场下存活含火系精灵数 层战意（上限 20，下场保留）
      const mySide = fighterSide(ctx.state, self);
      const types = ctx.data?.types ?? ctx.state?.data?.types ?? null;
      let benchFire = 0;
      if (mySide >= 0 && Array.isArray(ctx.state?.teams?.[mySide])) {
        for (const m of ctx.state.teams[mySide]) {
          if (m && m !== self && m.hp > 0 && !m.vanished && isFireTypeId(m.type, types)) {
            benchFire += 1;
          }
        }
      }
      const gain = 2 + benchFire;
      const nextWill = Math.min(20, currentWill + gain);
      ts.xituoWill = nextWill;
      emitBattleLog(ctx.log, `${self.name} 获得 ${gain} 层战意（基础 2 + 场下火系 ${benchFire}，当前 ${nextWill} 层）`);

      // ③ 战意 >= 10 时永久获得「命运庇护」（下场保留）
      if (nextWill >= 10 && !xituoHasDestinyShelter(self)) {
        ts.xituoDestinyShelter = true;
        ts['xituo:destinyShelter'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
        emitBattleLog(ctx.log, `${self.name} 战意达到 10 层，永久获得「命运庇护」`);
      }
      return true;
    },
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_HEAL]: {
      priority: 30,
      fn: ({ fighter, state }) => xituoBlocksFoeHeal(fighter, state),
    },
    [RULE_CHANNELS.PINK_INCOMING_SCALE]: {
      priority: 10,
      fn: ({ fighter, channel, state, benchBypass }) => (benchBypass ? 1 : xituoPinkDamageScale(fighter, channel, state)),
    },
  },

  sideEffects: {
    // 1287: 吸取对手能力提升，吸取成功则下{0}次受到的攻击伤害减少{1}% (即时吸强 -> skillEffect)
    1287: {
      shape: 'np',
      label: '吸强成功获次减攻伤',
      skillEffect(c, a, h) {
        if (!c.self || !c.target) return false;
        const [hits, reducePct] = a;
        if (!stealFoeUpSafe(h, c)) return false;
        h.grantTurn(c.self, 1287, null, {
          bind: 'self',
          countBased: true,
          spec: { op: 'incoming', kind: 'attack', pct: reducePct, left: hits },
        });
        c.log?.(`${c.self.name} 吸取能力提升成功，下 ${hits} 次受到的攻击伤害减少 ${reducePct}%`);
        return true;
      },
    },

    // 2126: 技能无效时，消除对手回合类效果、能力提升效果，令对手焚烬
    2126: {
      shape: '',
      hooks: ['voided'],
      label: '无效消回合消强并焚烬',
      apply(c) {
        if (!c.self || !c.target) return false;
        clearFoeRoundEffects(c);
        clearFoeStatUpsSafe(c);
        if (c.target.hp > 0) safePutStatus(c, 'foe', 20, null); // 焚烬 (id 20)
        return true;
      },
    },
  },
});

registerSpiritPlugin(xituo4622);
