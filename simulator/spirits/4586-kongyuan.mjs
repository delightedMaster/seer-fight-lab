/**
 * #4586 空元行者 (effectIcon:1791) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1791`）：
 *   1. 空元之铭：1~5 号位技能分别拥有「仐 / 叵 / 乂 / 卌 / 卪」铭文效果：
 *      - 1 号位「仐」：先制 +1，无视对手能力提升与自身能力下降（同步接入 `STAGE_VIEW`）；
 *      - 2 号位「叵」：不受 PP 限制（`FREE_PP_SLOT` 选招/出招阶段），命中吸取对手全技能 1 点 PP；
 *      - 3 号位「乂」：回合开始时解除自身全部异常状态；
 *      - 4 号位「卌」：使用后吸取对手最大体力 40% 并减少对手下次攻击 40% 伤害（对手攻击未命中/无效经 `ON_FOE_ACTION_OBSERVE` 亦消耗计数）；
 *      - 5 号位「卪」：击败对手后减自身体力上限 20%，永久造攻伤 +10% / 受攻伤 -10%（通用加算槽）。
 *   2. 空元之诗：抹除 1 篇空妄诗章（上限 12，下场保留）触发额外行动（含次元·龙系额外行动伤害）。
 *   3. 空元之录：自身存活于出战背包时，双方阵亡离场的非消逝精灵消逝并转化为 1 篇空妄诗章，
 *      同时永久增加其消逝前体力上限的 10%（单次不超过空元行者最大体力的 10%；经 `ON_KO_TEAM_EFFECT` `phase: 'benchDeath'`）。
 *   4. 空元之渎：每场首次致死清零空妄诗章、解除全部异常、当回合锁 1 血且免疫异常（`LETHAL_SURVIVE` + `BLOCKS_STATUS` + `OBSERVED_LETHAL_PROBE`），
 *      此后执行空元之诗不消耗诗章且不受 0 限制、每回合结束体力上限 -200。
 * - 专属核心技能 SideEffects（9 项；共享 SE `2093` 与 `1165` 归属共享模块）：
 *   - 2086 (阅世):            空元之诗·渍（技能无效消回合/消强，成功任意一项令对手诅咒）
 *   - 2087 (敕界归元):        空元之诗·镀（对手受控则己方免疫下 2 次异常）
 *   - 2088 (告命诗途):        空元之诗·柱（对手有回合类则按不满 PP 技能数 × 50 次元·龙系伤且下回合锁切）
 *   - 2089 (神忏福音之章):    空元之诗·烙（先出手按此技能剩余 PP × 50 次元·龙系伤，下次击败回满体力与 PP）
 *   - 2090 (遗典·妄世律裁):   空元之诗·均（附双方最大体力差 50% 次元·龙系伤；高上限吸第五剩余 PP，低上限翻倍）
 *   - 2092 (告命诗途):        全属性 +{0} 并补诗章至先制等级；无诗章额外 +{1} 篇，有诗章强化翻倍
 *   - 2094 (遗典·妄世律裁):   每篇诗章攻伤 +{0}%，高于 {1} 篇每篇附 {2} 点真实伤害
 *   - 2095 (遗典·妄世律裁):   满体 {0}% 令对手 {1}，未触发下 {2} 回合对手全技能先制 -{3}
 *   - 2097 (遗典·妄世律裁):   非满体 {0} 回合内对手属性技能无效
 */
import {
  RULE_CHANNELS,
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
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import { getTypeEnList } from '../traits/spirit-helpers.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import {
  engineStatusFromClient,
  isControlled,
  clearStatuses,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';

const KONGYUAN_ID = 4586;
const KONGYUAN_SOUL_ID = 'effectIcon:1791';
const eng = (idx) => engineStatusFromClient(idx);

export const KONGYUAN_1791_ASSUMPTION =
  '空元行者（1791）：空元之铭按1~5号位赋仐/叵/乂/卌/卪铭文；空元之诗抹除空妄诗章触发额外行动；空元之录转化双方场下阵亡精灵为诗章并汲取10%体力上限；空元之渎首次致死清诗章解异常保1血免控并解除诗章消耗限制，每回合末扣200体力上限（boss无效）';

function isStatusSkill(move) {
  if (!move || typeof move !== 'object') return false;
  const cat = move.Category ?? move.category ?? move.cat ?? move._cat ?? null;
  return Number(cat) === 4 || String(cat).trim().toLowerCase() === 'status';
}

function isKo(ctx, foe) {
  return !ctx?.koEffectsBlocked && (ctx?.targetHpBefore ?? 1) > 0 && foe != null && foe.hp <= 0;
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safeRollStatusChance(c, baseChance, opts) {
  return rollStatusChance(safeStatusCtx(c), baseChance, opts);
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function dealChanneledSafe(ctx, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount ?? 0));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof ctx?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof ctx.applyPink === 'function') && (!needTrue || typeof ctx.applyTrue === 'function')) {
      return applyChanneledDamage(ctx, target, amt, channel);
    }
    return ctx.damage(target, amt, { channel, source: ctx.self });
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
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

