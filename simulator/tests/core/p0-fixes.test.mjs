// Consolidated test suite: p0-engine-fixes.test.mjs, p0-traits-fixes.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createBattle, stepBattle, cloneBattleState, defaultStats, effectiveness, applyPinkDamage, clearRoundEffects} from '../../engine.mjs';
import {AWAKEN_RACES, resolveAwakenedMonster, buildPresetStats} from '../../stat-presets.mjs';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {buildPeakFighterConfig} from '../../../rl/builds.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {applyStatus, addWeaknessLayer, hasStatusImmunity, STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, tickStatusDurations, setStatusAttemptObserver} from '../../statuses.mjs';
import {keerhuode3432} from '../../spirits/3432-keerhuode.mjs';
import {longyanIgnoresShield} from '../../spirits/4712-longyan.mjs';
import {hasComputeLimit} from '../../spirits/4797-ds001.mjs';
import {dihuangRole} from '../../spirits/4950-dihuangzhirong.mjs';
import {hasDs001ResonanceMatch, isDs001ComputeLimited, effectiveCharacteristicChance} from '../../equipment/characteristics.mjs';

describe('p0-engine-fixes', () => {
// P0 core engine deterministic bug-fix regression tests:
// 1) 6v6 first-actor KO still advances round deduction / turnEnd / status & timer ticking for surviving units & sideState.
// 2) Single-side item / voluntary switch / wait grants first-strike right (`movedFirst: true`) to the acting side while preserving action order.
// 3) All awakened monsters from `awakendetail.json` apply `NewRace` in both `engine.mjs` and `rl/builds.mjs`.
// 4) `target.lastAttackTakenRound` tracks the round of actual attack HP damage while preserving numeric `lastAttackTaken`.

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

// ============================================================================
// P0 #5: 粉伤管线顺序（抗性 → 免疫 → 免减 → 增粉 → 锁粉 → 护罩）
// ============================================================================
test('P0 #5a: pink damage pipeline applies resistance and reductions BEFORE amp and barrier absorption', () => {
  const data = makeSyntheticData([
    mv(1, {Power: 150}),
    mv(2, {Category: 4, Power: 0}),
    // 1066 / 571 delayedFixedBomb or plain fixed damage via 63 (if available) -> use delayedFixedBomb directly via effects!
    mv(3, {Category: 4, Power: 0}),
    mv(4, {Category: 4, Power: 0}),
  ]);

  // Case 1: 300 fixed damage vs barrier=100 + fixedPct=35%
  // Official: 300 -> resist 35% = 195 -> barrier 100 -> 95 HP lost (old bug: 300-100=200 -> 130 HP lost!)
  const b300 = createBattle({
    seed: 101,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}, resistance: {fixedPct: 35, percentPct: 35, critPct: 35}},
    ],
  }, data);
  b300.fighters[1].barrier = 100;
  b300.fighters[1].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 300, sourceSide: 0}});
  const r300 = stepBattle(b300, [2, 2], data);
  assert.equal(1000 - r300.fighters[1].hp, 95, '300 固伤经 35% 抗性(=195)再扣 100 护罩应实扣 95 体力');
  assert.equal(r300.fighters[1].barrier, 0, '100 护罩应被全额消耗');

  // Case 2: 150 fixed damage vs barrier=100 + fixedPct=35%
  // Official: 150 -> resist 35% = 97 -> barrier 100 absorbs 97 -> 0 HP lost, barrier left = 3!
  const b150 = createBattle({
    seed: 102,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}, resistance: {fixedPct: 35, percentPct: 35, critPct: 35}},
    ],
  }, data);
  b150.fighters[1].barrier = 100;
  b150.fighters[1].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 150, sourceSide: 0}});
  const r150 = stepBattle(b150, [2, 2], data);
  assert.equal(r150.fighters[1].hp, 1000, '150 固伤经 35% 抗性(=97)应被 100 护罩完全挡下，体力不变');
  assert.equal(r150.fighters[1].barrier, 3, '护罩应剩余 100 - 97 = 3 点');

  // Case 3: AMP (pinkOutgoingAmp +50% / 星哲 +30%) runs AFTER resistance & reductions, BEFORE barrier!
  // 200 fixed -> 35% resist = 130 -> yingyi 25% = floor(130*75/100)=97 -> +50% pinkOutgoingAmp = floor(97*150/100)=145 -> barrier 100 -> 45 HP lost
  const bAmp = createBattle({
    seed: 103,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}, resistance: {fixedPct: 35, percentPct: 35, critPct: 35}},
    ],
  }, data);
  bAmp.fighters[0].effects.push({id: 1469, kind: 'turn', turns: 2, spec: {op: 'pinkOutgoingAmp', pct: 50}});
  bAmp.fighters[1].barrier = 100;
  bAmp.fighters[1].traitState = {'yingyi:pinkReduce': {k: 'mark', a: 1, b: 1, n: 25}};
  bAmp.fighters[1].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 200, sourceSide: 0}});
  const rAmp = stepBattle(bAmp, [2, 2], data);
  assert.equal(1000 - rAmp.fighters[1].hp, 45, '200 -> 抗性35%(130) -> 影翼25%(97) -> 增粉50%(145) -> 护罩100 -> 掉血45');
  assert.equal(rAmp.fighters[1].barrier, 0);

  // Case 4: Standalone applyPinkDamage with channel respects resist-before-barrier
  const standalone = {name: 'T', barrier: 100, effects: [], resistance: {fixedPct: 35}};
  assert.equal(applyPinkDamage(standalone, 300, () => {}, {channel: 'fixed'}), 95);
  assert.equal(standalone.barrier, 0);
});

