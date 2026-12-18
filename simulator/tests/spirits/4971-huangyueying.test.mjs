import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle, cloneBattleState } from '../../engine.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  registerRule,
  unregisterRule,
  STAY_STATE_KEYS,
} from '../../kernel/index.mjs';
import {
  huangyueying4971,
  HUANGYUEYING_ID,
  getDongtianji,
  addDongtianji,
  getBiantianjiTurns,
  getTeamTianji,
  addTeamTianji,
  getXuntianjiStatusIds,
  yueyingRecordFoeStatus,
  huangyueyingBlocksStatus,
  yueyingGrantTianjiOnFoeEntry,
} from '../../spirits/4971-huangyueying.mjs';

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

// Core moves of #4971 黄月英:
// 38662 泄机 (暗影特 85 先+3: 191, 2625, 1438, 2624)
// 38663 墨录涕零心 (暗影特 150 先+1: 2626, 567, 2630)
// 38664 洞观玄机变 (暗影特 160 先-1: 699, 928, 2627, 2628, 2629)
// 29529 贤音和寡 (普通属: 881, 885, 926, 717, 843)
// 29528 万变藏机 (普通属 先-1: 1111, 87, 2482, 1284, 1083)
const YUEYING_MOVES = [38662, 29528, 29529, 38663, 38664];
const DUMMY_MOVES = [19366, 24779, 24780, 19368, 19369];

function makeYueyingCfg(overrides = {}) {
  return {
    monsterId: HUANGYUEYING_ID,
    moveIds: YUEYING_MOVES,
    soul: { mode: 'model', id: 'effectIcon:2172' },
    stats: { hp: 1200, atk: 200, def: 320, spAtk: 560, spDef: 320, spd: 320 },
    ...overrides,
  };
}

function makeDummyCfg(overrides = {}) {
  return {
    monsterId: 3056,
    moveIds: DUMMY_MOVES,
    soul: { mode: 'off' },
    stats: { hp: 1500, atk: 360, def: 300, spAtk: 360, spDef: 300, spd: 250 },
    ...overrides,
  };
}

function makeMiniData(moves, monsters = null) {
  return {
    moves,
    effects: data.effects,
    types: data.types,
    relations: data.relations,
    soulCatalog: data.soulCatalog,
    monsters: monsters || [
      { ID: 901, DefName: 'TestShadow', Type: 13, stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 300 }, regularMoveIds: moves.map((m) => m.ID), fifthMoveIds: [] },
      { ID: 902, DefName: 'TestFire', Type: 2, stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 260 }, regularMoveIds: moves.map((m) => m.ID), fifthMoveIds: [] },
      { ID: 903, DefName: 'TestWater', Type: 3, stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 220 }, regularMoveIds: moves.map((m) => m.ID), fifthMoveIds: [] },
      {
        ID: HUANGYUEYING_ID,
        DefName: '黄月英',
        Type: 13,
        stats: { hp: 1200, atk: 200, def: 320, spAtk: 560, spDef: 320, spd: 320 },
        regularMoveIds: moves.map((m) => m.ID),
        fifthMoveIds: [],
      },
    ],
  };
}

function mkMove(ID, overrides = {}) {
  return {
    ID,
    Name: `m${ID}`,
    Category: 2,
    Type: 13,
    MaxPP: 10,
    Power: 100,
    Priority: 0,
    MustHit: 1,
    Accuracy: 100,
    CritRate: 0,
    AtkNum: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...overrides,
  };
}

test('4971 plugin registration, soul compilation, stay keys, and 9 exclusive SEs', () => {
  assert.equal(getSpiritPlugin(HUANGYUEYING_ID), huangyueying4971);

  const compiled = compileSoulText('自身登场时获得洞天机，战阶前记录循天机');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-huangyueying-2172'));

  for (const seId of [926, 1438, 2624, 2625, 2626, 2627, 2628, 2629, 2630]) {
    assert.ok(SKILL_EFFECTS.has(seId), `exclusive SE #${seId} must be registered`);
  }
  for (const key of ['yueying:dongtianji', 'yueying:biantianji', 'yueying:xuntianji']) {
    assert.ok(STAY_STATE_KEYS.has(key), `stay key ${key} must be registered`);
  }
});

