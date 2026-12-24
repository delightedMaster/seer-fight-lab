/**
 * Unified Priority & Forced-First Pipeline (`simulator/kernel/priority-pipeline.mjs`).
 *
 * Single source of truth for action priority and round turn-order priority resolution
 * shared by BOTH `simulator/engine.mjs` (`actionPriority` / `resolveRoundPriorities` /
 * `previewTurnOrder`) and `simulator/strategy.mjs` (`effectivePriority`).
 *
 * Supports `explain: true` to return a structured breakdown of every priority source
 * (base move priority, auras, forced-first tiers, trait hooks, RuleCenter channels,
 * caps, and zeroing rules) for `--trace-prio` diagnostics.
 */
import { hasOverclock, hasPriorityBlock } from '../statuses.mjs';
import { resolveGemEffects } from '../equipment/index.mjs';
import {
  auraPriority,
  moveHasPriorityHook,
  movePriorityAdd,
  effectsHaveHook,
  applySkillHook,
} from '../effects/registry.mjs';
import { forcedFirst, FORCED_FIRST_BONUS } from '../effects/conditional-crit-priority.mjs';
import { hasPriorityBlockAura } from '../effects/spec-op-handlers.mjs';
import { emit, traitApprox, canEmitTraitHook } from '../traits/index.mjs';
import {
  RULE_CHANNELS,
  hasBattleRule,
  queryRuleAny,
  queryRuleFirst,
  queryRuleMax,
  queryRuleSum,
} from './rule-center.mjs';

export { FORCED_FIRST_BONUS };

function findMoveSlot(moves, moveId) {
  if (!moves) return undefined;
  for (let i = 0; i < moves.length; i++) {
    if (moves[i].id === moveId) return moves[i];
  }
  return undefined;
}

const NOOP_LOG = () => {};
const ZERO_FN = () => 0;

/**
 * Compute effective action priority for `fs[side]` choosing `move`.
 *
 * When `explain: true`, returns `{ value, tier, breakdown }`; otherwise returns `value` (number).
 */
