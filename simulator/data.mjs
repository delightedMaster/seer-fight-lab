import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isPlayableMonsterId} from './engine.mjs';
import path from 'node:path';
import {buildSoulCatalog, SOUL_RULE_VERSION} from './souls/catalog.mjs';
const local = fileURLToPath(new URL('../data/', import.meta.url));
const sibling = fileURLToPath(new URL('../../seer-data-lab/', import.meta.url));
export function defaultDataRoot() {return process.env.SEER_DATA_DIR || (fs.existsSync(local) ? local : sibling);}
export function loadSoulData(root = defaultDataRoot()) {
  const files = ['effectIcon', 'petEffectIcon'].map(n => path.join(root, 'client-decoded', n + '.json'));
  if (!files.every(f => fs.existsSync(f))) return {version: SOUL_RULE_VERSION, available: false, definitions: [], reason: '魂印数据缺失，请配置 ./data/ 或 SEER_DATA_DIR'};
  return buildSoulCatalog(JSON.parse(fs.readFileSync(files[0], 'utf8')).data.root.effect,
    JSON.parse(fs.readFileSync(files[1], 'utf8')).data.data);
}
export function loadData({dataRoot = defaultDataRoot()} = {}) {
  const read = name => JSON.parse(fs.readFileSync(path.join(dataRoot, 'client-decoded', name + '.json'), 'utf8')).data;
  const readOptional = name => {
    const file = path.join(dataRoot, 'client-decoded', name + '.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).data : null;
  };
  const supplementalPath=path.join(dataRoot, 'mw-effects/supplemental-effects.json');
  const supplemental=fs.existsSync(supplementalPath)?JSON.parse(fs.readFileSync(supplementalPath,'utf8')):null;
  return {monsters:read('monsters').Monsters.Monster.filter(m=>isPlayableMonsterId(m.ID)), moves:read('moves').MovesTbl.Moves.Move,
    types:read('skillTypes').root.item, relations:read('typesRelation').Root.Relation,
    effects:read('skill_effect').data, gems:readOptional('gems')?.Gems?.Gem ?? [],
    awakenDetails:readOptional('awakendetail')?.root?.Task ?? [], supplemental, soulCatalog:loadSoulData(dataRoot)};
}