test('4971 Soul Entry Branch A (lastRoundAtkImmuned -> 2-turn blockAttack) & Branch B (4-way clear respecting blocksClearStatUp + breakShield + clearStatuses)', () => {
  // Branch A: ally attack was immuned last round -> switch in 4971 -> 2-turn blockAttack on foe
  {
    const s0 = createBattle({
      seed: 11,
      mode: 'experimental',
      teams: [
        [makeDummyCfg(), makeYueyingCfg()],
        [makeDummyCfg()],
      ],
    }, data);
    s0.sideState = [{ lastRoundAtkImmuned: 0 }, {}];
    s0.fighters[1].stages.atk = 2; // should NOT be cleared in Branch A

    const s1 = stepBattle(s0, [{ type: 'switch', slot: 1 }, wait], data);
    assert.equal(s1.fighters[0].monsterId, HUANGYUEYING_ID);
    const blkAtk = s1.fighters[1].effects.find((e) => e.id === 2172 && e.spec?.op === 'blockAttack');
    assert.ok(blkAtk, 'Branch A must apply blockAttack on foe');
    assert.equal(blkAtk.turns, 1, '2-turn blockAttack ticks down to 1 after round end');
    assert.equal(s1.fighters[1].stages.atk, 2, 'Branch A must not run Branch B stat-up clear');
  }

  // Branch B: clears stat-up (fires ON_STAT_UP_CLEARED), shield (fires breakShield), barrier, status (fires resolveStatusEnd) -> 4 dongtianji + blockStatus
  {
    let statUpClearedEvents = 0;
    let shieldBreakDmg = 0;
    const ruleId = 'test:4971:onStatUpCleared';
    registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId, () => {
      statUpClearedEvents += 1;
      return true;
    });
    try {
      const s0 = createBattle({
        seed: 12,
        mode: 'experimental',
        teams: [
          [makeDummyCfg(), makeYueyingCfg()],
          [makeDummyCfg({ monsterId: 4677, moveIds: [37512, 37513, 37514, 37515, 28810] })],
        ],
      }, data);
      const foe = s0.fighters[1];
      foe.stages.atk = 2;
      foe.shield = 250;
      foe.effects.push({ id: 1751, kind: 'turn', turns: null, hits: null, spec: { op: 'onShieldBreak', fixed: 120, chance: 0, statusId: null } });
      foe.barrier = 150;
      foe.statuses.push({ id: 16, turns: 2 }); // 冰封 -> clearStatuses triggers resolveStatusEnd (4677 star:statusEndedRound)

      const s1 = stepBattle(s0, [{ type: 'switch', slot: 1 }, wait], data);
      const yue = s1.fighters[0];
      const foe1 = s1.fighters[1];
      assert.equal(foe1.stages.atk, 0, 'Branch B clears stat-ups');
      assert.equal(foe1.shield, 0, 'Branch B clears shield via breakShield');
      assert.equal(foe1.barrier, 0, 'Branch B clears barrier');
      assert.equal(foe1.statuses.length, 0, 'Branch B clears statuses via clearStatuses');
      assert.equal(getDongtianji(yue), 4, '4 cleared categories must grant 4 dongtianji');
      assert.equal(statUpClearedEvents, 1, 'Branch B must trigger ON_STAT_UP_CLEARED via clearFoeStatUps');
      assert.equal(foe1.traitState?.['star:statusEndedRound']?.b, 1, 'Branch B must trigger resolveStatusEnd via clearStatuses');
      shieldBreakDmg = 1200 - yue.hp;
      assert.ok(shieldBreakDmg > 0, 'Branch B breakShield must trigger foe onShieldBreak aura');
      assert.ok(s1.events.some((e) => e.text.includes('1 回合内属性技能无效')), 'Branch B must announce 1-turn blockStatus');
    } finally {
      unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId);
    }
  }

  // Branch B respects BLOCKS_CLEAR_STAT_UP: when foe only has locked stat-up, 0 categories cleared -> no dongtianji & no blockStatus
  {
    const blockRuleId = 'test:4971:blockClearStatUp';
    registerRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockRuleId, () => true);
    try {
      const s0 = createBattle({
        seed: 13,
        mode: 'experimental',
        teams: [
          [makeDummyCfg(), makeYueyingCfg()],
          [makeDummyCfg()],
        ],
      }, data);
      s0.fighters[1].stages.atk = 3;

      const s1 = stepBattle(s0, [{ type: 'switch', slot: 1 }, wait], data);
      assert.equal(s1.fighters[1].stages.atk, 3, 'Branch B must respect BLOCKS_CLEAR_STAT_UP');
      assert.equal(getDongtianji(s1.fighters[0]), 0, 'blocked stat-up clear must grant 0 dongtianji');
      assert.ok(!s1.events.some((e) => e.text.includes('1 回合内属性技能无效')), '0 cleared items must not apply blockStatus');
    } finally {
      unregisterRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockRuleId);
    }
  }
});

