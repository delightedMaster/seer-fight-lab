import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {applySkillHook, movePriorityAdd, procTriggers, procTurnEndEffects, statusMoveBlockedByAura} from './effects/registry.mjs';
import {shentuLayers} from './effects/meta-batch1b.mjs';
import {chiyongLayers} from './effects/meta-batch2b.mjs';
import {
  hasHeroPrecept, applyHeroPreceptChance, effectiveCharacteristicChance,
} from './equipment/characteristics.mjs';
import {peakResistance, statusResistancePct} from './resistance.mjs';
import {
  lianzhuLayers, gainLianzhu, notifyBenchTargetedActive,
  chenlvCount, leichenCount, gainChenlv,
} from './effects/meta-batch3b.mjs';
import {isHealBlocked} from './traits/engine-ops.mjs';
import {hasLeijie, hasStatusImmunity} from './statuses.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'hp'};

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    ...(soulId ? {soul: {mode: 'model', id: soulId}} : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. 3311 圣光灵神 (2468 神诏之诀别): 1~7 层完整效果
// ---------------------------------------------------------------------------
test('1. 3311 圣光灵神 (2468 神诏之诀别): 1~7 层完整威力、先制与子效果逐层生效', () => {
  const mkCtx = (layers, overrides = {}) => {
    const self = {
      monsterId: 3311, name: '圣光灵神', hp: 600, maxHp: 800,
      stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
      effects: [], statuses: [], moves: [],
      traitState: {'counter:shentu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers}},
    };
    const target = {
      monsterId: 3056, name: '目标', hp: 800, maxHp: 800,
      stages: {atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
      effects: [{id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'}],
      statuses: [], moves: [], lastDamageDealt: 180,
    };
    const logs = [];
    const ctx = {
      self, target, round: 1, power: 0, priorityAdd: 0,
      foeCounters: false, targetHpBefore: target.hp,
      random: () => 0.1,
      log: m => logs.push(m),
      hurt: (_f, n) => n,
      applyPink: (_f, n) => Math.max(0, Math.floor(n)),
      damage: (f, n) => { const d = Math.min(f.hp, Math.max(0, Math.floor(n))); f.hp -= d; return d; },
      heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.max(0, Math.floor(n))); f.hp += g; return g; },
      clearRound: (f) => {
        const c = (f.effects || []).filter(e => e.kind === 'round').length;
        f.effects = (f.effects || []).filter(e => e.kind !== 'round');
        return {cleared: c, blocked: false};
      },
      canStage: () => true,
      createRound: (id, args) => ({id, kind: 'round', turns: args[0], hits: null, shield: null, bind: 'self'}),
      ...overrides,
    };
    return {self, target, ctx, logs};
  };

  // Layer 1 (辟邪斩): 2回合免疫异常 + 消强; power = floor(90*0.25) = 22
  {
    const {self, target, ctx} = mkCtx(1);
    applySkillHook('power', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.power, 22);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.stages.atk, 0, '1层 辟邪斩 消除对手能力提升');
    const imm = self.effects.find(e => e.id === 48);
    assert.ok(imm && imm.kind === 'round' && imm.turns === 2, '1层 辟邪斩 付与 2 回合免疫异常');
  }

  // Layer 2 (圣世锋芒斩): 对手疲惫(id=6)时威力翻倍; base = floor((90+150)*0.25) = 60 -> 120
  {
    const {ctx} = mkCtx(2);
    applySkillHook('power', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.power, 60, '对手未疲惫时 2 层威力为 60');

    const {ctx: ctxTired, target: t2} = mkCtx(2);
    t2.statuses.push({id: 6, turns: 2}); // 疲惫
    applySkillHook('power', [{id: 2468, args: []}], ctxTired);
    assert.equal(ctxTired.power, 120, '2层 圣世锋芒斩 对手疲惫时威力翻倍至 120');
  }

  // Layer 3 (神圣领域): 433 每回合攻/速/命+1 + 491 2回合减伤50% + 690 下3回合强消封属
  {
    const {self, ctx} = mkCtx(3);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(self.stages.atk, 1, '3层 神圣领域 433 立即攻+1');
    assert.equal(self.stages.spd, 1, '3层 神圣领域 433 立即速+1');
    assert.equal(self.stages.accuracy, 1, '3层 神圣领域 433 立即命+1');
    assert.equal(self.stages.def, 0, '3层 433 不应提升防御');
    assert.ok(self.effects.some(e => e.id === 433 && e.turns === 3 && e.spec?.op === 'stageVec'), '3层挂 433 回合光环');
    assert.ok(self.effects.some(e => e.id === 491 && e.turns === 2 && e.spec?.pct === 50), '3层挂 491 减伤 50%');
    assert.ok(self.effects.some(e => e.id === 690 && e.delay === 1 && e.turns === 3 && e.spec?.op === 'onStatUpClearedBlockStatusSkill'), '3层挂 690 下3回合强消封属');
  }

  // Layer 4 (诛魔杀阵): 610 天敌先制+1 + 807 附加对手上次伤害等额固伤 + 776 下2回合攻伤翻倍
  {
    const {self, target, ctx} = mkCtx(4, {foeCounters: true});
    applySkillHook('priority', [{id: 2468, args: []}], ctx);
    assert.equal(ctx.priorityAdd, 1, '4层 诛魔杀阵 610 遇到天敌先制+1');
    const hpBefore = target.hp;
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.hp, hpBefore - 180, '4层 807 附加对手上次伤害 180 点固伤');
    assert.ok(self.effects.some(e => e.id === 776 && e.delay === 1 && e.turns === 2 && e.spec?.op === 'outgoingMul' && e.spec.a === 2), '4层 776 挂下2回合攻伤翻倍');
  }

  // Layer 5 (光辉审判): 125 2回合伤上限250 + 626 仅随机1项能力+1（非全属性+1）
  {
    const {self, ctx} = mkCtx(5);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.ok(self.effects.some(e => e.id === 125 && e.turns === 2 && e.spec?.cap === 250), '5层 125 挂2回合250伤上限');
    // 3层433加了攻/速/命共3级，5层626额外仅+1级，总计+4（若误用buffAll则是3+6=9）
    const totalStages = Object.values(self.stages).reduce((s, v) => s + v, 0);
    assert.equal(totalStages, 4, `5层 626 应仅随机1项+1（总计4级），实际 ${totalStages}`);
  }

  // Layer 6 (王凌盛世): 1124 消回合成功下2回合额外增伤100% + 48 3回合免疫异常
  {
    const {self, target, ctx} = mkCtx(6);
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.equal(target.effects.filter(e => e.kind === 'round').length, 0, '6层 1124 消除对手回合类效果');
    assert.ok(self.effects.some(e => e.id === 1124 && e.delay === 1 && e.turns === 2 && e.spec?.op === 'outgoingMul' && e.spec.extra === true), '6层 1124 挂下2回合额外增伤100%');
    const imm = self.effects.find(e => e.id === 48);
    assert.equal(imm?.turns, 3, '6层 王凌盛世 将 48 免控刷新为 3 回合');
  }

  // Layer 7 (神诏之救赎): 679 3回合禁疗 + 523 攻+1 + 1128 击败令对手下1次攻技无效
  {
    const {self, target, ctx} = mkCtx(7);
    target.hp = 0; // simulated KO
    ctx.targetHpBefore = 200;
    applySkillHook('afterAttack', [{id: 2468, args: []}], ctx);
    assert.ok(target.effects.some(e => e.id === 679 && e.turns === 3 && e.spec?.op === 'healBlock'), '7层 679 挂3回合禁疗');
    assert.ok(self.stages.atk >= 2, '7层 523 在 433(+1) 基础上再攻击+1');
    assert.ok(self.effects.some(e => e.id === 1128 && e.countBased && e.spec?.op === 'blockAttack' && e.spec.actsOn === 'foe' && e.spec.left === 1), '7层 1128 击败令对手下1次攻击技无效');
  }
});

// ---------------------------------------------------------------------------
// 2. 3896 伽玛星魂 (1470 魂·十重次元): 31 满天赋威力 180
// ---------------------------------------------------------------------------
test('2. 3896 伽玛星魂 (1470 魂·十重次元): 31满天赋威力修正为 180', () => {
  const ctx31 = {self: {iv: 31}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctx31);
  assert.equal(ctx31.power, 180, 'IV=31 时 1470 威力应为 180');

  const ctxDefault = {self: {}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctxDefault);
  assert.equal(ctxDefault.power, 180, '默认满天赋时 1470 威力应为 180');

  const ctx15 = {self: {iv: 15}, power: 0};
  applySkillHook('power', [{id: 1470, args: []}], ctx15);
  assert.equal(ctx15.power, Math.floor((180 * 15) / 31), '低天赋按 180*iv/31 线性缩放');
});

// ---------------------------------------------------------------------------
// 3. 4500 武心婵 (1995 婵·命定星缘): 解放三色龙鳞同步挂 lockStatUp & lockStatDown
// ---------------------------------------------------------------------------
test('3. 4500 武心婵 (1995 婵·命定星缘): 解放三色龙鳞同步挂 lockStatUp 与 lockStatDown，且不与白色龙鳞冲突', () => {
  const self = {
    monsterId: 4500, name: '武心婵', hp: 800, maxHp: 800,
    stages: {atk: 1, def: 1, spAtk: 1, spDef: 1, spd: 1, accuracy: 0},
    effects: [], statuses: [],
    // bits 1|2|4|8 (tri=3 + white=true with l=3)
    traitState: {'wuxin:scales': {k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 15}},
  };
  const target = {
    monsterId: 3056, name: '对手', hp: 800, maxHp: 800,
    stages: {atk: -1, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const ctx = {
    self, target, round: 1, random: () => 0.1, log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    canStage: () => true,
  };
  applySkillHook('afterAttack', [{id: 1995, args: []}], ctx);

  assert.ok(self.effects.some(e => e.id === 821 && e.turns === 3), '应保留 3 回合 id:821 回合保护');
  assert.ok(self.effects.some(e => e.spec?.op === 'lockStatUp' && e.turns === 3), '应挂 3 回合 spec.op=lockStatUp');
  assert.ok(target.effects.some(e => e.spec?.op === 'lockStatDown' && e.turns === 3), '应对对手挂 3 回合 spec.op=lockStatDown');
  assert.ok(self.effects.some(e => e.spec?.op === 'outgoingMul' && e.spec.a === 2 && e.hits === 1), '白色龙鳞下次攻伤翻倍与 lockStatUp 共存');
});

// ---------------------------------------------------------------------------
// 4. 4643 蓓丽安特 (2169 星河入眸): 非控星执分支同步挂 lockStatUp
// ---------------------------------------------------------------------------
test('4. 4643 蓓丽安特 (2169 星河入眸): 非控星执分支挂 lockStatUp，控制星执分支强化翻倍不挂 lockStatUp', () => {
  // 非控制类异常 (中毒 id=1)
  const selfNonCtrl = {
    monsterId: 4643, name: '蓓丽安特', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const stateNonCtrl = {fighters: [selfNonCtrl, {}], sideState: [{starKeeper: {recordedStatusId: 1}}, {}]};
  applySkillHook('afterAttack', [{id: 2169, args: [1, 3]}], {
    self: selfNonCtrl, target: {}, side: 0, state: stateNonCtrl,
    round: 1, random: () => 0.5, log: () => {}, canStage: () => true,
  });
  assert.equal(selfNonCtrl.stages.atk, 1, '非控星执全属性+1');
  assert.ok(selfNonCtrl.effects.some(e => e.spec?.op === 'lockStatUp' && e.turns === 3), '非控星执应挂 3 回合 lockStatUp');

  // 控制类异常 (睡眠 id=8)
  const selfCtrl = {
    monsterId: 4643, name: '蓓丽安特', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  };
  const stateCtrl = {fighters: [selfCtrl, {}], sideState: [{starKeeper: {recordedStatusId: 8}}, {}]};
  applySkillHook('afterAttack', [{id: 2169, args: [1, 3]}], {
    self: selfCtrl, target: {}, side: 0, state: stateCtrl,
    round: 1, random: () => 0.5, log: () => {}, canStage: () => true,
  });
  assert.equal(selfCtrl.stages.atk, 2, '控制星执全属性翻倍 +2');
  assert.equal(selfCtrl.effects.some(e => e.spec?.op === 'lockStatUp'), false, '控制星执分支不应挂 lockStatUp');
});

// ---------------------------------------------------------------------------
// 5. 3711 圣光莫妮卡 (1047 拈花一笑): 调用 consumeStatusChanceBoost 接入秘咒宝石
// ---------------------------------------------------------------------------
test('5. 3711 圣光莫妮卡 (1047 拈花一笑): 秘咒宝石将 80% 睡眠拉满至 100%', () => {
  const mkTarget = () => ({
    monsterId: 1, name: '靶子', hp: 900, maxHp: 900,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [],
  });

  // 持有秘咒宝石加成 (nextStatusBoost: minChance=50, boostPct=20)，即使 random()=0.95 (>0.80) 也 100% 触发睡眠
  const selfBoosted = {
    monsterId: 3711, name: '圣光莫妮卡', hp: 600, maxHp: 900,
    nextStatusBoost: {minChance: 50, boostPct: 20},
    effects: [],
    statuses: [],
  };
  const t1 = mkTarget();
  applySkillHook('afterAttack', [{id: 1047, args: [80, 8, 3]}], {
    self: selfBoosted, target: t1, round: 1,
    random: () => 0.95,
    log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.floor(n)); f.hp += g; return g; },
  });
  assert.ok(t1.statuses.some(s => s.id === 8), '秘咒加成后 80%+20%=100% 应必定令对手睡眠');
  assert.equal(selfBoosted.nextStatusBoost, null, '秘咒加成应被 consumeStatusChanceBoost 消费');

  // 无秘咒加成、random()=0.95 时睡眠未触发，走 1/3 吸体分支
  const selfPlain = {monsterId: 3711, name: '圣光莫妮卡', hp: 600, maxHp: 900, effects: [], statuses: []};
  const t2 = mkTarget();
  applySkillHook('afterAttack', [{id: 1047, args: [80, 8, 3]}], {
    self: selfPlain, target: t2, round: 1,
    random: () => 0.95,
    log: () => {},
    applyPink: (_f, n) => Math.max(0, Math.floor(n)),
    damage: (f, n) => { const d = Math.min(f.hp, Math.floor(n)); f.hp -= d; return d; },
    heal: (f, n) => { const g = Math.min(f.maxHp - f.hp, Math.floor(n)); f.hp += g; return g; },
  });
  assert.equal(t2.statuses.some(s => s.id === 8), false, '无加成且 0.95>0.80 时睡眠未触发');
  assert.equal(t2.hp, 600, '睡眠未触发应吸取对手 1/3 最大体力 (300)');
});

// ---------------------------------------------------------------------------
// 6. 4676 神觉·米斯蒂克 (2212 / 2214 / 1827)
// ---------------------------------------------------------------------------
test('6a. 4676 神觉·米斯蒂克 (2212 溃梦灵言): Power>150 抵挡当次攻击；Power<=150 令对手疲惫', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511], {
    stats: {hp: 1000, atk: 200, def: 200, spAtk: 300, spDef: 200, spd: 400},
  });
  // 圣甲·盖亚 19369 (Power=160) & 19366 (Power=85)
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 400, def: 200, spAtk: 200, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 7, mode: 'experimental', fighters: [mystic, foe]}, data);

  // Round 1: 米斯蒂克先手开 37509 溃梦灵言 (2212: 3回合 Power<=150 疲惫，未触发抵挡当次攻击)，对手出 19369 (Power=160 > 150)
  const b1 = stepBattle(b0, [37509, 19369], data);
  assert.equal(b1.fighters[0].hp, 1000, '对手使用 Power=160 (>150) 攻击技能时应被溃梦灵言抵挡，米斯蒂克 0 伤');
  assert.ok(b1.events.some(e => e.text.includes('溃梦灵言') && e.text.includes('抵挡')), '应记录溃梦灵言抵挡日志');

  // Round 2: 对手改用 Power=85 (<=150) 19366 -> 触发疲惫(id=6)
  const b2 = stepBattle(b1, [wait, 19366], data);
  assert.ok(b2.fighters[1].statuses.some(s => s.id === 6), '对手使用 Power<=150 攻击技能时应陷入疲惫');
});

