/**
 * Shared Multi-Spirit Skill SideEffects (`simulator/effects/meta-shared.mjs`).
 *
 * Rule: Single-file spirit plugins (`simulator/spirits/<id>-<slug>.mjs`) MUST only register
 * `SideEffect` IDs exclusive to that spirit. Any `SideEffect` shared by >= 2 spirits in
 * `simulator/meta-top20.json` belongs here (or in the core `simulator/effects/conditional*.mjs`
 * modules) so spirit plugins never secretly depend on another spirit plugin's load order.
 */

import { putStatus } from './conditional-status.mjs';
import { clearStatuses, engineStatusFromClient } from '../statuses.mjs';
import { reverseStatDowns } from '../kernel/stage-pipeline.mjs';
import { setFighterType } from '../kernel/type-pipeline.mjs';
import { SPEC_OP_PHASES, registerSpecOps } from '../kernel/spec-op-registry.mjs';
import { applyChanneledDamage, breakShield, effectiveMaxHpOf } from './ops.mjs';

export const META_SHARED_SHAPES = {
  // 55: 3847 魂帝·天循道 / 15技能共享 — {0}回合内，自身与对方反转战斗时属性
  55: 't',
  // 547: 4358 杰特洛 / 4633 腐坏幽魔·克劳里菲 — 使敌我双方同时{0}{1}回合
  547: 'Dt',
  // 613: 多精灵共享 — {0}回合内自身令对手使用的{1}系攻击技能无效
  613: 'tn',
  // 733: 4766 灭战神决·盖亚 / 4500 武心婵 / 多精灵共享 — 反转自身能力下降，成功则令对手陷入{0}
  733: 'D',
  // 816: 4186 镇世·乔特鲁德 / 多精灵共享 — 免疫下{0}次攻击伤害并反弹等量体力扣除
  816: 'n',
  // 1083: 4971 黄月英 / 4661 / 4358 / 4633 — 若后出手则消除对手回合类效果
  1083: '',
  // 1165: 3788 混元天尊 / 4586 空元行者 / 3407 格劳恩斯 — N 回合内受攻击后令对手下 M 回合属性技能无效
  1165: 'tt',
  // 1215: 3788 混元天尊 / 3414 混沌魔君索伦森 — 消除对手护盾护罩，成功则对手全属性-N（低血翻倍）
  1215: 'd',
  // 1284: 4971 黄月英 / 4444 / 4358 — 先出手时使对手{0}回合属性技能无效
  1284: 't',
  // 1508: 4749 对神兵器肯扎特 / 4355 终末大天使 — 先出手时无视攻击免疫效果
  1508: '',
  // 1531: 4186 镇世·乔特鲁德 / 多精灵共享 — {0}回合内每次使用技能附加{1}(%/点)真实/固定伤害
  1531: 'tnn',
  // 1663: 4800 无极圣武 / 9技能共享 — 击败对手则对方下只出场精灵随机损失{0}点PP
  1663: 'n',
  // 1669: 4186 镇世·乔特鲁德 / 多精灵共享 — 全属性+{0}，己方每存活1只额外{1}%概率翻倍
  1669: 'dc',
  // 1886: 13311 圣光灵神SP / 4732 闪光皮神 — {0}回合内若自身回合类效果被消除则对手下{1}回合造成的攻击伤害额外减少{2}%
  1886: 'ttp',
  // 2093: 4942 极度冰凌·阿克希亚 / 4586 空元行者 / 3407 格劳恩斯 — {0}回合内用技吸取1/{1}（低1/{2}翻倍），未掉血则{3}回合降疗{4}%/封回血
  2093: 'tfftp',
  // 2158: 4761 琉梦 / 3886 冰魄·柯尔德 — 解除自身所处的异常状态，解除成功令对手{0}
  2158: 'D',
  // 2302: 4761 琉梦 / 4840 霞冠·星礼 — 对手每有1个技能PP值小于3先制+1
  2302: '',
  // 2482: 4971 黄月英 / 3407 格劳恩斯 — 解除自身所处的异常状态，每解除{0}项恢复自身最大体力的{1}%
  2482: 'np',
};

const after = fn => ({hooks: ['afterAttack'], apply: fn});
const skillFx = fn => ({hooks: ['skillEffect'], apply: fn});

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

