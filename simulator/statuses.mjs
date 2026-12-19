// Abnormal statuses from client effectDes (kind=2).
// Batch 0.6: 1–10, 12. Batch 0.7: 11, 13–25 + more inflict SideEffects.
// Timing follows effectDes text; still needs live-log calibration.
import {consumeBlockStatusHits} from './effects/spec-op-handlers.mjs';
import {addStage} from './kernel/stage-pipeline.mjs';
import {RULE_CHANNELS, queryRuleAny, runRuleHooks} from './kernel/rule-center.mjs';

/** Optional engine-provided pink-drain handler for status-immunity drains (e.g. SE 2059), avoiding circular imports. */
let statusDrainHandler = null;
export function registerStatusDrainHandler(fn) {
  statusDrainHandler = typeof fn === 'function' ? fn : null;
}

export const STATUS_DEFS = {
  1:  {id:1,  name:'中毒', tab:2, control:false},
  2:  {id:2,  name:'冻伤', tab:2, control:false},
  3:  {id:3,  name:'烧伤', tab:2, control:false},
  4:  {id:4,  name:'流血', tab:2, control:false},
  5:  {id:5,  name:'麻痹', tab:1, control:true},
  6:  {id:6,  name:'疲惫', tab:1, control:true},
  7:  {id:7,  name:'害怕', tab:1, control:true},
  8:  {id:8,  name:'睡眠', tab:1, control:true},
  9:  {id:9,  name:'石化', tab:1, control:true},
  10: {id:10, name:'混乱', tab:2, control:false},
  11: {id:11, name:'衰弱', tab:2, control:false},
  12: {id:12, name:'寄生', tab:2, control:false},
  13: {id:13, name:'感染', tab:1, control:true, onEnd:'infect'},
  14: {id:14, name:'束缚', tab:2, control:false, onEnd:'bind', blocksPriority:true},
  15: {id:15, name:'失神', tab:2, control:false},
  16: {id:16, name:'冰封', tab:1, control:true, onEnd:'ice'},
  17: {id:17, name:'瘫痪', tab:1, control:true, restricted:true, blocksSwitch:true},
  18: {id:18, name:'失明', tab:2, control:false},
  19: {id:19, name:'易燃', tab:2, control:false},
  20: {id:20, name:'焚烬', tab:1, control:true, onEnd:'ash'},
  21: {id:21, name:'诅咒', tab:1, control:true, onEnd:'curse'},
  22: {id:22, name:'烈焰诅咒', tab:3, control:false, roundEndDot:true},
  23: {id:23, name:'致命诅咒', tab:3, control:false},
  24: {id:24, name:'虚弱诅咒', tab:3, control:false},
  25: {id:25, name:'沉默', tab:2, control:false, roundEndDot:true, blocksFifth:true},
  26: {id:26, name:'超频', tab:3, control:false, onEnd:'overclock'},
  27: {id:27, name:'魇昧', tab:2, control:false, restricted:true, maxTurns:5},
  28: {id:28, name:'臣服', tab:2, control:false},
  29: {id:29, name:'星赐', tab:3, control:false},
  30: {id:30, name:'空定', tab:1, control:true, onEnd:'kongding'},
  31: {id:31, name:'砥砺', tab:3, control:false},
  32: {id:32, name:'雷解', tab:3, control:false},
  33: {id:33, name:'星哲', tab:3, control:false},
  34: {id:34, name:'神游', tab:1, control:true, onEnd:'shenyou'},
  35: {id:35, name:'渐冻', tab:3, control:false},
  36: {id:36, name:'狂暴', tab:3, control:false},
  37: {id:37, name:'星赎', tab:3, control:false},
  38: {id:38, name:'凝滞', tab:2, control:false, restricted:true, blocksSwitch:true},
  39: {id:39, name:'抵抗异常', tab:3, control:false},
};

export const STAR_AFFILIATED_STATUS_IDS = Object.freeze([29, 33, 37]);

const WEAKNESS_TAKEN = {1:1.25, 2:1.5, 3:2, 4:3.5};
function weaknessTakenMultiplier(turns) {
  if (!turns || turns < 1) return 1;
  if (turns >= 5) return 6;
  return WEAKNESS_TAKEN[turns];
}

// SideEffect id -> how to inflict a status.
export const STATUS_INFLICT = {
  10:  {statusId:5,  target:'opponent', chanceIndex:0},
  11:  {statusId:1,  target:'opponent', chanceIndex:0},
  12:  {statusId:3,  target:'opponent', chanceIndex:0},
  14:  {statusId:2,  target:'opponent', chanceIndex:0},
  15:  {statusId:7,  target:'opponent', chanceIndex:0},
  16:  {statusId:8,  target:'opponent', chanceIndex:0},
  20:  {statusId:6,  target:'self', chanceIndex:0, turnsIndex:1},
  22:  {statusId:6,  target:'opponent', chanceIndex:0, turnsIndex:1},
  94:  {statusId:9,  target:'opponent', chanceIndex:0},
  99:  {statusId:10, target:'opponent', chanceIndex:0},
  103: {statusId:11, target:'opponent', chanceIndex:0, stack:true},
  114: {statusId:19, target:'opponent', chanceIndex:0},
  641: {statusId:4,  target:'opponent', chanceIndex:0},
};

// Client paramType 1 (effectInfo) status names by index; '' / 'XX' are unused slots. Mapped to engine ids by name.
export const CLIENT_STATUS_NAMES = ('麻痹|中毒|烧伤||寄生|冻伤|害怕|疲惫|睡眠|石化|混乱|衰弱|山神守护|易燃|狂暴|冰封|流血|XX|XX|瘫痪|失明|抵抗异常|焚烬|诅咒|烈焰诅咒|致命诅咒|虚弱诅咒|感染|束缚|失神|沉默|臣服|凝滞|星赐|星哲|超频|沸涌|砥砺|星赎|神游|空定|狂信|雷解|渐冻|魇昧').split('|');

/** Engine status id for a client status index, or null when the engine does not model that status. */
export function engineStatusFromClient(index) {
  const name = CLIENT_STATUS_NAMES[index];
  if (!name) return null;
  const def = Object.values(STATUS_DEFS).find((d) => d.name === name);
  return def ? def.id : null;
}

