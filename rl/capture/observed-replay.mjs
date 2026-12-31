/**
 * Unified Observed Replay Engine & Live Snapshot Store (`rl/capture/observed-replay.mjs`).
 *
 * Unifies offline full-battle replay (`translateBattleReplay`) and real-time incremental
 * snapshots (`translateLiveSnapshot`) on top of one shared initialization & turn-stepping
 * pipeline, backed by `simulator/engine.mjs` (`replayObservedTurn` / `replayObservedSwitch`).
 *
 * Also manages an explicit LRU snapshot store (`snapshot_id` -> live snapshot entry) so
 * concurrent / two-stage search callers never race on an implicit global `_lastLive` slot.
 */
import {loadData, defaultDataRoot} from '../../simulator/data.mjs';
import {
  skillPools,
  cloneBattleState,
  replayObservedSwitch,
  replayObservedTurn,
} from '../../simulator/engine.mjs';
import {loadReadyRoster} from '../roster.mjs';
import {HISTORY_LEN, createInitialLiveView} from '../live-memory.mjs';
import {encodeObservation} from '../encoder.mjs';
import {
  buildVocabMap,
  extractBenchHpForSide,
  findPetSlot,
  inferObservedChallenger,
  isSkillFailedAction,
  normalizeBattleSnapshot,
  resolveActionIndex,
  toSuitId,
  validSkills,
} from './normalize.mjs';
import {
  applyBenchHpList,
  applyPetSnapshot,
  applyServerLockedSkills,
  clearSwitchedOutState,
  makeFighter,
  summarizeFighterUi,
  syncMovesFromServer,
} from './protocol.mjs';
import {
  buildObservedTurnInput,
  createObservedReplaySim,
  syncReplayStateToLiveState,
} from './hydrate.mjs';

const MAX_LIVE_SNAPSHOT_CACHE = 32;
const MAX_OBSERVED_REPLAY_CACHE = 16;

export function createTranslatorContext({monsterVocabOverride = null, moveVocabOverride = null} = {}) {
  const data = loadData({dataRoot: defaultDataRoot()});
  const {roster, monsterVocab, moveVocab} = loadReadyRoster(data);
  const resolvedMonsterVocab = buildVocabMap(monsterVocabOverride) ?? monsterVocab;
  const resolvedMoveVocab = buildVocabMap(moveVocabOverride) ?? moveVocab;
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
  const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));
  const rosterById = new Map(roster.map(r => [r.id, r]));
  return {
    data,
    roster,
    rosterById,
    monsterVocab: resolvedMonsterVocab,
    moveVocab: resolvedMoveVocab,
    moveById,
    monsterById,
    publicMoveIdsByMonster,
    _liveSnapshots: new Map(),
    _nextSnapshotSeq: 0,
    _lastLive: null,
  };
}

/**
 * Store a live snapshot entry under a unique `snapshot_id` (bounded LRU) and update
 * `ctx._lastLive` for backwards compatibility with legacy callers/tests.
 */
export function storeLiveSnapshot(ctx, entry) {
  ctx._lastLive = entry || null;
  if (!entry) return null;
  ctx._liveSnapshots ??= new Map();
  ctx._nextSnapshotSeq = (ctx._nextSnapshotSeq || 0) + 1;
  const snapshotId = `snap_${ctx._nextSnapshotSeq}`;
  entry.snapshotId = snapshotId;
  ctx._liveSnapshots.set(snapshotId, entry);
  while (ctx._liveSnapshots.size > MAX_LIVE_SNAPSHOT_CACHE) {
    const oldest = ctx._liveSnapshots.keys().next().value;
    ctx._liveSnapshots.delete(oldest);
  }
  return snapshotId;
}

/**
 * Resolve a live snapshot entry for search/simulation, preferring explicit `snapshotId`
 * over implicit `ctx._lastLive` to prevent cross-turn/concurrent races.
 */
export function resolveLiveSnapshot(ctx, {snapshotId = null, battle = null, side = 'player', obsMode = 'live', obsStyle = 'legacy'} = {}) {
  if (snapshotId && ctx._liveSnapshots?.has(snapshotId)) {
    return ctx._liveSnapshots.get(snapshotId);
  }
  if (battle) {
    translateLiveSnapshot(battle, ctx, {side, obsMode, obsStyle});
    return ctx._lastLive || null;
  }
  return ctx._lastLive || null;
}

function makeReplayTurnSig(turnRec) {
  const acts = (turnRec?.actions || [])
    .map(a => `${a.action_type}:${a.side}:${a.skill_id ?? 0}:${a.damage ?? 0}:${a.to_pet_id ?? 0}:${a.atk_times ?? ''}:${a.target_hp ?? ''}:${Array.isArray(a.skill_result) ? a.skill_result.join('.') : ''}`)
    .join(',');
  const ps = turnRec?.state?.player || turnRec?.hp?.player;
  const es = turnRec?.state?.enemy || turnRec?.hp?.enemy;
  const stStr = s => s ? `${s.hp ?? ''}/${s.max_hp ?? ''}:${JSON.stringify(s.stages || '')}` : '';
  return `${turnRec?.turn ?? 0}|${acts}|${stStr(ps)}|${stStr(es)}`;
}

function makeReplayBattleKey(battle, side, obsMode, teams, active) {
  const tSig = sideIdx => (teams[sideIdx] || [])
    .map(f => `${f.monsterId}:${f.catchTime}:${f.maxHp}`)
    .join(',');
  return `${battle.battle_id ?? 0}|${side}|${obsMode}|${battle.be_challenged ?? 0}|${active[0]},${active[1]}|${tSig(0)}|${tSig(1)}`;
}

