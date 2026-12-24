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
 *   node simulator/audit-live.mjs [--dir <path>] [--spirit <id>] [--battle <substr>] [--turn <N>]
 *                                 [--trace-phase] [--trace-prio] [--trace-type] [--trace-limit <N>]
 *                                 [--verbose] [--update-baseline] [--no-baseline]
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

const CHAR_34_NAMES = ['反抗', '反驳', '忽略', '草率', '慌张'];
const CHAR_35_NAMES = ['反击', '抵抗', '反攻', '坚韧', '借风'];

/**
 * Decode stage-mutating pet characteristics (`status === 1` with `effect_id === 34` or `35`)
 * from a live capture pet record.
 * - Eid=34 (反抗/反驳/忽略/草率/慌张): when hit by special attack, 5%~14% chance foe stat -1.
 * - Eid=35 (反击/抵抗/反攻/坚韧/借风): when hit by any attack, 5%~14% chance self stat +1.
 */
export function decodeStageCharacteristic(pet) {
  for (const ef of pet?.effects || []) {
    if (Number(ef?.status) !== 1) continue;
    const eid = Number(ef.effect_id ?? ef.eid ?? 0);
    if (eid !== 34 && eid !== 35) continue;
    const args = Array.isArray(ef.args) ? ef.args : [];
    const statIdx = args.length >= 2 ? Math.floor(Number(args[0] ?? 0) / 256) : 0;
    const pct = args.length >= 2
      ? Math.floor(Number(args[1] ?? 0) / 256)
      : Math.floor(Number(args[0] ?? 0) / 256);
    if (statIdx < 0 || statIdx >= STAGE_KEYS.length) continue;
    return {
      eid,
      name: (eid === 34 ? CHAR_34_NAMES : CHAR_35_NAMES)[statIdx] || `Eid=${eid}`,
      statIdx,
      statKey: STAGE_KEYS[statIdx],
      delta: eid === 34 ? -1 : 1,
      pct,
    };
  }
  return null;
}

/**
 * Detect whether a stage divergence is an exact single-stat `±1` RNG artifact of
 * an equipped `Eid=34` (foe -1 on special attack) or `Eid=35` (self +1 on attack)
 * characteristic, separating unobservable characteristic RNG noise from simulator bugs.
 */
export function detectCharStageNoise({ side, selfChar, oppChar, skills, moveById, liveStages, simStages }) {
  if (!liveStages || !simStages) return null;
  const diffs = {};
  for (const k of STAGE_KEYS) {
    const d = Number(liveStages[k] ?? 0) - Number(simStages[k] ?? 0);
    if (d !== 0) diffs[k] = d;
  }
  const keys = Object.keys(diffs);
  if (keys.length !== 1) return null;
  const statKey = keys[0];
  const delta = diffs[statKey];
  const skillList = Array.isArray(skills) ? skills : [];

  if (selfChar?.eid === 35 && selfChar.statKey === statKey && delta === 1) {
    const hitByOppAtk = skillList.some(sk => {
      if (sk.side !== 1 - side || sk.failed) return false;
      const cat = Number(moveById?.get(Number(sk.moveId))?.Category ?? 0);
      return cat === 1 || cat === 2;
    });
    if (hitByOppAtk) {
      return { eid: 35, name: selfChar.name, holderSide: side, statKey, delta: 1, pct: selfChar.pct };
    }
  }

  if (oppChar?.eid === 34 && oppChar.statKey === statKey && delta === -1) {
    const hitOppWithSpec = skillList.some(sk => {
      if (sk.side !== side || sk.failed) return false;
      const cat = Number(moveById?.get(Number(sk.moveId))?.Category ?? 0);
      return cat === 2;
    });
    if (hitOppWithSpec) {
      return { eid: 34, name: oppChar.name, holderSide: 1 - side, statKey, delta: -1, pct: oppChar.pct };
    }
  }

  return null;
}

