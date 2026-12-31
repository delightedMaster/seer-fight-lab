/**
 * Neural-Guided Online Tree Search Engine (`rl/online_search.mjs`).
 *
 * Designed as a stateful, batched wave-evaluation driver shared by:
 *   - Live inference (`rl/translate.mjs` -> `LiveAdvisorEngine` -> HUD / packet sender)
 *   - Offline mirrored 6v6 benchmarks (`rl/bridge.mjs` -> `rl/benchmark_search.py`)
 *
 * Architecture:
 *   `createSearchSession(...)` runs a request/response protocol:
 *     - `session.start()`   -> `{done: false, obs: [...], stage}` or `{done: true, result}`
 *     - `session.advance({probs, values})` -> next batch of `obs` or `{done: true, result}`
 *
 * This exact batched protocol powers Phase 1 (1-ply / 2-ply neural-guided simultaneous
 * Nash search) and cleanly extends to Phase 2 (Wave-Batched IS-SM-MCTS) without changing
 * the Node <-> Python IPC contract.
 */
import {
  cloneBattleState,
  createBattle,
  stepBattle,
  isTeamBattle,
  isPlayableMonsterId,
  skillPools,
  getMoveById,
  getMonsterById,
  defaultStats,
  canUseMoveSlot,
  parseEffects,
} from '../simulator/engine.mjs';
import {invalidateBattleRuleTable} from '../simulator/kernel/rule-center.mjs';
import {STATUS_DEFS} from '../simulator/statuses.mjs';
import {
  isMoveStoneMoveId,
  resolveEquipment,
  characteristicById,
} from '../simulator/equipment/index.mjs';
import {speedBuildBonus, resolveAwakenedMonster} from '../simulator/stat-presets.mjs';
import {normalizeResistance} from '../simulator/resistance.mjs';
import {resolveSoul} from '../simulator/souls/catalog.mjs';
import {applyPermanentStats} from '../simulator/souls/grammar-stat-bonus.mjs';
import {emit, validateTraits} from '../simulator/traits/index.mjs';
import {traitsForIcons} from '../simulator/traits/effect-map.mjs';
import {SKILL_EFFECTS} from '../simulator/effects/registry.mjs';
import {dispatchCarriedSkillHook} from '../simulator/effects/spec-op-handlers.mjs';
import {leiyiAwakenedOverrides} from '../simulator/spirits/4946-leiyi.mjs';
import {hasBafangZhenwudi} from '../simulator/spirits/4995-xuanwu.mjs';
import {isDuelImmobilized} from '../simulator/spirits/4911-aiouliya.mjs';
import {isWuweiSoul} from '../simulator/spirits/4661-wuwei.mjs';
import {weiyueApplyDefOverride} from '../simulator/spirits/4510-weiyue.mjs';
import {reconcileDihuangRoleStats} from '../simulator/spirits/4950-dihuangzhirong.mjs';
import {solveMatrix} from '../simulator/strategy.mjs';
import {
  GLOBAL_DIM,
  FIGHTER_DIM,
  ACTION_DIM,
  HISTORY_DIM,
  HISTORY_ID_DIM,
  numFightersForTeamSize,
  encodeObservation,
  encodeObservationInto,
  encodeObservationPacked,
  getLegalActionMask,
  fillLegalActionMask,
  actionIndexToEngine,
  numActionsForTeamSize,
} from './encoder.mjs';
import {
  HISTORY_LEN,
  capturePreStepSnapshot,
  cloneLiveView,
  commitPostStepMemory,
  getPublicNeutralStats,
} from './live-memory.mjs';
import {
  allowedArchetypesFor,
  buildPeakFighterConfig,
  TITLE_POOL,
} from './builds.mjs';
import {createMctsSearchSession as createRootSeededMctsSession} from './online_mcts.mjs';
import {applyWorldlineAssignment, normalizeWorldWeights, splitUncertaintyWorlds} from '../simulator/kernel/worldline.mjs';

function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

const align4 = (n) => (n + 3) & ~3;

/** Exact byte size of a contiguous SoA binary observation block matching `bridge.mjs` & `env.py`. */
export function obsBlockByteSize(n, K) {
  const numFighters = numFightersForTeamSize(K);
  const numActions = numActionsForTeamSize(K);
  return n * GLOBAL_DIM * 4
    + n * numFighters * FIGHTER_DIM * 4
    + n * numFighters * 4
    + n * numActions * ACTION_DIM * 4
    + n * numActions * 4
    + align4(n * numActions)
    + align4(n)
    + n * HISTORY_LEN * HISTORY_DIM * 4
    + n * HISTORY_LEN * HISTORY_ID_DIM * 4;
}

const OBS_WAVE_BUFFER_POOL = new Map();

/**
 * Acquire a reusable zero-copy wave observation buffer for team size `K`.
 * Eliminates per-obs ArrayBuffer + TypedArray churn and `packObsListBinary` copies.
 * Call `releaseObsWaveBuffer(K, wb)` when the search session finishes.
 */
export function acquireObsWaveBuffer(K) {
  const pool = OBS_WAVE_BUFFER_POOL.get(K);
  if (pool && pool.length > 0) return pool.pop();
  const numFighters = numFightersForTeamSize(K);
  const numActions = numActionsForTeamSize(K);
  let ab = null;
  let u8 = null;
  let lastN = -1;
  let cachedViews = null;
  let cachedBuf = null;
  return {
    prepare(n) {
      const byteLen = obsBlockByteSize(n, K);
      if (!ab || ab.byteLength < byteLen) {
        const allocBytes = Math.max(byteLen, ab ? ab.byteLength * 2 : byteLen);
        ab = new ArrayBuffer(allocBytes);
        u8 = new Uint8Array(ab);
        lastN = -1;
      }
      u8.fill(0, 0, byteLen);
      if (lastN !== n) {
        let off = 0;
        const global = new Float32Array(ab, off, n * GLOBAL_DIM); off += n * GLOBAL_DIM * 4;
        const fighters = new Float32Array(ab, off, n * numFighters * FIGHTER_DIM); off += n * numFighters * FIGHTER_DIM * 4;
        const fighterIds = new Int32Array(ab, off, n * numFighters); off += n * numFighters * 4;
        const actions = new Float32Array(ab, off, n * numActions * ACTION_DIM); off += n * numActions * ACTION_DIM * 4;
        const moveIds = new Int32Array(ab, off, n * numActions); off += n * numActions * 4;
        const mask = new Uint8Array(ab, off, n * numActions); off += align4(n * numActions);
        const needAction = new Uint8Array(ab, off, n); off += align4(n);
        const history = new Float32Array(ab, off, n * HISTORY_LEN * HISTORY_DIM); off += n * HISTORY_LEN * HISTORY_DIM * 4;
        const historyIds = new Int32Array(ab, off, n * HISTORY_LEN * HISTORY_ID_DIM); off += n * HISTORY_LEN * HISTORY_ID_DIM * 4;
        cachedViews = {
          _preZeroed: true,
          global,
          fighters,
          fighterIds,
          actions,
          moveIds,
          mask,
          needAction,
          history,
          historyIds,
        };
        cachedBuf = Buffer.from(ab, 0, byteLen);
        lastN = n;
      }
      return {views: cachedViews, buf: cachedBuf, byteLen};
    },
  };
}

export function releaseObsWaveBuffer(K, wb) {
  if (!wb) return;
  let pool = OBS_WAVE_BUFFER_POOL.get(K);
  if (!pool) {
    pool = [];
    OBS_WAVE_BUFFER_POOL.set(K, pool);
  }
  if (pool.length < 32) pool.push(wb);
}

/** Build legacy `packedObs` subarray wrappers over a zero-copy wave buffer (no per-obs ArrayBuffer alloc). */
export function slicePackedObsFromWave(views, n, K) {
  const numFighters = numFightersForTeamSize(K);
  const numActions = numActionsForTeamSize(K);
  const fStride = numFighters * FIGHTER_DIM;
  const aStride = numActions * ACTION_DIM;
  const hStride = HISTORY_LEN * HISTORY_DIM;
  const hIdStride = HISTORY_LEN * HISTORY_ID_DIM;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      _packed: true,
      global: views.global.subarray(i * GLOBAL_DIM, (i + 1) * GLOBAL_DIM),
      fighters: views.fighters.subarray(i * fStride, (i + 1) * fStride),
      fighterIds: views.fighterIds.subarray(i * numFighters, (i + 1) * numFighters),
      actions: views.actions.subarray(i * aStride, (i + 1) * aStride),
      moveIds: views.moveIds.subarray(i * numActions, (i + 1) * numActions),
      mask: views.mask.subarray(i * numActions, (i + 1) * numActions),
      needAction: views.needAction.subarray(i, i + 1),
      history: views.history.subarray(i * hStride, (i + 1) * hStride),
      historyIds: views.historyIds.subarray(i * hIdStride, (i + 1) * hIdStride),
    };
  }
  return out;
}

const SKILL_POOLS_CACHE = new WeakMap();
function getCachedSkillPools(monster) {
  if (!monster) return {regular: [], fifth: [], regularSet: new Set(), fifthSet: new Set()};
  let rec = SKILL_POOLS_CACHE.get(monster);
  if (!rec) {
    const pools = skillPools(monster);
    rec = {
      regular: pools.regular,
      fifth: pools.fifth,
      regularSet: new Set(pools.regular),
      fifthSet: new Set(pools.fifth),
    };
    SKILL_POOLS_CACHE.set(monster, rec);
  }
  return rec;
}

function cloneResistance(r) {
  if (!r || typeof r !== 'object') return r;
  return r.byStatusId ? {...r, byStatusId: {...r.byStatusId}} : {...r};
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    const vals = Object.values(value);
    for (let i = 0; i < vals.length; i++) deepFreeze(vals[i]);
    Object.freeze(value);
  }
  return value;
}

const HYDRATED_TRAIT_CACHE = new WeakMap();
function getHydratedTraitBundle(config, data, equipped) {
  if ((Array.isArray(config.traits) && config.traits.length) || config.effectIconIds?.length) {
    const soul = resolveSoul(config, data);
    let soulMeta = null;
    let traits = null;
    let traitsFrozen = false;
    if (soul) {
      const {rules, ...metadata} = soul;
      soulMeta = deepFreeze(metadata);
      if (rules) {
        traits = rules;
        traitsFrozen = Object.isFrozen(rules);
      }
    }
    if (Array.isArray(config.traits) && config.traits.length) {
      traits = structuredClone(config.traits);
      traitsFrozen = false;
    } else if (config.effectIconIds?.length && data.traitEffectMap) {
      const nodes = traitsForIcons(data.traitEffectMap, config.effectIconIds);
      if (nodes.length) {
        traits = nodes;
        traitsFrozen = false;
      }
    }
    if (equipped?.rules?.length) {
      traits = [...(traits ?? []), ...equipped.rules];
      traitsFrozen = false;
    }
    if (traits && !traitsFrozen) {
      validateTraits(traits);
      traits = deepFreeze(structuredClone(traits));
    }
    let highAtk = false;
    let hasSpeedBuildToHp = false;
    let hasPermStat = false;
    let hasOnBattleStart = false;
    if (traits) {
      for (let i = 0; i < traits.length; i++) {
        const n = traits[i];
        if (!n) continue;
        if (n.op === 'highAttack') highAtk = true;
        if (n.op === 'speedBuildToHp') hasSpeedBuildToHp = true;
        if (n.op === 'permanentStat' || n.op === 'permanentStatPct') hasPermStat = true;
        if (n.hook === 'onBattleStart') hasOnBattleStart = true;
      }
    }
    return {soulMeta, traits, highAtk, hasSpeedBuildToHp, hasPermStat, hasOnBattleStart};
  }

  let dataMap = HYDRATED_TRAIT_CACHE.get(data);
  if (!dataMap) {
    dataMap = new Map();
    HYDRATED_TRAIT_CACHE.set(data, dataMap);
  }
  const sId = config.soul?.id ?? '';
  const sMode = config.soul?.mode ?? '';
  const suitId = config.equipment?.suit ?? '';
  const gogId = config.equipment?.goggles ?? '';
  const cacheKey = `${config.monsterId}|${sId}|${sMode}|${suitId}|${gogId}`;
  let cached = dataMap.get(cacheKey);
  if (cached) return cached;

  const soul = resolveSoul(config, data);
  let soulMeta = null;
  let traits = null;
  let traitsFrozen = false;
  if (soul) {
    const {rules, ...metadata} = soul;
    soulMeta = deepFreeze(metadata);
    if (rules) {
      traits = rules;
      traitsFrozen = Object.isFrozen(rules);
    }
  }
  if (equipped?.rules?.length) {
    traits = [...(traits ?? []), ...equipped.rules];
    traitsFrozen = false;
  }
  if (traits && !traitsFrozen) {
    validateTraits(traits);
    traits = deepFreeze(structuredClone(traits));
  }
  let highAtk = false;
  let hasSpeedBuildToHp = false;
  let hasPermStat = false;
  let hasOnBattleStart = false;
  if (traits) {
    for (let i = 0; i < traits.length; i++) {
      const n = traits[i];
      if (!n) continue;
      if (n.op === 'highAttack') highAtk = true;
      if (n.op === 'speedBuildToHp') hasSpeedBuildToHp = true;
      if (n.op === 'permanentStat' || n.op === 'permanentStatPct') hasPermStat = true;
      if (n.hook === 'onBattleStart') hasOnBattleStart = true;
    }
  }
  cached = {soulMeta, traits, highAtk, hasSpeedBuildToHp, hasPermStat, hasOnBattleStart};
  dataMap.set(cacheKey, cached);
  return cached;
}

const noopLog = () => {};
function noopHurt(target, amount) {
  const n = Math.max(0, Math.floor(amount));
  const dealt = Math.min(target.hp, n);
  target.hp -= dealt;
  return dealt;
}

/**
 * Lean foe-team hydration for `sampleDeterminizedWorlds(stateIsHydrated=true, strictLiveFow=true)`.
 * Hydrates ONLY the K foe fighters (no 12-fighter mirror `createBattle([foeCfgs, foeCfgs])`
 * and no bogus `runEntry` / throwaway rule-table build) while preserving exact fighter state
 * and `onBattleStart` initializations (e.g. Wuwei/Xuanwu/Qiaotelude/Xieyan/Tianxundao).
 */
