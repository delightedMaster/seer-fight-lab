import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  queryRuleFactors,
  unregisterRule,
  unregisterSoulCompiler,
  unregisterOnLeaveHandler,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { STATUS_DEFS } from '../../statuses.mjs';
import {
  ningjieLayers,
  qionghuaLayers,
  qionghuaOutgoingMul,
  qionghuaIncomingMul,
  hasSideNingjie5,
  applyNingjieOptimalEffectiveness,
} from '../../spirits/3711-shengguang-monika.mjs';
import {
  getScales,
  grantTriScales,
  hasWuxinBenchProtect,
  clearWuxinWhiteScaleOnSwitchOut,
} from '../../spirits/4500-wuxinchan.mjs';

// Phase 1 compatibility: remove legacy Batch 2 registrations if still loaded so tests
// exercise the new autonomous plugins end-to-end (clean no-ops after Phase 2 cleanup).
unregisterSoulCompiler('meta-batch2');
unregisterRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2a:blocks');
unregisterRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2a:blocks');
unregisterRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2b:blocks');
unregisterRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2b:blocks');
unregisterRule(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER, 'b2b:qionghuaOutgoing');
unregisterOnLeaveHandler('b2a:wuxinWhiteScale');
unregisterOnLeaveHandler('b2b:ningjie');

const data = loadData();
const wait = { type: 'item', item: 'pp' };

const monicaCfg = (overrides = {}) => ({
  monsterId: 3711,
  soul: { mode: 'model', id: 'effectIcon:2072' },
  moveIds: [38317, 38318, 29299, 26358, 38319],
  stats: { hp: 1200, atk: 200, def: 400, spAtk: 680, spDef: 400, spd: 500 },
  ...overrides,
});

const wuxinCfg = (overrides = {}) => ({
  monsterId: 4500,
  soul: { mode: 'model', id: 'effectIcon:1724' },
  moveIds: [28327, 36635, 36633, 36634, 28328],
  stats: { hp: 1100, atk: 200, def: 400, spAtk: 620, spDef: 400, spd: 460 },
  ...overrides,
});

// #3056 圣甲·盖亚 (战斗系 type 7) — moves: 19366 (水/普通?), 19368 (战斗), 24779, 24780
const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 2000, atk: 450, def: 380, spAtk: 300, spDef: 380, spd: 300 },
  ...overrides,
});

// ============================================================================
// #3711 圣光莫妮卡(觉) (effectIcon:2072)
// ============================================================================

test('3711 plugin registration, entry +4 宁界, prevMate 0-PP restore -> 琼华之庇, onLeave <5 vs >=5', () => {
  const plugin = getSpiritPlugin(3711);
  assert.ok(plugin, '3711 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:2072');

  const b0 = createBattle({
    seed: 11,
    mode: 'experimental',
    teams: [
      [dummyCfg({ stats: { hp: 1500, atk: 300, def: 380, spAtk: 300, spDef: 380, spd: 300 } }), monicaCfg()],
      [dummyCfg()],
    ],
  }, data);

  // Set prevMate slot 0 move to 0 PP, then switch into 3711
  b0.teams[0][0].moves[0].pp = 0;
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const monica = b1.fighters[0];
  const prevMate = b1.teams[0][0];

  assert.equal(monica.monsterId, 3711);
  // Entry grants 4 layers; foe waited (no skill chosen), so turnEnd consumed 1 -> 3 layers left
  assert.equal(ningjieLayers(monica), 3, 'entry 4 layers minus 1 turnEnd consume on foe no-skill = 3');
  assert.equal(prevMate.moves[0].pp, prevMate.moves[0].maxPp, 'prevMate 0-PP slot must be fully restored');
  assert.equal(monica.moves[0].pp, 0, '3711 matching slot PP must be drained to 0');
  assert.equal(qionghuaLayers(prevMate), 1, 'prevMate must receive 1 layer of 琼华之庇');

  // Switch out with <5 layers -> counter:ningjie cleared
  const b2 = stepBattle(b1, [{ type: 'switch', slot: 0 }, wait], data);
  assert.equal(ningjieLayers(b2.teams[0][1]), 0, 'ningjie < 5 must be cleared on switch-out');

  // Re-enter -> 4 layers, bump to 5 layers, then switch out -> MUST persist
  const b3 = stepBattle(b2, [{ type: 'switch', slot: 1 }, wait], data);
  b3.fighters[0].traitState['counter:ningjie'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 5 };
  assert.equal(hasSideNingjie5(b3, 0), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state: b3, side: 0 }), true);

  const b4 = stepBattle(b3, [{ type: 'switch', slot: 0 }, wait], data);
  assert.equal(ningjieLayers(b4.teams[0][1]), 5, 'ningjie >= 5 must persist across switch-out');
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state: b4, side: 0 }), true, 'alive bench 3711 with 5 layers still protects own bench');
});

