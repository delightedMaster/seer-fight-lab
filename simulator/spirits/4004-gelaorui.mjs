/**
 * #4004 圣光格劳瑞(觉) (effectIcon:2121) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2121`，`boss无效`）：
 *   - S1 登场叠霆与裁：获得 1(+k) 道「神圣之霆」（上限 6，6 道永固不减），然后按当前层数为对手附加
 *     等量「荣光之裁」（上限 3，下场保留）。
 *   - S2 登场 3 项监视（Gap Audit L265 修复）：对对手挂 ①下 1 攻技异常转 3 倍回合麻痹；
 *     ②下 1 属技麻痹 1 回合；③下 1 未实际使用技能的回合末下回合攻技先制 ≤ 0
 *     （优先依据 `state.roundUsedSkill` / `state._roundActed` 判定，被控无法出手亦视为未用技）。
 *   - S3 神圣之霆（Gap Audit L265 修复）：使用攻击技后（即使直接击杀对手）消耗全部 <6 道神圣之霆；
 *     对手存活时依次判对应次数麻痹（成功永久令获取数 +1，失败附 1 层荣光之裁）；6 道永固不减。
 *   - S4 荣光之裁（Gap Audit L201 修复）：破攻免（`TRY_BREAK_ATTACK_IMMUNITY`）与全局伪装无异常
 *     （`TREATS_AS_NO_STATUS`，接入 `statuses.mjs:hasAbnormalStatus`，不影响 `SE#993` 等具体异常 ID 特判）。
 *   - S5 战阶末血线与受/免麻净化：体力 >1/2 下次攻伤 +50%（通用加算），<1/2 令对手麻痹；
 *     当回合对手免疫过麻痹或自身受过麻痹则回合末解自身异常并消敌回合与强化（经 `clearFoeStatUps` 遵守防消强与反应）。
 * - 专属 SideEffects（7 项；共享 `817/1327` 及通用 `927/1154/1167/1170` 留存原批次）：
 *   - 994 (`ni`, 神驰万钧): 技能效果时点消强成功下 a[0] 次技能先制 +a[1]（经 `PRIORITY_DELTA`）
 *   - 2548 (`pp`, 王·圣鸣净界, Gap Audit L202 修复): 移至 `skillEffect`；使用面板双防 `stats.def + stats.spDef`
 *     （非 `stagedStatOf`）结算双解异常真伤与无异常吸血
 *   - 2549 (`cDp`, 神驰万钧, Gap Audit L205 修复): 后出手不再早退跳过减伤；未触发麻痹则挂当回合通用加算减伤
 *     （经 `INCOMING_ADD_REDUCE_PCT`，与晨曦 10% 加算合计 80%）
 *   - 2550 (`nt`, 辉荣不泯): 附加 a[0] 层荣光之裁，溢出时下 a[1] 回合必暴
 *   - 2551 (``, 王·圣鸣净界): §10 击败对手获 1(+k) 层神圣之霆并封对方下只精灵属性技命中效果至霆数减少
 *   - 2552 (`p`, 王·圣鸣净界, Gap Audit L202 修复): §10 `unbeatenEnd('noko')` 蓄势；下次属技按面板速度
 *     `stats.spd`（非 `stagedStatOf`）经 `channel: 'attribute'` 结算电·圣灵系伤害（接入 §15/§17/§20/§22）
 *   - 2553 (``, 王·天冕奉世, Gap Audit L203 修复): 扩充 `SPIRIT_KING_IDS` 至全 57 只正式精灵王；
 *     `unenteredBenchKings` 要求 `m.hp > 0`；首标经 `RULE_CHANNELS.GRANT_PRIMARY_MARK` 分发（零跨精灵硬编码）；
 *     下次技能无效绑至敌方阵营 `sideState[foeSide]`，对手切换不丢失。
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  getFoe,
  getRound,
  hasTraitOp,
  runRuleHooks,
  calcTypeEffectiveness,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import {
  STATUS_DEFS,
  addWeaknessLayer,
  applyStatus,
  applyStatusResult,
  clearStatuses,
  engineStatusFromClient,
  hasAbnormalStatus,
} from '../statuses.mjs';

export const GELAORUI_4004_ID = 4004;

const ELECTRIC_HOLY_TYPE_ID = 80; // 电·圣灵

/**
 * All 57 official Seer Spirit Kings (base, evolved, awakened, chaos, and dual-type fusions)
 * derived from `data/client-decoded/monsters.json` + `moves.json` (`王·`/`王•` fifth move with `SE#760`).
 */
