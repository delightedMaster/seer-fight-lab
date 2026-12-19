import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle } from '../../engine.mjs';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  queryRuleAny,
  listRules,
  runRuleHooks,
  STAY_STATE_KEYS,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { SKILL_EFFECTS, applySkillHook } from '../../effects/registry.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import {
  ZHAOYUN_4421_ID,
  hasZhaoyunSoul,
  zhaoyunLongdan,
  zhaoyunHasWushuang,
  zhaoyunBlocksStatus,
  zhaoyunDisableFoeAtkHitEffects,
  zhaoyunOnHitSkill,
  zhaoyunTickTurnEnd,
  zhaoyunOnDefeated,
  zhaoyun4421,
} from '../../spirits/4421-zhaoyun.mjs';

const data = loadData();

const zhaoyunCfg = (overrides = {}) => ({
  monsterId: 4421,
  soul: { mode: 'model', id: 'effectIcon:1638' },
  moveIds: [36127, 36130, 28088, 36131, 36132],
  stats: { hp: 1100, atk: 660, def: 400, spAtk: 200, spDef: 400, spd: 480 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 1200, atk: 400, def: 380, spAtk: 200, spDef: 380, spd: 300 },
  ...overrides,
});

const mkBattle = (f0 = zhaoyunCfg(), f1 = dummyCfg(), seed = 42) =>
  createBattle({ seed, mode: 'experimental', fighters: [f0, f1] }, data);

const mkTeamBattle = (t0, t1, seed = 42) =>
  createBattle({ seed, mode: 'experimental', teams: [t0, t1] }, data);

const mkCtx = (state, self, foe, extra = {}) => {
  const logs = extra.logs ?? [];
  return {
    state,
    self,
    foe,
    target: foe,
    log: (m) => logs.push(m),
    random: () => 0.01,
    damage: (tgt, amt) => {
      const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
      tgt.hp -= loss;
      return loss;
    },
    applyTrue: (_tgt, amt) => Math.max(0, Math.floor(amt)),
    applyPink: (_tgt, amt) => Math.max(0, Math.floor(amt)),
    damageDetailed: (tgt, amt, opts = {}) => {
      const loss = Math.min(tgt.hp, Math.max(0, Math.floor(amt)));
      tgt.hp -= loss;
      return {
        attempted: Math.floor(amt),
        hpLoss: loss,
        channel: opts.channel ?? 'fixed',
        prevented: false,
        resisted: false,
      };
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
    blocksStatDown: () => false,
    ...extra,
  };
};

test('4421 plugin registration, exclusive SE ownership, no stay keys, and RuleCenter wiring', () => {
  const plugin = getSpiritPlugin(ZHAOYUN_4421_ID);
  assert.ok(plugin, '4421 plugin must be registered');
  assert.equal(plugin.id, 4421);
  assert.equal(plugin.slug, 'zhaoyun');
  assert.equal(plugin.soulId, 'effectIcon:1638');
  assert.deepEqual(plugin.coreMoveIds, [36127, 36130, 28088, 36131, 36132]);
  assert.deepEqual(plugin.families, ['meta-zhaoyun-4421']);
  assert.equal(zhaoyun4421.id, 4421);

  // Exclusive SEs ONLY: 1450, 1857, 1858, 784, 934, 1859, 1736
  const ownedSes = Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b);
  assert.deepEqual(ownedSes, [784, 934, 1450, 1736, 1857, 1858, 1859]);
  for (const forbidden of [1867, 1123, 494, 470, 1821, 709, 699, 1441, 717, 776, 911]) {
    assert.ok(!(forbidden in plugin.sideEffects), `4421 must NOT register shared/generic SE #${forbidden}`);
  }

  // NEVER put battle-long persistent keys in STAY_STATE_KEYS
  for (const key of ['zy:ld', 'zy:ldImm', 'zy:entryRound', 'zy:prio2Round', 'zy:pending2x', 'zy:gainedRound', 'zy:steal6Round']) {
    assert.equal(STAY_STATE_KEYS.has(key), false, `${key} must not be registered in STAY_STATE_KEYS`);
  }

  // RuleCenter channels wired
  for (const ch of [
    RULE_CHANNELS.BLOCKS_STATUS,
    RULE_CHANNELS.BLOCKS_ACTIVE_TOXIC_STATUS,
    RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS,
    RULE_CHANNELS.FREE_PP_SLOT,
    RULE_CHANNELS.ON_SKILL_HIT,
    RULE_CHANNELS.ON_KO_TEAM_EFFECT,
    RULE_CHANNELS.ON_ROUND_LIFECYCLE,
  ]) {
    assert.ok(listRules(ch).includes(`spirit:4421:rule:${ch}`), `missing RuleCenter rule on ${ch}`);
  }
});

