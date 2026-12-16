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

function handleStdioCommand(req, state) {
  if (req.cmd === 'ping') {
    return {ok: true};
  }
  if (req.cmd === 'set_vocab') {
    state.defaultCtx = createTranslatorContext({
      monsterVocabOverride: req.monster_vocab || null,
      moveVocabOverride: req.move_vocab || null,
    });
    return {ok: true};
  }
  if (req.cmd === 'encode_battle') {
    const ctx = (req.monster_vocab || req.move_vocab)
      ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
      : state.defaultCtx;
    const res = translateBattleReplay(req.battle, ctx, {
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
    });
    return {ok: true, ...res};
  }
  if (req.cmd === 'encode_live') {
    const ctx = (req.monster_vocab || req.move_vocab)
      ? createTranslatorContext({monsterVocabOverride: req.monster_vocab, moveVocabOverride: req.move_vocab})
      : state.defaultCtx;
    const res = translateLiveSnapshot(req.battle, ctx, {
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
    });
    return {ok: true, ...res};
  }
  if (req.cmd === 'search_start') {
    const ctx = state.defaultCtx;
    const live = resolveLiveSnapshot(ctx, {
      snapshotId: req.snapshot_id || null,
      battle: req.battle || null,
      side: req.side || 'player',
      obsMode: req.obs_mode || 'live',
    });
    if (!live || live.phase === 'over' || live.phase === 'ready') {
      return {
        ok: true,
        session_id: null,
        done: true,
        result: {applied: false, skipped_reason: live?.phase ?? 'ready'},
      };
    }
    ctx._searchSessions ??= new Map();
    const sid = (ctx._nextSearchId = (ctx._nextSearchId || 0) + 1);
    const session = createSearchSession(live.state, live.liveView, live.sideIdx, ctx, {
      ...(req.options || {}),
      obsMode: req.obs_mode || live.obsMode || 'live',
      encCtx: live.encCtx,
      stateIsHydrated: false,
      rootProbsSelf: req.root_probs_self ?? null,
      rootVal: req.root_val ?? null,
      seed: ((live.battleId * 131 + live.round * 977 + 20261212) >>> 0) || 1,
    });
    const stepOut = session.start();
    if (!stepOut.done) {
      ctx._searchSessions.set(sid, session);
    }
    return {ok: true, session_id: stepOut.done ? null : sid, ...stepOut};
  }
  if (req.cmd === 'search_step') {
    const ctx = state.defaultCtx;
    const sid = req.session_id;
    const session = ctx._searchSessions?.get(sid);
    if (!session) {
      return {ok: false, error: `unknown search session_id: ${sid}`};
    }
    const stepOut = session.advance({probs: req.probs || [], values: req.values || []});
    if (stepOut.done) {
      ctx._searchSessions.delete(sid);
    }
    return {ok: true, session_id: stepOut.done ? null : sid, ...stepOut};
  }
  if (req.cmd === 'search_cancel') {
    const ctx = state.defaultCtx;
    if (req.session_id != null) ctx._searchSessions?.delete(req.session_id);
    else ctx._searchSessions?.clear();
    return {ok: true};
  }
  return {ok: false, error: `unknown cmd: ${req.cmd}`};
}

// CLI / NDJSON stdio entry point when invoked directly
const isMain = process.argv[1] && (
  process.argv[1].endsWith('translate.mjs') || process.argv[1].endsWith('translate')
);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--stdio')) {
    const workerState = {defaultCtx: createTranslatorContext()};
    const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const req = JSON.parse(trimmed);
        const resp = handleStdioCommand(req, workerState);
        process.stdout.write(JSON.stringify(resp) + '\n');
      } catch (err) {
        process.stdout.write(JSON.stringify({ok: false, error: err?.message || String(err)}) + '\n');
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
