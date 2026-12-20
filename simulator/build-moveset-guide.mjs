#!/usr/bin/env node
/**
 * Generate docs/moveset-guide.md from the single source of truth:
 *   - simulator/spirit-loadouts.json (default moves / alternatives / skill stones / build archetype / gems / resistance / characteristic / curated guide text)
 *   - simulator/meta-top20.json (roster, limits, coreMoveIds validation)
 *   - rl/builds.mjs / simulator/equipment (archetype & characteristic names)
 *
 * Usage:
 *   node simulator/build-moveset-guide.mjs
 *   node simulator/build-moveset-guide.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadReadyRoster} from '../rl/roster.mjs';
import {defaultDataRoot} from './data.mjs';
import {BUILD_ARCHETYPES} from '../rl/builds.mjs';
import {CHARACTERISTICS} from './equipment/characteristics.mjs';
import {PEAK_SKILL_STONES} from './equipment/move-stones.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const META_PATH = path.join(ROOT, 'simulator', 'meta-top20.json');
const SOURCE_PATH = path.join(ROOT, 'simulator', 'spirit-loadouts.json');
const GEMS_PATH = path.join(defaultDataRoot(), 'client-decoded', 'gems.json');
const OUT_PATH = path.join(ROOT, 'docs', 'moveset-guide.md');
const CHECK = process.argv.includes('--check');

const esc = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
const cell = (value, fallback = '—') => esc(value) || fallback;

const source = JSON.parse(fs.readFileSync(SOURCE_PATH, 'utf8'));
if (source.schema !== 'spirit-loadout-1') {
  throw new Error(`Unsupported spirit-loadouts schema: ${source.schema}`);
}
const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
const metaById = new Map(meta.monsters.map((m) => [m.id, m]));
const spirits = source.spirits ?? {};
const gemRows = JSON.parse(fs.readFileSync(GEMS_PATH, 'utf8'))?.data?.Gems?.Gem ?? [];
const gemNameById = new Map(gemRows.map((g) => [Number(g.ID), g.Name]));

const {roster, data} = loadReadyRoster();
const moveById = new Map(data.moves.map((m) => [m.ID, m]));
const rosterIds = new Set(roster.map((r) => r.id));

if (roster.length !== meta.monsters.length) {
  throw new Error(`READY roster size ${roster.length} != meta-top20 size ${meta.monsters.length}`);
}
for (const [key, entry] of Object.entries(spirits)) {
  const id = Number(entry?.id ?? key);
  if (!rosterIds.has(id)) throw new Error(`spirit-loadouts entry ${key} is not in the READY roster`);
}

const moveName = (id) => moveById.get(Number(id))?.Name ?? `#${id}`;
const gemName = (id) => gemNameById.get(Number(id)) ?? `#${id}`;

function validateEntry(entry, metaEntry) {
  const id = entry.id;
  const core = new Set((metaEntry?.coreMoveIds ?? []).map(Number));
  const regular = entry.moves?.regular;
  const fifth = entry.moves?.fifth;
  if (!Array.isArray(regular) || regular.length !== 4 || !Number.isInteger(fifth)) {
    throw new Error(`spirit ${id}: moves must be 4 regular move IDs + integer fifth`);
  }
  const moveIds = [...regular, fifth].map(Number);
  if (new Set(moveIds).size !== 5) throw new Error(`spirit ${id}: 4+1 moves must be distinct`);
  for (const mid of moveIds) {
    if (!moveById.has(mid)) throw new Error(`spirit ${id}: unknown move ${mid}`);
    if (!core.has(mid)) throw new Error(`spirit ${id}: move ${mid} (${moveName(mid)}) is not in meta-top20 coreMoveIds`);
  }
  for (const alt of entry.alternatives ?? []) {
    const mid = Number(alt);
    if (!moveById.has(mid)) throw new Error(`spirit ${id}: unknown alternative move ${alt}`);
    if (!core.has(mid)) throw new Error(`spirit ${id}: alternative move ${mid} (${moveName(mid)}) is not in meta-top20 coreMoveIds`);
  }
  const archId = entry.build?.archetype;
  if (!archId || !BUILD_ARCHETYPES[archId]) {
    throw new Error(`spirit ${id}: unknown build.archetype ${archId ?? '(missing)'}`);
  }
  for (const allowedArch of entry.build?.allowedArchetypes ?? []) {
    if (!BUILD_ARCHETYPES[allowedArch]) throw new Error(`spirit ${id}: unknown allowedArchetype ${allowedArch}`);
  }
  const regSet = new Set(regular.map(Number));
  const gemEntries = Object.entries(entry.gems ?? {});
  if (gemEntries.length > 3) throw new Error(`spirit ${id}: at most 3 gems allowed`);
  for (const [mid, gid] of gemEntries) {
    if (!regSet.has(Number(mid))) throw new Error(`spirit ${id}: gem move ${mid} is not one of the 4 regular moves`);
    if (!gemNameById.has(Number(gid))) throw new Error(`spirit ${id}: unknown gem ${gid}`);
  }
  for (const stone of entry.skillStones ?? []) {
    if (!Number.isInteger(stone.slot) || stone.slot < 0 || stone.slot > 3) {
      throw new Error(`spirit ${id}: invalid skill stone slot ${stone.slot}`);
    }
    if (!PEAK_SKILL_STONES[stone.stoneKey]) throw new Error(`spirit ${id}: unknown skill stone key ${stone.stoneKey}`);
    if (!regSet.has(Number(stone.replacesMoveId))) {
      throw new Error(`spirit ${id}: skill stone replaces move ${stone.replacesMoveId} which is not a regular move`);
    }
  }
  if (entry.characteristic != null && !CHARACTERISTICS[entry.characteristic]) {
    throw new Error(`spirit ${id}: unknown characteristic ${entry.characteristic}`);
  }
  const res = entry.resistance;
  if (!res || !res.primary || !res.secondary) {
    throw new Error(`spirit ${id}: resistance must provide primary and secondary`);
  }
}

function resistanceText(res) {
  const segs = [
    `${res.primary} ${res.primaryPct ?? 55}%`,
    `${res.secondary} ${res.secondaryPct ?? 18}%`,
  ];
  if (res.tertiary) segs.push(`${res.tertiary} ${res.tertiaryPct ?? res.otherPct ?? 5}%`);
  const extra = [];
  if (res.fixedPct != null) extra.push(`固${res.fixedPct}%`);
  if (res.percentPct != null) extra.push(`比${res.percentPct}%`);
  if (res.critPct != null) extra.push(`暴${res.critPct}%`);
  return `${segs.join(' + ')}${extra.length ? `（${extra.join('/')}）` : ''}`;
}

function defaultGearText(entry) {
  const parts = [];
  const gemParts = Object.entries(entry.gems ?? {}).map(([mid, gid]) => `${moveName(mid)}=${gemName(gid)}`);
  if (gemParts.length) parts.push(`宝石：${gemParts.join('、')}`);
  if (entry.characteristic) {
    parts.push(`特性：${CHARACTERISTICS[entry.characteristic]?.name ?? entry.characteristic}`);
  }
  if (entry.resistance) parts.push(`抗性：${resistanceText(entry.resistance)}`);
  return parts.join('；');
}

function alternativesText(entry, guide) {
  const altNames = (entry.alternatives ?? []).map(moveName).join('/');
  const altText = guide?.altMoves || altNames;
  const stones = (entry.skillStones ?? []).map((stone) => {
    const st = PEAK_SKILL_STONES[stone.stoneKey];
    const label = st?.shortName ?? stone.stoneKey;
    return `${label}${stone.default ? '（默认）' : ''}：槽${Number(stone.slot) + 1} 换 ${moveName(stone.replacesMoveId)}`;
  });
  return [altText, stones.length ? `技能石：${stones.join('；')}` : ''].filter(Boolean).join('；') || null;
}

const rows = [];
for (const r of roster) {
  const entry = spirits[String(r.id)];
  if (!entry) throw new Error(`spirit-loadouts.json is missing READY spirit ${r.id} (${r.name})`);
  const metaEntry = metaById.get(r.id);
  validateEntry(entry, metaEntry);
  const guide = entry.guide && Object.values(entry.guide).some((v) => String(v ?? '').trim()) ? entry.guide : null;
  const moveIds = [...entry.moves.regular, entry.moves.fifth].map(Number);
  const moveNames = moveIds.map((id, index) => {
    const name = moveName(id);
    return index === moveIds.length - 1 ? `**${name}**` : name;
  });
  const archId = entry.build.archetype;
  const archName = BUILD_ARCHETYPES[archId]?.name ?? archId;
  const buildText = guide?.build ? `${guide.build}（${archId}: ${archName}）` : `${archId}（${archName}）`;
  const gearText = guide?.gear || defaultGearText(entry);
  const noteText = guide?.note || (guide ? '—' : '默认配置（无人工备注）');
  rows.push({
    rank: r.rank,
    id: r.id,
    name: r.name,
    limit: r.limit ?? '限外',
    moves: moveNames.join(' + '),
    alternatives: alternativesText(entry, guide),
    build: buildText,
    gear: gearText,
    note: noteText,
    curated: Boolean(guide),
    hasGems: Object.keys(entry.gems ?? {}).length > 0,
    stoneCount: (entry.skillStones ?? []).length,
    hasCharacteristic: Boolean(entry.characteristic),
    hasResistance: Boolean(entry.resistance),
  });
}

const curatedCount = rows.filter((r) => r.curated).length;
const defaultCount = rows.length - curatedCount;
const allDefaultMoves = rows.every((r) => r.moves);
const gemCount = rows.filter((r) => r.hasGems).length;
const stoneSpiritCount = rows.filter((r) => r.stoneCount > 0).length;
const stoneVariantCount = rows.reduce((sum, r) => sum + r.stoneCount, 0);
const characteristicCount = rows.filter((r) => r.hasCharacteristic).length;
const resistanceCount = rows.filter((r) => r.hasResistance).length;

const lines = [];
lines.push('<!-- AUTO-GENERATED by simulator/build-moveset-guide.mjs; DO NOT EDIT. Edit simulator/spirit-loadouts.json then rerun `npm run build:moveset-guide`. -->');
lines.push('# 巅峰精灵配招与养成速查（75 只，自动生成）');
lines.push('');
lines.push(`> 更新：${source.updatedAt ?? '—'} · 结构化默认配置：配招 ${rows.length}/${rows.length}、刷法 archetype ${rows.length}/${rows.length}、抗性 ${resistanceCount}/${rows.length}、特性 ${characteristicCount}/${rows.length}、宝石 ${gemCount}/${rows.length}、技能石 ${stoneVariantCount} 个变体（${stoneSpiritCount} 只）；人工建议文本覆盖 **${curatedCount}/${rows.length}**。`);
lines.push('> 唯一配置源：`simulator/spirit-loadouts.json`（默认 4+1 配招 / 备选 / 技能石 / 刷法 archetype / 宝石 / 特性 / 抗性 / 人工建议）。名录与限池见 `simulator/meta-top20.json`；archetype 定义见 `rl/builds.mjs`。');
lines.push('> 技能与魂印判定细节见 [mechanics-reference/monsters/](mechanics-reference/monsters/)；接入新精灵流程见 [design/adding-new-spirit.md](design/adding-new-spirit.md)。');
if (source.guideProvenance) lines.push(`> 人工建议来源：${source.guideProvenance}`);
lines.push('');
lines.push('## 通用规律');
lines.push('');
for (const rule of source.guideRules ?? []) lines.push(`- ${rule}`);
lines.push('');
lines.push('## 配招速查');
lines.push('');
lines.push('| # | ID | 精灵 | 限用 | 4+1 配招（4 普通 + 第五加粗） | 备选/技能石 | 建议刷法（默认 archetype） | 宝石/特性/抗性 | 备注 |');
lines.push('|---:|---:|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(`| ${r.rank} | ${r.id} | ${cell(r.name)} | ${cell(r.limit)} | ${cell(r.moves)} | ${cell(r.alternatives)} | ${cell(r.build)} | ${cell(r.gear)} | ${cell(r.note)} |`);
}
lines.push('');
const output = `${lines.join('\n')}\n`;

if (CHECK) {
  const current = fs.existsSync(OUT_PATH) ? fs.readFileSync(OUT_PATH, 'utf8') : '';
  if (current !== output) {
    console.error('docs/moveset-guide.md is out of date. Run: npm run build:moveset-guide');
    process.exit(1);
  }
  console.log(`moveset guide OK (${rows.length} rows, curated ${curatedCount}, default ${defaultCount})`);
} else {
  fs.writeFileSync(OUT_PATH, output, 'utf8');
  console.log(`Wrote docs/moveset-guide.md (${rows.length} rows, curated ${curatedCount}, default ${defaultCount})`);
}
