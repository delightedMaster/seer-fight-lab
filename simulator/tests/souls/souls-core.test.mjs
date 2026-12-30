// Consolidated test suite: traits.test.mjs, souls.test.mjs, soul-families.test.mjs, soul-team-defaults.test.mjs, soul-text-overrides.test.mjs, soul-turn-start-execute.test.mjs, soul-use-timing.test.mjs, soul-wing-of-rebirth.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects, clearRoundEffects} from '../../engine.mjs';
import {analyzeStrategy, legalActions, compactData, partitionCells, mergeCells, assembleStrategy} from '../../strategy.mjs';
import {SKILL_EFFECTS, applySkillHook, invokeSkillEffect} from '../../effects/registry.mjs';
import {traitApprox, traitsForIcons, traitBlocks} from '../../traits/index.mjs';
import {testPredicate} from '../../traits/predicates.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {buildSoulCatalog} from '../../souls/catalog.mjs';
import {loadData, loadSoulData} from '../../data.mjs';
import {buildCatalog} from '../../catalog.mjs';
import {makeBattleRecord, replayBattleRecord} from '../../records.mjs';
import {traitsForIcons as traitsForIcons__s1} from '../../traits/effect-map.mjs';
import {compileSoulText, compatibleDescriptions} from '../../souls/compile.mjs';
import {soulCoverage} from '../../audit-souls.mjs';
import {BAG_ALLIES_ASSUMPTION, PARTNER_ASSUMPTION} from '../../souls/grammar-team.mjs';
import {SOUL_TEXT_OVERRIDES} from '../../souls/text-overrides.mjs';
import {gloryLayers} from '../../effects/ops.mjs';

describe('traits', () => {
const MIGRATED = [10, 11, 12, 14, 15, 16, 29, 33, 43, 94, 180, 570, 641, 831, 847, 1315, 1342];
const ADDED = [102, 466, 471, 499, 505, 521, 583, 626, 691, 699, 749, 846, 870, 963, 977, 978, 1005, 1145, 1148, 1254, 1902, 1925, 1938, 1955, 2181, 2183];
const MISSING = [2061, 2082, 2323, 2340];

function lab(opts = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: opts.category ?? 4, Type: 1, MaxPP: 20,
    Power: opts.power ?? 0, Priority: opts.priority ?? 0, MustHit: opts.mustHit ?? true, Accuracy: opts.accuracy ?? 100, CritRate: opts.crit ?? 0,
    SideEffect: [], SideEffectArg: [],
  }));
  for (const spec of opts.moves ?? []) Object.assign(moves.find(move => move.ID === spec.ID), spec);
  const stats = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    traitEffectMap: opts.map,
  };
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1,
    moveIds: [1, 2, 3, 4],
    stats: {...stats, spd: i === 0 ? (opts.spdA ?? 110) : (opts.spdB ?? 90), ...(opts.panel?.[i] ?? {})},
    traits: opts.traits?.[i],
    gender: opts.gender?.[i],
    isAdv: opts.isAdv?.[i],
    effectIconIds: opts.icons?.[i],
  }));
  const state = createBattle({seed: opts.seed ?? 1, fighters, boss: opts.boss}, data);
  if (opts.hp) opts.hp.forEach((hp, i) => { if (hp != null) state.fighters[i].hp = hp; });
  return {state, data};
}

function play(opts, actions = [1, 2]) {
  const built = lab(opts);
  const next = stepBattle(built.state, actions, built.data);
  return next;
}

function texts(state) {
  return state.events.map(event => event.text);
}

test('the 47 trait-mapped skill effects are registered exactly where the wiki args are known', () => {
  for (const id of [...MIGRATED, ...ADDED]) assert.equal(SKILL_EFFECTS.has(id), true, String(id));
  for (const id of MISSING) assert.equal(SKILL_EFFECTS.has(id), false, String(id));
  assert.equal(MIGRATED.length + ADDED.length + MISSING.length, 47);
  const sliced = parseEffects({SideEffect: [43, 466, 1925, 870, 977], SideEffectArg: [4, 25, 3, 40, 5, 2]});
  assert.deepEqual(sliced.map(effect => effect.args), [[4], [25], [3], [40], [5, 2]]);
  assert.deepEqual(parseEffects({SideEffect: [749], SideEffectArg: [100, 1]}), [{id: 749, args: [100, 1]}]);
  assert.throws(() => invokeSkillEffect(2061, [], {}), /未注册技能效果 2061/);
});

test('no-trait battles stay bit-identical, including the strategy solver', async () => {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID === 3 ? 4 : 1, Type: 1, MaxPP: 20, Power: ID === 3 ? 0 : 40, Priority: 0,
    MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: ID === 1 ? [29] : [], SideEffectArg: ID === 1 ? [15] : [],
  }));
  const base = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [{id: 29, argsNum: 1, info: '固定'}], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: base, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  let state = createBattle({seed: 11, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...base, spd: 110}},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...base, spd: 90}},
  ]}, data);
  assert.equal(state.fighters[0].traits, undefined);
  state = stepBattle(state, [1, 2], data);
  assert.deepEqual(state.fighters.map(fighter => fighter.hp), [241, 227]);
  assert.equal(state.rng, 3031295967);
  assert.deepEqual(texts(state), ['精灵1 使用「技能1」', '精灵2 受到 58 点伤害（克制 ×1）', '精灵2 受到 15 点固定伤害', '精灵2 使用「技能2」', '精灵1 受到 59 点伤害（克制 ×1）']);
  state = stepBattle(state, [2, 1], data);
  assert.deepEqual(state.fighters.map(fighter => fighter.hp), [172, 166]); // step rounding: 2nd hit 61 (was 62)
  assert.equal(state.rng, 1767624627);
  state = stepBattle(state, [3, 3], data);
  assert.deepEqual(state.fighters.map(fighter => fighter.hp), [172, 166]); // step rounding: 2nd hit 61 (was 62)
  assert.equal(state.rng, 1767624627);
  assert.deepEqual(cloneBattleState(state), structuredClone(state));
  const start = createBattle({seed: 11, fighters: [
    {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...base, spd: 110}},
    {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...base, spd: 90}},
  ]}, data);
  const solved = await analyzeStrategy(start, data, {samples: 1, seed: 99, iterations: 300});
  assert.deepEqual(solved.outcomes, {win: 0, draw: 0.9999999999999927, loss: 0});
  assert.equal(solved.value, 0.49999999999999656);
  const approx = await analyzeStrategy(start, data, {samples: 1, seed: 99, iterations: 300, approximate: true});
  assert.deepEqual(approx.outcomes, solved.outcomes);
  assert.equal(approx.value, solved.value);
});

test('frequent newly mapped effects heal, drain, and slice args in battle', () => {
  const healed = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [43, 466], SideEffectArg: [3, 40]}]});
  assert.equal(healed.fighters[0].hp, 240);
  assert.ok(texts(healed).includes('精灵1 恢复 100 点体力'));
  assert.ok(texts(healed).includes('精灵1 恢复 40 点体力'));
  const drained = play({hp: [100, 80], moves: [{ID: 1, SideEffect: [870], SideEffectArg: [50]}]});
  assert.equal(drained.fighters[1].hp, 30);
  assert.equal(drained.fighters[0].hp, 150);
  assert.ok(texts(drained).includes('精灵1 吸取 50 点体力，恢复 50'));
  const fraction = play({hp: [100, 300], moves: [{ID: 1, SideEffect: [1925], SideEffectArg: [4]}]});
  assert.equal(fraction.fighters[1].hp, 225);
  assert.equal(fraction.fighters[0].hp, 175);
  // 1005 吃月亮：恢复最大体力 1/2 并造成等量百分比伤害，恢复量与粉伤均封顶为已损失体力（300 - 290 = 10）
  const capped = play({hp: [290, 300], moves: [{ID: 1, SideEffect: [1005], SideEffectArg: [2]}]});
  assert.equal(capped.fighters[0].hp, 300);
  assert.equal(capped.fighters[1].hp, 290);
});

test('power and outgoing skill effects read the target status and own stages', () => {
  const paralyzed = {self: {name: '精灵1', stages: {atk: 0}}, target: {statuses: [{id: 5}]}, power: 40};
  applySkillHook('power', [{id: 102, args: []}], paralyzed);
  assert.equal(paralyzed.power, 80);
  const healthy = {self: {name: '精灵1'}, target: {statuses: []}, power: 40};
  applySkillHook('power', [{id: 102, args: []}], healthy);
  assert.equal(healthy.power, 40);
  const boosted = {self: {stages: {atk: 1, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}}, outgoingMul: 1};
  applySkillHook('outgoing', [{id: 2183, args: [50]}], boosted);
  assert.equal(boosted.outgoingMul, 1.5);
  const flat = {self: {stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}}, outgoingMul: 1};
  applySkillHook('outgoing', [{id: 2183, args: [50]}], flat);
  assert.equal(flat.outgoingMul, 1);
});

function withEffect(id, args, extra = {}) {
  return play({...extra, moves: [{ID: 1, SideEffect: [id], SideEffectArg: args}]});
}

