import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, replayObservedTurn} from '../simulator/engine.mjs';
import {createTranslatorContext, translateLiveSnapshot} from './translate.mjs';
import {sampleDeterminizedWorlds} from './online_search.mjs';

const ctx = createTranslatorContext();

function makeBattleFixture({pPetId, pSkills, ePetId, eSkills, turns, pSpecial = null}) {
  return {
    battle_id: 9901,
    be_challenged: 0,
    players: {
      player: {
        user_id: 1,
        suit: {id: 447, name: '晨曦之星战甲'},
        pets: [{
          pet_id: pPetId,
          level: 100,
          hp: 1100,
          max_hp: 1100,
          catch_time: 1001,
          skills: pSkills.map(id => ({id, pp: 10})),
          ...(pSpecial ? {special: pSpecial} : {}),
        }],
      },
      enemy: {
        user_id: 2,
        suit: {id: 462, name: '影翼裁决'},
        pets: [{
          pet_id: ePetId,
          level: 100,
          hp: 1100,
          max_hp: 1100,
          catch_time: 2001,
          skills: eSkills.map(id => ({id, pp: 10})),
        }],
      },
    },
    events: [{type: 'battle_begin', player_pet: pPetId, enemy_pet: ePetId}],
    turns,
    _live: {trigger: 'turn_end', turn: turns.length},
  };
}

test('Hunyuan 1432 (50% id:821 lock-round) records uncertain event and splits MCTS worlds', () => {
  const battle = makeBattleFixture({
    pPetId: 3788,
    pSkills: [26542],
    ePetId: 3673,
    eSkills: [20001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 26542, damage: 0, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 20001, damage: 0, priority: 0},
      ],
      hp: {
        player: {pet_id: 3788, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3788, hp: 1100, max_hp: 1100, special: {other: {'21': 1000, '24': 1100}}},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
    }],
  });

  translateLiveSnapshot(battle, ctx, {side: 'player', obsMode: 'live'});
  const live = ctx._lastLive;
  const evt = (live.state.uncertainEvents || []).find(e => e.kind === 'hunyuan821' && e.side === 0);
  assert.ok(evt, 'hunyuan821 uncertain event must be recorded when Xin is alive');
  assert.equal(evt.prob, 0.5);
  assert.equal(evt.turns, 1, 'movedFirst 2-turn lock ticks down to 1 remaining turn after round 1');

  const worlds = sampleDeterminizedWorlds(live.state, live.liveView, 0, ctx, {
    numWorlds: 24,
    seed: 12345,
    stateIsHydrated: false,
  });
  const with821 = worlds.filter(w => (w.sim.fighters[0].effects || []).some(e => e.id === 821)).length;
  assert.ok(with821 > 0 && with821 < worlds.length, `expected split worlds for hunyuan821, got ${with821}/${worlds.length}`);
});

test('Soren turnStart 50% atkBlock persists when unattacked and collapses when attacked', () => {
  const unattacked = makeBattleFixture({
    pPetId: 3414,
    pSkills: [20001],
    ePetId: 3673,
    eSkills: [20001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 20001, damage: 0, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 20001, damage: 0, priority: 0},
      ],
      hp: {
        player: {pet_id: 3414, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3414, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
    }],
  });

  translateLiveSnapshot(unattacked, ctx, {side: 'player', obsMode: 'live'});
  const liveUnatk = ctx._lastLive;
  assert.ok(
    (liveUnatk.state.uncertainEvents || []).some(e => e.kind === 'sorenTurnStart' && e.side === 0),
    'sorenTurnStart belief must persist when foe did not land an attack',
  );
  const worlds = sampleDeterminizedWorlds(liveUnatk.state, liveUnatk.liveView, 0, ctx, {
    numWorlds: 24,
    seed: 54321,
    stateIsHydrated: false,
  });
  const withAtkBlock = worlds.filter(w => w.sim.fighters[0].traitState?.['soren:atkBlock']?.l === 1).length;
  assert.ok(withAtkBlock > 0 && withAtkBlock < worlds.length, `expected split worlds for soren atkBlock, got ${withAtkBlock}/${worlds.length}`);

  const attacked = makeBattleFixture({
    pPetId: 3414,
    pSkills: [20001],
    ePetId: 3673,
    eSkills: [30001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 20001, damage: 0, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 30001, damage: 250, priority: 0},
      ],
      hp: {
        player: {pet_id: 3414, hp: 850, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3414, hp: 850, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 1100, max_hp: 1100},
      },
    }],
  });
  translateLiveSnapshot(attacked, ctx, {side: 'player', obsMode: 'live'});
  assert.equal(
    (ctx._lastLive.state.uncertainEvents || []).some(e => e.kind === 'sorenTurnStart'),
    false,
    'sorenTurnStart belief must collapse once an attack lands on Soren',
  );
});

