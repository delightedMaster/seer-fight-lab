import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, cloneBattleState, actingSpeed } from '../../engine.mjs';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  queryRuleAny,
  listRules,
  runRuleHooks,
  STAY_STATE_KEYS,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { resolveMoveStageView, SKILL_EFFECTS } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  hasGaia4947Soul,
  hasShengzhidao,
  buwuPoints,
  fighterHasAnyWudao,
  clearFighterWudao,
  grantBuwuIfBenchGaia,
  gaia4947ObserveLowProbResist,
  gaia4947ObserveLowProbChar,
  resolveBuwuTurnEnd,
  resolveGaia4947ShengzhidaoBlock,
  clearGaia4947StayState,
  bumieGaia4947,
} from '../../spirits/4947-bumie-gaia.mjs';
import {
  WUWEI_FIFTH_CHAIN,
  isWuweiSoul,
  wuweiGualiLayers,
  resolveWuweiFifthMove,
  onWuweiKill,
  wuwei4661,
} from '../../spirits/4661-wuwei.mjs';

const data = loadData();
const getMoveById = (d, id) => d.moves.find((m) => m.ID === id) ?? null;

const gaiaCfg = (overrides = {}) => ({
  monsterId: 4947,
  soul: { mode: 'model', id: 'effectIcon:2147' },
  moveIds: [38539, 29457, 29458, 38540, 38541],
  stats: { hp: 1100, atk: 680, def: 420, spAtk: 200, spDef: 420, spd: 380 },
  ...overrides,
});

const wuweiCfg = (overrides = {}) => ({
  monsterId: 4661,
  soul: { mode: 'model', id: 'effectIcon:1862' },
  moveIds: [37458, 28780, 28781, 37459, 37460],
  stats: { hp: 600, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 },
  ...overrides,
});

const mkCtx = (state, self, foe, extra = {}) => ({
  state,
  self,
  foe,
  target: foe,
  log: () => {},
  random: () => 0.01,
  damage: (tgt, amt) => {
    const loss = Math.min(tgt.hp, amt);
    tgt.hp -= loss;
    return loss;
  },
  damageDetailed: (tgt, amt, opts = {}) => {
    const loss = Math.min(tgt.hp, Math.floor(amt));
    tgt.hp -= loss;
    return { attempted: amt, hpLoss: loss, channel: opts.channel ?? 'fixed', prevented: false, resisted: false };
  },
  heal: (f, amt) => {
    const g = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(amt)));
    f.hp += g;
    return g;
  },
  clearRound: (f) => {
    const before = (f.effects || []).length;
    f.effects = (f.effects || []).filter((e) => e.delay);
    return { cleared: before - f.effects.length, blocked: false };
  },
  blocksStatus: () => false,
  ...extra,
});

const mkHelpers = () => ({
  grantTurn(target, id, turns, extra = {}) {
    if (!Array.isArray(target.effects)) target.effects = [];
    target.effects.push({ id, kind: 'turn', turns, hits: null, shield: null, bind: 'self', ...extra });
  },
  applyStageVector(c, target, vec) {
    const keys = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'acc'];
    if (!target.stages) target.stages = {};
    keys.forEach((k, idx) => {
      if (vec[idx]) target.stages[k] = Math.max(-6, Math.min(6, (target.stages[k] ?? 0) + vec[idx]));
    });
  },
});

// ============================================================================
// #4947 不灭战魂·盖亚 (effectIcon:2147)
// ============================================================================