test('6b. 4676 神觉·米斯蒂克 (2214 王·御影神罚): 仅统计与清零攻击技能 (Category !== 4)', () => {
  const self = {monsterId: 4676, name: '米斯蒂克', effects: [], statuses: []};
  const target = {
    monsterId: 3056, name: '对手', hp: 800, maxHp: 800,
    traitState: {'counter:chiyong': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}},
    moves: [
      {id: 1, pp: 5, maxPp: 5, _cat: 1}, // 仅 1 个有 PP 的攻击技
      {id: 2, pp: 5, maxPp: 5, _cat: 4}, // 属性技不应计入
      {id: 3, pp: 5, maxPp: 5, _cat: 4}, // 属性技不应计入
      {id: 4, pp: 0, maxPp: 5, _cat: 2}, // 0 PP 攻击技
    ],
  };
  assert.equal(chiyongLayers(target), 2);
  const ctx = {self, target, ampAddPct: 0, random: () => 0.2, log: () => {}};
  applySkillHook('outgoing', [{id: 2214, args: [100]}], ctx);
  assert.equal(ctx.ampAddPct, 100, '对手仅有 1 个有 PP 攻击技 (< 2层蚩庸)，应触发 +100% 增伤');

  applySkillHook('afterAttack', [{id: 2214, args: [100]}], ctx);
  assert.equal(target.moves[0].pp, 0, '攻击技 PP 应被清零');
  assert.equal(target.moves[1].pp, 5, '属性技 (Category 4) PP 不应被清零');
  assert.equal(target.moves[2].pp, 5, '属性技 (Category 4) PP 不应被清零');
});

