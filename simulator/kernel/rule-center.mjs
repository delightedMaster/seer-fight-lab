/**
 * Unified RuleCenter Kernel (`simulator/kernel/rule-center.mjs`).
 *
 * Centralizes shared cross-spirit rule queries so `engine.mjs` and `traits/index.mjs`
 * do NOT accumulate N×M hardcoded spirit imports as new batches (Batch 15+) are added.
 *
 * Design principle:
 *   "Will multiple unrelated engine primitives query this invariant?
 *    YES -> Register it as a RuleCenter channel; engine queries only the channel.
 *    NO  -> Keep it local data/program inside the spirit's own module."
 */

export const RULE_CHANNELS = Object.freeze({
  /** Status/statDown immunity checked BEFORE `fighter.traits` empty check (global field & inherited teammate blessings). */
  BLOCKS_STATUS_GLOBAL: 'blocksStatusGlobal',
  BLOCKS_STAT_DOWN_GLOBAL: 'blocksStatDownGlobal',
  /** Status/statDown immunity checked on fighters with active traits. */
  BLOCKS_STATUS: 'blocksStatus',
  BLOCKS_STAT_DOWN: 'blocksStatDown',
  /** Voluntary switch lock rules (queried by `isSwitchBlocked`). */
  BLOCKS_SWITCH: 'blocksSwitch',
  /** Total heal block rules (queried by `restoreWithTraits`). */
  BLOCKS_HEAL: 'blocksHeal',
  /** Multiplicative heal scaling factors (`Math.floor(amount * factor)`). */
  HEAL_MULTIPLIER: 'healMultiplier',
  /** Multiplicative incoming pink (fixed/percent) damage scaling factors. */
  PINK_INCOMING_SCALE: 'pinkIncomingScale',
  /** Multiplicative outgoing pink (fixed/percent) damage scaling factors. */
  PINK_OUTGOING_SCALE: 'pinkOutgoingScale',
  /** Caps opponent attack skill priority to <= 0. */
  CAP_FOE_ATK_PRIORITY_ZERO: 'capFoeAtkPriorityZero',
  /** Caps opponent skill priority to <= holder's priority. */
  CAP_FOE_PRIORITY_TO_SELF: 'capFoePriorityToSelf',
  /** Zeroes opponent priority (e.g. SE #2142, #2504, #2603, Leiyi Awakened, Keerde Jisha). */
  IGNORE_FOE_PRIORITY: 'ignoreFoePriority',
  /** Pre-commit minimum HP floor (locks HP >= floor uniformly across red & pink/true/direct damage). */
  HP_FLOOR: 'hpFloor',
  /** Ordered zero-HP lethal-survive / revive interceptors invoked right after HP hits 0. */
  LETHAL_SURVIVE: 'lethalSurvive',
  /** Returns true when non-red (pink/true/direct) lethal damage should also run `surviveLethal` soul hook. */
  NON_RED_SOUL_SURVIVE: 'nonRedSoulSurvive',
  /** Returns true when attacker's hit should be treated as lethal for `surviveLethal` / endure probes (e.g. 13311 SP). */
  TREAT_DAMAGE_AS_LETHAL: 'treatDamageAsLethal',
  /** Unified instant-kill / `forceHpToZero` immunity & conversion interceptors. */
  IMMUNE_INSTANT_KILL: 'immuneInstantKill',
  /** Treats fixed & percent damage resistance as 100% (e.g. 3291 Xinghuang, 3788 Hunyuan Xin-dead/Xin-mark). */
  FULL_PINK_RESIST: 'fullPinkResist',
  /** Direct immunity to fixed/percent (pink) damage (e.g. 3788 Xin-mark, 4554 Xieyan forms). */
  IMMUNE_PINK: 'immunePink',
  /** Unconditional guaranteed critical hit (queried on both normal hits and negated/armor crit defense-break). */
  FORCE_CRIT: 'forceCrit',
  /** Unconditional guaranteed hit (`sure = true` in engine hit check). */
  FORCE_MUST_HIT: 'forceMustHit',
  /** Actor overrides status/attack block auras and forces hit effects to execute (e.g. 4946 Leiyi Awakened). */
  FORCE_SKILL_EXECUTION: 'forceSkillExecution',
  /** Minimum type-effectiveness multiplier floor for an attacker's strike (e.g. 3577 Guangtang >= 2). */
  MIN_TYPE_MULTIPLIER: 'minTypeMultiplier',
  /** Defender blocks attacker's status (Category === 4) skill in pre-cast negation phase (e.g. 3577 Guangtang). */
  BLOCKS_FOE_STATUS_SKILL: 'blocksFoeStatusSkill',
  /** Synchronous attacker pre-skill-hit hook running after `beforeAttack` and before damage/skillEffect (e.g. 3507 Cangyueying). */
  PRE_SKILL_HIT: 'preSkillHit',
  /** Synchronous observer for probabilistic status-infliction attempts (`source`: 'finalize' | 'context'). */
  ON_STATUS_CHANCE: 'onStatusChance',
  /** Synchronous post-turn-end resolver running after `TURN_END` & bench-guard sync (e.g. 4946 Chenlv, 4947 Buwu). */
  ON_POST_TURN_END: 'onPostTurnEnd',
  /** Extra multiplicative attack-damage factors compounded in `AMP_EXTRA` before flooring (e.g. 4717 2254, 3711 Qionghua, 4808 817). */
  AMP_EXTRA_MULTIPLIER: 'ampExtraMultiplier',
  /** Passive attack-damage immunity in Phase 9 `BLOCK` (bypassable by `ignoreAttackImmune`, e.g. 4717 Younasi). */
  IMMUNE_ATTACK_DAMAGE: 'immuneAttackDamage',
  /** Stateful/conditional Phase 9 `BLOCK` attack-damage interceptors (not bypassed by `ignoreAttackImmune`, e.g. 4766 Wudao, 4947 Shengzhidao). */
  INTERCEPT_ATTACK_BLOCK: 'interceptAttackBlock',
  /** Synchronous reaction hooks fired when a fighter's positive stat stages are cleared or stolen. */
  ON_STAT_UP_CLEARED: 'onStatUpCleared',
  /** Guards preventing positive stat stages from being cleared (e.g. 4840 Xingli, 4554 Xieyan). */
  BLOCKS_CLEAR_STAT_UP: 'blocksClearStatUp',
  /** Skill-damage cap interceptors in Phase 8 CAP (covers both attack damage and attribute damage). */
  SKILL_DAMAGE_CAP: 'skillDamageCap',
  /** Synchronous defender reaction hooks fired after opponent completes a skill (attack or status, even if defender is controlled). */
  ON_FOE_SKILL_COMPLETE: 'onFoeSkillComplete',
  /** Synchronous attacker use-level hooks fired when a chosen skill is voided/negated, misses, or is blind-cancelled. */
  ON_SKILL_FAILED: 'onSkillFailed',
  /** Guard queried by `TypePipeline` before mutating a fighter's elemental type (e.g. 4995 Xuanwu). */
  BLOCK_TYPE_CHANGE: 'blockTypeChange',
  /** Returns forced-first tier (0..N, max taken) for a fighter's move (e.g. 5000 Puni Eternal tier=3). */
  FORCED_FIRST_TIER: 'forcedFirstTier',
  /** Additive priority delta summed across registered rules (e.g. Gelaonsi status -, Uranus bloodPact +2, 4800 Wuzhu -2). */
  PRIORITY_DELTA: 'priorityDelta',
  /** Returns true when actor's positive priority / forced-first must be zeroed (e.g. SE #2479 low-HP priority block). */
  PRIORITY_BLOCK: 'priorityBlock',
  /** Returns true when off-field (benched) effects targeting on-field fighters are blocked (e.g. 4000 Weiershi). */
  OFF_FIELD_BLOCKED: 'offFieldBlocked',
  /** Populates read-only stat-stage view overrides (`ignoreFoeUp`, `invertFoeUp`, `invertSelfDown`, `ignoreSelfDown`) shared by actingSpeed & damage formulas. */
  STAGE_VIEW: 'stageView',
  /** Real-time incoming status rewrite hooks (e.g. 3407 weak->雷解, foe attached->烧伤). */
  STATUS_REWRITE: 'statusRewrite',
  /** Bench-active immunity bypass for status/statDown/fixed/percent channels. */
  BENCH_BYPASS_IMMUNITY: 'benchBypassImmunity',
  /** Off-field-to-on-field effect interceptor (may apply side-state marks and cancel the effect). */
  OFF_FIELD_INTERCEPT: 'offFieldIntercept',
  /** Synchronous reaction fired when incoming damage (attack/fixed/percent) is prevented by immunity. */
  ON_DAMAGE_IMMUNED: 'onDamageImmuned',
  /** Synchronous reaction fired when an attack's damage is reduced/immuned to 0 by defender mitigation. */
  ON_ATTACK_ZEROED_BY_DEFENSE: 'onAttackZeroedByDefense',
  /** Allows choosing/using a move slot regardless of remaining PP. */
  FREE_PP_SLOT: 'freePpSlot',
  /** Minimum PP floor retained when a target's skill PP is cleared (`queryRuleMax`). */
  ON_CLEAR_PP_KEEP: 'onClearPpKeep',
  /** Blocks probabilistic status infliction attempts based on chance threshold (may also record side marks). */
  BLOCKS_STATUS_CHANCE: 'blocksStatusChance',
  /** Pierces defender percentage damage reduction (`queryRuleMax` returning pierce percentage, e.g. 50). */
  PIERCE_DAMAGE_REDUCTION: 'pierceDamageReduction',
  /** Synchronous reaction fired when a fighter takes >0 true damage. */
  ON_TRUE_DAMAGE_TAKEN: 'onTrueDamageTaken',
  /** Synchronous reaction fired when a fighter takes >0 attribute skill damage (`channel: 'attribute'`). */
  ON_ATTRIBUTE_DAMAGE_TAKEN: 'onAttributeDamageTaken',
  /** Overrides effective defense stat inside `defenseStat` (e.g. 4510 Weiyue real-time min(stagedAtk, stagedSpAtk)). */
  DEFENSE_STAT_OVERRIDE: 'defenseStatOverride',
  /** Blocks opponent non-damage/non-heal direct HP rewrites (e.g. 4942 bench Frost Armor). */
  BLOCKS_DIRECT_HP_REWRITE: 'blocksDirectHpRewrite',
  /** Synchronous reaction fired when a tracked defender skill-damage reduction mitigates >0 damage. */
  ON_SKILL_DAMAGE_REDUCED: 'onSkillDamageReduced',
  /** Blocks attack-skill side-effect status infliction and stat drops on the defender. */
  BLOCKS_ATTACK_SIDE_DEBUFF: 'blocksAttackSideDebuff',
  /** Additive accuracy stage delta summed during hit-chance evaluation (`queryRuleSum`). */
  ACCURACY_STAGE_DELTA: 'accuracyStageDelta',
  /** Synchronous reaction fired when an opponent enters the field (initial entry or switch-in). */
  ON_FOE_ENTRY_REACTION: 'onFoeEntryReaction',
  /** Synchronous observer fired when a status infliction is attempted on a fighter. */
  ON_STATUS_ATTEMPT_RECORD: 'onStatusAttemptRecord',
  /** Synchronous handoff hook fired when a fighter enters the field BEFORE sideState entry handoffs (e.g. 3407 inherited marks / SE#2481). */
  ON_FIGHTER_ENTER_PRE: 'onFighterEnterPre',
  /** Synchronous handoff hook fired when a fighter enters the field via switch/handoff. */
  ON_FIGHTER_ENTER: 'onFighterEnter',
  /** Synchronous round-lifecycle hook (`phase`: 'sync' | 'preRound' | 'postRound' | 'postPending' | 'transferredTurnStart' | 'transferredTurnEnd'). */
  ON_ROUND_LIFECYCLE: 'onRoundLifecycle',
  /** Synchronous post-action-phase hook fired after all round actions resolve (e.g. 4644 extra action). */
  ON_ACTION_PHASE_END: 'onActionPhaseEnd',
  /** Global field silence / heal-block aura (e.g. 4444 四杀鬼囹): blocks hit effects and skill healing. */
  GLOBAL_EFFECT_SILENCE: 'globalEffectSilence',
  /** Returns true when an attacker ignores defender damage caps (e.g. 4444 鬼祰·魉). */
  PIERCE_DAMAGE_CAP: 'pierceDamageCap',
  /** Additive flat damage reduction applied to an attacker's outgoing damage (`queryRuleSum`). */
  OUTGOING_FLAT_REDUCE: 'outgoingFlatReduce',
  /** Minimum cap on an attacker's outgoing damage (`queryRuleFirst`). */
  OUTGOING_DAMAGE_CAP: 'outgoingDamageCap',
  /** Additive flat panel stat bonus (`stat`: atk/def/spAtk/spDef/spd/maxHp; `queryRuleSum`). */
  FLAT_STAT_BONUS: 'flatStatBonus',
  /** Pre-pipeline attack-damage interceptor running after base damage roll and before crit/pipeline. */
  PRE_DAMAGE_INTERCEPT: 'preDamageIntercept',
  /** Synchronous post-action reaction fired after `afterFoeAction` for both attacker and defender effects. */
  ON_AFTER_FOE_ACTION: 'onAfterFoeAction',
  /** Returns true when a defender's `afterHit` soul hook must still execute even after HP hits 0. */
  ALLOW_KO_AFTER_HIT: 'allowKoAfterHit',
  /** Pre-hit status-skill negation check running right before attack-block aura checks. */
  BLOCKS_STATUS_SKILL_PRE_HIT: 'blocksStatusSkillPreHit',
  /** Type-effectiveness multiplier override (e.g. optimal parent/prev-foe type effectiveness). */
  EFFECTIVE_TYPE_MULTIPLIER: 'effectiveTypeMultiplier',
  /** Multiplicative incoming attack-damage factors compounded during REDUCE_PCT. */
  INCOMING_ATTACK_EXTRA_MUL: 'incomingAttackExtraMul',
  /** Protects a side's benched fighters from HP and PP reductions. */
  BENCH_PROTECT_TEAM: 'benchProtectTeam',
  /** Synchronous reaction fired after a fighter commits >0 HP healing. */
  ON_HEAL_COMMITTED: 'onHealCommitted',
  /** Additive count of bench-shared shield-damage mitigation layers (`queryRuleSum`). */
  BENCH_SHIELD_SHARE_LAYERS: 'benchShieldShareLayers',
  /** Synchronous pre-action flush hook running before round actions resolve. */
  ON_PRE_ACTION_FLUSH: 'onPreActionFlush',
  /** Synchronous post-non-lethal-damage execute check hook. */
  ON_DAMAGE_EXECUTE_CHECK: 'onDamageExecuteCheck',
  /** Synchronous pre-soul entry hook running before each entering fighter's `onEntry` soul emit. */
  ON_ENTRY_PRE_SOUL: 'onEntryPreSoul',
  /** Synchronous post-soul entry hook running after all entering sides finish `onEntry` soul emits. */
  ON_ENTRY_POST_SOUL: 'onEntryPostSoul',
  /** Synchronous hook fired when a fighter is KO'd (team-level energy/cleanup reactions). */
  ON_KO_TEAM_EFFECT: 'onKoTeamEffect',
  /** Synchronous hook fired when a fighter leaves the field (`reason`: 'voluntarySwitch' | 'expel' | 'ko'). */
  ON_FIGHTER_LEAVE_FIELD: 'onFighterLeaveField',
  /** Synchronous hook fired before a Category-4 status skill executes. */
  ON_BEFORE_STATUS_SKILL: 'onBeforeStatusSkill',
  /** Synchronous hook fired when a benched fighter targets an active fighter. */
  ON_BENCH_TARGET_REACTION: 'onBenchTargetReaction',
  /** Returns true when a fighter's defeat/KO-triggered effects are sealed. */
  BLOCKS_KO_EFFECTS: 'blocksKoEffects',
  /** Returns true when a fighter cannot gain or benefit from shields. */
  BLOCKS_SHIELD_GAIN: 'blocksShieldGain',
  /** Returns true when a fighter's attack/status block & immunity guards are disabled. */
  BLOCKS_IMMUNE_GAIN: 'blocksImmuneGain',
  /** Returns true when an attacker ignores opponent shields on outgoing attacks. */
  IGNORE_SHIELD_OUTGOING: 'ignoreShieldOutgoing',
  /** Caps incoming pink (fixed/percent) damage based on defender shield/state (`queryRuleFirst`). */
  PINK_SHIELD_CAP: 'pinkShieldCap',
  /** Returns true when voluntary switches are treated as forced expels. */
  FORCE_VOLUNTARY_SWITCH_AS_EXPEL: 'forceVoluntarySwitchAsExpel',
  /** Returns true when a fighter is immobilized and cannot act (e.g. duel without usable 5th move). */
  IMMOBILIZES_FIGHTER: 'immobilizesFighter',
  /** Transforms a fighter's selected move/slot before execution (`queryRuleFirst`). */
  CONVERT_SELECTED_MOVE: 'convertSelectedMove',
  /** Returns true when a fighter's skill healing is blocked. */
  BLOCKS_SKILL_HEAL: 'blocksSkillHeal',
  /** Returns true when an actor's skill bypasses pre-cast/block negation auras. */
  BYPASS_PRE_CAST_NEGATION: 'bypassPreCastNegation',
  /** Synchronous pre-skill aura hook running during `procSkillAuras('preSkill')`. */
  ON_PRE_SKILL_AURA: 'onPreSkillAura',
  /** Synchronous use-level skill hook running in `finally` even on miss/void/block. */
  ON_SKILL_USED_FINALLY: 'onSkillUsedFinally',
  /** Synchronous reaction fired when an instant-kill successfully defeats a target. */
  ON_INSTANT_KILL_DEFEAT: 'onInstantKillDefeat',
  /** Returns true when defender's `afterFoeAction` soul hook must be deferred to action `finally` (use-level). */
  DEFER_AFTER_FOE_ACTION: 'deferAfterFoeAction',
  /** Returns true when a fainted fighter still runs `battlePhaseEnd` soul hooks. */
  ALLOW_FAINTED_BATTLE_PHASE_END: 'allowFaintedBattlePhaseEnd',
  /** Stateful critical-hit guard interceptors (returns `{ op }` if blocking incoming crit damage). */
  INTERCEPT_CRIT_GUARD: 'interceptCritGuard',
  /** Synchronous observer for low-probability resistance / characteristic activations (`kind`: 'resist' | 'char'). */
  ON_LOW_PROB_OBSERVED: 'onLowProbObserved',
  /** Resolves an effective replacement move (e.g. transforming moves into a fifth-skill chain). */
  RESOLVE_EFFECTIVE_MOVE: 'resolveEffectiveMove',
  /** Returns true when a fighter executes 0-PP moves forcefully and inverts PP consumption on cast. */
  FORCES_ZERO_PP_EXEC: 'forcesZeroPpExec',
  /** Returns true when a fighter's move bypasses generic counter-rewrite (SE#34) semantics. */
  BYPASS_COUNTER_REWRITE: 'bypassCounterRewrite',
  /** Synchronous hook fired when an incoming attack is negated pre-hit by an attack-block aura. */
  ON_ATTACK_BLOCKED_PRE_HIT: 'onAttackBlockedPreHit',
  /** Maximum type-effectiveness multiplier cap for incoming strikes (e.g. cap at 2x). */
  MAX_TYPE_MULTIPLIER: 'maxTypeMultiplier',
  /** Synchronous hook fired when a fighter receives lethal damage (including treat-as-lethal hits). */
  ON_LETHAL_DAMAGE_MARK: 'onLethalDamageMark',
  /** Guards preventing a fighter's round effects from being cleared. */
  BLOCKS_CLEAR_ROUND: 'blocksClearRound',
  /** Pre-hit defender power-threshold interceptor returning `{ slept?: boolean, blocked?: boolean }`. */
  ON_DEFENDER_POWER_THRESHOLD: 'onDefenderPowerThreshold',
  /** Synchronous attacker pre-strike modifier running on Category 1/2 hits before `power` hook. */
  ON_BEFORE_ATTACK_STRIKE: 'onBeforeAttackStrike',
  /** Returns true when defender's aura disables opponent attack-skill hit effects. */
  DISABLES_FOE_ATTACK_HIT_EFFECTS: 'disablesFoeAttackHitEffects',
  /** Returns true when defender's soul/aura blocks active toxic characteristics (e.g. 颤栗/静电). */
  BLOCKS_ACTIVE_TOXIC_STATUS: 'blocksActiveToxicStatus',
  /** Synchronous skill-hit hook running after hit/base-damage check and before `skillEffect`/`afterAttack`. */
  ON_SKILL_HIT: 'onSkillHit',
  /** Synchronous post-attack damage-mark resolver running after `afterAttack` on resolved attacks while defender lives. */
  ON_POST_ATTACK_DAMAGE_MARK: 'onPostAttackDamageMark',
  /** Synchronous pre-cast skill observation hook (`phase`: 'preNegation' | 'postNegation'). */
  ON_PRE_CAST_OBSERVE: 'onPreCastObserve',
  /** Additive outgoing pink (fixed/percent) damage amplification percentage (`queryRuleSum`). */
  PINK_OUTGOING_AMP_PCT: 'pinkOutgoingAmpPct',
  /** Pre-cast incoming skill negation interceptors running in `runFoeSkillNegationHooks`. */
  NEGATE_INCOMING_SKILL: 'negateIncomingSkill',
  /** Returns true when a specific bench slot cannot be voluntarily switched in (e.g. banished). */
  BLOCKS_BENCH_SLOT_SWITCH: 'blocksBenchSlotSwitch',
  /** Interceptor that may break/consume a defender's attack-immunity layer before it blocks damage. */
  TRY_BREAK_ATTACK_IMMUNITY: 'tryBreakAttackImmunity',
  /** Synchronous observer fired whenever a status infliction attempt completes (`applied` boolean). */
  ON_STATUS_APPLIED_OBSERVE: 'onStatusAppliedObserve',
  /** Returns true when defender's aura disables opponent status-skill (Cat 4) hit effects. */
  DISABLES_FOE_STATUS_HIT_EFFECTS: 'disablesFoeStatusHitEffects',
  /** Returns true when a fighter is treated as having no abnormal status for generic status checks. */
  TREATS_AS_NO_STATUS: 'treatsAsNoStatus',
  /** Additive incoming generic attack-damage reduction percentage (`queryRuleSum`). */
  INCOMING_ADD_REDUCE_PCT: 'incomingAddReducePct',
  /** Multiplicative attacker-side non-true damage penalty factors (`queryRuleFactors`). */
  SELF_ATTACK_PENALTY_MUL: 'selfAttackPenaltyMul',
  /** Synchronous hook granting a fighter's primary soul mark (used by team-wide mark triggers). */
  GRANT_PRIMARY_MARK: 'grantPrimaryMark',
  /** Synchronous skill-action observer (`phase`: 'failed' | 'preAfterAttack' | 'postAfterAttack'). */
  ON_FOE_ACTION_OBSERVE: 'onFoeActionObserve',
  /** Synchronous hook fired when a fighter voluntarily switches in (not expelled). */
  ON_VOLUNTARY_SWITCH_IN: 'onVoluntarySwitchIn',
  /** Observed-replay probe returning truthy (or `{ survived: true, preserveTargetHpAfter?: boolean }`) when a hit matches a spirit's pink-lethal survival signature. */
  OBSERVED_LETHAL_PROBE: 'observedLethalProbe',
  /** Synchronous reaction fired when a fighter's round effects are cleared (`cleared > 0`). */
  ON_ROUND_CLEARED: 'onRoundCleared',
  /** Synchronous pre-hit hook running right before the accuracy roll (`self` attacking `target`). */
  ON_BEFORE_HIT_CHECK: 'onBeforeHitCheck',
  /** Synchronous pre-damage attack-hit hook running right after `maybeWakeFromSleep`. */
  ON_ATTACK_HIT_PRE_DAMAGE: 'onAttackHitPreDamage',
  /** Overrides effective attack stat inside `stepBattle` red-damage calculation (`queryRuleFirst`). */
  ATTACK_STAT_OVERRIDE: 'attackStatOverride',
  /** Synchronous post-red-damage hook running right after `DAMAGE_COMMITTED` on attack strikes. */
  ON_RED_DAMAGE_COMMITTED: 'onRedDamageCommitted',
  /** Additive flat move accuracy bonus summed before characteristic multiplier (`queryRuleSum`). */
  MOVE_ACCURACY_BONUS: 'moveAccuracyBonus',
});

