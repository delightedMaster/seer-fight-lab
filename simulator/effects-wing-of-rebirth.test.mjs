import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, support} from './engine.mjs';
import {expectedDamage} from './strategy.mjs';

const TYPES = [{id: 1, en: ['normal']}];
const RELATIONS = [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}];
const STATS = {hp: 1000, atk: 150, def: 100, spAtk: 100, spDef: 100, spd: 100};

function makeLab({moveA = [], moveB = [], spd = [120, 90], isAdv = [0, 0], seed = 7, fifthA = [], traitsA} = {}) {
  const mkMove = (id, patch = {}) => ({
    ID: id, Name: `技能${id}`, Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: 1,
    Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: [], ...patch,
  });
  const poolA = [1, 2, 3, 4, ...(fifthA.length ? [5] : [])].map((n, idx) => mkMove(n, moveA[idx]));
  const poolB = [11, 12, 13, 14].map((n, idx) => mkMove(n, moveB[idx]));
  const idsA = poolA.map(m => m.ID);
  const data = {
    moves: [...poolA, ...poolB],
    effects: [],
    types: TYPES,
    relations: RELATIONS,
    monsters: [
      {ID: 1, DefName: '翼测试A', Type: 1, stats: STATS, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: fifthA},
      {ID: 2, DefName: '翼测试B', Type: 1, stats: STATS, regularMoveIds: [11, 12, 13, 14], fifthMoveIds: []},
    ],
  };
  const state = createBattle({
    seed,
    fighters: [
      {monsterId: 1, moveIds: idsA, stats: {...STATS, spd: spd[0]}, isAdv: isAdv[0], ...(traitsA ? {traits: traitsA} : {})},
      {monsterId: 2, moveIds: [11, 12, 13, 14], stats: {...STATS, spd: spd[1]}, isAdv: isAdv[1]},
    ],
  }, data);
  return {state, data};
}

test('effect 128 converts incoming attack damage into self HP for N turns and expires after duration', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 4, Priority: 1, SideEffect: [128], SideEffectArg: [1]}, {Category: 4}],
    moveB: [{Category: 1, Power: 80}],
  });
  state.fighters[0].hp = 700;
  const r1 = stepBattle(state, [1, 11], data);
  assert.ok(r1.fighters[0].hp > 700, 'incoming attack heals instead of damaging');
  assert.equal(r1.fighters[0].effects.some(e => e.id === 128), false, '1-turn effect expires at end of round 1');

  const hpBeforeR2 = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [2, 11], data);
  assert.ok(r2.fighters[0].hp < hpBeforeR2, 'attack in round 2 damages normally');
});

test('effect 807 inflicts fixed damage equal to opponent last damage dealt, reset when opponent deals 0', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 1, Power: 60, SideEffect: [807], SideEffectArg: []}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
    spd: [90, 120],
  });
  const r1 = stepBattle(state, [1, 11], data);
  const dmgBDealt = 1000 - r1.fighters[0].hp;
  assert.ok(dmgBDealt > 0);
  const baseNo807 = makeLab({
    moveA: [{Category: 1, Power: 60}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
    spd: [90, 120],
  });
  const baseR1 = stepBattle(baseNo807.state, [1, 11], baseNo807.data);
  const redDealtByA = 1000 - baseR1.fighters[1].hp;
  assert.equal(1000 - r1.fighters[1].hp, redDealtByA + dmgBDealt, 'adds fixed damage equal to opponent last dealt');

  const r2 = stepBattle(r1, [1, 12], data); // B uses 0-damage status move first -> lastDamageDealt resets to 0
  assert.equal(r1.events.some(e => e.round === 1 && e.text.includes(`等额的固定伤害 ${dmgBDealt} 点`)), true);
  assert.equal(r2.events.some(e => e.round === 2 && e.text.includes('等额的固定伤害')), false, 'no extra 807 damage after 0-damage turn');
});