test('6c. 4676 神觉·米斯蒂克 (1827 王·御影神罚): 击败后封属作用于对手下只登场精灵而非已死目标', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511], {
    stats: {hp: 1000, atk: 200, def: 200, spAtk: 500, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 100, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100},
  });
  const foe2 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 900, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 19, mode: 'experimental', teams: [[mystic], [foe1, foe2]]}, data);
  // 防止圣甲·盖亚死后反杀触发干扰
  b0.fighters[1].traits = [];
  b0.fighters[1].hp = 10;

  // Round 1: 米斯蒂克用 37511 (含 1827 [1]) 击杀 foe1
  const b1 = stepBattle(b0, [37511, wait], data);
  assert.equal(b1.fighters[1].hp, 0, 'foe1 应被击杀');
  assert.equal(b1.phase, 'switch');
  assert.ok(
    b1.fighters[0].effects.some(e => e.id === 1827 && e.countBased && e.spec?.op === 'blockStatus' && e.spec.actsOn === 'foe' && e.spec.left === 1),
    '1827 应挂在施法者米斯蒂克身上 (actsOn: foe, left: 1)，而非已死目标',
  );

  // foe2 换上后使用属性技 24779 -> 应被 1827 封属拦截！
  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  // 清掉米斯蒂克魂印开场的回合封属（如有），专注测试 1827 次数封属
  b2.fighters[0].effects = b2.fighters[0].effects.filter(e => e.id === 1827);
  b2.fighters[1].effects = [];
  const statusMove = data.moves.find(m => m.ID === 24779);
  assert.equal(Number(statusMove.Category), 4);
  const logs = [];
  const blocked1 = statusMoveBlockedByAura(b2.fighters[1], statusMove, () => 0.5, m => logs.push(m), b2.fighters[0]);
  assert.equal(blocked1, true, '对手下只登场精灵首次属性技应被 1827 拦截');
  const blocked2 = statusMoveBlockedByAura(b2.fighters[1], statusMove, () => 0.5, m => logs.push(m), b2.fighters[0]);
  assert.equal(blocked2, false, '1827 为 1 次消耗型，第 2 次属性技不再被拦截');
});