/**
 * Duration of a status inflicted without a declared turn count: random 2~3 turns (helper.json group 4002, id 124).
 * Drawn from the battle RNG only at the moment the status is actually applied.
 */
export function rollDefaultStatusTurns(random) {
  return random() < 0.5 ? 2 : 3;
}

function battleRandomOrThrow(random) {
  if (typeof random !== 'function') throw Error('未声明回合数的异常需要战斗随机数');
  return random;
}

export function hasStatusImmunity(fighter) {
  return (fighter?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 48 || e.spec?.op === 'immuneStatus'));
}

/**
 * Generic abnormal-status presence check respecting `RULE_CHANNELS.TREATS_AS_NO_STATUS`
 * (e.g. 4004 荣光之裁 masking generic "是否处于异常状态" checks without affecting specific-status checks).
 */
export function hasAbnormalStatus(fighter, state = null) {
  if (!fighter?.statuses?.length) return false;
  if (queryRuleAny(RULE_CHANNELS.TREATS_AS_NO_STATUS, { fighter, state })) return false;
  return true;
}

export function hasControlImmunity(fighter) {
  return (fighter.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'immuneControl')
    || (fighter.statuses || []).some((s) => s.id === 38); // 凝滞：免疫控制类异常
}

export function hasKuangbao(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 36);
}

export function hasOverclock(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 26);
}

export function hasSubjugated(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 28);
}

export function hasXingci(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 29);
}

export function hasXingzhe(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 33);
}

export function hasXingshu(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 37);
}

export function hasDili(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 31);
}

export function hasLeijie(fighter) {
  return (fighter.statuses || []).some((s) => s.id === 32);
}

function consumeStatusImmunityCharge(fighter, log, statusName, source = null, statusId = null) {
  // 2059 (净世新生): 免疫下 N 次受到的异常状态，每次免疫成功吸取对手 200 点固定体力
  const fx2059 = (fighter.effects || []).find((e) => !e.delay && e.spec?.op === 'immuneStatusDrain' && (e.hits == null || e.hits > 0));
  if (fx2059) {
    if (fx2059.hits != null) {
      fx2059.hits -= 1;
      if (fx2059.hits <= 0) fighter.effects = fighter.effects.filter((e) => e !== fx2059);
    }
    const rawDrain = fx2059.spec.drain ?? 200;
    let drained = 0;
    let gained = 0;
    if (statusDrainHandler) {
      const res = statusDrainHandler(fighter, source, rawDrain, 'fixed', log);
      drained = res?.drained ?? 0;
      gained = res?.gained ?? 0;
    } else {
      if (source && source !== fighter && source.hp > 0 && rawDrain > 0) {
        const extra = Math.max(0, source.traitState?.['resist:extraPct']?.n ?? 0);
        const fixRes = Math.max(0, Math.min(100, (source.resistance?.fixedPct ?? 0) + extra));
        let amt = Math.floor((rawDrain * (100 - fixRes)) / 100);
        if (source.barrier > 0 && amt > 0) {
          const ab = Math.min(source.barrier, amt);
          source.barrier -= ab;
          amt -= ab;
        }
        drained = Math.min(source.hp, Math.max(0, Math.floor(amt)));
        source.hp -= drained;
      }
      if (fighter.hp > 0 && rawDrain > 0) {
        const before = fighter.hp;
        fighter.hp = Math.min(fighter.maxHp, fighter.hp + rawDrain);
        gained = fighter.hp - before;
      }
    }
    log?.(`${fighter.name} 免疫了${statusName}并吸取对手 ${drained} 点体力（恢复 ${gained} 点）`);
    return true;
  }
  const fx = (fighter.effects || []).find((e) => !e.delay && e.spec?.op === 'immuneStatusCharges' && e.spec.left > 0);
  if (fx) {
    if (fx.id === 2098 && fighter.monsterId === 4000 && statusId != null) {
      fighter.traitState ??= {};
      fighter.traitState['wei:entryImmune'] = {k: 'counter', a: 1, l: 1, p: 0, b: 0, e: 0, n: statusId};
    }
    fx.spec.left -= 1;
    if (fx.spec.left <= 0) fighter.effects = fighter.effects.filter((e) => e !== fx);
    log?.(`${fighter.name} 免疫了本次异常状态，${statusName}未生效`);
    return true;
  }
  if (fighter?.traitState?.['sate:imm1']?.a === 1) {
    fighter.traitState['sate:imm1'].a = 0;
    log?.(`${fighter.name} 触发萨特魂印免控，免疫了${statusName}`);
    return true;
  }
  return consumeBlockStatusHits(fighter, log, statusName);
}

function moonNightBlocks(source, target, statusId) {
  if (!source || !target || STATUS_DEFS[statusId]?.restricted) return false;
  return (source.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'moonNight' && e.spec.ownerId === target.monsterId
  );
}

function recordInflictAttempt(source, statusId) {
  if (!source || !Number.isInteger(statusId)) return;
  if (!Array.isArray(source.roundInflictIds)) source.roundInflictIds = [];
  if (!source.roundInflictIds.includes(statusId)) source.roundInflictIds.push(statusId);
}

/** Set by the trait 'statusTurnCap' (traits/primitives.mjs) at entry: statuses attached to this fighter last one round. */
export function isStatusCapped(fighter) {
  return fighter.traitState?.['cap:status']?.a === 1;
}

function reflectsIncomingStatus(fighter, statusId = null) {
  return (fighter.effects || []).some((e) => {
    if (e.delay || (e.turns != null && e.turns <= 0)) return false;
    if (e.reflectStatus) return true;
    if (e.spec?.op === 'immuneReflectExcept' && e.spec.exemptId !== statusId) return true;
    return false;
  });
}

function hasExceptStatusImmunity(fighter, statusId) {
  return (fighter.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'immuneReflectExcept' && e.spec.exemptId !== statusId
  );
}

export function isControlled(fighter) {
  return (fighter.statuses || []).some((s) => STATUS_DEFS[s.id]?.control);
}

export function hasPriorityBlock(fighter, foe = null) {
  return (fighter.statuses || []).some((s) => STATUS_DEFS[s.id]?.blocksPriority)
    || (fighter.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'priorityBlock' && e.spec?.actsOn !== 'foe')
    || (foe?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'priorityBlock' && e.spec?.actsOn === 'foe');
}

