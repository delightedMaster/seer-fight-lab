import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, previewTurnOrder, applyBlockGuards} from './engine.mjs';
import {applyStatus, addWeaknessLayer} from './statuses.mjs';
import {clearStageSign, clearMoveSlotsPp} from './effects/ops.mjs';
import {takeFoeUp, reverseFoeUp, reverseSelfDown, clearSelfDown} from './effects/conditional-stage.mjs';
import {runAttackDamagePipeline} from './damage-pipeline.mjs';
import {
  applyPinkOutgoingAmp,
  isOffFieldTargetBlocked,
  procSpecStatUpCleared,
} from './effects/spec-op-handlers.mjs';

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

test('14c. turnEndStatusOrFlatGuard (1162) inflicts status at turn end, or grants flat attack guard when blocked', () => {
  // Positive: inflicts 害怕 (id 7)
  const b0 = makeBattle(dummyCfg(), dummyCfg());
  b0.fighters[0].effects.push({
    id: 1162, kind: 'turn', turns: 2,
    spec: {op: 'turnEndStatusOrFlatGuard', chance: 100, statusId: 7, hits: 1, reduce: 300},
  });
  const b1 = stepBattle(b0, [DUMMY_STATUS, DUMMY_STATUS], data);
  assert.ok(b1.fighters[1].statuses.some(s => s.id === 7), '1162 inflicts 害怕 at turn end');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'incoming' && e.spec?.flat === 300), false);

  // Fallback: foe has status immunity (48) -> grants flat 300 incoming reduction for 1 hit
  const bImm0 = makeBattle(dummyCfg(), dummyCfg());
  bImm0.fighters[0].effects.push({
    id: 1162, kind: 'turn', turns: 2,
    spec: {op: 'turnEndStatusOrFlatGuard', chance: 100, statusId: 7, hits: 1, reduce: 300},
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
