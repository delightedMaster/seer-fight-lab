/**
 * #4761 琉梦 (effectIcon:1972) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1972`）：
 *   1. 开战时种下「希望之花」，且除自身外对方精灵每有一个含“秒杀”的特性（含瞬杀特性与魂印含“秒杀”文本），己方危机感 +1。
 *   2. 登场时 1 回合内免疫并反弹异常状态，若至战阶结束未免疫过异常（经 `ON_STATUS_APPLIED_OBSERVE` 追踪），则恢复最大体力 1/3。
 *   3. 回合初若对手为自身天敌则当回合受攻伤 -50%，若自身为对手天敌则全技能回 1 PP 且当回合先制 +1（互克双生效）。
 *   4. 「希望之花」每回合末成长 `危机感 × 2`（即便离场或阵亡亦持续推进，经 `ON_ROUND_LIFECYCLE` `phase: 'postRound'`）；
 *      - 未转化前己方精灵被秒杀击败则摧毁希望之花并令对手场上精灵全部技能 PP 归 0（`ON_INSTANT_KILL_DEFEAT`）；
 *      - 成长至 100 点转化为永久团队效果「希望」：免疫秒杀（`IMMUNE_INSTANT_KILL`）、受攻伤 -25%（`INCOMING_ATTACK_EXTRA_MUL`）、
 *        受固/粉伤 -25%（`PINK_INCOMING_SCALE`）、每回合首次进入异常时消除对手回合类效果（`ON_STATUS_APPLIED_OBSERVE`）。
 * - 专属核心技能 SideEffects（6 项 ONLY；多精灵共享 SE `2158` [4761/3886] 与 `2302` [4761/4840] 归入 `simulator/effects/meta-shared.mjs`）：
 *   - 2200 (无言之浅眠):   令双方 {0}，任意一方未触发则额外令对手 {1}
 *   - 1687 (怀晦之亟盼):   {0} 回合内免疫并反弹所有控制类异常状态（`specOps.immuneReflectControl`）
 *   - 2173 (怀晦之亟盼):   将对手所处异常转移给自身，每转移 1 项令对手随机 {0} 项技能 PP 归零
 *   - 1785 (绝念之先驱):   {0} 回合内每回合用技吸取对手最大体力 1/{1}，满体力时回复己方场下存活精灵 {2} 点体力（`skillGate` + `specOps.drainFracBenchHeal`）
 *   - 2304 (倒错之呓语):   技能无效时消回合且按危机感附控制异常，每有 1 种未触发封对手属技 1 回合并重触 1 回合登场效果
 *   - 2305 (无觉之长梦):   全场双方共享 1 次：存希望之花则献祭全部体力使危机感 +1；已被摧毁则获 10 层魔王咒怨
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  emitBattleLog,
  hasTraitOp,
  effectiveMaxHpOf,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  calcTypeEffectiveness,
} from '../kernel/index.mjs';
import {
  addDevilCurse,
  applyChanneledDamage,
  clearMoveSlotsPp,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  clearStatuses,
  engineStatusFromClient,
} from '../statuses.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { isActiveEffect, isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';

const LIUMENG_ID = 4761;
const LIUMENG_SOUL_ID = 'effectIcon:1972';
const eng = (idx) => engineStatusFromClient(idx);

const CONTROL_STATUS_IDS = Object.freeze(
  Object.values(STATUS_DEFS).filter((d) => d && d.control).map((d) => d.id),
);

export const LIUMENG_1972_ASSUMPTION =
  '琉梦（1972）：开战种下希望之花并按敌方含秒杀特性数提升危机感；登场1回合免弹异常，战阶末未免疫则回1/3体；回合初敌为天敌当回合受攻-50%，己为天敌全技回1PP且先+1；希望之花满100转为希望（boss无效）';

const _soulDescByIdCache = new WeakMap();
function getSoulDescById(soulDefs) {
  if (!Array.isArray(soulDefs)) return null;
  let map = _soulDescByIdCache.get(soulDefs);
  if (map) return map;
  map = new Map();
  for (let i = 0; i < soulDefs.length; i += 1) {
    const def = soulDefs[i];
    if (def?.id && def.description) map.set(def.id, def.description);
  }
  _soulDescByIdCache.set(soulDefs, map);
  return map;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function pickRandomDistinct(pool, count, rngFn) {
  const rng = typeof rngFn === 'function' ? rngFn : Math.random;
  const copy = [...pool];
  const out = [];
  const take = Math.min(count, copy.length);
  for (let i = 0; i < take; i += 1) {
    const idx = Math.floor(rng() * copy.length);
    out.push(copy.splice(idx, 1)[0]);
  }
  return out;
}

function applyChanneledDamageSafe(c, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof c?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof c.applyPink === 'function') && (!needTrue || typeof c.applyTrue === 'function')) {
      return applyChanneledDamage(c, target, amt, channel);
    }
    return c.damage(target, amt, { channel, source: c.self });
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function skillHealSafe(h, c, fighter, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || amt <= 0) return 0;
  if (h?.skillHeal) return h.skillHeal(c, fighter, amt);
  if (typeof c?.heal === 'function') return c.heal(fighter, amt);
  const cap = effectiveMaxHpOf(fighter) ?? fighter.maxHp ?? fighter.hp;
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + amt);
  return Math.max(0, fighter.hp - before);
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamageSafe(c, target, amt, 'percent');
  const gained = skillHealSafe(null, c, c.self, amt);
  c.log?.(`${c.self.name} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function clearFoeRoundEffects(c) {
  const target = c?.target;
  if (!target) return { cleared: false, blocked: false, count: 0 };
  if (typeof c.clearRound === 'function') {
    const res = c.clearRound(target);
    if (typeof res === 'boolean') return { cleared: res, blocked: false, count: res ? 1 : 0 };
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    return { cleared: !blocked && count > 0, blocked, count };
  }
  const keep = [];
  let removed = 0;
  for (const e of target.effects || []) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null && e.origin !== 'trait') {
      removed += 1;
    } else {
      keep.push(e);
    }
  }
  if (removed > 0) {
    target.effects = keep;
    c.log?.(`${target.name} 的 ${removed} 个回合类效果被消除`);
  }
  return { cleared: removed > 0, blocked: false, count: removed };
}

function tickHopeFlowerForSide(state, side, log = null) {
  if (!liumengHasHopeFlower(state, side)) return false;
  const ss = state.sideState[side];
  const round = state.round ?? 0;
  if (ss.liumengHopeTickedRound === round) return false;
  ss.liumengHopeTickedRound = round;
  const crisis = liumengCrisis(state, side);
  const add = crisis * 2;
  ss.liumengHopeFlowerGrowth = Math.min(100, (ss.liumengHopeFlowerGrowth ?? 0) + add);
  emitBattleLog(log, `「希望之花」成长 +${add}（当前 ${ss.liumengHopeFlowerGrowth}/100，危机感 ${crisis}）`);
  if (ss.liumengHopeFlowerGrowth >= 100) {
    ss.liumengHopeFlowerActive = false;
    ss.liumengHopeActive = true;
    emitBattleLog(log, '「希望之花」成长至 100 点，转化为永久团队效果「希望」！');
  }
  return true;
}

// ==================== Exported Helpers ====================

export function isLiumengFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:4761:onBattleStart')
    || hasTraitOp(fighter, 'spirit:4761:onEntry')
    || hasTraitOp(fighter, 'liumengBattleStart')
    || hasTraitOp(fighter, 'liumengOnEntry')
    || (fighter?.monsterId === LIUMENG_ID && fighter?.soul?.id === LIUMENG_SOUL_ID);
}

/** 己方当前危机感（恒常存在，初始为 1；叠加骑士决斗·落败等团队危机感）。 */
export function liumengCrisis(state, side) {
  if (!state || side < 0) return 1;
  const ss = state.sideState?.[side];
  const base = Math.max(1, ss?.liumengCrisis ?? 1);
  const duelExtra = Math.max(0, ss?.crisis ?? 0);
  return base + duelExtra;
}

