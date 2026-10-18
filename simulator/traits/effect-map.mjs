// Loader for the data repo's derived/trait-skill-effect-map.json.
// The file is not in this repository yet. Callers pass the parsed object.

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
  const entries = json?.entries ?? [];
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
  for (const id of effectIconIds) nodes.push(...(index.get(id) ?? index.get(Number(id)) ?? []));
  return nodes;
}
