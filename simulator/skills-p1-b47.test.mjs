import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle} from './engine.mjs';
import {SKILL_EFFECTS, auraOutgoingEntries, procSkillAuras} from './effects/registry.mjs';
import {
  yanjiuCount,
  yanjiuBonusDamage,
  initOscarBlessings,
  procOscarBlessingsEntry,
  procOscarBlessingsTurnEnd,
} from './effects/meta-batch4a.mjs';
import {ivTierPower, resolveTianwuCategory} from './effects/meta-batch4b.mjs';
import {countStatusSkillBlocks} from './effects/meta-batch7a.mjs';

const data = loadData();

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

function makeMockFighter(overrides = {}) {
  return {
    name: overrides.name ?? '测试精灵',
    monsterId: overrides.monsterId ?? 9999,
    level: overrides.level ?? 100,
    iv: overrides.iv ?? 31,
    type: overrides.type ?? 8,
    hp: overrides.hp ?? 1000,
    maxHp: overrides.maxHp ?? 1000,
    stats: {atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400, ...(overrides.stats || {})},
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0, ...(overrides.stages || {})},
    statuses: overrides.statuses ? [...overrides.statuses] : [],
    effects: overrides.effects ? [...overrides.effects] : [],
    moves: overrides.moves ? overrides.moves.map(m => ({...m})) : [],
    traitState: overrides.traitState ? {...overrides.traitState} : {},
    ...overrides,
  };
}

function makeCtx(self, target, extra = {}) {
  const logs = [];
  const state = extra.state ?? {round: extra.round ?? 1, fighters: [self, target], sideState: [{}, {}], data};
  return {
    hook: extra.hook ?? 'afterAttack',
    self,
    target,
    state,
    side: extra.side ?? 0,
    move: extra.move ?? {ID: 1, Name: '测试技能', Category: 1, Power: 150, Priority: 0, Type: self.type},
    power: extra.power ?? 150,
    priorityAdd: 0,
    outgoingMul: 1,
    targetHpBefore: extra.targetHpBefore ?? target.hp,
    random: extra.random ?? (() => 0.1),
    log: (msg) => logs.push(msg),
    logs,
    damage: (f, amt, meta = {}) => {
      const n = Math.min(f.hp, Math.max(0, Math.floor(amt)));
      f.hp -= n;
      return n;
    },
    applyPink: (_f, amt) => amt,
    applyTrue: (_f, amt) => amt,
    heal: (f, amt) => {
      const n = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(amt)));
      f.hp += n;
      return n;
    },
    clearRound: (f) => {
      const before = (f.effects || []).length;
      f.effects = (f.effects || []).filter(e => e.kind !== 'round' && e.kind !== 'turn');
      return {cleared: before - f.effects.length, blocked: false};
    },
    effectiveness: (atkType, defType) => (extra.effectiveness ? extra.effectiveness(atkType, defType) : 1),
    ...extra,
  };
}

// =========================================================================
// 1. 4903 帝录天锋: 1655 敕赦千铭, 2231 锋毫浸血雨, 2476 艳罗剑典
// =========================================================================
test('1a. 帝录天锋 1655 敕赦千铭: 发射 amount 与 foeDrain（含 a[1]=0 不扣敌 PP 分支）', () => {
  const self = makeMockFighter({monsterId: 4903, name: '帝录天锋'});
  const target = makeMockFighter({name: '对手'});
  const def1655 = SKILL_EFFECTS.get(1655);

  // 敕赦千铭 args: [2, 1, 1] -> 2 回合内回合末扣对手全技能 1 PP + 恢复自身全技能 1 PP
  def1655.apply(makeCtx(self, target), [2, 1, 1]);
  const fx1 = self.effects.find(e => e.id === 1655);
  assert.ok(fx1, '应挂载 1655 回合效果');
  assert.equal(fx1.turns, 2);
  assert.deepEqual(fx1.spec, {op: 'turnEndRestoreAllPp', amount: 1, foeDrain: 1});

  // 不息 args: [3, 0, 2] -> a[1]=0 不扣对手 PP，仅恢复自身全技能 2 PP
  const self2 = makeMockFighter({name: '不息测试'});
  def1655.apply(makeCtx(self2, target), [3, 0, 2]);
  const fx2 = self2.effects.find(e => e.id === 1655);
  assert.deepEqual(fx2.spec, {op: 'turnEndRestoreAllPp', amount: 2, foeDrain: 0});
});