test('4971 Soul S2-1 (negative priority / stat-down -50% incoming) & S2-2 (foe positive priority / stat-up battlePhaseEnd +1/3 heal)', () => {
  // Using 29528 万变藏机 (Priority -1) vs 29529 贤音和寡 (Priority 0) halves incoming attack damage
  const base = createBattle({
    seed: 21,
    mode: 'experimental',
    fighters: [
      makeYueyingCfg({ stats: { hp: 1200, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 100 } }),
      makeDummyCfg({ stats: { hp: 1500, atk: 420, def: 300, spAtk: 420, spDef: 300, spd: 300 } }),
    ],
  }, data);
  base.sideState = [{ tianji: 0 }, { tianji: 0 }]; // isolate incoming reduction from Tianji

  const sNegPrio = stepBattle(cloneBattleState(base), [38664, 19368], data, undefined, { meanRoll: true });
  const sZeroPrio = stepBattle(cloneBattleState(base), [29529, 19368], data, undefined, { meanRoll: true });
  const dmgNeg = sNegPrio.fighters[0].lastAttackTaken ?? 0;
  const dmgZero = sZeroPrio.fighters[0].lastAttackTaken ?? 0;
  assert.ok(dmgZero > 0 && dmgNeg > 0);
  assert.ok(dmgNeg <= Math.ceil(dmgZero * 0.55), `negative priority should halve incoming attack damage (neg=${dmgNeg}, zero=${dmgZero})`);

  // S2-2: foe has stat-up -> 4971 recovers 1/3 maxHp (400) at battlePhaseEnd
  const healBase = cloneBattleState(base);
  healBase.fighters[0].hp = 500;
  healBase.fighters[1].stages.atk = 1;
  const sHeal = stepBattle(healBase, [wait, wait], data);
  assert.equal(sHeal.fighters[0].hp, 900, 'battlePhaseEnd must heal 4971 by 1/3 maxHp (500 + 400 = 900) when foe has stat-up');
});

