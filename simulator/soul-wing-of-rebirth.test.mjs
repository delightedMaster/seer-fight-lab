// Issue #38: Wing of Rebirth (372/574) and verified classic souls (22, 217, 218, 219, 220).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createBattle, stepBattle} from './engine.mjs';
import {compileSoulText, compatibleDescriptions} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {gloryLayers} from './effects/ops.mjs';
import {analyzeStrategy} from './strategy.mjs';

const BASE = {hp: 1000, atk: 120, def: 100, spAtk: 120, spDef: 100, spd: 120};
const iconsJson = JSON.parse(fs.readFileSync('data/client-decoded/effectIcon.json', 'utf8')).data.root.effect;
const petEffectJson = JSON.parse(fs.readFileSync('data/client-decoded/petEffectIcon.json', 'utf8')).data.data;

function loadRealIcons(ids) {
  const uniq = [...new Set(ids)];
  const rows = uniq.map(id => iconsJson.find(i => i.Id === id)).filter(Boolean);
  const longs = petEffectJson.filter(r => uniq.includes(r.effecticonid));
  return buildSoulCatalog(rows, longs);
}

function makeBattle({soulIds = [null, null], moves = {}, boss = 0, seed = 1, spd = [150, 100], hp = [null, null], stages = [{}, {}]} = {}) {
  const realIds = soulIds.filter(Boolean);
  const catalog = loadRealIcons(realIds);
  const defaultMoves = [1, 2, 3, 4, 5].map(ID => ({
    ID,
    Name: '技能' + ID,
    Category: ID === 3 ? 4 : 1,
    Power: ID === 3 ? 0 : 100,
    Type: 1,
    MaxPP: 40,
    Accuracy: 100,
    MustHit: 1,
    Priority: 0,
    CritRate: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...(moves[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID, idx) => ({
    ID: soulIds[idx] ? (iconsJson.find(i => i.Id === soulIds[idx])?.petId?.[0] ?? ID) : ID,
    DefName: '精灵' + ID,
    Type: 1,
    stats: BASE,
    regularMoveIds: [1, 2, 3, 4],
    fifthMoveIds: [5],
  }));
  const data = {
    moves: defaultMoves,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters,
    soulCatalog: catalog,
  };
  const fighters = [0, 1].map(i => ({
    monsterId: monsters[i].ID,
    moveIds: [1, 2, 3, 4, 5],
    stats: {...BASE, spd: spd[i]},
    ...(soulIds[i] ? {soul: {mode: 'model', id: `effectIcon:${soulIds[i]}`}} : {}),
  }));
  const state = createBattle({seed, maxRounds: 15, boss, fighters}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  return {data, state};
}

test('372 / 574 短长说明完全一致且开局初始为 0 层神耀能量', () => {
  for (const id of [372, 574]) {
    const icon = iconsJson.find(i => i.Id === id);
    const longRow = petEffectJson.find(r => r.effecticonid === id);
    assert.ok(icon && longRow);
    const shortRule = compileSoulText(icon.tips);
    const longRule = compileSoulText(longRow.Desc);
    assert.equal(shortRule.supported, true, `${id} tips failed: ${shortRule.reason}`);
    assert.equal(longRule.supported, true, `${id} long failed: ${longRule.reason}`);
    assert.equal(compatibleDescriptions(shortRule.rules, longRule.rules), true, `${id} short vs long mismatch`);
  }
  const {state} = makeBattle({soulIds: [574, null]});
  assert.equal(gloryLayers(state.fighters[0]), 0);
});

test('1层减伤(8%*N)与5层攻击先制+1；状态技能不吃5层先制；技能效果可叠加层数', () => {
  // Compare at equal non-crit RNG (side 0 passes with Category 4 move 3 so turn 1 consumes same RNG rolls)
  const ctrl = makeBattle({soulIds: [null, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  const sCtrl = stepBattle(ctrl.state, [3, 1], ctrl.data);
  const dmgNoSoul = sCtrl.events.find(e => e.damage)?.damage;

  // 2 layers = 16% damage reduction (tier 3 heal is not yet active)
  const two = makeBattle({soulIds: [372, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  two.state.fighters[0].gloryLayers = 2;
  const sTwo = stepBattle(two.state, [3, 1], two.data);
  const dmgTwoLayers = sTwo.events.find(e => e.damage)?.damage;
  assert.ok(Math.abs(dmgTwoLayers - Math.floor(dmgNoSoul * 0.84)) <= 2, `${dmgTwoLayers} vs ${dmgNoSoul * 0.84}`);

  // 5 layers = 40% reduction (use move 3 for self so 5-layer attack priority doesn't alter roll order)
  const fiveDmg = makeBattle({soulIds: [372, null], moves: {1: {Power: 100, CritRate: 0}}, spd: [100, 150]});
  fiveDmg.state.fighters[0].gloryLayers = 5;
  const sFiveDmg = stepBattle(fiveDmg.state, [3, 1], fiveDmg.data);
  const dmgFiveLayers = sFiveDmg.events.find(e => e.damage)?.damage;
  assert.ok(Math.abs(dmgFiveLayers - Math.floor(dmgNoSoul * 0.6)) <= 2, `${dmgFiveLayers} vs ${dmgNoSoul * 0.6}`);

  // 5 layers attack priority +1 beats foe prio 0 despite slower speed (100 < 150)
  const five = makeBattle({soulIds: [372, null], moves: {1: {Power: 100}}, spd: [100, 150]});
  five.state.fighters[0].gloryLayers = 5;
  const sFive = stepBattle(five.state, [1, 1], five.data);
  const firstOrderLog = sFive.events.findIndex(e => e.text.includes('精灵1 使用'));
  const secondOrderLog = sFive.events.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(firstOrderLog >= 0 && firstOrderLog < secondOrderLog, 'expected 精灵1 (prio+1) to act before 精灵2');

  // Status move does NOT receive 5-layer +1 priority
  const statusMove = makeBattle({soulIds: [574, null], spd: [100, 150]});
  statusMove.state.fighters[0].gloryLayers = 5;
  const sStatus = stepBattle(statusMove.state, [3, 1], statusMove.data);
  const s1 = sStatus.events.findIndex(e => e.text.includes('精灵1 使用'));
  const s2 = sStatus.events.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(s2 >= 0 && s2 < s1, 'status move must not receive +1 priority');

  // Skill effect 860 adds layers cleanly from 0 up to cap 5
  const gain = makeBattle({
    soulIds: [372, null],
    moves: {3: {Category: 4, Power: 0, SideEffect: [860], SideEffectArg: [3]}},
  });
  let sGain = stepBattle(gain.state, [3, 1], gain.data);
  assert.equal(gloryLayers(sGain.fighters[0]), 3);
  sGain = stepBattle(sGain, [3, 1], gain.data);
  assert.equal(gloryLayers(sGain.fighters[0]), 5, '372 上限为 5 层');
});

test('2层免疫异常与能力下降；3层出手后回合结束回血1/3', () => {
  const b2 = makeBattle({
    soulIds: [372, null],
    moves: {
      1: {Category: 4, Power: 0},
      2: {Category: 1, Power: 100, SideEffect: [10, 4], SideEffectArg: [100, 0, 100, -2]}, // 100% status + statId0 -2
    },
    spd: [100, 150],
    hp: [500, 1000],
  });
  b2.state.fighters[0].gloryLayers = 3;
  const s2 = stepBattle(b2.state, [1, 2], b2.data);
  assert.equal(s2.fighters[0].statuses.length, 0, '2层应免疫异常状态');
  assert.ok(Object.values(s2.fighters[0].stages).every(v => v === 0), '2层应免疫所有能力下降');
  // Self used move 1 (acted!) and has 3 layers -> end of turn healed 1/3 maxHp (333)
  assert.ok(s2.fighters[0].hp > 500, '3层出手后回合结束应回血');

  // If NOT acted (fear stops action before first action), 3-layer heal does NOT fire on turn 1
  const notActed = makeBattle({soulIds: [372, null], spd: [100, 150], hp: [500, 1000]});
  notActed.state.fighters[0].gloryLayers = 3;
  notActed.state.fighters[0].statuses.push({id: 7, turns: 1});
  const sNot = stepBattle(notActed.state, [1, 3], notActed.data);
  assert.equal(sNot.fighters[0].hp, 500, '未出手过时不触发3层回血');
});

test('4层免疫并反弹固定伤害（双方均4层时不再弹跳，不无限递归）', () => {
  const b = makeBattle({
    soulIds: [372, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  b.state.fighters[0].gloryLayers = 4;
  const s = stepBattle(b.state, [1, 2], b.data);
  assert.equal(s.fighters[1].hp, 800, '4层应反弹200点固定伤害给对手');

  const ctrl = makeBattle({
    soulIds: [null, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  const sCtrl = stepBattle(ctrl.state, [1, 2], ctrl.data);
  assert.equal(sCtrl.fighters[1].hp, 1000);
  const ctrlTaken = 1000 - sCtrl.fighters[0].hp;
  const gloryTaken = 1000 - s.fighters[0].hp;
  assert.ok(ctrlTaken - gloryTaken >= 200, `4层应免疫200固伤 (${ctrlTaken} vs ${gloryTaken})`);

  const mirror = makeBattle({
    soulIds: [372, 372],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 100, SideEffect: [29], SideEffectArg: [200]}},
    spd: [100, 150],
  });
  mirror.state.fighters[0].gloryLayers = 4;
  mirror.state.fighters[1].gloryLayers = 4;
  const sMirror = stepBattle(mirror.state, [1, 2], mirror.data);
  assert.equal(sMirror.fighters[1].hp, 1000, '双方均4层时反弹的固定伤害也被免疫，不无限弹跳');
});

test('574 6层：增伤60%、第五不耗层、非赛尔4回合清零+下回合先制+3、赛尔击败清零+下回合先制+3', async () => {
  // 6-layer +60% attack damage vs 0-layer control
  const ctrl = makeBattle({soulIds: [574, null], moves: {1: {Power: 100}}, spd: [150, 100]});
  const sCtrl = stepBattle(ctrl.state, [1, 3], ctrl.data);
  const ctrlDmg = 1000 - sCtrl.fighters[1].hp;

  const sixDmg = makeBattle({soulIds: [574, null], moves: {1: {Power: 100}}, spd: [150, 100]});
  sixDmg.state.fighters[0].gloryLayers = 6;
  const sSix = stepBattle(sixDmg.state, [1, 3], sixDmg.data);
  const dmgSix = 1000 - sSix.fighters[1].hp;
  assert.ok(dmgSix >= Math.floor(ctrlDmg * 1.5), `6层攻击应增伤60%: ${dmgSix} vs ${ctrlDmg}`);

  // 5th move (effect 865) does NOT consume layers at cap 6
  const fifth = makeBattle({
    soulIds: [574, null],
    moves: {5: {Category: 1, Power: 150, SideEffect: [865], SideEffectArg: [10]}},
    boss: 1,
    spd: [150, 100],
  });
  fifth.state.fighters[0].gloryLayers = 6;
  let sFifth = stepBattle(fifth.state, [5, 3], fifth.data);
  assert.equal(gloryLayers(sFifth.fighters[0]), 6, '574 6层第五技能不应消耗神耀能量');

  // PvE 4-turn reset & next-turn priority +3
  for (let r = 2; r <= 4; r++) sFifth = stepBattle(sFifth, [3, 3], fifth.data);
  assert.equal(gloryLayers(sFifth.fighters[0]), 0, '非赛尔对战6层维持4回合后神耀能量清零');

  const pve = makeBattle({soulIds: [574, null], boss: 1, spd: [50, 200]});
  pve.state.fighters[0].gloryLayers = 6;
  let sPve = pve.state;
  for (let r = 1; r <= 4; r++) sPve = stepBattle(sPve, [3, 3], pve.data);
  assert.equal(gloryLayers(sPve.fighters[0]), 0);
  const prevLen = sPve.events.length;
  sPve = stepBattle(sPve, [1, 1], pve.data);
  const roundEvents = sPve.events.slice(prevLen);
  const idx0 = roundEvents.findIndex(e => e.text.includes('精灵1 使用'));
  const idx1 = roundEvents.findIndex(e => e.text.includes('精灵2 使用'));
  assert.ok(idx0 >= 0 && idx0 < idx1, '清零后下回合应先制+3');

  // PvP (boss=0) KO resets glory to 0
  const pvp = makeBattle({soulIds: [574, null], boss: 0, hp: [1000, 10], spd: [150, 100]});
  pvp.state.fighters[0].gloryLayers = 6;
  const sPvp = stepBattle(pvp.state, [1, 3], pvp.data);
  assert.equal(sPvp.result, 'A');
  assert.equal(gloryLayers(sPvp.fighters[0]), 0, '赛尔对战击败对手后神耀能量清零');

  const plan = await analyzeStrategy(sFifth, fifth.data, {approximate: true, samples: 1, iterations: 10});
  assert.ok(plan && Array.isArray(plan.actions) && Array.isArray(plan.policies));
});

test('经典魂印 217 无限战意、218 圣化战意、219 九尾重生、22/220 22日爆发', () => {
  const xTeam = makeBattle({soulIds: [217, 218], spd: [120, 120]});
  assert.equal(xTeam.state.fighters[0].maxHp, 1020);
  assert.equal(xTeam.state.fighters[0].stats.atk, 130);
  assert.equal(xTeam.state.fighters[0].stats.def, 120);
  assert.equal(xTeam.state.fighters[0].stats.spd, 130);
  assert.equal(xTeam.state.fighters[1].maxHp, 1035);
  assert.equal(xTeam.state.fighters[1].stats.atk, 136);
  assert.equal(xTeam.state.fighters[1].stats.def, 126);
  assert.equal(xTeam.state.fighters[1].stats.spd, 138);

  const lunar = makeBattle({soulIds: [22, 220], spd: [120, 120]});
  assert.equal(lunar.state.fighters[0].maxHp, 1020);
  assert.equal(lunar.state.fighters[0].stats.atk, 170);
  assert.equal(lunar.state.fighters[0].stats.spAtk, 180);
  assert.equal(lunar.state.fighters[0].stats.spd, 180);
  assert.equal(lunar.state.fighters[1].stats.atk, 170);
  assert.equal(lunar.state.fighters[1].stats.spAtk, 170);
  assert.equal(lunar.state.fighters[1].stats.spd, 170);

  // 219 九尾重生: 100% rebirth once full HP, without clearing stat stages; 2nd KO finishes battle
  const fox = makeBattle({
    soulIds: [219, null],
    moves: {1: {Category: 4, Power: 0}, 2: {Category: 1, Power: 500}},
    spd: [100, 150],
    hp: [50, 1000],
    stages: [{atk: 2}, {}],
  });
  let sFox = stepBattle(fox.state, [1, 2], fox.data);
  assert.equal(sFox.result, null, '九尾重生触发二命，第一次致死不应落败');
  assert.equal(sFox.fighters[0].hp, 1000, '九尾重生回满HP');
  assert.equal(sFox.fighters[0].stages.atk, 2, '九尾重生不额外清除能力等级');
  sFox.fighters[0].hp = 50;
  sFox = stepBattle(sFox, [1, 2], fox.data);
  assert.equal(sFox.result, 'B', '九尾重生仅限一次，第二次致死正常落败');
});
