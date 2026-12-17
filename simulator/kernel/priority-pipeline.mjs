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
import { emit, traitApprox } from '../traits/index.mjs';
import { isWuweiSoul, resolveWuweiFifthMove } from '../traits/meta-ops-b8.mjs';
import {
  peekNextSkillPriorityBonus,
  consumeNextSkillPriorityBonus,
} from '../effects/meta-batch10b.mjs';
import {
  RULE_CHANNELS,
  queryRuleAny,
  queryRuleMax,
  queryRuleSum,
} from './rule-center.mjs';

export { FORCED_FIRST_BONUS };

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
  damage = () => 0,
  log = () => {},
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
  const note = (source, delta, detail = null) => {
    if (breakdown) breakdown.push(detail ? { source, delta, detail } : { source, delta });
  };
  const finish = (value, tier = 0) => (explain ? { value, tier, breakdown } : value);

  if (move?.item || move?.switch != null) {
    note(move.item ? 'item' : 'switch', Infinity);
    return finish(Infinity, 0);
  }
  const fighter = fs?.[side];
  const foe = fs?.[1 - side] ?? null;
  if (!fighter) return finish(-999, 0);

  let m = move;
  const rawMove = m;
  if (m && !approx && getMoveById && isWuweiSoul(fighter, state)) {
    const resolved = resolveWuweiFifthMove(fighter, m, data, getMoveById, state);
    if (resolved && resolved !== m) {
      m = resolved;
      note('wuweiFifth', 0, `${rawMove.ID}->${m.ID}`);
    }
  }

  let value = m?.Priority ?? -999;
  note('base', value, m ? `${m.ID}:${m.Name ?? ''}` : 'missingMove');
  if (!m) return finish(value, 0);

  if (fighter.nextPriority) {
    value += fighter.nextPriority;
    note('nextPriority', fighter.nextPriority);
    if (consumeNext) delete fighter.nextPriority;
  }

  let tier = 0;
  let ignoreNegPrio = false;
  if (!m.item && m.switch == null) {
    const bonus = auraPriority(fighter, m, foe);
    if (bonus) {
      value += bonus;
      note('auraPriority', bonus);
    }

    // 必先：取持有的必先光环、本技能当回合必先与魂印必先（RuleCenter.FORCED_FIRST_TIER）中的最高等级，只加一次。
    tier = forcedFirst(fighter, m);
    if (tier > 0) note('forcedFirstAura', 0, `tier=${tier}`);
    const ruleTier = queryRuleMax(RULE_CHANNELS.FORCED_FIRST_TIER, { fighter, foe, move: m, state, approx });
    if (ruleTier > tier) {
      tier = ruleTier;
      note('ruleForcedFirstTier', 0, `tier=${tier}`);
    }

    const p994 = consumeNext ? consumeNextSkillPriorityBonus(fighter) : peekNextSkillPriorityBonus(fighter);
    if (p994) {
      value += p994;
      note('nextSkillPrio994', p994);
    }

    const slot = fighter.moves?.find(s => s.id === rawMove.ID);
    if (moveHasPriorityHook(m)) {
      let ctx;
      if (approx || !effectContext) {
        const foeMove = Number.isInteger(foeAction) && getMoveById ? getMoveById(data, foeAction) : null;
        ctx = {
          self: fighter, target: foe, foe, move: m, slot, foeMove,
          priorityAdd: 0, random: random || (() => 0), log() {}, approx: true, state,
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
        note('movePriorityHook', fromMove);
      }
      if (ctx.ignoreNegativePriority) ignoreNegPrio = true;
      if ((ctx.forcedTier ?? 0) > tier) {
        tier = ctx.forcedTier;
        note('moveForcedTier', 0, `tier=${tier}`);
      }
    }

    const gemEffects = resolveGemEffects(slot?.gemId, data?.gems);
    if (effectsHaveHook(gemEffects, 'priority')) {
      const ctx = (approx || !effectContext)
        ? { self: fighter, target: foe, foe, move: m, slot, priorityAdd: 0, random: random || (() => 0), log() {}, approx: true }
        : effectContext(state, log, damage, fighter, foe, { move: m, side, slot });
      applySkillHook('priority', gemEffects, ctx);
      if (ctx.priorityAdd) {
        value += ctx.priorityAdd;
        note('gemPriority', ctx.priorityAdd);
      }
    }

    if (tier > 0) {
      value += FORCED_FIRST_BONUS * tier;
      note('forcedFirstBonus', FORCED_FIRST_BONUS * tier, `tier=${tier}`);
    }
  }

  let effectiveCat = Number(m.Category);
  if (fighter.traits?.length) {
    if (approx || !effectContext) {
      const add = traitApprox(fighter, foe, 'priority', state, { move: m, nextRound: true }).priorityAdd;
      if (add) {
        value += add;
        note('traitPriorityApprox', add);
      }
    } else {
      const slot = fighter.moves?.find(s => s.id === rawMove.ID);
      const ctx = effectContext(state, log, damage, fighter, foe, { move: m, side, slot }, data);
      emit('priority', ctx, fighter.traits);
      if (ctx.effectiveCategory != null) effectiveCat = Number(ctx.effectiveCategory);
      if (ctx.priorityAdd) {
        value += ctx.priorityAdd;
        note('traitPriority', ctx.priorityAdd);
      }
    }
  }

  // RuleCenter additive priority deltas (e.g. Gelaonsi status -, Uranus bloodPact +2, 4800 Wuzhu -2)
  const ruleDeltas = breakdown ? [] : null;
  const ruleDelta = queryRuleSum(
    RULE_CHANNELS.PRIORITY_DELTA,
    { fighter, foe, move: m, state, approx },
    ruleDeltas ? { collect: ruleDeltas } : undefined,
  );
  if (ruleDelta) {
    value += ruleDelta;
    if (ruleDeltas) {
      for (const r of ruleDeltas) note(`rule:${r.id}`, r.delta);
    }
  }

  if (hasOverclock(fighter)) {
    value += 1;
    note('overclock', 1);
  }

  // 2143 无视自身负先制等级
  if (ignoreNegPrio && value < 0) {
    note('ignoreNegPrio', -value, `${value}->0`);
    value = 0;
  }

  // 束缚(id 14) 与 priorityBlock(1994/2017/琼华之庇) 与 RuleCenter.PRIORITY_BLOCK(2479 等)：所有正先制/必先归零
  const blocked = hasPriorityBlock(fighter, foe)
    || hasPriorityBlockAura(fighter, foe)
    || queryRuleAny(RULE_CHANNELS.PRIORITY_BLOCK, { fighter, foe, move: m, state, approx });
  if (blocked && value > 0) {
    note('priorityBlock', -value, `${value}->0`);
    value = 0;
  }

  // 4004 圣光格劳瑞登场未用技触发器：下回合对手攻击技能先制无法高于 0
  if ([1, 2].includes(effectiveCat) && queryRuleAny(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, { fighter, foe, move: m, state }) && value > 0) {
    note('capFoeAtkPriorityZero', -value, `${value}->0`);
    value = 0;
  }

  return finish(value, tier);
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
  damage = () => 0,
  log = () => {},
  consumeNext = false,
  effectContext,
  getMoveById,
  explain = false,
}) {
  const results = selected.map((m, i) => computeActionPriority({
    state, fs, side: i, move: m, data, damage, log, consumeNext,
    effectContext, getMoveById, explain,
  }));
  const priority = explain ? results.map(r => r.value) : results;
  const explanations = explain ? results.map(r => r.breakdown) : null;

  for (let i = 0; i < 2; i++) {
    if (!selected[i] || selected[i].item || selected[i].switch != null) continue;
    const effMove = isWuweiSoul(fs[i], state)
      ? resolveWuweiFifthMove(fs[i], selected[i], data, getMoveById, state)
      : selected[i];
    // 统一先制归零通道（2504 / 2603 / 雷伊觉醒 / 2142 / 冰魄·柯尔德寂杀之魄）
    if (Number.isFinite(priority[1 - i]) && queryRuleAny(RULE_CHANNELS.IGNORE_FOE_PRIORITY, {
      self: fs[i], foe: fs[1 - i], move: effMove, foePriority: priority[1 - i], state,
    })) {
      if (explanations) explanations[1 - i].push({ source: 'ignoreFoePriority', delta: -priority[1 - i], detail: `${priority[1 - i]}->0` });
      priority[1 - i] = 0;
    }
    // 4468 始皇帝·嬴政 5 方永昌玺等：令对手先制等级无法高于自身
    if (queryRuleAny(RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF, {
      self: fs[i], foe: fs[1 - i], state,
    }) && Number.isFinite(priority[1 - i]) && Number.isFinite(priority[i]) && priority[1 - i] > priority[i]) {
      const prev = priority[1 - i];
      priority[1 - i] = priority[i];
      if (explanations) explanations[1 - i].push({ source: 'capFoePriorityToSelf', delta: priority[i] - prev, detail: `${prev}->${priority[i]}` });
    }
  }

  return explain ? { priorities: priority, explanations } : priority;
}