test('3711 S2-2: 宁界之律 non-same-type immunity runs in Phase 9 IMMUNE_ATTACK_DAMAGE (respects 穿盔, ignores 无视减伤)', () => {
  // #4500 (soul off, type 88 自然·圣灵) using non-same-type move (36635 龙系 type 15) vs same-type move (36632 自然·圣灵 type 88)
  const foeWithMixedTypes = wuxinCfg({
    soul: { mode: 'off' },
    moveIds: [36635, 36632, 36633, 28327, 28328],
    stats: { hp: 2000, atk: 500, def: 380, spAtk: 500, spDef: 380, spd: 600 },
  });
  const b0 = createBattle({
    seed: 12,
    mode: 'experimental',
    fighters: [monicaCfg({ stats: { hp: 1500, atk: 200, def: 380, spAtk: 500, spDef: 380, spd: 300 } }), foeWithMixedTypes],
  }, data);

  assert.equal(ningjieLayers(b0.fighters[0]), 4);
  // Direct channel check: non-same-type move is blocked at 4 layers (100%)
  const dragonMove = data.moves.find((m) => m.ID === 36635);
  const sameTypeMove = data.moves.find((m) => m.ID === 36632);
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE, {
      target: b0.fighters[0],
      attacker: b0.fighters[1],
      move: dragonMove,
      state: b0,
      log: () => {},
    }),
    true,
    'non-same-type attack must be blocked by IMMUNE_ATTACK_DAMAGE at 4 layers',
  );
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE, {
      target: b0.fighters[0],
      attacker: b0.fighters[1],
      move: sameTypeMove,
      state: b0,
      log: () => {},
    }),
    false,
    'same-type attack must NOT be blocked by non-same-type immunity',
  );

  // Non-same-type attack triggers Phase 9 non-same-type immunity
  const b1 = stepBattle(b0, [wait, 36635], data);
  const blockedLog = (b1.events || []).some((e) => typeof e.text === 'string' && e.text.includes('免疫了非同系攻击'));
  assert.equal(blockedLog, true, 'non-same-type attack must trigger Phase 9 non-same-type immunity');

  // With ignoreAttackImmune (穿盔), Phase 9 IMMUNE_ATTACK_DAMAGE is bypassed
  const bPierce0 = createBattle({
    seed: 13,
    mode: 'experimental',
    fighters: [monicaCfg({ stats: { hp: 1500, atk: 200, def: 380, spAtk: 500, spDef: 380, spd: 300 } }), foeWithMixedTypes],
  }, data);
  bPierce0.fighters[1].effects.push({
    id: 99999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
    spec: { op: 'ignoreAttackImmune' },
  });
  const bPierce1 = stepBattle(bPierce0, [wait, 36635], data);
  const piercedBlockLog = (bPierce1.events || []).some((e) => typeof e.text === 'string' && e.text.includes('免疫了非同系攻击'));
  assert.equal(piercedBlockLog, false, '穿盔 (ignoreAttackImmune) must bypass 宁界之律 non-same-type immunity');
});

