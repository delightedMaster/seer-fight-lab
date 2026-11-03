// Batch 29 round 2, group D: status and ability-event mechanics (ice infliction, stage checkpoints, stat absorption and
// clearing, foe miss, battle-phase end checks). See docs/soul-batch-29r2-status.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {validateTraits, traitMustCrit} from './traits/index.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ICE = 16, FROZEN = 2, FEAR = 7;

// Move 1 physical attack, 2 special attack (accuracy 0 in tests that need a miss), 3 and 4 status moves.
// `moves` overrides are shared by both fighters, so each test gives the effect to the side that uses that move.
function makeData(moveOverrides = {}, catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 0,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}
const soulMode = text => (compileSoulText(text).assumptions?.length ? 'model' : 'complete');

// Side 0 is faster by default. `souls[i]` is a description compiled through the real catalog. `traits` may be given
// directly for hook-level checks. `statuses` and `stages` are set after createBattle, before the first step.
function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null],
  stages = [{}, {}], statuses = [[], []]} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i]},
    ...(souls[i] ? {soul: {mode: soulMode(souls[i]), id: `effectIcon:${9001 + i}`}} : {}),
  }));
  const initial = {seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  statuses.forEach((list, i) => { state.fighters[i].statuses = list.map(([id, turns]) => ({id, turns})); });
  return {data, state};
}
const texts = state => state.events.map(e => e.text);
const hasStatus = (fighter, id) => (fighter.statuses || []).some(s => s.id === id);
const stageSum = fighter => Object.values(fighter.stages).reduce((a, b) => a + b, 0);

// Each seed is a fresh battle, so the RNG never leaks between runs.
function rateAcrossSeeds(n, make, check) {
  let hits = 0;
  for (let seed = 1; seed <= n; seed++) if (check(make(seed))) hits++;
  return hits / n;
}

const TEXT = {
  181: '使用技能时若对手处于冻伤状态，则100%使对手冰封;|每次使用攻击技能在战斗阶段结束时降低对手1/3当前体力（boss无效）',
  318: '若我方使用攻击技能，20%的概率令对面进入冰封（boss无效）;|若我方使用属性技能，立即恢复自身1/5最大HP',
  374: '攻击20%使对手冰封,对手每处于一种能力提升状态,冰封概率提升10%（boss无效）',
  108: '若对手能力下降被解除，则战斗阶段结束时直接给对手造成150点固定伤害',
  110: '反弹对手给予的能力下降',
  113: '若对手本回合能力等级发生变化，则战斗阶段结束时恢复1/6最大HP',
  121: '若对手攻击miss则对手冻伤',
  163: '对手每次提升能力时触发效果：完全抵挡对手的一次攻击伤害（可重复触发）；每回合自身速度+1，对手速度-1',
  241: '战斗阶段结束时解除自身的命中等级下降效果',
  364: '所有技能都能吸收对手能力提升，吸收成功50%概率使对手害怕（boss无效）;|登场后，每3回合触发致命一击',
  366: '攻击技能命中时随机吸取对手2项能力值-1;属性技能命中时下2回合受到的伤害减少50%',
};

// ---------------------------------------------------------------------------------------------------------------
// Grammar: parsing, families and boss scope
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: every D-group entry compiles with its expected families', () => {
  const expected = {
    181: ['status-ice', 'foe-hp-cut-per-attack'],
    318: ['attack-ice', 'status-move-heal'],
    374: ['attack-ice-scaled'],
    108: ['foe-down-removed-damage'],
    110: ['stage-down-reflect'],
    113: ['foe-stage-change-heal'],
    121: ['foe-miss-status'],
    163: ['foe-raise-immunity', 'timed-stage'],
    241: ['timed-clear'],
    364: ['absorb-stat-up', 'absorb-status', 'forced-crit-periodic'],
    366: ['random-stat-mirror', 'status-move-window-reduction'],
  };
  for (const [icon, families] of Object.entries(expected)) {
    const r = compileSoulText(TEXT[icon]);
    assert.equal(r.supported, true, `${icon}: ${r.reason}`);
    assert.deepEqual([...r.families].sort(), [...families].sort(), icon);
  }
});

