// Meta Batch 10A Core-4 soul primitives & helpers:
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

registerStayStateKeys([
  'puniElemNullFoe', 'puniXuwu', 'puniAlwaysFirstRound', 'puniSamsaraArmedRound', 'puni1240Charges', 'puni1240Denom',
  'gtBlessAtkHits', 'gtFoeStatusBlockRound', 'gtNextCritRound', 'gtBlessArmedRound',
]);
// #5000 圣灵谱尼 (effectIcon:753)
// #3577 光之惩戒·英卡洛斯 (effectIcon:881)
// #3986 启灵元神 (effectIcon:1246)
// #3739 玛洛迪斯 (effectIcon:1017)
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
  isBenchProtected,
} from '../effects/ops.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function hasTraitOpInList(nodes, op) {
  if (!Array.isArray(nodes)) return false;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.op === op) return true;
    if (Array.isArray(node.then) && hasTraitOpInList(node.then, op)) return true;
    if (Array.isArray(node.else) && hasTraitOpInList(node.else, op)) return true;
    if (Array.isArray(node.actions) && hasTraitOpInList(node.actions, op)) return true;
  }
  return false;
}

function hasTraitOp(fighter, op) {
  return Boolean(fighter && hasTraitOpInList(fighter.traits, op));
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function clearTurnEffectsFallback(fighter) {
  if (!fighter?.effects?.length) return 0;
  const before = fighter.effects.length;
  fighter.effects = fighter.effects.filter(
    e => !(e.kind === 'round' || (e.kind === 'turn' && !e.countBased && e.turns != null && e.origin !== 'trait')),
  );
  return before - fighter.effects.length;
}

function invokeClearTurnEffects(foe, clearFn) {
  if (!foe) return false;
  if (typeof clearFn === 'function') {
    const res = clearFn(foe);
    if (typeof res === 'boolean') return res;
    return (res?.cleared ?? 0) > 0;
  }
  return clearTurnEffectsFallback(foe) > 0;
}

// ==================== 1) #5000 圣灵谱尼 (effectIcon:753) ====================

export function hasPuniSoul(fighter) {
  return hasTraitOp(fighter, 'puniTurnStart');
}

/** 圣洁（boss 有效）：常驻免疫异常状态。 */
export function puniBlocksStatus(fighter) {
  return hasPuniSoul(fighter);
}

/** 圣洁（boss 有效）：常驻免疫能力下降。 */
export function puniBlocksStatDown(fighter) {
  return hasPuniSoul(fighter);
}

/** 永恒（PvP）：本回合是否触发魂印必先。 */
export function puniHasSoulAlwaysFirst(fighter, round) {
  if (!hasPuniSoul(fighter) || round == null) return false;
  return fighter.traitState?.puniAlwaysFirstRound === round;
}

/** 虚无：若持有虚无标记且攻击不无视伤害免疫，消耗标记并阻挡本次攻击红伤（不挡命中效果）。 */
export function puniTryConsumeXuwuBlock(defender, move, _state, log) {
  if (!defender?.traitState || !(defender.traitState.puniXuwu > 0)) return false;
  if (move?.Category != null && ![1, 2].includes(Number(move.Category))) return false;
  if (move?.ignoreDamageImmunity) return false;
  defender.traitState.puniXuwu = 0;
  log?.(`${defender.name} 触发「虚无」，免疫本次攻击伤害`);
  return true;
}

/** 元素：若对手圣谱持有 puniElemNullFoe，消耗之并令 actor 本次技能（攻/属）无效。 */
export function puniConsumeElemNullFoe(actor, opponent, log) {
  if (!opponent?.traitState || !(opponent.traitState.puniElemNullFoe > 0)) return false;
  opponent.traitState.puniElemNullFoe = 0;
  log?.(`${opponent.name}「元素」生效，令 ${actor?.name ?? '对手'} 本次技能无效`);
  return true;
}

/** 圣谱离场时清除在场标记（元素封技、虚无、永恒必先、轮回武装、1240 次数标记；保留 puniSamsaraUsed）。 */
export function puniClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  delete fighter.traitState.puniElemNullFoe;
  delete fighter.traitState.puniXuwu;
  delete fighter.traitState.puniAlwaysFirstRound;
  delete fighter.traitState.puniSamsaraArmedRound;
  delete fighter.traitState.puni1240Charges;
  delete fighter.traitState.puni1240Denom;
}

/** 选招/行动提交后记录轮回 PP 与能力等级快照。 */
export function puniCaptureActionSnapshot(fighter) {
  if (!hasPuniSoul(fighter)) return false;
  const ts = ensureTs(fighter);
  ts.puniPpSnap = (fighter.moves || []).map(m => m?.pp ?? 0);
  ts.puniStageSnap = {...(fighter.stages || {})};
  return true;
}

/**
 * 轮回免死（PvP，每场限触发 1 个回合）：
 * 对手本回合使用技能致死时触发并锁 1 血；同回合内再次致死也保持 1 血。
 */
