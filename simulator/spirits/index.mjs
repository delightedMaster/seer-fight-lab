/**
 * Autonomous Spirit Plugins Entry (`simulator/spirits/index.mjs`).
 *
 * Imported once by `simulator/engine.mjs` and `simulator/souls/compile.mjs`.
 * Each single-file spirit plugin (`simulator/spirits/<id>-<slug>.mjs`) calls
 * `registerSpiritPlugin(defineSpirit({...}))` on import — no edits required in
 * `engine.mjs`, `traits/primitives.mjs`, `souls/compile.mjs`, or `effects/conditional.mjs`.
 */
import './3056-shengjia-gaia.mjs';
import './3291-xinghuang.mjs';
import './3311-shengguang-lingshen.mjs';
import './3407-gelaonsi.mjs';
import './3414-suolunsen.mjs';
import './3425-oscar.mjs';
import './3432-keerhuode.mjs';
import './3507-cangyueying.mjs';
import './3516-laiyinhate.mjs';
import './3524-qiaolienide.mjs';
import './3541-moling.mjs';
import './3550-tianqidijun.mjs';
import './3577-guangtang-inkalos.mjs';
import './3586-inkalos.mjs';
import './3613-moruier.mjs';
import './3637-saruika.mjs';
import './3673-aishala.mjs';
import './3711-shengguang-monika.mjs';
import './3739-maluodisi.mjs';
import './3740-canglan.mjs';
import './3741-kubesa.mjs';
import './3788-hunyuan-tianzun.mjs';
import './3847-tianxundao.mjs';
import './3886-keerde.mjs';
import './3896-gamma.mjs';
import './3986-qiling-yuanshen.mjs';
import './4000-weiershi.mjs';
import './4004-gelaorui.mjs';
import './4125-leonida.mjs';
import './4126-wulanuosi.mjs';
import './4163-peitefeide.mjs';
import './4186-qiaotelude.mjs';
import './4258-huanyuan.mjs';
import './4354-sate.mjs';
import './4355-zhongmodatianshi.mjs';
import './4358-jieteluo.mjs';
import './4421-zhaoyun.mjs';
import './4444-bailuo.mjs';
import './4468-yingzheng.mjs';
import './4500-wuxinchan.mjs';
import './4510-weiyue.mjs';
import './4554-xieyan.mjs';
import './4586-kongyuan.mjs';
import './4599-suojiedeer.mjs';
import './4622-xituo.mjs';
import './4633-kelaolifei.mjs';
import './4643-beiliante.mjs';
import './4644-keleifude.mjs';
import './4648-lusiwang.mjs';
import './4661-wuwei.mjs';
import './4676-misitike.mjs';
import './4677-starsoul.mjs';
import './4712-longyan.mjs';
import './4717-younasi.mjs';
import './4732-pishen.mjs';
import './4749-kenzhate.mjs';
import './4761-liumeng.mjs';
import './4762-zhakesi.mjs';
import './4766-miezhan-gaia.mjs';
import './4797-ds001.mjs';
import './4800-wujishengwu.mjs';
import './4808-mixiuli.mjs';
import './4840-xingli.mjs';
import './4853-meiheweite.mjs';
import './4903-dilu.mjs';
import './4911-aiouliya.mjs';
import './4921-tiantang.mjs';
import './4930-dihuangkaijia.mjs';
import './4942-akexiya.mjs';
import './4946-leiyi.mjs';
import './4947-bumie-gaia.mjs';
import './4950-dihuangzhirong.mjs';
import './4971-huangyueying.mjs';
import './4995-xuanwu.mjs';
import './5000-shengling-puni.mjs';
import './13311-shengguang-sp.mjs';

export { listSpiritPlugins, getSpiritPlugin } from '../kernel/spirit-plugin.mjs';