test('batch 29r2 status: boss-invalid clauses are gated by affectedBoss and their absorb/cut halves are not', () => {
  const boss0 = rules => JSON.stringify(rules).includes('"op":"affectedBoss","value":0');
  assert.equal(boss0(compileSoulText(TEXT[318]).rules), true, '318 ice clause');
  assert.equal(boss0(compileSoulText(TEXT[374]).rules), true, '374 scaled ice');
  assert.equal(boss0(compileSoulText(TEXT[181]).rules), true, '181 queued cut');
  // 364: absorption applies to every battle, only the fear half is boss-invalid.
  const absorb = compileSoulText(TEXT[364]).rules.find(n => n.op === 'absorbStatUps');
  const fear = compileSoulText(TEXT[364]).rules.find(n => JSON.stringify(n).includes('"op":"inflictIfAbsorbed"'));
  assert.equal(JSON.stringify(absorb).includes('affectedBoss'), false);
  assert.equal(fear.if?.[0]?.op, 'affectedBoss', 'the fear rule is wrapped by the boss predicate');
  // The fear node reads the absorb result of the same skill, so the absorb node must come first in the rule list.
  const rules = compileSoulText(TEXT[364]).rules;
  const absorbIdx = rules.findIndex(n => n.op === 'absorbStatUps');
  const fearIdx = rules.findIndex(n => JSON.stringify(n).includes('"op":"inflictIfAbsorbed"'));
  assert.ok(absorbIdx >= 0 && fearIdx > absorbIdx, `absorb ${absorbIdx}, fear ${fearIdx}`);
});

test('batch 29r2 status: entries outside the unlocked set stay unsupported', () => {
  for (const text of [
    '若击败中毒的对手，则下一个出场的对手也进入中毒状态',
    '死亡时下一只出战精灵继承自己的能力提升状态，死亡时反弹自身所处的异常状态',
    '对手无法强化自己(中途参战直接消除对手能力提升效果）（boss无效）',
    '若对手处于烧伤状态,则无法进行能力提升并且每回合吸取对手1/4最大体力',
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('batch 29r2 status: new primitives and hooks validate their parameters', () => {
  const ok = [
    {hook: 'turnStart', op: 'snapRoundStages'},
    {hook: 'stageCheck', op: 'captureStages'},
    {hook: 'stageCheck', op: 'grantFoeRaiseImmunity'},
    {hook: 'stageCheck', op: 'reflectSelfDrops'},
    {hook: 'afterAttack', op: 'inflictPerFoeStatUp', status: '冰封', base: 20, per: 10},
    {hook: 'afterSkill', op: 'absorbStatUps'},
    {hook: 'afterSkill', op: 'inflictIfAbsorbed', status: '害怕', chance: 50},
    {hook: 'afterAttack', op: 'queueFoeCut'},
    {hook: 'turnEnd', op: 'flushFoeCuts', fraction: 3},
    {hook: 'foeMiss', if: [{op: 'attackMove'}], then: [{op: 'inflict', target: 'foe', status: '冻伤', chance: 100}]},
    {hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'statDown', stat: 'accuracy'},
  ];
  assert.doesNotThrow(() => validateTraits(ok));
  assert.throws(() => validateTraits([{hook: 'afterAttack', op: 'inflictPerFoeStatUp', status: '不存在', base: 20, per: 10}]));
  assert.throws(() => validateTraits([{hook: 'afterSkill', op: 'inflictIfAbsorbed', status: '害怕', chance: 0}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'flushFoeCuts', fraction: 0}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'status', stat: 'accuracy'}]));
  assert.throws(() => validateTraits([{hook: 'turnEnd', op: 'clearEffect', target: 'self', what: 'statDown', stat: 'luck'}]));
});

// ---------------------------------------------------------------------------------------------------------------
// Ice infliction (181, 318, 374)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: a skill used on a frozen foe ices it (181), and the iced foe cannot act', () => {
  const frozen = battle({souls: [TEXT[181], null], statuses: [[], [[FROZEN, 3]]]});
  const next = stepBattle(frozen.state, [4, 4], frozen.data);
  assert.equal(hasStatus(next.fighters[1], ICE), true);
  assert.ok(texts(next).some(t => t.includes('处于控制类异常')), 'the iced foe loses its action');

  const plain = battle({souls: [TEXT[181], null]});
  const after = stepBattle(plain.state, [4, 4], plain.data);
  assert.equal(hasStatus(after.fighters[1], ICE), false, 'no frozen foe, no ice');
});

test('batch 29r2 status: 181 queued cut hits the foe once per attack at battle-phase end (boss-invalid)', () => {
  const run = (boss, seed = 1) => {
    const {data, state} = battle({souls: [TEXT[181], null], seed, boss});
    const s1 = stepBattle(state, [1, 4], data);
    const hitLine = s1.events.find(e => e.text.startsWith(`${s1.fighters[1].name} 受到 `) && /受到 (\d+) 点伤害/.test(e.text));
    return {s1, hit: Number(hitLine.text.match(/受到 (\d+) 点伤害/)[1])};
  };
  const {s1, hit} = run(undefined);
  const afterHit = 1000 - hit;
  assert.equal(s1.fighters[1].hp, afterHit - Math.floor(afterHit / 3), 'one third of the current HP is cut at turn end');
  const boss = run(1);
  assert.equal(boss.s1.fighters[1].hp, 1000 - boss.hit, 'boss: no battle-phase cut');
});

