// P0 core engine deterministic bug-fix regression tests:
// 1) 6v6 first-actor KO still advances round deduction / turnEnd / status & timer ticking for surviving units & sideState.
// 2) Single-side item / voluntary switch / wait grants first-strike right (`movedFirst: true`) to the acting side while preserving action order.
// 3) All awakened monsters from `awakendetail.json` apply `NewRace` in both `engine.mjs` and `rl/builds.mjs`.
// 4) `target.lastAttackTakenRound` tracks the round of actual attack HP damage while preserving numeric `lastAttackTaken`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createBattle, stepBattle, cloneBattleState, defaultStats} from './engine.mjs';
import {AWAKEN_RACES, resolveAwakenedMonster, buildPresetStats} from './stat-presets.mjs';
import {loadData, defaultDataRoot} from './data.mjs';
import {buildPeakFighterConfig} from '../rl/builds.mjs';

const BASE = {hp: 1000, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 200};
const mv = (ID, o = {}) => ({
  ID, Name: 'm' + ID, Category: 1, Power: 150, Type: 1, MaxPP: 20,
  Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...o,
});

function makeSyntheticData(moves = null, extraMonsters = []) {
  const ms = moves ?? [
    mv(1, {Power: 150}),
    mv(2, {Category: 4, Power: 0}),
    mv(3, {Power: 40, SideEffect: [986], SideEffectArg: [100]}), // 先出手伤害+100%
    mv(4, {Category: 4, Power: 0, SideEffect: [821], SideEffectArg: [2]}), // 后出手+1回合
    mv(5, {Power: 40, SideEffect: [30], SideEffectArg: []}), // 后出手威力翻倍 (0 args)
    mv(6, {Power: 40, MustHit: 0, Accuracy: 100}), // 非必中普通攻击
    mv(7, {Power: 40, SideEffect: [1527], SideEffectArg: []}), // 后出手必定致命一击 (0 args)
  ];
  const regIds = ms.map(m => m.ID);
  return {
    moves: ms,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [
      ...[901, 902, 903, 904].map(ID => ({
        ID, DefName: 'P' + ID, Type: 1, stats: BASE, regularMoveIds: regIds, fifthMoveIds: [],
      })),
      ...extraMonsters,
    ],
  };
}

