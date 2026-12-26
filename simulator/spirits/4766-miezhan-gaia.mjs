/**
 * #4766 灭战神决·盖亚 (effectIcon:1967) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 每次登场开启「血之道」武道，按 血→邪→天→血 轨迹正序衍化（完成一轮回满全技能 PP）；
 *   2. 正序轨迹下：血之道在场前 10 回合、邪之道对手在场 >2 回合、天之道非暴击时，于规范挡伤时点 (Phase 9 BLOCK) 抵挡攻击伤害并正转存伤，随后衍化；
 *   3. 逆转轨迹下：不再抵挡本次攻击红伤（本体照常承伤，可致死），改为反弹当次攻击伤害 100% 的百分比伤害（不累计正转存伤），随后逆序衍化（血→天→邪→血）；
 *   4. 常驻效果：天之道增伤 +100%（非常驻 +50%）；邪之道使用技能后附加对手最大体力 1/3 百分比伤害（非常驻 1/6）；血之道回合末恢复 1/3 最大体力（非常驻 1/6）。
 * - 专属核心技能 SideEffects:
 *   - 1693: {0} 回合内使用技能附加对手最大体力 1/{1} 百分比伤害，若被免疫则附加 {2} 点真实伤害 (from meta-batch2a.mjs)
 *   - 2291: 武道逆转时 {1} 回合对手攻伤 -{2}%；正转时 {0} 回合封技能恢复体力 (healBlock) (from meta-batch2a.mjs)
 *   - 2292: 将武道轨迹改为逆转，并反馈正转期间累计抵挡的固定伤害（上限自身最大体力 {0}%） (from meta-batch2a.mjs)
 *   - 2293: 复原武道轨迹为正转，下 {0} 次衍化武道时全属性 +1 (from meta-batch2a.mjs)
 *   - 2294: 立即衍化武道一次 (onUse) (from meta-batch2a.mjs)
 *   - 2298: 自身不处于能力提升状态时先制 +2 (priority) (from meta-batch2a.mjs)
 *   - 2299: 消除对手回合类效果，成功则令对手所有攻击技能 PP 归零 (skillEffect) (from meta-batch2a.mjs)
 *   - 2300: 攻击伤害被限制（被免疫/抵挡/吸收）时 {0}% 概率令对手陷入 {1} (from meta-batch2a.mjs)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  applyStageDeltaAll,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
  hasStatUp,
} from '../effects/ops.mjs';
import {
  engineStatusFromClient,
} from '../statuses.mjs';
import {
  putStatus,
  rollStatusChance,
} from '../effects/conditional-status.mjs';

export const GAIA_1967_ASSUMPTION = '灭战神决·盖亚（1967）：每次登场开启血之道武道，按血→邪→天→血轨迹衍化（完成一轮回满 PP）；血/邪/天三道分别在场前10回合、对手在场>2回合、非暴击时于规范挡伤时点抵挡攻击并衍化，逆转轨迹时不再挡伤（本体照常承伤），改为反弹当次攻击伤害 100% 的百分比伤害并逆序衍化（不计入正转存伤）。';

const eng = (idx) => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

// --- 灭战神决·盖亚 武道 helpers ---
// wudaoPath: 0 = 血之道, 1 = 邪之道, 2 = 天之道
export function getWudao(f) {
  const st = f?.traitState?.['wudao:state'];
  return st ? { path: st.n ?? 0, reversed: st.p === 1, blockedDmg: st.l ?? 0, buffNext: st.b ?? 0 } : null;
}

export function evolveWudao(f, ctx) {
  const st = ensureTs(f);
  const rec = st['wudao:state'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const names = ['血之道', '邪之道', '天之道'];
  const nextPath = rec.p === 1 ? ((rec.n ?? 0) + 2) % 3 : ((rec.n ?? 0) + 1) % 3;
  rec.n = nextPath;
  st['wudao:state'] = rec;
  ctx.log?.(`${f.name} 的武道衍化为「${names[nextPath]}」`);
  if (rec.b > 0) {
    rec.b -= 1;
    applyStageDeltaAll(ctx, f, 1, { ignoreImmunity: true });
    ctx.log?.(`${f.name} 衍化武道触发全属性+1`);
  }
  rec.steps = ((rec.steps ?? 0) + 1) % 3;
  if (rec.steps === 0) {
    for (const slot of f.moves || []) {
      if ((slot.maxPp ?? 0) > 0) slot.pp = slot.maxPp;
    }
    ctx.log?.(`${f.name} 完成一次完整武道轨迹衍化，恢复全部 PP`);
  }
  return true;
}

/**
 * 灭战神决·盖亚 (1967 / effectDes 446-449, 555): 规范挡伤时点 (Phase 9 BLOCK) 结算武道挡伤与逆转轨迹弹伤。
 * - 正转：抵挡本次攻击伤害（归零），累计正转抵挡伤害供 2292 战·日月逆行反馈，并正序衍化（血→邪→天→血）。
 * - 逆转：不再抵挡本次攻击红伤（本体照常承伤、可致死），改为以 100% 百分比伤害反弹当次攻击伤害（不累计正转存伤），并逆序衍化（血→天→邪→血）。
 */
