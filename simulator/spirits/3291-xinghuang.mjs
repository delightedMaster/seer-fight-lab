/**
 * #3291 瀚宇星皇 (effectIcon:622) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`meta-xinghuang-3291`）：
 *   1. 免弱化（boss 有效）、PvP 免固伤与百分比伤害（同时注册 `FULL_PINK_RESIST` + `IMMUNE_PINK`，关闭 Gap L210）；
 *   2. 技能结束或技能无效且对手体力 > 0 时，于独立「额外行动」时点（晚于星皇之赐，早于死亡结算）触发「星皇之怒」
 *      （关闭 Gap L211：Part A 含暴击与 rawOutgoingMul、PvP 门控 `killedByXinghuangFury`、`case 1094` 粉伤击杀置位）；
 *   3. 背包内存活未消逝时，己方全队获得「星皇之赐」（行动结束后回 1/8 血，遵守 `isOffFieldTargetBlocked`），
 *      首发获得 3 回合「星皇之佑」（免控/免弱，离场失效）；双方任一侧存在副槽存活的 `4950` 帝皇之戎时由 4950 接管（关闭 Gap L212）。
 * - 专属核心技能 SideEffects (5 项):
 *   - 1094 圣世惩杀 / 1095 瀚空之门 / 1096 命宇轮回 / 1097 亘古圣辰决 / 1098 万皇宗魄决
 * - 专属 SpecOps (3 项):
 *   - `xinghuang1095FoeStatusDrainPp` / `xinghuang1095FoeAtkPercent` / `xinghuang1096SkillDrain`
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  isPvpBattle,
  isApprox,
  getSelf,
  getRound,
  hasTraitOp,
  calcTypeEffectiveness,
  effectiveMaxHpOf,
  queryRuleAny,
  STAT_KEYS,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
  clearStageSign,
  hasStatUp,
  stagedStatOf,
} from '../effects/ops.mjs';
import { applyStatusResult } from '../statuses.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { grantTeamStatusImmune, procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { hasLockStatUp, isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';

const XINGHUANG_ID = 3291;
const noopLog = () => {};

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || side < 0 || side > 1) return {};
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  while (state.sideState.length < 2) state.sideState.push({});
  if (!state.sideState[side] || typeof state.sideState[side] !== 'object') state.sideState[side] = {};
  return state.sideState[side];
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

function isAttackMove(ctx, move = null) {
  const mv = move ?? ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') return [1, 2].includes(Number(mv));
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return [1, 2].includes(cat);
}

function calcStabMultiplier(selfType, moveType, data) {
  if (selfType == null || moveType == null) return 1;
  if (Number(selfType) === Number(moveType)) return 1.5;
  const types = Array.isArray(data?.types) ? data.types : [];
  const st = types.find((t) => t.id === selfType);
  const mt = types.find((t) => t.id === moveType);
  if (st?.en && mt?.en) {
    const sArr = Array.isArray(st.en) ? st.en : [st.en];
    const mArr = Array.isArray(mt.en) ? mt.en : [mt.en];
    if (mArr.some((e) => sArr.includes(e))) return 1.5;
  }
  return 1;
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function grantSimpleTurnEffect(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  fighter.effects ??= [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
  };
  if (fields.delay) effect.delay = fields.delay;
  if (fields.spec) effect.spec = fields.spec;
  fighter.effects = fighter.effects.filter(
    (e) => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
  );
  fighter.effects.push(effect);
  return effect;
}

function applyPercentDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c?.damage === 'function' && typeof c?.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'percent');
  }
  if (typeof c?.damage === 'function') {
    return c.damage(target, raw, { channel: 'percent', source: c.self });
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function drainPercent(h, c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, raw, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyPercentDmg(c, target, raw);
  const gained = h?.skillHeal ? h.skillHeal(c, c.self, raw) : (c?.heal ? c.heal(c.self, raw) : 0);
  c?.log?.(`${c.self?.name ?? '瀚宇星皇'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

export function isXinghuangFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:3291:onBattleStart')
    || hasTraitOp(fighter, 'xinghuangBattleStart')
    || hasTraitOp(fighter, 'xinghuangModifyIncoming')
    || (fighter?.monsterId === XINGHUANG_ID && fighter?.soul?.id === 'effectIcon:622');
}

function teamHasXinghuang(state, side) {
  if (!state || side < 0 || side > 1) return false;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  return list.some((m) => m && !m.vanished && isXinghuangFighter(m));
}

function teamHasDihuang4950(state, side) {
  if (!state || side < 0 || side > 1) return false;
  return [0, 1].some((s) => {
    const list = Array.isArray(state.teams?.[s]) ? state.teams[s] : [state.fighters?.[s]];
    return list.some((m) => m && !m.vanished && m.monsterId === 4950 && m.traits?.length > 0 && m.traitState?.['dihuang:subDead']?.a !== 1);
  });
}

export function xinghuangHasBlessing(fighter, state = null) {
  if (!fighter || fighter.hp <= 0) return false;
  const side = findSide(state, fighter);
  if (side >= 0 && teamHasDihuang4950(state, side)) return false;
  if (fighter.traitState?.xinghuangBlessing) return true;
  if (side >= 0) {
    if (state?.sideState?.[side]?.xinghuangBlessing) return true;
    if (teamHasXinghuang(state, side)) return true;
  }
  return false;
}

/**
 * 星皇之赐：行动结束后每回合恢复 floor(maxHp/8)，晚于封技能回血，仅受禁疗/减疗与封场下影响。
 */
