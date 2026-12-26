/**
 * Public Spirit Authoring Kernel API (`simulator/kernel/index.mjs`).
 *
 * New spirit batches (Batch 15+) can import all extensible engine registries from this single entry:
 *   - Scoped State Lifecycle: `registerStayStateKeys`, `registerTurnStateKeys`, `registerSkillStateKeys`, `registerOnLeaveHandler`
 *   - Cross-Spirit Rules: `RULE_CHANNELS`, `registerRule`, `queryRuleAny`, `applyRuleMultipliers`
 *   - Pure-Enqueue Events: `BATTLE_EVENTS`, `registerEventWatcher`, `emitBattleEvent`, `drainBattleEvents`
 *   - Read-Only Damage Results: `createDamageResult`, `wasDamagePreventedOrResisted`, `wasDamageFullyAbsorbed`
 */
export {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  hasRuleListeners,
  hasBattleRule,
  queryRuleFirst,
  chainRuleNumber,
  queryRuleAny,
  queryRuleMax,
  queryRuleSum,
  queryRuleFactors,
  runRuleHooks,
  applyRuleMultipliers,
  applyRuleDamageCaps,
  inheritBattleRuleTable,
  invalidateBattleRuleTable,
  listRules,
} from './rule-center.mjs';

export {
  BATTLE_EVENTS,
  registerEventWatcher,
  unregisterEventWatcher,
  watchBattleEvent,
  hasEventWatchers,
  emitBattleEvent,
  drainBattleEvents,
  listEventWatchers,
} from './event-center.mjs';

export {
  registerSoulCompiler,
  unregisterSoulCompiler,
  listSoulCompilers,
} from '../souls/compiler-registry.mjs';

export {
  SPEC_OP_PHASES,
  registerSpecOp,
  registerSpecOps,
  unregisterSpecOp,
  hasSpecOp,
  runRegisteredSpecOp,
  runRegisteredSpecOpsForPhase,
  listSpecOps,
} from './spec-op-registry.mjs';

export {
  defineSpirit,
  registerSpiritPlugin,
  unregisterSpiritPlugin,
  getSpiritPlugin,
  getSpiritPluginMeta,
  observeSpiritPlugin,
  previewSpiritMoveDamage,
  listSpiritPlugins,
} from './spirit-plugin.mjs';

export {
  registerSkillEffect,
  unregisterSkillEffect,
} from '../effects/registry.mjs';

export {
  createDamageResult,
  wasDamagePreventedOrResisted,
  wasDamageFullyAbsorbed,
} from '../damage-result.mjs';

export {
  STAY_STATE_KEYS,
  STAY_STATE_PREFIXES,
  TURN_STATE_KEYS,
  SKILL_STATE_KEYS,
  registerStayStateKeys,
  registerStayStatePrefixes,
  registerTurnStateKeys,
  registerSkillStateKeys,
  registerOnLeaveHandler,
  unregisterOnLeaveHandler,
  listOnLeaveHandlers,
  clearRegisteredSkillState,
  clearRegisteredTurnState,
  runRegisteredOnLeave,
  ensureTraitState,
  fighterSide,
  ensureSideStateObj,
  isPvpBattle,
  currentRound,
  emitBattleLog,
  hasTraitOp,
  restoreAllMovePp,
  adjustAllMovePp,
  effectiveMaxHpOf,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  calcTypeEffectiveness,
} from '../traits/spirit-helpers.mjs';

export {
  applyTypedSoulDamage,
  drainFrom,
} from '../effects/ops.mjs';

export {
  WORLDLINE_MAX_WORLDS,
  registerUncertaintyKind,
  unregisterUncertaintyKind,
  getUncertaintyHandler,
  listUncertaintyKinds,
  normalizeUncertaintyFact,
  uncertaintyOutcomeEntries,
  splitUncertaintyWorlds,
  applyWorldlineAssignment,
  materializeUncertainty,
  rollUncertaintyBranch,
  normalizeWorldWeights,
  weightedAverageWorlds,
} from './worldline.mjs';

export {
  pickDistinct,
  observedStageSnapshot,
  pickObservedStageKeys,
  reconcileObservedStageRoll,
  reconcileObservedBinaryCondition,
  reconcileObservedHpCondition,
} from './observed-reconcile.mjs';

export {
  STAGE_MIN,
  STAGE_MAX,
  STAT_KEYS,
  STAT_NAMES,
  GAME_STAT_KEYS,
  GAME_STAT_NAMES,
  gameStatKey,
  gameStatName,
  resolveStageKey,
  clampStage,
  createEmptyStages,
  ensureStages,
  hasLockStatDownOn,
  hasLockStatUpOn,
  hasStatUp,
  hasStatDown,
  getPositiveStages,
  getNegativeStages,
  isStageBlocked,
  addStage,
  setStage,
  resetStages,
  copyStages,
  swapLowerStages,
  clampStageTo,
  doubleStages,
  applyStageDeltas,
  applyStageDeltaAll,
  applyRandomStageDeltas,
  clearStagesDetailed,
  clearStageSign,
  reverseStatDowns,
  reverseStatUps,
  stealStatUps,
  reflectStatDowns,
  mirrorEffectiveStage,
} from './stage-pipeline.mjs';

export {
  isTypeChangeBlocked,
  setFighterType,
  revertFighterType,
  syncObservedType,
  tickShentuTypeDecay,
} from './type-pipeline.mjs';

export {
  FORCED_FIRST_BONUS,
  computeActionPriority,
  resolveRoundPrioritiesPipeline,
} from './priority-pipeline.mjs';