function hasFoeRoundEffect(target) {
  if (!target?.effects?.length) return false;
  return target.effects.some(
    (e) => e && !e.delay && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null && e.turns > 0 && e.origin !== 'trait',
  );
}

function clearFoeStatUpsSafe(c) {
  const target = c?.target;
  if (!target) return false;
  const changed = clearFoeStatUps(safeStatusCtx(c), target).changed;
  if (changed) {
    c.log?.(`${target.name} 的能力提升状态被消除`);
  }
  return changed;
}

function buffAllStats(h, c, delta, fighter = c.self) {
  if (h?.buffAll) return h.buffAll(c, delta, fighter);
  if (!fighter || !Number.isInteger(delta) || delta === 0) return false;
  if (delta < 0 && ((c.canStage && !c.canStage(fighter, delta)) || c.blocksStatDown?.(fighter))) {
    c.log?.(`${fighter.name} 免疫能力下降，全属性变化未生效`);
    return false;
  }
  if (delta > 0 && c.canStage && !c.canStage(fighter, delta)) {
    c.log?.(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
    return false;
  }
  let changed = false;
  for (const k of STAT_KEYS) {
    const before = fighter.stages?.[k] ?? 0;
    if (addStage(fighter, k, delta) !== before) changed = true;
  }
  c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
  return changed;
}

function estimateEffectivePriority(c) {
  if (Number.isFinite(c?.effectivePriority)) return c.effectivePriority;
  if (Number.isFinite(c?.currentPriority)) return c.currentPriority;
  let prio = (c?.move?.Priority ?? 0) + (c?.priorityAdd ?? 0);
  if (kongyuanSlotIndex(c?.self, c?.move) === 0) prio += 1;
  for (const fx of c?.self?.effects || []) {
    if (!isActiveEffect(fx) || fx.spec?.actsOn) continue;
    if (fx.spec?.op === 'priority') {
      if (fx.spec.attacksOnly && ![1, 2].includes(Number(c?.move?.Category))) continue;
      prio += fx.spec.a ?? 0;
    } else if (fx.spec?.op === 'priorityConditional') {
      prio += prio > (fx.spec.gt ?? 0) ? (fx.spec.boosted ?? 0) : (fx.spec.bonus ?? 0);
    }
  }
  return prio;
}

// ==================== Exported Helpers ====================

export function isKongyuanFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:4586:turnStart')
    || hasTraitOp(fighter, 'spirit:4586:afterSkill')
    || hasTraitOp(fighter, 'kongyuanTurnStart')
    || hasTraitOp(fighter, 'kongyuanAfterSkill')
    || (fighter?.monsterId === KONGYUAN_ID && fighter?.soul?.id === KONGYUAN_SOUL_ID);
}

/**
 * 返回 move 在 fighter.moves 中的槽位下标 0..4；第五技能固定返回 4。
 */
export function kongyuanSlotIndex(fighter, move) {
  if (!fighter || !move) return -1;
  const moveId = typeof move === 'number' ? move : (move.ID ?? move.id ?? null);
  const moves = fighter.moves;
  if (!Array.isArray(moves) || !moves.length) {
    return (move.fifth || move.isExtra) ? 4 : -1;
  }
  const idx = moves.findIndex((sl) => sl && (
    sl === move
    || (moveId != null && (sl.id === moveId || sl.ID === moveId))
  ));
  if (idx < 0) return (move.fifth || move.isExtra) ? 4 : -1;
  if (moves[idx]?.fifth || move.fifth || move.isExtra) return 4;
  return Math.min(4, idx);
}

/**
 * 2 号位「叵」：不受 PP 值限制（0 PP 仍可选取与使用）。
 */
export function kongyuanIgnoresPpForMove(fighter, move, state = null) {
  if (!isKongyuanFighter(fighter)) return false;
  if (state && !isPvpBattle(state)) return false;
  return kongyuanSlotIndex(fighter, move) === 1;
}

/** 当前空妄诗章篇数（0..12，下场保留）。 */
export function kongyuanPoemCount(fighter) {
  return Math.max(0, Math.min(12, fighter?.traitState?.kongyuanPoems ?? 0));
}

