// Batch 5 crit and priority effects. Synthetic data, no game files needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBattle, stepBattle, critChance} from './engine.mjs';
import {critWithBonuses, FORCED_FIRST_BONUS, FIRST_TIER} from './effects/conditional-crit-priority.mjs';
import {hasStatusImmunity} from './statuses.mjs';
import {actionPriorityValue} from './strategy.mjs';

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const fx = (id, args, extra = {}) => ({...STATUS, SideEffect: [id], SideEffectArg: args, ...extra});
const atk = (id, args, extra = {}) => ({...ATTACK, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 uses move 1, fighter 1 uses move 2 (an attack) unless the test overrides them.
// `moves` overrides by move id; `stages` / `shield` / `statuses` set on the fighters before round 1.
function battle({moves = {}, hp = [null, null], spd = [110, 90], stages = [{}, {}], shield = [0, 0], seed = 7} = {}) {
  const list = [1, 2, 3, 4].map(ID => ({...(ID === 2 ? ATTACK : STATUS), ID, Name: '技能' + ID, ...(moves[ID] || {})}));
  const data = {
    moves: list, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  state.fighters.forEach((f, i) => {
    if (hp[i] != null) f.hp = hp[i];
    Object.assign(f.stages, stages[i]);
    f.shield = shield[i];
  });
  return {state, data};
}
function run(opts, rounds = [[1, 2]]) {
  const {state, data} = battle(opts);
  return rounds.reduce((s, actions) => stepBattle(s, actions, data), state);
}
// Sides in the order their moves were announced in a round.
const orderOf = (s, round) => s.events.filter(e => e.round === round && e.moveId != null && e.side != null && /使用/.test(e.text)).map(e => e.side);
const roundTexts = (s, round) => s.events.filter(e => e.round === round).map(e => e.text);
const hpOf = s => s.fighters.map(f => f.hp);
const crits = (s, round, side) => roundTexts(s, round).filter(t => t === `${s.fighters[side].name} 打出致命一击`).length;

test('forced first (694): a holder attack acts before a faster priority move', () => {
  // Fighter 1 (slower) holds 694 from round 1. Round 2: fighter 0 uses a +1 priority status move.
  const moves = {2: atk(694, [2]), 4: {Priority: 1}};
  assert.deepEqual(orderOf(run({moves}, [[1, 2], [4, 2]]), 2), [1, 0]);
  // Control: without the aura the +1 priority move goes first.
  assert.deepEqual(orderOf(run({moves: {4: {Priority: 1}}}, [[1, 2], [4, 2]]), 2), [0, 1]);
});

// 2026-11-05: both sides 必先 → the challenged side acts first (华尔兹, user decision); priority and speed are not compared.
test('forced first: when both sides hold it, the challenged side acts first', () => {
  const moves = {1: atk(694, [2]), 2: atk(694, [2], {Priority: 1})};
  // Seed 7 → challenger side 1, challenged side 0; side 1 has the higher priority move and side 0 is faster.
  assert.deepEqual(orderOf(run({moves}, [[1, 2], [1, 2]]), 2), [0, 1]);
  // Seed 8 → challenger side 0: the challenged side 1 acts first even though side 0 is faster.
  assert.deepEqual(orderOf(run({moves: {1: atk(694, [2]), 2: atk(694, [2])}, seed: 8}, [[1, 2], [1, 2]]), 2), [1, 0]);
});

test('foe-side priority aura (619): the foe loses priority for N rounds', () => {
  // Fighter 1 is faster. Round 1 fighter 0 applies 619 (foe priority -1 for 2 rounds).
  const moves = {1: atk(619, [2, 1])};
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [1, 2]]), 2), [0, 1]);
  assert.deepEqual(orderOf(run({moves: {1: {...ATTACK}}, spd: [90, 110]}, [[1, 3], [1, 2]]), 2), [1, 0]);
});

test('self-side priority after a stage operation (1123): taking the foe stat-up gives next-round priority', () => {
  const moves = {1: atk(1123, [1, 1])}; // (duration 1, bonus 1)
  const stages = [{}, {atk: 2}];
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], stages}, [[1, 3], [4, 3]]), 2), [0, 1]);
  // Nothing to take: no bonus.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [4, 3]]), 2), [1, 0]);
});

test('order-time HP condition (1292): read before either side moves', () => {
  const moves = {1: fx(1292, [2])};
  // Equal HP at the decision: no bonus, so the faster foe acts first even if its attack would drop fighter 0.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 2]]), 1), [1, 0]);
  // Fighter 0 starts lower than the foe: +2 priority beats the speed difference.
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], hp: [100, null]}, [[1, 2]]), 1), [0, 1]);
});

