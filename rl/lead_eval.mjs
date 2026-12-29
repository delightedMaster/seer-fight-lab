/**
 * Battle-Model 6x6 Lead Payoff Matrix Evaluator (`rl/lead_eval.mjs`).
 *
 * Evaluates all `Ka x Kb` opening Lead matchups `(LeadA_i vs LeadB_j)` directly
 * through the exact Peak 6v6 simulator (`simulator/engine.mjs`) and RL observation
 * encoder (`rl/encoder.mjs`), supporting:
 *   1. Turn-0 Batched Symmetric Evaluation (`lead_eval_turn0`):
 *      Packs `W x Ka x Kb x 2` (side 0 + side 1) Turn-0 observations into ONE
 *      zero-copy binary `ObsWaveBuffer` (~15ms total).
 *   2. 1-Ply Turn-1 Lookahead (`lead_1ply_start` + `lead_1ply_step`):
 *      - Wave 1: returns Turn-0 `W x Ka x Kb x 2` obs for policy priors & Turn-0 values.
 *      - Wave 2: steps top-K legal actions for both sides at every `(w, i, j)`,
 *        commits Fog-of-War `liveMemory`, and packs all non-terminal Turn-1 leaf
 *        `(side=0, side=1)` observations into ONE binary `ObsWaveBuffer` so Python
 *        solves the exact Turn-1 simultaneous Nash value for each `(i, j)` pair.
 *
 * Uses Common Random Numbers (CRN) per world `w` and team-order-independent build
 * hashing so `(TeamA, TeamB)` and `(TeamB, TeamA)` produce identically distributed
 * worlds with zero side-0 bias.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  createBattle,
  stepBattle,
  isPlayableMonsterId,
  skillPools,
} from '../simulator/engine.mjs';
import {
  GLOBAL_DIM,
  FIGHTER_DIM,
  ACTION_DIM,
  HISTORY_LEN,
  HISTORY_DIM,
  HISTORY_ID_DIM,
  numFightersForTeamSize,
  numActionsForTeamSize,
  encodeObservationInto,
  fillLegalActionMask,
  actionIndexToEngine,
} from './encoder.mjs';
import {
  createLiveMemory,
  cloneLiveView,
  capturePreStepSnapshot,
  commitPostStepMemory,
} from './live-memory.mjs';
import {
  buildPeakFighterConfig,
  sampleTeamBuildConfigs,
} from './builds.mjs';
import {
  acquireObsWaveBuffer,
  releaseObsWaveBuffer,
  createSearchSession,
} from './online_search.mjs';

const RL_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROFILES = {
  sports: path.join(RL_DIR, 'checkpoints_v6_67p', 'sports', 'build_profile_sports.json'),
  wild: path.join(RL_DIR, 'checkpoints_v6_67p', 'wild', 'build_profile_wild.json'),
};
const _profileCache = new Map();
const MIDDLE_SLOT_IDS = new Set([4000]); // 薇尔诗: center slot preference

function loadBuildProfile(ruleMode, customPath = '') {
  const target = customPath || DEFAULT_PROFILES[ruleMode === 'wild' ? 'wild' : 'sports'] || '';
  if (!target) return null;
  if (_profileCache.has(target)) return _profileCache.get(target);
  let parsed = null;
  try {
    if (fs.existsSync(target)) {
      parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    }
  } catch {
    parsed = null;
  }
  _profileCache.set(target, parsed);
  return parsed;
}

function makeSeededRand(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return function seededRand() {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeedAndSortedIds(seed, ids) {
  const sorted = ids.map(Number).sort((a, b) => a - b);
  let h = ((Number(seed) >>> 0) ^ 0x9E3779B9) >>> 0;
  for (let i = 0; i < sorted.length; i++) {
    h = Math.imul(h ^ (((sorted[i] | 0) + 1) >>> 0), 0x85EBCA6B) >>> 0;
    h = ((h << 13) | (h >>> 19)) >>> 0;
    h = (Math.imul(h, 5) + 0xE6546B64) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7FEB352D) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846CA68B) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function hashPairSeed(baseSeed, worldIdx, idsA, leadA, idsB, leadB) {
  // Symmetric hash across `(idsA, leadA)` and `(idsB, leadB)` so swapping sides yields the same battle RNG
  const hA = hashSeedAndSortedIds((baseSeed + worldIdx * 7919) ^ ((leadA * 2654435761) >>> 0), idsA);
  const hB = hashSeedAndSortedIds((baseSeed + worldIdx * 7919) ^ ((leadB * 2654435761) >>> 0), idsB);
  const lo = Math.min(hA, hB);
  const hi = Math.max(hA, hB);
  let h = (lo ^ Math.imul(hi, 0x9E3779B9)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7FEB352D) >>> 0;
  return (h >>> 0) || 1;
}

export function dimsForTeamSize(teamSize) {
  const k = Math.max(1, Math.min(6, Number(teamSize) || 1));
  return {
    global: GLOBAL_DIM,
    fighter: FIGHTER_DIM,
    num_fighters: numFightersForTeamSize(k),
    action: ACTION_DIM,
    num_actions: numActionsForTeamSize(k),
    history_len: HISTORY_LEN,
    history: HISTORY_DIM,
    history_ids: HISTORY_ID_DIM,
  };
}

function orderIndicesWithLead(teamIds, leadPos) {
  const k = teamIds.length;
  const rest = [];
  for (let i = 0; i < k; i++) {
    if (i !== leadPos) rest.push(i);
  }
  if (k <= 2) return [leadPos, ...rest];
  const midSpecial = rest.filter(pos => MIDDLE_SLOT_IDS.has(Number(teamIds[pos])));
  if (!midSpecial.length) return [leadPos, ...rest];
  const midNormal = rest.filter(pos => !MIDDLE_SLOT_IDS.has(Number(teamIds[pos])));
  const nRest = rest.length;
  const slots = new Array(nRest).fill(-1);
  const centerFull = (k - 1) / 2;
  const centerOrder = Array.from({length: nRest}, (_, p) => p)
    .sort((a, b) => Math.abs((a + 1) - centerFull) - Math.abs((b + 1) - centerFull) || a - b);
  for (let m = 0; m < midSpecial.length && m < centerOrder.length; m++) {
    slots[centerOrder[m]] = midSpecial[m];
  }
  let ni = 0;
  for (let p = 0; p < nRest; p++) {
    if (slots[p] < 0) slots[p] = midNormal[ni++];
  }
  return [leadPos, ...slots];
}

function resolveTeamCoverage(teamIds, ctx) {
  const rosterIndexById = ctx._rosterIndexById ??= new Map(ctx.roster.map((r, i) => [Number(r.id), i]));
  const inVocab = [];
  const simReady = [];
  const rosterIndices = [];
  for (const rawId of teamIds) {
    const pid = Number(rawId) || 0;
    const vocabIdx = ctx.monsterVocab?.get?.(pid) ?? ctx.monsterVocab?.get?.(String(pid)) ?? 0;
    inVocab.push(Number(vocabIdx) > 0);
    const rIdx = rosterIndexById.get(pid);
    if (rIdx != null) {
      simReady.push(true);
      rosterIndices.push(rIdx);
    } else {
      const mon = ctx.monsterById.get(pid);
      const pools = mon ? skillPools(mon) : null;
      const uniqReg = pools?.regular ? [...new Set(pools.regular.map(m => Number(m.ID)).filter(Boolean))] : [];
      const playable = isPlayableMonsterId(pid) && Boolean(mon) && uniqReg.length >= 4;
      simReady.push(playable);
      rosterIndices.push(-1);
    }
  }
  return {inVocab, simReady, rosterIndices};
}

/**
 * Sample deterministic Common-Random-Number fighter configs for a team in world `w`.
 * All roster monsters share `sampleTeamBuildConfigs(..., {lockArchetypes: true})`;
 * any playable non-roster monster gets a clean `buildPeakFighterConfig` fallback,
 * and unplayable IDs fall back to `roster[0]` (flagged `simReady=false` for Python OOV blend).
 */
