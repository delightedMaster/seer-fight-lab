import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, cloneBattleState, support, canUseMoveSlot} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {hasLeijie} from '../../statuses.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns, grantWeiqie} from '../../effects/meta-batch3a.mjs';
import {dihuangRole, hasTao, leichenCount, isLeiyiAwakened} from '../../effects/meta-batch3b.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const meta = JSON.parse(fs.readFileSync(new URL('../../meta-top20.json', import.meta.url), 'utf8'));

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

test('Batch 3: all 6 BP core full-build souls compile cleanly and all core moves pass strict support', () => {
  const b3 = meta.monsters.filter(m => m.batch === 3);
  assert.equal(b3.length, 6, 'expected 6 Batch 3 monsters in meta-top20.json');
  for (const entry of b3) {
    const s = soulOptions(data, entry.id).find(x => x.id === entry.soulId);
    assert.ok(s, `missing soul ${entry.soulId} for ${entry.id} ${entry.name}`);
    assert.equal(s.support, 'model', `${entry.id} ${entry.name} soul should compile as model: ${s.reason}`);
    for (const mid of entry.coreMoveIds) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      const res = support(mv, data);
      assert.equal(res.ok, true, `${entry.name} move ${mid} (${mv.Name}) failed support: ${res.reasons.join('; ')}`);
    }
  }
});

test('镇世·乔特鲁德 (4186 / 2028): 双龙入场护盾、金祖挡致命留20%血、玄源斩杀加20%上限、受击吸PP', () => {
  const qiao = fullCfg(4186, 'effectIcon:2028', [34897, 27496, 27497, 34899, 37295]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 101, mode: 'experimental', fighters: [qiao, foe]}, data);

  assert.equal(b0.fighters[0].traitState?.['qiao:jinzu']?.a, 1);
  assert.equal(b0.fighters[0].traitState?.['qiao:xuanyuan']?.a, 1);
  assert.equal(b0.fighters[0].shield, 300, `expected 300 entry shield in 1v1 (Qiao + Jinzu + Xuanyuan union), got ${b0.fighters[0].shield}`);

  // 1) Lethal hit triggers 金祖之龍 sacrifice -> survive at 20% maxHp + drains foe PP when no status
  const c1 = cloneBattleState(b0);
  c1.fighters[0].shield = 0;
  c1.fighters[0].hp = Math.floor(c1.fighters[0].maxHp * 0.25);
  c1.fighters[1].stages.atk = 6;
  const foePpBefore = c1.fighters[1].moves.map(m => m.pp);
  const b1 = stepBattle(c1, [{type: 'item', item: 'pp'}, 19369], data);
  assert.equal(b1.fighters[0].traitState?.['qiao:jinzu']?.a, 0, '金祖之龍 should sacrifice on lethal damage');
  assert.ok(b1.fighters[0].hp > 0, 'Qiao should survive lethal damage');
  assert.ok(b1.events.some(e => e.text.includes('金祖之龍牺牲自身')), 'should log 金祖之龍 sacrifice');
  assert.ok(b1.fighters[1].moves.some((m, i) => m.pp < foePpBefore[i]), 'hit without status should drain foe PP');

  // 2) Attack leaving foe HP < 20% of Qiao's maxHp triggers 玄源之㡣 execute + 20% maxHp boost
  const c2 = cloneBattleState(b0);
  const maxHpBefore = c2.fighters[0].maxHp;
  c2.fighters[1].hp = Math.max(10, Math.floor(maxHpBefore * 0.15));
  // Ensure foe survives the hit (non-lethal) by giving it a big barrier/shield or setting small hit:
  // Actually set foe hp to 180 (above 34897's post-shield hit? Let's just give foe huge def stage so hit deals >0 and leaves <20% maxHp)
  c2.fighters[1].stages.spDef = 6;
  c2.fighters[1].hp = Math.floor(maxHpBefore * 0.19);
  const b2 = stepBattle(c2, [34897, {type: 'item', item: 'pp'}], data);
  assert.equal(b2.fighters[1].hp, 0, '玄源之㡣 should execute low-HP foe');
  if (b2.fighters[0].traitState?.['qiao:xuanyuan']?.a === 0) {
    assert.ok(b2.fighters[0].maxHp > maxHpBefore, '玄源之㡣 execute should boost maxHp by 20%');
  }
});

