import test from 'node:test';
import assert from 'node:assert/strict';
import { createBattle, stepBattle } from './engine.mjs';
import { mctsTurnReport, planBattleWithMcts } from './strategy-mcts.mjs';
import { mainLineActions } from './autoplay.mjs';

function miniBattle() {
  const boost = {
    ID: 10, Name: '强化', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [2, 100, 2],
  };
  const blast = {
    ID: 11, Name: '大招', Category: 2, Type: 1, Power: 120, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  const poke = {
    ID: 12, Name: '弱攻', Category: 2, Type: 1, Power: 20, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  const wait = {
    ID: 13, Name: '撞击', Category: 1, Type: 1, Power: 10, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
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

test('SM-MCTS is deterministic for same seed and simulations', () => {
  const { state, data } = miniBattle();
  const options = { simulations: 120, maxDepth: 4, seed: 42, timeBudgetMs: null };
  const a = mctsTurnReport(state, data, options);
  const b = mctsTurnReport(state, data, options);
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.policies, b.policies);
  assert.equal(a.searchStats.simulations, b.searchStats.simulations);
});

test('SM-MCTS discovers multi-turn setup over unboosted spam against tanky opponent', () => {
  const { state, data } = miniBattle();
  state.fighters[1].hp = 400;
  state.fighters[1].maxHp = 400;
  const report = mctsTurnReport(state, data, { simulations: 300, maxDepth: 5, seed: 7, timeBudgetMs: null });
  const boostIdx = report.actions[0].indexOf(10);
  const blastIdx = report.actions[0].indexOf(11);
  assert.ok(boostIdx >= 0 && blastIdx >= 0);
  const mean = (row) => row.reduce((a, b) => a + b, 0) / row.length;
  assert.ok(mean(report.matrix[boostIdx]) > mean(report.matrix[blastIdx]));
});

test('SM-MCTS does not mutate input state or leak battle RNG', () => {
  const { state, data } = miniBattle();
  const before = stepBattle(state, [11, 12], data);
  planBattleWithMcts(state, data, { simulations: 80, maxDepth: 3, seed: 1, timeBudgetMs: null }, { mainLineActions });
  const after = stepBattle(state, [11, 12], data);
  assert.deepEqual(before, after);
});
