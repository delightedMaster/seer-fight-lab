// Batch 5 engine mechanisms: primitives and predicates that need engine hooks
// (rebirth, lethal-hit survival, heal block, timed shields, skill lockout, flags, power edits).
// Registered into PRIMITIVES / PREDICATES by install* so primitives.mjs / predicates.mjs stay small.
import {clearStageSign, STAT_KEYS} from '../effects/ops.mjs';

// Passive (hook-less) root nodes the trait validator must accept.
export const ENGINE_PASSIVE_OPS = new Set(['highAttack', 'ignoreFoeUp']);

// Hooks added by this batch (appended to HOOKS in traits/index.mjs).
export const ENGINE_HOOKS = ['surviveLethal', 'beforeFoeSkill', 'modifyFoeOutgoing'];

// Conventions shared by the engine, the grammar and the docs.
export const REBIRTH_HP = 'full';               // rebirth restores HP to maxHp
export const FLAG_FOREVER = 1e9;                 // JSON-safe stand-in for "until consumed"

const round = ctx => ctx.state?.round ?? ctx.round ?? 0;
const who = (ctx, target) => (target === 'foe' ? ctx.foe : ctx.self);
const finite = (n, min = -Infinity) => { if (!Number.isFinite(n) || n < min) throw Error('魂印参数无效'); };
const integer = (n, min = 1) => { finite(n, min); if (!Number.isInteger(n)) throw Error('魂印整数参数无效'); };
const chanceOf = (node, ctx) => {
  const chance = node.chancePercent ?? 100;
  if (chance <= 0) return false;
  return chance >= 100 || ctx.random() * 100 < chance;
};

export function statUpCount(fighter) {
  let n = 0;
  for (const key of STAT_KEYS) if (fighter.stages[key] > 0) n++;
  return n;
}

export function isHealBlocked(fighter, state) {
  return fighter.healBlockRound != null && fighter.healBlockRound === (state?.round ?? 0);
}

/** Ends every timed shield/barrier whose last round has passed. Called from endTraitTurn. */
export function tickTimedShields(fighters, roundNumber) {
  for (const fighter of fighters) {
    const state = fighter.traitState;
    if (!state) continue;
    for (const key of Object.keys(state)) {
      const record = state[key];
      if (record.k !== 'tshield') continue;
      if (record.e && record.b === roundNumber) continue;
      record.l -= 1;
      if (record.l > 0) continue;
      const field = record.kind === 'barrier' ? 'barrier' : 'shield';
      // The pool is shared with other shield sources: remove at most what this grant could still hold.
      fighter[field] = Math.max(0, (fighter[field] ?? 0) - Math.min(fighter[field] ?? 0, record.points));
      delete state[key];
    }
  }
}

function setFlag(fighter, key, roundNumber) {
  if (!fighter.traitState) fighter.traitState = {};
  fighter.traitState[`flag:${key}`] = {k: 'flag', a: 1, p: 0, l: 0, b: roundNumber, e: 0};
}

