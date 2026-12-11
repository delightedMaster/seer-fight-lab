import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, support, canUseMoveSlot} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {defaultRegularMoveIds} from '../../default-moves.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {buwuPoints, hasShengzhidao, wuweiGualiLayers} from '../../traits/meta-ops-b8.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));

function cfgFromRoster(id, extra = {}) {
  return {...structuredClone(rosterById.get(id).config), ...extra};
}

test('Batch 8 (4947 不灭战魂·盖亚 & 4661 无为觉者) souls, 4+1 core moves, hidden fifth tiers & builds are READY', () => {
  for (const [id, soulId, expectedMoves, expectedLimit] of [
    [4947, 'effectIcon:2147', [38539, 29457, 29458, 38540, 38541], null],
    [4661, 'effectIcon:1862', [37458, 28780, 28781, 37459, 37460], null],
  ]) {
    const entry = rosterById.get(id);
    assert.ok(entry, `roster missing ${id}`);
    assert.equal(entry.limit, expectedLimit);
    assert.deepEqual(entry.moveIds, expectedMoves);
    assert.deepEqual(defaultRegularMoveIds(monById.get(id), data), expectedMoves.slice(0, 4));
    const soul = soulOptions(data, id).find(s => s.id === soulId);
    assert.ok(soul && ['complete', 'model'].includes(soul.support), `${id} soul not ready`);
    for (const mid of expectedMoves) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      assert.equal(support(mv, data).ok, true, `move ${mid} (${mv.Name}) failed support: ${support(mv, data).reason}`);
    }
  }
  // All 6 hidden fifth-move tiers of 4661 无为觉者 must also pass support()
  for (const hid of [13739, 13740, 13741, 13742, 13743, 13744]) {
    const mv = moveById.get(hid);
    assert.ok(mv, `missing hidden fifth move ${hid}`);
    assert.equal(support(mv, data).ok, true, `hidden move ${hid} (${mv.Name}) failed support: ${support(mv, data).reason}`);
  }
});

test('不灭战魂·盖亚 (4947 / 2147): 无异常30%续航、无强化下回合先+2、伤害记录<200翻倍及50%粉伤、2575无武道2回合无法行动', () => {
  const gaia = cfgFromRoster(4947, {stats: {hp: 1100, atk: 550, def: 380, spAtk: 200, spDef: 380, spd: 420}});
  const dummy = cfgFromRoster(4950, {stats: {hp: 1500, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 300}});
  let st = createBattle({seed: 101, mode: 'experimental', fighters: [gaia, dummy]}, data);
  // Pre-damage Gaia to observe 30% battlePhaseEnd heal
  st.fighters[0].hp = 600;

  // Round 1: Gaia uses 38540 战·混罡乱舞 (without 武道 -> 2575 inflicts 2-turn immobilize on foe!), foe waits/heals
  st = stepBattle(st, [38540, {type: 'item', item: 'hp'}], data);
  assert.ok(st.fighters[0].hp > 600, 'non-abnormal turnStart should grant 30% battlePhaseEnd heal');
  assert.equal(st.fighters[0].traitState?.['gaia4947:nextAtkPrio']?.b, 2, 'attacking unboosted foe grants next-turn atk prio +2');
  assert.ok(st.fighters[0].traitState?.['gaia4947:dmgRec']?.b === 2, 'battlePhaseEnd records attack damage for round 2');
  assert.ok(st.fighters[1].effects.some(e => e.spec?.op === 'immobilize'), '2575 without wudao must inflict immobilize');

  // Round 2: Foe is immobilized (cannot act); Gaia uses 38539 and deals 50% recorded percent damage
  const foeHpBeforeR2 = st.fighters[1].hp;
  st = stepBattle(st, [38539, 38566], data);
  assert.ok(st.events.some(e => e.text?.includes('无法行动')), 'foe should be immobilized in round 2');
  assert.ok(st.events.some(e => e.text?.includes('魂印附加上回合攻伤记录 50%')), 'Gaia should deal 50% recorded percent dmg');
  assert.ok(st.fighters[1].hp < foeHpBeforeR2);
});