/** 增加/减少空妄诗章（上限 12，下限 0）。 */
export function kongyuanAddPoems(fighter, n, log = null) {
  if (!fighter || !Number.isFinite(n) || n === 0) return kongyuanPoemCount(fighter);
  const ts = ensureTraitState(fighter);
  const before = kongyuanPoemCount(fighter);
  const next = Math.max(0, Math.min(12, before + Math.trunc(n)));
  ts.kongyuanPoems = next;
  if (next !== before) {
    emitBattleLog(log, `${fighter.name ?? '空元行者'} 空妄诗章 ${next > before ? `+${next - before}` : `${next - before}`}（当前 ${next} 篇）`);
  }
  return next;
}

/** 将空妄诗章补充至至少 minN 篇（上限 12）。 */
export function kongyuanSetMinPoems(fighter, minN, log = null) {
  if (!fighter || !Number.isFinite(minN)) return kongyuanPoemCount(fighter);
  const ts = ensureTraitState(fighter);
  const before = kongyuanPoemCount(fighter);
  const target = Math.max(0, Math.min(12, Math.floor(minN)));
  if (target <= before) return before;
  ts.kongyuanPoems = target;
  emitBattleLog(log, `${fighter.name ?? '空元行者'} 空妄诗章补充至 ${target} 篇`);
  return target;
}

/**
 * 尝试抹除 1 篇空妄诗章以执行一次「空元之诗」额外行动。
 * 触发「空元之渎」后不再消耗且不受 0 限制，直接返回 true。
 */
export function kongyuanTrySpendPoemForExtraAction(fighter, log = null) {
  if (!fighter) return false;
  const ts = ensureTraitState(fighter);
  if (ts.kongyuanBlasphemy) {
    emitBattleLog(log, `${fighter.name ?? '空元行者'} 处于「空元之渎」，无消耗触发空元之诗额外行动`);
    return true;
  }
  const cur = kongyuanPoemCount(fighter);
  if (cur <= 0) return false;
  ts.kongyuanPoems = cur - 1;
  emitBattleLog(log, `${fighter.name ?? '空元行者'} 抹除 1 篇空妄诗章（剩余 ${ts.kongyuanPoems} 篇），触发空元之诗额外行动`);
  return true;
}

/**
 * 空元之渎：当回合免疫异常状态判定（供 RuleCenter `BLOCKS_STATUS` 查询）。
 */
export function kongyuanBlocksStatus(fighter, statusId, state = null) {
  const st = (state == null && statusId && typeof statusId === 'object') ? statusId : state;
  if (!isKongyuanFighter(fighter) || (st && !isPvpBattle(st))) return false;
  const round = st?.round;
  return round != null && fighter?.traitState?.kongyuanImmStatusRound === round;
}

/**
 * 空元之渎：每场首次受到致死伤害时触发：
 * 清零所有空妄诗章、解除全部异常状态、当回合保留 1 点体力并免疫异常状态，
 * 永久进入「空元之渎」（之后执行空元之诗不消耗诗章且不受 0 限制，回合末 -200 体力上限）。
 * 当回合后续致死伤害亦继续保留 1 血。
 */
export function kongyuanOnLethal(fighter, state = null, log = null) {
  if (!isKongyuanFighter(fighter) || (state && !isPvpBattle(state))) return false;
  const ts = ensureTraitState(fighter);
  const round = state?.round ?? 0;
  if (ts.kongyuanBlasphemy && ts.kongyuanEndureRound === round) {
    fighter.hp = Math.max(1, fighter.hp);
    emitBattleLog(log, `${fighter.name ?? '空元行者'} 当回合受「空元之渎」庇护，保留 1 点体力`);
    return true;
  }
  if (ts.kongyuanBlasphemy) return false;
  ts.kongyuanBlasphemy = true;
  ts.kongyuanPoems = 0;
  ts.kongyuanEndureRound = round;
  ts.kongyuanImmStatusRound = round;
  clearStatuses(fighter, { state, log });
  fighter.hp = 1;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  if (!fighter.effects.some((e) => e && e.id === 48 && e.origin === 'trait' && e.turns === 1)) {
    fighter.effects.push({
      id: 48, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'trait',
      spec: { op: 'immuneStatus' },
    });
  }
  emitBattleLog(log, `${fighter.name ?? '空元行者'} 触发「空元之渎」：失去所有空妄诗章并解除异常，当回合保留 1 点体力且免疫异常！`);
  return true;
}

/**
 * 空元之录：空元行者存活于出战背包时，任意精灵阵亡离场后（且尚未被其他机制消逝）
 * 令其消逝、空元行者获得 1 篇空妄诗章（上限 12）并永久增加其消逝前体力上限的 10%
 * （单次不超过空元行者当前最大体力的 10%）。
 */