/** 增加己方危机感（如 SE 2305）。 */
export function liumengAddCrisis(state, side, delta, log = null) {
  if (!state || side < 0 || !Number.isFinite(delta) || delta === 0) return liumengCrisis(state, side);
  const ss = ensureSideStateObj(state, side);
  const cur = Math.max(1, ss.liumengCrisis ?? 1);
  ss.liumengCrisis = Math.max(1, cur + Math.trunc(delta));
  emitBattleLog(log, `己方「危机感」+${Math.trunc(delta)}（当前 ${ss.liumengCrisis} 点）`);
  return ss.liumengCrisis;
}

/** 己方是否仍存在未转化且未被摧毁的「希望之花」。 */
export function liumengHasHopeFlower(state, side) {
  if (!state || side < 0 || !isPvpBattle(state)) return false;
  const ss = state.sideState?.[side];
  return Boolean(ss?.liumengHopeFlowerActive && !ss?.liumengHopeFlowerDestroyed && !ss?.liumengHopeActive);
}

/** 己方的「希望之花」是否已被摧毁。 */
export function liumengHopeFlowerDestroyed(state, side) {
  if (!state || side < 0) return false;
  return Boolean(state.sideState?.[side]?.liumengHopeFlowerDestroyed);
}

/**
 * 团队永久「希望」（希望之花成长至 100 点转化）：
 * ① 免疫秒杀；② 受攻/固/粉伤额外 -25%；③ 每回合首次进入异常时消除对手回合类效果。
 */
