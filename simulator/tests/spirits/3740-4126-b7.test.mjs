import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { SKILL_EFFECTS, CONDITIONAL_HELPERS } from '../../effects/registry.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  queryRuleSum,
  runRuleHooks,
  runRegisteredOnLeave,
  STAY_STATE_PREFIXES,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import {
  CANGLAN_ID,
  canglanPlugin,
  canglanWaterCount,
  shiyanTearCount,
  addEternalWater,
  addShiyanTear,
  canglanShieldCapPink,
  hasShiyanNoShield,
  hasShiyanNoImmune,
  isCanglanUnshielded,
  clearShiyanTearsIfCanglanDead,
} from '../../spirits/3740-canglan.mjs';
import {
  URANUS_ID,
  wulanuosiPlugin,
} from '../../spirits/4126-wulanuosi.mjs';

const data = loadData({ dataRoot: defaultDataRoot() });
const waitItem = { type: 'item', item: 'pp' };

const CANGLAN_MOVES = [37807, 37806, 28972, 26427, 37808];
const URANUS_MOVES = [34594, 27347, 27348, 34598, 34599];
const DUMMY_MOVES = [19366, 24779, 24780, 19368, 19369];

function findSoulDef(id) {
  return Object.values(data.soulCatalog.definitions).find((d) => d?.id === id);
}

function makeMiniData(moveOverrides = {}) {
  const moves = data.moves.map((m) => (moveOverrides[m.ID] ? { ...m, ...moveOverrides[m.ID] } : m));
  return {
    moves,
    effects: data.effects,
    types: data.types,
    relations: data.relations,
    soulCatalog: data.soulCatalog,
    monsters: data.monsters,
  };
}

function makeCanglanCfg(overrides = {}) {
  return {
    monsterId: CANGLAN_ID,
    moveIds: CANGLAN_MOVES,
    soul: { mode: 'model', id: 'effectIcon:1932' },
    stats: { hp: 1200, atk: 200, def: 380, spAtk: 560, spDef: 380, spd: 320 },
    ...overrides,
  };
}

function makeUranusCfg(overrides = {}) {
  return {
    monsterId: URANUS_ID,
    moveIds: URANUS_MOVES,
    soul: { mode: 'model', id: 'effectIcon:1357' },
    stats: { hp: 1000, atk: 180, def: 340, spAtk: 540, spDef: 340, spd: 600 },
    ...overrides,
  };
}

function makeDummyCfg(overrides = {}) {
  return {
    monsterId: 3056,
    moveIds: DUMMY_MOVES,
    soul: { mode: 'off' },
    stats: { hp: 1500, atk: 250, def: 320, spAtk: 250, spDef: 320, spd: 200 },
    ...overrides,
  };
}

function mkBattle(teamA, teamB, seed, d = data) {
  return createBattle({ seed, mode: 'experimental', teams: [teamA, teamB] }, d);
}

function makeStatusEffectCtx(self, target, state, extra = {}) {
  const logs = [];
  return {
    self,
    target,
    state,
    side: 0,
    hook: 'afterAttack',
    round: state?.round ?? 1,
    random: () => 0.01,
    log: (t) => logs.push(t),
    logs,
    damage: (who, amt) => {
      const loss = Math.min(who.hp, Math.max(0, Math.floor(amt)));
      who.hp -= loss;
      return loss;
    },
    applyTrue: (_who, amt) => Math.max(0, Math.floor(amt)),
    applyPink: (_who, amt) => Math.max(0, Math.floor(amt)),
    heal: (who, amt) => {
      const gain = Math.min(who.maxHp - who.hp, Math.max(0, Math.floor(amt)));
      who.hp += gain;
      return gain;
    },
    clearRound: () => ({ cleared: 0 }),
    blocksStatus: () => false,
    blocksStatDown: () => false,
    blocksClearStatUp: () => false,
    canStage: () => true,
    ...extra,
  };
}