export function resolveGaiaWudaoBlock(target, attacker, amount, { state, crit = false, canReflect = true, log, ctx }) {
  if ((state?.boss ?? 0) !== 0 || !(amount > 0)) return { blocked: false };
  if (!target?.traits?.length || target.monsterId !== 4766) return { blocked: false };
  const wd = getWudao(target);
  if (!wd) return { blocked: false };
  const st = ensureTs(target);
  const totalRounds = st['wudao:totalRounds']?.n ?? target.turnsOnField ?? 1;
  const shouldBlock =
    (wd.path === 0 && totalRounds <= 10) ||
    (wd.path === 1 && (attacker?.turnsOnField ?? 1) > 2) ||
    (wd.path === 2 && !crit);
  if (!shouldBlock) return { blocked: false };

  const dmgAmt = Math.floor(amount);
  if (wd.reversed) {
    // 逆转轨迹（S5）：本体照常承受全额攻击红伤（不返回 blocked: true），同时反弹当次攻击伤害 100% 的百分比伤害并逆序衍化（不计入正转存伤）
    if (canReflect && attacker && attacker.hp > 0 && ctx) {
      const ref = applyChanneledDamage(ctx, attacker, dmgAmt, 'percent', { reflected: true });
      log?.(`${target.name} 武道逆转轨迹触发，反弹 ${ref} 点百分比伤害`);
    } else {
      log?.(`${target.name} 武道逆转轨迹触发`);
    }
    evolveWudao(target, ctx || { log });
    return { blocked: false, reflected: true };
  }
  st['wudao:state'].l = (st['wudao:state'].l ?? 0) + dmgAmt;
  log?.(`${target.name} 武道抵挡本次 ${dmgAmt} 点攻击伤害`);
  evolveWudao(target, ctx || { log });
  return { blocked: true };
}

export function compileGaiaSoul(text) {
  if (!text.includes('武道') || !text.includes('血之道') || !text.includes('邪之道')) return null;
  const rules = [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Entry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967TurnStart' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Outgoing' }] },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Incoming' }] },
    { hook: 'beforeSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967AfterSkill' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967TurnEnd' }] },
  ];
  return { supported: true, rules, families: ['meta-gaia-1967'], assumptions: [GAIA_1967_ASSUMPTION] };
}

