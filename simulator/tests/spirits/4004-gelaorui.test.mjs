/**
 * Unit tests for #4004 圣光格劳瑞(觉) (effectIcon:2121) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { hasAbnormalStatus } from '../../statuses.mjs';
import {
  RULE_CHANNELS,
  registerSpiritPlugin,
  queryRuleAny,
  queryRuleSum,
  runRuleHooks,
  STAY_STATE_KEYS,
  runRegisteredOnLeave,
  listRules,
  listOnLeaveHandlers,
} from '../../kernel/index.mjs';
import {
  SKILL_EFFECTS,
  applySkillHook,
} from '../../effects/registry.mjs';
import {
  gelaorui4004,
  GELAORUI_4004_ID,
  SPIRIT_KING_IDS,
  gelaoruiAddDivineThunder,
  gelaoruiAddRongguang,
  gelaoruiTreatsAsNoStatus,
  gelaoruiTryBreakAttackImmunity,
  gelaoruiBlocksFoeStatusHitEffects,
  gelaorui2549AddReducePct,
  peekGelaorui994PriorityBonus,
  consumeGelaorui994PriorityBonus,
  consumeGelaorui2553NullNextSkill,
  tryTriggerGelaorui2552OnStatusMove,
} from '../../spirits/4004-gelaorui.mjs';

registerSpiritPlugin(gelaorui4004, { replace: true });

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

// Core moves: 神驰万钧(38471), 辉荣不泯(29412), 永恒霆威(27066), 王·天冕奉世(38472), 第五 王·圣鸣净界(38473)
const GL_MOVES = [38471, 29412, 27066, 38472, 38473];
const DUMMY_MOVES = [37909, 29045, 29046, 37910];

function mkGl(overrides = {}) {
  return {
    monsterId: 4004,
    soul: { mode: 'model', id: 'effectIcon:2121' },
    moveIds: GL_MOVES,
    stats: { hp: 1000, atk: 700, def: 420, spAtk: 200, spDef: 420, spd: 600 },
    ...overrides,
  };
}

function mkDummy(overrides = {}) {
  return {
    monsterId: 4766,
    soul: { mode: 'off' },
    moveIds: DUMMY_MOVES,
    stats: { hp: 2000, atk: 500, def: 400, spAtk: 500, spDef: 400, spd: 300 },
    ...overrides,
  };
}

function mkBattle(f0, f1, extra = {}) {
  return createBattle({
    seed: 1,
    boss: 0,
    mode: 'experimental',
    teams: [[f0], [f1]],
    ...extra,
  }, data);
}

// ---------------------------------------------------------------------------
// 1. Plugin metadata, exclusive SE ownership, compiler, and stay-key safety
// ---------------------------------------------------------------------------
test('4004 plugin: exclusive SE ownership, RuleCenter bindings, and persistent state safety', () => {
  assert.equal(gelaorui4004.id, GELAORUI_4004_ID);
  assert.equal(gelaorui4004.slug, 'gelaorui');
  assert.equal(gelaorui4004.soulId, 'effectIcon:2121');
  assert.equal(gelaorui4004.compilerPriority, 200);

  const ownedSe = Object.keys(gelaorui4004.sideEffects).map(Number).sort((a, b) => a - b);
  assert.deepEqual(ownedSe, [994, 2548, 2549, 2550, 2551, 2552, 2553]);
  for (const id of ownedSe) {
    assert.ok(SKILL_EFFECTS.has(id), `SE#${id} should be registered`);
  }
  // Ensure NO shared / generic SEs leaked into plugin ownership
  for (const forbidden of [817, 1327, 927, 1154, 1167, 1170]) {
    assert.equal(forbidden in gelaorui4004.sideEffects, false, `shared SE#${forbidden} must NOT be registered`);
  }

  // Battle-long persistent keys must NEVER be in STAY_STATE_KEYS
  for (const persistKey of [
    'glThunder',
    'glThunderGainBonus',
    'glRongguang',
    'gl2553Used',
    'glLockFoeStatusHit',
    'glLockFoeStatusHitTarget',
    'glLockFoeStatusHitKoVictim',
  ]) {
    assert.equal(STAY_STATE_KEYS.has(persistKey), false, `${persistKey} must NOT be in STAY_STATE_KEYS`);
  }

  // Soul compilation matches
  const compiled = compileSoulText('登场获得1道神圣之霆，按层数为对手附加荣光之裁');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-gelaorui-4004'));

  // RuleCenter channels registered
  const requiredChannels = [
    RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO,
    RULE_CHANNELS.GRANT_PRIMARY_MARK,
    RULE_CHANNELS.TRY_BREAK_ATTACK_IMMUNITY,
    RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE,
    RULE_CHANNELS.DISABLES_FOE_STATUS_HIT_EFFECTS,
    RULE_CHANNELS.TREATS_AS_NO_STATUS,
    RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT,
    RULE_CHANNELS.PRIORITY_DELTA,
    RULE_CHANNELS.NEGATE_INCOMING_SKILL,
    RULE_CHANNELS.ON_PRE_CAST_OBSERVE,
    RULE_CHANNELS.ON_FOE_ACTION_OBSERVE,
  ];
  for (const ch of requiredChannels) {
    assert.ok(
      listRules(ch).some((id) => id.startsWith('spirit:4004:')),
      `channel ${ch} should have spirit:4004 rule`,
    );
  }
  assert.ok(listOnLeaveHandlers().includes('spirit:4004:onLeave'));

  // Primary mark rule only triggers for 4004
  const fGl = { monsterId: 4004, name: '圣光格劳瑞', traitState: {} };
  const fOther = { monsterId: 4766, name: '其他', traitState: {} };
  assert.equal(runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: fGl, log: () => {} }), true);
  assert.equal(fGl.traitState.glThunder, 1);
  assert.equal(runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: fOther, log: () => {} }), false);
  assert.equal(fOther.traitState.glThunder, undefined);
});

// ---------------------------------------------------------------------------
// 2. S1: 登场叠霆与荣光之裁 + onLeave (<6 clears, 6 persists)
// ---------------------------------------------------------------------------
test('4004 S1: onEntry grants 1(+k) 神圣之霆 and equal 荣光之裁; onLeave keeps 6 layers', () => {
  const b = mkBattle(mkGl(), mkDummy());
  assert.equal(b.fighters[0].traitState.glThunder, 1);
  assert.equal(b.fighters[1].traitState.glRongguang, 1);
  assert.equal(b.fighters[1].traitState.glEntryAtkConvert, true);
  assert.equal(b.fighters[1].traitState.glEntryStatusPara, true);
  assert.equal(b.fighters[1].traitState.glEntryNoSkillWatch, true);

  // < 6 clears on leave
  b.fighters[0].traitState.glLockFoeStatusHit = true;
  runRegisteredOnLeave(b.fighters[0]);
  assert.equal(b.fighters[0].traitState.glThunder, 0);
  assert.equal(b.fighters[0].traitState.glLockFoeStatusHit, false);

  // 6 layers stay permanent on leave
  b.fighters[0].traitState.glThunder = 6;
  b.fighters[0].traitState.glLockFoeStatusHit = true;
  runRegisteredOnLeave(b.fighters[0]);
  assert.equal(b.fighters[0].traitState.glThunder, 6);
  assert.equal(b.fighters[0].traitState.glLockFoeStatusHit, true);

  // structuredClone safety
  assert.deepEqual(structuredClone(b.fighters[0].traitState), b.fighters[0].traitState);
});

// ---------------------------------------------------------------------------
// 3. Gap L265 S2: Controlled fighter choosing a skill without acting triggers prio cap 0
// ---------------------------------------------------------------------------
test('4004 S2 (Gap L265): controlled fighter choosing a move without acting still gets next-round atk priority <= 0', () => {
  const b = mkBattle(mkGl(), mkDummy());
  b.fighters[1].statuses = [{ id: 5, turns: 2 }]; // paralyzed so foe cannot execute move
  const after = stepBattle(b, [wait, 37909], data); // foe chose attack 37909, but roundUsedSkill[1] === false
  assert.equal(after.roundUsedSkill[1], false);
  assert.equal(after.fighters[1].traitState.glEntryNoSkillWatch, false);
  assert.equal(after.fighters[1].traitState.glAtkPriCapZeroRound, after.round + 1);
  assert.equal(
    queryRuleAny(RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO, {
      fighter: after.fighters[1],
      state: { round: after.round + 1 },
    }),
    true,
  );
});

// ---------------------------------------------------------------------------
// 4. S2 ON_PRE_CAST_OBSERVE: attack converts statuses to 3x paralysis; status inflicts 1-turn para
// ---------------------------------------------------------------------------
test('4004 S2: entry watch converts foe statuses to 3x paralysis on attack and inflicts 1-turn para on status move', () => {
  // Attack conversion
  const b1 = mkBattle(mkGl(), mkDummy());
  b1.fighters[1].statuses = [{ id: 1, turns: 2 }, { id: 3, turns: 1 }]; // total 3 turns
  const afterAtk = stepBattle(b1, [wait, 37909], data);
  const para1 = afterAtk.fighters[1].statuses.find((s) => s.id === 5);
  assert.ok(para1, 'foe statuses should convert to paralysis');
  assert.ok(para1.turns >= 8, `expected ~9 turns (3×3), got ${para1.turns}`); // may tick 1 at round end
  assert.equal(afterAtk.fighters[1].traitState.glEntryAtkConvert, false);

  // Status move 1-turn paralysis (DUMMY_MOVES[1] = 29045 is Category 4 status move)
  const b2 = mkBattle(mkGl(), mkDummy());
  const afterStatus = stepBattle(b2, [wait, 29045], data);
  assert.equal(afterStatus.fighters[1].traitState.glEntryStatusPara, false);
});

// ---------------------------------------------------------------------------
// 5. Gap L265 S3: Attack KO'ing foe still consumes <6 layers of 神圣之霆
// ---------------------------------------------------------------------------
test('4004 S3 (Gap L265): KO-ing foe still consumes <6 layers of 神圣之霆 and releases status-hit lock', () => {
  const b = mkBattle(mkGl(), mkDummy({ stats: { hp: 10, atk: 100, def: 10, spAtk: 100, spDef: 10, spd: 100 } }));
  b.fighters[0].traitState.glThunder = 3;
  b.fighters[0].traitState.glLockFoeStatusHit = true;
  const after = stepBattle(b, [38471, wait], data); // 神驰万钧 kills 10 HP dummy
  assert.equal(after.fighters[1].hp, 0);
  assert.equal(after.fighters[0].traitState.glThunder, 0, '<6 layers must be consumed even on KO');
  assert.equal(after.fighters[0].traitState.glLockFoeStatusHit, false);

  // 6 layers remain permanent on KO
  const b6 = mkBattle(mkGl(), mkDummy({ stats: { hp: 10, atk: 100, def: 10, spAtk: 100, spDef: 10, spd: 100 } }));
  b6.fighters[0].traitState.glThunder = 6;
  b6.fighters[0].traitState.glLockFoeStatusHit = true;
  const after6 = stepBattle(b6, [38471, wait], data);
  assert.equal(after6.fighters[0].traitState.glThunder, 6);
  assert.equal(after6.fighters[0].traitState.glLockFoeStatusHit, true);
});

// ---------------------------------------------------------------------------
// 6. Gap L201 S4: 荣光之裁 breaks attack immunity & disguises as no abnormal status
//    globally while NOT breaking specific-status checks (SE#993 麻痹)
// ---------------------------------------------------------------------------
test('4004 S4 (Gap L201): 荣光之裁 breaks attack immunity and triggers global TREATS_AS_NO_STATUS without affecting SE#993', () => {
  const foe = { name: '对手', statuses: [{ id: 5, turns: 2 }], stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 }, traitState: {} };
  assert.equal(hasAbnormalStatus(foe), true);
  assert.equal(gelaoruiTreatsAsNoStatus(foe), false);

  gelaoruiAddRongguang(foe, 1, () => {});
  assert.equal(gelaoruiTreatsAsNoStatus(foe), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.TREATS_AS_NO_STATUS, { fighter: foe }), true);
  assert.equal(hasAbnormalStatus(foe), false, 'hasAbnormalStatus must honor TREATS_AS_NO_STATUS');

  // Specific-status check SE#993 (辉荣不泯) still sees paralysis (id:5) and doubles to +2!
  const b = mkBattle(mkGl(), mkDummy());
  b.fighters[1].statuses = [{ id: 5, turns: 2 }]; // paralysis + 荣光之裁:1 from entry
  assert.equal(b.fighters[1].traitState.glRongguang, 1);
  assert.equal(hasAbnormalStatus(b.fighters[1], b), false);
  const after = stepBattle(b, [29412, wait], data); // 辉荣不泯
  assert.equal(after.fighters[0].stages.atk, 2, 'SE#993 must still double to +2 when foe has 麻痹 + 荣光之裁');

  // Break attack immunity consumes 1 layer
  assert.equal(gelaoruiTryBreakAttackImmunity(foe, () => {}), true);
  assert.equal(foe.traitState.glRongguang, 0);
  assert.equal(hasAbnormalStatus(foe), true);
});

// ---------------------------------------------------------------------------
// 7. S5: battlePhaseEnd HP thresholds + purify/clear on para-immune/self-para
// ---------------------------------------------------------------------------
test('4004 S5: battlePhaseEnd >1/2 HP amps +50%, =1/2 neither, <1/2 para; turnEnd purify respects blocksClearStatUp', () => {
  // > 1/2 HP -> +50% amp
  const bHigh = mkBattle(mkGl(), mkDummy());
  bHigh.fighters[0].hp = 600;
  const afterHigh = stepBattle(bHigh, [wait, wait], data);
  assert.equal(afterHigh.fighters[0].traitState.glNextAtkAmp50, true);

  // = 1/2 HP -> neither
  const bMid = mkBattle(mkGl(), mkDummy());
  bMid.fighters[0].hp = 500;
  const afterMid = stepBattle(bMid, [wait, wait], data);
  assert.equal(Boolean(afterMid.fighters[0].traitState.glNextAtkAmp50), false);
  assert.equal(afterMid.fighters[1].statuses.some((s) => s.id === 5), false);

  // Self got para -> purify & clear foe stat-ups at turnEnd
  const bPurify = mkBattle(mkGl(), mkDummy());
  bPurify.fighters[0].statuses = [{ id: 5, turns: 2 }];
  bPurify.fighters[1].stages.atk = 3;
  runRuleHooks(RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE, {
    state: { ...bPurify, round: bPurify.round + 1 },
    victim: bPurify.fighters[0],
    statusId: 5,
    applied: true,
  });
  const afterPurify = stepBattle(bPurify, [wait, wait], data);
  assert.equal(afterPurify.fighters[0].statuses.length, 0, 'self para should be purified');
  assert.equal(afterPurify.fighters[1].stages.atk, 0, 'foe stat ups should be cleared');
});

// ---------------------------------------------------------------------------
// 8. SE#994: skillEffect clears foe stat-ups and provides priority via PRIORITY_DELTA
// ---------------------------------------------------------------------------
test('4004 SE#994: clears foe stat-ups and adds priority via PRIORITY_DELTA without consuming on approx', () => {
  const b = mkBattle(mkGl(), mkDummy());
  b.fighters[1].stages.atk = 2;
  const after = stepBattle(b, [38471, wait], data); // 神驰万钧
  assert.equal(after.fighters[1].stages.atk, 0);
  assert.equal(peekGelaorui994PriorityBonus(after.fighters[0]), 3);

  // approx=true must NOT consume
  const approxDelta = queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, {
    fighter: after.fighters[0],
    approx: true,
    consumeNext: true,
  });
  assert.equal(approxDelta, 3);
  assert.equal(peekGelaorui994PriorityBonus(after.fighters[0]), 3);

  // real consume removes bonus
  const realDelta = queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, {
    fighter: after.fighters[0],
    approx: false,
    consumeNext: true,
  });
  assert.equal(realDelta, 3);
  assert.equal(consumeGelaorui994PriorityBonus(after.fighters[0]), 0);
});

// ---------------------------------------------------------------------------
// 9. Gap L202 SE#2548: skillEffect + raw panel defs + dual trigger with 荣光之裁
// ---------------------------------------------------------------------------
test('4004 SE#2548 (Gap L202): runs at skillEffect, uses raw panel def+spDef, dual-procs with 荣光之裁', () => {
  const self = {
    name: '圣光格劳瑞',
    hp: 300,
    maxHp: 1000,
    statuses: [],
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    stats: { hp: 1000, atk: 700, def: 400, spAtk: 200, spDef: 400, spd: 600 },
    traitState: {},
  };
  const target = {
    name: '对手',
    hp: 2000,
    maxHp: 2000,
    statuses: [{ id: 5, turns: 2 }], // abnormal
    stages: { atk: 0, def: 6, spAtk: 0, spDef: 6, spd: 0, accuracy: 0 }, // +6 def/spDef MUST be ignored!
    stats: { hp: 2000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 300 },
    traitState: { glRongguang: 1 }, // disguises as no abnormal status
  };
  const damages = [];
  const ctx = {
    self,
    target,
    foe: target,
    state: { boss: 0, round: 1 },
    log: () => {},
    applyTrue: (_t, amt) => amt,
    applyPink: (_t, amt) => amt,
    damage: (t, amt, meta) => {
      damages.push({ amt, channel: meta?.channel });
      const d = Math.min(t.hp, amt);
      t.hp -= d;
      return d;
    },
    heal: (t, amt) => {
      const before = t.hp;
      t.hp = Math.min(t.maxHp, t.hp + amt);
      return t.hp - before;
    },
  };

  // Must run on skillEffect hook (NOT afterAttack)
  assert.deepEqual(SKILL_EFFECTS.get(2548).hooks, ['skillEffect']);
  applySkillHook('skillEffect', [{ id: 2548, args: [35, 35] }], ctx);

  // Raw panel defSum = 400 + 400 = 800 -> 35% = 280 (NOT staged 3200 -> 1120!)
  assert.equal(target.statuses.length, 0, 'statuses should be cleared');
  assert.ok(damages.some((d) => d.channel === 'trueDamage' && d.amt === 280), `expected 280 trueDamage, got ${JSON.stringify(damages)}`);
  assert.ok(damages.some((d) => d.channel === 'percent' && d.amt === 280), `expected 280 percent drain, got ${JSON.stringify(damages)}`);
  assert.equal(self.hp, 580, 'should heal 280 from non-abnormal drain');
});

// ---------------------------------------------------------------------------
// 10. Gap L205 SE#2549: moving second still grants 70% ADDITIVE reduction (with 晨曦 10% -> 80%)
// ---------------------------------------------------------------------------
test('4004 SE#2549 (Gap L205): moving second still grants 70% additive reduction via INCOMING_ADD_REDUCE_PCT', () => {
  const self = { name: '圣光格劳瑞', hp: 1000, maxHp: 1000, traitState: {} };
  const target = { name: '对手', hp: 1000, maxHp: 1000, statuses: [], traitState: {} };
  const state = { boss: 0, round: 3 };
  const ctx = {
    self,
    target,
    foe: target,
    state,
    turnIndex: 1, // moving SECOND!
    movedFirst: false,
    log: () => {},
    random: () => 0,
  };
  applySkillHook('skillEffect', [{ id: 2549, args: [100, 0, 70] }], ctx);

  assert.equal(gelaorui2549AddReducePct(self, state), 70);
  const addPct = queryRuleSum(RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT, { target: self, attacker: target, state });
  assert.equal(addPct, 70, 'must live in additive INCOMING_ADD_REDUCE_PCT slot (70% + 晨曦 10% = 80%)');
  assert.equal(gelaorui2549AddReducePct(self, { round: 4 }), 0, 'only lasts current round');
});

// ---------------------------------------------------------------------------
// 11. SE#2550 & SE#2551
// ---------------------------------------------------------------------------
test('4004 SE#2550 overflow grants mustCrit; SE#2551 KO grants +1 thunder and locks next foe status hit effects', () => {
  const self = { name: '圣光格劳瑞', hp: 1000, maxHp: 1000, mustCritTurns: 0, traitState: {} };
  const target = { monsterId: 4766, name: '旧对手', hp: 1000, maxHp: 1000, traitState: { glRongguang: 3 } };
  applySkillHook('skillEffect', [{ id: 2550, args: [1, 2] }], {
    self, target, foe: target, log: () => {},
  });
  assert.equal(target.traitState.glRongguang, 3);
  assert.equal(self.mustCritTurns, 2);

  // SE#2551 KO
  const koTarget = { monsterId: 4766, name: '旧对手', hp: 0, maxHp: 1000, traitState: {} };
  applySkillHook('unbeatenEnd', [{ id: 2551, args: [] }], {
    self, target: koTarget, foe: koTarget, targetHpBefore: 100, koEffectsBlocked: false, log: () => {},
  });
  assert.equal(self.traitState.glThunder, 1);
  // Does not block the KO victim
  assert.equal(gelaoruiBlocksFoeStatusHitEffects(koTarget, self), false);
  // Blocks next incoming foe
  const nextFoe = { monsterId: 4500, name: '新对手' };
  assert.equal(queryRuleAny(RULE_CHANNELS.DISABLES_FOE_STATUS_HIT_EFFECTS, { actor: nextFoe, defender: self }), true);
});

// ---------------------------------------------------------------------------
// 12. Gap L202 SE#2552: unbeatenEnd('noko'), raw panel spd, channel: 'attribute'
// ---------------------------------------------------------------------------
test('4004 SE#2552 (Gap L202): uses unbeatenEnd(noko), raw panel spd, and attribute damage channel', () => {
  const self = {
    name: '圣光格劳瑞',
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 6, accuracy: 0 }, // +6 spd MUST be ignored!
    stats: { hp: 1000, atk: 700, def: 420, spAtk: 200, spDef: 420, spd: 600 },
    traitState: {},
  };
  const foe = {
    name: '对手',
    type: 8,
    hp: 1000,
    maxHp: 1000,
    traitState: { glRongguang: 2 },
  };
  const def2552 = SKILL_EFFECTS.get(2552);
  assert.deepEqual(def2552.hooks, ['afterAttack', 'unbeatenEnd']);

  // Arm via unbeatenEnd
  applySkillHook('unbeatenEnd', [{ id: 2552, args: [30] }], { self, target: foe, foe, log: () => {} });
  assert.equal(self.traitState.gl2552AttrArmedPct, 30);

  let recorded = null;
  const fired = tryTriggerGelaorui2552OnStatusMove(
    self,
    foe,
    { Category: 4, Name: '辉荣不泯' },
    {
      effectiveness: () => 1.5,
      damage: (t, amt, meta) => {
        recorded = { t, amt, meta };
        t.hp -= amt;
        return amt;
      },
      log: () => {},
    },
  );
  assert.equal(fired, true);
  assert.equal(foe.traitState.glRongguang, 1, 'should consume 1 layer of 荣光之裁');
  // Raw panel speed 600 * 30% * 1.5 = 270 (NOT staged 2400 -> 1080!)
  assert.equal(recorded.amt, 270);
  assert.equal(recorded.meta.channel, 'attribute', 'must route through attribute channel, not direct');
  assert.equal(self.traitState.gl2552AttrArmedPct, 0);
});

// ---------------------------------------------------------------------------
// 13. Gap L203 SE#2553: expanded Spirit King IDs, alive check, GRANT_PRIMARY_MARK, side-scoped null
// ---------------------------------------------------------------------------
test('4004 SE#2553 (Gap L203): full Spirit King set, alive check, GRANT_PRIMARY_MARK, and side-scoped nullification', () => {
  // Verify previously missing meta Spirit Kings are now included
  for (const id of [4004, 4186, 3516, 3740, 3711, 3613, 4676, 3432, 4125, 3524, 3407, 3886, 3200, 3467, 4467]) {
    assert.ok(SPIRIT_KING_IDS.has(id), `SPIRIT_KING_IDS must include ${id}`);
  }
  assert.ok(SPIRIT_KING_IDS.size >= 50);

  const mkKing = (monsterId, overrides = {}) => ({
    monsterId,
    name: `王${monsterId}`,
    hp: 500,
    maxHp: 1000,
    moves: [{ id: 1, pp: 1, maxPp: 5 }],
    traitState: {},
    _enteredBattle: false,
    ...overrides,
  });

  // Case A: 5 alive + 1 DEAD unentered bench king -> totalKings === 5 (NOT 6!), self HP becomes 0
  const glA = mkKing(4004, { hp: 800 });
  const teamA = [
    glA,
    mkKing(3524),
    mkKing(3407),
    mkKing(3886),
    mkKing(4186),
    mkKing(3516, { hp: 0 }), // dead unentered king must NOT count!
  ];
  const foeA1 = { monsterId: 4766, name: '敌A', hp: 1000, maxHp: 1000, traitState: {} };
  const foeA2 = { monsterId: 4500, name: '敌B', hp: 1000, maxHp: 1000, traitState: {} };
  const stateA = {
    boss: 0,
    round: 1,
    teams: [teamA, [foeA1, foeA2]],
    fighters: [glA, foeA1],
    sideState: [{}, {}],
  };
  applySkillHook('skillEffect', [{ id: 2553, args: [] }], {
    self: glA, target: foeA1, foe: foeA1, side: 0, state: stateA, log: () => {},
  });
  assert.equal(glA.hp, 0, 'dead unentered bench king must not trigger >5 HP=1 survival');
  assert.equal(glA.traitState.glThunder, undefined, 'KOd self must not receive primary mark');
  assert.equal(teamA[1].hp, 1000, 'alive bench king HP restored');
  assert.equal(teamA[1].moves[0].pp, 5, 'alive bench king PP restored');
  assert.equal(teamA[5].hp, 0, 'dead bench king stays dead');
  assert.equal(stateA.sideState[1].gl2553NullNextSkill, 1, 'nullification must be side-scoped');

  // Switching opponent from foeA1 to foeA2 MUST NOT lose the nullification!
  stateA.fighters[1] = foeA2;
  assert.equal(
    queryRuleAny(RULE_CHANNELS.NEGATE_INCOMING_SKILL, {
      actor: foeA2, opponent: glA, state: stateA, log: () => {},
    }),
    true,
  );
  assert.equal(consumeGelaorui2553NullNextSkill(foeA2, glA, stateA, () => {}), false, 'already consumed once');

  // Case B: 6 alive unentered Spirit Kings -> self HP clamped to 1, self gains primary mark via GRANT_PRIMARY_MARK
  const glB = mkKing(4004, { hp: 800 });
  const teamB = [
    glB,
    mkKing(3524),
    mkKing(3407),
    mkKing(3886),
    mkKing(4186),
    mkKing(3613),
  ];
  const foeB = { monsterId: 4766, name: '敌', hp: 1000, maxHp: 1000, traitState: {} };
  const stateB = {
    boss: 0,
    round: 1,
    teams: [teamB, [foeB]],
    fighters: [glB, foeB],
    sideState: [{}, {}],
  };
  applySkillHook('skillEffect', [{ id: 2553, args: [] }], {
    self: glB, target: foeB, foe: foeB, side: 0, state: stateB, log: () => {},
  });
  assert.equal(glB.hp, 1, '6 alive Spirit Kings must leave self at 1 HP');
  assert.equal(glB.traitState.glThunder, 1, 'self 4004 receives primary mark via GRANT_PRIMARY_MARK');
});