test('Plugins register with default compilerPriority=200 and compile souls cleanly', () => {
  const p3740 = getSpiritPlugin(CANGLAN_ID);
  const p4126 = getSpiritPlugin(URANUS_ID);
  assert.equal(p3740, canglanPlugin);
  assert.equal(p4126, wulanuosiPlugin);
  assert.equal(p3740.compilerPriority, 200);
  assert.equal(p4126.compilerPriority, 200);

  for (const id of [2262, 2263, 2264, 834, 67, 869]) {
    assert.ok(SKILL_EFFECTS.has(id), `SE#${id} should be registered`);
  }
  assert.ok(SKILL_EFFECTS.get(2263).hooks.includes('skillEffect'), 'SE#2263 must run on skillEffect');
  assert.ok(SKILL_EFFECTS.get(2262).hooks.includes('afterAttack'), 'SE#2262 must stay on afterAttack');
  assert.ok(SKILL_EFFECTS.get(834).hooks.includes('afterAttack'), 'SE#834 must stay on afterAttack');
  assert.ok(SKILL_EFFECTS.get(67).hooks.includes('unbeatenEnd'), 'SE#67 must run on unbeatenEnd');
  assert.ok(STAY_STATE_PREFIXES.has('skill:869:'), 'skill:869: prefix must be stay-scoped');

  const d1932 = findSoulDef('effectIcon:1932');
  const d1014 = findSoulDef('effectIcon:1014');
  const d1357 = findSoulDef('effectIcon:1357');
  assert.deepEqual(compileSoulText(d1932.description).families, ['meta-canglan-1932']);
  assert.deepEqual(compileSoulText(d1014.description).families, ['meta-canglan-1014']);
  assert.deepEqual(compileSoulText(d1357.description).families, ['meta-uranus-1357']);
});

test('3740 S1-2: pink shield cap applies only to entry shield, not later non-entry shields', () => {
  const b = mkBattle([makeCanglanCfg()], [makeDummyCfg()], 11);
  const canglan = b.fighters[0];
  assert.equal(canglan.shield, 400);
  assert.equal(canglan.traitState?.['canglan:entryShield']?.n, 1);
  assert.equal(canglanShieldCapPink(canglan, 650), 400);
  assert.equal(queryRuleFirst(RULE_CHANNELS.PINK_SHIELD_CAP, { fighter: canglan, amount: 650 }), 400);
  assert.equal(canglanShieldCapPink(canglan, 200), 200);

  // Entry shield drops to 150 -> caps at 150
  canglan.shield = 150;
  assert.equal(canglanShieldCapPink(canglan, 300), 150);

  // Break shield -> entryShield cleared
  canglan.shield = 0;
  assert.equal(canglanShieldCapPink(canglan, 300), 300);
  assert.equal(canglan.traitState?.['canglan:entryShield'], undefined);

  // Non-entry shield (e.g. 沧海永存) granted later -> does NOT cap pink damage
  canglan.shield = 400;
  assert.equal(canglanShieldCapPink(canglan, 650), 650);
  assert.equal(queryRuleFirst(RULE_CHANNELS.PINK_SHIELD_CAP, { fighter: canglan, amount: 650 }), undefined);
});

test('3740 S2-2: FREE_PP_SLOT keeps pp>0 free while unshielded but blocks pp===0', () => {
  const b = mkBattle([makeCanglanCfg()], [makeDummyCfg()], 12);
  const canglan = b.fighters[0];
  canglan.shield = 0;
  assert.equal(isCanglanUnshielded(canglan), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: canglan, slot: { id: 37806, pp: 5 } }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: canglan, slot: { id: 37806, pp: 0 } }), false);
});

test('3740 S4-1: eternalWater clears on leave when < 8 stacks and persists at 8 stacks', () => {
  const b = mkBattle([makeCanglanCfg(), makeDummyCfg()], [makeDummyCfg()], 13);
  const canglan = b.fighters[0];
  addEternalWater(canglan, 3);
  assert.equal(canglanWaterCount(canglan), 3);
  runRegisteredOnLeave(canglan, { state: b, side: 0, reason: 'voluntarySwitch' });
  assert.equal(canglanWaterCount(canglan), 0);

  addEternalWater(canglan, 8);
  assert.equal(canglanWaterCount(canglan), 8);
  runRegisteredOnLeave(canglan, { state: b, side: 0, reason: 'voluntarySwitch' });
  assert.equal(canglanWaterCount(canglan), 8);
});

