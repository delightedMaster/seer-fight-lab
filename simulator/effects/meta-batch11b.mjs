// Meta Batch 11B skill SideEffects (15 effects; #4163 逆魂·佩特菲德 1641/1449/1617 -> simulator/spirits/4163-peitefeide.mjs):
// #4468 始皇帝·嬴政 (10): 1899, 1900, 761, 1058, 1901, 1902, 1903, 1904, 1905, 1906
// #4717 原始黑洞·尤纳斯 (5; 2240 in 11A): 1209, 2253, 2034, 2254, 1960
import {registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  clearStageSign,
  hasStatUp,
} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {isActiveEffect} from './spec-op-handlers.mjs';
import {effectiveMaxHpOf} from './ops.mjs';
import {
  yingzhengAddSeals,
  yingzhengSeals,
  yingzhengSetSeals,
  yingzhengStartSevenTurnLock,
} from '../traits/meta-ops-b11b.mjs';

export const META_BATCH11B_SHAPES = {
  // #4468 始皇帝·嬴政 (10)
  1899: '',
  1900: 'Dn',
  761: 'tp',
  1058: 'cDt',
  1901: 'dn',
  1902: 'n',
  1903: 'nn',
  1904: '',
  1905: 'np',
  1906: '',
  // #4717 原始黑洞·尤纳斯 (5; 2240 在 11a 注册)
  1209: 'n',
  2253: 'pn',
  2034: 'cDtp',
  2254: 'pnp',
  1960: 't',
};

const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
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

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

export function calcTypeEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  if (ctx?.effectiveness) {
    try {
      const val = ctx.effectiveness(attackType, defendType);
      if (Number.isFinite(val)) return val;
    } catch {
      // fall through to table calc
    }
  }
  const resolvedData = data ?? ctx?.data ?? ctx?.state?.data ?? null;
  if (resolvedData?.types && resolvedData?.relations) {
    try {
      const a = resolvedData.types.find(t => t.id === attackType);
      const b = resolvedData.types.find(t => t.id === defendType);
      if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
        const rel = (x, y) => {
          const factor = resolvedData.relations.find(r => r.type === x)?.Opponent?.find(o => o.type === y)?.multiple;
          return Number.isFinite(factor) ? factor : 1;
        };
        if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
        if (a.en.length === 1) return combineRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
        const against = y => combineRelation(rel(a.en[0], y), rel(a.en[1], y));
        return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
      }
    } catch {
      return 1;
    }
  }
  return 1;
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
  fighter.effects = fighter.effects.filter(e => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return fallbackGrantTurn(fighter, id, turns, fields);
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
    if (typeof res === 'boolean') {
      return {cleared: res, blocked: false, count: res ? 1 : 0};
    }
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    if (blocked) c.log?.(`${target.name} 的回合类效果受保护，消除失败`);
    else if (count > 0) c.log?.(`${target.name} 的 ${count} 个回合类效果被消除`);
    else c.log?.(`${target.name} 没有可消除的回合类效果`);
    return {cleared: !blocked && count > 0, blocked, count};
  }
  const keep = [];
  let removed = 0;
  for (const e of target.effects || []) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null) {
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

function clearFoeShieldAndBarrier(c) {
  const target = c?.target;
  if (!target) return false;
  let cleared = false;
  if (typeof c.clearShieldBarrier === 'function') {
    const res = c.clearShieldBarrier(target);
    if (res && ((res.shield ?? 0) > 0 || (res.barrier ?? 0) > 0)) cleared = true;
  } else {
    const hadShield = (target.shield ?? 0) > 0;
    const hadBarrier = (target.barrier ?? 0) > 0;
    if (hadShield) {
      target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + target.shield;
      target.shield = 0;
      cleared = true;
    }
    if (hadBarrier) {
      target.barrierLostThisRound = (target.barrierLostThisRound ?? 0) + target.barrier;
      target.barrier = 0;
      cleared = true;
    }
  }
  if (Array.isArray(target.effects)) {
    const before = target.effects.length;
    target.effects = target.effects.filter(e => !(e && e.id === 49 && (e.shield ?? 0) > 0));
    if (target.effects.length < before) cleared = true;
  }
  return cleared;
}

function clearBothStageSignsAndCount(fighter) {
  if (!fighter?.stages) return {totalStages: 0, upKeys: 0};
  const before = {};
  for (const k of STAT_KEYS) before[k] = fighter.stages[k] ?? 0;
  clearStageSign(fighter, 'up');
  clearStageSign(fighter, 'down');
  let totalStages = 0;
  let upKeys = 0;
  for (const k of STAT_KEYS) {
    const afterVal = fighter.stages[k] ?? 0;
    const diff = Math.abs(before[k] - afterVal);
    if (diff > 0) {
      totalStages += diff;
      if (before[k] > 0 && afterVal === 0) upKeys += 1;
    }
  }
  return {totalStages, upKeys};
}

// ==================== Exported Engine / Pipeline Helpers ====================

/** Effect 2254: cumulative permanent outgoing attack damage multiplier from max-HP sacrifice. */
export function younasi2254OutgoingMul(attacker) {
  const pct = attacker?.traitState?.younasi2254AmpPct ?? 0;
  return pct > 0 ? 1 + pct / 100 : 1;
}

/** Effect 761: apply active `healReduce` effects on a fighter to a heal amount. */
export function applyHealReduce(fighter, amount) {
  const raw = Math.max(0, Math.floor(amount ?? 0));
  if (!fighter || raw <= 0) return raw;
  let totalPct = 0;
  for (const e of fighter.effects || []) {
    if (isActiveEffect(e) && e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) > 0) {
      totalPct += e.spec.pct;
    }
  }
  if (totalPct <= 0) return raw;
  const clamped = Math.min(100, totalPct);
  return Math.max(0, Math.floor((raw * (100 - clamped)) / 100));
}