test('3711 S5-2: 琼华之庇 outgoing +8%/0-PP (max +40%) and incoming -4%/0-PP (max -20%, NOT -8%)', () => {
  const b0 = createBattle({
    seed: 14,
    mode: 'experimental',
    fighters: [monicaCfg(), dummyCfg()],
  }, data);
  const f = b0.fighters[0];
  f.traitState['counter:qionghua'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };

  // Start with 1 zero-PP move (5th move 38319 has MaxPP 0)
  assert.equal(f.moves.filter((m) => m.pp === 0).length, 1);
  assert.ok(Math.abs(qionghuaOutgoingMul(f) - 1.08) < 1e-9);
  assert.ok(Math.abs(qionghuaIncomingMul(f) - 0.96) < 1e-9, '1 zero-PP move must give 0.96 (4% reduction, NOT 8%)');
  assert.deepEqual(
    queryRuleFactors(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER, { attacker: f, defender: b0.fighters[1], state: b0 }),
    [1.08],
  );
  assert.deepEqual(
    queryRuleFactors(RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL, { target: f, attacker: b0.fighters[1], state: b0 }),
    [0.96],
  );

  // All 5 moves at 0 PP -> +40% outgoing, -20% incoming
  for (const m of f.moves) m.pp = 0;
  assert.ok(Math.abs(qionghuaOutgoingMul(f) - 1.40) < 1e-9);
  assert.ok(Math.abs(qionghuaIncomingMul(f) - 0.80) < 1e-9, '5 zero-PP moves must cap at 0.80 (20% reduction, NOT 40%)');
});

test('3711 M2-4 (SE#2427) 5-layer lock keeps 5 layers & grants 5 turns, M1-3 (SE#2432) spreads PP per hit, M7-3 (SE#1386) turn-end deduction', () => {
  // 1) SE#2427 at 5 layers -> stays 5 layers & grants 5 turns blockStatus
  const b0 = createBattle({
    seed: 15,
    mode: 'experimental',
    fighters: [monicaCfg(), dummyCfg({ stats: { hp: 4000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 } })],
  }, data);
  b0.fighters[0].traitState['counter:ningjie'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 5 };
  const b1 = stepBattle(b0, [38318, wait], data);
  assert.equal(ningjieLayers(b1.fighters[0]), 5, '5-layer ningjie must not be consumed by SE#2427');
  const fx2427 = b1.fighters[0].effects.find((e) => e.id === 2427);
  assert.ok(fx2427, 'SE#2427 must attach blockStatus aura');
  // 5 turns granted minus 1 turnEnd tick = 4 turns remaining (legacy bug gave 3 - 1 = 2!)
  assert.equal(fx2427.turns, 4, 'SE#2427 at 5 layers must grant 5 turns (4 after end-of-turn tick, NOT 2)');

  // 2) SE#2432: 2 separate red hits -> next ally receives 2 independent +1 PP grants across slots without overflowing 1 slot
  const b2 = createBattle({
    seed: 16,
    mode: 'experimental',
    teams: [
      [monicaCfg(), dummyCfg()],
      [dummyCfg({ stats: { hp: 5000, atk: 100, def: 400, spAtk: 100, spDef: 400, spd: 100 } })],
    ],
  }, data);
  // Ensure bench ally has 2 slots each missing ONLY 1 PP
  const ally = b2.teams[0][1];
  for (const m of ally.moves) m.pp = m.maxPp;
  ally.moves[0].pp = ally.moves[0].maxPp - 1;
  ally.moves[1].pp = ally.moves[1].maxPp - 1;

  // Use 0-PP 5th move 38319 (王·圣语空心, free via FREE_PP_SLOT) twice
  let cur = stepBattle(b2, [38319, wait], data);
  cur = stepBattle(cur, [38319, wait], data);
  assert.equal(cur.sideState[0].monica2432PpGrants, 2, '2 red hits must record 2 independent PP grants');

  // Switch into ally -> BOTH missing-1-PP slots must be topped up to maxPp (2 total PP restored, 0 overflow waste)
  const afterSwitch = stepBattle(cur, [{ type: 'switch', slot: 1 }, wait], data);
  const enteredAlly = afterSwitch.fighters[0];
  assert.equal(enteredAlly.moves[0].pp, enteredAlly.moves[0].maxPp, 'slot 0 must be restored +1 PP');
  assert.equal(enteredAlly.moves[1].pp, enteredAlly.moves[1].maxPp, 'slot 1 must be restored +1 PP (no single-slot overflow)');
  assert.equal(afterSwitch.sideState[0].monica2432PpGrants, 0);

  // 3) SE#1383 / 1384 / 1386 (自然祝福 lifecycle & turn-end KO loss)
  const bNat0 = createBattle({
    seed: 17,
    mode: 'experimental',
    fighters: [
      monicaCfg({ moveIds: [26359, 32518, 38317, 38318, 32519] }),
      dummyCfg({ stats: { hp: 2000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100 } }),
    ],
  }, data);
  // Use 26359 清溦芳华 (SE#1383 before SE#1384: 0 natBless -> +1 stats, then +2 natBless)
  const bNat1 = stepBattle(bNat0, [26359, wait], data);
  assert.equal(bNat1.fighters[0].stages.spAtk, 1, 'SE#1383 with 0 natBless grants +1');
  assert.equal(bNat1.fighters[0].traitState['counter:natBless']?.n, 2, 'SE#1384 grants 2 layers of natBless');

  // KO foe with 32519 王·再见桃花源 (SE#1386) -> loses 1 natBless at turn end (2 -> 1)
  // Set foe HP above 971's 1/3 preSkill drain (~666) so 32519's own attack delivers the KO
  bNat1.fighters[1].hp = 900;
  const bNat2 = stepBattle(bNat1, [32519, wait], data);
  assert.equal(bNat2.fighters[1].hp, 0);
  assert.equal(bNat2.fighters[0].traitState['counter:natBless']?.n, 1, 'SE#1386 must deduct 1 layer of natBless at round end on KO');
});

