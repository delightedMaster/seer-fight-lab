// Multi-hit = one damage formula ×N (official note L99, via simulation-battle-system) and
// variable-power recompute rules (PVE 百科「变威力」; official note L128). Synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, isVariablePower} from './engine.mjs';

const BASE = {hp: 5000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const mv = (ID, o = {}) => ({ID, Name: 'm' + ID, Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...o});
const idle = [mv(2, {Category: 4, Power: 0}), mv(3, {Category: 4, Power: 0}), mv(4, {Category: 4, Power: 0})];
function hit(attack, setup = () => {}, seed = 7) {
  const moves = [attack, ...idle];
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [901, 902].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const s = createBattle({seed, fighters: [901, 902].map((id, i) => ({monsterId: id, stats: {...BASE, spd: i ? 90 : 110}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, experimental: true}))}, data);
  setup(s);
  const next = stepBattle(s, [1, 2], data);
  return {next, dealt: s.fighters[1].hp - next.fighters[1].hp, events: next.events};
}

test('isVariablePower: an attack whose hit effects changed the configured power', () => {
  assert.equal(isVariablePower({Category: 1}, 100, 100), false);
  assert.equal(isVariablePower({Category: 2}, 100, 80), true);
  assert.equal(isVariablePower({Category: 4}, 0, 50), false);
});

test('multi-hit deals the single-hit damage ×N with one roll and one damage line', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const one = hit(mv(1), () => {}, seed), three = hit(mv(1, {AtkNum: 3}), () => {}, seed);
    if (one.events.some(e => e.crit)) continue;
    assert.equal(three.dealt, one.dealt * 3, `seed ${seed}`);
    assert.equal(three.events.filter(e => e.hits === 3).length, 1);
  }
});

test('multi-hit: one crit check covers the whole strike', () => {
  // A timed must-crit grant would crit every separately rolled hit; ×N resolves one crit.
  const crit = hit(mv(1, {AtkNum: 3}), s => { s.fighters[0].mustCritTurns = 2; });
  assert.equal(crit.events.filter(e => e.text.includes('打出致命一击')).length, 1);
});

// 118 [80, 80] sets the power to 80: a variable-power attack. Same seed → same roll.
const VAR = mv(1, {SideEffect: [118], SideEffectArg: [80, 80]});
// 431 doubles the configured power when the foe has a stat drop: variable only when it fires.
const DOUBLE = mv(1, {Power: 50, SideEffect: [431], SideEffectArg: []});
const foeDown = s => { s.fighters[1].stages.spd = -1; };
const FIXED80 = mv(1, {Power: 80});
const burned = s => { s.fighters[0].statuses.push({id: 3, turns: 3}); };

test('variable power ignores burn power halving; a fixed-power attack is still halved', () => {
  assert.equal(hit(VAR, burned).dealt, hit(VAR).dealt);
  assert.ok(hit(FIXED80, burned).dealt < hit(FIXED80).dealt);
  // A multiplying power effect is not cut by burn either once it changes the power.
  assert.equal(hit(DOUBLE, s => { foeDown(s); burned(s); }).dealt, hit(DOUBLE, foeDown).dealt);
  assert.ok(hit(DOUBLE, burned).dealt < hit(DOUBLE).dealt, 'not triggered: fixed power, burn halves');
});

test('variable power ignores the attacker\'s earlier round boost aura (effect 53)', () => {
  const boosted = s => { s.fighters[0].effects.push({id: 53, kind: 'turn', turns: 3, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}}); };
  assert.equal(hit(VAR, boosted).dealt, hit(VAR).dealt);
  assert.ok(hit(FIXED80, boosted).dealt > hit(FIXED80).dealt);
});

test('variable-power crit breaks the defence stage before the damage is settled', () => {
  const crit = s => { s.fighters[0].mustCritHits = 1; };
  const raisedDef = s => { crit(s); s.fighters[1].stages.def = 2; };
  // Variable: break first, so +2 defence does not reduce this crit.
  assert.equal(hit(VAR, raisedDef).dealt, hit(VAR, crit).dealt);
  // Fixed power: the crit is settled on +2 defence and breaks afterwards.
  assert.ok(hit(FIXED80, raisedDef).dealt < hit(FIXED80, crit).dealt);
  assert.equal(hit(VAR, raisedDef).next.fighters[1].stages.def, 0);
  assert.equal(hit(FIXED80, raisedDef).next.fighters[1].stages.def, 0);
});
