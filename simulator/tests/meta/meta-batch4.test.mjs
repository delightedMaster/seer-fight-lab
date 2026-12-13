import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, support} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {devilCurseLayers} from '../../effects/meta-batch4b.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const meta = JSON.parse(fs.readFileSync(new URL('../../meta-top20.json', import.meta.url), 'utf8'));

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

test('Batch 4 (Top 30): all 10 new full-build souls compile cleanly and all core moves pass strict support', () => {
  assert.ok(meta.monsters.length >= 30, `expected >=30 meta monsters, got ${meta.monsters.length}`);
  const b4 = meta.monsters.filter(m => m.batch === 4);
  assert.equal(b4.length, 10, 'expected 10 Batch 4 monsters');
  for (const entry of b4) {
    const s = soulOptions(data, entry.id).find(x => x.id === entry.soulId);
    assert.ok(s, `missing soul ${entry.soulId} for ${entry.id} ${entry.name}`);
    assert.equal(s.support, 'model', `${entry.id} ${entry.name} soul should be model: ${s.reason}`);
    for (const mid of entry.coreMoveIds) {
      const mv = moveById.get(mid);
      assert.ok(mv, `missing move ${mid}`);
      const res = support(mv, data);
      assert.equal(res.ok, true, `${entry.name} move ${mid} (${mv.Name}) failed support: ${res.reasons.join('; ')}`);
    }
  }
});

test('Batch 4A smoke: 帝录天锋(4903) entry tiers & 魔灵王(3541) entry attack immune', () => {
  const dilu = fullCfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393]);
  const moling = fullCfg(3541, 'effectIcon:847', [31661, 29016, 25940, 31663, 38372]);
  const b0 = createBattle({seed: 7, mode: 'experimental', fighters: [dilu, moling]}, data);

  assert.equal(b0.fighters[0].traitState?.['dilu:entries']?.n, 1, '帝录天锋 should track 1st entry');
  assert.ok(b0.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'damageCap'), '1st entry grants 25% damage cap');
  assert.ok(b0.fighters[1].effects.some(e => e.id === 847 && e.spec?.op === 'blockAttack' && e.spec?.actsOn === 'foe' && e.spec?.left >= 1), '魔灵王首次登场应获得不可穿盔的免疫下次攻击');

  const b1 = stepBattle(b0, [38391, 31661], data);
  assert.ok(b1.round === 1 && !Number.isNaN(b1.fighters[0].hp));
});

test('Batch 4B smoke: 天启帝君(3550) 帝君之罚/赐 & 免疫固粉伤, 咤克斯(4762) 魔王咒怨', () => {
  const tianqi = fullCfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);
  const mateA = fullCfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550]);
  const zhakesi = fullCfg(4762, 'effectIcon:1973', [37912, 29047, 29048, 37913, 37914]);
  const mateB = fullCfg(4911, 'effectIcon:2097', [29369, 29370, 25563, 38418, 38419]);

  const b0 = createBattle({seed: 13, mode: 'experimental', teams: [[tianqi, mateA], [zhakesi, mateB]]}, data);
  // 帝君之罚 should have dealt 1/3 maxHp true damage to enemy bench mateB on entry!
  assert.ok(b0.teams[1][1].hp < b0.teams[1][1].maxHp, '天启帝君登场帝君之罚应削减敌方场下精灵 1/3 血量');

  // 镇世神岳·玄武 / 星光·艾欧丽娅 / 星辰万象·天启星魂 / 帝皇铠甲 / 魂帝 / 奥斯卡 clean step
  const b1 = stepBattle(b0, [25899, 37914], data);
  assert.equal(devilCurseLayers(b1.fighters[1]), 5, '咤克斯首回合满 5 PP 37914 应恰好获得 5 层魔王咒怨，不误触 >5 秒杀');
  assert.ok(b1.fighters[0].hp > 0, '5 层魔王咒怨（未超过 5）不应直接秒杀对手');
});

test('魂帝·天循道 (3847) 29011 天道宁论: 属性技正确按属性克制判定天敌翻倍 (+2 全属性)', () => {
  const hundi = fullCfg(3847, 'effectIcon:1620', [33205, 29011, 26687, 33207, 38455]);
  const monica = fullCfg(3711, 'effectIcon:2072', [38317, 29299, 26358, 38318, 38319]);
  const b0 = createBattle({seed: 17, mode: 'experimental', fighters: [hundi, monica]}, data);
  const b1 = stepBattle(b0, [29011, {type: 'item', item: 'pp'}], data);
  assert.equal(b1.fighters[0].stages.atk, 2, '3847 克制 3711 (1.125x) 时，29011 应触发天敌翻倍使全属性 +2');
  assert.equal(b1.fighters[0].stages.spd, 2, '3847 克制 3711 时速度也应 +2');
});
