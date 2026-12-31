// High-throughput vectorized headless Node.js RL Bridge (NDJSON over stdin/stdout).
// Supports 1v1 (--team-size 1) through 6v6 (--team-size 6) team battles with voluntary & forced switching.
import readline from 'node:readline';
import {createBattle, stepBattle, isTeamBattle} from '../simulator/engine.mjs';
import {isControlled, hasStatusImmunity} from '../simulator/statuses.mjs';
import {evaluateStateValue} from '../simulator/strategy-search.mjs';
import {analyzeStrategy} from '../simulator/strategy.mjs';
import {
  loadReadyRoster,
  RULE_MODES,
  POOL_MODES,
  normalizePoolMode,
  sampleMatchupTeams,
} from './roster.mjs';
import {
  SUIT_POOL, TITLE_POOL, ARCHETYPE_IDS, CORE_RESIST_NAMES,
  BUILD_MODES, normalizeBuildMode,
  buildPeakFighterConfig, sampleTeamBuildConfigs,
} from './builds.mjs';
import fs from 'node:fs';
import {
  GLOBAL_DIM, FIGHTER_DIM, ACTION_DIM, HISTORY_LEN, HISTORY_DIM, HISTORY_ID_DIM,
  numFightersForTeamSize, numActionsForTeamSize,
  encodeObservation, encodeObservationInto, encodeOracleFromLiveInto,
  getLegalActionMask, fillLegalActionMask, actionIndexToEngine,
  previewAttackDamage, previewMatchup, sideNeedsAction,
  isLiveFx, isTurnHealAura,
} from './encoder.mjs';
import {pickTeacherAction, getTeacherPolicy, auditRosterMoveLimitations} from './teacher.mjs';
import {
  createLiveMemory,
  capturePreStepSnapshot,
  commitPostStepMemory,
} from './live-memory.mjs';
import {
  loadPeakScriptBot,
  createPeakScriptMemory,
  pickPeakScriptAction,
  DEFAULT_OPEN_SOURCE_PEAK_DIR,
} from './peak-script-bot.mjs';
import {createSearchSession} from './online_search.mjs';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  if (i < 0 || args[i + 1] == null) return fallback;
  const v = Number(args[i + 1]);
  return Number.isFinite(v) ? v : fallback;
};
const getStrArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? String(args[i + 1]) : fallback;
};
const NUM_ENVS = Math.max(1, getArg('--envs', 16));
const TEAM_SIZE = Math.min(6, Math.max(1, getArg('--team-size', 1)));
const BINARY_MODE = args.includes('--binary');
const CHECK_LIMITATIONS = args.includes('--check-limitations');
const STRICT_LIMITATIONS = args.includes('--strict-limitations');
const RULE_MODE = RULE_MODES[getStrArg('--rule-mode', 'sports')] ? getStrArg('--rule-mode', 'sports') : 'sports';
const POOL_MODE = normalizePoolMode(getStrArg('--pool-mode', POOL_MODES.CORE_VS_SPARRING));
const SPARRING_RATE = Math.max(0, Math.min(1, getArg('--sparring-rate', 0)));
const SPARRING_MAX = Math.max(1, Math.min(6, Math.floor(getArg('--sparring-max', 2))));
const FOCUS_IDS_RAW = getStrArg('--focus-ids', '');
const FOCUS_RATE = Math.max(0, Math.min(1, getArg('--focus-rate', 0)));
const FOCUS_MAX = Math.max(1, Math.min(6, Math.floor(getArg('--focus-max', 2))));
const BUILD_MODE = normalizeBuildMode(getStrArg('--build-mode', 'fixed')); // 'fixed', 'random', or 'resist_only' (lock EV/mintmark, evolve resistance/suit/title)
const OBS_MODE = getStrArg('--obs-mode', 'live') === 'full' ? 'full' : 'live'; // 'live' (real PvP Fog-of-War) or 'full'
const OBS_STYLE = getStrArg('--obs-style', 'legacy') === 'pure' ? 'pure' : 'legacy'; // 'pure' strips handcrafted dmg/KO/switch-score heuristics
const OBS_STYLE_0 = getStrArg('--obs-style-0', OBS_STYLE) === 'pure' ? 'pure' : 'legacy';
const OBS_STYLE_1 = getStrArg('--obs-style-1', OBS_STYLE) === 'pure' ? 'pure' : 'legacy';
const LEAD_1V1 = args.includes('--lead-1v1'); // 6-pet full teams, disable voluntary switch, first lead faint ends game
const LEAD_1V1_MAX_ROUNDS = Math.max(2, Math.floor(getArg('--lead-1v1-max-rounds', 15)));
const FP16_OBS = args.includes('--fp16-obs') && typeof Float16Array === 'function';
const OBS_FLOAT_BYTES = FP16_OBS ? 2 : 4;
const ObsFloatArray = FP16_OBS ? Float16Array : Float32Array;
const PRIVILEGED_OBS = args.includes('--privileged-obs');
const BUILD_PROFILE_PATH = getStrArg('--build-profile', '');
const POOL_FILE = getStrArg('--pool-file', '');
const REAL_TEAMS_FILE = getStrArg('--real-teams-file', '');
const REAL_TEAMS_RATE = Math.max(0, Math.min(1, getArg('--real-teams-rate', 0)));
const PEAK_SCRIPT_DIR = getStrArg('--peak-script-dir', DEFAULT_OPEN_SOURCE_PEAK_DIR);
const BUILD_PROFILE = BUILD_PROFILE_PATH && fs.existsSync(BUILD_PROFILE_PATH)
  ? JSON.parse(fs.readFileSync(BUILD_PROFILE_PATH, 'utf8'))
  : null;
let peakScriptCfg = null;
function getPeakScriptCfg() {
  if (!peakScriptCfg) peakScriptCfg = loadPeakScriptBot(data, PEAK_SCRIPT_DIR);
  return peakScriptCfg;
}
const NUM_FIGHTERS = numFightersForTeamSize(TEAM_SIZE);
const NUM_ACTIONS = numActionsForTeamSize(TEAM_SIZE);

const {data, roster, coreIndices, sparringIndices, monsterVocab, moveVocab, exclusiveGroups, poolFile: resolvedPoolFile} = loadReadyRoster(null, {
  ruleMode: RULE_MODE,
  poolFile: POOL_FILE || undefined,
});
const rosterLimitations = auditRosterMoveLimitations(roster, data);
if (rosterLimitations.length > 0) {
  const sample = rosterLimitations.slice(0, 5).map(r => `${r.monsterId}/${r.moveId}(${r.moveName ?? 'unknown'}): ${r.warnings.join('; ') || r.supportReason}`).join(' | ');
  process.stderr.write(`[bridge] warning: ${rosterLimitations.length} core roster move limitation(s) detected: ${sample}\n`);
  if (STRICT_LIMITATIONS) {
    throw new Error(`核心池存在 ${rosterLimitations.length} 项未实现技能限制：${sample}`);
  }
}
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monsterById = new Map(data.monsters.map(m => [m.ID, m]));
const rosterById = new Map(roster.map(r => [r.id, r]));
const _focusIdxById = new Map(roster.map((r, i) => [Number(r.id), i]));
function parseFocusIndices(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,\s]+/).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const id = Number(item);
    if (!Number.isFinite(id) || seen.has(id)) continue;
    const idx = _focusIdxById.get(id);
    if (idx == null) continue;
    if (RULE_MODE === 'sports' && roster[idx]?.limit === 'ban') continue;
    seen.add(id);
    out.push(idx);
  }
  return out;
}
let activeFocusIndices = parseFocusIndices(FOCUS_IDS_RAW);
let activeFocusRate = FOCUS_RATE;
let activeFocusMax = FOCUS_MAX;
const publicMoveIdsByMonster = new Map(roster.map(r => [r.id, r.moveIds]));
const searchCtx = {
  data,
  roster,
  rosterById,
  monsterVocab,
  moveVocab,
  moveById,
  monsterById,
  publicMoveIdsByMonster,
};
const activeSearchSessions = new Map();
let nextSearchSessionId = 1;
const encCtx = {
  data,
  monsterVocab,
  moveVocab,
  moveById,
  monsterById,
  publicMoveIdsByMonster,
  teamSize: TEAM_SIZE,
  obsMode: OBS_MODE,
  obsStyle: OBS_STYLE_0,
  disableSwitch: LEAD_1V1,
};
const encCtx0 = encCtx;
const encCtx1 = OBS_STYLE_1 === OBS_STYLE_0 ? encCtx : {
  ...encCtx,
  obsStyle: OBS_STYLE_1,
};
const oracleEncCtx = {
  ...encCtx0,
  obsMode: 'oracle',
};
const oracleEncCtx0 = oracleEncCtx;
const oracleEncCtx1 = OBS_STYLE_1 === OBS_STYLE_0 ? oracleEncCtx : {
  ...encCtx1,
  obsMode: 'oracle',
};