export function puniTrySamsaraSurvive(fighter, state, foeActedThisRound, log) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !hasPuniSoul(fighter)) return false;
  const ts = ensureTs(fighter);
  const round = state?.round ?? 0;
  if (ts.puniSamsaraArmedRound === round) {
    fighter.hp = 1;
    log?.(`${fighter.name}「轮回」本回合持续生效，保留 1 点体力`);
    return true;
  }
  if (!ts.puniSamsaraUsed && foeActedThisRound) {
    ts.puniSamsaraUsed = true;
    ts.puniSamsaraArmedRound = round;
    fighter.hp = 1;
    log?.(`${fighter.name} 触发「轮回」，保留 1 点体力，回合结束后恢复状态`);
    return true;
  }
  return false;
}

/** 轮回回合末结算：强制重置体力（无视封回血）、还原 PP 与能力等级快照。 */
export function puniResolveSamsaraTurnEnd(fighter, state, log) {
  if (!fighter?.traitState) return false;
  const ts = fighter.traitState;
  const round = state?.round ?? 0;
  if (ts.puniSamsaraArmedRound !== round) return false;
  delete ts.puniSamsaraArmedRound;

  const snapHp = ts.puniHpSnap ?? fighter.maxHp;
  fighter.hp = Math.min(fighter.maxHp, Math.max(0, snapHp));
  if (Array.isArray(ts.puniPpSnap) && Array.isArray(fighter.moves)) {
    for (let i = 0; i < Math.min(ts.puniPpSnap.length, fighter.moves.length); i++) {
      if (fighter.moves[i]) fighter.moves[i].pp = ts.puniPpSnap[i];
    }
  }
  if (ts.puniStageSnap && typeof ts.puniStageSnap === 'object') {
    fighter.stages = {...ts.puniStageSnap};
  }
  log?.(`${fighter.name}「轮回」结算：恢复至本回合初始体力（${fighter.hp}/${fighter.maxHp}）、PP 与能力等级`);
  return true;
}

// ==================== 2) #3577 光之惩戒·英卡洛斯 (effectIcon:881) ====================

export function hasGuangtangSoul(fighter) {
  return hasTraitOp(fighter, 'guangtangPriority');
}

/** 常驻免疫能力下降（PvP）。 */
export function guangtangBlocksStatDown(fighter, state = null) {
  return (state?.boss ?? 0) === 0 && hasGuangtangSoul(fighter);
}

/** 攻击克制倍数下限为 2（PvP）。 */
export function guangtangMinTypeMultiplier(attacker, state) {
  if ((state?.boss ?? 0) !== 0 || !hasGuangtangSoul(attacker)) return null;
  return 2;
}

/** 圣光庇佑免死（PvP，仅战斗阶段有效，每场 1 次，触发当回合内多次致死均锁 1 血）。 */
export function guangtangTryHolyBlessingSurvive(fighter, state, inBattlePhase, log) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !inBattlePhase || !hasGuangtangSoul(fighter)) return false;
  const ts = ensureTs(fighter);
  const round = state?.round ?? 0;
  if (ts.gtBlessArmedRound === round) {
    fighter.hp = 1;
    log?.(`${fighter.name} 圣光庇佑本回合持续生效，保留 1 点体力`);
    return true;
  }
  if (!ts.gtBlessUsed) {
    ts.gtBlessUsed = true;
    ts.gtBlessArmedRound = round;
    fighter.hp = 1;
    log?.(`${fighter.name} 触发圣光庇佑，受致命伤害保留 1 点体力`);
    return true;
  }
  return false;
}

/** 对手（光螳螂）上回合 >280 红伤令己方本回合属性技能无效。 */
export function guangtangFoeStatusBlocked(_actor, opponent, state) {
  if (!opponent?.traitState || state?.round == null) return false;
  return opponent.traitState.gtFoeStatusBlockRound === state.round;
}

/** 光螳螂上回合 <280 红伤令本回合攻击必定致命一击。 */
export function guangtangHasNextCrit(attacker, state) {
  if (!attacker?.traitState || state?.round == null) return false;
  return attacker.traitState.gtNextCritRound === state.round;
}

/** 离场清除光螳螂在场增益与封属标记。 */
export function guangtangClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  delete fighter.traitState.gtBlessAtkHits;
  delete fighter.traitState.gtFoeStatusBlockRound;
  delete fighter.traitState.gtNextCritRound;
  delete fighter.traitState.gtBlessArmedRound;
}

// ==================== 3) #3986 启灵元神 (effectIcon:1246) ====================

export function isQilingFighter(f) {
  return Boolean(
    f && (
      hasTraitOp(f, 'qilingTurnStart')
      || hasTraitOp(f, 'qilingBattleStart')
      || hasTraitOp(f, 'qilingOnEntry')
      || (f.monsterId === 3986 && (f.soul?.id === 'effectIcon:1246' || f.traits?.length > 0))
    ),
  );
}

function findTeamQiling(state, side) {
  if (!state || (side !== 0 && side !== 1)) return null;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  // 正常阵亡仍保留神印/神谕（仅排除已消逝）
  return list.find(m => m && !m.vanished && isQilingFighter(m)) ?? null;
}

/** 神启（高半血）：免疫异常状态。 */
export function qilingBlocksStatus(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? 0;
  return fighter.traitState.qilingShenqiImmuneRound === round;
}

/** 神启（高半血）：免疫能力下降。 */
export function qilingBlocksStatDown(fighter, state) {
  return qilingBlocksStatus(fighter, state);
}

