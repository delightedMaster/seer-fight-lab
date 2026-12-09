// Batch 9: execute (秒杀 / 换血) and zero-power special damage (威力设定 / 固定伤害). Synthetic data, no game files needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBattle, stepBattle} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';

const STATS = {hp: 300, atk: 120, def: 100, spAtk: 100, spDef: 100, spd: 100};
const ATTACK = {Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: true, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []};
const STATUS = {...ATTACK, Category: 4, Power: 0};
const fx = (id, args, extra = {}) => ({...ATTACK, SideEffect: [id], SideEffectArg: args, ...extra});

// Fighter 0 (faster) uses move 1, fighter 1 uses move 2 unless a step says otherwise. Moves 3 and 4 are plain status fillers.
function setup({self = {}, foe = {}, hp = [null, null], maxHp = [null, null], spd = [110, 90], seed = 7} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({...(ID === 4 || ID === 3 ? STATUS : ATTACK), ID, Name: '技能' + ID}));
  Object.assign(moves[0], self);
  Object.assign(moves[1], foe);
  const data = {
    moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
  };
  const state = createBattle({seed, fighters: [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...STATS, spd: spd[i]},
  }))}, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  maxHp.forEach((value, i) => { if (value != null) state.fighters[i].maxHp = value; });
  return {state, data};
}
// Self uses move 1 and the foe uses move 4 (a no-effect status move) unless `foeAction` says otherwise.
const turn = (state, data, action = [1, 4]) => stepBattle(state, action, data);

test('battles without the new effects keep the same RNG draws and log (digest of 150 battles)', () => {
  // Digest computed on the parent commit (before this batch). Changing it means battles changed.
  // Updated 2026-11-05 for step-wise attack rounding (docs/battle-mechanism-findings.md): hit damage moved by 1; a few battles then cross a threshold and diverge.
  const EFFECT_SETS = [[], [46], [49], [52], [44], [50], [41], [88], [447], [1568], [29], [6], [21], [1], [9], [31], [570], [972], [1204], [1315], [33], [3], [53, 54], [4], [5], [2], [35]];
  const ARGS = {46: [2], 49: [30], 52: [2], 44: [3], 50: [2], 41: [2, 3], 88: [50, 2], 447: [20], 1568: [], 29: [20], 6: [2], 21: [1, 2, 3], 1: [], 9: [1, 5], 31: [2, 4], 570: [1], 972: [1], 1204: [1], 1315: [40], 33: [], 3: [], 53: [2, 2], 54: [2, 2], 4: [0, 100, 1], 5: [1, 100, 1], 2: [], 35: []};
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
  assert.equal(createHash('sha256').update(lines.join('\n')).digest('hex'), 'ac58e0748d8ef34c8e64833c01f8f828d3d12f7411e77a0714d81b320eff74cb');
});

test('秒杀: 36 kills on a landed hit at 100%, never at 0%', () => {
  const {state, data} = setup({self: fx(36, [100])});
  const killed = turn(state, data);
  assert.equal(killed.fighters[1].hp, 0);
  assert.equal(killed.result, 'A');
  assert.ok(killed.events.some(e => e.text.includes('被秒杀')));
  const {state: s2, data: d2} = setup({self: fx(36, [0])});
  const kept = turn(s2, d2);
  assert.ok(kept.fighters[1].hp > 0, 'a 0% kill roll does not kill');
});

test('秒杀 aura: 584 makes the next landed attack roll the kill chance', () => {
  const {state, data} = setup({self: fx(584, [2, 100], {Category: 4, Power: 0})});
  let st = turn(state, data);
  assert.equal(st.fighters[1].hp, 300, 'the applying status move does not kill');
  st = turn(st, data, [2, 4]); // attack lands on round 2 (armed aura, 100% chance)
  assert.equal(st.fighters[1].hp, 0);
  assert.equal(st.result, 'A');
});

test('延迟秒杀: 62 kills the foe at the start of the due round, unless the holder already fainted', () => {
  const {state, data} = setup({self: fx(62, [1], {Category: 4, Power: 0})});
  let st = turn(state, data);
  assert.equal(st.fighters[1].hp, 300);
  st = turn(st, data);
  assert.equal(st.result, 'A', 'the foe dies in the due round');
  // Holder faints in the round after the application: nothing is delivered.
  const {state: s2, data: d2} = setup({self: fx(62, [1], {Category: 4, Power: 0}), foe: {Power: 400, Category: 1}});
  s2.fighters[0].hp = 1;
  const down = turn(s2, d2, [1, 2]); // the user acts first (62), then the foe's attack faints it
  assert.equal(down.result, 'B');
  assert.equal(down.fighters[1].hp, 300, 'the holder fainted before the due round, so the foe survives');
});

