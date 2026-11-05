// Step-wise attack rounding, accuracy negative stages and 暴击抗性 (docs/community-projects-survey.md, "发现的差异" 1–3).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, cloneBattleState, attackRollRaw, accuracyStageMultiplier, applyCritDamage, stageMultiplier} from './engine.mjs';

// Hand check for attackRollRaw(level=100, power=100, atk=301, def=200, factor=2, stab=1, roll=R/255):
//   B = (0.4×100+2)×100×301/200/50 + 2 = 42×100×301/200/50 + 2 = 126.42 + 2 = 128.42   (unrounded)
//   T = floor(B × 2 × 1) = floor(256.84) = 256
//   step rounding:   V = floor(256 × 217 / 255) = floor(55552/255) = floor(217.85) = 217
//   single rounding: floor(256.84 × 217 / 255) = floor(55734.28/255) = floor(218.56) = 218   (the old formula)
//   R = 236: V = floor(256 × 236 / 255) = floor(236.92) = 236; single = floor(237.7) = 237
//   R = 255: V = floor(256 × 255 / 255) = 256; single = 256 (no difference at full roll)
const hit = (roll, outgoingMul = 1, factor = 2) => attackRollRaw(100, 100, 301, 200, factor, 1, roll, outgoingMul);
const singleFloor = (roll, factor = 2) => Math.floor((((100 * 0.4 + 2) * 100 * 301 / 200 / 50 + 2) * factor * 1) * roll);

test('attackRollRaw floors the type-modified base before the roll (step rounding)', () => {
  assert.equal(hit(217 / 255), 217);
  assert.equal(singleFloor(217 / 255), 218);            // old single-floor result differs by 1
  assert.equal(hit(236 / 255), 236);
  assert.equal(singleFloor(236 / 255), 237);
});

test('attackRollRaw at roll 255/255 and 217/255 boundaries', () => {
  assert.equal(hit(255 / 255), 256);                    // T × 255/255 = T
  assert.equal(hit(217 / 255), 217);                    // lowest roll, same vector as above
  assert.equal(hit(255 / 255), Math.floor(256 * 255 / 255));
});

test('attackRollRaw step rounding with factor 1 and a non-integer base', () => {
  // B = 128.42, T = floor(128.42) = 128, V = floor(128 × 217/255) = floor(108.92) = 108; single floor would be 109.
  assert.equal(attackRollRaw(100, 100, 301, 200, 1, 1, 217 / 255, 1), 108);
  assert.equal(Math.floor((((100 * 0.4 + 2) * 100 * 301 / 200 / 50 + 2) * 1 * 1) * 217 / 255), 109);
});

test('attackRollRaw keeps outgoingMul after the roll and unrounded', () => {
  assert.equal(hit(217 / 255, 0.5), 108.5);             // 217 × 0.5, callers floor it
  assert.equal(hit(217 / 255, 1), 217);                 // 1 is a no-op
});

test('attackRollRaw zero type factor stays zero', () => {
  assert.equal(attackRollRaw(100, 100, 301, 200, 0, 1, 217 / 255, 1), 0);
});

test('accuracyStageMultiplier: positive stages match stageMultiplier', () => {
  for (let n = 0; n <= 6; n++) assert.equal(accuracyStageMultiplier(n), stageMultiplier(n));
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(accuracyStageMultiplier), [1, 1.5, 2, 2.5, 3, 3.5, 4]);
});

test('accuracyStageMultiplier: negative stages use the fixed 85/70/55/45/35/25% table', () => {
  assert.deepEqual([-1, -2, -3, -4, -5, -6].map(accuracyStageMultiplier), [0.85, 0.70, 0.55, 0.45, 0.35, 0.25]);
});

test('accuracyStageMultiplier clamps beyond ±6', () => {
  assert.equal(accuracyStageMultiplier(-7), 0.25);
  assert.equal(accuracyStageMultiplier(-100), 0.25);
  assert.equal(accuracyStageMultiplier(7), 4);
  assert.equal(accuracyStageMultiplier(100), 4);
});

test('applyCritDamage: 100 base, 35% resist gives 130 (×2 first, then resist)', () => {
  assert.equal(applyCritDamage(100, 0, 35), 130);
  assert.equal(applyCritDamage(100, 0, 0), 200);
  assert.equal(applyCritDamage(100, 0, 100), 0);
});

test('applyCritDamage: crit damage percent applies before resist, floors each step', () => {
  assert.equal(applyCritDamage(100, 50, 0), 250);       // ×2.5
  assert.equal(applyCritDamage(100, 50, 35), 162);      // floor(250 × 65/100) = floor(162.5)
  assert.equal(applyCritDamage(101, 0, 35), 131);       // floor(202 × 65/100) = floor(131.3)
});

// Validation through createBattle, using the same synthetic-data pattern as soul-batch-damage.test.mjs
// (no seer-data-lab checkout needed).
const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const MOVES = [
  {ID: 1, Name: '物攻', Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Category: 2, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '属性', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '物攻2', Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
const PET = 901, FOE = 902;
const data = {moves: MOVES.map(m => ({...m})), effects: [], types: [{id: 1, en: ['normal']}],
  relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
  monsters: [PET, FOE].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
const battle = (critResist) => createBattle({seed: 11, fighters: [
  {monsterId: PET, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}, ...(critResist === undefined ? {} : {critResist})},
  {monsterId: FOE, stats: {...BASE}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
]}, data);

test('createBattle defaults critResist to 0 and accepts 0..100', () => {
  assert.equal(battle().fighters[0].critResist, 0);
  assert.equal(battle(0).fighters[0].critResist, 0);
  assert.equal(battle(35).fighters[0].critResist, 35);
  assert.equal(battle(100).fighters[0].critResist, 100);
});

test('cloneBattleState keeps critResist (strategy search clones states)', () => {
  assert.equal(cloneBattleState(battle(35)).fighters[0].critResist, 35);
  assert.equal(cloneBattleState(battle()).fighters[0].critResist, 0);
});

test('createBattle rejects critResist outside integer 0..100', () => {
  for (const bad of [-1, 101, 35.5, '35', NaN]) {
    assert.throws(() => battle(bad), {message: '暴击抗性需为 0–100'});
  }
});
