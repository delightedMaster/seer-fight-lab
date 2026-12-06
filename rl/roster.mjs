// Builds standardized full-build battle fighter configs from READY entries in simulator/meta-top20.json.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadData, defaultDataRoot} from '../simulator/data.mjs';
import {support, skillPools} from '../simulator/engine.mjs';
import {soulOptions} from '../simulator/souls/catalog.mjs';
import {buildPeakFighterConfig} from './builds.mjs';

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

export function isLegalSelection(entries, ruleMode = 'sports') {
  const lim = RULE_MODES[ruleMode] ?? RULE_MODES.sports;
  let c2 = 0, c3 = 0;
  for (const e of entries) {
    if (e?.limit === '限2') c2++;
    else if (e?.limit === '限3') c3++;
  }
  return c2 <= lim.maxLimit2 && c3 <= lim.maxLimit3;
}

export function loadReadyRoster(data = null) {
  const resolvedData = data ?? loadData({dataRoot: defaultDataRoot()});
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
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
      soulId: soul.id,
      soulMode: soul.support,
      moveIds,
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
  };
}
