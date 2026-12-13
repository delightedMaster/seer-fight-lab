// Meta Batch 9A skill SideEffects:
// 灵巢之主·索杰德尔 (4599): 1686, 2106, 1779, 2107, 1952, 2006, 2108
// 混沌魔君索伦森 (3414): 1216, 1217, 1133, 1130, 1131
// 芳馨·茉蕊儿觉醒 (3613): 2122, 1726, 2124, 1867, 2123, 1680, 1109
import {
  STAT_KEYS, applyChanneledDamage, applyOutgoingAmp, clearStageSign, hasStatDown, hasStatUp,
} from './ops.mjs';
import {STATUS_DEFS, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {reverseFoeUp, takeFoeUp} from './conditional-stage.mjs';
import {hasLockStatUp} from './spec-op-handlers.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {
  moruierCores,
  setSuojie2108Buff,
  shiftSuojieMingHun,
  swapSuojieMingHun,
} from '../traits/meta-ops-b9a.mjs';

export const META_BATCH9A_SHAPES = {
  // 灵巢之主·索杰德尔 (4599)
  1686: 'pp',
  2106: 'f',
  1779: 'nf',
  2107: 'n',
  1952: 'cD',
  2006: '',
  2108: 'nn',
  // 混沌魔君索伦森 (3414)
  1216: '',
  1217: 'n',
  1133: 'nn',
  1130: 'n',
  1131: 'nnnn',
  // 芳馨·茉蕊儿觉醒 (3613)
  2122: 'nn',
  1726: 'tnn',
  2124: 'c',
  1867: 'f',
  2123: 'f',
  1680: 'n',
  1109: 'tf',
};

const eng = idx => engineStatusFromClient(idx);
const roll = (c, p) => c.random() * 100 < p;

function resolveFoeSide(c) {
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target);
  return idx === 0 || idx === 1 ? idx : -1;
}