test('4947 plugin registration, exclusive SEs, stay keys, soul compilation, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(4947);
  assert.ok(plugin, '4947 plugin must be registered');
  assert.equal(plugin.slug, 'bumie-gaia');
  assert.equal(plugin.soulId, 'effectIcon:2147');
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [1043, 1147, 2575],
  );
  // Shared & generic SEs must NOT be registered on 4947
  for (const excluded of [
    2145, 1776, 2574, 1156, 191, 47, 1475, 855, 1014, 971, 681, 843, 697, 699, 760, 779,
    1179, 1265, 864,
  ]) {
    assert.equal(plugin.sideEffects[excluded], undefined, `SE#${excluded} must not be on 4947 plugin`);
  }
  for (const k of ['gaia4947:shengzhidao', 'gaia4947:dmgRed', 'gaia4947:bpeHeal', 'gaia4947:dmgRec', 'gaia4947:nextAtkPrio']) {
    assert.ok(STAY_STATE_KEYS.has(k), `${k} must be registered in STAY_STATE_KEYS`);
  }
  assert.ok(listRules(RULE_CHANNELS.ON_STATUS_CHANCE).includes('spirit:4947:rule:onStatusChance'));
  assert.ok(listRules(RULE_CHANNELS.ON_LOW_PROB_OBSERVED).includes('spirit:4947:rule:onLowProbObserved'));
  assert.ok(listRules(RULE_CHANNELS.ON_POST_TURN_END).includes('spirit:4947:rule:onPostTurnEnd'));
  assert.ok(listRules(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK).includes('spirit:4947:rule:interceptAttackBlock'));
  assert.ok(listRules(RULE_CHANNELS.STAGE_VIEW).includes('spirit:4947:rule:stageView'));

  // Soul compilation
  const compiled = compileSoulText('存活于场下时对方获得不武，回合初开启胜之道');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-gaia-4947'));
});

test('4947 helpers: ON_STATUS_CHANCE, ON_LOW_PROB_OBSERVED (resist & char), SE#2574 block, cap 4', () => {
  const b0 = createBattle({
    seed: 42,
    mode: 'experimental',
    teams: [
      [dummyCfg(), gaiaCfg()],
      [dummyCfg()],
    ],
  }, data);
  assert.equal(hasGaia4947Soul(b0.teams[0][1]), true);
  assert.equal(hasGaia4947Soul(b0.fighters[0]), false);
  b0.round = 2;

  // ON_STATUS_CHANCE: only triggers when source === 'finalize' && chance > 0 && chance <= 10
  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, {
    state: b0, attacker: b0.fighters[1], chance: 10, log: () => {}, source: 'context',
  });
  assert.equal(buwuPoints(b0, 1), 0, 'source=context must not grant buwu');

  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, {
    state: b0, attacker: b0.fighters[1], chance: 11, log: () => {}, source: 'finalize',
  });
  assert.equal(buwuPoints(b0, 1), 0, 'chance > 10 must not grant buwu');

  runRuleHooks(RULE_CHANNELS.ON_STATUS_CHANCE, {
    state: b0, attacker: b0.fighters[1], chance: 10, log: () => {}, source: 'finalize',
  });
  assert.equal(buwuPoints(b0, 1), 1, 'finalize chance <= 10 must grant 1 buwu');

  // ON_LOW_PROB_OBSERVED: kind === 'resist'
  runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, {
    state: b0, kind: 'resist', victim: b0.fighters[1], chance: 5, log: () => {},
  });
  assert.equal(buwuPoints(b0, 1), 2);
  assert.equal(gaia4947ObserveLowProbResist(b0, b0.fighters[1], 15, () => {}), 0);
  assert.equal(buwuPoints(b0, 1), 2);

  // ON_LOW_PROB_OBSERVED: kind === 'char'
  runRuleHooks(RULE_CHANNELS.ON_LOW_PROB_OBSERVED, {
    state: b0, kind: 'char', side: 1, chance: 3, log: () => {},
  });
  assert.equal(buwuPoints(b0, 1), 3);
  assert.equal(gaia4947ObserveLowProbChar(b0, 1, 20, () => {}), 0);

  // Cap at 4
  grantBuwuIfBenchGaia(b0, 1, () => {});
  grantBuwuIfBenchGaia(b0, 1, () => {});
  assert.equal(buwuPoints(b0, 1), 4, 'buwu must be capped at 4');
  assert.equal(fighterHasAnyWudao(b0.fighters[1], b0), true, 'buwu counts as wudao');

  // Blocked when off-field target blocked (SE#2574)
  b0.sideState[1].buwu = 0;
  b0.fighters[0].effects = [{ id: 2574, kind: 'turn', turns: 2, spec: { op: 'blockOffFieldTarget' } }];
  assert.equal(grantBuwuIfBenchGaia(b0, 1, () => {}), 0, 'SE#2574 blocks bench buwu');
  b0.fighters[0].effects = [];

  // Does not trigger if 4947 is on-field instead of bench
  const onField = createBattle({
    seed: 43,
    mode: 'experimental',
    teams: [[gaiaCfg()], [dummyCfg()]],
  }, data);
  assert.equal(grantBuwuIfBenchGaia(onField, 1, () => {}), 0, 'on-field 4947 must not grant buwu');
});