/**
 * Dense numeric channel IDs + flat per-battle dispatch arrays stored on a non-enumerable
 * Symbol property on `BattleState`, eliminating WeakMap + string-Map lookups on hot queries.
 */
const RC_TABLE_SYM = Symbol('ruleCenterTable');
const CHANNEL_ID_OBJ = Object.create(null);
/** @type {Array<Array<{id: string, priority: number, order: number, fn: Function, spiritId: number | null, spiritIds: number[] | null, soulId: string | null, soulIds: string[] | null, sideEffectIds: number[] | null}>>} */
const GLOBAL_LISTS = [];
/** @type {string[]} */
const CHANNEL_NAMES = [];

let nextOrder = 0;
let registryVersion = 0;
let cachedGlobalNonEmptyVersion = -1;
/** @type {Array<Array | null>} */
let cachedGlobalNonEmptyLists = [];
/** Fallback ONLY for non-extensible / frozen state objects in synthetic tests. */
const FROZEN_BATTLE_TABLES = new WeakMap();

function getOrAllocChannelId(channel) {
  let id = CHANNEL_ID_OBJ[channel];
  if (id === undefined) {
    id = GLOBAL_LISTS.length;
    CHANNEL_ID_OBJ[channel] = id;
    GLOBAL_LISTS.push([]);
    CHANNEL_NAMES.push(channel);
  }
  return id;
}

