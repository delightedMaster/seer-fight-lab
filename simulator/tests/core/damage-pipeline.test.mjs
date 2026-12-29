// Consolidated test suite: damage-pipeline.test.mjs, damage-rounding.test.mjs, multihit-variable-power.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, createRoundEffect, applyBlockGuards, applyShieldGuards, cloneBattleState, attackRollRaw, accuracyStageMultiplier, applyCritDamage, stageMultiplier, isVariablePower} from '../../engine.mjs';
import {DAMAGE_PHASES, DAMAGE_CATEGORIES, PIPELINE_SOURCE_PHASES, runAttackDamagePipeline} from '../../damage-pipeline.mjs';
import {applySkillHook} from '../../effects/registry.mjs';
import {emit} from '../../traits/index.mjs';
import {compileSoulText} from '../../souls/compile.mjs';

describe('damage-pipeline', () => {
const STATS = {hp: 1000, atk: 120, def: 100, spAtk: 120, spDef: 100, spd: 120};
const TYPES = [{id: 1, en: ['normal']}, {id: 3, en: ['fire']}];
const RELATIONS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'fire', multiple: 1}]},
  {type: 'fire', Opponent: [{type: 'normal', multiple: 1}, {type: 'fire', multiple: 1}]},
];

function mkData(movesA, movesB = []) {
  const fill = (baseId, list) => {
    const out = [...list];
    while (out.length < 4) {
      const id = baseId + out.length + 1;
      out.push({ID: id, Name: `pad${id}`, Category: 4, Type: 1, MaxPP: 20, Power: 0, MustHit: true, SideEffect: [], SideEffectArg: []});
    }
    return out;
  };
  const aMoves = fill(100, movesA);
  const bMoves = fill(200, movesB);
  return {
    moves: [...aMoves, ...bMoves],
    effects: [],
    types: TYPES,
    relations: RELATIONS,
    monsters: [
      {ID: 1, DefName: 'A', Type: 1, stats: STATS, regularMoveIds: aMoves.map(m => m.ID), fifthMoveIds: []},
      {ID: 2, DefName: 'B', Type: 1, stats: STATS, regularMoveIds: bMoves.map(m => m.ID), fifthMoveIds: []},
    ],
  };
}

function mkState({data, statsA = {}, statsB = {}, traitsA = [], traitsB = [], eqA = null, seed = 1, boss = 0} = {}) {
  const s = createBattle({
    seed,
    boss,
    fighters: [
      {monsterId: 1, moveIds: data.monsters[0].regularMoveIds, stats: {...STATS, ...statsA}, ...(traitsA.length ? {traits: traitsA} : {}), ...(eqA ? {equipment: eqA} : {})},
      {monsterId: 2, moveIds: data.monsters[1].regularMoveIds, stats: {...STATS, ...statsB}, ...(traitsB.length ? {traits: traitsB} : {})},
    ],
  }, data);
  return s;
}

const lastRollDamage = state => [...state.events].reverse().find(e => typeof e.roll === 'number')?.damage ?? 0;

test('pipeline metadata covers the 11 Issue #41 phases in exact order', () => {
  assert.deepEqual(DAMAGE_PHASES, [
    'REDUCE_TRAIT',
    'GUARD_DETECT',
    'AMP',
    'AMP_EXTRA',
    'REDUCE_FLAT',
    'REDUCE_PCT',
    'FLOOR',
    'CAP',
    'BLOCK',
    'DETECT',
    'FINAL_CORRECT',
  ]);
  for (const phase of Object.values(PIPELINE_SOURCE_PHASES)) {
    assert.ok(DAMAGE_PHASES.includes(phase), `unknown phase ${phase}`);
    assert.ok(DAMAGE_CATEGORIES[phase], `missing category for ${phase}`);
  }
});