function buildEncCtx(ctx, K, obsMode, obsStyle = 'legacy') {
  return {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
    obsStyle: String(obsStyle || 'legacy').toLowerCase() === 'pure' ? 'pure' : 'legacy',
  };
}

function initBattleTranslation(battle, ctx, {side = 'player', obsMode = 'live', obsStyle = 'legacy', requireStartedForStarterMeta = false} = {}) {
  const sideIdx = side === 'enemy' ? 1 : 0;
  const foeIdx = 1 - sideIdx;
  const pInfo = battle.players.player;
  const eInfo = battle.players.enemy;
  const pPets = pInfo.pets;
  const ePets = eInfo.pets;
  const K = Math.max(1, pPets.length, ePets.length);

  const pSuit = toSuitId(pInfo);
  const eSuit = toSuitId(eInfo);

  const teams = [
    pPets.map(p => makeFighter(p, pSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: sideIdx === 0 || obsMode !== 'live', forceFullHp: true})),
    ePets.map(p => makeFighter(p, eSuit, {data: ctx.data, monsterById: ctx.monsterById, revealed: sideIdx === 1 || obsMode !== 'live', forceFullHp: true})),
  ];

  const beginEv = battle._beginEv;
  let act0 = beginEv ? findPetSlot(teams[0], {petId: Number(beginEv.player_pet ?? 0)}) : 0;
  let act1 = beginEv ? findPetSlot(teams[1], {petId: Number(beginEv.enemy_pet ?? 0)}) : 0;
  if (act0 < 0) act0 = 0;
  if (act1 < 0) act1 = 0;
  const active = [act0, act1];

  const hasStarted = battle._hasStarted;
  const applyStarters = !requireStartedForStarterMeta || hasStarted;
  if (applyStarters && pPets[act0]) {
    applyPetSnapshot(teams[0][act0], null, pPets[act0], ctx.monsterById, {revealAllMoves: sideIdx === 0 || obsMode !== 'live'});
  }
  if (applyStarters && ePets[act1]) {
    applyPetSnapshot(teams[1][act1], null, ePets[act1], ctx.monsterById, {revealAllMoves: sideIdx === 1 || obsMode !== 'live'});
  }

  const liveView = createInitialLiveView(K, teams[sideIdx], teams[foeIdx], {
    obsMode,
    activeFoeSlot: active[foeIdx],
    hasStarted: applyStarters,
  });

  const inferredChallenger = inferObservedChallenger(battle, ctx.moveById);
  const state = {
    round: 0,
    maxRounds: K > 1 ? 49 : 10,
    challenger: inferredChallenger.challenger,
    challengerKnown: inferredChallenger.challengerKnown,
    phase: 'battle',
    pendingSwitch: [false, false],
    teams,
    active,
    fighters: [teams[0][active[0]], teams[1][active[1]]],
    sideState: [{}, {}],
    treeSea: [null, null],
    result: requireStartedForStarterMeta ? (battle.result ?? null) : null,
  };

  return {
    sideIdx,
    foeIdx,
    pInfo,
    eInfo,
    pPets,
    ePets,
    K,
    hasStarted,
    liveView,
    state,
    encCtx: buildEncCtx(ctx, K, obsMode, obsStyle),
  };
}

