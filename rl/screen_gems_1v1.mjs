/**
 * Multi-Core 1v1 Gem & Skill-Stone Pre-Screener (`worker_threads` parallel, depth-2 finalists).
 *
 * 1. Gems (Gen-1 Lv6 + Gen-2 Lv5, max 3 regular moves):
 *    - ZERO subjective domain bans; prunes ONLY engine-level provable no-ops.
 *    - Stage 1 (Coarse R1): fast 1-ply self vs Peak-script opponent across all ~100 (slot, gem) pairs.
 *    - Stage 2 (Finalist R2): Top-5 per slot evaluated with `depth2: true` self vs Peak-script opponent.
 *    - Stage 3 (Greedy <=3): Coordinate ascent over Top-3/slot with `depth2: true`.
 *    - Hybrid CRN + candidate-salted seeds eliminate PRNG-shift tie artifacts while keeping low variance.
 *
 * 2. Skill Stones (`神秘-S / 机械-S / 电-S`, skipping Priority >= 3 slots):
 *    - Evaluates all 6~9 stone variants with `depth2: true` self vs Peak-script opponent.
 *    - Dual-ranking selection to prevent 6v6 false-negative pruning:
 *      keeps Original (none) + Top-1 overall ΔWR + Top-1 counter-target (>=2x) ΔWR (with overall ΔWR >= -2%).
 *
 * Usage:
 *   node rl/screen_gems_1v1.mjs --monsters 4000,3673,3524 --workers 16 --r1 48 --r2 120 --greedy 120 --stones 120
 *   node rl/screen_gems_1v1.mjs --monsters all --out rl/loadout-presets-30p.json
 */
import os from 'node:os';
import fs from 'node:fs';
import {Worker, isMainThread, parentPort} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {createBattle, stepBattle, getMoveById, effectiveness} from '../simulator/engine.mjs';
import {
  DEFAULT_GEMS,
  PEAK_SKILL_STONE_KEYS,
  PEAK_SKILL_STONES,
  buildStoneMoveVariants,
} from '../simulator/equipment/index.mjs';
import {loadReadyRoster} from './roster.mjs';
import {buildPeakFighterConfig, CORE_RESIST_NAMES, ARCHETYPE_IDS} from './builds.mjs';
import {pickTeacherAction} from './teacher.mjs';
import {loadPeakScriptBot, pickPeakScriptAction} from './peak-script-bot.mjs';
import {actionIndexToEngine} from './encoder.mjs';

export const SCREEN_GEM_POOL = DEFAULT_GEMS.filter(
  g => (g.Category < 100 && g.Lv === 6) || (g.Category >= 100 && g.Lv === 5),
);

const ATTACK_ONLY_GEM_CATEGORIES = new Set([10, 13, 104, 105, 106, 115, 117, 118]);

export function legalGemsForMove(move) {
  const isStatus = Number(move?.Category) === 4;
  const mustHit = Boolean(move?.MustHit);
  return SCREEN_GEM_POOL.filter(g => {
    if (isStatus && ATTACK_ONLY_GEM_CATEGORIES.has(g.Category)) return false;
    if (mustHit && g.Category === 114) return false;
    return true;
  });
}