test('AMP sums generic boosts additively and AMP_EXTRA compounds multiplicatively', () => {
  const spdPair = {statsA: {hp: 1000, spd: 200}, statsB: {hp: 900, spd: 100}};
  const baseData = mkData([{ID: 1, Name: 'plain', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []}]);
  const baseDmg = lastRollDamage(stepBattle(mkState({data: baseData, ...spdPair}), [1, 201], baseData));

  // Generic skill amp 1360 (+50%) + soul/suit modifyOutgoing (+40% in AMP) => additive +90% = floor(base * 1.9)
  const out40 = compileSoulText('造成的伤害增加40%').rules;
  const genericData = mkData([{ID: 1, Name: 'amp', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [1360], SideEffectArg: [50]}]);
  const sGen = mkState({data: genericData, ...spdPair, traitsA: out40});
  const genDmg = lastRollDamage(stepBattle(sGen, [1, 201], genericData));
  assert.equal(genDmg, Math.floor(baseDmg * 1.9));

  // Generic 1360 (+50% -> ×1.5) + Extra 986 (+30% -> ×1.3) => floor(floor(base * 1.5) * 1.3)
  const mixedData = mkData([{ID: 1, Name: 'mix', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [1360, 986], SideEffectArg: [50, 30]}]);
  const sMix = mkState({data: mixedData, ...spdPair});
  const mixDmg = lastRollDamage(stepBattle(sMix, [1, 201], mixedData));
  assert.equal(mixDmg, Math.floor(Math.floor(baseDmg * 1.5) * 1.3));
});

test('REDUCE_FLAT runs before REDUCE_PCT (408 + 44 halving / 491)', () => {
  const data = mkData([
    {ID: 1, Name: 'hit', Category: 1, Type: 1, MaxPP: 20, Power: 120, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
  ]);
  const plainDmg = lastRollDamage(stepBattle(mkState({data}), [1, 201], data));

  // Defender has effect 50 (物攻减半 -> REDUCE_PCT ×0.5) and flat reduction 40 (REDUCE_FLAT -40).
  const state = mkState({data});
  state.fighters[1].effects.push(
    createRoundEffect(50, [2]),
    {id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 40}},
  );
  const dealt = lastRollDamage(stepBattle(state, [1, 201], data));
  const expectedNew = Math.floor((plainDmg - 40) * 0.5);
  const oldWrong = Math.floor(plainDmg * 0.5) - 40;
  assert.notEqual(expectedNew, oldWrong);
  assert.equal(dealt, expectedNew);
});

test('REDUCE_PCT additive slot clamps at 100% and compounds with multiplicative slot', () => {
  const baseData = mkData([{ID: 1, Name: 'hit', Category: 2, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []}]);
  const plainDmg = lastRollDamage(stepBattle(mkState({data: baseData}), [1, 201], baseData));

  // Two additive pct specs (60% + 60%) clamp to 100% -> 0 damage
  const stClamp = mkState({data: baseData});
  stClamp.fighters[1].effects.push(
    {id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 60}},
    {id: 127, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 60}},
  );
  assert.equal(lastRollDamage(stepBattle(stClamp, [1, 201], baseData)), 0);

  // Additive 40% + multiplicative effect 44 (50%): factor = (1 - 0.4) * 0.5 = 0.3 (减伤结果入算 ceil)
  const stComp = mkState({data: baseData});
  stComp.fighters[1].effects.push(
    createRoundEffect(44, [2]),
    {id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 40}},
  );
  assert.equal(lastRollDamage(stepBattle(stComp, [1, 201], baseData)), Math.ceil(Math.round(plainDmg * 0.6 * 0.5 * 1e9) / 1e9));
});

