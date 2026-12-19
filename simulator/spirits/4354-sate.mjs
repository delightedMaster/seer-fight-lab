/**
 * #4354 狂沙之主·萨特 (effectIcon:2079) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2079`，`boss无效`）：
 *   1. S1 登场时（`onEntry`）：获得专属印记「黯穹之尘」；若登场瞬间体力 < 50% 最大体力，立即消除对手回合类效果。
 *   2. S2 技能类型观测与反制（`RULE_CHANNELS.ON_PRE_CAST_OBSERVE`，`phase === 'postNegation'` 且 `!negated`）：
 *      区分物理(`phys`)/特殊(`spec`)/属性(`status`)三类（修复 Gap Audit L266，且被封/失效技能不覆写记录）；
 *      连续同类型获 1 次异常免疫（`sate:imm1`），切换类型则在战阶结束时（`battlePhaseEnd`）获「黯穹之尘」。
 *   3. S3 高血技能锁伤（`turnStart` + `RULE_CHANNELS.SKILL_DAMAGE_CAP`）：
 *      回合初体力 > maxHp/2 → 当回合受技能伤害上限 floor(maxHp/2)；
 *      当次克制系数严格 > 对手第五技能对己克制系数（或对手第五为属性技）→ 上限 floor(maxHp/4) 且限伤时恢复 maxHp/2。
 *   4. S4 低血先+2 与克制解控（`turnStart` + `priority`）：
 *      回合初体力 < maxHp/2 → 当回合全技先制 +2；若自身对敌克制系数 > 己第五对己系数 → 清除自身全部异常状态。
 *   5. S5 专属印记「黯穹之尘」：
 *      - 获得时若体力 < 50% 最大体力，立即断回合；
 *      - 攻击技能先制 +floor(自身对敌克制系数)；
 *      - `phase === 'preNegation'` 使用攻击技能时全技回 2 PP（Miss/被无效亦触发）；
 *      - `RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE` 攻击命中消耗并使攻击伤害额外提升 80%（`{ extra: true }`，observed 仅消耗）。
 * - 专属核心技能 SideEffects（6 项；共享 SE 1110, 2440 留存 `meta-batch9b.mjs`）：
 *   - 1786 (濛若沙尘): {0}回合内若自身回合类效果被消除则对手下{1}次攻击技能附加效果失效
 *   - 2352 (枯骨遗沙镇): 造成的攻击伤害提升{0}%，对手处于异常状态时翻倍
 *   - 2354 (枯骨遗沙镇): 吸取对手{0}点体力，无异常改为汲取（真实伤害 + 经 `h.skillHeal` 按实际 `dealt` 回血，修复 Gap Audit L208）
 *   - 2439 (天驳百洲禁): 获得黯穹之尘
 *   - 2438 (天驳百洲禁): 消除对手回合类效果，成功则概率双异常；自身体力 < {4}% 取消前提
 *   - 1788 (天驳百洲禁): {0}%令对手{1}，未触发附加自身最大体力{2}%百分比伤，经 `IMMUNE_PINK` / `FULL_PINK_RESIST` 判免百转真伤（修复 Gap Audit L207）
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  fighterSide,
  isApprox,
  getSelf,
  getFoe,
  getRound,
} from '../kernel/index.mjs';
import { applyChanneledDamage, applyOutgoingAmp } from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { hasImmunePink, hasImmuneReflectPink } from '../effects/spec-op-handlers.mjs';
import { clearStatuses, engineStatusFromClient } from '../statuses.mjs';

export const SATE_4354_ID = 4354;

const SATE_STAY_KEYS = [
  'sate:dust',
  'sate:lastFoeCat',
  'sate:imm1',
  'sate:highHpCapRound',
  'sate:lowHpPrioRound',
  'sate:gainDustBpeRound',
];

const eng = (idx) => engineStatusFromClient(idx);
const hasAbnormal = (f) => (f?.statuses?.length ?? 0) > 0;

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

function calcEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  if (data?.types && data?.relations) {
    try {
      const a = data.types.find((t) => t.id === attackType);
      const b = data.types.find((t) => t.id === defendType);
      if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
        const rel = (x, y) => {
          const factor = data.relations.find((r) => r.type === x)?.Opponent?.find((o) => o.type === y)?.multiple;
          return Number.isFinite(factor) ? factor : 1;
        };
        if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
        if (a.en.length === 1) return combineRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
        const against = (y) => combineRelation(rel(a.en[0], y), rel(a.en[1], y));
        return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
      }
    } catch {
      // fall through to ctx.effectiveness
    }
  }
  if (ctx?.effectiveness) {
    try {
      return ctx.effectiveness(attackType, defendType);
    } catch {
      return 1;
    }
  }
  return 1;
}

function findFifthMove(fighter, data) {
  if (!fighter) return null;
  if (fighter.fifthMove) return fighter.fifthMove;
  const moves = fighter.moves || [];
  const fifthSlot = moves.find((sl) => sl?.fifth) ?? moves[4] ?? null;
  if (!fifthSlot) return null;
  if (fifthSlot.move) return fifthSlot.move;
  if (fifthSlot.id != null && Array.isArray(data?.moves)) {
    return data.moves.find((m) => m.ID === fifthSlot.id) ?? null;
  }
  return null;
}

// ==================== #4354 狂沙之主·萨特 Helpers ====================

export function hasSateSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === SATE_4354_ID
    && f.soul?.id === 'effectIcon:2079'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function hasAnqiongDust(f) {
  return Boolean(f?.traitState?.['sate:dust']?.a === 1);
}

export function grantAnqiongDust(self, foe, ctx) {
  if (!self || self.hp <= 0) return false;
  ensureTraitState(self)['sate:dust'] = { k: 'times', a: 1 };
  ctx?.log?.(`${self.name} 获得「黯穹之尘」`);
  if (self.hp > 0 && self.hp < self.maxHp * 0.5 && foe?.hp > 0) {
    ctx?.clearRound?.(foe);
    ctx?.log?.(`${self.name} 体力低于 50% 获得黯穹之尘，立即消除 ${foe.name} 的回合类效果`);
  }
  return true;
}

export function sateDustPriority(self, foe, move, data) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category)) || !foe) return 0;
  const eff = calcEffectiveness(self.type, foe.type, data);
  return Math.floor(eff);
}

export function sateOnUseAttack(self, move, log) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category))) return false;
  let changed = false;
  for (const sl of self.moves || []) {
    const cap = sl.maxPp ?? sl.pp;
    if (cap > 0 && sl.pp < cap) {
      sl.pp = Math.min(cap, sl.pp + 2);
      changed = true;
    }
  }
  if (changed) log?.(`${self.name} 持有「黯穹之尘」使用攻击技能，恢复全部技能 2 点 PP`);
  return changed;
}

export function sateConsumeDustOnHit(self, move, log) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category))) return false;
  self.traitState['sate:dust'].a = 0;
  log?.(`${self.name} 消耗「黯穹之尘」，本次攻击伤害额外提升 80%`);
  return true;
}

/**
 * S2（实机核验 match_20261212_210927_06 T36-T39）：攻击技能（物攻/特攻统一归为 'attack'）vs 属性技能（'status'）二分类，
 * 且在 preNegation（使用技能时）即记录（T37 38566 特攻 atk_times=0 → T38 38567 物攻触发同类「异常免疫」而非「黯穹之尘」）。
 */