/** 神照（开战时双方团队扫描，含后台启灵；防重，兼容 1v1 启灵自己首发）。 */
export function qilingApplyInitialShields(state, log) {
  if (!state) return false;
  let any = false;
  for (let side = 0; side < 2; side++) {
    const qiling = findTeamQiling(state, side);
    if (!qiling) continue;
    const ts = ensureTs(qiling);
    if (ts.qilingShenzhaoApplied) continue;
    const lead = state.fighters?.[side] ?? state.teams?.[side]?.[state.active?.[side] ?? 0];
    if (!lead || lead.hp <= 0) continue;
    ts.qilingShenzhaoApplied = true;
    const amt = Math.floor(qiling.maxHp * 0.3);
    if (amt > 0) {
      lead.shield = (lead.shield ?? 0) + amt;
      log?.(`${qiling.name} 触发「神照」，为己方首发 ${lead.name} 附加 ${amt} 点护盾`);
      any = true;
    }
  }
  return any;
}

/** 神印：对手主动切换精灵登场时，若己方队伍中存在启灵元神（正常阵亡仍保留）且己方当前有精灵在场，叠加 1 层神印（上限 3）。 */
export function qilingOnFoeVoluntarySwitch(state, foeSide, newActive, log) {
  if (!state || (foeSide !== 0 && foeSide !== 1) || !newActive || newActive.hp <= 0) return false;
  const qilingSide = 1 - foeSide;
  const qiling = findTeamQiling(state, qilingSide);
  if (!qiling) return false;
  const allyActive = state.fighters?.[qilingSide];
  if (!allyActive || allyActive.hp <= 0) return false;

  const ts = ensureTs(newActive);
  const next = Math.min(3, (ts.qilingSacredMarks ?? 0) + 1);
  ts.qilingSacredMarks = next;
  ts.qilingMarkPendingRound = state.round ?? 0;
  log?.(`${qiling.name}「神印」生效，${newActive.name} 获得 1 层神印（当前 ${next}/3 层）`);
  return true;
}

/** 神印战斗阶段结束结算：本回合主动切入并带神印的精灵承受启灵最大体力 1/8 / 1/6 / 1/4 真实伤害。 */
export function qilingTriggerSacredMarkBattleEnd(state, log, damageFn = null) {
  if (!state) return false;
  const round = state.round ?? 0;
  let fired = false;
  for (let side = 0; side < 2; side++) {
    const f = state.fighters?.[side];
    if (!f || f.hp <= 0 || !f.traitState) continue;
    if (f.traitState.qilingMarkPendingRound !== round) continue;
    delete f.traitState.qilingMarkPendingRound;

    const layers = qilingSacredMarkLayers(f);
    if (layers <= 0) continue;
    const qiling = findTeamQiling(state, 1 - side);
    if (!qiling) continue;

    const denom = layers === 1 ? 8 : layers === 2 ? 6 : 4;
    const raw = Math.floor(qiling.maxHp / denom);
    if (raw <= 0) continue;

    let dealt = 0;
    if (typeof damageFn === 'function') {
      dealt = damageFn(f, raw, {channel: 'trueDamage', source: qiling});
    } else {
      dealt = Math.min(f.hp, raw);
      f.hp = Math.max(0, f.hp - dealt);
    }
    log?.(`${f.name} 触发 ${layers} 层「神印」，受到 ${dealt} 点真实伤害`);
    fired = true;
  }
  return fired;
}

/** 神谕（PvP）：己方队伍有启灵元神（正常阵亡仍保留）时，后台体力低于 1/2 的队友免疫后台削减体力。 */
export function qilingIsBenchHpProtected(state, side, benchFighter) {
  if (!state || (state.boss ?? 0) !== 0 || (side !== 0 && side !== 1) || !benchFighter) return false;
  if (!findTeamQiling(state, side)) return false;
  return benchFighter.hp < benchFighter.maxHp / 2;
}

/** 神殇：检查 side 方 slotIdx 号精灵当前是否处于被放逐状态。 */
export function qilingIsBanished(state, side, slotIdx) {
  const list = state?.qilingBanished?.[side];
  if (!list) return false;
  if (list instanceof Set) return list.has(slotIdx);
  if (Array.isArray(list)) return list.includes(slotIdx);
  return false;
}

/** 启灵元神下场或阵亡时立刻清空对对手的放逐标记。 */
export function qilingClearBanishOnLeave(state, qilingSide) {
  if (!state?.qilingBanished || (qilingSide !== 0 && qilingSide !== 1)) return;
  const foeSide = 1 - qilingSide;
  if (state.qilingBanished[foeSide] instanceof Set) state.qilingBanished[foeSide].clear();
  else state.qilingBanished[foeSide] = [];
}

/** 返回精灵当前持有的神印层数（0..3）。 */
export function qilingSacredMarkLayers(fighter) {
  return Math.max(0, Math.min(3, fighter?.traitState?.qilingSacredMarks ?? 0));
}