test('turn-order, drain, stage, and shield effects follow their arg widths', () => {
  const built = lab({moves: [{ID: 1, SideEffect: [1254], SideEffectArg: []}]});
  built.state.fighters[1].effects = [{id: 44, kind: 'round', turns: 2, hits: null, shield: null}];
  const first = stepBattle(built.state, [1, 2], built.data);
  assert.deepEqual(first.fighters[1].effects, []);
  assert.ok(texts(first).some(text => text.includes('回合类效果被消除')));

  const late = lab({spdA: 90, spdB: 110, moves: [{ID: 1, SideEffect: [1254], SideEffectArg: []}]});
  late.state.fighters[1].effects = [{id: 44, kind: 'round', turns: 3, hits: null, shield: null}];
  const second = stepBattle(late.state, [1, 2], late.data);
  assert.equal(second.fighters[1].effects.some(effect => effect.id === 44), true);

  const always = lab({spdA: 90, spdB: 110, moves: [{ID: 1, SideEffect: [180], SideEffectArg: []}]});
  always.state.fighters[1].effects = [{id: 44, kind: 'round', turns: 3, hits: null, shield: null}];
  const cleared = stepBattle(always.state, [1, 2], always.data);
  assert.deepEqual(cleared.fighters[1].effects.filter(effect => effect.kind === 'round'), []);

  const immune = lab({moves: [{ID: 1, SideEffect: [471], SideEffectArg: [2]}]});
  const opened = stepBattle(immune.state, [1, 2], immune.data);
  assert.equal(opened.fighters[0].effects.find(effect => effect.id === 48).turns, 1);
  assert.equal(opened.fighters[1].effects.some(effect => effect.id === 48), false);

  const slow = lab({spdA: 90, spdB: 110, moves: [{ID: 1, SideEffect: [499], SideEffectArg: [3]}]});
  const queued = stepBattle(slow.state, [1, 2], slow.data);
  assert.equal(queued.fighters[0].nextPriority, 3);
  assert.ok(texts(queued).includes('精灵1 下回合技能先制 +3'));
  const followed = stepBattle(queued, [2, 2], slow.data);
  assert.equal(texts(followed).filter(text => text.includes('使用')).at(-2), '精灵1 使用「技能2」');
  assert.equal(followed.fighters[0].nextPriority, undefined);

  const burned = withEffect(12, [100]);
  assert.equal(burned.fighters[1].statuses[0].id, 3);
  const flinch = withEffect(15, [100]);
  assert.equal(flinch.fighters[1].statuses[0].id, 7);
  const reversed = lab({moves: [{ID: 1, SideEffect: [521], SideEffectArg: []}]});
  reversed.state.fighters[0].stages.atk = -2;
  const flipped = stepBattle(reversed.state, [1, 2], reversed.data);
  assert.equal(flipped.fighters[0].stages.atk, 2);
  const spread = withEffect(626, [6, 1]);
  assert.deepEqual(Object.values(spread.fighters[0].stages), [1, 1, 1, 1, 1, 1]);
  const both = withEffect(1145, [1]);
  assert.deepEqual(Object.values(both.fighters[0].stages), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(Object.values(both.fighters[1].stages), [1, 1, 1, 1, 1, 1]);
  const gifted = withEffect(1938, [40]);
  assert.equal(gifted.fighters[1].shield, 40);
  const cured = lab({moves: [{ID: 1, SideEffect: [2181], SideEffectArg: []}]});
  cured.state.fighters[0].statuses = [{id: 3, turns: null}];
  const clean = stepBattle(cured.state, [1, 2], cured.data);
  assert.deepEqual(clean.fighters[0].statuses, []);

  const quiet = withEffect(963, [4], {hp: [100, 200]});
  assert.equal(quiet.fighters[1].hp, 200);
  assert.ok(texts(quiet).some(text => text.includes('未处于能力提升')));
  const rising = lab({hp: [100, 200], moves: [{ID: 1, SideEffect: [963], SideEffectArg: [4]}]});
  rising.state.fighters[0].stages.atk = 1;
  const sucked = stepBattle(rising.state, [1, 2], rising.data);
  assert.equal(sucked.fighters[1].hp, 125);
  assert.equal(sucked.fighters[0].hp, 175);

  const doubled = play({hp: [100, 200], panel: [{hp: 300}, {hp: 200}], moves: [{ID: 1, SideEffect: [977], SideEffectArg: [4, 2]}]});
  assert.equal(doubled.fighters[1].hp, 100);
  assert.equal(doubled.fighters[0].hp, 200);
  const exact = play({hp: [100, 200], moves: [{ID: 1, SideEffect: [1148], SideEffectArg: [10, 10]}]});
  assert.equal(exact.fighters[1].hp, 190);
  assert.equal(exact.fighters[0].hp, 110);

  const miss = withEffect(691, [0], {hp: [300, 80]});
  assert.equal(miss.fighters[1].hp, 80);
  assert.ok(texts(miss).includes('秒杀未触发'));
  const slain = withEffect(691, [100], {hp: [300, 80]});
  assert.equal(slain.fighters[1].hp, 0);
  assert.equal(slain.result, 'A');
  const held = withEffect(846, [0, 1]);
  assert.deepEqual(held.fighters[1].statuses, []);
  const marked = withEffect(846, [100, 1]);
  assert.equal(marked.fighters[1].statuses.length, 1);

  const bossBuilt = lab({boss: 1, moves: [{ID: 1, SideEffect: [583], SideEffectArg: [4]}]});
  const boss = stepBattle(bossBuilt.state, [1, {type: 'item', item: 'hp'}], bossBuilt.data);
  assert.ok(boss.fighters[1].moves.every(slot => slot.pp === 20));
  assert.ok(texts(boss).some(text => text.includes('效果 583')));
  const zeroBuilt = lab({moves: [{ID: 1, SideEffect: [583], SideEffectArg: [4]}]});
  const zeroed = stepBattle(zeroBuilt.state, [1, {type: 'item', item: 'hp'}], zeroBuilt.data);
  assert.ok(zeroed.fighters[1].moves.every(slot => slot.pp === 0));

  const blocked = lab({category: 1, power: 40, moves: [{ID: 1, Category: 1, Power: 40, SideEffect: [], SideEffectArg: []}]});
  blocked.state.fighters[1].attackImmuneHits = 1;
  const stopped = stepBattle(blocked.state, [1, 2], blocked.data);
  assert.equal(stopped.fighters[1].hp, 300);
  const piercing = lab({category: 1, power: 40, moves: [{ID: 1, Category: 1, Power: 40, SideEffect: [699], SideEffectArg: []}]});
  piercing.state.fighters[1].attackImmuneHits = 1;
  const through = stepBattle(piercing.state, [1, 2], piercing.data);
  assert.ok(through.fighters[1].hp < 300);
  assert.equal(through.fighters[1].attackImmuneHits, 1);
  assert.ok(texts(through).includes('精灵1 的攻击无视攻击免疫'));

  const crit = play({category: 1, power: 40, crit: 16, hp: [50, 300], moves: [{ID: 1, Category: 1, Power: 40, CritRate: 16, SideEffect: [505], SideEffectArg: [100]}]});
  assert.ok(texts(crit).some(text => text.includes('因致命一击恢复')));
  assert.ok(crit.fighters[0].hp > 50);
});

test('trait primitives, predicates, conditionals, and durations run from the battle hooks', () => {
  const healed = play({hp: [100, 100], traits: [[{hook: 'turnStart', op: 'heal', flat: 15}]]});
  assert.equal(healed.fighters[0].hp, 115);
  assert.ok(texts(healed).includes('精灵1 因特性恢复 15 点体力'));
  const ordered = play({traits: [null, [{hook: 'priority', op: 'addPriority', n: 1}]]});
  assert.equal(texts(ordered)[0], '精灵2 使用「技能2」');
  const burned = play({traits: [[{hook: 'afterSkill', op: 'inflict', status: '烧伤', chance: 100}]]});
  assert.equal(burned.fighters[1].statuses[0].id, 3);
  const spared = play({moves: [{ID: 1, SideEffect: [12], SideEffectArg: [100]}], traits: [null, [{op: 'immuneStatus', status: 3}]]});
  assert.deepEqual(spared.fighters[1].statuses, []);
  assert.ok(texts(spared).some(text => text.includes('免疫异常')));
  const staged = play({traits: [[{hook: 'turnStart', op: 'stage', stat: 'bothDefenses', delta: 1}]]});
  assert.equal(staged.fighters[0].stages.def, 1);
  assert.equal(staged.fighters[0].stages.spDef, 1);
  const chipped = play({hp: [300, 200], traits: [[{hook: 'afterSkill', op: 'dealDamage', fixed: 25}]]});
  assert.equal(chipped.fighters[1].hp, 175);
  const drained = play({hp: [100, 80], traits: [[{hook: 'afterSkill', op: 'drain', flat: 30}]]});
  assert.equal(drained.fighters[1].hp, 50);
  assert.equal(drained.fighters[0].hp, 130);
  const guarded = play({traits: [[{hook: 'afterSkill', op: 'shield', points: 40}]]});
  assert.equal(guarded.fighters[0].shield, 40);
  const crit = play({category: 1, power: 40, seed: 11, traits: [[{op: 'mustCrit', chancePercent: 100}]]});
  assert.ok(texts(crit).some(text => text.includes('致命一击')));
  const cleared = lab({traits: [[{hook: 'afterSkill', op: 'clearEffect', what: 'turnEffect', target: 'foe'}]]});
  cleared.state.fighters[1].effects = [{id: 44, kind: 'round', turns: 2, hits: null, shield: null}];
  const wiped = stepBattle(cleared.state, [1, 2], cleared.data);
  assert.equal(wiped.fighters[1].effects.some(effect => effect.id === 44), false);

  const low = play({hp: [40, 300], traits: [[{hook: 'turnStart', if: [{op: 'hpBelow', fraction: 4}], then: [{op: 'heal', flat: 11}], else: [{op: 'heal', flat: 1}]}]]});
  assert.equal(low.fighters[0].hp, 51);
  const high = play({hp: [300, 300], traits: [[{hook: 'turnStart', if: [{op: 'hpBelow', fraction: 4}], then: [{op: 'heal', flat: 11}], else: [{op: 'heal', flat: 1}]}]]});
  assert.equal(high.fighters[0].hp, 300);
  const male = play({gender: [null, 'male'], hp: [100, 100], traits: [[{hook: 'turnStart', if: [{op: 'gender', value: 'male'}], then: [{op: 'heal', flat: 5}]}]]});
  assert.equal(male.fighters[0].hp, 105);
  const unknown = play({hp: [100, 100], traits: [[{hook: 'turnStart', if: [{op: 'gender', value: 'male'}], then: [{op: 'heal', flat: 5}]}]]});
  assert.equal(unknown.fighters[0].hp, 100);
  const ahead = play({hp: [250, 100], traits: [[{hook: 'turnStart', if: [{op: 'hpCompare', compare: 'gt'}], then: [{op: 'heal', flat: 9}]}]]});
  assert.equal(ahead.fighters[0].hp, 259);
  const later = play({traits: [[{hook: 'turnStart', if: [{op: 'turnAtLeast', n: 5}], then: [{op: 'heal', flat: 13}]}]], hp: [100, 100]});
  assert.equal(later.fighters[0].hp, 100);
  const now = play({traits: [[{hook: 'turnStart', if: [{op: 'turnAtLeast', n: 1}], then: [{op: 'heal', flat: 13}]}]], hp: [100, 100]});
  assert.equal(now.fighters[0].hp, 113);
  const adv = play({isAdv: [1, 0], hp: [100, 100], traits: [[{hook: 'turnStart', if: [{op: 'isAdv', value: 1}], then: [{op: 'heal', flat: 4}]}]]});
  assert.equal(adv.fighters[0].hp, 104);
  const boss = play({boss: 0, hp: [100, 100], traits: [[{hook: 'turnStart', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'heal', flat: 3}]}]]});
  assert.equal(boss.fighters[0].hp, 103);
  const marked = lab({hp: [100, 100], traits: [[{hook: 'turnStart', if: [{op: 'hasStatus', who: 'foe', id: 3}], then: [{op: 'heal', flat: 2}]}]]});
  marked.state.fighters[1].statuses = [{id: 3, turns: null}];
  assert.equal(stepBattle(marked.state, [1, 2], marked.data).fighters[0].hp, 102);
  const lead = play({hp: [100, 100], traits: [
    [{hook: 'afterSkill', if: [{op: 'movedFirst', value: true}], then: [{op: 'heal', flat: 6}]}],
    [{hook: 'afterSkill', if: [{op: 'movedFirst', value: true}], then: [{op: 'heal', flat: 6}]}],
  ]});
  assert.equal(lead.fighters[0].hp, 106);
  assert.equal(lead.fighters[1].hp, 100);
  const backup = play({hp: [100, 100], traits: [[
    {hook: 'afterSkill', op: 'inflict', status: 3, chance: 0},
    {hook: 'afterSkill', if: [{op: 'untriggered'}], then: [{op: 'heal', flat: 7}]},
  ]]});
  assert.equal(backup.fighters[0].hp, 107);
  assert.deepEqual(backup.fighters[1].statuses, []);

  const repeating = {hp: [100, 100], traits: [[{hook: 'afterSkill', duration: 'thisTurn', actions: [{hook: 'turnEnd', op: 'heal', flat: 9}]}]]};
  const once = play(repeating);
  assert.equal(once.fighters[0].hp, 109);
  const twice = stepBattle(once, [1, 2], lab(repeating).data);
  assert.equal(twice.fighters[0].hp, 118);
  const windowed = {hp: [100, 100], traits: [[{hook: 'turnStart', duration: {kind: 'nTurns', n: 1}, actions: [{op: 'heal', flat: 6}]}]]};
  const opened = play(windowed);
  assert.equal(opened.fighters[0].hp, 106);
  const closed = stepBattle(opened, [1, 2], lab(windowed).data);
  assert.equal(closed.fighters[0].hp, 106);
  const counted = {hp: [100, 100], traits: [[{hook: 'afterSkill', duration: {kind: 'nTimes', n: 1}, actions: [{op: 'heal', flat: 3}]}]]};
  const spent = play(counted);
  assert.equal(spent.fighters[0].hp, 103);
  assert.equal(stepBattle(spent, [1, 2], lab(counted).data).fighters[0].hp, 103);

  const foe = {hp: 10, maxHp: 20, gender: undefined, stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}, statuses: []};
  const self = {hp: 10, maxHp: 20, stages: foe.stages, statuses: []};
  const ctx = {self, foe, state: {round: 1, boss: 0}, boss: 0, movedFirst: false, lastTriggered: null};
  assert.equal(testPredicate({op: 'gender', value: 'male'}, ctx), false);
  assert.equal(testPredicate({op: 'affectedBoss', value: 0}, ctx), true);
  assert.throws(() => lab({traits: [[{op: 'heal', flat: 1}]]}), /缺少时点/);
});

