import fs from 'node:fs';
import {support, learnedIds, skillPools, defaultStats} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {extractLearnable} from './default-moves.mjs';

const META = JSON.parse(fs.readFileSync(new URL('./meta-top20.json', import.meta.url), 'utf8'));
const META_CORE_MOVES = new Map(
  (META.monsters || [])
    .filter(entry => Array.isArray(entry.coreMoveIds) && entry.coreMoveIds.length)
    .map(entry => [entry.id, entry.coreMoveIds]),
);
const LOADOUT_FILE = JSON.parse(fs.readFileSync(new URL('./spirit-loadouts.json', import.meta.url), 'utf8'));

/** Race fields the preset path needs. Catalog rows otherwise only have finished panels. */
function racialFields(monster) {
  const fields = {};
  if (monster.HP != null) fields.HP = monster.HP;
  else if (monster.Hp != null) fields.Hp = monster.Hp;
  for (const key of ['Atk', 'Def', 'SpAtk', 'SpDef', 'Spd']) {
    if (monster[key] != null) fields[key] = monster[key];
  }
  return fields;
}

export function buildCatalog(data) {
  return {...data, moves:data.moves.map(m=>({...m,support:support(m,data)})),
    monsters:data.monsters.map(m=>({ID:m.ID,DefName:m.DefName,Type:m.Type,
      ...racialFields(m),
      plainStats:defaultStats(m,{mode:'plain'}),stats:defaultStats(m,{mode:'pvp'}),
      moveIds:learnedIds(m),regularMoveIds:skillPools(m).regular,fifthMoveIds:skillPools(m).fifth,
      ...(META_CORE_MOVES.has(m.ID)?{coreMoveIds:META_CORE_MOVES.get(m.ID)}:{}),
      learnable:extractLearnable(m),
      souls:soulOptions(data,m.ID)})),
    pool:(META.monsters || []).map(entry => ({
      id: entry.id, name: entry.name, rank: entry.rank,
      limit: entry.limit ?? null, role: entry.role ?? null,
      batch: entry.batch ?? null, soulId: entry.soulId ?? null,
    })),
    loadouts: LOADOUT_FILE.spirits ?? {},
    loadoutDefaults: LOADOUT_FILE.defaults ?? null,
  };
}
