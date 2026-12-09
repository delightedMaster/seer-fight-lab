// Batch 4 defensive effects (mitigation / accuracy / endure). Synthetic data, no game files needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBattle, stepBattle} from './engine.mjs';
import {incomingAdjust} from './effects/conditional-defense.mjs';
import {expectedDamage} from './strategy.mjs';

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const fx = (id, args, extra = {}) => ({...STATUS, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 (faster by default) uses move 1 / 3, fighter 1 uses move 2 (an attack) unless overridden.
function setup({m1 = {}, m2 = {}, m4 = {}, hp = [null, null], spd = [110, 90], seed = 7} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({...(ID === 2 ? ATTACK : STATUS), ID, Name: '技能' + ID}));
  Object.assign(moves[0], m1);
  Object.assign(moves[1], m2);
  Object.assign(moves[3], m4);
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {state, data};
}

// Run each round's actions in order; returns the final state (events accumulate on it).
function run(opts, rounds = [[1, 2]]) {
  const {state, data} = setup(opts);
  return rounds.reduce((s, actions) => stepBattle(s, actions, data), state);
}
const hpOf = s => s.fighters.map(f => f.hp);
const texts = s => s.events.map(e => e.text);
const roundTexts = (s, round) => s.events.filter(e => e.round === round).map(e => e.text);

const plainHit = run({m1: {}}); // fighter 0 does nothing special; fighter 1 hits fighter 0 once
const D = 300 - plainHit.fighters[0].hp;

test('baseline: the foe attack lands for a positive amount', () => {
  assert.ok(D > 60 && 2 * D < 300, `damage ${D} should be large enough to test and small enough for two rounds`);
  assert.equal(plainHit.fighters[1].hp, 300);
});

test('flat reduction (408) lowers each attack by the stated amount for N rounds', () => {
  assert.equal(hpOf(run({m1: fx(408, [2, 40])}))[0], 300 - (D - 40));
  // Round 2 uses a no-effect status move (move 3), so only the duration decides the second hit.
  const base2 = run({m1: {}}, [[1, 2], [3, 2]]);
  assert.equal(hpOf(run({m1: fx(408, [2, 40])}, [[1, 2], [3, 2]]))[0], hpOf(base2)[0] + 80);
  assert.equal(hpOf(run({m1: fx(408, [1, 40])}, [[1, 2], [3, 2]]))[0], hpOf(base2)[0] + 40);
});

test('cap (125) limits each incoming attack, immunity thresholds (576 below, 741 above)', () => {
  assert.equal(hpOf(run({m1: fx(125, [1, 30])}))[0], 300 - 30);
  assert.equal(hpOf(run({m1: fx(576, [1, 10000])}))[0], 300); // below threshold: immune
  assert.equal(hpOf(run({m1: fx(741, [1, 1])}))[0], 300); // above threshold: immune
  assert.equal(hpOf(run({m1: fx(741, [1, 100000])}))[0], 300 - D); // not above threshold: normal
});

test('ordering: flat, then percent (additive clamped ±100), then floor, then cap, then immunity thresholds (unit)', () => {
  const effects = (...specs) => specs.map((spec, i) => ({id: 900 + i, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', ...spec}}));
  // 100 -> 80 (flat 20) -> 40 (pct 50), distinguishing REDUCE_FLAT before REDUCE_PCT (old order gave 100*0.5-20 = 30)
  assert.equal(incomingAdjust({name: 'X', effects: effects({pct: 50}, {flat: 20})}, {kind: 'attack', amount: 100}), 40);
  // 100 -> 80 (flat 20) -> 40 (pct 50) -> 30 (cap 30)
  assert.equal(incomingAdjust({name: 'X', effects: effects({pct: 50}, {flat: 20}, {cap: 30})}, {kind: 'attack', amount: 100}), 30);
  // additive pct specs sum and clamp at 100% max reduction
  assert.equal(incomingAdjust({name: 'X', effects: effects({pct: 60}, {pct: 60})}, {kind: 'attack', amount: 100}), 0);
  // cap 20 happens before the immunity threshold 25, so the hit is immune
  assert.equal(incomingAdjust({name: 'X', effects: effects({cap: 20}, {immuneBelow: 25})}, {kind: 'attack', amount: 100}), 0);
  // cap 30 is not below the threshold 25, so the capped hit lands
  assert.equal(incomingAdjust({name: 'X', effects: effects({cap: 30}, {immuneBelow: 25})}, {kind: 'attack', amount: 100}), 30);
});

test('category filter (599) reduces only the named damage category', () => {
  assert.equal(hpOf(run({m1: fx(599, [1, 2, 50])}))[0], 300 - D); // special only: physical hit unchanged
  assert.equal(hpOf(run({m1: fx(599, [1, 1, 50])}))[0], 300 - Math.floor(D * 0.5));
  assert.equal(hpOf(run({m1: fx(491, [1, 50])}))[0], 300 - Math.floor(D * 0.5));
});

test('charges (1265) spend one hit each and then stop', () => {
  const s = run({m1: fx(1265, [1, 50])}, [[1, 2], [3, 2]]);
  const base = run({m1: {}}, [[1, 2], [3, 2]]);
  const d1 = 300 - hpOf(run({m1: {}}))[0];
  const d2 = hpOf(run({m1: {}}))[0] - hpOf(base)[0];
  assert.equal(hpOf(s)[0], 300 - Math.floor(d1 * 0.5) - d2);
  assert.ok(roundTexts(s, 1).some(t => t.includes('伤害减免')), 'the reduction is logged');
});

test('percent (pink) reduction and pink cap apply to fixed damage', () => {
  const foeFixed = fx(29, [40]); // fighter 1: fixed 40 damage on fighter 0
  assert.equal(hpOf(run({m1: {}, m2: foeFixed}))[0], 260);
  assert.equal(hpOf(run({m1: fx(1475, [1, 50]), m2: foeFixed}))[0], 280);
  assert.equal(hpOf(run({m1: fx(2576, [1, 15]), m2: foeFixed}))[0], 285);
});

test('dodge (426 at 100%) misses non-MustHit attacks but not MustHit attacks', () => {
  const plainMiss = {m2: {MustHit: false, Accuracy: 100}};
  const dodged = run({m1: fx(426, [1, 100]), ...plainMiss});
  assert.equal(hpOf(dodged)[0], 300);
  assert.ok(texts(dodged).includes('未命中'));
  // MustHit attacks are not dodged by 426 (the sure hit skips evasion).
  assert.equal(hpOf(run({m1: fx(426, [1, 100])}))[0], 300 - D);
});

test('432 misses normal attacks but MustHit attacks still hit (必中技能有效); 78 keeps the same exception', () => {
  const normalAttack = {m2: {MustHit: false, Accuracy: 100}};
  const missed = run({m1: fx(432, [1]), ...normalAttack});
  assert.equal(hpOf(missed)[0], 300, '432 makes a normal attack miss');
  assert.ok(texts(missed).includes('未命中'));
  assert.equal(hpOf(run({m1: fx(432, [1])}))[0], 300 - D, '432 does not stop a MustHit attack');
  const physicalMustHit = run({m1: fx(78, [1])});
  assert.equal(hpOf(physicalMustHit)[0], 300 - D, '78 does not stop a MustHit physical attack');
  const physicalNormal = run({m1: fx(78, [1]), m2: {MustHit: false, Accuracy: 100}});
  assert.equal(hpOf(physicalNormal)[0], 300, '78 stops a non-MustHit physical attack');
  const plainNormal = 300 - hpOf(run({m2: {MustHit: false, Accuracy: 100}}))[0];
  assert.equal(hpOf(run({m1: fx(106, [1]), m2: {MustHit: false, Accuracy: 100}}))[0], 300 - plainNormal, '106 is special-only');
});

test('sure hit (81) makes the holder\'s next-round attack hit despite low accuracy', () => {
  // Round 1: move 2 lands (a miss never reaches afterAttack) and arms the delayed aura.
  // Round 2: move 4 has accuracy 1 and must hit only because of 81.
  const lowAccuracy = {Category: 1, Power: 40, MustHit: false, Accuracy: 1};
  const s = run({m2: {SideEffect: [81], SideEffectArg: [1]}, m4: lowAccuracy}, [[1, 2], [3, 4]]);
  assert.ok(roundTexts(s, 2).some(t => t.includes('受到')), 'round 2 attack lands');
  assert.ok(!roundTexts(s, 2).includes('未命中'));
  const without = run({m2: {}, m4: lowAccuracy}, [[1, 2], [3, 4]]);
  assert.ok(roundTexts(without, 2).includes('未命中'), 'the same low-accuracy attack misses without the effect');
});

test('priority and must-hit for the move itself (1860) use the accuracy and priority hooks', () => {
  const slowSelf = {spd: [50, 200]};
  const s = run({...slowSelf, m1: {Accuracy: 1, MustHit: false, SideEffect: [1860], SideEffectArg: []}});
  const moveOrder = s.events.filter(e => e.text.includes('使用「'));
  assert.ok(moveOrder[0].text.includes('技能1'), 'the 1860 user moves first');
  assert.ok(!texts(s).includes('未命中'), 'the 1860 move cannot miss');
  const without = run({...slowSelf, m1: {Accuracy: 1, MustHit: false}});
  assert.ok(without.events.filter(e => e.text.includes('使用「'))[0].text.includes('技能2'));
});

test('endure (68) leaves the holder at 1 HP on a lethal hit; 8 leaves the foe at 1 HP', () => {
  const lethal = run({m1: fx(68, [1]), hp: [5, null]});
  assert.equal(lethal.fighters[0].hp, 1);
  assert.ok(!lethal.result);
  const plainLethal = run({m1: {}, hp: [5, null]});
  assert.equal(plainLethal.fighters[0].hp, 0);
  const foeEndure = run({m1: {...ATTACK, SideEffect: [8], SideEffectArg: []}, m2: {Power: 1}, hp: [null, 5]});
  assert.equal(foeEndure.fighters[1].hp, 1);
  assert.ok(!foeEndure.result);
});

test('expected-damage approximation follows the same reductions and misses', () => {
  const {state, data} = setup({m1: {}, m2: {}});
  const attacker = state.fighters[1];
  const plainDealt = expectedDamage(attacker, state.fighters[0], data.moves[1], data, null).dealt;
  const capped = structuredClone(state.fighters[0]);
  capped.effects = [{id: 125, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', cap: 30}}];
  assert.ok(expectedDamage(attacker, capped, data.moves[1], data, null).dealt <= 30);
  assert.ok(plainDealt > 30);
  const evading = structuredClone(state.fighters[0]);
  evading.effects = [{id: 432, kind: 'turn', turns: 2, spec: {op: 'evade', dodge: 100}}];
  const normal = {...data.moves[1], MustHit: false};
  assert.equal(expectedDamage(attacker, evading, normal, data, null).dealt, 0);
  const mustHit = {...data.moves[1], MustHit: true};
  assert.ok(expectedDamage(attacker, evading, mustHit, data, null).dealt > 0, 'MustHit attacks still deal damage');
});

test('battles without the new effects keep the same RNG draws and log (digest of 150 battles)', () => {
  // Digest computed on the parent commit (before this batch). Changing it means battles changed.
  // Updated 2026-11-05 for step-wise attack rounding (docs/battle-mechanism-findings.md): hit damage moved by 1; a few battles then cross a threshold and diverge.
  const EFFECT_SETS = [[], [46], [49], [52], [44], [50], [41], [88], [447], [1568], [29], [6], [21], [1], [9], [31], [570], [972], [1204], [1315], [33], [3], [53, 54], [4], [5]];
  const ARGS = {46: [2], 49: [30], 52: [2], 44: [3], 50: [2], 41: [2, 3], 88: [50, 2], 447: [20], 1568: [], 29: [20], 6: [2], 21: [1, 2, 3], 1: [], 9: [1, 5], 31: [2, 4], 570: [1], 972: [1], 1204: [1], 1315: [40], 33: [], 3: [], 53: [2, 2], 54: [2, 2], 4: [0, 100, 1], 5: [1, 100, 1]};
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
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), 'c1d5d2ded3ce694d080e9d87fb80e534ed2cc32f86ed900f02498c935d734e1f');
});
