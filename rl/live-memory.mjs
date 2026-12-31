/**
 * Real-Battle Fog-of-War & Public Turn-History Tracker (`rl/live-memory.mjs`).
 *
 * Tracks ONLY information legally observable by a real Seer Peak 6v6 player:
 *   - Which opponent team slots have appeared on the field (`revealed[k]`)
 *   - Last-seen HP / MaxHP of revealed opponent slots (persisted in memory when they switch out!)
 *   - Opponent moves actually observed in battle (`revealedMoves[k]`)
 *   - Legally inferred speed comparison between (mySlot, foeSlot) whenever both sides used
 *     equal-priority moves in the same turn (accounting for public speed stages)
 *   - Previous turn's public combat log (who acted first, equal-prio race, foe's move category
 *     & priority, actual HP+shield damage dealt & received ratios, switch flags)
 *   - Public neutral species baseline stats (computed strictly from public monster base stats,
 *     NEVER leaking hidden EV/nature/title/goggle builds!)
 */
import {isTeamBattle} from '../simulator/engine.mjs';

export const HISTORY_LEN = 6;

// Precomputed `${a}:${b}` keys for 6v6 slots (avoids template string allocation on hot paths).
export const SLOT_PAIR_KEYS = (() => {
  const tbl = new Array(8);
  for (let a = 0; a < 8; a++) {
    const row = new Array(8);
    for (let b = 0; b < 8; b++) row[b] = `${a}:${b}`;
    tbl[a] = row;
  }
  return tbl;
})();

export function slotPairKey(a, b) {
  return (a >= 0 && a < 8 && b >= 0 && b < 8) ? SLOT_PAIR_KEYS[a][b] : `${a}:${b}`;
}

const _neutralStatsCache = new WeakMap();

/**
 * Compute public neutral baseline panel stats for a monster strictly from its public base stats.
 * Zero dependence on hidden EV spread, nature, title, or goggle configuration.
 */
export function getPublicNeutralStats(monster) {
  if (!monster) return {atk: 360, def: 320, spAtk: 360, spDef: 320, spd: 340};
  let cached = _neutralStatsCache.get(monster);
  if (cached) return cached;
  // Standard lv100 neutral baseline (base*2 + 31 + 5 + typical neutral stamp/equipment average)
  const calc = (base, extra) => Math.floor((Number(base) || 100) * 2 + 36 + extra);
  cached = {
    atk: calc(monster.Atk, 70),
    def: calc(monster.Def, 85),
    spAtk: calc(monster.SpAtk, 70),
    spDef: calc(monster.SpDef, 85),
    spd: calc(monster.Spd, 70),
  };
  _neutralStatsCache.set(monster, cached);
  return cached;
}

export function emptyLastTurn() {
  return {
    hasPrev: 0,
    selfWentFirst: 0,
    equalPrioRace: 0,
    foePhys: 0,
    foeSpec: 0,
    foeStatus: 0,
    foeSwitchOrItem: 0,
    foeMovePrio: 0,
    foeDmgDealtRatio: 0,
    selfDmgDealtRatio: 0,
    selfSwitched: 0,
    foeSwitched: 0,
  };
}

/**
 * Create an initial Fog-of-War `liveView` for a translated battle/live snapshot.
 */
export function createInitialLiveView(K, selfTeam, foeTeam, {obsMode = 'live', activeFoeSlot = 0, hasStarted = true} = {}) {
  const revealed = new Array(foeTeam.length).fill(obsMode !== 'live');
  if (hasStarted && activeFoeSlot >= 0 && activeFoeSlot < revealed.length) {
    revealed[activeFoeSlot] = true;
  }
  return {
    K,
    revealed,
    lastSeenHp: foeTeam.map(f => f.maxHp),
    lastSeenMaxHp: foeTeam.map(f => f.maxHp),
    revealedMoves: Array.from({length: foeTeam.length}, () => new Set()),
    foeMoveCasts: Array.from({length: foeTeam.length}, () => new Map()),
    selfCastCounts: new Array(selfTeam.length).fill(0),
    foeCastCounts: new Array(foeTeam.length).fill(0),
    speedRel: new Map(),
    history: [],
    lastTurn: emptyLastTurn(),
  };
}

