/**
 * Observed-Replay Battle Engine Adapter (`simulator/observed-engine.mjs`).
 *
 * Extracted from `simulator/engine.mjs` to keep normal simulation (`stepBattle`)
 * cleanly separated from real-packet observed replay (`replayObservedTurn` /
 * `replayObservedSwitch` / `markObservedInitialEffects`), while sharing the exact
 * deterministic hook and event pipelines via `simulator/turn-phases.mjs`.
 */
import {
  STATUS_DEFS,
  setStatusAttemptObserver,
  tickStatusesOnOpponentActionStart,
  tickStatusDurations,
  ensureStatuses,
} from './statuses.mjs';
import { parseEffects } from './effects/validation.mjs';
import {
  SKILL_EFFECTS,
  applySkillHook,
  beginRoundAuras,
  procOnUse,
  procStatOnOpponentStatus,
  effectsHaveHook,
  statusMoveBlockedByAura,
  attackMoveBlockedByAura,
  consumeConvertAttackDamage,
  clearPendingEffects,
  resolvePendingUnbeatenSkillEffects,
} from './effects/registry.mjs';
import { collectIncomingDefenseSpecs, consumeIncomingDefenseCharges } from './effects/conditional-defense.mjs';
import { consumeIncomingHalfHit } from './effects/spec-op-handlers.mjs';
import { resolveObservedZeroDamageBlock } from './damage-pipeline.mjs';
import { emit, traitBlocks, traitCritImmunity } from './traits/index.mjs';
import { RULE_CHANNELS, queryRuleAny, queryRuleFirst, queryRuleSum, runRuleHooks } from './kernel/rule-center.mjs';
import { getSpiritPluginMeta } from './kernel/spirit-plugin.mjs';
import { setFighterType, syncObservedType, tickShentuTypeDecay } from './kernel/type-pipeline.mjs';
import { getUncertaintyHandler, materializeUncertainty, normalizeUncertaintyFact } from './kernel/worldline.mjs';
import { isOffFieldTargetBlocked } from './effects/spec-op-handlers.mjs';
import { snapshotBenchResources, syncBenchGuard } from './effects/ops.mjs';
import {
  resolvePendingNotKoStatDrops,
  runFoeSkillPreCastHooks,
  runFoeSkillNegationHooks,
  runAttackerBeforeSkillHooks,
  runActionSkillAuraPhase,
  runSkillVoidedHooks,
  runFoeTriggerPhase,
  runFoeHitReactionPhase,
  runActionPostAuraPhase,
  runAttackerAfterSkillTraitsPhase,
  runActionEndHooksPhase,
  runTurnEndEffectsPhase,
  runRoundEndEventDrainPhase,
  emitTeamTurnEndEvents,
  runRoundTickTraitHooksPhase,
} from './turn-phases.mjs';

export const OBSERVED_DET_RAND = () => 0.999999;

const noopLog = () => {};

// Observed replay normally lets authoritative packets own HP. Action-start DoT is the
// exception: later pre-skill hooks (for example full-HP checks) need the same transient HP
// that normal stepBattle would see. The end-of-turn snapshot remains authoritative.
function applyObservedTimingDamage(fighter, amount) {
  if (!fighter || fighter.hp <= 0) return 0;
  // Never let transient DoT kill a fighter during observed replay: authoritative packets
  // own deaths, and dropping HP to 0 mid-turn would wrongly abort subsequent observed skills.
  const maxRemovable = Math.max(0, fighter.hp - 1);
  const lost = Math.min(maxRemovable, Math.max(0, Math.floor(Number(amount) || 0)));
  fighter.hp -= lost;
  return lost;
}

function applyObservedTimingHeal(fighter, amount) {
  if (!fighter || fighter.hp <= 0) return 0;
  const before = fighter.hp;
  fighter.hp = Math.min(fighter.maxHp, fighter.hp + Math.max(0, Math.floor(Number(amount) || 0)));
  return fighter.hp - before;
}

function tagObservedEffects(fighters) {
  for (const f of fighters) {
    if (!f || !Array.isArray(f.effects)) continue;
    for (const e of f.effects) {
      if (e && !e._serverAuth) e.inferredFromHistory = true;
    }
  }
}

function recordUncertainty(state, kindOrFact, fields = null) {
  if (!state) return null;
  const raw = fields ? { kind: kindOrFact, ...fields } : { ...kindOrFact };
  if (!raw.kind) return null;
  const fact = normalizeUncertaintyFact(raw, 0);
  fact.bornRound = raw.bornRound ?? fact.bornRound ?? state.round ?? 0;
  state.uncertainties ??= [];
  state.uncertainties = state.uncertainties.filter(e => e && e.key !== fact.key);
  state.uncertainties.push(fact);
  return fact;
}

function clearUncertaintiesForSlot(state, side, slot) {
  if (!Array.isArray(state?.uncertainties) || !state.uncertainties.length) return;
  state.uncertainties = state.uncertainties.filter(fact => {
    if (!fact || fact.side !== side || fact.slot !== slot) return true;
    const handler = getUncertaintyHandler(fact.kind);
    return handler?.lifecycle?.clearOnSwitchOut === false;
  });
}

/**
 * Generic evidence checkpoint: registered kind handlers decide whether a real-packet
 * action resolves a hidden-outcome belief (return `{value}` to materialize, `{drop:true}`
 * to discard, or nothing to keep).
 */
function collapseUncertaintiesOnSkill(state, act, sIdx, foeIdx, cat, dealt) {
  if (!Array.isArray(state?.uncertainties) || !state.uncertainties.length) return;
  const self = state.fighters?.[sIdx];
  const target = state.fighters?.[foeIdx];
  const selfSlot = state.active?.[sIdx] ?? 0;
  const foeSlot = state.active?.[foeIdx] ?? 0;
  const round = state.round ?? 0;
  const keep = [];
  for (const fact of state.uncertainties) {
    const handler = getUncertaintyHandler(fact.kind);
    let resolution;
    if (handler && typeof handler.onObservedAction === 'function') {
      resolution = handler.onObservedAction({
        state, fact, act, self, target,
        selfSide: sIdx, selfSlot, foeSide: foeIdx, foeSlot,
        cat, dealt, round,
      });
    }
    if (resolution && resolution.drop) continue;
    if (resolution && Object.prototype.hasOwnProperty.call(resolution, 'value')) {
      materializeUncertainty(state, fact.kind, resolution.value, fact, { mode: 'evidence', state });
      continue;
    }
    keep.push(fact);
  }
  state.uncertainties = keep;
}

function tickUncertainties(state) {
  if (!Array.isArray(state?.uncertainties) || !state.uncertainties.length) return;
  const keep = [];
  for (const fact of state.uncertainties) {
    if (!fact) continue;
    const handler = getUncertaintyHandler(fact.kind);
    if (handler?.lifecycle?.tickTurns === false || fact.turns == null) {
      keep.push(fact);
      continue;
    }
    const nextTurns = Number(fact.turns) - 1;
    if (nextTurns > 0) keep.push({ ...fact, turns: nextTurns });
  }
  state.uncertainties = keep;
}

