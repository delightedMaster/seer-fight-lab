/**
 * Observation-to-Simulator Hydration & Observed Replay Reconciliation (`rl/capture/hydrate.mjs`).
 *
 * Bridges translated live capture states with `simulator/engine.mjs`:
 *   - `buildSimFighterConfig`: builds valid `createBattle()` fighter specs from live pets
 *   - `createObservedReplaySim`: initializes the Single-Source-of-Truth observed replay sim
 *   - `buildObservedTurnInput`: packages captured actions & end-of-turn server snapshots for `replayObservedTurn`
 *   - `syncReplayStateToLiveState`: merges authoritative server facts with engine-inferred hidden states
 *   - `hydrateSimState`: hydrates a live snapshot into an executable simulator state for search / MCTS
 */
import {
  skillPools,
  createBattle,
  isPlayableMonsterId,
  getMoveById,
  markObservedInitialEffects,
} from '../../simulator/engine.mjs';
import {isMoveStoneMoveId} from '../../simulator/equipment/index.mjs';
import {reconcileDihuangRoleStats} from '../../simulator/spirits/4950-dihuangzhirong.mjs';
import {AUTH_SIGN_EFFECT_OPS, reconcileTreeSeaOwner} from './protocol.mjs';
import {findPetSlot, isActionFailed, resolveActionIndex} from './normalize.mjs';

export function buildSimFighterConfig(liveF, isSelf, ctx) {
  const rawId = Number(liveF?.monsterId ?? 0);
  const rawMon = ctx.monsterById.get(rawId);
  const rawPools = rawMon ? skillPools(rawMon) : null;
  const playable = isPlayableMonsterId(rawId) && Boolean(rawMon) && (rawPools?.regular?.length ?? 0) >= 4;
  const monId = playable ? rawId : (ctx.roster?.[0]?.monsterId ?? 1);
  const mon = ctx.monsterById.get(monId);
  const entry = playable ? (ctx.rosterById?.get(monId) ?? null) : null;

  const pools = mon ? skillPools(mon) : {regular: [], fifth: []};
  const regularSet = new Set(pools.regular);
  const fifthSet = new Set(pools.fifth);
  const regIds = [];
  let fifthId = null;
  let stoneCount = 0;

  const pushMoveId = id => {
    const mid = Number(id);
    if (!mid) return;
    if (fifthSet.has(mid)) {
      if (fifthId == null && ctx.moveById.has(mid)) fifthId = mid;
      return;
    }
    if (isMoveStoneMoveId(mid)) {
      if (stoneCount < 1 && getMoveById(ctx.data, mid) && !regIds.includes(mid) && regIds.length < 4) {
        regIds.push(mid);
        stoneCount++;
      }
      return;
    }
    if (regularSet.has(mid) && ctx.moveById.has(mid) && !regIds.includes(mid) && regIds.length < 4) {
      regIds.push(mid);
    }
  };

  if (playable) {
    for (const m of liveF?.moves || []) pushMoveId(m.id);
  }
  if (entry?.moveIds) {
    for (const id of entry.moveIds) {
      if (regIds.length >= 4 && (isSelf || fifthId != null)) break;
      if (isSelf && fifthSet.has(Number(id))) continue;
      pushMoveId(id);
    }
  }
  if (regIds.length < 4) {
    for (let i = pools.regular.length - 1; i >= 0 && regIds.length < 4; i--) {
      pushMoveId(pools.regular[i]);
    }
  }
  if (fifthId == null && pools.fifth.length > 0 && !isSelf) {
    pushMoveId(pools.fifth[pools.fifth.length - 1]);
  }
  const moveIds = fifthId != null ? [...regIds, fifthId] : regIds;

  const cfg = {
    monsterId: monId,
    level: Number(liveF?.level || 100),
    moveIds,
    stats: {
      hp: Math.max(1, Number(liveF?.maxHp || 1000)),
      atk: Math.max(1, Number(liveF?.stats?.atk || 380)),
      def: Math.max(1, Number(liveF?.stats?.def || 320)),
      spAtk: Math.max(1, Number(liveF?.stats?.spAtk || 380)),
      spDef: Math.max(1, Number(liveF?.stats?.spDef || 320)),
      spd: Math.max(1, Number(liveF?.stats?.spd || 340)),
    },
  };
  if (monId === 4358 && liveF?.soulEffectId === 1942) {
    // 4358 杰特洛 effect_id:1942 对应无伙伴基础魂印 effectIcon:1583（先制+1、3项消回合不吸PP、回1/3）
    cfg.soul = {id: 'effectIcon:1583', mode: entry?.soulMode || 'complete'};
  } else if (entry?.config?.soul) {
    cfg.soul = {...entry.config.soul};
  } else if (entry?.soulId) {
    cfg.soul = {id: entry.soulId, mode: entry.soulMode || 'complete'};
  }
  if (entry?.isAdv != null) {
    cfg.isAdv = entry.isAdv;
  }
  if (liveF?.equipment?.suit?.id) {
    cfg.equipment = {suit: liveF.equipment.suit.id};
  }
  if (liveF?.resistance) {
    cfg.resistance = liveF.resistance;
  }
  return cfg;
}