test('3740 S3-1: battlePhaseEnd grants attackDamageImmuneHits (not attackImmuneHits) when hit', () => {
  const mini = makeMiniData({
    19366: { Name: 'Tap', Category: 1, Type: 8, Power: 40, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
    26427: { Name: 'Wait', Category: 4, Type: 8, Power: 0, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
  });
  const b0 = mkBattle(
    [makeCanglanCfg()],
    [makeDummyCfg({ stats: { hp: 1500, atk: 500, def: 300, spAtk: 500, spDef: 300, spd: 200 } })],
    14,
    mini,
  );
  // Break shield so the enemy attack deals >0 HP damage this round
  b0.fighters[0].shield = 0;
  const b1 = stepBattle(b0, [26427, 19366], mini);
  assert.ok(b1.fighters[0].attackDamageImmuneHits >= 1, 'should grant attackDamageImmuneHits (挡伤)');
  assert.equal(b1.fighters[0].attackImmuneHits ?? 0, 0, 'should NOT grant attackImmuneHits (狮盔)');
});

test('3740 tears rules: BLOCKS_SHIELD_GAIN (3), BLOCKS_IMMUNE_GAIN (4), ON_FIGHTER_ENTER, ON_KO_TEAM_EFFECT', () => {
  const b = mkBattle([makeCanglanCfg()], [makeDummyCfg(), makeDummyCfg()], 15);
  const foe = b.fighters[1];
  addShiyanTear(foe, 3, b);
  assert.equal(hasShiyanNoShield(foe), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter: foe }), true);
  assert.equal(hasShiyanNoImmune(foe), false);

  addShiyanTear(foe, 1, b);
  assert.equal(shiyanTearCount(foe), 4);
  assert.equal(hasShiyanNoImmune(foe), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_IMMUNE_GAIN, { fighter: foe }), true);

  // ON_FIGHTER_ENTER propagates tears from sideState when 3740 alive
  const incoming = b.teams[1][1];
  assert.equal(shiyanTearCount(incoming), 0);
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_ENTER, { state: b, side: 1, fighter: incoming });
  assert.equal(shiyanTearCount(incoming), 4);

  // ON_KO_TEAM_EFFECT (postDeath) clears tears once 3740 is KO'd
  b.fighters[0].hp = 0;
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state: b, fighter: b.fighters[0], koSide: 0 });
  assert.equal(shiyanTearCount(foe), 0);
  assert.equal(b.sideState[1].canglanShiyanTears, 0);
  assert.doesNotThrow(() => clearShiyanTearsIfCanglanDead(b));
});

test('3740 SE#2262 accumulates tears onto eternalWater (M2-4)', () => {
  const b = mkBattle([makeCanglanCfg()], [makeDummyCfg()], 16);
  const self = b.fighters[0];
  const foe = b.fighters[1];
  addEternalWater(self, 1);
  addShiyanTear(foe, 3, b);
  const ctx = makeStatusEffectCtx(self, foe, b);
  assert.equal(SKILL_EFFECTS.get(2262).apply(ctx, []), true);
  assert.equal(canglanWaterCount(self), 4, 'should add 3 onto existing 1 (1+3=4)');

  // When cur >= tears, returns false and does not change
  assert.equal(SKILL_EFFECTS.get(2262).apply(ctx, []), false);
  assert.equal(canglanWaterCount(self), 4);
});