test('4947 ON_POST_TURN_END (resolveBuwuTurnEnd) clears round effects & stat ups and applies Fear', () => {
  const b0 = createBattle({
    seed: 44,
    mode: 'experimental',
    teams: [[dummyCfg(), gaiaCfg()], [dummyCfg()]],
  }, data);
  b0.round = 3;
  const foe = b0.fighters[1];
  foe.effects = [{ id: 999, kind: 'turn', turns: 2, spec: { op: 'dummy' } }];
  foe.stages = { atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 1, acc: 0 };
  grantBuwuIfBenchGaia(b0, 1, () => {});
  assert.equal(b0.sideState[1].buwuGainedRound, 3);

  // Invoke plugin rule directly (legacy b8:buwuTurnEnd is still registered until Phase 2 removes it)
  const fired = bumieGaia4947.rules[RULE_CHANNELS.ON_POST_TURN_END].fn({
    state: b0,
    makeCtx: (h, f) => mkCtx(b0, h, f),
  });
  assert.equal(fired, true);
  assert.equal(b0.sideState[1].buwuGainedRound, -1);
  assert.equal(foe.effects.length, 0, 'foe round effects must be cleared');
  assert.equal(foe.stages.atk, 0, 'foe positive stages must be cleared');
  assert.equal(foe.stages.spd, 0, 'foe positive speed stage must be cleared');
  assert.ok(foe.statuses.some((s) => s.id === 7), 'foe must receive Fear (id=7)');
  // Idempotent on second call same round
  assert.equal(resolveBuwuTurnEnd(b0, (h, f) => mkCtx(b0, h, f)), 0);
});

test('4947 S2-1 STAGE_VIEW ignores foe speed & defense boosts on attack moves (not status moves)', () => {
  const b0 = createBattle({
    seed: 45,
    mode: 'experimental',
    teams: [[gaiaCfg({ stats: { hp: 1100, atk: 680, def: 420, spAtk: 200, spDef: 420, spd: 350 } })], [dummyCfg({ stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 } })]],
  }, data);
  const gaia = b0.fighters[0];
  const foe = b0.fighters[1];
  foe.stages = { atk: 0, def: 2, spAtk: 0, spDef: 0, spd: 2, acc: 0 };

  const atkMove = getMoveById(data, 38540); // Cat 1, Priority +1
  const statusMove = getMoveById(data, 29457); // Cat 4
  const foeAtk = getMoveById(data, 19366); // Cat 1, Priority 0

  assert.equal(resolveMoveStageView(gaia, foe, atkMove, b0).ignoreFoeUp, true);
  assert.equal(resolveMoveStageView(gaia, foe, statusMove, b0).ignoreFoeUp, false);

  // Verify actingSpeed actually ignores foe's +2 speed boost (300*2=600 -> 300) when 4947 uses an attack move,
  // and keeps the boost when 4947 uses a status move.
  assert.equal(actingSpeed(foe, gaia, b0, atkMove, foeAtk), 300, 'actingSpeed must ignore foe +2 spd boost against 4947 attack');
  assert.equal(actingSpeed(foe, gaia, b0, statusMove, foeAtk), 600, 'actingSpeed must keep foe +2 spd boost against 4947 status move');
  assert.ok(actingSpeed(gaia, foe, b0, foeAtk, atkMove) > actingSpeed(foe, gaia, b0, atkMove, foeAtk), '4947 (350 spd) must outspeed foe (300 spd at +2) on attack');
});