function sampleWorldConfigsForTeam(teamIds, coverage, ctx, buildProfile, worldSeed) {
  const rand = makeSeededRand(hashSeedAndSortedIds(worldSeed, teamIds));
  // Sort present slots canonically by petId so build RNG is 100% invariant to input list ordering
  const presentSlots = [];
  for (let i = 0; i < teamIds.length; i++) {
    if (coverage.rosterIndices[i] >= 0) {
      presentSlots.push({slot: i, pid: Number(teamIds[i]), rIdx: coverage.rosterIndices[i]});
    }
  }
  presentSlots.sort((a, b) => a.pid - b.pid || a.slot - b.slot);
  const presentRosterIndices = presentSlots.map(x => x.rIdx);
  const slotToPresentPos = new Array(teamIds.length).fill(-1);
  for (let p = 0; p < presentSlots.length; p++) {
    slotToPresentPos[presentSlots[p].slot] = p;
  }
  const rosterCfgs = presentRosterIndices.length > 0
    ? sampleTeamBuildConfigs(ctx.roster, presentRosterIndices, rand, buildProfile, {lockArchetypes: true})
    : [];

  const out = new Array(teamIds.length);
  for (let i = 0; i < teamIds.length; i++) {
    const pPos = slotToPresentPos[i];
    if (pPos >= 0) {
      out[i] = rosterCfgs[pPos];
      continue;
    }
    const pid = Number(teamIds[i]) || 0;
    if (coverage.simReady[i]) {
      const mon = ctx.monsterById.get(pid);
      const pools = skillPools(mon);
      const regIds = [...new Set((pools?.regular || []).map(m => Number(m.ID)).filter(Boolean))].slice(0, 4);
      const fifthObj = Array.isArray(pools?.fifth) ? pools.fifth[0] : pools?.fifth;
      const fifthId = Number(fifthObj?.ID || 0);
      const moveIds = fifthId && !regIds.includes(fifthId) ? [...regIds, fifthId] : [...regIds];
      if (regIds.length >= 4) {
        const syntheticEntry = {id: pid, name: mon.DefName || String(pid), moveIds, monster: mon};
        out[i] = buildPeakFighterConfig(syntheticEntry, mon, {});
      } else {
        coverage.simReady[i] = false;
        out[i] = ctx.roster[0].config;
      }
    } else {
      out[i] = ctx.roster[0].config;
    }
  }
  return out;
}

