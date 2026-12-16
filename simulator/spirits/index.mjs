/**
 * Autonomous Spirit Plugins Entry (`simulator/spirits/index.mjs`).
 *
 * Imported once by `simulator/engine.mjs` and `simulator/souls/compile.mjs`.
 * Each single-file spirit plugin (`simulator/spirits/<id>-<slug>.mjs`) calls
 * `registerSpiritPlugin(defineSpirit({...}))` on import — no edits required in
 * `engine.mjs`, `traits/primitives.mjs`, `souls/compile.mjs`, or `effects/conditional.mjs`.
 */
import './3056-shengjia-gaia.mjs';
import './3425-oscar.mjs';
import './3432-keerhuode.mjs';
import './3507-cangyueying.mjs';
import './3541-moling.mjs';
import './3577-guangtang-inkalos.mjs';
import './3637-saruika.mjs';
import './3741-kubesa.mjs';
import './3788-hunyuan-tianzun.mjs';
import './4163-peitefeide.mjs';
import './4358-jieteluo.mjs';
import './4622-xituo.mjs';
import './4633-kelaolifei.mjs';
import './4643-beiliante.mjs';
import './4677-starsoul.mjs';
import './4717-younasi.mjs';
import './4732-pishen.mjs';
import './4762-zhakesi.mjs';
import './4766-miezhan-gaia.mjs';
import './4797-ds001.mjs';
import './4903-dilu.mjs';
import './4946-leiyi.mjs';

export { listSpiritPlugins, getSpiritPlugin } from '../kernel/spirit-plugin.mjs';