/** 返回对手当前被放逐且存活的后台精灵对象数组（供技能 1534 使用）。 */
export function qilingBanishedEnemies(state, foeSide) {
  if (!state || (foeSide !== 0 && foeSide !== 1)) return [];
  const list = state.qilingBanished?.[foeSide];
  const team = state.teams?.[foeSide];
  if (!list || !Array.isArray(team)) return [];
  const items = list instanceof Set ? [...list] : Array.isArray(list) ? list : [];
  const act = state.active?.[foeSide];
  const activeObj = state.fighters?.[foeSide];
  const out = [];
  for (const item of items) {
    if (Number.isInteger(item)) {
      if (item === act) continue;
      const m = team[item];
      if (m && m.hp > 0 && !m.vanished && m !== activeObj) out.push(m);
    } else if (item && typeof item === 'object') {
      if (item.hp > 0 && !item.vanished && item !== activeObj) out.push(item);
    }
  }
  return out;
}

// ==================== 4) #3739 玛洛迪斯 (effectIcon:1017) ====================

export function isMaluodisiFighter(f) {
  return Boolean(
    f && (
      hasTraitOp(f, 'maluodisiOnEntry')
      || hasTraitOp(f, 'maluodisiAfterSkill')
      || (f.monsterId === 3739 && (f.soul?.id === 'effectIcon:1017' || f.traits?.length > 0))
    ),
  );
}

function hasTreeSeaMove(fighter, data = null) {
  const moves = fighter?.moves || [];
  for (const sl of moves) {
    if (!sl) continue;
    const mid = sl.id ?? sl.ID ?? sl.move?.ID;
    if (mid === 29211) return true;
    const se = sl.move?.SideEffect
      ?? sl.SideEffect
      ?? (data?.moves && mid != null ? data.moves.find(m => m.ID === mid)?.SideEffect : null);
    if (Array.isArray(se) && se.includes(2190)) return true;
  }
  return false;
}

function resolveTreeSeaOwner(state, allySide, entry) {
  const team = Array.isArray(state?.teams?.[allySide]) ? state.teams[allySide] : [state?.fighters?.[allySide]];
  if (entry?.ownerId != null) {
    const byId = team.find(m => m && m.monsterId === entry.ownerId);
    if (byId) return byId;
  }
  const bySoul = team.find(m => m && isMaluodisiFighter(m));
  if (bySoul) return bySoul;
  if (entry?.owner) return entry.owner;
  return null;
}

/** 有效最大体力 = 基础 maxHp + 临时体力上限 tempMaxHp。 */
export function effectiveMaxHpOf(fighter) {
  return (fighter?.maxHp || 0) + (fighter?.tempMaxHp || 0);
}

/** 玛洛迪斯上回合技能伤害 <300 令本回合攻击必定致命一击。 */
export function maluodisiHasNextCrit(attacker, state) {
  if (!attacker?.traitState || state?.round == null) return false;
  return attacker.traitState.maluoNextCritRound === state.round;
}

/**
 * 玛洛迪斯阵亡重生判定（每场限判定 1 次）：
 * 50% 重生（满血含临时上限、满 PP、清对手强化与回合类效果）；
 * 50% 未重生则给对手当前在场精灵挂 3 回合属性技能无效（当回合 + 下 2 回合）。
 */
export function maluodisiTryRebirth(fighter, foe, state, rng, log, clearTurnEffectsFn = null) {
  if (!fighter || !isMaluodisiFighter(fighter)) return false;
  const ts = ensureTs(fighter);
  if (ts.maluoRebirthChecked) return false;
  ts.maluoRebirthChecked = true;

  const randomFn = typeof rng === 'function' ? rng : Math.random;
  if (randomFn() < 0.5) {
    fighter.hp = effectiveMaxHpOf(fighter);
    for (const sl of fighter.moves || []) {
      if (sl && sl.maxPp != null) sl.pp = sl.maxPp;
    }
    if (foe && foe.hp > 0) {
      clearStageSign(foe, 'up');
      invokeClearTurnEffects(foe, clearTurnEffectsFn);
    }
    log?.(`${fighter.name} 魂印触发重生！恢复全部体力（${fighter.hp}）与全部技能 PP，并消除 ${foe?.name ?? '对手'} 能力提升与回合类效果`);
    return true;
  }

  if (foe && foe.hp > 0) {
    if (!Array.isArray(foe.effects)) foe.effects = [];
    foe.effects = foe.effects.filter(e => !(e.id === 1017 && e.spec?.op === 'blockStatus'));
    foe.effects.push({
      id: 1017,
      kind: 'turn',
      turns: 3,
      hits: null,
      shield: null,
      bind: 'foe',
      spec: {op: 'blockStatus', chance: 100},
    });
    log?.(`${fighter.name} 魂印未触发重生，令 ${foe.name} 3 回合内属性技能无效`);
  }
  return false;
}

/** 无尽树海：己方受到真实伤害时实时消除对手回合类效果与能力提升状态。 */
export function maluodisiTreeSeaOnAllyTrueDmg(state, allySide, foe, clearTurnEffectsFn, log) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active || !foe || foe.hp <= 0) return false;
  const clearedRound = invokeClearTurnEffects(foe, clearTurnEffectsFn);
  const clearedUp = clearStageSign(foe, 'up');
  if (clearedRound || clearedUp) {
    log?.(`无尽树海感应己方受到真实伤害，实时消除 ${foe.name} 的回合类效果与能力提升状态`);
  }
  return clearedRound || clearedUp;
}

