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
  STATUS_DEFS, isControlled, hasPriorityBlock, blocksFifthSkill, hasSwitchBlockStatus, hasControlImmunity, hasOverclock, hasSubjugated, hasXingci, hasXingzhe, hasDili, hasLeijie, applyStatus, applyStatusResult, clearStatus,
  tickStatusesOnOpponentActionStart,
  tickStatusesOnRoundEnd, maybeWakeFromSleep, maybeConvertFlammable, tickStatusDurations,
  modifyAccuracyForStatus, modifyOutgoingPowerForStatus,
  blindCancelsAttack, shishenCancelsStatusMove, registerStatusDrainHandler,
} from './statuses.mjs';
import {STAT_KEYS, STAT_NAMES, GAME_STAT_NAMES, clearStageSign, clearMoveSlotsPp, applyOutgoingAmp, applyChanneledDamage, applyTypedSoulDamage} from './effects/ops.mjs';
export {GAME_STAT_NAMES};
import {EFFECT_ARGS as ARGS, parseEffects} from './effects/validation.mjs';
import {PARTIAL_ROUND_CLEAR} from './effects/conditional-round-clear.mjs';
export {parseEffects} from './effects/validation.mjs';
import {
  SKILL_EFFECTS, applySkillHook, skillEffectIgnoresShield, skillEffectIgnoresAttack, skillEffectIgnoresDamageCap, skillCritChance,
  beginRoundAuras, hasSkillAura, procSkillAuras, procOnUse, auraPriority, moveHasPriorityHook, movePriorityAdd,
  auraIgnoresFoeUp, ppCost, hasOnHitAura, procOnHit, procDamageReflect, procStatOnOpponentStatus,
  fighterCritBonus, foeAuraForcesMiss, procRoundStartSkillEffects, procDealtAuras,
  skillHitCount, turnEffectLabel, effectsHaveHook,
  statusMoveBlockedByAura, attackMoveBlockedByAura, convertAttackDamageActive, procTriggers,
  consumeOutgoingAuraCharges, procTurnEndEffects, clearPendingEffects,
  gemPowerBonus, gemAccuracyModifier,
} from './effects/registry.mjs';
import {incomingAdjust, enduresLethal, missAvoidance, sureHitAura} from './effects/conditional-defense.mjs';
import {halvingMultiplier, runAttackDamagePipeline, resolveObservedZeroDamageBlock} from './damage-pipeline.mjs';
import {createDamageResult} from './damage-result.mjs';
import {forcedFirst, FORCED_FIRST_BONUS, critDamageImmune, forcedCritAgainst, critWithBonuses} from './effects/conditional-crit-priority.mjs';
import {emit, beginTraitTurn, endTraitTurn, traitBlocks, traitBlocksFoeStatUp, traitCritImmunity, traitMustCrit, traitHasPassive, traitHealMultiplier, traitHitModifiers, cloneTraitState, validateTraits, traitSpeedBonus, traitIgnoredFoeSpeed} from './traits/index.mjs';
import {runRegisteredOnLeave, registerStayStatePrefixes, clearRegisteredTurnState, clearRegisteredSkillState, effectiveMaxHpOf} from './traits/spirit-helpers.mjs';
import {RULE_CHANNELS, queryRuleAny, queryRuleMax, applyRuleMultipliers} from './kernel/rule-center.mjs';
import {BATTLE_EVENTS, emitBattleEvent, drainBattleEvents} from './kernel/event-center.mjs';
import {SPEC_OP_PHASES, runRegisteredSpecOpsForPhase} from './kernel/spec-op-registry.mjs';
import {getUncertaintyHandler, materializeUncertainty, normalizeUncertaintyFact} from './kernel/worldline.mjs';
import './spirits/index.mjs';
registerStayStatePrefixes(['se906:']);
import {isHealBlocked, traitsHaveHook} from './traits/engine-ops.mjs';
import {hasGammaCritGuard, consumeGammaCritGuard, mirrorEffectiveStage, isShentuDivine, hasQiaoCritGuard, consumeQiaoCritGuard} from './traits/meta-ops.mjs';
import {gainShentuLayers, procShieldBreakAuras} from './effects/meta-batch1b.mjs';
import {procStatUpClearedAuras} from './effects/meta-batch1.mjs';
import {qiao2028FlushPendingPink, liuhunGuOnHeal} from './traits/meta-ops-b3a.mjs';
import {dihuangTaoBenchTarget, onFoeSkillCompleteWeiershi} from './traits/meta-ops-b3b.mjs';
import {leiyiObserveFoeStatusChance, resolveChenlvTurnEnd, leiyiAwakenedOverrides} from './spirits/4946-leiyi.mjs';
import {setStatusChanceObserver, setStatusResistObserver, setStatusAttemptObserver, hasXingshu} from './statuses.mjs';
import {
  snapshotBenchResources, syncBenchGuard,
} from './traits/meta-ops-b2a.mjs';
import {
  applyNingjieOptimalEffectiveness, mysticBlocksAttackSideDebuff,
} from './traits/meta-ops-b2b.mjs';
import {
  hasAliveBenchShenhun, shenhunChannelImmune, shenhunApplyRecoil,
  shenhunFreeSlotAllowed, promoteShenhunFreeSlots,
} from './traits/meta-ops-b5.mjs';
import {
  canglanShieldCapPink, hasShiyanNoShield, hasShiyanNoImmune, isCanglanUnshielded,
  clearShiyanTearsIfCanglanDead, longyanIgnoresShield, runLongyanCurse,
} from './traits/meta-ops-b7a.mjs';
import {
  yueyingGrantTianjiOnFoeEntry, yueyingRecordFoeStatus, isHuangyueyingActive,
  getDongtianji, getBiantianjiTurns, spendTeamTianji,
  isLowestPpAttackMove, isHighestPpAttackMove, isStabMoveType,
} from './traits/meta-ops-b7b.mjs';
import {
  gaia4947ObserveLowProbResist, gaia4947ObserveLowProbChar, resolveBuwuTurnEnd,
  isWuweiSoul, resolveWuweiFifthMove, onWuweiKill,
} from './traits/meta-ops-b8.mjs';
import {
  recordLeftStatusesForSide, tickSuojieEntryImm, suojieCheckIncomingPowerThreshold, suojieOnKoTransfer,
  applySuojieEntryHandoffs, consumeSuojie2108Buff, sorenClampFoeStages,
  moruierOnDefeated, applyMoruierEntryBlessing, tickMoruierBlessingTurnEnd,
} from './traits/meta-ops-b9a.mjs';
import {
  zhaoyunHasWushuang, zhaoyunBlocksStatus, zhaoyunDisableFoeAtkHitEffects, zhaoyunOnHitSkill, zhaoyunTickTurnEnd, zhaoyunOnDefeated,
  sateOnUseAttack, sateConsumeDustOnHit, sateObserveFoeSkill, sateDamageCapAndHeal,
  xieyanOnSelfAttackHit, xieyanBlocksClearOnFoeNoSkill, procXieyanMarksAfterDamage, flushXieyanAnnihilateEnd,
} from './traits/meta-ops-b9b.mjs';
import {
  puniHasSoulAlwaysFirst, puniConsumeElemNullFoe,
  puniCaptureActionSnapshot, puniResolveSamsaraTurnEnd,
  isQilingFighter, qilingApplyInitialShields, qilingOnFoeVoluntarySwitch,
  qilingTriggerSacredMarkBattleEnd, qilingIsBanished, qilingClearBanishOnLeave,
  isMaluodisiFighter, maluodisiTryRebirth,
  maluodisiTreeSeaOnAllyTrueDmg, maluodisiTreeSeaOnFoeSkill,
  maluodisiTreeSeaTurnEnd, maluodisiTreeSeaAfterTurnEnd,
} from './traits/meta-ops-b10a.mjs';
import {
  mixiuliApplyCharm, mixiuliTryConsumeCharmForMove, mixiuliHasMustHit,
  leonidaTrySundialNullify,
  gelaoruiTryBreakAttackImmunity, gelaoruiRecordParalysisEvent,
  gelaoruiOnFoeSkillTrigger, gelaoruiBlocksFoeStatusHitEffects,
} from './traits/meta-ops-b10b.mjs';
import {
  consumePuni1240Charge, procOnFoeTurnClearedAuras,
} from './effects/meta-batch10a.mjs';
import {
  applyStealAndReverseFoeUp, tryHandle817OnAttacked,
  tryHandle1622FoeStatus, proc1622TurnEnd,
  peekNextSkillPriorityBonus, consumeNextSkillPriorityBonus,
  consumeGelaorui2553NullNextSkill, tryTriggerGelaorui2552OnStatusMove,
} from './effects/meta-batch10b.mjs';
import {
  bailuoBlocksFoeKoEffects,
  isSishaGuilingActive, tickSishaGuilingTurnEnd,
  huanyuanHasMustHit, huanyuanStatBonus, huanyuanOnDeath,
  huanyuanRunTransferredTurnStart, huanyuanRunTransferredTurnEnd,
  keleifudeActionPhaseEnd,
  tiantangOnStatusApplied, tiantangOptimalOffenseMult, tiantangOptimalDefenseMult,
} from './traits/meta-ops-b11a.mjs';
import {
  isYingzhengFighter, yingzhengHasJunlinMustHitCrit,
  yingzhengRecordFoeVoluntarySwitch, yingzhengOnKo,
} from './traits/meta-ops-b11b.mjs';
import {
  consumeKeleifude1600SwitchWatch, consumeNullFoeFirstAttack, consumeBlockAnySkill,
} from './effects/meta-batch11a.mjs';
import {
  applyHealReduce,
} from './effects/meta-batch11b.mjs';
import {
  isKenzhateFighter, onKenzhateFoeUseSkill, kenzhateShouldEvade,
  isXinghuangFighter, applyXinghuangBlessingHeal,
  xinghuangTickProtectionTurnEnd,
  consumeXinghuang1098AtkPrioHit, triggerXinghuangFury,
  hasAkeBenchFrostArmor, applyNextEntryIceCurse,
  applyIceCurseStrikeMods, tickIceCurseTurnEnd,
} from './traits/meta-ops-b12a.mjs';
import {
  onEvadeMissHeal1023,
  ake2569AccuracyBonus, ake2569ShouldSavePp,
} from './effects/meta-batch12a.mjs';
import {
  kongyuanIgnoresPpForMove, kongyuanOnBenchDeathVanish,
  gelaonsiFoeStatusPriorityDelta, gelaonsiConsumeFoeStatusDebuff,
  gelaonsiApplyInheritedMarksOnEntry, gelaonsiOnFoeSwitchIn,

  liumengHasHope, liumengOnHopeStatusInflicted, liumengMarkImmunityTriggered,
  liumengTickHopeFlowerTeam, liumengOnInstantKillDefeat,
} from './traits/meta-ops-b12b.mjs';
import {has2479FoeLowHpPriorityBlock} from './effects/meta-batch12b.mjs';
import {
  keerdeOnTrueDamageTaken, keerdeClearSushuang, keerdeDecaySushuang,
} from './traits/meta-ops-b13.mjs';
import {
  guangtangMinTypeMultiplier, guangtangFoeStatusBlocked,
} from './spirits/3577-guangtang-inkalos.mjs';
import {
  isCangyueying1718, cangyueyingPreSkill,
} from './spirits/3507-cangyueying.mjs';
import {
  weiyueOnFoeBeforeSkill,
  xingliOnBeforeAttack,
  isMhwt2038, mhwtHasBao, mhwtObserveFoeStatusChance, mhwtOnAfterSkill, mhwtOnAttackDamaged,
  mhwtOnSelfRoundCleared, mhwtTryPoAnChuanQiong,
  archangelTriggerJiefa, archangelTriggerKuanshu, archangelHasZeroAtk,
  hasStarSeaMark, lusiwangAfterAttackAttempt, procStarSeaOnAttackDamage,
} from './traits/meta-ops-b14.mjs';
import {
  tryHandle1975OnAttackHit, tryHandle1311OnFoeStatusMove, tryHandle1372OnFoeAttack, tryHandle1793HighSkillDmgHeal,
} from './effects/meta-batch14.mjs';
import {
  syncWuxingFlags, snapshotWuxingTurns, tickWuxingTurns, applyJinWuxingPpKeep,
  onStatusChanceEmperorArmor, checkOffFieldTargetOnField, onAttackDamageZeroedByDefense,
} from './traits/meta-ops-b4a.mjs';
import {
  hasAliveXuanwuInBag, xuanwuBlocksTypeStrip, hasBafangZhenwudi,
  onStatusChanceXuanwu, onFoeSkillCompleteB4B,
  isDuelDefeatActive, syncDuelCrisis, isDuelImmobilized,
  resolveDuelMoveConversion, onFighterLeaveDuel, tickDuelDefeatDurations,
  interceptInstantKill, executeInstantKill,
} from './traits/meta-ops-b4b.mjs';
import {traitsForIcons} from './traits/effect-map.mjs';
import {resolveSoul} from './souls/catalog.mjs';
import {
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
  hasPriorityBlockAura,
  isBlockedOffFieldToOnField,
  isOffFieldTargetBlocked,
  procAfterAttackSpecOps,
  procSpecOnFoeKo,
  procSpecTriggers,
  procTimedSpecEffects,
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
export function experimentalPlan(move,data) {
  if(!move) throw Error('技能数据缺失');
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
  return {effects,warnings};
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

/**
 * 消除回合类效果 on one fighter. Effects are stored on the fighter they are bound to (see grantTurn), so this removes
 * every clearable 回合类 effect bound to it: legacy 'round' and 'turn' kinds, timed or delayed. Count-based effects
 * (次数类: countBased) and trait / soul / equipment effects (origin) are never removed.
 */
const isClearableRound = (e, force = false) => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && (force || !e.spec?.ignoreClearFoeRound);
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
      const sh = !offBlocked && hasAliveBenchShenhun(state, idx, 'status');
      state.fighters[idx]._shenhunIgnoreStatus = sh && !checkOffFieldTargetOnField(state, idx, idx);
    }
  }
  syncWuxingFlags(state);
  syncDuelCrisis(state);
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
  if (fighter.shield == null) fighter.shield = 0;
  if (fighter.barrier == null) fighter.barrier = 0;
  if (fighter.attackImmuneHits == null) fighter.attackImmuneHits = 0;
  if (fighter.attackImmuneTurns == null) fighter.attackImmuneTurns = 0;
  if (fighter.attackDamageImmuneHits == null) fighter.attackDamageImmuneHits = 0;
  if (fighter.attackDamageImmuneTurns == null) fighter.attackDamageImmuneTurns = 0;
  if (fighter.mustCritHits == null) fighter.mustCritHits = 0;
  if (fighter.mustCritTurns == null) fighter.mustCritTurns = 0;
  if (fighter.resistImmuneTurns == null) fighter.resistImmuneTurns = 0;
}

