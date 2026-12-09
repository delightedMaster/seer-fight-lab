// P1 魂印补齐 Batch 1/5/7：3311 圣光灵神(638/神途之熠597)、3524 乔列尼德(2005)、3056 圣甲·盖亚(410)、
// 3586 战之狂热·英卡洛斯(879)、13311 圣光灵神SP(2162)、3637 不灭地威·萨瑞卡(928/1474)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, canUseMoveSlot, legalSwitchSlots, isSwitchBlocked} from './engine.mjs';
import {applyStatus} from './statuses.mjs';
import {PRIMITIVES} from './traits/index.mjs';
import {applyDamageResistance, effectiveCritResist, normalizeResistance} from './resistance.mjs';
import {isShentuDivine, shentuSwitchLock} from './traits/meta-ops.mjs';
import {shenhunFreeSlotAllowed} from './traits/meta-ops-b5.mjs';
import {compileMetaBatch7Soul} from './souls/grammar-meta-batch7.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'pp'};
const iconTips = id => data.soulCatalog?.definitions?.find(s => s.id === `effectIcon:${id}`);

const LINGSHEN = {monsterId: 3311, moveIds: [38633, 29506, 29507, 38634, 38635], soul: {mode: 'model', id: 'effectIcon:638'}};
const QIAO = {monsterId: 3524, moveIds: [29142, 38074, 38075, 25893, 38076], soul: {mode: 'model', id: 'effectIcon:2005'}};
const INKALOS = {monsterId: 3586, moveIds: [31894, 26056, 26057, 31896, 31897], soul: {mode: 'model', id: 'effectIcon:879'}};
const GAIA = {monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'model', id: 'effectIcon:410'}};
const dummy = (stats, extra = {}) => ({monsterId: 1, moveIds: [10001, 10002, 10003, 20001], stats, ...extra});
const plain = (stats) => ({monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'off'}, stats});

function makeDivine(f, layers = 4) {
  f.traitState ??= {};
  f.traitState['counter:shentu'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers};
  if (f.baseType == null) f.baseType = f.type;
  f.type = 223;
}

function rawCtx(state, self, foe, extra = {}) {
  return {
    approx: false, state, self, foe, round: state?.round ?? 0, side: state?.fighters?.indexOf(self) ?? 0,
    log: () => {}, incomingMul: 1, outgoingMul: 1, priorityAdd: 0,
    damage: (t, n) => { const d = Math.min(t.hp, Math.floor(n)); t.hp -= d; return d; },
    heal: (t, n) => { const g = Math.min(t.maxHp - t.hp, Math.floor(n)); t.hp += g; return g; },
    addShield: (t, n) => { t.shield = (t.shield ?? 0) + n; },
    grantMustCrit: () => {}, clearRound: () => ({cleared: 0, blocked: false}),
    applyTrue: (_t, n) => n, applyPink: (_t, n) => n,
    ...extra,
  };
}

// ---------------------------------------------------------------------------------------------
// 1. 3311 圣光灵神 (638) · 神途之熠 (effectDes 597)
// ---------------------------------------------------------------------------------------------
test('3311 神途之熠(597): 神灵系时双方无法主动切换精灵（强制换宠不受影响），失去神灵系后恢复', () => {
  const b = createBattle({seed: 3, mode: 'experimental', teams: [
    [{...LINGSHEN, stats: {hp: 900, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 300}}, plain({hp: 600, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100})],
    [dummy({hp: 900, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}), plain({hp: 600, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100})],
  ]}, data);
  // negative: 未成为神灵系时双方可正常切换
  assert.equal(shentuSwitchLock(b), false);
  assert.deepEqual(legalSwitchSlots(b, 0), [1]);
  assert.deepEqual(legalSwitchSlots(b, 1), [1]);

  makeDivine(b.fighters[0]);
  assert.equal(isShentuDivine(b.fighters[0]), true);
  assert.equal(shentuSwitchLock(b), true);
  assert.deepEqual(legalSwitchSlots(b, 0), [], '神灵系方无法主动切换');
  assert.deepEqual(legalSwitchSlots(b, 1), [], '对手同样无法主动切换（双方）');
  assert.deepEqual(legalSwitchSlots(b, 1, {forced: true}), [1], '阵亡后的强制换宠不属于主动切换');
  assert.equal(isSwitchBlocked(b.fighters[1], b), true);
  assert.throws(() => stepBattle(cloneBattleState(b), [wait, {type: 'switch', slot: 1}], data), /无法主动切换/);

  // negative: 系别为 223 但已失去全部神途之熠（如 13311 SP 的神灵系）不触发锁
  const c = cloneBattleState(b);
  c.fighters[0].traitState['counter:shentu'].n = 0;
  assert.equal(shentuSwitchLock(c), false);
  assert.deepEqual(legalSwitchSlots(c, 1), [1]);
});

