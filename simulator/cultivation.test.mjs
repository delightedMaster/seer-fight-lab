import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle} from './engine.mjs';
import {buildPresetStats, applyMintmarks, MINTMARKS_HOLY_WAR_ALPHA} from './stat-presets.mjs';
import {SUITS, TITLES, titleById, resolveEquipment} from './equipment/index.mjs';
import {peakResistance, normalizeResistance, RESISTANCE_CORE_NAMES, RESISTANCE_ALL_NAMES} from './resistance.mjs';
import {applyStatus} from './statuses.mjs';

const racial = {HP: 160, Atk: 140, Def: 110, SpAtk: 70, SpDef: 110, Spd: 130};

function makeLabWorld(movePatch = {}) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: ['普攻', '固伤', '睡眠', '等'][ID - 1],
    Category: ID <= 2 ? 1 : 4,
    Type: 1,
    MaxPP: 20,
    Power: ID === 1 ? 100 : 0,
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: ID === 2 ? [29] : [],
    SideEffectArg: ID === 2 ? [200] : [],
    ...(movePatch[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID) => ({
    ID, DefName: `精灵${ID}`, Type: 1, ...racial, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
  }));
  return {
    moves,
    effects: [{id: 29, argsNum: 1, info: '固定'}],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters,
  };
}

test('titles (神话 / 星光之旅 / 星光铸就者 + 别名) apply exact decoded client panel bonuses', () => {
  assert.deepEqual(TITLES.shenhua.bonus, {hp: 100, def: 25, spDef: 25});
  assert.deepEqual(TITLES.xingguang_zhilv.bonus, {hp: 40, atk: 30, def: 30, spAtk: 30, spDef: 30, spd: 25});
  assert.deepEqual(TITLES.xingguang_zhujiuzhe.bonus, {hp: 80, atk: 40, spAtk: 40, spd: 10});
  assert.equal(titleById('星光铸造者').id, 'xingguang_zhujiuzhe');
  assert.equal(titleById('神话').id, 'shenhua');

  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha'});
  const withStar = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkId: 'feng_alpha',
    equipment: {suit: null, goggles: null, title: '星光之旅'},
  });
  assert.equal(withStar.hp, bare.hp + 40);
  assert.equal(withStar.atk, bare.atk + 30);
  assert.equal(withStar.spd, bare.spd + 25);
});

test('510 EVs and 3-slot Holy War α mintmarks stack accurately and reject invalid totals', () => {
  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: null});
  const ev255 = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkId: null,
    evs: {hp: 255, atk: 255},
  });
  // floor(255/4) = 63 HP; atk gets +63 before adamant ×1.1
  assert.equal(ev255.hp, bare.hp + 63);
  assert.ok(ev255.atk >= bare.atk + 69);

  const threeMarks = buildPresetStats(racial, {
    natureId: 'adamant',
    mintmarkIds: ['feng_alpha', 'feng_alpha', 'dian_alpha'],
  });
  const expected = applyMintmarks(bare, ['feng_alpha', 'feng_alpha', 'dian_alpha']);
  assert.deepEqual(threeMarks, expected);
  const feng = MINTMARKS_HOLY_WAR_ALPHA.feng_alpha.bonus;
  const dian = MINTMARKS_HOLY_WAR_ALPHA.dian_alpha.bonus;
  assert.equal(threeMarks.hp, bare.hp + feng.hp * 2 + dian.hp);
  assert.equal(threeMarks.spd, bare.spd + feng.spd * 2 + dian.spd);

  assert.throws(() => buildPresetStats(racial, {evs: {hp: 255, atk: 255, spd: 4}}), /不能超过 510/);
  assert.throws(() => buildPresetStats(racial, {mintmarkIds: ['feng_alpha', 'feng_alpha', 'feng_alpha', 'dian_alpha']}), /最多佩戴 3 颗/);
});

