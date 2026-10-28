import {support, learnedIds, skillPools, defaultStats} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {extractLearnable} from './default-moves.mjs';

export function buildCatalog(data) {
  return {...data, moves:data.moves.map(m=>({...m,support:support(m,data)})),
    monsters:data.monsters.map(m=>({ID:m.ID,DefName:m.DefName,Type:m.Type,
      plainStats:defaultStats(m,{mode:'plain'}),stats:defaultStats(m,{mode:'pvp'}),
      moveIds:learnedIds(m),regularMoveIds:skillPools(m).regular,fifthMoveIds:skillPools(m).fifth,
      learnable:extractLearnable(m),
      souls:soulOptions(data,m.ID)}))};
}