export const SPIRIT_KING_IDS = Object.freeze(new Set([
  2739, // 艾恩斯 (火)
  2787, // 斯嘉丽 (光)
  2844, // 柯尔德 (冰)
  2880, 2881, 2882, // 马尔修斯 三型 (机械)
  2959, // 弗里德 (次元)
  2988, // 凡尔斯 (飞行)
  3022, // 王之哈莫 (龙)
  3036, // 乔特鲁德 (龙)
  3082, // 米斯蒂克 (神秘)
  3105, // 沧岚 (水)
  3142, // 王·雷伊 (电)
  3150, // 格劳瑞 (电)
  3170, // 王·卡修斯 (地面)
  3174, // 莱茵哈特 (地面)
  3190, // 王·布莱克 (暗影)
  3200, // 霍德尔 (暗影)
  3205, // 王·缪斯 (超能)
  3211, // 海瑟薇 (超能)
  3223, // 阿尔斯兰 (战斗)
  3240, // 邪灵王·摩哥斯 (邪灵)
  3242, // 王·盖亚 (战斗)
  3322, // 茉蕊儿 (草)
  3340, // 欧德奈瑞 (普通)
  3355, // 莫妮卡 (自然)
  3372, // 列奥尼达 (远古)
  3378, // 阿尔蒂克 (战斗·神秘)
  3381, 3386, 3390, 3393, // 极速/坚壁/毁灭机甲 / 马尔修斯 (机械)
  3407, // 格劳恩斯 (火·电)
  3432, // 柯尔霍德 (冰·暗影)
  3456, // 圣光斯嘉丽 (圣灵·光)
  3467, // 不灭·艾恩斯 (火)
  3516, // 混沌地王莱茵哈特 (混沌·地面)
  3524, // 乔列尼德 (水·龙)
  3529, // 幻世·海瑟薇 (超能)
  3561, // 邪灵主宰·摩哥斯 (邪灵)
  3613, // 芳馨·茉蕊儿 (草)
  3627, // 不羁·弗里德 (次元)
  3697, // 擎空·凡尔斯 (飞行)
  3711, // 圣光莫妮卡 (圣灵·自然)
  3734, // 混沌飞王凡尔斯 (混沌·飞行)
  3740, // 怒涛·沧岚 (水)
  3886, // 冰魄·柯尔德 (冰)
  3941, // 混沌暗王霍德尔 (混沌·暗影)
  3994, // 暴乱·格劳瑞 (电·暗影)
  4004, // 圣光格劳瑞 (圣灵·电)
  4125, // 洪荒·列奥尼达 (远古)
  4186, // 镇世·乔特鲁德 (龙)
  4287, // 混灵·莱茵哈特 (混沌·地面)
  4327, // 极战·阿尔斯兰 (战斗)
  4466, // 格斯塔丝 (邪灵)
  4467, // 冥契·格斯塔丝 (邪灵·暗影)
  4676, // 神觉·米斯蒂克 (神秘)
]));

const eng = (idx) => engineStatusFromClient(idx);
const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function resolveSelfSide(c) {
  if (c?.side === 0 || c?.side === 1) return c.side;
  return findSide(c?.state, c?.self);
}

function resolveFoeSide(c) {
  if (c?.side === 0) return 1;
  if (c?.side === 1) return 0;
  const selfSide = resolveSelfSide(c);
  if (selfSide === 0) return 1;
  if (selfSide === 1) return 0;
  return findSide(c?.state, c?.target);
}

