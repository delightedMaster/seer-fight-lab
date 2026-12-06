import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {isLegalSelection, loadReadyRoster} from './roster.mjs';

function startBridge(envs = 16, teamSize = 1, extraArgs = []) {
  const proc = spawn(process.execPath, ['rl/bridge.mjs', '--envs', String(envs), '--team-size', String(teamSize), ...extraArgs], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = readline.createInterface({input: proc.stdout});
  const send = (obj) => new Promise((resolve, reject) => {
    const onErr = (chunk) => reject(new Error(chunk.toString()));
    proc.stderr.once('data', onErr);
    rl.once('line', (line) => {
      proc.stderr.off('data', onErr);
      resolve(JSON.parse(line));
    });
    proc.stdin.write(JSON.stringify(obj) + '\n');
  });
  return {proc, send, close: () => { rl.close(); proc.kill(); }};
}

test('rl/bridge.mjs (1v1) loads all 20 READY meta monsters, enforces sports pool, and runs high-throughput batches', async () => {
  const bridge = startBridge(16, 1);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.team_size, 1);
    assert.equal(info.rule_mode, 'sports');
    assert.ok(info.roster.length >= 30, `expected >=30 READY monsters, got ${info.roster.length}`);
    assert.deepEqual(info.dims, {global: 14, fighter: 72, action: 34, num_fighters: 2, num_actions: 7});

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0.length, 16);
    assert.equal(reset.obs0[0].global.length, 14);
    assert.equal(reset.obs0[0].fighters.length, 2);
    assert.equal(reset.obs0[0].fighters[0].length, 72);
    assert.equal(reset.obs0[0].actions.length, 7);
    assert.equal(reset.obs0[0].actions[0].length, 34);
    assert.equal(reset.obs0[0].mask.length, 7);
    assert.ok(reset.obs0[0].global.every(Number.isFinite));

    let obs = reset.obs0;
    const t0 = performance.now();
    const steps = 40;
    let finished = 0;
    for (let s = 0; s < steps; s++) {
      const a0 = obs.map((o, i) => {
        const legal = o.mask.map((ok, idx) => ok ? idx : -1).filter(idx => idx >= 0);
        return legal[(i + s) % legal.length];
      });
      const res = await bridge.send({cmd: 'step_batch', actions0: a0, bot1: 'greedy'});
      assert.equal(res.ok, true, res.error || 'step_batch failed');
      obs = res.obs0;
      for (const d of res.dones) if (d) finished++;
      assert.ok(res.rewards0.every(Number.isFinite));
      assert.ok(res.obs0[0].fighters[0].every(Number.isFinite));
    }
    const dt = (performance.now() - t0) / 1000;
    const sps = Math.round((steps * 16) / dt);
    assert.ok(finished > 0, 'at least one 1v1 battle should terminate within 40 steps');
    console.log(`[rl/bridge 1v1] 1 worker x 16 envs: ${sps} env-steps/s (${finished} battles finished)`);
  } finally {
    bridge.close();
  }
});

test('rl/bridge.mjs (6v6) encodes 12 fighter tokens + 13 actions (with switching) and completes full 6v6 matches', async () => {
  const bridge = startBridge(8, 6);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.team_size, 6);
    assert.deepEqual(info.dims, {global: 14, fighter: 72, action: 34, num_fighters: 12, num_actions: 13});

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0[0].fighters.length, 12);
    assert.equal(reset.obs0[0].actions.length, 13);
    assert.equal(reset.obs0[0].mask.length, 13);
    // Active slot cannot switch to self (even if Hunyuan expelled lead on Turn 0!)
    const actSlot = reset.obs0[0].fighters.slice(0, 6).findIndex(f => f[1] === 1);
    assert.ok(actSlot >= 0 && actSlot < 6);
    assert.equal(reset.obs0[0].mask[7 + actSlot], false);

    let obs = reset.obs0;
    let sawSwitchPhase = false;
    let finished = 0;
    for (let s = 0; s < 120; s++) {
      const a0 = obs.map((o, i) => {
        const legal = o.mask.map((ok, idx) => ok ? idx : -1).filter(idx => idx >= 0);
        if (o.global[11] > 0.5) sawSwitchPhase = true;
        // Pick attacking/switch actions deterministically so 6v6 matches finish quickly
        const skillLegal = legal.filter(x => x < 5);
        if (skillLegal.length) return skillLegal[(i + s) % skillLegal.length];
        return legal[(i + s) % legal.length];
      });
      const res = await bridge.send({cmd: 'step_batch', actions0: a0, bot1: 'greedy'});
      assert.equal(res.ok, true, res.error || '6v6 step_batch failed');
      obs = res.obs0;
      for (const d of res.dones) if (d) finished++;
      assert.ok(res.rewards0.every(Number.isFinite));
    }
    assert.ok(sawSwitchPhase, '6v6 battles should enter forced replacement switch phase');
    assert.ok(finished > 0, 'at least one 6v6 battle should finish within 120 steps');
    console.log(`[rl/bridge 6v6] 1 worker x 8 envs: finished=${finished} battles in 120 steps`);
  } finally {
    bridge.close();
  }
});

test('rl/roster.mjs enforces competitive sports restriction pool (限2<=2, 限3<=3) and supports wild mode', () => {
  const {roster} = loadReadyRoster();
  assert.ok(roster.length >= 20, `expected >=20 READY monsters, got ${roster.length}`);
  const l2 = roster.filter(r => r.limit === '限2');
  const l3 = roster.filter(r => r.limit === '限3');
  const open = roster.filter(r => !r.limit);
  assert.ok(l2.length >= 3, 'roster should have >=3 限2 monsters to test cap');
  assert.ok(l3.length >= 4, 'roster should have >=4 限3 monsters to test cap');

  assert.equal(isLegalSelection([...l2.slice(0, 2), ...l3.slice(0, 3), open[0]], 'sports'), true);
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...open.slice(0, 3)], 'sports'), false, '3 限2 illegal in sports');
  assert.equal(isLegalSelection([...l3.slice(0, 4), ...open.slice(0, 2)], 'sports'), false, '4 限3 illegal in sports');
  assert.equal(isLegalSelection([...l2.slice(0, 3), ...l3.slice(0, 3)], 'wild'), true, 'wild mode allows >2 限2');
});

test('rl/bridge.mjs supports --build-mode random (2 suits x 3 titles x 4 archetypes x 6 core resistances)', async () => {
  const bridge = startBridge(4, 6, ['--build-mode', 'random']);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.build_mode, 'random');
    assert.deepEqual(info.build_spaces.suits, ['huangyu_shenlin', 'yingyi_caijue']);
    assert.equal(info.build_spaces.titles.length, 3);
    assert.equal(info.build_spaces.archetypes.length, 4);
    assert.equal(info.build_spaces.resistances.length, 6);

    const reset = await bridge.send({
      cmd: 'reset_batch',
      builds: [
        [
          {suit: 'yingyi_caijue', title: '星光铸就者', archetype: 'atk_spd', primaryRes: '睡眠', secondaryRes: '麻痹'},
          {suit: 'huangyu_shenlin', title: '神话', archetype: 'bulk', primaryRes: '疲惫', secondaryRes: '害怕'},
        ],
      ],
    });
    assert.equal(reset.ok, true);
    const f0 = reset.obs0[0].fighters[0];
    assert.equal(f0[65], 1, 'yingyi_caijue suit bit should be 1');
    assert.ok(f0[66] > 0.95, 'primary 睡眠 resistance feature should be ~1.0');
  } finally {
    bridge.close();
  }
});
