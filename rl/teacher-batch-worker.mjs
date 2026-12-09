// Lightweight persistent Node.js battle worker for pure teacher / teacher_d1 batch simulations.
// Runs complete battles end-to-end per request with zero observation encoding or per-step IPC barriers.
import readline from 'node:readline';
import {createBattle, stepBattle} from '../simulator/engine.mjs';
import {loadReadyRoster} from './roster.mjs';
import {buildPeakFighterConfig} from './builds.mjs';
import {actionIndexToEngine} from './encoder.mjs';
import {pickTeacherAction, auditRosterMoveLimitations} from './teacher.mjs';

const {data, roster} = loadReadyRoster();
const rosterLimitations = auditRosterMoveLimitations(roster, data);
if (rosterLimitations.length > 0) {
  const sample = rosterLimitations.slice(0, 5).map(r => `${r.monsterId}/${r.moveId}(${r.moveName ?? 'unknown'}): ${r.warnings.join('; ') || r.supportReason}`).join(' | ');
  process.stderr.write(`[teacher-batch-worker] warning: ${rosterLimitations.length} core roster move limitation(s) detected: ${sample}\n`);
}
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const inPlaceClone = (s) => s;

function buildTeamConfigs(indices, specs) {
  return indices.map((idx, k) => {
    const entry = roster[idx];
    const sp = Array.isArray(specs) ? (specs[k] || {}) : (specs || {});
    return buildPeakFighterConfig(entry, entry.monster, sp);
  });
}

function countAlive(team) {
  let c = 0;
  for (const f of team) if (f.hp > 0) c++;
  return c;
}

function runOneBattle(req) {
  const {
    id,
    teamA,
    teamB,
    buildA = null,
    buildB = null,
    seed = 1,
    bot0 = 'teacher_d1',
    bot1 = 'teacher_d1',
    maxSteps = 140,
    skipLimitations = true,
  } = req;

  let st = createBattle({
    seed,
    mode: 'experimental',
    skipLimitations: skipLimitations !== false,
    teams: [
      buildTeamConfigs(teamA, buildA),
      buildTeamConfigs(teamB, buildB),
    ],
  }, data);
  const moveLimitations = skipLimitations === false
    ? (st.limitations || []).filter(l => l.moveId != null)
    : null;

  const depth2_0 = bot0 === 'teacher';
  const depth2_1 = bot1 === 'teacher';
  let steps = 0;

  while (!st.result && steps < maxSteps) {
    const a0 = pickTeacherAction(st, 0, data, moveById, {depth2: depth2_0});
    const a1 = pickTeacherAction(st, 1, data, moveById, {depth2: depth2_1});
    const eng0 = actionIndexToEngine(st, 0, a0);
    const eng1 = actionIndexToEngine(st, 1, a1);
    st = stepBattle(st, [eng0, eng1], data, inPlaceClone, {silent: true});
    steps++;
  }

  const outcome = st.result ?? 'draw';
  return {
    id,
    outcome,
    steps,
    rounds: st.round ?? steps,
    aliveA: countAlive(st.teams[0]),
    aliveB: countAlive(st.teams[1]),
    ...(moveLimitations ? {moveLimitations} : {}),
  };
}

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch (err) {
    process.stdout.write(JSON.stringify({ok: false, error: String(err)}) + '\n');
    return;
  }
  try {
    if (req.cmd === 'info') {
      process.stdout.write(JSON.stringify({
        ok: true,
        roster: roster.map((r, i) => ({
          idx: i,
          id: r.id,
          name: r.name,
          limit: r.limit ?? null,
          archetypes: r.archetypes,
        })),
        roster_limitations: rosterLimitations,
      }) + '\n');
      return;
    }
    if (req.cmd === 'run_batch') {
      const results = req.jobs.map(runOneBattle);
      process.stdout.write(JSON.stringify({ok: true, results}) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify({ok: true, result: runOneBattle(req)}) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({ok: false, id: req.id, error: String(err?.stack || err)}) + '\n');
  }
});
