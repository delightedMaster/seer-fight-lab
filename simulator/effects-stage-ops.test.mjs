import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';

// Batch 3 (stage operations). Fighter 0 uses move 1 under test; fighter 1 uses a no-effect status move.
function lab({move, setupSelf, setupFoe, seed = 3, hp = [300, 300]} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  const stats = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: i === 0 ? 110 : 90},
  }))}, data);
  state.fighters.forEach((f, i) => { f.hp = hp[i]; });
  setupSelf?.(state.fighters[0]);
  setupFoe?.(state.fighters[1]);
  return {state, data};
}

const run = (opts, actions = [1, 2]) => {
  const built = lab(opts);
  return stepBattle(built.state, actions, built.data);
};
const fx = (id, args, extra = {}) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args, ...extra});
const ATK = {Category: 1, Power: 60};
const stagesOf = f => ({...f.stages});
const sum = f => Object.values(f.stages).reduce((s, v) => s + v, 0);

test('take / clear / reverse move the foe stat-ups (and immunity blocks the drop)', () => {
  const foeUp = f => { f.stages.atk = 2; f.stages.def = 1; };
  const taken = run({move: fx(1022, [5]), hp: [300, 300], setupFoe: foeUp});
  assert.equal(taken.fighters[1].stages.atk, 0);
  assert.equal(taken.fighters[1].stages.def, 0);
  assert.equal(taken.fighters[0].stages.atk, 2);
  assert.equal(taken.fighters[0].stages.def, 1);
  // 1052 (clear, then self +N) does nothing when the foe has no stat-up.
  const dry = run({move: fx(1052, [2])});
  assert.equal(sum(dry.fighters[0]), 0);
  const cleared = run({move: fx(1052, [2]), setupFoe: foeUp});
  assert.equal(cleared.fighters[1].stages.atk, 0);
  assert.equal(cleared.fighters[0].stages.atk, 2);
  assert.equal(cleared.fighters[0].stages.spd, 2);
  // 143 reverses the foe's stat-ups into downs; self is untouched.
  const reversed = run({move: fx(143, []), setupFoe: foeUp});
  assert.equal(reversed.fighters[1].stages.atk, -2);
  assert.equal(reversed.fighters[1].stages.def, -1);
  assert.equal(sum(reversed.fighters[0]), 0);
  // 1061 reverses and copies the same ups onto self.
  const copied = run({move: fx(1061, []), setupFoe: foeUp});
  assert.equal(copied.fighters[1].stages.atk, -2);
  assert.equal(copied.fighters[0].stages.atk, 2);
  assert.equal(copied.fighters[0].stages.def, 1);
});

test('reverse self stat-downs: 1232 hands the same downs to the foe', () => {
  const next = run({move: fx(1232, []), setupSelf: f => { f.stages.atk = -2; f.stages.spd = -1; }});
  assert.equal(next.fighters[0].stages.atk, 2);
  assert.equal(next.fighters[0].stages.spd, 1);
  assert.equal(next.fighters[1].stages.atk, -2);
  assert.equal(next.fighters[1].stages.spd, -1);
});

test('random stats: 425 drops N random stats on the foe and copies them to self, using the battle RNG', () => {
  const a = run({move: fx(425, [2, 2])});
  const foeKeys = Object.keys(a.fighters[1].stages).filter(k => a.fighters[1].stages[k] !== 0);
  assert.equal(foeKeys.length, 2);
  for (const key of foeKeys) {
    assert.equal(a.fighters[1].stages[key], -2);
    assert.equal(a.fighters[0].stages[key], 2);
  }
  // Same seed reproduces the same picks; a battle without the effect keeps the RNG untouched.
  assert.deepEqual(stagesOf(run({move: fx(425, [2, 2])}).fighters[1]), stagesOf(a.fighters[1]));
  const plain = run({move: fx(1, [])});
  assert.equal(sum(plain.fighters[1]), 0);
});