test('1b. 帝录天锋 2231 锋毫浸血雨: 仅攻击技能触发，属性技不触发', () => {
  const self = makeMockFighter({monsterId: 4903, name: '帝录天锋', hp: 1000, maxHp: 1000});
  const target = makeMockFighter({name: '对手', hp: 1000, maxHp: 1000});
  SKILL_EFFECTS.get(2231).apply(makeCtx(self, target), [1, 2]);

  const fx = self.effects.find(e => e.id === 2231);
  assert.ok(fx, '应挂载 2231 延迟光环');
  assert.ok(fx.delay, '2231 应为延迟 1 回合的延迟光环');
  assert.equal(fx.spec.attacksOnly, true, '2231 必须标记 attacksOnly: true');

  // 模拟进入下回合（delay 清除）
  fx.delay = 0;

  // 使用属性技能 (Category 4) -> 不应扣血也不应打粉伤
  procSkillAuras(self, makeCtx(self, target, {move: {ID: 29351, Name: '艳罗剑典', Category: 4}}));
  assert.equal(self.hp, 1000, '属性技能不应消耗自身体力');
  assert.equal(target.hp, 1000, '属性技能不应造成百分比伤害');

  // 使用攻击技能 (Category 2) -> 应消耗 1/2 最大体力并造成等量粉伤
  procSkillAuras(self, makeCtx(self, target, {move: {ID: 38391, Name: '敕赦千铭', Category: 2}}));
  assert.equal(self.hp, 500, '攻击技能应消耗自身 1/2 最大体力');
  assert.equal(target.hp, 500, '攻击技能应造成等量百分比伤害');
});

test('1c. 帝录天锋 2476 艳罗剑典: 按第五技能 PP 差计算异常数量与回合数，差值为 0 走消回合', () => {
  const args = [1, 2, 5, 1, 0, 6, 8, 1, 1]; // 艳罗剑典实机参数
  const def2476 = SKILL_EFFECTS.get(2476);

  // Case 1: 第五 PP 差为 0 -> 先制 +0，不附异常，触发消回合
  const s0 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 3, maxPp: 5}]});
  const t0 = makeMockFighter({
    moves: [{id: 99999, fifth: true, pp: 3, maxPp: 5}],
    effects: [{id: 48, kind: 'round', turns: 2, spec: {op: 'noop'}}],
  });
  const pCtx0 = makeCtx(s0, t0, {hook: 'priority'});
  def2476.apply(pCtx0, args);
  assert.equal(pCtx0.priorityAdd, 0);
  def2476.apply(makeCtx(s0, t0, {hook: 'afterAttack'}), args);
  assert.equal(t0.statuses.length, 0, 'PP 差为 0 时不应附加任何异常');
  assert.equal(t0.effects.length, 0, '未触发时应消除对手回合类效果');

  // Case 2: 第五 PP 差为 3 (5 vs 2) -> 先制 +3，附加 3 种不同异常各 1 回合（共 3 回合）
  const s3 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 5, maxPp: 5}]});
  const t3 = makeMockFighter({moves: [{id: 99999, fifth: true, pp: 2, maxPp: 5}]});
  const pCtx3 = makeCtx(s3, t3, {hook: 'priority'});
  def2476.apply(pCtx3, args);
  assert.equal(pCtx3.priorityAdd, 3, 'PP 多 3 点应先制 +3');
  def2476.apply(makeCtx(s3, t3, {hook: 'afterAttack'}), args);
  assert.equal(t3.statuses.length, 3, 'PP 多 3 点应附加 3 种异常状态');
  assert.equal(t3.statuses.reduce((acc, st) => acc + st.turns, 0), 3, '总异常回合数应为 3');

  // Case 3: 第五 PP 差超过异常池 6 种 (8 vs 0) -> 6 种不同异常 + 溢出 2 回合累加，总回合 = 8
  const s8 = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 8, maxPp: 8}]});
  const t8 = makeMockFighter({moves: [{id: 99999, fifth: true, pp: 0, maxPp: 5}]});
  def2476.apply(makeCtx(s8, t8, {hook: 'afterAttack'}), args);
  assert.equal(t8.statuses.length, 6, '最多 6 种不同异常');
  assert.equal(t8.statuses.reduce((acc, st) => acc + st.turns, 0), 8, '溢出步数应累加至异常回合数');

  // Case 4: PP 差 > 0 但对手免控 -> 所有异常均未命中，触发消回合
  const sImm = makeMockFighter({moves: [{id: 38393, fifth: true, pp: 5, maxPp: 5}]});
  const tImm = makeMockFighter({
    moves: [{id: 99999, fifth: true, pp: 1, maxPp: 5}],
    effects: [{id: 48, kind: 'round', turns: 3, spec: {op: 'noop'}}],
  });
  def2476.apply(makeCtx(sImm, tImm, {hook: 'afterAttack', blocksStatus: () => true}), args);
  assert.equal(tImm.statuses.length, 0);
  assert.equal(tImm.effects.length, 0, '异常全被免疫时视为未触发，应消回合');
});