test('3311 神途之熠(597): 神灵系时使用技能不受 PP 值限制（0 PP 可选可用且不耗 PP），非神灵系 0 PP 不可选', () => {
  const b = createBattle({seed: 4, mode: 'experimental', fighters: [
    {...LINGSHEN, stats: {hp: 900, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 300}},
    dummy({hp: 3000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}),
  ]}, data);
  const slot = b.fighters[0].moves.find(m => m.id === 38634);
  slot.pp = 0;
  assert.equal(canUseMoveSlot(b.fighters[0], slot), false, 'negative: 普通状态 0 PP 不可选');
  assert.throws(() => stepBattle(cloneBattleState(b), [38634, wait], data), /PP/);

  makeDivine(b.fighters[0]);
  assert.equal(canUseMoveSlot(b.fighters[0], slot), true, '神灵系 0 PP 技能可选');
  const foeHp = b.fighters[1].hp;
  const r = stepBattle(b, [38634, wait], data);
  assert.ok(r.events.some(e => e.text.includes('使用「')), '0 PP 技能正常释放');
  assert.ok(!r.events.some(e => e.text.includes('PP 已耗尽')), '不因 PP 耗尽而跳过行动');
  assert.equal(r.fighters[0].moves.find(m => m.id === 38634).pp, 0, '不消耗 PP（不会变为负数）');
  assert.ok(r.fighters[1].hp <= foeHp);
});

// ---------------------------------------------------------------------------------------------
// 2. 3524 乔列尼德 (2005) 登场三档补齐
// ---------------------------------------------------------------------------------------------
test('3524 乔列尼德 登场计数：每存活3只抵挡致命一击次数、每阵亡2只减半次数、每满足2项结束衍化异常次数', () => {
  const b = createBattle({seed: 5, mode: 'experimental', fighters: [
    {...QIAO, stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 250}},
    dummy({hp: 1500, atk: 120, def: 200, spAtk: 100, spDef: 200, spd: 100}),
  ]}, data);
  const q = b.fighters[0];
  // 1v1 默认存活 1、阵亡 0：只满足 1 项，三档均不给次数
  assert.equal(q.traitState['qiao:critGuard'], undefined);
  assert.equal(q.traitState['qiao:halfCharges'], undefined);
  assert.equal(q.traitState['qiao:endEvolve'], undefined);

  const cases = [
    // alive, dead -> critGuard, half, evolve (satisfied = min(alive,3) + min(dead,3))
    [6, 0, 2, 0, 1],
    [3, 3, 1, 1, 3],
    [2, 1, 0, 0, 1],
    [1, 5, 0, 2, 2],
    [1, 1, 0, 0, 1],
  ];
  for (const [alive, dead, cg, half, evo] of cases) {
    const f = cloneBattleState(b).fighters[0];
    f.teamAlive = alive; f.teamDead = dead; f.shield = 0;
    PRIMITIVES.qiaolienideEntry({}, rawCtx(b, f, b.fighters[1]));
    assert.equal(f.traitState['qiao:critGuard']?.n ?? 0, cg, `alive=${alive} dead=${dead} critGuard`);
    assert.equal(f.traitState['qiao:halfCharges']?.n ?? 0, half, `alive=${alive} dead=${dead} half`);
    assert.equal(f.traitState['qiao:endEvolve']?.n ?? 0, evo, `alive=${alive} dead=${dead} endEvolve`);
    assert.equal(f.shield, alive * 100);
  }
});

