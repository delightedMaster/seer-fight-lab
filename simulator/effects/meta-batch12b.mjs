// Meta Batch 12B skill SideEffects (30 effects):
// #4586 空元行者 (9; 2093 in 12A): 2086, 2087, 2088, 2089, 2090, 2092, 2094, 2095, 2097
// #3407 格劳恩斯（觉醒） (11; 2093 in 12A): 1089, 1229, 2478, 2479, 2480, 2481, 2483, 2484, 2485, 2486, 2487
// #4622 希拓 (2): 1287, 2126
// #4761 琉梦 (8): 2200, 1687, 2173, 2158, 1785, 2302, 2304, 2305
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
  clearStageSign,
} from './ops.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  engineStatusFromClient,
  isControlled,
} from '../statuses.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {addDevilCurse} from './meta-batch4b.mjs';
import {RANDOM_STATUS_IDS} from './meta-batch7a.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {hasLockStatUp, isActiveEffect} from './spec-op-handlers.mjs';
import {effectiveMaxHpOf} from '../traits/meta-ops-b10a.mjs';
import {
  gelaonsiAverageMarks,
  gelaonsiGroups,
  kongyuanAddPoems,
  kongyuanDealTypeExtraDamage,
  kongyuanPoemCount,
  kongyuanSetMinPoems,
  kongyuanSlotIndex,
  kongyuanTrySpendPoemForExtraAction,
  liumengAddCrisis,
  liumengCrisis,
  liumengHasHopeFlower,
  liumengHopeFlowerDestroyed,
  liumengRetriggerEntry,
} from '../traits/meta-ops-b12b.mjs';

export const META_BATCH12B_SHAPES = {
  // #4586 空元行者 (9; 2093 在 12A 注册)
  2086: '',
  2087: '',
  2088: '',
  2089: '',
  2090: '',
  2092: 'dn',
  2094: 'pnn',
  2095: 'cDtn',
  2097: 't',
  // #3407 格劳恩斯（觉醒） (11; 2093 在 12A 注册)
  1089: 'tn',
  1229: 'f',
  2478: 'cD',
  2479: 'tp',
  2480: 'n',
  2481: '',
  2483: 'np',
  2484: '',
  2485: 'DD',
  2486: 'np',
  2487: '',
  // #4622 希拓 (2)
  1287: 'np',
  2126: '',
  // #4761 琉梦 (8)
  2200: 'DD',
  1687: 't',
  2173: 'n',
  2158: 'D',
  1785: 'tfn',
  2302: '',
  2304: '',
  2305: '',
};

