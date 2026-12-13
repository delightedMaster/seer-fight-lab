// Meta Batch 10A Core-4 skill SideEffects (14 missing effects):
// #5000 圣灵谱尼: 1236, 1238, 1240
// #3577 光之惩戒·英卡洛斯: 1255, 1258
// #3986 启灵元神: 1500, 1529, 1536, 1532, 1533, 1534
// #3739 玛洛迪斯: 1296, 1695, 2355
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  clearMoveSlotsPp,
  clearStageSign,
  hasStatUp,
  isBenchProtected,
} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {grantImmuneStatusCharges, procStatUpClearedAuras} from './meta-batch1.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {hasLockStatUp} from './spec-op-handlers.mjs';
import {
  effectiveMaxHpOf,
  qilingBanishedEnemies,
  qilingSacredMarkLayers,
} from '../traits/meta-ops-b10a.mjs';

export const META_BATCH10A_SHAPES = {
  // #5000 圣灵谱尼
  1236: 'tf',
  1238: 'dn',
  1240: 'nf',
  // #3577 光之惩戒·英卡洛斯
  1255: 'tcDf',
  1258: 'nn',
  // #3986 启灵元神
  1500: 'nnn',
  1529: 'n',
  1536: 'd',
  1532: '',
  1533: 'n',
  1534: '',
  // #3739 玛洛迪斯
  1296: 'tc',
  1695: 'tff',
  2355: 'tSt',
};

export const META_BATCH10A_ARG_SPEC = Object.fromEntries(
  Object.entries(META_BATCH10A_SHAPES).map(([id, shape]) => [Number(id), {count: shape.length, shape}]),
);

const isMovedLast = c => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target);
  return idx === 0 || idx === 1 ? idx : -1;
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function applyTrueDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.applyTrue === 'function' && typeof c.damage === 'function') {
    return applyChanneledDamage(c, target, raw, 'trueDamage');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, {channel: 'trueDamage', source: c.self});
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function hasActiveShield(fighter) {
  if (!fighter) return false;
  if ((fighter.shield || 0) > 0) return true;
  return (fighter.effects || []).some(e => !e.delay && e.id === 49 && (e.shield ?? 0) > 0);
}

/** 1240（神灵救世光）次数消耗：自身下 1 次成功使用任意技能时附加自身最大体力 1/denom 百分比伤害。 */
export function consumePuni1240Charge(self, target, ctx) {
  if (!self?.traitState || !(self.traitState.puni1240Charges > 0)) return 0;
  const denom = Math.max(1, self.traitState.puni1240Denom || 3);
  self.traitState.puni1240Charges -= 1;
  if (self.traitState.puni1240Charges <= 0) {
    delete self.traitState.puni1240Charges;
    delete self.traitState.puni1240Denom;
  }
  if (!target || target.hp <= 0) return 0;
  const raw = Math.floor(self.maxHp / denom);
  if (raw <= 0) return 0;
  const dealt = applyChanneledDamage({...ctx, self, target, foe: target}, target, raw, 'percent');
  ctx.log?.(`${self.name}「神灵救世光」后续生效，对 ${target.name} 附加 ${dealt} 点百分比伤害`);
  return dealt;
}

/**
 * 统一执行 Batch 10A 挂载的回合类 spec.op：
 * - `puniFoeAtkPercent` / `puniAtkPercent` (1236)
 * - `gtEveryTurnStatusOrPct` / `gtStatusEveryTurn` (1255)
 * - `ziranBiyou` (1296)
 * - `haoYuEatMoon` (1695)
 * - `onFoeTurnClearedInflict` / `haoYuClearConfuse` (2355)
 */