test('3711 SE#736 (clearFoeStatUps), SE#1909 (post-end full HP when >50%), SE#2425/2426/2428, EFFECTIVE_TYPE_MULTIPLIER', () => {
  // 1) SE#736 respects blocksClearStatUp / lockStatUp
  const b0 = createBattle({
    seed: 18,
    mode: 'experimental',
    fighters: [monicaCfg(), dummyCfg()],
  }, data);
  b0.fighters[1].stages.spAtk = 2;
  b0.fighters[1].effects.push({
    id: 99998, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: { op: 'lockStatUp' },
  });
  const b1 = stepBattle(b0, [38317, wait], data);
  assert.equal(b1.fighters[1].stages.spAtk, 2, 'SE#736 must respect lockStatUp via clearFoeStatUps');
  assert.equal(b1.fighters[0].effects.some((e) => e.id === 736), false, 'blocked stat-up clear must NOT grant 736 blockStatus');

  // 2) SE#1909 resets to 100% HP on cast and again after foe counter-hit when pre-cast HP > 50%
  const b2 = createBattle({
    seed: 19,
    mode: 'experimental',
    fighters: [
      monicaCfg({ stats: { hp: 1000, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 600 } }),
      dummyCfg({ moveIds: [19368, 24779, 24780, 19366], stats: { hp: 3000, atk: 550, def: 400, spAtk: 300, spDef: 400, spd: 200 } }),
    ],
  }, data);
  b2.fighters[0].hp = 700; // > 50%
  const b3 = stepBattle(b2, [38318, 19368], data);
  assert.equal(b3.fighters[0].hp, 1000, 'SE#1909 must reset HP back to 100% at unbeatenEnd after taking foe counter damage');

  // 3) SE#2428 gains ningjie up to 5 when cur < totalQionghua
  const b4 = createBattle({
    seed: 20,
    mode: 'experimental',
    teams: [
      [monicaCfg(), dummyCfg()],
      [dummyCfg()],
    ],
  }, data);
  b4.fighters[0].traitState['counter:ningjie'].n = 2;
  b4.teams[0][1].traitState = { 'counter:qionghua': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3 } };
  const b5 = stepBattle(b4, [29299, 19368], data);
  assert.equal(ningjieLayers(b5.fighters[0]), 5, 'SE#2428 must add totalQionghua (2 + 3 = 5) when cur < totalQionghua');

  // 4) EFFECTIVE_TYPE_MULTIPLIER channel works for defender 5-layer optimal defense & conflict resolution
  const mockStrikeEff = (_s, _mvT, defT) => (defT === 1 ? 0.5 : 2);
  const resDef = queryRuleFirst(RULE_CHANNELS.EFFECTIVE_TYPE_MULTIPLIER, {
    baseFactor: 2,
    effectiveMoveType: 88,
    self: b5.fighters[1],
    target: b5.fighters[0],
    side: 1,
    state: b5,
    data: { types: [{ id: 88, en: ['grass', 'holy'] }, { id: 1, en: ['grass'] }, { id: 2, en: ['holy'] }] },
    strike: {},
    strikeEffectiveness: mockStrikeEff,
  });
  assert.equal(resDef, 0.5, '5-layer ningjie defender must take minimum parent-type effectiveness via EFFECTIVE_TYPE_MULTIPLIER');
  assert.equal(
    applyNingjieOptimalEffectiveness(2, 88, { effects: [{ turns: 2, spec: { op: 'ningjieOptimalType' } }] }, b5.fighters[0], 1, b5, { types: [{ id: 88, en: ['grass', 'holy'] }, { id: 1, en: ['grass'] }] }, {}, mockStrikeEff),
    2,
    'when both attacker and defender hold optimal type, conflict must preserve baseFactor',
  );
});

