import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, support, canUseMoveSlot} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {chiyongLayers, hasComputeLimit, ningjieLayers} from './effects/meta-batch2b.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

test('Batch 2B: all 4 full-build souls compile cleanly and all core moves pass strict support', () => {
  const checks = [
    [4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511, 24837, 19476]],
    [4797, 'effectIcon:1987', [38018, 29107, 29108, 38019, 38020]],
    [3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319, 25442, 32519]],
    [4643, 'effectIcon:1844', [28721, 37350, 28722, 37351, 28723, 37352, 37353]],
  ];
  for (const [id, soulId, moves] of checks) {
    const s = soulOptions(data, id).find(x => x.id === soulId);
    assert.ok(s, `missing soul ${soulId} for ${id}`);
    assert.equal(s.support, 'model', `${id} soul should be model: ${s.reason}`);
    for (const mid of moves) {
      const res = support(moveById.get(mid), data);
      assert.equal(res.ok, true, `move ${mid} should pass strict support: ${res.reasons.join('; ')}`);
    }
  }
});

test('神觉·米斯蒂克 (4676 / 1878): 登场封对手属性技, 2211 叠蚩庸之锁, 2213 自爆给下只精灵护盾与护罩', () => {
  const mystic = fullCfg(4676, 'effectIcon:1878', [37509, 28808, 28809, 37510, 37511]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 21, mode: 'experimental', teams: [[mystic, mate], [foe]]}, data);

  // Use 37510 (堕之盛响: 2213 self-KO grant 50% shield/barrier to next mate + 2211 add 3 chiyong)
  const b1 = stepBattle(b0, [37510, {type: 'item', item: 'hp'}], data);
  assert.equal(chiyongLayers(b1.fighters[1]), 3, '37510 should stack 3 layers of 蚩庸之锁');
  assert.equal(b1.phase, 'switch', 'self-KO 2213 should trigger forced switch phase');
  assert.ok((b1.sideState?.[0]?.nextShield ?? 0) > 200, 'nextShield should be queued');

  const b2 = stepBattle(b1, [{type: 'switch', slot: 1}, null], data);
  assert.ok(b2.fighters[0].shield > 200 && b2.fighters[0].barrier > 200, 'replacement should receive shield & barrier');
});

test('极渊DS-001 (4797 / 1987): 登场 100 算力+算力限制, 算力乱流令回合末五项20%收益100%触发, 极渊·渎神(2322)受算力限制零攻伤', () => {
  const ds = fullCfg(4797, 'effectIcon:1987', [38018, 29107, 29108, 38019, 38020]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 33, mode: 'experimental', fighters: [ds, foe]}, data);

  assert.equal(b0.fighters[0].traitState['ds:compute'].n, 100);
  assert.equal(hasComputeLimit(b0.fighters[0]), true);

  // Round 1: 50 compute spent -> 算力乱流 -> all 5 turn-end buffs trigger (stages +1!)
  const b1 = stepBattle(b0, [29108, {type: 'item', item: 'hp'}], data);
  assert.equal(b1.fighters[0].traitState['ds:compute'].n, 50);
  assert.ok(b1.fighters[0].stages.atk >= 2, '29108 buff + 算力乱流 100% +1 all stats');

  // Round 2: 38020 极渊·渎神 under compute limit deals 0 attack damage (2322)
  const foeHpBefore = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [38020, {type: 'item', item: 'hp'}], data);
  assert.ok(b2.events.some(e => e.text.includes('算力限制')), '2322 should log compute limit zero attack');
  assert.ok(b2.fighters[1].hp <= foeHpBefore);
});

test('圣光莫妮卡 (3711 / 2072): 登场 4 道宁界之律, 允许使用 MaxPP=0 的第五技能 38319 王·圣语空心, 2430 附加空定', () => {
  const monica = fullCfg(3711, 'effectIcon:2072', [26358, 32517, 26359, 32518, 38319]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 44, mode: 'experimental', fighters: [monica, foe]}, data);

  assert.equal(ningjieLayers(b0.fighters[0]), 4);
  const fifth = b0.fighters[0].moves.find(m => m.id === 38319);
  assert.equal(fifth.pp, 0);
  assert.equal(canUseMoveSlot(b0.fighters[0], fifth), true, '宁界之律 permits casting 0-PP 38319');

  // Cast 38319 cleanly!
  const b1 = stepBattle(b0, [38319, {type: 'item', item: 'hp'}], data);
  assert.ok(b1.fighters[1].hp < b1.fighters[1].maxHp, '38319 should deal damage despite 0 PP');
});

test('蓓丽安特 (4643 / 1844): 战斗开始开启星执(睡眠转星赐), 阵亡化身为星执者并在队友技能后耗能造真伤与回合末回血', () => {
  const beli = fullCfg(4643, 'effectIcon:1844', [28722, 28723, 37352, 37350, 37353]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe = fullCfg(3673, 'effectIcon:959', [26274, 26275, 32340, 32341, 32339]);
  const b0 = createBattle({seed: 55, mode: 'experimental', teams: [[beli, mate], [foe]]}, data);

  assert.equal(b0.sideState?.[0]?.starKeeper?.recordedStatusId, 8);

  // Beliante KOs herself via 37350 (神予慈悲 1908: 100% 受到自身最大体力 1/1 百分比伤害) -> transforms into 星执者!
  const b1 = stepBattle(b0, [37350, {type: 'item', item: 'hp'}], data);
  assert.equal(b1.phase, 'switch');
  assert.equal(b1.sideState?.[0]?.starKeeper?.active, true);
  assert.equal(b1.sideState?.[0]?.starKeeper?.energy, b0.fighters[0].maxHp);

  // Switch in mate; mate uses skill -> 星执者 spends energy to deal true damage & heal mate at turnEnd!
  const b2 = stepBattle(b1, [{type: 'switch', slot: 1}, null], data);
  b2.fighters[0].hp = 300;
  const energyBefore = b2.sideState[0].starKeeper.energy;
  const b3 = stepBattle(b2, [19369, {type: 'item', item: 'hp'}], data);
  assert.ok(b3.sideState[0].starKeeper.energy < energyBefore, '星执者 should spend energy on ally skill & turnEnd');
  assert.ok(b3.events.some(e => e.text.includes('星执者消耗')), 'should log 星执者 true dmg / heal');
});