export function computeActionPriority({
  state,
  fs,
  side,
  move,
  data,
  damage = ZERO_FN,
  log = NOOP_LOG,
  consumeNext = false,
  approx = false,
  random = null,
  foeAction = null,
  effectContext = null,
  getMoveById = null,
  effectiveness = null,
  explain = false,
}) {
  const breakdown = explain ? [] : null;

  if (move?.item || move?.switch != null) {
    if (breakdown) breakdown.push({ source: move.item ? 'item' : 'switch', delta: Infinity });
    return explain ? { value: Infinity, tier: 0, breakdown } : Infinity;
  }
  const fighter = fs?.[side];
  const foe = fs?.[1 - side] ?? null;
  if (!fighter) return explain ? { value: -999, tier: 0, breakdown } : -999;

  let m = move;
  const rawMove = m;
  if (m && !approx && getMoveById && hasBattleRule(state, RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE)) {
    const resolved = queryRuleFirst(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE, { fighter, move: m, data, getMoveById, state });
    if (resolved && resolved !== m) {
      m = resolved;
      if (breakdown) breakdown.push({ source: 'effectiveMove', delta: 0, detail: `${rawMove.ID}->${m.ID}` });
    }
  }

  let value = m?.Priority ?? -999;
  if (breakdown) breakdown.push({ source: 'base', delta: value, detail: m ? `${m.ID}:${m.Name ?? ''}` : 'missingMove' });
  if (!m) return explain ? { value, tier: 0, breakdown } : value;

  if (fighter.nextPriority) {
    value += fighter.nextPriority;
    if (breakdown) breakdown.push({ source: 'nextPriority', delta: fighter.nextPriority });
    if (consumeNext) fighter.nextPriority = undefined;
  }

  let tier = 0;
  let ignoreNegPrio = false;
  let cachedSlot = undefined;
  let slotResolved = false;
  const getSlot = () => {
    if (!slotResolved) {
      cachedSlot = findMoveSlot(fighter.moves, rawMove.ID);
      slotResolved = true;
    }
    return cachedSlot;
  };

  if (!m.item && m.switch == null) {
    // 必先：取持有的必先光环、本技能当回合必先与魂印必先（RuleCenter.FORCED_FIRST_TIER）中的最高等级，只加一次。
    tier = forcedFirst(fighter, m);
    if (breakdown && tier > 0) breakdown.push({ source: 'forcedFirstAura', delta: 0, detail: `tier=${tier}` });
    if (hasBattleRule(state, RULE_CHANNELS.FORCED_FIRST_TIER)) {
      const ruleTier = queryRuleMax(RULE_CHANNELS.FORCED_FIRST_TIER, { fighter, foe, move: m, state, approx });
      if (ruleTier > tier) {
        tier = ruleTier;
        if (breakdown) breakdown.push({ source: 'ruleForcedFirstTier', delta: 0, detail: `tier=${tier}` });
      }
    }

    if (moveHasPriorityHook(m)) {
      const slot = getSlot();
      let ctx;
      if (approx || !effectContext) {
        const foeMove = Number.isInteger(foeAction) && getMoveById ? getMoveById(data, foeAction) : null;
        ctx = {
          self: fighter, target: foe, foe, move: m, slot, foeMove,
          priorityAdd: 0, random: random || ZERO_FN, log: NOOP_LOG, approx: true, state,
        };
        if (effectiveness && foe) {
          Object.defineProperty(ctx, 'foeCounters', { get: () => effectiveness(foe.type, fighter.type, data) > 1 });
        }
      } else {
        ctx = effectContext(state, log, damage, fighter, foe, { move: m, side, slot }, data);
        ctx.hook = 'priority';
      }
      const fromMove = movePriorityAdd(m, ctx);
      if (fromMove) {
        value += fromMove;
        if (breakdown) breakdown.push({ source: 'movePriorityHook', delta: fromMove });
      }
      if (ctx.ignoreNegativePriority) ignoreNegPrio = true;
      if ((ctx.forcedTier ?? 0) > tier) {
        tier = ctx.forcedTier;
        if (breakdown) breakdown.push({ source: 'moveForcedTier', delta: 0, detail: `tier=${tier}` });
      }
    }

    const slot = getSlot();
    if (slot?.gemId) {
      const gemEffects = resolveGemEffects(slot.gemId, data?.gems);
      if (effectsHaveHook(gemEffects, 'priority')) {
        const ctx = (approx || !effectContext)
          ? { self: fighter, target: foe, foe, move: m, slot, priorityAdd: 0, random: random || ZERO_FN, log: NOOP_LOG, approx: true }
          : effectContext(state, log, damage, fighter, foe, { move: m, side, slot });
        applySkillHook('priority', gemEffects, ctx);
        if (ctx.priorityAdd) {
          value += ctx.priorityAdd;
          if (breakdown) breakdown.push({ source: 'gemPriority', delta: ctx.priorityAdd });
        }
      }
    }

    if (tier > 0) {
      value += FORCED_FIRST_BONUS * tier;
      if (breakdown) breakdown.push({ source: 'forcedFirstBonus', delta: FORCED_FIRST_BONUS * tier, detail: `tier=${tier}` });
    }
  }

  let effectiveCat = Number(m.Category);
  let traitPriorityAdd = 0;
  if (canEmitTraitHook(fighter.traits, 'priority')) {
    if (approx || !effectContext) {
      const add = traitApprox(fighter, foe, 'priority', state, { move: m, nextRound: true }).priorityAdd;
      if (add) {
        traitPriorityAdd = add;
        value += add;
        if (breakdown) breakdown.push({ source: 'traitPriorityApprox', delta: add });
      }
    } else {
      const slot = getSlot();
      const ctx = effectContext(state, log, damage, fighter, foe, { move: m, side, slot }, data);
      emit('priority', ctx, fighter.traits);
      if (ctx.effectiveCategory != null) effectiveCat = Number(ctx.effectiveCategory);
      if (ctx.priorityAdd) {
        traitPriorityAdd = ctx.priorityAdd;
        value += ctx.priorityAdd;
        if (breakdown) breakdown.push({ source: 'traitPriority', delta: ctx.priorityAdd });
      }
    }
  }
  if (!m.item && m.switch == null) {
    // 将魂印/特性先制作为 basePriorBonus 传入 auraPriority，使 SE#2098 (priorityConditional) 计入魂印先制 +1
    const bonus = auraPriority(fighter, m, foe, traitPriorityAdd);
    if (bonus) {
      value += bonus;
      if (breakdown) breakdown.push({ source: 'auraPriority', delta: bonus });
    }
  }

  // RuleCenter additive priority deltas (e.g. Gelaonsi status -, Uranus bloodPact +2, 4800 Wuzhu -2)
  if (hasBattleRule(state, RULE_CHANNELS.PRIORITY_DELTA)) {
    const ruleDeltas = breakdown ? [] : null;
    const ruleDelta = queryRuleSum(
      RULE_CHANNELS.PRIORITY_DELTA,
      { fighter, foe, move: m, state, approx, consumeNext },
      ruleDeltas ? { collect: ruleDeltas } : undefined,
    );
    if (ruleDelta) {
      value += ruleDelta;
      if (ruleDeltas) {
        for (let i = 0; i < ruleDeltas.length; i++) {
          breakdown.push({ source: `rule:${ruleDeltas[i].id}`, delta: ruleDeltas[i].delta });
        }
      }
    }
  }

  if (hasOverclock(fighter)) {
    value += 1;
    if (breakdown) breakdown.push({ source: 'overclock', delta: 1 });
  }

  // 2143 无视自身负先制等级
  if (ignoreNegPrio && value < 0) {
    if (breakdown) breakdown.push({ source: 'ignoreNegPrio', delta: -value, detail: `${value}->0` });
    value = 0;
  }

  // 束缚(id 14) 与 priorityBlock(1994/2017/琼华之庇) 与 RuleCenter.PRIORITY_BLOCK(2479 等)：所有正先制/必先归零
  if (value > 0) {
    const blocked = hasPriorityBlock(fighter, foe)
      || hasPriorityBlockAura(fighter, foe)
      || (hasBattleRule(state, RULE_CHANNELS.PRIORITY_BLOCK) && queryRuleAny(RULE_CHANNELS.PRIORITY_BLOCK, { fighter, foe, move: m, state, approx }));
    if (blocked) {
      if (breakdown) breakdown.push({ source: 'priorityBlock', delta: -value, detail: `${value}->0` });
      value = 0;
    }
  }

  // 4004 圣光格劳瑞登场未用技触发器：下回合对手攻击技能先制无法高于 0
  if (value > 0 && (effectiveCat === 1 || effectiveCat === 2)
    && hasBattleRule(state, RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO)
    && queryRuleAny(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, { fighter, foe, move: m, state })) {
    if (breakdown) breakdown.push({ source: 'capFoeAtkPriorityZero', delta: -value, detail: `${value}->0` });
    value = 0;
  }

  return explain ? { value, tier, breakdown } : value;
}

