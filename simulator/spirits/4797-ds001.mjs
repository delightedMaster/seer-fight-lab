/**
 * #4797 极渊DS-001 (effectIcon:1987) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-ds001-1987`）：
 *   1. 登场获得 100 点算力与算力限制（自身瞬杀/回神/顽强失效）；
 *   2. 每回合开始消耗 50 算力触发「算力乱流」（≤20% 特性概率提升至 100%）；
 *   3. 算力共振：若对方队伍（场上或场下）同具算力限制特性（瞬杀/回神/顽强），本次在场解除算力限制并 +10% 临时体力上限直到下场；
 *   4. 回合末五重收益：解自身异常、自身全技能 PP+1、对手全技能 PP-1、自身全属性+1、自身回 200 血并造等量百分比伤害（乱流期间 100%，否则 20%）；五项全未触发回 20 算力。
 * - 专属核心技能 SideEffects:
 *   - 1814: {0} 回合内使用技能 {1}% 附加异常，未触发则吸取 1/{3} 最大体力 (`customSkillAura` / `statusOrDrain`)
 *   - 2321: 攻击伤害低于 {0} 时，令对手 {1} 回合内属性技能无效 (`blockStatus`)
 *   - 2322: 极渊·渎神：使用时解除自身异常；处于算力限制时本次攻击无法造成攻击伤害
 */
import {
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  reconcileObservedStageRoll,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
} from '../effects/ops.mjs';
import {
  hasDs001Turbulence,
  hasDs001ResonanceMatch,
  isDs001ComputeLimited,
} from '../equipment/characteristics.mjs';
import { clearStatuses } from '../statuses.mjs';

const DS001_ID = 4797;

// =================== 导出的算力辅助工具 ===================

export function hasComputeLimit(f) {
  return f?.traitState?.['ds:limit']?.a === 1;
}

export { hasDs001Turbulence, hasDs001ResonanceMatch, isDs001ComputeLimited };

// =================== 魂印执行原语 ===================

