/**
 * #3056 圣甲·盖亚 (effectIcon:410) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，meta-gaia-410）：
 *   1. 仅战斗阶段内受致死伤害死亡时（100 级）立即附加等同当回合所受技能伤害（含致死一击、未截断溢出）的真实伤害，
 *      然后若对手体力为 0 则自身恢复 1 点体力（原文仅在死亡分支内，存活击杀不回血）；
 *   2. 使用技能后每回合结束恢复 1/3 最大体力。
 * - 专属核心技能 SideEffects:
 *   - 826: 击败对手时为下只出战精灵随机附加异常
 *   - 859: 吸取能力提升，成功则扣减最大体力百分比
 *   - 901: 消除回合类效果，成功则提升自身能力 (skillEffect)
 */
import {
  defineSpirit,
  registerSpiritPlugin,
  registerStayStateKeys,
} from '../kernel/index.mjs';

registerStayStateKeys(['flag:gaiaActed']);
import { applyChanneledDamage } from '../effects/ops.mjs';
import { STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient } from '../statuses.mjs';
import { STATUS_LISTS } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';

const eng = (idx) => engineStatusFromClient(idx);
const RANDOM_STATUS_IDS = STATUS_LISTS[176].names.map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)));

export const GAIA_410_ASSUMPTION = '圣甲·盖亚（410）：仅战斗阶段内受致死伤害死亡时（100 级）立即附加等同当回合所受技能伤害（含致死一击、未截断溢出）的真实伤害，然后若对手体力为 0 则自身恢复 1 点体力（原文仅在死亡分支内，存活击杀不回血）；使用技能后每回合结束恢复 1/3。';

