/**
 * Dynamic Static Integrity Auditor for Seer Fight Lab (`simulator/`).
 *
 * Automatically walks all `simulator/**\/*.mjs` files (excluding `tests/` and `_scratch*`),
 * so newly added spirit batches (Batch 15, 16, ...) are audited with zero configuration changes.
 *
 * Run standalone: `npm run audit:static`
 * Imported by unit tests: `simulator/tests/meta/engine-static-invariants.test.mjs`
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIM_ROOT = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = path.resolve(SIM_ROOT, '..');
const RL_ROOT = path.join(REPO_ROOT, 'rl');

/**
 * Documented allowlist for intentional external/optional metadata underscore fields
 * that may be written outside `simulator/` (e.g., `rl/translate.mjs`) or reserved as
 * optional override flags on `DamageMeta` / test hooks.
 * Adding new bare `_xxx` fields without BOTH reader & writer will fail the audit.
 */
export const BARE_FIELD_ALLOWLIST = new Set([
  '_serverAuth',                // Written in rl/translate.mjs & engine.mjs replay helpers
  '_compacted',                 // Written as object literal in strategy.mjs
  '_cat',                       // Written as object literal in engine.mjs & meta-ops-b10b.mjs
  '_skipTickRound',             // Written as object literal in statuses.mjs
  '_pinkAmped',                 // Passed as object literal in ops.mjs & spec-op-handlers.mjs
  '_shenhunRecoil',             // Passed as object literal in spirits/13311-shengguang-sp.mjs
  '_xinghuangFuryBypass',       // Optional DamageMeta bypass flag in engine.mjs
  '_zhoubianApplied',           // Optional DamageMeta dedupe flag in engine.mjs
  '_activeIgnoreStatusResist',  // Optional status-resist bypass hook on source fighter
  '_targetedActiveRound',       // Explicit round marker hook for bench支援 (meta-batch3b.mjs)
  '_expelledSwitchIn',          // Switch-in provenance marker (xuanwu expel vs voluntary)
]);

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1 ');
}

function walkMjs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === 'node_modules') continue;
      walkMjs(full, out);
    } else if (entry.name.endsWith('.mjs') && !entry.name.startsWith('_scratch') && entry.name !== 'audit-static.mjs') {
      out.push(full);
    }
  }
  return out;
}

/**
 * Run all zero-external-data static integrity checks on `simulator/`.
 * @returns {{
 *   fileCount: number,
 *   specOpCount: number,
 *   deadSpecOps: Array<{op: string, producers: string[]}>,
 *   orphanedBareFields: Array<{field: string, kind: 'write-only' | 'read-only', files: string[]}>,
 *   tsAliasViolations: Array<{file: string, line: number, text: string}>,
 *   metaRosterIssues: string[],
 *   ok: boolean,
 * }}
 */
