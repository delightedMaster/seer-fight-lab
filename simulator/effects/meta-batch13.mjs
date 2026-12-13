// Meta Batch 13 skill SideEffects (14 effects):
// #4358 杰特洛 (6): 1140, 2349, 547, 1953, 1773, 1772
// #3886 冰魄·柯尔德 (7): 2265, 2268, 1482, 2143, 2266, 914, 1478
// #3507 冥王·苍月影 (1): 1980
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
} from './ops.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {hasLockStatUp, isActiveEffect} from './spec-op-handlers.mjs';
import {
  keerdeAddSushuang,
  keerdeJishaLayers,
  keerdeSushuangOf,
} from '../traits/meta-ops-b13.mjs';

export const META_BATCH13_SHAPES = {
  // #4358 杰特洛 (5 + 1772 for old fifth)
  1140: 'tD',   // {0}回合内对手使用攻击技能则{1} (27933: [3, 0] -> 3t foe attack => 麻痹)
  2349: '',     // 对手处于能力下降状态时先制+3 (38358)
  547:  'Dt',   // 使敌我双方同时{0}{1}回合 (38358: [35, 4] -> 超频 4t)
  1953: 'p',    // 对手处于能力下降状态则威力提升{0}% (38358: [60])
  1773: 'n',    // 附加双方能力下降等级总和X{0}的固定伤害 (38358: [70])
  1772: 'n',    // 附加对手能力下降等级总和X{0}的固定伤害 (35814: [50])
  // #3886 冰魄·柯尔德 (7)
  2265: '',     // 自身拥有1道寂杀之魄时无视自身能力下降，2道无视护盾，3道无视伤害限制 (37811)
  2268: 'nnn',  // 连续攻击对手{0}次，对手每有{1}点肃霜之禁额外攻击{2}次，自身处于能力提升状态时效果翻倍 (37809: [90, 50, 10])
  1482: 'cD',   // {0}%令对手{1}，未触发则吸取对手能力提升状态 (28973: [100, 15], 26780: [80, 15])
  2143: '',     // 无视自身负先制等级 (37810)
  2266: 'p',    // 为对手附加自身攻击值{0}%的肃霜之禁 (37810: [15])
  914:  'Dtc',  // 若对手处于{0}状态则{1}回合内{2}%令对手使用的技能无效 (37810: [5, 1, 100])
  1478: 't',    // 下{0}回合令对手无法主动切换精灵 (26781: [2])
  // #3507 冥王·苍月影 (1)
  1980: 'nt',   // 造成的攻击伤害若低于{0}则{1}回合内免疫并反弹自身受到的异常状态 (36574: [280, 2])
};

const eng = (idx) => engineStatusFromClient(idx);

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safeRollStatusChance(c, baseChance, opts) {
  return rollStatusChance(safeStatusCtx(c), baseChance, opts);
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function fallbackGrantTurn(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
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
  if (fields.reflectStatus) effect.reflectStatus = true;
  fighter.effects = fighter.effects.filter((e) => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return fallbackGrantTurn(fighter, id, turns, fields);
}

function applyChanneledDamageSafe(c, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof c?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof c.applyPink === 'function') && (!needTrue || typeof c.applyTrue === 'function')) {
      return applyChanneledDamage(c, target, amt, channel);
    }
    return c.damage(target, amt, {channel, source: c.self});
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function stealFoeUpSafe(h, c) {
  if (!c?.target || !c?.self) return false;
  if (h?.applyStageVector) {
    const got = takeFoeUp({...c, h});
    return Object.keys(got).length > 0;
  }
  if (hasLockStatUp(c.target)) {
    c.log?.(`${c.target.name} 的能力提升受到保护，无法被吸取`);
    return false;
  }
  let stolenCount = 0;
  for (const k of STAT_KEYS) {
    const v = c.target.stages?.[k] ?? 0;
    if (v > 0) {
      c.target.stages[k] = 0;
      if (!c.canStage || c.canStage(c.self, v)) addStage(c.self, k, v);
      stolenCount += 1;
    }
  }
  if (stolenCount > 0) {
    c.log?.(`${c.self.name} 吸取了 ${c.target.name} 的能力提升`);
    return true;
  }
  return false;
}

function negativeStageTotal(fighter) {
  if (!fighter) return 0;
  let total = 0;
  for (const k of STAT_KEYS) {
    total += Math.max(0, -(fighter.stages?.[k] ?? 0));
  }
  return total;
}

function hasAnyStageDown(fighter) {
  return STAT_KEYS.some((k) => (fighter?.stages?.[k] ?? 0) < 0);
}

function hasAnyStageUp(fighter) {
  return STAT_KEYS.some((k) => (fighter?.stages?.[k] ?? 0) > 0);
}

// ==================== Exported Spec-op Runner ====================

/**
 * Runtime interpreter for Batch 13 spec.ops:
 * - `onFoeAttackInflictStatus` (1140): holder's foe uses an attack move -> inflict status on the foe.
 */
export function runMetaBatch13SpecOp(spec, ctx, h = null) {
  if (!spec || !ctx) return {handled: false};

  if (spec.op === 'onFoeAttackInflictStatus') {
    const holder = ctx.self;
    const attacker = ctx.target ?? ctx.foe;
    if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0) {
      return {handled: true, triggered: false, inflicted: 0};
    }
    const sid = spec.statusId ?? null;
    const statusCtx = safeStatusCtx({...ctx, self: holder, target: attacker});
    const inflicted = sid != null ? safePutStatus(statusCtx, 'foe', sid, null) : false;
    if (inflicted) {
      ctx.log?.(`${holder.name} 触发反制光环，令使用攻击技能的 ${attacker.name} 陷入异常状态`);
    }
    return {handled: true, triggered: inflicted, inflicted: inflicted ? 1 : 0};
  }

  return {handled: false};
}

