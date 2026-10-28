import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from './data.mjs';
import {
  defaultRegularMoveIds,
  hasSelfStatBoost,
  inflictsOpponentAbnormal,
  extractLearnable,
  LOW_POWER_STATUS_ATTACK_THRESHOLD,
  preferredAttackStatIndex,
  pickSelfBuff,
  selfStageBoosts,
  pickLatestLearned,
} from './default-moves.mjs';

function miniData(moves, monster) {
  return {
    moves,
    types: [{ id: 1, en: ['grass'] }, { id: 2, en: ['water'] }],
    relations: [
      { type: 'grass', Opponent: [{ type: 'water', multiple: 2 }] },
      { type: 'water', Opponent: [{ type: 'grass', multiple: 0.5 }] },
    ],
    effects: [{ id: 4, argsNum: 3, info: '能力' }, { id: 15, argsNum: 1, info: '睡眠' }],
    monsters: [monster],
  };
}

test('hasSelfStatBoost and inflictsOpponentAbnormal detect effect shapes', () => {
  const boost = { ID: 1, Category: 4, Power: 0, SideEffect: [4], SideEffectArg: [0, 100, 2], MaxPP: 10 };
  const sleep = { ID: 2, Category: 4, Power: 0, SideEffect: [15], SideEffectArg: [100], MaxPP: 10 };
  assert.ok(hasSelfStatBoost(boost));
  assert.ok(!hasSelfStatBoost(sleep));
  assert.ok(inflictsOpponentAbnormal(sleep));
});

test('defaultRegularMoveIds fills four role slots on a synthetic kit', () => {
  const monster = {
    ID: 1,
    DefName: '测试',
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    HP: 100,
    Def: 80,
    SpDef: 80,
    Spd: 100,
    LearnableMoves: {
      Move: [
        { ID: 101, LearningLv: 1 },
        { ID: 102, LearningLv: 20 },
        { ID: 103, LearningLv: 30 },
        { ID: 104, LearningLv: 40 },
        { ID: 105, LearningLv: 50 },
        { ID: 106, LearningLv: 60 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 101, Name: '重击', Category: 1, Power: 90, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 102, Name: '强化', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [4], SideEffectArg: [0, 100, 2] },
      { ID: 103, Name: '催眠', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [100] },
      { ID: 104, Name: '先手', Category: 2, Power: 40, Priority: 1, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 105, Name: '备用', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 106, Name: '最新', Category: 2, Power: 5, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  const ids = defaultRegularMoveIds(monster, data);
  assert.deepEqual(ids, [101, 102, 103, 104]);
});

test('LOW_POWER_STATUS_ATTACK_THRESHOLD is 30', () => {
  assert.equal(LOW_POWER_STATUS_ATTACK_THRESHOLD, 30);
});

test('self buff slot prefers boost to higher base attack stat', () => {
  const monster = {
    ID: 20,
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 501, LearningLv: 1 },
        { ID: 502, LearningLv: 40 },
        { ID: 503, LearningLv: 50 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 501, Name: '攻', Category: 1, Power: 50, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 502,
        Name: '物攻舞',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 2],
      },
      {
        ID: 503,
        Name: '铁壁',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [1, 100, 2],
      },
    ],
    monster
  );
  assert.equal(preferredAttackStatIndex(monster), 0);
  assert.deepEqual(defaultRegularMoveIds(monster, data), [501, 502, 503]);
});

test('buff and abnormal slots pick latest-learned among qualifiers, not strongest', () => {
  const monster = {
    ID: 22,
    Type: 1,
    Atk: 120,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 701, LearningLv: 1 },
        { ID: 702, LearningLv: 50 },
        { ID: 703, LearningLv: 60 },
        { ID: 704, LearningLv: 70 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 701, Name: '攻', Category: 1, Power: 40, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 702,
        Name: '弱物攻',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 1],
      },
      {
        ID: 703,
        Name: '强物攻',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 3],
      },
      {
        ID: 704,
        Name: '催眠晚',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [15],
        SideEffectArg: [100],
      },
    ],
    monster
  );
  const ordered = [{ id: 704, level: 70 }, { id: 703, level: 60 }, { id: 702, level: 50 }, { id: 701, level: 1 }];
  const moves = data.moves;
  const chosen = new Set([701]);
  assert.equal(pickSelfBuff(moves, monster, chosen, ordered).ID, 703);
  assert.equal(pickLatestLearned(moves.filter((m) => inflictsOpponentAbnormal(m)), ordered).ID, 704);
});

