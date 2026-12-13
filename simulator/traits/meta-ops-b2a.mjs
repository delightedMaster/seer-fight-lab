// Meta Top 20 Batch 2A soul primitives: 灭战神决·盖亚 (1967), 混元天尊 (1061), 武心婵 (1724).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {registerOnLeaveHandler} from './spirit-helpers.mjs';
import {applyChanneledDamage, applyOutgoingAmp, clearMoveSlotsPp, clearStageSign, addStage, STAT_KEYS, isBenchProtected} from '../effects/ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {getWudao, evolveWudao, isXinAlive, isXinDead, getScales, grantTriScales} from '../effects/meta-batch2a.mjs';
import {resolveGaia4947ShengzhidaoBlock} from './meta-ops-b8.mjs';

export {isBenchProtected};

/** 英雄圣殿成员 (effectDes 190): 含圣光灵王、圣光灵皇、圣光灵神、重生之翼、瀚宇星皇、天启帝君、混元天尊、帝皇之钺、帝皇之御、天启星魂、凌波清芙、缥缈幽芙、空洄星徒、星辰万象·天启星魂 */
export const HERO_TEMPLE_IDS = new Set([
  2607, 2873, 3311, 2987, 3291, 3550, 3788, 3404, 3512, 3661, 3888, 4069, 4682, 4677,
]);
const HERO_TEMPLE_NAMES = new Set([
  '圣光灵王', '圣光灵皇', '圣光灵神', '重生之翼', '瀚宇星皇', '天启帝君',
  '混元天尊', '帝皇之钺', '帝皇之御', '天启星魂', '凌波清芙', '缥缈幽芙',
  '空洄星徒', '星辰万象·天启星魂',
]);

export function isHeroTempleMember(fighter) {
  if (!fighter) return false;
  return HERO_TEMPLE_IDS.has(fighter.monsterId) || HERO_TEMPLE_NAMES.has(fighter.name);
}

/** 混元天尊 (effectDes 403 辛阵亡 / 75 辛之印记): 固定伤害与百分比伤害抗性始终视为 100%（穿透免疫但不穿透抗性时仍生效）。 */
export function hasHunyuanFullPinkResist(fighter, state, side) {
  if (!fighter || (state?.boss ?? 0) !== 0) return false;
  const xinRec = fighter.traitState?.['xin:hp'];
  if (isXinDead(fighter) && (xinRec?.deathRound == null || xinRec.deathRound < (state?.round ?? Infinity))) return true;
  return side >= 0 && (state?.sideState?.[side]?.xinMarkTurns ?? 0) > 0;
}

function hasAnyBenchGuardCandidate(state) {
  if (!Array.isArray(state?.teams)) return false;
  for (let s = 0; s < 2; s++) {
    for (const m of state.teams[s] || []) {
      if (!m) continue;
      if (m.monsterId === 4500 && (m.traits?.length > 0 || m.soul?.id === 'effectIcon:1724')) return true;
      if (m.monsterId === 3711 || (m.traitState?.['counter:ningjie']?.n ?? 0) > 0) return true;
    }
  }
  return false;
}

/** Snapshot bench HP (all team battles, for SE 2532 offFieldDmgTaken) & move PP (when bench guard candidates exist). */
export function snapshotBenchResources(state) {
  if (!Array.isArray(state?.teams)) return null;
  const hasBench = (state.teams[0]?.length ?? 0) > 1 || (state.teams[1]?.length ?? 0) > 1;
  if (!hasBench) return null;
  const trackPp = hasAnyBenchGuardCandidate(state);
  const sides = [[], []];
  for (let s = 0; s < 2; s++) {
    const act = state.active?.[s];
    const team = state.teams[s] || [];
    for (let k = 0; k < team.length; k++) {
      if (k === act) continue;
      const m = team[k];
      sides[s].push({
        slot: k,
        fighter: m,
        hp: m.hp,
        pps: trackPp ? (m.moves || []).map(sl => sl.pp) : null,
      });
    }
  }
  return {sides, trackPp};
}