export function applyXinghuangBlessingHeal(fighter, state = null, ctx = null, log = null) {
  if (!fighter || fighter.hp <= 0) return 0;
  const st = state ?? ctx?.state ?? null;
  if (st && !isXinghuangFighter(fighter) && isOffFieldTargetBlocked(st)) return 0;
  if (!xinghuangHasBlessing(fighter, st)) return 0;
  const effLog = log ?? ctx?.log ?? null;
  const round = (st ?? ctx)?.round ?? 0;
  const ts = ensureTs(fighter);
  if (round > 0 && ts.xinghuangBlessingHealedRound === round) return 0;
  if (round > 0) ts.xinghuangBlessingHealedRound = round;

  const raw = Math.floor((fighter.maxHp ?? 0) / 8);
  if (raw <= 0) return 0;
  if (queryRuleAny(RULE_CHANNELS.GLOBAL_EFFECT_SILENCE, { state: st })) {
    effLog?.(`${fighter.name} 处于「四杀鬼囹」，星皇之赐无法恢复体力`);
    return 0;
  }

  let gained = 0;
  if (typeof ctx?.heal === 'function') {
    gained = ctx.heal(fighter, raw);
  } else {
    let scale = 1;
    for (const fx of fighter.effects || []) {
      if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
      if (fx.spec?.op === 'healReduce' && fx.spec.pct > 0) {
        scale *= Math.max(0, 1 - fx.spec.pct / 100);
      }
    }
    const amt = Math.floor(raw * scale);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + amt);
    gained = fighter.hp - before;
  }
  if (gained > 0) effLog?.(`${fighter.name}「星皇之赐」恢复 ${gained} 点体力`);
  return gained;
}

export function xinghuangHasProtection(fighter) {
  if (!fighter || fighter.hp <= 0) return false;
  const ts = fighter.traitState;
  return Boolean(ts?.xinghuangProtectActive && (ts.xinghuangProtectTurns ?? 0) > 0);
}

export function clearXinghuangProtectionOnSwitch(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return false;
  const had = Boolean(ts.xinghuangProtectActive || (ts.xinghuangProtectTurns ?? 0) > 0);
  delete ts.xinghuangProtectActive;
  delete ts.xinghuangProtectTurns;
  return had;
}

export function xinghuangTickProtectionTurnEnd(fighter, state = null, log = null) {
  const ts = fighter?.traitState;
  if (!ts?.xinghuangProtectActive) return 0;
  const round = state?.round ?? 0;
  if (round > 0 && ts.xinghuangProtectTickedRound === round) return ts.xinghuangProtectTurns ?? 0;
  if (round > 0) ts.xinghuangProtectTickedRound = round;
  ts.xinghuangProtectTurns = Math.max(0, (ts.xinghuangProtectTurns ?? 0) - 1);
  if (ts.xinghuangProtectTurns <= 0) {
    ts.xinghuangProtectActive = false;
    log?.(`${fighter.name} 的「星皇之佑」结束`);
  }
  return ts.xinghuangProtectTurns;
}

export function xinghuangImmuneFixedPercent(fighter, state = null) {
  if (!isPvpBattle(state)) return false;
  return Boolean(fighter && (fighter.hp == null || fighter.hp > 0) && isXinghuangFighter(fighter));
}

export function xinghuangImmuneStatDown(fighter) {
  return Boolean(fighter && (fighter.hp == null || fighter.hp > 0) && isXinghuangFighter(fighter));
}

export function xinghuangBlocksStatus(fighter) {
  return xinghuangHasProtection(fighter);
}

