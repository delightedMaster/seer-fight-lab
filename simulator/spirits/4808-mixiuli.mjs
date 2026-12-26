/**
 * #4808 讳迹·米修莉 (effectIcon:1999) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1999`，`boss无效`）：
 *   - S1-1 登场攻先 +3 与 3 次递减：登场重置 `mxDecayCount = 0`（下场重置），每回合末攻先 -1、吸血 -10% 并回 240 体（最多 3 次）。
 *   - S1-2 攻后吸体（Gap Audit L348 `SYS-02` 修复）：使用攻击技能后按 `50%→20%` 吸取对手最大体力，
 *     回血严格按实际伤害 `dealt` 而非标称 `amt`。
 *   - S1-3 递减前攻技断回合流血（Gap Audit L348 修复）：移至 `onSkillHit`（伤害结算与技效之前），
 *     `decay < 3` 时消除对手回合类效果，成功则令对手流血（`id:16`）。
 *   - S2-1/S2-2 回合初高低体分叉：低体属性技先制 +1 且回合末全技能回 `1 + 敌属技数` PP；
 *     高体攻击技先制 +1 且攻伤通用加算 `+20% × (1 + 敌攻技数)`。
 *   - S3-1 未击败入魅 / 必中（Gap Audit L348 修复）：对手流血则附专属印记「入魅」（`mxCharmed`），
 *     否则下回合必中；「入魅」经 `RULE_CHANNELS.CONVERT_SELECTED_MOVE` 在 `isControlled` 判定之后消费，
 *     将技能转化为 `13749 摸摸`（保留原 `slot` 扣 PP），避免被控时白白消耗。
 * - 专属 SideEffects（4 项；共享 `817` 留存 `meta-batch10b.mjs`，共享 `1686` 留存 `meta-batch9a.mjs`）：
 *   - 978  (不昼狂欢曲, Gap Audit L348 `SYS-05` 修复): 吸取并反转对手能力提升；检查 `blocksClearStatUp` 与 `hasLockStatUp`，
 *          且对手免弱仅吸取时亦清除正强化并触发 `procStatUpClearedAuras`。
 *   - 1011 (步夜之靴, Gap Audit L348 `SYS-07` 修复): 修复持续回合数（移除后手 +1）；迁入 `INTERCEPT_ATTACK_BLOCK`
 *          （不受普通 `ignoreAttackImmune` 穿透，仅受 `canReflect === false` 如水王四泪穿挡伤影响），
 *          反扣等量伤害改为 `'trueDamage'` 真实伤害通道。
 *   - 2326 (不昼狂欢曲): 击败对手时为对方下只出战精灵附加入魅（兼容 `afterAttack` 即时击杀与 `unbeatenEnd` 魂印追杀）。
 *   - 2328 (不昼狂欢曲): 后出手时威力提升 `{0}%`（条件变威力）。
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  STAT_KEYS,
  addStage,
  setStage,
} from '../kernel/index.mjs';
import { applyChanneledDamage, applyOutgoingAmp, fastGetMoveById } from '../effects/ops.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { hasLockStatUp, isActiveEffect } from '../effects/spec-op-handlers.mjs';
import {
  STATUS_DEFS,
  addWeaknessLayer,
  applyStatusResult,
  engineStatusFromClient,
} from '../statuses.mjs';

export const MIXIULI_4808_ID = 4808;

const MOMO_MOVE_FALLBACK = Object.freeze({
  ID: 13749,
  Name: '摸摸',
  Category: 1,
  Power: 0,
  Priority: 0,
  Accuracy: 100,
  MaxPP: 40,
  SideEffect: [450],
  SideEffectArg: [88, 331],
});

/** Per-action dedupe guard for SE#978 across `ON_BEFORE_ATTACK_STRIKE` and `skillEffect` (no bare `_` fields). */
const APPLIED_978 = new WeakSet();

