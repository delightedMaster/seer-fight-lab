// Consolidated test suite: souls-p1-b157.test.mjs, souls-p1-b2.test.mjs, souls-p1-b3.test.mjs, souls-p1-b4.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, cloneBattleState, canUseMoveSlot, legalSwitchSlots, isSwitchBlocked, forceExpelFoe, attackStat, defenseStat, stageMultiplier} from '../../engine.mjs';
import {applyStatus, hasPriorityBlock, finalizeStatusChance, consumeStatusChanceBoost, setStatusChanceObserver, applyStatusResult} from '../../statuses.mjs';
import {PRIMITIVES, traitHitModifiers, traitCritImmunity} from '../../traits/index.mjs';
import {applyDamageResistance, effectiveCritResist, normalizeResistance} from '../../resistance.mjs';
import {isShentuDivine, shentuSwitchLock} from '../../traits/meta-ops.mjs';
import {shenhunFreeSlotAllowed} from '../../traits/meta-ops-b5.mjs';
import {compileSaruika} from '../../spirits/3637-saruika.mjs';
import {clearMoveSlotsPp, isBenchProtected} from '../../effects/ops.mjs';
import {getScales} from '../../effects/meta-batch2a.mjs';
import {getWudao} from '../../spirits/4766-miezhan-gaia.mjs';
import {qionghuaLayers, ningjieLayers} from '../../effects/meta-batch2b.mjs';
import {HERO_TEMPLE_IDS, isHeroTempleMember, hasHunyuanFullPinkResist, isXinAlive, isXinDead} from '../../spirits/3788-hunyuan-tianzun.mjs';
import {qionghuaOutgoingMul, qionghuaIncomingMul, mysticBlocksAttackSideDebuff} from '../../traits/meta-ops-b2b.mjs';
import {ownLeichen, chenlvPoints, leichenCount, isLeiyiAwakened, lightLeichen, grantChenlv, consumeLeichen, dihuangRole, hasTao} from '../../effects/meta-batch3b.mjs';
import {leiyiAllLeiNamed, leiyiObserveFoeStatusChance, dihuangTaoBenchTarget, lianzhuBlocksHeal, metaBatch3BBlocks, dihuangHasStarEmperor} from '../../traits/meta-ops-b3b.mjs';
import {liuhunGuOnHeal, qiao2028FlushPendingPink} from '../../traits/meta-ops-b3a.mjs';
import {grantWuxingMark, wuxingMarkCount} from '../../effects/meta-batch4a.mjs';
import {devilCurseLayers, addDevilCurse} from '../../effects/meta-batch4b.mjs';
import {WUXING_MARKS, hasWuxingMark, checkOffFieldTargetOnField, yanjiuCount, recordHundiTypeStrip, getYanjiuContractBonus} from '../../traits/meta-ops-b4a.mjs';
import {qitunLayers, hasBafangZhenwudi, hasKnightDuel, isDuelDefeatActive, getSideCrisis, executeInstantKill} from '../../traits/meta-ops-b4b.mjs';

describe('souls-p1-b157', () => {
// P1 魂印补齐 Batch 1/5/7：3311 圣光灵神(638/神途之熠597)、3524 乔列尼德(2005)、3056 圣甲·盖亚(410)、
// 3586 战之狂热·英卡洛斯(879)、13311 圣光灵神SP(2162)、3637 不灭地威·萨瑞卡(928/1474)。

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
test('3586 英卡洛斯(879): 战之狂热额外抗性仅作用于固伤与百分比伤害', () => {
  const b = createBattle({seed: 10, mode: 'experimental', fighters: [
    {...INKALOS, stats: {hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 200}, resistance: 'peak'},
    dummy({hp: 1000, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 100}, {resistance: 'peak'}),
  ]}, data);
  const [ink, foe] = b.fighters;
  assert.equal(ink.traitState['resist:extraPct']?.n, 15, '出场进入战之狂热形态');
  assert.equal(applyDamageResistance(ink, 1000, 'fixed'), 500, '固伤 35%+15%');
  assert.equal(applyDamageResistance(ink, 1000, 'percent'), 500, '百分比 35%+15%');
  assert.equal(applyDamageResistance(ink, 1000, 'trueDamage'), 1000, '真伤不受抗性影响');
  assert.equal(effectiveCritResist(ink), 35, '暴伤抗性保持 35%');
  // negative: 普通精灵仅 35%
  assert.equal(applyDamageResistance(foe, 1000, 'fixed'), 650);
  assert.equal(effectiveCritResist(foe), 35);
  // 未开启抗性系统时仍有魂印给予的 15%
  const bare = {...ink, resistance: normalizeResistance(null), critResist: 0};
  assert.equal(applyDamageResistance(bare, 1000, 'percent'), 850);
  assert.equal(effectiveCritResist(bare), 0);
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
    const compiled = compileSaruika(text);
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
});

describe('souls-p1-b2', () => {
const data = loadData();

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

// =========================================================================
// 1. 圣光莫妮卡 (3711 / effectIcon:2072) — 琼华之庇 (488) & 宁界之律 (487)
// =========================================================================

test('圣光莫妮卡 (3711 / 2072) 琼华之庇: 清 PP 保留 1/层且锁对手先制至下回合结束（无琼华则归零且不锁先制）', () => {
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const monica = fullCfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const b0 = createBattle({seed: 101, mode: 'experimental', teams: [[mate, monica], [foe]]}, data);
  // Make mate's slot 0 have 0 PP, then voluntarily switch Monica in -> mate restored & gets 1 layer 琼华之庇
  b0.fighters[0].moves[0].pp = 0;
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  const mateAfter = b1.teams[0][0];
  assert.equal(mateAfter.moves[0].pp, mateAfter.moves[0].maxPp, 'Monica should restore prevMate 0-PP move');
  assert.equal(qionghuaLayers(mateAfter), 1, 'prevMate should receive 1 layer of 琼华之庇');

  // Switch mate back in
  const b2 = stepBattle(b1, [{type: 'switch', slot: 0}, {type: 'item', item: 'hp'}], data);
  assert.equal(qionghuaLayers(b2.fighters[0]), 1, '琼华之庇 persists across switches');
  // Monica switched out with 4 (<5) layers -> 宁界之律 cleared on switch-out
  assert.equal(ningjieLayers(b2.teams[0][1]), 0, '宁界之律 < 5 layers must clear on switch-out');

  // Positive: clearMoveSlotsPp on mate (1 layer 琼华之庇) keeps 1 PP and locks foe priority through next round
  const slot0 = b2.fighters[0].moves[0];
  slot0.pp = 5;
  const logs = [];
  clearMoveSlotsPp(b2.fighters[0], [slot0], {state: b2, self: b2.fighters[1], log: m => logs.push(m)});
  assert.equal(slot0.pp, 1, '1 layer 琼华之庇 must preserve 1 PP on PP clear');
  assert.equal(hasPriorityBlock(b2.fighters[1]), true, 'foe must have priority locked after 琼华之庇 triggers');

  // Verify foe's priority +3 move (19366 狂绝冲撞) has its priority nullified to 0 under 琼华之庇,
  // so faster mate (spd 999) using priority 0 (19369) moves BEFORE slower foe (spd 100) using +3 (19366).
  b2.fighters[0].stats.spd = 999;
  b2.fighters[1].stats.spd = 100;
  const b3 = stepBattle(b2, [19369, 19366], data);
  const firstUse = b3.events.find(e => e.moveId === 19369 || e.moveId === 19366);
  assert.equal(firstUse?.moveId, 19369, 'priority-locked slower foe using +3 move (nullified to 0) must move AFTER faster priority-0 mate');
  // After round ends (turns 2 -> 1), still locked through next round!
  assert.equal(hasPriorityBlock(b3.fighters[1]), true, 'priority lock persists until end of next round');
  const b4 = stepBattle(b3, [{type: 'item', item: 'hp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(hasPriorityBlock(b4.fighters[1]), false, 'priority lock expires after end of next round');

  // Negative: without 琼华之庇, PP drops to 0 and foe is NOT priority-locked
  const bNeg = cloneBattleState(b0);
  bNeg.fighters[0].moves[0].pp = 5;
  assert.equal(qionghuaLayers(bNeg.fighters[0]), 0);
  clearMoveSlotsPp(bNeg.fighters[0], [bNeg.fighters[0].moves[0]], {state: bNeg, self: bNeg.fighters[1], log: () => {}});
  assert.equal(bNeg.fighters[0].moves[0].pp, 0, 'without 琼华之庇 PP should drop to 0');
  assert.equal(hasPriorityBlock(bNeg.fighters[1]), false, 'without 琼华之庇 foe should not be priority-locked');
});

test('圣光莫妮卡 (3711 / 2072) 琼华之庇: 每有 1 个 0-PP 技能 +8% 额外攻伤与 -8% 额外受攻伤', () => {
  const a = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const base = createBattle({seed: 102, mode: 'experimental', fighters: [a, b]}, data);
  base.fighters[0].hp = 5000; base.fighters[0].maxHp = 5000;
  base.fighters[1].hp = 5000; base.fighters[1].maxHp = 5000;

  // Baseline: 0 layers of 琼华之庇, 3 moves at 0 PP -> no bonus
  const bNoQh = cloneBattleState(base);
  bNoQh.fighters[0].moves[1].pp = 0;
  bNoQh.fighters[0].moves[2].pp = 0;
  bNoQh.fighters[0].moves[3].pp = 0;
  assert.equal(qionghuaOutgoingMul(bNoQh.fighters[0]), 1);
  assert.equal(qionghuaIncomingMul(bNoQh.fighters[0]), 1);
  const rNoQh = stepBattle(bNoQh, [19369, 19369], data, undefined, {meanRoll: true});
  const dmgEventsNoQh = rNoQh.events.filter(e => typeof e.damage === 'number');
  const baseDealt = dmgEventsNoQh.find(e => e.text.startsWith(bNoQh.fighters[1].name))?.damage ?? dmgEventsNoQh[0]?.damage ?? 0;
  const baseTaken = dmgEventsNoQh[1]?.damage ?? 0;
  assert.ok(baseDealt > 50 && baseTaken > 50, `baseline damage should be >50 (${baseDealt}, ${baseTaken})`);

  // With 1 layer of 琼华之庇 and 3 moves at 0 PP -> +24% outgoing, -24% incoming
  const bWithQh = cloneBattleState(bNoQh);
  bWithQh.fighters[0].traitState = {'counter:qionghua': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
  assert.ok(Math.abs(qionghuaOutgoingMul(bWithQh.fighters[0]) - 1.24) < 1e-9);
  assert.ok(Math.abs(qionghuaIncomingMul(bWithQh.fighters[0]) - 0.76) < 1e-9);
  const rWithQh = stepBattle(bWithQh, [19369, 19369], data, undefined, {meanRoll: true});
  const dmgEventsQh = rWithQh.events.filter(e => typeof e.damage === 'number');
  const qhDealt = dmgEventsQh[0]?.damage ?? 0;
  const qhTaken = dmgEventsQh[1]?.damage ?? 0;

  assert.equal(qhDealt, Math.floor(baseDealt * 1.24), `expected exact +24% outgoing (${qhDealt} vs base ${baseDealt})`);
  assert.equal(qhTaken, Math.ceil(Math.round(baseTaken * 0.76 * 1e9) / 1e9), `expected exact -24% incoming (${qhTaken} vs base ${baseTaken})`);
});

test('圣光莫妮卡 (3711 / 2072) 宁界之律 5 层: 下场保留、保护己方场下体力与 PP（4 层不保护，且不保护敌方场下）', () => {
  const monica = fullCfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319]);
  const ally = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const tianqi = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);

  const b0 = createBattle({seed: 103, mode: 'experimental', teams: [[monica, ally], [foe0, tianqi]]}, data);
  assert.equal(ningjieLayers(b0.fighters[0]), 4);
  assert.equal(isBenchProtected(b0, 0), false, '4 layers of 宁界之律 must NOT protect bench');

  // Negative (4 layers): enemy Tianqi switches in -> 帝君之罚 reduces ally's bench HP
  const b4Layer = cloneBattleState(b0);
  const allyHpBefore4 = b4Layer.teams[0][1].hp;
  const r4 = stepBattle(b4Layer, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], data);
  assert.ok(r4.teams[0][1].hp < allyHpBefore4, 'at 4 layers, enemy Tianqi entry should still damage ally bench HP');

  // Positive (5 layers): set Monica to 5 layers -> persists on switch-out & blocks own bench HP and PP reduction!
  const b5Layer = cloneBattleState(b0);
  b5Layer.fighters[0].traitState['counter:ningjie'].n = 5;
  assert.equal(isBenchProtected(b5Layer, 0), true, '5 layers of 宁界之律 protects own bench');
  assert.equal(isBenchProtected(b5Layer, 1), false, '5 layers of 宁界之律 does NOT protect foe bench');

  // Switch Monica out to bench -> 5 layers MUST persist!
  const rSw = stepBattle(b5Layer, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(ningjieLayers(rSw.teams[0][0]), 5, '5 layers of 宁界之律 must persist on switch-out');
  assert.equal(isBenchProtected(rSw, 0), true, 'bench Monica with 5 layers still protects own bench');

  // Enemy Tianqi switches in -> Monica on bench takes 0 HP loss!
  const monicaHpBefore = rSw.teams[0][0].hp;
  const rTianqi = stepBattle(rSw, [{type: 'item', item: 'hp'}, {type: 'switch', slot: 1}], data);
  assert.equal(rTianqi.teams[0][0].hp, monicaHpBefore, '5-layer 宁界之律 must block enemy Tianqi bench HP reduction');

  // Direct bench PP clear on side 0 is also blocked, while side 1 bench PP clear is NOT blocked
  const benchSlot0 = rTianqi.teams[0][0].moves[0];
  const ppBefore0 = benchSlot0.pp;
  clearMoveSlotsPp(rTianqi.teams[0][0], [benchSlot0], {state: rTianqi, self: rTianqi.fighters[1], log: () => {}});
  assert.equal(benchSlot0.pp, ppBefore0, '5-layer 宁界之律 must block own bench PP clear');

  const benchSlot1 = rTianqi.teams[1][0].moves[0];
  benchSlot1.pp = 5;
  clearMoveSlotsPp(rTianqi.teams[1][0], [benchSlot1], {state: rTianqi, self: rTianqi.fighters[0], log: () => {}});
  assert.equal(benchSlot1.pp, 0, '5-layer 宁界之律 must NOT block foe bench PP clear');
});

// =========================================================================
// 2. 神觉·米斯蒂克 (4676 / effectIcon:1878) — 登场 2 回合 & 蚩庸之锁 (277)
// =========================================================================

test('神觉·米斯蒂克 (4676 / 1878): 登场前 2 回合阻断对手攻击技能附加异常与能力下降（第 3 回合解除）', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511]);
  // 武心婵 has attack moves: 36633 (1988 inflicts 2 random statuses) & 36634 (1990 drops foe all stats -1/-2)
  const foe = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const b0 = createBattle({seed: 201, mode: 'experimental', fighters: [mystic, foe]}, data);
  b0.fighters[0].hp = 5000; b0.fighters[0].maxHp = 5000;

  assert.equal(mysticBlocksAttackSideDebuff(b0.fighters[1], b0.fighters[0]), true, 'entry seal active on turn 1');

  // Round 1: foe uses 36633 (attack move with 1988 status inflict) -> damage lands, NO status attached!
  const b1 = stepBattle(b0, [{type: 'item', item: 'hp'}, 36633], data);
  assert.equal(b1.fighters[0].statuses.length, 0, 'Round 1: entry seal must block attack-move status infliction');
  assert.equal(mysticBlocksAttackSideDebuff(b1.fighters[1], b1.fighters[0]), true, 'entry seal still active on turn 2');

  // Round 2: foe uses 36634 (attack move with 1990 stat-down) -> NO stat-down attached!
  const b2 = stepBattle(b1, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b2.fighters[0].stages).every(v => v >= 0), 'Round 2: entry seal must block attack-move stat-down');

  // Round 3: 2-turn entry seal expired (clear any chiyong for clean negative check) -> attack status & stat-down now work!
  if (b2.fighters[1].traitState?.['counter:chiyong']) b2.fighters[1].traitState['counter:chiyong'].n = 0;
  assert.equal(mysticBlocksAttackSideDebuff(b2.fighters[1], b2.fighters[0]), false, 'entry seal should expire after 2 rounds');
  const b3 = stepBattle(b2, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b3.fighters[0].stages).some(v => v < 0), 'Round 3: after seal expires, attack-move stat-down succeeds');
});

