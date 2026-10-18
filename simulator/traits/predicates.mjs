// Predicates read battle state. They do not roll RNG or write fighters.
import {STAT_KEYS} from '../effects/ops.mjs';

function compare(op, left, right) {
  if (op === 'lt') return left < right;
  if (op === 'gt') return left > right;
  if (op === 'eq') return left === right;
  if (op === 'lte') return left <= right;
  if (op === 'gte') return left >= right;
  throw Error(`比较符无效：${op}`);
}

function relation(node) {
  return node.compare ?? node.rel ?? 'lt';
}

function subject(ctx, who) {
  if (who === 'self' || who == null) return ctx.self;
  if (who === 'foe') return ctx.foe;
  throw Error(`特性对象无效：${who}`);
}

function genderOf(value) {
  if (value === 'male' || value === 1) return 'male';
  if (value === 'female' || value === 0 || value === 2) return 'female';
  return value;
}

export const PREDICATES = {
  gender(node, ctx) {
    return genderOf(subject(ctx, node.who ?? 'foe').gender) === genderOf(node.value);
  },
  hpBelow(node, ctx) {
    const fighter = subject(ctx, node.who ?? 'self');
    const line = node.fraction != null ? fighter.maxHp / node.fraction : fighter.maxHp * node.percent / 100;
    return compare(relation(node), fighter.hp, line);
  },
  hpCompare(node, ctx) {
    const line = node.fraction != null ? ctx.foe.maxHp / node.fraction : ctx.foe.hp;
    return compare(relation(node), ctx.self.hp, line);
  },
  turnAtLeast(node, ctx) {
    return (ctx.state?.round ?? ctx.round ?? 0) >= node.n;
  },
  isAdv(node, ctx) {
    return ctx.self.isAdv === node.value;
  },
  affectedBoss(node, ctx) {
    return (ctx.boss ?? ctx.state?.boss ?? 0) === node.value;
  },
  hasStatus(node, ctx) {
    const fighter = subject(ctx, node.who ?? 'self');
    const present = node.present ?? node.in ?? true;
    let has = false;
    if (node.kind === 'statUp' || node.kind === 'statDown') {
      const keys = node.stat ? [node.stat] : STAT_KEYS;
      has = keys.some(key => node.kind === 'statUp' ? fighter.stages[key] > 0 : fighter.stages[key] < 0);
    } else {
      const list = fighter.statuses || [];
      has = node.id == null ? list.length > 0 : list.some(status => status.id === node.id);
    }
    return present ? has : !has;
  },
  movedFirst(node, ctx) {
    return ctx.movedFirst === node.value;
  },
  untriggered(node, ctx) {
    return ctx.lastTriggered === false;
  },
};

export function testPredicate(node, ctx) {
  const fn = PREDICATES[node.op];
  if (!fn) throw Error(`未知特性谓词 ${node.op}`);
  return fn(node, ctx);
}