test('交换体力: 773 swaps only when the user has less HP; 705 always swaps; both clamp to own max HP', () => {
  const {state, data} = setup({self: fx(773, [], {Category: 4, Power: 0}), hp: [100, 200]});
  const st = turn(state, data);
  assert.deepEqual(st.fighters.map(f => f.hp), [200, 100]);
  const {state: s2, data: d2} = setup({self: fx(773, [], {Category: 4, Power: 0}), hp: [250, 100]});
  assert.equal(turn(s2, d2).fighters[0].hp, 250, 'no swap when the user already has more HP');
  const {state: s3, data: d3} = setup({self: fx(705, [], {Category: 4, Power: 0}), hp: [250, 100]});
  assert.deepEqual(turn(s3, d3).fighters.map(f => f.hp), [100, 250]);
  // The user's max HP is 150: the 250 it receives is clamped to 150; the foe takes the user's old 100.
  const {state: s4, data: d4} = setup({self: fx(705, [], {Category: 4, Power: 0}), hp: [100, 250], maxHp: [150, null]});
  assert.deepEqual(turn(s4, d4).fighters.map(f => f.hp), [150, 100]);
});

test('体力百分比对调: 529 exchanges HP percentages of each max HP', () => {
  const {state, data} = setup({self: fx(529, [], {Category: 4, Power: 0}), hp: [150, 300]});
  const st = turn(state, data);
  assert.deepEqual(st.fighters.map(f => f.hp), [300, 150]);
});

test('体力降为1: 556 leaves the user at 1 HP after a landed hit', () => {
  const {state, data} = setup({self: fx(556, [], {Category: 4, Power: 0})});
  assert.equal(turn(state, data).fighters[0].hp, 1);
});

test('胜负条件: 7 hits only when the foe has more HP, then cuts the foe to the user HP', () => {
  const {state, data} = setup({self: fx(7, [], {Power: 0}), hp: [200, 100]});
  assert.equal(turn(state, data).fighters[1].hp, 100, 'foe at or below user HP: forced miss');
  const {state: s2, data: d2} = setup({self: fx(7, [], {Power: 0}), hp: [200, 250]});
  assert.equal(turn(s2, d2).fighters[1].hp, 200, 'foe above user HP: hit, cut to the same HP');
});

test('未命中自身死亡: 1282 kills the user on a miss and deals its fixed damage on a hit', () => {
  const {state, data} = setup({self: fx(1282, [77], {Power: 0, Accuracy: 0, MustHit: false})});
  const miss = turn(state, data);
  assert.equal(miss.fighters[0].hp, 0);
  assert.equal(miss.result, 'B');
  const {state: s2, data: d2} = setup({self: fx(1282, [77], {Power: 0})});
  assert.equal(turn(s2, d2).fighters[1].hp, 223, 'landed hit: 77 fixed damage');
});

test('零威力: 61 sets a random power so the normal formula deals damage; the plain zero-power move does not', () => {
  const {state, data} = setup({self: fx(61, [], {Power: 0})});
  const hit = turn(state, data);
  assert.ok(hit.fighters[1].hp < 300, 'power-setting effect turns on the damage formula');
  const {state: s2, data: d2} = setup({self: {...ATTACK, Power: 0}});
  assert.equal(turn(s2, d2).fighters[1].hp, 300, 'a zero-power move without a power effect still deals no damage');
});

test('零威力: 604 streak raises the power on consecutive uses of the same move, capped at a3', () => {
  const {state, data} = setup({self: fx(604, [30, 30, 20, 50], {Power: 0})});
  const first = turn(state, data);
  const firstDamage = 300 - first.fighters[1].hp;
  const second = turn(first, data);
  const secondDamage = first.fighters[1].hp - second.fighters[1].hp;
  assert.equal(second.fighters[0].moveStreak.n, 2);
  assert.ok(secondDamage > firstDamage, 'second use has the stronger power (30 -> 50)');
  assert.ok(second.fighters[1].hp > 0);
});

test('零威力: 423 deals fixed damage equal to the foe defense and skips the normal formula', () => {
  const {state, data} = setup({self: fx(423, [], {Power: 0})});
  assert.equal(turn(state, data).fighters[1].hp, 300 - 100, 'foe defense is 100');
  // Always the foe's 防御 (def), even for a special-category move: foe def 150, spDef 100.
  const special = setup({self: fx(423, [], {Power: 0, Category: 2})});
  special.state.fighters[1].stats.def = 150;
  assert.equal(turn(special.state, special.data).fighters[1].hp, 300 - 150, 'special move still uses foe def');
});

test('零威力: 1673 raises a zero-power hit to the stated minimum when the kill roll fails', () => {
  const {state, data} = setup({self: fx(1673, [0, 50], {Power: 0})});
  assert.equal(turn(state, data).fighters[1].hp, 250);
});

test('近似评分: strategy mean power for 61, fixed damage for 423, forced miss for 7', () => {
  const {state, data} = setup({self: fx(61, [], {Power: 0})});
  const self = state.fighters[0], foe = state.fighters[1];
  assert.ok(expectedDamage(self, foe, data.moves[0], data, state).dealt > 0, 'mean power for 61 scores damage');
  const plain = setup({self: {...ATTACK, Power: 0}});
  assert.equal(expectedDamage(plain.state.fighters[0], plain.state.fighters[1], plain.data.moves[0], plain.data, plain.state).dealt, 0, 'plain zero-power move scores no damage');
  const cut = setup({self: fx(7, [], {Power: 0}), hp: [200, 100]});
  assert.equal(expectedDamage(cut.state.fighters[0], cut.state.fighters[1], cut.data.moves[0], cut.data, cut.state).dealt, 0);
});

