// Experimental rules: all battle semantics require comparison with real game logs.
import { buildPresetStats, speedBuildBonus, resolveAwakenedMonster } from './stat-presets.mjs';
import {
  resolveEquipment, resolveGemEffects, GEM_MI_ZHOU,
  isMoveStoneMoveId, resolveMoveStoneMove,
  CHARACTERISTICS, characteristicById, characteristicAccuracyMul, effectiveCharacteristicChance,
} from './equipment/index.mjs';
import {normalizeResistance, applyDamageResistance, effectiveCritResist} from './resistance.mjs';
import {applyPermanentStats} from './souls/grammar-stat-bonus.mjs';
import {
  STATUS_DEFS, engineStatusFromClient, isControlled, blocksFifthSkill, hasSwitchBlockStatus, hasControlImmunity, hasOverclock, hasSubjugated, hasXingzhe, hasDili, hasLeijie, applyStatus, applyStatusResult, clearStatus, resetStatuses,
  tickStatusesOnOpponentActionStart,
  tickStatusesOnRoundEnd, maybeWakeFromSleep, maybeConvertFlammable, tickStatusDurations,
  modifyAccuracyForStatus, modifyOutgoingPowerForStatus,
  blindCancelsAttack, shishenCancelsStatusMove, registerStatusDrainHandler,
  ensureStatuses,
} from './statuses.mjs';
import {STAT_KEYS, STAT_NAMES, GAME_STAT_NAMES, hasStatUp, clearStageSign, clearMoveSlotsPp, applyOutgoingAmp, applyChanneledDamage, applyTypedSoulDamage, resetShield, isBenchActive, snapshotBenchResources, syncBenchGuard, interceptInstantKill, executeInstantKill} from './effects/ops.mjs';
import {resetStages, setStage, mirrorEffectiveStage} from './kernel/stage-pipeline.mjs';
import {setFighterType, revertFighterType, tickShentuTypeDecay} from './kernel/type-pipeline.mjs';
import {resolveRoundPrioritiesPipeline} from './kernel/priority-pipeline.mjs';
export {GAME_STAT_NAMES};
import {EFFECT_ARGS as ARGS, parseEffects} from './effects/validation.mjs';
import {PARTIAL_ROUND_CLEAR} from './effects/conditional-round-clear.mjs';
export {parseEffects} from './effects/validation.mjs';
import {
  SKILL_EFFECTS, applySkillHook, skillEffectIgnoresShield, skillEffectIgnoresAttack, skillEffectIgnoresDamageCap, skillCritChance,
  beginRoundAuras, procOnUse,
  auraIgnoresFoeUp, resolveMoveStageView, ppCost, hasOnHitAura, procOnHit, procDamageReflect, procStatOnOpponentStatus,
  fighterCritBonus, foeAuraForcesMiss, procRoundStartSkillEffects,
  skillHitCount, turnEffectLabel, effectsHaveHook,
  statusMoveBlockedByAura, attackMoveBlockedByAura, procTriggers,
  consumeOutgoingAuraCharges, clearPendingEffects, resolvePendingUnbeatenSkillEffects,
  gemPowerBonus, gemAccuracyModifier, skillHeal,
} from './effects/registry.mjs';
import {incomingAdjust, enduresLethal, missAvoidance, sureHitAura, onEvadeMissHeal1023} from './effects/conditional-defense.mjs';
import {halvingMultiplier, runAttackDamagePipeline} from './damage-pipeline.mjs';
import {createDamageResult} from './damage-result.mjs';
import {FORCED_FIRST_BONUS, critDamageImmune, critDamageZero, forcedCritAgainst, critWithBonuses} from './effects/conditional-crit-priority.mjs';
import {emit, beginTraitTurn, traitBlocks, traitBlocksFoeStatUp, traitCritImmunity, traitMustCrit, traitHasPassive, traitHealMultiplier, traitHitModifiers, cloneTraitState, validateTraits, traitSpeedBonus, traitIgnoredFoeSpeed, canEmitTraitHook} from './traits/index.mjs';
import {runRegisteredOnLeave, registerStayStatePrefixes, clearRegisteredSkillState, effectiveMaxHpOf} from './traits/spirit-helpers.mjs';
import {RULE_CHANNELS, queryRuleAny, queryRuleFirst, chainRuleNumber, queryRuleMax, queryRuleSum, runRuleHooks, applyRuleMultipliers, applyRuleDamageCaps, hasRuleListeners, inheritBattleRuleTable, hasBattleRule} from './kernel/rule-center.mjs';
import {BATTLE_EVENTS, emitBattleEvent, drainBattleEvents} from './kernel/event-center.mjs';
import {SPEC_OP_PHASES, runRegisteredSpecOpsForPhase} from './kernel/spec-op-registry.mjs';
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
import {createObservedEngine} from './observed-engine.mjs';
import './spirits/index.mjs';
registerStayStatePrefixes(['se906:']);
import {isHealBlocked, traitsHaveHook} from './traits/engine-ops.mjs';
import {procShieldBreakAuras} from './effects/meta-batch1b.mjs';
import {procStatUpClearedAuras} from './effects/meta-batch1.mjs';
import {setStatusChanceObserver, setStatusResistObserver, setStatusAttemptObserver, hasXingshu} from './statuses.mjs';
import { procOnFoeTurnClearedAuras } from './effects/meta-batch10a.mjs';
import {traitsForIcons} from './traits/effect-map.mjs';
import {resolveSoul} from './souls/catalog.mjs';
import {
  applyHealReduce,
  applyPinkOutgoingAmp,
  applySpecEntryHandoffs,
  checkFoePpDropAndMark,
  checkImmuneAttackIfAnyStatDown,
  consumeIgnoreAttackImmuneAura,
  consumeIgnoreReduceAura,
  dispatchCarriedSkillHook,
  flushSpecStatUpCleared,
  handleImmunePinkOrReflect,
  hasCarriedSkillHook,
  hasImmunePink,
  hasImmuneReflectPink,
  isBlockedOffFieldToOnField,
  isOffFieldTargetBlocked,
  procSpecOnFoeKo,
  procSpecTriggers,
  procSpecTurnStart,
  snapshotMovePps,
} from './effects/spec-op-handlers.mjs';

export const RULE_VERSION = 'base-lab-0.15';
export const MAX_TEAM_SIZE = 6;
export {STAT_NAMES};
export const MAX_MONSTER_ID = 5000;
export const EXTRA_PLAYABLE_MONSTER_IDS = new Set([13311]); // 圣光灵神SP 等可出战 SP 形态
// Experimental mode covers every playable monster (1–MAX_MONSTER_ID) plus EXTRA_PLAYABLE_MONSTER_IDS.
export const EXPERIMENTAL_MONSTER_LIMIT = MAX_MONSTER_ID + 1;
export function isPlayableMonsterId(monsterId) {
  return Number.isInteger(monsterId) && ((monsterId >= 1 && monsterId <= MAX_MONSTER_ID) || EXTRA_PLAYABLE_MONSTER_IDS.has(monsterId));
}
// Round-class / lasting effects + status inflict + guard / damage SideEffects.
for (const [id, width] of ARGS) {
  const def = SKILL_EFFECTS.get(id);
  if (!def) throw Error(`效果 ${id} 未注册`);
  def.width = width;
}
const ROUND_CLASS_IDS = new Set([41,44,45,46,47,48,49,50,51,821]);
const ROUND_EFFECT_LABEL = {
  41: '火系伤害减半',
  44: '特攻伤害减半',
  45: '防御力和对手相同',
  46: '抵挡攻击',
  47: '免疫能力下降',
  48: '免疫异常状态',
  49: '抵挡伤害',
  50: '物攻伤害减半',
  51: '攻击力和对手相同',
  821: '回合类效果不可消除',
};
const CAT4_ATK_TYPES = new Set([1, 2, 3]);

// O(1) WeakMap indexes keyed by `data` object (auto-rebuilds if array reference or length changes).
const _dataIndexCache = new WeakMap();
function getDataIndexes(data) {
  let idx = _dataIndexCache.get(data);
  if (idx) return idx;
  idx = {
    movesRef: null, movesLen: -1, moveById: new Map(),
    monstersRef: null, monstersLen: -1, monsterById: new Map(),
    typesRef: null, typesLen: -1, typeById: new Map(),
    effectsRef: null, effectsLen: -1, effectById: new Map(),
    suppRef: null, suppLen: -1, suppById: new Map(),
    relsRef: null, relsLen: -1, rel0Len: -1, relMap: new Map(),
    effCache: new Map(), stabCache: new Map(),
  };
  _dataIndexCache.set(data, idx);
  return idx;
}
export function getMoveById(data, id) {
  if (isMoveStoneMoveId(id)) return resolveMoveStoneMove(id, data?.moveStones);
  const arr = data?.moves;
  if (!arr) return undefined;
  if (arr.length <= 32) return arr.find(m => m.ID === id);
  const idx = getDataIndexes(data);
  if (idx.movesRef !== arr || idx.movesLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) map.set(arr[i].ID, arr[i]);
    idx.movesRef = arr; idx.movesLen = arr.length; idx.moveById = map;
  }
  return idx.moveById.get(id);
}
export function getMonsterById(data, id) {
  const arr = data?.monsters;
  if (!arr) return undefined;
  if (arr.length <= 32) return arr.find(m => m.ID === id);
  const idx = getDataIndexes(data);
  if (idx.monstersRef !== arr || idx.monstersLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) map.set(arr[i].ID, arr[i]);
    idx.monstersRef = arr; idx.monstersLen = arr.length; idx.monsterById = map;
  }
  return idx.monsterById.get(id);
}
function getTypeById(data, id) {
  const arr = data?.types;
  if (!arr) return undefined;
  if (arr.length <= 16) return arr.find(t => t.id === id);
  const idx = getDataIndexes(data);
  if (idx.typesRef !== arr || idx.typesLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) map.set(arr[i].id, arr[i]);
    idx.typesRef = arr; idx.typesLen = arr.length; idx.typeById = map;
    idx.effCache.clear(); idx.stabCache.clear();
  }
  return idx.typeById.get(id);
}
function getEffectById(data, id) {
  const arr = data?.effects;
  if (!arr) return undefined;
  if (arr.length <= 32) return arr.find(e => e.id === id);
  const idx = getDataIndexes(data);
  if (idx.effectsRef !== arr || idx.effectsLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) map.set(arr[i].id, arr[i]);
    idx.effectsRef = arr; idx.effectsLen = arr.length; idx.effectById = map;
  }
  return idx.effectById.get(id);
}
function getSuppEffectById(data, id) {
  const arr = data?.supplemental?.supplementalEffects;
  if (!arr) return undefined;
  if (arr.length <= 32) return arr.find(e => e.effectId === id);
  const idx = getDataIndexes(data);
  if (idx.suppRef !== arr || idx.suppLen !== arr.length) {
    const map = new Map();
    for (let i = 0; i < arr.length; i++) map.set(arr[i].effectId, arr[i]);
    idx.suppRef = arr; idx.suppLen = arr.length; idx.suppById = map;
  }
  return idx.suppById.get(id);
}
function getRelationMap(data) {
  const arr = data?.relations;
  const idx = getDataIndexes(data);
  const len = arr?.length ?? 0;
  const r0Len = arr?.[0]?.Opponent?.length ?? 0;
  if (idx.relsRef !== arr || idx.relsLen !== len || idx.rel0Len !== r0Len) {
    const map = new Map();
    if (arr) {
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i];
        const inner = new Map();
        const opp = r.Opponent || [];
        for (let j = 0; j < opp.length; j++) inner.set(opp[j].type, opp[j].multiple);
        map.set(r.type, inner);
      }
    }
    idx.relsRef = arr; idx.relsLen = len; idx.rel0Len = r0Len; idx.relMap = map;
    idx.effCache.clear();
  }
  return idx.relMap;
}

export function cat4TargetAtkTypeAllowed(category, atkType) {
  return [1, 2, 4].includes(category) && CAT4_ATK_TYPES.has(atkType);
}

export function support(move, data) {
  try {
    if(![1,2,4].includes(move.Category)) throw Error(`未支持技能分类 ${move.Category}`);
    if(!getTypeById(data, move.Type)) throw Error('技能属性未知');
    for(const key of ['FriendSideEffect','FriendSideEffectArg']) if(move[key]?.length) throw Error('队友效果尚未实现');
    const atkType=move.AtkType??0;
    if(atkType && !cat4TargetAtkTypeAllowed(move.Category, atkType)) throw Error('技能目标选择尚未实现');
    const ordinary=move.ordinary??0;
    if(ordinary && ordinary!==1) throw Error('特殊技能模式尚未实现');
    if(move.AtkNum!=null && move.AtkNum!==0 && (!Number.isInteger(move.AtkNum) || move.AtkNum<1)) throw Error('特殊攻击次数无效');
    if(move.CritRate!=null && (!Number.isFinite(Number(move.CritRate)) || Number(move.CritRate)<0)) throw Error('致命一击参数无效');
    parseEffects(move); return {ok:true,reasons:[]};
  } catch(e) {return {ok:false,reasons:[e.message]};}
}
// Skip unsupported effects explicitly. Never guess parameter widths for unknown IDs.
const _experimentalPlanCache = new WeakMap();
export function experimentalPlan(move,data) {
  if(!move) throw Error('技能数据缺失');
  const cacheable = data && (data.moves?.length ?? 0) > 100;
  let dataMap = cacheable ? _experimentalPlanCache.get(data) : null;
  if (cacheable) {
    if (!dataMap) { dataMap = new WeakMap(); _experimentalPlanCache.set(data, dataMap); }
    const cached = dataMap.get(move);
    if (
      cached
      && cached.seRef === move.SideEffect
      && cached.argRef === move.SideEffectArg
      && cached.cat === move.Category
      && cached.pow === move.Power
      && cached.type === move.Type
      && cached.atkType === move.AtkType
      && cached.ordinary === move.ordinary
      && cached.fseRef === move.FriendSideEffect
      && cached.fseArgRef === move.FriendSideEffectArg
    ) {
      return cached.plan;
    }
  }
  const warnings=[],effects=[];
  if(![1,2,4].includes(move.Category)) warnings.push('未知技能类别：不计算基础伤害');
  if(!getTypeById(data, move.Type)) throw Error('技能属性未知');
  const atkType=move.AtkType??0;
  if(atkType && !cat4TargetAtkTypeAllowed(move.Category, atkType)) warnings.push('特殊目标选择：仅按效果文字中的自身/对手处理');
  const ordinary=move.ordinary??0;
  if(ordinary && ordinary!==1) warnings.push('特殊技能模式：只执行基础规则');
  if(move.FriendSideEffect?.length||move.FriendSideEffectArg?.length) warnings.push('队友效果：未结算');
  const args=move.SideEffectArg||[];let offset=0,positionKnown=true;
  for(const id of move.SideEffect||[]) {
    const definition=getEffectById(data, id);
    const description=definition?.info||getSuppEffectById(data, id)?.description||'说明缺失';
    const count=ARGS.get(id)??definition?.argsNum;
    if(!positionKnown||!Number.isInteger(count)||count<0) {
      positionKnown=false;warnings.push(`效果 ${id} 未结算（参数位置未确认）：${description}`);continue;
    }
    const values=args.slice(offset,offset+count);offset+=count;
    if(!ARGS.has(id)) {const rendered=description.replace(/\{(\d+)\}/g,(_,n)=>values[n]??'?');warnings.push(`效果 ${id} 未结算：${rendered}`);continue;}
    try {effects.push(...parseEffects({...move,SideEffect:[id],SideEffectArg:values}));}
    catch(e) {warnings.push(`效果 ${id} 未结算（${e.message}）：${description}`);continue;}
    if(PARTIAL_ROUND_CLEAR.has(id)) warnings.push(`效果 ${id} 部分未结算：${PARTIAL_ROUND_CLEAR.get(id)}`);
  }
  if(positionKnown&&offset!==args.length && !(move.ID === 38541 && offset === 2 && args.length === 3)) {effects.length=0;warnings.push('效果参数总数不匹配：本技能全部附加效果未结算');}
  if(move.Power===0&&[1,2].includes(move.Category)&&warnings.length) warnings.push('零威力攻击的特殊伤害未实现时，本技能可能不造成伤害');
  const plan = {effects,warnings};
  if (cacheable) {
    dataMap.set(move, {
      seRef: move.SideEffect,
      argRef: move.SideEffectArg,
      cat: move.Category,
      pow: move.Power,
      type: move.Type,
      atkType: move.AtkType,
      ordinary: move.ordinary,
      fseRef: move.FriendSideEffect,
      fseArgRef: move.FriendSideEffectArg,
      plan,
    });
  }
  return plan;
}
export function canUseExperimental(monsterId,mode) {return mode==='experimental' && isPlayableMonsterId(monsterId);}
const _skillPoolCache = new WeakMap();
function getSkillPoolsCached(monster) {
  if (Array.isArray(monster.regularMoveIds) && Array.isArray(monster.fifthMoveIds)) {
    let c = _skillPoolCache.get(monster);
    if (c && c.regRef === monster.regularMoveIds && c.fifthRef === monster.fifthMoveIds) return c;
    const regularSet = new Set(monster.regularMoveIds);
    const fifthSet = new Set(monster.fifthMoveIds);
    const learnedSet = new Set([...monster.regularMoveIds, ...monster.fifthMoveIds]);
    c = {regRef: monster.regularMoveIds, fifthRef: monster.fifthMoveIds, regular: monster.regularMoveIds, fifth: monster.fifthMoveIds, regularSet, fifthSet, learnedSet};
    _skillPoolCache.set(monster, c);
    return c;
  }
  let c = _skillPoolCache.get(monster);
  if (c && c.regRef === null) return c;
  const collect=(sources)=>{const ids = new Set();
  const walk = x=>{if(Array.isArray(x)) x.forEach(walk); else if(x && typeof x==='object') {if(Number.isInteger(x.ID)) ids.add(x.ID); Object.values(x).filter(v=>v && typeof v==='object').forEach(walk);}};
  sources.forEach(walk);return [...ids];};
  const fifth=collect([monster.ExtraMoves,monster.SpExtraMoves]);
  const fifthSet = new Set(fifth);
  const regular=collect([monster.LearnableMoves,monster.Move]).filter(id=>!fifthSet.has(id));
  const regularSet = new Set(regular);
  const learnedSet = new Set([...regular, ...fifth]);
  c = {regRef: null, fifthRef: null, regular, fifth, regularSet, fifthSet, learnedSet};
  _skillPoolCache.set(monster, c);
  return c;
}
export function learnedIds(monster) {
  const pools=getSkillPoolsCached(monster);return [...pools.regular,...pools.fifth];
}
export function skillPools(monster) {
  const pools=getSkillPoolsCached(monster);return {regular:[...pools.regular],fifth:[...pools.fifth]};
}
export function defaultStats(monster, options = {}) {
  if (monster.stats && !options.equipment) return { ...monster.stats };
  const mode = options.mode ?? 'pvp';
  return buildPresetStats(monster, { mode, ...options });
}

function describeRoundEffect(effect) {
  const label = ROUND_EFFECT_LABEL[effect.id] || `效果${effect.id}`;
  if (effect.turns != null) return `${label}（剩余 ${effect.turns} 回合）`;
  if (effect.hits != null) return `${label}（剩余 ${effect.hits} 次）`;
  if (effect.shield != null) return `${label}（剩余 ${effect.shield} 点）`;
  return label;
}

/**
 * Legacy round-class effects. All are bound to the caster (`bind: 'self'`) and stored on it.
 * 46 (抵挡 N 次) and 49 (护盾点数) are 次数类: `countBased`, never cleared by 消回合.
 */
export function createRoundEffect(id, args, {movedFirst = false} = {}) {
  if (!ROUND_CLASS_IDS.has(id)) throw Error(`效果 ${id} 不是已建模的回合类效果`);
  if (id === 46) return {id, kind: 'round', turns: null, hits: args[0], shield: null, bind: 'self', countBased: true};
  if (id === 49) return {id, kind: 'round', turns: null, hits: null, shield: args[0], bind: 'self', countBased: true};
  // 821: 后出手时回合数 +1（BWIKI：后出手附加、当回合无法生效的回合类效果延长 1 回合）；先出手时不延长（#34）。
  const turns = id === 821 && !movedFirst ? args[0] + 1 : args[0];
  return {id, kind: 'round', turns, hits: null, shield: null, bind: 'self'};
}

export function hasRoundProtect(fighter) {
  // 'guard:round' is the trait mark of 回合类效果无法被消除 (traits/primitives.mjs protectRoundEffects).
  return fighter.effects.some(e => (e.id === 821 || e.spec?.op === 'lockRound') && !e.delay && (e.turns == null || e.turns > 0)) || fighter.traitState?.['guard:round']?.a === 1;
}

// Immunity queries (traitBlocks / traitCritImmunity) need the foe's move and the holder's order for this turn.
// Kept per battle state object (not in the state itself), set by stepBattle; absent before the first step.
const turnPlans = new WeakMap();
function turnInfoFor(state, fighter) {
  const plan = turnPlans.get(state);
  const side = state.fighters.indexOf(fighter);
  if (!plan || side < 0) return null;
  const first = plan.firstSide ?? plan.order?.[0];
  const hasFirstPriority = first === side;
  if (plan.battleStarted) {
    // 时点一览 §4（L77-78）：获得先手权≠先出手；若先手方未实际出手，则双方均不满足先/后出手（movedFirst = null）。
    const movedFirst = plan.acted?.[first] ? hasFirstPriority : null;
    return {move: plan.moves[1 - side] ?? null, movedFirst, hasFirstPriority};
  }
  return {move: plan.moves[1 - side] ?? null, movedFirst: hasFirstPriority, hasFirstPriority};
}
function foeMoveOf(state, fighter, knownSide) {
  const plan = turnPlans.get(state);
  if (!plan) return null;
  const side = knownSide >= 0 ? knownSide : state.fighters.indexOf(fighter);
  if (side < 0) return null;
  return plan.moves[1 - side] ?? null;
}

/**
 * 消除回合类效果 on one fighter. Effects are stored on the fighter they are bound to (see grantTurn), so this removes
 * every clearable 回合类 effect bound to it: legacy 'round' and 'turn' kinds, timed or delayed. Count-based effects
 * (次数类: countBased) and trait / soul / equipment effects (origin) are never removed.
 */
const isClearableRound = (e, force = false) => (e.kind === 'round' || e.kind === 'turn' || (e.kind === 'pending' && e.spec?.clearableRound)) && !e.countBased && !e.origin && (force || !e.spec?.ignoreClearFoeRound);
// Timed grants kept as fighter counters (grantAttackImmune / grantMustCrit with turns). Only skill effects set them.
const ROUND_COUNTER_FIELDS = ['attackImmuneTurns', 'attackDamageImmuneTurns', 'mustCritTurns'];
function isActionImmobilized(fighter) {
  return (fighter?.effects || []).some(e => {
    if (e.delay || !(e.turns == null || e.turns > 0)) return false;
    if (e.spec?.op === 'immobilize') return true;
    if (e.spec?.op === 'immobilizeIfStatus') {
      const sid = e.spec.statusId;
      return sid != null && (fighter.statuses || []).some(s => s.id === sid && (s.turns == null || s.turns > 0));
    }
    return false;
  });
}

function syncShenhunStatusFlags(state) {
  if (!state?.fighters) return;
  const offBlocked = isOffFieldTargetBlocked(state);
  for (let idx = 0; idx < 2; idx++) {
    if (state.fighters[idx]) {
      const sh = !offBlocked && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: idx, channel: 'status' });
      state.fighters[idx]._shenhunIgnoreStatus = sh && !queryRuleAny(RULE_CHANNELS.OFF_FIELD_INTERCEPT, { state, sourceSide: idx, targetSide: idx });
    }
  }
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'sync', state });
}

export function clearRoundEffects(fighter, {force = false, onClear = null} = {}) {
  if (!force && hasRoundProtect(fighter)) return {cleared: 0, blocked: true, removed: []};
  const removed = fighter.effects.filter(e => isClearableRound(e, force));
  fighter.effects = fighter.effects.filter(e => !isClearableRound(e, force));
  let counters = 0;
  for (const field of ROUND_COUNTER_FIELDS) {
    if (fighter[field] > 0) { fighter[field] = 0; counters++; }
  }
  const cleared = removed.length + counters;
  if (cleared > 0) {
    for (const e of removed) {
      if ((e.spec?.op === 'onRoundClearedStatus' || e.spec?.op === 'onRoundClearedDisableFoeAtk') && onClear) {
        onClear(e);
        continue;
      }
      if (e.spec?.op !== 'onRoundClearedReduceAtk') continue;
      fighter.effects.push({
        id: e.id,
        kind: 'turn',
        turns: e.spec.turns,
        delay: 1,
        origin: 'triggered',
        spec: {op: 'outgoingMul', a: Math.max(0, 1 - e.spec.pct / 100), actsOn: 'foe', attacksOnly: true, extra: true},
      });
    }
  }
  return {cleared, blocked: false, removed};
}

export function tickRoundEffects(fighters, log) {
  for (const fighter of fighters) {
    if (fighter.hp != null && fighter.hp <= 0) continue;
    const next = [];
    for (const effect of fighter.effects) {
      if (effect.kind === 'turn') {
        if (effect.delay || effect.turns == null) { next.push(effect); continue; }
        const turns = effect.turns - 1;
        // Caster-held foe auras (spec.actsOn 'foe') are named after the foe they act on.
        const owner = (effect.spec?.actsOn === 'foe' ? fighters.find(f => f !== fighter) : fighter) ?? fighter;
        if (turns <= 0) {
          if (effect.spec?.op === 'moonNight') clearStatus(fighter, 27);
          // 2067 (净世新生): 3 回合自然结束时恢复全技能 PP 与全部体力（被断回合或下场则不触发）
          if (effect.spec?.op === 'evade' && (effect.spec.endPp > 0 || effect.spec.endHealFrac > 0) && fighter.hp > 0) {
            if (effect.spec.endPp > 0) {
              for (const sl of fighter.moves || []) {
                const cap = sl.maxPp ?? sl.pp;
                if (cap > 0) sl.pp = Math.min(cap, sl.pp + effect.spec.endPp);
              }
            }
            if (effect.spec.endHealFrac > 0) {
              const before = fighter.hp;
              fighter.hp = Math.min(fighter.maxHp, fighter.hp + Math.floor(fighter.maxHp / effect.spec.endHealFrac));
              const g = fighter.hp - before;
              log(`${fighter.name} 复苏倒计时结束，恢复 ${g} 点体力与全部技能 PP`);
            }
          }
          log(`${owner.name} 的${turnEffectLabel(effect.id)}结束`);
        } else next.push({...effect, turns});
        continue;
      }
      if (effect.kind !== 'round' || effect.turns == null) { next.push(effect); continue; }
      const turns = effect.turns - 1;
      if (turns <= 0) log(`${fighter.name} 的${ROUND_EFFECT_LABEL[effect.id] || `效果${effect.id}`}结束`);
      else next.push({...effect, turns});
    }
    fighter.effects = next;
  }
}

function ensureGuardFields(fighter) {
  if (fighter.shield == null) resetShield(fighter);
  if (fighter.barrier == null) fighter.barrier = 0;
  if (fighter.attackImmuneHits == null) fighter.attackImmuneHits = 0;
  if (fighter.attackImmuneTurns == null) fighter.attackImmuneTurns = 0;
  if (fighter.attackDamageImmuneHits == null) fighter.attackDamageImmuneHits = 0;
  if (fighter.attackDamageImmuneTurns == null) fighter.attackDamageImmuneTurns = 0;
  if (fighter.mustCritHits == null) fighter.mustCritHits = 0;
  if (fighter.mustCritTurns == null) fighter.mustCritTurns = 0;
}

export function addShield(fighter, amount, log) {
  ensureGuardFields(fighter);
  syncGuardSources(fighter, 'shield');
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter })) {
    log?.(`${fighter.name} 受蚀砚之泪影响，无法获得护盾`);
    return 0;
  }
  const gained = Math.max(0, Math.floor(amount));
  fighter.shield += gained;
  log(`${fighter.name} 获得 ${gained} 点护盾（当前 ${fighter.shield}）`);
  return gained;
}

export function addBarrier(fighter, amount, log) {
  ensureGuardFields(fighter);
  syncGuardSources(fighter, 'barrier');
  const gained = Math.max(0, Math.floor(amount));
  fighter.barrier += gained;
  log(`${fighter.name} 获得 ${gained} 点护罩（当前 ${fighter.barrier}）`);
  return gained;
}

export function procBarrierBreakAuras(fighter, foe, log) {
  if (!fighter?.effects?.length) return false;
  let fired = false;
  // 2122 (琼林落英): 护罩消失时恢复自身全部技能 PP
  const ppAuras = fighter.effects.filter(e => !e.delay && e.spec?.op === 'barrierBreakPp');
  if (ppAuras.length && fighter.hp > 0) {
    fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'barrierBreakPp');
    for (const fx of ppAuras) {
      const addPp = fx.spec.pp ?? 5;
      for (const sl of fighter.moves || []) {
        const cap = sl.maxPp ?? sl.pp;
        if (cap > 0) sl.pp = Math.min(cap, sl.pp + addPp);
      }
      log?.(`${fighter.name} 的护罩消失，所有技能 PP 恢复 ${addPp} 点`);
      fired = true;
    }
  }
  if (!foe || foe.hp <= 0) return fired;
  const matching = fighter.effects.filter(e => !e.delay && e.spec?.op === 'onBarrierBreakBlock');
  if (!matching.length) return fired;
  fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'onBarrierBreakBlock');
  for (const fx of matching) {
    fighter.effects.push({
      id: fx.id, kind: 'turn', turns: null, hits: fx.spec.hits, shield: null, bind: 'self',
      spec: {op: 'blockAttack', actsOn: 'foe'},
    });
    log?.(`${fighter.name} 的护罩消失，${foe.name} 下 ${fx.spec.hits} 次攻击技能无效`);
  }
  return true;
}

export function clearShieldBarrier(fighter, log, label = '护盾与护罩') {
  ensureGuardFields(fighter);
  const had = fighter.shield > 0 || fighter.barrier > 0;
  const cleared = {shield: fighter.shield, barrier: fighter.barrier};
  fighter.shieldLostThisRound = (fighter.shieldLostThisRound ?? 0) + cleared.shield;
  fighter.barrierLostThisRound = (fighter.barrierLostThisRound ?? 0) + cleared.barrier;
  resetShield(fighter);
  fighter.barrier = 0;
  if (had) log(`${fighter.name} 的${label}被消除（护盾 ${cleared.shield} / 护罩 ${cleared.barrier}）`);
  else log(`${fighter.name} 没有可消除的护盾或护罩`);
  return cleared;
}

export function grantAttackImmune(fighter, {hits = 0, turns = 0} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.attackImmuneHits += hits;
    log(`${fighter.name} 获得免疫攻击（剩余 ${fighter.attackImmuneHits} 次）`);
  }
  if (turns > 0) {
    fighter.attackImmuneTurns = Math.max(fighter.attackImmuneTurns, turns);
    log(`${fighter.name} 获得免疫攻击（剩余 ${fighter.attackImmuneTurns} 回合）`);
  }
}

export function grantAttackDamageImmune(fighter, {hits = 0, turns = 0} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.attackDamageImmuneHits += hits;
    log(`${fighter.name} 获得免疫攻击伤害（剩余 ${fighter.attackDamageImmuneHits} 次）`);
  }
  if (turns > 0) {
    fighter.attackDamageImmuneTurns = Math.max(fighter.attackDamageImmuneTurns, turns);
    log(`${fighter.name} 获得免疫攻击伤害（剩余 ${fighter.attackDamageImmuneTurns} 回合）`);
  }
}

// `next: true` means "下 N 回合": the timer ticks at the end of the applying round, so N + 1 is
// stored to cover the N following rounds. Effects 58 and 1220 use it too.
export function grantMustCrit(fighter, {hits = 0, turns = 0, next = false} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.mustCritHits += hits;
    log(`${fighter.name} 下 ${fighter.mustCritHits} 次攻击必定致命一击`);
  }
  if (turns > 0) {
    fighter.mustCritTurns = Math.max(fighter.mustCritTurns, next ? turns + 1 : turns);
    log(`${fighter.name} 下 ${next ? fighter.mustCritTurns - 1 : fighter.mustCritTurns} 回合攻击必定致命一击`);
  }
}

function consumeAttackImmune(target, log) {
  ensureGuardFields(target);
  if (target.attackImmuneHits > 0) {
    target.attackImmuneHits -= 1;
    log(`${target.name} 免疫了一次攻击（剩余 ${target.attackImmuneHits} 次）`);
    return true;
  }
  if (target.attackImmuneTurns > 0) {
    log(`${target.name} 免疫攻击生效`);
    return true;
  }
  return false;
}

function consumeAttackDamageImmune(target, log) {
  ensureGuardFields(target);
  if (target.attackDamageImmuneHits > 0) {
    target.attackDamageImmuneHits -= 1;
    log(`${target.name} 免疫了本次攻击伤害（剩余 ${target.attackDamageImmuneHits} 次）`);
    return true;
  }
  if (target.attackDamageImmuneTurns > 0) {
    log(`${target.name} 免疫攻击伤害生效`);
    return true;
  }
  return false;
}

// Untracked grants are spent first. A later grant must not restore spent source points.
function syncGuardSources(fighter, field) {
  for (const id of [1973, 2245]) {
    const rec = fighter.traitState?.[`guardSource:${id}:${field}`];
    if (rec) rec.n = Math.min(rec.n, fighter[field] ?? 0);
  }
}

