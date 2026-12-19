/**
 * Single-File Autonomous Spirit Plugin: #3740 怒涛·沧岚 (`effectIcon:1932` & legacy `effectIcon:1014`)
 *
 * Self-contained module owning 3740's:
 *   - Soul compilers (awakened `1932` via defineSpirit at default priority 200; legacy `1014` via registerSoulCompiler at priority 200)
 *   - Soul primitives (`canglan1932*`, `canglan1014*`)
 *   - Scoped state lifecycle (`canglan:entryShield`, `canglan:1014Amp`, `canglan:eternalWater` cleared when < 8 on leave)
 *   - Cross-spirit RuleCenter rules (`BLOCKS_SHIELD_GAIN`, `BLOCKS_IMMUNE_GAIN`, `PINK_SHIELD_CAP`, `FREE_PP_SLOT`, `ON_FIGHTER_ENTER`, `ON_KO_TEAM_EFFECT`)
 *   - Exclusive skill SideEffects (`2262`, `2263`, `2264`; shared `2098` / `1399` / `1154` remain in `effects/`)
 *
 * Gap-audit fixes applied:
 *   - S1-2: `canglanShieldCapPink` only caps pink damage while the entry 400 shield (`canglan:entryShield`) exists.
 *   - S2-2: `FREE_PP_SLOT` requires `(slot?.pp ?? 0) > 0` so 0-PP skills cannot be forcibly selected while unshielded.
 *   - S3-1: `canglan1932BattleEnd` / `canglan1014BattleEnd` grant `grantAttackDamageImmune({ hits: 1 })` (挡伤) instead of `grantAttackImmune` (狮盔).
 *   - S4-1: `onLeave` clears `canglan:eternalWater` when `< 8` stacks (preserves at `8` stacks).
 *   - M2-4: `SE#2262` adds `tears` stacks to `canglan:eternalWater` via `addEternalWater` (capped at 8) instead of overwriting.
 *   - M3-3: `SE#2263` runs in `skillEffect` (before `afterSkill`), uses `breakShield` (fires `procShieldBreakAuras`), clears `canglan:entryShield`, and adds tears via `addShiyanTear`.
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  registerSoulCompiler,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
} from '../kernel/index.mjs';
import { breakShield } from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

export const CANGLAN_ID = 3740;
const CANGLAN_1932_SOUL = 'effectIcon:1932';
const FREEZE_CLIENT_IDX = 5;

export function canglanWaterCount(f) {
  return Math.max(0, Math.min(8, f?.traitState?.['canglan:eternalWater']?.n ?? 0));
}

export function shiyanTearCount(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['canglan:shiyanTear']?.n ?? 0));
}

export function addEternalWater(f, n, log) {
  if (!f || !(n > 0)) return 0;
  const ts = ensureTraitState(f);
  const rec = ts['canglan:eternalWater'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n;
  rec.n = Math.min(8, before + n);
  ts['canglan:eternalWater'] = rec;
  if (rec.n > before) log?.(`${f.name} 获得 ${rec.n - before} 道永恒之水（当前 ${rec.n}/8）`);
  return rec.n;
}

export function addShiyanTear(target, n, state, log) {
  if (!target || !(n > 0)) return 0;
  const ts = ensureTraitState(target);
  const rec = ts['canglan:shiyanTear'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n;
  rec.n = Math.min(4, before + n);
  ts['canglan:shiyanTear'] = rec;
  const fSide = fighterSide(state, target);
  if (fSide >= 0 && state) {
    const ss = ensureSideStateObj(state, fSide);
    if (ss) ss.canglanShiyanTears = rec.n;
  }
  if (rec.n > before) log?.(`${target.name} 被附加 ${rec.n - before} 滴蚀砚之泪（当前 ${rec.n}/4）`);
  return rec.n;
}

export function clearShiyanTearsIfCanglanDead(state) {
  if (!state?.teams) return;
  for (let side = 0; side < 2; side++) {
    const team = state.teams[side];
    if (!Array.isArray(team)) continue;
    const canglanAlive = team.some(
      (m) => m && m.hp > 0 && m.monsterId === CANGLAN_ID && m.soul?.id === CANGLAN_1932_SOUL,
    );
    const foeSide = 1 - side;
    if (!canglanAlive && (state.sideState?.[foeSide]?.canglanShiyanTears ?? 0) > 0) {
      state.sideState[foeSide].canglanShiyanTears = 0;
      for (const m of state.teams[foeSide] || []) {
        if (m?.traitState) delete m.traitState['canglan:shiyanTear'];
      }
    }
  }
}

export function hasShiyanNoShield(fighter) {
  return shiyanTearCount(fighter) >= 3;
}

export function hasShiyanNoImmune(fighter) {
  return shiyanTearCount(fighter) >= 4;
}

export function isCanglanUnshielded(fighter) {
  if (!fighter || fighter.monsterId !== CANGLAN_ID || fighter.soul?.id !== CANGLAN_1932_SOUL) return false;
  return (fighter.shield ?? 0) <= 0 || shiyanTearCount(fighter) >= 3;
}

export function canglanShieldCapPink(fighter, amount, log) {
  if (!fighter || fighter.monsterId !== CANGLAN_ID || fighter.soul?.id !== CANGLAN_1932_SOUL) return amount;
  if ((fighter.shield ?? 0) <= 0 || shiyanTearCount(fighter) >= 3) {
    if (fighter.traitState?.['canglan:entryShield']) delete fighter.traitState['canglan:entryShield'];
    return amount;
  }
  // S1-2: 「此护盾存在时」仅在登场获得的 400 护盾存续期间限制固伤/百分比伤害
  if (!((fighter.traitState?.['canglan:entryShield']?.n ?? 0) > 0)) return amount;
  if (amount <= fighter.shield) return amount;
  log?.(`${fighter.name} 的「1932」护盾将固定/百分比伤害限制为 ${fighter.shield} 点`);
  return fighter.shield;
}

export function canglanForbidsStatDownClear(fighter) {
  return (fighter?.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'forbidClearReverseStatDown',
  );
}

function compileCanglan1014(text) {
  if (typeof text !== 'string') return null;
  if (!text.includes('登场时获得400点护盾') || !text.includes('本次在场造成的攻击伤害提升25%')) return null;
  return {
    supported: true,
    families: ['meta-canglan-1014'],
    assumptions: ['沧岚（1014）：登场+400护盾；持盾全技先制+1；每次攻技+25%攻击伤害(上限100%)；战阶末未受攻回250体力并造成等量固伤，受攻则抵挡下1次受到的攻击'],
    rules: [
      { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1014Entry' }] },
      { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1014Priority' }] },
      { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1014ModifyOutgoing' }] },
      { hook: 'afterSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1014AfterSkill' }] },
      { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1014BattleEnd' }] },
    ],
  };
}

export const canglanPlugin = defineSpirit({
  id: CANGLAN_ID,
  slug: 'canglan',
  name: '怒涛·沧岚',
  soulId: CANGLAN_1932_SOUL,
  coreMoveIds: [37808, 37807, 37806, 28972, 26427],
  soulTextIncludes: ['永恒之水', '蚀砚之泪'],
  families: ['meta-canglan-1932'],
  assumptions: [
    '怒涛·沧岚（1932）：登场+400护盾且仅此登场护盾存续期间限制粉伤不超护盾值；持盾全技先制+1且攻击得永恒之水(+25%/层，8层离场保留/<8层离场清空)；失盾全技不耗PP(0PP仍不可选)且攻后加蚀砚之泪(3禁用盾，4不可免疫/转化)；战阶末未受攻回25%+等量粉伤，受攻抵挡下1次攻击；双方各>=1则2回合禁消反弱化',
  ],
  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932Entry' }] },
    { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932Priority' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932ModifyOutgoing' }] },
    { hook: 'beforeSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932BeforeSkill' }] },
    { hook: 'afterSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932AfterSkill' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'canglan1932BattleEnd' }] },
  ],

  state: {
    stay: ['canglan:entryShield', 'canglan:1014Amp'],
    onLeave(fighter) {
      if (!fighter?.traitState) return;
      // S4-1: 永恒之水达到 8 道后离场保留，< 8 道切下场清空
      if ((fighter.traitState['canglan:eternalWater']?.n ?? 0) < 8) {
        delete fighter.traitState['canglan:eternalWater'];
      }
      delete fighter.traitState['canglan:entryShield'];
    },
  },

  rules: {
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== 3740) return false;
        const ts = fighter.traitState ?? (fighter.traitState = {});
        const rec = ts['canglan:eternalWater'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const before = rec.n ?? 0;
        rec.n = Math.min(8, before + 1);
        ts['canglan:eternalWater'] = rec;
        if (rec.n > before) log?.(`${fighter.name} 获得 1 层「沧海永流」（当前 ${rec.n}/8）`);
        return rec.n > before;
      },
    },

    [RULE_CHANNELS.BLOCKS_SHIELD_GAIN]: {
      priority: 60,
      fn: ({ fighter }) => hasShiyanNoShield(fighter),
    },

    [RULE_CHANNELS.BLOCKS_IMMUNE_GAIN]: {
      priority: 60,
      fn: ({ fighter }) => hasShiyanNoImmune(fighter),
    },

    [RULE_CHANNELS.PINK_SHIELD_CAP]: {
      priority: 60,
      fn: ({ fighter, amount, log }) => {
        const capped = canglanShieldCapPink(fighter, amount, log);
        return capped !== amount ? capped : undefined;
      },
    },

    // S2-2: 原文为「不消耗 PP 值」，0 PP 技能仍不可主动点选；phase==='consume' 返回免扣原因字符串
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 60,
      fn: ({ fighter, slot, phase }) => {
        if (!((slot?.pp ?? 0) > 0) || !isCanglanUnshielded(fighter)) return false;
        return phase === 'consume' ? `${fighter.name} 不处于护盾状态，使用技能不消耗 PP` : true;
      },
    },

    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 60,
      fn: ({ state, side, fighter }) => {
        if (!state || !fighter || !isPvpBattle(state) || side < 0 || side > 1) return false;
        const ss = state.sideState?.[side];
        if (!((ss?.canglanShiyanTears ?? 0) > 0)) return false;
        if (isOffFieldTargetBlocked(state)) return false;
        const foeTeam = state.teams?.[1 - side];
        const canglanAlive = Array.isArray(foeTeam) && foeTeam.some(
          (m) => m && m.hp > 0 && m.monsterId === CANGLAN_ID && m.soul?.id === CANGLAN_1932_SOUL,
        );
        if (!canglanAlive) return false;
        const ts = ensureTraitState(fighter);
        ts['canglan:shiyanTear'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: ss.canglanShiyanTears };
        return true;
      },
    },

    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 60,
      fn: ({ phase, state }) => {
        if (phase !== 'postDeath' || !state) return false;
        clearShiyanTearsIfCanglanDead(state);
        return true;
      },
    },
  },

  primitives: {
    // ===== 怒涛·沧岚 觉醒魂印 (effectIcon:1932) =====
    canglan1932Entry(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      ctx.addShield?.(ctx.self, 400);
      if ((ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self)) {
        const ts = ensureTraitState(ctx.self);
        ts['canglan:entryShield'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };
      }
      return true;
    },

    canglan1932Priority(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return 0;
      if ((ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return 1;
      }
      return 0;
    },

    canglan1932ModifyOutgoing(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const w = canglanWaterCount(ctx.self);
      if (w <= 0) return false;
      ctx.outgoingMul *= 1 + 0.25 * w;
      return true;
    },

    canglan1932BeforeSkill(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const shielded = (ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self);
      if (!shielded) {
        if (ctx.self.traitState?.['canglan:entryShield']) delete ctx.self.traitState['canglan:entryShield'];
        return false;
      }
      addEternalWater(ctx.self, 1, ctx.log);
      return true;
    },

    canglan1932AfterSkill(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const shielded = (ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self);
      if (shielded) return false;
      if (ctx.self.traitState?.['canglan:entryShield']) delete ctx.self.traitState['canglan:entryShield'];
      if (ctx.foe && ctx.foe.hp > 0 && ctx.hit !== false) {
        addShiyanTear(ctx.foe, 1, ctx.state, ctx.log);
        return true;
      }
      return false;
    },

    canglan1932BattleEnd(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx) || ctx.self.hp <= 0) return false;
      const curRound = ctx.state?.round;
      const hitThisRound = curRound != null && (
        ctx.self.lastAttackTakenRound === curRound
        || ctx.self.lastAttackTaken?.r === curRound
      );
      if (hitThisRound) {
        // S3-1: 抵挡对手下 1 次攻击（规范挡伤，非狮盔）
        if (typeof ctx.grantAttackDamageImmune === 'function') {
          ctx.grantAttackDamageImmune(ctx.self, { hits: 1 });
        } else {
          ctx.grantAttackImmune?.(ctx.self, { hits: 1 });
        }
      } else {
        const amt = Math.floor(ctx.self.maxHp * 0.25);
        const gained = ctx.heal?.(ctx.self, amt) ?? 0;
        if (gained > 0 && ctx.foe && ctx.foe.hp > 0) {
          const dealt = ctx.damage(ctx.foe, gained, { channel: 'percent', source: ctx.self });
          ctx.log?.(`${ctx.self.name} 未受击恢复 ${gained} 体力并造成 ${dealt} 点百分比伤害`);
        } else {
          ctx.log?.(`${ctx.self.name} 未受击恢复 ${gained} 体力`);
        }
      }
      if (ctx.foe && ctx.foe.hp > 0 && canglanWaterCount(ctx.self) > 0 && shiyanTearCount(ctx.foe) > 0) {
        ctx.foe.effects = (ctx.foe.effects || []).filter((e) => e.spec?.op !== 'forbidClearReverseStatDown');
        ctx.foe.effects.push({
          id: 1932,
          kind: 'turn',
          turns: 2,
          hits: null,
          shield: null,
          bind: 'target',
          origin: 'soul',
          spec: { op: 'forbidClearReverseStatDown' },
        });
        ctx.log?.(`${ctx.foe.name} 2 回合内无法解除或反转能力下降状态`);
      }
      return true;
    },

    // ===== 沧岚 基础形态魂印 (effectIcon:1014) =====
    canglan1014Entry(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      ctx.addShield?.(ctx.self, 400);
      return true;
    },

    canglan1014Priority(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return 0;
      if ((ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return 1;
      }
      return 0;
    },

    canglan1014ModifyOutgoing(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const stacks = Math.min(4, ctx.self.traitState?.['canglan:1014Amp']?.n ?? 0);
      if (stacks <= 0) return false;
      ctx.outgoingMul *= 1 + 0.25 * stacks;
      return true;
    },

    canglan1014AfterSkill(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const ts = ensureTraitState(ctx.self);
      const rec = ts['canglan:1014Amp'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      if (rec.n < 4) rec.n += 1;
      ts['canglan:1014Amp'] = rec;
      return true;
    },

    canglan1014BattleEnd(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx) || ctx.self.hp <= 0) return false;
      const curRound = ctx.state?.round;
      const hitThisRound = curRound != null && (
        ctx.self.lastAttackTakenRound === curRound
        || ctx.self.lastAttackTaken?.r === curRound
      );
      if (hitThisRound) {
        if (typeof ctx.grantAttackDamageImmune === 'function') {
          ctx.grantAttackDamageImmune(ctx.self, { hits: 1 });
        } else {
          ctx.grantAttackImmune?.(ctx.self, { hits: 1 });
        }
      } else {
        const gained = ctx.heal?.(ctx.self, 250) ?? 0;
        if (gained > 0 && ctx.foe && ctx.foe.hp > 0) {
          ctx.damage(ctx.foe, gained, { channel: 'fixed', source: ctx.self });
        }
      }
      return true;
    },
  },

  sideEffects: {
    // 2262 (水月幽溟, Category 4): 对手的蚀砚之泪滴数高于自身的永恒之水道数时获得道数等同于蚀砚之泪滴数的永恒之水
    // M2-4: 按原文累加 `tears` 道永恒之水（上限 8），而非覆盖设置为 `tears`
    2262: {
      shape: '',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const tears = shiyanTearCount(c.target);
        const cur = canglanWaterCount(c.self);
        if (tears <= cur) return false;
        addEternalWater(c.self, tears, c.log);
        return true;
      },
    },

    // 2263 (王·澥宇浮岚, Category 2): 消耗自身的护盾值，每消耗{0}点附加给对手1回合的冻伤与1滴蚀砚之泪
    // M3-3: 前移至 `skillEffect`（伤害前且早于无盾攻后加泪），经 `breakShield` 触发破盾光环，经 `addShiyanTear` 同步印记
    2263: {
      shape: 'n',
      skillEffect(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const shield = c.self.shield ?? 0;
        if (shield <= 0 || !(a[0] > 0)) return false;
        c.self.shieldLostThisRound = (c.self.shieldLostThisRound ?? 0) + shield;
        if (c.self.traitState?.['canglan:entryShield']) delete c.self.traitState['canglan:entryShield'];
        breakShield(c.self, c.target, c);
        c.log?.(`${c.self.name} 消耗全部 ${shield} 点护盾`);
        const count = Math.floor(shield / a[0]);
        if (count > 0 && c.target && c.target.hp > 0) {
          const freezeId = engineStatusFromClient(FREEZE_CLIENT_IDX);
          for (let k = 0; k < count; k++) {
            if (freezeId) putStatus(c, 'foe', freezeId, 1);
          }
          addShiyanTear(c.target, count, c.state, c.log);
        }
        return true;
      },
    },

    // 2264 (王·浩露倾天, Category 2): 附加自身最大体力{0}%百分比伤害，每有1道永恒之水改1/8为真伤，对手每有1滴蚀砚之泪改1/4为吸取
    2264: {
      shape: 'p',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const base = Math.floor((c.self.maxHp * a[0]) / 100);
        if (base <= 0) return false;
        const waters = canglanWaterCount(c.self);
        const tears = shiyanTearCount(c.target);
        const truePart = Math.floor((base * waters) / 8);
        const pctPart = base - truePart;
        let totalDealt = 0;
        if (pctPart > 0) totalDealt += h.hurt(c, c.target, { fixed: pctPart }, 'percent');
        if (truePart > 0 && c.target.hp > 0) totalDealt += h.hurt(c, c.target, { fixed: truePart }, 'trueDamage');
        if (totalDealt > 0) {
          c.log?.(`${c.target.name} 受到 ${totalDealt} 点王·浩露倾天伤害（真伤占比 ${waters}/8）`);
        }
        if (tears > 0 && totalDealt > 0 && c.self.hp > 0) {
          const drainAmt = Math.floor((totalDealt * tears) / 4);
          if (drainAmt > 0) {
            const gained = h.skillHeal(c, c.self, drainAmt);
            c.log?.(`${c.self.name} 蚀砚之泪（${tears}/4）吸取恢复 ${gained} 点体力`);
          }
        }
        return totalDealt > 0;
      },
    },
  },
});

registerSpiritPlugin(canglanPlugin, { replace: true });
registerSoulCompiler('spirit:3740:soul:1014', compileCanglan1014, { priority: 200 });