export function addShield(fighter, amount, log) {
  ensureGuardFields(fighter);
  syncGuardSources(fighter, 'shield');
  if (hasShiyanNoShield(fighter)) {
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
    foe.effects.push({
      id: fx.id, kind: 'turn', turns: null, hits: fx.spec.hits, shield: null, bind: 'target',
      spec: {op: 'blockAttack'},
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
  fighter.shield = 0;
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
      ['resistImmuneTurns', '异常抗性免疫'],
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

export function takeMustCrit(fighter) {
  ensureGuardFields(fighter);
  if (fighter.mustCritHits > 0) {
    fighter.mustCritHits -= 1;
    return true;
  }
  return fighter.mustCritTurns > 0;
}

export function applyCritDefenseBreak(target, moveCategory, log) {
  if (moveCategory === 1 && target.stages.def > 0) {
    target.stages.def = 0;
    log(`${target.name} 因致命一击，防御强化被清除`);
  } else if (moveCategory === 2 && target.stages.spDef > 0) {
    target.stages.spDef = 0;
    log(`${target.name} 因致命一击，特防强化被清除`);
  }
}

/** BLOCK guards: 攻击免疫 / 46 次数抵挡 / 攻击伤害免疫。 */
export function applyBlockGuards(target, amount, log, options = {}) {
  ensureGuardFields(target);
  let dealt = Math.max(0, Math.floor(amount));
  const hasAtkImm = target.attackImmuneHits > 0 || target.attackImmuneTurns > 0;
  if (dealt > 0 && !options.ignoreAttackImmune && hasAtkImm) {
    if (gelaoruiTryBreakAttackImmunity(target, log)) {
      if (target.attackImmuneHits > 0) target.attackImmuneHits -= 1;
    } else if (consumeAttackImmune(target, log)) {
      return 0;
    }
  }
  if (dealt > 0 && !options.ignoreAttackImmune && checkImmuneAttackIfAnyStatDown(target, options.attacker, log)) {
    if (!gelaoruiTryBreakAttackImmunity(target, log)) return 0;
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
      if (!gelaoruiTryBreakAttackImmunity(target, log)) {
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
      if (!gelaoruiTryBreakAttackImmunity(target, log)) {
        log(`${target.name} 免疫了本次非致命一击攻击伤害`);
        return 0;
      }
    }
  }
  const hitGuard = target.effects.find(e => e.id === 46 && e.hits > 0);
  if (hitGuard && dealt > 0 && !options.ignoreAttackImmune) {
    hitGuard.hits -= 1;
    if (hitGuard.hits <= 0) target.effects = target.effects.filter(e => e !== hitGuard);
    if (!gelaoruiTryBreakAttackImmunity(target, log)) {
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
  if (options.ignoreShield || hasShiyanNoShield(target)) {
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
  const reduced = ignoreImmunity ? adjusted : canglanShieldCapPink(target, adjusted, log);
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
      && srcSide >= 0 && state && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, srcSide, channel);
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
      if (!benchBypass && queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, {fighter: f, source: m.source ?? null, channel, state, fSide, log: emitLog})) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'immune'});
      }
      if (!benchBypass && handleImmunePinkOrReflect(f, amount, m, damage, null, emitLog)) {
        return createDamageResult({channel, rawDamage, preShieldAmount: 0, dealtDamage: 0, hpLoss: 0, prevented: true, reason: 'immune'});
      }
      if (!benchBypass && !m._shenhunRecoil && state && shenhunChannelImmune(f, state, channel)) {
        emitLog(`${f.name} 处于神灵系，神魂之器免疫了${channel === 'percent' ? '百分比' : '固定'}伤害`);
        shenhunApplyRecoil(state, f, amount, damage, emitLog);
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
      if (m.source && !m._zhoubianApplied) {
        const zhoubian = m.source.traitState?.leoZhoubian ?? 0;
        if (zhoubian > 0) {
          const entryR = m.source.traitState.leoZhoubianEntryRound ?? state?.round ?? 0;
          if (((state?.round ?? 0) - entryR) < zhoubian) {
            amount = Math.floor(amount * 0.5); // 4125 宙变之殢：在场前 N 回合非真实伤害减半
          }
        }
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
      amount = applyRuleMultipliers(RULE_CHANNELS.PINK_OUTGOING_SCALE, {source: m.source ?? null, fighter: f, channel, state}, amount);
      if (m.source && hasXingzhe(m.source)) {
        amount = Math.floor(amount * 1.3); // 星哲：增粉 30%（乘算）
      }
      // 5. 锁粉 / 上限 (CAP)
      if (!benchBypass && amount > 0) {
        amount = canglanShieldCapPink(f, amount, emitLog);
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
      const attrEff = state?.data && m.moveType != null ? effectiveness(m.moveType, f.type, state.data) : 1;
      amount = sateDamageCapAndHeal(f, m.source, null, amount, attrEff, {
        state, data: state?.data ?? data, ignoreDamageCap: false,
        healFn: (who, amt) => (state ? restoreWithTraits(state, who, amt) : restore(who, amt)),
        log: emitLog,
      });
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
      emit('modifyDamage', mod, f.traits);
      if (mod.incomingMul !== 1) amount = Math.max(0, Math.floor(amount * mod.incomingMul));
      if (mod.damageCap != null && amount > mod.damageCap) amount = Math.max(0, Math.floor(mod.damageCap));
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
      if (state && keerdeOnTrueDamageTaken(f, dealt, state, emitLog)) {
        m._keerdeCounted = true;
      }
      if (state && fSide >= 0 && f.hp > 0 && fs[1 - fSide]?.hp > 0) {
        maluodisiTreeSeaOnAllyTrueDmg(state, fSide, fs[1 - fSide], t => clearRoundEffects(t), emitLog);
      }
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

function fighter(config,data,mode) {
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
    mustCritHits:0,mustCritTurns:0,resistImmuneTurns:0,critResist,lastAttackTakenRound:null,
    ...(resistance ? {resistance} : {}),
    ...(characteristic ? {characteristic} : {}),
  };
  let traits=null;
  let traitsFrozen=false;
  const soul=resolveSoul(config,data);
  if(soul){
    const {rules,...metadata}=soul;
    fighterState.soul=immutable(metadata);
    if(rules){traits=rules; traitsFrozen=Object.isFrozen(rules);}
  }
  if(Array.isArray(config.traits)&&config.traits.length){traits=structuredClone(config.traits);traitsFrozen=false;}
  else if(config.effectIconIds?.length){
    if(!data.traitEffectMap) throw Error('特性映射缺失');
    const nodes=traitsForIcons(data.traitEffectMap,config.effectIconIds);
    if(nodes.length){traits=nodes;traitsFrozen=false;}
  }
  if(equipped?.rules?.length){traits=[...(traits??[]), ...equipped.rules];traitsFrozen=false;}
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
  if (!fighter || !slot) return false;
  if (slot.locked) return false;
  if (slot.fifth && blocksFifthSkill(fighter)) return false;
  if (slot.fifth && fighter.traitState?.['wuxin:fifthLocked']?.a === 1) return false;
  if (slot.fifth && fighter.traitState?.['zax:fifthLocked']?.a === 1) return false;
  if (slot.pp > 0) return true;
  if (slot.freePp) return true;
  // 圣光莫妮卡 宁界之律 / 雷伊觉醒 / 2582 群辰·万煌戎行 / 无极圣武 2346/2347(英雄之耀>=3) 免 PP 选择
  if ((fighter.traitState?.['counter:ningjie']?.n ?? 0) > 0) return true;
  if ((fighter.traitState?.['leiyi:awaken']?.l ?? 0) > 0) return true;
  if (slot.id === 38568) return true;
  if ([29149, 29150, 38086].includes(slot.id) && (fighter.traitState?.['counter:heroGlory']?.n ?? 0) >= 3) return true;
  if (slot.id === 38148 && fighter.traitState?.['qiao:jinzu']?.a === 0 && !fighter.traitState?.['qiao:jinzu']?.v) return true;
  if (slot.id === 38147 && fighter.traitState?.['qiao:xuanyuan']?.a === 0 && !fighter.traitState?.['qiao:xuanyuan']?.v) return true;
  if (fighter.type === 223 && slot.id === 38626) return true;
  if (isShentuDivine(fighter)) return true; // 神途之熠 597：神灵系时使用技能不受 PP 值限制
  if (shenhunFreeSlotAllowed(fighter, slot)) return true;
  if (isCanglanUnshielded(fighter)) return true;
  if (isWuweiSoul(fighter)) return true;
  if (kongyuanIgnoresPpForMove(fighter, slot)) return true;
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
  if (outgoing.monsterId === 4971 && state.sideState?.[foeSide]) delete state.sideState[foeSide].xuntianjiStatusId;
  recordLeftStatusesForSide(state, foeSide, outgoing);
  onFighterLeaveDuel(state, outgoing, 'expel', log);
  resetFighterOnSwitchOut(outgoing, {
    state,
    side: foeSide,
    foe: opp,
    log,
    clearRound: t => clearRoundEffects(t),
    clearShieldBarrier: t => clearShieldBarrier(t, log),
  });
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
  if (state.pendingNextEntryCharm?.[side]) {
    state.pendingNextEntryCharm[side] = false;
    mixiuliApplyCharm(f, log);
  }
  const oppOnField = state.fighters?.[1 - side];
  if (oppOnField?.traitState?.glLockFoeStatusHit && oppOnField.traitState.glLockFoeStatusHitTarget == null) {
    oppOnField.traitState.glLockFoeStatusHitTarget = f.monsterId ?? f.name;
  }
  if (ss?.nextEntryIceCurse > 0) applyNextEntryIceCurse(f, state, side, log);
  gelaonsiApplyInheritedMarksOnEntry(f, state, side, log);
  const entryDamage = ACTIVE_STEP_DAMAGE.get(state) ?? createBattleDamageSystem(state, log, state.data).damageDetailed;
  gelaonsiOnFoeSwitchIn(state, side, f, state.data, log, () => battleRandom(state), {
    damagePink: (tgt, amt, ch, src) => entryDamage(tgt, amt, {channel: ch, source: src}).hpLoss,
    heal: (who, amt) => restoreWithTraits(state, who, amt),
  });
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
    if (ss.nextPpRestore > 0) {
      const avail = (f.moves || []).filter(m => (m.maxPp ?? 0) > m.pp);
      if (avail.length) {
        const slot = avail[Math.floor(battleRandom(state) * avail.length)];
        slot.pp = Math.min(slot.maxPp, slot.pp + ss.nextPpRestore);
        log?.(`${f.name} 出战触发支援，恢复 ${ss.nextPpRestore} 点 PP`);
      }
      ss.nextPpRestore = 0;
    }
    if (ss.nextMaxHpCutPct > 0) {
      const cut = Math.floor((f.maxHp * ss.nextMaxHpCutPct) / 100);
      f.maxHp = Math.max(1, f.maxHp - cut);
      f.hp = Math.min(f.hp, f.maxHp);
      log?.(`${f.name} 最大体力被削减 ${ss.nextMaxHpCutPct}%（-${cut}）`);
      ss.nextMaxHpCutPct = 0;
    }
    if (ss.entryDrainFrac > 0) {
      const drain = Math.floor(f.maxHp / ss.entryDrainFrac);
      const actual = hurt(f, drain);
      const opp = state.fighters[1 - side];
      if (opp && opp.hp > 0 && actual > 0) restore(opp, actual);
      log?.(`${f.name} 登场被对手遗产吸取 ${actual} 点体力`);
      ss.entryDrainFrac = 0;
    }
    if (ss.nextFirstTurnNoPrio) {
      f.effects.push({id: 2017, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', spec: {op: 'priorityBlock'}});
      ss.nextFirstTurnNoPrio = false;
    }
    if (ss.goldenWanxiang && f.hp > 0) {
      ss.goldenWanxiang = false;
      const opp = state.fighters[1 - side];
      if (opp && opp.hp > 0) {
        clearRoundEffects(opp);
        clearStageSign(opp, 'up');
      }
      f.effects.push({id: 48, kind: 'round', turns: 1, hits: null, shield: null, bind: 'self'});
      log?.(`${f.name} 消耗「黄金万象」，消除对手回合类效果与强化并获得 1 回合免控`);
    }
    delete f._starConvertStatus;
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
    if ((ss.canglanShiyanTears ?? 0) > 0 && !isOffFieldTargetBlocked(state) && state.teams?.[1 - side]?.some(m => m.hp > 0 && m.monsterId === 3740 && m.soul?.id === 'effectIcon:1932')) {
      f.traitState ??= {};
      f.traitState['canglan:shiyanTear'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: ss.canglanShiyanTears};
    }
    if (f.monsterId === 4971 && ss.xuntianjiStatusId != null) {
      f.traitState ??= {};
      f.traitState['yueying:xuntianji'] = {k: 'counter', a: ss.xuntianjiStatusId, p: 0, l: 0, b: 0, e: 0, n: 1};
    }
  }
  applySpecEntryHandoffs(state, side, () => battleRandom(state), log);
  applyMoruierEntryBlessing(state, side, log);
  applySuojieEntryHandoffs(state, side, {state, log, random: () => battleRandom(state)});
  if (foeSs?.foeNextNoEffect > 0) {
    f._nextMoveNoEffect = foeSs.foeNextNoEffect;
    foeSs.foeNextNoEffect = 0;
  }
  const mySs = state.sideState?.[side];
  if (mySs?.pendingEntryStatuses?.length && f.hp > 0) {
    const list = mySs.pendingEntryStatuses;
    mySs.pendingEntryStatuses = [];
    const foe = state.fighters?.[1 - side];
    for (const sid of list) {
      applyStatus(f, sid, null, log, foe, false, () => battleRandom(state));
    }
  }
  if (state.data && (!isOffFieldTargetBlocked(state) || state.fighters?.[1 - side]?.monsterId === 4971)) {
    yueyingGrantTianjiOnFoeEntry(state, side, state.data, log);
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
    if (k !== act && team[k].hp > 0 && (forced || !qilingIsBanished(state, side, k))) slots.push(k);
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
  syncDuelCrisis(state);
}
function resetFighterOnSwitchOut(f, switchCtx = null) {
  for (const k of STAT_KEYS) f.stages[k] = 0;
  f.statuses = [];
  f.effects = [];
  f.shield = 0;
  f.barrier = 0;
  f.attackImmuneHits = 0;
  f.attackImmuneTurns = 0;
  f.attackDamageImmuneHits = 0;
  f.attackDamageImmuneTurns = 0;
  f.mustCritHits = 0;
  f.mustCritTurns = 0;
  f.resistImmuneTurns = 0;
  f.turnsOnField = 0;
  f.shieldLostLastRound = 0;
  f.shieldLostThisRound = 0;
  f.barrierLostLastRound = 0;
  f.barrierLostThisRound = 0;
  f.roundInflictIds = [];
  f._statusAttemptedThisRound = false;
  delete f.nextPriority;
  delete f.lastAttackTaken;
  delete f.lastAttackStat;
  delete f.previousAttackStat;
  f.lastAttackTakenRound = null;
  delete f.roundSkillDmg;
  delete f.roundDmg;
  delete f.roundAtkDealt;
  delete f.lastDamageDealt;
  if (f._tempDragonType && f.baseType != null) {
    f.type = f.baseType;
    delete f._tempDragonType;
  }
  runRegisteredOnLeave(f, switchCtx);
  if (switchCtx?.state) emitBattleEvent(switchCtx.state, BATTLE_EVENTS.SWITCH_OUT, { fighter: f, side: switchCtx.side ?? -1, foe: switchCtx.foe ?? null });
  if (switchCtx?.foe?.effects?.length) {
    switchCtx.foe.effects = switchCtx.foe.effects.filter(e => !e.spec?.boundToCaster);
  }
  if (f.monsterId === 13311 && f.baseType != null) {
    f.type = f.baseType;
    delete f.baseType;
  }
  delete f._shenhunIgnoreStatus;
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
  } else if (checkRoundLimit && state.round >= (state.maxRounds ?? 50)) {
    state.result = aliveCount0 > aliveCount1 ? 'A' : (aliveCount1 > aliveCount0 ? 'B' : 'draw');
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
  const maxRounds=config.maxRounds??(isMulti?50:10);
  const maxRoundCap=useTeams?200:99;
  if(!Number.isInteger(maxRounds)||maxRounds<1||maxRounds>maxRoundCap) throw Error(`回合上限需为 1–${maxRoundCap} 的整数`);
  // 挑战方（#35）：被挑战方即房主。未指定时由种子奇偶决定，不消耗战斗随机数。
  const challenger=config.challenger ?? ((config.seed>>>0)&1);
  if(![0,1].includes(challenger)) throw Error('挑战方需为 0 或 1');
  const battle={rules:RULE_VERSION,mode,limitations,maxRounds,round:0,rng:config.seed>>>0,result:null,fighters,events:[],challenger};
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
  if(fighters.some(f=>f.traits?.length || hasCarriedSkillHook(f, 'onEntry', data, getMoveById, parseEffects, SKILL_EFFECTS)) || hasWujiInBag(battle) || hasBagMonster(battle, 0, 3550) || hasBagMonster(battle, 1, 3550) || hasBagMonster(battle, 0, 4971) || hasBagMonster(battle, 1, 4971)) runEntry(battle);
  return battle;
}
function hasLiveWeiershi(state) {
  const all = Array.isArray(state?.teams) ? [...state.teams[0], ...state.teams[1]] : state.fighters;
  return all.some(f => f && f.monsterId === 4000 && f.hp > 0);
}
function hasBagMonster(state, side, monsterId) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side].some(f => f && !f.vanished && f.monsterId === monsterId);
  return !state.fighters?.[side]?.vanished && state.fighters?.[side]?.monsterId === monsterId;
}
function hasWujiInBag(state) {
  return hasBagMonster(state, 0, 4800) || hasBagMonster(state, 1, 4800);
}
function isWujiOnField(state) {
  return state.fighters?.[0]?.monsterId === 4800 || state.fighters?.[1]?.monsterId === 4800;
}
function runBattleStart(state, data = null) {
  const events = [];
  const log = (text, detail = {}) => events.push({round: 0, text, ...detail});
  // 3986 启灵元神 神照（boss 有效）：出战背包含启灵元神时己方首发获得 30% 启灵最大体力护盾
  qilingApplyInitialShields(state, log);
  if ((state.boss ?? 0) !== 0) {
    // 3291 瀚宇星皇 星皇之佑/星皇之赐（boss 有效）
    for (const side of roundStartSides(state)) {
      const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters[side]];
      for (const f of team) {
        if (f?.traits?.length && isXinghuangFighter(f)) {
          emit('onBattleStart', effectContext(state, log, hurt, f, state.fighters[1 - side], {side}, data), f.traits);
        }
      }
    }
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
      dispatchCarriedSkillHook('onBattleStart', f, effectContext(state, log, hurt, f, state.fighters[1 - side], {side}, data), data, getMoveById, parseEffects, SKILL_EFFECTS);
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
  const wujiActive = (state.boss ?? 0) === 0 && hasWujiInBag(state) && (isWujiOnField(state) || !hasLiveWeiershi(state));
  // 1. 出战时（早于登场时与帝君之援满血判定，例如天启帝君 帝君之罚/帝君之赐）
  for (const i of entrySides) {
    const f = state.fighters[i];
    const foe = state.fighters[1 - i];
    if (f && f.hp > 0 && f.traits?.length) {
      emit('onDeploy', entryCtx(f, foe, {side: i, round: roundNum}), f.traits);
    }
  }
  // 2. 双方登场时魂印与携带技能 onEntry（早于无极圣武背包常驻砥砺/威怯，使薇尔诗隔位免疫等登场免控生效）
  for (const i of entrySides) {
    const f = state.fighters[i];
    const foe = state.fighters[1 - i];
    if (!f || f.hp <= 0) continue;
    f.entryCount = (f.entryCount ?? 0) + 1;
    // 天启帝君 帝君之援：位于出战背包时，己方满血精灵登场当回合全技能先制+1
    if ((state.boss ?? 0) === 0 && hasBagMonster(state, i, 3550) && f.hp >= f.maxHp) {
      const benchTianqi = f.monsterId !== 3550;
      if (!benchTianqi || !checkOffFieldTargetOnField(state, i, i, log)) {
        f.effects.push({id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'priority', a: 1}});
        log(`${f.name} 触发帝君之援，当回合全技能先制+1`);
        dihuangTaoBenchTarget(state, i, 3550, log);
      }
    }
    if (f.hp > 0 && f.traits?.length) {
      emit('onEntry', entryCtx(f, foe, {side: i, round: roundNum}), f.traits);
    }
    if (f.hp > 0 && state.data) {
      dispatchCarriedSkillHook('onEntry', f, entryCtx(f, foe, {side: i, round: roundNum}, state.data), state.data, getMoveById, parseEffects, SKILL_EFFECTS);
    }
    if (roundNum === 0 && state.data) {
      yueyingGrantTianjiOnFoeEntry(state, i, state.data, log);
    }
  }
  // 3. 无极圣武 (4800) 背包常驻：双方魂印登场后结算 1 回合「砥砺」（成功获 3 回合亮节，未触发获 3 回合威怯）
  if (wujiActive) {
    const entryRand = observed ? OBSERVED_DET_RAND : (() => battleRandom(state));
    for (const i of entrySides) {
      const f = state.fighters[i];
      const foe = state.fighters[1 - i];
      if (!f || f.hp <= 0) continue;
      let wujiCancelled = false;
      for (const wSide of [0, 1]) {
        if (hasBagMonster(state, wSide, 4800) && state.fighters[wSide]?.monsterId !== 4800) {
          if (checkOffFieldTargetOnField(state, wSide, i, log)) wujiCancelled = true;
        }
      }
      if (!wujiCancelled) {
        dihuangTaoBenchTarget(state, i, 4800, log);
        const blockedByTrait = traitBlocks(f, foe, state, 'status', 31, entryRand, turnInfoFor(state, f));
        const res = blockedByTrait
          ? {processed: true, succeeded: false, reason: 'immune'}
          : applyStatusResult(f, 31, 1, log, foe, entryRand);
        if (blockedByTrait) log(`${f.name} 魂印免疫异常，砥砺未生效`);
        if (res.succeeded) {
          f.effects.push({id: 2009, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'liangjie'}});
          log(`${f.name} 触发砥砺成功，获得 3 回合「亮节」`);
        } else {
          const ex = (f.effects || []).find(e => e.spec?.op === 'weiqie');
          if (ex) ex.turns = Math.max(ex.turns ?? 0, 3);
          else f.effects.push({id: 2009, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'weiqie'}});
          log(`${f.name} 砥砺未触发，被附加 3 回合「威怯」（非真实伤害额外减少 60%）`);
        }
      }
    }
  }
  syncBenchGuard(state, benchSnap, log);
  syncWuxingFlags(state);
  syncDuelCrisis(state);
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
function isWujiAttackIgnoringFoeSpdUp(foe, foeMove, state) {
  if (!foe || !foeMove || foeMove.item || foeMove.switch != null) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (![1, 2].includes(Number(foeMove.Category))) return false;
  if (foe.monsterId !== 4800) return false;
  return Boolean(foe.traits?.length || foe.soul?.id === 'effectIcon:2009');
}
export function actingSpeed(fighter, foe, state, foeMove = null) {
  const bonus = traitSpeedBonus(fighter, foe, state);
  const raw = Math.max(-6, Math.min(6, fighter.stages.spd + (bonus || 0)));
  let eff = mirrorEffectiveStage(fighter, foe, 'spd', raw);
  // 4800 无极圣武（2009）实机机制（match_20261212_220349_07 T24-T26 / 222154_15 T35,T46 确认）：
  // 攻击技能常驻无视对手速度能力提升（属性技能不无视）。
  if (eff > 0 && isWujiAttackIgnoringFoeSpdUp(foe, foeMove, state)) {
    eff = 0;
  }
  const base = (!bonus && eff === fighter.stages.spd) ? stagedStat(fighter, 'spd') : fighter.stats.spd * stageMultiplier(eff);
  const ignored = traitIgnoredFoeSpeed(foe, state);
  return ignored > 0 ? Math.max(0, base - ignored) : base;
}
/** Attacker stat in the damage formula. Effect 51 uses the foe's base stat (`stats[key]`) with the attacker's own stage. */
export function attackStat(fighter, key, foe, invertSelfDown = false) {
  const copied = foe && fighter.effects?.some(e => e.id === 51 && e.turns > 0);
  // Batch 5 (highAttack soul): atk and spAtk both use the higher panel value; stages stay per stat.
  const base = copied ? foe.stats[key] : fighter.highAtk && (key === 'atk' || key === 'spAtk') ? Math.max(fighter.stats.atk, fighter.stats.spAtk) : fighter.stats[key];
  let stage = mirrorEffectiveStage(fighter, foe, key, fighter.stages[key]);
  // 'ignore'：自身弱化不生效（无极圣武「将自身的能力下降视为对手的能力下降」，弱化转到对手防御项）
  if (invertSelfDown === 'ignore' && stage < 0) stage = 0;
  else if (invertSelfDown && stage < 0) stage = -stage;
  return base * stageMultiplier(stage);
}
/** Defender stat in the damage formula. `ignoreUp` (效果 195 / 494 / 486) counts its positive stages as 0. */
export function defenseStat(fighter, key, ignoreUp, foe, invertFoeUp = false, extraStage = 0) {
  const base = foe && fighter.effects?.some(e => e.id === 45 && e.turns > 0) ? foe.stats[key] : fighter.stats[key];
  const baseStage = mirrorEffectiveStage(fighter, foe, key, fighter.stages[key]);
  let stage = invertFoeUp && baseStage > 0 ? -baseStage : (ignoreUp ? Math.min(0, baseStage) : baseStage);
  if (extraStage) stage = Math.max(-6, Math.min(6, stage + extraStage));
  return base * stageMultiplier(stage);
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
// Unity TypeXMLInfo.getRelationsPow / getDivisor, same branches as MW TypeRelationTool.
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
function cloneData(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  return structuredClone(value);
}
// Copy fields the hand-written clone does not name yet. Frozen objects stay shared.
function copyUnknownFields(source, copy) {
  if (!source || typeof source !== 'object') return copy;
  for (const key of Object.keys(source)) {
    if (Object.prototype.hasOwnProperty.call(copy, key)) continue;
    copy[key] = cloneData(source[key]);
  }
  return copy;
}
// Hand-written copy of the battle graph. structuredClone of this state was most of stepBattle.
// Effects and statuses are flat records; events get a new array because the engine only appends.
// Unknown fighter / effect / battle fields are copied too, so a new field cannot vanish on the next turn.
function cloneFighter(f) {
  const stats=f.stats,stages=f.stages,srcMoves=f.moves,srcEffects=f.effects||[],srcStatuses=f.statuses||[];
  const moves=new Array(srcMoves.length),effects=new Array(srcEffects.length),statuses=new Array(srcStatuses.length);
  for(let m=0;m<srcMoves.length;m++){
    const mv=srcMoves[m];
    moves[m]=copyUnknownFields(mv, {id:mv.id,pp:mv.pp,fifth:mv.fifth});
  }
  for(let e=0;e<srcEffects.length;e++){
    const fx=srcEffects[e];
    const copied={id:fx.id,kind:fx.kind,turns:fx.turns,hits:fx.hits,shield:fx.shield};
    if(fx.bind) copied.bind=fx.bind;
    if(fx.countBased) copied.countBased=true;
    if(fx.origin) copied.origin=fx.origin;
    if(fx.spec) copied.spec=copyEffectSpec(fx.spec);
    if(fx.delay) copied.delay=fx.delay;
    if(fx.gate) copied.gate=fx.gate;
    if(fx.born!=null) copied.born=fx.born;
    if(fx.reflectStatus) copied.reflectStatus=true;
    effects[e]=copyUnknownFields(fx, copied);
  }
  for(let s=0;s<srcStatuses.length;s++){
    const st=srcStatuses[s];
    statuses[s]=copyUnknownFields(st, {id:st.id,turns:st.turns});
  }
  const statsCopy={hp:stats.hp,atk:stats.atk,def:stats.def,spAtk:stats.spAtk,spDef:stats.spDef,spd:stats.spd};
  const stagesCopy={atk:stages.atk,def:stages.def,spAtk:stages.spAtk,spDef:stages.spDef,accuracy:stages.accuracy,spd:stages.spd};
  const cloned={
    monsterId:f.monsterId,name:f.name,type:f.type,experimental:f.experimental,level:f.level,
    stats:copyUnknownFields(stats, statsCopy),
    hp:f.hp,maxHp:f.maxHp,
    stages:copyUnknownFields(stages, stagesCopy),
    moves,effects,statuses,
    shield:f.shield,barrier:f.barrier,
    attackImmuneHits:f.attackImmuneHits,attackImmuneTurns:f.attackImmuneTurns,
    attackDamageImmuneHits:f.attackDamageImmuneHits,attackDamageImmuneTurns:f.attackDamageImmuneTurns,
    mustCritHits:f.mustCritHits,mustCritTurns:f.mustCritTurns,critResist:f.critResist??0,
  };
  if(f.traits) cloned.traits=f.traits;
  if(f.soul) cloned.soul=f.soul;
  if(f.equipment) cloned.equipment=f.equipment;
  if(f.resistance) cloned.resistance={...f.resistance};
  if(f.traitState) cloned.traitState=cloneTraitState(f.traitState);
  if(f.gender!=null) cloned.gender=f.gender;
  if(f.isAdv!=null) cloned.isAdv=f.isAdv;
  if(f.nextPriority) cloned.nextPriority=f.nextPriority;
  if(f.roundSkillDmg) cloned.roundSkillDmg={...f.roundSkillDmg};
  if(f.roundInflictIds) cloned.roundInflictIds=[...f.roundInflictIds];
  if(f.lastAttackTaken!=null) cloned.lastAttackTaken=f.lastAttackTaken;
  if(f.lastAttackTakenRound!==undefined) cloned.lastAttackTakenRound=f.lastAttackTakenRound;
  if(f.baseType!=null) cloned.baseType=f.baseType;
  if(f.teamAlive!=null) cloned.teamAlive=f.teamAlive;
  if(f.teamDead!=null) cloned.teamDead=f.teamDead;
  if(f.moveStreak) cloned.moveStreak=copyUnknownFields(f.moveStreak, {id:f.moveStreak.id,n:f.moveStreak.n});
  if(f.roundDmg) cloned.roundDmg={r:f.roundDmg.r,n:f.roundDmg.n};
  if(f.roundAtkDealt) cloned.roundAtkDealt={r:f.roundAtkDealt.r,n:f.roundAtkDealt.n};
  if(f.gloryLayers!==undefined) cloned.gloryLayers=f.gloryLayers;
  if(f.hpLostRound!==undefined) cloned.hpLostRound=f.hpLostRound;
  if(f.lastDamageDealt!==undefined) cloned.lastDamageDealt=f.lastDamageDealt;
  if(f.statusFailedRound!==undefined) cloned.statusFailedRound=f.statusFailedRound;
  if(f.shieldLostLastRound!==undefined) cloned.shieldLostLastRound=f.shieldLostLastRound;
  if(f.shieldLostThisRound!==undefined) cloned.shieldLostThisRound=f.shieldLostThisRound;
  if(f.barrierLostLastRound!==undefined) cloned.barrierLostLastRound=f.barrierLostLastRound;
  if(f.barrierLostThisRound!==undefined) cloned.barrierLostThisRound=f.barrierLostThisRound;
  if(f.turnsOnField!==undefined) cloned.turnsOnField=f.turnsOnField;
  if(f.entryCount!==undefined) cloned.entryCount=f.entryCount;
  return copyUnknownFields(f, cloned);
}
export function cloneBattleState(state) {
  let teams=null, active=null, fighters;
  if(Array.isArray(state.teams)){
    teams=[state.teams[0].map(cloneFighter), state.teams[1].map(cloneFighter)];
    active=[state.active[0], state.active[1]];
    fighters=[teams[0][active[0]], teams[1][active[1]]];
  } else {
    fighters=state.fighters.map(cloneFighter);
  }
  const copy={rules:state.rules,mode:state.mode,limitations:state.limitations,maxRounds:state.maxRounds??10,round:state.round,rng:state.rng,result:state.result,fighters,events:state.events.slice()};
  if(teams){
    copy.teams=teams;
    copy.active=active;
    copy.phase=state.phase??'battle';
    copy.pendingSwitch=state.pendingSwitch?[...state.pendingSwitch]:[false,false];
  }
  if(state.duelOnly) copy.duelOnly=true;
  if(state.boss!=null) copy.boss=state.boss;
  if(state.challenger!==undefined) copy.challenger=state.challenger;
  const out = copyUnknownFields(state, copy);
  if (state.data) Object.defineProperty(out, 'data', {value: state.data, enumerable: false, writable: true, configurable: true});
  return out;
}
function copyEffectSpec(spec) {
  const copy = {...spec};
  for (const key of Object.keys(spec)) {
    const value = spec[key];
    if (Array.isArray(value)) copy[key] = value.map((item) => (item && typeof item === 'object' ? cloneData(item) : item));
    else if (value && typeof value === 'object') copy[key] = cloneData(value);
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
  // 混沌地王莱茵哈特 留魂之蛊：每只每回合限 1 次，回血后按仍有次数的全部只数各汲取 40 点（在场混地回血）
  if (actual > 0 && state && f.hp > 0) {
    liuhunGuOnHeal(state, f, actual, hurt, restore);
    emitBattleEvent(state, BATTLE_EVENTS.HEAL_APPLIED, {fighter: f, amount: actual});
  }
  return actual;
}
function effectContext(state, log, damage, self, target, extra, data = null) {
  const peerOf = f => (f === self ? target : self);
  const ctx = {
    state, data, self, foe:target, target,
    // The action the foe chose this round (null: item / wait / no plan yet). Read by 1630.
    get foeMove() { return turnInfoFor(state, self)?.move ?? null; },
    get foeCounters() { return data ? effectiveness(target.type, self.type, data) > 1 : false; },
    get rawFactor() {
      if (extra.rawFactor != null) return extra.rawFactor;
      const m = this.move;
      return data && m && [1, 2].includes(Number(m.Category)) ? effectiveness(m.Type, target.type, data) : 1;
    },
    boss:state.boss??0, round:state.round,
    roundDmg:self?.roundDmg?.r===state.round?self.roundDmg.n:0,
    get usedHealSkill() { return extra.usedHealSkill ?? activeSkillHealTracker.get(state)?.used ?? false; },
    side:extra.side??state.fighters.indexOf(self),
    turnIndex:'turnIndex' in extra ? extra.turnIndex : 0,
    move:extra.move??null, slot:extra.slot??null, ppBefore:extra.ppBefore, dealt:extra.dealt??0, strikeDamage:extra.strikeDamage??0, initialDamage:extra.initialDamage??0, hit:extra.hit??false, crit:extra.crit??false,
    targetHpBefore:extra.targetHpBefore,
    strike:extra.strike,
    damageCapped: Boolean(extra.damageCapped),
    actionPriority: extra.actionPriority,
    movedFirst:'movedFirst' in extra ? extra.movedFirst : false,
    hasFirstPriority:'hasFirstPriority' in extra ? extra.hasFirstPriority : (extra.movedFirst === true),
    power:extra.power??0,
    variablePower:extra.variablePower??false,
    selectedMove:extra.selectedMove??null,
    ignoredAttackImmune:extra.ignoredAttackImmune??false,
    ignoreAttackImmune:Boolean(extra.ignoreAttackImmune),
    ignoreImmunity:Boolean(extra.ignoreImmunity),
    koEffectsBlocked:Boolean(extra.koEffectsBlocked),
    _convertedAttackResolved:Boolean(extra._convertedAttackResolved),
    outgoingMul:1, incomingMul:1, ampAddPct:0, ampExtraMuls:[], damageSuppress:Boolean(extra.damageSuppress), ignoreDamageCap:false,
    priorityAdd:0, mustCritChance:null, extraCritRate:null, healTotal:0,
    lastTriggered:null, approx:false,
    channel:extra.channel??null, source:extra.source??null, damageAmount:extra.damageAmount??0, reflected:extra.reflected??false,
    damageResult:extra.damageResult??null,
    random:()=>battleRandom(state), heal:restore, damage,
    damageDetailed: typeof damage?.detailed === 'function' ? damage.detailed : undefined,
    log,
    onStatusChance:(attacker, victim, chancePct)=>{
      onStatusChanceXuanwu(state, attacker, victim, chancePct, log);
      mhwtObserveFoeStatusChance(state, attacker, chancePct, log);
      return onStatusChanceEmperorArmor(state, attacker, victim, chancePct, log);
    },
    instantKill:extra.instantKill ?? ((tgt)=>executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts})),
    canStripType:(tgt)=>!xuanwuBlocksTypeStrip(state, tgt, self),
    onClearPpKeep:(tgt, sl)=>applyJinWuxingPpKeep(state, tgt, sl, log),
    addShield:(f,n)=>addShield(f,n,log), addBarrier:(f,n)=>addBarrier(f,n,log),
    clearShieldBarrier:f=>{
      const beforeB = f.barrier ?? 0;
      const res = clearShieldBarrier(f,log);
      if (beforeB > 0 && f.barrier === 0) procBarrierBreakAuras(f, peerOf(f), log);
      return res;
    },
    effectiveness:(a,b)=>{try{return state.data?effectiveness(a,b,state.data):1;}catch{return 1;}},
    forceExpel:(foeSide)=>forceExpelFoe(state,foeSide,log),
    grantAttackImmune:(f,spec)=>grantAttackImmune(f,spec,log),
    grantAttackDamageImmune:(f,spec)=>grantAttackDamageImmune(f,spec,log),
    grantMustCrit:(f,spec)=>grantMustCrit(f,spec,log),
    createRound:createRoundEffect,
    clearRound:f=>{
      if (xieyanBlocksClearOnFoeNoSkill(f, peerOf(f), state, log)) {
        return {cleared: 0, blocked: true, removed: []};
      }
      const res = clearRoundEffects(f,{onClear:fx=>{
        if (fx.spec?.op==='onRoundClearedStatus' && fx.spec.statusId && peerOf(f)?.hp>0 && battleRandom(state)*100<(fx.spec.chance??100)) {
          applyStatus(peerOf(f), fx.spec.statusId, null, log, f, false, ()=>battleRandom(state));
        } else if (fx.spec?.op==='onRoundClearedDisableFoeAtk' && peerOf(f)?.hp>0) {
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
        procOnFoeTurnClearedAuras(peerOf(f), f, ctx);
        mhwtOnSelfRoundCleared(f, peerOf(f), state, ctx);
        emitBattleEvent(state, BATTLE_EVENTS.ROUND_CLEARED, { target: f, foe: peerOf(f), cleared: res.cleared, removed: res.removed });
      }
      return res;
    },
    blocksClearStatUp:victim=>xieyanBlocksClearOnFoeNoSkill(victim, peerOf(victim), state, log),
    describeRound:describeRoundEffect,
    // canStage is the one place a stat drop rolls a probabilistic (chancePercent) stat immunity; blocksStatDown is deterministic-only.
    canStage:(who,delta)=>{
      if (delta < 0 && who === target && self?._blockAttackDebuffs) return false;
      const selfSide = state.fighters.indexOf(self);
      const bypassStatDown = delta < 0 && who === target && selfSide >= 0 && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, selfSide, 'statDown');
      if (bypassStatDown) return true;
      const fsIdx = state.fighters.indexOf(who);
      return canApplyStageChange(who,delta)
        && (delta>=0 || !traitBlocks(who,peerOf(who),state,'statDown',undefined,()=>battleRandom(state),turnInfoFor(state,who)))
        && (delta<=0 || !traitBlocksFoeStatUp(peerOf(who),who,state));
    },
    applyPink:(_who,n)=>Math.max(0,Math.floor(n)),
    applyTrue:(who,n)=>applyTrueDamage(who,n),
    blocksStatus:(victim,id,opts)=>{
      if (victim) victim._statusAttemptedThisRound = true;
      if (victim === target && self?._blockAttackDebuffs) return true;
      const selfSide = state.fighters.indexOf(self);
      const vIdx = state.fighters.indexOf(victim);
      if (!state.inBattlePhase && vIdx >= 0 && self === state.fighters[1 - vIdx]) {
        yueyingRecordFoeStatus(state, 1 - vIdx, id, log);
      }
      if (victim === target && selfSide >= 0 && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, selfSide, 'status')) return false;
      if (vIdx >= 0 && (state.sideState?.[vIdx]?.foeNoDmgStatusTurns ?? 0) > 0) return true;
      if (victim?.traitState?.['uranus:bloodPact']?.b === 1) return true;
      if (STATUS_DEFS[id]?.control && hasControlImmunity(victim)) return true;
      // 镇世·乔特鲁德 金祖之龍/玄源之㡣：受到臣服(28)/疲惫(6)的回合免控（仅免控制类异常，不免弱化类）
      if (vIdx >= 0 && (id === 28 || id === 6)) {
        const ss = state.sideState?.[vIdx];
        const jinzuBlock = id === 28 && !ss?.jinzuVanished && (ss?.jinzuAlive === true || (victim.monsterId === 4186 && victim.traitState?.['qiao:jinzu']?.a === 0));
        const xuanyuanBlock = id === 6 && !ss?.xuanyuanVanished && (ss?.xuanyuanAlive === true || (victim.monsterId === 4186 && victim.traitState?.['qiao:xuanyuan']?.a === 0));
        if (jinzuBlock || xuanyuanBlock) {
          victim.effects.push({id: 2028, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'immuneControl'}});
          return true;
        }
      }
      if (vIdx >= 0 && !opts?.activeToxic && (state.sideState?.[vIdx]?.teamImmuneStatusCharges ?? 0) > 0) {
        state.sideState[vIdx].teamImmuneStatusCharges -= 1;
        log(`${victim.name} 消耗己方全队异常免疫，免疫了本次异常状态`);
        return true;
      }
      return traitBlocks(victim, peerOf(victim), state, 'status', id, ()=>battleRandom(state), turnInfoFor(state,victim), opts);
    },
    blocksStatDown:victim=>{
      if (victim === target && self?._blockAttackDebuffs) return true;
      const selfSide = state.fighters.indexOf(self);
      if (victim === target && selfSide >= 0 && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, selfSide, 'statDown')) return false;
      return traitBlocks(victim, peerOf(victim), state, 'statDown', undefined, null, turnInfoFor(state,victim));
    },
  };
  // Batch 5 heal block: skill-origin healing (not soul/trait healing, potions or status ticks) fails on a blocked fighter.
  ctx.heal=(f,n,opts)=>{
    if (!f || (f.hp <= 0 && !opts?.allowZeroHp)) return 0;
    if(!ctx.inTrait&&isHealBlocked(f,state)){ if(n>0)log(`${f.name} 本回合无法通过技能恢复体力`); return 0; }
    if(!ctx.inTrait && n>0){
      const tracker = activeSkillHealTracker.get(state);
      if (tracker && tracker.actor === f) tracker.used = true;
    }
    return restoreWithTraits(state, f, n, opts);
  };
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
// =============================================================================
// Shared deterministic skill-action phases (stepBattle + replayObservedTurn)
// =============================================================================
// Rules and hook order for a skill action live here once. Normal battle simulation
// uses effectContext; observed replay supplies a factory that builds makeObservedContext
// so recorded turns follow the exact same deterministic hook order without duplicating it.
function createSkillActionContextFactory(state, log, damage, data, {observed = false, observedEndSnapshots = null} = {}) {
  if (observed) {
    return (holder, other, extra) => makeObservedContext(state, holder, other, {...(extra || {}), observedEndSnapshots}, data);
  }
  return (holder, other, extra, withData = true) =>
    effectContext(state, log, damage, holder, other, extra, withData ? data : null);
}

function resolvePendingNotKoStatDrops(state, fs, order, makeCtx, log) {
  for (const f of order) {
    if (!f || f.hp <= 0) continue;
    const fSide = fs.indexOf(f);
    if (fSide < 0) continue;
    const foe = fs[1 - fSide];
    if (!foe || foe.hp <= 0) continue;
    const notKoDrops = (f.effects || []).filter(e => e.kind === 'pending' && e.spec?.op === 'notKoStatDownOrSwitchBlock');
    for (const p of notKoDrops) {
      if (foe !== p.spec.target) continue;
      const actCtx = makeCtx(f, foe, {side: fSide}, true);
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
            bind: 'foe', spec: {op: 'switchBlock'},
          });
        }
      } else {
        for (const key of STAT_KEYS) {
          foe.stages[key] = Math.max(-6, Math.min(6, (foe.stages[key] ?? 0) + p.spec.delta));
        }
        log?.(`${foe.name} 全属性变化 ${p.spec.delta}`);
      }
    }

  }
}