function absorbResource(target, field, amount, label, log) {
  ensureGuardFields(target);
  if (target[field] <= 0 || amount <= 0) return amount;
  const absorbed = Math.min(target[field], amount);
  target[field] -= absorbed;
  if (field === 'shield') target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + absorbed;
  else if (field === 'barrier') target.barrierLostThisRound = (target.barrierLostThisRound ?? 0) + absorbed;
  log(`${target.name} 的${label}吸收 ${absorbed} 点（剩余 ${target[field]}）`);
  return amount - absorbed;
}

export function tickGuardTimers(fighters, log) {
  for (const fighter of fighters) {
    if (fighter.hp != null && fighter.hp <= 0) continue;
    ensureGuardFields(fighter);
    const timers = [
      ['attackImmuneTurns', '免疫攻击'],
      ['attackDamageImmuneTurns', '免疫攻击伤害'],
      ['mustCritTurns', '必定致命一击'],
    ];
    for (const [key, label] of timers) {
      if (fighter[key] <= 0) continue;
      fighter[key] -= 1;
      if (fighter[key] <= 0) log(`${fighter.name} 的${label}结束`);
    }
  }
}

/**
 * 致命一击率：攻击技能基础 1/16；CritRate>0 时按 CritRate/16（字段即致命值）。
 * 效果 1315 取 max(基础, 百分比)；58/1204 的必定暴击另走 mustCrit。
 * 暴击抗性不在这里：暴击伤害结算时由 applyCritDamage 按防守方 critResist（0–100）削减整段伤害。
 */
export function critChance(move, effects = []) {
  if (![1, 2].includes(move.Category)) return 0;
  const fromEffect = skillCritChance(effects);
  const baseUnits = Number(move.CritRate);
  const units = Number.isFinite(baseUnits) && baseUnits > 0 ? baseUnits : 1;
  const base = units / 16;
  if (fromEffect == null) return base;
  return Math.max(base, fromEffect);
}

export function hasMustCrit(fighter, state = null, side = -1) {
  ensureGuardFields(fighter);
  if (fighter.mustCritHits > 0 || fighter.mustCritTurns > 0) return true;
  const s = side >= 0 ? side : (state?.fighters?.indexOf(fighter) ?? -1);
  return s >= 0 && (state?.sideState?.[s]?.mustCritHits ?? 0) > 0;
}

export function takeMustCrit(fighter, state = null, side = -1) {
  ensureGuardFields(fighter);
  if (fighter.mustCritHits > 0) {
    fighter.mustCritHits -= 1;
    return true;
  }
  const s = side >= 0 ? side : (state?.fighters?.indexOf(fighter) ?? -1);
  const ss = s >= 0 ? state?.sideState?.[s] : null;
  if ((ss?.mustCritHits ?? 0) > 0) {
    ss.mustCritHits -= 1;
    return true;
  }
  return fighter.mustCritTurns > 0;
}

export function applyCritDefenseBreak(target, moveCategory, log) {
  if (moveCategory === 1 && target.stages.def > 0) {
    setStage(target, 'def', 0);
    log(`${target.name} 因致命一击，防御强化被清除`);
  } else if (moveCategory === 2 && target.stages.spDef > 0) {
    setStage(target, 'spDef', 0);
    log(`${target.name} 因致命一击，特防强化被清除`);
  }
}

/** BLOCK guards: 攻击免疫 / 46 次数抵挡 / 攻击伤害免疫。 */
export function applyBlockGuards(target, amount, log, options = {}) {
  ensureGuardFields(target);
  let dealt = Math.max(0, Math.floor(amount));
  const hasAtkImm = target.attackImmuneHits > 0 || target.attackImmuneTurns > 0;
  const tryBreakAtkImm = () => queryRuleAny(RULE_CHANNELS.TRY_BREAK_ATTACK_IMMUNITY, { target, attacker: options.attacker, log });
  if (dealt > 0 && !options.ignoreAttackImmune && hasAtkImm) {
    if (tryBreakAtkImm()) {
      if (target.attackImmuneHits > 0) target.attackImmuneHits -= 1;
    } else if (consumeAttackImmune(target, log)) {
      return 0;
    }
  }
  if (dealt > 0 && !options.ignoreAttackImmune && checkImmuneAttackIfAnyStatDown(target, options.attacker, log)) {
    if (!tryBreakAtkImm()) return 0;
  }
  // 4258 执行者偷取攻击免疫 (2139) / 4921 临世圣歌 (2226) 等 spec.op === 'immuneAttack'
  if (dealt > 0 && !options.ignoreAttackImmune) {
    const fxImm = (target.effects || []).find(
      e => !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'immuneAttack'
    );
    if (fxImm) {
      if (fxImm.hits != null) {
        fxImm.hits -= 1;
        if (fxImm.hits <= 0) target.effects = target.effects.filter(e => e !== fxImm);
      }
      if (!tryBreakAtkImm()) {
        log(`${target.name} 免疫了本次攻击伤害`);
        return 0;
      }
    }
  }
  // Effect 1784 (伽玛星魂 二律背反): 通用挡非暴击伤 ×1（可被穿盔）
  if (dealt > 0 && !options.ignoreAttackImmune && !options.critHit) {
    const ncGuard = (target.effects || []).find(
      e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'nonCritBlock' && (e.hits == null || e.hits > 0)
    );
    if (ncGuard) {
      if (ncGuard.hits != null) {
        ncGuard.hits -= 1;
        if (ncGuard.hits <= 0) target.effects = target.effects.filter(e => e !== ncGuard);
      } else {
        target.effects = target.effects.filter(e => e !== ncGuard);
      }
      if (!tryBreakAtkImm()) {
        log(`${target.name} 免疫了本次非致命一击攻击伤害`);
        return 0;
      }
    }
  }
  const hitGuard = target.effects.find(e => e.id === 46 && e.hits > 0);
  if (hitGuard && dealt > 0 && !options.ignoreAttackImmune) {
    hitGuard.hits -= 1;
    if (hitGuard.hits <= 0) target.effects = target.effects.filter(e => e !== hitGuard);
    if (!tryBreakAtkImm()) {
      log(`${target.name} 抵挡了一次攻击（剩余 ${hitGuard.hits} 次）`);
      return 0;
    }
  }
  if (dealt > 0 && !options.ignoreAttackImmune && consumeAttackDamageImmune(target, log)) return 0;
  return dealt;
}

/** FINAL_CORRECT shields: 49 点数抵挡 → 资源护盾（1568 / 2079 无视资源护盾）。 */
export function applyShieldGuards(target, amount, log, options = {}) {
  ensureGuardFields(target);
  let dealt = Math.max(0, Math.floor(amount));
  const pointGuard = target.effects.find(e => e.id === 49 && e.shield > 0);
  if (pointGuard && dealt > 0) {
    const absorbed = Math.min(pointGuard.shield, dealt);
    pointGuard.shield -= absorbed;
    dealt -= absorbed;
    log(`${target.name} 的伤害护盾吸收 ${absorbed} 点（剩余 ${pointGuard.shield}）`);
    if (pointGuard.shield <= 0) target.effects = target.effects.filter(e => e !== pointGuard);
  }
  const fengxie = options.fengxieLayers ?? 0;
  if (options.ignoreShield || queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter: target })) {
    if (fengxie > 0 && target.shield > 0 && target.hp > 0) {
      const bonusHeal = Math.floor(target.shield * 0.4 * fengxie);
      if (bonusHeal > 0) {
        const g = restore(target, bonusHeal);
        log(`${target.name} 护盾被无视，封邪之嶂（${fengxie} 层）恢复 ${g} 点体力`);
      }
    }
    return dealt;
  }
  if (fengxie > 0 && target.shield > 0 && dealt > 0) {
    // 封邪之嶂：己方其他精灵护盾提升 10%×层数 承伤量
    const effShield = Math.floor(target.shield * (1 + 0.1 * fengxie));
    const absorbedEff = Math.min(effShield, dealt);
    const shieldSpent = Math.min(target.shield, Math.ceil(absorbedEff / (1 + 0.1 * fengxie)));
    target.shield -= shieldSpent;
    target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + shieldSpent;
    dealt -= absorbedEff;
    log(`${target.name} 的护盾（封邪之嶂增幅）吸收 ${absorbedEff} 点伤害（剩余护盾 ${target.shield}）`);
    return dealt;
  }
  dealt = absorbResource(target, 'shield', dealt, '护盾', log);
  return dealt;
}

// 红伤管线兼容入口（供单独测试直接调用）：44/50/41 减半 -> BLOCK -> 49 -> 护盾。
// options.ignoreShield：效果 1568 / 2079 无视护盾（仍受 49 与免疫影响）。
export function applyIncomingAttack(target, amount, moveCategory, log, options = {}) {
  let dealt = Math.max(0, Math.floor(amount));
  if (dealt > 0) {
    const mul = halvingMultiplier(target, moveCategory, options.moveType, options.types, log);
    if (mul !== 1) dealt = Math.floor(dealt * mul);
  }
  dealt = applyBlockGuards(target, dealt, log, options);
  return applyShieldGuards(target, dealt, log, options);
}

/**
 * 粉伤独立助手（供单测直接调用）：支持可选抗性 channel 与 RuleCenter，
 * 严格按 抗性 → 免疫 → 免减 → 增粉 → 锁粉 → 护罩 结算。
 * 局内完整粉伤管线由 `createBattleDamageSystem` (`damageDetailed`) 统一执行。
 */
export function applyPinkDamage(target, amount, log, {ignoreImmunity = false, channel = null, ignoreResistance = false, state = null, source = null, fSide = -1} = {}) {
  ensureGuardFields(target);
  let cur = Math.max(0, Math.floor(amount));
  if (cur <= 0) return 0;
  const resolvedSide = fSide >= 0 ? fSide : (state?.fighters ? state.fighters.indexOf(target) : -1);
  if (!ignoreResistance && (channel === 'fixed' || channel === 'percent')) {
    if (queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, {fighter: target, source, channel, state, fSide: resolvedSide, meta: {channel, source}, log})) {
      return 0;
    }
    cur = applyDamageResistance(target, cur, channel);
    if (cur <= 0) return 0;
  }
  if (!ignoreImmunity) {
    if ((channel === 'fixed' || channel === 'percent') && queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, {fighter: target, source, channel, state, fSide: resolvedSide, log})) {
      return 0;
    }
    if (hasImmuneReflectPink(target)) return cur;
    if (hasImmunePink(target)) {
      log?.(`${target.name} 免疫了本次粉伤伤害`);
      return 0;
    }
  }
  let adjusted = incomingAdjust(target, {kind: 'pink', amount: cur, log, ignoreImmunity});
  if (adjusted > 0 && (channel === 'fixed' || channel === 'percent')) {
    adjusted = applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, {fighter: target, source, channel, state, fSide: resolvedSide, benchBypass: ignoreImmunity}, adjusted);
    adjusted = applyRuleMultipliers(RULE_CHANNELS.PINK_OUTGOING_SCALE, {source, fighter: target, channel, state}, adjusted);
  }
  let reduced = adjusted;
  if (!ignoreImmunity && reduced > 0) {
    const capRes = queryRuleFirst(RULE_CHANNELS.PINK_SHIELD_CAP, { fighter: target, amount: reduced, log });
    if (typeof capRes === 'number' && Number.isFinite(capRes)) reduced = capRes;
  }
  return absorbResource(target, 'barrier', reduced, '护罩', log);
}

/** Active stepBattle state stack (for module-level hooks that do not receive `state`) & WeakMap delegate to the live `damageDetailed`. */
const activeStepStates = [];
const ACTIVE_STEP_DAMAGE = new WeakMap();

/**
 * Unified non-attack damage resolver (fixed / percent / trueDamage / attribute / direct).
 * Single source of truth shared by `stepBattle` and out-of-closure callers (e.g. switch-in 2481, status-immunity drain 2059).
 */
function createBattleDamageSystem(state, log, data = null, {
  loseHp = null,
  soulSurvive = null,
  getActiveActor = () => -1,
  onQiaoXuanyuanExecute = null,
} = {}) {
  const fs = state?.fighters ?? [];
  const emitLog = typeof log === 'function' ? log : noopLog;
  const loseHpFn = loseHp ?? ((f, amt) => {
    const actual = hurt(f, amt);
    if (actual > 0 && state && f.traits?.length) {
      f.hpLostRound = state.round;
      const prev = f.roundDmg?.r === state.round ? f.roundDmg.n : 0;
      f.roundDmg = {r: state.round, n: prev + actual};
    }
    return actual;
  });

  function damageDetailed(f, n, meta) {
    const m = meta || {};
    let channel = m.channel ?? 'direct';
    const rawDamage = Math.max(0, Math.floor(n ?? 0));
    let amount = n;
    let preShieldAmount = rawDamage;
    let barrierAbsorbed = 0;
    if (isBlockedOffFieldToOnField(state, m.source, f)) {
      return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'off_field_blocked'});
    }
    const fSide = fs.indexOf(f);
    // 敌向粉伤公共前置规则（统一沉入内核，避免直调 ctx.damage({channel}) 绕过）：
    //   1. 臣服状态禁止造成固定/百分比伤害；
    //   2. 神灵系（type 223 + counter:shentu）固定/百分比伤害转为真实伤害。
    const isEnemyPink = !m.extraAction && (channel === 'fixed' || channel === 'percent') && Boolean(m.source) && m.source !== f;
    if (isEnemyPink && hasSubjugated(m.source)) {
      emitLog(`${m.source.name} 处于臣服状态，无法造成固定/百分比伤害`);
      return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'subjugated'});
    }
    if (isEnemyPink && m.source.type === 223 && (m.source.traitState?.['counter:shentu']?.n ?? 0) > 0) {
      channel = 'trueDamage';
    }
    const isPink = channel === 'fixed' || channel === 'percent';
    if (isPink && fSide >= 0 && !m.ignoreImmunity && state?.sideState?.[fSide]?.armorPinkUntil >= state?.round) {
      return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'armor_pink'});
    }
    const srcSide = m.source ? fs.indexOf(m.source) : (fSide >= 0 ? 1 - fSide : -1);
    const shenhunBypass = isPink && Boolean(m.source) && m.source !== f
      && srcSide >= 0 && state && !isOffFieldTargetBlocked(state)
      && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: srcSide, channel });
    const benchBypass = isPink && Boolean(m.source) && m.source !== f
      && (Boolean(m.ignoreImmunity) || shenhunBypass);
    if (fSide >= 0 && (state?.sideState?.[fSide]?.foeNoDmgStatusTurns ?? 0) > 0 && m.source === fs[1 - fSide]) {
      return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'foe_no_dmg'});
    }
    if (isPink) {
      amount = Math.max(0, Math.floor(amount));
      if (amount <= 0) {
        return createDamageResult({channel, rawDamage: 0, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, reason: 'zero'});
      }
      // ── 粉伤独立管线（官方顺序）：抗性 → 免疫 → 免减 → 增粉 → 锁粉 → 护罩 ──
      // 1. 抗性免减 (RESIST)
      if (!shenhunBypass && !m.ignoreResistance) {
        if (queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, {fighter: f, source: m.source ?? null, channel, state, fSide, meta: m, log: emitLog})) {
          return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, resisted: true, reason: 'resisted'});
        }
        amount = applyDamageResistance(f, amount, channel);
      }
      if (amount <= 0) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, resisted: true, reason: 'resisted'});
      }
      // 2. 免疫粉伤 / 免疫并反弹 (IMMUNE)
      if (!benchBypass && queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, {fighter: f, source: m.source ?? null, channel, state, fSide, meta: m, log: emitLog})) {
        runRuleHooks(RULE_CHANNELS.ON_DAMAGE_IMMUNED, { state, fighter: f, attacker: m.source ?? null, channel, amount, damage, meta: m, log: emitLog });
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'immune'});
      }
      if (!benchBypass && handleImmunePinkOrReflect(f, amount, m, damage, null, emitLog)) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'immune'});
      }
      // 3. 百分比免减 (REDUCE_EXTRA：技能/状态/装备/魂印乘算连乘)
      amount = incomingAdjust(f, {kind: 'pink', amount, log: emitLog, ignoreImmunity: benchBypass});
      if (amount <= 0) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'reduced_to_zero'});
      }
      if (m.source && (m.source.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'weiqie')) {
        amount = Math.floor(amount * 0.4); // 威怯：非真实伤害额外减少 60%
      }
      const yyRed = f.traitState?.['yingyi:pinkReduce'];
      if (state && yyRed?.a === 1 && yyRed.b === state.round && yyRed.n > 0) {
        amount = Math.floor((amount * (100 - yyRed.n)) / 100);
      }
      const dialGuard = f.traitState?.['star:dialGuard'];
      if (!benchBypass && dialGuard?.a === 1 && dialGuard.l > 0) {
        amount = Math.floor(amount * 0.01); // 天启星魂星盘转动：固/粉伤额外减少 99%
      }
      if (amount > 0) {
        amount = applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, {fighter: f, source: m.source ?? null, channel, state, fSide, benchBypass}, amount);
      }
      let modDamageCap = null;
      let modPrevented = false;
      if (f.traits?.length && amount > 0) {
        const foeF = fSide >= 0 ? fs[1 - fSide] : (m.source ?? fs[1 - Math.max(0, fs.indexOf(f))]);
        const mod = effectContext(state, emitLog, damage, f, foeF, {
          channel,
          source: m.source ?? null,
          damageAmount: n,
          incoming: amount,
          reflected: Boolean(m.reflected),
          ignoreImmunity: benchBypass,
        }, data);
        emit('modifyDamage', mod, f.traits);
        if (mod.incomingMul === 0) modPrevented = true;
        if (mod.incomingMul !== 1) amount = Math.max(0, Math.floor(amount * mod.incomingMul));
        if (mod.damageCap != null) modDamageCap = Math.max(0, Math.floor(mod.damageCap));
      }
      if (amount <= 0) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: modPrevented, reason: 'reduced_to_zero'});
      }
      // 4. 粉伤提升 (AMP：排在所有免减之后、锁粉与护罩之前)
      if (!m._pinkAmped) amount = applyPinkOutgoingAmp(m.source, amount);
      amount = applyRuleMultipliers(RULE_CHANNELS.PINK_OUTGOING_SCALE, {source: m.source ?? null, fighter: f, channel, state, meta: m}, amount);
      if (m.source && hasXingzhe(m.source)) {
        amount = Math.floor(amount * 1.3); // 星哲：增粉 30%（乘算）
      }
      // 5. 锁粉 / 上限 (CAP)
      if (!benchBypass && amount > 0) {
        const capRes = queryRuleFirst(RULE_CHANNELS.PINK_SHIELD_CAP, { fighter: f, amount, log: emitLog });
        if (typeof capRes === 'number' && Number.isFinite(capRes)) amount = capRes;
      }
      if (modDamageCap != null && amount > modDamageCap) {
        amount = modDamageCap;
      }
      preShieldAmount = amount;
      // 6. 护罩吸收 (HOOD：最后消费护罩，全额吸收则不落到本体；护罩吸收 ≠ 免疫粉伤)
      if (amount > 0 && !m.ignoreBarrier) {
        ensureGuardFields(f);
        const beforeB = f.barrier ?? 0;
        const beforeBarrierAmt = amount;
        amount = absorbResource(f, 'barrier', amount, '护罩', emitLog);
        barrierAbsorbed = Math.max(0, beforeBarrierAmt - amount);
        if (beforeB > 0 && f.barrier === 0 && fSide >= 0) {
          procBarrierBreakAuras(f, fs[1 - fSide], emitLog);
          if (state) emitBattleEvent(state, BATTLE_EVENTS.BARRIER_BROKEN, {target: f, foe: fs[1 - fSide], side: fSide});
        }
      }
      if (amount <= 0) {
        return createDamageResult({
          channel, rawDamage, preShieldAmount, dealtDamage: 0, hpLoss: 0, barrierAbsorbed,
          prevented: false, resisted: false, reason: barrierAbsorbed > 0 ? 'barrier_absorbed' : 'zero',
        });
      }
    }
    if (channel === 'attribute' && amount > 0 && m.source) {
      if (queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
        target: f, attacker: m.source, move: m.move ?? null, amount, channel: 'attribute', state,
        ignoreAttackImmune: Boolean(m.ignoreAttackImmune || m.ignoreDamageImmunity),
        log: emitLog,
      })) {
        amount = 0;
      }
    }
    if (channel === 'attribute' && amount > 0 && m.source) {
      const attrEff = state?.data && m.moveType != null ? effectiveness(m.moveType, f.type, state.data) : 1;
      const attrCapRes = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
        attacker: m.source,
        defender: f,
        move: m.move ?? null,
        channel: 'attribute',
        effectiveness: attrEff,
        ignoreDamageCap: Boolean(m.ignoreDamageCap),
        state,
        data: state?.data ?? data,
        healFn: (who, amt) => (state ? restoreWithTraits(state, who, amt) : restore(who, amt)),
        log: emitLog,
      }, amount);
      amount = attrCapRes.amount;
    }
    if (!isPink && f.traits?.length && n > 0) {
      const foeF = fSide >= 0 ? fs[1 - fSide] : (m.source ?? fs[1 - Math.max(0, fs.indexOf(f))]);
      const mod = effectContext(state, emitLog, damage, f, foeF, {
        channel: m.channel ?? null,
        source: m.source ?? null,
        damageAmount: n,
        incoming: amount,
        reflected: Boolean(m.reflected),
        ignoreImmunity: benchBypass,
        extraAction: Boolean(m.extraAction),
        nonSkillDamage: Boolean(m.nonSkillDamage),
      }, data);
      const beforeModAmt = amount;
      emit('modifyDamage', mod, f.traits);
      if (mod.incomingMul !== 1) amount = Math.max(0, Math.floor(amount * mod.incomingMul));
      if (mod.damageCap != null && amount > mod.damageCap) amount = Math.max(0, Math.floor(mod.damageCap));
      if (channel === 'attribute' && (mod.trackReducedDamage || mod.keerde60Track) && beforeModAmt > amount) {
        runRuleHooks(RULE_CHANNELS.ON_SKILL_DAMAGE_REDUCED, {
          defender: f, attacker: m.source ?? foeF, reducedAmount: beforeModAmt - amount, state, log: emitLog, random: () => battleRandom(state),
        });
      }
    }
    if (!isPink) preShieldAmount = Math.max(0, Math.floor(amount));
    const curActor = getActiveActor();
    if (amount > 0 && curActor >= 0 && f === fs[1 - curActor] && m.source === fs[curActor] && state) {
      const prevSkill = f.roundSkillDmg?.r === state.round ? f.roundSkillDmg.n : 0;
      f.roundSkillDmg = {r: state.round, n: prevSkill + Math.floor(amount)};
    }
    const hpBefore = f.hp;
    const spTreatAsLethal = queryRuleAny(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL, {
      fighter: f, source: m.source ?? null, channel, amount, state, meta: m,
    });
    const needsSurvive = Boolean(soulSurvive) && hpBefore > 0 && (
      queryRuleAny(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, {
        fighter: f, source: m.source ?? null, channel, amount, hpBefore, state, meta: m,
      })
      || (spTreatAsLethal && f.traits?.length)
    );
    let finalAmt = needsSurvive
      ? soulSurvive(f, m.source ?? fs[1 - Math.max(0, fSide)], amount, 0, null, Math.max(0, 1 - fSide), amount)
      : amount;
    const hpFloor = hpBefore > 0 && finalAmt > 0
      ? queryRuleMax(RULE_CHANNELS.HP_FLOOR, {
          fighter: f, source: m.source ?? null, channel, amount: finalAmt, hpBefore, state, meta: m,
        })
      : 0;
    if (hpFloor > 0 && hpBefore - finalAmt < hpFloor) {
      const keep = Math.min(hpFloor, hpBefore);
      finalAmt = Math.max(0, hpBefore - keep);
      emitLog(`${f.name} 触发锁血效果，体力最低保留 ${keep} 点`);
      if (state) emitBattleEvent(state, BATTLE_EVENTS.HP_FLOOR_TRIGGERED, {fighter: f, source: m.source ?? null, channel, floor: keep});
    }
    const survivedLethal = Boolean((needsSurvive || hpFloor > 0) && finalAmt < amount);
    const dealt = loseHpFn(f, finalAmt);
    if (dealt > 0 && channel === 'fixed' && state) {
      state.roundFixedDmg = (state.roundFixedDmg ?? 0) + dealt;
    }
    if (dealt > 0 && channel === 'trueDamage') {
      if (state) state.roundTrueDmg = (state.roundTrueDmg ?? 0) + dealt;
      if (state && !m._keerdeCounted) {
        const trueDmgCtx = fSide >= 0
          ? effectContext(state, emitLog, damage, f, fs[1 - fSide], { side: fSide }, data)
          : { state, log: emitLog, random: () => battleRandom(state), clearRound: t => clearRoundEffects(t) };
        if (runRuleHooks(RULE_CHANNELS.ON_TRUE_DAMAGE_TAKEN, {
          fighter: f, amount: dealt, state, log: emitLog, meta: m,
          side: fSide >= 0 ? fSide : undefined,
          foe: fSide >= 0 ? fs[1 - fSide] : (m.source ?? null),
          clearRound: t => clearRoundEffects(t),
          ctx: trueDmgCtx,
        })) {
          m._keerdeCounted = true;
        }
      }
    }
    if (dealt > 0 && channel === 'attribute' && f.hp > 0 && state && !m._inAfterDamage) {
      runRuleHooks(RULE_CHANNELS.ON_ATTRIBUTE_DAMAGE_TAKEN, {
        fighter: f, source: m.source ?? null, move: m.move ?? null, amount: dealt, state, log: emitLog, meta: m,
      });
    }
    if (dealt > 0 && f.hp > 0 && m.source && onQiaoXuanyuanExecute) {
      onQiaoXuanyuanExecute(m.source, f, dealt);
    }
    if (spTreatAsLethal && amount >= hpBefore && hpBefore > 0) {
      grantAttackImmune(m.source, {hits: 1}, emitLog);
    }
    // 砥砺 (id 31)：受到真实伤害后若本回合未执行过附加异常状态的效果则增加此伤害值 80% 的体力（不受减疗/封回血）
    if (dealt > 0 && f.hp > 0 && channel === 'trueDamage' && hasDili(f) && !(f.roundInflictIds?.length)) {
      const addHp = Math.floor(dealt * 0.8);
      if (addHp > 0) {
        const g = restore(f, addHp);
        if (g > 0) emitLog(`${f.name} 触发砥砺，增加 ${g} 点体力`);
      }
    }
    if (dealt > 0 && isPink && f.hp > 0 && f.traits?.length && !m._inAfterDamage) {
      const foeF = fSide >= 0 ? fs[1 - fSide] : (m.source ?? fs[1 - Math.max(0, fs.indexOf(f))]);
      const safeDmg = (t, a, meta = {}) => damage(t, a, {...meta, _inAfterDamage: true});
      const adCtx = effectContext(state, emitLog, safeDmg, f, foeF, {
        channel,
        source: m.source ?? null,
        dealt,
        damageAmount: dealt,
        incoming: amount,
      }, data);
      emit('afterDamage', adCtx, f.traits);
    }
    const dmgRes = createDamageResult({
      channel, rawDamage, preShieldAmount, dealtDamage: amount, hpLoss: dealt,
      barrierAbsorbed, survivedLethal,
      reason: dealt > 0 ? 'ok' : (survivedLethal ? 'survived_lethal' : 'zero'),
    });
    if (state) emitBattleEvent(state, BATTLE_EVENTS.DAMAGE_COMMITTED, {target: f, source: m.source ?? null, result: dmgRes});
    return dmgRes;
  }

  function damage(f, n, meta) {
    return damageDetailed(f, n, meta).hpLoss;
  }
  damage.detailed = damageDetailed;
  return {damage, damageDetailed};
}

registerStatusDrainHandler((fighter, source, rawDrain, channel, log) => {
  const st = activeStepStates[activeStepStates.length - 1] ?? null;
  const raw = Math.max(0, Math.floor(rawDrain ?? 0));
  let drained = 0;
  if (source && source !== fighter && source.hp > 0 && raw > 0) {
    const dmgFn = (st && ACTIVE_STEP_DAMAGE.get(st))
      ?? (st ? createBattleDamageSystem(st, log, st.data).damageDetailed : null);
    drained = dmgFn
      ? dmgFn(source, raw, {channel, source: fighter}).hpLoss
      : hurt(source, applyPinkDamage(source, raw, log, {channel, source: fighter}));
  }
  let gained = 0;
  if (fighter && fighter.hp > 0 && raw > 0) {
    gained = st ? restoreWithTraits(st, fighter, raw) : restore(fighter, raw);
  }
  return {drained, gained};
});

/** 真实伤害：无视护盾、护罩与攻击类免疫。 */
export function applyTrueDamage(_target, amount) {
  return Math.max(0, Math.floor(amount));
}

export function canApplyStageChange(fighter, delta) {
  if (delta >= 0) return true;
  if (fighter.effects.some(e => e.spec?.op === 'statDownImmune' && !e.delay && (e.turns == null || e.turns > 0))) return false;
  return !fighter.effects.some(e => e.id === 47 && e.turns > 0);
}

const _fighterTemplateCache = new WeakMap();

function getFighterTemplateCache(data) {
  let m = _fighterTemplateCache.get(data);
  if (!m) { m = new WeakMap(); _fighterTemplateCache.set(data, m); }
  return m;
}

function instantiateFighterFromTemplate(tpl) {
  const mLen = tpl.moves.length;
  const moves = new Array(mLen);
  for (let i = 0; i < mLen; i++) moves[i] = {...tpl.moves[i]};
  const out = {
    monsterId: tpl.monsterId,
    name: tpl.name,
    type: tpl.type,
    experimental: tpl.experimental,
    level: tpl.level,
    stats: {...tpl.stats},
    hp: tpl.hp,
    maxHp: tpl.maxHp,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    moves,
    effects: [],
    statuses: [],
    shield: 0,
    barrier: 0,
    attackImmuneHits: 0,
    attackImmuneTurns: 0,
    attackDamageImmuneHits: 0,
    attackDamageImmuneTurns: 0,
    mustCritHits: 0,
    mustCritTurns: 0,
    critResist: tpl.critResist,
    lastAttackTakenRound: null,
  };
  if (tpl.resistance !== undefined) out.resistance = tpl.resistance;
  if (tpl.characteristic !== undefined) out.characteristic = tpl.characteristic;
  if (tpl.soul !== undefined) out.soul = tpl.soul;
  if (tpl.traits !== undefined) out.traits = tpl.traits;
  if (tpl.highAtk !== undefined) out.highAtk = tpl.highAtk;
  if (tpl.equipment !== undefined) out.equipment = tpl.equipment;
  if (tpl.gender !== undefined) out.gender = tpl.gender;
  if (tpl.isAdv !== undefined) out.isAdv = tpl.isAdv;
  return out;
}

