/**
 * #3407 格劳恩斯（觉醒） (effectIcon:2093) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2093`）：
 *   1. 高体（self.hp > foe.hp）：回合初当回合攻击技能先制 +1 且使用时令自身雷解 3 回合
 *      （触发成功 +1 层「九劫之痕」上限 3；未触发令对手焚烬 3 回合）。
 *   2. 低体（self.hp < foe.hp）：战阶末令对手麻痹 3 回合
 *      （触发成功令对手烧伤 3 回合；未触发 +1 层「百炼之炎」上限 3）。
 *   3. 印记效果（下场保留成组层数并赋予己方下只出场精灵 1 回合继承，经 `ON_FIGHTER_ENTER`）：
 *      - 「九劫之痕」：免疫麻痹（`BLOCKS_STATUS_GLOBAL`），非限制弱化异常实时改写为雷解（`STATUS_REWRITE` + 回合末转化兜底）；
 *      - 「百炼之炎」：免疫焚烬（`BLOCKS_STATUS_GLOBAL`），对手非限制附属异常实时改写为烧伤（`STATUS_REWRITE` + 回合末转化兜底）。
 *   4. 回合末并行分支：
 *      - 任一方异常 → 恢复自身最大体力 1/3；
 *      - 自身无雷解且高体 → 对手下 2 次属性技能先制 -2（`PRIORITY_DELTA`）且无法附加异常状态（`ON_PRE_CAST_OBSERVE`）；
 *      - 对手无烧伤且低体 → 自身下 2 次攻击技能先制 +2 且使用后令对手焚烬。
 * - 专属核心技能 SideEffects（11 项；共享 SE `2093` / `1165` / `2482` 归属共享模块）：
 *   - 1089 (火之风息):     {0} 回合内对手使用攻击技能后随机附加给对手 {1} 种异常（`specOps.onFoeAttackRandomStatus`）
 *   - 1229 (云烨竭天):     高体附加自身当前体力 1/{0} 百分比伤害
 *   - 2478 (云烨竭天):     低体 {0}% 令对手 {1}
 *   - 2479 (雷之脉动):     {0} 回合内对手体力低于 {1}% 时对手所有技能先制效果失效（`PRIORITY_BLOCK`）
 *   - 2480 (王·祭炼昭灼): 对手不处于异常时恢复自身全部技能 {0} 点 PP
 *   - 2481 (王·焚罡九虺): 下次击败对手时按印记组数令对手下只精灵依次附束缚/麻痹/焚烬并吸取 10%×k 体力（`ON_KO_TEAM_EFFECT` + `ON_FIGHTER_ENTER`）
 *   - 2483 (王·祭炼昭灼): 对手每处于 {0} 项异常附对手最大体力 {1}% 百分比伤害
 *   - 2484 (王·祭炼昭灼): 对手每处于 1 项异常先制 +1
 *   - 2485 (王·祭炼昭灼): 对手同时拥有护盾、护罩时将其消除，成功令对手 {0}、{1}（`skillEffect`）
 *   - 2486 (王·祭炼昭灼): 对手每处于 {0} 项异常造成的攻击伤害额外提升 {1}%
 *   - 2487 (王·焚罡九虺): 未击败对手时平均自身九劫之痕、百炼之炎层数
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
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  breakShield,
} from '../effects/ops.mjs';
import { applyDamageResistance } from '../resistance.mjs';
import {
  STATUS_DEFS,
  CLIENT_STATUS_NAMES,
  applyStatus,
  applyStatusResult,
  engineStatusFromClient,
  hasLeijie,
} from '../statuses.mjs';
import { putStatus, rollStatusChance, STATUS_LISTS } from '../effects/conditional-status.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';

const GELAONSI_ID = 3407;
const GELAONSI_SOUL_ID = 'effectIcon:2093';
const eng = (idx) => engineStatusFromClient(idx);

const RANDOM_STATUS_IDS = Object.freeze(
  STATUS_LISTS[176].names
    .map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)))
    .filter(Boolean),
);

export const GELAONSI_2093_ASSUMPTION =
  '格劳恩斯觉醒（2093）：体力高于敌则回合初攻技先+1且用后令己雷解3回合（成功得1层九劫之痕，未触发令敌焚烬3回合）；体力低于敌则战阶末令敌麻痹3回合（成功令敌烧伤3回合，未触发得1层百炼之炎）；回合末任一方异常回1/3体，非雷解高体封敌下2次属技先-2且禁控，敌非烧伤低体己下2次攻技先+2且用后焚烬（boss无效）';

/** 追踪在场格劳恩斯（或继承百炼之炎的队友）与其在场对手的弱引用映射，供回合内 STATUS_REWRITE 实时查询。 */
const bailianFoeToHolder = new WeakMap();

