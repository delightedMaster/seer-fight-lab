import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {
  createBattle, stepBattle, cloneBattleState,
  isTeamBattle, isSwitchBlocked, legalSwitchSlots, forceExpelFoe,
} from '../../engine.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';

const {data, roster} = loadReadyRoster();
const byId = new Map(roster.map(r => [r.id, r]));

function makeCfg(id, extra = {}) {
  return {...structuredClone(byId.get(id).config), ...extra};
}

test('createBattle supports 6v6 teams, preserves active fighter reference identity across clone, and syncs teamAlive/teamDead', () => {
  const teamA = [3524, 3432, 3673, 3586, 3311, 3056].map(id => makeCfg(id)); // Lead: 乔列尼德 (3524)
  const teamB = [3896, 3432, 3673, 3586, 3311, 3056].map(id => makeCfg(id)); // Lead: 伽玛星魂 (3896)
  const battle = createBattle({seed: 42, mode: 'experimental', teams: [teamA, teamB]}, data);

  assert.equal(isTeamBattle(battle), true);
  assert.equal(battle.teams[0].length, 6);
  assert.equal(battle.teams[1].length, 6);
  assert.deepEqual(battle.active, [0, 0]);
  assert.equal(battle.phase, 'battle');
  assert.deepEqual(battle.pendingSwitch, [false, false]);
  assert.equal(battle.maxRounds, 49);

  // Reference identity invariant: fighters[s] === teams[s][active[s]]
  assert.equal(battle.fighters[0], battle.teams[0][0]);
  assert.equal(battle.fighters[1], battle.teams[1][0]);

  // 乔列尼德 lead sees 6 alive, 0 dead -> 600 entry shield + 3 mustCrit hits!
  assert.equal(battle.fighters[0].teamAlive, 6);
  assert.equal(battle.fighters[0].teamDead, 0);
  assert.equal(battle.fighters[0].shield, 600);
  assert.equal(battle.fighters[0].mustCritHits, 3);

  // Clone preserves reference identity without leaking mutation to source
  const copy = cloneBattleState(battle);
  assert.equal(copy.fighters[0], copy.teams[0][0]);
  assert.notEqual(copy.fighters[0], battle.fighters[0]);
  copy.fighters[0].hp = 123;
  assert.equal(copy.teams[0][0].hp, 123);
  assert.notEqual(battle.fighters[0].hp, 123);

  // Legal voluntary switches: slots 1..5
  assert.deepEqual(legalSwitchSlots(battle, 0), [1, 2, 3, 4, 5]);
});

test('voluntary switch resolves before opponent attack, clears stages/statuses, keeps HP/PP, and fires onEntry + Aishala turnStart', () => {
  const teamA = [makeCfg(3056), makeCfg(3673)]; // 圣甲·盖亚 -> 切 艾夏拉
  const teamB = [{...makeCfg(3432), resistance: null}, makeCfg(3896)]; // 柯尔霍德 (disable sleep resist for deterministic turnStart check)
  let state = createBattle({seed: 7, mode: 'experimental', teams: [teamA, teamB]}, data);

  // Buff A's lead & inflict burn, buff B's lead so switching in 艾夏拉 should clear B's buffs & sleep B!
  state.fighters[0].stages.atk = 3;
  state.fighters[0].statuses.push({id: 2, turns: 3});
  state.fighters[0].hp = 400;
  state.fighters[0].moves[0].pp = 2;
  state.fighters[1].stages.spAtk = 2;

  const foeMove = state.fighters[1].moves[0].id;
  const next = stepBattle(state, [{type: 'switch', slot: 1}, foeMove], data);

  assert.equal(next.round, 1);
  assert.equal(next.active[0], 1);
  assert.equal(next.fighters[0], next.teams[0][1]);
  assert.equal(next.fighters[0].monsterId, 3673); // 艾夏拉 entered

  // Switched-out 圣甲·盖亚: stages & statuses cleared, HP & PP preserved!
  const benchedGaia = next.teams[0][0];
  assert.equal(benchedGaia.stages.atk, 0);
  assert.equal(benchedGaia.statuses.length, 0);
  assert.equal(benchedGaia.hp, 400);
  assert.equal(benchedGaia.moves[0].pp, 2);

  // 艾夏拉's turnStart fired after switch-in, clearing B's spAtk buff and sleeping B (blocking B's move)!
  assert.equal(next.fighters[1].stages.spAtk, 0);
  assert.ok(next.events.some(e => e.text.includes('睡眠')), 'foe should be put to sleep by switched-in Aishala');
  assert.ok(next.events.some(e => e.text.includes('无法出招')), 'sleep should stop foe attack on switch-in turn');
});