// Defender side, before the skill's negation checks: 肯扎特 on-foe-use-skill trigger and
// FOE_STATUS_PRE spec ops (status skills only, target must be alive).
function runFoeSkillPreCastHooks({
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

// Defender side, negation resolution in exact stepBattle order. Runs in normal battle and
// observed replay alike; returns whether the incoming skill is negated by this point.
function runFoeSkillNegationHooks({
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
  // Batch 10 对手技能无效/封属判定（圣谱元素 / 雷王2553 / 古王旧日之晷 / 光螳螂>280封属 / 初始之源1622）
  if (!negated && puniConsumeElemNullFoe(self, target, log)) negated = true;
  if (!negated && consumeGelaorui2553NullNextSkill(self, log)) negated = true;
  if (!negated && consumeBlockAnySkill(self, move, log)) negated = true;
  if (!negated && consumeNullFoeFirstAttack(target, self, move, actedFirst, log)) negated = true;
  if (!negated && leonidaTrySundialNullify(self, { ...move, pp: slot?.pp, ppBefore }, target, state, log)) negated = true;
  if (!negated && Number(move.Category) === 4 && guangtangFoeStatusBlocked(self, target, state)) {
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
  return {negated};
}

// Attacker side "beforeSkill" phase (命中前我方魂印效果). Returns flags consumed by the caller.
function runAttackerBeforeSkillHooks({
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
  return {mustHit, ignoreAttackImmune};
}

// Skill-aura phase: resets the per-action gate set, then runs skill-gate / custom auras.
// Called after the pre-aura negation branch and before status/attack-block and miss branches.
function runActionSkillAuraPhase({
  self, target, move, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx,
}) {
  self._actionSkillGateIds = new Set();
  if (hasSkillAura(self)) {
    procSkillAuras(self, makeCtx(self, target, {
      turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
    }, true));
  }
}

// Shared `voided` skill-effect hook dispatch (negated / blocked / invalid actions).
function runSkillVoidedHooks({
  effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx,
}) {
  if (!effectsHaveHook(effects, 'voided')) return false;
  applySkillHook('voided', effects, makeCtx(self, target, {
    turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst,
    hasFirstPriority: hasFirstPrio, slot,
  }, true));
  return true;
}

// `clone` defaults to the fast copy. Pass structuredClone to reproduce the previous stepBattle byte-for-byte.
export function stepBattle(previous,actions,data,clone=cloneBattleState,options=null) {
  const allFighters=Array.isArray(previous.teams)?previous.teams.flat():previous.fighters;
  if(allFighters.some(f=>!isPlayableMonsterId(f.monsterId))) throw Error('对局包含不受支持的精灵序号，请重新配置');
  if(previous.result) throw Error('对局已经结束');
  if(previous.fighters.length!==2) throw Error('需要双方配置');
  const silent=options?.silent===true;
  const meanRoll=options?.meanRoll===true;
  const state=clone(previous),fs=state.fighters;
  if (!state.data && data) Object.defineProperty(state, 'data', {value: data, enumerable: false, writable: true, configurable: true});
  if(!Array.isArray(actions)||actions.length!==2) throw Error('需要同时提交双方行动');
  activeStepStates.push(state);
  try {

  // Forced replacement phase (阵亡切宠): does not advance state.round; resolves switch-in + onEntry.
  if(state.phase==='switch') {
    if(!Array.isArray(state.teams)) throw Error('非队伍模式无法进入切宠阶段');
    const events=[];
    const log=silent?noopLog:(text,detail={})=>events.push({round:state.round,text,...detail});
    const entered=[];
    for(const s of resolveSwitchOrder(state, actions, options)) {
      if(!state.pendingSwitch?.[s]) continue;
      const act=actions[s];
      if(!act || typeof act!=='object' || act.type!=='switch' || !Number.isInteger(act.slot)) throw Error('阵亡方必须选择存活替补精灵登场');
      const team=state.teams[s];
      if(act.slot<0 || act.slot>=team.length || act.slot===state.active[s] || team[act.slot].hp<=0) throw Error('替补精灵槽位无效或已阵亡');
      const deadOut = team[state.active[s]];
      ensureSideState(state, s).lastOutSlot = state.active[s];
      state.active[s]=act.slot;
      fs[s]=team[act.slot];
      fs[s].turnsOnField=0;
      ensureGuardFields(fs[s]);
      if (deadOut && deadOut.hp <= 0) {
        kongyuanOnBenchDeathVanish(state, deadOut, s, log);
      }
      log(`${fs[s].name} 替补登场`,{side:s,switchSlot:act.slot,forced:true});
      applySideEntryHandoffs(state, s, log);
      entered.push(s);
    }
    syncTeamCounts(state);
    if(entered.length) runEntry(state, entered, state.round, events);
    syncShenhunStatusFlags(state);
    finalizeTeamPhase(state, log, false);
    if(state.result) log(state.result==='draw'?'对局结束：战平':`对局结束：${state.result} 方获胜`);
    if(silent) state.events=[]; else state.events.push(...events);
    return state;
  }

  const selected=resolveSubmittedActions(state,fs,actions,data);
  state.round++; const events=[];const log=silent?noopLog:(text,detail={})=>events.push({round:state.round,text,...detail});
  // 必须在主动切宠的 runEntry 之前写入本回合选招类型，供圣谕邪魇等在对手切宠登场消强/消回合时即时判定「对手未选择技能」
  state._roundChoiceKinds = selected.map(act => (act && act.ID != null) ? (Number(act.Category) === 4 ? 'status' : 'attack') : 'none');
  state._lastMoveSlotBySide = [null, null];
  // Voluntary switch resolves before turnStart so incoming fighter receives onEntry & foe's attack.
  const voluntaryEntered=[];
  for(const s of resolveSwitchOrder(state, actions, options)) {
    const act=selected[s];
    if(act?.switch==null) continue;
    const outgoing=fs[s];
    if (outgoing.pendingSwitchHeal > 0) {
      const ss = ensureSideState(state, s);
      ss.nextHeal = (ss.nextHeal ?? 0) + outgoing.pendingSwitchHeal;
      outgoing.pendingSwitchHeal = 0;
    }
    if ((state.boss ?? 0) === 0 && outgoing.monsterId === 4126 && outgoing.soul?.id === 'effectIcon:1357' && outgoing.hp > 0) {
      ensureSideState(state, s).pendingUranusPact = outgoing.stats.spd;
    }
    if (outgoing.monsterId === 4971 && state.sideState?.[s]) {
      delete state.sideState[s].xuntianjiStatusId;
    }
    ensureSideState(state, s).lastOutSlot = state.active[s];
    recordLeftStatusesForSide(state, s, outgoing);
    const xuanwuExpel = hasAliveXuanwuInBag(state);
    onFighterLeaveDuel(state, outgoing, xuanwuExpel ? 'expel' : 'voluntarySwitch', log);
    if (isQilingFighter(outgoing)) qilingClearBanishOnLeave(state, s);
    resetFighterOnSwitchOut(outgoing, {
      state,
      side: s,
      foe: fs[1 - s],
      log,
      clearRound: t => clearRoundEffects(t),
      clearShieldBarrier: t => clearShieldBarrier(t, log),
    });
    const incoming=state.teams[s][act.switch];
    state.active[s]=act.switch;
    fs[s]=incoming;
    incoming.turnsOnField=0;
    incoming._switchedInRound=state.round;
    if (xuanwuExpel) incoming._expelledSwitchIn = true;
    else incoming._voluntarySwitchIn = true;
    ensureGuardFields(incoming);
    log(
      xuanwuExpel
        ? `${outgoing.name} 退场（镇世神岳·玄武视作驱逐下场），${incoming.name} 登场`
        : `${outgoing.name} 退场，${incoming.name} 登场`,
      {side:s,switchSlot:act.switch,forced:false,expelled:xuanwuExpel},
    );
    applySideEntryHandoffs(state, s, log);
    if (!xuanwuExpel) {
      qilingOnFoeVoluntarySwitch(state, s, incoming, log);
      yingzhengRecordFoeVoluntarySwitch(state, s);
      consumeKeleifude1600SwitchWatch(state, s, log, () => battleRandom(state));
      keerdeDecaySushuang(outgoing, fs[1 - s], log, 'switch');
      // 4853 梅赫维特 朝曦：主动切换登场时立即选择并使用 1 号位技能，回合结束获得对应唱词
      if ((state.boss ?? 0) === 0 && isMhwt2038(incoming) && incoming.hp > 0) {
        const slot1 = incoming.moves?.[0];
        const mv1 = slot1 ? getMoveById(data, slot1.id) : null;
        if (mv1) {
          selected[s] = mv1;
          state._roundChoiceKinds[s] = Number(mv1.Category) === 4 ? 'status' : 'attack';
          incoming.traitState ??= {};
          incoming.traitState.mhwtChaoxiMoveId = mv1.ID;
          incoming.traitState.mhwtChaoxiRound = state.round;
          log(`${incoming.name} 触发「朝曦」，主动切换立即选择 1 号位技能「${mv1.Name}」`, {side: s, moveId: mv1.ID});
        }
      }
    }
    voluntaryEntered.push(s);
  }
  if(voluntaryEntered.length) {
    syncTeamCounts(state);
    runEntry(state, voluntaryEntered, state.round, events);
  }
  syncShenhunStatusFlags(state);
  for (const f of fs) {
    if (!Array.isArray(f.effects)) f.effects = [];
    if (!Array.isArray(f.statuses)) f.statuses = [];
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
  turnPlans.set(state,{moves:selected,order:null,firstSide:challengerOf(state)});
  // 5000 圣灵谱尼 轮回：选招后记录 PP 与能力等级快照
  for (const f of fs) puniCaptureActionSnapshot(f);
  // 万霆神律·雷伊 2146：场下观察对方每次概率异常附加（本步结束时解除）
  setStatusChanceObserver(state.teams ? (attacker, chance) => {
    leiyiObserveFoeStatusChance(state, attacker, chance, log);
    mhwtObserveFoeStatusChance(state, attacker, chance, log);
  } : null);
  // 不灭战魂·盖亚 2147：场下观察对方每次<=10%抗性触发（本步结束时解除）
  setStatusResistObserver(state.teams ? (victim, resPct) => gaia4947ObserveLowProbResist(state, victim, resPct, log) : null);
  // 4004 圣光格劳瑞 2121 + 4921 天堂极龙兽 2117 + 4761 琉梦 1972：观测异常尝试与进入事件
  setStatusAttemptObserver((victim, stId, applied) => {
    gelaoruiRecordParalysisEvent(state, victim, stId, applied);
    tiantangOnStatusApplied(state, victim, stId, applied, log);
    if (applied) emitBattleEvent(state, BATTLE_EVENTS.STATUS_APPLIED, { victim, statusId: stId, side: fs.indexOf(victim) });
    const vSide = fs.indexOf(victim);
    if (applied && vSide >= 0 && liumengHasHope(state, vSide)) {
      liumengOnHopeStatusInflicted(state, vSide, foe => clearRoundEffects(foe), log);
    } else if (!applied) {
      liumengMarkImmunityTriggered(victim, state);
    }
  });
  const fainted=new Set();
  // Batch 5 / #6（时点一览 §5.1 / §5.2 / §9 死亡结算统一延后）：
  // 将 0 血响应拆为两段：
  // 1) tryImmediateRebirth(f)：扣血归 0 当下仅执行致死即时复活/机盖延后弹伤登记/2610 致死得层，确保复活后不误触同回合击杀效果；
  // 2) finalizeDeath(f)：真正的死亡结算（星执者 +300、非复活 onKo/onDefeated 遗言、击杀方 onLethal、离场状态清理、syncTeamCounts）
  //    统一延后至 3 处 resolveDeathCheckpoint（先手后、后手/战阶末、回合末）在反同归于尽判定之后执行。
  let rebirths=0;
  let benchSnap = snapshotBenchResources(state);
  let inNoteKo = 0;
  const IMMEDIATE_REBIRTH_OPS = new Set(['rebirth', 'lingshenRebirth', 'inkalosHolyBlessing']);
  const GAIA_REFLECT_OPS = new Set(['gaiaDeathReflect']);
  const ruleHasOp = (node, ops) => {
    if (!node) return false;
    if (ops.has(node.op)) return true;
    if (Array.isArray(node.actions) && node.actions.some(a => ruleHasOp(a, ops))) return true;
    if (Array.isArray(node.then) && node.then.some(n => ruleHasOp(n, ops))) return true;
    return false;
  };
  const isImmediateRebirthRule = t => t?.hook === 'onKo' && (
    ruleHasOp(t, IMMEDIATE_REBIRTH_OPS)
    || (Array.isArray(t.if) && t.if.some(c => c?.op === 'previousTriggered'))
  );
  const isGaiaReflectRule = t => t?.hook === 'onKo' && ruleHasOp(t, GAIA_REFLECT_OPS);
  function tryImmediateRebirth(f) {
    if (!f || f.hp > 0 || fainted.has(f)) return false;
    const koSide = fs.indexOf(f);
    const defeatBlocksKo = isDuelDefeatActive(f) || Boolean(f.killedByXinghuangFury) || mhwtHasBao(f) || (koSide >= 0 && bailuoBlocksFoeKoEffects(fs[1 - koSide]));
    // Effect 2610 (圣光灵神 神诏之诀别): 受到致死伤害时获得 1 层神途之熠
    if (!f._shentu2610NotedThisZero && f.traits?.length && f.moves?.some(sl => getMoveById(data, sl.id)?.SideEffect?.includes(2610))) {
      f._shentu2610NotedThisZero = true;
      gainShentuLayers(f, 1, log);
    }
    if (!defeatBlocksKo) {
      // 机盖 (3056) 在战斗阶段行动中 0 血时登记至「机盖弹伤」节点（晚于行动后/行动结束时、早于死亡结算时点）
      if (state._deferGaiaReflect && f.traits?.some(isGaiaReflectRule)) {
        state._pendingGaiaReflect ??= [];
        if (!state._pendingGaiaReflect.includes(f)) state._pendingGaiaReflect.push(f);
      }
      const koFoe = koSide >= 0 ? fs[1 - koSide] : null;
      const hasRebirthOp = Boolean(f.traits?.some(t => t?.hook === 'onKo' && ruleHasOp(t, IMMEDIATE_REBIRTH_OPS)));
      if (hasRebirthOp) {
        const rebirthRules = f.traits.filter(isImmediateRebirthRule);
        inNoteKo++;
        try {
          emit('onKo', effectContext(state, log, damage, f, koFoe, {}, data), rebirthRules);
        } finally {
          inNoteKo--;
        }
      }
      if (f.hp <= 0 && koSide >= 0 && isMaluodisiFighter(f)) {
        maluodisiTryRebirth(f, fs[1 - koSide], state, () => battleRandom(state), log, t => clearRoundEffects(t));
      }
    }
    if (f.hp > 0) {
      delete f._shentu2610NotedThisZero;
      rebirths++;
      return true;
    }
    return false;
  }
  function finalizeDeath(f){
    if(!f || f.hp>0 || fainted.has(f)) return;
    inNoteKo++;
    try {
      const koSide = fs.indexOf(f);
      if (koSide >= 0 && state.sideState?.[koSide]?.starKeeper?.active && f.monsterId !== 4643) {
        state.sideState[koSide].starKeeper.energy += 300;
        log(`${f.name} 阵亡，星执者获得 300 点能量（当前 ${state.sideState[koSide].starKeeper.energy}）`);
      }
      const defeatBlocksKo = isDuelDefeatActive(f) || Boolean(f.killedByXinghuangFury) || mhwtHasBao(f) || (koSide >= 0 && bailuoBlocksFoeKoEffects(fs[1 - koSide]));
      if (f.traits?.length) {
        if (!f._shentu2610NotedThisZero && f.moves?.some(sl => getMoveById(data, sl.id)?.SideEffect?.includes(2610))) {
          f._shentu2610NotedThisZero = true;
          gainShentuLayers(f, 1, log);
        }
        fainted.add(f);
        if (defeatBlocksKo) {
          log(`${f.name} 无法触发被击败类效果`);
        } else {
          const koFoe = koSide >= 0 ? fs[1 - koSide] : null;
          const hasRebirthOp = f.traits.some(t => t?.hook === 'onKo' && ruleHasOp(t, IMMEDIATE_REBIRTH_OPS));
          const deathOnKoRules = f.traits.filter(t => t?.hook === 'onKo' && !isGaiaReflectRule(t) && !(hasRebirthOp && isImmediateRebirthRule(t)));
          if (deathOnKoRules.length) {
            emit('onKo', effectContext(state, log, damage, f, koFoe, {}, data), deathOnKoRules);
          }
          if (f.hp <= 0) emit('onDefeated', effectContext(state, log, damage, f, koFoe, {}, data), f.traits);
        }
        if(f.hp>0){fainted.delete(f);delete f._shentu2610NotedThisZero;rebirths++;}
      } else {
        fainted.add(f);
      }
      if (f.hp <= 0) {
        delete f._shentu2610NotedThisZero;
        if (koSide >= 0) {
          if (isQilingFighter(f)) qilingClearBanishOnLeave(state, koSide);
          if (f.traitState?.leoZhoubian > 0) {
            f.traitState._leoZhoubianOnKo = f.traitState.leoZhoubian;
          }
          runRegisteredOnLeave(f, { state, side: koSide, foe: fs[1 - koSide], reason: 'ko', log });
          keerdeClearSushuang(f, log);
          huanyuanOnDeath(f, state, koSide, log);
          const killer = fs[1 - koSide];
          recordLeftStatusesForSide(state, koSide, f);
          procSpecOnFoeKo(state, f, killer, ensureSideState, log);
          onWuweiKill(state, killer, koSide, log);
          suojieOnKoTransfer(state, killer, f, koSide, log);
          moruierOnDefeated(state, f, koSide, log);
          zhaoyunOnDefeated(f, log);
          if (killer?.hp > 0 && isYingzhengFighter(killer)) yingzhengOnKo(killer, f, {state, log});
          if (killer?.hp > 0) dispatchCarriedSkillHook('onLethal', killer, effectContext(state, log, damage, killer, f, {side: 1 - koSide, koEffectsBlocked: isDuelDefeatActive(killer)}, data), data, getMoveById, parseEffects, SKILL_EFFECTS);
        }
        onFighterLeaveDuel(state, f, 'ko', log);
        emitBattleEvent(state, BATTLE_EVENTS.KO, { fighter: f, side: koSide, killer: koSide >= 0 ? fs[1 - koSide] : null });
        syncTeamCounts(state);
      }
      benchSnap = syncBenchGuard(state, benchSnap, log);
      if (f.hp <= 0 && f.monsterId === 4971 && koSide >= 0 && state.sideState?.[koSide]) {
        delete state.sideState[koSide].xuntianjiStatusId;
      }
      clearShiyanTearsIfCanglanDead(state);
    } finally {
      inNoteKo--;
    }
  }
  function noteKo(f){
    if(tryImmediateRebirth(f)) return;
    finalizeDeath(f);
  }
  // Batch 29 r2: raw HP loss. Attack hits call it directly (their reduction already ran in modifyIncoming); roundDmg
  // is the HP the holder lost this round, read by roundDamageTaken at turn end.
  let activeActor=-1;
  function loseHp(f,n){
    const actual=hurt(f,n);
    if(actual>0&&activeActor>=0&&f===fs[1-activeActor]) fs[activeActor].lastDamageDealt=(fs[activeActor].lastDamageDealt??0)+actual;
    if(actual>0&&f.traits?.length){f.hpLostRound=state.round; const prev=f.roundDmg?.r===state.round?f.roundDmg.n:0; f.roundDmg={r:state.round,n:prev+actual};}
    // 技能残留体力时点（时点一览 §5.1 行动结束时，id506 / id1068）：
    // 对手出手流程中受到任意致命伤害（含红伤后的粉/固/真伤补刀）时残留指定体力，不受封回血/减疗影响。
    if (actual > 0 && f.hp <= 0 && state.inBattlePhase && activeActor >= 0 && f === fs[1 - activeActor]) {
      const keepVals = (f.effects || [])
        .filter(e => e.kind === 'turn' && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.actionEndEndure && e.spec.endure > 0)
        .map(e => Number(e.spec.endure));
      if (keepVals.length) {
        const keep = Math.min(f.maxHp, Math.max(...keepVals));
        f.hp = keep;
        log(`${f.name} 受到致命伤害，触发残留体力效果，保留 ${keep} 点体力`);
        return actual;
      }
    }
    if (actual > 0 && f.hp <= 0 && state.inBattlePhase && !f.killedByXinghuangFury) {
      const fIdx = fs.indexOf(f);
      const foeActed = fIdx >= 0 && state._roundChoiceKinds?.[1 - fIdx] !== 'none';
      if (queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: f, state, foeActed, log, clearRound: t => clearRoundEffects(t), data })) return actual;
    }
    // 反同归于尽暂缓：若对手已归零且非嵌套在 onKo（如机盖死亡弹伤）内，行动方因反伤/反弹归零时暂缓复活与死亡结算，
    // 留待死亡结算时点保留 1 点体力，避免误消耗复活或触发死亡效果。
    const deferActorMutualKo = inNoteKo === 0 && activeActor >= 0 && f === fs[activeActor] && fs[1 - activeActor]?.hp <= 0;
    if(actual>0&&f.hp<=0&&!deferActorMutualKo) tryImmediateRebirth(f);
    return actual;
  }
  // 机盖弹伤时点（时点一览 §5.1 L380 / §5.2 L423）：晚于行动后/行动结束时，早于死亡结算时点。
  function flushPendingGaiaReflect() {
    const pending = state._pendingGaiaReflect;
    delete state._pendingGaiaReflect;
    if (!pending?.length) return;
    for (const g of pending) {
      const gSide = fs.indexOf(g);
      if (gSide < 0 || g.hp > 0 || !g.traits?.length) continue;
      const foeG = fs[1 - gSide];
      if (!foeG || foeG.hp <= 0) continue;
      const gaiaRules = g.traits.filter(isGaiaReflectRule);
      if (!gaiaRules.length) continue;
      emit('onKo', effectContext(state, log, damage, g, foeG, {}), gaiaRules);
      if (g.hp > 0) {
        delete g._shentu2610NotedThisZero;
        fainted.delete(g);
        syncTeamCounts(state);
      }
    }
  }
  // 实机死亡结算时点与反同归于尽机制（时点一览 §5.1 / §5.2 / §9）：
  // 同一行动/反伤/反弹结算后若双方场上精灵体力同时归零，当前行动方保留 1 点体力存活，仅对真正阵亡的一方结算死亡效果。
  function resolveDeathCheckpoint(survivorSide) {
    if (fs[0].hp <= 0 && fs[1].hp <= 0) {
      const keepSide = survivorSide === 0 || survivorSide === 1 ? survivorSide : firstSide;
      const survivor = fs[keepSide];
      survivor.hp = 1;
      delete survivor._shentu2610NotedThisZero;
      fainted.delete(survivor);
      syncTeamCounts(state);
      log(`${survivor.name} 触发反同归于尽机制，保留 1 点体力存活`, {side: keepSide, antiMutualKo: true});
      const fallen = fs[1 - keepSide];
      if (fallen.hp <= 0 && !fainted.has(fallen)) finalizeDeath(fallen);
      drainBattleEvents(state, { state, log, damage, heal, data });
      return true;
    }
    for (const f of fs) {
      if (f.hp <= 0 && !fainted.has(f)) {
        finalizeDeath(f);
        drainBattleEvents(state, { state, log, damage, heal, data });
      }
    }
    return false;
  }
  // Every other HP loss (fixed, percent, status ticks, recoil) routes through the unified battle damage system.
  const {damage, damageDetailed} = createBattleDamageSystem(state, log, data, {
    loseHp,
    soulSurvive,
    getActiveActor: () => activeActor,
    onQiaoXuanyuanExecute: (attacker, victim, dealtAmt) => tryQiaoXuanyuanExecute(attacker, victim, dealtAmt),
  });
  ACTIVE_STEP_DAMAGE.set(state, damageDetailed);
  // 镇世·乔特鲁德 玄源之㡣：造成任意非致死伤害后，若自身最大体力 20% > 对手当前体力，
  // 牺牲玄源以体力消耗方式将对手体力归 0（可穿常规免死），并仅提升自身 20% 体力上限（不回血）
  function tryQiaoXuanyuanExecute(attacker, victim, dealtAmt) {
    if ((state.boss ?? 0) !== 0) return false;
    if (!attacker || attacker.monsterId !== 4186 || attacker.hp <= 0) return false;
    if (!victim || victim === attacker || victim.hp <= 0 || !(dealtAmt > 0)) return false;
    const st = attacker.traitState;
    if (st?.['qiao:xuanyuan']?.a !== 1) return false;
    if (!(Math.floor(attacker.maxHp * 0.2) > victim.hp)) return false;
    st['qiao:xuanyuan'].a = 0;
    const aSide = fs.indexOf(attacker);
    if (aSide >= 0 && state.sideState?.[aSide]) state.sideState[aSide].xuanyuanAlive = false;
    const boost = Math.floor(attacker.maxHp * 0.2);
    attacker.maxHp += boost;
    victim.hp = 0;
    log(`玄源之㡣牺牲自身消耗 ${victim.name} 全部体力，并提升 ${attacker.name} 20%（+${boost}）体力上限`);
    tryImmediateRebirth(victim);
    return true;
  }
  function heal(f,n,opts){return restoreWithTraits(state,f,n,opts);}
  // Items occupy the whole action and resolve before skills; two items resolve in side order.
  // 双方都不出手（都用药）：挑战方先（华尔兹、PVE 百科）。
  // Declared before soulSurvive so lethal round-start/aura damage on 镇世·乔特鲁德 never hits TDZ.
  let order=[challengerOf(state),1-challengerOf(state)];
  let firstSide=challengerOf(state);
  // Batch 5: a lethal red hit may leave a soul-granted HP remainder. Runs after shields and skill endure (68/506...).
  function soulSurvive(target, attacker, amount, turn, move, i, totalHitAmount = amount) {
    const treatAsLethal = queryRuleAny(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL, { fighter: target, source: attacker, channel: 'attack', amount, state });
    if (!target.traits?.length || target.hp <= 0 || (!(amount >= target.hp) && !treatAsLethal)) return amount;
    // Effect 2610 (圣光灵神 神诏之诀别): 受到致死伤害时获得 1 层神途之熠（含被 13311 视为致死伤害的非致死命中）
    if (treatAsLethal && amount < target.hp && target.moves?.some(sl => getMoveById(data, sl.id)?.SideEffect?.includes(2610))) {
      gainShentuLayers(target, 1, log);
    }
    const ctx=effectContext(state, log, damage, target, attacker, {turnIndex:turn, move, side:1-i, movedFirst:firstSide===1-i, damageAmount:totalHitAmount});
    emit('surviveLethal', ctx, target.traits);
    if (!ctx.surviveKeep) return amount;
    const keep=Math.min(ctx.surviveKeep, target.hp);
    log(`${target.name} 受到致命伤害，魂印令其保留 ${keep} 点体力`);
    return Math.min(amount, Math.max(0, target.hp-keep));
  }
  state.prevRoundFixedDmg = state.roundFixedDmg ?? 0;
  state.roundFixedDmg = 0;
  state.prevRoundTrueDmg = state.roundTrueDmg ?? 0;
  state.roundTrueDmg = 0;
  state.roundUsedSkill = [false, false];
  state._roundChoseSkill = [false, false];
  state._roundActed = [false, false];
  state.inBattlePhase = false;
  const foeNoDmgPreRound = [state.sideState?.[0]?.foeNoDmgStatusTurns ?? 0, state.sideState?.[1]?.foeNoDmgStatusTurns ?? 0];
  const wuxingPreRound = snapshotWuxingTurns(state);
  beginTraitTurn(fs);
  const startSides=roundStartSides(state);
  for(const sideIdx of startSides) {
    const f = fs[sideIdx];
    // 神灵系（神途之熠）：每回合开始层数减半，归零则还原属性
    if (f.type === 223 && f.traitState?.['counter:shentu']) {
      const next = Math.floor((f.traitState['counter:shentu'].n ?? 0) / 2);
      f.traitState['counter:shentu'].n = next;
      const revertType = f.baseType ?? (f.monsterId === 3311 ? 65 : null);
      if (next <= 0 && revertType != null) {
        f.type = revertType;
        log(`${f.name} 失去全部神途之熠，还原为原属性`);
      }
    }
    const foeTs = fs[1 - sideIdx];
    const foePpBeforeTs = snapshotMovePps(foeTs);
    if (foeTs) foeTs._statUpClearedCount = 0;
    if(f.hp>0 && f.traits?.length) emit('turnStart', effectContext(state, log, damage, f, foeTs, {selectedMove: selected[sideIdx]}), f.traits);
    huanyuanRunTransferredTurnStart(state, sideIdx, log);
    if(f.hp>0) procSpecTurnStart(f, heal, state, log);
    const moon = (f.effects || []).find(e => !e.delay && e.turns > 0 && e.spec?.op === 'moonNight');
    if (moon && f.hp > 0) applyStatus(f, 27, moon.turns, log, undefined, false, () => battleRandom(state), {convert: true});
    beginRoundAuras([f], state.round, fighter => effectContext(state, log, damage, fighter, fs[1 - fs.indexOf(fighter)], {}));
    checkFoePpDropAndMark(foeTs, foePpBeforeTs, state.round);
    if (foeTs && foeTs._statUpClearedCount > 0) flushSpecStatUpCleared(foeTs, f, effectContext(state, log, damage, foeTs, f, {}));
  }
  const startOrder=startSides.map(s=>fs[s]);
  // 回合开始时类技能效果（如 39 降 PP）：在先后手判定之前、被挑战方先；被控的一方当回合无法出招，不生效（#34）。
  const preRoundStartPps = [snapshotMovePps(fs[0]), snapshotMovePps(fs[1])];
  procRoundStartSkillEffects(fs, selected, (self, target, extra) =>
    effectContext(state, log, damage, self, target, extra), data, experimentalPlan, startSides, f => isControlled(f) || isActionImmobilized(f) || isDuelImmobilized(f, fs[1 - fs.indexOf(f)], canUseMoveSlot));
  benchSnap = syncBenchGuard(state, benchSnap, log);
  checkFoePpDropAndMark(fs[0], preRoundStartPps[0], state.round);
  checkFoePpDropAndMark(fs[1], preRoundStartPps[1], state.round);
  order=[challengerOf(state),1-challengerOf(state)];
  const gaveUp = m => !m || Boolean(m.item) || m.switch != null;
  const bothGaveUp = gaveUp(selected[0]) && gaveUp(selected[1]);
  const anyGaveUp = gaveUp(selected[0]) || gaveUp(selected[1]);
  const bothItems = selected.every(m => m?.item || m?.switch != null);
  // 时点一览 §4（L66-69）：任一方放弃出手时跳过必先/先制/速度判定，双方先制等级归 0；单方放弃则另一方获先手权，双方放弃则挑战方获先手权。
  const priority = anyGaveUp
    ? [0, 0]
    : resolveRoundPriorities(fs, selected, state, data, damage, log, true);
  if (anyGaveUp) {
    for (let s = 0; s < 2; s++) {
      if (selected[s] && !gaveUp(selected[s])) {
        if (fs[s].nextPriority) delete fs[s].nextPriority;
        consumeNextSkillPriorityBonus(fs[s]);
      }
    }
  }
  for (let i = 0; i < 2; i++) {
    fs[i]._roundPriority = Number.isFinite(priority[i]) ? priority[i] : 0;
  }
  if (!bothItems) {
    if (anyGaveUp) {
      const isItemOrSwitch = m => Boolean(m?.item || m?.switch != null);
      if (isItemOrSwitch(selected[0]) && !isItemOrSwitch(selected[1])) order = [0, 1];
      else if (isItemOrSwitch(selected[1]) && !isItemOrSwitch(selected[0])) order = [1, 0];
      else if (gaveUp(selected[0]) && !gaveUp(selected[1])) order = [1, 0];
      else if (gaveUp(selected[1]) && !gaveUp(selected[0])) order = [0, 1];
    } else {
      const spd0 = actingSpeed(fs[0], fs[1], state, selected[1]);
      const spd1 = actingSpeed(fs[1], fs[0], state, selected[0]);
      const tied = priority[0] === priority[1] && spd0 === spd1 && !bothForcedFirst(priority[0], priority[1]);
      const tieRoll = tied ? battleRandom(state) : 1;
      order = actingOrder(priority[0], priority[1], spd0, spd1, false, tieRoll, challengerOf(state));
    }
  }
  // 实机先手权规则（时点一览 §4）：单方放弃出手（吃药/换宠/等待）则另一方获先手权；双方放弃则挑战方获先手权。
  // 吃药/换宠仍按 `order` 在行动顺序中先结算，仅 `firstSide` 先手权与实际先/后出手语义分离。
  firstSide = bothGaveUp
    ? challengerOf(state)
    : gaveUp(selected[0]) !== gaveUp(selected[1])
      ? (gaveUp(selected[0]) ? 1 : 0)
      : order[0];
  const firstOrder = [firstSide, 1 - firstSide];
  turnPlans.get(state).order = order;
  turnPlans.get(state).firstSide = firstSide;
  turnPlans.get(state).acted = state._roundActed;
  // (#37) turnOrder runs once acting order is finalized and before the first side acts.
  for (const idx of firstOrder) {
    const f = fs[idx], foe = fs[1 - idx];
    if (f.hp > 0 && foe.hp > 0 && f.traits?.length) {
      const foePpBeforeTo = snapshotMovePps(foe);
      foe._statUpClearedCount = 0;
      emit('turnOrder', effectContext(state, log, damage, f, foe, {movedFirst: firstSide === idx, hasFirstPriority: firstSide === idx}), f.traits);
      checkFoePpDropAndMark(foe, foePpBeforeTo, state.round);
      if (foe && foe._statUpClearedCount > 0) flushSpecStatUpCleared(foe, f, effectContext(state, log, damage, foe, f, {}));
    }
  }
  // Batch 29r2 (status): stage checkpoints. Before each action, and before the battle-phase end, every holder whose soul
  // reads stage changes (stageCheck nodes) sees the stage changes made since the previous checkpoint. `lastActor` is the
  // side whose action produced them (-1 for round-start effects and round-end ticks).
  const stageHolders=fs.map(f=>traitsHaveHook(f.traits,'stageCheck'));
  let lastActor=-1;
  // 镇世·乔特鲁德 2028：每次行动结束后结算「被攻击时」登记的待定粉伤（本回合仍未受异常才结算）
  const flushQiaoPending=()=>{
    for(const f of fs) if(f.hp>0 && f.monsterId===4186 && f.traitState?.['qiao:pendingPink']?.a===1)
      qiao2028FlushPendingPink(effectContext(state, log, damage, f, fs[1-fs.indexOf(f)], {}));
  };
  const stageCheckpoint=actor=>{
    for(let h=0;h<fs.length;h++){
      if(!stageHolders[h]||fs[h].hp<=0) continue;
      const ctx=effectContext(state, log, damage, fs[h], fs[1-h], {});
      ctx.actorIsFoe=actor===1-h;
      emit('stageCheck', ctx, fs[h].traits);
    }
  };
  if (fs[0].hp <= 0 || fs[1].hp <= 0) resolveDeathCheckpoint(firstSide);
  try {
  state.inBattlePhase = true;
  turnPlans.get(state).battleStarted = true;
  state._roundAtkDmg = 0;
  state.lastTurnSkillFailed = [false, false];
  for(let turn=0;turn<2;turn++) {
    syncShenhunStatusFlags(state);
    if (turn > 0) flushQiaoPending();
    const i=order[turn],self=fs[i],target=fs[1-i];
    let move=selected[i];
    const hasFirstPrio = firstSide === i;
    activeActor=-1;
    if(self.hp<=0||target.hp<=0) break;
    if(stageHolders.some(Boolean)){stageCheckpoint(lastActor);lastActor=i;}
    if (self.traits?.length) {
      emit('actionStart', effectContext(state, log, damage, self, target, {turnIndex: turn, move, side: i, hasFirstPriority: hasFirstPrio}, data), self.traits);
      if (self.hp <= 0 || target.hp <= 0) { resolveDeathCheckpoint(i); break; }
    }
    // 「对手行动开始时」：当前行动者是对方的对手，先结算对方身上的毒/烧等。
    tickStatusesOnOpponentActionStart(target, self, {damage, heal, random:()=>battleRandom(state), log});
    resolveDeathCheckpoint(i);
    if(self.hp<=0||target.hp<=0) break;
    delete self.lastDamageDealt;
    activeActor=i;
    try {
    if(!move) {log(`${self.name} 的技能 PP 已耗尽，本回合等待`);continue;}
    if(move.switch!=null) continue;
    if(move.item==='hp') {log(`${self.name} 使用体力药，恢复 ${heal(self,250)} HP（本回合不出招）`,{side:i,item:'hp'});continue;}
    if(move.item==='pp') {
      const restored=self.moves.map(slot=>{
        if(slot.locked || slot.maxPp===0) return {moveId:slot.id,amount:0};
        const max=slot.maxPp!=null?slot.maxPp:getMoveById(data, slot.id).MaxPP;
        const amount=Math.max(0,Math.min(20,max-slot.pp));
        slot.pp+=amount;
        return {moveId:slot.id,amount};
      });
      log(`${self.name} 使用 PP 药，全部携带技能各恢复最多 20 PP（本回合不出招）`,{side:i,item:'pp',restored});continue;
    }
    state._roundChoseSkill[i] = true;
    // 4808 讳迹·米修莉 入魅：选招时即消耗标记；若米修莉在场，对手本次技能转化为 13749 摸摸（仍扣原技能 PP）
    const charmedMoveId = mixiuliTryConsumeCharmForMove(self, target, log);
    if (isControlled(self) || isActionImmobilized(self) || isDuelImmobilized(self, target, canUseMoveSlot)) {
      log(`${self.name} ${isControlled(self) ? '处于控制类异常' : isDuelImmobilized(self, target, canUseMoveSlot) ? '处于骑士决斗且无可用第五技能' : '处于无法行动状态'}，本回合无法出招`,{side:i});
      continue;
    }
    let slot = self.moves.find(s=>s.id===move.ID);
    if (!slot) { log(`${self.name} 本回合未持有原定技能，跳过行动`); continue; }
    const duelConv = resolveDuelMoveConversion(self, move, slot, data, canUseMoveSlot, getMoveById, log);
    if (duelConv.immobilized) continue;
    move = duelConv.move;
    slot = duelConv.slot;
    if (hasOverclock(self)) {
      slot.pp = move.MaxPP;
      log(`${self.name} 处于超频，恢复「${move.Name}」全部 PP`);
    }
    if (slot?.fifth && blocksFifthSkill(self)) {
      log(`${self.name} 处于沉默，第五技能无法使用`);
      continue;
    }
    if (slot?.fifth && self.traitState?.['wuxin:fifthLocked']?.a === 1) {
      log(`${self.name} 第五技能尚未解封，无法使用`);
      continue;
    }
    const freeNingjie = (self.traitState?.['counter:ningjie']?.n ?? 0) > 0
      || (self.traitState?.['leiyi:awaken']?.l ?? 0) > 0
      || slot.id === 38568
      || ([29149, 29150, 38086].includes(slot.id) && (self.traitState?.['counter:heroGlory']?.n ?? 0) >= 3)
      || (slot.id === 38148 && self.traitState?.['qiao:jinzu']?.a === 0 && !self.traitState?.['qiao:jinzu']?.v)
      || (slot.id === 38147 && self.traitState?.['qiao:xuanyuan']?.a === 0 && !self.traitState?.['qiao:xuanyuan']?.v)
      || (self.type === 223 && slot.id === 38626)
      || isShentuDivine(self)
      || shenhunFreeSlotAllowed(self, slot)
      || isCanglanUnshielded(self)
      || isWuweiSoul(self, state)
      || kongyuanIgnoresPpForMove(self, slot, state);
    if (slot.pp <= 0 && !freeNingjie) { log(`${self.name} 的所选技能 PP 已耗尽，无法出招`); continue; }
    self._usedSkillRound = state.round;
    self._lastUsedMoveId = move.ID;
    state.roundUsedSkill[i] = true;
    state._roundActed[i] = true;
    // 时点一览 §4（L76-78）：获得先手权且实际进入出手流程 → 先出手 (true/0)；
    // 未获先手权且先手方已实际出手 → 后出手 (false/1)；先手方被控/无法行动未实际出手 → 后手方既非先出手也非后出手 (null)。
    const actedFirst = hasFirstPrio;
    const actedSecond = !hasFirstPrio && Boolean(state._roundActed[firstSide]);
    const actorMovedFirst = actedFirst ? true : actedSecond ? false : null;
    const moveTurnIndex = actedFirst ? 0 : actedSecond ? 1 : null;
    const foeMovedFirst = actedFirst ? false : actedSecond ? true : null;
    const foeTurnIndex = actedFirst ? 1 : actedSecond ? 0 : null;
    if (state._lastMoveSlotBySide) state._lastMoveSlotBySide[i] = slot;
    const wuweiActive = isWuweiSoul(self, state);
    const ppBefore = slot.pp;
    const wuweiForceExec = wuweiActive && ppBefore === 0;
    if (wuweiActive) {
      move = resolveWuweiFifthMove(self, move, data, getMoveById, state);
    }
    if ([1, 2].includes(Number(move.Category))) {
      state._roundAtkUsed = state.round;
    }
    const gemEffects = resolveGemEffects(slot.gemId, data?.gems);
    const freePpRule = gemEffects.find(e => e.id === 1703);
    const ppSavedByGem = freePpRule && battleRandom(state) * 100 < freePpRule.args[0];
    const ppSavedBy2569 = ake2569ShouldSavePp(self, target, state, () => battleRandom(state), move);
    if (ppSavedBy2569) slot._pp2569Handled = true;
    slot._wasHighestPpAtk = isHighestPpAttackMove(self, slot);
    slot._wasLowestPpAtk = isLowestPpAttackMove(self, slot);
    // 自然扣除 PP 延后至「行动结束时」（时点一览 §5.1 L357），此处先判定并保留免扣原因与随机数序列。
    let naturalPpFreeReason = null;
    if (zhaoyunHasWushuang(self, state)) naturalPpFreeReason = `${self.name} 处于「龙胆世无双」，使用技能不消耗 PP`;
    else if (ppSavedBy2569) naturalPpFreeReason = `${self.name} 极度·冰点触发不消耗 PP`;
    else if (ppSavedByGem) naturalPpFreeReason = `${self.name} 触发活力维持宝石，本次未消耗 PP`;
    else if (isCanglanUnshielded(self)) naturalPpFreeReason = `${self.name} 不处于护盾状态，使用技能不消耗 PP`;
    else if (self.type === 223 && (self.traitState?.['counter:shentu']?.n ?? 0) > 0) naturalPpFreeReason = `${self.name} 处于神灵系，使用技能不消耗 PP`;
    if (charmedMoveId) {
      move = getMoveById(data, charmedMoveId) ?? {
        ID: 13749, Name: '摸摸', Category: 1, Power: 0, Priority: 0, Accuracy: 100, MaxPP: 40,
        SideEffect: [450], SideEffectArg: [88, 331],
      };
    }
    log(`${self.name} 使用「${move.Name}」`,{side:i,moveId:move.ID});
    const plan=self.experimental?experimentalPlan(move,data):{effects:parseEffects(move),warnings:[]};
    let effects=gemEffects.length?[...plan.effects,...gemEffects]:plan.effects;
    let retryPower = 0;
    const retryWeiershi = hook => {
      if (!effects.some(e => e.id === 2501) || self.hp <= 0 || target.hp <= 0) return false;
      const retry = effectContext(state, log, damage, self, target, {move, side:i, slot}, data);
      applySkillHook(hook, effects.filter(e => e.id === 2501), retry);
      retryPower = retry.retryPower;
      effects = [];
      return retryPower > 0;
    };
    for(const warning of plan.warnings) log(`实验限制：${warning}`,{side:i,moveId:move.ID,kind:'limitation'});
    const tracker = {actor: self, used: false};
    activeSkillHealTracker.set(state, tracker);
    if ([1, 2].includes(Number(move.Category))) {
      consumeXinghuang1098AtkPrioHit(self, move, state);
    }
    if (Number(move.Category) === 4) {
      gelaonsiConsumeFoeStatusDebuff(self, move, log);
    }
    if ([1, 2].includes(Number(move.Category)) && mysticBlocksAttackSideDebuff(self, target)) {
      self._blockAttackDebuffs = true;
    }
    const makeSkillActionCtx = createSkillActionContextFactory(state, log, damage, data);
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
    // 4599 索杰德尔魂印命起侧：对手使用威力不高于 40*命起 的攻击技能时减少 1 层命起并令对手睡眠，未触发则可穿盔免疫此次攻击
    if (!negated && [1, 2].includes(Number(move.Category))) {
      const sjCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
      const sjRes = suojieCheckIncomingPowerThreshold(state, target, self, move, sjCtx);
      if (sjRes.slept) {
        state.lastTurnSkillFailed[i] = true;
        log(`${self.name} 因对手魂印陷入睡眠，本次出手被打断`);
        continue;
      }
      if (sjRes.blocked) {
        const preIgnoresAtk = beforeIgnoreAtkImm || skillEffectIgnoresAttack(effects)
          || (self.effects || []).some(e => !e.delay && e.spec?.op === 'ignoreAttackImmune' && (e.hits == null || e.hits > 0));
        if (!preIgnoresAtk) {
          negated = true;
        } else {
          log(`${self.name} 无视了 ${target.name} 魂印的攻击免疫`);
        }
      }
    }
    const bafangActive = hasBafangZhenwudi(self);
    const targetTypeBefore = target.type;
    const targetBaseTypeBefore = target.baseType;
    // 「使用」也包括被对手魂印无效（狮盔 / 龙威，时点表「命中前」）：本技能的 onUse 效果照常结算，
    // 「技能使用成功时」类（4 / 5 / 585，'voided' hook）也结算；只在 miss 时触发的效果（如 1282）不结算。
    if (effects.some(effect => SKILL_EFFECTS.get(effect.id)?.hooks.includes('onUse')))
      procOnUse(effects, effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}));
    if (target.type !== targetTypeBefore && xuanwuBlocksTypeStrip(state, target, self)) {
      target.type = targetTypeBefore;
      target.baseType = targetBaseTypeBefore;
      delete target._tempDragonType;
      log(`${target.name} 受镇世神岳·玄武庇护，系别无法被对手剥离`);
    }
    // 龙琰 (4712 / 1914) 虐龙古咒：每使用第奇数/偶数次属性技时，消除对应项目并附 250 龙/邪灵伤害
    if (self.monsterId === 4712 && self.soul?.id === 'effectIcon:1914' && Number(move.Category) === 4 && (state.boss ?? 0) === 0 && self.hp > 0) {
      const curseCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, slot}, data);
      runLongyanCurse(self, target, move, state, curseCtx, {
        applyDamage: true,
        onStatUpCleared: () => {
          procStatUpClearedAuras(target, self, 1, curseCtx);
          flushSpecStatUpCleared(target, self, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i}));
        },
      });
    }
    // 打盔/技能无效出口的暴击破防（官方口径：只有 miss 阻止暴击，打狮盔/技能无效照样判定暴击并破除防御/特防正强化）。
    const tryNegatedCritDefenseBreak = () => {
      const cat = Number(move.Category);
      if (![1, 2].includes(cat) || target.hp <= 0) return;
      const defKey = cat === 1 ? 'def' : 'spDef';
      if ((target.stages?.[defKey] ?? 0) <= 0) return;
      let critOnNegated = forcedCritAgainst(target) || takeMustCrit(self) || queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: self, target, side: i, state });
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
        log(`${self.name} 使用 0 PP 技能触发强制执行，无视技能无效`);
      } else {
        state.lastTurnSkillFailed[i] = true;
        if (Number(move.Category) === 4) self.statusFailedRound = state.round;
        log(`${self.name} 的「${move.Name}」因对手魂印失效`,{side:i,moveId:move.ID});
        tryNegatedCritDefenseBreak();
        if (!retryWeiershi('voided')) {
        runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
        if (self.hp > 0 && target.hp > 0 && self.traits?.length && [1, 2].includes(Number(move.Category))) {
          const blockedAfterOps = new Set(['diluAfterAttack']);
          const blockedRules = self.traits.filter(t => blockedAfterOps.has(t.op) || t.then?.some?.(n => blockedAfterOps.has(n.op)));
          if (blockedRules.length) {
            emit('afterAttack', effectContext(state, log, damage, self, target, {
              turnIndex: moveTurnIndex, move, side: i, dealt: 0, crit: false, hit: false,
              movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot, attackBlocked: true,
            }, data), blockedRules);
          }
        }
        if (isXinghuangFighter(self) && target.hp > 0) triggerXinghuangFury(self, target, move, state, data, {ctx: effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data), random: () => battleRandom(state), log, turnIndex: moveTurnIndex, movedFirst: actorMovedFirst});
        continue;
        }
      }
    }
    runActionSkillAuraPhase({
      self, target, move, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx,
    });
    if (self.hp<=0 || target.hp<=0) continue;
    if (!bafangActive && !wuweiForceExec && shishenCancelsStatusMove(self, move, () => battleRandom(state), log)) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      if (isXinghuangFighter(self) && target.hp > 0) triggerXinghuangFury(self, target, move, state, data, {ctx: effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data), random: () => battleRandom(state), log, turnIndex: moveTurnIndex, movedFirst: actorMovedFirst});
      continue;
    }
    if (!bafangActive && !wuweiForceExec && !leiyiAwakenedOverrides(self) && statusMoveBlockedByAura(self, move, () => battleRandom(state), log, target)) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      if (isXinghuangFighter(self) && target.hp > 0) triggerXinghuangFury(self, target, move, state, data, {ctx: effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data), random: () => battleRandom(state), log, turnIndex: moveTurnIndex, movedFirst: actorMovedFirst});
      continue;
    }
    if (!bafangActive && !wuweiForceExec && Number(move.Category) === 4 && hasStarSeaMark(self)) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      log(`${self.name} 受「星海之浸」影响，属性技能无效`);
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      continue;
    }
    if (!bafangActive && !wuweiForceExec && Number(move.Category) === 4 && (self.traitState?.['counter:chiyong']?.n ?? 0) > 0 && target.monsterId !== 4676) {
      state.lastTurnSkillFailed[i] = true;
      self.statusFailedRound = state.round;
      log(`${self.name} 受蚩庸之锁影响，属性技能无效`);
      runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
      if (isXinghuangFighter(self) && target.hp > 0) triggerXinghuangFury(self, target, move, state, data, {ctx: effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data), random: () => battleRandom(state), log, turnIndex: moveTurnIndex, movedFirst: actorMovedFirst});
      continue;
    }
    // Effect 2380 (圣光莫妮卡 繁嚣此寂): 下 N 次暴击视为命中并强制执行命中效果
    const forceHitCritFx = [1, 2].includes(Number(move.Category))
      ? (self.effects || []).find(e => !e.delay && e.spec?.op === 'forceHitCrit' && e.spec.left > 0)
      : null;
    let forcedCritBy2380 = false;
    if (!bafangActive && attackMoveBlockedByAura(self, move, log, target)) {
      if (leiyiAwakenedOverrides(self)) {
        log(`${self.name} 处于觉醒状态，技能命中效果强制生效`);
      } else if (forceHitCritFx && (self.mustCritHits > 0 || self.mustCritTurns > 0 || forcedCritAgainst(target))) {
        forceHitCritFx.spec.left -= 1;
        if (forceHitCritFx.spec.left <= 0) self.effects = self.effects.filter(e => e !== forceHitCritFx);
        forcedCritBy2380 = true;
        log(`${self.name} 触发暴击强命，无视攻击无效并强制执行命中效果`);
      } else {
        state.lastTurnSkillFailed[i] = true;
        tryNegatedCritDefenseBreak();
        if (self.hp > 0 && target.hp > 0 && target.effects?.length && [1, 2].includes(Number(move.Category))) {
          const trigCtx = effectContext(state, log, damage, target, self, {
            turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: false,
            movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio, attackBlocked: true,
          });
          procTriggers(target, trigCtx, 'foeAttack');
          procSpecTriggers(target, trigCtx, 'foeAttack');
        }
        if (!retryWeiershi('voided')) {
        runSkillVoidedHooks({effects, self, target, move, slot, i, moveTurnIndex, actorMovedFirst, hasFirstPrio, makeCtx: makeSkillActionCtx});
        if (self.hp > 0 && target.hp > 0 && self.traits?.length && [1, 2].includes(Number(move.Category))) {
          const blockedAfterOps = new Set(['diluAfterAttack']);
          const blockedRules = self.traits.filter(t => blockedAfterOps.has(t.op) || t.then?.some?.(n => blockedAfterOps.has(n.op)));
          if (blockedRules.length) {
            emit('afterAttack', effectContext(state, log, damage, self, target, {
              turnIndex: moveTurnIndex, move, side: i, dealt: 0, crit: false, hit: false,
              movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot, attackBlocked: true,
            }, data), blockedRules);
          }
        }
        if (isXinghuangFighter(self) && target.hp > 0) triggerXinghuangFury(self, target, move, state, data, {ctx: effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot}, data), random: () => battleRandom(state), log, turnIndex: moveTurnIndex, movedFirst: actorMovedFirst});
        continue;
        }
      }
    }
    // Batch 14 使用技能时（技能命中前）：4510 卫岳首回合响盾罩、4355 终末大天使敌攻提前触发诫罚之刻、4840 霞冠·星礼全强攻击断回合吸强
    if (self.hp > 0 && target.hp > 0) {
      const preDefCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
      weiyueOnFoeBeforeSkill(target, move, state, preDefCtx);
      if ([1, 2].includes(Number(move.Category))) {
        archangelTriggerJiefa(target, self, state, preDefCtx);
      }
      const preAtkCtx = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot}, data);
      xingliOnBeforeAttack(self, target, move, state, preAtkCtx);
    }
    const gemAcc = gemAccuracyModifier(gemEffects, (state.boss ?? 0) !== 0);
    // 蚩庸之锁（神觉·米斯蒂克在场时，每层视为命中等级-1）
    const chiyongPenalty = target.monsterId === 4676 ? (self.traitState?.['counter:chiyong']?.n ?? 0) : 0;
    const rawAccStage = Math.max(-6, self.stages.accuracy - chiyongPenalty);
    const effectiveAccStage = gemAcc.ignoreDrop > 0 && rawAccStage < 0
      ? Math.min(0, rawAccStage + gemAcc.ignoreDrop)
      : rawAccStage;
    const accWithChar = (move.Accuracy + ake2569AccuracyBonus(self, target, state, move)) * characteristicAccuracyMul(self);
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
    const sure = bafangActive || wuweiForceExec || beforeMustHit || Boolean(move.MustHit) || mustHitByMove || soulHit.mustHit || sureHitAura(self, move) || leiyiAwakenedOverrides(self) || mixiuliHasMustHit(self, state) || huanyuanHasMustHit(self, state) || yingzhengHasJunlinMustHitCrit(self, state);
    const auraMiss = foeAuraForcesMiss(target, actedSecond ? firstSide : -1, 1 - i)
      || ([1, 2].includes(Number(move.Category)) && kenzhateShouldEvade(target, self, state));
    const dodged = () => dodgeTotal >= 100 || (dodgeTotal > 0 && battleRandom(state) * 100 < dodgeTotal);
    if (!retryPower && ((!bafangActive && !wuweiForceExec && mustMissByMove) || (!sure && (auraMiss || dodged() || battleRandom(state) * 100 >= hitNeeded)))) {
      let rescuedBy2380 = false;
      if (forceHitCritFx && !forcedCritBy2380) {
        const preCrit = self.mustCritHits > 0 || self.mustCritTurns > 0 || forcedCritAgainst(target)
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
        consumePuni1240Charge(self, target, missCtx);
        if (self.hp > 0 && self.traits?.length) {
          const missAfterOps = new Set(['guangtangAfterSkill', 'maluodisiAfterSkill']);
          const missRules = self.traits.filter(t => missAfterOps.has(t.op) || t.then?.some?.(n => missAfterOps.has(n.op)));
          if (missRules.length) emit('afterSkill', missCtx, missRules);
        }
        maluodisiTreeSeaOnFoeSkill(state, 1 - i, move, self, {
          damage, log, clearRound: t => clearRoundEffects(t),
          canStage: (w, d) => effectContext(state, log, damage, target, self, {}).canStage(w, d),
        });
        // Batch 29r2 (status): the defender's soul sees an attack that missed it (foeMiss nodes, e.g. 121).
        if (target.traits?.length && [1, 2].includes(Number(move.Category)))
          emit('foeMiss', effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio}), target.traits);
        onEvadeMissHeal1023(target, self, move, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data));
        if ([1, 2].includes(Number(move.Category)) && target.hp > 0 && self.hp > 0 && target.effects?.length) {
          procTriggers(target, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: false, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data), 'attackMiss');
        }
        continue;
      }
    }
    if (!bafangActive && !wuweiForceExec && blindCancelsAttack(self, move, () => battleRandom(state), log)) {
      state.lastTurnSkillFailed[i] = true;
      continue;
    }
    // 技能命中时（时点一览 §5.1）：攻击技能命中即解除睡眠，早于技效时与变威力判定；闪避未触发类（如 1235）在技效时断回合前结算
    if ([1, 2].includes(Number(move.Category))) {
      maybeWakeFromSleep(target, move, log);
      if (target.hp > 0 && self.hp > 0) {
        const onHitDefCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: true, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
        tryHandle1975OnAttackHit(target, self, onHitDefCtx);
        archangelTriggerKuanshu(target, state, onHitDefCtx);
      }
      if (target.hp > 0 && self.hp > 0 && target.effects?.length) {
        procTriggers(target, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt: 0, crit: false, hit: true, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data), 'evadeFailed');
      }
      // 2231 (帝录天锋 锋毫浸血雨): 下 N 回合攻击命中时（早于技能效果时）消耗自身 1/frac 当前体力并造成等量百分比伤害
      if (target.hp > 0 && self.hp > 1 && self.effects?.length) {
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
        if (target.hp <= 0) continue;
      }
    }
    const strike=effectContext(state, log, damage, self, target, {turnIndex:moveTurnIndex, move, side:i, power:move.Power, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio, slot, ignoreAttackImmune: beforeIgnoreAtkImm}, data);
    if (retryPower) strike.power = retryPower;
    // 5000 圣光吟诵 1236：对手使用攻击技能造成伤害前（早于对手断回合）附加对手最大体力 1/3 百分比伤害
    if ([1, 2].includes(Number(move.Category)) && target.hp > 0 && self.hp > 0) {
      runRegisteredSpecOpsForPhase(
        target,
        SPEC_OP_PHASES.FOE_ATTACK_PRE,
        () => effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data),
      );
      if (self.hp <= 0) continue;
    }
    if (effectsHaveHook(effects, 'beforeAttack')) applySkillHook('beforeAttack', effects, strike);
    if (isCangyueying1718(self) && self.hp > 0 && target.hp > 0) {
      cangyueyingPreSkill(state, self, target, move, {
        log,
        random: () => battleRandom(state),
        damage,
        heal,
        clearRound: clearRoundEffects,
        blocksStatus: (victim, sid) => strike.blocksStatus?.(victim, sid) ?? false,
        approx: false,
      });
    }
    if ([1, 2].includes(Number(move.Category))) applyIceCurseStrikeMods(self, strike);
    // 4808 不昼狂欢曲 978 + 2328：后手触发变威力时，978 吸取并反转强化在重算伤害前生效
    if (moveTurnIndex === 1 && move.SideEffect?.includes(978) && move.SideEffect?.includes(2328)) {
      applyStealAndReverseFoeUp(strike);
    }
    // 4599 往生虚冥叹 (2108): 下次攻击变威力 +40*命起 且无视对手坚硬特性减伤
    if ([1, 2].includes(Number(move.Category))) {
      const sj2108 = consumeSuojie2108Buff(self);
      if (sj2108 && sj2108.powerAdd > 0) {
        strike.power += sj2108.powerAdd;
        strike._ignoreJianying = true;
      }
      // 4354 黯穹之尘：命中时消耗并使当回合攻击伤害额外提升 80%（×1.8）
      if (sateConsumeDustOnHit(self, move, log)) {
        applyOutgoingAmp(strike, 80, {extra: true});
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
    const trackedAmpMul = (1 + strike.ampAddPct / 100) * strike.ampExtraMuls.reduce((a, b) => a * b, 1);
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
        if (!strike.diluPower) strike.power = beforePow;
        strike.outgoingMul = beforeOut;
        strike.ampAddPct = beforeAdd;
      } else if (strike.outgoingMul !== beforeOut && beforeOut > 0) {
        const deltaTracked = (strike._trackedOutMul ?? 1) / beforeTracked;
        const legacyMul = (strike.outgoingMul / beforeOut) / (deltaTracked > 0 ? deltaTracked : 1);
        if (Math.abs(legacyMul - 1) > 1e-9) traitOutgoingMul = legacyMul;
      }
    }
    if(target.traits?.length) {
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
    const nonSkillIgnoreShield = traitIgnShield || longyanIgnoresShield(self);
    let nonSkillIgnoreAttackImmune = beforeIgnoreAtkImm || traitIgnAtkImm || hasShiyanNoImmune(target);
    const nonSkillIgnoreDamageCap = traitIgnDmgCap || traitHasPassive(self, target, state, 'ignoreDamageCap');
    const ignoreShield = skillEffectIgnoresShield(effects) || strike.ignoreShield || longyanIgnoresShield(self);
    let ignoreAttackImmune = skillEffectIgnoresAttack(effects) || strike.ignoreAttackImmune || hasShiyanNoImmune(target);
    const ignoreDamageCap = skillEffectIgnoresDamageCap(effects) || strike.ignoreDamageCap || traitHasPassive(self, target, state, 'ignoreDamageCap');
    const hpBeforeHit = target.hp;
    const effCat = strike.overrideCategory ?? move.Category;
    const effMove = effCat === move.Category ? move : {...move, Category: effCat};
    if (effCat !== move.Category && [1, 2].includes(effCat)) {
      maybeWakeFromSleep(target, effMove, log);
    }
    let striking = [1,2].includes(effCat) && power>0;
    // 时点一览 §5.1 第 19 步：克制(34)/星光·克制(929)后手重写红伤为当回合受击红伤 × mult
    const counterEff = effects.find(e => (e.id === 34 && self.monsterId !== 3741) || e.id === 929);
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
        if (xuanwuBlocksTypeStrip(state, target, self)) {
          log(`${target.name} 受镇世神岳·玄武庇护，系别无法被对手剥离`);
        } else {
          if (target.baseType == null) target.baseType = target.type;
          target.type = 15;
          target._tempDragonType = true;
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
      // 圣光莫妮卡 宁界之律：最优系别计算克制系数（攻方取最高、守方5层取最低，冲突按当前系别）
      factor = applyNingjieOptimalEffectiveness(factor, effectiveMoveType, self, target, i, state, data, strike, strikeEffectiveness);
      // 4921 天堂极龙兽 2117：未溢出时下回合以圣灵/光/圣灵光最优系别计算攻防克制
      factor = tiantangOptimalOffenseMult(self, target, data, factor, state);
      factor = tiantangOptimalDefenseMult(self, target, effectiveMoveType, data, factor, state);
      // 3577 光之惩戒·英卡洛斯：攻击技能伤害计算时克制系数至少为 2（含 0 倍与微弱，保留 >2 如 4 倍）
      const gtMinMult = guangtangMinTypeMultiplier(self, state);
      if (gtMinMult != null && factor < gtMinMult) factor = gtMinMult;
      if ((state.boss ?? 0) === 0 && traitHasPassive(target, self, state, 'inkalosTypeCapPassive') && factor > 2) factor = 2;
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
      const atk = archangelHasZeroAtk(self, state) ? 0 : (attackStat(self,effAtkKey,target,strike.ignoreSelfDown ? 'ignore' : Boolean(strike.invertSelfDown)) + (strike.extraAtkStat ?? 0) + huanyuanStatBonus(self, state));
      strike.attackStat = atk;
      const defNow=()=>(defenseStat(target,effCat===1?'def':'spDef',strike.ignoreFoeUp,self,Boolean(strike.invertFoeUp),strike.foeDefStageShift ?? 0) + huanyuanStatBonus(target, state))*(1-(strike.defIgnorePct??0)/100);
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
      // 黄月英 (4971) 天机 / 洞天机：对手非同系攻击伤害无效（消耗1点天机）；洞天机令对手当前PP最少攻击技无视条件触发
      const yueyingActive = isHuangyueyingActive(target, state) && (!isOffFieldTargetBlocked(state) || target.monsterId === 4971);
      const lowestPpAtk = yueyingActive && isLowestPpAttackMove(self, slot) && getDongtianji(target) > 0;
      if (yueyingActive && incoming > 0 && (move.Type !== self.type || lowestPpAtk) && spendTeamTianji(state, 1 - i, 1)) {
        incoming = 0;
        strike._tianjiNullified = true;
        self.effects.push({id: 2172, kind: 'round', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'tianjiNoAtkDmg'}});
        log(`${target.name} 消耗 1 点天机，使 ${self.name} 当回合攻击技能无法造成攻击伤害`);
      }
      if (hasSubjugated(self)) log(`${self.name} 处于臣服状态，无法造成攻击伤害`);
      if (blockedByKillLock) log(`${self.name} 受宁界之律制约，无法造成伤害`);
      if (ignoreAttackImmune && incoming > 0 && (target.attackImmuneHits > 0 || target.attackImmuneTurns > 0)) {
        ignoredAttackImmune = true;
      }
      critHit = forcedCritBy2380 || strike.sureCrit === true || strike.mustCrit === true || forcedCritAgainst(target) || takeMustCrit(self) || queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: self, target, side: i, state });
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
      foeCritImmune = critHit && incoming > 0 ? traitCritImmunity(target, self, state, () => battleRandom(state), turnInfoFor(state, target)) : null;
      critSuppressed = Boolean(strike.damageSuppress);
      if (!foeCritImmune && critHit && incoming > 0 && (state.boss ?? 0) === 0 && hasGammaCritGuard(target)) {
        foeCritImmune = {op: 'gammaCritGuard'};
        if (!critSuppressed) consumeGammaCritGuard(target, log, () => battleRandom(state));
      }
      if (!foeCritImmune && critHit && incoming > 0 && (state.boss ?? 0) === 0 && hasQiaoCritGuard(target)) {
        foeCritImmune = {op: 'qiaoCritGuard'};
        if (!critSuppressed) consumeQiaoCritGuard(target, log, f => clearRoundEffects(f));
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
    if (self.hp > 0 && target.hp > 0 && self.traits?.length) {
      emit('onSkillHit', effectContext(state, log, damage, self, target, {
        turnIndex: moveTurnIndex, move, side: i, hit: true, crit: critHit,
        initialDamage: incoming, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
        slot, ppBefore, strike,
      }, data), self.traits);
    }
    // ！技能效果时点！（时点一览 §5.1）：位于技能命中时（初伤公式）之后、增减伤/锁伤/挡伤/护盾/终伤之前。
    // 即时断回合等技能命中效果在此结算，回合类效果在生效前被断则当次不再生效；被封效果时同时屏蔽 skillEffect 与 afterAttack。
    const disableHitFx = !wuweiForceExec && (self.effects || []).find(e =>
      !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'disableHitEffects'
      && (!e.spec.attacksOnly || [1, 2].includes(Number(move.Category)))
    );
    const hitEffectsDisabledByZhaoyun = !wuweiForceExec && [1, 2].includes(Number(move.Category)) && zhaoyunDisableFoeAtkHitEffects(target, state);
    const hitEffectsDisabledByGelaorui = !wuweiForceExec && Number(move.Category) === 4 && gelaoruiBlocksFoeStatusHitEffects(self, target);
    const hitEffectsDisabledByAura = Boolean(disableHitFx) || hitEffectsDisabledByZhaoyun || hitEffectsDisabledByGelaorui || isSishaGuilingActive(state);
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
      const preSkillFxType = target.type;
      const preSkillFxBase = target.baseType;
      const skillFxCtx = effectContext(state, log, damage, self, target, {
        turnIndex: moveTurnIndex, move, side: i, dealt: 0, strikeDamage: 0, crit: critHit,
        hit: [1, 2].includes(effCat), movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio,
        targetHpBefore: hpBeforeHit, slot, ppBefore, variablePower, ignoredAttackImmune, strike,
        koEffectsBlocked: isDuelDefeatActive(self),
        instantKill: tgt => executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts, noteKoFn: tryImmediateRebirth}),
      }, data);
      applySkillHook('skillEffect', effects, skillFxCtx);
      if (strike.fallbackFloor > 0 && !striking) {
        striking = true;
        incoming = strike.fallbackFloor;
        strike.damageFloor = strike.fallbackFloor;
      }
      if (target.type !== preSkillFxType && xuanwuBlocksTypeStrip(state, target, self)) {
        target.type = preSkillFxType;
        target.baseType = preSkillFxBase;
        delete target._tempDragonType;
        log(`${target.name} 受镇世神岳·玄武庇护，系别无法被对手剥离`);
      }
    }
    let attackResult = null;
    if(striking) {
      const shieldBeforePipe = target.shield ?? 0;
      const targetSide = 1 - i;
      const teamLai = !isOffFieldTargetBlocked(state) && Array.isArray(state.teams?.[targetSide]) ? state.teams[targetSide].find(m => m.monsterId === 3516) : null;
      let fengxieLayers = (teamLai && target.monsterId !== 3516) ? (teamLai.traitState?.['counter:fengxie']?.n ?? 0) : 0;
      if (fengxieLayers > 0 && checkOffFieldTargetOnField(state, targetSide, targetSide, log)) fengxieLayers = 0;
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
      });
      if (incoming > 0 && (pipe.blocked || pipe.preShieldAmount === 0)) {
        onAttackDamageZeroedByDefense(state, i, log);
      }
      if (pipe.blockedAmount > 0 && target.monsterId === 13311 && target.hp > 0) {
        shenhunApplyRecoil(state, target, pipe.blockedAmount, damage, log);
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
          const rd = damage(self, pipe.blockedAmount, {channel: 'trueDamage', source: target, reflected: true});
          log(`${target.name} 反弹免疫的攻击伤害，对 ${self.name} 造成 ${rd} 点真实伤害`);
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
          gaia4947ObserveLowProbChar(state, i, instChance, log);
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
        let piped = soulSurvive(target, self, enduresLethal(target, effectivePipeAmt, {attackerEndure: strike.enduresFoe === true, treatAsLethal: spTreatAsLethal, log}), turn, move, i, totalHitAmount);
        const redHpFloor = target.hp > 0 && piped > 0
          ? queryRuleMax(RULE_CHANNELS.HP_FLOOR, { fighter: target, source: self, channel: 'red', amount: piped, hpBefore: target.hp, state, move })
          : 0;
        if (redHpFloor > 0 && target.hp - piped < redHpFloor) {
          const keep = Math.min(redHpFloor, target.hp);
          piped = Math.max(0, target.hp - keep);
          log(`${target.name} 触发锁血效果，体力最低保留 ${keep} 点`);
          emitBattleEvent(state, BATTLE_EVENTS.HP_FLOOR_TRIGGERED, { fighter: target, source: self, channel: 'red', floor: keep });
        }
        strikeDamage += effectivePipeAmt;
        dealt = loseHp(target, piped);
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
        if (effectivePipeAmt > 0) {
          tryHandle1793HighSkillDmgHeal(target, effectivePipeAmt, (who, amt, opts) => heal(who, amt, opts), log);
        }
        if (dealt > 0) {
          procStarSeaOnAttackDamage(self, target, dealt, state, data, damage, log);
          mhwtOnAttackDamaged(target, self, dealt, state, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data));
        }
        if (dealt > 0) {
          state._roundAtkDmg = (state._roundAtkDmg ?? 0) + dealt;
          self._thisRoundAttackDmgDealt = (self._thisRoundAttackDmgDealt ?? 0) + dealt;
        }
        if (shunshaOrigHp > 0 && target.hp <= 0) {
          emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker: self, target, origHp: shunshaOrigHp, tgtSide: targetSide, blocked: false });
          if ((state.boss ?? 0) === 0) {
            liumengOnInstantKillDefeat(state, targetSide, self, log);
          }
        }
        if (dealt > 0) {
          if (target.lastAttackTakenRound !== state.round) target.previousAttackStat = target.lastAttackTakenRound === state.round - 1 ? target.lastAttackStat : null;
          target.lastAttackTaken = dealt;
          target.lastAttackStat = strike.attackStat ?? self.stats[Number(effMove.Category) === 2 ? 'spAtk' : 'atk'];
          target.lastAttackTakenRound = state.round;
        }
        if (dealt > 0 && target.hp > 0) tryQiaoXuanyuanExecute(self, target, dealt);
        // 特性·回神：体力降至 <= 1/8 最大体力时概率回满
        if (dealt > 0 && target.hp > 0 && target.hp * 8 <= target.maxHp && target.characteristic === 'huishen') {
          const hsChance = effectiveCharacteristicChance(target, state, targetSide);
          gaia4947ObserveLowProbChar(state, targetSide, hsChance, log);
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
          gaia4947ObserveLowProbChar(state, i, toxChance, log);
          const toxHit = toxChance >= 100 ? true : (!meanRoll && toxChance > 0 && battleRandom(state) * 100 < toxChance);
          if (toxHit) {
            log(`${self.name} 触发「${toxCh.name}」特性`);
            if (zhaoyunBlocksStatus(target, state)) {
              log(`${target.name} 龙胆魂免抵挡了主动毒特性`);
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
      log(`${target.name} 受到 ${dealt} 点伤害（克制 ×${factor}${critHit?' · 致命一击':''}${hitCount>1?` · ${hitCount} 段`:''}）`,{damage:dealt,factor,roll,crit:critHit,hits:hitCount});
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
    if(dealt>0 && self.hp>0 && self.traits?.length)
      emit('afterAttackDamage',effectContext(state,log,damage,self,target,{turnIndex:moveTurnIndex,move,side:i,dealt,crit:critHit,hit:true,movedFirst:actorMovedFirst,hasFirstPriority:hasFirstPrio,targetHpBefore:hpBeforeHit,damageResult:attackResult}),self.traits);
    if (attackResolved && [1, 2].includes(move.Category) && hasOnHitAura(target))
      procOnHit(target, effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio}));
    if (attackResolved) {
      maybeConvertFlammable(target, move, data, log, {random:()=>battleRandom(state)});
    }
    // 攻击方机制（华尔兹，#34）：同一时点上被攻击方先判定、攻击方后判定。
    // 先结算受击方：受击触发（batch 7）、对手技能后触发、魂印 afterHit / afterDamage；再结算攻击方的技能附加效果与魂印。
    self._statUpClearedCount = 0;
    const selfPpBeforeDef = snapshotMovePps(self);
    if (attackResolved && [1, 2].includes(move.Category) && target.hp > 0 && target.effects?.length) {
      const hitDefCtx = effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, dealt, crit:critHit, hit:true, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio}, data);
      procTriggers(target, hitDefCtx, 'hit');
      runRegisteredSpecOpsForPhase(target, SPEC_OP_PHASES.HIT, hitDefCtx);
      tryHandle817OnAttacked(target, self, move, hitDefCtx);
    }
    if (self.hp > 0 && target.hp > 0 && target.effects?.length && [1, 2, 4].includes(Number(move.Category))) {
      const on = Number(move.Category) === 4 ? 'foeStatus' : 'foeAttack';
      const trigCtx = effectContext(state, log, damage, target, self, {turnIndex:foeTurnIndex, move, side:1-i, dealt, crit:critHit, hit:attackResolved, movedFirst:foeMovedFirst, hasFirstPriority:!hasFirstPrio});
      procTriggers(target, trigCtx, on);
      procSpecTriggers(target, trigCtx, on);
      runRegisteredSpecOpsForPhase(target, on === 'foeStatus' ? SPEC_OP_PHASES.FOE_STATUS : SPEC_OP_PHASES.FOE_ATTACK, trigCtx);
    }
    if (Number(move?.Category) === 4 && move.item == null) {
      const peer = fs[1 - i];
      procStatOnOpponentStatus(peer, move, effectContext(state, log, damage, peer, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}));
    }
    if (attackResolved && target.traits?.length) {
      const received = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: true, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio});
      if (dealt > 0) emit('onDamaged', received, target.traits);
      if (target.hp > 0) {
        emit('afterHit', received, target.traits);
        if (dealt > 0) emit('afterDamage', received, target.traits);
      } else if (dealt > 0 && target.monsterId === 3847) {
        emit('afterHit', received, target.traits);
      }
    }
    if (self && self._statUpClearedCount > 0) flushSpecStatUpCleared(self, target, effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio}));
    checkFoePpDropAndMark(self, selfPpBeforeDef, state.round);
    const koBlockedByDefeat = isDuelDefeatActive(self);
    const actx=effectContext(state, log, damage, self, target, {
      turnIndex:moveTurnIndex, move, side:i, dealt, strikeDamage, crit:critHit, hit:attackResolved, movedFirst:actorMovedFirst, hasFirstPriority:hasFirstPrio,
      targetHpBefore:(koBlockedByDefeat && target.hp <= 0) ? 0 : hpBeforeHit,
      slot, ppBefore, variablePower, ignoredAttackImmune,
      koEffectsBlocked: koBlockedByDefeat,
      instantKill: tgt => executeInstantKill(state, self, tgt, log, {syncTeamCountsFn: syncTeamCounts, noteKoFn: tryImmediateRebirth}),
      _convertedAttackResolved: Boolean(strike._convertedAttackResolved),
      damageCapped: strike.damageCapped,
      actionPriority: priority[i],
      damageResult: attackResult,
    }, data);
    // 技能命中时（晚于初伤、早于技效）：4421 赵云吸3/6项能力+3分支状态结算（含属性技能）；4554 圣谕邪魇按形态附加圣诰/邪诲
    if (self.hp > 0 && target.hp > 0) {
      zhaoyunOnHitSkill(self, target, state, actx);
      if (attackResolved && [1, 2].includes(Number(move.Category))) {
        xieyanOnSelfAttackHit(self, target, state, log);
      }
    }
    // 5000 神灵救世光 1240：下 1 次自身技能附加自身最大体力 1/3 百分比伤害（攻/属均触发；在本次 afterAttack 前消耗旧次数，避免 31143 当回合自消耗）
    if (self.hp > 0 && target.hp > 0) consumePuni1240Charge(self, target, actx);
    if (!hitEffectsDisabled) {
      const preAfterType = target.type;
      const preAfterBase = target.baseType;
      applySkillHook('afterAttack', effects, actx);
      if (target.type !== preAfterType && xuanwuBlocksTypeStrip(state, target, self)) {
        target.type = preAfterType;
        target.baseType = preAfterBase;
        delete target._tempDragonType;
        log(`${target.name} 受镇世神岳·玄武庇护，系别无法被对手剥离`);
      }
    }
    if (self.effects?.length) {
      procSkillAuras(self, actx, {phase: 'afterAttack'});
      procDealtAuras(self, actx);
      procAfterAttackSpecOps(self, target, actx, attackResolved);
      if (self.effects.some(e => e.spec?.op === 'hitStatusOrFlatGuard')) procTimedSpecEffects(self, actx, 'hit');
      runRegisteredSpecOpsForPhase(self, SPEC_OP_PHASES.AFTER_ATTACK, actx);
    }
    // 4004 王·圣鸣净界 2552：未击败下次属性技消耗 1 层荣光之裁附加自身速度 30% 电·圣灵系伤害
    if (self.hp > 0 && target.hp > 0 && Number(move.Category) === 4) {
      tryTriggerGelaorui2552OnStatusMove(self, target, move, actx);
    }
    // 3739 苍茫树海：对方在场精灵使用技能后，己方玛洛迪斯受等同威力值真伤并按每 210 临时体力上限触发苍茫之森
    maluodisiTreeSeaOnFoeSkill(state, 1 - i, move, self, {
      damage, log, clearRound: t => clearRoundEffects(t),
      canStage: (w, d) => effectContext(state, log, damage, target, self, {}).canStage(w, d),
    });
    // 4554 圣谕邪魇 圣诰/邪诲全局受击后结算（不限攻击方）：先触发全层效果，再按红伤 > 面板威力掉 1 层
    if (attackResolved && [1, 2].includes(Number(move.Category)) && target.hp > 0) {
      procXieyanMarksAfterDamage(self, target, effMove, dealt, actx);
    }
    if(self.hp>0 && self.traits?.length) {
      emit('afterSkill', actx, self.traits);
      mhwtOnAfterSkill(self, target, move, state, actx);
      if(attackResolved) emit('afterAttack', actx, self.traits);
    }
    if (target.hp > 0) {
      const foeDoneCtx = effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: attackResolved, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}, data);
      onFoeSkillCompleteB4B(foeDoneCtx, actorMovedFirst);
      onFoeSkillCompleteWeiershi(foeDoneCtx);
      if (Number(move.Category) === 4) tryHandle1311OnFoeStatusMove(target, self, foeDoneCtx);
      if ([1, 2].includes(Number(move.Category))) tryHandle1372OnFoeAttack(target, self, foeDoneCtx);
    }
    // 行动结束时（时点一览 §5.1）：二代控场宝石 (756: 冰封/焚烬/感染/失明/失神) 在出手流程结束时结算，
    // 独立于己方回合类效果（被断回合不影响附加真正异常）；未命中/攻击失效/任一方倒下时不结算。
    if (self.hp > 0 && target.hp > 0 && gemEffects.length && effectsHaveHook(gemEffects, 'actionEnd')) {
      applySkillHook('actionEnd', gemEffects, actx);
    }
    if (self.hp > 0) {
      dispatchCarriedSkillHook('actionEnd', self, actx, data, getMoveById, parseEffects, SKILL_EFFECTS);
      if (self.traits?.length) emit('actionEnd', actx, self.traits);
    }
    if (target && target._statUpClearedCount > 0) flushSpecStatUpCleared(target, self, effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}));
    self._statUpClearedCount = 0;
    if (attackResolved && dealt > 0 && target.hp > 0 && self.hp > 0 && target.traits?.length && target.monsterId !== 3524) {
      const selfPpBeforeAfa = snapshotMovePps(self);
      emit('afterFoeAction', effectContext(state, log, damage, target, self, {turnIndex: foeTurnIndex, move, side: 1 - i, dealt, strikeDamage, hit: true, crit: critHit, movedFirst: foeMovedFirst, hasFirstPriority: !hasFirstPrio}), target.traits);
      checkFoePpDropAndMark(self, selfPpBeforeAfa, state.round);
    }
    // 黄月英 (4971) 天机 / 洞天机：对手非本系攻击技触发（消耗1点天机令其害怕）；洞天机使用后减少1点
    if (isHuangyueyingActive(target, state) && (!isOffFieldTargetBlocked(state) || target.monsterId === 4971) && [1, 2].includes(Number(move.Category))) {
      const lowestPpAtk = isLowestPpAttackMove(self, slot) && getDongtianji(target) > 0;
      if (self.hp > 0 && target.hp > 0 && (!isStabMoveType(move.Type, self.type, data.types) || lowestPpAtk) && spendTeamTianji(state, 1 - i, 1)) {
        const bctx = effectContext(state, log, damage, target, self, {turnIndex: turn, move, side: 1 - i});
        if (!bctx.blocksStatus(self, 7)) {
          applyStatus(self, 7, null, log, target, false, () => battleRandom(state));
        }
        log(`${target.name} 消耗 1 点天机，触发「害怕」判定`);
      }
      if (lowestPpAtk && (target.traitState?.['yueying:dongtianji']?.n ?? 0) > 0) {
        target.traitState['yueying:dongtianji'].n -= 1;
      }
    }
    // 黄月英 (4971) 变天机（effectDes:603）：自身当前PP值最多的攻击技能可以响应天机的效果且忽略效果条件
    if (isHuangyueyingActive(self, state) && [1, 2].includes(Number(move.Category)) && getBiantianjiTurns(self) > 0 && isHighestPpAttackMove(self, slot) && target.hp > 0) {
      if (spendTeamTianji(state, i, 1)) {
        target.effects.push({id: 2172, kind: 'round', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'tianjiNoAtkDmg'}});
        log(`${self.name}「变天机」响应天机消耗 1 点，令 ${target.name} 当回合无法造成攻击伤害`);
      }
      if (spendTeamTianji(state, i, 1)) {
        const bctx = effectContext(state, log, damage, self, target, {turnIndex: turn, move, side: i});
        if (!bctx.blocksStatus(target, 7)) {
          applyStatus(target, 7, null, log, self, false, () => battleRandom(state));
        }
        log(`${self.name}「变天机」响应天机消耗 1 点，触发「害怕」判定`);
      }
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
          const g = heal(self, val);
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
    // 蓓丽安特 星执者：己方在场存活精灵使用技能后消耗 15% 能量（至少 150）造成等量真实伤害
    const sk = state.sideState?.[i]?.starKeeper;
    if (sk?.active && sk.energy > 0 && self.hp > 0 && target.hp > 0) {
      const spend = Math.min(sk.energy, Math.max(150, Math.floor(sk.energy * 0.15)));
      sk.energy -= spend;
      const td = damage(target, spend, {channel: 'trueDamage', source: self});
      log(`星执者消耗 ${spend} 点能量，对 ${target.name} 造成 ${td} 点真实伤害（剩余能量 ${sk.energy}）`);
      if (sk.energy <= 0) {
        sk.active = false;
        delete sk.recordedStatusId;
        delete self._starConvertStatus;
        log('星执者能量耗尽消失');
      }
    }
    } finally {
      if (self.monsterId === 3896 && self.hp > 0 && target.hp > 0 && [1, 2].includes(Number(move.Category))) {
        emit('afterAttackAttempt', effectContext(state, log, damage, self, target, {move, side: i}, data), self.traits);
      }
      if (self.hp > 0 && target.hp > 0 && [1, 2].includes(Number(move.Category))) {
        lusiwangAfterAttackAttempt(self, target, move, state, log);
      }
      if (self.hp > 0 && target.hp > 0 && isMhwt2038(self)) {
        mhwtTryPoAnChuanQiong(self, target, state, effectContext(state, log, damage, self, target, {side: i, move}, data), getMoveById);
      }
      if (target.monsterId === 3524 && target.hp > 0 && target.traits?.length) {
        emit('afterFoeAction', effectContext(state, log, damage, target, self, {move, side: 1 - i}, data), target.traits);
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
      if (slot) delete slot._ppRefunded;
      if (self.traits?.length) {
        const use = effectContext(state, log, damage, self, target, {turnIndex: moveTurnIndex, move, side: i, movedFirst: actorMovedFirst, hasFirstPriority: hasFirstPrio, slot});
        use.ppPaid = ppPaidNow;
        emit('skillCast', use, self.traits);
      }
      delete state._deferGaiaReflect;
      checkFoePpDropAndMark(target, targetPpBefore, state.round);
      activeSkillHealTracker.delete(state);
      delete self._blockAttackDebuffs;
      delete self._actionSkillGateIds;
      delete slot._wasHighestPpAtk;
      delete slot._wasLowestPpAtk;
      delete slot._pp2569Handled;
      drainBattleEvents(state, {state, log, damage, heal, data});
      clearRegisteredSkillState(self);
      clearRegisteredSkillState(target);
      if (self.hp > 0) {
        applyXinghuangBlessingHeal(self, state, effectContext(state, log, damage, self, target, {side: i}, data), log);
      }
    }
    } finally {
      // 额外行动时点（时点一览 §5.1 / §5.2）：晚于行动结束后，早于机盖弹伤与死亡结算；被控跳过出手流程也会触发自动额外行动。
      if (self.hp > 0 && target.hp > 0 && self.traits?.length) {
        emit('extraAction', effectContext(state, log, damage, self, target, {
          turnIndex: turn,
          side: i,
          choseSkill: Boolean(state._roundChoseSkill?.[i]),
          acted: Boolean(state._roundActed?.[i]),
          switched: Boolean(move?.switch != null),
          hasFirstPriority: hasFirstPrio,
        }, data), self.traits);
      }
      flushPendingGaiaReflect();
      resolveDeathCheckpoint(i);
      benchSnap = syncBenchGuard(state, benchSnap, log);
      if ((turn === 0 || i === firstSide) && (fs[0].hp <= 0 || fs[1].hp <= 0)) state._firstActorKilled = true;
    }
  }
  } finally { state.inBattlePhase = false; }
  // 4644 克雷弗德 德莱赫默追击（行动阶段结束后：选择了技能且无法行动的回合执行额外行动）
  for (const s of order) {
    if (fs[s].hp > 0 && fs[1 - s].hp > 0) {
      keleifudeActionPhaseEnd(
        fs[s], fs[1 - s], state,
        Boolean(state._roundChoseSkill?.[s]),
        Boolean(state._roundActed?.[s]),
        effectContext(state, log, damage, fs[s], fs[1 - s], {side: s}, data),
        log,
      );
    }
  }
  activeActor=-1;
  flushQiaoPending();
  const firstActorKilled = state._firstActorKilled === true;
  delete state._firstActorKilled;
  const endOrder=firstOrder.map(s=>fs[s]);
  // 战阶结束时（先手方先判）：若先手方已造成击杀则跳过常规战阶结束；艾夏拉常之惩在自身阵亡战阶末结算
  if (!firstActorKilled) {
    for (const f of endOrder) {
      const fSide = fs.indexOf(f);
      if (fSide < 0) continue;
      const foeBpe = fs[1 - fSide];
      const foePpBeforeBpe = snapshotMovePps(foeBpe);
      if (foeBpe) foeBpe._statUpClearedCount = 0;
      if (f.hp > 0 && f.traits?.length) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, foeBpe, {}), f.traits);
      } else if (f.hp <= 0 && f.monsterId === 3673 && f.traits?.length) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, foeBpe, {}), f.traits);
      }
      // 天启星魂星盘转动当回合战阶结束：对手随机 1 项技能 PP 归零
      const dg = f.traitState?.['star:dialGuard'];
      if (f.hp > 0 && dg?.a === 1 && dg.l > 0) {
        const foe = foeBpe;
        const avail = (foe?.moves || []).filter(m => m.pp > 0);
        if (avail.length) {
          const pick = avail[Math.floor(battleRandom(state) * avail.length)];
          clearMoveSlotsPp(foe, [pick], effectContext(state, log, damage, f, foe, {}));
          log(`${f.name} 星盘转动触发，尝试令 ${foe.name}「${pick.name || pick.id}」PP 归零`);
        }
      }
      checkFoePpDropAndMark(foeBpe, foePpBeforeBpe, state.round);
      if (foeBpe && foeBpe._statUpClearedCount > 0) flushSpecStatUpCleared(foeBpe, f, effectContext(state, log, damage, foeBpe, f, {}));
    }
    // 3986 启灵元神 神印：主动切换登场的首战阶结束时按层数造成对方启灵最大体力 1/8, 1/6, 1/4 真实伤害
    qilingTriggerSacredMarkBattleEnd(state, log, (tgt, amt) => damage(tgt, amt, {channel: 'trueDamage'}));
  } else {
    // 艾夏拉若在先手阶段阵亡，仍确保其常之惩可在战斗结束前触发
    for (const f of endOrder) {
      const fSide = fs.indexOf(f);
      if (fSide < 0) continue;
      if (f.hp <= 0 && f.monsterId === 3673 && f.traits?.length) {
        emit('battlePhaseEnd', effectContext(state, log, damage, f, fs[1 - fSide], {}), f.traits);
      }
    }
  }
  // 死亡结算时点②（时点一览 §5.2 L423-429）：战阶结束时与额外行动之后统一结算机盖弹伤、反同归于尽与死亡效果
  flushPendingGaiaReflect();
  resolveDeathCheckpoint(firstActorKilled ? firstSide : 1 - firstSide);
  // 回合结束后① → 回合数扣减点 → 回合结束后②（时点一览 §6-§8）：
  // 先手击杀只跳过后手方出手与战阶结束时，存活方及场地/全队回合计数仍必须正常推进与扣减；已阵亡单位跳过避免无效触发。
  if (stageHolders.some((has, idx) => has && fs[idx].hp > 0)) { stageCheckpoint(lastActor); lastActor = -1; }
  // 回合结束时的同时点：先手方先结算（#34，用户确认）。
  for (const f of endOrder) {
    if (f.hp <= 0) continue;
    const fSide = fs.indexOf(f);
    if (fSide < 0) continue;
    const foeTe = fs[1 - fSide];
    const foePpBeforeTe = snapshotMovePps(foeTe);
    if (foeTe) foeTe._statUpClearedCount = 0;
    if (f.effects?.length) {
      const teCtx = effectContext(state, log, damage, f, foeTe, {side: fSide}, data);
      procTurnEndEffects(f, teCtx);
      procTimedSpecEffects(f, teCtx, 'turnEnd');
      proc1622TurnEnd(f, teCtx);
      runRegisteredSpecOpsForPhase(f, SPEC_OP_PHASES.TURN_END, teCtx);
    }
    if (f.hp > 0 && f.traits?.length) emit('turnEnd', effectContext(state, log, damage, f, foeTe, {side: fSide}, data), f.traits);
    huanyuanRunTransferredTurnEnd(state, fSide, log);
    if (f.hp > 0) {
      const teamMembers = Array.isArray(state.teams?.[fSide]) ? state.teams[fSide] : [f];
      for (const member of teamMembers) {
        if (!member) continue;
        dispatchCarriedSkillHook('turnEnd', member, effectContext(state, log, damage, f, foeTe, {side: fSide}, data), data, getMoveById, parseEffects, SKILL_EFFECTS);
      }
    }
    checkFoePpDropAndMark(foeTe, foePpBeforeTe, state.round);
    if (foeTe && foeTe._statUpClearedCount > 0) flushSpecStatUpCleared(foeTe, f, effectContext(state, log, damage, foeTe, f, {}));
  }
  endTraitTurn(endOrder.filter(f => f.hp > 0), state.round);
  emitBattleEvent(state, BATTLE_EVENTS.TURN_END, {fighters: endOrder});
  drainBattleEvents(state, {state, log, damage, heal, data});
  for (const f of endOrder) clearRegisteredTurnState(f);
  benchSnap = syncBenchGuard(state, benchSnap, log);
  // 辰律（雷伊 568）：己方获得辰律的当回合结束后消除对手回合类效果、能力提升并令其麻痹
  resolveChenlvTurnEnd(state, (f, foe) => effectContext(state, log, damage, f, foe, {}));
  // 不武（不灭战魂·盖亚 569）：己方获得不武的当回合结束后消除己方在场精灵的回合类效果、能力提升并令其害怕
  resolveBuwuTurnEnd(state, (f, foe) => effectContext(state, log, damage, f, foe, {}));
  // 蓓丽安特 星执者回合末回血 + 辛之印记/宁界惩罚回合递减 + 蚩庸之锁场下递减 + 亮节回 PP
  for (const s of firstOrder) {
    const ss = state.sideState?.[s];
    if (ss?.starKeeper?.active && ss.starKeeper.energy > 0 && fs[s].hp > 0) {
      const spend = Math.min(ss.starKeeper.energy, Math.max(150, Math.floor(ss.starKeeper.energy * 0.15)));
      ss.starKeeper.energy -= spend;
      const healed = heal(fs[s], spend);
      log(`星执者消耗 ${spend} 点能量，为 ${fs[s].name} 恢复 ${healed} 点体力（剩余能量 ${ss.starKeeper.energy}）`);
      if (ss.starKeeper.energy <= 0) {
        ss.starKeeper.active = false;
        delete ss.starKeeper.recordedStatusId;
        delete fs[s]._starConvertStatus;
        log('星执者能量耗尽消失');
      }
    }
    if (ss?.foeNoDmgStatusTurns > 0 && ss.foeNoDmgStatusTurns <= foeNoDmgPreRound[s]) ss.foeNoDmgStatusTurns -= 1;
    // 亮节：回合结束时为对手 PP 值为 0 的技能恢复 5 点 PP
    if (fs[s].hp > 0 && fs[1 - s].hp > 0 && (fs[s].effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'liangjie')) {
      const opp = fs[1 - s];
      for (const sl of opp?.moves || []) {
        if (sl.pp === 0 && (sl.maxPp ?? 0) > 0) sl.pp = Math.min(sl.maxPp, 5);
      }
    }
    // 蚩庸之锁：米斯蒂克不在场时每回合减少 1 层
    const chiyong = fs[s].traitState?.['counter:chiyong'];
    if (fs[s].hp > 0 && chiyong?.n > 0 && fs[1 - s].monsterId !== 4676) {
      chiyong.n = Math.max(0, chiyong.n - 1);
      log(`${fs[s].name} 的蚩庸之锁减少 1 层（剩余 ${chiyong.n} 层）`);
    }
  }
  // 3739 苍茫树海回合结束时：在场玛洛迪斯全技能回 2 PP + 按每 210 临时体力上限触发灵魂指引
  for (const s of firstOrder) {
    maluodisiTreeSeaTurnEnd(state, s, fs[s], fs[1 - s], {
      heal, damage, random: () => battleRandom(state), log,
    });
    // 3291 瀚宇星皇 星皇之赐兜底（本回合被控/切宠/吃药未进出招 finally 时补结算 1/8 回血）
    if (fs[s].hp > 0) {
      applyXinghuangBlessingHeal(fs[s], state, effectContext(state, log, damage, fs[s], fs[1 - s], {side: s}, data), log);
    }
    // 4732 闪光皮神场下神羽救援：统一走团队回合末事件检查点（插件监听 TEAM_TURN_END）
    emitBattleEvent(state, BATTLE_EVENTS.TEAM_TURN_END, {
      side: s,
      active: fs[s],
      foe: fs[1 - s],
    });
    drainBattleEvents(state, {state, log, damage, heal, data});
  }
  liumengTickHopeFlowerTeam(state, log);
  tickWuxingTurns(state, wuxingPreRound, log);
  tickDuelDefeatDurations(state, log);
  // 7.③ end 通用时点（时点一览 §7.③ & 官方 idx=59）：先执行异常回合结算与到期衍化转化，再扣减回合类效果与护卫计时器（依挑战方机制，startOrder）。
  for (const f of startOrder) {
    if (f.hp > 0 && f.traits?.length) {
      const fSide = fs.indexOf(f);
      emit('roundEndBeforeTick', effectContext(state, log, damage, f, fs[1 - fSide], {side: fSide}, data), f.traits);
    }
  }
  const applyEndPink = (_who, amt) => Math.max(0, Math.floor(amt));
  tickStatusesOnRoundEnd(startOrder, {damage, heal, applyPink: applyEndPink, log});
  tickStatusDurations(startOrder, {damage, heal, applyPink: applyEndPink, round: state.round, random: () => battleRandom(state), log,
    canStage:(f,delta)=>{
      const fIdx = fs.indexOf(f);
      if (fIdx < 0) return canApplyStageChange(f, delta);
      const oppIdx = 1 - fIdx;
      if (delta < 0 && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, oppIdx, 'statDown')) return true;
      return canApplyStageChange(f,delta)
        && (delta>=0 || !traitBlocks(f,fs[oppIdx],state,'statDown',undefined,()=>battleRandom(state),turnInfoFor(state,f)))
        && (delta<=0 || !traitBlocksFoeStatUp(fs[oppIdx],f,state));
    },
    blocksStatus:(f,id)=>{
      const fIdx = fs.indexOf(f);
      if (fIdx < 0) return false;
      const oppIdx = 1 - fIdx;
      if (!isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, oppIdx, 'status')) return false;
      return traitBlocks(f,fs[oppIdx],state,'status',id,()=>battleRandom(state),turnInfoFor(state,f));
    }});
  tickRoundEffects(startOrder, log);
  tickGuardTimers(startOrder, log);
  for (const f of startOrder) {
    if (f.hp > 0 && f.traits?.length) {
      const fSide = fs.indexOf(f);
      emit('roundEndAfterTick', effectContext(state, log, damage, f, fs[1 - fSide], {side: fSide}, data), f.traits);
    }
  }
  syncShenhunStatusFlags(state);
  // 星盘 1 回合 99% 减伤护盾到期递减（在未击败/星盘新转盘前先扣减旧的）
  for (const f of endOrder) {
    if (f.hp <= 0) continue;
    const dg = f.traitState?.['star:dialGuard'];
    if (dg?.a === 1 && dg.l > 0) {
      dg.l -= 1;
      if (dg.l <= 0) dg.a = 0;
    }
    const bp = f.traitState?.['uranus:bloodPact'];
    if (bp?.n > 0) {
      bp.b = 0;
      bp.n -= 1;
      if (bp.n <= 0) delete f.traitState['uranus:bloodPact'];
    }
    const bsh = f.traitState?.['uranus:bloodShield'];
    if (bsh?.n > 0 && (f.turnsOnField ?? 1) >= 1) delete f.traitState['uranus:bloodShield'];
    const bt = f.traitState?.['yueying:biantianji'];
    if (bt?.n > 0) {
      bt.n -= 1;
      if (bt.n <= 0) delete f.traitState['yueying:biantianji'];
    }
    const watch = f.traitState?.['longyan:cureWatch'];
    if (watch?.n === 1 && f.hp > 0 && !f.statuses?.some(s => s.id === watch.a)) {
      const g = restore(f, f.maxHp - f.hp);
      delete f.traitState['longyan:cureWatch'];
      log(`${f.name} 目标异常状态解除，恢复全部体力（+${g}）`);
    }
    tickSuojieEntryImm(f);
    tickMoruierBlessingTurnEnd(f, log);
    flushXieyanAnnihilateEnd(f, log);
    xinghuangTickProtectionTurnEnd(f, state, log);
    tickIceCurseTurnEnd(f, state, log);
  }
  zhaoyunTickTurnEnd(state, log);
  tickSishaGuilingTurnEnd(state, log);
  // 3739 苍茫树海回合结束后消失检查（晚于灵魂指引与回合结束）
  for (let s = 0; s < 2; s++) maluodisiTreeSeaAfterTurnEnd(state, s, log);
  // 5000 圣灵谱尼 轮回回合结束后还原 HP / PP / 能力等级快照（无视封回血与弱化）
  for (const f of endOrder) puniResolveSamsaraTurnEnd(f, state, log);
  // 死亡结算时点③（时点一览 §9 L488-491）：在回合结束后②之后、§10 新版未(被)击败之前统一结算死亡与反同归于尽
  resolveDeathCheckpoint(firstSide);
  // 新版未击败时点（晚于回合结束与扣减点，只要自身存活即结算，不受对手是否阵亡影响）：影翼首回合护罩增伤、天启星魂异常结束转星盘与再星启闭环、乔特鲁德受异常回血、莫妮卡 1909 满血
  for (const f of endOrder) {
    if (f.hp > 0) {
      const fSide = fs.indexOf(f);
      const fullHpPending = (f.effects || []).find(e => e.kind === 'pending' && e.spec?.op === 'postEndSetHpPct');
      if (fullHpPending && !(fSide >= 0 && fullHpPending.spec?.fromFoe && hasAkeBenchFrostArmor(state, fSide))) {
        const targetHp = Math.max(1, Math.min(f.maxHp, Math.floor((f.maxHp * fullHpPending.spec.pct) / 100)));
        f.hp = targetHp;
        log(`${f.name} 回合结束后触发体力重置，体力变为 ${targetHp}`);
      }
      const notKoDrops = (f.effects || []).filter(e => e.kind === 'pending' && e.spec?.op === 'notKoStatDownOrSwitchBlock');
      if (notKoDrops.length) {
        resolvePendingNotKoStatDrops(state, fs, [f], (holder, other, extra) => effectContext(state, log, damage, holder, other, extra, data), log);
      }
      if (fSide >= 0 && f.traits?.length) {
        emit('unbeatenEnd', effectContext(state, log, damage, f, fs[1 - fSide], {}), f.traits);
      }
    }
  }
  for (const f of fs) f._statusAttemptedThisRound = false;
  setStatusChanceObserver(null);
  setStatusResistObserver(null);
  setStatusAttemptObserver(null);
  promoteShenhunFreeSlots(fs, state.round);
  clearPendingEffects(fs);
  resolveDeathCheckpoint(firstSide);
  if(state.teams) {
    finalizeTeamPhase(state, log, true);
  } else {
    if(fs[0].hp<=0 && fs[1].hp<=0) state.result='draw';
    else if(fs[0].hp<=0) state.result='B'; else if(fs[1].hp<=0) state.result='A';
    else if(state.round>= (state.maxRounds??10)) state.result='draw';
  }
  if(state.result) log(state.result==='draw'?'对局结束：战平':`对局结束：${state.result} 方获胜`);
  if(silent) state.events=[]; else state.events.push(...events);
  return state;
  } finally {
    ACTIVE_STEP_DAMAGE.delete(state);
    activeStepStates.pop();
  }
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
        if (qilingIsBanished(state, i, id.slot)) throw Error('目标精灵已被放逐，无法主动切换上场');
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