test('不灭战魂·盖亚 (4947 / 2147): 1776 吸强封攻、2145 转移异常并封技效、场下低概率特性攒不武与胜之道挡伤关闭', () => {
  // Team test: Side 0 has bench 4947 + lead 4950; Side 1 has 4995 (characteristic: shunsha 3% <= 10%)
  const teamA = [cfgFromRoster(4950), cfgFromRoster(4947)];
  const teamB = [cfgFromRoster(4995, {characteristic: 'shunsha'}), cfgFromRoster(4766)];
  let st = createBattle({seed: 7, mode: 'experimental', teams: [teamA, teamB]}, data);
  // Give side 1 +2 stages so we can verify 不武 clears them at round end
  st.fighters[1].stages.atk = 2;

  // Round 1: Side 1 (4995 with 3% shunsha) attacks -> bench 4947 grants 1 不武 -> round end clears stat ups & inflicts Fear
  st = stepBattle(st, [{type: 'item', item: 'hp'}, 38548], data);
  assert.equal(buwuPoints(st, 1), 1, 'bench 4947 should grant 1 不武 when foe executes 3% shunsha');
  assert.equal(st.fighters[1].stages.atk, 0, '不武 turn-end penalty should clear foe stat ups');
  // Clear any Fear inflicted by 不武 so 4995 can actually attack in Round 2 to test 胜之道 blocking
  st.fighters[1].statuses = [];

  // Give Side 1 a 2nd 不武 and switch 4947 in while 4995 attacks:
  // voluntary switch -> turnStart opens 胜之道 & deducts 1 不武 (2->1, foe still has 武道) -> 胜之道 blocks 4995's attack and closes!
  st.sideState[1].buwu = 2;
  const hpBeforeBlock = st.teams[0][1].hp;
  st = stepBattle(st, [{type: 'switch', slot: 1}, 38548], data);
  assert.equal(buwuPoints(st, 1), 1, 'turnStart should consume 1 foe 不武 when opening 胜之道');
  assert.ok(st.events.some(e => e.text?.includes('胜之道') && e.text?.includes('抵挡')), '胜之道 must block attack from 武道 holder');
  assert.equal(hasShengzhidao(st.fighters[0]), false, '胜之道 must close after blocking (no evolution target)');
  assert.equal(st.fighters[0].hp, hpBeforeBlock, 'blocked attack should deal 0 red damage');

  // Test 38541 (1776): steals foe stat up & applies 2-turn noAtkDmg + disableHitEffects(attacksOnly)
  let s2 = createBattle({seed: 19, mode: 'experimental', fighters: [cfgFromRoster(4947), cfgFromRoster(4950)]}, data);
  s2.fighters[1].stages.atk = 2;
  s2.fighters[1].stages.def = 2;
  s2 = stepBattle(s2, [38541, {type: 'item', item: 'hp'}], data);
  assert.equal(s2.fighters[0].stages.atk, 2, '1776 should steal foe stat ups');
  assert.ok(s2.fighters[1].effects.some(e => e.spec?.op === 'noAtkDmg'), '1776 should grant noAtkDmg');
  assert.ok(s2.fighters[1].effects.some(e => e.spec?.op === 'disableHitEffects' && e.spec?.attacksOnly === true), '1776 should grant attack disableHitEffects');
});

