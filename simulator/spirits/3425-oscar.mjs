/**
 * #3425 圣灵守护奥斯卡 (effectIcon:1030 & legacy effectIcon:740) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，双变体 `meta-oscar-740` / `meta-oscar-1030`）：
 *   1. 回合初 50% 令对手当回合属性技能失效（未触发则下次/下回合必封；携带 37198 圣元遗光阵时恒定 100%）；
 *   2. 攻击造成伤害的 50% 恢复自身体力；若回血 < 300，下回合增伤 50% (740) / 100% (1030) 且吸血翻倍至 100%。
 * - 专属核心技能 SideEffects (SE #1164 为多精灵共享，保留在 effects/meta-batch4a.mjs):
 *   - 792:  先出手令对手 1 回合攻击技能失效
 *   - 1226: {0} 回合内受攻伤 -{1} 固定值 + 回合末未受击吸取 {2} 体力
 *   - 2125: 圣元遗光阵（被动由奥斯卡魂印判定）
 *   - 2556: 星界圣令（开战/登场/回合末 熔/霜/灿之加护）
 *   - 2557: 消除对手回合类效果，成功则令对手陷入 3 种异常
 *   - 2558: 消除对手能力提升状态，成功则令对手陷入 3 种异常 (即时消强 -> skillEffect)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  registerSoulCompiler,
  ensureTraitState,
  ensureSideStateObj,
  hasTraitOp,
  materializeUncertainty,
  registerUncertaintyKind,
  rollUncertaintyBranch,
} from '../kernel/index.mjs';
import { applyOutgoingAmp, clearFoeStatUps, clearStageSign } from '../effects/ops.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { putStatus } from '../effects/conditional-status.mjs';

const eng = (idx) => engineStatusFromClient(idx);

registerUncertaintyKind('oscarBlock', {
  materialize(state, value, fact, context = {}) {
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f) return;
    f.traitState ??= {};
    const round = Number(fact.bornRound ?? state?.round ?? 0);
    if (value) {
      f.traitState['oscar:guaranteeBlock'] = { k: 'mark', a: 0, p: 0, l: 0, b: 0, e: 0 };
      if (context?.mode === 'live') {
        const foeSide = Number(fact.meta?.foeSide ?? (1 - side));
        const foeSlot = fact.meta?.foeSlot ?? state?.active?.[foeSide] ?? 0;
        const foe = state?.teams?.[foeSide]?.[foeSlot] ?? state?.fighters?.[foeSide];
        if (foe) {
          foe.effects ??= [];
          foe.effects.push({
            id: fact.meta?.soulId ?? 1030, kind: 'turn', turns: 1, hits: null, shield: null,
            bind: 'target', origin: 'soul', spec: { op: 'blockStatus', chance: 100 },
          });
        }
      }
    } else {
      const nextRoundOnly = fact.meta?.soulId === 740 ? 1 : 0;
      f.traitState['oscar:guaranteeBlock'] = { k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: nextRoundOnly };
    }
  },
  onObservedAction({ fact, act, cat, foeSide, foeSlot, round }) {
    if (fact.side !== foeSide || fact.slot !== foeSlot || cat !== 4 || fact.bornRound !== round) return;
    if (act.voided || act.failed) return { value: 1 };
    return { value: 0 };
  },
  lifecycle: { tickTurns: true, clearOnSwitchOut: true },
});

// =================== 星界圣令加护 (effectDes:561-563 / SE 2556) ===================
export const OSCAR_BLESSINGS = [
  { key: 'rong', name: '熔之加护', ids: [3, 20] },   // 烧伤(3)、焚烬(20)
  { key: 'shuang', name: '霜之加护', ids: [2, 16] }, // 冻伤(2)、冰封(16)
  { key: 'can', name: '灿之加护', ids: [10, 5] },    // 混乱(10)、麻痹(5)
];

function isOscarCarrier(f) {
  return Boolean(f && (f.monsterId === 3425 || (f.moves || []).some((m) => m.id === 38525)));
}

export function initOscarBlessings(state, side, log) {
  if (!state || side == null || side < 0) return false;
  const ss = ensureSideStateObj(state, side);
  if (!ss) return false;
  if (ss.oscarBlessings && typeof ss.oscarBlessings === 'object') return false;
  ss.oscarBlessings = { rong: true, shuang: true, can: true };
  log?.('己方战斗开始获得「熔之加护」「霜之加护」「灿之加护」');
  return true;
}

export function procOscarBlessingsEntry(state, side, fighter, log) {
  if (!state || side == null || side < 0 || !isOscarCarrier(fighter)) return false;
  const ss = ensureSideStateObj(state, side);
  if (!ss) return false;
  if (!ss.oscarBlessings || typeof ss.oscarBlessings !== 'object') {
    ss.oscarBlessings = { rong: true, shuang: true, can: true };
    return true;
  }
  let restored = false;
  for (const b of OSCAR_BLESSINGS) {
    if (!ss.oscarBlessings[b.key]) {
      ss.oscarBlessings[b.key] = true;
      restored = true;
    }
  }
  if (restored) log?.(`${fighter.name} 登场，已失效的星界加护重新生效`);
  return restored;
}

export function procOscarBlessingsTurnEnd(state, side, log) {
  if (!state || side == null || side < 0) return false;
  const bl = state.sideState?.[side]?.oscarBlessings;
  if (!bl || typeof bl !== 'object') return false;
  const active = state.fighters?.[side];
  if (!active || active.hp <= 0 || !active.statuses?.length) return false;
  const oscarOnField = isOscarCarrier(active);
  let any = false;
  for (const b of OSCAR_BLESSINGS) {
    if (!bl[b.key]) continue;
    const matched = active.statuses.some((s) => b.ids.includes(s.id));
    if (!matched) continue;
    active.statuses = active.statuses.filter((s) => !b.ids.includes(s.id));
    if (oscarOnField) {
      active.nextPriority = (active.nextPriority ?? 0) + 1;
      log?.(`${active.name} 触发「${b.name}」解除对应异常，下回合奥斯卡先制 +1`);
    } else {
      bl[b.key] = false;
      log?.(`${active.name} 触发「${b.name}」解除对应异常（奥斯卡不在场，该加护失效直至奥斯卡登场）`);
    }
    any = true;
  }
  return any;
}

// =================== 参数化双变体魂印编译器 (740 / 1030) ===================
export function compileOscarSoul(text) {
  const healPart = text.includes('每次攻击造成伤害的50%恢复自身体力') || text.includes('造成的攻击伤害50%额外恢复至自身体力');
  const blockPart = text.includes('100%令对手的属性技能失效') || text.includes('100%令对手的属性技能无效');
  if (!healPart || !blockPart) return null;
  const is740 = text.includes('攻击伤害提升50%');
  const is1030 = text.includes('攻击伤害提升100%');
  if (!is740 && !is1030) return null;
  const ampPct = is740 ? 50 : 100;
  const soulId = is740 ? 740 : 1030;
  return {
    supported: true,
    families: [is740 ? 'meta-oscar-740' : 'meta-oscar-1030'],
    assumptions: [
      is740
        ? '圣灵守护奥斯卡（740）：攻伤 50% 回血（<300 则下回合增伤 50% 且吸血翻倍）；50% 封对手属性技（未触发则下回合必封，携带圣元遗光阵时恒定 100%）。'
        : '圣灵守护奥斯卡（1030）：攻伤 50% 回血（<300 则下回合增伤 100% 且吸血翻倍）；50% 封对手属性技（未触发则下次必封，携带圣元遗光阵时恒定 100%）。',
    ],
    rules: [
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'oscarTurnStart', soulId, nextRoundOnly: is740 }] },
      { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }, { op: 'damagingAttack' }], then: [{ op: 'oscarOutgoing', ampPct }] },
      { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'oscarAfterAttack' }] },
    ],
  };
}

export const oscar3425 = defineSpirit({
  id: 3425,
  slug: 'oscar',
  name: '圣灵守护奥斯卡',
  soulId: 'effectIcon:1030',
  coreMoveIds: [38525, 25635, 25636, 31056, 37198],
  families: ['meta-oscar-1030', 'meta-oscar-740'],

  state: {
    stay: ['oscar:guaranteeBlock'],
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL]: {
      priority: 25,
      fn: ({ opponent, state, move }) => {
        if ((state?.boss ?? 0) !== 0 || Number(move?.Category) !== 4) return false;
        const guar = opponent?.traitState?.['oscar:guaranteeBlock'];
        if (!guar || guar.a !== 1) return false;
        if (guar.e === 1 && guar.b !== (state?.round ?? 0)) return false;
        if (!hasTraitOp(opponent, 'oscarTurnStart')) return false;
        if (opponent.moves?.some((m) => m.id === 37198)) return false;
        guar.a = 0;
        guar.b = 0;
        guar.e = 0;
        return true;
      },
    },
  },

  primitives: {
    oscarTurnStart(node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      const has2125 = ctx.self.moves?.some((m) => m.id === 37198);
      const prevGuar = st['oscar:guaranteeBlock'];
      const guarActive = prevGuar?.a === 1 && (!node.nextRoundOnly || prevGuar.b === round);
      // 1030 ("下一次") without 37198: keep guaranteeBlock armed until BLOCKS_FOE_STATUS_SKILL actually blocks a status move.
      if (!has2125 && guarActive && !node.nextRoundOnly) {
        return true;
      }
      const guaranteed = has2125 || guarActive;
      const fields = {
        side: ctx.side,
        slot: ctx.state?.active?.[ctx.side] ?? 0,
        bornRound: round,
        turns: 2,
        meta: {
          soulId: node.soulId ?? 1030,
          foeSide: 1 - ctx.side,
          foeSlot: ctx.state?.active?.[1 - ctx.side] ?? 0,
        },
      };
      if (guaranteed) {
        materializeUncertainty(ctx.state, 'oscarBlock', 1, fields, { mode: 'live', log: ctx.log, state: ctx.state });
      } else {
        rollUncertaintyBranch(ctx, 'oscarBlock', 0.5, fields);
      }
      return true;
    },

    oscarOutgoing(node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['oscar:doubleNext']?.b === round) {
        const ampPct = node.ampPct ?? 100;
        return applyOutgoingAmp(ctx, ampPct);
      }
      return false;
    },

    oscarAfterAttack(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      if (ctx.move && ![1, 2].includes(Number(ctx.move.Category))) return false;
      const dealt = ctx.dealt ?? 0;
      if (!(dealt > 0) && ctx.hit === false) return false;
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      const pct = st['oscar:doubleNext']?.b === round ? 1.0 : 0.5;
      const g = dealt > 0 ? ctx.heal(ctx.self, Math.floor(dealt * pct)) : 0;
      if (g < 300) {
        st['oscar:doubleNext'] = { k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0 };
      }
      return true;
    },
  },

  sideEffects: {
    792: {
      shape: '',
      after(c, _a, h) {
        if (c.movedFirst) h.grantTurn(c.target, 792, 1, { spec: { op: 'blockAttack' } });
      },
    },

    1226: {
      shape: 'tnn',
      after(c, a, h) {
        h.grantTurn(c.self, 1226, a[0], { spec: { op: 'incoming', kind: 'attack', flat: a[1] } });
        h.grantTurn(c.self, 1226, a[0], { spec: { op: 'turnEndNoHitDrain', amount: a[2] } });
      },
    },

    2125: {
      shape: '',
      after() {}, // passive check in Oscar's soul (increases blockStatus chance to 100%)
    },

    2556: {
      shape: '',
      hooks: ['onBattleStart', 'onEntry', 'turnEnd'],
      apply(c) {
        if (!c.state) return false;
        const side = c.side ?? c.state.fighters?.indexOf(c.self);
        if (side == null || side < 0) return false;
        if (c.hook === 'onBattleStart') return initOscarBlessings(c.state, side, c.log);
        if (c.hook === 'onEntry') return procOscarBlessingsEntry(c.state, side, c.self, c.log);
        if (c.hook === 'turnEnd') return procOscarBlessingsTurnEnd(c.state, side, c.log);
        return false;
      },
    },

    2557: {
      shape: 'DDD',
      skillEffect(c, a) {
        const res = c.clearRound(c.target);
        if (!res.blocked && res.cleared > 0) {
          for (const idx of a) {
            const sid = eng(idx);
            if (sid) putStatus(c, 'foe', sid, null);
          }
        }
      },
    },

    // 2558: 即时消强 -> skillEffect (原 conditional.mjs immediateStageEffects)
    2558: {
      shape: 'DDD',
      skillEffect(c, a) {
        if (clearFoeStatUps(c, c.target).changed) {
          for (const idx of a) {
            const sid = eng(idx);
            if (sid) putStatus(c, 'foe', sid, null);
          }
        }
      },
    },
  },
});

registerSpiritPlugin(oscar3425);
registerSoulCompiler('spirit:3425:soul', compileOscarSoul, { priority: 200 });