test('effects 860, 862, 865, 866 gain and consume 神耀能量 layers without mutating state during strategy preview', () => {
  const {state, data} = makeLab({
    moveA: [
      {Category: 4, SideEffect: [860], SideEffectArg: [2]}, // +2
      {Category: 1, Power: 85, CritRate: 0, SideEffect: [866], SideEffectArg: [2, 1]}, // +1 non-crit / +2 crit
      {Category: 4},
      {Category: 1, Power: 150, SideEffect: [865], SideEffectArg: [2]}, // KO +2
      {Category: 1, Power: 170, SideEffect: [862], SideEffectArg: [50]}, // fifth: consumes all layers, +50 power/layer
    ],
    moveB: [{Category: 4}],
    fifthA: [5],
    seed: 1,
  });
  let s = stepBattle(state, [1, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 2);

  // Tests both branches of 866 (+1 non-crit -> 3, then forced crit +2 -> 5, capped at 5).
  s = stepBattle(s, [2, 11], data);
  const rolledCrit = s.events.some(e => e.round === 2 && e.crit);
  assert.equal(s.fighters[0].gloryLayers, rolledCrit ? 4 : 3);
  s.fighters[0].mustCritHits = 1;
  s = stepBattle(s, [2, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 5);
  s = stepBattle(s, [1, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 5, 'default cap stays 5 without adv');

  // Strategy expectedDamage must read gloryLayers without consuming them.
  s.fighters[1].hp = 1000;
  const est = expectedDamage(s.fighters[0], s.fighters[1], data.moves[4], data, s);
  assert.equal(s.fighters[0].gloryLayers, 5, 'expectedDamage preview preserves gloryLayers');
  assert.ok(est.dealt > 600);

  const beforeHitHp = s.fighters[1].hp;
  s = stepBattle(s, [5, 11], data);
  assert.equal(s.fighters[0].gloryLayers, 0, '862 consumes all layers');
  assert.ok(beforeHitHp - s.fighters[1].hp >= Math.floor(est.dealt * 0.7), '5 layers add +250 power to 170 base');

  // Revive B at low HP so 865 KO grants +2 layers
  s.result = null;
  s.fighters[1].hp = 10;
  s = stepBattle(s, [4, 11], data);
  assert.equal(s.fighters[1].hp, 0);
  assert.equal(s.fighters[0].gloryLayers, 2, 'KO awards +2 layers via 865');
});

test('effect 861 reduces all opponent move PP on status moves for N rounds', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 4, Priority: 1, SideEffect: [861], SideEffectArg: [4, 2]}],
    moveB: [{Category: 4}, {Category: 1, Power: 50}],
  });
  const r1 = stepBattle(state, [1, 11], data);
  assert.deepEqual(r1.fighters[1].moves.map(m => m.pp), [17, 18, 18, 18], 'status move spent 1 + drained 2 on all slots');

  const r2 = stepBattle(r1, [1, 12], data);
  assert.deepEqual(r2.fighters[1].moves.map(m => m.pp), [17, 17, 18, 18], 'attack move does not trigger 861');
});

test('effect 863 blocks opponent attack moves next round only when user moved last', () => {
  const slow = makeLab({
    moveA: [{Category: 1, Power: 170, SideEffect: [863], SideEffectArg: [1]}],
    moveB: [{Category: 1, Power: 80}, {Category: 4}],
    spd: [90, 120],
  });
  const r1 = stepBattle(slow.state, [1, 11], slow.data);
  const hpAfterR1 = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [1, 11], slow.data);
  assert.equal(r2.fighters[0].hp, hpAfterR1, 'opponent attack skill negated next round after moving second');

  const fast = makeLab({
    moveA: [{Category: 1, Power: 170, SideEffect: [863], SideEffectArg: [1]}],
    moveB: [{Category: 1, Power: 80}],
    spd: [150, 90],
  });
  const f1 = stepBattle(fast.state, [1, 11], fast.data);
  assert.equal(f1.fighters[0].effects.some(e => e.id === 863), false, 'does not arm 863 when moving first');
});

test('effect 864 reflects fraction of attack damage next round only if opponent survives', () => {
  const {state, data} = makeLab({
    moveA: [{Category: 1, Power: 150, SideEffect: [864], SideEffectArg: [1, 2]}],
    moveB: [{Category: 1, Power: 90}, {Category: 4}],
  });
  const r1 = stepBattle(state, [1, 12], data);
  assert.ok(r1.fighters[0].effects.some(e => e.id === 864 && e.delay === 1), 'armed delayed reflect when target survived');
  const hpBStartR2 = r1.fighters[1].hp;
  const r2 = stepBattle(r1, [1, 11], data);
  const dmgToA = r1.fighters[0].hp - r2.fighters[0].hp;
  assert.ok(dmgToA > 0);
  // B took attack damage from A plus Math.floor(dmgToA / 2) reflected back
  assert.ok(r2.events.some(e => e.text.includes(`受到 ${Math.floor(dmgToA / 2)} 点反弹伤害`)));
  assert.ok(hpBStartR2 - r2.fighters[1].hp > Math.floor(dmgToA / 2));
});

test('real monster 2987 重生之翼 moves are all supported in client data', async () => {
  const data = await loadData();
  const monster = data.monsters.find(m => m.ID === 2987);
  assert.ok(monster);
  const byId = new Map(data.moves.map(m => [m.ID, m]));
  for (const id of [19100, 24638, 19101, 24639, 24640, 19102, 19103]) {
    const check = support(byId.get(id), data);
    assert.deepEqual(check, {ok: true, reasons: []}, `move ${id} supported`);
  }
});