test('a failed new effect lets the soul else-branch run, and an attached one does not', () => {
  const backup = play({hp: [100, 100], traits: [[
    {hook: 'afterSkill', effectId: 697, args: []},
    {hook: 'afterSkill', if: [{op: 'untriggered'}], then: [{op: 'heal', flat: 7}]},
  ]]});
  assert.equal(backup.fighters[0].hp, 107);
  const attached = play({hp: [100, 100], traits: [[
    {hook: 'afterSkill', effectId: 191, args: [2]},
    {hook: 'afterSkill', if: [{op: 'untriggered'}], then: [{op: 'heal', flat: 7}]},
  ]]});
  assert.equal(attached.fighters[0].hp, 100);
  assert.equal(attached.fighters[0].effects.some(effect => effect.id === 191 && effect.reflectStatus), true);
});

test('clones share trait definitions and copy trait state', () => {
  const built = lab({traits: [[{hook: 'afterSkill', duration: 'thisTurn', actions: [{hook: 'turnEnd', op: 'heal', flat: 1}]}]]});
  const played = stepBattle(built.state, [1, 2], built.data);
  const fast = cloneBattleState(played);
  assert.equal(fast.fighters[0].traits, played.fighters[0].traits);
  assert.notEqual(fast.fighters[0].traitState, played.fighters[0].traitState);
  assert.deepEqual(fast, structuredClone(played));
  fast.fighters[0].traitState['0'].l = 99;
  assert.notEqual(played.fighters[0].traitState['0'].l, 99);
});

test('effect-icon map loads skill effects and primitives without living in this repo', () => {
  const map = {entries: [
    {effectIconId: 7, hook: 'onEntry', op: 'shield', points: 12},
    {effectIconId: 8, hook: 'afterSkill', effectId: 466, args: [5]},
  ]};
  assert.equal(traitsForIcons(map, [7, 8]).length, 2);
  const healed = play({map, icons: [[7]]});
  assert.equal(healed.fighters[0].shield, 12);
  assert.equal(healed.events[0].round, 0);
  const viaSkill = play({hp: [100, 100], map, icons: [[8]]});
  assert.equal(viaSkill.fighters[0].hp, 105);
  assert.throws(() => lab({icons: [[7]]}), /特性映射缺失/);
});

test('approximate continuation reads only damage, priority, and heal primitives', async () => {
  const fighter = {traits: [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: -20}], traitState: undefined, hp: 100, maxHp: 100, stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}, statuses: []};
  const foe = {...fighter, traits: undefined};
  assert.equal(traitApprox(fighter, foe, 'modifyOutgoing', {round: 1}).outgoingMul, 0.8);
  fighter.traits = [{hook: 'modifyIncoming', op: 'mulIncoming', pct: -25}];
  assert.equal(traitApprox(fighter, foe, 'modifyIncoming', {round: 1}).incomingMul, 0.75);
  fighter.traits = [{hook: 'turnStart', op: 'heal', flat: 25}];
  assert.equal(traitApprox(fighter, foe, 'turnStart', {round: 1}).heal, 25);
  fighter.traits = [{hook: 'priority', op: 'addPriority', n: 2}];
  assert.equal(traitApprox(fighter, foe, 'priority', {round: 1}).priorityAdd, 2);
  fighter.traits = [{hook: 'afterSkill', op: 'inflict', status: 3, chance: 100}];
  const ignored = traitApprox(fighter, foe, 'afterAttack', {round: 1});
  assert.equal(ignored.heal, 0);
  assert.equal(ignored.outgoingMul, 1);
  fighter.stages = {atk: 1, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0};
  fighter.traits = [{hook: 'modifyOutgoing', effectId: 2183, args: [100]}];
  assert.equal(traitApprox(fighter, foe, 'modifyOutgoing', {round: 1}).outgoingMul, 1);
  assert.equal(fighter.traitState, undefined);

  const plain = lab({category: 1, power: 40, seed: 3, hp: [300, 50]});
  const boosted = lab({category: 1, power: 40, seed: 3, hp: [300, 50], traits: [[{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100}]]});
  const before = boosted.state.fighters[0].hp;
  const options = {samples: 1, seed: 5, iterations: 40, approximate: true};
  const base = await analyzeStrategy(plain.state, plain.data, options);
  const changed = await analyzeStrategy(boosted.state, boosted.data, options);
  assert.notDeepEqual(base.matrix, changed.matrix);
  assert.equal(boosted.state.fighters[0].hp, before);
  assert.equal(boosted.state.rng, plain.state.rng);
});
});

describe('souls', () => {
const traitsForIcons = traitsForIcons__s1;
// Exact source texts/ids from seer-data-lab c0bc740; synthetic stats and moves
// keep mechanism tests independent of the 18+ MB monster/move dictionaries.
const icons = [
  {Id:1,petId:[2419],tips:'受到的所有攻击伤害减少10%',isAdv:0,intensify:0,to:0},
  {Id:147,petId:[2766],tips:'免疫能力下降（boss无效）',isAdv:0,intensify:0,to:0},
  {Id:1684,petId:[4475],tips:'回合开始时令自身全属性+1，战斗阶段结束时令对手全属性-1（boss无效）',isAdv:0,intensify:0,to:0},
  {Id:23,petId:[2479],tips:'减少20%来自雄性精灵的攻击伤害',isAdv:0,intensify:0,to:24},
  {Id:24,petId:[2479],tips:'减少25%来自雄性精灵的攻击伤害',isAdv:0,intensify:1,to:0},
  {Id:25,petId:[2496],tips:'50%概率免疫异常状态',isAdv:0,intensify:0,to:0},
];
const long = [{id:892,petid:4475,effecticonid:1684,isAdv:0,
  Desc:'回合开始效果：\r\n回合开始时令自身全属性+1\r\n\r\n战阶结束效果：\r\n战斗阶段结束时令对手全属性-1'}];

function fixture(a=4475,b=2766,{souls=true}={}) {
  const stats={hp:1000,atk:100,def:100,spAtk:100,spDef:100,spd:50};
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Category:ID===1?1:4,Type:1,MaxPP:20,Power:ID===1?40:0,Priority:0,MustHit:1,Accuracy:100,CritRate:0,
    SideEffect:ID===2?[5]:ID===4?[180]:[],SideEffectArg:ID===2?[0,100,-1]:[]}));
  const data={moves,effects:[],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],
    monsters:[2419,2766,4475,2479,2496].map(ID=>({ID,DefName:String(ID),Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]})),
    soulCatalog:buildSoulCatalog(icons,long)};
  const initial={seed:11,fighters:[a,b].map((monsterId,i)=>({monsterId,moveIds:[1,2,3,4],stats:{...stats,spd:i===0?40:50},
    ...(souls?{soul:{mode:'complete',id:'effectIcon:'+({2419:1,2766:147,4475:1684}[monsterId])}}:{})}))};
  return {data,initial,state:createBattle(initial,data)};
}

test('real source joins keep one soul per variant, deduplicate long text, and quarantine conflicts',()=>{
  const catalog=buildSoulCatalog(icons,long);
  const ami=catalog.definitions.filter(d=>d.monsterId===4475);
  assert.equal(ami.length,1);assert.equal(ami[0].sources.length,2);assert.equal(ami[0].rules.length,2);
  assert.equal(catalog.definitions.filter(d=>d.support==='complete').length,5);
  assert.equal(catalog.definitions.filter(d=>d.monsterId===2479).length,2);
  assert.ok(catalog.definitions.filter(d=>d.monsterId===2479).every(d=>d.support==='complete'));
  const conflict=buildSoulCatalog(icons,[{...long[0],petid:999}]);
  assert.match(conflict.definitions.find(d=>d.monsterId===999).reason,/冲突/);
  const changed=buildSoulCatalog(icons.map(r=>r.Id===1?{...r,tips:'受到的所有攻击伤害减少20%'}:r),long);
  assert.equal(changed.definitions.find(d=>d.id==='effectIcon:1').rules[0].pct,-20);
  assert.throws(()=>traitsForIcons({traits:[{source:'effectIcon',id:1,sentences:[]}]},[1]),/文本候选/);
  assert.throws(()=>traitsForIcons({entries:[]},[1]),/没有可执行规则/);
});