function actionPriority(fs, i, m, state, data, damage, log, consumeNext = false) {
  if (m?.item || m?.switch != null) return Infinity;
  const rawMove = m;
  if (m && isWuweiSoul(fs[i], state)) {
    m = resolveWuweiFifthMove(fs[i], m, data, getMoveById, state);
  }
  let value = m?.Priority ?? -999;
  if (m && fs[i].nextPriority) {
    value += fs[i].nextPriority;
    if (consumeNext) delete fs[i].nextPriority;
  }
  if (m && !m.item && m.switch == null) {
    const bonus = auraPriority(fs[i], m, fs[1 - i]);
    if (bonus) value += bonus;
    // 必先：取持有的必先光环、本技能当回合必先与魂印必先（圣灵谱尼永恒 tier=3）中的最高等级，只加一次。
    let tier = forcedFirst(fs[i], m);
    if (puniHasSoulAlwaysFirst(fs[i], state.round)) tier = Math.max(tier, 3);
    const p994 = consumeNext ? consumeNextSkillPriorityBonus(fs[i]) : peekNextSkillPriorityBonus(fs[i]);
    if (p994) value += p994;
    const slot = fs[i].moves.find(s => s.id === rawMove.ID);
    let ignoreNegPrio = false;
    if (moveHasPriorityHook(m)) {
      const ctx = effectContext(state, log, damage, fs[i], fs[1 - i], {move: m, side: i, slot}, data);
      ctx.hook = 'priority';
      const fromMove = movePriorityAdd(m, ctx);
      if (fromMove) value += fromMove;
      if (ctx.ignoreNegativePriority) ignoreNegPrio = true;
      tier = Math.max(tier, ctx.forcedTier ?? 0);
    }
    const gemEffects = resolveGemEffects(slot?.gemId, data?.gems);
    if (effectsHaveHook(gemEffects, 'priority')) {
      const ctx = effectContext(state, log, damage, fs[i], fs[1 - i], {move: m, side: i, slot});
      applySkillHook('priority', gemEffects, ctx);
      value += ctx.priorityAdd;
    }
    value += FORCED_FIRST_BONUS * tier;
    if (ignoreNegPrio) fs[i]._tmpIgnoreNegPrio = true;
    else delete fs[i]._tmpIgnoreNegPrio;
  }
  if (m && fs[i].traits?.length) {
    const slot = fs[i].moves.find(s => s.id === rawMove.ID);
    const ctx = effectContext(state, log, damage, fs[i], fs[1 - i], {move: m, side: i, slot}, data);
    emit('priority', ctx, fs[i].traits);
    value += ctx.priorityAdd;
  }
  if (m) {
    value += gelaonsiFoeStatusPriorityDelta(fs[i], m);
  }
  if (m && hasOverclock(fs[i])) value += 1;
  if (m && fs[i].traitState?.['uranus:bloodPact']?.n > 0 && [1, 2].includes(Number(m.Category))) value += 2;
  // 武诛：对手为无极圣武时自身所有技能先制 -2
  if (m && fs[1 - i]?.monsterId === 4800 && (fs[i].effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu')) {
    value -= 2;
  }
  // 2143 无视自身负先制等级
  if (m && fs[i]._tmpIgnoreNegPrio) {
    delete fs[i]._tmpIgnoreNegPrio;
    if (value < 0) value = 0;
  }
  // 束缚(id 14) 与 priorityBlock(1994/2017/琼华之庇) 与 2479(敌体<30%先制失效)：所有正先制/必先归零
  if (m && (hasPriorityBlock(fs[i], fs[1 - i]) || hasPriorityBlockAura(fs[i], fs[1 - i]) || has2479FoeLowHpPriorityBlock(fs[i], fs[1 - i])) && value > 0) {
    value = 0;
  }
  // 4004 圣光格劳瑞登场未用技触发器：下回合对手攻击技能先制无法高于 0
  if (m && [1, 2].includes(Number(m.Category)) && queryRuleAny(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, {fighter: fs[i], state}) && value > 0) {
    value = 0;
  }
  return value;
}

function resolveRoundPriorities(fs, selected, state, data, damage, log, consumeNext = false) {
  const priority = selected.map((m, i) => actionPriority(fs, i, m, state, data, damage, log, consumeNext));
  for (let i = 0; i < 2; i++) {
    if (!selected[i] || selected[i].item || selected[i].switch != null) continue;
    const effMove = isWuweiSoul(fs[i], state) ? resolveWuweiFifthMove(fs[i], selected[i], data, getMoveById, state) : selected[i];
    // 统一先制归零通道（2504 / 2603 / 雷伊觉醒 / 2142 / 冰魄·柯尔德寂杀之魄）
    if (Number.isFinite(priority[1 - i]) && queryRuleAny(RULE_CHANNELS.IGNORE_FOE_PRIORITY, {self: fs[i], foe: fs[1 - i], move: effMove, foePriority: priority[1 - i], state})) {
      priority[1 - i] = 0;
    }
    // 4468 始皇帝·嬴政 5 方永昌玺等：令对手先制等级无法高于自身
    if (queryRuleAny(RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF, {self: fs[i], foe: fs[1 - i], state}) && Number.isFinite(priority[1 - i]) && Number.isFinite(priority[i]) && priority[1 - i] > priority[i]) {
      priority[1 - i] = priority[i];
    }
  }
  return priority;
}

/** Preview move order for a turn without advancing battle state or consuming RNG. */
export function previewTurnOrder(state, actions, data) {
  const probe = cloneBattleState(state);
  const fs = probe.fighters;
  for (const f of fs) ensureGuardFields(f);
  // Activate next-round trait windows and delayed turn auras (e.g. 843/694/1218/1994/619) on the cloned probe
  beginTraitTurn(fs);
  for (const f of fs) {
    if (f.type === 223 && f.traitState?.['counter:shentu']) {
      const next = Math.floor((f.traitState['counter:shentu'].n ?? 0) / 2);
      f.traitState['counter:shentu'].n = next;
      const revertType = f.baseType ?? (f.monsterId === 3311 ? 65 : null);
      if (next <= 0 && revertType != null) f.type = revertType;
    }
    for (const e of f.effects || []) {
      if (e.kind === 'turn' && e.delay) delete e.delay;
    }
  }
  const selected = resolveSubmittedActions(probe, fs, actions, data);
  const log = () => {};
  function damage() {
    return 0;
  }
  const priority = resolveRoundPriorities(fs, selected, probe, data, damage, log, true);
  if (selected.every((m) => m?.item || m?.switch != null)) {
    const c = challengerOf(probe);
    const label = selected.every((m) => m?.item)
      ? `双方用药：挑战方 ${c ? 'B' : 'A'} 先结算`
      : `双方放弃出手：挑战方 ${c ? 'B' : 'A'} 先结算`;
    return { first: c, second: 1 - c, speedTie: false, label };
  }
  const spd0 = actingSpeed(fs[0], fs[1], probe, selected[1]);
  const spd1 = actingSpeed(fs[1], fs[0], probe, selected[0]);
  if (bothForcedFirst(priority[0], priority[1])) {
    const c = challengerOf(probe);
    return { first: 1 - c, second: c, speedTie: false, priorities: [priority[0], priority[1]],
      label: `双方必先：被挑战方 ${c ? 'A' : 'B'} 先手` };
  }
  if (priority[0] === priority[1] && spd0 === spd1) {
    return {
      first: null,
      second: null,
      speedTie: true,
      priorities: [priority[0], priority[1]],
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
      label: `B 先手（先制 ${priority[1]} vs ${priority[0]}，速度 ${Math.round(spd1)} vs ${Math.round(spd0)}）`,
    };
  }
  return {
    first: 0,
    second: 1,
    speedTie: false,
    priorities: [priority[0], priority[1]],
    label: `A 先手（先制 ${priority[0]} vs ${priority[1]}，速度 ${Math.round(spd0)} vs ${Math.round(spd1)}）`,
  };
}

// =============================================================================
// Observed Replay API (Single-Source-of-Truth for Live Packet Belief Tracking)
// =============================================================================
// Reuses the simulator's exact `runEntry`, `resetFighterOnSwitchOut`,
// `beginRoundAuras`, `statusMoveBlockedByAura`, `attackMoveBlockedByAura`,
// `applySkillHook('afterAttack')`, `emit('afterSkill'/'onKo'/'battlePhaseEnd')`,
// `tickRoundEffects`, and `tickGuardTimers` against authoritative real-packet
// observations so RL / online search never duplicates simulator mechanics.

const OBSERVED_DET_RAND = () => 0.999999;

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
  const raw = fields ? {kind: kindOrFact, ...fields} : {...kindOrFact};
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
      materializeUncertainty(state, fact.kind, resolution.value, fact, {mode: 'evidence', state});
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
    if (nextTurns > 0) keep.push({...fact, turns: nextTurns});
  }
  state.uncertainties = keep;
}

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