function buildEncCtx(ctx, teamSize, obsMode, obsStyle = 'legacy') {
  return {
    data: ctx.data,
    monsterVocab: ctx.monsterVocab,
    moveVocab: ctx.moveVocab,
    moveById: ctx.moveById,
    monsterById: ctx.monsterById,
    publicMoveIdsByMonster: ctx.publicMoveIdsByMonster,
    teamSize,
    obsMode: obsMode === 'full' ? 'full' : 'live',
    obsStyle: String(obsStyle || 'legacy').toLowerCase() === 'pure' ? 'pure' : 'legacy',
  };
}

function createTurn0States(ctx, req) {
  const teamAIds = (req.team_a_ids || []).map(Number);
  const teamBIds = (req.team_b_ids || []).map(Number);
  const ka = teamAIds.length;
  const kb = teamBIds.length;
  if (ka < 1 || kb < 1 || ka > 6 || kb > 6) {
    throw new Error(`Invalid team sizes for lead_eval: ka=${ka}, kb=${kb}`);
  }
  const teamSize = Math.max(ka, kb);
  const ruleMode = String(req.rule_mode || 'sports').toLowerCase() === 'wild' ? 'wild' : 'sports';
  const obsMode = String(req.obs_mode || 'live').toLowerCase() === 'full' ? 'full' : 'live';
  const obsStyle = String(req.obs_style || 'legacy').toLowerCase() === 'pure' ? 'pure' : 'legacy';
  const numWorlds = Math.max(1, Math.min(8, Number(req.num_worlds) || 2));
  const baseSeed = ((Number(req.seed) || 20261226) >>> 0) || 1;
  const buildProfile = loadBuildProfile(ruleMode, req.build_profile_path || '');

  const covA = resolveTeamCoverage(teamAIds, ctx);
  const covB = resolveTeamCoverage(teamBIds, ctx);
  const orderA = Array.from({length: ka}, (_, i) => orderIndicesWithLead(teamAIds, i));
  const orderB = Array.from({length: kb}, (_, j) => orderIndicesWithLead(teamBIds, j));

  const encCtx = buildEncCtx(ctx, teamSize, obsMode, obsStyle);
  const totalPairs = numWorlds * ka * kb;
  const states = new Array(totalPairs);
  const liveMems = new Array(totalPairs);
  const swappedFlags = new Uint8Array(totalPairs);

  const wb = acquireObsWaveBuffer(teamSize);
  const {views, buf} = wb.prepare(totalPairs * 2);

  let pIdx = 0;
  for (let w = 0; w < numWorlds; w++) {
    // Pair mirrored worlds (w=2k: A=side0, w=2k+1: A=side1) with identical builds to cancel Side-0 entry tiebreak bias
    const pairWorldIdx = numWorlds >= 2 ? (w >> 1) : w;
    const swapped = numWorlds >= 2 && (w & 1) === 1;
    const sideA = swapped ? 1 : 0;
    const sideB = swapped ? 0 : 1;
    const worldSeed = ((baseSeed + pairWorldIdx * 1000003) >>> 0) || 1;
    const cfgsA = sampleWorldConfigsForTeam(teamAIds, covA, ctx, buildProfile, worldSeed);
    const cfgsB = sampleWorldConfigsForTeam(teamBIds, covB, ctx, buildProfile, worldSeed);

    for (let i = 0; i < ka; i++) {
      const ordA = orderA[i];
      const teamACfgs = ordA.map(pos => cfgsA[pos]);
      for (let j = 0; j < kb; j++) {
        const ordB = orderB[j];
        const teamBCfgs = ordB.map(pos => cfgsB[pos]);
        const pairSeed = hashPairSeed(baseSeed, pairWorldIdx, teamAIds, teamAIds[i], teamBIds, teamBIds[j]);
        const st = createBattle({
          seed: pairSeed,
          mode: 'experimental',
          skipLimitations: true,
          teams: swapped ? [teamBCfgs, teamACfgs] : [teamACfgs, teamBCfgs],
        }, ctx.data);
        const mem = obsMode === 'live' ? createLiveMemory(st) : [null, null];
        states[pIdx] = st;
        liveMems[pIdx] = mem;
        swappedFlags[pIdx] = swapped ? 1 : 0;

        encodeObservationInto(st, sideA, encCtx, views, pIdx * 2, mem[sideA]);
        encodeObservationInto(st, sideB, encCtx, views, pIdx * 2 + 1, mem[sideB]);
        pIdx++;
      }
    }
  }

  // Copy packed obs bytes out before releasing wave buffer back to pool
  const outBuf = Buffer.from(buf);
  releaseObsWaveBuffer(teamSize, wb);

  return {
    ka,
    kb,
    teamSize,
    numWorlds,
    obsMode,
    ruleMode,
    covA,
    covB,
    encCtx,
    states,
    liveMems,
    swappedFlags,
    obsBuf: outBuf,
    obsCount: totalPairs * 2,
    dims: dimsForTeamSize(teamSize),
  };
}

