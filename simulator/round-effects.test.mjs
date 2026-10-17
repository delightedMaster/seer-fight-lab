import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoundEffect, clearRoundEffects, hasRoundProtect, applyIncomingAttack,
  canApplyStageChange, tickRoundEffects, parseEffects, createBattle, stepBattle, RULE_VERSION,
} from './engine.mjs';

test('round-effect helpers encode duration, hit shields and protect +1', () => {
  assert.deepEqual(createRoundEffect(44, [3]), {id:44, kind:'round', turns:3, hits:null, shield:null});
  assert.deepEqual(createRoundEffect(46, [2]), {id:46, kind:'round', turns:null, hits:2, shield:null});
  assert.deepEqual(createRoundEffect(49, [100]), {id:49, kind:'round', turns:null, hits:null, shield:100});
  assert.equal(createRoundEffect(821, [2]).turns, 3);
  assert.throws(() => createRoundEffect(1, []), /不是已建模/);
});

test('clearRoundEffects respects protect and reports success', () => {
  const fighter = {effects: [createRoundEffect(44, [2]), createRoundEffect(46, [1])]};
  const cleared = clearRoundEffects(fighter);
  assert.equal(cleared.cleared, 2);
  assert.equal(cleared.blocked, false);
  assert.equal(fighter.effects.length, 0);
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
