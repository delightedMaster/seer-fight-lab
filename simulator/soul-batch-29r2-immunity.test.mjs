import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {createBattle, stepBattle, clearRoundEffects} from './engine.mjs';
import {traitApprox, traitBlocks, traitCritImmunity} from './traits/index.mjs';
import {
  CRIT_IMMUNITY_ASSUMPTION, STATUS_CHANCE_ASSUMPTION, STAT_CHANCE_ASSUMPTION, PRIORITY_ASSUMPTION, ORDER_ASSUMPTION_R2,
  TIMED_FIRST_ASSUMPTION, SHIELD_CHARGE_ASSUMPTION, STATUS_CAP_ASSUMPTION, ROUND_PROTECT_ASSUMPTION,
  CRIT_REFLECT_ASSUMPTION, KO_STATUS_ASSUMPTION,
} from './souls/grammar-immunity.mjs';

// Battle fixture: holder is monster 900 (speed 150 by default), foe is monster 1 (speed 100). Traits are given
// directly as compiled rules (config.traits), so no soul catalog is needed. Move 1 is a physical attack, move 5 a
// priority (Priority 1) attack, moves 2 / 3 / 4 are a special attack and two non-damaging moves.
const STATS = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const MOVES = [
  {ID: 1, Name: '攻击', Type: 1, Category: 1, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 2, Name: '特攻', Type: 1, Category: 2, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 3, Name: '等待技能', Type: 1, Category: 4, Power: 0, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 4, Name: '状态技能', Type: 1, Category: 4, Power: 0, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []},
  {ID: 5, Name: '先制攻击', Type: 1, Category: 1, Power: 40, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 1, CritRate: 0, SideEffect: [], SideEffectArg: []},
];
const DATA = {
  moves: MOVES, effects: [], types: [{id: 1, en: ['normal']}],
  relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
  monsters: [900, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4, 5], fifthMoveIds: []})),
};
const POISON = 1; // status id of 中毒
const PARALYSIS = 17; // status id of 瘫痪

function battle({holder = [], foe = [], holderSpd = 150, foeSpd = 100, holderMoves = [3, 2, 4, 1], foeMoves = [1, 2, 3, 5], seed = 11, holderHp = null} = {}) {
  const fighters = [
    {monsterId: 900, stats: {...STATS, spd: holderSpd}, moveIds: holderMoves, traits: holder.length ? holder : undefined},
    {monsterId: 1, stats: {...STATS, spd: foeSpd}, moveIds: foeMoves, traits: foe.length ? foe : undefined},
  ];
  const state = createBattle({seed, mode: 'strict', fighters}, DATA);
  if (holderHp != null) state.fighters[0].hp = holderHp;
  return state;
}
const rulesOf = text => {
  const r = compileSoulText(text);
  assert.equal(r.supported, true, `${text}: ${r.reason}`);
  return r;
};
const seeds = n => Array.from({length: n}, (_, i) => i + 1);
const fraction = (values, predicate) => values.filter(predicate).length / values.length;
const hasStatus = (fighter, id) => (fighter.statuses ?? []).some(s => s.id === id);