/**
 * 无尽树海：对手使用技能时
 * 1) 若技能威力 > 0 且玛洛迪斯存活：玛洛迪斯受到等同技能威力的真实伤害
 *    （场下受后台免伤保护且致死锁 1 血；在场实扣 > 0 联动触发树海真伤消回合消强）。
 * 2) 触发 floor(tempMaxHp / 210) 次苍茫之森（对手特防 -2、速度 -1，尊重免弱）。
 */
export function maluodisiTreeSeaOnFoeSkill(state, allySide, foeMove, foe, ctxHelpers = {}) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner) return false;

  const log = ctxHelpers?.log;
  const clearFn = ctxHelpers?.clearTurnEffects ?? ctxHelpers?.clearRound;
  const power = Math.floor(foeMove?.Power || 0);

  if (power > 0 && owner.hp > 0) {
    const allyActive = state.fighters?.[allySide];
    const isOnField = owner === allyActive;
    if (!isOnField) {
      if (isBenchProtected(state, allySide) || qilingIsBenchHpProtected(state, allySide, owner)) {
        log?.(`后台保护生效，阻止了无尽树海对场下 ${owner.name} 的真实伤害`);
      } else if (owner.hp > 1) {
        const dealt = Math.min(owner.hp - 1, power);
        owner.hp -= dealt;
        log?.(`无尽树海：对手使用威力 ${power} 的技能，场下 ${owner.name} 受到 ${dealt} 点真实伤害（剩余 ${owner.hp}）`);
      }
    } else {
      let dealt = 0;
      if (typeof ctxHelpers?.damage === 'function') {
        dealt = ctxHelpers.damage(owner, power, {channel: 'trueDamage', source: foe});
      } else {
        dealt = Math.min(owner.hp, power);
        owner.hp = Math.max(0, owner.hp - dealt);
      }
      log?.(`无尽树海：对手使用威力 ${power} 的技能，${owner.name} 受到 ${dealt} 点真实伤害`);
      if (dealt > 0 && foe && foe.hp > 0) {
        maluodisiTreeSeaOnAllyTrueDmg(state, allySide, foe, clearFn, log);
      }
    }
  }

  const n = Math.floor((owner.tempMaxHp || 0) / 210);
  if (n > 0 && foe && foe.hp > 0) {
    const blocked = ctxHelpers?.blocksStatDown?.(foe)
      || (typeof ctxHelpers?.canStage === 'function' && !ctxHelpers.canStage(foe, -1));
    if (blocked) {
      log?.(`${foe.name} 免疫能力下降，苍茫之森未生效`);
    } else {
      for (let i = 0; i < n; i++) {
        addStage(foe, 'spDef', -2);
        addStage(foe, 'spd', -1);
      }
      log?.(`无尽树海触发 ${n} 次「苍茫之森」，${foe.name} 特防 -${2 * n}、速度 -${n}`);
    }
  }
  return true;
}

/**
 * 无尽树海回合末结算：
 * 1) 玛洛迪斯在场且存活：恢复自身全部技能 2 点 PP。
 * 2) 触发 floor(tempMaxHp / 210) 次灵魂指引：己方在场回 100~200 血、对手受 100~200 固伤。
 */
export function maluodisiTreeSeaTurnEnd(state, allySide, allyActive, foe, ctxHelpers = {}) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner) return false;

  const log = ctxHelpers?.log;
  const rng = ctxHelpers?.random ?? Math.random;

  if (owner === allyActive && owner.hp > 0) {
    for (const sl of owner.moves || []) {
      if (!sl) continue;
      const cap = sl.maxPp ?? sl.pp;
      if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 2);
    }
    log?.(`无尽树海回合末：${owner.name} 全部技能 PP 恢复 2 点`);
  }

  const n = Math.floor((owner.tempMaxHp || 0) / 210);
  for (let i = 0; i < n; i++) {
    if (allyActive && allyActive.hp > 0) {
      const healAmt = 100 + Math.floor(rng() * 101);
      let gained = 0;
      if (typeof ctxHelpers?.heal === 'function') {
        gained = ctxHelpers.heal(allyActive, healAmt);
      } else {
        const cap = effectiveMaxHpOf(allyActive);
        const before = allyActive.hp;
        allyActive.hp = Math.min(cap, allyActive.hp + healAmt);
        gained = allyActive.hp - before;
      }
      log?.(`无尽树海「灵魂指引」第 ${i + 1}/${n} 次：${allyActive.name} 恢复 ${gained} 点体力`);
    }
    if (foe && foe.hp > 0) {
      const dmgAmt = 100 + Math.floor(rng() * 101);
      let dealt = 0;
      if (typeof ctxHelpers?.damage === 'function' && typeof ctxHelpers?.applyPink === 'function') {
        const dCtx = {...ctxHelpers, state, self: allyActive ?? owner, target: foe, foe, side: allySide};
        dealt = applyChanneledDamage(dCtx, foe, dmgAmt, 'fixed');
      } else if (typeof ctxHelpers?.damage === 'function') {
        dealt = ctxHelpers.damage(foe, dmgAmt, {channel: 'fixed', source: allyActive ?? owner});
      } else {
        dealt = Math.min(foe.hp, dmgAmt);
        foe.hp = Math.max(0, foe.hp - dealt);
      }
      log?.(`无尽树海「灵魂指引」第 ${i + 1}/${n} 次：对 ${foe.name} 造成 ${dealt} 点固定伤害`);
    }
  }
  return true;
}