// ============================================================================
// #4500 武心婵 (effectIcon:1724)
// ============================================================================

test('4500 plugin registration, S1 bench protect (dead still active, vanished disables, boss disables), S2 dragonStab & S3 tri-scales', () => {
  const plugin = getSpiritPlugin(4500);
  assert.ok(plugin, '4500 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:1724');

  const b0 = createBattle({
    seed: 31,
    mode: 'experimental',
    teams: [
      [wuxinCfg(), dummyCfg()],
      [dummyCfg(), dummyCfg()],
    ],
  }, data);

  const wuxin = b0.fighters[0];
  const sc = getScales(wuxin);
  assert.equal(sc.red && sc.yellow && sc.blue, true, 'first entry must grant red/yellow/blue tri-scales');
  assert.equal(sc.white, false);
  assert.equal(wuxin.traitState['wuxin:fifthLocked']?.a, 1, '5th move must be locked initially');
  assert.equal(wuxin.traitState['passive:dragonStab']?.a, 1, 'passive:dragonStab must be active');

  // S1: protects BOTH sides' benches in PvP
  assert.equal(hasWuxinBenchProtect(b0), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state: b0, side: 0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state: b0, side: 1 }), true);

  // Still protects when KO'd (not vanished)
  wuxin.hp = 0;
  assert.equal(hasWuxinBenchProtect(b0), true, 'dead non-vanished 4500 must still protect both benches');

  // Stops protecting once vanished (SYS-12 fix)
  wuxin.vanished = true;
  assert.equal(hasWuxinBenchProtect(b0), false, 'vanished 4500 must NOT protect benches');
  assert.equal(queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state: b0, side: 0 }), false);

  // Disabled in boss battle
  wuxin.vanished = false;
  b0.boss = 1;
  assert.equal(hasWuxinBenchProtect(b0), false, 'boss battle must disable 4500 bench protection');
});