// ============================================================================
// P0 #6: 异常抗性触发后赋予「抵抗异常」(id: 39, client 21, tab: 3) 2回合附属类异常
// ============================================================================
test('P0 #6: status resistance proc inflicts 抵抗异常 (id 39, client 21, tab 3) without status immunity, survives clearRoundEffects, ticks via tickStatusDurations, resets on switch, and interacts with 4004/3432', () => {
  // 0) Client status mapping & STATUS_DEFS metadata
  assert.equal(CLIENT_STATUS_NAMES[21], '抵抗异常');
  assert.equal(engineStatusFromClient(21), 39);
  assert.equal(STATUS_DEFS[39]?.name, '抵抗异常');
  assert.equal(STATUS_DEFS[39]?.tab, 3);
  assert.equal(STATUS_DEFS[39]?.control, false);

  const data = makeSyntheticData([
    mv(1, {Power: 150}),
    mv(2, {Category: 4, Power: 0}),
    mv(3, {Category: 4, Power: 0, SideEffect: [2548], SideEffectArg: [100, 100]}), // 4004 解除双方异常+真伤/非异常吸血
    mv(4, {Category: 4, Power: 0}),
  ]);
  const teamA = [
    {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}, resistance: {primary: 8, primaryPct: 100, secondary: 7, secondaryPct: 0, otherPct: 0}},
    {monsterId: 903, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 200}},
  ];
  const teamB = [
    {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
    {monsterId: 904, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
  ];
  const b0 = createBattle({seed: 201, mode: 'experimental', teams: [teamA, teamB]}, data);
  const fA = b0.fighters[0];
  const fB = b0.fighters[1];
  assert.equal(hasStatusImmunity(fA), false);

  // 1) Resisting primary status (睡眠 id=8, even with explicit 3 turns) inserts deduplicated {id: 39, turns: 2}
  //    and MUST NOT fire statusAttemptObserver (so 天堂极龙兽 does not trigger on 抵抗异常)
  const observedAttempts = [];
  setStatusAttemptObserver((victim, stId, applied) => observedAttempts.push({victim, stId, applied}));
  try {
    const logs = [];
    const res1 = applyStatus(fA, 8, 3, msg => logs.push(msg), fB, false, () => 0.1);
    assert.equal(res1, false, '100% 睡眠抗性应拦截睡眠');
    assert.deepEqual(fA.statuses, [{id: 39, turns: 2}], '抗性触发应直接进入 2 回合抵抗异常 (id 39)');
    assert.equal(hasStatusImmunity(fA), false, '抵抗异常 (id 39) 不应赋予异常免疫');
    assert.equal(observedAttempts.length, 0, '进入抵抗异常不得触发 statusAttemptObserver');
    assert.ok(logs.some(l => l.includes('免疫了睡眠并进入 2 回合抵抗异常')));

    // Re-triggering resistance refreshes deduplicated {id: 39, turns: 2}
    fA.statuses[0].turns = 1;
    const res1b = applyStatus(fA, 8, 2, () => {}, fB, false, () => 0.1);
    assert.equal(res1b, false);
    assert.deepEqual(fA.statuses, [{id: 39, turns: 2}], '再次触发抗性应去重刷新为 2 回合抵抗异常');
  } finally {
    setStatusAttemptObserver(null);
  }

  // 2) While 抵抗异常 (id 39) is active, a different status with 0% resistance (害怕 id=7) STILL lands!
  const res2 = applyStatus(fA, 7, 2, () => {}, fB, false, () => 0.99);
  assert.equal(res2, true, '抵抗异常不提供全异常免疫，0% 抗性的害怕应正常命中');
  fA.statuses = fA.statuses.filter(s => s.id === 39);

  // 3) clearRoundEffects (断回合) must NOT clear 抵抗异常 (id 39)
  fA.effects.push({id: 48, kind: 'round', turns: 3});
  clearRoundEffects(fA, () => {});
  assert.deepEqual(fA.statuses, [{id: 39, turns: 2}], '断回合不得清除抵抗异常');
  assert.equal(hasStatusImmunity(fA), false);

  // 4) tickStatusDurations decrements 抵抗异常 (2 -> 1 -> 0)
  const tickCtx = {damage: () => 0, random: () => 0.5, log: () => {}};
  tickStatusDurations([fA], tickCtx);
  assert.deepEqual(fA.statuses, [{id: 39, turns: 1}]);
  tickStatusDurations([fA], tickCtx);
  assert.deepEqual(fA.statuses, []);

  // 5) Switch-out clears 抵抗异常
  applyStatus(fA, 8, 2, () => {}, fB, false, () => 0.1);
  assert.deepEqual(fA.statuses, [{id: 39, turns: 2}]);
  const bSw = stepBattle(b0, [{type: 'switch', slot: 1}, 2], data);
  assert.deepEqual(bSw.teams[0][0].statuses, [], '主动下场应清除抵抗异常');

  // 6) 英雄之诫 (wuji:heroPrecept) resists without granting 抵抗异常
  const fHero = {name: 'Hero', statuses: [], effects: [], resistance: {primary: 8, primaryPct: 55, otherPct: 0}, traitState: {'wuji:heroPrecept': {a: 1}}};
  const rHero = applyStatus(fHero, 8, 2, () => {}, fB, false, () => 0.1);
  assert.equal(rHero, false);
  assert.deepEqual(fHero.statuses, [], '英雄之诫触发抗性不应进入抵抗异常');

  // 7) addWeaknessLayer resistance proc also grants deduplicated {id: 39, turns: 2}
  const fWeak = {name: 'WeakT', statuses: [{id: 39, turns: 1}], effects: [], resistance: {primary: 11, primaryPct: 100, otherPct: 0}};
  const weakLogs = [];
  assert.equal(addWeaknessLayer(fWeak, msg => weakLogs.push(msg), fB, false, () => 0.1), false);
  assert.deepEqual(fWeak.statuses, [{id: 39, turns: 2}], '抵抗衰弱应进入/刷新 2 回合抵抗异常');
  assert.ok(weakLogs.some(l => l.includes('免疫了衰弱并进入 2 回合抵抗异常')));

  // 8) 4004 (SE 2548) recognizes 抵抗异常 as an abnormal status: clears it, deals true damage, does NOT trigger non-abnormal drain
  const b4004 = createBattle({
    seed: 202, mode: 'experimental',
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, def: 200, spDef: 200, spd: 100}},
    ],
  }, data);
  b4004.fighters[0].hp = 500;
  b4004.fighters[1].statuses = [{id: 39, turns: 2}];
  const after4004 = stepBattle(b4004, [3, 2], data);
  assert.equal(after4004.fighters[1].statuses.some(s => s.id === 39), false, '4004 SE 2548 应解除对手的抵抗异常');
  assert.equal(after4004.fighters[1].hp, 1000 - 400, '4004 SE 2548 解除抵抗异常后应造成双防100%真伤');
  assert.equal(after4004.fighters[0].hp, 500, '对手持有抵抗异常视为处于异常状态，4004 不应触发非异常吸体');

  // 9) 3432 柯尔霍德 (korhodeTurnEnd) recognizes 抵抗异常 as an affiliated (tab 3) status and transfers it with mirror
  const kSelf = {name: '柯尔霍德', hp: 500, maxHp: 1000, statuses: [], moves: [], traitState: {'counter:mirror': {n: 1}}};
  const kFoe = {name: 'Target', hp: 1000, maxHp: 1000, statuses: [{id: 39, turns: 2}], moves: [], traitState: {}};
  keerhuode3432.primitives.korhodeTurnEnd(null, {
    self: kSelf, foe: kFoe, log: () => {}, random: () => 0.1, state: {round: 1},
    heal: (f, amt) => { const g = Math.min(f.maxHp - f.hp, amt); f.hp += g; return g; },
  });
  assert.deepEqual(kFoe.statuses, [], '3432 应将对手的抵抗异常识别为附属类异常并移除');
  assert.deepEqual(kSelf.statuses, [{id: 39, turns: 2}], '3432 持有弥沦之镜时应转移对手的抵抗异常');
});

// ============================================================================
// P1 #7: 回合末「异常到期衍化/束缚结算」早于「回合类效果扣减」
// ============================================================================
test('P1 #7: round-end status expiration resolves before tickRoundEffects decrements 1-turn auras', () => {
  const data = makeSyntheticData();
  const b0 = createBattle({
    seed: 301,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, hp: 800, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, hp: 800, spd: 100}},
    ],
  }, data);
  // A has 1-turn 束缚 (id=14, deals 1/8 maxHp = 100 percent dmg on end) AND 1-turn immunePink aura
  b0.fighters[0].statuses.push({id: 14, turns: 1});
  b0.fighters[0].effects.push({id: 2527, kind: 'turn', turns: 1, spec: {op: 'immunePink'}});
  const b1 = stepBattle(b0, [2, 2], data);
  assert.equal(b1.fighters[0].hp, 800, '束缚在同回合到期时，剩余 1 回合的免疫粉伤光环尚未被扣减，应拦下 100 粉伤');
  assert.equal(b1.fighters[0].statuses.length, 0, '束缚应已到期移除');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'immunePink'), false, '随后 tickRoundEffects 应正常扣掉 1 回合免疫粉伤');
});

