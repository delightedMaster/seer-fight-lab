import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoundEffect, clearRoundEffects, hasRoundProtect, applyIncomingAttack,
  canApplyStageChange, tickRoundEffects, parseEffects, createBattle, stepBattle, RULE_VERSION,
  cloneBattleState, attackStat, defenseStat,
} from './engine.mjs';
import {describeMoveEffects} from './effects/validation.mjs';
import {expectedDamage} from './strategy.mjs';
import {FIRE_TYPE_ID, isFireTypeId} from './statuses.mjs';

test('round-effect helpers encode duration, hit shields and protect +1', () => {
  assert.deepEqual(createRoundEffect(44, [3]), {id:44, kind:'round', turns:3, hits:null, shield:null, bind:'self'});
  assert.deepEqual(createRoundEffect(46, [2]), {id:46, kind:'round', turns:null, hits:2, shield:null, bind:'self', countBased:true});
  assert.deepEqual(createRoundEffect(49, [100]), {id:49, kind:'round', turns:null, hits:null, shield:100, bind:'self', countBased:true});
  assert.equal(createRoundEffect(821, [2]).turns, 3);
  assert.throws(() => createRoundEffect(1, []), /不是已建模/);
});

test('clearRoundEffects respects protect and reports success', () => {
  // 46 (抵挡 N 次) is 次数类: it is kept by 消回合.
  const fighter = {effects: [createRoundEffect(44, [2]), createRoundEffect(46, [1])]};
  const cleared = clearRoundEffects(fighter);
  assert.equal(cleared.cleared, 1);
  assert.equal(cleared.blocked, false);
  assert.deepEqual(fighter.effects.map(e => e.id), [46]);
  fighter.effects = [createRoundEffect(44, [2]), createRoundEffect(821, [1])];
  assert.equal(hasRoundProtect(fighter), true);
  const blocked = clearRoundEffects(fighter);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.cleared, 0);
  assert.equal(fighter.effects.length, 2);
  const forced = clearRoundEffects(fighter, {force:true});
  assert.equal(forced.cleared, 2);
  assert.equal(fighter.effects.length, 0);
});

test('incoming attack order: hit block, category cut, then point shield', () => {
  const logs = [];
  const log = text => logs.push(text);
  const target = {effects: [createRoundEffect(46, [1]), createRoundEffect(44, [2]), createRoundEffect(49, [30])]};
  assert.equal(applyIncomingAttack(target, 80, 2, log), 0);
  assert.equal(target.effects.some(e => e.id === 46), false);
  target.effects = [createRoundEffect(44, [2]), createRoundEffect(49, [30])];
  assert.equal(applyIncomingAttack(target, 80, 2, log), 10); // 80/2=40, shield 30 -> 10
  assert.equal(target.effects.some(e => e.id === 49), false);
  assert.equal(canApplyStageChange({effects:[createRoundEffect(47,[1])]}, -1), false);
  assert.equal(canApplyStageChange({effects:[createRoundEffect(47,[1])]}, 1), true);
});

test('tickRoundEffects decrements only turn-based entries', () => {
  const logs = [];
  const fighters = [{
    name: 'A',
    effects: [createRoundEffect(44, [1]), createRoundEffect(46, [3])],
  }];
  tickRoundEffects(fighters, text => logs.push(text));
  assert.equal(fighters[0].effects.length, 1);
  assert.equal(fighters[0].effects[0].id, 46);
  assert.ok(logs.some(t => t.includes('特攻伤害减半')));
});

test('parseEffects accepts the first round-class batch', () => {
  assert.deepEqual(parseEffects({SideEffect:[44,180,856], SideEffectArg:[3,4]}), [
    {id:44, args:[3]}, {id:180, args:[]}, {id:856, args:[4]},
  ]);
  assert.throws(() => parseEffects({SideEffect:[44], SideEffectArg:[0]}), /无效/);
});