test('3740 SE#2263 runs in skillEffect, fires breakShield aura, clears entryShield, and enables double-tear', () => {
  const mini = makeMiniData({
    37807: { Name: 'Float', Category: 2, Type: 2, Power: 40, MustHit: 1, Accuracy: 100, SideEffect: [2263], SideEffectArg: [250] },
    19366: { Name: 'Wait', Category: 4, Type: 8, Power: 0, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
  });
  const b0 = mkBattle([makeCanglanCfg()], [makeDummyCfg()], 17, mini);
  const foe = b0.fighters[1];
  // Attach a 1751 shield-break aura (100 fixed + bind) to verify procShieldBreakAuras fires
  b0.fighters[0].effects.push({
    id: 1751,
    kind: 'turn',
    turns: null,
    hits: null,
    shield: null,
    bind: 'self',
    spec: { op: 'onShieldBreak', fixed: 100, chance: 100, statusId: 28 },
  });
  const hpBefore = foe.hp;
  const b1 = stepBattle(b0, [37807, 19366], mini);
  const selfAfter = b1.fighters[0];
  const foeAfter = b1.fighters[1];
  assert.equal(selfAfter.shield, 0);
  assert.equal(selfAfter.traitState?.['canglan:entryShield'], undefined);
  assert.equal(selfAfter.effects.some((e) => e.spec?.op === 'onShieldBreak'), false, 'break aura should have been consumed');
  assert.ok(foeAfter.hp < hpBefore);
  // beforeSkill (+1 water while shielded) -> SE#2263 breaks shield (+1 tear) -> afterSkill unshielded (+1 tear)
  assert.equal(canglanWaterCount(selfAfter), 1);
  assert.equal(shiyanTearCount(foeAfter), 2, 'one hit should yield 2 tears (SE#2263 + unshielded afterSkill)');
});

test('3740 SE#2264 splits percent/true damage by waters/8 and drains by tears/4', () => {
  const b = mkBattle([makeCanglanCfg()], [makeDummyCfg()], 18);
  const self = b.fighters[0];
  const foe = b.fighters[1];
  self.hp = 600;
  addEternalWater(self, 8);
  addShiyanTear(foe, 4, b);
  const ctx = { ...makeStatusEffectCtx(self, foe, b), h: CONDITIONAL_HELPERS };
  const foeBefore = foe.hp;
  const selfBefore = self.hp;
  assert.equal(SKILL_EFFECTS.get(2264).apply(ctx, [25]), true);
  // 25% of 1200 = 300, all 8/8 trueDamage, all 4/4 drained
  assert.equal(foeBefore - foe.hp, 300);
  assert.equal(self.hp - selfBefore, 300);
});

test('3740 legacy effectIcon:1014 compiles and scales attack damage up to +100%', () => {
  const mini = makeMiniData({
    37806: { Name: 'Hit', Category: 2, Type: 2, Power: 40, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
    19366: { Name: 'Wait', Category: 4, Type: 8, Power: 0, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
  });
  let s = mkBattle(
    [makeCanglanCfg({ soul: { mode: 'model', id: 'effectIcon:1014' } })],
    [makeDummyCfg()],
    19,
    mini,
  );
  assert.equal(s.fighters[0].shield, 400);
  s = stepBattle(s, [37806, 19366], mini);
  assert.equal(s.fighters[0].traitState?.['canglan:1014Amp']?.n, 1);
  for (let i = 0; i < 4; i++) s = stepBattle(s, [37806, 19366], mini);
  assert.equal(s.fighters[0].traitState?.['canglan:1014Amp']?.n, 4, 'should cap at 4 stacks (+100%)');
});

test('4126 PRIORITY_DELTA adds exactly +2 (no double-count with legacy b7a:uranusBloodPact)', () => {
  const b = mkBattle([makeUranusCfg(), makeDummyCfg()], [makeDummyCfg()], 21);
  const ally = b.teams[0][1];
  ally.traitState = { 'uranus:bloodPact': { k: 'counter', a: 600, p: 0, l: 1, b: 1, e: 0, n: 3 } };
  const atkDelta = queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, { fighter: ally, move: { Category: 2 } });
  const statusDelta = queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, { fighter: ally, move: { Category: 4 } });
  assert.equal(atkDelta, 2, 'bloodPact must add +2 priority, NOT +4');
  assert.equal(statusDelta, 0);
});

test('4126 ON_FIGHTER_LEAVE_FIELD sets pendingUranusPact on voluntary switch and grants bloodShield on voluntary switch-in', () => {
  const b0 = mkBattle([makeUranusCfg(), makeDummyCfg()], [makeDummyCfg()], 22);
  // Initial entry should NOT grant bloodShield
  assert.equal(b0.fighters[0].traitState?.['uranus:bloodShield'], undefined);

  // Directly test ON_FIGHTER_LEAVE_FIELD rule channel
  runRuleHooks(RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD, {
    state: b0, side: 0, fighter: b0.fighters[0], reason: 'voluntarySwitch',
  });
  assert.equal(b0.sideState[0].pendingUranusPact, 600);

  // Reset and test full switch-out -> switch-in flow
  b0.sideState[0].pendingUranusPact = 0;
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, waitItem], data);
  assert.equal(b1.fighters[0].traitState?.['uranus:bloodPact']?.a, 600);
  assert.equal(b1.fighters[0].traitState?.['uranus:bloodPact']?.n, 2); // ticked once at round end

  // Voluntary switch-in grants Uranus bloodShield
  const b2 = mkBattle([makeDummyCfg(), makeUranusCfg()], [makeDummyCfg()], 23);
  const uranus = b2.teams[0][1];
  uranus._voluntarySwitchIn = true;
  const ctx = makeStatusEffectCtx(uranus, b2.fighters[1], b2);
  assert.equal(wulanuosiPlugin.primitives.uranusEntry({}, ctx), true);
  assert.equal(uranus.traitState?.['uranus:bloodShield']?.n, 1);
  assert.equal(uranus._voluntarySwitchIn, undefined);
});