function slotCategory(slot, data) {
  if (!slot) return null;
  if (slot._cat != null) return Number(slot._cat);
  if (slot.Category != null) return Number(slot.Category);
  if (slot.move?.Category != null) return Number(slot.move.Category);
  if (slot.id != null && data?.moves) {
    const m = fastGetMoveById(data, slot.id);
    if (m?.Category != null) return Number(m.Category);
  }
  return null;
}

function collectFighterMoveSlots(fighter) {
  const slots = Array.isArray(fighter?.moves) ? [...fighter.moves] : [];
  if (fighter?.fifthMove) {
    const fid = fighter.fifthMove.ID ?? fighter.fifthMove.id;
    const already = fid != null && slots.some(s => (s?.id ?? s?.ID) === fid);
    if (!already) {
      slots.push({
        id: fid,
        _cat: fighter.fifthMove.Category != null ? Number(fighter.fifthMove.Category) : undefined,
        move: fighter.fifthMove,
        fifth: true,
      });
    }
  }
  return slots;
}

function addPriorityDelta(ctx, delta) {
  if (!delta) return false;
  ctx.priorityAdd = (ctx.priorityAdd ?? 0) + delta;
  if (typeof ctx.priority === 'number') ctx.priority += delta;
  return true;
}

function clearTurnEffectsOn(ctx, target) {
  if (!target) return { cleared: 0, blocked: false };
  if (typeof ctx?.clearRound === 'function') return ctx.clearRound(target);
  if (typeof ctx?.clearTurnEffects === 'function') return ctx.clearTurnEffects(target);
  return { cleared: 0, blocked: false };
}

function wasTurnClearSuccess(res) {
  if (res === true) return true;
  return Boolean(res && !res.blocked && (res.cleared ?? 0) > 0);
}

function inflictStatusViaSoul(ctx, source, victim, statusId, turns = null, extraOpts = {}) {
  if (!victim || victim.hp <= 0 || !STATUS_DEFS[statusId]) return false;
  const ignoreImmunity = Boolean(source?._shenhunIgnoreStatus);
  if (!ignoreImmunity && ctx?.blocksStatus?.(victim, statusId)) {
    ctx?.log?.(`${victim.name} 免疫异常，${STATUS_DEFS[statusId].name}未生效`);
    return false;
  }
  const rng = ctx?.random ?? Math.random;
  if (statusId === 11 && turns == null) {
    return addWeaknessLayer(victim, ctx?.log ?? (() => {}), source, false, rng, { ignoreImmunity });
  }
  return applyStatusResult(victim, statusId, turns, ctx?.log, source, rng, { ignoreImmunity, ...extraOpts }).succeeded;
}

function resolveFoeSide(c) {
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.self) ?? -1;
  if (idx === 0) return 1;
  if (idx === 1) return 0;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s++) {
      if (c.state.teams[s]?.includes(c.self)) return 1 - s;
    }
  }
  return c.state?.fighters?.indexOf(c.target) ?? -1;
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

// ==================== #4808 讳迹·米修莉 Helpers ====================

export function mixiuliApplyCharm(target, log) {
  if (!target) return false;
  ensureTraitState(target).mxCharmed = true;
  log?.(`${target.name} 陷入「入魅」标记（米修莉在场时下次技能转化为摸摸）`);
  return true;
}

export function mixiuliHasCharm(fighter) {
  return Boolean(fighter?.traitState?.mxCharmed);
}

export function mixiuliTryConsumeCharmForMove(actor, opponent, log) {
  if (!actor?.traitState?.mxCharmed) return null;
  if (!opponent || opponent.monsterId !== MIXIULI_4808_ID || opponent.hp <= 0) return null;
  actor.traitState.mxCharmed = false;
  log?.(`${actor.name} 受「入魅」影响，本次技能转化为「摸摸」并解除入魅`);
  return 13749;
}

export function mixiuliHasMustHit(fighter, state) {
  const r = fighter?.traitState?.mxMustHitRound;
  return r != null && r === state?.round;
}