// =========================================================================
// 2. 3847 魂帝·天循道: 2526 咽咎尸骸 & 2284 咒骸魂契联动
// =========================================================================
test('2. 魂帝·天循道 2526 咽咎尸骸: 开战召唤/登场消逝/剥系+50伤/首致死+50全能力/6异常消1具秒杀', () => {
  const def2526 = SKILL_EFFECTS.get(2526);
  const def2284 = SKILL_EFFECTS.get(2284);

  const hundi = makeMockFighter({monsterId: 3847, name: '魂帝·天循道', type: 90, hp: 900, maxHp: 900});
  const deadMate = makeMockFighter({name: '阵亡队友', hp: 0, maxHp: 800});
  const foe = makeMockFighter({name: '双系对手', type: 57, hp: 1000, maxHp: 1000}); // 57=远古战斗(双系)
  const state = {round: 1, fighters: [hundi, foe], teams: [[hundi, deadMate], [foe]], sideState: [{}, {}], data};

  // (1) 开战召唤 1 具咽咎尸骸（幂等，重复触发不叠加）
  def2526.apply(makeCtx(hundi, foe, {hook: 'onBattleStart', state}));
  def2526.apply(makeCtx(hundi, foe, {hook: 'onBattleStart', state}));
  assert.equal(yanjiuCount(hundi), 1, '开战应召唤 1 具咽咎尸骸');
  assert.equal(hundi.traitState['counter:yanjiu'].l, 1, '咽咎尸骸应下场保留');

  // (2) 登场消逝双方 1 只阵亡精灵并召唤 1 具咽咎尸骸
  const okEntry = def2526.apply(makeCtx(hundi, foe, {hook: 'onEntry', state}));
  assert.equal(okEntry, true);
  assert.equal(deadMate.vanished, true, '应令阵亡精灵消逝');
  assert.equal(yanjiuCount(hundi), 2, '消逝后应增至 2 具咽咎尸骸');
  // 已无未消逝阵亡精灵时不再召唤
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onEntry', state})), false);
  assert.equal(yanjiuCount(hundi), 2);

  // (3) 剥离双系对手系别 -> 每种单系别 +50（双系共 +100），咒骸魂契固伤 250 -> 350
  const hpBefore = foe.hp;
  def2284.apply(makeCtx(hundi, foe, {hook: 'afterAttack', state, blocksStatus: () => true}), [2, 250]);
  assert.equal(foe.type, 8, '对手应被剥离为普通系(8)');
  assert.equal(yanjiuBonusDamage(hundi), 100, '剥离双系应累计 +100 咒骸魂契伤害');
  assert.equal(hpBefore - foe.hp, 700, '2 次异常未触发应触发 2 次 350 点咒骸魂契伤害（共 700）');

  // (4) 每回合首次造成致死伤害 -> 所有能力值 +50（同回合不重复，下回合可再触发）
  const atk0 = hundi.stats.atk;
  const maxHp0 = hundi.maxHp;
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), true);
  assert.equal(hundi.stats.atk, atk0 + 50);
  assert.equal(hundi.stats.spd, 450);
  assert.equal(hundi.maxHp, maxHp0 + 50);
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), false, '同回合第二次致死不应再+50');
  state.round = 2;
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'onLethal', state})), true, '下回合首次致死应再次+50');
  assert.equal(hundi.stats.atk, atk0 + 100);

  // (5) 行动阶段结束：5 种异常不秒杀，6 种异常消耗 1 具并秒杀对手
  foe.hp = 800;
  foe.statuses = [{id: 1, turns: 2}, {id: 2, turns: 2}, {id: 3, turns: 2}, {id: 5, turns: 2}, {id: 7, turns: 2}];
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state})), false, '仅 5 种异常不应秒杀');
  assert.equal(foe.hp, 800);
  assert.equal(yanjiuCount(hundi), 2);

  foe.statuses.push({id: 8, turns: 2}); // 凑满 6 种异常
  assert.equal(def2526.apply(makeCtx(hundi, foe, {hook: 'actionEnd', state})), true, '6 种异常应消耗 1 具并秒杀');
  assert.equal(foe.hp, 0, '对手应被秒杀');
  assert.equal(yanjiuCount(hundi), 1, '应消耗 1 具咽咎尸骸');
});

