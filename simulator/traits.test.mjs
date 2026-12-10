import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, cloneBattleState, parseEffects} from './engine.mjs';
import {analyzeStrategy} from './strategy.mjs';
import {SKILL_EFFECTS, applySkillHook, invokeSkillEffect} from './effects/registry.mjs';
import {traitApprox, traitsForIcons} from './traits/index.mjs';
import {testPredicate} from './traits/predicates.mjs';

const MIGRATED = [10, 11, 12, 14, 15, 16, 29, 33, 43, 94, 180, 570, 641, 831, 847, 1315, 1342];
const ADDED = [102, 466, 471, 499, 505, 521, 583, 626, 691, 699, 749, 846, 870, 963, 977, 1005, 1145, 1148, 1254, 1925, 1938, 1955, 2181, 2183];
const MISSING = [978, 1902, 2061, 2082, 2323, 2340];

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
  assert.throws(() => invokeSkillEffect(978, [], {}), /未注册技能效果 978/);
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