test('switchBlock prevents voluntary switching while allowing forced switch on KO', () => {
  const teamA = [makeCfg(3896), makeCfg(3432)]; // 伽玛星魂 + 柯尔霍德
  const teamB = [makeCfg(3056), makeCfg(3673)];
  let state = createBattle({seed: 19, mode: 'experimental', teams: [teamA, teamB]}, data);

  // Apply switchBlock aura (effect 2332) to side 0
  state.fighters[0].effects.push({
    id: 2332, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
    spec: {op: 'switchBlock'},
  });
  assert.equal(isSwitchBlocked(state.fighters[0]), true);
  assert.deepEqual(legalSwitchSlots(state, 0), []);
  assert.deepEqual(legalSwitchSlots(state, 0, {forced: true}), [1]);

  // Voluntary switch must throw
  assert.throws(
    () => stepBattle(state, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data),
    /无法主动切换/,
  );

  // Forced replacement on KO must still work even if switchBlock was on the fainted pet
  state.fighters[0].hp = 1;
  state.fighters[0].statuses = []; // no overclock endure
  const killMove = state.fighters[1].moves.find(m => data.moves.find(d => d.ID === m.id)?.Power > 100).id;
  const afterKo = stepBattle(state, [{type: 'item', item: 'pp'}, killMove], data);
  assert.equal(afterKo.result, null);
  assert.equal(afterKo.phase, 'switch');
  assert.deepEqual(afterKo.pendingSwitch, [true, false]);

  const roundBefore = afterKo.round;
  const afterReplace = stepBattle(afterKo, [{type: 'switch', slot: 1}, null], data);
  assert.equal(afterReplace.round, roundBefore, 'forced replacement should not advance round counter');
  assert.equal(afterReplace.phase, 'battle');
  assert.deepEqual(afterReplace.pendingSwitch, [false, false]);
  assert.equal(afterReplace.active[0], 1);
  assert.equal(afterReplace.fighters[0].monsterId, 3432);
  assert.equal(afterReplace.fighters[0].teamAlive, 1);
  assert.equal(afterReplace.fighters[0].teamDead, 1);
});

test('瘫痪 (17) and 凝滞 (38) block voluntary switching while allowing forced switch on KO', async () => {
  const {getLegalActionMask} = await import('../../../rl/encoder.mjs');
  for (const [statusId, name] of [[17, '瘫痪'], [38, '凝滞']]) {
    const teamA = [makeCfg(3788), makeCfg(4766)]; // 混元天尊 + 灭战神决·盖亚
    const teamB = [makeCfg(4946), makeCfg(3740)]; // 万霆神律·雷伊 + 怒涛·沧岚
    const state = createBattle({seed: 42, mode: 'experimental', teams: [teamA, teamB]}, data);

    state.fighters[0].statuses = [{id: statusId, turns: 2}];
    assert.equal(isSwitchBlocked(state.fighters[0], state), true, `${name} must block voluntary switch`);
    assert.deepEqual(legalSwitchSlots(state, 0), [], `${name} must yield no voluntary switch slots`);
    assert.deepEqual(legalSwitchSlots(state, 0, {forced: true}), [1], `${name} must still allow forced replacement`);

    const mask = getLegalActionMask(state, 0, 2);
    assert.equal(mask[7], false, `${name} must mask out slot 0 switch`);
    assert.equal(mask[8], false, `${name} must mask out slot 1 voluntary switch`);

    assert.throws(
      () => stepBattle(state, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data),
      /无法主动切换/,
      `${name} voluntary switch must throw`,
    );

    // Forced replacement on KO must still be legal and unmasked
    state.fighters[0].hp = 0;
    state.phase = 'switch';
    state.pendingSwitch = [true, false];
    const forcedMask = getLegalActionMask(state, 0, 2);
    assert.equal(forcedMask[8], true, `${name} must unmask slot 1 on forced switch after KO`);
  }
});

