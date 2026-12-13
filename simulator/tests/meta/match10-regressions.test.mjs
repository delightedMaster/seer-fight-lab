// Regression tests for all confirmed bugs discovered via Match 10 audit & official cross-verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, replayObservedTurn, previewTurnOrder} from '../../engine.mjs';
import {auraPriority} from '../../effects/registry.mjs';
import {keerdeSushuangOf} from '../../traits/meta-ops-b13.mjs';

const data = loadData();
const WAIT = {type: 'item', item: 'hp'};

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

test('1. replaceEffect caps old active aura when casting a new delayed aura of same id (no -4/+4 priority double-stack)', () => {
  // 4554 神明送葬 (28442) grants 843: delay 1, turns 2, priority +2
  const xy = cfg(4554, 'effectIcon:1764', [28441, 36855, 28442, 36856, 36857], {
    stats: {hp: 1500, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 400},
  });
  const foe = cfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 3000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 200},
  });
  let st = createBattle({seed: 101, mode: 'experimental', fighters: [xy, foe]}, data);
  // R1: cast 28442 -> 843 (delay=1, turns=2); activates at start of R2
  st = stepBattle(st, [28442, WAIT], data);
  assert.equal(st.fighters[0].effects.filter(e => e.id === 843).length, 1, 'R1 ends with one delayed 843');
  // R2: during R2 old 843 is active (+2); casting 28442 again caps old 843 to expire at end of R2, leaving ONLY ONE 843 for R3!
  st = stepBattle(st, [28442, WAIT], data);
  assert.equal(st.fighters[0].effects.filter(e => e.id === 843).length, 1, 'R2 end must have ONLY ONE 843 (old expired, new delayed)');
  // R3: step once with WAIT -> the single 843 becomes active (turns 2->1) with priority +2 (never +4!)
  st = stepBattle(st, [WAIT, WAIT], data);
  const active843 = st.fighters[0].effects.filter(e => e.id === 843 && !e.delay);
  assert.equal(active843.length, 1, 'R3 must have exactly ONE active 843 aura, not two overlapping');
  assert.equal(auraPriority(st.fighters[0], st.fighters[1], {Category: 1}), 2, 'R3 priority must remain +2, not +4');
});

test('2. battlePhaseEnd 1-turn Weakness from 4125 洪荒·列奥尼达 survives same-round tickStatusDurations', () => {
  const leo = cfg(4125, 'effectIcon:2051', [27344, 34591, 27345, 34592, 38249], {
    stats: {hp: 1500, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 300},
  });
  const foe = cfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1500, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200},
  });
  let st = createBattle({seed: 102, mode: 'experimental', fighters: [leo, foe]}, data);
  // R1: neither gains sundial -> battlePhaseEnd applies 衰弱(1) to foe; it must survive R1 tickStatusDurations!
  st = stepBattle(st, [WAIT, WAIT], data);
  const weak = st.fighters[1].statuses.find(s => s.id === 11);
  assert.ok(weak && weak.turns === 1, 'battlePhaseEnd 1-turn 衰弱 must persist into next round with turns=1');
  // Clear sundial-check & prevent leoZhoubian from pausing status duration, then verify 衰弱(1) expires at end of R2
  st.fighters[0].traitState.leoGainedSundialThisEntry = true;
  st.fighters[0].traits = [];
  st = stepBattle(st, [WAIT, WAIT], data);
  assert.equal(st.fighters[1].statuses.some(s => s.id === 11), false, '衰弱(1) must expire after the next round');
});

test('3. disableHitEffects (2145) disables skill-provided 1568 无视护盾 so target shield absorbs attack', () => {
  // 3524 乔列尼德 move 38075 has effect 1568 (无视护盾)
  const atkCfg = cfg(3524, null, [38075, 25892, 31568, 25893], {
    stats: {hp: 1500, atk: 500, def: 300, spAtk: 500, spDef: 300, spd: 400},
  });
  const defCfg = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 2000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  let st = createBattle({seed: 103, mode: 'experimental', fighters: [atkCfg, defCfg]}, data);
  st.fighters[1].shield = 1500;
  st.fighters[0].effects.push({
    id: 2145, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe',
    spec: {op: 'disableHitEffects', attacksOnly: true},
  });
  st = stepBattle(st, [38075, WAIT], data);
  assert.equal(st.fighters[1].hp, 2000, 'when hit effects are disabled, 1568 无视护盾 must NOT bypass shield');
  assert.ok(st.fighters[1].shield < 1500, 'shield should have absorbed the attack damage');
});