export function xinghuangBlocksStatDown(fighter) {
  return xinghuangImmuneStatDown(fighter) || xinghuangHasProtection(fighter);
}

export function consumeXinghuang1098AtkPrioHit(fighter, move, state = null) {
  if (!fighter || !move || !isAttackMove(null, move)) return false;
  const ts = fighter.traitState;
  if (!((ts?.xinghuang1098AtkPrioHits ?? 0) > 0)) return false;
  const round = state?.round ?? 0;
  if (round > 0 && ts.xinghuang1098AtkPrioConsumedRound === round) return false;
  if (round > 0) ts.xinghuang1098AtkPrioConsumedRound = round;
  ts.xinghuang1098AtkPrioHits = Math.max(0, ts.xinghuang1098AtkPrioHits - 1);
  return true;
}

export function xinghuangEffectiveFuryChance(self, state = null, { baseChance = 50, consumeDouble = false } = {}) {
  const ts = self?.traitState;
  const round = state?.round ?? 0;
  let chance = baseChance;
  if (ts?.xinghuang1094ChanceStart != null && round >= ts.xinghuang1094ChanceStart && round <= ts.xinghuang1094ChanceUntil) {
    chance += 20;
  }
  if ((ts?.xinghuang1096DoubleChanceHits ?? 0) > 0) {
    if (consumeDouble) ts.xinghuang1096DoubleChanceHits -= 1;
    chance *= 2;
  }
  return Math.max(0, Math.min(100, chance));
}

function resolveFuryMoveId(move, opts) {
  if (opts?.furyId != null) return opts.furyId;
  const ses = move?.SideEffect || [];
  for (const id of [1094, 1095, 1096, 1097, 1098]) {
    if (ses.includes(id)) return id;
  }
  return null;
}

function markXinghuangFuryKo(target, state, log) {
  target.killedByXinghuangFury = true;
  ensureTs(target).killedByXinghuangFury = true;
  if (state) state.lastKoByXinghuangFury = true;
  log?.(`${target.name} 因「星皇之怒」体力归零，无法触发任何亡语与弹伤效果`);
}

/**
 * 瀚宇星皇「星皇之怒」统一额外行动执行器（覆盖 1094–1098 及技能无效触发）。
 */
