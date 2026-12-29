// Builds standardized full-build battle fighter configs from READY entries in simulator/meta-top20.json.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadData, defaultDataRoot} from '../simulator/data.mjs';
import {support, skillPools} from '../simulator/engine.mjs';
import {soulOptions} from '../simulator/souls/catalog.mjs';
import {
  allowedArchetypesFor,
  buildPeakFighterConfig,
  defaultOrAllowedArchetypeFor,
  fixedResistanceFor,
  forbiddenPrimaryResFor,
  forbiddenSecondaryResFor,
  isBuildLocked,
} from './builds.mjs';

const META_PATH = fileURLToPath(new URL('../simulator/meta-top20.json', import.meta.url));
export const DEFAULT_WILD_POOL_PATH = fileURLToPath(new URL('../simulator/wild-pool.json', import.meta.url));
const SPIRIT_LOADOUTS_PATH = fileURLToPath(new URL('../simulator/spirit-loadouts.json', import.meta.url));
let _cachedSpiritLoadouts = null;

function loadoutSpirits() {
  if (_cachedSpiritLoadouts === null) {
    _cachedSpiritLoadouts = JSON.parse(fs.readFileSync(SPIRIT_LOADOUTS_PATH, 'utf8')).spirits ?? {};
  }
  return _cachedSpiritLoadouts;
}

function loadoutMovesFor(entry, moveById) {
  const loadout = loadoutSpirits()[String(entry.id)];
  const ids = loadout?.moves ? [...(loadout.moves.regular || []), loadout.moves.fifth] : null;
  if (!Array.isArray(ids) || ![4, 5].includes(ids.length)) return null;
  const nums = ids.map(Number);
  if (nums.some((id) => !Number.isFinite(id) || !moveById.has(id))) return null;
  return nums;
}

/**
 * Pick 4 regular + 1 fifth move for a READY meta monster.
 * Uses explicit peak coreMoveIds from meta-top20.json first, prioritizing its highest-priority/latest moves.
 */
function pickFullBuildMoves(monster, entry, data) {
  const pools = skillPools(monster);
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const preferred = (entry.coreMoveIds ?? []).filter(id => moveById.has(id));
  const regPreferred = preferred.filter(id => pools.regular.includes(id));
  const fifthPreferred = preferred.filter(id => pools.fifth.includes(id));

  const regular = [];
  for (const id of [...regPreferred, ...pools.regular.slice().reverse()]) {
    if (!regular.includes(id) && pools.regular.includes(id)) regular.push(id);
    if (regular.length === 4) break;
  }
  const fifth = fifthPreferred[0] ?? pools.fifth.at(-1) ?? null;
  return fifth != null ? [...regular, fifth] : regular;
}

export const RULE_MODES = {
  sports: {maxLimit2: 2, maxLimit3: 3},
  wild: {maxLimit2: 99, maxLimit3: 99},
};

export const ROSTER_ROLES = Object.freeze({
  CORE: 'core',
  SPARRING: 'sparring',
});

export const POOL_MODES = Object.freeze({
  CORE: 'core',
  CORE_VS_SPARRING: 'core_vs_sparring',
  ALL: 'all',
});

export function normalizeRosterRole(role) {
  return String(role || '').toLowerCase() === ROSTER_ROLES.SPARRING
    ? ROSTER_ROLES.SPARRING
    : ROSTER_ROLES.CORE;
}

/**
 * Load an optional independent core/sparring role & seasonal rule override file (e.g. `simulator/wild-pool.json`).
 * Supported schemas:
 *   - `{ "core": [4186, 5000], "sparring": [3407], "defaultRole": "sparring" }`
 *   - `{ "roles": { "4186": "core", "3407": "sparring" }, "buildLock": { "4186": false } }`
 *   - Seasonal rule overrides: `{ "ban": [4950], "unban": [3311], "limit2": [4971], "limit3": [4258], "limits": { "3311": "限2" } }`
 */
