// Batch 7 triggered effects (受击 / 对手出招触发 / 反弹 / 属性技能无效). Synthetic data, no game files needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const withFx = (base, id, args, extra = {}) => ({...base, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 is faster. Move IDs 1 and 2 are attacks, 3 is a status move; `m*` overrides a move's side effects.
function setup({m1 = {}, m2 = {}, m3 = {}, spd = [110, 90]} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({...(ID === 3 || ID === 4 ? STATUS : ATTACK), ID, Name: '技能' + ID}));
  Object.assign(moves[0], m1);
  Object.assign(moves[1], m2);
  Object.assign(moves[2], m3);
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed: 7, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  return {state, data};
}

function run(opts, rounds) {
  const {state, data} = setup(opts);
  return rounds.reduce((s, actions) => stepBattle(s, actions, data), state);
}
const hpOf = s => s.fighters.map(f => f.hp);
const roundTexts = (s, round) => s.events.filter(e => e.round === round).map(e => e.text);

test('属性技能无效 (478): the foe status move is spent but does nothing', () => {
  // Fighter 0 (faster) lands 478 on fighter 1 in round 1; fighter 1's status move (self +1 atk) is then 无效 in round 1.
  const blocked = run({m1: withFx(ATTACK, 478, [1]), m3: withFx(STATUS, 983, [1])}, [[1, 3]]);
  const control = run({m1: ATTACK, m3: withFx(STATUS, 983, [1])}, [[1, 3]]);
  assert.equal(blocked.fighters[1].stages.atk, 0);
  assert.equal(control.fighters[1].stages.atk, 1);
  assert.ok(roundTexts(blocked, 1).some(t => t.includes('属性技能无效')));
});

test('属性技能无效 (478): the restriction lasts N rounds counted from the cast round', () => {
  // N = 1: the cast round counts, so fighter 1's status move is blocked in round 1 and works again in round 2.
  const s = run({m1: withFx(ATTACK, 478, [1]), m3: withFx(STATUS, 983, [1])}, [[1, 3], [3, 3]]);
  assert.equal(s.fighters[1].stages.atk, 1);
  assert.ok(roundTexts(s, 1).some(t => t.includes('属性技能无效')));
  assert.ok(!roundTexts(s, 2).some(t => t.includes('属性技能无效')));
});

test('对手属性技能触发 (526): a status move by the foe costs it fixed HP after resolving', () => {
  // Fighter 1 holds the aura from its attack in round 1; fighter 0's status move in round 2 triggers 100 fixed damage.
  const with526 = run({m2: withFx(ATTACK, 526, [3, 100])}, [[3, 2], [3, 3]]);
  const without = run({m2: ATTACK}, [[3, 2], [3, 3]]);
  assert.equal(hpOf(without)[0] - hpOf(with526)[0], 100);
  assert.ok(roundTexts(with526, 2).some(t => t.includes('固定伤害')));
});

test('受击 (406): a holder hit by an attack heals once per attack, even for multi-hit moves', () => {
  // Fighter 0 holds 406 (100% chance, heal 50) from its attack in round 1. Round 2: fighter 1's 3-hit attack lands once.
  const multi = {...ATTACK, AtkNum: 3};
  const with406 = run({m1: withFx(ATTACK, 406, [5, 100, 50]), m2: multi}, [[1, 3], [3, 2]]);
  const without = run({m1: ATTACK, m2: multi}, [[1, 3], [3, 2]]);
  assert.equal(hpOf(with406)[0] - hpOf(without)[0], 50);
});

test('受击 (406): no heal when the holder is knocked out by the hit', () => {
  // Fighter 1 holds 406 from round 1, then is left at 5 HP; fighter 0's round-2 attack KOs it, so nothing heals it.
  const {state, data} = setup({m2: withFx(ATTACK, 406, [5, 100, 50])});
  let s = stepBattle(state, [3, 2], data);
  s.fighters[1].hp = 5;
  s = stepBattle(s, [1, 2], data);
  assert.equal(s.fighters[1].hp, 0);
  assert.ok(!roundTexts(s, 2).some(t => t.includes('B') && t.includes('恢复')));
});