// ============================================================================
// P0 #1: 6v6 先手击杀仍推进回合数扣减点与回合末效果/异常计时，同时跳过后手出手与常规战阶结束
// ============================================================================
test('P0 #1: first-actor KO skips second actor & battlePhaseEnd, but still runs turnEnd and ticks surviving unit/team timers', () => {
  const data = makeSyntheticData();
  const teamA = [
    {
      monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300},
      traits: [
        // battlePhaseEnd should be SKIPPED on first-actor KO
        {hook: 'battlePhaseEnd', op: 'stage', target: 'self', stat: 'atk', delta: 2},
        // turnEnd SHOULD run on surviving fighter
        {hook: 'turnEnd', op: 'heal', fraction: 10},
      ],
    },
    {monsterId: 903, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 150}},
  ];
  const teamB = [
    {
      monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100},
      traits: [
        // KO'd unit must NOT trigger turnEnd
        {hook: 'turnEnd', op: 'stage', target: 'self', stat: 'def', delta: 3},
      ],
    },
    {monsterId: 904, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
  ];

  const b0 = createBattle({seed: 7, mode: 'experimental', teams: [teamA, teamB]}, data);
  const a = b0.fighters[0];
  const b = b0.fighters[1];
  a.hp = 500; // room for turnEnd heal (+100)
  b.hp = 1;   // dies on first actor's hit

  // Active timers on surviving A
  a.effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  a.attackImmuneTurns = 2;
  a.mustCritTurns = 2;
  a.statuses.push({id: 3, turns: 2}); // burn (2 -> 1)
  a.traitState = {
    'star:dialGuard': {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0},
    'uranus:bloodPact': {k: 'counter', a: 300, p: 0, l: 0, b: 1, e: 0, n: 3},
    'yueying:biantianji': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2},
    '0/t': {k: 'turns', a: 1, p: 0, l: 2, b: 0, e: 0},
  };

  // Pre-existing team-level timers on sideState (must decrement by 1)
  b0.sideState = [{xinMarkTurns: 2, foeNoDmgStatusTurns: 2}, {}];

  // Dead B has 1-turn 束缚 (id 14) & round effect: must NOT trigger status-end damage/logs after KO
  b.statuses.push({id: 14, turns: 1});
  b.effects.push({id: 44, kind: 'round', turns: 1, hits: null, shield: null, bind: 'self'});

  const b1 = stepBattle(b0, [1, 1], data);
  assert.equal(b1.phase, 'switch');
  assert.deepEqual(b1.pendingSwitch, [false, true]);

  const a1 = b1.fighters[0];
  const b1Dead = b1.fighters[1];
  // Second actor was skipped (PP untouched on B's move 1)
  assert.equal(b1Dead.moves[0].pp, 20, 'KOd second actor must not execute its move');
  // battlePhaseEnd was skipped on first-actor KO
  assert.equal(a1.stages.atk, 0, 'battlePhaseEnd must be skipped on first-actor KO');
  // turnEnd ran on surviving A (+10% maxHp = +100)
  assert.equal(a1.hp, 600, 'turnEnd heal must run on surviving fighter');
  // Round effects, guard timers, statuses, traitState, and sideState timers ALL decremented!
  assert.equal(a1.effects.find(e => e.id === 48)?.turns, 1, 'round effect turns must decrement 2 -> 1');
  assert.equal(a1.attackImmuneTurns, 1, 'attackImmuneTurns must decrement 2 -> 1');
  assert.equal(a1.mustCritTurns, 1, 'mustCritTurns must decrement 2 -> 1');
  assert.equal(a1.statuses.find(s => s.id === 3)?.turns, 1, 'burn turns must decrement 2 -> 1');
  assert.equal(a1.traitState['star:dialGuard'].l, 0, 'star:dialGuard must decrement');
  assert.equal(a1.traitState['star:dialGuard'].a, 0, 'star:dialGuard must deactivate at 0');
  assert.equal(a1.traitState['uranus:bloodPact'].n, 2, 'uranus:bloodPact must decrement 3 -> 2');
  assert.equal(a1.traitState['yueying:biantianji'].n, 1, 'yueying:biantianji must decrement 2 -> 1');
  assert.equal(a1.traitState['0/t'].l, 1, 'trait duration must decrement 2 -> 1');
  assert.equal(b1.sideState[0].xinMarkTurns, 1, 'pre-existing xinMarkTurns must decrement 2 -> 1');
  assert.equal(b1.sideState[0].foeNoDmgStatusTurns, 1, 'pre-existing foeNoDmgStatusTurns must decrement 2 -> 1');
  // KO'd B did not run turnEnd or dead status/effect expiry
  assert.equal(b1Dead.stages.def, 0, 'KOd unit must not trigger turnEnd');
  assert.ok(!b1.events.some(e => e.text.includes('P902 的束缚结束')), 'KOd unit must not trigger status-end effects');
  assert.ok(!b1.events.some(e => e.text.includes('P902 的特攻伤害减半结束')), 'KOd unit must not log dead effect expiry');
});

test('P0 #1b: 沉默 (id 25) skips 1/8 round-end pink damage when opponent is KO (0 HP), while still decrementing duration', () => {
  const data = makeSyntheticData();
  const teamA = [{monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}}, {monsterId: 903, moveIds: [1, 2, 3, 4], stats: BASE}];
  const teamB = [{monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}}, {monsterId: 904, moveIds: [1, 2, 3, 4], stats: BASE}];
  const b0 = createBattle({seed: 9, mode: 'experimental', teams: [teamA, teamB]}, data);
  b0.fighters[0].statuses.push({id: 25, turns: 2}); // 沉默
  b0.fighters[1].hp = 1;

  const b1 = stepBattle(b0, [1, 2], data);
  assert.equal(b1.fighters[0].hp, 1000, '沉默 round-end 1/8 damage must not trigger when foe is at 0 HP');
  assert.equal(b1.fighters[0].statuses.find(s => s.id === 25)?.turns, 1, '沉默 duration must still decrement 2 -> 1');
});