function mockData() {
  const type = {id:1, en:['a']};
  const move = (id, side, args, extra={}) => ({
    ID:id, Name:`M${id}`, Category:2, Type:1, Power:40, MaxPP:10, Accuracy:100, MustHit:1,
    Priority:0, SideEffect:side, SideEffectArg:args, ...extra,
  });
  const monster = (id, moves) => ({
    ID:id, DefName:`P${id}`, Type:1, HP:100, Atk:50, Def:50, SpAtk:50, SpDef:50, Spd:50,
    regularMoveIds:moves, fifthMoveIds:[],
  });
  return {
    types:[type],
    relations:[{type:'a', Opponent:[{type:'a', multiple:1}]}],
    effects:[],
    monsters:[monster(1,[100,101,102,103]), monster(2,[200,201,202,203])],
    moves:[
      move(100,[44],[2]), move(101,[],null), move(102,[],null), move(103,[],null),
      move(200,[5],[0,100,-1]), move(201,[180],[]), move(202,[856],[4]), move(203,[46],[1]),
      move(300,[821],[1],{Category:4, Power:0}),
    ],
  };
}

test('battle integration applies special damage cut after the buff is up', () => {
  const data = mockData();
  data.moves.push({ID:204, Name:'Nuke', Category:2, Type:1, Power:100, MaxPP:10, Accuracy:100, MustHit:1, Priority:-1, SideEffect:null, SideEffectArg:null});
  data.monsters[1].regularMoveIds = [200,201,202,204];
  let s = createBattle({
    seed:1, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:500,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[100,101,102,103]},
      {monsterId:2, stats:{hp:500,atk:50,def:50,spAtk:200,spDef:50,spd:1}, moveIds:[200,201,202,204]},
    ],
  }, data);
  assert.match(s.rules, /^base-lab-0\./);
  // A is faster and applies 44 before B's nuke in the same round.
  s = stepBattle(s, [100, 204], data);
  assert.ok(s.fighters[0].effects.some(e => e.id === 44 && e.turns === 1)); // applied 2, ticked once at round end
  assert.ok(s.events.some(e => e.text.includes('特攻减半') || e.text.includes('特攻伤害减半')));
  assert.ok(s.fighters[0].hp < 500);
  s = stepBattle(s, [101, 204], data);
  assert.ok(!s.fighters[0].effects.some(e => e.id === 44));
});

test('180 clears round effects unless 821 protect is active; 856 heals only on success', () => {
  const data = mockData();
  data.moves.push(
    {ID:105, Name:'Protect', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:5, SideEffect:[821], SideEffectArg:[1]},
    {ID:106, Name:'Buff', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:5, SideEffect:[44], SideEffectArg:[3]},
  );
  data.monsters[0].regularMoveIds = [105,106,102,103];
  data.monsters[1].regularMoveIds = [201,202,203,200];
  let s = createBattle({
    seed:2, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:400,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[105,106,102,103]},
      {monsterId:2, stats:{hp:400,atk:50,def:50,spAtk:50,spDef:50,spd:1}, moveIds:[201,202,203,200]},
    ],
  }, data);
  s = stepBattle(s, [106, 201], data); // A buffs, B tries clear — depending on order
  // Force known state
  s.fighters[0].effects = [createRoundEffect(44, [3]), createRoundEffect(821, [1])];
  s.fighters[0].hp = 100;
  s.result = null;
  s = stepBattle(s, [102, 201], data);
  assert.ok(s.events.some(e => e.text.includes('受保护') || e.text.includes('消除失败')));
  assert.ok(s.fighters[0].effects.some(e => e.id === 44));
  s.fighters[0].effects = [createRoundEffect(44, [3])];
  s.fighters[1].hp = 100;
  s.result = null;
  const before = s.fighters[1].hp;
  s = stepBattle(s, [102, 202], data);
  assert.ok(s.events.some(e => e.text.includes('被消除')));
  assert.ok(s.fighters[1].hp > before);
  assert.equal(s.fighters[0].effects.length, 0);
});

