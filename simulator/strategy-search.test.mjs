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
  const options = { fixedDepth: 2, seed: 42, timeBudgetMs: null, nodeBudget: 4000 };
  const a = searchTurnReport(state, data, options);
  const b = searchTurnReport(state, data, options);
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.policies, b.policies);
  assert.equal(a.searchStats.nodes, b.searchStats.nodes);
});

test('deeper search favors setup before spam in synthetic matchup', () => {
  const { state, data } = miniBattle();
  state.fighters[1].hp = 400;
  state.fighters[1].maxHp = 400;
  const shallow = searchTurnReport(state, data, { fixedDepth: 1, seed: 7, timeBudgetMs: null, nodeBudget: 30000 });
  const deep = searchTurnReport(state, data, { fixedDepth: 3, seed: 7, timeBudgetMs: null, nodeBudget: 30000 });
  const boostIdx = deep.actions[0].indexOf(10);
  const blastIdx = deep.actions[0].indexOf(11);
  assert.ok(boostIdx >= 0 && blastIdx >= 0);
  const mean = (row) => row.reduce((a, b) => a + b, 0) / row.length;
  assert.equal(shallow.searchDepth, 1);
  assert.equal(deep.searchDepth, 3);
  assert.ok(mean(shallow.matrix[blastIdx]) > mean(shallow.matrix[boostIdx]));
  assert.ok(mean(deep.matrix[boostIdx]) > mean(deep.matrix[blastIdx]));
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

test('search step matches engine priority, speed ties, recoil, and effect 39/52', () => {
  const { state, data } = miniBattle();
  state.fighters[0].hp = 1;
  state.fighters[1].hp = 1;
  state.fighters[0].stats.spd = 50;
  state.fighters[1].stats.spd = 200;
  const priorityMove = {
    ID: 16, Name: '先制', Category: 2, Type: 1, Power: 200, Priority: 3, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  data.moves.push(priorityMove);
  state.fighters[0].moves[0] = { id: 16, pp: 10, fifth: false };
  const byPriority = expectedStepState(state, [16, 11], data);
  const enginePriority = stepBattle(state, [16, 11], data);
  assert.equal(byPriority.result, 'A');
  assert.equal(enginePriority.result, 'A');

  const tied = miniBattle();
  tied.state.fighters[0].hp = 1;
  tied.state.fighters[1].hp = 1;
  tied.state.fighters[1].stats.spd = 100;
  tied.state.fighters[1].stages.spd = 0;
  const searched = expectedStepState(tied.state, [11, 11], tied.data);
  const played = stepBattle(tied.state, [11, 11], tied.data);
  assert.equal(searched.result, played.result);
  assert.equal(searched.fighters[0].hp <= 0, played.fighters[0].hp <= 0);

  const recoil = miniBattle();
  const bite = {
    ID: 17, Name: '反伤', Category: 2, Type: 1, Power: 80, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [6], SideEffectArg: [1],
  };
  recoil.data.moves.push(bite);
  recoil.data.effects.push({ id: 6, argsNum: 1, info: '反伤' });
  recoil.state.fighters[0].moves[0] = { id: 17, pp: 10, fifth: false };
  recoil.state.fighters[0].hp = 20;
  recoil.state.fighters[0].stats.spd = 200;
  recoil.state.fighters[1].hp = 400;
  recoil.state.fighters[1].maxHp = 400;
  const recoiled = expectedStepState(recoil.state, [17, 11], recoil.data);
  assert.equal(recoiled.fighters[0].hp, 0);
  assert.ok(recoiled.fighters[1].hp < recoiled.fighters[1].maxHp);
  assert.equal(recoiled.fighters[1].moves.find((slot) => slot.id === 11).pp, 10);

  const drain = miniBattle();
  const sap = {
    ID: 18, Name: '干扰', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [39], SideEffectArg: [100, 20],
  };
  drain.data.moves.push(sap);
  drain.data.effects.push({ id: 39, argsNum: 2, info: 'PP' });
  drain.state.fighters[0].moves[0] = { id: 18, pp: 10, fifth: false };
  drain.state.fighters[0].stats.spd = 40;
  drain.state.fighters[1].stats.spd = 180;
  drain.state.fighters[1].moves.forEach((slot) => { slot.pp = 1; });
  const drained = expectedStepState(drain.state, [18, 11], drain.data);
  assert.equal(drained.fighters[0].hp, drain.state.fighters[0].hp);
  assert.ok(drained.fighters[1].moves.every((slot) => slot.pp === 0));

  const veil = miniBattle();
  const swing = {
    ID: 19, Name: '非必中', Category: 2, Type: 1, Power: 80, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: false, SideEffect: [], SideEffectArg: [],
  };
  veil.data.moves.push(swing);
  veil.state.fighters[1].moves[0] = { id: 19, pp: 8, fifth: false };
  veil.state.fighters[0].effects = [{ id: 52, kind: 'turn', turns: 2, gate: 'skill', born: 0, spec: { op: 'foeForceMiss' } }];
  veil.state.fighters[0].stats.spd = 200;
  veil.state.fighters[1].stats.spd = 40;
  const missed = expectedStepState(veil.state, [12, 19], veil.data);
  assert.equal(missed.fighters[0].hp, veil.state.fighters[0].hp);
  assert.equal(missed.fighters[1].moves.find((slot) => slot.id === 19).pp, 7);

  const aura = miniBattle();
  aura.state.fighters[1].hp = 600;
  aura.state.fighters[1].maxHp = 600;
  aura.state.fighters[0].effects = [{
    id: 53, kind: 'turn', turns: 2, gate: 'skill', born: 0, spec: { op: 'outgoingMul', a: 2, attacksOnly: true },
  }];
  const plainState = miniBattle().state;
  plainState.fighters[1].hp = 600;
  plainState.fighters[1].maxHp = 600;
  const doubled = expectedStepState(aura.state, [11, 12], aura.data);
  const plain = expectedStepState(plainState, [11, 12], aura.data);
  assert.ok(plain.fighters[1].hp - doubled.fighters[1].hp > 20);
});

test('legacy stepBattle unchanged when search only plans', () => {
  const { state, data } = miniBattle();
  const before = stepBattle(state, [11, 12], data);
  planBattleWithSearch(state, data, { fixedDepth: 1, seed: 1 }, { mainLineActions });
  const after = stepBattle(state, [11, 12], data);
  assert.deepEqual(before, after);
});

test('searchTurnReport and planBattleWithSearch split or pin challenger identity (#40)', () => {
  const stats = { hp: 50, atk: 200, def: 50, spAtk: 100, spDef: 50, spd: 100 };
  const moves = [1, 2, 3, 4].map((ID) => ({ ID, Name: '猛击' + ID, Category: 1, Type: 1, MaxPP: 10, Power: 120, Priority: 0, MustHit: true, Accuracy: 100, SideEffect: [], SideEffectArg: [] }));
  const data = {
    moves,
    effects: [],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters: [1, 2].map((ID) => ({ ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [] })),
  };
  const state = createBattle({
    seed: 10,
    mode: 'experimental',
    fighters: [
      { monsterId: 1, moveIds: [1, 2, 3, 4], stats },
      { monsterId: 2, moveIds: [1, 2, 3, 4], stats },
    ],
  }, data);
  const forcedAura = { id: 694, kind: 'turn', turns: 3, hits: null, shield: null, spec: { op: 'forceFirst', attacksOnly: true, tier: 1 } };
  state.fighters.forEach((f) => { f.effects = [{ ...forcedAura }]; });

  const split = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(split.challengerMode, 'split');
  assert.deepEqual(split.identityCounts, [500, 500]);
  assert.equal(split.byIdentity[0].outcomes.win, 0);
  assert.equal(split.byIdentity[1].outcomes.win, 1);
  assert.ok(Math.abs(split.outcomes.win - 0.5) < 1e-6);

  const pinned0 = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, challenger: 0, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(pinned0.challengerMode, 0);
  assert.equal(pinned0.byIdentity[0].outcomes.win, 0);
  assert.equal(pinned0.byIdentity[1].outcomes, null);
  assert.equal(pinned0.outcomes.win, 0);

  const pinned1 = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, challenger: 1, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(pinned1.challengerMode, 1);
  assert.equal(pinned1.byIdentity[1].outcomes.win, 1);
  assert.equal(pinned1.byIdentity[0].outcomes, null);
  assert.equal(pinned1.outcomes.win, 1);

  const planSplit = planBattleWithSearch(state, data, { fixedDepth: 1, seed: 5 }, { mainLineActions });
  assert.equal(planSplit.challengerMode, 'split');
  assert.ok(planSplit.rounds[0].order.identityDependent);
  assert.match(planSplit.rounds[0].order.label, /视挑战方身份而定/);

  const planFixed = planBattleWithSearch(state, data, { fixedDepth: 1, seed: 5, challenger: 1 }, { mainLineActions });
  assert.equal(planFixed.challengerMode, 1);
  assert.equal(planFixed.rounds[0].order.first, 0);
});

test('search directly executes real stepBattle mechanics (clear buffs 33, hit block 46, heal 43)', () => {
  const { state, data } = miniBattle();
  const clearMove = {
    ID: 20, Name: '消强', Category: 1, Type: 1, Power: 70, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [33], SideEffectArg: [],
  };
  const guardMove = {
    ID: 21, Name: '神盾', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [46], SideEffectArg: [1],
  };
  const healMove = {
    ID: 22, Name: '再生', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [43], SideEffectArg: [2],
  };
  data.moves.push(clearMove, guardMove, healMove);
  data.effects.push(
    { id: 33, argsNum: 0, info: '消除强化' },
    { id: 46, argsNum: 1, info: '抵挡攻击' },
    { id: 43, argsNum: 1, info: '恢复体力' },
  );
  state.fighters[0].moves[0] = { id: 20, pp: 10, fifth: false };
  state.fighters[0].moves[1] = { id: 21, pp: 10, fifth: false };
  state.fighters[0].moves[2] = { id: 22, pp: 10, fifth: false };
  state.fighters[1].stages.spAtk = 4;
  state.fighters[0].hp = 80;

  const afterClear = expectedStepState(state, [20, 12], data);
  assert.equal(afterClear.fighters[1].stages.spAtk, 0);

  const afterGuard = expectedStepState(state, [21, 11], data);
  assert.equal(afterGuard.fighters[0].hp, 80);

  const afterHeal = expectedStepState(state, [22, 10], data);
  assert.equal(afterHeal.fighters[0].hp, 180);
});
