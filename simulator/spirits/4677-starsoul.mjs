/**
 * #4677 星辰万象·天启星魂 (effectIcon:1879) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-starsoul-1879`）：
 *   1. 双攻合并计算：计算攻击伤害时双攻视为二者之和；
 *   2. 特殊攻击先制 +1，物理攻击造成的攻击伤害额外吸取对手双防之和 30% 体力；
 *   3. 登场星启：先解除自身异常，再依双攻大小获 2 回合星赐（物攻更高免疲惫）或星哲（特攻更高免害怕），双攻相等不附加，双持免控；
 *   4. 异常流转：本回合有异常状态结束转动星盘 1 刻，下回合受到伤害减少 99%、回合末清对手 1 技能 PP 并预约下回合末星启；
 *   5. 满 12 刻进入回返期：免疫对手攻击，每回合触发「覆宙星回」（120 神秘·轮回系伤害）并回返 1 刻。
 * - 专属核心技能 SideEffects:
 *   - 802:  宙始星刻：{0} 回合内免疫控制类异常状态 (`immuneControl`)
 *   - 976:  断回合成功令对手下 {0} 次属性技能无效 (hits: a[0], `blockStatus`)
 *   - 1060: 偷取对手能力提升，成功则对手下 {0} 回合攻击技能无效 (即时偷强 -> `skillEffect`)
 *   - 2207: 宙始星刻：自身异常状态剩余回合数 -{0}（最多减少至 1）
 *   - 2208: 威力提升星盘刻度 × {0}（回返期翻倍）
 *   - 2209: 附加/吸取星盘刻度 × {0}（普通期固定吸血，回返期真实伤害 + 自身恢复等量）
 *   - 2210: 魂·天忤太虚：单持星赐转物攻、单持星哲转特攻，依个体值分级威力（100~180）与本系加成
 *   - 2218: 自身处于 {1} 异常则全属性 +{2}，否则自身陷入 {1} {0} 回合
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
} from '../kernel/index.mjs';
import { applyOutgoingAmp, drainFrom } from '../effects/ops.mjs';
import { STATUS_DEFS, applyStatus, engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';

const STAR_SOUL_ID = 4677;
const eng = (idx) => engineStatusFromClient(idx);

// =================== 导出的星盘与技能计算辅助工具 ===================

export function starDialTicks(f) {
  return Math.max(0, Math.min(12, f?.traitState?.['counter:starDial']?.n ?? 0));
}

export function isStarDialReturning(f) {
  return f?.traitState?.['star:returning']?.a === 1;
}

/** 实机 id1470 / id2210 天赋分级威力表（0~10:100, 11~20:120, 21~25:140, 26~30:160, 31:180）。 */
export function ivTierPower(iv) {
  const v = Number.isInteger(iv) ? iv : 31;
  if (v <= 10) return 100;
  if (v <= 20) return 120;
  if (v <= 25) return 140;
  if (v <= 30) return 160;
  return 180;
}

/** id2210 魂·天忤太虚：单持星赐(29)转物攻(1)，单持星哲(33)转特攻(2)，双持或均无时不转化(null)。 */
export function resolveTianwuCategory(self) {
  const hasXingci = (self?.statuses || []).some((s) => s.id === 29);
  const hasXingzhe = (self?.statuses || []).some((s) => s.id === 33);
  if (hasXingci && !hasXingzhe) return 1;
  if (hasXingzhe && !hasXingci) return 2;
  return null;
}

/** 星赐(29)免疲惫(6)、星哲(33)免害怕(7)、双持免所有控制类异常 */
export function starSoulBlocksStatus(holder, statusId) {
  if (!holder || holder.monsterId !== STAR_SOUL_ID) return false;
  const hasXingci = (holder.statuses || []).some((s) => s.id === 29);
  const hasXingzhe = (holder.statuses || []).some((s) => s.id === 33);
  if (hasXingci && hasXingzhe && STATUS_DEFS[statusId]?.control) return true;
  if (hasXingci && statusId === 6) return true; // 疲惫
  if (hasXingzhe && statusId === 7) return true; // 害怕
  return false;
}

