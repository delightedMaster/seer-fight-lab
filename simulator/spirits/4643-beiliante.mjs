/**
 * #4643 蓓丽安特 (effectIcon:1844) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 战斗开始开启星执（默认记录最高控制类异常抗性，缺省睡眠 id 8）；
 *   2. 自身受控或阵亡化身为「星执者」（初始能量 = 最大体力，队友阵亡 +300）；
 *   3. 队友使用技能后消耗 15%（至少 150）能量造成真实伤害；
 *   4. 回合结束消耗 15%（至少 150）能量恢复体力；
 *   5. 自身/在场精灵异常状态全转化为星赐。
 * - 专属核心技能 SideEffects:
 *   - 1203: 造成伤害低于 {0} 则下 {1} 次技能先制 +{2} (from meta-batch6.mjs)
 *   - 1654: 击败对手则对手下只登场精灵首次技能附加效果失效 (from meta-batch2b.mjs)
 *   - 1908: {0}% 受到自身最大体力 1/{1} 百分比伤害，未触发则造成对手最大体力 1/{3} 百分比伤害 (from meta-batch2b.mjs)
 *   - 2102: {0} 回合内使用技能后 {1}% 随机附加 {2} 种弱化类异常 (from meta-batch2b.mjs)
 *   - 2167: 消除对手异常并使对手陷入 2 回合记录异常；若为控制类吸取对手 1/{0} 体力，否则 {1} 回合封属性技能 (from meta-batch2b.mjs)
 *   - 2168: {0} 回合内若记录异常为控制类附加 {1} 点固定伤害并等量回血，否则附加 {1} 点真实伤害 (from meta-batch2b.mjs)
 *   - 2169: 若记录异常为控制类全属性 +{0}*2，否则全属性 +{0} 且 {1} 回合全属性不低于当前值 (lockStatUp) (from meta-batch2b.mjs)
 */
import {
  defineSpirit,
  registerSpiritPlugin,
} from '../kernel/index.mjs';
import {
  STATUS_DEFS,
  applyStatus,
} from '../statuses.mjs';

export const BELIANTE_1844_ASSUMPTION = '蓓丽安特（1844）：战斗开始开启星执（默认记录睡眠转 3 回合星赐）；阵亡化身为星执者（初始能量=最大体力，队友阵亡+300，技能后耗 15% 至少 150 造真伤，回合末耗 15% 至少 150 回血，异常全转星赐）。';

const roll = (c, p) => c.random() * 100 < p;

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export function starRecordedStatus(state, side) {
  return state?.sideState?.[side]?.starKeeper?.recordedStatusId ?? 8; // 默认记录睡眠 (id 8, 控制类)
}