/**
 * Create a real hydrated simulator battle for Single-Source-of-Truth Observed Replay.
 */
export function createObservedReplaySim(state, sideIdx, ctx) {
  if (!state?.teams?.[0]?.length || !state?.teams?.[1]?.length) return null;
  const teamCfgs = [
    state.teams[0].map(f => buildSimFighterConfig(f, sideIdx === 0, ctx)),
    state.teams[1].map(f => buildSimFighterConfig(f, sideIdx === 1, ctx)),
  ];
  const sim = createBattle({
    teams: teamCfgs,
    active: [...state.active],
    seed: 1,
    mode: 'experimental',
    maxRounds: state.maxRounds || 49,
    challenger: state.challenger ?? 0,
    skipLimitations: true,
  }, ctx.data);
  for (let s = 0; s < 2; s++) {
    for (let k = 0; k < state.teams[s].length; k++) {
      const lf = state.teams[s][k];
      const sf = sim.teams[s][k];
      if (!lf || !sf) continue;
      sf.maxHp = Math.max(1, Number(lf.maxHp || sf.maxHp));
      sf.tempMaxHp = Math.max(0, Number(lf.tempMaxHp || 0));
      const sideTree = state.treeSea?.[s];
      if (sf.monsterId === 3739 && sideTree?.active && Number(sideTree.tempMaxHp || 0) > 0) {
        reconcileTreeSeaOwner(sf, sideTree.tempMaxHp);
      }
      sf.hp = Math.max(0, Math.min(sf.maxHp + (sf.tempMaxHp || 0), Number(lf.hp ?? sf.maxHp)));
      if (lf.type) {
        if (sf.type && Number(lf.type) !== Number(sf.type)) sf.baseType ??= sf.type;
        sf.type = Number(lf.type);
      }
    }
  }
  markObservedInitialEffects(sim);
  return sim;
}

