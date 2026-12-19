// Shared / non-core Batch 11A SideEffects (retained after M4-E plugin migration):
// Shared (multi-spirit): 1717, 1747, 1799, 1843, 2240, 2377
// Non-core legacy: 1295, 1444, 1563, 1718
// Exclusive SEs migrated to simulator/spirits/{4444,4258,4644,4921}-*.mjs.
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
  effectiveMaxHpOf,
  hasStatDown,
  hasStatUp,
} from './ops.mjs';
import {STATUS_DEFS, applyStatusResult, engineStatusFromClient, clearStatuses} from '../statuses.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {isActiveEffect} from './spec-op-handlers.mjs';

export const META_BATCH11A_SHAPES = {
  // 1295 (4258 / 零·神庭轰坠): 先出手时挂 turns 回合 191 免疫并反弹异常状态
  1295: 't',
  // 1444 (4644 / 歼灭式·崩解律): 残血威力提升
  1444: '',
  // 1563 (4644 / 歼灭式·崩解律): 自损固定伤害
  1563: 'nnn',
  // 1717 (4258 共享): 对手属性技后下 N 回合攻击伤害减少 flat
  1717: 'ttn',
  // 1718 (4258 / 零·神庭轰坠): 后手增伤
  1718: 'pp',
  // 1747 (4644 共享): 断回合成功免疫下 N 次异常
  1747: 'n',
  // 1799 (4921 共享): 后手概率异常否则次封攻
  1799: 'cDn',
  // 1843 (4444 共享): 造成伤害 > thresh 概率异常
  1843: 'ncD',
  // 2240 (4258 共享): 解除自身异常并提升威力
  2240: 'p',
  // 2377 (4444 共享): 对手每项弱化提升威力
  2377: 'n',
};

export const META_BATCH11A_ARG_SPEC = Object.fromEntries(
  Object.entries(META_BATCH11A_SHAPES).map(([id, shape]) => [Number(id), {count: shape.length, shape}]),
);

const eng = idx => engineStatusFromClient(idx);
const isMovedFirst = c => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isMovedLast = c => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function applyFixedDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.damage === 'function' && typeof c.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'fixed');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, {channel: 'fixed', source: c.self});
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function grantTurnFallback(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  const effect = {
    id, kind: 'turn', turns, hits: fields.hits ?? null, shield: null, bind: fields.bind ?? 'self',
  };
  if (turns == null || fields.countBased) effect.countBased = true;
  if (fields.delay) effect.delay = fields.delay;
  if (fields.gate) effect.gate = fields.gate;
  if (fields.born != null) effect.born = fields.born;
  if (fields.reflectStatus) effect.reflectStatus = true;
  if (fields.spec) effect.spec = fields.spec;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  fighter.effects = fighter.effects.filter(
    e => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
  );
  fighter.effects.push(effect);
  return effect;
}

const FALLBACK_HELPERS = {
  grantTurn(fighter, id, turns, fields = {}) {
    return grantTurnFallback(fighter, id, turns, fields);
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
    const raw = Math.max(0, Math.floor(amount));
    if (!fighter || raw <= 0) return 0;
    if (typeof c.heal === 'function') return c.heal(fighter, raw);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + raw);
    return fighter.hp - before;
  },
};

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return FALLBACK_HELPERS.grantTurn(fighter, id, turns, fields);
}

function huanyuanHasExecImmunityThisTurn(fighter, state) {
  return Boolean(fighter && state && fighter.traitState?.huanyuanExecImmRound === state.round);
}

// ==================== 保留的回合类 spec.op 执行器 ====================

export function runMetaBatch11ASpecOp(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  switch (spec.op) {
    case 'onFoeStatusReduceAtkFlat': {
      if (!target || target.hp <= 0) return false;
      const debuffTurns = spec.debuffTurns ?? 2;
      const reduceFlat = spec.reduceFlat ?? 300;
      grantTurnEffect(h, target, 171701, debuffTurns, {
        delay: 1,
        bind: 'foe',
        spec: {op: 'foeAtkFlatReduce', reduceFlat},
      });
      log(`${self?.name ?? '环·源'} 触发「孤虹流星」，${target.name} 下 ${debuffTurns} 回合造成的攻击伤害减少 ${reduceFlat} 点`);
      return true;
    }
    default:
      return false;
  }
}

// ==================== 保留的技能副作用构建 ====================

