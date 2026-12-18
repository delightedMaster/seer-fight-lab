/**
 * Unit tests for #4186 镇世·乔特鲁德 (effectIcon:2028) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import {
  createBattle,
  stepBattle,
  cloneBattleState,
  canUseMoveSlot,
} from '../../engine.mjs';
import { engineStatusFromClient } from '../../statuses.mjs';
import {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  queryRuleAny,
  runRuleHooks,
  listRules,
  STAY_STATE_KEYS,
} from '../../kernel/index.mjs';
import {
  isDragonType,
  qiaoUnionEntryShield,
  qiaoUnionDeadOrDragon,
  qiaoExtraDragonAliveCount,
  qiao2028FlushPendingPink,
} from '../../spirits/4186-qiaotelude.mjs';

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

const QIAO_MOVES = [38148, 38147, 29188, 29187, 37295];
const CHENFU_ID = engineStatusFromClient(31); // 28
const PIBEI_ID = engineStatusFromClient(7);   // 6

function mkQiao(overrides = {}) {
  return {
    monsterId: 4186,
    soul: { mode: 'model', id: 'effectIcon:2028' },
    moveIds: QIAO_MOVES,
    stats: { hp: 1200, atk: 200, def: 320, spAtk: 560, spDef: 320, spd: 420 },
    ...overrides,
  };
}

function mkDummy(overrides = {}) {
  return {
    monsterId: 4766,
    soul: { mode: 'off' },
    moveIds: [37909, 29045, 29046, 37910],
    stats: { hp: 2000, atk: 420, def: 260, spAtk: 420, spDef: 260, spd: 200 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// S2 / S3: isDragonType 动态双属性表修复 + 登场护盾 / 增伤计数 + 消逝门控
// ---------------------------------------------------------------------------
test('4186 S2/S3: isDragonType 精确覆盖全部 15 个龙系单/双属性并排除 11 个原误收非龙系', () => {
  const realDragons = [15, 26, 28, 32, 39, 40, 43, 55, 63, 67, 70, 73, 83, 106, 120];
  const wrongOldIds = [46, 51, 56, 62, 74, 86, 94, 102, 111, 118, 127];

  for (const id of realDragons) {
    assert.equal(isDragonType(id, data.types), true, `龙系属性 ${id} 经 data.types 应返回 true`);
    assert.equal(isDragonType(id, null), true, `龙系属性 ${id} 兜底表应返回 true`);
  }
  for (const id of wrongOldIds) {
    assert.equal(isDragonType(id, data.types), false, `非龙系属性 ${id} 经 data.types 应返回 false`);
    assert.equal(isDragonType(id, null), false, `非龙系属性 ${id} 兜底表应返回 false`);
  }
});

test('4186 S2/S3: 6v6 阵容登场护盾与增伤正确计入阵亡双属性龙系队友及未消逝衍生龙', () => {
  const qiao = mkQiao();
  // 含 2 只双属性龙系队友（水龙 26、混沌龙 106）与 3 只非龙系队友
  const mWaterDragon = { monsterId: 4186, type: 26, hp: 0, maxHp: 1000, vanished: false };
  const mChaosDragon = { monsterId: 4186, type: 106, hp: 1000, maxHp: 1000, vanished: false };
  const mNonDragonAlive = { monsterId: 4766, type: 46, hp: 1000, maxHp: 1000, vanished: false };
  const mNonDragonDead = { monsterId: 4766, type: 51, hp: 0, maxHp: 1000, vanished: false };
  const mVanishedDragon = { monsterId: 4186, type: 120, hp: 0, maxHp: 1000, vanished: true };
  const selfObj = { monsterId: 4186, type: 15, hp: 1200, maxHp: 1200, vanished: false, traitState: {} };
  const fakeState = {
    data,
    fighters: [selfObj, mNonDragonAlive],
    teams: [[selfObj, mWaterDragon, mChaosDragon, mNonDragonAlive, mNonDragonDead, mVanishedDragon], [mNonDragonAlive]],
    sideState: [{ jinzuAlive: true, xuanyuanAlive: true, jinzuVanished: false, xuanyuanVanished: false }, {}],
  };

  // 存活或龙系：2 衍生龙 + self(活+龙) + 水龙(死+龙) + 混沌龙(活+龙) + 非龙活(活) = 6 -> 600 护盾
  // （非龙死不计，已消逝次元龙不计）
  assert.equal(qiaoUnionEntryShield(selfObj, fakeState, 0, data), 600);
  // 阵亡或龙系：2 衍生龙 + self(龙) + 水龙(死+龙) + 混沌龙(龙) + 非龙死(死) = 6 -> +60% 增伤
  // （非龙活不计，已消逝次元龙不计）
  assert.equal(qiaoUnionDeadOrDragon(selfObj, fakeState, 0, data), 6);
  assert.equal(qiaoExtraDragonAliveCount(fakeState, 0), 2);

  // 消逝金祖之龍后，两项计数各减 1
  fakeState.sideState[0].jinzuAlive = false;
  fakeState.sideState[0].jinzuVanished = true;
  assert.equal(qiaoUnionEntryShield(selfObj, fakeState, 0, data), 500);
  assert.equal(qiaoUnionDeadOrDragon(selfObj, fakeState, 0, data), 5);
  assert.equal(qiaoExtraDragonAliveCount(fakeState, 0), 1);

  // 实战 6v1 首发开局：6 存活 + 2 衍生龙 = 800 护盾
  const b0 = createBattle({
    seed: 41861,
    mode: 'experimental',
    teams: [[qiao, mkDummy(), mkDummy(), mkDummy(), mkDummy(), mkDummy()], [mkDummy()]],
  }, data);
  assert.equal(b0.fighters[0].shield, 800, '满编 6 存活 + 2 衍生龙登场应获 800 护盾');
  assert.equal(b0.fighters[0].traitState?.['qiao:jinzu']?.a, 1);
  assert.equal(b0.fighters[0].traitState?.['qiao:xuanyuan']?.a, 1);
  assert.deepEqual(cloneBattleState(b0), structuredClone(b0), '状态必须满足 clone 等价');
});

// ---------------------------------------------------------------------------
// S5 / S6: 未受异常被攻击时即时 20% 粉 + 吸全技 1 PP + 归 0 封攻延至下回合 + 与 S4 互斥
// ---------------------------------------------------------------------------
test('4186 S5/S6: 未受异常被攻击即时结算 20% 粉并吸 PP，归 0 封攻延至下回合生效（T223405 T32->T33）', () => {
  const qiao = mkQiao({
    stats: { hp: 1000, atk: 200, def: 500, spAtk: 400, spDef: 500, spd: 150 },
  });
  const foe = mkDummy({
    stats: { hp: 2000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 400 },
  });
  const b0 = createBattle({ seed: 41862, mode: 'experimental', fighters: [qiao, foe] }, data);
  // 设对手 1 个技能剩余 1 PP，其余保留充足 PP，且设 35% 粉抗
  b0.fighters[1].resistance = { percentPct: 35, fixedPct: 35 };
  b0.fighters[1].moves[3].pp = 5; // 37910 必中物理攻击（无异常附加）
  b0.fighters[1].moves[1].pp = 1; // 将因本次吸取归 0

  const foeHpBefore = b0.fighters[1].hp;
  const qiaoShieldBefore = b0.fighters[0].shield;
  const b1 = stepBattle(b0, [wait, 37910], data);

  // 1) T1 对手攻击未被当回合自身归 0 拦截（正常打出伤害消耗乔特鲁德护盾或血量）
  assert.ok(
    b1.fighters[0].shield < qiaoShieldBefore || b1.fighters[0].hp < 1000,
    'T1 对手攻击本身不应被刚吸归 0 挂载的封攻拦截',
  );
  // 2) T1 20% 最大体力粉伤即时触发（1000 * 20% = 200，经 35% 粉抗为 130）
  assert.equal(b1.fighters[1].hp, foeHpBefore - 130, '未受异常被攻击应造成 20% 最大体力粉伤（吃 35% 粉抗）');
  // 3) 对手全技能均被吸 1 PP（slot 3 另含自然扣 1 PP -> 3；slot 1 归 0）
  assert.equal(b1.fighters[1].moves[1].pp, 0, '对手 1 PP 技能应被吸至 0 PP');
  // 4) 归 0 挂出的 blockAttack 在 T1 回合末未被清零，延续至 T2
  assert.ok(
    b1.fighters[1].effects.some((e) => e.id === 2028 && e.spec?.op === 'blockAttack' && e.turns === 1),
    '归 0 封攻应在 T1 结束后保留 1 回合延续至 T2',
  );

  // 5) T2 对手再次出攻击技 37910 -> 必须被封攻判定无效
  const qiaoHpT2 = b1.fighters[0].hp;
  const qiaoShieldT2 = b1.fighters[0].shield;
  const b2 = stepBattle(b1, [wait, 37910], data);
  assert.equal(b2.fighters[0].hp, qiaoHpT2, 'T2 对手攻击技应被封攻拦截，不造成伤害');
  assert.equal(b2.fighters[0].shield, qiaoShieldT2, 'T2 对手攻击技应被封攻拦截，不消耗护盾');
  assert.equal(
    b2.fighters[1].effects.some((e) => e.id === 2028 && e.spec?.op === 'blockAttack'),
    false,
    'T2 回合末封攻应自然到期结束',
  );
});

test('4186 S4/S6: 受异常回合末回复 20% 最大体力 + 吸全技 1 PP 并于下回合封攻', () => {
  const qiao = mkQiao({
    stats: { hp: 1000, atk: 200, def: 320, spAtk: 400, spDef: 320, spd: 400 },
  });
  const foe = mkDummy({
    stats: { hp: 2000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200 },
  });
  const b0 = createBattle({ seed: 41863, mode: 'experimental', fighters: [qiao, foe] }, data);
  b0.fighters[0].hp = 600;
  b0.fighters[1].moves[1].pp = 1;
  // 本回合对手使用带异常或手动标记本回合曾受异常尝试，且未触发 S5 粉伤（对手吃 HP 药避免回复 PP）
  b0.fighters[0]._statusAttemptedThisRound = true;
  const b1 = stepBattle(b0, [wait, { type: 'item', item: 'hp' }], data);

  assert.equal(b1.fighters[0].hp, 800, '受异常回合末应恢复 20% 最大体力（600 -> 800）');
  assert.equal(b1.fighters[1].moves[1].pp, 0, '回合末应吸取对手所有技能 1 PP');
  assert.ok(
    b1.fighters[1].effects.some((e) => e.id === 2028 && e.spec?.op === 'blockAttack' && !e.delay && e.turns === 1),
    'unbeatenEnd 吸归 0 应挂无延迟 1 回合封攻，直接覆盖下回合',
  );

  // 下回合对手攻击技被拦截
  const qiaoHpT2 = b1.fighters[0].hp;
  const qiaoShieldT2 = b1.fighters[0].shield;
  const b2 = stepBattle(b1, [wait, 37910], data);
  assert.equal(b2.fighters[0].hp, qiaoHpT2);
  assert.equal(b2.fighters[0].shield, qiaoShieldT2);
});

// ---------------------------------------------------------------------------
// S7-1 / S8-1: BLOCKS_STATUS_GLOBAL 金祖防臣服 / 玄源防疲惫 + 1 回合全免异常
// ---------------------------------------------------------------------------
test('4186 S7-1/S8-1: 金祖/玄源全局拦截臣服(28)/疲惫(6)并授予全异常免疫，阵亡后仅保乔特鲁德，消逝后失效', () => {
  const b0 = createBattle({
    seed: 41864,
    mode: 'experimental',
    teams: [[mkDummy(), mkQiao()], [mkDummy()]],
  }, data);
  const mate = b0.fighters[0]; // 队友在场（无魂印），4186 在场下
  const qiao = b0.teams[0][1];

  // 1) 金祖存活：队友受臣服实时拦截并获 1 回合 immuneStatus（非仅 immuneControl）
  assert.equal(
    queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: mate, id: CHENFU_ID, battle: b0 }),
    true,
    '金祖存活时队友应免疫臣服',
  );
  assert.ok(
    mate.effects.some((e) => e.spec?.op === 'immuneStatus' && e.turns === 1),
    '触发金祖拦截后应挂载完整 immuneStatus（覆及弱化类异常）',
  );

  // 2) 玄源存活：队友受疲惫实时拦截
  mate.effects = [];
  assert.equal(
    queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: mate, id: PIBEI_ID, battle: b0 }),
    true,
    '玄源存活时队友应免疫疲惫',
  );

  // 3) 金祖阵亡（未消逝）：队友不再受保护，但 4186 本人仍受保护
  b0.sideState[0].jinzuAlive = false;
  qiao.traitState['qiao:jinzu'].a = 0;
  mate.effects = [];
  assert.equal(
    queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: mate, id: CHENFU_ID, battle: b0 }),
    false,
    '金祖阵亡后队友不再免疫臣服',
  );
  assert.equal(
    queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: qiao, id: CHENFU_ID, battle: b0 }),
    true,
    '金祖阵亡未消逝时乔特鲁德本人仍免疫臣服',
  );

  // 4) 金祖消逝后：乔特鲁德也不再免疫臣服
  b0.sideState[0].jinzuVanished = true;
  qiao.traitState['qiao:jinzu'].v = 1;
  assert.equal(
    queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: qiao, id: CHENFU_ID, battle: b0 }),
    false,
    '金祖消逝后乔特鲁德不再免疫臣服',
  );
});

// ---------------------------------------------------------------------------
// S7-2: NON_RED_SOUL_SURVIVE + 金祖牺牲保留 20% 血 + 20% 非真伤减免（受消逝门控）
// ---------------------------------------------------------------------------
test('4186 S7-2: 金祖牺牲保 20% 血，阵亡后 20% 非真伤减免在消逝后失效', () => {
  const b0 = createBattle({
    seed: 41865,
    mode: 'experimental',
    fighters: [
      mkQiao({ stats: { hp: 1000, atk: 200, def: 100, spAtk: 400, spDef: 100, spd: 200 } }),
      mkDummy({ stats: { hp: 2000, atk: 1800, def: 200, spAtk: 400, spDef: 200, spd: 400 } }),
    ],
  }, data);
  const qiao = b0.fighters[0];

  // RuleCenter 注册检查
  assert.ok(listRules(RULE_CHANNELS.NON_RED_SOUL_SURVIVE).includes('spirit:4186:rule:nonRedSoulSurvive'));
  assert.equal(
    queryRuleAny(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, { fighter: qiao, amount: 1000, hpBefore: 1000, state: b0 }),
    true,
    '金祖存活且非红伤致死时应允许进入 surviveLethal',
  );

  // 清护盾、压低血量，承受远大于登场护盾(300)的致命攻击 -> 金祖牺牲保留 200 (20%) 体力
  qiao.shield = 0;
  qiao.hp = 400;
  const b1 = stepBattle(b0, [wait, 37910], data);
  assert.equal(b1.fighters[0].hp, 200, '金祖牺牲应保留 20%（200 点）体力');
  assert.equal(b1.fighters[0].traitState['qiao:jinzu'].a, 0, '金祖应标记为阵亡');
  assert.equal(b1.sideState[0].jinzuAlive, false);

  // 阵亡后再次查询 NON_RED_SOUL_SURVIVE 应为 false
  assert.equal(
    queryRuleAny(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, { fighter: b1.fighters[0], amount: 500, hpBefore: 200, state: b1 }),
    false,
  );

  // 使用同一套非真伤伤害对比：未消逝 ×0.8，消逝后 ×1.0
  b1.fighters[0].hp = 1000;
  b1.fighters[0].shield = 0;
  b1.fighters[1].stats.atk = 300;
  const snapAlive = cloneBattleState(b1);
  const snapVanished = cloneBattleState(b1);
  snapVanished.fighters[0].traitState['qiao:jinzu'].v = 1;
  snapVanished.sideState[0].jinzuVanished = true;

  const afterNotVanished = stepBattle(snapAlive, [wait, 37910], data);
  const afterVanished = stepBattle(snapVanished, [wait, 37910], data);
  const dmgNotVanished = 1000 - afterNotVanished.fighters[0].hp;
  const dmgVanished = 1000 - afterVanished.fighters[0].hp;
  assert.ok(
    dmgNotVanished > 0 && dmgVanished > dmgNotVanished,
    `金祖未消逝受击伤害(${dmgNotVanished})应小于消逝后(${dmgVanished})`,
  );
});

// ---------------------------------------------------------------------------
// S8-2: ON_DAMAGE_EXECUTE_CHECK 玄源之㡣非致死斩杀 + 体力上限 +20%（不回血）
// ---------------------------------------------------------------------------
test('4186 S8-2: 玄源之㡣在非致死伤害打入 20% 斩杀线时消耗对手全部体力并仅提升 20% 体力上限（不回血）', () => {
  const b0 = createBattle({
    seed: 41866,
    mode: 'experimental',
    fighters: [
      mkQiao({ stats: { hp: 1024, atk: 200, def: 320, spAtk: 400, spDef: 320, spd: 400 } }),
      mkDummy({ stats: { hp: 1121, atk: 200, def: 320, spAtk: 200, spDef: 320, spd: 200 } }),
    ],
  }, data);
  const qiao = b0.fighters[0];
  const foe = b0.fighters[1];
  foe.hp = 202; // < floor(1024 * 0.2) = 204

  const executed = runRuleHooks(RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK, {
    state: b0,
    attacker: qiao,
    victim: foe,
    dealtAmt: 100,
    fs: b0.fighters,
    log: () => {},
    tryImmediateRebirth: () => {},
  });
  assert.equal(executed, true, 'ON_DAMAGE_EXECUTE_CHECK 应触发玄源牺牲斩杀');
  assert.equal(foe.hp, 0, '对手体力应被直接消耗至 0');
  assert.equal(qiao.maxHp, 1228, '体力上限应提升 20%（1024 + 204 = 1228）');
  assert.equal(qiao.hp, 1024, '当前体力保持 1024 不回血');
  assert.equal(qiao.traitState['qiao:xuanyuan'].a, 0);
  assert.equal(b0.sideState[0].xuanyuanAlive, false);
});

// ---------------------------------------------------------------------------
// M1-4 / M11-4: SE#840 经标准百分比伤害（吃 35% 粉抗/护罩/免粉）与治疗管线（吃减疗）结算
// ---------------------------------------------------------------------------
test('4186 M1-4/M11-4 (SE#840): 击败后对手下只登场走标准百分比伤（吃粉抗/护罩/免粉）与减疗管线', () => {
  const qiao = mkQiao({ stats: { hp: 1200, atk: 200, def: 320, spAtk: 800, spDef: 320, spd: 500 } });
  const foe1 = mkDummy({ stats: { hp: 50, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100 } });
  const foe2 = mkDummy({ stats: { hp: 1000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 200 } });

  const b0 = createBattle({
    seed: 41867,
    mode: 'experimental',
    teams: [[qiao], [foe1, foe2]],
  }, data);
  b0.fighters[0].hp = 700;
  // 给对手次发挂 35% 粉抗 + 100 护罩
  b0.teams[1][1].resistance = { percentPct: 35, fixedPct: 35 };
  b0.teams[1][1].barrier = 100;

  // T1: 4186 第五 37295 (SE#840 [2]) 击杀 foe1 -> 登记 qiaoEntryDrainFrac = 2
  const b1 = stepBattle(b0, [37295, wait], data);
  assert.equal(b1.teams[1][0].hp, 0);
  assert.equal(b1.sideState[1].qiaoEntryDrainFrac, 2, 'SE#840 应登记 qiaoEntryDrainFrac = 2');

  // 给 4186 挂 50% 减疗测试治疗管线
  b1.fighters[0].effects.push({
    id: 2116, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe',
    spec: { op: 'healReduce', pct: 50 },
  });
  const qiaoHpPreSwitch = b1.fighters[0].hp;

  // T2: 对手换上 foe2 -> 触发 ON_FIGHTER_ENTER：
  // 标称 500 -> 35% 粉抗折算 325 -> 100 护罩吸收 -> 实际扣血 225 (1000 -> 775)
  // 4186 标称回 500 -> 50% 减疗折算 250
  const b2 = stepBattle(b1, [wait, { type: 'switch', slot: 1 }], data);
  assert.equal(b2.fighters[1].barrier, 0, '护罩应先吸收 100 点百分比伤害');
  assert.equal(b2.fighters[1].hp, 775, '35% 粉抗(325) + 100 护罩后应扣 225 点体力而非原始 500');
  assert.equal(b2.fighters[0].hp, Math.min(1200, qiaoHpPreSwitch + 250), '回血应遵守 50% 减疗（+250）');
  assert.equal(b2.sideState[1].qiaoEntryDrainFrac, 0, '遗产吸取应被一次性消费');
});

test('4186 M1-4 (SE#840): 对手下只免疫百分比伤害（IMMUNE_PINK）时 0 扣血', () => {
  const b0 = createBattle({
    seed: 41868,
    mode: 'experimental',
    teams: [[mkQiao()], [mkDummy(), mkDummy({ stats: { hp: 1000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 200 } })]],
  }, data);
  b0.sideState[1].qiaoEntryDrainFrac = 2;
  b0.teams[1][1].traitState ??= {};
  b0.teams[1][1].traitState.testImmunePink = true;

  const immKey = 'test:4186:se840:immunePink';
  registerRule(RULE_CHANNELS.IMMUNE_PINK, immKey, ({ fighter, channel }) => fighter?.traitState?.testImmunePink === true && channel === 'percent');
  let b1;
  try {
    b1 = stepBattle(b0, [wait, { type: 'switch', slot: 1 }], data);
  } finally {
    unregisterRule(RULE_CHANNELS.IMMUNE_PINK, immKey);
  }
  assert.equal(b1.fighters[1].hp, 1000, '免粉目标登场被 SE#840 命中时应为 0 扣血');
});

// ---------------------------------------------------------------------------
// M2-1 / M3-1: FREE_PP_SLOT + STAGE_VIEW + SE#2358 / SE#2359 + state.stay 持久化边界
// ---------------------------------------------------------------------------
test('4186 M2-1/M3-1: FREE_PP_SLOT 与 STAGE_VIEW 精准校验金祖/玄源阵亡未消逝，stay 状态随切换清理而双龙持久保留', () => {
  const b0 = createBattle({
    seed: 41869,
    mode: 'experimental',
    teams: [[mkQiao(), mkDummy()], [mkDummy()]],
  }, data);
  const qiao = b0.fighters[0];
  const slotJinlin = qiao.moves.find((s) => s.id === 38148);
  const slotXuanyu = qiao.moves.find((s) => s.id === 38147);
  slotJinlin.pp = 0;
  slotXuanyu.pp = 0;

  // 双龙存活时不可 0 PP 选招
  assert.equal(canUseMoveSlot(qiao, slotJinlin), false, '金祖存活时 38148 0 PP 不可选');
  assert.equal(canUseMoveSlot(qiao, slotXuanyu), false, '玄源存活时 38147 0 PP 不可选');

  // 阵亡且未消逝时可 0 PP 选招
  qiao.traitState['qiao:jinzu'].a = 0;
  qiao.traitState['qiao:xuanyuan'].a = 0;
  assert.equal(canUseMoveSlot(qiao, slotJinlin), true, '金祖阵亡未消逝时 38148 可免 PP 选择');
  assert.equal(canUseMoveSlot(qiao, slotXuanyu), true, '玄源阵亡未消逝时 38147 可免 PP 选择');

  // STAGE_VIEW 校验：玄源阵亡未消逝时玄羽悼唁无视对手强化（含速度）
  const mvXuanyu = data.moves.find((m) => m.ID === 38147);
  const view = { viewer: qiao, target: b0.fighters[1], move: mvXuanyu, state: b0, ignoreFoeUp: false };
  runRuleHooks(RULE_CHANNELS.STAGE_VIEW, view);
  assert.equal(view.ignoreFoeUp, true, '玄源阵亡未消逝时 STAGE_VIEW 应开启 ignoreFoeUp');

  // 消逝后恢复限制
  qiao.traitState['qiao:jinzu'].v = 1;
  qiao.traitState['qiao:xuanyuan'].v = 1;
  assert.equal(canUseMoveSlot(qiao, slotJinlin), false, '金祖消逝后 38148 不可再免 PP 选择');
  assert.equal(canUseMoveSlot(qiao, slotXuanyu), false, '玄源消逝后 38147 不可再免 PP 选择');

  // state.stay 注册校验：在场缓存随切下清理，双龙持久不进 STAY_STATE_KEYS
  assert.ok(STAY_STATE_KEYS.has('qiao:entryShield'));
  assert.ok(STAY_STATE_KEYS.has('qiao:entryOutgoingPct'));
  assert.equal(STAY_STATE_KEYS.has('qiao:jinzu'), false);
  assert.equal(STAY_STATE_KEYS.has('qiao:xuanyuan'), false);

  // 切换下场后验证 qiao:jinzu / qiao:xuanyuan 仍在，entryShield / entryOutgoingPct 已清理
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const benchedQiao = b1.teams[0][0];
  assert.equal(benchedQiao.traitState['qiao:entryShield'], undefined, '离场后 qiao:entryShield 应被自动清理');
  assert.equal(benchedQiao.traitState['qiao:entryOutgoingPct'], undefined, '离场后 qiao:entryOutgoingPct 应被自动清理');
  assert.ok(benchedQiao.traitState['qiao:jinzu'], '离场后 qiao:jinzu 应持久保留');
  assert.ok(benchedQiao.traitState['qiao:xuanyuan'], '离场后 qiao:xuanyuan 应持久保留');
});

// ---------------------------------------------------------------------------
// 专属技能回归：SE#2360 (skillEffect + clearFoeStatUps + breakShield) / SE#2361 / SE#2365 / ON_PRE_ACTION_FLUSH
// ---------------------------------------------------------------------------
test('4186 SE#2360/2361/2365 & ON_PRE_ACTION_FLUSH 回归验证', () => {
  const qiao = mkQiao({
    stats: { hp: 1200, atk: 200, def: 320, spAtk: 520, spDef: 320, spd: 450 },
  });
  const foe = mkDummy({
    stats: { hp: 8000, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 },
  });
  const b0 = createBattle({ seed: 41870, mode: 'experimental', fighters: [qiao, foe] }, data);

  // 1) SE#2360 尊重 BLOCKS_CLEAR_STAT_UP 且消盾时触发 procStatUpClearedAuras / breakShield
  b0.fighters[1].stages.atk = 3;
  let statClearedHook = 0;
  const hookId = 'test:4186:se2360:statCleared';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, hookId, () => { statClearedHook += 1; return true; });
  let b1;
  try {
    b1 = stepBattle(b0, [29187, wait], data);
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, hookId);
  }
  assert.equal(b1.fighters[1].stages.atk, 0, 'SE#2360 应消除对手强化');
  assert.equal(statClearedHook, 1, 'SE#2360 消强应触发 ON_STAT_UP_CLEARED');
  assert.equal(b1.fighters[0].attackDamageImmuneHits, 1, 'SE#2360 消除成功应授予 1 次 attackDamageImmuneHits');

  // 2) SE#2361 (玄羽悼唁 38147): 吸取对手强化并令自身当回合狂暴
  b1.fighters[1].stages.spAtk = 2;
  const b2 = stepBattle(b1, [38147, wait], data);
  assert.equal(b2.fighters[1].stages.spAtk, 0, 'SE#2361 应吸取对手强化');
  assert.equal(b2.fighters[0].stages.spAtk, 2, 'SE#2361 应将强化转移至自身');
  assert.ok(b2.fighters[0].statuses.some((s) => s.id === engineStatusFromClient(14)), 'SE#2361 吸强成功应令自身进入狂暴');

  // 3) SE#2365 (王·龙予狂宴 29187 被封属无效 -> 下 2 次攻击变对手为龙系)
  b2.fighters[0].effects.push({
    id: 478, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target',
    spec: { op: 'blockStatus', chance: 100 },
  });
  const b3 = stepBattle(b2, [29187, wait], data);
  assert.ok(
    b3.fighters[0].effects.some((e) => e.id === 2365 && e.spec?.op === 'nextAttackMakeDragon' && e.spec.left === 2),
    'SE#2365 在技能无效时应授予 2 次攻击变龙效果',
  );

  // 4) 兼容入口 ON_PRE_ACTION_FLUSH / qiao2028FlushPendingPink
  const fSelf = {
    monsterId: 4186, name: '镇世·乔特鲁德', hp: 1000, maxHp: 1000,
    moves: [{ id: 38148, pp: 5, maxPp: 9 }],
    traitState: { 'qiao:pendingPink': { k: 'mark', a: 1, p: 0, l: 0, b: 3, e: 0 } },
  };
  const fFoe = {
    monsterId: 4766, name: 'Foe', hp: 1000, maxHp: 1000,
    moves: [{ id: 19369, pp: 1, maxPp: 5 }],
    effects: [],
  };
  let pinkDmg = 0;
  const flushed = qiao2028FlushPendingPink({
    self: fSelf,
    foe: fFoe,
    state: { boss: 0, round: 3, inBattlePhase: true },
    damage: (_t, amt) => { pinkDmg += amt; return amt; },
    applyPink: (_t, amt) => amt,
    log: () => {},
  });
  assert.equal(flushed, true);
  assert.equal(pinkDmg, 200);
  assert.equal(fFoe.moves[0].pp, 0);
  assert.ok(fFoe.effects.some((e) => e.spec?.op === 'blockAttack' && e.delay === 1 && e.turns === 1));
});