// Pre-assign dense numeric IDs for all canonical channels at module load
for (const ch of Object.values(RULE_CHANNELS)) {
  getOrAllocChannelId(ch);
}

function getGlobalNonEmptyLists() {
  if (cachedGlobalNonEmptyVersion === registryVersion) return cachedGlobalNonEmptyLists;
  const n = GLOBAL_LISTS.length;
  const lists = new Array(n);
  for (let i = 0; i < n; i++) {
    const list = GLOBAL_LISTS[i];
    lists[i] = list.length > 0 ? list : null;
  }
  cachedGlobalNonEmptyLists = lists;
  cachedGlobalNonEmptyVersion = registryVersion;
  return lists;
}

const DATA_MOVE_SE_CACHE = new WeakMap();
function getMoveSideEffectMap(data) {
  if (!data || !Array.isArray(data.moves)) return null;
  let map = DATA_MOVE_SE_CACHE.get(data);
  if (map) return map;
  map = new Map();
  for (let i = 0; i < data.moves.length; i++) {
    const mv = data.moves[i];
    if (mv && mv.ID != null && Array.isArray(mv.SideEffect) && mv.SideEffect.length > 0) {
      map.set(mv.ID, mv.SideEffect);
    }
  }
  DATA_MOVE_SE_CACHE.set(data, map);
  return map;
}