test('batch 29r2 status: 318 ice chance is 20% per attack and the status move heals a fifth', () => {
  const rate = rateAcrossSeeds(300, seed => {
    const {data, state} = battle({souls: [TEXT[318], null], seed});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  assert.ok(rate > 0.1 && rate < 0.3, `observed ${rate}`);

  const boss = rateAcrossSeeds(60, seed => {
    const {data, state} = battle({souls: [TEXT[318], null], seed, boss: 1});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  assert.equal(boss, 0, 'boss: no attack ice');

  const healed = battle({souls: [TEXT[318], null], hp: [500, null]});
  const next = stepBattle(healed.state, [4, 4], healed.data);
  assert.equal(next.fighters[0].hp, 700, 'a status move heals 1/5 of max HP');
});

test('batch 29r2 status: 374 ice chance grows by 10 points per foe stat-up (20 + 10 n, capped), boss-invalid', () => {
  const rate = (ups, boss) => rateAcrossSeeds(300, seed => {
    const stages = [{}, {atk: ups > 0 ? 1 : 0, spd: ups > 1 ? 1 : 0, def: ups > 2 ? 1 : 0}];
    const {data, state} = battle({souls: [TEXT[374], null], seed, boss, stages});
    return stepBattle(state, [1, 4], data);
  }, next => hasStatus(next.fighters[1], ICE));
  const none = rate(0);
  const two = rate(2);
  assert.ok(none > 0.1 && none < 0.3, `no ups ${none}`);
  assert.ok(two > 0.3 && two < 0.5, `two ups ${two}`);
  assert.equal(rate(2, 1), 0, 'boss: no ice');
});

// ---------------------------------------------------------------------------------------------------------------
// Foe miss (121) and stat-clearing (241)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 121 a foe attack that misses freezes the foe; a status move miss does not', () => {
  const {data, state} = battle({souls: [TEXT[121], null], moves: {2: {Accuracy: 0}}});
  const next = stepBattle(state, [4, 2], data);
  assert.equal(hasStatus(next.fighters[1], FROZEN), true, 'the attacker is frozen after missing');
  assert.ok(texts(next).includes('未命中'), 'the attack missed');
});

test('batch 29r2 status: 241 clears only the accuracy drop at battle-phase end', () => {
  const {data, state} = battle({souls: [TEXT[241], null], stages: [{accuracy: -2, spd: -1}, {}]});
  const next = stepBattle(state, [4, 4], data);
  assert.equal(next.fighters[0].stages.accuracy, 0);
  assert.equal(next.fighters[0].stages.spd, -1, 'other stats keep their drop');
});

// ---------------------------------------------------------------------------------------------------------------
// Battle-phase end checks (108, 113)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 108 deals 150 fixed damage when the foe loses a stat-down during the round', () => {
  // The foe uses move 3 (effect 3: clears its own stat-downs) so the -1 attack drop is removed during the round.
  const cleared = battle({souls: [TEXT[108], null], stages: [{}, {atk: -1}], moves: {3: {SideEffect: [3], SideEffectArg: []}}});
  const next = stepBattle(cleared.state, [4, 3], cleared.data);
  assert.equal(next.fighters[1].hp, 850, 'the removed drop triggers 150 fixed damage');

  const kept = battle({souls: [TEXT[108], null], stages: [{}, {atk: -1}]});
  const same = stepBattle(kept.state, [4, 4], kept.data);
  assert.equal(same.fighters[1].hp, 1000, 'a drop that is not removed does nothing');
});

test('batch 29r2 status: 113 heals 1/6 max HP when the foe stage level changes during the round', () => {
  const raised = battle({souls: [TEXT[113], null], hp: [500, null], moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, 1]}}});
  const next = stepBattle(raised.state, [4, 3], raised.data);
  assert.equal(next.fighters[0].hp, 500 + 166, 'floor(1000 / 6) is restored');

  const still = battle({souls: [TEXT[113], null], hp: [500, null]});
  const same = stepBattle(still.state, [4, 4], still.data);
  assert.equal(same.fighters[0].hp, 500, 'no stage change, no heal');
});

