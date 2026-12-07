// Meta Top 20 Batch 2A soul primitives: 灭战神决·盖亚 (1967), 混元天尊 (1061), 武心婵 (1724).
import {applyChanneledDamage, applyOutgoingAmp, clearMoveSlotsPp, clearStageSign, addStage, STAT_KEYS} from '../effects/ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {getWudao, evolveWudao, isXinAlive, isXinDead, getScales, grantTriScales} from '../effects/meta-batch2a.mjs';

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
      if (!st['wudao:state']) {
        st['wudao:state'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0}; // 血之道, 正转
        ctx.log(`${ctx.self.name} 开启武道，初始为「血之道」`);
      }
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

    gaia1967Incoming(_node, ctx) {
      if (ctx.approx) return false;
      const wd = getWudao(ctx.self);
      if (!wd) return false;
      const base = ctx.incoming ?? ctx.incomingBase ?? 0;
      if (!(base > 0)) return false;
      const st = ensureTs(ctx.self);
      const totalRounds = st['wudao:totalRounds']?.n ?? ctx.self.turnsOnField ?? 1;
      const shouldBlock =
        (wd.path === 0 && totalRounds <= 10) ||                   // 血之道：累计在场前10回合抵挡攻击
        (wd.path === 1 && (ctx.foe?.turnsOnField ?? 1) > 2) ||    // 邪之道：抵挡在场超过2回合的对手攻击
        (wd.path === 2 && !ctx.crit);                             // 天之道：抵挡非致命一击
      if (!shouldBlock) return false;

      if (wd.reversed) {
        // 逆转轨迹：同样抵挡伤害并反弹 100% 百分比伤害
        ctx.incomingMul = 0;
        st['wudao:state'].l = (st['wudao:state'].l ?? 0) + Math.floor(base);
        if (ctx.foe && ctx.foe.hp > 0) {
          const ref = applyChanneledDamage(ctx, ctx.foe, base, 'percent', {reflected: true});
          ctx.log(`${ctx.self.name} 武道逆转触发，抵挡并反弹 ${ref} 点百分比伤害`);
        }
      } else {
        ctx.incomingMul = 0;
        st['wudao:state'].l = (st['wudao:state'].l ?? 0) + Math.floor(base);
        ctx.log(`${ctx.self.name} 武道抵挡本次 ${Math.floor(base)} 点攻击伤害`);
      }
      evolveWudao(ctx.self, ctx);
      return true;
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
      if (st['xin:expelNext']?.a === 1) {
        st['xin:expelNext'].a = 0;
        const foeSide = ctx.state?.fighters?.indexOf(ctx.foe);
        if (foeSide >= 0 && ctx.state?.teams) ctx.forceExpel?.(foeSide);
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
      // 荒神融合：辛死亡后免疫固定伤害与百分比伤害
      if (isXinDead(ctx.self) && ['fixed', 'percent'].includes(ctx.channel)) {
        ctx.incomingMul = 0;
        ctx.log(`${ctx.self.name} 荒神融合免疫固定与百分比伤害`);
        return true;
      }
      if (!isXinAlive(ctx.self)) return false;
      const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
      if (!(amount > 0)) return false;
      if (ctx.channel && !['attack', 'fixed', 'percent', null].includes(ctx.channel)) return false;
      const rec = ctx.self.traitState['xin:hp'];
      const shared = Math.min(rec.n, Math.floor(amount * 0.6));
      if (shared <= 0) return false;
      rec.n -= shared;
      ctx.incomingMul *= Math.max(0, (amount - shared) / amount);
      ctx.log(`「辛」替 ${ctx.self.name} 承受 ${shared} 点伤害（辛剩余体力 ${rec.n}）`);
      if (rec.n <= 0) {
        ensureTs(ctx.self)['xin:expelNext'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        ctx.log(`「辛」阵亡！${ctx.self.name} 触发荒神融合（免疫固/粉伤与能力下降，下回合驱逐对手）`);
      }
      return true;
    },

    hunyuanDodge(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        ctx.dodgePct = (ctx.dodgePct ?? 0) + Math.min(60, dead * 6);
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
        ctx.self.traitState['wuxin:scales'].n &= ~1;
        ctx.log(`${ctx.self.name} 红色龙鳞免疫本次伤害并消失`);
        if (ctx.foe?.hp > 0) ctx.clearRound?.(ctx.foe);
      }
      return true;
    },

    wuxinTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // Resolve deferred yellow/blue pop side effects on foe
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