function selectTopLegalActions(probs, mask, topK) {
  const cands = [];
  for (let a = 0; a < mask.length; a++) {
    if (!mask[a]) continue;
    const p = Number(probs?.[a] ?? 0);
    cands.push({a, p: Number.isFinite(p) ? p : 0});
  }
  cands.sort((x, y) => y.p - x.p || x.a - y.a);
  if (cands.length === 0) return [0];
  return cands.slice(0, Math.max(1, topK)).map(c => c.a);
}

/**
 * Single-wave Turn-0 symmetric evaluation for all `W x Ka x Kb` lead pairs.
 */
export function evalLeadTurn0(ctx, req) {
  const built = createTurn0States(ctx, req);
  return {
    resp: {
      ok: true,
      ka: built.ka,
      kb: built.kb,
      num_worlds: built.numWorlds,
      obs_mode: built.obsMode,
      in_vocab_a: built.covA.inVocab,
      in_vocab_b: built.covB.inVocab,
      sim_ready_a: built.covA.simReady,
      sim_ready_b: built.covB.simReady,
      obs_bin: true,
      obs_n: built.obsCount,
      obs_dims: built.dims,
    },
    binBuf: built.obsBuf,
  };
}

/**
 * Wave 1 of 1-Ply Turn-1 Lead Matrix evaluation:
 * creates & caches `W x Ka x Kb` Turn-0 battle states and returns their Turn-0 observations.
 */
export function startLead1PlySession(ctx, req) {
  const built = createTurn0States(ctx, req);
  ctx._leadSessions ??= new Map();
  const sid = (ctx._nextLeadSessionId = (ctx._nextLeadSessionId || 0) + 1);
  // Keep at most 4 active sessions to prevent leaks on client abort
  if (ctx._leadSessions.size >= 4) {
    const oldest = ctx._leadSessions.keys().next().value;
    ctx._leadSessions.delete(oldest);
  }
  ctx._leadSessions.set(sid, built);
  return {
    resp: {
      ok: true,
      session_id: sid,
      ka: built.ka,
      kb: built.kb,
      num_worlds: built.numWorlds,
      obs_mode: built.obsMode,
      in_vocab_a: built.covA.inVocab,
      in_vocab_b: built.covB.inVocab,
      sim_ready_a: built.covA.simReady,
      sim_ready_b: built.covB.simReady,
      obs_bin: true,
      obs_n: built.obsCount,
      obs_dims: built.dims,
    },
    binBuf: built.obsBuf,
  };
}

/**
 * Wave 2 of 1-Ply Turn-1 Lead Matrix evaluation:
 * given Turn-0 policy probabilities for all `W x Ka x Kb x 2` states, expands top-K x top-K
 * Turn-1 action pairs, steps each battle 1 turn, and packs all non-terminal leaf states
 * `(side=0, side=1)` into a single binary `ObsWaveBuffer`.
 */