test('反弹 (63): stat drops are fed to the foe and removed from the user', () => {
  // Round 1: fighter 0 drops itself; round 2: its attack (63) feeds those drops to fighter 1.
  const s = run({m1: withFx(ATTACK, 63, []), m3: withFx(STATUS, 983, [-1])}, [[3, 2], [1, 2]]);
  assert.equal(s.fighters[0].stages.atk, 0);
  assert.equal(s.fighters[1].stages.atk, -1);
  assert.equal(s.fighters[1].stages.spd, -1);
});

test('反弹 (813): doubled feed clamps at -6 on the foe', () => {
  // Fighter 0 drops its own atk by 4 (474 is a single-stat drop, so its defences stay intact); 813 feeds -8, clamped to -6.
  const s = run({m1: withFx(ATTACK, 813, []), m3: withFx(STATUS, 474, [0, 100, -4])}, [[3, 2], [1, 2]]);
  assert.equal(s.fighters[0].stages.atk, 0);
  assert.equal(s.fighters[1].stages.atk, -6);
});

test('反弹 (855): the next damaging hit is reflected once, then the aura is consumed', () => {
  // Round 1: fighter 0 gains 855 (50%). Round 2: fighter 1 hits, reflection once. Round 3: no further reflection.
  const rounds = [[1, 3], [3, 2], [3, 2]];
  const s = run({m1: withFx(ATTACK, 855, [50])}, rounds);
  assert.equal(roundTexts(s, 2).filter(t => t.includes('固定伤害')).length, 1);
  assert.equal(roundTexts(s, 3).filter(t => t.includes('固定伤害')).length, 0);
});

test('对手攻击技能触发 (806): the holder gains all stats after the foe attack resolves', () => {
  // Fighter 1 holds 806 from its attack in round 1; fighter 0's attack in round 2 triggers all-stat +1 on fighter 1.
  const s = run({m2: withFx(ATTACK, 806, [3, 1]), m3: STATUS}, [[3, 2], [1, 3]]);
  assert.equal(s.fighters[1].stages.atk, 1);
  assert.equal(s.fighters[1].stages.spd, 1);
});

test('受击 (580): the attacked holder reflects a percent of the damage it took as fixed damage', () => {
  // Fighter 0 holds 580 (40%) from round 1; in round 2 fighter 1 hits it. Reflection = floor(taken * 40%).
  const with580 = run({m1: withFx(ATTACK, 580, [2, 40])}, [[1, 3], [3, 2]]);
  const without = run({m1: ATTACK}, [[1, 3], [3, 2]]);
  const taken = 300 - hpOf(without)[0];
  assert.equal(hpOf(without)[1] - hpOf(with580)[1], Math.floor(taken * 40 / 100));
});

test('stat-down immunity (1260): a successful feed grants immunity to later stat drops', () => {
  // Round 1: fighter 1's 501 lowers fighter 0's atk. Round 2: fighter 0 feeds the drop back and gains immunity for 2 rounds.
  // Round 3: the same drop is blocked. Without 1260 the foe takes the drop again.
  const feedIn = (m1) => run({m1, m2: withFx(ATTACK, 501, [999, 0, 1])}, [[3, 2], [1, 3], [3, 2]]);
  const blocked = feedIn(withFx(ATTACK, 1260, [2]));
  const control = feedIn(ATTACK);
  assert.equal(blocked.fighters[0].stages.atk, 0);
  assert.equal(control.fighters[0].stages.atk, -2);
});

test('985 takes foe stat-ups and blocks foe status moves on the next N rounds on success', () => {
  // Failure when foe has no stat-up
  const {state: noUpState, data: noUpData} = setup({m1: withFx(ATTACK, 985, [1]), m3: withFx(STATUS, 983, [1])});
  const afterFail = stepBattle(noUpState, [1, 3], noUpData);
  assert.equal(afterFail.fighters[0].effects.length, 0);
  assert.equal(afterFail.fighters[1].stages.atk, 1);

  // Success on round 1 -> next round's status move is blocked, then expires after round 2
  const {state, data} = setup({m1: withFx(ATTACK, 985, [1]), m3: withFx(STATUS, 983, [1])});
  state.fighters[1].stages.atk = 2;
  const r1 = stepBattle(state, [1, 3], data);
  assert.equal(r1.fighters[0].stages.atk, 2);
  assert.equal(r1.fighters[1].stages.atk, 1, 'round 1 status move was NOT blocked yet (985 says 下N回合)');
  const r2 = stepBattle(r1, [2, 3], data);
  assert.equal(r2.fighters[1].stages.atk, 1, 'round 2 status move blocked');
  assert.equal(r2.fighters[0].effects.length, 0, 'expires at end of round 2');
});