test('4421 soul compilation matches both description and longDescription wordings', () => {
  const catalog = data.soulCatalog.definitions.find((s) => s.id === 'effectIcon:1638');
  assert.ok(catalog, 'effectIcon:1638 must exist in soulCatalog');

  const compiledDesc = compileSoulText(catalog.description);
  assert.equal(compiledDesc.supported, true);
  assert.deepEqual(compiledDesc.families, ['meta-zhaoyun-4421']);
  assert.deepEqual(compiledDesc.rules.map((r) => r.op), [
    'spirit:4421:onEntry',
    'spirit:4421:turnStart',
    'spirit:4421:priority',
    'spirit:4421:battlePhaseEnd',
  ]);

  const compiledLong = compileSoulText(catalog.longDescriptions[0]);
  assert.equal(compiledLong.supported, true);
  assert.deepEqual(compiledLong.families, ['meta-zhaoyun-4421']);

  const miss = compileSoulText('普通魂印没有任何赵云词条');
  assert.notDeepEqual(miss.families, ['meta-zhaoyun-4421']);
});

test('4421 S1: entry first-turn immunity, active toxic block, and disable foe attack hit effects (boss-gated)', () => {
  const state = mkBattle();
  const [zy, foe] = state.fighters;
  assert.equal(hasZhaoyunSoul(zy, state), true);

  zy.turnsOnField = 1;
  assert.equal(zhaoyunBlocksStatus(zy, state), true);
  assert.equal(zhaoyunDisableFoeAtkHitEffects(zy, state), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: zy, battle: state }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_ACTIVE_TOXIC_STATUS, { target: zy, attacker: foe, state }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS, { defender: zy, attacker: foe, state }), true);

  // Boss battle disables soul
  state.boss = 1;
  assert.equal(hasZhaoyunSoul(zy, state), false);
  assert.equal(zhaoyunBlocksStatus(zy, state), false);
  assert.equal(zhaoyunDisableFoeAtkHitEffects(zy, state), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_ACTIVE_TOXIC_STATUS, { target: zy, attacker: foe, state }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS, { defender: zy, attacker: foe, state }), false);

  // Turn 2 on field turns off entry protection
  state.boss = 0;
  zy.turnsOnField = 2;
  assert.equal(zhaoyunBlocksStatus(zy, state), false);
  assert.equal(zhaoyunDisableFoeAtkHitEffects(zy, state), false);
});

