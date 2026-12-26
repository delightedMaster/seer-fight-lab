/**
 * #3739 玛洛迪斯 (effectIcon:1017) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1017`，`boss无效`）：
 *   - S1 死亡重生/封属（每场限判定 1 次；Gap Fix L347 S1-1）：
 *     接入 `RULE_CHANNELS.LETHAL_SURVIVE`，补充 `(state.boss ?? 0) === 0` 守卫；
 *     50% 概率满血（含临时上限）、满 PP 重生并经 `clearFoeStatUps`（尊重 `blocksClearStatUp`
 *     与消强光环）与 `clearRound` 消除对手强化与回合类效果；未重生则令对手 3 回合属性技无效。
 *   - S2 攻伤阈值（Gap Fix L347 S2）：
 *     仅过滤攻击技能（`[1, 2].includes(Number(move?.Category))`），属性技能绝不授予下回合必暴；
 *     伤害 > 300 造成 300 固定伤害并按实际造成量 `removed` 回血（非标称 300）；
 *     伤害 < 300（含攻击失手）令下回合攻击必定致命一击。
 *   - S3 苍茫树海（携带 `29211 浩域森罗` / `SE#2190` 登场展开 21% 临时上限与树海）：
 *     - S3-2 (Gap Fix L347 S3-2): `ON_TRUE_DAMAGE_TAKEN` 使用 `ctx.clearRound`（或尊重
 *       `BLOCKS_CLEAR_ROUND` 并联动 `SE#2355` 断回合混乱的兜底）及 `clearFoeStatUps`。
 *     - S3-3: `ON_FOE_ACTION_OBSERVE`（`failed` / `postAfterAttack`）触发玛洛迪斯威力值真伤与苍茫之森。
 *     - S3-4 (Gap Fix L347 S3-4): `ON_ROUND_LIFECYCLE` `turnEndTeam` 回合末为所有存活玛洛迪斯
 *       （含场下后台！）恢复全部技能 +2 PP 并触发灵魂指引；`postTick` 检查碎海并移除临时上限。
 * - 专属 SideEffects（2 项；共享 `1695` 留存 `meta-batch10a.mjs`）：
 *   - 1296 (逆界灵光): 2 回合内受到攻击概率进入自然庇佑（50% 回 200 / 30% 回 300 / 20% 回 400）。
 *   - 2355 (浩域森罗, Gap Fix L347 M1-5 / SYS-07): 修复后手误加 1 回合（移除 `isMovedLast ? a[0]+1 : a[0]`，
 *     严格维持 `a[0]` 回合）。
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  hasTraitOp,
  effectiveMaxHpOf,
  addStage,
  queryRuleAny,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  clearFoeStatUps,
  fastGetMoveById,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

export const MALUODISI_3739_ID = 3739;

const ROUND_COUNTER_FIELDS = ['attackImmuneTurns', 'attackDamageImmuneTurns', 'mustCritTurns'];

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

function nextStateRandom(state, rng) {
  if (typeof rng === 'function') return rng();
  if (state && typeof state.rng === 'number' && Number.isFinite(state.rng)) {
    state.rng = (state.rng + 0x6D2B79F5) >>> 0;
    let t = state.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return Math.random();
}

function hasRoundProtectFallback(fighter) {
  if (!fighter) return false;
  return (fighter.effects || []).some(
    (e) => (e.id === 821 || e.spec?.op === 'lockRound') && !e.delay && (e.turns == null || e.turns > 0),
  ) || fighter.traitState?.['guard:round']?.a === 1;
}

function isClearableRoundFallback(e) {
  return (e.kind === 'round' || e.kind === 'turn' || (e.kind === 'pending' && e.spec?.clearableRound))
    && !e.countBased
    && !e.origin
    && !e.spec?.ignoreClearFoeRound;
}

function clearRoundEffectsFallback(fighter) {
  if (!fighter) return { cleared: 0, blocked: false, removed: [] };
  if (hasRoundProtectFallback(fighter)) return { cleared: 0, blocked: true, removed: [] };
  const effects = Array.isArray(fighter.effects) ? fighter.effects : [];
  const removed = effects.filter((e) => isClearableRoundFallback(e));
  if (Array.isArray(fighter.effects)) {
    fighter.effects = effects.filter((e) => !isClearableRoundFallback(e));
  }
  let counters = 0;
  for (const field of ROUND_COUNTER_FIELDS) {
    if (fighter[field] > 0) {
      fighter[field] = 0;
      counters++;
    }
  }
  return { cleared: removed.length + counters, blocked: false, removed };
}

function makeBlocksClearStatUp(state, log, overrides = null) {
  if (typeof overrides === 'function') return overrides;
  return (victim) => queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, {
    victim,
    target: victim,
    attacker: (() => {
      const s = findSide(state, victim);
      return s >= 0 ? state?.fighters?.[1 - s] ?? null : null;
    })(),
    state,
    log,
  });
}

function buildStatusCheckContext(state, self, target, log, randomFn, baseCtx = null) {
  const ctx = {
    ...(baseCtx && typeof baseCtx === 'object' ? baseCtx : {}),
    state,
    self,
    target,
    foe: target,
    log: log ?? baseCtx?.log ?? (() => {}),
    random: randomFn ?? baseCtx?.random ?? (() => nextStateRandom(state)),
  };
  if (typeof ctx.blocksStatus !== 'function') {
    ctx.blocksStatus = (victim, statusId) => (
      queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, { fighter: victim, id: statusId, battle: state, state, log: ctx.log })
      || queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, { fighter: victim, id: statusId, battle: state, state, log: ctx.log })
    );
  }
  return ctx;
}

// ==================== SpecOp 执行器 (1296, 2355) ====================

function runZiranBiyouSpec(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  if (!self || self.hp <= 0) return false;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const chance = spec.chance ?? 100;
  if (chance < 100 && random() * 100 >= chance) return false;
  const r = random();
  const amt = r < 0.5 ? 200 : r < 0.8 ? 300 : 400;
  const safeCtx = { ...ctx, self, log, random };
  const gained = h?.skillHeal
    ? h.skillHeal(safeCtx, self, amt)
    : typeof ctx.heal === 'function'
      ? ctx.heal(self, amt)
      : (() => {
          const cap = effectiveMaxHpOf(self);
          const before = self.hp;
          self.hp = Math.min(cap, self.hp + amt);
          return self.hp - before;
        })();
  log(`${self.name} 触发「自然庇佑」，恢复 ${gained} 点体力`);
  return gained > 0;
}

function runOnFoeTurnClearedInflictSpec(spec, ctx) {
  if (!spec?.op || !ctx) return false;
  const target = ctx.target ?? ctx.foe;
  if (!target || target.hp <= 0) return false;
  const sid = engineStatusFromClient(spec.clientStatus ?? 10);
  if (!sid) return false;
  const statusTurns = spec.statusTurns ?? 3;
  const safeCtx = {
    ...ctx,
    target,
    foe: target,
    log: ctx.log ?? (() => {}),
    random: ctx.random ?? Math.random,
  };
  return putStatus(safeCtx, 'foe', sid, statusTurns);
}

/** 2355 触发入口：当 victim 的回合类效果被消除后，检查对手 holder 是否持有 onFoeTurnClearedInflict。 */
export function procMaluoTurnCleared(holder, victim, ctx) {
  if (!holder || holder.hp <= 0 || !victim || victim.hp <= 0) return false;
  let fired = false;
  for (const fx of holder.effects || []) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'onFoeTurnClearedInflict' || fx.spec?.op === 'haoYuClearConfuse') {
      if (runOnFoeTurnClearedInflictSpec(fx.spec, { ...ctx, self: holder, target: victim, foe: victim })) {
        fired = true;
      }
    }
  }
  return fired;
}