test('3524 乔列尼德 每存活3只：被致命一击命中时消除自身回合类效果并抵挡之（仅 1 次）', () => {
  const b = createBattle({seed: 6, mode: 'experimental', fighters: [
    {...QIAO, stats: {hp: 2000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}},
    dummy({hp: 3000, atk: 400, def: 200, spAtk: 100, spDef: 200, spd: 300}),
  ]}, data);
  const q = b.fighters[0];
  q.shield = 0;
  q.traitState['qiao:critGuard'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
  q.effects.push({id: 48, kind: 'round', turns: 5, hits: null, shield: null, bind: 'self'});
  b.fighters[1].mustCritHits = 2;
  const r1 = stepBattle(b, [wait, 10001], data);
  assert.equal(r1.fighters[0].hp, 2000, '致命一击被抵挡，未受攻击伤害');
  assert.equal(r1.fighters[0].traitState['qiao:critGuard'].n, 0, '消耗 1 次');
  assert.ok(!r1.fighters[0].effects.some(e => e.id === 48), '消除自身回合类效果');
  assert.ok(r1.events.some(e => e.text.includes('抵挡之')));
  // negative: 次数用尽后的致命一击正常命中
  const r2 = stepBattle(r1, [wait, 10002], data);
  assert.ok(r2.fighters[0].hp < 2000, '第二次致命一击不再被抵挡');
});

test('3524 乔列尼德 每阵亡2只：下1次被攻击时当回合非真实伤害减半（红伤+固/粉），真实伤害不减', () => {
  const mk = () => {
    const b = createBattle({seed: 7, mode: 'experimental', fighters: [
      {...QIAO, stats: {hp: 3000, atk: 100, def: 150, spAtk: 100, spDef: 150, spd: 100}},
      dummy({hp: 3000, atk: 400, def: 200, spAtk: 100, spDef: 200, spd: 300}),
    ]}, data);
    b.fighters[0].shield = 0;
    return b;
  };
  const base = stepBattle(mk(), [wait, 10001], data);
  const fullDmg = 3000 - base.fighters[0].hp;
  assert.ok(fullDmg > 20);
  const b = mk();
  b.fighters[0].traitState['qiao:halfCharges'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
  const r = stepBattle(b, [wait, 10001], data);
  const halfDmg = 3000 - r.fighters[0].hp;
  assert.ok(Math.abs(halfDmg - Math.floor(fullDmg / 2)) <= 1, `红伤减半 full=${fullDmg} half=${halfDmg}`);
  assert.equal(r.fighters[0].traitState['qiao:halfCharges'].n, 0);
  // 同回合固/粉伤减半，真伤不减（modifyDamage）
  const q = r.fighters[0];
  const ctxFixed = rawCtx(r, q, r.fighters[1], {channel: 'fixed'});
  assert.equal(PRIMITIVES.qiaolienideModifyDamage({}, ctxFixed), true);
  assert.equal(ctxFixed.incomingMul, 0.5);
  const ctxTrue = rawCtx(r, q, r.fighters[1], {channel: 'trueDamage'});
  assert.equal(PRIMITIVES.qiaolienideModifyDamage({}, ctxTrue), false);
  assert.equal(ctxTrue.incomingMul, 1);
  // negative: 下一回合不再减半
  const next = stepBattle(r, [wait, 10001], data);
  const dmg3 = r.fighters[0].hp - next.fighters[0].hp;
  assert.ok(dmg3 > halfDmg + 1, `次回合恢复全额伤害 (${dmg3} vs ${halfDmg})`);
});

test('3524 乔列尼德 每满足2项：下1次进入衍化类异常状态后结束之（照常衍化），非衍化异常不受影响', () => {
  const b = createBattle({seed: 8, mode: 'experimental', fighters: [
    {...QIAO, stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 250}},
    dummy({hp: 1500, atk: 120, def: 200, spAtk: 100, spDef: 200, spd: 100}),
  ]}, data);
  const q = b.fighters[0];
  const rng = () => 0.3;
  q.traitState['qiao:endEvolve'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
  // negative: 麻痹（非衍化类）不消耗次数
  applyStatus(q, 5, 2, () => {}, b.fighters[1], false, rng);
  assert.ok(q.statuses.some(s => s.id === 5));
  assert.equal(q.traitState['qiao:endEvolve'].n, 1);
  q.statuses = [];
  // 冰封（衍化类）进入后立即结束，转化为冻伤 + 速度-1
  const ok = applyStatus(q, 16, 2, () => {}, b.fighters[1], false, rng);
  assert.equal(ok, true);
  assert.ok(!q.statuses.some(s => s.id === 16), '冰封立即结束');
  assert.ok(q.statuses.some(s => s.id === 2), '结束后照常衍化为冻伤');
  assert.equal(q.stages.spd, -1);
  assert.equal(q.traitState['qiao:endEvolve'].n, 0);
  // negative: 次数用尽后冰封正常持续
  q.statuses = [];
  applyStatus(q, 16, 2, () => {}, b.fighters[1], false, rng);
  assert.ok(q.statuses.some(s => s.id === 16));
});

// ---------------------------------------------------------------------------------------------
// 3. 3056 圣甲·盖亚 (410)
// ---------------------------------------------------------------------------------------------
test('3056 圣甲·盖亚(410): 原文仅战斗阶段内死亡时反弹当回合技能伤害真伤并于击杀后回 1 血；非战斗阶段死亡/存活击杀不触发', () => {
  const tips = iconTips(410)?.text ?? iconTips(410)?.description ?? '';
  if (tips) assert.ok(String(tips).includes('自身于战斗阶段内受到致死伤害且死亡时'));
  const b = createBattle({seed: 9, mode: 'experimental', fighters: [
    {...GAIA, stats: {hp: 600, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 100}},
    dummy({hp: 500, atk: 1500, def: 100, spAtk: 100, spDef: 100, spd: 300}),
  ]}, data);
  const prep = (inBattle, foeHp) => {
    const s = cloneBattleState(b);
    s.round = 3;
    s.inBattlePhase = inBattle;
    const [g, foe] = s.fighters;
    g.hp = 0;
    g.roundSkillDmg = {r: 3, n: 400};
    foe.hp = foeHp;
    return {s, g, foe};
  };
  // 战斗阶段内死亡：附加当回合技能伤害（400）真伤，未击杀不回血
  {
    const {s, g, foe} = prep(true, 500);
    assert.equal(PRIMITIVES.gaiaDeathReflect({}, rawCtx(s, g, foe)), true);
    assert.equal(foe.hp, 100);
    assert.equal(g.hp, 0);
  }
  // 战斗阶段内死亡并反杀：自身恢复 1 点体力
  {
    const {s, g, foe} = prep(true, 300);
    PRIMITIVES.gaiaDeathReflect({}, rawCtx(s, g, foe));
    assert.equal(foe.hp, 0);
    assert.equal(g.hp, 1);
  }
  // negative: 非战斗阶段（回合开始/结束扣血）死亡不触发
  {
    const {s, g, foe} = prep(false, 300);
    assert.equal(PRIMITIVES.gaiaDeathReflect({}, rawCtx(s, g, foe)), false);
    assert.equal(foe.hp, 300);
    assert.equal(g.hp, 0);
  }
  // negative: 自身存活时击杀对手——原文回 1 血条款位于「死亡时」分支之内，不触发
  {
    const {s, g, foe} = prep(true, 0);
    g.hp = 200;
    assert.equal(PRIMITIVES.gaiaDeathReflect({}, rawCtx(s, g, foe)), false);
    assert.equal(g.hp, 200);
  }
  // 实战：被一击致死后立即反弹真伤并回 1 血判胜
  const live = cloneBattleState(b);
  live.fighters[0].hp = 200;
  live.fighters[1].hp = 250;
  const after = stepBattle(live, [24780, 10001], data);
  assert.equal(after.fighters[1].hp, 0);
  assert.equal(after.fighters[0].hp, 1);
  assert.equal(after.result, 'A');
});

// ---------------------------------------------------------------------------------------------
// 4. 3586 战之狂热·英卡洛斯 (879)
// ---------------------------------------------------------------------------------------------
test('3586 英卡洛斯(879): 战之狂热「伤害抗性减免额外提高15%」作用于固伤/百分比/暴击抗性，不再折算为红伤减伤', () => {
  const b = createBattle({seed: 10, mode: 'experimental', fighters: [
    {...INKALOS, stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 200}, resistance: 'peak'},
    dummy({hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 100}, {resistance: 'peak'}),
  ]}, data);
  const [ink, foe] = b.fighters;
  assert.equal(ink.traitState['resist:extraPct']?.n, 15, '出场进入战之狂热形态');
  assert.equal(applyDamageResistance(ink, 1000, 'fixed'), 500, '固伤 35%+15%');
  assert.equal(applyDamageResistance(ink, 1000, 'percent'), 500, '百分比 35%+15%');
  assert.equal(applyDamageResistance(ink, 1000, 'trueDamage'), 1000, '真伤不受抗性影响');
  assert.equal(effectiveCritResist(ink), 50, '暴伤抗性 35%+15%');
  // negative: 普通精灵仅 35%
  assert.equal(applyDamageResistance(foe, 1000, 'fixed'), 650);
  assert.equal(effectiveCritResist(foe), 35);
  // 未开启抗性系统时仍有魂印给予的 15%
  const bare = {...ink, resistance: normalizeResistance(null), critResist: 0};
  assert.equal(applyDamageResistance(bare, 1000, 'percent'), 850);
  assert.equal(effectiveCritResist(bare), 15);
  // 红伤不再有 -15% 常驻减伤 rule
  const rules = JSON.stringify(ink.traits ?? []);
  assert.ok(!rules.includes('"mulIncoming","pct":-15'), '移除旧的红伤 -15%');
  // boss 无效
  const boss = createBattle({seed: 10, mode: 'experimental', boss: 1, fighters: [
    {...INKALOS, stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 200}},
    dummy({hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 100}),
  ]}, data);
  assert.equal(boss.fighters[0].traitState?.['resist:extraPct'], undefined);
});