function isAttackSkill(ctx, skill) {
  if (ctx?.isAttack === true || ctx?.isAttackSkill === true || ctx?.attackSkill === true) return true;
  if (ctx?.isAttack === false || ctx?.isAttackSkill === false || ctx?.attackSkill === false) return false;
  const s = skill ?? ctx?.move ?? ctx?.selectedMove ?? ctx?.skill ?? ctx?.currentSkill
    ?? ctx?.currentMove ?? ctx?.usedSkill ?? ctx?.usedMove ?? ctx?.action?.move ?? null;
  if (!s || typeof s !== 'object') return false;
  const cat = s.Category ?? s.category ?? s.cat ?? s.skillCategory
    ?? ctx?.skillCategory ?? ctx?.Category ?? ctx?.category ?? null;
  if (cat == null) return false;
  if (typeof cat === 'string') {
    const c = cat.trim().toLowerCase();
    if (c === 'physical' || c === 'special' || c === 'attack' || c === '1' || c === '2') return true;
    if (c === 'status' || c === '0' || c === '3' || c === '4' || c === 'other') return false;
    const n = Number(c);
    if (!Number.isNaN(n)) return n === 1 || n === 2;
    return false;
  }
  return cat === 1 || cat === 2;
}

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

function inflictStatus(victim, source, statusId, ctx, turns = null, options = {}) {
  if (!victim || victim.hp <= 0 || statusId == null) return false;
  const rng = typeof ctx?.random === 'function' ? ctx.random : Math.random;
  const log = typeof ctx?.log === 'function' ? ctx.log : () => {};
  if (!options.convert && !options.ignoreImmunity && ctx?.blocksStatus?.(victim, statusId)) return false;
  return applyStatusResult(victim, statusId, turns, log, source, rng, options)?.succeeded ?? false;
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

function clearFoeShieldAndBarrier(c) {
  const target = c?.target;
  if (!target) return false;
  let cleared = false;
  if (typeof c.clearShieldBarrier === 'function') {
    const res = c.clearShieldBarrier(target);
    if (res && ((res.shield ?? 0) > 0 || (res.barrier ?? 0) > 0)) cleared = true;
  } else {
    if ((target.shield ?? 0) > 0) {
      target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + target.shield;
      breakShield(target, target === c.self ? c.target : c.self, c);
      cleared = true;
    }
    if ((target.barrier ?? 0) > 0) {
      target.barrierLostThisRound = (target.barrierLostThisRound ?? 0) + target.barrier;
      target.barrier = 0;
      cleared = true;
    }
  }
  if (Array.isArray(target.effects)) {
    const before = target.effects.length;
    target.effects = target.effects.filter((e) => !(e && e.id === 49 && (e.shield ?? 0) > 0));
    if (target.effects.length < before) cleared = true;
  }
  return cleared;
}

function syncBailianOpponentLink(holder, foe, state = null) {
  if (!holder || !foe || holder === foe) return;
  if (state && (state.boss ?? 0) !== 0) return;
  bailianFoeToHolder.set(foe, { holder, state: state ?? null });
}

function gelaonsiHasJiujie(f) {
  return gelaonsiJiujieLayers(f) > 0 || (f?.traitState?.glInheritedJiujieTurns ?? 0) > 0;
}

function gelaonsiHasBailian(f) {
  return gelaonsiBailianLayers(f) > 0 || (f?.traitState?.glInheritedBailianTurns ?? 0) > 0;
}

function hasActiveJiujie(f) {
  if (!f || (f.hp != null && f.hp <= 0)) return false;
  if ((f.traitState?.glInheritedJiujieTurns ?? 0) > 0) return true;
  return isGelaonsiAwakened(f) && gelaonsiJiujieLayers(f) > 0;
}

function hasActiveBailian(f) {
  if (!f || (f.hp != null && f.hp <= 0)) return false;
  if ((f.traitState?.glInheritedBailianTurns ?? 0) > 0) return true;
  return isGelaonsiAwakened(f) && gelaonsiBailianLayers(f) > 0;
}

function resolveBailianHolderForFoe(fighter, source) {
  if (source && source !== fighter && hasActiveBailian(source)) {
    return source;
  }
  const link = fighter ? bailianFoeToHolder.get(fighter) : null;
  if (!link) return null;
  const { holder, state } = link;
  if (!holder || holder === fighter) return null;
  if (state) {
    if ((state.boss ?? 0) !== 0) return null;
    if (!Array.isArray(state.fighters) || !state.fighters.includes(holder) || !state.fighters.includes(fighter)) {
      return null;
    }
  }
  return hasActiveBailian(holder) ? holder : null;
}

// ==================== Exported Helpers ====================

export function isGelaonsiAwakened(fighter) {
  return hasTraitOp(fighter, 'spirit:3407:turnStart')
    || hasTraitOp(fighter, 'spirit:3407:turnEnd')
    || hasTraitOp(fighter, 'gelaonsiTurnStart')
    || hasTraitOp(fighter, 'gelaonsiTurnEnd')
    || (fighter?.monsterId === GELAONSI_ID && fighter?.soul?.id === GELAONSI_SOUL_ID);
}

export function gelaonsiJiujieLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.glJiujie ?? 0));
}