// ---------------------------------------------------------------------------
// 7. 4800 无极圣武 (2344 耀武辉遗 / 英雄之诫): 特性概率极化 + 最高异常抗性100% + 失去全免抗性
// ---------------------------------------------------------------------------
test('7. 4800 无极圣武 (2344 耀武辉遗): 英雄之诫补齐特性概率≤50%→0%/>50%→100%与失去全免抗性', () => {
  const wuji = fullCfg(4800, 'effectIcon:2009', [29149, 29150, 38087, 38103, 38088]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369], {
    characteristic: 'shunsha', // 3% 瞬杀 (<=50%)
    resistance: peakResistance({primary: '睡眠', primaryPct: 55, secondary: '疲惫', secondaryPct: 18, otherPct: 5}),
  });
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 42, mode: 'experimental', teams: [[wuji, mate], [foe]]}, data);

  // 释放 38087 (2344 耀武辉遗)
  const b1 = stepBattle(b0, [38087, wait], data);
  const buffedMate = b1.teams[0][1];
  assert.equal(hasHeroPrecept(buffedMate), true, '队友应获得下场保留的「英雄之诫」标记');
  assert.equal(effectiveCharacteristicChance(buffedMate, b1, 0), 0, '特性概率 3% (<=50%) 应降至 0%');
  assert.equal(applyHeroPreceptChance(buffedMate, 50), 0, '边界 50% 应降至 0%');
  assert.equal(applyHeroPreceptChance(buffedMate, 51), 100, '高于 50% (51%) 应提升至 100%');

  // 抗性：最高项(睡眠 id=8) 100%，次项(疲惫 id=6) 仍 18%，全免抗性(如麻痹 id=5) 降至 0%
  assert.equal(buffedMate.resistance.primaryPct, 100, '最高异常抗性提升至 100%');
  assert.equal(buffedMate.resistance.otherPct, 0, '失去全免抗性 (otherPct=0)');
  assert.equal(statusResistancePct(buffedMate, 8), 100, '主抗睡眠 100%');
  assert.equal(statusResistancePct(buffedMate, 6), 18, '副抗疲惫保持 18%');
  assert.equal(statusResistancePct(buffedMate, 5), 0, '非主/副抗异常失去全免抗性 (0%)');
});