test('FLOOR (447) runs after REDUCE_FLAT/REDUCE_PCT, before CAP (125) and BLOCK (576)', () => {
  // Use 447 (floor 80) against effect 50 (halving) + flat 50: post-reduction < 80 -> raised to 80
  const floorData = mkData([
    {ID: 1, Name: 'floorHit', Category: 1, Type: 1, MaxPP: 20, Power: 80, MustHit: true, CritRate: 0, SideEffect: [447], SideEffectArg: [80]},
  ]);
  const sFloor = mkState({data: floorData});
  sFloor.fighters[1].effects.push(
    createRoundEffect(50, [2]),
    {id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 50}},
  );
  assert.equal(lastRollDamage(stepBattle(sFloor, [1, 201], floorData)), 80);

  // CAP 125(45) runs AFTER FLOOR 447(80) -> capped at 45
  const sCap = mkState({data: floorData});
  sCap.fighters[1].effects.push(
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 45}},
  );
  assert.equal(lastRollDamage(stepBattle(sCap, [1, 201], floorData)), 45);

  // BLOCK immuneBelow 70 runs AFTER FLOOR 447(80): without 447 reduced hit < 70 is immune; with 447(80) >= 70 lands
  const sBlock = mkState({data: floorData});
  sBlock.fighters[1].effects.push(
    createRoundEffect(50, [2]),
    {id: 576, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', immuneBelow: 70}},
  );
  assert.equal(lastRollDamage(stepBattle(sBlock, [1, 201], floorData)), 80);
});

test('697 ignores CAP (125) even with FLOOR (447) active', () => {
  const data = mkData([
    {ID: 1, Name: 'capTest', Category: 1, Type: 1, MaxPP: 20, Power: 120, MustHit: true, CritRate: 0, SideEffect: [697], SideEffectArg: []},
    {ID: 2, Name: 'no697', Category: 1, Type: 1, MaxPP: 20, Power: 120, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 3, Name: 'floorCap697', Category: 1, Type: 1, MaxPP: 20, Power: 60, MustHit: true, CritRate: 0, SideEffect: [447, 697], SideEffectArg: [90]},
  ]);
  const sBlocked = mkState({data});
  sBlocked.fighters[1].effects.push({id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 30}});
  assert.equal(lastRollDamage(stepBattle(sBlocked, [2, 201], data)), 30);

  const sPierce = mkState({data});
  sPierce.fighters[1].effects.push({id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 30}});
  const pierced = stepBattle(sPierce, [1, 201], data);
  assert.ok(lastRollDamage(pierced) > 100);
  assert.ok(pierced.events.some(e => e.text.includes('无视了伤害上限限制')));

  // Floor 90 + cap 30 + 697 => lands >= 90 instead of 30
  const sFloorPierce = mkState({data});
  sFloorPierce.fighters[1].effects.push(
    createRoundEffect(50, [2]),
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 30}},
  );
  assert.equal(lastRollDamage(stepBattle(sFloorPierce, [3, 201], data)), 90);
});

