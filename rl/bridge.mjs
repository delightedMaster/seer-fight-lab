// High-throughput vectorized headless Node.js RL Bridge (NDJSON over stdin/stdout).
// Supports 1v1 (--team-size 1) through 6v6 (--team-size 6) team battles with voluntary & forced switching.
import readline from 'node:readline';
import {createBattle, stepBattle, isTeamBattle} from '../simulator/engine.mjs';
import {evaluateStateValue} from '../simulator/strategy-search.mjs';
import {analyzeStrategy} from '../simulator/strategy.mjs';
import {loadReadyRoster, RULE_MODES} from './roster.mjs';
import {
  SUIT_POOL, TITLE_POOL, ARCHETYPE_IDS, CORE_RESIST_NAMES,
  buildPeakFighterConfig, sampleTeamBuildConfigs,
} from './builds.mjs';
import fs from 'node:fs';
import {
  GLOBAL_DIM, FIGHTER_DIM, ACTION_DIM,
  numFightersForTeamSize, numActionsForTeamSize,
  encodeObservation, getLegalActionMask, actionIndexToEngine,
  previewAttackDamage, previewMatchup, sideNeedsAction,
} from './encoder.mjs';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 ? Number(args[i + 1]) || fallback : fallback;
};
const getStrArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? String(args[i + 1]) : fallback;
};
const NUM_ENVS = Math.max(1, getArg('--envs', 16));
const TEAM_SIZE = Math.min(6, Math.max(1, getArg('--team-size', 1)));
const RULE_MODE = RULE_MODES[getStrArg('--rule-mode', 'sports')] ? getStrArg('--rule-mode', 'sports') : 'sports';
const BUILD_MODE = getStrArg('--build-mode', 'fixed'); // 'fixed' or 'random' (co-evolution build sampling)
const BUILD_PROFILE_PATH = getStrArg('--build-profile', '');
const BUILD_PROFILE = BUILD_PROFILE_PATH && fs.existsSync(BUILD_PROFILE_PATH)
  ? JSON.parse(fs.readFileSync(BUILD_PROFILE_PATH, 'utf8'))
  : null;
const NUM_FIGHTERS = numFightersForTeamSize(TEAM_SIZE);
const NUM_ACTIONS = numActionsForTeamSize(TEAM_SIZE);

const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const encCtx = {data, monsterVocab, moveVocab, moveById, teamSize: TEAM_SIZE};

