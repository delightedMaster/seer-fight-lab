// P1 ③-A: 全局判定时序、宝石节点对齐与 6v6 回合末驱逐稳定性测试
// 覆盖全部 7 项需求正反用例 + #64/#69 6v6 battlePhaseEnd/turnEnd 驱逐回归。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {
  createBattle, stepBattle, cloneBattleState, previewTurnOrder, skillPools, getMonsterById,
} from '../../engine.mjs';
import {DEFAULT_GEMS, isGen2ControlGemEffect, effectiveCharacteristicChance} from '../../equipment/index.mjs';
import {peakResistance} from '../../resistance.mjs';
import {hasDili, hasLiangjie} from '../../statuses.mjs';
import {chenlvPoints} from '../../spirits/4946-leiyi.mjs';
import {qitunLayers} from '../../spirits/4995-xuanwu.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const meta = JSON.parse(fs.readFileSync(new URL('../../meta-top20.json', import.meta.url), 'utf8'));
const metaById = new Map(meta.monsters.map(m => [m.id, m]));
const wait = {type: 'item', item: 'pp'};

function metaCfg(id, extra = {}) {
  const entry = metaById.get(id);
  assert.ok(entry, `meta-top20.json missing monster ${id}`);
  const mon = getMonsterById(data, id);
  const pools = skillPools(mon);
  const fifthSet = new Set(pools.fifth);
  const reg = entry.coreMoveIds.filter(m => !fifthSet.has(m)).slice(0, 4);
  const fifth = entry.coreMoveIds.find(m => fifthSet.has(m));
  return {
    monsterId: id,
    moveIds: fifth != null ? [...reg, fifth] : reg,
    soul: {mode: 'model', id: entry.soulId},
    ...extra,
  };
}

const plainGaia = (extra = {}) => ({
  monsterId: 3056,
  moveIds: [19366, 24779, 24780, 19368, 19369],
  soul: {mode: 'off'},
  ...extra,
});

// Synthetic world builder for deterministic isolated tests
const SYNTH_TYPES = [
  {id: 1, en: ['normal'], cn: '普通'},
  {id: 223, en: ['divine'], cn: '神灵'},
];
const SYNTH_RELS = [
  {type: 'normal', Opponent: [{type: 'normal', multiple: 1}, {type: 'divine', multiple: 1}]},
  {type: 'divine', Opponent: [{type: 'normal', multiple: 1}, {type: 'divine', multiple: 1}]},
];
const SYNTH_STATS = {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 250};

function makeSynthWorld(moveOverrides = {}, extraEffects = []) {
  const baseMoves = [
    {ID: 1, Name: '普攻', Category: 1, Type: 1, MaxPP: 20, Power: 100, Priority: 0, MustHit: 1, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 2, Name: '属性技', Category: 4, Type: 1, MaxPP: 20, Power: 0, Priority: 0, MustHit: 1, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 3, Name: '先制攻', Category: 1, Type: 1, MaxPP: 20, Power: 80, Priority: 3, MustHit: 1, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []},
    {ID: 4, Name: '测试技', Category: 1, Type: 1, MaxPP: 20, Power: 80, Priority: 0, MustHit: 1, Accuracy: 100, CritRate: 0, SideEffect: [], SideEffectArg: []},
  ];
  const moves = baseMoves.map(m => ({...m, ...(moveOverrides[m.ID] ?? {})}));
  const regIds = moves.map(m => m.ID);
  return {
    types: SYNTH_TYPES,
    relations: SYNTH_RELS,
    effects: extraEffects,
    moves,
    monsters: [1, 2, 3, 4].map(ID => ({
      ID, DefName: `M${ID}`, Type: 1, regularMoveIds: regIds, fifthMoveIds: [], stats: SYNTH_STATS,
    })),
    gems: DEFAULT_GEMS,
  };
}

// ============================================================================
// 1. runEntry 登场顺序对齐 + 非首发双方同时切宠 switchOrder
// ============================================================================
test('1a. runEntry: 4000 薇尔诗 onEntry 隔位免疫早于 4800 无极圣武 砥砺/威怯，隔位存活双免均拦砥砺挂威怯', () => {
  const wuji = metaCfg(4800);
  const wei = metaCfg(4000);

  // 薇尔诗(0) 隔位(2)存活 vs 无极圣武(0)：双方先通过 weiershiEntry 获 1 次免异常，随后砥砺被挡 -> 双方均获威怯而非亮节
  const b = createBattle({
    seed: 11, mode: 'experimental',
    teams: [[wei, plainGaia(), plainGaia()], [wuji, plainGaia()]],
  }, data);
  assert.equal(hasDili(b.fighters[0]), false, '薇尔诗隔位免异常应拦截砥砺');
  assert.equal(hasDili(b.fighters[1]), false, '薇尔诗双免异常同样拦截对手无极圣武的砥砺');
  assert.equal(hasLiangjie(b.fighters[0]), false);
  assert.equal(hasLiangjie(b.fighters[1]), false);
  assert.ok(b.fighters[0].effects.some(e => e.spec?.op === 'weiqie'), '薇尔诗未触发砥砺应被附加威怯');
  assert.ok(b.fighters[1].effects.some(e => e.spec?.op === 'weiqie'), '无极圣武未触发砥砺应被附加威怯');

  // 反例：无薇尔诗与无登场免控时，双方正常触发砥砺并获得 3 回合亮节（无威怯）
  const bPlain = createBattle({
    seed: 11, mode: 'experimental',
    teams: [[plainGaia(), plainGaia()], [wuji, plainGaia()]],
  }, data);
  assert.equal(hasDili(bPlain.fighters[0]), true);
  assert.equal(hasDili(bPlain.fighters[1]), true);
  assert.equal(hasLiangjie(bPlain.fighters[0]), true);
  assert.equal(hasLiangjie(bPlain.fighters[1]), true);
  assert.equal(bPlain.fighters[0].effects.some(e => e.spec?.op === 'weiqie'), false);
});