test('Oscar turnStart splits worlds when unobserved and collapses on status skill evidence', () => {
  // 1) Foe used an attack move -> cannot observe whether Oscar rolled blockStatus -> split worlds
  const unobserved = makeBattleFixture({
    pPetId: 3425,
    pSkills: [30001],
    ePetId: 3673,
    eSkills: [30001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 30001, damage: 150, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 30001, damage: 150, priority: 0},
      ],
      hp: {
        player: {pet_id: 3425, hp: 950, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3425, hp: 950, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
    }],
  });
  translateLiveSnapshot(unobserved, ctx, {side: 'player', obsMode: 'live'});
  const liveU = ctx._lastLive;
  assert.ok((liveU.state.uncertainEvents || []).some(e => e.kind === 'oscarBlock' && e.side === 0));
  const worlds = sampleDeterminizedWorlds(liveU.state, liveU.liveView, 0, ctx, {
    numWorlds: 24,
    seed: 7777,
    stateIsHydrated: false,
  });
  const guarCount = worlds.filter(w => w.sim.fighters[0].traitState?.['oscar:guaranteeBlock']?.a === 1).length;
  assert.ok(guarCount > 0 && guarCount < worlds.length, `expected split worlds for oscarBlock, got ${guarCount}/${worlds.length}`);

  // 2) Foe status skill succeeded -> Oscar missed -> collapse to guaranteeBlock.a = 1
  const statusSucceeded = makeBattleFixture({
    pPetId: 3425,
    pSkills: [30001],
    ePetId: 3673,
    eSkills: [20001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 30001, damage: 150, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 20001, damage: 0, priority: 0},
      ],
      hp: {
        player: {pet_id: 3425, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3425, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
    }],
  });
  translateLiveSnapshot(statusSucceeded, ctx, {side: 'player', obsMode: 'live'});
  assert.equal((ctx._lastLive.state.uncertainEvents || []).some(e => e.kind === 'oscarBlock'), false);
  assert.equal(ctx._lastLive.state.fighters[0].traitState?.['oscar:guaranteeBlock']?.a, 1);

  // 3) Foe status skill voided -> Oscar hit blockStatus -> collapse to guaranteeBlock.a = 0
  const statusVoided = makeBattleFixture({
    pPetId: 3425,
    pSkills: [30001],
    ePetId: 3673,
    eSkills: [20001],
    turns: [{
      turn: 1,
      actions: [
        {action_type: 'skill', side: 'player', skill_id: 30001, damage: 150, priority: 0},
        {action_type: 'skill', side: 'enemy', skill_id: 20001, damage: 0, priority: 0, skill_result: [1]},
      ],
      hp: {
        player: {pet_id: 3425, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
      state: {
        player: {pet_id: 3425, hp: 1100, max_hp: 1100},
        enemy: {pet_id: 3673, hp: 950, max_hp: 1100},
      },
    }],
  });
  translateLiveSnapshot(statusVoided, ctx, {side: 'player', obsMode: 'live'});
  assert.equal((ctx._lastLive.state.uncertainEvents || []).some(e => e.kind === 'oscarBlock'), false);
  assert.equal(ctx._lastLive.state.fighters[0].traitState?.['oscar:guaranteeBlock']?.a, 0);
});