/** Effect 2034: aggregate active `incomingMul` effects on a defender. */
export function incomingMulFromSpecs(defender) {
  if (!defender?.effects?.length) return 1;
  let mul = 1;
  for (const e of defender.effects) {
    if (isActiveEffect(e) && e.spec?.op === 'incomingMul' && e.hits == null && e.spec?.left == null) {
      const pct = e.spec.pct ?? 0;
      mul *= Math.max(0, 1 + pct / 100);
    }
  }
  return mul;
}

/**
 * Runtime interpreter for Batch 11B spec.ops:
 * - `healReduce` (761)
 * - `incomingMul` (2034)
 */
export function runMetaBatch11BSpecOp(spec, ctx) {
  if (!spec || !ctx) return {handled: false};

  if (spec.op === 'healReduce') {
    const pct = Math.max(0, Math.min(100, spec.pct ?? 0));
    const mul = Math.max(0, 1 - pct / 100);
    const raw = Math.max(0, Math.floor(ctx.amount ?? ctx.healAmount ?? 0));
    const reduced = Math.max(0, Math.floor(raw * mul));
    if (ctx.amount != null) ctx.amount = reduced;
    if (ctx.healAmount != null) ctx.healAmount = reduced;
    return {handled: true, mul, pct, amount: reduced};
  }

  if (spec.op === 'incomingMul') {
    const pct = spec.pct ?? 0;
    const mul = Math.max(0, 1 + pct / 100);
    if (ctx.incomingMul != null) ctx.incomingMul *= mul;
    return {handled: true, mul, pct};
  }

  return {handled: false};
}

// ==================== Effect Definitions (18 Effects) ====================