export function ds001Entry(_node, ctx) {
  if (ctx.approx) return false;
  const st = ensureTraitState(ctx.self);
  // 算力共振临时体力上限直到下场；若上次离场未清则重新登场时回退
  const prevRes = st['ds:resonance'];
  if (prevRes?.a === 1 && prevRes.n > 0) {
    ctx.self.maxHp = Math.max(1, ctx.self.maxHp - prevRes.n);
    ctx.self.hp = Math.min(ctx.self.hp, ctx.self.maxHp);
  }
  delete st['ds:resonance'];
  st['ds:compute'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 100 };
  st['ds:limit'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  ctx.log(`${ctx.self.name} 登场获得 100 点算力并进入算力限制`);
  return true;
}

export function ds001TurnStart(_node, ctx) {
  if (ctx.approx) return false;
  const st = ensureTraitState(ctx.self);
  const comp = st['ds:compute'];
  if (!comp || comp.n < 50) return false;
  comp.n -= 50;
  st['ds:turbulence'] = { k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0 };
  ctx.log(`${ctx.self.name} 消耗 50 点算力触发「算力乱流」（剩余 ${comp.n} 点）`);
  // 算力共振（effectDes 295）：若对方与自身均拥有算力限制中的同一特性（瞬杀/回神/顽强），
  // 本次在场解除自身的算力限制并增加最大体力 10% 的临时体力上限直到下场
  if (st['ds:resonance']?.a !== 1 && hasDs001ResonanceMatch(ctx.self, ctx.state, ctx.side)) {
    st['ds:limit'] = { k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0 };
    const bonus = Math.floor(ctx.self.maxHp * 0.1);
    if (bonus > 0) ctx.self.maxHp += bonus;
    st['ds:resonance'] = { k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: bonus };
    ctx.log(`${ctx.self.name} 触发「算力共振」：解除算力限制并增加 ${bonus} 点临时体力上限`);
  }
  return true;
}

export function ds001TurnEnd(_node, ctx) {
  if (ctx.approx || ctx.self.hp <= 0) return false;
  const st = ensureTraitState(ctx.self);
  const chance = hasDs001Turbulence(ctx.self, ctx.state) ? 100 : 20;
  let anyHit = false;
  if (ctx.random() * 100 < chance) {
    clearStatuses(ctx.self, ctx);
    anyHit = true;
  }
  if (ctx.random() * 100 < chance) {
    for (const sl of ctx.self.moves || []) if ((sl.maxPp ?? 0) > 0) sl.pp = Math.min(sl.maxPp, sl.pp + 1);
    anyHit = true;
  }
  if (ctx.random() * 100 < chance && ctx.foe?.moves?.length) {
    for (const sl of ctx.foe.moves) sl.pp = Math.max(0, sl.pp - 1);
    anyHit = true;
  }
  const fullStatUp = reconcileObservedStageRoll(ctx, chance, [{ fighter: ctx.self, delta: 1 }], []);
  if (fullStatUp) {
    for (const k of STAT_KEYS) addStage(ctx.self, k, 1);
    anyHit = true;
  }
  if (ctx.random() * 100 < chance) {
    const g = ctx.heal(ctx.self, 200);
    // 首发文案（2025-08-01）与社区实机测得该吃月亮伤害通道为百分比伤害（130粉，百伤），
    // 虽然后期客户端文案改写为「固定伤害」，服务端实际仍按 percent 通道结算。
    if (g > 0 && ctx.foe?.hp > 0) applyChanneledDamage(ctx, ctx.foe, g, 'percent');
    anyHit = true;
  }
  if (anyHit) {
    ctx.log(`${ctx.self.name} 回合结束触发算力五重收益（${chance}%）`);
  } else {
    const comp = st['ds:compute'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
    comp.n += 20;
    st['ds:compute'] = comp;
    ctx.log(`${ctx.self.name} 未触发收益，获得 20 点算力（当前 ${comp.n}）`);
  }
  return true;
}

export const DS001_1987_ASSUMPTION =
  '极渊DS-001（1987）：登场获得 100 点算力与算力限制（自身瞬杀/回神/顽强失效），每回合开始耗 50 算力触发算力乱流（≤20% 特性概率提升至 100%），若对方队伍同具算力限制特性则触发算力共振（本次在场解除算力限制并 +10% 临时体力上限）；回合末 5 项 20% 收益全未触发时回 20 算力。';

export function compileDs0011987(text) {
  if (typeof text !== 'string' || !text.includes('算力乱流') || !text.includes('算力共振')) return null;
  return {
    supported: true,
    families: ['meta-ds001-1987'],
    assumptions: [DS001_1987_ASSUMPTION],
    rules: [
      { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001Entry' }] },
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001TurnStart' }] },
      { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001TurnEnd' }] },
    ],
  };
}

// =================== 精灵插件定义 ===================

export const ds001_4797 = defineSpirit({
  id: DS001_ID,
  slug: 'ds001',
  name: '极渊DS-001',
  soulId: 'effectIcon:1987',
  coreMoveIds: [38018, 29107, 29108, 38019, 38020],
  compilerPriority: 200,
  soulMatch: (text) => typeof text === 'string' && text.includes('算力乱流') && text.includes('算力共振'),
  families: ['meta-ds001-1987'],
  assumptions: [DS001_1987_ASSUMPTION],

  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001Entry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001TurnStart' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'ds001TurnEnd' }] },
  ],

  primitives: {
    ds001Entry,
    ds001TurnStart,
    ds001TurnEnd,
  },

  state: {
    onLeave(f) {
      if (!f?.traitState) return;
      const res = f.traitState['ds:resonance'];
      if (res?.a === 1 && res.n > 0) {
        f.maxHp = Math.max(1, f.maxHp - res.n);
        f.hp = Math.min(f.hp, f.maxHp);
      }
      delete f.traitState['ds:resonance'];
    },
  },

  sideEffects: {
    // 1814: {0} 回合内使用技能 {1}% 附加异常，未触发则吸取 1/{3}
    1814: {
      shape: 'tcDf',
      after(c, a, h) {
        h.grantTurn(c.self, 1814, a[0], {
          spec: { op: 'customSkillAura', kind: 'statusOrDrain', chance: a[1], statusIdx: a[2], frac: a[3] },
        });
        c.log(`${c.self.name} ${a[0]} 回合内使用技能 ${a[1]}% 附加异常，未触发则吸取 1/${a[3]}`);
      },
    },

    // 2321: 攻击伤害低于 {0} 时，令对手 {1} 回合内属性技能无效
    2321: {
      shape: 'nt',
      after(c, a, h) {
        if (c.dealt < a[0] && c.target.hp > 0) {
          h.grantTurn(c.target, 2321, a[1], { spec: { op: 'blockStatus', chance: 100 } });
          c.log(`${c.self.name} 攻击伤害低于 ${a[0]}，${c.target.name} ${a[1]} 回合内属性技能无效`);
        }
      },
    },

    // 2322: 极渊·渎神：使用时解除自身异常；处于算力限制时本次攻击无法造成攻击伤害
    2322: {
      shape: '',
      hooks: ['onUse', 'outgoing'],
      apply(c) {
        if (c.hook === 'onUse') {
          if (c.self.statuses?.length) {
            clearStatuses(c.self, c);
            c.log(`${c.self.name} 使用技能解除了自身异常状态`);
          }
        } else if (c.hook === 'outgoing') {
          if (hasComputeLimit(c.self)) {
            c.computeLimitZero = true;
            c.log(`${c.self.name} 处于算力限制，本次攻击无法造成攻击伤害`);
          }
        }
      },
    },
  },
});

registerSpiritPlugin(ds001_4797);