export function liumengHasHope(state, side) {
  if (!state || side < 0 || !isPvpBattle(state)) return false;
  return Boolean(state.sideState?.[side]?.liumengHopeActive === true);
}

/**
 * 希望效果 ③：己方精灵每回合首次进入异常状态时消除对手回合类效果。
 */
export function liumengOnHopeStatusInflicted(state, victimSide, clearRoundFn, log = null) {
  if (!liumengHasHope(state, victimSide)) return false;
  const ss = state.sideState[victimSide];
  const round = state.round ?? 0;
  if (ss.liumengHopeClearRound === round) return false;
  ss.liumengHopeClearRound = round;
  const foe = state.fighters?.[1 - victimSide];
  if (foe && foe.hp > 0 && typeof clearRoundFn === 'function') {
    clearRoundFn(foe);
  }
  emitBattleLog(log, `「希望」生效：己方本回合首次进入异常状态，消除 ${foe?.name ?? '对手'} 回合类效果`);
  return true;
}

/**
 * 希望之花被秒杀摧毁：若己方希望之花未转化前有己方精灵被秒杀击败，
 * 摧毁希望之花并令对手场上精灵所有技能 PP 归 0。
 */
export function liumengOnInstantKillDefeat(state, deadSide, killer = null, log = null) {
  if (!liumengHasHopeFlower(state, deadSide)) return false;
  const ss = state.sideState[deadSide];
  ss.liumengHopeFlowerActive = false;
  ss.liumengHopeFlowerDestroyed = true;
  const foeActive = killer ?? state.fighters?.[1 - deadSide] ?? null;
  if (foeActive && Array.isArray(foeActive.moves)) {
    for (const sl of foeActive.moves) {
      if (sl) sl.pp = 0;
    }
  }
  emitBattleLog(log, `己方精灵被秒杀效果击败，「希望之花」被摧毁，${foeActive?.name ?? '对手'} 所有技能 PP 归 0！`);
  return true;
}

/**
 * 登场回合免疫/反弹异常时调用，取消战阶末 1/3 回血。
 */
export function liumengMarkImmunityTriggered(fighter, state = null) {
  if (!fighter?.traitState) return false;
  const ts = fighter.traitState;
  const round = state?.round ?? null;
  if (!ts.liumengEntryActive && (round == null || ts.liumengEntryRound !== round)) return false;
  ts.liumengEntryImmTriggered = true;
  return true;
}

/**
 * 重新触发琉梦登场效果（1 回合免疫并反弹全部异常 + 战阶末未免疫回 1/3 体力），供 SE 2304 调用。
 */
export function liumengRetriggerEntry(fighter, state = null, log = null, turns = 1) {
  if (!fighter || fighter.hp <= 0) return false;
  const ts = ensureTraitState(fighter);
  const round = state?.round ?? 0;
  const dur = Math.max(1, Math.floor(turns || 1));
  ts.liumengEntryActive = true;
  ts.liumengEntryRound = round;
  ts.liumengEntryImmTriggered = false;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects = fighter.effects.filter((e) => !(e && e.id === 1972 && e.origin === 'trait'));
  fighter.effects.push({
    id: 1972,
    kind: 'turn',
    turns: dur,
    hits: null,
    shield: null,
    bind: 'self',
    origin: 'trait',
    reflectStatus: true,
    spec: { op: 'reflectStatus' },
  });
  emitBattleLog(log, `${fighter.name} 触发登场效果：${dur} 回合内免疫并反弹受到的异常状态`);
  return true;
}

