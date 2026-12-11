// CLI helper to inspect or move monsters between Core (trainable) and Sparring (locked) pools.
// Usage:
//   node rl/pool.mjs list
//   node rl/pool.mjs core <id_or_name> [...]
//   node rl/pool.mjs sparring <id_or_name> [...]
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadReadyRoster, ROSTER_ROLES} from './roster.mjs';

const META_PATH = fileURLToPath(new URL('../simulator/meta-top20.json', import.meta.url));

function formatSummary() {
  const {roster, coreIndices, sparringIndices} = loadReadyRoster();
  const core = coreIndices.map(i => roster[i]);
  const spar = sparringIndices.map(i => roster[i]);
  const sportsCore = core.filter(r => r.limit !== 'ban');
  const nBan = core.filter(r => r.limit === 'ban').length;
  const nL2 = sportsCore.filter(r => r.limit === '限2').length;
  const nL3 = sportsCore.filter(r => r.limit === '限3').length;
  const nFree = sportsCore.filter(r => !r.limit).length;

  console.log(`Total READY: ${roster.length} | Core: ${core.length} (sports ${sportsCore.length}: 限2=${nL2}, 限3=${nL3}, 限外=${nFree}; ban=${nBan}) | Sparring: ${spar.length}`);
  console.log('\n[Core 池 — 自动可训练流派与抗性]');
  for (const r of core) {
    const tag = r.limit ?? '限外';
    const mode = r.trainableBuild ? `trainable(${r.archetypes.join(',')})` : `locked(${r.archetypes[0]})`;
    console.log(`  #${String(r.rank).padStart(2)} ${String(r.id).padStart(5)} ${r.name} [${tag}] -> ${mode}`);
  }
  console.log('\n[Sparring 陪练池 — 自动锁定流派与抗性]');
  for (const r of spar) {
    const tag = r.limit ?? '限外';
    const res = r.fixedResistance ? `${r.fixedResistance.primary}/${r.fixedResistance.secondary}` : 'free';
    console.log(`  #${String(r.rank).padStart(2)} ${String(r.id).padStart(5)} ${r.name} [${tag}] -> locked(${r.archetypes[0]}, 抗:${res})`);
  }
}

function updateLineRole(line, targetRole) {
  const hasSparring = /"role"\s*:\s*"sparring"\s*,\s*/.test(line);
  if (targetRole === ROSTER_ROLES.CORE) {
    return hasSparring ? line.replace(/"role"\s*:\s*"sparring"\s*,\s*/, '') : line;
  }
  if (hasSparring) return line;
  return line.replace(/("batch"\s*:)/, '"role": "sparring", $1');
}

function moveMonsters(targetRole, queries) {
  if (!queries.length) {
    console.error(`Usage: node rl/pool.mjs ${targetRole} <id_or_name> [...]`);
    process.exit(1);
  }
  const raw = fs.readFileSync(META_PATH, 'utf8');
  const meta = JSON.parse(raw);
  const targets = new Map();

  for (const q of queries) {
    const num = Number(q);
    let matches = [];
    if (Number.isInteger(num)) {
      matches = meta.monsters.filter(m => m.id === num);
    } else {
      matches = meta.monsters.filter(m => m.name === q);
      if (!matches.length) matches = meta.monsters.filter(m => m.name.includes(q));
    }
    if (matches.length !== 1) {
      console.error(`Query "${q}" matched ${matches.length} entries: ${matches.map(m => `${m.id}:${m.name}`).join(', ') || 'none'}`);
      process.exit(1);
    }
    targets.set(matches[0].id, matches[0]);
  }

  const lines = raw.split(/\r?\n/);
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const changed = [];
  const nextLines = lines.map(line => {
    const m = line.match(/"id"\s*:\s*(\d+)\s*,/);
    if (!m) return line;
    const id = Number(m[1]);
    if (!targets.has(id)) return line;
    const updated = updateLineRole(line, targetRole);
    if (updated !== line) changed.push(targets.get(id));
    return updated;
  });

  const nextRaw = nextLines.join(eol);
  // Validate JSON before writing
  JSON.parse(nextRaw);
  fs.writeFileSync(META_PATH, nextRaw, 'utf8');

  if (changed.length) {
    console.log(`Moved ${changed.length} monster(s) -> ${targetRole}:`);
    for (const m of changed) console.log(`  - ${m.id} ${m.name}`);
  } else {
    console.log(`No changes needed (all specified monsters already in ${targetRole}).`);
  }
  console.log('');
  formatSummary();
}

const [cmd = 'list', ...rest] = process.argv.slice(2);
if (cmd === 'list' || cmd === 'status') {
  formatSummary();
} else if (cmd === 'core' || cmd === 'sparring') {
  moveMonsters(cmd, rest);
} else {
  console.error('Usage: node rl/pool.mjs [list | core <id/name...> | sparring <id/name...>]');
  process.exit(1);
}