export function sateObserveFoeSkill(self, foe, move, state, ctx) {
  if (!hasSateSoul(self, state) || self.hp <= 0 || !move) return false;
  const rawCat = Number(move.Category);
  const catGroup = rawCat === 4 ? 'status' : (rawCat === 1 || rawCat === 2) ? 'attack' : null;
  if (!catGroup) return false;
  const st = ensureTraitState(self);
  const prev = st['sate:lastFoeCat'];
  if (prev != null) {
    if (prev === catGroup) {
      st['sate:imm1'] = { k: 'times', a: 1 };
      ctx?.log?.(`${self.name} 观察到对手连续使用同类技能，获得 1 次异常免疫`);
    } else {
      st['sate:gainDustBpeRound'] = state?.round ?? 0;
      ctx?.log?.(`${self.name} 观察到对手切换技能类别，战阶结束将获得「黯穹之尘」`);
    }
  }
  st['sate:lastFoeCat'] = catGroup;
  return true;
}

export function sateBlocksAndConsumeStatus(fighter, log) {
  if (fighter?.traitState?.['sate:imm1']?.a === 1) {
    fighter.traitState['sate:imm1'].a = 0;
    log?.(`${fighter.name} 消耗萨特魂印 1 次异常免疫`);
    return true;
  }
  return false;
}