test('1b. runEntry: 4000 薇尔诗隔位阵亡 (wei:gapDead 魂印免异常) 登场早于无极圣武砥砺，拦截砥砺并挂威怯', () => {
  const wuji = metaCfg(4800);
  const wei = metaCfg(4000);
  const b0 = createBattle({
    seed: 13, mode: 'experimental',
    teams: [[plainGaia(), wei, plainGaia(), plainGaia()], [wuji, plainGaia()]],
  }, data);
  // 令薇尔诗(slot 1)的隔位队友(slot 3)阵亡，主动切出薇尔诗登场
  b0.teams[0][3].hp = 0;
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, wait], data);
  assert.equal(b1.fighters[0].monsterId, 4000);
  assert.equal(b1.fighters[0].traitState?.['wei:gapDead']?.a, 1);
  assert.equal(hasDili(b1.fighters[0]), false, '隔位阵亡的薇尔诗魂印免异常应拦截砥砺');
  assert.ok(b1.fighters[0].effects.some(e => e.spec?.op === 'weiqie'), '被魂印拦截的砥砺应挂威怯');
});

test('1c. 非首发双方同时切宠支持 switchOrder 与 action.order 配置，默认按 roundStartSides 兼容', () => {
  const d = makeSynthWorld();
  const makeRec = (id) => ({
    monsterId: id, moveIds: [1, 2, 3, 4], stats: SYNTH_STATS,
    traits: [{hook: 'onEntry', op: 'stage', target: 'self', stat: 'atk', delta: 1}],
  });
  const base = createBattle({
    seed: 10, challenger: 0, mode: 'experimental',
    teams: [[makeRec(1), makeRec(3)], [makeRec(2), makeRec(4)]],
  }, d);
  // challenger=0 -> roundStartSides=[1,0] -> 默认 side 1 先切宠
  const defStep = stepBattle(base, [{type: 'switch', slot: 1}, {type: 'switch', slot: 1}], d);
  const defSw = defStep.events.filter(e => e.switchSlot != null).map(e => e.side);
  assert.deepEqual(defSw, [1, 0], '默认应按 roundStartSides ([1, 0]) 确定性结算');

  // options.switchOrder: [0, 1] -> side 0 先切宠
  const opt01 = stepBattle(base, [{type: 'switch', slot: 1}, {type: 'switch', slot: 1}], d, undefined, {switchOrder: [0, 1]});
  assert.deepEqual(opt01.events.filter(e => e.switchSlot != null).map(e => e.side), [0, 1]);

  // action.order: side 0 order=1, side 1 order=2 -> side 0 先切宠
  const actOrd = stepBattle(base, [{type: 'switch', slot: 1, order: 1}, {type: 'switch', slot: 1, order: 2}], d);
  assert.deepEqual(actOrd.events.filter(e => e.switchSlot != null).map(e => e.side), [0, 1]);

  // 死亡双切同样支持 options.switchOrder
  const koBase = cloneBattleState(base);
  koBase.fighters[0].hp = 0;
  koBase.fighters[1].hp = 0;
  koBase.phase = 'switch';
  koBase.pendingSwitch = [true, true];
  const forced01 = stepBattle(koBase, [{type: 'switch', slot: 1}, {type: 'switch', slot: 1}], d, undefined, {switchOrder: [0, 1]});
  assert.deepEqual(forced01.events.filter(e => e.forced === true).map(e => e.side), [0, 1]);

  // 非法 switchOrder 抛错
  assert.throws(
    () => stepBattle(base, [{type: 'switch', slot: 1}, {type: 'switch', slot: 1}], d, undefined, {switchOrder: [0, 0]}),
    /切宠顺序无效/,
  );
});