export function gelaonsiBailianLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.glBailian ?? 0));
}

export function gelaonsiGroups(f) {
  return Math.min(gelaonsiJiujieLayers(f), gelaonsiBailianLayers(f));
}

/**
 * S3-1 / S3-2 实时回合内异常改写（九劫之痕 / 百炼之炎）：
 * - 九劫之痕：持有者受到非限制类弱化异常（tab === 2 && !restricted）时实时改写为雷解（id 32）
 * - 百炼之炎：对手受到非限制类附属异常（tab === 3 && !restricted）时实时改写为烧伤（id 3）
 */
export function gelaonsiRewriteIncomingStatus(rw) {
  if (!rw || rw.nextStatusId != null || !rw.fighter || !rw.def || rw.def.restricted) return false;
  const { fighter, source, def } = rw;
  if (def.tab === 2 && hasActiveJiujie(fighter)) {
    rw.nextStatusId = 32;
    rw.message = `${fighter.name}「九劫之痕」将${def.name}实时改写为雷解`;
    return true;
  }
  if (def.tab === 3) {
    const holder = resolveBailianHolderForFoe(fighter, source);
    if (holder) {
      rw.nextStatusId = 3;
      rw.message = `${holder.name}「百炼之炎」将 ${fighter.name} 的${def.name}实时改写为烧伤`;
      return true;
    }
  }
  return false;
}

/**
 * SE 2487：未击败对手时，平均自身九劫之痕、百炼之炎的层数。
 */
export function gelaonsiAverageMarks(f, log = null) {
  if (!f) return { jiujie: 0, bailian: 0 };
  const ts = ensureTraitState(f);
  const a = gelaonsiJiujieLayers(f);
  const b = gelaonsiBailianLayers(f);
  const sum = a + b;
  const hi = Math.min(3, Math.ceil(sum / 2));
  const lo = Math.min(3, Math.floor(sum / 2));
  const nextA = a >= b ? hi : lo;
  const nextB = a >= b ? lo : hi;
  ts.glJiujie = nextA;
  ts.glBailian = nextB;
  emitBattleLog(log, `${f.name ?? '格劳恩斯'} 平均印记层数：九劫之痕 ${a}→${nextA}，百炼之炎 ${b}→${nextB}`);
  return { jiujie: nextA, bailian: nextB };
}

/**
 * 九劫之痕免疫麻痹 (id 5)，百炼之炎免疫焚烬 (id 20)（含下只出场队友继承的 1 回合）。
 */
export function gelaonsiImmuneStatus(fighter, statusId, state = null) {
  if (!fighter || (state && !isPvpBattle(state))) return false;
  if (statusId === 5 && gelaonsiHasJiujie(fighter)) return true;
  if (statusId === 20 && gelaonsiHasBailian(fighter)) return true;
  return false;
}

/**
 * 格劳恩斯回合末高体无雷解分支挂的「对手下 2 次属性技能先制 -2 且无法附加异常状态」：
 * 查询先制修正（`RULE_CHANNELS.PRIORITY_DELTA`）。
 */
export function gelaonsiFoeStatusPriorityDelta(actor, move) {
  if (!actor || !isStatusSkill(move)) return 0;
  let delta = 0;
  for (const fx of actor.effects || []) {
    if (!fx || fx.delay || fx.spec?.op !== 'glFoeStatusDebuff') continue;
    if ((fx.spec.left ?? fx.hits ?? 0) > 0) delta += fx.spec.prioDelta ?? -2;
  }
  return delta;
}

/**
 * 格劳恩斯「对手下 2 次属性技能先制 -2 且无法附加异常状态」：
 * 对手使用属性技能时消耗 1 次并标记本次行动无法附加异常状态。
 */
export function gelaonsiConsumeFoeStatusDebuff(actor, move, log = null) {
  if (!actor || !isStatusSkill(move)) return false;
  const fx = (actor.effects || []).find(
    (e) => e && !e.delay && e.spec?.op === 'glFoeStatusDebuff' && (e.spec.left ?? e.hits ?? 0) > 0,
  );
  if (!fx) return false;
  if (fx.spec.left != null) fx.spec.left -= 1;
  if (fx.hits != null) fx.hits -= 1;
  if ((fx.spec.left ?? 1) <= 0 || (fx.hits ?? 1) <= 0) {
    actor.effects = (actor.effects || []).filter((e) => e !== fx);
  }
  actor._blockStatusInflict = true;
  emitBattleLog(log, `${actor.name} 受格劳恩斯魂印影响，本次属性技能先制 -2 且无法附加异常状态`);
  return true;
}

/**
 * 格劳恩斯下场交接：己方下只出场精灵继承 1 回合九劫之痕与百炼之炎。
 */
