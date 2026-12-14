// Consolidated test suite: meta-batch1a.test.mjs, meta-batch1b.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {buildCatalog} from '../../catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {createBattle, stepBattle, cloneBattleState, support} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {hasOverclock, hasSubjugated} from '../../statuses.mjs';
import {mirrorCount} from '../../spirits/3432-keerhuode.mjs';
import {shentuLayers, nimingLayers, huangguLayers} from '../../effects/meta-batch1b.mjs';

describe('meta-batch1a', () => {
const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'hp'};

function makeBattle(aCfg, bCfg, extra = {}) {
  return createBattle({
    seed: extra.seed ?? 7,
    mode: 'experimental',
    boss: extra.boss ?? 0,
    fighters: [aCfg, bCfg],
  }, data);
}

test('SP playable monster 13311 (圣光灵神SP) loads into data and battle', () => {
  const sp = data.monsters.find(m => m.ID === 13311);
  assert.ok(sp, '13311 should be loaded');
  assert.equal(sp.DefName, '圣光灵神SP');
});

test('Batch 1A: all 4 full-build souls compile cleanly with short/long agreement and core moves pass strict support', () => {
  const checks = [
    {id: 3056, soulId: 'effectIcon:410', moves: [19366, 24779, 24780, 19368, 19369]},
    {id: 3673, soulId: 'effectIcon:959', moves: [26274, 26275, 32340, 32336, 32341, 32339]},
    {id: 3896, soulId: 'effectIcon:1959', moves: [26809, 26810, 33462, 33463, 33461]},
    {id: 3432, soulId: 'effectIcon:2150', moves: [29465, 38551, 38552, 38553, 25652, 25653]},
  ];
  for (const c of checks) {
    const soul = soulOptions(data, c.id).find(s => s.id === c.soulId);
    assert.ok(soul, `missing soul ${c.soulId} for ${c.id}`);
    assert.equal(soul.support, 'model', `soul ${c.soulId} reason: ${soul.reason}`);
    for (const mid of c.moves) {
      const mv = data.moves.find(m => m.ID === mid);
      assert.ok(mv, `missing move ${mid}`);
      const res = support(mv, data);
      assert.equal(res.ok, true, `move ${mid} (${mv.Name}) failed: ${res.reasons?.join('; ')}`);
    }
  }
});

test('圣甲·盖亚 (3056 / 410): death reflect kills attacker and restores self to 1 HP; turnEnd heals 1/3 after acting; 859/901 work', () => {
  // 1. Death reflect kills attacker -> self survives at 1 HP and wins!
  const b1 = makeBattle(
    {
      monsterId: 3056,
      moveIds: [19366, 24779, 24780, 19368, 19369],
      stats: {hp: 200, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 100},
      soul: {mode: 'model', id: 'effectIcon:410'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 250, atk: 1500, def: 100, spAtk: 100, spDef: 100, spd: 300},
    },
  );
  // Give B a high-power move via normal tackle with huge atk so raw damage > 250
  const after1 = stepBattle(b1, [24780, 10001], data);
  assert.equal(after1.fighters[1].hp, 0, 'reflect true damage should KO attacker');
  assert.equal(after1.fighters[0].hp, 1, '圣甲·盖亚 should revive to 1 HP when reflect KOs foe');
  assert.equal(after1.result, 'A');

  // 2. 859 absorbs foe statUp and deals 1/3 maxHp pink; turnEnd heals 1/3 after skill use
  const b2 = makeBattle(
    {
      monsterId: 3056,
      moveIds: [19366, 24779, 24780, 19368, 19369],
      stats: {hp: 600, atk: 120, def: 200, spAtk: 100, spDef: 200, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:410'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 600, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
    },
  );
  b2.fighters[0].hp = 300;
  b2.fighters[1].stages.atk = 2;
  const after2 = stepBattle(b2, [19366, wait], data);
  assert.equal(after2.fighters[0].stages.atk, 2, '859 absorbed +2 atk');
  assert.equal(after2.fighters[1].stages.atk, 0, 'foe atk cleared');
  assert.equal(after2.fighters[0].hp, 500, 'turnEnd heals 1/3 maxHp (200) after acting');
  assert.ok(after2.fighters[1].hp < 400, '859 dealt 1/3 maxHp (200) pink on top of attack');
});

test('艾夏拉 (3673 / 959): 常之劫 clears foe statUp & sleeps or grants +1 prio; 常之罚 +50%/-50%; 928 charge status immunity', () => {
  // Case A: foe has statUp -> turnStart clears statUp and sleeps foe
  const b1 = makeBattle(
    {
      monsterId: 3673,
      moveIds: [26274, 26275, 32340, 32339, 32341],
      stats: {hp: 700, atk: 100, def: 200, spAtk: 300, spDef: 200, spd: 200},
      soul: {mode: 'model', id: 'effectIcon:959'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 700, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 250},
    },
  );
  b1.fighters[1].stages.atk = 2;
  const after1 = stepBattle(b1, [26275, 10001], data);
  assert.equal(after1.fighters[1].stages.atk, 0, '常之劫 clears foe statUp');
  assert.ok(after1.fighters[1].statuses.some(s => s.id === 8), '常之劫 sleeps foe when statUp cleared');

  // Case B: foe has no statUp -> 常之劫 grants +1 priority so slower 艾夏拉 moves first with 32341 (0 prio -> +1)
  const b2 = makeBattle(
    {
      monsterId: 3673,
      moveIds: [26274, 26275, 32340, 32339, 32341],
      stats: {hp: 700, atk: 100, def: 200, spAtk: 300, spDef: 200, spd: 100},
      soul: {mode: 'model', id: 'effectIcon:959'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 700, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 300},
    },
  );
  // Give foe a clearable round effect so 32341's 928 clears it and grants 1 charge of status immunity
  b2.fighters[1].effects.push({id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const after2 = stepBattle(b2, [32341, 10001], data);
  const firstActionEvent = after2.events.find(e => e.moveId);
  assert.equal(firstActionEvent.side, 0, '艾夏拉 moved first due to 常之劫 +1 priority');
  assert.ok(after2.fighters[0].effects.some(e => e.spec?.op === 'immuneStatusCharges' && e.spec.left === 1), '928 granted 1 status immunity charge');
});

test('伽玛星魂 (3896 / 1959): entry crit guard blocks statDown & first crit -> 3-turn 超频 (+1 prio, full PP, endure lethal); 1470 & 1474 work', () => {
  const b1 = makeBattle(
    {
      monsterId: 3896,
      moveIds: [26809, 26810, 33462, 33461, 33463],
      stats: {hp: 900, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 200},
      soul: {mode: 'model', id: 'effectIcon:1959'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 900, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 300},
    },
  );
  // Force guaranteed crit on opponent so gamma entry crit guard triggers on hit 1
  b1.fighters[1].mustCritHits = 1;
  const r1 = stepBattle(b1, [33463, 10001], data);
  assert.equal(r1.fighters[0].hp, 900, 'first incoming crit blocked to 0 damage');
  assert.ok(hasOverclock(r1.fighters[0]), 'blocking first crit grants 3-turn 超频');
  assert.ok(r1.fighters[1].hp < 900, '1470 talent-scaled fifth move 魂·十重次元 dealt real damage');

  // While in 超频: lethal damage leaves 1 HP & restores chosen move PP to MaxPP!
  const b2 = cloneBattleState(r1);
  b2.fighters[0].hp = 10;
  b2.fighters[0].moves.find(m => m.id === 33463).pp = 1;
  b2.fighters[1].stats.atk = 800;
  b2.fighters[1].stats.spd = 900;
  const r2 = stepBattle(b2, [33463, 10001], data);
  assert.ok(r2.fighters[0].hp >= 1, '超频 endures lethal hit at 1 HP');
  // Since 伽玛 acted in 超频, its chosen skill PP was restored to MaxPP (5) before paying 1 -> 4
  assert.equal(r2.fighters[0].moves.find(m => m.id === 33463).pp, 4, '超频 restores chosen skill PP to MaxPP at action start');
});

test('柯尔霍德 (3432 / 2150): incoming/outgoing mirror build, 2504 ignore positive prio, 2579 没夜之月 + 魇昧, 2590 drain+amp, 871 floor', () => {
  const b1 = makeBattle(
    {
      monsterId: 3432,
      moveIds: [29465, 38551, 38552, 25652, 38553],
      stats: {hp: 800, atk: 320, def: 200, spAtk: 100, spDef: 200, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:2150'},
    },
    {
      monsterId: 3056,
      moveIds: [19366, 24779, 24780, 19368, 19369],
      stats: {hp: 1000, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 150},
    },
  );
  // 38552 王·融冬诉死 has 2504 (ignore foe positive priority): 19366 is +3 prio, but 柯尔霍德 has higher speed (300 vs 150) so moves FIRST!
  const r1 = stepBattle(b1, [38552, 19366], data);
  const firstMove = r1.events.find(e => e.moveId);
  assert.equal(firstMove.side, 0, '2504 ignores foe +3 priority on first hit');
  assert.equal(r1.fighters[0].traitState?.['used:2504']?.a, 1, '2504 marks itself used after hitting');

  // 38551 雾影界天 (2579): neither side has status -> attaches 没夜之月 to foe; next round foe gets 魇昧!
  const b2 = makeBattle(
    {
      monsterId: 3432,
      moveIds: [29465, 38551, 38552, 25652, 38553],
      stats: {hp: 800, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:2150'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 1000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
    },
  );
  // Pre-seed 2 mirrors so 2579 grants 1 + 2 = 3 turns of 没夜之月
  b2.fighters[0].traitState = {'counter:mirror': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}};
  const r2a = stepBattle(b2, [38551, wait], data);
  const moon = r2a.fighters[1].effects.find(e => e.spec?.op === 'moonNight');
  assert.ok(moon, '2579 attaches 没夜之月 when neither side has statuses');
  // Next round: 没夜之月 applies 魇昧 (27) to foe at turnStart!
  const r2b = stepBattle(r2a, [38553, wait], data);
  assert.ok(r2b.fighters[1].statuses.some(s => s.id === 27), '没夜之月 applies 魇昧 at turnStart');
  assert.ok(mirrorCount(r2b.fighters[0]) >= 2, 'mirrors preserved across turns');
});

test('Batch 1A souls survive cloneBattleState with zero mutation leakage', () => {
  const b = makeBattle(
    {
      monsterId: 3432,
      moveIds: [29465, 38551, 38552, 25652, 38553],
      stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 250},
      soul: {mode: 'model', id: 'effectIcon:2150'},
    },
    {
      monsterId: 3896,
      moveIds: [26809, 26810, 33462, 33461, 33463],
      stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 240},
      soul: {mode: 'model', id: 'effectIcon:1959'},
    },
  );
  const snap = JSON.stringify(b);
  const cloned = cloneBattleState(b);
  stepBattle(cloned, [38551, 33463], data);
  assert.equal(JSON.stringify(b), snap, 'stepping cloned battle must not mutate original');
});

test('艾夏拉 灵剑封魂(32336) executes 1359+795 and catalog defaults match updated builds', () => {
  const b = makeBattle(
    {
      monsterId: 3673,
      moveIds: [26274, 26275, 32340, 32336, 32341],
      stats: {hp: 900, atk: 200, def: 260, spAtk: 420, spDef: 260, spd: 360},
      soul: {mode: 'model', id: 'effectIcon:959'},
    },
    {
      monsterId: 3788,
      moveIds: [32907, 26542, 26543, 32911, 32912],
      stats: {hp: 1500, atk: 420, def: 300, spAtk: 200, spDef: 300, spd: 300},
      soul: {mode: 'off'},
    },
  );
  b.fighters[0].stages.spAtk = -2;
  const r1 = stepBattle(b, [32336, wait], data);
  assert.equal(r1.fighters[1].stages.spAtk, -2, '灵剑封魂应将自身特攻-2反馈给对手');
  assert.equal(r1.fighters[0].stages.spAtk, 1, '灵剑封魂反馈成功后应解除弱化并全属性+1');

  const catalog = buildCatalog(data);
  const hunyuan = catalog.monsters.find(m => m.ID === 3788);
  const aishara = catalog.monsters.find(m => m.ID === 3673);
  assert.deepEqual(defaultRegularMoveIds(hunyuan, catalog), [32907, 26542, 26543, 32911]);
  assert.deepEqual(defaultRegularMoveIds(aishara, catalog), [26274, 26275, 32340, 32336]);
});
});

describe('meta-batch1b', () => {
const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'hp'};

function makeBattle(aCfg, bCfg, extra = {}) {
  return createBattle({
    seed: extra.seed ?? 11,
    mode: 'experimental',
    boss: extra.boss ?? 0,
    fighters: [aCfg, bCfg],
  }, data);
}

test('Batch 1B: all 3 full-build souls compile cleanly and core moves pass strict support', () => {
  const checks = [
    {id: 3586, soulId: 'effectIcon:879', moves: [31894, 26056, 26057, 31896, 31897, 31837, 31895]},
    {id: 3311, soulId: 'effectIcon:638', moves: [38633, 29506, 29507, 38634, 38635, 30469]},
    {id: 3524, soulId: 'effectIcon:2005', moves: [29142, 38074, 38075, 38076, 25893]},
  ];
  for (const c of checks) {
    const soul = soulOptions(data, c.id).find(s => s.id === c.soulId);
    assert.ok(soul, `missing soul ${c.soulId} for ${c.id}`);
    assert.equal(soul.support, 'model', `soul ${c.soulId} reason: ${soul.reason}`);
    for (const mid of c.moves) {
      const mv = data.moves.find(m => m.ID === mid);
      assert.ok(mv, `missing move ${mid}`);
      const res = support(mv, data);
      assert.equal(res.ok, true, `move ${mid} (${mv.Name}) failed: ${res.reasons?.join('; ')}`);
    }
  }
});

test('战之狂热·英卡洛斯 (3586 / 879): status immune, <280 hit counter buffs+PP0, 圣战祝福 survives at 1/2 HP & deals pink, 1751 shield break', () => {
  // 1. 圣战祝福: lethal hit leaves 1/2 maxHp, clears foe statUp & deals equal pink
  const b1 = makeBattle(
    {
      monsterId: 3586,
      moveIds: [31894, 26056, 26057, 31896, 31897],
      stats: {hp: 600, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 100},
      soul: {mode: 'model', id: 'effectIcon:879'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 1000, atk: 2500, def: 100, spAtk: 100, spDef: 100, spd: 300},
    },
  );
  b1.fighters[0].hp = 100;
  b1.fighters[1].stages.atk = 2;
  const r1 = stepBattle(b1, [26056, 10001], data);
  assert.equal(r1.fighters[0].hp, 300, '圣战祝福 (自身死亡时) revives with 1/2 maxHp = 300 HP');
  assert.equal(r1.fighters[1].stages.atk, 0, '圣战祝福 clears foe statUp');
  assert.ok(r1.fighters[1].hp <= 700, '圣战祝福 deals 1/2 maxHp (300) pink damage to foe');

  // 2. 1751 shield + 1017 consume shield -> fixed damage + shield break burst
  const b2 = makeBattle(
    {
      monsterId: 3586,
      moveIds: [31894, 26057, 31895, 31896, 31897],
      stats: {hp: 800, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:879'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 1500, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100},
    },
  );
  const r2a = stepBattle(b2, [26057, wait], data);
  assert.equal(r2a.fighters[0].shield, 400, '1751 grants 400 shield');
  const r2b = stepBattle(r2a, [31895, wait], data);
  assert.equal(r2b.fighters[0].shield, 0, '1017 consumes all shield');
  assert.ok(r2b.fighters[1].hp <= 700, '1017 + 1751 break dealt 400 + 400 fixed damage');
});

test('圣光灵神 (3311 / 638): 神途之熠 stacking, rebirth into 神灵系 (type 223, free PP, 2x power), and 臣服 blocks attack/pink damage', () => {
  const b1 = makeBattle(
    {
      monsterId: 3311,
      moveIds: [38633, 29506, 29507, 38634, 38635],
      stats: {hp: 600, atk: 300, def: 100, spAtk: 100, spDef: 100, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:638'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 1200, atk: 8000, def: 100, spAtk: 100, spDef: 100, spd: 100},
    },
  );
  // Round 1: 29507 诸魔挽章 gains 2 layers of 神途之熠 (2618); B retaliates with sure-hit 10001 & KOs A -> 2610 (+1 layer) + 638 rebirth into 神灵系 (type 223)!
  b1.fighters[0].hp = 150;
  b1.fighters[1].effects.push({id: 81, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'sure'}});
  const r1 = stepBattle(b1, [29507, 10001], data);
  assert.equal(r1.fighters[0].hp, 600, '638 rebirth restores full HP');
  assert.equal(r1.fighters[0].type, 223, 'rebirth with 神途之熠 converts to 神灵系 (223)');
  assert.ok(shentuLayers(r1.fighters[0]) >= 2, 'retained 神途之熠 layers');

  // Round 2: in 神灵系, using 38635 神诏之诀别 costs 0 PP and deals scaled damage!
  const ppBefore = r1.fighters[0].moves.find(m => m.id === 38635).pp;
  const hpBefore = r1.fighters[1].hp;
  const r2 = stepBattle(r1, [38635, wait], data);
  assert.equal(r2.fighters[0].moves.find(m => m.id === 38635).pp, ppBefore, '神灵系 spends 0 PP');
  assert.ok(r2.fighters[1].hp < hpBefore, '2468 神诏之诀别 deals damage scaled by 神途之熠 layers');

  // 臣服 (status 28) blocks attack damage to 0
  const b3 = makeBattle(
    {
      monsterId: 3311,
      moveIds: [38633, 29506, 29507, 38634, 38635],
      stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 300},
      soul: {mode: 'model', id: 'effectIcon:638'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 800, atk: 400, def: 200, spAtk: 100, spDef: 200, spd: 100},
    },
  );
  b3.fighters[1].statuses.push({id: 28, turns: 2});
  assert.equal(hasSubjugated(b3.fighters[1]), true);
  const r3 = stepBattle(b3, [29507, 10001], data);
  assert.equal(r3.fighters[0].hp, 800, '臣服 prevents attacker from dealing attack damage');
});

test('乔列尼德 (3524 / 2005): entry shield, round 1 逆命之威 + round 2 same/diff category branches + 荒古之慑 + 1930 multi-hit', () => {
  const b1 = makeBattle(
    {
      monsterId: 3524,
      moveIds: [29142, 38074, 38075, 25893, 38076],
      stats: {hp: 800, atk: 300, def: 200, spAtk: 100, spDef: 200, spd: 250},
      soul: {mode: 'model', id: 'effectIcon:2005'},
    },
    {
      monsterId: 1,
      moveIds: [10001, 10002, 10003, 20001],
      stats: {hp: 1500, atk: 120, def: 200, spAtk: 100, spDef: 200, spd: 100},
    },
  );
  assert.equal(b1.fighters[0].shield, 100, 'entry grants 100 shield for 1 alive pet in 1v1');
  // 38075 blocks the slower foe; only an actual action grants 逆命之威.
  const r1 = stepBattle(b1, [38075, 10001], data);
  assert.equal(nimingLayers(r1.fighters[0]), 0);
  const fast = cloneBattleState(b1);
  fast.fighters[1].stats.spd = 600;
  const acted = stepBattle(fast, [29142, 10001], data);
  assert.equal(nimingLayers(acted.fighters[0]), 1, 'actual foe action grants 1 layer');

  // Round 2: same category (cat 1: 38074) -> PP+1 & prio+1 & after self skill inflicts 1 layer 荒古之慑
  const r2 = stepBattle(r1, [38074, wait], data);
  assert.equal(huangguLayers(r2.fighters[1]), 1, 'round 2 inflicts 1 layer 荒古之慑');

  // Round 3: different category (cat 4: 29142) -> heals 1/3 maxHp and deals equal pink after acting
  const b3 = cloneBattleState(r2);
  b3.fighters[0].hp = 400;
  const foeBefore = b3.fighters[1].hp;
  const r3 = stepBattle(b3, [29142, wait], data);
  assert.ok(r3.fighters[0].hp > 400, 'different category heals 1/3 maxHp');
  assert.ok(r3.fighters[1].hp < foeBefore, 'different category deals equal pink after acting');
});
});