test('effect 41 args are both round counts and fire follows the type table', () => {
  assert.equal(FIRE_TYPE_ID, 3);
  assert.equal(isFireTypeId(7, [{id: 7, en: ['fire']}]), true);
  assert.equal(isFireTypeId(3, [{id: 3, en: ['water']}]), false);
  assert.equal(isFireTypeId(9, [{id: 9, en: ['water', 'fire']}]), true);
  assert.equal(isFireTypeId(3, undefined), true);
  assert.deepEqual(parseEffects({SideEffect: [41], SideEffectArg: [5, 5]}), [{id: 41, args: [5, 5]}]);
  assert.deepEqual(parseEffects({SideEffect: [41], SideEffectArg: [3, 3]}), [{id: 41, args: [3, 3]}]);
  assert.throws(() => parseEffects({SideEffect: [41], SideEffectArg: [5]}), /参数/);
  const guard = () => ({
    name: 'P', shield: 0, barrier: 0, effects: [createRoundEffect(41, [3])],
  });
  const types = [{id: 7, en: ['fire']}, {id: 3, en: ['water']}, {id: 9, en: ['water', 'fire']}];
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 7, types}), 40);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 9, types}), 40);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 3, types}), 80);
  assert.equal(applyIncomingAttack(guard(), 80, 1, () => {}, {moveType: 3}), 40);
  assert.match(describeMoveEffects(
    {SideEffect: [41, 4], SideEffectArg: [5, 5, 0, 100, 1]},
    {effects: [{id: 4, argsNum: 3, info: '{0}+{2}'}]},
  ), /^5~5回合，受到的火系攻击伤害减半；攻击\+1$/);

  const type = {id: 1, en: ['a']};
  const fire = {id: 7, en: ['fire']};
  const move = (id, side, args, extra = {}) => ({
    ID: id, Name: `M${id}`, Category: extra.Category ?? 4, Type: extra.Type ?? 1, Power: extra.Power ?? 0,
    MaxPP: 10, Accuracy: 100, MustHit: 1, Priority: 0, SideEffect: side, SideEffectArg: args,
  });
  const monster = (id, moves) => ({
    ID: id, DefName: `P${id}`, Type: 1, regularMoveIds: moves, fifthMoveIds: [],
  });
  const data = {
    types: [type, fire],
    relations: [{type: 'a', Opponent: [{type: 'a', multiple: 1}]}, {type: 'fire', Opponent: [{type: 'a', multiple: 1}]}],
    effects: [],
    monsters: [monster(1, [1, 2, 3, 4]), monster(2, [5, 6, 7, 8])],
    moves: [
      move(1, [41], [5, 5]), move(2, [41], [3, 3]), move(3, [41], [2, 4]), move(4, [], []),
      move(5, [], [], {Category: 1, Type: 7, Power: 40}), move(6, [], []), move(7, [], []), move(8, [], []),
    ],
  };
  const battle = (seed, moveId) => createBattle({
    seed, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 500, atk: 80, def: 80, spAtk: 80, spDef: 80, spd: 180}, moveIds: [1, 2, 3, 4]},
      {monsterId: 2, stats: {hp: 500, atk: 40, def: 80, spAtk: 40, spDef: 80, spd: 40}, moveIds: [5, 6, 7, 8]},
    ],
  }, data);
  const wait = {type: 'item', item: 'hp'};
  const five = stepBattle(battle(1, 1), [1, wait], data);
  assert.equal(five.fighters[0].effects.find((e) => e.id === 41).turns, 4);
  const three = stepBattle(battle(1, 2), [2, wait], data);
  assert.equal(three.fighters[0].effects.find((e) => e.id === 41).turns, 2);
  const seen = new Set();
  for (let seed = 1; seed < 40 && seen.size < 2; seed++) {
    const stepped = stepBattle(battle(seed, 3), [3, wait], data);
    const left = stepped.fighters[0].effects.find((e) => e.id === 41);
    seen.add(left ? left.turns : 0);
  }
  assert.ok(seen.size >= 2);
  const shielded = stepBattle(battle(4, 1), [1, 5], data);
  const open = stepBattle(battle(4, 1), [4, 5], data);
  assert.ok(shielded.fighters[0].hp > open.fighters[0].hp);
  assert.ok(shielded.events.some((e) => e.text.includes('火系伤害减半')));
});