export function buildObservedTurnInput(turnRec, state, activeBefore, hpBefore, ctx, opts = null) {
  const switches = [];
  const postSkillSwitches = [];
  const skills = [];
  const itemSides = [];
  const ppItemSides = [];
  const itemHpAfter = [null, null];
  const switchSeenSides = new Set();
  for (const a of turnRec.actions || []) {
    const sIdx = a.side === 'enemy' ? 1 : 0;
    if (a.action_type === 'switch') {
      const slot = findPetSlot(state.teams[sIdx], {
        catchTime: Number(a.to_catch_time ?? 0),
        petId: Number(a.to_pet_id ?? 0),
      });
      if (slot >= 0) {
        const hasSkillSameTurn = (turnRec.actions || []).some(
          x => x.side === a.side && (x.action_type === 'skill' || x.action_type === 'item' || (!x.action_type && Number(x.skill_id ?? 0) > 0)),
        );
        const oppActiveBefore = state.teams?.[1 - sIdx]?.[activeBefore?.[1 - sIdx]];
        const isStarterExpel = Number(turnRec.turn ?? 0) === 1 && oppActiveBefore?.monsterId === 3788;
        const aliveBefore = Number(hpBefore?.[sIdx] ?? 1) > 0;
        const swRec = {
          side: sIdx,
          slot,
          forced: Boolean(!aliveBefore),
          expelled: Boolean(aliveBefore && (hasSkillSameTurn || isStarterExpel || skills.length > 0)),
          hp: a.hp != null ? Number(a.hp) : null,
          maxHp: a.max_hp ? Number(a.max_hp) : null,
        };
        if (skills.length > 0) {
          postSkillSwitches.push({...swRec, afterSkillIndex: skills.length - 1});
        } else {
          switches.push(swRec);
        }
        switchSeenSides.add(sIdx);
      }
    } else if (a.action_type === 'item') {
      if (!itemSides.includes(sIdx)) itemSides.push(sIdx);
      if (resolveActionIndex(state.teams[sIdx], state.active[sIdx], a, ctx?.moveById) === 6 && !ppItemSides.includes(sIdx)) {
        ppItemSides.push(sIdx);
      }
      if (a.hp != null && Number.isFinite(Number(a.hp))) {
        itemHpAfter[sIdx] = Number(a.hp);
      }
    } else if (a.action_type === 'skill' || (!a.action_type && Number(a.skill_id ?? 0) > 0)) {
      const sid = Number(a.skill_id ?? 0);
      if (sid > 0) {
        skills.push({
          side: sIdx,
          moveId: sid,
          failed: isActionFailed(a),
          voided: Boolean(Array.isArray(a.skill_result) && a.skill_result.includes(1)),
          hitEffectsDisabled: Boolean(Array.isArray(a.skill_result) && a.skill_result.includes(2) && !a.skill_result.includes(1)),
          damage: Number(a.damage ?? 0),
          crit: Boolean(a.crit || a.is_crit),
          targetHpAfter: a.target_hp != null ? Number(a.target_hp) : null,
          attackerHpAfter: a.attacker_hp != null ? Number(a.attacker_hp) : null,
          attackerStages: a.stages || null,
        });
      }
    }
  }
  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    if (switchSeenSides.has(sIdx)) continue;
    const hpRec = turnRec.hp?.[sName];
    if (hpRec?.pet_id) {
      const slot = findPetSlot(state.teams[sIdx], {petId: Number(hpRec.pet_id)});
      if (slot >= 0 && slot !== activeBefore[sIdx]) {
        const swRec = {
          side: sIdx,
          slot,
          forced: Boolean(Number(hpBefore?.[sIdx] ?? 1) <= 0),
          hp: hpRec.hp != null ? Number(hpRec.hp) : null,
          maxHp: hpRec.max_hp ? Number(hpRec.max_hp) : null,
        };
        if (skills.length > 0) {
          postSkillSwitches.push({...swRec, afterSkillIndex: skills.length - 1});
        } else {
          switches.push(swRec);
        }
      }
    }
  }

  const endSnapshots = [null, null];
  const lockedBenchSlots = [null, null];
  for (const sName of ['player', 'enemy']) {
    const sIdx = sName === 'enemy' ? 1 : 0;
    const f = state.teams[sIdx][state.active[sIdx]];
    const rawSnap = turnRec.state?.[sName] || turnRec.hp?.[sName];
    const benchList = Array.isArray(rawSnap?.bench_hp) ? rawSnap.bench_hp : null;
    if (benchList) {
      const locked = [];
      for (const b of benchList) {
        if (Number(b.is_lock ?? 0) === 1) {
          const slot = findPetSlot(state.teams[sIdx], {
            catchTime: Number(b.catch_time ?? b.id ?? 0),
            petId: Number(b.pet_id ?? 0),
          });
          if (slot >= 0) locked.push(slot);
        }
      }
      lockedBenchSlots[sIdx] = locked;
    }
    if (!f) continue;
    const snapElemType = Number(turnRec.state?.[sName]?.btl_elemtype ?? 0);
    const hadPostSkillSwitch = postSkillSwitches.some(sw => sw.side === sIdx);
    const actType = (!hadPostSkillSwitch && !(snapElemType > 0))
      ? Number((turnRec.actions || []).find(a => a.side === sName && a.action_type === 'skill' && a.pet_type)?.pet_type ?? 0)
      : 0;
    const hasAuthType = Boolean(snapElemType > 0 || actType > 0 || f._hasAuthType);
    if (actType > 0) f.type = actType;
    const authEffects = (f.effects || []).filter(e => e && !e.inferredFromHistory);
    const syncServerMoves = !opts || opts.obsMode !== 'live' || sIdx === opts.sideIdx;
    endSnapshots[sIdx] = {
      hp: f.hp,
      maxHp: f.maxHp,
      tempMaxHp: Math.max(0, Number(f.tempMaxHp || 0)),
      stages: f.stages,
      shield: f.shield,
      barrier: f.barrier,
      statuses: f.statuses,
      type: f.type,
      hasAuthType,
      moves: (syncServerMoves && Array.isArray(f.moves)) ? f.moves.map(m => ({id: m.id, pp: m.pp, maxPp: m.maxPp})) : null,
      effects: authEffects,
      traitState: f._serverTs && Object.keys(f._serverTs).length ? structuredClone(f._serverTs) : null,
      clearedTraitKeys: f._serverClearedTraitKeys?.size ? [...f._serverClearedTraitKeys] : null,
      teamTraitPatches: f._teamTraitPatches?.length ? structuredClone(f._teamTraitPatches) : null,
      hasAuthStatuses: Boolean(rawSnap && (rawSnap.statuses != null || rawSnap.signs != null)),
      hasAuthSigns: Boolean(f._hasAuthSigns),
      authSideState: f._hasAuthSigns
        ? {
            xinMarkTurns: state.sideState?.[sIdx]?.xinMarkTurns ?? 0,
            shenhun: state.sideState?.[sIdx]?.shenhun ? structuredClone(state.sideState[sIdx].shenhun) : null,
            treeSea: state._serverTreeSea?.[sIdx] ? structuredClone(state._serverTreeSea[sIdx]) : null,
          }
        : null,
    };
  }
  return {
    round: Number(turnRec.turn ?? 1),
    switches,
    postSkillSwitches,
    itemSides,
    ppItemSides,
    itemHpAfter,
    skills,
    endSnapshots,
    lockedBenchSlots,
  };
}

