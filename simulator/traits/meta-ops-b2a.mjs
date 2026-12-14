// Meta Top 20 Batch 2A soul primitives: 灭战神决·盖亚 (1967), 混元天尊 (1061), 武心婵 (1724).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {registerOnLeaveHandler} from './spirit-helpers.mjs';
import {applyChanneledDamage, applyOutgoingAmp, clearMoveSlotsPp, clearStageSign, addStage, STAT_KEYS, isBenchProtected} from '../effects/ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {getScales, grantTriScales} from '../effects/meta-batch2a.mjs';

export {isBenchProtected};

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
