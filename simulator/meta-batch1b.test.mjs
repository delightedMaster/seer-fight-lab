import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, support} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {hasSubjugated} from './statuses.mjs';
import {shentuLayers, nimingLayers, huangguLayers} from './effects/meta-batch1b.mjs';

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
  assert.equal(r1.fighters[0].hp, 100, '圣战祝福 keeps min(halfMax, hp) = 100 HP on lethal hit');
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
  // Round 1: first move (cat 1: 38075) -> after foe acts, gain 1 layer 逆命之威
  const r1 = stepBattle(b1, [38075, 10001], data);
  assert.equal(nimingLayers(r1.fighters[0]), 1, 'round 1 grants 1 layer 逆命之威 after foe action');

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