function setBattleTable(st, tbl) {
  if (st[RC_TABLE_SYM] !== undefined) {
    st[RC_TABLE_SYM] = tbl;
  } else if (Object.isExtensible(st)) {
    Object.defineProperty(st, RC_TABLE_SYM, {
      value: tbl,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  } else {
    FROZEN_BATTLE_TABLES.set(st, tbl);
  }
}

function buildBattleTable(state) {
  // Synthetic unit tests construct mini data (<100 monsters) and may attach arbitrary
  // spirit effects/traitState onto dummy monsterId 1/2/901; keep full channel table for those.
  const isRealData = (state.data?.monsters?.length ?? 0) > 100;
  if (!isRealData || (!Array.isArray(state.teams) && !Array.isArray(state.fighters))) {
    return { version: registryVersion, lists: getGlobalNonEmptyLists() };
  }
  const monsterIds = new Set();
  const soulIds = new Set();
  const moveSideEffects = new Set();
  const moveSeMap = getMoveSideEffectMap(state.data);
  const collectFighter = (f) => {
    if (!f) return;
    if (f.monsterId != null) monsterIds.add(Number(f.monsterId));
    if (f.soul?.id) soulIds.add(f.soul.id);
    if (moveSeMap && Array.isArray(f.moves)) {
      for (let m = 0; m < f.moves.length; m++) {
        const se = moveSeMap.get(f.moves[m]?.id);
        if (se) for (let j = 0; j < se.length; j++) moveSideEffects.add(se[j]);
      }
    }
  };
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < state.teams.length; s++) {
      const team = state.teams[s];
      if (!Array.isArray(team)) continue;
      for (let k = 0; k < team.length; k++) collectFighter(team[k]);
    }
  }
  if (Array.isArray(state.fighters)) {
    for (let s = 0; s < state.fighters.length; s++) collectFighter(state.fighters[s]);
  }
  const chCount = GLOBAL_LISTS.length;
  const lists = new Array(chCount);
  for (let c = 0; c < chCount; c++) {
    const list = GLOBAL_LISTS[c];
    const len = list.length;
    if (len === 0) {
      lists[c] = null;
      continue;
    }
    let filtered = null;
    for (let i = 0; i < len; i++) {
      const rec = list[i];
      let keep = rec.spiritId === null && rec.spiritIds === null;
      if (!keep) {
        if (rec.spiritId !== null && monsterIds.has(rec.spiritId)) {
          keep = true;
        } else if (rec.spiritIds !== null) {
          for (let j = 0; j < rec.spiritIds.length; j++) {
            if (monsterIds.has(rec.spiritIds[j])) { keep = true; break; }
          }
        }
        if (!keep && rec.soulId !== null && soulIds.has(rec.soulId)) {
          keep = true;
        } else if (!keep && rec.soulIds !== null) {
          for (let j = 0; j < rec.soulIds.length; j++) {
            if (soulIds.has(rec.soulIds[j])) { keep = true; break; }
          }
        }
        if (!keep && rec.sideEffectIds !== null) {
          for (let j = 0; j < rec.sideEffectIds.length; j++) {
            if (moveSideEffects.has(rec.sideEffectIds[j])) { keep = true; break; }
          }
        }
      }
      if (keep) {
        if (filtered === null) filtered = [rec];
        else filtered.push(rec);
      }
    }
    lists[c] = filtered;
  }
  return { version: registryVersion, lists };
}