function updateTurnMemory(liveView, turnRec, teams, activeBefore, ctx, side = 'player') {
  const {moveById} = ctx;
  const selfName = side === 'enemy' ? 'enemy' : 'player';
  const foeName = side === 'enemy' ? 'player' : 'enemy';
  const selfIdx = side === 'enemy' ? 1 : 0;
  const foeIdx = 1 - selfIdx;
  const acts = turnRec.actions || [];
  const skillActs = acts.filter(a => a.action_type === 'skill');
  const firstSkill = skillActs[0] || null;

  const mySkill = skillActs.find(a => a.side === selfName) || null;
  const foeSkill = skillActs.find(a => a.side === foeName) || null;
  const myItem = acts.find(a => a.side === selfName && a.action_type === 'item') || null;
  const foeItem = acts.find(a => a.side === foeName && a.action_type === 'item') || null;
  const mySw = acts.find(a => a.side === selfName && a.action_type === 'switch') || null;
  const foeSw = acts.find(a => a.side === foeName && a.action_type === 'switch') || null;

  const foeSlotBefore = activeBefore[foeIdx];
  const mySlotBefore = activeBefore[selfIdx];

  if (mySkill?.skill_id && liveView.selfCastCounts && mySlotBefore < liveView.selfCastCounts.length) {
    liveView.selfCastCounts[mySlotBefore] += 1;
  }
  if (foeSkill?.skill_id) {
    const fSid = Number(foeSkill.skill_id);
    if (liveView.revealedMoves[foeSlotBefore]) {
      liveView.revealedMoves[foeSlotBefore].add(fSid);
    }
    if (liveView.foeMoveCasts?.[foeSlotBefore]) {
      const cm = liveView.foeMoveCasts[foeSlotBefore];
      cm.set(fSid, (cm.get(fSid) ?? 0) + 1);
    }
    if (liveView.foeCastCounts && foeSlotBefore < liveView.foeCastCounts.length) {
      liveView.foeCastCounts[foeSlotBefore] += 1;
    }
  } else if (foeItem && resolveActionIndex(teams[foeIdx], foeSlotBefore, foeItem, moveById) === 6) {
    liveView.foeMoveCasts?.[foeSlotBefore]?.clear();
  }
  if (foeSw) {
    const newSlot = findPetSlot(teams[foeIdx], {
      catchTime: Number(foeSw.to_catch_time ?? 0),
      petId: Number(foeSw.to_pet_id ?? 0),
    });
    if (newSlot >= 0) {
      liveView.revealed[newSlot] = true;
      liveView.lastSeenHp[newSlot] = Number(foeSw.hp ?? teams[foeIdx][newSlot].hp);
      liveView.lastSeenMaxHp[newSlot] = Number(foeSw.max_hp ?? teams[foeIdx][newSlot].maxHp);
    }
  }

  let equalPrioRace = 0;
  let selfWentFirst = 0;
  if (mySkill && foeSkill && firstSkill) {
    selfWentFirst = firstSkill.side === selfName ? 1 : -1;
    const mvMy = moveById.get(Number(mySkill.skill_id));
    const mvFoe = moveById.get(Number(foeSkill.skill_id));
    const prMy = mySkill.priority ?? mvMy?.Priority ?? 0;
    const prFoe = foeSkill.priority ?? mvFoe?.Priority ?? 0;
    if (prMy === prFoe) {
      equalPrioRace = 1;
      const key = `${mySlotBefore}:${foeSlotBefore}`;
      const mySt = teams[selfIdx][mySlotBefore]?.stages?.spd ?? 0;
      const foeSt = teams[foeIdx][foeSlotBefore]?.stages?.spd ?? 0;
      if (selfWentFirst > 0 && mySt <= foeSt) liveView.speedRel.set(key, 1);
      else if (selfWentFirst < 0 && mySt >= foeSt) liveView.speedRel.set(key, -1);
    }
  } else if (firstSkill) {
    selfWentFirst = firstSkill.side === selfName ? 1 : -1;
  }

  const foeMv = foeSkill ? moveById.get(Number(foeSkill.skill_id)) : null;
  const foeCat = foeMv ? Number(foeMv.Category) : 0;
  const myMaxHp = Math.max(1, teams[selfIdx][mySlotBefore]?.maxHp ?? 1);
  const foeMaxHp = Math.max(1, teams[foeIdx][foeSlotBefore]?.maxHp ?? 1);

  const foeDmgRatio = Math.min(2, Number(foeSkill?.damage ?? 0) / myMaxHp);
  const selfDmgRatio = Math.min(2, Number(mySkill?.damage ?? 0) / foeMaxHp);
  liveView.lastTurn = {
    hasPrev: 1,
    selfWentFirst,
    equalPrioRace,
    foePhys: foeCat === 1 ? 1 : 0,
    foeSpec: foeCat === 2 ? 1 : 0,
    foeStatus: foeCat === 4 ? 1 : 0,
    foeSwitchOrItem: (foeSw || foeItem) ? 1 : 0,
    foeMovePrio: foeMv ? Number(foeMv.Priority ?? 0) / 5 : 0,
    foeDmgDealtRatio: foeDmgRatio,
    selfDmgDealtRatio: selfDmgRatio,
    selfSwitched: mySw ? 1 : 0,
    foeSwitched: foeSw ? 1 : 0,
  };

  if (!Array.isArray(liveView.history)) liveView.history = [];
  liveView.history.unshift({
    valid: 1,
    mySlot: mySlotBefore,
    foeSlot: foeSlotBefore,
    myPetId: Number(teams[selfIdx][mySlotBefore]?.monsterId ?? 0),
    foePetId: Number(teams[foeIdx][foeSlotBefore]?.monsterId ?? 0),
    myActKind: mySkill ? 0 : (mySw ? 1 : (myItem ? 2 : 3)),
    foeActKind: foeSkill ? 0 : (foeSw ? 1 : (foeItem ? 2 : 3)),
    myMoveId: mySkill?.skill_id ? Number(mySkill.skill_id) : 0,
    foeMoveId: foeSkill?.skill_id ? Number(foeSkill.skill_id) : 0,
    selfWentFirst,
    equalPrioRace,
    selfDmgRatio,
    foeDmgRatio,
    selfDied: (teams[selfIdx][mySlotBefore]?.hp ?? 1) <= 0 ? 1 : 0,
    foeDied: (teams[foeIdx][foeSlotBefore]?.hp ?? 1) <= 0 ? 1 : 0,
    mySkillFailed: isSkillFailedAction(mySkill) ? 1 : 0,
    foeSkillFailed: isSkillFailedAction(foeSkill) ? 1 : 0,
  });
  if (liveView.history.length > HISTORY_LEN) {
    liveView.history.length = HISTORY_LEN;
  }

  for (let k = 0; k < teams[foeIdx].length; k++) {
    if (teams[foeIdx][k].hp <= 0) liveView.lastSeenHp[k] = 0;
  }
}

/**
 * Unified single-turn advancement used by BOTH offline `translateBattleReplay` and
 * incremental `translateLiveSnapshot` — single source of truth for switch/skill/snapshot/FOW updates.
 */
