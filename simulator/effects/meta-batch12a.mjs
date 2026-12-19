// Meta Batch 12A retained skill SideEffects:
// #4749 对神兵器肯扎特 (5): 1508, 1076, 692, 1228, 2220
// Shared (4942/4586/3407): 2093
// (#3291 1094..1098 -> spirits/3291-xinghuang.mjs; #4732 1719/1279 -> spirits/4732-pishen.mjs;
//  #4942 1055/2568/1023/2567/2569/1101/2280 -> spirits/4942-akexiya.mjs)
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {RULE_CHANNELS, queryRuleAny} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  hasStatUp,
  effectiveMaxHpOf,
} from './ops.mjs';
import {putStatus} from './conditional-status.mjs';
import {isActiveEffect} from './spec-op-handlers.mjs';
import {RANDOM_STATUS_IDS} from './meta-batch7a.mjs';

export const META_BATCH12A_SHAPES = {
  // #4749 对神兵器肯扎特 (5)
  1508: '',
  1076: '',
  692: 't',
  1228: 'tn',
  2220: '',
  // Shared (4942/4586/3407)
  2093: 'tfftp',
};

export const META_BATCH12A_ARG_SPEC = Object.fromEntries(
  Object.entries(META_BATCH12A_SHAPES).map(([id, shape]) => [Number(id), {count: shape.length, shape}]),
);

const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isPvp = (c) => ((c?.state?.boss ?? 0) === 0);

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
  if (!c.self || !hasStatDown(c.self)) return false;
  const { changed } = reverseStatDowns(c, c.self, { respectLock: true, checkCanUp: true, zeroIfCannotUp: true });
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
    if (attSide >= 0 && queryRuleAny(RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE, { state, targetSide: attSide, target: attacker, source: defender, log })) {
      // Blocked by direct HP rewrite guard (logged by rule)
    } else {
      reflected = Math.min(attacker.hp, amt);
      attacker.hp = Math.max(0, attacker.hp - reflected);
      log?.(`${defender.name} 免疫了致命一击伤害，并直接扣除 ${attacker.name} ${reflected} 点体力`);
      if (attacker.hp <= 0 && reflected > 0 && state?.inBattlePhase) {
        const foeActed = attSide >= 0 && state._roundChoiceKinds?.[1 - attSide] !== 'none';
        queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, {
          fighter: attacker, state, foeActed, log, data: state.data,
        });
      }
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
        const blockSpec = {op: 'healReduce', pct: blockPct, ignoreClearFoeRound: true};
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

    // ==================== 共享 SE (4942 / 4586 / 3407) ====================
    // 2093 (冰凌·雪舞 / 告命诗途 / 雷之脉动 / 多彩宏光 [turns, denom, lowDenom, blockTurns, blockPct]):
    // {0}回合内使用技能吸取对手最大体力1/{1}，自身体力低于1/{2}时翻倍，吸取后对手体力未减少则{3}回合内降疗{4}%/封回血
    2093: after((c, a) => {
      const spec = {
        op: 'onUseSkillDrainOrHealBlock',
        denom: a[1],
        lowDenom: a[2],
        blockTurns: a[3],
        blockPct: a[4],
      };
      if (typeof h.skillGate === 'function') h.skillGate(c, 2093, a[0], spec);
      else h.grantTurn(c.self, 2093, a[0], {gate: 'skill', born: c.round, spec});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合用技吸血光环（吸取对手 1/${a[1]} 最大体力，低 1/${a[2]} 翻倍，未掉血则 ${a[3]} 回合封回血）`);
      return true;
    }, '用技吸血封疗'),
  };
}

export const META_BATCH12A_EFFECTS = buildMetaBatch12A(FALLBACK_HELPERS);

registerSpecOps([
  ['onFoeAtkRandomStatusOrClear', [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER]],
  ['onUseSkillDrainOrHealBlock', [SPEC_OP_PHASES.RUN_SPEC]],
], runMetaBatch12ASpecOp);
