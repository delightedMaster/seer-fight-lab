/**
 * Autonomous Spirit Plugins Entry (`simulator/spirits/index.mjs`).
 *
 * Imported once by `simulator/engine.mjs` and `simulator/souls/compile.mjs`.
 * Each single-file spirit plugin (`simulator/spirits/<id>-<slug>.mjs`) calls
 * `registerSpiritPlugin(defineSpirit({...}))` on import — no edits required in
 * `engine.mjs`, `traits/primitives.mjs`, `souls/compile.mjs`, or `effects/conditional.mjs`.
 */
import './3788-hunyuan-tianzun.mjs';
import './4762-zhakesi.mjs';

export { listSpiritPlugins, getSpiritPlugin } from '../kernel/spirit-plugin.mjs';