export function stepLead1PlySession(ctx, req) {
  const sid = Number(req.session_id);
  const sess = ctx._leadSessions?.get(sid);
  if (!sess) {
    return {resp: {ok: false, error: `unknown lead session_id: ${sid}`}, binBuf: null};
  }
  ctx._leadSessions.delete(sid);

  const probsAll = req.probs || [];
  const topK = Math.max(1, Math.min(6, Number(req.top_k) || 3));
  const meanRoll = req.mean_roll !== false;
  const totalPairs = sess.states.length;
  const numActions = numActionsForTeamSize(sess.teamSize);
  const mask0 = new Uint8Array(numActions);
  const mask1 = new Uint8Array(numActions);

  const grids = new Array(totalPairs);
  const leafStates = [];
  const leafMems = [];
  const leafSwapped = [];

  for (let p = 0; p < totalPairs; p++) {
    const st = sess.states[p];
    const mem = sess.liveMems[p];
    const swapped = sess.swappedFlags[p] === 1;
    const sideA = swapped ? 1 : 0;
    const sideB = swapped ? 0 : 1;
    fillLegalActionMask(st, sideA, sess.teamSize, mask0, 0);
    fillLegalActionMask(st, sideB, sess.teamSize, mask1, 0);

    const actsA = selectTopLegalActions(probsAll[p * 2], mask0, topK);
    const actsB = selectTopLegalActions(probsAll[p * 2 + 1], mask1, topK);
    const engAList = actsA.map(a => actionIndexToEngine(st, sideA, a));
    const engBList = actsB.map(a => actionIndexToEngine(st, sideB, a));

    const cells = new Array(actsA.length * actsB.length);
    let cIdx = 0;
    for (let ia = 0; ia < actsA.length; ia++) {
      for (let ib = 0; ib < actsB.length; ib++) {
        const pairEng = swapped ? [engBList[ib], engAList[ia]] : [engAList[ia], engBList[ib]];
        const snap = mem[0] ? capturePreStepSnapshot(st, pairEng, ctx.data, ctx.moveById) : null;
        let nextSt;
        try {
          nextSt = stepBattle(st, pairEng, ctx.data, undefined, {silent: true, meanRoll});
        } catch {
          cells[cIdx++] = ['err', 0.0];
          continue;
        }
        if (nextSt.phase === 'over' || nextSt.winner != null) {
          const tv = nextSt.winner === sideA ? 1.0 : nextSt.winner === sideB ? -1.0 : 0.0;
          cells[cIdx++] = ['t', tv];
        } else {
          let nextMem = [null, null];
          if (mem[0] && snap) {
            nextMem = [cloneLiveView(mem[0]), cloneLiveView(mem[1])];
            commitPostStepMemory(nextMem, snap, nextSt);
          }
          const obsPairIdx = leafStates.length;
          leafStates.push(nextSt);
          leafMems.push(nextMem);
          leafSwapped.push(swapped ? 1 : 0);
          cells[cIdx++] = ['o', obsPairIdx];
        }
      }
    }
    grids[p] = {na: actsA.length, nb: actsB.length, cells};
  }

  let outBuf = null;
  const obsCount = leafStates.length * 2;
  if (obsCount > 0) {
    const wb = acquireObsWaveBuffer(sess.teamSize);
    const {views, buf} = wb.prepare(obsCount);
    for (let k = 0; k < leafStates.length; k++) {
      const sw = leafSwapped[k] === 1;
      const sideA = sw ? 1 : 0;
      const sideB = sw ? 0 : 1;
      encodeObservationInto(leafStates[k], sideA, sess.encCtx, views, k * 2, leafMems[k][sideA]);
      encodeObservationInto(leafStates[k], sideB, sess.encCtx, views, k * 2 + 1, leafMems[k][sideB]);
    }
    outBuf = Buffer.from(buf);
    releaseObsWaveBuffer(sess.teamSize, wb);
  }

  return {
    resp: {
      ok: true,
      ka: sess.ka,
      kb: sess.kb,
      num_worlds: sess.numWorlds,
      grids,
      obs_bin: obsCount > 0,
      obs_n: obsCount,
      obs_dims: sess.dims,
    },
    binBuf: outBuf,
  };
}

export function cancelLead1PlySession(ctx, req) {
  if (req.session_id != null) {
    ctx._leadSessions?.delete(Number(req.session_id));
  } else {
    ctx._leadSessions?.clear();
  }
  return {resp: {ok: true}, binBuf: null};
}

/**
 * Single-wave Turn-0 symmetric evaluation across `Na x Nb` candidate 6v6 team pairs
 * (for Battle-Model Pick-6 online verification).
 * Packs all `(ta, tb, w, lead_a, lead_b, side)` states into ONE binary `ObsWaveBuffer`.
 */