test('loadData reads the real two-table shapes and browser catalog retains selectable souls',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'seer-soul-'));
  try {
    fs.mkdirSync(path.join(root,'client-decoded'));
    const write=(n,j)=>fs.writeFileSync(path.join(root,'client-decoded',n+'.json'),JSON.stringify(j));
    const {data}=fixture();
    write('monsters',{data:{Monsters:{Monster:data.monsters}}});
    write('moves',{data:{MovesTbl:{Moves:{Move:data.moves}}}});
    write('skillTypes',{data:{root:{item:data.types}}});
    write('typesRelation',{data:{Root:{Relation:data.relations}}});
    write('skill_effect',{data:{data:data.effects}});
    write('effectIcon',{data:{root:{effect:icons}}});
    write('petEffectIcon',{data:{data:long}});
    const loaded=loadData({dataRoot:root});
    assert.equal(loaded.soulCatalog.available,true);
    const browser=buildCatalog(loaded);
    assert.equal(browser.monsters.find(m=>m.ID===4475).souls.length,1);
    const {initial}=fixture();
    assert.deepEqual(createBattle(initial,loaded),createBattle(initial,browser));
    fs.unlinkSync(path.join(root,'client-decoded','petEffectIcon.json'));
    assert.equal(loadSoulData(root).available,false);
    assert.throws(()=>createBattle(initial,loadData({dataRoot:root})),/数据缺失/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('soul selection rejects foreign/unsupported variants and records explicit off mode',()=>{
  const {data,initial}=fixture();
  const invalid=structuredClone(initial);invalid.fighters[0].soul.id='effectIcon:147';
  assert.throws(()=>createBattle(invalid,data),/没有所选/);
  const off=structuredClone(initial);off.fighters.forEach(f=>f.soul={mode:'off'});
  const state=createBattle(off,data);assert.equal(state.fighters[0].traits,undefined);
  assert.ok(state.limitations.every(l=>l.warnings[0].includes('关闭')));
  const legacy=fixture(2419,2766,{souls:false});assert.equal(legacy.state.fighters[0].soul,undefined);
});

test('塔西姆 reduces attack damage only, before shield absorption, with no pink-damage reduction',()=>{
  const x=fixture(2766,2419),plain=structuredClone(x.initial);plain.fighters[1].soul={mode:'off'};
  const baseline=stepBattle(createBattle(plain,x.data),[1,3],x.data);
  const red=1000-baseline.fighters[1].hp;
  const reduced=stepBattle(x.state,[1,3],x.data);
  assert.equal(1000-reduced.fighters[1].hp,Math.ceil(Math.round(red*0.9*1e9)/1e9));
  x.state.fighters[1].shield=20;
  const shielded=stepBattle(x.state,[1,3],x.data);
  assert.equal(1000-shielded.fighters[1].hp,Math.max(0,Math.ceil(Math.round(red*0.9*1e9)/1e9)-20));
  x.data.moves[2].SideEffect=[29];x.data.moves[2].SideEffectArg=[100];
  x.state.fighters[1].shield=0;
  assert.equal(stepBattle(x.state,[3,3],x.data).fighters[1].hp,900);
});

test('阿谜 fires each rule once, including item turns, and start-of-turn speed affects this turn',()=>{
  const {state,data}=fixture(4475,2419);
  const next=stepBattle(state,[3,3],data);
  assert.ok(Object.values(next.fighters[0].stages).every(v=>v===1));
  assert.ok(Object.values(next.fighters[1].stages).every(v=>v===-1));
  assert.equal(next.events.find(e=>e.moveId).side,0);
  const items=stepBattle(next,[{type:'item',item:'hp'},{type:'item',item:'pp'}],data);
  assert.ok(Object.values(items.fighters[0].stages).every(v=>v===2));
  assert.ok(Object.values(items.fighters[1].stages).every(v=>v===-2));
  items.round=9;
  const last=stepBattle(items,[3,3],data);
  assert.equal(last.result,'draw');assert.equal(last.fighters[0].stages.atk,3);
});

test('天狐 immunity blocks skill and soul stage drops (while derivative status-expiry drops bypass stat-down immunity), and survives round-effect removal',()=>{
  const {state,data}=fixture();
  const first=stepBattle(state,[2,4],data);
  assert.ok(Object.values(first.fighters[1].stages).every(v=>v===0));
  const x=fixture(2766,2419);x.state.fighters[0].statuses=[{id:13,turns:1}];
  assert.equal(clearRoundEffects(x.state.fighters[0]).cleared,0);
  // 术语一览·十：衍化类异常（感染/冰封/焚烬）结束转化的弱化无视免疫能力下降（免弱）
  const expired=stepBattle(x.state,[3,3],x.data);
  assert.equal(expired.fighters[0].stages.atk,-1);assert.equal(expired.fighters[0].stages.spAtk,-1);
  const boss=structuredClone(x.initial);boss.boss=1;
  assert.equal(stepBattle(createBattle(boss,x.data),[3,2],x.data).fighters[0].stages.atk,-1);
});

test('registered-effect failure, immunity and no-op clears feed untriggered without crossing hooks',()=>{
  for(const blocked of [false,true]) {
    const x=fixture(2419,2766,{souls:false});
    x.initial.fighters[0].traits=[{hook:'afterSkill',effectId:12,args:[blocked?100:0]},
      {hook:'afterSkill',if:[{op:'untriggered'}],then:[{op:'heal',flat:7}]}];
    if(blocked)x.initial.fighters[1].traits=[{op:'immuneStatus',status:3}];
    const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
    const next=stepBattle(state,[3,3],x.data);
    assert.equal(next.fighters[0].hp,107);assert.equal(next.fighters[1].statuses.length,0);
  }
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterSkill',effectId:180,args:[]},
    {hook:'afterSkill',if:[{op:'untriggered'}],then:[{op:'heal',flat:9}]}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,109);
});

test('attack and received-damage hooks do not fire on status moves/items or shield-absorbed damage',()=>{
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterAttack',op:'heal',flat:7}];
  x.initial.fighters[1].traits=[{hook:'afterDamage',op:'stage',stat:'atk',delta:1}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,100);
  assert.equal(stepBattle(state,[{type:'item',item:'pp'},3],x.data).fighters[0].hp,100);
  const attacked=stepBattle(state,[1,3],x.data);assert.equal(attacked.fighters[0].hp,107);assert.equal(attacked.fighters[1].stages.atk,1);
  state.fighters[1].shield=1000;
  assert.equal(stepBattle(state,[1,3],x.data).fighters[1].stages.atk,0);
});

test('invalid rules fail during configuration, before producing non-finite battle state',()=>{
  const x=fixture(2419,2766,{souls:false});
  for(const node of [{hook:'turnStart',effectId:43,args:[]},{hook:'turnStart',effectId:43,args:[0]},
    {hook:'turnStart',op:'heal',flat:NaN},{hook:'turnStart',op:'stage',stat:'spa',delta:1},
    {hook:'turnStart',op:'stage',target:'opponent',stat:'atk',delta:1},
    {hook:'turnStart',if:[{op:'hpBelow',fraction:0}],then:[]}]) {
    x.initial.fighters[0].traits=[node];assert.throws(()=>createBattle(x.initial,x.data));
  }
  const result=invokeSkillEffect(12,[0],{self:{},target:{},random:()=>0.5,log:()=>{}});
  assert.deepEqual(result,{processed:true,succeeded:false,reason:'chance'});
  const existing=invokeSkillEffect(12,[100],{self:{},target:{name:'T',effects:[],statuses:[{id:3,turns:null}]},random:()=>0,log:()=>{}});
  assert.equal(existing.succeeded,true);assert.equal(existing.reason,'refreshed');
});

test('frozen definitions cannot be mutated and clone branches have independent duration state',()=>{
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterSkill',duration:'thisTurn',actions:[{hook:'turnEnd',op:'heal',flat:7}]}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  const played=stepBattle(state,[3,3],x.data),copy=cloneBattleState(played);
  assert.deepEqual(copy,structuredClone(played));
  copy.fighters[0].traitState['0'].l=99;assert.notEqual(played.fighters[0].traitState['0'].l,99);
  assert.throws(()=>state.fighters[0].traits[0].actions.push({op:'heal',flat:1}),TypeError);
  x.initial.fighters[0].traits[0].actions[0].flat=999;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,107);
});

test('record replay embeds selected rules and survives later catalog changes',()=>{
  const {initial,state,data}=fixture();
  const actions=[[3,3],[{type:'item',item:'hp'},3],[1,3]];
  const final=actions.reduce((s,a)=>stepBattle(s,a,data),state);
  const record=JSON.parse(JSON.stringify(makeBattleRecord(initial,actions,final,data)));
  assert.deepEqual(replayBattleRecord(record,{...data,soulCatalog:null}),final);
  assert.equal(record.soulCatalog.definitions.length,2);
  assert.equal(record.initial.fighters[0].soul.id,'effectIcon:1684');
  assert.throws(()=>replayBattleRecord({...record,rules:'old'},data),/规则版本/);
});

test('soul strategy falls back from approximate mode, matches clone implementations, and retains dependencies',async()=>{
  const {state,data}=fixture();state.round=8;
  const before=structuredClone(state),options={samples:1,seed:33,iterations:80};
  const standard=await analyzeStrategy(state,data,options);
  const requested=await analyzeStrategy(state,data,{...options,approximate:true});
  const cloned=await analyzeStrategy(state,data,{...options,clone:structuredClone});
  assert.deepEqual(standard,cloned);assert.deepEqual(standard.cells,requested.cells);
  assert.equal(requested.approximate,false);assert.match(requested.fallbackReason,/魂印/);
  assert.deepEqual(state,before);assert.equal(standard.souls[0].id,'effectIcon:1684');
  const compact=compactData(state,data);assert.equal(compact.soulCatalog.definitions.length,2);
  state.fighters[0]={...state.fighters[0],traits:[{hook:'afterSkill',effectId:43,args:[4]}]};
  data.effects=[{id:43,argsNum:1}];
  assert.equal(compactData(state,data).effects[0].id,43);
});

test('real Worker partitions reproduce soul battle strategy including fallback metadata',async()=>{
  const {state,data}=fixture();state.round=8;
  const options={samples:1,seed:7,iterations:60,approximate:true};
  const direct=await analyzeStrategy(state,data,options);
  const actions=[legalActions(state,0),legalActions(state,1)],chunks=partitionCells(actions[0].length,actions[1].length,2);
  const workers=[];
  try {
    const partials=await Promise.all(chunks.map((pairs,index)=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('../../strategy-worker.mjs',import.meta.url));workers.push(worker);
      worker.on('error',reject);worker.on('message',m=>{
        if(m.ready)worker.postMessage({id:index,state,data:compactData(state,data),options,pairs});
        else if(m.error)reject(Error(m.error));else if(m.partial)resolve(m.partial);
      });
    })));
    const merged=assembleStrategy(state,actions,mergeCells(actions,partials),options);
    assert.deepEqual(merged,direct);
  } finally {await Promise.all(workers.map(w=>w.terminate()));}
});
});