function formatPhaseLabel(p) {
  if (p.phase === 'afterSkill') {
    const tag = p.moveName ? `${p.moveId}:${p.moveName}` : String(p.moveId ?? '');
    const flags = [p.failed ? 'fail' : '', p.voided ? 'void' : '', p.crit ? 'crit' : ''].filter(Boolean).join(',');
    return `afterSkill[${p.skillIndex}](S${p.side}:${tag}${flags ? ':' + flags : ''})`;
  }
  if (p.phase === 'afterPostSwitch') return `afterPostSwitch[${p.skillIndex}]`;
  return p.phase;
}

function shortPhaseBucket(p) {
  if (p.phase === 'afterSkill') return `afterSkill[${p.skillIndex}]`;
  if (p.phase === 'afterPostSwitch') return `afterPostSwitch[${p.skillIndex}]`;
  return p.phase;
}

/**
 * Attribute a stage divergence to its earliest/decisive execution phase along the
 * `preTurn -> afterSwitch -> afterTurnStart -> afterSkill[i] -> afterTurnEnd -> afterRoundTick`
 * trajectory.
 */
export function classifyStagePhaseTrace({ preStages, phases, liveStages, side, charNoise }) {
  const normPre = normalizeStages(preStages);
  const normLive = normalizeStages(liveStages);
  const steps = [{ phase: 'preTurn', bucketLabel: 'preTurn', label: 'preTurn', stages: normPre, changed: false }];
  let prev = normPre;
  const changes = [];
  for (const p of phases || []) {
    const cur = normalizeStages(p.stages?.[side]);
    const changed = !stagesEqual(prev, cur);
    const step = {
      phase: p.phase,
      bucketLabel: shortPhaseBucket(p),
      label: formatPhaseLabel(p),
      stages: cur,
      changed,
    };
    steps.push(step);
    if (changed) changes.push(step);
    prev = cur;
  }

  if (charNoise) {
    return {
      bucket: `charNoise:Eid=${charNoise.eid}`,
      detail: `${charNoise.name}(${charNoise.statKey}${charNoise.delta > 0 ? '+' : ''}${charNoise.delta},${charNoise.pct}%)`,
      steps,
      changes,
    };
  }

  if (changes.length === 0) {
    return {
      bucket: 'noSimChange',
      detail: 'sim stages stayed at preTurn while live changed',
      steps,
      changes,
    };
  }

  if (stagesEqual(normPre, normLive)) {
    return {
      bucket: `simOnlyChange@${changes[0].bucketLabel}`,
      detail: `live stayed at preTurn, sim changed at ${changes[0].label}`,
      steps,
      changes,
    };
  }

  // Check if sim moved from preTurn to match live at an intermediate phase and a later phase mutated it away
  let lastMatchedIdx = -1;
  for (let i = 1; i < steps.length - 1; i++) {
    if (stagesEqual(steps[i].stages, normLive)) lastMatchedIdx = i;
  }
  if (lastMatchedIdx > 0) {
    const divergedStep = steps.slice(lastMatchedIdx + 1).find(st => !stagesEqual(st.stages, normLive));
    if (divergedStep) {
      return {
        bucket: `divergedAfterMatch@${divergedStep.bucketLabel}`,
        detail: `matched at ${steps[lastMatchedIdx].label}, diverged at ${divergedStep.label}`,
        steps,
        changes,
      };
    }
  }

  const lastChange = changes[changes.length - 1];
  return {
    bucket: `bothChanged@${lastChange.bucketLabel}`,
    detail: `both live & sim changed from preTurn; last sim change at ${lastChange.label}`,
    steps,
    changes,
  };
}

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
    battle: null,
    turn: null,
    tracePhase: false,
    tracePrio: false,
    traceType: false,
    traceLimit: 0,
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
    else if (a === '--battle' && argv[i + 1]) opts.battle = String(argv[++i]);
    else if (a === '--turn' && argv[i + 1]) opts.turn = Number(argv[++i]);
    else if (a === '--trace-phase') opts.tracePhase = true;
    else if (a === '--trace-prio') opts.tracePrio = true;
    else if (a === '--trace-type') opts.traceType = true;
    else if (a === '--trace-limit' && argv[i + 1]) opts.traceLimit = Number(argv[++i]) || 0;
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
  if (opts.battle) {
    const needle = opts.battle.toLowerCase();
    files = files.filter(f => path.relative(root, f).replace(/\\/g, '/').toLowerCase().includes(needle));
  }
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
    stagesCharNoise: 0,
    typeChecked: 0,
    typeMatch: 0,
  };

  const battleKeys = [];
  const coveredReady = new Set();
  const mismatches = new Map(); // key -> detail object (gated metrics: orderPrio, type, stages)
  const crashes = [];
  const spiritStats = new Map(); // monsterId -> {name, prioChecked, prioMiss, stagesChecked, stagesMiss, stagesCharNoise, typeChecked, typeMiss}
  const phaseTraces = [];
  const phaseAttribution = new Map(); // bucket -> count
  const prioTraces = [];
  const typeTraces = [];

  const bumpSpirit = (id, name, field) => {
    if (!id) return;
    let rec = spiritStats.get(id);
    if (!rec) {
      rec = {id, name: name || String(id), prioChecked: 0, prioMiss: 0, stagesChecked: 0, stagesMiss: 0, stagesCharNoise: 0, typeChecked: 0, typeMiss: 0};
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

    const charBySidePet = [new Map(), new Map()];
    for (const [sideIdx, sideName] of [[0, 'player'], [1, 'enemy']]) {
      for (const p of battle?.players?.[sideName]?.pets || []) {
        const id = Number(p.pet_id ?? 0);
        if (readyIds.has(id)) coveredReady.add(id);
        const ch = decodeStageCharacteristic(p);
        if (ch && id) charBySidePet[sideIdx].set(id, ch);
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
          if (opts.turn != null && turnNo !== opts.turn) return;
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
                const pred = previewTurnOrder(orderProbe, [move0, move1], ctx.data, {explain: opts.tracePrio});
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
                      const rec = {
                        key,
                        metric: 'orderPrio',
                        file: relKey,
                        turn: turnNo,
                        matchup: `${f0.monsterId}:${f0.name} vs ${f1.monsterId}:${f1.name}`,
                        expected: actualFirst === 0 ? `P(${move0}) first` : `E(${move1}) first`,
                        got: `${pred.first === 0 ? 'P' : 'E'} first (prio ${p0} vs ${p1})`,
                      };
                      mismatches.set(key, rec);
                      if (opts.tracePrio) {
                        prioTraces.push({
                          file: relKey,
                          turn: turnNo,
                          matchup: rec.matchup,
                          expected: rec.expected,
                          got: rec.got,
                          priorities: [p0, p1],
                          explanations: pred.explanations || [[], []],
                        });
                      }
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
              itemHpAfter: obsInput.itemHpAfter,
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
            const stageMissSides = [];
            for (let s = 0; s < 2; s++) {
              const pf = probe.fighters?.[s];
              const opp = probe.fighters?.[1 - s];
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
                  const charNoise = detectCharStageNoise({
                    side: s,
                    selfChar: charBySidePet[s].get(pf.monsterId) ?? null,
                    oppChar: opp ? (charBySidePet[1 - s].get(opp.monsterId) ?? null) : null,
                    skills: obsInput.skills,
                    moveById: ctx.moveById,
                    liveStages: snap.stages,
                    simStages: pf.stages,
                  });
                  if (charNoise) {
                    totals.stagesCharNoise++;
                    bumpSpirit(pf.monsterId, pf.name, 'stagesCharNoise');
                  }
                  const key = `${relKey}#T${turnNo}:S${s}:stages`;
                  const rec = {
                    key,
                    metric: 'stages',
                    file: relKey,
                    turn: turnNo,
                    side: s,
                    matchup: `${pf.monsterId}:${pf.name} (side ${s})`,
                    expected: fmtStages(normalizeStages(snap.stages)),
                    got: fmtStages(normalizeStages(pf.stages)),
                    charNoise,
                  };
                  mismatches.set(key, rec);
                  if (opts.tracePhase) {
                    stageMissSides.push({ side: s, pf, snap, charNoise, rec });
                  }
                }
              }

              // Type-shift parity (only when live packet actually observed this fighter's type)
              if (snap.hasAuthType !== false && Number(snap.type) > 0 && Number(pf.type) > 0) {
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
                  if (opts.traceType) {
                    typeTraces.push({
                      file: relKey,
                      turn: turnNo,
                      side: s,
                      matchup: `${pf.monsterId}:${pf.name} (side ${s}) vs ${opp?.monsterId ?? 0}:${opp?.name ?? ''}`,
                      preType: replaySim.fighters?.[s]?.type ?? null,
                      baseType: pf.baseType ?? null,
                      simType: Number(pf.type),
                      liveType: Number(snap.type),
                      skills: (obsInput.skills || []).map(sk => `S${sk.side}:${sk.moveId}:${ctx.moveById.get(Number(sk.moveId))?.Name || ''}(dmg=${sk.damage})`),
                      switches: (obsInput.switches || []).map(sw => `S${sw.side}->${sw.slot}`),
                    });
                  }
                }
              }
            }

            if (opts.tracePhase && stageMissSides.length) {
              const tracedPhases = [];
              const traceProbe = cloneBattleState(replaySim);
              const preStages = [
                normalizeStages(replaySim.fighters?.[0]?.stages),
                normalizeStages(replaySim.fighters?.[1]?.stages),
              ];
              replayObservedTurn(traceProbe, {
                ...probeInput,
                onPhaseSnapshot(phase, snapshot) {
                  tracedPhases.push({ phase, ...snapshot });
                },
              }, ctx.data);
              for (const item of stageMissSides) {
                const attr = classifyStagePhaseTrace({
                  preStages: preStages[item.side],
                  phases: tracedPhases,
                  liveStages: item.snap.stages,
                  side: item.side,
                  charNoise: item.charNoise,
                });
                phaseAttribution.set(attr.bucket, (phaseAttribution.get(attr.bucket) || 0) + 1);
                phaseTraces.push({
                  file: relKey,
                  turn: turnNo,
                  side: item.side,
                  matchup: item.rec.matchup,
                  live: item.rec.expected,
                  sim: item.rec.got,
                  pre: fmtStages(preStages[item.side]),
                  charNoise: item.charNoise,
                  skills: (obsInput.skills || []).map((sk, idx) => ({
                    idx,
                    side: sk.side,
                    moveId: sk.moveId,
                    moveName: ctx.moveById.get(Number(sk.moveId))?.Name || '',
                    damage: sk.damage,
                    failed: Boolean(sk.failed),
                    voided: Boolean(sk.voided),
                    crit: Boolean(sk.crit),
                  })),
                  ...attr,
                });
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
    phaseTraces,
    phaseAttribution,
    prioTraces,
    typeTraces,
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

  const {totals, mismatches, crashes, spiritStats, phaseTraces, phaseAttribution, prioTraces, typeTraces} = res;
  const stagesCleanChecked = Math.max(0, totals.stagesChecked - totals.stagesCharNoise);
  const stagesCleanMiss = Math.max(0, (totals.stagesChecked - totals.stagesMatch) - totals.stagesCharNoise);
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
    `  stages    (excl. Eid34/35): ${totals.stagesMatch}/${stagesCleanChecked} (${pct(totals.stagesMatch, stagesCleanChecked)}) | miss=${stagesCleanMiss} (charNoise=${totals.stagesCharNoise})`,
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
        const noiseTag = s.stagesCharNoise ? ` (noise=${s.stagesCharNoise})` : '';
        console.log(
          `  #${s.id} ${s.name.padEnd(12)} | prioMiss=${s.prioMiss}/${s.prioChecked} | stagesMiss=${s.stagesMiss}/${s.stagesChecked}${noiseTag} | typeMiss=${s.typeMiss}/${s.typeChecked}`,
        );
      }
    }
    const sampleDiffs = [...mismatches.values()].slice(0, 20);
    if (sampleDiffs.length) {
      console.log('\nSample divergences (first 20):');
      for (const d of sampleDiffs) {
        const noiseStr = d.charNoise ? ` [noise:Eid=${d.charNoise.eid} ${d.charNoise.name} ${d.charNoise.statKey}${d.charNoise.delta > 0 ? '+' : ''}${d.charNoise.delta}]` : '';
        console.log(`  [${d.metric}] ${d.file} T${d.turn} | ${d.matchup} | live=${d.expected} vs sim=${d.got}${noiseStr}`);
      }
    }
  }

  if (opts.tracePhase) {
    console.log(`\n[audit:live] Stage Divergence Phase Attribution (${phaseTraces.length} mismatches):`);
    const sortedBuckets = [...phaseAttribution.entries()].sort((a, b) => b[1] - a[1]);
    for (const [bucket, count] of sortedBuckets) {
      console.log(`  ${bucket.padEnd(36)} : ${String(count).padStart(4)} (${pct(count, phaseTraces.length)})`);
    }
    const defaultLimit = (opts.battle || opts.turn != null || opts.spirit != null) ? 100 : 20;
    const limit = opts.traceLimit > 0 ? opts.traceLimit : defaultLimit;
    const shown = phaseTraces.slice(0, limit);
    if (shown.length) {
      console.log(`\nPhase traces (showing ${shown.length}/${phaseTraces.length}):`);
      for (const tr of shown) {
        const noiseStr = tr.charNoise ? ` [noise:Eid=${tr.charNoise.eid} ${tr.charNoise.name}]` : '';
        console.log(`  [trace] ${tr.file} T${tr.turn} | ${tr.matchup} | ${tr.bucket}${noiseStr}`);
        console.log(`    live=${tr.live} vs sim=${tr.sim} (pre=${tr.pre})`);
        if (tr.skills.length) {
          const skStr = tr.skills.map(sk => {
            const flags = [sk.failed ? 'fail' : '', sk.voided ? 'void' : '', sk.crit ? 'crit' : ''].filter(Boolean).join(',');
            return `[${sk.idx}] S${sk.side} ${sk.moveId}:${sk.moveName}(dmg=${sk.damage}${flags ? ',' + flags : ''})`;
          }).join(' | ');
          console.log(`    skills: ${skStr}`);
        }
        const traj = tr.steps
          .map((st, idx) => `${idx === 0 || st.changed ? (st.changed ? '*' : '') : ''}${st.label}=${fmtStages(st.stages)}`)
          .filter((_s, idx) => idx === 0 || idx === tr.steps.length - 1 || tr.steps[idx].changed)
          .join(' -> ');
        console.log(`    phases: ${traj}`);
      }
    }
  }

  if (opts.tracePrio) {
    const defaultLimit = (opts.battle || opts.turn != null || opts.spirit != null) ? 100 : 25;
    const limit = opts.traceLimit > 0 ? opts.traceLimit : defaultLimit;
    const shown = prioTraces.slice(0, limit);
    console.log(`\n[audit:live] Priority Divergence Traces (showing ${shown.length}/${prioTraces.length}):`);
    const fmtBreak = (list) => (list || [])
      .map(b => `${b.source}${b.delta >= 0 ? '+' : ''}${b.delta}${b.detail ? `(${b.detail})` : ''}`)
      .join(' + ');
    for (const tr of shown) {
      console.log(`  [prio] ${tr.file} T${tr.turn} | ${tr.matchup} | live=${tr.expected} vs sim=${tr.got}`);
      console.log(`    P0(${tr.priorities[0]}): ${fmtBreak(tr.explanations[0])}`);
      console.log(`    P1(${tr.priorities[1]}): ${fmtBreak(tr.explanations[1])}`);
    }
  }

  if (opts.traceType) {
    const defaultLimit = (opts.battle || opts.turn != null || opts.spirit != null) ? 100 : 25;
    const limit = opts.traceLimit > 0 ? opts.traceLimit : defaultLimit;
    const shown = typeTraces.slice(0, limit);
    console.log(`\n[audit:live] Type-Shift Divergence Traces (showing ${shown.length}/${typeTraces.length}):`);
    for (const tr of shown) {
      console.log(`  [type] ${tr.file} T${tr.turn} | ${tr.matchup} | pre=${tr.preType} base=${tr.baseType} sim=${tr.simType} live=${tr.liveType}`);
      console.log(`    skills=${tr.skills.join(' ; ') || 'none'} | switches=${tr.switches.join(',') || 'none'}`);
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

  if (opts.useBaseline && opts.spirit == null && opts.battle == null && opts.turn == null && opts.limit === 0 && fs.existsSync(opts.baselinePath)) {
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

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
