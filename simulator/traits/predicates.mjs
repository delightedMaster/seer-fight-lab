// Predicates read battle state. They do not roll RNG or write fighters.
import {STAT_KEYS} from '../effects/ops.mjs';
import {installEnginePredicates, validateEnginePredicate} from './engine-ops.mjs';
import {installDamageR2Predicates, validateDamageR2Predicate} from './damage-r2-ops.mjs'; // batch 29 r2 (damage)
import {installStatefulPredicates, validateStatefulPredicate} from './stateful-ops.mjs';
import {hasOverclock} from '../statuses.mjs';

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
    const fighter = subject(ctx, node.who ?? 'foe');
    return fighter ? genderOf(fighter.gender) === genderOf(node.value) : false;
  },
  hpBelow(node, ctx) {
    const fighter = subject(ctx, node.who ?? 'self');
    if (!fighter) return false;
    const line = node.fraction != null ? fighter.maxHp / node.fraction : fighter.maxHp * node.percent / 100;
    return compare(relation(node), fighter.hp, line);
  },
  hpCompare(node, ctx) {
    if (!ctx.self || !ctx.foe) return false;
    const line = node.fraction != null ? ctx.foe.maxHp / node.fraction : ctx.foe.hp;
    return compare(relation(node), ctx.self.hp, line);
  },
  turnAtLeast(node, ctx) {
    // Approximations (traitApprox with nextRound) carry the round about to be played in ctx.round; the battle
    // state still holds the last finished round there. The engine sets state.round before playing a round.
    return (ctx.approx ? (ctx.round ?? 0) : (ctx.state?.round ?? ctx.round ?? 0)) >= node.n;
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
  hasFirstPriority(node, ctx) {
    return Boolean(ctx.hasFirstPriority) === node.value;
  },
  // Batch 29 step 2: this strike was a critical hit (afterAttack / afterAttackDamage contexts carry crit).
  crit(node, ctx) {
    return Boolean(ctx.crit) === node.value;
  },
  untriggered(node, ctx) {
    return ctx.lastTriggered === false;
  },
  roundIs(node, ctx) {
    return (ctx.state?.round ?? ctx.round ?? 0) === node.n;
  },
  turnsOnFieldIs(node, ctx) {
    const tof = ctx.self?.turnsOnField ?? (ctx.state?.round ?? ctx.round ?? 0);
    if (tof !== node.n) return false;
    if (node.firstEntry && (ctx.self?.entryCount ?? 1) !== 1) return false;
    return true;
  },
  strikeDamage(node, ctx) {
    return compare(relation(node), ctx.strikeDamage ?? 0, node.value);
  },
  damagingAttack(node, ctx) {
    const move = ctx.move;
    const cat = ctx.overrideCategory ?? move?.Category;
    if (!move || ![1, 2].includes(Number(cat))) return false;
    const power = ctx.power ?? move.Power ?? 0;
    return power > 0;
  },
  marked(node, ctx) {
    const fighter = subject(ctx, node.who ?? 'self');
    const rec = fighter.traitState?.[`mark:${node.key}`];
    const round = ctx.state?.round ?? ctx.round ?? 0;
    const on = !!(rec && rec.a === 1 && rec.b === round);
    const present = node.present ?? true;
    return present ? on : !on;
  },
  minLevel(node, ctx) {
    return (ctx.self?.level ?? 100) >= node.level;
  },
  hasOverclock(_node, ctx) {
    return hasOverclock(ctx.self);
  },
};

installEnginePredicates(PREDICATES); // batch 5
installDamageR2Predicates(PREDICATES); // batch 29 r2 (damage)
installStatefulPredicates(PREDICATES); // batch 29 round 2 (stateful-ops.mjs)

export function testPredicate(node, ctx) {
  const fn = PREDICATES[node.op];
  if (!fn) throw Error(`未知特性谓词 ${node.op}`);
  return fn(node, ctx);
}

export function validatePredicate(node) {
  validateEnginePredicate(node);
  validateDamageR2Predicate(node);
  validateStatefulPredicate(node);
  if (node?.op === 'minLevel' && (!Number.isInteger(node.level) || node.level < 1)) {
    throw Error('等级条件无效');
  }
  if (!node || !Object.hasOwn(PREDICATES,node.op)) throw Error('魂印谓词无效');
  if (node.who!=null&&!['self','foe'].includes(node.who)) throw Error('魂印条件对象无效');
  if (['hpBelow','hpCompare'].includes(node.op)) {
    if (!['lt','gt','eq','lte','gte'].includes(relation(node))) throw Error('魂印比较符无效');
    if(node.fraction!=null&&(!Number.isFinite(node.fraction)||node.fraction<=0))throw Error('魂印条件分母无效');
    if(node.op==='hpBelow'&&node.fraction==null&&(!Number.isFinite(node.percent)||node.percent<0))throw Error('魂印体力条件无效');
  }
  if(node.op==='turnAtLeast'&&(!Number.isInteger(node.n)||node.n<0))throw Error('魂印回合条件无效');
  if(node.op==='gender'&&!['male','female'].includes(node.value))throw Error('魂印性别条件无效');
  if(node.op==='isAdv'&&![0,1].includes(node.value))throw Error('魂印进阶条件无效');
  if(node.op==='affectedBoss'&&![0,1,2].includes(node.value))throw Error('魂印 BOSS 条件无效');
  if(node.op==='movedFirst'&&typeof node.value!=='boolean')throw Error('魂印先手条件无效');
  if(node.op==='hasFirstPriority'&&typeof node.value!=='boolean')throw Error('魂印先手权条件无效');
  if(node.op==='crit'&&typeof node.value!=='boolean')throw Error('魂印暴击条件无效');
  if(node.op==='hasStatus') {
    if(node.stat!=null&&!STAT_KEYS.includes(node.stat))throw Error('魂印能力条件无效');
    if(node.present!=null&&typeof node.present!=='boolean')throw Error('魂印状态条件无效');
  }
  if((node.op==='roundIs'||node.op==='turnsOnFieldIs')&&(!Number.isInteger(node.n)||node.n<0))throw Error('回合条件无效');
  if(node.op==='turnsOnFieldIs'&&node.firstEntry!=null&&typeof node.firstEntry!=='boolean')throw Error('首登条件无效');
  if(node.op==='strikeDamage') {
    if(!['lt','gt','eq','lte','gte'].includes(relation(node)))throw Error('伤害比较符无效');
    if(!Number.isFinite(node.value))throw Error('伤害阈值无效');
  }
  if(node.op==='marked') {
    if(typeof node.key!=='string'||!/^[A-Za-z][\w-]*$/.test(node.key))throw Error('标记名无效');
    if(node.present!=null&&typeof node.present!=='boolean')throw Error('标记条件无效');
  }
}