export function buildMetaBatch11A(h = FALLBACK_HELPERS) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const skillFx = (apply, label) => (label ? {hooks: ['skillEffect'], label, apply} : {hooks: ['skillEffect'], apply});
  const pow = apply => ({hooks: ['power'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // 1295 (零·神庭轰坠 [turns]): 先出手时挂 turns 回合 191 免疫并反弹异常状态
    1295: after((c, a) => {
      if (!isMovedFirst(c)) return false;
      h.grantTurn(c.self, 191, a[0], {reflectStatus: true, spec: {op: 'reflectStatus'}});
      c.log?.(`${c.self.name} 先出手，获得 ${a[0]} 回合免疫并反弹异常状态`);
      return true;
    }),

    // 1444 (歼灭式·崩解律 []): 残血威力提升
    1444: pow((c) => {
      const ratio = Math.max(0, 1 - (c.self?.hp ?? 0) / Math.max(1, c.self?.maxHp ?? 1));
      c.power = Math.round((c.power ?? 0) * (1 + ratio));
      return ratio > 0;
    }),

    // 1563 (歼灭式·崩解律 [selfCost, fixedDmg, thresh]): hp>=thresh扣selfCost造fixedDmg固伤；不足thresh则hp=0造fixedDmg*2固伤
    1563: after((c, a) => {
      if (!c.self) return false;
      let rawDmg;
      if (c.self.hp >= a[2]) {
        c.self.hp = Math.max(0, c.self.hp - a[0]);
        rawDmg = a[1];
      } else {
        c.self.hp = 0;
        rawDmg = a[1] * 2;
      }
      const dealt = c.target && c.target.hp > 0 ? applyFixedDmg(c, c.target, rawDmg) : 0;
      c.log?.(`${c.self.name} 消耗自身体力，对 ${c.target?.name ?? '对手'} 造成 ${dealt} 点固定伤害`);
      return dealt > 0;
    }),

    // 1717 (孤虹流星 [turns, debuffTurns, reduceFlat]): {0}回合内对手用属性技则下{1}回合攻击伤害减少{2}点
    1717: after((c, a) => {
      h.grantTurn(c.self, 1717, a[0], {
        spec: {op: 'onFoeStatusReduceAtkFlat', debuffTurns: a[1], reduceFlat: a[2]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合属性技减伤压制（触发后对手下 ${a[1]} 回合攻击伤害减少 ${a[2]} 点）`);
      return true;
    }, '属性减攻'),

    // 1718 (零·神庭轰坠 [pct, extraPct]): 后出手时增伤 pct%，对手体力高于自身再 +extraPct%
    1718: out((c, a) => {
      if (!isMovedLast(c)) return false;
      const total = a[0] + ((c.target?.hp ?? 0) > (c.self?.hp ?? 0) ? a[1] : 0);
      return applyOutgoingAmp(c, total);
    }),

    // 1747 (协议IV·解 [charges]): 消除对手回合类效果，成功则免疫下 charges 次异常状态
    1747: skillFx((c, a) => {
      if (!c.target || typeof c.clearRound !== 'function') return false;
      const res = c.clearRound(c.target);
      if (!((res?.cleared ?? 0) > 0)) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
      return grantImmuneStatusCharges(h, c, c.self, 1747, a[0]);
    }),

    // 1799 (八荒极龙赦 / 弑神协议·瞬 [chance, st, hits]): 后出手时 chance% 令对手进入 st，未触发则挂对手下 hits 次攻击技无效
    // 实机抓包口径（match_20261212_211459_09 T22 / 221947_14 T7 / 224055_04 T25→26 / 20261214_211857_19 T7）：
    // 先出手时不触发整句（"未触发"仅作用于后出手分支内部），对手后续攻击技能正常生效。
    1799: after((c, a) => {
      if (!isMovedLast(c)) return false;
      const sid = eng(a[1]);
      const inflicted = Boolean(sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null));
      if (inflicted) return true;
      h.grantTurn(c.self, 1799, null, {
        countBased: true,
        spec: {op: 'blockAttack', chance: 100, actsOn: 'foe', left: a[2]},
      });
      c.log?.(`${c.self.name} 后出手异常未触发，令对手下 ${a[2]} 次使用的攻击技能无效`);
      return true;
    }),

    // 1843 (蔑天行·戾杀 [thresh, chance, st]): 造成伤害 > thresh 时 chance% 令对手进入 st(6=害怕)
    1843: after((c, a) => {
      if (!((c.dealt ?? 0) > a[0])) return false;
      const sid = eng(a[2]);
      if (!sid || !rollStatusChance(c, a[1])) return false;
      return putStatus(c, 'foe', sid, null);
    }),

    // 2240 (源·神庭轰坠 [pct]): 解除自身异常并提升威力 pct%；含 2566 且本回合有执行者伤害免疫时无条件提升威力
    2240: pow((c, a) => {
      const hadStatus = (c.self?.statuses?.length ?? 0) > 0;
      const uncond = (c.move?.SideEffect || []).includes(2566)
        && huanyuanHasExecImmunityThisTurn(c.self, c.state);
      if (hadStatus) {
        clearStatuses(c.self, c, {triggerEnd: true});
        c.log?.(`${c.self.name} 解除了自身全部异常状态`);
      }
      if (hadStatus || uncond) {
        c.power = Math.round((c.power ?? 0) * (1 + a[0] / 100));
        c.log?.(`${c.self.name} 本次攻击威力提升 ${a[0]}%`);
        return true;
      }
      return false;
    }),

    // 2377 (蔑天行·残虐 [perStat]): 对手每有1项能力等级<0，威力+perStat
    2377: pow((c, a) => {
      const count = STAT_KEYS.filter(k => (c.target?.stages?.[k] ?? 0) < 0).length;
      if (count <= 0) return false;
      c.power += count * a[0];
      return true;
    }),
  };
}

export const META_BATCH11A_EFFECTS = buildMetaBatch11A(FALLBACK_HELPERS);

registerRule(RULE_CHANNELS.OUTGOING_FLAT_REDUCE, 'b11a:foeAtkFlatReduce', ({attacker, amount, log}) => {
  let total = 0;
  for (const fx of attacker?.effects || []) {
    if (isActiveEffect(fx) && fx.spec?.op === 'foeAtkFlatReduce') {
      total += Math.max(0, fx.spec.reduceFlat ?? 0);
    }
  }
  if (total > 0 && typeof amount === 'number' && amount > 0) {
    log?.(`${attacker.name} 受「孤虹流星」影响，本次攻击伤害减少 ${total} 点`);
  }
  return total;
}, {priority: 50});

registerSpecOps([
  ['onFoeStatusReduceAtkFlat', [SPEC_OP_PHASES.FOE_STATUS]],
], runMetaBatch11ASpecOp);
