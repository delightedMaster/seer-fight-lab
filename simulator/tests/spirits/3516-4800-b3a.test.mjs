import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import {
  getSpiritPlugin,
  RULE_CHANNELS,
  queryRuleAny,
  queryRuleSum,
  runRuleHooks,
} from '../../kernel/index.mjs';
import {
  fengxieLayers,
  liuhunGuCount,
  addLaiyinhateSourceShield,
  liuhunGuOnHeal,
} from '../../spirits/3516-laiyinhate.mjs';
import {
  isHeroTempleMember,
  heroGloryLayers,
  wuzhuTurns,
  weiqieTurns,
  grantWeiqie,
  grantWuzhu,
} from '../../spirits/4800-wujishengwu.mjs';
import { hasDili, hasLiangjie } from '../../statuses.mjs';

const data = loadData();
const wait = { type: 'item', item: 'pp' };

const laiCfg = (overrides = {}) => ({
  monsterId: 3516,
  soul: { mode: 'model', id: 'effectIcon:1985' },
  moveIds: [38008, 29102, 25873, 38009, 38010],
  stats: { hp: 1500, atk: 380, def: 560, spAtk: 200, spDef: 600, spd: 400 },
  ...overrides,
});

const wujiCfg = (overrides = {}) => ({
  monsterId: 4800,
  soul: { mode: 'model', id: 'effectIcon:2009' },
  moveIds: [38086, 29149, 29150, 38087, 38088],
  stats: { hp: 1100, atk: 650, def: 380, spAtk: 210, spDef: 380, spd: 460 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 2000, atk: 350, def: 400, spAtk: 200, spDef: 400, spd: 300 },
  ...overrides,
});

const hunyuanCfg = (overrides = {}) => ({
  monsterId: 3788,
  soul: { mode: 'off' },
  moveIds: [32907, 26542, 26543, 32911, 32912],
  stats: { hp: 1200, atk: 500, def: 400, spAtk: 300, spDef: 400, spd: 400 },
  ...overrides,
});

// ============================================================================
// #3516 混沌地王莱茵哈特 (effectIcon:1985)
// ============================================================================

test('3516 plugin registration & 4-source independent shield buckets (cap 400/source, 1600 total)', () => {
  const plugin = getSpiritPlugin(3516);
  assert.ok(plugin, '3516 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:1985');

  // 1) S4-2 无强化战阶末同源上限 400（实机 398 -> 400，非 796）& 400 倍数种蛊
  const b0 = createBattle({
    seed: 11,
    mode: 'experimental',
    fighters: [
      laiCfg({ stats: { hp: 2000, atk: 380, def: 560, spAtk: 200, spDef: 600, spd: 500 } }),
      dummyCfg({ stats: { hp: 1196, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 } }),
    ],
  }, data);
  const b1 = stepBattle(b0, [wait, wait], data);
  assert.equal(b1.fighters[0].shield, 398, '第 1 回合无强化战阶末应获得 floor(1196/3)=398 点护盾');
  assert.equal(liuhunGuCount(b1.fighters[1]), 0, '398 非 400 倍数，不应种下留魂之蛊');

  const b2 = stepBattle(b1, [wait, wait], data);
  assert.equal(b2.fighters[0].shield, 400, '第 2 回合无强化同源补满应封顶至 400（非 796）');
  assert.equal(liuhunGuCount(b2.fighters[1]), 1, '护盾补满至 400 后应种下 1 只留魂之蛊');

  // 2) 四源异源叠加至 1600：turnEndNoUp(400) + se1752(400) + turnStartUp(400) + statUpCleared(400)
  // 第 3 回合点 25873 无间地狱（全+2 + SE#1752 400 盾）-> 当前 800 盾
  const b3 = stepBattle(b2, [25873, wait], data);
  assert.equal(b3.fighters[0].shield, 800, '异源叠加无间地狱 400 盾后应为 800');

  // 第 4 回合有强化回合初 +400 (turnStartUp -> 1200)，重开无间地狱同源刷新不继续累加
  const b4 = stepBattle(b3, [25873, wait], data);
  assert.equal(b4.fighters[0].shield, 1200, '有强化回合初 +400 至 1200，同源重开无间地狱不超 400');

  // 第 5 回合继续有强化不继续叠加，仍稳停 1200
  const b5 = stepBattle(b4, [wait, wait], data);
  assert.equal(b5.fighters[0].shield, 1200, '持续有强化同源 turnStartUp 不无限累加，应稳停 1200');

  // 第 4 源 S2 ON_STAT_UP_CLEARED：被消强获 +1 封邪与 +400 独立护盾 -> 1600
  const logs = [];
  const ctxMock = {
    state: b5,
    log: (m) => logs.push(m),
    addShield: (f, n) => {
      f.shield = (f.shield ?? 0) + n;
      return n;
    },
  };
  runRuleHooks(RULE_CHANNELS.ON_STAT_UP_CLEARED, {
    victim: b5.fighters[0],
    attacker: b5.fighters[1],
    clearedCount: 2,
    ctx: ctxMock,
  });
  assert.equal(fengxieLayers(b5.fighters[0]), 1, '被消强应获得 1 层封邪之嶂');
  assert.equal(b5.fighters[0].shield, 1600, '四路独立源护盾叠加应达上限 1600');

  // 重复同源 statUpCleared 不再突破 400 封顶
  const extraGain = addLaiyinhateSourceShield(b5.fighters[0], 'lai:sh:statUpCleared', 400, 400, ctxMock);
  assert.equal(extraGain, 0, '同源已满 400 时不再额外增加护盾');
  assert.equal(b5.fighters[0].shield, 1600);
});

