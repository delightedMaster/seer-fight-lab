import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadData, defaultDataRoot } from './data.mjs';
import { support, experimentalPlan, skillPools } from './engine.mjs';
import { soulOptions } from './souls/catalog.mjs';

const metaPath = fileURLToPath(new URL('./meta-top20.json', import.meta.url));
const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
const data = loadData({ dataRoot: defaultDataRoot() });
const monById = new Map(data.monsters.map(m => [m.ID, m]));
const moveById = new Map(data.moves.map(m => [m.ID, m]));

let readyCount = 0;
let soulReadyCount = 0;
let movesReadyCount = 0;

for (const entry of meta.monsters) {
  const m = monById.get(entry.id);
  if (!m) {
    console.log(`#${String(entry.rank).padStart(2)} [${entry.id}] ${entry.name} -> MISSING FROM DATA`);
    continue;
  }
  const souls = soulOptions(data, entry.id);
  const targetSoul = souls.find(s => s.id === entry.soulId);
  const soulOk = targetSoul && ['complete', 'model'].includes(targetSoul.support);
  if (soulOk) soulReadyCount++;

  const pools = skillPools(m);
  const coreIds = entry.coreMoveIds?.length
    ? entry.coreMoveIds
    : [...new Set([...pools.regular.slice(-6), ...pools.fifth])];

  let strict = 0;
  const missing = [];
  for (const mid of coreIds) {
    const mv = moveById.get(mid);
    if (!mv) continue;
    if (support(mv, data).ok) {
      strict++;
    } else {
      const plan = experimentalPlan(mv, data);
      missing.push(`${mv.Name}(${mv.ID}): ${plan.warnings.join('; ')}`);
    }
  }
  const movesOk = strict === coreIds.length;
  if (movesOk) movesReadyCount++;
  const fullOk = soulOk && movesOk;
  if (fullOk) readyCount++;

  const tag = fullOk ? 'READY' : 'TODO ';
  console.log(
    `[${tag}] #${String(entry.rank).padStart(2)} (B${entry.batch}) [${String(entry.id).padStart(5)}] ${m.DefName.padEnd(10)} | 魂印 ${entry.soulId}: ${targetSoul?.support ?? 'MISSING'} | 核心技能: ${strict}/${coreIds.length}`
  );
  if (!fullOk && process.argv.includes('--verbose')) {
    if (!soulOk) console.log(`    魂印缺口: ${targetSoul?.reason ?? 'not found'}`);
    for (const line of missing) console.log(`    技能缺口: ${line}`);
  }
}

console.log(`\nSummary: ${readyCount}/${meta.monsters.length} READY | Souls: ${soulReadyCount}/${meta.monsters.length} | Core moves: ${movesReadyCount}/${meta.monsters.length}`);