// ============================================================================
// P0 #2: 单方吃药 / 主动换宠 保留先结算顺序，但实际出招方获得先手权 (`movedFirst: true`)
// ============================================================================
test('P0 #2a: single-side item resolves before foe attack, while skill user gets movedFirst=true (and foe effect 52 does not force miss)', () => {
  const data = makeSyntheticData();
  const makeState = (spdA, spdB, traitsB = []) => createBattle({
    seed: 12, mode: 'experimental',
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spdA}},
      {monsterId: 902, moveIds: [3, 4, 5, 6], stats: {...BASE, spd: spdB}, traits: traitsB},
    ],
  }, data);

  // 1) Side 0 (faster) drinks HP potion at 700 HP -> heals to 950 BEFORE Side 1's attack!
  //    Side 1 (slower) uses move 3 (986: +100% dmg if movedFirst).
  const cmpBase = makeState(300, 100);
  const cmpMoveSecond = stepBattle(cloneBattleState(cmpBase), [2, 3], data);
  const dmgWhenSecond = 1000 - cmpMoveSecond.fighters[0].hp;

  const cmpItem = makeState(300, 100);
  cmpItem.fighters[0].hp = 700;
  const afterItem = stepBattle(cmpItem, [{type: 'item', item: 'hp'}, 3], data);
  const texts = afterItem.events.map(e => e.text);
  const healIdx = texts.findIndex(t => t.includes('使用体力药'));
  const atkIdx = texts.findIndex(t => t.includes('使用「m3」'));
  assert.ok(healIdx >= 0 && atkIdx > healIdx, 'item must still resolve before the opponent attack');
  const dmgWhenVsItem = 950 - afterItem.fighters[0].hp;
  assert.ok(dmgWhenVsItem >= Math.floor(dmgWhenSecond * 1.7),
    `skill user vs item must get movedFirst=true (+100% dmg from 986): vsItem=${dmgWhenVsItem}, whenSecond=${dmgWhenSecond}`);

  // 2) Effect 821 (adds +1 turn ONLY if movedFirst === false): vs item -> movedFirst=true -> stays 2 turns (ticks to 1 at turnEnd)
  const s821 = makeState(300, 100);
  const after821 = stepBattle(s821, [{type: 'item', item: 'pp'}, 4], data);
  assert.equal(after821.fighters[1].effects.find(e => e.id === 821)?.turns, 1,
    'effect 821 vs item must get 2 turns (not 3), ticking down to 1 at round end');

  // 3) Effect 30 (doubled power ONLY if movedFirst === false): vs item must NOT double power
  const s30 = makeState(300, 100);
  const s30Second = stepBattle(cloneBattleState(s30), [2, 5], data);
  const s30VsItem = stepBattle(cloneBattleState(s30), [{type: 'item', item: 'pp'}, 5], data);
  const dmg30Second = 1000 - s30Second.fighters[0].hp;
  const dmg30VsItem = 1000 - s30VsItem.fighters[0].hp;
  assert.ok(dmg30Second >= Math.floor(dmg30VsItem * 1.7),
    `effect 30 (late-move 2x) must NOT trigger vs item: vsItem=${dmg30VsItem}, whenSecond=${dmg30Second}`);

  // 4) Effect 1527 (sure crit ONLY if movedFirst === false): vs item must NOT force crit
  const s1527 = createBattle({
    seed: 12, mode: 'experimental',
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [3, 4, 5, 7], stats: {...BASE, spd: 100}},
    ],
  }, data);
  const after1527Second = stepBattle(cloneBattleState(s1527), [2, 7], data);
  const after1527Item = stepBattle(cloneBattleState(s1527), [{type: 'item', item: 'pp'}, 7], data);
  assert.equal(after1527Second.events.some(e => e.crit === true), true, '1527 crits when moving second');
  assert.equal(after1527Item.events.some(e => e.crit === true), false, '1527 must NOT force crit vs item (movedFirst=true)');

  // 5) Effect 52 (foeForceMiss when aura holder moves first): if Side 0 drinks potion, Side 0 is NOT first mover -> Side 1's non-MustHit move 6 must NOT be forced to miss!
  const s52 = makeState(300, 100);
  s52.fighters[0].effects.push({id: 52, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'foeForceMiss'}});
  const after52 = stepBattle(s52, [{type: 'item', item: 'pp'}, 6], data);
  assert.ok(after52.fighters[0].hp < 1000, 'effect 52 on item user must NOT force opponent attack to miss');
});