export function loadPoolRoleOverrides(poolFile = null, ruleMode = 'sports') {
  const candidate = poolFile
    ? String(poolFile)
    : (ruleMode === 'wild' && fs.existsSync(DEFAULT_WILD_POOL_PATH) ? DEFAULT_WILD_POOL_PATH : null);
  if (!candidate) return null;
  if (!fs.existsSync(candidate)) {
    throw new Error(`poolFile not found: ${candidate}`);
  }
  const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
  const roleById = new Map();
  const buildLockById = new Map();
  const limitById = new Map();
  if (Array.isArray(raw?.core)) {
    for (const id of raw.core) roleById.set(Number(id), ROSTER_ROLES.CORE);
  }
  if (Array.isArray(raw?.sparring)) {
    for (const id of raw.sparring) roleById.set(Number(id), ROSTER_ROLES.SPARRING);
  }
  if (raw?.roles && typeof raw.roles === 'object') {
    for (const [k, v] of Object.entries(raw.roles)) {
      roleById.set(Number(k), normalizeRosterRole(v));
    }
  }
  if (raw?.buildLock && typeof raw.buildLock === 'object') {
    for (const [k, v] of Object.entries(raw.buildLock)) {
      if (v === true || v === false) buildLockById.set(Number(k), v);
    }
  }
  if (Array.isArray(raw?.unban)) {
    for (const id of raw.unban) limitById.set(Number(id), null);
  }
  if (Array.isArray(raw?.limit3)) {
    for (const id of raw.limit3) limitById.set(Number(id), '限3');
  }
  if (Array.isArray(raw?.limit2)) {
    for (const id of raw.limit2) limitById.set(Number(id), '限2');
  }
  if (Array.isArray(raw?.ban)) {
    for (const id of raw.ban) limitById.set(Number(id), 'ban');
  }
  if (raw?.limits && typeof raw.limits === 'object') {
    for (const [k, v] of Object.entries(raw.limits)) {
      const norm = v == null || v === '' || v === 'none' || v === 'unban' ? null : String(v);
      limitById.set(Number(k), norm);
    }
  }
  const defaultRole = raw?.defaultRole != null ? normalizeRosterRole(raw.defaultRole) : null;
  return {path: candidate, roleById, buildLockById, limitById, defaultRole};
}

export function resolveRosterRoleForMode(entry, ruleMode = 'sports', poolOverrides = null) {
  const id = Number(entry?.id);
  if (poolOverrides) {
    if (poolOverrides.roleById.has(id)) return poolOverrides.roleById.get(id);
    if (poolOverrides.defaultRole != null) return poolOverrides.defaultRole;
  }
  if (ruleMode === 'wild' && entry?.wildRole != null && entry.wildRole !== '') {
    return normalizeRosterRole(entry.wildRole);
  }
  return normalizeRosterRole(entry?.role);
}

export function resolveBuildLockForMode(entry, ruleMode = 'sports', poolOverrides = null) {
  const id = Number(entry?.id);
  if (poolOverrides && poolOverrides.buildLockById.has(id)) {
    return poolOverrides.buildLockById.get(id);
  }
  if (ruleMode === 'wild' && (entry?.wildBuildLock === true || entry?.wildBuildLock === false)) {
    return entry.wildBuildLock;
  }
  if (entry?.buildLock === true) return true;
  if (entry?.buildLock === false) return false;
  return undefined;
}

export function normalizePoolMode(mode) {
  const m = String(mode || '').toLowerCase();
  if (m === POOL_MODES.CORE || m === POOL_MODES.ALL || m === POOL_MODES.CORE_VS_SPARRING) {
    return m;
  }
  return POOL_MODES.CORE_VS_SPARRING;
}

/** Forms sharing a backpack slot that cannot coexist in the same bag or battle team (e.g. 3311 & 13311 SP). */
export const EXCLUSIVE_GROUPS = Object.freeze([
  Object.freeze([3311, 13311]),
]);

function entryMonsterId(entry) {
  const id = entry?.id ?? entry?.monsterId ?? null;
  return id == null ? null : Number(id);
}

function exclusiveKeyFor(entry, exclusiveGroups = EXCLUSIVE_GROUPS) {
  if (!entry) return null;
  if (entry.exclusiveGroup != null && entry.exclusiveGroup !== '') {
    return `group:${entry.exclusiveGroup}`;
  }
  const id = entryMonsterId(entry);
  if (id == null) return null;
  for (let i = 0; i < exclusiveGroups.length; i++) {
    if (exclusiveGroups[i].includes(id)) return `ids:${i}`;
  }
  return null;
}