function resolveBattleTable(st) {
  let tbl = st[RC_TABLE_SYM];
  if (tbl !== undefined && tbl !== null && tbl.version === registryVersion) return tbl;
  if (tbl === undefined && !Object.isExtensible(st)) {
    tbl = FROZEN_BATTLE_TABLES.get(st);
    if (tbl !== undefined && tbl.version === registryVersion) return tbl;
  }
  tbl = buildBattleTable(st);
  setBattleTable(st, tbl);
  return tbl;
}

function getChannelList(channel, query) {
  const chId = CHANNEL_ID_OBJ[channel];
  if (chId === undefined) return null;
  const globalList = GLOBAL_LISTS[chId];
  if (globalList.length === 0) return null;
  const st = query ? (query.state || query.battle) : null;
  if (!st || typeof st !== 'object') return globalList;
  const tbl = st[RC_TABLE_SYM];
  if (tbl !== undefined && tbl !== null && tbl.version === registryVersion) {
    return tbl.lists[chId];
  }
  return resolveBattleTable(st).lists[chId];
}

/**
 * O(1) check whether `state` has at least one active rule listener on `channel`.
 * Allows hot call sites to skip query-object allocations when a channel has no active rules.
 * @param {Object | null | undefined} state
 * @param {string} channel
 * @returns {boolean}
 */