test('GUARD_DETECT (犀牛类阈值) reads pre-AMP damage so 693 bypasses threshold', () => {
  // Defender threshold: incoming > 120 reduces damage by 50% (Rhino-style GUARD_DETECT).
  // Base move power=80 deals ~70-85 pre-AMP (below 120 threshold).
  const data = mkData([
    {ID: 1, Name: 'arm693', Category: 4, Type: 1, MaxPP: 20, Power: 0, MustHit: true, SideEffect: [693], SideEffectArg: [2, 100]},
    {ID: 2, Name: 'strike', Category: 1, Type: 1, MaxPP: 20, Power: 80, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 3, Name: 'bigStrike', Category: 1, Type: 1, MaxPP: 20, Power: 160, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
  ]);
  const rhinoTrait = [{
    hook: 'modifyIncoming',
    if: [{op: 'incomingCompare', value: 120, compare: 'gt'}],
    then: [{op: 'mulIncoming', pct: -50}],
  }];

  // Turn 1 plain baseline (same RNG schedule as armed battle): deals < 120 pre-AMP.
  let stNoRhino = mkState({data});
  stNoRhino = stepBattle(stNoRhino, [1, 201], data);
  const dmgNoRhinoT2 = lastRollDamage(stepBattle(stNoRhino, [2, 201], data));
  assert.ok(dmgNoRhinoT2 > 180, `2x base exceeds 120 threshold (got ${dmgNoRhinoT2})`);

  // Turn 1 arm 693 (+100%); Turn 2 strike => GUARD_DETECT reads pre-AMP < 120 so rhino does NOT reduce!
  let st = mkState({data, traitsB: rhinoTrait});
  st = stepBattle(st, [1, 201], data);
  st = stepBattle(st, [2, 201], data);
  assert.equal(lastRollDamage(st), dmgNoRhinoT2);

  // High-base move (> 120 pre-AMP) DOES trigger rhino's 50% reduction in REDUCE_PCT (减伤结果入算 ceil).
  const bigPlain = lastRollDamage(stepBattle(mkState({data}), [3, 201], data));
  assert.ok(bigPlain > 120);
  const bigRhino = lastRollDamage(stepBattle(mkState({data, traitsB: rhinoTrait}), [3, 201], data));
  assert.equal(bigRhino, Math.ceil(bigPlain * 0.5));
});

test('skillNegated (打盔 / beforeFoeSkill) skips entire pipeline and preserves 811/1202/1265 charges', () => {
  const data = mkData([
    {ID: 1, Name: 'attack', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
  ]);
  const lionHelm = [{hook: 'beforeFoeSkill', op: 'negateFoeSkill', scope: 'all'}];
  const state = mkState({data, traitsB: lionHelm});
  state.fighters[1].shield = 50;
  state.fighters[1].effects.push(
    createRoundEffect(46, [1]),
    createRoundEffect(49, [30]),
    {id: 1265, kind: 'turn', turns: null, spec: {op: 'incoming', kind: 'attack', pct: 50, left: 1}},
    {id: 1202, kind: 'turn', turns: null, spec: {op: 'incoming', kind: 'attack', flat: 40, left: 2}},
    {id: 811, kind: 'turn', turns: null, spec: {op: 'incoming', kind: 'attack', flat: 99, left: 1}},
  );
  const after = stepBattle(state, [1, 201], data);
  assert.equal(after.fighters[1].hp, 1000);
  assert.equal(after.fighters[1].shield, 50);
  assert.equal(after.fighters[1].effects.find(e => e.id === 46)?.hits, 1);
  assert.equal(after.fighters[1].effects.find(e => e.id === 49)?.shield, 30);
  assert.equal(after.fighters[1].effects.find(e => e.id === 1265)?.spec?.left, 1);
  assert.equal(after.fighters[1].effects.find(e => e.id === 1202)?.spec?.left, 2);
  assert.equal(after.fighters[1].effects.find(e => e.id === 811)?.spec?.left, 1);
});

test('damageSuppress interrupts BLOCK and DETECT without suppressing MITIGATE (REDUCE/CAP), FLOOR, or shield', () => {
  const target = {
    name: 'T', hp: 1000, maxHp: 1000, shield: 10, barrier: 0,
    attackImmuneHits: 1, attackImmuneTurns: 0, attackDamageImmuneHits: 0, attackDamageImmuneTurns: 0,
    traits: [],
    effects: [
      createRoundEffect(46, [1]),
      createRoundEffect(49, [5]),
      {id: 21, kind: 'turn', turns: 2, spec: {op: 'damageReflect', divisor: 2}},
      {id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 20}},
      {id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}},
      {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 35}},
      {id: 576, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', immuneBelow: 999}},
    ],
  };
  const self = {name: 'A', hp: 1000, maxHp: 1000, effects: [], traits: [], statuses: []};
  const move = {ID: 1, Category: 1, Type: 1, Power: 100};
  const logs = [];
  const log = t => logs.push(t);
  let reflected = false;

  const pipe = runAttackDamagePipeline({
    baseAmount: 100,
    self,
    target,
    move,
    effects: [],
    data: {types: TYPES},
    state: {},
    turn: 0,
    side: 0,
    order: [0, 1],
    random: () => 0.5,
    log,
    strike: {damageSuppress: true},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit,
    applySkillHook,
    applyBlockGuards,
    applyShieldGuards,
    damage: () => { reflected = true; return 10; },
  });

  // Mitigation still runs: (100 - 20) * 0.5 = 40 -> cap 35; BLOCK (attackImmune / 46 / 576) suppressed;
  // FINAL_CORRECT shields (49:5 + shield:10 = 15) still absorb -> 35 - 15 = 20!
  assert.equal(pipe.phases.REDUCE_FLAT, 80);
  assert.equal(pipe.phases.REDUCE_PCT, 40);
  assert.equal(pipe.phases.CAP, 35);
  assert.equal(pipe.phases.BLOCK, 35);
  assert.equal(pipe.canReflect, false);
  assert.equal(pipe.amount, 20);
  assert.equal(target.attackImmuneHits, 1);
  assert.equal(target.effects.find(e => e.id === 46)?.hits, 1);
  assert.equal(reflected, false);
});