/**
 * Resolve both sides' round priorities, applying cross-side `IGNORE_FOE_PRIORITY`
 * and `CAP_FOE_PRIORITY_TO_SELF` rules in canonical order.
 */
export function resolveRoundPrioritiesPipeline({
  fs,
  selected,
  state,
  data,
  damage = ZERO_FN,
  log = NOOP_LOG,
  consumeNext = false,
  effectContext,
  getMoveById,
  explain = false,
}) {
  const priority = [0, 0];
  const explanations = explain ? [null, null] : null;
  for (let i = 0; i < 2; i++) {
    const r = computeActionPriority({
      state, fs, side: i, move: selected[i], data, damage, log, consumeNext,
      effectContext, getMoveById, explain,
    });
    if (explain) {
      priority[i] = r.value;
      explanations[i] = r.breakdown;
    } else {
      priority[i] = r;
    }
  }

  const hasResolveMove = hasBattleRule(state, RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE);
  const hasIgnoreFoePrio = hasBattleRule(state, RULE_CHANNELS.IGNORE_FOE_PRIORITY);
  const hasCapFoePrio = hasBattleRule(state, RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF);

  if (hasIgnoreFoePrio || hasCapFoePrio) {
    for (let i = 0; i < 2; i++) {
      const sel = selected[i];
      if (!sel || sel.item || sel.switch != null) continue;
      const effMove = hasResolveMove
        ? (queryRuleFirst(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE, { fighter: fs[i], move: sel, data, getMoveById, state }) ?? sel)
        : sel;
      // 统一先制归零通道（2504 / 2603 / 雷伊觉醒 / 2142 / 冰魄·柯尔德寂杀之魄）
      if (hasIgnoreFoePrio && Number.isFinite(priority[1 - i]) && queryRuleAny(RULE_CHANNELS.IGNORE_FOE_PRIORITY, {
        self: fs[i], foe: fs[1 - i], move: effMove, foePriority: priority[1 - i], state,
      })) {
        if (explanations) explanations[1 - i].push({ source: 'ignoreFoePriority', delta: -priority[1 - i], detail: `${priority[1 - i]}->0` });
        priority[1 - i] = 0;
      }
      // 4468 始皇帝·嬴政 5 方永昌玺等：令对手先制等级无法高于自身
      if (hasCapFoePrio && Number.isFinite(priority[1 - i]) && Number.isFinite(priority[i]) && priority[1 - i] > priority[i]
        && queryRuleAny(RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF, {
          self: fs[i], foe: fs[1 - i], state,
        })) {
        const prev = priority[1 - i];
        priority[1 - i] = priority[i];
        if (explanations) explanations[1 - i].push({ source: 'capFoePriorityToSelf', delta: priority[i] - prev, detail: `${prev}->${priority[i]}` });
      }
    }
  }

  return explain ? { priorities: priority, explanations } : priority;
}
