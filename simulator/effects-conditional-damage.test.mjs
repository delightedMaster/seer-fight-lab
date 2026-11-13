import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';
import {SKILL_EFFECTS} from './effects/registry.mjs';

// Types: 1 normal, 2 water (strong vs fire), 3 fire (weak vs water).
// A water foe counters a fire pet (effectiveness 2 > 1). A fire foe does not counter a water pet.
const TYPES = [{id: 1, en: ['normal']}, {id: 2, en: ['water']}, {id: 3, en: ['fire']}];
const RELATIONS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 1}]},
  {type: 'water', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 1}, {type: 'fire', multiple: 2}]},
  {type: 'fire', Opponent: [{type: 'normal', multiple: 1}, {type: 'water', multiple: 0.5}, {type: 'fire', multiple: 1}]},
];
const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};

// Fighter 0 uses move 1 (the move under test); fighter 1 uses move 2 (a no-effect status move).
function lab({move, self = 3, foe = 2, hp} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  const data = {
    moves, effects: [], types: TYPES, relations: RELATIONS,
    monsters: [{ID: 1, DefName: '精灵1', Type: self, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []},
      {ID: 2, DefName: '精灵2', Type: foe, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}],
  };
  const state = createBattle({seed: 7, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i === 0 ? 110 : 90},
  }))}, data);
  if (hp) hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {state, data};
}

const fx = (id, args, extra = {}) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args, ...extra});

// Runs `turns` rounds with fighter 0 using move 1 each round and returns the state after each round.
function rounds(opts, turns) {
  const {state, data} = lab(opts);
  const out = [];
  let current = state;
  for (let i = 0; i < turns; i++) {
    current = stepBattle(current, [1, 2], data);
    out.push(current);
  }
  return out;
}

