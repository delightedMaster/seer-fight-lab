/**
 * Unit tests for #4950 帝皇之戎 (effectIcon:2149) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle, canUseMoveSlot, replayObservedTurn } from '../../engine.mjs';
import { applyStatus, STATUS_DEFS } from '../../statuses.mjs';
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  SPEC_OP_PHASES,
  registerRule,
  unregisterRule,
  queryRuleAny,
  runRuleHooks,
  runRegisteredSpecOp,
  unregisterSoulCompiler,
  registerSpiritPlugin,
  emitBattleEvent,
  drainBattleEvents,
  listRules,
} from '../../kernel/index.mjs';
import { SKILL_EFFECTS, applySkillHook } from '../../effects/registry.mjs';
import {
  dihuangzhirong4950,
  dihuangRole,
  hasTao,
  lianzhuLayers,
  gainLianzhu,
  dihuangTaoBenchTarget,
  triggerTaoBenchLianzhu,
  applyStarEmperorBlessings,
  reconcileDihuangRoleStats,
} from '../../spirits/4950-dihuangzhirong.mjs';

registerSpiritPlugin(dihuangzhirong4950, { replace: true });

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

const DH_MOVES = [38566, 29466, 29467, 38568, 38567];
const DUMMY_MOVES = [37909, 29045, 29046, 37910];

function mkDihuang(overrides = {}) {
  return {
    monsterId: 4950,
    soul: { mode: 'model', id: 'effectIcon:2149' },
    moveIds: DH_MOVES,
    stats: { hp: 1200, atk: 600, def: 320, spAtk: 300, spDef: 320, spd: 420 },
    ...overrides,
  };
}

function mkDummy(overrides = {}) {
  return {
    monsterId: 4766,
    soul: { mode: 'off' },
    moveIds: DUMMY_MOVES,
    stats: { hp: 2500, atk: 420, def: 260, spAtk: 420, spDef: 260, spd: 200 },
    ...overrides,
  };
}

function mkStarEmperor(overrides = {}) {
  return {
    monsterId: 3291,
    soul: { mode: 'off' },
    moveIds: [10499, 20530, 10047, 10539],
    stats: { hp: 1200, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 },
    ...overrides,
  };
}

function makeSimpleCtx(self, target, state, extra = {}) {
  const logs = [];
  const ctx = {
    self,
    target,
    foe: target,
    state,
    side: state?.fighters?.indexOf(self) ?? 0,
    random: () => 0.5,
    log: (m) => logs.push(m),
    logs,
    damage: (t, amt, meta = {}) => {
      const loss = Math.min(t.hp, Math.max(0, Math.floor(amt)));
      t.hp -= loss;
      if (state) emitBattleEvent(state, BATTLE_EVENTS.DAMAGE_COMMITTED, { target: t, source: meta.source ?? self, result: { channel: meta.channel ?? 'trueDamage', hpLoss: loss, dealtDamage: amt } });
      return loss;
    },
    applyPink: (_t, amt) => Math.max(0, Math.floor(amt)),
    applyTrue: (_t, amt) => Math.max(0, Math.floor(amt)),
    clearRound: (t) => {
      const before = (t.effects || []).length;
      t.effects = (t.effects || []).filter((e) => e.origin || e.countBased);
      return { cleared: before - t.effects.length, blocked: false };
    },
    grantAttackImmune: (t, opts) => {
      if (opts.turns) t.attackImmuneTurns = Math.max(t.attackImmuneTurns ?? 0, opts.turns);
      if (opts.hits) t.attackImmuneHits = (t.attackImmuneHits ?? 0) + opts.hits;
    },
    heal: (t, amt) => {
      const g = Math.min(t.maxHp - t.hp, Math.max(0, Math.floor(amt)));
      t.hp += g;
      return g;
    },
    blocksStatus: () => false,
    ...extra,
  };
  return ctx;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 2. S1 + S3-2 (Gap Audit fix): Lead vs non-lead role, preserveAffiliated & origin:'soul'
// ---------------------------------------------------------------------------
test('4950 S1/S3-2: 首发钺主(+100攻)/御副登场解非附属异常保留tab-3且挂origin:soul免控; 非首发御主(+100速)', () => {
  const bLead = createBattle({
    seed: 1,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh0 = bLead.fighters[0];
  assert.equal(dihuangRole(dh0), 0, '首发主位应为帝皇之钺(0)');
  assert.equal(dh0.stats.atk, 700, '钺主位攻+100');
  const soulImm = dh0.effects.find((e) => e.id === 48);
  assert.ok(soulImm, '御副位登场应挂载 id:48 免控');
  assert.equal(soulImm.origin, 'soul', 'Gap Audit S3-2: id:48 必须带 origin:"soul" 防止普通断回合误清');
  assert.equal(soulImm.turns, 2);
  const prioFx = dh0.effects.find((e) => e.id === 2149 && e.spec?.op === 'priority');
  assert.equal(prioFx?.spec?.a, 2);

  // 直接验证 onEntry 解除 tab-1 异常并保留 tab-3 附属异常
  const affId = Number(Object.entries(STATUS_DEFS).find(([, d]) => d.tab === 3)?.[0]);
  assert.ok(affId, '应存在 tab-3 附属异常');
  const dhTest = bLead.fighters[0];
  const foeTest = bLead.fighters[1];
  dhTest.statuses = [];
  foeTest.statuses = [];
  applyStatus(dhTest, 5, 2, () => {}, foeTest, true); // 麻痹 (tab 1)
  dhTest.statuses.push({ id: affId, turns: 2 }); // tab 3 附属异常
  const ctx = makeSimpleCtx(dhTest, foeTest, bLead);
  dihuangzhirong4950.timings.onEntry(ctx);
  assert.equal(dhTest.statuses.some((s) => s.id === 5), false, '非附属异常应被解除');
  assert.equal(dhTest.statuses.some((s) => s.id === affId), true, 'Gap Audit S3-2: tab-3 附属异常应保留');

  // 非首发 -> 御主位 (+100 速)
  const bBack = createBattle({
    seed: 2,
    mode: 'experimental',
    teams: [[mkDummy(), mkDihuang({ stats: { hp: 1200, atk: 600, def: 320, spAtk: 300, spDef: 320, spd: 420 } })], [mkDummy()]],
  }, data);
  const dhBack = bBack.teams[0][1];
  assert.equal(dihuangRole(dhBack), 1, '非首发主位应为帝皇之御(1)');
  assert.equal(dhBack.stats.spd, 520, '御主位速+100');
});

// ---------------------------------------------------------------------------
// 3. S2-2 (Gap Audit fix): DAMAGE_COMMITTED mixed damage accumulator -> 11-status pool
// ---------------------------------------------------------------------------
test('4950 S2-2: 副位钺经 DAMAGE_COMMITTED 累计非红伤(粉/真伤)并在回合末按每300伤随机非限制控制', () => {
  const b0 = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [[mkDummy(), mkDihuang()], [mkDummy()]],
  }, data);
  // 切换 4950 上场（御主=1, 钺副非空）
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const dh = b1.fighters[0];
  const foe = b1.fighters[1];
  assert.equal(dihuangRole(dh), 1);

  // 模拟造成 320 点非红伤（如讨 50% 粉伤 / SE#1647 吸血或真伤）
  emitBattleEvent(b1, BATTLE_EVENTS.DAMAGE_COMMITTED, {
    target: foe,
    source: dh,
    result: { channel: 'percent', hpLoss: 180, dealtDamage: 180 },
  });
  emitBattleEvent(b1, BATTLE_EVENTS.DAMAGE_COMMITTED, {
    target: foe,
    source: dh,
    result: { channel: 'trueDamage', hpLoss: 150, dealtDamage: 150 },
  });
  drainBattleEvents(b1, { state: b1, log: () => {}, damage: () => 0, heal: () => 0, data });
  assert.equal(dh.traitState['dihuang:dmgAcc']?.n, 330, 'Gap Audit S2-2: 应累计粉伤+真伤共 330');

  const teCtx = makeSimpleCtx(dh, foe, b1, { random: () => 0.99 }); // 命中 pool 末项（超出原 6 项表）
  const triggered = dihuangzhirong4950.timings.turnEnd(teCtx);
  assert.equal(triggered, true, '累计 >= 300 伤害回合末应触发非限制控制异常');
  assert.equal(dh.traitState['dihuang:dmgAcc']?.n, 30, '触发 1 次后应保留余数 30');
  assert.ok(foe.statuses.length >= 1 && foe.statuses.every((s) => STATUS_DEFS[s.id]?.control && !STATUS_DEFS[s.id]?.restricted));
});

// ---------------------------------------------------------------------------
// 4. S4-1 (Gap Audit fix): subDead gates crit immunity, shield pierce & 讨 infliction
// ---------------------------------------------------------------------------
test('4950 S4-1: 副位非空免暴击/穿盾/挂讨，副位空缺(subDead=1)后三项全部失效', () => {
  const b0 = createBattle({
    seed: 4,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];

  // 副位非空
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, { target: dh, attacker: foe, amount: 200, state: b0, crit: true, log: () => {} }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: dh, defender: foe, state: b0 }), true);

  // 副位阵亡接管 -> subDead = 1
  dh.hp = 10;
  const koCtx = makeSimpleCtx(dh, foe, b0);
  assert.equal(dihuangzhirong4950.timings.onKo(koCtx), true);
  assert.equal(dh.traitState['dihuang:subDead']?.a, 1);
  assert.equal(dh.hp, dh.maxHp, '首次阵亡副位满血接管');
  assert.equal(dihuangRole(dh), 1, '主位应切换为御(1)');

  // 副位空缺后三项全部失效
  assert.equal(queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, { target: dh, attacker: foe, amount: 200, state: b0, crit: true, log: () => {} }), false, '副位空缺后不再免暴击');
  assert.equal(queryRuleAny(RULE_CHANNELS.IGNORE_SHIELD_OUTGOING, { attacker: dh, defender: foe, state: b0 }), false, '副位空缺后不再穿盾');

  const hitCtx = makeSimpleCtx(dh, foe, b0, { hit: true, dealt: 100 });
  dihuangzhirong4950.timings.afterAttack(hitCtx);
  assert.equal(hasTao(foe), false, '副位空缺后不再挂「讨」');
});

// ---------------------------------------------------------------------------
// 5. S4-2: 讨 0-dmg punishment + 连诛 bench target / heal block / bench true dmg
// ---------------------------------------------------------------------------
test('4950 S4-2: 讨0攻伤50%粉伤(首次不误触) & 连诛场下挂层/封回血/场下1/8真伤', () => {
  const b0 = createBattle({
    seed: 5,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy(), mkStarEmperor()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];
  const bench = b0.teams[1][1];

  // 首次 0 伤命中尚未持讨的对手 -> 只挂讨，不误触 50% 粉伤
  const hpBeforeFirst = foe.hp;
  dihuangzhirong4950.timings.afterAttack(makeSimpleCtx(dh, foe, b0, { hit: true, dealt: 0 }));
  assert.equal(hasTao(foe), true, '命中后应挂「讨」');
  assert.equal(foe.hp, hpBeforeFirst, '首次 0 伤命中不得立刻触发 50% 粉伤');

  // 第二次 0 伤命中已持讨对手 -> 触发 50% 百分比伤害
  dihuangzhirong4950.timings.afterAttack(makeSimpleCtx(dh, foe, b0, { hit: true, dealt: 0 }));
  assert.equal(foe.hp, hpBeforeFirst - Math.floor(foe.maxHp * 0.5), '已持讨 0 攻伤应触发 50% 粉伤');

  // ON_BENCH_TARGET_REACTION 场下指向持讨目标 -> 获 1 层连诛
  runRuleHooks(RULE_CHANNELS.ON_BENCH_TARGET_REACTION, { state: b0, targetSide: 1, sourceMonsterId: 3291, log: () => {} });
  assert.equal(lianzhuLayers(bench), 1, '场下瀚宇星皇应因指向讨目标获 1 层连诛');

  // specOps.dihuangTao TURN_END -> 再获 1 层连诛
  runRegisteredSpecOp({ op: 'dihuangTao' }, { state: b0, self: foe, log: () => {} });
  assert.equal(lianzhuLayers(bench), 2, 'specOps.dihuangTao 应再为场下 3291 附加 1 层连诛');

  // 攻击后场下连诛受 1/8 最大体力真伤
  const benchHpBefore = bench.hp;
  dihuangzhirong4950.timings.afterAttack(makeSimpleCtx(dh, foe, b0, { hit: true, dealt: 100 }));
  assert.equal(bench.hp, benchHpBefore - Math.floor(bench.maxHp / 8), '场下连诛持有者应受 1/8 最大体力真伤');

  // 4950 在场时场上连诛持有者封回血
  gainLianzhu(foe, 1);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, { fighter: foe, state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_SKILL_HEAL, { fighter: foe, ctx: { state: b0 } }), true);
});

// ---------------------------------------------------------------------------
// 6. S4-3 (Gap Audit fix): Star Emperor blessing gated by !isSubDead
// ---------------------------------------------------------------------------
test('4950 S4-3: 星皇之佑/星皇之赐翻倍在副位非空生效、副位空缺失效', () => {
  const b0 = createBattle({
    seed: 6,
    mode: 'experimental',
    teams: [[mkDihuang(), mkStarEmperor()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: dh, battle: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: dh, battle: b0 }), true);

  dh.hp = 500;
  dihuangzhirong4950.timings.afterSkill(makeSimpleCtx(dh, b0.fighters[1], b0));
  assert.equal(dh.hp, 500 + Math.floor(dh.maxHp / 8) * 2, '副位非空星皇之赐应翻倍回 1/4 最大体力');

  // 副位空缺后失效
  dh.traitState['dihuang:subDead'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: dh, battle: b0 }), false);
  assert.equal(queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: dh, battle: b0 }), false);
  const hpAfter = dh.hp;
  dihuangzhirong4950.timings.afterSkill(makeSimpleCtx(dh, b0.fighters[1], b0));
  assert.equal(dh.hp, hpAfter, 'Gap Audit S4-3: 副位空缺后不再触发星皇之赐翻倍');
});

// ---------------------------------------------------------------------------
// 7. Exclusive SideEffects: 2580, 2581, 2582, 2583, 2584, 2585, 2586, 2587, 2588, 2589, 1343, 1616
// ---------------------------------------------------------------------------
test('4950 SE#2580 (Gap Audit M4-2): 钺主保留tab-3异常; 御主消强触发ON_STAT_UP_CLEARED并锁切', () => {
  const b0 = createBattle({
    seed: 7,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];
  const affId = Number(Object.entries(STATUS_DEFS).find(([, d]) => d.tab === 3)?.[0]);

  // 钺主：解非附属异常、保留 tab-3、对手 3 回合锁切
  dh.statuses = [{ id: 5, turns: 2 }, { id: affId, turns: 2 }];
  const ctx0 = makeSimpleCtx(dh, foe, b0);
  applySkillHook('skillEffect', [{ id: 2580, args: [3] }], ctx0);
  assert.equal(dh.statuses.some((s) => s.id === 5), false);
  assert.equal(dh.statuses.some((s) => s.id === affId), true, 'SE#2580 必须保留 tab-3 附属异常');
  assert.ok(foe.effects.some((e) => e.id === 2580 && e.turns === 3 && e.spec?.op === 'switchBlock'));

  // 御主：消强走标准 clearFoeStatUps 触发 ON_STAT_UP_CLEARED
  dh.traitState['dihuang:role'] = { k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: 1 };
  foe.stages.atk = 2;
  foe.effects = [];
  let clearedFired = 0;
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4950:2580', () => { clearedFired += 1; return true; });
  try {
    applySkillHook('skillEffect', [{ id: 2580, args: [3] }], makeSimpleCtx(dh, foe, b0));
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, 'test:4950:2580');
  }
  assert.equal(foe.stages.atk, 0);
  assert.equal(clearedFired, 1, 'SE#2580 消强必须经 clearFoeStatUps 触发 ON_STAT_UP_CLEARED');
  assert.ok(foe.effects.some((e) => e.id === 2580 && e.spec?.op === 'switchBlock'));
});

test('4950 SE#2581 / #2582: 技能效果时点切主副位与最优系别(74/78)，0 PP 仍可选 38568', () => {
  const b0 = createBattle({
    seed: 8,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];
  const slot5 = dh.moves.find((s) => s.id === 38568);
  assert.ok(slot5);
  slot5.pp = 0;
  assert.equal(canUseMoveSlot(dh, slot5, b0), true, 'SE#2582: 0 PP 仍可选群辰·万煌戎行');

  // 确认 SE#2581 在 skillEffect 钩子上
  assert.ok(SKILL_EFFECTS.get(2581).hooks.includes('skillEffect'));
  applySkillHook('skillEffect', [{ id: 2581, args: [2, 2] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(dihuangRole(dh), 1);
  assert.deepEqual(dh.effects.find((e) => e.id === 2581 && e.spec?.op === 'bestAltType')?.spec?.types, [74]);
  applySkillHook('skillEffect', [{ id: 2581, args: [2, 2] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(dihuangRole(dh), 0);
  assert.deepEqual(dh.effects.findLast((e) => e.id === 2581 && e.spec?.op === 'bestAltType')?.spec?.types, [78]);
});

test('4950 SE#2587 (Gap Audit M3-3): 消除全部异常(含附属)并挂原生 immobilize 且无 4 回合封顶', () => {
  const b0 = createBattle({
    seed: 9,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];
  const affId = Number(Object.entries(STATUS_DEFS).find(([, d]) => d.tab === 3)?.[0]);
  foe.statuses = [{ id: 5, turns: 2 }, { id: 6, turns: 2 }, { id: affId, turns: 2 }];
  applySkillHook('skillEffect', [{ id: 2587, args: [1, 2] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(foe.statuses.length, 0, 'SE#2587 应消除全部异常（含 tab-3 附属）');
  const imm = foe.effects.find((e) => e.id === 2587 && e.spec?.op === 'immobilize');
  assert.ok(imm, 'Gap Audit M3-3: 必须挂载原生 immobilize 而非普通疲惫');
  assert.equal(imm.turns, 6, '3 种 × 2 回合 = 6 回合（无 4 回合硬封顶）');
});

test('4950 SE#2583 / #2584 / #2585 / #2586 / #2588 / #2589 / #1343 / #1616 & structuredClone 安全', () => {
  const b0 = createBattle({
    seed: 10,
    mode: 'experimental',
    teams: [[mkDihuang()], [mkDummy()]],
  }, data);
  const dh = b0.fighters[0];
  const foe = b0.fighters[1];

  // SE#1343
  foe.effects = [{ id: 47, kind: 'round', turns: 2 }];
  applySkillHook('skillEffect', [{ id: 1343, args: [1] }], makeSimpleCtx(dh, foe, b0));
  assert.ok(dh.effects.some((e) => e.id === 1343 && e.hits === 1 && e.spec?.op === 'convertAttackDamage'));

  // SE#1616
  const out1616 = makeSimpleCtx(dh, foe, b0, { rawFactor: 2 });
  applySkillHook('outgoing', [{ id: 1616, args: [] }], out1616);
  assert.equal(out1616.forceStab, true);

  // SE#2583 (钺主封属 1 -> 讨后 2；御主疲惫 6 -> 讨后瘫痪 17)
  foe.effects = [];
  applySkillHook('skillEffect', [{ id: 2583, args: [] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(foe.effects.find((e) => e.id === 2583)?.turns, 1);
  foe.effects.push({ id: 2149, kind: 'turn', turns: null, bind: 'target', origin: 'soul', spec: { op: 'dihuangTao' } });
  applySkillHook('skillEffect', [{ id: 2583, args: [] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(foe.effects.filter((e) => e.id === 2583).at(-1)?.turns, 2);
  dh.traitState['dihuang:role'].n = 1;
  foe.statuses = [];
  applySkillHook('skillEffect', [{ id: 2583, args: [] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(foe.statuses.some((s) => s.id === 17), true, '御主 + 讨/连诛 -> 瘫痪(17)');

  // SE#2584 (击败后获星皇支援；ON_PRE_SKILL_AURA 不对有魂印 4950 重复回血)
  foe.hp = 0;
  applySkillHook('afterAttack', [{ id: 2584, args: [] }], makeSimpleCtx(dh, foe, b0, { targetHpBefore: 100 }));
  assert.equal(dh.traitState['dihuang:starEmperorJoined']?.a, 1);
  assert.equal(b0.sideState[0].starEmperorJoined, true);
  assert.ok(dh.effects.some((e) => e.id === 48 && e.turns == null && e.origin === 'soul'));
  dh.hp = 500;
  runRuleHooks(RULE_CHANNELS.ON_PRE_SKILL_AURA, { fighter: dh, ctx: makeSimpleCtx(dh, foe, b0), skillHeal: (_c, t, amt) => { t.hp += amt; return amt; } });
  assert.equal(dh.hp, 500, '有魂印 4950 在 ON_PRE_SKILL_AURA 中不得重复回血');

  // SE#2585
  foe.hp = 1000;
  gainLianzhu(foe, 1);
  dh.attackImmuneTurns = 0;
  dh.attackImmuneHits = 0;
  applySkillHook('afterAttack', [{ id: 2585, args: [2, 2, 2] }], makeSimpleCtx(dh, foe, b0));
  assert.equal(dh.attackImmuneTurns, 2);
  assert.equal(dh.attackImmuneHits, 2);

  // SE#2586
  applySkillHook('afterAttack', [{ id: 2586, args: [2, 100] }], makeSimpleCtx(dh, foe, b0));
  assert.ok(dh.effects.some((e) => e.id === 2586 && e.hits === 2 && e.spec?.op === 'ignoreReduce' && e.spec?.pct === 100));

  // SE#2588 (先出手通用增伤 200% -> entries=2 时 175%)
  dh.traitState['dihuang:entries'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2 };
  const out2588 = makeSimpleCtx(dh, foe, b0, { movedFirst: true, outgoingAmpPct: 0, outgoingMul: 1 });
  applySkillHook('outgoing', [{ id: 2588, args: [200, 1, 25, 100] }], out2588);
  assert.ok(out2588.outgoingMul > 1 || out2588.outgoingAmpPct === 175, 'SE#2588 应施加 175% 加算增伤');

  // SE#2589 (御主禁伤 / 钺主吸血)
  const out2589 = makeSimpleCtx(dh, foe, b0);
  applySkillHook('outgoing', [{ id: 2589, args: [] }], out2589);
  assert.equal(out2589.computeLimitZero, true);
  dh.traitState['dihuang:role'].n = 0;
  dh.hp = 400;
  applySkillHook('afterAttack', [{ id: 2589, args: [] }], makeSimpleCtx(dh, foe, b0, { dealt: 300 }));
  assert.equal(dh.hp, 700, '钺主 SE#2589 应 100% 吸血');

  // structuredClone safety
  const cloned = structuredClone(b0);
  assert.equal(cloned.fighters[0].monsterId, 4950);
  assert.equal(cloned.fighters[1].traitState['counter:lianzhu']?.n, 1);
  void applyStarEmperorBlessings;
  void dihuangTaoBenchTarget;
  void triggerTaoBenchLianzhu;
});

test('4950 observed-replay: catches 0-red-damage pink/fixed lethal revive, skips convertAttackDamage, and reconciles 38567 role=0', () => {
  // 1) Non-lead 4950 (starts role=1 帝皇之御, +100 spd) killed by 0-red-damage crit-blocked hit + pink/fixed dmg (377 -> 985)
  const b1 = createBattle({
    teams: [
      [mkDummy(), mkDihuang({ stats: { hp: 985, atk: 512, def: 400, spAtk: 228, spDef: 400, spd: 570 } })],
      [mkDihuang({ stats: { hp: 1005, atk: 512, def: 400, spAtk: 228, spDef: 400, spd: 570 } })],
    ],
    seed: 901,
    mode: 'experimental',
    challenger: 0,
  }, data);
  const dh = b1.teams[0][1];
  b1.active[0] = 1;
  b1.fighters[0] = dh;
  assert.equal(dihuangRole(dh), 1, 'non-lead 4950 starts as role=1 (帝皇之御)');
  const atkBefore = dh.stats.atk;
  const spdBefore = dh.stats.spd;
  dh.hp = 377;

  replayObservedTurn(b1, {
    round: 18,
    skills: [{ side: 1, moveId: 38566, damage: 0, crit: true, targetHpAfter: 985 }],
  }, data);
  assert.equal(dh.traitState['dihuang:subDead']?.a, 1, '0-red-dmg pink/fixed lethal jump 377->985 must trigger subDead=1');
  assert.equal(dihuangRole(dh), 0, 'revive must flip role 1 -> 0 (帝皇之钺)');
  assert.equal(dh.stats.atk, atkBefore + 100, 'revive must shift +100 bonus to atk');
  assert.equal(dh.stats.spd, spdBefore - 100, 'revive must remove +100 bonus from spd');

  // 2) Negative test: SE#1343 convertAttackDamage healing 377->985 on 0-red-dmg hit must NOT false-positive revive
  const b2 = createBattle({
    teams: [
      [mkDummy(), mkDihuang({ stats: { hp: 985, atk: 512, def: 400, spAtk: 228, spDef: 400, spd: 570 } })],
      [mkDihuang({ stats: { hp: 1005, atk: 512, def: 400, spAtk: 228, spDef: 400, spd: 570 } })],
    ],
    seed: 902,
    mode: 'experimental',
    challenger: 0,
  }, data);
  const dh2 = b2.teams[0][1];
  b2.active[0] = 1;
  b2.fighters[0] = dh2;
  dh2.hp = 377;
  dh2.effects.push({ id: 1343, kind: 'turn', turns: null, hits: 1, spec: { op: 'convertAttackDamage' } });
  replayObservedTurn(b2, {
    round: 18,
    skills: [{ side: 1, moveId: 38566, damage: 0, crit: false, targetHpAfter: 985 }],
  }, data);
  assert.notEqual(dh2.traitState['dihuang:subDead']?.a, 1, 'SE#1343 convertAttackDamage must not trigger false revive');
  assert.equal(dihuangRole(dh2), 1, 'role remains 1 when healed by SE#1343');

  // 3) Hard-evidence self-healing: 38567 dealing >0 red damage proves role=0 (SE#2589) even if role was stale=1
  const b3 = createBattle({
    teams: [
      [mkDummy(), mkDihuang({ stats: { hp: 985, atk: 512, def: 400, spAtk: 228, spDef: 400, spd: 570 } })],
      [mkDummy()],
    ],
    seed: 903,
    mode: 'experimental',
    challenger: 0,
  }, data);
  const dh3 = b3.teams[0][1];
  b3.active[0] = 1;
  b3.fighters[0] = dh3;
  const atk3 = dh3.stats.atk;
  const spd3 = dh3.stats.spd;
  assert.equal(dihuangRole(dh3), 1);
  replayObservedTurn(b3, {
    round: 43,
    skills: [{ side: 0, moveId: 38567, damage: 738, targetHpAfter: 262 }],
  }, data);
  assert.equal(dihuangRole(dh3), 0, '38567 dealing >0 damage must self-heal role to 0');
  assert.equal(dh3.stats.atk, atk3 + 100);
  assert.equal(dh3.stats.spd, spd3 - 100);

  // 4) reconcileDihuangRoleStats aligns +100 atk/spd after hydration overwrites traitState
  const prevRec = { k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: 1 };
  const fakeSim = { monsterId: 4950, stats: { atk: 512, spd: 670 }, traitState: { 'dihuang:role': { k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: 0 } } };
  assert.equal(reconcileDihuangRoleStats(fakeSim, prevRec), true);
  assert.equal(fakeSim.stats.atk, 612);
  assert.equal(fakeSim.stats.spd, 570);
});