test('4947 S3-2 INTERCEPT_ATTACK_BLOCK (胜之道) blocks Wudao attacker once and closes', () => {
  const b0 = createBattle({
    seed: 46,
    mode: 'experimental',
    teams: [[gaiaCfg()], [dummyCfg()]],
  }, data);
  const gaia = b0.fighters[0];
  const foe = b0.fighters[1];
  b0.sideState = [{}, { buwu: 2, buwuGainedRound: -1 }];

  // turnStart sees foe buwu (wudao), opens shengzhidao, and reduces foe buwu by 1
  bumieGaia4947.timings.turnStart(mkCtx(b0, gaia, foe));
  assert.equal(hasShengzhidao(gaia), true);
  assert.equal(buwuPoints(b0, 1), 1, 'foe buwu must decrease from 2 to 1');
  assert.equal(gaia.traitState['gaia4947:bpeHeal']?.l, 2, 'clean turnStart grants 2-turn bpeHeal');

  // Non-wudao attacker is NOT blocked
  b0.sideState[1].buwu = 0;
  assert.equal(resolveGaia4947ShengzhidaoBlock(gaia, foe, 200, { state: b0, log: () => {} }).blocked, false);
  assert.equal(hasShengzhidao(gaia), true, 'shengzhidao remains open');

  // Wudao attacker IS blocked via RuleCenter and shengzhidao closes
  b0.sideState[1].buwu = 1;
  const blocked = queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target: gaia, attacker: foe, amount: 250, state: b0, log: () => {},
  });
  assert.equal(blocked, true);
  assert.equal(hasShengzhidao(gaia), false, 'shengzhidao must close after blocking');
  assert.equal(resolveGaia4947ShengzhidaoBlock(gaia, foe, 250, { state: b0, log: () => {} }).blocked, false);

  // clearFighterWudao clears buwu and wudao:state
  foe.traitState = { 'wudao:state': { k: 'counter', a: 1, n: 0 } };
  assert.equal(clearFighterWudao(foe, b0, () => {}), true);
  assert.equal(fighterHasAnyWudao(foe, b0), false);
});

test('4947 timings: abnormal dmgRed, dmgRec (<200 amp & 50% pink), nextAtkPrio, stay cleanup', () => {
  const b0 = createBattle({
    seed: 47,
    mode: 'experimental',
    teams: [[gaiaCfg()], [dummyCfg()]],
  }, data);
  const gaia = b0.fighters[0];
  const foe = b0.fighters[1];
  b0.round = 1;

  // Abnormal branch -> 50% dmgRed
  gaia.statuses = [{ id: 31, turns: 1 }];
  bumieGaia4947.timings.turnStart(mkCtx(b0, gaia, foe));
  assert.equal(gaia.traitState['gaia4947:dmgRed']?.n, 50);
  const incCtx = mkCtx(b0, gaia, foe, { reduceAddPct: 0 });
  bumieGaia4947.timings.modifyIncoming(incCtx);
  assert.equal(incCtx.reduceAddPct, 50);

  // beforeSkill against foe without stat up -> nextAtkPrio +2 next round
  const atkMove = getMoveById(data, 38540);
  bumieGaia4947.timings.beforeSkill(mkCtx(b0, gaia, foe, { move: atkMove }));
  assert.equal(gaia.traitState['gaia4947:nextAtkPrio']?.b, 2);

  // battlePhaseEnd records round attack damage
  b0._roundAtkUsed = 1;
  b0._roundAtkDmg = 150;
  bumieGaia4947.timings.battlePhaseEnd(mkCtx(b0, gaia, foe));
  assert.equal(gaia.traitState['gaia4947:dmgRec']?.n, 150);
  assert.equal(gaia.traitState['gaia4947:dmgRec']?.b, 2);

  // Round 2: priority +2, modifyOutgoing amp +100% (since 150 < 200), afterAttack 50% percent damage (75)
  b0.round = 2;
  const prioCtx = mkCtx(b0, gaia, foe, { move: atkMove, priorityAdd: 0 });
  bumieGaia4947.timings.priority(prioCtx);
  assert.equal(prioCtx.priorityAdd, 2);

  const outCtx = mkCtx(b0, gaia, foe, { move: atkMove, ampAddPct: 0, outgoingMul: 1 });
  bumieGaia4947.timings.modifyOutgoing(outCtx);
  assert.equal(outCtx.ignoreFoeUp, true);
  assert.equal(outCtx.ampAddPct, 100);
  assert.equal(outCtx.outgoingMul, 2);

  const hpBefore = foe.hp;
  bumieGaia4947.timings.afterAttack(mkCtx(b0, gaia, foe, { move: atkMove }));
  assert.equal(hpBefore - foe.hp, 75, 'afterAttack must deal floor(150*0.5)=75 percent damage');

  clearGaia4947StayState(gaia);
  assert.equal(gaia.traitState['gaia4947:dmgRed'], undefined);
  assert.equal(gaia.traitState['gaia4947:dmgRec'], undefined);
  assert.equal(gaia.traitState['gaia4947:nextAtkPrio'], undefined);
});

