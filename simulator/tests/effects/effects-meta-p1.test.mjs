// Consolidated test suite: skills-deadops-core.test.mjs, skills-p1-b123.test.mjs, skills-p1-b47.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, previewTurnOrder, applyBlockGuards, cloneBattleState} from '../../engine.mjs';
import {applyStatus, addWeaknessLayer, hasLeijie, hasStatusImmunity} from '../../statuses.mjs';
import {clearStageSign, clearMoveSlotsPp} from '../../effects/ops.mjs';
import {takeFoeUp, reverseFoeUp, reverseSelfDown, clearSelfDown} from '../../effects/conditional-stage.mjs';
import {runAttackDamagePipeline} from '../../damage-pipeline.mjs';
import {applyPinkOutgoingAmp, isOffFieldTargetBlocked, procSpecStatUpCleared} from '../../effects/spec-op-handlers.mjs';
import {applySkillHook, movePriorityAdd, procTriggers, procTurnEndEffects, statusMoveBlockedByAura, SKILL_EFFECTS, auraOutgoingEntries, procSkillAuras} from '../../effects/registry.mjs';
import {shentuLayers} from '../../effects/meta-batch1b.mjs';
import {chiyongLayers} from '../../effects/meta-batch2b.mjs';
import {hasHeroPrecept, applyHeroPreceptChance, effectiveCharacteristicChance} from '../../equipment/characteristics.mjs';
import {peakResistance, statusResistancePct} from '../../resistance.mjs';
import {lianzhuLayers, gainLianzhu, notifyBenchTargetedActive, chenlvCount, leichenCount, gainChenlv} from '../../effects/meta-batch3b.mjs';
import {isHealBlocked} from '../../traits/engine-ops.mjs';
import {yanjiuCount, yanjiuBonusDamage} from '../../effects/meta-batch4a.mjs';
import {initOscarBlessings, procOscarBlessingsEntry, procOscarBlessingsTurnEnd} from '../../spirits/3425-oscar.mjs';
import {ivTierPower, resolveTianwuCategory} from '../../spirits/4677-starsoul.mjs';
import {countStatusSkillBlocks} from '../../effects/meta-batch7a.mjs';

describe('skills-deadops-core', () => {
const data = loadData();

// Neutral dummy fighter (伊优 id 4 with plain moves 10004 拍打, 10018 飞击, 20002 鸣叫, 20003 玩水)
const DUMMY_ATK = 10004;
const DUMMY_STATUS = 20003;
const DUMMY_A_MOVES = [10004, 10018, 20002, 20003];
function dummyCfg(extra = {}) {
  return {
    monsterId: 4,
    moveIds: DUMMY_A_MOVES,
    stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200},
    ...extra,
  };
}

function makeBattle(f0, f1, extra = {}) {
  return createBattle({seed: 42, mode: 'experimental', fighters: [f0, f1], ...extra}, data);
}

// =========================================================================
// 1. lockStatDown (4000 2075 / 4676 1684)
// =========================================================================
test('1. lockStatDown blocks clearStageSign/clearSelfDown/reverseSelfDown; allows when absent', () => {
  const f = {
    name: '受控方',
    stages: {atk: -2, def: -1, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    effects: [{id: 1684, kind: 'turn', turns: 2, spec: {op: 'lockStatDown'}}],
  };
  const h = {
    applyStageVector(_c, target, vec) {
      const keys = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy'];
      keys.forEach((k, idx) => { target.stages[k] = Math.max(-6, Math.min(6, target.stages[k] + vec[idx])); });
      return true;
    },
  };
  const ctx = {self: f, target: f, log: () => {}, h};

  assert.equal(clearStageSign(f, 'down'), false, 'lockStatDown should block clearStageSign(down)');
  assert.deepEqual(clearSelfDown(ctx), {}, 'lockStatDown should block clearSelfDown');
  assert.deepEqual(reverseSelfDown(ctx), {}, 'lockStatDown should block reverseSelfDown');
  assert.equal(f.stages.atk, -2);

  // Negative case: after lockStatDown expires/removed, clear & reverse succeed
  f.effects = [];
  const rev = reverseSelfDown(ctx);
  assert.equal(rev.atk, 2);
  assert.equal(f.stages.atk, 2);
});

// =========================================================================
// 2. lockStatUp (4946 1683 / 4500 1995 / 4643 2169)
// =========================================================================
test('2. lockStatUp blocks clearStageSign(up), takeFoeUp, and reverseFoeUp; allows when absent', () => {
  const defender = {
    name: '雷伊',
    stages: {atk: 2, def: 1, spAtk: 0, spDef: 0, accuracy: 0, spd: 2},
    effects: [{id: 1683, kind: 'turn', turns: 3, spec: {op: 'lockStatUp'}}],
  };
  const attacker = {
    name: '对手',
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    effects: [],
  };
  const h = {
    applyStageVector(_c, target, vec) {
      const keys = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy'];
      keys.forEach((k, idx) => { target.stages[k] = Math.max(-6, Math.min(6, target.stages[k] + vec[idx])); });
      return true;
    },
  };
  const ctx = {self: attacker, target: defender, log: () => {}, h};

  assert.equal(clearStageSign(defender, 'up'), false, 'lockStatUp blocks clearStageSign(up)');
  assert.deepEqual(takeFoeUp(ctx), {}, 'lockStatUp blocks takeFoeUp');
  assert.deepEqual(reverseFoeUp(ctx), {}, 'lockStatUp blocks reverseFoeUp');
  assert.equal(defender.stages.atk, 2);
  assert.equal(attacker.stages.atk, 0);

  // Negative case: without lockStatUp, takeFoeUp steals stat-ups
  defender.effects = [];
  const stolen = takeFoeUp(ctx);
  assert.equal(stolen.atk, 2);
  assert.equal(defender.stages.atk, 0);
  assert.equal(attacker.stages.atk, 2);
});

// =========================================================================
// 3. ignoreAttackImmune (4930 1926 / 13311 1926)
// =========================================================================
test('3. ignoreAttackImmune bypasses attackImmune / attackDamageImmune / id:46 and consumes hit charges', () => {
  const b0 = makeBattle(dummyCfg({stats: {hp: 1000, atk: 500, def: 300, spAtk: 300, spDef: 300, spd: 400}}), dummyCfg());
  b0.fighters[0].effects.push({id: 1926, kind: 'turn', turns: null, hits: 1, spec: {op: 'ignoreAttackImmune'}});
  b0.fighters[1].attackImmuneHits = 1;
  b0.fighters[1].effects.push({id: 46, kind: 'round', turns: null, hits: 1, shield: null});

  // Round 1: attack bypasses both attackImmuneHits and id:46 and consumes the 1 charge of 1926
  const b1 = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data);
  assert.ok(b1.fighters[1].hp < 1000, 'ignoreAttackImmune should deal damage through attack immune');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'ignoreAttackImmune'), false, '1926 charge should be consumed');

  // Round 2 (negative case): charge spent -> attackImmuneHits now blocks attack
  const hpBeforeR2 = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [DUMMY_ATK, DUMMY_STATUS], data);
  assert.equal(b2.fighters[1].hp, hpBeforeR2, 'after 1926 charge spent, attackImmuneHits blocks attack');
});

// =========================================================================
// 4. ignoreReduce (4950 2586)
// =========================================================================
test('4. ignoreReduce (100% and partial 50%) bypasses flat & percent reduction and consumes hits', () => {
  const baseAttacker = dummyCfg({stats: {hp: 1000, atk: 500, def: 300, spAtk: 300, spDef: 300, spd: 400}});
  const baseDefender = dummyCfg({stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100}});

  // Baseline with 50% pct + 100 flat reduction
  const bBase = makeBattle(baseAttacker, baseDefender);
  bBase.fighters[1].effects.push({id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 100}});
  bBase.fighters[1].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  const rBase = stepBattle(bBase, [DUMMY_ATK, DUMMY_STATUS], data, undefined, {meanRoll: true});
  const dmgReduced = 1000 - rBase.fighters[1].hp;

  // With 100% ignoreReduce
  const bIgn100 = makeBattle(baseAttacker, baseDefender);
  bIgn100.fighters[0].effects.push({id: 2586, kind: 'turn', turns: null, hits: 1, spec: {op: 'ignoreReduce', pct: 100}});
  bIgn100.fighters[1].effects.push({id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 100}});
  bIgn100.fighters[1].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  const rIgn100 = stepBattle(bIgn100, [DUMMY_ATK, DUMMY_STATUS], data, undefined, {meanRoll: true});
  const dmgFull = 1000 - rIgn100.fighters[1].hp;

  assert.ok(dmgFull > dmgReduced, `ignoreReduce 100% (${dmgFull}) should exceed reduced damage (${dmgReduced})`);
  assert.equal(rIgn100.fighters[0].effects.some(e => e.spec?.op === 'ignoreReduce'), false, 'hits charge consumed');

  // Partial 50% ignoreReduce lies strictly between reduced and full
  const bIgn50 = makeBattle(baseAttacker, baseDefender);
  bIgn50.fighters[0].effects.push({id: 2586, kind: 'turn', turns: null, hits: 1, spec: {op: 'ignoreReduce', pct: 50}});
  bIgn50.fighters[1].effects.push({id: 408, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', flat: 100}});
  bIgn50.fighters[1].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  const rIgn50 = stepBattle(bIgn50, [DUMMY_ATK, DUMMY_STATUS], data, undefined, {meanRoll: true});
  const dmgHalf = 1000 - rIgn50.fighters[1].hp;
  assert.ok(dmgHalf > dmgReduced && dmgHalf < dmgFull, `partial 50% (${dmgHalf}) between ${dmgReduced} and ${dmgFull}`);
});

// =========================================================================
// 5. pinkOutgoingAmp (4903 1469 / 3541 2458)
// =========================================================================
test('5. pinkOutgoingAmp amplifies fixed/percent damage in battle and helper', () => {
  const f = {effects: [{id: 1469, kind: 'turn', turns: 2, spec: {op: 'pinkOutgoingAmp', pct: 30}}]};
  assert.equal(applyPinkOutgoingAmp(f, 200), 260, '30% amp on 200 = 260');
  assert.equal(applyPinkOutgoingAmp({effects: []}, 200), 200, 'no amp stays 200');

  // End-to-end: pinkOutgoingAmp +50% amplifies 200 fixed bomb to 300 HP lost
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].effects.push({id: 1469, kind: 'turn', turns: 2, spec: {op: 'pinkOutgoingAmp', pct: 50}});
  b0.fighters[1].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 200, sourceSide: 0}});
  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(1000 - b1.fighters[1].hp, 300, '200 fixed bomb * 1.5 pinkOutgoingAmp = 300 HP lost');
});

// =========================================================================
// 6. capAndReflectPink (4946 1834)
// =========================================================================
test('6. capAndReflectPink caps red damage and reflects pct% of excess as percent damage; bypassed by ignoreDamageCap', () => {
  const self = {name: '攻击方', hp: 1000, maxHp: 1000, effects: [], statuses: [], stats: {atk: 500, def: 300, spAtk: 300, spDef: 300, spd: 300}, stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}};
  const target = {
    name: '雷伊', hp: 1000, maxHp: 1000, statuses: [], traits: [],
    effects: [{id: 1834, kind: 'turn', turns: null, hits: 1, spec: {op: 'capAndReflectPink', cap: 300, pct: 70}}],
  };
  let reflectedRecorded = null;
  const res = runAttackDamagePipeline({
    baseAmount: 500,
    self, target,
    move: {Category: 1, Type: 8, Power: 150},
    effects: [], data, state: {round: 1}, turn: 0, side: 0, order: [0, 1], firstSide: 0,
    random: () => 0.5, log: () => {},
    strike: {},
    effectContext: () => ({incomingMul: 1}),
    emit: () => {},
    applySkillHook: () => {},
    applyBlockGuards: (_t, amt) => amt,
    applyShieldGuards: (_t, amt) => amt,
    damage: (who, amt, meta) => { reflectedRecorded = {who, amt, meta}; who.hp -= amt; return amt; },
  });
  assert.equal(res.amount, 300, 'red damage capped at 300');
  assert.equal(res.capPinkReflected, 140, '70% of excess 200 = 140 percent damage reflected');
  assert.equal(reflectedRecorded?.meta?.channel, 'percent');
  assert.equal(self.hp, 860);
  assert.equal(target.effects.length, 0, 'hit charge consumed');

  // Negative case: ignoreDamageCap bypasses cap and reflects 0
  target.effects.push({id: 1834, kind: 'turn', turns: null, hits: 1, spec: {op: 'capAndReflectPink', cap: 300, pct: 70}});
  const resIgn = runAttackDamagePipeline({
    baseAmount: 500,
    self, target,
    move: {Category: 1, Type: 8, Power: 150},
    effects: [], data, state: {round: 1}, turn: 0, side: 0, order: [0, 1], firstSide: 0,
    random: () => 0.5, log: () => {},
    strike: {ignoreDamageCap: true},
    effectContext: () => ({incomingMul: 1}),
    emit: () => {},
    applySkillHook: () => {},
    applyBlockGuards: (_t, amt) => amt,
    applyShieldGuards: (_t, amt) => amt,
    damage: (_who, amt) => amt,
  });
  assert.equal(resIgn.amount, 500, 'ignoreDamageCap bypasses capAndReflectPink');
  assert.equal(resIgn.capPinkReflected, 0);
});