// ============================================================================
// P1 #8: 打盔（技能无效）照样判定暴击破防（物理清防御正强化 / 特殊清特防正强化）
// ============================================================================
test('P1 #8: attack negated by shield/skill-invalid still rolls crit defense break (ignoring statDownImmune)', () => {
  const data = makeSyntheticData([
    mv(1, {Category: 1, Power: 120}),
    mv(2, {Category: 4, Power: 0}),
    mv(3, {Category: 2, Power: 120}),
    mv(4, {Category: 4, Power: 0}),
  ]);

  // 1) Soul-negated (_nextSkillNegated) + physical mustCrit -> 0 dmg, def +3 -> 0, spDef +2 unchanged
  const bSoul = createBattle({
    seed: 302,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
    ],
  }, data);
  bSoul.fighters[0]._nextSkillNegated = true;
  bSoul.fighters[0].mustCritHits = 1;
  bSoul.fighters[1].stages.def = 3;
  bSoul.fighters[1].stages.spDef = 2;
  bSoul.fighters[1].effects.push({id: 47, kind: 'round', turns: 3}); // 免弱挡不住暴击破防
  const rSoul = stepBattle(bSoul, [1, 2], data);
  assert.equal(rSoul.fighters[1].hp, 1000, '技能无效不应造成红伤');
  assert.equal(rSoul.fighters[1].stages.def, 0, '物理打盔暴击应清除防御正强化');
  assert.equal(rSoul.fighters[1].stages.spDef, 2, '物理暴击不应清除特防强化');

  // 2) Aura-negated (attackBlock) + special mustCrit -> 0 dmg, spDef +2 -> 0, def +3 unchanged
  const bAura = createBattle({
    seed: 303,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}},
    ],
  }, data);
  bAura.fighters[0].effects.push({id: 999, kind: 'turn', turns: 2, spec: {op: 'blockAttack'}});
  bAura.fighters[0].mustCritHits = 1;
  bAura.fighters[1].stages.def = 3;
  bAura.fighters[1].stages.spDef = 2;
  const rAura = stepBattle(bAura, [3, 2], data);
  assert.equal(rAura.fighters[1].hp, 1000, '光环封攻不应造成红伤');
  assert.equal(rAura.fighters[1].stages.spDef, 0, '特殊打盔暴击应清除特防正强化');
  assert.equal(rAura.fighters[1].stages.def, 3, '特殊暴击不应清除防御强化');
});

// ============================================================================
// P1 #9: 多段连击 (hitCount > 1) 视为变威力，暴击时先破防再重算 ×N
// ============================================================================
test('P1 #9: multi-hit combo move (hitCount > 1) breaks defense BEFORE recalculating crit damage', () => {
  const data = makeSyntheticData([
    mv(1, {Category: 1, Power: 50}),                                       // 单段 50 威力
    mv(2, {Category: 4, Power: 0}),
    mv(3, {Category: 1, Power: 50, AtkNum: 3}),                             // 固定 3 连击 50 威力
    mv(4, {Category: 4, Power: 0}),
  ]);
  const makePair = () => {
    const b = createBattle({
      seed: 304,
      fighters: [
        {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, hp: 3000, atk: 400, spd: 300}},
        {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, hp: 3000, def: 200, spd: 100}},
      ],
    }, data);
    b.fighters[0].mustCritHits = 1;
    b.fighters[1].stages.def = 2; // 2x 防御
    return b;
  };
  const rSingle = stepBattle(makePair(), [1, 2], data, undefined, {meanRoll: true});
  const rCombo = stepBattle(makePair(), [3, 2], data, undefined, {meanRoll: true});
  const dmgSingle = 3000 - rSingle.fighters[1].hp;
  const dmgCombo = 3000 - rCombo.fighters[1].hp;
  assert.equal(rSingle.fighters[1].stages.def, 0, '单段暴击结算后破防');
  assert.equal(rCombo.fighters[1].stages.def, 0, '连击暴击先破防再重算');
  // 3 倍连击 × ~2 倍破防增益 ≈ 6 倍单段伤害（远大于单纯 3 倍）
  assert.ok(dmgCombo > dmgSingle * 5, `3 连击必暴应先破防再 ×3，伤害应约 6× 单段（combo=${dmgCombo} vs single=${dmgSingle}）`);
});

// ============================================================================
// P2 #10: 流血 DoT 改走 fixed 粉伤通道 & 渐冻 (id=35) 归附属类 (tab=3)
// ============================================================================
test('P2 #10: bleed DoT uses fixed pink channel (resist + barrier) and 渐冻 is tab 3 auxiliary', () => {
  assert.equal(STATUS_DEFS[35].name, '渐冻');
  assert.equal(STATUS_DEFS[35].tab, 3, '渐冻应归附属类 (tab=3)');
  assert.equal(STATUS_DEFS[35].control, false);

  const data = makeSyntheticData();
  const b0 = createBattle({
    seed: 305,
    fighters: [
      {monsterId: 901, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 300}},
      {monsterId: 902, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: 100}, resistance: {fixedPct: 35, percentPct: 35, critPct: 35}},
    ],
  }, data);
  // B has 流血 (id=4, 80 fixed dmg on opponent A's action start) + fixedPct=35% + barrier=20
  // Expected: 80 -> resist 35% = 52 -> barrier 20 -> 32 HP lost, barrier = 0 (old bug: 80 true dmg!)
  b0.fighters[1].statuses.push({id: 4, turns: 2});
  b0.fighters[1].barrier = 20;
  const b1 = stepBattle(b0, [2, 2], data);
  assert.equal(1000 - b1.fighters[1].hp, 32, '流血 80 固伤经 35% 抗性(=52)再扣 20 护罩应实扣 32 体力');
  assert.equal(b1.fighters[1].barrier, 0, '流血固伤应正常消耗护罩');
});
});