let rngState = (Date.now() ^ (process.pid * 2654435761)) >>> 0;
function nextRand() {
  rngState = (rngState + 0x6D2B79F5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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

/**
 * Derive a deterministic build-sampling seed from `(battleSeed, teamIndices)`.
 * Because it depends on `(seed, teamIndices)` rather than side index or global `nextRand`,
 * mirrored evaluation pairs `([T1, T2], s)` and `([T2, T1], s)` preserve the EXACT same
 * suit/title/archetype/resistance/stone/gem loadouts for `T1` and `T2` across both halves
 * and across every evaluated checkpoint.
 */
function hashSeedAndTeam(seed, indices) {
  let h = ((Number(seed) >>> 0) ^ 0x9E3779B9) >>> 0;
  for (let i = 0; i < indices.length; i++) {
    h = Math.imul(h ^ (((indices[i] | 0) + 1) >>> 0), 0x85EBCA6B) >>> 0;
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

const envs = new Array(NUM_ENVS).fill(null);
const envMeta = new Array(NUM_ENVS).fill(null);
const liveMemories = new Array(NUM_ENVS).fill(null);
const peakMemories = Array.from({length: NUM_ENVS}, () => createPeakScriptMemory());
let activePoolMode = POOL_MODE;
let activeSparringMax = SPARRING_MAX;
const envSparringRates = new Float64Array(NUM_ENVS).fill(SPARRING_RATE);
const envOrc1Mask = new Uint8Array(NUM_ENVS).fill(1);
let anyOrc1Active = true;

// Optional real-ladder opponent team pool (`--real-teams-file` + `--real-teams-rate`)
const rosterIndexById = new Map(roster.map((r, i) => [Number(r.id), i]));
let realTeamsPool = [];
let realTeamsTotalWeight = 0;
function loadRealTeamsPool(filePath) {
  realTeamsPool = [];
  realTeamsTotalWeight = 0;
  if (!filePath || !fs.existsSync(filePath)) return;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const entries = Array.isArray(raw) ? raw : (Array.isArray(raw?.teams) ? raw.teams : []);
  for (const ent of entries) {
    const ids = Array.isArray(ent) ? ent : (Array.isArray(ent?.pet_ids) ? ent.pet_ids : []);
    const weight = Math.max(0.01, Number(ent?.weight ?? 1));
    const idxs = [];
    const seen = new Set();
    let hasBanInSports = false;
    for (const rawId of ids) {
      const idx = rosterIndexById.get(Number(rawId));
      if (idx == null || seen.has(idx)) continue;
      if (RULE_MODE === 'sports' && roster[idx]?.limit === 'ban') {
        hasBanInSports = true;
        continue;
      }
      seen.add(idx);
      idxs.push(idx);
    }
    if (!hasBanInSports && idxs.length >= 3) {
      realTeamsPool.push({idxs, weight});
      realTeamsTotalWeight += weight;
    }
  }
}
loadRealTeamsPool(REAL_TEAMS_FILE);

function sampleRealTeamIndices(k) {
  if (!realTeamsPool.length || realTeamsTotalWeight <= 0) return null;
  let r = nextRand() * realTeamsTotalWeight;
  let chosen = realTeamsPool[realTeamsPool.length - 1];
  for (const item of realTeamsPool) {
    r -= item.weight;
    if (r <= 0) {
      chosen = item;
      break;
    }
  }
  // Preserve exact slot-0 lead and real comp order; pad to k legal pets if partial (4-5 READY pets)
  const out = chosen.idxs.slice(0, k);
  if (out.length < k) {
    const used = new Set(out);
    const exclBlocked = new Set();
    for (const grp of exclusiveGroups || []) {
      const grpSet = new Set(grp.map(Number));
      if (out.some(i => grpSet.has(Number(roster[i].id)))) {
        for (const id of grpSet) exclBlocked.add(id);
      }
    }
    let lim2 = out.filter(i => roster[i]?.limit === '限2').length;
    let lim3 = out.filter(i => roster[i]?.limit === '限3').length;
    const pool = coreIndices.length ? coreIndices : roster.map((_, i) => i);
    for (let tries = 0; tries < 200 && out.length < k; tries++) {
      const cand = pool[Math.floor(nextRand() * pool.length)];
      if (used.has(cand)) continue;
      const mon = roster[cand];
      if (!mon) continue;
      if (RULE_MODE === 'sports' && mon.limit === 'ban') continue;
      if (exclBlocked.has(Number(mon.id))) continue;
      if (RULE_MODE === 'sports') {
        if (mon.limit === '限2' && lim2 >= 2) continue;
        if (mon.limit === '限3' && lim3 >= 3) continue;
      }
      used.add(cand);
      out.push(cand);
      if (mon.limit === '限2') lim2++;
      if (mon.limit === '限3') lim3++;
      for (const grp of exclusiveGroups || []) {
        if (grp.includes(Number(mon.id))) {
          for (const id of grp) exclBlocked.add(Number(id));
        }
      }
    }
  }
  return out.length === k ? out : null;
}

let lazyTranslateMod = null;
let lazyTranslateCtx = null;
async function ensureTranslatorCtx() {
  if (!lazyTranslateMod) {
    lazyTranslateMod = await import('./translate.mjs');
    lazyTranslateCtx = lazyTranslateMod.createTranslatorContext({
      monsterVocabOverride: monsterVocab,
      moveVocabOverride: moveVocab,
    });
  }
  return {mod: lazyTranslateMod, ctx: lazyTranslateCtx};
}

function samplePairTeamsForEnv(envIdx, k) {
  const [teamA, teamB] = sampleMatchupTeams(roster, k, {
    coreIndices,
    sparringIndices,
    poolMode: activePoolMode,
    sparringRate: envSparringRates[envIdx] ?? SPARRING_RATE,
    sparringMaxPerTeam: activeSparringMax,
    focusIndices: activeFocusIndices,
    focusRate: activeFocusRate,
    focusMaxPerTeam: activeFocusMax,
    ruleMode: RULE_MODE,
    rand: nextRand,
    exclusiveGroups,
  });
  if (k > 1 && realTeamsPool.length > 0 && REAL_TEAMS_RATE > 0 && nextRand() < REAL_TEAMS_RATE) {
    const realB = sampleRealTeamIndices(k);
    if (realB) return [teamA, realB];
  }
  return [teamA, teamB];
}

function teamHpSum(state, side) {
  if (!isTeamBattle(state)) {
    const f = state.fighters[side];
    return Math.max(0, f.hp) / Math.max(1, f.maxHp);
  }
  let s = 0;
  for (const f of state.teams[side]) s += Math.max(0, f.hp) / Math.max(1, f.maxHp);
  return s;
}

function teamAliveCount(state, side) {
  if (!isTeamBattle(state)) return state.fighters[side].hp > 0 ? 1 : 0;
  let c = 0;
  for (const f of state.teams[side]) if (f.hp > 0) c++;
  return c;
}

function activeTacticalPotential(self, foe) {
  if (!self || !foe || self.hp <= 0 || foe.hp <= 0) return 0;
  let score = 0;
  // Effective stat stages (bounded by tanh)
  const stats = self.stats;
  const st = self.stages;
  let effStage = 0;
  if (st) {
    const offStage = ((stats?.atk ?? 0) >= (stats?.spAtk ?? 0) ? st.atk : st.spAtk) ?? 0;
    effStage = offStage + 0.35 * ((st.def ?? 0) + (st.spDef ?? 0) + (st.spd ?? 0));
  }
  score += 0.36 * Math.tanh(effStage / 4);

  // Single zero-alloc pass over self.effects & short-circuit pass over foe.effects
  let hasReflectStatus = false;
  let hasSustain = false;
  let foeLocked = false;
  let hasDmgReflect = false;
  const sEffects = self.effects;
  if (sEffects && sEffects.length > 0) {
    for (let i = 0; i < sEffects.length; i++) {
      const e = sEffects[i];
      if (!isLiveFx(e)) continue;
      if (!hasReflectStatus && e.reflectStatus) hasReflectStatus = true;
      const spec = e.spec;
      const op = spec?.op;
      if (!hasSustain && (isTurnHealAura(e) || op === 'healDealt')) hasSustain = true;
      if (!foeLocked && spec?.actsOn === 'foe' && (op === 'blockAttack' || op === 'blockStatus')) foeLocked = true;
      if (!hasDmgReflect && (op === 'damageReflect' || e.id === 821)) hasDmgReflect = true;
    }
  }
  if (!foeLocked) {
    const fEffects = foe.effects;
    if (fEffects && fEffects.length > 0) {
      for (let i = 0; i < fEffects.length; i++) {
        const e = fEffects[i];
        if (!isLiveFx(e)) continue;
        const spec = e.spec;
        if (spec && !spec.actsOn) {
          const op = spec.op;
          if (op === 'healBlock' || op === 'blockAttack' || op === 'blockStatus') {
            foeLocked = true;
            break;
          }
        }
      }
    }
  }

  // Control & status immunity / reflection (exact FP addition order preserved)
  if (isControlled(foe)) score += 0.16;
  if (hasStatusImmunity(self)) score += 0.08;
  if (hasReflectStatus) score += 0.04;

  // Shields & damage/hit immunity
  const buffer = (self.shield ?? 0) + 0.5 * (self.barrier ?? 0);
  if (buffer > 0 && self.maxHp > 0) score += 0.10 * Math.min(1, buffer / self.maxHp);
  if (
    (self.attackImmuneHits ?? 0) > 0 || (self.attackImmuneTurns ?? 0) > 0 ||
    (self.attackDamageImmuneHits ?? 0) > 0 || (self.attackDamageImmuneTurns ?? 0) > 0
  ) {
    score += 0.10;
  }

  // Round sustain, reflect, round-protect, and lockdown auras
  if (hasSustain) score += 0.06;
  if (foeLocked) score += 0.05;
  if (hasDmgReflect) score += 0.05;

  return score;
}

/**
 * Strictly zero-sum potential Φ_A(s) ∈ [-1, 1] for PBRS: r_shape = w * (γ Φ(s') - Φ(s)).
 * Terminal states have Φ(s_term) = 0 so total shaping telescopes cleanly with policy invariance.
 */
function computePotentialA(state) {
  if (!state || state.result) return 0;
  const f0 = state.fighters[0];
  const f1 = state.fighters[1];
  const tacticalDiff = Math.max(-1, Math.min(1, activeTacticalPotential(f0, f1) - activeTacticalPotential(f1, f0)));
  if (!isTeamBattle(state)) {
    const hpDiff = (Math.max(0, f0.hp) / Math.max(1, f0.maxHp)) - (Math.max(0, f1.hp) / Math.max(1, f1.maxHp));
    return Math.max(-1, Math.min(1, 0.60 * hpDiff + 0.40 * tacticalDiff));
  }
  const t0 = state.teams[0];
  const t1 = state.teams[1];
  const k = Math.max(1, t0.length);
  let hp0 = 0, hp1 = 0, alive0 = 0, alive1 = 0;
  for (let i = 0; i < t0.length; i++) {
    const f = t0[i];
    if (f.hp > 0) {
      alive0++;
      hp0 += f.hp / Math.max(1, f.maxHp);
    }
  }
  for (let i = 0; i < t1.length; i++) {
    const f = t1[i];
    if (f.hp > 0) {
      alive1++;
      hp1 += f.hp / Math.max(1, f.maxHp);
    }
  }
  const hpDiff = (hp0 - hp1) / k;
  const aliveDiff = (alive0 - alive1) / k;
  return Math.max(-1, Math.min(1, 0.50 * aliveDiff + 0.25 * hpDiff + 0.25 * tacticalDiff));
}

function evaluateTeamValueA(state) {
  if (state.result === 'A') return 1;
  if (state.result === 'B') return 0;
  if (state.result === 'draw') return 0.5;
  if (!isTeamBattle(state)) return evaluateStateValue(state, data);
  const k = Math.max(1, state.teams[0].length);
  const hpDiff = (teamHpSum(state, 0) - teamHpSum(state, 1)) / k;
  const aliveDiff = (teamAliveCount(state, 0) - teamAliveCount(state, 1)) / k;
  const activeVal = state.fighters[0].hp > 0 && state.fighters[1].hp > 0 ? evaluateStateValue(state, data) : 0.5;
  return Math.max(0, Math.min(1, 0.5 + 0.30 * hpDiff + 0.30 * aliveDiff + 0.40 * (activeVal - 0.5)));
}

function pickBestSwitchAction(state, side, legal) {
  const switchLegal = legal.filter(i => i >= 7);
  if (!switchLegal.length) return legal[0];
  const foe = state.fighters[1 - side];
  const team = state.teams[side];
  let bestAct = switchLegal[0];
  let bestScore = -Infinity;
  for (const a of switchLegal) {
    const cand = team[a - 7];
    if (!cand || cand.hp <= 0) continue;
    const mu = previewMatchup(cand, foe, data, moveById);
    const score = (mu.bestOffFactor - 0.7 * mu.worstDefFactor)
      + 0.6 * (cand.hp / Math.max(1, cand.maxHp))
      + (mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1.5 : 0)
      - (mu.worstFoeDmg >= cand.hp ? 1.2 : 0);
    if (score > bestScore) { bestScore = score; bestAct = a; }
  }
  return bestAct;
}

const _botLegalMask = new Uint8Array(NUM_ACTIONS);

function pickBuiltInAction(state, side, botType, envIdx = 0) {
  if (botType === 'teacher') {
    return pickTeacherAction(state, side, data, moveById, {depth2: true});
  }
  if (botType === 'teacher_d1') {
    return pickTeacherAction(state, side, data, moveById, {depth2: false});
  }
  if (botType === 'peak_script') {
    return pickPeakScriptAction(state, side, getPeakScriptCfg(), peakMemories[envIdx], data, moveById);
  }
  fillLegalActionMask(state, side, TEAM_SIZE, _botLegalMask, 0);
  const legal = [];
  for (let i = 0; i < NUM_ACTIONS; i++) if (_botLegalMask[i]) legal.push(i);
  if (!legal.length) return 5;

  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return 5;
    if (botType === 'random') return legal[Math.floor(nextRand() * legal.length)];
    return pickBestSwitchAction(state, side, legal);
  }

  if (botType === 'random') {
    const skillLegal = legal.filter(i => i < 5);
    const switchLegal = legal.filter(i => i >= 7);
    const r = nextRand();
    if (skillLegal.length && r < 0.78) return skillLegal[Math.floor(nextRand() * skillLegal.length)];
    if (switchLegal.length && r < 0.90) return switchLegal[Math.floor(nextRand() * switchLegal.length)];
    return legal[Math.floor(nextRand() * legal.length)];
  }

  if (botType === 'greedy') {
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
    // Consider tactical switch if badly countered on type and healthy bench counter exists
    if (isTeamBattle(state) && legal.some(i => i >= 7) && self.hp > self.maxHp * 0.35) {
      const curMu = previewMatchup(self, foe, data, moveById);
      if (curMu.worstDefFactor >= 2 && curMu.bestOffFactor <= 1 && curMu.bestCandDmg < foe.hp) {
        const sw = pickBestSwitchAction(state, side, legal);
        const cand = state.teams[side][sw - 7];
        if (cand && cand.hp > cand.maxHp * 0.5) {
          const candMu = previewMatchup(cand, foe, data, moveById);
          if (candMu.worstDefFactor <= 1 && candMu.bestOffFactor >= 1.5) return sw;
        }
      }
    }
    const regSlots = self.moves.filter(m => !m.fifth);
    const fifthSlot = self.moves.find(m => m.fifth);
    let bestIdx = legal[0];
    let bestDmg = -1;
    for (const i of legal) {
      if (i >= 5) continue;
      const slot = i < 4 ? regSlots[i] : fifthSlot;
      const mv = slot ? moveById.get(slot.id) : null;
      if (!mv) continue;
      const {dmg} = previewAttackDamage(self, foe, mv, data);
      const score = dmg + (mv.Category === 4 ? 10 : 0);
      if (score > bestDmg) { bestDmg = score; bestIdx = i; }
    }
    return bestIdx;
  }

  if (botType === 'heuristic') {
    const self = state.fighters[side];
    const foeAct = actionIndexToEngine(state, 1 - side, pickBuiltInAction(state, 1 - side, 'greedy'));
    // Evaluate all skills + potions (when useful) + top switch candidate
    const candidates = legal.filter(i => i < 7);
    if (legal.some(i => i >= 7)) candidates.push(pickBestSwitchAction(state, side, legal));
    let bestIdx = candidates[0] ?? legal[0];
    let bestVal = -Infinity;
    for (const i of candidates) {
      if (i === 5 && self.hp >= self.maxHp * 0.7) continue;
      if (i === 6 && self.moves.some(m => m.pp > 0)) continue;
      const myAct = actionIndexToEngine(state, side, i);
      const pair = side === 0 ? [myAct, foeAct] : [foeAct, myAct];
      const next = stepBattle(state, pair, data, undefined, {silent: true, meanRoll: true});
      const valA = evaluateTeamValueA(next);
      const myVal = side === 0 ? valA : 1 - valA;
      if (myVal > bestVal) { bestVal = myVal; bestIdx = i; }
    }
    return bestIdx;
  }

  return legal[0];
}

function buildConfigsForIndices(indices, buildSpec = null, rand = nextRand) {
  if (Array.isArray(buildSpec) && buildSpec.length === indices.length) {
    return indices.map((i, k) => buildPeakFighterConfig(roster[i], roster[i].monster, buildSpec[k] || {}));
  }
  if (buildSpec && typeof buildSpec === 'object' && !Array.isArray(buildSpec)) {
    return indices.map(i => buildPeakFighterConfig(roster[i], roster[i].monster, buildSpec));
  }
  if (BUILD_MODE === BUILD_MODES.RANDOM) {
    return sampleTeamBuildConfigs(roster, indices, rand, BUILD_PROFILE);
  }
  if (BUILD_MODE === BUILD_MODES.RESIST_ONLY) {
    return sampleTeamBuildConfigs(roster, indices, rand, BUILD_PROFILE, {lockArchetypes: true});
  }
  return indices.map(i => roster[i].config);
}

const inPlaceClone = (s) => s;

function resetOne(idx, spec = null, seed = null, buildPair = null) {
  peakMemories[idx] = createPeakScriptMemory();
  const hasExplicitSeed = seed != null;
  const s = hasExplicitSeed ? seed : (Math.floor(nextRand() * 0x7fffffff) + 1);
  if (TEAM_SIZE > 1) {
    let teamAIdx, teamBIdx;
    if (Array.isArray(spec) && spec.length === 2 && Array.isArray(spec[0]) && Array.isArray(spec[1])) {
      teamAIdx = spec[0];
      teamBIdx = spec[1];
    } else {
      [teamAIdx, teamBIdx] = samplePairTeamsForEnv(idx, TEAM_SIZE);
    }
    const randA = hasExplicitSeed ? makeSeededRand(hashSeedAndTeam(s, teamAIdx)) : nextRand;
    const randB = hasExplicitSeed ? makeSeededRand(hashSeedAndTeam(s, teamBIdx)) : nextRand;
    const state = createBattle({
      seed: s,
      mode: 'experimental',
      skipLimitations: !CHECK_LIMITATIONS,
      teams: [
        buildConfigsForIndices(teamAIdx, buildPair?.[0] ?? null, randA),
        buildConfigsForIndices(teamBIdx, buildPair?.[1] ?? null, randB),
      ],
    }, data);
    if (OBS_MODE === 'live') state.challengerKnown = false;
    if (LEAD_1V1) state.maxRounds = LEAD_1V1_MAX_ROUNDS;
    envs[idx] = state;
    envMeta[idx] = {teamAIdx, teamBIdx, seed: s};
    liveMemories[idx] = createLiveMemory(state);
    return state;
  }
  let aIdx, bIdx;
  if (Array.isArray(spec) && spec.length === 2 && !Array.isArray(spec[0])) {
    [aIdx, bIdx] = spec;
  } else {
    const [teamA1, teamB1] = samplePairTeamsForEnv(idx, 1);
    aIdx = teamA1[0];
    bIdx = teamB1[0];
  }
  const randA = hasExplicitSeed ? makeSeededRand(hashSeedAndTeam(s, [aIdx])) : nextRand;
  const randB = hasExplicitSeed ? makeSeededRand(hashSeedAndTeam(s, [bIdx])) : nextRand;
  const [cfgA] = buildConfigsForIndices([aIdx], buildPair?.[0] ? [buildPair[0]] : null, randA);
  const [cfgB] = buildConfigsForIndices([bIdx], buildPair?.[1] ? [buildPair[1]] : null, randB);
  const state = createBattle({
    seed: s,
    mode: 'experimental',
    skipLimitations: !CHECK_LIMITATIONS,
    fighters: [cfgA, cfgB],
  }, data);
  if (OBS_MODE === 'live') state.challengerKnown = false;
  envs[idx] = state;
  envMeta[idx] = {aIdx, bIdx, seed: s};
  liveMemories[idx] = createLiveMemory(state);
  return state;
}

function packObs(state, idx) {
  const mem = liveMemories[idx];
  return [
    encodeObservation(state, 0, encCtx0, mem?.[0] ?? null),
    encodeObservation(state, 1, encCtx1, mem?.[1] ?? null),
  ];
}

function packOracleObs(state, idx) {
  const mem = liveMemories[idx];
  return [
    encodeObservation(state, 0, oracleEncCtx0, mem?.[0] ?? null),
    encodeObservation(state, 1, oracleEncCtx1, mem?.[1] ?? null),
  ];
}

const align4 = (n) => (n + 3) & ~3;

function obsBlockByteSize(n) {
  let off = 0;
  off += align4(n * GLOBAL_DIM * OBS_FLOAT_BYTES);
  off += align4(n * NUM_FIGHTERS * FIGHTER_DIM * OBS_FLOAT_BYTES);
  off += n * NUM_FIGHTERS * 4;
  off += align4(n * NUM_ACTIONS * ACTION_DIM * OBS_FLOAT_BYTES);
  off += n * NUM_ACTIONS * 4;
  off += align4(n * NUM_ACTIONS);
  off += align4(n);
  off += align4(n * HISTORY_LEN * HISTORY_DIM * OBS_FLOAT_BYTES);
  off += n * HISTORY_LEN * HISTORY_ID_DIM * 4;
  return off;
}

function bindObsBlock(ab, byteOff, n) {
  let off = byteOff;
  const global = new ObsFloatArray(ab, off, n * GLOBAL_DIM);
  off += align4(n * GLOBAL_DIM * OBS_FLOAT_BYTES);
  const fighters = new ObsFloatArray(ab, off, n * NUM_FIGHTERS * FIGHTER_DIM);
  off += align4(n * NUM_FIGHTERS * FIGHTER_DIM * OBS_FLOAT_BYTES);
  const fighterIds = new Int32Array(ab, off, n * NUM_FIGHTERS);
  off += n * NUM_FIGHTERS * 4;
  const actions = new ObsFloatArray(ab, off, n * NUM_ACTIONS * ACTION_DIM);
  off += align4(n * NUM_ACTIONS * ACTION_DIM * OBS_FLOAT_BYTES);
  const moveIds = new Int32Array(ab, off, n * NUM_ACTIONS);
  off += n * NUM_ACTIONS * 4;
  const mask = new Uint8Array(ab, off, n * NUM_ACTIONS);
  off += align4(n * NUM_ACTIONS);
  const needAction = new Uint8Array(ab, off, n);
  off += align4(n);
  const history = new ObsFloatArray(ab, off, n * HISTORY_LEN * HISTORY_DIM);
  off += align4(n * HISTORY_LEN * HISTORY_DIM * OBS_FLOAT_BYTES);
  const historyIds = new Int32Array(ab, off, n * HISTORY_LEN * HISTORY_ID_DIM);
  off += n * HISTORY_LEN * HISTORY_ID_DIM * 4;
  return {views: {global, fighters, fighterIds, actions, moveIds, mask, needAction, history, historyIds}, nextOff: off};
}

let cachedResetBuf = null;
function getResetBinBuf(n) {
  if (cachedResetBuf && cachedResetBuf.n === n) return cachedResetBuf;
  const totalBytes = obsBlockByteSize(n) * (PRIVILEGED_OBS ? 4 : 2);
  const ab = new ArrayBuffer(totalBytes);
  const b0 = bindObsBlock(ab, 0, n);
  const b1 = bindObsBlock(ab, b0.nextOff, n);
  const rec = {n, buf: Buffer.from(ab), obs0: b0.views, obs1: b1.views, totalBytes};
  if (PRIVILEGED_OBS) {
    const bo0 = bindObsBlock(ab, b1.nextOff, n);
    const bo1 = bindObsBlock(ab, bo0.nextOff, n);
    rec.oracleObs0 = bo0.views;
    rec.oracleObs1 = bo1.views;
  }
  cachedResetBuf = rec;
  return cachedResetBuf;
}

let cachedStepBuf = null;
function getStepBinBuf(n, returnPolicies) {
  if (cachedStepBuf && cachedStepBuf.n === n && cachedStepBuf.returnPolicies === returnPolicies) {
    return cachedStepBuf;
  }
  let totalBytes = obsBlockByteSize(n) * (PRIVILEGED_OBS ? 4 : 2)
    + n * 4 // rewards0
    + n * 4 // rewards1
    + align4(n) // dones
    + align4(n); // outcomes
  if (returnPolicies) {
    totalBytes += n * NUM_ACTIONS * 4 // pol0
      + n * NUM_ACTIONS * 4 // pol1
      + n * 4 // val0
      + n * 4 // val1
      + n * 4 // act0
      + n * 4 // act1
      + align4(n) // hasPol0
      + align4(n); // hasPol1
  }
  const ab = new ArrayBuffer(totalBytes);
  const b0 = bindObsBlock(ab, 0, n);
  const b1 = bindObsBlock(ab, b0.nextOff, n);
  let off = b1.nextOff;
  const rewards0 = new Float32Array(ab, off, n); off += n * 4;
  const rewards1 = new Float32Array(ab, off, n); off += n * 4;
  const dones = new Uint8Array(ab, off, n); off += align4(n);
  const outcomes = new Uint8Array(ab, off, n); off += align4(n);
  const rec = {n, returnPolicies, buf: Buffer.from(ab), obs0: b0.views, obs1: b1.views, rewards0, rewards1, dones, outcomes, totalBytes};
  if (returnPolicies) {
    rec.pol0 = new Float32Array(ab, off, n * NUM_ACTIONS); off += n * NUM_ACTIONS * 4;
    rec.pol1 = new Float32Array(ab, off, n * NUM_ACTIONS); off += n * NUM_ACTIONS * 4;
    rec.val0 = new Float32Array(ab, off, n); off += n * 4;
    rec.val1 = new Float32Array(ab, off, n); off += n * 4;
    rec.act0 = new Int32Array(ab, off, n); off += n * 4;
    rec.act1 = new Int32Array(ab, off, n); off += n * 4;
    rec.hasPol0 = new Uint8Array(ab, off, n); off += align4(n);
    rec.hasPol1 = new Uint8Array(ab, off, n); off += align4(n);
  }
  if (PRIVILEGED_OBS) {
    const bo0 = bindObsBlock(ab, off, n);
    const bo1 = bindObsBlock(ab, bo0.nextOff, n);
    rec.oracleObs0 = bo0.views;
    rec.oracleObs1 = bo1.views;
    rec.noOrc1Bytes = bo0.nextOff;
  }
  cachedStepBuf = rec;
  return rec;
}

let cachedSearchAb = null;
function packObsListBinary(obsList) {
  const n = obsList.length;
  const byteLen = obsBlockByteSize(n);
  if (!cachedSearchAb || cachedSearchAb.byteLength < byteLen) {
    const allocBytes = Math.max(byteLen, cachedSearchAb ? cachedSearchAb.byteLength * 2 : byteLen);
    cachedSearchAb = new ArrayBuffer(allocBytes);
  }
  const {views} = bindObsBlock(cachedSearchAb, 0, n);
  for (let i = 0; i < n; i++) {
    const o = obsList[i];
    if (o._packed) {
      views.global.set(o.global, i * GLOBAL_DIM);
      views.fighters.set(o.fighters, i * NUM_FIGHTERS * FIGHTER_DIM);
      views.fighterIds.set(o.fighterIds, i * NUM_FIGHTERS);
      views.actions.set(o.actions, i * NUM_ACTIONS * ACTION_DIM);
      views.moveIds.set(o.moveIds, i * NUM_ACTIONS);
      views.mask.set(o.mask, i * NUM_ACTIONS);
      views.needAction[i] = o.needAction[0];
      views.history.set(o.history, i * HISTORY_LEN * HISTORY_DIM);
      views.historyIds.set(o.historyIds, i * HISTORY_LEN * HISTORY_ID_DIM);
      continue;
    }
    const gBase = i * GLOBAL_DIM;
    const gSrc = o.global;
    for (let k = 0; k < GLOBAL_DIM; k++) views.global[gBase + k] = gSrc[k] ?? 0;

    const fIdBase = i * NUM_FIGHTERS;
    const fArr = o.fighters;
    const fIds = o.fighter_ids;
    for (let f = 0; f < NUM_FIGHTERS; f++) {
      views.fighterIds[fIdBase + f] = fIds[f] | 0;
      const fRow = fArr[f];
      const fBase = (fIdBase + f) * FIGHTER_DIM;
      for (let k = 0; k < FIGHTER_DIM; k++) views.fighters[fBase + k] = fRow[k] ?? 0;
    }

    const aIdBase = i * NUM_ACTIONS;
    const aArr = o.actions;
    const mIds = o.move_ids;
    const msk = o.mask;
    for (let a = 0; a < NUM_ACTIONS; a++) {
      views.moveIds[aIdBase + a] = mIds[a] | 0;
      views.mask[aIdBase + a] = msk[a] ? 1 : 0;
      const aRow = aArr[a];
      const aBase = (aIdBase + a) * ACTION_DIM;
      for (let k = 0; k < ACTION_DIM; k++) views.actions[aBase + k] = aRow[k] ?? 0;
    }

    views.needAction[i] = o.need_action ? 1 : 0;

    const hRows = o.history;
    const hIdRows = o.history_ids;
    const hSlotBase = i * HISTORY_LEN;
    if (hRows && hIdRows) {
      for (let h = 0; h < HISTORY_LEN; h++) {
        const hRow = hRows[h];
        const hBase = (hSlotBase + h) * HISTORY_DIM;
        if (hRow) {
          for (let k = 0; k < HISTORY_DIM; k++) views.history[hBase + k] = hRow[k] ?? 0;
        } else {
          views.history.fill(0, hBase, hBase + HISTORY_DIM);
        }
        const hiRow = hIdRows[h];
        const hiBase = (hSlotBase + h) * HISTORY_ID_DIM;
        if (hiRow) {
          for (let k = 0; k < HISTORY_ID_DIM; k++) views.historyIds[hiBase + k] = hiRow[k] | 0;
        } else {
          views.historyIds.fill(0, hiBase, hiBase + HISTORY_ID_DIM);
        }
      }
    } else {
      views.history.fill(0, hSlotBase * HISTORY_DIM, (hSlotBase + HISTORY_LEN) * HISTORY_DIM);
      views.historyIds.fill(0, hSlotBase * HISTORY_ID_DIM, (hSlotBase + HISTORY_LEN) * HISTORY_ID_DIM);
    }
  }
  return Buffer.from(cachedSearchAb, 0, byteLen);
}

function sendSearchOut(sid, out, req) {
  if (BINARY_MODE && req.binary_obs !== false && !out.done) {
    const extraHdr = out.oracleIndices && out.oracleIndices.length ? {oracle_indices: out.oracleIndices} : {};
    if (out.obsBin && out.obsCount > 0) {
      sendResponse(
        {ok: true, session_id: sid, done: false, stage: out.stage, obs_bin: true, obs_n: out.obsCount, ...extraHdr},
        out.obsBin,
      );
      return;
    }
    if (Array.isArray(out.obs) && out.obs.length > 0) {
      const binBuf = packObsListBinary(out.obs);
      sendResponse(
        {ok: true, session_id: sid, done: false, stage: out.stage, obs_bin: true, obs_n: out.obs.length, ...extraHdr},
        binBuf,
      );
      return;
    }
  }
  sendResponse({ok: true, session_id: out.done ? null : sid, ...out});
}

function encodeOutcomeCode(outcome) {
  if (outcome === 'A') return 1;
  if (outcome === 'B') return 2;
  if (outcome === 'draw') return 3;
  return 0;
}

function sendResponse(obj, binBuf = null) {
  if (!BINARY_MODE) {
    process.stdout.write(JSON.stringify(obj) + '\n');
    return;
  }
  if (binBuf) obj.bin = binBuf.byteLength;
  const hdr = Buffer.from(JSON.stringify(obj), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(hdr.byteLength, 0);
  process.stdout.cork();
  process.stdout.write(lenBuf);
  process.stdout.write(hdr);
  if (binBuf && binBuf.byteLength > 0) process.stdout.write(binBuf);
  process.stdout.uncork();
}

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch (e) {
    sendResponse({ok: false, error: String(e)});
    return;
  }

  try {
    if (req.cmd === 'info') {
      sendResponse({
        ok: true,
        binary: BINARY_MODE,
        num_envs: NUM_ENVS,
        team_size: TEAM_SIZE,
        rule_mode: RULE_MODE,
        pool_mode: activePoolMode,
        pool_file: resolvedPoolFile,
        sparring_rate: SPARRING_RATE,
        sparring_max: activeSparringMax,
        focus_ids: activeFocusIndices.map(i => roster[i].id),
        focus_indices: activeFocusIndices,
        focus_rate: activeFocusRate,
        focus_max: activeFocusMax,
        core_indices: coreIndices,
        sparring_indices: sparringIndices,
        build_mode: BUILD_MODE,
        obs_mode: OBS_MODE,
        obs_style: OBS_STYLE,
        obs_style_0: OBS_STYLE_0,
        obs_style_1: OBS_STYLE_1,
        lead_1v1: LEAD_1V1,
        fp16_obs: FP16_OBS,
        privileged_obs: PRIVILEGED_OBS,
        check_limitations: CHECK_LIMITATIONS,
        roster_limitations: rosterLimitations,
        build_spaces: {suits: SUIT_POOL, titles: TITLE_POOL, archetypes: ARCHETYPE_IDS, resistances: CORE_RESIST_NAMES},
        dims: {
          global: GLOBAL_DIM,
          fighter: FIGHTER_DIM,
          action: ACTION_DIM,
          num_fighters: NUM_FIGHTERS,
          num_actions: NUM_ACTIONS,
          history_len: HISTORY_LEN,
          history: HISTORY_DIM,
          history_ids: HISTORY_ID_DIM,
        },
        monster_vocab_size: monsterVocab.size + 1,
        move_vocab_size: moveVocab.size + 1,
        roster: roster.map((r, i) => ({
          idx: i,
          id: r.id,
          name: r.name,
          limit: r.limit ?? null,
          role: r.role ?? 'core',
          trainableBuild: r.trainableBuild !== false,
          exclusiveGroup: r.exclusiveGroup ?? null,
          soulId: r.soulId,
          moveIds: r.moveIds,
          defaultArchetype: r.defaultArchetype,
          archetypes: r.archetypes,
          fixedResistance: r.fixedResistance ?? null,
          forbiddenPrimaryRes: r.forbiddenPrimaryRes ?? [],
          forbiddenSecondaryRes: r.forbiddenSecondaryRes ?? [],
        })),
        exclusive_groups: exclusiveGroups,
        monster_vocab: Object.fromEntries(monsterVocab),
        move_vocab: Object.fromEntries(moveVocab),
      });
      return;
    }

    if (req.cmd === 'set_pool_config') {
      if (req.pool_mode != null) activePoolMode = normalizePoolMode(req.pool_mode);
      if (req.sparring_max != null) activeSparringMax = Math.max(1, Math.min(6, Math.floor(Number(req.sparring_max) || 2)));
      if (req.focus_ids !== undefined) activeFocusIndices = parseFocusIndices(req.focus_ids);
      if (req.focus_rate != null) activeFocusRate = Math.max(0, Math.min(1, Number(req.focus_rate) || 0));
      if (req.focus_max != null) activeFocusMax = Math.max(1, Math.min(6, Math.floor(Number(req.focus_max) || 2)));
      if (req.sparring_rate != null) {
        const r = Math.max(0, Math.min(1, Number(req.sparring_rate) || 0));
        envSparringRates.fill(r);
      }
      if (Array.isArray(req.env_sparring_rates)) {
        for (let i = 0; i < Math.min(NUM_ENVS, req.env_sparring_rates.length); i++) {
          envSparringRates[i] = Math.max(0, Math.min(1, Number(req.env_sparring_rates[i]) || 0));
        }
      }
      if (Array.isArray(req.env_orc1_mask)) {
        anyOrc1Active = false;
        for (let i = 0; i < Math.min(NUM_ENVS, req.env_orc1_mask.length); i++) {
          const v = req.env_orc1_mask[i] ? 1 : 0;
          envOrc1Mask[i] = v;
          if (v) anyOrc1Active = true;
        }
      }
      sendResponse({
        ok: true,
        pool_mode: activePoolMode,
        sparring_max: activeSparringMax,
        env_sparring_rates: Array.from(envSparringRates),
        focus_ids: activeFocusIndices.map(i => roster[i].id),
        focus_rate: activeFocusRate,
        focus_max: activeFocusMax,
      });
      return;
    }

    if (req.cmd === 'reset_batch') {
      const indices = req.indices ?? Array.from({length: NUM_ENVS}, (_, i) => i);
      const specs = req.teams ?? req.pairs ?? null;
      const seeds = req.seeds ?? null;
      const builds = req.builds ?? null;
      if (BINARY_MODE) {
        const bin = getResetBinBuf(indices.length);
        for (let k = 0; k < indices.length; k++) {
          const idx = indices[k];
          const st = resetOne(idx, specs?.[k] ?? null, seeds?.[k] ?? null, builds?.[k] ?? null);
          const lv0 = liveMemories[idx]?.[0] ?? null;
          const lv1 = liveMemories[idx]?.[1] ?? null;
          encodeObservationInto(st, 0, encCtx0, bin.obs0, k, lv0);
          encodeObservationInto(st, 1, encCtx1, bin.obs1, k, lv1);
          if (PRIVILEGED_OBS) {
            if (OBS_MODE === 'live') {
              encodeOracleFromLiveInto(st, 0, oracleEncCtx0, bin.obs0, bin.oracleObs0, k, lv0);
              encodeOracleFromLiveInto(st, 1, oracleEncCtx1, bin.obs1, bin.oracleObs1, k, lv1);
            } else {
              encodeObservationInto(st, 0, oracleEncCtx0, bin.oracleObs0, k, lv0);
              encodeObservationInto(st, 1, oracleEncCtx1, bin.oracleObs1, k, lv1);
            }
          }
        }
        sendResponse({ok: true, n: indices.length, has_oracle: PRIVILEGED_OBS}, bin.buf);
        return;
      }
      const obs0 = [];
      const obs1 = [];
      const oracleObs0 = PRIVILEGED_OBS ? [] : null;
      const oracleObs1 = PRIVILEGED_OBS ? [] : null;
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const st = resetOne(idx, specs?.[k] ?? null, seeds?.[k] ?? null, builds?.[k] ?? null);
        const [o0, o1] = packObs(st, idx);
        obs0.push(o0);
        obs1.push(o1);
        if (PRIVILEGED_OBS) {
          const [oo0, oo1] = packOracleObs(st, idx);
          oracleObs0.push(oo0);
          oracleObs1.push(oo1);
        }
      }
      const resetResp = {ok: true, obs0, obs1};
      if (PRIVILEGED_OBS) {
        resetResp.oracle_obs0 = oracleObs0;
        resetResp.oracle_obs1 = oracleObs1;
      }
      sendResponse(resetResp);
      return;
    }

    if (req.cmd === 'reset_hydrated') {
      const snapshots = Array.isArray(req.snapshots) ? req.snapshots : [];
      const seeds = Array.isArray(req.seeds) ? req.seeds : [];
      const side = req.side === 'enemy' ? 'enemy' : 'player';
      const n = Math.min(NUM_ENVS, snapshots.length);
      const {mod: tMod, ctx: tCtx} = await ensureTranslatorCtx();
      const hydrateOne = (idx, snap, seedVal) => {
        peakMemories[idx] = createPeakScriptMemory();
        const s = seedVal != null ? (Number(seedVal) >>> 0) : (Math.floor(nextRand() * 0x7fffffff) + 1);
        tMod.translateLiveSnapshot(snap, tCtx, {side, obsMode: OBS_MODE});
        const live = tCtx._lastLive;
        if (!live?.state) throw new Error(`reset_hydrated failed to build live state for env ${idx}`);
        const sim = tMod.hydrateSimState(live, tCtx, s);
        const baseMem = createLiveMemory(sim);
        const lvClone = tMod.cloneLiveView(live.liveView);
        liveMemories[idx] = side === 'enemy' ? [baseMem[0], lvClone] : [lvClone, baseMem[1]];
        envs[idx] = sim;
        envMeta[idx] = {seed: s, hydrated: true};
        return sim;
      };
      if (BINARY_MODE) {
        const bin = getResetBinBuf(n);
        for (let k = 0; k < n; k++) {
          const st = hydrateOne(k, snapshots[k], seeds[k] ?? null);
          const lv0 = liveMemories[k]?.[0] ?? null;
          const lv1 = liveMemories[k]?.[1] ?? null;
          encodeObservationInto(st, 0, encCtx0, bin.obs0, k, lv0);
          encodeObservationInto(st, 1, encCtx1, bin.obs1, k, lv1);
          if (PRIVILEGED_OBS) {
            if (OBS_MODE === 'live') {
              encodeOracleFromLiveInto(st, 0, oracleEncCtx0, bin.obs0, bin.oracleObs0, k, lv0);
              encodeOracleFromLiveInto(st, 1, oracleEncCtx1, bin.obs1, bin.oracleObs1, k, lv1);
            } else {
              encodeObservationInto(st, 0, oracleEncCtx0, bin.oracleObs0, k, lv0);
              encodeObservationInto(st, 1, oracleEncCtx1, bin.oracleObs1, k, lv1);
            }
          }
        }
        sendResponse({ok: true, n, has_oracle: PRIVILEGED_OBS}, bin.buf);
        return;
      }
      const obs0 = [];
      const obs1 = [];
      for (let k = 0; k < n; k++) {
        const st = hydrateOne(k, snapshots[k], seeds[k] ?? null);
        const [o0, o1] = packObs(st, k);
        obs0.push(o0);
        obs1.push(o1);
      }
      sendResponse({ok: true, obs0, obs1});
      return;
    }

    if (req.cmd === 'step_batch') {
      const actions0 = req.actions0 ?? null;
      const bot0 = req.bot0 ?? null;
      const actions1 = req.actions1 ?? null;
      const bot1 = req.bot1 ?? null;
      const labelTeacher0 = req.label_teacher0 ?? false;
      const labelTeacher1 = req.label_teacher1 ?? false;
      const daggerBeta = Number(req.dagger_beta ?? 0);
      const returnPolicies = Boolean(req.return_policies || labelTeacher0 || labelTeacher1);
      const sampleTeacherProb = Number(req.sample_teacher_prob ?? 0);
      const shaping = req.shaping ?? (TEAM_SIZE > 1 ? 0.6 : 0.3);
      const gamma = req.gamma ?? (TEAM_SIZE > 1 ? 0.995 : 0.99);
      const autoReset = req.auto_reset !== false;

      const bin = BINARY_MODE ? getStepBinBuf(NUM_ENVS, returnPolicies) : null;
      const obs0 = BINARY_MODE ? null : [];
      const obs1 = BINARY_MODE ? null : [];
      const oracleObs0 = (!BINARY_MODE && PRIVILEGED_OBS) ? [] : null;
      const oracleObs1 = (!BINARY_MODE && PRIVILEGED_OBS) ? [] : null;
      const rewards0 = BINARY_MODE ? null : [];
      const rewards1 = BINARY_MODE ? null : [];
      const dones = BINARY_MODE ? null : [];
      const outcomes = BINARY_MODE ? null : [];
      const pol0Out = (!BINARY_MODE && returnPolicies) ? [] : null;
      const pol1Out = (!BINARY_MODE && returnPolicies) ? [] : null;
      const val0Out = (!BINARY_MODE && returnPolicies) ? [] : null;
      const val1Out = (!BINARY_MODE && returnPolicies) ? [] : null;
      const act0Out = (!BINARY_MODE && returnPolicies) ? [] : null;
      const act1Out = (!BINARY_MODE && returnPolicies) ? [] : null;

      const computeTeacherDense = (st, side, depth2 = true) => {
        const res = getTeacherPolicy(st, side, data, moveById, {depth2});
        const dense = new Array(NUM_ACTIONS).fill(0);
        for (let k = 0; k < res.candidates.length; k++) {
          const c = res.candidates[k];
          if (c >= 0 && c < NUM_ACTIONS) dense[c] = res.probs[k] ?? 0;
        }
        const sum = dense.reduce((a, b) => a + b, 0);
        if (sum > 0) for (let k = 0; k < NUM_ACTIONS; k++) dense[k] /= sum;
        else dense[res.action] = 1;
        return {res, dense, val: 2 * (res.value ?? 0.5) - 1};
      };

      const resolveWithPolicy = (st, side, fixedAct, botName, envIdx, forceLabel) => {
        if (fixedAct != null) {
          if (forceLabel && sideNeedsAction(st, side)) {
            const {res, dense, val} = computeTeacherDense(st, side, true);
            const execAct = (daggerBeta > 0 && nextRand() < daggerBeta) ? res.action : fixedAct;
            return {act: execAct, pol: dense, val};
          }
          return {act: fixedAct, pol: null, val: 0};
        }
        if ((returnPolicies || forceLabel) && (botName === 'teacher' || botName === 'teacher_d1')) {
          const {res, dense, val} = computeTeacherDense(st, side, botName === 'teacher');
          let chosen = res.action;
          if (sampleTeacherProb > 0 && nextRand() < sampleTeacherProb && res.candidates.length > 1) {
            let r = nextRand();
            for (let k = 0; k < res.candidates.length; k++) {
              r -= res.probs[k] ?? 0;
              if (r <= 0) { chosen = res.candidates[k]; break; }
            }
          }
          return {act: chosen, pol: dense, val};
        }
        const act = pickBuiltInAction(st, side, botName ?? 'random', envIdx);
        if (forceLabel && sideNeedsAction(st, side)) {
          const {res, dense, val} = computeTeacherDense(st, side, true);
          const execAct = (daggerBeta > 0 && nextRand() < daggerBeta) ? res.action : act;
          return {act: execAct, pol: dense, val};
        }
        return {act, pol: null, val: 0};
      };

      for (let i = 0; i < NUM_ENVS; i++) {
        let st = envs[i];
        if (!st || (st.result && autoReset)) st = resetOne(i);
        if (st.result && !autoReset) {
          if (BINARY_MODE) {
            const lv0 = liveMemories[i]?.[0] ?? null;
            const lv1 = liveMemories[i]?.[1] ?? null;
            encodeObservationInto(st, 0, encCtx0, bin.obs0, i, lv0);
            encodeObservationInto(st, 1, encCtx1, bin.obs1, i, lv1);
            if (PRIVILEGED_OBS) {
              if (OBS_MODE === 'live') {
                encodeOracleFromLiveInto(st, 0, oracleEncCtx0, bin.obs0, bin.oracleObs0, i, lv0);
                encodeOracleFromLiveInto(st, 1, oracleEncCtx1, bin.obs1, bin.oracleObs1, i, lv1);
              } else {
                encodeObservationInto(st, 0, oracleEncCtx0, bin.oracleObs0, i, lv0);
                encodeObservationInto(st, 1, oracleEncCtx1, bin.oracleObs1, i, lv1);
              }
            }
            bin.rewards0[i] = 0;
            bin.rewards1[i] = 0;
            bin.dones[i] = 1;
            bin.outcomes[i] = encodeOutcomeCode(st.result);
            if (returnPolicies) {
              bin.hasPol0[i] = 0;
              bin.hasPol1[i] = 0;
              bin.val0[i] = 0;
              bin.val1[i] = 0;
              bin.act0[i] = 5;
              bin.act1[i] = 5;
            }
          } else {
            const [o0, o1] = packObs(st, i);
            obs0.push(o0);
            obs1.push(o1);
            if (PRIVILEGED_OBS) {
              const [oo0, oo1] = packOracleObs(st, i);
              oracleObs0.push(oo0);
              oracleObs1.push(oo1);
            }
            rewards0.push(0);
            rewards1.push(0);
            dones.push(true);
            outcomes.push(st.result);
            if (returnPolicies) {
              pol0Out.push(null);
              pol1Out.push(null);
              val0Out.push(0);
              val1Out.push(0);
              act0Out.push(5);
              act1Out.push(5);
            }
          }
          continue;
        }
        const b0 = Array.isArray(bot0) ? bot0[i] : (bot0 ?? 'random');
        const b1 = Array.isArray(bot1) ? bot1[i] : (bot1 ?? 'random');
        const lbl0 = Array.isArray(labelTeacher0) ? Boolean(labelTeacher0[i]) : Boolean(labelTeacher0);
        const lbl1 = Array.isArray(labelTeacher1) ? Boolean(labelTeacher1[i]) : Boolean(labelTeacher1);
        const r0Dec = resolveWithPolicy(st, 0, actions0 ? actions0[i] : null, b0, i, lbl0);
        const r1Dec = resolveWithPolicy(st, 1, actions1 ? actions1[i] : null, b1, i, lbl1);
        const a0 = r0Dec.act;
        const a1 = r1Dec.act;
        if (returnPolicies) {
          if (BINARY_MODE) {
            const pBase = i * NUM_ACTIONS;
            if (r0Dec.pol) {
              bin.hasPol0[i] = 1;
              for (let k = 0; k < NUM_ACTIONS; k++) bin.pol0[pBase + k] = r0Dec.pol[k];
            } else {
              bin.hasPol0[i] = 0;
            }
            if (r1Dec.pol) {
              bin.hasPol1[i] = 1;
              for (let k = 0; k < NUM_ACTIONS; k++) bin.pol1[pBase + k] = r1Dec.pol[k];
            } else {
              bin.hasPol1[i] = 0;
            }
            bin.val0[i] = r0Dec.val;
            bin.val1[i] = r1Dec.val;
            bin.act0[i] = a0;
            bin.act1[i] = a1;
          } else {
            pol0Out.push(r0Dec.pol);
            pol1Out.push(r1Dec.pol);
            val0Out.push(r0Dec.val);
            val1Out.push(r1Dec.val);
            act0Out.push(a0);
            act1Out.push(a1);
          }
        }

        const phiBefore = shaping !== 0 ? computePotentialA(st) : 0;

        const eng0 = actionIndexToEngine(st, 0, a0);
        const eng1 = actionIndexToEngine(st, 1, a1);
        const preSnap = capturePreStepSnapshot(st, [eng0, eng1], data, moveById);
        const next = stepBattle(st, [eng0, eng1], data, inPlaceClone, {silent: true});

        if (LEAD_1V1 && TEAM_SIZE > 1 && !next.result) {
          const alive0 = teamAliveCount(next, 0);
          const alive1 = teamAliveCount(next, 1);
          if (alive0 < TEAM_SIZE || alive1 < TEAM_SIZE) {
            next.result = alive0 > alive1 ? 'A' : (alive1 > alive0 ? 'B' : 'draw');
          }
        }

        const done = Boolean(next.result);
        const outcome = next.result ?? null;
        const phiAfter = (shaping !== 0 && !done) ? computePotentialA(next) : 0;
        let r0 = shaping !== 0 ? shaping * (gamma * phiAfter - phiBefore) : 0;
        if (done) {
          if (outcome === 'A') r0 += 1.0;
          else if (outcome === 'B') r0 -= 1.0;
          // outcome === 'draw' (equal alive count at 49-round timeout or mutual KO): strictly 0.0 terminal reward
        }
        const r1 = -r0;

        let finalState = next;
        if (done && autoReset) {
          finalState = resetOne(i);
        } else {
          envs[i] = next;
          if (preSnap && liveMemories[i]) commitPostStepMemory(liveMemories[i], preSnap, next);
        }
        if (BINARY_MODE) {
          const lv0 = liveMemories[i]?.[0] ?? null;
          const lv1 = liveMemories[i]?.[1] ?? null;
          encodeObservationInto(finalState, 0, encCtx0, bin.obs0, i, lv0);
          encodeObservationInto(finalState, 1, encCtx1, bin.obs1, i, lv1);
          if (PRIVILEGED_OBS) {
            if (OBS_MODE === 'live') {
              encodeOracleFromLiveInto(finalState, 0, oracleEncCtx0, bin.obs0, bin.oracleObs0, i, lv0);
              if (envOrc1Mask[i]) encodeOracleFromLiveInto(finalState, 1, oracleEncCtx1, bin.obs1, bin.oracleObs1, i, lv1);
            } else {
              encodeObservationInto(finalState, 0, oracleEncCtx0, bin.oracleObs0, i, lv0);
              if (envOrc1Mask[i]) encodeObservationInto(finalState, 1, oracleEncCtx1, bin.oracleObs1, i, lv1);
            }
          }
          bin.rewards0[i] = r0;
          bin.rewards1[i] = r1;
          bin.dones[i] = done ? 1 : 0;
          bin.outcomes[i] = encodeOutcomeCode(outcome);
        } else {
          const [o0, o1] = packObs(finalState, i);
          obs0.push(o0);
          obs1.push(o1);
          if (PRIVILEGED_OBS) {
            const [oo0, oo1] = packOracleObs(finalState, i);
            oracleObs0.push(oo0);
            oracleObs1.push(oo1);
          }
          rewards0.push(r0);
          rewards1.push(r1);
          dones.push(done);
          outcomes.push(outcome);
        }
      }

      if (BINARY_MODE) {
        const sendOrc1 = PRIVILEGED_OBS && anyOrc1Active;
        const outBuf = (PRIVILEGED_OBS && !sendOrc1 && bin.noOrc1Bytes) ? bin.buf.subarray(0, bin.noOrc1Bytes) : bin.buf;
        sendResponse({ok: true, n: NUM_ENVS, has_pol: returnPolicies, has_oracle: PRIVILEGED_OBS, has_orc1: sendOrc1}, outBuf);
        return;
      }
      const resp = {ok: true, obs0, obs1, rewards0, rewards1, dones, outcomes};
      if (PRIVILEGED_OBS) {
        resp.oracle_obs0 = oracleObs0;
        resp.oracle_obs1 = oracleObs1;
      }
      if (returnPolicies) {
        resp.pol0 = pol0Out;
        resp.pol1 = pol1Out;
        resp.val0 = val0Out;
        resp.val1 = val1Out;
        resp.act0 = act0Out;
        resp.act1 = act1Out;
      }
      sendResponse(resp);
      return;
    }

    if (req.cmd === 'strategy_action') {
      const idx = req.env_idx ?? 0;
      const side = req.side ?? 1;
      const st = envs[idx];
      if (!st || st.result) {
        sendResponse({ok: true, action: 5});
        return;
      }
      if (st.phase === 'switch') {
        sendResponse({ok: true, action: pickBuiltInAction(st, side, 'greedy')});
        return;
      }
      const res = await analyzeStrategy(st, data, {
        samples: req.samples ?? 1,
        iterations: req.iterations ?? 1200,
        seed: (envMeta[idx]?.seed ?? 1) + st.round * 31,
        approximate: true,
      });
      const sideActions = res.actions[side] || [];
      const sideProbs = res.policies[side] || [];
      let bestPos = 0;
      for (let k = 1; k < sideProbs.length; k++) {
        if ((sideProbs[k] ?? 0) > (sideProbs[bestPos] ?? 0)) bestPos = k;
      }
      const f = st.fighters[side];
      const regSlots = f.moves.filter(m => !m.fifth);
      const fifthSlot = f.moves.find(m => m.fifth);
      let actionIdx = 5;
      const act = sideActions[bestPos];
      if (act && typeof act === 'object' && act.item === 'hp') actionIdx = 5;
      else if (act && typeof act === 'object' && act.item === 'pp') actionIdx = 6;
      else if (fifthSlot && act === fifthSlot.id) actionIdx = 4;
      else {
        const pos = regSlots.findIndex(m => m.id === act);
        if (pos >= 0) actionIdx = pos;
      }
      sendResponse({ok: true, action: actionIdx});
      return;
    }

    if (req.cmd === 'describe_env') {
      const idx = req.env_idx ?? 0;
      const st = envs[idx];
      if (!st) {
        sendResponse({ok: false, error: 'env not initialized'});
        return;
      }
      const describeFighter = (f, team = null, act = 0) => {
        const reg = f.moves.filter(m => !m.fifth);
        const fifth = f.moves.find(m => m.fifth);
        const labels = [];
        for (let i = 0; i < 4; i++) labels.push(reg[i] ? (moveById.get(reg[i].id)?.Name ?? String(reg[i].id)) : '-');
        labels.push(fifth ? `[第五] ${moveById.get(fifth.id)?.Name ?? fifth.id}` : '-');
        labels.push('体力药 (+250HP)');
        labels.push('PP药 (+20PP)');
        if (team && team.length > 1) {
          for (let k = 0; k < team.length; k++) labels.push(`[换宠${k + 1}] ${team[k].name}`);
        }
        return {
          name: f.name, monsterId: f.monsterId, hp: f.hp, maxHp: f.maxHp,
          active: act,
          team: team ? team.map((m, k) => ({slot: k, name: m.name, monsterId: m.monsterId, hp: m.hp, maxHp: m.maxHp})) : null,
          actionLabels: labels,
        };
      };
      sendResponse({
        ok: true,
        round: st.round,
        phase: st.phase ?? 'battle',
        pendingSwitch: st.pendingSwitch ?? [false, false],
        result: st.result,
        fighters: [
          describeFighter(st.fighters[0], st.teams?.[0] ?? null, st.active?.[0] ?? 0),
          describeFighter(st.fighters[1], st.teams?.[1] ?? null, st.active?.[1] ?? 0),
        ],
      });
      return;
    }

    if (req.cmd === 'search_start') {
      const idx = req.env_idx ?? 0;
      const side = req.side ?? 0;
      const st = envs[idx];
      if (!st || st.result || !sideNeedsAction(st, side)) {
        sendResponse({
          ok: true,
          session_id: null,
          done: true,
          result: {applied: false, skipped_reason: !st ? 'uninitialized' : (st.result ? 'terminal' : 'no_action_needed')},
        });
        return;
      }
      const sid = nextSearchSessionId++;
      const lv = liveMemories[idx]?.[side] ?? null;
      const useBinaryWave = BINARY_MODE && req.binary_obs !== false;
      const session = createSearchSession(st, lv, side, searchCtx, {
        ...(req.options || {}),
        obsMode: OBS_MODE,
        encCtx: side === 0 ? encCtx0 : encCtx1,
        binaryWave: useBinaryWave,
        packedObs: useBinaryWave,
        stateIsHydrated: true,
        strictLiveFow: req.options?.strictLiveFow ?? (OBS_MODE === 'live'),
        rootProbsSelf: req.root_probs_self ?? null,
        rootVal: req.root_val ?? null,
        seed: ((envMeta[idx]?.seed ?? 1) * 131 + (st.round ?? 0) * 977 + side * 31 + 20261212) >>> 0,
      });
      const out = session.start();
      if (!out.done) activeSearchSessions.set(sid, session);
      sendSearchOut(sid, out, req);
      return;
    }

    if (req.cmd === 'search_step') {
      const sid = req.session_id;
      const session = activeSearchSessions.get(sid);
      if (!session) {
        sendResponse({ok: false, error: `unknown search session_id: ${sid}`});
        return;
      }
      const out = session.advance({probs: req.probs || [], values: req.values || []});
      if (out.done) activeSearchSessions.delete(sid);
      sendSearchOut(sid, out, req);
      return;
    }

    if (req.cmd === 'search_cancel') {
      if (req.session_id != null) {
        activeSearchSessions.get(req.session_id)?.cancel?.();
        activeSearchSessions.delete(req.session_id);
      } else {
        for (const sess of activeSearchSessions.values()) sess?.cancel?.();
        activeSearchSessions.clear();
      }
      sendResponse({ok: true});
      return;
    }

    sendResponse({ok: false, error: `unknown cmd: ${req.cmd}`});
  } catch (e) {
    sendResponse({ok: false, error: String(e?.stack || e)});
  }
});
