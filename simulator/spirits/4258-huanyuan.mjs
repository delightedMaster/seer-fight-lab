/**
 * #4258 环·源(绊) (effectIcon:2139) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-huanyuan-4258`）：
 *   1. 战斗开始召唤 5 架执行者；≥1 架时自身攻击必中；每架执行者自身全六项能力 +8（含 maxHp 与 actingSpeed）；
 *   2. 回合开始-executors >1 时按对手（非环·源）实际免疫类型给己方在场精灵复制等量同类免疫 1 回合
 *      （immuneAttack / immuneFixed / immunePercent），结束时销毁 1 架；
 *   3. 自身使用攻击技能后（含 miss）：40% 真伤 + 80% 回血；>300 封攻、≤300 封属直到下回合末；
 *   4. 对手使用攻击技能后（含 0 伤挡伤）：≤300 时当回合末全技能回 40% PP；>300 对手下回合先制 -1；
 *   5. 任意一方未使用技能的回合末：源式阵列补 1 架执行者（上限 5，冷却 1→4 递增）；
 *   6. 阵亡时执行者转移至场上继续生效（ON_KO_TEAM_EFFECT postDeath + transferredTurnStart/End）。
 * - 专属核心技能 SideEffects (3 项；共享 1717/1295/1718/2240 留 meta-batch11a.mjs):
 *   - 716  攻击清 PP 光环
 *   - 2565 等量强化抵消弱化归 0 / 断回合
 *   - 2566 继承旧第五 + 执行者免疫取消条件 + STAGE_VIEW ignoreFoeUp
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
  STAT_KEYS,
  addStage,
  hasStatDown,
  effectiveMaxHpOf,
  queryRuleAny,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
} from '../effects/ops.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';

const HUANYUAN_ID = 4258;
const noopLog = () => {};

export function isHuanyuanAwakened(fighter) {
  return hasTraitOp(fighter, 'huanyuanBattleStart')
    || hasTraitOp(fighter, 'spirit:4258:onBattleStart')
    || (fighter?.monsterId === HUANYUAN_ID && fighter?.soul?.id === 'effectIcon:2139');
}

function ensureTs(fighter) {
  if (!fighter) return {};
  if (!fighter.traitState) fighter.traitState = {};
  return fighter.traitState;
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

function isApproxCtx(ctx) {
  return isApprox(ctx) || Boolean(ctx?.state?.approx);
}

export function ensureHuanyuanState(state) {
  if (!state || typeof state !== 'object') return state;
  state.huanyuanExecutors ??= [0, 0];
  state.huanyuanTransferred ??= [false, false];
  state.huanyuanArrayCd ??= [0, 0];
  state.huanyuanArrayTriggers ??= [0, 0];
  state.huanyuanDestroyAtEnd ??= [false, false];
  const pad = (arr, def) => { while (Array.isArray(arr) && arr.length < 2) arr.push(def); };
  pad(state.huanyuanExecutors, 0);
  pad(state.huanyuanTransferred, false);
  pad(state.huanyuanArrayCd, 0);
  pad(state.huanyuanArrayTriggers, 0);
  pad(state.huanyuanDestroyAtEnd, false);
  return state;
}

export function huanyuanExecutorCount(state, side) {
  return state?.huanyuanExecutors?.[side] ?? 0;
}

/** Sync side executor count onto each awakened 环·源 for state-less FLAT_STAT_BONUS queries. */
function syncExecutorCountToFighters(state, side, count) {
  if (!state) return;
  const sideFighters = [];
  if (Array.isArray(state.teams?.[side])) sideFighters.push(...state.teams[side]);
  if (state.fighters?.[side]) sideFighters.push(state.fighters[side]);
  const seen = new Set();
  for (const f of sideFighters) {
    if (!f || seen.has(f) || !isHuanyuanAwakened(f)) continue;
    seen.add(f);
    ensureTs(f).huanyuanExecCount = count;
    const cap = effectiveMaxHpOf(f);
    if (f.hp > cap) f.hp = cap;
  }
}