export function triggerXinghuangFury(self, target, move, state, data, opts = {}) {
  if (!self || self.hp <= 0 || !target || target.hp <= 0) {
    return { triggered: false, chance: 0, dealt: 0, killed: false, furyId: null };
  }
  if (!isXinghuangFighter(self)) {
    return { triggered: false, chance: 0, dealt: 0, killed: false, furyId: null };
  }

  const ts = ensureTs(self);
  const ctx = opts.ctx ?? null;
  const round = (state ?? ctx?.state)?.round ?? ctx?.round ?? 0;
  const rng = opts.random ?? ctx?.random ?? Math.random;
  const log = opts.log ?? ctx?.log ?? null;
  const resolvedData = data ?? ctx?.data ?? state?.data ?? null;
  const furyId = resolveFuryMoveId(move, opts);
  const pvp = isPvpBattle(state ?? ctx?.state);

  const chance = xinghuangEffectiveFuryChance(self, state, {
    baseChance: opts.baseChance ?? 50,
    consumeDouble: opts.consumeDoubleChance !== false,
  });

  if (chance < 100 && rng() * 100 >= chance) {
    log?.(`${self.name} 未触发星皇之怒（概率 ${chance}%）`);
    return { triggered: false, chance, dealt: 0, killed: false, furyId };
  }

  log?.(`${self.name} 触发「星皇之怒」（概率 ${chance}%），进行额外行动！`);

  // ---- Part A: 攻击技能额外攻击（50% 威力或 1098 100% 威力），含暴击与 rawOutgoingMul ----
  let dealt = 0;
  let killed = false;
  const cat = Number(move?.Category ?? move?.category);
  const basePower = Number(move?.Power ?? move?.power ?? 0);
  if ([1, 2].includes(cat) && basePower > 0 && target.hp > 0) {
    let powerRatio = 0.5;
    if ((ts.xinghuang1098FullDmgHits ?? 0) > 0) {
      ts.xinghuang1098FullDmgHits -= 1;
      powerRatio = 1.0;
      log?.(`${self.name}「万皇宗魄决」暴击强化生效，星皇之怒二次伤害不减少（100%威力）`);
    }
    const effPower = Math.max(1, Math.floor(basePower * powerRatio));
    const factor = calcTypeEffectiveness(move?.Type ?? self.type, target.type, resolvedData, ctx);
    const stab = calcStabMultiplier(self.type, move?.Type ?? self.type, resolvedData);
    const atkKey = cat === 1 ? 'atk' : 'spAtk';
    const defKey = cat === 1 ? 'def' : 'spDef';
    const atkVal = Math.max(1, stagedStatOf(self, atkKey, target));
    const defVal = Math.max(1, stagedStatOf(target, defKey, self));
    const level = self.level ?? 100;
    const roll = (217 + Math.floor(rng() * 39)) / 255;

    // 暴击判定（必暴规则 / mustCritTurns / 1098 暴击率 / 基础 1/16）
    const forceCrit = Boolean(
      opts.sureCrit
      || (self.mustCritTurns ?? 0) > 0
      || (self.mustCritHits ?? 0) > 0
      || queryRuleAny(RULE_CHANNELS.FORCE_CRIT, { fighter: self, state }),
    );
    const baseCritRate = Number(move?.CritRate ?? 1) / 16;
    const critRate = forceCrit ? 1 : Math.min(1, baseCritRate + (opts.critBonus ?? 0));
    const critHit = critRate >= 1 || rng() < critRate;

    let dmg = 0;
    if (factor > 0) {
      const base = ((level * 0.4 + 2) * effPower * atkVal) / defVal / 50 + 2;
      const typed = Math.floor(base * factor * stab);
      dmg = Math.max(1, Math.floor(typed * roll));
      if (critHit) dmg *= 2;

      const rawOutgoingMul = opts.rawOutgoingMul ?? ctx?.rawOutgoingMul ?? 1;
      const ampAddPct = (opts.ampAddPct ?? ctx?.ampAddPct ?? 0)
        + (rawOutgoingMul !== 1 ? (rawOutgoingMul - 1) * 100 : 0);
      if (ampAddPct > 0) dmg = Math.floor((dmg * (100 + ampAddPct)) / 100);
      let extraMul = 1;
      const extraMuls = opts.ampExtraMuls ?? ctx?.ampExtraMuls;
      if (Array.isArray(extraMuls)) {
        for (const m of extraMuls) {
          if (typeof m === 'number' && m > 0) extraMul *= m;
        }
      } else if (ts.xinghuang1096DmgDoubleStart != null && round >= ts.xinghuang1096DmgDoubleStart && round <= ts.xinghuang1096DmgDoubleUntil) {
        extraMul *= 2;
      }
      if (extraMul !== 1) dmg = Math.max(1, Math.floor(dmg * extraMul));
    }

    if (dmg > 0) {
      dealt = Math.min(target.hp, dmg);
      target.hp = Math.max(0, target.hp - dealt);
      log?.(`${self.name}「星皇之怒」额外攻击（${Math.round(powerRatio * 100)}%威力${critHit ? '，致命一击' : ''}）对 ${target.name} 造成 ${dealt} 点无法响应的伤害`);
      if (target.hp <= 0) {
        killed = true;
        if (pvp) markXinghuangFuryKo(target, state, log);
      }
    }
  }

  // ---- Part B: 对应技能二段星皇之怒效果 ----
  const movedLast = opts.movedLast === true || (opts.turnIndex != null ? opts.turnIndex > 0 : opts.movedFirst === false);

  switch (furyId) {
    case 1094: {
      if (pvp && target.hp > 0 && !hasStatUp(target)) {
        const raw = Math.floor((target.maxHp ?? 0) / 3);
        if (raw > 0) {
          const pctDealt = applyPercentDmg(ctx ?? { self }, target, raw);
          log?.(`${self.name}「圣世惩杀·星皇之怒」附加 ${pctDealt} 点百分比伤害`);
          if (pctDealt > 0 && target.hp <= 0) {
            killed = true;
            markXinghuangFuryKo(target, state, log);
          }
        }
      }
      break;
    }
    case 1095: {
      const protectTurns = movedLast ? 3 : 2;
      grantSimpleTurnEffect(self, 821, protectTurns, { bind: 'self' });
      if (pvp) {
        ts.xinghuang1095PrioStart = round + 1;
        ts.xinghuang1095PrioUntil = round + 2;
      }
      log?.(`${self.name}「瀚空之门·星皇之怒」获得 ${protectTurns} 回合回合类效果保护${pvp ? '，且下 2 回合全技能先制+2' : ''}`);
      break;
    }
    case 1096: {
      ts.xinghuang1096DmgDoubleStart = round + 1;
      ts.xinghuang1096DmgDoubleUntil = round + 2;
      ts.xinghuang1096DefHits = 2;
      log?.(`${self.name}「命宇轮回·星皇之怒」下 2 回合攻击伤害翻倍，且下 2 次受到的攻击伤害额外减少 50%`);
      break;
    }
    case 1097: {
      if (target.hp > 0) {
        const blindId = 18;
        const rolled = rng() * 100 < 50;
        let inflicted = false;
        if (rolled && !ctx?.blocksStatus?.(target, blindId)) {
          const res = applyStatusResult(target, blindId, null, log ?? noopLog, self, rng);
          inflicted = Boolean(res?.succeeded);
        }
        if (!inflicted) {
          grantSimpleTurnEffect(target, 109702, 2, { bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
          log?.(`${self.name}「亘古圣辰决·星皇之怒」失明未触发，令 ${target.name} 2 回合内使用的属性技能无效`);
        }
      }
      break;
    }
    case 1098: {
      ts.xinghuang1098AtkPrioHits = 2;
      delete ts.xinghuang1098AtkPrioConsumedRound;
      log?.(`${self.name}「万皇宗魄决·星皇之怒」下 2 次使用的攻击技能先制+2`);
      break;
    }
    default:
      break;
  }

  return { triggered: true, chance, dealt, killed, furyId };
}

function schedulePendingFury(c, furyId, extraOpts = {}) {
  if (!c?.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
  if (!isXinghuangFighter(c.self)) return false;
  const opts = {
    furyId,
    move: c.move,
    turnIndex: c.turnIndex,
    movedFirst: c.movedFirst,
    ampAddPct: c.ampAddPct,
    ampExtraMuls: c.ampExtraMuls,
    rawOutgoingMul: c.rawOutgoingMul,
    critBonus: c.critBonus,
    sureCrit: c.sureCrit,
    ...extraOpts,
  };
  // In live stepBattle, defer to `extraAction` timing (after 星皇之赐); in isolated SE unit calls without a full step, run immediately.
  if (c.state && Array.isArray(c.state.fighters)) {
    c.self._pendingXinghuangFury = opts;
    return true;
  }
  const res = triggerXinghuangFury(c.self, c.target, c.move, c.state, c.data ?? c.state?.data ?? null, {
    ...opts,
    ctx: c,
    random: c.random,
    log: c.log,
  });
  return Boolean(res.triggered);
}

export const xinghuang3291 = defineSpirit({
  id: XINGHUANG_ID,
  slug: 'xinghuang',
  name: '瀚宇星皇',
  soulId: 'effectIcon:622',
  coreMoveIds: [30376, 25294, 25295, 30380, 30381],
  soulTextIncludes: ['星皇之怒', '星皇之赐', '星皇之佑'],
  families: ['meta-xinghuang-3291'],
  assumptions: [
    '瀚宇星皇（622）：免弱化（boss有效）、PVP免固伤/百分比伤害且固粉抗视为100%；技能结束/无效且敌体力>0时于额外行动时点触发星皇之怒；背包内己方拥有星皇之赐、首发拥有星皇之佑（boss有效）',
  ],

  state: {
    stay: ['xinghuangProtectActive', 'xinghuangProtectTurns'],
    onLeave: (fighter) => clearXinghuangProtectionOnSwitch(fighter),
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 30,
      fn: ({ fighter }) => xinghuangBlocksStatus(fighter),
    },
    [RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL]: {
      priority: 10,
      fn: ({ fighter }) => xinghuangBlocksStatDown(fighter),
    },
    [RULE_CHANNELS.FULL_PINK_RESIST]: {
      priority: 10,
      fn: ({ fighter, state, meta, log }) => {
        if (meta?._xinghuangFuryBypass || !xinghuangImmuneFixedPercent(fighter, state)) return false;
        log?.(`${fighter.name} 免疫固定与百分比伤害（抗性视为 100%）`);
        return true;
      },
    },
    // Gap Audit L210: 同步注册 IMMUNE_PINK，防止无视粉抗效果穿透
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 10,
      fn: ({ fighter, state, meta }) => {
        if (meta?._xinghuangFuryBypass) return false;
        return xinghuangImmuneFixedPercent(fighter, state);
      },
    },
    // 回合末扣减星皇之佑回合 + 行动末/回合末星皇之赐回血 + Boss 战开局支援（替代 engine.mjs 直调）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 30,
      fn: ({ phase, state, fs, fighter, ctx, log }) => {
        if (phase === 'battleInit' && state && (state.boss ?? 0) !== 0) {
          let any = false;
          for (let side = 0; side < 2; side += 1) {
            const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
            for (const f of team) {
              if (f && isXinghuangFighter(f)) {
                if (xinghuang3291.timings.onBattleStart({ self: f, state, log })) any = true;
              }
            }
          }
          return any;
        }
        if (phase === 'actionEndBlessing' || phase === 'turnEndBlessing') {
          if (!fighter || fighter.hp <= 0) return false;
          return applyXinghuangBlessingHeal(fighter, state, ctx, log) > 0;
        }
        if (phase !== 'postTick' || !Array.isArray(fs)) return false;
        let any = false;
        for (const f of fs) {
          if (f && xinghuangTickProtectionTurnEnd(f, state, log) >= 0) any = true;
        }
        return any;
      },
    },
    // 技能被封/无效时登记星皇之怒 + 消耗 1098 攻技先制次数，随后在 finally 块 `extraAction` 独立时点结算
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 40,
      fn: ({ self, target, move, state, ctx, reason }) => {
        if (self && move && isAttackMove(null, move)) {
          consumeXinghuang1098AtkPrioHit(self, move, state);
        }
        if (reason !== 'voided' || !self || self.hp <= 0 || !target || target.hp <= 0) return false;
        if (!isXinghuangFighter(self)) return false;
        self._pendingXinghuangFury = {
          furyId: resolveFuryMoveId(move, {}),
          move,
          turnIndex: ctx?.turnIndex,
          movedFirst: ctx?.movedFirst,
        };
        return true;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      const self = getSelf(ctx);
      const state = ctx?.state ?? null;
      if (!self || isApprox(ctx)) return false;
      const side = findSide(state, self);
      if (state && side >= 0) {
        if (teamHasDihuang4950(state, side)) {
          ctx?.log?.('瀚宇星皇支援生效：场上存在帝皇之戎，「星皇之赐」与「星皇之佑」仅指定帝皇之戎为目标');
          return true;
        }
        const ss = ensureSideState(state, side);
        ss.xinghuangBlessing = true;
        const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side] ?? self];
        for (const m of team) {
          if (m) ensureTs(m).xinghuangBlessing = true;
        }
        const lead = state.fighters?.[side] ?? team[0];
        if (lead) {
          const lts = ensureTs(lead);
          lts.xinghuangProtectActive = true;
          lts.xinghuangProtectTurns = 3;
          ctx?.log?.(`瀚宇星皇支援生效：己方全队获得「星皇之赐」，首发 ${lead.name} 获得 3 回合「星皇之佑」（不可断回合，离场失效）`);
        }
        return true;
      }
      const ts = ensureTs(self);
      ts.xinghuangBlessing = true;
      ts.xinghuangProtectActive = true;
      ts.xinghuangProtectTurns = 3;
      return true;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      if (!ctx || !self) return false;
      const ts = self.traitState;
      const round = getRound(ctx);
      let add = 0;
      if (ts?.xinghuang1095PrioStart != null && round >= ts.xinghuang1095PrioStart && round <= ts.xinghuang1095PrioUntil) {
        add += 2;
      }
      if ((ts?.xinghuang1098AtkPrioHits ?? 0) > 0 && isAttackMove(ctx)) {
        add += 2;
      }
      if (add !== 0) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + add;
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      if (!ctx || !self || !isAttackMove(ctx)) return false;
      const ts = self.traitState;
      const round = getRound(ctx);
      let fired = false;
      if (typeof ctx.outgoingMul !== 'number') ctx.outgoingMul = 1;
      if (ts?.xinghuang1096DmgDoubleStart != null && round >= ts.xinghuang1096DmgDoubleStart && round <= ts.xinghuang1096DmgDoubleUntil) {
        applyOutgoingAmp(ctx, 100, { extra: true });
        fired = true;
      }
      const mv = ctx.move;
      if (mv?.SideEffect?.includes?.(1098) && !ctx._xinghuang1098CritRateApplied) {
        const uses = ts?.xinghuang1098Uses || 0;
        const rate = Math.min(1, 0.2 * (uses + 1));
        ctx.critBonus = (ctx.critBonus ?? 0) + rate;
        if (rate >= 1) ctx.sureCrit = true;
        ctx._xinghuang1098CritRateApplied = true;
        fired = true;
      }
      return fired;
    },

    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!ctx || !self) return false;
      if ((ctx.channel === 'fixed' || ctx.channel === 'percent') && xinghuangImmuneFixedPercent(self, ctx.state)) {
        ctx.incomingMul = 0;
        return true;
      }
      if (isAttackMove(ctx) && (ctx.incoming == null || ctx.incoming > 0)) {
        const ts = self.traitState;
        if ((ts?.xinghuang1096DefHits ?? 0) > 0) {
          if (!ctx.approx) ts.xinghuang1096DefHits -= 1;
          ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * 0.5;
          if (!ctx.approx) ctx.log?.(`${self.name}「命宇轮回·星皇之怒」生效，受到的攻击伤害额外减少 50%`);
          return true;
        }
      }
      return false;
    },

    // 每次攻击技施放后消耗 1098 攻技先制次数
    skillCast(ctx) {
      const self = getSelf(ctx);
      if (!self || !ctx?.move || !isAttackMove(ctx)) return false;
      return consumeXinghuang1098AtkPrioHit(self, ctx.move, ctx.state);
    },

    // 独立额外行动时点（晚于星皇之赐，早于死亡结算与机盖弹伤，关闭 Gap L211）
    extraAction(ctx) {
      const self = getSelf(ctx);
      const pending = self?._pendingXinghuangFury;
      if (!pending) return false;
      delete self._pendingXinghuangFury;
      const target = ctx?.target ?? ctx?.foe ?? null;
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      const res = triggerXinghuangFury(self, target, pending.move, ctx.state, ctx.data ?? ctx.state?.data ?? null, {
        ...pending,
        ctx,
        random: ctx.random,
        log: ctx.log,
      });
      return Boolean(res.triggered);
    },
  },

  sideEffects: {
    1094: {
      shape: '',
      label: '圣世惩杀',
      hooks: ['skillEffect', 'afterAttack'],
      apply(c) {
        if (c.hook === 'afterAttack') {
          return schedulePendingFury(c, 1094);
        }
        let fired = false;
        const round = c.state?.round ?? c.round ?? 0;
        if (c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) {
            c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
            fired = true;
            if (isPvpBattle(c)) {
              const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
              if (avail.length > 0) {
                const picked = sampleWithoutReplacement(avail, Math.min(2, avail.length), c.random ?? Math.random);
                clearMoveSlotsPp(c.target, picked, c);
                c.log?.(`${c.self.name} 令 ${c.target.name} 随机 ${picked.length} 项技能 PP 归零`);
              }
            }
          }
        }
        if (c.target && hasStatUp(c.target) && !c.blocksClearStatUp?.(c.target) && !hasLockStatUp(c.target)) {
          const cnt = STAT_KEYS.filter((k) => (c.target.stages?.[k] ?? 0) > 0).length;
          if (clearStageSign(c.target, 'up')) {
            c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
            procStatUpClearedAuras(c.target, c.self, cnt, c);
            if (isPvpBattle(c)) {
              const ts = ensureTs(c.self);
              ts.xinghuang1094ChanceStart = round + 1;
              ts.xinghuang1094ChanceUntil = round + 2;
              c.log?.(`${c.self.name} 下 2 回合使用技能触发星皇之怒的概率提升 20%`);
            }
            fired = true;
          }
        }
        return fired;
      },
    },

    1095: {
      shape: '',
      label: '瀚空之门',
      after(c, _a, h) {
        h.grantTurn(c.self, 1095, 3, { spec: { op: 'xinghuang1095FoeStatusDrainPp', minPp: 1, maxPp: 3 } });
        h.grantTurn(c.self, 109501, 3, { spec: { op: 'xinghuang1095FoeAtkPercent', denom: 3 } });
        grantTeamStatusImmune(h, c, c.self, 109502, 2);
        c.log?.(`${c.self.name}「瀚空之门」生效：3 回合属性反制降PP、攻击反制1/3百分比伤害，免疫下 2 次异常`);
        schedulePendingFury(c, 1095);
        return true;
      },
    },

    1096: {
      shape: '',
      label: '命宇轮回',
      after(c, _a, h) {
        const lowHalf = c.self && c.self.hp * 2 < c.self.maxHp;
        h.buffAll(c, lowHalf ? 2 : 1, c.self);
        const spec = { op: 'xinghuang1096SkillDrain', denom: 3, lowHalfDouble: true };
        if (typeof h.skillGate === 'function') h.skillGate(c, 1096, 4, spec);
        else h.grantTurn(c.self, 1096, 4, { gate: 'skill', born: c.round, spec });
        const ts = ensureTs(c.self);
        ts.xinghuang1096DoubleChanceHits = 2;
        c.log?.(`${c.self.name}「命宇轮回」生效：4 回合使用技能吸血，且下 2 次使用技能触发星皇之怒概率翻倍`);
        schedulePendingFury(c, 1096, { consumeDoubleChance: false });
        return true;
      },
    },

    1097: (h) => ({
      shape: '',
      label: '亘古圣辰决',
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'unbeatenEnd') {
          if (c.target?.hp > 0) {
            h.grantTurn(c.target, 109701, 1, { delay: 1, bind: 'foe', spec: { op: 'blockAttack', chance: 100 } });
            c.log?.(`${c.self.name} 未击败对手，令 ${c.target.name} 下 1 回合使用的攻击技能无效`);
            return true;
          }
          return false;
        }
        let fired = false;
        if ((c.dealt ?? 0) < 280 && c.target?.hp > 0) {
          if (putStatus(c, 'foe', 6, null)) fired = true;
        }
        if (schedulePendingFury(c, 1097)) fired = true;
        if (h.scheduleUnbeaten(c, 1097, a, 'noko')) fired = true;
        return fired;
      },
    }),

    1098: {
      shape: '',
      label: '万皇宗魄决',
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const ts = ensureTs(c.self);
        if (c.hook === 'outgoing') {
          if (!c._xinghuang1098CritRateApplied) {
            const uses = ts.xinghuang1098Uses || 0;
            const rate = Math.min(1, 0.2 * (uses + 1));
            c.critBonus = (c.critBonus ?? 0) + rate;
            if (rate >= 1) c.sureCrit = true;
            c._xinghuang1098CritRateApplied = true;
          }
          return true;
        }
        ts.xinghuang1098Uses = Math.min(4, (ts.xinghuang1098Uses || 0) + 1);
        if (c.crit || c.critHit) {
          ts.xinghuang1098FullDmgHits = 2;
          c.log?.(`${c.self.name} 打出致命一击，下 2 次触发星皇之怒的攻击技能二次伤害不会减少`);
        }
        schedulePendingFury(c, 1098);
        return true;
      },
    },
  },

  specOps: {
    xinghuang1095FoeStatusDrainPp: {
      phases: [SPEC_OP_PHASES.FOE_STATUS_PRE],
      run(spec, ctx) {
        const self = ctx?.self;
        const target = ctx?.target ?? ctx?.foe;
        if (!isPvpBattle(ctx) || !target || target.hp <= 0) return false;
        const minPp = spec.minPp ?? 1;
        const maxPp = spec.maxPp ?? 3;
        const span = Math.max(1, maxPp - minPp + 1);
        const random = ctx.random ?? Math.random;
        let anyDropped = false;
        for (const sl of target.moves || []) {
          if (sl && typeof sl.pp === 'number' && sl.pp > 0) {
            sl.pp = Math.max(0, sl.pp - (minPp + Math.floor(random() * span)));
            anyDropped = true;
          }
        }
        if (anyDropped) {
          ctx.log?.(`${self?.name ?? '瀚宇星皇'}「瀚空之门」触发，${target.name} 所有技能随机降低 ${minPp}-${maxPp} 点 PP`);
        }
        return anyDropped;
      },
    },
    xinghuang1095FoeAtkPercent: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER],
      run(spec, ctx) {
        const self = ctx?.self;
        const target = ctx?.target ?? ctx?.foe;
        if (!isPvpBattle(ctx) || !target || target.hp <= 0) return false;
        const denom = Math.max(1, spec.denom ?? 3);
        const raw = Math.floor((target.maxHp ?? 0) / denom);
        if (raw <= 0) return false;
        const dealt = applyPercentDmg(ctx, target, raw);
        if (dealt > 0) {
          ctx.log?.(`${self?.name ?? '瀚宇星皇'}「瀚空之门」反制攻击，对 ${target.name} 造成 ${dealt} 点百分比伤害`);
        }
        return dealt > 0;
      },
    },
    xinghuang1096SkillDrain: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx, h) {
        const self = ctx?.self;
        const target = ctx?.target ?? ctx?.foe;
        if (!isPvpBattle(ctx) || !self || self.hp <= 0 || !target || target.hp <= 0) return false;
        const round = ctx.state?.round ?? ctx.round ?? 0;
        if (round > 0 && spec.lastFiredRound === round) return false;
        if (round > 0) spec.lastFiredRound = round;
        const denom = Math.max(1, spec.denom ?? 3);
        const lowHalf = spec.lowHalfDouble !== false && self.hp * 2 < self.maxHp;
        const amt = Math.floor(((target.maxHp ?? 0) * (lowHalf ? 2 : 1)) / denom);
        if (amt <= 0) return false;
        const { removed, gained } = drainPercent(h, ctx, target, amt);
        return removed > 0 || gained > 0;
      },
    },
  },
});

registerSpiritPlugin(xinghuang3291);