export function blocksFifthSkill(fighter) {
  return (fighter.statuses || []).some((s) => STATUS_DEFS[s.id]?.blocksFifth);
}

export function hasSwitchBlockStatus(fighter) {
  return (fighter.statuses || []).some((s) => STATUS_DEFS[s.id]?.blocksSwitch || s.id === 216);
}

export function describeStatus(status) {
  const name = STATUS_DEFS[status.id]?.name || `异常${status.id}`;
  return status.turns == null ? name : `${name}（剩余 ${status.turns} 回合）`;
}

/**
 * Attach a status. `turns` null = not declared by the effect: rolled 2~3 with the battle RNG after immunity / reflect checks.
 * Re-applying the same status replaces its duration (helper.json 4002/126: refreshed to the latest duration).
 */
function effectiveStatusResistPct(fighter, statusId, def, source, miZhouCap = 0) {
  const res = fighter?.resistance;
  if (!res || !def || def.tab === 3) return 0;
  const pPct = res.primary != null ? (res.primaryPct ?? 55) : -1;
  const sPct = res.secondary != null ? (res.secondaryPct ?? 18) : -1;
  const tPct = (res.tertiary != null && res.tertiaryPct != null) ? res.tertiaryPct : -1;
  const destinyShelter = fighter?.traitState?.['xituo:destinyShelter']?.a === 1 || fighter?.traitState?.xituoDestinyShelter === true;
  const oPct = destinyShelter ? 0 : (res.otherPct ?? 0);
  let base = oPct;
  if (res.byStatusId && res.byStatusId[statusId] != null) base = Number(res.byStatusId[statusId]);
  else if (res.primary != null && statusId === res.primary) base = pPct;
  else if (res.secondary != null && statusId === res.secondary) base = sPct;
  else if (res.tertiary != null && statusId === res.tertiary && res.tertiaryPct != null) base = tPct;
  // 4622 希拓 命运庇护：所有 >0 的异常抗性提升至 100%，失去全免抗性
  if (destinyShelter && base > 0) base = 100;
  // 火土之烈岩 (effectDes 553)：己方异常状态抗性的唯一最高项提升至 100%
  if (fighter._huotuActive) {
    if (res.primary != null && statusId === res.primary && pPct > sPct && pPct > oPct) base = 100;
    else if (res.secondary != null && statusId === res.secondary && sPct > pPct && sPct > oPct) base = 100;
  }
  // 秘咒宝石：若对手对此异常状态的抗性不高于 boostPct（5%~25%），则额外忽略 boostPct
  if (miZhouCap > 0 && base <= miZhouCap) base = 0;
  // 4853 梅赫维特 曝：所有不高于 50% 的异常状态抗性减少 20%
  if (fighter?.traitState?.['mhwt:bao']?.a === 1 && base <= 50) base = Math.max(0, base - 20);
  const ignore = source?._activeIgnoreStatusResist ?? 0;
  return Math.max(0, Math.min(100, base - ignore));
}