test('3516 S4-2 drain preserves 35% percent resist (260 dmg) + full 400 nominal heal & 400 shield', () => {
  const b0 = createBattle({
    seed: 22,
    mode: 'experimental',
    fighters: [
      laiCfg({ stats: { hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500 } }),
      dummyCfg({
        stats: { hp: 1200, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 },
        resistance: { fixedPct: 0, percentPct: 35, critPct: 0 },
      }),
    ],
  }, data);
  b0.fighters[0].hp = 1000;
  const b1 = stepBattle(b0, [wait, wait], data);
  assert.equal(1200 - b1.fighters[1].hp, 260, '35% 百抗将 400 粉伤减免为 260');
  assert.equal(b1.fighters[0].hp, 1400, '莱茵哈特无强化回合末回血按标称 400 结算');
  assert.equal(b1.fighters[0].shield, 400, '莱茵哈特无强化回合末获 min(400, 400) = 400 护盾');
});

test('3516 S7-1 留魂之蛊: 1 proc (40 true dmg) per heal, capped at m/round, full-HP triggers, 3516 heal respects healReduce', () => {
  const b0 = createBattle({
    seed: 31,
    mode: 'experimental',
    fighters: [laiCfg(), dummyCfg()],
  }, data);
  const lai = b0.fighters[0];
  const foe = b0.fighters[1];
  b0.round = 3;
  lai.hp = 1000;
  foe.hp = 2000;
  foe.traitState = { 'counter:liuhunGu': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2 } };

  const hurtFn = (f, n) => {
    const d = Math.min(f.hp, n);
    f.hp -= d;
    return d;
  };
  const restoreFn = (f, n) => {
    const g = Math.min(f.maxHp - f.hp, n);
    f.hp += g;
    return g;
  };

  // 1) 满血调用回血 (healed=0, requested=200)：仅触发 1 只扣 40 真伤（而非一次性 80）
  const d1 = liuhunGuOnHeal(b0, foe, 0, hurtFn, restoreFn, { requested: 200 });
  assert.equal(d1, 40, '满血调用回血应触发 1 只留魂之蛊扣除 40 真伤');
  assert.equal(foe.hp, 1960);
  assert.equal(lai.hp, 1040, '莱茵哈特在场时应恢复 40 点体力');

  // 2) 第 2 次回血：给莱茵哈特挂 50% 减疗，检验回血受减疗影响 (40 -> 20)
  lai.effects.push({ id: 761, kind: 'turn', turns: 2, bind: 'self', spec: { op: 'healReduce', pct: 50 } });
  const d2 = liuhunGuOnHeal(b0, foe, 100, hurtFn, restoreFn);
  assert.equal(d2, 40, '第 2 次回血应消耗第 2 只留魂之蛊扣 40 真伤');
  assert.equal(foe.hp, 1920);
  assert.equal(lai.hp, 1060, '50% 减疗下莱茵哈特应仅恢复 20 点体力');

  // 3) 同回合第 3 次回血：已达 m=2 只上限，不再触发
  const d3 = liuhunGuOnHeal(b0, foe, 100, hurtFn, restoreFn);
  assert.equal(d3, 0, '单回合超过 m=2 次上限后不应再触发');
  assert.equal(foe.hp, 1920);
});