// ---------------------------------------------------------------------------
// 8. 4950 帝皇之戎 (2584 钺·破夜黎明 & 38568 counter:lianzhu 闭环)
// ---------------------------------------------------------------------------
test('8a. 4950 帝皇之戎 (2584 钺·破夜黎明): 击败对手召唤瀚宇星皇，消费星皇之赐×2与常驻星皇之佑', () => {
  const dh = fullCfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1000, atk: 500, def: 200, spAtk: 100, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 50, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100},
  });
  const foe2 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 13, mode: 'experimental', teams: [[dh], [foe1, foe2]]}, data);
  b0.fighters[1].hp = 10;

  // Round 1: 帝皇之戎用 38567 (2584) 击杀 foe1 -> 触发瀚宇星皇支援
  const b1 = stepBattle(b0, [38567, wait], data);
  assert.equal(b1.fighters[0].traitState?.['dihuang:starEmperorJoined']?.a, 1, '应写入 dihuang:starEmperorJoined');
  assert.equal(hasStatusImmunity(b1.fighters[0]), true, '星皇之佑应提供常驻异常免疫');
  assert.ok(b1.fighters[0].effects.some(e => e.spec?.op === 'statDownImmune' && e.turns == null), '星皇之佑应提供常驻能力下降免疫');

  // foe2 换上后，令帝皇之戎残血 500/1000，使用技能后星皇之赐×2 应恢复 1/4 maxHp = 250！
  const b2 = stepBattle(b1, [null, {type: 'switch', slot: 1}], data);
  b2.fighters[0].hp = 500;
  const b3 = stepBattle(b2, [29467, wait], data); // 使用属性技 29467 (不带自身吸血，纯测星皇之赐)
  assert.ok(b3.fighters[0].hp >= 750, `星皇之赐×2 应至少恢复 1/4 maxHp (250)，实际 hp=${b3.fighters[0].hp}`);
  assert.ok(b3.events.some(e => e.text.includes('星皇之赐')), '应记录星皇之赐消费日志');
});