function createMetaBatch11BEffects(h = null) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const skillFx = (apply, label) => (label ? {hooks: ['skillEffect'], label, apply} : {hooks: ['skillEffect'], apply});

  return {
    // ==================== #4468 始皇帝·嬴政 (10) ====================

    // 1899: 自身每拥有1方永昌玺则先制额外+1
    1899: {
      hooks: ['priority'],
      apply(c) {
        const seals = yingzhengSeals(c.self);
        if (seals <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + seals;
        return true;
      },
    },

    // 1900: 消除对手回合类效果，消除成功则对手{0}，若对手不处于回合类效果则获得{1}方永昌玺
    1900: skillFx((c, a) => {
      const [st, sealGain] = a;
      const {cleared} = clearFoeRoundEffects(c);
      if (cleared) {
        const sid = eng(st);
        if (sid != null && c.target && c.target.hp > 0) {
          safePutStatus(c, 'foe', sid, null);
        }
        return true;
      }
      yingzhengAddSeals(c.self, sealGain, c.log);
      return true;
    }, '消回合令对手疲惫否则获永昌玺'),

    // 761: {0}回合内对手恢复体力时恢复效果减少{1}%
    761: after((c, a) => {
      if (!c.target) return false;
      const [turns, reducePct] = a;
      grantTurnEffect(h, c.target, 761, turns, {
        bind: 'foe',
        spec: {op: 'healReduce', pct: reducePct},
      });
      c.log?.(`${c.target.name} ${turns} 回合内恢复体力效果减少 ${reducePct}%`);
      return true;
    }, '降疗'),

    // 1058: 命中则{0}%概率使对手{1}，未触发则对手{2}回合内攻击技能无效
    1058: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [chance, st, blockTurns] = a;
      const sid = eng(st);
      let inflicted = false;
      if (sid != null && safeRollStatusChance(c, chance)) {
        inflicted = safePutStatus(c, 'foe', sid, null);
      }
      if (!inflicted) {
        grantTurnEffect(h, c.target, 1058, blockTurns, {
          bind: 'foe',
          spec: {op: 'blockAttack', chance: 100},
        });
        c.log?.(`${c.self.name} 异常未触发，${c.target.name} ${blockTurns} 回合内攻击技能无效`);
      }
      return true;
    }, '概率异常否则攻击技能无效'),

    // 1901: 全属性+{0}，自身拥有的永昌玺数量≥{1}方时强化效果翻倍
    1901: after((c, a) => {
      const [delta, thresh] = a;
      const mult = yingzhengSeals(c.self) >= thresh ? 2 : 1;
      return buffAllStats(h, c, delta * mult, c.self);
    }, '全属性强化（永昌玺达阈值翻倍）'),

    // 1902: 获得{0}方永昌玺
    1902: after((c, a) => {
      yingzhengAddSeals(c.self, a[0], c.log);
      return true;
    }, '获得永昌玺'),

    // 1903: 自身每拥有{0}方永昌玺则吸取对手{1}点体力
    1903: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [perSeals, drainAmt] = a;
      const times = Math.floor(yingzhengSeals(c.self) / Math.max(1, perSeals));
      if (times <= 0) return false;
      const total = times * drainAmt;
      if (total <= 0) return false;
      drainPercent(h, c, c.target, total);
      return true;
    }, '按永昌玺吸取体力'),

    // 1904: 若对手处于能力提升状态则先制+3
    1904: {
      hooks: ['priority'],
      apply(c) {
        if (!c.target || !hasStatUp(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 3;
        return true;
      },
    },

    // 1905: 自身拥有的永昌玺数量≥{0}方时忽略对手{1}%的双防值
    1905: {
      hooks: ['outgoing'],
      apply(c, a) {
        const sealThresh = a?.[0] ?? 3;
        const ignorePct = a?.[1] ?? 37;
        if (yingzhengSeals(c.self) < sealThresh) return false;
        c.ignoreDefPct = Math.max(c.ignoreDefPct ?? 0, ignorePct);
        c.defIgnorePct = Math.max(c.defIgnorePct ?? 0, ignorePct);
        return true;
      },
    },

    // 1906: 八方无人来朝（每场限成功 1 次）
    1906: skillFx((c) => {
      if (!c.self || c.self.hp <= 0) return false;
      const ts = ensureTs(c.self);
      if (ts.yingzheng1906Used) return false;
      ts.yingzheng1906Used = true;

      clearFoeRoundEffects(c);
      clearFoeShieldAndBarrier(c);

      const fullHp = effectiveMaxHpOf(c.self) ?? c.self.maxHp;
      if (fullHp != null) c.self.hp = fullHp;
      for (const sl of c.self.moves || []) {
        if (!sl) continue;
        const cap = sl.maxPp ?? sl.MaxPP;
        if (cap != null) sl.pp = cap;
      }

      yingzhengSetSeals(c.self, 6, c.log);
      yingzhengStartSevenTurnLock(c.self, c.state, c.log);
      c.log?.(`${c.self.name} 发动「八方无人来朝」：消除对手回合/护盾/护罩，恢复全部体力与 PP，永昌玺置满 6 方并进入七回合锁定`);
      return true;
    }, '八方无人来朝'),

    // ==================== #4717 原始黑洞·尤纳斯 (5) ====================

    // 1209: 消除双方能力上升、下降状态，消除成功则附加消除总段数乘以{0}的固定伤害
    1209: after((c, a) => {
      const [perStage] = a;
      const selfRes = clearBothStageSignsAndCount(c.self);
      const foeRes = clearBothStageSignsAndCount(c.target);
      if (foeRes.upKeys > 0 && c.target) {
        procStatUpClearedAuras(c.target, c.self, foeRes.upKeys, safeStatusCtx(c));
      }
      const totalStages = selfRes.totalStages + foeRes.totalStages;
      if (totalStages <= 0) return false;
      const dmg = totalStages * perStage;
      let dealt = 0;
      if (dmg > 0 && c.target && c.target.hp > 0) {
        dealt = applyChanneledDamageSafe(c, c.target, dmg, 'fixed');
      }
      c.log?.(`${c.self.name} 清除双方共 ${totalStages} 段能力变化，对 ${c.target?.name ?? '对手'} 附加 ${dealt} 点固定伤害`);
      return true;
    }, '消双方能力按段数固伤'),

    // 2253: 附加双方体力值之差{0}%的{1}系伤害
    2253: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      const [pct, typeId] = a;
      const diff = Math.abs((c.self.hp ?? 0) - (c.target.hp ?? 0));
      if (diff <= 0) return false;
      const foeType = c.target.type ?? c.target.typeId;
      const mult = calcTypeEffectiveness(typeId, foeType, c.data ?? c.state?.data, c);
      const dmg = Math.floor(diff * (pct / 100) * mult);
      if (dmg <= 0) return false;
      const dealt = applyChanneledDamageSafe(c, c.target, dmg, 'attribute');
      c.log?.(`${c.self.name} 附加双方体力差 ${diff} × ${pct}% × 克制 ${mult} = ${dealt} 点属性伤害`);
      return true;
    }, '双方体力差系别固伤'),

    // 2034: 消除对手回合类效果，消除成功则{0}%令对手{1}，未触发则{2}回合内自身受到的攻击伤害减少{3}%
    2034: skillFx((c, a) => {
      const [chance, st, turns, reducePct] = a;
      const {cleared} = clearFoeRoundEffects(c);
      if (!cleared) return false;
      let inflicted = false;
      if (cleared && c.target && c.target.hp > 0) {
        const sid = eng(st);
        if (sid != null && safeRollStatusChance(c, chance)) {
          inflicted = safePutStatus(c, 'foe', sid, null);
        }
      }
      if (cleared && inflicted) return true;
      grantTurnEffect(h, c.self, 2034, turns, {
        bind: 'self',
        spec: {op: 'incomingMul', pct: -reducePct},
      });
      c.log?.(`${c.self.name} 异常未触发，${turns} 回合内自身受到的攻击伤害减少 ${reducePct}%`);
      return true;
    }, '消回合概率异常否则受攻减伤'),

    // 2254: 消耗自身体力上限的{0}%，每消耗{1}点本场战斗自身造成的攻击伤害提升{2}%
    2254: after((c, a) => {
      if (!c.self || c.self.hp <= 0) return false;
      const [consumePct, perHp, ampPct] = a;
      const loss = Math.max(1, Math.floor((c.self.maxHp * consumePct) / 100));
      c.self.maxHp = Math.max(1, c.self.maxHp - loss);
      c.self.hp = Math.min(c.self.hp, c.self.maxHp);
      const gainPct = Math.floor(loss / Math.max(1, perHp)) * ampPct;
      const ts = ensureTs(c.self);
      ts.younasi2254AmpPct = (ts.younasi2254AmpPct ?? 0) + gainPct;
      c.log?.(`${c.self.name} 消耗 ${loss} 点体力上限（当前上限 ${c.self.maxHp}），本场战斗攻击伤害额外提升 +${gainPct}%（累计 +${ts.younasi2254AmpPct}%）`);
      return true;
    }, '耗体力上限永久增伤'),

    // 1960: 击败对手则令自身{0}回合内的能力提升状态无法被消除或吸取
    1960: after((c, a) => {
      if (!isKo(c) || !c.self || c.self.hp <= 0) return false;
      const [turns] = a;
      grantTurnEffect(h, c.self, 1960, turns, {
        bind: 'self',
        spec: {op: 'lockStatUp'},
      });
      c.log?.(`${c.self.name} 击败对手，${turns} 回合内自身能力提升状态无法被消除或吸取`);
      return true;
    }, '击败锁定能力提升'),
  };
}

export function buildMetaBatch11B(h) {
  return createMetaBatch11BEffects(h);
}

export const META_BATCH11B_EFFECTS = createMetaBatch11BEffects(null);

registerSpecOps([
  'healReduce',
  'incomingMul',
], runMetaBatch11BSpecOp);