function setExecutorCount(state, side, count, log = null) {
  if (!state || (side !== 0 && side !== 1)) return 0;
  ensureHuanyuanState(state);
  const prev = state.huanyuanExecutors[side] ?? 0;
  const next = Math.max(0, Math.min(5, count));
  state.huanyuanExecutors[side] = next;
  syncExecutorCountToFighters(state, side, next);
  if (prev !== next) log?.(`环·源执行者数量 ${prev} → ${next}`);
  return next;
}

export function huanyuanHasExecImmunityThisTurn(fighter, state) {
  return Boolean(fighter && state && fighter.traitState?.huanyuanExecImmRound === state.round);
}

const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isMovedLast = (c) => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function hasPassiveTraitText(fighter, needle) {
  try { return JSON.stringify(fighter?.traits || []).includes(needle); } catch { return false; }
}

/**
 * 精确识别对手（环·源以外）当前具有的伤害免疫类型，返回 spec.op 集合：
 * immuneAttack / immuneFixed / immunePercent。
 */
export function detectFoeDamageImmunityTypes(foe, state = null) {
  const types = new Set();
  if (!foe || foe.hp <= 0 || foe.monsterId === HUANYUAN_ID) return types;
  const add = (op) => types.add(op);

  if (hasTraitOp(foe, 'puniOnDamaged')
    || hasTraitOp(foe, 'spirit:5000:onDamaged')
    || hasTraitOp(foe, 'spirit:4717:turnStart')
    || hasTraitOp(foe, 'younasiTurnStart')
    || hasPassiveTraitText(foe, 'attackImmune')
    || hasPassiveTraitText(foe, 'shield')) add('immuneAttack');
  // 现代插件精灵魂印原生伤害免疫（4950 副位非空免致命伤害、3711 宁界之律免非同系攻伤、13311 圣光灵神SP 神魂之器/免致死）
  if (foe.monsterId === 4950 && foe.traits?.length > 0 && foe.traitState?.['dihuang:subDead']?.a !== 1) {
    add('immuneAttack');
  }
  if (foe.monsterId === 3711 && (foe.traitState?.['counter:ningjie']?.n ?? 0) > 0) {
    add('immuneAttack');
  }
  if (foe.monsterId === 13311 && foe.traits?.length > 0) {
    add('immuneAttack');
  }
  if (hasPassiveTraitText(foe, 'immuneFixed')) add('immuneFixed');
  if (hasPassiveTraitText(foe, 'immunePercent')) add('immunePercent');
  if (hasPassiveTraitText(foe, 'immunePink')) { add('immuneFixed'); add('immunePercent'); }

  for (const e of foe.effects || []) {
    if (!isActiveEffect(e)) continue;
    const op = e.spec?.op;
    if (!op) continue;
    if (op === 'immuneAttack' || op === 'attackImmune' || op === 'attackDamageImmune' || op === 'blockAttack' || op === 'blockAnySkill') {
      add('immuneAttack');
    } else if (op === 'immuneFixed') {
      add('immuneFixed');
    } else if (op === 'immunePercent') {
      add('immunePercent');
    } else if (op === 'immunePink' || op === 'immunePinkOrReflect' || op === 'immuneFixedPercent') {
      add('immuneFixed');
      add('immunePercent');
    }
  }
  if ((foe.attackImmuneHits ?? 0) > 0 || (foe.attackImmuneTurns ?? 0) > 0
    || (foe.attackDamageImmuneHits ?? 0) > 0 || (foe.attackDamageImmuneTurns ?? 0) > 0) {
    add('immuneAttack');
  }
  // 旧版启发式：护盾/护罩存在时视作具有攻击免疫类效果
  if ((foe.shield ?? 0) > 0 || (foe.barrier ?? 0) > 0) add('immuneAttack');

  if (state) {
    const fSide = findSide(state, foe);
    // 4971 黄月英天机衍生：对方持有天机点数时视作具有攻击伤害免疫衍生
    if (fSide >= 0 && (state.sideState?.[fSide]?.tianji ?? 0) > 0) {
      add('immuneAttack');
    }
    try {
      const qFixed = { fighter: foe, source: null, channel: 'fixed', state, fSide, meta: {}, log: null };
      const qPercent = { fighter: foe, source: null, channel: 'percent', state, fSide, meta: {}, log: null };
      if (queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, qFixed) || queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, qFixed)) {
        add('immuneFixed');
      }
      if (queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, qPercent) || queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, qPercent)) {
        add('immunePercent');
      }
    } catch { /* rule queries must never break immunity detection */ }
  }
  return types;
}