/** Restore any decreased HP or PP on protected bench slots, accumulate actual off-field HP loss into sideState[s].offFieldDmgTaken (SE 2532), and return a refreshed snapshot. */
export function syncBenchGuard(state, snap, log) {
  if (snap && Array.isArray(state?.teams)) {
    for (let s = 0; s < 2; s++) {
      const protectedSide = snap.trackPp && isBenchProtected(state, s);
      const curAct = state.active?.[s];
      let sideOffDmg = 0;
      for (const entry of snap.sides[s]) {
        if (entry.slot === curAct) continue;
        const m = entry.fighter;
        let hpBlocked = false;
        let ppBlocked = false;
        if (m.hp < entry.hp) {
          if (protectedSide) {
            m.hp = entry.hp;
            hpBlocked = true;
          } else {
            sideOffDmg += entry.hp - m.hp;
          }
        }
        if (protectedSide && entry.pps) {
          for (let j = 0; j < entry.pps.length; j++) {
            if (m.moves?.[j] && m.moves[j].pp < entry.pps[j]) {
              m.moves[j].pp = entry.pps[j];
              ppBlocked = true;
            }
          }
        }
        if (hpBlocked || ppBlocked) {
          const what = hpBlocked && ppBlocked ? '体力与 PP' : (hpBlocked ? '体力' : 'PP');
          log?.(`场下保护生效，阻止了 ${m.name} 场下${what}减少`);
        }
      }
      if (sideOffDmg > 0) {
        if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
        if (!state.sideState[s] || typeof state.sideState[s] !== 'object') state.sideState[s] = {};
        state.sideState[s].offFieldDmgTaken = (state.sideState[s].offFieldDmgTaken ?? 0) + sideOffDmg;
      }
    }
  }
  return snapshotBenchResources(state);
}

/** 武心婵 (effectDes 215): 离场清除白色龙鳞时，正确触发消除对手回合类效果、能力提升及护盾护罩。 */
export function clearWuxinWhiteScaleOnSwitchOut(f, foe, {clearRound, clearShieldBarrier, log} = {}) {
  const sc = f?.traitState?.['wuxin:scales'];
  if (!sc) return false;
  const hadWhite = Boolean(sc.n & 8) && (sc.l ?? 0) > 0;
  sc.n &= ~8;
  sc.l = 0;
  if (!hadWhite) return false;
  log?.(`${f.name} 离场，白色龙鳞消失，消除对手回合类效果、能力提升与护盾护罩`);
  if (foe && foe.hp > 0) {
    clearRound?.(foe);
    clearStageSign(foe, 'up');
    clearShieldBarrier?.(foe);
  }
  return true;
}

/**
 * 灭战神决·盖亚 (1967 / effectDes 446-449, 555): 规范挡伤时点 (Phase 9 BLOCK) 结算武道挡伤与逆转轨迹弹伤。
 * - 正转：抵挡本次攻击伤害（归零），累计正转抵挡伤害供 2292 战·日月逆行反馈，并正序衍化（血→邪→天→血）。
 * - 逆转：抵挡行为改为以 100% 百分比伤害反弹当次攻击伤害（实机仍保留条件挡伤，不累计正转存伤），并逆序衍化（血→天→邪→血）。
 */