function fighter(config,data,mode) {
  const cacheable = Boolean(config && typeof config === 'object' && data && (data.moves?.length ?? 0) > 100 && !config.traits && !config.effectIconIds);
  if (cacheable) {
    const cMap = getFighterTemplateCache(data);
    const rec = cMap.get(config);
    if (
      rec
      && rec.mode === mode
      && rec.monsterId === config.monsterId
      && rec.level === config.level
      && rec.critResist === config.critResist
      && rec.stats === config.stats
      && rec.moveIds === config.moveIds
      && rec.equipment === config.equipment
      && rec.resistance === config.resistance
      && rec.soul === config.soul
      && rec.characteristic === config.characteristic
      && rec.gender === config.gender
      && rec.isAdv === config.isAdv
    ) {
      return instantiateFighterFromTemplate(rec.tpl);
    }
  }
  if(!isPlayableMonsterId(config.monsterId)) throw Error('仅支持序号 1–5000 的精灵（含圣灵谱尼与白名单 SP 形态）');
  const monster=getMonsterById(data, config.monsterId);
  if(!monster) throw Error('精灵不存在');
  const experimental=canUseExperimental(monster.ID,mode);
  if(!getTypeById(data, monster.Type)) throw Error('精灵属性未知');
  const equipped=resolveEquipment(config.equipment, data);
  const statsMonster = resolveAwakenedMonster(monster, {
    isAdv: config.isAdv,
    soulId: config.soul?.id,
    effectIconIds: config.effectIconIds,
    awakenDetails: data?.awakenDetails,
  });
  const stats=config.stats || defaultStats(statsMonster, equipped ? {equipment: config.equipment} : {});
  for(const key of ['hp','atk','def','spAtk','spDef','spd']) if(!Number.isInteger(stats[key]) || stats[key]<1 || stats[key]>100000) throw Error(`面板 ${key} 需为 1–100000 的整数`);
  const level=config.level ?? 100;
  if(!Number.isInteger(level)||level<1||level>100) throw Error('等级需为 1–100');
  const resistance=normalizeResistance(config.resistance);
  const critResist=config.critResist ?? resistance?.critPct ?? 0;
  if(!Number.isInteger(critResist)||critResist<0||critResist>100) throw Error('暴击抗性需为 0–100');
  if(!Array.isArray(config.moveIds)||![4,5].includes(config.moveIds.length)||new Set(config.moveIds).size!==config.moveIds.length) throw Error('每方需携带四个不同普通技能，可另加一个第五技能');
  const pools=getSkillPoolsCached(monster);
  let regCnt = 0, fifthCnt = 0, stoneCnt = 0;
  for (let i = 0; i < config.moveIds.length; i++) {
    const id = config.moveIds[i];
    if (isMoveStoneMoveId(id)) {
      if (i >= 4) throw Error('第五槽不能携带技能石');
      stoneCnt++;
      regCnt++;
    } else {
      if (pools.regularSet.has(id)) regCnt++;
      if (pools.fifthSet.has(id)) fifthCnt++;
    }
  }
  if (stoneCnt > 1) throw Error('单只精灵至多携带 1 颗技能石');
  if(regCnt!==4 || fifthCnt!==config.moveIds.length-4) throw Error('需选四个普通技能；第五槽只能携带该精灵的第五技能');
  if(equipped?.gems){
    const gemEntries = Object.keys(equipped.gems);
    if (gemEntries.length > 3) throw Error('单只精灵至多给 3 个普通技能装备刻印宝石');
    for(const moveIdStr of gemEntries){
      const moveId=Number(moveIdStr);
      if(!config.moveIds.includes(moveId)) throw Error(`宝石只能绑定到已携带的普通技能 (${moveId})`);
      if(pools.fifthSet.has(moveId)) throw Error(`第五技能不能装备刻印宝石 (${moveId})`);
    }
  }
  const learned=pools.learnedSet;
  const moves=config.moveIds.map(id=>{
    if(!isMoveStoneMoveId(id) && !learned.has(id)) throw Error(`${monster.DefName} 未列出技能 ${id}`);
    const move=getMoveById(data, id);
    if(!move) throw Error(`技能 ${id} 不存在`);
    if(!experimental){const check=support(move,data); if(!check.ok) throw Error(`${move.Name}：${check.reasons.join('；')}`);}
    if(!Number.isInteger(move.MaxPP)||move.MaxPP<0) throw Error('技能 PP 无效');
    const gem=equipped?.gems?.[id];
    return {id,pp:move.MaxPP,maxPp:move.MaxPP,_cat:Number(move.Category),fifth:pools.fifthSet.has(id),...(gem?{gemId:gem.id}:{})};
  });
  const characteristic = characteristicById(config.characteristic ?? config.equipment?.characteristic)?.id ?? null;
  const fighterState={
    monsterId:monster.ID,name:monster.DefName,type:monster.Type,experimental,level,stats:{...stats},
    hp:stats.hp,maxHp:stats.hp,stages:{atk:0,def:0,spAtk:0,spDef:0,accuracy:0,spd:0},moves,effects:[],statuses:[],
    shield:0,barrier:0,
    attackImmuneHits:0,attackImmuneTurns:0,attackDamageImmuneHits:0,attackDamageImmuneTurns:0,
    mustCritHits:0,mustCritTurns:0,critResist,lastAttackTakenRound:null,
    ...(resistance ? {resistance} : {}),
    ...(characteristic ? {characteristic} : {}),
  };
  let traits=null;
  let traitsFrozen=false;
  const soul=resolveSoul(config,data);
  let soulRulesFrozenRef = null;
  if(soul){
    const {rules,...metadata}=soul;
    fighterState.soul=immutable(metadata);
    if(rules){traits=rules; traitsFrozen=Object.isFrozen(rules); if(traitsFrozen) soulRulesFrozenRef=rules;}
  }
  let customTraits = false;
  if(Array.isArray(config.traits)&&config.traits.length){traits=structuredClone(config.traits);traitsFrozen=false;customTraits=true;}
  else if(config.effectIconIds?.length){
    if(!data.traitEffectMap) throw Error('特性映射缺失');
    const nodes=traitsForIcons(data.traitEffectMap,config.effectIconIds);
    if(nodes.length){traits=nodes;traitsFrozen=false;customTraits=true;}
  }
  if(equipped?.rules?.length){
    const equipKey = `${equipped.meta?.suit?.id ?? ''}|${equipped.meta?.goggles?.id ?? ''}|${equipped.meta?.title?.id ?? ''}`;
    if (!customTraits && (soulRulesFrozenRef || !traits) && equipKey !== '||') {
      const baseKey = soulRulesFrozenRef ?? EMPTY_TRAITS_KEY;
      let byEquip = _mergedTraitsCache.get(baseKey);
      if (!byEquip) { byEquip = new Map(); _mergedTraitsCache.set(baseKey, byEquip); }
      let merged = byEquip.get(equipKey);
      if (!merged) {
        const raw = [...(traits??[]), ...equipped.rules];
        validateTraits(raw);
        merged = immutable(structuredClone(raw));
        byEquip.set(equipKey, merged);
      }
      traits = merged;
      traitsFrozen = true;
    } else {
      traits=[...(traits??[]), ...equipped.rules];
      traitsFrozen=false;
    }
  }
  if(traits){
    if(!traitsFrozen){validateTraits(traits);fighterState.traits=immutable(structuredClone(traits));}
    else{fighterState.traits=traits;}
    if(fighterState.traits.some(n=>n.op==='highAttack'))fighterState.highAtk=true;
  }
  let panelStats=stats;
  if(traits?.some(n=>n.op==='speedBuildToHp')){
    const mintmarkId=config.mintmarkId!==undefined?config.mintmarkId:config.mintmarkOverride==='auto'||config.mintmarkOverride===undefined?undefined:config.mintmarkOverride==='none'?null:config.mintmarkOverride;
    const bonus=config.speedBuildHpBonus??speedBuildBonus(monster,{mode:config.useStatPreset===false?'plain':'pvp',level,mintmarkId,evs:config.evs,ev:config.ev});
    if(bonus>0){panelStats={...panelStats,hp:panelStats.hp+bonus};Object.assign(fighterState,{stats:{...panelStats},hp:panelStats.hp,maxHp:panelStats.hp});}
  }
  if(traits?.some(n=>n.op==='permanentStat'||n.op==='permanentStatPct')){ // batch 29 r2: percent panel bonus too
    // Soul panel bonus: 体力 goes into max HP and the starting HP together, since both come from the panel.
    const panel=applyPermanentStats(panelStats,traits);
    Object.assign(fighterState,{stats:panel,hp:panel.hp,maxHp:panel.hp});
  }
  if(equipped) fighterState.equipment=immutable(equipped.meta);
  if(config.gender!=null){
    if(!['male','female'].includes(config.gender)) throw Error('性别无效');
    fighterState.gender=config.gender;
  }
  if(config.isAdv!=null){
    if(config.isAdv!==0&&config.isAdv!==1) throw Error('isAdv 无效');
    fighterState.isAdv=config.isAdv;
  }
  if (cacheable) {
    getFighterTemplateCache(data).set(config, {
      mode,
      monsterId: config.monsterId,
      level: config.level,
      critResist: config.critResist,
      stats: config.stats,
      moveIds: config.moveIds,
      equipment: config.equipment,
      resistance: config.resistance,
      soul: config.soul,
      characteristic: config.characteristic,
      gender: config.gender,
      isAdv: config.isAdv,
      tpl: fighterState,
    });
    return instantiateFighterFromTemplate(fighterState);
  }
  return fighterState;
}
function immutable(value) {
  if(value && typeof value==='object' && !Object.isFrozen(value)) {
    for(const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}
export function isTeamBattle(state) {
  return Array.isArray(state?.teams) && !state?.duelOnly;
}
export function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}
export function canUseMoveSlot(fighter, slot) {
  if (!fighter || !slot || slot.locked) return false;
  if (slot.fifth) {
    if (blocksFifthSkill(fighter)) return false;
    const ts = fighter.traitState;
    if (ts && (ts['wuxin:fifthLocked']?.a === 1 || ts['zax:fifthLocked']?.a === 1)) return false;
  }
  if (slot.pp > 0 || slot.freePp) return true;
  // 雷伊觉醒 / 免 PP 规则通道（含 3311/3711/3740/4186/4661/4800/4950 等独立插件）
  if ((fighter.traitState?.['leiyi:awaken']?.l ?? 0) > 0) return true;
  if (fighter.type === 223 && slot.id === 38626) return true;
  if (queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter, slot })) return true;
  return false;
}
export function forceExpelFoe(state, foeSide, log) {
  if (!Array.isArray(state?.teams?.[foeSide])) {
    log?.('对手无替补精灵可驱逐');
    return false;
  }
  if (state.duelOnly) {
    log?.('单挑模式仅首发精灵出战，无法驱逐');
    return false;
  }
  const team = state.teams[foeSide];
  const cur = state.active[foeSide];
  const aliveSlots = [];
  for (let k = 0; k < team.length; k++) {
    if (k !== cur && team[k].hp > 0) aliveSlots.push(k);
  }
  if (!aliveSlots.length) return false;
  const pick = aliveSlots[Math.floor(battleRandom(state) * aliveSlots.length)];
  const outgoing = state.fighters[foeSide];
  const opp = state.fighters[1 - foeSide];
  ensureSideState(state, foeSide).lastOutSlot = cur;
  const expelReason = 'expel';
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, { state, side: foeSide, fighter: outgoing, reason: expelReason, log });
  const expelCtx = buildSwitchOutContext(state, foeSide, outgoing, opp, expelReason, log, state.data);
  resetFighterOnSwitchOut(outgoing, expelCtx);
  const incoming = team[pick];
  state.active[foeSide] = pick;
  state.fighters[foeSide] = incoming;
  incoming.turnsOnField = 0;
  incoming._switchedInRound = state.round ?? 0;
  ensureGuardFields(incoming);
  syncTeamCounts(state);
  applySideEntryHandoffs(state, foeSide, log);
  log?.(`${outgoing.name} 被驱逐下场，${incoming.name} 被迫登场`, {side: foeSide, switchSlot: pick, expelled: true});
  if (incoming.traits?.length) runEntry(state, [foeSide], state.round, []);
  return true;
}
function applySideEntryHandoffs(state, side, log) {
  const ss = state.sideState?.[side];
  const foeSs = state.sideState?.[1 - side];
  const f = state.fighters[side];
  if (!f) return;
  f._enteredBattle = true;
  const oppOnField = state.fighters?.[1 - side];
  if (oppOnField?.traitState?.glLockFoeStatusHit && oppOnField.traitState.glLockFoeStatusHitTarget == null) {
    oppOnField.traitState.glLockFoeStatusHitTarget = f.monsterId ?? f.name;
  }
  if (hasBattleRule(state, RULE_CHANNELS.ON_FIGHTER_ENTER_PRE)) {
    const preEntryDamage = ACTIVE_STEP_DAMAGE.get(state) ?? createBattleDamageSystem(state, log, state.data).damageDetailed;
    runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER_PRE, {
      state, side, fighter: f, foe: oppOnField ?? null, log,
      random: () => battleRandom(state),
      damagePink: (tgt, amt, ch, src) => preEntryDamage(tgt, amt, {channel: ch, source: src}).hpLoss,
      heal: (who, amt, opts) => restoreWithTraits(state, who, amt, opts),
      blocksStatus: (victim, id) => traitBlocks(victim, oppOnField, state, 'status', id),
    });
  }
  if (ss) {
    if (ss.nextShield > 0) { addShield(f, ss.nextShield, log); ss.nextShield = 0; }
    if (ss.nextBarrier > 0) { addBarrier(f, ss.nextBarrier, log); ss.nextBarrier = 0; }
    if (ss.nextHeal > 0) {
      const gained = restore(f, ss.nextHeal);
      if (gained > 0) log?.(`${f.name} 触发换宠支援，恢复 ${gained} 点体力`);
      ss.nextHeal = 0;
    }
    if (ss.nextFullHeal) {
      const gained = restore(f, f.maxHp);
      if (gained > 0) log?.(`${f.name} 触发「岳·命寻星叹」接力，恢复全部体力（+${gained}）`);
      ss.nextFullHeal = false;
    }
    if (ss.nextFullPp) {
      for (const sl of f.moves || []) {
        if (sl && sl.maxPp != null && sl.pp < sl.maxPp) sl.pp = sl.maxPp;
      }
      log?.(`${f.name} 触发「岳·命寻星叹」接力，恢复所有技能 PP`);
      ss.nextFullPp = false;
    }
    if ((ss.nextAllyReflectStatusTurns ?? 0) > 0) {
      f.effects.push({
        id: 2038, kind: 'turn', turns: ss.nextAllyReflectStatusTurns, hits: null, shield: null, bind: 'self',
        origin: 'soul', reflectStatus: true, spec: {op: 'reflectStatus'},
      });
      log?.(`${f.name} 触发「余晖」，${ss.nextAllyReflectStatusTurns} 回合内免疫并反弹异常状态`);
      ss.nextAllyReflectStatusTurns = 0;
    }
    if ((ss.nextAllyExtraResistPct ?? 0) > 0) {
      f.traitState ??= {};
      const prev = f.traitState['resist:extraPct']?.n ?? 0;
      f.traitState['resist:extraPct'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: prev + ss.nextAllyExtraResistPct};
      log?.(`${f.name} 获得「合奏·常昼大诰」遗愿，所有伤害抗性提升 ${ss.nextAllyExtraResistPct}%`);
      ss.nextAllyExtraResistPct = 0;
    }
    if (ss.nextMaxHpCutPct > 0) {
      const cut = Math.floor((f.maxHp * ss.nextMaxHpCutPct) / 100);
      f.maxHp = Math.max(1, f.maxHp - cut);
      f.hp = Math.min(f.hp, f.maxHp);
      log?.(`${f.name} 最大体力被削减 ${ss.nextMaxHpCutPct}%（-${cut}）`);
      ss.nextMaxHpCutPct = 0;
    }
    if (ss.nextFirstTurnNoPrio) {
      f.effects.push({id: 2017, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', spec: {op: 'priorityBlock'}});
      ss.nextFirstTurnNoPrio = false;
    }
    if (f._starConvertStatus !== undefined) f._starConvertStatus = null;
    if (ss.starKeeper?.active && ss.starKeeper.energy > 0) {
      f._starConvertStatus = 'all';
    } else if (ss.starKeeper?.recordedStatusId) {
      f._starConvertStatus = ss.starKeeper.recordedStatusId;
    }
    if (ss.nextEntryMaxHpCutFrac > 0) {
      const cut = Math.floor(f.maxHp / ss.nextEntryMaxHpCutFrac);
      f.maxHp = Math.max(1, f.maxHp - cut);
      f.hp = Math.min(f.hp, f.maxHp);
      log?.(`${f.name} 最大体力被削减 1/${ss.nextEntryMaxHpCutFrac}（-${cut}）`);
      ss.nextEntryMaxHpCutFrac = 0;
    }
    if (ss.pendingUranusPact > 0) {
      f.traitState ??= {};
      f.traitState['uranus:bloodPact'] = {k: 'counter', a: ss.pendingUranusPact, p: 0, l: state.round, b: 1, e: 0, n: 3};
      log?.(`${f.name} 获得 3 回合「神王血契」（面板速度基准 ${ss.pendingUranusPact}）`);
      ss.pendingUranusPact = 0;
    }
    if (ss.pendingUranusShield) {
      f.traitState ??= {};
      f.traitState['uranus:bloodShield'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: state.round, n: 1};
      log?.(`${f.name} 获得「神王血盾」`);
      ss.pendingUranusShield = false;
    }
    if (ss.nextAllyNegateFoeAtkHits > 0) {
      f.effects.push({id: 1212, kind: 'turn', turns: null, hits: ss.nextAllyNegateFoeAtkHits, shield: null, bind: 'self', spec: {op: 'blockAttack', actsOn: 'foe'}});
      ss.nextAllyNegateFoeAtkHits = 0;
    }
    if (ss.nextAllyExtraAmp?.turns > 0) {
      f.effects.push({
        id: 1212, kind: 'turn', turns: ss.nextAllyExtraAmp.turns, hits: null, shield: null, bind: 'self',
        spec: {op: 'outgoingMul', a: 1 + ss.nextAllyExtraAmp.pct / 100, attacksOnly: true, extra: true},
      });
      ss.nextAllyExtraAmp = null;
    }
  }
  const entryOpp = state.fighters?.[1 - side] ?? null;
  const entryDmgSys = createBattleDamageSystem(state, log, state.data);
  const entryHeal = (who, amt, opts) => restoreWithTraits(state, who, amt, opts);
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, {
    state, side, fighter: f, foe: entryOpp, log,
    random: () => battleRandom(state),
    clearRound: t => clearRoundEffects(t),
    damage: entryDmgSys.damage,
    heal: entryHeal,
    blocksStatus: (victim, id) => traitBlocks(victim, entryOpp, state, 'status', id),
    addShield: (who, n) => addShield(who, n, log),
    applyPink: (_who, n) => Math.max(0, Math.floor(n)),
  });
  applySpecEntryHandoffs(state, side, () => battleRandom(state), log);
  const entryCtx = entryOpp
    ? effectContext(state, log, entryDmgSys.damage, entryOpp, f, {side: 1 - side}, state.data)
    : null;
  if (foeSs?.foeNextNoEffect > 0) {
    f._nextMoveNoEffect = foeSs.foeNextNoEffect;
    foeSs.foeNextNoEffect = 0;
  }
  const mySs = state.sideState?.[side];
  if (mySs?.pendingEntryStatuses?.length && f.hp > 0) {
    const list = mySs.pendingEntryStatuses;
    mySs.pendingEntryStatuses = [];
    for (const sid of list) {
      if (!entryCtx?.blocksStatus?.(f, sid)) {
        applyStatus(f, sid, null, log, entryOpp, false, () => battleRandom(state));
      }
    }
  }
  if (mySs?.switchInStatusTrap && f.hp > 0) {
    const trap = mySs.switchInStatusTrap;
    if ((trap.turns ?? 0) > 0 && trap.statusId != null) {
      const ch = trap.chance ?? 100;
      if (ch >= 100 || battleRandom(state) * 100 < ch) {
        if (!entryCtx?.blocksStatus?.(f, trap.statusId)) {
          applyStatus(f, trap.statusId, null, log, entryOpp, false, () => battleRandom(state));
        }
      }
    }
  }
  if (Array.isArray(state.pendingNextEntryStatuses) && state.pendingNextEntryStatuses.length && f.hp > 0) {
    const remain = [];
    for (const item of state.pendingNextEntryStatuses) {
      if (item?.targetSide === side) {
        for (const sid of item.statusIds || []) {
          if (!entryCtx?.blocksStatus?.(f, sid)) {
            applyStatus(f, sid, null, log, entryOpp, false, () => battleRandom(state));
          }
        }
      } else {
        remain.push(item);
      }
    }
    state.pendingNextEntryStatuses = remain;
  }
  if ((mySs?.nextSwitchInPpLoss ?? 0) > 0 && f.hp > 0) {
    let left = mySs.nextSwitchInPpLoss;
    mySs.nextSwitchInPpLoss = 0;
    let totalLost = 0;
    while (left > 0) {
      const avail = (f.moves || []).filter(m => (m.pp ?? 0) > 0);
      if (!avail.length) break;
      const pick = avail[Math.floor(battleRandom(state) * avail.length)];
      pick.pp -= 1;
      left -= 1;
      totalLost += 1;
    }
    if (totalLost > 0) log?.(`${f.name} 登场被额外扣除随机 ${totalLost} 点技能 PP`);
  }
  if ((mySs?.huangguLeaveDmg ?? 0) > 0 && f.hp > 0) {
    const layers = mySs.huangguLeaveDmg;
    mySs.huangguLeaveDmg = 0;
    const perLayer = Math.max(90, Math.floor((f.maxHp ?? 0) * 0.09));
    const amt = perLayer * layers;
    if (amt > 0) {
      const dealt = entryDmgSys.damage(f, amt, {channel: 'fixed', source: entryOpp});
      log?.(`${f.name} 登场受到「荒古之慑」（${layers} 层）${dealt} 点固定伤害`);
    }
  }
  if (state.data) {
    runRuleHooks(RULE_CHANNELS.ON_FOE_ENTRY_REACTION, { state, foeSide: side, data: state.data, log, isInitial: false });
  }
}
export function isSwitchBlocked(fighter, state = null) {
  if (!fighter) return false;
  if (state && queryRuleAny(RULE_CHANNELS.BLOCKS_SWITCH, {fighter, state})) return true;
  const fIdx = state?.fighters ? state.fighters.indexOf(fighter) : -1;
  const foe = fIdx >= 0 ? state.fighters[1 - fIdx] : null;
  return (fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn !== 'foe')
    || (foe?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn === 'foe')
    || hasSwitchBlockStatus(fighter); // 17 = 瘫痪, 38(216) = 凝滞（无法主动切换）
}
export function legalSwitchSlots(state, side, {forced = false} = {}) {
  // duelOnly keeps the 6-slot roster for bag/soul/team aura hooks, but only the leads fight.
  if (!Array.isArray(state?.teams?.[side]) || state.duelOnly) return [];
  const team = state.teams[side];
  const act = state.active?.[side] ?? 0;
  if (!forced && isSwitchBlocked(team[act], state)) return [];
  const slots = [];
  for (let k = 0; k < team.length; k++) {
    if (k !== act && team[k].hp > 0 && (forced || !queryRuleAny(RULE_CHANNELS.BLOCKS_BENCH_SLOT_SWITCH, { state, side, slot: k }))) slots.push(k);
  }
  return slots;
}
export function syncTeamCounts(state) {
  if (!Array.isArray(state?.teams)) return;
  for (let side = 0; side < 2; side++) {
    const team = state.teams[side];
    let alive = 0;
    for (const f of team) if (!f.vanished && f.hp > 0) alive++;
    const dead = team.filter(f => !f.vanished && f.hp <= 0).length;
    for (const f of team) {
      f.teamAlive = alive;
      f.teamDead = dead;
    }
  }
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'sync', state });
}
function buildSwitchOutContext(state, side, outgoing, foe, reason, log, data = null) {
  if (!outgoing || !foe) {
    return {
      state,
      side,
      foe,
      reason,
      log,
      random: () => battleRandom(state),
      clearRound: t => clearRoundEffects(t),
      clearShieldBarrier: t => clearShieldBarrier(t, log),
    };
  }
  const d = data ?? state?.data ?? null;
  const dmgSys = createBattleDamageSystem(state, log, d);
  const ctx = effectContext(state, log, dmgSys.damage, outgoing, foe, { side }, d);
  ctx.reason = reason;
  return ctx;
}

function resetFighterOnSwitchOut(f, switchCtx = null) {
  resetStages(f);
  resetStatuses(f);
  f.effects = (f.effects || []).filter(e => e.persistAcrossSwitch);
  resetShield(f);
  f.barrier = 0;
  f.attackImmuneHits = 0;
  f.attackImmuneTurns = 0;
  f.attackDamageImmuneHits = 0;
  f.attackDamageImmuneTurns = 0;
  f.mustCritHits = 0;
  f.mustCritTurns = 0;
  f.turnsOnField = 0;
  f.shieldLostLastRound = 0;
  f.shieldLostThisRound = 0;
  f.barrierLostLastRound = 0;
  f.barrierLostThisRound = 0;
  f.roundInflictIds = [];
  f._statusAttemptedThisRound = false;
  if (f.nextPriority !== undefined) f.nextPriority = undefined;
  if (f.lastAttackTaken !== undefined) f.lastAttackTaken = undefined;
  if (f.lastAttackStat !== undefined) f.lastAttackStat = undefined;
  if (f.previousAttackStat !== undefined) f.previousAttackStat = undefined;
  f.lastAttackTakenRound = null;
  if (f.roundSkillDmg !== undefined) f.roundSkillDmg = undefined;
  if (f.roundDmg !== undefined) f.roundDmg = undefined;
  if (f.roundAtkDealt !== undefined) f.roundAtkDealt = undefined;
  if (f.lastDamageDealt !== undefined) f.lastDamageDealt = undefined;
  if (f._tempDragonType && f.baseType != null) {
    revertFighterType(f);
  }
  runRegisteredOnLeave(f, switchCtx);
  if (switchCtx?.state) emitBattleEvent(switchCtx.state, BATTLE_EVENTS.SWITCH_OUT, { fighter: f, side: switchCtx.side ?? -1, foe: switchCtx.foe ?? null });
  if (switchCtx?.foe?.effects?.length) {
    switchCtx.foe.effects = switchCtx.foe.effects.filter(e => !e.spec?.boundToCaster);
  }
  if (f._shenhunIgnoreStatus !== undefined) f._shenhunIgnoreStatus = false;
  if (f.traitState) {
    if (f.traits?.length && switchCtx?.state) {
      emit('onSwitchOut', {
        self: f,
        foe: switchCtx.foe ?? null,
        state: switchCtx.state,
        side: switchCtx.side ?? -1,
        log: switchCtx.log ?? noopLog,
      }, f.traits);
    }
  }
}
function finalizeTeamPhase(state, log, checkRoundLimit = false) {
  syncTeamCounts(state);
  if (state.duelOnly) {
    // Single-battle rules on the two leads: bench members provide team/bag/soul synergy only.
    const [leadA, leadB] = state.fighters;
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
    if (leadA.hp <= 0 && leadB.hp <= 0) state.result = 'draw';
    else if (leadA.hp <= 0) state.result = 'B';
    else if (leadB.hp <= 0) state.result = 'A';
    else if (checkRoundLimit && state.round >= (state.maxRounds ?? 10)) state.result = 'draw';
    return;
  }
  const aliveCount0 = state.teams[0].filter(f => f.hp > 0).length;
  const aliveCount1 = state.teams[1].filter(f => f.hp > 0).length;
  const alive0 = aliveCount0 > 0;
  const alive1 = aliveCount1 > 0;
  if (!alive0 && !alive1) {
    state.result = 'draw';
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
  } else if (!alive0) {
    state.result = 'B';
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
  } else if (!alive1) {
    state.result = 'A';
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
  } else if (checkRoundLimit && state.round >= (state.maxRounds ?? 49)) {
    const tieCount0 = state.teams[0].filter(f => f.hp > 0 || (!f.vanished && f.traitState?.['wei:goldenCountsAlive']?.a === 1)).length;
    const tieCount1 = state.teams[1].filter(f => f.hp > 0 || (!f.vanished && f.traitState?.['wei:goldenCountsAlive']?.a === 1)).length;
    state.result = tieCount0 > tieCount1 ? 'A' : (tieCount1 > tieCount0 ? 'B' : 'draw');
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
  } else if (state.fighters[0].hp <= 0 || state.fighters[1].hp <= 0) {
    state.phase = 'switch';
    state.pendingSwitch = [state.fighters[0].hp <= 0, state.fighters[1].hp <= 0];
    log?.('请阵亡方派出替补精灵', {pendingSwitch: [...state.pendingSwitch]});
  } else {
    state.phase = 'battle';
    state.pendingSwitch = [false, false];
  }
}
export function createBattle(config,data) {
  const useTeams=Array.isArray(config.teams);
  const duelOnly=useTeams && config.duelOnly===true;
  if(useTeams){
    if(config.teams.length!==2) throw Error('需要双方队伍配置');
    for(let s=0;s<2;s++) if(!Array.isArray(config.teams[s])||config.teams[s].length<1||config.teams[s].length>MAX_TEAM_SIZE) throw Error(`每方队伍需配置 1–${MAX_TEAM_SIZE} 只精灵`);
  } else {
    if(!Array.isArray(config.fighters)||config.fighters.length!==2) throw Error('需要双方配置');
  }
  if(!Number.isInteger(config.seed)||config.seed<0||config.seed>0xffffffff) throw Error('种子需为 0–4294967295 的整数');
  const mode=config.mode??'strict';if(!['strict','experimental'].includes(mode)) throw Error('模拟模式无效');
  const teams=useTeams?config.teams.map(sideTeam=>sideTeam.map(c=>fighter(c,data,mode))):null;
  const initActive=useTeams&&Array.isArray(config.active)&&config.active.length===2
    ? [
        Math.max(0, Math.min(teams[0].length-1, Number(config.active[0])||0)),
        Math.max(0, Math.min(teams[1].length-1, Number(config.active[1])||0)),
      ]
    : [0,0];
  const fighters=useTeams?[teams[0][initActive[0]],teams[1][initActive[1]]]:config.fighters.map(c=>fighter(c,data,mode));
  const skipLimitations=config.skipLimitations===true;
  const allEntries=skipLimitations?null:(useTeams
    ? teams.flatMap((team,side)=>team.map((f,slot)=>({f,side,slot,cfg:config.teams[side][slot]})))
    : fighters.map((f,side)=>({f,side,slot:null,cfg:config.fighters[side]})));
  const limitations=skipLimitations?[]:allEntries.flatMap(({f,side,slot})=>f.moves.flatMap(ms=>{const move=getMoveById(data, ms.id),plan=f.experimental?experimentalPlan(move,data):{warnings:[]};return plan.warnings.length?[{side,...(slot!=null?{slot}:{}),name:move.Name,moveId:move.ID,warnings:plan.warnings,rawEffects:{ids:move.SideEffect,args:move.SideEffectArg},unimplementedFields:{AtkNum:move.AtkNum,AtkType:move.AtkType,CritRate:move.CritRate,ordinary:move.ordinary,FriendSideEffect:move.FriendSideEffect,FriendSideEffectArg:move.FriendSideEffectArg}}]:[];}));
  const isMulti=useTeams && !duelOnly && teams.some(t=>t.length>1);
  const maxRounds=config.maxRounds??(isMulti?49:10);
  const maxRoundCap=useTeams?200:99;
  if(!Number.isInteger(maxRounds)||maxRounds<1||maxRounds>maxRoundCap) throw Error(`回合上限需为 1–${maxRoundCap} 的整数`);
  // 挑战方（#35）：被挑战方即房主。未指定时由种子奇偶决定，不消耗战斗随机数。
  const challenger=config.challenger ?? ((config.seed>>>0)&1);
  if(![0,1].includes(challenger)) throw Error('挑战方需为 0 或 1');
  const battle={rules:RULE_VERSION,mode,limitations,maxRounds,round:0,rng:config.seed>>>0,result:null,fighters,events:[],challenger,sideState:[{},{}]};
  if(duelOnly) battle.duelOnly=true;
  Object.defineProperty(battle, 'data', {value: data, enumerable: false, writable: true, configurable: true});
  if(useTeams){
    battle.teams=teams;
    battle.active=initActive;
    battle.phase='battle';
    battle.pendingSwitch=[false,false];
    syncTeamCounts(battle);
  }
  if(!skipLimitations) allEntries.forEach(({f,side,slot,cfg})=>{
    const slotTag=slot!=null?{slot}:{};
    if(f.soul) limitations.push({side,...slotTag,name:f.name,kind:'soul',warnings:f.soul.mode==='off'?['本局关闭魂印']:[`${f.soul.mode==='model'?'实验魂印（含待核对约定）':'魂印已按说明实现'}，尚未实战校准：${f.soul.description}`,...(f.soul.assumptions??[])]});
    if(f.soul?.requirements?.includes('foe.gender') && !fighters[1-side].gender)
      limitations.push({side,...slotTag,name:f.name,kind:'soul-input',warnings:['对手性别未设置，魂印中的性别条件不会触发。']});
    if(f.equipment){
      const parts=[];
      if(f.equipment.suit) parts.push(`套装 ${f.equipment.suit.name}`);
      if(f.equipment.goggles) parts.push(`目镜 ${f.equipment.goggles.name}`);
      const gemNames=Object.values(f.equipment.gems||{}).map(g=>g.name);
      if(gemNames.length) parts.push(`宝石 ${gemNames.join('、')}`);
      const notes=resolveEquipment(cfg.equipment, data)?.assumptions??[];
      limitations.push({side,...slotTag,name:f.name,kind:'equipment',warnings:[`${parts.join('，')}尚未实战校准。`,...notes]});
    }
  });
  if(config.boss!=null){
    if(![0,1,2].includes(config.boss)) throw Error('affectedBoss 无效');
    battle.boss=config.boss;
  }
  if (fighters[0]) fighters[0]._enteredBattle = true;
  if (fighters[1]) fighters[1]._enteredBattle = true;
  runBattleStart(battle, data);
  if(fighters.some(f=>f.traits?.length || hasCarriedSkillHook(f, 'onEntry', data, getMoveById, parseEffects, SKILL_EFFECTS)) || hasRuleListeners(RULE_CHANNELS.ON_ENTRY_PRE_SOUL) || hasRuleListeners(RULE_CHANNELS.ON_ENTRY_POST_SOUL) || hasRuleListeners(RULE_CHANNELS.ON_FOE_ENTRY_REACTION)) runEntry(battle);
  return battle;
}
function runBattleStart(state, data = null) {
  const events = [];
  const log = (text, detail = {}) => events.push({round: 0, text, ...detail});
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'battleInit', state, log });
  if ((state.boss ?? 0) !== 0) {
    if (events.length) state.events.push(...events);
    return;
  }
  for (const side of roundStartSides(state)) {
    const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters[side]];
    for (const f of team) {
      if (!f) continue;
      if (f.traits?.length) {
        emit('onBattleStart', effectContext(state, log, hurt, f, state.fighters[1 - side], {side}, data), f.traits);
      }
      dispatchCarriedSkillHook('onBattleStart', f, () => effectContext(state, log, hurt, f, state.fighters[1 - side], {side}, data), data, getMoveById, parseEffects, SKILL_EFFECTS);
    }
  }
  // Sync 蓓丽安特 星执 initial status conversion onto starting fighters
  for (let s = 0; s < 2; s++) {
    const sk = state.sideState?.[s]?.starKeeper;
    if (sk?.recordedStatusId && state.fighters[s]) {
      state.fighters[s]._starConvertStatus = sk.recordedStatusId;
    }
  }
  if (events.length) state.events.push(...events);
}
function runEntry(state, sides = null, roundNum = 0, outEvents = null, {observed = false, observedEndSnapshots = null} = {}) {
  const entrySides = Array.isArray(sides) ? sides : roundStartSides(state);
  const events=outEvents ?? [];
  const log=(text,detail={})=>events.push({round:roundNum,text,...detail});
  const seen=new Set();
  const entryCtx = (f, foe, extra, dataArg) => (
    observed
      ? makeObservedContext(state, f, foe, {...extra, observedEndSnapshots}, dataArg ?? state.data)
      : effectContext(state, log, damage, f, foe, extra, dataArg)
  );
  const note=(f)=>{
    if(f.hp>0||seen.has(f)) return;
    seen.add(f);
    if(!f.traits?.length) return;
    emit('onKo', entryCtx(f, state.fighters.find(other=>other!==f), {}), f.traits);
    if(f.hp>0) seen.delete(f); // reborn
  };
  const damage=(f,n)=>{const actual=hurt(f,n); if(actual>0&&f.hp<=0) note(f); return actual;};
  const benchSnap = snapshotBenchResources(state);
  // 1. 出战时（早于登场时与帝君之援满血判定，例如天启帝君 帝君之罚/帝君之赐）
  for (const i of entrySides) {
    const f = state.fighters[i];
    const foe = state.fighters[1 - i];
    if (f && f.hp > 0 && f.traits?.length) {
      emit('onDeploy', entryCtx(f, foe, {side: i, round: roundNum}), f.traits);
    }
  }
  // 2. 双方登场时魂印与携带技能 onEntry（早于背包常驻登场后置规则）
  for (const i of entrySides) {
    const f = state.fighters[i];
    const foe = state.fighters[1 - i];
    if (!f || f.hp <= 0) continue;
    f.entryCount = (f.entryCount ?? 0) + 1;
    runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
      state, side: i, fighter: f, foe, roundNum, log,
      dihuangTaoBenchTarget: (st, sd, src, lg) => {
        runRuleHooks(RULE_CHANNELS.ON_BENCH_TARGET_REACTION, { state: st, targetSide: sd, sourceMonsterId: src, log: lg });
      },
    });
    if (f.hp > 0 && f.traits?.length) {
      emit('onEntry', entryCtx(f, foe, {side: i, round: roundNum}), f.traits);
    }
    if (f.hp > 0 && state.data) {
      dispatchCarriedSkillHook('onEntry', f, () => entryCtx(f, foe, {side: i, round: roundNum}, state.data), state.data, getMoveById, parseEffects, SKILL_EFFECTS);
    }
    if (roundNum === 0 && state.data) {
      runRuleHooks(RULE_CHANNELS.ON_FOE_ENTRY_REACTION, { state, foeSide: i, data: state.data, log, isInitial: true });
    }
  }
  // 3. 登场后置背包常驻规则（如 #4800 砥砺）
  runRuleHooks(RULE_CHANNELS.ON_ENTRY_POST_SOUL, {
    state, entrySides, observed, log,
    entryRand: observed ? OBSERVED_DET_RAND : (() => battleRandom(state)),
    traitBlocks: (f, foe, st, kind, id, rand, ti) => traitBlocks(f, foe, st, kind, id, rand, ti),
    turnInfoFor: (st, f) => turnInfoFor(st, f),
    dihuangTaoBenchTarget: (st, sd, src, lg) => runRuleHooks(RULE_CHANNELS.ON_BENCH_TARGET_REACTION, { state: st, targetSide: sd, sourceMonsterId: src, log: lg }),
  });
  syncBenchGuard(state, benchSnap, log);
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'sync', state });
  for (const i of entrySides) {
    const f = state.fighters[i];
    if (f && f.hp > 0) emitBattleEvent(state, BATTLE_EVENTS.SWITCH_IN, { fighter: f, side: i, foe: state.fighters[1 - i] ?? null, round: roundNum });
  }
  drainBattleEvents(state, { state, log, damage, data: state.data });
  if(outEvents==null){
    if(state.teams) finalizeTeamPhase(state, log, false);
    else if(state.fighters.some(f=>f.hp<=0)) state.result=state.fighters.every(f=>f.hp<=0)?'draw':state.fighters[0].hp<=0?'B':'A';
    state.events.push(...events);
  }
}
export function battleRandom(state) {state.rng=(state.rng+0x6D2B79F5)>>>0; let t=state.rng; t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;}
/** Next draw the engine would take, without advancing `state.rng`. */
export function peekBattleRandom(state) {return battleRandom({rng: state.rng});}
/** 挑战方下标；旧状态没有该字段时按 0。 */
export function challengerOf(state) {return state.challenger===1?1:0;}
/** 回合开始时的同时点：被挑战方先（BWIKI《对战机制》）。 */
export function roundStartSides(state) {const c=challengerOf(state); return [1-c,c];}
/** 变威力：攻击技能的命中效果把威力改成了与配置不同的值（PVE 百科「变威力」；官方说明 L128）。 */
export function isVariablePower(move, configuredPower, effectivePower) {
  return [1, 2].includes(Number(move?.Category)) && effectivePower !== configuredPower;
}
export function stageMultiplier(n) {return n>=0?(2+n)/2:2/(2-n);}
// Accuracy stages: positive as stageMultiplier; negative -1..-6 are fixed 85/70/55/45/35/25% (waterfast, jiangshibiao).
const ACCURACY_NEGATIVE_STAGE=[0.85,0.70,0.55,0.45,0.35,0.25];
export function accuracyStageMultiplier(n) {
  const s=Math.max(-6,Math.min(6,n));
  return s>=0?(2+s)/2:ACCURACY_NEGATIVE_STAGE[-s-1];
}
// Critical damage: the crit multiplier is floored first, then the defender's 暴击抗性 (critResist, 0–100) cuts the result.
export function applyCritDamage(incoming, critDamagePct = 0, critResist = 0) {
  const doubled=Math.floor(incoming*(200+(critDamagePct??0))/100);
  return Math.floor(doubled*(100-(critResist??0))/100);
}
export function stagedStat(fighter, key) {return fighter.stats[key]*stageMultiplier(fighter.stages[key]);}
// Acting speed for the order decision: the panel speed stage plus any soul speed-stage change for this round (batch 29 round 2),
// minus any flat speed ignored by the opponent's active suit/traits (e.g. 晨曦之星战甲 -10 when unstatused at turnStart).
export function actingSpeed(fighter, foe, state, foeMove = null, ownMove = null) {
  const bonus = traitSpeedBonus(fighter, foe, state);
  const raw = Math.max(-6, Math.min(6, fighter.stages.spd + (bonus || 0)));
  let eff = mirrorEffectiveStage(fighter, foe, 'spd', raw);
  if (foe && eff > 0) {
    const foeView = resolveMoveStageView(foe, fighter, foeMove, state);
    if (foeView.invertFoeUp) eff = -eff;
    else if (foeView.ignoreFoeUp) eff = 0;
  }
  if (eff < 0) {
    const selfView = resolveMoveStageView(fighter, foe, ownMove, state);
    if (selfView.invertSelfDown) eff = -eff;
    else if (selfView.ignoreSelfDown) eff = 0;
  }
  const base = (!bonus && eff === fighter.stages.spd) ? stagedStat(fighter, 'spd') : fighter.stats.spd * stageMultiplier(eff);
  const ignored = traitIgnoredFoeSpeed(foe, state);
  const flatSpd = queryRuleSum(RULE_CHANNELS.FLAT_STAT_BONUS, { fighter, state, stat: 'spd' });
  return (ignored > 0 ? Math.max(0, base - ignored) : base) + (Number.isFinite(flatSpd) ? flatSpd : 0);
}
/** Attacker stat in the damage formula. Effect 51 uses the foe's base stat (`stats[key]`) with the attacker's own stage. */
export function attackStat(fighter, key, foe, invertSelfDown = false, state = null) {
  const copied = foe && fighter.effects?.some(e => e.id === 51 && e.turns > 0);
  // Batch 5 (highAttack soul): atk and spAtk both use the higher panel value; stages stay per stat.
  const base = copied ? foe.stats[key] : fighter.highAtk && (key === 'atk' || key === 'spAtk') ? Math.max(fighter.stats.atk, fighter.stats.spAtk) : fighter.stats[key];
  let stage = mirrorEffectiveStage(fighter, foe, key, fighter.stages[key]);
  // 'ignore'：自身弱化不生效（无极圣武「将自身的能力下降视为对手的能力下降」，弱化转到对手防御项）
  if (invertSelfDown === 'ignore' && stage < 0) stage = 0;
  else if (invertSelfDown && stage < 0) stage = -stage;
  const flat = queryRuleSum(RULE_CHANNELS.FLAT_STAT_BONUS, { fighter, state, stat: key });
  return base * stageMultiplier(stage) + (Number.isFinite(flat) ? flat : 0);
}
/** Defender stat in the damage formula. `ignoreUp` (效果 195 / 494 / 486) counts its positive stages as 0. */
export function defenseStat(fighter, key, ignoreUp, foe, invertFoeUp = false, extraStage = 0, state = null) {
  const override = queryRuleFirst(RULE_CHANNELS.DEFENSE_STAT_OVERRIDE, {
    fighter, key, ignoreUp, foe, invertFoeUp, extraStage, state, attackStat,
  });
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override;
  const base = foe && fighter.effects?.some(e => e.id === 45 && e.turns > 0) ? foe.stats[key] : fighter.stats[key];
  const baseStage = mirrorEffectiveStage(fighter, foe, key, fighter.stages[key]);
  let stage = invertFoeUp && baseStage > 0 ? -baseStage : (ignoreUp ? Math.min(0, baseStage) : baseStage);
  if (extraStage) stage = Math.max(-6, Math.min(6, stage + extraStage));
  const flat = queryRuleSum(RULE_CHANNELS.FLAT_STAT_BONUS, { fighter, state, stat: key });
  return base * stageMultiplier(stage) + (Number.isFinite(flat) ? flat : 0);
}
/**
 * Step-wise attack rounding (waterfast/seer-battle docs; 2026 Bilibili low-power test; see
 * docs/community-projects-survey.md "发现的差异" item 1):
 *   B = (0.4×Lv+2)×power×atk/def/50 + 2            (not rounded)
 *   T = floor(B × stab × typeFactor)
 *   V = floor(T × R / 255)                          R integer 217..255
 * `roll` is R/255. `outgoingMul` (if not 1) multiplies V afterwards and stays unrounded; callers floor it.
 */
