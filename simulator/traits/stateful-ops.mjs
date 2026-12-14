// Batch 29 round 2 (stateful): generic counters kept on the holder, plus the speed hook used by "下回合速度+N".
// A counter is one record in fighter.traitState under `cnt:<key>` with a numeric `v`. Numbers in a soul are literal
// parameters; a counter is only read through `counterOf`, so a new soul wording never needs its own primitive.
// Primitives are registered into PRIMITIVES and predicates into PREDICATES by install*, as in engine-ops.mjs.
import {STATUS_DEFS} from '../statuses.mjs';

// Hooks added by this module (appended to HOOKS in traits/index.mjs). `speed` runs before the acting order is set.
export const STATEFUL_HOOKS = ['speed'];

const KEY = /^[A-Za-z][\w-]*$/;
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const counterRecord = key => `cnt:${key}`;

/** Current value of a holder's counter (0 when never set). Pure read; safe in predictions. */
export function counterOf(fighter, key) {
  if (key === 'glory') return fighter?.gloryLayers ?? 0;
  return fighter?.traitState?.[counterRecord(key)]?.v ?? 0;
}

function setCounter(fighter, key, value) {
  if (key === 'glory') {
    fighter.gloryLayers = value;
    return;
  }
  if (!fighter.traitState) fighter.traitState = {};
  // a: 1 keeps the record out of the duration logic (k is not a duration kind); v carries the value.
  fighter.traitState[counterRecord(key)] = {k: 'cnt', a: 1, p: 0, l: 0, b: 0, e: 0, v: value};
}

const integer = (n, min) => { if (!Number.isInteger(n) || n < min) throw Error('魂印整数参数无效'); };
const finite = (n, min) => { if (!Number.isFinite(n) || n < min) throw Error('魂印数值参数无效'); };
const checkKey = key => { if (typeof key !== 'string' || !KEY.test(key)) throw Error('计数名无效'); };