export function gelaonsiApplyInheritedMarksOnEntry(fighter, state, side, log = null) {
  const ss = state?.sideState?.[side];
  if (!ss?.glInheritMarks || !fighter || fighter.hp <= 0) return false;
  ss.glInheritMarks = null;
  const ts = ensureTraitState(fighter);
  ts.glInheritedJiujieTurns = 1;
  ts.glInheritedBailianTurns = 1;
  const foe = state?.fighters?.[1 - side] ?? null;
  if (foe && isPvpBattle(state)) syncBailianOpponentLink(fighter, foe, state);
  emitBattleLog(log, `${fighter.name} 登场继承了 1 回合「九劫之痕」与「百炼之炎」`);
  return true;
}

/**
 * SE 2481：格劳恩斯击败对手后，对手下只精灵出战时按组数 k=1..3 依次附加束缚(14)/麻痹(5)/焚烬(20)
 * 并吸取其最大体力的 10% × k。
 */
export function gelaonsiOnFoeSwitchIn(state, side, newActive, _data = null, log = null, random = null, ops = null) {
  if (!state || !isPvpBattle(state) || !newActive || newActive.hp <= 0) return false;
  const ss = state.sideState?.[side];
  const k = Math.max(0, Math.min(3, ss?.gl2481EntryGroups ?? 0));
  if (k <= 0) return false;
  ss.gl2481EntryGroups = 0;
  const opp = state.fighters?.[1 - side] ?? null;
  const rng = typeof random === 'function' ? random : Math.random;
  const logFn = typeof log === 'function' ? log : () => {};
  const seq = [14, 5, 20]; // 束缚、麻痹、焚烬
  for (let i = 0; i < k; i += 1) {
    if (ops?.blocksStatus?.(newActive, seq[i])) {
      emitBattleLog(log, `${newActive.name} 免疫异常，${seq[i]} 未生效`);
      continue;
    }
    applyStatusResult(newActive, seq[i], null, logFn, opp, rng);
  }
  const drainAmt = Math.floor((newActive.maxHp ?? 0) * 0.1 * k);
  if (drainAmt > 0 && newActive.hp > 0) {
    let removed = 0;
    if (typeof ops?.damagePink === 'function') {
      removed = ops.damagePink(newActive, drainAmt, 'percent', opp);
    } else if (typeof ops?.damage === 'function') {
      removed = ops.damage(newActive, drainAmt, { channel: 'percent', source: opp });
    } else {
      let amt = applyDamageResistance(newActive, drainAmt, 'percent');
      if (newActive.barrier > 0 && amt > 0) {
        const ab = Math.min(newActive.barrier, amt);
        newActive.barrier -= ab;
        amt -= ab;
      }
      removed = Math.min(newActive.hp, Math.max(0, Math.floor(amt)));
      newActive.hp = Math.max(0, newActive.hp - removed);
    }
    let gained = 0;
    if (opp && opp.hp > 0) {
      if (typeof ops?.heal === 'function') {
        gained = ops.heal(opp, drainAmt);
      } else {
        const cap = effectiveMaxHpOf(opp) ?? opp.maxHp ?? opp.hp;
        const before = opp.hp;
        opp.hp = Math.min(cap, opp.hp + drainAmt);
        gained = Math.max(0, opp.hp - before);
      }
    }
    emitBattleLog(log, `「王·焚罡九虺」(${k} 组)：对 ${newActive.name} 施加前 ${k} 种异常并吸取 ${removed} 点体力（恢复 ${gained} 点）`);
  }
  return true;
}

/**
 * Effect 2479 (`foeLowHpPriorityBlock`):
 * 检查 `foe` 是否持有 2479 光环且 `actor` 体力低于阈值（默认 30%），满足时 `actor` 所有技能先制效果失效。
 */
export function has2479FoeLowHpPriorityBlock(actor, foe) {
  if (!actor || !foe?.effects?.length || !(actor.maxHp > 0)) return false;
  for (const fx of foe.effects) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'foeLowHpPriorityBlock') continue;
    const hpPct = fx.spec.hpPct ?? 30;
    if (actor.hp * 100 < actor.maxHp * hpPct) return true;
  }
  return false;
}

// ==================== Single-File Spirit Plugin ====================