export function attackRollRaw(level, power, atk, def, factor, stab, roll, outgoingMul) {
  const base=(level*0.4+2)*power*atk/def/50+2;
  const typed=Math.floor(base*factor*stab);
  const r=Math.round(roll*255);
  let raw=Number.isInteger(r)&&Math.abs(r/255-roll)<1e-9 ? Math.floor(typed*r/255) : Math.floor(typed*roll);
  if(outgoingMul!==1) raw*=outgoingMul;
  return raw;
}
/** 从先制值读出必先等级（0 = 无必先）。普通先制远小于 FORCED_FIRST_BONUS / 2。 */
export function forcedTierOf(p) {
  return Number.isFinite(p) && p >= FORCED_FIRST_BONUS / 2 ? Math.round(p / FORCED_FIRST_BONUS) : 0;
}
/**
 * 双方使用同一等级的必先：由被挑战方先出手（华尔兹《出手、出手权、出手流程、攻击方机制》，用户 2026-11-05 选定；
 * PVE 百科写挑战方先，不采用）。不比先制、速度，不掷随机。等级不同时，高等级先（PVE 百科必先优先级），由先制值自然决定。
 */
export function bothForcedFirst(p0, p1) {
  const t = forcedTierOf(p0);
  return t > 0 && t === forcedTierOf(p1);
}
/**
 * Side order from priority and speed. `tieRoll` is used only when priority and speed are equal
 * and the actions are not both items; the caller decides whether that draw is consumed.
 */
export function actingOrder(p0, p1, spd0, spd1, bothItems, tieRoll, challenger = 0) {
  if (bothItems) return challenger === 1 ? [1, 0] : [0, 1];
  if (bothForcedFirst(p0, p1)) return challenger === 1 ? [0, 1] : [1, 0];
  if (p0 < p1 || (p0 === p1 && (spd0 < spd1 || (spd0 === spd1 && tieRoll < 0.5)))) return [1, 0];
  return [0, 1];
}
// Unity type-relation-formula / getDivisor, same branches as MW TypeRelationTool.
// Both 2 → 4; any 0 → (x+y)/4; otherwise (x+y)/2.
// 赛尔号手游 wiki averages the attacker components first for dual-vs-dual. Do not swap:
// that turns 圣灵·超能 vs 电·火 from 1.5 into 2.5.
export function combineRelation(x,y) {
  if(x===2&&y===2) return 4;
  if(x===0||y===0) return (x+y)/4;
  return (x+y)/2;
}
export function effectiveness(attackType,defendType,data) {
  const cacheable = (data?.types?.length ?? 0) > 16 && (data?.relations?.length ?? 0) > 10;
  const idx = cacheable ? getDataIndexes(data) : null;
  const r0Len = cacheable ? (data.relations[0]?.Opponent?.length ?? 0) : 0;
  const key = (attackType << 16) | defendType;
  if (cacheable) {
    const cached = idx.effCache.get(key);
    if (cached !== undefined && idx.typesRef === data.types && idx.relsRef === data.relations && idx.rel0Len === r0Len) return cached;
  }
  const a=getTypeById(data, attackType),b=getTypeById(data, defendType);
  if(!a||!b||![1,2].includes(a.en.length)||![1,2].includes(b.en.length)) throw Error('属性数据缺失或无效');
  const relMap = cacheable ? getRelationMap(data) : null;
  const relation=(x,y)=>{
    const factor = cacheable
      ? relMap.get(x)?.get(y)
      : data.relations.find(r=>r.type===x)?.Opponent.find(o=>o.type===y)?.multiple;
    if(!Number.isFinite(factor)) throw Error('克制关系缺失');return factor;
  };
  let res;
  if(a.en.length===1&&b.en.length===1) res = relation(a.en[0],b.en[0]);
  else if(a.en.length===1) res = combineRelation(relation(a.en[0],b.en[0]),relation(a.en[0],b.en[1]));
  else {
    const against=y=>combineRelation(relation(a.en[0],y),relation(a.en[1],y));
    res = b.en.length===1?against(b.en[0]):(against(b.en[0])+against(b.en[1]))/2;
  }
  if (cacheable) idx.effCache.set(key, res);
  return res;
}
/** 760 (no 微弱): a strike flagged `noWeak` treats a relation with 0 < factor < 1 as 1; immunity (0) is kept. */
export function strikeEffectiveness(strike,attackType,defendType,data) {
  const factor=effectiveness(attackType,defendType,data);
  return strike.noWeak===true&&factor>0&&factor<1 ? 1 : factor;
}
// 1.5 when the move is the pet's own type, or a dual pet uses either component single type.
// A single-type pet does not get STAB from a dual move that merely contains its type.
export function stabMultiplier(attackerType,moveType,data) {
  const cacheable = (data?.types?.length ?? 0) > 16;
  const idx = cacheable ? getDataIndexes(data) : null;
  const key = (attackerType << 16) | moveType;
  if (cacheable) {
    const cached = idx.stabCache.get(key);
    if (cached !== undefined && idx.typesRef === data.types) return cached;
  }
  const pet=getTypeById(data, attackerType),move=getTypeById(data, moveType);
  if(!pet||!move||![1,2].includes(pet.en.length)||![1,2].includes(move.en.length)) throw Error('属性数据缺失或无效');
  let res = 1;
  if(attackerType===moveType) res = 1.5;
  else if(pet.en.length===2&&move.en.length===1&&pet.en.includes(move.en[0])) res = 1.5;
  if (cacheable) idx.stabCache.set(key, res);
  return res;
}
const hasOwn = Object.prototype.hasOwnProperty;
function fastCloneValue(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      const item = value[i];
      out[i] = (item != null && typeof item === 'object') ? fastCloneValue(item) : item;
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const out = proto === null ? Object.create(null) : {};
    for (const key in value) {
      if (!hasOwn.call(value, key)) continue;
      const v = value[key];
      out[key] = (v != null && typeof v === 'object') ? fastCloneValue(v) : v;
    }
    return out;
  }
  if (value instanceof Set) return new Set(value);
  if (value instanceof Map) {
    const out = new Map();
    for (const [k, v] of value) out.set(k, (v != null && typeof v === 'object') ? fastCloneValue(v) : v);
    return out;
  }
  return Object.isFrozen(value) ? value : structuredClone(value);
}
function cloneData(value) {
  if (value == null || typeof value !== 'object') return value;
  return fastCloneValue(value);
}
function clonePlainObj(obj) {
  if (!obj) return obj;
  const out = {};
  for (const key in obj) {
    const v = obj[key];
    out[key] = (v !== null && typeof v === 'object') ? fastCloneValue(v) : v;
  }
  return out;
}
// Hand-written copy of the battle graph. structuredClone of this state was most of stepBattle.
// Effects and statuses are flat records; events get a new array because the engine only appends.
// Unknown fighter / effect / battle fields are copied too, so a new field cannot vanish on the next turn.
function cloneFighter(f) {
  const cloned = {...f};
  const stats = f.stats, stages = f.stages, srcMoves = f.moves;
  cloned.stats = {hp: stats.hp, atk: stats.atk, def: stats.def, spAtk: stats.spAtk, spDef: stats.spDef, spd: stats.spd};
  cloned.stages = {atk: stages.atk, def: stages.def, spAtk: stages.spAtk, spDef: stages.spDef, accuracy: stages.accuracy, spd: stages.spd};
  const mLen = srcMoves.length;
  const moves = new Array(mLen);
  for (let m = 0; m < mLen; m++) moves[m] = {...srcMoves[m]};
  cloned.moves = moves;
  const srcEffects = f.effects;
  if (!srcEffects || srcEffects.length === 0) {
    cloned.effects = [];
  } else {
    const eLen = srcEffects.length;
    const effects = new Array(eLen);
    for (let e = 0; e < eLen; e++) {
      const fx = srcEffects[e];
      const copied = {...fx};
      if (fx.spec) copied.spec = copyEffectSpec(fx.spec);
      effects[e] = copied;
    }
    cloned.effects = effects;
  }
  const srcStatuses = f.statuses;
  let statuses;
  if (!srcStatuses || srcStatuses.length === 0) {
    statuses = [];
  } else {
    const sLen = srcStatuses.length;
    statuses = new Array(sLen);
    for (let s = 0; s < sLen; s++) statuses[s] = {...srcStatuses[s]};
  }
  cloned.statuses = statuses;
  if (f.critResist === undefined) cloned.critResist = 0;
  if (f.resistance) cloned.resistance = {...f.resistance};
  if (f.traitState) cloned.traitState = cloneTraitState(f.traitState);
  if (f.roundSkillDmg) cloned.roundSkillDmg = {r: f.roundSkillDmg.r, n: f.roundSkillDmg.n};
  if (f.roundInflictIds) cloned.roundInflictIds = f.roundInflictIds.length ? f.roundInflictIds.slice() : [];
  if (f.moveStreak) cloned.moveStreak = {...f.moveStreak};
  if (f.roundDmg) cloned.roundDmg = {r: f.roundDmg.r, n: f.roundDmg.n};
  if (f.roundAtkDealt) cloned.roundAtkDealt = {r: f.roundAtkDealt.r, n: f.roundAtkDealt.n};
  if (f._actionSkillGateIds) cloned._actionSkillGateIds = new Set(f._actionSkillGateIds);
  // Deep-clone any arbitrary unknown non-frozen object field (e.g. test-attached `probe = {n: 1}`)
  // while keeping `cloned` in V8 fast-properties mode via `{...f}` above.
  for (const key in f) {
    const v = f[key];
    if (v === null || typeof v !== 'object') continue;
    if (
      key === 'stats' || key === 'stages' || key === 'moves' || key === 'effects' ||
      key === 'statuses' || key === 'traits' || key === 'soul' || key === 'equipment' ||
      key === 'resistance' || key === 'traitState' || key === 'roundInflictIds' ||
      key === 'roundDmg' || key === 'roundAtkDealt' || key === 'roundSkillDmg' ||
      key === 'moveStreak' || key === '_actionSkillGateIds'
    ) continue;
    cloned[key] = fastCloneValue(v);
  }
  return cloned;
}
export function cloneBattleState(state, skipEvents = false) {
  let teams = null, active = null, fighters;
  if (Array.isArray(state.teams)) {
    const t0 = state.teams[0], t1 = state.teams[1];
    const n0 = t0.length, n1 = t1.length;
    const c0 = new Array(n0), c1 = new Array(n1);
    for (let i = 0; i < n0; i++) c0[i] = cloneFighter(t0[i]);
    for (let i = 0; i < n1; i++) c1[i] = cloneFighter(t1[i]);
    teams = [c0, c1];
    active = [state.active[0], state.active[1]];
    fighters = [c0[active[0]], c1[active[1]]];
  } else {
    const sf = state.fighters;
    fighters = [cloneFighter(sf[0]), cloneFighter(sf[1])];
  }
  const copy = {...state};
  if (copy.maxRounds == null) copy.maxRounds = 10;
  copy.fighters = fighters;
  copy.events = skipEvents ? [] : state.events.slice();
  if (teams) {
    copy.teams = teams;
    copy.active = active;
    if (copy.phase == null) copy.phase = 'battle';
    copy.pendingSwitch = state.pendingSwitch ? [state.pendingSwitch[0], state.pendingSwitch[1]] : [false, false];
  }
  if (state.sideState) copy.sideState = [clonePlainObj(state.sideState[0]), clonePlainObj(state.sideState[1])];
  if (state.qilingBanished) copy.qilingBanished = [state.qilingBanished[0].slice(), state.qilingBanished[1].slice()];
  if (state.uncertainEvents) copy.uncertainEvents = fastCloneValue(state.uncertainEvents);
  if (state._roundChoiceKinds) copy._roundChoiceKinds = [state._roundChoiceKinds[0], state._roundChoiceKinds[1]];
  if (state._lastMoveSlotBySide) {
    const s0 = state._lastMoveSlotBySide[0], s1 = state._lastMoveSlotBySide[1];
    copy._lastMoveSlotBySide = [s0 ? {...s0} : s0, s1 ? {...s1} : s1];
  }
  if (state.roundUsedSkill) copy.roundUsedSkill = [state.roundUsedSkill[0], state.roundUsedSkill[1]];
  if (state._roundChoseSkill) copy._roundChoseSkill = [state._roundChoseSkill[0], state._roundChoseSkill[1]];
  if (state._roundActed) copy._roundActed = [state._roundActed[0], state._roundActed[1]];
  if (state.lastTurnSkillFailed) copy.lastTurnSkillFailed = [state.lastTurnSkillFailed[0], state.lastTurnSkillFailed[1]];
  for (const key in state) {
    const v = state[key];
    if (v === null || typeof v !== 'object') continue;
    if (
      key === 'fighters' || key === 'teams' || key === 'active' || key === 'events' ||
      key === 'limitations' || key === 'pendingSwitch' || key === 'sideState' ||
      key === 'qilingBanished' || key === 'uncertainEvents' || key === '_roundChoiceKinds' ||
      key === '_lastMoveSlotBySide' || key === 'roundUsedSkill' || key === '_roundChoseSkill' ||
      key === '_roundActed' || key === 'lastTurnSkillFailed'
    ) continue;
    copy[key] = fastCloneValue(v);
  }
  if (state.data) Object.defineProperty(copy, 'data', {value: state.data, enumerable: false, writable: true, configurable: true});
  inheritBattleRuleTable(state, copy);
  return copy;
}
function copyEffectSpec(spec) {
  const copy = {};
  for (const key in spec) {
    if (!hasOwn.call(spec, key)) continue;
    const value = spec[key];
    copy[key] = (value != null && typeof value === 'object') ? fastCloneValue(value) : value;
  }
  return copy;
}
const activeSkillHealTracker = new WeakMap();
function hurt(f,n){const actual=Math.min(f.hp,Math.max(0,Math.floor(n)));f.hp-=actual;return actual;}
function restore(f,n){const actual=Math.min(Math.max(0, effectiveMaxHpOf(f)-f.hp),Math.max(0,Math.floor(n)));f.hp+=actual;return actual;}
function restoreWithTraits(state, f, n, {allowZeroHp = false} = {}) {
  // 实机规则（时点一览 / 希拓 / 玛洛迪斯机制解析）：普通回血/吸血/续航在体力为 0 时不触发，
  // 仅明确标注可 0 血触发的特例（如伤转体 allowZeroHp: true）允许 0 血回血。
  if (!f || (f.hp <= 0 && !allowZeroHp)) return 0;
  if (n > 0 && queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, {fighter: f, state})) return 0;
  let amount = n;
  if (amount > 0) amount = applyHealReduce(f, amount);
  if (amount > 0) amount = applyRuleMultipliers(RULE_CHANNELS.HEAL_MULTIPLIER, {fighter: f, state}, amount);
  const side = state.fighters.indexOf(f);
  if (side >= 0 && state.fighters[1 - side]?.effects?.some(e => e.spec?.op === 'reduceFoeHealing' && !e.delay && e.turns > 0)) amount = Math.floor(amount / 2);
  if (amount <= 0) return 0;
  if (amount > 0 && hasXingshu(f)) amount = Math.floor(amount * 1.3);
  if (f.traits?.length && amount > 0) {
    const foe = state?.fighters?.find(other => other !== f);
    const mul = traitHealMultiplier(f, foe, state);
    if (mul !== 1) amount = Math.floor(amount * mul);
  }
  const actual = restore(f, amount);
  if (amount > 0 && state && f.hp > 0) {
    runRuleHooks(RULE_CHANNELS.ON_HEAL_COMMITTED, {
      state, fighter: f, amount: actual, requested: amount, hurt, restore,
      heal: (who, amt) => restoreWithTraits(state, who, amt),
    });
  }
  if (actual > 0 && state && f.hp > 0) {
    emitBattleEvent(state, BATTLE_EVENTS.HEAL_APPLIED, {fighter: f, amount: actual});
  }
  return actual;
}
function canStageForFighter(state, who, delta, { self = null, target = null, random = null } = {}) {
  if (delta < 0 && target && who === target && self?._blockAttackDebuffs) return false;
  const fs = state.fighters || [];
  const fIdx = fs.indexOf(who);
  const attackerSide = self ? fs.indexOf(self) : (fIdx >= 0 ? 1 - fIdx : -1);
  const bypassTargetOk = !target || who === target;
  if (delta < 0 && bypassTargetOk && attackerSide >= 0 && !isOffFieldTargetBlocked(state) && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: attackerSide, channel: 'statDown' })) {
    return true;
  }
  if (fIdx < 0) return canApplyStageChange(who, delta);
  const peer = fs[1 - fIdx];
  const randFn = random ?? getStateRandFn(state);
  return canApplyStageChange(who, delta)
    && (delta >= 0 || !traitBlocks(who, peer, state, 'statDown', undefined, randFn, turnInfoFor(state, who)))
    && (delta <= 0 || !traitBlocksFoeStatUp(peer, who, state));
}

const STATE_RAND_FN = new WeakMap();
function getStateRandFn(state) {
  let fn = STATE_RAND_FN.get(state);
  if (!fn) {
    fn = () => battleRandom(state);
    STATE_RAND_FN.set(state, fn);
  }
  return fn;
}

const ctxApplyPink = (_who, n) => Math.max(0, Math.floor(n));
const ctxApplyTrue = (who, n) => applyTrueDamage(who, n);

const EMPTY_TRAITS_KEY = Object.freeze({});
const _mergedTraitsCache = new WeakMap();

const CTX_BUNDLE_CACHE = new WeakMap();
let _mruCtxState = null;
let _mruCtxList = null;

function getEffectCtxBundle(state, log, damage, self, target) {
  let list;
  if (state === _mruCtxState) {
    list = _mruCtxList;
  } else {
    list = CTX_BUNDLE_CACHE.get(state);
    if (!list) {
      list = [];
      CTX_BUNDLE_CACHE.set(state, list);
    }
    _mruCtxState = state;
    _mruCtxList = list;
  }
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (b.self === self && b.target === target && b.log === log && b.damage === damage) return b;
  }
  const randFn = getStateRandFn(state);
  const peerOf = f => (f === self ? target : self);
  const bundle = {
    self,
    target,
    log,
    damage,
    damageDetailed: typeof damage?.detailed === 'function' ? damage.detailed : undefined,
    random: randFn,
    _fcData: null, _fcT: -1, _fcS: -1, _fcVal: false,
    _rfData: null, _rfM: -1, _rfT: -1, _rfVal: 1,
    onStatusChance: (attacker, victim, chancePct) => {
      runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, { state, attacker, victim, chance: chancePct, log, source: 'context' });
      return { blocked: queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_CHANCE, { state, attacker, victim, chance: chancePct, log }) };
    },
    instantKill: (tgt) => executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts}),
    canStripType: (tgt) => !queryRuleAny(RULE_CHANNELS.BLOCKS_TYPE_STRIP, { state, target: tgt, source: self }),
    onClearPpKeep: (tgt, sl) => queryRuleMax(RULE_CHANNELS.ON_CLEAR_PP_KEEP, { state, target: tgt, slot: sl, log }),
    addShield: (f, n) => addShield(f, n, log),
    addBarrier: (f, n) => addBarrier(f, n, log),
    clearShieldBarrier: (f) => {
      const beforeS = f.shield ?? 0;
      const beforeB = f.barrier ?? 0;
      const res = clearShieldBarrier(f, log);
      if (beforeS > 0 && f.shield === 0) procShieldBreakAuras(f, peerOf(f), effectContext(state, log, damage, f, peerOf(f), null));
      if (beforeB > 0 && f.barrier === 0) procBarrierBreakAuras(f, peerOf(f), log);
      return res;
    },
    effectiveness: (a, b) => { try { return state.data ? effectiveness(a, b, state.data) : 1; } catch { return 1; } },
    forceExpel: (foeSide) => forceExpelFoe(state, foeSide, log),
    grantAttackImmune: (f, spec) => grantAttackImmune(f, spec, log),
    grantAttackDamageImmune: (f, spec) => grantAttackDamageImmune(f, spec, log),
    grantMustCrit: (f, spec) => grantMustCrit(f, spec, log),
    clearRound: function clearRoundMethod(f) {
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_ROUND, { target: f, foe: peerOf(f), state, log })) {
        return {cleared: 0, blocked: true, removed: []};
      }
      const res = clearRoundEffects(f, {onClear: fx => {
        if (fx.spec?.op === 'onRoundClearedStatus' && fx.spec.statusId && peerOf(f)?.hp > 0 && battleRandom(state) * 100 < (fx.spec.chance ?? 100)) {
          applyStatus(peerOf(f), fx.spec.statusId, null, log, f, false, randFn);
        } else if (fx.spec?.op === 'onRoundClearedDisableFoeAtk' && peerOf(f)?.hp > 0) {
          const foeF = peerOf(f);
          if (!Array.isArray(foeF.effects)) foeF.effects = [];
          foeF.effects.push({
            id: fx.id ?? 1786, kind: 'turn', turns: null, hits: fx.spec.hits ?? 1, shield: null, bind: 'target', countBased: true,
            spec: {op: 'disableHitEffects', attacksOnly: true},
          });
          log(`${f.name} 回合类效果被消除，${foeF.name} 下 ${fx.spec.hits ?? 1} 次攻击技能命中效果失效`);
        }
      }});
      if (res.cleared > 0 && peerOf(f)?.hp > 0) {
        const callCtx = (this && this.state === state) ? this : effectContext(state, log, damage, self, target, null, state.data ?? null);
        procOnFoeTurnClearedAuras(peerOf(f), f, callCtx);
        if (hasBattleRule(state, RULE_CHANNELS.ON_ROUND_CLEARED)) {
          runRuleHooks(RULE_CHANNELS.ON_ROUND_CLEARED, { target: f, foe: peerOf(f), state, ctx: callCtx, cleared: res.cleared, removed: res.removed, log });
        }
        emitBattleEvent(state, BATTLE_EVENTS.ROUND_CLEARED, { target: f, foe: peerOf(f), cleared: res.cleared, removed: res.removed });
      }
      return res;
    },
    blocksClearStatUp: victim => queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, {victim, target: victim, attacker: peerOf(victim), state, log}),
    canStage: (who, delta) => canStageForFighter(state, who, delta, { self, target, random: randFn }),
    blocksStatus: (victim, id, opts) => {
      // 2026.11.13 官方修复 #5：施法侧禁附异常（_blockAttackDebuffs / _blockStatusInflict）属于前置施法拦截，
      // 独立于受击方免控判定：不写入 _statusAttemptedThisRound、不触发 ON_STATUS_ATTEMPT_RECORD、不消耗全队免控次数。
      if (victim === target && (self?._blockAttackDebuffs || self?._blockStatusInflict)) return true;
      if (victim) victim._statusAttemptedThisRound = true;
      const selfSide = state.fighters.indexOf(self);
      const vIdx = state.fighters.indexOf(victim);
      if (!state.inBattlePhase && vIdx >= 0 && self === state.fighters[1 - vIdx]) {
        runRuleHooks(RULE_CHANNELS.ON_STATUS_ATTEMPT_RECORD, { state, victim, victimSide: vIdx, attackerSide: 1 - vIdx, statusId: id, log });
      }
      if (victim === target && selfSide >= 0 && !isOffFieldTargetBlocked(state) && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: selfSide, channel: 'status' })) return false;
      if (vIdx >= 0 && (state.sideState?.[vIdx]?.foeNoDmgStatusTurns ?? 0) > 0) return true;
      if (victim?.traitState?.['uranus:bloodPact']?.b === 1) return true;
      if (STATUS_DEFS[id]?.control && hasControlImmunity(victim)) return true;
      if (vIdx >= 0 && !opts?.activeToxic && (state.sideState?.[vIdx]?.teamImmuneStatusCharges ?? 0) > 0) {
        state.sideState[vIdx].teamImmuneStatusCharges -= 1;
        log(`${victim.name} 消耗己方全队异常免疫，免疫了本次异常状态`);
        return true;
      }
      return traitBlocks(victim, peerOf(victim), state, 'status', id, randFn, turnInfoFor(state, victim), opts);
    },
    blocksStatDown: victim => {
      if (victim === target && self?._blockAttackDebuffs) return true;
      const selfSide = state.fighters.indexOf(self);
      if (victim === target && selfSide >= 0 && !isOffFieldTargetBlocked(state) && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: selfSide, channel: 'statDown' })) return false;
      return traitBlocks(victim, peerOf(victim), state, 'statDown', undefined, null, turnInfoFor(state, victim));
    },
    // Batch 5 heal block: skill-origin healing (not soul/trait healing, potions or status ticks) fails on a blocked fighter.
    heal: function healMethod(f, n, opts) {
      if (!f || (f.hp <= 0 && !opts?.allowZeroHp)) return 0;
      const inTrait = Boolean(this && this.inTrait);
      if (!inTrait && isHealBlocked(f, state)) { if (n > 0) log(`${f.name} 本回合无法通过技能恢复体力`); return 0; }
      if (!inTrait && n > 0) {
        const tracker = activeSkillHealTracker.get(state);
        if (tracker && tracker.actor === f) tracker.used = true;
      }
      return restoreWithTraits(state, f, n, opts || undefined);
    },
  };
  if (list.length < 8) list.push(bundle);
  return bundle;
}