test('3516 S6-2 BENCH_SHIELD_SHARE_LAYERS respects bench/self/4000 off-field block', () => {
  const b0 = createBattle({
    seed: 32,
    mode: 'experimental',
    teams: [
      [dummyCfg(), laiCfg()],
      [dummyCfg()],
    ],
  }, data);
  b0.teams[0][1].traitState = { 'counter:fengxie': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3 } };

  const shared = queryRuleSum(RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS, {
    state: b0, target: b0.fighters[0], targetSide: 0, log: () => {},
  });
  assert.equal(shared, 3, '场下 3516 应向在场非 3516 队友共享 3 层封邪之嶂');

  const selfShared = queryRuleSum(RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS, {
    state: b0, target: b0.teams[0][1], targetSide: 0, log: () => {},
  });
  assert.equal(selfShared, 0, '3516 自身不应享受封邪之嶂护盾共享');

  // 场下封锁（对手存在 4000 薇尔诗存活）应阻断共享
  const bBlk = createBattle({
    seed: 33,
    mode: 'experimental',
    teams: [
      [dummyCfg(), laiCfg()],
      [{ monsterId: 4000, soul: { mode: 'model', id: 'effectIcon:2098' }, moveIds: [38420, 29371, 38421, 38422, 38423] }],
    ],
  }, data);
  bBlk.teams[0][1].traitState = { 'counter:fengxie': { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3 } };
  const blocked = queryRuleSum(RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS, {
    state: bBlk, target: bBlk.fighters[0], targetSide: 0, log: () => {},
  });
  assert.equal(blocked, 0, '薇尔诗封场下时应阻断 3516 场下封邪之嶂护盾共享');
});

test('3516 M2-1 SE#1087 binds delayed dragon-might to self (actsOn: foe) in skillEffect', () => {
  const b0 = createBattle({
    seed: 34,
    mode: 'experimental',
    fighters: [
      laiCfg({ stats: { hp: 1500, atk: 380, def: 560, spAtk: 200, spDef: 600, spd: 500 } }),
      dummyCfg({ stats: { hp: 2500, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100 } }),
    ],
  }, data);
  b0.fighters[0].stages.atk = -2;
  // 使用 38009 王·伏尸沓岳 (SE#1087 + SE#2319 + SE#2105)
  const b1 = stepBattle(b0, [38009, wait], data, undefined, { meanRoll: true });
  assert.equal(b1.fighters[0].stages.atk, 2, 'SE#1087 应反转自身攻击弱化 -2 -> +2');
  const selfBlkAtk = b1.fighters[0].effects.find((e) => e.id === 1087 && e.spec?.op === 'blockAttack');
  const selfBlkSts = b1.fighters[0].effects.find((e) => e.id === 1087 && e.spec?.op === 'blockStatus');
  assert.ok(selfBlkAtk && selfBlkAtk.spec?.actsOn === 'foe', 'SE#1087 龙威 blockAttack 应绑定在自身 (actsOn: foe)');
  assert.ok(selfBlkSts && selfBlkSts.spec?.actsOn === 'foe', 'SE#1087 龙威 blockStatus 应绑定在自身 (actsOn: foe)');
  assert.equal(b1.fighters[1].effects.some((e) => e.id === 1087), false, 'SE#1087 不应错误挂在对手身上');

  // 次轮对手出招应被 3516 身上的龙威阻断
  const b2 = stepBattle(b1, [wait, 19366], data, undefined, { meanRoll: true });
  assert.ok(
    b2.events.some((e) => e.text.includes('攻击技能无效') || e.text.includes('技能无效')),
    '次轮对手技能应被绑定在 3516 自身的 SE#1087 龙威拦截',
  );
});