test('a new fighter field survives cloneBattleState and does not share its object', () => {
  const data = mockData();
  const state = createBattle({
    seed: 1, mode: 'strict',
    fighters: [
      {monsterId: 1, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 80}, moveIds: [100, 101, 102, 103], traits: [{op: 'addPriority', hook: 'priority', n: 1}]},
      {monsterId: 2, stats: {hp: 200, atk: 50, def: 50, spAtk: 50, spDef: 50, spd: 40}, moveIds: [200, 201, 202, 203]},
    ],
  }, data);
  state.fighters[0].effects = [{
    id: 44, kind: 'round', turns: 2, hits: null, shield: null,
    spec: {op: 'outgoingMul', a: 2, childArgs: [1], nested: {q: 4}},
    gate: 'skill', born: 1,
  }];
  state.fighters[0].traitState = {p: {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0, extra: {q: 1}}};
  state.fighters[0].probe = {n: 1};
  state.extra = {z: 2};
  const cloned = cloneBattleState(state);
  assert.deepEqual(cloned.fighters[0].probe, {n: 1});
  assert.notEqual(cloned.fighters[0].probe, state.fighters[0].probe);
  cloned.fighters[0].probe.n = 9;
  assert.equal(state.fighters[0].probe.n, 1);
  assert.deepEqual(cloned.extra, {z: 2});
  cloned.extra.z = 8;
  assert.equal(state.extra.z, 2);
  assert.deepEqual(cloned.fighters[0].traitState.p.extra, {q: 1});
  cloned.fighters[0].traitState.p.extra.q = 5;
  assert.equal(state.fighters[0].traitState.p.extra.q, 1);
  assert.notEqual(cloned.fighters[0].effects[0].spec, state.fighters[0].effects[0].spec);
  assert.notEqual(cloned.fighters[0].effects[0].spec.nested, state.fighters[0].effects[0].spec.nested);
  cloned.fighters[0].effects[0].spec.nested.q = 0;
  assert.equal(state.fighters[0].effects[0].spec.nested.q, 4);
  assert.equal(cloned.fighters[0].traits, state.fighters[0].traits);
  assert.equal(cloned.limitations, state.limitations);
  delete state.fighters[0].probe;
  delete state.extra;
  delete state.fighters[0].traitState.p.extra;
  delete state.fighters[0].effects[0].spec.nested;
  assert.deepEqual(cloneBattleState(state), structuredClone(state));
});

test('47 blocks stage drops from effect 5', () => {
  const data = mockData();
  data.moves[0] = {ID:100, Name:'Guard', Category:4, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:10, SideEffect:[47], SideEffectArg:[3]};
  let s = createBattle({
    seed:3, mode:'strict',
    fighters:[
      {monsterId:1, stats:{hp:200,atk:50,def:50,spAtk:50,spDef:50,spd:1}, moveIds:[100,101,102,103]},
      {monsterId:2, stats:{hp:200,atk:50,def:50,spAtk:50,spDef:50,spd:100}, moveIds:[200,201,202,203]},
    ],
  }, data);
  s = stepBattle(s, [100, 200], data);
  assert.ok(s.fighters[0].effects.some(e => e.id === 47));
  assert.equal(s.fighters[0].stages.atk, 0);
  assert.ok(s.events.some(e => e.text.includes('免疫能力下降')));
});