function invokeClearRoundGuarded(foe, allyActive, state, clearFn, log, baseCtx = null) {
  if (!foe) return false;
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_CLEAR_ROUND, { target: foe, foe: allyActive, state, log })) {
    return false;
  }
  if (typeof clearFn === 'function') {
    const res = clearFn(foe);
    if (typeof res === 'boolean') return res;
    return (res?.cleared ?? 0) > 0;
  }
  const res = clearRoundEffectsFallback(foe);
  if (res.cleared > 0 && allyActive?.hp > 0) {
    const clearCtx = buildStatusCheckContext(state, allyActive, foe, log, baseCtx?.random, baseCtx);
    procMaluoTurnCleared(allyActive, foe, clearCtx);
  }
  return res.cleared > 0;
}

// ==================== #3739 玛洛迪斯 (effectIcon:1017) Helpers ====================

export function isMaluodisiFighter(f) {
  return Boolean(
    f && (
      hasTraitOp(f, 'maluodisiOnEntry')
      || hasTraitOp(f, 'maluodisiAfterSkill')
      || (f.monsterId === MALUODISI_3739_ID && (f.soul?.id === 'effectIcon:1017' || f.traits?.length > 0))
    ),
  );
}

function hasTreeSeaMove(fighter, data = null) {
  const moves = fighter?.moves || [];
  for (const sl of moves) {
    if (!sl) continue;
    const mid = sl.id ?? sl.ID ?? sl.move?.ID;
    if (mid === 29211) return true;
    const se = sl.move?.SideEffect
      ?? sl.SideEffect
      ?? (data && mid != null ? fastGetMoveById(data, mid)?.SideEffect : null);
    if (Array.isArray(se) && se.includes(2190)) return true;
  }
  return false;
}