function safeEffectiveness(a, b, data) {
  if (!data || !Array.isArray(data.types) || !Array.isArray(data.relations)) return 1;
  try {
    return effectiveness(a, b, data);
  } catch {
    return 1;
  }
}

class EffectContext {
  constructor(state, data, self, target, side, foeMove, foeCounters, rawFactor, usedHealSkill, b, log, damage) {
    this.state = state;
    this.data = data;
    this.self = self;
    this.foe = target;
    this.target = target;
    this.foeMove = foeMove;
    this.foeCounters = foeCounters;
    this.rawFactor = rawFactor;
    this.boss = state.boss ?? 0;
    this.round = state.round;
    this.roundDmg = (self && self.roundDmg && self.roundDmg.r === state.round) ? self.roundDmg.n : 0;
    this.usedHealSkill = usedHealSkill;
    this.side = side;
    this.turnIndex = 0;
    this.move = null;
    this.slot = null;
    this.ppBefore = undefined;
    this.dealt = 0;
    this.strikeDamage = 0;
    this.initialDamage = 0;
    this.hit = false;
    this.crit = false;
    this.targetHpBefore = undefined;
    this.strike = undefined;
    this.damageCapped = false;
    this.actionPriority = undefined;
    this.movedFirst = false;
    this.hasFirstPriority = false;
    this.choseSkill = false;
    this.acted = false;
    this.switched = false;
    this.power = 0;
    this.variablePower = false;
    this.selectedMove = null;
    this.ignoredAttackImmune = false;
    this.ignoreAttackImmune = false;
    this.ignoreImmunity = false;
    this.koEffectsBlocked = false;
    this._convertedAttackResolved = false;
    this.outgoingMul = 1;
    this.incomingMul = 1;
    this.ampAddPct = 0;
    this.ampExtraMuls = null;
    this.damageSuppress = false;
    this.ignoreDamageCap = false;
    this.priorityAdd = 0;
    this.mustCritChance = null;
    this.extraCritRate = null;
    this.healTotal = 0;
    this.lastTriggered = null;
    this.approx = false;
    this.channel = null;
    this.source = null;
    this.damageAmount = 0;
    this.reflected = false;
    this.damageResult = null;
    this.foeHadStatUpBeforeSkill = false;
    this.random = b.random;
    this.heal = b.heal;
    this.damage = damage;
    this.damageDetailed = b.damageDetailed;
    this.log = log;
    this.onStatusChance = b.onStatusChance;
    this.instantKill = b.instantKill;
    this.canStripType = b.canStripType;
    this.onClearPpKeep = b.onClearPpKeep;
    this.addShield = b.addShield;
    this.addBarrier = b.addBarrier;
    this.clearShieldBarrier = b.clearShieldBarrier;
    this.effectiveness = b.effectiveness;
    this.forceExpel = b.forceExpel;
    this.grantAttackImmune = b.grantAttackImmune;
    this.grantAttackDamageImmune = b.grantAttackDamageImmune;
    this.grantMustCrit = b.grantMustCrit;
    this.createRound = createRoundEffect;
    this.clearRound = b.clearRound;
    this.blocksClearStatUp = b.blocksClearStatUp;
    this.describeRound = describeRoundEffect;
    this.canStage = b.canStage;
    this.applyPink = ctxApplyPink;
    this.applyTrue = ctxApplyTrue;
    this.blocksStatus = b.blocksStatus;
    this.blocksStatDown = b.blocksStatDown;
  }
}

function applyExtraToContext(ctx, extra) {
  for (const key in extra) {
    const v = extra[key];
    if (v !== undefined) {
      if (key === 'instantKill' || key === 'side' || key === 'rawFactor' || key === 'usedHealSkill') {
        if (v !== null) ctx[key] = v;
      } else {
        ctx[key] = v;
      }
    }
  }
  if (extra.hasFirstPriority === undefined && extra.movedFirst === true) {
    ctx.hasFirstPriority = true;
  }
}

function effectContext(state, log, damage, self, target, extra, data = null) {
  const b = getEffectCtxBundle(state, log, damage, self, target);
  const move = extra ? (extra.move ?? null) : null;
  let foeCounters = false;
  if (data && target && self && target.type != null && self.type != null) {
    if (b._fcData === data && b._fcT === target.type && b._fcS === self.type) {
      foeCounters = b._fcVal;
    } else {
      foeCounters = safeEffectiveness(target.type, self.type, data) > 1;
      b._fcData = data; b._fcT = target.type; b._fcS = self.type; b._fcVal = foeCounters;
    }
  }
  let rawFactor = 1;
  if (extra && extra.rawFactor != null) {
    rawFactor = extra.rawFactor;
  } else if (data && move && target) {
    const cat = Number(move.Category);
    if (cat === 1 || cat === 2) {
      if (b._rfData === data && b._rfM === move.Type && b._rfT === target.type) {
        rawFactor = b._rfVal;
      } else {
        rawFactor = safeEffectiveness(move.Type, target.type, data);
        b._rfData = data; b._rfM = move.Type; b._rfT = target.type; b._rfVal = rawFactor;
      }
    }
  }
  const fs = state.fighters;
  const side = (extra && extra.side != null) ? extra.side : (fs[0] === self ? 0 : (fs[1] === self ? 1 : -1));
  const foeMove = foeMoveOf(state, self, side);
  const usedHealSkill = (extra && extra.usedHealSkill !== undefined && extra.usedHealSkill !== null)
    ? extra.usedHealSkill
    : (activeSkillHealTracker.get(state)?.used ?? false);
  const ctx = new EffectContext(state, data, self, target, side, foeMove, foeCounters, rawFactor, usedHealSkill, b, log, damage);
  if (extra) applyExtraToContext(ctx, extra);
  return ctx;
}
function resolveSwitchOrder(state, actions, options) {
  const fallback = roundStartSides(state);
  if (options?.switchOrder != null) {
    const ord = options.switchOrder;
    if (!Array.isArray(ord) || ord.length !== 2 || ![0, 1].includes(ord[0]) || ![0, 1].includes(ord[1]) || ord[0] === ord[1]) {
      throw Error('切宠顺序无效');
    }
    return [ord[0], ord[1]];
  }
  const o0 = actions?.[0]?.type === 'switch' && Number.isFinite(actions[0].order) ? actions[0].order : null;
  const o1 = actions?.[1]?.type === 'switch' && Number.isFinite(actions[1].order) ? actions[1].order : null;
  if (o0 != null && o1 != null && o0 !== o1) return o0 < o1 ? [0, 1] : [1, 0];
  return fallback;
}
const noopLog = () => {};
function createSkillActionContextFactory(state, log, damage, data) {
  return (holder, other, extra, withData = true) =>
    effectContext(state, log, damage, holder, other, extra, withData ? data : null);
}

const IMMEDIATE_REBIRTH_OPS = new Set(['rebirth', 'lingshenRebirth', 'inkalosHolyBlessing']);
const GAIA_REFLECT_OPS = new Set(['gaiaDeathReflect']);
function ruleHasOp(node, ops) {
  if (!node) return false;
  if (ops.has(node.op)) return true;
  if (Array.isArray(node.actions) && node.actions.some(a => ruleHasOp(a, ops))) return true;
  if (Array.isArray(node.then) && node.then.some(n => ruleHasOp(n, ops))) return true;
  return false;
}
function isImmediateRebirthRule(t) {
  return t?.hook === 'onKo' && (
    ruleHasOp(t, IMMEDIATE_REBIRTH_OPS)
    || (Array.isArray(t.if) && t.if.some(c => c?.op === 'previousTriggered'))
  );
}
function isGaiaReflectRule(t) {
  return t?.hook === 'onKo' && ruleHasOp(t, GAIA_REFLECT_OPS);
}

// Forced replacement phase (阵亡切宠): does not advance state.round; resolves switch-in + onEntry.
function runForcedSwitchPhase(state, actions, options, silent) {
  if (!Array.isArray(state.teams)) throw Error('非队伍模式无法进入切宠阶段');
  const fs = state.fighters;
  const events = [];
  const log = silent ? noopLog : (text, detail = {}) => events.push({round: state.round, text, ...detail});
  const entered = [];
  for (const s of resolveSwitchOrder(state, actions, options)) {
    if (!state.pendingSwitch?.[s]) continue;
    const act = actions[s];
    if (!act || typeof act !== 'object' || act.type !== 'switch' || !Number.isInteger(act.slot)) throw Error('阵亡方必须选择存活替补精灵登场');
    const team = state.teams[s];
    if (act.slot < 0 || act.slot >= team.length || act.slot === state.active[s] || team[act.slot].hp <= 0) throw Error('替补精灵槽位无效或已阵亡');
    const deadOut = team[state.active[s]];
    ensureSideState(state, s).lastOutSlot = state.active[s];
    state.active[s] = act.slot;
    fs[s] = team[act.slot];
    fs[s].turnsOnField = 0;
    ensureGuardFields(fs[s]);
    if (deadOut && deadOut.hp <= 0) {
      runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'benchDeath', state, fighter: deadOut, koSide: s, log });
    }
    if (!silent) log(`${fs[s].name} 替补登场`, {side: s, switchSlot: act.slot, forced: true});
    applySideEntryHandoffs(state, s, log);
    entered.push(s);
  }
  syncTeamCounts(state);
  if (entered.length) runEntry(state, entered, state.round, events);
  syncShenhunStatusFlags(state);
  finalizeTeamPhase(state, log, false);
  if (state.result && !silent) log(state.result === 'draw' ? '对局结束：战平' : `对局结束：${state.result} 方获胜`);
  if (silent) state.events = []; else state.events.push(...events);
  return state;
}

function rtHasFainted(rt, f) {
  return rt.fainted !== null && rt.fainted.has(f);
}
function rtAddFainted(rt, f) {
  if (rt.fainted === null) rt.fainted = new Set();
  rt.fainted.add(f);
}
function rtDeleteFainted(rt, f) {
  if (rt.fainted !== null) rt.fainted.delete(f);
}

function rtTryImmediateRebirth(rt, f) {
  if (!f || f.hp > 0 || rtHasFainted(rt, f)) return false;
  const { state, fs, data, log } = rt;
  const koSide = fs.indexOf(f);
  const defeatBlocksKo = queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: f, attacker: koSide >= 0 ? fs[1 - koSide] : null, state }) || Boolean(f.killedByXinghuangFury);
  // 受到致死伤害时标记通道（如 3311 圣光灵神 神诏之诀别 SE#2610）
  if (!f._shentu2610NotedThisZero && f.traits?.length) {
    runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state, fighter: f, data, getMoveById, log });
  }
  if (!defeatBlocksKo) {
    // 机盖 (3056) 在战斗阶段行动中 0 血时登记至「机盖弹伤」节点（晚于行动后/行动结束时、早于死亡结算时点）
    if (state._deferGaiaReflect && f.traits?.some(isGaiaReflectRule)) {
      if (!state._pendingGaiaReflect) state._pendingGaiaReflect = [];
      if (!state._pendingGaiaReflect.includes(f)) state._pendingGaiaReflect.push(f);
    }
    const koFoe = koSide >= 0 ? fs[1 - koSide] : null;
    const hasRebirthOp = Boolean(f.traits?.some(t => t?.hook === 'onKo' && ruleHasOp(t, IMMEDIATE_REBIRTH_OPS)));
    if (hasRebirthOp) {
      const rebirthRules = f.traits.filter(isImmediateRebirthRule);
      rt.inNoteKo++;
      try {
        emit('onKo', effectContext(state, log, rt.damage, f, koFoe, null, data), rebirthRules);
      } finally {
        rt.inNoteKo--;
      }
    }
  }
  if (f.hp > 0) {
    if (f._shentu2610NotedThisZero) f._shentu2610NotedThisZero = false;
    rt.rebirths++;
    return true;
  }
  return false;
}

function rtFinalizeDeath(rt, f) {
  if (!f || f.hp > 0 || rtHasFainted(rt, f)) return;
  const { state, fs, data, log, silent } = rt;
  rt.inNoteKo++;
  try {
    const koSide = fs.indexOf(f);
    runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'preDeath', state, fighter: f, koSide, log });
    const defeatBlocksKo = queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: f, attacker: koSide >= 0 ? fs[1 - koSide] : null, state }) || Boolean(f.killedByXinghuangFury);
    if (f.traits?.length) {
      if (!f._shentu2610NotedThisZero) {
        runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state, fighter: f, data, getMoveById, log });
      }
      rtAddFainted(rt, f);
      if (defeatBlocksKo) {
        if (!silent) log(`${f.name} 无法触发被击败类效果`);
      } else {
        const koFoe = koSide >= 0 ? fs[1 - koSide] : null;
        const hasRebirthOp = f.traits.some(t => t?.hook === 'onKo' && ruleHasOp(t, IMMEDIATE_REBIRTH_OPS));
        const deathOnKoRules = f.traits.filter(t => t?.hook === 'onKo' && !isGaiaReflectRule(t) && !(hasRebirthOp && isImmediateRebirthRule(t)));
        if (deathOnKoRules.length) {
          emit('onKo', effectContext(state, log, rt.damage, f, koFoe, null, data), deathOnKoRules);
        }
        if (f.hp <= 0) emit('onDefeated', effectContext(state, log, rt.damage, f, koFoe, null, data), f.traits);
      }
      if (f.hp > 0) {
        rtDeleteFainted(rt, f);
        if (f._shentu2610NotedThisZero) f._shentu2610NotedThisZero = false;
        rt.rebirths++;
      }
    } else {
      rtAddFainted(rt, f);
    }
    if (f.hp <= 0) {
      if (f._shentu2610NotedThisZero) f._shentu2610NotedThisZero = false;
      if (koSide >= 0) {
        if (f.traitState?.leoZhoubian > 0) {
          f.traitState._leoZhoubianOnKo = f.traitState.leoZhoubian;
        }
        runRegisteredOnLeave(f, { state, side: koSide, foe: fs[1 - koSide], reason: 'ko', log });
        const killer = fs[1 - koSide];
        procSpecOnFoeKo(state, f, killer, ensureSideState, log);
        if (killer?.hp > 0) {
          dispatchCarriedSkillHook(
            'onLethal', killer,
            () => effectContext(state, log, rt.damage, killer, f, {side: 1 - koSide, koEffectsBlocked: queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: killer })}, data),
            data, getMoveById, parseEffects, SKILL_EFFECTS,
          );
        }
      }
      runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, { state, side: koSide, fighter: f, reason: 'ko', log });
      emitBattleEvent(state, BATTLE_EVENTS.KO, { fighter: f, side: koSide, killer: koSide >= 0 ? fs[1 - koSide] : null });
      syncTeamCounts(state);
    }
    rt.benchSnap = syncBenchGuard(state, rt.benchSnap, log);
    runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state, fighter: f, koSide, log });
  } finally {
    rt.inNoteKo--;
  }
}

function rtLoseHp(rt, f, n) {
  const { state, fs, data, log, silent } = rt;
  const actual = hurt(f, n);
  if (actual > 0 && rt.activeActor >= 0 && f === fs[1 - rt.activeActor]) {
    fs[rt.activeActor].lastDamageDealt = (fs[rt.activeActor].lastDamageDealt ?? 0) + actual;
  }
  if (actual > 0 && f.traits?.length) {
    f.hpLostRound = state.round;
    const prev = f.roundDmg?.r === state.round ? f.roundDmg.n : 0;
    f.roundDmg = {r: state.round, n: prev + actual};
  }
  if (actual > 0 && f.hp <= 0 && state.inBattlePhase && rt.activeActor >= 0 && f === fs[1 - rt.activeActor]) {
    const fxList = f.effects;
    if (fxList && fxList.length > 0) {
      let maxEndure = 0;
      for (let k = 0; k < fxList.length; k++) {
        const e = fxList[k];
        if (e.kind === 'turn' && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.actionEndEndure && e.spec.endure > 0) {
          const val = Number(e.spec.endure);
          if (val > maxEndure) maxEndure = val;
        }
      }
      if (maxEndure > 0) {
        const keep = Math.min(f.maxHp, maxEndure);
        f.hp = keep;
        if (!silent) log(`${f.name} 受到致命伤害，触发残留体力效果，保留 ${keep} 点体力`);
        return actual;
      }
    }
  }
  if (actual > 0 && f.hp <= 0 && state.inBattlePhase && !f.killedByXinghuangFury) {
    const fIdx = fs.indexOf(f);
    const foeActed = fIdx >= 0 && state._roundChoiceKinds?.[1 - fIdx] !== 'none';
    const foeF = fIdx >= 0 ? fs[1 - fIdx] : null;
    const surviveCtx = foeF ? effectContext(state, log, rt.damage, f, foeF, null) : null;
    if (queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: f, state, foeActed, log, clearRound: t => clearRoundEffects(t), data, ctx: surviveCtx })) return actual;
  }
  const deferActorMutualKo = rt.inNoteKo === 0 && rt.activeActor >= 0 && f === fs[rt.activeActor] && fs[1 - rt.activeActor]?.hp <= 0;
  if (actual > 0 && f.hp <= 0 && !deferActorMutualKo) rtTryImmediateRebirth(rt, f);
  return actual;
}

function rtFlushPendingGaiaReflect(rt) {
  const { state, fs, log } = rt;
  const pending = state._pendingGaiaReflect;
  if (!pending) return;
  state._pendingGaiaReflect = null;
  if (!pending.length) return;
  for (let k = 0; k < pending.length; k++) {
    const g = pending[k];
    const gSide = fs.indexOf(g);
    if (gSide < 0 || g.hp > 0 || !g.traits?.length) continue;
    const foeG = fs[1 - gSide];
    if (!foeG || foeG.hp <= 0) continue;
    const gaiaRules = g.traits.filter(isGaiaReflectRule);
    if (!gaiaRules.length) continue;
    emit('onKo', effectContext(state, log, rt.damage, g, foeG, null), gaiaRules);
    if (g.hp > 0) {
      if (g._shentu2610NotedThisZero) g._shentu2610NotedThisZero = false;
      rtDeleteFainted(rt, g);
      syncTeamCounts(state);
    }
  }
}

function rtResolveDeathCheckpoint(rt, survivorSide) {
  const { state, fs, data, log, silent } = rt;
  if (fs[0].hp > 0 && fs[1].hp > 0) return false;
  if (fs[0].hp <= 0 && fs[1].hp <= 0) {
    const keepSide = survivorSide === 0 || survivorSide === 1 ? survivorSide : rt.firstSide;
    const survivor = fs[keepSide];
    survivor.hp = 1;
    if (survivor._shentu2610NotedThisZero) survivor._shentu2610NotedThisZero = false;
    rtDeleteFainted(rt, survivor);
    syncTeamCounts(state);
    if (!silent) log(`${survivor.name} 触发反同归于尽机制，保留 1 点体力存活`, {side: keepSide, antiMutualKo: true});
    const fallen = fs[1 - keepSide];
    if (fallen.hp <= 0 && !rtHasFainted(rt, fallen)) rtFinalizeDeath(rt, fallen);
    drainBattleEvents(state, { state, log, damage: rt.damage, heal: rt.heal, data });
    return true;
  }
  for (let k = 0; k < fs.length; k++) {
    const f = fs[k];
    if (f.hp <= 0 && !rtHasFainted(rt, f)) {
      rtFinalizeDeath(rt, f);
      drainBattleEvents(state, { state, log, damage: rt.damage, heal: rt.heal, data });
    }
  }
  return false;
}

function rtSoulSurvive(rt, target, attacker, amount, turn, move, i, totalHitAmount = amount) {
  const { state, data, log, silent } = rt;
  const treatAsLethal = queryRuleAny(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL, { fighter: target, source: attacker, channel: 'attack', amount, state });
  if (!target.traits?.length || target.hp <= 0 || (!(amount >= target.hp) && !treatAsLethal)) return amount;
  if (treatAsLethal && amount < target.hp) {
    runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state, fighter: target, data, getMoveById, log, treatAsLethal: true });
  }
  const ctx = effectContext(state, log, rt.damage, target, attacker, {turnIndex: turn, move, side: 1 - i, movedFirst: rt.firstSide === 1 - i, damageAmount: totalHitAmount});
  emit('surviveLethal', ctx, target.traits);
  if (!ctx.surviveKeep) return amount;
  const keep = Math.min(ctx.surviveKeep, target.hp);
  if (!silent) log(`${target.name} 受到致命伤害，魂印令其保留 ${keep} 点体力`);
  return Math.min(amount, Math.max(0, target.hp - keep));
}

function rtFlushQiaoPending(rt) {
  const { state, fs, data, log } = rt;
  if (!hasBattleRule(state, RULE_CHANNELS.ON_PRE_ACTION_FLUSH)) return;
  runRuleHooks(RULE_CHANNELS.ON_PRE_ACTION_FLUSH, {
    state, fs, log,
    makeCtx: (f, foe) => effectContext(state, log, rt.damage, f, foe, null, data),
  });
}

function rtStageCheckpoint(rt, actor) {
  const sh = rt.stageHolders;
  const { state, fs, log } = rt;
  for (let h = 0; h < fs.length; h++) {
    if (!sh[h] || fs[h].hp <= 0) continue;
    const ctx = effectContext(state, log, rt.damage, fs[h], fs[1 - h], null);
    ctx.actorIsFoe = actor === 1 - h;
    emit('stageCheck', ctx, fs[h].traits);
  }
}

function createStepRuntime(state, data, log, silent, meanRoll) {
  const fs = state.fighters;
  const chall = challengerOf(state);
  const rt = {
    state,
    fs,
    data,
    log,
    silent,
    meanRoll,
    fainted: null,
    rebirths: 0,
    benchSnap: snapshotBenchResources(state),
    inNoteKo: 0,
    activeActor: -1,
    order: [chall, 1 - chall],
    firstSide: chall,
    firstOrder: [chall, 1 - chall],
    startOrder: null,
    endOrder: null,
    priority: [0, 0],
    stageHolders: null,
    lastActor: -1,
    firstActorKilled: false,
    foeNoDmgPreRound: [0, 0],
    roundLifecycleBag: null,
    damage: null,
    damageDetailed: null,
    heal: null,
    tryImmediateRebirthCb: null,
    makeSkillActionCtx: null,
  };

  const tryImmediateRebirthCb = (f) => rtTryImmediateRebirth(rt, f);
  const {damage, damageDetailed} = createBattleDamageSystem(state, log, data, {
    loseHp: (f, n) => rtLoseHp(rt, f, n),
    soulSurvive: (target, attacker, amount, turn, move, i, totalHitAmount) => rtSoulSurvive(rt, target, attacker, amount, turn, move, i, totalHitAmount),
    getActiveActor: () => rt.activeActor,
    onQiaoXuanyuanExecute: (attacker, victim, dealtAmt) => runRuleHooks(RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK, {
      state, attacker, victim, dealtAmt, fs, log, tryImmediateRebirth: tryImmediateRebirthCb,
    }),
  });
  ACTIVE_STEP_DAMAGE.set(state, damageDetailed);
  rt.damage = damage;
  rt.damageDetailed = damageDetailed;
  rt.heal = (f, n, opts) => restoreWithTraits(state, f, n, opts);
  rt.tryImmediateRebirthCb = tryImmediateRebirthCb;
  rt.makeSkillActionCtx = createSkillActionContextFactory(state, log, damage, data);
  return rt;
}

function resolveVoluntarySwitchesAndTurnStart(rt, actions, selected, options, events) {
  const { state, fs, data, log, silent, damage, heal } = rt;
  // 必须在主动切宠的 runEntry 之前写入本回合选招类型，供圣谕邪魇等在对手切宠登场消强/消回合时即时判定「对手未选择技能」
  state._roundChoiceKinds = [
    (selected[0] && selected[0].ID != null) ? (Number(selected[0].Category) === 4 ? 'status' : 'attack') : 'none',
    (selected[1] && selected[1].ID != null) ? (Number(selected[1].Category) === 4 ? 'status' : 'attack') : 'none',
  ];
  state._lastMoveSlotBySide = [null, null];
  const voluntaryEntered = [];
  for (const s of resolveSwitchOrder(state, actions, options)) {
    const act = selected[s];
    if (act?.switch == null) continue;
    const outgoing = fs[s];
    if (outgoing.pendingSwitchHeal > 0) {
      const ss = ensureSideState(state, s);
      ss.nextHeal = (ss.nextHeal ?? 0) + outgoing.pendingSwitchHeal;
      outgoing.pendingSwitchHeal = 0;
    }
    ensureSideState(state, s).lastOutSlot = state.active[s];
    const xuanwuExpel = queryRuleAny(RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL, { state });
    const leaveReason = xuanwuExpel ? 'expel' : 'voluntarySwitch';
    runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, { state, side: s, fighter: outgoing, reason: leaveReason, log });
    resetFighterOnSwitchOut(outgoing, buildSwitchOutContext(state, s, outgoing, fs[1 - s], leaveReason, log, data));
    const incoming = state.teams[s][act.switch];
    state.active[s] = act.switch;
    fs[s] = incoming;
    incoming.turnsOnField = 0;
    incoming._switchedInRound = state.round;
    if (xuanwuExpel) incoming._expelledSwitchIn = true;
    else incoming._voluntarySwitchIn = true;
    ensureGuardFields(incoming);
    if (!silent) {
      log(
        xuanwuExpel
          ? `${outgoing.name} 退场（镇世神岳·玄武视作驱逐下场），${incoming.name} 登场`
          : `${outgoing.name} 退场，${incoming.name} 登场`,
        {side: s, switchSlot: act.switch, forced: false, expelled: xuanwuExpel},
      );
    }
    applySideEntryHandoffs(state, s, log);
    if (!xuanwuExpel) {
      const watchCtx = effectContext(state, log, null, fs[1 - s], incoming, {side: 1 - s}, data);
      runRuleHooks(RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN, {
        state, side: s, incoming, foe: fs[1 - s], selected, data, silent, log, ctx: watchCtx,
        random: () => battleRandom(state),
      });
    }
    voluntaryEntered.push(s);
  }
  if (voluntaryEntered.length) {
    syncTeamCounts(state);
    runEntry(state, voluntaryEntered, state.round, events);
  }
  syncShenhunStatusFlags(state);
  for (let k = 0; k < fs.length; k++) {
    const f = fs[k];
    if (!Array.isArray(f.effects)) f.effects = [];
    ensureStatuses(f);
    ensureGuardFields(f);
    f.shieldLostLastRound = f.shieldLostThisRound ?? 0;
    f.shieldLostThisRound = 0;
    f.barrierLostLastRound = f.barrierLostThisRound ?? 0;
    f.barrierLostThisRound = 0;
    f._lastRoundAttackDmgDealt = f._thisRoundAttackDmgDealt ?? 0;
    f._thisRoundAttackDmgDealt = 0;
    f._roundRedDmgTaken = 0;
    f.roundInflictIds = [];
    f.turnsOnField = (f.turnsOnField ?? 0) + 1;
  }
  turnPlans.set(state, {moves: selected, order: null, firstSide: challengerOf(state)});
  runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRoundSnap', state, fs, log });
  setStatusChanceObserver(state.teams ? (attacker, chance) => {
    runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, { state, attacker, chance, log, source: 'finalize' });
  } : null);
  setStatusResistObserver(state.teams ? (victim, resPct) => {
    runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, { state, kind: 'resist', victim, chance: resPct, log });
  } : null);
  setStatusAttemptObserver((victim, stId, applied) => {
    runRuleHooks(RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE, {
      state, victim, statusId: stId, applied, clearRound: foe => clearRoundEffects(foe), log,
    });
    if (applied) emitBattleEvent(state, BATTLE_EVENTS.STATUS_APPLIED, { victim, statusId: stId, side: fs.indexOf(victim) });
  });
  rt.benchSnap = snapshotBenchResources(state);

  state.prevRoundFixedDmg = state.roundFixedDmg ?? 0;
  state.roundFixedDmg = 0;
  state.prevRoundTrueDmg = state.roundTrueDmg ?? 0;
  state.roundTrueDmg = 0;
  state.roundUsedSkill = [false, false];
  state._roundChoseSkill = [false, false];
  state._roundActed = [false, false];
  state.inBattlePhase = false;
  rt.foeNoDmgPreRound = [state.sideState?.[0]?.foeNoDmgStatusTurns ?? 0, state.sideState?.[1]?.foeNoDmgStatusTurns ?? 0];
  if (hasBattleRule(state, RULE_CHANNELS.ON_ROUND_LIFECYCLE)) {
    rt.roundLifecycleBag = {};
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'preRound', state, bag: rt.roundLifecycleBag, log });
  }
  beginTraitTurn(fs);
  const startSides = roundStartSides(state);
  for (let k = 0; k < startSides.length; k++) {
    const sideIdx = startSides[k];
    const f = fs[sideIdx];
    tickShentuTypeDecay(f, {log});
    const foeTs = fs[1 - sideIdx];
    const foePpBeforeTs = snapshotMovePps(foeTs);
    if (foeTs) foeTs._statUpClearedCount = 0;
    if (f.hp > 0 && canEmitTraitHook(f.traits, 'turnStart')) emit('turnStart', effectContext(state, log, damage, f, foeTs, {selectedMove: selected[sideIdx]}), f.traits);
    if (hasBattleRule(state, RULE_CHANNELS.ON_ROUND_LIFECYCLE)) {
      runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'transferredTurnStart', state, side: sideIdx, fighter: f, foe: foeTs, log });
    }
    if (f.hp > 0) procSpecTurnStart(f, heal, state, log);
    const fxList = f.effects;
    if (fxList && fxList.length > 0 && f.hp > 0) {
      let moon = null;
      for (let j = 0; j < fxList.length; j++) {
        const e = fxList[j];
        if (!e.delay && e.turns > 0 && e.spec?.op === 'moonNight') { moon = e; break; }
      }
      if (moon) applyStatus(f, 27, moon.turns, log, undefined, false, () => battleRandom(state), {convert: true});
    }
    beginRoundAuras([f], state.round, fighter => effectContext(state, log, damage, fighter, fs[1 - fs.indexOf(fighter)], null));
    checkFoePpDropAndMark(foeTs, foePpBeforeTs, state.round);
    if (foeTs && foeTs._statUpClearedCount > 0) flushSpecStatUpCleared(foeTs, f, effectContext(state, log, damage, foeTs, f, null));
  }
  rt.startOrder = [fs[startSides[0]], fs[startSides[1]]];
  const preRoundStartPps = [snapshotMovePps(fs[0]), snapshotMovePps(fs[1])];
  procRoundStartSkillEffects(fs, selected, (self, target, extra) =>
    effectContext(state, log, damage, self, target, extra), data, experimentalPlan, startSides, f => isControlled(f) || isActionImmobilized(f) || queryRuleAny(RULE_CHANNELS.IMMOBILIZES_FIGHTER, { fighter: f, foe: fs[1 - fs.indexOf(f)], canUseMoveSlot }));
  rt.benchSnap = syncBenchGuard(state, rt.benchSnap, log);
  checkFoePpDropAndMark(fs[0], preRoundStartPps[0], state.round);
  checkFoePpDropAndMark(fs[1], preRoundStartPps[1], state.round);

  let order = [challengerOf(state), 1 - challengerOf(state)];
  const gaveUp0 = !selected[0] || Boolean(selected[0].item) || selected[0].switch != null;
  const gaveUp1 = !selected[1] || Boolean(selected[1].item) || selected[1].switch != null;
  const bothGaveUp = gaveUp0 && gaveUp1;
  const anyGaveUp = gaveUp0 || gaveUp1;
  const bothItems = (Boolean(selected[0]?.item) || selected[0]?.switch != null) && (Boolean(selected[1]?.item) || selected[1]?.switch != null);
  const priority = anyGaveUp
    ? [0, 0]
    : resolveRoundPriorities(fs, selected, state, data, damage, log, true);
  if (anyGaveUp) {
    for (let s = 0; s < 2; s++) {
      if (selected[s] && !(s === 0 ? gaveUp0 : gaveUp1)) {
        if (fs[s].nextPriority) fs[s].nextPriority = 0;
        queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, { fighter: fs[s], foe: fs[1 - s], move: selected[s], state, approx: false, consumeNext: true });
      }
    }
  }
  for (let i = 0; i < 2; i++) {
    fs[i]._roundPriority = Number.isFinite(priority[i]) ? priority[i] : 0;
  }
  if (!bothItems) {
    if (anyGaveUp) {
      const isItemOrSwitch0 = Boolean(selected[0]?.item || selected[0]?.switch != null);
      const isItemOrSwitch1 = Boolean(selected[1]?.item || selected[1]?.switch != null);
      if (isItemOrSwitch0 && !isItemOrSwitch1) order = [0, 1];
      else if (isItemOrSwitch1 && !isItemOrSwitch0) order = [1, 0];
      else if (gaveUp0 && !gaveUp1) order = [1, 0];
      else if (gaveUp1 && !gaveUp0) order = [0, 1];
    } else {
      const spd0 = actingSpeed(fs[0], fs[1], state, selected[1], selected[0]);
      const spd1 = actingSpeed(fs[1], fs[0], state, selected[0], selected[1]);
      const tied = priority[0] === priority[1] && spd0 === spd1 && !bothForcedFirst(priority[0], priority[1]);
      const tieRoll = tied ? battleRandom(state) : 1;
      order = actingOrder(priority[0], priority[1], spd0, spd1, false, tieRoll, challengerOf(state));
    }
  }
  const firstSide = bothGaveUp
    ? challengerOf(state)
    : gaveUp0 !== gaveUp1
      ? (gaveUp0 ? 1 : 0)
      : order[0];
  const firstOrder = [firstSide, 1 - firstSide];
  rt.order = order;
  rt.firstSide = firstSide;
  rt.firstOrder = firstOrder;
  rt.priority = priority;
  const planRec = turnPlans.get(state);
  planRec.order = order;
  planRec.firstSide = firstSide;
  planRec.acted = state._roundActed;
  state._lastTurnFirstSide = firstSide;
  state._lastTurnBothForcedFirst = Boolean(!anyGaveUp && bothForcedFirst(priority[0], priority[1]));
  state._lastTurnBothItems = Boolean(bothItems);
  for (let k = 0; k < 2; k++) {
    const idx = firstOrder[k];
    const f = fs[idx], foe = fs[1 - idx];
    if (f.hp > 0 && foe.hp > 0 && canEmitTraitHook(f.traits, 'turnOrder')) {
      const foePpBeforeTo = snapshotMovePps(foe);
      foe._statUpClearedCount = 0;
      emit('turnOrder', effectContext(state, log, damage, f, foe, {movedFirst: firstSide === idx, hasFirstPriority: firstSide === idx}), f.traits);
      checkFoePpDropAndMark(foe, foePpBeforeTo, state.round);
      if (foe && foe._statUpClearedCount > 0) flushSpecStatUpCleared(foe, f, effectContext(state, log, damage, foe, f, null));
    }
  }
  rt.stageHolders = [traitsHaveHook(fs[0].traits, 'stageCheck'), traitsHaveHook(fs[1].traits, 'stageCheck')];
  if (fs[0].hp <= 0 || fs[1].hp <= 0) rtResolveDeathCheckpoint(rt, firstSide);
}