function hydrateFoeTeam(foeCfgs, data, moveById, monsterById, rngSeed, challenger, oppFighter, oppTeam) {
  const K = foeCfgs.length;
  const team = new Array(K);
  let anyOnBattleStart = false;
  const hasStartMask = new Uint8Array(K);

  for (let k = 0; k < K; k++) {
    const config = foeCfgs[k];
    const monster = monsterById?.get(config.monsterId) ?? getMonsterById(data, config.monsterId);
    const equipped = resolveEquipment(config.equipment, data);
    const statsMonster = resolveAwakenedMonster(monster, {
      isAdv: config.isAdv,
      soulId: config.soul?.id,
      effectIconIds: config.effectIconIds,
      awakenDetails: data?.awakenDetails,
    });
    const stats = config.stats || defaultStats(statsMonster, equipped ? {equipment: config.equipment} : {});
    const level = config.level ?? 100;
    const resistance = normalizeResistance(config.resistance);
    const critResist = config.critResist ?? resistance?.critPct ?? 0;
    const pools = getCachedSkillPools(monster);
    const moveIds = config.moveIds;
    const moves = new Array(moveIds.length);
    const gems = equipped?.gems;
    for (let i = 0; i < moveIds.length; i++) {
      const id = moveIds[i];
      const move = moveById?.get(id) ?? getMoveById(data, id);
      const gem = gems?.[id];
      moves[i] = gem
        ? {id, pp: move.MaxPP, maxPp: move.MaxPP, _cat: Number(move.Category), fifth: pools.fifthSet.has(id), gemId: gem.id}
        : {id, pp: move.MaxPP, maxPp: move.MaxPP, _cat: Number(move.Category), fifth: pools.fifthSet.has(id)};
    }
    const characteristic = characteristicById(config.characteristic ?? config.equipment?.characteristic)?.id ?? null;
    const f = {
      monsterId: monster.ID,
      name: monster.DefName,
      type: monster.Type,
      experimental: true,
      level,
      stats: {hp: stats.hp, atk: stats.atk, def: stats.def, spAtk: stats.spAtk, spDef: stats.spDef, spd: stats.spd},
      hp: stats.hp,
      maxHp: stats.hp,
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
      critResist,
      lastAttackTakenRound: null,
    };
    if (resistance) f.resistance = resistance;
    if (characteristic) f.characteristic = characteristic;

    const bundle = getHydratedTraitBundle(config, data, equipped);
    if (bundle.soulMeta) f.soul = bundle.soulMeta;
    if (bundle.traits) {
      f.traits = bundle.traits;
      if (bundle.highAtk) f.highAtk = true;
    }
    let panelStats = stats;
    if (bundle.hasSpeedBuildToHp) {
      const mintmarkId = config.mintmarkId !== undefined
        ? config.mintmarkId
        : (config.mintmarkOverride === 'auto' || config.mintmarkOverride === undefined
          ? undefined
          : (config.mintmarkOverride === 'none' ? null : config.mintmarkOverride));
      const bonus = config.speedBuildHpBonus ?? speedBuildBonus(monster, {
        mode: config.useStatPreset === false ? 'plain' : 'pvp',
        level,
        mintmarkId,
        evs: config.evs,
        ev: config.ev,
      });
      if (bonus > 0) {
        panelStats = {...panelStats, hp: panelStats.hp + bonus};
        f.stats = {hp: panelStats.hp, atk: panelStats.atk, def: panelStats.def, spAtk: panelStats.spAtk, spDef: panelStats.spDef, spd: panelStats.spd};
        f.hp = panelStats.hp;
        f.maxHp = panelStats.hp;
      }
    }
    if (bundle.hasPermStat) {
      const panel = applyPermanentStats(panelStats, bundle.traits);
      f.stats = panel;
      f.hp = panel.hp;
      f.maxHp = panel.hp;
    }
    if (equipped) f.equipment = deepFreeze(equipped.meta);
    if (config.gender != null) f.gender = config.gender;
    if (config.isAdv != null) f.isAdv = config.isAdv;
    if (bundle.hasOnBattleStart) {
      hasStartMask[k] = 1;
      anyOnBattleStart = true;
    }
    team[k] = f;
  }

  // Run per-fighter onBattleStart hooks (soul + carried skills) without mirror team or runEntry overhead.
  let seed = (rngSeed >>> 0) || 1;
  const miniRand = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Pass a shallow scratch copy of oppFighter so onBattleStart hooks (e.g. 4648 bench 星海之浸)
  // can never mutate the live active fighter in `sim.fighters[sideIdx]`.
  const scratchOpp = oppFighter
    ? { ...oppFighter, traitState: {}, effects: [], statuses: [] }
    : null;
  const scratchOppTeam = oppTeam
    ? oppTeam.map(m => (m === oppFighter ? scratchOpp : m))
    : (scratchOpp ? [scratchOpp] : []);
  const miniState = {
    round: 0,
    boss: 0,
    rng: seed,
    challenger,
    fighters: [team[0], scratchOpp],
    teams: [team, scratchOppTeam],
    sideState: [{}, {}],
    events: [],
    data,
  };
  for (let k = 0; k < K; k++) {
    const f = team[k];
    if (anyOnBattleStart && hasStartMask[k]) {
      emit('onBattleStart', {
        hook: 'onBattleStart',
        state: miniState,
        self: f,
        target: scratchOpp,
        side: 0,
        data,
        log: noopLog,
        damage: noopHurt,
        random: miniRand,
      }, f.traits);
    }
    dispatchCarriedSkillHook('onBattleStart', f, () => ({
      hook: 'onBattleStart',
      state: miniState,
      self: f,
      target: scratchOpp,
      side: 0,
      data,
      log: noopLog,
      damage: noopHurt,
      random: miniRand,
    }), data, getMoveById, parseEffects, SKILL_EFFECTS);
  }
  return team;
}

/**
 * Build a symmetric opponent-perspective `liveView` consistent with our `selfLiveView`
 * and a determinized world `sim`, so the symmetric neural policy `model(obs_foe)` sees
 * distribution-matched Fog-of-War features.
 */
function buildFoeLiveView(sim, selfLiveView, sideIdx) {
  const foeIdx = 1 - sideIdx;
  const hasTeams = isTeamBattle(sim);
  const myTeam = hasTeams ? sim.teams[sideIdx] : [sim.fighters[sideIdx]];
  const foeTeam = hasTeams ? sim.teams[foeIdx] : [sim.fighters[foeIdx]];
  const K = myTeam.length;
  const myAct = hasTeams ? (sim.active?.[sideIdx] ?? 0) : 0;

  const revealed = new Array(K).fill(false);
  const lastSeenHp = myTeam.map(f => Math.max(0, f?.maxHp ?? 1000));
  const lastSeenMaxHp = myTeam.map(f => Math.max(1, f?.maxHp ?? 1000));
  const revealedMoves = Array.from({length: K}, () => new Set());

  // Our active pet, dead/damaged pets, or pets appearing in turn history are known to foe.
  if (myTeam[myAct]) {
    revealed[myAct] = true;
    lastSeenHp[myAct] = Math.max(0, myTeam[myAct].hp ?? 0);
    lastSeenMaxHp[myAct] = Math.max(1, myTeam[myAct].maxHp ?? 1);
  }
  for (let k = 0; k < K; k++) {
    const f = myTeam[k];
    if (!f) continue;
    if (f.hp <= 0 || f.hp < f.maxHp || (f.turnsOnField ?? 0) > 0) {
      revealed[k] = true;
      lastSeenHp[k] = Math.max(0, f.hp);
      lastSeenMaxHp[k] = Math.max(1, f.maxHp);
    }
  }

  const history = [];
  for (const h of (selfLiveView?.history || []).slice(0, HISTORY_LEN)) {
    if (h.valid && h.mySlot >= 0 && h.mySlot < K) {
      revealed[h.mySlot] = true;
      if (h.myMoveId > 0) revealedMoves[h.mySlot].add(h.myMoveId);
    }
    history.push({
      valid: h.valid ?? 0,
      mySlot: h.foeSlot ?? 0,
      foeSlot: h.mySlot ?? 0,
      myPetId: h.foePetId ?? 0,
      foePetId: h.myPetId ?? 0,
      myActKind: h.foeActKind ?? 0,
      foeActKind: h.myActKind ?? 0,
      myMoveId: h.foeMoveId ?? 0,
      foeMoveId: h.myMoveId ?? 0,
      selfWentFirst: -(h.selfWentFirst ?? 0),
      equalPrioRace: h.equalPrioRace ?? 0,
      selfDmgRatio: h.foeDmgRatio ?? 0,
      foeDmgRatio: h.selfDmgRatio ?? 0,
      selfDied: h.foeDied ?? 0,
      foeDied: h.selfDied ?? 0,
      mySkillFailed: h.foeSkillFailed ?? 0,
      foeSkillFailed: h.mySkillFailed ?? 0,
    });
  }

  const speedRel = new Map();
  if (selfLiveView?.speedRel) {
    for (const [key, val] of selfLiveView.speedRel.entries()) {
      const parts = String(key).split(':');
      if (parts.length === 2) {
        speedRel.set(`${parts[1]}:${parts[0]}`, -val);
      }
    }
  }

  const lt = selfLiveView?.lastTurn;
  const lastTurn = lt
    ? {
        hasPrev: lt.hasPrev ?? 0,
        selfWentFirst: -(lt.selfWentFirst ?? 0),
        equalPrioRace: lt.equalPrioRace ?? 0,
        foePhys: 0,
        foeSpec: 0,
        foeStatus: 0,
        foeSwitchOrItem: lt.selfSwitched ?? 0,
        foeMovePrio: 0,
        foeDmgDealtRatio: lt.selfDmgDealtRatio ?? 0,
        selfDmgDealtRatio: lt.foeDmgDealtRatio ?? 0,
        selfSwitched: lt.foeSwitched ?? 0,
        foeSwitched: lt.selfSwitched ?? 0,
      }
    : {
        hasPrev: 0, selfWentFirst: 0, equalPrioRace: 0,
        foePhys: 0, foeSpec: 0, foeStatus: 0, foeSwitchOrItem: 0,
        foeMovePrio: 0, foeDmgDealtRatio: 0, selfDmgDealtRatio: 0,
        selfSwitched: 0, foeSwitched: 0,
      };

  return {
    K,
    revealed,
    lastSeenHp,
    lastSeenMaxHp,
    revealedMoves,
    foeMoveCasts: Array.from({length: K}, () => new Map()),
    selfCastCounts: [...(selfLiveView?.foeCastCounts || new Array(foeTeam.length).fill(0))],
    foeCastCounts: [...(selfLiveView?.selfCastCounts || new Array(K).fill(0))],
    speedRel,
    history,
    lastTurn,
  };
}

function buildMoveList(monster, entry, revealedMoves, isSelf, ctx) {
  const {regular, fifth, regularSet, fifthSet} = getCachedSkillPools(monster);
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

  for (const id of revealedMoves || []) pushMoveId(id);
  if (entry?.moveIds) {
    for (const id of entry.moveIds) {
      if (regIds.length >= 4 && (isSelf || fifthId != null)) break;
      if (isSelf && fifthSet.has(Number(id))) continue;
      pushMoveId(id);
    }
  }
  if (regIds.length < 4) {
    for (let i = regular.length - 1; i >= 0 && regIds.length < 4; i--) {
      pushMoveId(regular[i]);
    }
  }
  if (fifthId == null && fifth.length > 0 && !isSelf) {
    pushMoveId(fifth[fifth.length - 1]);
  }
  return fifthId != null ? [...regIds, fifthId] : regIds;
}

/**
 * Sample a plausible Peak fighter config for a revealed opponent monster under Fog-of-War,
 * honoring observed `maxHp`, `suit`, `resistance`, `revealedMoves`, and `speedRel`.
 */
function sampleRevealedFoeConfig(foeF, slotIdx, myTeam, liveView, ctx, rng, worldIdx, beliefWeighting = false) {
  const rawId = Number(foeF?.monsterId ?? 0);
  const rawMon = ctx.monsterById.get(rawId);
  const rawPools = rawMon ? skillPools(rawMon) : null;
  const playable = isPlayableMonsterId(rawId) && Boolean(rawMon) && (rawPools?.regular?.length ?? 0) >= 4;
  const monId = playable ? rawId : (ctx.roster?.[0]?.id ?? 1);
  const mon = ctx.monsterById.get(monId);
  const entry = playable ? (ctx.rosterById?.get(monId) ?? null) : null;

  const revealedSet = liveView?.revealedMoves?.[slotIdx];
  const revealedIds = revealedSet && revealedSet.size > 0
    ? [...revealedSet]
    : (foeF?.moves || []).map(m => m.id);
  const moveIds = buildMoveList(mon, entry, revealedIds, false, ctx);
  const suitId = foeF?.equipment?.suit?.id ?? null;

  // If monster is in canonical roster, sample a real Peak build archetype consistent with speedRel
  // Use 'core' role (unlocked archetypes) so live MCTS infers enemy builds from observed maxHp/speedRel
  // across all 76 spirits instead of locking former sparring spirits to a single fixed archetype.
  if (entry && mon) {
    const allowed = allowedArchetypesFor(monId, 'core');
    let chosenArch = allowed[0];
    if (allowed.length > 1) {
      // Score each archetype against speedRel & observed maxHp
      const obsMaxHp = Number(liveView?.lastSeenMaxHp?.[slotIdx] || foeF?.maxHp || 0);
      const candidates = allowed.map(arch => {
        const title = TITLE_POOL[Math.floor(rng() * TITLE_POOL.length)];
        const cfg = buildPeakFighterConfig(entry, mon, {
          archetype: arch,
          suit: suitId,
          title,
          moveIds,
          resistance: foeF?.resistance ? null : undefined,
        });
        let penalty = 0;
        if (obsMaxHp > 0) {
          penalty += Math.abs((cfg.stats.hp || obsMaxHp) - obsMaxHp) / 160;
        }
        if (liveView?.speedRel) {
          for (let ms = 0; ms < myTeam.length; ms++) {
            const rel = liveView.speedRel.get(`${ms}:${slotIdx}`);
            if (!rel || !myTeam[ms]) continue;
            const mySpd = myTeam[ms].stats?.spd ?? 340;
            // rel === +1 -> self faster than foe -> foe.spd should be <= mySpd
            if (rel > 0 && cfg.stats.spd > mySpd) penalty += 2.5;
            if (rel < 0 && cfg.stats.spd < mySpd) penalty += 2.5;
          }
        }
        return {arch, cfg, penalty};
      });
      candidates.sort((a, b) => a.penalty - b.penalty);
      let picked;
      if (beliefWeighting && worldIdx > 0) {
        // V8 Bayesian build sampling: Boltzmann likelihood over archetype consistency (avoids speed/HP violations)
        const minPen = candidates[0].penalty;
        const wts = candidates.map(c => Math.exp(-1.5 * Math.max(0, c.penalty - minPen)));
        const wSum = wts.reduce((x, y) => x + y, 0) || 1;
        let r = rng() * wSum;
        picked = candidates[0];
        for (let ci = 0; ci < candidates.length; ci++) {
          r -= wts[ci];
          if (r <= 0) {
            picked = candidates[ci];
            break;
          }
        }
      } else {
        // Legacy: World 0 uses best-matching build; extra worlds diversify across top-matching archetypes
        const poolLen = Math.min(candidates.length, worldIdx === 0 ? 1 : Math.max(2, candidates.length));
        picked = candidates[worldIdx === 0 ? 0 : Math.floor(rng() * poolLen)];
      }
      const cfg = picked.cfg;
      if (obsMaxHp > 0) cfg.stats.hp = obsMaxHp;
      if (foeF?.resistance) cfg.resistance = cloneResistance(foeF.resistance);
      if (beliefWeighting) cfg._beliefPenalty = picked.penalty;
      return cfg;
    }
    const title = TITLE_POOL[Math.floor(rng() * TITLE_POOL.length)];
    const cfg = buildPeakFighterConfig(entry, mon, {
      archetype: chosenArch,
      suit: suitId,
      title,
      moveIds,
      resistance: foeF?.resistance ? null : undefined,
    });
    const obsMaxHp = Number(liveView?.lastSeenMaxHp?.[slotIdx] || foeF?.maxHp || 0);
    if (obsMaxHp > 0) cfg.stats.hp = obsMaxHp;
    if (foeF?.resistance) cfg.resistance = cloneResistance(foeF.resistance);
    return cfg;
  }

  // Fallback for non-roster playable monsters (OOV yet supported in simulator):
  // strictly use public neutral species stats so hidden EV/nature panels never leak under FOW.
  const pubStats = getPublicNeutralStats(mon);
  const cfg = {
    monsterId: monId,
    level: Number(foeF?.level || 100),
    moveIds,
    stats: {
      hp: Math.max(1, Number(liveView?.lastSeenMaxHp?.[slotIdx] || foeF?.maxHp || 1000)),
      atk: Math.max(1, Number(pubStats.atk || 380)),
      def: Math.max(1, Number(pubStats.def || 320)),
      spAtk: Math.max(1, Number(pubStats.spAtk || 380)),
      spDef: Math.max(1, Number(pubStats.spDef || 320)),
      spd: Math.max(1, Number(pubStats.spd || 340)),
    },
  };
  if (suitId) cfg.equipment = {suit: suitId};
  if (foeF?.resistance) cfg.resistance = cloneResistance(foeF.resistance);
  return cfg;
}

/**
 * Sample an unrevealed opponent bench monster strictly from public meta roster / optional BP pool
 * (NEVER reading the hidden ground-truth `foeF.monsterId`!).
 */