test('group B immunity wording parses to the intended rules and families', () => {
  // Probability immunity: rolled per attempt, so the chance is stored on the node.
  let r = rulesOf('50%免疫对手致命一击造成的伤害');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', chancePercent: 50}]);
  assert.deepEqual(r.families, ['crit-damage-immunity']);
  assert.ok(r.assumptions.includes(CRIT_IMMUNITY_ASSUMPTION));
  // 257 carries a monster-name prefix and a leading 有.
  r = rulesOf('圣皇 有35%概率免疫对手致命一击造成的伤害');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', chancePercent: 35}]);
  r = rulesOf('50%概率免疫异常状态');
  assert.deepEqual(r.rules, [{op: 'immuneStatus', chancePercent: 50}]);
  assert.ok(r.assumptions.includes(STATUS_CHANCE_ASSUMPTION));
  // 27: the 满体力时 condition is applied by the clause compiler; 100% stays the deterministic form.
  r = rulesOf('满体力时100%免疫异常状态，满体力时50%概率免疫能力下降状态');
  assert.deepEqual(r.rules, [
    {if: [{op: 'hpBelow', percent: 100, compare: 'eq'}], then: [{op: 'immuneStatus'}]},
    {if: [{op: 'hpBelow', percent: 100, compare: 'eq'}], then: [{op: 'immuneStatus', kind: 'statDown', chancePercent: 50}]},
  ]);
  assert.ok(r.assumptions.includes(STAT_CHANCE_ASSUMPTION));
  assert.deepEqual(rulesOf('100%概率免疫异常状态').rules, [{op: 'immuneStatus'}]); // existing deterministic path, unchanged

  // Foe-move dependent immunity: 招式先制值大于 0 is the same test as 先制技能 everywhere else.
  r = rulesOf('对方使用先制时我方不会出现异常状态');
  assert.deepEqual(r.rules, [{if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'immuneStatus'}]}]);
  assert.ok(r.assumptions.includes(PRIORITY_ASSUMPTION));
  assert.deepEqual(rulesOf('对手使用先手技能时，自身免疫异常状态').rules, [{if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'immuneStatus'}]}]);
  assert.deepEqual(rulesOf('若对方先出手则本回合免疫异常状态').rules, [{if: [{op: 'movedFirst', value: false}], then: [{op: 'immuneStatus'}]}]);
  assert.ok(rulesOf('若对方先出手则本回合免疫异常状态').assumptions.includes(ORDER_ASSUMPTION_R2));
  r = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%（BOSS无效）');
  assert.deepEqual(r.rules, [{hook: 'modifyIncoming', if: [{op: 'affectedBoss', value: 0}], then: [
    {if: [{op: 'movePriorityAbove', n: 0}], then: [{op: 'mulIncoming', pct: -60}]}]}]);

  // Timed windows that start on the first mover (先出手时) and the second-mover heal.
  r = rulesOf('先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力');
  assert.deepEqual(r.rules[0], {hook: 'afterSkill', if: [{op: 'movedFirst', value: true}], then: [
    {if: [{op: 'turnAtLeast', n: 0}], then: [{hook: 'afterSkill', duration: 'nTurns', n: 2, actions: [{op: 'immuneStatus'}]}]}]});
  assert.deepEqual(r.rules[1], {hook: 'afterSkill', if: [{op: 'movedFirst', value: false}], then: [{op: 'heal', fraction: 3}]});
  assert.deepEqual(r.families.sort(), ['timed-heal', 'timed-status-immunity']);
  assert.ok(r.assumptions.includes(TIMED_FIRST_ASSUMPTION));
  assert.ok(rulesOf('伙伴效果 :先出手时2回合内免疫异常状态；后出手时立即恢复1/2体力').rules.length === 2);

  // Counted and duration forms.
  r = rulesOf('得到一块护盾，免疫一次异常状态');
  assert.deepEqual(r.rules, [{hook: 'onEntry', duration: 'nTimes', n: 1, actions: [{op: 'immuneStatus'}]}]);
  assert.ok(r.assumptions.includes(SHIELD_CHARGE_ASSUMPTION));
  r = rulesOf('所有自身受到的异常状态只持续一回合');
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'statusTurnCap', turns: 1}]);
  assert.ok(r.assumptions.includes(STATUS_CAP_ASSUMPTION));
  r = rulesOf('回合类效果无法被消除');
  assert.deepEqual(r.rules, [{hook: 'onEntry', op: 'protectRoundEffects'}]);
  assert.ok(r.assumptions.includes(ROUND_PROTECT_ASSUMPTION));

  // Crit reflection and the faint-time paralysis.
  r = rulesOf('免疫并反弹对手造成的致命一击，死亡时对手有50%概率瘫痪');
  assert.deepEqual(r.rules, [{op: 'immuneFoeCrit', reflect: true}, {hook: 'onKo', op: 'inflict', target: 'foe', status: '瘫痪', chance: 50}]);
  assert.ok(r.assumptions.includes(CRIT_REFLECT_ASSUMPTION));
  assert.ok(r.assumptions.includes(KO_STATUS_ASSUMPTION));
});

test('wording outside the closed forms stays unsupported', () => {
  for (const text of [
    '0%概率免疫异常状态',
    '101%概率免疫异常状态',
    '首次上场,对手当回合技能失效并翻转对手能力提升状态（BOSS无效）', // 翻转 has no closed primitive
    '先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力；未知奖励', // unmatched sibling
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
  }
});

test('128 keeps its short text supported but its long text blocks the catalog entry', () => {
  // The 限定效果（每场战斗限1次） long text is outside the closed grammar; the catalog must stay unsupported.
  const catalog = buildSoulCatalog([{Id: 128, petId: [2724], tips: '首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态', isAdv: 0, intensify: 0, to: 0}],
    [{id: 1, effecticonid: 128, petid: 2724, Desc: '限定效果（每场战斗限1次）：\r\n登场时：\r\n2回合内受到致命伤害都保留1点体力\r\n2回合内免疫异常状态', isAdv: 0}]);
  const [def] = catalog.definitions;
  assert.equal(def.support, 'unsupported');
  assert.match(def.reason, /长说明/);
});

test('probabilistic status immunity: the roll is per attempt and uses the given random only', () => {
  const state = battle({holder: rulesOf('50%概率免疫异常状态').rules});
  const holder = state.fighters[0], foe = state.fighters[1];
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, () => 0.1), true);  // 10 < 50: immune
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, () => 0.9), false); // 90 >= 50: not immune
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON), false);           // no RNG passed: never blocks
  assert.equal(traitBlocks(holder, foe, state, 'statDown', undefined, () => 0.1), false);
});

