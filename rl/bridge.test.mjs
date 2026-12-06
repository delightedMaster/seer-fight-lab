import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import readline from 'node:readline';

function startBridge(envs = 16) {
  const proc = spawn(process.execPath, ['rl/bridge.mjs', '--envs', String(envs)], {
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

test('rl/bridge.mjs loads all 7 READY meta monsters, encodes finite tensors, and runs high-throughput batches', async () => {
  const bridge = startBridge(16);
  try {
    const info = await bridge.send({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.equal(info.roster.length, 7);
    assert.deepEqual(info.dims, {global: 12, fighter: 64, action: 32, num_fighters: 2, num_actions: 7});

    const reset = await bridge.send({cmd: 'reset_batch'});
    assert.equal(reset.ok, true);
    assert.equal(reset.obs0.length, 16);
    assert.equal(reset.obs0[0].global.length, 12);
    assert.equal(reset.obs0[0].fighters.length, 2);
    assert.equal(reset.obs0[0].fighters[0].length, 64);
    assert.equal(reset.obs0[0].actions.length, 7);
    assert.equal(reset.obs0[0].actions[0].length, 32);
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
    assert.ok(finished > 0, 'at least one battle should terminate within 40 steps');
    console.log(`[rl/bridge] 1 worker x 16 envs: ${sps} env-steps/s (${finished} battles finished)`);
  } finally {
    bridge.close();
  }
});
