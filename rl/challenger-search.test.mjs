import test from 'node:test';
import assert from 'node:assert/strict';
import {createTranslatorContext, translateLiveSnapshot} from './translate.mjs';
import {sampleDeterminizedWorlds} from './online_search.mjs';
import {createLiveMemory} from './live-memory.mjs';
import {createBattle} from '../simulator/engine.mjs';

const ctx = createTranslatorContext();

function makeMinimalBattle(turns = [], beChallenged = 0) {
  const mkPet = (petId, name, skills) => ({
    pet_id: petId,
    catch_time: petId * 100,
    name,
    hp: 900,
    max_hp: 900,
    level: 100,
    skills: skills.map(id => ({id, pp: 5})),
  });
  return {
    battle_id: 999,
    be_challenged: beChallenged,
    events: [{type: 'battle_begin', player_pet: 3577, enemy_pet: 3577}],
    players: {
      player: {
        user_id: 224188841,
        active_catch_time: 357700,
        active_pet_id: 3577,
        pets: [mkPet(3577, '光之惩戒·英卡洛斯', [31844, 26032, 31845, 31846, 31847])],
      },
      enemy: {
        user_id: 175085871,
        active_catch_time: 357700,
        active_pet_id: 3577,
        pets: [mkPet(3577, '光之惩戒·英卡洛斯', [31844, 26032, 31845, 31846, 31847])],
      },
    },
    turns,
  };
}

test('sampleDeterminizedWorlds splits worlds 50/50 across challenger 0/1 when unknown, and locks when known', () => {
  const f = {
    monsterId: 3577,
    soul: {mode: 'model', id: 'effectIcon:881'},
    moveIds: [31844, 26032, 31845, 31846, 31847],
    stats: {hp: 881, atk: 400, def: 350, spAtk: 200, spDef: 350, spd: 350},
  };
  const st = createBattle({seed: 42, mode: 'experimental', teams: [[f], [f]], challenger: 0}, ctx.data);
  const [liveView] = createLiveMemory(st);

  // Unknown challenger (Peak Arena default): 4 worlds -> exactly 2 with challenger=0 and 2 with challenger=1
  st.challengerKnown = false;
  const split4 = sampleDeterminizedWorlds(st, liveView, 0, ctx, {
    numWorlds: 4, strictLiveFow: true, stateIsHydrated: true, seed: 100,
  });
  assert.equal(split4.length, 4);
  assert.equal(split4.filter(w => w.sim.challenger === 0).length, 2, 'unknown challenger must split 50% challenger=0');
  assert.equal(split4.filter(w => w.sim.challenger === 1).length, 2, 'unknown challenger must split 50% challenger=1');

  // numWorlds=2 covers BOTH worldlines
  const split2 = sampleDeterminizedWorlds(st, liveView, 0, ctx, {
    numWorlds: 2, strictLiveFow: true, stateIsHydrated: true, seed: 101,
  });
  assert.deepEqual(split2.map(w => w.sim.challenger).sort(), [0, 1], '2 worlds must cover both challenger worldlines');

  // Known challenger: all 4 worlds lock to state.challenger = 1
  st.challenger = 1;
  st.challengerKnown = true;
  const locked = sampleDeterminizedWorlds(st, liveView, 0, ctx, {
    numWorlds: 4, strictLiveFow: true, stateIsHydrated: true, seed: 100,
  });
  assert.ok(locked.every(w => w.sim.challenger === 1), 'known challenger must lock all worlds');
});

test('translateLiveSnapshot marks Peak challenger unknown initially, then locks on both-694 forced-first tiebreak', () => {
  const b0 = makeMinimalBattle([], 0);
  translateLiveSnapshot(b0, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.challengerKnown, false, 'Peak Arena without tiebreak must leave challengerKnown=false');

  // Non-Peak friendly battle (be_challenged=1) locks challengerKnown=true
  const bFriendly = makeMinimalBattle([], 1);
  translateLiveSnapshot(bFriendly, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.challengerKnown, true);
  assert.equal(ctx._lastLive.state.challenger, 1);

  // Peak battle where T1 both cast 无始源光(26032, SE 694) and T2 enemy moves first -> enemy is host(1), player is challenger(0)
  const bTie = makeMinimalBattle([
    {
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 26032, skill_name: '无始源光', damage: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 26032, skill_name: '无始源光', damage: 0},
      ],
      state: {
        player: {pet_id: 3577, hp: 900, max_hp: 900},
        enemy: {pet_id: 3577, hp: 900, max_hp: 900},
      },
    },
    {
      turn: 2,
      actions: [
        {action_type: 'skill', side: 'enemy', skill_id: 31847, skill_name: '光·断罪裁决', damage: 200},
        {action_type: 'skill', side: 'player', skill_id: 31847, skill_name: '光·断罪裁决', damage: 200},
      ],
      state: {
        player: {pet_id: 3577, hp: 700, max_hp: 900},
        enemy: {pet_id: 3577, hp: 700, max_hp: 900},
      },
    },
  ], 0);
  translateLiveSnapshot(bTie, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(ctx._lastLive.state.challengerKnown, true, 'both-694 tiebreak must lock challengerKnown=true');
  assert.equal(ctx._lastLive.state.challenger, 0, 'enemy moving first on both-694 means enemy=host(1), player=challenger(0)');
});