export function hasExclusiveConflict(entries, exclusiveGroups = EXCLUSIVE_GROUPS) {
  const seenIds = new Set();
  const seenGroups = new Set();
  for (const e of entries) {
    if (!e) continue;
    const id = entryMonsterId(e);
    if (id != null) {
      if (seenIds.has(id)) return true;
      seenIds.add(id);
    }
    const key = exclusiveKeyFor(e, exclusiveGroups);
    if (key != null) {
      if (seenGroups.has(key)) return true;
      seenGroups.add(key);
    }
  }
  return false;
}

export function conflictsWithSelection(candidate, selectedEntries, exclusiveGroups = EXCLUSIVE_GROUPS) {
  if (!candidate) return false;
  const candId = entryMonsterId(candidate);
  const candKey = exclusiveKeyFor(candidate, exclusiveGroups);
  for (const e of selectedEntries) {
    if (!e) continue;
    const eid = entryMonsterId(e);
    if (candId != null && eid != null && candId === eid) return true;
    if (candKey != null && exclusiveKeyFor(e, exclusiveGroups) === candKey) return true;
  }
  return false;
}

export function isLegalSelection(entries, ruleMode = 'sports', exclusiveGroups = EXCLUSIVE_GROUPS) {
  if (hasExclusiveConflict(entries, exclusiveGroups)) return false;
  const isSports = ruleMode === 'sports';
  const lim = RULE_MODES[ruleMode] ?? RULE_MODES.sports;
  let c2 = 0, c3 = 0;
  for (const e of entries) {
    if (isSports && e?.limit === 'ban') return false;
    if (e?.limit === '限2') c2++;
    else if (e?.limit === '限3') c3++;
  }
  return c2 <= lim.maxLimit2 && c3 <= lim.maxLimit3;
}

export function sampleLegalTeamIndices(
  roster,
  teamSize,
  {
    ruleMode = 'sports',
    rand = Math.random,
    exclusiveGroups = EXCLUSIVE_GROUPS,
    allowedIndices = null,
    sparringIndices = null,
    sparringRate = 0,
    sparringMaxPerTeam = 2,
    focusIndices = null,
    focusRate = 0,
    focusMaxPerTeam = 2,
  } = {},
) {
  const isSports = ruleMode === 'sports';
  const lim = RULE_MODES[ruleMode] ?? RULE_MODES.sports;
  const isAllowedInMode = (i) => i >= 0 && i < roster.length && (!isSports || roster[i]?.limit !== 'ban');
  const basePool = Array.isArray(allowedIndices) && allowedIndices.length
    ? allowedIndices.filter(isAllowedInMode)
    : Array.from({length: roster.length}, (_, i) => i).filter(isAllowedInMode);
  const sparPool = Array.isArray(sparringIndices) && sparringIndices.length
    ? sparringIndices.filter(isAllowedInMode)
    : [];
  const focusPool = Array.isArray(focusIndices) && focusIndices.length
    ? focusIndices.filter(isAllowedInMode)
    : [];

  const out = [];
  const selected = [];
  let c2 = 0, c3 = 0;

  const pickOneFrom = (poolArr) => {
    const noConflictPool = poolArr.filter(idx => !conflictsWithSelection(roster[idx], selected, exclusiveGroups));
    const eligible = noConflictPool.filter(idx => {
      const l = roster[idx].limit;
      if (l === '限2' && c2 >= lim.maxLimit2) return false;
      if (l === '限3' && c3 >= lim.maxLimit3) return false;
      return true;
    });
    const src = eligible.length ? eligible : (noConflictPool.length ? noConflictPool : poolArr);
    if (!src.length) return null;
    const pick = src[Math.floor(rand() * src.length)];
    const pos = poolArr.indexOf(pick);
    if (pos >= 0) poolArr.splice(pos, 1);
    if (roster[pick].limit === '限2') c2++;
    else if (roster[pick].limit === '限3') c3++;
    out.push(pick);
    selected.push(roster[pick]);
    return pick;
  };

  // Optional 6v6 focus-spirit warmup injection (e.g. newly added or newly unbanned spirits):
  // with probability `focusRate`, seed 1..focusMaxPerTeam focus pets first (respecting 限2/限3 & exclusives).
  const fRate = Math.max(0, Math.min(1, Number(focusRate) || 0));
  let injectedAny = false;
  if (fRate > 0 && focusPool.length > 0 && rand() < fRate) {
    const maxFocus = Math.max(1, Math.min(Number(focusMaxPerTeam) || 1, focusPool.length, teamSize));
    const nFocus = 1 + Math.floor(rand() * maxFocus);
    const localFocus = [...focusPool];
    for (let f = 0; f < nFocus && out.length < teamSize && localFocus.length > 0; f++) {
      if (pickOneFrom(localFocus) != null) injectedAny = true;
    }
  }

  // Optional opponent-side sparring injection: with probability `sparringRate`, seed 1..K sparring pets first.
  const rate = Math.max(0, Math.min(1, Number(sparringRate) || 0));
  if (rate > 0 && sparPool.length > 0 && rand() < rate) {
    const maxSpar = Math.max(1, Math.min(Number(sparringMaxPerTeam) || 1, sparPool.length, teamSize - out.length));
    const nSpar = maxSpar > 0 ? (1 + Math.floor(rand() * maxSpar)) : 0;
    const chosenFocus = new Set(out);
    const localSpar = sparPool.filter(idx => !chosenFocus.has(idx));
    for (let s = 0; s < nSpar && out.length < teamSize && localSpar.length > 0; s++) {
      if (pickOneFrom(localSpar) != null) injectedAny = true;
    }
  }

  const chosenSet = new Set(out);
  const pool = basePool.filter(idx => !chosenSet.has(idx));
  while (out.length < teamSize) {
    const picked = pickOneFrom(pool);
    if (picked == null) {
      const fallback = roster.findIndex((r, idx) => isAllowedInMode(idx) && !conflictsWithSelection(r, selected, exclusiveGroups));
      const pick = fallback >= 0 ? fallback : Math.floor(rand() * roster.length);
      if (roster[pick].limit === '限2') c2++;
      else if (roster[pick].limit === '限3') c3++;
      out.push(pick);
      selected.push(roster[pick]);
    }
  }

  // Shuffle so injected focus/sparring monsters appear equally across lead (slot 0) and bench slots.
  if (out.length > 1 && injectedAny) {
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
  }
  return out;
}