export function applyStatus(fighter, statusId, turns, log, source, reflected, random, {convert = false, ignoreImmunity = false, activeToxic = false, skipTickRound = null} = {}) {
  let def = STATUS_DEFS[statusId];
  if (!def) throw Error(`未建模异常 ${statusId}`);
  if (!Array.isArray(fighter.statuses)) fighter.statuses = [];
  // 神觉·米斯蒂克 (1878) / 蚩庸之锁 (277) / 格劳恩斯 (3407): 施法侧禁附异常优先拦截，
  // 依 2026.11.13 官方修复 #5 独立于受击方免控且不计入受击方 _statusAttemptedThisRound。
  if (!convert && !reflected && !activeToxic && source && source !== fighter && (source._blockAttackDebuffs || source._blockStatusInflict)) {
    if (source._miZhouResistCap) source._miZhouResistCap = 0;
    log(`${source.name} 本次技能无法附加异常状态，${def.name}未生效`);
    return false;
  }
  if (!convert) fighter._statusAttemptedThisRound = true;
  if (!convert && !reflected && source && source !== fighter) recordInflictAttempt(source, statusId);
  const miZhouCap = !convert && !reflected && source?._miZhouResistCap ? source._miZhouResistCap : 0;
  if (!convert && !reflected && source?._miZhouResistCap) source._miZhouResistCap = 0;
  const bypassImmunity = ignoreImmunity || (!convert && !reflected && source?._shenhunIgnoreStatus === true);
  // Conversions (转化, helper 4002/122 and 130) are not 附加: immunity and reflect do not respond to them.
  if (!convert && !bypassImmunity && !activeToxic && moonNightBlocks(source, fighter, statusId)) {
    log(`${fighter.name} 因没夜之月免疫非限制类异常，${def.name}未生效`);
    return false;
  }
  if (!convert && !bypassImmunity && hasStatusImmunity(fighter)) {
    // 主动毒（颤栗/静电）穿透弹控型免控（如 191/弹控），但仍被无弹控的常规回合免控（48 等）拦截
    const onlyReflectImm = activeToxic && !(fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.id === 48);
    if (!onlyReflectImm) {
      log(`${fighter.name} 免疫异常，${def.name}未生效`);
      return false;
    }
  }
  if (!convert && !bypassImmunity && def.control && hasControlImmunity(fighter)) {
    log(`${fighter.name} 免控生效，${def.name}未生效`);
    return false;
  }
  if (!convert && !bypassImmunity && !activeToxic && def.control && (fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'immuneReflectControl')) {
    if (!reflected && source && source !== fighter) {
      log(`${fighter.name} 免疫并反弹控制类异常${def.name}`);
      applyStatus(source, statusId, turns, log, fighter, true, random, skipTickRound != null ? {skipTickRound} : {});
    } else {
      log(`${fighter.name} 免疫控制类异常，${def.name}未生效`);
    }
    return false;
  }
  if (!convert && !bypassImmunity && !activeToxic && hasExceptStatusImmunity(fighter, statusId)) {
    if (!reflected && source && source !== fighter) {
      log(`${fighter.name} 免疫并反弹${def.name}`);
      applyStatus(source, statusId, turns, log, fighter, true, random, skipTickRound != null ? {skipTickRound} : {});
    } else {
      log(`${fighter.name} 免疫异常，${def.name}未生效`);
    }
    return false;
  }
  if (!bypassImmunity && fighter.traitState?.[`wei:immune:${statusId}`]?.a === 1) return false;
  if (!convert && !bypassImmunity && !activeToxic) {
    const reflCharge = (fighter.effects || []).find((e) => !e.delay && e.spec?.op === 'reflectStatusCharges' && e.spec.left > 0);
    if (reflCharge) {
      reflCharge.spec.left -= 1;
      if (reflCharge.spec.left <= 0) fighter.effects = fighter.effects.filter((e) => e !== reflCharge);
      if (!reflected && source && source !== fighter) {
        log(`${fighter.name} 免疫并反弹${def.name}`);
        applyStatus(source, statusId, turns, log, fighter, true, random, skipTickRound != null ? {skipTickRound} : {});
      } else {
        log(`${fighter.name} 免疫了本次异常状态，${def.name}未生效`);
      }
      return false;
    }
  }
  if (!convert && !bypassImmunity && !activeToxic && consumeStatusImmunityCharge(fighter, log, def.name, source, statusId)) {
    return false;
  }
  if (!convert && !bypassImmunity && !activeToxic && fighter.resistance) {
    const resPct = effectiveStatusResistPct(fighter, statusId, def, source, miZhouCap);
    if (resPct > 0 && battleRandomOrThrow(random)() * 100 < resPct) {
      const heroPrecept = fighter?.traitState?.['wuji:heroPrecept']?.a === 1;
      if (!heroPrecept) {
        if (!Array.isArray(fighter.statuses)) fighter.statuses = [];
        fighter.statuses = fighter.statuses.filter((s) => s.id !== 39);
        fighter.statuses.push({id: 39, turns: 2});
        log(`${fighter.name} 触发异常抗性（${resPct}%），免疫了${def.name}并进入 2 回合抵抗异常`);
      } else {
        log(`${fighter.name} 触发异常抗性（${resPct}%），免疫了${def.name}`);
      }
      if (statusResistObserver) {
        try { statusResistObserver(fighter, resPct); } catch { /* observer must never break a roll */ }
      }
      return false;
    }
  }
  if (!convert && !bypassImmunity && !activeToxic && !reflected && source && source !== fighter && reflectsIncomingStatus(fighter, statusId)) {
    log(`${fighter.name} 免疫并反弹${def.name}`);
    applyStatus(source, statusId, turns, log, fighter, true, random, skipTickRound != null ? {skipTickRound} : {});
    return false;
  }
  // 蓓丽安特 星执/星执者: convert matching (or any) incoming status into 3-turn 星赐 (id 29); 主动毒穿透星执转化
  if (!convert && !activeToxic && statusId !== 29 && fighter._starConvertStatus) {
    const conv = fighter._starConvertStatus;
    if (conv === 'all' || conv === statusId) {
      log(`${fighter.name} 触发星执转化，将${def.name}转化为 3 回合星赐`);
      applyStatus(fighter, 29, 3, log, undefined, false, random, {convert: true});
      return false;
    }
  }
  // Real-time status rewrite hooks (e.g. 3407 九劫之痕/百炼之炎: weak->雷解, foe attached->烧伤)
  if (!convert) {
    const rw = { fighter, source: source ?? null, statusId, def, turns, nextStatusId: null, message: null };
    runRuleHooks(RULE_CHANNELS.STATUS_REWRITE, rw);
    if (rw.nextStatusId != null && rw.nextStatusId !== statusId && STATUS_DEFS[rw.nextStatusId]) {
      if (rw.message) log(rw.message);
      statusId = rw.nextStatusId;
      def = STATUS_DEFS[statusId];
    }
  }
  // Batch 29 r2 (group B): a holder with the 'cap:status' trait mark gets one-round statuses and draws no default roll.
  let duration = !convert && isStatusCapped(fighter) ? 1 : (turns ?? rollDefaultStatusTurns(battleRandomOrThrow(random)));
  if (def.maxTurns != null && duration != null) duration = Math.min(def.maxTurns, duration);
  fighter.statuses = fighter.statuses.filter((s) => s.id !== statusId);
  const entry = skipTickRound != null ? {id: statusId, turns: duration, _skipTickRound: skipTickRound} : {id: statusId, turns: duration};
  fighter.statuses.push(entry);
  log(`${fighter.name} 陷入${describeStatus(entry)}`);
  // 乔列尼德 (2005)：每满足2项，下1次进入衍化类异常状态（冰封/焚烬/诅咒/感染/空定）后结束之（结束照常衍化转化）
  const endEvolve = fighter.traitState?.['qiao:endEvolve'];
  if (endEvolve?.n > 0 && def.tab === 1 && def.control && ['ice', 'ash', 'curse', 'infect', 'kongding'].includes(def.onEnd)) {
    endEvolve.n -= 1;
    fighter.statuses = fighter.statuses.filter((s) => s !== entry);
    log(`${fighter.name} 进入衍化类异常${def.name}后立即结束之`);
    resolveStatusEnd(fighter, entry, {damage: () => 0, random: () => battleRandomOrThrow(random)(), log});
  }
  return true;
}