test('KO triggers forced replacement, rebirth prevents switch phase, and last-member KO ends battle with winner', () => {
  // 圣光灵神 (3311) has 1x rebirth; 艾夏拉 (3673) has death punish
  const teamA = [makeCfg(3311), makeCfg(3524)]; // Lead: 圣光灵神, Bench: 乔列尼德
  const teamB = [makeCfg(3673), makeCfg(3056)]; // Lead: 艾夏拉, Bench: 圣甲·盖亚
  let state = createBattle({seed: 99, mode: 'experimental', teams: [teamA, teamB]}, data);

  // 1. KO 圣光灵神 once -> should revive at full HP, staying in battle phase!
  state.fighters[0].hp = 1;
  const bAtk = state.fighters[1].moves.find(m => data.moves.find(d => d.ID === m.id)?.Power >= 120).id;
  const afterFirstKill = stepBattle(state, [{type: 'item', item: 'pp'}, bAtk], data);
  assert.equal(afterFirstKill.phase, 'battle');
  assert.equal(afterFirstKill.active[0], 0);
  assert.ok(afterFirstKill.fighters[0].hp > 0, 'Lingshen should revive on first lethal hit');

  // 2. Now KO 艾夏拉 (B's lead) while A has status immunity + buffs -> Aishala onKo clears A's buffs, B enters forced switch phase
  afterFirstKill.fighters[0].effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  afterFirstKill.fighters[0].stages.spAtk = 2;
  afterFirstKill.fighters[1].hp = 1;
  const aAtk = afterFirstKill.fighters[0].moves.find(m => data.moves.find(d => d.ID === m.id)?.Power >= 120 && data.moves.find(d => d.ID === m.id)?.MustHit)?.id
    ?? afterFirstKill.fighters[0].moves.find(m => data.moves.find(d => d.ID === m.id)?.Power >= 120).id;
  const afterAishalaKo = stepBattle(afterFirstKill, [aAtk, {type: 'item', item: 'pp'}], data);
  assert.equal(afterAishalaKo.result, null);
  assert.equal(afterAishalaKo.phase, 'switch');
  assert.deepEqual(afterAishalaKo.pendingSwitch, [false, true]);
  assert.equal(afterAishalaKo.fighters[0].stages.spAtk, 0, 'Aishala onKo should clear foe statUp before replacement');

  // 3. B sends in 圣甲·盖亚 (slot 1), then A KOs B's last pet -> A wins!
  const bReplaced = stepBattle(afterAishalaKo, [null, {type: 'switch', slot: 1}], data);
  assert.equal(bReplaced.phase, 'battle');
  assert.equal(bReplaced.active[1], 1);
  assert.equal(bReplaced.fighters[1].teamAlive, 1);
  assert.equal(bReplaced.fighters[1].teamDead, 1);

  // Set B's last monster to 1 HP and clear A's sleep so A finishes the match cleanly
  bReplaced.fighters[0].statuses = [];
  bReplaced.fighters[1].hp = 1;
  // Disable Gaia death reflect by dropping HP without skill damage or letting A survive
  bReplaced.fighters[0].hp = bReplaced.fighters[0].maxHp;
  const finalState = stepBattle(bReplaced, [aAtk, {type: 'item', item: 'pp'}], data);
  assert.equal(finalState.result, 'A');
  assert.equal(finalState.phase, 'battle');
});

test('multi-pet round limit decides winner by surviving pet count and draws only when tied', () => {
  const makePair = () => createBattle(
    {
      seed: 101,
      mode: 'experimental',
      maxRounds: 2,
      teams: [
        [makeCfg(3524), makeCfg(3432), makeCfg(3673)],
        [makeCfg(3896), makeCfg(3056), makeCfg(3311)],
      ],
    },
    data,
  );

  // Case 1: A has more surviving pets (3 vs 2) at round limit -> A wins
  let sA = makePair();
  sA.teams[1][2].hp = 0;
  sA = stepBattle(sA, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(sA.result, null);
  sA = stepBattle(sA, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(sA.round, 2);
  assert.equal(sA.result, 'A');

  // Case 2: B has more surviving pets (2 vs 3) at round limit -> B wins
  let sB = makePair();
  sB.teams[0][2].hp = 0;
  sB = stepBattle(sB, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  sB = stepBattle(sB, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(sB.round, 2);
  assert.equal(sB.result, 'B');

  // Case 3: Equal surviving pets (2 vs 2) even with unequal total HP -> draw
  let sDraw = makePair();
  sDraw.teams[0][2].hp = 0;
  sDraw.teams[1][2].hp = 0;
  sDraw.teams[0][1].hp = 100;
  sDraw = stepBattle(sDraw, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  sDraw = stepBattle(sDraw, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(sDraw.round, 2);
  assert.equal(sDraw.result, 'draw');
});

test('duelOnly keeps 6-slot team synergies but fields only the leads: no switching, no forced replacement, round limit draws', () => {
  const makeDuel = extra => createBattle({
    seed: 7,
    mode: 'experimental',
    duelOnly: true,
    teams: [
      [3524, 3432, 3673, 3586, 3311, 3056].map(id => makeCfg(id)),
      [3896, 3432, 3673, 3586, 3311, 3056].map(id => makeCfg(id)),
    ],
    ...extra,
  }, data);

  const battle = makeDuel();
  assert.equal(battle.duelOnly, true);
  assert.equal(battle.maxRounds, 10);
  assert.equal(isTeamBattle(battle), false);
  assert.equal(battle.teams[0].length, 6);
  assert.equal(battle.teams[1].length, 6);
  assert.equal(battle.fighters[0], battle.teams[0][0]);
  assert.equal(battle.fighters[0].teamAlive, 6);
  assert.deepEqual(legalSwitchSlots(battle, 0), []);
  assert.equal(forceExpelFoe(battle, 1, () => {}), false);
  assert.equal(cloneBattleState(battle).duelOnly, true);
  assert.throws(() => stepBattle(battle, [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data), /单挑模式/);

  // Lead KO ends the duel even while five bench members remain alive; no switch phase is entered.
  const koed = cloneBattleState(battle);
  koed.fighters[1].hp = 0;
  const afterKo = stepBattle(koed, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(afterKo.result, 'A');
  assert.equal(afterKo.phase, 'battle');
  assert.deepEqual(afterKo.pendingSwitch, [false, false]);
  assert.equal(afterKo.teams[1].filter(f => f.hp > 0).length, 5);

  // Round limit is decided by the two leads (both alive at cap => draw), not by bench counts.
  let timed = makeDuel({maxRounds: 2});
  timed = stepBattle(timed, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  timed = stepBattle(timed, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(timed.round, 2);
  assert.equal(timed.result, 'draw');
});