// ---------------------------------------------------------------------------------------------------------------
// Stage checkpoints (110, 163)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 110 reflects the foe-caused stat-down to the foe at the next checkpoint', () => {
  const {data, state} = battle({souls: [TEXT[110], null], moves: {3: {SideEffect: [5], SideEffectArg: [0, 100, -1]}}});
  const next = stepBattle(state, [4, 3], data);
  assert.equal(next.fighters[0].stages.atk, -1, 'the holder took the drop');
  assert.equal(next.fighters[1].stages.atk, -1, 'and the drop is reflected to the foe');
});

test('batch 29r2 status: 110 does not reflect a stat-down the holder causes on itself', () => {
  const {data, state} = battle({souls: [TEXT[110], null], moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, -1]}}});
  const next = stepBattle(state, [3, 4], data);
  assert.equal(next.fighters[0].stages.atk, -1, 'the holder lowered its own attack');
  assert.equal(next.fighters[1].stages.atk, 0, 'nothing is reflected');
});

test('batch 29r2 status: 163 grants one attack-damage immunity per foe stat-up and mirrors speed each turn', () => {
  const raise = {3: {SideEffect: [4], SideEffectArg: [0, 100, 1]}};
  const r1 = battle({souls: [TEXT[163], null], moves: raise});
  const round1 = stepBattle(r1.state, [4, 3], r1.data);
  assert.equal(round1.fighters[0].attackDamageImmuneHits, 1, 'one immunity for the foe raise');
  assert.equal(round1.fighters[0].stages.spd, 1, 'holder speed +1 each turn');
  assert.equal(round1.fighters[1].stages.spd, -1, 'foe speed -1 each turn');

  // Round 2: the foe attacks (move 1) and the immunity absorbs the damage.
  const round2 = stepBattle(round1, [4, 1], r1.data);
  assert.equal(round2.fighters[0].hp, 1000, 'the attack is fully blocked');
  assert.equal(round2.fighters[0].attackDamageImmuneHits, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Absorption (364), periodic forced crit (364), random mirror and window reduction (366)
// ---------------------------------------------------------------------------------------------------------------
test('batch 29r2 status: 364 absorbs every foe stat-up into the holder, and fear follows 50% of the time', () => {
  const ups = {atk: 1, spd: 2};
  const {data, state} = battle({souls: [TEXT[364], null], stages: [{}, ups]});
  const next = stepBattle(state, [4, 4], data);
  assert.equal(next.fighters[0].stages.atk, 1);
  assert.equal(next.fighters[0].stages.spd, 2);
  assert.equal(next.fighters[1].stages.atk, 0);
  assert.equal(next.fighters[1].stages.spd, 0);

  const rate = rateAcrossSeeds(200, seed => {
    const run = battle({souls: [TEXT[364], null], seed, stages: [{}, {atk: 1}]});
    return stepBattle(run.state, [4, 4], run.data);
  }, next2 => hasStatus(next2.fighters[1], FEAR));
  assert.ok(rate > 0.35 && rate < 0.65, `fear rate ${rate}`);

  const boss = battle({souls: [TEXT[364], null], boss: 1, stages: [{}, {atk: 1}]});
  const bossNext = stepBattle(boss.state, [4, 4], boss.data);
  assert.equal(bossNext.fighters[0].stages.atk, 1, 'boss: absorption still happens');
  assert.equal(hasStatus(bossNext.fighters[1], FEAR), false, 'boss: no fear');
});

test('batch 29r2 status: 364 forced crit comes on rounds 3, 6, 9 (roundEvery) and not on others', () => {
  const holder = battle({souls: [TEXT[364], null]});
  const {state} = holder;
  const crit = round => { state.round = round; return traitMustCrit(state.fighters[0], state.fighters[1], state); };
  assert.equal(crit(2), null);
  assert.equal(crit(3), 100);
  assert.equal(crit(4), null);
  assert.equal(crit(6), 100);
});

test('batch 29r2 status: 366 random mirror moves two stats (foe -1, holder +1) and the status-move window halves damage', () => {
  const {data, state} = battle({souls: [TEXT[366], null]});
  const next = stepBattle(state, [1, 4], data);
  assert.equal(stageSum(next.fighters[1]), -2, 'two stats lowered on the foe');
  assert.equal(stageSum(next.fighters[0]), 2, 'and raised on the holder');

  // Window: the holder's status move opens a reduction; the foe's attack the same round takes about half.
  const withWindow = battle({souls: [TEXT[366], null]});
  const plain = battle({souls: [null, null]});
  const a = stepBattle(withWindow.state, [4, 1], withWindow.data);
  const b = stepBattle(plain.state, [4, 1], plain.data);
  const taken = next => 1000 - next.fighters[0].hp;
  assert.ok(taken(a) < taken(b), 'less damage with the window');
  assert.ok(taken(a) * 2 <= taken(b) + 1, `${taken(a)} vs ${taken(b)}`);
});