export function sateDamageCapAndHeal(target, attacker, _move, amount, incomingEff, { state, data, ignoreDamageCap, healFn, log } = {}) {
  if (!hasSateSoul(target, state) || ignoreDamageCap || !(amount > 0)) return amount;
  if (target.traitState?.['sate:highHpCapRound'] !== (state?.round ?? -1)) return amount;

  const d = data ?? state?.data;
  const fifthMove = findFifthMove(attacker, d);
  let enhanced = false;
  if (!fifthMove || Number(fifthMove.Category) === 4) {
    enhanced = true;
  } else {
    const foeFifthEff = calcEffectiveness(fifthMove.Type, target.type, d);
    enhanced = incomingEff > foeFifthEff;
  }

  if (enhanced) {
    const cap = Math.floor(target.maxHp / 4);
    if (amount > cap) {
      const gained = healFn ? healFn(target, Math.floor(target.maxHp / 2)) : 0;
      log?.(`${target.name} 魂印高血减限强化生效：先恢复 ${gained} 点体力，并将本次受到的攻击伤害限制为 ${cap} 点`);
      return cap;
    }
    return amount;
  }

  const cap = Math.floor(target.maxHp / 2);
  if (amount > cap) {
    log?.(`${target.name} 魂印高血减限生效，将本次受到的攻击伤害限制为 ${cap} 点`);
    return cap;
  }
  return amount;
}

export function clearSateStayState(f) {
  if (!f?.traitState) return;
  for (const k of SATE_STAY_KEYS) {
    delete f.traitState[k];
  }
}

// ==================== 单文件插件注册 ====================