function hashKey(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function buildMatchupSchedule(targetEntry, roster, data, count, baseSeed) {
  const opponents = roster.filter(e => e.id !== targetEntry.id);
  const schedule = [];
  for (let i = 0; i < count; i++) {
    const foe = opponents[i % opponents.length];
    const pIdx = i % CORE_RESIST_NAMES.length;
    const sIdx = (i + 2) % CORE_RESIST_NAMES.length;
    const foePrimary = CORE_RESIST_NAMES[pIdx];
    const foeSecondary = CORE_RESIST_NAMES[sIdx === pIdx ? (sIdx + 1) % CORE_RESIST_NAMES.length : sIdx];
    const foeSuit = (i % 2 === 0) ? 'huangyu_shenlin' : 'yingyi_caijue';
    const selfSuit = ((i >> 1) % 2 === 0) ? 'huangyu_shenlin' : 'yingyi_caijue';
    const foeArch = ARCHETYPE_IDS[i % ARCHETYPE_IDS.length];
    schedule.push({
      seed: (baseSeed + i * 7919) >>> 0,
      challenger: i & 1,
      selfSpec: {
        suit: selfSuit,
        title: 'xingguang_zhilv',
        primaryRes: '睡眠',
        secondaryRes: '疲惫',
      },
      foeId: foe.id,
      foeSpec: {
        suit: foeSuit,
        title: 'xingguang_zhilv',
        archetype: foeArch,
        primaryRes: foePrimary,
        secondaryRes: foeSecondary,
      },
    });
  }
  return schedule;
}

function playOne1v1(selfCfg, foeCfg, seed, challenger, data, moveById, peakBot, selfBot, maxRounds) {
  let state = createBattle({
    seed,
    challenger,
    maxRounds,
    mode: 'experimental',
    fighters: [selfCfg, foeCfg],
  }, data);
  const peakMem = [
    {lastRound: 0, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0},
    {lastRound: 0, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0},
  ];
  while (!state.result && state.round < maxRounds) {
    let idx0;
    if (selfBot === 'teacher2') {
      idx0 = pickTeacherAction(state, 0, data, moveById, {depth2: true, iterations: 12});
    } else if (selfBot === 'teacher1') {
      idx0 = pickTeacherAction(state, 0, data, moveById, {depth2: false, iterations: 8});
    } else {
      idx0 = pickPeakScriptAction(state, 0, peakBot, peakMem, data, moveById);
    }
    const idx1 = pickPeakScriptAction(state, 1, peakBot, peakMem, data, moveById);
    const a0 = actionIndexToEngine(state, 0, idx0);
    const a1 = actionIndexToEngine(state, 1, idx1);
    state = stepBattle(state, [a0, a1], data, undefined, {silent: true});
  }
  if (state.result === 'A') return 1.0;
  if (state.result === 'B') return 0.0;
  const r0 = state.fighters[0].hp / Math.max(1, state.fighters[0].maxHp);
  const r1 = state.fighters[1].hp / Math.max(1, state.fighters[1].maxHp);
  return 0.5 + 0.25 * (r0 - r1);
}

// ======================= WORKER THREAD =======================
if (!isMainThread) {
  const {roster, data} = loadReadyRoster();
  const rosterById = new Map(roster.map(e => [e.id, e]));
  const monById = new Map(data.monsters.map(m => [m.ID, m]));
  const moveById = new Map(data.moves.map(m => [m.ID, m]));
  const peakBot = loadPeakScriptBot(data);

  parentPort.on('message', (job) => {
    const {jobId, targetId, moveIds, gemMap, saltKey, schedule, nGames, selfBot, maxRounds, counterTypeId} = job;
    const targetEntry = rosterById.get(targetId);
    const targetMonster = monById.get(targetId);
    const customEntry = moveIds ? {...targetEntry, moveIds} : targetEntry;
    const hasGems = gemMap && Object.keys(gemMap).length > 0;
    const salt = saltKey ? hashKey(saltKey) : 0;

    let sum = 0, wins = 0;
    let cSum = 0, cWins = 0, cGames = 0;
    for (let i = 0; i < nGames; i++) {
      const m = schedule[i];
      const selfCfg = buildPeakFighterConfig(customEntry, targetMonster, m.selfSpec);
      if (hasGems) {
        selfCfg.equipment = {...(selfCfg.equipment || {}), gems: {...gemMap}};
      }
      const foeEntry = rosterById.get(m.foeId);
      const foeMon = monById.get(m.foeId);
      const foeCfg = buildPeakFighterConfig(foeEntry, foeMon, m.foeSpec);
      // Half pure CRN (exact same seed as baseline), half candidate-salted (breaks identical PRNG-shift ties)
      const useSeed = (salt && (i & 1) === 1) ? ((m.seed ^ salt) >>> 0) : m.seed;
      const sc = playOne1v1(selfCfg, foeCfg, useSeed, m.challenger, data, moveById, peakBot, selfBot, maxRounds);
      sum += sc;
      if (sc === 1.0) wins++;
      if (counterTypeId != null) {
        const mult = effectiveness(counterTypeId, foeMon.Type, data);
        if (mult >= 1.75) {
          cSum += sc;
          if (sc === 1.0) cWins++;
          cGames++;
        }
      }
    }
    parentPort.postMessage({
      jobId,
      score: sum / nGames,
      winRate: wins / nGames,
      games: nGames,
      counterScore: cGames > 0 ? cSum / cGames : null,
      counterWinRate: cGames > 0 ? cWins / cGames : null,
      counterGames: cGames,
    });
  });
}

// ======================= MAIN THREAD =======================
class WorkerPool {
  constructor(numWorkers) {
    this.workers = [];
    this.idle = [];
    this.queue = [];
    this.pending = new Map();
    this.nextId = 1;
    const selfUrl = fileURLToPath(import.meta.url);
    for (let i = 0; i < numWorkers; i++) {
      const w = new Worker(selfUrl);
      w.on('message', (res) => {
        const cb = this.pending.get(res.jobId);
        this.pending.delete(res.jobId);
        this.idle.push(w);
        this._drain();
        cb?.resolve(res);
      });
      w.on('error', (err) => {
        console.error('[worker error]', err);
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }
  _drain() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const {job, resolve, reject} = this.queue.shift();
      this.pending.set(job.jobId, {resolve, reject});
      w.postMessage(job);
    }
  }
  run(jobSpec) {
    return new Promise((resolve, reject) => {
      const job = {...jobSpec, jobId: this.nextId++};
      this.queue.push({job, resolve, reject});
      this._drain();
    });
  }
  async runBatch(specs) {
    return Promise.all(specs.map(s => this.run(s)));
  }
  async close() {
    await Promise.all(this.workers.map(w => w.terminate()));
  }
}

function parseArgs(argv) {
  const cpuDefault = Math.min(16, Math.max(2, Math.floor(os.cpus().length / 2)));
  const args = {
    monsters: [4000, 3673, 3524],
    workers: cpuDefault,
    r1: 48,
    r2: 90,
    r2Top: 3,
    greedy: 90,
    stones: 90,
    r1Bot: 'teacher1',
    finalBot: 'teacher2',
    maxRounds: 14,
    seed: 20261208,
    out: null,
    resume: false,
    skipGems: false,
    skipStones: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--monsters' && v) {
      args.monsters = v === 'all' ? 'all' : v.split(',').map(Number).filter(Number.isFinite);
      i++;
    } else if (k === '--workers' && v) { args.workers = Number(v); i++; }
    else if (k === '--r1' && v) { args.r1 = Number(v); i++; }
    else if (k === '--r2' && v) { args.r2 = Number(v); i++; }
    else if (k === '--r2-top' && v) { args.r2Top = Number(v); i++; }
    else if (k === '--greedy' && v) { args.greedy = Number(v); i++; }
    else if (k === '--stones' && v) { args.stones = Number(v); i++; }
    else if (k === '--r1-bot' && v) { args.r1Bot = v; i++; }
    else if (k === '--final-bot' && v) { args.finalBot = v; i++; }
    else if (k === '--max-rounds' && v) { args.maxRounds = Number(v); i++; }
    else if (k === '--seed' && v) { args.seed = Number(v); i++; }
    else if (k === '--out' && v) { args.out = v; i++; }
    else if (k === '--resume') { args.resume = true; }
    else if (k === '--skip-gems') { args.skipGems = true; }
    else if (k === '--skip-stones') { args.skipStones = true; }
  }
  return args;
}

async function screenOneMonster(pool, entry, roster, data, args) {
  const t0 = performance.now();
  const mon = data.monsters.find(m => m.ID === entry.id);
  const maxGames = Math.max(args.r1, args.r2, args.greedy, args.stones);
  const schedule = buildMatchupSchedule(entry, roster, data, maxGames, args.seed + entry.id * 131);

  console.log(`\n========================================================================`);
  console.log(`[1v1 Screen] ${entry.id} ${entry.name} | workers=${args.workers} | R1=${args.r1}(${args.r1Bot}) R2=${args.r2}(${args.finalBot}) Stones=${args.stones}(${args.finalBot})`);

  const result = {
    monsterId: entry.id,
    name: entry.name,
    baseMoveIds: entry.moveIds.slice(),
    stoneVariants: [],
    gemPresets: [],
  };

  // ---------------- Part A: Skill Stone 1v1 Dual-Ranking ----------------
  if (!args.skipStones && args.stones > 0) {
    const tStone = performance.now();
    const variants = buildStoneMoveVariants(entry.moveIds, mon, data, PEAK_SKILL_STONE_KEYS);
    const jobs = variants.map(v => ({
      targetId: entry.id,
      moveIds: v.moveIds,
      gemMap: null,
      saltKey: v.id === 'none' ? null : `stone:${v.id}`,
      schedule,
      nGames: args.stones,
      selfBot: args.finalBot,
      maxRounds: args.maxRounds,
      counterTypeId: v.stoneKey ? PEAK_SKILL_STONES[v.stoneKey].type : null,
    }));
    // Also evaluate baseline counter-group win rate for each of the 3 stone types!
    const baseJobs = PEAK_SKILL_STONE_KEYS.map(key => ({
      targetId: entry.id,
      moveIds: entry.moveIds,
      gemMap: null,
      saltKey: null,
      schedule,
      nGames: args.stones,
      selfBot: args.finalBot,
      maxRounds: args.maxRounds,
      counterTypeId: PEAK_SKILL_STONES[key].type,
    }));
    const [varRes, baseCounterRes] = await Promise.all([pool.runBatch(jobs), pool.runBatch(baseJobs)]);
    const baseOverall = varRes[0];
    const baseByStoneKey = Object.fromEntries(PEAK_SKILL_STONE_KEYS.map((k, idx) => [k, baseCounterRes[idx]]));

    const stoneRows = variants.slice(1).map((v, idx) => {
      const r = varRes[idx + 1];
      const bc = baseByStoneKey[v.stoneKey];
      const dWr = r.winRate - baseOverall.winRate;
      const dScore = r.score - baseOverall.score;
      const dCounterWr = (r.counterWinRate != null && bc?.counterWinRate != null)
        ? (r.counterWinRate - bc.counterWinRate)
        : 0;
      const replacedName = getMoveById(data, v.replacedMoveId)?.Name ?? String(v.replacedMoveId);
      return {
        ...v,
        replacedName,
        stoneName: PEAK_SKILL_STONES[v.stoneKey].shortName,
        winRate: r.winRate,
        score: r.score,
        dWr,
        dScore,
        counterWinRate: r.counterWinRate,
        counterGames: r.counterGames,
        dCounterWr,
      };
    });

    stoneRows.sort((a, b) => b.dScore - a.dScore || b.dWr - a.dWr);
    console.log(`  [技能石双榜] 基准 WR=${(baseOverall.winRate * 100).toFixed(1)}% (${variants.length - 1}个候选, ${((performance.now() - tStone) / 1000).toFixed(1)}s):`);
    for (const r of stoneRows.slice(0, 5)) {
      const cStr = r.counterGames > 0
        ? ` | 克制组(${r.counterGames}局) ${(r.counterWinRate * 100).toFixed(1)}% (Δ=${r.dCounterWr >= 0 ? '+' : ''}${(r.dCounterWr * 100).toFixed(1)}%)`
        : '';
      console.log(`    - 换[${r.replacedName}]→${r.stoneName.padEnd(5)} 均WR=${(r.winRate * 100).toFixed(1)}% (Δ=${r.dWr >= 0 ? '+' : ''}${(r.dWr * 100).toFixed(1)}%, ΔSc=${r.dScore >= 0 ? '+' : ''}${(r.dScore * 100).toFixed(1)}%)${cStr}`);
    }

    // Dual-ranking selection: Original + Top-1 overall (if >= -2%) + Top-1 counter-group (if overall >= -2% & dCounter > 0)
    const kept = [{id: 'none', stoneKey: null, replacedSlot: -1, moveIds: entry.moveIds.slice(), reason: 'baseline'}];
    const eligible = stoneRows.filter(r => r.dWr >= -0.02);
    if (eligible.length > 0 && eligible[0].dScore > 0) {
      kept.push({
        id: eligible[0].id, stoneKey: eligible[0].stoneKey, replacedSlot: eligible[0].replacedSlot,
        replacedMoveId: eligible[0].replacedMoveId, stoneMoveId: eligible[0].stoneMoveId,
        moveIds: eligible[0].moveIds, dWr: +eligible[0].dWr.toFixed(4), dCounterWr: +eligible[0].dCounterWr.toFixed(4),
        reason: 'top_overall',
      });
    }
    const byCounter = eligible
      .filter(r => r.counterGames > 0 && r.dCounterWr > 0.02)
      .sort((a, b) => b.dCounterWr - a.dCounterWr || b.dScore - a.dScore);
    if (byCounter.length > 0 && !kept.some(k => k.id === byCounter[0].id)) {
      kept.push({
        id: byCounter[0].id, stoneKey: byCounter[0].stoneKey, replacedSlot: byCounter[0].replacedSlot,
        replacedMoveId: byCounter[0].replacedMoveId, stoneMoveId: byCounter[0].stoneMoveId,
        moveIds: byCounter[0].moveIds, dWr: +byCounter[0].dWr.toFixed(4), dCounterWr: +byCounter[0].dCounterWr.toFixed(4),
        reason: 'top_counter',
      });
    }
    result.stoneVariants = kept;
    console.log(`  >>> 技能石保留 (${kept.length}种): ${kept.map(k => k.id + '(' + k.reason + ')').join(', ')}`);
  }

  // ---------------- Part B: Gems 1v1 Successive Halving + Depth-2 Greedy <=3 ----------------
  if (!args.skipGems) {
    const tGem = performance.now();
    const regIds = entry.moveIds.slice(0, 4);

    // Stage 1: All (slot, legalGem) in one big parallel batch with fast R1 bot
    const r1BasePromise = pool.run({
      targetId: entry.id, moveIds: null, gemMap: null, saltKey: null,
      schedule, nGames: args.r1, selfBot: args.r1Bot, maxRounds: args.maxRounds,
    });
    const r1Meta = [];
    const r1Jobs = [];
    for (let s = 0; s < regIds.length; s++) {
      const moveId = regIds[s];
      const mv = getMoveById(data, moveId);
      for (const g of legalGemsForMove(mv)) {
        r1Meta.push({slot: s, moveId, moveName: mv.Name, moveCat: mv.Category, gem: g});
        r1Jobs.push({
          targetId: entry.id,
          moveIds: null,
          gemMap: {[moveId]: g.ID},
          saltKey: `g:${moveId}:${g.ID}`,
          schedule,
          nGames: args.r1,
          selfBot: args.r1Bot,
          maxRounds: args.maxRounds,
        });
      }
    }
    const [r1Base, r1Results] = await Promise.all([r1BasePromise, pool.runBatch(r1Jobs)]);

    // Pick Top-5 per slot (+ always include 真实伤害Ⅴ & 秘咒Ⅴ if legal so depth-2 never misses multi-turn combos!)
    const bySlotR1 = [[], [], [], []];
    for (let i = 0; i < r1Meta.length; i++) {
      const m = r1Meta[i];
      const r = r1Results[i];
      bySlotR1[m.slot].push({...m, dScore: r.score - r1Base.score, dWr: r.winRate - r1Base.winRate, res: r});
    }
    const r2Meta = [];
    const r2Jobs = [];
    for (let s = 0; s < regIds.length; s++) {
      bySlotR1[s].sort((a, b) => b.dScore - a.dScore || b.dWr - a.dWr);
      const picked = new Map();
      for (const row of bySlotR1[s].slice(0, args.r2Top)) picked.set(row.gem.ID, row);
      // Safety net for 2-turn combo gems (真伤Ⅴ 1800265, 秘咒Ⅴ 1800295) that 1-ply R1 can undervalue
      for (const specialId of [1800265, 1800295]) {
        const hit = bySlotR1[s].find(x => x.gem.ID === specialId);
        if (hit && !picked.has(specialId)) picked.set(specialId, hit);
      }
      for (const row of picked.values()) {
        r2Meta.push(row);
        r2Jobs.push({
          targetId: entry.id,
          moveIds: null,
          gemMap: {[row.moveId]: row.gem.ID},
          saltKey: `g2:${row.moveId}:${row.gem.ID}`,
          schedule,
          nGames: args.r2,
          selfBot: args.finalBot,
          maxRounds: args.maxRounds,
        });
      }
    }

    const [r2Base, r2Results] = await Promise.all([
      pool.run({
        targetId: entry.id, moveIds: null, gemMap: null, saltKey: null,
        schedule, nGames: args.r2, selfBot: args.finalBot, maxRounds: args.maxRounds,
      }),
      pool.runBatch(r2Jobs),
    ]);

    const slotCandidates = regIds.map((moveId, s) => {
      const mv = getMoveById(data, moveId);
      return {slot: s, moveId, moveName: mv.Name, moveCat: mv.Category, top: []};
    });
    for (let i = 0; i < r2Meta.length; i++) {
      const m = r2Meta[i];
      const r = r2Results[i];
      slotCandidates[m.slot].top.push({
        slot: m.slot, moveId: m.moveId, moveName: m.moveName, gem: m.gem,
        dScore: r.score - r2Base.score, dWr: r.winRate - r2Base.winRate, res: r,
      });
    }
    console.log(`  [宝石复赛 depth2] 基准 WR=${(r2Base.winRate * 100).toFixed(1)}% (${r1Jobs.length}粗筛→${r2Jobs.length}复赛):`);
    for (const sc of slotCandidates) {
      sc.top.sort((a, b) => b.dScore - a.dScore || b.dWr - a.dWr);
      const catTag = sc.moveCat === 4 ? '属性' : sc.moveCat === 1 ? '物攻' : '特攻';
      console.log(`    槽${sc.slot} [${sc.moveName}](${catTag}) Top-3: ` +
        sc.top.slice(0, 3).map(x => `${x.gem.Name}(${x.dWr >= 0 ? '+' : ''}${(x.dWr * 100).toFixed(1)}%/Sc${x.dScore >= 0 ? '+' : ''}${(x.dScore * 100).toFixed(1)}%)`).join(' | '));
    }

    // Stage 3: Greedy <= 3 slots (parallel per step) with depth2
    const baseG = args.greedy === args.r2
      ? r2Base
      : await pool.run({
          targetId: entry.id, moveIds: null, gemMap: null, saltKey: null,
          schedule, nGames: args.greedy, selfBot: args.finalBot, maxRounds: args.maxRounds,
        });
    const chosen = {};
    const usedSlots = new Set();
    let curEval = baseG;
    const steps = [];

    for (let pick = 0; pick < 3; pick++) {
      const trials = [];
      for (const sc of slotCandidates) {
        if (usedSlots.has(sc.slot)) continue;
        for (const cand of sc.top.slice(0, 3)) {
          const trialMap = {...chosen, [sc.moveId]: cand.gem.ID};
          trials.push({sc, cand, trialMap});
        }
      }
      if (!trials.length) break;
      const resList = await pool.runBatch(trials.map(t => ({
        targetId: entry.id,
        moveIds: null,
        gemMap: t.trialMap,
        saltKey: `gr:${pick}:${Object.entries(t.trialMap).sort().map(kv => kv.join('=')).join(',')}`,
        schedule,
        nGames: args.greedy,
        selfBot: args.finalBot,
        maxRounds: args.maxRounds,
      })));
      let best = null;
      for (let i = 0; i < trials.length; i++) {
        if (!best || resList[i].score > best.res.score) {
          best = {...trials[i], res: resList[i]};
        }
      }
      if (!best || best.res.score <= curEval.score + 1e-4) break;
      chosen[best.sc.moveId] = best.cand.gem.ID;
      usedSlots.add(best.sc.slot);
      curEval = best.res;
      steps.push({slot: best.sc.slot, moveId: best.sc.moveId, moveName: best.sc.moveName, gemId: best.cand.gem.ID, gemName: best.cand.gem.Name});
    }

    const gemElapsed = ((performance.now() - tGem) / 1000).toFixed(1);
    console.log(`  >>> Greedy <=3 宝石推荐 (${gemElapsed}s): ${steps.map(s => `[${s.moveName}]→${s.gemName}`).join(' + ') || '无'}`);
    console.log(`      总提升: WR ${(baseG.winRate * 100).toFixed(1)}% → ${(curEval.winRate * 100).toFixed(1)}% (ΔWR=${curEval.winRate - baseG.winRate >= 0 ? '+' : ''}${((curEval.winRate - baseG.winRate) * 100).toFixed(2)}%, ΔScore=${curEval.score - baseG.score >= 0 ? '+' : ''}${((curEval.score - baseG.score) * 100).toFixed(2)}%)`);

    // Build diverse compact gemPreset list (3~5 unique presets) for 6v6 co-evolution:
    //   1. none (baseline)
    //   2. greedy_1v1 (top <=3 combo from depth2 1v1)
    //   3. alt_1v1 (alternative #2 gem on the #1 slot, e.g. preserving both 秘咒Ⅴ and 感染Ⅴ on 艾夏拉!)
    //   4. team_pp_safe (6v6 活力保留Ⅴ safeguard on core status/priority move)
    //   5. team_sustain (6v6 活力维持Ⅴ on low-PP/core attack move)
    const seenSig = new Set();
    const presets = [];
    const pushPreset = (id, gems, labels = null) => {
      const sig = gems ? Object.entries(gems).sort().map(kv => kv.join('=')).join(',') : '';
      if (seenSig.has(sig)) return;
      seenSig.add(sig);
      presets.push({id, gems: gems ? {...gems} : null, ...(labels ? {labels} : {})});
    };
    pushPreset('none', null);
    if (steps.length > 0) {
      pushPreset('greedy_1v1', chosen, steps.map(s => `${s.moveName}:${s.gemName}`));
      // Alternative preset: swap primary slot's gem to its #2 (or #3 if #2 is already in chosen) finalist
      const firstSc = slotCandidates[steps[0].slot];
      const altCand = firstSc?.top?.find(x => x.gem.ID !== steps[0].gemId && x.dScore > 0);
      if (altCand) {
        const altGems = {...chosen, [steps[0].moveId]: altCand.gem.ID};
        const altLabels = [
          `${steps[0].moveName}:${altCand.gem.Name}`,
          ...steps.slice(1).map(s => `${s.moveName}:${s.gemName}`),
        ];
        pushPreset('alt_1v1', altGems, altLabels);
      }
    }
    const ppKeepTarget = regIds.find(id => getMoveById(data, id)?.Category === 4) ?? regIds[0];
    if (ppKeepTarget) {
      const teamSafe = {[ppKeepTarget]: 1800305}; // 活力保留宝石Ⅴ
      for (const st of steps) {
        if (Object.keys(teamSafe).length >= 3) break;
        if (!teamSafe[st.moveId]) teamSafe[st.moveId] = st.gemId;
      }
      pushPreset('team_pp_safe', teamSafe);
    }
    const lowPpTarget = regIds
      .map(id => ({id, mv: getMoveById(data, id)}))
      .filter(x => x.mv)
      .sort((a, b) => (a.mv.MaxPP ?? 20) - (b.mv.MaxPP ?? 20))[0]?.id;
    if (lowPpTarget) {
      const sustain = {[lowPpTarget]: 1800205}; // 活力维持宝石Ⅴ
      for (const st of steps) {
        if (Object.keys(sustain).length >= 3) break;
        if (!sustain[st.moveId]) sustain[st.moveId] = st.gemId;
      }
      pushPreset('team_sustain', sustain);
    }
    result.gemPresets = presets;
    result.slotTop = slotCandidates.map(sc => ({
      slot: sc.slot,
      moveId: sc.moveId,
      moveName: sc.moveName,
      top3: sc.top.slice(0, 3).map(x => ({
        gemId: x.gem.ID, gemName: x.gem.Name,
        dWr: +x.dWr.toFixed(4), dScore: +x.dScore.toFixed(4),
      })),
    }));
  }

  console.log(`  [完成] ${entry.name} 总耗时 ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  return result;
}

function saveOut(outPath, outList) {
  if (!outPath) return;
  const tmp = `${outPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    generatedAt: new Date().toISOString(),
    stonePool: PEAK_SKILL_STONE_KEYS,
    count: outList.length,
    monsters: outList,
  }, null, 2));
  fs.renameSync(tmp, outPath);
}