function syncObservedSnapshotToFighter(f, snap, { syncEffects = false } = {}) {
  if (!f || !snap) return;
  if (snap.tempMaxHp != null) f.tempMaxHp = Math.max(0, Number(snap.tempMaxHp));
  if (snap.maxHp > 0) f.maxHp = Math.max(1, Number(snap.maxHp));
  if (snap.hp != null) f.hp = Math.max(0, Math.min(f.maxHp + (f.tempMaxHp || 0), Number(snap.hp)));
  if (snap.stages) {
    const st = snap.stages;
    f.stages = {
      atk: Number(st.atk ?? 0),
      def: Number(st.def ?? 0),
      spAtk: Number(st.spAtk ?? st.sp_atk ?? 0),
      spDef: Number(st.spDef ?? st.sp_def ?? 0),
      spd: Number(st.spd ?? 0),
      accuracy: Number(st.accuracy ?? st.acc ?? 0),
    };
  }
  if (snap.shield != null) f.shield = Number(snap.shield);
  if (snap.barrier != null) f.barrier = Number(snap.barrier);
  if (Array.isArray(snap.statuses)) {
    f.statuses = snap.statuses.map(s => ({ ...s }));
  }
  if (snap.type && snap.hasAuthType !== false) syncObservedType(f, snap.type);
  if (Array.isArray(snap.moves) && Array.isArray(f.moves)) {
    const byId = new Map(snap.moves.map(m => [Number(m.id), m]));
    for (const fm of f.moves) {
      const sm = byId.get(Number(fm.id));
      if (!sm) continue;
      if (sm.pp != null) fm.pp = Math.max(0, Number(sm.pp));
      if (sm.maxPp != null && fm.maxPp == null) fm.maxPp = Number(sm.maxPp);
    }
  }
  if (syncEffects) {
    if (Array.isArray(snap.clearedTraitKeys) && snap.clearedTraitKeys.length && f.traitState) {
      for (const ck of snap.clearedTraitKeys) delete f.traitState[ck];
    }
    if (snap.traitState && Object.keys(snap.traitState).length) {
      f.traitState ??= {};
      for (const [tk, tv] of Object.entries(snap.traitState)) {
        if (tk === 'wudao:state' && f.traitState[tk]) {
          const prev = f.traitState[tk];
          const evolvedInLive = prev.n !== tv.n;
          const nextB = evolvedInLive ? Math.max(0, (prev.b ?? 0) - 1) : (prev.b ?? 0);
          f.traitState[tk] = { ...structuredClone(tv), b: nextB, l: prev.l ?? 0, steps: prev.steps ?? 0 };
        } else {
          f.traitState[tk] = structuredClone(tv);
        }
      }
    }
  }
  if (syncEffects && Array.isArray(snap.effects)) {
    const authEffects = snap.effects.map(e => ({ ...e, _serverAuth: true }));
    const hasAuth48 = Boolean(snap.hasAuthStatuses) || authEffects.some(e => e.id === 48 || e.immuneStatus);
    const authSignIds = new Set(authEffects.filter(e => e.signId != null).map(e => e.signId));
    const authOps = new Set(authEffects.map(e => e.spec?.op).filter(Boolean));
    const OBSERVED_AUTH_SIGN_OPS = new Set(['liangjie', 'weiqie', 'wuzhu', 'dihuangTao', 'bafangZhenwudi', 'moonNight']);
    const keptSim = (f.effects || []).filter(e => {
      if (!e) return false;
      if (e._serverAuth) return false;
      if (hasAuth48 && (e.id === 48 || e.immuneStatus)) return false;
      if (e.signId != null && authSignIds.has(e.signId)) return false;
      if (e.spec?.op && authOps.has(e.spec.op)) return false;
      if (snap.hasAuthSigns && e.spec?.op && OBSERVED_AUTH_SIGN_OPS.has(e.spec.op)) return false;
      return true;
    });
    f.effects = [...authEffects, ...keptSim];
  }
}

/**
 * Create the observed-replay adapter bound to core engine primitives.
 * Eliminates circular imports between `engine.mjs` and `observed-engine.mjs`.
 */
