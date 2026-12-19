import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle, cloneBattleState } from '../../engine.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  listRules,
  queryRuleAny,
  registerRule,
  registerSpiritPlugin,
  runRuleHooks,
  tickShentuTypeDecay,
  unregisterRule,
  unregisterSoulCompiler,
} from '../../kernel/index.mjs';
import { queryRuleFirst } from '../../kernel/rule-center.mjs';
import { compileSoulText } from '../../souls/compile.mjs';
import { CONDITIONAL_HELPERS, SKILL_EFFECTS } from '../../effects/registry.mjs';
import { engineStatusFromClient } from '../../statuses.mjs';
import {
  LINGSHEN_ID,
  gainShentuLayers,
  isShentuDivine,
  shentuHistoryLayers,
  shentuLayers,
  shentuSwitchLock,
  shengguangLingshen3311,
} from '../../spirits/3311-shengguang-lingshen.mjs';
import {
  INKALOS_ID,
  inkalos3586,
} from '../../spirits/3586-inkalos.mjs';

// Simulate Phase 2 coexistence cleanly within this isolated test worker so compileSoulText hits the plugins directly.
unregisterSoulCompiler('meta-batch1');
registerSpiritPlugin(shengguangLingshen3311, { replace: true });
registerSpiritPlugin(inkalos3586, { replace: true });

const data = loadData();
const getMoveById = (d, id) => d.moves.find((m) => m.ID === id);
const wait = { type: 'item', item: 'pp' };

const lingshenCfg = (overrides = {}) => ({
  monsterId: LINGSHEN_ID,
  soul: { mode: 'model', id: 'effectIcon:638' },
  moveIds: [38635, 38634, 38633, 29507, 29506],
  stats: { hp: 1000, atk: 650, def: 400, spAtk: 200, spDef: 400, spd: 500 },
  ...overrides,
});

const inkalosCfg = (overrides = {}) => ({
  monsterId: INKALOS_ID,
  soul: { mode: 'model', id: 'effectIcon:879' },
  moveIds: [31897, 38119, 26057, 26056, 31894],
  stats: { hp: 1000, atk: 580, def: 420, spAtk: 200, spDef: 420, spd: 400 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 2000, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 300 },
  ...overrides,
});

function mkEffectCtx(state, self, target, extra = {}) {
  const logs = [];
  const damages = [];
  const ctx = {
    state,
    self,
    foe: target,
    target,
    side: state?.fighters?.indexOf(self) ?? 0,
    round: state?.round ?? 1,
    random: () => 0.5,
    log: (msg) => logs.push(msg),
    logs,
    damages,
    applyPink: (_t, amt) => Math.max(0, Math.floor(amt)),
    applyTrue: (_t, amt) => Math.max(0, Math.floor(amt)),
    damage: (t, amt, meta = {}) => {
      const dealt = Math.max(0, Math.min(t.hp, Math.floor(amt)));
      t.hp -= dealt;
      damages.push({ target: t, amt: dealt, channel: meta.channel });
      return dealt;
    },
    heal: (f, amt) => {
      const g = Math.max(0, Math.min(f.maxHp - f.hp, Math.floor(amt)));
      f.hp += g;
      return g;
    },
    clearRound: (t) => {
      const prev = (t.effects || []).filter((e) => e.kind === 'round' || e.kind === 'turn');
      if (!prev.length) return { cleared: 0, blocked: false };
      t.effects = (t.effects || []).filter((e) => e.kind !== 'round' && e.kind !== 'turn');
      return { cleared: prev.length, blocked: false };
    },
    addShield: (f, amt) => {
      f.shield = (f.shield ?? 0) + amt;
      return amt;
    },
    blocksStatus: () => false,
    blocksClearStatUp: () => false,
    canStage: () => true,
    ...extra,
  };
  return ctx;
}

// ============================================================================
// #3311 圣光灵神 (effectIcon:638)
// ============================================================================