test('probabilistic stat-down immunity only at full HP', () => {
  const holder = rulesOf('满体力时50%概率免疫能力下降状态').rules;
  const state = battle({holder});
  const holderFighter = state.fighters[0];
  assert.equal(traitBlocks(holderFighter, state.fighters[1], state, 'statDown', undefined, () => 0.1), true);
  holderFighter.hp = 999; // not at full HP: the 满体力时 condition fails, so no immunity at any roll
  assert.equal(traitBlocks(holderFighter, state.fighters[1], state, 'statDown', undefined, () => 0.1), false);
});

test('probabilistic status immunity over battles: about half the attempts are blocked, reproducibly', () => {
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const run = seed => stepBattle(battle({holder: rulesOf('50%概率免疫异常状态').rules, foe, seed}), [3, 1], DATA);
  const results = seeds(60).map(seed => hasStatus(run(seed).fighters[0], POISON));
  const poisoned = fraction(results, Boolean);
  assert.ok(poisoned > 0.2 && poisoned < 0.8, `poisoned fraction ${poisoned}`);
  assert.equal(JSON.stringify(run(7)), JSON.stringify(run(7))); // same seed, same result
});

test('probabilistic crit immunity: the hit deals no damage on success, and each crit is rolled alone', () => {
  const foe = [{op: 'mustCrit', chancePercent: 100}];
  const hits = seed => {
    const state = battle({holder: rulesOf('35%概率免疫对手致命一击造成的伤害').rules, foe, seed});
    const next = stepBattle(state, [3, 1], DATA);
    return {hp: next.fighters[0].hp, immune: next.events.some(e => e.text.includes('免疫了致命一击造成的伤害'))};
  };
  const results = seeds(60).map(hits);
  assert.ok(results.every(r => r.immune === (r.hp === 1000)), 'immunity and no damage must agree');
  const immune = fraction(results, r => r.immune);
  assert.ok(immune > 0.15 && immune < 0.55, `immune fraction ${immune}`);
  // A crit that was not rolled through the immunity deals the normal (non-zero) damage.
  assert.ok(results.some(r => !r.immune && r.hp < 1000));
});

test('deterministic reflect immunity: the crit is blocked and its damage returns to the attacker', () => {
  const foe = [{op: 'mustCrit', chancePercent: 100}];
  const next = stepBattle(battle({holder: rulesOf('免疫并反弹对手造成的致命一击').rules, foe}), [3, 1], DATA);
  assert.equal(next.fighters[0].hp, 1000);
  assert.ok(next.fighters[1].hp < 1000, 'the attacker takes the reflected crit damage');
});

test('priority-move immunity reads the foe move of this turn, not the holder move', () => {
  const holderRules = rulesOf('对手使用先手技能时，自身免疫异常状态').rules;
  const state = battle({holder: holderRules});
  const holder = state.fighters[0], foe = state.fighters[1];
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: MOVES[4], movedFirst: false}), true);
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: MOVES[0], movedFirst: false}), false);
  assert.equal(traitBlocks(holder, foe, state, 'status', POISON, null, {move: null, movedFirst: false}), false);
  // In a battle: the foe's priority move is blocked; its ordinary attack is not.
  const inflict = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const blocked = stepBattle(battle({holder: holderRules, foe: inflict, foeMoves: [1, 2, 3, 5]}), [3, 5], DATA);
  assert.equal(hasStatus(blocked.fighters[0], POISON), false);
  const plain = stepBattle(battle({holder: holderRules, foe: inflict, foeMoves: [1, 2, 3, 5]}), [3, 1], DATA);
  assert.equal(hasStatus(plain.fighters[0], POISON), true);
});

