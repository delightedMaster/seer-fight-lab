#!/usr/bin/env node
/**
 * Live-Capture Parity Audit Gate (`npm run audit:live`).
 *
 * Replays real Seer battle captures (`battle_*.json` from `seer-fight-record/captures`
 * or `SEER_CAPTURES_DIR`) through the simulator's observed replay engine and verifies:
 *   1. Zero runtime crashes / state invariant violations across ALL captured turns.
 *   2. Priority-determined turn-order parity (`orderPrio`, independent of enemy speed EVs).
 *   3. Full turn-order parity (`orderAll`, informational including speed ties/EV differences).
 *   4. Stage / stat-boost parity (`stages`, via pre-sync `replayObservedTurn` without `endSnapshots`).
 *   5. Type-shift parity (`type`, e.g. Divine/type-change souls & switch-out reversion).
 *
 * Baseline regression gate (`docs/live-parity-baseline.json`):
 *   - Improvements (previously mismatched turns now matching live) are reported as FIXED.
 *   - Regressions (previously matching turns in baseline battles that now diverge) FAIL the gate.
 *   - Newly added captures (not yet in baseline) are audited for crashes and reported cleanly
 *     until absorbed via `--update-baseline`.
 *
 * Usage:
 *   node simulator/audit-live.mjs [--dir <path>] [--spirit <id>] [--verbose] [--update-baseline] [--no-baseline]
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {cloneBattleState, previewTurnOrder, replayObservedTurn} from './engine.mjs';
import {createTranslatorContext, translateBattleReplay} from '../rl/translate.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, 'docs', 'live-parity-baseline.json');

// Compare the 5 authoritative battle stats (atk/def/spAtk/spDef/spd);
// live snapshots omit or zero-fill accuracy in most server packets.
const STAGE_KEYS = ['atk', 'def', 'spAtk', 'spDef', 'spd'];

function ensureProbeMoveUsable(fighter, moveId) {
  if (!fighter || !moveId) return;
  fighter.moves ??= [];
  const existing = fighter.moves.find(m => Number(m.id) === Number(moveId));
  if (existing) {
    if ((existing.pp ?? 0) <= 0) existing.pp = 1;
    if (existing.locked) existing.locked = false;
  } else {
    fighter.moves.push({id: Number(moveId), pp: 5, maxPp: 5, fifth: false});
  }
}

function parseArgs(argv) {
  const opts = {
    dir: null,
    spirit: null,
    verbose: false,
    updateBaseline: false,
    useBaseline: true,
    baselinePath: DEFAULT_BASELINE_PATH,
    limit: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (a === '--spirit' && argv[i + 1]) opts.spirit = Number(argv[++i]);
    else if (a === '--verbose' || a === '-v') opts.verbose = true;
    else if (a === '--update-baseline') opts.updateBaseline = true;
    else if (a === '--no-baseline') opts.useBaseline = false;
    else if (a === '--baseline' && argv[i + 1]) opts.baselinePath = path.resolve(argv[++i]);
    else if (a === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]) || 0;
  }
  return opts;
}

function resolveCapturesRoot(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  if (process.env.SEER_CAPTURES_DIR) return path.resolve(process.env.SEER_CAPTURES_DIR);
  const sibling = path.resolve(REPO_ROOT, '..', 'seer-fight-record', 'captures');
  if (fs.existsSync(sibling)) return sibling;
  const fallback = path.join(REPO_ROOT, 'rl', 'live_battles');
  return fs.existsSync(fallback) ? fallback : null;
}

function collectBattleFiles(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) return [];
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return [targetPath];
  const out = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/^battle_.*\.json$/i.test(entry.name)) out.push(full);
    }
  }
  walk(targetPath);
  out.sort();
  return out;
}

function normalizeStages(st) {
  const out = {};
  for (const k of STAGE_KEYS) out[k] = Number(st?.[k] ?? 0);
  return out;
}

function stagesEqual(a, b) {
  for (const k of STAGE_KEYS) {
    if (Number(a?.[k] ?? 0) !== Number(b?.[k] ?? 0)) return false;
  }
  return true;
}

function fmtStages(st) {
  const parts = [];
  for (const k of STAGE_KEYS) {
    const v = Number(st?.[k] ?? 0);
    if (v) parts.push(`${k}${v > 0 ? '+' : ''}${v}`);
  }
  return parts.length ? parts.join(',') : '0';
}

function assertReplayInvariants(sim) {
  if (!sim?.teams) return 'missing teams';
  for (let s = 0; s < 2; s++) {
    const actIdx = sim.active?.[s] ?? 0;
    if (sim.fighters?.[s] !== sim.teams[s]?.[actIdx]) {
      return `side ${s} fighters/teams active ref mismatch`;
    }
    for (let i = 0; i < sim.teams[s].length; i++) {
      const f = sim.teams[s][i];
      if (!f) continue;
      if (!Number.isFinite(f.hp) || !Number.isFinite(f.maxHp) || f.maxHp <= 0) {
        return `side ${s}[${i}](${f.monsterId}) non-finite hp=${f.hp}/${f.maxHp}`;
      }
      if ('ts' in f) return `side ${s}[${i}](${f.monsterId}) forbidden .ts alias`;
    }
  }
  return null;
}

function runLiveAudit(opts) {
  const root = resolveCapturesRoot(opts.dir);
  if (!root) {
    return {skipped: true, reason: 'No captures directory found (set SEER_CAPTURES_DIR or clone seer-fight-record alongside repo)'};
  }
  let files = collectBattleFiles(root);
  if (opts.limit > 0) files = files.slice(0, opts.limit);

  const ctx = createTranslatorContext();
  const readyIds = new Set(ctx.roster.map(r => r.id));

  const totals = {
    filesScanned: files.length,
    validBattles: 0,
    turns: 0,
    crashes: 0,
    invariantErrors: 0,
    orderPrioChecked: 0,
    orderPrioMatch: 0,
    orderAllChecked: 0,
    orderAllMatch: 0,
    stagesChecked: 0,
    stagesMatch: 0,
    typeChecked: 0,
    typeMatch: 0,
  };

  const battleKeys = [];
  const coveredReady = new Set();
  const mismatches = new Map(); // key -> detail object (gated metrics: orderPrio, type, stages)
  const crashes = [];
  const spiritStats = new Map(); // monsterId -> {name, prioChecked, prioMiss, stagesChecked, stagesMiss, typeChecked, typeMiss}

  const bumpSpirit = (id, name, field) => {
    if (!id) return;
    let rec = spiritStats.get(id);
    if (!rec) {
      rec = {id, name: name || String(id), prioChecked: 0, prioMiss: 0, stagesChecked: 0, stagesMiss: 0, typeChecked: 0, typeMiss: 0};
      spiritStats.set(id, rec);
    }
    rec[field] += 1;
  };

  for (const file of files) {
    const relKey = path.relative(root, file).replace(/\\/g, '/');
    let battle;
    try {
      battle = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const turns = Array.isArray(battle?.turns) ? battle.turns : [];
    if (!turns.length) continue;

    if (opts.spirit != null) {
      const petIds = [
        ...(battle?.players?.player?.pets || []),
        ...(battle?.players?.enemy?.pets || []),
      ].map(p => Number(p.pet_id ?? 0));
      if (!petIds.includes(opts.spirit)) continue;
    }

    totals.validBattles++;
    battleKeys.push(relKey);

    for (const side of ['player', 'enemy']) {
      for (const p of battle?.players?.[side]?.pets || []) {
        const id = Number(p.pet_id ?? 0);
        if (readyIds.has(id)) coveredReady.add(id);
      }
    }

    try {
      translateBattleReplay(battle, ctx, {
        side: 'player',
        obsMode: 'live',
        skipEncode: true,
        onTurnAudit({turnRec, replaySim, obsInput}) {
          totals.turns++;
          const turnNo = Number(turnRec.turn ?? 0);
          const invErr = assertReplayInvariants(replaySim);
          if (invErr) {
            totals.invariantErrors++;
            crashes.push({key: `${relKey}#T${turnNo}:inv`, detail: invErr});
          }

          const f0 = replaySim.fighters?.[0];
          const f1 = replaySim.fighters?.[1];
          const bothReady = Boolean(f0 && f1 && readyIds.has(f0.monsterId) && readyIds.has(f1.monsterId));
          const focusMatch = opts.spirit == null || f0?.monsterId === opts.spirit || f1?.monsterId === opts.spirit;

          // 1) Turn-order & priority parity on clean 2-skill turns (no switch / item)
          const acts = (turnRec.actions || []).filter(
            a => a.action_type === 'skill' || a.action_type === 'switch' || a.action_type === 'item',
          );
          const skills = acts.filter(a => a.action_type === 'skill' && Number(a.skill_id) > 0);
          const hasSwitchOrItem = acts.some(a => a.action_type !== 'skill');
          if (bothReady && focusMatch && !hasSwitchOrItem && skills.length === 2 && skills[0].side !== skills[1].side) {
            const actualFirst = skills[0].side === 'enemy' ? 1 : 0;
            const move0 = Number(skills.find(a => a.side === 'player')?.skill_id ?? 0);
            const move1 = Number(skills.find(a => a.side === 'enemy')?.skill_id ?? 0);
            if (move0 > 0 && move1 > 0) {
              try {
                const orderProbe = cloneBattleState(replaySim);
                ensureProbeMoveUsable(orderProbe.fighters[0], move0);
                ensureProbeMoveUsable(orderProbe.fighters[1], move1);
                const pred = previewTurnOrder(orderProbe, [move0, move1], ctx.data);
                if (pred && pred.first != null && !pred.speedTie) {
                  totals.orderAllChecked++;
                  if (pred.first === actualFirst) totals.orderAllMatch++;

                  const p0 = pred.priorities?.[0];
                  const p1 = pred.priorities?.[1];
                  if (p0 != null && p1 != null && p0 !== p1) {
                    totals.orderPrioChecked++;
                    bumpSpirit(f0.monsterId, f0.name, 'prioChecked');
                    bumpSpirit(f1.monsterId, f1.name, 'prioChecked');
                    if (pred.first === actualFirst) {
                      totals.orderPrioMatch++;
                    } else {
                      bumpSpirit(f0.monsterId, f0.name, 'prioMiss');
                      bumpSpirit(f1.monsterId, f1.name, 'prioMiss');
                      const key = `${relKey}#T${turnNo}:orderPrio`;
                      mismatches.set(key, {
                        key,
                        metric: 'orderPrio',
                        file: relKey,
                        turn: turnNo,
                        matchup: `${f0.monsterId}:${f0.name} vs ${f1.monsterId}:${f1.name}`,
                        expected: actualFirst === 0 ? `P(${move0}) first` : `E(${move1}) first`,
                        got: `${pred.first === 0 ? 'P' : 'E'} first (prio ${p0} vs ${p1})`,
                      });
                    }
                  }
                }
              } catch (err) {
                const msg = err?.message || String(err);
                if (!/技能未携带|PP 不足|无法使用/.test(msg)) {
                  totals.crashes++;
                  crashes.push({key: `${relKey}#T${turnNo}:previewOrder`, detail: msg});
                }
              }
            }
          }

          // 2) Stage & Type-shift parity via cloned replayObservedTurn WITHOUT endSnapshots overwrite
          if (bothReady && focusMatch && obsInput?.endSnapshots) {
            const probe = cloneBattleState(replaySim);
            const probeInput = {
              round: obsInput.round,
              switches: obsInput.switches,
              skills: obsInput.skills,
              postSkillSwitches: obsInput.postSkillSwitches,
              itemSides: obsInput.itemSides,
              endSnapshots: null,
              // Keep read-only evidence for probabilistic aura reconciliation without
              // allowing the probe to overwrite its simulated stages/HP from snapshots.
              evidenceEndSnapshots: obsInput.endSnapshots,
              lockedBenchSlots: obsInput.lockedBenchSlots,
            };
            try {
              replayObservedTurn(probe, probeInput, ctx.data);
            } catch (err) {
              totals.crashes++;
              crashes.push({key: `${relKey}#T${turnNo}:probeReplay`, detail: err?.message || String(err)});
              return;
            }
            for (let s = 0; s < 2; s++) {
              const pf = probe.fighters?.[s];
              const snap = obsInput.endSnapshots?.[s];
              if (!pf || !snap || !readyIds.has(pf.monsterId)) continue;
              if (opts.spirit != null && pf.monsterId !== opts.spirit) continue;
              // Only compare surviving active fighter whose ID matches the authoritative snapshot
              const snapPetId = Number(turnRec.state?.[s === 0 ? 'player' : 'enemy']?.pet_id ?? turnRec.hp?.[s === 0 ? 'player' : 'enemy']?.pet_id ?? 0);
              if (snap.hp <= 0 || pf.hp <= 0 || (snapPetId && snapPetId !== pf.monsterId)) continue;

              // Stage parity
              if (snap.stages) {
                totals.stagesChecked++;
                bumpSpirit(pf.monsterId, pf.name, 'stagesChecked');
                if (stagesEqual(pf.stages, snap.stages)) {
                  totals.stagesMatch++;
                } else {
                  bumpSpirit(pf.monsterId, pf.name, 'stagesMiss');
                  const key = `${relKey}#T${turnNo}:S${s}:stages`;
                  mismatches.set(key, {
                    key,
                    metric: 'stages',
                    file: relKey,
                    turn: turnNo,
                    matchup: `${pf.monsterId}:${pf.name} (side ${s})`,
                    expected: fmtStages(normalizeStages(snap.stages)),
                    got: fmtStages(normalizeStages(pf.stages)),
                  });
                }
              }

              // Type-shift parity
              if (Number(snap.type) > 0 && Number(pf.type) > 0) {
                totals.typeChecked++;
                bumpSpirit(pf.monsterId, pf.name, 'typeChecked');
                if (Number(pf.type) === Number(snap.type)) {
                  totals.typeMatch++;
                } else {
                  bumpSpirit(pf.monsterId, pf.name, 'typeMiss');
                  const key = `${relKey}#T${turnNo}:S${s}:type`;
                  mismatches.set(key, {
                    key,
                    metric: 'type',
                    file: relKey,
                    turn: turnNo,
                    matchup: `${pf.monsterId}:${pf.name} (side ${s})`,
                    expected: `type=${snap.type}`,
                    got: `type=${pf.type}`,
                  });
                }
              }
            }
          }
        },
      });
    } catch (err) {
      totals.crashes++;
      crashes.push({key: `${relKey}:replayCrash`, detail: err?.message || String(err)});
    }
  }

  return {
    skipped: false,
    root,
    totals,
    coveredReadyCount: coveredReady.size,
    totalReadyCount: readyIds.size,
    battleKeys,
    mismatches,
    crashes,
    spiritStats,
  };
}

function pct(a, b) {
  if (!b) return 'n/a';
  return `${((a / b) * 100).toFixed(2)}%`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = performance.now();
  const res = runLiveAudit(opts);
  const dtSec = ((performance.now() - t0) / 1000).toFixed(2);

  if (res.skipped) {
    console.log(`[audit:live] SKIPPED: ${res.reason}`);
    process.exit(0);
  }

  const {totals, mismatches, crashes, spiritStats} = res;
  console.log(`[audit:live] Root: ${res.root}`);
  console.log(
    `[audit:live] Replayed ${totals.validBattles} battles (${totals.turns} turns) in ${dtSec}s | ` +
    `READY coverage: ${res.coveredReadyCount}/${res.totalReadyCount} | ` +
    `crashes=${totals.crashes} invErrors=${totals.invariantErrors}`,
  );
  console.log(
    `  orderPrio (deterministic) : ${totals.orderPrioMatch}/${totals.orderPrioChecked} (${pct(totals.orderPrioMatch, totals.orderPrioChecked)}) | miss=${totals.orderPrioChecked - totals.orderPrioMatch}`,
  );
  console.log(
    `  orderAll  (incl. speed)   : ${totals.orderAllMatch}/${totals.orderAllChecked} (${pct(totals.orderAllMatch, totals.orderAllChecked)}) | miss=${totals.orderAllChecked - totals.orderAllMatch}`,
  );
  console.log(
    `  stages    (5-stat boosts) : ${totals.stagesMatch}/${totals.stagesChecked} (${pct(totals.stagesMatch, totals.stagesChecked)}) | miss=${totals.stagesChecked - totals.stagesMatch}`,
  );
  console.log(
    `  type      (type shifts)   : ${totals.typeMatch}/${totals.typeChecked} (${pct(totals.typeMatch, totals.typeChecked)}) | miss=${totals.typeChecked - totals.typeMatch}`,
  );

  if (opts.verbose) {
    const topSpirits = [...spiritStats.values()]
      .map(s => ({...s, totalMiss: s.prioMiss + s.stagesMiss + s.typeMiss}))
      .filter(s => s.totalMiss > 0)
      .sort((a, b) => b.totalMiss - a.totalMiss)
      .slice(0, 15);
    if (topSpirits.length) {
      console.log('\nTop spirits by divergence count:');
      for (const s of topSpirits) {
        console.log(
          `  #${s.id} ${s.name.padEnd(12)} | prioMiss=${s.prioMiss}/${s.prioChecked} | stagesMiss=${s.stagesMiss}/${s.stagesChecked} | typeMiss=${s.typeMiss}/${s.typeChecked}`,
        );
      }
    }
    const sampleDiffs = [...mismatches.values()].slice(0, 20);
    if (sampleDiffs.length) {
      console.log('\nSample divergences (first 20):');
      for (const d of sampleDiffs) {
        console.log(`  [${d.metric}] ${d.file} T${d.turn} | ${d.matchup} | live=${d.expected} vs sim=${d.got}`);
      }
    }
  }

  if (crashes.length) {
    console.error(`\n[audit:live] FAIL: ${crashes.length} crash/invariant errors:`);
    for (const c of crashes.slice(0, 15)) {
      console.error(`  ${c.key}: ${c.detail}`);
    }
    process.exit(1);
  }

  if (opts.updateBaseline) {
    const payload = {
      generatedAt: new Date().toISOString(),
      validBattles: totals.validBattles,
      turns: totals.turns,
      coveredReady: `${res.coveredReadyCount}/${res.totalReadyCount}`,
      summary: {
        orderPrio: `${totals.orderPrioMatch}/${totals.orderPrioChecked}`,
        orderAll: `${totals.orderAllMatch}/${totals.orderAllChecked}`,
        stages: `${totals.stagesMatch}/${totals.stagesChecked}`,
        type: `${totals.typeMatch}/${totals.typeChecked}`,
      },
      battles: res.battleKeys,
      knownMismatches: [...mismatches.keys()].sort(),
    };
    fs.writeFileSync(opts.baselinePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log(`\n[audit:live] Baseline written to ${path.relative(REPO_ROOT, opts.baselinePath)} (${payload.knownMismatches.length} known mismatch keys across ${payload.battles.length} battles).`);
    process.exit(0);
  }

  if (opts.useBaseline && opts.spirit == null && opts.limit === 0 && fs.existsSync(opts.baselinePath)) {
    const baseline = JSON.parse(fs.readFileSync(opts.baselinePath, 'utf8'));
    const baseBattles = new Set(baseline.battles || []);
    const known = new Set(baseline.knownMismatches || []);
    const currentBattleSet = new Set(res.battleKeys);

    const regressions = [];
    const newCaptureDiffs = [];
    for (const [k, d] of mismatches.entries()) {
      if (!known.has(k)) {
        if (baseBattles.has(d.file)) regressions.push(d);
        else newCaptureDiffs.push(d);
      }
    }
    const fixed = [];
    for (const k of known) {
      const filePart = k.split('#')[0];
      if (currentBattleSet.has(filePart) && !mismatches.has(k)) {
        fixed.push(k);
      }
    }
    const newBattles = res.battleKeys.filter(b => !baseBattles.has(b));

    console.log(
      `\n[audit:live] vs baseline: fixed=${fixed.length} | regressions=${regressions.length}` +
      (newBattles.length ? ` | newBattles=${newBattles.length} (newDiffs=${newCaptureDiffs.length}, run --update-baseline to absorb)` : ''),
    );
    if (fixed.length) {
      console.log(`  Fixed examples (${Math.min(10, fixed.length)}/${fixed.length}):`);
      for (const k of fixed.slice(0, 10)) console.log(`    + ${k}`);
    }
    if (regressions.length) {
      console.error(`\n[audit:live] FAIL: ${regressions.length} regressions on baseline battles:`);
      for (const r of regressions.slice(0, 25)) {
        console.error(`  - [${r.metric}] ${r.file} T${r.turn} | ${r.matchup} | live=${r.expected} vs sim=${r.got}`);
      }
      process.exit(1);
    }
    console.log('[audit:live] PASS (0 crashes, 0 regressions on baseline)');
  }
}

main();
