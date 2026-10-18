// Only explicitly reviewed, executable entries are accepted here.
// Data-repo derived/*.json files are NLP candidates, not executable rules.

function nodeFromEntry(entry) {
  const hook = entry.hook;
  if (!hook) throw Error('特性映射缺少 hook');
  if (entry.effectId != null) return {hook, effectId: entry.effectId, args: entry.args ?? []};
  if (entry.op) {
    const node = {...entry};
    delete node.effectIconId;
    return node;
  }
  throw Error('特性映射需要 effectId 或 op');
}

export function indexTraitEffectMap(json) {
  const byIcon = new Map();
  if (!Array.isArray(json?.entries)) throw Error('特性映射格式无效：需要经核对的 entries，不能直接执行文本候选');
  const entries = json.entries;
  for (const entry of entries) {
    const id = entry.effectIconId;
    if (id == null) throw Error('特性映射缺少 effectIconId');
    if (!byIcon.has(id)) byIcon.set(id, []);
    byIcon.get(id).push(nodeFromEntry(entry));
  }
  return byIcon;
}

export function traitsForIcons(mapOrJson, effectIconIds) {
  if (!effectIconIds?.length) return [];
  const index = mapOrJson instanceof Map ? mapOrJson : indexTraitEffectMap(mapOrJson);
  const nodes = [];
  if (new Set(effectIconIds.map(Number)).size !== effectIconIds.length) throw Error('特性图标重复');
  for (const id of effectIconIds) {
    const found = index.get(id) ?? index.get(Number(id));
    if (!found) throw Error(`特性图标 ${id} 没有可执行规则`);
    nodes.push(...found);
  }
  return nodes;
}