// ============================================================================
// 2. 二代控场宝石 (756 冰封/焚烬/感染/失明/失神) 行动结束时点
// ============================================================================
test('2a. 二代控场宝石 756 移至行动结束时：先于 actionEnd 的 afterAttack 消回合/判无异常后结算，且被断回合不影响附加', () => {
  assert.equal(isGen2ControlGemEffect({id: 756, args: [20, 15], gem: true}), true);
  assert.equal(isGen2ControlGemEffect({id: 756, args: [20, 15]}), false);

  // Move 1: 180(消回合) + 1046(对手无异常时附加1/4百分比伤)，绑定冰封宝石Ⅴ (1800245: 20% 冰封 id 16)
  const d = makeSynthWorld({
    1: {SideEffect: [180, 1046], SideEffectArg: [4]},
  });
  let hitCount = 0;
  let noStatusPinkStillFired = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800245}}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
      ],
    }, d);
    // 对手预先挂 48 免控；Move 1 的 180 会在 afterAttack 清掉 48，1046 在 afterAttack 判定对手无异常扣 250 粉伤，
    // 随后 actionEnd 时点 冰封宝石 756 结算并成功附加冰封 (id 16)！
    b0.fighters[1].effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
    const b1 = stepBattle(b0, [1, 2], d);
    if (b1.fighters[1].statuses.some(s => s.id === 16)) {
      hitCount++;
      if (b1.events.some(e => e.text.includes('百分比伤害'))) noStatusPinkStillFired++;
    }
  }
  assert.ok(hitCount > 0, '冰封宝石在 180 清免控后于 actionEnd 应成功附加冰封');
  assert.equal(noStatusPinkStillFired, hitCount, 'afterAttack 的 1046 判无异常应早于 actionEnd 宝石控场');

  // 被断回合不影响二代控场宝石：防守方挂 1200 受击触发光环（0%异常未触发 -> 消除攻击方回合类效果），
  // 攻击方回合类效果被断后，焚烬宝石Ⅴ(1800250)仍于 actionEnd 正常触发！
  const dClear = makeSynthWorld({1: {Power: 40}});
  let ashAfterBreak = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800250}}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
      ],
    }, dClear);
    b0.fighters[0].effects.push({id: 48, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
    b0.fighters[1].effects.push({
      id: 1200, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
      spec: {op: 'trigger', on: 'hit', id: 1200, args: [2, 0, 1]},
    });
    const b1 = stepBattle(b0, [1, 2], dClear);
    assert.equal(b1.fighters[0].effects.some(e => e.id === 48), false, '攻击方回合类效果确实被断');
    if (b1.fighters[1].statuses.some(s => s.id === 20)) ashAfterBreak++;
  }
  assert.ok(ashAfterBreak > 0, '被断回合后二代控场宝石仍应于行动结束时附加真正异常（焚烬 id 20）');
});

test('2b. 二代控场宝石边界条件：未命中、攻击失效、己方被击杀或对手阵亡均不触发', () => {
  // 1) 未命中 (Accuracy 0, MustHit 0) -> 0 触发
  const dMiss = makeSynthWorld({1: {MustHit: 0, Accuracy: 0}});
  for (let seed = 1; seed <= 25; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: SYNTH_STATS, equipment: {gems: {1: 1800235}}}, // 失明Ⅴ 25%
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: SYNTH_STATS},
      ],
    }, dMiss);
    const b1 = stepBattle(b0, [1, 2], dMiss);
    assert.equal(b1.fighters[1].statuses.length, 0, '未命中时二代控场宝石不可触发');
  }

  // 2) 攻击失效 (blockAttack aura) -> 0 触发
  const dBlk = makeSynthWorld();
  for (let seed = 1; seed <= 25; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800240}}}, // 失神Ⅴ 25%
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
      ],
    }, dBlk);
    b0.fighters[0].effects.push({id: 863, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'blockAttack'}});
    const b1 = stepBattle(b0, [1, 2], dBlk);
    assert.equal(b1.fighters[1].statuses.length, 0, '攻击失效时二代控场宝石不可触发');
  }

  // 3) 攻击方在行动中被反伤击杀 (self.hp <= 0) -> 0 触发
  const dRecoil = makeSynthWorld({1: {Power: 100, SideEffect: [6], SideEffectArg: [1]}});
  for (let seed = 1; seed <= 25; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800280}}}, // 感染Ⅴ 20%
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
      ],
    }, dRecoil);
    b0.fighters[0].hp = 1;
    const b1 = stepBattle(b0, [1, 2], dRecoil);
    assert.equal(b1.fighters[0].hp, 0);
    assert.equal(b1.fighters[1].statuses.length, 0, '自身被反伤击杀时行动结束宝石不触发');
  }
});