export function addWeaknessLayer(fighter, log, source, reflected, random, {ignoreImmunity = false} = {}) {
  // 神觉·米斯蒂克 (1878) / 蚩庸之锁 (277) / 格劳恩斯 (3407): 施法侧禁附异常优先拦截，不计入受击方受异常记录
  if (!reflected && source && source !== fighter && (source._blockAttackDebuffs || source._blockStatusInflict)) {
    if (source._miZhouResistCap) source._miZhouResistCap = 0;
    log(`${source.name} 本次技能无法附加异常状态，衰弱未生效`);
    return false;
  }
  fighter._statusAttemptedThisRound = true;
  if (!reflected && source && source !== fighter) recordInflictAttempt(source, 11);
  const miZhouCap = !reflected && source?._miZhouResistCap ? source._miZhouResistCap : 0;
  if (!reflected && source?._miZhouResistCap) source._miZhouResistCap = 0;
  const bypassImmunity = ignoreImmunity || (!reflected && source?._shenhunIgnoreStatus === true);
  if (!bypassImmunity && moonNightBlocks(source, fighter, 11)) {
    log(`${fighter.name} 因没夜之月免疫非限制类异常，衰弱未生效`);
    return false;
  }
  if (!bypassImmunity && hasStatusImmunity(fighter)) {
    log(`${fighter.name} 免疫异常，衰弱未生效`);
    return false;
  }
  if (!bypassImmunity && hasExceptStatusImmunity(fighter, 11)) {
    if (!reflected && source && source !== fighter) {
      log(`${fighter.name} 免疫并反弹衰弱`);
      addWeaknessLayer(source, log, fighter, true, random);
    } else {
      log(`${fighter.name} 免疫异常，衰弱未生效`);
    }
    return false;
  }
  if (!bypassImmunity && consumeStatusImmunityCharge(fighter, log, '衰弱')) {
    return false;
  }
  if (!bypassImmunity && fighter.resistance) {
    const resPct = effectiveStatusResistPct(fighter, 11, STATUS_DEFS[11], source, miZhouCap);
    const rng = typeof random === 'function' ? random : Math.random;
    if (resPct > 0 && rng() * 100 < resPct) {
      const heroPrecept = fighter?.traitState?.['wuji:heroPrecept']?.a === 1;
      if (!heroPrecept) {
        if (!Array.isArray(fighter.statuses)) fighter.statuses = [];
        fighter.statuses = fighter.statuses.filter((s) => s.id !== 39);
        fighter.statuses.push({id: 39, turns: 2});
        log(`${fighter.name} 触发异常抗性（${resPct}%），免疫了衰弱并进入 2 回合抵抗异常`);
      } else {
        log(`${fighter.name} 触发异常抗性（${resPct}%），免疫了衰弱`);
      }
      if (statusResistObserver) {
        try { statusResistObserver(fighter, resPct); } catch { /* observer must never break a roll */ }
      }
      return false;
    }
  }
  if (!bypassImmunity && !reflected && source && source !== fighter && reflectsIncomingStatus(fighter, 11)) {
    log(`${fighter.name} 免疫并反弹衰弱`);
    addWeaknessLayer(source, log, fighter, true, random);
    return false;
  }
  if (!Array.isArray(fighter.statuses)) fighter.statuses = [];
  const existing = fighter.statuses.find((s) => s.id === 11);
  const turns = isStatusCapped(fighter) ? 1 : (existing?.turns || 0) + 1;
  fighter.statuses = fighter.statuses.filter((s) => s.id !== 11);
  fighter.statuses.push({id: 11, turns});
  log(`${fighter.name} 陷入衰弱（剩余 ${turns} 回合）`);
  return true;
}

export function applyStatusResult(fighter, id, turns, log, source, random, options = {}) {
  const existing=fighter.statuses?.find(s=>s.id===id);
  let reflected = false;
  const wrappedLog = (msg) => {
    if (typeof msg === 'string' && msg.includes('免疫并反弹')) reflected = true;
    log?.(msg);
  };
  const applied=applyStatus(fighter,id,turns,wrappedLog,source,false,random,options);
  if (statusAttemptObserver) {
    try { statusAttemptObserver(fighter, id, applied, reflected); } catch { /* observer must never break */ }
  }
  if (reflected) return {processed:true, succeeded:false, reason:'reflected'};
  // A status that is present after the attempt counts as attached (helper.json 4002/127), refresh included.
  return {processed:true,succeeded:applied,
    reason:!applied?'immune':existing?'refreshed':'applied'};
}

export function clearStatus(fighter, statusId, ctx = null, { triggerEnd = false } = {}) {
  if (!fighter.statuses?.length) return false;
  const removed = [];
  const remain = [];
  for (const s of fighter.statuses) {
    if (s.id === statusId) removed.push(s);
    else remain.push(s);
  }
  if (!removed.length) return false;
  fighter.statuses = remain;
  if (triggerEnd) {
    const endCtx = {
      damage: ctx?.damage ?? (() => 0),
      applyPink: ctx?.applyPink,
      random: ctx?.random ?? Math.random,
      log: ctx?.log ?? (() => {}),
      round: ctx?.state?.round ?? ctx?.round,
      skipBindDmg: Boolean(ctx?.skipBindDmg),
    };
    for (const s of removed) resolveStatusEnd(fighter, s, endCtx);
  }
  return true;
}

/**
 * Standard in-battle status clearing primitive (SYS-13).
 * Removes matching statuses and runs `resolveStatusEnd` so evolution/end hooks
 * (e.g., 束缚/冰封/焚烬/诅咒/感染/超频/空定/神游, 4677 statusEndedRound, SE#2577) stay consistent.
 *
 * @param {object} fighter
 * @param {object | null} [ctx=null]
 * @param {{ predicate?: (s: object, def: object | undefined) => boolean, preserveAffiliated?: boolean, triggerEnd?: boolean, skipBindDmg?: boolean }} [options={}]
 * @returns {object[]} Removed status entries.
 */
export function clearStatuses(fighter, ctx = null, options = {}) {
  if (!fighter) return [];
  if (!Array.isArray(fighter.statuses) || fighter.statuses.length === 0) {
    fighter.statuses = [];
    return [];
  }
  const {
    predicate = null,
    preserveAffiliated = false,
    triggerEnd = true,
    evolve = false,
    skipBindDmg = false,
  } = options ?? {};
  const removed = [];
  const remain = [];
  for (const s of fighter.statuses) {
    const def = STATUS_DEFS[s.id];
    const shouldClear = (!preserveAffiliated || def?.tab !== 3) && (!predicate || predicate(s, def));
    if (shouldClear) removed.push(s);
    else remain.push(s);
  }
  if (!removed.length) return [];
  fighter.statuses = remain;
  if (triggerEnd) {
    const endCtx = {
      damage: ctx?.damage ?? (() => 0),
      applyPink: ctx?.applyPink,
      random: ctx?.random ?? Math.random,
      log: ctx?.log ?? (() => {}),
      round: ctx?.state?.round ?? ctx?.round,
      skipEvolution: !evolve,
      skipBindDmg: skipBindDmg || !evolve || Boolean(ctx?.skipBindDmg),
    };
    for (const s of removed) resolveStatusEnd(fighter, s, endCtx);
  }
  return removed;
}