describe('soul-families', () => {
const SYNTHETIC_SUPPORTED = [
  {monsterId: 2479, id: 'effectIcon:23', description: '减少20%来自雄性精灵的攻击伤害'},
  {monsterId: 2479, id: 'effectIcon:24', description: '减少25%来自雄性精灵的攻击伤害'},
  {monsterId: 2496, id: 'effectIcon:26', description: '满体力时100%概率免疫异常状态'},
  {monsterId: 2496, id: 'effectIcon:28', description: '满体力时100%免疫异常状态，满体力时100%概率免疫能力下降状态'},
  {monsterId: 2570, id: 'effectIcon:66', description: '每次攻击6%使对手流血'},
  {monsterId: 2591, id: 'effectIcon:73', description: '每次攻击6%使对手烧伤'},
  {monsterId: 2907, id: 'effectIcon:328', description: '30%概率打出致命一击'},
  {monsterId: 3050, id: 'effectIcon:411', description: '每个战斗阶段结束时{吸取}对手150点{体力}'},
  {monsterId: 3251, id: 'effectIcon:573', description: '战斗阶段结束时若对手不处于能力提升状态则{吸取}对手最大{体力}的1/3（BOSS无效）'},
];
const byIcon=new Map();
for(const row of SYNTHETIC_SUPPORTED){
  const id=Number(row.id.split(':')[1]);
  if(!byIcon.has(id))byIcon.set(id,{Id:id,tips:row.description,petId:[]});
  byIcon.get(id).petId.push(row.monsterId);
}
const catalog=buildSoulCatalog([...byIcon.values()],[]);

function fixture(entry, {gender, hp, seed=11}={}) {
  const stats={hp:1000,atk:100,def:100,spAtk:100,spDef:100,spd:100};
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Type:1,Category:ID===1?1:4,Power:ID===1?40:0,MaxPP:20,Accuracy:100,MustHit:1,Priority:0,CritRate:0,
    SideEffect:ID===2?[11,5]:[],SideEffectArg:ID===2?[100,0,100,-1]:[]}));
  const data={moves,effects:[],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],
    monsters:[entry.monsterId,1].map(ID=>({ID,DefName:String(ID),Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]})),soulCatalog:catalog};
  const initial={seed,fighters:[{monsterId:entry.monsterId,stats,moveIds:[1,2,3,4],soul:{mode:'complete',id:entry.id}},
    {monsterId:1,stats:{...stats,spd:50},moveIds:[1,2,3,4],soul:{mode:'off'},...(gender?{gender}:{})}]};
  // Only override HP when asked: a panel-bonus soul starts at its raised max HP, and replay rebuilds from `initial`.
  const state=createBattle(initial,data);if(hp!=null)state.fighters[0].hp=hp;
  return {state,initial,data};
}
const entry=id=>SYNTHETIC_SUPPORTED.find(d=>d.id==='effectIcon:'+id);

test('the same mechanism compiles for new ids, pets and numeric parameters without a whitelist',()=>{
  const c=buildSoulCatalog([{Id:9001,petId:[1001,1002],tips:'受到的所有攻击伤害减少23%'}],[]);
  assert.equal(c.definitions.length,2);
  assert.ok(c.definitions.every(d=>d.support==='complete'));
  assert.equal(c.definitions[0].rules[0].pct,-23);
  assert.equal(compileSoulText('回合开始时令对手双防-2').rules[0].stat,'bothDefenses');
  assert.equal(compileSoulText('回合开始时令自身防御、特防+2').rules.length,2);
});

test('whole-source compilation retains conditions and rejects unknown rewards, activation and ambiguous damage scope',()=>{
  // 受到的伤害减少 / 造成的伤害增加 without a range are batch-3 model rules (soul-batch-damage.test.mjs); "所有" stays unsupported.
  for(const text of [
    '天生免疫能力下降状态；未知的奖励','回合开始时受到的所有攻击伤害减少10%',
    '回合开始时免疫异常状态','首次登场时恢复300点体力',
    '回合结束时恢复250点体力；累计层数+1','下回合所有技能先制+2']){
    const r=compileSoulText(text);assert.equal(r.supported,false,text);assert.deepEqual(r.rules,[],text);
  }
  const r=compileSoulText('满体力时100%概率免疫异常状态');
  assert.equal(r.rules[0].if[0].compare,'eq');assert.equal(r.rules[0].if[0].percent,100);
  assert.equal(compileSoulText('受到的所有攻击伤害减少101%').supported,false);
  assert.equal(compileSoulText('110%概率打出致命一击').supported,false);
  assert.equal(compileSoulText('回合结束时吸取对手最大体力的1/0').supported,false);
});

test('long text must fully agree; omitted BOSS notes keep primary restrictions and other conditions never disappear',()=>{
  const primary=compileSoulText('免疫能力下降（boss无效）');
  assert.equal(compatibleDescriptions(primary.rules,compileSoulText('常驻效果：\n免疫能力下降').rules),true);
  const raw=[{Id:7,petId:[7],tips:'受到的所有攻击伤害减少20%'}];
  for(const text of ['受到的所有攻击伤害减少10%','限定效果（每场战斗限1次）：\n受到的所有攻击伤害减少20%']){
    const c=buildSoulCatalog(raw,[{id:8,petid:7,effecticonid:7,Desc:text}]);
    assert.equal(c.definitions[0].support,'unsupported');assert.deepEqual(c.definitions[0].rules,[]);
  }
  const hp=compileSoulText('满体力时免疫能力下降');
  assert.equal(compatibleDescriptions(hp.rules,compileSoulText('免疫能力下降').rules),false);
  const timed=compileSoulText('回合结束效果：\n恢复250点体力');
  assert.equal(timed.supported,true);assert.equal(timed.rules[0].hook,'turnEnd');
});

test('gender-dependent variants are exclusive and evaluate the attacker gender; unknown input is visible',()=>{
  const male=fixture(entry(23),{gender:'male'}),female=fixture(entry(23),{gender:'female'}),unknown=fixture(entry(23));
  const m=stepBattle(male.state,[3,1],male.data),f=stepBattle(female.state,[3,1],female.data);
  const base=1000-f.fighters[0].hp;
  assert.equal(1000-m.fighters[0].hp,Math.ceil(Math.round(base*0.8*1e9)/1e9));
  assert.equal(stepBattle(unknown.state,[3,1],unknown.data).fighters[0].hp,f.fighters[0].hp);
  assert.ok(unknown.state.limitations.some(l=>l.kind==='soul-input'&&l.warnings[0].includes('性别')));
  const upgraded=fixture(entry(24),{gender:'male'});
  assert.equal(1000-stepBattle(upgraded.state,[3,1],upgraded.data).fighters[0].hp,Math.ceil(Math.round(base*0.75*1e9)/1e9));
  assert.equal(upgraded.state.fighters[0].traits.length,1);
  assert.equal(makeBattleRecord(male.initial,[],male.state,male.data).initial.fighters[1].gender,'male');
});

test('full-HP immunity switches off after HP loss and keeps separate status/stage immunity',()=>{
  const x=fixture(entry(28));
  assert.equal(traitBlocks(x.state.fighters[0],x.state.fighters[1],x.state,'status',1),true);
  assert.equal(traitBlocks(x.state.fighters[0],x.state.fighters[1],x.state,'statDown'),true);
  const guarded=stepBattle(x.state,[3,2],x.data);
  assert.equal(guarded.fighters[0].statuses.length,0);assert.equal(guarded.fighters[0].stages.atk,0);
  const lost=fixture(entry(28),{hp:999});
  assert.equal(traitBlocks(lost.state.fighters[0],lost.state.fighters[1],lost.state,'status',1),false);
  const open=stepBattle(lost.state,[3,2],lost.data);
  assert.ok(open.fighters[0].statuses.some(s=>s.id===1));assert.equal(open.fighters[0].stages.atk,-1);
  const onlyStatus=fixture(entry(26));
  const status=stepBattle(onlyStatus.state,[3,2],onlyStatus.data);
  assert.equal(status.fighters[0].statuses.length,0);assert.equal(status.fighters[0].stages.atk,-1);
});

test('attack-status patterns require attack skills and preserve probability across seeded battles',()=>{
  let triggered=0;
  for(let seed=1;seed<=400;seed++){
    const x=fixture(entry(73),{seed});
    const next=stepBattle(x.state,[1,3],x.data);
    if(next.fighters[1].statuses.some(s=>s.id===3))triggered++;
    if(seed===1){
      assert.deepEqual(next,stepBattle(x.state,[1,3],x.data));
      assert.equal(stepBattle(x.state,[3,3],x.data).fighters[1].statuses.length,0);
      assert.equal(stepBattle(x.state,[{type:'item',item:'hp'},3],x.data).fighters[1].statuses.length,0);
    }
  }
  assert.ok(triggered>5&&triggered<50,`6% model: ${triggered}/400`);
  const bleed=fixture(entry(66));
  assert.equal(bleed.state.fighters[0].traits[0].status,'流血');
});

test('critical-chance pattern uses one maximum probability, not a second roll layered on the base chance',()=>{
  let critical=0;
  for(let seed=1;seed<=2000;seed++){
    const x=fixture(entry(328),{seed});
    if(stepBattle(x.state,[1,3],x.data).events.some(e=>e.crit))critical++;
  }
  assert.ok(critical>540&&critical<660,`30% model: ${critical}/2000`);
});

test('timed drains heal nominal drain amount independently and preserve stat-up and BOSS conditions',()=>{
  const flat=fixture(entry(411),{hp:700});flat.state.fighters[1].hp=80;
  const end=stepBattle(flat.state,[3,3],flat.data);
  assert.equal(end.fighters[0].hp,850);assert.equal(end.fighters[1].hp,0);assert.equal(end.result,'A');
  const conditional=fixture(entry(573),{hp:500});
  conditional.state.fighters[1].stages.atk=1;
  assert.equal(stepBattle(conditional.state,[3,3],conditional.data).fighters[0].hp,500);
  conditional.state.fighters[1].stages.atk=0;
  assert.equal(stepBattle(conditional.state,[3,3],conditional.data).fighters[0].hp,833);
  const initial={...conditional.initial,boss:1};const state=createBattle(initial,conditional.data);state.fighters[0].hp=500;
  assert.equal(stepBattle(state,[3,3],conditional.data).fighters[0].hp,500);
});

test('synthetic supported soul fixtures survive clone/ten-round/JSON replay checks',()=>{
  const report=soulCoverage(catalog);
  assert.equal(report.supportedVariants,SYNTHETIC_SUPPORTED.length);
  assert.equal(report.calibratedVariants,0);
  for(const entry of SYNTHETIC_SUPPORTED){
    const x=fixture(entry,{gender:'male'});let state=x.state;const actions=[];
    for(let turn=0;turn<10&&!state.result;turn++){
      const action=turn%3===0?[1,3]:turn%3===1?[3,3]:[{type:'item',item:'hp'},{type:'item',item:'pp'}];
      const before=structuredClone(state);state=stepBattle(state,action,x.data);actions.push(action);
      assert.deepEqual(cloneBattleState(state),structuredClone(state));
      assert.deepEqual(stepBattle(before,action,x.data,structuredClone),state);
      for(const f of state.fighters){assert.ok(Number.isFinite(f.hp)&&f.hp>=0&&f.hp<=f.maxHp);assert.ok(Object.values(f.stages).every(Number.isFinite));assert.ok(f.moves.every(m=>Number.isInteger(m.pp)&&m.pp>=0));}
    }
    const record=JSON.parse(JSON.stringify(makeBattleRecord(x.initial,actions,state,x.data)));
    assert.deepEqual(replayBattleRecord(record,{...x.data,soulCatalog:null}),state,entry.description);
    assert.ok(state.result);
  }
});

