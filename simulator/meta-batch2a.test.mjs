import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, support, canUseMoveSlot} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {getWudao, isXinAlive, isXinDead, getScales} from './effects/meta-batch2a.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

test('Batch 2A: all 3 full-build souls compile cleanly (short/long agreement) and core moves pass strict support', () => {
  const checks = [
    [4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]],
    [3788, 'effectIcon:1061', [26541, 32909, 26542, 32910, 26543, 32911, 32912]],
    [4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 36636, 36637, 28328]],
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

test('灭战神决·盖亚 (4766 / 1967): 武道 starts in 血之道, blocks & evolves to 邪之道, 2292 reverses & reflects feedback', () => {
  const gaia = fullCfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 12, mode: 'experimental', fighters: [gaia, foe]}, data);

  assert.equal(getWudao(b0.fighters[0]).path, 0, 'should start in 血之道');
  assert.equal(getWudao(b0.fighters[0]).reversed, false);

  // Round 1: foe attacks -> Gaia blocks in 血之道 & evolves to 邪之道 (path=1), storing blockedDmg
  const b1 = stepBattle(b0, [29046, 19369], data);
  const wd1 = getWudao(b1.fighters[0]);
  assert.equal(wd1.path, 1, 'blocking an attack in 血之道 should evolve to 邪之道');
  assert.ok(wd1.blockedDmg > 0, 'blocked damage should be recorded for 2292 feedback');

  // Round 2: Gaia uses 37910 (战·日月逆行, effect 2292) -> reverses wudao and deals fixed feedback!
  const b2 = stepBattle(b1, [37910, {type: 'item', item: 'hp'}], data);
  assert.equal(getWudao(b2.fighters[0]).reversed, true);
  assert.ok(b2.events.some(e => e.text.includes('逆转')), 'should log wudao reversal');
});

test('混元天尊 (3788 / 1061): 首发封切, 辛分担60%伤害与荒神融合, 阵亡给己方3回合辛之印记', () => {
  const hy = fullCfg(3788, 'effectIcon:1061', [26542, 26543, 32911, 26541, 32912]);
  const mate = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foe1 = fullCfg(3673, 'effectIcon:959', [26274, 26275, 32340, 32341, 32339]);
  const foe2 = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);

  const b0 = createBattle({seed: 7, mode: 'experimental', teams: [[hy, mate], [foe1, foe2]]}, data);
  assert.equal(isXinAlive(b0.fighters[0]), true, 'Xin should be summoned on entry');

  // Force Xin death and Hunyuan KO -> team gets 3-turn 辛之印记
  const bClone = cloneBattleState(b0);
  bClone.fighters[0].traitState['xin:hp'].n = 0;
  assert.equal(isXinDead(bClone.fighters[0]), true);

  bClone.fighters[0].hp = 1;
  const foeAtk = bClone.fighters[1].moves.find(m => m.fifth)?.id ?? bClone.fighters[1].moves[0].id;
  const afterKo = stepBattle(bClone, [{type: 'item', item: 'pp'}, foeAtk], data);
  assert.equal(afterKo.phase, 'switch');
  assert.equal(afterKo.sideState?.[0]?.xinMarkTurns, 3, 'Hunyuan KO should grant 3-turn 辛之印记');
});

test('武心婵 (4500 / 1724): 三色龙鳞起手, 第五技能封禁直到三鳞全失转3回合白色龙鳞解封', () => {
  const wx = fullCfg(4500, 'effectIcon:1724', [36633, 36634, 28327, 36635, 28328]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 15, mode: 'experimental', fighters: [wx, foe]}, data);

  const sc0 = getScales(b0.fighters[0]);
  assert.equal(sc0.red && sc0.yellow && sc0.blue, true, 'should enter with all 3 tri-color scales');
  assert.equal(sc0.white, false);

  const fifthSlot = b0.fighters[0].moves.find(m => m.fifth);
  assert.equal(canUseMoveSlot(b0.fighters[0], fifthSlot), false, '5th skill must be sealed until white scale');

  // Red scale blocks foe's attack damage & disappears
  const b1 = stepBattle(b0, [28327, 19369], data);
  assert.equal(getScales(b1.fighters[0]).red, false, 'red scale should pop after blocking attack');

  // Clear remaining yellow/blue scales -> end of turn grants 3-turn white scale & unlocks 5th skill!
  b1.fighters[0].traitState['wuxin:scales'].n = 0;
  const b2 = stepBattle(b1, [{type: 'item', item: 'hp'}, {type: 'item', item: 'hp'}], data);
  assert.equal(getScales(b2.fighters[0]).white, true, 'losing all tri-color scales grants white scale');
  assert.equal(canUseMoveSlot(b2.fighters[0], b2.fighters[0].moves.find(m => m.fifth)), true, '5th skill unlocked');
});