export function runMetaBatch10ASpecOp(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = {...ctx, self, target, foe: target, log, random};

  switch (spec.op) {
    case 'puniFoeAtkPercent':
    case 'puniAtkPercent': {
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      const denom = Math.max(1, spec.denom ?? 3);
      const raw = Math.floor(target.maxHp / denom);
      if (raw <= 0) return false;
      const dealt = applyChanneledDamage(safeCtx, target, raw, 'percent');
      log(`${self.name}「圣光吟诵」触发，对 ${target.name} 附加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    }

    case 'gtEveryTurnStatusOrPct':
    case 'gtStatusEveryTurn': {
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      const round = ctx.state?.round ?? ctx.round;
      if (round != null && spec.lastFiredRound === round) return false;
      if (round != null) spec.lastFiredRound = round;

      const sid = engineStatusFromClient(spec.clientStatus ?? 20);
      const chance = spec.chance ?? 100;
      const rolled = rollStatusChance(safeCtx, chance);
      const inflicted = Boolean(sid && rolled && putStatus(safeCtx, 'foe', sid, null));
      if (!inflicted && target.hp > 0) {
        const denom = Math.max(1, spec.denom ?? 3);
        const raw = Math.floor(target.maxHp / denom);
        if (raw > 0) {
          const dealt = applyChanneledDamage(safeCtx, target, raw, 'percent');
          log(`${self.name}「光之惩戒」异常未触发，对 ${target.name} 附加 ${dealt} 点百分比伤害`);
          return dealt > 0;
        }
      }
      return inflicted;
    }

    case 'ziranBiyou': {
      if (!self || self.hp <= 0) return false;
      const chance = spec.chance ?? 100;
      if (chance < 100 && random() * 100 >= chance) return false;
      const r = random();
      const amt = r < 0.5 ? 200 : r < 0.8 ? 300 : 400;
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

    case 'haoYuEatMoon': {
      if (!self || self.hp <= 0) return false;
      const round = ctx.state?.round ?? ctx.round;
      if (round != null && spec.lastFiredRound === round) return false;
      if (round != null) spec.lastFiredRound = round;

      const effMax = effectiveMaxHpOf(self);
      if (self.hp < effMax) {
        const amt = Math.floor(self.maxHp / Math.max(1, spec.healDenom ?? 2));
        const gained = h?.skillHeal
          ? h.skillHeal(safeCtx, self, amt)
          : typeof ctx.heal === 'function'
            ? ctx.heal(self, amt)
            : (() => {
                const before = self.hp;
                self.hp = Math.min(effMax, self.hp + amt);
                return self.hp - before;
              })();
        let dealt = 0;
        if (target && target.hp > 0 && amt > 0) {
          dealt = applyChanneledDamage(safeCtx, target, amt, 'percent');
        }
        log(`${self.name}「浩域森罗」生效（未满体力），恢复 ${gained} 点体力并对 ${target?.name ?? '对手'} 附加 ${dealt} 点百分比伤害`);
        return gained > 0 || dealt > 0;
      }

      const amt = Math.floor(self.maxHp / Math.max(1, spec.fullDmgDenom ?? 3));
      let dealt = 0;
      if (target && target.hp > 0 && amt > 0) {
        dealt = applyChanneledDamage(safeCtx, target, amt, 'percent');
      }
      log(`${self.name}「浩域森罗」生效（满体力），对 ${target?.name ?? '对手'} 附加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    }

    case 'onFoeTurnClearedInflict':
    case 'haoYuClearConfuse': {
      if (!target || target.hp <= 0) return false;
      const sid = engineStatusFromClient(spec.clientStatus ?? 10);
      if (!sid) return false;
      const statusTurns = spec.statusTurns ?? 3;
      return putStatus(safeCtx, 'foe', sid, statusTurns);
    }

    default:
      return false;
  }
}

/** 2355 触发入口：当 victim 的回合类效果被成功消除时，检查对手 holder 是否持有 onFoeTurnClearedInflict。 */
export function procOnFoeTurnClearedAuras(holder, victim, ctx) {
  if (!holder || holder.hp <= 0 || !victim || victim.hp <= 0) return false;
  let fired = false;
  for (const fx of holder.effects || []) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'onFoeTurnClearedInflict' || fx.spec?.op === 'haoYuClearConfuse') {
      if (runMetaBatch10ASpecOp(fx.spec, {...ctx, self: holder, target: victim, foe: victim})) {
        fired = true;
      }
    }
  }
  return fired;
}