test('expanded soul strategy stays reproducible with snapshot data and explicit approximate fallback',async()=>{
  const x=fixture(entry(24),{gender:'male'});x.state.round=8;
  const before=structuredClone(x.state),options={samples:1,seed:22,iterations:60};
  const a=await analyzeStrategy(x.state,x.data,options),b=await analyzeStrategy(x.state,x.data,{...options,clone:structuredClone,approximate:true});
  assert.deepEqual(a.cells,b.cells);assert.deepEqual(a.matrix,b.matrix);assert.equal(b.approximate,false);
  assert.equal(a.souls[0].id,'effectIcon:24');assert.deepEqual(before,x.state);
});
});

describe('soul-team-defaults', () => {
// Issue #27: bag/teammate-dependent souls resolved to fixed single-battle defaults. See docs/soul-team-defaults.md.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};

function lab(tips, {hp = [null, null]} = {}) {
  const catalog = buildSoulCatalog([{Id: 9001, petId: [1], tips}], []);
  const def = catalog.definitions[0];
  assert.notEqual(def.support, 'unsupported', def.reason);
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})), soulCatalog: catalog};
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 100 : 150},
    ...(i === 0 ? {soul: {mode: def.support, id: def.id}} : {})}));
  const state = createBattle({seed: 1, maxRounds: 12, fighters}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  return {data, state, def};
}

test('奥托：按三兄弟齐全取上限，每回合结束恢复 45 点（model）', () => {
  const r = compileSoulText('背包内每存在一种三兄弟精灵时自身每回合恢复15点体力(最多每回合恢复45点)');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, [{hook: 'turnEnd', op: 'heal', flat: 45}]);
  assert.ok(r.assumptions.includes(BAG_ALLIES_ASSUMPTION));
  const x = lab('背包内每存在一种三兄弟精灵时自身每回合恢复15点体力(最多每回合恢复45点)', {hp: [500, null]});
  assert.equal(x.def.support, 'model');
  const next = stepBattle(x.state, [3, 3], x.data);
  assert.equal(next.fighters[0].hp, 545);
});

test('卧龙诸葛：背包内发动的子句单挑中不生效，只实现登场命中-1（complete）', () => {
  const r = compileSoulText('效果：登场时使对手命中-1；|自身位于背包中时，使得己方背包中昭烈帝刘备、武圣关羽、万人敌张飞专属buff——桃的体力恢复效果从15点提升至20点，最多可叠加至60点（boss有效）');
  assert.equal(r.supported, true, r.reason);
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'stage', target: 'foe', stat: 'accuracy', delta: -1}]);
  assert.deepEqual(r.assumptions, []);
});

test('组合加成：版本标签与“PS：激活时…”不是战斗条件，按各版本原文数值结算', () => {
  const burn = compileSoulText('攻击时有5%的概率另对手烧伤 PS：激活时概率为10%  组合加成未激活');
  assert.deepEqual(burn.rules, [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '烧伤', chance: 5}]);
  assert.deepEqual(compileSoulText('攻击时有15%的概率烧伤对手  组合加成已激活').rules,
    [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '烧伤', chance: 15}]);
  assert.deepEqual(compileSoulText('攻击伤害提升1%，受到伤害减少1%。PS：激活时双项提升2%  组合加成未激活').rules,
    [{hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 1}, {hook: 'modifyIncoming', op: 'mulIncoming', pct: -1}]);
  assert.deepEqual(compileSoulText('攻击时有3%的概率秒杀对手  组合加成已激活').rules,
    [{hook: 'afterAttack', op: 'dealDamage', target: 'foe', channel: 'trueDamage', fractionOfCurrent: 1, chance: 3}]);
});

test('秒杀：攻击后按概率造成等同对手当前体力的真实伤害', () => {
  const x = lab('攻击时有100%的概率秒杀对手  组合加成已激活');
  const next = stepBattle(x.state, [1, 3], x.data);
  assert.equal(next.fighters[1].hp, 0);
  const status = lab('攻击时有100%的概率秒杀对手  组合加成已激活');
  assert.equal(stepBattle(status.state, [3, 3], status.data).fighters[1].hp, 1000, '属性技能不触发');
});

test('伙伴效果 / 伙伴特性：去掉前缀按常驻处理（model）', () => {
  const r = compileSoulText('伙伴效果:60%概率打出致命一击;造成伤害的50%恢复自身体力');
  assert.equal(r.supported, true, r.reason);
  assert.ok(r.assumptions.includes(PARTNER_ASSUMPTION));
  assert.deepEqual(r.rules[0], {op: 'mustCrit', chancePercent: 60});
  const gaia = compileSoulText('免疫能力下降|(战神兄弟伙伴效果：攻击+50，体力+50)');
  assert.equal(gaia.supported, true, gaia.reason);
  assert.ok(gaia.assumptions.includes(PARTNER_ASSUMPTION));
});

test('金角/银角 先手攻击：多精灵对战与背包队友条件按已满足处理，第 1 回合所有技能先制+1（model）', () => {
  const tips = '在多精灵对战中，金角大魔王和银角大魔王同时存活于出战背包时，自身首次登场后第1回合所有技能先制+1';
  const r = compileSoulText(tips);
  assert.equal(r.supported, true, r.reason);
  assert.deepEqual(r.rules, [{hook: 'priority', if: [{op: 'battleRound', n: 1}], then: [{op: 'addPriority', n: 1}]}]);
  assert.ok(r.assumptions.some(a => a.includes('多精灵对战')));
  // Side 0 holds the soul but is slower: it moves first only in round 1.
  const catalog = buildSoulCatalog([{Id: 9001, petId: [1], tips}], []);
  const def = catalog.definitions[0];
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})), soulCatalog: catalog};
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 150 : 100},
    ...(i === 0 ? {soul: {mode: def.support, id: def.id}} : {})}));
  let state = createBattle({seed: 1, maxRounds: 12, fighters}, data);
  const firstActor = s => s.events.find(e => e.round === s.round && /使用/.test(e.text))?.text;
  state = stepBattle(state, [1, 1], data);
  assert.match(firstActor(state), /精灵1/);
  state = stepBattle(state, [1, 1], data);
  assert.match(firstActor(state), /精灵2/);
});
});

describe('soul-text-overrides', () => {
// Issue #29 step 0: full-text overrides for name-only soul icons.

const SOURCE_RE = /^(longDescriptions|client-decoded\/[^/]+\.json|BWIKI 精灵:\d+|4399\/Fandom .*|Fandom .*|用户确认.*)$/;

test('覆盖原文：每条 text 非空、source 合法', () => {
  assert.ok(SOUL_TEXT_OVERRIDES.size > 0);
  for (const [id, o] of SOUL_TEXT_OVERRIDES) {
    assert.ok(Number.isInteger(id), `effectIconId 无效: ${id}`);
    assert.equal(typeof o.text, 'string', `text 类型无效: ${id}`);
    assert.ok(o.text.trim().length > 0, `text 为空: ${id}`);
    assert.match(o.source, SOURCE_RE, `source 不合法: ${id}`);
  }
});

test('带覆盖原文的魂印编译时使用原文，短说明保持不变', () => {
  const override = {text: '受到的所有攻击伤害减少10%', source: 'BWIKI 精灵:1'};
  SOUL_TEXT_OVERRIDES.set(9002, override);
  try {
    const catalog = buildSoulCatalog([{Id: 9002, petId: [1], tips: '绝对防御', isAdv: 0, intensify: 0, to: 0}], []);
    const def = catalog.definitions[0];
    assert.equal(def.description, '绝对防御');
    assert.deepEqual(def.textOverride, override);
    assert.equal(def.support, 'complete', def.reason);
    assert.deepEqual(def.rules, compileSoulText(override.text).rules);
  } finally {
    SOUL_TEXT_OVERRIDES.delete(9002);
  }
});

test('无覆盖原文的魂印 definition 结构不变', () => {
  const catalog = buildSoulCatalog([{Id: 9003, petId: [1], tips: '受到的所有攻击伤害减少10%', isAdv: 0, intensify: 0, to: 0}], []);
  const def = catalog.definitions[0];
  assert.equal(Object.hasOwn(def, 'textOverride'), false);
  assert.deepEqual(Object.keys(def), ['id', 'monsterId', 'effectIconId', 'sources', 'description', 'longDescriptions', 'variant',
    'support', 'reason', 'assumptions', 'families', 'requirements', 'calibrated', 'rules']);
});

test('火眼金睛：仅界面信息的魂印编译为无战斗效果（complete，规则为空），战斗照常进行', async () => {
  const {compileSoulText} = await import('../../souls/compile.mjs');
  const r = compileSoulText('永久看穿敌方精灵血量');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, []);
  assert.deepEqual(r.families, ['no-battle-effect']);
  // A display-only clause never hides an unparsed clause next to it.
  assert.equal(compileSoulText('永久看穿敌方精灵血量；未知效果').supported, false);
  const catalog = buildSoulCatalog([{Id: 224, petId: [1], tips: '火眼金睛'}], []);
  assert.equal(catalog.definitions[0].support, 'complete');
  assert.deepEqual(catalog.definitions[0].families, ['no-battle-effect']);
});
});

describe('soul-turn-start-execute', () => {
// #34 / soul #208 (2882): 「回合开始时,若对手体力低于25%,则所有技能必定瞬杀对手」 checks the foe's HP at round start.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const SOUL = '回合开始时,若对手体力低于25%,则所有技能必定瞬杀对手（boss无效）';

function battle(foeHp) {
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 0, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: buildSoulCatalog([{Id: 9001, petId: [1], tips: SOUL}], [])};
  const mode = compileSoulText(SOUL).assumptions?.length ? 'model' : 'complete';
  const state = createBattle({seed: 1, fighters: [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: i ? 100 : 150},
    ...(i === 0 ? {soul: {mode, id: 'effectIcon:9001'}} : {})}))}, data);
  state.fighters[1].hp = foeHp;
  return {state, data};
}

test('2882 compiles to a round-start flag read after each skill', () => {
  // Rules are wrapped in the boss gate, so look inside each hook's rule tree.
  const rules = compileSoulText(SOUL).rules;
  const tree = hook => JSON.stringify(rules.filter(r => r.hook === hook));
  assert.match(tree('turnStart'), /"op":"flagSet","key":"executeBelow25"/);
  assert.match(tree('afterSkill'), /"op":"flag","key":"executeBelow25"/);
  assert.doesNotMatch(tree('afterSkill'), /hpBelow/);
});