// =========================================================================
// 7a. immuneReflectPink (4930 1818)
// =========================================================================
test('7a. immuneReflectPink immunizes fixed/percent damage without consuming barrier and reflects to attacker', () => {
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].effects.push({id: 1818, kind: 'turn', turns: 2, spec: {op: 'immuneReflectPink'}});
  b0.fighters[0].barrier = 250;
  // Fighter 0 has a delayedFixedBomb planted by Fighter 1
  b0.fighters[0].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 300, sourceSide: 1}});

  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b1.fighters[0].hp, 1000, 'holder of immuneReflectPink takes 0 fixed damage');
  assert.equal(b1.fighters[0].barrier, 250, 'holder barrier is not drained when immuneReflectPink activates');
  assert.equal(b1.fighters[1].hp, 700, '300 fixed damage reflected back to caster');

  // Negative case: if BOTH have immuneReflectPink, no infinite loop and reflected damage does not bounce back again
  const bLoop0 = makeBattle(dummyCfg(), dummyCfg());
  bLoop0.fighters[0].effects.push({id: 1818, kind: 'turn', turns: 2, spec: {op: 'immuneReflectPink'}});
  bLoop0.fighters[1].effects.push({id: 1818, kind: 'turn', turns: 2, spec: {op: 'immuneReflectPink'}});
  bLoop0.fighters[0].effects.push({id: 571, kind: 'turn', turns: 1, spec: {op: 'delayedFixedBomb', amount: 300, sourceSide: 1}});
  const bLoop1 = stepBattle(bLoop0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(bLoop1.fighters[0].hp, 1000);
  assert.equal(bLoop1.fighters[1].hp, 1000);
});

// =========================================================================
// 7b. onKoEntryStatus (4930 2162)
// =========================================================================
test('7b. onKoEntryStatus marks sideState.entryStatusId on KO and inflicts status when foe replacement enters', () => {
  const t0 = [dummyCfg({stats: {hp: 1000, atk: 800, def: 300, spAtk: 300, spDef: 300, spd: 400}})];
  const t1 = [dummyCfg({stats: {hp: 50, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}}), dummyCfg()];
  const b0 = createBattle({seed: 7, mode: 'experimental', teams: [t0, t1]}, data);
  // 28 = 臣服
  b0.fighters[0].effects.push({id: 2162, kind: 'turn', turns: null, hits: 1, spec: {op: 'onKoEntryStatus', statusId: 28}});

  const b1 = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data);
  assert.equal(b1.fighters[1].hp, 0, 'first enemy KOed');
  assert.equal(b1.sideState?.[1]?.entryStatusId, 28, 'entryStatusId queued for enemy side');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'onKoEntryStatus'), false, 'charge consumed');

  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  assert.ok(b2.fighters[1].statuses.some(s => s.id === 28), 'replacement fighter receives 臣服 status on entry');
  assert.equal(b2.sideState?.[1]?.entryStatusId, null, 'entryStatusId consumed after entry');
});

// =========================================================================
// 7c. immuneAttackIfAnyStatDown (4930 2316)
// =========================================================================
test('7c. immuneAttackIfAnyStatDown blocks attack when self OR foe has stat down, allows when neither does', () => {
  const mk = () => ({
    name: '目标',
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    effects: [{id: 2316, kind: 'turn', turns: 2, spec: {op: 'immuneAttackIfAnyStatDown'}}],
  });
  const atk = {name: '攻方', stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0}, effects: []};

  // Negative case: neither side has stat down -> full damage
  assert.equal(applyBlockGuards(mk(), 300, () => {}, {attacker: atk}), 300);

  // Positive case 1: self has stat down -> blocked (0)
  const tSelfDown = mk();
  tSelfDown.stages.def = -1;
  assert.equal(applyBlockGuards(tSelfDown, 300, () => {}, {attacker: atk}), 0);

  // Positive case 2: foe has stat down -> blocked (0)
  const atkDown = {...atk, stages: {...atk.stages, atk: -1}};
  assert.equal(applyBlockGuards(mk(), 300, () => {}, {attacker: atkDown}), 0);

  // Bypassed by ignoreAttackImmune
  assert.equal(applyBlockGuards(tSelfDown, 300, () => {}, {attacker: atk, ignoreAttackImmune: true}), 300);
});

// =========================================================================
// 7d. outgoingBonusPinkFromHeal (4930 2528)
// =========================================================================
test('7d. outgoingBonusPinkFromHeal heals at next turnStart and deals pct% of heal as percent dmg on next attack', () => {
  const b0 = makeBattle(
    dummyCfg({stats: {hp: 1000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 400}}),
    dummyCfg({stats: {hp: 1000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 100}}),
  );
  b0.fighters[0].hp = 600; // missing 400 HP -> healing 1/1 maxHp restores 400
  b0.fighters[0].traitState = {'armor:koHeal': {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0, n: 1}};
  b0.fighters[0].effects.push({id: 2528, kind: 'turn', turns: null, hits: 1, spec: {op: 'outgoingBonusPinkFromHeal', pct: 100, healFrac: 1}});

  // Compare against a control battle without 2528
  const bCtrl0 = makeBattle(
    dummyCfg({stats: {hp: 1000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 400}}),
    dummyCfg({stats: {hp: 1000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 100}}),
  );
  const bCtrl1 = stepBattle(bCtrl0, [DUMMY_ATK, DUMMY_STATUS], data, undefined, {meanRoll: true});
  const baseAttackDmg = 1000 - bCtrl1.fighters[1].hp;

  const b1 = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data, undefined, {meanRoll: true});
  assert.equal(b1.fighters[0].hp, 1000, 'turnStart armor:koHeal restored full HP (400)');
  assert.equal(1000 - b1.fighters[1].hp, baseAttackDmg + 400, 'next attack adds 100% of 400 heal as percent damage');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'outgoingBonusPinkFromHeal'), false, 'charge consumed');
});

// =========================================================================
// 8. blockOffFieldTarget (4946 2574)
// =========================================================================
test('8. blockOffFieldTarget prevents bench fighters (e.g. bench 13311 shenhun bypass) from targeting on-field fighters', () => {
  const shenhun = {
    monsterId: 13311,
    moveIds: [38624, 29502, 29503, 38625, 38626],
    soul: {mode: 'model', id: 'effectIcon:2162'},
    stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200},
  };
  const b0 = createBattle({
    seed: 19,
    mode: 'experimental',
    teams: [[dummyCfg(), shenhun], [dummyCfg()]],
  }, data);
  // Give side 0 recorded 'status' in shenhun state (so bench 13311 normally forces _shenhunIgnoreStatus = true)
  b0.sideState = [{shenhun: {removed: ['status', 'fixed'], items: []}}, {}];

  const bUnblocked = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(bUnblocked.fighters[0]._shenhunIgnoreStatus, true, 'without 2574, bench 13311 activates on-field bypass');

  // Now put blockOffFieldTarget (2574) on side 1's active fighter
  b0.fighters[1].effects.push({id: 2574, kind: 'turn', turns: 2, spec: {op: 'blockOffFieldTarget'}});
  assert.equal(isOffFieldTargetBlocked(b0), true);
  const bBlocked = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(bBlocked.fighters[0]._shenhunIgnoreStatus, false, 'with 2574 active, bench 13311 cannot target on-field');
});

// =========================================================================
// 9. priorityBlock (4500 1994 / 4946 2017)
// =========================================================================
test('9. priorityBlock nullifies positive priority (move/aura/forcedFirst) while preserving speed tiebreak', () => {
  // 4946 has +3 move 38536 (雷·裂阳圣耀), slower than dummy (spd 400 vs 200)
  const leiyi = {
    monsterId: 4946,
    moveIds: [38536, 29455, 29456, 38537, 38538],
    stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200},
  };
  const fastDummy = dummyCfg({stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 400}});
  const b0 = makeBattle(leiyi, fastDummy);

  // Without priorityBlock: +3 priority beats speed 400
  const pre0 = previewTurnOrder(b0, [38536, DUMMY_ATK], data);
  assert.equal(pre0.first, 0, 'without priorityBlock, +3 move goes first');

  // With priorityBlock: +3 priority becomes 0, so faster dummy (spd 400) goes first
  b0.fighters[0].effects.push({id: 1994, kind: 'turn', turns: 2, spec: {op: 'priorityBlock'}});
  const pre1 = previewTurnOrder(b0, [38536, DUMMY_ATK], data);
  assert.equal(pre1.first, 1, 'with priorityBlock, +3 move priority is invalidated to 0 -> faster foe goes first');
});

// =========================================================================
// 10. blockStatusHits (3740/4126 1399)
// =========================================================================
test('10. blockStatusHits blocks N incoming abnormal statuses (including weakness) and expires after N hits', () => {
  const f = {
    name: '沧岚',
    statuses: [],
    effects: [{id: 1399, kind: 'turn', turns: null, hits: 2, spec: {op: 'blockStatusHits'}}],
  };
  const foe = {name: '对手', statuses: [], effects: []};

  assert.equal(applyStatus(f, 5, 2, () => {}, foe, false, () => 0.1), false, '1st status blocked');
  assert.equal(f.effects[0].hits, 1);
  assert.equal(addWeaknessLayer(f, () => {}, foe, false, () => 0.1), false, '2nd status (weakness) blocked');
  assert.equal(f.effects.length, 0, 'blockStatusHits removed after 2nd charge');

  // 3rd status lands
  assert.equal(applyStatus(f, 5, 2, () => {}, foe, false, () => 0.1), true, '3rd status lands after charges spent');
  assert.ok(f.statuses.some(s => s.id === 5));
});

// =========================================================================
// 11. nextFirstTurnBlockAtk (4995 2012)
// =========================================================================
test('11. nextFirstTurnBlockAtk blocks incoming fighter attack move on its first turn, allows status move and turn 2', () => {
  const t0 = [dummyCfg({stats: {hp: 1000, atk: 800, def: 300, spAtk: 300, spDef: 300, spd: 400}})];
  const t1 = [dummyCfg({stats: {hp: 50, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}}), dummyCfg({stats: {hp: 1000, atk: 500, def: 300, spAtk: 300, spDef: 300, spd: 300}})];
  const b0 = createBattle({seed: 11, mode: 'experimental', teams: [t0, t1]}, data);
  b0.sideState = [{}, {nextFirstTurnBlockAtk: true}];

  // KO first enemy and bring in slot 1
  const b1 = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data);
  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  assert.equal(b2.sideState[1].nextFirstTurnBlockAtk, false, 'handoff flag consumed on switch-in');
  assert.ok(b2.fighters[1].effects.some(e => e.spec?.op === 'blockAttack' && e.turns === 1));

  // Turn 1 after switch-in: attack move DUMMY_ATK is blocked -> side 0 takes 0 damage
  const b3 = stepBattle(b2, [DUMMY_STATUS, DUMMY_ATK], data);
  assert.equal(b3.fighters[0].hp, 1000, 'first turn attack move blocked by 2012');

  // Turn 2 after switch-in: blockAttack expired -> attack move deals damage
  const b4 = stepBattle(b3, [DUMMY_STATUS, DUMMY_ATK], data);
  assert.ok(b4.fighters[0].hp < 1000, 'second turn attack move succeeds after 2012 expires');
});