function syncObservedSnapshotToFighter(f, snap, {syncEffects = false} = {}) {
  if (!f || !snap) return;
  if (snap.maxHp > 0) f.maxHp = Math.max(1, Number(snap.maxHp));
  if (snap.hp != null) f.hp = Math.max(0, Math.min(f.maxHp, Number(snap.hp)));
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
    f.statuses = snap.statuses.map(s => ({...s}));
  }
  if (snap.type) f.type = Number(snap.type);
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
    const authEffects = snap.effects.map(e => ({...e, _serverAuth: true}));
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

function triggerObservedLethalSurvive(state, victim, attacker, data) {
  if (!victim || victim.hp <= 0) return;
  const foeActed = true;
  if (queryRuleAny(RULE_CHANNELS.LETHAL_SURVIVE, { fighter: victim, state, foeActed, log: noopLog, clearRound: () => {}, data })) return;
  if (victim.traits?.length) {
    const savedHp = victim.hp;
    victim.hp = 0;
    const koCtx = makeObservedContext(state, victim, attacker, {side: state.fighters.indexOf(victim)}, data);
    emit('onKo', koCtx, victim.traits);
    if (victim.hp <= 0) victim.hp = savedHp;
  }
}

/**
 * Tag initial entry effects produced by `createBattle` so online search retains
 * them under `strictLiveFow`.
 */
