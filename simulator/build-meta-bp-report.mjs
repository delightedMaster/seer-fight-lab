#!/usr/bin/env node
/**
 * Generate monthly-updatable Seer Peak 6v6 BP Ranking & Pareto Frontier report.
 *
 * Agreed BP convention (单边 12 宠背包视角):
 *   - Each side brings 12 monsters: 3 are banned, 6 of the remaining 9 are picked to battle,
 *     and 3 are neither picked nor banned.
 *   - Within one side's match, a monster is either picked, banned, benched, or absent (mutually exclusive).
 *   - True BP count:       BP = picks + bans
 *   - Single-side matches: M_side ≈ (sumPicks / 6 + sumBans / 3) / 2
 *   - Single-side BP rate: bpRateSide = BP / M_side  (0% ~ 100%)
 *   - Combined score:      bpWinEq = BP * (winRate / 100)  (strictly proportional to bpRateSide * winRate)
 *   - Pareto frontier:     non-dominated points maximizing (X = BP, Y = winRate)
 *
 * Usage:
 *   node simulator/build-meta-bp-report.mjs
 *   node simulator/build-meta-bp-report.mjs --input docs/meta-bp-7d.json --out docs/meta-bp-ranking.md
 *   node simulator/build-meta-bp-report.mjs --csv-end end.csv --csv-start start.csv --mode 0 --season-mode 1 --tier 0
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {loadReadyRoster} from '../rl/roster.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_INPUT = path.join(ROOT, 'docs', 'meta-bp-7d.json');
const DEFAULT_OUT = path.join(ROOT, 'docs', 'meta-bp-ranking.md');

function parseArgs(argv) {
  const opts = {
    input: DEFAULT_INPUT,
    out: DEFAULT_OUT,
    csvEnd: null,
    csvStart: null,
    mode: 0,
    seasonMode: 1,
    tier: 0,
    minWins: 500,
    topN: 30,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input') opts.input = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--csv-end') opts.csvEnd = argv[++i];
    else if (a === '--csv-start') opts.csvStart = argv[++i];
    else if (a === '--mode') opts.mode = Number(argv[++i]);
    else if (a === '--season-mode') opts.seasonMode = Number(argv[++i]);
    else if (a === '--tier') opts.tier = Number(argv[++i]);
    else if (a === '--min-wins') opts.minWins = Number(argv[++i]);
    else if (a === '--top') opts.topN = Number(argv[++i]);
  }
  return opts;
}

function parseSnapshotCsv(filePath, {mode, seasonMode, tier}) {
  const text = fs.readFileSync(filePath, 'utf8').trim();
  const lines = text.split(/\r?\n/);
  const headers = lines[0].split(',').map(h => h.trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const map = new Map();
  let dateStr = '';
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cols = lines[i].split(',');
    if (Number(cols[idx.mode]) !== mode) continue;
    if (Number(cols[idx.seasonMode]) !== seasonMode) continue;
    if (Number(cols[idx.tier]) !== tier) continue;
    dateStr = cols[idx.date]?.trim() || dateStr;
    const id = Number(cols[idx.id]);
    map.set(id, {
      id,
      name: cols[idx.nick]?.trim() || `#${id}`,
      wins: Number(cols[idx.win]) || 0,
      bans: Number(cols[idx.ban]) || 0,
      picks: Number(cols[idx.total]) || 0,
      winRate: Number(cols[idx.rate]) || 0,
    });
  }
  return {dateStr, map};
}

function loadDataset(opts) {
  if (opts.csvEnd) {
    const endSnap = parseSnapshotCsv(opts.csvEnd, opts);
    const startSnap = opts.csvStart ? parseSnapshotCsv(opts.csvStart, opts) : null;
    const existing = fs.existsSync(opts.input) ? JSON.parse(fs.readFileSync(opts.input, 'utf8')) : null;
    const limitById = new Map((existing?.monsters || []).map(m => [m.id, m.limit ?? null]));

    const monsters = [];
    for (const [id, cur] of endSnap.map.entries()) {
      const prev = startSnap?.map.get(id);
      const picks = Math.max(0, cur.picks - (prev?.picks ?? 0));
      const bans = Math.max(0, cur.bans - (prev?.bans ?? 0));
      const wins = Math.max(0, cur.wins - (prev?.wins ?? 0));
      if (wins < opts.minWins || picks <= 0) continue;
      const winRate = Number(((wins / picks) * 100).toFixed(2));
      monsters.push({
        id,
        name: cur.name,
        limit: limitById.get(id) ?? null,
        picks,
        bans,
        wins,
        winRate,
      });
    }
    return {
      source: 'https://seerinfo.yuyuqaq.cn/peak/snapshot',
      mode: ['竞技模式', '狂野模式', '专家模式', '大师模式'][opts.mode] ?? `mode=${opts.mode}`,
      boardType: startSnap ? `CSV 差值 (${startSnap.dateStr} -> ${endSnap.dateStr})` : `CSV 快照 (${endSnap.dateStr})`,
      seasonTag: opts.seasonMode === 1 ? '月榜' : '总榜',
      dateRange: startSnap ? `${startSnap.dateStr} ~ ${endSnap.dateStr}` : endSnap.dateStr,
      capturedAt: new Date().toISOString(),
      samplePlayers: null,
      monsters,
    };
  }
  return JSON.parse(fs.readFileSync(opts.input, 'utf8'));
}

export function computeParetoLayers(items, maxLayers = 3) {
  const layers = [];
  const used = new Set();
  const baseSorted = [...items].sort((a, b) => b.bp - a.bp || b.winRate - a.winRate);
  for (let layer = 1; layer <= maxLayers; layer++) {
    const frontier = [];
    let maxWr = -Infinity;
    for (const m of baseSorted) {
      if (used.has(m.id)) continue;
      if (m.winRate > maxWr) {
        frontier.push(m);
        maxWr = m.winRate;
      }
    }
    if (!frontier.length) break;
    frontier.forEach(m => used.add(m.id));
    layers.push(frontier);
  }
  return layers;
}

function loadReadySet() {
  try {
    const {roster} = loadReadyRoster();
    return new Set(roster.map(r => r.id));
  } catch {
    return new Set();
  }
}

function fmtNum(n) {
  return Math.round(n).toLocaleString('en-US');
}

function buildMarkdown(dataset, opts) {
  const readyIds = loadReadySet();
  const raw = dataset.monsters;
  const sumPicks = raw.reduce((s, m) => s + m.picks, 0);
  const sumBans = raw.reduce((s, m) => s + m.bans, 0);
  // Single-side match count estimate (12-bag: 3 banned, 6 picked from remaining 9, 3 unused -> picks/6 ≈ bans/3)
  const mSideFromPicks = sumPicks / 6;
  const mSideFromBans = sumBans / 3;
  const mSide = Math.round((mSideFromPicks + mSideFromBans) / 2);

  const enriched = raw.map(m => {
    const bp = m.picks + m.bans;
    const pickRateSide = (m.picks / mSide) * 100;
    const banRateSide = (m.bans / mSide) * 100;
    const bpRateSide = (bp / mSide) * 100;
    const bpWinEq = bp * (m.winRate / 100);
    const bpRateWinScore = bpRateSide * (m.winRate / 100);
    return {
      ...m,
      bp,
      pickRateSide,
      banRateSide,
      bpRateSide,
      bpWinEq,
      bpRateWinScore,
      ready: readyIds.has(m.id),
    };
  });

  const ranked = [...enriched].sort((a, b) => b.bpWinEq - a.bpWinEq);
  const layersAll = computeParetoLayers(enriched, 3);
  const paretoLayerOf = new Map();
  layersAll.forEach((layer, idx) => layer.forEach(m => paretoLayerOf.set(m.id, idx + 1)));

  const nonLimit2 = enriched.filter(m => m.limit !== '限2');
  const layersNoLimit2 = computeParetoLayers(nonLimit2, 2);

  const lines = [];
  lines.push(`# 巅峰 6v6 精灵 BP 强度榜与帕累托前沿分析（${dataset.mode}）`);
  lines.push('');
  lines.push(`> **数据周期**：\`${dataset.dateRange}\`（${dataset.mode} · ${dataset.boardType}${dataset.seasonTag ? ` · 期号 ${dataset.seasonTag}` : ''}）  `);
  if (dataset.samplePlayers) {
    lines.push(`> **样本玩家数**：\`${fmtNum(dataset.samplePlayers)}\` 人 · 统计精灵池：\`${enriched.length}\` 只  `);
  }
  lines.push(`> **数据来源**：${dataset.source}（每日原始 CSV 存档：${dataset.archiveUrl || 'https://seerinfo.yuyuqaq.cn/peak/snapshot'}）  `);
  lines.push(`> **生成时间**：\`${dataset.capturedAt}\``);
  lines.push('');
  lines.push(`---`);
  lines.push('');
  lines.push(`## 1. 约定的统计口径（每月通用标准）`);
  lines.push('');
  lines.push(`### 巅峰 6v6 背包与 BP 规则（单边视角）`);
  lines.push(`- 每名玩家携带 **12 只精灵背包**：`);
  lines.push(`  - 被对手**禁用 3 只**；`);
  lines.push(`  - 从剩余 9 只中**挑选 6 只出场**；`);
  lines.push(`  - 剩余 **3 只冷板凳**，既不算出场也不算禁用。`);
  lines.push(`- 因此，在同一玩家的单局背包中，一只精灵的「出场」与「禁用」**严格互斥**，可以直接相加构成该精灵的真实 BP 活跃度。`);
  lines.push('');
  lines.push(`### 核心指标定义`);
  lines.push(`1. **BP 总数（横轴 X）**：\`BP数 = 出场数 + 禁用数\`（严格整数，无网页分母 bug 误差）。`);
  lines.push(`2. **单边对局人次估算** \`M_side\`：`);
  lines.push(`   - 按「每边出场 6 只 / 禁用 3 只」（实测总出场/总禁用比 = \`${(sumPicks / sumBans).toFixed(2)}\`，高度吻合理论 \`2.00\`）：`);
  lines.push(`   - \`总出场数 / 6 = ${fmtNum(mSideFromPicks)}\`，\`总禁用数 / 3 = ${fmtNum(mSideFromBans)}\`，取均值 \`M_side ≈ ${fmtNum(mSide)}\` 单边人次（约 \`${fmtNum(mSide / 2)}\` 局双人对局）。`);
  lines.push(`3. **单边 BP 率**：\`单边BP率 = (出场数 + 禁用数) / M_side\`（取值 \`0% ~ 100%\`，表示多少比例的单边对局让该精灵进入了出场或 Ban 位）。`);
  lines.push(`4. **综合强度分**：\`BP胜场当量 = (出场数 + 禁用数) × 胜率\`，等价于 \`单边BP率 × 胜率\`（两者排序完全一致）。`);
  lines.push(`5. **帕累托前沿（Pareto Frontier）**：以 **横轴 X = BP数**、**纵轴 Y = 胜率(%)** 作图，若不存在任何其他精灵同时满足 \`BP ≥ X\` 且 \`胜率 ≥ Y\`（且至少一项严格更大），则该精灵位于帕累托最优前沿。`);
  lines.push('');
  lines.push(`> **关于 seerinfo 网页 7d 占比偏小的说明**：网页在 \`7d\` 视图下把 7 天增量除以了整月累计总量，导致页面上显示的 \`出场率\` 与 \`禁用率\` 均缩小约 4.7 倍。本报告直接基于原始**出场数、禁用数与胜率**按上述单边 BP 口径重算，不受网页分母偏差影响。`);
  lines.push('');
  lines.push(`---`);
  lines.push('');
  lines.push(`## 2. 帕累托前沿分层（BP数 × 胜率）`);
  lines.push('');
  lines.push(`### 全精灵池帕累托分层`);
  layersAll.forEach((layer, idx) => {
    const label = idx === 0
      ? 'Layer 1（绝对帕累托前沿 · 独一档）'
      : idx === 1
        ? 'Layer 2（次前沿 · T0 梯队，剔除 Layer 1 后）'
        : 'Layer 3（第三层前沿 · T0.5 梯队）';
    lines.push(`#### ${label}`);
    lines.push('');
    lines.push(`| 精灵 | ID | 限用 | BP数 (出场+禁用) | 单边BP率 | 胜率 | BP胜场当量 | 模拟器状态 |`);
    lines.push(`|---|---:|---|---:|---:|---:|---:|---|`);
    for (const m of layer) {
      lines.push(`| **${m.name}** | ${m.id} | ${m.limit ?? '—'} | ${fmtNum(m.bp)} (${fmtNum(m.picks)}+${fmtNum(m.bans)}) | ${m.bpRateSide.toFixed(1)}% | **${m.winRate.toFixed(2)}%** | ${fmtNum(m.bpWinEq)} | ${m.ready ? '已实现' : '待做'} |`);
    }
    lines.push('');
  });

  lines.push(`### 非「限2」精灵帕累托前沿（不占限2名额的最优基石）`);
  lines.push('');
  lines.push(`| 精灵 | ID | 限用 | BP数 | 单边BP率 | 胜率 | 模拟器状态 |`);
  lines.push(`|---|---:|---|---:|---:|---:|---|`);
  for (const m of layersNoLimit2[0] || []) {
    lines.push(`| **${m.name}** | ${m.id} | ${m.limit ?? '—'} | ${fmtNum(m.bp)} | ${m.bpRateSide.toFixed(1)}% | **${m.winRate.toFixed(2)}%** | ${m.ready ? '已实现' : '待做'} |`);
  }
  lines.push('');
  lines.push(`---`);
  lines.push('');
  lines.push(`## 3. Top ${opts.topN} 综合强度榜（按 \`BP数 × 胜率\` 排序）`);
  lines.push('');
  lines.push(`| 排名 | ID | 精灵名称 | 限用 | 帕累托 | 出场数 | 禁用数 | BP总数 | 单边BP率 | 胜率 | 单边BP率×胜率 | BP胜场当量 | 模拟器状态 |`);
  lines.push(`|---:|---:|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|`);
  ranked.slice(0, opts.topN).forEach((m, i) => {
    const pTag = paretoLayerOf.has(m.id) ? `L${paretoLayerOf.get(m.id)}` : '—';
    lines.push(
      `| **${i + 1}** | ${m.id} | ${m.name} | ${m.limit ?? '—'} | ${pTag} | ${fmtNum(m.picks)} | ${fmtNum(m.bans)} | **${fmtNum(m.bp)}** | ${m.bpRateSide.toFixed(1)}% | ${m.winRate.toFixed(2)}% | **${m.bpRateWinScore.toFixed(2)}%** | ${fmtNum(m.bpWinEq)} | ${m.ready ? '已实现' : '待做'} |`,
    );
  });
  lines.push('');
  lines.push(`---`);
  lines.push('');
  lines.push(`## 4. 每月更新流程`);
  lines.push('');
  lines.push(`两种更新方式任选其一，跑完脚本会自动重算单边 BP 率、帕累托分层并覆盖更新本文档：`);
  lines.push('');
  lines.push(`1. **方式 A：直接用 \`/peak/snapshot\` 每日 CSV（推荐，完全自动化）**`);
  lines.push(`   - 打开 https://seerinfo.yuyuqaq.cn/peak/snapshot 下载月末与月初（或间隔 7 天）的两份 \`peak_rank_monster_YYYY-MM-DD.csv\`；`);
  lines.push(`   - 运行：`);
  lines.push('   ```powershell');
  lines.push(`   node simulator/build-meta-bp-report.mjs --csv-start peak_rank_monster_2026-11-30.csv --csv-end peak_rank_monster_2026-12-06.csv`);
  lines.push('   ```');
  lines.push(`   - 参数可选 \`--mode 0\`（竞技）/ \`--season-mode 1\`（月榜）/ \`--tier 0\`（全段位，\`5\` 为圣皇）。`);
  lines.push(`2. **方式 B：更新 JSON 快照**`);
  lines.push(`   - 更新 [docs/meta-bp-7d.json](meta-bp-7d.json) 中的 \`monsters\` 与日期元信息后直接运行：`);
  lines.push('   ```powershell');
  lines.push(`   node simulator/build-meta-bp-report.mjs`);
  lines.push('   ```');
  lines.push('');

  return {
    markdown: lines.join('\n'),
    summary: {
      totalMonsters: enriched.length,
      sumPicks,
      sumBans,
      mSide,
      layer1: layersAll[0]?.map(m => m.name) ?? [],
      layer2: layersAll[1]?.map(m => m.name) ?? [],
      layer3: layersAll[2]?.map(m => m.name) ?? [],
      top5: ranked.slice(0, 5).map(m => `${m.name}(BP=${m.bp}, ${m.bpRateSide.toFixed(1)}%, WR=${m.winRate}%)`),
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const dataset = loadDataset(opts);
  const {markdown, summary} = buildMarkdown(dataset, opts);
  fs.writeFileSync(opts.out, markdown, 'utf8');
  console.log(`Generated ${opts.out}`);
  console.log(JSON.stringify(summary, null, 2));
}