function resolveTreeSeaOwner(state, allySide, entry) {
  const team = Array.isArray(state?.teams?.[allySide]) ? state.teams[allySide] : [state?.fighters?.[allySide]];
  if (entry?.ownerId != null) {
    const byId = team.find((m) => m && m.monsterId === entry.ownerId);
    if (byId) return byId;
  }
  const bySoul = team.find((m) => m && isMaluodisiFighter(m));
  if (bySoul) return bySoul;
  if (entry?.owner) return entry.owner;
  return null;
}

/** 玛洛迪斯上回合攻击技能伤害 <300 令本回合攻击必定致命一击。 */
export function maluodisiHasNextCrit(attacker, state) {
  if (!attacker?.traitState || state?.round == null) return false;
  return attacker.traitState.maluoNextCritRound === state.round;
}

/**
 * 玛洛迪斯阵亡重生判定（PvP，boss 无效，每场限判定 1 次；Gap Fix L347 S1-1）：
 * 50% 重生（满血含临时上限、满 PP、经 clearFoeStatUps/clearRound 消除对手强化与回合类效果）；
 * 50% 未重生则给对手当前在场精灵挂 3 回合属性技能无效。
 */
export function maluodisiTryRebirth(fighter, foe, state, rng, log, clearTurnEffectsFn = null, helpers = null) {
  if (!fighter || !isPvpBattle(state) || !isMaluodisiFighter(fighter)) return false;
  const ts = ensureTraitState(fighter);
  if (ts.maluoRebirthChecked) return false;
  ts.maluoRebirthChecked = true;

  const roll = nextStateRandom(state, rng);
  if (roll < 0.5) {
    fighter.hp = effectiveMaxHpOf(fighter);
    for (const sl of fighter.moves || []) {
      if (sl && sl.maxPp != null) sl.pp = sl.maxPp;
    }
    if (foe && foe.hp > 0) {
      const clearCtx = {
        ...(helpers?.ctx && typeof helpers.ctx === 'object' ? helpers.ctx : {}),
        state,
        self: fighter,
        target: foe,
        foe,
        log,
        blocksClearStatUp: makeBlocksClearStatUp(state, log, helpers?.blocksClearStatUp),
      };
      clearFoeStatUps(clearCtx, foe);
      invokeClearRoundGuarded(foe, fighter, state, clearTurnEffectsFn, log, clearCtx);
    }
    log?.(`${fighter.name} 魂印触发重生！恢复全部体力（${fighter.hp}）与全部技能 PP，并消除 ${foe?.name ?? '对手'} 能力提升与回合类效果`);
    return true;
  }

  if (foe && foe.hp > 0) {
    if (!Array.isArray(foe.effects)) foe.effects = [];
    foe.effects = foe.effects.filter((e) => !(e.id === 1017 && e.spec?.op === 'blockStatus'));
    foe.effects.push({
      id: 1017,
      kind: 'turn',
      turns: 3,
      hits: null,
      shield: null,
      bind: 'foe',
      spec: { op: 'blockStatus', chance: 100 },
    });
    log?.(`${fighter.name} 魂印未触发重生，令 ${foe.name} 3 回合内属性技能无效`);
  }
  return false;
}

/**
 * 无尽树海（Gap Fix L347 S3-2）：己方受到真实伤害时实时消除对手回合类效果与能力提升状态。
 * 尊重 `BLOCKS_CLEAR_ROUND`、`BLOCKS_CLEAR_STAT_UP`，并联动 `SE#2355` 断回合混乱与消强光环。
 */