test('3586 英卡洛斯(879): 圣战祝福为「自身死亡时」—— 死亡后恢复 1/2 最大体力、造成等量百分比伤害、消强消回合，每场 1 次', () => {
  const b = createBattle({seed: 11, mode: 'experimental', fighters: [
    {...INKALOS, stats: {hp: 600, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 100}},
    dummy({hp: 1000, atk: 2500, def: 100, spAtk: 100, spDef: 100, spd: 300}),
  ]}, data);
  b.fighters[0].hp = 100;
  b.fighters[1].stages.atk = 2;
  b.fighters[1].effects.push({id: 48, kind: 'round', turns: 5, hits: null, shield: null, bind: 'self'});
  const r1 = stepBattle(b, [26056, 10001], data);
  assert.equal(r1.fighters[0].hp, 300, '死亡后恢复 1/2 最大体力（而非保留 min(半血, 当前体力)）');
  assert.equal(r1.fighters[1].stages.atk, 0, '消除对手能力提升');
  assert.ok(!r1.fighters[1].effects.some(e => e.id === 48), '消除对手回合类效果');
  assert.ok(r1.events.some(e => e.text.includes('圣战祝福') && e.text.includes('300')), '等量 300 百分比伤害');
  assert.equal(r1.result, null);
  // negative: 第二次死亡不再触发
  r1.fighters[0].hp = 1;
  r1.fighters[1].effects.push({id: 81, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'sure'}});
  const r2 = stepBattle(r1, [wait, 10003], data);
  assert.equal(r2.fighters[0].hp, 0);
  assert.equal(r2.result, 'B');
});