export function syncReplayStateToLiveState(replaySim, state) {
  if (!replaySim || !state?.teams) return;
  for (let s = 0; s < 2; s++) {
    for (let k = 0; k < state.teams[s].length; k++) {
      const lf = state.teams[s][k];
      const sf = replaySim.teams?.[s]?.[k];
      if (!lf || !sf) continue;
      const serverTs = lf._serverTs && Object.keys(lf._serverTs).length ? lf._serverTs : null;
      const clearedKeys = lf._serverClearedTraitKeys;
      if (sf.tempMaxHp != null) lf.tempMaxHp = Math.max(0, Number(sf.tempMaxHp || 0));
      lf.traitState = sf.traitState ? structuredClone(sf.traitState) : {};
      if (clearedKeys && clearedKeys.size) {
        for (const ck of clearedKeys) delete lf.traitState[ck];
      }
      if (serverTs) {
        for (const [tk, tv] of Object.entries(serverTs)) {
          if (tk === 'wudao:state' && lf.traitState?.[tk]) {
            const prev = lf.traitState[tk];
            const evolvedInLive = prev.n !== tv.n;
            const nextB = evolvedInLive ? Math.max(0, (prev.b ?? 0) - 1) : (prev.b ?? 0);
            lf.traitState[tk] = { ...structuredClone(tv), b: nextB, l: prev.l ?? 0, steps: prev.steps ?? 0 };
          } else {
            lf.traitState[tk] = structuredClone(tv);
          }
        }
      }
      if (Array.isArray(sf.moves)) {
        const pubPp = {};
        for (const sm of sf.moves) {
          if (sm && sm.id > 0 && typeof sm.pp === 'number') pubPp[Number(sm.id)] = Math.max(0, Number(sm.pp));
        }
        lf._publicPpById = pubPp;
      }
      if (Array.isArray(sf.moves) && Array.isArray(lf.moves)) {
        const simById = new Map(sf.moves.map(m => [Number(m.id), m]));
        for (const lm of lf.moves) {
          const sm = simById.get(Number(lm.id));
          if (!sm) continue;
          if (sm.maxPp === 0) lm.maxPp = 0;
          if (sm.locked) lm.locked = true;
        }
      }
      if (k === state.active[s]) {
        const authFx = (lf.effects || []).filter(e => e && !e.inferredFromHistory);
        const hasAuth48 = authFx.some(e => e.id === 48 || e.immuneStatus);
        const authSignIds = new Set(authFx.filter(e => e.signId != null).map(e => e.signId));
        const authOps = new Set(authFx.map(e => e.spec?.op).filter(Boolean));
        const inferredFx = (sf.effects || [])
          .filter(e => {
            if (!e || e._serverAuth) return false;
            if (hasAuth48 && (e.id === 48 || e.immuneStatus)) return false;
            if (e.signId != null && authSignIds.has(e.signId)) return false;
            if (e.spec?.op && authOps.has(e.spec.op)) return false;
            if (lf._hasAuthSigns && e.spec?.op && AUTH_SIGN_EFFECT_OPS.has(e.spec.op)) return false;
            return true;
          })
          .map(e => ({...e, inferredFromHistory: true}));
        lf.effects = [...authFx, ...inferredFx];
      } else {
        lf.effects = (lf.effects || []).filter(e => e && !e.inferredFromHistory);
      }
    }
  }
  if (Array.isArray(replaySim.sideState)) {
    state.sideState = structuredClone(replaySim.sideState);
  }
  if (Array.isArray(replaySim.treeSea)) {
    state.treeSea = replaySim.treeSea.map(ts => (ts?.active
      ? {active: true, tempMaxHp: Math.max(0, Number(ts.tempMaxHp || 0)), ownerId: ts.ownerId ?? 3739}
      : null));
  }
  if (Array.isArray(state._serverTreeSea)) {
    state.treeSea ??= [null, null];
    for (let s = 0; s < 2; s++) {
      if (state._serverTreeSea[s] !== undefined) {
        state.treeSea[s] = state._serverTreeSea[s] ? structuredClone(state._serverTreeSea[s]) : null;
        const maluo = state.teams?.[s]?.find(m => m && m.monsterId === 3739);
        if (maluo) reconcileTreeSeaOwner(maluo, state.treeSea[s]?.active ? state.treeSea[s].tempMaxHp : 0);
      }
    }
  }
  if (Array.isArray(replaySim.qilingBanished)) {
    state.qilingBanished = structuredClone(replaySim.qilingBanished);
  }
  state.uncertainties = Array.isArray(replaySim.uncertainties) && replaySim.uncertainties.length
    ? structuredClone(replaySim.uncertainties)
    : [];
  if (Array.isArray(state._serverSideState) || Array.isArray(state._serverClearedSideKeys)) {
    state.sideState ??= [{}, {}];
    for (let s = 0; s < 2; s++) {
      const ss = state.sideState[s] || (state.sideState[s] = {});
      const cleared = state._serverClearedSideKeys?.[s];
      if (cleared && cleared.size) {
        for (const ck of cleared) delete ss[ck];
      }
      const authSs = state._serverSideState?.[s];
      if (authSs) {
        for (const [k, v] of Object.entries(authSs)) {
          if (k === 'oscarBlessings') {
            ss.oscarBlessings = {...(ss.oscarBlessings || {}), ...v};
          } else {
            ss[k] = structuredClone(v);
          }
        }
      }
    }
  }
}