test('a foe pushed below 25% during the round is not executed until the next round start', () => {
  const {state, data} = battle(260);
  const r1 = stepBattle(state, [3, 3], data);           // status moves: no damage, foe stays at 260 (26%)
  assert.equal(r1.fighters[1].hp, 260);
  const r2 = stepBattle(r1, [1, 3], data);              // the hit takes the foe below 25%; round start saw 26%
  assert.ok(r2.fighters[1].hp > 0 && r2.fighters[1].hp < 250, `hp ${r2.fighters[1].hp}`);
  const r3 = stepBattle(r2, [3, 3], data);              // round start sees < 25%: any skill executes
  assert.equal(r3.fighters[1].hp, 0);
});

test('a foe already below 25% at round start is executed by any skill that round', () => {
  const {state, data} = battle(200);
  assert.equal(stepBattle(state, [3, 3], data).fighters[1].hp, 0);
});
});

describe('soul-use-timing', () => {
// #34「使用」包括 miss: soul clauses worded 使用技能 / 使用攻击技能 / 所有技能 (and 每回合若自身后出手 PP drain) resolve on
// the holder's beforeSkill node — after PP is paid, before the hit check — so a miss or a skill voided by the foe's soul
// still triggers them. Hit-dependent clauses stay after the hit.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
function battle({soul, foeSoul = null, miss = false, spd = [150, 100], side = null}) {
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 80 : 0, Type: 1, MaxPP: 40,
    Accuracy: ID === 1 && miss ? 0 : 100, MustHit: 0, Priority: 0, CritRate: 0,
    SideEffect: ID === 1 && side ? side.ids : [], SideEffectArg: ID === 1 && side ? side.args : []}));
  const rows = [{Id: 9001, petId: [1], tips: soul}, ...(foeSoul ? [{Id: 9002, petId: [2], tips: foeSoul}] : [])];
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: buildSoulCatalog(rows, [])};
  const mode = t => (compileSoulText(t).assumptions?.length ? 'model' : 'complete');
  const fighters = [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(i === 0 ? {soul: {mode: mode(soul), id: 'effectIcon:9001'}} : foeSoul ? {soul: {mode: mode(foeSoul), id: 'effectIcon:9002'}} : {})}));
  return {state: createBattle({seed: 3, fighters}, data), data};
}
const statusOf = f => (f.statuses ?? []).map(s => s.id);

test('使用攻击技能时 100% status: applied even when the attack misses; not on a status move', () => {
  const soul = '使用攻击技能时有100%概率使对手冻伤';
  assert.equal(compileSoulText(soul).rules[0].hook, 'beforeSkill');
  const {state, data} = battle({soul, miss: true});
  const next = stepBattle(state, [1, 3], data);
  assert.ok(next.events.some(e => e.text === '未命中'));
  assert.ok(statusOf(next.fighters[1]).length > 0, 'frozen on a miss');
  const status = battle({soul});
  assert.equal(statusOf(stepBattle(status.state, [3, 3], status.data).fighters[1]).length, 0, 'status move is not an attack');
});

test('所有技能 / 使用技能时: a status move and a missed attack both trigger', () => {
  const stage = battle({soul: '使用技能时，100%概率使自身速度提升1个等级', miss: true});
  const s1 = stepBattle(stage.state, [1, 3], stage.data);
  assert.equal(s1.fighters[0].stages.spd, 1);
  assert.equal(stepBattle(s1, [3, 3], stage.data).fighters[0].stages.spd, 2);
});

test('a skill voided by the foe soul still triggers the holder\'s 使用 clause', () => {
  // Foe soul: round 1 voids every skill of the holder (engine grammar, beforeFoeSkill + roundIs 1).
  const foeSoul = '首次登场，对手当回合技能失效';
  assert.match(JSON.stringify(compileSoulText(foeSoul).rules), /negateFoeSkill/);
  const {state, data} = battle({soul: '使用攻击技能时有100%概率使对手冻伤', foeSoul});
  const next = stepBattle(state, [1, 3], data);
  assert.ok(next.events.some(e => e.text.includes('因对手魂印失效')));
  assert.ok(statusOf(next.fighters[1]).length > 0);
});

test('hit-dependent clauses stay after the hit', () => {
  assert.equal(compileSoulText('每次造成伤害高于200,则有50%概率使对手害怕').rules[0].hook, 'afterAttack');
  assert.equal(compileSoulText('每次攻击20%概率附加20点固定伤害').rules[0].hook, 'afterAttack');
});

test('每回合若自身后出手 PP drain resolves on use (beforeSkill) and only when moving second', () => {
  const soul = '每回合若自身后出手则100%使对手所有PP降低2点，并恢复自身已损失体力的1/2';
  assert.equal(compileSoulText(soul).rules[0].hook, 'beforeSkill');
  const slow = battle({soul, miss: true, spd: [50, 100]});
  const next = stepBattle(slow.state, [1, 3], slow.data);
  assert.ok(next.events.some(e => e.text === '未命中'));
  assert.ok(next.fighters[1].moves.every(m => m.pp <= 38), 'PP drained though the attack missed');
  const fast = battle({soul, spd: [150, 100]});
  assert.ok(stepBattle(fast.state, [1, 3], fast.data).fighters[1].moves.some(m => m.pp === 40));
});

test('skill side: a skill voided by the foe soul still resolves 4 (使用成功时); miss-only 1282 does not fire', () => {
  const foeSoul = '首次登场，对手当回合技能失效';
  const voided = battle({soul: '使用技能时，10%概率使自身速度提升1个等级', foeSoul, side: {ids: [4, 1282], args: [0, 100, 1, 100]}});
  const next = stepBattle(voided.state, [1, 3], voided.data);
  assert.ok(next.events.some(e => e.text.includes('因对手魂印失效')));
  assert.equal(next.fighters[0].stages.atk, 1, '4 resolves on a voided skill');
  assert.ok(next.fighters[0].hp > 0, '1282 (未命中则自身死亡) is miss-only');
});

// #34 时点词统一: 「自己出手时」 is every action by the holder (出手 = 成功使用技能), not 「先出手时」.
test('自己出手时 applies when the holder moves second too', () => {
  const soul = '自己出手时,若体力高于对手,则所有攻击技能威力翻倍';
  assert.doesNotMatch(JSON.stringify(compileSoulText(soul).rules), /movedFirst/);
  const slow = battle({soul, spd: [50, 100]});
  slow.state.fighters[1].hp = 900;
  // Control: same soul, condition false (holder HP below the foe's).
  const plain = battle({soul, spd: [50, 100]});
  plain.state.fighters[1].hp = 900; plain.state.fighters[0].hp = 800;
  const dealt = b => 900 - stepBattle(b.state, [1, 3], b.data).fighters[1].hp;
  assert.ok(dealt(slow) > dealt(plain) * 1.6, `${dealt(slow)} vs ${dealt(plain)}`);
});
});