export function hasBattleRule(state, channel) {
  const chId = CHANNEL_ID_OBJ[channel];
  if (chId === undefined) return false;
  if (GLOBAL_LISTS[chId].length === 0) return false;
  if (!state || typeof state !== 'object') return true;
  const tbl = state[RC_TABLE_SYM];
  if (tbl !== undefined && tbl !== null && tbl.version === registryVersion) {
    return tbl.lists[chId] !== null;
  }
  return resolveBattleTable(state).lists[chId] !== null;
}

/**
 * Share the pre-filtered RuleCenter channel table from `srcState` to `dstState` in O(1)
 * during `cloneBattleState` (safe whenever team rosters are unchanged).
 */
export function inheritBattleRuleTable(srcState, dstState) {
  if (!srcState || !dstState) return;
  let tbl = srcState[RC_TABLE_SYM];
  if (tbl === undefined) tbl = FROZEN_BATTLE_TABLES.get(srcState);
  if (tbl && tbl.version === registryVersion) {
    setBattleTable(dstState, tbl);
  }
}

/**
 * Drop the cached RuleCenter table for `state` (must be called if `state.teams` / `fighters`
 * are swapped with different monsterIds after cloning, e.g., FOW determinization).
 */
export function invalidateBattleRuleTable(state) {
  if (!state || typeof state !== 'object') return;
  if (state[RC_TABLE_SYM] !== undefined) state[RC_TABLE_SYM] = null;
  else FROZEN_BATTLE_TABLES.delete(state);
}