export function markObservedInitialEffects(state) {
  if (!state?.fighters) return;
  tagObservedEffects(state.fighters);
}

/**
 * Replay an observed switch (voluntary or forced replacement) on a live hydrated
 * simulator state using the simulator's exact `resetFighterOnSwitchOut` + `runEntry`.
 */
export function replayObservedSwitch(state, side, toSlot, options = {}) {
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
        kongyuanOnBenchDeathVanish(state, outgoing, side, noopLog);
      }
    } else if (outgoing) {
      recordLeftStatusesForSide(state, side, outgoing);
      const xuanwuExpel = expelled || hasAliveXuanwuInBag(state);
      onFighterLeaveDuel(state, outgoing, xuanwuExpel ? 'expel' : 'voluntarySwitch', noopLog);
      if (isQilingFighter(outgoing)) qilingClearBanishOnLeave(state, side);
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
 * using the simulator's exact skill/trait/tick hooks anchored to observed packets.
 */
export function replayObservedTurn(state, observedTurn, data) {
  if (!state || !observedTurn) return state;
  const fs = state.fighters;
  state.round = Number(observedTurn.round ?? ((state.round ?? 0) + 1));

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

  let benchSnap = snapshotBenchResources(state);

  // 2) Start-of-round aura activation (promotes `delay: 1` auras from prior turn) + turnStart hooks
  const foeNoDmgPreRound = [state.sideState?.[0]?.foeNoDmgStatusTurns ?? 0, state.sideState?.[1]?.foeNoDmgStatusTurns ?? 0];
  for (const f of fs) {
    if (!f) continue;
    if (!Array.isArray(f.effects)) f.effects = [];
    if (!Array.isArray(f.statuses)) f.statuses = [];
    ensureGuardFields(f);
    f.turnsOnField = (f.turnsOnField ?? 0) + 1;
  }
  const endSnaps = observedTurn.endSnapshots ?? null;
  const evidenceEndSnaps = endSnaps ?? observedTurn.evidenceEndSnapshots ?? null;
  beginRoundAuras(fs, state.round, fighter => {
    const sIdx = fs.indexOf(fighter);
    return makeObservedContext(state, fighter, fs[1 - sIdx], {side: sIdx, observedEndSnapshots: endSnaps}, data);
  });
  for (let s = 0; s < 2; s++) {
    const f = fs[s];
    if (f && f.hp > 0 && f.traits?.length) {
      emit('turnStart', makeObservedContext(state, f, fs[1 - s], {side: s, observedEndSnapshots: endSnaps}, data), f.traits);
    }
  }

  const preTurnHp = [fs[0]?.hp ?? 0, fs[1]?.hp ?? 0];
  const skills = observedTurn.skills || [];
  const postSkillSwitches = observedTurn.postSkillSwitches || [];
  const itemSides = new Set(observedTurn.itemSides || []);
  const preSwBySide = new Map((observedTurn.switches || []).map(sw => [sw.side, sw]));
  const selectedMoves = [0, 1].map(s => {
    const sk = skills.find(a => a.side === s);
    if (sk) return getMoveById(data, Number(sk.moveId)) ?? null;
    if (itemSides.has(s)) return {item: true};
    const sw = preSwBySide.get(s);
    if (sw && !sw.forced) return {switch: sw.slot};
    return null;
  });
  turnPlans.set(state, {
    moves: selectedMoves,
    order: skills.length ? skills.map(a => a.side) : null,
    firstSide: skills[0]?.side ?? challengerOf(state),
  });
  state._roundChoiceKinds = [0, 1].map(s => {
    const mv = selectedMoves[s];
    if (!mv || mv.item || mv.switch != null) return 'none';
    return Number(mv.Category) === 4 ? 'status' : 'attack';
  });
  const lethalTriggered = [false, false];
  const lastObservedHp = [null, null];
  const preRoundHp = [fs[0]?.hp ?? 0, fs[1]?.hp ?? 0];
  const roundDealtTo = [0, 0];

  // 3) Chronological skill actions
  for (let ai = 0; ai < skills.length; ai++) {
    const act = skills[ai];
    const sIdx = act.side;
    const foeIdx = 1 - sIdx;
    const self = fs[sIdx];
    const target = fs[foeIdx];
    if (!self || !target || !act.moveId) continue;
    const move = getMoveById(data, Number(act.moveId));
    if (!move) continue;
    const cat = Number(move.Category ?? 0);
    const movedFirst = ai === 0;
    const dealt = Number(act.damage ?? 0);

    const moveTurnIndex = movedFirst ? 0 : 1;
    const foeTurnIndex = movedFirst ? 1 : 0;
    const foeMovedFirst = !movedFirst;
    const moveSlot = (self.moves || []).find(sl => Number(sl.id) === Number(move.ID)) ?? null;
    const ppBefore = moveSlot?.pp;
    const wuweiActiveObs = isWuweiSoul(self, state);
    const wuweiForceExecObs = wuweiActiveObs && (moveSlot?.pp ?? 1) === 0;
    const bafangActive = hasBafangZhenwudi(self);
    const makeSkillActionCtx = createSkillActionContextFactory(state, noopLog, null, data, {
      observed: true,
      observedEndSnapshots: evidenceEndSnaps,
    });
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
    runFoeSkillPreCastHooks({
      state, data, self, target, move, i: sIdx, foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst,
      makeCtx: makeSkillActionCtx,
    });
    const {negated} = runFoeSkillNegationHooks({
      state, log: noopLog, self, target, move, slot: moveSlot, ppBefore, i: sIdx,
      foeTurnIndex, foeMovedFirst, hasFirstPrio: movedFirst, actedFirst: movedFirst,
      makeCtx: makeSkillActionCtx,
    });
    runAttackerBeforeSkillHooks({
      self, target, move, slot: moveSlot, i: sIdx, moveTurnIndex, actorMovedFirst: movedFirst,
      hasFirstPrio: movedFirst, ppBefore, makeCtx: makeSkillActionCtx,
    });
    if (effects.some(effect => SKILL_EFFECTS.get(effect.id)?.hooks.includes('onUse'))) {
      procOnUse(effects, makeSkillActionCtx(self, target, {
        turnIndex: moveTurnIndex, move, side: sIdx, movedFirst,
        hasFirstPriority: movedFirst, slot: moveSlot, ppBefore,
      }, true));
    }

    // 龙琰 (4712 / 1914) 虐龙古咒：属性技出手时消除对手回合类（奇数次）/能力提升（偶数次）
    if (self.monsterId === 4712 && self.soul?.id === 'effectIcon:1914' && cat === 4 && (state.boss ?? 0) === 0 && self.hp > 0) {
      runLongyanCurse(self, target, move, state, makeObservedContext(state, self, target, {
        turnIndex: movedFirst ? 0 : 1, move, side: sIdx, movedFirst,
      }, data), {applyDamage: false});
    }

    // Collapse uncertain beliefs if this observed action provides decisive evidence
    collapseUncertaintiesOnSkill(state, act, sIdx, foeIdx, cat, dealt);

    const finishObservedFailedAction = () => {
      // 4125 洪荒·列奥尼达：即使本次技能被无效/未命中，仍记录上次使用技能类别以供下回合先制+1
      if (self.monsterId === 4125 && self.soul?.id === 'effectIcon:2051' && move.Category != null) {
        self.traitState ??= {};
        self.traitState.leoLastMoveCat = Number(move.Category);
      }
      if (act.voided) {
        runSkillVoidedHooks({
          effects, self, target, move, slot: moveSlot, i: sIdx, moveTurnIndex,
          actorMovedFirst: movedFirst, hasFirstPrio: movedFirst, makeCtx: makeSkillActionCtx,
        });
      }
      delete self._actionSkillGateIds;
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
          hasFirstPrio: movedFirst, makeCtx: makeSkillActionCtx,
        });
      }
      // Consume post-aura charge-based block auras BEFORE skipping failed moves (matches stepBattle order).
      if (cat === 4) {
        if (!bafangActive && !wuweiForceExecObs && !leiyiAwakenedOverrides(self)) {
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
    const effTargetHpBefore = preRoundHp[foeIdx] > 0 ? Math.min(targetHpBefore, preRoundHp[foeIdx]) : targetHpBefore;
    const targetHpAfter = act.targetHpAfter != null ? Number(act.targetHpAfter) : null;
    const endFoeHp = evidenceEndSnaps?.[foeIdx]?.hp;
    const preSelfStages = self.stages ? {...self.stages} : {};
    const preTargetStages = target.stages ? {...target.stages} : {};
    const endSelfStages = evidenceEndSnaps?.[sIdx]?.stages || null;
    const selfHadStatUpBefore = Object.values(preSelfStages).some(v => Number(v) > 0);
    const selfClearedStatUpAfter = endSelfStages
      && Object.values(endSelfStages).every(v => Number(v ?? 0) <= 0);
    const survivedRedLethal =
      dealt > 0 &&
      effTargetHpBefore > 0 &&
      ((targetHpAfter != null && targetHpAfter > 0 && (dealt >= effTargetHpBefore || (effTargetHpBefore > 1 && targetHpAfter === 1))) ||
        (targetHpAfter == null && dealt >= effTargetHpBefore && (endFoeHp ?? 0) > 0));
    // 3586 战之狂热·英卡洛斯受粉伤致死触发圣战祝福（如 4766 战·归真复元 0 红伤但 1/3 粉伤斩杀残血 3586，触发即时消强断回合+回半血）
    const survived3586PinkLethal =
      !survivedRedLethal &&
      target.monsterId === 3586 &&
      !target.traitState?.['once:shengzhanBlessing']?.a &&
      targetHpBefore > 0 &&
      targetHpBefore < Math.floor(target.maxHp * 0.45) &&
      (endFoeHp ?? 0) >= targetHpBefore + Math.floor(target.maxHp * 0.4) &&
      selfHadStatUpBefore &&
      selfClearedStatUpAfter;
    const survivedLethal = survivedRedLethal || survived3586PinkLethal;
    if (targetHpAfter != null) {
      target.hp = Math.max(0, Math.min(target.maxHp, targetHpAfter));
    } else if (dealt >= targetHpBefore && (endFoeHp ?? 1) <= 0) {
      target.hp = 0;
    }

    // Track 混元天尊 (3788) 辛 HP depletion (observed damage is the 40% reaching Hunyuan -> Xin absorbed 60% = 1.5x)
    if ((cat === 1 || cat === 2) && dealt > 0 && target.monsterId === 3788 && target.traitState?.['xin:hp']?.n > 0) {
      const xinRec = target.traitState['xin:hp'];
      xinRec.n = Math.max(0, xinRec.n - Math.floor(dealt * 1.5));
      if (xinRec.n <= 0) {
        xinRec.deathRound = state.round;
        target.traitState['xin:pendingExpel'] = {k: 'mark', a: 1, p: 0, l: 0, b: state.round + 1, e: 0};
      }
    }

    // Consume hits-based incoming attack damage reduction auras (e.g. 1434 天造草昧 下1次减伤50%) when hit by an attack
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
    } else if (!wuweiForceExecObs && (cat === 1 || cat === 2) && zhaoyunDisableFoeAtkHitEffects(target)) {
      hitEffectsDisabled = true;
    } else if (!wuweiForceExecObs && cat === 4 && gelaoruiBlocksFoeStatusHitEffects(self, target)) {
      hitEffectsDisabled = true;
    }

    // 4500 武心婵 红色龙鳞：攻击造成 0 伤且持有红鳞 -> 标记回合末消失并消对手回合类
    if ((cat === 1 || cat === 2) && dealt === 0 && target.monsterId === 4500 && ((target.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
      target.traitState['wuxin:redPop'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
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
    if (self.hp > 0 && target.hp > 0 && target.effects?.length && [1, 2, 4].includes(cat)) {
      const on = cat === 4 ? 'foeStatus' : 'foeAttack';
      const trigCtx = makeObservedContext(state, target, self, {
        turnIndex: foeTurnIndex,
        move,
        side: foeIdx,
        dealt,
        strikeDamage: dealt,
        hit: true,
        crit: Boolean(act.crit),
        movedFirst: foeMovedFirst,
        observedEndSnapshots: evidenceEndSnaps,
      }, data);
      procTriggers(target, trigCtx, on);
      procSpecTriggers(target, trigCtx, on);
      runRegisteredSpecOpsForPhase(target, on === 'foeStatus' ? SPEC_OP_PHASES.FOE_STATUS : SPEC_OP_PHASES.FOE_ATTACK, trigCtx);
    }
    if (!hitEffectsDisabled && (cat === 1 || cat === 2)) {
      sateConsumeDustOnHit(self, move, noopLog);
    }
    if (!hitEffectsDisabled && effects.length && effectsHaveHook(effects, 'skillEffect')) {
      applySkillHook('skillEffect', effects, actx);
    }
    // Generic zero-damage attack block resolution (e.g., 4766 武道 evolution / 4947 圣之道)
    if ((cat === 1 || cat === 2) && dealt === 0 && target.hp > 0) {
      const prevWd = target.traitState?.['wudao:state'];
      const endWd = evidenceEndSnaps?.[foeIdx]?.traitState?.['wudao:state'];
      const wudaoChangedOrUnknown = !prevWd || !endWd || prevWd.n !== endWd.n;
      if (wudaoChangedOrUnknown) {
        const blkCtx = makeObservedContext(state, target, self, {
          turnIndex: foeTurnIndex,
          move,
          side: foeIdx,
          dealt: 0,
          crit: Boolean(act.crit),
          movedFirst: foeMovedFirst,
          observedEndSnapshots: evidenceEndSnaps,
        }, data);
        resolveObservedZeroDamageBlock(target, self, { state, crit: Boolean(act.crit), log: noopLog, ctx: blkCtx });
      }
    }
    // (hit triggers run after afterAttack to match Seer ordering for 1322 vs 1232/2459)
    if (cat === 4 && target.hp > 0) {
      procStatOnOpponentStatus(target, move, makeObservedContext(state, target, self, {
        turnIndex: foeTurnIndex,
        move,
        side: foeIdx,
        movedFirst: foeMovedFirst,
        observedEndSnapshots: evidenceEndSnaps,
      }, data));
    }
    if ((cat === 1 || cat === 2) && target.traits?.length) {
      const received = makeObservedContext(state, target, self, {
        turnIndex: foeTurnIndex,
        move,
        side: foeIdx,
        dealt,
        strikeDamage: dealt,
        hit: true,
        crit: Boolean(act.crit),
        movedFirst: foeMovedFirst,
        observedEndSnapshots: evidenceEndSnaps,
      }, data);
      if (dealt > 0) emit('onDamaged', received, target.traits);
      if (target.hp > 0) {
        emit('afterHit', received, target.traits);
        if (dealt > 0) emit('afterDamage', received, target.traits);
      } else if (dealt > 0 && target.monsterId === 3847) {
        emit('afterHit', received, target.traits);
      }
    }
    if (targetHpBefore > 0 && target.hp <= 0 && !survivedLethal && target.traits?.length) {
      emit('onKo', makeObservedContext(state, target, self, {side: foeIdx}, data), target.traits);
      if (targetHpAfter === 0) target.hp = 0;
    }
    if (self.hp > 0 && target.hp > 0) zhaoyunOnHitSkill(self, target, state, actx);
    if (!hitEffectsDisabled && effects.length) {
      applySkillHook('afterAttack', effects, actx);
    }

    if ((cat === 1 || cat === 2) && target.hp > 0 && target.effects?.length) {
      const hitDefCtx = makeObservedContext(state, target, self, {
        turnIndex: foeTurnIndex,
        move,
        side: foeIdx,
        dealt,
        strikeDamage: dealt,
        hit: true,
        crit: Boolean(act.crit),
        movedFirst: foeMovedFirst,
        observedEndSnapshots: evidenceEndSnaps,
      }, data);
      procTriggers(target, hitDefCtx, 'hit');
      runRegisteredSpecOpsForPhase(target, SPEC_OP_PHASES.HIT, hitDefCtx);
      tryHandle817OnAttacked(target, self, move, hitDefCtx);
    }
    if (self.effects?.length) {
      procSkillAuras(self, actx, {phase: 'afterAttack'});
      procDealtAuras(self, actx);
      procAfterAttackSpecOps(self, target, actx, true);
      runRegisteredSpecOpsForPhase(self, SPEC_OP_PHASES.AFTER_ATTACK, actx);
    }
    if (survivedLethal && !lethalTriggered[foeIdx]) {
      lethalTriggered[foeIdx] = true;
      triggerObservedLethalSurvive(state, target, self, data);
    }
    if (self.hp > 0 && self.traits?.length) {
      emit('afterSkill', actx, self.traits);
      mhwtOnAfterSkill(self, target, move, state, actx);
      if (cat === 1 || cat === 2) emit('afterAttack', actx, self.traits);
    }
    if (self.hp > 0) {
      dispatchCarriedSkillHook('actionEnd', self, actx, data, getMoveById, parseEffects, SKILL_EFFECTS);
      if (self.traits?.length) emit('actionEnd', actx, self.traits);
    }
    if ((cat === 1 || cat === 2) && dealt > 0 && target.hp > 0 && self.hp > 0 && target.traits?.length && target.monsterId !== 3524) {
      emit('afterFoeAction', makeObservedContext(state, target, self, {
        turnIndex: foeTurnIndex,
        move,
        side: foeIdx,
        dealt,
        strikeDamage: dealt,
        hit: true,
        crit: Boolean(act.crit),
        movedFirst: foeMovedFirst,
        observedEndSnapshots: evidenceEndSnaps,
      }, data), target.traits);
    }
    if (act.attackerHpAfter != null) {
      const ahp = Math.max(0, Math.min(self.maxHp, Number(act.attackerHpAfter)));
      lastObservedHp[sIdx] = ahp;
      if (ahp > 0) self.hp = ahp;
    }
    if (targetHpAfter != null) {
      lastObservedHp[foeIdx] = Math.max(0, Math.min(target.maxHp, targetHpAfter));
    }
    if (dealt > 0) roundDealtTo[foeIdx] += dealt;
    delete self._actionSkillGateIds;
    benchSnap = syncBenchGuard(state, benchSnap, noopLog);
    tagObservedEffects(fs);
    // Execute mid-turn switches (expel / volt-switch / ejection) in chronological order after skill `ai`
    for (const sw of postSkillSwitches) {
      if (sw.afterSkillIndex !== ai) continue;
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
  }
  for (let s = 0; s < 2; s++) {
    if (lastObservedHp[s] === 0 && fs[s]) fs[s].hp = 0;
  }

  // 4) Fallback lethal-survive check for non-skill (pink/DoT) endure/rebirth observed in endSnapshots
  for (let s = 0; s < 2; s++) {
    const f = fs[s];
    const snap = observedTurn.endSnapshots?.[s];
    if (!f || !snap || lethalTriggered[s]) continue;
    const endHp = snap.hp != null ? Number(snap.hp) : f.hp;
    const typeShiftedToDivine = f.monsterId === 3311 && Number(snap.type) === 223 && !f.traitState?.['once:lingshenRebirth'];
    const maxHpDroppedKongyuan = f.monsterId === 4586 && f.maxHp > 0 && snap.maxHp > 0 && (f.maxHp - Number(snap.maxHp) >= 190) && !f.traitState?.kongyuanBlasphemy;
    const survivedAtOne = preTurnHp[s] > 1 && endHp === 1 && skills.some(a => a.side !== s && a.damage > 0);
    const halfHp = Math.floor(f.maxHp / 2);
    const zhanRevived = f.monsterId === 3586 && !f.traitState?.gtBlessUsed && preTurnHp[s] > 0 && preTurnHp[s] < halfHp && endHp === halfHp
      && !skills.some(a => a.side === s && Number(a.skillId) === 26057);
    if (typeShiftedToDivine || maxHpDroppedKongyuan || survivedAtOne || zhanRevived) {
      lethalTriggered[s] = true;
      triggerObservedLethalSurvive(state, f, fs[1 - s], data);
    }
  }

  // 5) Battle phase end & turnEnd (resolves 光螳螂 gtBless, 艾夏拉 常之惩, 格劳瑞 glEntryNoSkillWatch, 肯扎特 kenzhateTurnEnd)
  for (let s = 0; s < 2; s++) {
    const f = fs[s];
    if (!f || !f.traits?.length) continue;
    if (f.hp > 0 || f.monsterId === 3673) {
      emit('battlePhaseEnd', makeObservedContext(state, f, fs[1 - s], {side: s, observedEndSnapshots: evidenceEndSnaps}, data), f.traits);
    }
  }
  for (let s = 0; s < 2; s++) {
    const f = fs[s];
    if (!f || f.hp <= 0) continue;
    const foeTe = fs[1 - s];
    const teCtx = makeObservedContext(state, f, foeTe, {side: s, observedEndSnapshots: evidenceEndSnaps}, data);
    if (f.effects?.length) {
      procTurnEndEffects(f, teCtx);
      procTimedSpecEffects(f, teCtx, 'turnEnd');
      proc1622TurnEnd(f, teCtx);
      runRegisteredSpecOpsForPhase(f, SPEC_OP_PHASES.TURN_END, teCtx);
    }
    if (!f.traits?.length) continue;
    if (f.monsterId === 4500 && ((f.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
      const snap = observedTurn.endSnapshots?.[s];
      if (snap?.hasAuthSigns && !((snap.traitState?.['wuxin:scales']?.n ?? 0) & 1)) {
        f.traitState['wuxin:redPop'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
      }
    }
    emit('turnEnd', teCtx, f.traits);
    const teamMembers = Array.isArray(state.teams?.[s]) ? state.teams[s] : [f];
    for (const member of teamMembers) {
      if (!member) continue;
      dispatchCarriedSkillHook('turnEnd', member, teCtx, data, getMoveById, parseEffects, SKILL_EFFECTS);
    }
  }
  benchSnap = syncBenchGuard(state, benchSnap, noopLog);
  resolveChenlvTurnEnd(state, (f, foe) => makeObservedContext(state, f, foe, {observedEndSnapshots: evidenceEndSnaps}, data));
  resolveBuwuTurnEnd(state, (f, foe) => makeObservedContext(state, f, foe, {observedEndSnapshots: evidenceEndSnaps}, data));

  // 6) Sync authoritative end-of-turn HP/stages/shield/barrier/statuses BEFORE round-end tick
  for (let s = 0; s < 2; s++) {
    syncObservedSnapshotToFighter(fs[s], observedTurn.endSnapshots?.[s], {syncEffects: false});
  }

  // 7) Simulator's exact round-end trait/sideState/effect & guard timers tick
  endTraitTurn(fs.filter(f => f && f.hp > 0), state.round);
  emitBattleEvent(state, BATTLE_EVENTS.TURN_END, { fighters: fs });
  drainBattleEvents(state, { state, log: noopLog, data });
  for (const f of fs) clearRegisteredTurnState(f);
  for (let s = 0; s < 2; s++) {
    const ss = state.sideState?.[s];
    if (ss?.foeNoDmgStatusTurns > 0 && ss.foeNoDmgStatusTurns <= foeNoDmgPreRound[s]) ss.foeNoDmgStatusTurns -= 1;
  }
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
    canStage: (f, delta) => {
      const fIdx = fs.indexOf(f);
      if (fIdx < 0) return canApplyStageChange(f, delta);
      const oppIdx = 1 - fIdx;
      if (delta < 0 && !isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, oppIdx, 'statDown')) return true;
      return canApplyStageChange(f, delta)
        && (delta >= 0 || !traitBlocks(f, fs[oppIdx], state, 'statDown', undefined, OBSERVED_DET_RAND, turnInfoFor(state, f)))
        && (delta <= 0 || !traitBlocksFoeStatUp(fs[oppIdx], f, state));
    },
    blocksStatus: (f, id) => {
      const fIdx = fs.indexOf(f);
      if (fIdx < 0) return false;
      const oppIdx = 1 - fIdx;
      if (!isOffFieldTargetBlocked(state) && hasAliveBenchShenhun(state, oppIdx, 'status')) return false;
      return traitBlocks(f, fs[oppIdx], state, 'status', id, OBSERVED_DET_RAND, turnInfoFor(state, f));
    },
  });
  tickRoundEffects(fs, noopLog);
  tickGuardTimers(fs, noopLog);
  tickUncertainties(state);
  syncShenhunStatusFlags(state);
  resolvePendingNotKoStatDrops(
    state,
    fs,
    fs,
    createSkillActionContextFactory(state, noopLog, null, data, {observed: true, observedEndSnapshots: evidenceEndSnaps}),
    noopLog,
  );
  clearPendingEffects(fs);
  // Keep authoritative end-of-turn stages/HP if snapshots were supplied (live hydration mode).
  if (endSnaps) {
    for (let s = 0; s < 2; s++) {
      syncObservedSnapshotToFighter(fs[s], endSnaps[s], {syncEffects: false});
    }
  }

  // 8) Merge authoritative server effects (e.g. id:48 status immunity, sign counters) AFTER tick
  for (let s = 0; s < 2; s++) {
    const snap = observedTurn.endSnapshots?.[s];
    syncObservedSnapshotToFighter(fs[s], snap, {syncEffects: true});
    if (snap?.authSideState && snap.hp > 0 && Array.isArray(state.sideState)) {
      state.sideState[s] ??= {};
      const authXin = snap.authSideState.xinMarkTurns;
      if (authXin != null && (authXin > 0 || state.sideState[s].xinMarkGrantRound !== state.round)) {
        state.sideState[s].xinMarkTurns = authXin;
        if (authXin <= 0) delete state.sideState[s].xinMarkGrantRound;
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
}