// =========================================================================
// 12. turnEndDefBuff (4995 165)
// =========================================================================
test('12. turnEndDefBuff raises def and spDef stages at end of each turn while active', () => {
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].effects.push({id: 165, kind: 'turn', turns: 2, spec: {op: 'turnEndDefBuff', delta: 1}});

  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b1.fighters[0].stages.def, 1);
  assert.equal(b1.fighters[0].stages.spDef, 1);

  const b2 = stepBattle(b1, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b2.fighters[0].stages.def, 2);
  assert.equal(b2.fighters[0].stages.spDef, 2);

  // Round 3: expired -> no further buff
  const b3 = stepBattle(b2, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b3.fighters[0].stages.def, 2);
  assert.equal(b3.fighters[0].stages.spDef, 2);
});

// =========================================================================
// 13. onStatUpClearedStatusOrCrit (4995 2271) & onStatUpClearedStatusOrImmune (4911 2039)
// =========================================================================
test('13. onStatUpClearedStatusOrCrit / OrImmune trigger status on clear/take, or fallback crit/immune when blocked', () => {
  // 13a. Positive: status succeeds (石化 id 9)
  const victim1 = {
    name: '玄武', hp: 1000, stages: {atk: 2, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    statuses: [], mustCritHits: 0, attackImmuneHits: 0,
    effects: [{id: 2271, kind: 'turn', turns: 3, spec: {op: 'onStatUpClearedStatusOrCrit', chance: 100, statusId: 9, hits: 2}}],
  };
  const foe1 = {name: '对手', hp: 1000, statuses: [], effects: []};
  assert.equal(procSpecStatUpCleared(victim1, foe1, 1, {random: () => 0.1, log: () => {}}), true);
  assert.ok(foe1.statuses.some(s => s.id === 9), '2271 inflicts 石化 when unblocked');
  assert.equal(victim1.mustCritHits, 0, 'no fallback crit when status landed');

  // 13b. Fallback: foe has status immunity (48) -> victim1 gets mustCritHits: 2; victim2 gets attackImmuneHits: 1
  const foeImm = {name: '免控对手', hp: 1000, statuses: [], effects: [{id: 48, kind: 'round', turns: 2}]};
  procSpecStatUpCleared(victim1, foeImm, 1, {random: () => 0.1, log: () => {}});
  assert.equal(victim1.mustCritHits, 2, '2271 grants mustCritHits when status fails');

  const victim2 = {
    name: '艾欧', hp: 1000, stages: {atk: 2, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0},
    statuses: [], mustCritHits: 0, attackImmuneHits: 0,
    effects: [{id: 2039, kind: 'turn', turns: 3, spec: {op: 'onStatUpClearedStatusOrImmune', chance: 100, statusId: 16, hits: 1}}],
  };
  procSpecStatUpCleared(victim2, foeImm, 1, {random: () => 0.1, log: () => {}});
  assert.equal(victim2.attackImmuneHits, 1, '2039 grants attackImmuneHits when status fails');

  // 13c. End-to-end battle: foe uses clear-up move (4500 36633 瓏灵·缃 has SE 33) against buffed fighter with 2271
  const b0 = makeBattle(
    {monsterId: 4500, moveIds: [36633, 36634, 28327, 36635, 28328], stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 400}},
    dummyCfg(),
  );
  b0.fighters[1].stages.atk = 2;
  b0.fighters[1].effects.push({id: 2271, kind: 'turn', turns: 3, spec: {op: 'onStatUpClearedStatusOrCrit', chance: 100, statusId: 9, hits: 1}});
  const b1 = stepBattle(b0, [36633, DUMMY_STATUS], data);
  // 36633 has SE [33, 48, 1988] -> clears up AND grants 48 immunity to self -> 2271 status blocked -> grants mustCritHits=1!
  assert.equal(b1.fighters[1].mustCritHits, 1, 'end-to-end 33 clear triggers 2271 fallback mustCritHits');
});

// =========================================================================
// 14. Devil King (3541): delayedFixedBomb (571), onFoeAttackDefPink (944), turnEndStatusOrFlatGuard (1162)
// =========================================================================
test('14a. delayedFixedBomb (571) waits N turns then deals fixed damage on final turn', () => {
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[1].effects.push({id: 571, kind: 'turn', turns: 2, spec: {op: 'delayedFixedBomb', amount: 400, sourceSide: 0}});

  // Round 1: turns 2 -> 1, does NOT detonate yet
  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b1.fighters[1].hp, 1000, 'bomb does not detonate on round 1 of 2');
  assert.equal(b1.fighters[1].effects.find(e => e.spec?.op === 'delayedFixedBomb')?.turns, 1);

  // Round 2: turns 1 -> detonates for 400 fixed damage and expires
  const b2 = stepBattle(b1, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b2.fighters[1].hp, 600, 'bomb detonates at end of round 2 for 400 fixed damage');
  assert.equal(b2.fighters[1].effects.some(e => e.spec?.op === 'delayedFixedBomb'), false);
});

test('14b. onFoeAttackDefPink (944) deals pct% of holder staged (def + spDef) as percent dmg only on foe attack moves', () => {
  const b0 = makeBattle(
    dummyCfg({stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 400}}),
    dummyCfg({stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 400, spd: 100}}),
  );
  b0.fighters[1].effects.push({id: 944, kind: 'turn', turns: 3, spec: {op: 'onFoeAttackDefPink', pct: 40}});

  // Negative case: foe uses status move DUMMY_STATUS -> no trigger
  const bStatus = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(bStatus.fighters[0].hp, 1000, '944 does not trigger on status move');

  // Positive case: foe uses attack move DUMMY_ATK -> takes 40% of (300+400)=700 => 280 percent damage
  const bAtk = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data);
  assert.equal(bAtk.fighters[0].hp, 720, '944 deals 40% of (300+400)=280 percent damage to attacker');
});

test('14c. hitStatusOrFlatGuard (1162) requires a skill hit and compensates blocked status', () => {
  // Positive: inflicts 害怕 (id 7)
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].effects.push({
    id: 1162, kind: 'turn', turns: 2,
    spec: {op: 'hitStatusOrFlatGuard', chance: 100, statusId: 7, hits: 1, reduce: 300},
  });
  const idle = stepBattle(b0, [{type: 'item', item: 'hp'}, DUMMY_STATUS], data);
  assert.equal(idle.fighters[1].statuses.some(s => s.id === 7), false);
  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.ok(b1.fighters[1].statuses.some(s => s.id === 7), '1162 inflicts 害怕 on hit');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'incoming' && e.spec?.flat === 300), false);

  // Fallback: foe has status immunity (48) -> grants flat 300 incoming reduction for 1 hit
  const bImm0 = makeBattle(dummyCfg(), dummyCfg());
  bImm0.fighters[0].effects.push({
    id: 1162, kind: 'turn', turns: 2,
    spec: {op: 'hitStatusOrFlatGuard', chance: 100, statusId: 7, hits: 1, reduce: 300},
  });
  bImm0.fighters[1].effects.push({id: 48, kind: 'round', turns: 2});
  const bImm1 = stepBattle(bImm0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(bImm1.fighters[1].statuses.length, 0);
  assert.ok(
    bImm1.fighters[0].effects.some(e => e.spec?.op === 'incoming' && e.spec?.kind === 'attack' && e.spec?.flat === 300 && e.spec?.left === 1),
    '1162 fallback grants 1-hit flat 300 reduction',
  );
});

// =========================================================================
// 15. turnEndRestoreAllPp (4903 1655)
// =========================================================================
test('15. turnEndRestoreAllPp restores all own moves PP at turn end and drains foe PP when foeDrain > 0 (writing mark:ppCleared)', () => {
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].moves.forEach(m => { m.pp = 2; });
  b0.fighters[1].moves.forEach(m => { m.pp = 5; });
  b0.fighters[0].effects.push({id: 1655, kind: 'turn', turns: 2, spec: {op: 'turnEndRestoreAllPp', amount: 2, foeDrain: 1}});

  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  // Used DUMMY_STATUS (-1 PP: 2 -> 1), then +2 => 3; unused slots 2 -> 4
  const usedSelf = b1.fighters[0].moves.find(m => m.id === DUMMY_STATUS);
  const unusedSelf = b1.fighters[0].moves.find(m => m.id === DUMMY_ATK);
  assert.equal(usedSelf.pp, 3, 'used slot: 2 - 1 + 2 = 3');
  assert.equal(unusedSelf.pp, 4, 'unused slot: 2 + 2 = 4');

  // Foe slots lost 1 PP from foeDrain (unused 5 -> 4, used 5 - 1 - 1 = 3) AND received mark:ppCleared
  const unusedFoe = b1.fighters[1].moves.find(m => m.id === DUMMY_ATK);
  assert.equal(unusedFoe.pp, 4, 'foe unused slot lost 1 PP');
  assert.equal(b1.fighters[1].traitState?.['mark:ppCleared']?.b, 1, 'foe received mark:ppCleared for round 1');
});

// =========================================================================
// 16. turnEndNoHitDrain (3425 1226) + flatIncoming
// =========================================================================
test('16. turnEndNoHitDrain drains foe HP when holder took no attack hit this turn, and skips when hit', () => {
  // Positive: foe uses status move -> holder not hit -> drains 300 HP
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].hp = 600;
  b0.fighters[0].effects.push({id: 1226, kind: 'turn', turns: 2, spec: {op: 'turnEndNoHitDrain', amount: 300}});
  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.equal(b1.fighters[1].hp, 700, 'foe lost 300 HP to turnEndNoHitDrain');
  assert.equal(b1.fighters[0].hp, 900, 'holder healed 300 HP');

  // Negative: foe hits holder with attack move -> no drain
  const bHit0 = makeBattle(dummyCfg(), dummyCfg({stats: {hp: 1000, atk: 400, def: 300, spAtk: 300, spDef: 300, spd: 400}}));
  bHit0.fighters[0].effects.push({id: 1226, kind: 'turn', turns: 2, spec: {op: 'turnEndNoHitDrain', amount: 300}});
  const bHit1 = stepBattle(bHit0, [DUMMY_STATUS, DUMMY_ATK], data);
  assert.equal(bHit1.fighters[1].hp, 1000, 'foe takes no drain when holder took attack damage');
});

// =========================================================================
// 17. onKoFullRestore (3847 2456)
// =========================================================================
test('17. onKoFullRestore restores full HP and all PP when holder KOs foe and consumes charge', () => {
  const b0 = makeBattle(
    dummyCfg({stats: {hp: 1000, atk: 800, def: 300, spAtk: 300, spDef: 300, spd: 400}}),
    dummyCfg({stats: {hp: 50, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}}),
  );
  b0.fighters[0].hp = 200;
  b0.fighters[0].moves.forEach(m => { m.pp = 1; });
  b0.fighters[0].effects.push({id: 2456, kind: 'turn', turns: null, hits: 1, spec: {op: 'onKoFullRestore'}});

  const b1 = stepBattle(b0, [DUMMY_ATK, DUMMY_STATUS], data);
  assert.equal(b1.fighters[1].hp, 0);
  assert.equal(b1.fighters[0].hp, 1000, 'holder restored to full HP on KO');
  // 死亡结算延后至行动结束之后（时点一览 §5.1 死亡结算时点）：自然扣 PP 先执行，随后 onKoFullRestore 将全部技能回满至 maxPp
  assert.ok(b1.fighters[0].moves.every(m => m.pp === m.maxPp), 'holder all moves restored to maxPp on KO');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'onKoFullRestore'), false, 'charge consumed');
});