// `clone` defaults to the fast copy. Pass structuredClone to reproduce the previous stepBattle byte-for-byte.
export function stepBattle(previous, actions, data, clone = cloneBattleState, options = null) {
  if (Array.isArray(previous.teams)) {
    const teamsPrev = previous.teams;
    for (let s = 0; s < teamsPrev.length; s++) {
      const t = teamsPrev[s];
      for (let i = 0; i < t.length; i++) {
        if (!isPlayableMonsterId(t[i].monsterId)) throw Error('对局包含不受支持的精灵序号，请重新配置');
      }
    }
  } else {
    const fsPrev = previous.fighters;
    for (let i = 0; i < fsPrev.length; i++) {
      if (!isPlayableMonsterId(fsPrev[i].monsterId)) throw Error('对局包含不受支持的精灵序号，请重新配置');
    }
  }
  if (previous.result) throw Error('对局已经结束');
  if (previous.fighters.length !== 2) throw Error('需要双方配置');
  const silent = options?.silent === true;
  const meanRoll = options?.meanRoll === true;
  const state = (clone === cloneBattleState) ? cloneBattleState(previous, silent) : clone(previous);
  if (!state.data && data) Object.defineProperty(state, 'data', {value: data, enumerable: false, writable: true, configurable: true});
  if (!Array.isArray(actions) || actions.length !== 2) throw Error('需要同时提交双方行动');
  activeStepStates.push(state);
  try {
    if (state.phase === 'switch') {
      return runForcedSwitchPhase(state, actions, options, silent);
    }
    const selected = resolveSubmittedActions(state, state.fighters, actions, data);
    state.round++;
    const events = [];
    const log = silent ? noopLog : (text, detail = {}) => events.push({round: state.round, text, ...detail});
    const rt = createStepRuntime(state, data, log, silent, meanRoll);
    resolveVoluntarySwitchesAndTurnStart(rt, actions, selected, options, events);
    try {
      state.inBattlePhase = true;
      turnPlans.get(state).battleStarted = true;
      state._roundAtkDmg = 0;
      state.lastTurnSkillFailed = [false, false];
      for (let turn = 0; turn < 2; turn++) {
        if (!executeSingleTurnAction(rt, turn, selected)) break;
      }
    } finally {
      state.inBattlePhase = false;
    }
    return resolvePostActionAndRoundEnd(rt, events);
  } finally {
    ACTIVE_STEP_DAMAGE.delete(state);
    activeStepStates.pop();
  }
}