function advanceObservedTurn(turnRec, ti, {
  state,
  liveView,
  pPets,
  ePets,
  sideIdx,
  foeIdx,
  side,
  obsMode,
  ctx,
  replaySim,
  shouldReplaySim = true,
  syncAfterTurn = true,
  onTurnAudit = null,
}) {
  const activeBefore = [...state.active];
  const hpBefore = [state.fighters[0]?.hp ?? 0, state.fighters[1]?.hp ?? 0];
  const skillUserSlot = [-1, -1];
  const skillActType = [0, 0];

  for (const a of turnRec.actions || []) {
    if (a.action_type === 'switch') {
      const sIdx = a.side === 'enemy' ? 1 : 0;
      const slot = findPetSlot(state.teams[sIdx], {
        catchTime: Number(a.to_catch_time ?? 0),
        petId: Number(a.to_pet_id ?? 0),
      });
      if (slot >= 0) {
        const didSwitch = slot !== state.active[sIdx];
        if (didSwitch) {
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
          state.teams[sIdx][slot].turnsOnField = 0;
        }
        if (a.hp != null) state.teams[sIdx][slot].hp = Number(a.hp);
        if (a.max_hp) state.teams[sIdx][slot].maxHp = Number(a.max_hp);
        const rawPetList = sIdx === 0 ? pPets : ePets;
        if (validSkills(a.skills).length) {
          syncMovesFromServer(state.teams[sIdx][slot], a.skills, ctx.monsterById, {
            revealAllMoves: sIdx === sideIdx || obsMode !== 'live',
          });
        }
        applyPetSnapshot(state.teams[sIdx][slot], null, rawPetList[slot], ctx.monsterById, {
          revealAllMoves: sIdx === sideIdx || obsMode !== 'live',
        });
        if (sIdx === foeIdx) {
          liveView.revealed[slot] = true;
          liveView.lastSeenHp[slot] = state.teams[sIdx][slot].hp;
          liveView.lastSeenMaxHp[slot] = state.teams[sIdx][slot].maxHp;
        }
      }
    } else if (a.action_type === 'item') {
      const sIdx = a.side === 'enemy' ? 1 : 0;
      const f = state.teams[sIdx][state.active[sIdx]];
      if (f && sIdx === foeIdx && resolveActionIndex(state.teams[sIdx], state.active[sIdx], a, ctx.moveById) === 6) {
        for (const mv of f.moves || []) {
          if (mv && mv.maxPp !== 0) mv.pp = Math.min(mv.maxPp ?? 5, (mv.pp ?? 0) + 20);
        }
      }
    } else if (a.action_type === 'skill') {
      const sIdx = a.side === 'enemy' ? 1 : 0;
      const f = state.teams[sIdx][state.active[sIdx]];
      skillUserSlot[sIdx] = state.active[sIdx];
      if (!skillActType[sIdx] && Number(a.pet_type ?? 0) > 0) {
        skillActType[sIdx] = Number(a.pet_type);
      }
      const sid = Number(a.skill_id ?? 0);
      if (f && sid) {
        const mv = f.moves.find(m => m.id === sid);
        if (mv && mv.pp > 0) mv.pp = Math.max(0, mv.pp - 1);
        if (sIdx === foeIdx && !f.moves.some(m => m.id === sid)) {
          const mon = ctx.monsterById.get(f.monsterId);
          const isFifth = mon ? new Set(skillPools(mon).fifth).has(sid) : false;
          const mvDef = ctx.moveById?.get(sid);
          const maxPp = Math.max(1, Number(mvDef?.MaxPP ?? 5));
          f.moves.push({id: sid, pp: Math.max(0, maxPp - 1), maxPp, fifth: isFifth});
        }
      }
    }
  }

  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    const hpRec = turnRec.hp?.[sName];
    if (hpRec?.pet_id) {
      const slot = findPetSlot(state.teams[sIdx], {petId: Number(hpRec.pet_id)});
      if (slot >= 0 && slot !== state.active[sIdx]) {
        clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
        state.active[sIdx] = slot;
        state.fighters[sIdx] = state.teams[sIdx][slot];
      }
    }
    const curSlot = state.active[sIdx];
    const f = state.teams[sIdx][curSlot];
    const rawStateSnap = turnRec.state?.[sName] || null;
    const snap = (rawStateSnap && state._battleHasSigns && !Array.isArray(rawStateSnap.signs) && Number(rawStateSnap.hp ?? 0) > 0)
      ? {...rawStateSnap, signs: []}
      : (rawStateSnap || hpRec);
    const rawPetList = sIdx === 0 ? pPets : ePets;
    applyPetSnapshot(f, snap, rawPetList[curSlot], ctx.monsterById, {
      revealAllMoves: sIdx === sideIdx || obsMode !== 'live',
      state,
      side: sIdx,
    });
    const benchList = extractBenchHpForSide(turnRec, sName, snap);
    if (benchList) {
      applyBenchHpList(state.teams[sIdx], benchList, liveView, sIdx === foeIdx, obsMode === 'live');
    }
    if (f) {
      f.turnsOnField = (f.turnsOnField ?? 0) + 1;
      state.fighters[sIdx] = f;
      if (sIdx === foeIdx) {
        liveView.revealed[curSlot] = true;
        liveView.lastSeenHp[curSlot] = f.hp;
        liveView.lastSeenMaxHp[curSlot] = f.maxHp;
      }
    }
  }

  // Fallback to skill action `pet_type` only when end-of-turn `snap.btl_elemtype` is absent
  // AND no post-skill switch replaced the active pet (prevents reverting end-of-turn type shifts
  // or bleeding an outgoing pet's `pet_type` onto an incoming switch-in).
  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    const f = state.teams[sIdx][state.active[sIdx]];
    if (!f) continue;
    const snapElemType = Number(turnRec.state?.[sName]?.btl_elemtype ?? 0);
    if (snapElemType > 0) continue;
    if (skillUserSlot[sIdx] !== state.active[sIdx]) continue;
    const actType = skillActType[sIdx];
    if (actType > 0) {
      f.type = actType;
      f._hasAuthType = true;
    }
  }

  state.round = Number(turnRec.turn ?? ti + 1);
  if (replaySim && shouldReplaySim) {
    const obsInput = buildObservedTurnInput(turnRec, state, activeBefore, hpBefore, ctx, {sideIdx, obsMode});
    if (onTurnAudit) {
      onTurnAudit({turnRec, replaySim, liveState: state, obsInput, activeBefore, hpBefore, ctx});
    }
    replayObservedTurn(replaySim, obsInput, ctx.data);
    if (syncAfterTurn) {
      syncReplayStateToLiveState(replaySim, state);
    }
  }
  updateTurnMemory(liveView, turnRec, state.teams, activeBefore, ctx, side);
}