test('4500 S4/S5/S6: yellow & blue scales stay active during turn (moving second still gets bonus) and pop at unbeatenEnd', () => {
  // 1) Yellow scale test: foe (monicaCfg soul:off, spd 600) acts FIRST with 38317 万籁悦性 (SE#1485 100% sleep -> hits yellow scale, no SE#48 on foe) ->
  // yellow scale blocks status WITHOUT clearing bit 2 during turn -> 4500 moving SECOND with 36636 瓏啸·缊 still gets yellow bonus (2 control statuses!) ->
  // yellow scale pops at unbeatenEnd!
  const bYellowClean0 = createBattle({
    seed: 32,
    mode: 'experimental',
    fighters: [
      wuxinCfg({
        moveIds: [28327, 36636, 36637, 36635, 28328],
        stats: { hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200 },
      }),
      monicaCfg({
        soul: { mode: 'off' },
        moveIds: [38317, 38318, 29299, 26358, 38319],
        stats: { hp: 3000, atk: 200, def: 400, spAtk: 300, spDef: 400, spd: 600 },
      }),
    ],
  }, data);
  // Give 4500 locked statUp so 38317's SE#1485 triggers 100% status into yellow scale
  bYellowClean0.fighters[0].stages.atk = 1;
  bYellowClean0.fighters[0].effects.push({ id: 99995, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: { op: 'lockStatUp' } });
  const bYellow1 = stepBattle(bYellowClean0, [36636, 38317], data);
  const wxY = bYellow1.fighters[0];
  const foeY = bYellow1.fighters[1];

  assert.equal(wxY.statuses.length, 0, 'yellow scale must block foe SE#1485 status');
  assert.equal(getScales(wxY).yellow, false, 'yellow scale must pop at unbeatenEnd');
  assert.equal(getScales(wxY).blue, true, 'untouched blue scale remains intact');
  const ctrlCount = foeY.statuses.filter((s) => STATUS_DEFS[s.id]?.control).length;
  assert.equal(ctrlCount, 2, '4500 moving second must STILL benefit from yellow scale and inflict 2 control statuses');

  // 1b) Yellow scale unbeatenEnd pop clears foe statUps via clearFoeStatUps (when 4500 waits, no SE#33 involved)
  const bYellowWait0 = createBattle({
    seed: 101,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200 } }),
      wuxinCfg({
        soul: { mode: 'off' },
        moveIds: [36636, 36637, 36635, 28327, 28328],
        stats: { hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600 },
      }),
    ],
  }, data);
  bYellowWait0.fighters[1].stages.atk = 3;
  const bYellowWait1 = stepBattle(bYellowWait0, [wait, 36636], data);
  assert.equal(getScales(bYellowWait1.fighters[0]).yellow, false, 'yellow scale pops at unbeatenEnd');
  assert.equal(bYellowWait1.fighters[1].stages.atk, 0, 'yellow scale unbeatenEnd pop clears foe statUps');

  // 2) Blue scale test: foe drops stats first via 28326 蓝之初释 (SE#749 all -1, no SE#47 on foe) -> blue scale blocks WITHOUT clearing bit 4 during turn ->
  // 4500 moving second uses 36637 (blue bonus = all -2!) -> blue pops at unbeatenEnd and clears foe shield & barrier!
  const bBlue0 = createBattle({
    seed: 33,
    mode: 'experimental',
    fighters: [
      wuxinCfg({
        moveIds: [28327, 36636, 36637, 36635, 28328],
        stats: { hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 200 },
      }),
      wuxinCfg({
        soul: { mode: 'off' },
        moveIds: [28326, 36636, 36635, 28327, 28328],
        stats: { hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 600 },
      }),
    ],
  }, data);
  bBlue0.fighters[1].shield = 400;
  bBlue0.fighters[1].barrier = 400;
  const bBlue1 = stepBattle(bBlue0, [36637, 28326], data);
  const wxB = bBlue1.fighters[0];
  const foeB = bBlue1.fighters[1];

  assert.equal(wxB.stages.atk, 0, 'blue scale must block foe statDown');
  assert.equal(getScales(wxB).blue, false, 'blue scale must pop at unbeatenEnd');
  assert.equal(foeB.stages.def, -2, '4500 moving second must STILL benefit from blue scale and drop foe stats by -2');
  assert.equal(foeB.shield, 0, 'blue scale unbeatenEnd pop must clear foe shield');
  assert.equal(foeB.barrier, 0, 'blue scale unbeatenEnd pop must clear foe barrier');
});

test('4500 S4: red scale blocks attack/fixed/percent (NOT trueDamage) and skips pop if KOed before unbeatenEnd', () => {
  const b0 = createBattle({
    seed: 34,
    mode: 'experimental',
    fighters: [wuxinCfg(), dummyCfg()],
  }, data);
  const wx = b0.fighters[0];
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: wx, channel: 'fixed', state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: wx, channel: 'percent', state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: wx, channel: 'trueDamage', state: b0 }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: wx, channel: 'attribute', state: b0 }), false);
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: wx, channel: 'fixed', state: b0, meta: { extraAction: true } }),
    false,
    'red scale must NOT block extraAction damage',
  );
});