export function kongyuanOnBenchDeathVanish(state, deadFighter, _deadSide = -1, log = null) {
  if (!state || !isPvpBattle(state) || !deadFighter) return false;
  if (deadFighter.hp > 0 || deadFighter.vanished) return false;
  let ky = null;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2 && !ky; s += 1) {
      for (const m of state.teams[s] || []) {
        if (m && m !== deadFighter && m.hp > 0 && isKongyuanFighter(m)) {
          ky = m;
          break;
        }
      }
    }
  } else if (Array.isArray(state.fighters)) {
    for (const m of state.fighters) {
      if (m && m !== deadFighter && m.hp > 0 && isKongyuanFighter(m)) {
        ky = m;
        break;
      }
    }
  }
  if (!ky) return false;
  deadFighter.vanished = true;
  const deadMaxBefore = Math.max(0, deadFighter.maxHp ?? 0);
  const kyMax = Math.max(0, ky.maxHp ?? 0);
  const gain = Math.min(Math.floor(deadMaxBefore * 0.1), Math.floor(kyMax * 0.1));
  kongyuanAddPoems(ky, 1, log);
  if (gain > 0) {
    ky.maxHp = kyMax + gain;
    ky.hp = Math.min(ky.maxHp, (ky.hp ?? 0) + gain);
  }
  emitBattleLog(
    log,
    `「空元之录」：${deadFighter.name ?? '阵亡精灵'} 消逝转化为 1 篇空妄诗章，${ky.name ?? '空元行者'} 体力上限永久 +${gain}（当前上限 ${ky.maxHp}）`,
  );
  return true;
}

/**
 * 空元之诗额外行动：按次元·龙系（type: 120，或 self.type）吃属性克制的系别额外行动伤害（非技能伤害）。
 */
export function kongyuanDealTypeExtraDamage(self, target, amount, state = null, data = null, label = '空元之诗', ctx = null) {
  if (!self || !target || target.hp <= 0 || !(amount > 0)) return 0;
  const resolvedData = data ?? ctx?.data ?? state?.data ?? null;
  const hasSelfType = self.type != null
    && (!resolvedData?.types || getTypeEnList(self.type, resolvedData) != null);
  // 次元·龙系在 data.types 中为 id: 120（空元行者 self.type === 120）
  const atkType = hasSelfType ? self.type : 120;
  const mult = calcTypeEffectiveness(atkType, target.type ?? target.typeId, resolvedData, ctx);
  const raw = Math.floor(amount * mult);
  if (raw <= 0) return 0;
  let dealt = 0;
  if (typeof ctx?.damage === 'function') {
    const pinkAmt = typeof ctx.applyPink === 'function' ? ctx.applyPink(target, raw) : raw;
    dealt = ctx.damage(target, pinkAmt, {
      channel: 'percent',
      source: self,
      extraAction: true,
      nonSkillDamage: true,
    });
  } else {
    dealt = Math.min(target.hp, raw);
    target.hp = Math.max(0, target.hp - dealt);
  }
  emitBattleLog(
    ctx?.log,
    `${self.name ?? '空元行者'}「${label}」额外行动对 ${target.name ?? '对手'} 造成 ${dealt} 点次元·龙系伤害（克制 ×${mult}）`,
  );
  return dealt;
}

// ==================== Single-File Spirit Plugin ====================