/**
 * Register (or replace by id) a deterministic rule callback on a channel.
 * Lower `priority` runs first; ties preserve registration order.
 * @param {string} channel
 * @param {string} id Unique rule id (e.g. 'b14:weiyueHealFactor')
 * @param {Function} fn
 * @param {{priority?: number, spiritId?: number | null, spiritIds?: number[] | null, soulId?: string | null, soulIds?: string[] | null, sideEffectIds?: number[] | null}} [opts]
 */
export function registerRule(channel, id, fn, opts) {
  if (typeof channel !== 'string' || !channel) throw Error('RuleCenter channel must be a non-empty string');
  if (typeof id !== 'string' || !id) throw Error(`RuleCenter rule id on '${channel}' must be a non-empty string`);
  if (typeof fn !== 'function') throw Error(`RuleCenter rule '${channel}/${id}' must be a function`);
  const priority = opts?.priority ?? 100;
  const spiritId = opts?.spiritId ?? null;
  const spiritIds = opts?.spiritIds ?? null;
  const soulId = opts?.soulId ?? null;
  const soulIds = opts?.soulIds ?? null;
  const sideEffectIds = opts?.sideEffectIds ?? null;
  const chId = getOrAllocChannelId(channel);
  const list = GLOBAL_LISTS[chId];
  const existingIdx = list.findIndex(entry => entry.id === id);
  const order = existingIdx >= 0 ? list[existingIdx].order : nextOrder++;
  const rec = {
    id,
    priority,
    order,
    fn,
    spiritId: spiritId != null ? Number(spiritId) : null,
    spiritIds: Array.isArray(spiritIds) && spiritIds.length ? spiritIds.map(Number) : null,
    soulId: soulId ?? null,
    soulIds: Array.isArray(soulIds) && soulIds.length ? [...soulIds] : null,
    sideEffectIds: Array.isArray(sideEffectIds) && sideEffectIds.length ? sideEffectIds : null,
  };
  if (existingIdx >= 0) list[existingIdx] = rec;
  else list.push(rec);
  list.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
  registryVersion++;
}

/**
 * Remove a registered rule by `(channel, id)` (mainly for isolated tests).
 * @param {string} channel
 * @param {string} id
 * @returns {boolean}
 */
export function unregisterRule(channel, id) {
  const chId = CHANNEL_ID_OBJ[channel];
  if (chId === undefined) return false;
  const list = GLOBAL_LISTS[chId];
  const idx = list.findIndex(e => e.id === id);
  if (idx < 0) return false;
  list.splice(idx, 1);
  registryVersion++;
  return true;
}

/**
 * Return true if at least one rule is registered on `channel`.
 * @param {string} channel
 * @returns {boolean}
 */
export function hasRuleListeners(channel) {
  const chId = CHANNEL_ID_OBJ[channel];
  return chId !== undefined && GLOBAL_LISTS[chId].length > 0;
}

/**
 * Return the first non-null/non-undefined value returned by registered rules on `channel`.
 * @param {string} channel
 * @param {Object} query
 * @returns {*}
 */
export function queryRuleFirst(channel, query) {
  const list = getChannelList(channel, query);
  if (!list) return undefined;
  for (let i = 0; i < list.length; i++) {
    const val = list[i].fn(query);
    if (val !== undefined && val !== null && val !== false) return val;
  }
  return undefined;
}

/**
 * Sequentially pipe a finite numeric value through all registered rules on `channel`.
 * Each rule receives `{ ...query, [field]: cur }` and may return a finite number to update `cur`,
 * or `null`/`undefined`/`false` to leave `cur` unchanged.
 * @param {string} channel
 * @param {Object} query
 * @param {number} initialValue
 * @param {{field?: string}} [opts]
 * @returns {number}
 */
export function chainRuleNumber(channel, query, initialValue, opts) {
  const list = getChannelList(channel, query);
  if (!list) return initialValue;
  const field = opts?.field ?? 'baseFactor';
  let cur = initialValue;
  for (let i = 0; i < list.length; i++) {
    const val = list[i].fn({ ...query, [field]: cur });
    if (typeof val === 'number' && Number.isFinite(val)) cur = val;
  }
  return cur;
}

/**
 * Return true if ANY registered rule on `channel` returns truthy for `query` (short-circuits).
 * @param {string} channel
 * @param {Object} query
 * @returns {boolean}
 */
export function queryRuleAny(channel, query) {
  const list = getChannelList(channel, query);
  if (!list) return false;
  for (let i = 0; i < list.length; i++) {
    if (list[i].fn(query)) return true;
  }
  return false;
}

/**
 * Return the maximum positive finite number returned by registered rules on `channel` (0 if none).
 * Defaults to `floor: true` for integer floors such as `RULE_CHANNELS.HP_FLOOR`; pass `{ floor: false }`
 * for fractional floors such as `RULE_CHANNELS.MIN_TYPE_MULTIPLIER`.
 * @param {string} channel
 * @param {Object} query
 * @param {{floor?: boolean}} [opts]
 * @returns {number}
 */
export function queryRuleMax(channel, query, opts) {
  const list = getChannelList(channel, query);
  if (!list) return 0;
  const floor = opts ? opts.floor !== false : true;
  let best = 0;
  for (let i = 0; i < list.length; i++) {
    const val = list[i].fn(query);
    if (typeof val === 'number' && Number.isFinite(val) && val > best) {
      best = floor ? Math.floor(val) : val;
    }
  }
  return best;
}

