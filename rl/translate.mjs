/**
 * Capture-to-Observation Translator Facade & Stdio Worker (`rl/translate.mjs`).
 *
 * Thin public entry point delegating to modular `rl/capture/*` submodules:
 *   - `rl/capture/normalize.mjs`:       ingress packet normalization & shared helpers
 *   - `rl/capture/protocol.mjs`:        server signs, statuses, resistance & UI summaries
 *   - `rl/capture/hydrate.mjs`:         observation-to-simulator hydration & replay sync
 *   - `rl/capture/observed-replay.mjs`: unified offline/live observed replay & snapshot_id store
 *   - `rl/live-memory.mjs`:             canonical Fog-of-War `liveView` tracker & cloner
 */
import fs from 'node:fs';
import readline from 'node:readline';
import {cloneLiveView} from './live-memory.mjs';
import {createSearchSession} from './online_search.mjs';
import {
  evalLeadTurn0,
  startLead1PlySession,
  stepLead1PlySession,
  cancelLead1PlySession,
  evalPickTeamsTurn0,
  startLeadMctsSession,
  stepLeadMctsSession,
  cancelLeadMctsSession,
} from './lead_eval.mjs';
import {
  GLOBAL_DIM,
  FIGHTER_DIM,
  ACTION_DIM,
  HISTORY_LEN,
  HISTORY_DIM,
  HISTORY_ID_DIM,
  numFightersForTeamSize,
  numActionsForTeamSize,
} from './encoder.mjs';
import {normalizeBattleSnapshot} from './capture/normalize.mjs';
import {hydrateSimState} from './capture/hydrate.mjs';
import {
  createTranslatorContext,
  resolveLiveSnapshot,
  storeLiveSnapshot,
  translateBattleReplay,
  translateLiveSnapshot,
} from './capture/observed-replay.mjs';

export {
  cloneLiveView,
  createTranslatorContext,
  hydrateSimState,
  normalizeBattleSnapshot,
  resolveLiveSnapshot,
  storeLiveSnapshot,
  translateBattleReplay,
  translateLiveSnapshot,
};

function dimsForTeamSize(teamSize) {
  const k = Math.max(1, Math.min(6, Number(teamSize) || 1));
  return {
    global: GLOBAL_DIM,
    fighter: FIGHTER_DIM,
    num_fighters: numFightersForTeamSize(k),
    action: ACTION_DIM,
    num_actions: numActionsForTeamSize(k),
    history_len: HISTORY_LEN,
    history: HISTORY_DIM,
    history_ids: HISTORY_ID_DIM,
  };
}

