import test from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, stepBattle } from './engine.mjs';
import {
  evaluateStateValue,
  expectedStepState,
  eliminateDominated,
  pruneLegalActions,
  searchTurnReport,
  planBattleWithSearch,
  DEFAULT_SEARCH_OPTIONS,
} from './strategy-search.mjs';
import { mainLineActions } from './autoplay.mjs';

function miniBattle() {
  const boost = {
    ID: 10,
    Name: '强化',
    Category: 4,
    Type: 1,
    Power: 0,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [4],
    SideEffectArg: [2, 100, 2],
  };
  const blast = {
    ID: 11,
    Name: '大招',
    Category: 2,
    Type: 1,
    Power: 120,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const poke = {
    ID: 12,
    Name: '弱攻',
    Category: 2,
    Type: 1,
    Power: 20,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const wait = {
    ID: 13,
    Name: '撞击',
    Category: 1,
    Type: 1,
    Power: 10,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const stats = { hp: 200, atk: 80, def: 80, spAtk: 120, spDef: 80, spd: 100 };
  const data = {
    moves: [boost, blast, poke, wait],
    effects: [{ id: 4, argsNum: 3, info: '能力' }],
    types: [{ id: 1, en: ['grass'] }],
    relations: [{ type: 'grass', Opponent: [{ type: 'grass', multiple: 1 }] }],
    monsters: [
      { ID: 1, DefName: 'A', Type: 1, stats, regularMoveIds: [10, 11, 12, 13], fifthMoveIds: [] },
      { ID: 2, DefName: 'B', Type: 1, stats: { ...stats, spd: 50 }, regularMoveIds: [12, 13, 10, 11], fifthMoveIds: [] },
    ],
  };
  const state = createBattle(
    {
      seed: 1,
      fighters: [
        { monsterId: 1, moveIds: [10, 11, 12, 13], stats },
        { monsterId: 2, moveIds: [12, 13, 10, 11], stats: { ...stats, spd: 50 } },
      ],
    },
    data
  );
  return { state, data };
}

test('eliminateDominated removes weak row', () => {
  const matrix = [[0.3, 0.3], [0.6, 0.6]];
  const { keepA } = eliminateDominated(matrix);
  assert.deepEqual(keepA, [false, true]);
});

test('eliminateDominated keeps better column for side B (minimizer)', () => {
  const matrix = [[0.9, 0.4], [0.85, 0.35]];
  const { keepB } = eliminateDominated(matrix);
  assert.deepEqual(keepB, [false, true]);
});

test('search is deterministic for same seed and depth', () => {
  const { state, data } = miniBattle();
  const a = searchTurnReport(state, data, { fixedDepth: 2, seed: 42, timeBudgetMs: 2000 });
  const b = searchTurnReport(state, data, { fixedDepth: 2, seed: 42, timeBudgetMs: 2000 });
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.policies, b.policies);
});

test('deeper search favors setup before spam in synthetic matchup', () => {
  const { state, data } = miniBattle();
  state.fighters[1].hp = 400;
  state.fighters[1].maxHp = 400;
  const shallow = searchTurnReport(state, data, { fixedDepth: 1, seed: 7, timeBudgetMs: 3000 });
  const deep = searchTurnReport(state, data, { fixedDepth: 3, seed: 7, timeBudgetMs: 3000, nodeBudget: 30000 });
  const boostIdx = deep.actions[0].indexOf(10);
  const blastIdx = deep.actions[0].indexOf(11);
  assert.ok(boostIdx >= 0 && blastIdx >= 0);
  const mean = (row) => row.reduce((a, b) => a + b, 0) / row.length;
  assert.ok(mean(deep.matrix[boostIdx]) >= mean(deep.matrix[blastIdx]) - 0.02);
  assert.ok(mean(deep.matrix[boostIdx]) >= mean(shallow.matrix[blastIdx]) - 0.05);
});

test('evaluateStateValue prefers ahead HP', () => {
  const { state, data } = miniBattle();
  state.fighters[0].hp = 180;
  state.fighters[1].hp = 40;
  const v = evaluateStateValue(state, data);
  assert.ok(v > 0.55);
});

test('search stage changes use game indices: 4 speed, 5 accuracy', () => {
  const { state, data } = miniBattle();
  const speed = {
    ID: 14, Name: '加速', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [4, 100, 2],
  };
  const aim = {
    ID: 15, Name: '聚焦', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [5, 100, 1],
  };
  data.moves.push(speed, aim);
  state.fighters[0].moves.push({ id: 14, pp: 10, fifth: false }, { id: 15, pp: 10, fifth: false });
  const sped = expectedStepState(state, [14, 12], data);
  assert.equal(sped.fighters[0].stages.spd, 2);
  assert.equal(sped.fighters[0].stages.accuracy, 0);
  const aimed = expectedStepState(state, [15, 12], data);
  assert.equal(aimed.fighters[0].stages.accuracy, 1);
  assert.equal(aimed.fighters[0].stages.spd, 0);
  state.fighters[0].stages.spd = 6;
  assert.equal(pruneLegalActions(state, 0, data).includes(14), false);
  assert.equal(pruneLegalActions(state, 0, data).includes(15), true);
  state.fighters[0].stages.spd = 0;
  state.fighters[0].stages.accuracy = 6;
  assert.equal(pruneLegalActions(state, 0, data).includes(15), false);
  assert.equal(pruneLegalActions(state, 0, data).includes(14), true);
});

test('legacy stepBattle unchanged when search only plans', () => {
  const { state, data } = miniBattle();
  const before = stepBattle(state, [11, 12], data);
  planBattleWithSearch(state, data, { fixedDepth: 1, seed: 1 }, { mainLineActions });
  const after = stepBattle(state, [11, 12], data);
  assert.deepEqual(before, after);
});