test('3311 plugin registration, exact 14 exclusive SEs, and RuleCenter channels', () => {
  const plugin = getSpiritPlugin(LINGSHEN_ID);
  assert.ok(plugin, '3311 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:638');
  assert.equal(plugin.compilerPriority, 200);
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [523, 1774, 2468, 2610, 2611, 2612, 2613, 2614, 2615, 2616, 2617, 2618, 2620, 2621],
  );
  // Shared SEs must NOT be registered on 3311 plugin
  for (const shared of [1756, 2603, 1307, 681, 1065, 1128, 191, 843, 43, 679]) {
    assert.equal(plugin.sideEffects[shared], undefined, `shared SE#${shared} must not be on 3311 plugin`);
  }
  assert.ok(listRules(RULE_CHANNELS.BLOCKS_SWITCH).includes('spirit:3311:rule:blocksSwitch'));
  assert.ok(listRules(RULE_CHANNELS.FREE_PP_SLOT).includes('spirit:3311:rule:freePpSlot'));
  assert.ok(listRules(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK).includes('spirit:3311:rule:onLethalDamageMark'));
  assert.ok(listRules(RULE_CHANNELS.ON_SKILL_USED_FINALLY).includes('spirit:3311:rule:onSkillUsedFinally'));

  const defs = data.soulCatalog.definitions;
  const soulDef = Array.isArray(defs) ? defs.find((x) => x.id === 'effectIcon:638') : defs['effectIcon:638'];
  const compiled = compileSoulText(soulDef.description);
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-lingshen-638'));
  // S1 must NOT be attached to afterAttack (moved to ON_SKILL_USED_FINALLY to avoid double-firing)
  assert.equal(compiled.rules.some((r) => r.hook === 'afterAttack' && r.op === 'lingshenHalfLastHit'), false);
  assert.ok(compiled.rules.some((r) => r.hook === 'onKo' && r.op === 'lingshenRebirth'));
  assert.ok(compiled.rules.some((r) => r.hook === 'modifyOutgoing' && r.op === 'lingshenPowerBoost'));
});

test('3311 helpers & S4-2/S4-3: dual-track shentu layers survive decay, switch lock & free PP', () => {
  const b = createBattle({
    seed: 101,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];

  assert.equal(shentuLayers(ls), 0);
  assert.equal(shentuHistoryLayers(ls), 0);
  assert.equal(isShentuDivine(ls), false);
  assert.equal(shentuSwitchLock(b), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_SWITCH, { state: b }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: ls }), false);

  gainShentuLayers(ls, 7);
  ls.type = 223;
  assert.equal(shentuLayers(ls), 7);
  assert.equal(shentuHistoryLayers(ls), 7);
  assert.equal(isShentuDivine(ls), true);
  assert.equal(shentuSwitchLock(b), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_SWITCH, { state: b }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: ls }), true);

  // Decay 7 -> 3 -> 1 -> 0 reverts type to 65 while preserving historical unlocked layers = 7
  tickShentuTypeDecay(ls);
  assert.equal(shentuLayers(ls), 3);
  assert.equal(shentuHistoryLayers(ls), 7);
  tickShentuTypeDecay(ls);
  assert.equal(shentuLayers(ls), 1);
  tickShentuTypeDecay(ls);
  assert.equal(shentuLayers(ls), 0);
  assert.equal(ls.type, 65);
  assert.equal(shentuHistoryLayers(ls), 7);
  assert.equal(isShentuDivine(ls), false);
  assert.equal(shentuSwitchLock(b), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: ls }), false);
});