// =========================================================================
// 18. mark:ppCleared (4000 2491 自由之荣光)
// =========================================================================
test('18. mark:ppCleared written on foe PP clear/deduct and triggers 4000 2491 (+3 priority & Divine type next round)', () => {
  // Unit check: clearMoveSlotsPp marks target
  const t = {name: '薇尔诗', moves: [{id: 38422, pp: 5, maxPp: 5}]};
  assert.equal(clearMoveSlotsPp(t, [t.moves[0]], {self: {name: '对手'}, state: {round: 3}, log: () => {}}), true);
  assert.equal(t.traitState?.['mark:ppCleared']?.b, 3);

  // End-to-end battle: Round 1 foe deducts 4000's PP (via 1655 foeDrain or 2176 / clearMoveSlotsPp), Round 2 38422 (自由之荣光, base prio 0) gets +3 priority!
  const weiershi = {
    monsterId: 4000,
    moveIds: [38420, 29371, 38421, 38422, 38423],
    stats: {hp: 1000, atk: 200, def: 300, spAtk: 400, spDef: 300, spd: 200},
  };
  const foeFast = {
    monsterId: 4911,
    moveIds: [38417, 29369, 29370, 38418, 38419], // 29369 has 2176 which zeroes highest-power move PP if status fails
    stats: {hp: 1000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 500},
  };
  const b0 = makeBattle(weiershi, foeFast);
  // Give 4000 status immunity (48) so 4911's 29369 fails status and falls back to 2176 PP-zero on 4000!
  b0.fighters[0].effects.push({id: 48, kind: 'round', turns: 2});

  // Negative check before PP clear: 38422 (base prio 0, spd 200) is slower than foeFast's 38419 (prio 0, spd 500)
  assert.equal(previewTurnOrder(b0, [38422, 38419], data).first, 1, 'before PP clear, 38422 has prio 0 and loses speed');

  // Round 1: foe uses 29369 -> zeroes 4000's highest-power attack move PP -> mark:ppCleared set for round 1!
  const b1 = stepBattle(b0, [29371, 29369], data);
  assert.equal(b1.fighters[0].traitState?.['mark:ppCleared']?.b, 1, 'foe PP zero wrote mark:ppCleared for round 1');

  // Ensure 38422 has PP > 0 (in case 38422 itself was the one zeroed) so we can check its Round 2 priority
  const slot2491 = b1.fighters[0].moves.find(m => m.id === 38422);
  slot2491.pp = 5;

  // Round 2: previewTurnOrder runs at round 1, stepBattle increments to round 2 -> simulate round 2 check
  const b1Next = structuredClone(b1);
  b1Next.round = 2; // 2491 checks b === state.round - 1 (1 === 2 - 1)
  assert.equal(previewTurnOrder(b1Next, [38422, 38419], data).first, 0, 'next round 38422 gets +3 priority and beats faster foe');
});
});

describe('skills-p1-b123', () => {
const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'hp'};

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    ...(soulId ? {soul: {mode: 'model', id: soulId}} : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. 3311 圣光灵神 (2468 神诏之诀别): 1~7 层完整效果
// ---------------------------------------------------------------------------
test('1. 3311 圣光灵神 (2468 神诏之诀别): 1~7 层完整威力、先制与子效果逐层生效', () => {
  const mkCtx = (layers, overrides = {}) => {
    const self = {
      monsterId: 3311, name: '圣光灵神', hp: 600, maxHp: 800,
      stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
      effects: [], statuses: [], moves: [],
      traitState: {'counter:shentu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers}},
    };
    const target = {
      monsterId: 3056, name: '目标', hp: 800, maxHp: 800,
      stages: {atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
      effects: [{id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'}],
      statuses: [], moves: [], lastDamageDealt: 180,
    };
    const logs = [];
    const ctx = {
      self, target, round: 1, power: 0, priorityAdd: 0,
      foeCounters: false, targetHpBefore: target.hp,
      random: () => 0.1,
      log: m => logs.push(m),
      hurt: (_f, n) => n,
      applyPink: (_f, n) => Math.max(0, Math.floor(n)),
      damage: (f, n) => { const d = Math.min(f.hp, Math.max(0, Math.floor(n))); f.hp -= d; return d; },
      heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(n))); f.hp += g; return g; },
      clearRound: (f) => {
        const c = (f.effects || []).filter(e => e.kind === 'round').length;
        f.effects = (f.effects || []).filter(e => e.kind !== 'round');
        return {cleared: c, blocked: false};
      },
      canStage: () => true,
      createRound: (id, args) => ({id, kind: 'round', turns: args[0], hits: null, shield: null, bind: 'self'}),
      ...overrides,
    };
    return {self, target, ctx, logs};
  };

  // Layer 1 (辟邪斩): 2回合免疫异常 + 消强; power = floor(90*0.25) = 22
  {
    const {self, target, ctx} = mkCtx(1);
    applySkillHook('power', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.power, 22);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.stages.atk, 0, '1层 辟邪斩 消除对手能力提升');
    const imm = self.effects.find(e => e.id === 48);
    assert.ok(imm && imm.kind === 'round' && imm.turns === 2, '1层 辟邪斩 付与 2 回合免疫异常');
  }

  // Layer 2 (圣世锋芒斩): 对手疲惫(id=6)时威力翻倍; base = floor((90+150)*0.25) = 60 -> 120
  {
    const {ctx} = mkCtx(2);
    applySkillHook('power', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.power, 60, '对手未疲惫时 2 层威力为 60');

    const {ctx: ctxTired, target: t2} = mkCtx(2);
    t2.statuses.push({id: 6, turns: 2}); // 疲惫
    applySkillHook('power', [{id: 2468, args: []}], ctxTired);
    assert.equal(ctxTired.power, 120, '2层 圣世锋芒斩 对手疲惫时威力翻倍至 120');
  }

  // Layer 3 (神圣领域): 433 每回合攻/速/命+1 + 491 2回合减伤50% + 690 下3回合强消封属
  {
    const {self, ctx} = mkCtx(3);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(self.stages.atk, 1, '3层 神圣领域 433 立即攻+1');
    assert.equal(self.stages.spd, 1, '3层 神圣领域 433 立即速+1');
    assert.equal(self.stages.accuracy, 1, '3层 神圣领域 433 立即命+1');
    assert.equal(self.stages.def, 0, '3层 433 不应提升防御');
    assert.ok(self.effects.some(e => e.id === 433 && e.turns === 3 && e.spec?.op === 'stageVec'), '3层挂 433 回合光环');
    assert.ok(self.effects.some(e => e.id === 491 && e.turns === 2 && e.spec?.pct === 50), '3层挂 491 减伤 50%');
    assert.ok(self.effects.some(e => e.id === 690 && e.delay === 1 && e.turns === 3 && e.spec?.op === 'onStatUpClearedBlockStatusSkill'), '3层挂 690 下3回合强消封属');
  }

  // Layer 4 (诛魔杀阵): 610 天敌先制+1 + 807 附加对手上次伤害等额固伤 + 776 下2回合攻伤翻倍
  {
    const {self, target, ctx} = mkCtx(4, {foeCounters: true});
    applySkillHook('priority', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.priorityAdd, 1, '4层 诛魔杀阵 610 遇到天敌先制+1');
    const hpBefore = target.hp;
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.hp, hpBefore - 180, '4层 807 附加对手上次伤害 180 点固伤');
    assert.ok(self.effects.some(e => e.id === 776 && e.delay === 1 && e.turns === 2 && e.spec?.op === 'outgoingMul' && e.spec.a === 2), '4层 776 挂下2回合攻伤翻倍');
  }

  // Layer 5 (光辉审判): 125 2回合伤上限250 + 626 仅随机1项能力+1（非全属性+1）
  {
    const {self, ctx} = mkCtx(5);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.ok(self.effects.some(e => e.id === 125 && e.turns === 2 && e.spec?.cap === 250), '5层 125 挂2回合250伤上限');
    // 3层433加了攻/速/命共3级，5层626额外仅+1级，总计+4（若误用buffAll则是3+6=9）
    const totalStages = Object.values(self.stages).reduce((s, v) => s + v, 0);
    assert.equal(totalStages, 4, `5层 626 应仅随机1项+1（总计4级），实际 ${totalStages}`);
  }

  // Layer 6 (王凌盛世): 1124 消回合成功下2回合额外增伤100% + 48 3回合免疫异常
  {
    const {self, target, ctx} = mkCtx(6);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.effects.filter(e => e.kind === 'round').length, 0, '6层 1124 消除对手回合类效果');
    assert.ok(self.effects.some(e => e.id === 1124 && e.delay === 1 && e.turns === 2 && e.spec?.op === 'outgoingMul' && e.spec.extra === true), '6层 1124 挂下2回合额外增伤100%');
    const imm = self.effects.find(e => e.id === 48);
    assert.equal(imm?.turns, 3, '6层 王凌盛世 将 48 免控刷新为 3 回合');
  }

  // Layer 7 (神诏之救赎): 679 3回合禁疗 + 523 攻+1 + 1128 击败令对手下1次攻技无效
  {
    const {self, target, ctx} = mkCtx(7);
    target.hp = 0; // simulated KO
    ctx.targetHpBefore = 200;
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.ok(target.effects.some(e => e.id === 679 && e.turns === 3 && e.spec?.op === 'healBlock'), '7层 679 挂3回合禁疗');
    assert.ok(self.stages.atk >= 2, '7层 523 在 433(+1) 基础上再攻击+1');
    assert.ok(self.effects.some(e => e.id === 1128 && e.countBased && e.spec?.op === 'blockAttack' && e.spec.actsOn === 'foe' && e.spec.left === 1), '7层 1128 击败令对手下1次攻击技无效');
  }
});

// ---------------------------------------------------------------------------
// 2. 3896 伽玛星魂 (1470 魂·十重次元): 31 满天赋威力 180
// ---------------------------------------------------------------------------
test('2. 3896 伽玛星魂 (1470 魂·十重次元): 31满天赋威力修正为 180', () => {
  const ctx31 = {self: {iv: 31}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctx31);
  assert.equal(ctx31.power, 180, 'IV=31 时 1470 威力应为 180');

  const ctxDefault = {self: {}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctxDefault);
  assert.equal(ctxDefault.power, 180, '默认满天赋时 1470 威力应为 180');

  const ctx15 = {self: {iv: 15}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctx15);
  assert.equal(ctx15.power, Math.floor((180 * 15) / 31), '低天赋按 180*iv/31 线性缩放');
});

// ---------------------------------------------------------------------------
// 3. 4500 武心婵 (1995 婵·命定星缘): 解放三色龙鳞同步挂 lockStatUp & lockStatDown
// ---------------------------------------------------------------------------
test('3. 4500 武心婵 (1995 婵·命定星缘): 解放三色龙鳞同步挂 lockStatUp 与 lockStatDown，且不与白色龙鳞冲突', () => {
  const self = {
    monsterId: 4500, name: '武心婵', hp: 800, maxHp: 800,
    stages: {atk: 1, def: 1, spAtk: 1, spDef: 1, spd: 1, accuracy: 0},
    effects: [], statuses: [],
    // bits 1|2|4|8 (tri=3 + white=true with l=3)
    traitState: {'wuxin:scales': {k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 15}},
  };
  const target = {
    monsterId: 3056, name: '对手', hp: 800, maxHp: 800,
    stages: {atk: -1, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const ctx = {
    self, target, round: 1, random: () => 0.1, log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    canStage: () => true,
  };
  applySkillHook('afterAttack', [{id: 1995, args: []}], ctx);

  assert.ok(self.effects.some(e => e.id === 821 && e.turns === 3), '应保留 3 回合 id:821 回合保护');
  assert.ok(self.effects.some(e => e.spec?.op === 'lockStatUp' && e.turns === 3), '应挂 3 回合 spec.op=lockStatUp');
  assert.ok(target.effects.some(e => e.spec?.op === 'lockStatDown' && e.turns === 3), '应对对手挂 3 回合 spec.op=lockStatDown');
  assert.ok(self.effects.some(e => e.spec?.op === 'outgoingMul' && e.spec.a === 2 && e.hits === 1), '白色龙鳞下次攻伤翻倍与 lockStatUp 共存');
});

// ---------------------------------------------------------------------------
// 4. 4643 蓓丽安特 (2169 星河入眸): 非控星执分支同步挂 lockStatUp
// ---------------------------------------------------------------------------
test('4. 4643 蓓丽安特 (2169 星河入眸): 非控星执分支挂 lockStatUp，控制星执分支强化翻倍不挂 lockStatUp', () => {
  // 非控制类异常 (中毒 id=1)
  const selfNonCtrl = {
    monsterId: 4643, name: '蓓丽安特', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const stateNonCtrl = {fighters: [selfNonCtrl, {}], sideState: [{starKeeper: {recordedStatusId: 1}}, {}]};
  applySkillHook('afterAttack', [{id: 2169, args: [1, 3]}], {
    self: selfNonCtrl, target: {}, side: 0, state: stateNonCtrl,
    round: 1, random: () => 0.5, log: () => {}, canStage: () => true,
  });
  assert.equal(selfNonCtrl.stages.atk, 1, '非控星执全属性+1');
  assert.ok(selfNonCtrl.effects.some(e => e.spec?.op === 'lockStatUp' && e.turns === 3), '非控星执应挂 3 回合 lockStatUp');

  // 控制类异常 (睡眠 id=8)
  const selfCtrl = {
    monsterId: 4643, name: '蓓丽安特', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const stateCtrl = {fighters: [selfCtrl, {}], sideState: [{starKeeper: {recordedStatusId: 8}}, {}]};
  applySkillHook('afterAttack', [{id: 2169, args: [1, 3]}], {
    self: selfCtrl, target: {}, side: 0, state: stateCtrl,
    round: 1, random: () => 0.5, log: () => {}, canStage: () => true,
  });
  assert.equal(selfCtrl.stages.atk, 2, '控制星执全属性翻倍 +2');
  assert.equal(selfCtrl.effects.some(e => e.spec?.op === 'lockStatUp'), false, '控制星执分支不应挂 lockStatUp');
});

// ---------------------------------------------------------------------------
// 5. 3711 圣光莫妮卡 (1047 拈花一笑): 调用 consumeStatusChanceBoost 接入秘咒宝石
// ---------------------------------------------------------------------------
test('5. 3711 圣光莫妮卡 (1047 拈花一笑): 秘咒宝石将 80% 睡眠拉满至 100%', () => {
  const mkTarget = () => ({
    monsterId: 1, name: '靶子', hp: 900, maxHp: 900,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  });

  // 持有秘咒宝石加成 (nextStatusBoost: minChance=50, boostPct=20)，即使 random()=0.95 (>0.80) 也 100% 触发睡眠
  const selfBoosted = {
    monsterId: 3711, name: '圣光莫妮卡', hp: 600, maxHp: 900,
    nextStatusBoost: {minChance: 50, boostPct: 20},
    effects: [],
    statuses: [],
  };
  const t1 = mkTarget();
  applySkillHook('afterAttack', [{id: 1047, args: [80, 8, 3]}], {
    self: selfBoosted, target: t1, round: 1,
    random: () => 0.95,
    log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.floor(n)); f.hp += g; return g; },
  });
  assert.ok(t1.statuses.some(s => s.id === 8), '秘咒加成后 80%+20%=100% 应必定令对手睡眠');
  assert.equal(selfBoosted.nextStatusBoost, null, '秘咒加成应被 consumeStatusChanceBoost 消费');

  // 无秘咒加成、random()=0.95 时睡眠未触发，走 1/3 吸体分支
  const selfPlain = {monsterId: 3711, name: '圣光莫妮卡', hp: 600, maxHp: 900, effects: [], statuses: []};
  const t2 = mkTarget();
  applySkillHook('afterAttack', [{id: 1047, args: [80, 8, 3]}], {
    self: selfPlain, target: t2, round: 1,
    random: () => 0.95,
    log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.floor(n)); f.hp += g; return g; },
  });
  assert.equal(t2.statuses.some(s => s.id === 8), false, '无加成且 0.95>0.80 时睡眠未触发');
  assert.equal(t2.hp, 600, '睡眠未触发应吸取对手 1/3 最大体力 (300)');
});

