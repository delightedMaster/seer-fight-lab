// Meta Top 30 Awakening / Bond / Optimal-Loadout Batch 6 skill SideEffects (32 effects):
// 736, 789, 1203, 1289, 1347, 1414, 1431, 1485, 1558, 1665, 1784, 1909, 1932, 2195, 2222,
// 2319, 2342, 2345, 2350, 2353, 2358, 2359, 2360, 2361, 2365, 2380, 2427, 2428, 2429, 2488, 2492, 2498.
import {
  STAT_KEYS, applyOutgoingAmp, breakShield, clearFoeStatUps, clearStageSign, addStage, hasStatUp, hasStatDown, clearMoveSlotsPp,
} from './ops.mjs';
import {reverseStatUps} from '../kernel/stage-pipeline.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';

export const META_BATCH6_SHAPES = {
  // 乔列尼德(觉) (3524)
  1289: 'n',
  // 共享 SE（原 4000 批次；专属 2488/2492/2498 已迁至 spirits/4000-weiershi.mjs）
  1347: 'D',
  // 共享 SE（原 4186 批次；专属已迁至 spirits/4186-qiaotelude.mjs）
  1414: 'D',
  // 伽玛星魂(绊) (3896)
  1784: 't',
  // 战之狂热·英卡洛斯 (3586)
  2350: 'p',
  2353: 'p',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

export function buildMetaBatch6(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // =================== 乔列尼德(觉) (3524) ===================
    1289: after((c, a) => {
      // 双倍弹弱（实测弹弱不受锁弱化影响）
      const drops = {};
      for (const k of STAT_KEYS) {
        if ((c.self.stages?.[k] ?? 0) < 0) drops[k] = c.self.stages[k];
      }
      if (!Object.keys(drops).length) return;
      clearStageSign(c.self, 'down');
      let appliedAny = false;
      if (!c.blocksStatDown?.(c.target) && c.canStage(c.target, -1)) {
        for (const [k, v] of Object.entries(drops)) {
          const prev = c.target.stages[k];
          addStage(c.target, k, v * 2);
          if (c.target.stages[k] !== prev) appliedAny = true;
        }
      }
      if (appliedAny) {
        h.grantTurn(c.target, 1289, null, {hits: a[0], spec: {op: 'blockAttack'}});
        h.grantTurn(c.target, 1289, null, {hits: a[0], spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 双倍反馈能力下降成功，${c.target.name} 下 ${a[0]} 次技能无效`);
      }
    }),

    // =================== 共享 SE（原 4000 批次；专属 2488/2492/2498 已迁至 spirits/4000-weiershi.mjs） ===================
    1347: after((c, a) => {
      if (!hasStatUp(c.target)) return;
      if (c.blocksClearStatUp?.(c.target)) {
        c.log(`${c.target.name} 的能力提升受到保护，无法被反转或消除`);
        return;
      }
      const rev = reverseStatUps(c, c.target, { respectLock: true });
      if (rev.changed) {
        c.log(`${c.self.name} 反转了 ${c.target.name} 的能力提升状态`);
        const sid = eng(a[0]);
        if (sid) putStatus(c, 'foe', sid, null);
        return;
      }
      if (clearFoeStatUps(c, c.target).changed) {
        c.log(`${c.self.name} 反转失败，改为消除 ${c.target.name} 的能力提升状态`);
      }
    }),

    // =================== 共享 SE（原 4186 批次；专属已迁至 spirits/4186-qiaotelude.mjs） ===================
    1414: {hooks: ['skillEffect'], apply(c, a) {
      const r1 = c.clearRound(c.self).cleared > 0;
      const r2 = c.clearRound(c.target).cleared > 0;
      if (r1 || r2) {
        const sid = eng(a[0]);
        if (sid) {
          putStatus(c, 'self', sid, null);
          putStatus(c, 'foe', sid, null);
        }
      }
    }},

    // =================== 伽玛星魂(绊) (3896) ===================
    1784: after((c, a) => {
      // 实测：非先出手（对手本回合不再行动）时延续到下回合；通用挡伤（可被穿盔）
      const turns = c.movedFirst !== true ? a[0] + 1 : a[0];
      h.grantTurn(c.self, 1784, turns, {hits: 1, spec: {op: 'nonCritBlock'}});
      c.log(`${c.self.name} 获得 ${turns} 回合免疫下 1 次非致命一击攻击伤害`);
    }),

    // =================== 战之狂热·英卡洛斯 (3586) ===================
    2350: {
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (c.hook === 'skillEffect' && c.hit && c.strike) {
          const lost = Math.max(0, c.self.maxHp - c.self.hp);
          const noDown = !hasStatDown(c.target);
          const pct = noDown ? a[0] * 2 : a[0];
          c.strike.preReduceFloor = Math.max(c.strike.preReduceFloor ?? 0, Math.floor((lost * pct) / 100));
          c.strike.heal2350 = noDown;
        } else if (c.hook === 'afterAttackDamage') {
          if (c.strike?.heal2350 && c.strikeDamage > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, c.strikeDamage);
            c.log(`${c.self.name} 虐饕伏苍斩将 ${c.strikeDamage} 点攻击伤害恢复为 ${g} 点体力`);
          }
        }
      },
    },
    2353: {
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (!c.strike) return;
        if (c.hook === 'skillEffect') {
          if (!c.hit || c.self.hp <= 0) return;
          if (c.self.shield > 0) {
            c.strike.fixed2353 = breakShield(c.self, c.target, c);
            c.log(`${c.self.name} 消耗 ${c.strike.fixed2353} 点护盾`);
          } else {
            const spent = Math.min(Math.floor((c.self.maxHp * a[0]) / 100), c.self.hp - 1);
            c.strike.fixed2353 = spent;
            c.self.hp -= spent;
            if (spent > 0) c.log(`${c.self.name} 消耗自身 ${spent} 点体力`);
          }
        } else if (c.strike.fixed2353 > 0 && c.target.hp > 0) {
          const d = h.hurt(c, c.target, {fixed: c.strike.fixed2353}, 'fixed');
          c.log(`${c.self.name} 虐饕伏苍斩附加 ${d} 点固定伤害`);
        }
      },
    },
  };
}