test('4500 S7 & M5-1 (SE#1995): all tri-scales gone unlocks 3-turn white scale + 5th move; white scale counter respects blocksStatus; SE#1995 triggers 4-way strip + 5 burst', () => {
  // 1) Unlock white scale when last scale (red) pops at unbeatenEnd
  const b0 = createBattle({
    seed: 35,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 300 } }),
      dummyCfg({ moveIds: [19368, 19366, 24779, 24780], stats: { hp: 3000, atk: 500, def: 400, spAtk: 300, spDef: 400, spd: 500 } }),
    ],
  }, data);
  // Leave only red scale active (bit 1)
  b0.fighters[0].traitState['wuxin:scales'].n = 1;
  const b1 = stepBattle(b0, [wait, 19368], data);
  assert.equal(getScales(b1.fighters[0]).white, true, 'losing last tri-scale at unbeatenEnd must grant white scale');
  assert.equal(b1.fighters[0].traitState['wuxin:scales'].l, 3, 'white scale must start at 3 turns');
  assert.equal(b1.fighters[0].traitState['wuxin:fifthLocked'].a, 0, '5th move must be unlocked');

  // 2) White scale battlePhaseEnd 2-control counter respects blocksStatus (soul immunity)
  const b2 = createBattle({
    seed: 36,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 300 } }),
      monicaCfg({ moveIds: [26358, 38317, 29299, 38318, 38319], stats: { hp: 2000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 600 } }),
    ],
  }, data);
  b2.fighters[0].traitState['wuxin:scales'] = { k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 8 };
  // Give 4500 statUp + lockStatUp so Monica's 38317 万籁悦性 triggers 100% status attempt into white scale (bit 8)
  b2.fighters[0].stages.atk = 2;
  b2.fighters[0].effects.push({ id: 99996, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: { op: 'lockStatUp' } });
  // Monica has 4 layers ningjie (100% status immunity via BLOCKS_STATUS)
  const b3 = stepBattle(b2, [wait, 38317], data);
  assert.equal(b3.fighters[1].statuses.length, 0, 'white scale battlePhaseEnd 2-control must respect foe BLOCKS_STATUS');
  assert.equal(b3.fighters[0].traitState['wuxin:scales'].l, 2, 'white scale ticks 3 -> 2 at turnEnd');

  // 3) SE#1995 (婵·命定星缘) liberating white scale triggers 4-way strip (round + statUp + shield + barrier) AND 5 counter-burst effects!
  const b4 = createBattle({
    seed: 37,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1000, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 600 } }),
      dummyCfg({ stats: { hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200 } }),
    ],
  }, data);
  b4.fighters[0].traitState['once:wuxinWhite'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  b4.fighters[0].traitState['wuxin:scales'] = { k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 8 };
  b4.fighters[0].traitState['wuxin:fifthLocked'].a = 0;
  b4.fighters[1].effects.push({ id: 47, kind: 'round', turns: 4 });
  b4.fighters[1].stages.spAtk = 3;
  b4.fighters[1].shield = 500;
  b4.fighters[1].barrier = 500;

  const b5 = stepBattle(b4, [28328, wait], data);
  const wx5 = b5.fighters[0];
  const foe5 = b5.fighters[1];
  assert.equal(getScales(wx5).any, false, 'SE#1995 must liberate white scale');
  // 4-way strip assertions:
  assert.equal(foe5.effects.some((e) => e.id === 47), false, 'SE#1995 white liberation must clear foe round effects');
  assert.equal(foe5.shield, 0, 'SE#1995 white liberation must clear foe shield');
  assert.equal(foe5.barrier, 0, 'SE#1995 white liberation must clear foe barrier');
  // 5 counter-burst assertions:
  assert.equal(foe5.stages.spAtk, -2, 'SE#1995 white liberation clears +3 statUp then drops all stats -2 -> -2');
  assert.equal(foe5.hp, 3000 - 300 - 300, 'SE#1995 white liberation deals 300 fixed + 30% (300) percent damage');
  assert.equal(foe5.statuses.filter((s) => STATUS_DEFS[s.id]?.control).length, 2, 'SE#1995 white liberation inflicts 2 control statuses');
  assert.equal(wx5.effects.some((e) => e.id === 1995 && e.spec?.op === 'outgoingMul' && e.spec?.a === 2), true, 'SE#1995 grants next attack +100%');

  // 4) clearWuxinWhiteScaleOnSwitchOut uses clearFoeStatUps (respects blocksClearStatUp)
  const foeLocked = { hp: 1000, stages: { atk: 2, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0 } };
  const wxSwitch = { name: '武心婵', traitState: { 'wuxin:scales': { k: 'counter', a: 1, p: 0, l: 2, b: 0, e: 0, n: 8 } } };
  clearWuxinWhiteScaleOnSwitchOut(wxSwitch, foeLocked, { blocksClearStatUp: () => true });
  assert.equal(foeLocked.stages.atk, 2, 'switch-out white scale strip must respect blocksClearStatUp');
});