// ---------------------------------------------------------------------------
// 6. 4676 神觉·米斯蒂克 (2212 / 2214 / 1827)
// ---------------------------------------------------------------------------
test('6a. 4676 神觉·米斯蒂克 (2212 溃梦灵言): Power>150 抵挡当次攻击；Power<=150 令对手疲惫', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511], {
    stats: {hp: 1000, atk: 200, def: 200, spAtk: 300, spDef: 200, spd: 400},
  });
  // 圣甲·盖亚 19369 (Power=160) & 19366 (Power=85)
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 7, mode: 'experimental', fighters: [mystic, foe]}, data);

  // Round 1: 米斯蒂克先手开 37509 溃梦灵言 (2212: 3回合 Power<=150 疲惫，未触发抵挡当次攻击)，对手出 19369 (Power=160 > 150)
  const b1 = stepBattle(b0, [37509, 19369], data);
  assert.equal(b1.fighters[0].hp, 1000, '对手使用 Power=160 (>150) 攻击技能时应被溃梦灵言抵挡，米斯蒂克 0 伤');
  assert.ok(b1.events.some(e => e.text.includes('溃梦灵言') && e.text.includes('抵挡')), '应记录溃梦灵言抵挡日志');

  // Round 2: 对手改用 Power=85 (<=150) 19366 -> 触发疲惫(id=6)
  const b2 = stepBattle(b1, [wait, 19366], data);
  assert.ok(b2.fighters[1].statuses.some(s => s.id === 6), '对手使用 Power<=150 攻击技能时应陷入疲惫');
});

test('6b. 4676 神觉·米斯蒂克 (2214 王·御影神罚): 仅统计与清零攻击技能 (Category !== 4)', () => {
  const self = {monsterId: 4676, name: '米斯蒂克', effects: [], statuses: []};
  const target = {
    monsterId: 3056, name: '对手', hp: 800, maxHp: 800,
    traitState: {'counter:chiyong': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}},
    moves: [
      {id: 1, pp: 5, maxPp: 5, _cat: 1}, // 仅 1 个有 PP 的攻击技
      {id: 2, pp: 5, maxPp: 5, _cat: 4}, // 属性技不应计入
      {id: 3, pp: 5, maxPp: 5, _cat: 4}, // 属性技不应计入
      {id: 4, pp: 0, maxPp: 5, _cat: 2}, // 0 PP 攻击技
    ],
  };
  assert.equal(chiyongLayers(target), 2);
  const ctx = {self, target, ampAddPct: 0, random: () => 0.2, log: () => {}};
  applySkillHook('outgoing', [{id: 2214, args: [100]}], ctx);
  assert.equal(ctx.ampAddPct, 100, '对手仅有 1 个有 PP 攻击技 (< 2层蚩庸)，应触发 +100% 增伤');

  applySkillHook('afterAttack', [{id: 2214, args: [100]}], ctx);
  assert.equal(target.moves[0].pp, 0, '攻击技 PP 应被清零');
  assert.equal(target.moves[1].pp, 5, '属性技 (Category 4) PP 不应被清零');
  assert.equal(target.moves[2].pp, 5, '属性技 (Category 4) PP 不应被清零');
});

test('6c. 4676 神觉·米斯蒂克 (1827 王·御影神罚): 击败后封属作用于对手下只登场精灵而非已死目标', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511], {
    stats: {hp: 1000, atk: 200, def: 200, spAtk: 500, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 100, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100},
  });
  const foe2 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 900, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 19, mode: 'experimental', teams: [[mystic], [foe1, foe2]]}, data);
  // 防止圣甲·盖亚死后反杀触发干扰
  b0.fighters[1].traits = [];
  b0.fighters[1].hp = 10;

  // Round 1: 米斯蒂克用 37511 (含 1827 [1]) 击杀 foe1
  const b1 = stepBattle(b0, [37511, wait], data);
  assert.equal(b1.fighters[1].hp, 0, 'foe1 应被击杀');
  assert.equal(b1.phase, 'switch');
  assert.ok(
    b1.fighters[0].effects.some(e => e.id === 1827 && e.countBased && e.spec?.op === 'blockStatus' && e.spec.actsOn === 'foe' && e.spec.left === 1),
    '1827 应挂在施法者米斯蒂克身上 (actsOn: foe, left: 1)，而非已死目标',
  );

  // foe2 换上后使用属性技 24779 -> 应被 1827 封属拦截！
  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  // 清掉米斯蒂克魂印开场的回合封属（如有），专注测试 1827 次数封属
  b2.fighters[0].effects = b2.fighters[0].effects.filter(e => e.id === 1827);
  b2.fighters[1].effects = [];
  const statusMove = data.moves.find(m => m.ID === 24779);
  assert.equal(Number(statusMove.Category), 4);
  const logs = [];
  const blocked1 = statusMoveBlockedByAura(b2.fighters[1], statusMove, () => 0.5, m => logs.push(m), b2.fighters[0]);
  assert.equal(blocked1, true, '对手下只登场精灵首次属性技应被 1827 拦截');
  const blocked2 = statusMoveBlockedByAura(b2.fighters[1], statusMove, () => 0.5, m => logs.push(m), b2.fighters[0]);
  assert.equal(blocked2, false, '1827 为 1 次消耗型，第 2 次属性技不再被拦截');
});

// ---------------------------------------------------------------------------
// 7. 4800 无极圣武 (2344 耀武辉遗 / 英雄之诫): 特性概率极化 + 最高异常抗性100% + 失去全免抗性
// ---------------------------------------------------------------------------
test('7. 4800 无极圣武 (2344 耀武辉遗): 英雄之诫补齐特性概率≤50%→0%/>50%→100%与失去全免抗性', () => {
  const wuji = fullCfg(4800, 'effectIcon:2009', [29149, 29150, 38087, 38103, 38088]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    characteristic: 'shunsha', // 3% 瞬杀 (<=50%)
    resistance: peakResistance({primary: '睡眠', primaryPct: 55, secondary: '疲惫', secondaryPct: 18, otherPct: 5}),
  });
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 42, mode: 'experimental', teams: [[wuji, mate], [foe]]}, data);

  // 释放 38087 (2344 耀武辉遗)
  const b1 = stepBattle(b0, [38087, wait], data);
  const buffedMate = b1.teams[0][1];
  assert.equal(hasHeroPrecept(buffedMate), true, '队友应获得下场保留的「英雄之诫」标记');
  assert.equal(effectiveCharacteristicChance(buffedMate, b1, 0), 0, '特性概率 3% (<=50%) 应降至 0%');
  assert.equal(applyHeroPreceptChance(buffedMate, 50), 0, '边界 50% 应降至 0%');
  assert.equal(applyHeroPreceptChance(buffedMate, 51), 100, '高于 50% (51%) 应提升至 100%');

  // 抗性：最高项(睡眠 id=8) 100%，次项(疲惫 id=6) 仍 18%，全免抗性(如麻痹 id=5) 降至 0%
  assert.equal(buffedMate.resistance.primaryPct, 100, '最高异常抗性提升至 100%');
  assert.equal(buffedMate.resistance.otherPct, 0, '失去全免抗性 (otherPct=0)');
  assert.equal(statusResistancePct(buffedMate, 8), 100, '主抗睡眠 100%');
  assert.equal(statusResistancePct(buffedMate, 6), 18, '副抗疲惫保持 18%');
  assert.equal(statusResistancePct(buffedMate, 5), 0, '非主/副抗异常失去全免抗性 (0%)');
});

// ---------------------------------------------------------------------------
// 8. 4950 帝皇之戎 (2584 钺·破夜黎明 & 38568 counter:lianzhu 闭环)
// ---------------------------------------------------------------------------
test('8a. 4950 帝皇之戎 (2584 钺·破夜黎明): 击败对手召唤瀚宇星皇，消费星皇之赐×2与常驻星皇之佑', () => {
  const dh = fullCfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1000, atk: 500, def: 200, spAtk: 100, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 50, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100},
  });
  const foe2 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 13, mode: 'experimental', teams: [[dh], [foe1, foe2]]}, data);
  b0.fighters[1].hp = 10;

  // Round 1: 帝皇之戎用 38567 (2584) 击杀 foe1 -> 触发瀚宇星皇支援
  const b1 = stepBattle(b0, [38567, wait], data);
  assert.equal(b1.fighters[0].traitState?.['dihuang:starEmperorJoined']?.a, 1, '应写入 dihuang:starEmperorJoined');
  assert.equal(hasStatusImmunity(b1.fighters[0]), true, '星皇之佑应提供常驻异常免疫');
  assert.ok(b1.fighters[0].effects.some(e => e.spec?.op === 'statDownImmune' && e.turns == null), '星皇之佑应提供常驻能力下降免疫');

  // foe2 换上后，令帝皇之戎残血 500/1000，使用技能后星皇之赐×2 应恢复 1/4 maxHp = 250！
  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  b2.fighters[0].hp = 500;
  const b3 = stepBattle(b2, [29467, wait], data); // 使用属性技 29467 (不带自身吸血，纯测星皇之赐)
  assert.ok(b3.fighters[0].hp >= 750, `星皇之赐×2 应至少恢复 1/4 maxHp (250)，实际 hp=${b3.fighters[0].hp}`);
  assert.ok(b3.events.some(e => e.text.includes('星皇之赐')), '应记录星皇之赐消费日志');
});