export function maluodisiTreeSeaOnAllyTrueDmg(state, allySide, foe, clearTurnEffectsFn, log, helpers = null) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active || !foe || foe.hp <= 0) return false;
  const allyActive = state?.fighters?.[allySide] ?? null;
  const baseCtx = helpers?.ctx ?? null;
  const clearedRound = invokeClearRoundGuarded(foe, allyActive, state, clearTurnEffectsFn, log, baseCtx);
  const clearCtx = {
    ...(baseCtx && typeof baseCtx === 'object' ? baseCtx : {}),
    state,
    self: allyActive,
    target: foe,
    foe,
    log,
    blocksClearStatUp: makeBlocksClearStatUp(state, log, helpers?.blocksClearStatUp),
  };
  const clearedUp = clearFoeStatUps(clearCtx, foe).changed;
  if (clearedRound || clearedUp) {
    log?.(`无尽树海感应己方受到真实伤害，实时消除 ${foe.name} 的回合类效果与能力提升状态`);
  }
  return clearedRound || clearedUp;
}

/**
 * 无尽树海：对手使用技能时
 * 1) 若技能威力 > 0 且玛洛迪斯存活：玛洛迪斯受到等同技能威力的真实伤害
 *    （场下受后台免伤保护且致死锁 1 血；在场实扣 > 0 联动触发树海真伤消回合消强）。
 * 2) 触发 floor(tempMaxHp / 210) 次苍茫之森（对手特防 -2、速度 -1，尊重免弱）。
 */
export function maluodisiTreeSeaOnFoeSkill(state, allySide, foeMove, foe, ctxHelpers = {}) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner) return false;

  const log = ctxHelpers?.log;
  const clearFn = ctxHelpers?.ctx?.clearRound ?? ctxHelpers?.clearTurnEffects ?? ctxHelpers?.clearRound;
  const power = Math.floor(foeMove?.Power || 0);

  if (power > 0 && owner.hp > 0) {
    const allyActive = state.fighters?.[allySide];
    const isOnField = owner === allyActive;
    if (!isOnField) {
      if (queryRuleAny(RULE_CHANNELS.BENCH_PROTECT_TEAM, { state, side: allySide, channel: 'hp', benchFighter: owner })) {
        log?.(`后台保护生效，阻止了无尽树海对场下 ${owner.name} 的真实伤害`);
      } else if (owner.hp > 1) {
        const dealt = Math.min(owner.hp - 1, power);
        owner.hp -= dealt;
        log?.(`无尽树海：对手使用威力 ${power} 的技能，场下 ${owner.name} 受到 ${dealt} 点真实伤害（剩余 ${owner.hp}）`);
      }
    } else {
      let dealt = 0;
      if (typeof ctxHelpers?.damage === 'function') {
        dealt = ctxHelpers.damage(owner, power, { channel: 'trueDamage', source: foe });
      } else {
        dealt = Math.min(owner.hp, power);
        owner.hp = Math.max(0, owner.hp - dealt);
      }
      log?.(`无尽树海：对手使用威力 ${power} 的技能，${owner.name} 受到 ${dealt} 点真实伤害`);
      if (dealt > 0 && foe && foe.hp > 0) {
        maluodisiTreeSeaOnAllyTrueDmg(state, allySide, foe, clearFn, log, {
          ctx: ctxHelpers?.ctx,
          blocksClearStatUp: ctxHelpers?.blocksClearStatUp,
        });
      }
    }
  }

  const n = Math.floor((owner.tempMaxHp || 0) / 210);
  if (n > 0 && foe && foe.hp > 0) {
    const blocked = ctxHelpers?.blocksStatDown?.(foe)
      || (typeof ctxHelpers?.canStage === 'function' && !ctxHelpers.canStage(foe, -1));
    if (blocked) {
      log?.(`${foe.name} 免疫能力下降，苍茫之森未生效`);
    } else {
      for (let i = 0; i < n; i++) {
        addStage(foe, 'spDef', -2);
        addStage(foe, 'spd', -1);
      }
      log?.(`无尽树海触发 ${n} 次「苍茫之森」，${foe.name} 特防 -${2 * n}、速度 -${n}`);
    }
  }
  return true;
}

/**
 * 无尽树海回合末结算（Gap Fix L347 S3-4）：
 * 1) 玛洛迪斯存活（无论在场还是后台！）：恢复自身全部技能 2 点 PP。
 * 2) 触发 floor(tempMaxHp / 210) 次灵魂指引：己方在场回 100~200 血、对手受 100~200 固伤。
 */