test('神觉·米斯蒂克 (4676 / 1878) 蚩庸之锁 (277): 离场期间阻断对手属性技与攻击技能附加异常/弱化，在场时不阻断', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511]);
  const ally = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const b0 = createBattle({seed: 202, mode: 'experimental', teams: [[mystic, ally], [foe]]}, data);

  // Strip entry 2-turn effects to isolate 蚩庸之锁
  b0.fighters[1].effects = [];
  b0.fighters[1].traitState = {
    ...(b0.fighters[1].traitState || {}),
    'counter:chiyong': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2},
  };

  // While Mystic IS on field: 蚩庸之锁 only penalizes accuracy, does NOT block attack debuffs
  assert.equal(mysticBlocksAttackSideDebuff(b0.fighters[1], b0.fighters[0]), false);

  // Switch Mystic OFF field -> ally enters; 蚩庸之锁 now blocks foe's attack status & stat-down!
  const b1 = stepBattle(b0, [{type: 'switch', slot: 1}, 36633], data);
  assert.equal(b1.fighters[0].monsterId, 3056);
  assert.equal(b1.fighters[0].statuses.length, 0, 'off-field 蚩庸之锁 must block attack-move status infliction');
  assert.equal(b1.fighters[1].traitState['counter:chiyong'].n, 1, '蚩庸之锁 decrements by 1 at end of round while Mystic off-field');

  // Next round still has 1 layer -> blocks attack-move stat-down (36634) too, then drops to 0!
  const b2 = stepBattle(b1, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b2.fighters[0].stages).every(v => v >= 0), 'off-field 蚩庸之锁 must block attack-move stat-down');
  assert.equal(b2.fighters[1].traitState['counter:chiyong'].n, 0, '蚩庸之锁 reaches 0');

  // Once 蚩庸之锁 is 0 -> attack-move stat-down works again!
  const b3 = stepBattle(b2, [{type: 'item', item: 'hp'}, 36634], data);
  assert.ok(Object.values(b3.fighters[0].stages).some(v => v < 0), 'after 蚩庸之锁 expires, attack-move stat-down succeeds');
});

// =========================================================================
// 3. 混元天尊 (3788 / effectIcon:1061) — 英雄圣殿闪避翻倍、辛即时驱逐、100% 固粉抗性
// =========================================================================

test('混元天尊 (3788 / 1061): 对手为英雄圣殿成员时闪避率翻倍，非英雄圣殿成员不翻倍', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const heroFoe = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]); // 天启帝君 (英雄圣殿成员)
  const normalFoe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]); // 圣甲·盖亚 (非英雄圣殿)

  assert.equal(HERO_TEMPLE_IDS.size, 14, 'effectDes 190 lists 14 Hero Temple members');
  assert.equal(isHeroTempleMember({monsterId: 3550}), true);
  assert.equal(isHeroTempleMember({monsterId: 4677}), true);
  assert.equal(isHeroTempleMember({monsterId: 3056}), false);

  const bHero = createBattle({seed: 301, mode: 'experimental', fighters: [hy, heroFoe]}, data);
  bHero.fighters[0].teamDead = 3; // base 18%, doubled to 36%
  const modHero = traitHitModifiers(bHero.fighters[1], bHero.fighters[0], (holder, other) => ({
    state: bHero, self: holder, foe: other, boss: 0, dodgePct: 0, hitDelta: 0, mustHit: false,
  }));
  assert.equal(modHero.dodgePct, 36, 'dodge rate must double (18% -> 36%) against Hero Temple member');

  const bNorm = createBattle({seed: 301, mode: 'experimental', fighters: [hy, normalFoe]}, data);
  bNorm.fighters[0].teamDead = 3;
  const modNorm = traitHitModifiers(bNorm.fighters[1], bNorm.fighters[0], (holder, other) => ({
    state: bNorm, self: holder, foe: other, boss: 0, dodgePct: 0, hitDelta: 0, mustHit: false,
  }));
  assert.equal(modNorm.dodgePct, 18, 'dodge rate must remain 18% against non-Hero Temple member');
});

test('混元天尊 (3788 / 1061): 辛阵亡当回合不即时驱逐、保留承伤至回合末，并于下回合开始时 100% 驱逐对手', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const foe1 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe2 = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);

  // Use a seed where starter entry 50% expel does NOT fire on round 0 (ensure foe1 stays at active slot 0)
  let b0 = null;
  for (let seed = 1; seed <= 30; seed++) {
    const cand = createBattle({seed, mode: 'experimental', teams: [[hy], [foe1, foe2]]}, data);
    if (cand.active[1] === 0 && isXinAlive(cand.fighters[0])) { b0 = cand; break; }
  }
  assert.ok(b0, 'should find seed where round-0 50% expel does not trigger');

  // Negative: Xin has plenty of HP -> foe1 attacks, Xin survives, NO expel
  const bSurvive = cloneBattleState(b0);
  bSurvive.fighters[0].traitState['xin:hp'].n = 5000;
  const rSurv = stepBattle(bSurvive, [{type: 'item', item: 'hp'}, 19369], data);
  assert.equal(isXinAlive(rSurv.fighters[0]), true);
  assert.equal(rSurv.active[1], 0, 'when Xin survives, foe1 must stay on field');

  // Positive: Xin has 10 HP -> foe1 attacks and kills Xin -> NOT expelled mid-turn; expelled at NEXT round turnStart!
  const bKillXin = cloneBattleState(b0);
  bKillXin.fighters[0].traitState['xin:hp'].n = 10;
  const rKill = stepBattle(bKillXin, [{type: 'item', item: 'hp'}, 19369], data);
  assert.equal(isXinDead(rKill.fighters[0]), true, 'Xin should be dead');
  assert.equal(rKill.active[1], 0, 'foe1 must NOT be expelled mid-hit on the round Xin dies');
  assert.equal(rKill.fighters[0].traitState['xin:pendingExpel']?.a, 1, 'pendingExpel must be queued for next round');

  const rNext = stepBattle(rKill, [{type: 'item', item: 'hp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(rNext.active[1], 1, 'foe1 must be expelled at next round turnStart');
  assert.equal(rNext.fighters[1].monsterId, 4500, 'foe2 must take the field on next round');
  assert.ok(rNext.events.some(e => e.text.includes('被驱逐下场')), 'should log next-round expel');
});

test('混元天尊 (3788 / 1061): 辛阵亡荒神融合与辛之印记在免疫穿透路径下固伤/粉伤抗性强制视为 100%', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 303, mode: 'experimental', fighters: [hy, foe]}, data);

  // Inject a custom turn-end trait on foe that deals 200 fixed damage with ignoreImmunity: true (penetrates immunity, NOT resistance)
  const addIgnoreImmFixed = (state, opts = {}) => {
    state.fighters[1].traits = [{
      hook: 'turnStart',
      op: 'flatFixed',
      n: 200,
    }];
    // Instead test directly via hasHunyuanFullPinkResist + engine damage path using a real battle step:
    void opts;
  };
  void addIgnoreImmFixed;

  // Verify helper states
  assert.equal(hasHunyuanFullPinkResist(b0.fighters[0], b0, 0), false, 'Xin alive -> not forced 100% resist');
  b0.fighters[0].traitState['xin:hp'].n = 0;
  assert.equal(hasHunyuanFullPinkResist(b0.fighters[0], b0, 0), true, 'Xin dead -> forced 100% fixed/percent resist');

  // Test actual engine damage() pipeline with ignoreImmunity: true (no ignoreResistance) vs ignoreResistance: true
  // Attach a test trait using custom PRIMITIVES? Even cleaner: test via a skill with fixed/percent damage + bench Shenhun vs pure ignoreImmunity!
  const bDead = cloneBattleState(b0);
  bDead.fighters[0].resistance = null; // even with null resistance, Xin-dead forces 100% resist!
  bDead.fighters[0].hp = 800;
  // Install a tiny one-shot effect on foe via effect 1993 / fixedDmg aura? We can directly verify through damage() by giving foe a soul rule:
  // Use existing 圣光莫妮卡/盖亚 fixed damage or check through custom turnEnd hook using ops:
  // Use 混元天尊's own `xin:downEndPink` on a mirror Hunyuan, or give foe 武心婵 36635 (1986 fixed dmg) and test both normal & ignoreImmunity!
  const bMirror = createBattle({
    seed: 304, mode: 'experimental',
    fighters: [
      fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]),
      fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]),
    ],
  }, data);
  // Make Hunyuan's Xin dead and verify 36635 (fixed damage) deals 0 fixed damage
  bMirror.fighters[0].traitState['xin:hp'].n = 0;
  bMirror.fighters[0].hp = 1000; bMirror.fighters[0].maxHp = 1000;
  // Also make foe's attack deal 0 red damage via attackImmuneHits so we isolate fixed/percent damage
  bMirror.fighters[0].attackImmuneHits = 1;
  const rNormal = stepBattle(bMirror, [{type: 'item', item: 'hp'}, 36635], data);
  assert.equal(rNormal.fighters[0].hp, 1000, 'Xin dead must take 0 fixed/percent damage');

  // Verify 辛之印记 also forces 100% pink resist on an ally even with resistance = null
  const bMark = createBattle({seed: 305, mode: 'experimental', fighters: [foe, hy]}, data);
  assert.equal(hasHunyuanFullPinkResist(bMark.fighters[0], bMark, 0), false);
  bMark.sideState = [{xinMarkTurns: 2}, {}];
  assert.equal(hasHunyuanFullPinkResist(bMark.fighters[0], bMark, 0), true, '辛之印记 must force 100% pink resist on ally');

  // Verify immunity-penetration path specifically: invoke damage() via an immunity-bypassing aura (ignoreImmunity: true, ignoreResistance: false)
  // vs full bypass (ignoreImmunity: true, ignoreResistance: true)
  const bPen = cloneBattleState(b0);
  bPen.fighters[0].resistance = null;
  bPen.fighters[0].hp = 900;
  bPen.fighters[0].maxHp = 1000;
  // Temporarily wrap a round-start damage via a custom move-less hook: check through engine's damage using 29108/shenhun vs pure ignoreImmunity
  // Create a minimal custom effect hook via trait: `applyDamage`? No, check `engine.mjs` damage behavior by passing a team with bench 圣光灵神SP:
  // 1) Pure ignoreImmunity (via meta.ignoreImmunity without ignoreResistance) -> blocked by 100% resistance!
  // We can trigger `meta.ignoreImmunity = true` cleanly via `effects`? Let's check: in engine.mjs, `damage()` is internal to stepBattle;
  // let's attach a custom effect on `bPen.fighters[1]` with `op: 'turnEnd'`? No, `procTurnEndEffects` only runs registered specs.
  // Use `bPen.fighters[0]` with `xin:hp.n = 0` AND verify that when `foe` triggers `applyChanneledDamage` with `{ignoreImmunity: true}` inside a custom hook or bench Shenhun:
  // Even better: check `bench SP` (ignoreImmunity + ignoreResistance) DOES deal damage to Xin-dead Hunyuan!
  const sp = fullCfg(13311, 'effectIcon:2162', [38624, 29502, 29503, 38625, 38626]);
  const bSp = createBattle({
    seed: 306, mode: 'experimental',
    teams: [
      [fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912])],
      [fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]), sp],
    ],
  }, data);
  bSp.fighters[0].traitState['xin:hp'].n = 0;
  bSp.fighters[0].attackImmuneHits = 1;
  bSp.fighters[0].hp = 1000; bSp.fighters[0].maxHp = 1000;
  bSp.sideState[1].shenhun = {items: ['status', 'statDown'], removed: ['fixed', 'percent']};
  const rSp = stepBattle(bSp, [{type: 'item', item: 'pp'}, 36635], data);
  assert.ok(rSp.fighters[0].hp < 1000, 'bench 圣光灵神SP (ignoreImmunity + ignoreResistance) still penetrates 100% resist');

  // Verify pure immunity-penetration path (ignoreImmunity: true WITHOUT ignoreResistance) via direct fixed/percent damage:
  // When Xin is dead (or 辛之印记 active), 100% resistance zeroes the damage even though immunity is penetrated!
  const bPurePen = createBattle({
    seed: 307, mode: 'experimental',
    fighters: [
      fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]),
      fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]),
    ],
  }, data);
  bPurePen.fighters[0].traitState['xin:hp'].n = 0;
  bPurePen.fighters[0].resistance = null;
  bPurePen.fighters[0].attackImmuneHits = 1;
  bPurePen.fighters[0].hp = 1000; bPurePen.fighters[0].maxHp = 1000;
  const rPurePen = stepBattle(bPurePen, [{type: 'item', item: 'pp'}, 36635], data);
  assert.equal(rPurePen.fighters[0].hp, 1000, 'Xin dead + null resistance takes 0 fixed/percent damage');
  assert.ok(rPurePen.events.some(e => e.text.includes('抗性视为 100%')), 'should log forced 100% fixed/percent resistance');
});