export const sate4354 = defineSpirit({
  id: SATE_4354_ID,
  slug: 'sate',
  name: '狂沙之主·萨特',
  soulId: 'effectIcon:2079',
  coreMoveIds: [35788, 27923, 27924, 38118, 38348],
  soulTextIncludes: ['黯穹之尘', '克制系数'],
  families: ['meta-sate-4354'],
  assumptions: [
    '狂沙之主·萨特进阶（2079）：登场获黯穹之尘，对手用技时观测攻击/属性二分类（实机 match_20261212_210927_06 T37-T39 核验物攻/特攻同属攻击类）同类型获1次免控、不同则战阶末获黯穹之尘；回合初体力>1/2则受技伤上限1/2（若克制系数>敌第五对己系数则改为1/4且限伤时回1/2体）；体力<1/2则全技先制+2（若自身对敌系数>己第五对己系数则解异常）',
  ],
  compilerPriority: 200,

  state: {
    stay: SATE_STAY_KEYS,
  },

  rules: {
    // S2 + S5: preNegation 观测对手技能二分类（攻击 vs 属性，实机核验）并在持尘使用攻击技时回 2 PP
    [RULE_CHANNELS.ON_PRE_CAST_OBSERVE]: {
      priority: 20,
      fn: ({ phase, state, self, target, move, log, foeCtx }) => {
        if (phase !== 'preNegation') return false;
        const ctx = typeof foeCtx === 'function' ? foeCtx(true) : { state, self: target, foe: self, log };
        const obs = sateObserveFoeSkill(target, self, move, state, ctx);
        const pp = sateOnUseAttack(self, move, log);
        return Boolean(obs || pp);
      },
    },

    // S5: 攻击命中前消耗黯穹之尘；实机 strike 存在时附加额外 +80%（乘算），observed 模式下仅消耗尘
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 20,
      fn: ({ self, move, strike, log, applyOutgoingAmp: ampFn }) => {
        if (!sateConsumeDustOnHit(self, move, log)) return false;
        if (strike) {
          (ampFn ?? applyOutgoingAmp)(strike, 80, { extra: true });
        }
        return true;
      },
    },

    // S3: 高血技能锁伤（攻击 + 属性伤害）与跨系 1/4 锁伤回血 1/2
    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 110,
      fn: ({ attacker, defender, move, amount, channel, effectiveness, ignoreDamageCap, state, data, healFn, log }) => {
        if (channel !== 'attack' && channel !== 'attribute') return null;
        if (!hasSateSoul(defender, state) || defender.traitState?.['sate:highHpCapRound'] !== (state?.round ?? -1)) return null;
        const next = sateDamageCapAndHeal(defender, attacker, move, amount, effectiveness ?? 1, {
          state, data, ignoreDamageCap, healFn, log,
        });
        return { amount: next, capped: next < amount, capPresent: true };
      },
    },
  },

  timings: {
    onEntry(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      delete ensureTraitState(self)['sate:lastFoeCat'];
      grantAnqiongDust(self, getFoe(ctx), ctx);
      return true;
    },

    turnStart(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const st = ensureTraitState(self);
      const round = getRound(ctx);

      if (self.hp > self.maxHp / 2) {
        st['sate:highHpCapRound'] = round;
        ctx.log?.(`${self.name} 回合开始高于半血，本回合受击伤害上限生效`);
        return true;
      }

      if (self.hp < self.maxHp / 2) {
        st['sate:lowHpPrioRound'] = round;
        ctx.log?.(`${self.name} 回合开始低于半血，本回合先制 +2`);
        const data = ctx.data ?? ctx.state?.data;
        const foe = getFoe(ctx);
        const effSelfToFoe = foe ? calcEffectiveness(self.type, foe.type, data, ctx) : 1;
        const fifthMove = findFifthMove(self, data);
        const fifthType = fifthMove?.Type ?? self.type;
        const effFifthToSelf = calcEffectiveness(fifthType, self.type, data, ctx);
        if (effSelfToFoe > effFifthToSelf && hasAbnormal(self)) {
          clearStatuses(self, ctx);
          ctx.log?.(`${self.name} 对对手克制系数（${effSelfToFoe}）> 第五对自身克制系数（${effFifthToSelf}），清除自身全部异常状态`);
        }
        return true;
      }

      return false;
    },

    priority(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const round = ctx.state?.round ?? -1;
      let added = 0;
      if (self.traitState?.['sate:lowHpPrioRound'] === round) added += 2;
      if (hasAnqiongDust(self) && [1, 2].includes(Number(ctx.move?.Category))) {
        added += sateDustPriority(self, ctx.foe ?? ctx.target, ctx.move, ctx.data ?? ctx.state?.data);
      }
      if (added !== 0) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + added;
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const st = ensureTraitState(self);
      const round = getRound(ctx);
      if (st['sate:gainDustBpeRound'] === round) {
        delete st['sate:gainDustBpeRound'];
        grantAnqiongDust(self, getFoe(ctx), ctx);
        return true;
      }
      return false;
    },
  },

  // 仅注册 6 项 4354 专属 SideEffect（共享 SE 1110, 2440 留存 meta-batch9b.mjs）
  sideEffects: {
    // 1786 (濛若沙尘): {0}回合内若自身回合类效果被消除则对手下{1}次使用的攻击技能附加效果失效
    1786: {
      shape: 'tn',
      label: '回合被消反制对手攻击技效',
      after(c, a, h) {
        h.grantTurn(c.self, 1786, a[0], { spec: { op: 'onRoundClearedDisableFoeAtk', hits: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内回合类效果被消除时，对手下 ${a[1]} 次攻击技能命中效果失效`);
        return true;
      },
    },

    // 2352 (枯骨遗沙镇): 造成的攻击伤害提升{0}%，对手处于异常状态时效果翻倍
    2352: {
      shape: 'p',
      label: '通用增伤（敌异常翻倍）',
      outgoing(c, a) {
        const pct = a[0] * (hasAbnormal(c.target) ? 2 : 1);
        return applyOutgoingAmp(c, pct);
      },
    },

    // 2354 (枯骨遗沙镇): 吸取对手{0}点体力，对手不处于异常状态时改为汲取（真伤 + 经 skillHeal 按实际 dealt 回血）
    2354: {
      shape: 'n',
      label: '吸取体力（无异常转汲取）',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        if (hasAbnormal(c.target)) {
          const { removed, gained } = h.skillDrain(c, c.target, a[0], 'fixed');
          h.logDrain(c, removed, gained);
          return removed > 0 || gained > 0;
        }
        const dealt = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
        const gained = dealt > 0
          ? (h?.skillHeal ? h.skillHeal(c, c.self, dealt) : (c.heal ? c.heal(c.self, dealt) : 0))
          : 0;
        c.log?.(`${c.self.name} 汲取 ${c.target.name}：造成 ${dealt} 点真实伤害并恢复 ${gained} 点体力`);
        return dealt > 0 || gained > 0;
      },
    },

    // 2439 (天驳百洲禁): 获得黯穹之尘
    2439: {
      shape: '',
      label: '获得黯穹之尘',
      after(c) {
        return grantAnqiongDust(c.self, c.target, c);
      },
    },

    // 2438 (天驳百洲禁): 消除对手回合类效果，消除成功{0}%令对手{1}，{2}%令对手{3}，自身体力低于{4}%时取消触发条件
    2438: {
      shape: 'cDcDp',
      label: '断回合双异常（低血无视前提）',
      skillEffect(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        const cleared = (res?.cleared ?? 0) > 0;
        if (!cleared && !(c.self.hp < c.self.maxHp * (a[4] / 100))) return false;
        let any = cleared;
        const s1 = eng(a[1]);
        if (s1 && rollStatusChance(c, a[0])) {
          any = putStatus(c, 'foe', s1, null) || any;
        }
        const s2 = eng(a[3]);
        if (s2 && c.target.hp > 0 && rollStatusChance(c, a[2])) {
          any = putStatus(c, 'foe', s2, null) || any;
        }
        return any;
      },
    },

    // 1788 (天驳百洲禁): {0}%令对手{1}，未触发则附加自身最大体力{2}%百分比伤，免百分比时转真伤（Gap Audit L207）
    1788: {
      shape: 'cDp',
      label: '异常或百分比伤（免百转真）',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const sid = eng(a[1]);
        if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) {
          return true;
        }
        const dmg = Math.floor((c.self.maxHp * a[2]) / 100);
        if (dmg <= 0) return false;
        const rawSide = fighterSide(c.state, c.target);
        const fSide = rawSide >= 0 ? rawSide : ((c.side === 0 || c.side === 1) ? 1 - c.side : -1);
        const query = {
          fighter: c.target,
          source: c.self ?? null,
          channel: 'percent',
          state: c.state ?? null,
          fSide,
          meta: { channel: 'percent', source: c.self ?? null },
          log: null,
        };
        const immunePercent = hasImmunePink(c.target)
          || hasImmuneReflectPink(c.target)
          || queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, query)
          || queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, query);
        const channel = immunePercent ? 'trueDamage' : 'percent';
        const n = applyChanneledDamage(c, c.target, dmg, channel);
        c.log?.(`${c.target.name} 受到 ${n} 点${immunePercent ? '真实' : '百分比'}伤害`);
        return n > 0;
      },
    },
  },
});

registerSpiritPlugin(sate4354, { replace: true });