/**
 * SE#978: 吸取并反转对手能力提升状态（Gap Audit L348 `SYS-05` 修复）。
 * 同时校验 `blocksClearStatUp` 与 `hasLockStatUp`；若对手免弱但未免消吸强，
 * 仍清除对手正强化至 0 并转移至自身，且始终触发 `procStatUpClearedAuras`。
 */
export function applyStealAndReverseFoeUp4808(c) {
  if (!c?.self || !c?.target || c.target.hp <= 0) return false;
  const dedupeKey = c.strike ?? c;
  if (APPLIED_978.has(dedupeKey)) return false;
  if (c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) {
    c.log?.(`${c.target.name} 的能力提升受到保护，无法吸取与反转`);
    return false;
  }
  const got = {};
  for (const k of STAT_KEYS) {
    const v = c.target.stages?.[k] ?? 0;
    if (v > 0) got[k] = v;
  }
  const keys = Object.keys(got);
  if (!keys.length) return false;
  APPLIED_978.add(dedupeKey);

  const canSelfUp = c.canStage ? c.canStage(c.self, 1) : true;
  if (canSelfUp) {
    for (const k of keys) addStage(c.self, k, got[k]);
  }

  const foeImmuneDown = Boolean(c.blocksStatDown?.(c.target))
    || (c.canStage ? !c.canStage(c.target, -1) : false);
  if (!foeImmuneDown) {
    for (const k of keys) setStage(c.target, k, -got[k]);
    c.log?.(`${c.self.name} 吸取并反转了 ${c.target.name} 的 ${keys.length} 项能力提升`);
  } else {
    for (const k of keys) setStage(c.target, k, 0);
    c.log?.(`${c.self.name} 吸取了 ${c.target.name} 的 ${keys.length} 项能力提升（${c.target.name} 免疫能力下降，反转未生效）`);
  }
  procStatUpClearedAuras(c.target, c.self, keys.length, c);
  return true;
}

/**
 * SE#1011: 免疫攻击红伤并以 `'trueDamage'` 真实伤害通道反扣对手等量体力（Gap Audit L348 修复）。
 * 位于 `INTERCEPT_ATTACK_BLOCK`（不被普通 `ignoreAttackImmune` 穿透，仅受 `canReflect === false` 如水王四泪穿挡伤影响）。
 */
export function resolve1011ReflectAtkDamage({ target, attacker, move, amount, canReflect = true, log, ctx }) {
  if (!target || !(amount > 0) || canReflect === false) return { immune: false, reflected: 0 };
  if (!move || ![1, 2].includes(Number(move.Category))) return { immune: false, reflected: 0 };
  const fx = (target.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'mxReflectAtkDamage');
  if (!fx) return { immune: false, reflected: 0 };

  const chance = fx.spec.chance ?? 100;
  const rng = ctx?.random ?? Math.random;
  if (chance < 100 && rng() * 100 >= chance) {
    return { immune: false, reflected: 0 };
  }

  const rawDmg = Math.max(0, Math.floor(amount));
  let reflected = 0;
  if (rawDmg > 0 && attacker && attacker.hp > 0) {
    if (ctx?.damage) {
      reflected = ctx.damage(attacker, rawDmg, { channel: 'trueDamage', source: target, reflected: true });
    } else {
      reflected = Math.min(attacker.hp, rawDmg);
      attacker.hp -= reflected;
    }
  }
  (log ?? ctx?.log)?.(`${target.name} 触发「步夜之靴」，免疫本次 ${rawDmg} 点攻击红伤并对 ${attacker?.name ?? '对手'} 造成 ${reflected} 点真实伤害`);
  return { immune: true, reflected };
}

function apply2326CharmNextEntry(c) {
  if (!isKo(c) || !c.state) return false;
  const foeSide = resolveFoeSide(c);
  if (foeSide !== 0 && foeSide !== 1) return false;
  if (!c.state.pendingNextEntryCharm) c.state.pendingNextEntryCharm = [false, false];
  c.state.pendingNextEntryCharm[foeSide] = true;
  c.log?.(`${c.self.name} 击败对手，对方下只精灵登场将陷入「入魅」`);
  return true;
}