export const miezhanGaia4766 = defineSpirit({
  id: 4766,
  slug: 'miezhan-gaia',
  name: '灭战神决·盖亚',
  soulId: 'effectIcon:1967',
  coreMoveIds: [37909, 29045, 29046, 37910, 37911],
  soulMatch: (text) => typeof text === 'string' && text.includes('武道') && text.includes('血之道') && text.includes('邪之道'),
  soulTextIncludes: ['武道', '血之道', '邪之道'],
  families: ['meta-gaia-1967'],
  assumptions: [GAIA_1967_ASSUMPTION],
  compilerPriority: 200,

  observe(f, _ctx, out) {
    const wd = getWudao(f);
    out.reflectActive = wd?.reversed ? 0.7 : 0;
    const blocked = wd?.blockedDmg ?? 0;
    const cap = Math.max(1, (f.maxHp ?? 1000) * 1.5);
    out.storedCounterDmg = blocked > 0 ? Math.min(1, blocked / cap) : 0;
    const totR = f.traitState?.['wudao:totalRounds']?.n ?? (f.turnsOnField ?? 0);
    out.s0 = Math.max(0, Math.min(1, (10 - totR) * 0.1));
    out.s1 = (wd?.buffNext ?? 0) > 0 ? 1 : 0;
  },

  previewMoveDamage(self, target, moveMeta, _ctx, prevOut) {
    if (moveMeta?.id === 37910) {
      const blocked = getWudao(self)?.blockedDmg ?? 0;
      if (blocked > 0) {
        const rawFix = Math.min(blocked, Math.floor((self.maxHp ?? 1000) * 1.5));
        const fixRes = target?.resistance?.fixedPct ?? 35;
        const bonus = Math.floor(rawFix * (1 - fixRes / 100));
        prevOut.dmg += bonus;
        prevOut.afterShield += bonus;
        return true;
      }
    }
    return false;
  },

  rules: {
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 10,
      fn: ({ target, attacker, amount, state, crit, canReflect, log, ctx }) =>
        Boolean(resolveGaiaWudaoBlock(target, attacker, amount, { state, crit, canReflect, log, ctx }).blocked),
    },
    // S2/S3/S4 (Gap Audit L79): SE#2301 等攻击无效盾挡住对手攻击时仍按当前武道条件推进衍化
    [RULE_CHANNELS.ON_ATTACK_BLOCKED_PRE_HIT]: {
      priority: 10,
      fn: ({ state, attacker, target, log, ctx }) => {
        if ((state?.boss ?? 0) !== 0 || !target?.traits?.length || target.monsterId !== 4766) return false;
        const wd = getWudao(target);
        if (!wd) return false;
        const st = ensureTs(target);
        const totalRounds = st['wudao:totalRounds']?.n ?? target.turnsOnField ?? 1;
        const shouldEvolve =
          (wd.path === 0 && totalRounds <= 10) ||
          (wd.path === 1 && (attacker?.turnsOnField ?? 1) > 2) ||
          wd.path === 2;
        if (!shouldEvolve) return false;
        evolveWudao(target, ctx || { log });
        return true;
      },
    },
  },

  primitives: {
    // =================== 灭战神决·盖亚 (1967) ===================
    gaia1967Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      // 每次登场均重新开启武道并初始化为血之道（正转），累计在场回合数 wudao:totalRounds 跨登场保留
      st['wudao:state'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      ctx.log(`${ctx.self.name} 开启武道，初始为「血之道」`);
      return true;
    },

    gaia1967TurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const rec = st['wudao:totalRounds'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      rec.n += 1;
      st['wudao:totalRounds'] = rec;
      return true;
    },

    gaia1967Outgoing(_node, ctx) {
      const wd = getWudao(ctx.self);
      const pct = wd && wd.path === 2 ? 100 : 50; // 天之道翻倍至 +100%（常规增伤）
      applyOutgoingAmp(ctx, pct, { extra: false });
      return true;
    },

    gaia1967AfterSkill(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const wd = getWudao(ctx.self);
      const frac = wd && wd.path === 1 ? 3 : 6; // 邪之道 1/3，常驻 1/6
      const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / frac), 'percent');
      if (dealt > 0) ctx.log(`${ctx.self.name} 武道附加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    },

    gaia1967TurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const wd = getWudao(ctx.self);
      const frac = wd && wd.path === 0 ? 3 : 6; // 血之道 1/3，常驻 1/6
      const gained = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / frac));
      if (gained > 0) ctx.log(`${ctx.self.name} 武道恢复 ${gained} 点体力`);
      return gained > 0;
    },

    gaia1967Incoming() {
      // 武道挡伤与逆转轨迹弹伤统一在 damage-pipeline Phase 9 (BLOCK) 由 resolveGaiaWudaoBlock 结算
      return false;
    },
  },

  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Entry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967TurnStart' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Outgoing' }] },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967Incoming' }] },
    { hook: 'beforeSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967AfterSkill' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gaia1967TurnEnd' }] },
  ],

  sideEffects: {
    // 1693: {0} 回合内使用技能附加对手最大体力 1/{1} 百分比伤害，若被免疫则附加 {2} 点真实伤害
    1693: (h) => ({
      shape: 'tfn',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 1693, a[0], {
          spec: { op: 'customSkillAura', kind: 'gaiaPinkOrTrue', frac: a[1], trueDmg: a[2] },
        });
        c.log(`${c.self.name} ${a[0]} 回合内使用技能附加对手最大体力 1/${a[1]} 百分比伤害`);
      },
    }),

    // 2291: 武道逆转时 {1} 回合对手攻伤 -{2}%；正转时 {0} 回合封技能恢复体力 (healBlock)
    2291: (h) => ({
      shape: 'ttp',
      hooks: ['afterAttack'],
      apply(c, a) {
        const wd = getWudao(c.self);
        if (wd?.reversed) {
          h.grantTurn(c.self, 2291, a[1], { spec: { op: 'incoming', kind: 'attack', pct: a[2] } });
          c.log(`${c.self.name} 武道逆转，${a[1]} 回合内 ${c.target.name} 攻击伤害减少 ${a[2]}%`);
        } else {
          h.grantTurn(c.target, 2291, a[0], { bind: 'foe', spec: { op: 'healBlock' } });
          c.log(`${c.self.name} 武道正转，${a[0]} 回合内 ${c.target.name} 无法通过技能恢复体力`);
        }
      },
    }),

    // 2292: 将武道轨迹改为逆转，反馈正转期间累计抵挡的固定伤害（上限自身最大体力 {0}%）
    2292: (h) => ({
      shape: 'p',
      hooks: ['afterAttack'],
      apply(c, a) {
        const st = ensureTs(c.self);
        const rec = st['wudao:state'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        if (rec.p !== 1) rec.steps = 0;
        rec.p = 1; // 逆转轨迹
        const cap = Math.floor((c.self.maxHp * a[0]) / 100);
        const feedback = Math.min(cap, rec.l ?? 0);
        rec.l = 0;
        st['wudao:state'] = rec;
        c.log(`${c.self.name} 将武道轨迹改为逆转`);
        if (feedback > 0 && c.target.hp > 0) {
          const dealt = h.hurt(c, c.target, { fixed: feedback }, 'fixed');
          c.log(`${c.self.name} 反馈武道正转期间抵挡的 ${dealt} 点固定伤害`);
        }
      },
    }),

    // 2293: 复原武道轨迹为正转，下 {0} 次衍化武道时全属性+1
    2293: () => ({
      shape: 'n',
      hooks: ['afterAttack'],
      apply(c, a) {
        const st = ensureTs(c.self);
        const rec = st['wudao:state'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        if (rec.p !== 0) rec.steps = 0;
        rec.p = 0; // 复原为正转
        rec.b = a[0];
        st['wudao:state'] = rec;
        c.log(`${c.self.name} 复原武道轨迹为正转，下 ${a[0]} 次衍化武道时全属性+1`);
      },
    }),

    // 2294: 衍化武道（技效时点，被狮盔/盾无效时不衍化）
    2294: () => ({
      shape: '',
      hooks: ['skillEffect'],
      apply(c) {
        if (c.observed && c.observedEndSnapshots && c.side != null) {
          const prevWd = c.self?.traitState?.['wudao:state'];
          const endWd = c.observedEndSnapshots[c.side]?.traitState?.['wudao:state'];
          if (prevWd && endWd && prevWd.n === endWd.n && prevWd.p === endWd.p) {
            return false;
          }
        }
        evolveWudao(c.self, c);
      },
    }),

    // 2298: 无强化先制+2
    2298: () => ({
      shape: '',
      hooks: ['priority'],
      apply(c) {
        if (!hasStatUp(c.self)) c.priorityAdd += 2;
      },
    }),

    // 2299: 消除回合效果，清空对手攻击技能 PP
    2299: () => ({
      shape: '',
      hooks: ['skillEffect'],
      apply(c) {
        const res = c.clearRound(c.target);
        if (!res.blocked && res.cleared > 0) {
          const atkSlots = (c.target.moves || []).filter((m) => {
            const mv = c.state?.data?.moves?.find?.((x) => x.ID === m.id);
            return !mv || [1, 2].includes(Number(mv.Category));
          });
          const targetSlots = atkSlots.length ? atkSlots : c.target.moves;
          const ppBefore = targetSlots.filter((m) => (m.pp ?? 0) > 0).length;
          clearMoveSlotsPp(c.target, targetSlots, c);
          const zeroed = Math.max(0, ppBefore - targetSlots.filter((m) => (m.pp ?? 0) > 0).length);
          c.log(`${c.self.name} 消除回合类效果成功，令 ${c.target.name} ${zeroed} 个攻击技能 PP 归零`);
        }
      },
    }),

    // 2300: 攻击伤害被限制时概率控场
    2300: () => ({
      shape: 'cD',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (c.hit && c.damageCapped && c.target.hp > 0 && rollStatusChance(c, a[0])) {
          const sid = eng(a[1]);
          if (sid) putStatus(c, 'foe', sid, null);
        }
      },
    }),
  },
});

registerSpiritPlugin(miezhanGaia4766);