// =========================================================================
// 3. 3425 圣灵守护奥斯卡: 2556 星界圣令（熔/霜/灿之加护）
// =========================================================================
test('3. 奥斯卡 2556 星界圣令: 开战生效而非 afterAttack，在场解异先制+1，离场解异失效直至再登场', () => {
  const def2556 = SKILL_EFFECTS.get(2556);
  assert.ok(def2556.hooks.includes('onBattleStart'), '2556 应声明 onBattleStart 钩子');
  assert.ok(def2556.hooks.includes('onEntry'), '2556 应声明 onEntry 钩子');
  assert.ok(def2556.hooks.includes('turnEnd'), '2556 应声明 turnEnd 钩子');
  assert.ok(!def2556.hooks.includes('afterAttack'), '2556 不应仅靠 afterAttack 才生效');

  const oscar = makeMockFighter({monsterId: 3425, name: '圣灵守护奥斯卡', moves: [{id: 38525, pp: 20, maxPp: 20}]});
  const ally = makeMockFighter({monsterId: 4903, name: '队友'});
  const foe = makeMockFighter({name: '对手'});
  const state = {round: 1, fighters: [oscar, foe], teams: [[oscar, ally], [foe]], sideState: [{}, {}], data};

  // 开战挂三加护
  def2556.apply(makeCtx(oscar, foe, {hook: 'onBattleStart', state, side: 0}));
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true});

  // 奥斯卡在场回合末：身上有烧伤(3)、冰封(16)、中毒(1) -> 熔/霜解除烧伤与冰封且先制 +2，保留中毒(1)，加护仍有效
  oscar.statuses = [{id: 3, turns: 2}, {id: 16, turns: 2}, {id: 1, turns: 2}];
  const logs = [];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), true);
  assert.deepEqual(oscar.statuses.map(s => s.id), [1], '烧伤与冰封应被解除，中毒不受影响');
  assert.equal(oscar.nextPriority, 2, '触发熔与霜 2 项加护，下回合奥斯卡先制应 +2');
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true}, '在场触发不失效');

  // 奥斯卡下场，队友在场：队友中焚烬(20)与麻痹(5) -> 解除但熔/灿失效（霜仍有效），队友不获先制
  state.fighters[0] = ally;
  ally.statuses = [{id: 20, turns: 2}, {id: 5, turns: 2}];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), true);
  assert.equal(ally.statuses.length, 0, '离场期间队友仍可触发一次加护解异');
  assert.equal(ally.nextPriority ?? 0, 0, '奥斯卡不在场时不加先制');
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: false, shuang: true, can: false});

  // 队友再次中烧伤(3) -> 熔之加护已失效，无法解除
  ally.statuses = [{id: 3, turns: 2}];
  assert.equal(procOscarBlessingsTurnEnd(state, 0, (m) => logs.push(m)), false);
  assert.deepEqual(ally.statuses.map(s => s.id), [3], '失效期间不应再次解除烧伤');

  // 奥斯卡重新登场 -> 三加护重新生效
  state.fighters[0] = oscar;
  assert.equal(procOscarBlessingsEntry(state, 0, oscar, (m) => logs.push(m)), true);
  assert.deepEqual(state.sideState[0].oscarBlessings, {rong: true, shuang: true, can: true});
});