export function maluodisiTreeSeaTurnEnd(state, allySide, allyActive, foe, ctxHelpers = {}) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner) return false;

  const log = ctxHelpers?.log;
  const rng = ctxHelpers?.random ?? Math.random;

  if (owner.hp > 0) {
    for (const sl of owner.moves || []) {
      if (!sl) continue;
      const cap = sl.maxPp ?? sl.pp;
      if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 2);
    }
    log?.(`无尽树海回合末：${owner.name} 全部技能 PP 恢复 2 点`);
  }

  const n = Math.floor((owner.tempMaxHp || 0) / 210);
  for (let i = 0; i < n; i++) {
    if (allyActive && allyActive.hp > 0) {
      const healAmt = 100 + Math.floor(rng() * 101);
      let gained = 0;
      if (typeof ctxHelpers?.heal === 'function') {
        gained = ctxHelpers.heal(allyActive, healAmt);
      } else {
        const cap = effectiveMaxHpOf(allyActive);
        const before = allyActive.hp;
        allyActive.hp = Math.min(cap, allyActive.hp + healAmt);
        gained = allyActive.hp - before;
      }
      log?.(`无尽树海「灵魂指引」第 ${i + 1}/${n} 次：${allyActive.name} 恢复 ${gained} 点体力`);
    }
    if (foe && foe.hp > 0) {
      const dmgAmt = 100 + Math.floor(rng() * 101);
      let dealt = 0;
      if (typeof ctxHelpers?.damage === 'function' && typeof ctxHelpers?.applyPink === 'function') {
        const dCtx = { ...ctxHelpers, state, self: allyActive ?? owner, target: foe, foe, side: allySide };
        dealt = applyChanneledDamage(dCtx, foe, dmgAmt, 'fixed');
      } else if (typeof ctxHelpers?.damage === 'function') {
        dealt = ctxHelpers.damage(foe, dmgAmt, { channel: 'fixed', source: allyActive ?? owner });
      } else {
        dealt = Math.min(foe.hp, dmgAmt);
        foe.hp = Math.max(0, foe.hp - dealt);
      }
      log?.(`无尽树海「灵魂指引」第 ${i + 1}/${n} 次：对 ${foe.name} 造成 ${dealt} 点固定伤害`);
    }
  }
  return true;
}

/** 回合结束后检查树海维持条件：若玛洛迪斯阵亡或临时体力上限中已无体力值（hp <= maxHp），树海消失并移除 2190 临时上限。 */
export function maluodisiTreeSeaAfterTurnEnd(state, allySide, log) {
  const ts = state?.treeSea?.[allySide];
  if (!ts?.active) return false;
  const owner = resolveTreeSeaOwner(state, allySide, ts);
  if (!owner || owner.hp <= 0 || owner.hp <= owner.maxHp) {
    ts.active = false;
    state.treeSea[allySide] = null;
    if (owner) {
      const delta = owner.traitState?.maluo2190TempMaxHp ?? 0;
      if (delta > 0) {
        owner.tempMaxHp = Math.max(0, (owner.tempMaxHp || 0) - delta);
        delete owner.traitState.maluo2190TempMaxHp;
      }
      const cap = effectiveMaxHpOf(owner);
      if (owner.hp > cap) owner.hp = cap;
      log?.(`${owner.name} 临时体力上限已空，「无尽树海」消失（移除临时体力上限 ${delta}）`);
    }
    return true;
  }
  return false;
}

// ==================== 魂印原语 ====================

function maluodisiOnEntryOp(_node, ctx) {
  const self = ctx.self;
  const state = ctx.state;
  if (!self || self.hp <= 0 || !state || ctx.approx) return false;
  const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
  if (side !== 0 && side !== 1) return false;
  if (!hasTreeSeaMove(self, state.data)) return false;

  if (!state.treeSea) state.treeSea = [null, null];
  if (state.treeSea[side]?.active) return false;

  const baseMax = self.maxHp;
  const delta = Math.floor(baseMax * 0.21);
  self.tempMaxHp = (self.tempMaxHp || 0) + delta;
  ensureTraitState(self).maluo2190TempMaxHp = delta;
  self.hp = Math.min(effectiveMaxHpOf(self), self.hp + delta);
  state.treeSea[side] = { active: true, ownerId: self.monsterId };
  ctx.log?.(`${self.name} 登场展开「无尽树海」，临时体力上限 +${delta}（当前体力 ${self.hp}/${effectiveMaxHpOf(self)}）`);
  return true;
}