test('variablePower (118) keeps 693 (AMP_EXTRA) and status 23 active while ignoring 53 (AMP) and trait', () => {
  const data = mkData([
    {ID: 1, Name: 'varHit', Category: 1, Type: 1, MaxPP: 20, Power: 80, MustHit: true, CritRate: 0, SideEffect: [118], SideEffectArg: [100, 100]},
    {ID: 2, Name: 'plain100', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [], SideEffectArg: []},
  ]);
  // Compare varHit without buffs vs varHit with 53/trait (ignored) + 693/status23 (kept).
  // (118 calls random once when rolling between [lo, hi], so compare two varHit runs on identical seed.)
  const baseVar = lastRollDamage(stepBattle(mkState({data}), [1, 201], data));
  const plainDmg = lastRollDamage(stepBattle(mkState({data}), [2, 201], data));

  // Give A effect 53 (generic +100% AMP, skipped) + effect 693 (+50% AMP_EXTRA, KEPT) + trait (+40% AMP, skipped)
  // Give B status 23 (致命诅咒 1.5x AMP_EXTRA, KEPT)
  const out40 = compileSoulText('造成的伤害增加40%').rules;
  const st = mkState({data, traitsA: out40});
  st.fighters[0].effects.push(
    {id: 53, kind: 'turn', turns: 2, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}},
    {id: 693, kind: 'turn', turns: 2, spec: {op: 'outgoingMul', a: 1.5, attacksOnly: true, extra: true}},
  );
  st.fighters[1].statuses.push({id: 23, turns: 2});
  const dealt = lastRollDamage(stepBattle(st, [1, 201], data));
  // 变威力 ignores 53 and trait (AMP), retains 693 (1.5) * status 23 (1.5) = floor(baseVar * 2.25)
  assert.equal(dealt, Math.floor(baseVar * 1.5 * 1.5));
  assert.ok(baseVar > 0 && plainDmg > 0);
});

test('FINAL_CORRECT shields run after CAP/BLOCK and 1568 skips resource shield while still hitting 49', () => {
  const data = mkData([
    {ID: 1, Name: 'ignoreShieldHit', Category: 1, Type: 1, MaxPP: 20, Power: 100, MustHit: true, CritRate: 0, SideEffect: [1568], SideEffectArg: []},
  ]);
  const st = mkState({data});
  st.fighters[1].shield = 200;
  st.fighters[1].effects.push(
    {id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 60}},
    createRoundEffect(49, [25]),
  );
  const next = stepBattle(st, [1, 201], data);
  // CAP caps incoming to 60 -> FINAL_CORRECT skips shield(200) due to 1568, hits 49(25) -> deals 35
  assert.equal(lastRollDamage(next), 35);
  assert.equal(next.fighters[1].shield, 200);
  assert.equal(next.fighters[1].effects.find(e => e.id === 49), undefined);
});