// ---------------------------------------------------------------------------------------------
// 5. 13311 圣光灵神SP (2162)：回合开始时每有 1 项记录，下回合前 1 号位技能选择不受 PP 限制
// ---------------------------------------------------------------------------------------------
test('13311 圣光灵神SP(2162): 记录数 N → 下回合前 N 个号位（1 号位起）不受 PP 限制，其余号位与第五技能仍受限', () => {
  const tips = data.soulCatalog?.definitions?.find(s => s.id === 'effectIcon:2162');
  assert.ok(tips, '2162 存在');
  const f = {moves: [{id: 1, pp: 0}, {id: 2, pp: 0}, {id: 3, pp: 0}, {id: 4, pp: 0}, {id: 5, pp: 0, fifth: true}], traitState: {}};
  f.traitState['shenhun:activeFreeSlots'] = {k: 'counter', a: 1, p: 0, l: 0, b: 2, e: 0, n: 2};
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[0]), true, '1 号位');
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[1]), true, '2 号位');
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[2]), false, 'negative: 3 号位超出记录数');
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[4]), false, 'negative: 第五技能不在前 N 号位');
  f.traitState['shenhun:activeFreeSlots'].n = 4;
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[3]), true, '4 项记录 → 前 4 号位');
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[4]), false);
  f.traitState['shenhun:activeFreeSlots'].n = 0;
  assert.equal(shenhunFreeSlotAllowed(f, f.moves[0]), false, 'negative: 0 项记录无免 PP');
});