export function installStatefulPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // Adds `by` (may be negative) to the holder's counter, kept within [min, cap]. Approximations commit only when
    // the caller passes commitCounters on a prediction clone (strategy-search turn end).
    counterAdd(node, ctx) {
      if (ctx.approx && !ctx.commitCounters) return false;
      const before = counterOf(ctx.self, node.key);
      const after = clamp(before + node.by, node.min ?? 0, node.cap ?? Infinity);
      setCounter(ctx.self, node.key, after);
      return after !== before;
    },
    // Fixed damage to the foe equal to base + counter (e.g. 50 base growing with the counter).
    counterDealFixed(node, ctx) {
      const amount = node.base + counterOf(ctx.self, node.key);
      return PRIMITIVES.dealDamage({op: 'dealDamage', fixed: amount, channel: 'fixed', target: 'foe'}, ctx);
    },
    // Absorbs counter/div of the foe's max HP (the counter counts steps of 1/div).
    counterDrain(node, ctx) {
      const flat = Math.floor((ctx.foe.maxHp * counterOf(ctx.self, node.key)) / node.div);
      return PRIMITIVES.drain({op: 'drain', flat, channel: 'percent'}, ctx);
    },
    // Multiplies outgoing (dir 'out') or incoming (dir 'in') damage by per% for each counter step.
    counterMul(node, ctx) {
      const v = counterOf(ctx.self, node.key);
      if (!v) return false;
      const sign = node.dir === 'in' ? -1 : 1;
      const factor = 1 + (sign * node.per * v) / 100;
      if (node.dir === 'in') ctx.incomingMul *= factor;
      else ctx.outgoingMul *= factor;
      return factor !== 1;
    },
    // Raises the move's power by per% for each counter step (威力乘区, like powerPct).
    counterPower(node, ctx) {
      const v = counterOf(ctx.self, node.key);
      if (!v) return false;
      const factor = 1 + (node.per * v) / 100;
      if (ctx.approx) ctx.outgoingMul *= factor;
      else ctx.power *= factor;
      return true;
    },
    // Inflicts a status with chance = counter value (percent, capped at 100).
    counterInflict(node, ctx) {
      const chance = Math.min(100, counterOf(ctx.self, node.key));
      return PRIMITIVES.inflict({op: 'inflict', target: 'foe', status: node.status, chance}, ctx);
    },
    // Inflicts a status whose chance is base + step per `per` HP the holder has lost, capped at max.
    inflictHpScaled(node, ctx) {
      const lost = ctx.self.maxHp - ctx.self.hp;
      const chance = Math.min(node.max, node.base + node.step * Math.floor(lost / node.per));
      return PRIMITIVES.inflict({op: 'inflict', target: 'foe', status: node.status, chance}, ctx);
    },
    // Speed stage change read by traitSpeedBonus (speed hook). Pure: no state is written.
    speedStage(node, ctx) {
      ctx.speedStage = (ctx.speedStage ?? 0) + node.delta;
      return node.delta !== 0;
    },
    // (#38 重生之翼 6层清零): resets glory energy counter (and 4-turn PvE timer).
    gloryReset(node, ctx) {
      if (ctx.approx) return false;
      const prev = counterOf(ctx.self, 'glory');
      setCounter(ctx.self, 'glory', 0);
      setCounter(ctx.self, 'glorySixTurns', 0);
      if (prev > 0) ctx.log?.(`${ctx.self.name} 的神耀能量清零`);
      return prev > 0;
    },
    // (#38 重生之翼 非赛尔对战 6层维持 N 回合后清零): counts turns holding >= 6 layers at turnEnd.
    glorySixTick(node, ctx) {
      if (ctx.approx) return false;
      if (counterOf(ctx.self, 'glory') < 6) {
        if (counterOf(ctx.self, 'glorySixTurns') !== 0) setCounter(ctx.self, 'glorySixTurns', 0);
        return false;
      }
      const turns = counterOf(ctx.self, 'glorySixTurns') + 1;
      if (turns < node.turns) {
        setCounter(ctx.self, 'glorySixTurns', turns);
        return false;
      }
      setCounter(ctx.self, 'glory', 0);
      setCounter(ctx.self, 'glorySixTurns', 0);
      ctx.log?.(`${ctx.self.name} 的神耀能量维持 ${node.turns} 回合后清零`);
      return true;
    },
  });
}

export function installStatefulPredicates(PREDICATES) {
  Object.assign(PREDICATES, {
    counterAtLeast(node, ctx) { return counterOf(ctx.self, node.key) >= node.n; },
  });
}

export function validateStatefulPrimitive(node) {
  switch (node.op) {
    case 'counterAdd':
      checkKey(node.key); integer(node.by, -1000000);
      if (node.min != null) integer(node.min, 0);
      if (node.cap != null) integer(node.cap, 0);
      break;
    case 'counterDealFixed': checkKey(node.key); integer(node.base, 0); break;
    case 'counterDrain': checkKey(node.key); integer(node.div, 1); break;
    case 'counterMul': checkKey(node.key); finite(node.per, 0); if (!['in', 'out'].includes(node.dir)) throw Error('计数修正方向无效'); break;
    case 'counterPower': checkKey(node.key); finite(node.per, 0); break;
    case 'counterInflict':
      checkKey(node.key);
      if (!Object.values(STATUS_DEFS).some(def => def.name === node.status)) throw Error('异常状态无效');
      break;
    case 'inflictHpScaled':
      integer(node.base, 0); integer(node.step, 0); integer(node.per, 1); integer(node.max, 0);
      if (node.max > 100) throw Error('概率上限无效');
      if (!Object.values(STATUS_DEFS).some(def => def.name === node.status)) throw Error('异常状态无效');
      break;
    case 'speedStage': integer(node.delta, -6); if (Math.abs(node.delta) > 6) throw Error('速度等级无效'); break;
    case 'glorySixTick': integer(node.turns, 1); break;
    default: break;
  }
}

export function validateStatefulPredicate(node) {
  if (node.op === 'counterAtLeast') { checkKey(node.key); integer(node.n, 0); }
}