function sampleUnrevealedFoeConfig(foeAlive, suitId, usedMonsterIds, bpPoolIds, ctx, rng) {
  const pool = [];
  if (Array.isArray(bpPoolIds) && bpPoolIds.length > 0) {
    for (const id of bpPoolIds) {
      const e = ctx.rosterById?.get(Number(id));
      if (e && !usedMonsterIds.has(e.id)) pool.push(e);
    }
  }
  if (pool.length === 0) {
    for (const e of ctx.roster || []) {
      if (!usedMonsterIds.has(e.id)) pool.push(e);
    }
  }
  const entry = pool.length > 0
    ? pool[Math.floor(rng() * pool.length)]
    : (ctx.roster?.[0] ?? null);

  if (entry) {
    usedMonsterIds.add(entry.id);
    const mon = ctx.monsterById.get(entry.id);
    const allowed = allowedArchetypesFor(entry.id, entry);
    const arch = allowed[Math.floor(rng() * allowed.length)];
    const title = TITLE_POOL[Math.floor(rng() * TITLE_POOL.length)];
    const cfg = buildPeakFighterConfig(entry, mon, {
      archetype: arch,
      suit: suitId,
      title,
    });
    return {cfg, alive: foeAlive};
  }
  return {
    cfg: {
      monsterId: 1,
      level: 100,
      moveIds: [1, 2, 3, 4],
      stats: {hp: 1000, atk: 380, def: 320, spAtk: 380, spDef: 320, spd: 340},
    },
    alive: foeAlive,
  };
}

/**
 * Copy publicly visible active-opponent battle state onto a hydrated fighter.
 * In `strictLiveFow`, omits hidden server-unreported round auras (matching `translate.mjs`),
 * preserving only HP, stages, shield/barrier, statuses, status immunity (id 48), and visible counters.
 */
const PERSISTENT_ONCE_TRAIT_KEYS = [
  'gtBlessUsed',
  'puniSamsaraUsed',
  'once:lingshenRebirth',
  'once:inkalosBlessing',
  'maluoRebirthChecked',
  'kongyuanBlasphemy',
  'lusiwangReviveUsed',
  'dihuang:subDead',
  'dihuang:starEmperorJoined',
];

// Server-visible per-fighter traitState keys that persist when a revealed fighter switches to bench.
const PERSISTENT_BENCH_TRAIT_KEYS = new Set([
  'xy:form',
  'dihuang:role',
  'dihuang:entries',
  'dihuang:xhYou',
  'counter:lianzhu',
  'counter:devilCurse',
  'counter:fengxie',
  'counter:liuhunGu',
  'counter:starDial',
  'star:dialReturn',
  'counter:heroGlory',
  'counter:ningjie',
  'counter:qionghua',
  'counter:chiyong',
  'counter:leichen',
  'counter:chenlv',
  'counter:niming',
  'counter:huanggu',
  'counter:yanjiu',
  'counter:qitun',
  'xuanwu:bafangPerm',
  'counter:mirror',
  'wuxin:scales',
  'wudao:state',
  'qiao:jinzu',
  'qiao:xuanyuan',
  'xin:hp',
  'xin:dead',
  'zy:ld',
  'yingzhengSeals',
  'kongyuanPoems',
  'suojie:mh',
  'moruier:cores',
  'xituoWill',
  'xituoDestinyShelter',
  'xituo:destinyShelter',
  'ds:compute',
  'leoSundial',
  'leoZhoubian',
  'glBailian',
  'glRongguang',
  'yueying:dongtianji',
  'zax:fifthLocked',
  'dilu:entries',
  'emperor:role',
]);

function syncFoeRuntimeState(sf, lf, isActive, strictLiveFow, liveView, slotIdx, keepFoeAuras = false) {
  const obsMaxHp = isActive
    ? Number(lf.maxHp || sf.maxHp)
    : Number(liveView?.lastSeenMaxHp?.[slotIdx] || sf.maxHp);
  const obsHp = isActive
    ? Number(lf.hp ?? obsMaxHp)
    : Number(liveView?.lastSeenHp?.[slotIdx] ?? obsMaxHp);
  sf.maxHp = Math.max(1, obsMaxHp);
  sf.hp = Math.max(0, Math.min(sf.maxHp, obsHp));
  if (isActive && lf.type) {
    if (sf.type && Number(lf.type) !== Number(sf.type)) sf.baseType ??= sf.type;
    sf.type = Number(lf.type);
  }

  // Sync strictly public opponent PP (observed cast deductions + deterministic public PP drains/refills,
  // NEVER reading hidden server 2505 opponent PP; partial random PP clears are applied later via worldlines).
  if (Array.isArray(sf.moves) && sf.moves.length) {
    const castMap = liveView?.foeMoveCasts?.[slotIdx] ?? null;
    const pubPp = lf?._publicPpById ?? null;
    const lastHist = liveView?.history?.[0] ?? null;
    const recentFoeMoveId = (lastHist && lastHist.valid && lastHist.foeActKind === 0 && lastHist.foeSlot === slotIdx)
      ? Number(lastHist.foeMoveId ?? 0)
      : 0;
    for (const sm of sf.moves) {
      if (!sm || sm.maxPp === 0) continue;
      const cap = sm.maxPp ?? sm.pp ?? 5;
      let pp = cap;
      const casts = castMap ? Number(castMap.get(sm.id) || 0) : 0;
      if (casts > 0) {
        pp = Math.max(0, cap - casts);
      }
      if (pubPp && Object.prototype.hasOwnProperty.call(pubPp, sm.id)) {
        pp = Math.max(0, Math.min(pp, Number(pubPp[sm.id])));
      }
      // Safety floor: only when opponent exceeded public MaxPP casts (casts > cap, e.g. hidden PP-keep gem /
      // unmodeled PP recovery), keep 1 PP so search never treats a demonstrably usable move as illegal.
      if (pp === 0 && casts > cap && recentFoeMoveId && Number(sm.id) === recentFoeMoveId && sf.monsterId !== 4661 && !sm.freePp) {
        pp = 1;
      }
      sm.pp = pp;
    }
  }

  // Preserve deterministic once-per-battle flags, plus bench-persistent visible traits for revealed foes!
  const benchRevealed = !strictLiveFow || Boolean(liveView?.revealed?.[slotIdx]);
  if (lf.traitState && Object.keys(lf.traitState).length) {
    if (!isActive) {
      const prevDihuangRole = sf.traitState?.['dihuang:role'] ? {...sf.traitState['dihuang:role']} : null;
      for (const [k, v] of Object.entries(lf.traitState)) {
        const keepOnce = PERSISTENT_ONCE_TRAIT_KEYS.includes(k) || k.startsWith('once:');
        const keepBench = benchRevealed && PERSISTENT_BENCH_TRAIT_KEYS.has(k);
        if (v !== undefined && (keepOnce || keepBench)) {
          sf.traitState ??= {};
          sf.traitState[k] = structuredClone(v);
        }
      }
      reconcileDihuangRoleStats(sf, prevDihuangRole);
    }
  }
  if (!isActive) return;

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
    const kept = (strictLiveFow && !keepFoeAuras)
      ? lf.effects.filter(ef => ef && (ef.id === 48 || ef.immuneStatus || ef.signId != null || ef.inferredFromHistory === true))
      : lf.effects;
    if (kept.length) {
      const base = (sf.effects || []).filter(
        existing => !kept.some(ne => ne && existing && ne.id === existing.id && ne.spec?.op === existing.spec?.op),
      );
      sf.effects = [...base, ...kept.map(ef => ({...ef}))];
    }
  }
  if (lf.traitState && Object.keys(lf.traitState).length) {
    const prevDihuangRole = sf.traitState?.['dihuang:role'] ? {...sf.traitState['dihuang:role']} : null;
    sf.traitState = {...(sf.traitState || {}), ...structuredClone(lf.traitState)};
    reconcileDihuangRoleStats(sf, prevDihuangRole);
  }
  if (lf.resistance) {
    sf.resistance = cloneResistance(lf.resistance);
    if (lf.resistance.critPct != null) sf.critResist = Number(lf.resistance.critPct);
  }
}

/**
 * Sample `numWorlds` determinized simulator worlds consistent with `sideIdx`'s legal live observations.
 *
 * When `stateIsHydrated` is true (e.g. inside `bridge.mjs`), own team is copied directly from `state`
 * via `cloneBattleState` while opponent side is determinized under `strictLiveFow`.
 * When `stateIsHydrated` is false (live snapshot from `translate.mjs`), own team is also hydrated
 * via `createBattle` so souls/traits/equipment are live and runnable.
 */
export function sampleDeterminizedWorlds(state, liveView, sideIdx, ctx, options = {}) {
  const numWorlds = Math.max(1, Math.min(32, Number(options.numWorlds ?? 2)));
  const strictLiveFow = options.strictLiveFow !== false;
  const keepFoeAuras = Boolean(options.keepFoeAuras);
  const stateIsHydrated = Boolean(options.stateIsHydrated);
  const beliefWeighting = Boolean(options.beliefWeighting);
  const challengerKnown = options.challengerKnown !== undefined
    ? Boolean(options.challengerKnown)
    : (state.challengerKnown !== undefined ? Boolean(state.challengerKnown) : !strictLiveFow);
  const bpOppPool = options.bpOppPool || null;
  const baseSeed = ((options.seed ?? ((state.round ?? 0) * 977 + 20261212)) >>> 0) || 1;
  const baseChallengerParity = baseSeed & 1;
  const pickWorldChallenger = w => (challengerKnown
    ? (state.challenger === 1 ? 1 : 0)
    : ((w + baseChallengerParity) & 1));
  const foeIdx = 1 - sideIdx;
  const hasTeams = isTeamBattle(state);
  const myTeam = hasTeams ? state.teams[sideIdx] : [state.fighters[sideIdx]];
  const foeTeam = hasTeams ? state.teams[foeIdx] : [state.fighters[foeIdx]];
  const K = myTeam.length;
  const myAct = hasTeams ? (state.active?.[sideIdx] ?? 0) : 0;
  const foeAct = hasTeams ? (state.active?.[foeIdx] ?? 0) : 0;
  const foeSuit = foeTeam[foeAct]?.equipment?.suit?.id ?? foeTeam[0]?.equipment?.suit?.id ?? null;

  const uncertainties = Array.isArray(options.uncertainties)
    ? options.uncertainties
    : (Array.isArray(liveView?.uncertainties)
      ? liveView.uncertainties
      : (Array.isArray(state?.uncertainties) ? state.uncertainties : []));
  const worldPlans = splitUncertaintyWorlds(uncertainties, numWorlds);
  const planLen = Math.max(1, worldPlans.length);
  const planUseCount = new Array(planLen).fill(0);
  for (let w = 0; w < numWorlds; w++) planUseCount[w % planLen] += 1;

  const worlds = [];
  for (let w = 0; w < numWorlds; w++) {
    const pIdx = w % planLen;
    const plan = worldPlans[pIdx];
    const planWeight = (plan?.weight ?? (1 / planLen)) / planUseCount[pIdx];
    const rng = mulberry32((baseSeed + w * 2654435761) >>> 0);
    const usedFoeIds = new Set();
    for (let k = 0; k < K; k++) {
      const isRev = !strictLiveFow || k === foeAct || Boolean(liveView?.revealed?.[k]);
      if (isRev && foeTeam[k]?.monsterId) usedFoeIds.add(Number(foeTeam[k].monsterId));
    }

    // Build opponent team configs (strict FOW for unrevealed bench + resampled builds for revealed slots)
    const foeCfgs = [];
    const foeMeta = [];
    let worldBeliefPenalty = 0;
    for (let k = 0; k < K; k++) {
      const lf = foeTeam[k];
      const isActive = k === foeAct;
      const isRev = !strictLiveFow || isActive || Boolean(liveView?.revealed?.[k]);
      const isAlive = Boolean(lf && lf.hp > 0);
      if (isRev && lf) {
        const cfg = sampleRevealedFoeConfig(lf, k, myTeam, liveView, ctx, rng, w, beliefWeighting);
        if (beliefWeighting && cfg._beliefPenalty != null) {
          worldBeliefPenalty += Number(cfg._beliefPenalty);
          delete cfg._beliefPenalty;
        }
        foeCfgs.push(cfg);
        foeMeta.push({revealed: true, alive: isAlive, isActive, lf});
      } else {
        const sampled = sampleUnrevealedFoeConfig(isAlive, foeSuit, usedFoeIds, bpOppPool, ctx, rng);
        foeCfgs.push(sampled.cfg);
        foeMeta.push({revealed: false, alive: sampled.alive, isActive: false, lf: null});
      }
    }
    const worldWeight = beliefWeighting
      ? planWeight * Math.exp(-0.75 * Math.min(8, worldBeliefPenalty))
      : planWeight;

    const worldChallenger = pickWorldChallenger(w);
    let sim;
    if (stateIsHydrated) {
      // Fast path for simulator-backed envs (`bridge.mjs`): clone full state, then replace opponent team
      // with FOW-determinized fighters so zero hidden opponent info can leak!
      sim = cloneBattleState(state, true);
      sim.challenger = worldChallenger;
      sim.rng = ((baseSeed + w * 7919 + 17) >>> 0) || 1;
      if (strictLiveFow) {
        const oppTeam = hasTeams ? sim.teams[sideIdx] : [sim.fighters[sideIdx]];
        const detFoeTeam = hydrateFoeTeam(
          foeCfgs,
          ctx.data,
          ctx.moveById,
          ctx.monsterById,
          sim.rng,
          worldChallenger,
          sim.fighters[sideIdx],
          oppTeam,
        );
        for (let k = 0; k < K; k++) {
          const sf = detFoeTeam[k];
          const meta = foeMeta[k];
          if (meta.revealed && meta.lf) {
            syncFoeRuntimeState(sf, meta.lf, meta.isActive, true, liveView, k, keepFoeAuras);
          } else {
            sf.hp = meta.alive ? sf.maxHp : 0;
          }
        }
        if (hasTeams) {
          sim.teams[foeIdx] = detFoeTeam;
          sim.fighters[foeIdx] = detFoeTeam[foeAct];
        } else {
          sim.fighters[foeIdx] = detFoeTeam[0];
        }
        invalidateBattleRuleTable(sim);
        weiyueApplyDefOverride(sim.fighters[foeIdx]);
      }
    } else {
      // Live capture path (`translate.mjs`): hydrate BOTH sides cleanly via `createBattle`
      const myCfgs = myTeam.map(lf => {
        const rawId = Number(lf?.monsterId ?? 0);
        const rawMon = ctx.monsterById.get(rawId);
        const rawPools = rawMon ? skillPools(rawMon) : null;
        const playable = isPlayableMonsterId(rawId) && Boolean(rawMon) && (rawPools?.regular?.length ?? 0) >= 4;
        const monId = playable ? rawId : (ctx.roster?.[0]?.id ?? 1);
        const mon = ctx.monsterById.get(monId);
        const entry = playable ? (ctx.rosterById?.get(monId) ?? null) : null;
        const moveIds = buildMoveList(mon, entry, playable ? (lf?.moves || []).map(m => m.id) : [], true, ctx);
        const cfg = {
          monsterId: monId,
          level: Number(lf?.level || 100),
          moveIds,
          stats: {
            hp: Math.max(1, Number(lf?.maxHp || 1000)),
            atk: Math.max(1, Number(lf?.stats?.atk || 380)),
            def: Math.max(1, Number(lf?.stats?.def || 320)),
            spAtk: Math.max(1, Number(lf?.stats?.spAtk || 380)),
            spDef: Math.max(1, Number(lf?.stats?.spDef || 320)),
            spd: Math.max(1, Number(lf?.stats?.spd || 340)),
          },
        };
        if (entry?.config?.soul) cfg.soul = {...entry.config.soul};
        else if (entry?.soulId) cfg.soul = {id: entry.soulId, mode: entry.soulMode || 'complete'};
        if (entry?.isAdv != null) cfg.isAdv = entry.isAdv;
        if (lf?.equipment?.suit?.id) cfg.equipment = {suit: lf.equipment.suit.id};
        if (lf?.resistance) cfg.resistance = structuredClone(lf.resistance);
        return cfg;
      });
      const teamCfgs = sideIdx === 0 ? [myCfgs, foeCfgs] : [foeCfgs, myCfgs];
      sim = createBattle({
        teams: teamCfgs,
        seed: ((baseSeed + w * 7919 + 17) >>> 0) || 1,
        mode: 'experimental',
        maxRounds: state.maxRounds || (K > 1 ? 49 : 10),
        challenger: worldChallenger,
        skipLimitations: true,
      }, ctx.data);

      // Sync own team exact runtime state
      const isFreshOpening = (state.round ?? 0) === 0 && (state.active?.[0] ?? 0) === 0 && (state.active?.[1] ?? 0) === 0;
      if (!isFreshOpening) {
        // Clear stale slot-0 entry effects/statuses produced by createBattle() after turn 0 or switch.
        for (let s = 0; s < 2; s++) {
          for (let k = 0; k < K; k++) {
            if (sim.teams[s][k]) {
              sim.teams[s][k].effects = [];
              sim.teams[s][k].statuses = [];
            }
          }
        }
      }
      for (let k = 0; k < K; k++) {
        const lf = myTeam[k];
        const sf = sim.teams[sideIdx][k];
        if (!lf || !sf) continue;
        sf.maxHp = Math.max(1, Number(lf.maxHp || sf.maxHp));
        sf.hp = Math.max(0, Math.min(sf.maxHp, Number(lf.hp ?? sf.maxHp)));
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
        if (lf.traitState && Object.keys(lf.traitState).length) {
          const prevDihuangRole = sf.traitState?.['dihuang:role'] ? {...sf.traitState['dihuang:role']} : null;
          sf.traitState = {...(sf.traitState || {}), ...structuredClone(lf.traitState)};
          reconcileDihuangRoleStats(sf, prevDihuangRole);
        }
        if (Array.isArray(lf.moves) && lf.moves.length) {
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
          if (lf.resistance.critPct != null) sf.critResist = Number(lf.resistance.critPct);
        }
      }
      // Sync opponent team visible runtime state
      for (let k = 0; k < K; k++) {
        const sf = sim.teams[foeIdx][k];
        const meta = foeMeta[k];
        if (meta.revealed && meta.lf) {
          syncFoeRuntimeState(sf, meta.lf, meta.isActive, strictLiveFow, liveView, k, keepFoeAuras);
        } else {
          sf.hp = meta.alive ? sf.maxHp : 0;
        }
      }
      sim.active = [...state.active];
      sim.fighters = [sim.teams[0][sim.active[0]], sim.teams[1][sim.active[1]]];
      weiyueApplyDefOverride(sim.fighters[0]);
      weiyueApplyDefOverride(sim.fighters[1]);
      sim.phase = state.phase;
      sim.pendingSwitch = [...(state.pendingSwitch || [false, false])];
      if (Array.isArray(state.sideState)) {
        sim.sideState = structuredClone(state.sideState);
      }
      if (Array.isArray(state.qilingBanished)) {
        sim.qilingBanished = structuredClone(state.qilingBanished);
      }
      sim.round = state.round ?? 0;
      sim.result = null;
    }

    let worldline = {
      assignments: [],
      uncoveredKeys: [...(plan?.uncoveredKeys || [])],
      appliedKeys: [],
      skippedKeys: [],
      skippedKinds: [],
    };
    if (plan?.assignments?.length) {
      const applied = applyWorldlineAssignment(sim, plan, {
        sideIdx, foeIdx, worldIndex: w, worldCount: numWorlds, state, liveView, ctx, seed: sim.rng,
      });
      worldline = {
        assignments: plan.assignments.map(({fact, value}) => ({key: fact.key, kind: fact.kind, value})),
        uncoveredKeys: [...(plan.uncoveredKeys || [])],
        appliedKeys: applied.appliedKeys,
        skippedKeys: applied.skippedKeys,
        skippedKinds: applied.skippedKinds,
      };
    }
    if (sim.uncertainties) delete sim.uncertainties;

    const selfLv = cloneLiveView(liveView);
    const foeLv = buildFoeLiveView(sim, liveView, sideIdx);
    const mem = sideIdx === 0 ? [selfLv, foeLv] : [foeLv, selfLv];
    worlds.push({sim, mem, seed: sim.rng, weight: worldWeight, worldline});
  }

  return worlds;
}

