// Consolidated test suite: effects-defense.test.mjs, effects-stage-ops.test.mjs, effects-triggered.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBattle, stepBattle} from '../../engine.mjs';
import {incomingAdjust} from '../../effects/conditional-defense.mjs';
import {expectedDamage} from '../../strategy.mjs';

describe('effects-defense', () => {
// Batch 4 defensive effects (mitigation / accuracy / endure). Synthetic data, no game files needed.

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
  // Updated 2026-12-12 (时点一览校准): REDUCE_PCT ceil rounding, action-end natural PP deduction, host-first end ticks, status DoT channels.
  // Updated 2026-12-12 (P1/P2 三引擎校准): combo hitCount>1 (m2 AtkNum=3) variable-power crit earlyBreak & round-end status-before-effects.
  // 33 消强日志移至初伤后、受击前。
  // Updated 2026-12-18 (M3-A SYS-05): SE#3 解除自身能力下降移至 skillEffect（早于红伤）。
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), 'a2429eb192838a1f934701df349aadf1e7a23f7f5c1165910b191f6267e2657b');
});
});

describe('effects-stage-ops', () => {
// Batch 3 (stage operations). Fighter 0 uses move 1 under test; fighter 1 uses a no-effect status move.
function lab({move, setupSelf, setupFoe, seed = 3, hp = [300, 300]} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: true,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [],
  }));
  if (move) Object.assign(moves[0], move);
  const stats = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: i === 0 ? 110 : 90},
  }))}, data);
  state.fighters.forEach((f, i) => { f.hp = hp[i]; });
  setupSelf?.(state.fighters[0]);
  setupFoe?.(state.fighters[1]);
  return {state, data};
}

const run = (opts, actions = [1, 2]) => {
  const built = lab(opts);
  return stepBattle(built.state, actions, built.data);
};
const fx = (id, args, extra = {}) => ({ID: 1, Category: 4, Power: 0, SideEffect: [id], SideEffectArg: args, ...extra});
const ATK = {Category: 1, Power: 60};
const stagesOf = f => ({...f.stages});
const sum = f => Object.values(f.stages).reduce((s, v) => s + v, 0);

test('take / clear / reverse move the foe stat-ups (and immunity blocks the drop)', () => {
  const foeUp = f => { f.stages.atk = 2; f.stages.def = 1; };
  const taken = run({move: fx(1022, [5]), hp: [300, 300], setupFoe: foeUp});
  assert.equal(taken.fighters[1].stages.atk, 0);
  assert.equal(taken.fighters[1].stages.def, 0);
  assert.equal(taken.fighters[0].stages.atk, 2);
  assert.equal(taken.fighters[0].stages.def, 1);
  // 1052 (clear, then self +N) does nothing when the foe has no stat-up.
  const dry = run({move: fx(1052, [2])});
  assert.equal(sum(dry.fighters[0]), 0);
  const cleared = run({move: fx(1052, [2]), setupFoe: foeUp});
  assert.equal(cleared.fighters[1].stages.atk, 0);
  assert.equal(cleared.fighters[0].stages.atk, 2);
  assert.equal(cleared.fighters[0].stages.spd, 2);
  // 143 reverses the foe's stat-ups into downs; self is untouched.
  const reversed = run({move: fx(143, []), setupFoe: foeUp});
  assert.equal(reversed.fighters[1].stages.atk, -2);
  assert.equal(reversed.fighters[1].stages.def, -1);
  assert.equal(sum(reversed.fighters[0]), 0);
  // 1061 reverses and copies the same ups onto self.
  const copied = run({move: fx(1061, []), setupFoe: foeUp});
  assert.equal(copied.fighters[1].stages.atk, -2);
  assert.equal(copied.fighters[0].stages.atk, 2);
  assert.equal(copied.fighters[0].stages.def, 1);
});

test('reverse self stat-downs: 1232 hands the same downs to the foe', () => {
  const next = run({move: fx(1232, []), setupSelf: f => { f.stages.atk = -2; f.stages.spd = -1; }});
  assert.equal(next.fighters[0].stages.atk, 2);
  assert.equal(next.fighters[0].stages.spd, 1);
  assert.equal(next.fighters[1].stages.atk, -2);
  assert.equal(next.fighters[1].stages.spd, -1);
});

test('random stats: 425 drops N random stats on the foe and copies them to self, using the battle RNG', () => {
  const a = run({move: fx(425, [2, 2])});
  const foeKeys = Object.keys(a.fighters[1].stages).filter(k => a.fighters[1].stages[k] !== 0);
  assert.equal(foeKeys.length, 2);
  for (const key of foeKeys) {
    assert.equal(a.fighters[1].stages[key], -2);
    assert.equal(a.fighters[0].stages[key], 2);
  }
  // Same seed reproduces the same picks; a battle without the effect keeps the RNG untouched.
  assert.deepEqual(stagesOf(run({move: fx(425, [2, 2])}).fighters[1]), stagesOf(a.fighters[1]));
  const plain = run({move: fx(1, [])});
  assert.equal(sum(plain.fighters[1]), 0);
});