test('self buff falls back to any self boost when preferred stat has none', () => {
  const monster = {
    ID: 21,
    Type: 1,
    Atk: 80,
    SpAtk: 120,
    LearnableMoves: {
      Move: [
        { ID: 601, LearningLv: 1 },
        { ID: 602, LearningLv: 30 },
        { ID: 603, LearningLv: 40 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 601, Name: '特攻', Category: 2, Power: 80, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      {
        ID: 602,
        Name: '剑舞',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [0, 100, 2],
      },
      {
        ID: 603,
        Name: '虚张',
        Category: 4,
        Power: 0,
        Priority: 0,
        Type: 1,
        MaxPP: 10,
        SideEffect: [4],
        SideEffectArg: [1, 100, 2],
      },
    ],
    monster
  );
  assert.equal(preferredAttackStatIndex(monster), 2);
  assert.equal(selfStageBoosts(data.moves[1], 2).preferred, 0);
  assert.deepEqual(defaultRegularMoveIds(monster, data), [601, 603, 602]);
});

test('abnormal slot prefers status-category inflict over low-power attack', () => {
  const monster = {
    ID: 10,
    Type: 1,
    Atk: 100,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 301, LearningLv: 1 },
        { ID: 302, LearningLv: 10 },
        { ID: 303, LearningLv: 20 },
        { ID: 304, LearningLv: 30 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 301, Name: '攻', Category: 1, Power: 50, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 302, Name: '强', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [4], SideEffectArg: [0, 100, 2] },
      { ID: 303, Name: '催眠', Category: 4, Power: 0, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [100] },
      { ID: 304, Name: '弱异常', Category: 2, Power: 15, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [30] },
    ],
    monster
  );
  assert.deepEqual(defaultRegularMoveIds(monster, data), [301, 302, 303, 304]);
});

test('abnormal slot skips high-power inflict and uses latest-learned fallback', () => {
  const monster = {
    ID: 11,
    Type: 1,
    Atk: 100,
    SpAtk: 80,
    LearnableMoves: {
      Move: [
        { ID: 401, LearningLv: 1 },
        { ID: 402, LearningLv: 50 },
        { ID: 403, LearningLv: 60 },
      ],
    },
  };
  const data = miniData(
    [
      { ID: 401, Name: '攻', Category: 1, Power: 90, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 402, Name: '齿突类', Category: 1, Power: 60, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [15], SideEffectArg: [5] },
      { ID: 403, Name: '补位', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  assert.deepEqual(defaultRegularMoveIds(monster, data), [401, 403, 402]);
});

test('missing slot falls back to highest learning level move', () => {
  const monster = {
    ID: 2,
    DefName: '测试2',
    Type: 1,
    Atk: 50,
    SpAtk: 120,
    HP: 100,
    Def: 80,
    SpDef: 80,
    Spd: 100,
    LearnableMoves: { Move: [{ ID: 201, LearningLv: 1 }, { ID: 202, LearningLv: 99 }] },
  };
  const data = miniData(
    [
      { ID: 201, Name: '特攻', Category: 2, Power: 80, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
      { ID: 202, Name: '高等级', Category: 2, Power: 10, Priority: 0, Type: 1, MaxPP: 10, SideEffect: [], SideEffectArg: [] },
    ],
    monster
  );
  const ids = defaultRegularMoveIds(monster, data);
  assert.equal(ids[0], 201);
  assert.equal(ids[1], 202);
});

test('real data: 布布花 and 巴鲁斯 default kits', () => {
  const root = process.env.SEER_DATA_DIR;
  if (!root) return;
  const data = loadData({ dataRoot: root });
  const names = (ids) => ids.map((id) => data.moves.find((m) => m.ID === id).Name);
  const bubuhua = data.monsters.find((m) => m.ID === 3);
  const barbus = data.monsters.find((m) => m.ID === 6);
  const a = defaultRegularMoveIds(bubuhua, data);
  const b = defaultRegularMoveIds(barbus, data);
  assert.equal(a.length, 4);
  assert.equal(b.length, 4);
  assert.deepEqual(names(a), ['舍身撞击', '诅咒', '飞叶风暴', '超级吸取']);
  assert.deepEqual(names(b), ['高压水枪', '虚张声势', '漩涡', '水流喷射']);
  assert.ok(extractLearnable(bubuhua).length > 0);
});
