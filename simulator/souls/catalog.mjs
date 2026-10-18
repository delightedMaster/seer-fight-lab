// Reviewed rules are independent of the two display-text sources and their NLP candidates.
export const SOUL_RULE_VERSION = 'soul-rules-1';
export const SOUL_DATA_REVISION = 'c0bc740d7d0a6dec01330e73c60d1870f101ca26';
const reviewed = new Map([
  [1, {petId: 2419, text: '受到的所有攻击伤害减少10%', rules: [
    {hook: 'modifyIncoming', op: 'mulIncoming', pct: -10},
  ]}],
  [147, {petId: 2766, text: '免疫能力下降（boss无效）', rules: [
    {if: [{op: 'affectedBoss', value: 0}], then: [{op: 'immuneStatus', kind: 'statDown'}]},
  ]}],
  [1684, {petId: 4475, text: '回合开始时令自身全属性+1，战斗阶段结束时令对手全属性-1（boss无效）', rules: [
    {hook: 'turnStart', op: 'stage', stat: 'all', delta: 1},
    {hook: 'turnEnd', if: [{op: 'affectedBoss', value: 0}], then: [{op: 'stage', target: 'foe', stat: 'all', delta: -1}]},
  ]}],
]);

export function plainText(text) {
  return String(text ?? '').replace(/<[^>]*>|\[\/?(?:color|b|sprite)[^\]]*\]/g, '').trim();
}

export function buildSoulCatalog(effectIcons, petEffects) {
  if (!Array.isArray(effectIcons) || !Array.isArray(petEffects)) throw Error('魂印数据格式无效');
  const byId = new Map();
  for (const row of effectIcons) {
    if (!Number.isInteger(row.Id) || byId.has(row.Id)) throw Error('魂印图标主键无效或重复');
    byId.set(row.Id, row);
  }
  const longs = new Map();
  for (const row of petEffects) {
    const icon = byId.get(row.effecticonid);
    if (!icon) throw Error('魂印长说明关联无效');
    const key = `${row.effecticonid}:${row.petid}`;
    if (!longs.has(key)) longs.set(key, []);
    longs.get(key).push(row);
  }
  const definitions = [];
  for (const icon of effectIcons) for (const petId of new Set([...(icon.petId ?? []), ...petEffects.filter(r=>r.effecticonid===icon.Id).map(r=>r.petid)])) {
    const long = longs.get(`${icon.Id}:${petId}`) ?? [];
    const rule = reviewed.get(icon.Id);
    const conflict = !icon.petId?.includes(petId);
    const textMatches = !conflict && rule?.petId === petId && plainText(icon.tips) === rule.text;
    definitions.push({
      id: `effectIcon:${icon.Id}`, monsterId: petId, effectIconId: icon.Id,
      // Source ids identify one chosen variant; never concatenate base, upgraded and long text.
      sources: [{table: 'effectIcon', id: icon.Id}, ...long.map(r => ({table: 'petEffectIcon', id: r.id}))],
      description: plainText(icon.tips), longDescriptions: long.map(r => plainText(r.Desc)),
      variant: {isAdv: icon.isAdv, intensify: icon.intensify, to: icon.to, longIsAdv: long.map(r => r.isAdv)},
      support: textMatches ? 'complete' : 'unsupported',
      reason: textMatches ? '' : conflict ? '短长说明的精灵关联冲突，待核对' : rule?.petId === petId ? '源说明已变化，需重新核对规则' : '该版本魂印尚未结算',
      calibrated: false, rules: textMatches ? structuredClone(rule.rules) : [],
    });
  }
  return {version: SOUL_RULE_VERSION, reviewedAgainst: SOUL_DATA_REVISION, available: true, definitions};
}

export function soulOptions(data, monsterId) {
  return (data.soulCatalog?.definitions ?? []).filter(d => d.monsterId === monsterId);
}

export function resolveSoul(config, data) {
  if (config.soul == null) return null; // Legacy no-soul battles retain their state shape.
  const selected = config.soul;
  if (!selected || typeof selected !== 'object' || !['off', 'complete'].includes(selected.mode)) throw Error('魂印模式无效');
  if (config.traits?.length || config.effectIconIds?.length) throw Error('魂印版本与自定义特性不能同时配置');
  if (selected.mode === 'off') {
    if (selected.id != null) throw Error('关闭魂印时不能同时指定魂印版本');
    return {mode: 'off', rulesVersion: SOUL_RULE_VERSION};
  }
  if (!data.soulCatalog?.available) throw Error('魂印数据缺失，请连接 seer-data-lab');
  const entry = soulOptions(data, config.monsterId).find(d => d.id === selected.id);
  if (!entry) throw Error('该精灵没有所选魂印版本');
  if (entry.support !== 'complete') throw Error(entry.reason || '魂印尚未完整支持');
  return {mode: 'complete', id: entry.id, rulesVersion: data.soulCatalog.version,
    description: entry.description, sources: structuredClone(entry.sources), calibrated: entry.calibrated,
    rules: structuredClone(entry.rules)};
}