test('4971 天机 / 洞天机 / 变天机: foe entry grant, team-shared non-same-type 0-dmg & non-STAB fear, lowest-PP pierce, highest-PP response, postRound tick', () => {
  const mShadow = mkMove(91001, { Category: 2, Type: 13, Power: 100, MaxPP: 5 }); // shadow (same type vs shadow, non-STAB for Fire)
  const mFireLow = mkMove(91002, { Category: 2, Type: 2, Power: 100, MaxPP: 3 }); // fire (non-same vs shadow, STAB for Fire, lowest PP)
  const mWaterHigh = mkMove(91003, { Category: 2, Type: 3, Power: 100, MaxPP: 8 }); // water (non-same, non-STAB for Fire)
  const mIdle = mkMove(91004, { Category: 4, Type: 1, Power: 0, MaxPP: 10 });
  const mYueLow = mkMove(91005, { Category: 2, Type: 13, Power: 80, MaxPP: 4 });
  const mYueHigh = mkMove(91006, { Category: 2, Type: 13, Power: 80, MaxPP: 9 });
  const mini = makeMiniData([mShadow, mFireLow, mWaterHigh, mIdle, mYueLow, mYueHigh]);

  // 1) Initial entry with 4971 on bench grants Tianji equal to foe's distinct attack move types (3: shadow, fire, water)
  const s0 = createBattle({
    seed: 31,
    mode: 'experimental',
    teams: [
      [
        { monsterId: 901, soul: { mode: 'off' }, moveIds: [91001, 91004, 91005, 91006], stats: { hp: 1200, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 } },
        makeYueyingCfg({ moveIds: [91005, 91006, 91004, 91001] }),
      ],
      [
        { monsterId: 902, soul: { mode: 'off' }, moveIds: [91001, 91002, 91003, 91004], stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 300 } },
        { monsterId: 903, soul: { mode: 'off' }, moveIds: [91002, 91003, 91004, 91001], stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 300 } },
      ],
    ],
  }, mini);
  assert.equal(getTeamTianji(s0, 0), 3, 'bench 4971 grants 3 Tianji for foe with 3 distinct attack types');

  // 2) Team-shared Tianji: teammate (Type 13 Shadow) attacked by Fire foe using Water (non-same-type & non-STAB) -> 0 red dmg + fear, consumes 2 Tianji (3 -> 1)
  const sShared = stepBattle(cloneBattleState(s0), [91004, 91003], mini);
  assert.equal(sShared.fighters[0].hp, 1200, 'teammate shares Tianji non-same-type 0 damage');
  assert.ok(sShared.fighters[1].statuses.some((st) => st.id === 7), 'teammate shares Tianji non-STAB fear');
  assert.equal(getTeamTianji(sShared, 0), 1, 'consumes 2 Tianji (1 for 0-dmg, 1 for fear)');

  // 3) OFF_FIELD_BLOCKED prevents bench 4971 from granting Tianji on foe switch-in and prevents non-4971 teammate from using Tianji
  const offRule = 'test:4971:offFieldBlocked';
  registerRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule, () => true);
  try {
    const sOff = cloneBattleState(s0);
    sOff.sideState[0].tianji = 2;
    const beforeTianji = getTeamTianji(sOff, 0);
    const resGrant = yueyingGrantTianjiOnFoeEntry(sOff, 1, mini, () => {}, { isInitial: false });
    assert.equal(resGrant, false, 'OFF_FIELD_BLOCKED must block bench 4971 foe-entry Tianji grant');
    assert.equal(getTeamTianji(sOff, 0), beforeTianji);

    const sBlockedTeam = stepBattle(sOff, [91004, 91002], mini);
    assert.ok(sBlockedTeam.fighters[0].hp < 1200, 'OFF_FIELD_BLOCKED must block non-4971 teammate from triggering Tianji');
  } finally {
    unregisterRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule);
  }

  // 4) 洞天机: 4971 active vs same-type & STAB lowest-PP attack -> still nullified + feared, dongtianji decrements 2 -> 1
  const sDong = createBattle({
    seed: 32,
    mode: 'experimental',
    fighters: [
      makeYueyingCfg({ moveIds: [91005, 91006, 91004, 91001] }),
      { monsterId: 901, moveIds: [91005, 91006, 91004, 91001], stats: { hp: 1200, atk: 300, def: 260, spAtk: 400, spDef: 260, spd: 350 } },
    ],
  }, mini);
  addTeamTianji(sDong, 0, 5);
  addDongtianji(sDong.fighters[0], 2);
  // 91005 is Shadow (same type as 4971 AND STAB for 901 Shadow), with lowest PP (4 vs 5, 9)
  const sDongAfter = stepBattle(sDong, [91004, 91005], mini);
  assert.equal(sDongAfter.fighters[0].hp, 1200, '洞天机 forces Tianji 0-dmg even on same-type STAB lowest-PP attack');
  assert.ok(sDongAfter.fighters[1].statuses.some((st) => st.id === 7), '洞天机 forces Tianji fear on lowest-PP attack');
  assert.equal(getDongtianji(sDongAfter.fighters[0]), 1, '洞天机 decrements by 1 after foe uses lowest-PP attack');

  // 5) 变天机: 4971 highest-PP attack (91006, PP 9) triggers Tianji response on foe & decrements 变天机 at postRound
  const sBian = createBattle({
    seed: 33,
    mode: 'experimental',
    fighters: [
      makeYueyingCfg({ moveIds: [91005, 91006, 91004, 91001], stats: { hp: 1200, atk: 200, def: 300, spAtk: 300, spDef: 300, spd: 400 } }),
      { monsterId: 901, soul: { mode: 'off' }, moveIds: [91005, 91006, 91004, 91001], stats: { hp: 1200, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 } },
    ],
  }, mini);
  sBian.sideState = [{ tianji: 4 }, { tianji: 0 }];
  sBian.fighters[0].traitState ??= {};
  sBian.fighters[0].traitState['yueying:biantianji'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2 };
  const sBianAfter = stepBattle(sBian, [91006, 91004], mini);
  assert.ok(sBianAfter.fighters[1].statuses.some((st) => st.id === 7), '变天机 highest-PP attack triggers Tianji fear on foe');
  assert.equal(getTeamTianji(sBianAfter, 0), 2, '变天机 response consumes 2 Tianji (4 -> 2)');
  assert.equal(getBiantianjiTurns(sBianAfter.fighters[0]), 1, 'postRound decrements 变天机 2 -> 1');
});

