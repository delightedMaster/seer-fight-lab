/**
 * Shared Deterministic Turn-Phase Orchestrator (`simulator/turn-phases.mjs`).
 *
 * Single source of truth for deterministic skill-action, turn-end, and event-drain
 * phase ordering shared by BOTH `stepBattle` (`engine.mjs`) and `replayObservedTurn`
 * (`observed-engine.mjs`).
 *
 * Normal simulation supplies `effectContext`; observed replay supplies `makeObservedContext`.
 * Both execute the exact same hook & event sequences without duplicating phase logic.
 */
import {
  SKILL_EFFECTS,
  applySkillHook,
  effectsHaveHook,
  hasSkillAura,
  procSkillAuras,
  procDealtAuras,
  procTriggers,
  procTurnEndEffects,
} from './effects/registry.mjs';
import { parseEffects } from './effects/validation.mjs';
import {
  procSpecTriggers,
  procAfterAttackSpecOps,
  procTimedSpecEffects,
  dispatchCarriedSkillHook,
} from './effects/spec-op-handlers.mjs';
import { emit, endTraitTurn } from './traits/index.mjs';
import { clearRegisteredTurnState } from './traits/spirit-helpers.mjs';
import { RULE_CHANNELS, queryRuleAny, runRuleHooks, hasRuleListeners } from './kernel/rule-center.mjs';
import { BATTLE_EVENTS, emitBattleEvent, drainBattleEvents } from './kernel/event-center.mjs';
import { SPEC_OP_PHASES, runRegisteredSpecOpsForPhase } from './kernel/spec-op-registry.mjs';
import { applyStageDeltaAll } from './kernel/stage-pipeline.mjs';
import { reconcileObservedStageRoll } from './kernel/observed-reconcile.mjs';
import { engineStatusFromClient } from './statuses.mjs';
import { putStatus, rollStatusChance } from './effects/conditional-status.mjs';
import { sorenClampFoeStages } from './traits/meta-ops-b9a.mjs';
import { sateOnUseAttack, sateObserveFoeSkill } from './traits/meta-ops-b9b.mjs';
import { puniConsumeElemNullFoe } from './traits/meta-ops-b10a.mjs';
import { leonidaTrySundialNullify, gelaoruiOnFoeSkillTrigger } from './traits/meta-ops-b10b.mjs';
import {
  tryHandle817OnAttacked,
  tryHandle1622FoeStatus,
  proc1622TurnEnd,
  consumeGelaorui2553NullNextSkill,
} from './effects/meta-batch10b.mjs';
import { consumeNullFoeFirstAttack, consumeBlockAnySkill } from './effects/meta-batch11a.mjs';
import { isKenzhateFighter, onKenzhateFoeUseSkill } from './traits/meta-ops-b12a.mjs';
import { mhwtOnAfterSkill } from './traits/meta-ops-b14.mjs';

export function resolvePendingNotKoStatDrops(state, fs, order, makeCtx, log) {
  for (const f of order) {
    if (!f || f.hp <= 0) continue;
    const fSide = fs.indexOf(f);
    if (fSide < 0) continue;
    const foe = fs[1 - fSide];
    if (!foe || foe.hp <= 0) continue;
    const notKoDrops = (f.effects || []).filter(e => e.kind === 'pending' && e.spec?.op === 'notKoStatDownOrSwitchBlock');
    for (const p of notKoDrops) {
      if (foe !== p.spec.target) continue;
      const actCtx = makeCtx(f, foe, { side: fSide }, true);
      let obsBlocked = false;
      if (actCtx.observed) {
        const foeSnap = actCtx.observedEndSnapshots?.[1 - fSide];
        if (foeSnap?.traitState?.['wuxin:scales'] && (foeSnap.traitState['wuxin:scales'].n & 8)) {
          obsBlocked = true;
        } else if (foeSnap?.maxHp && foeSnap.maxHp > foe.maxHp) {
          obsBlocked = true;
        }
      }
      if (obsBlocked || !actCtx.canStage(foe, p.spec.delta) || actCtx.blocksStatDown?.(foe)) {
        log?.(`${foe.name} 免疫能力下降，全属性变化未生效`);
        if (p.spec.switchBlockTurns > 0) {
          foe.effects.push({
            id: p.id, kind: 'turn', turns: p.spec.switchBlockTurns, hits: null, shield: null,
            bind: 'foe', spec: { op: 'switchBlock' },
          });
        }
      } else {
        applyStageDeltaAll(actCtx, foe, p.spec.delta, { ignoreImmunity: true });
        log?.(`${foe.name} 全属性变化 ${p.spec.delta}`);
      }
    }
    const notKoStatusOrBuffs = (f.effects || []).filter(e => e.kind === 'pending' && e.spec?.op === 'notKoStatusOrAllStatUp');
    for (const p of notKoStatusOrBuffs) {
      if (foe !== p.spec.target) continue;
      const actCtx = makeCtx(f, foe, { side: fSide }, true);
      const sid = engineStatusFromClient(p.spec.clientStatus);
      let wantBuff = false;
      let obsReconciled = false;
      if (actCtx.observed && sid != null && foe.hp > 0) {
        const res = foe.resistance;
        const hasResist = Boolean(res && (res.otherPct > 0 || res.primary === sid || res.secondary === sid || res.byStatusId?.[sid] > 0));
        if ((p.spec.chance < 100 || hasResist) && !actCtx.blocksStatus?.(foe, sid)) {
          obsReconciled = true;
          wantBuff = reconcileObservedStageRoll(actCtx, hasResist ? 50 : (100 - p.spec.chance), [{ fighter: f, delta: p.spec.delta }], []);
        }
      }
      let inflicted = false;
      if (!wantBuff && sid != null && (obsReconciled || rollStatusChance(actCtx, Math.min(100, p.spec.chance), { statusId: sid }))) {
        inflicted = putStatus(actCtx, 'foe', sid, null);
        if (obsReconciled) inflicted = true;
      }
      if (!inflicted && p.spec.delta) {
        const res = applyStageDeltaAll(actCtx, f, p.spec.delta);
        if (res.changed > 0) log?.(`${f.name} 未击败对手补偿，全属性变化 +${p.spec.delta}`);
      }
    }
  }
}