const FALLBACK_HELPERS = {
  grantTurn(fighter, id, turns, fields = {}) {
    const effect = {
      id,
      kind: 'turn',
      turns,
      hits: fields.hits ?? null,
      shield: null,
      bind: fields.bind ?? 'self',
    };
    if (turns == null || fields.countBased) effect.countBased = true;
    if (fields.delay) effect.delay = fields.delay;
    if (fields.gate) effect.gate = fields.gate;
    if (fields.born != null) effect.born = fields.born;
    if (fields.spec) effect.spec = fields.spec;
    if (!Array.isArray(fighter.effects)) fighter.effects = [];
    fighter.effects = fighter.effects.filter(
      e => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
    );
    fighter.effects.push(effect);
    return effect;
  },
  buffAll(c, delta, fighter = c.self) {
    if (!fighter || !Number.isInteger(delta) || delta === 0) return false;
    if (delta < 0 && ((c.canStage && !c.canStage(fighter, delta)) || c.blocksStatDown?.(fighter))) {
      c.log?.(`${fighter.name} 免疫能力下降，全属性变化未生效`);
      return false;
    }
    if (delta > 0 && c.canStage && !c.canStage(fighter, delta)) {
      c.log?.(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
      return false;
    }
    let changed = false;
    for (const k of STAT_KEYS) {
      const before = fighter.stages?.[k] ?? 0;
      changed = addStage(fighter, k, delta) !== before || changed;
    }
    c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
    return changed;
  },
  skillHeal(c, fighter, amount) {
    if (typeof c.heal === 'function') return c.heal(fighter, amount);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + Math.max(0, Math.floor(amount)));
    return fighter.hp - before;
  },
};