test('4421 S2: turnStart + priority +2 when having stat up, stat down, or abnormal status', () => {
  const state = mkBattle();
  const [zy, foe] = state.fighters;
  const ctx0 = mkCtx(state, zy, foe);
  const turnStartFn = zhaoyun4421.timings.turnStart;
  const prioFn = zhaoyun4421.timings.priority;

  // Clean state -> no priority boost
  state.round = 1;
  assert.equal(turnStartFn(ctx0), false);
  assert.equal(prioFn(ctx0), false);
  assert.equal(ctx0.priorityAdd ?? 0, 0);

  // Positive stage -> +2 priority
  zy.stages.atk = 1;
  assert.equal(turnStartFn(ctx0), true);
  assert.equal(prioFn(ctx0), true);
  assert.equal(ctx0.priorityAdd, 2);

  // Negative stage -> +2 priority on round 2
  state.round = 2;
  zy.stages.atk = 0;
  zy.stages.def = -1;
  const ctx2 = mkCtx(state, zy, foe);
  assert.equal(turnStartFn(ctx2), true);
  assert.equal(prioFn(ctx2), true);
  assert.equal(ctx2.priorityAdd, 2);

  // Abnormal status -> +2 priority on round 3
  state.round = 3;
  zy.stages.def = 0;
  zy.statuses = [{ id: 1, turns: 2 }];
  const ctx3 = mkCtx(state, zy, foe);
  assert.equal(turnStartFn(ctx3), true);
  assert.equal(prioFn(ctx3), true);
  assert.equal(ctx3.priorityAdd, 2);
});

test('4421 Gap Audit L254 Part 1 (S3): ON_SKILL_HIT runs before skillEffect so SE#911 doubles, SE#1858 sees stolen stages+ld, SE#1859 sees 7th stack', () => {
  // 1) SE#911 (百战无伤): starts at 0 stages -> ON_SKILL_HIT steals 3 stages -> SE#911 sees stat up and grants +2 all
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    state.round = 1;
    const hitCtx = mkCtx(state, zy, foe);
    runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, { state, self: zy, target: foe, cat: 4, isAttack: false, ctx: hitCtx });

    const upCountAfterHit = Object.values(zy.stages).filter((v) => v > 0).length;
    assert.equal(upCountAfterHit, 3, 'ON_SKILL_HIT must steal 3 stages before skillEffect');
    assert.equal(zhaoyunLongdan(zy), 1, 'same hit grants 1 龙胆');

    const fxCtx = mkCtx(state, zy, foe, { hook: 'skillEffect' });
    applySkillHook('skillEffect', [{ id: 911, args: [1] }], fxCtx);
    applySkillHook('afterAttack', [{ id: 911, args: [1] }], { ...fxCtx, hook: 'afterAttack' });
    // At least 3 stats should be >= 2 (actually 3 stolen become +3, un-stolen become +2)
    assert.ok(Object.values(zy.stages).every((v) => v >= 2), `expected every stat >= +2 after SE#911 doubling, got ${JSON.stringify(zy.stages)}`);
  }

  // 2) SE#1858 (长缨破阵): sees 3 stolen stages (+1 龙胆) => max(3, 1) * 50 = 150 fixed damage
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    state.round = 1;
    const hpBefore = foe.hp;
    const hitCtx = mkCtx(state, zy, foe);
    runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, { state, self: zy, target: foe, cat: 4, isAttack: false, ctx: hitCtx });

    const afterCtx = mkCtx(state, zy, foe, { hook: 'afterAttack' });
    applySkillHook('afterAttack', [{ id: 1858, args: [50] }], afterCtx);
    assert.equal(hpBefore - foe.hp, 150, 'SE#1858 must include the 3 stages stolen by ON_SKILL_HIT');
  }

  // 3) SE#1859 (赤胆缀银枪): starting at 6 龙胆 with NO foe round effects -> ON_SKILL_HIT grants 7th 龙胆 -> SE#1859 deals 250 trueDamage
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    state.round = 1;
    zy.traitState['zy:ld'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 6 };
    foe.effects = [];
    const hpBefore = foe.hp;

    const hitCtx = mkCtx(state, zy, foe);
    runRuleHooks(RULE_CHANNELS.ON_SKILL_HIT, { state, self: zy, target: foe, cat: 1, isAttack: true, ctx: hitCtx });
    assert.equal(zhaoyunLongdan(zy), 7, 'ON_SKILL_HIT must push 龙胆 from 6 -> 7 before SE#1859');
    assert.equal(zhaoyunHasWushuang(zy, state), true);

    const fxCtx = mkCtx(state, zy, foe, { hook: 'skillEffect' });
    applySkillHook('skillEffect', [{ id: 1859, args: [250] }], fxCtx);
    assert.equal(hpBefore - foe.hp, 250, 'SE#1859 must deal 250 true damage unconditionally at 7 龙胆');
  }
});