test('8b. 4950 帝皇之戎 (38568 & counter:lianzhu): 讨触发场下连诛写入、攻击波及场下1/8真伤、场上禁疗与2585消费闭环', () => {
  const dh = fullCfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 400},
  });
  const foe1 = fullCfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const foeBench = fullCfg(3516, 'effectIcon:1985', [25872, 25873, 31528, 31527, 38010], {
    stats: {hp: 800, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
  });
  const b0 = createBattle({seed: 14, mode: 'experimental', teams: [[dh], [foe1, foeBench]]}, data);
  // 给场下混沌地王 1 层封邪之嶂，使其对在场队友产生场下支援
  b0.teams[1][1].traitState = {'counter:fengxie': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};

  // Round 1: 帝皇之戎使用 38568 命中 foe1 -> 魂印挂「讨」；回合末场下支援触发讨 -> foeBench 获得 1 层「连诛」!
  const b1 = stepBattle(b0, [38568, wait], data);
  assert.equal(lianzhuLayers(b1.teams[1][1]), 1, '场下精灵支援持有「讨」的队友应获得 1 层连诛');

  // Round 2: 帝皇之戎再次使用攻击技 38568 -> 场下带连诛的 foeBench 受到最大体力 1/8 (=100) 真实伤害!
  const benchHpBefore = b1.teams[1][1].hp;
  const b2 = stepBattle(b1, [38568, wait], data);
  assert.equal(b2.teams[1][1].hp, benchHpBefore - Math.floor(b1.teams[1][1].maxHp / 8), '帝皇之戎攻击后，场下连诛精灵应受 1/8 最大体力真伤');

  // foeBench 换上场：帝皇之戎在场时，位于场上的连诛携带者无法恢复体力；且 38568 (2585) 消费连诛获 2 次免攻 + 2 次免控
  const b3 = stepBattle(b2, [wait, {type: 'switch', slot: 1}], data);
  assert.equal(isHealBlocked(b3.fighters[1], b3), true, '帝皇之戎在场时，场上带连诛的对手应被禁疗');
  const b4 = stepBattle(b3, [38568, wait], data);
  assert.ok(b4.fighters[0].attackImmuneHits >= 2, '38568 (2585) 消费对手连诛应获得 2 次免疫攻击');
  assert.ok(b4.fighters[0].effects.some(e => e.id === 2585 && e.spec?.op === 'immuneStatusCharges' && e.spec.left >= 2), '38568 (2585) 消费对手连诛应获得 2 次免疫异常');

  // 额外验证 notifyBenchTargetedActive 在 2574 (blockOffFieldTarget) 下被阻断
  const cBlock = cloneBattleState(b1);
  cBlock.fighters[0].effects.push({id: 2574, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'blockOffFieldTarget'}});
  assert.equal(notifyBenchTargetedActive(cBlock, cBlock.teams[1][1], cBlock.fighters[1]), 0, '2574 生效时场下无法指定场上，不触发连诛');
});