// =========================================================================
// 4. 武心婵 (4500 / effectIcon:1724) — 全局护场下 & 白鳞离场清对手
// =========================================================================

test('武心婵 (4500 / 1724): 在包内全局阻断双方场下精灵体力与 PP 减少（含帝君之罚/帝君之殒/场下清 PP）', () => {
  const tianqi = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);
  const ally0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe0 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const wuxin = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);

  // 武心婵 is on Side 1's BENCH (not even on field!)
  const b0 = createBattle({seed: 401, mode: 'experimental', teams: [[tianqi, ally0], [foe0, wuxin]]}, data);
  assert.equal(isBenchProtected(b0, 0), true, 'Wuxin in bag protects side 0 bench');
  assert.equal(isBenchProtected(b0, 1), true, 'Wuxin in bag protects side 1 bench');
  // Tianqi entry 帝君之罚 should have dealt 0 damage to Wuxin on bench
  assert.equal(b0.teams[1][1].hp, b0.teams[1][1].maxHp, 'Wuxin on bench protected from Tianqi entry');

  // Test 帝君之殒 (tianqiOnKo: 30% direct bench kill `victim.hp = 0`, which does NOT check blockedByWuxin in b4b!)
  // Loop seeds to find one where tianqiOnKo triggers (30% chance) — global bench guard MUST save bench Wuxin!
  let sawKoSnipeSaved = false;
  for (let seed = 1; seed <= 25; seed++) {
    const bt = createBattle({seed, mode: 'experimental', teams: [[tianqi, ally0], [foe0, wuxin]]}, data);
    bt.fighters[0].hp = 1;
    const rt = stepBattle(bt, [{type: 'item', item: 'pp'}, 19369], data);
    assert.equal(rt.teams[1][1].hp, rt.teams[1][1].maxHp, `seed ${seed}: Wuxin bench HP must NOT drop on tianqiOnKo`);
    if (rt.events.some(e => e.text.includes('帝君之殒触发'))) {
      sawKoSnipeSaved = true;
      assert.ok(rt.events.some(e => e.text.includes('场下保护生效')), 'global bench guard must log saving bench from tianqiOnKo');
      break;
    }
  }
  assert.equal(sawKoSnipeSaved, true, 'should exercise and block tianqiOnKo bench kill');

  // Test bench PP clear blocked on BOTH sides (including opponent's own bench!)
  const bSlot0 = b0.teams[0][1].moves[0];
  const bSlot1 = b0.teams[1][1].moves[0];
  const pp0Before = bSlot0.pp;
  const pp1Before = bSlot1.pp;
  clearMoveSlotsPp(b0.teams[0][1], [bSlot0], {state: b0, self: b0.fighters[1], log: () => {}});
  clearMoveSlotsPp(b0.teams[1][1], [bSlot1], {state: b0, self: b0.fighters[0], log: () => {}});
  assert.equal(bSlot0.pp, pp0Before, 'Wuxin must block side 0 bench PP clear');
  assert.equal(bSlot1.pp, pp1Before, 'Wuxin must block side 1 bench PP clear');

  // Positive contrast: bench HEAL still works (帝君之赐 heals damaged ally0 on bench when Tianqi switches in)
  const bHeal = createBattle({seed: 402, mode: 'experimental', teams: [[ally0, tianqi], [foe0, wuxin]]}, data);
  bHeal.teams[0][0].hp = 200;
  const rHeal = stepBattle(bHeal, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.ok(rHeal.teams[0][0].hp > 200, 'bench healing must NOT be blocked by Wuxin');

  // Negative: without 武心婵 in either team (or boss mode), bench is NOT protected
  const bNoWx = createBattle({seed: 403, mode: 'experimental', teams: [[tianqi, ally0], [foe0, ally0]]}, data);
  assert.equal(isBenchProtected(bNoWx, 0), false);
  assert.equal(isBenchProtected(bNoWx, 1), false);
  assert.ok(bNoWx.teams[1][1].hp < bNoWx.teams[1][1].maxHp, 'without Wuxin, Tianqi entry damages foe bench');
});