/**
 * 魂印攻击伤害阈值（Gap Fix L347 S2）：
 * - 仅针对攻击技能（`Category === 1 || 2`），属性技能绝不触发下回合必暴！
 * - 攻击伤害 > 300：造成 300 固定伤害并按实际吸取量 `removed` 回血（非标称 300）。
 * - 攻击伤害 < 300：下回合攻击必定致命一击。
 */
function maluodisiAfterSkillOp(_node, ctx) {
  const self = ctx.self;
  const foe = ctx.foe ?? ctx.target;
  if (!self || self.hp <= 0 || ctx.approx) return false;
  if (!ctx.move || ctx.move.item || ctx.move.switch != null) return false;
  if (![1, 2].includes(Number(ctx.move.Category))) return false;

  const dealt = ctx.dealt ?? 0;
  const round = ctx.state?.round ?? 0;

  if (dealt > 300) {
    let removed = 0;
    if (foe && foe.hp > 0) {
      removed = applyChanneledDamage(ctx, foe, 300, 'fixed');
    }
    let gained = 0;
    if (removed > 0) {
      gained = typeof ctx.heal === 'function'
        ? ctx.heal(self, removed)
        : (() => {
            const cap = effectiveMaxHpOf(self);
            const before = self.hp;
            self.hp = Math.min(cap, self.hp + removed);
            return self.hp - before;
          })();
    }
    ctx.log?.(`${self.name} 伤害高于 300，吸取 ${foe?.name ?? '对手'} ${removed} 点体力（恢复 ${gained} 点）`);
    return true;
  }

  if (dealt < 300) {
    ensureTraitState(self).maluoNextCritRound = round + 1;
    ctx.log?.(`${self.name} 伤害低于 300，下回合攻击必定致命一击`);
    return true;
  }

  return false;
}

// ==================== 单文件插件注册 ====================