/**
 * 队伍级希望之花回合末成长（即便琉梦下场或阵亡也持续推进，每回合幂等）。
 */
export function liumengTickHopeFlowerTeam(state, log = null) {
  if (!state || !isPvpBattle(state)) return false;
  let any = false;
  for (let side = 0; side < 2; side += 1) {
    if (tickHopeFlowerForSide(state, side, log)) any = true;
  }
  return any;
}

/**
 * Effect 1687 (`immuneReflectControl`):
 * 检查 `fighter` 是否在 1687 回合光环内免疫并反弹控制类异常状态。
 */
export function hasImmuneReflectControl(fighter, statusId) {
  if (!fighter?.effects?.length || !STATUS_DEFS[statusId]?.control) return false;
  return fighter.effects.some((fx) => isActiveEffect(fx) && fx.spec?.op === 'immuneReflectControl');
}

// ==================== Single-File Spirit Plugin ====================

export const liumeng4761 = defineSpirit({
  id: LIUMENG_ID,
  slug: 'liumeng',
  name: '琉梦',
  soulId: LIUMENG_SOUL_ID,
  coreMoveIds: [37928, 29055, 29056, 37929, 37930],
  soulTextIncludes: ['希望之花', '危机感+1'],
  families: ['meta-liumeng-4761'],
  assumptions: [LIUMENG_1972_ASSUMPTION],

  state: {
    stay: ['liumengEntryActive', 'liumengEntryRound', 'liumengEntryImmTriggered'],
  },

  rules: {
    // 团队永久「希望」：受固定/百分比伤害额外减少 25%
    [RULE_CHANNELS.PINK_INCOMING_SCALE]: {
      priority: 30,
      fn: ({ fSide, state, benchBypass }) => (!benchBypass && fSide >= 0 && liumengHasHope(state, fSide) ? 0.75 : 1),
    },

    // 团队永久「希望」：受攻击伤害额外减少 25%（与 damage-pipeline.mjs 乘算额外减伤对齐）
    [RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL]: {
      priority: 30,
      fn: ({ target, state }) => {
        if (!state || !target) return 1;
        const tSide = fighterSide(state, target);
        return tSide >= 0 && liumengHasHope(state, tSide) ? 0.75 : 1;
      },
    },

    // 团队永久「希望」：免疫秒杀
    [RULE_CHANNELS.IMMUNE_INSTANT_KILL]: {
      priority: 20,
      fn: ({ state, target, tgtSide, log }) => {
        if (!isPvpBattle(state) || tgtSide < 0 || !liumengHasHope(state, tgtSide)) return false;
        log?.(`${target.name} 受己方「希望」保护，免疫秒杀！`);
        return true;
      },
    },

    // 希望之花被秒杀摧毁：令对手场上精灵所有技能 PP 归 0
    [RULE_CHANNELS.ON_INSTANT_KILL_DEFEAT]: {
      priority: 20,
      fn: ({ state, tgtSide, attacker, log }) => liumengOnInstantKillDefeat(state, tgtSide, attacker, log),
    },

    // 希望效果 ③（每回合首次进入异常消除对手回合类效果）+ 登场免疫异常记录（取消战阶末 1/3 回血）
    [RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE]: {
      priority: 90,
      fn: ({ state, victim, applied, clearRound, log }) => {
        if (!state || !victim) return false;
        const vSide = fighterSide(state, victim);
        if (applied && vSide >= 0 && liumengHasHope(state, vSide)) {
          return liumengOnHopeStatusInflicted(state, vSide, clearRound, log);
        }
        if (!applied) {
          return liumengMarkImmunityTriggered(victim, state);
        }
        return false;
      },
    },

    // 队伍级希望之花回合末成长（即便琉梦下场或阵亡亦持续推进）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 10,
      fn: ({ phase, state, log }) => {
        if (phase !== 'postRound') return false;
        return liumengTickHopeFlowerTeam(state, log);
      },
    },
  },

  specOps: {
    // SE 1785: 回合内使用技能吸取对手最大体力 1/frac，满体力时回复己方场下存活精灵 benchHeal 点体力
    drainFracBenchHeal: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx, h = null) {
        const self = ctx?.self;
        const target = ctx?.target ?? ctx?.foe;
        if (!self || self.hp <= 0) return { handled: true, triggered: false };
        const capSelf = effectiveMaxHpOf(self) ?? self.maxHp ?? self.hp;
        const wasFull = self.hp >= capSelf;
        const frac = Math.max(1, spec.frac ?? 3);
        if (target && target.hp > 0) {
          const amt = Math.floor((target.maxHp ?? 0) / frac);
          if (amt > 0) drainPercent(h, ctx, target, amt);
        }
        const benchHeal = Math.max(0, spec.benchHeal ?? 100);
        if (wasFull && benchHeal > 0 && ctx.state?.teams && !isOffFieldTargetBlocked(ctx.state)) {
          const mySide = fighterSide(ctx.state, self);
          if (mySide >= 0) {
            let healedAllies = 0;
            for (const m of ctx.state.teams[mySide] || []) {
              if (m && m !== self && m.hp > 0 && !m.vanished) {
                const before = m.hp;
                if (typeof h?.skillHeal === 'function') h.skillHeal(ctx, m, benchHeal);
                else if (typeof ctx.heal === 'function') ctx.heal(m, benchHeal);
                else {
                  const mCap = effectiveMaxHpOf(m) ?? m.maxHp ?? m.hp;
                  m.hp = Math.min(mCap, m.hp + benchHeal);
                }
                if (m.hp > before) healedAllies += 1;
              }
            }
            if (healedAllies > 0) {
              ctx.log?.(`${self.name} 满体力吸取，为己方 ${healedAllies} 只场下存活精灵各恢复 ${benchHeal} 点体力`);
            }
          }
        }
        return { handled: true, triggered: true, wasFull };
      },
    },

    // SE 1687: 回合内免疫并反弹所有控制类异常状态
    immuneReflectControl: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(_spec, ctx) {
        const blocked = Boolean(STATUS_DEFS[ctx?.statusId]?.control);
        return { handled: true, blocked, reflect: blocked };
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const mySide = fighterSide(ctx.state, self);
      if (mySide < 0 || !ctx.state) return false;
      const ss = ensureSideStateObj(ctx.state, mySide);
      if (ss.liumengBattleStartInit) return false;
      ss.liumengBattleStartInit = true;
      ss.liumengHopeFlowerActive = true;
      ss.liumengHopeFlowerGrowth = ss.liumengHopeFlowerGrowth ?? 0;
      ss.liumengHopeFlowerDestroyed = false;
      ss.liumengHopeActive = false;

      const foeTeam = Array.isArray(ctx.state.teams?.[1 - mySide])
        ? ctx.state.teams[1 - mySide]
        : (foe ? [foe] : []);
      const soulDefs = ctx?.data?.soulCatalog?.definitions ?? ctx.state?.data?.soulCatalog?.definitions ?? null;
      const soulDescById = getSoulDescById(soulDefs);
      let shunshaCount = 0;
      for (const m of foeTeam) {
        if (!m) continue;
        const ch = m.characteristic ?? m.equipment?.characteristic ?? '';
        if (ch === 'shunsha' || String(ch).includes('瞬杀') || String(ch).includes('秒杀')) {
          shunshaCount += 1;
        }
        // 魂印基础文本含“秒杀”（排除琉梦自身 effectIcon:1972“除此特性外”）
        const soulId = m.soul?.id ?? null;
        if (soulId && soulId !== LIUMENG_SOUL_ID && m.soul?.mode !== 'off') {
          const soulText = String(m.soul?.text ?? m.soul?.description ?? soulDescById?.get(soulId) ?? '');
          if (soulText.includes('秒杀')) shunshaCount += 1;
        }
      }
      const baseCrisis = Math.max(1, ss.liumengCrisis ?? 1);
      ss.liumengCrisis = baseCrisis + shunshaCount;
      emitBattleLog(
        ctx.log,
        `${self.name} 种下「希望之花」（对方瞬杀特性 ${shunshaCount} 个，己方初始危机感 ${ss.liumengCrisis}）`,
      );
      return true;
    },

    onEntry(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      return liumengRetriggerEntry(self, ctx.state, ctx.log, 1);
    },

    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      const data = ctx.data ?? ctx.state?.data ?? null;
      const foeCountersSelf = ctx.foeCounters === true
        || calcTypeEffectiveness(foe.type, self.type, data, ctx) > 1;
      const selfCountersFoe = ctx.countersFoe === true
        || calcTypeEffectiveness(self.type, foe.type, data, ctx) > 1;
      let changed = false;

      // 互克双生效
      if (foeCountersSelf) {
        ts.liumengFoeCounterRound = round;
        emitBattleLog(ctx.log, `${self.name} 面对天敌 ${foe.name}：当回合受到的攻击伤害减少 50%`);
        changed = true;
      }
      if (selfCountersFoe) {
        ts.liumengSelfCounterRound = round;
        if (!isApprox(ctx) && Array.isArray(self.moves)) {
          for (const sl of self.moves) {
            if (!sl) continue;
            const cap = sl.maxPp ?? sl.MaxPP ?? 0;
            if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
          }
        }
        emitBattleLog(ctx.log, `${self.name} 克制 ${foe.name}：全技能恢复 1 点 PP 且当回合先制 +1`);
        changed = true;
      }
      return changed;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      if (self.traitState?.liumengSelfCounterRound === getRound(ctx)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return true;
      }
      return false;
    },

    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      if (self.traitState?.liumengFoeCounterRound === getRound(ctx)) {
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      // 登场回合战阶末若未免疫过异常 -> 恢复最大体力 1/3
      if (ts.liumengEntryActive || ts.liumengEntryRound === round) {
        const immTriggered = Boolean(ts.liumengEntryImmTriggered);
        ts.liumengEntryActive = false;
        ts.liumengEntryRound = -1;
        if (!immTriggered) {
          const gained = healSafe(ctx, self, Math.floor((self.maxHp ?? 0) / 3));
          if (gained > 0) {
            emitBattleLog(ctx.log, `${self.name} 登场回合未免疫异常，恢复 ${gained} 点体力`);
            return true;
          }
        }
      }
      return false;
    },

    turnEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const mySide = fighterSide(ctx.state, self);
      if (mySide >= 0 && tickHopeFlowerForSide(ctx.state, mySide, ctx.log)) {
        return true;
      }
      return false;
    },
  },

  // 仅注册 6 项 4761 专属 SideEffect（共享 SE #2158 [4761/3886] 与 #2302 [4761/4840] 归入 meta-shared.mjs）
  sideEffects: {
    // 2200: 令双方{0}，任意一方未触发则额外令对手{1}
    2200: {
      shape: 'DD',
      label: '双方异常未全触发则追加对手异常',
      after(c, a) {
        const [stBoth, stFallback] = a;
        const sid1 = eng(stBoth);
        const sid2 = eng(stFallback);
        const selfOk = (sid1 != null && c.self?.hp > 0) ? safePutStatus(c, 'self', sid1, null) : false;
        const foeOk = (sid1 != null && c.target?.hp > 0) ? safePutStatus(c, 'foe', sid1, null) : false;
        if ((!selfOk || !foeOk) && sid2 != null && c.target && c.target.hp > 0) {
          safePutStatus(c, 'foe', sid2, null);
        }
        return true;
      },
    },

    // 1687: {0}回合内免疫并反弹所有受到的控制类异常状态
    1687: {
      shape: 't',
      label: '回合免疫并反弹控制类异常',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns] = a;
        h.grantTurn(c.self, 1687, turns, {
          bind: 'self',
          spec: { op: 'immuneReflectControl' },
        });
        c.log?.(`${c.self.name} ${turns} 回合内免疫并反弹所有受到的控制类异常状态`);
        return true;
      },
    },

    // 2173: 将对手所处的异常状态转移给自身，每转移一项令对手随机{0}项技能PP值归零
    2173: {
      shape: 'n',
      label: '转移对手异常并清敌技能PP',
      after(c, a) {
        if (!c.self || !c.target || !c.target.statuses?.length) return false;
        const [ppClearPer] = a;
        const moved = clearStatuses(c.target, c);
        const rng = typeof c.random === 'function' ? c.random : Math.random;
        const logFn = typeof c.log === 'function' ? c.log : () => {};
        let transferred = 0;
        for (const st of moved) {
          if (!STATUS_DEFS[st.id]) continue;
          // 异常转移直接转入自身（不被自身免控拦截），保留剩余回合
          applyStatus(c.self, st.id, st.turns ?? null, logFn, c.target, false, rng, { convert: true });
          transferred += 1;
        }
        if (transferred > 0 && ppClearPer > 0 && Array.isArray(c.target.moves)) {
          const totalToClear = transferred * ppClearPer;
          const nonZero = c.target.moves.filter((sl) => sl && (sl.pp ?? 0) > 0);
          const chosen = pickRandomDistinct(nonZero, totalToClear, rng);
          if (chosen.length > 0) {
            clearMoveSlotsPp(c.target, chosen, c);
          }
          c.log?.(`${c.self.name} 转移了 ${c.target.name} ${transferred} 项异常状态，令其随机 ${chosen.length} 项技能 PP 归零`);
        }
        return transferred > 0;
      },
    },

    // 1785: {0}回合内每回合使用技能吸取对手最大体力的1/{1}，吸取体力时若自身为满体力则恢复己方所有不在场精灵{2}点体力
    1785: {
      shape: 'tfn',
      label: '回合使用技能吸血并满体回场下血',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns, frac, benchHeal] = a;
        const spec = { op: 'drainFracBenchHeal', frac, benchHeal };
        h.skillGate(c, 1785, turns, spec);
        c.log?.(`${c.self.name} ${turns} 回合内每回合使用技能吸取对手 1/${frac} 体力，满体力时回复场下存活队友 ${benchHeal} 点体力`);
        return true;
      },
    },

    // 2304: 技能无效时，消除对手回合类效果且己方每有1点危机感附加1种控制类异常状态，每有1种未触发对手1回合内属性技能无效且自身重新触发1回合登场效果
    2304: {
      shape: '',
      label: '无效消回合按危机感附控否则封属并重触登场',
      voided(c, _a, h) {
        if (!c.self || !c.target) return false;
        clearFoeRoundEffects(c);
        const mySide = fighterSide(c.state, c.self);
        const crisis = liumengCrisis(c.state, mySide);
        const rng = typeof c.random === 'function' ? c.random : Math.random;
        const chosen = pickRandomDistinct(CONTROL_STATUS_IDS, crisis, rng);
        while (chosen.length < crisis && CONTROL_STATUS_IDS.length > 0) {
          chosen.push(CONTROL_STATUS_IDS[Math.floor(rng() * CONTROL_STATUS_IDS.length)]);
        }
        let failed = 0;
        for (const sid of chosen) {
          const ok = c.target.hp > 0 ? safePutStatus(c, 'foe', sid, null) : false;
          if (!ok) failed += 1;
        }
        if (failed > 0) {
          h.grantTurn(c.target, 2304, failed, {
            bind: 'foe',
            spec: { op: 'blockStatus', chance: 100 },
          });
          liumengRetriggerEntry(c.self, c.state, c.log, failed);
          c.log?.(`${c.self.name} 有 ${failed} 种控制异常未触发：${c.target.name} ${failed} 回合内属性技能无效，且自身重新触发 ${failed} 回合登场效果`);
        }
        return true;
      },
    },

    // 2305: 双方的此条效果本场战斗只能生效1次，若己方存在希望之花则消耗自身全部体力以使己方的危机感+1，若己方的希望之花已被摧毁则使自身获得10层魔王咒怨
    2305: {
      shape: '',
      label: '献祭升危机感或获10层魔王咒怨',
      after(c) {
        if (!c.self) return false;
        const alreadyUsed = c.state
          ? Boolean(c.state.liumeng2305Used)
          : Boolean(c.self.traitState?.liumeng2305Used);
        if (alreadyUsed) return false;
        const mySide = fighterSide(c.state, c.self);
        if (liumengHasHopeFlower(c.state, mySide)) {
          if (c.state) c.state.liumeng2305Used = true;
          else ensureTraitState(c.self).liumeng2305Used = true;
          if (c.self.hp > 0) {
            if (typeof c.damage === 'function') {
              c.damage(c.self, c.self.hp, { channel: 'direct', source: c.self, ignoreDamageCap: true, nonSkillDamage: true });
            } else {
              c.self.hp = 0;
            }
          }
          liumengAddCrisis(c.state, mySide, 1, c.log);
          c.log?.(`${c.self.name} 献祭全部体力，令己方「危机感」+1（本场双方共享 1 次效果已消耗）`);
          return true;
        }
        if (liumengHopeFlowerDestroyed(c.state, mySide)) {
          if (c.state) c.state.liumeng2305Used = true;
          else ensureTraitState(c.self).liumeng2305Used = true;
          addDevilCurse(c.self, 10, c.log);
          c.log?.(`${c.self.name} 因「希望之花」已被摧毁，获得 10 层「魔王咒怨」（本场双方共享 1 次效果已消耗）`);
          return true;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(liumeng4761, { replace: true });
export default liumeng4761;