test('武心婵 (4500 / 1724): 白色龙鳞离场（主动切出与被驱逐）均正确触发消除对手回合类、强化与护盾护罩', () => {
  const wuxin = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const prepFoeBuffs = (f) => {
    f.effects.push({id: 48, kind: 'round', turns: 4, hits: null, shield: null, bind: 'self'});
    f.stages.atk = 2;
    f.stages.spd = 2;
    f.shield = 300;
    f.barrier = 250;
  };

  // Case 1: Voluntary switch-out WITH white scale -> clears foe round, stat-ups, shield, barrier!
  const b1 = createBattle({seed: 410, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  b1.fighters[0].traitState['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: 2, b: 0, e: 0, n: 8};
  prepFoeBuffs(b1.fighters[1]);
  const rVol = stepBattle(b1, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(getScales(rVol.teams[0][0]).white, false, 'white scale must clear on switch-out');
  assert.equal(rVol.fighters[1].effects.some(e => e.id === 48), false, 'foe round effects must be cleared');
  assert.equal(rVol.fighters[1].stages.atk, 0, 'foe atk stat-up must be cleared');
  assert.equal(rVol.fighters[1].stages.spd, 0, 'foe spd stat-up must be cleared');
  assert.equal(rVol.fighters[1].shield, 0, 'foe shield must be cleared');
  assert.equal(rVol.fighters[1].barrier, 0, 'foe barrier must be cleared');

  // Case 2: Forced expel (forceExpelFoe) WITH white scale -> also clears foe round, stat-ups, shield, barrier!
  const b2 = createBattle({seed: 411, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  b2.fighters[0].traitState['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: 2, b: 0, e: 0, n: 8};
  prepFoeBuffs(b2.fighters[1]);
  const expelLogs = [];
  forceExpelFoe(b2, 0, m => expelLogs.push(m));
  assert.equal(getScales(b2.teams[0][0]).white, false);
  assert.equal(b2.fighters[1].effects.some(e => e.id === 48), false, 'expel must clear foe round effects');
  assert.equal(b2.fighters[1].stages.atk, 0, 'expel must clear foe stat-ups');
  assert.equal(b2.fighters[1].shield, 0, 'expel must clear foe shield');
  assert.equal(b2.fighters[1].barrier, 0, 'expel must clear foe barrier');

  // Case 3 (Negative): Voluntary switch-out with ONLY tri-color scales (NO white scale) -> tri-color kept, foe NOT dispelled!
  const b3 = createBattle({seed: 412, mode: 'experimental', teams: [[wuxin, mate], [foe]]}, data);
  assert.equal(getScales(b3.fighters[0]).white, false);
  assert.equal(getScales(b3.fighters[0]).countTri, 3);
  prepFoeBuffs(b3.fighters[1]);
  const rTri = stepBattle(b3, [{type: 'switch', slot: 1}, {type: 'item', item: 'hp'}], data);
  assert.equal(getScales(rTri.teams[0][0]).countTri, 3, 'tri-color scales persist on switch-out');
  assert.equal(rTri.fighters[1].effects.some(e => e.id === 48), true, 'without white scale, foe round effects remain');
  assert.equal(rTri.fighters[1].stages.atk, 2, 'without white scale, foe stat-ups remain');
  assert.equal(rTri.fighters[1].shield, 300, 'without white scale, foe shield remains');
  assert.equal(rTri.fighters[1].barrier, 250, 'without white scale, foe barrier remains');
});

// =========================================================================
// 5. 灭战神决·盖亚 (4766 / effectIcon:1967) — 逆转轨迹 (effectDes 555)
// =========================================================================

test('灭战神决·盖亚 (4766 / 1967): 逆转轨迹挡伤并反弹 100% 百分比伤害（吃粉抗、不计入正转存伤、逆序血→天）', () => {
  const gaia = fullCfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const foeNoRes = {monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'off'}};
  const foe35Res = {monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369], soul: {mode: 'off'}, resistance: {percentPct: 35, fixedPct: 35, critPct: 0}};

  // Baseline: calculate exact post-pipeline damage when Gaia is NOT blocking (totalRounds > 10 in 血之道)
  const bNoBlock = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foeNoRes]}, data);
  bNoBlock.fighters[0].hp = 3000; bNoBlock.fighters[0].maxHp = 3000;
  bNoBlock.fighters[1].hp = 3000; bNoBlock.fighters[1].maxHp = 3000;
  bNoBlock.fighters[0].traitState['wudao:totalRounds'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 12};
  const rNoBlock = stepBattle(bNoBlock, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const unblockedRedDmg = rNoBlock.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(unblockedRedDmg > 100, `baseline unblocked red dmg should be >100 (got ${unblockedRedDmg})`);

  // Reversed trajectory (血之道, p=1, l=0) vs foe with 0% percent resistance:
  // Gaia blocks red damage, l stays 0 (not added to 正转存伤!), foe takes 100% reflected percent damage, evolves 血(0)->天(2)
  const bRev0 = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foeNoRes]}, data);
  bRev0.fighters[0].hp = 3000; bRev0.fighters[0].maxHp = 3000;
  bRev0.fighters[1].hp = 3000; bRev0.fighters[1].maxHp = 3000;
  bRev0.fighters[0].traitState['wudao:state'].p = 1; // 逆转轨迹
  bRev0.fighters[0].traitState['wudao:state'].l = 0;
  const rRev0 = stepBattle(bRev0, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const rev0GaiaTaken = rRev0.events.find(e => typeof e.damage === 'number')?.damage ?? -1;
  assert.equal(rev0GaiaTaken, 0, 'reversed wudao still blocks incoming attack damage (仍有条件挡伤)');
  assert.equal(getWudao(rRev0.fighters[0]).blockedDmg, 0, 'reversed wudao must NOT accumulate 正转抵挡存伤 l');
  assert.equal(getWudao(rRev0.fighters[0]).path, 2, 'reversed 血之道 must evolve to 天之道 (path=2)');
  const reflectedNoRes = 3000 - rRev0.fighters[1].hp;
  assert.equal(reflectedNoRes, unblockedRedDmg, 'foe with 0% percent resist takes exact 100% reflected percent damage');

  // Reversed trajectory vs foe with 35% percent resistance -> 65%对手红伤粉!
  const bRev35 = createBattle({seed: 501, mode: 'experimental', fighters: [gaia, foe35Res]}, data);
  bRev35.fighters[0].hp = 3000; bRev35.fighters[0].maxHp = 3000;
  bRev35.fighters[1].hp = 3000; bRev35.fighters[1].maxHp = 3000;
  bRev35.fighters[0].traitState['wudao:state'].p = 1;
  bRev35.fighters[0].traitState['wudao:state'].l = 0;
  const rRev35 = stepBattle(bRev35, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const reflected35 = 3000 - rRev35.fighters[1].hp;
  assert.equal(reflected35, Math.floor(unblockedRedDmg * 65 / 100), 'foe with 35% percent resist takes 65% reflected percent damage');
});

test('灭战神决·盖亚 (4766 / 1967): 天之道仅挡非暴击（暴击可穿透），且四滴蚀砚之泪穿透武道挡伤与逆转弹伤', () => {
  const gaia = fullCfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  // 天之道 (path=2) vs guaranteed CRIT -> must NOT block, Gaia takes crit damage, stays in 天之道
  const bCrit = createBattle({seed: 502, mode: 'experimental', fighters: [gaia, foe]}, data);
  bCrit.fighters[0].hp = 3000; bCrit.fighters[0].maxHp = 3000;
  bCrit.fighters[1].hp = 3000; bCrit.fighters[1].maxHp = 3000;
  bCrit.fighters[0].traitState['wudao:state'].n = 2; // 天之道
  bCrit.fighters[0].traitState['wudao:state'].p = 1; // 逆转
  bCrit.fighters[1].mustCritHits = 1;
  const rCrit = stepBattle(bCrit, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const critTaken = rCrit.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(critTaken > 100, `天之道 must NOT block critical hits (got ${critTaken})`);
  assert.equal(rCrit.fighters[1].hp, 3000, '天之道 must NOT reflect critical hits');
  assert.equal(getWudao(rCrit.fighters[0]).path, 2, '天之道 must NOT evolve when pierced by crit');

  // 水王四泪 (canglan:shiyanTear >= 4) disables Gaia's wudao block & reverse reflect in 血之道
  const bTear = createBattle({seed: 503, mode: 'experimental', fighters: [gaia, foe]}, data);
  bTear.fighters[0].hp = 3000; bTear.fighters[0].maxHp = 3000;
  bTear.fighters[1].hp = 3000; bTear.fighters[1].maxHp = 3000;
  bTear.fighters[0].traitState['wudao:state'].p = 1;
  bTear.fighters[0].traitState['canglan:shiyanTear'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 4};
  const rTear = stepBattle(bTear, [{type: 'item', item: 'hp'}, 19369], data, undefined, {meanRoll: true});
  const tearTaken = rTear.events.find(e => typeof e.damage === 'number')?.damage ?? 0;
  assert.ok(tearTaken > 100, `4 蚀砚之泪 must bypass wudao block (got ${tearTaken})`);
  assert.equal(rTear.fighters[1].hp, 3000, '4 蚀砚之泪 must disable reversed wudao reflect');
  assert.equal(getWudao(rTear.fighters[0]).path, 0, 'wudao must NOT evolve when disabled by 4 蚀砚之泪');
});
});

describe('souls-p1-b3', () => {
// P1 Batch 3 soul gap fixes: 4946 万霆神律·雷伊 (2146) / 4800 无极圣武 (2009) / 4950 帝皇之戎 (2149) /
// 4186 镇世·乔特鲁德 (2028) / 3516 混沌地王莱茵哈特 (1985). Each soul gets positive and negative cases.

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

const LEIYI_MOVES = [38536, 29455, 29456, 38537, 38538];
const GAIA_MOVES = [19366, 24779, 24780, 19368, 19369];
const DIHUANG_MOVES = [38566, 29466, 29467, 38568, 38567];
const QIAO_MOVES = [34897, 27496, 27497, 34899, 37295];
const LAI_MOVES = [25872, 25873, 31528, 31527, 38010];
const WUJI_MOVES = [29149, 29150, 38087, 38103, 38088];

const soulCfg = (monsterId, soulId, moveIds) => ({monsterId, moveIds, soul: {mode: 'model', id: soulId}});
const plain = (monsterId = 3056, moveIds = GAIA_MOVES) => ({monsterId, moveIds});
const leiyi = () => soulCfg(4946, 'effectIcon:2146', LEIYI_MOVES);
const dihuang = () => soulCfg(4950, 'effectIcon:2149', DIHUANG_MOVES);
const qiao = () => soulCfg(4186, 'effectIcon:2028', QIAO_MOVES);
const lai = () => soulCfg(3516, 'effectIcon:1985', LAI_MOVES);
const wuji = () => soulCfg(4800, 'effectIcon:2009', WUJI_MOVES);

const turnFx = (id, spec, turns = 5) => ({id, kind: 'turn', turns, hits: null, shield: null, bind: 'self', spec});
const texts = b => b.events.map(e => e.text);
const firstAttack = f => f.moves.map(s => moveById.get(s.id)).find(m => [1, 2].includes(Number(m.Category)) && m.Power > 0).ID;
function attackDamageOn(b, name) {
  const re = new RegExp(`^${name} 受到 (\\d+) 点伤害（克制`);
  for (const t of texts(b)) { const m = re.exec(t); if (m) return Number(m[1]); }
  return null;
}

// =================== 万霆神律·雷伊 (2146) ===================

test('2146 雷伊：全“雷”冠名校验（默认全雷配招为真，混入非雷技能为假）', () => {
  const b = createBattle({seed: 1, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  assert.equal(leiyiAllLeiNamed(b.fighters[0], b), true);
  const fake = {moves: [{id: 38536}, {id: 19366}]};
  assert.equal(leiyiAllLeiNamed(fake, b), false, 'a non-雷 skill breaks the 冠名 condition');
});

test('2146 雷伊：场下存活时对方执行概率低于自身体力%的异常附加 -> 己方获得辰律，当回合结束消回合/强化并麻痹', () => {
  const run = (benchHpPct) => {
    const b = createBattle({seed: 5, mode: 'experimental', teams: [[plain(), leiyi()], [plain()]]}, data);
    const bench = b.teams[0][1];
    bench.hp = Math.floor(bench.maxHp * benchHpPct);
    const foe = b.fighters[1];
    foe.effects.push(turnFx(9101, {op: 'sure'}));
    foe.effects.push(turnFx(9102, {op: 'inflictOnHit', chance: 30, status: 5}));
    foe.stages.spd = 1;
    const out = stepBattle(b, [{type: 'item', item: 'pp'}, firstAttack(foe)], data);
    return {out, bench: out.teams[0][1]};
  };
  const hi = run(1);
  assert.equal(chenlvPoints(hi.bench), 1, '30% status attach < 100% HP -> +1 辰律');
  assert.ok(texts(hi.out).some(t => t.includes('辰律生效')), '辰律 resolves at that turn end');
  assert.equal(hi.out.fighters[1].stages.spd, 0, '辰律 clears foe stat ups');
  const lo = run(0.2);
  assert.equal(chenlvPoints(lo.bench), 0, '30% is not lower than 20% HP -> no 辰律');
});

test('2146 雷伊：场下观察者仅在全雷冠名且概率低于体力%时给辰律', () => {
  const b = createBattle({seed: 6, mode: 'experimental', teams: [[plain(), leiyi()], [plain()]]}, data);
  const bench = b.teams[0][1];
  setStatusChanceObserver((a, c) => leiyiObserveFoeStatusChance(b, a, c));
  try {
    consumeStatusChanceBoost(b.fighters[1], 40);
    assert.equal(chenlvPoints(bench), 1);
    bench.hp = Math.floor(bench.maxHp * 0.3);
    consumeStatusChanceBoost(b.fighters[1], 40);
    assert.equal(chenlvPoints(bench), 1, '40% >= 30% HP -> no gain');
    // own-side attacker never feeds own bench
    bench.hp = bench.maxHp;
    consumeStatusChanceBoost(b.fighters[0], 10);
    assert.equal(chenlvPoints(bench), 1);
  } finally { setStatusChanceObserver(null); }
});

test('2146 雷伊：辰律视为点亮的雷辰，回合开始转化为自身雷辰；2571 先耗自身雷辰再耗辰律', () => {
  const b = createBattle({seed: 7, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  const ly = b.fighters[0];
  grantChenlv(ly, 2, 0);
  assert.equal(leichenCount(ly), 2);
  assert.equal(ownLeichen(ly), 0);
  const out = stepBattle(b, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(ownLeichen(out.fighters[0]), 2, 'turnStart converts 辰律 into own 雷辰');
  assert.equal(chenlvPoints(out.fighters[0]), 0);
  const f = {traitState: {}};
  lightLeichen(f, 1);
  grantChenlv(f, 1, 0);
  consumeLeichen(f, 1);
  assert.equal(ownLeichen(f), 0);
  assert.equal(chenlvPoints(f), 1);
});

test('2146 雷伊：四颗雷辰“ㄣ”形 -> 解除弱化进入 3 回合觉醒；非“ㄣ”形 -> 回满体力并重置雷辰', () => {
  const b = createBattle({seed: 8, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  const shaped = cloneBattleState(b);
  shaped.fighters[0].hp = Math.floor(shaped.fighters[0].maxHp * 0.6);
  shaped.fighters[0].stages.atk = -2;
  lightLeichen(shaped.fighters[0], 4, {shaped: true});
  const s1 = stepBattle(shaped, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(isLeiyiAwakened(s1.fighters[0]), true);
  assert.equal(s1.fighters[0].stages.atk, 0, '觉醒 clears own stat downs');
  assert.ok(s1.fighters[0].hp < s1.fighters[0].maxHp, 'ㄣ branch does not heal');

  const broken = cloneBattleState(b);
  broken.fighters[0].hp = Math.floor(broken.fighters[0].maxHp * 0.6);
  lightLeichen(broken.fighters[0], 4, {shaped: false});
  const s2 = stepBattle(broken, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(isLeiyiAwakened(s2.fighters[0]), false);
  assert.equal(s2.fighters[0].hp, s2.fighters[0].maxHp, 'non-ㄣ heals to full');
  assert.equal(ownLeichen(s2.fighters[0]), 0, 'non-ㄣ resets 雷辰 progress');
});

test('2146 雷伊：回合开始对手无强化 -> 对手伤害减少比例不超过 30%（有强化时不封顶）', () => {
  const dmg = (foeUp, reduce) => {
    const b = createBattle({seed: 9, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
    const foe = b.fighters[1];
    foe.maxHp = 99999; foe.hp = 99999;
    if (foeUp) foe.stages.accuracy = 1;
    if (reduce) foe.effects.push(turnFx(9201, {op: 'incoming', kind: 'attack', pct: 50}));
    b.fighters[0].effects.push(turnFx(9202, {op: 'sure'}));
    const out = stepBattle(b, [38538, {type: 'item', item: 'pp'}], data, cloneBattleState, {meanRoll: true});
    return attackDamageOn(out, foe.name);
  };
  const capped = dmg(false, true) / dmg(false, false);
  const uncapped = dmg(true, true) / dmg(true, false);
  assert.ok(capped > 0.68 && capped < 0.72, `no-up round: 50% reduction capped to 30% (ratio ${capped})`);
  assert.ok(uncapped > 0.48 && uncapped < 0.52, `foe-up round: full 50% reduction (ratio ${uncapped})`);
});

test('2146 雷伊：觉醒状态无视对手先制等级、技能必中（未觉醒对照被闪避）', () => {
  const base = createBattle({seed: 10, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  const atk = LEIYI_MOVES.map(id => moveById.get(id)).find(m => [1, 2].includes(Number(m.Category)) && m.Power > 0 && !m.MustHit) ?? moveById.get(38536);
  const run = (awake) => {
    const b = cloneBattleState(base);
    if (awake) (b.fighters[0].traitState ??= {})['leiyi:awaken'] = {k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0};
    b.fighters[1].nextPriority = 3;
    b.fighters[1].effects.push(turnFx(9301, {op: 'evade', dodge: 100}));
    return stepBattle(b, [atk.ID, firstAttack(b.fighters[1])], data);
  };
  const awake = run(true);
  assert.equal(awake.fighters[1]._roundPriority, 0, 'awakened Leiyi zeroes foe priority');
  assert.ok(!texts(awake).includes('未命中') || texts(awake).filter(t => t === '未命中').length === 1, 'Leiyi own attack never misses');
  assert.ok(attackDamageOn(awake, awake.fighters[1].name) != null, 'awakened attack lands through 100% evade');
  const normal = run(false);
  assert.ok(normal.fighters[1]._roundPriority >= 3, 'non-awakened keeps foe priority');
  if (!atk.MustHit) assert.equal(attackDamageOn(normal, normal.fighters[1].name), null, 'non-awakened attack is dodged');
});

test('2146 雷伊：麻痹未触发且对手免疫百分比伤害 -> 改为汲取（同步扣除对手体力并回血）', () => {
  const b = createBattle({seed: 11, mode: 'experimental', fighters: [leiyi(), plain()]}, data);
  b.fighters[0].effects.push(turnFx(9401, {op: 'sure'}));
  b.sideState = b.sideState ?? [{}, {}];
  b.sideState[1].xinMarkTurns = 5; // 对手免疫固定/百分比伤害与异常
  const foe = b.fighters[1];
  foe.maxHp = 5000; foe.hp = 5000;
  b.fighters[0].hp = Math.floor(b.fighters[0].maxHp * 0.9);
  const out = stepBattle(b, [38538, {type: 'item', item: 'pp'}], data);
  const drain = texts(out).find(t => t.includes('麻痹未触发'));
  assert.ok(drain && drain.includes('汲取'), `percent-immune foe should be 汲取'd: ${drain}`);
  const removed = Number(/汲取 .+? (\d+) 点体力/.exec(drain)[1]);
  assert.ok(removed > 0, 'foe HP is actually removed (no free heal)');
});

// =================== 无极圣武 (2009) ===================

test('2009 无极圣武 亮节：自身概率 ≤50% 的异常附加降为 0，秘咒提升后 >50% 不受影响', () => {
  const holder = {name: '持有者', effects: [turnFx(2009, {op: 'liangjie'}, 3)]};
  assert.equal(finalizeStatusChance(holder, 50), 0);
  assert.equal(finalizeStatusChance(holder, 30), 0);
  assert.equal(finalizeStatusChance(holder, 51), 51);
  assert.equal(finalizeStatusChance({name: 'x', effects: []}, 30), 30, 'no 亮节 -> unchanged');
  holder.nextStatusBoost = {minChance: 0, boostPct: 30};
  assert.equal(consumeStatusChanceBoost(holder, 40), 70, '秘咒 40%→70% escapes 亮节');
});

test('2009 无极圣武 亮节：命中附加 50% 异常光环在亮节下从不生效（对照无亮节会生效）', () => {
  const paralyzedCount = (withLiangjie) => {
    let n = 0;
    for (let seed = 21; seed < 29; seed++) {
      const b = createBattle({seed, mode: 'experimental', fighters: [plain(), plain()]}, data);
      const atkr = b.fighters[0];
      atkr.effects.push(turnFx(9501, {op: 'sure'}));
      atkr.effects.push(turnFx(9502, {op: 'inflictOnHit', chance: 50, status: 5}));
      if (withLiangjie) atkr.effects.push(turnFx(2009, {op: 'liangjie'}, 3));
      const out = stepBattle(b, [firstAttack(atkr), {type: 'item', item: 'pp'}], data);
      if (out.fighters[1].statuses.some(s => s.id === 5)) n++;
    }
    return n;
  };
  assert.equal(paralyzedCount(true), 0);
  assert.ok(paralyzedCount(false) > 0);
});

test('2009 无极圣武 武诛引爆：视敌防御强化为弱化、自身攻击弱化转为对手弱化（叠加上限 -6，不再翻转为自身强化）', () => {
  const ctx = {
    self: {stages: {atk: -2, spAtk: 0}, traitState: {}},
    foe: {effects: [turnFx(2009, {op: 'wuzhu'}, 3)], shield: 0, barrier: 0},
    move: {Category: 1}, state: {round: 1}, outgoingMul: 1, ampAddPct: 0, ampExtraMuls: [], log() {},
  };
  PRIMITIVES.wujiOutgoing({}, ctx);
  assert.equal(ctx.invertFoeUp, true);
  assert.equal(ctx.invertSelfDown, false, 'own downs are no longer flipped into ups');
  assert.equal(ctx.ignoreSelfDown, true);
  assert.equal(ctx.foeDefStageShift, -2);
  const me = {stats: {atk: 400}, stages: {atk: -2}, effects: []};
  assert.equal(attackStat(me, 'atk', null, 'ignore'), 400, 'own atk down ignored');
  const foe = {stats: {def: 300}, stages: {def: 2}, effects: []};
  assert.equal(defenseStat(foe, 'def', true, null, true, -2), 300 * stageMultiplier(-4), '+2 def seen as -2, plus own -2');
  const foe2 = {stats: {def: 300}, stages: {def: -5}, effects: []};
  assert.equal(defenseStat(foe2, 'def', true, null, true, -3), 300 * stageMultiplier(-6), 'capped at -6');
  // 无武诛：保留对手双防强化
  const ctx2 = {...ctx, foe: {effects: [], shield: 0}, self: {stages: {atk: -2}, traitState: {}}};
  delete ctx2.invertFoeUp; delete ctx2.ignoreSelfDown; delete ctx2.foeDefStageShift; delete ctx2.invertSelfDown;
  PRIMITIVES.wujiOutgoing({}, ctx2);
  assert.equal(Boolean(ctx2.ignoreFoeUp), false);
  assert.equal(ctx2.foeDefStageShift, undefined);
  assert.equal(ctx2.invertFoeUp, undefined);
});

// =================== 帝皇之戎 (2149) ===================

test('2149 帝皇之戎：战斗开始时按首发精灵分配主位（场下精灵开局即为帝皇之御，无需 round===0 推断）', () => {
  const lead = createBattle({seed: 31, mode: 'experimental', teams: [[dihuang(), plain()], [plain()]]}, data);
  assert.equal(dihuangRole(lead.teams[0][0]), 0);
  const bench = createBattle({seed: 32, mode: 'experimental', teams: [[plain(), dihuang()], [plain()]]}, data);
  const benchDh = bench.teams[0][1];
  assert.ok(benchDh.traitState['dihuang:role'], 'role assigned at battle start while still on bench');
  assert.equal(dihuangRole(benchDh), 1);
  const spdBefore = benchDh.stats.spd;
  const inSwitch = stepBattle(bench, [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data);
  assert.equal(dihuangRole(inSwitch.fighters[0]), 1);
  assert.equal(inSwitch.fighters[0].stats.spd, spdBefore, '+100 speed applied once only');
});

test('2149 帝皇之戎：副位非空免疫致命一击伤害', () => {
  const b = createBattle({seed: 33, mode: 'experimental', fighters: [dihuang(), plain()]}, data);
  assert.ok(traitCritImmunity(b.fighters[0], b.fighters[1], b, () => 0), 'immuneFoeCrit active');
  assert.equal(traitCritImmunity(b.fighters[1], b.fighters[0], b, () => 0), null);
});

test('2149 帝皇之戎：瀚宇星皇在队 -> 星皇之佑只指定帝皇之戎且不减回合；星皇之赐翻倍', () => {
  const b = createBattle({seed: 34, mode: 'experimental', teams: [[dihuang(), plain()], [plain()]]}, data);
  const dh = b.teams[0][0];
  assert.equal(dihuangHasStarEmperor(b, 0, dh), false);
  assert.equal(metaBatch3BBlocks(dh, 'status'), false);
  const logs = [];
  const fakeState = {...b, teams: [[dh, {monsterId: 3291, hp: 1, maxHp: 1}], b.teams[1]]};
  delete dh.traitState['dihuang:xhYou'];
  PRIMITIVES.dihuangBattleStart({}, {self: dh, state: fakeState, side: 0, log: t => logs.push(t), approx: false});
  assert.equal(metaBatch3BBlocks(dh, 'status'), true, '星皇之佑 blocks statuses');
  assert.equal(metaBatch3BBlocks(dh, 'statDown'), true, '星皇之佑 blocks stat drops');

  const heal = (joined) => {
    const c = createBattle({seed: 35, mode: 'experimental', fighters: [dihuang(), plain()]}, data);
    c.fighters[0].hp = Math.floor(c.fighters[0].maxHp / 2);
    if (joined) c.fighters[0].traitState['dihuang:starEmperorJoined'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
    const out = stepBattle(c, [29466, {type: 'item', item: 'pp'}], data);
    return out.fighters[0].hp;
  };
  const maxHp = createBattle({seed: 35, mode: 'experimental', fighters: [dihuang(), plain()]}, data).fighters[0].maxHp;
  assert.equal(heal(true) - heal(false), Math.floor(maxHp / 8) * 2, '星皇之赐 heals 1/8 ×2 after own action');
});

test('2149 帝皇之戎：讨持有者成为己方场下精灵的效果目标 -> 该场下精灵获得连诛', () => {
  const b = createBattle({seed: 36, mode: 'experimental', teams: [[dihuang()], [plain(), wuji()]]}, data);
  assert.equal(dihuangTaoBenchTarget(b, 1, 4800), 0, 'no 讨 -> nothing');
  b.fighters[1].effects.push({id: 2149, kind: 'turn', turns: null, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'dihuangTao'}});
  assert.equal(hasTao(b.fighters[1]), true);
  assert.equal(dihuangTaoBenchTarget(b, 1, 4800), 1);
  assert.equal(b.teams[1][1].traitState['counter:lianzhu'].n, 1);
});

test('2149 帝皇之戎 连诛：在场无法恢复体力（帝皇之戎在场）、场下随帝皇之戎攻击受 1/8 真伤', () => {
  const healRun = (lz) => {
    const b = createBattle({seed: 37, mode: 'experimental', fighters: [dihuang(), plain()]}, data);
    const foe = b.fighters[1];
    foe.hp = Math.floor(foe.maxHp / 2);
    if (lz) foe.traitState = {...(foe.traitState ?? {}), 'counter:lianzhu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
    const before = foe.hp;
    assert.equal(lianzhuBlocksHeal(b, foe), lz);
    const out = stepBattle(b, [{type: 'item', item: 'pp'}, {type: 'item', item: 'hp'}], data);
    return out.fighters[1].hp - before;
  };
  assert.equal(healRun(true), 0, '连诛 on field blocks healing');
  assert.ok(healRun(false) > 0, 'control heals');

  const b = createBattle({seed: 38, mode: 'experimental', teams: [[dihuang()], [plain(), plain()]]}, data);
  b.fighters[0].effects.push(turnFx(9601, {op: 'sure'}));
  const benchFoe = b.teams[1][1];
  benchFoe.traitState = {...(benchFoe.traitState ?? {}), 'counter:lianzhu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1}};
  const out = stepBattle(b, [38566, {type: 'item', item: 'pp'}], data);
  const after = out.teams[1][1];
  assert.equal(after.maxHp - after.hp, Math.floor(after.maxHp / 8));
});

// =================== 镇世·乔特鲁德 (2028) ===================

test('2028 乔特鲁德：对手附控攻击技（被攻击时尚未附加异常）不再同回合双重结算，只走回合结束回血', () => {
  const run = (withStatus) => {
    const b = createBattle({seed: 41, mode: 'experimental', fighters: [qiao(), plain()]}, data);
    const foe = b.fighters[1];
    foe.effects.push(turnFx(9701, {op: 'sure'}));
    if (withStatus) foe.effects.push(turnFx(9702, {op: 'inflictOnHit', chance: 100, status: 5}));
    return texts(stepBattle(b, [{type: 'item', item: 'pp'}, firstAttack(foe)], data));
  };
  const ctl = run(true);
  assert.equal(ctl.some(t => t.includes('未受异常被攻击')), false, 'status attack -> no 被攻击时 pink');
  assert.equal(ctl.some(t => t.includes('当回合受异常尝试')), true, 'status attack -> turn-end heal');
  const plainAtk = run(false);
  assert.equal(plainAtk.some(t => t.includes('未受异常被攻击')), true, 'plain attack -> pink');
  assert.equal(plainAtk.some(t => t.includes('当回合受异常尝试')), false);
});

test('2028 乔特鲁德：待定粉伤结算只执行一次且与回血互斥', () => {
  const b = createBattle({seed: 42, mode: 'experimental', fighters: [qiao(), plain()]}, data);
  const q = b.fighters[0];
  q.traitState['qiao:pendingPink'] = {k: 'mark', a: 1, p: 0, l: 0, b: b.round, e: 0};
  const logs = [];
  const ctx = {
    self: q, foe: b.fighters[1], state: b, side: 0, log: t => logs.push(t),
    damage: (f, n) => { const d = Math.min(f.hp, n); f.hp -= d; return d; },
    applyPink: (f, n) => n, applyTrue: (f, n) => n, heal: () => 0,
  };
  q._statusAttemptedThisRound = true;
  assert.equal(qiao2028FlushPendingPink(ctx), false, 'status already attempted -> no pink');
  assert.equal(qiao2028FlushPendingPink(ctx), false, 'pending consumed');
  q._statusAttemptedThisRound = false;
  q.traitState['qiao:pendingPink'] = {k: 'mark', a: 1, p: 0, l: 0, b: b.round, e: 0};
  assert.equal(qiao2028FlushPendingPink(ctx), true);
  assert.equal(q.traitState['qiao:pinkFired'].b, b.round);
});

// =================== 混沌地王莱茵哈特 (1985) ===================

test('1985 莱茵哈特 留魂之蛊：一次回血按持有只数全量汲取（每只每回合限 1 次）', () => {
  const hurt = (x, n) => { const a = Math.min(x.hp, n); x.hp -= a; return a; };
  const restore = (x, n) => { const a = Math.min(x.maxHp - x.hp, n); x.hp += a; return a; };
  const f = {hp: 500, maxHp: 1000, traitState: {'counter:liuhunGu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3}}};
  const laiF = {monsterId: 3516, hp: 500, maxHp: 1000};
  const state = {round: 2, fighters: [laiF, f]};
  assert.equal(liuhunGuOnHeal(state, f, 100, hurt, restore), 120, '3 gu -> 3×40 on one heal');
  assert.equal(f.hp, 380);
  assert.equal(laiF.hp, 620, 'on-field Lai recovers the drained HP');
  assert.equal(liuhunGuOnHeal(state, f, 100, hurt, restore), 0, 'each gu once per round');
  state.round = 3;
  assert.equal(liuhunGuOnHeal(state, f, 100, hurt, restore), 120, 'refreshes next round');
  const none = {hp: 500, maxHp: 1000, traitState: {}};
  assert.equal(liuhunGuOnHeal(state, none, 100, hurt, restore), 0);
});

test('1985 莱茵哈特 留魂之蛊：对局内对手吃药回血被 3 只蛊一次汲取 120', () => {
  const b = createBattle({seed: 51, mode: 'experimental', fighters: [lai(), plain()]}, data);
  b.fighters[0].stages.atk = 1;
  const foe = b.fighters[1];
  foe.maxHp = 2000;
  foe.hp = 600;
  foe.traitState = {...(foe.traitState ?? {}), 'counter:liuhunGu': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 3}};
  const out = stepBattle(b, [{type: 'item', item: 'pp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(out.fighters[1].hp, 600 + 250 - 120);
});
});

describe('souls-p1-b4', () => {
const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

// =========================================================================
// 1. 4930 帝皇铠甲 (2125, effectDes 549-553)
// =========================================================================

test('4930 帝皇铠甲(2125): 登场正确挂4种真实五行印记（无伪标记），仅在附加前场上已有印记时触发断回合/消强/解控与补偿', () => {
  const armor = cfg(4930, 'effectIcon:2125', [38483, 29419, 29420, 38484, 38485]);
  const dummy = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);

  // 1) 空场登场：附加 4 种真实五行印记（己方金/火土，对方木/水），无伪名称，且因附加前无印记不触发消除/回血
  const b0 = createBattle({seed: 101, mode: 'experimental', fighters: [armor, dummy]}, data);
  assert.equal(b0.sideState?.[0]?.wuxing?.[WUXING_MARKS.JIN], 5, '己方应获得 5 回合金之肃革');
  assert.equal(b0.sideState?.[0]?.wuxing?.[WUXING_MARKS.HUOTU], 5, '己方应获得 5 回合火土之烈岩');
  assert.equal(b0.sideState?.[1]?.wuxing?.[WUXING_MARKS.MU], 5, '对方应获得 5 回合木之伸曲');
  assert.equal(b0.sideState?.[1]?.wuxing?.[WUXING_MARKS.SHUI], 5, '对方应获得 5 回合水之掩藏');
  assert.equal(b0.sideState?.[0]?.wuxing?.['水之润下'], undefined, '不得存在伪标记水之润下');
  assert.equal(b0.sideState?.[0]?.wuxing?.['火之炎上'], undefined, '不得存在伪标记火之炎上');
  assert.equal(b0.sideState?.[0]?.wuxing?.['土之稼穑'], undefined, '不得存在伪标记土之稼穑');
  assert.equal(wuxingMarkCount(b0), 4);
  assert.equal(b0.fighters[1].effects.some(e => e.id === 2125), false, '空场登场不应触发封技补偿');

  // 2) 场上已有 1 种印记时帝皇铠甲中切登场：新增 3 种 -> 执行断回合、消强、解自身异常；
  // 对手的回合免控会先被消除，追控成功时不单独补偿失败的解控项。
  const lead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bTeam = createBattle({seed: 102, mode: 'experimental', teams: [[lead, armor], [dummy]]}, data);
  grantWuxingMark(bTeam, 0, WUXING_MARKS.JIN, 5);
  bTeam.teams[0][1].hp = bTeam.teams[0][1].maxHp - 300;
  // 给对手挂回合类效果、能力提升、以及免控
  bTeam.fighters[1].effects.push({id: 48, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  bTeam.fighters[1].effects.push({id: 9999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 1.5}});
  bTeam.fighters[1].stages.atk = 2;
  // 切入帝皇铠甲（对手使用普通攻击）
  const bAfterSwitch = stepBattle(bTeam, [{type: 'switch', slot: 1}, 38391], data);
  assert.equal(bAfterSwitch.fighters[1].stages.atk, 0, '新增 3 种印记应消除对手能力提升');
  assert.ok(!bAfterSwitch.events.some(e => e.text.includes('登场控场均未触发')), '追控成功不应补偿');
  assert.ok(bAfterSwitch.events.some(e => e.text.includes('技能无效') || e.text.includes('陷入')),
    '消除成功后应追加五行异常或触发封技补偿');
});

test('4930 帝皇铠甲(2125): 背包4项条件与局内4项核心效果（金留5PP、木阻≤50%异常、水取消场下指向、火土50%穿透+100%唯一主抗）', () => {
  const ally = cfg(4903, null, [38391, 29351, 29352, 38392, 38393], {
    resistance: {primary: 6, primaryPct: 55, secondary: 7, secondaryPct: 18, otherPct: 0},
  });
  const armorBench = cfg(4930, 'effectIcon:2125', [38483, 29419, 29420, 38484, 38485]);
  const foeTianqi = cfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);
  const foeLead = cfg(4762, null, [37912, 29047, 29048, 37913, 37914]);

  const b = createBattle({seed: 103, mode: 'experimental', teams: [[ally, armorBench], [foeLead, foeTianqi]]}, data);

  // ① 水之掩藏：开局对手场下天启帝君发动帝君之援指定对手在场精灵 -> 帝皇铠甲在包内为其挂 5 回合水之掩藏并立即取消帝君之援
  assert.equal(hasWuxingMark(b, 1, WUXING_MARKS.SHUI), true, '对手场下指定在场精灵时应触发水之掩藏');
  assert.equal(
    b.fighters[1].effects.some(e => e.id === 849 && e.spec?.op === 'priority'),
    false,
    '水之掩藏生效时应取消对手场下帝君之援对在场精灵的效果',
  );
  // 反例：无帝皇铠甲时，帝君之援正常生效
  const bNoArmor = createBattle({seed: 103, mode: 'experimental', teams: [[ally], [foeLead, foeTianqi]]}, data);
  assert.equal(
    bNoArmor.fighters[1].effects.some(e => e.id === 849 && e.spec?.op === 'priority'),
    true,
    '无帝皇铠甲时对手帝君之援应正常生效',
  );

  // ② 金之肃革：通过星盘转动清 PP（engine.mjs:2567 已走 clearMoveSlotsPp）触发背包金之肃革并保留 5 点 PP
  const starSoul = cfg(4677, 'effectIcon:1879', [37512, 37513, 37514, 37515, 28810]);
  const bStar = createBattle({seed: 106, mode: 'experimental', teams: [[ally, armorBench], [starSoul]]}, data);
  bStar.fighters[1].traitState['star:dialGuard'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0};
  for (const sl of bStar.fighters[0].moves) { sl.pp = 10; sl.maxPp = 20; }
  const bStar1 = stepBattle(bStar, [29352, 28810], data);
  assert.equal(hasWuxingMark(bStar1, 0, WUXING_MARKS.JIN), true, '己方被清 PP 时背包帝皇应附加 5 回合金之肃革');
  assert.ok(bStar1.fighters[0].moves.some(sl => sl.pp === 5), '金之肃革生效时被清 PP 技能应保留 5 点 PP');
  assert.ok(bStar1.fighters[0].moves.every(sl => sl.pp >= 5), '金之肃革下没有任何技能 PP 被清为 0');

  // ③ 木之伸曲：对方执行 ≤50% 概率异常附加（15877 不幸之爪 30% 中毒）时，背包帝皇为其附加木之伸曲并直接阻断；100% 异常不受阻断
  const foeLow = cfg(4762, null, [15877, 37912, 29047, 29048, 37914]);
  const allyClean = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bMu = createBattle({seed: 107, mode: 'experimental', teams: [[allyClean, armorBench], [foeLow]]}, data);
  const bMu1 = stepBattle(bMu, [29352, 15877], data);
  assert.equal(hasWuxingMark(bMu1, 1, WUXING_MARKS.MU), true, '对方执行 ≤50% 概率异常时应为其附加木之伸曲');
  assert.equal(bMu1.fighters[0].statuses.length, 0, '木之伸曲应阻断 ≤50% 概率异常附加');
  assert.ok(bMu1.events.some(e => e.text.includes('木之伸曲')), '战报应记录木之伸曲阻断');
  // 正反对比：100% 概率异常（29047 100% 诅咒）不受木之伸曲阻断
  const bMu100 = stepBattle(bMu1, [{type: 'item', item: 'hp'}, 29047], data);
  assert.ok(bMu100.fighters[0].statuses.length > 0 || bMu100.events.some(e => e.text.includes('诅咒')), '100% 概率异常不应被木之伸曲阻断');

  // ④ 火土之烈岩：己方攻击伤害因免疫归 0 时触发火土之烈岩；生效后无视 50% 减伤且唯一最高主抗升至 100%
  const bHt = createBattle({seed: 108, mode: 'experimental', teams: [[ally, armorBench], [foeLead]]}, data);
  bHt.fighters[1].attackImmuneHits = 1; // 令己方攻击(38392 不穿盔)被免疫归 0
  const bHt1 = stepBattle(bHt, [38392, 29048], data);
  assert.equal(hasWuxingMark(bHt1, 0, WUXING_MARKS.HUOTU), true, '己方攻击伤害因免疫归 0 时应附加 5 回合火土之烈岩');
  assert.equal(bHt1.fighters[0]._huotuActive, true);

  // 唯一最高主抗（疲惫 55% > 害怕 18%）在火土之烈岩下升至 100% 必免
  let fatigueLanded = 0;
  for (let k = 0; k < 20; k++) {
    bHt1.fighters[0].statuses = [];
    bHt1.fighters[0].resistImmuneTurns = 0;
    const r = applyStatusResult(bHt1.fighters[0], 6, 2, () => {}, bHt1.fighters[1], () => 0.99);
    if (r.succeeded) fatigueLanded++;
  }
  assert.equal(fatigueLanded, 0, '火土之烈岩应将唯一最高抗性（疲惫）提升至 100%');
  assert.equal(bHt1.fighters[0].resistImmuneTurns, 2, '异常抗性触发应赋予 2 回合异常免疫窗口');
  // 非最高项（害怕 18%）不升至 100%（清掉上一轮抗性免疫窗口后独立验证概率）
  bHt1.fighters[0].statuses = [];
  bHt1.fighters[0].resistImmuneTurns = 0;
  const secRes = applyStatusResult(bHt1.fighters[0], 7, 2, () => {}, bHt1.fighters[1], () => 0.5);
  assert.equal(secRes.succeeded, true, '非最高抗性项不应被火土之烈岩升至 100%');
  // 并列最高（55% / 55%）不唯一 -> 不升至 100%
  bHt1.fighters[0].resistance = {primary: 6, primaryPct: 55, secondary: 7, secondaryPct: 55, otherPct: 0};
  bHt1.fighters[0].statuses = [];
  bHt1.fighters[0].resistImmuneTurns = 0;
  const tieRes = applyStatusResult(bHt1.fighters[0], 6, 2, () => {}, bHt1.fighters[1], () => 0.8);
  assert.equal(tieRes.succeeded, true, '存在并列最高抗性时不应升至 100%');

  // 50% 穿透减伤对比：同一受击方挂次数型 60% 减伤（不被 38391 技效时断回合清除），有火土之烈岩时伤害应高于无火土之烈岩
  const bCmpA = createBattle({seed: 109, mode: 'experimental', fighters: [ally, foeLead]}, data);
  const bCmpB = createBattle({seed: 109, mode: 'experimental', fighters: [ally, foeLead]}, data);
  bCmpA.fighters[1].effects.push({id: 1265, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, spec: {op: 'incoming', kind: 'attack', pct: 60, left: 1}});
  bCmpB.fighters[1].effects.push({id: 1265, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, spec: {op: 'incoming', kind: 'attack', pct: 60, left: 1}});
  grantWuxingMark(bCmpB, 0, WUXING_MARKS.HUOTU, 5);
  const rA = stepBattle(bCmpA, [38391, 29048], data);
  const rB = stepBattle(bCmpB, [38391, 29048], data);
  const dmgA = bCmpA.fighters[1].maxHp - rA.fighters[1].hp;
  const dmgB = bCmpB.fighters[1].maxHp - rB.fighters[1].hp;
  assert.ok(dmgB > dmgA * 1.4, `火土之烈岩 50% 穿透 60% 减伤后伤害应显著提升（有火土 ${dmgB} vs 无火土 ${dmgA}）`);
});

// =========================================================================
// 2. 4995 镇世神岳·玄武 (2144, effectDes 571, 572)
// =========================================================================

test('4995 镇世神岳·玄武(2144): 开局双防转化、在包主动切视作驱逐、系别不可剥离、无强免秒杀', () => {
  const xuanwu = cfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 300, spDef: 400, spd: 350},
  });
  const allyLead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foeLead = cfg(4911, null, [29369, 29370, 25563, 38418, 38419]);
  const foeBench = cfg(4762, null, [37912, 29047, 29048, 37913, 37914]);

  // 1) 开局在场下也完成双防 15% (+120) 转化（速度不变）
  const b0 = createBattle({seed: 201, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead, foeBench]]}, data);
  const xw = b0.teams[0][1];
  assert.equal(xw.stats.atk, 520, '开局双防 15%（120）应加到攻击');
  assert.equal(xw.stats.def, 520, '开局双防 15%（120）应加到防御');
  assert.equal(xw.maxHp, 1120, '开局双防 15%（120）应加到体力上限');
  assert.equal(xw.stats.spd, 350, '速度不应获得双防转化');

  // 2) 在包内存活时，双方主动下场均视作驱逐下场
  const bSw = stepBattle(b0, [38391, {type: 'switch', slot: 1}], data);
  const swEvt = bSw.events.find(e => e.switchSlot === 1);
  assert.equal(swEvt?.expelled, true, '玄武存活在包时，对方主动下场应视作驱逐下场');
  assert.equal(bSw.fighters[1]._voluntarySwitchIn, undefined);
  // 反例：玄武阵亡后，主动下场不再视作驱逐
  const bDeadXw = createBattle({seed: 201, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead, foeBench]]}, data);
  bDeadXw.teams[0][1].hp = 0;
  const bSwNormal = stepBattle(bDeadXw, [38391, {type: 'switch', slot: 1}], data);
  const swEvtNormal = bSwNormal.events.find(e => e.switchSlot === 1);
  assert.equal(swEvtNormal?.expelled, false, '玄武阵亡后，主动下场不再视作驱逐');

  // 3) 在包内存活时，己方系别不可被对手剥离（如 2365 变龙系）
  const bType = createBattle({seed: 202, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead]]}, data);
  const origType = bType.fighters[0].type;
  bType.fighters[1].effects.push({id: 2365, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'nextAttackMakeDragon', left: 1}});
  const bType1 = stepBattle(bType, [29352, 38418], data);
  assert.equal(bType1.fighters[0].type, origType, '玄武存活在包时，己方系别不可被对手剥离');
  // 反例：玄武阵亡后，系别可被剥离为龙系(15)
  bType.teams[0][1].hp = 0;
  const bType2 = stepBattle(bType, [29352, 38418], data);
  assert.equal(bType2.fighters[0].type, 15, '玄武阵亡后，己方系别可被剥离为龙系');

  // 4) 回合初无强化 -> 当回合免疫秒杀；有强化时不免疫
  const bKill = createBattle({seed: 203, mode: 'experimental', fighters: [xuanwu, foeLead]}, data);
  const bKill1 = stepBattle(bKill, [29463, 29370], data); // 29463 结束时玄武无强化 -> 回合初挂了免疫秒杀
  // 直接在回合 1 验证无强化玄武当回合免疫秒杀
  const bKillTest = createBattle({seed: 204, mode: 'experimental', fighters: [xuanwu, foeLead]}, data);
  // 跑 1 回合（双方用不会强化玄武的招），检查回合初标记
  const bKillStep = stepBattle(bKillTest, [38548, 29370], data);
  assert.equal(bKillStep.fighters[0].traitState['xuanwu:immuneKill']?.b, 1, '无强化回合初应记录当回合免疫秒杀');
  const killLogs = [];
  const resBlocked = executeInstantKill(bKillStep, bKillStep.fighters[1], bKillStep.fighters[0], m => killLogs.push(m));
  assert.equal(resBlocked, 0, '当回合免疫秒杀生效时秒杀应被阻断');
  assert.ok(bKillStep.fighters[0].hp > 0);
  // 反例：有强化时回合初不获得免疫秒杀
  bKillStep.fighters[0].stages.atk = 1;
  const bKillStep2 = stepBattle(bKillStep, [38548, 29370], data);
  assert.notEqual(bKillStep2.fighters[0].traitState['xuanwu:immuneKill']?.b, 2, '有能力提升时回合初不应获得免秒杀');
});

test('4995 镇世神岳·玄武(2144): <100%异常叠气吞山河(571)满5层永久八方真武帝(572)，以及双方先后手分支+2回合八方真武帝', () => {
  const xuanwu = cfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550], {
    stats: {hp: 1200, atk: 450, def: 450, spAtk: 300, spDef: 450, spd: 300},
  });
  // 4762 携带 15877 不幸之爪 (30% < 100% 中毒) 与 29047 (100% 诅咒)
  const foeProb = cfg(4762, null, [15877, 37912, 29047, 29048, 37914], {
    stats: {hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 600},
  });
  const foeTianqi = cfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582], {
    stats: {hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 600},
  });

  // 反例：100% 概率异常（29047 100% 诅咒）不触发气吞山河
  const b100 = createBattle({seed: 2041, mode: 'experimental', fighters: [xuanwu, foeProb]}, data);
  const b100After = stepBattle(b100, [29464, 29047], data);
  assert.equal(qitunLayers(b100After.fighters[0]), 0, '100% 概率异常不应触发气吞山河');

  let b = createBattle({seed: 205, mode: 'experimental', fighters: [xuanwu, foeProb]}, data);
  // 连续 5 回合对手执行 <100% 概率异常 (15877) -> 每回合最多 +1 层气吞山河，满 5 层永久解锁八方真武帝
  for (let r = 1; r <= 5; r++) {
    b.fighters[0].hp = b.fighters[0].maxHp;
    b.fighters[1].hp = b.fighters[1].maxHp;
    b.fighters[0].statuses = [];
    for (const sl of b.fighters[1].moves) sl.pp = sl.maxPp ?? 10;
    b = stepBattle(b, [{type: 'item', item: 'hp'}, 15877], data);
    assert.equal(qitunLayers(b.fighters[0]), r, `第 ${r} 回合应累计 ${r} 层气吞山河`);
  }
  assert.equal(hasBafangZhenwudi(b.fighters[0]), true, '气吞山河满 5 层应本场战斗永久拥有八方真武帝');

  // 八方真武帝效果验证：免疫攻击伤害、固定伤害、百分比伤害，且技能必定命中无视攻击无效
  b.fighters[0].hp = b.fighters[0].maxHp;
  b.fighters[0].effects.push({id: 999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', spec: {op: 'blockAttack'}});
  const hpBefore = b.fighters[0].hp;
  const foeHpBefore = b.fighters[1].hp;
  const bBafang = stepBattle(b, [38548, 37912], data);
  assert.equal(bBafang.fighters[0].hp, hpBefore, '八方真武帝应免疫攻击/固伤/粉伤');
  assert.ok(bBafang.fighters[1].hp < foeHpBefore, '八方真武帝应强制执行命中效果，无视攻击技能无效');

  // 双方先手分支：对手先出手且其 PP 最低首位技能为 0 -> 玄武回满 PP 并获得 2 回合八方真武帝
  const bPrio = createBattle({seed: 206, mode: 'experimental', fighters: [xuanwu, foeTianqi]}, data);
  bPrio.fighters[1].moves[1].pp = 0; // 对手最低 PP 技能为 0
  bPrio.fighters[0].moves[0].pp = 1; // 玄武消耗了 PP
  const bPrio1 = stepBattle(bPrio, [29464, 25898], data);
  assert.equal(bPrio1.fighters[0].moves[0].pp, bPrio1.fighters[0].moves[0].maxPp, '双方先手分支对手最低PP为0时玄武应回满全部PP');
  assert.equal(hasBafangZhenwudi(bPrio1.fighters[0]), true, 'PP=0 分支应获得 2 回合八方真武帝');

  // 双方后手分支：对手（天启帝君，免疫百分比伤害）先出手、玄武后出手 -> 玄武回血并附粉伤被免粉 -> 玄武获 2 回合八方真武帝
  // 使用 2v2 队伍避免天启帝君 1v1「帝君之威」封回血
  const benchDummy = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bPost = createBattle({seed: 207, mode: 'experimental', teams: [[xuanwu, benchDummy], [foeTianqi, benchDummy]]}, data);
  bPost.fighters[0].hp = bPost.fighters[0].maxHp - 300;
  const bPost1 = stepBattle(bPost, [29463, 25899], data);
  assert.equal(hasBafangZhenwudi(bPost1.fighters[0]), true, '后手分支对手免疫百分比伤害时玄武应获得 2 回合八方真武帝');
});

// =========================================================================
// 3. 4911 星光·艾欧丽娅 (2097, effectDes 524, 525)
// =========================================================================

test('4911 星光·艾欧丽娅(2097): 骑士决斗进场解异、强转第五、无第五禁动、阵亡/主动切转落败（危机感+1/封击败与被击败/最后1只失效/自身4回合）', () => {
  const aiou = cfg(4911, 'effectIcon:2097', [29369, 29370, 25563, 38418, 38419], {
    stats: {hp: 1000, atk: 500, def: 400, spAtk: 300, spDef: 400, spd: 550},
  });
  const aiouMate = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foeZhakesi = cfg(4762, 'effectIcon:1973', [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 500, spDef: 400, spd: 450},
  });
  const foeMate = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);

  // 1) 登场附加骑士决斗，进入时解除异常，且对手下次技能强转为第五技能 (37914)
  const b0 = createBattle({seed: 301, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  assert.equal(hasKnightDuel(b0.fighters[0]), true, '艾欧登场双方应进入骑士决斗');
  assert.equal(hasKnightDuel(b0.fighters[1]), true);

  // 对手提交非第五技能 37912 -> 应被转化为第五技能 37914
  const b1 = stepBattle(b0, [38419, 37912], data);
  assert.ok(b1.events.some(e => e.text.includes('转化为第五技能')), '骑士决斗下对手下次技能应转化为第五技能');

  // 2) 无可用第五技能时无法行动
  const bNoFifth = createBattle({seed: 302, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const foeFifth = bNoFifth.fighters[1].moves.find(m => m.fifth);
  foeFifth.pp = 0; // 对手没有可用第五技能
  const bNoFifth1 = stepBattle(bNoFifth, [29370, 37912], data);
  assert.ok(bNoFifth1.events.some(e => e.text.includes('无可用第五技能')), '无可用第五技能时在骑士决斗下无法行动');

  // 3) 主动下场：骑士决斗 -> 骑士决斗·落败（危机感 +1，对手解除骑士决斗，下场保留）
  const bSw = createBattle({seed: 303, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const bSw1 = stepBattle(bSw, [29370, {type: 'switch', slot: 1}], data);
  assert.equal(isDuelDefeatActive(bSw1.teams[1][0]), true, '主动下场后原精灵骑士决斗应转为落败且下场保留');
  assert.equal(hasKnightDuel(bSw1.fighters[0]), false, '对手骑士决斗消失时自身应解除骑士决斗');
  assert.equal(getSideCrisis(bSw1, 1), 1, '骑士决斗·落败应令己方危机感 +1');

  // 4) 骑士决斗·落败封锁击败类效果与被击败类效果，且最后 1 只时失效
  const bDef = createBattle({seed: 304, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  // 让 foeZhakesi 先主动切出获得落败，再切回场上
  const bDef1 = stepBattle(bDef, [29370, {type: 'switch', slot: 1}], data);
  const bDef2 = stepBattle(bDef1, [29370, {type: 'switch', slot: 0}], data);
  assert.equal(isDuelDefeatActive(bDef2.fighters[1]), true, '切回场上后落败应保留生效');
  // (a) 封被击败类效果：foeZhakesi 阵亡时不触发 zhakesiOnKo（不削减艾欧体力上限）
  const aiouMaxHpBefore = bDef2.fighters[0].maxHp;
  bDef2.fighters[0].stats.atk = 2000; // 足以击穿咤克斯残血护盾直接击杀
  bDef2.fighters[1].hp = 1;
  const bDefKo = stepBattle(bDef2, [38418, 29048], data);
  assert.equal(bDefKo.fighters[1].hp, 0, '艾欧应击杀处于落败的咤克斯');
  assert.equal(bDefKo.fighters[0].maxHp, aiouMaxHpBefore, '骑士决斗·落败应阻断被击败类效果（咤克斯不削艾欧血上限）');
  assert.ok(bDefKo.events.some(e => e.text.includes('无法触发被击败类效果')));

  // (b) 封击败类效果：foeZhakesi 击杀艾欧时不触发 zhakesiAfterAttack（不加 35 能力与 2 层魔王咒怨）
  const bDefKill = createBattle({seed: 305, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const bDk1 = stepBattle(bDefKill, [29370, {type: 'switch', slot: 1}], data);
  const bDk2 = stepBattle(bDk1, [29370, {type: 'switch', slot: 0}], data);
  bDk2.fighters[0].hp = 1;
  const layersBefore = devilCurseLayers(bDk2.fighters[1]);
  const atkBefore = bDk2.fighters[1].stats.atk;
  const bDk3 = stepBattle(bDk2, [29370, 37912], data);
  assert.equal(bDk3.fighters[0].hp, 0);
  assert.equal(devilCurseLayers(bDk3.fighters[1]), layersBefore, '骑士决斗·落败应阻断击败类效果（咤克斯击败不加魔王咒怨）');
  assert.equal(bDk3.fighters[1].stats.atk, atkBefore, '骑士决斗·落败应阻断击败类效果（咤克斯击败不加全能力）');

  // (c) 最后 1 只精灵时骑士决斗·落败失效（危机感归 0）
  bDk2.teams[1][1].hp = 0; // 让 foeMate 阵亡，foeZhakesi 成为最后 1 只
  bDk2.teams[1][0].teamAlive = 1;
  assert.equal(isDuelDefeatActive(bDk2.teams[1][0]), false, '自身为最后 1 只存活精灵时，骑士决斗·落败应失效');
  assert.equal(getSideCrisis(bDk2, 1), 0, '落败失效后危机感不再 +1');

  // (d) 艾欧自身骑士决斗·落败仅持续 4 回合
  const bAiouDef = createBattle({seed: 306, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  let bCur = stepBattle(bAiouDef, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(isDuelDefeatActive(bCur.teams[0][0]), true, '艾欧主动下场后进入 4 回合落败');
  for (let t = 0; t < 4; t++) {
    bCur.fighters[0].hp = bCur.fighters[0].maxHp;
    bCur.fighters[1].hp = bCur.fighters[1].maxHp;
    bCur = stepBattle(bCur, [29352, 29048], data);
  }
  assert.equal(isDuelDefeatActive(bCur.teams[0][0]), false, '艾欧自身的骑士决斗·落败应在 4 回合后结束');
});

// =========================================================================
// 4. 4762 湮灭之主·咤克斯 (1973, effectDes 292)
// =========================================================================

test('4762 湮灭之主·咤克斯(1973): 开局扫描对方瞬杀、背包免疫秒杀转层数、秒杀额外通杀对方所有同血量精灵', () => {
  const zhakesi = cfg(4762, 'effectIcon:1973', [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1100, atk: 450, def: 400, spAtk: 550, spDef: 400, spd: 500},
  });
  const allyLead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foe1 = cfg(4903, null, [38391, 29351, 29352, 38392, 38393], {
    characteristic: 'shunsha',
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });
  const foe2 = cfg(4911, null, [29369, 29370, 25563, 38418, 38419], {
    characteristic: 'shunsha',
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });
  const foe3 = cfg(4930, null, [38483, 29419, 29420, 38484, 38485], {
    characteristic: 'jianying',
    stats: {hp: 850, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });

  // ① 战斗开始扫描对方瞬杀特性精灵数（foe1 + foe2 = 2 只，foe3 不是瞬杀）-> 即使咤克斯在场下也获 2 层魔王咒怨
  const b0 = createBattle({seed: 401, mode: 'experimental', teams: [[allyLead, zhakesi], [foe1, foe2, foe3]]}, data);
  assert.equal(devilCurseLayers(b0.teams[0][1]), 2, '开局对方 2 只瞬杀特性精灵，场下咤克斯应获得 2 层魔王咒怨');

  // ② 在包内时对方触发秒杀 -> 改为使咤克斯获得 1 层魔王咒怨，目标不死！
  const logs = [];
  const killRes = executeInstantKill(b0, b0.fighters[1], b0.fighters[0], m => logs.push(m));
  assert.equal(killRes, 0, '咤克斯在包内时应拦截对手秒杀');
  assert.ok(b0.fighters[0].hp > 0, '被秒杀目标应存活');
  assert.equal(devilCurseLayers(b0.teams[0][1]), 3, '对手秒杀应转为咤克斯 +1 层魔王咒怨（2 -> 3）');

  // ③ 咤克斯触发秒杀（通过第五 37914 绝灭·万物哀鸣）：额外选中对方所有同血量精灵（foe1=1000, foe2=1000 同死；foe3=850 存活）
  const bKill = createBattle({seed: 402, mode: 'experimental', teams: [[zhakesi], [foe1, foe2, foe3]]}, data);
  assert.equal(devilCurseLayers(bKill.fighters[0]), 2);
  // 绝灭·万物哀鸣：先回满对手血(1000)再耗 5 PP -> 层数 2+5=7 > 5 -> 秒杀 foe1(hp=1000) -> 通杀同血 foe2(hp=1000)，foe3(hp=850) 存活
  const bKill1 = stepBattle(bKill, [37914, 29352], data);
  assert.equal(bKill1.teams[1][0].hp, 0, '主目标 foe1 (1000 HP) 应被秒杀');
  assert.equal(bKill1.teams[1][1].hp, 0, '同体力场下 foe2 (1000 HP) 应被魔王咒怨连带秒杀');
  assert.equal(bKill1.teams[1][2].hp, 850, '不同体力场下 foe3 (850 HP) 应存活');
});

// =========================================================================
// 5. 4903 帝录天锋 (2090)
// =========================================================================

test('4903 帝录天锋(2090): 补齐第6档(+30%固/粉伤实效)与出战次数/触发次数分离（6次锁登场、免弱回合初突破）', () => {
  const dilu = cfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 550, spDef: 400, spd: 500},
  });
  const mate = cfg(4930, null, [38483, 29419, 29420, 38484, 38485]);
  const foe = cfg(4762, null, [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 300},
  });

  // 1) 模拟第 6 次登场（此前触发 5 次）：触发全部 6 阶效果，含第 6 阶 pinkOutgoingAmp 30%
  const b = createBattle({seed: 501, mode: 'experimental', teams: [[mate, dilu], [foe]]}, data);
  b.teams[0][1].traitState = {
    'dilu:entries': {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 5},
    'dilu:triggers': {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 5},
  };
  const b6 = stepBattle(b, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(b6.fighters[0].traitState['dilu:entries'].n, 6, '出战次数应为 6');
  assert.equal(b6.fighters[0].traitState['dilu:triggers'].n, 6, '触发次数应为 6');
  assert.ok(
    b6.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp' && e.spec.pct === 30),
    '第 6 阶登场效果应附加 2 回合 +30% 固/粉伤 (pinkOutgoingAmp)',
  );

  // 2) 验证 pinkOutgoingAmp 确实对粉伤生效（对比有/无第 6 阶时 38393 造成的 >300 攻伤触发 1/3 吸血粉伤）
  const diluHighSpAtk = cfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 900, spDef: 400, spd: 500},
  });
  const bPinkNo = createBattle({seed: 502, mode: 'experimental', fighters: [diluHighSpAtk, foe]}, data);
  const bPinkYes = createBattle({seed: 502, mode: 'experimental', fighters: [diluHighSpAtk, foe]}, data);
  bPinkYes.fighters[0].effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'pinkOutgoingAmp', pct: 30}});
  const pNo = stepBattle(bPinkNo, [38393, 29048], data);
  const pYes = stepBattle(bPinkYes, [38393, 29048], data);
  // 帝录造成 >300 攻伤触发 1/3 最大体力(500)百分比伤害：有 +30% 增粉时粉伤高出 150 点
  assert.ok(pYes.fighters[1].hp < pNo.fighters[1].hp, `第 6 阶 +30% 增粉应提高百分比伤害（有 ${pYes.fighters[1].hp} vs 无 ${pNo.fighters[1].hp}）`);

  // 3) 触发次数 === 6 时，第 7 次登场被锁住不触发登场效果；但高血回合初遇免弱对手重新触发并把 triggers 推至 7，解锁后续登场
  const b7Pre = stepBattle(b6, [{type: 'switch', slot: 0}, 29048], data);
  const b7 = stepBattle(b7Pre, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(b7.fighters[0].traitState['dilu:entries'].n, 7);
  assert.equal(b7.fighters[0].traitState['dilu:triggers'].n, 6, '触发次数为 6 时登场应被锁住且不增加触发次数');
  assert.equal(b7.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp'), false);

  // 对手挂免弱（47）-> 回合初降弱失败 -> 重新触发 6 阶登场效果且 triggers 升为 7
  b7.fighters[1].effects.push({id: 47, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  const bUnlock = stepBattle(b7, [29352, 29048], data);
  assert.equal(bUnlock.fighters[0].traitState['dilu:triggers'].n, 7, '回合初补偿重新触发应将触发次数推进至 7 突破 6 次锁');
  assert.ok(bUnlock.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp' && e.spec.pct === 30));
});

// =========================================================================
// 6. 3847 魂帝·天循道 (1620 & 2526 咽咎尸骸 effectDes 530)
// =========================================================================

test('3847 魂帝·天循道(1620): 魂印受击高/低伤边界与异常吸血，以及 2526 咽咎尸骸召唤/剥离增伤/致死+50能力/6异常秒杀闭环', () => {
  const hundi = cfg(3847, 'effectIcon:1620', [33205, 29011, 26687, 33207, 38455], {
    stats: {hp: 1100, atk: 550, def: 400, spAtk: 350, spDef: 400, spd: 500},
  });
  const mateDead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foe = cfg(4762, null, [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1500, atk: 450, def: 400, spAtk: 500, spDef: 400, spd: 350},
  });

  // 1) 战斗开始携带 38455 (SE 2526) 自动召唤 1 具咽咎尸骸
  const b0 = createBattle({seed: 601, mode: 'experimental', teams: [[hundi, mateDead], [foe]]}, data);
  assert.equal(yanjiuCount(b0.fighters[0]), 1, '开局应召唤 1 具咽咎尸骸');

  // 2) 剥离单系别记录使咒骸魂契本场增伤 +50/单系别
  recordHundiTypeStrip(b0.fighters[0], 2);
  assert.equal(getYanjiuContractBonus(b0.fighters[0]), 100, '剥离 2 种单系别应使咒骸魂契本场增伤 +100');

  // 3) 魂帝行动阶段结束时，对手身处 6 种异常 -> 消耗 1 具咽咎尸骸并秒杀对手
  b0.fighters[1].statuses = [
    {id: 1, turns: 2}, {id: 2, turns: 2}, {id: 3, turns: 2},
    {id: 5, turns: 2}, {id: 6, turns: 2}, {id: 7, turns: 2},
  ];
  const bExec = stepBattle(b0, [26687, 29048], data);
  assert.equal(bExec.fighters[1].hp, 0, '对手身处 6 种异常时魂帝行动阶段结束应消耗 1 具咽咎尸骸秒杀对手');
  assert.equal(yanjiuCount(bExec.fighters[0]), 0, '触发 6 异常秒杀后应消耗 1 具咽咎尸骸');

  // 4) 魂帝每回合首次造成致死伤害时，所有能力值提升 50 点（有咽咎尸骸时）
  const bLethal = createBattle({seed: 602, mode: 'experimental', teams: [[hundi], [foe]]}, data);
  bLethal.fighters[1].hp = 10;
  const atkBefore = bLethal.fighters[0].stats.atk;
  const maxHpBefore = bLethal.fighters[0].maxHp;
  const bLethal1 = stepBattle(bLethal, [33205, 29048], data);
  assert.equal(bLethal1.fighters[1].hp, 0);
  assert.equal(bLethal1.fighters[0].stats.atk, atkBefore + 50, '首次造成致死伤害时全能力应 +50');
  assert.equal(bLethal1.fighters[0].maxHp, maxHpBefore + 50, '首次造成致死伤害时体力上限应 +50');

  // 5) 魂帝登场时令双方 1 只阵亡精灵消逝并召唤 1 具咽咎尸骸
  const bEntry = createBattle({seed: 603, mode: 'experimental', teams: [[mateDead, hundi], [foe]]}, data);
  assert.equal(yanjiuCount(bEntry.teams[0][1]), 1, '场下开局已有 1 具');
  bEntry.teams[0][0].hp = 0; // 让首发阵亡，强切魂帝上场（或造一只敌方阵亡替补）
  const foeBench = cfg(4930, null, [38483, 29419, 29420, 38484, 38485]);
  const bEntry2 = createBattle({seed: 604, mode: 'experimental', teams: [[mateDead, hundi], [foe, foeBench]]}, data);
  bEntry2.teams[1][1].hp = 0;
  const bEntrySw = stepBattle(bEntry2, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(bEntrySw.teams[1][1].vanished, true, '魂帝登场应令 1 只阵亡精灵消逝');
  assert.equal(yanjiuCount(bEntrySw.fighters[0]), 2, '消逝阵亡精灵后应额外召唤 1 具咽咎尸骸（1 -> 2）');

  // 6) 魂印 1620：受攻伤 < 300 时下回合先制+1且增伤 100%；受攻伤 > 300 时消回合 + 100% 粉伤反弹 + 疲惫
  const bLow = createBattle({seed: 605, mode: 'experimental', fighters: [hundi, foe]}, data);
  // 降低对手攻确保 <300 伤害
  bLow.fighters[1].stats.atk = 150;
  const bLow1 = stepBattle(bLow, [26687, 37912], data);
  assert.equal(bLow1.fighters[0].traitState['hundi:lowHitBoost']?.b, 2, '受攻伤 < 300 应预约下回合先+1与增伤100%');

  const bHigh = createBattle({seed: 606, mode: 'experimental', fighters: [hundi, foe]}, data);
  bHigh.fighters[1].stats.spAtk = 900;
  bHigh.fighters[1].effects.push({id: 9998, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 1.5}});
  const foeHpBefore = bHigh.fighters[1].hp;
  const bHigh1 = stepBattle(bHigh, [26687, 37913], data);
  assert.equal(bHigh1.fighters[1].effects.some(e => e.id === 9998), false, '受攻伤 > 300 应消除对手回合类效果');
  assert.ok(bHigh1.fighters[1].hp < foeHpBefore, '受攻伤 > 300 应反弹 100% 百分比伤害');
  assert.ok(bHigh1.fighters[1].statuses.some(s => s.id === 6), '受攻伤 > 300 应令对手疲惫');
});
});