/**
 * Copy-on-write clone of a Fog-of-War `liveView` (single canonical implementation shared by
 * `translate.mjs`, `online_search.mjs`, and `bridge.mjs`).
 *
 * - History records & `lastTurn` are treated as immutable once created, so only the shallow
 *   `history` array is copied (zero `{...h}` object spreads per clone).
 * - `revealedMoves` Sets and `speedRel` Map are shared via copy-on-write flags (`_cowRevMask`,
 *   `_cowSpeedRel`) on BOTH parent and clone, materialized lazily in `commitPostStepMemory`
 *   only when a new move ID or speed relation is actually added/changed.
 */
export function cloneLiveView(lv) {
  if (!lv) return null;
  const revMoves = lv.revealedMoves;
  const len = revMoves ? revMoves.length : 0;
  const fullMask = len > 0 ? ((1 << len) - 1) : 0;
  const foeMoveCasts = lv.foeMoveCasts;
  const castsLen = foeMoveCasts ? foeMoveCasts.length : 0;
  const fullCastsMask = castsLen > 0 ? ((1 << castsLen) - 1) : 0;
  lv._cowRevMask = fullMask;
  lv._cowCastsMask = fullCastsMask;
  lv._cowSpeedRel = true;
  return {
    K: lv.K,
    revealed: lv.revealed.slice(),
    lastSeenHp: lv.lastSeenHp.slice(),
    lastSeenMaxHp: lv.lastSeenMaxHp.slice(),
    revealedMoves: revMoves ? revMoves.slice() : [],
    foeMoveCasts: foeMoveCasts ? foeMoveCasts.slice() : [],
    selfCastCounts: lv.selfCastCounts ? lv.selfCastCounts.slice() : [],
    foeCastCounts: lv.foeCastCounts ? lv.foeCastCounts.slice() : [],
    speedRel: lv.speedRel || new Map(),
    history: lv.history ? lv.history.slice() : [],
    lastTurn: lv.lastTurn || null,
    _cowRevMask: fullMask,
    _cowCastsMask: fullCastsMask,
    _cowSpeedRel: true,
  };
}

function createSideView(state, viewerSide) {
  const foeSide = 1 - viewerSide;
  const hasTeams = isTeamBattle(state);
  const K = hasTeams ? state.teams[foeSide].length : 1;
  const foeTeam = hasTeams ? state.teams[foeSide] : [state.fighters[foeSide]];
  const foeAct = hasTeams ? (state.active?.[foeSide] ?? 0) : 0;

  const revealed = new Array(K).fill(false);
  const lastSeenHp = new Array(K).fill(0);
  const lastSeenMaxHp = new Array(K).fill(1);
  const revealedMoves = Array.from({length: K}, () => new Set());
  const foeMoveCasts = Array.from({length: K}, () => new Map());
  const selfCastCounts = new Array(K).fill(0);
  const foeCastCounts = new Array(K).fill(0);
  // Map key `${mySlot}:${foeSlot}` -> +1 (self faster at equal stage), -1 (self slower), 0 (unknown)
  const speedRel = new Map();

  if (foeTeam[foeAct]) {
    revealed[foeAct] = true;
    lastSeenHp[foeAct] = Math.max(0, foeTeam[foeAct].hp ?? 0);
    lastSeenMaxHp[foeAct] = Math.max(1, foeTeam[foeAct].maxHp ?? 1);
  }

  return {
    K,
    revealed,
    lastSeenHp,
    lastSeenMaxHp,
    revealedMoves,
    foeMoveCasts,
    selfCastCounts,
    foeCastCounts,
    speedRel,
    lastTurn: emptyLastTurn(),
    history: [], // most-recent-first array of up to HISTORY_LEN turn records
  };
}

/** Create per-battle Fog-of-War memory for both sides [side0View, side1View]. */
export function createLiveMemory(state) {
  if (!state) return [null, null];
  return [createSideView(state, 0), createSideView(state, 1)];
}

function syncActiveFoe(view, state, viewerSide) {
  if (!view || !state) return;
  const foeSide = 1 - viewerSide;
  const hasTeams = isTeamBattle(state);
  const foeTeam = hasTeams ? state.teams[foeSide] : [state.fighters[foeSide]];
  const foeAct = hasTeams ? (state.active?.[foeSide] ?? 0) : 0;
  const f = foeTeam[foeAct];
  if (f) {
    view.revealed[foeAct] = true;
    view.lastSeenHp[foeAct] = Math.max(0, f.hp ?? 0);
    view.lastSeenMaxHp[foeAct] = Math.max(1, f.maxHp ?? 1);
  }
  // If any slot is dead, its death status is publicly visible on the Pokéball bar
  for (let k = 0; k < foeTeam.length; k++) {
    if (foeTeam[k] && foeTeam[k].hp <= 0) {
      view.lastSeenHp[k] = 0;
    }
  }
}

