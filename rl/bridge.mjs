// High-throughput vectorized headless Node.js RL Bridge (NDJSON over stdin/stdout).
// Inspired by poke-env & AlphaDefect headless collectors: one Node process holds N battles in memory
// and steps all N in a single batched round-trip (~0.5ms).
import readline from 'node:readline';
import {createBattle, stepBattle} from '../simulator/engine.mjs';
import {evaluateStateValue} from '../simulator/strategy-search.mjs';
import {analyzeStrategy} from '../simulator/strategy.mjs';
import {loadReadyRoster} from './roster.mjs';
import {
  GLOBAL_DIM, FIGHTER_DIM, ACTION_DIM, NUM_FIGHTERS, NUM_ACTIONS,
  encodeObservation, getLegalActionMask, actionIndexToEngine, previewAttackDamage,
} from './encoder.mjs';

const args = process.argv.slice(2);
const numEnvsArg = args.indexOf('--envs');
const NUM_ENVS = numEnvsArg >= 0 ? Math.max(1, Number(args[numEnvsArg + 1]) || 16) : 16;

const {data, roster, monsterVocab, moveVocab} = loadReadyRoster();
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const encCtx = {data, monsterVocab, moveVocab, moveById};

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

function pickBuiltInAction(state, side, botType) {
  const mask = getLegalActionMask(state, side);
  const legal = [];
  for (let i = 0; i < NUM_ACTIONS; i++) if (mask[i]) legal.push(i);
  if (!legal.length) return 5;

  if (botType === 'random') {
    // Prefer real skills over spamming potions randomly (85% skill, 15% all legal)
    const skillLegal = legal.filter(i => i < 5);
    const pool = skillLegal.length && nextRand() < 0.85 ? skillLegal : legal;
    return pool[Math.floor(nextRand() * pool.length)];
  }

  if (botType === 'greedy') {
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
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
    // 1-step deterministic lookahead using the simulator's own evaluateStateValue
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
    const foeAct = actionIndexToEngine(state, 1 - side, pickBuiltInAction(state, 1 - side, 'greedy'));
    let bestIdx = legal[0];
    let bestVal = -Infinity;
    for (const i of legal) {
      if (i === 5 && self.hp >= self.maxHp * 0.7) continue;
      if (i === 6 && self.moves.some(m => m.pp > 0)) continue;
      const myAct = actionIndexToEngine(state, side, i);
      const pair = side === 0 ? [myAct, foeAct] : [foeAct, myAct];
      const next = stepBattle(state, pair, data, undefined, {silent: true, meanRoll: true});
      const valA = next.result === 'A' ? 1 : next.result === 'B' ? 0 : next.result === 'draw' ? 0.5 : evaluateStateValue(next, data);
      const myVal = side === 0 ? valA : 1 - valA;
      if (myVal > bestVal) { bestVal = myVal; bestIdx = i; }
    }
    return bestIdx;
  }

  return legal[0];
}

