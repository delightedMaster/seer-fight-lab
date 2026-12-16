// Meta Batch 8 soul primitives:
// 不灭战魂·盖亚 (4947 / effectIcon:2147), 无为觉者 (4661 / effectIcon:1862).
import {applyChanneledDamage, applyOutgoingAmp, clearStageSign, hasStatUp} from '../effects/ops.mjs';
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

registerStayStateKeys([
  'gaia4947:shengzhidao', 'gaia4947:dmgRed', 'gaia4947:bpeHeal', 'gaia4947:dmgRec', 'gaia4947:nextAtkPrio',
]);
import {STATUS_DEFS, applyStatusResult} from '../statuses.mjs';
import {isOffFieldTargetBlocked} from '../effects/meta-batch3b.mjs';
import {procStatUpClearedAuras} from '../effects/meta-batch1.mjs';

const FEAR_ID = 7;
export const WUWEI_FIFTH_CHAIN = Object.freeze([37460, 13739, 13740, 13741, 13742, 13743, 13744]);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) if (state.teams[s]?.includes(fighter)) return s;
  }
  return -1;
}

function hasNegativeAbnormal(f) {
  return (f?.statuses || []).some(s => STATUS_DEFS[s.id]?.tab !== 3);
}

// ==================== 不灭战魂·盖亚 (4947 / 2147) ====================

export function hasGaia4947Soul(f) {
  return Boolean(f && f.monsterId === 4947 && f.soul?.id === 'effectIcon:2147' && f.traits?.length > 0);
}

export function hasShengzhidao(f) {
  return f?.traitState?.['gaia4947:shengzhidao']?.a === 1;
}

export function buwuPoints(state, side) {
  if (!state || (side !== 0 && side !== 1)) return 0;
  return Math.max(0, Math.min(4, state.sideState?.[side]?.buwu ?? 0));
}

export function fighterHasAnyWudao(fighter, state) {
  if (!fighter) return false;
  if (fighter?.traitState?.['wudao:state'] != null) return true;
  if (hasShengzhidao(fighter)) return true;
  const s = findSide(state, fighter);
  return s >= 0 && buwuPoints(state, s) > 0;
}

export function clearFighterWudao(fighter, state, log) {
  if (!fighter) return false;
  let cleared = false;
  if (fighter.traitState?.['wudao:state'] != null) {
    delete fighter.traitState['wudao:state'];
    cleared = true;
  }
  if (fighter.traitState?.['gaia4947:shengzhidao']?.a === 1) {
    fighter.traitState['gaia4947:shengzhidao'].a = 0;
    cleared = true;
  }
  const s = findSide(state, fighter);
  if (s >= 0 && (state?.sideState?.[s]?.buwu ?? 0) > 0) {
    state.sideState[s].buwu = 0;
    cleared = true;
  }
  if (cleared) log?.(`${fighter.name} 的武道被消除`);
  return cleared;
}

/** Grant 1 point of 不武 (cap 4) to `victimSide` if opponent has an alive bench 4947 (and 2574 isn't active). */
export function grantBuwuIfBenchGaia(state, victimSide, log) {
  if (!state?.fighters || (state.boss ?? 0) !== 0) return 0;
  if (victimSide !== 0 && victimSide !== 1) return 0;
  if (state._inBuwuResolve || isOffFieldTargetBlocked(state)) return 0;
  const gaiaSide = 1 - victimSide;
  const team = Array.isArray(state.teams?.[gaiaSide]) ? state.teams[gaiaSide] : [];
  const benchGaia = team.find(m => m && m !== state.fighters[gaiaSide] && m.hp > 0 && hasGaia4947Soul(m));
  if (!benchGaia) return 0;

  if (!state.sideState) state.sideState = [{}, {}];
  const ss = state.sideState[victimSide];
  const before = ss.buwu ?? 0;
  ss.buwu = Math.min(4, before + 1);
  ss.buwuGainedRound = state.round ?? 0;
  const victim = state.fighters[victimSide];
  log?.(`场下 ${benchGaia.name} 触发魂印，令 ${victim?.name ?? '对手'} 获得 1 分「不武」（当前 ${ss.buwu}/4）`);
  return 1;
}