// ==================== 单文件插件注册 ====================

export const mixiuli4808 = defineSpirit({
  id: MIXIULI_4808_ID,
  slug: 'mixiuli',
  name: '讳迹·米修莉',
  soulId: 'effectIcon:1999',
  coreMoveIds: [38055, 38054, 38053, 29128, 29127],
  compilerPriority: 200,
  soulTextIncludes: ['吸取对手最大体力的50%', '入魅'],
  families: ['meta-mixiuli-4808'],

  observe(f, _ctx, out) {
    const ts = f.traitState;
    out.s0 = Math.min(1, (ts?.mxDecayCount ?? 0) / 3);
    out.s1 = Math.min(1, (ts?.mxFoeAtkCount ?? 0) / 3);
    out.s2 = Math.min(1, (ts?.mxFoeAttrCount ?? 0) / 3);
  },
  assumptions: [
    '讳迹·米修莉（1999）：登场攻技先+3且用后吸敌50%最大体力（按实际伤害回血），每回合末递减1先制与10%吸取换回240体（最多3次），递减前攻技命中时（伤害前）消回合成功令敌流血；回合初体力<敌则属技先+1且回合末全技回1+敌属技数PP，>敌则攻技先+1且增伤20%×(1+敌攻技数)；未击败时敌流血则附入魅否则下回合必中',
  ],

  rules: {
    // S3-1 / SE#2326: 对手新精灵登场承接「入魅」
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 30,
      fn: ({ state, side, fighter, log }) => {
        if (state?.pendingNextEntryCharm?.[side]) {
          state.pendingNextEntryCharm[side] = false;
          return mixiuliApplyCharm(fighter, log);
        }
        return false;
      },
    },

    // S3-1 (Gap Audit L348): 在 `isControlled` 判定之后消费「入魅」，转化为 13749 摸摸（保留原 slot 扣 PP）
    [RULE_CHANNELS.CONVERT_SELECTED_MOVE]: {
      priority: 40,
      fn: ({ fighter, foe, slot, data, getMoveById, log }) => {
        if (!fighter?.traitState?.mxCharmed) return null;
        if (!foe || foe.monsterId !== MIXIULI_4808_ID || foe.hp <= 0) return null;
        fighter.traitState.mxCharmed = false;
        log?.(`${fighter.name} 受「入魅」影响，本次技能转化为「摸摸」并解除入魅`);
        const momoMove = (typeof getMoveById === 'function' ? getMoveById(data, 13749) : null)
          ?? { ...MOMO_MOVE_FALLBACK };
        return { move: momoMove, slot };
      },
    },

    // SE#978 + SE#2328: 后手触发变威力时，提前吸取并反转强化以重算伤害
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 30,
      fn: ({ turnIndex, move, strike }) => {
        if (turnIndex === 1 && move?.SideEffect?.includes(978) && move?.SideEffect?.includes(2328)) {
          return applyStealAndReverseFoeUp4808(strike);
        }
        return false;
      },
    },

    // SE#1011 (Gap Audit L348): 规范挡伤时点，不被普通穿盔穿透，反扣真伤
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 30,
      fn: (query) => resolve1011ReflectAtkDamage(query).immune,
    },

    // S3-1: 未击败且对手未流血 → 下回合必中
    [RULE_CHANNELS.FORCE_MUST_HIT]: {
      priority: 30,
      fn: ({ fighter, state }) => mixiuliHasMustHit(fighter, state),
    },
  },

  specOps: {
    mxReflectAtkDamage: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx) {
        const res = resolve1011ReflectAtkDamage({
          target: ctx.self,
          attacker: ctx.target ?? ctx.foe,
          move: ctx.move,
          amount: ctx.rawDamage ?? ctx.damageAmount ?? ctx.dealt ?? 0,
          canReflect: ctx.canReflect !== false,
          log: ctx.log,
          ctx,
        });
        return { handled: true, immune: res.immune, reflected: res.reflected };
      },
    },
  },

  timings: {
    onEntry(ctx) {
      const self = getSelf(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      ensureTraitState(self).mxDecayCount = 0;
      ctx.log?.(`${self.name} 登场，攻击先制 +3 与 50% 吸体衰减计数重置`);
      return true;
    },

    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const data = ctx.data ?? ctx.state?.data;
      const slots = collectFighterMoveSlots(foe);
      let attrCount = 0;
      let atkCount = 0;
      for (const sl of slots) {
        const cat = slotCategory(sl, data);
        if (cat === 4) attrCount += 1;
        else if (cat === 1 || cat === 2) atkCount += 1;
      }
      const round = getRound(ctx);
      const ts = ensureTraitState(self);
      if (self.hp < foe.hp) {
        ts.mxLowHpRound = round;
        ts.mxFoeAttrCount = attrCount;
        if (ts.mxHighHpRound === round) delete ts.mxHighHpRound;
        ctx.log?.(`${self.name} 回合初体力低于对手（对手属性技 ${attrCount} 个）：本回合属性技先制 +1，回合末全技能回 ${1 + attrCount} PP`);
        return true;
      }
      if (self.hp > foe.hp) {
        ts.mxHighHpRound = round;
        ts.mxFoeAtkCount = atkCount;
        if (ts.mxLowHpRound === round) delete ts.mxLowHpRound;
        ctx.log?.(`${self.name} 回合初体力高于对手（对手攻击技 ${atkCount} 个）：本回合攻击技先制 +1 且攻伤 +${20 + 20 * atkCount}%`);
        return true;
      }
      if (ts.mxLowHpRound === round) delete ts.mxLowHpRound;
      if (ts.mxHighHpRound === round) delete ts.mxHighHpRound;
      return false;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      if (!self || !ctx.move || !isPvpBattle(ctx)) return false;
      const cat = Number(ctx.move.Category);
      const round = getRound(ctx);
      const ts = self.traitState || {};
      let delta = 0;
      if (cat === 1 || cat === 2) {
        delta += Math.max(0, 3 - (ts.mxDecayCount || 0));
        if (ts.mxHighHpRound === round) delta += 1;
      } else if (cat === 4) {
        if (ts.mxLowHpRound === round) delta += 1;
      }
      return addPriorityDelta(ctx, delta);
    },

    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      if (!self || !ctx.move || !isPvpBattle(ctx)) return false;
      const cat = Number(ctx.move.Category);
      if (cat !== 1 && cat !== 2) return false;
      const round = getRound(ctx);
      const ts = self.traitState || {};
      if (ts.mxHighHpRound !== round) return false;
      const pct = 20 + 20 * (ts.mxFoeAtkCount || 0);
      return applyOutgoingAmp(ctx, pct);
    },

    // S1-3 (Gap Audit L348): 伤害前（`onSkillHit`）执行断回合与流血判定，而非 `afterSkill`
    onSkillHit(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const cat = Number(ctx.move?.Category);
      if (cat !== 1 && cat !== 2) return false;
      const decay = self.traitState?.mxDecayCount || 0;
      if (decay >= 3) return false;
      const res = clearTurnEffectsOn(ctx, foe);
      if (wasTurnClearSuccess(res)) {
        const bleedId = engineStatusFromClient(16) ?? 4;
        ctx.log?.(`${self.name} 消除 ${foe.name} 回合类效果成功，尝试附加流血`);
        inflictStatusViaSoul(ctx, self, foe, bleedId, null);
        return true;
      }
      return false;
    },

    // S1-2 (Gap Audit L348, SYS-02): 按实际吸取伤害 `dealt` 回血而非标称 `amt`
    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const cat = Number(ctx.move?.Category);
      if (cat !== 1 && cat !== 2) return false;

      const decay = self.traitState?.mxDecayCount || 0;
      const pct = Math.max(0, 50 - 10 * decay);
      const dmgCtx = ctx.self === self ? ctx : { ...ctx, self };
      if (pct > 0 && foe.hp > 0) {
        const amt = Math.floor((foe.maxHp * pct) / 100);
        if (amt > 0) {
          const dealt = applyChanneledDamage(dmgCtx, foe, amt, 'percent');
          const gained = dealt > 0 && ctx.heal ? ctx.heal(self, dealt) : 0;
          ctx.log?.(`${self.name} 魂印吸取 ${foe.name} 最大体力的 ${pct}%（造成 ${dealt} 点百分比伤害，恢复 ${gained} 点体力）`);
          return true;
        }
      }
      return false;
    },

    unbeatenEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const bleedId = engineStatusFromClient(16) ?? 4;
      const foeBleeding = (foe.statuses || []).some(s => s.id === bleedId);
      if (foeBleeding) {
        mixiuliApplyCharm(foe, ctx.log);
      } else {
        const nextRound = getRound(ctx) + 1;
        ensureTraitState(self).mxMustHitRound = nextRound;
        ctx.log?.(`${self.name} 未击败对手且对手未流血，下回合所有技能必定命中`);
      }
      return true;
    },

    turnEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let fired = false;

      if ((ts.mxDecayCount || 0) < 3) {
        ts.mxDecayCount = (ts.mxDecayCount || 0) + 1;
        if (self.hp > 0) {
          const gained = ctx.heal ? ctx.heal(self, 240) : 0;
          ctx.log?.(`${self.name} 回合结束衰减（${ts.mxDecayCount}/3），恢复 ${gained} 点体力`);
        }
        fired = true;
      }

      if (ts.mxLowHpRound === round && self.hp > 0) {
        const ppAdd = 1 + (ts.mxFoeAttrCount || 0);
        let changed = false;
        for (const sl of self.moves || []) {
          if (!sl) continue;
          const cap = sl.maxPp ?? sl.pp;
          if (cap > 0 && sl.pp < cap) {
            sl.pp = Math.min(cap, sl.pp + ppAdd);
            changed = true;
          }
        }
        if (changed) {
          ctx.log?.(`${self.name} 回合结束恢复所有技能 ${ppAdd} 点 PP`);
        }
        fired = true;
      }

      return fired;
    },
  },

  // 仅注册 4 项 4808 专属 SideEffects（共享 817 留存 meta-batch10b.mjs，共享 1686 留存 meta-batch9a.mjs）
  sideEffects: {
    // 978 (不昼狂欢曲): 吸取并反转对手能力提升状态（伤害前 `skillEffect`）
    978: {
      shape: '',
      label: '吸取并反转能力提升',
      hooks: ['skillEffect'],
      apply(c) {
        return applyStealAndReverseFoeUp4808(c);
      },
    },

    // 1011 (步夜之靴, Gap Audit L348 `SYS-07`): {0}回合内有{1}%的概率免疫对手攻击技能造成的伤害并直接扣除对手等量真伤（移除后手+1）
    1011: (h) => ({
      shape: 'tc',
      label: '免疫攻击红伤并直接扣血',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 1011, a[0], { spec: { op: 'mxReflectAtkDamage', chance: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内有 ${a[1]}% 概率免疫攻击红伤并直接扣除对手等量真实伤害`);
        return true;
      },
    }),

    // 2328 (不昼狂欢曲): 后出手时威力提升{0}%（条件变威力）
    2328: {
      shape: 'p',
      hooks: ['power'],
      apply(c, a) {
        const movedLast = c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false;
        if (!movedLast) return false;
        const base = c.power ?? c.move?.Power ?? 0;
        c.power = Math.floor((base * (100 + a[0])) / 100);
        c.isVariablePower = true;
        c.variablePower = true;
        return true;
      },
    },

    // 2326 (不昼狂欢曲): 击败对手时为对方下只精灵附加入魅
    2326: (h) => ({
      shape: '',
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack' && c.target && c.target.hp > 0 && h?.scheduleUnbeaten) {
          return h.scheduleUnbeaten(c, 2326, a, 'ko');
        }
        return apply2326CharmNextEntry(c);
      },
    }),
  },
});

registerSpiritPlugin(mixiuli4808, { replace: true });