function runExecutorTurnStart(state, side, log) {
  if (!state || side < 0) return false;
  ensureHuanyuanState(state);
  const count = huanyuanExecutorCount(state, side);
  if (count > 1) {
    const ally = state.fighters?.[side];
    const foe = state.fighters?.[1 - side];
    if (ally && (ally.hp == null || ally.hp > 0) && foe && foe.hp > 0) {
      const types = detectFoeDamageImmunityTypes(foe, state);
      if (types.size > 0) {
        ally.effects ??= [];
        for (const op of types) {
          const exists = ally.effects.some(e => isActiveEffect(e) && e.id === 2139 && e.spec?.op === op && e.spec?.actsOn !== 'foe');
          if (!exists) {
            ally.effects.push({ id: 2139, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', spec: { op } });
          }
        }
        ensureTs(ally).huanyuanExecImmRound = state.round;
        state.huanyuanDestroyAtEnd[side] = true;
        const names = [...types].map(op => op === 'immuneAttack' ? '攻击免疫' : op === 'immuneFixed' ? '固定伤害免疫' : '百分比伤害免疫').join('、');
        log?.(`环·源执行者复制对手特性免伤（${names}）`);
        return true;
      }
    }
  }
  return false;
}

function runExecutorTurnEnd(state, side, log) {
  if (!state || side < 0) return false;
  ensureHuanyuanState(state);
  let changed = false;
  if (state.huanyuanDestroyAtEnd[side]) {
    const prev = state.huanyuanExecutors[side] ?? 0;
    setExecutorCount(state, side, Math.max(0, prev - 1));
    state.huanyuanDestroyAtEnd[side] = false;
    log?.('环·源执行者销毁一架');
    changed = true;
  }
  if (state.huanyuanArrayCd[side] > 0) {
    state.huanyuanArrayCd[side] -= 1;
  } else if (!(state.roundUsedSkill?.[0] && state.roundUsedSkill?.[1]) && state.huanyuanExecutors[side] < 5) {
    setExecutorCount(state, side, (state.huanyuanExecutors[side] ?? 0) + 1);
    state.huanyuanArrayTriggers[side] += 1;
    state.huanyuanArrayCd[side] = Math.min(4, state.huanyuanArrayTriggers[side]);
    log?.('源式阵列生成执行者');
    changed = true;
  }
  return changed;
}

export function huanyuanOnDeath(fighter, state, side, log = null) {
  if (!fighter || !state) return false;
  if (isHuanyuanAwakened(fighter) && isPvpBattle(state)) {
    ensureHuanyuanState(state);
    const s = (side === 0 || side === 1) ? side : findSide(state, fighter);
    if (s >= 0 && huanyuanExecutorCount(state, s) > 0) {
      state.huanyuanTransferred[s] = true;
      log?.('环·源执行者转移');
      return true;
    }
  }
  return false;
}

function addSelfFoeAura(fighter, id, turns, spec) {
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects = fighter.effects.filter(e => !(e.id === id && e.spec?.op === spec?.op && !e.delay));
  const effect = { id, kind: 'turn', turns, hits: null, shield: null, bind: 'self', spec };
  fighter.effects.push(effect);
  return effect;
}

function huanyuanS2Block(self, foe, dealt, ctx) {
  if (!self || !foe) return;
  const isHeavy = (dealt ?? 0) > 300;
  const op = isHeavy ? 'blockAttack' : 'blockStatus';
  addSelfFoeAura(self, 2139, 2, { op, chance: 100, actsOn: 'foe' });
  ctx?.log?.(`${self.name} 源式崩坏生效，${foe.name} 直到下回合结束${isHeavy ? '攻击技能' : '属性技能'}无效`);
}

function applyHuanyuanS2(self, foe, dealt, ctx, h = null) {
  if (!self || !foe) return false;
  const dmg = Math.max(0, dealt ?? 0);
  const td = Math.floor(dmg * 0.4);
  if (td > 0 && foe.hp > 0) {
    try { applyChanneledDamage(ctx, foe, td, 'trueDamage'); } catch { /* ignore */ }
  }
  const hl = Math.floor(dmg * 0.8);
  if (hl > 0 && self.hp > 0) {
    try {
      if (typeof ctx?.heal === 'function') ctx.heal(self, hl);
      else if (h?.skillHeal) h.skillHeal(ctx, self, hl);
    } catch { /* ignore */ }
  }
  huanyuanS2Block(self, foe, dmg, ctx);
  return true;
}

function grantFoeNextPriorityDown(attacker, state) {
  if (!attacker) return;
  attacker.effects ??= [];
  attacker.effects.push({
    id: 2139, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe',
    spec: { op: 'priority', a: -1, delta: -1 },
  });
}

function huanyuanTurnStart(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx)) return false;
  const state = ctx?.state ?? null;
  if (!state || !isHuanyuanAwakened(self)) return false;
  const side = findSide(state, self);
  if (side < 0) return false;
  ensureHuanyuanState(state);
  runExecutorTurnStart(state, side, ctx?.log ?? null);
  return true;
}