test('consecutive use (1080): the streak is bumped on use and read at order time', () => {
  const moves = {1: fx(1080, [])};
  const first = run({moves, spd: [90, 110]}, [[1, 3]]);
  assert.deepEqual(orderOf(first, 1), [1, 0]);
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3], [1, 3]]), 2), [0, 1]);
  // Streak state is the shared moveStreak (effect 9 convention): a different move that carries the same hook
  // takes the streak over, so the next use of move 1 has no bonus.
  const other = {moves: {1: fx(1080, []), 4: fx(1080, [])}, spd: [90, 110]};
  assert.deepEqual(orderOf(run(other, [[1, 3], [4, 3], [1, 3]]), 3), [1, 0]);
});

test('defeating priority on the other side: 2079 (foe shield) gives +1 priority', () => {
  const moves = {1: fx(2079, [])};
  assert.deepEqual(orderOf(run({moves, spd: [90, 110], shield: [0, 50]}, [[1, 3]]), 1), [0, 1]);
  assert.deepEqual(orderOf(run({moves, spd: [90, 110]}, [[1, 3]]), 1), [1, 0]);
});

test('dual pass (539): +1 priority and doubled power when the foe has a stat-up', () => {
  const stages = [{}, {atk: 2}];
  const plain = run({moves: {1: {...ATTACK}}, stages, spd: [90, 110]}, [[1, 2]]);
  const boosted = run({moves: {1: atk(539, [])}, stages, spd: [90, 110]}, [[1, 2]]);
  assert.deepEqual(orderOf(boosted, 1), [0, 1], 'the +1 priority moves the slower fighter first');
  assert.deepEqual(orderOf(plain, 1), [1, 0]);
  const dealt = s => 300 - s.fighters[1].hp;
  assert.ok(dealt(boosted) > dealt(plain) * 1.8, `power doubled: ${dealt(boosted)} vs ${dealt(plain)}`);
  // Without the foe stat-up the effect does nothing.
  const none = run({moves: {1: atk(539, [])}, spd: [90, 110]}, [[1, 2]]);
  assert.deepEqual(orderOf(none, 1), [1, 0]);
  assert.equal(dealt(none), dealt(run({moves: {1: {...ATTACK}}, spd: [90, 110]}, [[1, 2]])));
});

test('percent priority (482): fires when the move is selected, 100 and 0 are deterministic', () => {
  assert.deepEqual(orderOf(run({moves: {1: fx(482, [100, 1])}, spd: [90, 110]}, [[1, 3]]), 1), [0, 1]);
  assert.deepEqual(orderOf(run({moves: {1: fx(482, [0, 1])}, spd: [90, 110]}, [[1, 3]]), 1), [1, 0]);
});

test('crit: a first mover that is forced to crit (1395) and a last mover (1527) always crit', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const first = run({moves: {1: atk(1395, [])}, seed}, [[1, 2]]);
    assert.equal(crits(first, 1, 0), 1, `seed ${seed}: 1395 crits when moving first`);
    const last = run({moves: {2: atk(1527, [])}, spd: [110, 90], seed}, [[1, 2]]);
    assert.equal(crits(last, 1, 1), 1, `seed ${seed}: 1527 crits when moving last`);
  }
});

test('crit: a must-crit turn granted by moving last (540) lasts the next N rounds', () => {
  const moves = {2: atk(540, [2])};
  const s = run({moves, spd: [110, 90]}, [[1, 2], [1, 2], [1, 2]]);
  assert.equal(crits(s, 2, 1), 1, 'round 2 is a crit');
  assert.equal(crits(s, 3, 1), 1, 'round 3 is a crit');
});

test('crit: a sure crit and sure hit for the next N rounds (681)', () => {
  const moves = {1: atk(681, [1]), 3: {...ATTACK, MustHit: false, Accuracy: 1}};
  const s = run({moves}, [[1, 2], [3, 2]]);
  const round2 = roundTexts(s, 2);
  assert.equal(round2.some(t => t.includes('未命中') && t.startsWith(s.fighters[0].name)), false, 'no miss');
  assert.equal(crits(s, 2, 0), 1, 'the attack is a crit');
});

test('crit: must-crit turns granted after clearing or taking the foe stat-up (652 / 1180)', () => {
  const moves = {1: atk(652, [1]), 3: atk(1180, [1])};
  const cleared = run({moves: {1: moves[1]}, stages: [{}, {atk: 2}]}, [[1, 2], [3, 2]]);
  assert.equal(cleared.fighters[1].stages.atk, 0, '652 clears the stat-up');
  assert.equal(crits(cleared, 2, 0), 0, 'control: the move itself is not a forced crit');
  // Round 2 fighter 0 uses a status move (no crit roll), so the must-crit is read on the next attack.
  const withTurn = run({moves: {1: moves[1]}, stages: [{}, {atk: 2}]}, [[1, 2], [1, 2]]);
  assert.equal(crits(withTurn, 2, 0), 1, 'the next attack is a crit');
  const taken = run({moves: {1: moves[3]}, stages: [{}, {atk: 2}]}, [[1, 2], [1, 2]]);
  assert.equal(taken.fighters[1].stages.atk, 0);
  assert.equal(taken.fighters[0].stages.atk, 2, '1180 takes the stat-up');
  assert.equal(crits(taken, 2, 0), 1, 'the next attack is a crit');
});