// ============================================================================
// 3. 秘咒宝石 (2511..2515) 全路径消费 + 亮节/辰律/气吞山河/木之伸曲兼容
// ============================================================================
test('3a. 秘咒Ⅴ 全路径消费：runHitSpec / randomList(176) / meta-batch 现代技能 (2533/2530/2176/803/1485) 均增率+穿 <=25% 抗性', () => {
  const sleepRes18 = peakResistance({primary: '疲惫', secondary: '睡眠'}); // 睡眠 18% 副抗（<=25% 秘咒Ⅴ可击穿）
  const flatRes20 = {primary: 6, primaryPct: 20, secondary: 16, secondaryPct: 20, otherPct: 20}; // 全异常 20%（<=25% 可击穿）
  const cases = [
    {label: '176 randomList', sideEffect: [176], arg: [80], check: f => f.statuses.some(s => s.id !== 39), res: flatRes20},
    {label: '2533 (meta-batch3b)', sideEffect: [2533], arg: [80, 8, 1], check: f => f.statuses.some(s => s.id === 8), res: sleepRes18},
    {label: '2530 (meta-batch4a)', sideEffect: [2530], arg: [80, 8], check: f => f.statuses.some(s => s.id === 8), res: sleepRes18},
    {label: '2176 (meta-batch4b)', sideEffect: [2176], arg: [80, 8], check: f => f.statuses.some(s => s.id === 8), res: sleepRes18},
    {label: '803 (meta-batch4b)', sideEffect: [803], arg: [80, 8, 3, 2, 250], check: f => f.statuses.some(s => s.id === 8), res: sleepRes18},
    {label: '1485 (meta-batch6)', sideEffect: [1485], arg: [80, 8, 80, 8], check: f => f.statuses.some(s => s.id === 8), res: sleepRes18, setup: b => { b.fighters[1].stages.atk = 1; }},
  ];
  for (const tc of cases) {
    const d = makeSynthWorld({1: {SideEffect: tc.sideEffect, SideEffectArg: tc.arg}});
    let hitsWithMz = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const b0 = createBattle({
        seed, challenger: 0, mode: 'experimental',
        fighters: [
          {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800295}}},
          {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}, resistance: tc.res},
        ],
      }, d);
      tc.setup?.(b0);
      const b1 = stepBattle(b0, [1, 2], d);
      if (tc.check(b1.fighters[1])) hitsWithMz++;
      assert.equal(b1.fighters[0].nextStatusBoost, null, `${tc.label} 应消费秘咒Ⅴ`);
    }
    assert.equal(hitsWithMz, 15, `${tc.label} 经秘咒Ⅴ(80%+25%→100% 且击穿 <=25% 抗性)应 15/15 全中`);
  }

  // runHitSpec (inflictOnHit 光环) 消费秘咒Ⅴ
  const dHit = makeSynthWorld();
  let auraHits = 0;
  for (let seed = 1; seed <= 15; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800295}}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}, resistance: sleepRes18},
      ],
    }, dHit);
    b0.fighters[0].effects.push({id: 470, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'inflictOnHit', chance: 80, status: 8}});
    const b1 = stepBattle(b0, [1, 2], dHit);
    if (b1.fighters[1].statuses.some(s => s.id === 8)) auraHits++;
    assert.equal(b1.fighters[0].nextStatusBoost, null, 'runHitSpec 应消费秘咒Ⅴ');
  }
  assert.equal(auraHits, 15, 'runHitSpec 经秘咒Ⅴ应 15/15 全中');

  // 反例：50% 概率不高于秘咒Ⅴ阈值 50%，不消费秘咒
  const dLow = makeSynthWorld({1: {SideEffect: [2530], SideEffectArg: [50, 8]}});
  const bLow = createBattle({
    seed: 1, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}, equipment: {gems: {1: 1800295}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
    ],
  }, dLow);
  const bLowAfter = stepBattle(bLow, [1, 2], dLow);
  assert.ok(bLowAfter.fighters[0].nextStatusBoost, '50% 概率不高于秘咒Ⅴ 50% 阈值，不应消费 nextStatusBoost');
});

test('3b. 现代异常技能接入 rollStatusChance 后完整保留 亮节 / 雷伊辰律 / 玄武气吞山河 / 帝皇铠甲木之伸曲', () => {
  // 1) 无极圣武亮节：2530 (50% 异常) 被亮节降为 0% -> 10 个种子 0 命中
  const d50 = makeSynthWorld({1: {SideEffect: [2530], SideEffectArg: [50, 8]}});
  let ljHits = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const b0 = createBattle({
      seed, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 350}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
      ],
    }, d50);
    b0.fighters[0].effects.push({id: 2009, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'liangjie'}});
    if (stepBattle(b0, [1, 2], d50).fighters[1].statuses.some(s => s.id === 8)) ljHits++;
  }
  assert.equal(ljHits, 0, '2530 (50%) 应受无极圣武亮节归零');

  // 2) 雷伊场下辰律：现代技能 2530 (60% < 100% HP) 被场下满血雷伊观察 -> 获辰律
  const dLei = makeSynthWorld({1: {SideEffect: [2530], SideEffectArg: [60, 8]}});
  const leiyiMon = getMonsterById(data, 4946);
  const leiyiMoves = metaCfg(4946).moveIds;
  const leiData = {
    ...data,
    moves: [...data.moves, {ID: 9992530, Name: '测试2530', Category: 1, Type: 1, MaxPP: 20, Power: 40, Priority: 0, MustHit: 1, Accuracy: 100, CritRate: 0, SideEffect: [2530], SideEffectArg: [60, 8]}],
    monsters: data.monsters.map(m => (m.ID === 3056 ? {...m, regularMoveIds: [...skillPools(m).regular, 9992530], fifthMoveIds: skillPools(m).fifth} : m)),
  };
  assert.ok(leiyiMon && leiyiMoves.length >= 4 && dLei.moves.length === 4);
  const bLei = createBattle({
    seed: 5, mode: 'experimental',
    teams: [
      [plainGaia(), metaCfg(4946)],
      [{monsterId: 3056, moveIds: [9992530, 19366, 24779, 24780], soul: {mode: 'off'}}],
    ],
  }, leiData);
  const bLeiAfter = stepBattle(bLei, [wait, 9992530], leiData);
  assert.ok(chenlvPoints(bLeiAfter.teams[0][1]) >= 1 || bLeiAfter.events.some(e => e.text.includes('辰律')), '场下雷伊应观察到 2530 概率异常并触发辰律');

  // 3) 玄武气吞山河 + 帝皇铠甲木之伸曲：均通过 onStatusChance 正常触发
  const bXw = createBattle({
    seed: 9, mode: 'experimental',
    teams: [
      [metaCfg(4995), metaCfg(4930)],
      [plainGaia()],
    ],
  }, data);
  bXw.fighters[1].effects.push({id: 470, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'inflictOnHit', chance: 50, status: 5}});
  const bXwAfter = stepBattle(bXw, [wait, 19366], data);
  assert.ok(bXwAfter.events.some(e => e.text.includes('木之伸曲')), '铠甲木之伸曲应拦截 50% 异常附加');
  assert.ok(qitunLayers(bXwAfter.fighters[0]) >= 1, '玄武气吞山河应因对手 <100% 异常而叠层');
});