export function buildMetaBatch10A(h = FALLBACK_HELPERS) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // ==================== #5000 圣灵谱尼 ====================

    // 1236 (圣光吟诵 [4, 3]): {0}回合内若对手使用攻击技能造成伤害前附加对手最大体力1/{1}百分比伤害（后手+1）
    1236: after((c, a) => {
      const turns = isMovedLast(c) ? a[0] + 1 : a[0];
      h.grantTurn(c.self, 1236, turns, {spec: {op: 'puniFoeAtkPercent', denom: a[1]}});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合圣光吟诵（对手使用攻击技能前附加对手最大体力 1/${a[1]} 百分比伤害）`);
      return true;
    }, '圣光吟诵'),

    // 1238 (光荣之梦 [1, 222]): 全属性+{0}，对手不为{1}系时强化翻倍
    1238: after((c, a) => {
      const targetType = c.target?.type ?? c.target?.typeId;
      const delta = a[0] * (targetType !== a[1] ? 2 : 1);
      return h.buffAll(c, delta, c.self);
    }),

    // 1240 (神灵救世光 [1, 3]): 当回合未击败对手，下{0}次自身使用任意技能附加自身最大体力1/{1}百分比伤害（非回合类，离场清除）
    1240: after((c, a) => {
      if (!c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
      if (!c.self.traitState) c.self.traitState = {};
      c.self.traitState.puni1240Charges = a[0];
      c.self.traitState.puni1240Denom = a[1];
      c.log?.(`${c.self.name} 未击败对手，下 ${a[0]} 次使用技能附加自身最大体力 1/${a[1]} 百分比伤害`);
      return true;
    }),

    // ==================== #3577 光之惩戒·英卡洛斯 ====================

    // 1255 (光之惩戒 [3, 100, 20, 3]): {0}回合内每回合使用技能{1}%令对手{2}，未触发则附加对手最大体力1/{3}百分比伤害（后手+1，释放当回合立即触发1次）
    1255: after((c, a) => {
      const turns = isMovedLast(c) ? a[0] + 1 : a[0];
      const spec = {
        op: 'gtEveryTurnStatusOrPct',
        chance: a[1],
        clientStatus: a[2],
        denom: a[3],
        lastFiredRound: null,
      };
      h.grantTurn(c.self, 1255, turns, {born: c.round ?? c.state?.round ?? 0, spec});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合光之惩戒效果`);
      runMetaBatch10ASpecOp(spec, c, h);
      return true;
    }, '光之惩戒'),

    // 1258 (天河圣芒斩 [280, 1]): 造成的攻击伤害若高于{0}则自身免疫下{1}次受到的异常状态（与 1440 次数免控一致）
    1258: after((c, a) => {
      if (!c.self || c.self.hp <= 0) return false;
      if (!((c.dealt ?? 0) > a[0])) return false;
      return grantImmuneStatusCharges(h, c, c.self, 1258, a[1]);
    }),

    // ==================== #3986 启灵元神 ====================

    // 1500 (涤罪 [3, 5, 8]): 1回合做{0}-{1}次攻击，自身处于护盾状态下连击上限为{2}（变威力）
    1500: pow((c, a) => {
      const shielded = hasActiveShield(c.self);
      const lo = Math.max(1, a[0]);
      const hi = Math.max(lo, shielded ? a[2] : a[1]);
      const k = lo + Math.floor((c.random ?? Math.random)() * (hi - lo + 1));
      const basePow = c.move?.Power || c.power || 20;
      c.power = basePow * k;
      c.variablePower = true;
      c.isVariablePower = true;
      c.log?.(`${c.self.name}「${c.move?.Name ?? '连击'}」连击 ${k} 次，总威力 ${c.power}`);
      return true;
    }),

    // 1529 (涤罪 [200]): 消除对手能力提升状态，消除成功则附加{0}点真实伤害
    1529: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (!hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) return false;
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(c.target, 'up')) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
      procStatUpClearedAuras(c.target, c.self, count, c);
      if (c.target.hp > 0 && a[0] > 0) {
        const dealt = applyTrueDmg(c, c.target, a[0]);
        c.log?.(`${c.self.name} 消强成功，对 ${c.target.name} 附加 ${dealt} 点真实伤害`);
      }
      return true;
    }),

    // 1536 (神之宣告 [1]): 全属性+{0}，对手存在神印时强化效果翻倍
    1536: after((c, a) => {
      const delta = a[0] * (qilingSacredMarkLayers(c.target) > 0 ? 2 : 1);
      return h.buffAll(c, delta, c.self);
    }),

    // 1532 (神游·浩渺星河 []): 对手无神印则必定致命；对手每有1层神印则随机1项技能PP归零
    1532: {
      hooks: ['outgoing', 'beforeAttack', 'crit', 'afterAttack'],
      apply(c) {
        const layers = qilingSacredMarkLayers(c.target);
        if (c.hook === 'outgoing' || c.hook === 'beforeAttack' || c.hook === 'crit') {
          if (layers === 0) {
            c.sureCrit = true;
            c.mustCrit = true;
            return true;
          }
          return false;
        }
        if (layers <= 0 || !c.target || c.target.hp <= 0) return false;
        const avail = (c.target.moves || []).filter(sl => sl && sl.pp > 0);
        if (!avail.length) return false;
        const picked = sampleWithoutReplacement(avail, Math.min(layers, avail.length), c.random ?? Math.random);
        clearMoveSlotsPp(c.target, picked, c);
        c.log?.(`${c.self.name} 因对手存在 ${layers} 层神印，令 ${c.target.name} ${picked.length} 项技能 PP 归零`);
        return true;
      },
    },

    // 1533 (神游·众生归渺 [350]): 有效命中且 0 < 红伤 < {0} 时，附加 floor(({0} - dealt) * 1.2) 点真实伤害
    1533: after((c, a) => {
      if (c.hit === false || !c.target || c.target.hp <= 0) return false;
      const dealt = c.dealt ?? 0;
      if (!(dealt > 0 && dealt < a[0])) return false;
      const raw = Math.floor((a[0] - dealt) * 1.2);
      if (raw <= 0) return false;
      const dmg = applyTrueDmg(c, c.target, raw);
      c.log?.(`${c.self.name} 攻击伤害低于 ${a[0]}（实际 ${dealt}），对 ${c.target.name} 附加 ${dmg} 点真实伤害`);
      return dmg > 0;
    }),

    // 1534 (神游·众生归渺 []): 随机1个被放逐精灵全技能PP-1，无被放逐精灵则令当前对手全技能PP-1
    1534: after((c) => {
      const foeSide = resolveFoeSide(c);
      const banished = qilingBanishedEnemies(c.state, foeSide);
      if (banished.length > 0) {
        if (isBenchProtected(c.state, foeSide)) {
          c.log?.('场下保护生效，阻止了对手被放逐精灵 PP 减少');
          return false;
        }
        const rng = c.random ?? Math.random;
        const victim = banished[Math.floor(rng() * banished.length)];
        for (const sl of victim.moves || []) {
          if (sl && sl.pp > 0) sl.pp = Math.max(0, sl.pp - 1);
        }
        c.log?.(`${c.self.name} 令被放逐的 ${victim.name} 所有技能 PP 减少 1 点`);
        return true;
      }
      if (c.target && c.target.hp > 0) {
        for (const sl of c.target.moves || []) {
          if (sl && sl.pp > 0) sl.pp = Math.max(0, sl.pp - 1);
        }
        c.log?.(`${c.self.name} 对手无被放逐精灵，令 ${c.target.name} 所有技能 PP 减少 1 点`);
        return true;
      }
      return false;
    }),

    // ==================== #3739 玛洛迪斯 ====================

    // 1296 (逆界灵光 [2, 100]): {0}回合内受到攻击{1}%进入自然庇佑（50%回200 / 30%回300 / 20%回400）
    1296: after((c, a) => {
      h.grantTurn(c.self, 1296, a[0], {spec: {op: 'ziranBiyou', chance: a[1]}});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合自然庇佑触发状态（受攻击 ${a[1]}% 触发）`);
      return true;
    }, '自然庇佑'),

    // 1695 (浩域森罗 [4, 2, 3]): {0}回合内每回合使用技能吃月亮（未满血回1/{1}并等量百分比伤，满血附加1/{2}百分比伤；后手+1）
    1695: after((c, a) => {
      const turns = isMovedLast(c) ? a[0] + 1 : a[0];
      const spec = {
        op: 'haoYuEatMoon',
        healDenom: a[1],
        fullDmgDenom: a[2],
        lastFiredRound: null,
      };
      h.grantTurn(c.self, 1695, turns, {gate: 'skill', born: c.round ?? c.state?.round ?? 0, spec});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合浩域森罗（每回合使用技能吃月亮）`);
      runMetaBatch10ASpecOp(spec, c, h);
      return true;
    }, '浩域森罗'),

    // 2355 (浩域森罗 [4, 10, 3]): {0}回合内对手回合类效果被消除后令对手{1}（混乱）{2}回合（后手+1）
    2355: after((c, a) => {
      const turns = isMovedLast(c) ? a[0] + 1 : a[0];
      h.grantTurn(c.self, 2355, turns, {
        spec: {op: 'onFoeTurnClearedInflict', clientStatus: a[1], statusTurns: a[2]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合浩域森罗（消除对手回合类效果时触发异常）`);
      return true;
    }, '断回合控场'),
  };
}

export const META_BATCH10A_EFFECTS = buildMetaBatch10A(FALLBACK_HELPERS);

registerSpecOps([
  ['puniFoeAtkPercent', [SPEC_OP_PHASES.FOE_ATTACK_PRE]],
  'puniAtkPercent',
  ['gtEveryTurnStatusOrPct', [SPEC_OP_PHASES.MISS, SPEC_OP_PHASES.AFTER_ATTACK]],
  'gtStatusEveryTurn',
  ['ziranBiyou', [SPEC_OP_PHASES.HIT]],
  ['haoYuEatMoon', [SPEC_OP_PHASES.RUN_SPEC]],
  'onFoeTurnClearedInflict',
  'haoYuClearConfuse',
], runMetaBatch10ASpecOp);
