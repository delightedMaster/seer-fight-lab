/**
 * Dynamic All-Roster 6v6 Fuzzing & Clone/Silent Determinism Gate.
 *
 * Automatically discovers EVERY READY spirit in `simulator/meta-top20.json`
 * (currently 75 spirits; automatically scales to future Batch 15, 16, ... without editing this file).
 *
 * Verifies:
 *   1. 100% of READY meta spirits are exercised in multi-turn 6v6 battles (with KOs & switches).
 *   2. Global battle invariants hold on every step (bounds, finite numbers, active ref integrity,
 *      no dead active in battle phase, no bench shield/barrier leaks, no `.ts` alias leaks).
 *   3. `cloneBattleState` matches `structuredClone` field-for-field AND never mutates `previous`.
 *   4. `{ silent: true }` headless mode matches normal logged mode field-for-field.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadData, defaultDataRoot } from '../../data.mjs';
import {
  createBattle,
  stepBattle,
  cloneBattleState,
  canUseMoveSlot,
  legalSwitchSlots,
  isSwitchBlocked,
} from '../../engine.mjs';
import { effectiveMaxHpOf } from '../../traits/spirit-helpers.mjs';
import { loadReadyRoster } from '../../../rl/roster.mjs';

function hasLocalData() {
  try {
    const root = defaultDataRoot();
    return Boolean(root && fs.existsSync(root));
  } catch {
    return false;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickLegalAction(state, side, rng) {
  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return null;
    const slots = legalSwitchSlots(state, side, { forced: true });
    return slots.length ? { type: 'switch', slot: slots[Math.floor(rng() * slots.length)] } : null;
  }
  const f = state.fighters[side];
  const moves = (f.moves || []).filter(m => canUseMoveSlot(f, m)).map(m => m.id);
  const switches = !isSwitchBlocked(f, state)
    ? legalSwitchSlots(state, side).map(slot => ({ type: 'switch', slot }))
    : [];
  const r = rng();
  if (moves.length && r < 0.78) return moves[Math.floor(rng() * moves.length)];
  if (switches.length && r < 0.94) return switches[Math.floor(rng() * switches.length)];
  if (moves.length && r < 0.97) return { type: 'item', item: 'pp' };
  if (f.hp < effectiveMaxHpOf(f) && r < 0.99) return { type: 'item', item: 'hp' };
  if (moves.length) return moves[Math.floor(rng() * moves.length)];
  if (switches.length) return switches[Math.floor(rng() * switches.length)];
  return { type: 'item', item: 'pp' };
}

function firstStateDiff(a, b) {
  const diffs = [];
  function walk(x, y, p) {
    if (diffs.length >= 3 || Object.is(x, y)) return;
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') {
      diffs.push(`${p}: ${JSON.stringify(x)} !== ${JSON.stringify(y)}`);
      return;
    }
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    for (const k of keys) {
      if (p === '' && k === 'events') continue;
      walk(x[k], y[k], p ? `${p}.${k}` : k);
    }
  }
  walk(a, b, '');
  return diffs.length ? diffs.join(' ; ') : null;
}

function assertBattleInvariants(state, label) {
  for (let s = 0; s < 2; s++) {
    const actIdx = state.active?.[s] ?? 0;
    assert.equal(
      state.fighters[s],
      state.teams[s][actIdx],
      `${label} side=${s}: fighters[s] must reference teams[s][active[s]]`,
    );
    if (!state.result && state.phase === 'battle') {
      assert.ok(
        state.fighters[s].hp > 0,
        `${label} side=${s} (${state.fighters[s].monsterId}): dead fighter active during battle phase`,
      );
    }
    for (let i = 0; i < state.teams[s].length; i++) {
      const f = state.teams[s][i];
      const isActive = i === actIdx;
      const effMax = effectiveMaxHpOf(f);
      assert.ok(
        Number.isFinite(f.hp) && Number.isFinite(f.maxHp) && f.maxHp > 0 && Number.isFinite(effMax),
        `${label} team[${s}][${i}](${f.monsterId}): non-finite hp=${f.hp} maxHp=${f.maxHp} effMax=${effMax}`,
      );
      assert.ok(
        f.hp >= 0 && f.hp <= effMax,
        `${label} team[${s}][${i}](${f.monsterId}): hp=${f.hp} outside [0, ${effMax}]`,
      );
      if (f.shield != null) {
        assert.ok(Number.isFinite(f.shield) && f.shield >= 0, `${label} (${f.monsterId}): invalid shield=${f.shield}`);
      }
      if (f.barrier != null) {
        assert.ok(Number.isFinite(f.barrier) && f.barrier >= 0, `${label} (${f.monsterId}): invalid barrier=${f.barrier}`);
      }
      assert.equal(
        'ts' in f,
        false,
        `${label} (${f.monsterId}): forbidden fighter.ts alias detected`,
      );
      for (const [k, v] of Object.entries(f.stages || {})) {
        assert.ok(Number.isFinite(v) && v >= -6 && v <= 6, `${label} (${f.monsterId}): stage ${k}=${v} out of [-6,6]`);
      }
      for (const mv of f.moves || []) {
        assert.ok(Number.isFinite(mv.pp) && mv.pp >= 0, `${label} (${f.monsterId}): move ${mv.id} invalid pp=${mv.pp}`);
      }
      if (!isActive && f.hp > 0) {
        assert.equal(f.shield || 0, 0, `${label} bench(${f.monsterId}): shield leak=${f.shield}`);
        assert.equal(f.barrier || 0, 0, `${label} bench(${f.monsterId}): barrier leak=${f.barrier}`);
      }
    }
  }
}

test(
  'all-roster 6v6 fuzzing: 100% READY spirits pass invariants, cloneBattleState===structuredClone, and silent parity',
  { skip: !hasLocalData() ? 'local Seer client data directory not present' : false },
  () => {
    const data = loadData({ dataRoot: defaultDataRoot() });
    const { roster } = loadReadyRoster(data);
    assert.ok(roster.length >= 12, `expected >=12 READY spirits for 6v6 fuzzing, got ${roster.length}`);

    const rng = mulberry32(20261214);
    const seenSpirits = new Set();
    // Scale battle count dynamically with roster size so every spirit appears in >=3 distinct 6v6 matches
    const numBattles = Math.max(24, Math.ceil((roster.length * 3) / 12) + 8);
    const maxStepsPerBattle = 45;
    let totalSteps = 0;
    let cloneChecks = 0;
    let silentChecks = 0;

    // Guarantee full round-robin coverage first, then randomized cross-pairings
    for (let b = 0; b < numBattles; b++) {
      const buildTeam = (offset) => {
        const team = [];
        const usedIds = new Set();
        const usedGroups = new Set();
        for (let slot = 0; slot < 6; slot++) {
          const baseIdx = b < Math.ceil(roster.length / 12) * 2
            ? (b * 12 + offset + slot) % roster.length
            : (b * 12 + offset + slot * 7 + Math.floor(rng() * 17)) % roster.length;
          let entry = roster[baseIdx];
          let guard = 0;
          while (
            (usedIds.has(entry.id) || (entry.exclusiveGroup && usedGroups.has(entry.exclusiveGroup)))
            && guard < roster.length
          ) {
            entry = roster[(baseIdx + ++guard) % roster.length];
          }
          usedIds.add(entry.id);
          if (entry.exclusiveGroup) usedGroups.add(entry.exclusiveGroup);
          seenSpirits.add(entry.id);
          team.push(structuredClone(entry.config));
        }
        return team;
      };

      let state = createBattle(
        { seed: 3000 + b, mode: 'experimental', maxRounds: 50, teams: [buildTeam(0), buildTeam(6)] },
        data,
      );
      assertBattleInvariants(state, `fuzz#${b} init`);

      for (let step = 0; step < maxStepsPerBattle && !state.result; step++) {
        const a0 = pickLegalAction(state, 0, rng);
        const a1 = pickLegalAction(state, 1, rng);
        const label = `fuzz#${b} step#${step} (${state.fighters[0]?.monsterId} vs ${state.fighters[1]?.monsterId})`;

        const doCloneCheck = step % 7 === 0;
        const doSilentCheck = step % 13 === 0;
        const preSnapshot = doCloneCheck ? structuredClone(state) : null;

        const next = stepBattle(state, [a0, a1], data);
        totalSteps++;
        assertBattleInvariants(next, label);

        if (doCloneCheck) {
          cloneChecks++;
          // Verify previous state was NOT mutated by stepBattle
          const mutDiff = firstStateDiff(state, preSnapshot);
          assert.equal(mutDiff, null, `${label}: stepBattle mutated previous state -> ${mutDiff}`);

          // Verify fast cloneBattleState matches structuredClone field-for-field
          const nextStructured = stepBattle(preSnapshot, [a0, a1], data, structuredClone);
          const cloneDiff = firstStateDiff(next, nextStructured);
          assert.equal(cloneDiff, null, `${label}: cloneBattleState diverged from structuredClone -> ${cloneDiff}`);
        }

        if (doSilentCheck) {
          silentChecks++;
          const nextSilent = stepBattle(state, [a0, a1], data, cloneBattleState, { silent: true });
          const silentDiff = firstStateDiff(next, nextSilent);
          assert.equal(silentDiff, null, `${label}: silent mode diverged from logged mode -> ${silentDiff}`);
        }

        state = next;
      }
    }

    assert.equal(
      seenSpirits.size,
      roster.length,
      `Every READY spirit must be fuzzed: covered ${seenSpirits.size}/${roster.length}`,
    );
    assert.ok(totalSteps >= 600, `expected >=600 fuzzed steps, got ${totalSteps}`);
    assert.ok(cloneChecks >= 80, `expected >=80 clone parity checks, got ${cloneChecks}`);
    assert.ok(silentChecks >= 40, `expected >=40 silent parity checks, got ${silentChecks}`);
  },
);
