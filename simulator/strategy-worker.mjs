import {rolloutCells} from './strategy.mjs';

async function handle(message, post) {
  const {id, state, data, options, pairs} = message;
  let lastYield = 0;
  try {
    const partial = await rolloutCells(state, data, {
      ...options,
      pairs,
      onProgress: progress => post({id, progress}),
      // Yield about once a frame so a long cell can paint progress, without a timer between every cell.
      yieldControl: () => {
        const now = performance.now();
        if (now - lastYield < 16) return Promise.resolve();
        lastYield = now;
        return new Promise(resolve => setTimeout(resolve, 0));
      },
    });
    post({id, partial});
  } catch (error) {
    post({id, error: error.message || String(error)});
  }
}

const inBrowserWorker = typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope;
if (inBrowserWorker) {
  self.onmessage = event => handle(event.data, message => self.postMessage(message));
} else if (typeof process !== 'undefined' && process.versions?.node) {
  const {parentPort} = await import('node:worker_threads');
  if (parentPort) {
    parentPort.on('message', message => handle(message, reply => parentPort.postMessage(reply)));
    parentPort.postMessage({ready: true});
  }
}
