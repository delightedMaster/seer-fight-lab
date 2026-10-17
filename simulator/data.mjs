import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {MAX_MONSTER_ID} from './engine.mjs';
const root = fileURLToPath(new URL('../data/client-decoded/', import.meta.url));
const read = name => JSON.parse(fs.readFileSync(root + name + '.json', 'utf8')).data;
export function loadData() {
  const supplementalPath=fileURLToPath(new URL('../data/mw-effects/supplemental-effects.json',import.meta.url));
  const supplemental=fs.existsSync(supplementalPath)?JSON.parse(fs.readFileSync(supplementalPath,'utf8')):null;
  return {monsters:read('monsters').Monsters.Monster.filter(m=>m.ID>=1 && m.ID<=MAX_MONSTER_ID), moves:read('moves').MovesTbl.Moves.Move,
    types:read('skillTypes').root.item, relations:read('typesRelation').Root.Relation,
    effects:read('skill_effect').data, supplemental};
}