describe('soul-wing-of-rebirth', () => {
// Issue #38: Wing of Rebirth (372/574) and verified classic souls (22, 217, 218, 219, 220).

const BASE = {hp: 1000, atk: 120, def: 100, spAtk: 120, spDef: 100, spd: 120};
const iconsJson = JSON.parse(fs.readFileSync('data/client-decoded/effectIcon.json', 'utf8')).data.root.effect;
const petEffectJson = JSON.parse(fs.readFileSync('data/client-decoded/petEffectIcon.json', 'utf8')).data.data;

function loadRealIcons(ids) {
  const uniq = [...new Set(ids)];
  const rows = uniq.map(id => iconsJson.find(i => i.Id === id)).filter(Boolean);
  const longs = petEffectJson.filter(r => uniq.includes(r.effecticonid));
  return buildSoulCatalog(rows, longs);
}

function makeBattle({soulIds = [null, null], moves = {}, boss = 0, seed = 1, spd = [150, 100], hp = [null, null], stages = [{}, {}]} = {}) {
  const realIds = soulIds.filter(Boolean);
  const catalog = loadRealIcons(realIds);
  const defaultMoves = [1, 2, 3, 4, 5].map(ID => ({
    ID,
    Name: '技能' + ID,
    Category: ID === 3 ? 4 : 1,
    Power: ID === 3 ? 0 : 100,
    Type: 1,
    MaxPP: 40,
    Accuracy: 100,
    MustHit: 1,
    Priority: 0,
    CritRate: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...(moves[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID, idx) => ({
    ID: soulIds[idx] ? (iconsJson.find(i => i.Id === soulIds[idx])?.petId?.[0] ?? ID) : ID,
    DefName: '精灵' + ID,
    Type: 1,
    stats: BASE,
    regularMoveIds: [1, 2, 3, 4],
    fifthMoveIds: [5],
  }));
  const data = {
    moves: defaultMoves,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters,
    soulCatalog: catalog,
  };
  const fighters = [0, 1].map(i => ({
    monsterId: monsters[i].ID,
    moveIds: [1, 2, 3, 4, 5],
    stats: {...BASE, spd: spd[i]},
    ...(soulIds[i] ? {soul: {mode: 'model', id: `effectIcon:${soulIds[i]}`}} : {}),
  }));
  const state = createBattle({seed, maxRounds: 15, boss, fighters}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  return {data, state};
}

test('372 / 574 短长说明完全一致且开局初始为 0 层神耀能量', () => {
  for (const id of [372, 574]) {
    const icon = iconsJson.find(i => i.Id === id);
    const longRow = petEffectJson.find(r => r.effecticonid === id);
    assert.ok(icon && longRow);
    const shortRule = compileSoulText(icon.tips);
    const longRule = compileSoulText(longRow.Desc);
    assert.equal(shortRule.supported, true, `${id} tips failed: ${shortRule.reason}`);
    assert.equal(longRule.supported, true, `${id} long failed: ${longRule.reason}`);
    assert.equal(compatibleDescriptions(shortRule.rules, longRule.rules), true, `${id} short vs long mismatch`);
  }
  const {state} = makeBattle({soulIds: [574, null]});
  assert.equal(gloryLayers(state.fighters[0]), 0);
});

test('1层减伤(8%*N)与5层攻击先制+1；状态技能不吃5层先制；技能效果可叠加层数', () => {
  // Compare at equal non-crit RNG (side 0 passes with Category 4 move 3 so turn 1 consumes same RNG rolls)
  const ctrl = makeBattle({soulIds: [null, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  const sCtrl = stepBattle(ctrl.state, [3, 1], ctrl.data);
  const dmgNoSoul = sCtrl.events.find(e => e.damage)?.damage;

  // 2 layers = 16% damage reduction (tier 3 heal is not yet active)
  const two = makeBattle({soulIds: [372, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  two.state.fighters[0].gloryLayers = 2;
  const sTwo = stepBattle(two.state, [3, 1], two.data);
  const dmgTwoLayers = sTwo.events.find(e => e.damage)?.damage;
  assert.ok(Math.abs(dmgTwoLayers - Math.floor(dmgNoSoul * 0.84)) <= 2, `${dmgTwoLayers} vs ${dmgNoSoul * 0.84}`);

  // 5 layers = 40% reduction (use move 3 for self so 5-layer attack priority doesn't alter roll order)
  const fiveDmg = makeBattle({soulIds: [372, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  fiveDmg.state.fighters[0].gloryLayers = 5;
  const sFiveDmg = stepBattle(fiveDmg.state, [3, 1], fiveDmg.data);
  const dmgFiveLayers = sFiveDmg.events.find(e => e.damage)?.damage;
  assert.ok(Math.abs(dmgFiveLayers - Math.floor(dmgNoSoul * 0.6)) <= 2, `${dmgFiveLayers} vs ${dmgNoSoul * 0.6}`);

  // 5 layers attack priority +1 beats foe prio 0 despite slower speed (100 < 150)
  const five = makeBattle({soulIds: [372, null], moves: {1: {Power: 100}}, spd: [100, 150]});
  five.state.fighters[0].gloryLayers = 5;
  const sFive = stepBattle(five.state, [1, 1], five.data);
  const firstOrderLog = sFive.events.findIndex(e => e.text.includes('精灵1 使用'));
  const secondOrderLog = sFive.events.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(firstOrderLog >= 0 && firstOrderLog < secondOrderLog, 'expected 精灵1 (prio+1) to act before 精灵2');

  // Status move does NOT receive 5-layer +1 priority
  const statusMove = makeBattle({soulIds: [574, null], spd: [100, 150]});
  statusMove.state.fighters[0].gloryLayers = 5;
  const sStatus = stepBattle(statusMove.state, [3, 1], statusMove.data);
  const s1 = sStatus.events.findIndex(e => e.text.includes('精灵1 使用'));
  const s2 = sStatus.events.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(s2 >= 0 && s2 < s1, 'status move must not receive +1 priority');

  // Skill effect 860 adds layers cleanly from 0 up to cap 5
  const gain = makeBattle({
    soulIds: [372, null],
    moves: {3: {Category: 4, Power: 0, SideEffect: [860], SideEffectArg: [3]}},
  });
  let sGain = stepBattle(gain.state, [3, 1], gain.data);
  assert.equal(gloryLayers(sGain.fighters[0]), 3);
  sGain = stepBattle(sGain, [3, 1], gain.data);
  assert.equal(gloryLayers(sGain.fighters[0]), 5, '372 上限为 5 层');
});

test('2层免疫异常与能力下降；3层出手后回合结束回血1/3', () => {
  const b2 = makeBattle({
    soulIds: [372, null],
    moves: {
      1: {Category: 4, Power: 0},
      2: {Category: 1, Power: 100, SideEffect: [10, 4], SideEffectArg: [100, 0, 100, -2]}, // 100% status + statId0 -2
    },
    spd: [100, 150],
    hp: [500, 1000],
  });
  b2.state.fighters[0].gloryLayers = 3;
  const s2 = stepBattle(b2.state, [1, 2], b2.data);
  assert.equal(s2.fighters[0].statuses.length, 0, '2层应免疫异常状态');
  assert.ok(Object.values(s2.fighters[0].stages).every(v => v === 0), '2层应免疫所有能力下降');
  // Self used move 1 (acted!) and has 3 layers -> end of turn healed 1/3 maxHp (333)
  assert.ok(s2.fighters[0].hp > 500, '3层出手后回合结束应回血');

  // If NOT acted (fear stops action before first action), 3-layer heal does NOT fire on turn 1
  const notActed = makeBattle({soulIds: [372, null], spd: [100, 150], hp: [500, 1000]});
  notActed.state.fighters[0].gloryLayers = 3;
  notActed.state.fighters[0].statuses.push({id: 7, turns: 1});
  const sNot = stepBattle(notActed.state, [1, 3], notActed.data);
  assert.equal(sNot.fighters[0].hp, 500, '未出手过时不触发3层回血');
});

test('4层免疫并反弹固定伤害（双方均4层时不再弹跳，不无限递归）', () => {
  const b = makeBattle({
    soulIds: [372, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  b.state.fighters[0].gloryLayers = 4;
  const s = stepBattle(b.state, [1, 2], b.data);
  assert.equal(s.fighters[1].hp, 800, '4层应反弹200点固定伤害给对手');

  const ctrl = makeBattle({
    soulIds: [null, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  const sCtrl = stepBattle(ctrl.state, [1, 2], ctrl.data);
  assert.equal(sCtrl.fighters[1].hp, 1000);
  const ctrlTaken = 1000 - sCtrl.fighters[0].hp;
  const gloryTaken = 1000 - s.fighters[0].hp;
  assert.ok(ctrlTaken - gloryTaken >= 200, `4层应免疫200固伤 (${ctrlTaken} vs ${gloryTaken})`);

  const mirror = makeBattle({
    soulIds: [372, 372],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  mirror.state.fighters[0].gloryLayers = 4;
  mirror.state.fighters[1].gloryLayers = 4;
  const sMirror = stepBattle(mirror.state, [1, 2], mirror.data);
  assert.equal(sMirror.fighters[1].hp, 1000, '双方均4层时反弹的固定伤害也被免疫，不无限弹跳');
});

test('574 6层：增伤60%、第五不耗层、非赛尔4回合清零+下回合先制+3、赛尔击败清零+下回合先制+3', async () => {
  // 6-layer +60% attack damage vs 0-layer control
  const ctrl = makeBattle({soulIds: [574, null], moves: {1: {Power: 100}}, spd: [150, 100]});
  const sCtrl = stepBattle(ctrl.state, [1, 3], ctrl.data);
  const ctrlDmg = 1000 - sCtrl.fighters[1].hp;

  const sixDmg = makeBattle({soulIds: [574, null], moves: {1: {Power: 100}}, spd: [150, 100]});
  sixDmg.state.fighters[0].gloryLayers = 6;
  const sSix = stepBattle(sixDmg.state, [1, 3], sixDmg.data);
  const dmgSix = 1000 - sSix.fighters[1].hp;
  assert.ok(dmgSix >= Math.floor(ctrlDmg * 1.5), `6层攻击应增伤60%: ${dmgSix} vs ${ctrlDmg}`);

  // 5th move (effect 865) does NOT consume layers at cap 6
  const fifth = makeBattle({
    soulIds: [574, null],
    moves: {5: {Category: 1, Power: 150, SideEffect: [865], SideEffectArg: [10]}},
    boss: 1,
    spd: [150, 100],
  });
  fifth.state.fighters[0].gloryLayers = 6;
  let sFifth = stepBattle(fifth.state, [5, 3], fifth.data);
  assert.equal(gloryLayers(sFifth.fighters[0]), 6, '574 6层第五技能不应消耗神耀能量');

  // PvE 4-turn reset & next-turn priority +3
  for (let r = 2; r <= 4; r++) sFifth = stepBattle(sFifth, [3, 3], fifth.data);
  assert.equal(gloryLayers(sFifth.fighters[0]), 0, '非赛尔对战6层维持4回合后神耀能量清零');

  const pve = makeBattle({soulIds: [574, null], boss: 1, spd: [50, 200]});
  pve.state.fighters[0].gloryLayers = 6;
  let sPve = pve.state;
  for (let r = 1; r <= 4; r++) sPve = stepBattle(sPve, [3, 3], pve.data);
  assert.equal(gloryLayers(sPve.fighters[0]), 0);
  const prevLen = sPve.events.length;
  sPve = stepBattle(sPve, [1, 1], pve.data);
  const roundEvents = sPve.events.slice(prevLen);
  const idx0 = roundEvents.findIndex(e => e.text.includes('精灵1 使用'));
  const idx1 = roundEvents.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(idx0 >= 0 && idx0 < idx1, '清零后下回合应先制+3');

  // PvP (boss=0) KO resets glory to 0
  const pvp = makeBattle({soulIds: [574, null], boss: 0, hp: [1000, 10], spd: [150, 100]});
  pvp.state.fighters[0].gloryLayers = 6;
  const sPvp = stepBattle(pvp.state, [1, 3], pvp.data);
  assert.equal(sPvp.result, 'A');
  assert.equal(gloryLayers(sPvp.fighters[0]), 0, '赛尔对战击败对手后神耀能量清零');

  const plan = await analyzeStrategy(sFifth, fifth.data, {approximate: true, samples: 1, iterations: 10});
  assert.ok(plan && Array.isArray(plan.actions) && Array.isArray(plan.policies));
});

test('经典魂印 217 无限战意、218 圣化战意、219 九尾重生、22/220 22日爆发', () => {
  const xTeam = makeBattle({soulIds: [217, 218], spd: [120, 120]});
  assert.equal(xTeam.state.fighters[0].maxHp, 1020);
  assert.equal(xTeam.state.fighters[0].stats.atk, 130);
  assert.equal(xTeam.state.fighters[0].stats.def, 120);
  assert.equal(xTeam.state.fighters[0].stats.spd, 130);
  assert.equal(xTeam.state.fighters[1].maxHp, 1035);
  assert.equal(xTeam.state.fighters[1].stats.atk, 136);
  assert.equal(xTeam.state.fighters[1].stats.def, 126);
  assert.equal(xTeam.state.fighters[1].stats.spd, 138);

  const lunar = makeBattle({soulIds: [22, 220], spd: [120, 120]});
  assert.equal(lunar.state.fighters[0].maxHp, 1020);
  assert.equal(lunar.state.fighters[0].stats.atk, 170);
  assert.equal(lunar.state.fighters[0].stats.spAtk, 180);
  assert.equal(lunar.state.fighters[0].stats.spd, 180);
  assert.equal(lunar.state.fighters[1].stats.atk, 170);
  assert.equal(lunar.state.fighters[1].stats.spAtk, 170);
  assert.equal(lunar.state.fighters[1].stats.spd, 170);

  // 219 九尾重生: 100% rebirth once full HP, without clearing stat stages; 2nd KO finishes battle
  const fox = makeBattle({
    soulIds: [219, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 500}},
    spd: [100, 150],
    hp: [50, 1000],
    stages: [{atk: 2}, {}],
  });
  let sFox = stepBattle(fox.state, [1, 2], fox.data);
  assert.equal(sFox.result, null, '九尾重生触发二命，第一次致死不应落败');
  assert.equal(sFox.fighters[0].hp, 1000, '九尾重生回满HP');
  assert.equal(sFox.fighters[0].stages.atk, 2, '九尾重生不额外清除能力等级');
  sFox.fighters[0].hp = 50;
  sFox = stepBattle(sFox, [1, 2], fox.data);
  assert.equal(sFox.result, 'B', '九尾重生仅限一次，第二次致死正常落败');
});
});