/** Silent reset of statuses (for switch-out / initialization / hard state resets; does NOT fire resolveStatusEnd). */
export function resetStatuses(fighter) {
  if (!fighter) return;
  fighter.statuses = [];
}

/** Ensure `fighter.statuses` is initialized as an Array without clearing existing statuses. */
export function ensureStatuses(fighter) {
  if (!fighter) return [];
  if (!Array.isArray(fighter.statuses)) fighter.statuses = [];
  return fighter.statuses;
}

/** Fallback when the type table has no row. Client fire is this id; do not scatter the literal. */
export const FIRE_TYPE_ID = 3;

/** Fire when the type row's `en` contains `fire`. Missing row falls back to FIRE_TYPE_ID. */
export function isFireTypeId(typeId, types) {
  const type = types?.find((t) => t.id === typeId);
  if (!type) return typeId === FIRE_TYPE_ID;
  const en = type.en;
  if (Array.isArray(en)) return en.includes('fire');
  if (typeof en === 'string') return en.split(/[_\s]/).includes('fire');
  return false;
}

export function isFireMove(move, data) {
  return isFireTypeId(move?.Type, data?.types);
}

export function modifyAccuracyForStatus(fighter, move, accuracy) {
  let value = accuracy;
  const statuses = fighter.statuses || [];
  if ([1, 2].includes(move.Category) && statuses.some((s) => s.id === 10)) value *= 0.2;
  if ([1, 2].includes(move.Category) && statuses.some((s) => s.id === 19)) value *= 0.7;
  return value;
}

export function modifyOutgoingPowerForStatus(fighter, move, power) {
  let value = power;
  const statuses = fighter.statuses || [];
  if ([1, 2].includes(move.Category) && statuses.some((s) => s.id === 3)) value *= 0.5;
  if ([1, 2].includes(move.Category) && statuses.some((s) => s.id === 24)) value *= 0.5;
  return value;
}

export function incomingWeaknessMultiplier(fighter, moveCategory) {
  if (![1, 2].includes(moveCategory)) return 1;
  const weakness = (fighter.statuses || []).find((s) => s.id === 11);
  return weakness ? weaknessTakenMultiplier(weakness.turns) : 1;
}

export function incomingExtraStatusAmpMultipliers(fighter, moveCategory) {
  if (![1, 2].includes(moveCategory)) return [];
  const muls = [];
  if ((fighter.statuses || []).some((s) => s.id === 23)) muls.push(1.5);
  return muls;
}

export function incomingStatusAmpMultipliers(fighter, moveCategory) {
  if (![1, 2].includes(moveCategory)) return [];
  const muls = [];
  const weakMul = incomingWeaknessMultiplier(fighter, moveCategory);
  if (weakMul !== 1) muls.push(weakMul);
  return muls.concat(incomingExtraStatusAmpMultipliers(fighter, moveCategory));
}

export function modifyIncomingAttackForStatus(fighter, amount, moveCategory) {
  let value = amount;
  for (const mul of incomingStatusAmpMultipliers(fighter, moveCategory)) value *= mul;
  return value;
}

/** Blind (18): after normal hit check, may still negate the attack. Returns true if cancelled. */
export function blindCancelsAttack(fighter, move, random, log) {
  if (!(fighter.statuses || []).some((s) => s.id === 18)) return false;
  if (![1, 2].includes(move.Category)) return false;
  if (random() * 100 >= 50) return false;
  if (move.MustHit) log(`${fighter.name} 因失明，必中效果失效且未造成攻击伤害`);
  else log(`${fighter.name} 因失明攻击未命中`);
  return true;
}

/** 失神 (15): status moves may fail. */
export function shishenCancelsStatusMove(fighter, move, random, log) {
  if (move.Category !== 4) return false;
  if (!(fighter.statuses || []).some((s) => s.id === 15)) return false;
  if (random() * 100 >= 50) return false;
  log(`${fighter.name} 因失神，属性技能无效`);
  return true;
}

/** Called when fighter `actor` begins an action: tick DOTs on the other side. */
export function tickStatusesOnOpponentActionStart(holder, opponent, {damage, heal, random, log}) {
  if (!holder.statuses?.length || holder.hp <= 0) return;
  for (const status of [...holder.statuses]) {
    const name = STATUS_DEFS[status.id]?.name || `异常${status.id}`;
    if ([1, 2, 3].includes(status.id)) {
      const lost = damage(holder, holder.maxHp / 8, {channel: 'trueDamage'});
      log(`${holder.name} 因${name}失去 ${lost} 点体力`);
    } else if (status.id === 4) {
      const lost = damage(holder, 80, {channel: 'fixed'});
      log(`${holder.name} 因流血失去 ${lost} 点体力`);
    } else if (status.id === 10) {
      if (random() * 100 < 5) {
        const lost = damage(holder, 50, {channel: 'trueDamage'});
        log(`${holder.name} 因混乱失去 ${lost} 点体力`);
      }
    } else if (status.id === 12) {
      const lost = damage(holder, holder.maxHp / 8, {channel: 'trueDamage'});
      const gained = heal(opponent, lost);
      log(`${holder.name} 因寄生失去 ${lost} 点体力，${opponent.name} 恢复 ${gained} 点`);
    }
  }
}