/**
 * Sample a (teamA, teamB) matchup respecting the configured Core/Sparring pool split:
 *   - 'core': both Side A and Side B sample strictly from coreIndices
 *   - 'core_vs_sparring': Side A strictly coreIndices; Side B injects sparringIndices at `sparringRate`
 *   - 'all': both sides sample uniformly from the full READY roster
 * Optional `focusIndices` + `focusRate` symmetrically oversamples newly added/unbanned spirits on BOTH sides.
 */
export function sampleMatchupTeams(
  roster,
  teamSize,
  {
    coreIndices = null,
    sparringIndices = null,
    poolMode = POOL_MODES.CORE_VS_SPARRING,
    sparringRate = 0,
    sparringMaxPerTeam = 2,
    focusIndices = null,
    focusRate = 0,
    focusMaxPerTeam = 2,
    ruleMode = 'sports',
    rand = Math.random,
    exclusiveGroups = EXCLUSIVE_GROUPS,
  } = {},
) {
  const mode = normalizePoolMode(poolMode);
  const allIdx = Array.from({length: roster.length}, (_, i) => i);
  const core = Array.isArray(coreIndices) && coreIndices.length ? coreIndices : allIdx;
  const spar = Array.isArray(sparringIndices) ? sparringIndices : [];
  const focusOpts = {focusIndices, focusRate, focusMaxPerTeam};

  if (mode === POOL_MODES.ALL) {
    return [
      sampleLegalTeamIndices(roster, teamSize, {ruleMode, rand, exclusiveGroups, allowedIndices: allIdx, ...focusOpts}),
      sampleLegalTeamIndices(roster, teamSize, {ruleMode, rand, exclusiveGroups, allowedIndices: allIdx, ...focusOpts}),
    ];
  }
  const teamA = sampleLegalTeamIndices(roster, teamSize, {
    ruleMode,
    rand,
    exclusiveGroups,
    allowedIndices: core,
    ...focusOpts,
  });
  const effRate = mode === POOL_MODES.CORE_VS_SPARRING ? Math.max(0, Math.min(1, Number(sparringRate) || 0)) : 0;
  const teamB = sampleLegalTeamIndices(roster, teamSize, {
    ruleMode,
    rand,
    exclusiveGroups,
    allowedIndices: core,
    sparringIndices: spar,
    sparringRate: effRate,
    sparringMaxPerTeam,
    ...focusOpts,
  });
  return [teamA, teamB];
}