let rngState = (Date.now() ^ (process.pid * 2654435761)) >>> 0;
function nextRand() {
  rngState = (rngState + 0x6D2B79F5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const envs = new Array(NUM_ENVS).fill(null);
const envMeta = new Array(NUM_ENVS).fill(null);

function sampleTeamIndices(k) {
  const lim = RULE_MODES[RULE_MODE] ?? RULE_MODES.sports;
  const pool = Array.from({length: roster.length}, (_, i) => i);
  const out = [];
  let c2 = 0, c3 = 0;
  for (let i = 0; i < k; i++) {
    const eligible = pool.filter(idx => {
      const l = roster[idx].limit;
      if (l === '限2' && c2 >= lim.maxLimit2) return false;
      if (l === '限3' && c3 >= lim.maxLimit3) return false;
      return true;
    });
    const src = eligible.length ? eligible : pool;
    if (src.length === 0) {
      out.push(Math.floor(nextRand() * roster.length));
    } else {
      const pick = src[Math.floor(nextRand() * src.length)];
      pool.splice(pool.indexOf(pick), 1);
      if (roster[pick].limit === '限2') c2++;
      else if (roster[pick].limit === '限3') c3++;
      out.push(pick);
    }
  }
  return out;
}

function teamHpSum(state, side) {
  if (!isTeamBattle(state)) {
    const f = state.fighters[side];
    return Math.max(0, f.hp) / Math.max(1, f.maxHp);
  }
  let s = 0;
  for (const f of state.teams[side]) s += Math.max(0, f.hp) / Math.max(1, f.maxHp);
  return s;
}

function teamAliveCount(state, side) {
  if (!isTeamBattle(state)) return state.fighters[side].hp > 0 ? 1 : 0;
  let c = 0;
  for (const f of state.teams[side]) if (f.hp > 0) c++;
  return c;
}

function evaluateTeamValueA(state) {
  if (state.result === 'A') return 1;
  if (state.result === 'B') return 0;
  if (state.result === 'draw') return 0.5;
  if (!isTeamBattle(state)) return evaluateStateValue(state, data);
  const k = Math.max(1, state.teams[0].length);
  const hpDiff = (teamHpSum(state, 0) - teamHpSum(state, 1)) / k;
  const aliveDiff = (teamAliveCount(state, 0) - teamAliveCount(state, 1)) / k;
  const activeVal = state.fighters[0].hp > 0 && state.fighters[1].hp > 0 ? evaluateStateValue(state, data) : 0.5;
  return Math.max(0, Math.min(1, 0.5 + 0.30 * hpDiff + 0.30 * aliveDiff + 0.40 * (activeVal - 0.5)));
}

function pickBestSwitchAction(state, side, legal) {
  const switchLegal = legal.filter(i => i >= 7);
  if (!switchLegal.length) return legal[0];
  const foe = state.fighters[1 - side];
  const team = state.teams[side];
  let bestAct = switchLegal[0];
  let bestScore = -Infinity;
  for (const a of switchLegal) {
    const cand = team[a - 7];
    if (!cand || cand.hp <= 0) continue;
    const mu = previewMatchup(cand, foe, data, moveById);
    const score = (mu.bestOffFactor - 0.7 * mu.worstDefFactor)
      + 0.6 * (cand.hp / Math.max(1, cand.maxHp))
      + (mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1.5 : 0)
      - (mu.worstFoeDmg >= cand.hp ? 1.2 : 0);
    if (score > bestScore) { bestScore = score; bestAct = a; }
  }
  return bestAct;
}

function pickBuiltInAction(state, side, botType) {
  const mask = getLegalActionMask(state, side, TEAM_SIZE);
  const legal = [];
  for (let i = 0; i < NUM_ACTIONS; i++) if (mask[i]) legal.push(i);
  if (!legal.length) return 5;

  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return 5;
    if (botType === 'random') return legal[Math.floor(nextRand() * legal.length)];
    return pickBestSwitchAction(state, side, legal);
  }

  if (botType === 'random') {
    const skillLegal = legal.filter(i => i < 5);
    const switchLegal = legal.filter(i => i >= 7);
    const r = nextRand();
    if (skillLegal.length && r < 0.78) return skillLegal[Math.floor(nextRand() * skillLegal.length)];
    if (switchLegal.length && r < 0.90) return switchLegal[Math.floor(nextRand() * switchLegal.length)];
    return legal[Math.floor(nextRand() * legal.length)];
  }

  if (botType === 'greedy') {
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
    // Consider tactical switch if badly countered on type and healthy bench counter exists
    if (isTeamBattle(state) && legal.some(i => i >= 7) && self.hp > self.maxHp * 0.35) {
      const curMu = previewMatchup(self, foe, data, moveById);
      if (curMu.worstDefFactor >= 2 && curMu.bestOffFactor <= 1 && curMu.bestCandDmg < foe.hp) {
        const sw = pickBestSwitchAction(state, side, legal);
        const cand = state.teams[side][sw - 7];
        if (cand && cand.hp > cand.maxHp * 0.5) {
          const candMu = previewMatchup(cand, foe, data, moveById);
          if (candMu.worstDefFactor <= 1 && candMu.bestOffFactor >= 1.5) return sw;
        }
      }
    }
    const regSlots = self.moves.filter(m => !m.fifth);
    const fifthSlot = self.moves.find(m => m.fifth);
    let bestIdx = legal[0];
    let bestDmg = -1;
    for (const i of legal) {
      if (i >= 5) continue;
      const slot = i < 4 ? regSlots[i] : fifthSlot;
      const mv = slot ? moveById.get(slot.id) : null;
      if (!mv) continue;
      const {dmg} = previewAttackDamage(self, foe, mv, data);
      const score = dmg + (mv.Category === 4 ? 10 : 0);
      if (score > bestDmg) { bestDmg = score; bestIdx = i; }
    }
    return bestIdx;
  }

  if (botType === 'heuristic') {
    const self = state.fighters[side];
    const foeAct = actionIndexToEngine(state, 1 - side, pickBuiltInAction(state, 1 - side, 'greedy'));
    // Evaluate all skills + potions (when useful) + top switch candidate
    const candidates = legal.filter(i => i < 7);
    if (legal.some(i => i >= 7)) candidates.push(pickBestSwitchAction(state, side, legal));
    let bestIdx = candidates[0] ?? legal[0];
    let bestVal = -Infinity;
    for (const i of candidates) {
      if (i === 5 && self.hp >= self.maxHp * 0.7) continue;
      if (i === 6 && self.moves.some(m => m.pp > 0)) continue;
      const myAct = actionIndexToEngine(state, side, i);
      const pair = side === 0 ? [myAct, foeAct] : [foeAct, myAct];
      const next = stepBattle(state, pair, data, undefined, {silent: true, meanRoll: true});
      const valA = evaluateTeamValueA(next);
      const myVal = side === 0 ? valA : 1 - valA;
      if (myVal > bestVal) { bestVal = myVal; bestIdx = i; }
    }
    return bestIdx;
  }

  return legal[0];
}

function buildConfigsForIndices(indices, buildSpec = null) {
  if (Array.isArray(buildSpec) && buildSpec.length === indices.length) {
    return indices.map((i, k) => buildPeakFighterConfig(roster[i], roster[i].monster, buildSpec[k] || {}));
  }
  if (buildSpec && typeof buildSpec === 'object' && !Array.isArray(buildSpec)) {
    return indices.map(i => buildPeakFighterConfig(roster[i], roster[i].monster, buildSpec));
  }
  if (BUILD_MODE === 'random') {
    return sampleTeamBuildConfigs(roster, indices, nextRand, BUILD_PROFILE);
  }
  return indices.map(i => structuredClone(roster[i].config));
}

function resetOne(idx, spec = null, seed = null, buildPair = null) {
  const s = seed ?? (Math.floor(nextRand() * 0x7fffffff) + 1);
  if (TEAM_SIZE > 1) {
    let teamAIdx, teamBIdx;
    if (Array.isArray(spec) && spec.length === 2 && Array.isArray(spec[0]) && Array.isArray(spec[1])) {
      teamAIdx = spec[0];
      teamBIdx = spec[1];
    } else {
      teamAIdx = sampleTeamIndices(TEAM_SIZE);
      teamBIdx = sampleTeamIndices(TEAM_SIZE);
    }
    const state = createBattle({
      seed: s,
      mode: 'experimental',
      teams: [
        buildConfigsForIndices(teamAIdx, buildPair?.[0] ?? null),
        buildConfigsForIndices(teamBIdx, buildPair?.[1] ?? null),
      ],
    }, data);
    envs[idx] = state;
    envMeta[idx] = {teamAIdx, teamBIdx, seed: s};
    return state;
  }
  let aIdx, bIdx;
  if (Array.isArray(spec) && spec.length === 2 && !Array.isArray(spec[0])) {
    [aIdx, bIdx] = spec;
  } else {
    aIdx = Math.floor(nextRand() * roster.length);
    bIdx = Math.floor(nextRand() * roster.length);
  }
  const [cfgA] = buildConfigsForIndices([aIdx], buildPair?.[0] ? [buildPair[0]] : null);
  const [cfgB] = buildConfigsForIndices([bIdx], buildPair?.[1] ? [buildPair[1]] : null);
  const state = createBattle({
    seed: s,
    mode: 'experimental',
    fighters: [cfgA, cfgB],
  }, data);
  envs[idx] = state;
  envMeta[idx] = {aIdx, bIdx, seed: s};
  return state;
}

function packObs(state) {
  return [
    encodeObservation(state, 0, encCtx),
    encodeObservation(state, 1, encCtx),
  ];
}

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch (e) {
    process.stdout.write(JSON.stringify({error: String(e)}) + '\n');
    return;
  }

  try {
    if (req.cmd === 'info') {
      process.stdout.write(JSON.stringify({
        ok: true,
        num_envs: NUM_ENVS,
        team_size: TEAM_SIZE,
        rule_mode: RULE_MODE,
        build_mode: BUILD_MODE,
        build_spaces: {suits: SUIT_POOL, titles: TITLE_POOL, archetypes: ARCHETYPE_IDS, resistances: CORE_RESIST_NAMES},
        dims: {global: GLOBAL_DIM, fighter: FIGHTER_DIM, action: ACTION_DIM, num_fighters: NUM_FIGHTERS, num_actions: NUM_ACTIONS},
        monster_vocab_size: monsterVocab.size + 1,
        move_vocab_size: moveVocab.size + 1,
        roster: roster.map((r, i) => ({idx: i, id: r.id, name: r.name, limit: r.limit ?? null, soulId: r.soulId, moveIds: r.moveIds})),
        monster_vocab: Object.fromEntries(monsterVocab),
        move_vocab: Object.fromEntries(moveVocab),
      }) + '\n');
      return;
    }

    if (req.cmd === 'reset_batch') {
      const indices = req.indices ?? Array.from({length: NUM_ENVS}, (_, i) => i);
      const specs = req.teams ?? req.pairs ?? null;
      const seeds = req.seeds ?? null;
      const builds = req.builds ?? null;
      const obs0 = [];
      const obs1 = [];
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const st = resetOne(idx, specs?.[k] ?? null, seeds?.[k] ?? null, builds?.[k] ?? null);
        const [o0, o1] = packObs(st);
        obs0.push(o0);
        obs1.push(o1);
      }
      process.stdout.write(JSON.stringify({ok: true, obs0, obs1}) + '\n');
      return;
    }

    if (req.cmd === 'step_batch') {
      const actions0 = req.actions0;
      const actions1 = req.actions1 ?? null;
      const bot1 = req.bot1 ?? null;
      const shaping = req.shaping ?? (TEAM_SIZE > 1 ? 0.08 : 0.05);
      const koBonus = req.ko_bonus ?? (TEAM_SIZE > 1 ? 0.12 : 0.0);
      const autoReset = req.auto_reset !== false;

      const obs0 = [];
      const obs1 = [];
      const rewards0 = [];
      const rewards1 = [];
      const dones = [];
      const outcomes = [];

      for (let i = 0; i < NUM_ENVS; i++) {
        let st = envs[i];
        if (!st || st.result) st = resetOne(i);
        const a0 = actions0[i];
        const a1 = actions1 ? actions1[i] : pickBuiltInAction(st, 1, Array.isArray(bot1) ? bot1[i] : (bot1 ?? 'random'));

        const hp0Before = teamHpSum(st, 0) / TEAM_SIZE;
        const hp1Before = teamHpSum(st, 1) / TEAM_SIZE;
        const alive0Before = teamAliveCount(st, 0);
        const alive1Before = teamAliveCount(st, 1);

        const eng0 = actionIndexToEngine(st, 0, a0);
        const eng1 = actionIndexToEngine(st, 1, a1);
        const next = stepBattle(st, [eng0, eng1], data, undefined, {silent: true});

        const hp0After = teamHpSum(next, 0) / TEAM_SIZE;
        const hp1After = teamHpSum(next, 1) / TEAM_SIZE;
        const alive0After = teamAliveCount(next, 0);
        const alive1After = teamAliveCount(next, 1);

        const koDelta = (alive1Before - alive1After) - (alive0Before - alive0After);
        let r0 = shaping * ((hp1Before - hp1After) - (hp0Before - hp0After))
          + (koBonus / TEAM_SIZE) * koDelta;
        const done = Boolean(next.result);
        const outcome = next.result ?? null;
        if (done) {
          if (outcome === 'A') r0 += 1.0;
          else if (outcome === 'B') r0 -= 1.0;
        }
        const r1 = -r0;

        let finalState = next;
        if (done && autoReset) {
          finalState = resetOne(i);
        } else {
          envs[i] = next;
        }
        const [o0, o1] = packObs(finalState);
        obs0.push(o0);
        obs1.push(o1);
        rewards0.push(r0);
        rewards1.push(r1);
        dones.push(done);
        outcomes.push(outcome);
      }

      process.stdout.write(JSON.stringify({ok: true, obs0, obs1, rewards0, rewards1, dones, outcomes}) + '\n');
      return;
    }

    if (req.cmd === 'strategy_action') {
      const idx = req.env_idx ?? 0;
      const side = req.side ?? 1;
      const st = envs[idx];
      if (!st || st.result) {
        process.stdout.write(JSON.stringify({ok: true, action: 5}) + '\n');
        return;
      }
      if (st.phase === 'switch') {
        process.stdout.write(JSON.stringify({ok: true, action: pickBuiltInAction(st, side, 'greedy')}) + '\n');
        return;
      }
      const res = await analyzeStrategy(st, data, {
        samples: req.samples ?? 1,
        iterations: req.iterations ?? 1200,
        seed: (envMeta[idx]?.seed ?? 1) + st.round * 31,
        approximate: true,
      });
      const sideActions = res.actions[side] || [];
      const sideProbs = res.policies[side] || [];
      let bestPos = 0;
      for (let k = 1; k < sideProbs.length; k++) {
        if ((sideProbs[k] ?? 0) > (sideProbs[bestPos] ?? 0)) bestPos = k;
      }
      const f = st.fighters[side];
      const regSlots = f.moves.filter(m => !m.fifth);
      const fifthSlot = f.moves.find(m => m.fifth);
      let actionIdx = 5;
      const act = sideActions[bestPos];
      if (act && typeof act === 'object' && act.item === 'hp') actionIdx = 5;
      else if (act && typeof act === 'object' && act.item === 'pp') actionIdx = 6;
      else if (fifthSlot && act === fifthSlot.id) actionIdx = 4;
      else {
        const pos = regSlots.findIndex(m => m.id === act);
        if (pos >= 0) actionIdx = pos;
      }
      process.stdout.write(JSON.stringify({ok: true, action: actionIdx}) + '\n');
      return;
    }

    if (req.cmd === 'describe_env') {
      const idx = req.env_idx ?? 0;
      const st = envs[idx];
      if (!st) {
        process.stdout.write(JSON.stringify({ok: false, error: 'env not initialized'}) + '\n');
        return;
      }
      const describeFighter = (f, team = null, act = 0) => {
        const reg = f.moves.filter(m => !m.fifth);
        const fifth = f.moves.find(m => m.fifth);
        const labels = [];
        for (let i = 0; i < 4; i++) labels.push(reg[i] ? (moveById.get(reg[i].id)?.Name ?? String(reg[i].id)) : '-');
        labels.push(fifth ? `[第五] ${moveById.get(fifth.id)?.Name ?? fifth.id}` : '-');
        labels.push('体力药 (+250HP)');
        labels.push('PP药 (+20PP)');
        if (team && team.length > 1) {
          for (let k = 0; k < team.length; k++) labels.push(`[换宠${k + 1}] ${team[k].name}`);
        }
        return {
          name: f.name, monsterId: f.monsterId, hp: f.hp, maxHp: f.maxHp,
          active: act,
          team: team ? team.map((m, k) => ({slot: k, name: m.name, monsterId: m.monsterId, hp: m.hp, maxHp: m.maxHp})) : null,
          actionLabels: labels,
        };
      };
      process.stdout.write(JSON.stringify({
        ok: true,
        round: st.round,
        phase: st.phase ?? 'battle',
        pendingSwitch: st.pendingSwitch ?? [false, false],
        result: st.result,
        fighters: [
          describeFighter(st.fighters[0], st.teams?.[0] ?? null, st.active?.[0] ?? 0),
          describeFighter(st.fighters[1], st.teams?.[1] ?? null, st.active?.[1] ?? 0),
        ],
      }) + '\n');
      return;
    }

    process.stdout.write(JSON.stringify({ok: false, error: `unknown cmd: ${req.cmd}`}) + '\n');
  } catch (e) {
    process.stdout.write(JSON.stringify({ok: false, error: String(e?.stack || e)}) + '\n');
  }
});