export function resolveGaiaWudaoBlock(target, attacker, amount, {state, crit = false, canReflect = true, log, ctx}) {
  if ((state?.boss ?? 0) !== 0 || !(amount > 0)) return {blocked: false};
  if (target?.monsterId === 4947) return resolveGaia4947ShengzhidaoBlock(target, attacker, amount, {state, log});
  if (!target?.traits?.length || target.monsterId !== 4766) return {blocked: false};
  const wd = getWudao(target);
  if (!wd) return {blocked: false};
  const st = ensureTs(target);
  const totalRounds = st['wudao:totalRounds']?.n ?? target.turnsOnField ?? 1;
  const shouldBlock =
    (wd.path === 0 && totalRounds <= 10) ||
    (wd.path === 1 && (attacker?.turnsOnField ?? 1) > 2) ||
    (wd.path === 2 && !crit);
  if (!shouldBlock) return {blocked: false};

  const dmgAmt = Math.floor(amount);
  if (wd.reversed) {
    // 逆转轨迹：挡伤并反弹当次攻击伤害 100% 的百分比伤害（不计入正转抵挡存伤）
    if (canReflect && attacker && attacker.hp > 0 && ctx) {
      const ref = applyChanneledDamage(ctx, attacker, dmgAmt, 'percent', {reflected: true});
      log?.(`${target.name} 武道逆转轨迹触发，抵挡并反弹 ${ref} 点百分比伤害`);
    } else {
      log?.(`${target.name} 武道逆转轨迹触发，抵挡本次 ${dmgAmt} 点攻击伤害`);
    }
  } else {
    st['wudao:state'].l = (st['wudao:state'].l ?? 0) + dmgAmt;
    log?.(`${target.name} 武道抵挡本次 ${dmgAmt} 点攻击伤害`);
  }
  evolveWudao(target, ctx || {log});
  return {blocked: true};
}

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export const META_B2A_PASSIVE_OPS = new Set([
  'wuxinDragonStabPassive',
]);

const eng = idx => engineStatusFromClient(idx);
const CTRL_RANDOM_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