/**
 * Capture lightweight pre-step scalars BEFORE `stepBattle(..., inPlaceClone)` mutates `prevState`.
 */
export function capturePreStepSnapshot(prevState, engActions, data, moveById) {
  if (!prevState) return null;
  const hasTeams = isTeamBattle(prevState);
  if (prevState.phase === 'switch') {
    return {isSwitchPhase: true, hasTeams};
  }
  const [eng0, eng1] = engActions;
  const isMove0 = typeof eng0 === 'number';
  const isMove1 = typeof eng1 === 'number';
  const mv0 = isMove0 ? moveById.get(eng0) : null;
  const mv1 = isMove1 ? moveById.get(eng1) : null;
  const isSwitch0 = Boolean(eng0 && typeof eng0 === 'object' && eng0.type === 'switch');
  const isSwitch1 = Boolean(eng1 && typeof eng1 === 'object' && eng1.type === 'switch');
  const isItem0 = Boolean(eng0 && typeof eng0 === 'object' && eng0.type === 'item');
  const isItem1 = Boolean(eng1 && typeof eng1 === 'object' && eng1.type === 'item');
  const actBefore0 = hasTeams ? (prevState.active?.[0] ?? 0) : 0;
  const actBefore1 = hasTeams ? (prevState.active?.[1] ?? 0) : 0;
  const f0 = prevState.fighters[0];
  const f1 = prevState.fighters[1];

  let firstSide = -1;
  if (isSwitch0 && !isSwitch1) {
    firstSide = 0;
  } else if (isSwitch1 && !isSwitch0) {
    firstSide = 1;
  }

  const prio0 = mv0 ? Number(mv0.Priority ?? 0) : 0;
  const prio1 = mv1 ? Number(mv1.Priority ?? 0) : 0;

  return {
    isSwitchPhase: false,
    hasTeams,
    eng0,
    eng1,
    mv0,
    mv1,
    isSwitch0,
    isSwitch1,
    isItem0,
    isItem1,
    actBefore0,
    actBefore1,
    petId0: Number(f0?.monsterId ?? 0),
    petId1: Number(f1?.monsterId ?? 0),
    aliveBefore0: (f0?.hp ?? 0) > 0,
    aliveBefore1: (f1?.hp ?? 0) > 0,
    firstSide,
    equalPrioRace: (isMove0 && isMove1 && prio0 === prio1) ? 1 : 0,
    hpShieldBefore0: (f0?.hp ?? 0) + (f0?.shield ?? 0),
    hpShieldBefore1: (f1?.hp ?? 0) + (f1?.shield ?? 0),
    maxHpBefore0: Math.max(1, f0?.maxHp ?? 1),
    maxHpBefore1: Math.max(1, f1?.maxHp ?? 1),
    spdStage0: f0?.stages?.spd ?? 0,
    spdStage1: f1?.stages?.spd ?? 0,
  };
}

/**
 * Commit post-step Fog-of-War memory update using a pre-step snapshot (100% safe with `inPlaceClone`).
 */