export function tickStatusesOnRoundEnd(fighters, {damage, heal, applyPink, log}) {
  const anyDeadBeforeEnd = fighters.length > 1 && fighters.some(f => f.hp != null && f.hp <= 0);
  for (const fighter of fighters) {
    if (!fighter.statuses?.length || fighter.hp <= 0) continue;
    for (const status of [...fighter.statuses]) {
      if (status.id === 29) {
        for (const slot of fighter.moves || []) {
          const cap = slot.maxPp ?? 20;
          if (cap > 0 && slot.pp < cap) slot.pp = Math.min(cap, slot.pp + 2);
        }
        log(`${fighter.name} 因星赐在回合结束时全技能恢复 2 点 PP`);
        continue;
      }
      if (status.id === 33 && heal) {
        const g = heal(fighter, Math.floor(fighter.maxHp / 4));
        if (g > 0) log(`${fighter.name} 因星哲在回合结束时恢复 ${g} 点体力`);
        continue;
      }
      if (status.id === 37) {
        let extended = 0;
        for (const s of fighter.statuses || []) {
          if (s.id !== 37 && s.turns != null && !STATUS_DEFS[s.id]?.restricted) {
            s.turns += 1;
            extended += 1;
          }
        }
        if (extended > 0) log(`${fighter.name} 因星赎在回合结束时所有非限制类异常状态回合数 +1`);
        continue;
      }
      if (!STATUS_DEFS[status.id]?.roundEndDot) continue;
      // 沉默粉 / 烈焰诅咒粉（术语一览·十）：end 通用节点若回合数减少则触发 1/8 百分比伤害；宙变之殢冻结异常回合时不触发
      if ((fighter.traitState?.leoZhoubian ?? 0) > 0) continue;
      // 沉默粉（id 25）与烈焰诅咒粉（id 22）：对手在进入回合结束前已 0 血时不触发（时点一览 §7.③ / 实测验证）
      if (anyDeadBeforeEnd && (status.id === 25 || status.id === 22)) continue;
      if (status.id === 25 && fighters.length > 1 && fighters.some(other => other !== fighter && other.hp != null && other.hp <= 0)) continue;
      const name = STATUS_DEFS[status.id].name;
      const raw = fighter.maxHp / 8;
      const amt = applyPink ? applyPink(fighter, raw) : raw;
      const lost = amt > 0 ? damage(fighter, amt, {channel: 'percent'}) : 0;
      log(`${fighter.name} 因${name}在回合结束时失去 ${lost} 点体力`);
    }
  }
}

export function maybeWakeFromSleep(target, move, log) {
  if (![1, 2].includes(move.Category)) return;
  if (!target.statuses?.some((s) => s.id === 8)) return;
  if (clearStatus(target, 8)) log(`${target.name} 的睡眠被攻击解除`);
}

/** 易燃 converts to 烧伤 keeping its remaining turns (helper 4002/130); no RNG draw unless 易燃 had none. */
export function maybeConvertFlammable(target, move, data, log, {random} = {}) {
  const flammable = (target.statuses || []).find((s) => s.id === 19);
  if (!flammable) return;
  if (![1, 2].includes(move.Category)) return;
  if (!isFireMove(move, data)) return;
  clearStatus(target, 19);
  log(`${target.name} 的易燃转化为烧伤`);
  applyStatus(target, 3, flammable.turns, log, undefined, false, random, {convert: true});
}

// 衍化类异常结束转化的弱化（冰封→速-1、焚烬→命中-1、感染→双攻-1）：可叠加且无视对手免弱（术语一览·十）
function dropStage(fighter, key, log) {
  const after = addStage(fighter, key, -1);
  const names = {atk:'攻击', spAtk:'特攻', spd:'速度', accuracy:'命中'};
  log(`${fighter.name} ${names[key] || key}等级变为 ${after}`);
}

