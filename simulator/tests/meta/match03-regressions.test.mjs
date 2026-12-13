// Regression tests for all confirmed bugs discovered via Match 03 audit & official text cross-verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, replayObservedTurn} from '../../engine.mjs';
import {createTranslatorContext, translateLiveSnapshot} from '../../../rl/translate.mjs';

const data = loadData();
const WAIT = {type: 'item', item: 'pp'};

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

test('1. Effect 1436 (混元天尊 混沌·生死判 32912): non-KO must NOT grant +1 all; KO + failed 50% roll DOES grant +1 all', () => {
  // Case A: non-KO -> NO +1 all
  const hyA = cfg(3788, null, [32907, 32912, 26542, 26543, 32911], {
    stats: {hp: 1080, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  const tank = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 5000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let stA = createBattle({seed: 11, mode: 'experimental', fighters: [hyA, tank]}, data);
  stA = stepBattle(stA, [32912, WAIT], data);
  assert.ok(stA.fighters[1].hp > 0, 'Target survived');
  assert.equal(stA.fighters[0].stages.atk, 0, '1436 must NOT grant +1 atk on non-KO');
  assert.equal(stA.fighters[0].stages.spd, 0, '1436 must NOT grant +1 spd on non-KO');

  // Case B: KO across several seeds -> either healed to full (50%) OR +1 all (50%), never neither
  let sawFull = false;
  let sawBuff = false;
  for (let seed = 1; seed <= 20; seed++) {
    const hyB = cfg(3788, null, [32907, 32912, 26542, 26543, 32911], {
      stats: {hp: 1080, atk: 900, def: 300, spAtk: 200, spDef: 300, spd: 500},
    });
    const weak = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
      stats: {hp: 100, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100},
    });
    let stB = createBattle({seed, mode: 'experimental', fighters: [hyB, weak]}, data);
    stB.fighters[0].hp = 500;
    stB = stepBattle(stB, [32912, WAIT], data);
    assert.equal(stB.fighters[1].hp, 0, 'Target should be KOed');
    if (stB.fighters[0].hp === 1080 && stB.fighters[0].stages.atk === 0) sawFull = true;
    else if (stB.fighters[0].stages.atk === 1 && stB.fighters[0].stages.def === 1) sawBuff = true;
    else assert.fail(`Unexpected KO outcome for 1436: hp=${stB.fighters[0].hp}, atk=${stB.fighters[0].stages.atk}`);
  }
  assert.ok(sawFull && sawBuff, 'KO should observe both 50% full-heal and 50% fallback +1 all');
});

test('2. Effect 2615 (圣光灵神 谳世还生 29506): evadeFailed inflicts 臣服 BEFORE 928 clearRound & damage (dealing 0)', () => {
  const ls = cfg(3311, null, [38634, 38633, 29506, 29507, 38635], {
    stats: {hp: 945, atk: 350, def: 300, spAtk: 200, spDef: 300, spd: 300},
  });
  const axl = cfg(3673, null, [32340, 26275, 26274, 32336, 32341], {
    stats: {hp: 1023, atk: 200, def: 300, spAtk: 500, spDef: 300, spd: 500},
  });
  let st = createBattle({seed: 12, mode: 'experimental', fighters: [ls, axl]}, data);
  // R1: ls casts 29506 谳世还生 (2615: 4-turn 100% dodge, on attack hit inflict 臣服)
  st = stepBattle(st, [29506, WAIT], data);
  // Clear any fear/blockStatus from 2616 so axl can attack with 32341 常·天劫余生 (MustHit + 928 clearRound)
  st.fighters[1].statuses = [];
  // R2: axl attacks with 32341 (MustHit -> hits through 100% dodge!) -> 2615 MUST inflict 臣服 at evadeFailed BEFORE 928 & damage!
  st = stepBattle(st, [WAIT, 32341], data);
  assert.equal(st.fighters[0].hp, 945, '臣服 applied at evadeFailed must zero both red and pink damage on 32341');
  assert.ok(
    st.events.some(e => String(e.text || '').includes('臣服')),
    'Attacker must receive 臣服 at evadeFailed before 928 clears 2615',
  );
});

test('3. Effect 2301 (灭战神决·盖亚 战·神罡不灭 29045): extends +1 turn when cast going SECOND', () => {
  const gaia = cfg(4766, null, [29045, 37909, 29046, 37910, 37911], {
    stats: {hp: 1111, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 200},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 2000, atk: 400, def: 300, spAtk: 400, spDef: 300, spd: 500},
  });
  // Case A: cast going SECOND (foe uses prio-0 move? 29045 is prio+1, so foe uses prio+2/higher or faster prio+1)
  // Give foe a priority+3 attack (38536 雷·裂阳圣耀 on 4946) so foe moves first on R1!
  const leiyi = cfg(4946, null, [38536, 29455, 29456, 38537, 38538], {
    stats: {hp: 1032, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 500},
  });
  let stSec = createBattle({seed: 13, mode: 'experimental', fighters: [gaia, leiyi]}, data);
  // R1: leiyi (prio +3) moves FIRST, gaia (prio +1) casts 29045 SECOND -> 2301 gets turns=3 -> end of R1: turns=2!
  stSec = stepBattle(stSec, [29045, 38536], data);
  assert.equal(stSec.fighters[0].attackImmuneTurns, 2, 'Going second: 2301 must have 2 turns remaining after cast turn');
  // R2 (+1): still active (2 -> 1)
  stSec = stepBattle(stSec, [WAIT, WAIT], data);
  assert.equal(stSec.fighters[0].attackImmuneTurns, 1, 'Going second: 2301 must still be active on +2 turn (1 turn left)');
  // R3 (+2): blocks attack red damage (38538 has no clearRound -> red damage is 0 via 免疫攻击生效)!
  const evBefore = stSec.events.length;
  stSec = stepBattle(stSec, [WAIT, 38538], data);
  const r3Texts = stSec.events.slice(evBefore).map(e => String(e.text || ''));
  assert.ok(r3Texts.some(t => t.includes('免疫攻击生效')), 'Going second: +2 turn attack must still trigger 2301 免疫攻击生效');
  assert.ok(r3Texts.some(t => t.includes('受到 0 点伤害')), 'Going second: +2 turn attack red damage must be 0');
  assert.equal(stSec.fighters[0].attackImmuneTurns, 0, 'Going second: 2301 expires after +2 turn');

  // Case B: cast going FIRST (gaia prio +1 vs foe item/prio 0 -> gaia moves first)
  let stFirst = createBattle({seed: 14, mode: 'experimental', fighters: [gaia, foe]}, data);
  stFirst = stepBattle(stFirst, [29045, WAIT], data);
  assert.equal(stFirst.fighters[0].attackImmuneTurns, 1, 'Going first: 2301 must have 1 turn remaining after cast turn (only +1)');
});