test('effects 45 and 51 use foe base def/spDef or atk/spAtk with self stages', () => {
  const data = mockData();
  assert.deepEqual(createRoundEffect(45, [3]), {id:45, kind:'round', turns:3, hits:null, shield:null, bind:'self'});
  assert.deepEqual(createRoundEffect(51, [5]), {id:51, kind:'round', turns:5, hits:null, shield:null, bind:'self'});
  assert.deepEqual(parseEffects({SideEffect:[45, 51], SideEffectArg:[3, 5]}), [{id:45, args:[3]}, {id:51, args:[5]}]);
  assert.throws(() => parseEffects({SideEffect:[51], SideEffectArg:[0]}), /无效/);

  const self = {
    stats: {hp:300, atk:50, def:60, spAtk:70, spDef:80, spd:100},
    stages: {atk:2, def:1, spAtk:-2, spDef:2, spd:0, accuracy:0},
    effects: [createRoundEffect(45, [3]), createRoundEffect(51, [5])],
  };
  const foe = {
    stats: {hp:300, atk:200, def:180, spAtk:220, spDef:160, spd:100},
    stages: {atk:-4, def:-4, spAtk:4, spDef:4, spd:0, accuracy:0},
    effects: [],
  };
  assert.equal(attackStat(self, 'atk', foe), 200 * 2);
  assert.equal(attackStat(self, 'spAtk', foe), 220 * 0.5);
  assert.equal(defenseStat(self, 'def', false, foe), 180 * 1.5);
  assert.equal(defenseStat(self, 'spDef', false, foe), 160 * 2);
  assert.equal(defenseStat(self, 'spDef', true, foe), 160);

  data.moves.push(
    {ID:107, Name:'变化术', Category:4, Type:1, Power:0, MaxPP:15, Accuracy:100, MustHit:1, Priority:0, AtkType:2, SideEffect:[51], SideEffectArg:[5]},
    {ID:108, Name:'模仿术', Category:4, Type:1, Power:0, MaxPP:15, Accuracy:100, MustHit:1, Priority:0, AtkType:2, SideEffect:[45], SideEffectArg:[5]},
    {ID:109, Name:'特攻弹', Category:2, Type:1, Power:100, MaxPP:10, Accuracy:100, MustHit:1, Priority:0, SideEffect:null, SideEffectArg:null},
    {ID:110, Name:'防转伤', Category:1, Type:1, Power:0, MaxPP:10, Accuracy:100, MustHit:1, Priority:0, SideEffect:[423], SideEffectArg:[]},
  );
  data.monsters[0].regularMoveIds = [107, 108, 109, 102];
  data.monsters[1].regularMoveIds = [109, 110, 102, 202];

  const makeState = () => createBattle({
    seed: 7, mode: 'strict',
    fighters: [
      {monsterId:1, stats:{hp:1000, atk:40, def:40, spAtk:40, spDef:40, spd:120}, moveIds:[107, 108, 109, 102]},
      {monsterId:2, stats:{hp:1000, atk:200, def:200, spAtk:200, spDef:200, spd:80}, moveIds:[109, 110, 102, 202]},
    ],
  }, data);

  const baseState = makeState();
  const baseExpected = expectedDamage(baseState.fighters[0], baseState.fighters[1], data.moves.find(m => m.ID === 109), data);
  const copyAtkState = stepBattle(makeState(), [107, 102], data);
  assert.ok(copyAtkState.fighters[0].effects.some(e => e.id === 51 && e.turns === 4));
  const boostedExpected = expectedDamage(copyAtkState.fighters[0], copyAtkState.fighters[1], data.moves.find(m => m.ID === 109), data);
  assert.ok(boostedExpected.dealt > baseExpected.dealt * 3);

  const copyDefState = stepBattle(makeState(), [108, 110], data);
  assert.ok(copyDefState.fighters[0].effects.some(e => e.id === 45 && e.turns === 4));
  assert.equal(copyDefState.fighters[0].hp, 800);
});