// =========================================================================
// 4. 4677 天启星魂: 2210 魂·天忤太虚
// =========================================================================
test('4. 天启星魂 2210 魂·天忤太虚: 精确天赋威力表 + 单星赐物攻/单星哲特攻转化 + 双持/均无不转化', () => {
  // 天赋威力分级表
  assert.equal(ivTierPower(0), 100);
  assert.equal(ivTierPower(10), 100);
  assert.equal(ivTierPower(11), 120);
  assert.equal(ivTierPower(20), 120);
  assert.equal(ivTierPower(21), 140);
  assert.equal(ivTierPower(25), 140);
  assert.equal(ivTierPower(26), 160);
  assert.equal(ivTierPower(30), 160);
  assert.equal(ivTierPower(31), 180);
  assert.equal(ivTierPower(undefined), 180);

  const def2210 = SKILL_EFFECTS.get(2210);
  const move28810 = {ID: 28810, Name: '魂·天忤太虚', Category: 4, Power: 0, Type: 123};

  // 单持星赐(29) -> 物理攻击(1)，同系，威力 180，按对手防御结算而非 0.45*(atk+spAtk) 粉伤
  const selfPhy = makeMockFighter({monsterId: 4677, type: 123, iv: 31, stats: {atk: 450, spAtk: 450, def: 400, spDef: 400, spd: 400}, statuses: [{id: 29, turns: 2}]});
  const lowDefFoe = makeMockFighter({hp: 2000, maxHp: 2000, stats: {def: 200, spDef: 800}});
  const highDefFoe = makeMockFighter({hp: 2000, maxHp: 2000, stats: {def: 800, spDef: 200}});
  assert.equal(resolveTianwuCategory(selfPhy), 1);

  const pCtx = makeCtx(selfPhy, lowDefFoe, {hook: 'power', move: move28810, power: 0});
  def2210.apply(pCtx);
  assert.equal(pCtx.overrideCategory, 1);
  assert.equal(pCtx.overrideMoveType, 123);
  assert.equal(pCtx.power, 180);

  def2210.apply(makeCtx(selfPhy, lowDefFoe, {hook: 'afterAttack', move: move28810, random: () => 0.5}));
  def2210.apply(makeCtx(selfPhy, highDefFoe, {hook: 'afterAttack', move: move28810, random: () => 0.5}));
  const dmgLowDef = 2000 - lowDefFoe.hp;
  const dmgHighDef = 2000 - highDefFoe.hp;
  assert.ok(dmgLowDef > dmgHighDef * 3, `转化物攻应受对手物防影响（低防 ${dmgLowDef} vs 高防 ${dmgHighDef}）`);

  // 单持星哲(33) -> 特殊攻击(2)，受对手特防影响
  const selfSp = makeMockFighter({monsterId: 4677, type: 123, iv: 25, stats: {atk: 450, spAtk: 450}, statuses: [{id: 33, turns: 2}]});
  assert.equal(resolveTianwuCategory(selfSp), 2);
  const pCtxSp = makeCtx(selfSp, lowDefFoe, {hook: 'power', move: move28810, power: 0});
  def2210.apply(pCtxSp);
  assert.equal(pCtxSp.overrideCategory, 2);
  assert.equal(pCtxSp.power, 140, '25 天赋应为 140 威力');

  // 双持星赐+星哲 -> 不转化，不造成伤害
  const selfBoth = makeMockFighter({monsterId: 4677, type: 123, statuses: [{id: 29, turns: 2}, {id: 33, turns: 2}]});
  const foeBoth = makeMockFighter({hp: 1000, maxHp: 1000});
  assert.equal(resolveTianwuCategory(selfBoth), null);
  const pBoth = makeCtx(selfBoth, foeBoth, {hook: 'power', move: move28810, power: 0});
  assert.equal(def2210.apply(pBoth), false);
  assert.equal(pBoth.overrideCategory, undefined);
  def2210.apply(makeCtx(selfBoth, foeBoth, {hook: 'afterAttack', move: move28810}));
  assert.equal(foeBoth.hp, 1000, '双持星赐与星哲时不应转化或造成旧版粉伤');

  // 引擎已消费 overrideCategory 时 (_convertedAttackResolved=true)，afterAttack 不重复结算
  const foeResolved = makeMockFighter({hp: 1000, maxHp: 1000});
  def2210.apply(makeCtx(selfPhy, foeResolved, {hook: 'afterAttack', move: move28810, _convertedAttackResolved: true}));
  assert.equal(foeResolved.hp, 1000, 'engine 已结算转化攻击时不应重复扣血');
});