function handleStdioCommand(req, state) {
  const binaryMode = Boolean(state.binaryMode);
  if (req.cmd === 'ping') {
    return {resp: {ok: true, binary: binaryMode}};
  }
  if (req.cmd === 'set_vocab') {
    state.defaultCtx = createTranslatorContext({
      monsterVocabOverride: req.monster_vocab || null,
      moveVocabOverride: req.move_vocab || null,
    });
    return {resp: {ok: true}};
  }
  if (req.cmd === 'encode_battle') {
    const ctx = (req.monster_vocab || req.move_vocab)
      ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
      : state.defaultCtx;
    const res = translateBattleReplay(req.battle, ctx, {
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
      obsStyle: req.obs_style || 'legacy',
    });
    return {resp: {ok: true, ...res}};
  }
  if (req.cmd === 'encode_live') {
    const ctx = (req.monster_vocab || req.move_vocab)
      ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
      : state.defaultCtx;
    const res = translateLiveSnapshot(req.battle, ctx, {
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
      obsStyle: req.obs_style || 'legacy',
    });
    return {resp: {ok: true, ...res}};
  }
  if (req.cmd === 'search_start') {
    const ctx = state.defaultCtx;
    const live = resolveLiveSnapshot(ctx, {
      snapshotId: req.snapshot_id || null,
      battle: req.battle || null,
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
      obsStyle: req.obs_style || 'legacy',
    });
    if (!live || live.phase === 'over' || live.phase === 'ready') {
      return {
        resp: {
          ok: true,
          session_id: null,
          done: true,
          result: {applied: false, skipped_reason: live?.phase ?? 'ready'},
        },
      };
    }
    ctx._searchSessions ??= new Map();
    const sid = (ctx._nextSearchId = (ctx._nextSearchId || 0) + 1);
    const reqOpts = req.options || {};
    const teamSize = live.state?.teams?.[0]?.length || 1;
    const useBinWave = binaryMode && req.binary_obs !== false;
    const defaultSeed = ((live.battleId * 131 + live.round * 977 + 20261212) >>> 0) || 1;
    const effSeed = reqOpts.seed != null ? ((Number(reqOpts.seed) >>> 0) || 1) : defaultSeed;
    const session = createSearchSession(live.state, live.liveView, live.sideIdx, ctx, {
      ...reqOpts,
      obsMode: req.obs_mode || live.obsMode || 'live',
      encCtx: live.encCtx,
      stateIsHydrated: false,
      binaryWave: useBinWave,
      rootProbsSelf: req.root_probs_self ?? null,
      rootVal: req.root_val ?? null,
      seed: effSeed,
    });
    const stepOut = session.start();
    if (!stepOut.done) {
      ctx._searchSessions.set(sid, {session, dims: dimsForTeamSize(teamSize), useBinWave});
    }
    return formatSearchStepOut(sid, stepOut, dimsForTeamSize(teamSize), useBinWave);
  }
  if (req.cmd === 'search_step') {
    const ctx = state.defaultCtx;
    const sid = req.session_id;
    const entry = ctx._searchSessions?.get(sid);
    if (!entry) {
      return {resp: {ok: false, error: `unknown search session_id: ${sid}`}};
    }
    const stepOut = entry.session.advance({probs: req.probs || [], values: req.values || []});
    if (stepOut.done) {
      ctx._searchSessions.delete(sid);
    }
    return formatSearchStepOut(sid, stepOut, entry.dims, entry.useBinWave);
  }
  if (req.cmd === 'search_cancel') {
    const ctx = state.defaultCtx;
    if (req.session_id != null) {
      const entry = ctx._searchSessions?.get(req.session_id);
      try { entry?.session?.cancel?.(); } catch {}
      ctx._searchSessions?.delete(req.session_id);
    } else if (ctx._searchSessions) {
      for (const entry of ctx._searchSessions.values()) {
        try { entry?.session?.cancel?.(); } catch {}
      }
      ctx._searchSessions.clear();
    }
    return {resp: {ok: true}};
  }
  if (req.cmd === 'lead_eval_turn0') {
    return evalLeadTurn0(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_1ply_start') {
    return startLead1PlySession(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_1ply_step') {
    return stepLead1PlySession(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_1ply_cancel') {
    return cancelLead1PlySession(state.defaultCtx, req);
  }
  if (req.cmd === 'pick_eval_turn0') {
    return evalPickTeamsTurn0(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_mcts_start') {
    return startLeadMctsSession(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_mcts_step') {
    return stepLeadMctsSession(state.defaultCtx, req);
  }
  if (req.cmd === 'lead_mcts_cancel') {
    return cancelLeadMctsSession(state.defaultCtx, req);
  }
  return {resp: {ok: false, error: `unknown cmd: ${req.cmd}`}};
}

function formatSearchStepOut(sid, stepOut, dims, useBinWave) {
  if (useBinWave && !stepOut.done && stepOut.obsBin && stepOut.obsCount > 0) {
    const hdr = {
      ok: true,
      session_id: sid,
      done: false,
      stage: stepOut.stage,
      obs_bin: true,
      obs_n: stepOut.obsCount,
      obs_dims: dims,
    };
    if (stepOut.oracleIndices && stepOut.oracleIndices.length) {
      hdr.oracle_indices = stepOut.oracleIndices;
    }
    return {resp: hdr, binBuf: stepOut.obsBin};
  }
  return {resp: {ok: true, session_id: stepOut.done ? null : sid, ...stepOut}};
}

function sendStdioResponse(obj, binBuf, binaryMode) {
  if (!binaryMode) {
    process.stdout.write(JSON.stringify(obj) + '\n');
    return;
  }
  if (binBuf && binBuf.byteLength > 0) obj.bin = binBuf.byteLength;
  const hdr = Buffer.from(JSON.stringify(obj), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(hdr.byteLength, 0);
  process.stdout.cork();
  process.stdout.write(lenBuf);
  process.stdout.write(hdr);
  if (binBuf && binBuf.byteLength > 0) process.stdout.write(binBuf);
  process.stdout.uncork();
}

// CLI / NDJSON stdio entry point when invoked directly
const isMain = process.argv[1] && (
  process.argv[1].endsWith('translate.mjs') || process.argv[1].endsWith('translate')
);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--stdio')) {
    const binaryMode = args.includes('--binary');
    const workerState = {defaultCtx: createTranslatorContext(), binaryMode};
    const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const req = JSON.parse(trimmed);
        const {resp, binBuf} = handleStdioCommand(req, workerState);
        sendStdioResponse(resp, binBuf || null, binaryMode);
      } catch (err) {
        sendStdioResponse({ok: false, error: err?.message || String(err)}, null, binaryMode);
      }
    });
  } else {
    const bIdx = args.indexOf('--battle');
    if (bIdx < 0 || !args[bIdx + 1]) {
      console.error('Usage: node rl/translate.mjs --battle <battle.json> [--side player|enemy] [--obs-mode live|full]');
      process.exit(1);
    }
    const sideIdx = args.indexOf('--side');
    const obsIdx = args.indexOf('--obs-mode');
    const battle = JSON.parse(fs.readFileSync(args[bIdx + 1], 'utf8'));
    const ctx = createTranslatorContext();
    const res = translateBattleReplay(battle, ctx, {
      side: sideIdx >= 0 ? args[sideIdx + 1] : 'player',
      obsMode: obsIdx >= 0 ? args[obsIdx + 1] : 'live',
    });
    console.log(JSON.stringify({
      battle_id: res.battle_id,
      team_size: res.team_size,
      obs_mode: res.obs_mode,
      num_steps: res.steps.length,
      global_dim: res.steps[0]?.obs.global.length ?? 0,
      fighter_dim: res.steps[0]?.obs.fighters[0]?.length ?? 0,
      action_dim: res.steps[0]?.obs.actions[0]?.length ?? 0,
      sample_step0: res.steps[0] ? {
        round: res.steps[0].round,
        phase: res.steps[0].phase,
        labels: res.steps[0].labels,
        taken_action: res.steps[0].taken_action,
        taken_label: res.steps[0].taken_label,
        revealed_slots: res.steps[0].revealed_slots,
      } : null,
    }, null, 2));
  }
}