test('3516 SE#1281 (王·昏天灭地) triggers SE#1752 vanish without triggering soul S1, and handles sh===300 boundary', () => {
  const b0 = createBattle({
    seed: 35,
    mode: 'experimental',
    fighters: [
      laiCfg({
        moveIds: [38008, 29102, 25873, 38009, 31529],
        stats: { hp: 1500, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 500 },
      }),
      dummyCfg({ stats: { hp: 3000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 } }),
    ],
  }, data);
  // 设当前有 300 点护盾 + 无间地狱 SE#1752 光环
  b0.fighters[0].hp = 900;
  b0.fighters[0].shield = 300;
  b0.fighters[0].effects.push({
    id: 1752, kind: 'turn', turns: null, bind: 'self', countBased: true,
    spec: { op: 'onShieldBreakDrainPp', drain: 300, ppZero: 2 },
  });
  const b1 = stepBattle(b0, [31529, wait], data, undefined, { meanRoll: true });

  // 1) SE#1281 主动消耗不属于魂印被击破 -> 不应挂载魂印 S1 的下次受攻 -50% (id:1985)
  assert.equal(
    b1.fighters[0].effects.some((e) => e.id === 1985 && e.spec?.op === 'incoming'),
    false,
    'SE#1281 主动耗盾不应触发魂印 S1 破盾减伤',
  );
  // 2) SE#1752 护盾消失反制应被触发（吸取 300 固伤 + 清 2 PP）
  assert.equal(
    b1.fighters[0].effects.some((e) => e.spec?.op === 'onShieldBreakDrainPp'),
    false,
    'SE#1281 耗尽护盾应触发并消费 SE#1752 护盾消失反制',
  );
  const zeroPpCount = b1.fighters[1].moves.filter((m) => m.pp === 0).length;
  assert.equal(zeroPpCount, 2, 'SE#1752 应令对手随机 2 个技能 PP 归零');
});

// ============================================================================
// #4800 无极圣武 (effectIcon:2009)
// ============================================================================

test('4800 plugin registration, FREE_PP_SLOT, STAGE_VIEW, PRIORITY_DELTA & S3 bag-resident 砥砺/亮节/威怯', () => {
  const plugin = getSpiritPlugin(4800);
  assert.ok(plugin, '4800 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:2009');

  // 6v6 含 4 名纯净队友 + 1 名颤栗毒特性队友 -> 英雄之耀 = 4 - 1 = 3 层
  const b0 = createBattle({
    seed: 41,
    mode: 'experimental',
    teams: [
      [
        wujiCfg(),
        dummyCfg(),
        dummyCfg(),
        dummyCfg(),
        dummyCfg(),
        dummyCfg({ characteristic: 'zhanli' }),
      ],
      [dummyCfg()],
    ],
  }, data);

  const wuji = b0.fighters[0];
  const foe = b0.fighters[1];
  assert.equal(heroGloryLayers(wuji), 3, '4 纯净队友 - 1 毒特性队友应得 3 层英雄之耀');
  assert.equal(wuzhuTurns(foe), 3, '无极圣武登场应按英雄之耀层数给对手附加 3 回合武诛');

  // 背包常驻砥砺 -> 双方均触发砥砺并获得 3 回合亮节
  assert.equal(hasDili(wuji), true);
  assert.equal(hasDili(foe), true);
  assert.equal(hasLiangjie(wuji), true);
  assert.equal(hasLiangjie(foe), true);

  // FREE_PP_SLOT：英雄之耀 >= 3 时 29149/29150/38086 免 PP；38088 不免 PP
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: wuji, slot: { id: 38086, pp: 0 }, state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: wuji, slot: { id: 29149, pp: 0 }, state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: wuji, slot: { id: 29150, pp: 0 }, state: b0 }), true);
  assert.equal(queryRuleAny(RULE_CHANNELS.FREE_PP_SLOT, { fighter: wuji, slot: { id: 38088, pp: 0 }, state: b0 }), false);

  // PRIORITY_DELTA：对手持有武诛面对 4800 时先制 -2
  const delta = queryRuleSum(RULE_CHANNELS.PRIORITY_DELTA, { fighter: foe, foe: wuji, move: { ID: 19366, Category: 1 } });
  assert.equal(delta, -2, '对手持有武诛对阵无极圣武应获得 -2 先制修正');

  // STAGE_VIEW：4800 攻击技无视对手强化，属性技不无视
  const atkView = { viewer: wuji, target: foe, move: { ID: 38086, Category: 1 }, state: b0, ignoreFoeUp: false };
  runRuleHooks(RULE_CHANNELS.STAGE_VIEW, atkView);
  assert.equal(atkView.ignoreFoeUp, true, '无极圣武攻击技能应启用 ignoreFoeUp');

  const stsView = { viewer: wuji, target: foe, move: { ID: 29149, Category: 4 }, state: b0, ignoreFoeUp: false };
  runRuleHooks(RULE_CHANNELS.STAGE_VIEW, stsView);
  assert.equal(stsView.ignoreFoeUp, false, '无极圣武属性技能不应无视对手强化');
});

