// Issue #37: remaining 15 engine-tractable 1-2999 soul mechanics (96, 99, 116, 125, 128, 129, 145, 151, 170,
// 309, 335, 337, 349, 360, 373).
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText, compatibleDescriptions} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {loadSoulData} from './data.mjs';
import {soulCoverage} from './audit-souls.mjs';
import {createBattle, stepBattle, cloneBattleState, addBarrier} from './engine.mjs';
import {analyzeStrategy} from './strategy.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const FEAR = 7, BURN = 3, SHISHEN = 15;
const hasAnyStatus = f => (f.statuses || []).length > 0;
const hasStatus = (f, id) => (f.statuses || []).some(s => s.id === id);

const TEXT = {
  96: '每次自身使用回血技能都会使自身防御＋1，特防＋1',
  99: '天邪龙王 30%的概率将本回合受到的伤害转化为自身体力（对BOSS无效)',
  116: '若本回合自身造成的攻击伤害为0，则本战斗阶段结束时{吸取}对手最大{体力}的1/3',
  125: '每回合若自身的属性技能失效，则自身受到的伤害不会超过270',
  128: '首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态',
  '128_long': '限定效果（每场战斗限1次）：\r\n登场时：\r\n2回合内受到致命伤害都保留1点体力\r\n2回合内免疫异常状态',
  129: '每次使用攻击技能都有100%概率使对手在战斗阶段结束时减少1/5最大HP',
  145: '自身体力高于1/2时每次使用攻击技能附加100点固定伤害；体力低于1/2时自身恢复能力翻倍',
  151: '若对手先出手则立即减少1/3HP（boss无效）；若自己先出手则造成的伤害提升20%',
  170: '对手无法强化自己(中途参战直接消除对手能力提升效果）（boss无效）',
  309: '无视任何伤害限制效果；对方若使用属性技能则自身恢复1/2最大HP',
  335: '若对手处于烧伤状态,则无法进行能力提升并且每回合{吸取}对手1/4最大{体力}',
  337: '首次上场,对手当回合技能失效并翻转对手能力提升状态（BOSS无效）',
  349: '攻击技能随机附加15~35点威力;若对对手造成伤害超过250,则2回合内免疫并反弹异常状态(当回合生效)',
  360: '出场时所有攻击技能都有30%概率令对手害怕, 自身每战斗一回合概率增加5%(boss无效);|战斗后下场时令下一只登场精灵免疫首回合异常状态,受到的第一次伤害不超过250(包括正常切换和死亡切换);|所有特殊攻击必定命中',
  373: '所有对于速度能力的强化同时应用于体力(刻印,学习力);回合开始时,若自身体力高于对手则免疫受到的异常状态;回合开始时,若自身体力低于对手则减少50%受到的攻击伤害(包括固定伤害)',
};

function makeData(moveOverrides = {}, catalog = null, {monsters, mintmarks} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 0, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [],
    ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: monsters ?? [1, 2].map(ID => ({
      ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
    })),
    ...(mintmarks ? {mintmarks} : {}),
    soulCatalog: catalog,
  };
}