/**
 * Sum all finite additive deltas returned by registered rules on `channel`.
 * Used by `PRIORITY_DELTA` where multiple independent modifiers add linearly.
 * @param {string} channel
 * @param {Object} query
 * @param {{collect?: Array<{id: string, delta: number}>}} [options]
 * @returns {number}
 */
export function queryRuleSum(channel, query, options) {
  const list = getChannelList(channel, query);
  if (!list) return 0;
  const collect = options && Array.isArray(options.collect) ? options.collect : null;
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const val = list[i].fn(query);
    if (typeof val === 'number' && val !== 0 && Number.isFinite(val)) {
      total += val;
      if (collect) collect.push({ id: list[i].id, delta: val });
    }
  }
  return total;
}

/**
 * Collect all finite multiplicative factors !== 1 returned by registered rules on `channel`.
 * Used by `AMP_EXTRA_MULTIPLIER` where factors are compounded before a single floor.
 * @param {string} channel
 * @param {Object} query
 * @returns {number[]}
 */
export function queryRuleFactors(channel, query) {
  const list = getChannelList(channel, query);
  if (!list) return [];
  const factors = [];
  for (let i = 0; i < list.length; i++) {
    const factor = list[i].fn(query);
    if (typeof factor === 'number' && factor !== 1 && Number.isFinite(factor)) {
      factors.push(factor);
    }
  }
  return factors;
}

/**
 * Sequentially apply multiplicative factors returned by rules on `channel` using `Math.floor(amount * factor)`.
 * Rules returning `null`, `undefined`, or `1` are skipped.
 * @param {string} channel
 * @param {Object} query
 * @param {number} amount
 * @returns {number}
 */
export function applyRuleMultipliers(channel, query, amount) {
  if (!(amount > 0)) return amount;
  const list = getChannelList(channel, query);
  if (!list) return amount;
  let cur = amount;
  for (let i = 0; i < list.length; i++) {
    const factor = list[i].fn(query);
    if (typeof factor === 'number' && factor !== 1 && Number.isFinite(factor)) {
      cur = Math.max(0, Math.floor(cur * factor));
      if (cur <= 0) return 0;
    }
  }
  return cur;
}

/**
 * Run ALL registered rules on `channel` (without short-circuiting) and return true if any returned truthy.
 * Used for synchronous reaction channels like `RULE_CHANNELS.ON_STAT_UP_CLEARED`.
 * @param {string} channel
 * @param {Object} query
 * @returns {boolean}
 */
export function runRuleHooks(channel, query) {
  const list = getChannelList(channel, query);
  if (!list) return false;
  let fired = false;
  for (let i = 0; i < list.length; i++) {
    if (list[i].fn(query)) fired = true;
  }
  return fired;
}

/**
 * Sequentially run skill-damage cap rules on `channel` (e.g. `RULE_CHANNELS.SKILL_DAMAGE_CAP`).
 * Each rule receives `{ ...query, amount: cur }` and may return:
 *   - `null` / `undefined`: no cap applied
 *   - finite non-negative `number` (a cap value): clamps `cur = Math.min(cur, Math.floor(val))` when `!query.ignoreDamageCap`
 *   - `{ amount?: number, cap?: number, capped?: boolean, log?: string }`: stateful cap result (e.g. heal-on-cap / decay-on-cap)
 * @param {string} channel
 * @param {Object} query
 * @param {number} amount
 * @returns {{amount: number, capped: boolean, anyCapPresent: boolean}}
 */
export function applyRuleDamageCaps(channel, query, amount) {
  if (!(amount > 0)) {
    return { amount, capped: false, anyCapPresent: false };
  }
  const list = getChannelList(channel, query);
  if (!list) {
    return { amount, capped: false, anyCapPresent: false };
  }
  let cur = amount;
  let anyCapPresent = false;
  let capped = false;
  const ignore = Boolean(query?.ignoreDamageCap);
  for (let i = 0; i < list.length; i++) {
    const res = list[i].fn({ ...query, amount: cur });
    if (res == null) continue;
    if (typeof res === 'number' && Number.isFinite(res) && res >= 0) {
      const cap = Math.floor(res);
      anyCapPresent = true;
      if (!ignore && cur > cap) {
        cur = cap;
        capped = true;
      }
    } else if (typeof res === 'object') {
      if (res.capPresent || res.capped || (typeof res.cap === 'number' && Number.isFinite(res.cap))) {
        anyCapPresent = true;
      }
      if (!ignore) {
        if (typeof res.amount === 'number' && Number.isFinite(res.amount)) {
          const next = Math.max(0, Math.floor(res.amount));
          if (next < cur) {
            cur = next;
            capped = true;
          }
        } else if (typeof res.cap === 'number' && Number.isFinite(res.cap) && res.cap >= 0) {
          const cap = Math.floor(res.cap);
          if (cur > cap) {
            cur = cap;
            capped = true;
          }
        }
        if (res.capped) capped = true;
      }
    }
  }
  return { amount: cur, capped: capped || cur < amount, anyCapPresent };
}

/**
 * List registered rule ids for a channel (or all channels if omitted).
 * @param {string} [channel]
 */
export function listRules(channel) {
  if (channel) {
    const chId = CHANNEL_ID_OBJ[channel];
    return chId !== undefined ? GLOBAL_LISTS[chId].map(e => e.id) : [];
  }
  const out = {};
  for (let i = 0; i < GLOBAL_LISTS.length; i++) {
    const list = GLOBAL_LISTS[i];
    if (list.length > 0) out[CHANNEL_NAMES[i]] = list.map(e => e.id);
  }
  return out;
}