test('4971 循天机 (S3-2): multi-status plain array recording, structuredClone safety, bidirectional immunity (including no-trait foe), OFF_FIELD_BLOCKED, and onLeave cleanup', () => {
  const s0 = createBattle({
    seed: 41,
    mode: 'experimental',
    teams: [
      [makeDummyCfg(), makeYueyingCfg()],
      [makeDummyCfg()],
    ],
  }, data);

  // Record 2 distinct statuses before battle phase (inBattlePhase = false)
  s0.inBattlePhase = false;
  assert.equal(yueyingRecordFoeStatus(s0, 1, 7), true); // 害怕
  assert.equal(yueyingRecordFoeStatus(s0, 1, 8), true); // 睡眠
  assert.equal(yueyingRecordFoeStatus(s0, 1, 7), true); // duplicate ignored cleanly

  // During battle phase: must NOT record new status
  s0.inBattlePhase = true;
  assert.equal(yueyingRecordFoeStatus(s0, 1, 5), false); // 麻痹 ignored
  s0.inBattlePhase = false;

  // Verify plain number[] array & structuredClone safety
  const recorded = s0.sideState[0].xuntianjiStatusIds;
  assert.ok(Array.isArray(recorded), 'xuntianjiStatusIds must be a plain Array (not Set)');
  assert.deepEqual(recorded, [7, 8], 'both pre-battle statuses must be preserved without overwriting');
  const cloned = structuredClone(s0);
  assert.deepEqual(cloned.sideState[0].xuntianjiStatusIds, [7, 8], 'xuntianjiStatusIds must survive structuredClone');
  const fastCloned = cloneBattleState(s0);
  assert.deepEqual(fastCloned.sideState[0].xuntianjiStatusIds, [7, 8], 'xuntianjiStatusIds must survive cloneBattleState');

  // OFF_FIELD_BLOCKED blocks bench 4971 from recording new statuses
  const offRule = 'test:4971:xuntianjiOff';
  registerRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule, () => true);
  try {
    assert.equal(yueyingRecordFoeStatus(s0, 1, 3), false, 'bench 4971 must not record status when OFF_FIELD_BLOCKED');
    assert.deepEqual(s0.sideState[0].xuntianjiStatusIds, [7, 8]);
  } finally {
    unregisterRule(RULE_CHANNELS.OFF_FIELD_BLOCKED, offRule);
  }

  // While 4971 is still on bench, 循天机 immunity is NOT active yet
  assert.equal(huangyueyingBlocksStatus(s0.fighters[0], 7, s0), false);

  // Switch in 4971 -> ON_FIGHTER_ENTER syncs xuntianjiStatusIds -> BOTH 4971 and no-trait foe immune to 7 AND 8 (not 5)
  const sIn = stepBattle(s0, [{ type: 'switch', slot: 1 }, wait], data);
  const yue = sIn.fighters[0];
  const foe = sIn.fighters[1];
  assert.deepEqual(getXuntianjiStatusIds(sIn, 0, yue), [7, 8]);
  assert.deepEqual(yue.traitState['yueying:xuntianji']?.ids, [7, 8]);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: yue, id: 7, battle: sIn }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: yue, id: 8, battle: sIn }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: yue, id: 5, battle: sIn }), false);
  // Bidirectional: opponent (even with soul: off / empty traits) is blocked via BLOCKS_STATUS_GLOBAL
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: foe, id: 7, battle: sIn }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: foe, id: 8, battle: sIn }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: foe, id: 5, battle: sIn }), false);

  // Switch 4971 out -> onLeave clears xuntianjiStatusIds & xuntianjiStatusId
  const sOut = stepBattle(sIn, [{ type: 'switch', slot: 0 }, wait], data);
  assert.equal(sOut.sideState[0].xuntianjiStatusIds, undefined, 'onLeave must clear xuntianjiStatusIds');
  assert.equal(sOut.sideState[0].xuntianjiStatusId, undefined, 'onLeave must clear xuntianjiStatusId');
  assert.equal(sOut.teams[0][1].traitState?.['yueying:xuntianji'], undefined, 'stay key yueying:xuntianji must clear on leave');
});