export function buildMetaBatch9A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // ==================== 灵巢之主·索杰德尔 (4599) ====================

    // 1686: 先出手时伤害提升{0}%，若对手当前体力高于自身则额外提升{1}%（均加算）
    1686: out((c, a) => {
      if (c.turnIndex !== 0) return false;
      const pct = a[0] + (c.target && c.target.hp > c.self.hp ? a[1] : 0);
      if (pct <= 0) return false;
      applyOutgoingAmp(c, pct);
      c.log?.(`${c.self.name} 先出手攻击伤害提升 ${pct}%`);
      return true;
    }),

    // 2106: 命起+1、魂落-1；若命起>魂落，吃月亮（回复1/{0}最大体力并按实际缺失上限造成等量百分比伤害）
    2106: after((c, a) => {
      const {mq, hl} = shiftSuojieMingHun(c.self, +1, c.log);
      if (mq > hl) {
        const amt = Math.floor(c.self.maxHp / a[0]);
        const missing = Math.max(0, c.self.maxHp - c.self.hp);
        const cap = Math.min(missing, amt);
        const gained = h.skillHeal(c, c.self, amt);
        let dealt = 0;
        if (cap > 0 && c.target && c.target.hp > 0) {
          dealt = applyChanneledDamage(c, c.target, cap, 'percent');
        }
        c.log?.(`${c.self.name} 命起(${mq}) > 魂落(${hl})，恢复 ${gained} 点体力并造成 ${dealt} 点百分比伤害`);
      }
      return true;
    }),

    // 1779: 对手下{0}次切换精灵时，吸取其1/{1}最大体力
    1779: after((c, a) => {
      const foeSide = resolveFoeSide(c);
      if (!c.state || (foeSide !== 0 && foeSide !== 1)) return false;
      if (!c.state.sideState) c.state.sideState = [{}, {}];
      if (!c.state.sideState[foeSide]) c.state.sideState[foeSide] = {};
      c.state.sideState[foeSide].switchDrainCharges = {left: a[0], denom: a[1]};
      c.log?.(`${c.self.name} 布置切宠吸体陷阱（剩余 ${a[0]} 次，吸取 1/${a[1]} 最大体力）`);
      return true;
    }),

    // 2107: 魂落+1、命起-1；若魂落>命起，消逝对手全部已阵亡精灵，无目标可消逝则造成{0}点轮回系(224)属性直接伤害
    2107: after((c, a) => {
      const {mq, hl} = shiftSuojieMingHun(c.self, -1, c.log);
      if (hl > mq) {
        const foeSide = resolveFoeSide(c);
        let vanishedCnt = 0;
        const team = (foeSide >= 0 && Array.isArray(c.state?.teams?.[foeSide]))
          ? c.state.teams[foeSide]
          : (c.target ? [c.target] : []);
        for (const m of team) {
          if (m && m.hp <= 0 && !m.vanished) {
            m.vanished = true;
            vanishedCnt++;
          }
        }
        const foeSs = foeSide >= 0 ? c.state?.sideState?.[foeSide] : null;
        if (foeSs) {
          if (foeSs.jinzuAlive === false && !foeSs.jinzuVanished) {
          foeSs.jinzuVanished = true;
          for (const m of c.state.teams?.[foeSide] ?? [c.target]) if (m.traitState?.['qiao:jinzu']) m.traitState['qiao:jinzu'].v = 1;
            vanishedCnt++;
          }
          if (foeSs.xuanyuanAlive === false && !foeSs.xuanyuanVanished) {
          foeSs.xuanyuanVanished = true;
          for (const m of c.state.teams?.[foeSide] ?? [c.target]) if (m.traitState?.['qiao:xuanyuan']) m.traitState['qiao:xuanyuan'].v = 1;
            vanishedCnt++;
          }
        }
        if (vanishedCnt > 0) {
          c.log?.(`${c.self.name} 魂落(${hl}) > 命起(${mq})，令对方 ${vanishedCnt} 只已阵亡精灵消逝`);
        } else if (c.target && c.target.hp > 0) {
          const eff = typeof c.effectiveness === 'function' ? c.effectiveness(224, c.target.type) : 1;
          const dmg = Math.floor(a[0] * eff);
          if (dmg > 0) {
            const dealt = c.damage(c.target, dmg, {channel: 'attribute', source: c.self, moveType: 224});
            c.log?.(`${c.self.name} 对方无阵亡精灵可消逝，造成 ${dealt} 点轮回系属性直接伤害（克制倍率 ${eff}）`);
          }
        }
      }
      return true;
    }),

    // 1952: 无视对手能力提升；若对手处于能力提升状态则{0}%令对手{1}（沉默）
    1952: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          c.ignoreFoeUp = true;
          return true;
        }
        if (!c.target || c.target.hp <= 0 || !hasStatUp(c.target)) return false;
        const sid = eng(a[1]);
        if (!sid || !rollStatusChance(c, a[0])) return false;
        return putStatus(c, 'foe', sid, null);
      },
    },

    // 2006: 未命中或技能失效时，获得1次可穿盔攻击免疫（成功抵挡时令对手全属性+1）
    2006: {
      hooks: ['voided', 'miss'],
      apply(c) {
        if (!c.self || c.self.hp <= 0) return false;
        if (!Array.isArray(c.self.effects)) c.self.effects = [];
        c.self.effects = c.self.effects.filter(e => e.id !== 2006);
        c.self.effects.push({
          id: 2006, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', countBased: true,
          spec: {op: 'attackImmune', onSuccessFoeAllUp: 1},
        });
        c.log?.(`${c.self.name} 技能失效/未命中，免疫下 1 次攻击（抵挡成功时对手全属性 +1）`);
        return true;
      },
    },

    // 2108: 互换命起与魂落；未击败对手则按互换后的命起/魂落赋予下次攻击威力+{0}*mq、先制+{1}*hl
    2108: after((c, a) => {
      const {mq, hl} = swapSuojieMingHun(c.self, c.log);
      if (c.target && c.target.hp > 0) {
        const powerAdd = a[0] * mq;
        const prioAdd = a[1] * hl;
        setSuojie2108Buff(c.self, powerAdd, prioAdd);
        c.log?.(`${c.self.name} 未击败对手，下次攻击威力 +${powerAdd}、先制 +${prioAdd}`);
      }
      return true;
    }),

    // ==================== 混沌魔君索伦森 (3414) ====================

    // 1216: 反转对手能力提升状态，反转成功则恢复自身全部体力与全部技能PP
    1216: after((c) => {
      const flipped = reverseFoeUp({...c, h});
      if (!Object.keys(flipped).length) return false;
      const gained = h.skillHeal(c, c.self, c.self.maxHp);
      for (const sl of c.self.moves || []) {
        if (sl.maxPp != null) sl.pp = sl.maxPp;
      }
      c.log?.(`${c.self.name} 反转对手强化成功，恢复全部体力（+${gained}）与全部技能 PP`);
      return true;
    }),

    // 1217: 消除对手能力提升状态，消除成功则对手下{0}次攻击技能无效（绑定双方）
    1217: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (!hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) return false;
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(c.target, 'up')) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
      procStatUpClearedAuras(c.target, c.self, count, c);
      if (c.target.hp > 0) {
        if (!Array.isArray(c.target.effects)) c.target.effects = [];
        c.target.effects = c.target.effects.filter(e => e.id !== 1217);
        c.target.effects.push({
          id: 1217, kind: 'turn', turns: null, hits: a[0], shield: null, bind: 'foe', countBased: true,
          spec: {op: 'blockAttack', boundToCaster: true},
        });
        c.log?.(`${c.target.name} 下 ${a[0]} 次攻击技能无效`);
      }
      return true;
    }),

    // 1133: 双方每有{0}项能力等级相同，附加{1}点固定伤害
    1133: after((c, a) => {
      if (!c.target || c.target.hp <= 0 || a[0] <= 0) return false;
      const same = STAT_KEYS.filter(k => (c.self.stages?.[k] ?? 0) === (c.target.stages?.[k] ?? 0)).length;
      if (same < a[0]) return false;
      const dmg = Math.floor(same / a[0]) * a[1];
      if (dmg <= 0) return false;
      const dealt = applyChanneledDamage(c, c.target, dmg, 'fixed');
      c.log?.(`${c.self.name} 与对手有 ${same} 项能力等级相同，附加 ${dealt} 点固定伤害`);
      return dealt > 0;
    }),

    // 1130: 令对手全属性-{0}，若自身体力低于对手则效果翻倍
    1130: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (c.blocksStatDown?.(c.target)) {
        c.log?.(`${c.target.name} 免疫能力下降，全属性下降未生效`);
        return false;
      }
      const delta = -a[0] * (c.self.hp < c.target.hp ? 2 : 1);
      return h.buffAll(c, delta, c.target);
    }),

    // 1131: 附加{0}~{1}点固定伤害；若自身处于能力提升状态则改为{2}~{3}点
    1131: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [lo, hi] = hasStatUp(c.self) ? [a[2], a[3]] : [a[0], a[1]];
      const raw = lo + Math.floor(c.random() * (Math.max(lo, hi) - lo + 1));
      if (raw <= 0) return false;
      const dealt = applyChanneledDamage(c, c.target, raw, 'fixed');
      c.log?.(`${c.target.name} 受到 ${dealt} 点固定伤害`);
      return dealt > 0;
    }),

    // ==================== 芳馨·茉蕊儿觉醒 (3613) ====================

    // 2122: 获得{0}点护罩，护罩消失时恢复自身全部技能{1}点PP
    2122: after((c, a) => {
      c.self.barrier = (c.self.barrier ?? 0) + a[0];
      if (!Array.isArray(c.self.effects)) c.self.effects = [];
      c.self.effects = c.self.effects.filter(e => e.id !== 2122);
      c.self.effects.push({
        id: 2122, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
        spec: {op: 'barrierBreakPp', pp: a[1]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 点护罩（护罩消失时恢复全部技能 ${a[1]} 点 PP）`);
      return true;
    }),

    // 1726: 吸取对手能力提升，成功则令对手{0}回合所有技能先制-{1}；若对手原本无能力提升则令其全属性-{2}
    1726: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const hadUp = hasStatUp(c.target);
      if (hadUp) {
        const took = takeFoeUp({...c, h});
        if (!Object.keys(took).length) return false;
        h.grantTurn(c.target, 1726, a[0], {delay: 1, spec: {op: 'priority', a: -a[1]}});
        c.log?.(`${c.self.name} 吸取强化成功，令 ${c.target.name} ${a[0]} 回合内所有技能先制 -${a[1]}`);
        return true;
      }
      if (c.blocksStatDown?.(c.target)) {
        c.log?.(`${c.target.name} 免疫能力下降，全属性下降未生效`);
        return false;
      }
      return h.buffAll(c, -a[2], c.target);
    }),

    // 2124: {0}%伤害翻倍（额外乘算），自身强化或对手弱化时概率翻倍
    2124: out((c, a) => {
      const chance = (hasStatUp(c.self) || hasStatDown(c.target)) ? Math.min(100, a[0] * 2) : a[0];
      if (!roll(c, chance)) return false;
      applyOutgoingAmp(c, 100, {extra: true});
      c.log?.(`${c.self.name} 触发攻击伤害翻倍（概率 ${chance}%）`);
      return true;
    }),

    // 1867: 先出手时吸取对手1/{0}最大体力，并令对手当回合无法造成攻击伤害（供 3613 & 4421 共用）
    1867: after((c, a) => {
      if (c.turnIndex !== 0 || !c.target || c.target.hp <= 0) return false;
      const amt = Math.floor(c.target.maxHp / a[0]);
      const {removed, gained} = h.skillDrain(c, c.target, amt);
      h.logDrain(c, removed, gained);
      if (c.target.hp > 0) {
        if (!Array.isArray(c.target.effects)) c.target.effects = [];
        c.target.effects = c.target.effects.filter(e => e.id !== 1867);
        c.target.effects.push({
          id: 1867, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'foe',
          spec: {op: 'noAtkDmg', ignoreClearFoeRound: true},
        });
        c.log?.(`${c.self.name} 先出手，令 ${c.target.name} 当回合无法造成攻击伤害`);
      }
      return true;
    }),

    // 2123: 消除对手回合类效果，成功则令对手感染并按灵茉之芯数量附加中毒/睡眠/寄生；未触发则吸取1/{0}最大体力
    2123: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const res = c.clearRound(c.target);
      if ((res?.cleared ?? 0) > 0) {
        c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
        let applied = putStatus(c, 'foe', 13, null);
        const cores = moruierCores(c.self);
        for (const sid of [1, 8, 12].slice(0, cores)) {
          if (c.target.hp > 0) applied = putStatus(c, 'foe', sid, null) || applied;
        }
        if (applied) return true;
      } else return false;
      const amt = Math.floor(c.target.maxHp / a[0]);
      const {removed, gained} = h.skillDrain(c, c.target, amt);
      h.logDrain(c, removed, gained);
      return removed > 0 || gained > 0;
    }),

    // 1680: 若对手未处于异常状态，附加{0}点真实伤害
    1680: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const hasAbnormal = (c.target.statuses || []).some(s => STATUS_DEFS[s.id]?.tab !== 3);
      if (hasAbnormal) return false;
      const dealt = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
      c.log?.(`${c.target.name} 未处于异常状态，受到 ${dealt} 点真实伤害`);
      return dealt > 0;
    }),

    // 1109: {0}回合内自身能力提升被消除时，吸取对手1/{1}最大体力
    1109: after((c, a) => {
      h.grantTurn(c.self, 1109, a[0], {spec: {op: 'onStatUpClearedDrain', denom: a[1]}});
      c.log?.(`${c.self.name} ${a[0]} 回合内能力提升被消除时吸取对手 1/${a[1]} 最大体力`);
      return true;
    }),
  };
}