export function runStaticAudit() {
  const simFiles = walkMjs(SIM_ROOT);
  const rlFiles = walkMjs(RL_ROOT);
  const simContents = new Map(
    simFiles.map(f => [path.relative(SIM_ROOT, f).replace(/\\/g, '/'), stripComments(fs.readFileSync(f, 'utf8'))]),
  );
  const rlContents = new Map(
    rlFiles.map(f => ['rl/' + path.relative(RL_ROOT, f).replace(/\\/g, '/'), stripComments(fs.readFileSync(f, 'utf8'))]),
  );
  const allContents = new Map([...simContents, ...rlContents]);

  // 1. spec.op producer vs consumer audit
  const specOpProducers = new Map();
  for (const [rel, src] of simContents) {
    const specBlockRe = /spec\s*:\s*\{[^{}]*?\bop\s*:\s*['"]([A-Za-z0-9_:-]+)['"]/gs;
    for (const m of src.matchAll(specBlockRe)) {
      if (!specOpProducers.has(m[1])) specOpProducers.set(m[1], new Set());
      specOpProducers.get(m[1]).add(rel);
    }
    const pushRe = /(?:addTurnEffect|addRoundEffect|addTimedEffect|grantTurn|grantRound|effects\.push)\([\s\S]{0,220}?\bop\s*:\s*['"]([A-Za-z0-9_:-]+)['"]/g;
    for (const m of src.matchAll(pushRe)) {
      if (!specOpProducers.has(m[1])) specOpProducers.set(m[1], new Set());
      specOpProducers.get(m[1]).add(rel);
    }
  }

  const deadSpecOps = [];
  for (const [op, prodFiles] of [...specOpProducers.entries()].sort()) {
    const esc = op.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const consumerPatterns = [
      new RegExp(`\\b(?:spec\\??\\.op|op|hook)\\s*[!=]==?\\s*['"]${esc}['"]`),
      new RegExp(`case\\s+['"]${esc}['"]\\s*:`),
      new RegExp(`['"]${esc}['"]\\s*:\\s*(?:\\(|async|function|[A-Za-z_])`),
      new RegExp(`(?:new Set|includes|has|activeAuras|foeActingAuras|hasSkillAura|hasAura|findEffectByOp|countEffectsByOp)\\([^)]*['"]${esc}['"]`),
      new RegExp(`^\\s*${esc}\\s*:`, 'm'),
    ];
    let consumed = false;
    for (const src of allContents.values()) {
      if (consumerPatterns.some(re => re.test(src))) {
        consumed = true;
        break;
      }
    }
    if (!consumed) {
      deadSpecOps.push({ op, producers: [...prodFiles] });
    }
  }

  // 2. Bare underscore field write/read balance audit
  const bareWrites = new Map();
  const bareReads = new Map();
  for (const [rel, src] of allContents) {
    // Dot assignment: obj._foo = ...
    for (const m of src.matchAll(/\.\s*(_[A-Za-z][A-Za-z0-9_]*)\s*(?:=(?!=)|\+=|-=|\+\+|--|\|\|=|\?\?=)/g)) {
      if (!bareWrites.has(m[1])) bareWrites.set(m[1], new Set());
      bareWrites.get(m[1]).add(rel);
    }
    // Object literal key: { _foo: ... }
    for (const m of src.matchAll(/(?:[{,]\s*)(_[A-Za-z][A-Za-z0-9_]*)\s*:/g)) {
      if (!bareWrites.has(m[1])) bareWrites.set(m[1], new Set());
      bareWrites.get(m[1]).add(rel);
    }
    // Dot read: obj._foo (not followed by assignment)
    for (const m of src.matchAll(/\.\s*(_[A-Za-z][A-Za-z0-9_]*)\b(?!\s*(?:=(?!=)|\+=|-=|\|\|=|\?\?=))/g)) {
      if (!bareReads.has(m[1])) bareReads.set(m[1], new Set());
      bareReads.get(m[1]).add(rel);
    }
  }

  const orphanedBareFields = [];
  const simBareFields = new Set();
  for (const [rel, src] of simContents) {
    for (const m of src.matchAll(/\.\s*(_[A-Za-z][A-Za-z0-9_]*)\b/g)) {
      simBareFields.add(m[1]);
    }
  }
  for (const field of [...simBareFields].sort()) {
    if (BARE_FIELD_ALLOWLIST.has(field)) continue;
    const w = bareWrites.get(field)?.size || 0;
    const r = bareReads.get(field)?.size || 0;
    if (w > 0 && r === 0) {
      orphanedBareFields.push({ field, kind: 'write-only', files: [...bareWrites.get(field)] });
    } else if (r > 0 && w === 0) {
      orphanedBareFields.push({ field, kind: 'read-only', files: [...bareReads.get(field)] });
    }
  }

  // 3. Guard against re-introducing `fighter.ts = fighter.traitState` alias bug
  const tsAliasViolations = [];
  for (const [rel, src] of simContents) {
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (/\b[A-Za-z_$][\w$]*\.ts\s*=(?!=)/.test(line) && !line.trim().startsWith('//')) {
        tsAliasViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 4. Direct spirit-plugin import barrier (no core module or sibling plugin may import individual simulator/spirits/<id>-*.mjs)
  const directSpiritImportViolations = [];
  for (const [rel, src] of simContents) {
    if (rel === 'spirits/index.mjs') continue;
    const isSpiritPlugin = rel.startsWith('spirits/');
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const specMatch = line.match(/(?:import|export)\s+(?:[\s\S]*?\bfrom\s+)?['"]([^'"]+)['"]/);
      if (!specMatch) continue;
      const spec = specMatch[1];
      const importsIndividualSpirit = /(?:^|\/)spirits\/(?!index\.mjs(?:\?|$))[^'"]+\.mjs/.test(spec);
      const importsSiblingSpirit = isSpiritPlugin && /^\.\/(?!index\.mjs(?:\?|$))\d+-[^'"]+\.mjs/.test(spec);
      if (importsIndividualSpirit || importsSiblingSpirit) {
        directSpiritImportViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 5. Raw stat-stage element write barrier (all stage mutations must flow through kernel/stage-pipeline.mjs)
  const rawStageWriteViolations = [];
  const rawStageWriteRe = /\.stages\s*(?:\[[^\]]+\]|\.(?:atk|def|spAtk|spDef|spd|accuracy))\s*(?:=(?!=)|\+=|-=|\+\+|--)/;
  for (const [rel, src] of simContents) {
    if (rel === 'kernel/stage-pipeline.mjs') continue;
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (rawStageWriteRe.test(line)) {
        rawStageWriteViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 5b. Raw fighter .type write barrier (all elemental type mutations must flow through kernel/type-pipeline.mjs)
  const rawTypeWriteViolations = [];
  const rawTypeWriteRe = /\b(?:fighter|target|self|foe|opp|actor|defender|victim|mate|member|ally|f|pf|sf|lf|c\.self|c\.target|ctx\.self|ctx\.target)\.type\s*=(?!=)/;
  for (const [rel, src] of simContents) {
    if (rel === 'kernel/type-pipeline.mjs') continue;
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (rawTypeWriteRe.test(line)) {
        rawTypeWriteViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 7a. Raw .statuses = [] / .statuses.length = 0 write barrier (must route through statuses.mjs clearStatuses/resetStatuses/ensureStatuses)
  const rawStatusClearViolations = [];
  const rawStatusClearRe = /\.statuses\s*=\s*\[\s*\]|\.statuses\.length\s*=\s*0\b/;
  for (const [rel, src] of simContents) {
    if (rel === 'statuses.mjs') continue;
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (rawStatusClearRe.test(line)) {
        rawStatusClearViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 7b. Raw .shield = 0 write barrier (must route through effects/ops.mjs breakShield/resetShield)
  const rawShieldClearViolations = [];
  const rawShieldClearRe = /\.shield\s*=\s*0\b(?!\s*,)/;
  for (const [rel, src] of simContents) {
    if (rel === 'effects/ops.mjs') continue;
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (rawShieldClearRe.test(line)) {
        rawShieldClearViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 7c. applyOutgoingAmp boolean 3rd-arg barrier (must pass options object { extra: true })
  const ampBoolArgViolations = [];
  const ampBoolArgRe = /\bapplyOutgoingAmp\s*\([^)]*,\s*(?:true|false)\s*\)/;
  for (const [rel, src] of simContents) {
    const lines = src.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (ampBoolArgRe.test(line)) {
        ampBoolArgViolations.push({ file: rel, line: idx + 1, text: line.trim() });
      }
    }
  }

  // 7d. Skill-gated spec.op missing gate:'skill' barrier (prevents dead auras like meta-batch12a SE#2093/1096)
  const missingSkillGateViolations = [];
  const SKILL_GATE_REQUIRED_OPS = ['binglingDrainBlock', 'xinghuangTurnSkill', 'haoYuEatMoon', 'drainFracBenchHeal'];
  const skillGateReqRe = new RegExp(`\\bgrantTurn(?:Effect|Safe)?\\s*\\([\\s\\S]{0,220}?\\bop\\s*:\\s*['"](?:${SKILL_GATE_REQUIRED_OPS.join('|')})['"]`, 'g');
  for (const [rel, src] of simContents) {
    for (const m of src.matchAll(skillGateReqRe)) {
      if (!/\bgate\s*:\s*['"]skill['"]/.test(m[0])) {
        const line = src.slice(0, m.index).split(/\r?\n/).length;
        missingSkillGateViolations.push({ file: rel, line, text: m[0].replace(/\s+/g, ' ').slice(0, 120) });
      }
    }
  }

  // 7e. Cross-spirit monsterId === hardcode ratchet in engine.mjs & effects/*.mjs (only allowed to shrink, never grow)
  const MONSTER_ID_RATCHET = Object.freeze({
    'engine.mjs': 20,
    'effects/meta-batch1.mjs': 1,
    'effects/meta-batch10b.mjs': 6,
    'effects/meta-batch1b.mjs': 1,
    'effects/meta-batch3b.mjs': 5,
    'effects/meta-batch4b.mjs': 3,
    'effects/meta-batch7a.mjs': 1,
    'effects/ops.mjs': 1,
    'effects/registry.mjs': 5,
    'effects/spec-op-handlers.mjs': 1,
  });
  const monsterIdHardcodeViolations = [];
  const monsterIdRe = /\.monsterId\s*[!=]==?\s*\d+/g;
  for (const [rel, src] of simContents) {
    if (rel !== 'engine.mjs' && !rel.startsWith('effects/')) continue;
    const count = (src.match(monsterIdRe) || []).length;
    const ceiling = MONSTER_ID_RATCHET[rel] ?? 0;
    if (count > ceiling) {
      monsterIdHardcodeViolations.push({ file: rel, count, ceiling });
    }
  }

  // 6. meta-top20.json structural integrity (dynamically scales to any number of spirits)
  const metaRosterIssues = [];
  const metaPath = path.join(SIM_ROOT, 'meta-top20.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const seenIds = new Set();
  const seenRanks = new Set();
  if (!Array.isArray(meta.monsters) || meta.monsters.length === 0) {
    metaRosterIssues.push('meta-top20.json: monsters array is empty');
  } else {
    for (const entry of meta.monsters) {
      if (!Number.isInteger(entry.id) || entry.id <= 0) {
        metaRosterIssues.push(`meta-top20.json: invalid monster id ${entry.id}`);
      } else if (seenIds.has(entry.id)) {
        metaRosterIssues.push(`meta-top20.json: duplicate monster id ${entry.id}`);
      }
      seenIds.add(entry.id);

      if (!Number.isInteger(entry.rank) || entry.rank <= 0) {
        metaRosterIssues.push(`meta-top20.json: [${entry.id}] invalid rank ${entry.rank}`);
      } else if (seenRanks.has(entry.rank)) {
        metaRosterIssues.push(`meta-top20.json: [${entry.id}] duplicate rank ${entry.rank}`);
      }
      seenRanks.add(entry.rank);

      if (typeof entry.soulId !== 'string' || !/^effectIcon:\d+$/.test(entry.soulId)) {
        metaRosterIssues.push(`meta-top20.json: [${entry.id}] invalid soulId '${entry.soulId}'`);
      }
      if (!Array.isArray(entry.coreMoveIds) || entry.coreMoveIds.length === 0) {
        metaRosterIssues.push(`meta-top20.json: [${entry.id}] missing coreMoveIds`);
      }
      if (!Number.isInteger(entry.batch) || entry.batch <= 0) {
        metaRosterIssues.push(`meta-top20.json: [${entry.id}] invalid batch ${entry.batch}`);
      }
    }
  }

  const ok =
    deadSpecOps.length === 0 &&
    orphanedBareFields.length === 0 &&
    tsAliasViolations.length === 0 &&
    directSpiritImportViolations.length === 0 &&
    rawStageWriteViolations.length === 0 &&
    rawTypeWriteViolations.length === 0 &&
    rawStatusClearViolations.length === 0 &&
    rawShieldClearViolations.length === 0 &&
    ampBoolArgViolations.length === 0 &&
    missingSkillGateViolations.length === 0 &&
    monsterIdHardcodeViolations.length === 0 &&
    metaRosterIssues.length === 0;

  return {
    fileCount: simFiles.length,
    rosterCount: meta.monsters?.length || 0,
    specOpCount: specOpProducers.size,
    deadSpecOps,
    orphanedBareFields,
    tsAliasViolations,
    directSpiritImportViolations,
    rawStageWriteViolations,
    rawTypeWriteViolations,
    rawStatusClearViolations,
    rawShieldClearViolations,
    ampBoolArgViolations,
    missingSkillGateViolations,
    monsterIdHardcodeViolations,
    metaRosterIssues,
    ok,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = runStaticAudit();
  console.log(
    `[audit:static] Scanned ${report.fileCount} simulator files | ${report.rosterCount} meta spirits | ${report.specOpCount} spec.ops`,
  );
  if (report.deadSpecOps.length) {
    console.error(`  FAIL dead spec.ops (${report.deadSpecOps.length}):`);
    for (const d of report.deadSpecOps) console.error(`    - ${d.op} (produced in ${d.producers.join(', ')})`);
  }
  if (report.orphanedBareFields.length) {
    console.error(`  FAIL orphaned ._xxx fields (${report.orphanedBareFields.length}):`);
    for (const f of report.orphanedBareFields) console.error(`    - ${f.field} [${f.kind}] in ${f.files.join(', ')}`);
  }
  if (report.tsAliasViolations.length) {
    console.error(`  FAIL fighter.ts alias violations (${report.tsAliasViolations.length}):`);
    for (const v of report.tsAliasViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.directSpiritImportViolations.length) {
    console.error(`  FAIL direct spirit-plugin import violations (${report.directSpiritImportViolations.length}):`);
    for (const v of report.directSpiritImportViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.rawStageWriteViolations.length) {
    console.error(`  FAIL raw .stages element write violations (${report.rawStageWriteViolations.length}):`);
    for (const v of report.rawStageWriteViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.rawTypeWriteViolations.length) {
    console.error(`  FAIL raw fighter .type write violations (${report.rawTypeWriteViolations.length}):`);
    for (const v of report.rawTypeWriteViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.rawStatusClearViolations.length) {
    console.error(`  FAIL raw .statuses = [] write violations (${report.rawStatusClearViolations.length}):`);
    for (const v of report.rawStatusClearViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.rawShieldClearViolations.length) {
    console.error(`  FAIL raw .shield = 0 write violations (${report.rawShieldClearViolations.length}):`);
    for (const v of report.rawShieldClearViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.ampBoolArgViolations.length) {
    console.error(`  FAIL applyOutgoingAmp boolean 3rd-arg violations (${report.ampBoolArgViolations.length}):`);
    for (const v of report.ampBoolArgViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.missingSkillGateViolations.length) {
    console.error(`  FAIL skill-gated aura missing gate:'skill' violations (${report.missingSkillGateViolations.length}):`);
    for (const v of report.missingSkillGateViolations) console.error(`    - ${v.file}:${v.line}: ${v.text}`);
  }
  if (report.monsterIdHardcodeViolations.length) {
    console.error(`  FAIL monsterId hardcode ratchet exceeded (${report.monsterIdHardcodeViolations.length}):`);
    for (const v of report.monsterIdHardcodeViolations) console.error(`    - ${v.file}: ${v.count} > ceiling ${v.ceiling}`);
  }
  if (report.metaRosterIssues.length) {
    console.error(`  FAIL meta-top20.json issues (${report.metaRosterIssues.length}):`);
    for (const i of report.metaRosterIssues) console.error(`    - ${i}`);
  }
  if (report.ok) {
    console.log('[audit:static] ALL CHECKS PASSED (0 dead spec.ops, 0 orphaned bare fields, 0 .ts alias leaks, 0 direct spirit imports, 0 raw stage/type/status/shield writes, 0 amp bool args, 0 missing skill gates, 0 monsterId ratchet regressions, 0 roster errors)');
  } else {
    process.exitCode = 1;
  }
}