function resetOne(idx, pair = null, seed = null) {
  let aIdx, bIdx;
  if (Array.isArray(pair) && pair.length === 2) {
    [aIdx, bIdx] = pair;
  } else {
    aIdx = Math.floor(nextRand() * roster.length);
    bIdx = Math.floor(nextRand() * roster.length);
  }
  const s = seed ?? (Math.floor(nextRand() * 0x7fffffff) + 1);
  const state = createBattle({
    seed: s,
    mode: 'experimental',
    fighters: [structuredClone(roster[aIdx].config), structuredClone(roster[bIdx].config)],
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
        dims: {global: GLOBAL_DIM, fighter: FIGHTER_DIM, action: ACTION_DIM, num_fighters: NUM_FIGHTERS, num_actions: NUM_ACTIONS},
        monster_vocab_size: monsterVocab.size + 1,
        move_vocab_size: moveVocab.size + 1,
        roster: roster.map((r, i) => ({idx: i, id: r.id, name: r.name, soulId: r.soulId, moveIds: r.moveIds})),
        monster_vocab: Object.fromEntries(monsterVocab),
        move_vocab: Object.fromEntries(moveVocab),
      }) + '\n');
      return;
    }

    if (req.cmd === 'reset_batch') {
      const indices = req.indices ?? Array.from({length: NUM_ENVS}, (_, i) => i);
      const pairs = req.pairs ?? null;
      const seeds = req.seeds ?? null;
      const obs0 = [];
      const obs1 = [];
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const st = resetOne(idx, pairs?.[k] ?? null, seeds?.[k] ?? null);
        const [o0, o1] = packObs(st);
        obs0.push(o0);
        obs1.push(o1);
      }
      process.stdout.write(JSON.stringify({ok: true, obs0, obs1}) + '\n');
      return;
    }

    if (req.cmd === 'step_batch') {
      // actions0: int[N]; actions1: int[N] OR bot1: string[N] ('random' | 'greedy' | 'heuristic')
      const actions0 = req.actions0;
      const actions1 = req.actions1 ?? null;
      const bot1 = req.bot1 ?? null;
      const shaping = req.shaping ?? 0.05;
      const autoReset = req.auto_reset !== false;

      const obs0 = [];
      const obs1 = [];
      const rewards0 = [];
      const rewards1 = [];
      const dones = [];
      const outcomes = []; // 'A' | 'B' | 'draw' | null

      for (let i = 0; i < NUM_ENVS; i++) {
        let st = envs[i];
        if (!st || st.result) st = resetOne(i);
        const a0 = actions0[i];
        const a1 = actions1 ? actions1[i] : pickBuiltInAction(st, 1, Array.isArray(bot1) ? bot1[i] : (bot1 ?? 'random'));

        const hp0Before = st.fighters[0].hp / Math.max(1, st.fighters[0].maxHp);
        const hp1Before = st.fighters[1].hp / Math.max(1, st.fighters[1].maxHp);

        const eng0 = actionIndexToEngine(st, 0, a0);
        const eng1 = actionIndexToEngine(st, 1, a1);
        const next = stepBattle(st, [eng0, eng1], data, undefined, {silent: true});

        const hp0After = next.fighters[0].hp / Math.max(1, next.fighters[0].maxHp);
        const hp1After = next.fighters[1].hp / Math.max(1, next.fighters[1].maxHp);

        let r0 = shaping * ((hp1Before - hp1After) - (hp0Before - hp0After));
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
      // Uses the repo's Regret-Matching Nash solver (strategy.mjs) as an evaluation benchmark opponent!
      const idx = req.env_idx ?? 0;
      const side = req.side ?? 1;
      const st = envs[idx];
      if (!st || st.result) {
        process.stdout.write(JSON.stringify({ok: true, action: 5}) + '\n');
        return;
      }
      const res = await analyzeStrategy(st, data, {
        samples: req.samples ?? 4,
        iterations: req.iterations ?? 1500,
        seed: (envMeta[idx]?.seed ?? 1) + st.round * 31,
        approximate: true,
      });
      const sideActions = res.actions[side] || [];
      const sideProbs = res.policies[side] || [];
      let bestPos = 0;
      for (let k = 1; k < sideProbs.length; k++) {
        if ((sideProbs[k] ?? 0) > (sideProbs[bestPos] ?? 0)) bestPos = k;
      }
      // Map engine action back to 0..6 index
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
      const desc = st.fighters.map(f => ({
        monsterId: f.monsterId,
        name: f.name,
        hp: f.hp,
        maxHp: f.maxHp,
        shield: f.shield,
        stages: f.stages,
        statuses: f.statuses,
        moves: f.moves.map(m => ({id: m.id, name: moveById.get(m.id)?.Name, pp: m.pp, fifth: m.fifth})),
      }));
      process.stdout.write(JSON.stringify({ok: true, round: st.round, result: st.result, fighters: desc}) + '\n');
      return;
    }

    process.stdout.write(JSON.stringify({error: `Unknown cmd: ${req.cmd}`}) + '\n');
  } catch (e) {
    process.stdout.write(JSON.stringify({error: e.stack || String(e)}) + '\n');
  }
});