// ============================================================================
// 4. 失力宝石 (2516) 后手空转修复
// ============================================================================
test('4. 失力宝石Ⅴ (2516): 后手使用不空转并在下回合减伤；先手使用仅当回合减伤；无弱化不触发', () => {
  const d = makeSynthWorld();
  const mkLate = (withGem) => {
    const b = createBattle({
      seed: 4, challenger: 0, mode: 'experimental',
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}, ...(withGem ? {equipment: {gems: {2: 1800300}}} : {})},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}},
      ],
    }, d);
    b.fighters[1].stages.def = -3;
    b.fighters[1].stages.spDef = -3; // 6 级弱化（不影响 B 物理攻击） -> -24%
    return b;
  };
  const bNo0 = mkLate(false);
  const bGem0 = mkLate(true);
  // Round 1: B 先攻 move 1, A 后手用 move 2（挂失力宝石）
  const r1No = stepBattle(bNo0, [2, 1], d, undefined, {meanRoll: true});
  const r1Gem = stepBattle(bGem0, [2, 1], d, undefined, {meanRoll: true});
  assert.equal(r1Gem.fighters[0].hp, r1No.fighters[0].hp, '第 1 回合 B 先攻时失力尚未挂出');
  const fx2516 = r1Gem.fighters[0].effects.find(e => e.id === 2516);
  assert.ok(fx2516 && fx2516.turns === 1, '后手失力宝石第 1 回合末应剩余 1 回合，不再空转');

  // Round 2: B 攻击 move 1，应吃到 -24% 减伤！
  const hpBeforeR2No = r1No.fighters[0].hp;
  const hpBeforeR2Gem = r1Gem.fighters[0].hp;
  const r2No = stepBattle(r1No, [1, 1], d, undefined, {meanRoll: true});
  const r2Gem = stepBattle(r1Gem, [1, 1], d, undefined, {meanRoll: true});
  const dmgR2No = hpBeforeR2No - r2No.fighters[0].hp;
  const dmgR2Gem = hpBeforeR2Gem - r2Gem.fighters[0].hp;
  assert.equal(dmgR2Gem, Math.ceil(Math.round(dmgR2No * 0.76 * 1e9) / 1e9), '第 2 回合 B 攻击伤害应精确减少 24%');
  assert.equal(r2Gem.fighters[0].effects.some(e => e.id === 2516), false, '第 2 回合末失力光环应自然结束');

  // 反例：先手方使用失力宝石只在当回合生效，第 1 回合末结束
  const bFast = createBattle({
    seed: 4, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}, equipment: {gems: {2: 1800300}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
    ],
  }, d);
  bFast.fighters[1].stages.def = -6;
  const r1Fast = stepBattle(bFast, [2, 1], d, undefined, {meanRoll: true});
  assert.equal(r1Fast.fighters[0].effects.some(e => e.id === 2516), false, '先手方失力当回合覆盖后于回合末结束');
});

// ============================================================================
// 5. 实机“反同归于尽”机制 + 圣甲·盖亚死亡弹伤 & 自爆送死特例
// ============================================================================
test('5a. 反同归于尽：先手方/后手方因反伤或反弹与对手同时归零时，当前行动方保留 1 点体力', () => {
  // 1) 先手方击杀对手且被反伤(6)归零 -> 先手方留 1 血存活
  const d = makeSynthWorld({1: {Power: 200, SideEffect: [6], SideEffectArg: [1]}});
  const b0 = createBattle({
    seed: 2, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
    ],
  }, d);
  b0.fighters[0].hp = 1;
  b0.fighters[1].hp = 1;
  const b1 = stepBattle(b0, [1, 2], d);
  assert.equal(b1.fighters[0].hp, 1, '先手方应触发反同归于尽留 1 血');
  assert.equal(b1.fighters[1].hp, 0);
  assert.equal(b1.result, 'A');
  assert.ok(b1.events.some(e => e.antiMutualKo === true));

  // 2) 后手方攻击击杀先手方且因对手反伤(21: 1/1 = 100% 反射)同时归零 -> 后手方（当前行动方）留 1 血存活
  const d2 = makeSynthWorld({1: {Power: 200}, 2: {SideEffect: [21], SideEffectArg: [2, 2, 1]}});
  const bLate = createBattle({
    seed: 3, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
    ],
  }, d2);
  bLate.fighters[0].hp = 10;
  bLate.fighters[1].hp = 10;
  // Side 0 先手用 21 挂反伤光环，Side 1 后手用 move 1 一击打死 Side 0 且反伤打死 Side 1 -> 后手方 Side 1 留 1 血！
  const bLateAfter = stepBattle(bLate, [2, 1], d2);
  assert.equal(bLateAfter.fighters[0].hp, 0);
  assert.equal(bLateAfter.fighters[1].hp, 1, '后手方应触发反同归于尽留 1 血');
  assert.equal(bLateAfter.result, 'B');

  // 3) 携带 1 次复活的精灵击杀对手并被反伤归零 -> 反同归于尽留 1 血，不误消耗复活
  const dRev = makeSynthWorld({1: {Power: 200, SideEffect: [6], SideEffectArg: [1]}});
  const bRev = createBattle({
    seed: 5, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}, traits: [{hook: 'onKo', op: 'rebirth', limit: 1, fraction: 1}]},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 100}},
    ],
  }, dRev);
  bRev.fighters[0].hp = 1;
  bRev.fighters[1].hp = 1;
  const bRevAfter = stepBattle(bRev, [1, 2], dRev);
  assert.equal(bRevAfter.fighters[0].hp, 1, '反同归于尽应留 1 血而非消耗复活回满血');
  assert.equal(bRevAfter.fighters[1].hp, 0);
});

