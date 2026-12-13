// Regression tests for all confirmed bugs discovered via Match 09 audit & official text cross-verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, replayObservedTurn} from '../../engine.mjs';
import {createTranslatorContext, translateLiveSnapshot} from '../../../rl/translate.mjs';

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

test('1. Effect 1040 (光·断罪裁决 31847): KO must NOT grant +1 all; non-KO failed fear DOES grant +1 all', () => {
  // Case A: KO -> no +1 all
  const gtA = cfg(3577, null, [31847, 31846, 31844, 26032, 31845], {
    stats: {hp: 1000, atk: 900, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const weakFoe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 100, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100},
  });
  let stA = createBattle({seed: 1, mode: 'experimental', fighters: [gtA, weakFoe]}, data);
  stA = stepBattle(stA, [31847, WAIT], data);
  assert.equal(stA.fighters[1].hp, 0, 'Target should be KOed');
  assert.equal(stA.fighters[0].stages.atk, 0, 'Effect 1040 must NOT grant +1 all when target is KOed');
  assert.equal(stA.fighters[0].stages.spd, 0, 'Effect 1040 must NOT grant +1 spd when target is KOed');

  // Case B: Non-KO + foe status-immune (fear fails) -> MUST grant +1 all
  const gtB = cfg(3577, null, [31847, 31846, 31844, 26032, 31845], {
    stats: {hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const tankFoe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 5000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let stB = createBattle({seed: 2, mode: 'experimental', fighters: [gtB, tankFoe]}, data);
  // Give foe status immunity so 80% fear is guaranteed to fail
  stB.fighters[1].effects.push({id: 48, kind: 'round', turns: 4, immuneStatus: true, bind: 'self'});
  stB = stepBattle(stB, [31847, WAIT], data);
  assert.ok(stB.fighters[1].hp > 0, 'Target survives');
  assert.equal(stB.fighters[0].stages.atk, 1, 'Effect 1040 MUST grant +1 atk when non-KO fear fails');
  assert.equal(stB.fighters[0].stages.def, 1, 'Effect 1040 MUST grant +1 def when non-KO fear fails');
  assert.equal(stB.fighters[0].stages.spd, 1, 'Effect 1040 MUST grant +1 spd when non-KO fear fails');
});

test('2. Effect 2320 (帝录天锋 锋毫浸血雨 38392): drops atk/spAtk/spd on cast turn AND next turn without double-proc', () => {
  const dilu = cfg(4903, null, [38392, 38391, 38393, 29351, 29352], {
    stats: {hp: 1000, atk: 200, def: 300, spAtk: 250, spDef: 300, spd: 500},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 5000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let st = createBattle({seed: 3, mode: 'experimental', fighters: [dilu, foe]}, data);
  // R1: cast 38392 -> 2320 (-1 atk/spAtk/spd on cast turn) + 2351 (-1 all on non-KO) => atk=-2, def=-1, spAtk=-2, spDef=-1, spd=-2, acc=-1
  st = stepBattle(st, [38392, WAIT], data);
  assert.equal(st.fighters[1].stages.atk, -2, 'R1 cast turn must apply 2320 (-1) + 2351 (-1) = -2 atk');
  assert.equal(st.fighters[1].stages.spAtk, -2, 'R1 cast turn must apply 2320 (-1) + 2351 (-1) = -2 spAtk');
  assert.equal(st.fighters[1].stages.spd, -2, 'R1 cast turn must apply 2320 (-1) + 2351 (-1) = -2 spd');
  assert.equal(st.fighters[1].stages.def, -1, 'R1 cast turn def only drops from 2351 (-1)');

  // R2: cast 38391 (non-38392) -> 2320 active turn 2 drops atk/spAtk/spd by -1 again (to -3)
  st = stepBattle(st, [38391, WAIT], data);
  assert.equal(st.fighters[1].stages.atk, -3, 'R2 2320 aura must drop atk by -1 to -3');
  assert.equal(st.fighters[1].stages.spAtk, -3, 'R2 2320 aura must drop spAtk by -1 to -3');
  assert.equal(st.fighters[1].stages.spd, -3, 'R2 2320 aura must drop spd by -1 to -3');

  // R3: 2320 expired -> casting 38391 should NOT drop stages further
  st = stepBattle(st, [38391, WAIT], data);
  assert.equal(st.fighters[1].stages.atk, -3, 'R3 2320 must be expired');
});

test('3. Effect 2231 (帝录天锋 锋毫浸血雨 38392): next-turn attack HIT costs floor(currentHp/2), NOT maxHp/2, and skips on blocked attack', () => {
  const dilu = cfg(4903, null, [38392, 38391, 38393, 29351, 29352], {
    stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 5000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let st = createBattle({seed: 4, mode: 'experimental', fighters: [dilu, foe]}, data);
  st.fighters[0].hp = 520; // current HP = 520, maxHp = 1000
  // R1: cast 38392 -> sets delayed 2231 for R2
  st = stepBattle(st, [38392, WAIT], data);
  assert.equal(st.fighters[0].hp, 520, '2231 is delayed to next turn');

  // R2: attack hits -> should lose floor(520/2) = 260 (NOT floor(1000/2) = 500!)
  st = stepBattle(st, [38391, WAIT], data);
  assert.equal(st.fighters[0].hp, 260, '2231 must consume 1/2 CURRENT HP (520 -> 260), not 1/2 maxHp');

  // Case B: blocked attack (blockAttack / 1128) must NOT trigger 2231 self-HP drain
  let stB = createBattle({seed: 5, mode: 'experimental', fighters: [dilu, foe]}, data);
  stB.fighters[0].hp = 520;
  stB = stepBattle(stB, [38392, WAIT], data);
  // Put non-pierceable blockAttack (1128: kind='turn', actsOn='foe') on foe
  stB.fighters[1].effects.push({id: 1128, kind: 'turn', turns: 2, hits: 1, bind: 'self', spec: {op: 'blockAttack', actsOn: 'foe'}});
  stB = stepBattle(stB, [38391, WAIT], data);
  assert.equal(stB.fighters[0].hp, 520, 'Blocked attack (did not hit) must NOT trigger 2231 self-HP cost');
});

test('4. 帝录天锋 (4903) soul 2090: real-time <1/2 HP check + 0-red drain on 1128 block uses foe CURRENT HP', () => {
  const dilu = cfg(4903, 'effectIcon:2090', [38391, 38392, 29351, 29352, 38393], {
    stats: {hp: 961, atk: 200, def: 300, spAtk: 400, spDef: 300, spd: 200},
  });
  const foe = cfg(3577, null, [31846, 31844, 26032, 31845, 31847], {
    stats: {hp: 1000, atk: 500, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  let st = createBattle({seed: 6, mode: 'experimental', fighters: [dilu, foe]}, data);
  // Dilu starts turn ABOVE 1/2 HP (691/961), immune to fear so it can act; foe has CURRENT HP = 600 and 1128 blockAttack
  st.fighters[0].hp = 691;
  st.fighters[0].effects.push({id: 48, kind: 'round', turns: 4, immuneStatus: true, bind: 'self'});
  st.fighters[1].hp = 600;
  st.fighters[1].effects.push({id: 1128, kind: 'turn', turns: 2, hits: 1, bind: 'self', spec: {op: 'blockAttack', actsOn: 'foe'}});
  // Foe moves first (both prio 0, spd 500 > 200), hits Dilu for capped 240 dmg -> Dilu drops to 451 (< 480.5 mid-turn!)
  // Then Dilu uses 38393 into 1128 -> dealt=0 -> MUST trigger real-time <1/2 0-red drain of foe CURRENT HP (600, NOT 1000)!
  st = stepBattle(st, [38393, 31847], data);
  assert.equal(st.fighters[1].hp, 0, 'Foe (600 current HP, no pink resist) drained by 100% current HP = 600 -> 0');
  assert.equal(st.fighters[0].hp, 961, 'Dilu heals back to full 961/961 from draining 600 HP (451 + 600 -> 961)');

  // Also test with partial pink resist so we verify CURRENT HP (400) vs MAX HP (1000) directly!
  let stC = createBattle({seed: 7, mode: 'experimental', fighters: [dilu, foe]}, data);
  stC.fighters[0].hp = 300; // < 480.5
  stC.fighters[1].hp = 400; // current HP = 400, maxHp = 1000
  stC.fighters[1].resistance = {percentPct: 50, fixedPct: 0, critPct: 0};
  stC.fighters[1].effects.push({id: 1128, kind: 'turn', turns: 2, hits: 1, bind: 'self', spec: {op: 'blockAttack', actsOn: 'foe'}});
  stC = stepBattle(stC, [38391, {type: 'item', item: 'pp'}], data);
  // 50% pink resist on 400 current HP = 200 drained (if it mistakenly used maxHp 1000, it would drain 500 -> kill foe!)
  assert.equal(stC.fighters[1].hp, 200, '0-red drain must use foe CURRENT HP (400 * 50% = 200), not maxHp (1000)');
  assert.equal(stC.fighters[0].hp, 500, 'Dilu must heal by exact drained amount (300 + 200 = 500)');
});

test('5. 万霆神律·雷伊 (4946) soul 2146: awaken lifesteal (effectDes:445) MUST still heal when attack KOs foe', () => {
  const leiyi = cfg(4946, 'effectIcon:2146', [38536, 29455, 29456, 38537, 38538], {
    stats: {hp: 1000, atk: 800, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 250, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100},
  });
  let st = createBattle({seed: 8, mode: 'experimental', fighters: [leiyi, foe]}, data);
  st.fighters[0].hp = 600;
  st.fighters[0].traitState ??= {};
  st.fighters[0].traitState['leiyi:awaken'] = {k: 'counter', a: 1, p: 0, l: 2, b: 1, e: 0};
  st = stepBattle(st, [38536, WAIT], data);
  assert.equal(st.fighters[1].hp, 0, 'Foe should be KOed');
  assert.equal(st.fighters[0].hp, 850, 'Awakened Leiyi must heal by dealt (250) even on KO (600 + 250 = 850)');
});

test('6. replayObservedTurn + translateBattle: T1 expel preserves outgoing HP, syncs 辛 special.other["21"] and bench 4946 辰律/觉醒', () => {
  // 6a: replayObservedTurn with expelled: true does NOT zero outgoing HP
  const team0 = [
    cfg(3788, 'effectIcon:1061', [32907, 32912, 26542, 26543, 32911], {stats: {hp: 1080, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 400}}),
  ];
  const team1 = [
    cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {stats: {hp: 900, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 300}}),
    cfg(4946, 'effectIcon:2146', [38536, 29455, 29456, 38537, 38538], {stats: {hp: 1000, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 400}}),
  ];
  const sim = createBattle({teams: [team0, team1], active: [0, 0], seed: 1, mode: 'experimental', skipLimitations: true}, data);
  replayObservedTurn(sim, {
    round: 1,
    switches: [{side: 1, slot: 1, forced: false, expelled: true, hp: 1000, maxHp: 1000}],
    skills: [],
    endSnapshots: [
      {
        hp: 1080, maxHp: 1080,
        traitState: {'xin:summoned': {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}, 'xin:hp': {k: 'counter', a: 1, p: 1080, l: 0, b: 0, e: 0, n: 0}},
      },
      {
        hp: 1000, maxHp: 1000,
        traitState: {'leiyi:awaken': {k: 'turns', a: 1, p: 0, l: 2, b: 0, e: 0}},
      },
    ],
  }, data);
  assert.equal(sim.teams[1][0].hp, 900, 'Expelled starter must remain alive (hp=900, not zeroed to 0)');
  assert.equal(sim.active[1], 1, 'Switched to slot 1');
  assert.equal(sim.teams[0][0].traitState['xin:hp'].n, 0, 'Authoritative Xin death (n=0) synced into replaySim');
  assert.equal(sim.teams[1][1].traitState['leiyi:awaken'].l, 2, 'Authoritative Leiyi awaken turns (l=2) synced after round-end tick without double-decrement');

  // 6b: translateBattle parses 3788 special.other["20"] without ["21"] as Xin dead (n=0) AND mirrors sign 205 (辰律) to bench 4946
  const fakeBattle = {
    battle_id: 90909,
    be_challenged: 0,
    events: [{type: 'battle_begin', player_pet: 3788, enemy_pet: 4903}],
    players: {
      player: {
        pets: [{pet_id: 3788, catch_time: 101, max_hp: 1080, hp: 1080, initial_skills: [32907, 32912, 26542, 26543, 32911]}],
      },
      enemy: {
        pets: [
          {pet_id: 4903, catch_time: 201, max_hp: 961, hp: 961, initial_skills: [38391, 38392, 29351, 29352, 38393]},
          {pet_id: 4946, catch_time: 202, max_hp: 1000, hp: 1000, initial_skills: [38536, 29455, 29456, 38537, 38538]},
        ],
      },
    },
    turns: [
      {
        turn: 1,
        actions: [
          {action_type: 'skill', side: 'enemy', attacker_pet_id: 4903, skill_id: 38392, damage: 230, target_hp: 515, attacker_hp: 961},
          {action_type: 'skill', side: 'player', attacker_pet_id: 3788, skill_id: 32911, damage: 117, target_hp: 844, attacker_hp: 515},
        ],
        hp: {player: {pet_id: 3788, hp: 515, max_hp: 1080}, enemy: {pet_id: 4903, hp: 844, max_hp: 961}},
        state: {
          player: {pet_id: 3788, hp: 515, max_hp: 1080, special: {other: {'20': 209, '24': 1080}}, statuses: [], signs: []},
          enemy: {pet_id: 4903, hp: 844, max_hp: 961, statuses: [], signs: [{id: 205, lv: 3, rounds: 0, sp_value: 0, name: '辰律'}]},
        },
      },
    ],
  };
  const ctx = createTranslatorContext();
  translateLiveSnapshot(fakeBattle, ctx, {side: 'player', obsMode: 'live'});
  const finalState = ctx._lastLive?.state;
  assert.ok(finalState?.teams, 'translateLiveSnapshot produced state');
  const p3788 = finalState.teams[0].find(m => m.monsterId === 3788);
  const e4946 = finalState.teams[1].find(m => m.monsterId === 4946);
  assert.equal(p3788.traitState['xin:hp']?.n, 0, 'special.other with "20" & "24" but no "21" must mark Xin dead (n=0)');
  assert.equal(e4946.traitState['counter:chenlv']?.n, 3, 'Sign 205 (辰律 lv=3) on active 4903 must mirror onto bench 4946');
});
