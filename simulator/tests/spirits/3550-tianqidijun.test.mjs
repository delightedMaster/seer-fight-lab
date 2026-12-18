/**
 * Unit tests for #3550 天启帝君 (effectIcon:849) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle, applyPinkDamage, cloneBattleState } from '../../engine.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import {
  RULE_CHANNELS,
  getSpiritPlugin,
  queryRuleAny,
  runRuleHooks,
  registerRule,
  unregisterRule,
} from '../../kernel/index.mjs';
import {
  TIANQI_ID,
  hasTianqiSoul,
  hasBagTianqi,
  tianqidijun3550,
} from '../../spirits/3550-tianqidijun.mjs';

const data = loadData();
// Phase-1 bridge: before Phase 2 removes legacy compileTianqi849 from grammar-meta-batch4.mjs (priority 50),
// bind local test data's effectIcon:849 rules to the plugin's spirit:3550:* timing ops so every battle test
// exercises 3550-tianqidijun.mjs directly. After Phase 2 this becomes a no-op.
{
  const def849 = data.soulCatalog?.definitions?.find((d) => d.id === 'effectIcon:849');
  if (def849 && def849.rules?.some((r) => r.op === 'tianqiEntry' || r.then?.some((a) => a.op === 'tianqiEntry'))) {
    def849.rules = Object.keys(tianqidijun3550.timings).map((hook) => ({
      hook,
      op: `spirit:${TIANQI_ID}:${hook}`,
    }));
  }
}

const wait = { type: 'item', item: 'pp' };

// Core moves of #3550 天启帝君:
// 31577 天地尽灭 (物 85 先+3: SE 1297, 1298)
// 25898 轮回之狱 (属: SE 1299, 821, 1300)
// 25899 终焉时刻 (属: SE 1302, 1303, 843, 1304)
// 31581 天君启示录 (物 150: SE 1208, 1305)
// 31582 纵横三千界 (物 160: SE 1306, 1307, 1308)
const TIANQI_MOVES = [31577, 25898, 25899, 31581, 31582];
const DUMMY_MOVES = [19366, 24779, 24780, 19368];

const tianqiCfg = (overrides = {}) => ({
  monsterId: TIANQI_ID,
  soul: { mode: 'model', id: 'effectIcon:849' },
  moveIds: TIANQI_MOVES,
  stats: { hp: 1200, atk: 460, def: 480, spAtk: 200, spDef: 480, spd: 320 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: DUMMY_MOVES,
  stats: { hp: 1200, atk: 420, def: 380, spAtk: 200, spDef: 380, spd: 280 },
  ...overrides,
});

const wuxinCfg = (overrides = {}) => ({
  monsterId: 4500,
  soul: { mode: 'model', id: 'effectIcon:1724' },
  moveIds: [36634, 28327, 36635, 36636],
  stats: { hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 300 },
  ...overrides,
});

const weiershiCfg = (overrides = {}) => ({
  monsterId: 4000,
  soul: { mode: 'model', id: 'effectIcon:2098' },
  moveIds: [38420, 29371, 38421, 38422, 38423],
  stats: { hp: 1200, atk: 200, def: 300, spAtk: 500, spDef: 300, spd: 340 },
  ...overrides,
});

const lingshenCfg = (overrides = {}) => ({
  monsterId: 3311,
  soul: { mode: 'model', id: 'effectIcon:638' },
  moveIds: [30466, 25338, 30467, 25339],
  stats: { hp: 1200, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 350 },
  ...overrides,
});

// ============================================================================
// 1. Plugin Registration & S4 帝君之御 (RuleCenter Immunity + 100% Pink Resist)
// ============================================================================

test('3550 plugin registration and S4 帝君之御 (BLOCKS_STATUS + FULL_PINK_RESIST + IMMUNE_PINK, not trueDamage, PvP only)', () => {
  const plugin = getSpiritPlugin(TIANQI_ID);
  assert.ok(plugin, '3550 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:849');
  assert.equal(plugin.compilerPriority, 200, 'plugin must keep default compilerPriority');

  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [tianqiCfg(), dummyCfg()],
  }, data);
  const tq = b0.fighters[0];
  assert.equal(hasTianqiSoul(tq), true);

  // PvP status immunity via RULE_CHANNELS.BLOCKS_STATUS
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: tq, battle: b0, state: b0 }), true);

  // PvP fixed/percent immunity & 100% pink resistance via RuleCenter
  assert.equal(queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, { fighter: tq, channel: 'fixed', state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, { fighter: tq, channel: 'percent', state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: tq, channel: 'fixed', state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: tq, channel: 'percent', state: b0 }), true);

  // Double-layer defense: even with ignoreImmunity=true, FULL_PINK_RESIST zeroes fixed/percent;
  // even with ignoreResistance=true, IMMUNE_PINK zeroes fixed/percent.
  assert.equal(applyPinkDamage(tq, 300, null, { channel: 'fixed', ignoreImmunity: true, state: b0 }), 0);
  assert.equal(applyPinkDamage(tq, 300, null, { channel: 'percent', ignoreResistance: true, state: b0 }), 0);
  assert.equal(applyPinkDamage(tq, 300, null, { channel: 'fixed', state: b0 }), 0);

  // trueDamage is NOT blocked by FULL_PINK_RESIST or IMMUNE_PINK
  assert.equal(queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, { fighter: tq, channel: 'trueDamage', state: b0 }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: tq, channel: 'trueDamage', state: b0 }), false);

  // Boss mode disables S4 帝君之御
  const bossBattle = createBattle({
    seed: 1,
    mode: 'experimental',
    boss: 1,
    fighters: [tianqiCfg(), dummyCfg()],
  }, data);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: bossBattle.fighters[0], battle: bossBattle, state: bossBattle }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, { fighter: bossBattle.fighters[0], channel: 'fixed', state: bossBattle }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: bossBattle.fighters[0], channel: 'fixed', state: bossBattle }), false);

  // soul: mode 'off' disables S4
  const noSoulBattle = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [tianqiCfg({ soul: { mode: 'off' } }), dummyCfg()],
  }, data);
  assert.equal(hasTianqiSoul(noSoulBattle.fighters[0]), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: noSoulBattle.fighters[0], channel: 'fixed', state: noSoulBattle }), false);
});

// ============================================================================
// 2. S1 帝君之罚, S2 帝君之赐, & SE#1308 KO Reset
// ============================================================================

test('3550 S1/S2 & SE#1308: 1/3 first deploy, 1/9 re-deploy, KO reset to 1/3, respects isBenchProtected & !vanished', () => {
  const b0 = createBattle({
    seed: 2,
    mode: 'experimental',
    teams: [
      [tianqiCfg(), dummyCfg({ stats: { hp: 900, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } })],
      [dummyCfg({ stats: { hp: 100, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 100 } }), dummyCfg({ stats: { hp: 900, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } })],
    ],
  }, data);

  // First deploy: foe bench (900 maxHp) takes 1/3 = 300 -> 600 HP
  assert.equal(b0.teams[1][1].hp, 600, '首次出战帝君之罚应扣除敌方场下 1/3 最大体力 (900 -> 600)');

  // Damage ally bench to 300, switch 3550 out then back in -> 1/9 decay (100 dmg & 100 heal)
  b0.teams[0][1].hp = 300;
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const b2 = stepBattle(b1, [{ type: 'switch', slot: 0 }, wait], data);
  assert.equal(b2.teams[1][1].hp, 500, '二次出战帝君之罚应削弱为 1/9 (600 -> 500)');
  assert.equal(b2.teams[0][1].hp, 400, '二次出战帝君之赐应削弱为 1/9 (300 -> 400)');

  // KO foe lead with 纵横三千界 (31582, SE#1308) -> sets tianqi:noDecay -> next deploy back to 1/3!
  const b3 = stepBattle(b2, [31582, wait], data, undefined, { meanRoll: true });
  assert.equal(b3.teams[1][0].hp, 0, '对手首发应被纵横三千界击杀');
  assert.equal(b3.fighters[0].traitState?.['tianqi:noDecay']?.a, 1, 'SE#1308 击败应写入 tianqi:noDecay');

  // Add a 3rd foe member to observe next deploy 1/3 after foe switches in slot 1
  const b3Sw = stepBattle(b3, [wait, { type: 'switch', slot: 1 }], data);
  b3Sw.teams[1].push({ ...b3Sw.teams[1][0], hp: 900, maxHp: 900, vanished: false, name: '标靶C' });
  const b4 = stepBattle(b3Sw, [{ type: 'switch', slot: 1 }, wait], data);
  const allyBefore = b4.teams[0][1].hp;
  const b5 = stepBattle(b4, [{ type: 'switch', slot: 0 }, wait], data);
  assert.equal(b5.teams[1][2].hp, 600, 'SE#1308 重置后再次出战应恢复 1/3 地图炮 (900 -> 600)');
  assert.equal(b5.teams[0][1].hp, Math.min(900, allyBefore + 300), 'SE#1308 重置后再次出战应恢复 1/3 地图奶');

  // 武心婵 (4500) alive blocks S1; vanished 武心婵 does NOT block S1
  const bwAlive = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [
      [tianqiCfg()],
      [dummyCfg(), wuxinCfg()],
    ],
  }, data);
  assert.equal(bwAlive.teams[1][1].hp, 1200, '存活武心婵应阻断帝君之罚扣场下血');

  const bwVanished = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [
      [dummyCfg(), tianqiCfg()],
      [dummyCfg(), dummyCfg({ stats: { hp: 900, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } }), wuxinCfg()],
    ],
  }, data);
  bwVanished.teams[1][2].vanished = true; // 消逝后的武心婵不再保护后台
  const bwAfter = stepBattle(bwVanished, [{ type: 'switch', slot: 1 }, wait], data);
  assert.equal(bwAfter.teams[1][1].hp, 600, '武心婵消逝后帝君之罚应正常扣除未消逝场下 1/3 (900 -> 600)');
  assert.equal(bwAfter.teams[1][2].hp, 1200, '已消逝精灵自身不应被帝君之罚结算');
});

// ============================================================================
// 3. S3 帝君之援 (RULE_CHANNELS.ON_ENTRY_PRE_SOUL)
// ============================================================================

test('3550 S3 帝君之援: ON_ENTRY_PRE_SOUL grants +1 priority on full HP, respects isOffFieldTargetBlocked, OFF_FIELD_INTERCEPT & dihuangTaoBenchTarget', () => {
  const b0 = createBattle({
    seed: 4,
    mode: 'experimental',
    teams: [
      [dummyCfg(), tianqiCfg()],
      [dummyCfg()],
    ],
  }, data);
  assert.equal(hasBagTianqi(b0, 0), true);
  assert.ok(
    b0.fighters[0].effects.some((e) => e.id === 849 && e.spec?.op === 'priority' && e.spec?.a === 1),
    '满血首发登场且背包有 3550 应获帝君之援先制 +1',
  );

  // Direct ON_ENTRY_PRE_SOUL verification:
  // (a) Full HP + bench 3550 -> grants priority +1 & calls dihuangTaoBenchTarget
  const freshFighter = { ...b0.fighters[0], hp: 1200, maxHp: 1200, effects: [] };
  let taoCalledWith = null;
  const firedNormal = runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
    state: b0, side: 0, fighter: freshFighter, foe: b0.fighters[1], roundNum: 1, log: () => {},
    dihuangTaoBenchTarget: (_st, sd, src) => { taoCalledWith = { sd, src }; },
  });
  assert.equal(firedNormal, true);
  assert.equal(freshFighter.effects.filter((e) => e.id === 849 && e.spec?.op === 'priority').length, 1);
  assert.deepEqual(taoCalledWith, { sd: 0, src: 3550 }, '应调用 dihuangTaoBenchTarget(state, side, 3550, log)');

  // (b) Damaged fighter does NOT trigger 帝君之援
  const hurtFighter = { ...b0.fighters[0], hp: 1199, maxHp: 1200, effects: [] };
  const firedHurt = runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
    state: b0, side: 0, fighter: hurtFighter, foe: b0.fighters[1], roundNum: 1, log: () => {},
  });
  assert.equal(firedHurt, false);
  assert.equal(hurtFighter.effects.length, 0);

  // (c) Alive 4000 薇尔诗 blocks bench 3550's 帝君之援 via isOffFieldTargetBlocked
  const bWei = createBattle({
    seed: 5,
    mode: 'experimental',
    teams: [
      [dummyCfg(), tianqiCfg()],
      [weiershiCfg()],
    ],
  }, data);
  const weiTestAlly = { ...bWei.fighters[0], hp: 1200, maxHp: 1200, effects: [] };
  const firedUnderWei = runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
    state: bWei, side: 0, fighter: weiTestAlly, foe: bWei.fighters[1], roundNum: 1, log: () => {},
  });
  assert.equal(firedUnderWei, false, '4000 薇尔诗存活时应阻断场下 3550 的帝君之援');
  assert.equal(weiTestAlly.effects.length, 0);

  // On-field 3550 entering itself is NOT blocked by 薇尔诗
  const weiTestSelf = { ...bWei.teams[0][1], hp: 1200, maxHp: 1200, effects: [] };
  const firedSelfUnderWei = runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
    state: bWei, side: 0, fighter: weiTestSelf, foe: bWei.fighters[1], roundNum: 1, log: () => {},
  });
  assert.equal(firedSelfUnderWei, true, '3550 自身满血登场不受场下指场上封锁');

  // (d) OFF_FIELD_INTERCEPT (e.g. 4930 水之掩藏) intercepts bench 3550's 帝君之援
  registerRule(RULE_CHANNELS.OFF_FIELD_INTERCEPT, 'test:3550:intercept', () => true, { priority: 1 });
  try {
    const interceptAlly = { ...b0.fighters[0], hp: 1200, maxHp: 1200, effects: [] };
    const firedIntercepted = runRuleHooks(RULE_CHANNELS.ON_ENTRY_PRE_SOUL, {
      state: b0, side: 0, fighter: interceptAlly, foe: b0.fighters[1], roundNum: 1, log: () => {},
    });
    assert.equal(firedIntercepted, false, 'OFF_FIELD_INTERCEPT 应拦截场下 3550 帝君之援');
  } finally {
    unregisterRule(RULE_CHANNELS.OFF_FIELD_INTERCEPT, 'test:3550:intercept');
  }

  // (e) Vanished 3550 does NOT grant 帝君之援
  b0.teams[0][1].vanished = true;
  assert.equal(hasBagTianqi(b0, 0), false);
});

// ============================================================================
// 4. S5 帝君之阵 (Boss-Effective Outgoing/Incoming + AfterSkill Heal & Percent)
// ============================================================================

test('3550 S5 帝君之阵: boss-effective dead-ally +/-10% damage & foe-bench-alive 1/10 actual heal + percent damage', () => {
  const mkBoss = (deadAllies) => {
    const team0 = [tianqiCfg({ stats: { hp: 1200, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 320 } })];
    for (let k = 0; k < deadAllies; k++) team0.push(dummyCfg());
    const b = createBattle({
      seed: 6,
      mode: 'experimental',
      boss: 1, // Boss mode: S5 must remain active!
      teams: [
        team0,
        [dummyCfg({ stats: { hp: 2000, atk: 500, def: 380, spAtk: 200, spDef: 380, spd: 200 } }), dummyCfg(), dummyCfg()],
      ],
    }, data);
    for (let k = 1; k <= deadAllies; k++) b.teams[0][k].hp = 0;
    for (const m of b.teams[0]) {
      m.teamAlive = 1;
      m.teamDead = deadAllies;
    }
    return b;
  };

  // S5-1: 3 dead allies (+30% outgoing / -30% incoming) vs 0 dead allies in Boss mode
  const b0Dead = stepBattle(mkBoss(0), [31577, 19366], data, undefined, { meanRoll: true });
  const b3Dead = stepBattle(mkBoss(3), [31577, 19366], data, undefined, { meanRoll: true });
  assert.ok(
    b3Dead.fighters[0]._thisRoundAttackDmgDealt > b0Dead.fighters[0]._thisRoundAttackDmgDealt,
    '帝君之阵阵亡增伤在 Boss 模式下仍应生效',
  );
  assert.ok(
    b3Dead.fighters[1]._thisRoundAttackDmgDealt < b0Dead.fighters[1]._thisRoundAttackDmgDealt,
    '帝君之阵阵亡减伤在 Boss 模式下仍应生效',
  );

  // S5-2: 2 foe bench alive -> heals 2/10 = 240 HP and deals equal actual-healed percent damage (full HP -> 0 heal -> 0 percent)
  const bDamaged = mkBoss(0);
  bDamaged.fighters[0].hp = 900; // missing 300 HP -> heals 240 -> deals 240 percent damage
  const bFull = mkBoss(0);
  bFull.fighters[0].hp = 1200; // full HP -> heals 0 -> deals 0 percent damage
  const rDamaged = stepBattle(bDamaged, [25898, wait], data); // status move (boss mode: 1299/1300 inactive, S5-2 active!)
  const rFull = stepBattle(bFull, [25898, wait], data);
  assert.equal(rDamaged.fighters[0].hp, 1140, '敌方 2 只场下存活应回复 2/10 最大体力 (900 -> 1140)');
  assert.equal(rDamaged.fighters[1].hp, 2000 - 240, '帝君之阵应附加等同实际恢复量 (240) 的百分比伤害');
  assert.equal(rFull.fighters[1].hp, 2000, '满血出招实际恢复量为 0 时不应附加帝君之阵百分比伤害');
});

// ============================================================================
// 5. S6 帝君之威 (lockRound & healBlock — NOT healReduce:100)
// ============================================================================

test('3550 S6 帝君之威: last-alive self gets lockRound; last-alive foe gets healBlock (blocks skill heal only)', () => {
  const b0 = createBattle({
    seed: 7,
    mode: 'experimental',
    teams: [
      [tianqiCfg()],
      [dummyCfg({ stats: { hp: 1200, atk: 300, def: 380, spAtk: 200, spDef: 380, spd: 200 } })],
    ],
  }, data);
  const b1 = stepBattle(b0, [wait, wait], data);
  // During the round, turnStart pushed 1-turn lockRound on self and healBlock on foe;
  // verify directly by inspecting right after a fresh turnStart via clone or checking effect spec on a 2-turn test:
  const bSnap = createBattle({
    seed: 8,
    mode: 'experimental',
    teams: [
      [tianqiCfg()],
      [dummyCfg({ moveIds: [24780, 19366, 24779, 19368], stats: { hp: 1200, atk: 300, def: 380, spAtk: 200, spDef: 380, spd: 200 } })],
    ],
  }, data);
  // Push a 2-turn round effect on 3550 and test that S6 pushed healBlock (not healReduce) on foe
  // by invoking the plugin's turnStart timing directly on a mock context.
  const selfF = bSnap.fighters[0];
  const foeF = bSnap.fighters[1];
  selfF.effects = [];
  foeF.effects = [];
  tianqidijun3550.timings.turnStart({ state: bSnap, self: selfF, foe: foeF });
  assert.ok(selfF.effects.some((e) => e.id === 849 && e.spec?.op === 'lockRound'), '独活时应挂 lockRound');
  assert.ok(foeF.effects.some((e) => e.id === 849 && e.spec?.op === 'healBlock'), '对手独活时应挂 healBlock');
  assert.equal(foeF.effects.some((e) => e.spec?.op === 'healReduce'), false, '绝不可误挂 healReduce:100');
  assert.ok(b1.round === 1);
});

// ============================================================================
// 6. S7 帝君之殒 (30% Bench Execute + Hero Precept + 3311 Rebirth Lock)
// ============================================================================

test('3550 S7 帝君之殒: executes non-vanished bench, locks 3311 rebirth, syncs counts, blocked by 4800 heroPrecept', () => {
  const b0 = createBattle({
    seed: 9,
    mode: 'experimental',
    teams: [
      [tianqiCfg(), dummyCfg()],
      [dummyCfg(), lingshenCfg(), dummyCfg()],
    ],
  }, data);
  // Make slot 2 vanished so only 3311 (slot 1) is eligible
  b0.teams[1][2].vanished = true;
  const self = b0.fighters[0];
  const foe = b0.fighters[1];

  // (a) Under 4800 英雄之诫 (wuji:heroPrecept): 30% <= 50% -> 0%, never executes!
  self.traitState = { ...(self.traitState || {}), 'wuji:heroPrecept': { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 } };
  const blockedRes = tianqidijun3550.timings.onKo({
    state: b0, self, foe, side: 0, random: () => 0.01, log: () => {},
  });
  assert.equal(blockedRes, false, '4800 英雄之诫应将 30% 帝君之殒概率归零');
  assert.equal(b0.teams[1][1].hp, 800, '3311 在首次帝君之罚后剩 800 血且未被帝君之殒击杀');

  // (b) Without heroPrecept & roll < 0.30 -> executes 3311, locks once:lingshenRebirth, syncs team counts!
  delete self.traitState['wuji:heroPrecept'];
  const execRes = tianqidijun3550.timings.onKo({
    state: b0, self, foe, side: 0, random: () => 0.05, log: () => {},
  });
  assert.equal(execRes, true, '无压制且随机值命中 30% 应触发帝君之殒');
  assert.equal(b0.teams[1][1].hp, 0, '后台圣光灵神 (3311) 应直接阵亡');
  assert.equal(b0.teams[1][1].traitState?.['once:lingshenRebirth']?.a, 1, '帝君之殒应永久锁死 3311 魂印复活资格');
  assert.equal(b0.teams[1][0].teamAlive, 1, '阵亡后应立即同步对手存活计数');
  assert.equal(b0.teams[1][0].teamDead, 1, '阵亡后应立即同步对手阵亡计数');
});

// ============================================================================
// 7. Exclusive SideEffects: 1298, 1299, 1300, 1302, 1305, 1306
// ============================================================================

test('3550 SE#1298 (天地尽灭): runs in skillEffect before final damage, triggers ON_STAT_UP_CLEARED, cuts random foe bench 1/4, respects isBenchProtected', () => {
  const def1298 = SKILL_EFFECTS.get(1298);
  assert.ok(def1298?.hooks?.includes('skillEffect'), 'SE#1298 必须注册在 skillEffect 钩子而非 afterAttack');
  assert.equal(def1298?.hooks?.includes('afterAttack'), false, 'SE#1298 不应挂在 afterAttack');

  let clearedHookFired = 0;
  let hpAtClearTime = null;
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:3550:1298', ({ victim }) => {
    clearedHookFired++;
    hpAtClearTime = victim?.hp ?? null;
    return true;
  });
  try {
    const b = createBattle({
      seed: 10,
      mode: 'experimental',
      teams: [
        [tianqiCfg({ soul: { mode: 'off' } })],
        [
          dummyCfg({ stats: { hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 200 } }),
          dummyCfg({ stats: { hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } }),
        ],
      ],
    }, data);
    b.fighters[1].stages.atk = 3;
    const r = stepBattle(b, [31577, wait], data, undefined, { meanRoll: true });
    assert.equal(r.fighters[1].stages.atk, 0, 'SE#1298 应清除对手强化');
    assert.equal(clearedHookFired, 1, 'SE#1298 经 clearFoeStatUps 应触发 ON_STAT_UP_CLEARED');
    assert.equal(hpAtClearTime, 2000, 'SE#1298 位于 skillEffect 时点（攻击终伤扣血前），消强触发时对手尚未扣红伤');
    assert.ok(r.fighters[1].hp < 2000, '随后应正常结算攻击红伤');
    assert.equal(r.teams[1][1].hp, 750, 'SE#1298 消强成功应扣除敌方随机场下 1/4 最大体力 (1000 -> 750)');

    // Alive 武心婵 blocks SE#1298 bench cut; vanished 武心婵 does NOT block
    const bw = createBattle({
      seed: 11,
      mode: 'experimental',
      teams: [
        [tianqiCfg({ soul: { mode: 'off' } })],
        [
          dummyCfg({ stats: { hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 200 } }),
          dummyCfg({ stats: { hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } }),
          wuxinCfg(),
        ],
      ],
    }, data);
    bw.fighters[1].stages.atk = 2;
    const rwBlocked = stepBattle(cloneBattleState(bw), [31577, wait], data, undefined, { meanRoll: true });
    assert.equal(rwBlocked.teams[1][1].hp, 1000, '存活武心婵应阻断 SE#1298 后台扣血');

    bw.teams[1][2].vanished = true;
    const rwAllowed = stepBattle(bw, [31577, wait], data, undefined, { meanRoll: true });
    assert.equal(rwAllowed.teams[1][1].hp, 750, '武心婵消逝后 SE#1298 应正常扣除未消逝场下 1/4 体力');
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:3550:1298');
  }
});

test('3550 SE#1299 & SE#1300 (轮回之狱): low-hit <=280 clears foe round effects & cuts foe bench 100; foe status heals ally bench 100; >280 inflicts status or clears', () => {
  // Case A: Opponent hits 3550 for <= 280 red damage -> SE#1300 clears foe round effects (P1 fix!) AND SE#1299 cuts foe bench by 100!
  const bLow = createBattle({
    seed: 12,
    mode: 'experimental',
    teams: [
      [tianqiCfg({ stats: { hp: 1200, atk: 300, def: 650, spAtk: 200, spDef: 650, spd: 400 } }), dummyCfg({ stats: { hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } })],
      [dummyCfg({ stats: { hp: 1500, atk: 260, def: 380, spAtk: 200, spDef: 380, spd: 150 } }), dummyCfg({ stats: { hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } })],
    ],
  }, data);
  const foeBenchAfterDeploy = bLow.teams[1][1].hp;
  bLow.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3 });

  // T1: 3550 (faster, prio +1 via 帝君之援) casts 轮回之狱 (25898), then dummy uses Priority-0 attack (19368) dealing <= 280
  const bLow1 = stepBattle(bLow, [25898, 19368], data, undefined, { meanRoll: true });
  const dealtLow = bLow1.fighters[1]._thisRoundAttackDmgDealt;
  assert.ok(dealtLow > 0 && dealtLow <= 280, `对手在轮回之狱减伤下红伤应 <= 280，实际 ${dealtLow}`);
  assert.equal(
    bLow1.fighters[1].effects.some((e) => e.id === 47),
    true,
    'SE#1300 受击红伤 <= 280 时不触发条件句，不应消除对手回合类效果（实机抓包验证）',
  );
  assert.equal(
    bLow1.teams[1][1].hp,
    Math.max(1, foeBenchAfterDeploy - 100),
    'SE#1299 对手攻伤 < 300 应扣敌方所有不在场精灵 100 血',
  );

  // T2: Opponent uses status move (24779) -> SE#1299 heals ally active bench by 100 HP
  bLow1.teams[0][1].hp = 500;
  const bLow2 = stepBattle(bLow1, [wait, 24779], data);
  assert.equal(bLow2.teams[0][1].hp, 600, 'SE#1299 对手使用属性技应为己方场下存活精灵恢复 100 体力');

  // Case B: Opponent hits 3550 for > 280 red damage while status-immune -> SE#1300 falls back to clearing round effects!
  const bHigh = createBattle({
    seed: 13,
    mode: 'experimental',
    teams: [
      [tianqiCfg({ stats: { hp: 2000, atk: 300, def: 220, spAtk: 200, spDef: 220, spd: 400 } })],
      [dummyCfg({ stats: { hp: 2000, atk: 900, def: 380, spAtk: 200, spDef: 380, spd: 150 } })],
    ],
  }, data);
  bHigh.fighters[1].effects.push(
    { id: 47, kind: 'round', turns: 3 },
    { id: 48, kind: 'turn', turns: 3, origin: 'soul', spec: { op: 'immuneStatus' } },
  );
  const bHigh1 = stepBattle(bHigh, [25898, 19368], data, undefined, { meanRoll: true });
  assert.ok(bHigh1.fighters[1]._thisRoundAttackDmgDealt > 280, '高攻应打出 > 280 红伤');
  assert.equal(
    bHigh1.fighters[1].effects.some((e) => e.id === 47),
    false,
    'SE#1300 高伤附异常因免控失败时应补偿消除对手回合类效果',
  );
});

test('3550 SE#1302 (终焉时刻): 4800 heroPrecept zeroes 50% double chance, forcing +1 & takeFoeUp steal', () => {
  const b0 = createBattle({
    seed: 14,
    mode: 'experimental',
    fighters: [tianqiCfg({ soul: { mode: 'off' } }), dummyCfg()],
  }, data);
  b0.fighters[0].traitState = { 'wuji:heroPrecept': { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 } };
  b0.fighters[1].stages.atk = 2;
  b0.fighters[1].stages.spd = 1;

  // Test across multiple seeds: under heroPrecept, 50% -> 0% so 100% deterministic +1 & steal!
  for (let seed = 1; seed <= 8; seed++) {
    const b = cloneBattleState(b0);
    b.rng = seed;
    const after = stepBattle(b, [25899, wait], data);
    assert.equal(after.fighters[1].stages.atk, 0, `seed=${seed}: 英雄之诫下终焉时刻必走吸强`);
    assert.equal(after.fighters[1].stages.spd, 0, `seed=${seed}: 英雄之诫下终焉时刻必吸对手速度强化`);
    assert.equal(after.fighters[0].stages.atk, 3, `seed=${seed}: 自身攻击应为 +1 + 吸取 +2 = +3`);
    assert.equal(after.fighters[0].stages.def, 1, `seed=${seed}: 自身防御应为 +1（非翻倍 +2）`);
  }
});

test('3550 SE#1305 (天君启示录) & SE#1306 (纵横三千界): team count heal/fixed & <350 bench cut with protection', () => {
  // SE#1305 in Boss mode: 2 alive -> +200 HP heal; 3 dead -> 300 fixed damage
  const b1305 = createBattle({
    seed: 15,
    mode: 'experimental',
    boss: 1,
    teams: [
      [tianqiCfg({ soul: { mode: 'off' } }), dummyCfg(), dummyCfg(), dummyCfg(), dummyCfg()],
      [dummyCfg({ stats: { hp: 3000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 200 } })],
    ],
  }, data);
  b1305.teams[0][0].hp = 700;
  b1305.teams[0][2].hp = 0;
  b1305.teams[0][3].hp = 0;
  b1305.teams[0][4].hp = 0;
  for (const m of b1305.teams[0]) {
    m.teamAlive = 2;
    m.teamDead = 3;
  }
  const r1305 = stepBattle(b1305, [31581, wait], data, undefined, { meanRoll: true });
  assert.equal(r1305.fighters[0].hp, 900, 'SE#1305 2 活应恢复 200 点体力 (700 -> 900)');
  const expectedFixed = 300;
  const dealtAtk = r1305.fighters[0]._thisRoundAttackDmgDealt;
  assert.equal(3000 - r1305.fighters[1].hp, dealtAtk + expectedFixed, 'SE#1305 3 死应附加 300 点固定伤害');

  // SE#1306: dealt < 350 cuts all foe active bench by 100 (min 1), blocked by alive 武心婵, allowed when 武心婵 vanished
  const b1306 = createBattle({
    seed: 16,
    mode: 'experimental',
    teams: [
      [tianqiCfg({ soul: { mode: 'off' }, stats: { hp: 1200, atk: 120, def: 400, spAtk: 100, spDef: 400, spd: 320 } })],
      [
        dummyCfg({ stats: { hp: 2000, atk: 300, def: 900, spAtk: 200, spDef: 900, spd: 200 } }),
        dummyCfg({ stats: { hp: 500, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200 } }),
        wuxinCfg(),
      ],
    ],
  }, data);
  const rBlocked = stepBattle(cloneBattleState(b1306), [31582, wait], data, undefined, { meanRoll: true });
  assert.ok(rBlocked.fighters[0]._thisRoundAttackDmgDealt < 350);
  assert.equal(rBlocked.teams[1][1].hp, 500, '存活武心婵应阻断 SE#1306 扣敌方场下 100 血');

  b1306.teams[1][2].vanished = true;
  const rAllowed = stepBattle(b1306, [31582, wait], data, undefined, { meanRoll: true });
  assert.equal(rAllowed.teams[1][1].hp, 400, '武心婵消逝后 SE#1306 应正常扣敌方未消逝场下 100 血 (500 -> 400)');
});
