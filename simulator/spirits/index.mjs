/**
 * Autonomous Spirit Plugins Entry (`simulator/spirits/index.mjs`).
 *
 * Imported once by `simulator/engine.mjs`.
 * Each single-file spirit plugin (`simulator/spirits/<id>-<slug>.mjs`) calls
 * `registerSpiritPlugin(defineSpirit({...}))` on import — no edits required in
 * `engine.mjs`, `traits/primitives.mjs`, `souls/compile.mjs`, or `effects/conditional.mjs`.
 */

// Concrete single-file spirit plugins will be imported here as they are added or migrated.
export { listSpiritPlugins, getSpiritPlugin } from '../kernel/spirit-plugin.mjs';