/** Effect 1140: trigger `onFoeAttackInflictStatus` auras on `holder` after foe uses an attack move. */
export function tryHandle1140OnFoeAttack(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeAttackInflictStatus') continue;
    const res = runMetaBatch13SpecOp(fx.spec, {
      ...(ctx || {}),
      self: holder,
      target: attacker,
      foe: attacker,
    });
    if (res.triggered) fired = true;
  }
  return fired;
}

// ==================== Effect Definitions (14 Effects) ====================

function createMetaBatch13Effects(h = null) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});

  return {
    // ==================== #4358 杰特洛 (6) ====================

    // 1140: {0}回合内对手使用攻击技能则{1}
    1140: after((c, a) => {
      if (!c.self) return false;
      const [turns, stIdx] = a;
      grantTurnEffect(h, c.self, 1140, turns, {
        bind: 'self',
        spec: {op: 'onFoeAttackInflictStatus', statusId: eng(stIdx)},
      });
      c.log?.(`${c.self.name} ${turns} 回合内对手使用攻击技能则陷入异常状态`);
      return true;
    }, '敌攻后附异常光环'),

    // 2349: 对手处于能力下降状态时先制+3
    2349: {
      hooks: ['priority'],
      label: '敌能力下降时先制+3',
      apply(c) {
        if (!hasAnyStageDown(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 3;
        return true;
      },
    },

    // 547: 使敌我双方同时{0}{1}回合
    547: after((c, a) => {
      if (!c.self || !c.target) return false;
      const sid = eng(a[0]);
      const turns = a[1];
      if (sid == null) return false;
      const selfOk = c.self.hp > 0 ? safePutStatus(c, 'self', sid, turns) : false;
      const foeOk = c.target.hp > 0 ? safePutStatus(c, 'foe', sid, turns) : false;
      return selfOk || foeOk;
    }, '双方同时附异常'),

    // 1953: 对手处于能力下降状态则威力提升{0}%
    // Same hook as 1439 in conditional-stage.mjs: hooks ['outgoing'] + applyOutgoingAmp.
    1953: {
      hooks: ['outgoing'],
      label: '敌能力下降时增伤',
      apply(c, a) {
        if (!hasAnyStageDown(c.target)) return false;
        return applyOutgoingAmp(c, a[0]);
      },
    },

    // 1773: 附加双方能力下降等级总和X{0}的固定伤害
    1773: after((c, a) => {
      if (c.hit === false || !c.target || c.target.hp <= 0) return false;
      const total = negativeStageTotal(c.self) + negativeStageTotal(c.target);
      if (total <= 0) return false;
      const amt = total * a[0];
      if (!(amt > 0)) return false;
      const dealt = applyChanneledDamageSafe(c, c.target, amt, 'fixed');
      c.log?.(`${c.self.name} 按双方能力下降等级总和 ${total} 附加 ${dealt} 点固定伤害`);
      return dealt > 0;
    }, '按双方能力下降总和附固定伤害'),

    // 1772: 附加对手能力下降等级总和X{0}的固定伤害
    1772: after((c, a) => {
      if (c.hit === false || !c.target || c.target.hp <= 0) return false;
      const total = negativeStageTotal(c.target);
      if (total <= 0) return false;
      const amt = total * a[0];
      if (!(amt > 0)) return false;
      const dealt = applyChanneledDamageSafe(c, c.target, amt, 'fixed');
      c.log?.(`${c.self.name} 按对手能力下降等级总和 ${total} 附加 ${dealt} 点固定伤害`);
      return dealt > 0;
    }, '按对手能力下降总和附固定伤害'),

    // ==================== #3886 冰魄·柯尔德 (7) ====================

    // 2265: 自身拥有1道寂杀之魄时无视自身能力下降，2道无视护盾，3道无视伤害限制
    // Skill-effect outgoing hook (cf. 2079 ignoreShield / 697 ignoreDamageCap in registry.mjs);
    // `modifyOutgoing` is the trait hook name and is listed for parity with the spec.
    2265: {
      hooks: ['outgoing', 'modifyOutgoing'],
      label: '寂杀之魄无视自身下降/护盾/伤害限制',
      apply(c) {
        const layers = keerdeJishaLayers(c.self);
        if (layers >= 1) c.ignoreSelfDown = true;
        if (layers >= 2) c.ignoreShield = true;
        if (layers >= 3) {
          c.ignoreDamageCap = true;
          c.ignoreDamageLimit = true;
        }
        return layers >= 1;
      },
    },

    // 2268: 连续攻击对手{0}次，对手每有{1}点肃霜之禁额外攻击{2}次，自身处于能力提升状态时效果翻倍
    2268: {
      hooks: ['hitCount'],
      label: '按肃霜之禁追加连击次数',
      apply: () => true,
      hitCount(args, _rand, _prio, self, target) {
        const [baseHits, step, perStep] = args;
        const ss = target ? keerdeSushuangOf(target) : 0;
        let hits = baseHits + Math.floor(ss / Math.max(1, step)) * perStep;
        const selfUp = hasAnyStageUp(self);
        if (selfUp) hits *= 2;
        return Math.max(1, hits);
      },
    },

    // 1482: {0}%令对手{1}，未触发则吸取对手能力提升状态
    1482: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      const [chance, stIdx] = a;
      const sid = eng(stIdx);
      let inflicted = false;
      if (sid != null && safeRollStatusChance(c, chance)) {
        inflicted = safePutStatus(c, 'foe', sid, null);
      }
      if (inflicted) return true;
      return stealFoeUpSafe(h, c);
    }, '概率异常未触发则吸取能力提升'),

    // 2143: 无视自身负先制等级
    2143: {
      hooks: ['priority'],
      label: '无视自身负先制',
      apply(c) {
        c.ignoreNegativePriority = true;
        return true;
      },
    },

    // 2266: 为对手附加自身攻击值{0}%的肃霜之禁
    2266: after((c, a) => {
      if (c.hit === false || !c.target || c.target.hp <= 0) return false;
      const add = Math.floor((c.self?.stats?.atk ?? 0) * a[0] / 100);
      if (!(add > 0)) return false;
      keerdeAddSushuang(c.target, add, c.log);
      return true;
    }, '按自身攻击附加肃霜之禁'),

    // 914: 若对手处于{0}状态则{1}回合内{2}%令对手使用的技能无效
    // Existing any-skill block op is `blockAnySkill` (meta-batch11a consumeBlockAnySkill,
    // read by engine.mjs); turn-based expiry comes from the turn effect itself.
    914: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      const [stIdx, turns, chance] = a;
      const sid = eng(stIdx);
      if (sid == null) return false;
      if (!(c.target.statuses || []).some((s) => s.id === sid)) return false;
      grantTurnEffect(h, c.target, 914, turns, {
        bind: 'foe',
        spec: {op: 'blockAnySkill', chance},
      });
      c.log?.(`${c.target.name} 处于指定异常状态，${turns} 回合内使用的技能无效`);
      return true;
    }, '敌带指定异常则封其技能'),

    // 1478: 下{0}回合令对手无法主动切换精灵
    1478: after((c, a) => {
      if (!c.self || !c.target) return false;
      const [turns] = a;
      grantTurnEffect(h, c.target, 1478, turns, {
        bind: 'foe',
        spec: {op: 'switchBlock'},
      });
      c.log?.(`${c.target.name} ${turns} 回合内无法主动切换精灵`);
      return true;
    }, '令对手无法主动切换精灵'),

    // ==================== #3507 冥王·苍月影 (1) ====================

    // 1980: 造成的攻击伤害若低于{0}则{1}回合内免疫并反弹自身受到的异常状态
    // Attack damage is read from `c.dealt` (same field as 1843-style thresholds in
    // conditional-triggered.mjs / meta-batch10a.mjs).
    1980: after((c, a) => {
      if (!c.self || c.hit === false) return false;
      const dealt = c.dealt ?? c.attackDamage ?? 0;
      if (!(dealt < a[0])) return false;
      grantTurnEffect(h, c.self, 191, a[1], {
        reflectStatus: true,
        spec: {op: 'reflectStatus'},
      });
      c.log?.(`${c.self.name} 造成的攻击伤害低于 ${a[0]}，${a[1]} 回合内免疫并反弹受到的异常状态`);
      return true;
    }, '低伤免疫并反弹异常状态'),
  };
}

export function buildMetaBatch13(h) {
  return createMetaBatch13Effects(h);
}

export const META_BATCH13_EFFECTS = createMetaBatch13Effects(null);

registerSpecOps([
  ['onFoeAttackInflictStatus', [SPEC_OP_PHASES.FOE_ATTACK]],
], runMetaBatch13SpecOp);