test('P0 #2b: single-side voluntary switch resolves before attack, while attacker gets movedFirst=true and switched-in defender gets movedFirst=false', () => {
  const data = makeSyntheticData();
  const teamA = [
    {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
    {
      monsterId: 903, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300},
      traits: [
        // Record whether switched-in defender saw movedFirst === false
        {hook: 'turnOrder', if: [{op: 'movedFirst', value: false}], then: [{op: 'stage', target: 'self', stat: 'def', delta: 1}]},
      ],
    },
  ];
  const teamB = [
    {
      monsterId: 902, moveIds: [3, 4, 5, 6], stats: {...BASE, spd: 100},
      traits: [
        {hook: 'afterSkill', if: [{op: 'movedFirst', value: true}], then: [{op: 'stage', target: 'self', stat: 'atk', delta: 2}]},
      ],
    },
    {monsterId: 904, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
  ];

  const b0 = createBattle({seed: 17, mode: 'experimental', teams: [teamA, teamB]}, data);
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, 4], data);

  assert.equal(b1.active[0], 1, 'voluntary switch must resolve');
  assert.equal(b1.fighters[0].stages.def, 1, 'switched-in unit must see movedFirst === false');
  assert.equal(b1.fighters[1].stages.atk, 2, 'skill user against voluntary switch must see movedFirst === true');
  assert.equal(b1.fighters[1].effects.find(e => e.id === 821)?.turns, 1, '821 must get 2 turns (ticked to 1) since attacker movedFirst=true');
});

// ============================================================================
// P0 #3: 全部觉醒精灵 `NewRace` 种族值覆写（engine.mjs + rl/builds.mjs + awakendetail.json）
// ============================================================================
test('P0 #3a: AWAKEN_RACES covers all 28 entries of data/client-decoded/awakendetail.json accurately', () => {
  const root = defaultDataRoot();
  const awakenFile = path.join(root, 'client-decoded', 'awakendetail.json');
  if (!fs.existsSync(awakenFile)) return;
  const tasks = JSON.parse(fs.readFileSync(awakenFile, 'utf8')).data.root.Task;
  assert.equal(tasks.length, Object.keys(AWAKEN_RACES).length, 'AWAKEN_RACES count must match awakendetail.json');
  for (const t of tasks) {
    const a = t.Advances;
    const entry = AWAKEN_RACES[a.MonsterId];
    assert.ok(entry, `missing AWAKEN_RACES entry for ${a.MonsterId}`);
    assert.equal(entry.advEffectId, a.AdvEffect.Id, `advEffectId mismatch for ${a.MonsterId}`);
    const [HP, Atk, Def, SpAtk, SpDef, Spd] = a.Race.NewRace;
    assert.deepEqual(entry.race, {HP, Atk, Def, SpAtk, SpDef, Spd}, `NewRace mismatch for ${a.MonsterId}`);
  }
});