function executeSingleTurnAction(rt, turn, selected) {
  const {
    state, fs, data, log, silent, meanRoll, order, firstSide, firstOrder, priority,
    damage, heal, tryImmediateRebirthCb, makeSkillActionCtx, stageHolders,
  } = rt;
  {
    syncShenhunStatusFlags(state);
    if (turn > 0) rtFlushQiaoPending(rt);
    const i = order[turn], self = fs[i], target = fs[1 - i];
    let move = selected[i];
    const hasFirstPrio = firstSide === i;
    rt.activeActor = -1;
    if (self.hp <= 0 || target.hp <= 0) return false;
    if (stageHolders[0] || stageHolders[1]) { rtStageCheckpoint(rt, rt.lastActor); rt.lastActor = i; }
    if (canEmitTraitHook(self.traits, 'actionStart')) {
      emit('actionStart', effectContext(state, log, damage, self, target, {turnIndex: turn, move, side: i, hasFirstPriority: hasFirstPrio}, data), self.traits);
      if (self.hp <= 0 || target.hp <= 0) { rtResolveDeathCheckpoint(rt, i); return false; }
    }
    // 「对手行动开始时」：当前行动者是对方的对手，先结算对方身上的毒/烧等。
    if (target.statuses && target.statuses.length > 0) {
      tickStatusesOnOpponentActionStart(target, self, {damage, heal, random: () => battleRandom(state), log});
      rtResolveDeathCheckpoint(rt, i);
      if (self.hp <= 0 || target.hp <= 0) return false;
    }
    if (self.lastDamageDealt) self.lastDamageDealt = 0;
    rt.activeActor = i;
    try {
    if (!move) { if (!silent) log(`${self.name} 的技能 PP 已耗尽，本回合等待`); return true; }
    if (move.switch != null) return true;
    if (move.item === 'hp') {
      const h = heal(self, 250);
      if (!silent) log(`${self.name} 使用体力药，恢复 ${h} HP（本回合不出招）`, {side: i, item: 'hp'});
      return true;
    }
    if (move.item === 'pp') {
      const restored = self.moves.map(slot => {
        if (slot.locked || slot.maxPp === 0) return {moveId: slot.id, amount: 0};
        const max = slot.maxPp != null ? slot.maxPp : getMoveById(data, slot.id).MaxPP;
        const amount = Math.max(0, Math.min(20, max - slot.pp));
        slot.pp += amount;
        return {moveId: slot.id, amount};
      });
      if (!silent) log(`${self.name} 使用 PP 药，全部携带技能各恢复最多 20 PP（本回合不出招）`, {side: i, item: 'pp', restored});
      return true;
    }
    state._roundChoseSkill[i] = true;
    if (isControlled(self) || isActionImmobilized(self) || queryRuleAny(RULE_CHANNELS.IMMOBILIZES_FIGHTER, { fighter: self, foe: target, canUseMoveSlot })) {
      if (!silent) log(`${self.name} ${isControlled(self) ? '处于控制类异常' : queryRuleAny(RULE_CHANNELS.IMMOBILIZES_FIGHTER, { fighter: self, foe: target, canUseMoveSlot }) ? '处于骑士决斗且无可用第五技能' : '处于无法行动状态'}，本回合无法出招`, {side: i});
      return true;
    }
    let slot = null;
    for (let m = 0; m < self.moves.length; m++) {
      if (self.moves[m].id === move.ID) { slot = self.moves[m]; break; }
    }
    if (!slot) { if (!silent) log(`${self.name} 本回合未持有原定技能，跳过行动`); return true; }
    const duelConv = queryRuleFirst(RULE_CHANNELS.CONVERT_SELECTED_MOVE, { fighter: self, foe: target, move, slot, data, canUseMoveSlot, getMoveById, log });
    if (duelConv?.immobilized) return true;
    if (duelConv) {
      move = duelConv.move;
      slot = duelConv.slot;
    }
    if (hasOverclock(self)) {
      slot.pp = move.MaxPP;
      if (!silent) log(`${self.name} 处于超频，恢复「${move.Name}」全部 PP`);
    }
    if (slot?.fifth && blocksFifthSkill(self)) {
      if (!silent) log(`${self.name} 处于沉默，第五技能无法使用`);
      return true;
    }
    if (slot?.fifth && self.traitState?.['wuxin:fifthLocked']?.a === 1) {
      if (!silent) log(`${self.name} 第五技能尚未解封，无法使用`);
      return true;
    }
    const freeNingjie = (self.traitState?.['leiyi:awaken']?.l ?? 0) > 0
      || (self.type === 223 && slot.id === 38626)
      || queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: self, slot, state });
    if (slot.pp <= 0 && !freeNingjie) { if (!silent) log(`${self.name} 的所选技能 PP 已耗尽，无法出招`); return true; }
    self._usedSkillRound = state.round;
    self._lastUsedMoveId = move.ID;
    state.roundUsedSkill[i] = true;
    state._roundActed[i] = true;
    const actedFirst = hasFirstPrio;
    const actedSecond = !hasFirstPrio && Boolean(state._roundActed[firstSide]);
    const actorMovedFirst = actedFirst ? true : actedSecond ? false : null;
    const moveTurnIndex = actedFirst ? 0 : actedSecond ? 1 : null;
    const foeMovedFirst = actedFirst ? false : actedSecond ? true : null;
    const foeTurnIndex = actedFirst ? 1 : actedSecond ? 0 : null;
    if (state._lastMoveSlotBySide) state._lastMoveSlotBySide[i] = slot;
    const wuweiActive = queryRuleAny(RULE_CHANNELS.FORCES_ZERO_PP_EXEC, { fighter: self, slot, state });
    const ppBefore = slot.pp;
    const wuweiForceExec = wuweiActive && ppBefore === 0;
    const resolvedMove = queryRuleFirst(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE, { fighter: self, move, data, getMoveById, state });
    if (resolvedMove) {
      move = resolvedMove;
    }
    const moveCat = Number(move.Category);
    if (moveCat === 1 || moveCat === 2) {
      state._roundAtkUsed = state.round;
    }
    const gemEffects = resolveGemEffects(slot.gemId, data?.gems);
    let freePpRule = null;
    for (let g = 0; g < gemEffects.length; g++) {
      if (gemEffects[g].id === 1703) { freePpRule = gemEffects[g]; break; }
    }
    const ppSavedByGem = freePpRule && battleRandom(state) * 100 < freePpRule.args[0];
    if (self.moves?.length && slot?.id) {
      let maxAtkPp = -Infinity, minAtkPp = Infinity, hasAtk = false;
      for (let m = 0; m < self.moves.length; m++) {
        const s = self.moves[m];
        if (s._cat === 1 || s._cat === 2) {
          hasAtk = true;
          if (s.pp > maxAtkPp) maxAtkPp = s.pp;
          if (s.pp < minAtkPp) minAtkPp = s.pp;
        }
      }
      if (hasAtk) {
        slot._wasHighestPpAtk = slot.pp === maxAtkPp;
        slot._wasLowestPpAtk = slot.pp === minAtkPp;
      } else {
        slot._wasHighestPpAtk = false;
        slot._wasLowestPpAtk = false;
      }
    } else {
      slot._wasHighestPpAtk = false;
      slot._wasLowestPpAtk = false;
    }
    const freePpConsumeReason = queryRuleFirst(RULE_CHANNELS.FREE_PP_SLOT, {
      fighter: self, target, slot, move, state, phase: 'consume', random: () => battleRandom(state),
    });
    let naturalPpFreeReason = null;
    if (typeof freePpConsumeReason === 'string' && freePpConsumeReason) naturalPpFreeReason = silent ? '1' : freePpConsumeReason;
    else if (ppSavedByGem) naturalPpFreeReason = silent ? '1' : `${self.name} 触发活力维持宝石，本次未消耗 PP`;
    else if (self.type === 223 && (self.traitState?.['counter:shentu']?.n ?? 0) > 0) naturalPpFreeReason = silent ? '1' : `${self.name} 处于神灵系，使用技能不消耗 PP`;
    if (!silent) log(`${self.name} 使用「${move.Name}」`, {side: i, moveId: move.ID});
    const plan = self.experimental ? experimentalPlan(move, data) : {effects: parseEffects(move), warnings: []};
    let effects = gemEffects.length ? [...plan.effects, ...gemEffects] : plan.effects;
    let retryPower = 0;
    const retryWeiershi = hook => {
      if (!effects.some(e => e.id === 2501) || self.hp <= 0 || target.hp <= 0) return false;
      const retry = effectContext(state, log, damage, self, target, {move, side: i, slot}, data);
      applySkillHook(hook, effects.filter(e => e.id === 2501), retry);
      retryPower = retry.retryPower;
      effects = effects.filter(e => e.id === 2490);
      return retryPower > 0;
    };
    if (!silent && plan.warnings.length) {
      for (const warning of plan.warnings) log(`实验限制：${warning}`, {side: i, moveId: move.ID, kind: 'limitation'});
    }
    const tracker = {actor: self, used: false};
    activeSkillHealTracker.set(state, tracker);
    if ((moveCat === 1 || moveCat === 2) && queryRuleAny(RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF, { attacker: self, defender: target, move, state })) {
      self._blockAttackDebuffs = true;
    }
    runFoeSkillPreCastHooks({
      state, data, self, target, move, i, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx,
    });
    const targetPpBefore = snapshotMovePps(target);
    state._deferGaiaReflect = true;
    try {
    // Batch 5: the defender's soul may void this skill after PP is paid and before any of its effects.
    let {negated} = runFoeSkillNegationHooks({
      state, log, self, target, move, slot, ppBefore, i, foeTurnIndex, foeMovedFirst, hasFirstPrio, actedFirst,
      makeCtx: makeSkillActionCtx,
    });
    const {
      mustHit: beforeMustHit,
      ignoreAttackImmune: beforeIgnoreAtkImm,
    } = runAttackerBeforeSkillHooks({
      self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, ppBefore, makeCtx: makeSkillActionCtx,
    });
    // 防守侧威力阈值拦截通道（如对手使用低威力攻击技触发控场/攻击免疫）
    if (!negated && (moveCat === 1 || moveCat === 2) && hasBattleRule(state, RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD)) {
      const sjCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
      const sjRes = queryRuleFirst(RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD, {
        state, target, attacker: self, move, ctx: sjCtx, log,
      });
      if (sjRes?.slept) {
        state.lastTurnSkillFailed[i] = true;
        if (!silent) log(`${self.name} 因对手魂印陷入睡眠，本次出手被打断`);
        return true;
      }
      if (sjRes?.blocked) {
        const preIgnoresAtk = beforeIgnoreAtkImm || skillEffectIgnoresAttack(effects)
          || (self.effects || []).some(e => !e.delay && e.spec?.op === 'ignoreAttackImmune' && (e.hits == null || e.hits > 0));
        if (!preIgnoresAtk) {
          negated = true;
        } else {
          if (!silent) log(`${self.name} 无视了 ${target.name} 魂印的攻击免疫`);
        }
      }
    }
    const bafangActive = queryRuleAny(RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION, { fighter: self, target, move, state });
    // 「使用」也包括被对手魂印无效（狮盔 / 龙威，时点表「命中前」）：本技能的 onUse 效果照常结算，
    // 「技能使用成功时」类（4 / 5 / 585，'voided' hook）也结算；只在 miss 时触发的效果（如 1282）不结算。
    if (effectsHaveHook(effects, 'onUse'))
      procOnUse(effects, effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot}));
    // 打盔/技能无效出口的暴击破防（官方口径：只有 miss 阻止暴击，打狮盔/技能无效照样判定暴击并破除防御/特防正强化）。
    const tryNegatedCritDefenseBreak = () => {
      const cat = Number(move.Category);
      if (!(cat === 1 || cat === 2) || target.hp <= 0) return;
      const defKey = cat === 1 ? 'def' : 'spDef';
      if ((target.stages?.[defKey] ?? 0) <= 0) return;
      let critOnNegated = forcedCritAgainst(target) || takeMustCrit(self, state, i) || queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: self, target, side: i, state });
      if (!critOnNegated) {
        let chance = Math.max(critChance(move, effects), fighterCritBonus(self));
        const forced = self.traits?.length ? traitMustCrit(self, target, state) : null;
        if (forced != null) chance = Math.max(chance, forced / 100);
        if (chance > 0) {
          const critDraw = battleRandom(state);
          critOnNegated = meanRoll ? chance >= 0.5 : critDraw < chance;
        }
      }
      if (critOnNegated) {
        applyCritDefenseBreak(target, cat, log);
      }
    };
    let wuweiNegatedRed = false;
    if (negated && !bafangActive) {
      if (wuweiForceExec) {
        wuweiNegatedRed = true;
        if (!silent) log(`${self.name} 使用 0 PP 技能触发强制执行，无视技能无效`);
      } else {
        state.lastTurnSkillFailed[i] = true;
        if (Number(move.Category) === 4) self.statusFailedRound = state.round;
        if (!silent) log(`${self.name} 的「${move.Name}」因对手魂印失效`, {side: i, moveId: move.ID});
        tryNegatedCritDefenseBreak();
        if (!retryWeiershi('voided')) {
          runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx, attackBlocked: moveCat === 1 || moveCat === 2});
          return true;
        }
      }
    }
    runActionSkillAuraPhase({
      self, target, move, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx, state,
    });
    if (self.hp <= 0 || target.hp <= 0) return true;
    if (!bafangActive && !wuweiForceExec && shishenCancelsStatusMove(self, move, () => battleRandom(state), log)) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      return true;
    }
    const forceSkillExec = queryRuleAny(RULE_CHANNELS.FORCE_SKILL_EXECUTION, { fighter: self, target, move, state });
    if (!bafangActive && !wuweiForceExec && !forceSkillExec && statusMoveBlockedByAura(self, move, () => battleRandom(state), log, target)) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      return true;
    }
    if (!bafangActive && !wuweiForceExec && Number(move.Category) === 4 && queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_SKILL_PRE_HIT, { attacker: self, defender: target, move, state, log: silent ? null : log })) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      return true;
    }
    // Effect 2380 (圣光莫妮卡 繁嚣此寂): 下 N 次暴击视为命中并强制执行命中效果
    const forceHitCritFx = (moveCat === 1 || moveCat === 2) && self.effects?.length
      ? self.effects.find(e => !e.delay && e.spec?.op === 'forceHitCrit' && e.spec.left > 0)
      : null;
    let forcedCritBy2380 = false;
    if (!bafangActive && attackMoveBlockedByAura(self, move, log, target)) {
      if (forceSkillExec) {
        if (!silent) log(`${self.name} 处于觉醒状态，技能命中效果强制生效`);
      } else if (forceHitCritFx && (hasMustCrit(self, state, i) || forcedCritAgainst(target))) {
        forceHitCritFx.spec.left -= 1;
        if (forceHitCritFx.spec.left <= 0) self.effects = self.effects.filter(e => e !== forceHitCritFx);
        forcedCritBy2380 = true;
        if (!silent) log(`${self.name} 触发暴击强命，无视攻击无效并强制执行命中效果`);
      } else {
        state.lastTurnSkillFailed[i] = true;
        tryNegatedCritDefenseBreak();
        if (self.hp > 0 && target.hp > 0 && target.effects?.length && (moveCat === 1 || moveCat === 2)) {
          const trigCtx = effectContext(state, log, damage, target, self, {
            turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: false,
            movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio, attackBlocked: true,
          });
          procTriggers(target, trigCtx, 'foeAttack');
          procSpecTriggers(target, trigCtx, 'foeAttack');
          runRuleHooks(RULE_CHANNELS.ON_ATTACK_BLOCKED_PRE_HIT, { state, attacker: self, target, move, log, ctx: trigCtx });
        }
        if (!retryWeiershi('voided')) {
          runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx, attackBlocked: moveCat === 1 || moveCat === 2});
          return true;
        }
      }
    }
    // 使用技能时（技能命中前）规则通道：如 4510 卫岳、4355 终末大天使、4840 霞冠·星礼
    if (self.hp > 0 && target.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_BEFORE_HIT_CHECK)) {
      const preDefCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
      const preAtkCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot}, data);
      runRuleHooks(RULE_CHANNELS.ON_BEFORE_HIT_CHECK, { state, self, target, move, slot, preDefCtx, preAtkCtx, log });
    }
    const gemAcc = gemAccuracyModifier(gemEffects, (state.boss ?? 0) !== 0);
    // 蚩庸之锁（神觉·米斯蒂克在场时，每层视为命中等级-1）+ STAGE_VIEW 命中等级反转/无视（SE#1874 等）
    const ruleAccDelta = queryRuleSum(RULE_CHANNELS.ACCURACY_STAGE_DELTA, { attacker: self, defender: target, move, state });
    const accView = resolveMoveStageView(self, target, move, state);
    let rawAccStage = Math.max(-6, self.stages.accuracy + ruleAccDelta);
    if (accView.invertSelfDown && rawAccStage < 0) rawAccStage = -rawAccStage;
    else if (accView.ignoreSelfDown && rawAccStage < 0) rawAccStage = 0;
    const effectiveAccStage = gemAcc.ignoreDrop > 0 && rawAccStage < 0
      ? Math.min(0, rawAccStage + gemAcc.ignoreDrop)
      : rawAccStage;
    const moveAccBonus = hasBattleRule(state, RULE_CHANNELS.MOVE_ACCURACY_BONUS)
      ? queryRuleSum(RULE_CHANNELS.MOVE_ACCURACY_BONUS, { attacker: self, defender: target, move, state })
      : 0;
    const accWithChar = (move.Accuracy + moveAccBonus) * characteristicAccuracyMul(self);
    const hitChance = modifyAccuracyForStatus(self, move, Math.min(100, accWithChar * accuracyStageMultiplier(effectiveAccStage) + gemAcc.hitPct));
    // Defender-held evasion (426 / 432 / 78 ...) and attacker-held sure hits (81, 1860 ...). Without these effects the
    // checks below consume exactly the same random draws as before.
    const avoidDodge = missAvoidance(target, move);
    // Batch 29: soul hit modifiers (attacker hitCheck, defender defendHit). Empty for battles without such souls.
    const soulHit = traitHitModifiers(self, target, (holder, other) => {
      const hSide = state.fighters.indexOf(holder);
      const isActor = hSide === i;
      return effectContext(state, log, damage, holder, other, {
        turnIndex: isActor ? moveTurnIndex : foeTurnIndex,
        move,
        movedFirst: isActor ? actorMovedFirst : foeMovedFirst,
        hasFirstPriority: firstSide === hSide,
      });
    });
    const dodgeTotal = soulHit.dodgePct ? Math.min(100, avoidDodge + soulHit.dodgePct) : avoidDodge;
    const hitNeeded = soulHit.hitDelta ? Math.max(0, hitChance + soulHit.hitDelta) : hitChance;
    let mustHitByMove = false;
    let mustMissByMove = false;
    if (effectsHaveHook(effects, 'accuracy')) {
      const accuracyCtx = effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot});
      applySkillHook('accuracy', effects, accuracyCtx);
      mustHitByMove = accuracyCtx.mustHit === true;
      mustMissByMove = accuracyCtx.mustMiss === true;
    }
    const sure = bafangActive || wuweiForceExec || beforeMustHit || Boolean(move.MustHit) || mustHitByMove || soulHit.mustHit || sureHitAura(self, move) || queryRuleAny(RULE_CHANNELS.FORCE_MUST_HIT, { fighter: self, target, move, state });
    const auraMiss = foeAuraForcesMiss(target, actedSecond ? firstSide : -1, 1 - i);
    const dodged = () => dodgeTotal >= 100 || (dodgeTotal > 0 && battleRandom(state) * 100 < dodgeTotal);
    if (!retryPower && ((!bafangActive && !wuweiForceExec && mustMissByMove) || (!sure && (auraMiss || dodged() || battleRandom(state) * 100 >= hitNeeded)))) {
      let rescuedBy2380 = false;
      if (forceHitCritFx && !forcedCritBy2380) {
        const preCrit = hasMustCrit(self, state, i) || forcedCritAgainst(target)
          || battleRandom(state) < Math.max(critChance(move, effects), fighterCritBonus(self));
        if (preCrit) {
          forceHitCritFx.spec.left -= 1;
          if (forceHitCritFx.spec.left <= 0) self.effects = self.effects.filter(e => e !== forceHitCritFx);
          forcedCritBy2380 = true;
          rescuedBy2380 = true;
          log(`${self.name} 触发暴击强命，本次致命一击视为命中`);
        }
      }
      if (!rescuedBy2380 && !retryWeiershi('miss')) {
        state.lastTurnSkillFailed[i] = true;
        if (Number(move.Category) === 4) self.statusFailedRound = state.round;
        log('未命中');
        // Miss hook (1282 / 2365): runs only when a move with that effect misses.
        if (effectsHaveHook(effects, 'miss')) applySkillHook('miss', effects, effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}));
        // Batch 10 miss-safe hooks: 1255 每回合用技判定、1240 圣谱下1次技能、苍茫树海对方用技、光螳螂<280/玛洛迪斯<300/米修莉/列奥尼达/格劳瑞 afterSkill
        const missCtx = effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, dealt:0, hit:false, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data);
        runRegisteredSpecOpsForPhase(self, SPEC_OP_PHASES.MISS, missCtx);
        runRuleHooks(RULE_CHANNELS.ON_SKILL_FAILED, {
          self, target, move, state, ctx: missCtx, reason: 'miss', slot, attackBlocked: false,
        });
        runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
          phase: 'failed', state, actor: self, actorSide: i, defender: target, defenderSide: 1 - i,
          move, ctx: missCtx, damage, log,
          clearRound: t => clearRoundEffects(t),
          canStage: (w, d) => canStageForFighter(state, w, d, { self: target, target: self }),
        });
        // Batch 29r2 (status): the defender's soul sees an attack that missed it (foeMiss nodes, e.g. 121).
        if (target.traits?.length && [1, 2].includes(Number(move.Category)))
          emit('foeMiss', effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio}), target.traits);
        onEvadeMissHeal1023(target, self, move, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data));
        if ([1, 2].includes(Number(move.Category)) && target.hp > 0 && self.hp > 0 && target.effects?.length) {
          procTriggers(target, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: false, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data), 'attackMiss');
        }
        return true;
      }
    }
    if (!bafangActive && !wuweiForceExec && blindCancelsAttack(self, move, () => battleRandom(state), log)) {
      state.lastTurnSkillFailed[i] = true;
      const blindCtx = effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, dealt:0, hit:false, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data);
      runRuleHooks(RULE_CHANNELS.ON_SKILL_FAILED, {
        self, target, move, state, ctx: blindCtx, reason: 'blind', slot, attackBlocked: false,
      });
      return true;
    }
    // 技能命中时（时点一览 §5.1）：攻击技能命中即解除睡眠，早于技效时与变威力判定；闪避未触发类（如 1235）在技效时断回合前结算
    if (moveCat === 1 || moveCat === 2) {
      maybeWakeFromSleep(target, move, log);
      if (target.hp > 0 && self.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_ATTACK_HIT_PRE_DAMAGE)) {
        const onHitDefCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: true, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
        runRuleHooks(RULE_CHANNELS.ON_ATTACK_HIT_PRE_DAMAGE, { state, self, target, move, onHitDefCtx, log });
      }
      if (target.hp > 0 && self.hp > 0 && target.effects?.length) {
        procTriggers(target, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: true, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data), 'evadeFailed');
      }
      // 2231 (帝录天锋 锋毫浸血雨): 下 N 回合攻击命中时（早于技能效果时）消耗自身 1/frac 当前体力并造成等量百分比伤害
      if (target.hp > 0 && self.hp > 1 && self.effects?.length) {
        let has2231 = false;
        for (let k = 0; k < self.effects.length; k++) {
          const fx = self.effects[k];
          if (!fx.delay && (fx.turns == null || fx.turns > 0) && fx.spec?.op === 'onHitSelfHpPink') { has2231 = true; break; }
        }
        if (has2231) {
          const hitCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot}, data);
          for (const fx of [...self.effects]) {
            if (!fx.delay && (fx.turns == null || fx.turns > 0) && fx.spec?.op === 'onHitSelfHpPink') {
              const cost = Math.min(self.hp - 1, Math.floor(self.hp / Math.max(1, fx.spec.frac ?? 2)));
              if (cost > 0) {
                self.hp -= cost;
                applyChanneledDamage(hitCtx, target, cost, 'percent');
              }
              if (target.hp <= 0) break;
            }
          }
          if (target.hp <= 0) return true;
        }
      }
    }
    if (moveCat === 4 && (state.boss ?? 0) === 0 && self.hp > 0 && target.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_BEFORE_STATUS_SKILL)) {
      const statusSkillCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, slot}, data);
      runRuleHooks(RULE_CHANNELS.ON_BEFORE_STATUS_SKILL, {
        state, self, target, move, ctx: statusSkillCtx, applyDamage: true,
        onStatUpCleared: () => {
          procStatUpClearedAuras(target, self, 1, statusSkillCtx);
          flushSpecStatUpCleared(target, self, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i}));
        },
      });
    }
    const foeHadStatUpBeforeSkill = hasStatUp(target);
    const strike = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, power: move.Power, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot, ignoreAttackImmune: beforeIgnoreAtkImm, foeHadStatUpBeforeSkill, actionPriority: priority[i]}, data);
    if (retryPower) strike.power = retryPower;
    // 5000 圣光吟诵 1236：对手使用攻击技能造成伤害前（早于对手断回合）附加对手最大体力 1/3 百分比伤害
    if ((moveCat === 1 || moveCat === 2) && target.hp > 0 && self.hp > 0) {
      runRegisteredSpecOpsForPhase(
        target,
        SPEC_OP_PHASES.FOE_ATTACK_PRE,
        () => effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data),
      );
      if (self.hp <= 0) return true;
    }
    if (effectsHaveHook(effects, 'beforeAttack')) applySkillHook('beforeAttack', effects, strike);
    if (self.hp > 0 && target.hp > 0) {
      runRuleHooks(RULE_CHANNELS.PRE_SKILL_HIT, {
        state,
        self,
        target,
        move,
        strike,
        log,
        random: () => battleRandom(state),
        damage,
        heal,
        clearRound: clearRoundEffects,
        blocksStatus: (victim, sid) => strike.blocksStatus?.(victim, sid) ?? false,
        approx: false,
      });
    }
    // 攻击命中前攻击方增幅/威力修正通道
    if ([1, 2].includes(Number(move.Category))) {
      runRuleHooks(RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE, {
        state, self, target, move, turnIndex: moveTurnIndex, strike, log, applyOutgoingAmp,
      });
    }
    // 条件变威力 SE#882 与同技前置吸强(1012)/消强(794)联动（Gap Audit L100）：先执行排在 882 之前的 1012/794，再计算 882 变威力
    const earlySkillEffectSet = new Set();
    if ([1, 2].includes(Number(move.Category)) && move.SideEffect?.includes(882)) {
      const idx882 = effects.findIndex(e => e.id === 882);
      const earlyStageEffects = idx882 > 0
        ? effects.slice(0, idx882).filter(e => (e.id === 1012 || e.id === 794) && SKILL_EFFECTS.get(e.id)?.hooks.includes('skillEffect'))
        : [];
      if (earlyStageEffects.length) {
        const earlyCtx = effectContext(state, log, damage, self, target, {
          turnIndex: moveTurnIndex, move, side: i, dealt: 0, strikeDamage: 0, crit: false,
          hit: true, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
          targetHpBefore: target.hp, slot, ppBefore, variablePower: false, strike,
        }, data);
        applySkillHook('skillEffect', earlyStageEffects, earlyCtx);
        for (const e of earlyStageEffects) earlySkillEffectSet.add(e);
      }
    }
    applySkillHook('power', effects, strike);
    // 变威力（PVE 百科「变威力」；simulation-battle-system 引官方说明 L128）：本技能的命中效果改了威力，
    // 即按当前状态重新结算伤害。变威力不受烧伤等面板威力减半影响，结算靠前的增伤
    // （回合类「N 回合伤害提升」光环、魂印 / 特性的增伤与威力提升）无效；暴击时先破防再结算。
    let variablePower = Boolean(retryPower) || isVariablePower(move, move.Power, strike.power);
    strike.variablePower = variablePower;
    if (!variablePower) strike.power = modifyOutgoingPowerForStatus(self, move, strike.power);
    applySkillHook('outgoing', effects, strike);
    // Custom/direct outgoingMul overrides not using applyOutgoingAmp still enter AMP cleanly.
    let trackedExtraMul = 1;
    if (strike.ampExtraMuls && strike.ampExtraMuls.length > 0) {
      for (let k = 0; k < strike.ampExtraMuls.length; k++) trackedExtraMul *= strike.ampExtraMuls[k];
    }
    const trackedAmpMul = (1 + strike.ampAddPct / 100) * trackedExtraMul;
    const rawOutgoingMul = trackedAmpMul > 0 ? strike.outgoingMul / trackedAmpMul : 1;
    if (auraIgnoresFoeUp(self) || traitHasPassive(self, target, state, 'ignoreFoeUp')) strike.ignoreFoeUp = true;
    let traitOutgoingMul = 1;
    let traitIgnShield = false;
    let traitIgnAtkImm = false;
    let traitIgnDmgCap = false;
    if(self.traits?.length) {
      const beforeOut = strike.outgoingMul;
      const beforeTracked = strike._trackedOutMul ?? 1;
      const beforeAdd = strike.ampAddPct ?? 0;
      const beforePow = strike.power;
      const prevIgnShield = Boolean(strike.ignoreShield);
      const prevIgnAtkImm = Boolean(strike.ignoreAttackImmune);
      const prevIgnDmgCap = Boolean(strike.ignoreDamageCap);
      strike.ignoreShield = false;
      strike.ignoreAttackImmune = false;
      strike.ignoreDamageCap = false;
      emit('modifyOutgoing', strike, self.traits);
      if (strike.diluPower) {
        strike.power = beforePow * 2;
        strike.variablePower = variablePower = true;
      }
      traitIgnShield = Boolean(strike.ignoreShield);
      traitIgnAtkImm = Boolean(strike.ignoreAttackImmune);
      traitIgnDmgCap = Boolean(strike.ignoreDamageCap);
      strike.ignoreShield = prevIgnShield || traitIgnShield;
      strike.ignoreAttackImmune = prevIgnAtkImm || traitIgnAtkImm;
      strike.ignoreDamageCap = prevIgnDmgCap || traitIgnDmgCap;
      if (variablePower) {
        if (!strike.diluPower) strike.power = beforePow * (strike.unskippedPowerMul ?? 1);
        strike.outgoingMul = beforeOut;
        strike.ampAddPct = beforeAdd;
      } else if (strike.outgoingMul !== beforeOut && beforeOut > 0) {
        const deltaTracked = (strike._trackedOutMul ?? 1) / beforeTracked;
        const legacyMul = (strike.outgoingMul / beforeOut) / (deltaTracked > 0 ? deltaTracked : 1);
        if (Math.abs(legacyMul - 1) > 1e-9) traitOutgoingMul = legacyMul;
      }
    }
    if (canEmitTraitHook(target.traits, 'modifyFoeOutgoing')) {
      const foeSide=effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, power:strike.power, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio});
      foeSide.strike=strike;
      emit('modifyFoeOutgoing', foeSide, target.traits);
    }
    const gemFlatPower = !variablePower && [1, 2].includes(Number(move.Category)) && move.Power > 0 ? gemPowerBonus(gemEffects) : 0;
    const power=strike.power + gemFlatPower;
    let dealt=0;
    // Pre-HP-cap attack damage after shields and immunities. Suit thresholds read this, not overkill.
    let strikeDamage=0;
    let critHit=false;
    let attackResolved=false;
    const nonSkillIgnoreShield = traitIgnShield || queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: self, defender: target, move, state });
    let nonSkillIgnoreAttackImmune = beforeIgnoreAtkImm || traitIgnAtkImm || queryRuleAny(RULE_CHANNELS.BLOCKS_IMMUNE_GAIN, { fighter: target });
    const nonSkillIgnoreDamageCap = traitIgnDmgCap || traitHasPassive(self, target, state, 'ignoreDamageCap');
    const ignoreShield = skillEffectIgnoresShield(effects) || strike.ignoreShield || queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: self, defender: target, move, state });
    let ignoreAttackImmune = skillEffectIgnoresAttack(effects) || strike.ignoreAttackImmune || queryRuleAny(RULE_CHANNELS.BLOCKS_IMMUNE_GAIN, { fighter: target });
    const ignoreDamageCap = skillEffectIgnoresDamageCap(effects) || strike.ignoreDamageCap || traitHasPassive(self, target, state, 'ignoreDamageCap');
    const hpBeforeHit = target.hp;
    const effCat = strike.overrideCategory ?? move.Category;
    const effMove = effCat === move.Category ? move : {...move, Category: effCat};
    if (effCat !== move.Category && [1, 2].includes(effCat)) {
      maybeWakeFromSleep(target, effMove, log);
    }
    let striking = [1,2].includes(effCat) && power>0;
    // 时点一览 §5.1 第 19 步：克制(34)/星光·克制(929)后手重写红伤为当回合受击红伤 × mult
    const counterEff = effects.find(e => (e.id === 34 && !queryRuleAny(RULE_CHANNELS.BYPASS_COUNTER_REWRITE, { fighter: self, move, state })) || e.id === 929);
    if (counterEff && [1, 2].includes(effCat) && (self._roundRedDmgTaken ?? 0) > 0) {
      const mult = Math.max(1, counterEff.args?.[0] ?? 2);
      strike.counterRewriteAmount = Math.floor(self._roundRedDmgTaken * mult);
      striking = true;
    }
    // 连击（「1 回合做 x~y 次攻击」）：官方说明 L99《关于暴击对连击的影响》——一次伤害公式 ×N，
    // 浮动与暴击各只判定一次，增减伤、保底、护盾等按整段结算一次（simulation-battle-system）。
    const hitCount = striking ? skillHitCount(move, effects, ()=>battleRandom(state), Number.isFinite(priority[i]) ? priority[i] : 0, self, target) : 1;
    strike.hitCount = hitCount;
    let ignoredAttackImmune = false;
    let incoming = 0;
    let factor = 1;
    let roll = 1;
    let foeCritImmune = null;
    let critSuppressed = false;
    let earlyBreak = false;
    target._statUpClearedCount = 0;
    if(striking) {
      if (consumeIgnoreAttackImmuneAura(self, log)) { ignoreAttackImmune = true; nonSkillIgnoreAttackImmune = true; }
      consumeIgnoreReduceAura(self, strike, log);
      // Effect 2365 (王·龙予狂宴): 下 2 次使用攻击技能时将对手变为龙系（切换还原）
      const makeDragonFx = (self.effects || []).find(e => !e.delay && e.spec?.op === 'nextAttackMakeDragon' && e.spec.left > 0);
      if (makeDragonFx) {
        makeDragonFx.spec.left -= 1;
        if (makeDragonFx.spec.left <= 0) self.effects = self.effects.filter(e => e !== makeDragonFx);
        const drRes = setFighterType(state, target, 15, {source: self, temp: true, log});
        if (!drRes.blocked) {
          log(`${self.name} 将 ${target.name} 的系别变为龙系`);
        }
      }
      const convertsToDivine = self.type === 223 && (
        move.SideEffect?.includes(2603) || move.SideEffect?.includes(2468)
        || move.SideEffect?.includes(2604) || move.SideEffect?.includes(2605)
      );
      const effectiveMoveType = strike.overrideMoveType ?? (convertsToDivine ? 223 : move.Type);
      factor=strikeEffectiveness(strike,effectiveMoveType,target.type,data);
      // 薇尔诗 2500 (自然/光/冰/超能/神灵最优) 或 帝皇之戎 2581 (bestAltType)
      const altTypes = [...(strike.bestMoveTypes ?? [])];
      const altFx = (self.effects || []).find(e => !e.delay && e.spec?.op === 'bestAltType' && (e.hits == null || e.hits > 0));
      if (altFx) {
        altTypes.push(...(altFx.spec.types || []));
        if (altFx.hits != null) { altFx.hits -= 1; if (altFx.hits <= 0) self.effects = self.effects.filter(e => e !== altFx); }
      }
      for (const altT of altTypes) {
        const fAlt = strikeEffectiveness(strike, altT, target.type, data);
        if (fAlt > factor) factor = fAlt;
      }
      {
        factor = chainRuleNumber(RULE_CHANNELS.EFFECTIVE_TYPE_MULTIPLIER, {
          effectiveMoveType, self, target, side: i, state, data, strike, strikeEffectiveness,
        }, factor);
      }
      // 统一最小克制倍数通道（如 3577 光之惩戒·英卡洛斯：攻击技能克制系数至少为 2，含 0 倍与微弱，保留 >2 如 4 倍）
      const minTypeMult = queryRuleMax(RULE_CHANNELS.MIN_TYPE_MULTIPLIER, { attacker: self, defender: target, move, state }, { floor: false });
      if (minTypeMult > 0 && factor < minTypeMult) factor = minTypeMult;
      const maxTypeCap = queryRuleFirst(RULE_CHANNELS.MAX_TYPE_MULTIPLIER, { attacker: self, defender: target, move, state });
      if (typeof maxTypeCap === 'number' && maxTypeCap > 0 && factor > maxTypeCap) factor = maxTypeCap;
      strike.factor = factor;
      let same=strike.forceStab ? 1.5 : stabMultiplier(self.type,effectiveMoveType,data);
      if (self.traitState?.['passive:dragonStab']?.a === 1 && effectiveMoveType === 15) same = 1.5;
      // Effect 886 next-attack defense ignore & 1304 timed ignoreDefPct aura
      const defIgnFx = (self.effects || []).find(e => !e.delay && e.spec?.op === 'nextDefIgnore' && (e.hits == null || e.hits > 0));
      if (defIgnFx) {
        strike.defIgnorePct = Math.min(100, (strike.defIgnorePct ?? 0) + (defIgnFx.spec.pct ?? 0));
        self.effects = self.effects.filter(e => e !== defIgnFx);
      }
      for (const e of self.effects || []) {
        if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'ignoreDefPct' && e.spec.pct > 0) {
          strike.defIgnorePct = Math.min(100, (strike.defIgnorePct ?? 0) + e.spec.pct);
        }
      }
      const effAtkKey = strike.useMaxAtk && self.stats.atk > self.stats.spAtk ? 'atk' : (strike.useMaxAtk && self.stats.spAtk > self.stats.atk ? 'spAtk' : (effCat===1?'atk':'spAtk'));
      const atkOverride = hasBattleRule(state, RULE_CHANNELS.ATTACK_STAT_OVERRIDE)
        ? queryRuleFirst(RULE_CHANNELS.ATTACK_STAT_OVERRIDE, { fighter: self, target, move, state })
        : undefined;
      const atk = atkOverride !== undefined ? atkOverride : (attackStat(self,effAtkKey,target,strike.ignoreSelfDown ? 'ignore' : Boolean(strike.invertSelfDown), state) + (strike.extraAtkStat ?? 0));
      strike.attackStat = atk;
      const defNow=()=>defenseStat(target,effCat===1?'def':'spDef',strike.ignoreFoeUp,self,Boolean(strike.invertFoeUp),strike.foeDefStageShift ?? 0, state)*(1-(strike.defIgnorePct??0)/100);
      const rollDraw=battleRandom(state);
      roll=meanRoll ? 236/255 : (217+Math.floor(rollDraw*39))/255;
      const calcBase=def=>factor===0 ? 0 : Math.max(1, Math.floor(attackRollRaw(self.level, power, atk, def, factor, same, roll, 1)));
      const blockedByKillLock = (state.sideState?.[1 - i]?.foeNoDmgStatusTurns ?? 0) > 0;
      const blockedByTianjiRound = (self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && (e.spec?.op === 'tianjiNoAtkDmg' || e.spec?.op === 'noAtkDmg'));
      const blockedByComputeLimit = strike.computeLimitZero === true;
      const blockedByWuweiNegatedNonVar = wuweiNegatedRed && !variablePower;
      incoming = (hasSubjugated(self) || blockedByKillLock || blockedByTianjiRound || blockedByComputeLimit || blockedByWuweiNegatedNonVar) ? 0 : calcBase(defNow());
      if (wuweiForceExec && variablePower) {
        // 无为觉者 0 PP 变威力攻击可穿狮盔/龙威红伤挡伤（仍受无法造成伤害节点制约）
        ignoreAttackImmune = true;
        nonSkillIgnoreAttackImmune = true;
      }
      if (incoming > 0 && target.hp > 0) {
        const preIntercept = {
          state, attacker: self, defender: target, move, slot, side: i, strike, data, incoming, log,
          random: () => battleRandom(state),
          makeCtx: (who, other, extra) => effectContext(state, log, damage, who, other, {turnIndex: foeTurnIndex, move, side: 1 - i, ...extra}, data),
          intercepted: false,
        };
        if (queryRuleAny(RULE_CHANNELS.PRE_DAMAGE_INTERCEPT, preIntercept) || preIntercept.intercepted) {
          incoming = 0;
        }
      }
      if (hasSubjugated(self)) log(`${self.name} 处于臣服状态，无法造成攻击伤害`);
      if (blockedByKillLock) log(`${self.name} 受宁界之律制约，无法造成伤害`);
      if (ignoreAttackImmune && incoming > 0 && (target.attackImmuneHits > 0 || target.attackImmuneTurns > 0)) {
        ignoredAttackImmune = true;
      }
      critHit = forcedCritBy2380 || strike.sureCrit === true || strike.mustCrit === true || forcedCritAgainst(target) || takeMustCrit(self, state, i) || queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: self, target, side: i, state });
      if (!critHit) {
        let chance = critChance(effMove, effects);
        if (strike.extraCritRate != null) chance = Math.max(chance, strike.extraCritRate);
        chance = critWithBonuses(chance, self, strike);
        chance = Math.max(chance, fighterCritBonus(self));
        const forced=self.traits?.length?traitMustCrit(self,target,state):null;
        const traitCrit=Math.max(forced??0,strike.mustCritChance??0)/100;
        chance=Math.max(chance,traitCrit);
        if (chance > 0) {
          const critDraw = battleRandom(state);
          critHit = meanRoll ? chance >= 0.5 : critDraw < chance;
        }
      }
      // Batch 29 r2 (group B): defender crit immunity zeroes this hit in BLOCK (and reflects in DETECT) unless damageSuppress is active.
      // 伽玛星魂 / 乔列尼德首次暴击挡伤（INTERCEPT_CRIT_GUARD）已移至 damage-pipeline.mjs 9. BLOCK（20. 规范挡伤时点），
      // 避免早于 skillEffect / 暴击后置流程拦截并还原“暴击跳伽玛”与穿盔语义。
      foeCritImmune = critHit && incoming > 0 ? traitCritImmunity(target, self, state, () => battleRandom(state), turnInfoFor(state, target)) : null;
      critSuppressed = Boolean(strike.damageSuppress);
      if (!foeCritImmune && critHit && incoming > 0 && critDamageZero(target)) {
        foeCritImmune = {op: 'critDamageZero'};
        log(`${target.name} 免疫致命一击伤害`);
      }
      // 变威力与多段连击（L453/L99/L101）暴击：先破防，再按破防后的防御重新结算这一击（同一个浮动值，保留 693 等 AMP_EXTRA 与状态增伤）。
      const effectiveVarPower = variablePower || hitCount > 1;
      earlyBreak = effectiveVarPower && critHit && (!foeCritImmune || critSuppressed) && incoming > 0;
      if (earlyBreak) {
        applyCritDefenseBreak(target, effCat, log);
        incoming = calcBase(defNow());
      }
      const critReflectAmount = foeCritImmune?.reflect === true
        ? Math.floor(incoming * (200 + (strike.critDamagePct ?? 0)) / 100) * hitCount
        : 0;
      if (critHit && incoming > 0 && (!foeCritImmune || critSuppressed)) {
        if (critDamageImmune(target)) {
          log(`${target.name} 免疫致命一击的伤害加成`);
        } else {
          incoming = applyCritDamage(incoming, strike.critDamagePct, effectiveCritResist(target));
          log(`${self.name} 打出致命一击`);
        }
      }
      if (hitCount > 1) incoming *= hitCount;
      strike.variablePower = effectiveVarPower;
      strike.traitOutgoingMul = traitOutgoingMul;
      strike.rawOutgoingMul = rawOutgoingMul;
      strike.ignoreShield = ignoreShield;
      strike.ignoreAttackImmune = ignoreAttackImmune;
      strike.ignoreDamageCap = ignoreDamageCap;
      strike.foeCritImmune = foeCritImmune;
      strike.critReflectAmount = critReflectAmount;
      strike.critHit = critHit && (!foeCritImmune || critSuppressed);
    }
    if (self.hp > 0 && target.hp > 0) {
      const hasTraitSkillHit = canEmitTraitHook(self.traits, 'onSkillHit');
      const hasRuleSkillHit = hasBattleRule(state, RULE_CHANNELS.ON_SKILL_HIT);
      if (hasTraitSkillHit || hasRuleSkillHit) {
        const skillHitCtx = effectContext(state, log, damage, self, target, {
          turnIndex: moveTurnIndex, move, side: i, hit: true, crit: critHit,
          initialDamage: incoming, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
          slot, ppBefore, strike,
        }, data);
        if (hasTraitSkillHit) emit('onSkillHit', skillHitCtx, self.traits);
        if (hasRuleSkillHit) {
          runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, {
            state, self, target, move, effMove, cat: Number(move.Category),
            isAttack: [1, 2].includes(Number(move.Category)),
            ctx: skillHitCtx, log, strike,
          });
        }
      }
    }
    // ！技能效果时点！（时点一览 §5.1）：位于技能命中时（初伤公式）之后、增减伤/锁伤/挡伤/护盾/终伤之前。
    // 即时断回合等技能命中效果在此结算，回合类效果在生效前被断则当次不再生效；被封效果时同时屏蔽 skillEffect 与 afterAttack。
    const disableHitFx = !wuweiForceExec && (self.effects || []).find(e =>
      !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'disableHitEffects'
      && (!e.spec.attacksOnly || [1, 2].includes(Number(move.Category)))
    );
    const hitEffectsDisabledByDefenderAura = !wuweiForceExec && [1, 2].includes(Number(move.Category))
      && queryRuleAny(RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS, { defender: target, attacker: self, move, state, log });
    const hitEffectsDisabledByDefenderStatusAura = !wuweiForceExec && Number(move.Category) === 4
      && queryRuleAny(RULE_CHANNELS.DISABLES_FOE_STATUS_HIT_EFFECTS, { actor: self, defender: target, move, state, log });
    const hitEffectsDisabledByAura = Boolean(disableHitFx) || hitEffectsDisabledByDefenderAura || hitEffectsDisabledByDefenderStatusAura || queryRuleAny(RULE_CHANNELS.GLOBAL_EFFECT_SILENCE, { state });
    if (disableHitFx && disableHitFx.hits != null) {
      disableHitFx.hits -= 1;
      if (disableHitFx.hits <= 0) self.effects = self.effects.filter(e => e !== disableHitFx);
    }
    let hitEffectsDisabled = false;
    if (self._nextMoveNoEffect > 0 && !wuweiForceExec) {
      self._nextMoveNoEffect -= 1;
      hitEffectsDisabled = true;
      log(`${self.name} 本次技能附加效果因对手遗产效果失效`);
    } else if (hitEffectsDisabledByAura) {
      hitEffectsDisabled = true;
      log(`${self.name} 本次技能命中效果失效`);
    }
    if (hitEffectsDisabled && striking) {
      strike.ignoreShield = nonSkillIgnoreShield;
      strike.ignoreAttackImmune = nonSkillIgnoreAttackImmune;
      strike.ignoreDamageCap = nonSkillIgnoreDamageCap;
    }
    if (!hitEffectsDisabled && effectsHaveHook(effects, 'skillEffect')) {
      const skillFxCtx = effectContext(state, log, damage, self, target, {
        turnIndex: moveTurnIndex, move, side: i, dealt: 0, strikeDamage: 0, crit: critHit,
        hit: [1, 2].includes(effCat), movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
        targetHpBefore: hpBeforeHit, slot, ppBefore, variablePower, ignoredAttackImmune, strike,
        koEffectsBlocked: queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: self }),
        instantKill: tgt => executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts, noteKoFn: tryImmediateRebirthCb}),
      }, data);
      const remainingSkillFx = earlySkillEffectSet.size ? effects.filter(e => !earlySkillEffectSet.has(e)) : effects;
      if (remainingSkillFx.length) applySkillHook('skillEffect', remainingSkillFx, skillFxCtx);
      if ((strike.fallbackFloor > 0 || strike.preReduceFloor > 0) && !striking) {
        striking = true;
        incoming = Math.max(strike.fallbackFloor ?? 0, strike.preReduceFloor ?? 0);
        if (strike.fallbackFloor > 0) strike.damageFloor = strike.fallbackFloor;
      }
    }
    let attackResult = null;
    if(striking) {
      const shieldBeforePipe = target.shield ?? 0;
      const targetSide = 1 - i;
      let fengxieLayers = queryRuleSum(RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS, { state, target, targetSide, log });
      if (fengxieLayers > 0 && queryRuleAny(RULE_CHANNELS.OFF_FIELD_INTERCEPT, { state, sourceSide: targetSide, targetSide, log })) fengxieLayers = 0;
      const pipe = runAttackDamagePipeline({
        baseAmount: incoming,
        self, target, move: effMove, effects, data, state, turn: moveTurnIndex, side: i, order: firstOrder, firstSide,
        foeTurnIndex, foeMovedFirst,
        random: () => battleRandom(state), log,
        strike,
        effectContext, emit, applySkillHook, applyBlockGuards,
        applyShieldGuards: (t, amt, lg, opts) => applyShieldGuards(t, amt, lg, {...opts, fengxieLayers}),
        applyPink: (_who, amt) => Math.max(0, Math.floor(amt)),
        damage,
        clearRound: f => clearRoundEffects(f),
      });
      if (incoming > 0 && (pipe.blocked || pipe.preShieldAmount === 0)) {
        runRuleHooks(RULE_CHANNELS.ON_ATTACK_ZEROED_BY_DEFENSE, { state, attackerSide: i, attacker: self, defender: target, pipe, log });
      }
      if (pipe.blockedAmount > 0 && target.hp > 0) {
        runRuleHooks(RULE_CHANNELS.ON_DAMAGE_IMMUNED, { state, fighter: target, attacker: self, channel: 'attack', amount: pipe.blockedAmount, damage, meta: {}, log });
      }
      // Effects 816 / 2360 (reflectAttackExact): 免疫攻击伤害后反弹等量真实伤害
      if (pipe.blocked && pipe.blockedAmount > 0 && target.hp > 0 && self.hp > 0) {
        const reflFx = (target.effects || []).find(e => !e.delay && e.spec?.op === 'reflectAttackExact' && (e.hits == null || e.hits > 0));
        if (reflFx) {
          if (reflFx.hits != null) {
            reflFx.hits -= 1;
            if (reflFx.hits <= 0) target.effects = target.effects.filter(e => e !== reflFx);
          } else {
            target.effects = target.effects.filter(e => e !== reflFx);
          }
          const reflChannel = reflFx.spec?.channel ?? 'trueDamage';
          const rd = damage(self, pipe.blockedAmount, {
            channel: reflChannel,
            source: target,
            reflected: true,
            nonSkillDamage: reflChannel === 'direct',
          });
          log(`${target.name} 反弹免疫的攻击伤害，对 ${self.name} ${reflChannel === 'direct' ? `扣除 ${rd} 点体力` : `造成 ${rd} 点真实伤害`}`);
        }
      }
      if (shieldBeforePipe > 0 && (target.shield ?? 0) === 0 && target.hp > 0) {
        procShieldBreakAuras(target, self, effectContext(state, log, damage, target, self, {turnIndex: turn, move, side: 1 - i}));
        emitBattleEvent(state, BATTLE_EVENTS.SHIELD_BROKEN, {target, source: self, side: 1 - i});
      }
      if (!ignoredAttackImmune && (pipe.blocked || strike._tianjiNullified)) {
        ensureSideState(state, i).lastRoundAtkImmuned = state.round;
      }
      if (pipe.convertedToHeal > 0) {
        const healedHp = heal(target, pipe.convertedToHeal, {allowZeroHp: true});
        log(`${target.name} 将受到的 ${pipe.convertedToHeal} 点攻击伤害转化为自身体力，恢复 ${healedHp} 点体力`);
        attackResult = createDamageResult({
          channel: 'red', rawDamage: incoming, preShieldAmount: pipe.preShieldAmount, dealtDamage: 0, hpLoss: 0,
          shieldAbsorbed: pipe.shieldAbsorbed, prevented: true, convertedToHeal: pipe.convertedToHeal,
          crit: critHit, reason: 'converted_to_heal',
        });
      } else {
        // 特性·瞬杀：攻击命中且未被狮盔拦截时判定，改血节点早于红伤落实（可被对手保命/留1血响应）
        let effectivePipeAmt = pipe.amount;
        let shunshaOrigHp = 0;
        if (!pipe.blocked && factor > 0 && target.hp > 0 && self.characteristic === 'shunsha') {
          const instChance = effectiveCharacteristicChance(self, state, i);
          runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, { state, kind: 'char', side: i, chance: instChance, log });
          const instHit = instChance >= 100
            ? true
            : (!meanRoll && instChance > 0 && battleRandom(state) * 100 < instChance);
          if (instHit) {
            log(`${self.name} 触发「瞬杀」特性！`);
            if (!interceptInstantKill(state, self, target, log)) {
              shunshaOrigHp = target.hp;
              effectivePipeAmt = Math.max(effectivePipeAmt, target.hp);
            }
          }
        }
        if (effectivePipeAmt > 0) {
          const prevSkill = target.roundSkillDmg?.r === state.round ? target.roundSkillDmg.n : 0;
          target.roundSkillDmg = {r: state.round, n: prevSkill + effectivePipeAmt};
        }
        const spTreatAsLethal = queryRuleAny(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL, { fighter: target, source: self, channel: 'red', amount: effectivePipeAmt, state });
        const totalHitAmount = effectivePipeAmt + Math.max(0, shieldBeforePipe - (target.shield ?? 0));
        let piped = rtSoulSurvive(rt, target, self, enduresLethal(target, effectivePipeAmt, {attackerEndure: strike.enduresFoe === true, treatAsLethal: spTreatAsLethal, log}), turn, move, i, totalHitAmount);
        const redHpFloor = target.hp > 0 && piped > 0
          ? queryRuleMax(RULE_CHANNELS.HP_FLOOR, { fighter: target, source: self, channel: 'red', amount: piped, hpBefore: target.hp, state, move })
          : 0;
        if (redHpFloor > 0 && target.hp - piped < redHpFloor) {
          const keep = Math.min(redHpFloor, target.hp);
          piped = Math.max(0, target.hp - keep);
          if (!silent) log(`${target.name} 触发锁血效果，体力最低保留 ${keep} 点`);
          emitBattleEvent(state, BATTLE_EVENTS.HP_FLOOR_TRIGGERED, { fighter: target, source: self, channel: 'red', floor: keep });
        }
        strikeDamage += effectivePipeAmt;
        dealt = rtLoseHp(rt, target, piped);
        const survivedRedLethal = effectivePipeAmt > 0 && piped < effectivePipeAmt;
        attackResult = createDamageResult({
          channel: 'red', rawDamage: incoming, preShieldAmount: pipe.preShieldAmount,
          dealtDamage: effectivePipeAmt, hpLoss: dealt, shieldAbsorbed: pipe.shieldAbsorbed,
          prevented: Boolean(pipe.blocked), blockedAmount: pipe.blockedAmount,
          survivedLethal: survivedRedLethal, crit: critHit,
          reason: pipe.blocked ? 'blocked' : (dealt > 0 ? 'ok' : (pipe.shieldAbsorbed > 0 ? 'shield_absorbed' : 'zero')),
        });
        emitBattleEvent(state, BATTLE_EVENTS.DAMAGE_COMMITTED, {target, source: self, result: attackResult});
        if (effectivePipeAmt > 0 || dealt > 0) {
          target._roundRedDmgTaken = (target._roundRedDmgTaken ?? 0) + Math.max(dealt, effectivePipeAmt);
        }
        if ((effectivePipeAmt > 0 || dealt > 0) && hasBattleRule(state, RULE_CHANNELS.ON_RED_DAMAGE_COMMITTED)) {
          runRuleHooks(RULE_CHANNELS.ON_RED_DAMAGE_COMMITTED, {
            state, self, target, move, dealt, effectivePipeAmt, data, damage,
            heal: (who, amt, opts) => heal(who, amt, opts),
            makeDefCtx: () => effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data),
            log,
          });
        }
        if (dealt > 0) {
          state._roundAtkDmg = (state._roundAtkDmg ?? 0) + dealt;
          self._thisRoundAttackDmgDealt = (self._thisRoundAttackDmgDealt ?? 0) + dealt;
        }
        if (shunshaOrigHp > 0 && target.hp <= 0) {
          emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker: self, target, origHp: shunshaOrigHp, tgtSide: targetSide, blocked: false });
          if ((state.boss ?? 0) === 0 && hasBattleRule(state, RULE_CHANNELS.ON_INSTANT_KILL_DEFEAT)) {
            runRuleHooks(RULE_CHANNELS.ON_INSTANT_KILL_DEFEAT, { state, tgtSide: targetSide, attacker: self, target, log });
          }
        }
        if (dealt > 0) {
          if (target.lastAttackTakenRound !== state.round) target.previousAttackStat = target.lastAttackTakenRound === state.round - 1 ? target.lastAttackStat : null;
          target.lastAttackTaken = dealt;
          target.lastAttackStat = strike.attackStat ?? self.stats[Number(effMove.Category) === 2 ? 'spAtk' : 'atk'];
          target.lastAttackTakenRound = state.round;
        }
        // 特性·回神：体力降至 <= 1/8 最大体力时概率回满
        if (dealt > 0 && target.hp > 0 && target.hp * 8 <= target.maxHp && target.characteristic === 'huishen') {
          const hsChance = effectiveCharacteristicChance(target, state, targetSide);
          runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, { state, kind: 'char', side: targetSide, chance: hsChance, log });
          const hsHit = hsChance >= 100 ? true : (!meanRoll && hsChance > 0 && battleRandom(state) * 100 < hsChance);
          if (hsHit) {
            const g = heal(target, target.maxHp - target.hp);
            log(`${target.name} 触发「回神」特性，恢复 ${g} 点体力并回满`);
          }
        }
        // 特性·颤栗 / 静电（主动毒）：物攻命中未受狮盔拦截时判定，穿透抗性/次免/弹控/星执转化
        if (!pipe.blocked && factor > 0 && target.hp > 0 && self.hp > 0 && Number(move.Category) === 1
            && (self.characteristic === 'zhanli' || self.characteristic === 'jingdian')) {
          const toxCh = CHARACTERISTICS[self.characteristic];
          const toxChance = effectiveCharacteristicChance(self, state, i);
          runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, { state, kind: 'char', side: i, chance: toxChance, log });
          const toxHit = toxChance >= 100 ? true : (!meanRoll && toxChance > 0 && battleRandom(state) * 100 < toxChance);
          if (toxHit) {
            log(`${self.name} 触发「${toxCh.name}」特性`);
            if (queryRuleAny(RULE_CHANNELS.BLOCKS_ACTIVE_TOXIC_STATUS, { target, attacker: self, state, log })) {
              log(`${target.name} 魂印免疫抵挡了主动毒特性`);
            } else {
              applyStatus(target, toxCh.statusId, null, log, self, false, () => battleRandom(state), {activeToxic: true});
            }
          }
        }
        if (spTreatAsLethal && effectivePipeAmt >= hpBeforeHit && hpBeforeHit > 0) {
          grantAttackImmune(self, {hits: 1}, log);
        }
      }
      if (dealt > 0 && self.hp > 0 && target.hp > 0 && hasLeijie(self)) {
        const lj = damage(target, Math.floor(dealt * 0.6), {channel: 'trueDamage', source: self});
        if (lj > 0) log(`${self.name} 处于雷解状态，附加 ${lj} 点真实伤害`);
      }
      if (dealt > 0 && self.traits?.length) {
        const prev = self.roundAtkDealt?.r === state.round ? self.roundAtkDealt.n : 0;
        self.roundAtkDealt = {r: state.round, n: prev + dealt};
      }
      consumeOutgoingAuraCharges(self, move);
      if (dealt > 0 && pipe.canReflect) procDamageReflect(target, self, dealt, effectContext(state, log, damage, target, self, {turnIndex: turn, move, side: 1 - i}));
      attackResolved = true;
      if (strike.overrideCategory != null) strike._convertedAttackResolved = true;
      if (!silent) log(`${target.name} 受到 ${dealt} 点伤害（克制 ×${factor}${critHit?' · 致命一击':''}${hitCount>1?` · ${hitCount} 段`:''}）`,{damage:dealt,factor,roll,crit:critHit,hits:hitCount});
      if (critHit && (!foeCritImmune || critSuppressed) && !earlyBreak) applyCritDefenseBreak(target, effCat, log);
    } else if ([1, 2].includes(effCat)) {
      attackResolved = true;
    }
    // Effects tied to terminal attack damage resolve before the defender's after-hit effects.
    if (attackResolved && !hitEffectsDisabled && effectsHaveHook(effects, 'afterAttackDamage')) {
      applySkillHook('afterAttackDamage', effects, effectContext(state, log, damage, self, target, {
        turnIndex: moveTurnIndex, move, side: i, dealt, strikeDamage, strike, hit: true,
        crit: critHit, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, targetHpBefore: hpBeforeHit,
        damageResult: attackResult,
      }, data));
    }
    // Damage-based recovery uses actual attack HP loss.
    // No shield absorption/overkill/pink/true/DoT amounts enter this event.
    // A multi-hit move emits once, with the sum of HP removed by every hit that landed.
    if (dealt > 0 && self.hp > 0 && canEmitTraitHook(self.traits, 'afterAttackDamage'))
      emit('afterAttackDamage', effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, dealt, crit: critHit, hit: true, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, targetHpBefore: hpBeforeHit, damageResult: attackResult}), self.traits);
    if (attackResolved && [1, 2].includes(move.Category) && hasOnHitAura(target))
      procOnHit(target, effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio}));
    if (attackResolved) {
      maybeConvertFlammable(target, move, data, log, {random:()=>battleRandom(state)});
    }
    // 攻击方机制（华尔兹，#34）：同一时点上被攻击方先判定、攻击方后判定。
    // 先结算受击方：受击触发（batch 7）、对手技能后触发、魂印 afterHit / afterDamage；再结算攻击方的技能附加效果与魂印。
    self._statUpClearedCount = 0;
    const selfPpBeforeDef = snapshotMovePps(self);
    if (attackResolved) {
      runFoeHitReactionPhase({
        target, self, move, cat: Number(move.Category), dealt, crit: critHit,
        foeIdx: 1 - i, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx,
      });
    }
    runFoeTriggerPhase({
      target, self, move, cat: Number(move.Category), dealt, hit: attackResolved, crit: critHit,
      foeIdx: 1 - i, foeTurnIndex, foeMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx, withData: false,
    });
    if (Number(move?.Category) === 4 && move.item == null) {
      const peer = fs[1 - i];
      procStatOnOpponentStatus(peer, move, effectContext(state, log, damage, peer, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}));
    }
    if (attackResolved && target.traits?.length) {
      const hasOnDamaged = dealt > 0 && canEmitTraitHook(target.traits, 'onDamaged');
      const hasAfterHit = canEmitTraitHook(target.traits, 'afterHit');
      const hasAfterDamage = dealt > 0 && canEmitTraitHook(target.traits, 'afterDamage');
      if (hasOnDamaged || hasAfterHit || hasAfterDamage) {
        const received = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: true, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio});
        if (hasOnDamaged) emit('onDamaged', received, target.traits);
        if (target.hp > 0) {
          if (hasAfterHit) emit('afterHit', received, target.traits);
          if (dealt > 0 && hasAfterDamage) emit('afterDamage', received, target.traits);
        } else if (dealt > 0 && hasAfterHit && queryRuleAny(RULE_CHANNELS.ALLOW_KO_AFTER_HIT, { target, attacker: self, dealt, state })) {
          emit('afterHit', received, target.traits);
        }
      }
    }
    // 2026.11.20 官方修复 #4：攻击伤害触发的玄源之㡣非致死斩杀判定晚于受击方 afterHit（如 4950 御位反真伤先结算）
    if (attackResolved && dealt > 0 && target.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK)) {
      runRuleHooks(RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK, {
        state, attacker: self, victim: target, dealtAmt: dealt, fs, log, tryImmediateRebirth: tryImmediateRebirthCb,
      });
    }
    if (self && self._statUpClearedCount > 0) flushSpecStatUpCleared(self, target, effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio}));
    checkFoePpDropAndMark(self, selfPpBeforeDef, state.round);
    const koBlockedByDefeat = queryRuleAny(RULE_CHANNELS.BLOCKS_KO_EFFECTS, { fighter: self });
    const actx=effectContext(state, log, damage, self, target, {
      turnIndex:moveTurnIndex, move, side:i, dealt, strikeDamage, crit:critHit, hit:attackResolved, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio,
      targetHpBefore:(koBlockedByDefeat && target.hp <= 0) ? 0 : hpBeforeHit,
      slot, ppBefore, variablePower, ignoredAttackImmune,
      koEffectsBlocked: koBlockedByDefeat,
      instantKill: tgt => executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts, noteKoFn: tryImmediateRebirthCb}),
      _convertedAttackResolved: Boolean(strike._convertedAttackResolved),
      damageCapped: strike.damageCapped,
      actionPriority: priority[i],
      foeHadStatUpBeforeSkill,
      damageResult: attackResult,
    }, data);
    // 技能后置观测（afterAttack 前，如 5000 神灵救世光 1240 次数消耗）
    const hasFoeActionObserve = hasBattleRule(state, RULE_CHANNELS.ON_FOE_ACTION_OBSERVE);
    if (hasFoeActionObserve && self.hp > 0 && target.hp > 0) {
      runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
        phase: 'preAfterAttack', state, actor: self, actorSide: i, defender: target, defenderSide: 1 - i,
        move, ctx: actx, damage, log,
      });
    }
    if (!hitEffectsDisabled) {
      applySkillHook('afterAttack', effects, actx);
    }
    runActionPostAuraPhase({ self, target, actx, attackResolved, runHitTimedSpecs: true });
    if (hasFoeActionObserve) {
      runRuleHooks(RULE_CHANNELS.ON_FOE_ACTION_OBSERVE, {
        phase: 'postAfterAttack', state, actor: self, actorSide: i, defender: target, defenderSide: 1 - i,
        move, ctx: actx, damage, log,
        clearRound: t => clearRoundEffects(t),
        canStage: (w, d) => canStageForFighter(state, w, d, { self: target, target: self }),
      });
    }
    // 全局受击后印记结算通道（不限攻击方）
    if (attackResolved && [1, 2].includes(Number(move.Category)) && target.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_POST_ATTACK_DAMAGE_MARK)) {
      runRuleHooks(RULE_CHANNELS.ON_POST_ATTACK_DAMAGE_MARK, {
        state, attacker: self, target, move: effMove, dealt, ctx: actx, log,
      });
    }
    runAttackerAfterSkillTraitsPhase({ self, target, move, state, actx, attackResolved });
    if (target.hp > 0) {
      const hasFoeDoneRule = hasBattleRule(state, RULE_CHANNELS.ON_FOE_SKILL_COMPLETE);
      if (hasFoeDoneRule) {
        const foeDoneCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: attackResolved, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
        runRuleHooks(RULE_CHANNELS.ON_FOE_SKILL_COMPLETE, {
          self: target, foe: self, move, state, ctx: foeDoneCtx, actorMovedFirst,
        });
      }
    }
    // 行动结束时（时点一览 §5.1）：二代控场宝石 (756: 冰封/焚烬/感染/失明/失神) 在出手流程结束时结算，
    // 独立于己方回合类效果（被断回合不影响附加真正异常）；未命中/攻击失效/任一方倒下时不结算。
    if (self.hp > 0 && target.hp > 0 && gemEffects.length && effectsHaveHook(gemEffects, 'actionEnd')) {
      applySkillHook('actionEnd', gemEffects, actx);
    }
    runActionEndHooksPhase({ self, actx, data, getMoveById });
    if (target && target._statUpClearedCount > 0) flushSpecStatUpCleared(target, self, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}));
    self._statUpClearedCount = 0;
    if (attackResolved && dealt > 0 && target.hp > 0 && self.hp > 0 && canEmitTraitHook(target.traits, 'afterFoeAction') && !queryRuleAny(RULE_CHANNELS.DEFER_AFTER_FOE_ACTION, { defender: target, state })) {
      const selfPpBeforeAfa = snapshotMovePps(self);
      emit('afterFoeAction', effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: true, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}), target.traits);
      checkFoePpDropAndMark(self, selfPpBeforeAfa, state.round);
    }
    if (hasBattleRule(state, RULE_CHANNELS.ON_AFTER_FOE_ACTION)) {
      runRuleHooks(RULE_CHANNELS.ON_AFTER_FOE_ACTION, {
        state, attacker: self, defender: target, move, slot, side: i, turn, data, log,
        random: () => battleRandom(state),
        makeCtx: (who, other, extra) => effectContext(state, log, damage, who, other, {turnIndex: turn, move, ...extra}, data),
      });
    }
    // 乌拉诺斯 神王血契：3回合内攻击附70%面板速度百分比伤害 / 属性令随机1技能PP归零并回70%面板速度体力
    const bp = self.traitState?.['uranus:bloodPact'];
    if (bp?.n > 0 && self.hp > 0) {
      const val = Math.floor((bp.a ?? 0) * 0.7);
      if (val > 0) {
        if ([1, 2].includes(Number(move.Category)) && attackResolved && target.hp > 0) {
          const d = damage(target, val, {channel: 'percent', source: self});
          log(`${self.name}「神王血契」附加 ${d} 点百分比伤害`);
        } else if (Number(move.Category) === 4) {
          const avail = (target?.moves || []).filter(m => m.pp > 0);
          if (avail.length) {
            const pick = avail[Math.floor(battleRandom(state) * avail.length)];
            clearMoveSlotsPp(target, [pick], effectContext(state, log, damage, self, target, {}));
          }
          const pactCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i}, data);
          const g = skillHeal(pactCtx, self, val);
          log(`${self.name}「神王血契」令对手随机1技能PP归零并恢复 ${g} 点体力`);
        }
      }
    }
    // 龙琰 (1139) 自身目标异常解除后全回复
    const watch = self.traitState?.['longyan:cureWatch'];
    if (watch?.n === 1 && self.hp > 0 && !self.statuses?.some(s => s.id === watch.a)) {
      const g = restore(self, self.maxHp - self.hp);
      delete self.traitState['longyan:cureWatch'];
      log(`${self.name} 目标异常状态解除，恢复全部体力（+${g}）`);
    }
    } finally {
      if (hasBattleRule(state, RULE_CHANNELS.ON_SKILL_USED_FINALLY)) {
        runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, {
          state, self, target, side: i, move, slot, damage, heal, log, data,
          makeCtx: (who, other, extra) => effectContext(state, log, damage, who, other, { move, ...extra }, data),
          emitTrait: (hook, ctx, traits) => emit(hook, ctx, traits),
        });
      }
      // 自然扣除 PP 时点（时点一览 §5.1 行动结束时）：晚于技效时与行动后回 PP，故技效回满 PP 后仍会自然扣减。
      let ppPaidNow = 0;
      if (wuweiActive && slot) {
        const maxPp = slot.maxPp ?? getMoveById(data, slot.id)?.MaxPP ?? 0;
        slot.pp = Math.max(0, maxPp - slot.pp);
      } else if (slot) {
        const costNow = ppCost(target);
        const refunded = slot._ppRefunded ?? 0;
        const effectiveCost = Math.max(0, costNow - refunded);
        if (naturalPpFreeReason) {
          log(naturalPpFreeReason);
        } else if (effectiveCost > 0 && slot.pp > 0) {
          const beforeDeduct = slot.pp;
          slot.pp = Math.max(0, slot.pp - effectiveCost);
          ppPaidNow = beforeDeduct - slot.pp;
        }
      }
      if (slot && slot._ppRefunded) slot._ppRefunded = 0;
      if (canEmitTraitHook(self.traits, 'skillCast')) {
        const use = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot});
        use.ppPaid = ppPaidNow;
        emit('skillCast', use, self.traits);
      }
      state._deferGaiaReflect = false;
      checkFoePpDropAndMark(target, targetPpBefore, state.round);
      activeSkillHealTracker.delete(state);
      if (self._blockAttackDebuffs) self._blockAttackDebuffs = false;
      if (self._blockStatusInflict) self._blockStatusInflict = false;
      if (self._actionSkillGateIds) self._actionSkillGateIds = null;
      slot._wasHighestPpAtk = null;
      slot._wasLowestPpAtk = null;
      if (slot._pp2569Handled) slot._pp2569Handled = false;
      drainBattleEvents(state, {state, log, damage, heal, data});
      clearRegisteredSkillState(self);
      clearRegisteredSkillState(target);
      if (self.hp > 0 && hasBattleRule(state, RULE_CHANNELS.ON_ROUND_LIFECYCLE)) {
        runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
          phase: 'actionEndBlessing', fighter: self, state,
          ctx: effectContext(state, log, damage, self, target, {side: i}, data), log,
        });
      }
    }
    } finally {
      // 额外行动时点（时点一览 §5.1 / §5.2）：晚于行动结束后，早于机盖弹伤与死亡结算；被控跳过出手流程也会触发自动额外行动。
      if (self.hp > 0 && target.hp > 0 && canEmitTraitHook(self.traits, 'extraAction')) {
        emit('extraAction', effectContext(state, log, damage, self, target, {
          turnIndex: turn,
          side: i,
          choseSkill: Boolean(state._roundChoseSkill?.[i]),
          acted: Boolean(state._roundActed?.[i]),
          switched: Boolean(move?.switch != null),
          hasFirstPriority: hasFirstPrio,
        }, data), self.traits);
      }
      rtFlushPendingGaiaReflect(rt);
      rtResolveDeathCheckpoint(rt, i);
      rt.benchSnap = syncBenchGuard(state, rt.benchSnap, log);
      if ((turn === 0 || i === firstSide) && (fs[0].hp <= 0 || fs[1].hp <= 0)) rt.firstActorKilled = true;
    }
  }
  return true;
}

