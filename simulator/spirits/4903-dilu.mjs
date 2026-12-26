/**
 * #4903 帝录天锋 (effectIcon:2090) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-dilu-2090`）：
 *   1. 根据本场战斗自身出战次数，依次获得 1~6 阶 2 回合登场效果（第 6 阶为造成的固伤/百分比伤害提升 30%）；
 *      若触发次数达到 6 次则登场时无法触发上述效果（回合初未降弱补偿触发可突破 6 次）；
 *   2. 回合开始时，若自身体力高于 1/2 则令对手攻击、特攻、速度 -1（未触发则重新触发登场效果且消除自身异常状态）；
 *      若自身体力低于 1/2 则当回合自身技能先制 +1，技能威力翻倍，且若造成伤害为 0 则吸取对手当前体力 100%；
 *   3. 自身攻击造成的攻击伤害高于 300 则吸取对手最大体力的 1/3，未造成高于 300 伤害则回合结束时自身特攻、速度 +1。
 * - 专属核心技能 SideEffects (SE #1469、#1655、#1959 为多精灵共享，保留在 effects/meta-batch4a.mjs):
 *   - 2231: 2 回合内每次攻击造成自身当前体力 {1} 分数的百分比伤害
 *   - 2269: 技能失效时反制：消除对手回合类效果并免疫下次攻击
 *   - 2476: 先手时根据双方第五技能 PP 差值获得先制 +N，并随机陷入异常；未触发异常则消除对手回合效果
 *   - 2477: 根据对手处于异常状态的总回合数吸取体力，自身先制高于 {2} 时吸取量翻倍
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
} from '../kernel/index.mjs';
import {
  drainFrom,
  addStage,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';

const eng = (idx) => engineStatusFromClient(idx);

export function triggerDiluEntryEffects(ctx, count) {
  const self = ctx.self;
  const foe = ctx.foe;
  const n = Math.min(6, Math.max(0, count));
  if (n >= 1) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'damageCap', max: Math.max(1, Math.floor(self.maxHp * 0.25)) },
    });
  }
  if (n >= 2) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'outgoingMul', a: 2, attacksOnly: true, extra: true },
    });
  }
  if (n >= 3) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'critDamageZero' },
    });
  }
  if (n >= 4 && foe) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'reduceFoeHealing' },
    });
  }
  if (n >= 5) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'turnEndDrainAllFoePp', amount: 1 },
    });
  }
  if (n >= 6) {
    self.effects.push({
      id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'pinkOutgoingAmp', pct: 30 },
    });
  }
  if (n > 0) ctx.log(`${self.name} 触发第 ${n} 阶登场效果（持续 2 回合）`);
}

export function compileDilu2090(text) {
  if (!text.includes('根据本场战斗自身的出战次数') || !text.includes('2回合内自身受到的技能伤害不超过自身最大体力的25%')) return null;
  return {
    supported: true,
    families: ['meta-dilu-2090'],
    assumptions: [
      '帝录天锋（2090）：按出场次数依次叠加 1~6 阶 2 回合登场增益（含第 6 阶固/粉伤 +30%，触发满 6 次锁登场、回合初未降弱可突破）；高血回合初降攻速（未触发重触登场+解异），低血先+1威力翻倍与0伤反吸；攻伤>300吸1/3，否则回合末特攻速度+1。',
    ],
    rules: [
      { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluEntry' }] },
      { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluTurnStart' }] },
      { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluPrio' }] },
      { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }, { op: 'damagingAttack' }], then: [{ op: 'diluPower' }] },
      { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluIncoming' }] },
      { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluAfterAttack' }] },
      { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluTurnEnd' }] },
    ],
  };
}

export const dilu4903 = defineSpirit({
  id: 4903,
  slug: 'dilu',
  name: '帝录天锋',
  soulId: 'effectIcon:2090',
  coreMoveIds: [38391, 29351, 29352, 38392, 38393],
  families: ['meta-dilu-2090'],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.s0 = Math.min(1, (ts?.['dilu:entries']?.n ?? 0) / 6);
    out.s1 = Math.min(1, (ts?.['dilu:triggers']?.n ?? 0) / 6);
    out.s2 = ts?.['dilu:highDmg']?.b === r ? 1 : 0;
    out.s3 = ts?.['dilu:lowHp']?.b === r ? 1 : 0;
  },
  assumptions: [
    '帝录天锋（2090）：按出场次数依次叠加 1~6 阶 2 回合登场增益（含第 6 阶固/粉伤 +30%，触发满 6 次锁登场、回合初未降弱可突破）；高血回合初降攻速（未触发重触登场+解异），低血先+1威力翻倍与0伤反吸；攻伤>300吸1/3，否则回合末特攻速度+1。',
  ],
  soulMatch: (text) => typeof text === 'string'
    && text.includes('根据本场战斗自身的出战次数')
    && text.includes('2回合内自身受到的技能伤害不超过自身最大体力的25%'),
  soulTextIncludes: [
    '根据本场战斗自身的出战次数',
    '2回合内自身受到的技能伤害不超过自身最大体力的25%',
  ],
  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluEntry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluTurnStart' }] },
    { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluPrio' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }, { op: 'damagingAttack' }], then: [{ op: 'diluPower' }] },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluIncoming' }] },
    { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluAfterAttack' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'diluTurnEnd' }] },
  ],

  rules: {
    // S1-1 一阶登场效果：2 回合内受到的技能伤害（含红伤与属性伤害）不超过自身最大体力的 25%
    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 40,
      fn: ({ target, state }) => {
        if ((state?.boss ?? 0) !== 0 || !target || target.hp <= 0) return null;
        const capFx = (target.effects || []).find(
          (e) => !e.delay && (e.turns == null || e.turns > 0) && e.id === 2090 && e.spec?.op === 'damageCap' && e.spec.max > 0,
        );
        return capFx ? capFx.spec.max : null;
      },
    },
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 100,
      fn: ({ self, target, move, state, ctx, reason, attackBlocked }) => {
        if (reason !== 'voided' || !attackBlocked || !self || self.hp <= 0 || !target || target.hp <= 0) return false;
        if ((state?.boss ?? 0) !== 0 || self.monsterId !== 4903 || !self.traits?.length) return false;
        if (![1, 2].includes(Number(move?.Category))) return false;
        return dilu4903.primitives.diluAfterAttack(null, ctx);
      },
    },
  },

  primitives: {
    diluEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTraitState(ctx.self);
      const ent = st['dilu:entries'] ?? { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0 };
      ent.n += 1;
      st['dilu:entries'] = ent;
      const trig = st['dilu:triggers'] ?? { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0 };
      // 若触发次数为 6 次，则登场时无法触发上述效果
      if (trig.n !== 6) {
        triggerDiluEntryEffects(ctx, ent.n);
        trig.n += 1;
        st['dilu:triggers'] = trig;
      } else {
        ctx.log(`${ctx.self.name} 登场效果已触发 6 次，本次登场无法触发`);
      }
      return true;
    },

    diluTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.self.hp * 2 > ctx.self.maxHp && ctx.foe?.hp > 0) {
        let dropped = false;
        for (const k of ['atk', 'spAtk', 'spd']) {
          if (ctx.canStage?.(ctx.foe, -1) !== false && addStage(ctx.foe, k, -1)) dropped = true;
        }
        if (!dropped) {
          const ent = st['dilu:entries']?.n ?? 1;
          const trig = st['dilu:triggers'] ?? { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0 };
          // 回合开始补偿重新触发不受 6 次登场锁限制，且触发次数 +1（可突破 6 次解锁后续登场）
          triggerDiluEntryEffects(ctx, ent);
          trig.n += 1;
          st['dilu:triggers'] = trig;
          clearStatuses(ctx.self, ctx);
        }
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['dilu:lowHp'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
      }
      st['dilu:highDmg'] = { k: 'mark', a: 0, p: 0, l: 0, b: -1, e: 0 };
      return true;
    },

    diluIncoming(_node, ctx) {
      const capFx = (ctx.self.effects || []).find(
        (e) => !e.delay && (e.turns == null || e.turns > 0) && e.id === 2090 && e.spec?.op === 'damageCap' && e.spec.max > 0,
      );
      if (capFx) {
        ctx.damageCap = Math.min(ctx.damageCap ?? Infinity, capFx.spec.max);
        return true;
      }
      return false;
    },

    diluPrio(_node, ctx) {
      if (ctx.self.hp > 0 && ctx.self.hp * 2 < ctx.self.maxHp) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    diluPower(_node, ctx) {
      if (ctx.self.hp > 0 && ctx.self.hp * 2 < ctx.self.maxHp && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.diluPower = true;
        return true;
      }
      return false;
    },

    diluAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe) return false;
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.dealt > 300) {
        st['dilu:highDmg'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
        const amt = Math.floor(ctx.foe.maxHp / 3);
        if (ctx.foe.hp > 0) {
          drainFrom(ctx, ctx.foe, amt, 'percent');
        } else if (ctx.self.hp > 0 && amt > 0) {
          // 实机抓包（T193829 T17 / T185940 T17）：单次 >300 伤害击杀对手时仍回复自身 1/3 对手最大体力
          const g = ctx.heal?.(ctx.self, amt) ?? 0;
          if (g > 0) ctx.log?.(`${ctx.self.name} 单次伤害 > 300 击杀对手，仍回复 ${g} 点体力`);
        }
      } else if (ctx.foe.hp > 0 && ctx.dealt === 0 && ctx.self.hp > 0 && ctx.self.hp * 2 < ctx.self.maxHp) {
        const foeHp = ctx.foe.hp;
        const { removed: d } = drainFrom(ctx, ctx.foe, foeHp, 'percent');
        ctx.log(`${ctx.self.name} 低血 0 攻伤触发反吸对手当前体力 100%（造成 ${d} 点百分比伤害）`);
      }
      return true;
    },

    diluTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const round = ctx.state?.round ?? 0;
      let fired = false;
      // 5 阶登场效果：每回合结束吸取对手所有技能 1 点 PP 值
      const ppDrainFx = (ctx.self.effects || []).find(
        (e) => !e.delay && (e.turns == null || e.turns > 0) && e.id === 2090 && e.spec?.op === 'turnEndDrainAllFoePp',
      );
      if (ppDrainFx && ctx.foe?.hp > 0) {
        const amt = ppDrainFx.spec.amount ?? 1;
        for (const sl of ctx.foe.moves || []) {
          if (sl.pp > 0) sl.pp = Math.max(0, sl.pp - amt);
        }
        for (const sl of ctx.self.moves || []) {
          if (sl.maxPp != null) sl.pp = Math.min(sl.maxPp, sl.pp + amt);
        }
        ctx.log(`${ctx.self.name} 第 5 阶登场效果触发，吸取对手所有技能 ${amt} 点 PP`);
        fired = true;
      }
      if (ctx.self.traitState?.['dilu:highDmg']?.b !== round) {
        addStage(ctx.self, 'spAtk', 1);
        addStage(ctx.self, 'spd', 1);
        ctx.log(`${ctx.self.name} 本回合未造成高于 300 攻伤，特攻+1、速度+1`);
        fired = true;
      }
      return fired;
    },
  },

  sideEffects: {
    // 2231: 2 回合内每次攻击造成自身当前体力 {1} 分数的百分比伤害
    2231: {
      shape: 'tf',
      after(c, a, h) {
        h.delayedAura(c, 2231, a[0], { op: 'onHitSelfHpPink', frac: a[1], attacksOnly: true });
      },
    },

    // 2269: 技能失效时反制：消除对手回合类效果并免疫下次攻击
    2269: {
      shape: '',
      hooks: ['voided'],
      apply(c) {
        c.clearRound(c.target);
        c.grantAttackImmune(c.self, { hits: 1 });
        c.log(`${c.self.name} 技能失效反制，消除对手回合效果并免疫下次攻击`);
      },
    },

    // 2476: 先手时根据双方第五技能 PP 差值获得先制 +N 并随机陷入异常；未触发异常则消除对手回合效果
    // Contract note: hooks: ['priority', 'skillEffect'] uses h.pickSome -> factory function
    2476: (h) => ({
      shape: 'nDDDDDDnt',
      hooks: ['priority', 'skillEffect'],
      apply(c, a) {
        const selfFifthPp = c.self.moves?.find((m) => m.fifth)?.pp ?? 0;
        const foeFifthPp = c.target.moves?.find((m) => m.fifth)?.pp ?? 0;
        const extra = a[0] > 0 ? Math.max(0, Math.floor((selfFifthPp - foeFifthPp) / a[0])) : 0;
        if (c.hook === 'priority') {
          if (extra > 0) c.priorityAdd += extra;
          return extra > 0;
        }
        if (extra <= 0) return false;
        const pool = a.slice(1, 7).map(eng).filter(Boolean);
        const totalPicks = extra * Math.max(1, a[7]);
        const baseTurns = Math.max(1, selfFifthPp - foeFifthPp);
        let any = false;
        if (pool.length) {
          const distinctCount = Math.min(pool.length, totalPicks);
          const chosen = h.pickSome(pool, distinctCount, c.random);
          for (const sid of chosen) {
            if (putStatus(c, 'foe', sid, baseTurns)) {
              any = true;
            }
          }
        }
        if (!any) c.clearRound(c.target);
        return true;
      },
    }),

    // 2477: 根据对手处于异常状态的总回合数吸取体力，自身先制高于 {2} 时吸取量翻倍
    2477: {
      shape: 'nnn',
      after(c, a, h) {
        const totalTurns = (c.target.statuses || []).reduce((s, st) => s + (st.turns ?? 1), 0);
        if (totalTurns > 0 && c.target.hp > 0) {
          const prioNow = c.actionPriority ?? ((c.move?.Priority ?? 0) + (c.priorityAdd ?? 0));
          const mult = prioNow > a[2] ? 2 : 1;
          const amt = Math.floor(totalTurns / Math.max(1, a[0])) * a[1] * mult;
          if (amt > 0) {
            const { removed, gained } = h.skillDrain(c, c.target, amt, 'fixed');
            h.logDrain(c, removed, gained);
          }
        }
      },
    },
  },
});

registerSpiritPlugin(dilu4903);