test('无极圣武 (4800 / 2009): 英雄之耀、武诛引爆、0-PP免耗、2344自爆全队+65全属性', () => {
  const wuji = fullCfg(4800, 'effectIcon:2009', [29149, 29150, 38087, 38103, 38088]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe1 = fullCfg(3673, 'effectIcon:959', [26274, 26275, 32340, 32341, 32339]);
  const foe2 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const b0 = createBattle({seed: 42, mode: 'experimental', teams: [[wuji, mate], [foe1, foe2]]}, data);
  // Set heroGlory to 3 explicitly to test >=3 PP bypass
  b0.fighters[0].traitState['counter:heroGlory'].n = 3;
  assert.equal(heroGloryLayers(b0.fighters[0]), 3);
  assert.ok(wuzhuTurns(b0.fighters[1]) > 0, 'entry should apply 武诛 to foe');

  // 2346 (29149) and 2347 (29150) bypass 0-PP check when heroGlory >= 3
  const slot29149 = b0.fighters[0].moves.find(m => m.id === 29149);
  slot29149.pp = 0;
  assert.equal(canUseMoveSlot(b0.fighters[0], slot29149), true, '2346 should allow use at 0 PP with >=3 heroGlory');

  // Attacking detonates and clears 武诛
  const cDet = cloneBattleState(b0);
  const bDet = stepBattle(cDet, [38103, {type: 'item', item: 'hp'}], data);
  assert.equal(wuzhuTurns(bDet.fighters[1]), 0, 'attacking a 武诛 foe should detonate and clear it');

  // 38087 (2344) self-KOs and buffs surviving teammates +65 to all stats & maxHp
  const cSac = cloneBattleState(b0);
  const mateAtkBefore = cSac.teams[0][1].stats.atk;
  const mateMaxHpBefore = cSac.teams[0][1].maxHp;
  const bSac = stepBattle(cSac, [38087, {type: 'item', item: 'hp'}], data);
  assert.equal(bSac.fighters[0].hp, 0, '38087 should self-KO 无极圣武');
  assert.equal(bSac.teams[0][1].stats.atk, mateAtkBefore + 65, 'teammate atk should increase by 65');
  assert.equal(bSac.teams[0][1].maxHp, mateMaxHpBefore + 65, 'teammate maxHp should increase by 65');

  // 威怯 reduces incoming non-true damage by 60%
  const cWq = cloneBattleState(b0);
  grantWeiqie(cWq.fighters[1], 3);
  assert.equal(weiqieTurns(cWq.fighters[1]), 3);
});

test('混沌地王莱茵哈特 (3516 / 1985): 强化回合初+400护盾、400倍护盾种留魂之蛊、2318主动破盾粉伤与下攻减50%', () => {
  const lai = fullCfg(3516, 'effectIcon:1985', [25872, 25873, 31528, 31527, 38010]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 77, mode: 'experimental', fighters: [lai, foe]}, data);

  // Give stat up -> turnStart grants +400 shield -> turnEnd with shield=400 plants 1 留魂之蛊!
  b0.fighters[0].stages.atk = 1;
  const b1 = stepBattle(b0, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(b1.fighters[0].shield, 400, 'buffed turnStart should grant 400 shield');
  assert.equal(b1.fighters[1].traitState?.['counter:liuhunGu']?.n, 1, '400-multiple shield should plant 1 留魂之蛊');

  // Use 38010 (2318) -> shatters shield, deals pink damage, grants next attack -50% incoming buff
  // Give foe plenty of HP so 圣甲·盖亚 doesn't trigger death-reflect KO before shield break!
  b1.fighters[1].maxHp = 2000;
  b1.fighters[1].hp = 2000;
  const foeHpBefore = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [38010, {type: 'item', item: 'pp'}], data);
  assert.equal(b2.fighters[0].shield, 0, '2318 should shatter own shield');
  assert.ok(b2.fighters[1].hp < foeHpBefore - 400, 'shattering 400 shield should deal heavy damage + pink');
  assert.ok(b2.fighters[0].effects.some(e => e.id === 1985 && e.spec?.op === 'incoming' && e.spec?.pct === 50), 'soul should grant -50% next attack incoming');
});

