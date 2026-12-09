// Builds standardized full-build battle fighter configs from READY entries in simulator/meta-top20.json.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadData, defaultDataRoot} from '../simulator/data.mjs';
import {support, skillPools} from '../simulator/engine.mjs';
import {soulOptions} from '../simulator/souls/catalog.mjs';
import {allowedArchetypesFor, buildPeakFighterConfig} from './builds.mjs';

const META_PATH = fileURLToPath(new URL('../simulator/meta-top20.json', import.meta.url));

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
  const lim = RULE_MODES[ruleMode] ?? RULE_MODES.sports;
  let c2 = 0, c3 = 0;
  for (const e of entries) {
    if (e?.limit === '限2') c2++;
    else if (e?.limit === '限3') c3++;
  }
  return c2 <= lim.maxLimit2 && c3 <= lim.maxLimit3;
}

export function sampleLegalTeamIndices(
  roster,
  teamSize,
  {ruleMode = 'sports', rand = Math.random, exclusiveGroups = EXCLUSIVE_GROUPS} = {},
) {
  const lim = RULE_MODES[ruleMode] ?? RULE_MODES.sports;
  const pool = Array.from({length: roster.length}, (_, i) => i);
  const out = [];
  const selected = [];
  let c2 = 0, c3 = 0;
  for (let i = 0; i < teamSize; i++) {
    const noConflictPool = pool.filter(idx => !conflictsWithSelection(roster[idx], selected, exclusiveGroups));
    const eligible = noConflictPool.filter(idx => {
      const l = roster[idx].limit;
      if (l === '限2' && c2 >= lim.maxLimit2) return false;
      if (l === '限3' && c3 >= lim.maxLimit3) return false;
      return true;
    });
    const src = eligible.length ? eligible : (noConflictPool.length ? noConflictPool : pool);
    if (src.length === 0) {
      const fallback = roster.findIndex(r => !conflictsWithSelection(r, selected, exclusiveGroups));
      const pick = fallback >= 0 ? fallback : Math.floor(rand() * roster.length);
      out.push(pick);
      selected.push(roster[pick]);
    } else {
      const pick = src[Math.floor(rand() * src.length)];
      pool.splice(pool.indexOf(pick), 1);
      if (roster[pick].limit === '限2') c2++;
      else if (roster[pick].limit === '限3') c3++;
      out.push(pick);
      selected.push(roster[pick]);
    }
  }
  return out;
}

export function loadReadyRoster(data = null) {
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

    const moveIds = pickFullBuildMoves(mon, entry, resolvedData);
    if (moveIds.length < 4) continue;
    const allSupported = moveIds.every(id => {
      const mv = moveById.get(id);
      return mv && support(mv, resolvedData).ok;
    });
    if (!allSupported) continue;

    const baseEntry = {
      rank: entry.rank,
      id: entry.id,
      name: mon.DefName,
      limit: entry.limit ?? null,
      tier: entry.tier ?? null,
      exclusiveGroup: entry.exclusiveGroup ?? null,
      ...(entry.isAdv != null ? {isAdv: entry.isAdv} : {}),
      soulId: soul.id,
      soulMode: soul.support,
      moveIds,
      archetypes: allowedArchetypesFor(entry.id),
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

  return {
    data: resolvedData,
    roster,
    monsterVocab,
    moveVocab,
    exclusiveGroups,
  };
}