function huanyuanTurnEnd(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx)) return false;
  const state = ctx?.state ?? null;
  if (!state || !isHuanyuanAwakened(self)) return false;
  const round = getRound(ctx);
  if (self.traitState?.huanyuanRestorePpRound === round && Array.isArray(self.moves)) {
    for (const m of self.moves) {
      const maxPp = m.maxPp ?? m.MaxPP ?? 5;
      const amt = Math.max(1, Math.floor(maxPp * 0.4));
      m.pp = Math.min(maxPp, (typeof m.pp === 'number' ? m.pp : 0) + amt);
    }
  }
  const side = findSide(state, self);
  if (side >= 0) runExecutorTurnEnd(state, side, ctx?.log ?? null);
  return true;
}

function cancelDownWithEqualUps(ctx, fighter) {
  if (!fighter?.stages) return false;
  let changed = false;
  for (const key of STAT_KEYS) {
    const val = fighter.stages[key] ?? 0;
    if (val >= 0) continue;
    if (ctx?.canStage && !ctx.canStage(fighter, 1)) continue;
    const before = val;
    addStage(fighter, key, -val);
    if ((fighter.stages[key] ?? 0) !== before) changed = true;
  }
  return changed;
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

export const huanyuan4258 = defineSpirit({
  id: HUANYUAN_ID,
  slug: 'huanyuan',
  name: '环·源',
  soulId: 'effectIcon:2139',
  coreMoveIds: [35189, 35285, 27681, 35283, 38515, 27680, 35287],
  soulTextIncludes: ['5架执行者', '源式崩坏'],
  families: ['meta-huanyuan-4258'],
  assumptions: [
    '环·源觉醒/进阶（2139）：5 架执行者、源式崩坏与源式光垒/阵列相关魂印（boss无效）',
  ],

  observe(f, ctx, out) {
    const state = ctx?.state;
    const side = ctx?.side ?? findSide(state, f);
    const execs = side >= 0 ? huanyuanExecutorCount(state, side) : (f.traitState?.huanyuanExecCount ?? 0);
    out.s0 = Math.min(1, execs / 5);
    out.s1 = huanyuanHasExecImmunityThisTurn(f, state) ? 1 : 0;
    out.s2 = side >= 0 ? Math.min(1, (state?.huanyuanArrayCd?.[side] ?? 0) / 4) : 0;
    out.s3 = side >= 0 && state?.huanyuanTransferred?.[side] ? 1 : 0;
  },

  rules: {
    // S1-1：≥1 架执行者时环·源所有攻击技能必中
    [RULE_CHANNELS.FORCE_MUST_HIT]: {
      priority: 40,
      fn: ({ fighter, state }) => {
        if (!isHuanyuanAwakened(fighter) || !isPvpBattle(state)) return false;
        const side = findSide(state, fighter);
        return side >= 0 && huanyuanExecutorCount(state, side) > 0;
      },
    },
    // S1-2：每架执行者全六项能力 +8（含 maxHp / actingSpeed）
    [RULE_CHANNELS.FLAT_STAT_BONUS]: {
      priority: 30,
      fn: ({ fighter, state }) => {
        if (!fighter || !isHuanyuanAwakened(fighter) || fighter.hp <= 0) return 0;
        if (state && !isPvpBattle(state)) return 0;
        const count = state
          ? (findSide(state, fighter) >= 0 ? huanyuanExecutorCount(state, findSide(state, fighter)) : 0)
          : (fighter.traitState?.huanyuanExecCount ?? 0);
        return count * 8;
      },
    },
    // S1-3：复制给己方的固定/百分比伤害免疫（1 回合）
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 40,
      fn: ({ fighter, channel }) => {
        if (!fighter || (channel !== 'fixed' && channel !== 'percent')) return false;
        const op = channel === 'fixed' ? 'immuneFixed' : 'immunePercent';
        return (fighter.effects || []).some(e => isActiveEffect(e) && e.spec?.op === op);
      },
    },
    // SE#2566：攻击时无视对手能力提升状态（STAGE_VIEW，同步作用于速度/攻防/命中）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 60,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || viewer.hp <= 0 || (state && !isPvpBattle(state))) return false;
        if (!move || move.item || move.switch != null || ![1, 2].includes(Number(move.Category))) return false;
        if (Array.isArray(move.SideEffect) && move.SideEffect.includes(2566)) {
          view.ignoreFoeUp = true;
          return true;
        }
        return false;
      },
    },
    // S1-4：环·源阵亡时执行者转移至场上继续生效
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 50,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'postDeath' || !state || !fighter || fighter.hp > 0) return false;
        return huanyuanOnDeath(fighter, state, koSide, log);
      },
    },
    // 转移后的执行者回合开始/结束（替代 engine 直调）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 40,
      fn: ({ phase, state, side, log }) => {
        if (!state || (side !== 0 && side !== 1) || !isPvpBattle(state)) return false;
        if (phase === 'transferredTurnStart') {
          if (!state.huanyuanTransferred?.[side]) return false;
          runExecutorTurnStart(state, side, log);
          return true;
        }
        if (phase === 'transferredTurnEnd') {
          if (!state.huanyuanTransferred?.[side]) return false;
          runExecutorTurnEnd(state, side, log);
          return true;
        }
        return false;
      },
    },
    // S2 miss/voided 使用级补 ≤300 封属
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 50,
      fn: ({ self, target, move, ctx, state }) => {
        if (!self || !target || !isHuanyuanAwakened(self) || !isPvpBattle(state ?? ctx?.state)) return false;
        const cat = Number(move?.Category ?? move?.category);
        if (cat !== 1 && cat !== 2) return false;
        applyHuanyuanS2(self, target, 0, ctx ?? { state, log: noopLog, self, target }, null);
        return true;
      },
    },
    // S3：对手使用攻击技能后（含 0 伤挡伤/免疫）
    [RULE_CHANNELS.ON_FOE_SKILL_COMPLETE]: {
      priority: 50,
      fn: ({ self, foe, move, state, ctx }) => {
        if (!self || !foe || !isHuanyuanAwakened(self) || !isPvpBattle(state ?? ctx?.state)) return false;
        const cat = Number(move?.Category ?? move?.category);
        if (cat !== 1 && cat !== 2) return false;
        const dealt = ctx?.dealt ?? 0;
        if (dealt <= 300) {
          ensureTs(self).huanyuanRestorePpRound = state?.round ?? getRound(ctx);
        } else {
          grantFoeNextPriorityDown(foe, state);
        }
        return true;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isHuanyuanAwakened(self)) return false;
      const state = ctx?.state ?? null;
      if (!state) return false;
      ensureHuanyuanState(state);
      const side = findSide(state, self);
      if (side < 0) return false;
      setExecutorCount(state, side, 5, ctx?.log ?? null);
      ctx?.log?.('环·源觉醒，执行者就绪');
      return true;
    },
    turnStart(ctx) { return huanyuanTurnStart(ctx); },
    turnEnd(ctx) { return huanyuanTurnEnd(ctx); },
    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isHuanyuanAwakened(self)) return false;
      const cat = Number(ctx?.move?.Category);
      if (cat !== 1 && cat !== 2) return false;
      applyHuanyuanS2(self, foe, ctx?.dealt ?? 0, ctx);
      return true;
    },
  },

  sideEffects: {
    // 716 (钢魂肃杀 / 孤虹流星 [turns, count]): {0}回合内对手用攻击技则随机{1}个有PP技能归0
    716: {
      shape: 'tn',
      label: '攻击清PP',
      after(c, a, h) {
        h.grantTurn(c.self, 716, a[0], { spec: { op: 'onFoeAttackZeroPp', count: a[1] } });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合攻击清PP光环（对手使用攻击技时随机 ${a[1]} 项技能 PP 归零）`);
        return true;
      },
    },

    // 2565 (源·神庭轰坠 []): 获得等同于自身能力下降的能力提升（抵消归 0）；否则消除对手回合类效果
    2565: {
      shape: '',
      label: '等量强化抵消弱化或断回合',
      skillEffect(c) {
        const uncond = (c.move?.SideEffect || []).includes(2566)
          && huanyuanHasExecImmunityThisTurn(c.self, c.state);
        let changed = false;
        if (c.self && hasStatDown(c.self)) {
          changed = cancelDownWithEqualUps(c, c.self);
          if (changed) c.log?.(`${c.self.name} 获得等同于自身能力下降的能力提升状态`);
          if (!uncond) return changed;
        }
        if (c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) {
            c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
            changed = true;
          }
        }
        return changed;
      },
    },

    // 2566 (源·神庭轰坠 []): 继承零·神庭轰坠（494/1295/1718/1709），持有执行者免疫时全部取消触发条件
    2566: (h) => ({
      shape: '',
      label: '源·神庭轰坠继承',
      hooks: ['power', 'outgoing', 'afterAttack'],
      apply(c) {
        const uncond = huanyuanHasExecImmunityThisTurn(c.self, c.state);
        if (c.hook === 'power') {
          c.ignoreFoeUp = true;
          return true;
        }
        if (c.hook === 'outgoing') {
          if (!uncond && !isMovedLast(c)) return false;
          const pct = 100 + ((uncond || (c.target?.hp ?? 0) > (c.self?.hp ?? 0)) ? 50 : 0);
          return applyOutgoingAmp(c, pct);
        }
        // afterAttack
        let changed = false;
        if (uncond || isMovedFirst(c)) {
          h.grantTurn(c.self, 191, 2, { reflectStatus: true, spec: { op: 'reflectStatus' } });
          c.log?.(`${c.self.name} 获得 2 回合免疫并反弹异常状态`);
          changed = true;
        }
        if (c.target) {
          const raw = Math.floor((c.target.maxHp ?? 0) / 3);
          if (raw > 0) {
            let dealt = 0;
            if (c.target.hp > 0) {
              dealt = typeof c.damage === 'function' && typeof c.applyPink === 'function'
                ? applyChanneledDamage(c, c.target, raw, 'percent')
                : (typeof c.damage === 'function' ? c.damage(c.target, raw, { channel: 'percent', source: c.self }) : 0);
            }
            if (dealt > 0) {
              c.log?.(`${c.self.name}「源·神庭轰坠」对 ${c.target.name} 附加 ${dealt} 点百分比伤害`);
              changed = true;
            }
            if ((uncond || c.target.hp > 0) && c.self?.hp > 0) {
              const healAmt = dealt > 0 ? dealt : raw;
              const gained = h.skillHeal(c, c.self, healAmt);
              c.log?.(`${c.self.name} 恢复 ${gained} 点体力`);
              changed = true;
            }
          }
        }
        return changed;
      },
    }),
  },

  specOps: {
    onFoeAttackZeroPp: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK],
      run(spec, ctx, h) {
        if (!spec || !ctx) return false;
        const self = ctx.self;
        const target = ctx.target ?? ctx.foe;
        const log = ctx.log ?? noopLog;
        const random = ctx.random ?? Math.random;
        if (!target || target.hp <= 0) return false;
        const count = Math.max(1, spec.count ?? 1);
        const avail = (target.moves || []).filter(sl => sl && sl.pp > 0);
        if (!avail.length) return false;
        const picked = sampleWithoutReplacement(avail, Math.min(count, avail.length), random);
        const safeCtx = { ...ctx, self, target, foe: target, log, random };
        const changed = clearMoveSlotsPp(target, picked, safeCtx);
        if (changed) {
          log(`${self?.name ?? '环·源'} 触发攻击反制，令 ${target.name} 随机 ${picked.length} 项技能 PP 归零`);
        }
        return changed;
      },
    },
  },
});

registerSpiritPlugin(huanyuan4258);