test('4947 exclusive SEs: 1147, 2575 (wudao & non-wudao), 1043', () => {
  const b0 = createBattle({
    seed: 48,
    mode: 'experimental',
    teams: [[gaiaCfg()], [dummyCfg()]],
  }, data);
  const gaia = b0.fighters[0];
  const foe = b0.fighters[1];
  const h = mkHelpers();

  // SE#1147: clears foe stat ups if foe alive
  foe.stages = { atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, acc: 0 };
  const c1147 = { ...mkCtx(b0, gaia, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(1147).apply(c1147, []), true);
  assert.equal(foe.stages.atk, 0);

  // SE#2575: without wudao -> immobilize foe
  const c2575a = { ...mkCtx(b0, gaia, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(2575).apply(c2575a, [2, 2]), true);
  assert.ok(foe.effects.some((e) => e.id === 2575 && e.spec?.op === 'immobilize'));

  // SE#2575: with wudao -> clears foe wudao & applies 衰弱 (id=11)
  gaia.traitState = { 'gaia4947:shengzhidao': { k: 'counter', a: 1, n: 1 } };
  foe.traitState = { 'wudao:state': { k: 'counter', a: 1, n: 0 } };
  const c2575b = { ...mkCtx(b0, gaia, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(2575).apply(c2575b, [2, 2]), true);
  assert.equal(fighterHasAnyWudao(foe, b0), false);
  assert.ok(foe.statuses.some((s) => s.id === 11));

  // SE#1043: reverses self stat downs -> grants convertAttackDamage
  gaia.stages = { atk: -2, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0 };
  const c1043 = { ...mkCtx(b0, gaia, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(1043).apply(c1043, [2]), true);
  assert.equal(gaia.stages.atk, 2);
  assert.ok(gaia.effects.some((e) => e.id === 1043 && e.spec?.op === 'convertAttackDamage'));
});

// ============================================================================
// #4661 无为觉者 (effectIcon:1862)
// ============================================================================

test('4661 plugin registration, exclusive SEs, soul compilation, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(4661);
  assert.ok(plugin, '4661 plugin must be registered');
  assert.equal(plugin.slug, 'wuwei');
  assert.equal(plugin.soulId, 'effectIcon:1862');
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [179, 185, 1711, 1868],
  );
  // Shared SEs & 1257 must NOT be registered on 4661
  for (const excluded of [
    2163, 931, 39, 2190, 48, 47, 2099, 663, 893, 1647, 843, 1604, 700, 1083, 1248, 456, 1257,
  ]) {
    assert.equal(plugin.sideEffects[excluded], undefined, `SE#${excluded} must not be on 4661 plugin`);
  }
  assert.ok(listRules(RULE_CHANNELS.FREE_PP_SLOT).includes('spirit:4661:rule:freePpSlot'));
  assert.ok(listRules(RULE_CHANNELS.FORCES_ZERO_PP_EXEC).includes('spirit:4661:rule:forcesZeroPpExec'));
  assert.ok(listRules(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE).includes('spirit:4661:rule:resolveEffectiveMove'));
  assert.ok(listRules(RULE_CHANNELS.ON_KO_TEAM_EFFECT).includes('spirit:4661:rule:onKoTeamEffect'));

  // Soul compilation
  const compiled = compileSoulText('触发万相乖离，回合未使用技能则结算无为效果');
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-wuwei-4661'));
});

test('4661 RuleCenter channels: FREE_PP_SLOT, FORCES_ZERO_PP_EXEC, RESOLVE_EFFECTIVE_MOVE, ON_KO_TEAM_EFFECT', () => {
  const b0 = createBattle({
    seed: 51,
    mode: 'experimental',
    teams: [[wuweiCfg()], [dummyCfg(), dummyCfg()]],
  }, data);
  const wuwei = b0.fighters[0];
  assert.equal(isWuweiSoul(wuwei, b0), true);

  // FREE_PP_SLOT: true on selection, plugin returns undefined on consume (to avoid shadowing string reasons)
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: wuwei, state: b0 }), true);
  assert.equal(wuwei4661.rules[RULE_CHANNELS.FREE_PP_SLOT].fn({ fighter: wuwei, state: b0, phase: 'consume' }), undefined);

  // FORCES_ZERO_PP_EXEC
  assert.equal(queryRuleAny(RULE_CHANNELS.FORCES_ZERO_PP_EXEC, { fighter: wuwei, state: b0 }), true);

  // RESOLVE_EFFECTIVE_MOVE across tiers 0..6
  const baseFifth = getMoveById(data, 37460);
  wuwei.traitState['wuwei:guali'] = { k: 'counter', a: 1, n: 0 };
  assert.equal(resolveWuweiFifthMove(wuwei, baseFifth, data, getMoveById, b0).ID, 37460);
  assert.equal(queryRuleFirst(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE, {
    fighter: wuwei, move: baseFifth, data, getMoveById, state: b0,
  }), undefined, 'tier 0 returns undefined');

  for (let tier = 1; tier <= 6; tier++) {
    wuwei.traitState['wuwei:guali'] = { k: 'counter', a: 1, n: tier };
    const resolved = queryRuleFirst(RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE, {
      fighter: wuwei, move: baseFifth, data, getMoveById, state: b0,
    });
    assert.equal(resolved?.ID, WUWEI_FIFTH_CHAIN[tier], `tier ${tier} must resolve to ${WUWEI_FIFTH_CHAIN[tier]}`);
  }

  // ON_KO_TEAM_EFFECT: preDeath ignored, postDeath resets guali & vanishes KO'd foes
  b0.fighters[1].hp = 0;
  b0.teams[1][1].hp = 0;
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'preDeath', state: b0, koSide: 1, log: () => {} });
  assert.equal(wuweiGualiLayers(wuwei), 6, 'preDeath must not reset guali');

  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state: b0, koSide: 1, log: () => {} });
  assert.equal(wuweiGualiLayers(wuwei), 0, 'postDeath must reset guali to 0');
  assert.equal(b0.teams[1][0].vanished, true);
  assert.equal(b0.teams[1][1].vanished, true);
  assert.equal(onWuweiKill(b0, b0.fighters[1], 0, () => {}), false);
});

