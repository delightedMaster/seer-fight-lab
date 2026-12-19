/**
 * Single-File Autonomous Spirit Plugin: #3673 艾夏拉 (effectIcon:959)
 *
 * Self-contained module owning 3673's:
 *   - Soul matching (`常之罚` & `常之劫` & `常之惩`, boss无效) & AST rules:
 *       · 常之罚: 先手通用增伤 +50% / 后手通用减伤 -50%（加算）
 *       · 常之劫: 回合开始对手有强化则消强→成功睡眠；无强化则当回合先制 +1
 *       · 常之惩: 战斗阶段结束若自身体力为 0，双消对手回合类与能力提升（走 `clearFoeStatUps`），
 *                 任意一项成功则令对手睡眠
 *   - RuleCenter channel:
 *       `ALLOW_FAINTED_BATTLE_PHASE_END` -> `isPvpBattle(state) && fighter?.monsterId === 3673 && Boolean(fighter.traits?.length)`
 *   - Exclusive skill SideEffect ONLY (1): `1365`
 *     (shared SEs `191, 1322, 1235, 1283, 971, 843, 58, 697, 699, 180, 1359, 795, 928, 679, 1163`
 *      and `529` stay in their shared modules)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
} from '../kernel/index.mjs';
import { PRIMITIVES } from '../traits/primitives.mjs';
import { clearFoeStatUps } from '../effects/ops.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

const AISHALA_ID = 3673;
const AISHALA_SOUL_ID = 'effectIcon:959';

const eng = (idx) => engineStatusFromClient(idx);

export const AISHALA_959_ASSUMPTION = '艾夏拉（959）：常之惩在自身阵亡时结算，消除对手回合类效果与能力提升并令其睡眠（1v1 中对手存活即分出胜负，6v6 下衔接队友登场）。';

export const aishala3673 = defineSpirit({
  id: AISHALA_ID,
  slug: 'aishala',
  name: '艾夏拉',
  soulId: AISHALA_SOUL_ID,
  coreMoveIds: [32341, 32340, 32336, 26275, 26274, 32339],
  soulTextIncludes: ['常之罚', '常之劫', '常之惩'],
  families: ['meta-aishala-959'],
  assumptions: [AISHALA_959_ASSUMPTION],
  compilerPriority: 200,

  rules: {
    [RULE_CHANNELS.ALLOW_FAINTED_BATTLE_PHASE_END]: {
      priority: 10,
      fn: ({ fighter, state, firstActorKilled }) =>
        !firstActorKilled && isPvpBattle(state) && fighter?.monsterId === AISHALA_ID && Boolean(fighter.traits?.length),
    },
  },

  soulRules: [
    {
      hook: 'modifyOutgoing',
      if: [{ op: 'affectedBoss', value: 0 }, { op: 'movedFirst', value: true }],
      then: [{ op: 'mulOutgoing', pct: 50 }],
    },
    {
      hook: 'modifyIncoming',
      if: [{ op: 'affectedBoss', value: 0 }, { op: 'movedFirst', value: false }],
      then: [{ op: 'mulIncoming', pct: -50, additive: true }],
    },
    {
      hook: 'turnStart',
      if: [{ op: 'affectedBoss', value: 0 }, { op: 'hasStatus', who: 'foe', kind: 'statUp' }],
      then: [
        { op: 'clearEffect', target: 'foe', what: 'statUp' },
        {
          if: [{ op: 'previousTriggered' }],
          then: [{ op: 'inflict', target: 'foe', status: '睡眠', chance: 100 }],
        },
      ],
      else: [
        {
          if: [{ op: 'affectedBoss', value: 0 }],
          then: [
            { duration: 'thisTurn', actions: [{ hook: 'priority', op: 'addPriority', n: 1 }] },
          ],
        },
      ],
    },
    {
      hook: 'battlePhaseEnd',
      if: [{ op: 'affectedBoss', value: 0 }],
      then: [{ op: 'aishalaDeathPunish' }],
    },
  ],

  primitives: {
    // 艾夏拉 (959) 常之惩：死亡回合战斗阶段末消除对手回合类效果和能力提升，消除任一项成功则令对手睡眠
    // 使用 clearFoeStatUps 遵守 blocksClearStatUp / 锁强保护，并立即触发 procStatUpClearedAuras + procSpecStatUpCleared
    aishalaDeathPunish(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureTraitState(ctx.self);
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (st['aishala:deathPunished']?.b === roundNum) return false;
      st['aishala:deathPunished'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
      const foe = ctx.foe;
      if (!foe || foe.hp <= 0) return false;
      const r = ctx.clearRound ? ctx.clearRound(foe) : { cleared: 0, blocked: false };
      const clearedRound = !r.blocked && r.cleared > 0;
      const upRes = clearFoeStatUps(ctx, foe);
      const clearedUp = !upRes.blocked && upRes.changed;
      if (clearedRound) ctx.log?.(`${foe.name} 的 ${r.cleared} 个回合类效果被消除`);
      if (clearedUp) ctx.log?.(`${foe.name} 的能力提升被清除`);
      if (!clearedRound && !clearedUp) return false;
      return PRIMITIVES.inflict({ op: 'inflict', target: 'foe', status: '睡眠', chance: 100 }, ctx);
    },
  },

  sideEffects: {
    // 1365 (净灵咒): 命中后概率异常，已损体力按比例提升概率
    1365: {
      shape: 'cDpp',
      label: '命中后概率异常，已损体力按比例提升概率',
      hooks: ['afterAttack'],
      apply(c, a) {
        const lostPct = Math.floor(((c.self.maxHp - c.self.hp) * 100) / c.self.maxHp);
        const steps = a[2] > 0 ? Math.floor(lostPct / a[2]) : 0;
        const baseChance = Math.min(100, a[0] + steps * a[3]);
        if (!rollStatusChance(c, baseChance)) {
          c.log?.(`异常未触发（基础概率 ${baseChance}%）`);
          return false;
        }
        return putStatus(c, 'foe', eng(a[1]));
      },
    },
  },
});

registerSpiritPlugin(aishala3673, { replace: true });