/** 回合结束后检查树海维持条件：若玛洛迪斯阵亡或临时体力上限中已无体力值（hp <= maxHp），树海消失并移除 2190 临时上限。 */
export function maluodisiTreeSeaAfterTurnEnd(state, allySide, log) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner || owner.hp <= 0 || owner.hp <= owner.maxHp) {
    ts.active = false;
    state.treeSea[allySide] = null;
    if (owner) {
      const delta = owner.traitState?.maluo2190TempMaxHp ?? 0;
      if (delta > 0) {
        owner.tempMaxHp = Math.max(0, (owner.tempMaxHp || 0) - delta);
        delete owner.traitState.maluo2190TempMaxHp;
      }
      const cap = effectiveMaxHpOf(owner);
      if (owner.hp > cap) owner.hp = cap;
      log?.(`${owner.name} 临时体力上限已空，「无尽树海」消失（移除临时体力上限 ${delta}）`);
    }
    return true;
  }
  return false;
}

// ==================== META_B10A_PRIMITIVES ====================

export const META_B10A_PRIMITIVES = {
  // ---------- #5000 圣灵谱尼 ----------
  puniOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || ctx.approx) return false;
      const clearFn = ctx.clearTurnEffects ?? ctx.clearRound;
      if (typeof clearFn !== 'function') return false;
      const cleared = invokeClearTurnEffects(foe, clearFn);
      if (!cleared) return false;
      ensureTs(self).puniElemNullFoe = 1;
      ctx.log?.(`${self.name} 登场触发「元素」，消除 ${foe.name} 回合类效果，令对手下 1 次技能无效`);
      return true;
    },
  },

  puniTurnStart: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      const ts = ensureTs(self);
      const round = ctx.state?.round ?? 0;

      // 轮回回合初 HP 快照
      ts.puniHpSnap = self.hp;
      delete ts.puniSamsaraArmedRound;

      // 永恒（PvP）：体力高于对手当回合必先
      if ((ctx.state?.boss ?? 0) === 0) {
        if (foe && self.hp > foe.hp) {
          ts.puniAlwaysFirstRound = round;
          ctx.log?.(`${self.name} 触发「永恒」，体力高于对手，当回合必定先手`);
        } else if (ts.puniAlwaysFirstRound === round) {
          delete ts.puniAlwaysFirstRound;
        }
      }
      return true;
    },
  },

  puniOnDamaged: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      if (!((ctx.dealt ?? 0) > 0)) return false;
      ensureTs(self).puniXuwu = 1;
      ctx.log?.(`${self.name} 触发「虚无」，免疫下 1 次攻击伤害`);
      return true;
    },
  },

  puniBattlePhaseEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || self.hp <= 0 || ctx.approx) return false;

      // 1. 先能量：按已损体力 50% 附加百分比伤害
      if (foe && foe.hp > 0 && self.hp < self.maxHp) {
        const lost = self.maxHp - self.hp;
        const pctDmg = Math.floor(lost * 0.5);
        if (pctDmg > 0) {
          const dealt = applyChanneledDamage(ctx, foe, pctDmg, 'percent');
          ctx.log?.(`${self.name} 触发「能量」，对 ${foe.name} 附加 ${dealt} 点百分比伤害`);
        }
      }

      // 2. 后生命：回复 1/4 最大体力 + 无放回随机最多 2 个未满 PP 技能各 +1 PP
      const healAmt = Math.floor(self.maxHp / 4);
      const gained = typeof ctx.heal === 'function'
        ? ctx.heal(self, healAmt)
        : (() => {
            const before = self.hp;
            self.hp = Math.min(self.maxHp, self.hp + healAmt);
            return self.hp - before;
          })();
      const needPp = (self.moves || []).filter(m => m && m.maxPp != null && m.pp < m.maxPp);
      const picked = sampleWithoutReplacement(needPp, 2, ctx.random ?? Math.random);
      for (const sl of picked) {
        sl.pp = Math.min(sl.maxPp, sl.pp + 1);
      }
      const ppMsg = picked.length > 0 ? `，并恢复 ${picked.length} 项技能各 1 点 PP` : '';
      ctx.log?.(`${self.name} 触发「生命」，恢复 ${gained} 点体力${ppMsg}`);
      return true;
    },
  },

  // ---------- #3577 光之惩戒·英卡洛斯 ----------
  guangtangPriority: {
    apply(_node, ctx) {
      if (!ctx.self) return false;
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
      if (typeof ctx.priority === 'number') ctx.priority += 1;
      return true;
    },
  },

  guangtangModifyOutgoing: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
      if ((self.traitState?.gtBlessAtkHits ?? 0) > 0) {
        applyOutgoingAmp(ctx, 150);
        if (!ctx.approx) ctx.log?.(`${self.name} 圣光庇佑生效，本次攻击伤害提升 150%`);
        return true;
      }
      return false;
    },
  },

  guangtangAfterSkill: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || ctx.approx) return false;
      if (![1, 2].includes(Number(ctx.move?.Category))) return false;

      const ts = ensureTs(self);
      let consumedBless = false;
      if ((ts.gtBlessAtkHits ?? 0) > 0) {
        ts.gtBlessAtkHits = Math.max(0, ts.gtBlessAtkHits - 1);
        consumedBless = true;
      }

      if (self.hp <= 0) return consumedBless;
      const dealt = ctx.dealt ?? 0;
      const round = ctx.state?.round ?? 0;

      if (dealt > 280) {
        if (foe && foe.hp > 0) {
          const amt = Math.floor(foe.maxHp / 3);
          if (amt > 0) {
            const n = applyChanneledDamage(ctx, foe, amt, 'percent');
            ctx.log?.(`${self.name} 攻击伤害高于 280，对 ${foe.name} 附加 ${n} 点百分比伤害`);
          }
        }
        ts.gtFoeStatusBlockRound = round + 1;
        ctx.log?.(`${self.name} 令对手下回合属性技能无效`);
        return true;
      }

      if (dealt < 280) {
        if (foe && foe.hp > 0) {
          const amt = Math.floor(foe.maxHp / 3);
          if (amt > 0) {
            const removed = applyChanneledDamage(ctx, foe, amt, 'percent');
            const gained = typeof ctx.heal === 'function'
              ? ctx.heal(self, amt)
              : (() => {
                  const before = self.hp;
                  self.hp = Math.min(self.maxHp, self.hp + amt);
                  return self.hp - before;
                })();
            ctx.log?.(`${self.name} 攻击伤害低于 280，吸取 ${foe.name} ${removed} 点体力（恢复 ${gained} 点）`);
          }
        }
        ts.gtNextCritRound = round + 1;
        ctx.log?.(`${self.name} 下回合攻击必定致命一击`);
        return true;
      }

      return consumedBless;
    },
  },

  guangtangBattlePhaseEnd: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      const ts = self.traitState;
      const round = ctx.state?.round ?? 0;
      if (ts?.gtBlessArmedRound === round) {
        self.statuses = [];
        ts.gtBlessAtkHits = 3;
        delete ts.gtBlessArmedRound;
        ctx.log?.(`${self.name} 圣光庇佑战阶结束结算：解除自身全部异常状态，下 3 次攻击伤害提升 150%`);
        return true;
      }
      return false;
    },
  },

  // ---------- #3986 启灵元神 ----------
  qilingBattleStart: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || ctx.approx) return false;
      const ts = ensureTs(self);
      if (ts.qilingShenzhaoApplied) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
      const lead = (side === 0 || side === 1) ? (ctx.state?.fighters?.[side] ?? self) : self;
      if (!lead || lead.hp <= 0) return false;

      ts.qilingShenzhaoApplied = true;
      const amt = Math.floor(self.maxHp * 0.3);
      if (amt > 0) {
        if (typeof ctx.addShield === 'function') ctx.addShield(lead, amt);
        else lead.shield = (lead.shield ?? 0) + amt;
        ctx.log?.(`${self.name} 触发「神照」，为己方首发 ${lead.name} 附加 ${amt} 点护盾`);
      }
      return true;
    },
  },

  qilingOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      if (self.hp > self.maxHp / 2) {
        ensureTs(self).qilingShenqiImmuneRound = ctx.state?.round ?? 0;
        ctx.log?.(`${self.name} 登场触发「神启」（体力高于 1/2），当回合免疫异常状态与能力下降`);
        return true;
      }
      return false;
    },
  },

  qilingTurnStart: {
    apply(_node, ctx) {
      const self = ctx.self;
      const state = ctx.state;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      const round = state?.round ?? 0;
      const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
      const foeSide = side === 0 ? 1 : side === 1 ? 0 : -1;

      // 1. 神殇（PvP）：放逐对手后台存活精灵
      if ((state?.boss ?? 0) === 0 && foeSide >= 0 && Array.isArray(state?.teams?.[foeSide])) {
        if (!state.qilingBanished) state.qilingBanished = [[], []];
        state.qilingBanished[foeSide] = [];

        const team = state.teams[foeSide];
        const foeAct = state.active?.[foeSide] ?? team.indexOf(state.fighters?.[foeSide]);
        let aliveCount = 0;
        const benchAliveIndices = [];
        for (let idx = 0; idx < team.length; idx++) {
          const m = team[idx];
          if (m && m.hp > 0 && !m.vanished) {
            aliveCount += 1;
            if (idx !== foeAct) benchAliveIndices.push(idx);
          }
        }
        const cap = Math.max(0, aliveCount - 2);
        if (cap > 0 && benchAliveIndices.length > 0) {
          const rng = ctx.random ?? Math.random;
          const want = aliveCount >= 5 ? (1 + Math.floor(rng() * 3)) : (1 + Math.floor(rng() * 2));
          const k = Math.min(cap, want, benchAliveIndices.length);
          const picked = sampleWithoutReplacement(benchAliveIndices, k, rng);
          state.qilingBanished[foeSide] = picked;
          const names = picked.map(idx => team[idx]?.name ?? `#${idx}`).join('、');
          ctx.log?.(`${self.name} 触发「神殇」，放逐对手后台精灵：${names}`);
        }
      }

      // 2. 神启（boss 有效）：高于 1/2 免控免弱；低于 1/2 重置 30% 神启盾（不自叠，保留神照盾）；等于 1/2 均不触发
      const ts = ensureTs(self);
      if (self.hp > self.maxHp / 2) {
        ts.qilingShenqiImmuneRound = round;
        ctx.log?.(`${self.name} 触发「神启」（体力高于 1/2），当回合免疫异常状态与能力下降`);
      } else if (self.hp < self.maxHp / 2) {
        if (ts.qilingShenqiImmuneRound === round) delete ts.qilingShenqiImmuneRound;
        const sq = Math.floor(self.maxHp * 0.3);
        if (sq > 0) {
          const cur = self.shield ?? 0;
          const prevSq = Math.min(cur, ts.qilingShenqiShield ?? 0);
          const other = Math.max(0, cur - prevSq);
          const targetShield = other + sq;
          const delta = targetShield - cur;
          if (delta > 0) {
            if (typeof ctx.addShield === 'function') ctx.addShield(self, delta);
            else self.shield = targetShield;
          }
          ts.qilingShenqiShield = Math.min(sq, Math.max(0, (self.shield ?? 0) - other));
          ctx.log?.(`${self.name} 触发「神启」（体力低于 1/2），自身获得 ${sq} 点神启护盾（当前护盾 ${self.shield ?? 0}）`);
        }
      } else if (ts.qilingShenqiImmuneRound === round) {
        delete ts.qilingShenqiImmuneRound;
      }

      return true;
    },
  },

  // ---------- #3739 玛洛迪斯 ----------
  maluodisiOnEntry: {
    apply(_node, ctx) {
      const self = ctx.self;
      const state = ctx.state;
      if (!self || self.hp <= 0 || !state || ctx.approx) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
      if (side !== 0 && side !== 1) return false;
      if (!hasTreeSeaMove(self, state.data)) return false;

      if (!state.treeSea) state.treeSea = [null, null];
      if (state.treeSea[side]?.active) return false;

      const baseMax = self.maxHp;
      const delta = Math.floor(baseMax * 0.21);
      self.tempMaxHp = (self.tempMaxHp || 0) + delta;
      ensureTs(self).maluo2190TempMaxHp = delta;
      self.hp = Math.min(effectiveMaxHpOf(self), self.hp + delta);
      state.treeSea[side] = {active: true, ownerId: self.monsterId};
      ctx.log?.(`${self.name} 登场展开「无尽树海」，临时体力上限 +${delta}（当前体力 ${self.hp}/${effectiveMaxHpOf(self)}）`);
      return true;
    },
  },

  maluodisiAfterSkill: {
    apply(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      if (!self || self.hp <= 0 || ctx.approx) return false;
      if (!ctx.move || ctx.move.item || ctx.move.switch != null) return false;

      const dealt = ctx.dealt ?? 0;
      const round = ctx.state?.round ?? 0;

      if (dealt > 300) {
        let removed = 0;
        if (foe && foe.hp > 0) {
          removed = applyChanneledDamage(ctx, foe, 300, 'fixed');
        }
        const gained = typeof ctx.heal === 'function'
          ? ctx.heal(self, 300)
          : (() => {
              const cap = effectiveMaxHpOf(self);
              const before = self.hp;
              self.hp = Math.min(cap, self.hp + 300);
              return self.hp - before;
            })();
        ctx.log?.(`${self.name} 伤害高于 300，吸取 ${foe?.name ?? '对手'} ${removed} 点体力（恢复 ${gained} 点）`);
        return true;
      }

      if (dealt < 300) {
        ensureTs(self).maluoNextCritRound = round + 1;
        ctx.log?.(`${self.name} 伤害低于 300，下回合攻击必定致命一击`);
        return true;
      }

      return false;
    },
  },
};