test('3311 S1 (L244): ON_SKILL_USED_FINALLY triggers on Cat 1/2 even when miss/voided, skips Cat 4', () => {
  const b = createBattle({
    seed: 102,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  const foe = b.fighters[1];
  ls.lastAttackTaken = 400; // half = 200 fixed dmg

  // Simulate attack attempt via ON_SKILL_USED_FINALLY (even if miss/voided, hit=false is irrelevant)
  const foeBefore = foe.hp;
  const atkMove = getMoveById(data, 38633); // Cat 1
  runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, {
    state: b,
    self: ls,
    target: foe,
    side: 0,
    move: atkMove,
    log: () => {},
    makeCtx: (who, other, extra) => mkEffectCtx(b, who, other, extra),
  });
  assert.equal(foeBefore - foe.hp, 200, 'S1 must deal floor(lastAttackTaken/2) on Cat 1 attempt');

  // Cat 4 status move must NOT trigger S1
  const foeBeforeStatus = foe.hp;
  const statusMove = getMoveById(data, 29507); // Cat 4
  runRuleHooks(RULE_CHANNELS.ON_SKILL_USED_FINALLY, {
    state: b,
    self: ls,
    target: foe,
    side: 0,
    move: statusMove,
    log: () => {},
    makeCtx: (who, other, extra) => mkEffectCtx(b, who, other, extra),
  });
  assert.equal(foe.hp, foeBeforeStatus, 'S1 must NOT trigger on Cat 4 status move');

  // Live stepBattle integration: attack into a full-evade dummy still deals S1 half-last-hit once (no double-fire)
  const b2 = createBattle({
    seed: 103,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  b2.fighters[0].lastAttackTaken = 300; // half = 150
  b2.fighters[1].effects.push({
    id: 2615, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
    spec: { op: 'evade', dodge: 100, category: null },
  });
  const hpBeforeEvade = b2.fighters[1].hp;
  const next = stepBattle(b2, [38633, wait], data);
  // 38633 is non-必中 100% acc -> gets dodged by evade:100, yet S1 still triggers exactly once for 150 fixed (or reduced by 35% resist)
  const lost = hpBeforeEvade - next.fighters[1].hp;
  assert.ok(lost > 0 && lost <= 150, `Expected single S1 fixed damage on missed attack, got hp loss ${lost}`);
  // Ensure S1 fired at most once (with 35% resist: floor(150 * 0.65) = 97 or 98; raw: 150)
  const s1Logs = (next.events || []).filter((e) => String(typeof e === 'string' ? e : e?.text || e?.message || '').includes('魂印附加上次受击伤害一半'));
  assert.equal(s1Logs.length, 1, 'S1 must fire exactly once');
});

test('3311 S2-2: rebirth uses grantTeamStatusImmune (sideState) and clearFoeStatUps (fires ON_STAT_UP_CLEARED)', () => {
  const b = createBattle({
    seed: 104,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  const foe = b.fighters[1];
  foe.stages.atk = 2;
  foe.stages.spd = 1;
  gainShentuLayers(ls, 2);
  ls.statuses.push({ id: engineStatusFromClient(7), turns: 2 });
  ls.hp = 0;

  let clearedAuraArgs = null;
  const ruleId = 'test:3311:statUpCleared';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId, (q) => {
    clearedAuraArgs = q;
    return true;
  }, { priority: 1 });
  try {
    const rebirthRule = ls.traits.find((t) => t.hook === 'onKo' && t.op === 'lingshenRebirth');
    assert.ok(rebirthRule);
    const ctx = mkEffectCtx(b, ls, foe, { side: 0 });
    shengguangLingshen3311.primitives.lingshenRebirth(rebirthRule, ctx);
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId);
  }

  assert.equal(ls.hp, ls.maxHp, 'rebirth restores full HP');
  assert.equal(ls.type, 223, 'rebirth with shentu layers turns divine (223)');
  assert.equal(ls.statuses.length, 0, 'rebirth with shentu layers clears statuses');
  assert.equal(foe.stages.atk, 0, 'foe stat ups cleared');
  assert.ok(clearedAuraArgs && clearedAuraArgs.clearedCount === 2, 'ON_STAT_UP_CLEARED must fire with clearedCount=2');
  assert.equal(b.sideState[0].teamImmuneStatusCharges, 1, 'S2-2 must grant team status immunity via sideState');
  assert.equal(
    (ls.effects || []).some((e) => e.spec?.op === 'immuneStatusCharges'),
    false,
    'S2-2 must NOT write immuneStatusCharges onto self.effects',
  );
  assert.equal(ls.traitState['buff:lingshenPower2']?.l, 2, 'S3 2-turn power boost armed');
  assert.equal(ls.traitState['once:lingshenRebirth']?.a, 1, 'once:lingshenRebirth key preserved for #3550');

  // Verify S3 power boost sets unskippedPowerMul for variable-power moves
  const pCtx = { self: ls, power: 100, unskippedPowerMul: 1 };
  assert.equal(shengguangLingshen3311.primitives.lingshenPowerBoost({}, pCtx), true);
  assert.equal(pCtx.power, 200);
  assert.equal(pCtx.unskippedPowerMul, 2);
});

test('3311 SE#2610 ON_LETHAL_DAMAGE_MARK grants 1 shentu layer without double-granting', () => {
  const b = createBattle({
    seed: 105,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  assert.equal(shentuLayers(ls), 0);

  // First zero mark grants 1 layer and sets _shentu2610NotedThisZero
  runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state: b, fighter: ls, data, getMoveById, log: () => {} });
  assert.equal(shentuLayers(ls), 1);
  assert.equal(ls._shentu2610NotedThisZero, true);

  // Second call for the same zero-HP transition must NOT double-grant
  runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state: b, fighter: ls, data, getMoveById, log: () => {} });
  assert.equal(shentuLayers(ls), 1);

  // treatAsLethal: true bypasses the same-zero flag and grants +1
  runRuleHooks(RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK, { state: b, fighter: ls, data, getMoveById, log: () => {}, treatAsLethal: true });
  assert.equal(shentuLayers(ls), 2);
});

test('3311 SE#2468: history power, skillEffect T1/T6 clears, and extra:true 2x delayedAuras', () => {
  const b = createBattle({
    seed: 106,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  const foe = b.fighters[1];

  gainShentuLayers(ls, 7);
  ls.type = 223;
  // Decay all the way to 0 -> reverts to type 65, history stays 7
  tickShentuTypeDecay(ls);
  tickShentuTypeDecay(ls);
  tickShentuTypeDecay(ls);
  assert.equal(shentuLayers(ls), 0);
  assert.equal(shentuHistoryLayers(ls), 7);

  const def2468 = SKILL_EFFECTS.get(2468);
  assert.ok(def2468.hooks.includes('skillEffect'), 'SE#2468 must run T1/T6 clears on skillEffect');

  // Power hook reads history=7 -> 180
  const powCtx = mkEffectCtx(b, ls, foe, { hook: 'power', power: 0 });
  def2468.apply(powCtx, []);
  assert.equal(powCtx.power, 180, 'SE#2468 full 7 history tiers = 180 power even after decay');

  // T2: target fatigued doubles power to 360
  foe.statuses.push({ id: engineStatusFromClient(7), turns: 1 });
  const powFatigueCtx = mkEffectCtx(b, ls, foe, { hook: 'power', power: 0 });
  def2468.apply(powFatigueCtx, []);
  assert.equal(powFatigueCtx.power, 360);

  // T1/T6 in skillEffect clear foe stat-up and round effect BEFORE damage
  foe.stages.def = 2;
  foe.effects.push({ id: 999, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self' });
  const seCtx = mkEffectCtx(b, ls, foe, { hook: 'skillEffect' });
  def2468.apply(seCtx, []);
  assert.equal(foe.stages.def, 0, 'T1 clears foe stat-ups in skillEffect');
  assert.equal(foe.effects.length, 0, 'T6 clears foe round effects in skillEffect');
  const fx1124 = ls.effects.find((e) => e.id === 1124);
  assert.ok(fx1124 && fx1124.spec?.extra === true, 'T6 2x damage must set extra: true');

  // T4 in afterAttack grants 776 delayedAura with extra: true
  const afterCtx = mkEffectCtx(b, ls, foe, { hook: 'afterAttack', targetHpBefore: foe.hp });
  def2468.apply(afterCtx, []);
  const fx776 = ls.effects.find((e) => e.id === 776);
  assert.ok(fx776 && fx776.spec?.extra === true, 'T4 2x damage must set extra: true');
});

test('3311 SE#2612 respects blocksClearStatUp and fires ON_STAT_UP_CLEARED', () => {
  const b = createBattle({
    seed: 107,
    mode: 'experimental',
    teams: [[lingshenCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  const foe = b.fighters[1];
  const def2612 = SKILL_EFFECTS.get(2612);
  assert.ok(def2612.hooks.includes('skillEffect'), 'SE#2612 runs in skillEffect');

  // 1. Blocked case: foe stat-ups must remain untouched
  foe.stages.atk = 2;
  const blockedCtx = mkEffectCtx(b, ls, foe, { hook: 'skillEffect', blocksClearStatUp: () => true });
  def2612.apply(blockedCtx, [1, 70]);
  assert.equal(foe.stages.atk, 2, 'SE#2612 must respect blocksClearStatUp');

  // 2. Normal case: clears stat-ups, fires ON_STAT_UP_CLEARED, deals fixed dmg = 2 * 70 = 140
  let auraCount = 0;
  const ruleId = 'test:2612:aura';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId, (q) => {
    auraCount += q.clearedCount ?? 0;
    return true;
  }, { priority: 1 });
  try {
    foe.stages.def = 1;
    const foeHpBefore = foe.hp;
    const okCtx = mkEffectCtx(b, ls, foe, { hook: 'skillEffect' });
    def2612.apply(okCtx, [1, 70]);
    assert.equal(foe.stages.atk, 0);
    assert.equal(foe.stages.def, 0);
    assert.equal(auraCount, 2, 'ON_STAT_UP_CLEARED must fire for 2 cleared foe stat-ups');
    assert.equal(foeHpBefore - foe.hp, 140);
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId);
  }
});

test('3311 exclusive SEs sanity (1774, 2611/2617/2618, 2614, 2613) & clone safety', () => {
  const b = createBattle({
    seed: 108,
    mode: 'experimental',
    teams: [[lingshenCfg(), dummyCfg()], [dummyCfg()]],
  }, data);
  const ls = b.fighters[0];
  const mate = b.teams[0][1];
  const foe = b.fighters[1];

  // 1774: +1 priority when foe uses Cat 1/2 attack
  const ctx1774 = mkEffectCtx(b, ls, foe, { hook: 'priority', foeMove: { Category: 1 }, priorityAdd: 0 });
  SKILL_EFFECTS.get(1774).apply(ctx1774, []);
  assert.equal(ctx1774.priorityAdd, 1);

  // 2611/2617/2618: once per battle +2 shentu layers each
  for (const id of [2611, 2617, 2618]) {
    const def = SKILL_EFFECTS.get(id);
    def.apply(mkEffectCtx(b, ls, foe, { hook: 'afterAttack' }), []);
    def.apply(mkEffectCtx(b, ls, foe, { hook: 'afterAttack' }), []);
  }
  assert.equal(shentuLayers(ls), 6, '2611+2617+2618 grant 2+2+2=6 once-only layers');

  // 2614: damageFloor 180
  assert.equal(SKILL_EFFECTS.get(2614).damageFloor(), 180);

  // 2613: full HP heals alive team by a[2]
  mate.hp = 500;
  ls.hp = ls.maxHp;
  SKILL_EFFECTS.get(2613).apply(mkEffectCtx(b, ls, foe, { hook: 'afterAttack' }), [3, 2, 180]);
  assert.equal(mate.hp, 680);

  // cloneBattleState / structuredClone safety
  const cloned = cloneBattleState(b);
  assert.equal(shentuLayers(cloned.fighters[0]), 6);
  assert.equal(shentuHistoryLayers(cloned.fighters[0]), 6);
});

// ============================================================================
// #3586 战之狂热·英卡洛斯 (effectIcon:879)
// ============================================================================

test('3586 plugin registration, exact 7 exclusive SEs, and RuleCenter channels', () => {
  const plugin = getSpiritPlugin(INKALOS_ID);
  assert.ok(plugin, '3586 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:879');
  assert.equal(plugin.compilerPriority, 200);
  assert.deepEqual(
    Object.keys(plugin.sideEffects).map(Number).sort((a, b) => a - b),
    [511, 970, 1017, 1336, 1337, 2350, 2353],
  );
  // Shared SEs must NOT be registered on 3586 plugin
  for (const shared of [842, 101, 922, 885, 1239, 1751, 619, 2351, 797, 1156, 811]) {
    assert.equal(plugin.sideEffects[shared], undefined, `shared SE#${shared} must not be on 3586 plugin`);
  }
  assert.ok(listRules(RULE_CHANNELS.MAX_TYPE_MULTIPLIER).includes('spirit:3586:rule:maxTypeMultiplier'));
  assert.ok(listRules(RULE_CHANNELS.NON_RED_SOUL_SURVIVE).includes('spirit:3586:rule:nonRedSoulSurvive'));

  const defs = data.soulCatalog.definitions;
  const soulDef = Array.isArray(defs) ? defs.find((x) => x.id === 'effectIcon:879') : defs['effectIcon:879'];
  const compiled = compileSoulText(soulDef.description);
  assert.equal(compiled.supported, true);
  assert.ok(compiled.families.includes('meta-inkalos-879'));
  assert.ok(compiled.rules.some((r) => r.hook === 'surviveLethal' && r.then?.some((t) => t.op === 'inkalosEndureLethal')));
  assert.ok(compiled.rules.some((r) => r.hook === 'onKo' && r.then?.some((t) => t.op === 'inkalosHolyBlessing')));
});

test('3586 MAX_TYPE_MULTIPLIER caps at 2 in PvP and skips boss/no-soul', () => {
  const b = createBattle({
    seed: 201,
    mode: 'experimental',
    teams: [[inkalosCfg()], [dummyCfg()]],
  }, data);
  const ink = b.fighters[0];
  const foe = b.fighters[1];
  assert.equal(queryRuleFirst(RULE_CHANNELS.MAX_TYPE_MULTIPLIER, { attacker: foe, defender: ink, state: b }), 2);

  const bossBattle = { ...b, boss: 1 };
  assert.equal(queryRuleFirst(RULE_CHANNELS.MAX_TYPE_MULTIPLIER, { attacker: foe, defender: ink, state: bossBattle }), undefined);

  assert.equal(queryRuleFirst(RULE_CHANNELS.MAX_TYPE_MULTIPLIER, { attacker: ink, defender: foe, state: b }), undefined);
});

test('3586 S5 (L115): 圣战祝福 triggers once with pink+clear, survives repeated SAME-round red & non-red lethal, expires next round', () => {
  const b = createBattle({
    seed: 202,
    mode: 'experimental',
    teams: [[inkalosCfg({ stats: { hp: 1000, atk: 580, def: 420, spAtk: 200, spDef: 420, spd: 400 } })], [dummyCfg()]],
  }, data);
  b.round = 3;
  const ink = b.fighters[0];
  const foe = b.fighters[1];
  foe.stages.atk = 2;
  foe.effects.push({ id: 999, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self' });

  // First lethal hit triggers full 圣战祝福
  ink.hp = 0;
  let clearedAura = 0;
  const ruleId = 'test:3586:blessingAura';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId, (q) => { clearedAura += q.clearedCount ?? 0; return true; }, { priority: 1 });
  try {
    const ctx1 = mkEffectCtx(b, ink, foe, { side: 0 });
    assert.equal(inkalos3586.primitives.inkalosHolyBlessing({}, ctx1), true);
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, ruleId);
  }
  assert.equal(ink.hp, 500, 'first trigger keeps floor(maxHp/2) = 500');
  assert.equal(foe.hp, 1500, 'first trigger deals 500 percent damage');
  assert.equal(foe.stages.atk, 0, 'first trigger clears foe stat-ups');
  assert.equal(foe.effects.length, 0, 'first trigger clears foe round effects');
  assert.equal(clearedAura, 1, 'clearFoeStatUps triggers ON_STAT_UP_CLEARED');
  assert.equal(ink.traitState['inkalos:blessingUsed']?.a, 1);
  assert.equal(ink.traitState['inkalos:blessingRound']?.b, 3);

  // Subsequent lethal NON-RED hit in SAME round 3 -> NON_RED_SOUL_SURVIVE allows surviveLethal!
  assert.equal(
    queryRuleAny(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, { fighter: ink, amount: 9999, hpBefore: ink.hp, state: b }),
    true,
    'NON_RED_SOUL_SURVIVE must be active during the blessing round',
  );
  const survCtx = mkEffectCtx(b, ink, foe, { side: 0, surviveKeep: 0 });
  assert.equal(inkalos3586.primitives.inkalosEndureLethal({}, survCtx), true);
  assert.equal(survCtx.surviveKeep, 500);

  // Subsequent lethal KO in SAME round 3 -> survives again at 500 WITHOUT re-firing pink damage!
  ink.hp = 0;
  const foeHpBeforeRepeat = foe.hp;
  const ctx2 = mkEffectCtx(b, ink, foe, { side: 0 });
  assert.equal(inkalos3586.primitives.inkalosHolyBlessing({}, ctx2), true);
  assert.equal(ink.hp, 500, 'repeated same-round lethal keeps 1/2 maxHp');
  assert.equal(foe.hp, foeHpBeforeRepeat, 'repeated same-round survival must NOT re-fire percent damage');

  // Next round (round 4): window expired, NON_RED_SOUL_SURVIVE is false, KO is NOT prevented
  b.round = 4;
  assert.equal(
    queryRuleAny(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, { fighter: ink, amount: 9999, hpBefore: ink.hp, state: b }),
    false,
    'NON_RED_SOUL_SURVIVE must expire on round 4',
  );
  const survCtxNext = mkEffectCtx(b, ink, foe, { side: 0, surviveKeep: 0 });
  assert.equal(inkalos3586.primitives.inkalosEndureLethal({}, survCtxNext), false);
  ink.hp = 0;
  assert.equal(inkalos3586.primitives.inkalosHolyBlessing({}, mkEffectCtx(b, ink, foe, { side: 0 })), false);
  assert.equal(ink.hp, 0, '3586 must die normally after blessing round ends');
});

test('3586 SE#2353 breaks shield via breakShield (triggers SE#1751 bleed + 400 fixed) & SE#2350/970', () => {
  const b = createBattle({
    seed: 203,
    mode: 'experimental',
    teams: [[inkalosCfg()], [dummyCfg()]],
  }, data);
  const ink = b.fighters[0];
  const foe = b.fighters[1];

  // Give inkalos 270 shield + SE#1751 onShieldBreak (400 fixed + 100% bleed id:16)
  ink.shield = 270;
  ink.effects.push({
    id: 1751, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
    spec: { op: 'onShieldBreak', fixed: 400, chance: 100, statusId: engineStatusFromClient(16) },
  });
  const strike = {};
  const ctx2353 = mkEffectCtx(b, ink, foe, { hook: 'skillEffect', hit: true, strike });
  SKILL_EFFECTS.get(2353).apply(ctx2353, [30]);
  assert.equal(ink.shield, 0);
  assert.equal(strike.fixed2353, 270);
  assert.ok(foe.statuses.some((s) => s.id === engineStatusFromClient(16)), 'SE#2353 must trigger SE#1751 shield-break bleed');
  assert.ok(ctx2353.damages.some((d) => d.channel === 'fixed' && d.amt === 400), 'SE#2353 must trigger SE#1751 400 fixed dmg');

  // AfterAttackDamage deals the 270 fixed dmg from consumed shield
  const ctx2353After = mkEffectCtx(b, ink, foe, { hook: 'afterAttackDamage', strike });
  SKILL_EFFECTS.get(2353).apply(ctx2353After, [30]);
  assert.ok(ctx2353After.damages.some((d) => d.channel === 'fixed' && d.amt === 270));

  // No shield -> spends 30% maxHp down to min 1 HP
  ink.hp = 200;
  const strikeLow = {};
  SKILL_EFFECTS.get(2353).apply(mkEffectCtx(b, ink, foe, { hook: 'skillEffect', hit: true, strike: strikeLow }), [30]);
  assert.equal(ink.hp, 1, 'no-shield self-cost must floor at 1 HP');
  assert.equal(strikeLow.fixed2353, 199);

  // SE#2350: foe has no stat-downs -> floor = 120% lost HP + heal2350
  ink.hp = 500;
  const s2350 = {};
  SKILL_EFFECTS.get(2350).apply(mkEffectCtx(b, ink, foe, { hook: 'skillEffect', hit: true, strike: s2350 }), [60]);
  assert.equal(s2350.preReduceFloor, 600);
  assert.equal(s2350.heal2350, true);
  SKILL_EFFECTS.get(2350).apply(mkEffectCtx(b, ink, foe, { hook: 'afterAttackDamage', strike: s2350, strikeDamage: 300 }), [60]);
  assert.equal(ink.hp, 800);

  // SE#970: double-inverts foe stat-ups in skillEffect and grants nextPriority +1
  foe.stages.atk = 2;
  SKILL_EFFECTS.get(970).apply(mkEffectCtx(b, ink, foe, { hook: 'skillEffect', h: CONDITIONAL_HELPERS }), [1]);
  assert.equal(foe.stages.atk, -4);
  assert.equal(ink.nextPriority, 1);

  // cloneBattleState safety
  ink.traitState['inkalos:blessingRound'] = { k: 'mark', a: 1, p: 0, l: 1, b: 2, e: 0 };
  const cloned = cloneBattleState(b);
  assert.equal(cloned.fighters[0].traitState['inkalos:blessingRound']?.b, 2);
});

test('static audit: plugins contain no raw .shield = 0, raw .stages[k] =, or raw .statuses = []', () => {
  for (const rel of [
    'simulator/spirits/3311-shengguang-lingshen.mjs',
    'simulator/spirits/3586-inkalos.mjs',
  ]) {
    const src = fs.readFileSync(rel, 'utf8');
    assert.equal(/\.shield\s*=\s*0\b/.test(src), false, `${rel} must not contain raw .shield = 0`);
    assert.equal(/\.stages\[[^\]]+\]\s*=/.test(src), false, `${rel} must not contain raw .stages[k] =`);
    assert.equal(/\.statuses\s*=\s*\[\s*\]/.test(src), false, `${rel} must not contain raw .statuses = []`);
  }
});