test('4971 Exclusive SE#2625 respects blocksClearStatUp & fires ON_STAT_UP_CLEARED, plus SE#1438 & SE#2624 on 泄机 (38662)', () => {
  // Case A: foe has stat-ups + round effect -> 泄机 reverses stat-ups, clears round effect, grants 2-hit blockAttack, SE#1438 grants 2-turn blockStatus, SE#2624 converts dongtianji -> biantianji
  {
    const s0 = createBattle({
      seed: 51,
      mode: 'experimental',
      fighters: [makeYueyingCfg({ soul: { mode: 'off' } }), makeDummyCfg()],
    }, data);
    addDongtianji(s0.fighters[0], 2);
    s0.fighters[1].stages.atk = 2;
    s0.fighters[1].effects.push({ id: 48, kind: 'round', turns: 3, bind: 'self' });

    const s1 = stepBattle(s0, [38662, wait], data);
    const yue = s1.fighters[0];
    const foe = s1.fighters[1];
    assert.equal(foe.stages.atk, -2, 'SE#2625 reverses foe atk +2 -> -2');
    assert.ok(!foe.effects.some((e) => e.id === 48), 'SE#2625 clears foe round effect after reverse');
    assert.ok(foe.effects.some((e) => e.id === 2625 && e.spec?.op === 'blockAttack' && e.hits === 2), 'SE#2625 grants 2-hit blockAttack');
    assert.ok(foe.effects.some((e) => e.id === 1438 && e.spec?.op === 'blockStatus'), 'SE#1438 grants blockStatus when foe has stat-down');
    assert.equal(getDongtianji(yue), 0, 'SE#2624 zeroes dongtianji after conversion');
    assert.equal(getBiantianjiTurns(yue), 2, 'SE#2624 converts (2+1)=3 dongtianji -> 3 biantianji, ticked to 2 at postRound');
  }

  // Case B: foe blocks stat-down (免弱, id 47) -> reverse fails -> fallback clearFoeStatUps clears stat-up, fires ON_STAT_UP_CLEARED, grants 2-hit blockAttack
  {
    let clearedCount = 0;
    const ruleId = 'test:4971:se2625OnClear';
    registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId, () => { clearedCount += 1; return true; });
    try {
      const s0 = createBattle({
        seed: 52,
        mode: 'experimental',
        fighters: [makeYueyingCfg({ soul: { mode: 'off' } }), makeDummyCfg()],
      }, data);
      s0.fighters[1].stages.spAtk = 2;
      s0.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3, bind: 'self', spec: { op: 'immuneStatDown' } });

      const s1 = stepBattle(s0, [38662, wait], data);
      assert.equal(s1.fighters[1].stages.spAtk, 0, 'SE#2625 fallback clears stat-up when reverse fails');
      assert.equal(clearedCount, 1, 'SE#2625 fallback must fire ON_STAT_UP_CLEARED');
      assert.ok(s1.fighters[1].effects.some((e) => e.id === 2625 && e.spec?.op === 'blockAttack' && e.hits === 2), 'SE#2625 grants 2-hit blockAttack on fallback clear');
    } finally {
      unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId);
    }
  }

  // Case C: foe ALSO blocks clear stat-up (BLOCKS_CLEAR_STAT_UP) -> neither clears nor grants blockAttack
  {
    const blkId = 'test:4971:se2625BlockClear';
    registerRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blkId, () => true);
    try {
      const s0 = createBattle({
        seed: 53,
        mode: 'experimental',
        fighters: [makeYueyingCfg({ soul: { mode: 'off' } }), makeDummyCfg()],
      }, data);
      s0.fighters[1].stages.spAtk = 2;

      const s1 = stepBattle(s0, [38662, wait], data);
      assert.equal(s1.fighters[1].stages.spAtk, 2, 'SE#2625 must respect BLOCKS_CLEAR_STAT_UP');
      assert.ok(!s1.fighters[1].effects.some((e) => e.id === 2625 && e.spec?.op === 'blockAttack'), 'SE#2625 must not grant blockAttack when clear was blocked');
    } finally {
      unregisterRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blkId);
    }
  }
});

