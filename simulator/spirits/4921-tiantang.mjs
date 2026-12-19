/**
 * #4921 天堂极龙兽 (effectIcon:2117) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-tiantang-4921`）：
 *   1. 战斗开始消耗 20% 体力上限并等量提升攻/防/特攻/特防/速度基础面板，随后记录扣除后的体力上限；
 *   2. 每次登场若对手体力上限 < 记录值则令对手体力上限 +20% 且五维等量扣减；
 *   3. 自身实际进入异常时按抗性 1/2/3 号位回满 PP / 封锁对手下回合属性技 / 封锁对手下回合攻击技；
 *   4. 战斗阶段结束恢复 (1+触发次数)/4 最大体力，溢出转临时体力上限（上限记录值），未溢出下回合双端最优系别。
 * - 专属核心技能 SideEffects (5 项；共享 1799 留 meta-batch11a.mjs):
 *   - 1294 天狱反转双清强弱护盾（破盾回调 + 未清除也挂回合末 1/3 吸血，L332）
 *   - 1688 临世圣歌双清强/回合→吸血+衰弱
 *   - 2144 辉煌桎梏双方延迟锁切
 *   - 2226 临世圣歌双解控→次免攻
 *   - 2524 天狱反转借对手最高攻
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  calcTypeEffectiveness,
  queryRuleAny,
  applyRuleMultipliers,
  hasStatUp,
  effectiveMaxHpOf,
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  breakShield,
  clearStageSign,
  hasStatDown,
} from '../effects/ops.mjs';
import {
  applyStatusResult,
  engineStatusFromClient,
  clearStatuses,
  hasXingshu,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { procShieldBreakAuras } from '../effects/meta-batch1b.mjs';
import { hasLockStatUp } from '../effects/spec-op-handlers.mjs';
import { RANDOM_STATUS_IDS } from '../effects/meta-batch7a.mjs';

const TIANTANG_ID = 4921;
const OPTIMAL_TYPES = [16, 12, 52];
const noopLog = () => {};
const eng = (idx) => engineStatusFromClient(idx);

export function isTiantangFighter(fighter) {
  return hasTraitOp(fighter, 'tiantangBattleStart')
    || hasTraitOp(fighter, 'spirit:4921:onBattleStart')
    || (fighter?.monsterId === TIANTANG_ID && fighter?.soul?.id === 'effectIcon:2117');
}

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function isApproxCtx(ctx) {
  return isApprox(ctx) || Boolean(ctx?.state?.approx);
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx !== -1) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : noopLog,
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function drainPercentSafe(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = typeof c.damage === 'function' && typeof c.applyPink === 'function'
    ? applyChanneledDamage(c, target, amt, 'percent')
    : (typeof c.damage === 'function' ? c.damage(target, amt, { channel: 'percent', source: c.self }) : 0);
  const gained = h?.skillHeal ? h.skillHeal(c, c.self, amt) : (c.heal ? c.heal(c.self, amt) : 0);
  c.log?.(`${c.self?.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function tiantangOnStatusApplied(state, victim, statusId, applied, log = null) {
  if (!applied || !isTiantangFighter(victim) || !isPvpBattle(state)) return false;
  const res = victim.resistance;
  const side = findSide(state, victim);
  const foe = side >= 0 ? state.fighters?.[1 - side] : null;
  const ts = ensureTs(victim);
  let matched = false;
  if (res?.primary === statusId) {
    for (const m of victim.moves || []) {
      const maxPp = m.maxPp ?? m.MaxPP ?? m.pp ?? 5;
      if (maxPp != null) m.pp = maxPp;
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，技能PP恢复');
  }
  if (res?.secondary === statusId) {
    if (foe) {
      foe.effects ??= [];
      foe.effects.push({ id: 2117, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，封锁对手异常');
  }
  if (res?.tertiary === statusId) {
    if (foe) {
      foe.effects ??= [];
      foe.effects.push({ id: 2117, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'blockAttack', chance: 100 } });
    }
    ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
    matched = true;
    log?.('天堂极龙兽抗性触发，封锁对手攻击');
  }
  return matched;
}

function tiantangBattlePhaseEnd(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx)) return false;
  const selfReal = self;
  if ((selfReal.hp ?? 0) <= 0) return false;
  const ts = ensureTs(selfReal);
  let effMax = effectiveMaxHpOf(selfReal);
  if (typeof effMax !== 'number' || !Number.isFinite(effMax)) effMax = (selfReal.maxHp ?? 0) + (selfReal.tempMaxHp || 0);
  const healRaw = Math.floor(effMax * (1 + (ts.tiantangProcs || 0)) / 4);
  const state = ctx?.state ?? null;
  let effectiveHeal = healRaw;
  if (effectiveHeal > 0 && state && queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, { fighter: selfReal, state })) {
    effectiveHeal = 0;
  }
  if (effectiveHeal > 0) {
    let reducePct = 0;
    for (const e of selfReal.effects || []) {
      if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) > 0) {
        reducePct += e.spec.pct;
      }
    }
    if (reducePct > 0) {
      effectiveHeal = Math.max(0, Math.floor((effectiveHeal * (100 - Math.min(100, reducePct))) / 100));
    }
  }
  if (effectiveHeal > 0 && state) {
    effectiveHeal = applyRuleMultipliers(RULE_CHANNELS.HEAL_MULTIPLIER, { fighter: selfReal, state }, effectiveHeal);
    const mySide = findSide(state, selfReal);
    const foeF = mySide >= 0 ? state.fighters?.[1 - mySide] : getFoe(ctx);
    if (foeF?.effects?.some(e => e.spec?.op === 'reduceFoeHealing' && !e.delay && e.turns > 0)) {
      effectiveHeal = Math.floor(effectiveHeal / 2);
    }
  }
  if (effectiveHeal > 0 && hasXingshu(selfReal)) {
    effectiveHeal = Math.floor(effectiveHeal * 1.3);
  }
  const hpBefore = selfReal.hp ?? 0;
  const missing = Math.max(0, effMax - hpBefore);
  let actualHealed;
  if (ctx && typeof ctx.heal === 'function') {
    const ret = ctx.heal(selfReal, healRaw);
    actualHealed = typeof ret === 'number' && Number.isFinite(ret) ? ret : Math.max(0, (selfReal.hp ?? 0) - hpBefore);
  } else {
    const clamped = Math.min(missing, effectiveHeal);
    selfReal.hp = hpBefore + clamped;
    actualHealed = clamped;
  }
  if ((selfReal.hp ?? 0) <= 0) return false;
  const overflow = missing > 0
    ? (actualHealed >= missing ? Math.max(0, effectiveHeal - missing) : 0)
    : Math.max(0, effectiveHeal);
  if (overflow > 0) {
    const capRoom = Math.max(0, (ts.tiantangRecordMaxHp || selfReal.maxHp) - (selfReal.tempMaxHp || 0));
    const gain = Math.min(overflow, capRoom);
    if (gain > 0) {
      selfReal.tempMaxHp = (selfReal.tempMaxHp || 0) + gain;
      selfReal.hp = Math.min((selfReal.maxHp ?? 0) + selfReal.tempMaxHp, (selfReal.hp ?? 0) + gain);
    }
  } else {
    ts.tiantangOptimalRound = getRound(ctx) + 1;
  }
  return true;
}

export const tiantang4921 = defineSpirit({
  id: TIANTANG_ID,
  slug: 'tiantang',
  name: '天堂极龙兽',
  soulId: 'effectIcon:2117',
  coreMoveIds: [38450, 29390, 29391, 38451, 38452],
  soulTextIncludes: ['消耗20%的体力上限', '异常状态抗性的1号位'],
  families: ['meta-tiantang-4921'],
  assumptions: [
    '天堂极龙兽（2117）：消耗20%体力上限与异常状态抗性1号位相关魂印（boss无效）',
  ],

  state: {
    stay: ['tiantangOptimalRound'],
    onLeave: (fighter) => {
      if (fighter?.traitState) delete fighter.traitState.tiantangOptimalRound;
    },
  },

  rules: {
    // 战阶末未溢出后下回合双端最优系别（EFFECTIVE_TYPE_MULTIPLIER）
    [RULE_CHANNELS.EFFECTIVE_TYPE_MULTIPLIER]: {
      priority: 30,
      fn: ({ baseFactor, effectiveMoveType, self, target, state, data }) => {
        if (!isPvpBattle(state)) return undefined;
        const round = state?.round;
        const resolvedData = data ?? state?.data ?? null;
        let factor = baseFactor;
        let touched = false;
        if (self && isTiantangFighter(self) && self.traitState?.tiantangOptimalRound === round) {
          const defType = target?.type ?? target?.Type;
          const mults = OPTIMAL_TYPES.map((t) => calcTypeEffectiveness(t, defType, resolvedData, null));
          factor = Math.max(factor, ...mults);
          touched = true;
        }
        if (target && isTiantangFighter(target) && target.traitState?.tiantangOptimalRound === round) {
          const mults = OPTIMAL_TYPES.map((t) => calcTypeEffectiveness(effectiveMoveType, t, resolvedData, null));
          factor = Math.min(factor, ...mults);
          touched = true;
        }
        return touched ? factor : undefined;
      },
    },
    // 异常实际施加后按抗性槽位反制（ON_STATUS_APPLIED_OBSERVE）
    [RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE]: {
      priority: 50,
      fn: ({ state, victim, statusId, applied, log }) => {
        tiantangOnStatusApplied(state, victim, statusId, applied, log);
        return false;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isTiantangFighter(self)) return false;
      const ts = ensureTs(self);
      if (!ts.tiantangInitDone) {
        ts.tiantangInitDone = true;
        ts.tiantangProcs = 0;
        const delta = Math.floor((self.maxHp ?? 0) * 0.2);
        self.maxHp = Math.max(1, (self.maxHp ?? 1) - delta);
        self.hp = Math.min(self.hp ?? self.maxHp, self.maxHp);
        ts.tiantangRecordMaxHp = self.maxHp;
        self.stats ??= {};
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
          self.stats[k] = (self.stats?.[k] ?? 0) + delta;
        }
        ctx?.log?.('天堂极龙兽入场调整');
      }
      return true;
    },
    onEntry(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isTiantangFighter(self)) return false;
      const ts = ensureTs(self);
      if (ts.tiantangRecordMaxHp > 0 && foe.maxHp < ts.tiantangRecordMaxHp) {
        const delta = Math.floor(foe.maxHp * 0.2);
        foe.maxHp += delta;
        foe.hp = (foe.hp ?? 0) + delta;
        foe.stats ??= {};
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
          foe.stats[k] = Math.max(1, (foe.stats?.[k] ?? 1) - delta);
        }
        ts.tiantangProcs = (ts.tiantangProcs || 0) + 1;
        ctx?.log?.('天堂极龙兽入场调整对手');
        return true;
      }
      return false;
    },
    battlePhaseEnd(ctx) {
      return tiantangBattlePhaseEnd(ctx);
    },
  },

  sideEffects: {
    // 2226 (临世圣歌 [hits]): 解除双方全部异常，任一方成功则自身获得 hits 次攻击免疫
    2226: {
      shape: 'n',
      label: '双解控次免攻',
      after(c, a, h) {
        let cleared = false;
        if (c.self?.statuses?.length) {
          clearStatuses(c.self, c);
          cleared = true;
        }
        if (c.target?.statuses?.length) {
          clearStatuses(c.target, c);
          cleared = true;
        }
        if (!cleared) return false;
        h.grantTurn(c.self, 2226, null, { hits: a[0], countBased: true, spec: { op: 'immuneAttack' } });
        c.log?.(`${c.self.name} 解除双方全部异常状态，自身免疫下 ${a[0]} 次对手的攻击`);
        return true;
      },
    },

    // 1688 (临世圣歌 [denom, chance, st]): 消除双方能力提升与回合类效果，任一项成功则吸对手最大体力1/denom且chance%令对手进入st(11=衰弱)
    1688: {
      shape: 'fcD',
      label: '双清强断回合吸血衰弱',
      skillEffect(c, a, h) {
        let anyCleared = false;
        if (c.self && hasStatUp(c.self) && !c.blocksClearStatUp?.(c.self) && !hasLockStatUp(c.self)) {
          if (clearStageSign(c.self, 'up')) anyCleared = true;
        }
        if (c.target && hasStatUp(c.target) && !c.blocksClearStatUp?.(c.target) && !hasLockStatUp(c.target)) {
          const foeUpCnt = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
          if (clearStageSign(c.target, 'up')) {
            anyCleared = true;
            procStatUpClearedAuras(c.target, c.self, foeUpCnt, c);
          }
        }
        if (typeof c.clearRound === 'function') {
          if (c.self && (c.clearRound(c.self)?.cleared ?? 0) > 0) anyCleared = true;
          if (c.target && (c.clearRound(c.target)?.cleared ?? 0) > 0) anyCleared = true;
        }
        if (!anyCleared) return false;
        if (c.target && c.target.hp > 0) {
          const amt = Math.floor((c.target.maxHp ?? 0) / Math.max(1, a[0]));
          drainPercentSafe(h, c, c.target, amt);
          const sid = eng(a[2]);
          if (sid && rollStatusChance(c, a[1])) safePutStatus(c, 'foe', sid, null);
        }
        return true;
      },
    },

    // 2144 (辉煌桎梏 [turns]): 双方下 turns 回合 delay:1 switchBlock
    2144: {
      shape: 't',
      label: '双方禁切',
      after(c, a, h) {
        if (c.self) h.grantTurn(c.self, 2144, a[0], { delay: 1, bind: 'self', spec: { op: 'switchBlock' } });
        if (c.target) h.grantTurn(c.target, 2144, a[0], { delay: 1, bind: 'foe', spec: { op: 'switchBlock' } });
        c.log?.(`双方下 ${a[0]} 回合无法主动切换精灵`);
        return true;
      },
    },

    // 2524 (天狱反转 []): 对手处于能力提升时，将对手攻/特攻最高值计入 c.extraAtkStat
    2524: {
      shape: '',
      label: '借敌最高攻',
      power(c) {
        if (!c.target || !hasStatUp(c.target)) return false;
        const bonus = Math.max(c.target.stats?.atk ?? 0, c.target.stats?.spAtk ?? 0);
        if (bonus <= 0) return false;
        c.extraAtkStat = (c.extraAtkStat ?? 0) + bonus;
        c.log?.(`${c.self.name}「天狱反转」将 ${c.target.name} 最高攻值 ${bonus} 计入自身攻击属性`);
        return true;
      },
    },

    // 1294 (天狱反转 []): 消除双方能力提升、下降与护盾，成功则随机 2 异常；未触发则挂 endTurnDrainThird
    1294: {
      shape: '',
      label: '双清强弱护盾天意控或回合末吸血',
      skillEffect(c, a, h) {
        let anyCleared = false;
        const sideOf = (fighter) => findSide(c.state, fighter);
        for (const fighter of [c.self, c.target]) {
          if (!fighter) continue;
          const otherSideIdx = sideOf(fighter);
          const foe = otherSideIdx >= 0 ? c.state?.fighters?.[1 - otherSideIdx] : (fighter === c.self ? c.target : c.self);
          if (hasStatUp(fighter) && !c.blocksClearStatUp?.(fighter) && !hasLockStatUp(fighter)) {
            const upCnt = STAT_KEYS.filter(k => (fighter.stages?.[k] ?? 0) > 0).length;
            if (clearStageSign(fighter, 'up')) {
              anyCleared = true;
              if (fighter === c.target) procStatUpClearedAuras(c.target, c.self, upCnt, c);
            }
          }
          if (hasStatDown(fighter) && clearStageSign(fighter, 'down')) {
            anyCleared = true;
          }
          if ((fighter.shield ?? 0) > 0) {
            breakShield(fighter, foe, c);
            anyCleared = true;
          }
          if ((fighter.effects || []).some(e => e.id === 49 && (e.shield ?? 0) > 0)) {
            fighter.effects = fighter.effects.filter(e => !(e.id === 49 && (e.shield ?? 0) > 0));
            procShieldBreakAuras(fighter, foe, c);
            anyCleared = true;
          }
        }
        if (anyCleared && c.target && c.target.hp > 0) {
          const picks = sampleWithoutReplacement(RANDOM_STATUS_IDS, 2, c.random ?? Math.random);
          let applied = false;
          for (const sid of picks) applied = safePutStatus(c, 'foe', sid, null) || applied;
          if (applied) return true;
        }
        h.grantTurn(c.self, 1294, 1, { spec: { op: 'endTurnDrainThird', denom: 3 } });
        c.log?.(`${c.self.name} 消除未触发，回合结束时将吸取 ${c.target?.name ?? '对手'} 最大体力的 1/3`);
        return true;
      },
    },
  },

  specOps: {
    endTurnDrainThird: {
      phases: [SPEC_OP_PHASES.TURN_END, SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx, h) {
        if (!spec || !ctx) return false;
        const self = ctx.self;
        const target = ctx.target ?? ctx.foe;
        const log = ctx.log ?? noopLog;
        if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
        const round = ctx.state?.round ?? ctx.round;
        if (round != null && spec.lastFiredRound === round) return false;
        if (round != null) spec.lastFiredRound = round;
        const denom = Math.max(1, spec.denom ?? 3);
        const amt = Math.floor((target.maxHp ?? 0) / denom);
        if (amt <= 0) return false;
        const safeCtx = { ...ctx, self, target, foe: target, log };
        const { removed, gained } = drainPercentSafe(h, safeCtx, target, amt);
        return removed > 0 || gained > 0;
      },
    },
  },
});

registerSpiritPlugin(tiantang4921);
