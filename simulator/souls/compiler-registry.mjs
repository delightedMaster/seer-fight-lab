/**
 * Extensible Soul Compiler Registry (`simulator/souls/compiler-registry.mjs`).
 *
 * Replaces repetitive hardcoded `compileMetaBatchNSoul` cascades in `compile.mjs`.
 * New spirit batches (Batch 15+) simply call `registerSoulCompiler('meta-batch15', fn)`.
 */

/** @type {Array<{id: string, priority: number, order: number, fn: (text: string) => Object | null}>} */
const COMPILERS = [];
let nextOrder = 0;

/**
 * Register (or replace by id) a soul text compiler.
 * Lower `priority` runs first; ties preserve registration order.
 * @param {string} id
 * @param {(text: string) => Object | null} fn
 * @param {{priority?: number}} [opts]
 */
export function registerSoulCompiler(id, fn, { priority = 200 } = {}) {
  if (typeof id !== 'string' || !id) throw Error('Soul compiler id must be a non-empty string');
  if (typeof fn !== 'function') throw Error(`Soul compiler '${id}' must be a function`);
  const idx = COMPILERS.findIndex(c => c.id === id);
  const order = idx >= 0 ? COMPILERS[idx].order : nextOrder++;
  const entry = { id, priority, order, fn };
  if (idx >= 0) COMPILERS[idx] = entry;
  else COMPILERS.push(entry);
  COMPILERS.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
}

/**
 * Unregister a soul compiler by id (mainly for isolated tests).
 * @param {string} id
 * @returns {boolean}
 */
export function unregisterSoulCompiler(id) {
  const idx = COMPILERS.findIndex(c => c.id === id);
  if (idx < 0) return false;
  COMPILERS.splice(idx, 1);
  return true;
}

/**
 * Try each registered compiler in priority order; returns the first non-null compiled result.
 * @param {string} text Normalized soul description text
 * @returns {Object | null}
 */
export function runRegisteredSoulCompilers(text) {
  for (let i = 0; i < COMPILERS.length; i++) {
    const compiled = COMPILERS[i].fn(text);
    if (compiled) return compiled;
  }
  return null;
}

/**
 * List registered soul compiler ids in execution order.
 * @returns {string[]}
 */
export function listSoulCompilers() {
  return COMPILERS.map(c => c.id);
}