test('crit damage immunity (662): the holder takes no extra crit damage', () => {
  // Round 1: fighter 1 applies 662. Round 2: fighter 0 makes a sure-crit attack (1395, moving first).
  const base = {1: atk(1395, [])};
  const immune = run({moves: {...base, 2: atk(662, [2])}}, [[3, 2], [1, 3]]);
  const control = run({moves: {...base, 2: {...ATTACK}}}, [[3, 2], [1, 3]]);
  const immuneDamage = 300 - immune.fighters[1].hp;
  const controlDamage = 300 - control.fighters[1].hp;
  assert.ok(immuneDamage > 0, 'the crit still hits');
  assert.equal(controlDamage, immuneDamage * 2, 'a crit doubles damage unless the holder is immune');
});

test('forced crit against the holder (2052): every hit the holder takes is a crit', () => {
  // Fighter 1 holds 2052 from round 1; fighter 0's round 2 attack is then a crit.
  const s = run({moves: {1: {...ATTACK}, 2: fx(2052, [2])}}, [[1, 2], [1, 2]]);
  assert.equal(crits(s, 2, 0), 1);
  assert.equal(crits(run({moves: {1: {...ATTACK}, 2: {...STATUS}}}, [[1, 2], [1, 2]]), 2, 0), 0, 'control: no forced crit');
});

test('crit into percent damage (1356): a crit adds 1/N of the foe max HP', () => {
  // Both battles use 1395 (sure crit, moving first). Only the second also carries 1356 (N = 4).
  const plain = run({moves: {1: atk(1395, [])}}, [[1, 2]]);
  const with1356 = run({moves: {1: {...atk(1395, []), SideEffect: [1395, 1356], SideEffectArg: [4]}}}, [[1, 2]]);
  assert.equal(plain.fighters[1].hp - with1356.fighters[1].hp, 75, 'a quarter of 300 max HP');
});

test('endure (506): the next lethal hit leaves the holder at N HP', () => {
  const moves = {1: fx(506, [5])};
  const s = run({moves, hp: [10, null]}, [[1, 3], [3, 2]]);
  assert.equal(s.fighters[0].hp, 5);
  assert.ok(roundTexts(s, 2).some(t => t.includes('余下 5 点体力')));
  // Control: without the effect the lethal hit KOs.
  assert.equal(run({moves: {1: {...STATUS}}, hp: [10, null]}, [[1, 3], [3, 2]]).fighters[0].hp, 0);
});

test('immunity after a crit (555): effect 48 for N rounds, starting with the crit round', () => {
  const plain = run({moves: {1: atk(1395, [])}}, [[1, 2]]);
  assert.equal(hasStatusImmunity(plain.fighters[0]), false, 'control: no immunity');
  const crit = run({moves: {1: {...atk(1395, [2]), SideEffect: [1395, 555], SideEffectArg: [2]}}}, [[1, 2]]);
  assert.equal(hasStatusImmunity(crit.fighters[0]), true);
  // N = 2 counts the crit round and one more; one round has passed.
  assert.equal(crit.fighters[0].effects.find(e => e.id === 48).turns, 1);
});

test('immunity to attack damage with heal when moving first (170)', () => {
  const moves = {1: atk(170, [4])};
  const first = run({moves, hp: [200, null], spd: [110, 90]}, [[1, 2]]);
  assert.equal(first.fighters[0].hp, 275, 'healed 1/4 of max HP and the foe hit is absorbed');
  const second = run({moves, hp: [200, null], spd: [90, 110]}, [[1, 2]]);
  assert.ok(second.fighters[0].hp < 200, 'moving second: the foe hit lands, no heal');
});

// 2026-11-05: the bonus is FORCED_FIRST_BONUS × 必先 tier; an aura without a tier counts as 攻击下回合无条件必先.
test('strategy: forced first adds the tier bonus to the action priority', () => {
  const {state, data} = battle();
  const plain = battle().state;
  state.fighters[1].effects.push({id: 694, kind: 'turn', turns: 2, spec: {op: 'forceFirst', attacksOnly: true}});
  assert.equal(actionPriorityValue(state, 2, 1, data) - actionPriorityValue(plain, 2, 1, data), FORCED_FIRST_BONUS * FIRST_TIER.attackNextRound);
  assert.equal(actionPriorityValue(state, 4, 1, data), actionPriorityValue(plain, 4, 1, data), 'a status move gets no bonus');
});