function terminalWinProb(result, sideIdx) {
  if (!result) return null;
  const myName = sideIdx === 0 ? 'A' : 'B';
  const foeName = sideIdx === 0 ? 'B' : 'A';
  if (result === myName) return 1.0;
  if (result === foeName) return 0.0;
  return 0.5;
}

// Spirits whose soul/trait may self-cleanse control statuses at turnStart/actionStart before move execution.
const TURN_START_SELF_CLEANSE_IDS = new Set([
  3432, // 柯尔霍德 (highMark turnStart)
  3711, // 圣光莫妮卡
  3741, // 上古魔尊·库贝萨 (turnStart)
  4004, // 圣光格劳瑞 (glEntryAtkConvert)
  4354, // 狂沙之主·萨特 (<1/2 HP turnStart)
  4677, // 星辰万象·天启星魂 (performStarQi)
  4797, // 帝弑001
  4911, // 星光·艾欧丽娅
  4920, // 光螳螂 (gtBlessArmedRound)
  4950, // 帝皇之戎 (dihuangRole===0)
  5000, // 圣灵谱尼
]);

// Spirits with meaningful <1/2 HP passives where keeping a 0-heal pass (a6) distinct from +250HP (a5) can matter.
const LOW_HP_PASSIVE_SOUL_IDS = new Set([
  3541, // 魔灵王·斯摩亚蒂
  3577, // 光之惩戒·英卡洛斯
  3741, // 上古魔尊·库贝萨
  4354, // 狂沙之主·萨特
  4903, // 帝戮
  4950, // 帝皇之戎
]);

function getMoveSlotForAction(fighter, actionIdx) {
  const moves = fighter?.moves;
  if (!moves?.length || actionIdx < 0 || actionIdx > 4) return null;
  if (actionIdx === 4) {
    for (let i = 0; i < moves.length; i++) if (moves[i].fifth) return moves[i];
    return null;
  }
  let regIdx = 0;
  for (let i = 0; i < moves.length; i++) {
    if (!moves[i].fifth) {
      if (regIdx === actionIdx) return moves[i];
      regIdx++;
    }
  }
  return null;
}

function getMoveCategoryForAction(fighter, actionIdx, moveById) {
  const slot = getMoveSlotForAction(fighter, actionIdx);
  if (!slot) return 0;
  const mv = moveById?.get?.(slot.id);
  return Number(mv?.Category ?? 0);
}

function hasGuaranteedControlSkip(self, foe) {
  if (!self) return false;
  if (TURN_START_SELF_CLEANSE_IDS.has(self.monsterId)) return false;
  if ((self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'starEmperorBlessing')) {
    return false;
  }
  // Non-wakeable control statuses only (exclude id=8 睡眠 which wakes up on incoming attack hit!)
  const hasNonWakeControl = (self.statuses || []).some(
    s => s && (s.turns == null || s.turns > 0) && STATUS_DEFS[s.id]?.control && s.id !== 8,
  );
  if (hasNonWakeControl) return true;
  const hasImmobilize = (self.effects || []).some(e => {
    if (!e || e.delay || !(e.turns == null || e.turns > 0)) return false;
    if (e.spec?.op === 'immobilize') return true;
    if (e.spec?.op === 'immobilizeIfStatus') {
      const sid = e.spec.statusId;
      return sid != null && (self.statuses || []).some(s => s.id === sid && (s.turns == null || s.turns > 0));
    }
    return false;
  });
  if (hasImmobilize) return true;
  return isDuelImmobilized(self, foe, canUseMoveSlot);
}

function hasNonConsumableRoundBlockStatus(self, foe, sim) {
  if (!self) return false;
  if (hasBafangZhenwudi(self) || leiyiAwakenedOverrides(self) || isWuweiSoul(self, sim)) return false;
  const isPermRoundBlock = (e, expectFoe) => (
    e && !e.delay && !e.countBased && e.hits == null
    && (e.turns == null || e.turns > 0)
    && e.spec?.op === 'blockStatus'
    && (e.spec.chance ?? 100) >= 100
    && e.spec.left == null
    && (expectFoe ? e.spec.actsOn === 'foe' : e.spec.actsOn !== 'foe')
  );
  return (self.effects || []).some(e => isPermRoundBlock(e, false))
    || (foe?.effects || []).some(e => isPermRoundBlock(e, true));
}

function isAllMovesFullPp(self, moveById) {
  if (!self?.moves?.length) return false;
  let checked = 0;
  for (const slot of self.moves) {
    if (!slot || slot.locked) continue;
    const maxPp = slot.maxPp != null ? slot.maxPp : (moveById?.get?.(slot.id)?.MaxPP ?? 0);
    if (maxPp <= 0) continue;
    checked++;
    if ((slot.pp ?? 0) < maxPp) return false;
  }
  return checked > 0;
}

/**
 * Search-time Equivalence-Class Action Deduplication.
 * Preserves RL `getLegalActionMask` untouched while collapsing deterministically equivalent
 * or strictly dominated actions in search candidates so `maxK` slots cover distinct tactics
 * (especially bench switches under control / duel / charm / round-blockStatus).
 */
export function selectTopActions(
  probs,
  mask,
  maxK,
  {ensureDiversity = false, sim = null, sideIdx = 0, moveById = null} = {},
) {
  const legal = [];
  for (let a = 0; a < mask.length; a++) {
    if (mask[a]) legal.push(a);
  }
  if (legal.length <= 1) return legal;
  legal.sort((a, b) => (probs[b] ?? 0) - (probs[a] ?? 0));

  let candidates = legal;
  let collapsedControl = false;

  if (sim && sim.phase === 'battle') {
    const self = sim.fighters?.[sideIdx];
    const foe = sim.fighters?.[1 - sideIdx];
    if (self) {
      candidates = [...legal];

      // 1. Guaranteed control / immobilize / duel-immobilize -> all skills skip identically
      const skillActs = candidates.filter(a => a < 5);
      if (skillActs.length > 1 && hasGuaranteedControlSkip(self, foe)) {
        collapsedControl = true;
        if (foe?.monsterId === 3613 && moveById) {
          // 3613 芳馨·茉蕊儿 branches on attack vs status move at turnStart: keep <=1 atk + <=1 status
          const repAtk = skillActs.find(a => {
            const cat = getMoveCategoryForAction(self, a, moveById);
            return cat === 1 || cat === 2;
          });
          const repSt = skillActs.find(a => getMoveCategoryForAction(self, a, moveById) === 4);
          const keep = new Set([repAtk, repSt].filter(x => x != null));
          if (keep.size === 0) keep.add(skillActs[0]);
          candidates = candidates.filter(a => a >= 5 || keep.has(a));
        } else {
          const rep = skillActs[0];
          candidates = candidates.filter(a => a >= 5 || a === rep);
        }
      } else if (skillActs.length > 1) {
        // 2a. 骑士决斗强制转第五 (aiou:duelConvertFifth): a0..a3 all become a4
        if (self.traitState?.['aiou:duelConvertFifth']?.a === 1 && candidates.includes(4)) {
          candidates = candidates.filter(a => a >= 4);
        }
        // 2b. 4808 米修莉入魅: all skills convert to 13749 摸摸 (keep 1 highest-PP slot to spare core PP)
        else if (self.traitState?.mxCharmed && foe?.monsterId === 4808 && foe.hp > 0) {
          let bestRep = skillActs[0];
          let bestPp = getMoveSlotForAction(self, bestRep)?.pp ?? 0;
          for (let k = 1; k < skillActs.length; k++) {
            const pp = getMoveSlotForAction(self, skillActs[k])?.pp ?? 0;
            if (pp > bestPp) {
              bestPp = pp;
              bestRep = skillActs[k];
            }
          }
          candidates = candidates.filter(a => a >= 5 || a === bestRep);
        }
        // 3. Non-consumable 100% round blockStatus aura: collapse >=2 status moves to 1 rep & deprioritize if crowded
        else if (moveById && hasNonConsumableRoundBlockStatus(self, foe, sim)) {
          const statusActs = candidates.filter(a => a < 5 && getMoveCategoryForAction(self, a, moveById) === 4);
          if (statusActs.length > 0) {
            const repSt = statusActs[0];
            if (statusActs.length > 1) {
              candidates = candidates.filter(a => !statusActs.includes(a) || a === repSt);
            }
            // If there are enough non-blocked actions to fill maxK, push the blocked status rep to the back
            const nonBlocked = candidates.filter(a => a !== repSt);
            if (nonBlocked.length >= maxK) {
              candidates = [...nonBlocked, repSt];
            }
          }
        }
      }

      // 4. Strictly dominated redundant potions (a5 HP vs a6 PP share identical non-skill pass timing)
      if (candidates.includes(5) && candidates.includes(6)) {
        const fullHp = (self.maxHp ?? 0) > 0 && (self.hp ?? 0) >= self.maxHp;
        const fullPp = isAllMovesFullPp(self, moveById);
        if (fullHp && fullPp) {
          // Both are identical 0-effect pass turns: keep the higher-prior one
          const drop = (probs[5] ?? 0) >= (probs[6] ?? 0) ? 6 : 5;
          candidates = candidates.filter(a => a !== drop);
        } else if (fullHp && !fullPp) {
          // a6 strictly dominates a5 (identical pass + restores PP, zero downside)
          candidates = candidates.filter(a => a !== 5);
        } else if (!fullHp && fullPp && !LOW_HP_PASSIVE_SOUL_IDS.has(self.monsterId)) {
          // a5 strictly dominates a6 (identical pass + heals 250 HP; a6 restores 0 PP)
          candidates = candidates.filter(a => a !== 6);
        }
      }
    }
  }

  if (candidates.length <= maxK) return candidates;

  const picked = candidates.slice(0, maxK);
  if (ensureDiversity && sim && sim.phase === 'battle') {
    const hasSkill = picked.some(a => a < 5);
    const hasSwitch = picked.some(a => a >= 7);
    if (!hasSkill && !collapsedControl) {
      const sk = candidates.find(a => a < 5);
      if (sk != null) picked[picked.length - 1] = sk;
    }
    if (!hasSwitch) {
      const swThresh = collapsedControl ? 0.002 : 0.015;
      const sw = candidates.find(a => a >= 7 && (probs[a] ?? 0) >= swThresh);
      if (sw != null) picked[picked.length - 1] = sw;
    }
    const f = sim.fighters?.[sideIdx];
    const lowPp = f && (f.moves || []).some(m => (m.pp ?? 0) <= 1);
    if (lowPp && candidates.includes(6) && !picked.includes(6) && (probs[6] ?? 0) >= 0.01) {
      picked[picked.length - 1] = 6;
    }
  }
  return picked;
}

const inPlaceClone = s => s;

function stepWorld(sim, mem, sideIdx, myActIdx, oppActIdx, data, moveById, seed, meanRoll, needFoeMem = true) {
  const foeIdx = 1 - sideIdx;
  const nextBase = cloneBattleState(sim, true);
  nextBase.rng = (seed >>> 0) || 1;
  const myEng = myActIdx >= 0 ? actionIndexToEngine(nextBase, sideIdx, myActIdx) : null;
  const oppEng = oppActIdx >= 0 ? actionIndexToEngine(nextBase, foeIdx, oppActIdx) : null;
  const pair = sideIdx === 0 ? [myEng, oppEng] : [oppEng, myEng];
  const preSnap = mem ? capturePreStepSnapshot(nextBase, pair, data, moveById) : null;
  const nextSim = stepBattle(nextBase, pair, data, inPlaceClone, {silent: true, meanRoll});
  if (!mem) return {sim: nextSim, mem: null};
  const nextMem = needFoeMem
    ? [cloneLiveView(mem[0]), cloneLiveView(mem[1])]
    : (sideIdx === 0 ? [cloneLiveView(mem[0]), null] : [null, cloneLiveView(mem[1])]);
  if (preSnap) {
    commitPostStepMemory(nextMem, preSnap, nextSim);
  }
  return {sim: nextSim, mem: nextMem};
}