export function createObservedEngine(deps) {
  const {
    effectContext,
    canStageForFighter,
    turnInfoFor,
    ensureSideState,
    ensureGuardFields,
    syncTeamCounts,
    syncShenhunStatusFlags,
    runEntry,
    resetFighterOnSwitchOut,
    applySideEntryHandoffs,
    clearRoundEffects,
    clearShieldBarrier,
    applyCritDefenseBreak,
    tickRoundEffects,
    tickGuardTimers,
    getMoveById,
    challengerOf,
    turnPlans,
  } = deps;

  function makeObservedContext(state, self, target, extra, data) {
    const ctx = effectContext(state, noopLog, () => 0, self, target, extra, data);
    ctx.random = OBSERVED_DET_RAND;
    ctx.damage = () => 0;
    ctx.heal = () => 0;
    ctx.applyPink = () => 0;
    ctx.applyTrue = () => 0;
    ctx.instantKill = () => false;
    ctx.forceExpel = () => false;
    ctx.observed = true;
    ctx.observedEndSnapshots = extra?.observedEndSnapshots ?? null;
    ctx.observedPreSelfStages = extra?.observedPreSelfStages ?? null;
    ctx.observedPreTargetStages = extra?.observedPreTargetStages ?? null;
    ctx.observedHpCandidates = extra?.observedHpCandidates ?? null;
    ctx.observedStatusSucceeded = (victim, statusIds) => {
      if (!victim) return false;
      const vIdx = state.fighters ? state.fighters.indexOf(victim) : -1;
      if (vIdx < 0) return false;
      const snap = ctx.observedEndSnapshots?.[vIdx];
      if (!snap || !Array.isArray(snap.statuses)) return false;
      const ids = Array.isArray(statusIds) ? statusIds.map(Number) : [Number(statusIds)];
      for (const id of ids) {
        const endRec = snap.statuses.find(s => Number(s.id) === id);
        if (!endRec) continue;
        const curRec = (victim.statuses || []).find(s => Number(s.id) === id);
        if (!curRec) return true;
        if (endRec.turns != null && curRec.turns != null && Number(endRec.turns) > Number(curRec.turns)) return true;
      }
      return false;
    };
    ctx.recordUncertainty = (kind, fields) => recordUncertainty(state, kind, fields);
    return ctx;
  }

  function triggerObservedLethalSurvive(state, victim, attacker, data, evidenceSnap = null) {
    if (!victim || victim.hp <= 0) return;
    const foeActed = true;
    const victimSide = state.fighters.indexOf(victim);
    if (victim.monsterId === 3311 && evidenceSnap?.traitState?.['counter:shentu']?.n > 0) {
      const curN = victim.traitState?.['counter:shentu']?.n ?? 0;
      if (curN <= 0) {
        victim.traitState ??= {};
        victim.traitState['counter:shentu'] = structuredClone(evidenceSnap.traitState['counter:shentu']);
      }
    }
    if (queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: victim, state, foeActed, log: noopLog, clearRound: () => {}, data })) return;
    if (victim.traits?.length) {
      if (victim.monsterId === 13311 && victim.type !== 223) {
        const surviveCtx = makeObservedContext(state, victim, attacker, { side: victimSide, damageAmount: victim.hp }, data);
        emit('surviveLethal', surviveCtx, victim.traits);
        if (victim.type === 223) return;
      }
      const savedHp = victim.hp;
      victim.hp = 0;
      const koCtx = makeObservedContext(state, victim, attacker, { side: victimSide }, data);
      emit('onKo', koCtx, victim.traits);
      if (victim.hp <= 0) victim.hp = savedHp;
    }
  }

  /**
   * Tag initial entry effects produced by `createBattle` so online search retains
   * them under `strictLiveFow`.
   */
  function markObservedInitialEffects(state) {
    if (!state?.fighters) return;
    tagObservedEffects(state.fighters);
  }

  /**
   * Replay an observed switch (voluntary or forced replacement) on a live hydrated
   * simulator state using the simulator's exact `resetFighterOnSwitchOut` + `runEntry`.
   */
  function replayObservedSwitch(state, side, toSlot, options = {}) {
    if (!state?.teams?.[side]) return false;
    const team = state.teams[side];
    if (!Number.isInteger(toSlot) || toSlot < 0 || toSlot >= team.length) return false;
    const prevSlot = state.active[side];
    const incoming = team[toSlot];
    if (!incoming) return false;
    const forced = Boolean(options.forced);
    const expelled = Boolean(options.expelled);

    if (toSlot !== prevSlot) {
      const outgoing = team[prevSlot];
      clearUncertaintiesForSlot(state, side, prevSlot);
      ensureSideState(state, side).lastOutSlot = prevSlot;
      if (forced && !expelled) {
        if (outgoing) {
          outgoing.hp = 0;
          runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'benchDeath', state, fighter: outgoing, koSide: side, log: noopLog });
        }
      } else if (outgoing) {
        const xuanwuExpel = expelled || queryRuleAny(RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL, { state });
        runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, { state, side, fighter: outgoing, reason: xuanwuExpel ? 'expel' : 'voluntarySwitch', log: noopLog });
        resetFighterOnSwitchOut(outgoing, {
          state,
          side,
          foe: state.fighters[1 - side],
          log: noopLog,
          clearRound: t => clearRoundEffects(t),
          clearShieldBarrier: t => clearShieldBarrier(t, noopLog),
        });
      }
      state.active[side] = toSlot;
      state.fighters[side] = incoming;
      incoming.turnsOnField = 0;
      incoming._switchedInRound = state.round ?? 0;
      ensureGuardFields(incoming);
      if (options.maxHp > 0) incoming.maxHp = Math.max(1, Number(options.maxHp));
      if (options.hp != null) incoming.hp = Math.max(0, Math.min(incoming.maxHp, Number(options.hp)));
      applySideEntryHandoffs(state, side, noopLog);
      syncTeamCounts(state);
      runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'sync', state });
      if (incoming.hp > 0) {
        runEntry(state, [side], state.round ?? 0, [], {
          observed: true,
          observedEndSnapshots: options.observedEndSnapshots ?? null,
        });
      }
      syncShenhunStatusFlags(state);
      tagObservedEffects(state.fighters);
      return true;
    }

    if (options.maxHp > 0) incoming.maxHp = Math.max(1, Number(options.maxHp));
    if (options.hp != null) incoming.hp = Math.max(0, Math.min(incoming.maxHp, Number(options.hp)));
    return false;
  }

  /**
   * Replay ONE completed real-battle turn in-place on a hydrated simulator state
   * using the simulator's exact shared turn-phase hooks anchored to observed packets.
   */
  function replayObservedTurn(state, observedTurn, data) {
    if (!state || !observedTurn) return state;
    const fs = state.fighters;
    state.round = Number(observedTurn.round ?? ((state.round ?? 0) + 1));
    const phaseCb = typeof observedTurn.onPhaseSnapshot === 'function' ? observedTurn.onPhaseSnapshot : null;
    const emitPhase = phaseCb
      ? (phase, meta = null) => {
          phaseCb(phase, {
            round: state.round,
            stages: [fs[0]?.stages ? { ...fs[0].stages } : null, fs[1]?.stages ? { ...fs[1].stages } : null],
            hp: [fs[0]?.hp ?? 0, fs[1]?.hp ?? 0],
            activeIds: [fs[0]?.monsterId ?? 0, fs[1]?.monsterId ?? 0],
            ...(meta || {}),
          });
        }
      : null;

    // 1) Switches observed in this turn
    for (const sw of observedTurn.switches || []) {
      replayObservedSwitch(state, sw.side, sw.slot, {
        forced: Boolean(sw.forced),
        expelled: Boolean(sw.expelled),
        hp: sw.hp,
        maxHp: sw.maxHp,
        observedEndSnapshots: observedTurn.endSnapshots ?? null,
      });
    }
    emitPhase?.('afterSwitch', { switchCount: (observedTurn.switches || []).length });

    let benchSnap = snapshotBenchResources(state);

    // 2) Start-of-round aura activation (promotes `delay: 1` auras from prior turn) + turnStart hooks
    const foeNoDmgPreRound = [state.sideState?.[0]?.foeNoDmgStatusTurns ?? 0, state.sideState?.[1]?.foeNoDmgStatusTurns ?? 0];
    const preShenhunLen = [
      Array.isArray(state.sideState?.[0]?.shenhun?.items) ? state.sideState[0].shenhun.items.length : null,
      Array.isArray(state.sideState?.[1]?.shenhun?.items) ? state.sideState[1].shenhun.items.length : null,
    ];
    for (const f of fs) {
      if (!f) continue;
      if (!Array.isArray(f.effects)) f.effects = [];
      ensureStatuses(f);
      ensureGuardFields(f);
      f.turnsOnField = (f.turnsOnField ?? 0) + 1;
    }
    const endSnaps = observedTurn.endSnapshots ?? null;
    const evidenceEndSnaps = endSnaps ?? observedTurn.evidenceEndSnapshots ?? null;
    const prevResist39Turns = [
      Number((fs[0]?.statuses || []).find(st => Number(st.id) === 39)?.turns ?? 0),
      Number((fs[1]?.statuses || []).find(st => Number(st.id) === 39)?.turns ?? 0),
    ];
    const skills = observedTurn.skills || [];
    let currentActionIdx = -1;
    setStatusAttemptObserver((victim, stId, applied) => {
      let obsApplied = applied;
      if (obsApplied && stId === 5 && evidenceEndSnaps) {
        const vSide = fs.indexOf(victim);
        const snap = vSide >= 0 ? evidenceEndSnaps[vSide] : null;
        if (snap) {
          const hasParaResist = Boolean(
            victim?.resistance && ((victim.resistance.byStatusId?.[5] ?? 0) > 0 || (victim.resistance.otherPct ?? 0) > 0),
          );
          const snapResist39 = (snap.statuses || []).find(st => Number(st.id) === 39);
          const snapResist39Turns = snapResist39 ? Number(snapResist39.turns ?? 1) : 0;
          const gainedOrRefreshedResist39 = snapResist39Turns >= 1
            && (prevResist39Turns[vSide] <= 0 || snapResist39Turns >= prevResist39Turns[vSide]);
          const actedAfterOppFirst = currentActionIdx === 0
            && skills.length >= 2 && skills[0].side !== vSide && skills[1].side === vSide && !skills[1].failed;
          if (hasParaResist && (gainedOrRefreshedResist39 || actedAfterOppFirst)) {
            obsApplied = false;
          }
        }
      }
      runRuleHooks(RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE, {
        state, victim, statusId: stId, applied: obsApplied, clearRound: foe => clearRoundEffects(foe), log: noopLog,
      });
    });
    try {
    const makeObsCtx = (holder, other, extra) =>
      makeObservedContext(state, holder, other, { ...(extra || {}), observedEndSnapshots: evidenceEndSnaps }, data);
    const roundLifecycleBag = {};
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRoundSnap', state, fs, log: noopLog });
    beginRoundAuras(fs, state.round, fighter => {
      const sIdx = fs.indexOf(fighter);
      return makeObservedContext(state, fighter, fs[1 - sIdx], { side: sIdx, observedEndSnapshots: endSnaps }, data);
    });
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRound', state, bag: roundLifecycleBag, log: noopLog });
    const preTurnHp = [fs[0]?.hp ?? 0, fs[1]?.hp ?? 0];
    const postSkillSwitches = observedTurn.postSkillSwitches || [];
    const itemSides = new Set(observedTurn.itemSides || []);
    const preSwBySide = new Map((observedTurn.switches || []).map(sw => [sw.side, sw]));
    const selectedMoves = [0, 1].map(s => {
      const sk = skills.find(a => a.side === s);
      if (sk) return getMoveById(data, Number(sk.moveId)) ?? null;
      if (itemSides.has(s)) return { item: true };
      const sw = preSwBySide.get(s);
      if (sw && !sw.forced) return { switch: sw.slot };
      return null;
    });
    const firstSide = skills[0]?.side ?? challengerOf(state);
    const firstOrder = [firstSide, 1 - firstSide];
    turnPlans.set(state, {
      moves: selectedMoves,
      order: skills.length ? skills.map(a => a.side) : null,
      firstSide,
    });
    state._roundChoiceKinds = [0, 1].map(s => {
      const mv = selectedMoves[s];
      if (!mv || mv.item || mv.switch != null) return 'none';
      return Number(mv.Category) === 4 ? 'status' : 'attack';
    });
    for (let s = 0; s < 2; s++) {
      const f = fs[s];
      tickShentuTypeDecay(f);
      if (f && f.hp > 0 && f.traits?.length) {
        emit('turnStart', makeObservedContext(state, f, fs[1 - s], { side: s, selectedMove: selectedMoves[s], observedEndSnapshots: endSnaps }, data), f.traits);
      }
    }
    emitPhase?.('afterTurnStart');
    const lethalTriggered = [false, false];
    const lastObservedHp = [null, null];
    const preRoundHp = [fs[0]?.hp ?? 0, fs[1]?.hp ?? 0];
    const roundDealtTo = [0, 0];

    // Consume one-shot priority bonuses (nextPriority & SE 994 nextSkillPriorityBonus) for sides
    // that selected a skill this round — mirrors stepBattle's priority resolution phase BEFORE
    // turn skills run (so any new bonus granted during this turn's actions persists to next turn).
    for (let s = 0; s < 2; s++) {
      const mv = selectedMoves[s];
      if (!mv || mv.item || mv.switch != null || !fs[s]) continue;
      if (fs[s].nextPriority) delete fs[s].nextPriority;
      queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, { fighter: fs[s], foe: fs[1 - s], move: mv, state, approx: false, consumeNext: true });
    }

    // Apply authoritative pre-skill item HP heals (e.g. 4762 湮灭之主·咤克斯 using HP item to reach full HP before foe skill)
    const itemHpAfter = Array.isArray(observedTurn.itemHpAfter) ? observedTurn.itemHpAfter : null;
    if (itemHpAfter) {
      for (let s = 0; s < 2; s++) {
        const ihp = itemHpAfter[s];
        if (ihp != null && Number.isFinite(Number(ihp)) && fs[s] && fs[s].hp > 0) {
          fs[s].hp = Math.max(1, Math.min(fs[s].maxHp, Number(ihp)));
          preRoundHp[s] = fs[s].hp;
        }
      }
    }
    // Apply publicly observed PP-potion refills (and clear any prior randomPpClear uncertainty on that slot).
    const ppItemSides = Array.isArray(observedTurn.ppItemSides) ? observedTurn.ppItemSides : null;
    if (ppItemSides && ppItemSides.length) {
      for (const s of ppItemSides) {
        const f = fs[s];
        if (!f || f.hp <= 0) continue;
        for (const sl of f.moves || []) {
          if (!sl || sl.maxPp === 0) continue;
          const cap = sl.maxPp ?? 5;
          sl.pp = Math.min(cap, (sl.pp ?? 0) + 20);
        }
        const slotIdx = state.active?.[s] ?? 0;
        const ppKey = `randomPpClear:${s}:${slotIdx}`;
        if (Array.isArray(state.uncertainties) && state.uncertainties.length) {
          state.uncertainties = state.uncertainties.filter(e => e && e.key !== ppKey);
        }
      }
    }

    // 3) Chronological skill actions
    const prevInBattlePhase = state.inBattlePhase;
    state.inBattlePhase = true;
    for (let ai = 0; ai < skills.length; ai++) {
      currentActionIdx = ai;
      const act = skills[ai];
      const sIdx = act.side;
      const foeIdx = 1 - sIdx;
      const self = fs[sIdx];
      const target = fs[foeIdx];
      if (!self || !target || !act.moveId) continue;
      const move = getMoveById(data, Number(act.moveId));
      if (!move) continue;
      // Record that this fighter used a skill this round (mirrors engine.mjs:3001; prevents
      // unused-skill hooks such as 4661 无为 / 4762 战阶末护盾回血 from firing falsely).
      self._usedSkillRound = state.round;
      self._lastUsedMoveId = move.ID;
      const cat = Number(move.Category ?? 0);
      const movedFirst = ai === 0;
      const dealt = Number(act.damage ?? 0);

      const moveTurnIndex = movedFirst ? 0 : 1;
      const foeTurnIndex = movedFirst ? 1 : 0;
      const foeMovedFirst = !movedFirst;
      const moveSlot = (self.moves || []).find(sl => Number(sl.id) === Number(move.ID)) ?? null;
      // Consume one-shot move-conversion states (e.g. 4911 aiou:duelConvertFifth, 4808 mxCharmed)
      // identically to engine.mjs:3325; server packet `act.moveId` is already the final converted move.
      queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, {
        fighter: self,
        foe: target,
        move,
        slot: moveSlot,
        data,
        canUseMoveSlot: () => true,
        getMoveById,
        log: noopLog,
      });
      const ppBefore = moveSlot?.pp;
      const wuweiActiveObs = queryRuleAny(RULE_CHANNELS.FORCES_ZERO_PP_EXEC, { fighter: self, slot: moveSlot, state });
      const wuweiForceExecObs = wuweiActiveObs && (moveSlot?.pp ?? 1) === 0;
      const bafangActive = queryRuleAny(RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION, { fighter: self, target, move, state });
      let effects = [];
      try {
        effects = parseEffects(move);
      } catch {
        effects = [];
      }

      // Shared deterministic pre-skill phases (same order as stepBattle):
      // opponent action-start DoT -> defender pre-cast triggers -> negation hooks -> attacker beforeSkill.
      tickStatusesOnOpponentActionStart(target, self, {
        damage: applyObservedTimingDamage,
        heal: applyObservedTimingHeal,
        random: OBSERVED_DET_RAND,
        log: noopLog,
      });
      if (self.hp <= 0 || target.hp <= 0) continue;
      try {
      runFoeSkillPreCastHooks({
        state, data, self, target, move, i: sIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst,
        makeCtx: makeObsCtx,
      });
      const { negated } = runFoeSkillNegationHooks({
        state, log: noopLog, self, target, move, slot: moveSlot, ppBefore, i: sIdx,
        foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst, actedFirst: movedFirst,
        makeCtx: makeObsCtx,
      });
      runAttackerBeforeSkillHooks({
        self, target, move, slot: moveSlot, i: sIdx, moveTurnIndex, actorMovedFirst: movedFirst,
        hasFirstPrio: movedFirst, ppBefore, makeCtx: makeObsCtx,
      });
      if (effects.some(effect => SKILL_EFFECTS.get(effect.id)?.hooks.includes('onUse'))) {
        procOnUse(effects, makeObsCtx(self, target, {
          turnIndex: moveTurnIndex, move, side: sIdx, movedFirst,
          hasFirstPriority: movedFirst, slot: moveSlot, ppBefore,
        }));
      }

      if (cat === 4 && (state.boss ?? 0) === 0 && self.hp > 0) {
        runRuleHooks(RULE_CHANNELS.ON_BEFORE_STATUS_SKILL, {
          state, self, target, move, applyDamage: false,
          ctx: makeObservedContext(state, self, target, { turnIndex: movedFirst ? 0 : 1, move, side: sIdx, movedFirst }, data),
        });
      }

      // Collapse uncertain beliefs if this observed action provides decisive evidence
      collapseUncertaintiesOnSkill(state, act, sIdx, foeIdx, cat, dealt);

      // Public PP consumption for the observed skill cast (self side still reconciles exact 2505 PP at turn end).
      if (moveSlot && !moveSlot.freePp && moveSlot.pp > 0) {
        moveSlot.pp = Math.max(0, moveSlot.pp - 1);
      }

      const finishObservedFailedAction = () => {
        // 4125 洪荒·列奥尼达：即使本次技能被无效/未命中，仍记录上次使用技能类别以供下回合先制+1
        if (self.monsterId === 4125 && self.soul?.id === 'effectIcon:2051' && move.Category != null) {
          self.traitState ??= {};
          self.traitState.leoLastMoveCat = Number(move.Category);
        }
        if (act.voided) {
          runSkillVoidedHooks({
            effects, self, target, move, slot: moveSlot, i: sIdx, moveTurnIndex,
            actorMovedFirst: movedFirst, hasFirstPrio: movedFirst, makeCtx: makeObsCtx,
          });
        }
        if (self._blockStatusInflict) self._blockStatusInflict = false;
        if (self._blockAttackDebuffs) self._blockAttackDebuffs = false;
        delete self._actionSkillGateIds;
        emitPhase?.('afterSkill', {
          skillIndex: ai,
          side: sIdx,
          moveId: Number(move.ID),
          moveName: move.Name || '',
          failed: true,
          voided: Boolean(act.voided),
          crit: Boolean(act.crit),
          damage: dealt,
        });
      };

      const preAuraNegated = negated && !bafangActive && !wuweiForceExecObs;
      if (preAuraNegated && act.failed) {
        finishObservedFailedAction();
        continue;
      }
      let atkBlockedByAura = false;
      if (!preAuraNegated) {
        if (!act.failed) {
          runActionSkillAuraPhase({
            self, target, move, i: sIdx, moveTurnIndex, actorMovedFirst: movedFirst,
            hasFirstPrio: movedFirst, makeCtx: makeObsCtx,
          });
        }
        // Consume post-aura charge-based block auras BEFORE skipping failed moves (matches stepBattle order).
        if (cat === 4) {
          if (!bafangActive && !wuweiForceExecObs && !queryRuleAny(RULE_CHANNELS.FORCE_SKILL_EXECUTION, { fighter: self, target, move, state })) {
            const statusBlockRand = (act.failed || act.voided) ? (() => 0) : OBSERVED_DET_RAND;
            statusMoveBlockedByAura(self, move, statusBlockRand, noopLog, target);
          }
        } else if (cat === 1 || cat === 2) {
          if (!bafangActive) {
            atkBlockedByAura = attackMoveBlockedByAura(self, move, noopLog, target);
          }
        }
        if (act.failed) {
          finishObservedFailedAction();
          continue;
        }
      }

      // Detect observed lethal hit survived (triggers two-life / endure / rebirth souls;
      // executed AFTER afterAttack to match Seer's "命中效果 -> 伤害结算 -> 死亡复活即时双消" timing)
      const targetHpBefore = target.hp;
      const effTargetHpBefore = targetHpBefore;
      const targetHpAfter = act.targetHpAfter != null ? Number(act.targetHpAfter) : null;
      const endFoeHp = evidenceEndSnaps?.[foeIdx]?.hp;
      const preSelfStages = self.stages ? { ...self.stages } : {};
      const preTargetStages = target.stages ? { ...target.stages } : {};
      const endSelfStages = evidenceEndSnaps?.[sIdx]?.stages || null;
      const selfHadStatUpBefore = Object.values(preSelfStages).some(v => Number(v) > 0);
      const selfClearedStatUpAfter = endSelfStages
        && Object.values(endSelfStages).every(v => Number(v ?? 0) <= 0);
      const skipOneHpProbe = Boolean(getSpiritPluginMeta(target.monsterId).skipOneHpLethalProbe);
      const selfCostOneHp = skipOneHpProbe && dealt < effTargetHpBefore && targetHpAfter === 1;
      const survivedRedLethal =
        dealt > 0 &&
        effTargetHpBefore > 0 &&
        ((targetHpAfter != null && targetHpAfter > 0 && (dealt >= effTargetHpBefore || (!selfCostOneHp && effTargetHpBefore > 1 && targetHpAfter === 1))) ||
          (targetHpAfter == null && dealt >= effTargetHpBefore && (endFoeHp ?? 0) > 0));
      let pinkLethalProbe = null;
      if (!survivedRedLethal) {
        const endFoeMaxHp = evidenceEndSnaps?.[foeIdx]?.maxHp;
        pinkLethalProbe = queryRuleFirst(RULE_CHANNELS.OBSERVED_LETHAL_PROBE, {
          state,
          target,
          attacker: self,
          move,
          dealt,
          targetHpBefore: effTargetHpBefore,
          targetHpAfter,
          endFoeHp,
          endFoeMaxHp,
          selfHadStatUpBefore,
          selfClearedStatUpAfter,
          evidenceEndSnap: evidenceEndSnaps?.[foeIdx] ?? null,
        });
      }
      const survivedPinkLethal = Boolean(
        pinkLethalProbe === true || (pinkLethalProbe && pinkLethalProbe.survived),
      );
      const preserveTargetHpAfter = Boolean(
        pinkLethalProbe && typeof pinkLethalProbe === 'object' && pinkLethalProbe.preserveTargetHpAfter,
      );
      const survivedLethal = survivedRedLethal || survivedPinkLethal;
      if (targetHpAfter != null) {
        target.hp = Math.max(0, Math.min(target.maxHp, targetHpAfter));
      } else if (dealt >= targetHpBefore && (endFoeHp ?? 1) <= 0) {
        target.hp = 0;
      }

      if (cat === 1 || cat === 2) {
        if (target.lastAttackTakenRound !== state.round) {
          target.previousAttackStat = target.lastAttackTakenRound === state.round - 1 ? target.lastAttackStat : null;
        }
        target.lastAttackStat = cat;
        target.lastAttackTakenRound = state.round;
      }

      // Track 混元天尊 (3788) 辛 HP depletion (observed damage is the 40% reaching Hunyuan -> Xin absorbed 60% = 1.5x)
      if ((cat === 1 || cat === 2) && dealt > 0 && target.monsterId === 3788 && target.traitState?.['xin:hp']?.n > 0) {
        const xinRec = target.traitState['xin:hp'];
        xinRec.n = Math.max(0, xinRec.n - Math.floor(dealt * 1.5));
        if (xinRec.n <= 0) {
          xinRec.deathRound = state.round;
          target.traitState['xin:pendingExpel'] = { k: 'mark', a: 1, p: 0, l: 0, b: state.round + 1, e: 0 };
        }
      }

      // Effect 2365 (王·龙予狂宴): 下 2 次使用攻击技能时将对手变为龙系（切换还原）
      if ((cat === 1 || cat === 2) && target.hp > 0) {
        const makeDragonFx = (self.effects || []).find(e => !e.delay && e.spec?.op === 'nextAttackMakeDragon' && e.spec.left > 0);
        if (makeDragonFx) {
          makeDragonFx.spec.left -= 1;
          if (makeDragonFx.spec.left <= 0) self.effects = self.effects.filter(e => e !== makeDragonFx);
          setFighterType(state, target, 15, { source: self, temp: true });
        }
      }

      // Consume hits-based incoming attack damage reduction / half-hit / convertAttackDamage auras when hit by an attack
      if ((cat === 1 || cat === 2) && Array.isArray(target.effects)) {
        const keep = [];
        for (const e of target.effects) {
          if (e && !e.delay && e.hits != null && e.hits > 0 && e.spec?.op === 'incoming' && (!e.spec.kind || e.spec.kind === 'attack')) {
            e.hits -= 1;
            if (e.hits > 0) keep.push(e);
          } else {
            keep.push(e);
          }
        }
        target.effects = keep;
        const obsDefenseSpecs = collectIncomingDefenseSpecs(target, 'attack', move);
        if (obsDefenseSpecs.length) consumeIncomingDefenseCharges(target, obsDefenseSpecs);
        consumeIncomingHalfHit(target, noopLog, null, false);
        // Consume hits-based convertAttackDamage (e.g. 1343 御·幻羽神涤 / 1314) when an attack lands
        if (!atkBlockedByAura) {
          consumeConvertAttackDamage(target);
        }
        // Consume hits-based 2006 吸盔 on observed zero-damage block
        if (dealt === 0 && !atkBlockedByAura) {
          const fx2006 = (target.effects || []).find(e => !e.delay && e.id === 2006 && e.spec?.op === 'attackImmune' && e.hits != null && e.hits > 0);
          if (fx2006) {
            fx2006.hits -= 1;
            if (fx2006.hits <= 0) target.effects = target.effects.filter(e => e !== fx2006);
          }
        }
      }
      // If real attack damage (>0) pierced through without ignoring attack immunity, Puni's 虚无 cannot still be armed.
      if ((cat === 1 || cat === 2) && dealt > 0 && target.traitState?.puniXuwu > 0) {
        const ignoreAtkImmObs = effects.some(e => e.id === 699)
          || (self.effects || []).some(e => !e.delay && e.spec?.op === 'ignoreAttackImmune');
        if (!ignoreAtkImmObs) {
          target.traitState.puniXuwu = 0;
        }
      }

      // Consume hit-effect suppression auras (2145 / 738 blockAttack / 4421 龙胆 / 4004 格劳瑞辉荣不泯)
      const disableHitFx = !wuweiForceExecObs && (self.effects || []).find(e =>
        !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'disableHitEffects'
        && (!e.spec.attacksOnly || cat === 1 || cat === 2),
      );
      let hitEffectsDisabled = false;
      if (disableHitFx) {
        hitEffectsDisabled = true;
        if (disableHitFx.hits != null) {
          disableHitFx.hits -= 1;
          if (disableHitFx.hits <= 0) self.effects = self.effects.filter(e => e !== disableHitFx);
        }
      } else if (!wuweiForceExecObs && self._nextMoveNoEffect > 0) {
        self._nextMoveNoEffect -= 1;
        hitEffectsDisabled = true;
      } else if (!wuweiForceExecObs && atkBlockedByAura && dealt === 0) {
        hitEffectsDisabled = true;
      } else if (!wuweiForceExecObs && (cat === 1 || cat === 2)
          && queryRuleAny(RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS, { defender: target, attacker: self, move, state, observed: true })) {
        hitEffectsDisabled = true;
      } else if (!wuweiForceExecObs && cat === 4
          && queryRuleAny(RULE_CHANNELS.DISABLES_FOE_STATUS_HIT_EFFECTS, { actor: self, defender: target, move, state, observed: true })) {
        hitEffectsDisabled = true;
      } else if (!wuweiForceExecObs && act.hitEffectsDisabled) {
        hitEffectsDisabled = true;
      }

      // 4500 武心婵 红色龙鳞：攻击造成 0 伤且持有红鳞 -> 标记回合末消失并消对手回合类
      if ((cat === 1 || cat === 2) && dealt === 0 && target.monsterId === 4500 && ((target.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
        target.traitState['wuxin:redPop'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
      }

      // Crit defense break (Seer official rule: physical crit clears target def > 0, special crit clears target spDef > 0,
      // even on blocked/0-damage crits as long as target is not crit-immune).
      if ((cat === 1 || cat === 2) && act.crit && target.hp > 0) {
        const obsCritImm = traitCritImmunity(target, self, state, OBSERVED_DET_RAND, turnInfoFor(state, target));
        if (!obsCritImm) applyCritDefenseBreak(target, cat, noopLog);
      }

      // Run simulator's exact `skillEffect` -> defender `afterHit` -> `afterAttack` -> lethal survive -> `afterSkill` hooks
      const uniqHp = arr => [...new Set(arr.filter(v => Number.isFinite(v) && v >= 0))];
      const isLastSkill = ai === skills.length - 1;
      const postSelfHp = act.attackerHpAfter != null
        ? Math.max(0, Math.min(self.maxHp, Number(act.attackerHpAfter)))
        : (evidenceEndSnaps?.[sIdx]?.hp != null ? Number(evidenceEndSnaps[sIdx].hp) : null);
      const postTargetHp = evidenceEndSnaps?.[foeIdx]?.hp != null ? Number(evidenceEndSnaps[foeIdx].hp) : null;
      const observedHpCandidates = {
        self: uniqHp([
          self.hp,
          preRoundHp[sIdx],
          roundDealtTo[sIdx] > 0 ? Math.max(0, preRoundHp[sIdx] - roundDealtTo[sIdx]) : null,
          // On Action 1 of a 2-skill turn, a lower end-of-turn HP came from Action 2, not Action 1;
          // only include higher postSelfHp (from Action 1's own heal/drain) until the final skill.
          (isLastSkill || (postSelfHp != null && postSelfHp > self.hp)) ? postSelfHp : null,
        ]),
        target: uniqHp([
          target.hp,
          targetHpBefore,
          preRoundHp[foeIdx],
          dealt > 0 ? Math.max(0, effTargetHpBefore - dealt) : null,
          (isLastSkill || (postTargetHp != null && postTargetHp < preRoundHp[foeIdx])) ? postTargetHp : null,
        ]),
      };
      const actx = makeObservedContext(state, self, target, {
        turnIndex: moveTurnIndex,
        move,
        slot: moveSlot,
        ppBefore,
        side: sIdx,
        dealt,
        strikeDamage: dealt,
        hit: true,
        crit: Boolean(act.crit),
        movedFirst,
        targetHpBefore,
        observedEndSnapshots: evidenceEndSnaps,
        observedAttackerStages: act.attackerStages ?? null,
        observedPreSelfStages: preSelfStages,
        observedPreTargetStages: preTargetStages,
        observedHpCandidates,
      }, data);
      runFoeTriggerPhase({
        target, self, move, cat, dealt, strikeDamage: dealt, hit: true, crit: act.crit,
        foeIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst, makeCtx: makeObsCtx, withData: true,
      });
      if (!hitEffectsDisabled && (cat === 1 || cat === 2)) {
        runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
          state, self, target, move, dealt, strike: null, log: noopLog, observed: true,
        });
      }
      if (self.hp > 0 && target.hp > 0) {
        runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, {
          state, self, target, move, effMove: move, cat,
          isAttack: cat === 1 || cat === 2,
          ctx: actx, log: noopLog, strike: null, observed: true,
        });
      }
      if (!hitEffectsDisabled && effects.length && effectsHaveHook(effects, 'skillEffect')) {
        applySkillHook('skillEffect', effects, actx);
      }
      // Generic zero-damage attack block resolution (e.g., 4766 武道 evolution / 4947 圣之道 via RuleCenter)
      if ((cat === 1 || cat === 2) && dealt === 0 && target.hp > 0) {
        const prevWd = target.traitState?.['wudao:state'];
        const endWd = evidenceEndSnaps?.[foeIdx]?.traitState?.['wudao:state'];
        const wudaoChangedOrUnknown = !prevWd || !endWd || prevWd.n !== endWd.n;
        if (wudaoChangedOrUnknown) {
          const blkCtx = makeObsCtx(target, self, {
            turnIndex: foeTurnIndex,
            move,
            side: foeIdx,
            dealt: 0,
            crit: Boolean(act.crit),
            movedFirst: foeMovedFirst,
          });
          const ignoreAttackImmune = effects.some(e => e.id === 699)
            || (self.effects || []).some(e => !e.delay && e.spec?.op === 'ignoreAttackImmune');
          const endSnapStatuses = evidenceEndSnaps?.[foeIdx]?.statuses;
          const allowCritGuard = !(
            target.traitState?.['gamma:critGuard']?.a === 1
            && Array.isArray(endSnapStatuses)
            && !endSnapStatuses.some(st => Number(st.id) === 26)
          );
          resolveObservedZeroDamageBlock(target, self, {
            state,
            move,
            channel: 'attack',
            crit: Boolean(act.crit),
            allowCritGuard,
            ignoreAttackImmune,
            log: noopLog,
            random: OBSERVED_DET_RAND,
            ctx: blkCtx,
          });
        }
      }
      // (hit triggers run after afterAttack to match Seer ordering for 1322 vs 1232/2459)
      if (cat === 4 && target.hp > 0) {
        procStatOnOpponentStatus(target, move, makeObsCtx(target, self, {
          turnIndex: foeTurnIndex,
          move,
          side: foeIdx,
          movedFirst: foeMovedFirst,
        }));
      }
      if ((cat === 1 || cat === 2) && target.traits?.length) {
        const received = makeObsCtx(target, self, {
          turnIndex: foeTurnIndex,
          move,
          side: foeIdx,
          dealt,
          strikeDamage: dealt,
          hit: true,
          crit: Boolean(act.crit),
          movedFirst: foeMovedFirst,
        });
        if (dealt > 0) emit('onDamaged', received, target.traits);
        if (target.hp > 0) {
          emit('afterHit', received, target.traits);
          if (dealt > 0) emit('afterDamage', received, target.traits);
        } else if (dealt > 0 && queryRuleAny(RULE_CHANNELS.ALLOW_KO_AFTER_HIT, { target, attacker: self, dealt, state })) {
          emit('afterHit', received, target.traits);
        }
      }
      const pureRebirthKo = Boolean(getSpiritPluginMeta(target.monsterId).onKoRebirthOnly);
      if (targetHpBefore > 0 && target.hp <= 0 && !survivedLethal && !(targetHpAfter === 0 && pureRebirthKo) && target.traits?.length) {
        emit('onKo', makeObservedContext(state, target, self, { side: foeIdx }, data), target.traits);
        if (targetHpAfter === 0) target.hp = 0;
      }
      if (!hitEffectsDisabled && effects.length) {
        applySkillHook('afterAttack', effects, actx);
      }

      runFoeHitReactionPhase({
        target, self, move, cat, dealt, strikeDamage: dealt, crit: act.crit,
        foeIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst, makeCtx: makeObsCtx,
      });
      runActionPostAuraPhase({ self, target, actx, attackResolved: true });
      if (survivedLethal && !lethalTriggered[foeIdx]) {
        lethalTriggered[foeIdx] = true;
        triggerObservedLethalSurvive(state, target, self, data, evidenceEndSnaps?.[foeIdx] ?? null);
        if (preserveTargetHpAfter && targetHpAfter != null && targetHpAfter > 1) {
          target.hp = Math.min(target.maxHp, targetHpAfter);
        }
      }
      runAttackerAfterSkillTraitsPhase({ self, target, move, state, actx, attackResolved: cat === 1 || cat === 2 });
      runActionEndHooksPhase({ self, actx, data, getMoveById });
      if ((cat === 1 || cat === 2) && dealt > 0 && target.hp > 0 && self.hp > 0 && target.traits?.length && !queryRuleAny(RULE_CHANNELS.DEFER_AFTER_FOE_ACTION, { defender: target, state })) {
        emit('afterFoeAction', makeObsCtx(target, self, {
          turnIndex: foeTurnIndex,
          move,
          side: foeIdx,
          dealt,
          strikeDamage: dealt,
          hit: true,
          crit: Boolean(act.crit),
          movedFirst: foeMovedFirst,
        }), target.traits);
      }
      if (act.attackerHpAfter != null) {
        const ahp = Math.max(0, Math.min(self.maxHp, Number(act.attackerHpAfter)));
        lastObservedHp[sIdx] = ahp;
        // Seer 2505 `attacker_hp` on the first action often reflects end-of-turn HP (after the
        // second actor's hit). Defer lowering `self.hp` if a later opponent skill targets `sIdx`
        // so `survivedRedLethal` compares `dealt` against true pre-hit HP rather than post-turn HP.
        const laterOppSkill = skills.slice(ai + 1).some(sk => sk.side !== sIdx && !sk.failed);
        if (ahp > 0 && (!laterOppSkill || ahp >= self.hp)) self.hp = ahp;
      }
      if (targetHpAfter != null) {
        lastObservedHp[foeIdx] = Math.max(0, Math.min(target.maxHp, targetHpAfter));
      }
      if (dealt > 0) roundDealtTo[foeIdx] += dealt;
      delete self._actionSkillGateIds;
      benchSnap = syncBenchGuard(state, benchSnap, noopLog);
      tagObservedEffects(fs);
      emitPhase?.('afterSkill', {
        skillIndex: ai,
        side: sIdx,
        moveId: Number(move.ID),
        moveName: move.Name || '',
        failed: false,
        voided: Boolean(act.voided),
        crit: Boolean(act.crit),
        damage: dealt,
      });
      // Execute mid-turn switches (expel / volt-switch / ejection) in chronological order after skill `ai`
      let ranPostSwitch = false;
      for (const sw of postSkillSwitches) {
        if (sw.afterSkillIndex !== ai) continue;
        ranPostSwitch = true;
        lastObservedHp[sw.side] = null;
        replayObservedSwitch(state, sw.side, sw.slot, {
          forced: Boolean(sw.forced),
          expelled: Boolean(sw.expelled),
          hp: sw.hp,
          maxHp: sw.maxHp,
          observedEndSnapshots: endSnaps,
        });
        preRoundHp[sw.side] = fs[sw.side]?.hp ?? 0;
        roundDealtTo[sw.side] = 0;
      }
      if (ranPostSwitch) emitPhase?.('afterPostSwitch', { skillIndex: ai });
      } finally {
        if (self._blockStatusInflict) self._blockStatusInflict = false;
        if (self._blockAttackDebuffs) self._blockAttackDebuffs = false;
      }
    }
    for (let s = 0; s < 2; s++) {
      if (lastObservedHp[s] === 0 && fs[s]) fs[s].hp = 0;
    }
    state.inBattlePhase = prevInBattlePhase;

    currentActionIdx = -1;
    // 4) Fallback lethal-survive check for non-skill (pink/DoT) endure/rebirth observed in endSnapshots
    for (let s = 0; s < 2; s++) {
      const f = fs[s];
      const snap = evidenceEndSnaps?.[s];
      if (!f || !snap || lethalTriggered[s]) continue;
      const endHp = snap.hp != null ? Number(snap.hp) : f.hp;
      const shentuRebirthed = f.monsterId === 3311 && f.type !== 223 && snap.traitState?.['counter:shentu']?.p === 1;
      const shenhunConsumed =
        f.monsterId === 13311 &&
        f.type !== 223 &&
        preShenhunLen[s] != null &&
        Array.isArray(snap.authSideState?.shenhun?.items) &&
        snap.authSideState.shenhun.items.length < preShenhunLen[s];
      const typeShiftedToDivine =
        (f.monsterId === 3311 && Number(snap.type) === 223 && !f.traitState?.['once:lingshenRebirth']) ||
        shentuRebirthed ||
        shenhunConsumed;
      const maxHpDroppedKongyuan = f.monsterId === 4586 && f.maxHp > 0 && snap.maxHp > 0 && (f.maxHp - Number(snap.maxHp) >= 190) && !f.traitState?.kongyuanBlasphemy;
      const survivedAtOne = !getSpiritPluginMeta(f.monsterId).skipOneHpLethalProbe && preTurnHp[s] > 1 && endHp === 1 && skills.some(a => a.side !== s && a.damage > 0);
      const halfHp = Math.floor(f.maxHp / 2);
      const zhanRevived = f.monsterId === 3586 && !f.traitState?.gtBlessUsed && preTurnHp[s] > 0 && preTurnHp[s] < halfHp && endHp === halfHp
        && !skills.some(a => a.side === s && Number(a.moveId ?? a.skillId) === 26057);
      if (typeShiftedToDivine || maxHpDroppedKongyuan || survivedAtOne || zhanRevived) {
        lethalTriggered[s] = true;
        triggerObservedLethalSurvive(state, f, fs[1 - s], data, snap);
      }
    }

    // 5) Battle phase end & turnEnd (shared turn-end phases)
    for (let s = 0; s < 2; s++) {
      const f = fs[s];
      if (!f || !f.traits?.length) continue;
      if (f.hp > 0 || queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: f, state, firstActorKilled: false })) {
        emit('battlePhaseEnd', makeObsCtx(f, fs[1 - s], { side: s }), f.traits);
      }
    }
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'battlePhaseEnd', state, fs, endOrder: fs, log: noopLog });
    for (let s = 0; s < 2; s++) {
      const f = fs[s];
      if (!f || f.hp <= 0) continue;
      if (f.monsterId === 4500 && ((f.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
        const snap = observedTurn.endSnapshots?.[s];
        if (snap?.hasAuthSigns && !((snap.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
          f.traitState['wuxin:redPop'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
        }
      }
      runTurnEndEffectsPhase({
        fighter: f,
        foe: fs[1 - s],
        side: s,
        state,
        data,
        makeCtx: makeObsCtx,
        getMoveById,
      });
    }
    benchSnap = syncBenchGuard(state, benchSnap, noopLog);
    runRuleHooks(RULE_CHANNELS.ON_POST_TURN_END, { state, makeCtx: makeObsCtx });
    emitPhase?.('afterTurnEnd');

    // 6) Sync authoritative end-of-turn HP/stages/shield/barrier/statuses BEFORE round-end tick
    for (let s = 0; s < 2; s++) {
      syncObservedSnapshotToFighter(fs[s], observedTurn.endSnapshots?.[s], { syncEffects: false });
    }

    // 7) Simulator's exact round-end trait/event/sideState/effect & guard timers tick (shared phases)
    runRoundEndEventDrainPhase({ state, order: fs, log: noopLog, data });
    emitTeamTurnEndEvents({ state, firstOrder, fs, log: noopLog, data });
    for (let s = 0; s < 2; s++) {
      const ss = state.sideState?.[s];
      if (ss?.foeNoDmgStatusTurns > 0 && ss.foeNoDmgStatusTurns <= foeNoDmgPreRound[s]) ss.foeNoDmgStatusTurns -= 1;
    }
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, fs, firstOrder, endOrder: fs, bag: roundLifecycleBag, log: noopLog });
    runRoundTickTraitHooksPhase({ hook: 'roundEndBeforeTick', order: fs, fs, state, makeCtx: makeObsCtx });
    // Guard status duration conversion ticks against live snapshot turn-count offsets and item cures:
    // when evidence snapshots are available, only let an `onEnd` conversion (ice->frostbite, infect->poison,
    // ash->burn) fire if the converted status actually appears in the authoritative end-of-turn snapshot.
    const ON_END_CONVERT_TARGET = { infect: 1, ice: 2, ash: 3 };
    if (evidenceEndSnaps) {
      for (let s = 0; s < 2; s++) {
        const f = fs[s];
        const snapSt = evidenceEndSnaps[s]?.statuses;
        if (!f || !Array.isArray(f.statuses) || !Array.isArray(snapSt)) continue;
        const endIds = new Set(snapSt.map(st => Number(st.id)));
        for (const st of f.statuses) {
          const onEnd = STATUS_DEFS[st.id]?.onEnd;
          const convId = onEnd ? ON_END_CONVERT_TARGET[onEnd] : null;
          if (convId != null && st.turns != null && st.turns <= 1) {
            if (!endIds.has(convId)) st._skipTickRound = state.round;
          }
        }
      }
    }
    tickStatusDurations(fs, {
      damage: applyObservedTimingDamage,
      heal: applyObservedTimingHeal,
      applyPink: (_who, amt) => Math.max(0, Math.floor(amt)),
      round: state.round,
      random: OBSERVED_DET_RAND,
      log: noopLog,
      canStage: (f, delta) => canStageForFighter(state, f, delta, { random: OBSERVED_DET_RAND }),
      blocksStatus: (f, id) => {
        const fIdx = fs.indexOf(f);
        if (fIdx < 0) return false;
        const oppIdx = 1 - fIdx;
        if (!isOffFieldTargetBlocked(state) && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: oppIdx, channel: 'status' })) return false;
        return traitBlocks(f, fs[oppIdx], state, 'status', id, OBSERVED_DET_RAND, turnInfoFor(state, f));
      },
    });
    tickRoundEffects(fs, noopLog);
    tickGuardTimers(fs, noopLog);
    runRoundTickTraitHooksPhase({ hook: 'roundEndAfterTick', order: fs, fs, state, makeCtx: makeObsCtx });
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postTick', state, fs, endOrder: fs, log: noopLog });
    tickUncertainties(state);
    syncShenhunStatusFlags(state);
    // Mirror stepBattle round-end decay for 1-turn traitState guards BEFORE unbeatenEnd sets new ones.
    for (let s = 0; s < 2; s++) {
      const f = fs[s];
      if (!f || f.hp <= 0) continue;
      const ts = f.traitState;
      if (!ts) continue;
      const dg = ts['star:dialGuard'];
      if (dg?.a === 1 && dg.l > 0) {
        dg.l -= 1;
        if (dg.l <= 0) dg.a = 0;
      }
      const bp = ts['uranus:bloodPact'];
      if (bp?.n > 0) {
        bp.b = 0;
        bp.n -= 1;
        if (bp.n <= 0) delete ts['uranus:bloodPact'];
      }
      const bsh = ts['uranus:bloodShield'];
      if (bsh?.n > 0 && (f.turnsOnField ?? 1) >= 1) delete ts['uranus:bloodShield'];
      const watch = ts['longyan:cureWatch'];
      if (watch?.n === 1 && !f.statuses?.some(st => st.id === watch.a)) {
        delete ts['longyan:cureWatch'];
      }
    }
    resolvePendingNotKoStatDrops(state, fs, fs, makeObsCtx, noopLog);
    runRoundTickTraitHooksPhase({ hook: 'unbeatenEnd', order: fs, fs, state, makeCtx: makeObsCtx });
    for (let s = 0; s < 2; s++) {
      if (fs[s]?.hp > 0 && (fs[s].effects || []).some((e) => e.kind === 'pending' && e.spec?.op === 'unbeatenSkillEffect')) {
        resolvePendingUnbeatenSkillEffects(fs[s], fs[1 - s], makeObsCtx(fs[s], fs[1 - s], { side: s }));
      }
    }
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postPending', state, fs, round: state.round, log: noopLog });
    clearPendingEffects(fs);
    emitPhase?.('afterRoundTick');
    // Keep authoritative end-of-turn stages/HP if snapshots were supplied (live hydration mode).
    if (endSnaps) {
      for (let s = 0; s < 2; s++) {
        syncObservedSnapshotToFighter(fs[s], endSnaps[s], { syncEffects: false });
      }
    }

    // 8) Merge authoritative server effects (e.g. id:48 status immunity, sign counters) AFTER tick
    for (let s = 0; s < 2; s++) {
      const snap = observedTurn.endSnapshots?.[s];
      syncObservedSnapshotToFighter(fs[s], snap, { syncEffects: true });
      if (snap?.authSideState && snap.hp > 0 && Array.isArray(state.sideState)) {
        state.sideState[s] ??= {};
        const authXin = snap.authSideState.xinMarkTurns;
        if (authXin != null && (authXin > 0 || state.sideState[s].xinMarkGrantRound !== state.round)) {
          state.sideState[s].xinMarkTurns = authXin;
          if (authXin <= 0) delete state.sideState[s].xinMarkGrantRound;
        }
        if (snap.authSideState.shenhun) {
          state.sideState[s].shenhun = structuredClone(snap.authSideState.shenhun);
        }
        if (Object.prototype.hasOwnProperty.call(snap.authSideState, 'treeSea')) {
          state.treeSea ??= [null, null];
          const authTs = snap.authSideState.treeSea;
          const maluo = state.teams?.[s]?.find(m => m && m.monsterId === 3739) || null;
          if (authTs?.active) {
            const tMax = Math.max(0, Number(authTs.tempMaxHp || 0));
            state.treeSea[s] = { active: true, tempMaxHp: tMax, ownerId: authTs.ownerId ?? 3739, ...(maluo ? { owner: maluo } : {}) };
            if (maluo && tMax > 0) {
              maluo.tempMaxHp = tMax;
              maluo.traitState ??= {};
              maluo.traitState.maluo2190TempMaxHp = tMax;
            }
          } else {
            state.treeSea[s] = null;
            if (maluo) {
              maluo.tempMaxHp = 0;
              if (maluo.traitState) delete maluo.traitState.maluo2190TempMaxHp;
              if (maluo.hp > maluo.maxHp) maluo.hp = maluo.maxHp;
            }
          }
        }
      }
      if (Array.isArray(snap?.teamTraitPatches) && Array.isArray(state.teams?.[s])) {
        for (const patch of snap.teamTraitPatches) {
          const mate = state.teams[s].find(m => m && m.monsterId === patch.monsterId);
          if (!mate) continue;
          mate.traitState ??= {};
          for (const [tk, tv] of Object.entries(patch.traitState || {})) {
            mate.traitState[tk] = structuredClone(tv);
          }
        }
      }
    }
    if (Array.isArray(observedTurn.lockedBenchSlots)) {
      for (let s = 0; s < 2; s++) {
        if (Array.isArray(observedTurn.lockedBenchSlots[s])) {
          state.qilingBanished ??= [[], []];
          state.qilingBanished[s] = [...observedTurn.lockedBenchSlots[s]];
        }
      }
    }
    tagObservedEffects(fs);
    turnPlans.delete(state);
    return state;
    } finally {
      state.inBattlePhase = false;
      setStatusAttemptObserver(null);
    }
  }

  return {
    OBSERVED_DET_RAND,
    makeObservedContext,
    markObservedInitialEffects,
    replayObservedSwitch,
    replayObservedTurn,
  };
}