export const gelaonsi3407 = defineSpirit({
  id: GELAONSI_ID,
  slug: 'gelaonsi',
  name: '格劳恩斯',
  soulId: GELAONSI_SOUL_ID,
  coreMoveIds: [38407, 25584, 29361, 38408, 38409],
  soulTextIncludes: ['九劫之痕', '百炼之炎'],
  families: ['meta-gelaonsi-3407'],
  assumptions: [GELAONSI_2093_ASSUMPTION],

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 40,
      fn: ({ fighter, id, battle }) => isPvpBattle(battle) && gelaonsiImmuneStatus(fighter, id, battle),
    },

    [RULE_CHANNELS.PRIORITY_DELTA]: {
      priority: 20,
      fn: ({ fighter, move }) => gelaonsiFoeStatusPriorityDelta(fighter, move),
    },

    [RULE_CHANNELS.PRIORITY_BLOCK]: {
      priority: 30,
      fn: ({ fighter, foe }) => has2479FoeLowHpPriorityBlock(fighter, foe),
    },

    [RULE_CHANNELS.STATUS_REWRITE]: {
      priority: 20,
      fn: (rw) => gelaonsiRewriteIncomingStatus(rw),
    },

    // SE 2481: 任意方式击败对手后写入对方下只出战精灵待结算印记组数
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 50,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'postDeath' || !state || !fighter || fighter.hp > 0 || (koSide !== 0 && koSide !== 1)) return false;
        if (!isPvpBattle(state)) return false;
        const killer = state.fighters?.[1 - koSide] ?? null;
        if (!killer || killer.hp <= 0 || !killer.traitState?.gl2481Pending) return false;
        killer.traitState.gl2481Pending = false;
        const groups = gelaonsiGroups(killer);
        if (groups > 0) {
          const ss = ensureSideStateObj(state, koSide);
          if (ss) {
            ss.gl2481EntryGroups = groups;
            emitBattleLog(log, `${killer.name} 击败对手，记录 ${groups} 组印记将于对方下只精灵出场时结算`);
          }
        }
        return true;
      },
    },

    // 登场承接（早于 sideState 遗愿抗性/护盾，对齐实机）：下只队友继承 1 回合九劫/百炼 + 对手下只精灵结算 SE 2481 组数异常与吸血
    [RULE_CHANNELS.ON_FIGHTER_ENTER_PRE]: {
      priority: 20,
      fn: ({ state, side, fighter, log, random, damagePink, damage, heal, blocksStatus }) => {
        if (!state || !fighter || (side !== 0 && side !== 1)) return false;
        const a = gelaonsiApplyInheritedMarksOnEntry(fighter, state, side, log);
        const b = gelaonsiOnFoeSwitchIn(state, side, fighter, state.data, log, random, {
          damagePink: damagePink ?? (damage ? (tgt, amt, ch, src) => damage(tgt, amt, { channel: ch, source: src }) : null),
          damage,
          heal,
          blocksStatus,
        });
        return a || b;
      },
    },

    // 高体无雷解分支：对手使用属性技能前消耗 1 次先制 -2 且本次禁止附加异常状态
    [RULE_CHANNELS.ON_PRE_CAST_OBSERVE]: {
      priority: 20,
      fn: ({ phase, self, move, log }) => {
        if (phase !== 'preNegation') return false;
        return gelaonsiConsumeFoeStatusDebuff(self, move, log);
      },
    },
  },

  specOps: {
    // SE 1089: {0} 回合内对手使用攻击技能后随机附加 {1} 种异常
    onFoeAttackRandomStatus: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK_TRIGGER, SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx) {
        const holder = ctx?.self;
        const attacker = ctx?.target ?? ctx?.foe;
        if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0) {
          return { handled: true, triggered: false, inflicted: 0 };
        }
        const count = Math.max(1, spec.count ?? 2);
        const picked = pickRandomDistinct(RANDOM_STATUS_IDS, count, ctx.random);
        const statusCtx = safeStatusCtx({ ...ctx, self: holder, target: attacker });
        let inflicted = 0;
        for (const sid of picked) {
          if (safePutStatus(statusCtx, 'foe', sid, null)) inflicted += 1;
        }
        ctx.log?.(`${holder.name} 触发反制光环，随机对 ${attacker.name} 附加 ${count} 种异常状态（生效 ${inflicted} 种）`);
        return { handled: true, triggered: true, inflicted };
      },
    },

    // SE 2479: 对手体力低于阈值时先制效果失效
    foeLowHpPriorityBlock: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run(spec, ctx) {
        const actor = ctx?.actor ?? ctx?.target ?? ctx?.foe;
        const hpPct = spec.hpPct ?? 30;
        const blocked = Boolean(actor && actor.maxHp > 0 && actor.hp * 100 < actor.maxHp * hpPct);
        return { handled: true, blocked };
      },
    },
  },

  timings: {
    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      if (!isApprox(ctx)) syncBailianOpponentLink(self, foe, ctx?.state);
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (self.hp > foe.hp) {
        ts.glHighPrioRound = round;
        ts.glHighLeijieRound = round;
        emitBattleLog(ctx.log, `${self.name} 回合开始体力高于对手：当回合攻击技能先制 +1 且使用时令自身雷解 3 回合`);
        return true;
      }
      return false;
    },

    priority(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      // 检查对手持有的 SE 2479 敌低血先制失效
      if (has2479FoeLowHpPriorityBlock(self, foe)) {
        ctx.priorityNullified = true;
        return false;
      }
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let bonus = 0;
      if (ts.glHighPrioRound === round && isAttackSkill(ctx, skill)) {
        bonus += 1;
      }
      if ((ts.glLowAtkCharges ?? 0) > 0 && isAttackSkill(ctx, skill)) {
        bonus += 2;
      }
      if (bonus !== 0) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + bonus;
        return true;
      }
      return false;
    },

    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const skill = ctx.move ?? ctx.selectedMove ?? ctx.skill ?? null;
      if (!self || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let changed = false;

      // ① 高体用攻技时施加 3 回合雷解(32)：成功 +1 层九劫之痕(上限3)，未触发令对手焚烬(20) 3 回合
      if (ts.glHighLeijieRound === round && isAttackSkill(ctx, skill) && self.hp > 0) {
        ts.glHighLeijieRound = -1;
        const ok = inflictStatus(self, self, 32, ctx, 3);
        if (ok) {
          const next = Math.min(3, gelaonsiJiujieLayers(self) + 1);
          ts.glJiujie = next;
          emitBattleLog(ctx.log, `${self.name} 雷解触发成功，获得 1 层「九劫之痕」（当前 ${next} 层）`);
        } else if (foe && foe.hp > 0) {
          inflictStatus(foe, self, 20, ctx, 3);
          emitBattleLog(ctx.log, `${self.name} 雷解未触发，令 ${foe.name} 焚烬 3 回合`);
        }
        changed = true;
      }

      // ② 消耗低体下 2 次攻技先制 +2 充能，使用后令对手焚烬(20)
      if ((ts.glLowAtkCharges ?? 0) > 0 && isAttackSkill(ctx, skill)) {
        ts.glLowAtkCharges -= 1;
        if (foe && foe.hp > 0) {
          inflictStatus(foe, self, 20, ctx, null);
          emitBattleLog(ctx.log, `${self.name} 消耗低体攻技先制充能（剩余 ${ts.glLowAtkCharges} 次），令 ${foe.name} 焚烬`);
        }
        changed = true;
      }

      // ③ SE 2481：击败对手时将当前组数写入对手侧待结算槽位
      if (ts.gl2481Pending && isKo(ctx, foe)) {
        ts.gl2481Pending = false;
        const mySide = fighterSide(ctx.state, self);
        const foeSide = mySide >= 0 ? 1 - mySide : fighterSide(ctx.state, foe);
        const groups = gelaonsiGroups(self);
        if (groups > 0 && foeSide >= 0 && ctx.state) {
          const ss = ensureSideStateObj(ctx.state, foeSide);
          if (ss) {
            ss.gl2481EntryGroups = groups;
            emitBattleLog(ctx.log, `${self.name} 击败对手，记录 ${groups} 组印记将于对方下只精灵出场时结算`);
          }
        }
        changed = true;
      }

      return changed;
    },

    battlePhaseEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
      const ts = ensureTraitState(self);
      // 战阶末低体 (self.hp < foe.hp)：100% 麻痹(5) 3 回合；成功则烧伤(3) 3 回合；未触发 +1 层百炼之炎(上限3)
      if (foe && foe.hp > 0 && self.hp < foe.hp) {
        const paralyzed = inflictStatus(foe, self, 5, ctx, 3);
        if (paralyzed) {
          inflictStatus(foe, self, 3, ctx, 3);
          emitBattleLog(ctx.log, `${self.name} 体力低于对手：麻痹触发成功，追加令 ${foe.name} 烧伤 3 回合`);
        } else {
          const next = Math.min(3, gelaonsiBailianLayers(self) + 1);
          ts.glBailian = next;
          emitBattleLog(ctx.log, `${self.name} 麻痹未触发，获得 1 层「百炼之炎」（当前 ${next} 层）`);
        }
        return true;
      }
      return false;
    },

    turnEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      if (foe) syncBailianOpponentLink(self, foe, ctx?.state);
      const ts = ensureTraitState(self);
      const rng = typeof ctx?.random === 'function' ? ctx.random : Math.random;
      const logFn = typeof ctx?.log === 'function' ? ctx.log : () => {};
      let changed = false;

      // 2a. 任意一方处于异常状态 -> 恢复自身最大体力 1/3
      if ((self.statuses?.length ?? 0) > 0 || (foe?.statuses?.length ?? 0) > 0) {
        const gained = healSafe(ctx, self, Math.floor((self.maxHp ?? 0) / 3));
        if (gained > 0) emitBattleLog(ctx.log, `${self.name} 回合结束因场上存在异常状态，恢复 ${gained} 点体力`);
        changed = true;
      }
      // 2b. 自身无雷解且高体 -> 对手下 2 次属性技能先制 -2 且无法附加异常状态
      if (foe && foe.hp > 0 && !hasLeijie(self) && self.hp > foe.hp) {
        if (!Array.isArray(foe.effects)) foe.effects = [];
        foe.effects = foe.effects.filter((e) => !(e && e.spec?.op === 'glFoeStatusDebuff'));
        foe.effects.push({
          id: 2093,
          kind: 'turn',
          turns: null,
          hits: 2,
          shield: null,
          bind: 'foe',
          countBased: true,
          origin: 'trait',
          spec: { op: 'glFoeStatusDebuff', prioDelta: -2, left: 2 },
        });
        emitBattleLog(ctx.log, `${self.name} 无雷解且体力高于对手，令 ${foe.name} 下 2 次属性技能先制 -2 且无法附加异常状态`);
        changed = true;
      }
      // 2c. 对手无烧伤且低体 -> 自身下 2 次攻击技能先制 +2 且使用后令对手焚烬
      if (foe && foe.hp > 0 && !(foe.statuses || []).some((s) => s.id === 3) && self.hp < foe.hp) {
        ts.glLowAtkCharges = 2;
        emitBattleLog(ctx.log, `${self.name} 对手无烧伤且自身体力低于对手，自身下 2 次攻击技能先制 +2 且用后令对手焚烬`);
        changed = true;
      }

      // ③ 九劫之痕将自身弱化类异常(tab===2)转 3 回合雷解(32)；百炼之炎将对手附属类异常(tab===3)转 3 回合烧伤(3)
      if (gelaonsiHasJiujie(self) && Array.isArray(self.statuses) && self.statuses.some((s) => STATUS_DEFS[s.id]?.tab === 2)) {
        self.statuses = self.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 2);
        applyStatus(self, 32, 3, logFn, self, false, rng, { convert: true });
        emitBattleLog(ctx.log, `${self.name}「九劫之痕」将自身弱化类异常转化为 3 回合雷解`);
        changed = true;
      }
      if (foe && foe.hp > 0 && gelaonsiHasBailian(self) && Array.isArray(foe.statuses) && foe.statuses.some((s) => STATUS_DEFS[s.id]?.tab === 3)) {
        foe.statuses = foe.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 3);
        applyStatus(foe, 3, 3, logFn, self, false, rng, { convert: true });
        emitBattleLog(ctx.log, `${self.name}「百炼之炎」将 ${foe.name} 附属类异常转化为 3 回合烧伤`);
        changed = true;
      }

      // 递减继承印记回合
      if ((ts.glInheritedJiujieTurns ?? 0) > 0) ts.glInheritedJiujieTurns -= 1;
      if ((ts.glInheritedBailianTurns ?? 0) > 0) ts.glInheritedBailianTurns -= 1;

      return changed;
    },

    onSwitchOut(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      const groups = gelaonsiGroups(self);
      ts.glJiujie = groups;
      ts.glBailian = groups;
      const mySide = fighterSide(ctx.state, self);
      const foe = getFoe(ctx) ?? (mySide >= 0 ? ctx?.state?.fighters?.[1 - mySide] : null);
      if (foe && bailianFoeToHolder.get(foe)?.holder === self) {
        bailianFoeToHolder.delete(foe);
      }
      if (groups > 0 && mySide >= 0 && ctx.state) {
        const ss = ensureSideStateObj(ctx.state, mySide);
        if (ss) ss.glInheritMarks = { turns: 1 };
      }
      emitBattleLog(
        ctx.log,
        groups > 0
          ? `${self.name} 下场保留 ${groups} 组「九劫之痕 / 百炼之炎」，并赋予己方下只出场精灵 1 回合印记`
          : `${self.name} 下场时无成组印记，不赋予继承印记`,
      );
      return true;
    },
  },

  sideEffects: {
    // 1089: {0}回合内对手使用攻击技能后随机附加给对手{1}种异常状态
    1089: {
      shape: 'tn',
      label: '敌攻后随机附异常',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns, count] = a;
        h.grantTurn(c.self, 1089, turns, {
          bind: 'self',
          spec: { op: 'onFoeAttackRandomStatus', count },
        });
        c.log?.(`${c.self.name} ${turns} 回合内对手使用攻击技能后随机附加 ${count} 种异常状态`);
        return true;
      },
    },

    // 1229: 自身体力高于对手时附加自身当前体力1/{0}的百分比伤害
    1229: {
      shape: 'f',
      label: '高体附自身当前体比例粉伤',
      after(c, a) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        if (c.self.hp <= c.target.hp) return false;
        const [denom] = a;
        const amt = Math.floor(c.self.hp / Math.max(1, denom));
        if (amt <= 0) return false;
        const dealt = applyChanneledDamageSafe(c, c.target, amt, 'percent');
        c.log?.(`${c.self.name} 体力高于对手，附加 ${dealt} 点百分比伤害`);
        return true;
      },
    },

    // 2478: 自身体力低于对手时{0}%令对手{1}
    2478: {
      shape: 'cD',
      label: '低体概率异常',
      after(c, a) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        if (c.self.hp >= c.target.hp) return false;
        const [chance, stIdx] = a;
        const sid = eng(stIdx);
        if (sid != null && safeRollStatusChance(c, chance)) {
          safePutStatus(c, 'foe', sid, null);
        }
        return true;
      },
    },

    // 2479: {0}回合内若对手的体力低于{1}%则对手所有技能先制效果失效
    2479: {
      shape: 'tp',
      label: '敌低血先制失效',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns, hpPct] = a;
        h.grantTurn(c.self, 2479, turns, {
          bind: 'self',
          spec: { op: 'foeLowHpPriorityBlock', actsOn: 'foe', hpPct },
        });
        c.log?.(`${c.self.name} ${turns} 回合内若对手体力低于 ${hpPct}% 则对手所有技能先制效果失效`);
        return true;
      },
    },

    // 2480: 对手不处于异常状态时恢复自身所有技能{0}点PP值
    2480: {
      shape: 'n',
      label: '敌无异常回全技PP',
      after(c, a) {
        if (!c.self || !c.target) return false;
        if ((c.target.statuses?.length ?? 0) > 0) return false;
        const [ppGain] = a;
        if (!(ppGain > 0)) return false;
        for (const sl of c.self.moves || []) {
          if (!sl) continue;
          const cap = sl.maxPp ?? sl.MaxPP ?? 0;
          if (cap > 0) sl.pp = Math.min(cap, (sl.pp ?? 0) + ppGain);
        }
        c.log?.(`${c.target.name} 不处于异常状态，${c.self.name} 全部技能恢复 ${ppGain} 点 PP`);
        return true;
      },
    },

    // 2481: 下次击败对手时，自身每有1组永劫之痕、炼神之焱为对手下只精灵附加束缚、麻痹、焚烬中的前1种异常状态并吸取其最大体力的10%
    2481: {
      shape: '',
      label: '击败对手下只精灵按组数附异常吸血',
      after(c) {
        if (!c.self) return false;
        const ts = ensureTraitState(c.self);
        if (isKo(c, c.target)) {
          ts.gl2481Pending = false;
          const groups = gelaonsiGroups(c.self);
          const mySide = fighterSide(c.state, c.self);
          const foeSide = mySide >= 0 ? 1 - mySide : fighterSide(c.state, c.target);
          if (groups > 0 && foeSide >= 0 && c.state) {
            const ss = ensureSideStateObj(c.state, foeSide);
            ss.gl2481EntryGroups = groups;
            c.log?.(`${c.self.name} 击败对手，记录 ${groups} 组印记将于对手下只精灵出战时结算`);
          }
          return true;
        }
        ts.gl2481Pending = true;
        c.log?.(`${c.self.name} 蓄势「王·焚罡九虺」：下次击败对手时将按印记组数压制对手下只出场精灵`);
        return true;
      },
    },

    // 2483: 对手每处于{0}项异常状态附加对手最大体力{1}%的百分比伤害
    2483: {
      shape: 'np',
      label: '按敌异常数附敌最大体比例粉伤',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const [perCount, pct] = a;
        const cnt = c.target.statuses?.length ?? 0;
        const times = Math.floor(cnt / Math.max(1, perCount));
        if (times <= 0) return false;
        const amt = Math.floor(((c.target.maxHp ?? 0) * pct * times) / 100);
        if (amt <= 0) return false;
        const dealt = applyChanneledDamageSafe(c, c.target, amt, 'percent');
        c.log?.(`${c.target.name} 处于 ${cnt} 项异常状态，受到 ${dealt} 点百分比伤害`);
        return true;
      },
    },

    // 2484: 对手每处于1项异常状态先制+1
    2484: {
      shape: '',
      priority(c) {
        const cnt = c.target?.statuses?.length ?? 0;
        if (cnt <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + cnt;
        return true;
      },
    },

    // 2485: 对手同时拥有护盾、护罩时将其消除，消除成功则令对手{0}、{1}（skillEffect，红伤前）
    2485: {
      shape: 'DD',
      skillEffect(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const [st1, st2] = a;
        const hasShield = (c.target.shield ?? 0) > 0
          || (c.target.effects || []).some((e) => e && !e.delay && e.id === 49 && (e.shield ?? 0) > 0);
        const hasBarrier = (c.target.barrier ?? 0) > 0;
        if (!(hasShield && hasBarrier)) return false;
        const cleared = clearFoeShieldAndBarrier(c);
        if (!cleared) return false;
        const s1 = eng(st1);
        const s2 = eng(st2);
        if (s1 != null) safePutStatus(c, 'foe', s1, null);
        if (s2 != null) safePutStatus(c, 'foe', s2, null);
        c.log?.(`${c.self.name} 消除了 ${c.target.name} 同时持有的护盾与护罩并附加双重异常`);
        return true;
      },
    },

    // 2486: 对手每处于{0}项异常状态造成的攻击伤害额外提升{1}%
    2486: {
      shape: 'np',
      outgoing(c, a) {
        const [perCount, pct] = a;
        const cnt = c.target?.statuses?.length ?? 0;
        const times = Math.floor(cnt / Math.max(1, perCount));
        if (times <= 0) return false;
        applyOutgoingAmp(c, times * pct, { extra: true });
        return true;
      },
    },

    // 2487: 未击败对手时，平均自身九劫之痕、百炼之炎的层数
    2487: {
      shape: '',
      label: '未击败平均九劫与百炼层数',
      after(c) {
        if (!c.self || isKo(c, c.target) || !c.target || c.target.hp <= 0) return false;
        gelaonsiAverageMarks(c.self, c.log);
        return true;
      },
    },
  },
});

registerSpiritPlugin(gelaonsi3407, { replace: true });
export default gelaonsi3407;