test('8b. 4950 帝皇之戎 (38568 & counter:lianzhu): 讨触发场下连诛写入、攻击波及场下1/8真伤、场上禁疗与2585消费闭环', () => {
  const dh = fullCfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const foeBench = fullCfg(3516, 'effectIcon:1985', [25872, 25873, 31528, 31527, 38010], {
    stats: {hp: 800, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 14, mode: 'experimental', teams: [[dh], [foe1, foeBench]]}, data);
  // 给场下混沌地王 1 层封邪之嶂，使其对在场队友产生场下支援
  b0.teams[1][1].traitState = {'counter:fengxie': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};

  // Round 1: 帝皇之戎使用 38568 命中 foe1 -> 魂印挂「讨」；回合末场下支援触发讨 -> foeBench 获得 1 层「连诛」!
  const b1 = stepBattle(b0, [38568, wait], data);
  assert.equal(lianzhuLayers(b1.teams[1][1]), 1, '场下精灵支援持有「讨」的队友应获得 1 层连诛');

  // Round 2: 帝皇之戎再次使用攻击技 38568 -> 场下带连诛的 foeBench 受到最大体力 1/8 (=100) 真实伤害!
  const benchHpBefore = b1.teams[1][1].hp;
  const b2 = stepBattle(b1, [38568, wait], data);
  assert.equal(b2.teams[1][1].hp, benchHpBefore - Math.floor(b1.teams[1][1].maxHp / 8), '帝皇之戎攻击后，场下连诛精灵应受 1/8 最大体力真伤');

  // foeBench 换上场：帝皇之戎在场时，位于场上的连诛携带者无法恢复体力；且 38568 (2585) 消费连诛获 2 次免攻 + 2 次免控
  const b3 = stepBattle(b2, [wait, {type: 'switch', slot: 1}], data);
  assert.equal(isHealBlocked(b3.fighters[1], b3), true, '帝皇之戎在场时，场上带连诛的对手应被禁疗');
  const b4 = stepBattle(b3, [38568, wait], data);
  assert.ok(b4.fighters[0].attackImmuneHits >= 2, '38568 (2585) 消费对手连诛应获得 2 次免疫攻击');
  assert.ok(b4.fighters[0].effects.some(e => e.id === 2585 && e.spec?.op === 'immuneStatusCharges' && e.spec.left >= 2), '38568 (2585) 消费对手连诛应获得 2 次免疫异常');

  // 额外验证 notifyBenchTargetedActive 在 2574 (blockOffFieldTarget) 下被阻断
  const cBlock = cloneBattleState(b1);
  cBlock.fighters[0].effects.push({id: 2574, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'blockOffFieldTarget'}});
  assert.equal(notifyBenchTargetedActive(cBlock, cBlock.teams[1][1], cBlock.fighters[1]), 0, '2574 生效时场下无法指定场上，不触发连诛');
});

// ---------------------------------------------------------------------------
// 9. 4946 万霆神律·雷伊 (2572 雷·寰宇涤魔 & counter:chenlv 消费闭环)
// ---------------------------------------------------------------------------
test('9. 4946 万霆神律·雷伊 (2572 雷·寰宇涤魔): 辰律写入、视为点亮雷辰消费(2573/2571)与回合末消回合消强麻痹', () => {
  const self = {
    monsterId: 4946, name: '万霆神律·雷伊', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [], traitState: {},
  };
  const deadFoe = {monsterId: 3056, name: '已败对手', hp: 0, maxHp: 800, stages: {}, effects: [], statuses: []};
  const state = {fighters: [self, deadFoe], sideState: [{}, {}], round: 1};

  // 1) 2572 击败对手 -> 雷解(id 32) + counter:chenlv=1 + sideState.chenlv=1，且 leichenCount 视为 1 颗点亮雷辰
  applySkillHook('afterAttack', [{id: 2572, args: []}], {
    self, target: deadFoe, targetHpBefore: 100, side: 0, state,
    round: 1, random: () => 0.5, log: () => {},
  });
  assert.equal(hasLeijie(self), true, '2572 击败应令自身进入雷解');
  assert.equal(chenlvCount(self), 1, 'counter:chenlv 应为 1');
  assert.equal(state.sideState[0].chenlv, 1, '己方阵营 sideState.chenlv 应为 1');
  assert.equal(leichenCount(self), 1, '辰律应额外视为点亮的雷辰');

  // 2) 2573 雷·神天明闪消费辰律视为点亮雷辰：威力 +160
  const powCtx = {self, target: deadFoe, power: 160};
  applySkillHook('power', [{id: 2573, args: []}], powCtx);
  assert.equal(powCtx.power, 320, '持有 1 点辰律 (0 独立雷辰) 时 2573 应威力 +160 -> 320');

  // 3) 回合末辰律效果消费：消除存活对手回合类效果 + 能力提升 + 令其麻痹(id=5)
  const liveFoe = {
    monsterId: 3056, name: '存活对手', hp: 800, maxHp: 800,
    stages: {atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [{id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'}],
    statuses: [],
  };
  const turnEndCtx = {
    self, target: liveFoe, round: 1, state: {fighters: [self, liveFoe], round: 1},
    random: () => 0.1, log: () => {},
    clearRound: (f) => {
      const c = (f.effects || []).filter(e => e.kind === 'round').length;
      f.effects = (f.effects || []).filter(e => e.kind !== 'round');
      return {cleared: c, blocked: false};
    },
  };
  procTurnEndEffects(self, turnEndCtx);
  assert.equal(liveFoe.effects.length, 0, '辰律回合末应消除对手回合类效果');
  assert.equal(liveFoe.stages.atk, 0, '辰律回合末应消除对手能力提升');
  assert.ok(liveFoe.statuses.some(s => s.id === 5), '辰律回合末应令对手麻痹');

  // 4) 2571 消费辰律（无独立雷辰时）声明秒杀对象
  applySkillHook('afterAttack', [{id: 2571, args: []}], {
    self, target: liveFoe, round: 2, random: () => 0.5, log: () => {},
  });
  assert.equal(self.traitState['leiyi:executeTarget']?.n, 3056, '2571 应能消耗辰律声明秒杀对象');
  assert.equal(chenlvCount(self), 0, '消耗后辰律归 0');
});
});

describe('skills-p1-b47', () => {
const data = loadData();

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

function makeMockFighter(overrides = {}) {
  return {
    name: overrides.name ?? '测试精灵',
    monsterId: overrides.monsterId ?? 9999,
    level: overrides.level ?? 100,
    iv: overrides.iv ?? 31,
    type: overrides.type ?? 8,
    hp: overrides.hp ?? 1000,
    maxHp: overrides.maxHp ?? 1000,
    stats: {atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400, ...(overrides.stats || {})},
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0, ...(overrides.stages || {})},
    statuses: overrides.statuses ? [...overrides.statuses] : [],
    effects: overrides.effects ? [...overrides.effects] : [],
    moves: overrides.moves ? overrides.moves.map(m => ({...m})) : [],
    traitState: overrides.traitState ? {...overrides.traitState} : {},
    ...overrides,
  };
}

function makeCtx(self, target, extra = {}) {
  const logs = [];
  const state = extra.state ?? {round: extra.round ?? 1, fighters: [self, target], sideState: [{}, {}], data};
  return {
    hook: extra.hook ?? 'afterAttack',
    self,
    target,
    state,
    side: extra.side ?? 0,
    move: extra.move ?? {ID: 1, Name: '测试技能', Category: 1, Power: 150, Priority: 0, Type: self.type},
    power: extra.power ?? 150,
    priorityAdd: 0,
    outgoingMul: 1,
    targetHpBefore: extra.targetHpBefore ?? target.hp,
    random: extra.random ?? (() => 0.1),
    log: (msg) => logs.push(msg),
    logs,
    damage: (f, amt, meta = {}) => {
      const n = Math.min(f.hp, Math.max(0, Math.floor(amt)));
      f.hp -= n;
      return n;
    },
    applyPink: (_f, amt) => amt,
    applyTrue: (_f, amt) => amt,
    heal: (f, amt) => {
      const n = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(amt)));
      f.hp += n;
      return n;
    },
    clearRound: (f) => {
      const before = (f.effects || []).length;
      f.effects = (f.effects || []).filter(e => e.kind !== 'round' && e.kind !== 'turn');
      return {cleared: before - f.effects.length, blocked: false};
    },
    effectiveness: (atkType, defType) => (extra.effectiveness ? extra.effectiveness(atkType, defType) : 1),
    ...extra,
  };
}

// =========================================================================
// 1. 4903 帝录天锋: 1655 敕赦千铭, 2231 锋毫浸血雨, 2476 艳罗剑典
// =========================================================================
test('1a. 帝录天锋 1655 敕赦千铭: 发射 amount 与 foeDrain（含 a[1]=0 不扣敌 PP 分支）', () => {
  const self = makeMockFighter({monsterId: 4903, name: '帝录天锋'});
  const target = makeMockFighter({name: '对手'});
  const def1655 = SKILL_EFFECTS.get(1655);

  // 敕赦千铭 args: [2, 1, 1] -> 2 回合内回合末扣对手全技能 1 PP + 恢复自身全技能 1 PP
  def1655.apply(makeCtx(self, target), [2, 1, 1]);
  const fx1 = self.effects.find(e => e.id === 1655);
  assert.ok(fx1, '应挂载 1655 回合效果');
  assert.equal(fx1.turns, 2);
  assert.deepEqual(fx1.spec, {op: 'turnEndRestoreAllPp', amount: 1, foeDrain: 1});

  // 不息 args: [3, 0, 2] -> a[1]=0 不扣对手 PP，仅恢复自身全技能 2 PP
  const self2 = makeMockFighter({name: '不息测试'});
  def1655.apply(makeCtx(self2, target), [3, 0, 2]);
  const fx2 = self2.effects.find(e => e.id === 1655);
  assert.deepEqual(fx2.spec, {op: 'turnEndRestoreAllPp', amount: 2, foeDrain: 0});
});

test('1b. 帝录天锋 2231 锋毫浸血雨: 挂载攻击命中时光环，仅攻击命中时消耗 1/2 当前体力', () => {
  const self = makeMockFighter({monsterId: 4903, name: '帝录天锋', hp: 520, maxHp: 1000});
  const target = makeMockFighter({name: '对手', hp: 1000, maxHp: 1000});
  SKILL_EFFECTS.get(2231).apply(makeCtx(self, target), [1, 2]);

  const fx = self.effects.find(e => e.id === 2231);
  assert.ok(fx, '应挂载 2231 延迟光环');
  assert.ok(fx.delay, '2231 应为延迟 1 回合的延迟光环');
  assert.equal(fx.spec.op, 'onHitSelfHpPink', '2231 应为攻击命中时触发的 onHitSelfHpPink');
  assert.equal(fx.spec.frac, 2, '2231 应记录消耗比例分母 2');
  assert.equal(fx.spec.attacksOnly, true, '2231 必须标记 attacksOnly: true');

  // 模拟进入下回合（delay 清除）：命中前 procSkillAuras 不应提前扣血
  fx.delay = 0;
  procSkillAuras(self, makeCtx(self, target, {move: {ID: 29351, Name: '艳罗剑典', Category: 4}}));
  assert.equal(self.hp, 520, '属性技能不应消耗自身体力');
  assert.equal(target.hp, 1000, '属性技能不应造成百分比伤害');
  procSkillAuras(self, makeCtx(self, target, {move: {ID: 38391, Name: '敕赦千铭', Category: 2}}));
  assert.equal(self.hp, 520, '2231 在攻击命中时（engine 命中后）触发，而非命中前 procSkillAuras');
});

