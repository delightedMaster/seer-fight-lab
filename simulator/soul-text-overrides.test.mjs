// Issue #29 step 0: full-text overrides for name-only soul icons.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {SOUL_TEXT_OVERRIDES} from './souls/text-overrides.mjs';

const SOURCE_RE = /^(longDescriptions|client-decoded\/[^/]+\.json|BWIKI 精灵:\d+|4399\/Fandom .*|Fandom .*|用户确认.*)$/;

test('覆盖原文：每条 text 非空、source 合法', () => {
  assert.ok(SOUL_TEXT_OVERRIDES.size > 0);
  for (const [id, o] of SOUL_TEXT_OVERRIDES) {
    assert.ok(Number.isInteger(id), `effectIconId 无效: ${id}`);
    assert.equal(typeof o.text, 'string', `text 类型无效: ${id}`);
    assert.ok(o.text.trim().length > 0, `text 为空: ${id}`);
    assert.match(o.source, SOURCE_RE, `source 不合法: ${id}`);
  }
});

test('带覆盖原文的魂印编译时使用原文，短说明保持不变', () => {
  const override = {text: '受到的所有攻击伤害减少10%', source: 'BWIKI 精灵:1'};
  SOUL_TEXT_OVERRIDES.set(9002, override);
  try {
    const catalog = buildSoulCatalog([{Id: 9002, petId: [1], tips: '绝对防御', isAdv: 0, intensify: 0, to: 0}], []);
    const def = catalog.definitions[0];
    assert.equal(def.description, '绝对防御');
    assert.deepEqual(def.textOverride, override);
    assert.equal(def.support, 'complete', def.reason);
    assert.deepEqual(def.rules, compileSoulText(override.text).rules);
  } finally {
    SOUL_TEXT_OVERRIDES.delete(9002);
  }
});

test('无覆盖原文的魂印 definition 结构不变', () => {
  const catalog = buildSoulCatalog([{Id: 9003, petId: [1], tips: '受到的所有攻击伤害减少10%', isAdv: 0, intensify: 0, to: 0}], []);
  const def = catalog.definitions[0];
  assert.equal(Object.hasOwn(def, 'textOverride'), false);
  assert.deepEqual(Object.keys(def), ['id', 'monsterId', 'effectIconId', 'sources', 'description', 'longDescriptions', 'variant',
    'support', 'reason', 'assumptions', 'families', 'requirements', 'calibrated', 'rules']);
});

test('火眼金睛：仅界面信息的魂印编译为无战斗效果（complete，规则为空），战斗照常进行', async () => {
  const {compileSoulText} = await import('./souls/compile.mjs');
  const r = compileSoulText('永久看穿敌方精灵血量');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules, []);
  assert.deepEqual(r.families, ['no-battle-effect']);
  // A display-only clause never hides an unparsed clause next to it.
  assert.equal(compileSoulText('永久看穿敌方精灵血量；未知效果').supported, false);
  const catalog = buildSoulCatalog([{Id: 224, petId: [1], tips: '火眼金睛'}], []);
  assert.equal(catalog.definitions[0].support, 'complete');
  assert.deepEqual(catalog.definitions[0].families, ['no-battle-effect']);
});