export function evalPickTeamsTurn0(ctx, req) {
  const teamsA = (req.teams_a || []).map(t => t.map(Number));
  const teamsB = (req.teams_b || []).map(t => t.map(Number));
  const na = teamsA.length;
  const nb = teamsB.length;
  if (na < 1 || nb < 1) {
    throw new Error(`Invalid candidate team counts for pick_eval_turn0: na=${na}, nb=${nb}`);
  }
  const ka = teamsA[0].length;
  const kb = teamsB[0].length;
  const teamSize = Math.max(ka, kb);
  const ruleMode = String(req.rule_mode || 'sports').toLowerCase() === 'wild' ? 'wild' : 'sports';
  const obsMode = String(req.obs_mode || 'live').toLowerCase() === 'full' ? 'full' : 'live';
  const obsStyle = String(req.obs_style || 'legacy').toLowerCase() === 'pure' ? 'pure' : 'legacy';
  const numWorlds = Math.max(1, Math.min(4, Number(req.num_worlds) || 2));
  const baseSeed = ((Number(req.seed) || 20261226) >>> 0) || 1;
  const buildProfile = loadBuildProfile(ruleMode, req.build_profile_path || '');
  const encCtx = buildEncCtx(ctx, teamSize, obsMode, obsStyle);

  const leadsA = Array.isArray(req.leads_a) && req.leads_a.length === na
    ? req.leads_a.map(arr => arr.map(Number))
    : teamsA.map(t => Array.from({length: t.length}, (_, i) => i));
  const leadsB = Array.isArray(req.leads_b) && req.leads_b.length === nb
    ? req.leads_b.map(arr => arr.map(Number))
    : teamsB.map(t => Array.from({length: t.length}, (_, j) => j));

  const covAList = teamsA.map(t => resolveTeamCoverage(t, ctx));
  const covBList = teamsB.map(t => resolveTeamCoverage(t, ctx));

  // Pre-sample world configs per unique team & pairWorldIdx for strict CRN
  const uniqueWorldPairs = numWorlds >= 2 ? Math.ceil(numWorlds / 2) : numWorlds;
  const cfgsAByW = Array.from({length: uniqueWorldPairs}, (_, pw) => {
    const ws = ((baseSeed + pw * 1000003) >>> 0) || 1;
    return teamsA.map((t, idx) => sampleWorldConfigsForTeam(t, covAList[idx], ctx, buildProfile, ws));
  });
  const cfgsBByW = Array.from({length: uniqueWorldPairs}, (_, pw) => {
    const ws = ((baseSeed + pw * 1000003) >>> 0) || 1;
    return teamsB.map((t, idx) => sampleWorldConfigsForTeam(t, covBList[idx], ctx, buildProfile, ws));
  });

  // Compute total state pairs
  let totalPairs = 0;
  const pairMeta = [];
  for (let ia = 0; ia < na; ia++) {
    for (let ib = 0; ib < nb; ib++) {
      const la = leadsA[ia];
      const lb = leadsB[ib];
      pairMeta.push({ia, ib, la: la.length, lb: lb.length, offset: totalPairs});
      totalPairs += numWorlds * la.length * lb.length;
    }
  }

  const wb = acquireObsWaveBuffer(teamSize);
  const {views, buf} = wb.prepare(totalPairs * 2);
  let pIdx = 0;
  for (let ia = 0; ia < na; ia++) {
    const tA = teamsA[ia];
    const la = leadsA[ia];
    const ordAList = la.map(pos => orderIndicesWithLead(tA, pos));
    for (let ib = 0; ib < nb; ib++) {
      const tB = teamsB[ib];
      const lb = leadsB[ib];
      const ordBList = lb.map(pos => orderIndicesWithLead(tB, pos));
      for (let w = 0; w < numWorlds; w++) {
        const pw = numWorlds >= 2 ? (w >> 1) : w;
        const swapped = numWorlds >= 2 && (w & 1) === 1;
        const sideA = swapped ? 1 : 0;
        const sideB = swapped ? 0 : 1;
        const cfgsA = cfgsAByW[pw][ia];
        const cfgsB = cfgsBByW[pw][ib];
        for (let li = 0; li < la.length; li++) {
          const teamACfgs = ordAList[li].map(pos => cfgsA[pos]);
          const leadAId = tA[la[li]];
          for (let lj = 0; lj < lb.length; lj++) {
            const teamBCfgs = ordBList[lj].map(pos => cfgsB[pos]);
            const leadBId = tB[lb[lj]];
            const pairSeed = hashPairSeed(baseSeed, pw, tA, leadAId, tB, leadBId);
            const st = createBattle({
              seed: pairSeed,
              mode: 'experimental',
              skipLimitations: true,
              teams: swapped ? [teamBCfgs, teamACfgs] : [teamACfgs, teamBCfgs],
            }, ctx.data);
            const mem = obsMode === 'live' ? createLiveMemory(st) : [null, null];
            encodeObservationInto(st, sideA, encCtx, views, pIdx * 2, mem[sideA]);
            encodeObservationInto(st, sideB, encCtx, views, pIdx * 2 + 1, mem[sideB]);
            pIdx++;
          }
        }
      }
    }
  }
  const outBuf = Buffer.from(buf);
  releaseObsWaveBuffer(teamSize, wb);

  return {
    resp: {
      ok: true,
      na,
      nb,
      num_worlds: numWorlds,
      pair_meta: pairMeta,
      in_vocab_a: covAList.map(c => c.inVocab.every(Boolean)),
      in_vocab_b: covBList.map(c => c.inVocab.every(Boolean)),
      obs_bin: true,
      obs_n: totalPairs * 2,
      obs_dims: dimsForTeamSize(teamSize),
    },
    binBuf: outBuf,
  };
}

function packSubSessionWaves(activeEntries, teamSize) {
  let totalObs = 0;
  for (const e of activeEntries) totalObs += e.waveObs.length;
  if (totalObs === 0) return {outBuf: null, totalObs: 0};

  const numFighters = numFightersForTeamSize(teamSize);
  const numActions = numActionsForTeamSize(teamSize);
  const fStride = numFighters * FIGHTER_DIM;
  const aStride = numActions * ACTION_DIM;
  const hStride = HISTORY_LEN * HISTORY_DIM;
  const hIdStride = HISTORY_LEN * HISTORY_ID_DIM;

  const wb = acquireObsWaveBuffer(teamSize);
  const {views, buf} = wb.prepare(totalObs);
  let cursor = 0;
  for (const e of activeEntries) {
    const arr = e.waveObs;
    for (let k = 0; k < arr.length; k++) {
      const o = arr[k];
      views.global.set(o.global, cursor * GLOBAL_DIM);
      views.fighters.set(o.fighters, cursor * fStride);
      views.fighterIds.set(o.fighterIds, cursor * numFighters);
      views.actions.set(o.actions, cursor * aStride);
      views.moveIds.set(o.moveIds, cursor * numActions);
      views.mask.set(o.mask, cursor * numActions);
      views.needAction[cursor] = o.needAction[0];
      views.history.set(o.history, cursor * hStride);
      views.historyIds.set(o.historyIds, cursor * hIdStride);
      cursor++;
    }
  }
  const outBuf = Buffer.from(buf);
  releaseObsWaveBuffer(teamSize, wb);
  return {outBuf, totalObs};
}