test('4661 timings: onBattleStart stat split, S3-1 preserveAffiliated fix, afterSkill guali, battlePhaseEnd 无为', () => {
  const b0 = createBattle({
    seed: 52,
    mode: 'experimental',
    teams: [[wuweiCfg()], [dummyCfg()]],
  }, data);
  const wuwei = b0.fighters[0];
  const foe = b0.fighters[1];

  // onBattleStart already split (600+400*5)/2 = 1300
  assert.equal(wuwei.maxHp, 1300);
  assert.equal(wuwei.hp, 1300);
  assert.equal(wuwei.stats.atk, 1300);
  assert.equal(wuwei.stats.spd, 1300);
  // Idempotent on second call
  assert.equal(wuwei4661.timings.onBattleStart(mkCtx(b0, wuwei, foe)), false);

  // Gap Audit 4661 S3-1: non-0 PP beforeSkill preserves tab-3 affiliated statuses while clearing normal/control
  wuwei.statuses = [
    { id: 7, turns: 1 },  // 害怕 (tab 1 - cleared)
    { id: 28, turns: 1 }, // 臣服 (tab 2 - cleared)
    { id: 31, turns: 1 }, // 砥砺 (tab 3 - preserved!)
    { id: 39, turns: 1 }, // 抵抗异常 (tab 3 - preserved!)
  ];
  wuwei4661.timings.beforeSkill(mkCtx(b0, wuwei, foe, { ppBefore: 2 }));
  assert.deepEqual(
    wuwei.statuses.map((s) => s.id).sort((a, b) => a - b),
    [31, 39],
    'S3-1: tab-3 affiliated statuses must be preserved while tab-1/2 statuses are cleared',
  );
  assert.ok(wuwei.effects.some((e) => e.spec?.op === 'immuneStatusCharges' && e.spec.left >= 1));

  // afterSkill: 0 PP stacks guali (cap 6), skipped if target KO'd
  wuwei4661.timings.afterSkill(mkCtx(b0, wuwei, foe, { ppBefore: 0 }));
  assert.equal(wuweiGualiLayers(wuwei), 1);
  const deadFoe = { ...foe, hp: 0 };
  assert.equal(wuwei4661.timings.afterSkill(mkCtx(b0, wuwei, deadFoe, { ppBefore: 0 })), false);
  assert.equal(wuweiGualiLayers(wuwei), 1);

  // battlePhaseEnd: unused skill triggers 无为 effects (3: abnormal -> switchBlock; 5: foe statUp -> clearRound; 6: not full hp -> prio -2)
  b0.round = 4;
  wuwei._usedSkillRound = 3;
  wuwei.hp = wuwei.maxHp - 100;
  wuwei.statuses = [{ id: 31, turns: 1 }];
  foe.stages = { atk: 1, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0 };
  foe._usedSkillRound = 4;
  foe.effects = [{ id: 555, kind: 'turn', turns: 2, spec: { op: 'dummy' } }];
  wuwei.moves.forEach((sl) => { if (sl.id !== 37460) sl.pp = sl.maxPp || 2; });

  assert.equal(wuwei4661.timings.battlePhaseEnd(mkCtx(b0, wuwei, foe)), true);
  assert.equal(wuwei.moves.find((s) => s.id === 37458).pp, 0, '孑身诫 PP drained');
  assert.equal(wuwei.moves.find((s) => s.id === 28781).pp, 0, '百法拜 PP drained');
  assert.equal(wuwei.moves.find((s) => s.id === 37459).pp, 0, '千秋虔 PP drained');
  assert.ok(foe.effects.some((e) => e.id === 2190 && e.spec?.op === 'switchBlock'));
  assert.ok(foe.effects.some((e) => e.id === 2190 && e.spec?.op === 'priority' && e.spec?.a === -2));
});