describe('p0-traits-fixes', () => {
const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'pp'};

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

const dummyMoves = [19366, 24779, 24780, 19368, 19369];
function dummy(extra = {}) {
  return cfg(3056, null, dummyMoves, extra);
}

// 1. 3740 怒涛·沧岚 (lastAttackTakenRound / lastAttackTaken?.r)
test('P0-1: 3740 怒涛·沧岚 (1932 & 1014) 战阶末受攻判盾免 vs 未受攻回血造伤', () => {
  for (const soulId of ['effectIcon:1932', 'effectIcon:1014']) {
    const canglan = cfg(3740, soulId, [37806, 28972, 37807, 26427, 37808], {
      stats: {hp: 1000, atk: 200, def: 250, spAtk: 400, spDef: 250, spd: 300},
    });
    const opp = dummy({stats: {hp: 1500, atk: 300, def: 250, spAtk: 300, spDef: 250, spd: 200}});
    const b0 = createBattle({seed: 101, challenger: 0, fighters: [canglan, opp]}, data);

    // 1a) 本回合受攻（lastAttackTakenRound === state.round）-> 战阶末获下 1 次攻击伤害免疫（挡伤），不回血
    const cHit = cloneBattleState(b0);
    cHit.fighters[0].hp = 600;
    cHit.fighters[0].lastAttackTakenRound = 1;
    const bHit = stepBattle(cHit, [wait, wait], data);
    assert.ok(bHit.fighters[0].attackDamageImmuneHits >= 1, `${soulId}: 本回合受攻(lastAttackTakenRound)应获得下1次攻击伤害免疫(挡伤)`);
    assert.equal(bHit.fighters[0].hp, 600, `${soulId}: 本回合受攻分支不应触发未受击回血`);

    // 1b) 兼容旧对象结构 lastAttackTaken = {r: state.round}
    const cLegacy = cloneBattleState(b0);
    cLegacy.fighters[0].hp = 600;
    cLegacy.fighters[0].lastAttackTaken = {r: 1};
    const bLegacy = stepBattle(cLegacy, [wait, wait], data);
    assert.ok(bLegacy.fighters[0].attackDamageImmuneHits >= 1, `${soulId}: 兼容 lastAttackTaken.r 也应获得攻击伤害免疫(挡伤)`);

    // 1c) 本回合未受攻（即使上回合受过攻 lastAttackTakenRound=0）-> 战阶末回血并造伤，不获攻击伤害免疫
    const cMiss = cloneBattleState(b0);
    cMiss.fighters[0].hp = 600;
    cMiss.fighters[0].lastAttackTakenRound = 0;
    cMiss.fighters[0].lastAttackTaken = 150;
    const foeHpBefore = cMiss.fighters[1].hp;
    const bMiss = stepBattle(cMiss, [wait, wait], data);
    assert.equal(bMiss.fighters[0].attackDamageImmuneHits, 0, `${soulId}: 本回合未受攻不应获攻击伤害免疫`);
    assert.ok(bMiss.fighters[0].hp > 600, `${soulId}: 本回合未受攻应回复体力`);
    assert.ok(bMiss.fighters[1].hp < foeHpBefore, `${soulId}: 本回合未受攻应对敌造成等量回复伤害`);
  }
});

// 2. 4712 龙琰 (冥龙之契对象应为 4373 龙焉)
test('P0-2: 4712 龙琰 冥龙之契只加成 4373 龙焉全面板+70与攻击无视护盾，不加 4712 自身', () => {
  const longyan = cfg(4712, 'effectIcon:1914', [28933, 28934, 28935, 28936, 28937], {
    stats: {hp: 900, atk: 200, def: 260, spAtk: 420, spDef: 260, spd: 380},
  });
  const partner4373 = cfg(4373, null, [10611, 21119, 11904, 11088], {
    stats: {hp: 800, atk: 250, def: 200, spAtk: 250, spDef: 200, spd: 200},
  });
  const foe = dummy({stats: {hp: 2000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 150}});

  const b0 = createBattle({seed: 102, challenger: 0, teams: [[longyan, partner4373], [foe]]}, data);
  const f4712 = b0.teams[0][0];
  const f4373 = b0.teams[0][1];

  // 4712 自身不受冥龙之契加成
  assert.equal(f4712.maxHp, 900);
  assert.equal(f4712.stats.atk, 200);
  assert.equal(f4712.stats.spd, 380);
  assert.equal(longyanIgnoresShield(f4712), false);

  // 4373 龙焉全面板 +70 且攻击无视护盾
  assert.equal(f4373.maxHp, 870);
  assert.equal(f4373.hp, 870);
  assert.equal(f4373.stats.atk, 320);
  assert.equal(f4373.stats.def, 270);
  assert.equal(f4373.stats.spAtk, 320);
  assert.equal(f4373.stats.spDef, 270);
  assert.equal(f4373.stats.spd, 270);
  assert.equal(longyanIgnoresShield(f4373), true);

  // 切 4373 上场攻击带护盾对手，护盾被无视（对手直接掉血且护盾未消耗）
  const bSw = stepBattle(b0, [{type: 'switch', slot: 1}, wait], data);
  bSw.fighters[1].shield = 500;
  const foeHpBefore = bSw.fighters[1].hp;
  const bAtk = stepBattle(bSw, [10611, wait], data);
  assert.equal(bAtk.fighters[1].shield, 500, '4373 龙焉在冥龙之契下攻击应无视对手护盾');
  assert.ok(bAtk.fighters[1].hp < foeHpBefore, '4373 龙焉应穿透护盾直接造成伤害');
});

// 3. 4797 极渊DS-001 (算力限制禁用瞬杀/回神/顽强；算力共振解除限制并+10%临时体力上限直到下场)
test('P0-3: 4797 极渊DS-001 算力限制与算力共振方向修正及+10%临时体力上限', () => {
  const dsBase = {hp: 1000, atk: 400, def: 260, spAtk: 200, spDef: 260, spd: 380};
  const ds = cfg(4797, 'effectIcon:1987', [38018, 29107, 29108, 38019, 38020], {
    stats: dsBase,
    characteristic: 'shunsha',
  });
  const mate = dummy({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200}});
  const foeNoShun = dummy({stats: {hp: 2500, atk: 200, def: 250, spAtk: 200, spDef: 250, spd: 150}, characteristic: 'jianying'});
  const foeWithShunBench = dummy({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 150}, characteristic: 'shunsha'});

  // 3a) 对手全队无瞬杀 -> 不触发算力共振 -> 算力限制持续生效：瞬杀概率=0，maxHp 不加，38020(2322) 红伤为 0
  const bNoRes0 = createBattle({seed: 103, mode: 'experimental', teams: [[ds, mate], [foeNoShun]]}, data);
  assert.equal(hasComputeLimit(bNoRes0.fighters[0]), true);
  assert.equal(hasDs001ResonanceMatch(bNoRes0.fighters[0], bNoRes0, 0), false);
  assert.equal(isDs001ComputeLimited(bNoRes0.fighters[0], bNoRes0, 0), true);
  const bNoRes1 = stepBattle(bNoRes0, [38020, wait], data);
  assert.equal(hasComputeLimit(bNoRes1.fighters[0]), true, '无同特性时不解除算力限制');
  assert.equal(bNoRes1.fighters[0].maxHp, 1000, '未触发算力共振不增加临时体力上限');
  assert.equal(effectiveCharacteristicChance(bNoRes1.fighters[0], bNoRes1, 0), 0, '算力限制下瞬杀概率应为 0');
  assert.ok(bNoRes1.events.some(e => e.text.includes('处于算力限制')), '未共振时 2322 应受算力限制零攻伤');

  // 3b) 对手场下有瞬杀 -> 回合初触发算力共振：解除算力限制 + 临时+10%体力上限(1000->1100) + 瞬杀在乱流下100% + 2322正常造伤
  const bRes0 = createBattle({seed: 103, mode: 'experimental', teams: [[ds, mate], [foeNoShun, foeWithShunBench]]}, data);
  assert.equal(hasDs001ResonanceMatch(bRes0.fighters[0], bRes0, 0), true);
  bRes0.fighters[0].hp = 500;
  const bRes1 = stepBattle(bRes0, [wait, wait], data);
  assert.equal(hasComputeLimit(bRes1.fighters[0]), false, '算力共振应解除算力限制');
  assert.equal(bRes1.fighters[0].maxHp, 1100, '算力共振应增加 10% 临时体力上限 (1000->1100)');
  assert.ok(bRes1.fighters[0].hp <= 700, '临时体力上限提升本身不应直接回血（仅可能含回合末20%回200）');
  assert.equal(effectiveCharacteristicChance(bRes1.fighters[0], bRes1, 0), 100, '解除限制+算力乱流后瞬杀应为 100%');

  // 2322 (38020) 在解除算力限制后不再零红伤，且瞬杀 100% 直接击杀对手
  const bRes2 = stepBattle(bRes1, [38020, wait], data);
  assert.equal(bRes2.events.some(e => e.round === 2 && e.text.includes('处于算力限制')), false, '解除限制后 2322 不应再触发算力限制零伤');
  assert.equal(bRes2.fighters[1].hp, 0, '解除限制+算力乱流下瞬杀应 100% 触发击杀对手');

  // 下场再重新登场：先清除上次在场的 10% 临时上限（若对方仍有同特性则再次触发共振仍是 1100 而非叠到 1210；若不再匹配则回落为 1000 且重新进入算力限制）
  const bOut = stepBattle(bRes1, [{type: 'switch', slot: 1}, wait], data);
  const bBackSameFoe = stepBattle(cloneBattleState(bOut), [{type: 'switch', slot: 0}, wait], data);
  assert.equal(bBackSameFoe.fighters[0].maxHp, 1100, '重新登场应先回退旧临时上限再重算，不会叠加至 1210');
  const bOutNoMatch = cloneBattleState(bOut);
  bOutNoMatch.teams[1][1].characteristic = 'jianying';
  const bBackNoMatch = stepBattle(bOutNoMatch, [{type: 'switch', slot: 0}, wait], data);
  assert.equal(bBackNoMatch.fighters[0].maxHp, 1000, '重新登场无共振匹配时应回退为 1000 原始体力上限');
  assert.equal(hasComputeLimit(bBackNoMatch.fighters[0]), true, '重新登场无共振匹配时应重新进入算力限制');
});