test('影翼裁决 (yingyi_caijue): panel +60/+60/+80, +40% attack dmg, 1st-turn barrier & boost, no-barrier pink reduction', () => {
  assert.deepEqual(SUITS.yingyi_caijue.bonus, {atk: 60, spAtk: 60, spd: 80});
  const eq = resolveEquipment({suit: 'yingyi_caijue', goggles: 'rover_ah', title: '星光铸就者'});
  assert.equal(eq.suit.id, 'yingyi_caijue');
  assert.equal(eq.title.id, 'xingguang_zhujiuzhe');

  const data = makeLabWorld();
  const basePanel = {hp: 1000, atk: 400, def: 300, spAtk: 200, spDef: 300, spd: 300};
  const bPlain = createBattle({
    seed: 7,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);
  const bYingyi = createBattle({
    seed: 7,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}, equipment: {suit: 'yingyi_caijue'}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);

  // Round 1: Yingyi deals ~1.4x attack damage vs plain
  const r1Plain = stepBattle(bPlain, [1, 4], data);
  const r1Yingyi = stepBattle(bYingyi, [1, 4], data);
  const dmgPlain = 1000 - r1Plain.fighters[1].hp;
  const dmgYingyi = 1000 - r1Yingyi.fighters[1].hp;
  assert.ok(dmgYingyi > dmgPlain * 1.32 && dmgYingyi < dmgPlain * 1.48, `expected ~1.4x damage, got ${dmgYingyi} vs ${dmgPlain}`);

  // Round 1 end with 40% lost HP -> gains 4*50 = 200 barrier & +40% extra boost!
  const bHurt = createBattle({
    seed: 9,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...basePanel, spd: 320}, equipment: {suit: 'yingyi_caijue'}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {...basePanel}},
    ],
  }, data);
  bHurt.fighters[0].hp = 600; // 40% lost -> floor(40/10)*50 = 200 barrier, floor(200/50)*10 = 40% boost
  const r1Hurt = stepBattle(bHurt, [4, 2], data); // foe deals 200 fixed dmg while Yingyi has no barrier!
  // At turnStart, 40% lost HP -> floor(40/15)*5 + 5 = 15% fixed dmg reduction -> 200 * 0.85 = 170!
  assert.equal(600 - r1Hurt.fighters[0].hp, 170, 'no-barrier Yingyi should reduce fixed damage by 15% at 40% missing HP');
  // At turnEnd, hp=430 (57% lost -> floor(57/10)*50 = 250 barrier, floor(250/50)*10 = 50 -> capped at 40% boost!)
  assert.equal(r1Hurt.fighters[0].barrier, 250);
  assert.equal(r1Hurt.fighters[0].traitState?.['yingyi:boost']?.n, 40);
});

test('Peak resistance: 35% fixed/percent/crit reduction + 55% primary / 18% secondary / 5% other status immunity', () => {
  assert.equal(RESISTANCE_CORE_NAMES.length, 6);
  assert.equal(RESISTANCE_ALL_NAMES.length, 10);
  assert.equal(normalizeResistance(null), null);

  const res = peakResistance({primary: '睡眠', secondary: '疲惫'});
  assert.equal(res.fixedPct, 35);
  assert.equal(res.percentPct, 35);
  assert.equal(res.critPct, 35);
  assert.equal(res.primary, 8); // 睡眠
  assert.equal(res.secondary, 6); // 疲惫

  // 1) 35% fixed damage reduction & 35% critResist auto-populated
  const data = makeLabWorld();
  const bRes = createBattle({
    seed: 5,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 300}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats: {hp: 1000, atk: 300, def: 300, spAtk: 300, spDef: 300, spd: 200}, resistance: res},
    ],
  }, data);
  assert.equal(bRes.fighters[1].critResist, 35);
  const r1 = stepBattle(bRes, [2, 4], data); // 200 fixed damage -> 200 * 0.65 = 130!
  assert.equal(1000 - r1.fighters[1].hp, 130, '35% fixed resistance should cut 200 fixed dmg to 130');

  // 2) Statistical check of 55% primary (睡眠=8), 18% secondary (疲惫=6), 5% other (麻痹=5), 0% positive (雷解=32)
  let seed = 1234567;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const trialBlocked = (statusId, N = 600) => {
    let blocked = 0;
    for (let i = 0; i < N; i++) {
      const f = {name: 'T', statuses: [], effects: [], resistance: res};
      const ok = applyStatus(f, statusId, 2, () => {}, null, false, rng);
      if (!ok) blocked++;
    }
    return blocked / N;
  };
  const bSleep = trialBlocked(8);
  const bTired = trialBlocked(6);
  const bPara = trialBlocked(5);
  const bPos = trialBlocked(32, 100);
  assert.ok(bSleep > 0.48 && bSleep < 0.62, `expected ~55% sleep resist, got ${(bSleep * 100).toFixed(1)}%`);
  assert.ok(bTired > 0.12 && bTired < 0.25, `expected ~18% tired resist, got ${(bTired * 100).toFixed(1)}%`);
  assert.ok(bPara > 0.02 && bPara < 0.09, `expected ~5% other resist, got ${(bPara * 100).toFixed(1)}%`);
  assert.equal(bPos, 0, 'positive buff status (雷解) must never be resisted');
});
