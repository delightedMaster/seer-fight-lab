/**
 * M3-A Decoupled Primitives, §10 Phase, SYS-05/07/09/10/11/12/13 & Static Guardrails Regression Suite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { clearStatuses, resetStatuses, hasStatusImmunity } from '../../statuses.mjs';
import { breakShield, clearFoeStatUps, isBenchActive } from '../../effects/ops.mjs';
import { STAY_STATE_KEYS } from '../../traits/spirit-helpers.mjs';
import { RULE_CHANNELS, registerRule, unregisterRule } from '../../kernel/rule-center.mjs';
import { runStaticAudit } from '../../audit-static.mjs';

const data = loadData({ dataRoot: defaultDataRoot() });

const STATS = { hp: 1200, atk: 360, def: 260, spAtk: 360, spDef: 260, spd: 300 };

function mkMove(id, overrides = {}) {
  return {
    ID: id,
    Name: `m${id}`,
    Category: 1,
    Type: 1,
    MaxPP: 20,
    Power: 80,
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    AtkNum: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...overrides,
  };
}

function miniData(moves, monsters = null) {
  return {
    moves,
    effects: [],
    types: data.types,
    relations: data.relations,
    monsters: monsters || [1, 2].map((ID) => ({
      ID,
      DefName: `p${ID}`,
      Type: 1,
      stats: STATS,
      regularMoveIds: moves.map((m) => m.ID),
      fifthMoveIds: [],
    })),
  };
}

test('M3-A SYS-13: clearStatuses invokes resolveStatusEnd (4677 mark & SE#2577 expireKill) without natural-expiry evolution; evolve:true evolves; resetStatuses is silent', () => {
  let killedDmg = 0;
  const f = {
    name: 'Test',
    monsterId: 4677,
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    statuses: [{ id: 16, turns: 2 }], // 冰封
    effects: [{ id: 2577, turns: 2, spec: { op: 'statusExpireKill', statusId: 16, targetHp: 0 } }],
    traitState: {},
  };
  const removed = clearStatuses(f, { round: 3, random: () => 0.1, log: () => {}, damage: (_t, amt) => { killedDmg += amt; return amt; } });
  assert.equal(removed.length, 1);
  assert.equal(f.traitState['star:statusEndedRound']?.b, 3, 'clearStatuses must trigger resolveStatusEnd 4677 mark');
  assert.equal(killedDmg, 1000, 'clearStatuses must trigger SE#2577 statusExpireKill');
  assert.equal(f.statuses.length, 0, 'in-battle cleanse must NOT evolve 冰封 into 冻伤 (verified by live captures)');
  assert.equal(f.stages.spd, 0, 'in-battle cleanse must NOT apply natural-expiry spd -1');

  const fEvolve = {
    name: 'TestEvolve',
    monsterId: 4677,
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    statuses: [{ id: 16, turns: 2 }],
    effects: [],
    traitState: {},
  };
  clearStatuses(fEvolve, { round: 3, random: () => 0.1, log: () => {}, damage: () => 0 }, { evolve: true });
  assert.ok(fEvolve.statuses.some((s) => s.id === 2), 'evolve:true triggers natural-expiry 冰封->冻伤');
  assert.equal(fEvolve.stages.spd, -1);

  const f2 = {
    name: 'Test2',
    monsterId: 4677,
    hp: 1000,
    maxHp: 1000,
    stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 },
    statuses: [{ id: 16, turns: 2 }],
    effects: [],
    traitState: {},
  };
  resetStatuses(f2);
  assert.equal(f2.statuses.length, 0);
  assert.equal(f2.traitState['star:statusEndedRound'], undefined, 'resetStatuses must NOT trigger resolveStatusEnd');
});

test('M3-A SYS-10: breakShield fires procShieldBreakAuras (SE#1751 fixed dmg on SE#2353 consume)', () => {
  const self = {
    name: 'Self',
    monsterId: 3586,
    hp: 1000,
    maxHp: 1000,
    shield: 300,
    effects: [{ id: 1751, kind: 'turn', turns: null, hits: null, spec: { op: 'onShieldBreak', fixed: 250, chance: 0, statusId: null } }],
  };
  const foe = { name: 'Foe', monsterId: 1, hp: 1000, maxHp: 1000, shield: 0, effects: [] };
  let dealtFixed = 0;
  const ctx = {
    random: () => 0.99,
    log: () => {},
    applyPink: (_t, amt) => amt,
    damage: (t, amt, meta) => {
      if (meta?.channel === 'fixed') dealtFixed += amt;
      t.hp = Math.max(0, t.hp - amt);
      return amt;
    },
  };
  const prev = breakShield(self, foe, ctx);
  assert.equal(prev, 300);
  assert.equal(self.shield, 0);
  assert.equal(dealtFixed, 250, 'breakShield must trigger onShieldBreak fixed damage');
});

test('M3-A SYS-05: clearFoeStatUps respects RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP & fires procStatUpClearedAuras once', () => {
  const ruleKey = 'test:m3a:blockClear';
  let auraCalls = 0;
  const auraKey = 'test:m3a:onClearAura';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, auraKey, () => { auraCalls += 1; return true; });
  try {
    const attacker = { name: 'Atk', hp: 1000, maxHp: 1000, stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 }, effects: [] };
    const victim = { name: 'Vic', hp: 1000, maxHp: 1000, stages: { atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 }, effects: [] };
    const ctxBlocked = {
      self: attacker,
      target: victim,
      blocksClearStatUp: () => true,
      log: () => {},
    };
    const rBlocked = clearFoeStatUps(ctxBlocked, victim);
    assert.equal(rBlocked.blocked, true);
    assert.equal(victim.stages.atk, 2, 'blocked clearFoeStatUps must leave stages intact');
    assert.equal(auraCalls, 0);

    const ctxAllowed = { self: attacker, target: victim, blocksClearStatUp: () => false, log: () => {} };
    const rOk = clearFoeStatUps(ctxAllowed, victim);
    assert.equal(rOk.changed, true);
    assert.equal(rOk.count, 2);
    assert.equal(victim.stages.atk, 0);
    assert.equal(victim.stages.def, 0);
    assert.equal(auraCalls, 1, 'clearFoeStatUps must fire ON_STAT_UP_CLEARED exactly once');
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, ruleKey);
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, auraKey);
  }
});

test('M3-A SYS-05: SE#3 runs in skillEffect (before red HP commit & before afterAttack)', () => {
  // SE#3 clears self stat-downs in skillEffect, so even when the attack KOs defender,
  // self's stat-down is cleared in skillEffect (and logged before the attack's damage commit).
  const mClear = mkMove(90002, { Power: 150, SideEffect: [3], SideEffectArg: [] });
  const mWait = mkMove(90003, { Category: 4, Power: 0 });
  const mPad1 = mkMove(90004, { Category: 4, Power: 0 });
  const mPad2 = mkMove(90005, { Category: 4, Power: 0 });
  const d = miniData([mClear, mWait, mPad1, mPad2]);

  const b = createBattle({ seed: 7, fighters: [
    { monsterId: 1, moveIds: [90002, 90003, 90004, 90005], stats: STATS },
    { monsterId: 2, moveIds: [90002, 90003, 90004, 90005], stats: { ...STATS, hp: 50 } },
  ] }, d);
  b.fighters[0].stages.atk = -4;
  const s = stepBattle(b, [90002, 90003], d);
  assert.equal(s.fighters[0].stages.atk, 0, 'SE#3 must clear atk -4');
  const texts = s.events.map((e) => e.text);
  const clearIdx = texts.findIndex((t) => t.includes('能力下降被清除'));
  const dmgIdx = texts.findIndex((t) => t.includes('伤害'));
  assert.ok(clearIdx >= 0 && dmgIdx >= 0 && clearIdx < dmgIdx, `SE#3 (idx ${clearIdx}) must resolve in skillEffect BEFORE damage commit (idx ${dmgIdx}): ${JSON.stringify(texts)}`);
});

test('M3-A SYS-13 §10: SE#1128 evaluates KO at §10 unbeatenEnd (triggers when afterAttack pink kills foe)', () => {
  // Move with low red power + SE#1128 (KO -> foe next 1 attack blocked) + SE#29 (afterAttack fixed 500 dmg)
  const mKoViaPink = mkMove(90010, { Power: 40, SideEffect: [1128, 29], SideEffectArg: [1, 500] });
  const mWait = mkMove(90011, { Category: 4, Power: 0 });
  const mPad1 = mkMove(90012, { Category: 4, Power: 0 });
  const mPad2 = mkMove(90013, { Category: 4, Power: 0 });
  const d = miniData([mKoViaPink, mWait, mPad1, mPad2]);

  const b = createBattle({ seed: 11, fighters: [
    { monsterId: 1, moveIds: [90010, 90011, 90012, 90013], stats: STATS },
    { monsterId: 2, moveIds: [90010, 90011, 90012, 90013], stats: { ...STATS, hp: 400 } },
  ] }, d);
  // Red hit won't kill 400 HP (power 40 ~ 120 dmg), afterAttack SE#29 fixed 500 kills -> §10 SE#1128 must trigger!
  const next = stepBattle(b, [90010, 90011], d);
  assert.equal(next.fighters[1].hp, 0, 'afterAttack fixed damage should KO defender');
  assert.ok(
    next.fighters[0].effects.some((e) => e.id === 1128 && e.spec?.op === 'blockAttack'),
    'SE#1128 must evaluate KO at §10 and grant blockAttack even when KO came from afterAttack pink damage',
  );
});

test('M3-A SYS-09/12: hasStatusImmunity honors spec.op=immuneStatus, isBenchActive excludes vanished, stay keys registered', () => {
  assert.equal(hasStatusImmunity({ effects: [{ id: 999, turns: 1, spec: { op: 'immuneStatus' } }] }), true);
  assert.equal(hasStatusImmunity({ effects: [{ id: 999, turns: 1, delay: 1, spec: { op: 'immuneStatus' } }] }), false);
  assert.equal(isBenchActive({ hp: 100, vanished: false }), true);
  assert.equal(isBenchActive({ hp: 100, vanished: true }), false);
  assert.equal(isBenchActive({ hp: 0, vanished: false }), false);
  assert.ok(STAY_STATE_KEYS.has('flag:gaiaActed'), '3056 flag:gaiaActed must be registered in STAY_STATE_KEYS');
  assert.ok(STAY_STATE_KEYS.has('used:2504'), '3432 used:2504 must be registered in STAY_STATE_KEYS');
  assert.ok(STAY_STATE_KEYS.has('iceCurseTurns'), '4942 iceCurseTurns must be registered in STAY_STATE_KEYS');
});

test('M3-A static guardrails: all 5 new audit-static checks pass with 0 violations', () => {
  const report = runStaticAudit();
  assert.deepEqual(report.rawStatusClearViolations, []);
  assert.deepEqual(report.rawShieldClearViolations, []);
  assert.deepEqual(report.ampBoolArgViolations, []);
  assert.deepEqual(report.missingSkillGateViolations, []);
  assert.deepEqual(report.monsterIdHardcodeViolations, []);
  assert.equal(report.ok, true);
});