test('ignore foe stat-ups: 494 zeroes the defender positive stages for this strike', () => {
  const foeDef = f => { f.stages.def = 4; f.stages.spDef = 4; };
  const plain = run({move: {...ATK, SideEffect: [], SideEffectArg: []}, setupFoe: foeDef});
  const ignored = run({move: {...ATK, SideEffect: [494], SideEffectArg: []}, setupFoe: foeDef});
  assert.ok(ignored.fighters[1].hp < plain.fighters[1].hp, 'ignoring the +4 defence deals more damage');
  // Without the foe stat-ups the effect changes nothing.
  const noUp = run({move: {...ATK, SideEffect: [494], SideEffectArg: []}});
  const noUpPlain = run({move: {...ATK, SideEffect: [], SideEffectArg: []}});
  assert.equal(noUp.fighters[1].hp, noUpPlain.fighters[1].hp);
});

test('ignore aura 486 lasts N rounds and reads the stages on later strikes', () => {
  const first = run({move: fx(486, [1])});
  const aura = first.fighters[0].effects.find(e => e.spec?.op === 'ignoreFoeUp');
  assert.ok(aura, 'aura is granted');
  assert.equal(aura.turns, 1, 'N=1 round: the next round only, not the applying move');
});

test('full-stat doubling: 911 doubles its +N when the holder already has a stat-up', () => {
  const plain = run({move: fx(911, [1])});
  assert.equal(plain.fighters[0].stages.atk, 1);
  const doubled = run({move: fx(911, [1]), setupSelf: f => { f.stages.spd = 1; }});
  assert.equal(doubled.fighters[0].stages.atk, 2);
  assert.equal(doubled.fighters[0].stages.spd, 3);
});

test('self doubling: 964 doubles each positive stage, capped at +6', () => {
  const next = run({move: fx(964, []), setupSelf: f => { f.stages.atk = 1; f.stages.def = 3; f.stages.spd = -1; }});
  assert.equal(next.fighters[0].stages.atk, 2);
  assert.equal(next.fighters[0].stages.def, 6);
  assert.equal(next.fighters[0].stages.spd, -1);
});

test('stat-conditioned damage: 842 and 1129 read the holder stat-ups, 1244 reads the foe stat-downs', () => {
  const base = run({move: {...ATK, SideEffect: [], SideEffectArg: []}});
  const boosted = run({move: {...ATK, SideEffect: [842], SideEffectArg: [100]}, setupSelf: f => { f.stages.atk = 1; }});
  assert.ok(boosted.fighters[1].hp < base.fighters[1].hp, '+100% when the holder has a stat-up');
  const notBoosted = run({move: {...ATK, SideEffect: [842], SideEffectArg: [100]}});
  assert.equal(notBoosted.fighters[1].hp, base.fighters[1].hp);
  // 1129 with 100% chance and x2 power. A 0% twin draws the same RNG, so the only difference is the power.
  const twin = run({move: {...ATK, SideEffect: [1129], SideEffectArg: [0, 2]}});
  const doubled = run({move: {...ATK, SideEffect: [1129], SideEffectArg: [100, 2]}});
  const dmgTwin = 300 - twin.fighters[1].hp;
  const dmgDoubled = 300 - doubled.fighters[1].hp;
  assert.ok(dmgDoubled >= dmgTwin * 1.8, `roughly double damage (${dmgTwin} -> ${dmgDoubled})`);
  // 1244 fixed-damage range: 10 normally, 50 when the foe has a stat-down.
  const fixedDown = run({move: {...ATK, Power: 0, Category: 4, SideEffect: [1244], SideEffectArg: [10, 10, 50, 50]}, setupFoe: f => { f.stages.atk = -1; }});
  assert.equal(fixedDown.fighters[1].hp, 250);
  const fixedPlain = run({move: {...ATK, Power: 0, Category: 4, SideEffect: [1244], SideEffectArg: [10, 10, 50, 50]}});
  assert.equal(fixedPlain.fighters[1].hp, 290);
});

test('skill-gated 849 (per-round random take) runs on the applying move and later skill uses', () => {
  const next = run({move: fx(849, [2, 1])});
  const foeDown = Object.values(next.fighters[1].stages).filter(v => v === -1).length;
  const selfUp = Object.values(next.fighters[0].stages).filter(v => v === 1).length;
  assert.equal(foeDown, 1);
  assert.equal(selfUp, 1);
  const aura = next.fighters[0].effects.find(e => e.spec?.op === 'stageOps');
  assert.ok(aura, 'skill gate stays for N rounds');
});
});

describe('effects-triggered', () => {
// Batch 7 triggered effects (受击 / 对手出招触发 / 反弹 / 属性技能无效). Synthetic data, no game files needed.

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
  assert.equal(roundTexts(s, 2).filter(t => t.includes('反射真实伤害')).length, 1);
  assert.equal(roundTexts(s, 3).filter(t => t.includes('反射真实伤害')).length, 0);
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
});