export function commitPostStepMemory(mem, snap, nextState) {
  if (!mem || !snap || !nextState) return;
  if (snap.isSwitchPhase) {
    syncActiveFoe(mem[0], nextState, 0);
    syncActiveFoe(mem[1], nextState, 1);
    return;
  }

  const resolvedFirstSide = (nextState._lastTurnFirstSide === 0 || nextState._lastTurnFirstSide === 1)
    ? nextState._lastTurnFirstSide
    : snap.firstSide;
  const equalPrioRace = (snap.equalPrioRace && resolvedFirstSide >= 0 && !nextState._lastTurnBothForcedFirst) ? 1 : 0;
  if (
    nextState.challengerKnown === false
    && (nextState._lastTurnBothForcedFirst || nextState._lastTurnBothItems)
  ) {
    nextState.challengerKnown = true;
  }
  const hasTeams = snap.hasTeams;
  const fAfter0 = hasTeams ? nextState.teams[0][snap.actBefore0] : nextState.fighters[0];
  const fAfter1 = hasTeams ? nextState.teams[1][snap.actBefore1] : nextState.fighters[1];
  const dmgTo0 = snap.isSwitch0 ? 0 : Math.max(0, snap.hpShieldBefore0 - ((fAfter0?.hp ?? 0) + (fAfter0?.shield ?? 0)));
  const dmgTo1 = snap.isSwitch1 ? 0 : Math.max(0, snap.hpShieldBefore1 - ((fAfter1?.hp ?? 0) + (fAfter1?.shield ?? 0)));

  for (let side = 0; side < 2; side++) {
    const view = mem[side];
    if (!view) continue;
    const foeSide = 1 - side;
    const mySlotBefore = side === 0 ? snap.actBefore0 : snap.actBefore1;
    const foeSlotBefore = side === 0 ? snap.actBefore1 : snap.actBefore0;
    const myEng = side === 0 ? snap.eng0 : snap.eng1;
    const foeEng = side === 0 ? snap.eng1 : snap.eng0;
    const foeMv = side === 0 ? snap.mv1 : snap.mv0;
    const mySwitched = side === 0 ? snap.isSwitch0 : snap.isSwitch1;
    const foeSwitched = side === 0 ? snap.isSwitch1 : snap.isSwitch0;
    const myIsItem = side === 0 ? snap.isItem0 : snap.isItem1;
    const foeIsItem = side === 0 ? snap.isItem1 : snap.isItem0;
    const myPetId = side === 0 ? snap.petId0 : snap.petId1;
    const foePetId = side === 0 ? snap.petId1 : snap.petId0;
    const myAliveBefore = side === 0 ? snap.aliveBefore0 : snap.aliveBefore1;
    const foeAliveBefore = side === 0 ? snap.aliveBefore1 : snap.aliveBefore0;
    const myAfter = side === 0 ? fAfter0 : fAfter1;
    const foeAfter = side === 0 ? fAfter1 : fAfter0;
    const foeDmgDealt = side === 0 ? dmgTo0 : dmgTo1;
    const selfDmgDealt = side === 0 ? dmgTo1 : dmgTo0;
    const myMaxHp = side === 0 ? snap.maxHpBefore0 : snap.maxHpBefore1;
    const foeMaxHp = side === 0 ? snap.maxHpBefore1 : snap.maxHpBefore0;

    if (typeof myEng === 'number' && view.selfCastCounts && mySlotBefore < view.selfCastCounts.length) {
      view.selfCastCounts[mySlotBefore] += 1;
    }
    if (typeof foeEng === 'number') {
      const revSet = view.revealedMoves[foeSlotBefore];
      if (revSet && !revSet.has(foeEng)) {
        const bit = 1 << foeSlotBefore;
        if ((view._cowRevMask & bit) !== 0) {
          const clonedSet = new Set(revSet);
          clonedSet.add(foeEng);
          view.revealedMoves[foeSlotBefore] = clonedSet;
          view._cowRevMask &= ~bit;
        } else {
          revSet.add(foeEng);
        }
      }
      if (view.foeMoveCasts && foeSlotBefore < view.foeMoveCasts.length) {
        let castMap = view.foeMoveCasts[foeSlotBefore];
        const cBit = 1 << foeSlotBefore;
        if ((view._cowCastsMask & cBit) !== 0) {
          castMap = new Map(castMap);
          view.foeMoveCasts[foeSlotBefore] = castMap;
          view._cowCastsMask &= ~cBit;
        }
        castMap.set(foeEng, (castMap.get(foeEng) ?? 0) + 1);
      }
      if (view.foeCastCounts && foeSlotBefore < view.foeCastCounts.length) {
        view.foeCastCounts[foeSlotBefore] += 1;
      }
    } else if (foeIsItem && foeEng?.item === 'pp' && view.foeMoveCasts && foeSlotBefore < view.foeMoveCasts.length) {
      const castMap = view.foeMoveCasts[foeSlotBefore];
      if (castMap && castMap.size > 0) {
        const cBit = 1 << foeSlotBefore;
        if ((view._cowCastsMask & cBit) !== 0) {
          view.foeMoveCasts[foeSlotBefore] = new Map();
          view._cowCastsMask &= ~cBit;
        } else {
          castMap.clear();
        }
      }
    }

    if (equalPrioRace) {
      const mySpdStage = side === 0 ? snap.spdStage0 : snap.spdStage1;
      const foeSpdStage = side === 0 ? snap.spdStage1 : snap.spdStage0;
      const selfFaster = resolvedFirstSide === side;
      let newVal = 0;
      if (selfFaster && mySpdStage <= foeSpdStage) newVal = 1;
      else if (!selfFaster && mySpdStage >= foeSpdStage) newVal = -1;
      if (newVal !== 0) {
        const key = slotPairKey(mySlotBefore, foeSlotBefore);
        if (view.speedRel.get(key) !== newVal) {
          if (view._cowSpeedRel) {
            view.speedRel = new Map(view.speedRel);
            view._cowSpeedRel = false;
          }
          view.speedRel.set(key, newVal);
        }
      }
    }

    const foeTeamAfter = hasTeams ? nextState.teams[foeSide] : [nextState.fighters[foeSide]];
    if (foeTeamAfter[foeSlotBefore]) {
      view.revealed[foeSlotBefore] = true;
      view.lastSeenHp[foeSlotBefore] = Math.max(0, foeTeamAfter[foeSlotBefore].hp ?? 0);
      view.lastSeenMaxHp[foeSlotBefore] = Math.max(1, foeTeamAfter[foeSlotBefore].maxHp ?? 1);
    }
    syncActiveFoe(view, nextState, side);

    const cat = foeMv ? Number(foeMv.Category) : 0;
    const selfWentFirst = resolvedFirstSide < 0 ? 0 : (resolvedFirstSide === side ? 1 : -1);
    const foeDmgRatio = Math.min(2, foeDmgDealt / myMaxHp);
    const selfDmgRatio = Math.min(2, selfDmgDealt / foeMaxHp);
    view.lastTurn = {
      hasPrev: 1,
      selfWentFirst,
      equalPrioRace,
      foePhys: cat === 1 ? 1 : 0,
      foeSpec: cat === 2 ? 1 : 0,
      foeStatus: cat === 4 ? 1 : 0,
      foeSwitchOrItem: (foeSwitched || foeIsItem) ? 1 : 0,
      foeMovePrio: foeMv ? Number(foeMv.Priority ?? 0) / 5 : 0,
      foeDmgDealtRatio: foeDmgRatio,
      selfDmgDealtRatio: selfDmgRatio,
      selfSwitched: mySwitched ? 1 : 0,
      foeSwitched: foeSwitched ? 1 : 0,
    };

    const failed0 = Boolean(nextState.lastTurnSkillFailed?.[0]);
    const failed1 = Boolean(nextState.lastTurnSkillFailed?.[1]);
    if (!Array.isArray(view.history)) view.history = [];
    view.history.unshift({
      valid: 1,
      mySlot: mySlotBefore,
      foeSlot: foeSlotBefore,
      myPetId,
      foePetId,
      myActKind: typeof myEng === 'number' ? 0 : (mySwitched ? 1 : (myIsItem ? 2 : 3)),
      foeActKind: typeof foeEng === 'number' ? 0 : (foeSwitched ? 1 : (foeIsItem ? 2 : 3)),
      myMoveId: typeof myEng === 'number' ? myEng : 0,
      foeMoveId: typeof foeEng === 'number' ? foeEng : 0,
      selfWentFirst,
      equalPrioRace,
      selfDmgRatio,
      foeDmgRatio,
      selfDied: myAliveBefore && (myAfter?.hp ?? 0) <= 0 ? 1 : 0,
      foeDied: foeAliveBefore && (foeAfter?.hp ?? 0) <= 0 ? 1 : 0,
      mySkillFailed: (side === 0 ? failed0 : failed1) ? 1 : 0,
      foeSkillFailed: (side === 0 ? failed1 : failed0) ? 1 : 0,
    });
    if (view.history.length > HISTORY_LEN) {
      view.history.length = HISTORY_LEN;
    }
  }
}

/**
 * Update Fog-of-War memory after a `stepBattle(prevState, [eng0, eng1], ...)` transition (immutable prevState).
 */
export function updateLiveMemory(mem, prevState, engActions, nextState, data, moveById) {
  const snap = capturePreStepSnapshot(prevState, engActions, data, moveById);
  commitPostStepMemory(mem, snap, nextState);
}
