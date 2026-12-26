/**
 * Single-File Spirit Plugin: 3637 不灭地威·萨瑞卡 (effectIcon:928 / 1474)
 *
 * Self-contained module owning 3637's:
 *   - Parameterized soul compiler (`compileSaruika`, supports both 928 threshold=350 and 1474 threshold=340/500)
 *   - Soul primitives (`saruikaTurnStart`, `saruikaDetect`, `saruikaOnHit`)
 *   - Exclusive skill SideEffect (`1351`; shared `1154` / `871` remain in `effects/`)
 */
import {
  defineSpirit,
  registerSpiritPlugin,
  registerSoulCompiler,
  isPvpBattle,
} from '../kernel/index.mjs';
import { addStage } from '../effects/ops.mjs';

const SARUIKA_ID = 3637;

export function compileSaruika(text) {
  const m = text.match(/自身受到的攻击伤害大于(\d+)则恢复自身全部体力[，,;；\s]*自身受到的攻击伤害小于\1则(?:附加|反弹给对手造成)伤害50%的(?:百分比伤害|固定伤害)/);
  if (!m || !text.includes('防御+1')) return null;
  const threshold = Number(m[1]);
  return {
    supported: true,
    families: ['meta-saruika'],
    assumptions: [`萨瑞卡（${threshold}）：回合开始双防/速度各+1且对手各-1；按时点一览 §5.1 第 8 步 GUARD_DETECT（衰弱/坚硬后、强袭/魂印/套装/693 等增伤前基础红伤，可被穿挡伤/水王四泪跳过）判定阈值：存活受攻基础红伤>${threshold}全回复，<${threshold}附加伤害50%的百分比伤害（恰好等于${threshold}两支均不触发）`],
    rules: [
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'saruikaTurnStart' }] },
      { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'saruikaDetect', threshold }] },
      { hook: 'onDamaged', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'saruikaOnHit', threshold }] },
    ],
  };
}

export const saruikaPlugin = defineSpirit({
  id: SARUIKA_ID,
  slug: 'saruika',
  name: '不灭地威·萨瑞卡',
  soulId: 'effectIcon:928',
  coreMoveIds: [32175, 26194, 26195, 32177, 32178],
  families: ['meta-saruika'],

  observe(_f, _ctx, out) {
    out.reflectActive = 0.5;
  },

  primitives: {
    saruikaTurnStart(_node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const stats = ['def', 'spDef', 'spd'];
      for (const k of stats) {
        if (ctx.canStage?.(ctx.self, 1)) addStage(ctx.self, k, 1);
      }
      if (ctx.foe && ctx.foe.hp > 0 && !ctx.blocksStatDown?.(ctx.foe)) {
        for (const k of stats) {
          if (ctx.canStage?.(ctx.foe, -1)) addStage(ctx.foe, k, -1);
        }
      }
      ctx.log?.(`${ctx.self.name} 回合开始：自身防/特防/速+1，对手防/特防/速-1`);
      return true;
    },

    // 时点一览 §5.1 第 8 步 GUARD_DETECT：读取衰弱/坚硬后、强袭/通用/额外增伤前的基础红伤判定阈值
    // 会被水王四泪 / 穿挡伤 (damageSuppress) 跳过；恰好等于阈值两支均不触发。
    saruikaDetect(node, ctx) {
      if (ctx.approx || !isPvpBattle(ctx.state) || ctx.self.hp <= 0) {
        ctx.self._saruikaGuard = null;
        return false;
      }
      const threshold = node.threshold ?? 350;
      const raw = ctx.incoming ?? 0;
      const shiyanNoImmune = (ctx.self.traitState?.['canglan:shiyanTear']?.n ?? 0) >= 4;
      if (ctx.damageSuppress || shiyanNoImmune) {
        ctx.self._saruikaGuard = { suppressed: true, mode: 'none', raw, threshold };
        return false;
      }
      const mode = raw > threshold ? 'heal' : (raw > 0 && raw < threshold ? 'reflect' : 'none');
      ctx.self._saruikaGuard = { suppressed: false, mode, raw, threshold };
      return mode !== 'none';
    },

    // 原文：攻击伤害「大于」阈值回满、「小于」阈值附加伤害 50% 的百分比伤害；恰好等于阈值两支均不触发。
    saruikaOnHit(node, ctx) {
      const guard = ctx.self._saruikaGuard ?? null;
      ctx.self._saruikaGuard = null;
      if (ctx.approx || !isPvpBattle(ctx.state) || ctx.channel != null || ctx.self.hp <= 0) return false;
      const threshold = guard?.threshold ?? node.threshold ?? 350;
      if (guard?.suppressed) {
        ctx.log?.(`${ctx.self.name} 魂印红伤判定被穿挡伤/蚀砚之泪跳过`);
        return false;
      }
      const dmg = ctx.dealt ?? ctx.damageAmount ?? 0;
      const mode = guard
        ? guard.mode
        : (dmg > threshold ? 'heal' : (dmg > 0 && dmg < threshold ? 'reflect' : 'none'));
      const judged = guard ? guard.raw : dmg;
      if (mode === 'heal') {
        const gained = ctx.heal?.(ctx.self, ctx.self.maxHp - ctx.self.hp) ?? 0;
        ctx.log?.(`${ctx.self.name} 受攻基础红伤 ${judged} > ${threshold}（终伤 ${dmg}），恢复全部体力（+${gained}）`);
        return true;
      }
      if (mode === 'reflect' && ctx.foe && ctx.foe.hp > 0) {
        const amt = Math.floor(dmg * 0.5);
        const dealt = ctx.damage(ctx.foe, amt, { channel: 'percent', source: ctx.self });
        ctx.log?.(`${ctx.self.name} 受攻基础红伤 ${judged} < ${threshold}（终伤 ${dmg}），附加 ${dealt} 点百分比伤害`);
        return dealt > 0;
      }
      return false;
    },
  },

  sideEffects: {
    // 1351: 获得{0}点护罩，护罩消失时使对手下{1}次攻击技能无效
    1351: {
      shape: 'nn',
      after(c, a) {
        c.addBarrier(c.self, a[0]);
        c.self.effects.push({
          id: 1351, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self',
          spec: { op: 'onBarrierBreakBlock', hits: a[1] },
        });
        return true;
      },
    },
  },
});

registerSpiritPlugin(saruikaPlugin);
registerSoulCompiler('spirit:3637:soul', compileSaruika, { priority: 200 });
