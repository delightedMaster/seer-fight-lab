// Whole-description compilation is independent of the NLP candidate files.
import {compileSoulText, compatibleDescriptions, ruleRequirements} from './compile.mjs';
import {SOUL_TEXT_OVERRIDES} from './text-overrides.mjs';
export const SOUL_RULE_VERSION = 'soul-rules-11';
export const SOUL_DATA_REVISION = '8bca83db9c17482f7653e0cafa1810d22556bb4b';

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
  const compiled=new Map(effectIcons.map(icon=>[icon.Id,compileSoulText(SOUL_TEXT_OVERRIDES.get(icon.Id)?.text ?? icon.tips)]));
  const definitions = [];
  for (const icon of effectIcons) for (const petId of new Set([...(icon.petId ?? []), ...petEffects.filter(r=>r.effecticonid===icon.Id).map(r=>r.petid)])) {
    const long = longs.get(`${icon.Id}:${petId}`) ?? [];
    const rule=compiled.get(icon.Id);
    const conflict = !icon.petId?.includes(petId);
    const assumptions=new Set(rule.assumptions??[]);
    let reason=conflict?'短长说明的精灵关联冲突，待核对':rule.supported?'':rule.reason;
    if(!reason)for(const row of long){
      const other=compileSoulText(row.Desc);
      if(!other.supported){reason='长说明含未支持的规则：'+other.reason;break;}
      if(!compatibleDescriptions(rule.rules,other.rules)){reason='短长说明的结算语义不同，待核对';break;}
      for(const note of other.assumptions??[])assumptions.add(note);
    }
    const supported=!reason;
    definitions.push({
      id: `effectIcon:${icon.Id}`, monsterId: petId, effectIconId: icon.Id,
      // Source ids identify one chosen variant; never concatenate base, upgraded and long text.
      sources: [{table: 'effectIcon', id: icon.Id}, ...long.map(r => ({table: 'petEffectIcon', id: r.id}))],
      description: plainText(icon.tips), longDescriptions: long.map(r => plainText(r.Desc)),
      variant: {isAdv: icon.isAdv, intensify: icon.intensify, to: icon.to, longIsAdv: long.map(r => r.isAdv)},
      support:supported?(assumptions.size?'model':'complete'):'unsupported',reason,
      assumptions:supported?[...assumptions]:[],
      families:supported?rule.families:[],requirements:supported?ruleRequirements(rule.rules):[],
      calibrated:false,rules:supported?structuredClone(rule.rules):[],
      ...(SOUL_TEXT_OVERRIDES.has(icon.Id) ? {textOverride: {...SOUL_TEXT_OVERRIDES.get(icon.Id)}} : {}),
    });
  }
  return {version: SOUL_RULE_VERSION, reviewedAgainst: SOUL_DATA_REVISION, available: true, definitions};
}

const _soulIndexCache = new WeakMap();
function getSoulIndexes(catalog) {
  let idx = _soulIndexCache.get(catalog);
  if (idx && idx.defs === catalog.definitions && idx.len === catalog.definitions.length) return idx;
  const byMonster = new Map();
  const byMonsterAndId = new Map();
  const defs = catalog.definitions ?? [];
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    let list = byMonster.get(d.monsterId);
    if (!list) { list = []; byMonster.set(d.monsterId, list); }
    list.push(d);
    byMonsterAndId.set(`${d.monsterId}:${d.id}`, d);
  }
  idx = {defs, len: defs.length, byMonster, byMonsterAndId, resolved: new Map()};
  _soulIndexCache.set(catalog, idx);
  return idx;
}

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const child of Object.values(v)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
}

export const DEFAULT_SOUL_ID_BY_MONSTER = new Map([
  [3637, 'effectIcon:928'], // 不灭地威·萨瑞卡默认采用未强化弱版 (阈值 350)
]);

export function soulOptions(data, monsterId) {
  const catalog = data.soulCatalog;
  if (!catalog?.definitions?.length) return [];
  const list = getSoulIndexes(catalog).byMonster.get(monsterId);
  return list ? list.slice() : [];
}

export function defaultSoulOption(data, monsterId) {
  const list = soulOptions(data, monsterId);
  const preferred = DEFAULT_SOUL_ID_BY_MONSTER.get(monsterId);
  if (preferred) return list.find(s => s.id === preferred) ?? null;
  return list[0] ?? null;
}

export function resolveSoul(config, data) {
  if (config.soul == null) return null; // Legacy no-soul battles retain their state shape.
  const selected = config.soul;
  if (!selected || typeof selected !== 'object' || !['off', 'complete', 'model'].includes(selected.mode)) throw Error('魂印模式无效');
  if (config.traits?.length || config.effectIconIds?.length) throw Error('魂印版本与自定义特性不能同时配置');
  if (selected.mode === 'off') {
    if (selected.id != null) throw Error('关闭魂印时不能同时指定魂印版本');
    return {mode: 'off', rulesVersion: SOUL_RULE_VERSION};
  }
  if (!data.soulCatalog?.available) throw Error('魂印数据缺失，请连接 seer-data-lab');
  const idx = getSoulIndexes(data.soulCatalog);
  const chosenId = selected.id ?? DEFAULT_SOUL_ID_BY_MONSTER.get(config.monsterId);
  const key = `${config.monsterId}:${chosenId}`;
  const entry = idx.byMonsterAndId.get(key);
  if (!entry) throw Error('该精灵没有所选魂印版本');
  if (!['complete','model'].includes(entry.support)) throw Error(entry.reason || '魂印尚未完整支持');
  if(selected.mode!==entry.support)throw Error('所选魂印需使用其对应模式；含待核对约定的版本须显式选择 model');
  let cached = idx.resolved.get(key);
  if (!cached) {
    cached = deepFreeze({
      mode: selected.mode, id: entry.id, rulesVersion: data.soulCatalog.version,
      description: entry.description, assumptions: structuredClone(entry.assumptions ?? []),
      requirements: entry.requirements ?? [], sources: structuredClone(entry.sources),
      calibrated: entry.calibrated, rules: structuredClone(entry.rules),
    });
    idx.resolved.set(key, cached);
  }
  return cached;
}