// ---------------------------------------------------------------------------
// 9. 4946 万霆神律·雷伊 (2572 雷·寰宇涤魔 & counter:chenlv 消费闭环)
// ---------------------------------------------------------------------------
test('9. 4946 万霆神律·雷伊 (2572 雷·寰宇涤魔): 辰律写入、视为点亮雷辰消费(2573/2571)与回合末消回合消强麻痹', () => {
  const self = {
    monsterId: 4946, name: '万霆神律·雷伊', hp: 800, maxHp: 800,
    stages: {atk: 0, def: 0, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [], statuses: [], traitState: {},
  };
  const deadFoe = {monsterId: 3056, name: '已败对手', hp: 0, maxHp: 800, stages: {}, effects: [], statuses: []};
  const state = {fighters: [self, deadFoe], sideState: [{}, {}], round: 1};

  // 1) 2572 击败对手 -> 雷解(id 32) + counter:chenlv=1 + sideState.chenlv=1，且 leichenCount 视为 1 颗点亮雷辰
  applySkillHook('afterAttack', [{id: 2572, args: []}], {
    self, target: deadFoe, targetHpBefore: 100, side: 0, state,
    round: 1, random: () => 0.5, log: () => {},
  });
  assert.equal(hasLeijie(self), true, '2572 击败应令自身进入雷解');
  assert.equal(chenlvCount(self), 1, 'counter:chenlv 应为 1');
  assert.equal(state.sideState[0].chenlv, 1, '己方阵营 sideState.chenlv 应为 1');
  assert.equal(leichenCount(self), 1, '辰律应额外视为点亮的雷辰');

  // 2) 2573 雷·神天明闪消费辰律视为点亮雷辰：威力 +160
  const powCtx = {self, target: deadFoe, power: 160};
  applySkillHook('power', [{id: 2573, args: []}], powCtx);
  assert.equal(powCtx.power, 320, '持有 1 点辰律 (0 独立雷辰) 时 2573 应威力 +160 -> 320');

  // 3) 回合末辰律效果消费：消除存活对手回合类效果 + 能力提升 + 令其麻痹(id=5)
  const liveFoe = {
    monsterId: 3056, name: '存活对手', hp: 800, maxHp: 800,
    stages: {atk: 2, def: 1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0},
    effects: [{id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'}],
    statuses: [],
  };
  const turnEndCtx = {
    self, target: liveFoe, round: 1, state: {fighters: [self, liveFoe], round: 1},
    random: () => 0.1, log: () => {},
    clearRound: (f) => {
      const c = (f.effects || []).filter(e => e.kind === 'round').length;
      f.effects = (f.effects || []).filter(e => e.kind !== 'round');
      return {cleared: c, blocked: false};
    },
  };
  procTurnEndEffects(self, turnEndCtx);
  assert.equal(liveFoe.effects.length, 0, '辰律回合末应消除对手回合类效果');
  assert.equal(liveFoe.stages.atk, 0, '辰律回合末应消除对手能力提升');
  assert.ok(liveFoe.statuses.some(s => s.id === 5), '辰律回合末应令对手麻痹');

  // 4) 2571 消费辰律（无独立雷辰时）声明秒杀对象
  applySkillHook('afterAttack', [{id: 2571, args: []}], {
    self, target: liveFoe, round: 2, random: () => 0.5, log: () => {},
  });
  assert.equal(self.traitState['leiyi:executeTarget']?.n, 3056, '2571 应能消耗辰律声明秒杀对象');
  assert.equal(chenlvCount(self), 0, '消耗后辰律归 0');
});