function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null],
  stats = [{}, {}], stages = [{}, {}], statuses = [[], []], monsterProps = [{}, {}], fighterProps = [{}, {}],
  mintmarks = null} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9370 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const monsters = [1, 2].map(ID => ({
    ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
    ...monsterProps[ID - 1],
  }));
  const data = makeData(moves, catalog, {monsters, mintmarks});
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4],
    stats: {...BASE, spd: spd[i], ...stats[i]},
    ...(souls[i] ? {soul: {mode: compileSoulText(souls[i]).assumptions?.length ? 'model' : 'complete', id: `effectIcon:${9370 + i}`}} : {}),
    ...fighterProps[i],
  }));
  const state = createBattle({seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  statuses.forEach((list, i) => { state.fighters[i].statuses = list.map(([id, turns]) => ({id, turns})); });
  return {data, state};
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog compilation, short/long equivalence, and coverage
// ---------------------------------------------------------------------------------------------------------------
test('all 15 target souls compile with explicit assumptions, 128 long agrees, and 1-2999 drops to 38 unsupported', () => {
  for (const [id, text] of Object.entries(TEXT)) {
    if (id === '128_long') continue;
    const compiled = compileSoulText(text);
    assert.equal(compiled.supported, true, `icon ${id} compiles`);
    assert.ok(compiled.assumptions.length > 0, `icon ${id} declares explicit assumptions`);
  }
  assert.equal(compatibleDescriptions(compileSoulText(TEXT[128]).rules, compileSoulText(TEXT['128_long']).rules), true);

  const soulData = loadSoulData();
  const cov = soulCoverage(soulData);
  const in1to2999Unsupported = soulData.definitions.filter(d => d.support === 'unsupported' && d.monsterId >= 1 && d.monsterId <= 2999);
  assert.equal(in1to2999Unsupported.length, 13);
  const byId = new Set(cov.model.map(d => d.id));
  for (const id of [96, 99, 116, 125, 128, 129, 145, 151, 170, 309, 335, 337, 349, 360, 373]) {
    assert.equal(byId.has(`effectIcon:${id}`), true, `effectIcon:${id} in catalog model`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Individual mechanic tests (15 icons)
// ---------------------------------------------------------------------------------------------------------------
test('96: Category 4 heal move (even at full HP) and attack drain move trigger def+1, spDef+1; plain move does not', () => {
  const moves = {
    1: {Power: 80, SideEffect: [101], SideEffectArg: [50]}, // physical attack + 50% drain
    2: {Power: 80},                                          // plain special attack
    3: {Category: 4, SideEffect: [466], SideEffectArg: [200]}, // status heal +200
    4: {Category: 4, SideEffect: [4], SideEffectArg: [0, 100, 1]}, // status move self atk+1 (no heal)
  };
  // Status heal at full HP still triggers
  const fullHeal = battle({souls: [TEXT[96], null], moves});
  const sHeal = stepBattle(fullHeal.state, [3, 4], fullHeal.data);
  assert.equal(sHeal.fighters[0].stages.def, 1);
  assert.equal(sHeal.fighters[0].stages.spDef, 1);

  // Attack drain triggers
  const drainAtk = battle({souls: [TEXT[96], null], moves});
  const sDrain = stepBattle(drainAtk.state, [1, 4], drainAtk.data);
  assert.equal(sDrain.fighters[0].stages.def, 1);
  assert.equal(sDrain.fighters[0].stages.spDef, 1);

  // Non-heal move does NOT trigger
  const nonHeal = battle({souls: [TEXT[96], null], moves});
  let sNo = stepBattle(nonHeal.state, [2, 4], nonHeal.data);
  sNo = stepBattle(sNo, [4, 4], nonHeal.data);
  assert.equal(sNo.fighters[0].stages.def, 0);
  assert.equal(sNo.fighters[0].stages.spDef, 0);
});

test('99: 30% chance converts round damage taken to HP at turnEnd; BOSS blocks it', () => {
  let converted = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const b = battle({souls: [TEXT[99], null], seed, moves: {3: {Category: 4}}});
    const base = battle({souls: [null, null], seed, moves: {3: {Category: 4}}});
    const next = stepBattle(b.state, [3, 1], b.data);
    const ref = stepBattle(base.state, [3, 1], base.data);
    const taken = 1000 - ref.fighters[0].hp;
    assert.ok(taken > 0);
    if (next.fighters[0].hp === 1000) converted++;
    else assert.equal(next.fighters[0].hp, ref.fighters[0].hp);
  }
  assert.ok(converted > 1 && converted < 20, `30% convert hits=${converted}/30`);

  for (let seed = 1; seed <= 12; seed++) {
    const bossRun = battle({souls: [TEXT[99], null], seed, boss: 1, moves: {3: {Category: 4}}});
    const refRun = battle({souls: [null, null], seed, boss: 1, moves: {3: {Category: 4}}});
    assert.equal(stepBattle(bossRun.state, [3, 1], bossRun.data).fighters[0].hp,
      stepBattle(refRun.state, [3, 1], refRun.data).fighters[0].hp);
  }
});

test('116: drains 1/3 foe maxHP at turnEnd when self attack damage dealt this round is 0, but not when attack hits', () => {
  // Using status move -> roundAttackDealt === 0 -> drains 333
  const statusRound = battle({souls: [TEXT[116], null], hp: [500, 1000]});
  const s1 = stepBattle(statusRound.state, [3, 3], statusRound.data);
  assert.equal(s1.fighters[1].hp, 1000 - 333);
  assert.equal(s1.fighters[0].hp, 500 + 333);

  // Missed attack -> roundAttackDealt === 0 -> drains 333
  const missRound = battle({souls: [TEXT[116], null], hp: [500, 1000], moves: {1: {Accuracy: 0}}});
  const s2 = stepBattle(missRound.state, [1, 3], missRound.data);
  assert.equal(s2.fighters[1].hp, 1000 - 333);

  // Landed attack -> dealt > 0 -> no drain
  const hitRound = battle({souls: [TEXT[116], null], hp: [500, 1000]});
  const s3 = stepBattle(hitRound.state, [1, 3], hitRound.data);
  assert.equal(s3.fighters[0].hp, 500);
});

test('125 & 309: failed Category 4 move caps incoming attack AND fixed damage at 270; 309 ignoreDamageCap pierces it and heals on foe status', () => {
  // Side 0 acts first with status move 3; foe (side 1) negates round 1 with 337 -> side 0 status skill fails -> foe's subsequent attack + fixed are capped at 270!
  const strongFoeMove = {1: {Power: 300, SideEffect: [29], SideEffectArg: [400]}}; // high attack + 400 fixed
  const capped = battle({
    souls: [TEXT[125], TEXT[337]],
    spd: [200, 100],
    moves: strongFoeMove,
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sCap = stepBattle(capped.state, [3, 1], capped.data);
  // Attack capped at 270 + fixed 400 capped at 270 => 540 total loss (1000 -> 460)
  assert.equal(sCap.fighters[0].hp, 1000 - 270 - 270);

  // Pure attack hit capped at 270
  const pureAtk = battle({
    souls: [TEXT[125], TEXT[337]],
    spd: [200, 100],
    moves: {1: {Power: 300}},
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sPure = stepBattle(pureAtk.state, [3, 1], pureAtk.data);
  assert.equal(1000 - sPure.fighters[0].hp, 270);

  // Shishen status blocking (50% chance) also triggers 125 cap whenever it cancels move 3
  let shishenCapped = 0, shishenUncapped = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const shishen = battle({
      souls: [TEXT[125], null],
      seed,
      spd: [200, 100],
      moves: {1: {Power: 300}},
      stats: [{def: 20, spDef: 20}, {atk: 400}],
      statuses: [[[SHISHEN, 2]], []],
    });
    const sShi = stepBattle(shishen.state, [3, 1], shishen.data);
    if (sShi.events.some(e => e.text.includes('因失神，属性技能无效'))) {
      assert.equal(1000 - sShi.fighters[0].hp, 270);
      shishenCapped++;
    } else {
      assert.ok(1000 - sShi.fighters[0].hp > 270);
      shishenUncapped++;
    }
  }
  assert.ok(shishenCapped > 0 && shishenUncapped > 0, `capped=${shishenCapped}, uncapped=${shishenUncapped}`);

  // 309 ignoreDamageCap bypasses 125's 270 attack cap, AND 309 heals 1/2 maxHP when foe uses status move
  const pierced = battle({
    souls: [TEXT[125], `${TEXT[309]};${TEXT[337]}`],
    spd: [200, 100],
    hp: [1000, 400],
    moves: {1: {Power: 300}},
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sPierce = stepBattle(pierced.state, [3, 1], pierced.data);
  assert.ok(1000 - sPierce.fighters[0].hp > 270, '309 pierces 270 cap');
  assert.equal(sPierce.fighters[1].hp, 900, '309 heals 500 HP on foe Category 4 move');
});

test('128: survives lethal hits and blocks statuses for turns 1-2, expires turn 3', () => {
  const b = battle({
    souls: [TEXT[128], null],
    moves: {1: {Power: 400}, 3: {Category: 4, SideEffect: [10], SideEffectArg: [100]}},
    stats: [{def: 20}, {atk: 400}],
    spd: [100, 150],
  });
  let s = stepBattle(b.state, [4, 1], b.data); // Round 1: survives lethal at 1 HP
  assert.equal(s.fighters[0].hp, 1);
  s = stepBattle(s, [4, 3], b.data); // Round 2: still immune to status
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  s = stepBattle(s, [4, 3], b.data); // Round 3: window expired -> inflicted
  assert.equal(hasAnyStatus(s.fighters[0]), true);
});

test('129: attack queues 1/5 foe maxHP pink cut settled at turnEnd and barrier-absorbable', () => {
  const b = battle({souls: [TEXT[129], null], moves: {1: {Power: 1}}});
  const base = battle({souls: [null, null], moves: {1: {Power: 1}}});
  const sb = stepBattle(b.state, [1, 3], b.data);
  const sBase = stepBattle(base.state, [1, 3], base.data);
  assert.equal(sBase.fighters[1].hp - sb.fighters[1].hp, 200);

  // Barrier absorbs turnEnd pink cut
  const shielded = battle({souls: [TEXT[129], null], moves: {1: {Power: 1}}});
  addBarrier(shielded.state.fighters[1], 150, () => {});
  const sSh = stepBattle(shielded.state, [1, 3], shielded.data);
  assert.equal(sSh.fighters[1].barrier, 0);
  assert.equal(sSh.fighters[1].hp, sBase.fighters[1].hp - 50);
});

test('145: >1/2 HP deals 100 fixed damage per attack; <1/2 HP doubles skill, trait, and potion heals (reading HP before heal)', () => {
  const above = battle({souls: [TEXT[145], null], hp: [600, 1000]});
  const aboveRef = battle({souls: [null, null], hp: [600, 1000]});
  const sAbove = stepBattle(above.state, [1, 3], above.data);
  const sAboveRef = stepBattle(aboveRef.state, [1, 3], aboveRef.data);
  assert.equal(sAboveRef.fighters[1].hp - sAbove.fighters[1].hp, 100);

  // Below 1/2 HP (400 < 500): potion heals 500 (250 * 2), reading HP BEFORE heal
  const potionRun = battle({souls: [TEXT[145], null], hp: [400, 1000]});
  const sPotion = stepBattle(potionRun.state, [{type: 'item', item: 'hp'}, 3], potionRun.data);
  assert.equal(sPotion.fighters[0].hp, 900);

  // Skill heal move doubles from 150 -> 300 when below 1/2 HP
  const skillHeal = battle({souls: [TEXT[145], null], hp: [400, 1000], moves: {3: {Category: 4, SideEffect: [466], SideEffectArg: [150]}}});
  const sSkill = stepBattle(skillHeal.state, [3, 4], skillHeal.data);
  assert.equal(sSkill.fighters[0].hp, 700);
});

test('151: turnOrder deals immediate 1/3 foe maxHP when foe acts first (BOSS disables); self first grants +20% outgoing', () => {
  // Foe acts first -> foe immediately loses 333 HP BEFORE hitting holder
  const slowHolder = battle({souls: [TEXT[151], null], spd: [100, 200]});
  const sSlow = stepBattle(slowHolder.state, [3, 3], slowHolder.data);
  assert.equal(sSlow.fighters[1].hp, 1000 - 333);

  // BOSS = 1 disables 1/3 HP penalty
  const bossRun = battle({souls: [TEXT[151], null], spd: [100, 200], boss: 1});
  const sBoss = stepBattle(bossRun.state, [3, 3], bossRun.data);
  assert.equal(sBoss.fighters[1].hp, 1000);

  // Self acts first -> +20% outgoing damage
  const fast = battle({souls: [TEXT[151], null], spd: [200, 100], seed: 3});
  const ref = battle({souls: [null, null], spd: [200, 100], seed: 3});
  const sFast = stepBattle(fast.state, [1, 3], fast.data);
  const sRef = stepBattle(ref.state, [1, 3], ref.data);
  const dmgBoosted = 1000 - sFast.fighters[1].hp;
  const dmgPlain = 1000 - sRef.fighters[1].hp;
  assert.ok(dmgBoosted > dmgPlain && Math.abs(dmgBoosted - Math.floor(dmgPlain * 1.2)) <= 2,
    `${dmgBoosted} vs 1.2x ${dmgPlain}`);
});

test('170 & 335: blockFoeStatUp blocks all foe stat raises (while allowing drops); 170 clears on entry, 335 gates on burn and drains', () => {
  const moves = {
    3: {Category: 4, SideEffect: [4], SideEffectArg: [0, 100, 2]}, // self atk+2
    4: {Category: 4, SideEffect: [5], SideEffectArg: [0, 100, -1]}, // target atk-1
  };
  // Entry clear tested by checking an enemy that raises stages via its own onEntry trait before 170 (side 0 raises atk+2, side 1 has 170)
  const entryClear = battle({
    souls: ['登场时攻击+2', TEXT[170]],
    moves,
  });
  assert.equal(entryClear.state.fighters[0].stages.atk, 0, '170 clears existing/entry statUp on entry');

  const b170 = battle({souls: [TEXT[170], null], moves});
  const sBlocked = stepBattle(b170.state, [3, 3], b170.data); // foe tries atk+2 -> blocked (holder self atk+2 works)
  assert.equal(sBlocked.fighters[0].stages.atk, 2);
  assert.equal(sBlocked.fighters[1].stages.atk, 0, 'foe atk+2 blocked by 170');

  // Stat drop on foe still applies
  const sDrop = stepBattle(b170.state, [4, 4], b170.data);
  assert.equal(sDrop.fighters[1].stages.atk, -1, 'drops still apply');

  // BOSS = 1 disables 170
  const boss170 = battle({souls: [TEXT[170], null], boss: 1, moves});
  const sBoss = stepBattle(boss170.state, [3, 3], boss170.data);
  assert.equal(sBoss.fighters[1].stages.atk, 2);

  // 335: gated on foe burn -> blocks foe statUp AND drains 1/4 maxHP (250) at turnEnd
  const unburned = battle({souls: [TEXT[335], null], moves, hp: [500, 1000]});
  const sUnb = stepBattle(unburned.state, [3, 3], unburned.data);
  assert.equal(sUnb.fighters[1].stages.atk, 2);
  assert.equal(sUnb.fighters[0].hp, 500);

  const burned = battle({souls: [TEXT[335], null], moves, hp: [500, 1000], statuses: [[], [[BURN, 3]]]});
  const sBurn = stepBattle(burned.state, [3, 3], burned.data);
  assert.equal(sBurn.fighters[1].stages.atk, 0, '335 blocks foe atk+2 while burned');
  assert.equal(sBurn.fighters[0].hp, 500 + 250, '335 drains 250');
});

test('337: round 1 negates foe skill and flips foe positive stages on entry (respects BOSS=1)', () => {
  // Side 0 raises atk+2 & def-1 via traits at onEntry; side 1 has 337 -> side 1 flips side 0's atk+2 to -2 while leaving def-1 intact!
  const b = battle({
    souls: ['登场时攻击+2，防御-1', TEXT[337]],
  });
  assert.deepEqual(b.state.fighters[0].stages, {atk: -2, def: -1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0});
  let s = stepBattle(b.state, [1, 3], b.data); // Round 1: side 0's attack negated by side 1's 337
  assert.equal(s.fighters[1].hp, 1000);
  s = stepBattle(s, [1, 3], b.data); // Round 2: side 0 hits normally
  assert.ok(s.fighters[1].hp < 1000);

  const boss = battle({souls: ['登场时攻击+2', TEXT[337]], boss: 1});
  assert.equal(boss.state.fighters[0].stages.atk, 2);
  const sBoss = stepBattle(boss.state, [1, 3], boss.data);
  assert.ok(sBoss.fighters[1].hp < 1000);
});

test('349: attack damage > 250 grants 2-turn reflect/immunity (effectId 191) affecting same-round foe AND next full round', () => {
  const moves = {
    1: {Power: 250}, // ~400-500 dmg when atk=200 vs def=100 (> 250, leaves hp=2500 foe alive to retaliate same round)
    3: {Category: 4, SideEffect: [10], SideEffectArg: [100]}, // 100% status
  };
  const b = battle({souls: [TEXT[349], null], moves, stats: [{atk: 200}, {hp: 2500, def: 100}], hp: [1000, 2500], spd: [150, 100]});
  let s = stepBattle(b.state, [1, 3], b.data); // holder hits > 250, foe follows SAME round -> reflected!
  assert.ok(2500 - s.fighters[1].hp > 250);
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  assert.equal(hasAnyStatus(s.fighters[1]), true);
  // Round 2: second turn of window -> still reflects/immune!
  s.fighters[1].statuses = [];
  s = stepBattle(s, [4, 3], b.data);
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  assert.equal(hasAnyStatus(s.fighters[1]), true);
  // Round 3: window expired (clear R2's reflected paralysis so foe can act) -> holder gets inflicted
  s.fighters[1].statuses = [];
  s = stepBattle(s, [4, 3], b.data);
  assert.equal(hasAnyStatus(s.fighters[0]), true);
});

test('360: entry 30% fear ramps +5% per round (disabled on BOSS) and special attacks sure-hit', () => {
  const sureHit = battle({souls: [TEXT[360], null], moves: {2: {Category: 2, Power: 100, Accuracy: 0}}});
  const sHit = stepBattle(sureHit.state, [2, 3], sureHit.data);
  assert.ok(sHit.fighters[1].hp < 1000);

  const b = battle({souls: [TEXT[360], null]});
  assert.equal(b.state.fighters[0].traitState['cnt:fearChance'].v, 30);
  const s1 = stepBattle(b.state, [3, 3], b.data);
  assert.equal(s1.fighters[0].traitState['cnt:fearChance'].v, 35);

  const boss = battle({souls: [TEXT[360], null], boss: 1});
  const sBoss = stepBattle(boss.state, [3, 3], boss.data);
  assert.equal(sBoss.fighters[0].traitState?.['cnt:fearChance']?.v ?? 0, 0);

  let hitsR1 = 0, hitsR10 = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r1 = battle({souls: [TEXT[360], null], seed, moves: {1: {Power: 1}}});
    const sR1 = stepBattle(r1.state, [1, 3], r1.data);
    if (hasStatus(sR1.fighters[1], FEAR)) hitsR1++;

    const r10 = battle({souls: [TEXT[360], null], seed, moves: {1: {Power: 1}}});
    let sR10 = r10.state;
    for (let k = 0; k < 10; k++) {
      sR10 = stepBattle(sR10, [3, 3], r10.data);
      sR10.fighters[1].statuses = [];
    }
    sR10 = stepBattle(sR10, [1, 3], r10.data);
    if (hasStatus(sR10.fighters[1], FEAR)) hitsR10++;
  }
  assert.ok(hitsR1 > 0 && hitsR10 > hitsR1, `r1=${hitsR1}, r10=${hitsR10}`);
});

test('373: speedBuildToHp adds speed mintmark+EV bonus to HP; turnStart grants status immunity if hp>foe and -50% incoming atk+fixed if hp<foe', async () => {
  // Default top speed mintmark fallback is +32 HP when monster has no explicit mintmark override
  const bPreset = battle({souls: [TEXT[373], null]});
  assert.equal(bPreset.state.fighters[0].maxHp, 1032);
  // Explicit evs.spd also included: 32 + floor(252/4) = +95 HP
  const bEv = battle({souls: [TEXT[373], null], fighterProps: [{evs: {spd: 252}}, {}]});
  assert.equal(bEv.state.fighters[0].maxHp, 1095);
  // mintmarkOverride: 'none' disables mintmark speed portion
  const bNone = battle({souls: [TEXT[373], null], fighterProps: [{mintmarkOverride: 'none'}, {}]});
  assert.equal(bNone.state.fighters[0].maxHp, 1000);

  const moves = {
    1: {Power: 100, SideEffect: [29], SideEffectArg: [200]}, // attack + 200 fixed
    3: {Category: 4, SideEffect: [10], SideEffectArg: [100]},
  };
  const highHp = battle({souls: [TEXT[373], null], hp: [900, 700], fighterProps: [{mintmarkOverride: 'none'}, {}], moves});
  const sHigh = stepBattle(highHp.state, [4, 3], highHp.data);
  assert.equal(hasAnyStatus(sHigh.fighters[0]), false, 'hp > foe grants status immunity');

  const lowHp = battle({souls: [TEXT[373], null], hp: [500, 900], fighterProps: [{mintmarkOverride: 'none'}, {}], moves, seed: 3});
  const lowRef = battle({souls: [null, null], hp: [500, 900], moves, seed: 3});
  const sLow = stepBattle(lowHp.state, [4, 1], lowHp.data);
  const sLowRef = stepBattle(lowRef.state, [4, 1], lowRef.data);
  const lossLow = 500 - sLow.fighters[0].hp;
  const lossRef = 500 - sLowRef.fighters[0].hp;
  assert.ok(Math.abs(lossLow - Math.floor(lossRef * 0.5)) <= 2, `halved incoming atk+fixed: ${lossLow} vs ${lossRef}`);
  const strat = await analyzeStrategy(lowHp.state, lowHp.data, {samples: 1, seed: 3, iterations: 20, approximate: true});
  assert.ok(strat.actions.length > 0);
});

test('all 15 souls survive cloneBattleState cleanly without mutating original state', () => {
  for (const id of [96, 99, 116, 125, 128, 129, 145, 151, 170, 309, 335, 337, 349, 360, 373]) {
    const b = battle({souls: [TEXT[id], null], fighterProps: [{mintmarkOverride: 'none'}, {}]});
    const snap = cloneBattleState(b.state);
    const next = stepBattle(b.state, [1, 1], b.data);
    assert.equal(snap.round, 0);
    assert.equal(next.round, 1);
    assert.equal(snap.fighters[0].hp, 1000);
  }
});