test('4421 S3: stat-down immunity triggers battlePhaseEnd 2x compensation; self stat-down triggers 30*n true dmg + steal6; abnormal drains 1/4', () => {
  const state = mkBattle();
  const [zy, foe] = state.fighters;
  state.round = 2;
  zy.stages.atk = -2;
  zy.stages.spd = -1;
  zy.statuses = [{ id: 2, turns: 2 }];
  const hpBefore = foe.hp;
  const zyHpBefore = (zy.hp = 500);

  const ctx = mkCtx(state, zy, foe, { blocksStatDown: () => true });
  assert.equal(zhaoyunOnHitSkill(zy, foe, state, ctx), true);

  // Stolen failed -> pending2x recorded; downCount = 2 -> 60 trueDamage & steal6Round = 3; abnormal -> 1200/4 = 300 percent drain
  assert.deepEqual(zy.traitState['zy:pending2x'], { round: 2, drops: { atk: 2, spd: 1 } });
  assert.equal(zy.traitState['zy:steal6Round'], 3);
  assert.equal(hpBefore - foe.hp, 60 + 300);
  assert.equal(zy.hp - zyHpBefore, 300);

  // battlePhaseEnd applies +2*drop positive boost (atk: -2+4=+2, spd: -1+2=+1)
  assert.equal(zhaoyun4421.timings.battlePhaseEnd(ctx), true);
  assert.equal(zy.stages.atk, 2);
  assert.equal(zy.stages.spd, 1);
  assert.equal(zy.traitState['zy:pending2x'], undefined);

  // Round 3: steal 6 distinct stages when not blocked
  state.round = 3;
  const ctx3 = mkCtx(state, zy, foe);
  assert.equal(zhaoyunOnHitSkill(zy, foe, state, ctx3), true);
  assert.equal(Object.values(foe.stages).filter((v) => v === -1).length, 6, 'zy:steal6Round must steal all 6 stats');
});

test('4421 Gap Audit L254 Part 2 (S4): zy:ldImm lasts 2 full subsequent turns on normal round AND first-actor KO round', () => {
  // Case A: normal round (battlePhaseEnd runs, then same-round postRound does NOT decrement)
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    zy.turnsOnField = 3;
    state.round = 1;
    zy.traitState['zy:gainedRound'] = 1;

    const ctx = mkCtx(state, zy, foe);
    assert.equal(zhaoyun4421.timings.battlePhaseEnd(ctx), true);
    assert.deepEqual(zy.traitState['zy:ldImm'], { k: 'custom', a: 1, l: 2, r: 1 });

    // Same round postRound must NOT decrement 2 -> 1
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:ldImm']?.l, 2, 'same-round postRound must not decrement zy:ldImm');

    // Round 2: immune, postRound decrements 2 -> 1
    state.round = 2;
    assert.equal(zhaoyunBlocksStatus(zy, state), true);
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:ldImm']?.l, 1);

    // Round 3: still immune, postRound decrements 1 -> 0 and deletes
    state.round = 3;
    assert.equal(zhaoyunBlocksStatus(zy, state), true);
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:ldImm'], undefined);

    // Round 4: immunity expired
    state.round = 4;
    assert.equal(zhaoyunBlocksStatus(zy, state), false);
  }

  // Case B: first-actor KO skips battlePhaseEnd -> postRound converts zy:gainedRound -> zy:ldImm (l: 2, r: round)
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    zy.turnsOnField = 3;
    foe.hp = 0; // killed as first actor, battlePhaseEnd skipped
    state.round = 5;
    zy.traitState['zy:gainedRound'] = 5;

    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:gainedRound'], undefined);
    assert.deepEqual(zy.traitState['zy:ldImm'], { k: 'custom', a: 1, l: 2, r: 5 });

    state.round = 6;
    assert.equal(zhaoyunBlocksStatus(zy, state), true, 'full turn 1 after first-actor KO must be immune');
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:ldImm']?.l, 1);

    state.round = 7;
    assert.equal(zhaoyunBlocksStatus(zy, state), true, 'full turn 2 after first-actor KO must be immune');
    runRuleHooks(RULE_CHANNELS.ON_ROUND_LIFECYCLE, { phase: 'postRound', state, log: () => {} });
    assert.equal(zy.traitState['zy:ldImm'], undefined);
  }
});

