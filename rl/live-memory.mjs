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
import {actingOrder, isTeamBattle} from '../simulator/engine.mjs';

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

function emptyLastTurn() {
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
    speedRel,
    lastTurn: emptyLastTurn(),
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
  const actBefore0 = hasTeams ? (prevState.active?.[0] ?? 0) : 0;
  const actBefore1 = hasTeams ? (prevState.active?.[1] ?? 0) : 0;
  const f0 = prevState.fighters[0];
  const f1 = prevState.fighters[1];

  let firstSide = -1;
  if (isMove0 && isMove1) {
    try {
      firstSide = actingOrder(prevState, [eng0, eng1], data)[0];
    } catch {
      firstSide = -1;
    }
  } else if (isSwitch0 && !isSwitch1) {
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
    actBefore0,
    actBefore1,
    firstSide,
    equalPrioRace: (isMove0 && isMove1 && prio0 === prio1 && firstSide >= 0) ? 1 : 0,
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
    const foeEng = side === 0 ? snap.eng1 : snap.eng0;
    const foeMv = side === 0 ? snap.mv1 : snap.mv0;
    const mySwitched = side === 0 ? snap.isSwitch0 : snap.isSwitch1;
    const foeSwitched = side === 0 ? snap.isSwitch1 : snap.isSwitch0;
    const foeDmgDealt = side === 0 ? dmgTo0 : dmgTo1;
    const selfDmgDealt = side === 0 ? dmgTo1 : dmgTo0;
    const myMaxHp = side === 0 ? snap.maxHpBefore0 : snap.maxHpBefore1;
    const foeMaxHp = side === 0 ? snap.maxHpBefore1 : snap.maxHpBefore0;

    if (typeof foeEng === 'number' && view.revealedMoves[foeSlotBefore]) {
      view.revealedMoves[foeSlotBefore].add(foeEng);
    }

    if (snap.equalPrioRace) {
      const mySpdStage = side === 0 ? snap.spdStage0 : snap.spdStage1;
      const foeSpdStage = side === 0 ? snap.spdStage1 : snap.spdStage0;
      const selfFaster = snap.firstSide === side;
      const key = `${mySlotBefore}:${foeSlotBefore}`;
      if (selfFaster && mySpdStage <= foeSpdStage) view.speedRel.set(key, 1);
      else if (!selfFaster && mySpdStage >= foeSpdStage) view.speedRel.set(key, -1);
    }

    const foeTeamAfter = hasTeams ? nextState.teams[foeSide] : [nextState.fighters[foeSide]];
    if (foeTeamAfter[foeSlotBefore]) {
      view.revealed[foeSlotBefore] = true;
      view.lastSeenHp[foeSlotBefore] = Math.max(0, foeTeamAfter[foeSlotBefore].hp ?? 0);
      view.lastSeenMaxHp[foeSlotBefore] = Math.max(1, foeTeamAfter[foeSlotBefore].maxHp ?? 1);
    }
    syncActiveFoe(view, nextState, side);

    const cat = foeMv ? Number(foeMv.Category) : 0;
    view.lastTurn = {
      hasPrev: 1,
      selfWentFirst: snap.firstSide < 0 ? 0 : (snap.firstSide === side ? 1 : -1),
      equalPrioRace: snap.equalPrioRace,
      foePhys: cat === 1 ? 1 : 0,
      foeSpec: cat === 2 ? 1 : 0,
      foeStatus: cat === 4 ? 1 : 0,
      foeSwitchOrItem: (foeSwitched || (foeEng && typeof foeEng === 'object' && foeEng.type === 'item')) ? 1 : 0,
      foeMovePrio: foeMv ? Number(foeMv.Priority ?? 0) / 5 : 0,
      foeDmgDealtRatio: Math.min(2, foeDmgDealt / myMaxHp),
      selfDmgDealtRatio: Math.min(2, selfDmgDealt / foeMaxHp),
      selfSwitched: mySwitched ? 1 : 0,
      foeSwitched: foeSwitched ? 1 : 0,
    };
  }
}

/**
 * Update Fog-of-War memory after a `stepBattle(prevState, [eng0, eng1], ...)` transition (immutable prevState).
 */
export function updateLiveMemory(mem, prevState, engActions, nextState, data, moveById) {
  const snap = capturePreStepSnapshot(prevState, engActions, data, moveById);
  commitPostStepMemory(mem, snap, nextState);
}