test('P0 #3b: createBattle and rl/builds.mjs apply NewRace for all awakened meta monsters and keep OldRace when unawakened', () => {
  const root = defaultDataRoot();
  if (!fs.existsSync(path.join(root, 'client-decoded', 'monsters.json'))) return;
  const data = loadData({dataRoot: root});
  assert.ok(Array.isArray(data.awakenDetails) && data.awakenDetails.length >= 28, 'loadData must load awakenDetails');

  const cases = [
    {id: 4186, advSoul: 'effectIcon:2028', oldSoul: 'effectIcon:1409', checkKey: 'hp'},    // 199 vs 175 HP
    {id: 3516, advSoul: 'effectIcon:1985', oldSoul: 'effectIcon:828',  checkKey: 'def'},   // 141 vs 112 Def
    {id: 3432, advSoul: 'effectIcon:2150', oldSoul: 'effectIcon:748',  checkKey: 'hp'},    // 180 vs 157 HP
    {id: 3711, advSoul: 'effectIcon:2072', oldSoul: 'effectIcon:987',  checkKey: 'spAtk'}, // 165 vs 135 SpAtk
    {id: 3311, advSoul: 'effectIcon:638',  oldSoul: null,              checkKey: 'atk'},   // 160 vs 136 Atk
    {id: 3524, advSoul: 'effectIcon:2005', oldSoul: 'effectIcon:832',  checkKey: 'hp'},    // 183 vs 158 HP
    {id: 3740, advSoul: 'effectIcon:1932', oldSoul: 'effectIcon:1014', checkKey: 'spAtk'}, // 153 vs 136 SpAtk
  ];

  const dummyFoe = data.monsters.find(m => m.ID === 3056);
  const foeMoves = [19366, 24779, 24780, 19368];

  for (const c of cases) {
    const mon = data.monsters.find(m => m.ID === c.id);
    assert.ok(mon, `monster ${c.id} must exist`);
    const learn = (mon.LearnableMoves?.Move || []).map(x => x.ID).filter(Boolean);
    const moveIds = learn.slice(0, 4);

    // 1) Engine path: awakened via soulId
    const bAdv = createBattle({
      seed: 1, mode: 'experimental', skipLimitations: true,
      fighters: [
        {monsterId: c.id, moveIds, soul: {mode: 'model', id: c.advSoul}},
        {monsterId: dummyFoe.ID, moveIds: foeMoves, soul: {mode: 'off'}},
      ],
    }, data);
    // Engine path: unawakened (explicit isAdv: 0)
    const bOld = createBattle({
      seed: 1, mode: 'experimental', skipLimitations: true,
      fighters: [
        {monsterId: c.id, moveIds, isAdv: 0, soul: {mode: 'off'}},
        {monsterId: dummyFoe.ID, moveIds: foeMoves, soul: {mode: 'off'}},
      ],
    }, data);

    const expectedAdv = defaultStats(resolveAwakenedMonster(mon, {soulId: c.advSoul, awakenDetails: data.awakenDetails}));
    const expectedOld = defaultStats(mon);
    assert.ok(expectedAdv[c.checkKey] > expectedOld[c.checkKey], `${c.id} NewRace ${c.checkKey} must exceed OldRace`);
    assert.equal(bAdv.fighters[0].stats[c.checkKey], expectedAdv[c.checkKey], `engine awakened ${c.id} ${c.checkKey}`);
    assert.equal(bOld.fighters[0].stats[c.checkKey], expectedOld[c.checkKey], `engine unawakened ${c.id} ${c.checkKey}`);

    // 2) Unawakened soulId (when distinct) keeps OldRace
    if (c.oldSoul) {
      const oldResolved = resolveAwakenedMonster(mon, {soulId: c.oldSoul, awakenDetails: data.awakenDetails});
      assert.equal(oldResolved.HP, mon.HP, `${c.id} unawakened soul ${c.oldSoul} must keep OldRace`);
    }

    // 3) rl/builds.mjs path uses NewRace too
    const built = buildPeakFighterConfig({id: c.id, soulId: c.advSoul, soulMode: 'model', moveIds}, mon, {
      suit: null, goggles: null, title: null, archetype: 'atk_hp',
    });
    const builtOld = buildPeakFighterConfig({id: c.id, soulId: c.advSoul, soulMode: 'model', moveIds, isAdv: 0}, mon, {
      suit: null, goggles: null, title: null, archetype: 'atk_hp',
    });
    assert.ok(built.stats[c.checkKey] > builtOld.stats[c.checkKey],
      `rl/builds.mjs must compute NewRace stats for ${c.id} (${built.stats[c.checkKey]} > ${builtOld.stats[c.checkKey]})`);
  }
});