test('4421 S4: Wushuang FREE_PP_SLOT (choice + consume string), bench decay, defeat cleanup, and revival guard', () => {
  const state = mkTeamBattle([zhaoyunCfg(), dummyCfg()], [dummyCfg()]);
  const zy = state.teams[0][0];
  const ally = state.teams[0][1];
  zy.turnsOnField = 3;
  zy.traitState['zy:ld'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 7 };
  zy.traitState['zy:ldImm'] = { k: 'custom', a: 1, l: 2, r: 1 };
  zy.traitState['zy:steal6Round'] = 2;

  // Wushuang active at 7 龙胆
  assert.equal(zhaoyunHasWushuang(zy, state), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: zy, state }), true);
  assert.equal(
    queryRuleFirst(RULE_CHANNELS.FREE_PP_SLOT, { fighter: zy, state, phase: 'consume' }),
    `${zy.name} 处于「龙胆世无双」，使用技能不消耗 PP`,
  );
  assert.equal(zhaoyunBlocksStatus(zy, state), true);

  // Move to bench -> postRound decays 7 -> 6, exiting Wushuang
  state.fighters[0] = ally;
  state.round = 2;
  zhaoyunTickTurnEnd(state, () => {});
  assert.equal(zhaoyunLongdan(zy), 6);
  assert.equal(zhaoyunHasWushuang(zy, state), false);
  const exitedReason = queryRuleFirst(RULE_CHANNELS.FREE_PP_SLOT, { fighter: zy, state, phase: 'consume' });
  assert.ok(!exitedReason, `expected no waiver reason after exiting Wushuang, got ${exitedReason}`);

  // Revival guard: if hp > 0 during postDeath, do NOT wipe 龙胆
  zy.hp = 100;
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state, fighter: zy, koSide: 0, log: () => {} });
  assert.equal(zhaoyunLongdan(zy), 6);

  // True defeat: clears 龙胆 and all transient zy:* keys
  zy.hp = 0;
  runRuleHooks(RULE_CHANNELS.ON_KO_TEAM_EFFECT, { phase: 'postDeath', state, fighter: zy, koSide: 0, log: () => {} });
  assert.equal(zhaoyunLongdan(zy), 0);
  assert.equal(zy.traitState['zy:ldImm'], undefined);
  assert.equal(zy.traitState['zy:steal6Round'], undefined);
  assert.equal(zhaoyunOnDefeated(zy, () => {}), true);
});