/** Called when `victim` successfully resists a status via <=10% resistance. */
export function gaia4947ObserveLowProbResist(state, victim, resPct, log) {
  if (!(resPct > 0 && resPct <= 10)) return 0;
  const side = findSide(state, victim);
  if (side < 0) return 0;
  return grantBuwuIfBenchGaia(state, side, log);
}

/** Called when `actorSide` executes a <=10% generic probabilistic characteristic (瞬杀/颤栗/静电/回神). */
export function gaia4947ObserveLowProbChar(state, actorSide, chance, log) {
  if (!(chance > 0 && chance <= 10)) return 0;
  return grantBuwuIfBenchGaia(state, actorSide, log);
}

/**
 * 不武 (effectDes:569)：己方获得不武的当回合结束后，消除己方在场精灵的回合类效果、能力提升状态并令其害怕。
 * Mirrors resolveChenlvTurnEnd at round end.
 */
export function resolveBuwuTurnEnd(state, ctxFactory) {
  if (!state?.fighters || (state.boss ?? 0) !== 0 || !state.sideState) return;
  for (let side = 0; side < 2; side++) {
    const ss = state.sideState[side];
    if (!ss || ss.buwuGainedRound !== (state.round ?? 0)) continue;
    ss.buwuGainedRound = -1;
    const holder = state.fighters[side];
    const foe = state.fighters[1 - side];
    if (!holder || holder.hp <= 0) continue;
    const ctx = ctxFactory(holder, foe);
    state._inBuwuResolve = true;
    try {
      ctx.log?.(`「不武」当回合结束后结算：清除 ${holder.name} 的回合类效果与能力提升并触发害怕`);
      ctx.clearRound(holder);
      const upCnt = Object.values(holder.stages || {}).filter(v => v > 0).length;
      if (upCnt > 0 && clearStageSign(holder, 'up')) {
        procStatUpClearedAuras(holder, foe, upCnt, ctx);
      }
      if (!ctx.blocksStatus?.(holder, FEAR_ID)) {
        applyStatusResult(holder, FEAR_ID, null, ctx.log, foe, ctx.random);
      }
    } finally {
      delete state._inBuwuResolve;
    }
  }
}

/**
 * 胜之道 (effectDes:570) Phase 9 BLOCK：抵挡拥有武道的对方的攻击，触发后衍化武道（4947 无衍化轨迹 → 关闭）。
 */
export function resolveGaia4947ShengzhidaoBlock(target, attacker, amount, {state, log}) {
  if ((state?.boss ?? 0) !== 0 || !(amount > 0)) return {blocked: false};
  if (!hasGaia4947Soul(target) || !hasShengzhidao(target)) return {blocked: false};
  if (!fighterHasAnyWudao(attacker, state)) return {blocked: false};
  target.traitState['gaia4947:shengzhidao'].a = 0;
  log?.(`${target.name}「胜之道」抵挡了拥有武道的 ${attacker.name} 的攻击，随后衍化武道关闭`);
  return {blocked: true};
}

export function clearGaia4947StayState(f) {
  if (!f?.traitState) return;
  delete f.traitState['gaia4947:shengzhidao'];
  delete f.traitState['gaia4947:dmgRed'];
  delete f.traitState['gaia4947:bpeHeal'];
  delete f.traitState['gaia4947:dmgRec'];
  delete f.traitState['gaia4947:nextAtkPrio'];
}

// ==================== 无为觉者 (4661 / 1862) ====================

export function isWuweiSoul(fighter, state = null) {
  return Boolean(
    fighter
    && fighter.monsterId === 4661
    && fighter.soul?.id === 'effectIcon:1862'
    && fighter.traits?.length > 0
    && (state?.boss ?? 0) === 0
  );
}

export function wuweiGualiLayers(fighter) {
  return Math.max(0, Math.min(6, fighter?.traitState?.['wuwei:guali']?.n ?? 0));
}

export function resolveWuweiFifthMove(fighter, move, data, getMoveById, state = null) {
  if (!isWuweiSoul(fighter, state) || move?.ID !== 37460 || !data) return move;
  const tier = wuweiGualiLayers(fighter);
  if (tier <= 0) return move;
  return getMoveById(data, WUWEI_FIFTH_CHAIN[tier]) || move;
}