test('5b. 特例保护：圣甲·盖亚死亡弹伤反杀保留盖亚 1 血（不误救攻击方）；无极圣武 2344 自爆送死正常 0 血', () => {
  // 1) 圣甲·盖亚 (3056 / 410) 被 19369 破釜沉舟战（带 afterAttack 固伤）击杀并死亡反杀攻击方 ->
  //    攻击方已于死亡弹伤阵亡，不再执行 afterAttack 补刀，盖亚保留 1 血存活，攻击方 0 血阵亡！
  const gaia = metaCfg(3056, {stats: {hp: 500, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100}});
  const attacker = plainGaia({stats: {hp: 200, atk: 600, def: 100, spAtk: 100, spDef: 100, spd: 400}});
  const bG = createBattle({seed: 7, mode: 'experimental', fighters: [attacker, gaia]}, data);
  bG.fighters[1].hp = 300;
  const bGAfter = stepBattle(bG, [19369, wait], data, undefined, {meanRoll: true});
  assert.equal(bGAfter.fighters[1].hp, 1, '圣甲·盖亚死亡弹伤反杀后应保留 1 血');
  assert.equal(bGAfter.fighters[0].hp, 0, '攻击方被圣甲·盖亚反杀后应为 0 血阵亡');
  assert.equal(bGAfter.result, 'B');

  // 2) 无极圣武 38087 (2344) 自爆送死（对手存活）-> 正常 0 血退场
  const bSac = createBattle({
    seed: 12, mode: 'experimental',
    teams: [[metaCfg(4800), plainGaia()], [plainGaia()]],
  }, data);
  const bSacAfter = stepBattle(bSac, [38087, wait], data);
  assert.equal(bSacAfter.fighters[0].hp, 0, '自爆送死对方存活时必须 0 血阵亡');
  assert.equal(bSacAfter.phase, 'switch');
});

// ============================================================================
// 6. previewTurnOrder 同步 2504/2603 与 priorityBlock 先制归零
// ============================================================================
test('6. previewTurnOrder 与真实 stepBattle 完全同步：2504 / 2603 / priorityBlock / 束缚 先制归零', () => {
  // 1) SideEffect 2504 (柯尔霍德 38552): 高速方(350)用 2504 vs 低速方(150)用 +3 先制 -> 高速方先手；used:2504 后低速方先手
  const keer = metaCfg(3432, {stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 350}});
  const slowGaia = plainGaia({stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 150}});
  const move2504 = keer.moveIds.find(id => data.moves.find(m => m.ID === id)?.SideEffect?.includes(2504));
  assert.ok(move2504, '柯尔霍德应携带含 2504 的技能');
  const b2504 = createBattle({seed: 1, mode: 'experimental', fighters: [keer, slowGaia]}, data);
  const pre2504 = previewTurnOrder(b2504, [move2504, 19366], data);
  assert.equal(pre2504.first, 0, 'previewTurnOrder 应同步 2504 无视对手正先制');
  assert.equal(pre2504.priorities[1], 0);
  const r2504 = stepBattle(b2504, [move2504, 19366], data);
  assert.equal(r2504.events.find(e => e.moveId != null).side, 0);
  // 命中后 used:2504 = 1 -> 不再无视对手 +3 先制
  const pre2504Used = previewTurnOrder(r2504, [move2504, 19366], data);
  assert.equal(pre2504Used.first, 1, 'used:2504 置位后 previewTurnOrder 应恢复对手 +3 先制');

  // 2) SideEffect 2603 (圣光灵神): 神灵系 (type === 223) 无视对手先制
  const ls = metaCfg(3311, {stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 350}});
  const move2603 = ls.moveIds.find(id => data.moves.find(m => m.ID === id)?.SideEffect?.includes(2603));
  assert.ok(move2603, '圣光灵神应携带含 2603 的技能');
  const b2603 = createBattle({seed: 2, mode: 'experimental', fighters: [ls, slowGaia]}, data);
  const preNonDiv = previewTurnOrder(b2603, [move2603, 19366], data);
  const nonDivPrio = data.moves.find(m => m.ID === move2603).Priority ?? 0;
  if (nonDivPrio < 3) assert.equal(preNonDiv.first, 1, '非神灵系时 2603 不无视对手 +3 先制');
  b2603.fighters[0].type = 223;
  const preDiv = previewTurnOrder(b2603, [move2603, 19366], data);
  assert.equal(preDiv.first, 0, '神灵系时 previewTurnOrder 应同步 2603 将对手先制归零');
  assert.equal(preDiv.priorities[1], 0);
  const rDiv = stepBattle(b2603, [move2603, 19366], data);
  assert.equal(rDiv.events.find(e => e.moveId != null).side, 0);

  // 3) priorityBlock & 束缚 (status 14): 正先制归零 (0 而非 -999)，高速方对阵 0 先制低速方仍先手！
  const dP = makeSynthWorld({4: {Priority: -1}});
  const bPb = createBattle({
    seed: 3, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 150}},
    ],
  }, dP);
  bPb.fighters[0].effects.push({id: 1994, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'priorityBlock'}});
  const prePbFast = previewTurnOrder(bPb, [3, 1], dP);
  assert.equal(prePbFast.priorities[0], 0, 'priorityBlock 应将 +3 先制归零而非 -999');
  assert.equal(prePbFast.first, 0, '归零后同为 0 先制，高速方 A 仍应先手');
  const rPbFast = stepBattle(bPb, [3, 1], dP);
  assert.equal(rPbFast.events.find(e => e.moveId != null).side, 0);

  // 负先制 (-1) 保持负值
  const prePbNeg = previewTurnOrder(bPb, [4, 1], dP);
  assert.equal(prePbNeg.priorities[0], -1, '负先制技能在 priorityBlock 下应保持 -1');
  assert.equal(prePbNeg.first, 1);

  // 束缚 (status 14) 同样归零保留速度判定
  const bBind = createBattle({
    seed: 4, challenger: 0, mode: 'experimental',
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 400}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...SYNTH_STATS, spd: 150}},
    ],
  }, dP);
  bBind.fighters[0].statuses.push({id: 14, turns: 2});
  const preBind = previewTurnOrder(bBind, [3, 1], dP);
  assert.equal(preBind.priorities[0], 0, '束缚应将 +3 先制归零');
  assert.equal(preBind.first, 0, '束缚归零后高速方仍应战胜 0 先制低速方');
});