/**
 * True when our active pet is alive while the opponent's active pet has fainted (`hp <= 0`)
 * and still has at least one living bench replacement.
 *
 * In Seer's live Peak 6v6 protocol, the server hides the opponent's forced replacement (`s2c 2407`)
 * until both sides commit their turn actions (123/123 live captures). That replacement is FREE
 * (does not consume the opponent's turn action), so search worlds must resolve the opponent's
 * forced switch BEFORE simulating the simultaneous battle turn — otherwise `stepBattle` in
 * `phase='battle'` treats the opponent's switch as a voluntary switch that skips their attack!
 */
export function hasPendingRootFoeForcedSwitch(state, sideIdx) {
  const foeIdx = 1 - sideIdx;
  if (!state || state.result || !isTeamBattle(state)) return false;
  if (state.phase === 'switch' && state.pendingSwitch?.[sideIdx]) return false;
  const selfF = state.fighters?.[sideIdx] ?? state.teams?.[sideIdx]?.[state.active?.[sideIdx]];
  const foeF = state.fighters?.[foeIdx] ?? state.teams?.[foeIdx]?.[state.active?.[foeIdx]];
  if (!selfF || selfF.hp <= 0 || !foeF || foeF.hp > 0) return false;
  const foeTeam = state.teams?.[foeIdx] || [];
  return foeTeam.some((m, idx) => idx !== state.active?.[foeIdx] && m && m.hp > 0);
}

/** Put sampled worlds into opponent-only forced-switch phase so the opponent NN evaluates bench replacements. */
export function prepareWorldsForRootFoeSwitch(worlds, foeIdx) {
  for (const wd of worlds) {
    wd.sim.phase = 'switch';
    wd.sim.pendingSwitch = [false, false];
    wd.sim.pendingSwitch[foeIdx] = true;
  }
}

/**
 * Stratified deterministic assignment of opponent free forced-switch replacements across worlds,
 * then execute the free `phase='switch'` transition so every world enters `phase='battle'` with
 * a live opponent fighter ready to attack on the same turn.
 */
export function applyRootFoeForcedSwitches(worlds, foeSwitchProbsList, sideIdx, ctx, baseSeed, meanRoll) {
  const foeIdx = 1 - sideIdx;
  const W = worlds.length;
  const worldWeights = normalizeWorldWeights(worlds);
  const stratU = [];
  let cumulative = 0;
  for (let w = 0; w < W; w++) {
    const wg = worldWeights[w] ?? 0;
    cumulative += wg;
    const mid = wg > 0 ? cumulative - wg * 0.5 : cumulative;
    stratU.push(Math.max(0, Math.min(1, mid)));
  }
  const chosenPets = [];
  for (let w = 0; w < W; w++) {
    const wd = worlds[w];
    const probs = foeSwitchProbsList[w] || [];
    const mask = getLegalActionMask(wd.sim, foeIdx);
    const legal = [];
    for (let a = 7; a < mask.length; a++) {
      if (mask[a]) legal.push({a, p: Math.max(1e-6, Number(probs[a] ?? 0))});
    }
    if (!legal.length) {
      wd.sim.phase = 'battle';
      wd.sim.pendingSwitch = [false, false];
      chosenPets.push('');
      continue;
    }
    legal.sort((x, y) => y.p - x.p || x.a - y.a);
    const totalP = legal.reduce((acc, x) => acc + x.p, 0) || 1;
    const u = stratU[w];
    let acc = 0;
    let chosenAct = legal[0].a;
    for (const item of legal) {
      acc += item.p / totalP;
      if (u <= acc + 1e-12) {
        chosenAct = item.a;
        break;
      }
    }
    const stepSeed = (baseSeed + w * 13007 + chosenAct * 97 + 53) >>> 0;
    const {sim: nextSim, mem: nextMem} = stepWorld(
      wd.sim, wd.mem, sideIdx, -1, chosenAct, ctx.data, ctx.moveById, stepSeed, meanRoll, true,
    );
    const newFoeName = nextSim.fighters?.[foeIdx]?.name || '';
    worlds[w] = {
      ...wd,
      sim: nextSim,
      mem: nextMem,
      seed: nextSim.rng,
      foeForcedSwitch: chosenAct,
      foeForcedPetName: newFoeName,
    };
    chosenPets.push(newFoeName);
  }
  return chosenPets;
}
function describeActionBrief(sim, sideIdx, actIdx, moveById) {
  if (actIdx < 0) return '等待';
  if (actIdx === 5) return '体力药';
  if (actIdx === 6) return '活力药';
  const hasTeams = isTeamBattle(sim);
  if (actIdx >= 7 && hasTeams) {
    const slot = actIdx - 7;
    const m = sim.teams[sideIdx]?.[slot];
    return m ? `切:${m.name}` : `切#${slot + 1}`;
  }
  const f = sim.fighters?.[sideIdx];
  if (!f) return `ACT_${actIdx}`;
  if (actIdx === 4) {
    const fifth = (f.moves || []).find(m => m.fifth);
    return fifth ? (moveById.get(fifth.id)?.Name ?? String(fifth.id)) : '第五';
  }
  const reg = (f.moves || []).filter(m => !m.fifth);
  const mv = reg[actIdx];
  return mv ? (moveById.get(mv.id)?.Name ?? String(mv.id)) : `技${actIdx + 1}`;
}

/**
 * Wave-Batched Neural-Guided Information-Set Simultaneous-Move MCTS (IS-SM-MCTS).
 *
 * Uses Decoupled PUCT + Virtual Loss across W FOW-determinized worlds so every wave
 * evaluates B=16..24 leaf nodes in a single batched neural forward pass, scaling smoothly
 * to 3–6 ply depth without mixed-depth horizon bias.
 */