function finalizeLeadMctsResponse(sess) {
  const numPairs = sess.pairs.length;
  const sumWp = new Float64Array(numPairs);
  const cntWp = new Int32Array(numPairs);
  let totalSims = 0;
  for (const sub of sess.subs) {
    try { sub.session.cancel?.(); } catch {}
    if (sub.result) {
      const rawWp = Number(sub.result.nash_win_prob ?? sub.result.win_prob ?? 0.5);
      const wpForA = sub.perspective === 'B' ? (1.0 - rawWp) : rawWp;
      sumWp[sub.pairIdx] += wpForA;
      cntWp[sub.pairIdx] += 1;
      totalSims += Number(sub.result.stats?.simulations ?? 0);
    }
  }
  const pairValues = [];
  for (let p = 0; p < numPairs; p++) {
    pairValues.push(cntWp[p] > 0 ? (sumWp[p] / cntWp[p]) : 0.5);
  }
  return {
    resp: {
      ok: true,
      session_id: null,
      done: true,
      pairs: sess.pairs,
      pair_values: pairValues,
      stats: {
        total_sessions: sess.subs.length,
        total_sims: totalSims,
        waves: sess.waves,
        elapsed_ms: Number((performance.now() - sess.startedMs).toFixed(2)),
      },
    },
    binBuf: null,
  };
}

/**
 * Lockstep batched Light-MCTS refinement for selected `(leadA_i, leadB_j)` opening pairs.
 * Runs strictly mirrored CRN sessions per pair:
 *   - perspective 'A': teams=[A, B], sideIdx=0 -> wp_A
 *   - perspective 'B': teams=[B, A], sideIdx=0 -> 1 - wp_B
 * Averaging guarantees exact antisymmetry `L(A, B) + L(B, A)^T == 1.0`.
 */
export function startLeadMctsSession(ctx, req) {
  const startedMs = performance.now();
  const teamAIds = (req.team_a_ids || []).map(Number);
  const teamBIds = (req.team_b_ids || []).map(Number);
  const ka = teamAIds.length;
  const kb = teamBIds.length;
  const teamSize = Math.max(ka, kb);
  const pairs = (req.pairs || []).map(([i, j]) => [Number(i), Number(j)]);
  if (!pairs.length) {
    return {resp: {ok: true, session_id: null, done: true, pairs: [], pair_values: [], stats: {}}, binBuf: null};
  }

  const ruleMode = String(req.rule_mode || 'sports').toLowerCase() === 'wild' ? 'wild' : 'sports';
  const obsMode = String(req.obs_mode || 'live').toLowerCase() === 'full' ? 'full' : 'live';
  const obsStyle = String(req.obs_style || 'legacy').toLowerCase() === 'pure' ? 'pure' : 'legacy';
  const worldPairs = Math.max(1, Math.min(3, Number(req.world_pairs) || 1));
  const simulations = Math.max(16, Math.min(512, Number(req.simulations) || 96));
  const maxDepth = Math.max(2, Math.min(6, Number(req.max_depth) || 4));
  const waveSize = Math.max(4, Math.min(64, Number(req.wave_size) || 16));
  const topA = Math.max(2, Math.min(8, Number(req.top_a) || 4));
  const topB = Math.max(2, Math.min(8, Number(req.top_b) || 4));
  const internalTopA = Math.max(2, Math.min(6, Number(req.internal_top_a) || 3));
  const internalTopB = Math.max(2, Math.min(6, Number(req.internal_top_b) || 3));
  const timeBudgetMs = Math.max(500, Math.min(30000, Number(req.time_budget_ms) || 6000));
  const baseSeed = ((Number(req.seed) || 20261226) >>> 0) || 1;
  const buildProfile = loadBuildProfile(ruleMode, req.build_profile_path || '');
  const encCtx = buildEncCtx(ctx, teamSize, obsMode, obsStyle);

  const covA = resolveTeamCoverage(teamAIds, ctx);
  const covB = resolveTeamCoverage(teamBIds, ctx);
  const orderA = Array.from({length: ka}, (_, i) => orderIndicesWithLead(teamAIds, i));
  const orderB = Array.from({length: kb}, (_, j) => orderIndicesWithLead(teamBIds, j));

  const subs = [];
  for (let pw = 0; pw < worldPairs; pw++) {
    const ws = ((baseSeed + pw * 1000003) >>> 0) || 1;
    const cfgsA = sampleWorldConfigsForTeam(teamAIds, covA, ctx, buildProfile, ws);
    const cfgsB = sampleWorldConfigsForTeam(teamBIds, covB, ctx, buildProfile, ws);
    for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
      const [i, j] = pairs[pIdx];
      const teamACfgs = orderA[i].map(pos => cfgsA[pos]);
      const teamBCfgs = orderB[j].map(pos => cfgsB[pos]);
      const pairSeed = hashPairSeed(baseSeed, pw, teamAIds, teamAIds[i], teamBIds, teamBIds[j]);

      for (const perspective of ['A', 'B']) {
        const swapped = perspective === 'B';
        const st = createBattle({
          seed: pairSeed,
          mode: 'experimental',
          skipLimitations: true,
          teams: swapped ? [teamBCfgs, teamACfgs] : [teamACfgs, teamBCfgs],
        }, ctx.data);
        const mem = obsMode === 'live' ? createLiveMemory(st) : [null, null];
        const mctsSess = createSearchSession(st, mem[0], 0, ctx, {
          mode: 'mcts',
          numWorlds: 1,
          simulations,
          waveSize,
          maxDepth,
          topA,
          topB,
          internalTopA,
          internalTopB,
          depth2TopA: 2,
          depth2TopB: 2,
          cPuctRoot: 0.70,
          cPuct: 0.85,
          priorWeight: 0.22,
          temp: 0.06,
          nashWeight: 0.65,
          riskWeight: 0.15,
          meanRoll: true,
          strictLiveFow: true,
          obsMode,
          encCtx,
          stateIsHydrated: false,
          binaryWave: false,
          packedObs: true,
          earlyStop: true,
          timeBudgetMs,
          seed: pairSeed,
        });
        const out = mctsSess.start();
        subs.push({
          pairIdx: pIdx,
          perspective,
          session: mctsSess,
          done: Boolean(out.done),
          result: out.done ? out.result : null,
          waveObs: (!out.done && Array.isArray(out.obs)) ? out.obs : [],
        });
      }
    }
  }

  const active = subs.filter(s => !s.done && s.waveObs.length > 0);
  const sess = {
    startedMs,
    timeBudgetMs,
    teamSize,
    dims: dimsForTeamSize(teamSize),
    pairs,
    subs,
    active,
    waves: 1,
  };
  if (!active.length) {
    return finalizeLeadMctsResponse(sess);
  }

  ctx._leadMctsSessions ??= new Map();
  const sid = (ctx._nextLeadMctsId = (ctx._nextLeadMctsId || 0) + 1);
  if (ctx._leadMctsSessions.size >= 4) {
    const oldest = ctx._leadMctsSessions.keys().next().value;
    const oldSess = ctx._leadMctsSessions.get(oldest);
    if (oldSess) {
      for (const s of oldSess.subs) { try { s.session.cancel?.(); } catch {} }
    }
    ctx._leadMctsSessions.delete(oldest);
  }
  ctx._leadMctsSessions.set(sid, sess);

  const {outBuf, totalObs} = packSubSessionWaves(active, teamSize);
  return {
    resp: {
      ok: true,
      session_id: sid,
      done: false,
      obs_bin: true,
      obs_n: totalObs,
      obs_dims: sess.dims,
    },
    binBuf: outBuf,
  };
}