test('无为觉者 (4661 / 1862): 开战六维均分、0PP自由选招与行动后PP反转、万相乖离进化至五衰秒杀+阵亡消逝、无为战阶末触发', () => {
  const wuwei = cfgFromRoster(4661);
  const preSum = wuwei.stats.hp + wuwei.stats.atk + wuwei.stats.def + wuwei.stats.spAtk + wuwei.stats.spDef + wuwei.stats.spd;
  const expectedHalf = Math.floor(preSum / 2);

  const foeA = cfgFromRoster(4950, {stats: {hp: 2000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200}});
  const foeB = cfgFromRoster(4946, {stats: {hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200}});
  let st = createBattle({seed: 42, mode: 'experimental', teams: [[wuwei], [foeA, foeB]]}, data);

  // 1. onBattleStart splits sum/2 across all 6 stats
  assert.equal(st.fighters[0].maxHp, expectedHalf, '4661 maxHp must equal floor(sum6/2)');
  assert.equal(st.fighters[0].stats.atk, expectedHalf);
  assert.equal(st.fighters[0].stats.spd, expectedHalf);
  assert.ok(expectedHalf >= 600, `4661 wuwei_sum build should reach >=600 all stats, got ${expectedHalf}`);

  // 2. Fifth move 37460 (MaxPP=0) is usable and stacks 万相乖离 while dealing #179 variable power red damage
  const fifthSlot = st.fighters[0].moves.find(m => m.id === 37460);
  assert.equal(fifthSlot.pp, 0);
  assert.equal(canUseMoveSlot(st.fighters[0], fifthSlot), true, '4661 can use 0-PP moves');

  const foeHp0 = st.fighters[1].hp;
  st = stepBattle(st, [37460, {type: 'item', item: 'hp'}], data);
  assert.ok(st.fighters[1].hp < foeHp0, '37460 无相谛 must deal red damage via SE #179 variable power');
  assert.equal(wuweiGualiLayers(st.fighters[0]), 1, 'using 0-PP move must increment 万相乖离 to 1');

  // 3. PP inversion + #1604 interaction on 37459 千秋虔 (MaxPP=8): 8 -> 0, then 0 -> (#1604 +4 -> invert 8-4=4)
  const qSlot = () => st.fighters[0].moves.find(m => m.id === 37459);
  assert.equal(qSlot().pp, 8);
  st = stepBattle(st, [37459, {type: 'item', item: 'hp'}], data);
  assert.equal(qSlot().pp, 0, 'using full-PP (8/8) 千秋虔 must invert to 0/8');
  st = stepBattle(st, [37459, {type: 'item', item: 'hp'}], data);
  assert.equal(qSlot().pp, 4, 'using 0/8 千秋虔 restores +4 PP via #1604 then inverts 8-4=4');
  assert.equal(wuweiGualiLayers(st.fighters[0]), 2, '0-PP 千秋虔 also stacks 万相乖离 to 2');

  // 4. 无为 triggers at battlePhaseEnd when 4661 did not use a skill (e.g. used HP potion)
  st.fighters[0].hp = Math.max(1, st.fighters[0].maxHp - 100);
  st.fighters[1].stages.atk = 2;
  const foePpBeforeWuwei = st.fighters[1].moves[0].pp;
  // Both use HP potion -> 4661 did not use skill AND foe did not act AND foe has statUp AND 4661 not full HP!
  st = stepBattle(st, [{type: 'item', item: 'hp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(st.fighters[0].moves.find(m => m.id === 28780).pp, 0, '无为·十玄释 should drain own PP to 0');
  assert.equal(st.fighters[1].moves[0].pp, Math.max(0, foePpBeforeWuwei - 2), '无为·十玄释 should drain foe all PP by 2');
  assert.equal(st.fighters[0].moves.find(m => m.id === 28781).pp, 0, '无为·百法拜 should drain own PP to 0');

  // 5. At 6 stacks of 万相乖离, 37460 resolves as 13744 五衰 (100% execute #691), resets guali to 0, and vanishes dead foe
  st.fighters[0].traitState['wuwei:guali'].n = 6;
  st.fighters[1].hp = 1800;
  st = stepBattle(st, [37460, {type: 'item', item: 'hp'}], data);
  assert.equal(st.teams[1][0].hp, 0, '6-stack 五衰 (#691) must execute foe');
  assert.equal(st.teams[1][0].vanished, true, '4661 kill must vanish defeated opponent pet');
  assert.equal(wuweiGualiLayers(st.fighters[0]), 0, '4661 kill must reset 万相乖离 to 0');
});