test('4. 3847 魂帝·天循道 hundiAfterHit >300 reflection still triggers on lethal KO', () => {
  const aishala = cfg(3673, 'effectIcon:959', [26274, 32339, 26275, 32340, 32341], {
    stats: {hp: 1500, atk: 200, def: 300, spAtk: 900, spDef: 300, spd: 500},
  });
  const hundi = cfg(3847, 'effectIcon:1620', [33206, 26688, 33207, 29011, 38455], {
    stats: {hp: 500, atk: 300, def: 100, spAtk: 300, spDef: 100, spd: 100},
  });
  let st = createBattle({seed: 104, mode: 'experimental', fighters: [aishala, hundi]}, data);
  st.fighters[0].effects.push({id: 48, kind: 'turn', turns: 2, spec: {op: 'immuneStatus'}});
  // 32341 幻灵·无垠夜幕 (MustHit) guarantees >300 KO on Hundi
  st = stepBattle(st, [32341, WAIT], data);
  assert.equal(st.fighters[1].hp, 0, 'Hundi should be KOed by >300 attack');
  assert.ok(st.fighters[0].hp < 1500, 'Aishala must still take Hundi >300 lethal reflection percent damage');
  assert.equal(st.fighters[0].effects.some(e => e.id === 48), false, 'Hundi >300 lethal reflection must clear attacker round effects');
});