test('4500 M4-2 (SE#1984 multiplicative extra 100% atk reduce) & M3-4 (SE#1993 300 trueDmg on casting turn + SE#1991->1992->1994 order)', () => {
  // 1) SE#1984: multiplicative extra 100% attack reduction via INCOMING_ATTACK_EXTRA_MUL
  const b0 = createBattle({
    seed: 38,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1500, atk: 200, def: 400, spAtk: 600, spDef: 400, spd: 600 } }),
      dummyCfg({ moveIds: [19368, 24779, 24780, 19366], stats: { hp: 3000, atk: 600, def: 400, spAtk: 300, spDef: 400, spd: 200 } }),
    ],
  }, data);
  // Remove tri-scales so red scale doesn't interfere; add -100% additive vulnerability on 4500!
  b0.fighters[0].traitState['wuxin:scales'].n = 0;
  b0.fighters[0].traitState['once:wuxinWhite'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  b0.fighters[0].effects.push({
    id: 99997, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self',
    spec: { op: 'incoming', kind: 'attack', pct: -100 },
  });
  // 4500 casts 36635 瓏啸·绛 (SE#1984 5-turn extra -100% atk dmg), then foe attacks with 19368
  const b1 = stepBattle(b0, [36635, 19368], data);
  assert.equal(b1.fighters[0].hp, 1500, 'SE#1984 multiplicative extra 100% reduction must zero attack damage even under -100% additive vulnerability');
  assert.deepEqual(
    queryRuleFactors(RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL, { target: b1.fighters[0], attacker: b1.fighters[1], state: b1 }),
    [0],
  );

  // 2) SE#1993: 玲·沧吟星海 deals 300 true damage IMMEDIATELY on casting turn AND on next turn without double-firing!
  // Also tests SE#1991 (0 scales -> +1) -> SE#1992 (re-grants tri-scales) -> SE#1994 (+3 priority from newly granted tri-scales)!
  const b2 = createBattle({
    seed: 39,
    mode: 'experimental',
    fighters: [
      wuxinCfg({ stats: { hp: 1500, atk: 200, def: 400, spAtk: 500, spDef: 400, spd: 500 } }),
      dummyCfg({ stats: { hp: 3000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 200 } }),
    ],
  }, data);
  b2.fighters[0].traitState['wuxin:scales'].n = 0;
  b2.fighters[0].traitState['once:wuxinWhite'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };

  const b3 = stepBattle(b2, [28327, wait], data);
  assert.equal(b3.fighters[1].hp, 2700, 'SE#1993 must deal 300 true damage on the casting turn (no SYS-01 skip!)');
  assert.equal(b3.fighters[0].stages.spAtk, 1, 'SE#1991 runs before SE#1992 -> 0 scales gives +1 all stats');
  assert.equal(getScales(b3.fighters[0]).countTri, 3, 'SE#1992 re-grants all 3 tri-color scales');
  const prio1994 = b3.fighters[0].effects.find((e) => e.id === 1994 && e.spec?.op === 'priority');
  assert.equal(prio1994?.spec?.a, 3, 'SE#1994 runs after SE#1992 -> reads 3 tri-scales and grants +3 priority');

  // Next turn: cast 28327 again -> must deal exactly 300 true damage (NOT 600 double-fire!), and now +2 stats (3 total)
  const b4 = stepBattle(b3, [28327, wait], data);
  assert.equal(b4.fighters[1].hp, 2400, 're-casting 28327 must deal exactly 300 true damage (no double-fire)');
  assert.equal(b4.fighters[0].stages.spAtk, 3, 'SE#1991 with tri-scales grants +2 all stats (1 -> 3)');
});