test('4800 S5/S6 use-level 武诛: attack voided by blockAttack still applies/detonates 武诛', () => {
  const b0 = createBattle({
    seed: 42,
    mode: 'experimental',
    fighters: [
      wujiCfg({ stats: { hp: 1200, atk: 600, def: 380, spAtk: 210, spDef: 380, spd: 500 } }),
      dummyCfg({ stats: { hp: 2500, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 100 } }),
    ],
  }, data);
  // 清除开局武诛，并给对手挂不可穿盔 (blockAttack)
  b0.fighters[1].effects = b0.fighters[1].effects.filter((e) => e.spec?.op !== 'wuzhu');
  b0.fighters[1].effects.push({
    id: 1128, kind: 'turn', turns: null, countBased: true, bind: 'self',
    spec: { op: 'blockAttack', actsOn: 'foe', chance: 100, left: 1 },
  });

  // 1) 无武诛时出攻击技被不可穿盔判无效 -> 使用级仍挂上武诛（3 层 - 回合末扣 1 = 2）
  const b1 = stepBattle(b0, [38086, wait], data, undefined, { meanRoll: true });
  assert.equal(wuzhuTurns(b1.fighters[1]), 2, '攻击技被不可穿盔判无效时仍应触发使用级挂武诛（3->2）');

  // 2) 有武诛时再出攻击技被不可穿盔判无效 -> 使用级仍消耗并清除武诛
  b1.fighters[1].effects.push({
    id: 1128, kind: 'turn', turns: null, countBased: true, bind: 'self',
    spec: { op: 'blockAttack', actsOn: 'foe', chance: 100, left: 1 },
  });
  const b2 = stepBattle(b1, [38086, wait], data, undefined, { meanRoll: true });
  assert.equal(wuzhuTurns(b2.fighters[1]), 0, '对手有武诛时攻击技被判无效仍应触发使用级清除武诛');
});

test('4800 SE#2342 uses clearFoeStatUps (fires ON_STAT_UP_CLEARED & deals 40*totalStages fixed)', () => {
  const b0 = createBattle({
    seed: 43,
    mode: 'experimental',
    fighters: [
      wujiCfg({ stats: { hp: 1200, atk: 300, def: 380, spAtk: 210, spDef: 380, spd: 500 } }),
      laiCfg({ stats: { hp: 2500, atk: 300, def: 500, spAtk: 200, spDef: 500, spd: 100 } }),
    ],
  }, data);
  // 给 3516 挂 +2 攻 +2 防（共 4 级强化）
  b0.fighters[1].stages.atk = 2;
  b0.fighters[1].stages.def = 2;
  const b1 = stepBattle(b0, [38086, wait], data, undefined, { meanRoll: true });
  assert.equal(b1.fighters[1].stages.atk, 0, 'SE#2342 应清除对手能力提升');
  assert.equal(b1.fighters[1].stages.def, 0);
  assert.ok(b1.events.some((e) => e.text.includes('消除 4 级强化')), 'SE#2342 应按消除总级数 4 结算固定伤害');
  assert.equal(fengxieLayers(b1.fighters[1]), 1, 'SE#2342 经 clearFoeStatUps 应联动触发 3516 封邪之嶂');
});