// 4. 13311 圣光灵神SP (2606 传参错位修复)
test('P0-4: 13311 圣光灵神SP 效果 2606 正确传入 (subject, c.state) 识别神魂之器免控并附加疲惫', () => {
  const sp = cfg(13311, 'effectIcon:2162', [38624, 29502, 29503, 38625, 38626], {
    stats: {hp: 1500, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 350},
  });
  const foe = dummy({stats: {hp: 3000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 100}});

  // 4a) 38626 的 2606 参数为 [0, 1, 7]（若自身【不处于】异常状态免疫效果，则令对手疲惫）
  // SP 处于神灵系且神魂之器含 'status'（仅靠神魂之器拥有异常免疫）：修复传参后应识别到免控 -> 不触发疲惫
  const b0 = createBattle({seed: 104, mode: 'experimental', fighters: [sp, foe]}, data);
  b0.fighters[0].type = 223;
  b0.fighters[0].baseType = 65;
  b0.sideState[0].shenhun = {items: ['status'], removed: ['fixed', 'percent', 'statDown']};
  const b1 = stepBattle(b0, [38626, wait], data);
  assert.equal(b1.fighters[1].statuses.some(s => s.id === 6), false, 'SP 靠神魂之器拥有 status 免控时，2606(不处于免控)不应触发疲惫');

  // 4b) 神魂之器已移除 'status' 且无任何其他免控 -> 2606 判定未处于异常免疫 -> 触发令对手疲惫(engine id 6)
  const bNoImm0 = createBattle({seed: 104, mode: 'experimental', fighters: [sp, foe]}, data);
  bNoImm0.fighters[0].type = 223;
  bNoImm0.fighters[0].baseType = 65;
  bNoImm0.sideState[0].shenhun = {items: [], removed: ['fixed', 'percent', 'statDown', 'status']};
  const bNoImm1 = stepBattle(bNoImm0, [38626, wait], data);
  assert.ok(bNoImm1.fighters[1].statuses.some(s => s.id === 6), 'SP 无异常免疫时，2606 应触发令对手疲惫(engine id 6)');
});

// 5. 4186 镇世·乔特鲁德 (2360 王·龙予狂宴 弹伤正常触发)
test('P0-5: 4186 镇世·乔特鲁德 2360 改用 grantAttackDamageImmune 使 reflectAttackExact 弹伤触发', () => {
  const qiao = cfg(4186, 'effectIcon:2028', [38148, 38147, 29188, 29187, 37295], {
    stats: {hp: 1500, atk: 200, def: 220, spAtk: 400, spDef: 220, spd: 380},
  });
  const foe = dummy({stats: {hp: 2500, atk: 420, def: 220, spAtk: 420, spDef: 220, spd: 200}});
  const b0 = createBattle({seed: 105, mode: 'experimental', fighters: [qiao, foe]}, data);

  // 对手有护盾，4186 先手放 29187 (2360 消除成功 -> grantAttackDamageImmune + reflectAttackExact)，随后同回合对手用 19369 攻击
  b0.fighters[1].shield = 200;
  const b1 = stepBattle(b0, [29187, wait], data);
  assert.equal(b1.fighters[0].attackDamageImmuneHits, 1, '2360 应授予 attackDamageImmuneHits 而非跳过伤害管线的 attackImmuneHits');
  assert.equal(b1.fighters[0].attackImmuneHits, 0);

  const qiaoHpBefore = b1.fighters[0].hp;
  const foeHpBefore = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [wait, 19369], data);
  assert.equal(b2.fighters[0].hp, qiaoHpBefore, '4186 应免疫对手的攻击伤害');
  assert.ok(b2.fighters[1].hp < foeHpBefore, '2360 免疫攻击伤害后应反弹等量真实伤害给对手');
  assert.ok(b2.events.some(e => e.round === 2 && e.text.includes('反弹免疫的攻击伤害')), '应记录反弹真实伤害日志');
});

// 6. 4950 帝皇之戎 (2581 群辰·万煌戎行 系别 ID 78/74 与主副位+100面板切换)
test('P0-6: 4950 帝皇之戎 2581 修正系别为圣灵战斗(78)/战斗自然(74)并切换主位+100能力加成', () => {
  const dh = cfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1200, atk: 400, def: 260, spAtk: 200, spDef: 260, spd: 320},
  });
  const foe = dummy({stats: {hp: 2500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 200}});

  const b0 = createBattle({seed: 106, mode: 'experimental', fighters: [dh, foe]}, data);
  assert.equal(dihuangRole(b0.fighters[0]), 0, '首发为主位帝皇之钺(0)');
  assert.equal(b0.fighters[0].stats.atk, 500, '帝皇之钺主位 atk +100');
  assert.equal(b0.fighters[0].stats.spd, 320);

  // 第一次 38568 (2581): 切到帝皇之御(1) -> bestAltType=[74](战斗自然), atk-100 / spd+100
  const b1 = stepBattle(b0, [38568, wait], data);
  assert.equal(dihuangRole(b1.fighters[0]), 1);
  const altFx1 = b1.fighters[0].effects.find(e => e.id === 2581 && e.spec?.op === 'bestAltType');
  assert.deepEqual(altFx1?.spec?.types, [74], '帝皇之御主位应挂战斗自然系(74)');
  assert.equal(b1.fighters[0].stats.atk, 400, '切为帝皇之御后移除钺的 +100 atk');
  assert.equal(b1.fighters[0].stats.spd, 420, '切为帝皇之御后获得御的 +100 spd');

  // 第二次 38568 (2581): 切回帝皇之钺(0) -> bestAltType=[78](圣灵战斗), spd-100 / atk+100
  const b2 = stepBattle(b1, [38568, wait], data);
  assert.equal(dihuangRole(b2.fighters[0]), 0);
  const altFx2 = b2.fighters[0].effects.find(e => e.id === 2581 && e.spec?.op === 'bestAltType');
  assert.deepEqual(altFx2?.spec?.types, [78], '帝皇之钺主位应挂圣灵战斗系(78)');
  assert.equal(b2.fighters[0].stats.atk, 500, '切回帝皇之钺后恢复 +100 atk');
  assert.equal(b2.fighters[0].stats.spd, 320, '切回帝皇之钺后移除御的 +100 spd');
});