function clearRoundEffects(c) {
  const r = c.clearRound(c.target);
  if (r.blocked) c.log(`${c.target.name} 的回合类效果受保护，消除失败`);
  else if (r.cleared === 0) c.log(`${c.target.name} 没有可消除的回合类效果`);
  else c.log(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
  return !r.blocked && r.cleared > 0;
}

export function compileGaiaSoul(text) {
  if (!text.includes('自身于战斗阶段内') || !text.includes('恢复1点体力') || !text.includes('最大体力的1/3')) return null;
  const rules = [
    {
      hook: 'onKo',
      if: [{ op: 'affectedBoss', value: 0 }, { op: 'minLevel', level: 100 }],
      then: [{ op: 'gaiaDeathReflect' }],
    },
    { hook: 'afterSkill', op: 'flagSet', key: 'gaiaActed' },
    {
      hook: 'turnEnd',
      if: [{ op: 'flag', key: 'gaiaActed' }],
      then: [{ hook: 'turnEnd', op: 'heal', fraction: 3 }],
    },
  ];
  return { supported: true, rules, families: ['meta-gaia-410'], assumptions: [GAIA_410_ASSUMPTION] };
}

export const compileGaia410 = compileGaiaSoul;

export const shengjiaGaia3056 = defineSpirit({
  id: 3056,
  slug: 'shengjia-gaia',
  name: '圣甲·盖亚',
  soulId: 'effectIcon:410',
  coreMoveIds: [19366, 24779, 24780, 19368, 19369],
  soulTextIncludes: ['自身于战斗阶段内', '恢复1点体力', '最大体力的1/3'],
  families: ['meta-gaia-410'],
  state: {
    stay: ['flag:gaiaActed'],
  },
  assumptions: [GAIA_410_ASSUMPTION],
  compilerPriority: 200,

  observe(f, _ctx, out) {
    out.reflectActive = (f.level ?? 100) >= 100 ? 1 : 0;
    out.s0 = f.traitState?.['flag:gaiaActed'] ? 1 : 0;
  },

  primitives: {
    // 圣甲·盖亚 (410): 死亡时反弹当回合所受技能伤害的真伤，若击杀对手则恢复 1 点体力
    gaiaDeathReflect(_node, ctx) {
      if (ctx.approx) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (self.hp > 0 || (self.level ?? 100) < 100 || !foe || foe.hp <= 0) return false;
      // 原文「自身于战斗阶段内受到致死伤害且死亡时」：回合开始/回合结束阶段的死亡不触发
      if (ctx.state && ctx.state.inBattlePhase === false) return false;
      // 战斗阶段行动中按时点一览 §5.1 (L380) 延后至「机盖弹伤」节点（晚于行动后/行动结束时、早于死亡结算时点），
      // 避免攻击方后续 afterAttack 固伤在机盖回 1 血后错误补刀。
      if (ctx.state?._deferGaiaReflect) {
        ctx.state._pendingGaiaReflect ??= [];
        if (!ctx.state._pendingGaiaReflect.includes(self)) ctx.state._pendingGaiaReflect.push(self);
        return false;
      }
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      const dmg = self.roundSkillDmg?.r === roundNum ? self.roundSkillDmg.n : (self.roundDmg?.r === roundNum ? self.roundDmg.n : 0);
      if (!(dmg > 0)) return false;
      const dealt = applyChanneledDamage(ctx, foe, dmg, 'trueDamage');
      ctx.log(`${self.name} 死亡反击，附加 ${dealt} 点真实伤害`);
      if (foe.hp <= 0) {
        const gained = typeof ctx.heal === 'function'
          ? ctx.heal(self, 1, { allowZeroHp: true })
          : 0;
        if (gained > 0) {
          ctx.log(`${self.name} 反击击败对手，主动恢复 ${gained} 点体力`);
        } else {
          ctx.log(`${self.name} 反击击败对手，但体力恢复受阻未能恢复 1 点体力`);
        }
      }
      return true;
    },
  },

  soulRules: [
    {
      hook: 'onKo',
      if: [{ op: 'affectedBoss', value: 0 }, { op: 'minLevel', level: 100 }],
      then: [{ op: 'gaiaDeathReflect' }],
    },
    { hook: 'afterSkill', op: 'flagSet', key: 'gaiaActed' },
    {
      hook: 'turnEnd',
      if: [{ op: 'flag', key: 'gaiaActed' }],
      then: [{ hook: 'turnEnd', op: 'heal', fraction: 3 }],
    },
  ],

  sideEffects: {
    // 859: 吸取能力提升，成功则扣减最大体力百分比
    859: (h) => ({
      shape: 'f',
      label: '吸取能力提升，成功则扣减最大体力百分比',
      hooks: ['skillEffect'],
      apply(c, a) {
        const got = takeFoeUp({ ...c, h });
        const removedCount = Object.keys(got).length;
        if (!removedCount) return false;
        procStatUpClearedAuras(c.target, c.self, removedCount, c);
        const n = h.applyPink(c, c.target, c.target.maxHp / a[0]);
        c.log(`${c.target.name} 失去 ${n} 点体力`);
        return true;
      },
    }),

    // 826: 击败对手时为下只出战精灵随机附加异常
    826: (h) => ({
      shape: 'n',
      label: '击败对手时为下只出战精灵随机附加异常',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
        const count = Math.max(1, Math.min(RANDOM_STATUS_IDS.length, a[0]));
        const picks = h.pickSome(RANDOM_STATUS_IDS, count, c.random);
        if (c.state) {
          const side = c.side ?? c.state.fighters?.indexOf(c.self);
          if (side != null && side >= 0) {
            if (!c.state.pendingNextEntryStatuses) c.state.pendingNextEntryStatuses = [];
            c.state.pendingNextEntryStatuses.push({ targetSide: 1 - side, statusIds: picks });
          }
        }
        const names = picks.map((id) => STATUS_DEFS[id]?.name ?? `异常${id}`).join('、');
        c.log(`击败对手，对方下只出战精灵将陷入${names}`);
        return true;
      },
    }),

    // 901: 消除回合类效果，成功则提升自身能力
    901: (h) => ({
      shape: 'vvvvvv',
      label: '消除回合类效果，成功则提升自身能力',
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!clearRoundEffects(c)) return false;
        return h.applyStageVector(c, c.self, a.slice(0, 6));
      },
    }),
  },
});

registerSpiritPlugin(shengjiaGaia3056);