test('crit chance bonuses are additive and capped (critWithBonuses)', () => {
  const base = critChance({Category: 1, CritRate: 0}, []);
  assert.equal(base, 1 / 16);
  const plain = {effects: []};
  assert.equal(critWithBonuses(base, plain, {}), base, 'no bonus: unchanged');
  const aura = {effects: [{kind: 'turn', turns: 2, spec: {op: 'critUp', a: 2 / 16}}]};
  assert.equal(critWithBonuses(base, aura, {}), base + 2 / 16);
  assert.equal(critWithBonuses(base, aura, {critCap: 0.1}), 0.1, 'cap applies to the total');
  assert.equal(critWithBonuses(0.5, {effects: []}, {critBonus: 0.1, critCap: 0.2}), 0.5, 'cap never lowers the base');
  assert.equal(critWithBonuses(base, {effects: []}, {critBonus: 1}), base + 1, 'no cap: the total is not limited');
});

test('crit bonus that grows per consecutive use (696) reaches 100% when the cap is 100', () => {
  const s = run({moves: {1: atk(696, [100, 0, 100])}}, [[1, 2], [1, 2]]);
  assert.equal(crits(s, 1, 0), 1);
  assert.equal(crits(s, 2, 0), 1);
});

test('battles without the new effects keep the same RNG draws and log (digest of 150 battles)', () => {
  // Digest computed on the parent commit (origin/effects/batch4-defense) with the same loop. Changing it means battles changed.
  // Updated 2026-11-05 for step-wise attack rounding (docs/battle-mechanism-findings.md): hit damage moved by 1; a few battles then cross a threshold and diverge.
  const EFFECT_SETS = [[], [46], [49], [52], [44], [50], [41], [88], [447], [1568], [29], [6], [21], [1], [9], [31], [570], [972], [1204], [1315], [33], [3], [53, 54], [4], [5], [32], [58], [1220], [2]];
  const ARGS = {46: [2], 49: [30], 52: [2], 44: [3], 50: [2], 41: [2, 3], 88: [50, 2], 447: [20], 1568: [], 29: [20], 6: [2], 21: [1, 2, 3], 1: [], 9: [1, 5], 31: [2, 4], 570: [1], 972: [1], 1204: [1], 1315: [40], 33: [], 3: [], 53: [2, 2], 54: [2, 2], 4: [0, 100, 1], 5: [1, 100, 1], 32: [2], 58: [2], 1220: [2], 2: []};
  const lines = [];
  let seed = 1;
  for (const ids of EFFECT_SETS) {
    for (let s = 0; s < 6; s++, seed++) {
      const moves = [1, 2, 3, 4].map(ID => ({
        ID, Name: 'm' + ID, Category: ID % 2 ? 1 : 2, Type: 1, MaxPP: 20, Power: 40 + ID * 10, Priority: ID === 4 ? 1 : 0,
        MustHit: ID === 3, Accuracy: 80 + ID * 3, CritRate: 0, AtkNum: ID === 2 ? 3 : 0,
        SideEffect: ID === 1 ? ids : [], SideEffectArg: ID === 1 ? ids.flatMap(i => ARGS[i] ?? []) : [],
      }));
      const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
        monsters: [1, 2].map(ID => ({ID, DefName: 'p' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
      let st = createBattle({seed, fighters: [0, 1].map(i => ({monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: i ? 90 : 110}}))}, data);
      for (const a of [[1, 2], [2, 1], [4, 3], [3, 4], [1, 1], [2, 2]]) {
        if (st.result) break;
        st = stepBattle(st, a, data);
      }
      lines.push(JSON.stringify({ids, seed, rng: st.rng, result: st.result, hp: st.fighters.map(f => f.hp), texts: st.events.map(e => e.text)}));
    }
  }
  // Updated 2026-11-05: effects 4 / 5 now also resolve when the move misses (#34: 「使用」包括 miss).
  // Updated 2026-11-05: multi-hit is one formula ×N (official note L99); variable-power hits recompute (PVE 百科).
  // Updated 2026-11-13 (#41 unified pipeline): 53/54 move after crit into AMP/REDUCE_PCT; 44/50/41 move into REDUCE_PCT before FLOOR/CAP/BLOCK.
  // Updated 2026-12-09 (P0 KO round-end deduction): surviving winner's round effects/guards now tick down on KO rounds (0 RNG/HP/result changes).
  // Updated 2026-12-09 (P1 anti-mutual-KO): recoil [6] seeds 71/72 keep acting side at 1 HP instead of draw.
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), '3d6b496e75f5aa9fdd0b184f83084388544bccd0a56d2ae2c6483183a45eb650');
});