export const kongyuan4586 = defineSpirit({
  id: KONGYUAN_ID,
  slug: 'kongyuan',
  name: '空元行者',
  soulId: KONGYUAN_SOUL_ID,
  coreMoveIds: [37004, 28535, 28534, 36998, 37005],
  soulTextIncludes: ['空元之铭', '空元之诗', '空妄诗章'],
  families: ['meta-kongyuan-4586'],
  assumptions: [KONGYUAN_1791_ASSUMPTION],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.s0 = Math.min(1, (ts?.kongyuanJieStacks ?? 0) * 0.2);
    out.s1 = ts?.kongyuanEndureRound === r ? 1 : 0;
    out.s2 = ts?.kongyuanImmStatusRound === r ? 1 : 0;
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 120,
      fn: ({ fighter, id, battle }) => isPvpBattle(battle) && kongyuanBlocksStatus(fighter, id, battle),
    },

    [RULE_CHANNELS.LETHAL_SURVIVE]: {
      priority: 30,
      fn: ({ fighter, state, log }) => kongyuanOnLethal(fighter, state, log),
    },

    // 1 号位「仐」：无视对手能力提升与自身能力下降（同步影响先手速度与攻防）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 60,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || viewer.hp <= 0 || !isPvpBattle(state)) return false;
        if (!move || move.item || move.switch != null) return false;
        if (!isKongyuanFighter(viewer)) return false;
        if (kongyuanSlotIndex(viewer, move) === 0) {
          view.ignoreFoeUp = true;
          view.ignoreSelfDown = true;
          return true;
        }
        return false;
      },
    },

    // 2 号位「叵」：选招与出招阶段不受 0 PP 限制（正常使用有 PP 技能仍消耗 PP）
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 20,
      fn: ({ fighter, slot, state, phase }) => (
        phase !== 'consume' && kongyuanIgnoresPpForMove(fighter, slot, state)
      ),
    },

    // 空元之录：双方阵亡离场进入场下时转化为 1 篇空妄诗章并汲取 10% 体力上限
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 30,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'benchDeath') return false;
        return kongyuanOnBenchDeathVanish(state, fighter, koSide, log);
      },
    },

    // 4 号位「卌」：对手攻击未命中/无效时亦消耗 1 次「卌」减伤计数
    [RULE_CHANNELS.ON_FOE_ACTION_OBSERVE]: {
      priority: 50,
      fn: ({ phase, state, defender, move, log }) => {
        if (phase !== 'failed' || !state || !defender || defender.hp <= 0) return false;
        if (!isPvpBattle(state) || !move) return false;
        const cat = Number(move.Category);
        if (cat !== 1 && cat !== 2) return false;
        const ts = defender.traitState;
        if (!ts || !((ts.kongyuanXiReduceHits ?? 0) > 0)) return false;
        const round = state.round ?? 0;
        if (ts.kongyuanXiConsumedRound === round) return false;
        ts.kongyuanXiReduceHits -= 1;
        ts.kongyuanXiConsumedRound = round;
        emitBattleLog(log, `${defender.name} 的「卌」减伤因对手使用攻击技能（未命中/无效）消耗 1 次`);
        return true;
      },
    },

    // 观测回放探针：红伤+粉伤合计致死触发「空元之渎」（maxHp 下降 >= 190）
    [RULE_CHANNELS.OBSERVED_LETHAL_PROBE]: {
      priority: 50,
      fn: ({ target, dealt, targetHpBefore, endFoeMaxHp }) => {
        if (!target || target.monsterId !== KONGYUAN_ID || target.traitState?.kongyuanBlasphemy) return false;
        if (!(dealt > 0) || !(targetHpBefore > 0) || dealt < Math.floor(targetHpBefore * 0.5)) return false;
        if (!(target.maxHp > 0) || endFoeMaxHp == null) return false;
        const endMax = Number(endFoeMaxHp);
        if (!(endMax > 0) || target.maxHp - endMax < 190) return false;
        return { survived: true, preserveTargetHpAfter: true };
      },
    },
  },

  timings: {
    turnStart(ctx) {
      const self = getSelf(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      const slotIdx = kongyuanSlotIndex(self, skill);
      const ts = ensureTraitState(self);
      ts.kongyuanRoundSlot = slotIdx;
      ts.kongyuanRoundSlotRound = getRound(ctx);
      // 3 号位「乂」：回合开始时解除自身的异常状态
      if (slotIdx === 2 && !isApprox(ctx) && Array.isArray(self.statuses) && self.statuses.length > 0) {
        clearStatuses(self, ctx);
        emitBattleLog(ctx.log, `${self.name} 触发 3 号位铭文「乂」，回合开始解除自身全部异常状态`);
        return true;
      }
      return false;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      // 1 号位「仐」：先制 +1
      if (kongyuanSlotIndex(self, skill) === 0) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      let changed = false;
      // ① 1 号位「仐」：无视对手能力提升与自身能力下降
      if (kongyuanSlotIndex(self, skill) === 0) {
        ctx.ignoreFoeUp = true;
        ctx.ignoreSelfDown = true;
        changed = true;
      }
      // ② 5 号位「卪」永久增伤：+10% × stacks（通用加算 AMP）
      const jieStacks = self.traitState?.kongyuanJieStacks ?? 0;
      if (jieStacks > 0) {
        applyOutgoingAmp(ctx, 10 * jieStacks, { extra: false });
        changed = true;
      }
      // ③ 兜底处理 SE 2094 每篇诗章 +20% 伤害（与 SE 2094 outgoing hook 互斥防双算）
      const has2094 = Array.isArray(skill?.SideEffect) && skill.SideEffect.includes(2094);
      if (has2094 && !ctx._ky2094Applied) {
        const poems = kongyuanPoemCount(self);
        if (poems > 0) {
          ctx._ky2094Applied = true;
          ctx.outgoingMul = (ctx.outgoingMul ?? 1) * (1 + 0.2 * poems);
          changed = true;
        }
      }
      return changed;
    },

    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      let changed = false;
      // ① 4 号位「卌」挂的对手下次攻击伤害 -40%（通用加算减伤槽）
      if ((ts.kongyuanXiReduceHits ?? 0) > 0) {
        if (!isApprox(ctx)) {
          ts.kongyuanXiReduceHits -= 1;
          ts.kongyuanXiConsumedRound = getRound(ctx);
        }
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 40;
        emitBattleLog(ctx.log, `${self.name} 触发「卌」减伤，本次受到的攻击伤害减少 40%`);
        changed = true;
      }
      // ② 5 号位「卪」永久受攻伤 -10% × stacks（通用加算减伤槽）
      const jieStacks = ts.kongyuanJieStacks ?? 0;
      if (jieStacks > 0) {
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 10 * jieStacks;
        changed = true;
      }
      return changed;
    },

    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const ts = ensureTraitState(self);
      const slotIdx = kongyuanSlotIndex(self, skill);
      let changed = false;

      // ① 2 号位「叵」：命中时吸取对手所有技能 1 点 PP（属性技在 engine 中 hit===attackResolved===false，故属性技视为已命中）
      if (slotIdx === 1 && (ctx.hit !== false || isStatusSkill(skill)) && foe && foe.hp > 0 && Array.isArray(foe.moves)) {
        let drainedCount = 0;
        for (const sl of foe.moves) {
          if (sl && (sl.pp ?? 0) > 0) {
            sl.pp -= 1;
            drainedCount += 1;
          }
        }
        if (drainedCount > 0 && Array.isArray(self.moves)) {
          for (const sl of self.moves) {
            if (!sl) continue;
            const cap = sl.maxPp ?? sl.MaxPP ?? 0;
            if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
          }
          emitBattleLog(ctx.log, `${self.name} 触发 2 号位铭文「叵」，吸取 ${foe.name} 全技能 1 点 PP`);
          changed = true;
        }
      }

      // ② 4 号位「卌」：使用后吸取对手最大体力的 40% 且减少对手下次攻击 40% 的伤害
      if (slotIdx === 3 && self.hp > 0) {
        if (foe && foe.hp > 0) {
          const drainAmt = Math.floor((foe.maxHp ?? 0) * 0.4);
          if (drainAmt > 0) {
            const removed = dealChanneledSafe(ctx, foe, drainAmt, 'percent');
            const gained = healSafe(ctx, self, drainAmt);
            emitBattleLog(ctx.log, `${self.name} 触发 4 号位铭文「卌」，吸取 ${foe.name} ${removed} 点体力（恢复 ${gained} 点）并减少对手下次攻击 40% 伤害`);
          }
        }
        ts.kongyuanXiReduceHits = (ts.kongyuanXiReduceHits ?? 0) + 1;
        changed = true;
      }

      // ③ 5 号位「卪」：击败对手后减自身当前体力上限 20% + 永久受攻伤 -10% / 造攻伤 +10%
      if (slotIdx === 4 && isKo(ctx, foe) && self.hp > 0) {
        const loss = Math.max(1, Math.floor((self.maxHp ?? 1) * 0.2));
        self.maxHp = Math.max(1, (self.maxHp ?? 1) - loss);
        self.hp = Math.min(self.hp, self.maxHp);
        ts.kongyuanJieStacks = (ts.kongyuanJieStacks ?? 0) + 1;
        emitBattleLog(
          ctx.log,
          `${self.name} 触发 5 号位铭文「卪」击败对手：体力上限减少 ${loss}（当前 ${self.maxHp}），永久造攻伤 +${ts.kongyuanJieStacks * 10}%、受攻伤 -${ts.kongyuanJieStacks * 10}%`,
        );
        changed = true;
      }

      // ④ SE 2089「空元之诗·烙」挂的「下次击败对手恢复自身全部体力与 PP」
      if (ts.kongyuanLaoFullRestorePending && isKo(ctx, foe) && self.hp > 0) {
        ts.kongyuanLaoFullRestorePending = false;
        const capHp = effectiveMaxHpOf(self) ?? self.maxHp;
        if (capHp != null) self.hp = capHp;
        for (const sl of self.moves || []) {
          if (!sl) continue;
          const capPp = sl.maxPp ?? sl.MaxPP;
          if (capPp != null) sl.pp = capPp;
        }
        emitBattleLog(ctx.log, `${self.name} 触发「空元之诗·烙」击杀回满：恢复自身全部体力与 PP`);
        changed = true;
      }

      return changed;
    },

    turnEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      if (!self.traitState?.kongyuanBlasphemy) return false;
      const before = self.maxHp ?? 1;
      self.maxHp = Math.max(1, before - 200);
      self.hp = Math.min(self.hp, self.maxHp);
      emitBattleLog(ctx.log, `${self.name} 受「空元之渎」影响，回合结束体力上限减少 200（当前 ${self.maxHp}）`);
      return true;
    },
  },

  sideEffects: {
    // 2086: 空元之诗·渍：若技能无效，则消除对手回合类效果、能力提升效果，消除成功任意一项则令对手诅咒
    2086: {
      shape: '',
      label: '空元之诗·渍',
      voided(c) {
        if (!c.self || c.self.hp <= 0 || !c.target) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const roundRes = clearFoeRoundEffects(c);
        const upCleared = clearFoeStatUpsSafe(c);
        if ((roundRes.cleared || upCleared) && c.target.hp > 0) {
          safePutStatus(c, 'foe', 21, null); // 诅咒 (id 21)
        }
        return true;
      },
    },

    // 2087: 空元之诗·镀：若对手处于控制类异常状态，则己方免疫下2次受到的异常状态
    2087: {
      shape: '',
      label: '空元之诗·镀',
      after(c, _a, h) {
        if (!c.self || c.self.hp <= 0 || !c.target || !isControlled(c.target)) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const mySide = fighterSide(c.state, c.self);
        if (c.state && mySide >= 0) {
          const ss = ensureSideStateObj(c.state, mySide);
          ss.teamImmuneStatusCharges = (ss.teamImmuneStatusCharges ?? 0) + 2;
          c.log?.(`${c.self.name}「空元之诗·镀」：己方免疫下 2 次受到的异常状态（当前 ${ss.teamImmuneStatusCharges} 次）`);
        } else {
          h.grantTurn(c.self, 2087, null, {
            bind: 'self',
            countBased: true,
            spec: { op: 'immuneStatusCharges', left: 2 },
          });
          c.log?.(`${c.self.name}「空元之诗·镀」：免疫下 2 次受到的异常状态`);
        }
        return true;
      },
    },

    // 2088: 空元之诗·柱：若对手处于回合类效果，则对手每有1个技能PP值不为满附加50点次元·龙系伤害且对手下回合无法主动切换精灵
    2088: {
      shape: '',
      label: '空元之诗·柱',
      after(c, _a, h) {
        if (!c.self || c.self.hp <= 0 || !c.target || !hasFoeRoundEffect(c.target)) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const notFull = (c.target.moves || []).filter(
          (m) => m && (m.maxPp ?? m.MaxPP ?? 0) > 0 && (m.pp ?? 0) < (m.maxPp ?? m.MaxPP),
        ).length;
        if (notFull > 0 && c.target.hp > 0) {
          kongyuanDealTypeExtraDamage(c.self, c.target, notFull * 50, c.state, c.data, '空元之诗·柱', c);
        }
        h.delayedAura(c, 2088, 1, { op: 'switchBlock' }, c.target);
        c.log?.(`${c.target.name} 下回合无法主动切换精灵`);
        return true;
      },
    },

    // 2089: 空元之诗·烙：若自身为先出手，则此技能每剩余1点PP值附加50点次元·龙系伤害，下次击败对手后恢复自身全部体力与PP值
    2089: {
      shape: '',
      label: '空元之诗·烙',
      after(c) {
        if (!c.self || c.self.hp <= 0 || c.movedFirst !== true) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const remPp = Math.max(0, c.slot?.pp ?? 0);
        if (remPp > 0 && c.target && c.target.hp > 0) {
          kongyuanDealTypeExtraDamage(c.self, c.target, remPp * 50, c.state, c.data, '空元之诗·烙', c);
        }
        ensureTraitState(c.self).kongyuanLaoFullRestorePending = true;
        c.log?.(`${c.self.name}「空元之诗·烙」：下次击败对手后恢复自身全部体力与 PP`);
        return true;
      },
    },

    // 2090: 空元之诗·均：附加双方体力上限差值50%的次元·龙系伤害，自身体力上限高于对手时额外吸取对手第五技能剩余的PP值，自身体力上限低于对手时附加伤害翻倍
    2090: {
      shape: '',
      label: '空元之诗·均',
      after(c) {
        if (!c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        if (!kongyuanTrySpendPoemForExtraAction(c.self, c.log)) return false;
        const selfMax = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? 0;
        const foeMax = effectiveMaxHpOf(c.target) ?? c.target.maxHp ?? 0;
        const diff = Math.abs(selfMax - foeMax);
        let baseAmt = Math.floor(diff * 0.5);
        if (selfMax < foeMax) baseAmt *= 2;
        if (baseAmt > 0) {
          kongyuanDealTypeExtraDamage(c.self, c.target, baseAmt, c.state, c.data, '空元之诗·均', c);
        }
        if (selfMax > foeMax && Array.isArray(c.target.moves)) {
          const foeFifth = c.target.moves.find((m) => m?.fifth) ?? c.target.moves[4] ?? null;
          if (foeFifth && (foeFifth.pp ?? 0) > 0) {
            const stolen = foeFifth.pp;
            foeFifth.pp = 0;
            const selfFifth = (c.self.moves || []).find((m) => m?.fifth) ?? c.self.moves?.[4] ?? c.slot ?? null;
            if (selfFifth) {
              const cap = selfFifth.maxPp ?? selfFifth.MaxPP ?? (selfFifth.pp + stolen);
              selfFifth.pp = Math.min(cap, (selfFifth.pp ?? 0) + stolen);
            }
            c.log?.(`${c.self.name}「空元之诗·均」：吸取 ${c.target.name} 第五技能剩余 ${stolen} 点 PP`);
          }
        }
        return true;
      },
    },

    // 2092: 全属性+{0}并将空妄诗章补充至与自身先制等级相等，自身没有空妄诗章时额外书写{1}篇，拥有时强化效果翻倍
    2092: {
      shape: 'dn',
      label: '全属性强化并补空妄诗章',
      after(c, a, h) {
        if (!c.self || c.self.hp <= 0) return false;
        const [delta, extraPoems] = a;
        const hadPoems = kongyuanPoemCount(c.self) > 0;
        const mult = hadPoems ? 2 : 1;
        buffAllStats(h, c, delta * mult, c.self);
        const prioLevel = estimateEffectivePriority(c);
        if (prioLevel > 0) {
          kongyuanSetMinPoems(c.self, prioLevel, c.log);
        }
        if (!hadPoems && extraPoems > 0) {
          kongyuanAddPoems(c.self, extraPoems, c.log);
        }
        return true;
      },
    },

    // 2094: 自身每有1篇空妄诗章造成的攻击伤害提升{0}%，若空妄诗章的篇数高于{1}则每有1篇额外附加{2}点真实伤害
    2094: {
      shape: 'pnn',
      label: '空妄诗章增伤与真伤',
      outgoing(c, a) {
        if (!c.self) return false;
        const [pctPerPoem] = a;
        const poems = kongyuanPoemCount(c.self);
        if (poems <= 0 || c._ky2094Applied) return false;
        c._ky2094Applied = true;
        applyOutgoingAmp(c, poems * pctPerPoem);
        return true;
      },
      afterAttack(c, a) {
        if (!c.self) return false;
        const [, thresh, truePerPoem] = a;
        const poems = kongyuanPoemCount(c.self);
        if (poems > thresh && c.target && c.target.hp > 0) {
          const dmg = poems * truePerPoem;
          const dealt = dealChanneledSafe(c, c.target, dmg, 'trueDamage');
          c.log?.(`${c.self.name} 持有 ${poems} 篇空妄诗章，附加 ${dealt} 点真实伤害`);
          return true;
        }
        return false;
      },
    },

    // 2095: 自身为满体力时{0}%令对手{1}，未触发则下{2}回合对手所有技能先制-{3}
    2095: {
      shape: 'cDtn',
      label: '满体概率异常否则敌降先制',
      after(c, a, h) {
        if (!c.self || !c.target) return false;
        const [chance, stIdx, turns, prioDrop] = a;
        const cap = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? c.self.hp;
        const fullHp = c.self.hp >= cap;
        let inflicted = false;
        if (fullHp && c.target.hp > 0) {
          const sid = eng(stIdx);
          if (sid != null && safeRollStatusChance(c, chance)) {
            inflicted = safePutStatus(c, 'foe', sid, null);
          }
        }
        if (!inflicted) {
          h.delayedAura(c, 2095, turns, { op: 'priority', a: -Math.abs(prioDrop) }, c.target);
          c.log?.(`${c.self.name} 满体控未触发，${c.target.name} 下 ${turns} 回合所有技能先制 -${Math.abs(prioDrop)}`);
        }
        return true;
      },
    },

    // 2097: 自身不为满体力时{0}回合内对手属性技能无效
    2097: {
      shape: 't',
      label: '非满体封属',
      after(c, a, h) {
        if (!c.self || !c.target) return false;
        const [turns] = a;
        const cap = effectiveMaxHpOf(c.self) ?? c.self.maxHp ?? c.self.hp;
        if (c.self.hp >= cap) return false;
        h.grantTurn(c.target, 2097, turns, {
          bind: 'foe',
          spec: { op: 'blockStatus', chance: 100 },
        });
        c.log?.(`${c.self.name} 非满体力，${c.target.name} ${turns} 回合内属性技能无效`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(kongyuan4586, { replace: true });
export default kongyuan4586;