test('980 blocks foe status moves in the same round only when acting first', () => {
  const fast = run({m1: withFx(ATTACK, 980, []), m3: withFx(STATUS, 983, [1]), spd: [120, 80]}, [[1, 3]]);
  assert.equal(fast.fighters[1].stages.atk, 0);
  assert.equal(fast.fighters[0].effects.length, 0, '当回合 ends cleanly at round end');

  const slow = run({m1: withFx(ATTACK, 980, []), m3: withFx(STATUS, 983, [1]), spd: [80, 120]}, [[1, 3]]);
  assert.equal(slow.fighters[1].stages.atk, 1, 'acting second does not retroactively trigger 980');
});

test('1030 feeds self stat drops to foe and inflicts status on success', () => {
  // No self drops -> no feed and no status
  const s0 = run({m1: withFx(STATUS, 1030, [0])}, [[1, 3]]);
  assert.equal(s0.fighters[1].statuses.length, 0);

  // Has self drops -> feeds to foe, clears self drops, inflicts status (0 = 冻伤)
  const {state, data} = setup({m1: withFx(STATUS, 1030, [0])});
  state.fighters[0].stages.atk = -2;
  const s1 = stepBattle(state, [1, 3], data);
  assert.equal(s1.fighters[0].stages.atk, 0);
  assert.equal(s1.fighters[1].stages.atk, -2);
  assert.equal(s1.fighters[1].statuses.length, 1);
});

test('1359 feeds self stat drops to foe and buffs all stats on success, or clears self drops on failure', () => {
  // No self drops -> neither buff nor feed
  const noDrops = run({m1: withFx(ATTACK, 1359, [1])}, [[1, 3]]);
  assert.equal(noDrops.fighters[0].stages.atk, 0);
  assert.equal(noDrops.fighters[1].stages.atk, 0);

  // Has self drops & foe receives them -> clears self drops, feeds to foe, gains +1 all stats
  const fed = setup({m1: withFx(ATTACK, 1359, [1])});
  fed.state.fighters[0].stages.spAtk = -2;
  fed.state.fighters[0].stages.spd = -1;
  const sFed = stepBattle(fed.state, [1, 3], fed.data);
  assert.equal(sFed.fighters[1].stages.spAtk, -2);
  assert.equal(sFed.fighters[1].stages.spd, -1);
  for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']) {
    assert.equal(sFed.fighters[0].stages[k], 1, `expected +1 ${k} after successful 1359 feed`);
  }

  // Foe already immune to stat drops (effect 47 on foe via round aura) -> feedback fails, clears self drops without buff
  const blocked = setup({
    m1: withFx(ATTACK, 1359, [1]),
    m2: {ID: 2, Name: '免弱', Category: 4, Power: 0, Priority: 5, MustHit: true, Accuracy: 100, SideEffect: [1260], SideEffectArg: [2]},
  });
  blocked.state.fighters[0].stages.spAtk = -2;
  // Give foe statDownImmune directly via effect 47 aura
  blocked.state.fighters[1].effects.push({id: 47, turns: 2, spec: {op: 'statDownImmune'}});
  const sBlocked = stepBattle(blocked.state, [1, 3], blocked.data);
  assert.equal(sBlocked.fighters[0].stages.spAtk, 0, 'failed 1359 feedback still clears self stat drops');
  assert.equal(sBlocked.fighters[0].stages.atk, 0, 'failed 1359 feedback must not grant +1 all stats');
  assert.equal(sBlocked.fighters[1].stages.spAtk, 0, 'immune foe should not get stat drops');
});