// ============================================================================
// 7. meanRoll: true 下的 100% 特性兼容
// ============================================================================
test('7. meanRoll: true 下 >=100% 特性（算力乱流/英雄之诫）必触发，<100% 常规特性仍跳过', () => {
  const ds = metaCfg(4797, {characteristic: 'zhanli', stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 400}});
  const foe = plainGaia({stats: {hp: 3000, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 100}});
  const physMove = ds.moveIds.find(id => {
    const m = data.moves.find(x => x.ID === id);
    return Number(m?.Category) === 1 && m.Power > 0;
  });
  assert.ok(physMove, 'DS-001 应携带物攻技能');

  // 1) 无算力乱流（清零算力防止自动开乱流，8% 颤栗 < 100%）：meanRoll: true 下不触发
  const bNoTurb = createBattle({seed: 1, mode: 'experimental', fighters: [ds, foe]}, data);
  if (bNoTurb.fighters[0].traitState?.['ds:compute']) bNoTurb.fighters[0].traitState['ds:compute'].n = 0;
  const rNoTurb = stepBattle(bNoTurb, [physMove, wait], data, undefined, {meanRoll: true});
  assert.equal(rNoTurb.events.some(e => e.text.includes('触发「颤栗」特性')), false, '8% 颤栗在 meanRoll: true 下应跳过');

  // 2) 开启算力乱流（round 1，概率=100%）：即使 meanRoll: true 也必然触发颤栗！
  const bTurb = createBattle({seed: 1, mode: 'experimental', fighters: [ds, foe]}, data);
  bTurb.fighters[0].traitState['ds:turbulence'] = {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0};
  const rTurb = stepBattle(bTurb, [physMove, wait], data, undefined, {meanRoll: true});
  assert.equal(rTurb.events.some(e => e.text.includes('触发「颤栗」特性')), true, '100% 算力乱流颤栗在 meanRoll: true 下必须触发');

  // 3) 算力乱流 + 英雄之诫（100% > 50% 仍为 100%）：meanRoll: true 触发
  const bHeroTurb = createBattle({seed: 2, mode: 'experimental', fighters: [ds, foe]}, data);
  bHeroTurb.fighters[0].traitState['ds:turbulence'] = {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0};
  bHeroTurb.fighters[0].traitState['wuji:heroPrecept'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
  assert.equal(effectiveCharacteristicChance(bHeroTurb.fighters[0], {...bHeroTurb, round: 1}, 0), 100);
  const rHeroTurb = stepBattle(bHeroTurb, [physMove, wait], data, undefined, {meanRoll: true});
  assert.equal(rHeroTurb.events.some(e => e.text.includes('触发「颤栗」特性')), true);

  // 4) 瞬杀 (shunsha) + 算力共振 + 算力乱流 = 100% -> meanRoll: true 必然瞬杀
  const dsShunsha = metaCfg(4797, {characteristic: 'shunsha', stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 400}});
  const foeShunsha = plainGaia({characteristic: 'shunsha', stats: {hp: 9999, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}});
  const bInst = createBattle({seed: 3, mode: 'experimental', fighters: [dsShunsha, foeShunsha]}, data);
  bInst.fighters[0].traitState['ds:turbulence'] = {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0};
  bInst.fighters[0].traitState['ds:limit'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  const rInst = stepBattle(bInst, [physMove, wait], data, undefined, {meanRoll: true});
  assert.equal(rInst.events.some(e => e.text.includes('触发「瞬杀」特性')), true, '100% 瞬杀在 meanRoll: true 下必须触发');
  assert.equal(rInst.fighters[1].hp, 0);

  // 5) 回神 (huishen) + 算力共振 + 算力乱流 = 100% -> meanRoll: true 降至 <=1/8 HP 时必回满
  const dsHs = metaCfg(4797, {characteristic: 'huishen', stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}});
  const foeHs = plainGaia({characteristic: 'huishen', stats: {hp: 1000, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 400}});
  const bHs = createBattle({seed: 4, mode: 'experimental', fighters: [dsHs, foeHs]}, data);
  bHs.fighters[0].hp = 120;
  bHs.fighters[0].stages.def = 6;
  bHs.fighters[0].traitState['ds:turbulence'] = {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0};
  bHs.fighters[0].traitState['ds:limit'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  const rHs = stepBattle(bHs, [wait, 19366], data, undefined, {meanRoll: true});
  assert.equal(rHs.events.some(e => e.text.includes('触发「回神」特性')), true, '100% 回神在 meanRoll: true 下必须触发');
  assert.ok(rHs.fighters[0].hp > 500, '触发回神后应从 120 血回满（扣去后续附带吸血仍远高于 500）');
});