test('4421 exclusive SideEffects (1450, 1857, 1858, 784, 934, 1859, 1736) and structuredClone safety', () => {
  // 1450: drain 250, doubled to 500 if any foe move PP < 2
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    zy.hp = 400;
    const foeHpBefore = foe.hp;
    const ctx = mkCtx(state, zy, foe, { hook: 'afterAttack' });
    applySkillHook('afterAttack', [{ id: 1450, args: [250, 2] }], ctx);
    assert.equal(foeHpBefore - foe.hp, 250);

    foe.moves[0].pp = 1;
    const foeHpBefore2 = foe.hp;
    applySkillHook('afterAttack', [{ id: 1450, args: [250, 2] }], ctx);
    assert.equal(foeHpBefore2 - foe.hp, 500);
  }

  // 1857: +50% power, doubled to +100% if any foe move PP < 2
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    const pCtx1 = mkCtx(state, zy, foe, { hook: 'power', power: 90, move: { Power: 90 } });
    applySkillHook('power', [{ id: 1857, args: [50, 2] }], pCtx1);
    assert.equal(pCtx1.power, 135);
    assert.equal(pCtx1.isVariablePower, true);

    foe.moves[0].pp = 0;
    const pCtx2 = mkCtx(state, zy, foe, { hook: 'power', power: 90, move: { Power: 90 } });
    applySkillHook('power', [{ id: 1857, args: [50, 2] }], pCtx2);
    assert.equal(pCtx2.power, 180);
  }

  // 1858: uses max(up+down+status, longdan) * 50
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    zy.traitState['zy:ld'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 7 };
    const foeHpBefore = foe.hp;
    applySkillHook('afterAttack', [{ id: 1858, args: [50] }], mkCtx(state, zy, foe, { hook: 'afterAttack' }));
    assert.equal(foeHpBefore - foe.hp, 350);
  }

  // 784: KO steals foe stat ups; 934: KO sets pendingEntryPrioPenalty
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    foe.stages.atk = 2;
    foe.stages.spd = 3;
    foe.hp = 0;
    const koCtx = mkCtx(state, zy, foe, { hook: 'afterAttack', side: 0, targetHpBefore: 100 });
    applySkillHook('afterAttack', [{ id: 784, args: [] }, { id: 934, args: [2, 2] }], koCtx);
    assert.equal(zy.stages.atk, 2);
    assert.equal(zy.stages.spd, 3);
    assert.equal(foe.stages.atk, 0);
    assert.deepEqual(state.sideState[1].pendingEntryPrioPenalty, { turns: 2, delta: -2 });
  }

  // 1859: clears round -> 250 trueDamage; at <7 ld with nothing cleared -> no damage
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    foe.effects = [];
    const hp0 = foe.hp;
    applySkillHook('skillEffect', [{ id: 1859, args: [250] }], mkCtx(state, zy, foe, { hook: 'skillEffect' }));
    assert.equal(foe.hp, hp0);

    foe.effects = [{ id: 191, kind: 'round', turns: 2 }];
    applySkillHook('skillEffect', [{ id: 1859, args: [250] }], mkCtx(state, zy, foe, { hook: 'skillEffect' }));
    assert.equal(hp0 - foe.hp, 250);
  }

  // 1736: moved last reduces foe's last used move PP by arg[0]
  {
    const state = mkBattle();
    const [zy, foe] = state.fighters;
    foe.moves[1].pp = 5;
    state._lastMoveSlotBySide = [0, 1];
    const lastCtx = mkCtx(state, zy, foe, { hook: 'afterAttack', side: 0, turnIndex: 1 });
    applySkillHook('afterAttack', [{ id: 1736, args: [3] }], lastCtx);
    assert.equal(foe.moves[1].pp, 2);

    // First actor does NOT reduce PP
    const firstCtx = mkCtx(state, zy, foe, { hook: 'afterAttack', side: 0, turnIndex: 0 });
    applySkillHook('afterAttack', [{ id: 1736, args: [3] }], firstCtx);
    assert.equal(foe.moves[1].pp, 2);
  }

  // Verify structuredClone safety
  const state = mkBattle();
  const [zy] = state.fighters;
  zy.traitState['zy:entryRound'] = 1;
  zy.traitState['zy:prio2Round'] = 1;
  zy.traitState['zy:steal6Round'] = 2;
  zy.traitState['zy:pending2x'] = { round: 1, drops: { atk: 1 } };
  zy.traitState['zy:ld'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 3 };
  zy.traitState['zy:ldImm'] = { k: 'custom', a: 1, l: 2, r: 1 };
  const cloned = structuredClone(zy.traitState);
  assert.deepEqual(cloned, zy.traitState);
  assert.ok(SKILL_EFFECTS.has(1450) && SKILL_EFFECTS.has(1859));
});
