// Meta Batch 12A Core-4 skill SideEffects (20 missing effects):
// #4749 对神兵器肯扎特 (5): 1508, 1076, 692, 1228, 2220
// #3291 瀚宇星皇 (5): 1094, 1095, 1096, 1097, 1098
// #4732 闪光皮神 (2): 1719, 1279
// #4942 极度冰凌·阿克希亚 (8): 1055, 2568, 1023, 2093, 2567, 2569, 1101, 2280
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  clearMoveSlotsPp,
  clearStageSign,
  hasStatDown,
  hasStatUp,
} from './ops.mjs';
import {grantImmuneStatusCharges, procStatUpClearedAuras} from './meta-batch1.mjs';
import {putStatus} from './conditional-status.mjs';
import {hasLockStatDown, hasLockStatUp, isActiveEffect} from './spec-op-handlers.mjs';
import {RANDOM_STATUS_IDS} from './meta-batch7a.mjs';
import {effectiveMaxHpOf} from '../traits/meta-ops-b10a.mjs';
import {
  grantIceCurse,
  hasAkeBenchFrostArmor,
  triggerAkeDefeatedEffect,
  triggerXinghuangFury,
} from '../traits/meta-ops-b12a.mjs';

export const META_BATCH12A_SHAPES = {
  // #4749 对神兵器肯扎特 (5)
  1508: '',
  1076: '',
  692: 't',
  1228: 'tn',
  2220: '',
  // #3291 瀚宇星皇 (5)
  1094: '',
  1095: '',
  1096: '',
  1097: '',
  1098: '',
  // #4732 闪光皮神 (2)
  1719: 'tpp',
  1279: 'n',
  // #4942 极度冰凌·阿克希亚 (8)
  1055: 't',
  2568: 'n',
  1023: 'tcf',
  2093: 'tfftp',
  2567: 't',
  2569: '',
  1101: 'cqn',
  2280: '',
};

export const META_BATCH12A_ARG_SPEC = Object.fromEntries(
  Object.entries(META_BATCH12A_SHAPES).map(([id, shape]) => [Number(id), {count: shape.length, shape}]),
);