export function compileBelianteSoul(text) {
  if (!text.includes('星执者') || !text.includes('解放星执')) return null;
  const rules = [
    { hook: 'onBattleStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteEntry' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteOnKo' }] },
  ];
  return { supported: true, rules, families: ['meta-beliante-1844'], assumptions: [BELIANTE_1844_ASSUMPTION] };
}

export const beliante4643 = defineSpirit({
  id: 4643,
  slug: 'beiliante',
  name: '蓓丽安特',
  soulId: 'effectIcon:1844',
  coreMoveIds: [37349, 28723, 28722, 37352, 37353, 28721, 37350, 37351],
  soulMatch: (text) => typeof text === 'string' && text.includes('星执者') && text.includes('解放星执'),
  soulTextIncludes: ['星执者', '解放星执'],
  families: ['meta-beliante-1844'],
  assumptions: [BELIANTE_1844_ASSUMPTION],
  compilerPriority: 200,

  primitives: {
    // =================== 蓓丽安特 (1844) ===================
    belianteEntry(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      if (!ss.starKeeper) {
        // 战斗开始记录自身最高控制类异常抗性项（读取 resistance.primary，默认睡眠 id 8）
        let recId = 8;
        const primName = ctx.self.resistance?.primary;
        if (primName) {
          const found = Object.entries(STATUS_DEFS).find(([, def]) => def?.name === primName);
          if (found) recId = Number(found[0]);
        }
        ss.starKeeper = { active: false, recordedStatusId: recId, energy: 0 };
        ctx.self._starConvertStatus = recId;
        ctx.log(`${ctx.self.name} 战斗开始开启「星执」（记录控制类异常：${STATUS_DEFS[recId]?.name ?? '睡眠'}）`);
      }
      return true;
    },

    belianteOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0 || !ctx.state) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      const energy = ctx.self.maxHp;
      ctx.self.vanished = true;
      ss.starKeeper = {
        active: true,
        recordedStatusId: ss.starKeeper?.recordedStatusId ?? 8,
        energy,
      };
      ctx.log(`${ctx.self.name} 被击败，解放星执化身为「星执者」（初始能量 ${energy}）`);
      return true;
    },
  },

  soulRules: [
    { hook: 'onBattleStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteEntry' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteOnKo' }] },
  ],

  sideEffects: {
    // 1203: 造成伤害低于 {0} 则下 {1} 次技能先制 +{2}
    1203: (h) => ({
      shape: 'nnn',
      hooks: ['afterAttack'],
      apply(c, a) {
        if ((c.dealt ?? 0) < a[0]) {
          h.delayedAura(c, 1203, a[1], { op: 'priority', a: a[2] });
          c.log(`${c.self.name} 伤害低于 ${a[0]}，下 ${a[1]} 次技能先制 +${a[2]}`);
        }
      },
    }),

    // 1654: 击败对手则对手下只登场精灵首次技能附加效果失效
    1654: () => ({
      shape: 'n',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
          const side = c.side ?? c.state.fighters.indexOf(c.self);
          if (side >= 0) {
            ensureSideState(c.state, side).foeNextNoEffect = a[0];
            c.log(`${c.self.name} 击败对手，对手下只登场精灵首次技能附加效果失效`);
          }
        }
      },
    }),

    // 1908: {0}% 受到自身最大体力 1/{1} 百分比伤害，未触发则造成对手最大体力 1/{3} 百分比伤害
    1908: (h) => ({
      shape: 'cfcf',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (roll(c, a[0])) {
          const lost = c.damage(c.self, Math.floor(c.self.maxHp / a[1]), { channel: 'percent', source: c.self });
          c.log(`${c.self.name} 承受自身最大体力 1/${a[1]}（${lost} 点）百分比伤害`);
        } else {
          const dealt = h.applyPink(c, c.target, Math.floor(c.self.maxHp / a[3]));
          c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
        }
      },
    }),

    // 2102: {0} 回合内使用技能后 {1}% 随机附加 {2} 种弱化类异常
    2102: (h) => ({
      shape: 'tcn',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 2102, a[0], {
          spec: { op: 'customSkillAura', kind: 'randomWeakStatus', chance: a[1], count: a[2] },
        });
        c.log(`${c.self.name} ${a[0]} 回合内使用技能后 ${a[1]}% 随机附加 ${a[2]} 种弱化类异常`);
      },
    }),

    // 2167: 消除对手异常并陷入记录异常；若控制类吸血，否则封属性技能
    2167: (h) => ({
      shape: 'ft',
      hooks: ['afterAttack'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const recId = starRecordedStatus(c.state, side);
        const recDef = STATUS_DEFS[recId];
        if (c.target.statuses?.length && recDef) {
          c.target.statuses = [];
          applyStatus(c.target, recId, 2, c.log, c.self, false, c.random, { convert: true });
        }
        if (recDef?.control) {
          const { removed, gained } = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
          h.logDrain(c, removed, gained);
        } else {
          h.grantTurn(c.target, 2167, a[1], { spec: { op: 'blockStatus', chance: 100 } });
          c.log(`${c.target.name} ${a[1]} 回合内属性技能无效`);
        }
      },
    }),

    // 2168: 附加固伤+回血或真伤
    2168: (h) => ({
      shape: 'tn',
      hooks: ['afterAttack'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const isCtrl = Boolean(STATUS_DEFS[starRecordedStatus(c.state, side)]?.control);
        h.grantTurn(c.self, 2168, a[0], {
          spec: { op: 'customSkillAura', kind: isCtrl ? 'fixedAndHeal' : 'trueDmg', amount: a[1] },
        });
        c.log(`${c.self.name} ${a[0]} 回合内附加 ${a[1]} 点${isCtrl ? '固定伤害并等量回血' : '真实伤害'}`);
      },
    }),

    // 2169: 强化全属性，非控则附加 lockStatUp
    2169: (h) => ({
      shape: 'dt',
      hooks: ['afterAttack'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const isCtrl = Boolean(STATUS_DEFS[starRecordedStatus(c.state, side)]?.control);
        h.buffAll(c, isCtrl ? a[0] * 2 : a[0], c.self);
        if (!isCtrl) {
          c.self.effects.push({ id: 821, kind: 'round', turns: a[1], hits: null, shield: null, bind: 'self' });
          h.grantTurn(c.self, 2169, a[1], { spec: { op: 'lockStatUp' } });
        }
      },
    }),
  },
});

registerSpiritPlugin(beliante4643);