if (isMainThread) {
  const args = parseArgs(process.argv.slice(2));
  const {roster, data} = loadReadyRoster();
  const targets = args.monsters === 'all'
    ? roster
    : args.monsters.map(id => roster.find(e => e.id === id)).filter(Boolean);

  const outMap = new Map();
  if (args.resume && args.out && fs.existsSync(args.out)) {
    try {
      const prev = JSON.parse(fs.readFileSync(args.out, 'utf8'));
      for (const m of prev?.monsters || []) outMap.set(m.monsterId, m);
      console.log(`[resume] Loaded ${outMap.size} already-screened monsters from ${args.out}`);
    } catch {}
  }

  const pool = new WorkerPool(args.workers);
  const tAll = performance.now();
  try {
    for (const entry of targets) {
      if (outMap.has(entry.id)) {
        console.log(`[skip] ${entry.id} ${entry.name} already in ${args.out}`);
        continue;
      }
      const res = await screenOneMonster(pool, entry, roster, data, args);
      outMap.set(entry.id, res);
      saveOut(args.out, targets.map(e => outMap.get(e.id)).filter(Boolean));
    }
  } finally {
    await pool.close();
  }
  const finalList = targets.map(e => outMap.get(e.id)).filter(Boolean);
  saveOut(args.out, finalList);
  console.log(`\n[全部完成] ${finalList.length} 只精灵总耗时 ${((performance.now() - tAll) / 1000).toFixed(1)}s`);
  if (args.out) console.log(`[已保存] ${args.out}`);
}