function clearTurnEffectsOn(ctx, target) {
  if (!target) return { cleared: 0, blocked: false };
  if (typeof ctx?.clearRound === 'function') return ctx.clearRound(target);
  if (typeof ctx?.clearTurnEffects === 'function') return ctx.clearTurnEffects(target);
  return { cleared: 0, blocked: false };
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function rawPanelDefSum(fighter) {
  return (fighter?.stats?.def ?? 0) + (fighter?.stats?.spDef ?? 0);
}

function rawPanelSpd(fighter) {
  return fighter?.stats?.spd ?? 0;
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamage(c, target, amt, 'percent');
  const gained = c.heal ? c.heal(c.self, amt) : 0;
  c.log?.(`${c.self.name} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function inflictStatusViaSoul(ctx, source, victim, statusId, turns = null, extraOpts = {}) {
  if (!victim || victim.hp <= 0 || !STATUS_DEFS[statusId]) return false;
  const ignoreImmunity = Boolean(source?._shenhunIgnoreStatus);
  if (!ignoreImmunity && ctx?.blocksStatus?.(victim, statusId)) {
    ctx?.log?.(`${victim.name} 免疫异常，${STATUS_DEFS[statusId].name}未生效`);
    if (statusId === 5) gelaoruiRecordParalysisEvent(ctx?.state, victim, 5, false);
    return false;
  }
  const rng = ctx?.random ?? Math.random;
  let succeeded = false;
  if (statusId === 11 && turns == null) {
    succeeded = addWeaknessLayer(victim, ctx?.log ?? (() => {}), source, false, rng, { ignoreImmunity });
  } else {
    succeeded = applyStatusResult(victim, statusId, turns, ctx?.log, source, rng, { ignoreImmunity, ...extraOpts }).succeeded;
  }
  if (statusId === 5) gelaoruiRecordParalysisEvent(ctx?.state, victim, 5, succeeded);
  return succeeded;
}

// ==================== 圣光格劳瑞(觉) (4004 / effectIcon:2121) Helpers ====================

export function hasGelaoruiSoul(f) {
  return Boolean(
    f
    && f.monsterId === GELAORUI_4004_ID
    && f.soul?.id === 'effectIcon:2121'
    && f.traits?.length > 0,
  );
}

export function gelaoruiAddDivineThunder(fighter, baseN = 1, log) {
  if (!fighter || !(baseN > 0)) return fighter?.traitState?.glThunder || 0;
  const ts = ensureTraitState(fighter);
  const before = ts.glThunder || 0;
  const gain = baseN + (ts.glThunderGainBonus || 0);
  const next = Math.min(6, before + gain);
  ts.glThunder = next;
  log?.(`${fighter.name} 获得 ${gain} 道「神圣之霆」（当前 ${next}/6${next >= 6 ? '·永固' : ''}）`);
  return next;
}

export function gelaoruiAddRongguang(target, n = 1, log) {
  if (!target || !(n > 0)) {
    return { added: 0, overflowed: false, layers: target?.traitState?.glRongguang || 0 };
  }
  const ts = ensureTraitState(target);
  const before = ts.glRongguang || 0;
  const raw = before + n;
  const next = Math.min(3, raw);
  const added = next - before;
  const overflowed = raw > 3;
  ts.glRongguang = next;
  if (added > 0) {
    log?.(`${target.name} 被附加 ${added} 层「荣光之裁」（当前 ${next}/3${overflowed ? '，已溢出' : ''}）`);
  } else if (overflowed) {
    log?.(`${target.name} 的「荣光之裁」已达上限 3 层（溢出）`);
  }
  return { added, overflowed, layers: next };
}

export function gelaoruiRongguangLayers(fighter) {
  return Math.max(0, Math.min(3, fighter?.traitState?.glRongguang || 0));
}

export function gelaoruiTryBreakAttackImmunity(defender, log) {
  if (!defender?.traitState || !(defender.traitState.glRongguang > 0)) return false;
  defender.traitState.glRongguang -= 1;
  log?.(`${defender.name} 消耗 1 层「荣光之裁」（剩余 ${defender.traitState.glRongguang}/3），本次攻击免疫失效`);
  return true;
}

export function gelaoruiTreatsAsNoStatus(fighter) {
  return (fighter?.traitState?.glRongguang || 0) > 0;
}

export function gelaoruiClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  fighter.traitState.glOwnerEntryAtkConvert = false;
  fighter.traitState.glOwnerEntryStatusPara = false;
  fighter.traitState.glEntryNoSkillWatch = false;
  if ((fighter.traitState.glThunder || 0) < 6) {
    fighter.traitState.glThunder = 0;
    fighter.traitState.glLockFoeStatusHit = false;
    delete fighter.traitState.glLockFoeStatusHitTarget;
    delete fighter.traitState.glLockFoeStatusHitKoVictim;
  }
}

export function gelaoruiRecordParalysisEvent(state, target, statusId, succeeded) {
  if (statusId !== 5 || !state || (state.boss ?? 0) !== 0) return;
  const round = state.round ?? 0;
  for (const f of state.fighters || []) {
    if (!f || f.hp <= 0) continue;
    const isGl = hasGelaoruiSoul(f) || hasTraitOp(f, 'gelaoruiBattlePhaseEnd');
    if (!isGl) continue;
    if (target === f) {
      if (succeeded) ensureTraitState(f).glSelfGotParaRound = round;
    } else if (target && target !== f) {
      if (!succeeded) ensureTraitState(f).glOppImmuneParaRound = round;
    }
  }
}

export function gelaoruiOnFoeSkillTrigger(actor, move, defender, ctx) {
  if (!actor || !move || actor.hp <= 0) return false;
  if (!isPvpBattle(ctx?.state ?? ctx)) return false;
  const ats = actor.traitState;
  const dts = defender?.traitState;
  if (!ats && !dts) return false;
  const cat = Number(move.Category);

  if ((cat === 1 || cat === 2) && (ats?.glEntryAtkConvert || dts?.glOwnerEntryAtkConvert)) {
    if (ats) ats.glEntryAtkConvert = false;
    if (dts) dts.glOwnerEntryAtkConvert = false;
    const statuses = actor.statuses || [];
    if (!statuses.length) return false;
    const totalTurns = statuses.reduce((acc, s) => acc + Math.max(1, s.turns ?? 1), 0);
    if (totalTurns <= 0) return false;
    clearStatuses(actor, ctx);
    const paraTurns = totalTurns * 3;
    const applied = applyStatus(
      actor,
      5,
      paraTurns,
      ctx?.log ?? (() => {}),
      defender,
      false,
      ctx?.random ?? Math.random,
      { convert: true },
    );
    ctx?.log?.(`${actor.name} 使用攻击技能触发格劳瑞登场效果，所有异常转化为 ${paraTurns} 回合麻痹`);
    gelaoruiRecordParalysisEvent(ctx?.state, actor, 5, applied);
    return true;
  }

  if (cat === 4 && (ats?.glEntryStatusPara || dts?.glOwnerEntryStatusPara)) {
    if (ats) ats.glEntryStatusPara = false;
    if (dts) dts.glOwnerEntryStatusPara = false;
    ctx?.log?.(`${actor.name} 使用属性技能触发格劳瑞登场效果，尝试附加 1 回合麻痹`);
    inflictStatusViaSoul(ctx, defender, actor, 5, 1);
    return true;
  }

  return false;
}

export function gelaoruiBlocksFoeStatusHitEffects(actor, opponent) {
  if (!actor || !opponent?.traitState?.glLockFoeStatusHit) return false;
  const ts = opponent.traitState;
  const actorKey = actor.monsterId ?? actor.name;
  if (ts.glLockFoeStatusHitKoVictim != null && actorKey === ts.glLockFoeStatusHitKoVictim) return false;
  if (ts.glLockFoeStatusHitTarget != null) {
    return ts.glLockFoeStatusHitTarget === actorKey;
  }
  ts.glLockFoeStatusHitTarget = actorKey;
  return true;
}

export function gelaoruiFoeAtkPriCappedZero(actor, state) {
  const r = actor?.traitState?.glAtkPriCapZeroRound;
  return r != null && r === state?.round;
}

/** SE#2549 additive generic incoming attack-damage reduction percentage (Gap Audit L205). */
export function gelaorui2549AddReducePct(defender, state) {
  const ts = defender?.traitState;
  if (!ts || ts.gl2549AddCutRound == null || ts.gl2549AddCutRound !== state?.round) return 0;
  return Math.max(0, Math.min(100, ts.gl2549AddCutPct ?? 70));
}

/** SE#994 peek / consume next-skill priority bonus. */
export function peekGelaorui994PriorityBonus(fighter) {
  const rec = fighter?.traitState?.gl994PriorityBonus;
  if (!rec || !(rec.hits > 0)) return 0;
  return rec.delta || 0;
}

export function consumeGelaorui994PriorityBonus(fighter) {
  const rec = fighter?.traitState?.gl994PriorityBonus;
  if (!rec || !(rec.hits > 0)) return 0;
  const delta = rec.delta || 0;
  rec.hits -= 1;
  if (rec.hits <= 0) delete fighter.traitState.gl994PriorityBonus;
  return delta;
}

/**
 * SE#2553 consume 1-time skill nullification counter (Gap Audit L203: side-scoped so
 * opponent switching does NOT drop the nullification; falls back to `actor.traitState`).
 */
export function consumeGelaorui2553NullNextSkill(actor, opponent, state, log) {
  const side = findSide(state, actor);
  const ss = side >= 0 ? state?.sideState?.[side] : null;
  if (ss && ss.gl2553NullNextSkill > 0) {
    ss.gl2553NullNextSkill -= 1;
    if (ss.gl2553NullNextSkill <= 0) delete ss.gl2553NullNextSkill;
    log?.(`${actor?.name ?? '对手'} 受「王·天冕奉世」影响，本次技能无效`);
    return true;
  }
  if (actor?.traitState && actor.traitState.gl2553NullNextSkill > 0) {
    actor.traitState.gl2553NullNextSkill -= 1;
    if (actor.traitState.gl2553NullNextSkill <= 0) delete actor.traitState.gl2553NullNextSkill;
    log?.(`${actor.name} 受「王·天冕奉世」影响，本次技能无效`);
    return true;
  }
  return false;
}

/**
 * SE#2552 (Gap Audit L202): on next status move, consume 1 荣光之裁 to deal 电·圣灵系
 * attribute damage (`channel: 'attribute'`) using raw panel speed (`stats.spd`).
 */
export function tryTriggerGelaorui2552OnStatusMove(self, foe, move, ctx) {
  if (!self || !move || Number(move.Category) !== 4) return false;
  const pct = self.traitState?.gl2552AttrArmedPct || 0;
  if (!(pct > 0)) return false;
  self.traitState.gl2552AttrArmedPct = 0;

  if (!foe || foe.hp <= 0) return false;
  if (!((foe.traitState?.glRongguang || 0) >= 1)) return false;

  foe.traitState.glRongguang -= 1;
  const selfSpd = rawPanelSpd(self);
  const foeType = foe.type ?? foe.typeId;
  const eff = typeof ctx?.effectiveness === 'function'
    ? ctx.effectiveness(ELECTRIC_HOLY_TYPE_ID, foeType)
    : calcTypeEffectiveness(ELECTRIC_HOLY_TYPE_ID, foeType, ctx?.data ?? ctx?.state?.data);
  const rawDmg = Math.max(0, Math.floor(selfSpd * (pct / 100) * (Number.isFinite(eff) ? eff : 1)));
  let dealt = 0;
  if (rawDmg > 0) {
    if (ctx?.damage) {
      dealt = ctx.damage(foe, rawDmg, { channel: 'attribute', source: self, moveType: ELECTRIC_HOLY_TYPE_ID, move });
    } else {
      dealt = Math.min(foe.hp, rawDmg);
      foe.hp -= dealt;
    }
  }
  ctx?.log?.(`${self.name} 消耗 ${foe.name} 1 层「荣光之裁」，附加 ${dealt} 点电·圣灵系属性伤害（面板速度 ${Math.floor(selfSpd)} × ${pct}% × 克制 ${eff}）`);
  return true;
}

// ==================== Named Primitives ====================

function gelaoruiOnEntry(_node, ctx) {
  const self = ctx.self;
  const foe = getFoe(ctx);
  if (!self || isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
  const layers = gelaoruiAddDivineThunder(self, 1, ctx.log);
  const ts = ensureTraitState(self);
  ts.glOwnerEntryAtkConvert = true;
  ts.glOwnerEntryStatusPara = true;
  ts.glEntryNoSkillWatch = true;
  if (foe && foe.hp > 0) {
    if (layers > 0) gelaoruiAddRongguang(foe, layers, ctx.log);
    const fts = ensureTraitState(foe);
    fts.glEntryAtkConvert = true;
    fts.glEntryStatusPara = true;
    fts.glEntryNoSkillWatch = true;
    ctx.log?.(`${self.name} 登场对 ${foe.name} 挂载 3 项独立触发监视`);
  }
  return true;
}

function gelaoruiModifyOutgoing(_node, ctx) {
  const self = ctx.self;
  if (!self || !ctx.move || !isPvpBattle(ctx.state)) return false;
  const cat = Number(ctx.move.Category);
  if (cat !== 1 && cat !== 2) return false;
  if (!self.traitState?.glNextAtkAmp50) return false;
  if (!isApprox(ctx)) self.traitState.glNextAtkAmp50 = false;
  return applyOutgoingAmp(ctx, 50);
}

// Gap Audit L265 S3: consume `<6` layers of 神圣之霆 even if the attack already KO'd the opponent.
function gelaoruiAfterSkill(_node, ctx) {
  const self = ctx.self;
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !foe || isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
  const cat = Number(ctx.move?.Category);
  if (cat !== 1 && cat !== 2) return false;
  const ts = ensureTraitState(self);
  const n = ts.glThunder || 0;
  if (n <= 0) return false;

  if (n < 6) {
    ts.glThunder = 0;
    if (ts.glLockFoeStatusHit) {
      ts.glLockFoeStatusHit = false;
      delete ts.glLockFoeStatusHitTarget;
      delete ts.glLockFoeStatusHitKoVictim;
    }
    ctx.log?.(`${self.name} 消耗 ${n} 道「神圣之霆」，依次判定 ${n} 次麻痹`);
  } else {
    ctx.log?.(`${self.name} 持有 6 道「神圣之霆」（永固不减），依次判定 ${n} 次麻痹`);
  }

  if (foe.hp > 0) {
    for (let k = 0; k < n; k++) {
      if (foe.hp <= 0) break;
      const ok = inflictStatusViaSoul(ctx, self, foe, 5, null);
      if (ok) {
        ts.glThunderGainBonus = (ts.glThunderGainBonus || 0) + 1;
        ctx.log?.(`${self.name} 麻痹触发成功，本场获取神圣之霆数量永久 +1（当前 +${ts.glThunderGainBonus}）`);
      } else {
        gelaoruiAddRongguang(foe, 1, ctx.log);
      }
    }
  }

  return true;
}

function gelaoruiBattlePhaseEnd(_node, ctx) {
  const self = ctx.self;
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  let fired = false;

  if (self.hp > self.maxHp / 2) {
    ts.glNextAtkAmp50 = true;
    ctx.log?.(`${self.name} 战阶结束体力高于半血，下次攻击造成的伤害提升 50%`);
    fired = true;
  } else if (self.hp < self.maxHp / 2 && foe && foe.hp > 0) {
    inflictStatusViaSoul(ctx, self, foe, 5, null);
    fired = true;
  }

  if (ts.glOppImmuneParaRound === round || ts.glSelfGotParaRound === round) {
    ts.glPurifyTurnEndRound = round;
    ctx.log?.(`${self.name} 当回合存在麻痹免疫或受麻痹事件，回合末将净化自身并消回消强`);
    fired = true;
  }

  return fired;
}

function gelaoruiTurnEnd(_node, ctx) {
  const self = ctx.self;
  const foe = getFoe(ctx);
  if (!self || isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  let fired = false;

  if (ts.glPurifyTurnEndRound === round && self.hp > 0) {
    clearStatuses(self, ctx);
    if (foe && foe.hp > 0) {
      clearTurnEffectsOn(ctx, foe);
      clearFoeStatUps(ctx, foe);
    }
    ctx.log?.(`${self.name} 回合末解除自身异常状态并消除对手回合类效果与能力提升`);
    fired = true;
  }

  // Gap Audit L265 S2: check actual skill execution flag (`roundUsedSkill` / `_roundActed`)
  // instead of `_roundChoiceKinds` so controlled fighters who chose a skill without acting trigger it.
  if (foe && (foe.traitState?.glEntryNoSkillWatch || ts.glEntryNoSkillWatch)) {
    const selfSide = ctx.side != null && ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
    const foeSide = selfSide === 0 ? 1 : selfSide === 1 ? 0 : findSide(ctx.state, foe);
    let usedSkill = null;
    if (foeSide >= 0 && Array.isArray(ctx.state?.roundUsedSkill)) {
      usedSkill = Boolean(ctx.state.roundUsedSkill[foeSide]);
    } else if (foeSide >= 0 && Array.isArray(ctx.state?._roundActed)) {
      usedSkill = Boolean(ctx.state._roundActed[foeSide]);
    } else if (foeSide >= 0) {
      const choiceKind = ctx.state?._roundChoiceKinds?.[foeSide];
      if (choiceKind != null) {
        usedSkill = choiceKind === 'move' || choiceKind === 'attack' || choiceKind === 'status';
      }
    }
    if (usedSkill === false) {
      ensureTraitState(foe).glEntryNoSkillWatch = false;
      ts.glEntryNoSkillWatch = false;
      foe.traitState.glAtkPriCapZeroRound = round + 1;
      ctx.log?.(`${foe.name} 本回合未使用技能，下回合攻击技能先制无法高于 0`);
      fired = true;
    }
  }

  return fired;
}

// ==================== Spirit Plugin Definition ====================

export const gelaorui4004 = defineSpirit({
  id: GELAORUI_4004_ID,
  slug: 'gelaorui',
  name: '圣光格劳瑞',
  soulId: 'effectIcon:2121',
  compilerPriority: 200,
  coreMoveIds: [38471, 29412, 27066, 38472, 38473],
  families: ['meta-gelaorui-4004'],
  soulTextIncludes: ['神圣之霆', '荣光之裁'],
  assumptions: [
    '圣光格劳瑞进阶（2121）：登场获1道神圣之霆并按层数附荣光之裁，挂敌下次攻技异常转三倍回合麻痹、下次属技麻痹1回合、下个未用技回合末令敌下回合攻技先制≤0；战阶末体力>1/2下次攻击增伤50%，<1/2令敌麻痹，若当回合敌免疫过或自身受过麻痹则回合末解自身异常并消敌回合与强化',
  ],
  // Battle-long persistent keys (`glThunder`, `glThunderGainBonus`, `glRongguang`, `gl2553Used`,
  // `glLockFoeStatusHit*`) are intentionally NOT in `stay`!
  state: {
    stay: [
      'glNextAtkAmp50',
      'gl2552AttrArmedPct',
      'gl994PriorityBonus',
      'gl2549AddCutRound',
      'gl2549AddCutPct',
      'glSelfGotParaRound',
      'glOppImmuneParaRound',
      'glPurifyTurnEndRound',
    ],
    onLeave: (fighter) => gelaoruiClearOnLeave(fighter),
  },
  primitives: {
    gelaoruiOnEntry,
    gelaoruiModifyOutgoing,
    gelaoruiAfterSkill,
    gelaoruiBattlePhaseEnd,
    gelaoruiTurnEnd,
  },
  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gelaoruiOnEntry' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gelaoruiModifyOutgoing' }] },
    { hook: 'afterSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gelaoruiAfterSkill' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gelaoruiBattlePhaseEnd' }] },
    { hook: 'turnEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'gelaoruiTurnEnd' }] },
  ],
  rules: {
    [RULE_CHANNELS.CAP_FOE_ATK_PRIORITY_ZERO]: {
      priority: 10,
      fn: ({ fighter, state }) => gelaoruiFoeAtkPriCappedZero(fighter, state),
    },
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== GELAORUI_4004_ID) return false;
        gelaoruiAddDivineThunder(fighter, 1, log);
        return true;
      },
    },
    [RULE_CHANNELS.TRY_BREAK_ATTACK_IMMUNITY]: {
      priority: 50,
      fn: ({ target, log }) => gelaoruiTryBreakAttackImmunity(target, log),
    },
    [RULE_CHANNELS.ON_STATUS_APPLIED_OBSERVE]: {
      priority: 50,
      fn: ({ state, victim, statusId, applied }) => {
        gelaoruiRecordParalysisEvent(state, victim, statusId, applied);
        return false;
      },
    },
    [RULE_CHANNELS.DISABLES_FOE_STATUS_HIT_EFFECTS]: {
      priority: 50,
      fn: ({ actor, defender }) => gelaoruiBlocksFoeStatusHitEffects(actor, defender),
    },
    // Gap Audit L201: global disguise as having no abnormal status for generic checks.
    [RULE_CHANNELS.TREATS_AS_NO_STATUS]: {
      priority: 50,
      fn: ({ fighter }) => gelaoruiTreatsAsNoStatus(fighter),
    },
    // Gap Audit L205: additive generic incoming attack-damage reduction slot (with 晨曦 10% -> 80%).
    [RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT]: {
      priority: 50,
      fn: ({ target, state }) => gelaorui2549AddReducePct(target, state),
    },
    // SE#994 next-skill priority bonus.
    [RULE_CHANNELS.PRIORITY_DELTA]: {
      priority: 20,
      fn: ({ fighter, approx, consumeNext }) => (
        consumeNext && !approx
          ? consumeGelaorui994PriorityBonus(fighter)
          : peekGelaorui994PriorityBonus(fighter)
      ),
    },
    // SE#2553 next-skill nullification (side-scoped, Gap Audit L203).
    [RULE_CHANNELS.NEGATE_INCOMING_SKILL]: {
      priority: 20,
      fn: ({ actor, opponent, state, log }) => consumeGelaorui2553NullNextSkill(actor, opponent, state, log),
    },
    // Entry 3-watch trigger (replaces turn-phases.mjs:176).
    [RULE_CHANNELS.ON_PRE_CAST_OBSERVE]: {
      priority: 50,
      fn: ({ phase, state, self, target, move, negated, log, foeCtx }) => {
        if (phase !== 'postNegation' || negated || !target || target.hp <= 0 || !self || self.hp <= 0) {
          return false;
        }
        const ctx = typeof foeCtx === 'function'
          ? foeCtx(true)
          : { state, self: target, target: self, foe: self, move, log };
        return gelaoruiOnFoeSkillTrigger(self, move, target, ctx);
      },
    },
    // SE#2552 trigger on next status move (replaces engine.mjs:3894).
    [RULE_CHANNELS.ON_FOE_ACTION_OBSERVE]: {
      priority: 50,
      fn: ({ phase, actor, defender, move, ctx }) => {
        if (phase !== 'postAfterAttack') return false;
        if (!actor || actor.hp <= 0 || !defender || defender.hp <= 0 || Number(move?.Category) !== 4) {
          return false;
        }
        return tryTriggerGelaorui2552OnStatusMove(actor, defender, move, ctx);
      },
    },
  },
  sideEffects: {
    // 994: 消除对手能力提升状态，消除成功则自身下{0}次技能先制+{1}
    994: {
      shape: 'ni',
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const cleared = clearFoeStatUps(c, c.target).changed;
        if (!cleared) return false;
        ensureTraitState(c.self).gl994PriorityBonus = { hits: a[0], delta: a[1] };
        c.log?.(`${c.self.name} 消除 ${c.target.name} 能力提升成功，下 ${a[0]} 次技能先制 +${a[1]}`);
        return true;
      },
    },

    // 2548 (Gap Audit L202): 移至 skillEffect；使用面板双防（非 stagedStatOf）结算真伤与无异常吸血
    2548: (h) => ({
      shape: 'pp',
      hooks: ['skillEffect'],
      apply(c, a) {
        let fired = false;
        const selfRemoved = c.self?.statuses?.length ?? 0;
        const foeRemoved = c.target?.statuses?.length ?? 0;
        const foeWasAbnormal = hasAbnormalStatus(c.target, c.state);
        if (c.self) clearStatuses(c.self, c);
        if (c.target) clearStatuses(c.target, c);

        const defSum = rawPanelDefSum(c.target);
        if (selfRemoved + foeRemoved > 0 && c.target && c.target.hp > 0) {
          const tdAmt = Math.floor((defSum * a[0]) / 100);
          if (tdAmt > 0) {
            const dealt = applyChanneledDamage(c, c.target, tdAmt, 'trueDamage');
            c.log?.(`${c.self.name} 解除双方异常成功，对 ${c.target.name} 造成 ${dealt} 点真实伤害`);
            fired = true;
          }
        }

        if (c.target && c.target.hp > 0 && !foeWasAbnormal) {
          const drainAmt = Math.floor((defSum * a[1]) / 100);
          if (drainAmt > 0) {
            drainPercent(h, c, c.target, drainAmt);
            fired = true;
          }
        }

        return fired;
      },
    }),

    // 2549 (Gap Audit L205): 先出手时{0}%令对手{1}，未触发（含后出手）则当回合受到的攻击伤害减少{2}%（通用加算）
    2549: {
      shape: 'cDp',
      hooks: ['skillEffect'],
      apply(c, a) {
        let ok = false;
        if (isMovedFirst(c)) {
          const sid = eng(a[1]);
          if (sid && c.target && c.target.hp > 0 && rollStatusChance(c, a[0])) {
            ok = putStatus(c, 'foe', sid, null);
          }
          if (sid === 5 && c.target) {
            gelaoruiRecordParalysisEvent(c.state, c.target, 5, ok);
          }
        }
        if (!ok) {
          const ts = ensureTraitState(c.self);
          ts.gl2549AddCutRound = c.state?.round ?? c.round ?? 0;
          ts.gl2549AddCutPct = a[2];
          c.log?.(`${c.self.name} 异常未触发，当回合受到的攻击伤害减少 ${a[2]}%（通用加算）`);
        }
        return true;
      },
    },

    // 2550: 为对手附加{0}层荣光之裁，溢出时自身下{1}回合攻击必定打出致命一击
    2550: {
      shape: 'nt',
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const { overflowed } = gelaoruiAddRongguang(c.target, a[0], c.log);
        if (overflowed) {
          if (typeof c.grantMustCrit === 'function') {
            c.grantMustCrit(c.self, { turns: a[1], next: true });
          } else {
            c.self.mustCritTurns = Math.max(c.self.mustCritTurns || 0, a[1]);
          }
          c.log?.(`${c.self.name} 荣光之裁溢出，下 ${a[1]} 回合攻击必定打出致命一击`);
        }
        return true;
      },
    },

    // 2551: §10 击败对手时，自身获得1层神圣之霆，且直到自身的神圣之霆减少，对方下只精灵属性技能命中效果失效
    2551: (h) => ({
      shape: '',
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2551, a, 'ko');
        if (!isKo(c)) return false;
        gelaoruiAddDivineThunder(c.self, 1, c.log);
        const ts = ensureTraitState(c.self);
        ts.glLockFoeStatusHit = true;
        ts.glLockFoeStatusHitKoVictim = c.target?.monsterId ?? c.target?.name ?? null;
        ts.glLockFoeStatusHitTarget = null;
        c.log?.(`${c.self.name} 击败对手，锁定对方下只精灵属性技能命中效果失效（直至神圣之霆减少）`);
        return true;
      },
    }),

    // 2552 (Gap Audit L202): §10 未击败对手时，下次属性技能消耗对手 1 层荣光之裁并附加面板速度 {0}% 电·圣灵系属性伤害
    2552: (h) => ({
      shape: 'p',
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2552, a, 'noko');
        if (!c.target || c.target.hp <= 0) return false;
        ensureTraitState(c.self).gl2552AttrArmedPct = a[0];
        c.log?.(`${c.self.name} 未击败对手，下次属性技能将消耗对手 1 层荣光之裁并附加速度 ${a[0]}% 的电·圣灵系属性伤害`);
        return true;
      },
    }),

    // 2553 (Gap Audit L203): 王·天冕奉世（每场限1次）
    2553: {
      shape: '',
      hooks: ['skillEffect'],
      apply(c) {
        const ts = ensureTraitState(c.self);
        if (ts.gl2553Used) return false;
        ts.gl2553Used = true;

        const mySide = resolveSelfSide(c);
        const foeSide = resolveFoeSide(c);
        const team = (mySide >= 0 && Array.isArray(c.state?.teams?.[mySide]))
          ? c.state.teams[mySide]
          : [c.self];
        const unenteredBenchKings = team.filter(
          (m) => m && m !== c.self && m.hp > 0 && SPIRIT_KING_IDS.has(m.monsterId) && !m._enteredBattle && !m.enteredBattle,
        );
        const totalKings = unenteredBenchKings.length + 1;

        if (totalKings > 5) {
          c.self.hp = Math.min(c.self.hp, 1);
        } else {
          c.self.hp = 0;
        }

        // Bind null-next-skill to opponent side so switching does NOT lose it.
        if (c.state && (foeSide === 0 || foeSide === 1)) {
          const foeSs = ensureSideStateObj(c.state, foeSide);
          foeSs.gl2553NullNextSkill = (foeSs.gl2553NullNextSkill || 0) + 1;
        } else if (c.target) {
          const fts = ensureTraitState(c.target);
          fts.gl2553NullNextSkill = (fts.gl2553NullNextSkill || 0) + 1;
        }

        let healedBench = 0;
        for (const m of team) {
          if (!m || m === c.self || m.hp <= 0 || !SPIRIT_KING_IDS.has(m.monsterId)) continue;
          m.hp = m.effectiveMaxHp ?? m.maxHp;
          for (const sl of m.moves || []) {
            if (sl && sl.maxPp != null) sl.pp = sl.maxPp;
          }
          healedBench += 1;
        }

        let markedCount = 0;
        if (totalKings >= 5) {
          for (const m of team) {
            if (!m || m.hp <= 0 || !SPIRIT_KING_IDS.has(m.monsterId)) continue;
            if (runRuleHooks(RULE_CHANNELS.GRANT_PRIMARY_MARK, { fighter: m, state: c.state, log: c.log })) {
              markedCount += 1;
            }
          }
        }

        c.log?.(
          `${c.self.name} 发动「王·天冕奉世」（精灵王计数 ${totalKings}）：${totalKings > 5 ? '体力降至 1' : '消耗全部体力'}，`
          + `令对手下 1 次技能无效，恢复 ${healedBench} 只场下精灵王全部体力与 PP`
          + (totalKings >= 5 ? `，为 ${markedCount} 只精灵王赋予专属特性首标` : ''),
        );
        return true;
      },
    },
  },
});

registerSpiritPlugin(gelaorui4004, { replace: true });
