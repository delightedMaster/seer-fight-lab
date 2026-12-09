// P1 Batch 3 soul gap fixes: 4946 万霆神律·雷伊 (2146) / 4800 无极圣武 (2009) / 4950 帝皇之戎 (2149) /
// 4186 镇世·乔特鲁德 (2028) / 3516 混沌地王莱茵哈特 (1985). Each soul gets positive and negative cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, attackStat, defenseStat, stageMultiplier} from './engine.mjs';
import {PRIMITIVES, traitCritImmunity} from './traits/index.mjs';
import {finalizeStatusChance, consumeStatusChanceBoost, setStatusChanceObserver} from './statuses.mjs';
import {
  ownLeichen, chenlvPoints, leichenCount, isLeiyiAwakened, lightLeichen, grantChenlv, consumeLeichen, dihuangRole, hasTao,
} from './effects/meta-batch3b.mjs';
import {
  leiyiAllLeiNamed, leiyiObserveFoeStatusChance, dihuangTaoBenchTarget, lianzhuBlocksHeal, metaBatch3BBlocks,
  dihuangHasStarEmperor,
} from './traits/meta-ops-b3b.mjs';
import {liuhunGuOnHeal, qiao2028FlushPendingPink} from './traits/meta-ops-b3a.mjs';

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
  // 无武诛：只无视强化，不设置转移/翻转
  const ctx2 = {...ctx, foe: {effects: [], shield: 0}, self: {stages: {atk: -2}, traitState: {}}};
  delete ctx2.invertFoeUp; delete ctx2.ignoreSelfDown; delete ctx2.foeDefStageShift; delete ctx2.invertSelfDown;
  PRIMITIVES.wujiOutgoing({}, ctx2);
  assert.equal(ctx2.ignoreFoeUp, true);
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