function createMctsSearchSession(state, liveView, sideIdx, ctx, options = {}) {
  const startedMs = performance.now();
  const numWorlds = Math.max(1, Math.min(8, Number(options.numWorlds ?? 4)));
  const maxSims = Math.max(16, Math.min(2000, Number(options.simulations ?? 256)));
  const waveSize = Math.max(4, Math.min(48, Number(options.waveSize ?? 16)));
  const maxDepth = Math.max(2, Math.min(8, Number(options.maxDepth ?? 5)));
  const topA = Math.max(2, Math.min(13, Number(options.topA ?? 6)));
  const topB = Math.max(1, Math.min(13, Number(options.topB ?? 5)));
  const internalTopA = Math.max(2, Math.min(8, Number(options.internalTopA ?? 4)));
  const internalTopB = Math.max(1, Math.min(8, Number(options.internalTopB ?? 4)));
  const cPuctRoot = Number(options.cPuctRoot ?? 1.15);
  const cPuct = Number(options.cPuct ?? 0.85);
  const fpuReduction = Number(options.fpuReduction ?? 0.04);
  const meanRoll = options.meanRoll !== false;
  const strictLiveFow = options.strictLiveFow !== false;
  const obsMode = options.obsMode || 'live';
  const encodeObs = options.packedObs ? encodeObservationPacked : encodeObservation;
  const priorWeight = Number(options.priorWeight ?? 0.15);
  const temp = Math.max(0.01, Number(options.temp ?? 0.06));
  const simTrust = clamp(Number(options.simTrust ?? 1.0), 0, 1);
  const timeBudgetMs = Number(options.timeBudgetMs ?? 1500);
  const earlyStop = options.earlyStop !== false;

  const foeIdx = 1 - sideIdx;
  const K = isTeamBattle(state) ? state.teams[sideIdx].length : 1;
  const numActions = numActionsForTeamSize(K);
  const encCtx = options.encCtx || {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
  };

  const baseSeed = ((options.seed ?? ((state.round ?? 0) * 977 + 20261212)) >>> 0) || 1;
  const rng = mulberry32(baseSeed ^ 0xA5A5A5A5);

  const stats = {
    mode: 'mcts',
    depth: maxDepth,
    worlds: numWorlds,
    simulations: 0,
    waves: 0,
    tree_nodes: 0,
    max_depth_reached: 0,
    sim_steps: 0,
    nn_batches: 0,
    nn_states: 0,
    sim_ms: 0,
    sim_trust: simTrust,
    early_stopped: false,
  };

  const rootMaskSelf = getLegalActionMask(state, sideIdx);
  const legalSelf = [];
  for (let a = 0; a < rootMaskSelf.length; a++) if (rootMaskSelf[a]) legalSelf.push(a);

  let stage = 'init';
  let rootProbsSelf = options.rootProbsSelf ? Array.from(options.rootProbsSelf) : null;
  let rootVal = options.rootVal != null ? Number(options.rootVal) : null;
  let worlds = null;
  let rootFoeForcedSwitch = false;
  let roots = [];
  let rootCandA = [];
  let pendingLeaves = []; // [{parent, i, j, wIdx, sim, mem, depth, paths: [path...], obsSelfIdx, obsFoeIdx}]
  let nextWorldCursor = 0;

  const PENDING_SENTINEL = Symbol('pending');

  function makeFallbackResult(probsArr, wp, skippedReason) {
    const legal = legalSelf.length ? legalSelf : [0];
    const order = [...legal].sort((a, b) => (probsArr[b] ?? 0) - (probsArr[a] ?? 0));
    return {
      applied: false,
      skipped_reason: skippedReason,
      action: order[0],
      probs: probsArr,
      win_prob: wp,
      raw_top1: order[0],
      changed_top1: false,
      cand_a: order,
      cand_b: [],
      q_values: {},
      principal_variation: [],
      stats: {
        ...stats,
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function normalizePriors(cands, rawProbs, isRoot) {
    const n = cands.length;
    if (n <= 1) return [1.0];
    const floor = isRoot ? 0.03 / n : 0.01 / n;
    const out = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = cands[i];
      const p = a >= 0 ? Math.max(0, Number(rawProbs?.[a] ?? 0)) : 1.0;
      const v = p + floor;
      out[i] = v;
      sum += v;
    }
    if (sum <= 0) return new Array(n).fill(1 / n);
    for (let i = 0; i < n; i++) out[i] /= sum;
    return out;
  }

  function createNode(sim, mem, pSelf, pOpp, valueWp, depth, isRoot, forcedCandA = null) {
    stats.tree_nodes++;
    const term = terminalWinProb(sim.result, sideIdx);
    if (term != null) {
      return {sim, mem, depth, terminal: term, totalVisits: 0};
    }

    const maskA = getLegalActionMask(sim, sideIdx);
    const maskB = getLegalActionMask(sim, foeIdx);
    const maxKA = isRoot ? topA : internalTopA;
    const maxKB = isRoot ? topB : internalTopB;

    let candA;
    let candB;
    if (sim.phase === 'switch') {
      const sSw = Boolean(sim.pendingSwitch?.[sideIdx]);
      const fSw = Boolean(sim.pendingSwitch?.[foeIdx]);
      if (sSw && !fSw) {
        candA = forcedCandA || selectTopActions(pSelf, maskA, maxKA);
        candB = [-1];
      } else if (!sSw && fSw) {
        candA = [-1];
        candB = selectTopActions(pOpp, maskB, maxKB);
      } else {
        candA = forcedCandA || selectTopActions(pSelf, maskA, maxKA);
        candB = selectTopActions(pOpp, maskB, maxKB);
      }
    } else {
      candA = forcedCandA || selectTopActions(pSelf, maskA, maxKA, {
        ensureDiversity: isRoot,
        sim,
        sideIdx,
        moveById: ctx.moveById,
      });
      candB = selectTopActions(pOpp, maskB, maxKB, {
        ensureDiversity: isRoot,
        sim,
        sideIdx: foeIdx,
        moveById: ctx.moveById,
      });
    }
    if (!candA.length) candA = [-1];
    if (!candB.length) candB = [-1];

    const nA = candA.length;
    const nB = candB.length;
    return {
      sim,
      mem,
      depth,
      isRoot,
      terminal: null,
      candA,
      candB,
      priorA: normalizePriors(candA, pSelf, isRoot),
      priorB: normalizePriors(candB, pOpp, isRoot),
      valuePrior: clamp(valueWp, 0.01, 0.99),
      visitsA: new Float64Array(nA),
      valueSumA: new Float64Array(nA),
      inFlightA: new Float64Array(nA),
      visitsB: new Float64Array(nB),
      valueSumB: new Float64Array(nB), // stores Side A value; Side B value = visitsB - valueSumB
      inFlightB: new Float64Array(nB),
      jointVisits: isRoot ? Array.from({length: nA}, () => new Float64Array(nB)) : null,
      jointValueSum: isRoot ? Array.from({length: nA}, () => new Float64Array(nB)) : null,
      children: Array.from({length: nA}, () => new Array(nB).fill(null)),
      totalVisits: 0,
      inFlightTot: 0,
    };
  }

  function selectPair(node) {
    const nA = node.candA.length;
    const nB = node.candB.length;
    const c = node.isRoot ? cPuctRoot : cPuct;
    const sqrtN = Math.sqrt(1 + node.totalVisits + node.inFlightTot);
    const fpuA = clamp(node.valuePrior - (node.isRoot ? 0.0 : fpuReduction), 0.02, 0.98);
    const fpuB = clamp((1 - node.valuePrior) - (node.isRoot ? 0.0 : fpuReduction), 0.02, 0.98);

    let bestI = 0;
    if (nA > 1) {
      let bestScoreA = -Infinity;
      for (let i = 0; i < nA; i++) {
        const vA = node.visitsA[i];
        const infA = node.inFlightA[i];
        const denom = vA + infA;
        const qA = denom > 0
          ? (node.valueSumA[i] + infA * Math.max(0.0, fpuA - 0.25)) / denom
          : fpuA;
        const uA = c * node.priorA[i] * (sqrtN / (1 + denom));
        const sc = qA + uA + rng() * 1e-4;
        if (sc > bestScoreA) {
          bestScoreA = sc;
          bestI = i;
        }
      }
    }

    let bestJ = 0;
    if (nB > 1) {
      let bestScoreB = -Infinity;
      for (let j = 0; j < nB; j++) {
        const vB = node.visitsB[j];
        const infB = node.inFlightB[j];
        const denom = vB + infB;
        const valSumB = vB - node.valueSumB[j]; // Side B win prob sum
        const qB = denom > 0
          ? (valSumB + infB * Math.max(0.0, fpuB - 0.25)) / denom
          : fpuB;
        const uB = c * node.priorB[j] * (sqrtN / (1 + denom));
        const sc = qB + uB + rng() * 1e-4;
        if (sc > bestScoreB) {
          bestScoreB = sc;
          bestJ = j;
        }
      }
    }

    return {i: bestI, j: bestJ};
  }

  function backupPath(path, valueWp) {
    for (let k = path.length - 1; k >= 0; k--) {
      const {node, i, j} = path[k];
      node.inFlightTot = Math.max(0, node.inFlightTot - 1);
      node.inFlightA[i] = Math.max(0, node.inFlightA[i] - 1);
      node.inFlightB[j] = Math.max(0, node.inFlightB[j] - 1);
      node.totalVisits += 1;
      node.visitsA[i] += 1;
      node.valueSumA[i] += valueWp;
      node.visitsB[j] += 1;
      node.valueSumB[j] += valueWp;
      if (node.jointVisits) {
        node.jointVisits[i][j] += 1;
        node.jointValueSum[i][j] += valueWp;
      }
    }
    stats.simulations++;
  }

  function releaseVirtualLoss(path) {
    for (let k = path.length - 1; k >= 0; k--) {
      const {node, i, j} = path[k];
      node.inFlightTot = Math.max(0, node.inFlightTot - 1);
      node.inFlightA[i] = Math.max(0, node.inFlightA[i] - 1);
      node.inFlightB[j] = Math.max(0, node.inFlightB[j] - 1);
    }
  }

  function shouldEarlyStop() {
    if (!earlyStop || stats.simulations < Math.max(64, Math.floor(maxSims * 0.4))) return false;
    const nA = rootCandA.length;
    if (nA <= 1) return true;
    const totV = new Float64Array(nA);
    const totQ = new Float64Array(nA);
    let sumV = 0;
    for (const r of roots) {
      if (!r || r.terminal != null) continue;
      for (let i = 0; i < nA; i++) {
        totV[i] += r.visitsA[i];
        totQ[i] += r.valueSumA[i];
        sumV += r.visitsA[i];
      }
    }
    if (sumV <= 0) return false;
    let best = 0;
    let second = -1;
    for (let i = 1; i < nA; i++) {
      if (totV[i] > totV[best]) {
        second = best;
        best = i;
      } else if (second < 0 || totV[i] > totV[second]) {
        second = i;
      }
    }
    const share = totV[best] / sumV;
    const qBest = totV[best] > 0 ? totQ[best] / totV[best] : 0.5;
    const qSec = (second >= 0 && totV[second] > 0) ? totQ[second] / totV[second] : 0.0;
    return share >= 0.84 && (qBest - qSec) >= 0.07;
  }

  function extractPv(rootNode, chosenAction) {
    const pv = [];
    if (!rootNode || rootNode.terminal != null) return pv;
    let node = rootNode;
    for (let step = 0; step < 3; step++) {
      if (!node || node.terminal != null || !node.candA?.length) break;
      let bi = 0;
      if (step === 0) {
        const idx = node.candA.indexOf(chosenAction);
        bi = idx >= 0 ? idx : 0;
      } else {
        for (let i = 1; i < node.candA.length; i++) {
          if (node.visitsA[i] > node.visitsA[bi]) bi = i;
        }
      }
      let bj = 0;
      for (let j = 1; j < node.candB.length; j++) {
        if (node.visitsB[j] > node.visitsB[bj]) bj = j;
      }
      const a = node.candA[bi];
      const b = node.candB[bj];
      const aStr = describeActionBrief(node.sim, sideIdx, a, ctx.moveById);
      const bStr = describeActionBrief(node.sim, foeIdx, b, ctx.moveById);
      if (step === 0) {
        pv.push(b < 0 ? `我:${aStr}` : `我:${aStr} vs 敌:${bStr}`);
      } else {
        const prefix = step === 1 ? '次' : `R+${step}`;
        pv.push(b < 0 ? `${prefix}:${aStr}` : (a < 0 ? `${prefix}:敌${bStr}` : `${prefix}:${aStr}/${bStr}`));
      }
      const nxt = node.children?.[bi]?.[bj];
      if (!nxt || nxt === PENDING_SENTINEL) break;
      if (nxt.terminal != null) {
        pv.push(nxt.terminal > 0.5 ? '斩杀胜' : (nxt.terminal < 0.5 ? '落败' : '平局'));
        break;
      }
      node = nxt;
    }
    return pv;
  }

  function finalizeMcts() {
    const nA = rootCandA.length;
    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
    const visitsByA = new Float64Array(nA);
    const valueSumByA = new Float64Array(nA);
    let totalRootVisits = 0;

    for (const r of roots) {
      if (!r || r.terminal != null) continue;
      for (let i = 0; i < nA; i++) {
        visitsByA[i] += r.visitsA[i];
        valueSumByA[i] += r.valueSumA[i];
        totalRootVisits += r.visitsA[i];
      }
    }

    const qByAction = {};
    const visitsMap = {};
    for (let i = 0; i < nA; i++) {
      const a = rootCandA[i];
      const v = visitsByA[i];
      visitsMap[String(a)] = Math.round(v);
      qByAction[a] = v > 0 ? valueSumByA[i] / v : Math.max(0.01, baseWp - 0.12);
    }

    // Visit-stabilized Q + PUCT visit concentration + SimTrust-gated neural prior
    const effTemp = temp / Math.max(0.15, simTrust);
    const effPriorW = priorWeight + (1 - simTrust) * 1.2;
    const visitBonusW = 0.55 * simTrust;
    const scores = rootCandA.map((a, i) => {
      const q = qByAction[a];
      const vShare = totalRootVisits > 0 ? (visitsByA[i] + 0.25) / (totalRootVisits + 0.25 * nA) : (1 / nA);
      const p = Math.max(1e-4, rootProbsSelf[a] ?? 1e-4);
      return (q / effTemp) + visitBonusW * Math.log(vShare) + effPriorW * Math.log(p);
    });
    const maxS = Math.max(...scores);
    const exps = scores.map(s => Math.exp(s - maxS));
    const sumE = exps.reduce((x, y) => x + y, 0) || 1;
    const candProbs = exps.map(x => x / sumE);

    const fullProbs = new Array(numActions).fill(0);
    for (let i = 0; i < nA; i++) fullProbs[rootCandA[i]] = candProbs[i];

    let bestIdx = 0;
    for (let i = 1; i < nA; i++) if (candProbs[i] > candProbs[bestIdx]) bestIdx = i;
    const chosenAction = rootCandA[bestIdx];
    const rawTop1 = legalSelf.reduce((best, a) => ((rootProbsSelf[a] ?? 0) > (rootProbsSelf[best] ?? 0) ? a : best), legalSelf[0]);

    const bestQ = qByAction[chosenAction] ?? baseWp;
    const blendedWp = clamp((1 - 0.70 * simTrust) * baseWp + (0.70 * simTrust) * bestQ, 0, 1);
    const pv = extractPv(roots[0], chosenAction);

    stage = 'done';
    return {
      applied: true,
      action: chosenAction,
      probs: fullProbs,
      win_prob: blendedWp,
      raw_win_prob: baseWp,
      search_win_prob: bestQ,
      raw_top1: rawTop1,
      changed_top1: chosenAction !== rawTop1,
      cand_a: rootCandA,
      cand_b: roots[0]?.candB || [],
      q_values: Object.fromEntries(rootCandA.map(a => [String(a), Number((qByAction[a] ?? baseWp).toFixed(4))])),
      root_visits: visitsMap,
      principal_variation: pv,
      stats: {
        ...stats,
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function collectNextWave() {
    if (
      stats.simulations >= maxSims
      || (performance.now() - startedMs) >= timeBudgetMs * 0.90
      || shouldEarlyStop()
    ) {
      if (stats.simulations < maxSims && (performance.now() - startedMs) < timeBudgetMs * 0.90) {
        stats.early_stopped = true;
      }
      return {done: true, result: finalizeMcts()};
    }

    const tSim0 = performance.now();
    pendingLeaves = [];
    const pendingKeyMap = new Map(); // `nodeId` via object ref -> reuse Map per parent
    const obsBatch = [];

    const maxAttempts = waveSize * 3;
    let attempts = 0;
    while (
      pendingLeaves.length < waveSize
      && stats.simulations + pendingLeaves.length < maxSims
      && attempts < maxAttempts
    ) {
      attempts++;
      const wIdx = nextWorldCursor % roots.length;
      nextWorldCursor++;
      const root = roots[wIdx];
      if (!root || root.terminal != null) continue;

      let node = root;
      const path = [];
      let expandedOrFinished = false;

      while (node.depth < maxDepth) {
        const {i, j} = selectPair(node);
        node.inFlightTot += 1;
        node.inFlightA[i] += 1;
        node.inFlightB[j] += 1;
        path.push({node, i, j});

        const child = node.children[i][j];
        if (child === PENDING_SENTINEL) {
          // Already queued in this wave; attach path so it gets backed up when eval returns
          const leafList = pendingKeyMap.get(node);
          const existing = leafList?.get(`${i}:${j}`);
          if (existing) {
            existing.paths.push(path);
          } else {
            releaseVirtualLoss(path);
          }
          expandedOrFinished = true;
          break;
        }
        if (child == null) {
          const a = node.candA[i];
          const b = node.candB[j];
          const nextDepth = node.depth + 1;
          if (nextDepth > stats.max_depth_reached) stats.max_depth_reached = nextDepth;
          const stepSeed = (baseSeed + wIdx * 10007 + stats.sim_steps * 313 + (a + 2) * 37 + (b + 2) * 17) >>> 0;
          try {
            stats.sim_steps++;
            const needFoeMem = nextDepth < maxDepth;
            const {sim: nextSim, mem: nextMem} = stepWorld(
              node.sim, node.mem, sideIdx, a, b, ctx.data, ctx.moveById, stepSeed, meanRoll, needFoeMem,
            );
            const termWp = terminalWinProb(nextSim.result, sideIdx);
            if (termWp != null) {
              node.children[i][j] = {sim: nextSim, mem: nextMem, depth: nextDepth, terminal: termWp, totalVisits: 1};
              stats.tree_nodes++;
              backupPath(path, termWp);
            } else {
              node.children[i][j] = PENDING_SENTINEL;
              const lvSelf = obsMode === 'live' ? nextMem?.[sideIdx] : null;
              const obsSelfIdx = obsBatch.length;
              obsBatch.push(encodeObs(nextSim, sideIdx, encCtx, lvSelf));
              let obsFoeIdx = -1;
              if (nextDepth < maxDepth) {
                const needFoeP = !(nextSim.phase === 'switch' && nextSim.pendingSwitch?.[sideIdx] && !nextSim.pendingSwitch?.[foeIdx]);
                if (needFoeP) {
                  const lvFoe = obsMode === 'live' ? nextMem?.[foeIdx] : null;
                  obsFoeIdx = obsBatch.length;
                  obsBatch.push(encodeObs(nextSim, foeIdx, encCtx, lvFoe));
                }
              }
              const leafEntry = {
                parent: node,
                i,
                j,
                wIdx,
                sim: nextSim,
                mem: nextMem,
                depth: nextDepth,
                paths: [path],
                obsSelfIdx,
                obsFoeIdx,
              };
              pendingLeaves.push(leafEntry);
              let pMap = pendingKeyMap.get(node);
              if (!pMap) {
                pMap = new Map();
                pendingKeyMap.set(node, pMap);
              }
              pMap.set(`${i}:${j}`, leafEntry);
            }
          } catch {
            // Invalid branch: release virtual loss and back up neutral value
            backupPath(path, node.valuePrior);
          }
          expandedOrFinished = true;
          break;
        }
        if (child.terminal != null) {
          backupPath(path, child.terminal);
          expandedOrFinished = true;
          break;
        }
        if (child.depth >= maxDepth) {
          backupPath(path, child.valuePrior);
          expandedOrFinished = true;
          break;
        }
        node = child;
      }

      if (!expandedOrFinished && path.length > 0) {
        backupPath(path, node.valuePrior ?? 0.5);
      }
    }

    stats.sim_ms += performance.now() - tSim0;
    if (obsBatch.length === 0) {
      return {done: true, result: finalizeMcts()};
    }
    stage = 'mcts_wave';
    stats.waves++;
    stats.nn_batches++;
    stats.nn_states += obsBatch.length;
    return {done: false, stage, obs: obsBatch};
  }

  return {
    start() {
      if (state.result || legalSelf.length <= 1) {
        const fallback = rootProbsSelf || new Array(numActions).fill(0);
        if (!rootProbsSelf && legalSelf.length === 1) fallback[legalSelf[0]] = 1.0;
        return {
          done: true,
          result: makeFallbackResult(
            fallback,
            clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1),
            legalSelf.length <= 1 ? 'single_legal' : 'terminal',
          ),
        };
      }

      const tSim0 = performance.now();
      worlds = sampleDeterminizedWorlds(state, liveView, sideIdx, ctx, {
        numWorlds,
        strictLiveFow,
        keepFoeAuras: Boolean(options.keepFoeAuras),
        stateIsHydrated: Boolean(options.stateIsHydrated),
        challengerKnown: options.challengerKnown,
        bpOppPool: options.bpOppPool || null,
        uncertainties: options.uncertainties,
        seed: baseSeed,
      });
      rootFoeForcedSwitch = hasPendingRootFoeForcedSwitch(state, sideIdx);
      if (rootFoeForcedSwitch) {
        prepareWorldsForRootFoeSwitch(worlds, foeIdx);
      }

      const obsBatch = [];
      const needSelf = rootProbsSelf == null || rootVal == null;
      if (needSelf) {
        const lvSelf = obsMode === 'live' ? liveView : null;
        obsBatch.push(encodeObs(state, sideIdx, encCtx, lvSelf));
      }
      const needFoeEval = rootFoeForcedSwitch
        || !(state.phase === 'switch' && state.pendingSwitch?.[sideIdx] && !state.pendingSwitch?.[foeIdx]);
      if (needFoeEval) {
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          obsBatch.push(encodeObs(worlds[w].sim, foeIdx, encCtx, lvFoe));
        }
      }
      stats.sim_ms += performance.now() - tSim0;

      if (obsBatch.length === 0) {
        const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
        rootCandA = selectTopActions(rootProbsSelf, rootMaskSelf, topA, {
          ensureDiversity: state.phase === 'battle',
          sim: worlds[0].sim,
          sideIdx,
          moveById: ctx.moveById,
        });
        roots = worlds.map(wd => createNode(wd.sim, wd.mem, rootProbsSelf, [], baseWp, 0, true, rootCandA));
        return collectNextWave();
      }

      stage = rootFoeForcedSwitch
        ? (needSelf ? 'mcts_root_foe_switch_both' : 'mcts_root_foe_switch')
        : (needSelf ? 'mcts_root_both' : 'mcts_root_foe');
      stats.nn_batches++;
      stats.nn_states += obsBatch.length;
      return {done: false, stage, obs: obsBatch};
    },

    advance(evalBatch) {
      const probsList = evalBatch?.probs || [];
      const valuesList = evalBatch?.values || [];

      if (stage === 'mcts_root_foe_switch_both' || stage === 'mcts_root_foe_switch') {
        const tSim0 = performance.now();
        let off = 0;
        if (stage === 'mcts_root_foe_switch_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        const foeSwitchProbs = [];
        for (let w = 0; w < worlds.length; w++) {
          foeSwitchProbs.push(probsList[off + w] ? Array.from(probsList[off + w]) : []);
        }
        applyRootFoeForcedSwitches(worlds, foeSwitchProbs, sideIdx, ctx, baseSeed, meanRoll);
        stats.sim_steps += worlds.length;
        const obsBatch = [];
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          obsBatch.push(encodeObs(worlds[w].sim, foeIdx, encCtx, lvFoe));
        }
        stats.sim_ms += performance.now() - tSim0;
        stage = 'mcts_root_foe';
        stats.nn_batches++;
        stats.nn_states += obsBatch.length;
        return {done: false, stage, obs: obsBatch};
      }

      if (stage === 'mcts_root_both' || stage === 'mcts_root_foe') {
        let off = 0;
        if (stage === 'mcts_root_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
        rootCandA = selectTopActions(rootProbsSelf, rootMaskSelf, topA, {
          ensureDiversity: state.phase === 'battle',
          sim: worlds[0].sim,
          sideIdx,
          moveById: ctx.moveById,
        });
        roots = worlds.map((wd, w) => {
          const pOpp = probsList[off + w] ? Array.from(probsList[off + w]) : [];
          return createNode(wd.sim, wd.mem, rootProbsSelf, pOpp, baseWp, 0, true, rootCandA);
        });
        return collectNextWave();
      }

      if (stage === 'mcts_wave') {
        for (const leaf of pendingLeaves) {
          const vWp = clamp((Number(valuesList[leaf.obsSelfIdx] ?? 0) + 1) * 0.5, 0, 1);
          const pSelf = probsList[leaf.obsSelfIdx] ? Array.from(probsList[leaf.obsSelfIdx]) : [];
          const pOpp = (leaf.obsFoeIdx >= 0 && probsList[leaf.obsFoeIdx])
            ? Array.from(probsList[leaf.obsFoeIdx])
            : [];
          const newNode = createNode(leaf.sim, leaf.mem, pSelf, pOpp, vWp, leaf.depth, false);
          leaf.parent.children[leaf.i][leaf.j] = newNode;
          for (const path of leaf.paths) {
            backupPath(path, vWp);
          }
        }
        return collectNextWave();
      }

      return {done: true, result: finalizeMcts()};
    },
  };
}

/**
 * Create a stateful batched 1-ply / 2-ply / IS-SM-MCTS neural-guided search session.
 */
export function createSearchSession(state, liveView, sideIdx, ctx, options = {}) {
  const mode = String(options.mode || '2ply').toLowerCase();
  if (mode === 'mcts') {
    return createRootSeededMctsSession(
      state,
      liveView,
      sideIdx,
      ctx,
      {
        sampleDeterminizedWorlds,
        terminalWinProb,
        selectTopActions,
        stepWorld,
        describeActionBrief,
        hasPendingRootFoeForcedSwitch,
        prepareWorldsForRootFoeSwitch,
        applyRootFoeForcedSwitches,
        acquireObsWaveBuffer,
        releaseObsWaveBuffer,
        slicePackedObsFromWave,
      },
      options,
    );
  }
  const startedMs = performance.now();
  const depth = mode === '1ply' ? 1 : 2;
  const numWorlds = Math.max(1, Math.min(8, Number(options.numWorlds ?? 2)));
  const topA = Math.max(2, Math.min(13, Number(options.topA ?? 5)));
  const topB = Math.max(1, Math.min(13, Number(options.topB ?? 4)));
  const ply2Pairs = Math.max(1, Math.min(25, Number(options.ply2Pairs ?? 8)));
  const ply2TopA = Math.max(1, Math.min(6, Number(options.ply2TopA ?? 3)));
  const ply2TopB = Math.max(1, Math.min(6, Number(options.ply2TopB ?? 3)));
  const meanRoll = options.meanRoll !== false;
  const strictLiveFow = options.strictLiveFow !== false;
  const obsMode = options.obsMode || 'live';
  const binaryWave = Boolean(options.binaryWave);
  const packedObs = Boolean(options.packedObs);
  const useWaveBuf = binaryWave || packedObs;
  const priorWeight = Number(options.priorWeight ?? 0.50);
  const temp = Math.max(0.01, Number(options.temp ?? 0.08));
  const nashWeight = clamp(Number(options.nashWeight ?? 0.65), 0, 1);
  const riskWeight = clamp(Number(options.riskWeight ?? 0.25), 0, 0.5);
  const ply2Blend = clamp(Number(options.ply2Blend ?? 0.8), 0, 1);
  const simTrust = clamp(Number(options.simTrust ?? 1.0), 0, 1);
  const foeIdx = 1 - sideIdx;
  const K = isTeamBattle(state) ? state.teams[sideIdx].length : 1;
  const numActions = numActionsForTeamSize(K);

  const encCtx = options.encCtx || {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize: K,
    obsMode,
  };

  let waveBuf = useWaveBuf ? acquireObsWaveBuffer(K) : null;
  function releaseWave() {
    if (waveBuf) {
      releaseObsWaveBuffer(K, waveBuf);
      waveBuf = null;
    }
  }
  const waveSims = [];
  const waveSides = [];
  const waveLvs = [];
  function enqueueObs(s, sd, lv) {
    const idx = waveSims.length;
    waveSims.push(s);
    waveSides.push(sd);
    waveLvs.push(lv);
    return idx;
  }
  function flushWaveObs(stageName) {
    const n = waveSims.length;
    if (n === 0) return null;
    stats.nn_batches++;
    stats.nn_states += n;
    if (useWaveBuf && waveBuf) {
      const {views, buf} = waveBuf.prepare(n);
      for (let i = 0; i < n; i++) {
        encodeObservationInto(waveSims[i], waveSides[i], encCtx, views, i, waveLvs[i]);
      }
      waveSims.length = 0;
      waveSides.length = 0;
      waveLvs.length = 0;
      if (binaryWave) {
        return {done: false, stage: stageName, obsBin: buf, obsCount: n};
      }
      return {done: false, stage: stageName, obs: slicePackedObsFromWave(views, n, K), obsBin: buf, obsCount: n};
    }
    const obsBatch = new Array(n);
    for (let i = 0; i < n; i++) {
      obsBatch[i] = encodeObservation(waveSims[i], waveSides[i], encCtx, waveLvs[i]);
    }
    waveSims.length = 0;
    waveSides.length = 0;
    waveLvs.length = 0;
    return {done: false, stage: stageName, obs: obsBatch};
  }

  const stats = {
    mode,
    depth,
    worlds: numWorlds,
    sim_steps: 0,
    nn_batches: 0,
    nn_states: 0,
    ply1_nodes: 0,
    ply2_nodes: 0,
    ply2_leaves: 0,
    sim_ms: 0,
    sim_trust: simTrust,
  };

  const rootMaskSelf = new Uint8Array(numActions);
  fillLegalActionMask(state, sideIdx, K, rootMaskSelf, 0);
  const scratchMaskA = new Uint8Array(numActions);
  const scratchMaskB = new Uint8Array(numActions);
  const legalSelf = [];
  for (let a = 0; a < rootMaskSelf.length; a++) {
    if (rootMaskSelf[a]) legalSelf.push(a);
  }

  let stage = 'init';
  let rootProbsSelf = options.rootProbsSelf ? Array.from(options.rootProbsSelf) : null;
  let rootVal = options.rootVal != null ? Number(options.rootVal) : null;
  let worlds = null;
  let rootFoeForcedSwitch = false;
  let candA = [];
  let candB = [];
  let rootOppProbs = new Array(numActions).fill(0);
  let singleSideSwitch = false;
  let ply1Nodes = []; // [{w, ai, bi, a, b, sim, mem, terminal, v1, p1Self, p1Opp, vFinal, bestReplyStr}]
  let ply1EvalMap = []; // [{nodeIdx, isFoe}]
  let ply2Records = []; // [{nodeIdx, a2Idx, b2Idx, a2, b2, terminal, v2}]
  let ply2EvalMap = []; // [{recIdx}]
  let ply2Plans = new Map(); // nodeIdx -> {candA2, candB2, singleSwitchSide}

  const baseSeed = ((options.seed ?? ((state.round ?? 0) * 977 + 20261212)) >>> 0) || 1;

  function makeFallbackResult(probsArr, wp, skippedReason) {
    releaseWave();
    const legal = legalSelf.length ? legalSelf : [0];
    const order = [...legal].sort((a, b) => (probsArr[b] ?? 0) - (probsArr[a] ?? 0));
    return {
      applied: false,
      skipped_reason: skippedReason,
      action: order[0],
      probs: probsArr,
      win_prob: wp,
      raw_top1: order[0],
      changed_top1: false,
      cand_a: order,
      cand_b: [],
      q_values: {},
      principal_variation: [],
      stats: {
        ...stats,
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function finalize() {
    const nA = candA.length;
    const nB = candB.length;
    // Aggregate root Q-matrix across worlds (weighted by world.weight, equal if absent)
    const worldWeights = normalizeWorldWeights(worlds || []);
    const qSum = Array.from({length: nA}, () => new Array(nB).fill(0));
    const qWeight = Array.from({length: nA}, () => new Array(nB).fill(0));
    const bestPvByCell = Array.from({length: nA}, () => new Array(nB).fill(''));

    for (const nd of ply1Nodes) {
      const val = nd.vFinal != null ? nd.vFinal : nd.v1;
      if (val == null || !Number.isFinite(val)) continue;
      const wg = worldWeights[nd.w] ?? 0;
      qSum[nd.ai][nd.bi] += val * wg;
      qWeight[nd.ai][nd.bi] += wg;
      if (nd.w === 0 && nd.bestReplyStr) {
        bestPvByCell[nd.ai][nd.bi] = nd.bestReplyStr;
      }
    }

    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);
    const qMat = Array.from({length: nA}, (_, ai) =>
      Array.from({length: nB}, (__, bi) => (qWeight[ai][bi] > 0 ? qSum[ai][bi] / qWeight[ai][bi] : baseWp)),
    );

    const qByAction = {};
    let oppWeights;
    let nashVal = baseWp;
    if (singleSideSwitch || nB === 1) {
      oppWeights = [1.0];
      for (let ai = 0; ai < nA; ai++) qByAction[candA[ai]] = qMat[ai][0];
      nashVal = Math.max(...candA.map(a => qByAction[a]));
    } else {
      const sol = solveMatrix(qMat, 800);
      nashVal = sol.value;
      const pOppSub = candB.map(b => Math.max(1e-4, rootOppProbs[b] ?? 0));
      const pOppSum = pOppSub.reduce((x, y) => x + y, 0) || 1;
      const pOppNorm = pOppSub.map(x => x / pOppSum);
      oppWeights = candB.map((_, bi) => nashWeight * sol.b[bi] + (1 - nashWeight) * pOppNorm[bi]);
      for (let ai = 0; ai < nA; ai++) {
        let ev = 0;
        let worstPlausible = Infinity;
        for (let bi = 0; bi < nB; bi++) {
          const v = qMat[ai][bi];
          ev += v * oppWeights[bi];
          if (oppWeights[bi] >= 0.12 || pOppNorm[bi] >= 0.12) {
            if (v < worstPlausible) worstPlausible = v;
          }
        }
        if (!Number.isFinite(worstPlausible)) worstPlausible = Math.min(...qMat[ai]);
        qByAction[candA[ai]] = (1 - riskWeight) * ev + riskWeight * worstPlausible;
      }
    }

    // Combine searched Q-value with neural policy prior (KL-regularized prior anchoring)
    const effTemp = temp / Math.max(0.15, simTrust);
    const effPriorW = priorWeight + (1 - simTrust) * 1.2;
    const rawLogScores = candA.map(a => {
      const q = qByAction[a] ?? baseWp;
      const p = Math.max(1e-4, rootProbsSelf[a] ?? 1e-4);
      return (q / effTemp) + effPriorW * Math.log(p);
    });
    const maxS = Math.max(...rawLogScores);
    const exps = rawLogScores.map(s => Math.exp(s - maxS));
    const sumE = exps.reduce((x, y) => x + y, 0) || 1;
    const candProbs = exps.map(x => x / sumE);

    const fullProbs = new Array(numActions).fill(0);
    for (let ai = 0; ai < nA; ai++) fullProbs[candA[ai]] = candProbs[ai];

    let bestAi = 0;
    for (let ai = 1; ai < nA; ai++) {
      if (candProbs[ai] > candProbs[bestAi]) bestAi = ai;
    }
    const chosenAction = candA[bestAi];
    const rawTop1 = legalSelf.reduce((best, a) => ((rootProbsSelf[a] ?? 0) > (rootProbsSelf[best] ?? 0) ? a : best), legalSelf[0]);

    // Build compact principal variation preview for HUD / logging
    const pv = [];
    const w0Sim = worlds[0].sim;
    let mainBi = 0;
    for (let bi = 1; bi < nB; bi++) {
      if (oppWeights[bi] > oppWeights[mainBi]) mainBi = bi;
    }
    const myMoveName = describeActionBrief(w0Sim, sideIdx, chosenAction, ctx.moveById);
    if (singleSideSwitch) {
      pv.push(`我:${myMoveName}`);
    } else {
      const oppMoveName = describeActionBrief(w0Sim, foeIdx, candB[mainBi], ctx.moveById);
      pv.push(`我:${myMoveName} vs 敌:${oppMoveName}`);
    }
    if (bestPvByCell[bestAi]?.[mainBi]) {
      pv.push(bestPvByCell[bestAi][mainBi]);
    }

    const bestQ = qByAction[chosenAction] ?? nashVal;
    const blendedWp = clamp((1 - 0.65 * simTrust) * baseWp + (0.65 * simTrust) * bestQ, 0, 1);

    stage = 'done';
    releaseWave();
    return {
      applied: true,
      action: chosenAction,
      probs: fullProbs,
      win_prob: blendedWp,
      raw_win_prob: baseWp,
      search_win_prob: bestQ,
      raw_top1: rawTop1,
      changed_top1: chosenAction !== rawTop1,
      cand_a: candA,
      cand_b: candB,
      q_values: Object.fromEntries(candA.map(a => [String(a), Number((qByAction[a] ?? baseWp).toFixed(4))])),
      q_matrix: qMat.map(row => row.map(v => Number(v.toFixed(4)))),
      opp_weights: oppWeights.map(v => Number(v.toFixed(4))),
      principal_variation: pv,
      stats: {
        ...stats,
        elapsed_ms: Number((performance.now() - startedMs).toFixed(2)),
      },
    };
  }

  function buildPly1Batch() {
    const tSim0 = performance.now();
    // Pick self & foe root candidates
    candA = selectTopActions(rootProbsSelf, rootMaskSelf, topA, {
      ensureDiversity: true,
      sim: worlds[0].sim,
      sideIdx,
      moveById: ctx.moveById,
    });

    const needSelfSwitch = state.phase === 'switch' && Boolean(state.pendingSwitch?.[sideIdx]);
    const needFoeSwitch = state.phase === 'switch' && Boolean(state.pendingSwitch?.[foeIdx]);
    if (needSelfSwitch && !needFoeSwitch) {
      singleSideSwitch = true;
      candB = [-1];
    } else {
      singleSideSwitch = false;
      const oppMask = new Uint8Array(numActions);
      for (const wd of worlds) {
        fillLegalActionMask(wd.sim, foeIdx, K, scratchMaskB, 0);
        for (let b = 0; b < numActions; b++) if (scratchMaskB[b]) oppMask[b] = 1;
      }
      candB = selectTopActions(rootOppProbs, oppMask, topB, {
        ensureDiversity: state.phase === 'battle',
        sim: worlds[0].sim,
        sideIdx: foeIdx,
        moveById: ctx.moveById,
      });
      if (candB.length === 0) candB = [-1];
    }

    ply1Nodes = [];
    ply1EvalMap = [];
    waveSims.length = 0;
    waveSides.length = 0;
    waveLvs.length = 0;

    for (let w = 0; w < worlds.length; w++) {
      const wd = worlds[w];
      fillLegalActionMask(wd.sim, foeIdx, K, scratchMaskB, 0);
      const oppMaskW = scratchMaskB;
      for (let ai = 0; ai < candA.length; ai++) {
        const a = candA[ai];
        for (let bi = 0; bi < candB.length; bi++) {
          const b = candB[bi];
          // If candidate b isn't legal in world w (e.g. a switch slot that's dead in this world),
          // map it to world w's top legal opponent action so every world stays valid.
          let effB = b;
          if (effB >= 0 && !oppMaskW[effB]) {
            let bestAlt = -1;
            let bestP = -1;
            for (let k = 0; k < oppMaskW.length; k++) {
              if (oppMaskW[k] && (rootOppProbs[k] ?? 0) > bestP) {
                bestP = rootOppProbs[k] ?? 0;
                bestAlt = k;
              }
            }
            effB = bestAlt;
          }
          const stepSeed = (baseSeed + w * 10007 + a * 131 + (effB + 2) * 17) >>> 0;
          try {
            stats.sim_steps++;
            const {sim: nextSim, mem: nextMem} = stepWorld(
              wd.sim, wd.mem, sideIdx, a, effB, ctx.data, ctx.moveById, stepSeed, meanRoll, depth >= 2,
            );
            const termWp = terminalWinProb(nextSim.result, sideIdx);
            const nodeIdx = ply1Nodes.length;
            const node = {
              w, ai, bi, a, b: effB,
              sim: nextSim,
              mem: nextMem,
              terminal: termWp != null,
              v1: termWp,
              p1Self: null,
              p1Opp: null,
              vFinal: termWp,
              bestReplyStr: termWp != null ? (termWp > 0.5 ? '斩杀胜' : (termWp < 0.5 ? '落败' : '平局')) : '',
            };
            ply1Nodes.push(node);
            stats.ply1_nodes++;
            if (termWp == null) {
              const lvSelf = obsMode === 'live' ? nextMem?.[sideIdx] : null;
              enqueueObs(nextSim, sideIdx, lvSelf);
              ply1EvalMap.push({nodeIdx, isFoe: false});
              if (depth >= 2) {
                const lvFoe = obsMode === 'live' ? nextMem?.[foeIdx] : null;
                enqueueObs(nextSim, foeIdx, lvFoe);
                ply1EvalMap.push({nodeIdx, isFoe: true});
              }
            }
          } catch {
            // Skip invalid transition cleanly
          }
        }
      }
    }

    const waveOut = flushWaveObs('eval_ply1');
    stats.sim_ms += performance.now() - tSim0;
    if (!waveOut) {
      return {done: true, result: finalize()};
    }
    stage = 'eval_ply1';
    return waveOut;
  }

  function buildPly2Batch() {
    const tSim0 = performance.now();
    const nA = candA.length;
    const nB = candB.length;
    const baseWp = clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1);

    // Compute preliminary Ply-1 payoff matrix to prioritize critical pairs for Ply-2 refinement
    const worldWeights = normalizeWorldWeights(worlds || []);
    const q1Sum = Array.from({length: nA}, () => new Array(nB).fill(0));
    const q1Weight = Array.from({length: nA}, () => new Array(nB).fill(0));
    for (const nd of ply1Nodes) {
      if (nd.v1 == null) continue;
      const wg = worldWeights[nd.w] ?? 0;
      q1Sum[nd.ai][nd.bi] += nd.v1 * wg;
      q1Weight[nd.ai][nd.bi] += wg;
    }
    const q1Mat = Array.from({length: nA}, (_, ai) =>
      Array.from({length: nB}, (__, bi) => (q1Weight[ai][bi] > 0 ? q1Sum[ai][bi] / q1Weight[ai][bi] : baseWp)),
    );

    const selectedPairKeys = new Set();
    if (singleSideSwitch || nA * nB <= ply2Pairs) {
      for (let ai = 0; ai < nA; ai++) {
        for (let bi = 0; bi < nB; bi++) selectedPairKeys.add(`${ai}:${bi}`);
      }
    } else {
      const sol1 = solveMatrix(q1Mat, 300);
      const pOppSub = candB.map(b => Math.max(1e-4, rootOppProbs[b] ?? 0));
      const pOppSum = pOppSub.reduce((x, y) => x + y, 0) || 1;
      const oppW = candB.map((_, bi) => 0.5 * sol1.b[bi] + 0.5 * (pOppSub[bi] / pOppSum));
      const scored = [];
      for (let ai = 0; ai < nA; ai++) {
        const aWeight = 0.55 * sol1.a[ai] + 0.45 * (rootProbsSelf[candA[ai]] ?? 0);
        for (let bi = 0; bi < nB; bi++) {
          const score = (aWeight + 0.05) * (oppW[bi] + 0.05);
          scored.push({ai, bi, score});
        }
      }
      scored.sort((x, y) => y.score - x.score);
      // Guarantee top-2 self moves each get at least their top-2 opponent replies
      const selfOrder = Array.from({length: nA}, (_, i) => i)
        .sort((x, y) => (0.5 * sol1.a[y] + 0.5 * (rootProbsSelf[candA[y]] ?? 0)) - (0.5 * sol1.a[x] + 0.5 * (rootProbsSelf[candA[x]] ?? 0)));
      const oppOrder = Array.from({length: nB}, (_, j) => j).sort((x, y) => oppW[y] - oppW[x]);
      for (const ai of selfOrder.slice(0, Math.min(3, nA))) {
        for (const bi of oppOrder.slice(0, Math.min(2, nB))) {
          if (selectedPairKeys.size < ply2Pairs) selectedPairKeys.add(`${ai}:${bi}`);
        }
      }
      for (const item of scored) {
        if (selectedPairKeys.size >= ply2Pairs) break;
        selectedPairKeys.add(`${item.ai}:${item.bi}`);
      }
    }

    ply2Records = [];
    ply2EvalMap = [];
    ply2Plans = new Map();
    waveSims.length = 0;
    waveSides.length = 0;
    waveLvs.length = 0;

    for (let nodeIdx = 0; nodeIdx < ply1Nodes.length; nodeIdx++) {
      const nd = ply1Nodes[nodeIdx];
      if (nd.terminal || !selectedPairKeys.has(`${nd.ai}:${nd.bi}`)) continue;
      if (!nd.p1Self || !nd.p1Opp) continue;

      const s1 = nd.sim;
      fillLegalActionMask(s1, sideIdx, K, scratchMaskA, 0);
      fillLegalActionMask(s1, foeIdx, K, scratchMaskB, 0);
      const maskA2 = scratchMaskA;
      const maskB2 = scratchMaskB;

      let candA2;
      let candB2;
      let singleSwitchSide = -1; // 0 = self only, 1 = foe only, -1 = simultaneous
      if (s1.phase === 'switch') {
        const sSw = Boolean(s1.pendingSwitch?.[sideIdx]);
        const fSw = Boolean(s1.pendingSwitch?.[foeIdx]);
        if (sSw && !fSw) {
          singleSwitchSide = 0;
          candA2 = selectTopActions(nd.p1Self, maskA2, ply2TopA);
          candB2 = [-1];
        } else if (!sSw && fSw) {
          singleSwitchSide = 1;
          candA2 = [-1];
          candB2 = selectTopActions(nd.p1Opp, maskB2, ply2TopB);
        } else {
          candA2 = selectTopActions(nd.p1Self, maskA2, Math.min(2, ply2TopA));
          candB2 = selectTopActions(nd.p1Opp, maskB2, Math.min(2, ply2TopB));
        }
      } else {
        candA2 = selectTopActions(nd.p1Self, maskA2, ply2TopA, {
          ensureDiversity: false,
          sim: s1,
          sideIdx,
          moveById: ctx.moveById,
        });
        candB2 = selectTopActions(nd.p1Opp, maskB2, ply2TopB, {
          ensureDiversity: false,
          sim: s1,
          sideIdx: foeIdx,
          moveById: ctx.moveById,
        });
      }
      if (!candA2.length || !candB2.length) continue;

      ply2Plans.set(nodeIdx, {candA2, candB2, singleSwitchSide});
      stats.ply2_nodes++;

      for (let i2 = 0; i2 < candA2.length; i2++) {
        const a2 = candA2[i2];
        for (let j2 = 0; j2 < candB2.length; j2++) {
          const b2 = candB2[j2];
          const stepSeed = (baseSeed + 500009 + nodeIdx * 997 + i2 * 37 + j2 * 13) >>> 0;
          try {
            stats.sim_steps++;
            stats.ply2_leaves++;
            const {sim: sim2, mem: mem2} = stepWorld(
              s1, nd.mem, sideIdx, a2, b2, ctx.data, ctx.moveById, stepSeed, meanRoll, false,
            );
            const termWp = terminalWinProb(sim2.result, sideIdx);
            const recIdx = ply2Records.length;
            ply2Records.push({nodeIdx, i2, j2, a2, b2, terminal: termWp != null, v2: termWp});
            if (termWp == null) {
              const lvSelf2 = obsMode === 'live' ? mem2?.[sideIdx] : null;
              enqueueObs(sim2, sideIdx, lvSelf2);
              ply2EvalMap.push({recIdx});
            }
          } catch {
            // Skip invalid sub-branch
          }
        }
      }
    }

    const waveOut = flushWaveObs('eval_ply2');
    stats.sim_ms += performance.now() - tSim0;
    if (!waveOut) {
      backupPly2();
      return {done: true, result: finalize()};
    }
    stage = 'eval_ply2';
    return waveOut;
  }

  function backupPly2() {
    const byNode = new Map();
    for (const rec of ply2Records) {
      let arr = byNode.get(rec.nodeIdx);
      if (!arr) {
        arr = [];
        byNode.set(rec.nodeIdx, arr);
      }
      arr.push(rec);
    }

    for (const [nodeIdx, plan] of ply2Plans.entries()) {
      const nd = ply1Nodes[nodeIdx];
      const recs = byNode.get(nodeIdx) || [];
      if (!recs.length) continue;

      const {candA2, candB2, singleSwitchSide} = plan;
      const m2 = Array.from({length: candA2.length}, () => new Array(candB2.length).fill(nd.v1 ?? 0.5));
      for (const r of recs) {
        if (r.v2 != null && Number.isFinite(r.v2)) {
          m2[r.i2][r.j2] = r.v2;
        }
      }

      let v2Val;
      let bestI = 0;
      let bestJ = 0;
      if (singleSwitchSide === 0) {
        // Self forced switch: pick max value
        v2Val = -1;
        for (let i = 0; i < candA2.length; i++) {
          if (m2[i][0] > v2Val) {
            v2Val = m2[i][0];
            bestI = i;
          }
        }
      } else if (singleSwitchSide === 1) {
        // Foe forced switch: blend opponent neural prior with worst-case switch-in
        const pB = candB2.map(b => Math.max(1e-4, nd.p1Opp?.[b] ?? 0));
        const sumB = pB.reduce((x, y) => x + y, 0) || 1;
        let ev = 0;
        let minV = 2;
        for (let j = 0; j < candB2.length; j++) {
          const v = m2[0][j];
          ev += v * (pB[j] / sumB);
          if (v < minV) {
            minV = v;
            bestJ = j;
          }
        }
        v2Val = 0.65 * minV + 0.35 * ev;
      } else {
        const sol2 = solveMatrix(m2, 300);
        v2Val = sol2.value;
        for (let i = 1; i < sol2.a.length; i++) if (sol2.a[i] > sol2.a[bestI]) bestI = i;
        for (let j = 1; j < sol2.b.length; j++) if (sol2.b[j] > sol2.b[bestJ]) bestJ = j;
      }

      nd.vFinal = ply2Blend * v2Val + (1 - ply2Blend) * (nd.v1 ?? v2Val);
      if (nd.w === 0) {
        const aStr = describeActionBrief(nd.sim, sideIdx, candA2[bestI], ctx.moveById);
        const bStr = describeActionBrief(nd.sim, foeIdx, candB2[bestJ], ctx.moveById);
        nd.bestReplyStr = singleSwitchSide === 0
          ? `次:${aStr}`
          : (singleSwitchSide === 1 ? `次:敌${bStr}` : `次:${aStr}/${bStr}`);
      }
    }
  }

  return {
    cancel() {
      releaseWave();
    },

    start() {
      if (state.result || legalSelf.length <= 1) {
        const fallback = rootProbsSelf || new Array(numActions).fill(0);
        if (!rootProbsSelf && legalSelf.length === 1) fallback[legalSelf[0]] = 1.0;
        return {
          done: true,
          result: makeFallbackResult(
            fallback,
            clamp(((rootVal ?? 0) + 1) * 0.5, 0, 1),
            legalSelf.length <= 1 ? 'single_legal' : 'terminal',
          ),
        };
      }

      const tSim0 = performance.now();
      worlds = sampleDeterminizedWorlds(state, liveView, sideIdx, ctx, {
        numWorlds,
        strictLiveFow,
        keepFoeAuras: Boolean(options.keepFoeAuras),
        stateIsHydrated: Boolean(options.stateIsHydrated),
        challengerKnown: options.challengerKnown,
        bpOppPool: options.bpOppPool || null,
        uncertainties: options.uncertainties,
        seed: baseSeed,
      });
      rootFoeForcedSwitch = hasPendingRootFoeForcedSwitch(state, sideIdx);
      if (rootFoeForcedSwitch) {
        prepareWorldsForRootFoeSwitch(worlds, foeIdx);
      }

      waveSims.length = 0;
      waveSides.length = 0;
      waveLvs.length = 0;
      const needSelf = rootProbsSelf == null || rootVal == null;
      if (needSelf) {
        const lvSelf = obsMode === 'live' ? liveView : null;
        enqueueObs(state, sideIdx, lvSelf);
      }
      // Evaluate opponent root perspective across sampled worlds
      const needFoeEval = rootFoeForcedSwitch
        || !(state.phase === 'switch' && state.pendingSwitch?.[sideIdx] && !state.pendingSwitch?.[foeIdx]);
      if (needFoeEval) {
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          enqueueObs(worlds[w].sim, foeIdx, lvFoe);
        }
      }
      const nextStage = rootFoeForcedSwitch
        ? (needSelf ? 'eval_root_foe_switch_both' : 'eval_root_foe_switch')
        : (needSelf ? 'eval_root_both' : 'eval_root_foe');
      const waveOut = flushWaveObs(nextStage);
      stats.sim_ms += performance.now() - tSim0;

      if (!waveOut) {
        return buildPly1Batch();
      }
      stage = nextStage;
      return waveOut;
    },

    advance(evalBatch) {
      const probsList = evalBatch?.probs || [];
      const valuesList = evalBatch?.values || [];

      if (stage === 'eval_root_foe_switch_both' || stage === 'eval_root_foe_switch') {
        const tSim0 = performance.now();
        let off = 0;
        if (stage === 'eval_root_foe_switch_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        const foeSwitchProbs = [];
        for (let w = 0; w < worlds.length; w++) {
          foeSwitchProbs.push(probsList[off + w] ? Array.from(probsList[off + w]) : []);
        }
        applyRootFoeForcedSwitches(worlds, foeSwitchProbs, sideIdx, ctx, baseSeed, meanRoll);
        stats.sim_steps += worlds.length;
        waveSims.length = 0;
        waveSides.length = 0;
        waveLvs.length = 0;
        for (let w = 0; w < worlds.length; w++) {
          const lvFoe = obsMode === 'live' ? worlds[w].mem?.[foeIdx] : null;
          enqueueObs(worlds[w].sim, foeIdx, lvFoe);
        }
        const waveOut = flushWaveObs('eval_root_foe');
        stats.sim_ms += performance.now() - tSim0;
        stage = 'eval_root_foe';
        return waveOut;
      }

      if (stage === 'eval_root_both' || stage === 'eval_root_foe') {
        let off = 0;
        if (stage === 'eval_root_both') {
          rootProbsSelf = Array.from(probsList[0] || []);
          rootVal = Number(valuesList[0] ?? 0);
          off = 1;
        }
        rootOppProbs = new Array(numActions).fill(0);
        if (probsList.length > off) {
          const worldWeights = normalizeWorldWeights(worlds || []);
          for (let w = 0; w < worlds.length; w++) {
            const pr = probsList[off + w];
            if (!pr) continue;
            const wg = worldWeights[w] ?? 0;
            for (let a = 0; a < Math.min(numActions, pr.length); a++) {
              rootOppProbs[a] += Number(pr[a] ?? 0) * wg;
            }
          }
        }
        return buildPly1Batch();
      }

      if (stage === 'eval_ply1') {
        for (let i = 0; i < ply1EvalMap.length; i++) {
          const {nodeIdx, isFoe} = ply1EvalMap[i];
          const nd = ply1Nodes[nodeIdx];
          if (!nd) continue;
          if (!isFoe) {
            nd.v1 = clamp((Number(valuesList[i] ?? 0) + 1) * 0.5, 0, 1);
            nd.vFinal = nd.v1;
            nd.p1Self = Array.from(probsList[i] || []);
          } else {
            nd.p1Opp = Array.from(probsList[i] || []);
          }
        }
        if (depth >= 2) {
          return buildPly2Batch();
        }
        return {done: true, result: finalize()};
      }

      if (stage === 'eval_ply2') {
        for (let i = 0; i < ply2EvalMap.length; i++) {
          const {recIdx} = ply2EvalMap[i];
          const rec = ply2Records[recIdx];
          if (rec) {
            rec.v2 = clamp((Number(valuesList[i] ?? 0) + 1) * 0.5, 0, 1);
          }
        }
        backupPly2();
        return {done: true, result: finalize()};
      }

      return {done: true, result: finalize()};
    },
  };
}
