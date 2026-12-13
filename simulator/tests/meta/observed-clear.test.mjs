import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, replayObservedTurn, skillPools} from '../../engine.mjs';

const data = loadData();
// Recorded hit only: never feed back endSnapshots (the stages are what we test).
for (const [capture, round, monsterId, moveId, damage] of [
  ['20261210T201008', 38, 4500, 36633, 200],
  ['20261212T194601', 9, 4554, 36856, 201],
  ['20261212T183920', 40, 3711, 38317, 41],
  ['20261213T130617', 14, 3711, 38317, 106],
  ['20261213T143118', 5, 3711, 38317, 268],
  ['20261213T145710', 30, 3577, 31847, 267],
]) test(`${capture} R${round}: ${moveId} 消强后保留英卡洛斯受击三项+1`, () => {
  const {regular, fifth} = skillPools(data.monsters.find(m => m.ID === monsterId));
  const moveIds = regular.filter(id => id !== moveId).slice(0, fifth.includes(moveId) ? 4 : 3);
  const state = createBattle({seed: 42, mode: 'experimental', fighters: [
    {monsterId, moveIds: [...moveIds, moveId], soul: {mode: 'off'}},
    {monsterId: 3586, moveIds: [31894, 26056, 26057, 31896, 31897], soul: {mode: 'model', id: 'effectIcon:879'}},
  ]}, data);
  const target = state.fighters[1];
  target.stages.atk = 3; // synthetic pre-existing boost must be cleared
  replayObservedTurn(state, {round, skills: [{side: 0, moveId, damage, crit: false, failed: false}]}, data);
  assert.deepEqual(Object.values(target.stages).filter(Boolean), [1, 1, 1]);
});