export function stepLeadMctsSession(ctx, req) {
  const sid = Number(req.session_id);
  const sess = ctx._leadMctsSessions?.get(sid);
  if (!sess) {
    return {resp: {ok: false, error: `unknown lead_mcts session_id: ${sid}`}, binBuf: null};
  }

  const probsAll = req.probs || [];
  const valuesAll = req.values || [];
  let cursor = 0;
  const timedOut = (performance.now() - sess.startedMs) >= sess.timeBudgetMs;

  const nextActive = [];
  for (const sub of sess.active) {
    const n = sub.waveObs.length;
    const subProbs = probsAll.slice(cursor, cursor + n);
    const subVals = valuesAll.slice(cursor, cursor + n);
    cursor += n;
    sub.waveObs = [];

    const out = sub.session.advance({probs: subProbs, values: subVals});
    if (out.done || timedOut) {
      if (out.done) {
        sub.done = true;
        sub.result = out.result;
      } else {
        // Let MCTS finalize cleanly on budget expiry by stepping once more? Instead cancel if not done
        sub.done = true;
        sub.result = out.result || null;
        try { sub.session.cancel?.(); } catch {}
      }
    } else if (Array.isArray(out.obs) && out.obs.length > 0) {
      sub.waveObs = out.obs;
      nextActive.push(sub);
    } else {
      sub.done = true;
    }
  }
  sess.active = nextActive;
  sess.waves++;

  if (!nextActive.length || timedOut) {
    ctx._leadMctsSessions.delete(sid);
    return finalizeLeadMctsResponse(sess);
  }

  const {outBuf, totalObs} = packSubSessionWaves(nextActive, sess.teamSize);
  return {
    resp: {
      ok: true,
      session_id: sid,
      done: false,
      obs_bin: true,
      obs_n: totalObs,
      obs_dims: sess.dims,
    },
    binBuf: outBuf,
  };
}

export function cancelLeadMctsSession(ctx, req) {
  if (req.session_id != null) {
    const s = ctx._leadMctsSessions?.get(Number(req.session_id));
    if (s) {
      for (const sub of s.subs) { try { sub.session.cancel?.(); } catch {} }
    }
    ctx._leadMctsSessions?.delete(Number(req.session_id));
  } else if (ctx._leadMctsSessions) {
    for (const s of ctx._leadMctsSessions.values()) {
      for (const sub of s.subs) { try { sub.session.cancel?.(); } catch {} }
    }
    ctx._leadMctsSessions.clear();
  }
  return {resp: {ok: true}, binBuf: null};
}