export function hydrateSimState(live, ctx, seed) {
  const {state: liveState, sideIdx} = live;
  const teamCfgs = [
    liveState.teams[0].map(f => buildSimFighterConfig(f, sideIdx === 0, ctx)),
    liveState.teams[1].map(f => buildSimFighterConfig(f, sideIdx === 1, ctx)),
  ];
  const sim = createBattle({
    teams: teamCfgs,
    seed: (seed >>> 0),
    mode: 'experimental',
    maxRounds: liveState.maxRounds || 49,
    challenger: liveState.challenger ?? 0,
    skipLimitations: true,
  }, ctx.data);
  sim.challengerKnown = liveState.challengerKnown;

  const isFreshOpening = (liveState.round ?? 0) === 0 && (liveState.active?.[0] ?? 0) === 0 && (liveState.active?.[1] ?? 0) === 0;
  for (let s = 0; s < 2; s++) {
    for (let i = 0; i < liveState.teams[s].length; i++) {
      const lf = liveState.teams[s][i];
      const sf = sim.teams[s][i];
      if (!lf || !sf) continue;
      if (!isFreshOpening) {
        sf.effects = [];
        sf.statuses = [];
      }
      sf.maxHp = Math.max(1, Number(lf.maxHp || sf.maxHp));
      sf.tempMaxHp = Math.max(0, Number(lf.tempMaxHp || 0));
      const sideTree = liveState.treeSea?.[s];
      if (sf.monsterId === 3739 && sideTree?.active && Number(sideTree.tempMaxHp || 0) > 0) {
        reconcileTreeSeaOwner(sf, sideTree.tempMaxHp);
      }
      sf.hp = Math.max(0, Math.min(sf.maxHp + (sf.tempMaxHp || 0), Number(lf.hp ?? sf.maxHp)));
      if (lf.type) {
        if (sf.type && Number(lf.type) !== Number(sf.type)) sf.baseType ??= sf.type;
        sf.type = Number(lf.type);
      }
      const lst = lf.stages || {};
      sf.stages = {
        atk: Number(lst.atk ?? sf.stages?.atk ?? 0),
        def: Number(lst.def ?? sf.stages?.def ?? 0),
        spAtk: Number(lst.spAtk ?? lst.sp_atk ?? sf.stages?.spAtk ?? 0),
        spDef: Number(lst.spDef ?? lst.sp_def ?? sf.stages?.spDef ?? 0),
        spd: Number(lst.spd ?? sf.stages?.spd ?? 0),
        accuracy: Number(lst.accuracy ?? lst.acc ?? sf.stages?.accuracy ?? 0),
      };
      sf.shield = Number(lf.shield ?? 0);
      sf.barrier = Number(lf.barrier ?? 0);
      sf.turnsOnField = Number(lf.turnsOnField ?? 0);
      if (Array.isArray(lf.statuses) && lf.statuses.length) {
        sf.statuses = lf.statuses.map(st => ({...st}));
      }
      if (Array.isArray(lf.effects) && lf.effects.length) {
        const base = (sf.effects || []).filter(
          existing => !lf.effects.some(ne => ne && existing && ne.id === existing.id && ne.spec?.op === existing.spec?.op),
        );
        sf.effects = [...base, ...lf.effects.map(ef => ({...ef}))];
      }
      if (lf._serverClearedTraitKeys && lf._serverClearedTraitKeys.size && sf.traitState) {
        for (const ck of lf._serverClearedTraitKeys) delete sf.traitState[ck];
      }
      if (lf.traitState && Object.keys(lf.traitState).length) {
        const prevDihuangRole = sf.traitState?.['dihuang:role'] ? {...sf.traitState['dihuang:role']} : null;
        sf.traitState = {...(sf.traitState || {}), ...structuredClone(lf.traitState)};
        reconcileDihuangRoleStats(sf, prevDihuangRole);
      }
      if (s === sideIdx && Array.isArray(lf.moves) && lf.moves.length) {
        const liveById = new Map(lf.moves.map(m => [Number(m.id), m]));
        for (const sm of sf.moves || []) {
          const lm = liveById.get(Number(sm.id));
          if (lm) {
            sm.pp = Math.max(0, Number(lm.pp ?? 0));
            if (lm.locked) sm.locked = true;
            if (lm.maxPp === 0) sm.maxPp = 0;
            if (lm.freePp) sm.freePp = true;
          }
        }
      }
      if (lf.resistance) {
        sf.resistance = structuredClone(lf.resistance);
        if (lf.resistance.critPct != null) {
          sf.critResist = Number(lf.resistance.critPct);
        }
      }
    }
  }
  sim.active = [...liveState.active];
  sim.fighters = [sim.teams[0][sim.active[0]], sim.teams[1][sim.active[1]]];
  sim.phase = liveState.phase;
  sim.pendingSwitch = [...(liveState.pendingSwitch || [false, false])];
  if (Array.isArray(liveState.sideState)) {
    sim.sideState = structuredClone(liveState.sideState);
  }
  if (Array.isArray(liveState.treeSea)) {
    sim.treeSea = liveState.treeSea.map((ts, s) => {
      if (!ts?.active) return null;
      const owner = sim.teams?.[s]?.find(m => m && m.monsterId === (ts.ownerId ?? 3739)) || null;
      return {
        active: true,
        tempMaxHp: Math.max(0, Number(ts.tempMaxHp || owner?.tempMaxHp || 0)),
        ownerId: ts.ownerId ?? 3739,
        ...(owner ? {owner} : {}),
      };
    });
  }
  if (Array.isArray(liveState.qilingBanished)) {
    sim.qilingBanished = structuredClone(liveState.qilingBanished);
  }
  if (Array.isArray(liveState.uncertainties) && liveState.uncertainties.length) {
    sim.uncertainties = structuredClone(liveState.uncertainties);
  }
  sim.round = liveState.round ?? 0;
  sim.result = null;
  return sim;
}