test('4800 SE#2344 (耀武辉遗): self-KOs, blesses ONLY Hero Temple members, upgrades ALL tied-max resistances incl. tertiary', () => {
  assert.equal(isHeroTempleMember({ monsterId: 3788 }), true);
  assert.equal(isHeroTempleMember({ monsterId: 3056 }), false);

  const tiedRes = {
    primary: 5, primaryPct: 16,
    secondary: 8, secondaryPct: 16,
    tertiary: 9, tertiaryPct: 16,
    otherPct: 5,
  };
  const b0 = createBattle({
    seed: 44,
    mode: 'experimental',
    teams: [
      [
        wujiCfg(),
        hunyuanCfg({ resistance: { ...tiedRes } }),
        dummyCfg({ resistance: { ...tiedRes } }),
      ],
      [dummyCfg()],
    ],
  }, data);

  const hyBeforeAtk = b0.teams[0][1].stats.atk;
  const hyBeforeMaxHp = b0.teams[0][1].maxHp;
  const gaiaBeforeAtk = b0.teams[0][2].stats.atk;

  const b1 = stepBattle(b0, [38087, wait], data);
  const wujiAfter = b1.teams[0][0];
  const hyAfter = b1.teams[0][1];
  const gaiaAfter = b1.teams[0][2];

  // 自爆送死且消逝（兼容 p1-timing-gems.test.mjs test 5b）
  assert.equal(wujiAfter.hp, 0, '耀武辉遗自爆必须 0 血阵亡');
  assert.equal(wujiAfter.vanished, true, '耀武辉遗自爆后必须标记消逝');
  assert.equal(b1.phase, 'switch');

  // 仅英雄圣殿成员（3788 混元天尊）获得英雄之诫
  assert.equal(hyAfter.traitState?.['wuji:heroPrecept']?.a, 1, '英雄圣殿成员应获得英雄之诫');
  assert.equal(hyAfter.stats.atk, hyBeforeAtk + 65, '英雄圣殿成员全能力值应 +65');
  assert.equal(hyAfter.maxHp, hyBeforeMaxHp + 65, '英雄圣殿成员体力上限应 +65');
  assert.equal(hyAfter.resistance.primaryPct, 100, '并列最高主抗应提至 100%');
  assert.equal(hyAfter.resistance.secondaryPct, 100, '并列最高副抗应提至 100%');
  assert.equal(hyAfter.resistance.tertiaryPct, 100, '并列最高第三抗应提至 100%');
  assert.equal(hyAfter.resistance.otherPct, 0, '获得英雄之诫应失去全免抗性 (otherPct=0)');

  // 非英雄圣殿成员（3056 圣甲·盖亚）不获得英雄之诫
  assert.equal(gaiaAfter.traitState?.['wuji:heroPrecept'], undefined, '非英雄圣殿队友不应获得英雄之诫');
  assert.equal(gaiaAfter.stats.atk, gaiaBeforeAtk, '非英雄圣殿队友属性不应 +65');
  assert.equal(gaiaAfter.resistance.primaryPct, 16, '非英雄圣殿队友抗性不应被修改');
});

test('4800 SE#2343 (delayed dragon-might from 威怯) & SE#2348 (high-HP 威怯)', () => {
  const b0 = createBattle({
    seed: 45,
    mode: 'experimental',
    fighters: [
      wujiCfg({ stats: { hp: 1500, atk: 500, def: 380, spAtk: 210, spDef: 380, spd: 100 } }),
      dummyCfg({ stats: { hp: 2500, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 500 } }),
    ],
  }, data);
  // 给对手挂 2 回合威怯；4800 后手用第五 38088 (SE#2343) -> 应挂延迟 1 回合的龙威 (delay: 1)
  grantWeiqie(b0.fighters[1], 2);
  const b1 = stepBattle(b0, [38088, 24779], data, undefined, { meanRoll: true });
  const blkAtk = b1.fighters[0].effects.find((e) => e.id === 2343 && e.spec?.op === 'blockAttack');
  const blkSts = b1.fighters[0].effects.find((e) => e.id === 2343 && e.spec?.op === 'blockStatus');
  assert.ok(blkAtk && blkSts, 'SE#2343 应在 4800 自身挂载基于威怯回合的龙威');
  assert.equal(blkAtk.spec?.actsOn, 'foe');

  // SE#2348: 体力高于对手时使用 29149 乱武天傀附加 3 回合威怯
  const b2 = createBattle({
    seed: 46,
    mode: 'experimental',
    fighters: [
      wujiCfg({ stats: { hp: 2000, atk: 500, def: 380, spAtk: 210, spDef: 380, spd: 500 } }),
      dummyCfg({ stats: { hp: 1000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 } }),
    ],
  }, data);
  const b3 = stepBattle(b2, [29149, wait], data);
  assert.equal(weiqieTurns(b3.fighters[1]), 2, 'SE#2348 高体挂 3 回合威怯经当回合末扣 1 应剩 2 回合');
  assert.equal(grantWuzhu(b3.fighters[1], 1), true);
});