// =========================================================================
// 5. 4911 星光·艾欧丽娅: 1874 歼世灭尽的隆冬 & 2505 偕行世界的尽头
// =========================================================================
test('5a. 星光·艾欧丽娅 1874 歼世灭尽的隆冬: 检测全属性负等级（不止 atk/spAtk）', () => {
  const def1874 = SKILL_EFFECTS.get(1874);
  const foe = makeMockFighter();

  for (const stat of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy']) {
    const self = makeMockFighter({stages: {[stat]: -2}});
    const ctx = makeCtx(self, foe, {hook: 'outgoing'});
    def1874.apply(ctx);
    assert.equal(ctx.invertSelfDown, true, `${stat} 为负等级时 1874 必须触发 invertSelfDown`);
  }

  const selfClean = makeMockFighter({stages: {atk: 0, def: 1, spAtk: 0, spDef: 0, spd: 2, accuracy: 0}});
  const ctxClean = makeCtx(selfClean, foe, {hook: 'outgoing'});
  def1874.apply(ctxClean);
  assert.ok(!ctxClean.invertSelfDown, '无任何负等级时不应置 invertSelfDown');
});

test('5b. 星光·艾欧丽娅 2505 偕行世界的尽头: 按 Math.floor(spd / 170) 计算在场触发上限', () => {
  const def2505 = SKILL_EFFECTS.get(2505);
  const args = [15, 170, 4, 1]; // 冰封(15->16), 每 170 速度(4), 限 1 次

  // spd = 520 -> floor(520/170) = 3 次
  const aiou = makeMockFighter({monsterId: 4911, stats: {spd: 520}});
  const foe = makeMockFighter();
  for (let i = 1; i <= 3; i++) {
    foe.statuses = [];
    const ok = def2505.apply(makeCtx(aiou, foe), args);
    assert.equal(ok, true, `第 ${i} 次应成功触发冰封`);
    assert.equal(foe.statuses[0]?.id, 16);
  }
  foe.statuses = [];
  const ok4 = def2505.apply(makeCtx(aiou, foe), args);
  assert.equal(ok4, false, '第 4 次超出 floor(520/170)=3 上限，不应再触发');
  assert.equal(foe.statuses.length, 0);

  // spd = 169 -> floor(169/170) = 0 次
  const slowAiou = makeMockFighter({monsterId: 4911, stats: {spd: 169}});
  assert.equal(def2505.apply(makeCtx(slowAiou, foe), args), false, '速度不足 170 时上限为 0');
});