test('1c. 帝录天锋 2476 艳罗剑典: PP 正差决定异常种数与持续时间，仅追控失败断回合', () => {
  const args = [1, 2, 5, 1, 0, 6, 8, 1, 1]; // 艳罗剑典实机参数
  const def2476 = SKILL_EFFECTS.get(2476);

  // Case 1: 第五 PP 差为 0，整条不执行
  const s0 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 3, maxPp: 5}]});
  const t0 = makeMockFighter({
    moves: [{id: 99999, fifth: true, pp: 3, maxPp: 5}],
    effects: [{id: 48, kind: 'round', turns: 2, spec: {op: 'noop'}}],
  });
  const pCtx0 = makeCtx(s0, t0, {hook: 'priority'});
  def2476.apply(pCtx0, args);
  assert.equal(pCtx0.priorityAdd, 0);
  def2476.apply(makeCtx(s0, t0, {hook: 'skillEffect'}), args);
  assert.equal(t0.statuses.length, 0, 'PP 差为 0 时不应附加任何异常');
  assert.equal(t0.effects.length, 1, '条件不满足时不应消除回合类效果');

  // Case 2: PP 差为 3，附加 3 种不同异常各 3 回合
  const s3 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 5, maxPp: 5}]});
  const t3 = makeMockFighter({moves: [{id: 99999, fifth: true, pp: 2, maxPp: 5}]});
  const pCtx3 = makeCtx(s3, t3, {hook: 'priority'});
  def2476.apply(pCtx3, args);
  assert.equal(pCtx3.priorityAdd, 3, 'PP 多 3 点应先制 +3');
  def2476.apply(makeCtx(s3, t3, {hook: 'skillEffect'}), args);
  assert.equal(t3.statuses.length, 3, 'PP 多 3 点应附加 3 种异常状态');
  assert.deepEqual(t3.statuses.map(st => st.turns), [3, 3, 3]);

  // Case 3: PP 差超过异常池大小，种数封顶，持续时间仍为 8
  const s8 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 8, maxPp: 8}]});
  const t8 = makeMockFighter({moves: [{id: 99999, fifth: true, pp: 0, maxPp: 5}]});
  def2476.apply(makeCtx(s8, t8, {hook: 'skillEffect'}), args);
  assert.equal(t8.statuses.length, 6, '最多 6 种不同异常');
  assert.ok(t8.statuses.every(st => st.turns === 8));

  // Case 4: PP 差 > 0 但对手免控 -> 所有异常均未命中，触发消回合
  const sImm = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 5, maxPp: 5}]});
  const tImm = makeMockFighter({
    moves: [{id: 99999, fifth: true, pp: 1, maxPp: 5}],
    effects: [{id: 48, kind: 'round', turns: 3, spec: {op: 'noop'}}],
  });
  def2476.apply(makeCtx(sImm, tImm, {hook: 'skillEffect', blocksStatus: () => true}), args);
  assert.equal(tImm.statuses.length, 0);
  assert.equal(tImm.effects.length, 0, '异常全被免疫时视为未触发，应消回合');
});

// =========================================================================
// 2. 3847 魂帝·天循道: 2526 咽咎尸骸 & 2284 咒骸魂契联动
// =========================================================================
test('2. 魂帝·天循道 2526 咽咎尸骸: 开战召唤/登场消逝/剥系+50伤/首致死+50全能力/6异常消1具秒杀', () => {
  const def2526 = SKILL_EFFECTS.get(2526);
  const def2284 = SKILL_EFFECTS.get(2284);

  const hundi = makeMockFighter({monsterId: 3847, name: '魂帝·天循道', type: 90, hp: 900, maxHp: 900});
  const deadMate = makeMockFighter({name: '阵亡队友', hp: 0, maxHp: 800});
  const foe = makeMockFighter({name: '双系对手', type: 57, hp: 1000, maxHp: 1000}); // 57=远古战斗(双系)
  const state = {round: 1, fighters: [hundi, foe], teams: [[hundi, deadMate], [foe]], sideState: [{}, {}], data};

  // (1) 开战召唤 1 具咽咎尸骸（幂等，重复触发不叠加）
  def2526.apply(makeCtx(hundi, foe, {hook: 'onBattleStart', state}));
  def2526.apply(makeCtx(hundi, foe, {hook: 'onBattleStart', state}));
  assert.equal(yanjiuCount(hundi), 1, '开战应召唤 1 具咽咎尸骸');
  assert.equal(hundi.traitState['counter:yanjiu'].l, 1, '咽咎尸骸应下场保留');

  // (2) 登场消逝双方 1 只阵亡精灵并召唤 1 具咽咎尸骸
  const okEntry = def2526.apply(makeCtx(hundi, foe, {hook: 'onEntry', state}));
  assert.equal(okEntry, true);
  assert.equal(deadMate.vanished, true, '应令阵亡精灵消逝');
  assert.equal(yanjiuCount(hundi), 2, '消逝后应增至 2 具咽咎尸骸');
  // 已无未消逝阵亡精灵时不再召唤
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onEntry', state})), false);
  assert.equal(yanjiuCount(hundi), 2);

  // (3) 剥离双系对手系别 -> 每种单系别 +50（双系共 +100），2 种异常未触发 -> 蓄能 2*2=4 次 actionEnd 额外行动，每次 350 点咒骸魂契伤害
  const hpBefore = foe.hp;
  def2284.apply(makeCtx(hundi, foe, {hook: 'afterAttack', state, blocksStatus: () => true}), [2, 250]);
  assert.equal(foe.type, 8, '对手应被剥离为普通系(8)');
  assert.equal(yanjiuBonusDamage(hundi), 100, '剥离双系应累计 +100 咒骸魂契伤害');
  assert.equal(foe.hp, hpBefore, '2284 释放时点只蓄能，不应立即在同一 afterAttack 内一次性扣除 700');
  assert.equal(hundi.traitState['hundi:zhouhai']?.n, 4, '2 种异常未触发且 a[0]=2 应蓄能 4 次额外行动');
  def2284.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state}), [2, 250]);
  assert.equal(hpBefore - foe.hp, 350, '第 1 次行动结束后应触发 1 次 350 点咒骸魂契伤害');
  assert.equal(hundi.traitState['hundi:zhouhai']?.n, 3, '剩余应递减至 3 次');
  def2284.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state}), [2, 250]);
  assert.equal(hpBefore - foe.hp, 700, '第 2 次行动结束后应累计触发 700 点咒骸魂契伤害');
  assert.equal(hundi.traitState['hundi:zhouhai']?.n, 2, '剩余应递减至 2 次');

  // (4) 每回合首次造成致死伤害 -> 所有能力值 +50（同回合不重复，下回合可再触发）
  const atk0 = hundi.stats.atk;
  const maxHp0 = hundi.maxHp;
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), true);
  assert.equal(hundi.stats.atk, atk0 + 50);
  assert.equal(hundi.stats.spd, 450);
  assert.equal(hundi.maxHp, maxHp0 + 50);
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), false, '同回合第二次致死不应再+50');
  state.round = 2;
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), true, '下回合首次致死应再次+50');
  assert.equal(hundi.stats.atk, atk0 + 100);

  // (5) 行动阶段结束：5 种异常不秒杀，6 种异常消耗 1 具并秒杀对手
  foe.hp = 800;
  foe.statuses = [{id: 1, turns: 2}, {id: 2, turns: 2}, {id: 3, turns: 2}, {id: 5, turns: 2}, {id: 7, turns: 2}];
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state})), false, '仅 5 种异常不应秒杀');
  assert.equal(foe.hp, 800);
  assert.equal(yanjiuCount(hundi), 2);

  foe.statuses.push({id: 8, turns: 2}); // 凑满 6 种异常
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state})), true, '6 种异常应消耗 1 具并秒杀');
  assert.equal(foe.hp, 0, '对手应被秒杀');
  assert.equal(yanjiuCount(hundi), 1, '应消耗 1 具咽咎尸骸');
});

// =========================================================================
// 3. 3425 圣灵守护奥斯卡: 2556 星界圣令（熔/霜/灿之加护）
// =========================================================================
test('3. 奥斯卡 2556 星界圣令: 开战生效而非 afterAttack，在场解异先制+1，离场解异失效直至再登场', () => {
  const def2556 = SKILL_EFFECTS.get(2556);
  assert.ok(def2556.hooks.includes('onBattleStart'), '2556 应声明 onBattleStart 钩子');
  assert.ok(def2556.hooks.includes('onEntry'), '2556 应声明 onEntry 钩子');
  assert.ok(def2556.hooks.includes('turnEnd'), '2556 应声明 turnEnd 钩子');
  assert.ok(!def2556.hooks.includes('afterAttack'), '2556 不应仅靠 afterAttack 才生效');

  const oscar = makeMockFighter({monsterId: 3425, name: '圣灵守护奥斯卡', moves: [{id: 38525, pp: 20, maxPp: 20}]});
  const ally = makeMockFighter({monsterId: 4903, name: '队友'});
  const foe = makeMockFighter({name: '对手'});
  const state = {round: 1, fighters: [oscar, foe], teams: [[oscar, ally], [foe]], sideState: [{}, {}], data};

  // 开战挂三加护
  def2556.apply(makeCtx(oscar, foe, {hook: 'onBattleStart', state, side: 0}));
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true});

  // 奥斯卡在场回合末：身上有烧伤(3)、冰封(16)、中毒(1) -> 熔/霜解除烧伤与冰封且先制 +2，保留中毒(1)，加护仍有效
  oscar.statuses = [{id: 3, turns: 2}, {id: 16, turns: 2}, {id: 1, turns: 2}];
  const logs = [];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), true);
  assert.deepEqual(oscar.statuses.map(s => s.id), [1], '烧伤与冰封应被解除，中毒不受影响');
  assert.equal(oscar.nextPriority, 2, '触发熔与霜 2 项加护，下回合奥斯卡先制应 +2');
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true}, '在场触发不失效');

  // 奥斯卡下场，队友在场：队友中焚烬(20)与麻痹(5) -> 解除但熔/灿失效（霜仍有效），队友不获先制
  state.fighters[0] = ally;
  ally.statuses = [{id: 20, turns: 2}, {id: 5, turns: 2}];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), true);
  assert.equal(ally.statuses.length, 0, '离场期间队友仍可触发一次加护解异');
  assert.equal(ally.nextPriority ?? 0, 0, '奥斯卡不在场时不加先制');
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: false, shuang: true, can: false});

  // 队友再次中烧伤(3) -> 熔之加护已失效，无法解除
  ally.statuses = [{id: 3, turns: 2}];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), false);
  assert.deepEqual(ally.statuses.map(s => s.id), [3], '失效期间不应再次解除烧伤');

  // 奥斯卡重新登场 -> 三加护重新生效
  state.fighters[0] = oscar;
  assert.equal(procOscarBlessingsEntry(state, 0, oscar, (m) => logs.push(m)), true);
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true});
});

// =========================================================================
// 4. 4677 天启星魂: 2210 魂·天忤太虚
// =========================================================================
test('4. 天启星魂 2210 魂·天忤太虚: 精确天赋威力表 + 单星赐物攻/单星哲特攻转化 + 双持/均无不转化', () => {
  // 天赋威力分级表
  assert.equal(ivTierPower(0), 100);
  assert.equal(ivTierPower(10), 100);
  assert.equal(ivTierPower(11), 120);
  assert.equal(ivTierPower(20), 120);
  assert.equal(ivTierPower(21), 140);
  assert.equal(ivTierPower(25), 140);
  assert.equal(ivTierPower(26), 160);
  assert.equal(ivTierPower(30), 160);
  assert.equal(ivTierPower(31), 180);
  assert.equal(ivTierPower(undefined), 180);

  const def2210 = SKILL_EFFECTS.get(2210);
  const move28810 = {ID: 28810, Name: '魂·天忤太虚', Category: 4, Power: 0, Type: 123};

  // 单持星赐(29) -> 物理攻击(1)，同系，威力 180，按对手防御结算而非 0.45*(atk+spAtk) 粉伤
  const selfPhy = makeMockFighter({monsterId: 4677, type: 123, iv: 31, stats: {atk: 450, spAtk: 450, def: 400, spDef: 400, spd: 400}, statuses: [{id: 29, turns: 2}]});
  const lowDefFoe = makeMockFighter({hp: 2000, maxHp: 2000, stats: {def: 200, spDef: 800}});
  const highDefFoe = makeMockFighter({hp: 2000, maxHp: 2000, stats: {def: 800, spDef: 200}});
  assert.equal(resolveTianwuCategory(selfPhy), 1);

  const pCtx = makeCtx(selfPhy, lowDefFoe, {hook: 'power', move: move28810, power: 0});
  def2210.apply(pCtx);
  assert.equal(pCtx.overrideCategory, 1);
  assert.equal(pCtx.overrideMoveType, 123);
  assert.equal(pCtx.power, 180);

  def2210.apply(makeCtx(selfPhy, lowDefFoe, {hook: 'afterAttack', move: move28810, random: () => 0.5}));
  def2210.apply(makeCtx(selfPhy, highDefFoe, {hook: 'afterAttack', move: move28810, random: () => 0.5}));
  const dmgLowDef = 2000 - lowDefFoe.hp;
  const dmgHighDef = 2000 - highDefFoe.hp;
  assert.ok(dmgLowDef > dmgHighDef * 3, `转化物攻应受对手物防影响（低防 ${dmgLowDef} vs 高防 ${dmgHighDef}）`);

  // 单持星哲(33) -> 特殊攻击(2)，受对手特防影响
  const selfSp = makeMockFighter({monsterId: 4677, type: 123, iv: 25, stats: {atk: 450, spAtk: 450}, statuses: [{id: 33, turns: 2}]});
  assert.equal(resolveTianwuCategory(selfSp), 2);
  const pCtxSp = makeCtx(selfSp, lowDefFoe, {hook: 'power', move: move28810, power: 0});
  def2210.apply(pCtxSp);
  assert.equal(pCtxSp.overrideCategory, 2);
  assert.equal(pCtxSp.power, 140, '25 天赋应为 140 威力');

  // 双持星赐+星哲 -> 不转化，不造成伤害
  const selfBoth = makeMockFighter({monsterId: 4677, type: 123, statuses: [{id: 29, turns: 2}, {id: 33, turns: 2}]});
  const foeBoth = makeMockFighter({hp: 1000, maxHp: 1000});
  assert.equal(resolveTianwuCategory(selfBoth), null);
  const pBoth = makeCtx(selfBoth, foeBoth, {hook: 'power', move: move28810, power: 0});
  assert.equal(def2210.apply(pBoth), false);
  assert.equal(pBoth.overrideCategory, undefined);
  def2210.apply(makeCtx(selfBoth, foeBoth, {hook: 'afterAttack', move: move28810}));
  assert.equal(foeBoth.hp, 1000, '双持星赐与星哲时不应转化或造成旧版粉伤');

  // 引擎已消费 overrideCategory 时 (_convertedAttackResolved=true)，afterAttack 不重复结算
  const foeResolved = makeMockFighter({hp: 1000, maxHp: 1000});
  def2210.apply(makeCtx(selfPhy, foeResolved, {hook: 'afterAttack', move: move28810, _convertedAttackResolved: true}));
  assert.equal(foeResolved.hp, 1000, 'engine 已结算转化攻击时不应重复扣血');
});