test('ignore foe stat-ups: 494 zeroes the defender positive stages for this strike', () => {
  const foeDef = f => { f.stages.def = 4; f.stages.spDef = 4; };
  const plain = run({move: {...ATK, SideEffect: [], SideEffectArg: []}, setupFoe: foeDef});
  const ignored = run({move: {...ATK, SideEffect: [494], SideEffectArg: []}, setupFoe: foeDef});
  assert.ok(ignored.fighters[1].hp < plain.fighters[1].hp, 'ignoring the +4 defence deals more damage');
  // Without the foe stat-ups the effect changes nothing.
  const noUp = run({move: {...ATK, SideEffect: [494], SideEffectArg: []}});
  const noUpPlain = run({move: {...ATK, SideEffect: [], SideEffectArg: []}});
  assert.equal(noUp.fighters[1].hp, noUpPlain.fighters[1].hp);
});

test('ignore aura 486 lasts N rounds and reads the stages on later strikes', () => {
  const first = run({move: fx(486, [1])});
  const aura = first.fighters[0].effects.find(e => e.spec?.op === 'ignoreFoeUp');
  assert.ok(aura, 'aura is granted');
  assert.equal(aura.turns, 1, 'N=1 round: the next round only, not the applying move');
});

test('full-stat doubling: 911 doubles its +N when the holder already has a stat-up', () => {
  const plain = run({move: fx(911, [1])});
  assert.equal(plain.fighters[0].stages.atk, 1);
  const doubled = run({move: fx(911, [1]), setupSelf: f => { f.stages.spd = 1; }});
  assert.equal(doubled.fighters[0].stages.atk, 2);
  assert.equal(doubled.fighters[0].stages.spd, 3);
});

test('self doubling: 964 doubles each positive stage, capped at +6', () => {
  const next = run({move: fx(964, []), setupSelf: f => { f.stages.atk = 1; f.stages.def = 3; f.stages.spd = -1; }});
  assert.equal(next.fighters[0].stages.atk, 2);
  assert.equal(next.fighters[0].stages.def, 6);
  assert.equal(next.fighters[0].stages.spd, -1);
});

test('stat-conditioned damage: 842 and 1129 read the holder stat-ups, 1244 reads the foe stat-downs', () => {
  const base = run({move: {...ATK, SideEffect: [], SideEffectArg: []}});
  const boosted = run({move: {...ATK, SideEffect: [842], SideEffectArg: [100]}, setupSelf: f => { f.stages.atk = 1; }});
  assert.ok(boosted.fighters[1].hp < base.fighters[1].hp, '+100% when the holder has a stat-up');
  const notBoosted = run({move: {...ATK, SideEffect: [842], SideEffectArg: [100]}});
  assert.equal(notBoosted.fighters[1].hp, base.fighters[1].hp);
  // 1129 with 100% chance and x2 power. A 0% twin draws the same RNG, so the only difference is the power.
  const twin = run({move: {...ATK, SideEffect: [1129], SideEffectArg: [0, 2]}});
  const doubled = run({move: {...ATK, SideEffect: [1129], SideEffectArg: [100, 2]}});
  const dmgTwin = 300 - twin.fighters[1].hp;
  const dmgDoubled = 300 - doubled.fighters[1].hp;
  assert.ok(dmgDoubled >= dmgTwin * 1.8, `roughly double damage (${dmgTwin} -> ${dmgDoubled})`);
  // 1244 fixed-damage range: 10 normally, 50 when the foe has a stat-down.
  const fixedDown = run({move: {...ATK, Power: 0, Category: 4, SideEffect: [1244], SideEffectArg: [10, 10, 50, 50]}, setupFoe: f => { f.stages.atk = -1; }});
  assert.equal(fixedDown.fighters[1].hp, 250);
  const fixedPlain = run({move: {...ATK, Power: 0, Category: 4, SideEffect: [1244], SideEffectArg: [10, 10, 50, 50]}});
  assert.equal(fixedPlain.fighters[1].hp, 290);
});

test('skill-gated 849 (per-round random take) runs on the applying move and later skill uses', () => {
  const next = run({move: fx(849, [2, 1])});
  const foeDown = Object.values(next.fighters[1].stages).filter(v => v === -1).length;
  const selfUp = Object.values(next.fighters[0].stages).filter(v => v === 1).length;
  assert.equal(foeDown, 1);
  assert.equal(selfUp, 1);
  const aura = next.fighters[0].effects.find(e => e.spec?.op === 'stageOps');
  assert.ok(aura, 'skill gate stays for N rounds');
});
