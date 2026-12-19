import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBattle,
  stepBattle,
  clearRoundEffects,
} from '../../engine.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  runRuleHooks,
} from '../../kernel/index.mjs';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { soulOptions } from '../../souls/catalog.mjs';
import { SKILL_EFFECTS, procTriggers } from '../../effects/registry.mjs';
import { runRegisteredOnLeave } from '../../traits/spirit-helpers.mjs';
import { PRIMITIVES } from '../../traits/primitives.mjs';
import {
  longyan4712,
  longyanIgnoresShield,
  runLongyanCurse,
} from '../../spirits/4712-longyan.mjs';

const DATA = loadData(defaultDataRoot());
const LONGYAN_SOUL = soulOptions(DATA, 4712).find((s) => s.id === 'effectIcon:1914');
const LONGYAN_SOUL_TEXT = LONGYAN_SOUL?.longDescriptions?.[0]
  ?? '登场效果：虐龙古咒|战斗开始时缔结冥龙之契';

const BASE = { hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 200 };
const SYNTHETIC_MOVES = [
  { ID: 1, Name: '普攻', Category: 1, Power: 100, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
  { ID: 2, Name: '空属', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
  { ID: 3, Name: '普攻2', Category: 1, Power: 80, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
  { ID: 4, Name: '空属2', Category: 4, Power: 0, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [] },
];
const CUSTOM_DATA = {
  ...DATA,
  moves: [...DATA.moves, ...SYNTHETIC_MOVES.filter((m) => !DATA.moves.some((x) => x.ID === m.ID))],
  monsters: [
    ...DATA.monsters,
    {
      ID: 901, DefName: '靶子A', Type: 1, HP: 120, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100,
      LearnableMoves: { Move: [1, 2, 3, 4].map((ID) => ({ ID, LearningLv: 1, Rec: 0, Tag: 0 })) },
      ExtraMoves: { AdvMove: null, Move: null, SpMove: null },
    },
    {
      ID: 902, DefName: '靶子B', Type: 15, HP: 120, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100,
      LearnableMoves: { Move: [1, 2, 3, 4].map((ID) => ({ ID, LearningLv: 1, Rec: 0, Tag: 0 })) },
      ExtraMoves: { AdvMove: null, Move: null, SpMove: null },
    },
  ],
};

function makeMinimalBattle({
  teamA = null,
  teamB = null,
  boss = 0,
  seed = 42,
} = {}) {
  const defaultTeamA = [
    {
      monsterId: 4712,
      soul: { mode: 'model', id: 'effectIcon:1914' },
      moveIds: [28933, 28934, 28935, 37741, 28937],
      stats: { ...BASE, hp: 1000, spd: 250 },
    },
    {
      monsterId: 4373,
      moveIds: [35893, 35894, 35895, 27974, 35896],
      stats: { ...BASE, hp: 900, atk: 300, spd: 180 },
    },
  ];
  const defaultTeamB = [
    {
      monsterId: 901,
      moveIds: [1, 2, 3, 4],
      stats: { ...BASE, hp: 1200, spd: 150 },
    },
    {
      monsterId: 902,
      moveIds: [1, 2, 3, 4],
      stats: { ...BASE, hp: 1200, spd: 150 },
    },
  ];
  return createBattle({
    seed,
    mode: 'experimental',
    boss,
    teams: [teamA ?? defaultTeamA, teamB ?? defaultTeamB],
  }, CUSTOM_DATA);
}

describe('4712-longyan autonomous spirit plugin', () => {
  test('registers plugin metadata, default compilerPriority, and soul compiler cleanly', () => {
    const reg = getSpiritPlugin(4712);
    assert.ok(reg, 'plugin 4712 should be registered');
    assert.equal(reg.id, 4712);
    assert.equal(reg.soulId, 'effectIcon:1914');
    assert.equal(reg.compilerPriority, 200);
    assert.deepEqual(Object.keys(longyan4712.sideEffects).map(Number).sort((a, b) => a - b), [1212, 1348, 1762, 2255]);
    for (const sharedId of [1794, 1441, 1139]) {
      assert.equal(sharedId in longyan4712.sideEffects, false, `must not register shared SE #${sharedId}`);
    }
    const compiled = compileSoulText(LONGYAN_SOUL_TEXT);
    assert.equal(compiled.supported, true);
    assert.ok(compiled.families.includes('meta-longyan-1914'));
    assert.deepEqual(
      compiled.rules.map((r) => r.hook),
      ['onBattleStart', 'onEntry', 'turnStart', 'turnEnd'],
    );
  });

  test('S1 冥龙之契: buffs ally 4373 by +70 all stats, stays permanent across switch-out, ignores shield', () => {
    const state = makeMinimalBattle();
    const ly = state.teams[0][0];
    const partner = state.teams[0][1];
    const foe = state.fighters[1];

    // Partner 4373 received +70 across all 6 stats at battle start
    assert.equal(partner.maxHp, 970);
    assert.equal(partner.hp, 970);
    assert.equal(partner.stats.atk, 370);
    assert.equal(partner.stats.def, 270);
    assert.equal(partner.stats.spAtk, 370);
    assert.equal(partner.stats.spDef, 270);
    assert.equal(partner.stats.spd, 250);
    assert.equal(partner.traitState?.['longyan:minglong']?.n, 1);

    // 4712 itself does not get 冥龙之契
    assert.equal(ly.maxHp, 1000);
    assert.equal(longyanIgnoresShield(ly), false);
    assert.equal(longyanIgnoresShield(partner), true);
    assert.equal(queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: partner, defender: foe, state }), true);
    assert.equal(queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: ly, defender: foe, state }), false);

    // Idempotent re-run does not stack +70 twice
    assert.equal(PRIMITIVES.longyanBattleStart({}, { self: ly, side: 0, state, approx: false }), false);
    assert.equal(partner.maxHp, 970);

    // Persists across switch-out (not a stay key)
    const afterSwitchIn = stepBattle(state, [{ type: 'switch', slot: 1 }, 2], CUSTOM_DATA);
    const activePartner = afterSwitchIn.fighters[0];
    assert.equal(activePartner.monsterId, 4373);
    assert.equal(longyanIgnoresShield(activePartner), true);
    const afterSwitchOut = stepBattle(afterSwitchIn, [{ type: 'switch', slot: 0 }, 2], CUSTOM_DATA);
    assert.equal(longyanIgnoresShield(afterSwitchOut.teams[0][1]), true);

    // Skipped in PvE (boss !== 0)
    const pve = makeMinimalBattle({ boss: 1 });
    assert.equal(pve.teams[0][1].maxHp, 900);
    assert.equal(longyanIgnoresShield(pve.teams[0][1]), false);
  });

  test('S2 虐龙古咒: odd=clearRound+250 dragon attr, even=clearFoeStatUps+250 evil attr, honors blocksClearStatUp', () => {
    const ly = { monsterId: 4712, soul: { id: 'effectIcon:1914' }, name: '龙琰', hp: 1000, maxHp: 1000, traitState: {} };
    const foe = { monsterId: 902, name: '龙靶', type: 15, hp: 2000, maxHp: 2000, stages: { atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 } };
    const state = { boss: 0, round: 1 };
    const statusMove = { ID: 28937, Category: 4 };
    const atkMove = { ID: 37741, Category: 2 };
    const events = [];

    const makeCtx = (opts = {}) => ({
      self: ly,
      target: foe,
      state,
      effectiveness: (tId, defType) => (tId === 15 && defType === 15 ? 2 : 1.5),
      clearRound: (t) => { events.push(['clearRound', t.name]); },
      blocksClearStatUp: () => Boolean(opts.blockClear),
      damage: (t, amt, meta) => {
        events.push(['damage', meta.channel, meta.moveType, amt]);
        t.hp = Math.max(0, t.hp - amt);
        return amt;
      },
      log: () => {},
    });

    // Attack move ignored
    assert.equal(runLongyanCurse(ly, foe, atkMove, state, makeCtx()), false);
    assert.equal(ly.traitState['longyan:statusUsed'], undefined);

    // 1st status move (odd): clearRound + 250 * 2 (dragon vs dragon) = 500 attribute
    assert.equal(runRuleHooks(RULE_CHANNELS.ON_BEFORE_STATUS_SKILL, {
      state, self: ly, target: foe, move: statusMove, ctx: makeCtx(), applyDamage: true,
    }) >= 1, true);
    assert.equal(ly.traitState['longyan:statusUsed'].n, 1);
    assert.deepEqual(events, [
      ['clearRound', '龙靶'],
      ['damage', 'attribute', 15, 500],
    ]);

    // 2nd status move (even) with blocksClearStatUp: stat-ups preserved, callback NOT fired, 250 * 1.5 = 375 evil attr
    events.length = 0;
    let clearedCb = 0;
    runLongyanCurse(ly, foe, statusMove, state, makeCtx({ blockClear: true }), {
      applyDamage: true,
      onStatUpCleared: () => { clearedCb += 1; },
    });
    assert.equal(ly.traitState['longyan:statusUsed'].n, 2);
    assert.equal(foe.stages.atk, 2);
    assert.equal(clearedCb, 0);
    assert.deepEqual(events, [['damage', 'attribute', 19, 375]]);

    // 3rd status move (odd) with applyDamage: false (observed-engine path)
    events.length = 0;
    runLongyanCurse(ly, foe, statusMove, state, makeCtx(), { applyDamage: false });
    assert.equal(ly.traitState['longyan:statusUsed'].n, 3);
    assert.deepEqual(events, [['clearRound', '龙靶']]);

    // 4th status move (even) without block: clears stat-ups and fires onStatUpCleared once
    events.length = 0;
    runLongyanCurse(ly, foe, statusMove, state, makeCtx(), {
      applyDamage: true,
      onStatUpCleared: () => { clearedCb += 1; },
    });
    assert.equal(ly.traitState['longyan:statusUsed'].n, 4);
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.stages.def, 0);
    assert.equal(clearedCb, 1);
    assert.deepEqual(events, [['damage', 'attribute', 19, 375]]);

    // PvE ignored
    assert.equal(runLongyanCurse(ly, foe, statusMove, { boss: 1 }, makeCtx()), false);

    // Entry resets counter & turn-start history
    ly.traitState['longyan:prevHp'] = { k: 'counter', a: 500, p: 0, l: 0, b: 0, e: 1, n: 1 };
    ly.traitState['longyan:healEnd'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 1, n: 1 };
    PRIMITIVES.longyanEntry({}, { self: ly, state, approx: false });
    assert.equal(ly.traitState['longyan:statusUsed'].n, 0);
    assert.equal(ly.traitState['longyan:prevHp'], undefined);
    assert.equal(ly.traitState['longyan:healEnd'], undefined);
  });

  test('S3 回合开始免控与回合末回 1/3 + stay state cleanup', () => {
    const ly = {
      monsterId: 4712,
      name: '龙琰',
      hp: 900,
      maxHp: 900,
      effects: [],
      traitState: {},
    };
    const state = { boss: 0, round: 1 };
    let healed = 0;
    const heal = (f, amt) => {
      const g = Math.min(f.maxHp - f.hp, amt);
      f.hp += g;
      healed += g;
      return g;
    };

    // Round 1: no prevHp -> not triggered
    assert.equal(PRIMITIVES.longyanTurnStart({}, { self: ly, state, approx: false }), false);
    assert.equal(ly.effects.length, 0);

    // Round 2: hp <= 900 (took damage to 500) -> triggers soul control immunity + turn-end 1/3 heal (300)
    state.round = 2;
    ly.hp = 500;
    assert.equal(PRIMITIVES.longyanTurnStart({}, { self: ly, state, approx: false }), true);
    assert.equal(ly.effects.length, 1);
    assert.equal(ly.effects[0].id, 48);
    assert.equal(ly.effects[0].origin, 'soul');
    assert.equal(PRIMITIVES.longyanTurnEnd({}, { self: ly, state, heal, approx: false }), true);
    assert.equal(healed, 300);
    assert.equal(ly.hp, 800);

    // Round 3: hp (800) > prevHp (500) -> does NOT trigger
    state.round = 3;
    ly.effects = [];
    assert.equal(PRIMITIVES.longyanTurnStart({}, { self: ly, state, approx: false }), false);
    assert.equal(ly.effects.length, 0);
    assert.equal(ly.traitState['longyan:healEnd'], undefined);

    // Stay state is structuredClone-safe and cleared on leave
    assert.deepEqual(structuredClone(ly.traitState), ly.traitState);
    ly.traitState['longyan:statusUsed'] = { k: 'counter', a: 0, p: 0, l: 0, b: 0, e: 0, n: 2 };
    ly.traitState['longyan:cureWatch'] = { k: 'counter', a: 2, p: 0, l: 0, b: 0, e: 0, n: 1 };
    runRegisteredOnLeave(ly, { state, side: 0 });
    assert.equal(ly.traitState['longyan:statusUsed'], undefined);
    assert.equal(ly.traitState['longyan:prevHp'], undefined);
    assert.equal(ly.traitState['longyan:cureWatch'], undefined);
  });

  test('SE#2255 (M1-1): shifts foe to dragon, sets _nextSkillNegated if already dragon, clears on foe leave only', () => {
    const def = SKILL_EFFECTS.get(2255);
    assert.ok(def);
    assert.deepEqual(def.hooks, ['afterAttack']);

    const state = { boss: 0, data: DATA };
    const ly = { monsterId: 4712, name: '龙琰', type: 19, hp: 1000, maxHp: 1000, effects: [], traitState: {} };
    const foe = { monsterId: 901, name: '靶子', type: 1, hp: 1000, maxHp: 1000, effects: [], traitState: {} };
    const ctx = { self: ly, target: foe, state, hook: 'afterAttack', log: () => {} };

    // 1st cast on normal foe -> shifts to dragon (15), no _nextSkillNegated
    def.apply(ctx, [15]);
    assert.equal(foe.type, 15);
    assert.equal(foe._nextSkillNegated, undefined);

    // 2nd cast on now-dragon foe -> sets _nextSkillNegated
    def.apply(ctx, [15]);
    assert.equal(foe._nextSkillNegated, true);

    // 龙琰 switching out does NOT clear foe's _nextSkillNegated
    runRegisteredOnLeave(ly, { state, side: 0, foe });
    assert.equal(foe._nextSkillNegated, true);

    // Real engine switch-out: foe switching out DOES clear foe's _nextSkillNegated and reverts dragon type (M1-1 fix).
    const b2 = makeMinimalBattle();
    def.apply({ self: b2.fighters[0], target: b2.fighters[1], state: b2, hook: 'afterAttack', log: () => {} }, [15]);
    def.apply({ self: b2.fighters[0], target: b2.fighters[1], state: b2, hook: 'afterAttack', log: () => {} }, [15]);
    assert.equal(b2.fighters[1]._nextSkillNegated, true);
    assert.equal(b2.fighters[1].type, 15);
    const afterFoeSwitch = stepBattle(b2, [28937, { type: 'switch', slot: 1 }], CUSTOM_DATA);
    assert.equal(afterFoeSwitch.teams[1][0]._nextSkillNegated, undefined, 'foe switch-out must clear _nextSkillNegated');
    assert.equal(afterFoeSwitch.teams[1][0].type, 1, 'foe switch-out must revert temp dragon type');
  });

  test('SE#1762 & SE#1348: low-HP curse or nextPriority+1; 3t foe-status random statuses or clear round', () => {
    const def1762 = SKILL_EFFECTS.get(1762);
    const def1348 = SKILL_EFFECTS.get(1348);
    assert.deepEqual(def1762.hooks, ['afterAttack']);
    assert.deepEqual(def1348.hooks, ['afterAttack']);

    // High/equal HP -> nextPriority +1
    const ly = { monsterId: 4712, name: '龙琰', hp: 1000, maxHp: 1000, statuses: [], effects: [], traitState: {} };
    const foe = { monsterId: 901, name: '靶子', hp: 900, maxHp: 1000, statuses: [], effects: [], traitState: {} };
    def1762.apply({
      self: ly, target: foe, hook: 'afterAttack', random: () => 0, log: () => {},
      blocksStatus: () => false,
    }, [100, 23, 1]);
    assert.equal(ly.nextPriority, 1);
    assert.equal(foe.statuses.length, 0);

    // Low HP -> inflicts curse (client 23 -> engine 21)
    ly.hp = 500;
    def1762.apply({
      self: ly, target: foe, hook: 'afterAttack', random: () => 0, log: () => {},
      blocksStatus: () => false,
    }, [100, 23, 1]);
    assert.equal(foe.statuses.some((s) => s.id === 21), true);
    assert.equal(ly.nextPriority, 1);

    // Blocked status -> falls back to nextPriority +1
    const foeImm = { monsterId: 902, name: '免控', hp: 900, maxHp: 1000, statuses: [], effects: [], traitState: {} };
    def1762.apply({
      self: ly, target: foeImm, hook: 'afterAttack', random: () => 0, log: () => {},
      blocksStatus: () => true,
    }, [100, 23, 1]);
    assert.equal(ly.nextPriority, 2);

    // SE#1348 attaches 3-turn aura & triggers clearRound when statuses blocked
    def1348.apply({ self: ly, target: foeImm, hook: 'afterAttack', log: () => {} }, [3, 2]);
    const aura = ly.effects.find((e) => e.id === 1348 && e.spec?.op === 'onFoeStatusRandomStatusOrClear');
    assert.ok(aura);
    assert.equal(aura.turns, 3);
    assert.equal(aura.spec.count, 2);

    let cleared = 0;
    procTriggers(ly, {
      self: ly,
      target: foeImm,
      random: () => 0.1,
      log: () => {},
      blocksStatus: () => true,
      clearRound: () => { cleared += 1; },
    }, 'foeStatus');
    assert.equal(cleared, 1);
  });

  test('SE#1212 (M5-1): routes self-sacrifice through damage() + marks sacrificed, hands off blockAttack + extra 50% amp', () => {
    const def1212 = SKILL_EFFECTS.get(1212);
    assert.deepEqual(def1212.hooks, ['afterAttack']);

    const state = { boss: 0, sideState: [{}, {}] };
    const ly = { monsterId: 4712, name: '龙琰', hp: 750, maxHp: 1000, effects: [], traitState: {} };
    const calls = [];
    def1212.apply({
      self: ly,
      side: 0,
      state,
      hook: 'afterAttack',
      log: () => {},
      damage: (t, amt, meta) => {
        calls.push({ who: t.name, amt, channel: meta.channel, ignoreDamageCap: meta.ignoreDamageCap });
        t.hp = Math.max(0, t.hp - amt);
        return amt;
      },
    }, [1, 2, 50]);

    assert.equal(ly.hp, 0);
    assert.equal(ly.sacrificed, true);
    assert.deepEqual(calls, [{ who: '龙琰', amt: 750, channel: 'direct', ignoreDamageCap: true }]);
    assert.equal(state.sideState[0].nextAllyNegateFoeAtkHits, 1);
    assert.deepEqual(state.sideState[0].nextAllyExtraAmp, { turns: 2, pct: 50 });

    // End-to-end handoff check in engine: ally enters with 1212 blockAttack & extra outgoingMul
    const b = makeMinimalBattle();
    b.sideState[0].nextAllyNegateFoeAtkHits = 1;
    b.sideState[0].nextAllyExtraAmp = { turns: 2, pct: 50 };
    const afterSwitch = stepBattle(b, [{ type: 'switch', slot: 1 }, 2], CUSTOM_DATA);
    const ally = afterSwitch.fighters[0];
    assert.equal(ally.monsterId, 4373);
    const blk = ally.effects.find((e) => e.id === 1212 && e.spec?.op === 'blockAttack');
    const amp = ally.effects.find((e) => e.id === 1212 && e.spec?.op === 'outgoingMul' && e.spec?.extra === true);
    assert.ok(blk, 'next ally should receive SE#1212 blockAttack');
    assert.ok(amp, 'next ally should receive SE#1212 extra outgoingMul');
    assert.equal(amp.spec.a, 1.5);
  });

  test('stepBattle integration: 4712 status move deals attribute damage ignoring shield & partner 4373 ignores shield', () => {
    const b = makeMinimalBattle();
    const ly = b.fighters[0];
    const foe = b.fighters[1];
    foe.shield = 500;
    // 龙琰 uses 龙契·枷 (28937, Category 4) against shielded foe
    const r1 = stepBattle(b, [28937, 2], CUSTOM_DATA);
    assert.equal(r1.fighters[1].shield, 500, 'attribute damage from 虐龙古咒 must not consume shield');
    assert.ok(r1.fighters[1].hp < foe.maxHp, '虐龙古咒 must damage foe HP through shield');
    assert.ok(JSON.stringify(r1.events || []).includes('虐龙古咒·龙'), 'should log dragon attribute curse damage');
    assert.equal(ly.monsterId, 4712);

    // Partner 4373 with 冥龙之契 bypasses foe shield on attack
    const b2 = makeMinimalBattle();
    const p2 = stepBattle(b2, [{ type: 'switch', slot: 1 }, 2], CUSTOM_DATA);
    p2.fighters[1].shield = 500;
    const hpBefore = p2.fighters[1].hp;
    const p3 = stepBattle(p2, [35893, 2], CUSTOM_DATA);
    assert.equal(p3.fighters[1].shield, 500, 'partner 4373 attack must bypass shield without consuming it');
    assert.ok(p3.fighters[1].hp < hpBefore, 'partner 4373 attack must damage foe HP directly through shield');

    // Sanity check: clearRoundEffects helper import stays usable
    assert.equal(typeof clearRoundEffects, 'function');
  });
});