export const maluodisi3739 = defineSpirit({
  id: MALUODISI_3739_ID,
  slug: 'maluodisi',
  name: '玛洛迪斯',
  soulId: 'effectIcon:1017',
  coreMoveIds: [29211, 32665, 32662, 26425, 32664],
  compilerPriority: 200,

  observe(f, _ctx, out) {
    out.reviveAvailable = f.traitState?.maluoRebirthChecked ? 0 : 1;
  },
  soulMatch: (text) => (
    typeof text === 'string'
    && (text.includes('自身死亡后50%的概率重生一次') || text.includes('苍茫树海'))
    && text.includes('300')
  ),
  families: ['meta-maluodisi-3739'],
  assumptions: [
    '玛洛迪斯（1017）：死亡后50%概率重生一次（消除对手强化与回合类效果），未重生则令对手3回合属性技无效；攻击伤害>300吸取300体力，<300则下回合必暴',
  ],

  // 注意：maluoRebirthChecked（单场一次）与 maluo2190TempMaxHp（树海存续期跨切保留）绝不能放进 stay！
  state: {
    stay: ['maluoNextCritRound'],
  },

  primitives: {
    maluodisiOnEntry: maluodisiOnEntryOp,
    maluodisiAfterSkill: maluodisiAfterSkillOp,
  },

  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'maluodisiOnEntry' }] },
    { hook: 'afterSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'maluodisiAfterSkill' }] },
  ],

  rules: {
    // S2: 上回合攻击伤害 < 300 令本回合攻击必暴
    [RULE_CHANNELS.FORCE_CRIT]: {
      priority: 40,
      fn: ({ fighter, state }) => maluodisiHasNextCrit(fighter, state),
    },

    // S2: 攻击技能未命中（dealt = 0 < 300）也触发魂印判定；属性技能已在 op 内过滤
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 100,
      fn: ({ self, state, ctx, reason }) => {
        if (reason !== 'miss' || !self || self.hp <= 0 || !isPvpBattle(state)) return false;
        if (!isMaluodisiFighter(self)) return false;
        return maluodisiAfterSkillOp(null, ctx);
      },
    },

    // S1-1 (Gap Fix L347): 死亡重生 / 3 回合封属（补 boss === 0 守卫 + clearFoeStatUps）
    [RULE_CHANNELS.LETHAL_SURVIVE]: {
      priority: 20,
      fn: ({ fighter, state, log, clearRound, random, foe, ctx }) => {
        if (!fighter || !isPvpBattle(state) || !isMaluodisiFighter(fighter)) return false;
        const koSide = findSide(state, fighter);
        const opp = foe ?? (koSide >= 0 ? state?.fighters?.[1 - koSide] : null);
        return maluodisiTryRebirth(fighter, opp, state, random, log, clearRound, { ctx });
      },
    },

    // S3-2 (Gap Fix L347): 己方受真实伤害实时双消（尊重 blocksClearRound/blocksClearStatUp 并联动 SE#2355）
    [RULE_CHANNELS.ON_TRUE_DAMAGE_TAKEN]: {
      priority: 40,
      fn: ({ fighter, state, log, clearRound, side, foe, ctx }) => {
        if (!state || !fighter || fighter.hp <= 0) return false;
        const allySide = (side === 0 || side === 1) ? side : findSide(state, fighter);
        if (allySide !== 0 && allySide !== 1) return false;
        const opp = foe ?? state.fighters?.[1 - allySide] ?? null;
        return maluodisiTreeSeaOnAllyTrueDmg(state, allySide, opp, clearRound ?? ctx?.clearRound, log, { ctx });
      },
    },

    // S3-3: 对手技能结算后（含失手）触发树海威力值真伤与苍茫之森
    [RULE_CHANNELS.ON_FOE_ACTION_OBSERVE]: {
      priority: 40,
      fn: ({ phase, state, defenderSide, move, actor, ctx, damage, log, clearRound, canStage }) => {
        if (phase !== 'failed' && phase !== 'postAfterAttack') return false;
        return maluodisiTreeSeaOnFoeSkill(state, defenderSide, move, actor, {
          damage,
          log,
          clearRound: ctx?.clearRound ?? clearRound,
          canStage,
          ctx,
        });
      },
    },

    // S3-4 (Gap Fix L347): 回合末全队（含后台）玛洛迪斯 +2 PP + 灵魂指引；postTick 碎海检查
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 40,
      fn: ({ phase, state, side, fighter, foe, heal, damage, random, log }) => {
        if (phase === 'turnEndTeam') {
          return maluodisiTreeSeaTurnEnd(state, side, fighter, foe, { heal, damage, random, log });
        }
        if (phase === 'postTick') {
          let fired = false;
          for (let s = 0; s < 2; s++) {
            if (maluodisiTreeSeaAfterTurnEnd(state, s, log)) fired = true;
          }
          return fired;
        }
        return false;
      },
    },
  },

  specOps: {
    ziranBiyou: {
      phases: [SPEC_OP_PHASES.HIT],
      run: runZiranBiyouSpec,
    },
    onFoeTurnClearedInflict: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run: runOnFoeTurnClearedInflictSpec,
    },
    haoYuClearConfuse: {
      phases: [SPEC_OP_PHASES.RUN_SPEC],
      run: runOnFoeTurnClearedInflictSpec,
    },
  },

  // 仅注册 2 项 3739 专属 SideEffects（共享 1695 留存 meta-batch10a.mjs）
  sideEffects: {
    // 1296 (逆界灵光 [2, 100]): {0}回合内受到攻击{1}%进入自然庇佑（50%回200 / 30%回300 / 20%回400）
    1296: {
      shape: 'tc',
      label: '自然庇佑',
      after(c, a, h) {
        h.grantTurn(c.self, 1296, a[0], { spec: { op: 'ziranBiyou', chance: a[1] } });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合自然庇佑触发状态（受攻击 ${a[1]}% 触发）`);
        return true;
      },
    },

    // 2355 (浩域森罗 [4, 10, 3], Gap Fix L347 M1-5 / SYS-07): {0}回合内对手回合类效果被消除后令对手{1}（混乱）{2}回合
    // 修复：移除错误的后手 +1 回合逻辑，严格持续 a[0] 回合
    2355: {
      shape: 'tSt',
      label: '断回合控场',
      after(c, a, h) {
        const turns = a[0];
        h.grantTurn(c.self, 2355, turns, {
          spec: { op: 'onFoeTurnClearedInflict', clientStatus: a[1], statusTurns: a[2] },
        });
        c.log?.(`${c.self.name} 获得 ${turns} 回合浩域森罗（消除对手回合类效果时触发异常）`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(maluodisi3739, { replace: true });