export function loadReadyRoster(data = null, options = {}) {
  const ruleMode = RULE_MODES[options?.ruleMode] ? options.ruleMode : 'sports';
  const poolOverrides = loadPoolRoleOverrides(options?.poolFile ?? null, ruleMode);
  const resolvedData = data ?? loadData({dataRoot: defaultDataRoot()});
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
  const exclusiveGroups = Array.isArray(meta.exclusiveGroups) && meta.exclusiveGroups.length
    ? meta.exclusiveGroups.map(g => g.map(Number))
    : EXCLUSIVE_GROUPS.map(g => [...g]);
  const monById = new Map(resolvedData.monsters.map(m => [m.ID, m]));
  const moveById = new Map(resolvedData.moves.map(m => [m.ID, m]));

  const roster = [];
  const moveIdSet = new Set();
  const monsterIdList = [];

  for (const entry of meta.monsters) {
    const mon = monById.get(entry.id);
    if (!mon) continue;
    const soul = soulOptions(resolvedData, entry.id).find(s => s.id === entry.soulId);
    if (!soul || !['complete', 'model'].includes(soul.support)) continue;

    const moveIds = loadoutMovesFor(entry, moveById) ?? pickFullBuildMoves(mon, entry, resolvedData);
    if (moveIds.length < 4) continue;
    const allSupported = moveIds.every(id => {
      const mv = moveById.get(id);
      return mv && support(mv, resolvedData).ok;
    });
    if (!allSupported) continue;

    const role = resolveRosterRoleForMode(entry, ruleMode, poolOverrides);
    const buildLock = resolveBuildLockForMode(entry, ruleMode, poolOverrides);
    const limit = poolOverrides?.limitById?.has(Number(entry.id))
      ? poolOverrides.limitById.get(Number(entry.id))
      : (entry.limit ?? null);
    const roleSpec = {role, ...(buildLock !== undefined ? {buildLock} : {})};
    const defaultArchetype = defaultOrAllowedArchetypeFor(entry.id, roleSpec);
    const baseEntry = {
      rank: entry.rank,
      id: entry.id,
      name: mon.DefName,
      limit,
      tier: entry.tier ?? null,
      role,
      ...(buildLock !== undefined ? {buildLock} : {}),
      trainableBuild: !isBuildLocked(roleSpec),
      exclusiveGroup: entry.exclusiveGroup ?? null,
      ...(entry.isAdv != null ? {isAdv: entry.isAdv} : {}),
      soulId: soul.id,
      soulMode: soul.support,
      moveIds,
      defaultArchetype,
      archetypes: allowedArchetypesFor(entry.id, roleSpec),
      fixedResistance: fixedResistanceFor(entry.id, roleSpec),
      forbiddenPrimaryRes: forbiddenPrimaryResFor(entry.id),
      forbiddenSecondaryRes: forbiddenSecondaryResFor(entry.id),
      monster: mon,
    };
    const fighterConfig = buildPeakFighterConfig(baseEntry, mon);
    roster.push({
      ...baseEntry,
      stats: fighterConfig.stats,
      config: fighterConfig,
    });
    monsterIdList.push(entry.id);
    for (const id of moveIds) moveIdSet.add(id);
  }

  // Deterministic dense vocabularies for Entity Transformer ID embeddings (0 reserved for unknown/padding).
  const monsterVocab = new Map(monsterIdList.map((id, i) => [id, i + 1]));
  const moveVocab = new Map([...moveIdSet].sort((a, b) => a - b).map((id, i) => [id, i + 1]));

  const coreIndices = [];
  const sparringIndices = [];
  for (let i = 0; i < roster.length; i++) {
    if (roster[i].role === ROSTER_ROLES.SPARRING) sparringIndices.push(i);
    else coreIndices.push(i);
  }

  return {
    data: resolvedData,
    ruleMode,
    poolFile: poolOverrides?.path ?? null,
    roster,
    coreIndices,
    sparringIndices,
    monsterVocab,
    moveVocab,
    exclusiveGroups,
  };
}