const eng = (idx) => engineStatusFromClient(idx);
const CONTROL_STATUS_IDS = Object.freeze(
  Object.values(STATUS_DEFS).filter((d) => d && d.control).map((d) => d.id),
);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || side < 0) return null;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  if (!state.sideState[side]) state.sideState[side] = {};
  return state.sideState[side];
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safeRollStatusChance(c, baseChance, opts) {
  return rollStatusChance(safeStatusCtx(c), baseChance, opts);
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function pickRandomDistinct(pool, count, rngFn) {
  const rng = typeof rngFn === 'function' ? rngFn : Math.random;
  const copy = [...pool];
  const out = [];
  const take = Math.min(count, copy.length);
  for (let i = 0; i < take; i += 1) {
    const idx = Math.floor(rng() * copy.length);
    out.push(copy.splice(idx, 1)[0]);
  }
  return out;
}

function fallbackGrantTurn(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
  };
  if (turns == null || fields.countBased) effect.countBased = true;
  if (fields.delay) effect.delay = fields.delay;
  if (fields.gate) effect.gate = fields.gate;
  if (fields.born != null) effect.born = fields.born;
  if (fields.spec) effect.spec = fields.spec;
  fighter.effects = fighter.effects.filter((e) => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return fallbackGrantTurn(fighter, id, turns, fields);
}

function grantDelayedAura(h, c, id, turns, spec, target) {
  if (h?.delayedAura) return h.delayedAura(c, id, turns, spec, target);
  return fallbackGrantTurn(target, id, turns, {delay: 1, bind: target === c.self ? 'self' : 'foe', spec});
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
    return c.damage(target, amt, {channel, source: c.self});
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function skillHealSafe(h, c, fighter, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || amt <= 0) return 0;
  if (h?.skillHeal) return h.skillHeal(c, fighter, amt);
  if (typeof c?.heal === 'function') return c.heal(fighter, amt);
  const cap = effectiveMaxHpOf(fighter) ?? fighter.maxHp ?? fighter.hp;
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + amt);
  return Math.max(0, fighter.hp - before);
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return {removed: 0, gained: 0};
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamageSafe(c, target, amt, 'percent');
  const gained = skillHealSafe(null, c, c.self, amt);
  c.log?.(`${c.self.name} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return {removed, gained};
}

function buffAllStats(h, c, delta, fighter = c.self) {
  if (h?.buffAll) return h.buffAll(c, delta, fighter);
  if (!fighter || !Number.isInteger(delta) || delta === 0) return false;
  if (delta < 0 && ((c.canStage && !c.canStage(fighter, delta)) || c.blocksStatDown?.(fighter))) {
    c.log?.(`${fighter.name} 免疫能力下降，全属性变化未生效`);
    return false;
  }
  if (delta > 0 && c.canStage && !c.canStage(fighter, delta)) {
    c.log?.(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
    return false;
  }
  let changed = false;
  for (const k of STAT_KEYS) {
    const before = fighter.stages?.[k] ?? 0;
    if (addStage(fighter, k, delta) !== before) changed = true;
  }
  c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
  return changed;
}

function clearFoeRoundEffects(c) {
  const target = c?.target;
  if (!target) return {cleared: false, blocked: false, count: 0};
  if (typeof c.clearRound === 'function') {
    const res = c.clearRound(target);
    if (typeof res === 'boolean') return {cleared: res, blocked: false, count: res ? 1 : 0};
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    return {cleared: !blocked && count > 0, blocked, count};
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
  return {cleared: removed > 0, blocked: false, count: removed};
}

function hasFoeRoundEffect(target) {
  if (!target?.effects?.length) return false;
  return target.effects.some(
    (e) => e && !e.delay && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null && e.turns > 0 && e.origin !== 'trait',
  );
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

function stealFoeUpSafe(h, c) {
  if (!c?.target || !c?.self) return false;
  if (h?.applyStageVector) {
    const got = takeFoeUp({...c, h});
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

function clearFoeShieldAndBarrier(c) {
  const target = c?.target;
  if (!target) return false;
  let cleared = false;
  if (typeof c.clearShieldBarrier === 'function') {
    const res = c.clearShieldBarrier(target);
    if (res && ((res.shield ?? 0) > 0 || (res.barrier ?? 0) > 0)) cleared = true;
  } else {
    if ((target.shield ?? 0) > 0) {
      target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + target.shield;
      target.shield = 0;
      cleared = true;
    }
    if ((target.barrier ?? 0) > 0) {
      target.barrierLostThisRound = (target.barrierLostThisRound ?? 0) + target.barrier;
      target.barrier = 0;
      cleared = true;
    }
  }
  if (Array.isArray(target.effects)) {
    const before = target.effects.length;
    target.effects = target.effects.filter((e) => !(e && e.id === 49 && (e.shield ?? 0) > 0));
    if (target.effects.length < before) cleared = true;
  }
  return cleared;
}

function estimateEffectivePriority(c) {
  if (Number.isFinite(c?.effectivePriority)) return c.effectivePriority;
  if (Number.isFinite(c?.currentPriority)) return c.currentPriority;
  let prio = (c?.move?.Priority ?? 0) + (c?.priorityAdd ?? 0);
  if (kongyuanSlotIndex(c?.self, c?.move) === 0) prio += 1;
  for (const fx of c?.self?.effects || []) {
    if (!isActiveEffect(fx) || fx.spec?.actsOn) continue;
    if (fx.spec?.op === 'priority') {
      if (fx.spec.attacksOnly && ![1, 2].includes(Number(c?.move?.Category))) continue;
      prio += fx.spec.a ?? 0;
    } else if (fx.spec?.op === 'priorityConditional') {
      prio += prio > (fx.spec.gt ?? 0) ? (fx.spec.boosted ?? 0) : (fx.spec.bonus ?? 0);
    }
  }
  return prio;
}

// ==================== Exported Engine / Pipeline Helpers ====================

/**
 * Effect 2479 (`foeLowHpPriorityBlock`):
 * 检查 `foe` 是否持有 2479 光环且 `actor` 体力低于阈值（默认 30%），满足时 `actor` 所有技能先制效果失效。
 */
export function has2479FoeLowHpPriorityBlock(actor, foe) {
  if (!actor || !foe?.effects?.length || !(actor.maxHp > 0)) return false;
  for (const fx of foe.effects) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'foeLowHpPriorityBlock') continue;
    const hpPct = fx.spec.hpPct ?? 30;
    if (actor.hp * 100 < actor.maxHp * hpPct) return true;
  }
  return false;
}

/**
 * Effect 1687 (`immuneReflectControl`):
 * 检查 `fighter` 是否在 1687 回合光环内免疫并反弹控制类异常状态。
 */
export function hasImmuneReflectControl(fighter, statusId) {
  if (!fighter?.effects?.length || !STATUS_DEFS[statusId]?.control) return false;
  return fighter.effects.some((fx) => isActiveEffect(fx) && fx.spec?.op === 'immuneReflectControl');
}

/**
 * Runtime interpreter for Batch 12B spec.ops:
 * - `onFoeAttackRandomStatus` (1089)
 * - `drainFracBenchHeal` (1785)
 * - `foeLowHpPriorityBlock` (2479)
 * - `immuneReflectControl` (1687)
 */
export function runMetaBatch12BSpecOp(spec, ctx, h = null) {
  if (!spec || !ctx) return {handled: false};

  if (spec.op === 'onFoeAttackRandomStatus') {
    const holder = ctx.self;
    const attacker = ctx.target ?? ctx.foe;
    if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0) {
      return {handled: true, triggered: false, inflicted: 0};
    }
    const count = Math.max(1, spec.count ?? 2);
    const picked = pickRandomDistinct(RANDOM_STATUS_IDS, count, ctx.random);
    const statusCtx = safeStatusCtx({...ctx, self: holder, target: attacker});
    let inflicted = 0;
    for (const sid of picked) {
      if (safePutStatus(statusCtx, 'foe', sid, null)) inflicted += 1;
    }
    ctx.log?.(`${holder.name} 触发反制光环，随机对 ${attacker.name} 附加 ${count} 种异常状态（生效 ${inflicted} 种）`);
    return {handled: true, triggered: true, inflicted};
  }

  if (spec.op === 'drainFracBenchHeal') {
    const self = ctx.self;
    const target = ctx.target ?? ctx.foe;
    if (!self || self.hp <= 0) return {handled: true, triggered: false};
    const capSelf = effectiveMaxHpOf(self) ?? self.maxHp ?? self.hp;
    const wasFull = self.hp >= capSelf;
    const frac = Math.max(1, spec.frac ?? 3);
    if (target && target.hp > 0) {
      const amt = Math.floor((target.maxHp ?? 0) / frac);
      if (amt > 0) drainPercent(h, ctx, target, amt);
    }
    const benchHeal = Math.max(0, spec.benchHeal ?? 100);
    if (wasFull && benchHeal > 0 && ctx.state?.teams) {
      const mySide = findSide(ctx.state, self);
      if (mySide >= 0) {
        let healedAllies = 0;
        for (const m of ctx.state.teams[mySide] || []) {
          if (m && m !== self && m.hp > 0 && !m.vanished) {
            const mCap = effectiveMaxHpOf(m) ?? m.maxHp ?? m.hp;
            const before = m.hp;
            m.hp = Math.min(mCap, m.hp + benchHeal);
            if (m.hp > before) healedAllies += 1;
          }
        }
        if (healedAllies > 0) {
          ctx.log?.(`${self.name} 满体力吸取，为己方 ${healedAllies} 只场下存活精灵各恢复 ${benchHeal} 点体力`);
        }
      }
    }
    return {handled: true, triggered: true, wasFull};
  }

  if (spec.op === 'foeLowHpPriorityBlock') {
    const actor = ctx.actor ?? ctx.target ?? ctx.foe;
    const hpPct = spec.hpPct ?? 30;
    const blocked = Boolean(actor && actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * hpPct);
    return {handled: true, blocked};
  }

  if (spec.op === 'immuneReflectControl') {
    const blocked = Boolean(STATUS_DEFS[ctx.statusId]?.control);
    return {handled: true, blocked, reflect: blocked};
  }

  return {handled: false};
}

/** Effect 1089: trigger `onFoeAttackRandomStatus` auras on `holder` after foe uses an attack move. */
export function tryHandle1089OnFoeAttack(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeAttackRandomStatus') continue;
    const res = runMetaBatch12BSpecOp(fx.spec, {
      ...(ctx || {}),
      self: holder,
      target: attacker,
      foe: attacker,
    });
    if (res.triggered) fired = true;
  }
  return fired;
}

// ==================== Effect Definitions (30 Effects) ====================

function createMetaBatch12BEffects(h = null) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});

  return {
    // ==================== #4586 空元行者 (9) ====================

    // 2086: 空元之诗·渍：若技能无效，则消除对手回合类效果、能力提升效果，消除成功任意一项则令对手诅咒
    2086: {
      hooks: ['voided'],
      label: '空元之诗·渍',
      apply(c) {
        if (!c.self || c.self.hp <= 0 || !c.target) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const roundRes = clearFoeRoundEffects(c);
        const upCleared = clearFoeStatUpsSafe(c);
        if ((roundRes.cleared || upCleared) && c.target.hp > 0) {
          safePutStatus(c, 'foe', 21, null); // 诅咒 (id 21)
        }
        return true;
      },
    },

    // 2087: 空元之诗·镀：若对手处于控制类异常状态，则己方免疫下2次受到的异常状态
    2087: after((c) => {
      if (!c.self || c.self.hp <= 0 || !c.target || !isControlled(c.target)) return false;
      if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
      const mySide = findSide(c.state, c.self);
      if (c.state && mySide >= 0) {
        const ss = ensureSideState(c.state, mySide);
        ss.teamImmuneStatusCharges = (ss.teamImmuneStatusCharges ?? 0) + 2;
        c.log?.(`${c.self.name}「空元之诗·镀」：己方免疫下 2 次受到的异常状态（当前 ${ss.teamImmuneStatusCharges} 次）`);
      } else {
        grantTurnEffect(h, c.self, 2087, null, {
          bind: 'self',
          countBased: true,
          spec: {op: 'immuneStatusCharges', left: 2},
        });
        c.log?.(`${c.self.name}「空元之诗·镀」：免疫下 2 次受到的异常状态`);
      }
      return true;
    }, '空元之诗·镀'),

    // 2088: 空元之诗·柱：若对手处于回合类效果，则对手每有1个技能PP值不为满附加50点次元·龙系伤害且对手下回合无法主动切换精灵
    2088: after((c) => {
      if (!c.self || c.self.hp <= 0 || !c.target || !hasFoeRoundEffect(c.target)) return false;
      if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
      const notFull = (c.target.moves || []).filter(
        (m) => m && (m.maxPp ?? m.MaxPP ?? 0) > 0 && (m.pp ?? 0) < (m.maxPp ?? m.MaxPP),
      ).length;
      if (notFull > 0 && c.target.hp > 0) {
        kongyuanDealTypeExtraDamage(c.self, c.target, notFull * 50, c.state, c.data, '空元之诗·柱', c);
      }
      grantDelayedAura(h, c, 2088, 1, {op: 'switchBlock'}, c.target);
      c.log?.(`${c.target.name} 下回合无法主动切换精灵`);
      return true;
    }, '空元之诗·柱'),

    // 2089: 空元之诗·烙：若自身为先出手，则此技能每剩余1点PP值附加50点次元·龙系伤害，下次击败对手后恢复自身全部体力与PP值
    2089: after((c) => {
      if (!c.self || c.self.hp <= 0 || c.movedFirst !== true) return false;
      if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
      const remPp = Math.max(0, c.slot?.pp ?? 0);
      if (remPp > 0 && c.target && c.target.hp > 0) {
        kongyuanDealTypeExtraDamage(c.self, c.target, remPp * 50, c.state, c.data, '空元之诗·烙', c);
      }
      ensureTs(c.self).kongyuanLaoFullRestorePending = true;
      c.log?.(`${c.self.name}「空元之诗·烙」：下次击败对手后恢复自身全部体力与 PP`);
      return true;
    }, '空元之诗·烙'),

    // 2090: 空元之诗·均：附加双方体力上限差值50%的次元·龙系伤害，自身体力上限高于对手时额外吸取对手第五技能剩余的PP值，自身体力上限低于对手时附加伤害翻倍
    2090: after((c) => {
      if (!c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
      if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
      const selfMax = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? 0;
      const foeMax = effectiveMaxHpOf(c.target) ?? c.target.maxHp ?? 0;
      const diff = Math.abs(selfMax - foeMax);
      let baseAmt = Math.floor(diff * 0.5);
      if (selfMax < foeMax) baseAmt *= 2;
      if (baseAmt > 0) {
        kongyuanDealTypeExtraDamage(c.self, c.target, baseAmt, c.state, c.data, '空元之诗·均', c);
      }
      if (selfMax > foeMax && Array.isArray(c.target.moves)) {
        const foeFifth = c.target.moves.find((m) => m?.fifth) ?? c.target.moves[4] ?? null;
        if (foeFifth && (foeFifth.pp ?? 0) > 0) {
          const stolen = foeFifth.pp;
          foeFifth.pp = 0;
          const selfFifth = (c.self.moves || []).find((m) => m?.fifth) ?? c.self.moves?.[4] ?? c.slot ?? null;
          if (selfFifth) {
            const cap = selfFifth.maxPp ?? selfFifth.MaxPP ?? (selfFifth.pp + stolen);
            selfFifth.pp = Math.min(cap, (selfFifth.pp ?? 0) + stolen);
          }
          c.log?.(`${c.self.name}「空元之诗·均」：吸取 ${c.target.name} 第五技能剩余 ${stolen} 点 PP`);
        }
      }
      return true;
    }, '空元之诗·均'),

    // 2092: 全属性+{0}并将空妄诗章补充至与自身先制等级相等，自身没有空妄诗章时额外书写{1}篇，拥有时强化效果翻倍
    2092: after((c, a) => {
      if (!c.self || c.self.hp <= 0) return false;
      const [delta, extraPoems] = a;
      const hadPoems = kongyuanPoemCount(c.self) > 0;
      const mult = hadPoems ? 2 : 1;
      buffAllStats(h, c, delta * mult, c.self);
      const prioLevel = estimateEffectivePriority(c);
      if (prioLevel > 0) {
        kongyuanSetMinPoems(c.self, prioLevel, c.log);
      }
      if (!hadPoems && extraPoems > 0) {
        kongyuanAddPoems(c.self, extraPoems, c.log);
      }
      return true;
    }, '全属性强化并补空妄诗章'),

    // 2094: 自身每有1篇空妄诗章造成的攻击伤害提升{0}%，若空妄诗章的篇数高于{1}则每有1篇额外附加{2}点真实伤害
    2094: {
      hooks: ['outgoing', 'afterAttack'],
      label: '空妄诗章增伤与真伤',
      apply(c, a) {
        if (!c.self) return false;
        const [pctPerPoem, thresh, truePerPoem] = a;
        const poems = kongyuanPoemCount(c.self);
        if (poems <= 0) return false;
        if (c.hook === 'outgoing') {
          if (c._ky2094Applied) return false;
          c._ky2094Applied = true;
          applyOutgoingAmp(c, poems * pctPerPoem);
          return true;
        }
        if (poems > thresh && c.target && c.target.hp > 0) {
          const dmg = poems * truePerPoem;
          const dealt = applyChanneledDamageSafe(c, c.target, dmg, 'trueDamage');
          c.log?.(`${c.self.name} 持有 ${poems} 篇空妄诗章，附加 ${dealt} 点真实伤害`);
          return true;
        }
        return false;
      },
    },

    // 2095: 自身为满体力时{0}%令对手{1}，未触发则下{2}回合对手所有技能先制-{3}
    2095: after((c, a) => {
      if (!c.self || !c.target) return false;
      const [chance, stIdx, turns, prioDrop] = a;
      const cap = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? c.self.hp;
      const fullHp = c.self.hp >= cap;
      let inflicted = false;
      if (fullHp && c.target.hp > 0) {
        const sid = eng(stIdx);
        if (sid != null && safeRollStatusChance(c, chance)) {
          inflicted = safePutStatus(c, 'foe', sid, null);
        }
      }
      if (!inflicted) {
        grantDelayedAura(h, c, 2095, turns, {op: 'priority', a: -Math.abs(prioDrop)}, c.target);
        c.log?.(`${c.self.name} 满体控未触发，${c.target.name} 下 ${turns} 回合所有技能先制 -${Math.abs(prioDrop)}`);
      }
      return true;
    }, '满体概率异常否则敌降先制'),

    // 2097: 自身不为满体力时{0}回合内对手属性技能无效
    2097: after((c, a) => {
      if (!c.self || !c.target) return false;
      const [turns] = a;
      const cap = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? c.self.hp;
      if (c.self.hp >= cap) return false;
      grantTurnEffect(h, c.target, 2097, turns, {
        bind: 'foe',
        spec: {op: 'blockStatus', chance: 100},
      });
      c.log?.(`${c.self.name} 非满体力，${c.target.name} ${turns} 回合内属性技能无效`);
      return true;
    }, '非满体封属'),

    // ==================== #3407 格劳恩斯（觉醒） (11) ====================

    // 1089: {0}回合内对手使用攻击技能后随机附加给对手{1}种异常状态
    1089: after((c, a) => {
      if (!c.self) return false;
      const [turns, count] = a;
      grantTurnEffect(h, c.self, 1089, turns, {
        bind: 'self',
        spec: {op: 'onFoeAttackRandomStatus', count},
      });
      c.log?.(`${c.self.name} ${turns} 回合内对手使用攻击技能后随机附加 ${count} 种异常状态`);
      return true;
    }, '敌攻后随机附异常'),

    // 1229: 自身体力高于对手时附加自身当前体力1/{0}的百分比伤害
    1229: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      if (c.self.hp <= c.target.hp) return false;
      const [denom] = a;
      const amt = Math.floor(c.self.hp / Math.max(1, denom));
      if (amt <= 0) return false;
      const dealt = applyChanneledDamageSafe(c, c.target, amt, 'percent');
      c.log?.(`${c.self.name} 体力高于对手，附加 ${dealt} 点百分比伤害`);
      return true;
    }, '高体附自身当前体比例粉伤'),

    // 2478: 自身体力低于对手时{0}%令对手{1}
    2478: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      if (c.self.hp >= c.target.hp) return false;
      const [chance, stIdx] = a;
      const sid = eng(stIdx);
      if (sid != null && safeRollStatusChance(c, chance)) {
        safePutStatus(c, 'foe', sid, null);
      }
      return true;
    }, '低体概率异常'),

    // 2479: {0}回合内若对手的体力低于{1}%则对手所有技能先制效果失效
    2479: after((c, a) => {
      if (!c.self) return false;
      const [turns, hpPct] = a;
      grantTurnEffect(h, c.self, 2479, turns, {
        bind: 'self',
        spec: {op: 'foeLowHpPriorityBlock', actsOn: 'foe', hpPct},
      });
      c.log?.(`${c.self.name} ${turns} 回合内若对手体力低于 ${hpPct}% 则对手所有技能先制效果失效`);
      return true;
    }, '敌低血先制失效'),

    // 2480: 对手不处于异常状态时恢复自身所有技能{0}点PP值
    2480: after((c, a) => {
      if (!c.self || !c.target) return false;
      if ((c.target.statuses?.length ?? 0) > 0) return false;
      const [ppGain] = a;
      if (!(ppGain > 0)) return false;
      for (const sl of c.self.moves || []) {
        if (!sl) continue;
        const cap = sl.maxPp ?? sl.MaxPP ?? 0;
        if (cap > 0) sl.pp = Math.min(cap, (sl.pp ?? 0) + ppGain);
      }
      c.log?.(`${c.target.name} 不处于异常状态，${c.self.name} 全部技能恢复 ${ppGain} 点 PP`);
      return true;
    }, '敌无异常回全技PP'),

    // 2481: 下次击败对手时，自身每有1组永劫之痕、炼神之焱为对手下只精灵附加束缚、麻痹、焚烬中的前1种异常状态并吸取其最大体力的10%
    2481: after((c) => {
      if (!c.self) return false;
      const ts = ensureTs(c.self);
      if (isKo(c)) {
        // 本次攻击即击败对手，立即写入对手侧下只精灵登场待结算
        ts.gl2481Pending = false;
        const groups = gelaonsiGroups(c.self);
        const mySide = findSide(c.state, c.self);
        const foeSide = mySide >= 0 ? 1 - mySide : findSide(c.state, c.target);
        if (groups > 0 && foeSide >= 0 && c.state) {
          const ss = ensureSideState(c.state, foeSide);
          ss.gl2481EntryGroups = groups;
          c.log?.(`${c.self.name} 击败对手，记录 ${groups} 组印记将于对手下只精灵出战时结算`);
        }
        return true;
      }
      ts.gl2481Pending = true;
      c.log?.(`${c.self.name} 蓄势「王·焚罡九虺」：下次击败对手时将按印记组数压制对手下只出场精灵`);
      return true;
    }, '击败对手下只精灵按组数附异常吸血'),

    // 2483: 对手每处于{0}项异常状态附加对手最大体力{1}%的百分比伤害
    2483: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [perCount, pct] = a;
      const cnt = c.target.statuses?.length ?? 0;
      const times = Math.floor(cnt / Math.max(1, perCount));
      if (times <= 0) return false;
      const amt = Math.floor(((c.target.maxHp ?? 0) * pct * times) / 100);
      if (amt <= 0) return false;
      const dealt = applyChanneledDamageSafe(c, c.target, amt, 'percent');
      c.log?.(`${c.target.name} 处于 ${cnt} 项异常状态，受到 ${dealt} 点百分比伤害`);
      return true;
    }, '按敌异常数附敌最大体比例粉伤'),

    // 2484: 对手每处于1项异常状态先制+1
    2484: {
      hooks: ['priority'],
      apply(c) {
        const cnt = c.target?.statuses?.length ?? 0;
        if (cnt <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + cnt;
        return true;
      },
    },

    // 2485: 对手同时拥有护盾、护罩时将其消除，消除成功则令对手{0}、{1}
    2485: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [st1, st2] = a;
      const hasShield = (c.target.shield ?? 0) > 0
        || (c.target.effects || []).some((e) => e && !e.delay && e.id === 49 && (e.shield ?? 0) > 0);
      const hasBarrier = (c.target.barrier ?? 0) > 0;
      if (!(hasShield && hasBarrier)) return false;
      const cleared = clearFoeShieldAndBarrier(c);
      if (!cleared) return false;
      const s1 = eng(st1);
      const s2 = eng(st2);
      if (s1 != null) safePutStatus(c, 'foe', s1, null);
      if (s2 != null) safePutStatus(c, 'foe', s2, null);
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 同时持有的护盾与护罩并附加双重异常`);
      return true;
    }, '双消盾罩附双异常'),

    // 2486: 对手每处于{0}项异常状态造成的攻击伤害额外提升{1}%
    2486: {
      hooks: ['outgoing'],
      apply(c, a) {
        const [perCount, pct] = a;
        const cnt = c.target?.statuses?.length ?? 0;
        const times = Math.floor(cnt / Math.max(1, perCount));
        if (times <= 0) return false;
        applyOutgoingAmp(c, times * pct, {extra: true});
        return true;
      },
    },

    // 2487: 未击败对手时，平均自身九劫之痕、百炼之炎的层数
    2487: after((c) => {
      if (!c.self || isKo(c) || !c.target || c.target.hp <= 0) return false;
      gelaonsiAverageMarks(c.self, c.log);
      return true;
    }, '未击败平均九劫与百炼层数'),

    // ==================== #4622 希拓 (2) ====================

    // 1287: 吸取对手能力提升，吸取成功则下{0}次受到的攻击伤害减少{1}%
    1287: after((c, a) => {
      if (!c.self || !c.target) return false;
      const [hits, reducePct] = a;
      if (!stealFoeUpSafe(h, c)) return false;
      grantTurnEffect(h, c.self, 1287, null, {
        bind: 'self',
        countBased: true,
        spec: {op: 'incoming', kind: 'attack', pct: reducePct, left: hits},
      });
      c.log?.(`${c.self.name} 吸取能力提升成功，下 ${hits} 次受到的攻击伤害减少 ${reducePct}%`);
      return true;
    }, '吸强成功获次减攻伤'),

    // 2126: 技能无效时，消除对手回合类效果、能力提升效果，令对手焚烬
    2126: {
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

    // ==================== #4761 琉梦 (8) ====================

    // 2200: 令双方{0}，任意一方未触发则额外令对手{1}
    2200: after((c, a) => {
      const [stBoth, stFallback] = a;
      const sid1 = eng(stBoth);
      const sid2 = eng(stFallback);
      const selfOk = (sid1 != null && c.self?.hp > 0) ? safePutStatus(c, 'self', sid1, null) : false;
      const foeOk = (sid1 != null && c.target?.hp > 0) ? safePutStatus(c, 'foe', sid1, null) : false;
      if ((!selfOk || !foeOk) && sid2 != null && c.target && c.target.hp > 0) {
        safePutStatus(c, 'foe', sid2, null);
      }
      return true;
    }, '双方异常未全触发则追加对手异常'),

    // 1687: {0}回合内免疫并反弹所有受到的控制类异常状态
    1687: after((c, a) => {
      if (!c.self) return false;
      const [turns] = a;
      grantTurnEffect(h, c.self, 1687, turns, {
        bind: 'self',
        spec: {op: 'immuneReflectControl'},
      });
      c.log?.(`${c.self.name} ${turns} 回合内免疫并反弹所有受到的控制类异常状态`);
      return true;
    }, '回合免疫并反弹控制类异常'),

    // 2173: 将对手所处的异常状态转移给自身，每转移一项令对手随机{0}项技能PP值归零
    2173: after((c, a) => {
      if (!c.self || !c.target || !c.target.statuses?.length) return false;
      const [ppClearPer] = a;
      const moved = [...c.target.statuses];
      c.target.statuses = [];
      const rng = typeof c.random === 'function' ? c.random : Math.random;
      const logFn = typeof c.log === 'function' ? c.log : () => {};
      let transferred = 0;
      for (const st of moved) {
        if (!STATUS_DEFS[st.id]) continue;
        // 异常转移直接转入自身（不被自身免控拦截），保留剩余回合
        applyStatus(c.self, st.id, st.turns ?? null, logFn, c.target, false, rng, {convert: true});
        transferred += 1;
      }
      if (transferred > 0 && ppClearPer > 0 && Array.isArray(c.target.moves)) {
        const totalToClear = transferred * ppClearPer;
        const nonZero = c.target.moves.filter((sl) => sl && (sl.pp ?? 0) > 0);
        const chosen = pickRandomDistinct(nonZero, totalToClear, rng);
        if (chosen.length > 0) {
          clearMoveSlotsPp(c.target, chosen, c);
        }
        c.log?.(`${c.self.name} 转移了 ${c.target.name} ${transferred} 项异常状态，令其随机 ${chosen.length} 项技能 PP 归零`);
      }
      return transferred > 0;
    }, '转移对手异常并清敌技能PP'),

    // 2158: 解除自身所处的异常状态，解除成功令对手{0}
    2158: after((c, a) => {
      if (!c.self?.statuses?.length) return false;
      const [stIdx] = a;
      c.self.statuses.length = 0;
      c.log?.(`${c.self.name} 解除了自身全部异常状态`);
      const sid = eng(stIdx);
      if (sid != null && c.target && c.target.hp > 0) {
        safePutStatus(c, 'foe', sid, null);
      }
      return true;
    }, '解自身异常成功令对手异常'),

    // 1785: {0}回合内每回合使用技能吸取对手最大体力的1/{1}，吸取体力时若自身为满体力则恢复己方所有不在场精灵{2}点体力
    1785: after((c, a) => {
      if (!c.self) return false;
      const [turns, frac, benchHeal] = a;
      grantTurnEffect(h, c.self, 1785, turns + 1, {
        gate: 'skill',
        born: c.round,
        bind: 'self',
        spec: {op: 'drainFracBenchHeal', frac, benchHeal},
      });
      c.log?.(`${c.self.name} ${turns} 回合内每回合使用技能吸取对手 1/${frac} 体力，满体力时回复场下存活队友 ${benchHeal} 点体力`);
      return true;
    }, '回合使用技能吸血并满体回场下血'),

    // 2302: 对手每有1个技能PP值小于3先制+1
    2302: {
      hooks: ['priority'],
      apply(c) {
        const lowPp = (c.target?.moves || []).filter((m) => m && (m.pp ?? 0) < 3).length;
        if (lowPp <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + lowPp;
        return true;
      },
    },

    // 2304: 技能无效时，消除对手回合类效果且己方每有1点危机感附加1种控制类异常状态，每有1种未触发对手1回合内属性技能无效且自身重新触发1回合登场效果
    2304: {
      hooks: ['voided'],
      label: '无效消回合按危机感附控否则封属并重触登场',
      apply(c) {
        if (!c.self || !c.target) return false;
        clearFoeRoundEffects(c);
        const mySide = findSide(c.state, c.self);
        const crisis = liumengCrisis(c.state, mySide);
        const rng = typeof c.random === 'function' ? c.random : Math.random;
        const chosen = pickRandomDistinct(CONTROL_STATUS_IDS, crisis, rng);
        while (chosen.length < crisis && CONTROL_STATUS_IDS.length > 0) {
          chosen.push(CONTROL_STATUS_IDS[Math.floor(rng() * CONTROL_STATUS_IDS.length)]);
        }
        let failed = 0;
        for (const sid of chosen) {
          const ok = c.target.hp > 0 ? safePutStatus(c, 'foe', sid, null) : false;
          if (!ok) failed += 1;
        }
        if (failed > 0) {
          grantTurnEffect(h, c.target, 2304, failed, {
            bind: 'foe',
            spec: {op: 'blockStatus', chance: 100},
          });
          liumengRetriggerEntry(c.self, c.state, c.log, failed);
          c.log?.(`${c.self.name} 有 ${failed} 种控制异常未触发：${c.target.name} ${failed} 回合内属性技能无效，且自身重新触发 ${failed} 回合登场效果`);
        }
        return true;
      },
    },

    // 2305: 双方的此条效果本场战斗只能生效1次，若己方存在希望之花则消耗自身全部体力以使己方的危机感+1，若己方的希望之花已被摧毁则使自身获得10层魔王咒怨
    2305: after((c) => {
      if (!c.self) return false;
      const alreadyUsed = c.state
        ? Boolean(c.state.liumeng2305Used)
        : Boolean(c.self.traitState?.liumeng2305Used);
      if (alreadyUsed) return false;
      const mySide = findSide(c.state, c.self);
      if (liumengHasHopeFlower(c.state, mySide)) {
        if (c.state) c.state.liumeng2305Used = true;
        else ensureTs(c.self).liumeng2305Used = true;
        c.self.hp = 0;
        liumengAddCrisis(c.state, mySide, 1, c.log);
        c.log?.(`${c.self.name} 献祭全部体力，令己方「危机感」+1（本场双方共享 1 次效果已消耗）`);
        return true;
      }
      if (liumengHopeFlowerDestroyed(c.state, mySide)) {
        if (c.state) c.state.liumeng2305Used = true;
        else ensureTs(c.self).liumeng2305Used = true;
        addDevilCurse(c.self, 10, c.log);
        c.log?.(`${c.self.name} 因「希望之花」已被摧毁，获得 10 层「魔王咒怨」（本场双方共享 1 次效果已消耗）`);
        return true;
      }
      return false;
    }, '献祭升危机感或获10层魔王咒怨'),
  };
}

export function buildMetaBatch12B(h) {
  return createMetaBatch12BEffects(h);
}

export const META_BATCH12B_EFFECTS = createMetaBatch12BEffects(null);

registerSpecOps([
  'onFoeAttackRandomStatus',
  ['drainFracBenchHeal', [SPEC_OP_PHASES.RUN_SPEC]],
  'foeLowHpPriorityBlock',
  'immuneReflectControl',
], runMetaBatch12BSpecOp);