test('4971 Exclusive SE#926 (贤音和寡), SE#2626 + SE#2630 (墨录涕零心), and SE#2627 + SE#2628 + SE#2629 (洞观玄机变)', () => {
  // SE#926: reverses self stat-downs and adds delayed priority +1 aura for 2 turns
  {
    const s0 = createBattle({
      seed: 61,
      mode: 'experimental',
      fighters: [makeYueyingCfg({ soul: { mode: 'off' } }), makeDummyCfg()],
    }, data);
    s0.fighters[0].stages.def = -3; // 885 (+1) -> -2, then 926 reverses -2 -> +2
    const s1 = stepBattle(s0, [29529, wait], data);
    assert.equal(s1.fighters[0].stages.def, 2, 'SE#926 reverses remaining self stat-downs (-2 -> +2)');
    assert.ok(s1.fighters[0].effects.some((e) => e.id === 926 && e.spec?.op === 'priority' && e.spec?.a === 1), 'SE#926 grants delayed priority +1 aura');
  }

  // SE#2626 + SE#2630 (墨录涕零心 38663): foe has blockStatus -> converted to Shadow (13), heals 100% dealt, and deals extra pink when foe < 30% maxHp
  {
    const s0 = createBattle({
      seed: 62,
      mode: 'experimental',
      fighters: [
        makeYueyingCfg({ soul: { mode: 'off' }, stats: { hp: 1200, atk: 200, def: 300, spAtk: 420, spDef: 300, spd: 320 } }),
        makeDummyCfg({ stats: { hp: 2000, atk: 300, def: 300, spAtk: 300, spDef: 450, spd: 200 } }),
      ],
    }, data);
    s0.fighters[0].hp = 400; // room to heal
    s0.fighters[1].hp = 900; // after hit, will drop below 30% (600) to trigger SE#2630 bonus pink
    s0.fighters[1].effects.push({ id: 1438, kind: 'turn', turns: 2, spec: { op: 'blockStatus', chance: 100 } });

    const s1 = stepBattle(s0, [38663, wait], data, undefined, { meanRoll: true });
    assert.equal(s1.fighters[1].type, 13, 'SE#2626 converts foe type to Shadow (13) when status skills are blocked');
    assert.ok(s1.fighters[0].hp > 400, 'SE#2630 heals 4971 from attack damage dealt');
    assert.ok(s1.events.some((e) => e.text.includes('体力低于 30%，附加')), 'SE#2630 triggers extra percent damage when foe < 30% maxHp');
  }

  // SE#2627 + SE#2628 + SE#2629 (洞观玄机变 38664): positive stages -> percent dmg + 1-hit incoming reduction + §10 KO dongtianji
  {
    const s0 = createBattle({
      seed: 63,
      mode: 'experimental',
      fighters: [
        makeYueyingCfg({ soul: { mode: 'off' }, stats: { hp: 1200, atk: 200, def: 300, spAtk: 260, spDef: 300, spd: 320 } }),
        makeDummyCfg({ stats: { hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 400, spd: 200 } }),
      ],
    }, data);
    s0.fighters[1].stages.atk = 6;
    s0.fighters[1].stages.def = 6; // 12 positive stages -> capped at 50%
    s0.fighters[1].hp = 550; // red dmg alone (~140) won't KO, SE#2627 50% maxHp (500) pink finishes KO -> §10 SE#2629 grants +1 dongtianji!

    const s1 = stepBattle(s0, [38664, wait], data, undefined, { meanRoll: true });
    assert.equal(s1.fighters[1].hp, 0, 'SE#2627 percent damage finishes off boosted foe');
    assert.ok(s1.fighters[0].effects.some((e) => e.id === 2628 && e.spec?.op === 'incoming' && e.spec?.pct === 50 && e.hits === 1), 'SE#2628 grants capped 50% 1-hit incoming attack reduction');
    assert.equal(getDongtianji(s1.fighters[0]), 1, 'SE#2629 grants +1 dongtianji at §10 unbeatenEnd when SE#2627 KOs foe');
  }
});