test('Observed replay reconciles probabilistic blockStatus charges and Monica status-fallback', () => {
  // 1) Probabilistic blockStatus charge consumption: voided consumes, succeeded preserves
  const mkSim = () => {
    const monicaEntry = ctx.rosterById.get(3711);
    const aishaEntry = ctx.rosterById.get(3673);
    const monicaSoul = monicaEntry.config?.soul ?? {id: monicaEntry.soulId, mode: monicaEntry.soulMode};
    const sim = createBattle({
      teams: [
        [{monsterId: 3711, level: 100, moveIds: monicaEntry.moveIds, soul: monicaSoul}],
        [{monsterId: 3673, level: 100, moveIds: aishaEntry.moveIds}],
      ],
      seed: 1,
      mode: 'experimental',
      skipLimitations: true,
    }, ctx.data);
    sim.fighters[0].effects.push({
      id: 9999, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
      spec: {op: 'blockStatus', actsOn: 'foe', chance: 50, left: 1},
    });
    sim.fighters[0].traitState ??= {};
    sim.fighters[0].traitState['counter:ningjie'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2};
    return sim;
  };

  // Case A: foe status skill was voided -> probabilistic blockStatus charge is consumed
  const simA = mkSim();
  replayObservedTurn(simA, {
    round: 1,
    switches: [],
    skills: [{side: 1, moveId: 20001, failed: true, voided: true, damage: 0}],
    endSnapshots: [
      {hp: simA.fighters[0].hp, maxHp: simA.fighters[0].maxHp, statuses: []},
      {hp: simA.fighters[1].hp, maxHp: simA.fighters[1].maxHp, statuses: []},
    ],
  }, ctx.data);
  assert.equal(simA.fighters[0].effects.some(e => e.id === 9999), false, 'voided status move must consume probabilistic blockStatus charge');

  // Case B: foe status skill succeeded -> probabilistic blockStatus charge is preserved
  const simB = mkSim();
  replayObservedTurn(simB, {
    round: 1,
    switches: [],
    skills: [{side: 1, moveId: 20001, failed: false, voided: false, damage: 0}],
    endSnapshots: [
      {hp: simB.fighters[0].hp, maxHp: simB.fighters[0].maxHp, statuses: []},
      {hp: simB.fighters[1].hp, maxHp: simB.fighters[1].maxHp, statuses: []},
    ],
  }, ctx.data);
  assert.equal(simB.fighters[0].effects.some(e => e.id === 9999), true, 'unblocked status move must preserve probabilistic blockStatus charge');

  // Case C: Monica turnEnd when foe used item (did NOT use skill) + foe observed WITH status 25 -> NO phantom ningjieOptimalType
  const simC = mkSim();
  replayObservedTurn(simC, {
    round: 1,
    switches: [],
    itemSides: [1],
    skills: [],
    endSnapshots: [
      {hp: simC.fighters[0].hp, maxHp: simC.fighters[0].maxHp, statuses: []},
      {hp: simC.fighters[1].hp, maxHp: simC.fighters[1].maxHp, statuses: [{id: 25, turns: 2}]},
    ],
  }, ctx.data);
  assert.equal(simC.fighters[0].effects.some(e => e.spec?.op === 'ningjieOptimalType'), false, 'must NOT grant phantom ningjieOptimalType when foe observed with status 25');

  // Case D: Monica turnEnd when foe used item + foe observed WITHOUT status 25 -> grants ningjieOptimalType
  const simD = mkSim();
  replayObservedTurn(simD, {
    round: 1,
    switches: [],
    itemSides: [1],
    skills: [],
    endSnapshots: [
      {hp: simD.fighters[0].hp, maxHp: simD.fighters[0].maxHp, statuses: []},
      {hp: simD.fighters[1].hp, maxHp: simD.fighters[1].maxHp, statuses: []},
    ],
  }, ctx.data);
  assert.equal(simD.fighters[0].effects.some(e => e.spec?.op === 'ningjieOptimalType'), true, 'must grant ningjieOptimalType when foe observed WITHOUT status 25');
});