test('incoming damage from a foe priority move is reduced by 60% (non-boss)', () => {
  const holder = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%').rules;
  const loss = action => {
    const next = stepBattle(battle({holder, foeMoves: [1, 2, 3, 5], seed: 3}), [3, action], DATA);
    return 1000 - next.fighters[0].hp;
  };
  const plain = loss(1), priority = loss(5);
  assert.ok(plain > 0 && priority > 0);
  assert.ok(Math.abs(priority - Math.floor(plain * 0.4)) <= 2, `plain ${plain} priority ${priority}`);
});

test('a first-mover window blocks statuses for two rounds, then ends; a second mover is not covered', () => {
  const holder = rulesOf('先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力').rules;
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  // Holder is faster: it moves first every round, so the window starts in round 1.
  let state = battle({holder, foe, holderSpd: 150, foeSpd: 100});
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'round 1 blocked');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'round 2 still inside the window');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), true, 'round 3 after the window');
  // Holder is slower: the foe moves first, the window never starts, and the status lands at once.
  const second = stepBattle(battle({holder, foe, holderSpd: 50, foeSpd: 100}), [3, 1], DATA);
  assert.equal(hasStatus(second.fighters[0], POISON), true);
});

test('a charge window (得到一块护盾) blocks one status attempt, then runs out', () => {
  const holder = rulesOf('得到一块护盾，免疫一次异常状态').rules;
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  let state = battle({holder, foe});
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), false, 'the one charge is spent');
  state = stepBattle(state, [3, 1], DATA);
  assert.equal(hasStatus(state.fighters[0], POISON), true, 'no charge left');
});

test('one-round status cap: an attached status is gone by the end of its round', () => {
  const foe = [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: '中毒', chance: 100}];
  const capped = stepBattle(battle({holder: rulesOf('所有自身受到的异常状态只持续一回合').rules, foe}), [3, 1], DATA);
  assert.equal(hasStatus(capped.fighters[0], POISON), false);
  const plain = stepBattle(battle({foe}), [3, 1], DATA);
  const status = plain.fighters[0].statuses.find(s => s.id === POISON);
  assert.ok(status && status.turns >= 1, 'an uncapped status lasts past the round');
});

test('round-class effects cannot be cleared on a holder of 回合类效果无法被消除', () => {
  const state = battle({holder: rulesOf('回合类效果无法被消除').rules});
  const holder = state.fighters[0], plain = state.fighters[1];
  holder.effects.push({id: 41, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  plain.effects.push({id: 41, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  assert.equal(clearRoundEffects(holder).blocked, true);
  assert.equal(holder.effects.length, 1);
  assert.equal(clearRoundEffects(plain).cleared, 1);
  assert.equal(plain.effects.length, 0);
});

test('a faint from non-crit damage can paralyse the foe with the stated chance', () => {
  const holder = rulesOf('死亡时对手有50%概率瘫痪').rules;
  // The foe's own attack is a plain 40-power hit; the holder is at 1 HP and the foe moves first.
  const foe = [];
  const results = seeds(40).map(seed => {
    const next = stepBattle(battle({holder, foe, holderSpd: 50, foeSpd: 100, seed, holderHp: 1}), [3, 1], DATA);
    return hasStatus(next.fighters[1], PARALYSIS);
  });
  const paralysed = fraction(results, Boolean);
  assert.ok(paralysed > 0.2 && paralysed < 0.8, `paralysed fraction ${paralysed}`);
});

test('the planner estimate sees the priority-move reduction (strategy passes the attacking move)', () => {
  const holder = rulesOf('若对手使用带有先手效果的技能，则受到伤害减少60%').rules;
  const state = battle({holder});
  const priority = traitApprox(state.fighters[0], state.fighters[1], 'modifyIncoming', state, {move: MOVES[4]});
  const plain = traitApprox(state.fighters[0], state.fighters[1], 'modifyIncoming', state, {move: MOVES[0]});
  assert.ok(Math.abs(priority.incomingMul - 0.4) < 1e-9);
  assert.equal(plain.incomingMul, 1);
});

test('crit immunity on the scan only reads the defender traits', () => {
  const state = battle({holder: rulesOf('50%免疫对手致命一击造成的伤害').rules});
  assert.equal(traitCritImmunity(state.fighters[1], state.fighters[0], state, () => 0), null, 'foe has no immunity');
  assert.ok(traitCritImmunity(state.fighters[0], state.fighters[1], state, () => 0.1), 'roll 0.1 is immune');
  assert.equal(traitCritImmunity(state.fighters[0], state.fighters[1], state, () => 0.9), null, 'roll 0.9 is not');
});