function resolveStatusEnd(fighter, status, ctx) {
  const {damage, random, log} = ctx;
  if (fighter.monsterId === 4677 && ctx.round != null) {
    if (!fighter.traitState) fighter.traitState = {};
    fighter.traitState['star:statusEndedRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.round, e: 0};
  }
  const kind = STATUS_DEFS[status.id]?.onEnd;
  if (!kind || ctx?.skipEvolution) {
    log(`${fighter.name} 的${STATUS_DEFS[status.id]?.name || `异常${status.id}`}结束`);
    // Effect 2577 still watches status termination even on cleanse.
    const killAura = (fighter.effects || []).find(
      (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'statusExpireKill' && e.spec.statusId === status.id
    );
    if (killAura && fighter.hp > killAura.spec.targetHp) {
      const drop = fighter.hp - killAura.spec.targetHp;
      damage(fighter, drop);
      log(`${fighter.name} 因${STATUS_DEFS[status.id]?.name || `异常${status.id}`}结束，体力值归 ${killAura.spec.targetHp}`);
    }
    return;
  }
  if (kind === 'infect') {
    log(`${fighter.name} 的感染结束，转化为中毒`);
    applyStatus(fighter, 1, null, log, undefined, false, ctx.random, {convert: true});
    dropStage(fighter, 'atk', log, ctx);
    dropStage(fighter, 'spAtk', log, ctx);
  } else if (kind === 'bind') {
    if (ctx.skipBindDmg) {
      log(`${fighter.name} 的束缚结束`);
    } else {
      const raw = fighter.maxHp / 8;
      const amt = ctx.applyPink ? ctx.applyPink(fighter, raw) : raw;
      const lost = amt > 0 ? damage(fighter, amt, {channel: 'percent'}) : 0;
      log(`${fighter.name} 的束缚结束，受到 ${lost} 点伤害`);
    }
  } else if (kind === 'ice') {
    log(`${fighter.name} 的冰封结束，转化为冻伤`);
    applyStatus(fighter, 2, null, log, undefined, false, ctx.random, {convert: true});
    dropStage(fighter, 'spd', log, ctx);
  } else if (kind === 'ash') {
    log(`${fighter.name} 的焚烬结束，转化为烧伤`);
    applyStatus(fighter, 3, null, log, undefined, false, ctx.random, {convert: true});
    dropStage(fighter, 'accuracy', log, ctx);
  } else if (kind === 'curse') {
    const pick = [22, 23, 24][Math.floor(random() * 3)];
    log(`${fighter.name} 的诅咒结束，转化为${STATUS_DEFS[pick].name}`);
    applyStatus(fighter, pick, null, log, undefined, false, ctx.random, {convert: true});
  } else if (kind === 'overclock') {
    const turns = random() < 0.5 ? 1 : 2;
    log(`${fighter.name} 的超频结束，转化为 ${turns} 回合瘫痪`);
    applyStatus(fighter, 17, turns, log, undefined, false, ctx.random, {convert: true});
  } else if (kind === 'kongding') {
    log(`${fighter.name} 的空定结束，转化为 2 回合沉默`);
    applyStatus(fighter, 25, 2, log, undefined, false, ctx.random, {convert: true});
  } else if (kind === 'shenyou') {
    const turns = random() < 0.5 ? 2 : 3;
    log(`${fighter.name} 的神游结束，转化为 ${turns} 回合失神`);
    applyStatus(fighter, 15, turns, log, undefined, false, ctx.random, {convert: true});
  }
  // Effect 2577: when the watched status ends on the fighter, drop HP to targetHp (0).
  const killAura = (fighter.effects || []).find(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'statusExpireKill' && e.spec.statusId === status.id
  );
  if (killAura && fighter.hp > killAura.spec.targetHp) {
    const drop = fighter.hp - killAura.spec.targetHp;
    damage(fighter, drop);
    log(`${fighter.name} 因${STATUS_DEFS[status.id]?.name || `异常${status.id}`}结束，体力值归 ${killAura.spec.targetHp}`);
  }
}

export function reduceStatusTurns(fighter, amount, ctx) {
  if (!fighter.statuses?.length || !(amount > 0)) return false;
  if ((fighter.traitState?.leoZhoubian ?? 0) > 0) return false;
  const pending = [...fighter.statuses];
  const remain = [];
  const ended = [];
  let reduced = false;
  for (const status of pending) {
    if (status.turns == null) { remain.push(status); continue; }
    reduced = true;
    const turns = status.turns - amount;
    if (turns <= 0) ended.push(status);
    else remain.push({...status, turns});
  }
  fighter.statuses = remain;
  for (const status of ended) resolveStatusEnd(fighter, status, ctx);
  return reduced;
}

export function tickStatusDurations(fighters, ctx) {
  const anyDeadBeforeTick = fighters.length > 1 && fighters.some(f => f.hp != null && f.hp <= 0);
  const endCtx = anyDeadBeforeTick ? {...ctx, skipBindDmg: true} : ctx;
  for (const fighter of fighters) {
    if ((fighter.hp != null && fighter.hp <= 0) || !fighter.statuses?.length) continue;
    if ((fighter.traitState?.leoZhoubian ?? 0) > 0) continue;
    const pending = [...fighter.statuses];
    const remain = [];
    const ended = [];
    for (const status of pending) {
      if (status.turns == null) { remain.push(status); continue; }
      if (status._skipTickRound != null && status._skipTickRound === ctx?.round) {
        const {_skipTickRound, ...rest} = status;
        remain.push(rest);
        continue;
      }
      const turns = status.turns - 1;
      if (turns <= 0) ended.push(status);
      else remain.push({...status, turns});
    }
    fighter.statuses = remain;
    for (const status of ended) resolveStatusEnd(fighter, status, endCtx);
  }
}

// Observer for every probabilistic status-attach roll (万霆神律·雷伊 2146 场下辰律). Set by the engine per step.
let statusChanceObserver = null;
export function setStatusChanceObserver(fn) {
  statusChanceObserver = typeof fn === 'function' ? fn : null;
}

// Observer for successful status-resistance triggers (不灭战魂·盖亚 2147 场下不武). Set by the engine per step.
let statusResistObserver = null;
export function setStatusResistObserver(fn) {
  statusResistObserver = typeof fn === 'function' ? fn : null;
}

// Observer for every status-attach attempt (圣光格劳瑞 2121 麻痹免疫/受麻痹判定). Set by the engine per step.
let statusAttemptObserver = null;
export function setStatusAttemptObserver(fn) {
  statusAttemptObserver = typeof fn === 'function' ? fn : null;
}

/** 无极圣武 亮节 (effectDes 301): held by a fighter that passed 砥砺. */
export function hasLiangjie(fighter) {
  return (fighter?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'liangjie');
}

/**
 * Final chance (0-100) of one probabilistic status-attach effect executed by `attacker`, after gem boosts.
 * 亮节：自身概率不高于 50% 的异常状态附加效果概率下降至 0（秘咒等提升后 > 50% 则不受影响）。
 * Also notifies the status-chance observer with the nominal chance (2146 场下辰律)。
 */
export function finalizeStatusChance(attacker, chance, log) {
  let out = chance;
  if (statusChanceObserver && attacker && chance > 0 && chance < 100) {
    try { statusChanceObserver(attacker, chance); } catch { /* observer must never break a roll */ }
  }
  if (out > 0 && out <= 50 && hasLiangjie(attacker)) {
    log?.(`${attacker.name} 处于亮节，${out}% 的异常状态附加概率下降至 0`);
    out = 0;
  }
  return out;
}

export function consumeStatusChanceBoost(attacker, baseChance, log) {
  const boost = attacker?.nextStatusBoost;
  if (!boost || !(baseChance > boost.minChance)) return finalizeStatusChance(attacker, baseChance, log);
  attacker.nextStatusBoost = null;
  attacker._miZhouResistCap = boost.boostPct;
  const boosted = Math.min(100, baseChance + boost.boostPct);
  log?.(`${attacker.name} 触发秘咒宝石，异常状态附加概率提升 ${boost.boostPct}%（${baseChance}% → ${boosted}%）`);
  return finalizeStatusChance(attacker, boosted, log);
}

export function tryInflictFromEffect(effect, self, target, random, log, onStatusChance = null) {
  const spec = STATUS_INFLICT[effect.id];
  if (!spec) return false;
  const victim = spec.target === 'self' ? self : target;
  let chance = effect.args[spec.chanceIndex];
  if (victim !== self) chance = consumeStatusChanceBoost(self, chance, log);
  if (victim !== self && onStatusChance?.(self, victim, chance)?.blocked) {
    if (self?._miZhouResistCap) self._miZhouResistCap = 0;
    return {processed: true, succeeded: false, reason: 'blocked'};
  }
  if (random() * 100 >= chance) {
    if (victim !== self && self?._miZhouResistCap) self._miZhouResistCap = 0;
    log(`${STATUS_DEFS[spec.statusId].name}未触发`);
    return {processed: true, succeeded: false, reason: 'chance'};
  }
  const source = victim === self ? target : self;
  if (spec.stack && spec.statusId === 11) {
    const succeeded = addWeaknessLayer(victim, log, source);
    const reflected = !succeeded && !hasStatusImmunity(victim) && reflectsIncomingStatus(victim);
    return {processed: true, succeeded, reason: succeeded ? 'applied' : reflected ? 'reflected' : 'immune'};
  }
  const turns = spec.turnsIndex == null ? null : effect.args[spec.turnsIndex];
  return applyStatusResult(victim, spec.statusId, turns, log, source, random);
}