export function performStarQi(self, statusEndRound, log, random) {
  const st = ensureTraitState(self);
  if ((self.statuses?.length ?? 0) > 0) {
    clearStatuses(self, { round: statusEndRound, log, random });
    st['star:statusEndedRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: statusEndRound, e: 0 };
    log?.(`${self.name} 星启解除自身异常状态`);
  }
  const atk = self.stats?.atk ?? 300;
  const spAtk = self.stats?.spAtk ?? 300;
  if (atk > spAtk) {
    applyStatus(self, 29, 2, log, self, false, random, { convert: true });
  } else if (spAtk > atk) {
    applyStatus(self, 33, 2, log, self, false, random, { convert: true });
  }
  // 双攻相等（atk === spAtk）时星启不附加星赐或星哲
}

// =================== 魂印执行原语 ===================

export function starSoulEntry(_node, ctx) {
  if (ctx.approx) return false;
  // 每次登场进行星启：先解除自身异常（若清除成功记录当/下回合异常结束），再依双攻大小获 2 回合星赐(29)或星哲(33)（双攻相等不附加）
  const curRound = ctx.state?.round ?? 0;
  const targetRound = (curRound === 0 || ctx.state?.phase === 'switch') ? curRound + 1 : curRound;
  performStarQi(ctx.self, targetRound, ctx.log, ctx.random);
  // 满 12 刻回返期切换登场当回合同步授予可穿盔免攻（避免与 turnStart 重复叠加）
  if (ctx.self.hp > 0 && isStarDialReturning(ctx.self) && (ctx.self.attackImmuneTurns ?? 0) < 1) {
    ctx.grantAttackImmune?.(ctx.self, { turns: 1 });
  }
  return true;
}

export function starSoulPrio(_node, ctx) {
  if (!ctx.move) return false;
  let effCat = Number(ctx.move.Category);
  if (ctx.move.SideEffect?.includes(2210) || ctx.move.ID === 28810) {
    const hasXingci = (ctx.self?.statuses || []).some((s) => s.id === 29);
    const hasXingzhe = (ctx.self?.statuses || []).some((s) => s.id === 33);
    if (hasXingzhe && !hasXingci) effCat = 2;
    else if (hasXingci && !hasXingzhe) effCat = 1;
    if (effCat !== Number(ctx.move.Category)) ctx.effectiveCategory = effCat;
  }
  if (effCat === 2) {
    ctx.priorityAdd += 1;
    return true;
  }
  return false;
}

export function starSoulOutgoing(_node, ctx) {
  // 计算攻击伤害时双攻视为二者之和：走 ampExtraMuls 独立乘区，既不与星赐/晨曦误加算，也不被星合变威力回滚
  const a = ctx.self.stats?.atk ?? 300;
  const sa = ctx.self.stats?.spAtk ?? 300;
  const effCat = Number(ctx.overrideCategory ?? ctx.move?.Category);
  const used = effCat === 2 ? sa : a;
  if (used > 0) {
    const mul = (a + sa) / used;
    if (mul !== 1) return applyOutgoingAmp(ctx, (mul - 1) * 100, { extra: true });
    return true;
  }
  return false;
}

export function starSoulAfterAttack(_node, ctx) {
  if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
  if (!ctx.move) return false;
  let effCat = Number(ctx.move.Category);
  if (ctx.move.SideEffect?.includes(2210) || ctx.move.ID === 28810) {
    const hasXingci = (ctx.self?.statuses || []).some((s) => s.id === 29);
    const hasXingzhe = (ctx.self?.statuses || []).some((s) => s.id === 33);
    if (hasXingci && !hasXingzhe) effCat = 1;
    else if (hasXingzhe && !hasXingci) effCat = 2;
  }
  if (effCat === 1) {
    const amt = Math.floor(((ctx.foe.stats.def + ctx.foe.stats.spDef) * 30) / 100);
    drainFrom(ctx, ctx.foe, amt, 'percent');
    return true;
  }
  return false;
}

export function starSoulTurnStart(_node, ctx) {
  if (ctx.approx || ctx.self.hp <= 0 || !isStarDialReturning(ctx.self)) return false;
  // 回返期间：每回合免疫对手的攻击（若本回合登场已授予则不重复叠加）
  if ((ctx.self.attackImmuneTurns ?? 0) < 1) {
    ctx.grantAttackImmune?.(ctx.self, { turns: 1 });
  }
  return true;
}

export function starSoulExtraAction(_node, ctx) {
  if (ctx.approx || ctx.self.hp <= 0 || !isStarDialReturning(ctx.self)) return false;
  if (ctx.switched) return false;
  const st = ensureTraitState(ctx.self);
  const round = ctx.state?.round ?? 0;
  if (st['star:extraActionRound']?.b === round) return false;
  st['star:extraActionRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
  const dial = st['counter:starDial'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  // 额外行动触发覆宙星回（effectDes 438：附加 120 点神秘·轮回系(123)额外行动伤害并令星盘回返 1 个刻度；被控亦触发）
  if (ctx.foe?.hp > 0) {
    const eff = ctx.effectiveness ? ctx.effectiveness(123, ctx.foe.type) : 1;
    const raw = Math.floor(120 * eff);
    const dealt = raw > 0
      ? ctx.damage(ctx.foe, raw, { channel: 'direct', source: ctx.self, extraAction: true, nonSkillDamage: true, moveType: 123 })
      : 0;
    ctx.log?.(`${ctx.self.name} 额外行动触发「覆宙星回」，对 ${ctx.foe.name} 造成 ${dealt} 点神秘·轮回系伤害（克制 ×${eff}）`);
  }
  dial.n = Math.max(0, dial.n - 1);
  st['counter:starDial'] = dial;
  if (dial.n <= 0) st['star:returning'].a = 0;
  return true;
}

export function starSoulTurnEnd(_node, ctx) {
  if (ctx.approx || ctx.self.hp <= 0) return false;
  const st = ensureTraitState(ctx.self);
  const round = ctx.state?.round ?? 0;
  const dial = st['counter:starDial'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  if (isStarDialReturning(ctx.self)) {
    // 回返期间（刻度回返至 0 前）不再转动星盘；覆宙星回已迁移至标准 extraAction 时点执行
    return false;
  }
  // 上回合转动星盘预约的「下回合末星启」：先执行星启（若清除残余星赐/星哲则立即触发当回合异常结束）
  if (st['star:nextStarQiRound']?.b === round) {
    st['star:nextStarQiRound'].b = -1;
    performStarQi(ctx.self, round, ctx.log, ctx.random);
  }
  // 本回合有异常状态结束（自然到期 / 2207 / 星启解除砥砺或残余星赐星哲）-> 转动星盘 1 刻
  if (st['star:statusEndedRound']?.b === round) {
    dial.n = Math.min(12, dial.n + 1);
    st['counter:starDial'] = dial;
    // 下回合伤害额外减少 99%（红/固/粉伤）+ 战斗阶段末随机清对手 1 技能 PP + 下回合末再次星启
    st['star:dialGuard'] = { k: 'counter', a: 1, p: 0, l: 1, b: round, e: 0 };
    st['star:nextStarQiRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0 };
    ctx.log(`${ctx.self.name} 星盘转动至第 ${dial.n} 刻（下回合伤害额外减少 99% 且预约下回合末星启）`);
    if (dial.n >= 12) {
      st['star:returning'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      ctx.log(`${ctx.self.name} 星盘满 12 刻，进入回返期！`);
    }
    return true;
  }
  return false;
}

export const STAR_SOUL_1879_ASSUMPTION =
  '星辰万象·天启星魂（1879）：双攻合并计算，特攻先+1，物攻后吸对手双防 30%；登场星启（星赐免疲惫/星哲免害怕/双持免控）；异常流转转动星盘，12 刻进入回返免攻并每回合在额外行动节点自动触发覆宙星回（120 神秘·轮回系额外行动伤害）。';

export function compileStarSoul1879(text) {
  if (typeof text !== 'string' || !text.includes('天启星魂每次登场时进行星启') || !text.includes('转动星盘1刻')) return null;
  return {
    supported: true,
    families: ['meta-starsoul-1879'],
    assumptions: [STAR_SOUL_1879_ASSUMPTION],
    rules: [
      { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulEntry' }] },
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulTurnStart' }] },
      { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulPrio' }] },
      { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }, { op: 'damagingAttack' }], then: [{ op: 'starSoulOutgoing' }] },
      { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulAfterAttack' }] },
      { hook: 'extraAction', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulExtraAction' }] },
      { hook: 'unbeatenEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulTurnEnd' }] },
    ],
  };
}

// =================== 精灵插件定义 ===================

export const starsoul4677 = defineSpirit({
  id: STAR_SOUL_ID,
  slug: 'starsoul',
  name: '星辰万象·天启星魂',
  soulId: 'effectIcon:1879',
  coreMoveIds: [37512, 37513, 37514, 37515, 28810],
  compilerPriority: 200,
  soulMatch: (text) => typeof text === 'string' && text.includes('天启星魂每次登场时进行星启') && text.includes('转动星盘1刻'),
  families: ['meta-starsoul-1879'],
  assumptions: [STAR_SOUL_1879_ASSUMPTION],

  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulEntry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulTurnStart' }] },
    { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulPrio' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }, { op: 'damagingAttack' }], then: [{ op: 'starSoulOutgoing' }] },
    { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulAfterAttack' }] },
    { hook: 'extraAction', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulExtraAction' }] },
    { hook: 'unbeatenEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'starSoulTurnEnd' }] },
  ],

  primitives: {
    starSoulEntry,
    starSoulTurnStart,
    starSoulPrio,
    starSoulOutgoing,
    starSoulAfterAttack,
    starSoulExtraAction,
    starSoulTurnEnd,
  },

  state: {
    stay: ['star:dialGuard', 'star:nextStarQiRound'],
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 40,
      fn: ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && starSoulBlocksStatus(fighter, id),
    },
  },

  sideEffects: {
    // 802: 宙始星刻：{0} 回合内免疫控制类异常状态
    802: {
      shape: 't',
      after(c, a, h) {
        h.grantTurn(c.self, 802, a[0], { spec: { op: 'immuneControl' } });
        c.log(`${c.self.name} ${a[0]} 回合内免疫控制类异常状态`);
      },
    },

    // 976: 断回合成功则令对手下 {0} 次属性技能无效
    976: {
      shape: 'n',
      skillEffect(c, a, h) {
        const res = c.clearRound(c.target);
        if (!res.blocked && res.cleared > 0) {
          h.grantTurn(c.target, 976, null, { hits: a[0], spec: { op: 'blockStatus', chance: 100 } });
        }
      },
    },

    // 1060: 偷取对手能力提升状态，成功则令对手下 {0} 回合攻击技能无效 (即时偷强 -> skillEffect)
    1060: {
      shape: 't',
      skillEffect(c, a, h) {
        const took = takeFoeUp({ ...c, h });
        if (Object.keys(took).length > 0) {
          h.delayedAura(c, 1060, a[0], { op: 'blockAttack' }, c.target);
        }
      },
    },

    // 2207: 使自身所处异常状态剩余回合数 -{0}（最多减少至 1）
    2207: {
      shape: 'n',
      after(c, a) {
        if (!c.self.statuses?.length) return;
        for (const s of c.self.statuses) {
          if (s.turns != null && s.turns > 1) {
            s.turns = Math.max(1, s.turns - a[0]);
          }
        }
      },
    },

    // 2208: 威力提升星盘刻度 × {0}（回返期翻倍）
    2208: {
      shape: 'n',
      power(c, a) {
        const ticks = starDialTicks(c.self);
        if (ticks > 0) c.power += ticks * a[0] * (isStarDialReturning(c.self) ? 2 : 1);
      },
    },

    // 2209: 附加/吸取星盘刻度 × {0}（普通期固定吸血，回返期真实伤害 + 自身恢复等量）
    2209: {
      shape: 'n',
      after(c, a, h) {
        const ticks = starDialTicks(c.self);
        if (ticks > 0 && c.target.hp > 0) {
          const amt = ticks * a[0];
          if (isStarDialReturning(c.self)) {
            const dealt = c.damage(c.target, amt, { channel: 'trueDamage', source: c.self });
            if (dealt > 0) h.skillHeal(c, c.self, dealt);
          } else {
            const { removed, gained } = h.skillDrain(c, c.target, amt, 'fixed');
            h.logDrain(c, removed, gained);
          }
        }
      },
    },

    // 2210: 魂·天忤太虚：单持星赐转物攻、单持星哲转特攻，依个体值分级威力（100~180）与本系加成
    2210: {
      shape: '',
      hooks: ['power', 'afterAttack'],
      apply(c) {
        const cat = resolveTianwuCategory(c.self);
        if (cat == null) return false;
        const powVal = ivTierPower(c.self.iv);
        if (c.hook === 'power') {
          c.overrideCategory = cat;
          c.overrideMoveType = c.self.type;
          c.power = powVal;
          return true;
        }
        // 兜底：若当前 engine 尚未消费 overrideCategory（Cat 4 未进入攻击伤害管线），按实机攻伤公式结算；
        // 若 engine 已按 overrideCategory 结算并置 c._convertedAttackResolved = true，则跳过避免重复伤害。
        if (c.hook === 'afterAttack' && Number(c.move?.Category) === 4 && !c._convertedAttackResolved && c.target.hp > 0) {
          const stageMul = (n) => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
          const atkKey = cat === 1 ? 'atk' : 'spAtk';
          const defKey = cat === 1 ? 'def' : 'spDef';
          const baseAtk = c.self.monsterId === STAR_SOUL_ID
            ? ((c.self.stats?.atk ?? 300) + (c.self.stats?.spAtk ?? 300))
            : (c.self.stats?.[atkKey] ?? 300);
          const atk = baseAtk * stageMul(c.self.stages?.[atkKey] ?? 0);
          const def = Math.max(1, (c.target.stats?.[defKey] ?? 300) * stageMul(c.target.stages?.[defKey] ?? 0));
          const factor = c.effectiveness ? c.effectiveness(c.self.type, c.target.type) : 1;
          if (factor <= 0) return false;
          const lv = c.self.level ?? 100;
          const base = ((lv * 0.4 + 2) * powVal * atk) / def / 50 + 2;
          const typed = Math.floor(base * factor * 1.5); // 转化后系别与自身相同 -> 1.5 倍本系加成
          const r = 217 + Math.floor(c.random() * 39);
          const dmg = Math.max(1, Math.floor((typed * r) / 255));
          const dealt = c.damage(c.target, dmg, { channel: 'attack', source: c.self });
          c.log(`${c.self.name}「魂·天忤太虚」转化为${cat === 1 ? '物理' : '特殊'}攻击（威力 ${powVal}），造成 ${dealt} 点伤害`);
          return dealt > 0;
        }
        return false;
      },
    },

    // 2218: 自身处于 {1} 异常则全属性 +{2}，否则自身陷入 {1} {0} 回合
    2218: {
      shape: 'tDd',
      after(c, a, h) {
        const sid = eng(a[1]);
        if (!sid) return;
        if ((c.self.statuses || []).some((s) => s.id === sid)) {
          h.buffAll(c, a[2], c.self);
        } else {
          putStatus(c, 'self', sid, a[0], { convert: true });
        }
      },
    },
  },
});

registerSpiritPlugin(starsoul4677);