// Plain-attack damage reference for a battle with no effect on the move.
const plainDamage = opts => {
  const [after] = rounds({...opts, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1);
  return 300 - after.fighters[1].hp;
};

test('天敌: 428 fixed damage only when the foe counters this pet', () => {
  const counter = rounds({move: fx(428, [50])}, 1)[0];
  assert.equal(counter.fighters[1].hp, 250);
  const neutral = rounds({move: fx(428, [50]), self: 2, foe: 3}, 1)[0];
  assert.equal(neutral.fighters[1].hp, 300);
});

test('天敌: 567 doubles the damage dealt when the foe counters this pet', () => {
  const base = plainDamage({self: 3, foe: 2});
  const doubled = 300 - rounds({move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  // Floors on both sides and a possible crit (applied after the floor) allow a difference of up to 2.
  assert.ok(Math.abs(doubled - 2 * base) <= 2, `doubled ${doubled}, base ${base}`);
  const notCounter = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [567], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  const notCounterBase = 300 - rounds({self: 2, foe: 3, move: {Category: 1, Power: 50, SideEffect: [], SideEffectArg: []}}, 1)[0].fighters[1].hp;
  assert.equal(notCounter, notCounterBase);
});

test('streak: 429 fixed damage ramps per consecutive use and caps', () => {
  const after = rounds({move: fx(429, [10, 10, 25])}, 3).map(s => s.fighters[1].hp);
  assert.deepEqual(after, [290, 270, 245]);
});

test('skill aura: 611 never fires on the applying move, fires on the next attack-skill use, not on status skills', () => {
  const attack = {Category: 1, Power: 0, SideEffect: [611], SideEffectArg: [2, 30]};
  const [applied, next] = rounds({move: attack}, 2);
  assert.equal(applied.fighters[1].hp, 300);
  assert.equal(next.fighters[1].hp, 270);
  // Round 2 with a status skill (move 2): the aura granted in round 1 must stay silent.
  const {state, data} = lab({move: attack});
  const r1 = stepBattle(state, [1, 2], data);
  const r2 = stepBattle(r1, [2, 2], data);
  assert.equal(r1.fighters[1].hp, 300);
  assert.equal(r2.fighters[1].hp, 300);
  const status = rounds({move: fx(611, [2, 30])}, 2)[1];
  assert.equal(status.fighters[1].hp, 300);
});

test('skill aura: 1004 (N回合内) fires on the applying move too, doubled when self HP is above the foe', () => {
  const move = fx(1004, [2, 30]);
  const [applied, next] = rounds({move}, 2);
  assert.equal(applied.fighters[1].hp, 270);
  // Round 2: the aura from round 1 fires before the move (self 300 > foe 270, doubled to 60), then the applying move re-grants and fires once more (60): 270 - 120 = 150.
  assert.equal(next.fighters[1].hp, 150);
  // Self HP 300 vs foe 200 is above, so the fixed damage doubles on the applying move.
  const [doubled] = rounds({move, hp: [300, 200]}, 1);
  assert.equal(doubled.fighters[1].hp, 140);
});

test('power hook: 1443 ramps power with the consecutive-use streak and caps it', () => {
  const def = SKILL_EFFECTS.get(1443);
  const ctx = (n, power = 100) => ({hook: 'power', power, move: {ID: 1}, self: {moveStreak: {id: 1, n}}});
  const run = (n, args = [20, 60]) => { const c = ctx(n); def.apply(c, args); return c.power; };
  assert.equal(run(1), 100);
  assert.ok(Math.abs(run(2) - 120) < 1e-9);
  assert.ok(Math.abs(run(3) - 140) < 1e-9);
  assert.ok(Math.abs(run(9) - 160) < 1e-9);
  const onUse = {hook: 'onUse', move: {ID: 1}, self: {moveStreak: {id: 1, n: 2}}};
  def.apply(onUse, [20, 60]);
  assert.equal(onUse.self.moveStreak.n, 3);
});

test('HP conditions: 132 compares current HP, 845 and 645 read the self HP ratio', () => {
  const power = (hook, args, self, foe) => {
    const c = {hook: 'power', power: 100, self: {hp: self[0], maxHp: self[1]}, target: {hp: foe}, move: {ID: 1}};
    SKILL_EFFECTS.get(hook).apply(c, args);
    return c.power;
  };
  assert.equal(power(132, [], [100, 300], 200), 200);
  assert.equal(power(132, [], [300, 300], 200), 100);
  assert.equal(power(645, [3, 2], [50, 300], 300), 200);
  assert.equal(power(645, [3, 2], [150, 300], 300), 100);
  assert.ok(Math.abs(power(845, [2, 50], [200, 300], 300) - 150) < 1e-9);
  assert.equal(power(845, [2, 50], [100, 300], 300), 100);
});

test('593 adds staged self or target stat percent pink damage', () => {
  const b = lab({
    move: fx(593, [0, 4, 20], {Category: 4, Power: 0}), // 20% of self spd
  });
  b.state.fighters[0].stages.spd = 2; // 110 * 2 = 220 -> 44 pink
  const s1 = stepBattle(b.state, [1, 2], b.data);
  assert.equal(s1.fighters[1].hp, 256);

  const b2 = lab({
    move: fx(593, [1, 1, 50], {Category: 4, Power: 0}), // 50% of foe def
  });
  b2.state.fighters[1].stages.def = 1; // 100 * 1.5 = 150 -> 75 pink
  const s2 = stepBattle(b2.state, [1, 2], b2.data);
  assert.equal(s2.fighters[1].hp, 225);
});

test('1252 applies two-tier low-HP outgoing damage multiplier cleanly', () => {
  const ctx = (hp, maxHp = 400) => ({hook: 'outgoing', self: {hp, maxHp}, ampAddPct: 0, ampExtraMuls: [], outgoingMul: 1});
  const def = SKILL_EFFECTS.get(1252);
  const full = ctx(400);
  assert.equal(def.apply(full, [2, 1.5, 4, 2.5]), false);
  assert.equal(full.ampAddPct, 0);

  const mid = ctx(150); // < 1/2, >= 1/4 -> 1.5x (+50%)
  assert.equal(def.apply(mid, [2, 1.5, 4, 2.5]), true);
  assert.equal(mid.ampAddPct, 50);

  const low = ctx(80); // < 1/4 -> 2.5x (+150%)
  assert.equal(def.apply(low, [2, 1.5, 4, 2.5]), true);
  assert.equal(low.ampAddPct, 150);
});

test('728 deals turn-end direct max-HP fraction cut when self has a stat-up', () => {
  const bNoUp = lab({move: fx(728, [4], {Category: 4, Power: 0})});
  const sNoUp = stepBattle(bNoUp.state, [1, 2], bNoUp.data);
  assert.equal(sNoUp.fighters[1].hp, 300);
  assert.equal(sNoUp.fighters[0].effects.some(e => e.kind === 'pending'), false);

  const bUp = lab({move: fx(728, [4], {Category: 4, Power: 0})});
  bUp.state.fighters[0].stages.atk = 1;
  bUp.state.fighters[1].barrier = 200; // direct cut bypasses barrier
  const sUp = stepBattle(bUp.state, [1, 2], bUp.data);
  assert.equal(sUp.fighters[1].hp, 225);
  // Pending effect only runs for the current round, not future rounds.
  const sNext = stepBattle(sUp, [2, 2], bUp.data);
  assert.equal(sNext.fighters[1].hp, 225);
});