export function onWuweiKill(state, killer, victimSide, log) {
  if (!isWuweiSoul(killer, state) || killer.hp <= 0) return false;
  const ts = ensureTs(killer);
  const prev = wuweiGualiLayers(killer);
  ts['wuwei:guali'] = {k: 'counter', a: 1, p: 0, l: 0, b: state.round ?? 0, e: 0, n: 0};
  const team = Array.isArray(state.teams?.[victimSide])
    ? state.teams[victimSide]
    : (state.fighters?.[victimSide] ? [state.fighters[victimSide]] : []);
  let vanishedCnt = 0;
  for (const m of team) {
    if (m && m.hp <= 0 && !m.vanished) {
      m.vanished = true;
      vanishedCnt++;
    }
  }
  log?.(`${killer.name} 击败对手，万相乖离重置（${prev}→0）${vanishedCnt > 0 ? `并令对方 ${vanishedCnt} 只阵亡精灵消逝` : ''}`);
  return true;
}

export function installMetaB8Primitives(PRIMITIVES) {
  // ---------- 不灭战魂·盖亚 (4947) ----------
  PRIMITIVES.gaia4947TurnStart = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe;
    const state = ctx.state;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    const ts = ensureTs(self);
    const round = state?.round ?? 0;

    if (hasNegativeAbnormal(self)) {
      ts['gaia4947:dmgRed'] = {k: 'counter', a: 1, p: 0, l: 2, b: round, e: 0, n: 50};
      ctx.log?.(`${self.name} 回合开始处于异常状态，2 回合内受到的攻击伤害减少 50%`);
    } else {
      ts['gaia4947:bpeHeal'] = {k: 'counter', a: 1, p: 0, l: 2, b: round, e: 0, n: 30};
      ctx.log?.(`${self.name} 回合开始未处于异常状态，2 回合内战阶结束时恢复 30% 最大体力`);
    }

    if (fighterHasAnyWudao(self, state) || fighterHasAnyWudao(foe, state)) {
      ts['gaia4947:shengzhidao'] = {k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: 1};
      const foeSide = findSide(state, foe);
      let reduced = false;
      if (foeSide >= 0 && (state?.sideState?.[foeSide]?.buwu ?? 0) > 0) {
        state.sideState[foeSide].buwu = Math.max(0, state.sideState[foeSide].buwu - 1);
        reduced = true;
      }
      ctx.log?.(`${self.name} 感应场上武道开启「胜之道」${reduced ? `，减少对方 1 分不武（剩余 ${state.sideState[foeSide].buwu}）` : ''}`);
    }
    return true;
  };

  PRIMITIVES.gaia4947Priority = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
    const rec = self.traitState?.['gaia4947:nextAtkPrio'];
    if (rec?.a === 1 && rec.b === (ctx.state?.round ?? 0)) {
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + (rec.n ?? 2);
      return true;
    }
    return false;
  };

  PRIMITIVES.gaia4947BeforeSkill = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe;
    if (!self || ctx.approx || ![1, 2].includes(Number(ctx.move?.Category))) return false;
    if (foe && !hasStatUp(foe)) {
      const ts = ensureTs(self);
      ts['gaia4947:nextAtkPrio'] = {k: 'counter', a: 1, p: 0, l: 1, b: (ctx.state?.round ?? 0) + 1, e: 0, n: 2};
      ctx.log?.(`${self.name} 攻击时对手无能力提升，下回合攻击技能先制 +2`);
      return true;
    }
    return false;
  };

  PRIMITIVES.gaia4947ModifyOutgoing = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
    ctx.ignoreFoeUp = true;
    const rec = self.traitState?.['gaia4947:dmgRec'];
    if (rec?.a === 1 && rec.b === (ctx.state?.round ?? 0) && rec.n < 200) {
      applyOutgoingAmp(ctx, 100, {extra: false});
      if (!ctx.approx) ctx.log?.(`${self.name} 上回合攻伤记录 ${rec.n} < 200，本回合造成的攻击伤害提升 100%`);
    }
    return true;
  };

  PRIMITIVES.gaia4947ModifyIncoming = (_node, ctx) => {
    const self = ctx.self;
    if (!self) return false;
    if ((self.traitState?.['gaia4947:dmgRed']?.l ?? 0) > 0) {
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
      if (!ctx.approx) ctx.log?.(`${self.name} 魂印异常减伤生效，受到的攻击伤害减少 50%`);
      return true;
    }
    return false;
  };

  PRIMITIVES.gaia4947AfterAttack = (_node, ctx) => {
    const self = ctx.self;
    const target = ctx.target;
    if (!self || !target || target.hp <= 0 || ctx.approx) return false;
    if (![1, 2].includes(Number(ctx.move?.Category))) return false;
    const rec = self.traitState?.['gaia4947:dmgRec'];
    if (rec?.a === 1 && rec.b === (ctx.state?.round ?? 0)) {
      const pink = Math.floor(rec.n * 0.5);
      if (pink > 0) {
        const d = applyChanneledDamage(ctx, target, pink, 'percent');
        ctx.log?.(`${self.name} 魂印附加上回合攻伤记录 50% 的百分比伤害（${d} 点）`);
        return d > 0;
      }
    }
    return false;
  };

  PRIMITIVES.gaia4947BattlePhaseEnd = (_node, ctx) => {
    const self = ctx.self;
    const state = ctx.state;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    const ts = ensureTs(self);
    let fired = false;
    if ((ts['gaia4947:bpeHeal']?.l ?? 0) > 0) {
      const amt = Math.floor(self.maxHp * 0.3);
      const gained = ctx.heal(self, amt);
      if (gained > 0) ctx.log?.(`${self.name} 战阶结束魂印恢复 ${gained} 点体力`);
      fired = true;
    }
    if (state?._roundAtkUsed === state?.round) {
      const total = Math.max(0, state._roundAtkDmg ?? 0);
      ts['gaia4947:dmgRec'] = {k: 'counter', a: 1, p: 0, l: 1, b: (state.round ?? 0) + 1, e: 0, n: total};
      ctx.log?.(`${self.name} 战阶结束记录当回合双方攻击伤害 ${total} 点`);
      fired = true;
    }
    return fired;
  };

  PRIMITIVES.gaia4947TurnEnd = (_node, ctx) => {
    const ts = ctx.self?.traitState;
    if (!ts || ctx.approx) return false;
    const round = ctx.state?.round ?? 0;
    for (const k of ['gaia4947:dmgRed', 'gaia4947:bpeHeal']) {
      if (ts[k]?.l > 0) {
        ts[k].l -= 1;
        if (ts[k].l <= 0) delete ts[k];
      }
    }
    for (const k of ['gaia4947:dmgRec', 'gaia4947:nextAtkPrio']) {
      if (ts[k] && ts[k].b <= round) delete ts[k];
    }
    return true;
  };

  // ---------- 无为觉者 (4661) ----------
  PRIMITIVES.wuweiBattleStart = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx) return false;
    const ts = ensureTs(self);
    if (ts['wuwei:statSplit']?.a === 1) return false;
    const st = self.stats || {};
    const sum = (self.maxHp ?? 0) + (st.atk ?? 0) + (st.def ?? 0) + (st.spAtk ?? 0) + (st.spDef ?? 0) + (st.spd ?? 0);
    const half = Math.max(1, Math.floor(sum / 2));
    self.maxHp = half;
    self.hp = half;
    self.stats = {atk: half, def: half, spAtk: half, spDef: half, spd: half};
    ts['wuwei:statSplit'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: half};
    ctx.log?.(`${self.name} 魂印发动：所有能力值变为总和的一半（全能力 ${half}）`);
    return true;
  };

  PRIMITIVES.wuweiBeforeSkill = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    const ppBefore = ctx.ppBefore ?? ctx.slot?.pp ?? 0;
    if (ppBefore > 0) {
      const hadNeg = hasNegativeAbnormal(self);
      if (hadNeg) {
        self.statuses = (self.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab === 3);
      }
      const existing = (self.effects || []).find(e => !e.delay && e.spec?.op === 'immuneStatusCharges');
      if (existing) existing.spec.left = Math.max(existing.spec.left ?? 0, 1);
      else {
        self.effects.push({
          id: 1862, kind: 'turn', turns: null, hits: null, shield: null,
          bind: 'self', countBased: true, origin: 'soul',
          spec: {op: 'immuneStatusCharges', left: 1},
        });
      }
      ctx.log?.(`${self.name} 使用非 0 PP 技能，${hadNeg ? '解除异常状态并' : ''}免疫下次受到的异常状态`);
      return true;
    }
    return false;
  };

  PRIMITIVES.wuweiAfterSkill = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    // 若本次 0 PP 技能已击败对手，击败后重置万相乖离（§10 晚于使用后），不得再叠回 1 层
    if (ctx.target && ctx.target.hp <= 0) return false;
    const ppBefore = ctx.ppBefore ?? 0;
    if (ppBefore === 0) {
      const ts = ensureTs(self);
      const cur = wuweiGualiLayers(self);
      const next = Math.min(6, cur + 1);
      ts['wuwei:guali'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: next};
      ctx.log?.(`${self.name} 使用 0 PP 技能，触发「万相乖离」（当前 ${next}/6 层）`);
      return true;
    }
    return false;
  };

  PRIMITIVES.wuweiBattlePhaseEnd = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe;
    const state = ctx.state;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    const round = state?.round ?? 0;
    // 仅当回合自身未使用技能时触发「无为」
    if (self._usedSkillRound === round) return false;

    const moveById = state?.data?.moves ? new Map(state.data.moves.map(m => [m.ID, m])) : null;
    const fallbackWuwei = new Map([[37458, 3], [28780, 4], [28781, 5], [37459, 6]]);
    let any = false;

    for (const sl of self.moves || []) {
      if (!sl || !(sl.pp > 0)) continue;
      let wuweiKind = null;
      const mv = moveById?.get(sl.id);
      if (mv?.SideEffect?.includes(2190)) {
        const idx = mv.SideEffect.indexOf(2190);
        // 2190 is always the last effect on 37458/28780/28781/37459
        wuweiKind = idx === mv.SideEffect.length - 1 ? mv.SideEffectArg?.at(-1) : fallbackWuwei.get(sl.id);
      } else {
        wuweiKind = fallbackWuwei.get(sl.id) ?? null;
      }
      if (!wuweiKind) continue;

      if (wuweiKind === 3 && hasNegativeAbnormal(self)) {
        sl.pp = 0;
        if (foe && foe.hp > 0) {
          foe.effects.push({
            id: 2190, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null,
            bind: 'target', origin: 'soul', spec: {op: 'switchBlock'},
          });
          ctx.log?.(`${self.name} 触发「无为·孑身诫」（耗尽 PP），令 ${foe.name} 下回合无法主动切换精灵`);
        }
        any = true;
      } else if (wuweiKind === 4 && foe && foe.hp > 0 && foe._usedSkillRound !== round) {
        sl.pp = 0;
        for (const fsl of foe.moves || []) {
          if (fsl.pp > 0) fsl.pp = Math.max(0, fsl.pp - 2);
        }
        ctx.log?.(`${self.name} 触发「无为·十玄释」（耗尽 PP），令 ${foe.name} 所有技能 PP 减少 2 点`);
        any = true;
      } else if (wuweiKind === 5 && foe && foe.hp > 0 && hasStatUp(foe)) {
        sl.pp = 0;
        ctx.clearRound(foe);
        ctx.log?.(`${self.name} 触发「无为·百法拜」（耗尽 PP），消除 ${foe.name} 的回合类效果`);
        any = true;
      } else if (wuweiKind === 6 && self.hp < self.maxHp && foe && foe.hp > 0) {
        sl.pp = 0;
        foe.effects.push({
          id: 2190, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null,
          bind: 'target', origin: 'soul', spec: {op: 'priority', a: -2},
        });
        ctx.log?.(`${self.name} 触发「无为·千秋虔」（耗尽 PP），令 ${foe.name} 下回合先制 -2`);
        any = true;
      }
    }
    return any;
  };
}

registerRule(RULE_CHANNELS.ON_POST_TURN_END, 'b8:buwuTurnEnd',
  ({ state, makeCtx }) => resolveBuwuTurnEnd(state, makeCtx) > 0, { priority: 20 });
registerRule(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, 'b8:gaia4947ShengzhidaoBlock',
  ({ target, attacker, amount, state, log }) =>
    Boolean(resolveGaia4947ShengzhidaoBlock(target, attacker, amount, { state, log }).blocked), { priority: 20 });