test('时点一览 §5.1: soul unconditional flatIncoming runs after REDUCE_PCT, preReduceFloor runs before REDUCE_PCT, and convertAttackDamage runs in BLOCK before shield', () => {
  // 1) 魂印无条件点数减伤在百分比减伤之后：base=200，50% 减伤 -> 100，魂印点数减伤 30 -> 70（而非 (200-30)*0.5 = 85）
  const targetFlat = {
    name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0,
    traits: [{hook: 'modifyIncoming', op: 'flatIncoming', n: 30}],
    effects: [{id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}}],
  };
  const selfPlain = {name: 'A', hp: 1000, maxHp: 1000, effects: [], traits: [], statuses: []};
  const move = {ID: 1, Category: 1, Type: 1, Power: 100};
  const pipeFlat = runAttackDamagePipeline({
    baseAmount: 200, self: selfPlain, target: targetFlat, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1, incomingFlat: 0, reduceAddPct: 0}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeFlat.amount, 70, 'soul flatIncoming (30) must apply after 50% REDUCE_PCT: 200*0.5 - 30 = 70');

  // 2) 新保底伤害 (preReduceFloor) 晚于增伤、早于减伤：base=100 -> preReduceFloor 300 -> 50% 减伤 -> 150
  const targetPct = {
    name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0, traits: [],
    effects: [{id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}}],
  };
  const pipeFloor = runAttackDamagePipeline({
    baseAmount: 100, self: selfPlain, target: targetPct, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {preReduceFloor: 300},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeFloor.amount, 150, 'preReduceFloor (300) runs before 50% REDUCE_PCT -> 150');

  // 3) 伤转体 (convertAttackDamage) 在 BLOCK 阶段运行，早于护盾结算且受 damageSuppress 打断
  const targetConv = {
    name: 'T', hp: 500, maxHp: 1000, shield: 80, barrier: 0, traits: [],
    effects: [{id: 128, kind: 'turn', turns: 2, spec: {op: 'convertAttackDamage'}}],
  };
  const pipeConv = runAttackDamagePipeline({
    baseAmount: 120, self: selfPlain, target: targetConv, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeConv.convertedToHeal, 120);
  assert.equal(pipeConv.amount, 0);
  assert.equal(targetConv.shield, 80, 'shield must not be consumed when convertAttackDamage triggers in BLOCK');

  const pipeSuppressed = runAttackDamagePipeline({
    baseAmount: 120, self: selfPlain, target: targetConv, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {damageSuppress: true},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeSuppressed.convertedToHeal, 0);
  assert.equal(pipeSuppressed.amount, 40, 'damageSuppress disables convertAttackDamage so shield absorbs 80 and 40 lands');
  assert.equal(targetConv.shield, 0);

  // 4) 次数型伤转体 (如 1343 御·幻羽神涤 hits:1) 触发后必须消耗次数，第二次受击不再转体
  const targetHitConv = {
    name: 'T', hp: 500, maxHp: 1000, shield: 0, barrier: 0, traits: [],
    effects: [{id: 1343, kind: 'turn', turns: null, hits: 1, spec: {op: 'convertAttackDamage'}}],
  };
  const pipeHit1 = runAttackDamagePipeline({
    baseAmount: 150, self: selfPlain, target: targetHitConv, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeHit1.convertedToHeal, 150);
  assert.equal(pipeHit1.amount, 0);
  assert.equal(targetHitConv.effects.length, 0, 'hits=1 convertAttackDamage must be removed after 1 hit');
  const pipeHit2 = runAttackDamagePipeline({
    baseAmount: 150, self: selfPlain, target: targetHitConv, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeHit2.convertedToHeal, 0, 'second attack must not convert to heal once hits=1 is spent');
  assert.equal(pipeHit2.amount, 150);
});

test('时点一览 §5.1 早期管线: 衰弱 → 坚硬 → 犀牛(GUARD_DETECT) → 强袭/精神 → 通用增伤(AMP) → 额外增伤(AMP_EXTRA) 与减伤入算', () => {
  const selfPlain = {name: 'A', hp: 1000, maxHp: 1000, effects: [], traits: [], statuses: []};
  const move = {ID: 1, Category: 1, Type: 1, Power: 100};
  const rhino110 = [{
    hook: 'modifyIncoming',
    if: [{op: 'incomingCompare', value: 110, compare: 'gt'}],
    then: [{op: 'mulIncoming', pct: -50}],
  }];

  // 1) 衰弱 (status 11, 2回合=1.5x) 在 GUARD_DETECT 之前：base=100 -> 衰弱 150 > 110 触发犀牛 -50% -> ceil(150 * 0.5) = 75
  const targetWeak = {name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0, traits: rhino110, effects: [], statuses: [{id: 11, turns: 2}]};
  const pipeWeak = runAttackDamagePipeline({
    baseAmount: 100, self: selfPlain, target: targetWeak, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1, incomingFlat: 0, reduceAddPct: 0}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeWeak.phases.REDUCE_TRAIT, 150);
  assert.equal(pipeWeak.phases.GUARD_DETECT, 150);
  assert.equal(pipeWeak.amount, 75, '衰弱将红伤推高至 150 > 110，触发犀牛 -50% 减伤');

  // 2) 坚硬 (-10%) 在 GUARD_DETECT 之前：base=120 -> 坚硬 108 <= 110 不触发犀牛，最终保持 108
  const targetHard = {name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0, characteristic: 'jianying', traits: rhino110, effects: [], statuses: []};
  const pipeHard = runAttackDamagePipeline({
    baseAmount: 120, self: selfPlain, target: targetHard, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1, incomingFlat: 0, reduceAddPct: 0}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeHard.phases.REDUCE_TRAIT, 108);
  assert.equal(pipeHard.phases.GUARD_DETECT, 108);
  assert.equal(pipeHard.amount, 108, '坚硬先于犀牛判红伤：120 -> 108 <= 110 避开犀牛减伤');

  // 3) 强袭 (+8%) 在 GUARD_DETECT 之后、通用增伤 (AMP) 之前：base=105 <= 110 不触发犀牛，强袭 floor(105*1.08)=113，再通用 +50% -> floor(113*1.5)=169
  const selfQiang = {...selfPlain, characteristic: 'qiangxi'};
  const targetRhinoOnly = {name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0, traits: rhino110, effects: [], statuses: []};
  const pipeQiang = runAttackDamagePipeline({
    baseAmount: 105, self: selfQiang, target: targetRhinoOnly, move, effects: [],
    data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {ampAddPct: 50},
    effectContext: () => ({incoming: 0, incomingMul: 1, incomingFlat: 0, reduceAddPct: 0}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  });
  assert.equal(pipeQiang.phases.GUARD_DETECT, 105);
  assert.equal(pipeQiang.phases.AMP, Math.floor(Math.floor(105 * 1.08) * 1.5));
  assert.equal(pipeQiang.amount, 169);

  // 4) 通用减伤结果入算 (ceil) 且无 IEEE-754 浮点漂移（101 * 0.5 -> 51；100 * (1 - 70%) -> 30 而非 31）
  const runPct = (base, pct) => runAttackDamagePipeline({
    baseAmount: base, self: selfPlain,
    target: {name: 'T', hp: 1000, maxHp: 1000, shield: 0, barrier: 0, traits: [], effects: [{id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct}}]},
    move, effects: [], data: {types: TYPES}, state: {}, turn: 0, side: 0, order: [0, 1],
    random: () => 0.5, log: () => {}, strike: {},
    effectContext: () => ({incoming: 0, incomingMul: 1, incomingFlat: 0, reduceAddPct: 0}),
    emit, applySkillHook, applyBlockGuards, applyShieldGuards, damage: () => 0,
  }).amount;
  assert.equal(runPct(101, 50), 51, '减伤结果入算：101 减 50% 余 51');
  assert.equal(runPct(100, 70), 30, '100 减 70% 精确等于 30（无 0.30000000000000004 浮点漂移）');
});
});

describe('damage-rounding', () => {
// Step-wise attack rounding, accuracy negative stages and 暴击抗性 (docs/community-projects-survey.md, "发现的差异" 1–3).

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
});

describe('multihit-variable-power', () => {
// Multi-hit = one damage formula ×N (official note L99, via simulation-battle-system) and
// variable-power recompute rules (PVE 百科「变威力」; official note L128). Synthetic data.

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
});