function applyPreTurnForcedSwitch(turnRec, ti, {
  state,
  pPets,
  ePets,
  sideIdx,
  side,
  replaySim,
  shouldReplaySim = true,
  syncAfterSwitch = true,
  ctx,
  onBeforeSwitch = null,
}) {
  const selfTeam = state.teams[sideIdx];
  const selfActive = selfTeam[state.active[sideIdx]];
  const sideActs = (turnRec.actions || []).filter(a => a.side === side);
  const switchAct = sideActs.find(a => a.action_type === 'switch');
  const postSwitchAct = sideActs.find(a => a.action_type === 'skill' || a.action_type === 'item');
  const isForcedSwitch = Boolean(switchAct && ((selfActive && selfActive.hp <= 0) || postSwitchAct));

  if (isForcedSwitch) {
    if (selfActive) selfActive.hp = 0;
    state.phase = 'switch';
    state.pendingSwitch[sideIdx] = true;
    if (onBeforeSwitch) onBeforeSwitch({selfTeam, switchAct});
    const toSlot = findPetSlot(selfTeam, {
      catchTime: Number(switchAct.to_catch_time ?? 0),
      petId: Number(switchAct.to_pet_id ?? 0),
    });
    if (toSlot >= 0) {
      clearSwitchedOutState(selfTeam[state.active[sideIdx]]);
      state.active[sideIdx] = toSlot;
      state.fighters[sideIdx] = selfTeam[toSlot];
      if (switchAct.hp != null) selfTeam[toSlot].hp = Number(switchAct.hp);
      if (switchAct.max_hp) selfTeam[toSlot].maxHp = Number(switchAct.max_hp);
      const rawSelfList = sideIdx === 0 ? pPets : ePets;
      if (validSkills(switchAct.skills).length) {
        syncMovesFromServer(selfTeam[toSlot], switchAct.skills, ctx.monsterById, {revealAllMoves: true});
      }
      applyPetSnapshot(selfTeam[toSlot], null, rawSelfList[toSlot], ctx.monsterById, {revealAllMoves: true});
      if (replaySim && shouldReplaySim) {
        replayObservedSwitch(replaySim, sideIdx, toSlot, {forced: true, hp: selfTeam[toSlot].hp, maxHp: selfTeam[toSlot].maxHp});
        if (syncAfterSwitch) syncReplayStateToLiveState(replaySim, state);
      }
    }
    state.phase = 'battle';
    state.pendingSwitch[sideIdx] = false;
  }
  return {isForcedSwitch, switchAct, postSwitchAct, sideActs, selfTeam};
}

/**
 * Reconstruct decision-point observations sequentially across all turns of a captured battle.
 */
export function translateBattleReplay(rawBattle, ctx, {side = 'player', obsMode = 'live', obsStyle = 'legacy', onTurnAudit = null, skipEncode = false} = {}) {
  const battle = normalizeBattleSnapshot(rawBattle);
  const {
    sideIdx, foeIdx, pPets, ePets, K, liveView, state, encCtx,
  } = initBattleTranslation(battle, ctx, {side, obsMode, obsStyle, requireStartedForStarterMeta: false});
  state._battleHasSigns = (battle.turns || []).some(
    t => Array.isArray(t?.state?.player?.signs) || Array.isArray(t?.state?.enemy?.signs),
  );

  const buildLabels = () => {
    const f = state.teams[sideIdx][state.active[sideIdx]];
    const reg = f.moves.filter(m => !m.fifth);
    const fifth = f.moves.find(m => m.fifth);
    const out = [];
    for (let i = 0; i < 4; i++) {
      const m = reg[i];
      out.push(m ? `${ctx.moveById.get(m.id)?.Name ?? m.id} (PP:${m.pp})` : '-');
    }
    out.push(fifth ? `第五:${ctx.moveById.get(fifth.id)?.Name ?? fifth.id} (PP:${fifth.pp})` : '-');
    out.push('体力药剂', '活力药剂');
    for (let k = 0; k < K; k++) {
      const tm = state.teams[sideIdx][k];
      out.push(tm ? `切:${tm.name} (${tm.hp}/${tm.maxHp})` : '-');
    }
    return out;
  };

  const steps = [];
  const turns = battle.turns;
  const replaySim = createObservedReplaySim(state, sideIdx, ctx);
  if (replaySim) syncReplayStateToLiveState(replaySim, state);

  for (let ti = 0; ti < turns.length; ti++) {
    const turnRec = turns[ti];
    state.round = Math.max(0, Number(turnRec.turn ?? ti + 1) - 1);

    const {isForcedSwitch, switchAct, postSwitchAct, sideActs, selfTeam} = applyPreTurnForcedSwitch(turnRec, ti, {
      state,
      pPets,
      ePets,
      sideIdx,
      side,
      replaySim,
      shouldReplaySim: true,
      syncAfterSwitch: true,
      ctx,
      onBeforeSwitch: skipEncode ? null : ({selfTeam: st, switchAct: swAct}) => {
        const obsSwitch = encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null);
        const swIdx = resolveActionIndex(st, state.active[sideIdx], swAct, ctx.moveById);
        const labelsSw = buildLabels();
        steps.push({
          round: Number(turnRec.turn ?? ti + 1),
          phase: 'switch',
          obs: obsSwitch,
          labels: labelsSw,
          taken_action: swIdx,
          taken_label: swIdx != null ? labelsSw[swIdx] : null,
          revealed_slots: [...liveView.revealed],
          active_pets: [state.teams[0][state.active[0]]?.monsterId ?? 0, state.teams[1][state.active[1]]?.monsterId ?? 0],
        });
      },
    });

    const nonForcedAct = postSwitchAct || (!isForcedSwitch ? switchAct : null);
    if (nonForcedAct || (selfTeam[state.active[sideIdx]]?.hp > 0 && sideActs.length === 0)) {
      state.phase = 'battle';
      state.pendingSwitch[sideIdx] = false;
      if (!skipEncode) {
        const obs = encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null);
        const taken = nonForcedAct ? resolveActionIndex(selfTeam, state.active[sideIdx], nonForcedAct, ctx.moveById) : null;
        const labels = buildLabels();
        steps.push({
          round: Number(turnRec.turn ?? ti + 1),
          phase: 'battle',
          obs,
          labels,
          taken_action: taken,
          taken_label: taken != null ? labels[taken] : null,
          revealed_slots: [...liveView.revealed],
          active_pets: [state.teams[0][state.active[0]]?.monsterId ?? 0, state.teams[1][state.active[1]]?.monsterId ?? 0],
        });
      }
    }

    advanceObservedTurn(turnRec, ti, {
      state,
      liveView,
      pPets,
      ePets,
      sideIdx,
      foeIdx,
      side,
      obsMode,
      ctx,
      replaySim,
      shouldReplaySim: true,
      syncAfterTurn: true,
      onTurnAudit,
    });
  }

  return {
    battle_id: battle.battle_id,
    team_size: K,
    obs_mode: obsMode,
    side,
    result: battle.result,
    steps,
  };
}