test('4661 exclusive SEs: 179, 1711, 1868 (switch vs no-switch), 185', () => {
  const b0 = createBattle({
    seed: 53,
    mode: 'experimental',
    teams: [[wuweiCfg()], [dummyCfg()]],
  }, data);
  const wuwei = b0.fighters[0];
  const foe = b0.fighters[1];
  const h = mkHelpers();

  // SE#179: power += a[0]
  const c179 = { ...mkCtx(b0, wuwei, foe), hook: 'power', power: 0, h };
  assert.equal(SKILL_EFFECTS.get(179).apply(c179, [170]), true);
  assert.equal(c179.power, 170);

  // SE#1711: clears self down -> inflicts client 31 (臣服 -> engine 28)
  wuwei.stages = { atk: -1, def: 0, spAtk: 0, spDef: 0, spd: 0, acc: 0 };
  const c1711 = { ...mkCtx(b0, wuwei, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(1711).apply(c1711, [100, 31]), true);
  assert.equal(wuwei.stages.atk, 0);
  assert.ok(foe.statuses.some((s) => s.id === 28));

  // SE#1868: switched this round -> client 31 (engine 28); otherwise -> client 28 (束缚 -> engine 14)
  foe.statuses = [];
  b0.round = 2;
  foe._switchedInRound = 2;
  const c1868a = { ...mkCtx(b0, wuwei, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(1868).apply(c1868a, [100, 31, 100, 28]), true);
  assert.ok(foe.statuses.some((s) => s.id === 28));

  foe.statuses = [];
  foe._switchedInRound = 1;
  const c1868b = { ...mkCtx(b0, wuwei, foe), hook: 'afterAttack', h };
  assert.equal(SKILL_EFFECTS.get(1868).apply(c1868b, [100, 31, 100, 28]), true);
  assert.ok(foe.statuses.some((s) => s.id === 14));

  // SE#185: KO'd foe with target status queues pendingEntryStatuses
  foe.statuses = [{ id: 28, turns: 1 }];
  foe.hp = 0;
  const c185 = { ...mkCtx(b0, wuwei, foe), hook: 'afterAttack', targetHpBefore: 100, side: 0, h };
  assert.equal(SKILL_EFFECTS.get(185).apply(c185, [31]), true);
  assert.deepEqual(b0.sideState[1].pendingEntryStatuses, [28]);
});

test('4947 & 4661 state is structuredClone / cloneBattleState safe', () => {
  const b = createBattle({
    seed: 99,
    mode: 'experimental',
    teams: [[gaiaCfg(), wuweiCfg()], [wuweiCfg(), gaiaCfg()]],
  }, data);
  grantBuwuIfBenchGaia(b, 0, () => {});
  b.fighters[0].traitState = { 'gaia4947:shengzhidao': { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 1 } };
  b.fighters[1].traitState = { ...(b.fighters[1].traitState || {}), 'wuwei:guali': { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 3 } };

  const cloned = cloneBattleState(b);
  assert.equal(buwuPoints(cloned, 0), 1);
  assert.equal(hasShengzhidao(cloned.fighters[0]), true);
  assert.equal(wuweiGualiLayers(cloned.fighters[1]), 3);
  assert.ok(structuredClone(cloned));
});