test('5. Effect 636 (神泣) runs in skillEffect BEFORE defender afterHit (战狂 <280 buffs survive)', () => {
  const hy = cfg(3788, null, [32907, 26542, 26543, 32911, 32912], {
    stats: {hp: 1500, atk: 120, def: 300, spAtk: 100, spDef: 300, spd: 500},
  });
  const zk = cfg(3586, 'effectIcon:879', [31895, 26057, 31896, 38119, 31897], {
    stats: {hp: 1500, atk: 300, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let st = createBattle({seed: 105, mode: 'experimental', fighters: [hy, zk]}, data);
  st.fighters[1].stages.atk = 2; // Pre-existing stat-up that 636 should clear
  // 32907 神泣 has 636 [0, 6] (clear foe statUp, if cleared inflict fatigue)
  st = stepBattle(st, [32907, WAIT], data);
  // Because 636 cleared old +2 in skillEffect BEFORE 战狂's afterHit (<280 -> 3 random stats +1), 战狂 ends with 3 buffed stats!
  const buffedCount = Object.values(st.fighters[1].stages).filter(v => v > 0).length;
  assert.equal(buffedCount, 3, '战狂 <280 afterHit 3 random buffs must survive 636');
});

test('6. 3711 圣光莫妮卡 宁界之律 checks foe move.Type vs foe.type strictly (same-type hits, parent/stripped blocked)', () => {
  const monica = cfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319], {
    stats: {hp: 2000, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 100},
  });
  const hundi = cfg(3847, 'effectIcon:1620', [30810, 26688, 33207, 29011, 38455], {
    stats: {hp: 2000, atk: 400, def: 300, spAtk: 400, spDef: 300, spd: 500},
  });
  // Case A: Hundi (type 90) uses 30810 恶念入梦 (type 90) -> SAME type as Hundi -> MUST NOT be blocked by 4-layer 宁界之律 (100% non-same-type block)!
  let stA = createBattle({seed: 106, mode: 'experimental', fighters: [monica, hundi]}, data);
  stA = stepBattle(stA, [WAIT, 30810], data);
  assert.ok(stA.fighters[0].hp < 2000, 'same-type attack (move.Type === foe.type === 90) must hit Monica');

  // Case B: Hundi stripped to Normal (type 8) uses 30810 (type 90) -> NON-same-type -> 4-layer 宁界之律 100% blocks!
  let stB = createBattle({seed: 107, mode: 'experimental', fighters: [monica, hundi]}, data);
  stB.fighters[1].type = 8;
  stB = stepBattle(stB, [WAIT, 30810], data);
  assert.equal(stB.fighters[0].hp, 2000, 'non-same-type attack (move.Type 90 !== foe.type 8) must be blocked by 4-layer 宁界之律');
});

test('7. 3886 冰魄·柯尔德 keerdeAfterAttack does NOT add 200 肃霜之禁 when foe has no stat-ups', () => {
  const keerde = cfg(3886, 'effectIcon:1971', [37809, 28973, 37810, 26781, 37811], {
    stats: {hp: 2000, atk: 600, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const foe = cfg(3788, null, [32907, 26542, 26543, 32911, 32912], {
    stats: {hp: 3000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  let st = createBattle({seed: 108, mode: 'experimental', fighters: [keerde, foe]}, data);
  // Foe has NO stat-ups -> 37810 王·苍银之棺 only adds floor(600*0.15)=90 肃霜之禁, NOT +200 from soul!
  st = stepBattle(st, [37810, WAIT], data);
  assert.equal(keerdeSushuangOf(st.fighters[1]), 90, 'without foe stat-up, Keerde soul must NOT add 200 肃霜之禁');
});

test('8. 4554 圣谕邪魇 2077 (神明送葬) drains immediately on cast turn', () => {
  const xy = cfg(4554, 'effectIcon:1764', [28441, 36855, 28442, 36856, 36857], {
    stats: {hp: 1500, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 400},
  });
  const foe = cfg(3673, null, [26274, 32339, 26275, 32340, 32341], {
    stats: {hp: 1500, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 100},
  });
  let st = createBattle({seed: 109, mode: 'experimental', fighters: [xy, foe]}, data);
  st = stepBattle(st, [28442, WAIT], data);
  assert.equal(1500 - st.fighters[1].hp, 280, '2077 must drain 280 HP immediately on the turn 28442 is cast');
});

test('9. 3673 艾夏拉 1235 zeroes PP BEFORE 797 round clear; 1322 triggers even on evaded/missed attacks', () => {
  const aishala = cfg(3673, null, [26274, 32339, 26275, 32340, 32341], {
    stats: {hp: 2000, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 500},
  });
  // 3586 战·无情审判 (31897) has 797 (clear round) and MustHit
  const zk = cfg(3586, null, [31895, 26057, 31896, 38119, 31897], {
    stats: {hp: 2000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  // R1: Aishala casts 26274 虚妄幻境 (1235 + 1322), zk uses MustHit+797 31897 -> 1235 evade fails BEFORE 797 and zeroes 2 PP, while 797 clears 1322!
  let stA = createBattle({seed: 110, mode: 'experimental', fighters: [aishala, zk]}, data);
  stA = stepBattle(stA, [26274, 31897], data);
  const zeroedMoves = stA.fighters[1].moves.filter(m => m.pp === 0).length;
  assert.equal(zeroedMoves, 2, '1235 must zero 2 foe move PPs before 797 clears round effects');
  assert.equal(stA.fighters[1].statuses.some(s => s.id === 8), false, '1322 was cleared by 797 so must not sleep');

  // Case B: Foe uses normal non-MustHit attack 38119 that is evaded (100% dodge forced) -> 1322 STILL triggers on miss!
  let stB = createBattle({seed: 111, mode: 'experimental', fighters: [aishala, zk]}, data);
  stB = stepBattle(stB, [26274, WAIT], data);
  const fx1235 = stB.fighters[0].effects.find(e => e.id === 1235);
  fx1235.spec.dodge = 100;
  stB = stepBattle(stB, [WAIT, 38119], data);
  assert.ok(
    stB.fighters[1].statuses.some(s => s.id === 8) || stB.fighters[1].stages.atk < 0,
    '1322 must trigger sleep or all-stat -1 even when foe attack missed/evaded',
  );
});

test('10. 4766 盖亚 2299 logs numeric zeroed count (not boolean true)', () => {
  const gaia = cfg(4766, null, [37909, 29045, 29046, 37910, 37911], {
    stats: {hp: 2000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 2000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  let st = createBattle({seed: 112, mode: 'experimental', fighters: [gaia, foe]}, data);
  st.fighters[1].effects.push({id: 48, kind: 'turn', turns: 3, spec: {op: 'immuneStatus'}});
  st = stepBattle(st, [37909, WAIT], data);
  const log2299 = st.events.find(e => e.text?.includes('个攻击技能 PP 归零'));
  assert.ok(log2299, '2299 should log attack skill PP zeroing');
  assert.equal(log2299.text.includes('true 个'), false, '2299 log must not print boolean true');
  assert.match(log2299.text, /\d+ 个攻击技能 PP 归零/, '2299 log must print numeric count');
});

test('11. replayObservedTurn syncs dead 3673 常之惩, skillEffect before afterAttack, beforeSkill, turnStart, onKo, and 1378 +2 roll', () => {
  const aishala = cfg(3673, 'effectIcon:959', [26274, 32339, 26275, 32340, 32341]);
  const mate = cfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const xy = cfg(4554, 'effectIcon:1764', [28441, 36855, 28442, 36856, 36857]);
  const st = createBattle({seed: 113, mode: 'experimental', teams: [[aishala, mate], [xy]]}, data);
  assert.equal(st.fighters[1].traitState?.['xy:nextAtk']?.a, 1, 'xy should enter with xy:nextAtk=1');

  // Turn 1: xy casts 28442 神明送葬 and rolls +2 all stats -> must NOT keep phantom 1378 stageVec aura
  replayObservedTurn(st, {
    round: 1,
    switches: [],
    skills: [{side: 1, moveId: 28442, damage: 0, attackerStages: {atk: 2, def: 2, sp_atk: 2, sp_def: 2, spd: 2, acc: 2}}],
    endSnapshots: [
      {hp: 1000, maxHp: 1000},
      {hp: 1000, maxHp: 1000, stages: {atk: 2, def: 2, spAtk: 2, spDef: 2, spd: 2, accuracy: 2}},
    ],
  }, data);
  assert.equal(st.fighters[1].effects.some(e => e.id === 1378 && e.spec?.op === 'stageVec'), false, 'observed +2 roll must remove phantom 1378 stageVec');

  // Turn 2: xy uses attack 36857 -> beforeSkill consumes xy:nextAtk!
  replayObservedTurn(st, {
    round: 2,
    switches: [],
    skills: [{side: 1, moveId: 36857, damage: 1000, targetHpAfter: 0}],
    endSnapshots: [
      {hp: 0, maxHp: 1000},
      {hp: 1000, maxHp: 1000},
    ],
  }, data);
  assert.equal(st.fighters[1].traitState?.['xy:nextAtk']?.a ?? 0, 0, 'beforeSkill in replayObservedTurn must consume xy:nextAtk');

  // 11b: Dead 3673 常之惩 clears foe 619 (against non-round-protected foe like 3586 战狂)
  const zk = cfg(3586, 'effectIcon:879', [31895, 26057, 31896, 38119, 31897]);
  const stDead3673 = createBattle({seed: 115, mode: 'experimental', teams: [[aishala, mate], [zk]]}, data);
  stDead3673.fighters[1].effects.push({id: 619, kind: 'turn', turns: 2, bind: 'self', spec: {op: 'priority', a: -2, actsOn: 'foe'}});
  replayObservedTurn(stDead3673, {
    round: 1,
    switches: [],
    skills: [{side: 1, moveId: 31897, damage: 1000, targetHpAfter: 0}],
    endSnapshots: [{hp: 0, maxHp: 1000}, {hp: 1000, maxHp: 1000}],
  }, data);
  assert.equal(stDead3673.fighters[1].effects.some(e => e.id === 619), false, 'dead 3673 常之惩 must clear foe 619 in replayObservedTurn');

  // Turn 3: Switch in 4766 盖亚 -> turnStart increments wudao:totalRounds!
  replayObservedTurn(st, {
    round: 3,
    switches: [{side: 0, slot: 1, forced: true, hp: 1100, maxHp: 1100}],
    skills: [],
    endSnapshots: [{hp: 1100, maxHp: 1100}, {hp: 1000, maxHp: 1000}],
  }, data);
  assert.equal(st.fighters[0].traitState?.['wudao:totalRounds']?.n, 1, 'turnStart in replayObservedTurn must increment wudao:totalRounds');

  // 11d: 3788 混元天尊 observed KO grants sideState.xinMarkTurns = 3 (doesn't decrement on KO round)
  const hy = cfg(3788, 'effectIcon:1061', [32907, 26542, 26543, 32911, 32912]);
  const stHy = createBattle({seed: 114, mode: 'experimental', teams: [[hy, mate], [xy]]}, data);
  replayObservedTurn(stHy, {
    round: 1,
    switches: [],
    skills: [{side: 1, moveId: 36857, damage: 2000, targetHpAfter: 0}],
    endSnapshots: [{hp: 0, maxHp: 1000}, {hp: 1000, maxHp: 1000}],
  }, data);
  assert.equal(stHy.sideState?.[0]?.xinMarkTurns, 3, 'observed KO of 3788 must grant 3-turn 辛之印记');
  const order = previewTurnOrder(st, [37909, 36857], data);
  assert.ok(order && Array.isArray(order.priorities), 'previewTurnOrder remains valid after replayObservedTurn');
});