const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isPvp = (c) => ((c?.state?.boss ?? 0) === 0);
const isKo = (c) => !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function resolveSelfSide(c) {
  if (c.side === 0 || c.side === 1) return c.side;
  const idx = c.state?.fighters?.indexOf(c.self) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s += 1) if (c.state.teams[s]?.includes(c.self)) return s;
  }
  return -1;
}

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const selfSide = resolveSelfSide(c);
  if (selfSide === 0) return 1;
  if (selfSide === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s += 1) if (c.state.teams[s]?.includes(c.target)) return s;
  }
  return -1;
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function applyPercentDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.damage === 'function' && typeof c.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'percent');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, {channel: 'percent', source: c.self});
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return {removed: 0, gained: 0};
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyPercentDmg(c, target, amt);
  const gained = h?.skillHeal ? h.skillHeal(c, c.self, amt) : (c.heal ? c.heal(c.self, amt) : 0);
  c.log?.(`${c.self?.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return {removed, gained};
}

function reverseSelfStatDown(c) {
  if (!c.self || !hasStatDown(c.self) || hasLockStatDown(c.self)) return false;
  const canUp = !c.canStage || c.canStage(c.self, 1);
  let changed = false;
  for (const k of STAT_KEYS) {
    const val = c.self.stages?.[k] ?? 0;
    if (val < 0) {
      c.self.stages[k] = canUp ? Math.min(6, -val) : 0;
      changed = true;
    }
  }
  if (changed) c.log?.(`${c.self.name} 反转了自身的能力下降状态`);
  return changed;
}

const FALLBACK_HELPERS = {
  grantTurn(fighter, id, turns, fields = {}) {
    if (!fighter) return null;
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
    if (!Array.isArray(fighter.effects)) fighter.effects = [];
    fighter.effects = fighter.effects.filter(
      (e) => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
    );
    fighter.effects.push(effect);
    return effect;
  },
  buffAll(c, delta, fighter = c.self) {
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
      changed = addStage(fighter, k, delta) !== before || changed;
    }
    c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
    return changed;
  },
  skillHeal(c, fighter, amount) {
    const raw = Math.max(0, Math.floor(amount));
    if (!fighter || raw <= 0) return 0;
    if (typeof c.heal === 'function') return c.heal(fighter, raw);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + raw);
    return fighter.hp - before;
  },
  kill(c) {
    if (!c.target || c.target.hp <= 0) return 0;
    const hp = c.target.hp;
    if (typeof c.damage === 'function') return c.damage(c.target, hp, {channel: 'direct', source: c.self});
    c.target.hp = 0;
    return hp;
  },
};

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return FALLBACK_HELPERS.grantTurn(fighter, id, turns, fields);
}

// ==================== 运行时消费钩子（供 engine.mjs / damage-pipeline.mjs 调用） ====================

/** 692 (意志模组·怒): 检查受击方是否持有「免疫致命一击伤害并直接扣除对手等量体力」效果。 */
export function hasCritImmuneReflectDirect(defender) {
  return (defender?.effects || []).some((e) => isActiveEffect(e) && e.spec?.op === 'critImmuneReflectDirect');
}

/**
 * 692 (意志模组·怒): 受暴击伤害时免伤并直接扣除对手等量体力（无视护盾/免粉，受霜域血装阻断体力直改约束）。
 * 返回 `{blocked, reflected}`。
 */
export function applyCritImmuneReflectDirect(defender, attacker, critAmount, state = null, log = null) {
  if (!hasCritImmuneReflectDirect(defender) || !(critAmount > 0)) {
    return {blocked: false, reflected: 0};
  }
  const amt = Math.max(0, Math.floor(critAmount));
  let reflected = 0;
  if (attacker && attacker.hp > 0 && amt > 0) {
    const attSide = state?.fighters?.indexOf(attacker) ?? -1;
    if (attSide >= 0 && hasAkeBenchFrostArmor(state, attSide)) {
      log?.(`${attacker.name} 受「霜域血装」庇护，阻止了 ${defender.name} 的体力直接扣除`);
    } else {
      reflected = Math.min(attacker.hp, amt);
      attacker.hp = Math.max(0, attacker.hp - reflected);
      log?.(`${defender.name} 免疫了致命一击伤害，并直接扣除 ${attacker.name} ${reflected} 点体力`);
    }
  } else {
    log?.(`${defender.name} 免疫了本次致命一击伤害`);
  }
  return {blocked: true, reflected};
}

/** 1023 (冰凌·拥天): 对手攻击 MISS 时，若自身持有 1023 闪避回血光环则恢复最大体力的 1/denom。 */
export function onEvadeMissHeal1023(defender, attacker, move, ctx = null) {
  if (!defender || defender.hp <= 0) return 0;
  if (move && ![1, 2].includes(Number(move.Category ?? move.category))) return 0;
  const fx = (defender.effects || []).find(
    (e) => isActiveEffect(e) && e.spec?.op === 'evade' && (e.spec.missHealDenom ?? 0) > 0,
  );
  if (!fx) return 0;
  const denom = Math.max(1, fx.spec.missHealDenom);
  const raw = Math.floor((defender.maxHp ?? 0) / denom);
  if (raw <= 0) return 0;
  const gained = typeof ctx?.heal === 'function'
    ? ctx.heal(defender, raw)
    : (() => {
      const cap = effectiveMaxHpOf(defender);
      const before = defender.hp;
      defender.hp = Math.min(cap, defender.hp + raw);
      return defender.hp - before;
    })();
  ctx?.log?.(`${defender.name} 闪避了 ${attacker?.name ?? '对手'} 的攻击，恢复 ${gained} 点体力`);
  return gained;
}

function fighterHasInstakillChar(fighter) {
  if (!fighter) return false;
  const c = fighter.characteristic;
  if (typeof c === 'string' && (c === 'shunsha' || c.includes('瞬杀') || c.includes('秒杀'))) return true;
  if (Array.isArray(fighter.characteristics)) {
    if (fighter.characteristics.some((x) => typeof x === 'string' && (x === 'shunsha' || x.includes('瞬杀') || x.includes('秒杀')))) {
      return true;
    }
  }
  return false;
}

/** 2569 (极度·冰点): 统计对方队伍中带有“秒杀/瞬杀”特性的精灵数量。 */
export function countFoeInstakillCharacteristics(state, foeSide, fallbackTarget = null) {
  if (state && foeSide >= 0 && Array.isArray(state.teams?.[foeSide])) {
    return state.teams[foeSide].filter((m) => fighterHasInstakillChar(m)).length;
  }
  const tgt = fallbackTarget ?? (state && foeSide >= 0 ? state.fighters?.[foeSide] : null);
  return fighterHasInstakillChar(tgt) ? 1 : 0;
}

/** 2569 (极度·冰点): 对方每有 1 个含秒杀特性，命中值 +100。 */
export function ake2569AccuracyBonus(self, target, state, move = null) {
  if (move && !move.SideEffect?.includes?.(2569)) return 0;
  const foeSide = target && state?.fighters ? state.fighters.indexOf(target) : -1;
  const cnt = countFoeInstakillCharacteristics(state, foeSide, target);
  return cnt * 100;
}

/** 2569 (极度·冰点): 对方每有 1 个含秒杀特性，20% 概率不消耗 PP。 */
export function ake2569ShouldSavePp(self, target, state, random = Math.random, move = null) {
  if (move && !move.SideEffect?.includes?.(2569)) return false;
  const foeSide = target && state?.fighters ? state.fighters.indexOf(target) : -1;
  const cnt = countFoeInstakillCharacteristics(state, foeSide, target);
  if (cnt <= 0) return false;
  const pct = Math.min(100, cnt * 20);
  return pct >= 100 || random() * 100 < pct;
}

// ==================== 回合类 spec.op 执行器 ====================

/**
 * 统一执行 Batch 12A 挂载的回合类 spec.op：
 * - `onFoeAtkRandomStatusOrClear` (1228): 对手用攻技 → 随机给对手 count 异常，全未触发消对手回合
 * - `xinghuang1095FoeStatusDrainPp` (1095): 对手用属性技命中前 → 对手全技能随机降 1-3 PP（PvP）
 * - `xinghuang1095FoeAtkPercent` (1095): 对手用攻击技使用后 → 对手受最大体力 1/3 百分比伤害（PvP）
 * - `xinghuang1096SkillDrain` (1096): 己方用技能 → 吸对手最大体力 1/3（低半血翻倍）（PvP）
 * - `onUseSkillDrainOrHealBlock` (2093): 己方用技能 → 吸对手 1/denom（低 1/lowDenom 翻倍），未掉血则 blockTurns 回合降疗/封回血
 */
export function runMetaBatch12ASpecOp(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = {...ctx, self, target, foe: target, log, random};
  const round = ctx.state?.round ?? ctx.round ?? 0;

  switch (spec.op) {
    case 'onFoeAtkRandomStatusOrClear': {
      if (!target || target.hp <= 0) return false;
      const count = Math.max(1, spec.count ?? 2);
      const picks = sampleWithoutReplacement(RANDOM_STATUS_IDS, count, random);
      let anyInflicted = false;
      for (const sid of picks) {
        if (putStatus(safeCtx, 'foe', sid, null)) anyInflicted = true;
      }
      if (!anyInflicted) {
        if (typeof safeCtx.clearRound === 'function') {
          const res = safeCtx.clearRound(target);
          log(`${self?.name ?? '自身'} 随机异常全部未触发，尝试消除 ${target.name} 回合类效果（消除 ${res?.cleared ?? 0} 个）`);
        }
      }
      return true;
    }

    case 'xinghuang1095FoeStatusDrainPp': {
      if (!isPvp(safeCtx) || !target || target.hp <= 0) return false;
      const minPp = spec.minPp ?? 1;
      const maxPp = spec.maxPp ?? 3;
      const span = Math.max(1, maxPp - minPp + 1);
      let anyDropped = false;
      for (const sl of target.moves || []) {
        if (sl && typeof sl.pp === 'number' && sl.pp > 0) {
          const drop = minPp + Math.floor(random() * span);
          sl.pp = Math.max(0, sl.pp - drop);
          anyDropped = true;
        }
      }
      if (anyDropped) {
        log(`${self?.name ?? '瀚宇星皇'}「瀚空之门」触发，${target.name} 所有技能随机降低 ${minPp}-${maxPp} 点 PP`);
      }
      return anyDropped;
    }

    case 'xinghuang1095FoeAtkPercent': {
      if (!isPvp(safeCtx) || !target || target.hp <= 0) return false;
      const denom = Math.max(1, spec.denom ?? 3);
      const raw = Math.floor((target.maxHp ?? 0) / denom);
      if (raw <= 0) return false;
      const dealt = applyPercentDmg(safeCtx, target, raw);
      if (dealt > 0) {
        log(`${self?.name ?? '瀚宇星皇'}「瀚空之门」反制攻击，对 ${target.name} 造成 ${dealt} 点百分比伤害`);
      }
      return dealt > 0;
    }

    case 'xinghuang1096SkillDrain': {
      if (!isPvp(safeCtx) || !self || self.hp <= 0 || !target || target.hp <= 0) return false;
      if (round > 0 && spec.lastFiredRound === round) return false;
      if (round > 0) spec.lastFiredRound = round;
      const denom = Math.max(1, spec.denom ?? 3);
      const lowHalf = spec.lowHalfDouble !== false && self.hp * 2 < self.maxHp;
      const amt = Math.floor(((target.maxHp ?? 0) * (lowHalf ? 2 : 1)) / denom);
      if (amt <= 0) return false;
      const {removed, gained} = drainPercent(h, safeCtx, target, amt);
      return removed > 0 || gained > 0;
    }

    case 'onUseSkillDrainOrHealBlock': {
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      if (round > 0 && spec.lastFiredRound === round) return false;
      if (round > 0) spec.lastFiredRound = round;
      const denom = Math.max(1, spec.denom ?? 3);
      const lowDenom = Math.max(1, spec.lowDenom ?? 2);
      const doubled = self.hp * lowDenom < self.maxHp;
      const amt = Math.floor(((target.maxHp ?? 0) * (doubled ? 2 : 1)) / denom);
      const foeHpBefore = target.hp;
      const {removed, gained} = drainPercent(h, safeCtx, target, amt);
      if (target.hp >= foeHpBefore && target.hp > 0) {
        const blockTurns = Math.max(1, spec.blockTurns ?? 2);
        const blockPct = spec.blockPct ?? 100;
        const blockSpec = blockPct >= 100
          ? {op: 'healBlock'}
          : {op: 'healReduce', pct: blockPct};
        grantTurnEffect(h, target, 209301, blockTurns, {bind: 'foe', spec: blockSpec});
        log(`${target.name} 吸取后体力未减少，${blockTurns} 回合内${blockPct >= 100 ? '无法恢复体力' : `恢复效果降低 ${blockPct}%`}`);
        return true;
      }
      return removed > 0 || gained > 0;
    }

    default:
      return false;
  }
}

// ==================== 20 个技能副作用构建 ====================

export function buildMetaBatch12A(h = FALLBACK_HELPERS) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const pow = (apply) => ({hooks: ['power'], apply});

  const invokeFury = (c, furyId, extraOpts = {}) => triggerXinghuangFury(
    c.self,
    c.target,
    c.move,
    c.state,
    c.data ?? c.state?.data ?? null,
    {
      furyId,
      ctx: c,
      random: c.random,
      log: c.log,
      turnIndex: c.turnIndex,
      movedFirst: c.movedFirst,
      ampAddPct: c.ampAddPct,
      ampExtraMuls: c.ampExtraMuls,
      outgoingMul: c.outgoingMul,
      ...extraOpts,
    },
  );

  return {
    // ==================== #4749 对神兵器肯扎特 (5) ====================

    // 1508 (弑神协议·瞬 []): 先出手时无视攻击免疫效果
    1508: {
      hooks: ['beforeAttack'],
      apply(c) {
        if (!isMovedFirst(c)) return false;
        c.ignoreAttackImmune = true;
        c.log?.(`${c.self?.name ?? '自身'} 先出手，本次攻击无视攻击免疫效果`);
        return true;
      },
    },

    // 1076 (意志模组·怒 []): 对手不处于能力提升状态时先制+2
    1076: {
      hooks: ['priority'],
      apply(c) {
        if (!c.target || hasStatUp(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 2;
        return true;
      },
    },

    // 692 (意志模组·怒 [turns]): {0}回合内免疫受到的致命一击伤害并直接扣除对手等量体力
    692: after((c, a) => {
      h.grantTurn(c.self, 692, a[0], {spec: {op: 'critImmuneReflectDirect'}});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合免暴反扣（免疫致命一击伤害并直接扣除对手等量体力）`);
      return true;
    }, '免暴反扣'),

    // 1228 (升变模组·战 [turns, count]): {0}回合内对手用攻技随机给对手{1}种异常，全未触发消对手回合
    1228: after((c, a) => {
      h.grantTurn(c.self, 1228, a[0], {spec: {op: 'onFoeAtkRandomStatusOrClear', count: a[1]}});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合受攻控场（对手使用攻击技能时随机附加 ${a[1]} 种异常，未触发则消回合）`);
      return true;
    }, '受攻控场'),

    // 2220 (灭神协议·袭 []): 将自身攻击和特攻中最高的能力值作为自己的能力值进行攻击
    2220: pow((c) => {
      c.useMaxAtk = true;
      return true;
    }),

    // ==================== #3291 瀚宇星皇 (5) ====================

    // 1094 (圣世惩杀 []): 消回合成功随机2技PP归0；消强成功下2回合怒气概率+20%；结束后对手hp>0则50%触发星皇之怒
    1094: {
      hooks: ['skillEffect', 'afterAttack'],
      apply(c) {
        if (c.hook === 'afterAttack') {
          // 3. 技能结束后对手体力 > 0 → 触发星皇之怒
          if (c.self?.hp > 0 && c.target?.hp > 0) {
            const res = invokeFury(c, 1094);
            return Boolean(res.triggered);
          }
          return false;
        }
        let fired = false;
        const round = c.state?.round ?? c.round ?? 0;

        // 1. 消除对手回合类效果，成功则令对手随机 2 项有 PP 技能归零（PvP）
        if (c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) {
            c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
            fired = true;
            if (isPvp(c)) {
              const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
              if (avail.length > 0) {
                const picked = sampleWithoutReplacement(avail, Math.min(2, avail.length), c.random ?? Math.random);
                clearMoveSlotsPp(c.target, picked, c);
                c.log?.(`${c.self.name} 令 ${c.target.name} 随机 ${picked.length} 项技能 PP 归零`);
              }
            }
          }
        }

        // 2. 消除对手能力提升状态，成功则下 2 回合星皇之怒概率 +20%（PvP）
        if (c.target && hasStatUp(c.target) && !c.blocksClearStatUp?.(c.target) && !hasLockStatUp(c.target)) {
          const cnt = STAT_KEYS.filter((k) => (c.target.stages?.[k] ?? 0) > 0).length;
          if (clearStageSign(c.target, 'up')) {
            c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
            procStatUpClearedAuras(c.target, c.self, cnt, c);
            if (isPvp(c)) {
              const ts = ensureTs(c.self);
              ts.xinghuang1094ChanceStart = round + 1;
              ts.xinghuang1094ChanceUntil = round + 2;
              c.log?.(`${c.self.name} 下 2 回合使用技能触发星皇之怒的概率提升 20%`);
            }
            fired = true;
          }
        }

        return fired;
      },
    },

    // 1095 (瀚空之门 []): 3回合敌用属性技命中前全技降1-3PP + 3回合敌用攻技受1/3粉 + 己方2次免控 + 星皇之怒
    1095: after((c) => {
      h.grantTurn(c.self, 1095, 3, {spec: {op: 'xinghuang1095FoeStatusDrainPp', minPp: 1, maxPp: 3}});
      h.grantTurn(c.self, 109501, 3, {spec: {op: 'xinghuang1095FoeAtkPercent', denom: 3}});
      grantImmuneStatusCharges(h, c, c.self, 109502, 2);
      c.log?.(`${c.self.name}「瀚空之门」生效：3 回合属性反制降PP、攻击反制1/3百分比伤害，免疫下 2 次异常`);
      if (c.self?.hp > 0 && c.target?.hp > 0) {
        invokeFury(c, 1095);
      }
      return true;
    }, '瀚空之门'),

    // 1096 (命宇轮回 []): 全属性+1(低半血翻倍) + 4回合用技吸1/3(低半血翻倍) + 下2次怒气概率翻倍 + 星皇之怒
    1096: after((c) => {
      const lowHalf = c.self && c.self.hp * 2 < c.self.maxHp;
      h.buffAll(c, lowHalf ? 2 : 1, c.self);
      h.grantTurn(c.self, 1096, 4, {spec: {op: 'xinghuang1096SkillDrain', denom: 3, lowHalfDouble: true}});
      const ts = ensureTs(c.self);
      ts.xinghuang1096DoubleChanceHits = 2;
      c.log?.(`${c.self.name}「命宇轮回」生效：4 回合使用技能吸血，且下 2 次使用技能触发星皇之怒概率翻倍`);
      if (c.self?.hp > 0 && c.target?.hp > 0) {
        // 「下 2 次」不消耗刚挂上的次数
        invokeFury(c, 1096, {consumeDoubleChance: false});
      }
      return true;
    }, '命宇轮回'),

    // 1097 (亘古圣辰决 []): 攻伤<280令对手疲惫；未击败则下1回合对手攻技无效；结束后对手hp>0触发星皇之怒
    1097: after((c) => {
      let fired = false;
      if ((c.dealt ?? 0) < 280 && c.target?.hp > 0) {
        // 疲惫 = engine status 6
        if (putStatus(c, 'foe', 6, null)) fired = true;
      }
      if (c.target?.hp > 0) {
        h.grantTurn(c.target, 109701, 1, {delay: 1, bind: 'foe', spec: {op: 'blockAttack', chance: 100}});
        c.log?.(`${c.self.name} 未击败对手，令 ${c.target.name} 下 1 回合使用的攻击技能无效`);
        fired = true;
      }
      if (c.self?.hp > 0 && c.target?.hp > 0) {
        const res = invokeFury(c, 1097);
        if (res.triggered) fired = true;
      }
      return fired;
    }),

    // 1098 (万皇宗魄决 []): 暴击率+20%每次+20%最高100%；暴击后下2次怒气攻技二次伤害不减；结束后对手hp>0触发星皇之怒
    1098: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const ts = ensureTs(c.self);
        if (c.hook === 'outgoing') {
          if (!c._xinghuang1098CritRateApplied) {
            const uses = ts.xinghuang1098Uses || 0;
            const rate = Math.min(1, 0.2 * (uses + 1));
            c.critBonus = (c.critBonus ?? 0) + rate;
            if (rate >= 1) c.sureCrit = true;
            c._xinghuang1098CritRateApplied = true;
          }
          return true;
        }
        // afterAttack
        ts.xinghuang1098Uses = Math.min(4, (ts.xinghuang1098Uses || 0) + 1);
        if (c.crit || c.critHit) {
          ts.xinghuang1098FullDmgHits = 2;
          c.log?.(`${c.self.name} 打出致命一击，下 2 次触发星皇之怒的攻击技能二次伤害不会减少`);
        }
        if (c.self?.hp > 0 && c.target?.hp > 0) {
          invokeFury(c, 1098);
        }
        return true;
      },
    },

    // ==================== #4732 闪光皮神 (2) ====================

    // 1719 (神光 [turns, basePct, critExtraPct]): 击败对手则下{0}回合攻伤+{1}%，暴击击败再+{2}%
    1719: after((c, a) => {
      if (!isKo(c)) return false;
      const isCrit = Boolean(c.crit || c.critHit);
      const totalPct = a[1] + (isCrit ? a[2] : 0);
      h.grantTurn(c.self, 1719, a[0], {
        delay: 1,
        spec: {op: 'outgoingMul', a: 1 + totalPct / 100, attacksOnly: true},
      });
      c.log?.(`${c.self.name} ${isCrit ? '以致命一击' : ''}击败对手，下 ${a[0]} 回合攻击伤害提升 ${totalPct}%`);
      return true;
    }, '击败增伤'),

    // 1279 (神返 [hits]): 反转自身能力下降，成功则对手下{0}次技能无效
    1279: after((c, a) => {
      if (!reverseSelfStatDown(c)) return false;
      if (c.target && c.target.hp > 0) {
        h.grantTurn(c.target, 1279, null, {
          countBased: true,
          bind: 'foe',
          spec: {op: 'blockAnySkill', left: a[0]},
        });
        c.log?.(`${c.self.name} 反转能力下降成功，令 ${c.target.name} 下 ${a[0]} 次使用的技能无效`);
      }
      return true;
    }),

    // ==================== #4942 极度冰凌·阿克希亚 (8) ====================

    // 1055 (极度·寒魄 [turns]): 消除对手能力提升，成功则下{0}回合令对手使用的攻击技能无效
    1055: after((c, a) => {
      if (!c.target || !hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) {
        return false;
      }
      const cnt = STAT_KEYS.filter((k) => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(c.target, 'up')) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
      procStatUpClearedAuras(c.target, c.self, cnt, c);
      if (c.target.hp > 0) {
        h.grantTurn(c.target, 1055, a[0], {
          delay: 1,
          bind: 'foe',
          spec: {op: 'blockAttack', chance: 100},
        });
        c.log?.(`${c.target.name} 下 ${a[0]} 回合使用的攻击技能无效`);
      }
      return true;
    }),

    // 2568 (极度·寒魄 [hits]): 反转自身能力下降，成功则令对手下{0}次属性技能无效
    2568: after((c, a) => {
      if (!reverseSelfStatDown(c)) return false;
      if (c.target && c.target.hp > 0) {
        h.grantTurn(c.target, 2568, null, {
          countBased: true,
          bind: 'foe',
          spec: {op: 'blockStatus', chance: 100, left: a[0]},
        });
        c.log?.(`${c.self.name} 反转能力下降成功，令 ${c.target.name} 下 ${a[0]} 次使用的属性技能无效`);
      }
      return true;
    }),

    // 1023 (冰凌·拥天 [turns, dodgePct, healDenom]): {0}回合内{1}%闪避对手攻击，若对手MISS则回自身最大体力1/{2}
    1023: after((c, a) => {
      h.grantTurn(c.self, 1023, a[0], {
        spec: {op: 'evade', dodge: a[1], missHealDenom: a[2]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合 ${a[1]}% 闪避攻击（对手未命中则恢复最大体力的 1/${a[2]}）`);
      return true;
    }, '闪避回血'),

    // 2093 (冰凌·雪舞 / 告命诗途 / 雷之脉动 / 多彩宏光 [turns, denom, lowDenom, blockTurns, blockPct]):
    // {0}回合内使用技能吸取对手最大体力1/{1}，自身体力低于1/{2}时翻倍，吸取后对手体力未减少则{3}回合内降疗{4}%/封回血
    2093: after((c, a) => {
      h.grantTurn(c.self, 2093, a[0], {
        spec: {
          op: 'onUseSkillDrainOrHealBlock',
          denom: a[1],
          lowDenom: a[2],
          blockTurns: a[3],
          blockPct: a[4],
        },
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合用技吸血光环（吸取对手 1/${a[1]} 最大体力，低 1/${a[2]} 翻倍，未掉血则 ${a[3]} 回合封回血）`);
      return true;
    }, '用技吸血封疗'),

    // 2567 (冰凌·雪舞 [turns]): 获得{0}回合冰呪
    2567: after((c, a) => grantIceCurse(c.self, a[0], c.log)),

    // 2569 (极度·冰点 []): 对方有含秒杀特性 → 取消被击败要求直接触发被击败效果；每1个秒杀特性命中+100、20%不耗PP
    2569: {
      hooks: ['accuracy', 'onUse', 'afterAttack'],
      apply(c) {
        const foeSide = resolveFoeSide(c);
        const cnt = countFoeInstakillCharacteristics(c.state, foeSide, c.target);
        if (cnt <= 0) return false;

        if (c.hook === 'accuracy') {
          c.accuracyAdd = (c.accuracyAdd ?? 0) + cnt * 100;
          return true;
        }
        if (c.hook === 'onUse') {
          // 若引擎未在扣 PP 节点调用 ake2569ShouldSavePp，则此处按 20%*cnt 返还 1 点 PP（防双返）
          if (!c._pp2569Handled && c.slot && typeof c.slot.pp === 'number') {
            c._pp2569Handled = true;
            const pct = Math.min(100, cnt * 20);
            const rng = c.random ?? Math.random;
            if (pct >= 100 || rng() * 100 < pct) {
              const cap = c.slot.maxPp ?? c.slot.MaxPP ?? c.slot.pp + 1;
              c.slot.pp = Math.min(cap, c.slot.pp + 1);
              c.log?.(`${c.self?.name ?? '自身'}「极度·冰点」检测到对方 ${cnt} 个瞬杀特性，本次未消耗 PP`);
              return true;
            }
          }
          return false;
        }
        // afterAttack：取消被击败要求，直接触发极度冰凌·阿克希亚被击败效果
        const res = triggerAkeDefeatedEffect(c.self, c.target, c.state, c.data ?? c.state?.data ?? null, c);
        return Boolean(res?.branch);
      },
    },

    // 1101 (极度·冰点 / 忘川极地 [chance, zeroPpCount, statDrop]):
    // 命中后{0}%秒杀对方；MISS则自身死亡 + 对手随机{1}个技能PP归0 + 对手全属性-{2}
    1101: {
      hooks: ['afterAttack', 'miss'],
      apply(c, a) {
        if (c.hook === 'miss') {
          if (c.self && c.self.hp > 0) {
            if (typeof c.damage === 'function') c.damage(c.self, c.self.hp, {channel: 'direct', source: c.self});
            else c.self.hp = 0;
          }
          let zeroed = 0;
          if (c.target && c.target.hp > 0) {
            const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
            if (avail.length > 0) {
              const picked = sampleWithoutReplacement(avail, Math.min(a[1], avail.length), c.random ?? Math.random);
              clearMoveSlotsPp(c.target, picked, c);
              zeroed = picked.length;
            }
            h.buffAll(c, -Math.abs(a[2]), c.target);
          }
          c.log?.(`${c.self?.name ?? '自身'} 技能未命中，自身阵亡；${c.target?.name ?? '对手'} 随机 ${zeroed} 项技能 PP 归零且全属性 -${Math.abs(a[2])}`);
          return true;
        }
        // afterAttack
        if (!c.target || c.target.hp <= 0) return false;
        const rng = c.random ?? Math.random;
        if (a[0] < 100 && rng() * 100 >= a[0]) {
          c.log?.(`${c.self?.name ?? '自身'} 秒杀未触发`);
          return false;
        }
        const loss = h.kill ? h.kill(c) : FALLBACK_HELPERS.kill(c);
        c.log?.(`${c.target.name} 被秒杀，失去 ${loss} 点体力`);
        return loss > 0;
      },
    },

    // 2280 (极度·忘川 / 纸帷幕·诡叙使 []): 技能无效时，对手下回合无法主动切换精灵
    2280: {
      hooks: ['voided'],
      apply(c) {
        if (!c.target || c.target.hp <= 0) return false;
        h.grantTurn(c.target, 2280, 1, {delay: 1, bind: 'foe', spec: {op: 'switchBlock'}});
        c.log?.(`${c.self?.name ?? '自身'} 技能无效，${c.target.name} 下回合无法主动切换精灵`);
        return true;
      },
    },
  };
}

export const META_BATCH12A_EFFECTS = buildMetaBatch12A(FALLBACK_HELPERS);

registerSpecOps([
  ['onFoeAtkRandomStatusOrClear', [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER]],
  ['xinghuang1095FoeStatusDrainPp', [SPEC_OP_PHASES.FOE_STATUS_PRE]],
  ['xinghuang1095FoeAtkPercent', [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER]],
  ['xinghuang1096SkillDrain', [SPEC_OP_PHASES.RUN_SPEC]],
  ['onUseSkillDrainOrHealBlock', [SPEC_OP_PHASES.RUN_SPEC]],
], runMetaBatch12ASpecOp);