export function installMetaB10APrimitives(PRIMITIVES) {
  for (const [name, entry] of Object.entries(META_B10A_PRIMITIVES)) {
    PRIMITIVES[name] = (node, ctx) => entry.apply(node, ctx);
  }
}

// Boss-valid status/statDown immunities (圣灵谱尼 圣洁 & 启灵元神 神启) + 光螳螂 PvP 免弱
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b10a:puni',
  ({ fighter }) => puniBlocksStatus(fighter), { priority: 140 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b10a:qiling',
  ({ fighter, battle }) => qilingBlocksStatus(fighter, battle), { priority: 150 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:guangtang',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && guangtangBlocksStatDown(fighter, battle), { priority: 90 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:puni',
  ({ fighter }) => puniBlocksStatDown(fighter), { priority: 110 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b10a:qiling',
  ({ fighter, battle }) => qilingBlocksStatDown(fighter, battle), { priority: 120 });
registerRule(RULE_CHANNELS.LETHAL_SURVIVE, 'b10a:puniSamsara',
  ({ fighter, state, foeActed, log }) => puniTrySamsaraSurvive(fighter, state, foeActed, log), { priority: 10 });
registerRule(RULE_CHANNELS.LETHAL_SURVIVE, 'b10a:guangtangHolyBlessing',
  ({ fighter, state, log }) => guangtangTryHolyBlessingSurvive(fighter, state, true, log), { priority: 20 });
registerRule(RULE_CHANNELS.FORCE_CRIT, 'b10a:guangtangNextCrit',
  ({ fighter, state }) => guangtangHasNextCrit(fighter, state), { priority: 30 });
registerRule(RULE_CHANNELS.FORCE_CRIT, 'b10a:maluodisiNextCrit',
  ({ fighter, state }) => maluodisiHasNextCrit(fighter, state), { priority: 40 });