test('4. Effects 2613 (谳世还生) & 1307 (众我的凯歌): heal damaged bench teammates in 6v6', () => {
  const ls = cfg(3311, null, [38634, 38633, 29506, 29507, 38635], {
    stats: {hp: 945, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 400},
  });
  const mate = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1099, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 200},
  });
  const foe = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 5000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100},
  });
  let st = createBattle({seed: 15, mode: 'experimental', teams: [[ls, mate], [foe]], active: [0, 0]}, data);
  st.teams[0][1].hp = 719;
  // R1: 38634 众我的凯歌 (1307: non-KO heals bench +70) -> 719 + 70 = 789
  st = stepBattle(st, [38634, WAIT], data);
  assert.equal(st.teams[0][1].hp, 789, '1307 must heal damaged bench teammate by +70 (719 -> 789)');
  // R2: 29506 谳世还生 at full HP (2613: heals all allies +180) -> 789 + 180 = 969
  st = stepBattle(st, [29506, WAIT], data);
  assert.equal(st.teams[0][1].hp, 969, '2613 at full HP must heal damaged bench teammate by +180 (789 -> 969)');
});

test('5. Replay sync: 118 雷辰 decimal sp_value (3021=3 lit, not 4), 3311 base type (not end-of-match 223), is_lock banish, and voided hook (2570)', () => {
  // 5a: translateLiveSnapshot decodes 118 sp_value=3021 as 3 lit (s=0), keeps 3311 at base type 65 before rebirth, syncs bench is_lock
  const fakeBattle = {
    battle_id: 90303,
    be_challenged: 0,
    events: [{type: 'battle_begin', player_pet: 3788, enemy_pet: 3311}],
    players: {
      player: {
        pets: [
          {pet_id: 3788, catch_time: 101, max_hp: 1080, hp: 1080, base: {type: 110}, initial_skills: [32907, 32912, 26542, 26543, 32911]},
          {pet_id: 3711, catch_time: 102, max_hp: 1032, hp: 1032, base: {type: 65}, initial_skills: [29299, 38317, 32519, 29300]},
          {pet_id: 4766, catch_time: 103, max_hp: 1111, hp: 1111, base: {type: 7}, initial_skills: [29045, 37909, 29046, 37910, 37911]},
        ],
      },
      enemy: {
        pets: [
          // End-of-match snapshot has btl_elemtype: 223, but base.type: 65!
          {pet_id: 3311, catch_time: 201, max_hp: 945, hp: 0, base: {type: 65}, btl_elemtype: 223, initial_skills: [38634, 38633, 29506, 29507, 38635]},
          {pet_id: 4946, catch_time: 202, max_hp: 1032, hp: 1032, base: {type: 80}, initial_skills: [38536, 29455, 29456, 38537, 38538]},
        ],
      },
    },
    turns: [
      {
        turn: 1,
        actions: [
          {action_type: 'skill', side: 'enemy', attacker_pet_id: 3311, pet_type: 65, skill_id: 29506, damage: 0, atk_times: 1, target_hp: 1080, attacker_hp: 945},
        ],
        hp: {player: {pet_id: 3788, hp: 1080, max_hp: 1080}, enemy: {pet_id: 3311, hp: 945, max_hp: 945}},
        state: {
          player: {
            pet_id: 3788, hp: 1080, max_hp: 1080, statuses: [], signs: [],
            bench_hp: [
              {catch_time: 102, pet_id: 3711, hp: 1032, max_hp: 1032, is_lock: 0},
              {catch_time: 103, pet_id: 4766, hp: 1111, max_hp: 1111, is_lock: 1},
            ],
          },
          enemy: {
            pet_id: 3311, hp: 945, max_hp: 945, statuses: [],
            signs: [{id: 227, lv: 22, rounds: 0, sp_value: 0, name: '神途之熠'}],
          },
        },
      },
      {
        turn: 2,
        actions: [
          {action_type: 'switch', side: 'enemy', to_pet_id: 4946, to_catch_time: 202, hp: 1032, max_hp: 1032},
          {action_type: 'skill', side: 'enemy', attacker_pet_id: 4946, pet_type: 80, skill_id: 38536, damage: 0, atk_times: 1, target_hp: 1080, attacker_hp: 1032},
        ],
        hp: {player: {pet_id: 3788, hp: 1080, max_hp: 1080}, enemy: {pet_id: 4946, hp: 1032, max_hp: 1032}},
        state: {
          player: {pet_id: 3788, hp: 1080, max_hp: 1080, statuses: [], signs: []},
          enemy: {
            pet_id: 4946, hp: 1032, max_hp: 1032, statuses: [],
            signs: [{id: 118, lv: 0, rounds: 0, sp_value: 3021, name: '雷辰'}],
          },
        },
      },
    ],
  };
  const ctx = createTranslatorContext();
  // After T1: 3311 must STILL be type 65 (NOT 223!), NOT consumed once:lingshenRebirth, and player lockedBenchSlots = [2] (4766)
  translateLiveSnapshot({...fakeBattle, turns: fakeBattle.turns.slice(0, 1)}, ctx, {side: 'player', obsMode: 'live'});
  const st1 = ctx._lastLive.state;
  const e3311 = st1.teams[1][0];
  assert.equal(e3311.type, 65, '3311 must stay base type 65 before rebirth, not inherit end-of-match btl_elemtype=223');
  assert.equal(e3311.traitState?.['once:lingshenRebirth'], undefined, '3311 must NOT falsely consume rebirth on T1');
  assert.equal(e3311.traitState?.['counter:shentu']?.n, 2, 'Sign 227 lv=22 must parse current layers = 2');
  assert.deepEqual(st1.qilingBanished?.[0], [2], 'bench_hp is_lock=1 on slot 2 (4766) must sync into qilingBanished[0]');

  // After T2: 4946 sign 118 sp_value=3021 must parse as 3 lit (s=0), NOT 4 lit!
  translateLiveSnapshot(fakeBattle, ctx, {side: 'player', obsMode: 'live'});
  const st2 = ctx._lastLive.state;
  const e4946 = st2.teams[1][1];
  assert.equal(e4946.traitState?.['counter:leichen']?.n, 3, 'sp_value=3021 has 3 non-zero decimal digits -> 3 lit Leichen, not 4');
  assert.equal(e4946.traitState?.['counter:leichen']?.s, 0, 'sp_value=3021 must NOT be flagged as shaped ㄣ');
  assert.equal(e4946.traitState?.['leiyi:awaken'], undefined, '3 lit Leichen must NOT trigger awakening');

  // 5b: replayObservedTurn with act.failed + act.voided runs voided hook (2570 clears target round effects like 191)
  const sim = createBattle({
    teams: [
      [cfg(4766, 'effectIcon:1967', [29045, 37909, 29046, 37910, 37911], {stats: {hp: 1111, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 300}})],
      [cfg(4946, 'effectIcon:2146', [38536, 29455, 29456, 38537, 38538], {stats: {hp: 1032, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 400}})],
    ],
    active: [0, 0], seed: 1, mode: 'experimental', skipLimitations: true,
  }, data);
  sim.fighters[0].effects.push({id: 191, kind: 'turn', turns: 3, bind: 'self', spec: {op: 'reflectStatus'}});
  replayObservedTurn(sim, {
    round: 38,
    switches: [],
    skills: [{side: 1, moveId: 38536, failed: true, voided: true, damage: 0}],
    endSnapshots: [{hp: 755, maxHp: 1111}, {hp: 1032, maxHp: 1032}],
  }, data);
  assert.equal(sim.fighters[0].effects.some(e => e.id === 191), false, 'Voided 38536 (2570) in replayObservedTurn must clear target 191 round effect');
});