export function buildMetaShared(h) {
  return {
    // 55: {0}回合内，自身与对方反转战斗时属性（Boss有效，如 33206 魂之秘法：实机 4/4 场令对手变为自身系别 90，自身系别不变）
    55: after((c, _a) => {
      if (!c.self || !c.target || !c.state) return false;
      const selfType = Number(c.self.type ?? 0);
      const targetType = Number(c.target.type ?? 0);
      if (!(selfType > 0) || !(targetType > 0) || selfType === targetType) return false;
      const r1 = setFighterType(c.state, c.target, selfType, { source: c.self, temp: true, log: c.log });
      if (!r1.blocked) {
        c.log?.(`${c.target.name} 的战斗属性被 ${c.self.name} 改为系别 ${selfType}`);
        return true;
      }
      return false;
    }),
    547: after((c, a) => {
      if (!c.self || !c.target) return false;
      const sid = engineStatusFromClient(a[0]);
      const turns = a[1];
      if (sid == null) return false;
      const ctx = safeStatusCtx(c);
      const selfOk = c.self.hp > 0 ? putStatus(ctx, 'self', sid, turns) : false;
      const foeOk = c.target.hp > 0 ? putStatus(ctx, 'foe', sid, turns) : false;
      return selfOk || foeOk;
    }),
    1165: after((c, a) => {
      h.grantTurn(c.self, 1165, a[0], {
        spec: {op: 'onFoeAttackBlockStatus', blockTurns: a[1]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内受攻击后令对手下 ${a[1]} 回合属性技能无效`);
    }),
    1215: after((c, a) => {
      // 仅消除对手护盾，保留护罩（barrier）
      const clearedShield = breakShield(c.target, c.self, c);
      if (clearedShield > 0) {
        const mult = c.self.hp < c.target.hp ? 2 : 1;
        h.buffAll(c, -a[0] * mult, c.target);
      }
    }),
    613: after((c, a) => {
      h.grantTurn(c.self, 613, a[0], {spec: {op: 'blockAttackByType', typeId: a[1], actsOn: 'foe'}});
      c.log(`${c.self.name} ${a[0]} 回合内令对手使用的系别 ${a[1]} 攻击技能无效`);
      return true;
    }),
    733: after((c, a) => {
      const { changed } = reverseStatDowns(c, c.self, { respectLock: true });
      if (!changed) return;
      c.log(`${c.self.name} 反转了自身能力下降状态`);
      const sid = engineStatusFromClient(a[0]);
      if (sid) putStatus(c, 'foe', sid, null);
    }),
    816: after((c, a) => {
      c.grantAttackDamageImmune(c.self, {hits: a[0]});
      h.grantTurn(c.self, 816, null, {hits: a[0], spec: {op: 'reflectAttackExact', channel: 'direct'}});
      c.log(`${c.self.name} 免疫下 ${a[0]} 次攻击伤害并反弹等量体力扣除`);
    }),
    1083: skillFx((c) => {
      if (c.movedFirst !== false) return false;
      const {cleared} = c.clearRound(c.target);
      if (cleared > 0) c.log(`${c.self.name} 后出手消除 ${c.target.name} 回合类效果`);
      return cleared > 0;
    }),
    1284: after((c, a) => {
      if (c.movedFirst !== true) return false;
      h.grantTurn(c.target, 1284, a[0], {spec: {op: 'blockStatus', chance: 100}});
      c.log(`${c.target.name} ${a[0]} 回合内属性技能无效`);
      return true;
    }),
    1508: {
      hooks: ['beforeAttack'],
      apply(c) {
        const movedFirst = c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true;
        if (!movedFirst) return false;
        c.ignoreAttackImmune = true;
        c.log?.(`${c.self?.name ?? '自身'} 先出手，本次攻击无视攻击免疫效果`);
        return true;
      },
    },
    1531: after((c, a) => {
      if (a[2] === 1) {
        h.grantTurn(c.self, 1531, a[0], {spec: {op: 'customSkillAura', kind: 'percentTrueDmg', pct: a[1]}});
        c.log(`${c.self.name} ${a[0]} 回合内使用技能附加自身最大体力 ${a[1]}% 真实伤害`);
      } else {
        h.grantTurn(c.self, 1531, a[0], {spec: {op: 'customSkillAura', kind: 'fixedDmg', amount: a[1]}});
        c.log(`${c.self.name} ${a[0]} 回合内使用技能附加 ${a[1]} 点固定伤害`);
      }
    }),
    1663: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const idx = c.state.fighters?.indexOf(c.target) ?? -1;
        const foeSide = idx >= 0 ? idx : (c.side != null ? 1 - c.side : -1);
        if (foeSide >= 0) {
          const ss = ensureSideState(c.state, foeSide);
          const loss = a[0] || 5;
          ss.nextSwitchInPpLoss = (ss.nextSwitchInPpLoss ?? 0) + loss;
          c.log(`${c.self.name} 击败对手，对手下只登场精灵将额外损失随机 ${loss} 点技能 PP`);
        }
      }
    }),
    1669: after((c, a) => {
      const alive = c.self.teamAlive ?? 1;
      const dbl = c.random() * 100 < Math.min(100, alive * a[1]);
      h.buffAll(c, dbl ? a[0] * 2 : a[0], c.self);
    }),
    1886: after((c, a) => {
      h.grantTurn(c.self, 1886, a[0], {
        spec: {op: 'onRoundClearedReduceAtk', turns: a[1], pct: a[2]},
      });
      c.log(`${c.self.name} 获得 ${a[0]} 回合回合效果保护：若被消除则对手下 ${a[1]} 回合攻击伤害额外减少 ${a[2]}%`);
      return true;
    }),
    2093: after((c, a) => {
      const spec = {
        op: 'onUseSkillDrainOrHealBlock',
        denom: a[1],
        lowDenom: a[2],
        blockTurns: a[3],
        blockPct: a[4],
      };
      if (typeof h.skillGate === 'function') h.skillGate(c, 2093, a[0], spec);
      else h.grantTurn(c.self, 2093, a[0], {gate: 'skill', born: c.round, spec});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合用技吸血光环（吸取对手 1/${a[1]} 最大体力，低 1/${a[2]} 翻倍，未掉血则 ${a[3]} 回合封回血）`);
      return true;
    }),
    2158: after((c, a) => {
      if (!c.self?.statuses?.length) return false;
      clearStatuses(c.self, c);
      c.log?.(`${c.self.name} 解除了自身全部异常状态`);
      const sid = engineStatusFromClient(a[0]);
      if (sid != null && c.target && c.target.hp > 0) {
        putStatus(safeStatusCtx(c), 'foe', sid, null);
      }
      return true;
    }),
    2302: {
      hooks: ['priority'],
      apply(c) {
        const lowPp = (c.target?.moves || []).filter((m) => m && (m.pp ?? 0) < 3).length;
        if (lowPp <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + lowPp;
        return true;
      },
    },
    2482: after((c, a) => {
      const cnt = c.self.statuses?.length ?? 0;
      if (cnt <= 0) return false;
      clearStatuses(c.self, c);
      const steps = Math.floor(cnt / Math.max(1, a[0]));
      const amt = Math.floor((c.self.maxHp * (steps * a[1])) / 100);
      const gained = amt > 0 ? h.skillHeal(c, c.self, amt) : 0;
      c.log(`${c.self.name} 解除 ${cnt} 项异常，恢复 ${gained} 点体力`);
      return true;
    }),
  };
}

function grantTurnFallback(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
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
    (e) => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
  );
  fighter.effects.push(effect);
  return effect;
}

function runMetaSharedSpecOp(spec, ctx, h = null) {
  if (spec?.op !== 'onUseSkillDrainOrHealBlock' || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = { ...ctx, self, target, foe: target, log, random };
  const round = ctx.state?.round ?? ctx.round ?? 0;
  if (round > 0 && spec.lastFiredRound === round) return false;
  if (round > 0) spec.lastFiredRound = round;
  const denom = Math.max(1, spec.denom ?? 3);
  const lowDenom = Math.max(1, spec.lowDenom ?? 2);
  const doubled = self.hp * lowDenom < self.maxHp;
  const amt = Math.max(0, Math.floor(((target.maxHp ?? 0) * (doubled ? 2 : 1)) / denom));
  const foeHpBefore = target.hp;
  let removed = 0;
  let gained = 0;
  if (amt > 0) {
    if (h?.skillDrain) {
      const res = h.skillDrain(safeCtx, target, amt, 'percent');
      h.logDrain?.(safeCtx, res.removed, res.gained);
      removed = res.removed;
      gained = res.gained;
    } else {
      removed = typeof safeCtx.damage === 'function' && typeof safeCtx.applyPink === 'function'
        ? applyChanneledDamage(safeCtx, target, amt, 'percent')
        : (typeof safeCtx.damage === 'function'
          ? safeCtx.damage(target, amt, { channel: 'percent', source: self })
          : Math.min(target.hp, amt));
      if (typeof safeCtx.damage !== 'function') target.hp = Math.max(0, target.hp - removed);
      gained = h?.skillHeal
        ? h.skillHeal(safeCtx, self, amt)
        : (typeof safeCtx.heal === 'function'
          ? safeCtx.heal(self, amt)
          : (() => {
            const cap = effectiveMaxHpOf(self);
            const before = self.hp;
            self.hp = Math.min(cap, self.hp + amt);
            return self.hp - before;
          })());
      log(`${self.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
    }
  }
  if (target.hp >= foeHpBefore && target.hp > 0) {
    const blockTurns = Math.max(1, spec.blockTurns ?? 2);
    const blockPct = spec.blockPct ?? 100;
    const blockSpec = { op: 'healReduce', pct: blockPct, ignoreClearFoeRound: true };
    if (h?.grantTurn) h.grantTurn(target, 209301, blockTurns, { bind: 'foe', spec: blockSpec });
    else grantTurnFallback(target, 209301, blockTurns, { bind: 'foe', spec: blockSpec });
    log(`${target.name} 吸取后体力未减少，${blockTurns} 回合内${blockPct >= 100 ? '无法恢复体力' : `恢复效果降低 ${blockPct}%`}`);
    return true;
  }
  return removed > 0 || gained > 0;
}

registerSpecOps([
  ['onUseSkillDrainOrHealBlock', [SPEC_OP_PHASES.RUN_SPEC]],
], runMetaSharedSpecOp);