/**
 * Defender side, before the skill's negation checks: 肯扎特 on-foe-use-skill trigger and
 * FOE_STATUS_PRE spec ops (status skills only, target must be alive).
 */
export function runFoeSkillPreCastHooks({
  state, data, self, target, move, i, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx,
}) {
  const foeExtra = () => ({
    turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio,
  });
  if (target.hp > 0 && isKenzhateFighter(target)) {
    onKenzhateFoeUseSkill(target, self, move, state, data, makeCtx(target, self, foeExtra(), true));
  }
  if (Number(move.Category) === 4 && target.hp > 0) {
    runRegisteredSpecOpsForPhase(
      target,
      SPEC_OP_PHASES.FOE_STATUS_PRE,
      () => makeCtx(target, self, foeExtra(), true),
    );
  }
}

/**
 * Defender side, negation resolution in exact `stepBattle` order. Runs in normal battle and
 * observed replay alike; returns whether the incoming skill is negated by this point.
 */
export function runFoeSkillNegationHooks({
  state, log, self, target, move, slot, ppBefore, i, foeTurnIndex, foeMovedFirst, hasFirstPrio, actedFirst, makeCtx,
}) {
  let negated = false;
  if (self._nextSkillNegated) {
    delete self._nextSkillNegated;
    negated = true;
  }
  const foeExtra = () => ({
    turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio,
  });
  const foeCtx = (withData = true) => makeCtx(target, self, foeExtra(), withData);
  // 3414 索伦森：对手出手前检查能力等级压制（6 节点之一）
  sorenClampFoeStages(target, self, state, log);
  // 4354 萨特：对手使用技能时观测类型（同类型立刻获1次免控 / 不同类型战阶末获黯穹之尘）
  sateObserveFoeSkill(target, self, move, state, foeCtx(true));
  // 4354 萨特：持有黯穹之尘使用攻击技能时恢复全技能 2 点 PP（Miss 亦触发）
  sateOnUseAttack(self, move, log);
  if (!negated && target.traits?.length) {
    const lock = foeCtx(false);
    emit('beforeFoeSkill', lock, target.traits);
    negated = lock.skillNegated === true;
  }
  // Batch 10 对手技能无效/封属判定（圣谱元素 / 雷王2553 / 古王旧日之晷 / 统一封属通道 / 初始之源1622）
  if (!negated && puniConsumeElemNullFoe(self, target, log)) negated = true;
  if (!negated && consumeGelaorui2553NullNextSkill(self, log)) negated = true;
  if (!negated && consumeBlockAnySkill(self, move, log)) negated = true;
  if (!negated && consumeNullFoeFirstAttack(target, self, move, actedFirst, log)) negated = true;
  if (!negated && leonidaTrySundialNullify(self, { ...move, pp: slot?.pp, ppBefore }, target, state, log)) negated = true;
  if (!negated && Number(move.Category) === 4 && queryRuleAny(RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL, { actor: self, opponent: target, move, state, log })) {
    negated = true;
    log(`${target.name} 魂印封属生效，令 ${self.name} 本次属性技能无效`);
  }
  if (!negated && Number(move.Category) === 4) {
    if (tryHandle1622FoeStatus(target, self, move, foeCtx(true))) negated = true;
  }
  // 4004 圣光格劳瑞登场单次触发器（对手下1次攻技异常转3倍麻痹 / 下1次属技麻痹1回合）
  if (!negated && target.hp > 0 && self.hp > 0) {
    gelaoruiOnFoeSkillTrigger(self, move, target, foeCtx(true));
  }
  // 3414 索伦森登场消强附带：令对手下 1 次属性技能无效（非回合类次数效果）
  if (!negated && Number(move.Category) === 4) {
    const sorenBlockFx = (target.effects || []).find(e => !e.delay && e.spec?.op === 'sorenBlockFoeStatus' && (e.hits == null || e.hits > 0));
    if (sorenBlockFx) {
      sorenBlockFx.hits -= 1;
      if (sorenBlockFx.hits <= 0) target.effects = target.effects.filter(e => e !== sorenBlockFx);
      negated = true;
      log(`${target.name} 登场魂印封属生效，令 ${self.name} 本次属性技能无效`);
    }
  }
  return { negated };
}