function resolvePostActionAndRoundEnd(rt, events) {
  const {
    state, fs, data, log, silent, order, firstSide, firstOrder, startOrder,
    damage, heal, stageHolders, foeNoDmgPreRound, roundLifecycleBag, makeSkillActionCtx,
  } = rt;
  const hasRoundLifecycle = hasBattleRule(state, RULE_CHANNELS.ON_ROUND_LIFECYCLE);
  // 行动阶段结束钩子（如 4644 克雷弗德 德莱赫默追击：选择了技能且无法行动的回合执行额外行动）
  if (hasBattleRule(state, RULE_CHANNELS.ON_ACTION_PHASE_END)) {
    for (let k = 0; k < 2; k++) {
      const s = order[k];
      if (fs[s].hp > 0 && fs[1 - s].hp > 0) {
        const actionEndCtx = effectContext(state, log, damage, fs[s], fs[1 - s], {side: s}, data);
        runRuleHooks(RULE_CHANNELS.ON_ACTION_PHASE_END, {
          state, self: fs[s], foe: fs[1 - s], side: s,
          choseSkill: Boolean(state._roundChoseSkill?.[s]),
          acted: Boolean(state._roundActed?.[s]),
          ctx: actionEndCtx, damage, heal, data, log,
        });
      }
    }
  }
  rt.activeActor = -1;
  rtFlushQiaoPending(rt);
  const firstActorKilled = rt.firstActorKilled;
  const endOrder = [fs[firstOrder[0]], fs[firstOrder[1]]];
  // 战阶结束时（先手方先判）：若先手方已造成击杀则跳过常规战阶结束；艾夏拉常之惩在自身阵亡战阶末结算
  if (!firstActorKilled) {
    for (let k = 0; k < 2; k++) {
      const f = endOrder[k];
      const fSide = fs.indexOf(f);
      if (fSide < 0) continue;
      const foeBpe = fs[1 - fSide];
      const foePpBeforeBpe = snapshotMovePps(foeBpe);
      if (foeBpe) foeBpe._statUpClearedCount = 0;
      if (f.hp > 0 && canEmitTraitHook(f.traits, 'battlePhaseEnd')) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, foeBpe, null), f.traits);
      } else if (f.hp <= 0 && canEmitTraitHook(f.traits, 'battlePhaseEnd') && queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: f, state, firstActorKilled: false })) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, foeBpe, null), f.traits);
      }
      // 天启星魂星盘转动当回合战阶结束：对手随机 1 项技能 PP 归零
      const dg = f.traitState?.['star:dialGuard'];
      if (f.hp > 0 && dg?.a === 1 && dg.l > 0) {
        const foe = foeBpe;
        const avail = (foe?.moves || []).filter(m => m.pp > 0);
        if (avail.length) {
          const pick = avail[Math.floor(battleRandom(state) * avail.length)];
          clearMoveSlotsPp(foe, [pick], effectContext(state, log, damage, f, foe, null));
          if (!silent) log(`${f.name} 星盘转动触发，尝试令 ${foe.name}「${pick.name || pick.id}」PP 归零`);
        }
      }
      if (f.hp > 0 && foeBpe?.hp > 0 && f.effects?.length) {
        const noHitCtx = effectContext(state, log, damage, f, foeBpe, { side: fSide, dealt: 0, crit: false, hit: false }, data);
        procTriggers(f, noHitCtx, 'noHitEnd');
      }
      checkFoePpDropAndMark(foeBpe, foePpBeforeBpe, state.round);
      if (foeBpe && foeBpe._statUpClearedCount > 0) flushSpecStatUpCleared(foeBpe, f, effectContext(state, log, damage, foeBpe, f, null));
    }
    if (hasRoundLifecycle) {
      runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
        phase: 'battlePhaseEnd', state, fs, endOrder, log, damage,
      });
    }
  } else {
    // 艾夏拉若在先手阶段阵亡，仍确保其常之惩可在战斗结束前触发
    for (let k = 0; k < 2; k++) {
      const f = endOrder[k];
      const fSide = fs.indexOf(f);
      if (fSide < 0) continue;
      if (f.hp <= 0 && f.traits?.length && queryRuleAny(RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END, { fighter: f, state, firstActorKilled: true })) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, fs[1 - fSide], null), f.traits);
      }
    }
  }
  // 死亡结算时点②（时点一览 §5.2 L423-429）：战阶结束时与额外行动之后统一结算机盖弹伤、反同归于尽与死亡效果
  rtFlushPendingGaiaReflect(rt);
  rtResolveDeathCheckpoint(rt, firstActorKilled ? firstSide : 1 - firstSide);
  // 回合结束后① → 回合数扣减点 → 回合结束后②（时点一览 §6-§8）：
  if ((stageHolders[0] && fs[0].hp > 0) || (stageHolders[1] && fs[1].hp > 0)) { rtStageCheckpoint(rt, rt.lastActor); rt.lastActor = -1; }
  // 回合结束时的同时点：先手方先结算（#34，用户确认）。
  for (let k = 0; k < 2; k++) {
    const f = endOrder[k];
    if (f.hp <= 0) continue;
    const fSide = fs.indexOf(f);
    if (fSide < 0) continue;
    const foeTe = fs[1 - fSide];
    const foePpBeforeTe = snapshotMovePps(foeTe);
    if (foeTe) foeTe._statUpClearedCount = 0;
    runTurnEndEffectsPhase({
      fighter: f,
      foe: foeTe,
      side: fSide,
      state,
      data,
      makeCtx: makeSkillActionCtx,
      getMoveById,
      afterTraits: hasRoundLifecycle
        ? () => runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'transferredTurnEnd', state, side: fSide, fighter: f, foe: foeTe, log })
        : null,
    });
    checkFoePpDropAndMark(foeTe, foePpBeforeTe, state.round);
    if (foeTe && foeTe._statUpClearedCount > 0) flushSpecStatUpCleared(foeTe, f, effectContext(state, log, damage, foeTe, f, null));
  }
  runRoundEndEventDrainPhase({ state, order: endOrder, log, damage, heal, data });
  rt.benchSnap = syncBenchGuard(state, rt.benchSnap, log);
  // 统一回合后置清算通道（如 4946 辰律、4947 不武等当回合获得的印记清算）
  if (hasBattleRule(state, RULE_CHANNELS.ON_POST_TURN_END)) {
    runRuleHooks(RULE_CHANNELS.ON_POST_TURN_END, { state, makeCtx: (f, foe) => effectContext(state, log, damage, f, foe, null) });
  }
  for (let s = 0; s < fs.length; s++) {
    const f = fs[s];
    const foe = fs[1 - s];
    if (f && f._statUpClearedCount > 0) {
      flushSpecStatUpCleared(f, foe, effectContext(state, log, damage, f, foe, { side: s }));
    }
  }
  // 蓓丽安特 星执者回合末回血 + 辛之印记/宁界惩罚回合递减 + 蚩庸之锁场下递减 + 亮节回 PP
  for (let k = 0; k < 2; k++) {
    const s = firstOrder[k];
    const ss = state.sideState?.[s];
    if (ss?.starKeeper?.active && ss.starKeeper.energy > 0 && fs[s].hp > 0) {
      const spend = Math.min(ss.starKeeper.energy, Math.max(150, Math.floor(ss.starKeeper.energy * 0.15)));
      ss.starKeeper.energy -= spend;
      const healed = heal(fs[s], spend);
      if (!silent) log(`星执者消耗 ${spend} 点能量，为 ${fs[s].name} 恢复 ${healed} 点体力（剩余能量 ${ss.starKeeper.energy}）`);
      if (ss.starKeeper.energy <= 0) {
        ss.starKeeper.active = false;
        delete ss.starKeeper.recordedStatusId;
        if (fs[s]._starConvertStatus !== undefined) fs[s]._starConvertStatus = null;
        if (!silent) log('星执者能量耗尽消失');
      }
    }
    if (ss?.foeNoDmgStatusTurns > 0 && ss.foeNoDmgStatusTurns <= foeNoDmgPreRound[s]) ss.foeNoDmgStatusTurns -= 1;
    if (ss?.switchInStatusTrap) {
      ss.switchInStatusTrap.turns -= 1;
      if (ss.switchInStatusTrap.turns <= 0) delete ss.switchInStatusTrap;
    }
    // 亮节：回合结束时为对手 PP 值为 0 的技能恢复 5 点 PP
    const sFx = fs[s].effects;
    if (fs[s].hp > 0 && fs[1 - s].hp > 0 && sFx && sFx.length > 0) {
      let hasLiangjie = false;
      for (let j = 0; j < sFx.length; j++) {
        const e = sFx[j];
        if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'liangjie') { hasLiangjie = true; break; }
      }
      if (hasLiangjie) {
        const opp = fs[1 - s];
        for (const sl of opp?.moves || []) {
          if (sl.pp === 0 && (sl.maxPp ?? 0) > 0) sl.pp = Math.min(sl.maxPp, 5);
        }
      }
    }
  }
  // 3739 苍茫树海回合结束时：在场玛洛迪斯全技能回 2 PP + 按每 210 临时体力上限触发灵魂指引
  for (let k = 0; k < 2; k++) {
    const s = firstOrder[k];
    if (hasRoundLifecycle) {
      runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
        phase: 'turnEndTeam', state, side: s, fighter: fs[s], foe: fs[1 - s],
        heal, damage, random: () => battleRandom(state), log,
      });
      // 3291 瀚宇星皇 星皇之赐兜底（本回合被控/切宠/吃药未进出招 finally 时补结算 1/8 回血）
      if (fs[s].hp > 0) {
        runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, {
          phase: 'turnEndBlessing', fighter: fs[s], state,
          ctx: effectContext(state, log, damage, fs[s], fs[1 - s], {side: s}, data), log,
        });
      }
    }
    // 4732 闪光皮神场下神羽救援：统一走团队回合末事件检查点（插件监听 TEAM_TURN_END）
    emitTeamTurnEndEvents({ state, firstOrder: [s], fs, log, damage, heal, data });
  }
  if (hasRoundLifecycle) {
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, fs, firstOrder, endOrder, bag: roundLifecycleBag ?? {}, log });
  }
  // 7.③ end 通用时点（时点一览 §7.③ & 官方 idx=59）：先执行异常回合结算与到期衍化转化，再扣减回合类效果与护卫计时器（依挑战方机制，startOrder）。
  runRoundTickTraitHooksPhase({ hook: 'roundEndBeforeTick', order: startOrder, fs, state, makeCtx: makeSkillActionCtx });
  if (startOrder[0].statuses?.length || startOrder[1].statuses?.length) {
    tickStatusesOnRoundEnd(startOrder, {damage, heal, applyPink: ctxApplyPink, log});
    tickStatusDurations(startOrder, {damage, heal, applyPink: ctxApplyPink, round: state.round, random: () => battleRandom(state), log,
      canStage: (f, delta) => canStageForFighter(state, f, delta),
      blocksStatus: (f, id) => {
        const fIdx = fs.indexOf(f);
        if (fIdx < 0) return false;
        const oppIdx = 1 - fIdx;
        if (!isOffFieldTargetBlocked(state) && queryRuleAny(RULE_CHANNELS.BENCH_BYPASS_IMMUNITY, { state, side: oppIdx, channel: 'status' })) return false;
        return traitBlocks(f, fs[oppIdx], state, 'status', id, () => battleRandom(state), turnInfoFor(state, f));
      }});
  }
  tickRoundEffects(startOrder, log);
  tickGuardTimers(startOrder, log);
  runRoundTickTraitHooksPhase({ hook: 'roundEndAfterTick', order: startOrder, fs, state, makeCtx: makeSkillActionCtx });
  syncShenhunStatusFlags(state);
  // 星盘 1 回合 99% 减伤护盾到期递减（在未击败/星盘新转盘前先扣减旧的）
  for (let k = 0; k < 2; k++) {
    const f = endOrder[k];
    if (f.hp <= 0) continue;
    const ts = f.traitState;
    if (ts) {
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
      if (watch?.n === 1 && f.hp > 0 && !f.statuses?.some(s => s.id === watch.a)) {
        const g = restore(f, f.maxHp - f.hp);
        delete ts['longyan:cureWatch'];
        if (!silent) log(`${f.name} 目标异常状态解除，恢复全部体力（+${g}）`);
      }
    }
  }
  if (hasRoundLifecycle) {
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postTick', state, fs, endOrder, log });
  }
  // 死亡结算时点③（时点一览 §9 L488-491）：在回合结束后②之后、§10 新版未(被)击败之前统一结算死亡与反同归于尽
  rtResolveDeathCheckpoint(rt, firstSide);
  // 新版未击败时点（晚于回合结束与扣减点，只要自身存活即结算，不受对手是否阵亡影响）
  for (let k = 0; k < 2; k++) {
    const f = endOrder[k];
    if (f.hp > 0) {
      const fSide = fs.indexOf(f);
      const fxList = f.effects;
      if (fxList && fxList.length > 0) {
        let fullHpPending = null, hasPendingNotKo = false, hasUnbeatenSkill = false;
        for (let j = 0; j < fxList.length; j++) {
          const e = fxList[j];
          if (e.kind !== 'pending') continue;
          const op = e.spec?.op;
          if (!fullHpPending && op === 'postEndSetHpPct') fullHpPending = e;
          else if (op === 'notKoStatDownOrSwitchBlock' || op === 'notKoStatusOrAllStatUp') hasPendingNotKo = true;
          else if (op === 'unbeatenSkillEffect') hasUnbeatenSkill = true;
        }
        if (fullHpPending && !(fSide >= 0 && fullHpPending.spec?.fromFoe && queryRuleAny(RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE, { state, targetSide: fSide, target: f, source: null, log }))) {
          const targetHp = Math.max(1, Math.min(f.maxHp, Math.floor((f.maxHp * fullHpPending.spec.pct) / 100)));
          f.hp = targetHp;
          if (!silent) log(`${f.name} 回合结束后触发体力重置，体力变为 ${targetHp}`);
        }
        if (hasPendingNotKo) {
          resolvePendingNotKoStatDrops(state, fs, [f], (holder, other, extra) => effectContext(state, log, damage, holder, other, extra, data), log);
        }
        if (fSide >= 0 && hasUnbeatenSkill) {
          resolvePendingUnbeatenSkillEffects(f, fs[1 - fSide], effectContext(state, log, damage, f, fs[1 - fSide], {side: fSide}, data));
        }
      }
      if (fSide >= 0 && canEmitTraitHook(f.traits, 'unbeatenEnd')) {
        emit('unbeatenEnd', effectContext(state, log, damage, f, fs[1 - fSide], null), f.traits);
      }
    }
  }
  for (let k = 0; k < fs.length; k++) fs[k]._statusAttemptedThisRound = false;
  setStatusChanceObserver(null);
  setStatusResistObserver(null);
  setStatusAttemptObserver(null);
  if (hasRoundLifecycle) {
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postPending', state, fs, round: state.round, log });
  }
  clearPendingEffects(fs);
  rtResolveDeathCheckpoint(rt, firstSide);
  if (state.teams) {
    finalizeTeamPhase(state, log, true);
  } else {
    if (fs[0].hp <= 0 && fs[1].hp <= 0) state.result = 'draw';
    else if (fs[0].hp <= 0) state.result = 'B';
    else if (fs[1].hp <= 0) state.result = 'A';
    else if (state.round >= (state.maxRounds ?? 10)) state.result = 'draw';
  }
  if (state.result && !silent) log(state.result === 'draw' ? '对局结束：战平' : `对局结束：${state.result} 方获胜`);
  if (silent) state.events = []; else state.events.push(...events);
  return state;
}

function resolveSubmittedActions(state, fs, actions, data) {
  return actions.map((id, i) => {
    if (id && typeof id === 'object') {
      if (id.type === 'switch') {
        if (state.duelOnly) throw Error('单挑模式仅首发精灵出战，不能主动切换精灵');
        if (!Array.isArray(state.teams?.[i])) throw Error('当前对局不是队伍模式，无法切换精灵');
        if (!Number.isInteger(id.slot) || Object.keys(id).some((k) => !['type', 'slot', 'order'].includes(k)) || (id.order !== undefined && !Number.isFinite(id.order))) throw Error('换宠行动无效');
        const team = state.teams[i];
        if (id.slot < 0 || id.slot >= team.length || id.slot === state.active[i] || team[id.slot].hp <= 0) throw Error('目标换宠槽位无效或已阵亡');
        if (queryRuleAny(RULE_CHANNELS.BLOCKS_BENCH_SLOT_SWITCH, { state, side: i, slot: id.slot })) throw Error('目标精灵已被放逐，无法主动切换上场');
        if (isSwitchBlocked(fs[i], state)) throw Error('当前无法主动切换精灵');
        return { switch: id.slot };
      }
      if (id.type !== 'item' || !['hp', 'pp'].includes(id.item) || Object.keys(id).some((k) => !['type', 'item'].includes(k))) throw Error('药品行动无效，吃药回合不能同时选择技能');
      return { item: id.item };
    }
    if (id === null) {
      if (fs[i].moves.some((m) => canUseMoveSlot(fs[i], m))) throw Error('有可用技能时不能等待');
      return null;
    }
    const slot = fs[i].moves.find((m) => m.id === id);
    if (!slot || !canUseMoveSlot(fs[i], slot)) throw Error('技能未携带或 PP 不足');
    const move = getMoveById(data, id);
    if (!fs[i].experimental && !support(move, data).ok) throw Error('技能规则尚未支持');
    return move;
  });
}

function resolveRoundPriorities(fs, selected, state, data, damage, log, consumeNext = false, explain = false) {
  return resolveRoundPrioritiesPipeline({
    fs, selected, state, data, damage, log, consumeNext,
    effectContext, getMoveById, explain,
  });
}

/** Preview move order for a turn without advancing battle state or consuming RNG. */
export function previewTurnOrder(state, actions, data, { explain = false } = {}) {
  const probe = cloneBattleState(state);
  probe.round = (probe.round ?? 0) + 1;
  const fs = probe.fighters;
  for (const f of fs) ensureGuardFields(f);
  const log = () => {};
  function damage() {
    return 0;
  }
  // Activate next-round trait windows, delayed turn auras (e.g. 843/694/1218/1994/619),
  // and turnStart priority markers (e.g. 5000 Eternal, 4354 Sate, 3524 Qiao) on the cloned probe.
  beginTraitTurn(fs);
  for (const f of fs) {
    tickShentuTypeDecay(f);
  }
  beginRoundAuras(fs, probe.round, (fighter) => {
    const sIdx = fs.indexOf(fighter);
    const aCtx = effectContext(probe, log, damage, fighter, fs[1 - sIdx], { side: sIdx }, data);
    aCtx.heal = () => 0;
    aCtx.applyPink = () => 0;
    aCtx.applyTrue = () => 0;
    aCtx.instantKill = () => false;
    aCtx.forceExpel = () => false;
    return aCtx;
  });
  const selected = resolveSubmittedActions(probe, fs, actions, data);
  for (let s = 0; s < 2; s++) {
    if (fs[s]?.hp > 0 && fs[s]?.traits?.length) {
      const tCtx = effectContext(probe, log, damage, fs[s], fs[1 - s], { side: s, selectedMove: selected[s] }, data);
      tCtx.heal = () => 0;
      tCtx.applyPink = () => 0;
      tCtx.applyTrue = () => 0;
      tCtx.instantKill = () => false;
      tCtx.forceExpel = () => false;
      emit('turnStart', tCtx, fs[s].traits);
    }
  }
  const prioRes = resolveRoundPriorities(fs, selected, probe, data, damage, log, true, explain);
  const priority = explain ? prioRes.priorities : prioRes;
  const extraExplain = explain ? { explanations: prioRes.explanations } : {};
  if (selected.every((m) => m?.item || m?.switch != null)) {
    const c = challengerOf(probe);
    const label = selected.every((m) => m?.item)
      ? `双方用药：挑战方 ${c ? 'B' : 'A'} 先结算`
      : `双方放弃出手：挑战方 ${c ? 'B' : 'A'} 先结算`;
    return { first: c, second: 1 - c, speedTie: false, label, ...extraExplain };
  }
  const spd0 = actingSpeed(fs[0], fs[1], probe, selected[1], selected[0]);
  const spd1 = actingSpeed(fs[1], fs[0], probe, selected[0], selected[1]);
  if (bothForcedFirst(priority[0], priority[1])) {
    const c = challengerOf(probe);
    return { first: 1 - c, second: c, speedTie: false, priorities: [priority[0], priority[1]], ...extraExplain,
      label: `双方必先：被挑战方 ${c ? 'A' : 'B'} 先手` };
  }
  if (priority[0] === priority[1] && spd0 === spd1) {
    return {
      first: null,
      second: null,
      speedTie: true,
      priorities: [priority[0], priority[1]],
      ...extraExplain,
      label: '先制与速度相同：先手由战斗 RNG 掷硬币决定（各 50%）',
    };
  }
  const bFirst =
    priority[0] < priority[1] || (priority[0] === priority[1] && spd0 < spd1);
  if (bFirst) {
    return {
      first: 1,
      second: 0,
      speedTie: false,
      priorities: [priority[0], priority[1]],
      ...extraExplain,
      label: `B 先手（先制 ${priority[1]} vs ${priority[0]}，速度 ${Math.round(spd1)} vs ${Math.round(spd0)}）`,
    };
  }
  return {
    first: 0,
    second: 1,
    speedTie: false,
    priorities: [priority[0], priority[1]],
    ...extraExplain,
    label: `A 先手（先制 ${priority[0]} vs ${priority[1]}，速度 ${Math.round(spd0)} vs ${Math.round(spd1)}）`,
  };
}

// =============================================================================
// Observed Replay API (delegated to simulator/observed-engine.mjs)
// =============================================================================
const {
  OBSERVED_DET_RAND,
  makeObservedContext,
  markObservedInitialEffects,
  replayObservedSwitch,
  replayObservedTurn,
} = createObservedEngine({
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
});

export { markObservedInitialEffects, replayObservedSwitch, replayObservedTurn };