// 7. 4000 薇尔诗 (2500 [20,12,9,10,223] & 2494 冰系伤害与日志)
test('P0-7: 4000 薇尔诗 2500 含超能(10)不含圣灵(16)，2494 结算冰系克制伤害与正确日志', () => {
  const wei = cfg(4000, 'effectIcon:2098', [38420, 29371, 38421, 38422, 38423], {
    stats: {hp: 1200, atk: 200, def: 260, spAtk: 520, spDef: 260, spd: 360},
  });

  // 7a) 2500 向未来的祈愿：对单战斗系(11)目标，超能(10)克制为 2x，圣灵(16)为 0.5x，其余自然(0.5)/光(1)/冰(1)/神灵(0.5)均 <=1x
  assert.equal(effectiveness(10, 11, data), 2);
  assert.equal(effectiveness(16, 11, data), 0.5);
  const fightingFoe = cfg(4766, null, [37909, 29045, 29046, 37910], {
    stats: {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const bFight = createBattle({seed: 107, mode: 'experimental', fighters: [wei, fightingFoe]}, data);
  const bFightAfter = stepBattle(bFight, [38423, wait], data, undefined, {meanRoll: true});
  const dmgVsFighting = 5000 - bFightAfter.fighters[1].hp;

  // 对比对单机械系(6)目标：自然(0.5)/光(0.5)/冰(0.5)/超能(0.5)/神灵(0.5) 最高 0.5x，伤害应远低于对战斗系(2x)
  const steelFoe = cfg(4766, null, [37909, 29045, 29046, 37910], {
    stats: {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const bSteel = createBattle({seed: 107, mode: 'experimental', fighters: [wei, steelFoe]}, data);
  bSteel.fighters[1].type = 6; // 机械系
  const bSteelAfter = stepBattle(bSteel, [38423, wait], data, undefined, {meanRoll: true});
  const dmgVsSteel = 5000 - bSteelAfter.fighters[1].hp;
  assert.ok(dmgVsFighting > dmgVsSteel * 3, `2500 对战斗系应取超能(10)2x克制 (${dmgVsFighting} vs 机械0.5x ${dmgVsSteel})`);

  // 7b) 2494 白皑之纷争：上回合受攻伤后按冰系(9)计算克制倍数并输出冰系伤害日志
  const grassFoe = dummy({stats: {hp: 5000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  const bGrass = createBattle({seed: 108, mode: 'experimental', fighters: [wei, grassFoe]}, data);
  bGrass.fighters[1].type = 1; // 草系：冰(9)克制 2x
  bGrass.fighters[0].lastAttackTaken = 100;
  bGrass.fighters[0].lastAttackTakenRound = bGrass.round;
  bGrass.fighters[0].lastAttackStat = 520;
  const bGrassAfter = stepBattle(bGrass, [29371, wait], data);
  const dmgGrass = 5000 - bGrassAfter.fighters[1].hp;

  const waterFoe = dummy({stats: {hp: 5000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  const bWater = createBattle({seed: 108, mode: 'experimental', fighters: [wei, waterFoe]}, data);
  bWater.fighters[1].type = 2; // 水系：冰(9)微弱 0.5x
  bWater.fighters[0].lastAttackTaken = 100;
  bWater.fighters[0].lastAttackTakenRound = bWater.round;
  bWater.fighters[0].lastAttackStat = 520;
  const bWaterAfter = stepBattle(bWater, [29371, wait], data);
  const dmgWater = 5000 - bWaterAfter.fighters[1].hp;

  // spAtk=520 -> floor(520/260)=2 -> 170 * 4 = 680; 草 2x = 1360, 水 0.5x = 340
  assert.equal(dmgGrass, 1360, '2494 对草系应造成 680 * 2 = 1360 点冰系伤害');
  assert.equal(dmgWater, 340, '2494 对水系应造成 680 * 0.5 = 340 点冰系伤害');
  assert.ok(bGrassAfter.events.some(e => e.text.includes('冰系伤害')), '2494 日志应为冰系伤害');
  assert.equal(bGrassAfter.events.some(e => e.text.includes('电系固定伤害')), false, '2494 不应再输出错误的电系固定伤害');
});

// 8. 4766 灭战神决·盖亚 (2291 healBlock 拼写修正)
test('P0-8: 4766 灭战神决·盖亚 2291 武道正转挂载 healBlock 并实际阻止对手技能回血', () => {
  const gaia = cfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911], {
    stats: {hp: 1200, atk: 250, def: 260, spAtk: 200, spDef: 260, spd: 400},
  });
  // 对手 3056 携带 24779 圣甲气魄（含技能回血且不自清回合效果）
  const foe = dummy({
    stats: {hp: 2500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const b0 = createBattle({seed: 109, mode: 'experimental', fighters: [gaia, foe]}, data);
  const b1 = stepBattle(b0, [37911, wait], data);
  assert.ok(b1.fighters[1].effects.some(e => e.id === 2291 && e.spec?.op === 'healBlock'), '2291 应挂载 op=healBlock');
  assert.equal(b1.fighters[1].effects.some(e => e.spec?.op === 'blockHeal'), false, '不应存在错误拼写 blockHeal');

  // 下回合对手残血使用 24779 (含技能回血)，被 healBlock 阻止回复
  b1.fighters[1].hp = 500;
  const b2 = stepBattle(b1, [wait, 24779], data);
  assert.equal(b2.fighters[1].hp, 500, 'healBlock 生效期间对手无法通过技能恢复体力');
});

// 9. 4677 星辰万象·天启星魂 (802 immuneControl & 覆宙星回 120 神秘·轮回系伤害)
test('P0-9: 4677 天启星魂 802 挂载 immuneControl 拦截控场，覆宙星回改为 120 神秘·轮回系(123)伤害', () => {
  const star = cfg(4677, 'effectIcon:1879', [37512, 37513, 37514, 37515, 28810], {
    stats: {hp: 1500, atk: 250, def: 260, spAtk: 400, spDef: 260, spd: 380},
  });
  const foe = dummy({stats: {hp: 2000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 150}});
  const b0 = createBattle({seed: 110, mode: 'experimental', fighters: [star, foe]}, data);

  // 9a) 37513 宙始星刻 (effect 802) -> op === 'immuneControl'
  const b1 = stepBattle(b0, [37513, wait], data);
  // Clear 魂印 星赐/星哲 so we specifically test 802's immuneControl
  b1.fighters[0].statuses = [];
  assert.ok(b1.fighters[0].effects.some(e => e.id === 802 && e.spec?.op === 'immuneControl'), '802 应挂载 op=immuneControl');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'immuneControlStatus'), false);
  const ctrlOk = applyStatus(b1.fighters[0], 7, 2, () => {}, b1.fighters[1], false, () => 0.5); // 害怕(控制类)
  assert.equal(ctrlOk, false, '802 immuneControl 应拦截控制类异常（害怕）');
  const nonCtrlOk = applyStatus(b1.fighters[0], 2, 2, () => {}, b1.fighters[1], false, () => 0.5); // 烧伤(非控制类)
  assert.equal(nonCtrlOk, true, '802 immuneControl 不应拦截烧伤等非控制类异常');

  // 9b) 星盘回返期触发覆宙星回：120 * effectiveness(123, foe.type)，不回血、不计入真伤
  const cRet = cloneBattleState(b0);
  cRet.fighters[0].statuses = []; // 清除登场星哲以免干扰“覆宙星回不回血”校验
  cRet.fighters[0].hp = 900;
  cRet.fighters[0].traitState['counter:starDial'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 12};
  cRet.fighters[0].traitState['star:returning'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
  cRet.fighters[1].type = 11; // 战斗系：校验神秘·轮回(123)克制倍数
  const expectedMult = effectiveness(123, 11, data);
  const expectedDmg = Math.floor(120 * expectedMult);
  const bRet = stepBattle(cRet, [wait, wait], data);
  assert.equal(2000 - bRet.fighters[1].hp, expectedDmg, `覆宙星回应造成 120 × ${expectedMult} = ${expectedDmg} 点神秘·轮回系伤害`);
  assert.equal(bRet.fighters[0].hp, 900, '覆宙星回不应回血');
  assert.equal(bRet.fighters[0].traitState['counter:starDial'].n, 11, '星盘刻度应回返 1 刻 (12->11)');
  assert.ok(bRet.events.some(e => e.text.includes('神秘·轮回系伤害')), '应记录神秘·轮回系伤害日志');
});

// 10. 3425 圣灵守护奥斯卡 (740 +50% 与 1030 +100% 拆分)
test('P0-10: 3425 圣灵守护奥斯卡 740 (+50%增伤/下回合必封) 与 1030 (+100%增伤/下次必封) 独立拆分', () => {
  const opts = soulOptions(data, 3425);
  const s740 = opts.find(x => x.id === 'effectIcon:740');
  const s1030 = opts.find(x => x.id === 'effectIcon:1030');
  assert.equal(s740?.support, 'model');
  assert.equal(s1030?.support, 'model');
  assert.deepEqual(s740.families, ['meta-oscar-740']);
  assert.deepEqual(s1030.families, ['meta-oscar-1030']);

  const oscarStats = {hp: 1500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 360};
  const foeStats = {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100};
  const moveList = [38525, 25635, 25636, 31056, 37198];

  const bBase = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, null, moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  const dBase = 5000 - stepBattle(bBase, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  const b740 = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, 'effectIcon:740', moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  // 预置上回合吸血 <300 触发的 oscar:doubleNext 指向第 1 回合
  b740.fighters[0].traitState = {'oscar:doubleNext': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const d740 = 5000 - stepBattle(b740, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  const b1030 = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, 'effectIcon:1030', moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  b1030.fighters[0].traitState = {'oscar:doubleNext': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const d1030 = 5000 - stepBattle(b1030, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  assert.equal(d740, Math.floor(dBase * 1.5), `740 下回合应增伤 50% (expected ${Math.floor(dBase * 1.5)}, got ${d740})`);
  assert.equal(d1030, Math.floor(dBase * 2.0), `1030 下回合应增伤 100% (expected ${Math.floor(dBase * 2.0)}, got ${d1030})`);
});

// 11. STATUS_DEFS 分类修正（凝滞 tab=2 & restricted=true, 瘫痪 restricted=true）及 3432 柯尔霍德不窃取凝滞
test('P0-11: STATUS_DEFS[38] 凝滞为 tab=2 restricted，STATUS_DEFS[17] 瘫痪为 restricted，3432 不将凝滞视为附属类窃取', () => {
  assert.equal(STATUS_DEFS[17].name, '瘫痪');
  assert.equal(STATUS_DEFS[17].tab, 1);
  assert.equal(STATUS_DEFS[17].restricted, true, '瘫痪应为限制类异常');

  assert.equal(STATUS_DEFS[38].name, '凝滞');
  assert.equal(STATUS_DEFS[38].tab, 2, '凝滞应归妨碍类 (tab=2)');
  assert.equal(STATUS_DEFS[38].restricted, true, '凝滞应为限制类异常');

  const kor = cfg(3432, 'effectIcon:2150', [29465, 38551, 38552, 38553, 25652], {
    stats: {hp: 1500, atk: 200, def: 260, spAtk: 400, spDef: 260, spd: 380},
  });
  const foe = dummy({stats: {hp: 2000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 150}});
  const b0 = createBattle({seed: 121, mode: 'experimental', fighters: [kor, foe]}, data);
  b0.fighters[0].traitState = {'counter:mirror': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}};
  b0.fighters[1].statuses.push({id: 38, turns: 2}, {id: 31, turns: 2}); // 凝滞(tab=2) + 砥砺(tab=3)

  const b1 = stepBattle(b0, [wait, wait], data);
  assert.ok(b1.fighters[1].statuses.some(s => s.id === 38), '凝滞(tab=2)不应被 3432 当作附属类清除/窃取');
  assert.equal(b1.fighters[0].statuses.some(s => s.id === 38), false, '3432 自身不应窃取到凝滞');
  assert.ok(b1.fighters[0].statuses.some(s => s.id === 31), '3432 应正常窃取对手的附属类异常 砥砺(id=31)');
  assert.equal(b1.fighters[1].statuses.some(s => s.id === 31), false, '对手的砥砺应被 3432 转移清除');
});

// 12. 4444 百罗鬼帝 bailuoOnEntry：仅转化有效附属类（排除抵抗异常），且分支2仅在对手无任何异常时触发
test('P0-12: 4444 百罗鬼帝登场转化附属类(星赐/砥砺)为4回合诅咒，不转化抵抗异常/衰弱且非无异常时不触发鬼祰分支', () => {
  const bailuoMoves = [38382, 29345, 29346, 38383, 38384];
  const makeSwitchSetup = (foeStatuses) => {
    const teamA = [
      dummy({stats: {hp: 1500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 300}}),
      cfg(4444, 'effectIcon:2085', bailuoMoves, {
        stats: {hp: 1500, atk: 200, def: 260, spAtk: 400, spDef: 260, spd: 360},
      }),
    ];
    const teamB = [
      dummy({stats: {hp: 2000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 150}}),
    ];
    const b0 = createBattle({seed: 122, mode: 'experimental', teams: [teamA, teamB]}, data);
    // 让百罗第五 PP=5、对手第五 PP=0，便于检验分支2（鬼祰）是否被错误触发
    const foeFifth = b0.fighters[1].moves.find(m => m.fifth);
    if (foeFifth) foeFifth.pp = 0;
    b0.fighters[1].statuses = foeStatuses.map(s => ({...s}));
    return stepBattle(b0, [{type: 'switch', slot: 1}, wait], data);
  };

  // a) 对手持有 星赐(29) + 砥砺(31) -> 清除并转化为 4 回合诅咒(21)，不触发鬼祰
  const bAff = makeSwitchSetup([{id: 29, turns: 3}, {id: 31, turns: 3}]);
  assert.equal(bAff.fighters[1].statuses.some(s => s.id === 29 || s.id === 31), false, '星赐与砥砺应被清除');
  const curse = bAff.fighters[1].statuses.find(s => s.id === 21);
  assert.ok(curse && curse.turns >= 3, '应转化为 4 回合诅咒（回合末扣1后剩3或仍为4）');
  assert.equal(Object.keys(bAff.fighters[0].traitState?.bailuoMarks || {}).length, 0, '转化附属类后不应触发分支2鬼祰');

  // b) 对手仅持有 抵抗异常(39) -> 不清除、不转诅咒、也不触发分支2鬼祰
  const bRes = makeSwitchSetup([{id: 39, turns: 3}]);
  assert.ok(bRes.fighters[1].statuses.some(s => s.id === 39), '抵抗异常(39)不应被百罗鬼帝转化清除');
  assert.equal(bRes.fighters[1].statuses.some(s => s.id === 21), false, '抵抗异常不应转化为诅咒');
  assert.equal(Object.keys(bRes.fighters[0].traitState?.bailuoMarks || {}).length, 0, '对手持有抵抗异常时非无异常，不应触发分支2鬼祰');

  // c) 对手仅持有 衰弱(11, tab=2) -> 不清除、不转诅咒、也不触发分支2鬼祰
  const bWeak = makeSwitchSetup([{id: 11, turns: 3}]);
  assert.ok(bWeak.fighters[1].statuses.some(s => s.id === 11), '衰弱(tab=2)不应被百罗鬼帝转化清除');
  assert.equal(bWeak.fighters[1].statuses.some(s => s.id === 21), false, '衰弱不应转化为诅咒');
  assert.equal(Object.keys(bWeak.fighters[0].traitState?.bailuoMarks || {}).length, 0, '对手持有衰弱时非无异常，不应触发分支2鬼祰');

  // d) 对手完全无异常 -> 触发分支2按第五 PP 差获得鬼祰
  const bNone = makeSwitchSetup([]);
  assert.ok(Object.keys(bNone.fighters[0].traitState?.bailuoMarks || {}).length > 0, '对手无任何异常时应触发分支2获得鬼祰');
});

// 13. SE#2145 转移附属类异常（砥砺/抵抗异常）并触发 disableHitEffects
test('P0-13: SE#2145 解除并转移附属类异常(砥砺 id=31 / 抵抗异常 id=39)给对手且挂载 disableHitEffects', () => {
  for (const sid of [31, 39]) {
    // 13a) 4947 战·盖世破元 (38539, SE#2145 1回合): 先手转移附属类异常并封对手同回合技能命中效果
    const gaia = cfg(4947, null, [38539, 29457, 29458, 38540, 38541], {
      stats: {hp: 1500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 380},
    });
    const foe = dummy({stats: {hp: 2500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});
    const b0 = createBattle({seed: 123, mode: 'experimental', fighters: [gaia, foe]}, data);
    b0.fighters[0].statuses.push({id: sid, turns: 3});

    const b1 = stepBattle(b0, [38539, 24779], data);
    assert.equal(b1.fighters[0].statuses.some(s => s.id === sid), false, `SE#2145 应解除自身附属类异常 id=${sid}`);
    assert.ok(b1.fighters[1].statuses.some(s => s.id === sid), `SE#2145 应将异常 id=${sid} 转移给对手`);
    assert.ok(
      b1.events.some(e => e.text.includes('解除并转移自身异常状态') && e.text.includes('技能命中效果失效')),
      `SE#2145 解除 id=${sid} 成功后应触发 disableHitEffects 日志`,
    );
    assert.equal(b1.fighters[1].stages.atk, 0, '对手同回合后手使用强化技能 24779 应因 disableHitEffects 未获得攻击强化');

    // 13b) 4125 末法迪知 (29253, SE#2145 2回合): 回合末仍保留 disableHitEffects 效果
    const leo = cfg(4125, null, [38247, 29253, 38248, 27344, 38249], {
      stats: {hp: 1500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 380},
    });
    const bLeo0 = createBattle({seed: 123, mode: 'experimental', fighters: [leo, foe]}, data);
    bLeo0.fighters[0].statuses.push({id: sid, turns: 3});
    const bLeo1 = stepBattle(bLeo0, [29253, wait], data);
    assert.equal(bLeo1.fighters[0].statuses.some(s => s.id === sid), false, `29253 SE#2145 应解除 id=${sid}`);
    assert.ok(bLeo1.fighters[1].statuses.some(s => s.id === sid), `29253 SE#2145 应将 id=${sid} 转移给对手`);
    assert.ok(
      bLeo1.fighters[1].effects.some(e => e.id === 2145 && e.spec?.op === 'disableHitEffects'),
      `29253 SE#2145 解除 id=${sid} 成功后应持续挂载 disableHitEffects`,
    );
  }
});

// 14. 附属类异常(抵抗异常 id=39 & 砥砺 id=31) 被 4947 / 4421 / 4354 / 4355 魂印正确识别为异常状态
test('P0-14: 4947/4421/4354/4355 魂印均将抵抗异常(39)与砥砺(31)识别为异常状态', () => {
  for (const sid of [39, 31]) {
    // 14a) 4947 不灭战魂·盖亚 gaia4947TurnStart: 有附属类异常 -> 50%减伤而非30%回血
    const g4947 = cfg(4947, 'effectIcon:2147', [38539, 29457, 29458, 38540, 38541], {
      stats: {hp: 1500, atk: 300, def: 260, spAtk: 200, spDef: 260, spd: 300},
    });
    const bGaia = createBattle({seed: 124, mode: 'experimental', fighters: [g4947, dummy()]}, data);
    bGaia.fighters[0].statuses = [{id: sid, turns: 3}];
    const rGaia = stepBattle(bGaia, [wait, wait], data);
    assert.equal(rGaia.fighters[0].traitState?.['gaia4947:dmgRed']?.n, 50, `4947 持有 id=${sid} 应触发 50% 减伤分支`);
    assert.equal(rGaia.fighters[0].traitState?.['gaia4947:bpeHeal'], undefined, `4947 持有 id=${sid} 不应走无异常回血分支`);

    // 14b) 4421 赵云 zhaoyunTurnStart: 有附属类异常 -> 当回合先制 +2（低速也能先于高速对手行动）
    const zy = cfg(4421, 'effectIcon:1638', [36127, 36130, 28088, 36131, 36132], {
      stats: {hp: 1500, atk: 300, def: 260, spAtk: 200, spDef: 260, spd: 100},
    });
    const fastFoe = dummy({stats: {hp: 2000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 400}});
    const bZy = createBattle({seed: 125, mode: 'experimental', fighters: [zy, fastFoe]}, data);
    bZy.fighters[0].statuses = [{id: sid, turns: 3}];
    const rZy = stepBattle(bZy, [28088, 19368], data);
    assert.equal(rZy.fighters[0].traitState?.['zy:prio2Round'], 1, `4421 持有 id=${sid} 应触发回合开始先制 +2`);

    // 14c) 4354 萨特 sateTurnStart: 低于半血且克制系数满足时清除全部异常（含附属类）
    const sate = cfg(4354, 'effectIcon:2079', [35788, 27923, 27924, 38118, 38348], {
      stats: {hp: 1000, atk: 300, def: 260, spAtk: 200, spDef: 260, spd: 300},
    });
    const bSate = createBattle({seed: 126, mode: 'experimental', fighters: [sate, dummy()]}, data);
    bSate.fighters[0].hp = 400; // < maxHp/2
    bSate.fighters[1].type = 3; // 火系：萨特(109)对其克制 1.5 > 第五对自身 1.125
    bSate.fighters[0].statuses = [{id: sid, turns: 3}];
    const rSate = stepBattle(bSate, [wait, wait], data);
    assert.equal(rSate.fighters[0].statuses.length, 0, `4354 低血满足克制条件时应清除附属类异常 id=${sid}`);

    // 14d) 4355 终末大天使 archangelTriggerKuanshu: 有附属类异常时回血翻倍 (2/3 maxHp)，且不移除非疲惫/害怕状态
    const arch = cfg(4355, 'effectIcon:1579', [35796, 27925, 27926, 35794, 35797], {
      stats: {hp: 1200, atk: 200, def: 260, spAtk: 350, spDef: 260, spd: 300},
    });
    const bArch = createBattle({seed: 127, mode: 'experimental', fighters: [arch, dummy()]}, data);
    bArch.fighters[0].hp = 300; // < maxHp/2 (600)
    bArch.fighters[0].statuses = [{id: sid, turns: 3}];
    const rArch = stepBattle(bArch, [wait, wait], data);
    assert.equal(rArch.fighters[0].hp, 1100, `4355 持有 id=${sid} 触发宽恕之刻应回复 2/3 最大体力 (+800 -> 1100)`);
    assert.ok(rArch.fighters[0].statuses.some(s => s.id === sid), `4355 宽恕之刻仅解除疲惫/害怕，应保留 id=${sid}`);
  }
});
});