/** Attacker side "beforeSkill" phase (命中前我方魂印效果). Returns flags consumed by the caller. */
export function runAttackerBeforeSkillHooks({
  self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, ppBefore, makeCtx,
}) {
  let mustHit = false;
  let ignoreAttackImmune = false;
  if (self.traits?.length && self.hp > 0) {
    const beforeCtx = makeCtx(self, target, {
      turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst,
      hasFirstPriority: hasFirstPrio, slot, ppBefore,
    }, true);
    emit('beforeSkill', beforeCtx, self.traits);
    if (beforeCtx.mustHit) mustHit = true;
    if (beforeCtx.ignoreAttackImmune) ignoreAttackImmune = true;
  }
  return { mustHit, ignoreAttackImmune };
}

/** Skill-aura phase: resets the per-action gate set, then runs skill-gate / custom auras. */
export function runActionSkillAuraPhase({
  self, target, move, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx,
}) {
  self._actionSkillGateIds = new Set();
  if (hasSkillAura(self) || hasRuleListeners(RULE_CHANNELS.ON_PRE_SKILL_AURA)) {
    procSkillAuras(self, makeCtx(self, target, {
      turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
    }, true));
  }
}

/** Shared `voided` skill-effect hook dispatch (negated / blocked / invalid actions). */
export function runSkillVoidedHooks({
  effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx, attackBlocked = false,
}) {
  const ctx = makeCtx(self, target, {
    turnIndex: moveTurnIndex, move, side: i, dealt: 0, crit: false, hit: false,
    movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot, attackBlocked: Boolean(attackBlocked),
  }, true);
  let fired = false;
  if (effectsHaveHook(effects, 'voided')) {
    applySkillHook('voided', effects, ctx);
    fired = true;
  }
  if (runRuleHooks(RULE_CHANNELS.ON_SKILL_FAILED, {
    self, target, move, state: ctx.state, ctx, reason: 'voided', slot, attackBlocked: Boolean(attackBlocked),
  })) {
    fired = true;
  }
  return fired;
}

/** Defender-side `foeAttack` / `foeStatus` trigger dispatch. */
export function runFoeTriggerPhase({
  target, self, move, cat, dealt, strikeDamage, hit, crit, foeIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx, withData = false,
}) {
  const hasDeadAllowed = (target?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.allowDead);
  if (!(self.hp > 0 && (target.hp > 0 || hasDeadAllowed) && target.effects?.length && [1, 2, 4].includes(cat))) return;
  const on = cat === 4 ? 'foeStatus' : 'foeAttack';
  const trigCtx = makeCtx(target, self, {
    turnIndex: foeTurnIndex,
    move,
    side: foeIdx,
    dealt,
    ...(strikeDamage !== undefined ? { strikeDamage } : {}),
    hit,
    crit: Boolean(crit),
    movedFirst: foeMovedFirst,
    hasFirstPriority: !hasFirstPrio,
  }, withData);
  procTriggers(target, trigCtx, on);
  procSpecTriggers(target, trigCtx, on);
  runRegisteredSpecOpsForPhase(target, on === 'foeStatus' ? SPEC_OP_PHASES.FOE_STATUS : SPEC_OP_PHASES.FOE_ATTACK, trigCtx);
}

/** Defender-side `hit` reaction dispatch (procTriggers('hit'), SPEC_OP_PHASES.HIT, SE 817). */
export function runFoeHitReactionPhase({
  target, self, move, cat, dealt, strikeDamage, crit, foeIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx,
}) {
  const hasDeadAllowed = (target?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.allowDead);
  if (!([1, 2].includes(cat) && (target.hp > 0 || hasDeadAllowed) && target.effects?.length)) return;
  const hitDefCtx = makeCtx(target, self, {
    turnIndex: foeTurnIndex,
    move,
    side: foeIdx,
    dealt,
    ...(strikeDamage !== undefined ? { strikeDamage } : {}),
    hit: true,
    crit: Boolean(crit),
    movedFirst: foeMovedFirst,
    hasFirstPriority: !hasFirstPrio,
  }, true);
  procTriggers(target, hitDefCtx, 'hit');
  if (target.hp > 0) {
    runRegisteredSpecOpsForPhase(target, SPEC_OP_PHASES.HIT, hitDefCtx);
    tryHandle817OnAttacked(target, self, move, hitDefCtx);
  }
}