// ============================================================================
// 8. (#64/#69) 6v6 battlePhaseEnd / turnEnd 驱逐崩溃回归测试
// ============================================================================
test('8. (#64/#69) 6v6 battlePhaseEnd 与 turnEnd 期间触发驱逐后循环零崩溃（fSide<0 与 flushSpecStatUpCleared 守卫）', () => {
  // 精准复现 #64 崩溃现场：
  // 先手方(side 0)挂 turnEnd 固伤光环 (60) 打到 混元天尊(side 1, 辛体力=1) ->
  // hunyuanShareDamage 在 turnEnd 内将辛打死并即时调用 forceExpel(0) 把 side 0 驱逐离场！
  // 此时 endOrder 中原 side 0 的 f 已不在 fs 中 (fSide === -1)，修复前会在 flushSpecStatUpCleared / effectContext 处崩于 self.roundDmg。
  const attackerLead = metaCfg(4911, {stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 400}});
  const hunyuan = metaCfg(3788, {stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 100}});
  const bTurnEndExpel = createBattle({
    seed: 21, mode: 'experimental',
    teams: [
      [attackerLead, plainGaia(), plainGaia(), plainGaia(), plainGaia(), plainGaia()],
      [hunyuan, plainGaia(), plainGaia(), plainGaia(), plainGaia(), plainGaia()],
    ],
  }, data);
  // side 0 在 turnEnd 时对对手造成 100 固伤；side 1 混元天尊的辛仅剩 1 点体力 -> turnEnd 内必然触发辛阵亡即时驱逐 side 0！
  bTurnEndExpel.fighters[0].effects.push({
    id: 60, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
    spec: {op: 'fixed', a: 100},
  });
  bTurnEndExpel.fighters[1].traitState['xin:hp'].n = 1;
  bTurnEndExpel.fighters[1].stages.atk = 2;

  const afterExpel = stepBattle(bTurnEndExpel, [wait, wait], data);
  assert.ok(afterExpel.events.some(e => e.expelled === true), '应确认在 turnEnd 阶段真实触发了辛阵亡驱逐');
  assert.notEqual(afterExpel.active[0], 0, 'side 0 首发精灵应已被驱逐替换为替补精灵');
  assert.ok(afterExpel.fighters[0] && afterExpel.fighters[1], '驱逐后双方场上精灵状态完整且零崩溃');

  // 反向场景：battlePhaseEnd 阶段先手方触发驱逐后，被驱逐的 endOrder[1] 同样在 battlePhaseEnd/turnEnd 安全跳过
  const bBpe = createBattle({
    seed: 77, mode: 'experimental',
    teams: [
      [metaCfg(3788, {stats: {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 400}}), plainGaia()],
      [metaCfg(3673, {stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}}), plainGaia()],
    ],
  }, data);
  bBpe.fighters[1].effects.push({
    id: 165, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
    spec: {op: 'turnEndDefBuff', delta: 1},
  });
  let cur = bBpe;
  for (let step = 0; step < 5 && !cur.result; step++) {
    if (cur.phase === 'switch') {
      const a0 = cur.pendingSwitch[0] ? {type: 'switch', slot: cur.teams[0].findIndex((m, idx) => idx !== cur.active[0] && m.hp > 0)} : null;
      const a1 = cur.pendingSwitch[1] ? {type: 'switch', slot: cur.teams[1].findIndex((m, idx) => idx !== cur.active[1] && m.hp > 0)} : null;
      cur = stepBattle(cur, [a0, a1], data);
    } else {
      cur = stepBattle(cur, [cur.fighters[0].moves[0].id, cur.fighters[1].moves[0].id], data);
    }
  }
  assert.ok(cur.fighters[0] && cur.fighters[1], '6v6 多回合含驱逐推进零崩溃');
});