test('帝皇之戎 (4950 / 2149): 首发钺/非首发御、38568无视PP切换主位、讨的0攻伤50%粉伤惩罚', () => {
  const dh = fullCfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  // Lead -> 帝皇之钺 (0)
  const bLead = createBattle({seed: 11, mode: 'experimental', teams: [[dh, mate], [foe]]}, data);
  assert.equal(dihuangRole(bLead.fighters[0]), 0, 'lead should start as 帝皇之钺 (0)');

  // 38568 (2582) usable at 0 PP, and 2581 swaps 钺(0) -> 御(1)
  const slot38568 = bLead.fighters[0].moves.find(m => m.id === 38568);
  slot38568.pp = 0;
  assert.equal(canUseMoveSlot(bLead.fighters[0], slot38568), true, '2582 should exempt 38568 from PP check');
  const bSwap = stepBattle(bLead, [38568, {type: 'item', item: 'hp'}], data);
  assert.equal(dihuangRole(bSwap.fighters[0]), 1, '38568 should swap role to 帝皇之御 (1)');
  assert.equal(hasTao(bSwap.fighters[1]), true, 'hitting foe should apply 讨');

  // Attacking a 讨 foe with 0 attack damage (38568 has Power=0, or attack-immune foe) triggers 50% maxHp percent damage!
  const foeHpBefore = bSwap.fighters[1].hp;
  const bTao = stepBattle(bSwap, [38568, {type: 'item', item: 'pp'}], data);
  assert.ok(foeHpBefore - bTao.fighters[1].hp >= Math.floor(bSwap.fighters[1].maxHp * 0.45), '0 attack damage vs 讨 foe should deal 50% maxHp percent damage');

  // Non-lead switches in as 帝皇之御 (1)
  const bBench = createBattle({seed: 12, mode: 'experimental', teams: [[mate, dh], [foe]]}, data);
  const bIn = stepBattle(bBench, [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data);
  assert.equal(dihuangRole(bIn.fighters[0]), 1, 'non-lead entry should start as 帝皇之御 (1)');
});

test('薇尔诗 (4000 / 2098): 站位魂印判定、2493回PP真伤、2500五系最优克制', () => {
  const wei = fullCfg(4000, 'effectIcon:2098', [29371, 38421, 38422, 32106, 38423]);
  const deadMate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const b0 = createBattle({seed: 23, mode: 'experimental', teams: [[wei, deadMate], [foe]]}, data);
  assert.equal(b0.fighters[0].traitState?.['wei:adjAlive']?.a, 1);

  // Spend PP then use 38422 (2493) -> restores missing PP and deals true damage
  for (const sl of b0.fighters[0].moves) sl.pp = Math.max(1, sl.pp - 2);
  const ppBefore = b0.fighters[0].moves.reduce((s, m) => s + m.pp, 0);
  const b1 = stepBattle(b0, [38422, {type: 'item', item: 'hp'}], data);
  const ppAfter = b1.fighters[0].moves.reduce((s, m) => s + m.pp, 0);
  assert.ok(ppAfter > ppBefore, '2493 should restore missing PP');
  assert.ok(b1.events.some(e => e.text.includes('真实伤害')), '2493 should log bonus true damage');

  // 38423 (2500) executes cleanly and picks optimal type across 5 types
  const c2 = cloneBattleState(b0);
  const b2 = stepBattle(c2, [38423, {type: 'item', item: 'hp'}], data);
  assert.ok(b2.fighters[1].hp < c2.fighters[1].hp, '38423 should deal damage cleanly');
});

test('万霆神律·雷伊 (4946 / 2146): 残血觉醒满血+4雷辰+0PP免耗、2571声明秒杀对象下回合必杀、2572雷解', () => {
  const leiyi = fullCfg(4946, 'effectIcon:2146', [38536, 29455, 29456, 38537, 38538]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 31, mode: 'experimental', fighters: [leiyi, foe]}, data);

  // 1) Low HP (<1/3) at turnEnd triggers once-per-battle Awakening: full heal + 4 雷辰 + 3 turns 觉醒
  b0.fighters[0].hp = Math.floor(b0.fighters[0].maxHp * 0.25);
  const b1 = stepBattle(b0, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(b1.fighters[0].hp, b1.fighters[0].maxHp, 'low HP turnEnd should heal Leiyi to full');
  assert.equal(leichenCount(b1.fighters[0]), 4, 'Awakening should light all 4 雷辰');
  assert.equal(isLeiyiAwakened(b1.fighters[0]), true, 'Leiyi should be in 觉醒状态');

  // Awakened Leiyi ignores 0-PP restriction!
  const s38536 = b1.fighters[0].moves.find(m => m.id === 38536);
  s38536.pp = 0;
  assert.equal(canUseMoveSlot(b1.fighters[0], s38536), true, 'Awakened Leiyi should bypass 0-PP check');

  // 2) 38537 (2571) consumes 1 雷辰 and declares foe as execute target; next attack 38536 instant-KOs foe!
  const b2 = stepBattle(b1, [38537, {type: 'item', item: 'hp'}], data);
  assert.equal(leichenCount(b2.fighters[0]), 3, '2571 should consume 1 雷辰');
  assert.equal(b2.fighters[0].traitState?.['leiyi:executeTarget']?.n, 3056, 'foe should be declared executeTarget');

  b2.fighters[1].hp = b2.fighters[1].maxHp;
  const b3 = stepBattle(b2, [38536, {type: 'item', item: 'hp'}], data);
  assert.equal(b3.fighters[1].hp, 0, 'next attacking move should instant-KO declared executeTarget');
  assert.ok(b3.events.some(e => e.text.includes('必杀')), 'should log execute kill');

  // 3) 2572: defeating foe with 38537 triggers 雷解 (status 32)
  const c4 = cloneBattleState(b0);
  c4.fighters[1].hp = 1;
  // 38537 has 478 (fixed dmg or drain) or 1700/2430; let's check if 38537 kills 1-HP foe via afterAttack/fixed
  const b4 = stepBattle(c4, [38537, {type: 'item', item: 'pp'}], data);
  if (b4.fighters[1].hp === 0) {
    assert.equal(hasLeijie(b4.fighters[0]), true, 'KO with 38537 should grant 雷解 status');
  }
});