test('4126 SE#834 applies delay:1 monitor (boss-invalid) and SE#869 ramps then resets on switch-out', () => {
  const b = mkBattle([makeUranusCfg(), makeDummyCfg()], [makeDummyCfg()], 24);
  const self = b.fighters[0];
  const foe = b.fighters[1];
  const ctx = makeStatusEffectCtx(self, foe, b, { move: { ID: 34599 } });

  // SE#834 boss-invalid
  b.boss = 1;
  assert.equal(SKILL_EFFECTS.get(834).apply(ctx, [3, 2]), false);
  b.boss = 0;

  assert.equal(SKILL_EFFECTS.get(834).apply(ctx, [3, 2]), true);
  const fx834 = self.effects.find((e) => e.id === 834);
  assert.ok(fx834);
  assert.equal(fx834.delay, 1, 'SE#834 must use delay:1 via delayedAura');
  assert.equal(fx834.spec?.op, 'onStatUpClearedBlockStatusSkill');
  assert.equal(fx834.spec?.blockTurns, 2);

  // SE#869 ramp 40% -> 50% (base spd 600 -> 240 -> 300)
  const hp0 = foe.hp;
  assert.equal(SKILL_EFFECTS.get(869).apply(ctx, [40, 10, 100]), true);
  assert.equal(hp0 - foe.hp, 240);
  const hp1 = foe.hp;
  assert.equal(SKILL_EFFECTS.get(869).apply(ctx, [40, 10, 100]), true);
  assert.equal(hp1 - foe.hp, 300);

  // Leave field resets skill:869:34599 counter
  runRegisteredOnLeave(self, { state: b, side: 0, reason: 'voluntarySwitch' });
  assert.equal(self.traitState?.['skill:869:34599'], undefined);
  const hp2 = foe.hp;
  assert.equal(SKILL_EFFECTS.get(869).apply(ctx, [40, 10, 100]), true);
  assert.equal(hp2 - foe.hp, 240, 'after switch-out SE#869 should restart at 40%');
});

test('4126 SE#67 defers to §10 unbeatenEnd(ko) and sets nextEntryMaxHpCutFrac even on pink KO', () => {
  const mini = makeMiniData({
    34594: {
      Name: 'KillCut',
      Category: 2,
      Type: 5,
      Power: 40,
      MustHit: 1,
      Accuracy: 100,
      SideEffect: [67, 869],
      SideEffectArg: [3, 40, 10, 100],
    },
    19366: { Name: 'Wait', Category: 4, Type: 8, Power: 0, MustHit: 1, Accuracy: 100, SideEffect: [], SideEffectArg: [] },
  });
  const b0 = mkBattle(
    [makeUranusCfg()],
    [
      makeDummyCfg({ stats: { hp: 200, atk: 100, def: 1000, spAtk: 100, spDef: 1000, spd: 100 } }),
      makeDummyCfg(),
    ],
    25,
    mini,
  );
  const b1 = stepBattle(b0, [34594, 19366], mini);
  assert.equal(b1.teams[1][0].hp, 0, 'target should be KO\'d by combined red + SE#869 pink damage');
  assert.equal(b1.sideState[1].nextEntryMaxHpCutFrac, 3, 'SE#67 should trigger in unbeatenEnd(ko)');
});