/**
 * Translate a live BattleTracker / packet-sender snapshot into the single current
 * decision-point observation, HUD summary, and explicit `snapshot_id` for MCTS/search.
 */
export function translateLiveSnapshot(rawBattle, ctx, {side = 'player', obsMode = 'live', obsStyle = 'legacy'} = {}) {
  const battle = normalizeBattleSnapshot(rawBattle);
  const {
    sideIdx, foeIdx, pInfo, eInfo, pPets, ePets, K, hasStarted, liveView, state, encCtx,
  } = initBattleTranslation(battle, ctx, {side, obsMode, obsStyle, requireStartedForStarterMeta: true});

  const turns = battle.turns;
  state._battleHasSigns = turns.some(
    t => Array.isArray(t?.state?.player?.signs) || Array.isArray(t?.state?.enemy?.signs),
  );
  let replaySim = null;
  let replayStartTi = 0;
  let replayCacheKey = null;
  let replayTurnSigs = null;

  if (hasStarted && state.teams[0].length && state.teams[1].length) {
    ctx._observedReplayCache ??= new Map();
    replayCacheKey = makeReplayBattleKey(battle, side, obsMode, state.teams, state.active);
    replayTurnSigs = turns.map(makeReplayTurnSig);
    const cached = ctx._observedReplayCache.get(replayCacheKey);
    let canReuse = Boolean(cached && cached.sim && cached.replayedTurns <= turns.length);
    if (canReuse) {
      for (let i = 0; i < cached.replayedTurns; i++) {
        if (cached.turnSigs[i] !== replayTurnSigs[i]) {
          canReuse = false;
          break;
        }
      }
    }
    if (canReuse) {
      replaySim = cached.sim;
      replayStartTi = cached.replayedTurns;
    } else {
      replaySim = createObservedReplaySim(state, sideIdx, ctx);
      replayStartTi = 0;
    }
  }

  for (let ti = 0; ti < turns.length; ti++) {
    const shouldReplay = ti >= replayStartTi;
    applyPreTurnForcedSwitch(turns[ti], ti, {
      state,
      pPets,
      ePets,
      sideIdx,
      side,
      replaySim,
      shouldReplaySim: shouldReplay,
      syncAfterSwitch: false,
      ctx,
    });
    advanceObservedTurn(turns[ti], ti, {
      state,
      liveView,
      pPets,
      ePets,
      sideIdx,
      foeIdx,
      side,
      obsMode,
      ctx,
      replaySim,
      shouldReplaySim: shouldReplay,
      syncAfterTurn: false,
    });
  }

  if (replaySim && replayCacheKey) {
    ctx._observedReplayCache.set(replayCacheKey, {
      sim: replaySim,
      replayedTurns: turns.length,
      turnSigs: replayTurnSigs,
    });
    if (ctx._observedReplayCache.size > MAX_OBSERVED_REPLAY_CACHE) {
      const oldestKey = ctx._observedReplayCache.keys().next().value;
      ctx._observedReplayCache.delete(oldestKey);
    }
  }

  // Apply live mid-turn updates (ONLY when trigger is switch/item before next 2505 settles!)
  let effectiveReplaySim = replaySim;
  let clonedForPending = false;
  const ensureMutablePendingSim = () => {
    if (!effectiveReplaySim) return null;
    if (!clonedForPending) {
      effectiveReplaySim = cloneBattleState(effectiveReplaySim);
      clonedForPending = true;
    }
    return effectiveReplaySim;
  };

  const liveMeta = battle._live;
  const trigger = liveMeta.trigger;
  const pendingSwitches = liveMeta.pending_switches;
  const pendingItems = liveMeta.pending_items;
  const switchedSideInPending = new Set();

  if (trigger === 'switch' || trigger === 'item') {
    for (const sw of pendingSwitches) {
      const sIdx = sw.side === 'enemy' ? 1 : 0;
      const slot = findPetSlot(state.teams[sIdx], {
        catchTime: Number(sw.to_catch_time ?? 0),
        petId: Number(sw.to_pet_id ?? 0),
      });
      if (slot >= 0) {
        const didSwitch = slot !== state.active[sIdx];
        const prevHp = state.teams[sIdx][state.active[sIdx]]?.hp ?? 0;
        if (didSwitch) {
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
        }
        const fSw = state.teams[sIdx][slot];
        if (sw.hp != null) fSw.hp = Number(sw.hp);
        if (sw.max_hp) fSw.maxHp = Number(sw.max_hp);
        const rawList = sIdx === 0 ? pPets : ePets;
        if (validSkills(sw.skills).length) {
          syncMovesFromServer(fSw, sw.skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live', lockedSkills: sw.locked_skills});
        } else if ((sIdx === sideIdx || obsMode !== 'live') && Array.isArray(sw.locked_skills)) {
          applyServerLockedSkills(fSw, sw.locked_skills);
        }
        applyPetSnapshot(fSw, null, rawList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
        if (didSwitch) {
          const pSim = ensureMutablePendingSim();
          if (pSim) replayObservedSwitch(pSim, sIdx, slot, {forced: prevHp <= 0, hp: fSw.hp, maxHp: fSw.maxHp});
        }
        if (sIdx === foeIdx && hasStarted) {
          liveView.revealed[slot] = true;
          liveView.lastSeenHp[slot] = fSw.hp;
          liveView.lastSeenMaxHp[slot] = fSw.maxHp;
        }
        switchedSideInPending.add(sIdx);
      }
    }
    for (const it of pendingItems) {
      const sIdx = it.side === 'enemy' ? 1 : 0;
      const fIt = state.teams[sIdx][state.active[sIdx]];
      if (fIt && it.hp != null) fIt.hp = Number(it.hp);
    }
    if (!pendingSwitches.length && trigger === 'switch') {
      for (const sName of ['player', 'enemy']) {
        const sIdx = sName === 'enemy' ? 1 : 0;
        const pl = sIdx === 0 ? pInfo : eInfo;
        const rawList = sIdx === 0 ? pPets : ePets;
        const slot = findPetSlot(state.teams[sIdx], {
          catchTime: Number(pl.active_catch_time ?? 0),
          petId: Number(pl.active_pet_id ?? 0),
        });
        if (slot >= 0 && slot !== state.active[sIdx]) {
          const prevHp = state.teams[sIdx][state.active[sIdx]]?.hp ?? 0;
          clearSwitchedOutState(state.teams[sIdx][state.active[sIdx]]);
          state.active[sIdx] = slot;
          state.fighters[sIdx] = state.teams[sIdx][slot];
          const fSw = state.teams[sIdx][slot];
          if (rawList[slot]?.hp != null) fSw.hp = Number(rawList[slot].hp);
          if (validSkills(rawList[slot]?.skills).length) {
            syncMovesFromServer(fSw, rawList[slot].skills, ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          }
          applyPetSnapshot(fSw, null, rawList[slot], ctx.monsterById, {revealAllMoves: sIdx === sideIdx || obsMode !== 'live'});
          const pSim = ensureMutablePendingSim();
          if (pSim) replayObservedSwitch(pSim, sIdx, slot, {forced: prevHp <= 0, hp: fSw.hp, maxHp: fSw.maxHp});
          if (sIdx === foeIdx && hasStarted) {
            liveView.revealed[slot] = true;
            liveView.lastSeenHp[slot] = fSw.hp;
            liveView.lastSeenMaxHp[slot] = fSw.maxHp;
          }
        }
      }
    }
  }

  if (effectiveReplaySim) {
    syncReplayStateToLiveState(effectiveReplaySim, state);
  }

  const selfF = state.teams[sideIdx][state.active[sideIdx]];
  const foeF = state.teams[foeIdx][state.active[foeIdx]];
  const selfAllDead = state.teams[sideIdx].length > 0 && state.teams[sideIdx].every(m => !m || m.hp <= 0);
  const foeAllDead = state.teams[foeIdx].length > 0 && state.teams[foeIdx].every(m => !m || m.hp <= 0);
  const effectivelyOver = Boolean(battle.result) || selfAllDead || foeAllDead;

  const sideName = sideIdx === 0 ? 'player' : 'enemy';
  const selfTeamForReq = state.teams[sideIdx];
  let selfReqSwitchCt = Number(liveMeta.pending_req_switch?.[sideName] ?? 0);
  if (!selfReqSwitchCt && (trigger === 'turn_end' || trigger === 'decision') && !switchedSideInPending.has(sideIdx) && turns.length > 0) {
    const lastActs = turns[turns.length - 1]?.actions || [];
    for (const a of lastActs) {
      const rct = Number(a?.req_switch_pet ?? 0);
      if (rct > 0 && findPetSlot(selfTeamForReq, {catchTime: rct}) >= 0) {
        selfReqSwitchCt = rct;
      }
    }
  }
  let reqSwitchPet = null;
  if (selfReqSwitchCt > 0 && !switchedSideInPending.has(sideIdx) && selfF && selfF.hp > 0 && !effectivelyOver) {
    const reqSlot = findPetSlot(selfTeamForReq, {catchTime: selfReqSwitchCt});
    const reqMon = reqSlot >= 0 ? selfTeamForReq[reqSlot] : null;
    const reqRawList = sideIdx === 0 ? pPets : ePets;
    const reqRaw = reqSlot >= 0 ? reqRawList[reqSlot] : null;
    const activeRawCt = Number((sideIdx === 0 ? pPets : ePets)[state.active[sideIdx]]?.catch_time ?? 0);
    if ((reqSlot >= 0 && reqSlot !== state.active[sideIdx] && reqMon && reqMon.hp > 0) || (reqSlot < 0 && selfReqSwitchCt !== activeRawCt)) {
      reqSwitchPet = {
        catch_time: selfReqSwitchCt,
        slot: reqSlot,
        pet_id: reqMon?.monsterId ?? Number(reqRaw?.pet_id ?? 0),
        name: reqMon?.name || reqRaw?.name || (reqMon ? `#${reqMon.monsterId}` : `#${selfReqSwitchCt}`),
      };
    }
  }

  if (selfF && selfF.hp <= 0 && !effectivelyOver) {
    state.phase = 'switch';
    state.pendingSwitch[sideIdx] = true;
  } else {
    state.phase = 'battle';
    state.pendingSwitch[sideIdx] = false;
  }

  const nextRound = battle.result ? turns.length : turns.length + 1;
  state.round = Math.max(0, nextRound - 1);

  const f = state.teams[sideIdx][state.active[sideIdx]];
  const reg = f ? f.moves.filter(m => !m.fifth) : [];
  const fifth = f ? f.moves.find(m => m.fifth) : null;
  const labels = [];
  const actionMeta = [];
  for (let i = 0; i < 4; i++) {
    const m = reg[i];
    labels.push(m ? `${ctx.moveById.get(m.id)?.Name ?? m.id} (PP:${m.pp})` : '-');
    actionMeta.push(m ? {kind: 'skill', skill_slot: i, skill_id: m.id, pp: m.pp} : {kind: 'skill', skill_slot: i, skill_id: 0, pp: 0});
  }
  labels.push(fifth ? `第五:${ctx.moveById.get(fifth.id)?.Name ?? fifth.id} (PP:${fifth.pp})` : '-');
  actionMeta.push(fifth ? {kind: 'skill', skill_slot: 4, fifth: true, skill_id: fifth.id, pp: fifth.pp} : {kind: 'skill', skill_slot: 4, fifth: true, skill_id: 0, pp: 0});
  labels.push('体力药 (+250HP)', '活力药 (+20PP)');
  actionMeta.push({kind: 'item', item: 'hp', expected_heal: 250});
  actionMeta.push({kind: 'item', item: 'pp', expected_pp: 20});
  for (let k = 0; k < K; k++) {
    const tm = state.teams[sideIdx][k];
    labels.push(tm ? `切:${tm.name} (${tm.hp}/${tm.maxHp})` : '-');
    actionMeta.push(tm ? {kind: 'switch', slot: k, pet_id: tm.monsterId, catch_time: tm.catchTime, name: tm.name} : {kind: 'switch', slot: k, pet_id: 0, catch_time: 0, name: ''});
  }

  const canEncode = hasStarted && Boolean(selfF) && Boolean(foeF);
  const obs = canEncode ? encodeObservation(state, sideIdx, encCtx, obsMode === 'live' ? liveView : null) : null;
  const selfRaw = (sideIdx === 0 ? pPets : ePets)[state.active[sideIdx]];
  const foeRaw = (foeIdx === 0 ? pPets : ePets)[state.active[foeIdx]];

  const selfRosterSlots = state.teams[sideIdx].map((sf, idx) => ({
    slot: idx,
    active: idx === state.active[sideIdx],
    alive: sf.hp > 0,
    pet_id: sf.monsterId,
    catch_time: sf.catchTime,
    name: sf.name,
    hp: sf.hp,
    max_hp: sf.maxHp + (sf.tempMaxHp || 0),
  }));

  const enemyRosterSlots = state.teams[foeIdx].map((ef, idx) => {
    const rev = Boolean(liveView.revealed[idx]);
    return {
      slot: idx,
      revealed: rev,
      active: idx === state.active[foeIdx],
      alive: ef.hp > 0,
      name: rev ? ef.name : '?',
      hp: rev ? liveView.lastSeenHp[idx] : 1,
      max_hp: rev ? liveView.lastSeenMaxHp[idx] : 1,
    };
  });

  const lastTurnState = turns.length ? turns[turns.length - 1].state : null;
  const selfSnapUi = switchedSideInPending.has(sideIdx) ? null : lastTurnState?.[side === 'enemy' ? 'enemy' : 'player'];
  const foeSnapUi = switchedSideInPending.has(foeIdx) ? null : lastTurnState?.[side === 'enemy' ? 'player' : 'enemy'];

  const phase = effectivelyOver ? 'over' : (!canEncode ? 'ready' : (reqSwitchPet ? 'ejection' : state.phase));
  const liveEntry = canEncode && !effectivelyOver ? {
    state,
    liveView,
    sideIdx,
    foeIdx,
    K,
    obsMode,
    encCtx,
    battleId: battle.battle_id,
    round: nextRound,
    phase,
    trigger,
  } : null;
  const snapshotId = storeLiveSnapshot(ctx, liveEntry);

  return {
    battle_id: battle.battle_id,
    snapshot_id: snapshotId,
    team_size: K,
    obs_mode: obsMode,
    trigger,
    round: nextRound,
    phase,
    req_switch_pet: reqSwitchPet,
    result: battle.result,
    obs,
    labels,
    action_meta: actionMeta,
    ui: {
      self_active: summarizeFighterUi(selfF, selfRaw, selfSnapUi, (sideIdx === 0 ? pInfo : eInfo)?.suit?.name, true),
      self_active_slot: state.active[sideIdx],
      self_slots: selfRosterSlots,
      enemy_active: hasStarted ? summarizeFighterUi(foeF, foeRaw, foeSnapUi, (foeIdx === 0 ? pInfo : eInfo)?.suit?.name, true) : null,
      enemy_slots: enemyRosterSlots,
      self_in_vocab: selfF ? ctx.monsterVocab.has(selfF.monsterId) : false,
      enemy_in_vocab: (foeF && hasStarted) ? ctx.monsterVocab.has(foeF.monsterId) : false,
      self_sim_ready: selfF ? ctx.rosterById.has(selfF.monsterId) : false,
      enemy_sim_ready: (foeF && hasStarted) ? ctx.rosterById.has(foeF.monsterId) : false,
    },
  };
}
