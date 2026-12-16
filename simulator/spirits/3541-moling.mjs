/**
 * #3541 魔灵王·斯摩亚蒂 (effectIcon:847) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-moling-847`）：
 *   1. 首次出战登场时无效对手下次攻击技能，并消除对手回合类效果（若成功消除则令对手下回合陷入害怕）；
 *   2. 自身体力高于 1/2 时回合初以回合类效果的形式使自身当回合回合类效果无法被消除；
 *   3. 自身体力低于 1/2 时当回合自身技能先制 +1 且回合结束时恢复自身最大体力的 1/3。
 * - 专属核心技能 SideEffects (SE #571 延迟炸弹、#1115 消除下弱护盾为多精灵共享，保留在 effects/meta-batch4a.mjs):
 *   - 944:  对手使用攻击技能时受到自身防御、特防总和 {1}% 的百分比伤害
 *   - 1162: {0} 回合内受到攻击有 {1}% 概率使对手陷入 {2}，未触发则抵挡下 {3} 次受到的攻击并减少 {4} 点所受伤害
 *   - 2458: 攻击处于微弱（克制倍数 < 1）时，按微弱损失比例提升自身固伤/百分比伤害
 *   - 2459: 双方交换能力下降/提升状态；若对手处于能力下降则挡下 {0} 次攻击，若自身处于能力提升则增伤 {1}%
 */
import {
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  hasStatUp,
  hasStatDown,
} from '../effects/ops.mjs';
import {
  applyStatusResult,
  engineStatusFromClient,
} from '../statuses.mjs';

const eng = (idx) => engineStatusFromClient(idx);

export function compileMoling847(text) {
  if (!text.includes('首次出战登场时，自身无效对手下次攻击技能') || !text.includes('以回合类效果的形式使自身当回合回合类效果无法被消除')) return null;
  return {
    supported: true,
    families: ['meta-moling-847'],
    assumptions: ['魔灵王·斯摩亚蒂（847）：首次登场挡下 1 次攻击+消回合（成功害怕）；高血回合初回合效果锁防消，低血先+1且回合末回 1/3 体力。'],
    rules: [
      { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'spirit:3541:onEntry' }] },
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'spirit:3541:turnStart' }] },
      { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'spirit:3541:priority' }] },
      { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'spirit:3541:battlePhaseEnd' }] },
    ],
  };
}

export const moling3541 = defineSpirit({
  id: 3541,
  slug: 'moling',
  name: '魔灵王·斯摩亚蒂',
  soulId: 'effectIcon:847',
  coreMoveIds: [31661, 29016, 25940, 31663, 38372],
  families: ['meta-moling-847'],
  assumptions: [
    '魔灵王·斯摩亚蒂（847）：首次登场挡下 1 次攻击+消回合（成功害怕）；高血回合初回合效果锁防消，低血先+1且回合末回 1/3 体力。',
  ],
  soulMatch: (text) => typeof text === 'string'
    && text.includes('首次出战登场时，自身无效对手下次攻击技能')
    && text.includes('以回合类效果的形式使自身当回合回合类效果无法被消除'),
  soulTextIncludes: [
    '首次出战登场时，自身无效对手下次攻击技能',
    '以回合类效果的形式使自身当回合回合类效果无法被消除',
  ],

  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || ctx.approx) return false;
      const st = ensureTraitState(ctx.self);
      if (st['once:molingEntry']) return false;
      st['once:molingEntry'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      // 首次出战登场：无效对手下次攻击技能（不可穿盔，走 blockAttack actsOn:'foe'）
      ctx.self.effects.push({
        id: 847, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
        spec: { op: 'blockAttack', actsOn: 'foe', left: 1 },
      });
      const cleared = ctx.foe ? (ctx.clearRound?.(ctx.foe)?.cleared ?? 0) > 0 : false;
      if (cleared) {
        st['moling:entryFear'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
      }
      return true;
    },

    turnStart(ctx) {
      if (!isPvpBattle(ctx) || ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (st['moling:entryFear']?.a === 1) {
        st['moling:entryFear'].a = 0;
        if (ctx.foe?.hp > 0) applyStatusResult(ctx.foe, 7, null, ctx.log, ctx.self, ctx.random); // 害怕
      }
      if (ctx.self.hp * 2 > ctx.self.maxHp) {
        ctx.self.effects.push({
          id: 847, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
          spec: { op: 'lockRound' },
        });
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['moling:lowHp'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
      }
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || ctx.approx || ctx.self.hp <= 0) return false;
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 3));
        ctx.log(`${ctx.self.name} 低血回合末恢复 ${g} 点体力`);
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 944: 对手使用攻击技能时受到自身防御、特防总和 {1}% 的百分比伤害
    944: {
      shape: 'tp',
      after(c, a, h) {
        h.grantTurn(c.self, 944, a[0], { spec: { op: 'onFoeAttackDefPink', pct: a[1] } });
      },
    },

    // 1162: {0} 回合内受击概率异常，未触发则抵挡次数并减少伤害
    1162: {
      shape: 'tcDnnn',
      after(c, a, h) {
        h.grantTurn(c.self, 1162, a[0], {
          spec: { op: 'hitStatusOrFlatGuard', chance: a[1], statusId: eng(a[2]), hits: a[4], reduce: a[5] },
        });
      },
    },

    // 2458: 微弱攻击按微弱损失比例提升固伤/百分比伤害
    2458: {
      shape: '',
      outgoing(c, _a, h) {
        if ((c.rawFactor ?? 1) < 1) {
          const boost = Math.round((1 - (c.rawFactor ?? 1)) * 100);
          h.grantTurn(c.self, 2458, 1, { spec: { op: 'pinkOutgoingAmp', pct: boost } });
        }
      },
    },

    // 2459: 双方交换能力下降/提升状态；敌有弱挡攻击，己有强增伤
    2459: {
      shape: 'np',
      skillEffect(c, a, h) {
        for (const k of STAT_KEYS) {
          const sv = c.self.stages[k] ?? 0;
          const fv = c.target.stages[k] ?? 0;
          if (sv < fv) {
            c.self.stages[k] = fv;
            c.target.stages[k] = sv;
          }
        }
        if (hasStatDown(c.target)) {
          h.grantTurn(c.self, 2459, null, {
            countBased: true,
            spec: { op: 'blockAttack', actsOn: 'foe', chance: 100, left: a[0] },
          });
        }
        if (hasStatUp(c.self)) {
          h.delayedAura(c, 2459, 1, { op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true });
        }
      },
    },
  },
});

registerSpiritPlugin(moling3541);