test('P0 #3c: resolveAwakenedMonster honors custom data.awakenDetails entries beyond built-in table', () => {
  const customMon = {ID: 4999, DefName: 'FutureMon', HP: 150, Atk: 120, Def: 100, SpAtk: 70, SpDef: 100, Spd: 120};
  const customAwaken = [{
    Advances: {
      MonsterId: 4999,
      AdvEffect: {Id: 9999},
      Race: {NewRace: [200, 160, 130, 80, 130, 150], OldRace: [150, 120, 100, 70, 100, 120]},
    },
  }];
  const resolved = resolveAwakenedMonster(customMon, {soulId: 'effectIcon:9999', awakenDetails: customAwaken});
  assert.equal(resolved.HP, 200);
  assert.equal(resolved.Atk, 160);
  assert.equal(resolved.Spd, 150);
  assert.equal(buildPresetStats(resolved, {mode: 'plain'}).hp, 541);
});

// ============================================================================
// P0 #4: target.lastAttackTakenRound 回合记录字段（保留 numeric lastAttackTaken）
// ============================================================================
test('P0 #4: target.lastAttackTakenRound tracks attack-damage round, survives clone, ignores 0-dealt hits, and resets on switch-out', () => {
  const data = makeSyntheticData();
  const teamA = [
    {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
    {monsterId: 903, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 200}},
  ];
  const teamB = [
    {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
    {monsterId: 904, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
  ];

  const b0 = createBattle({seed: 33, mode: 'experimental', teams: [teamA, teamB]}, data);
  assert.equal(b0.fighters[0].lastAttackTakenRound, null);
  assert.equal(b0.fighters[1].lastAttackTakenRound, null);
  assert.equal(b0.fighters[1].lastAttackTaken, undefined);

  // Round 1: A hits B for > 0 red attack damage -> lastAttackTaken is numeric, lastAttackTakenRound === 1
  const b1 = stepBattle(b0, [1, 2], data);
  const dealt1 = 1000 - b1.fighters[1].hp;
  assert.ok(dealt1 > 0);
  assert.equal(b1.fighters[1].lastAttackTaken, dealt1, 'numeric lastAttackTaken semantics preserved');
  assert.equal(b1.fighters[1].lastAttackTakenRound, 1, 'lastAttackTakenRound set to round 1');

  // Clone preserves both fields
  const cloned = cloneBattleState(b1);
  assert.equal(cloned.fighters[1].lastAttackTaken, dealt1);
  assert.equal(cloned.fighters[1].lastAttackTakenRound, 1);

  // Round 2: A uses status move -> B takes no attack damage, lastAttackTakenRound stays 1 (!== 2)
  const b2 = stepBattle(b1, [2, 2], data);
  assert.equal(b2.round, 2);
  assert.equal(b2.fighters[1].lastAttackTakenRound, 1, 'no attack hit in round 2 keeps lastAttackTakenRound at 1');

  // Round 3: B has huge shield that absorbs 100% of A's attack (dealt === 0) -> lastAttackTakenRound does NOT become 3
  b2.fighters[1].shield = 5000;
  const b3 = stepBattle(b2, [1, 2], data);
  assert.equal(b3.round, 3);
  assert.equal(b3.fighters[1].lastAttackTakenRound, 1, 'fully shield-absorbed attack (dealt=0) does not mark round 3');

  // Round 4: B voluntarily switches out -> switched-out B resets lastAttackTaken and lastAttackTakenRound
  const b4 = stepBattle(b3, [2, {type: 'switch', slot: 1}], data);
  assert.equal(b4.teams[1][0].lastAttackTaken, undefined, 'switch-out clears lastAttackTaken');
  assert.equal(b4.teams[1][0].lastAttackTakenRound, null, 'switch-out resets lastAttackTakenRound to null');
});