// ---------------------------------------------------------------------------------------------
// 6. 3637 萨瑞卡 (928 / 1474)：大于阈值回满、小于阈值附加 50% 百分比伤害、恰好等于阈值两支均不触发
// ---------------------------------------------------------------------------------------------
test('3637 萨瑞卡(928/1474): 阈值 350/340 编译正确，边界=阈值不触发，>回满，<附加 50% 百分比伤害（非固伤）', () => {
  for (const [id, th] of [[928, 350], [1474, 340]]) {
    const text = `回合开始时令自身防御+1、特防+1、速度+1，令对手防御-1、特防-1、速度-1；|自身受到的攻击伤害大于${th}则恢复自身全部体力，自身受到的攻击伤害小于${th}则附加伤害50%的百分比伤害|（boss无效）`;
    const compiled = compileMetaBatch7Soul(text);
    assert.ok(compiled?.supported, `${id} compiles`);
    const node = compiled.rules.find(r => r.hook === 'onDamaged').then[0];
    assert.equal(node.threshold, th, `${id} threshold`);

    const mk = () => {
      const self = {name: '萨瑞卡', hp: 500, maxHp: 1000};
      const foe = {name: '对手', hp: 1000, maxHp: 1000};
      const calls = [];
      const ctx = rawCtx({boss: 0, round: 1}, self, foe, {
        channel: null,
        damage: (t, n, meta) => { calls.push({n, meta}); t.hp -= n; return n; },
      });
      return {self, foe, calls, ctx};
    };
    // == 阈值：两支均不触发
    {
      const {self, foe, calls, ctx} = mk();
      ctx.dealt = th;
      assert.equal(PRIMITIVES.saruikaOnHit(node, ctx), false, `${id} dmg == ${th} 不触发`);
      assert.equal(self.hp, 500);
      assert.equal(foe.hp, 1000);
      assert.equal(calls.length, 0);
    }
    // > 阈值：回满
    {
      const {self, ctx} = mk();
      ctx.dealt = th + 1;
      assert.equal(PRIMITIVES.saruikaOnHit(node, ctx), true);
      assert.equal(self.hp, 1000);
    }
    // < 阈值：附加 50% 百分比伤害
    {
      const {self, foe, calls, ctx} = mk();
      ctx.dealt = th - 1;
      assert.equal(PRIMITIVES.saruikaOnHit(node, ctx), true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].meta.channel, 'percent', '原文为百分比伤害');
      assert.equal(calls[0].n, Math.floor((th - 1) / 2));
      assert.equal(foe.hp, 1000 - Math.floor((th - 1) / 2));
      assert.equal(self.hp, 500);
    }
    // negative: boss 战无效
    {
      const {ctx} = mk();
      ctx.state.boss = 1;
      ctx.dealt = th - 1;
      assert.equal(PRIMITIVES.saruikaOnHit(node, ctx), false);
    }
  }
});