/** Check if Wu Xinchan's Yellow/White scale or Hunyuan's Xin-dead immunity blocks status or statDown. */
export function metaBatch2ABlocks(holder, kind, ctxLog) {
  if (!holder?.traitState) return false;
  if (kind === 'statDown') {
    if (isXinDead(holder)) return true;
    const sc = getScales(holder);
    if (sc.blue || sc.white) {
      if (sc.white) {
        const wm = ensureTs(holder)['wuxin:whiteProcs'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        wm.n |= 16; // bit 4 = statDown blocked
        ensureTs(holder)['wuxin:whiteProcs'] = wm;
      } else if (sc.blue && holder.hp > 0) {
        holder.traitState['wuxin:scales'].n &= ~4;
        holder.traitState['wuxin:bluePop'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        ctxLog?.(`${holder.name} 蓝色龙鳞触发免疫能力下降并消失`);
      }
      return true;
    }
  }
  if (kind === 'status') {
    const sc = getScales(holder);
    if (sc.yellow || sc.white) {
      if (sc.white) {
        const wm = ensureTs(holder)['wuxin:whiteProcs'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        wm.n |= 8; // bit 3 = status blocked
        ensureTs(holder)['wuxin:whiteProcs'] = wm;
      } else if (sc.yellow && holder.hp > 0) {
        holder.traitState['wuxin:scales'].n &= ~2;
        holder.traitState['wuxin:yellowPop'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        ctxLog?.(`${holder.name} 黄色龙鳞触发免疫异常状态并消失`);
      }
      return true;
    }
  }
  return false;
}

export function installMetaB2APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    wuxinDragonStabPassive() { return false; },

    // =================== 灭战神决·盖亚 (1967) ===================
    gaia1967Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      // 每次登场均重新开启武道并初始化为血之道（正转），累计在场回合数 wudao:totalRounds 跨登场保留
      st['wudao:state'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      ctx.log(`${ctx.self.name} 开启武道，初始为「血之道」`);
      return true;
    },

    gaia1967TurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const rec = st['wudao:totalRounds'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      rec.n += 1;
      st['wudao:totalRounds'] = rec;
      return true;
    },

    gaia1967Outgoing(_node, ctx) {
      const wd = getWudao(ctx.self);
      const pct = wd && wd.path === 2 ? 100 : 50; // 天之道翻倍至 +100%（常规增伤）
      applyOutgoingAmp(ctx, pct, {extra: false});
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

    // =================== 混元天尊 (1061) ===================
    hunyuanEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['xin:summoned']) {
        st['xin:summoned'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        st['xin:hp'] = {k: 'counter', a: 1, p: ctx.self.maxHp, l: 0, b: 0, e: 0, n: ctx.self.maxHp};
        ctx.log(`${ctx.self.name} 首次出战，召唤「辛」（体力 ${ctx.self.maxHp}）`);
        // 首发首次出战（round === 0）：令对手当回合无法主动切换且 50% 驱逐对手
        if ((ctx.state?.round ?? 0) === 0 && ctx.foe) {
          ctx.foe.effects.push({
            id: 1061, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target',
            spec: {op: 'switchBlock'},
          });
          ctx.log(`${ctx.self.name} 首发封锁 ${ctx.foe.name} 当回合主动切换`);
          if (ctx.random() * 100 < 50 && ctx.state?.teams) {
            const foeSide = ctx.state.fighters.indexOf(ctx.foe);
            if (foeSide >= 0) ctx.forceExpel?.(foeSide);
          }
        }
      }
      return true;
    },

    hunyuanTurnStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const pendExpel = st['xin:pendingExpel'];
      if (pendExpel?.a === 1 && (pendExpel.b == null || pendExpel.b <= round)) {
        delete st['xin:pendingExpel'];
        const foeSide = ctx.state?.fighters?.indexOf(ctx.foe);
        if (ctx.self.hp > 0 && ctx.foe?.hp > 0 && foeSide >= 0 && ctx.state?.teams) {
          ctx.log(`${ctx.self.name} 荒神融合触发，驱逐对手 ${ctx.foe.name}`);
          ctx.forceExpel?.(foeSide);
        }
      }
      if (!isXinAlive(ctx.self)) return false;
      // 异常状态 -> 对手随机1技能PP归0
      if ((ctx.self.statuses?.length ?? 0) > 0 && ctx.foe?.moves?.length) {
        const avail = ctx.foe.moves.filter(m => m.pp > 0);
        if (avail.length) {
          const pick = avail[Math.floor(ctx.random() * avail.length)];
          clearMoveSlotsPp(ctx.foe, [pick], ctx);
          ctx.log(`${ctx.self.name} 辛触发：因自身异常令对手 1 个技能 PP 归零`);
        }
      }
      // 能力下降 -> 标记当回合结束附加对手最大体力 1/4 百分比伤害
      const hasDown = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) < 0);
      if (hasDown) {
        st['xin:downEndPink'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    hunyuanOutgoing(_node, ctx) {
      if (!isXinAlive(ctx.self)) return false;
      const rec = ctx.self.traitState['xin:hp'];
      const maxXin = Math.max(1, rec.p ?? ctx.self.maxHp);
      const lostRatio = Math.max(0, (maxXin - rec.n) / maxXin);
      const steps = Math.floor(lostRatio / 0.2);
      if (steps > 0) {
        ctx.outgoingMul *= (100 + steps * 10) / 100;
        return true;
      }
      return false;
    },

    hunyuanShareDamage(_node, ctx) {
      if (ctx.approx) return false;
      const round = ctx.state?.round ?? 0;
      const rec = ctx.self.traitState?.['xin:hp'];
      const sameDeathRound = rec && rec.n <= 0 && rec.deathRound != null && rec.deathRound === round;
      // 荒神融合：辛死亡后自当回合结束后起免疫固定伤害与百分比伤害（若对手穿透免疫则由 engine 100% 固/粉伤抗性兜底）
      if (isXinDead(ctx.self) && !sameDeathRound && ['fixed', 'percent'].includes(ctx.channel)) {
        if (ctx.ignoreImmunity) return false;
        ctx.incomingMul = 0;
        ctx.log(`${ctx.self.name} 荒神融合免疫固定与百分比伤害`);
        return true;
      }
      // 辛死亡当回合内仍保持 60% 承伤减免直至回合结束（回合开始时才解除承伤）
      if (sameDeathRound) {
        const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
        if (!(amount > 0)) return false;
        if (ctx.channel && !['attack', 'fixed', 'percent', null].includes(ctx.channel)) return false;
        ctx.incomingMul *= 0.4;
        return true;
      }
      if (!isXinAlive(ctx.self)) return false;
      const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
      if (!(amount > 0)) return false;
      if (ctx.channel && !['attack', 'fixed', 'percent', null].includes(ctx.channel)) return false;
      const shared = Math.min(rec.n, Math.floor(amount * 0.6));
      if (shared <= 0) return false;
      rec.n -= shared;
      ctx.incomingMul *= Math.max(0, (amount - shared) / amount);
      ctx.log(`「辛」替 ${ctx.self.name} 承受 ${shared} 点伤害（辛剩余体力 ${rec.n}）`);
      if (rec.n <= 0) {
        rec.deathRound = round;
        const st = ensureTs(ctx.self);
        st['xin:pendingExpel'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
        ctx.log(`「辛」阵亡！${ctx.self.name} 触发荒神融合（当回合结束后起免疫固/粉伤与能力下降且固/粉伤抗性视为 100%，下回合 100% 驱逐对手）`);
      }
      return true;
    },

    hunyuanDodge(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        const base = Math.min(60, dead * 6);
        const bonus = isHeroTempleMember(ctx.foe) ? base * 2 : base;
        ctx.dodgePct = Math.min(100, (ctx.dodgePct ?? 0) + bonus);
        return true;
      }
      return false;
    },

    hunyuanTurnEnd(_node, ctx) {
      if (ctx.approx) return false;
      const mark = ctx.self.traitState?.['xin:downEndPink'];
      if (mark?.a === 1 && mark.b === (ctx.state?.round ?? 0) && ctx.foe?.hp > 0) {
        mark.a = 0;
        const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / 4), 'percent');
        ctx.log(`${ctx.self.name} 辛触发：回合结束附加对手最大体力 1/4（${dealt} 点）百分比伤害`);
        return true;
      }
      return false;
    },

    hunyuanOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureTs(ctx.self);
      if (st['xin:hp']) st['xin:hp'].n = 0;
      if (st['once:xinMark']?.a === 1) return false;
      st['once:xinMark'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      const side = ctx.state?.fighters?.indexOf(ctx.self);
      if (side >= 0) {
        ensureSideState(ctx.state, side).xinMarkTurns = 3;
        ctx.log(`${ctx.self.name} 被击败，为己方加持 3 回合「辛之印记」（免控/免固粉/免弱/必暴）`);
      }
      return true;
    },

    // =================== 武心婵 (1724) ===================
    wuxinEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      st['passive:dragonStab'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      if (!st['wuxin:inited']) {
        st['wuxin:inited'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        st['wuxin:fifthLocked'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        grantTriScales(ctx.self, ctx.log);
      }
      return true;
    },

    wuxinDamageBlock(_node, ctx) {
      if (ctx.approx) return false;
      const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
      if (!(amount > 0)) return false;
      if (ctx.channel === 'trueDamage') return false;
      const sc = getScales(ctx.self);
      if (!sc.red && !sc.white) return false;
      ctx.incomingMul = 0;
      if (sc.white) {
        const wm = ensureTs(ctx.self)['wuxin:whiteProcs'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        if (ctx.channel === 'fixed') wm.n |= 2;
        else if (ctx.channel === 'percent') wm.n |= 4;
        else wm.n |= 1;
        ensureTs(ctx.self)['wuxin:whiteProcs'] = wm;
        ctx.log(`${ctx.self.name} 白色龙鳞免疫本次伤害`);
      } else if (sc.red) {
        ensureTs(ctx.self)['wuxin:redPop'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
        ctx.log(`${ctx.self.name} 红色龙鳞免疫本次伤害（将于回合结束后消失并消除对手回合类效果）`);
      }
      return true;
    },

    wuxinTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // Resolve deferred red/yellow/blue pop side effects on foe at turn end
      if (st['wuxin:redPop']?.a === 1) {
        st['wuxin:redPop'].a = 0;
        if (st['wuxin:scales']) st['wuxin:scales'].n &= ~1;
        if (ctx.foe?.hp > 0) ctx.clearRound?.(ctx.foe);
        ctx.log?.(`${ctx.self.name} 红色龙鳞消失，消除对手回合类效果`);
      }
      if (st['wuxin:yellowPop']?.a === 1) {
        st['wuxin:yellowPop'].a = 0;
        if (ctx.foe?.hp > 0) clearStageSign(ctx.foe, 'up');
      }
      if (st['wuxin:bluePop']?.a === 1) {
        st['wuxin:bluePop'].a = 0;
        if (ctx.foe?.hp > 0) ctx.clearShieldBarrier?.(ctx.foe);
      }

      const sc = getScales(ctx.self);
      // White scale end-of-turn counter-triggers & duration tick
      if (sc.white) {
        const procs = st['wuxin:whiteProcs']?.n ?? 0;
        if (st['wuxin:whiteProcs']) st['wuxin:whiteProcs'].n = 0;
        if (procs & 1) {
          ctx.self.effects.push({
            id: 1724, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
            spec: {op: 'outgoingMul', a: 2, attacksOnly: true},
          });
          ctx.log(`${ctx.self.name} 白色龙鳞反制：下次攻击伤害提升 100%`);
        }
        if ((procs & 2) && ctx.foe?.hp > 0) {
          applyChanneledDamage(ctx, ctx.foe, 300, 'fixed');
        }
        if ((procs & 4) && ctx.foe?.hp > 0) {
          applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.self.maxHp * 0.3), 'percent');
        }
        if ((procs & 8) && ctx.foe?.hp > 0) {
          const pool = [...CTRL_RANDOM_IDS];
          for (let i = 0; i < 2 && pool.length; i++) {
            const j = Math.floor(ctx.random() * pool.length);
            applyStatusResult(ctx.foe, pool.splice(j, 1)[0], null, ctx.log, ctx.self, ctx.random);
          }
        }
        if ((procs & 16) && ctx.foe?.hp > 0) {
          for (const k of STAT_KEYS) if (ctx.canStage?.(ctx.foe, -2) !== false) addStage(ctx.foe, k, -2);
        }
        st['wuxin:scales'].l -= 1;
        if (st['wuxin:scales'].l <= 0) {
          st['wuxin:scales'].n &= ~8;
          ctx.log(`${ctx.self.name} 白色龙鳞消失，消除对手回合类、强化与护盾护罩`);
          if (ctx.foe?.hp > 0) {
            ctx.clearRound?.(ctx.foe);
            clearStageSign(ctx.foe, 'up');
            ctx.clearShieldBarrier?.(ctx.foe);
          }
        }
        return true;
      }

      // Per-battle once: if all 3 tri-color scales are gone -> grant 3-turn white scale & unlock 5th skill!
      if (!st['once:wuxinWhite'] && sc.countTri === 0) {
        st['once:wuxinWhite'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        st['wuxin:scales'] = {k: 'counter', a: 1, p: 0, l: 3, b: 0, e: 0, n: 8};
        if (st['wuxin:fifthLocked']) st['wuxin:fifthLocked'].a = 0;
        ctx.log(`${ctx.self.name} 三色龙鳞全部消失，获得 3 回合白色龙鳞并解封第五技能！`);
      }
      return true;
    },
  });
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2a:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch2ABlocks(fighter, 'status'), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2a:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch2ABlocks(fighter, 'statDown'), { priority: 20 });
registerOnLeaveHandler('b2a:wuxinWhiteScale', (f, switchCtx) => {
  if (switchCtx?.reason === 'ko') return;
  if (f?.traitState) clearWuxinWhiteScaleOnSwitchOut(f, switchCtx?.foe, switchCtx ?? {});
});