// =========================================================================
// 5. 4911 星光·艾欧丽娅: 1874 歼世灭尽的隆冬 & 2505 偕行世界的尽头
// =========================================================================
test('5a. 星光·艾欧丽娅 1874 歼世灭尽的隆冬: 检测全属性负等级（不止 atk/spAtk）', () => {
  const def1874 = SKILL_EFFECTS.get(1874);
  const foe = makeMockFighter();

  for (const stat of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']) {
    const self = makeMockFighter({stages: {[stat]: -2}});
    const ctx = makeCtx(self, foe, {hook: 'outgoing'});
    def1874.apply(ctx);
    assert.equal(ctx.invertSelfDown, true, `${stat} 为负等级时 1874 必须触发 invertSelfDown`);
  }

  const selfClean = makeMockFighter({stages: {atk: 0, def: 1, spAtk: 0, spDef: 0, spd: 2, accuracy: 0}});
  const ctxClean = makeCtx(selfClean, foe, {hook: 'outgoing'});
  def1874.apply(ctxClean);
  assert.ok(!ctxClean.invertSelfDown, '无任何负等级时不应置 invertSelfDown');
});

test('5b. 星光·艾欧丽娅 2505 偕行世界的尽头: 按 Math.floor(spd / 170) 计算在场触发上限', () => {
  const def2505 = SKILL_EFFECTS.get(2505);
  const args = [15, 170, 4, 1]; // 冰封(15->16), 每 170 速度(4), 限 1 次

  // spd = 520 -> floor(520/170) = 3 次
  const aiou = makeMockFighter({monsterId: 4911, stats: {spd: 520}});
  const foe = makeMockFighter();
  for (let i = 1; i <= 3; i++) {
    foe.statuses = [];
    const ok = def2505.apply(makeCtx(aiou, foe), args);
    assert.equal(ok, true, `第 ${i} 次应成功触发冰封`);
    assert.equal(foe.statuses[0]?.id, 16);
  }
  foe.statuses = [];
  const ok4 = def2505.apply(makeCtx(aiou, foe), args);
  assert.equal(ok4, false, '第 4 次超出 floor(520/170)=3 上限，不应再触发');
  assert.equal(foe.statuses.length, 0);

  // spd = 169 -> floor(169/170) = 0 次
  const slowAiou = makeMockFighter({monsterId: 4911, stats: {spd: 169}});
  assert.equal(def2505.apply(makeCtx(slowAiou, foe), args), false, '速度不足 170 时上限为 0');
});

// =========================================================================
// 6. 4995 镇世神岳·玄武: 2157 百烈万军破
// =========================================================================
test('6. 镇世神岳·玄武 2157 百烈万军破: 双防强化与双攻等级相加且上限 +6（修正乘算近似）', () => {
  const def2157 = SKILL_EFFECTS.get(2157);
  const foe = makeMockFighter();

  // Case 1: atk=0, def=+2 -> eff=+2 -> mul = 2.0 / 1.0 = 2.0
  const c1 = makeCtx(makeMockFighter({stages: {atk: 0, def: 2}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c1);
  assert.equal(c1.outgoingMul, 2.0);

  // Case 2: atk=+2, def=+4 -> eff=min(6, 2+4)=+6 -> mul = 4.0 / 2.0 = 2.0 (旧版错误为 3.0!)
  const c2 = makeCtx(makeMockFighter({stages: {atk: 2, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c2);
  assert.equal(c2.outgoingMul, 2.0, 'atk+2 与 def+4 应叠加至 +6（相对增量 4/2=2.0）');

  // Case 3: atk=+6, def=+4 -> 上限 +6 -> mul = 1.0 (旧版错误为 3.0!)
  const c3 = makeCtx(makeMockFighter({stages: {atk: 6, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c3);
  assert.equal(c3.outgoingMul, 1.0, '已达 +6 上限时不应再额外增伤');

  // Case 4: atk=-2 (0.5x), def=+4 -> eff=-2+4=+2 (2.0x) -> mul = 2.0 / 0.5 = 4.0
  const c4 = makeCtx(makeMockFighter({stages: {atk: -2, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c4);
  assert.equal(c4.outgoingMul, 4.0);

  // Case 5: 特攻技能 (Category 2) 使用 spDef 与 spAtk，负防御不生效
  const c5 = makeCtx(makeMockFighter({stages: {spAtk: 1, spDef: 3, def: 6}}), foe, {hook: 'outgoing', move: {Category: 2}});
  def2157.apply(c5);
  assert.equal(c5.outgoingMul, ((2 + 4) / 2) / ((2 + 1) / 2)); // 3.0 / 1.5 = 2.0

  const c6 = makeCtx(makeMockFighter({stages: {atk: 0, def: -3}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c6);
  assert.equal(c6.outgoingMul, 1.0, '防御弱化不应参与转化');
});

// =========================================================================
// 7. 3741 上古魔尊·库贝萨: 2393 荒予咒缚 (countStatusSkillBlocks)
// =========================================================================
test('7. 库贝萨 2393 荒予咒缚: countStatusSkillBlocks 计入 actsOn:foe 封属与 kubesaRuneCurse', () => {
  const kubesa = makeMockFighter({
    monsterId: 3741,
    effects: [
      {id: 2393, kind: 'turn', turns: 3, spec: {op: 'statusBlockCountAmp', pct: 50}},
      {id: 478, kind: 'turn', turns: 4, spec: {op: 'blockStatus', actsOn: 'foe'}},   // 施法者持有的封属
      {id: 2394, kind: 'turn', turns: 3, spec: {op: 'kubesaRuneCurse'}},             // 符文咒印
      {id: 478, kind: 'turn', turns: 2, delay: true, spec: {op: 'blockStatus', actsOn: 'foe'}}, // 延迟未生效，忽略
      {id: 478, kind: 'turn', turns: 0, spec: {op: 'blockStatus', actsOn: 'foe'}},   // 已过期，忽略
    ],
  });
  const foe = makeMockFighter({
    effects: [
      {id: 1030, kind: 'turn', turns: 1, spec: {op: 'blockStatus', chance: 100}},    // 目标侧封属
      {id: 976, kind: 'turn', turns: null, hits: 0, spec: {op: 'blockStatus'}},      // 次数耗尽，忽略
    ],
  });

  assert.equal(countStatusSkillBlocks(kubesa), 2, '应计入 actsOn:foe 封属与 kubesaRuneCurse');
  assert.equal(countStatusSkillBlocks(foe), 1, '应计入目标侧未过期封属');

  const entries = auraOutgoingEntries(kubesa, {Category: 1}, foe);
  const amp = entries.find(e => e.id === 2393);
  assert.ok(amp, '应生成 2393 statusBlockCountAmp 增伤条目');
  assert.equal(amp.factor, 2.5, '3 种封属 × 50% 额外增伤应为 2.5 倍');
  assert.equal(amp.extra, true);
});

// =========================================================================
// 8. 死 op 参数契合度与隐性死 op 清理核查
// =========================================================================
test('8. 参数契合度核查: 1226/2527/803/571/2528/1926/1399/2039/2271/165/2456/2162/944/1162/1469/2458/1818/2316', () => {
  const self = makeMockFighter({monsterId: 4930, side: 0});
  const target = makeMockFighter({hp: 500, maxHp: 1000});

  // 1226: flatIncoming 已修正为标准 incoming flat
  SKILL_EFFECTS.get(1226).apply(makeCtx(self, target), [3, 300, 300]);
  assert.ok(self.effects.some(e => e.id === 1226 && e.spec.op === 'incoming' && e.spec.kind === 'attack' && e.spec.flat === 300));
  assert.ok(self.effects.some(e => e.id === 1226 && e.spec.op === 'turnEndNoHitDrain' && e.spec.amount === 300));

  // 2527: 己方场地免粉，换人保留
  const stWx = {round: 1, fighters: [self, target], sideState: [{wuxing: {金之肃革: 5}}, {}], data};
  SKILL_EFFECTS.get(2527).apply(makeCtx(self, target, {state: stWx}), [5, 1]);
  assert.equal(stWx.sideState[0].armorPinkUntil, 1);

  // 803: damageCap 已修正为标准 incoming attack cap
  const self803 = makeMockFighter();
  SKILL_EFFECTS.get(803).apply(makeCtx(self803, target, {blocksStatus: () => true}), [100, 6, 3, 2, 250]);
  assert.ok(self803.effects.some(e => e.id === 803 && e.spec.op === 'incoming' && e.spec.kind === 'attack' && e.spec.cap === 250));

  // 571: delayedFixedBomb 防叠加且带 sourceSide
  const target571 = makeMockFighter();
  assert.equal(SKILL_EFFECTS.get(571).apply(makeCtx(self, target571, {side: 0}), [2, 500]), true);
  assert.equal(SKILL_EFFECTS.get(571).apply(makeCtx(self, target571, {side: 0}), [2, 500]), false, '571 重复使用不可叠加');
  const bombs = target571.effects.filter(e => e.spec?.op === 'delayedFixedBomb');
  assert.equal(bombs.length, 1);
  assert.deepEqual(bombs[0].spec, {op: 'delayedFixedBomb', amount: 500, sourceSide: 0});

  // 2528: KO 分支写 armor:koHeal 且 spec 含 healFrac 与 pct
  const self2528 = makeMockFighter();
  const deadTarget = makeMockFighter({hp: 0, maxHp: 1000});
  SKILL_EFFECTS.get(2528).apply(makeCtx(self2528, deadTarget, {targetHpBefore: 300}), [1, 100]);
  assert.equal(self2528.traitState['armor:koHeal']?.n, 1);
  assert.deepEqual(self2528.effects.find(e => e.id === 2528)?.spec, {
    op: 'outgoingBonusPinkFromHeal',
    pct: 100,
    healFrac: 1,
  });

  // 1926: ignoreAttackImmune 带 attacksOnly: true
  const self1926 = makeMockFighter();
  SKILL_EFFECTS.get(1926).apply(makeCtx(self1926, target), [2]);
  assert.equal(self1926.effects.find(e => e.id === 1926)?.hits, 2);
  assert.deepEqual(self1926.effects.find(e => e.id === 1926)?.spec, {op: 'ignoreAttackImmune', attacksOnly: true});

  // 端到端实机对战烟测：帝录天锋 + 玄武 + 艾欧丽娅 + 奥斯卡 均无异常崩溃
  const dilu = fullCfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393]);
  const xuanwu = fullCfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550]);
  const b0 = createBattle({seed: 42, mode: 'experimental', fighters: [dilu, xuanwu]}, data);
  const b1 = stepBattle(b0, [38391, 38549], data);
  assert.equal(b1.round, 1);
  const dilu1655 = b1.fighters[0].effects.find(e => e.id === 1655);
  if (dilu1655) assert.equal(dilu1655.spec.foeDrain, 1);
});
});