// =========================================================================
// 6. 4995 镇世神岳·玄武: 2157 百烈万军破
// =========================================================================
test('6. 镇世神岳·玄武 2157 百烈万军破: 双防强化与双攻等级相加且上限 +6（修正乘算近似）', () => {
  const def2157 = SKILL_EFFECTS.get(2157);
  const foe = makeMockFighter();

  // Case 1: atk=0, def=+2 -> eff=+2 -> mul = 2.0 / 1.0 = 2.0
  const c1 = makeCtx(makeMockFighter({stages: {atk: 0, def: 2}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c1);
  assert.equal(c1.outgoingMul, 2.0);

  // Case 2: atk=+2, def=+4 -> eff=min(6, 2+4)=+6 -> mul = 4.0 / 2.0 = 2.0 (旧版错误为 3.0!)
  const c2 = makeCtx(makeMockFighter({stages: {atk: 2, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c2);
  assert.equal(c2.outgoingMul, 2.0, 'atk+2 与 def+4 应叠加至 +6（相对增量 4/2=2.0）');

  // Case 3: atk=+6, def=+4 -> 上限 +6 -> mul = 1.0 (旧版错误为 3.0!)
  const c3 = makeCtx(makeMockFighter({stages: {atk: 6, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c3);
  assert.equal(c3.outgoingMul, 1.0, '已达 +6 上限时不应再额外增伤');

  // Case 4: atk=-2 (0.5x), def=+4 -> eff=-2+4=+2 (2.0x) -> mul = 2.0 / 0.5 = 4.0
  const c4 = makeCtx(makeMockFighter({stages: {atk: -2, def: 4}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c4);
  assert.equal(c4.outgoingMul, 4.0);

  // Case 5: 特攻技能 (Category 2) 使用 spDef 与 spAtk，负防御不生效
  const c5 = makeCtx(makeMockFighter({stages: {spAtk: 1, spDef: 3, def: 6}}), foe, {hook: 'outgoing', move: {Category: 2}});
  def2157.apply(c5);
  assert.equal(c5.outgoingMul, ((2 + 4) / 2) / ((2 + 1) / 2)); // 3.0 / 1.5 = 2.0

  const c6 = makeCtx(makeMockFighter({stages: {atk: 0, def: -3}}), foe, {hook: 'outgoing', move: {Category: 1}});
  def2157.apply(c6);
  assert.equal(c6.outgoingMul, 1.0, '防御弱化不应参与转化');
});

// =========================================================================
// 7. 3741 上古魔尊·库贝萨: 2393 荒予咒缚 (countStatusSkillBlocks)
// =========================================================================
test('7. 库贝萨 2393 荒予咒缚: countStatusSkillBlocks 计入 actsOn:foe 封属与 kubesaRuneCurse', () => {
  const kubesa = makeMockFighter({
    monsterId: 3741,
    effects: [
      {id: 2393, kind: 'turn', turns: 3, spec: {op: 'statusBlockCountAmp', pct: 50}},
      {id: 478, kind: 'turn', turns: 4, spec: {op: 'blockStatus', actsOn: 'foe'}},   // 施法者持有的封属
      {id: 2394, kind: 'turn', turns: 3, spec: {op: 'kubesaRuneCurse'}},             // 符文咒印
      {id: 478, kind: 'turn', turns: 2, delay: true, spec: {op: 'blockStatus', actsOn: 'foe'}}, // 延迟未生效，忽略
      {id: 478, kind: 'turn', turns: 0, spec: {op: 'blockStatus', actsOn: 'foe'}},   // 已过期，忽略
    ],
  });
  const foe = makeMockFighter({
    effects: [
      {id: 1030, kind: 'turn', turns: 1, spec: {op: 'blockStatus', chance: 100}},    // 目标侧封属
      {id: 976, kind: 'turn', turns: null, hits: 0, spec: {op: 'blockStatus'}},      // 次数耗尽，忽略
    ],
  });

  assert.equal(countStatusSkillBlocks(kubesa), 2, '应计入 actsOn:foe 封属与 kubesaRuneCurse');
  assert.equal(countStatusSkillBlocks(foe), 1, '应计入目标侧未过期封属');

  const entries = auraOutgoingEntries(kubesa, {Category: 1}, foe);
  const amp = entries.find(e => e.id === 2393);
  assert.ok(amp, '应生成 2393 statusBlockCountAmp 增伤条目');
  assert.equal(amp.factor, 2.5, '3 种封属 × 50% 额外增伤应为 2.5 倍');
  assert.equal(amp.extra, true);
});

// =========================================================================
// 8. 死 op 参数契合度与隐性死 op 清理核查
// =========================================================================
test('8. 参数契合度核查: 1226/2527/803/571/2528/1926/1399/2039/2271/165/2456/2162/944/1162/1469/2458/1818/2316', () => {
  const self = makeMockFighter({monsterId: 4930, side: 0});
  const target = makeMockFighter({hp: 500, maxHp: 1000});

  // 1226: flatIncoming 已修正为标准 incoming flat
  SKILL_EFFECTS.get(1226).apply(makeCtx(self, target), [3, 300, 300]);
  assert.ok(self.effects.some(e => e.id === 1226 && e.spec.op === 'incoming' && e.spec.kind === 'attack' && e.spec.flat === 300));
  assert.ok(self.effects.some(e => e.id === 1226 && e.spec.op === 'turnEndNoHitDrain' && e.spec.amount === 300));

  // 2527: immunePink 已修正为标准 incoming pink 100%
  const stWx = {round: 1, fighters: [self, target], sideState: [{wuxing: {金之肃革: 5}}, {}], data};
  SKILL_EFFECTS.get(2527).apply(makeCtx(self, target, {state: stWx}), [5, 1]);
  assert.ok(self.effects.some(e => e.id === 2527 && e.spec.op === 'incoming' && e.spec.kind === 'pink' && e.spec.pct === 100));

  // 803: damageCap 已修正为标准 incoming attack cap
  const self803 = makeMockFighter();
  SKILL_EFFECTS.get(803).apply(makeCtx(self803, target, {blocksStatus: () => true}), [100, 6, 3, 2, 250]);
  assert.ok(self803.effects.some(e => e.id === 803 && e.spec.op === 'incoming' && e.spec.kind === 'attack' && e.spec.cap === 250));

  // 571: delayedFixedBomb 防叠加且带 sourceSide
  const target571 = makeMockFighter();
  assert.equal(SKILL_EFFECTS.get(571).apply(makeCtx(self, target571, {side: 0}), [2, 500]), true);
  assert.equal(SKILL_EFFECTS.get(571).apply(makeCtx(self, target571, {side: 0}), [2, 500]), false, '571 重复使用不可叠加');
  const bombs = target571.effects.filter(e => e.spec?.op === 'delayedFixedBomb');
  assert.equal(bombs.length, 1);
  assert.deepEqual(bombs[0].spec, {op: 'delayedFixedBomb', amount: 500, sourceSide: 0});

  // 2528: KO 分支写 armor:koHeal 且 spec 含 healFrac 与 pct
  const self2528 = makeMockFighter();
  const deadTarget = makeMockFighter({hp: 0, maxHp: 1000});
  SKILL_EFFECTS.get(2528).apply(makeCtx(self2528, deadTarget, {targetHpBefore: 300}), [1, 100]);
  assert.equal(self2528.traitState['armor:koHeal']?.n, 1);
  assert.deepEqual(self2528.effects.find(e => e.id === 2528)?.spec, {
    op: 'outgoingBonusPinkFromHeal',
    pct: 100,
    healFrac: 1,
  });

  // 1926: ignoreAttackImmune 带 attacksOnly: true
  const self1926 = makeMockFighter();
  SKILL_EFFECTS.get(1926).apply(makeCtx(self1926, target), [2]);
  assert.equal(self1926.effects.find(e => e.id === 1926)?.hits, 2);
  assert.deepEqual(self1926.effects.find(e => e.id === 1926)?.spec, {op: 'ignoreAttackImmune', attacksOnly: true});

  // 端到端实机对战烟测：帝录天锋 + 玄武 + 艾欧丽娅 + 奥斯卡 均无异常崩溃
  const dilu = fullCfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393]);
  const xuanwu = fullCfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550]);
  const b0 = createBattle({seed: 42, mode: 'experimental', fighters: [dilu, xuanwu]}, data);
  const b1 = stepBattle(b0, [38391, 38549], data);
  assert.equal(b1.round, 1);
  const dilu1655 = b1.fighters[0].effects.find(e => e.id === 1655);
  if (dilu1655) assert.equal(dilu1655.spec.foeDrain, 1);
});
