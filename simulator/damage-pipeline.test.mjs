import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBattle,
  stepBattle,
  createRoundEffect,
  applyBlockGuards,
  applyShieldGuards,
} from './engine.mjs';
import {
  DAMAGE_PHASES,
  DAMAGE_CATEGORIES,
  PIPELINE_SOURCE_PHASES,
  runAttackDamagePipeline,
} from './damage-pipeline.mjs';
import {applySkillHook} from './effects/registry.mjs';
import {emit} from './traits/index.mjs';
import {compileSoulText} from './souls/compile.mjs';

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
    'GUARD_DETECT',
    'AMP',
    'AMP_EXTRA',
    'REDUCE_TRAIT',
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

  // Additive 40% + multiplicative effect 44 (50%): factor = (1 - 0.4) * 0.5 = 0.3
  const stComp = mkState({data: baseData});
  stComp.fighters[1].effects.push(
    createRoundEffect(44, [2]),
    {id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 40}},
  );
  assert.equal(lastRollDamage(stepBattle(stComp, [1, 201], baseData)), Math.floor(plainDmg * 0.6 * 0.5));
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

  // High-base move (> 120 pre-AMP) DOES trigger rhino's 50% reduction in REDUCE_PCT.
  const bigPlain = lastRollDamage(stepBattle(mkState({data}), [3, 201], data));
  assert.ok(bigPlain > 120);
  const bigRhino = lastRollDamage(stepBattle(mkState({data, traitsB: rhinoTrait}), [3, 201], data));
  assert.equal(bigRhino, Math.floor(bigPlain * 0.5));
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