/** Attacker-side post-afterAttack aura & spec-op dispatch. */
export function runActionPostAuraPhase({ self, target, actx, attackResolved, runHitTimedSpecs = false }) {
  if (!self.effects?.length) return;
  procSkillAuras(self, actx, { phase: 'afterAttack' });
  procDealtAuras(self, actx);
  procAfterAttackSpecOps(self, target, actx, attackResolved);
  if (runHitTimedSpecs && self.effects.some(e => e.spec?.op === 'hitStatusOrFlatGuard')) {
    procTimedSpecEffects(self, actx, 'hit');
  }
  runRegisteredSpecOpsForPhase(self, SPEC_OP_PHASES.AFTER_ATTACK, actx);
}

/** Attacker-side `afterSkill` + `mhwtOnAfterSkill` + `afterAttack` soul hooks. */
export function runAttackerAfterSkillTraitsPhase({ self, target, move, state, actx, attackResolved }) {
  if (!(self.hp > 0 && self.traits?.length)) return;
  emit('afterSkill', actx, self.traits);
  mhwtOnAfterSkill(self, target, move, state, actx);
  if (attackResolved) emit('afterAttack', actx, self.traits);
}

/** Attacker-side `actionEnd` carried-skill & soul hooks. */
export function runActionEndHooksPhase({ self, actx, data, getMoveById }) {
  if (!(self.hp > 0)) return;
  dispatchCarriedSkillHook('actionEnd', self, actx, data, getMoveById, parseEffects, SKILL_EFFECTS);
  if (self.traits?.length) emit('actionEnd', actx, self.traits);
}

/** Per-fighter turn-end effects, trait `turnEnd`, and carried-skill `turnEnd` hooks. */
export function runTurnEndEffectsPhase({
  fighter, foe, side, state, data, makeCtx, getMoveById, afterTraits = null,
}) {
  if (!fighter || fighter.hp <= 0) return;
  if (fighter.effects?.length) {
    const teCtx = makeCtx(fighter, foe, { side }, true);
    procTurnEndEffects(fighter, teCtx);
    procTimedSpecEffects(fighter, teCtx, 'turnEnd');
    proc1622TurnEnd(fighter, teCtx);
    runRegisteredSpecOpsForPhase(fighter, SPEC_OP_PHASES.TURN_END, teCtx);
  }
  if (fighter.hp > 0 && fighter.traits?.length) {
    emit('turnEnd', makeCtx(fighter, foe, { side }, true), fighter.traits);
  }
  afterTraits?.();
  if (fighter.hp > 0) {
    const teamMembers = Array.isArray(state.teams?.[side]) ? state.teams[side] : [fighter];
    for (const member of teamMembers) {
      if (!member) continue;
      dispatchCarriedSkillHook('turnEnd', member, makeCtx(fighter, foe, { side }, true), data, getMoveById, parseEffects, SKILL_EFFECTS);
    }
  }
}

/** Round-end trait timer tick + `TURN_END` EventCenter drain + turn-scoped state cleanup. */
export function runRoundEndEventDrainPhase({ state, order, log, damage, heal, data }) {
  endTraitTurn(order.filter(f => f && f.hp > 0), state.round);
  emitBattleEvent(state, BATTLE_EVENTS.TURN_END, { fighters: order });
  drainBattleEvents(state, { state, log, damage, heal, data });
  for (const f of order) clearRegisteredTurnState(f);
}

/** Per-side `TEAM_TURN_END` EventCenter checkpoint (e.g. 4732 Pishen bench feather rescue). */
export function emitTeamTurnEndEvents({ state, firstOrder, fs, log, damage, heal, data }) {
  for (const s of firstOrder) {
    emitBattleEvent(state, BATTLE_EVENTS.TEAM_TURN_END, {
      side: s,
      active: fs[s],
      foe: fs[1 - s],
    });
    drainBattleEvents(state, { state, log, damage, heal, data });
  }
}

/** Round-end tick boundary soul hooks (`roundEndBeforeTick` / `roundEndAfterTick`). */
export function runRoundTickTraitHooksPhase({ hook, order, fs, state, makeCtx }) {
  for (const f of order) {
    if (f && f.hp > 0 && f.traits?.length) {
      const fSide = fs.indexOf(f);
      if (fSide < 0) continue;
      emit(hook, makeCtx(f, fs[1 - fSide], { side: fSide }, true), f.traits);
    }
  }
}