export function installEnginePrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    rebirth(node, ctx) {
      if (ctx.approx) return false;
      const fighter = ctx.self;
      if (fighter.hp > 0) return false;
      if (!chanceOf(node, ctx)) return false;
      fighter.hp = fighter.maxHp;
      ctx.log(`${fighter.name} 重生，体力恢复至 ${fighter.hp}`);
      if (node.clearStages) {
        for (const side of [ctx.self, ctx.foe]) {
          const up = clearStageSign(side, 'up');
          const down = clearStageSign(side, 'down');
          if (up || down) ctx.log(`${side.name} 的能力提升与下降状态因重生被清除`);
        }
      }
      return true;
    },
    surviveLethal(node, ctx) {
      if (ctx.approx) return false;
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, node.keep ?? 1);
      return true;
    },
    healBlock(node, ctx) {
      if (ctx.approx) return false;
      const victim = who(ctx, node.target ?? 'foe');
      if (victim.hp <= 0) return false;
      victim.healBlockRound = round(ctx);
      ctx.log(`${victim.name} 本回合无法通过技能恢复体力`);
      return true;
    },
    negateFoeSkill(node, ctx) {
      if (ctx.approx || !ctx.move) return false;
      if (node.scope === 'status' && Number(ctx.move.Category) !== 4) return false;
      if (!chanceOf(node, ctx)) return false;
      ctx.skillNegated = true;
      return true;
    },
    timedShield(node, ctx) {
      if (ctx.approx) return false;
      const holder = ctx.self;
      if (node.kind === 'barrier') ctx.addBarrier(holder, node.points);
      else ctx.addShield(holder, node.points);
      if (!holder.traitState) holder.traitState = {};
      let n = 0;
      while (holder.traitState[`tshield:${n}`]) n++;
      holder.traitState[`tshield:${n}`] = {
        k: 'tshield', a: 1, p: 0, l: node.turns, b: round(ctx), e: ctx.hook === 'turnEnd' ? 1 : 0,
        points: node.points, kind: node.kind === 'barrier' ? 'barrier' : 'shield',
      };
      return node.points > 0;
    },
    flagSet(node, ctx) {
      if (ctx.approx) return false;
      setFlag(ctx.self, node.key, round(ctx));
      return true;
    },
    flagClear(node, ctx) {
      if (ctx.approx) return false;
      const record = ctx.self.traitState?.[`flag:${node.key}`];
      if (!record || record.a !== 1) return false;
      delete ctx.self.traitState[`flag:${node.key}`];
      return true;
    },
    fixedPerStatUp(node, ctx) {
      const count = statUpCount(ctx.self);
      if (!count) return false;
      return PRIMITIVES.dealDamage({op: 'dealDamage', fixed: node.perStat * count, channel: 'fixed', target: 'foe'}, ctx);
    },
    powerPct(node, ctx) {
      const factor = 1 + node.pct / 100;
      if (ctx.approx) ctx.outgoingMul *= factor;
      else ctx.power *= factor;
      return factor !== 1;
    },
    powerAddRandom(node, ctx) {
      const move = ctx.move;
      if (!move || ![1, 2].includes(Number(move.Category)) || !(ctx.power > 0)) return false;
      if (ctx.approx) { ctx.outgoingMul *= (ctx.power + (node.min + node.max) / 2) / ctx.power; return true; }
      const extra = node.min + Math.floor(ctx.random() * (node.max - node.min + 1));
      ctx.power += extra;
      ctx.log(`特性：技能威力 +${extra}`);
      return true;
    },
    foePowerPct(node, ctx) {
      const factor = 1 + node.pct / 100;
      if (ctx.approx) { ctx.foePowerMul = (ctx.foePowerMul ?? 1) * factor; return factor !== 1; }
      if (!ctx.strike) return false;
      ctx.strike.power *= factor;
      return factor !== 1;
    },
    flatIncoming(node, ctx) {
      if (ctx.approx) return node.n !== 0;
      ctx.incomingFlat = (ctx.incomingFlat ?? 0) + node.n;
      return node.n !== 0;
    },
    highAttack() { return false; },
    ignoreFoeUp() { return false; },
  });
}

export function validateEnginePrimitive(node) {
  switch (node.op) {
    case 'rebirth': if (node.chancePercent != null) { finite(node.chancePercent, 0); if (node.chancePercent > 100) throw Error('重生概率无效'); } break;
    case 'surviveLethal': if (node.keep != null) integer(node.keep, 1); break;
    case 'negateFoeSkill':
      if (!['status', 'all'].includes(node.scope)) throw Error('技能失效范围无效');
      if (node.chancePercent != null) { finite(node.chancePercent, 0); if (node.chancePercent > 100) throw Error('技能失效概率无效'); }
      break;
    case 'timedShield': integer(node.points, 1); integer(node.turns, 1); if (node.kind != null && !['shield', 'barrier'].includes(node.kind)) throw Error('护盾类型无效'); break;
    case 'flagSet': case 'flagClear': if (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key)) throw Error('标记名无效'); break;
    case 'fixedPerStatUp': finite(node.perStat, Number.MIN_VALUE); break;
    case 'powerPct': case 'foePowerPct': finite(node.pct, -100); break;
    case 'powerAddRandom': integer(node.min, 0); integer(node.max, node.min); break;
    case 'flatIncoming': finite(node.n, 0); break;
    default: break;
  }
}

export function installEnginePredicates(PREDICATES) {
  Object.assign(PREDICATES, {
    damagedThisRound(node, ctx) {
      const fighter = node.who === 'foe' ? ctx.foe : ctx.self;
      const hurt = fighter.hpLostRound != null && fighter.hpLostRound === round(ctx);
      return (node.present ?? true) ? hurt : !hurt;
    },
    flag(node, ctx) {
      const record = ctx.self.traitState?.[`flag:${node.key}`];
      const on = Boolean(record && record.a === 1);
      return (node.present ?? true) ? on : !on;
    },
    previousTriggered(node, ctx) { return ctx.lastTriggered === true; },
    attackFailedCrit(node, ctx) { return !(ctx.crit && ctx.dealt > 0); },
  });
}

export function validateEnginePredicate(node) {
  if (node.op === 'flag' && (typeof node.key !== 'string' || !/^[A-Za-z][\w-]*$/.test(node.key))) throw Error('标记名无效');
  if (['damagedThisRound', 'flag'].includes(node.op) && node.present != null && typeof node.present !== 'boolean') throw Error('条件参数无效');
}
