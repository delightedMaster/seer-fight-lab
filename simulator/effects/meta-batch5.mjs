// 圣光灵神SP (13311) skill SideEffects: 承影 (38624), 圣堂之护 (29502), 诛魔破维阵 (38625), 神念净世斩 (38626).
import {clearFoeStatUps, clearStageSign, hasStatUp} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {shenhunTriggerVirtualLethal, isChannelImmuneForSelf, isStatusImmuneForSelf, isStatDownImmuneForSelf} from '../traits/meta-ops-b5.mjs';

export const META_BATCH5_SHAPES = {
  // 承影 (38624)
  2602: 'Dt',
  2444: 'ttt',
  // 圣堂之护 (29502)
  924: 'tn',
  1886: 'ttp',
  // 诛魔破维阵 (38625)
  2604: '',
  1840: 'p',
  2619: 'n',
  1962: '',
  1963: '',
  // 神念净世斩 (38626)
  2605: '',
  2606: 'nnD',
  2607: 'nnn',
  2609: 'nnp',
  2608: 'nnn',
};

const eng = idx => engineStatusFromClient(idx);

function condTarget(c, whoCode) {
  return whoCode === 0 ? c.self : c.target;
}

function condMatches(actualPresent, wantNotPresent) {
  return wantNotPresent === 1 ? !actualPresent : actualPresent;
}

export function buildMetaBatch5(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // 2602: 消除对手回合类效果，消除成功则令对手{0}，若对手回合类效果无法被消除则令对手{1}回合内无法行动
    2602: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (res.cleared > 0) {
        c.log(`${c.target.name} 的 ${res.cleared} 个回合类效果被消除`);
        const sid = eng(a[0]);
        return sid ? putStatus(c, 'foe', sid, null) : false;
      }
      if (res.blocked) {
        h.grantTurn(c.target, 2602, a[1], {spec: {op: 'immobilize'}});
        c.log(`${c.target.name} 的回合类效果无法被消除，${a[1]} 回合内无法行动`);
        return true;
      }
      return false;
    }},

    // 2444: 吸取对手能力提升状态，吸取成功则对手{0}回合内属性技能无效，对手不处于能力提升状态时自身下{1}回合攻击技能先制+{2}
    2444: after((c, a) => {
      if (!hasStatUp(c.target)) {
        h.delayedAura(c, 2444, a[1], {op: 'priority', a: a[2], attacksOnly: true}, c.self);
        c.log(`${c.target.name} 不处于能力提升状态，${c.self.name} 下 ${a[1]} 回合攻击技能先制+${a[2]}`);
        return true;
      }
      const got = takeFoeUp({...c, h});
      if (Object.keys(got).length > 0) {
        h.grantTurn(c.self, 2444, a[0], {spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
        h.announceTurn(c, c.target, 2444, a[0]);
        return true;
      }
      return false;
    }),

    // 924: 下{0}回合攻击技能吸取对手1/{1}最大体力值
    924: after((c, a) => {
      h.grantTurn(c.self, 924, a[0], {
        delay: 1,
        gate: 'skill',
        born: c.round,
        spec: {op: 'drain', attacksOnly: true, o: {amt: {frac: a[1]}}},
      });
      c.log(`${c.self.name} 下 ${a[0]} 回合攻击技能吸取对手 1/${a[1]} 最大体力`);
      return true;
    }),

    // 1886: {0}回合内若自身回合类效果被消除则对手下{1}回合造成的攻击伤害额外减少{2}%
    1886: after((c, a) => {
      h.grantTurn(c.self, 1886, a[0], {
        spec: {op: 'onRoundClearedReduceAtk', turns: a[1], pct: a[2]},
      });
      c.log(`${c.self.name} 获得 ${a[0]} 回合回合效果保护：若被消除则对手下 ${a[1]} 回合攻击伤害额外减少 ${a[2]}%`);
      return true;
    }),

    // 2604: 自身为神灵系时，此技能转化为神灵系且无视对手攻击伤害减少效果
    2604: out((c) => {
      if (c.self.type === 223) {
        c.ignoreReduce = 100;
        return true;
      }
      return false;
    }),

    // 1840: 若打出致命一击则造成的攻击伤害提升{0}%
    1840: out((c, a) => {
      c.critAmpAddPct = (c.critAmpAddPct ?? 0) + a[0];
      return true;
    }),

    // 2619: 未打出致命一击则恢复自身最大体力的1/{0}
    2619: after((c, a) => {
      if (c.crit) return false;
      const g = h.skillHeal(c, c.self, Math.floor(c.self.maxHp / Math.max(1, a[0])));
      c.log(`${c.self.name} 未打出致命一击，恢复 ${g} 点体力`);
      return g > 0;
    }),

    // 1962: 未击败对手则消除对手回合类效果
    1962: after((c) => {
      if (c.target.hp <= 0) return false;
      const res = c.clearRound(c.target);
      if (res.cleared > 0) c.log(`${c.target.name} 的 ${res.cleared} 个回合类效果被消除`);
      return res.cleared > 0;
    }),

    // 1963: 未击败对手则消除对手能力提升状态 (§10 未击败对手时)
    1963: {
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1963, a, 'noko');
        if (!c.target || c.target.hp <= 0) return false;
        const ok = clearFoeStatUps(c, c.target).changed;
        if (ok) c.log(`${c.target.name} 的能力提升状态被消除`);
        return ok;
      },
    },

    // 2605: 自身为神灵系时，此技能转化为神灵系且选择不受PP值限制；
    //       自身不为神灵系时，若己方神魂之器中的记录数大于1，则视为自身受到1次致死伤害
    2605: pow((c) => {
      if (c.self.type === 223) return false;
      return shenhunTriggerVirtualLethal(c.state, c.self, c.log);
    }),

    // 2606: 若{0}{1}异常状态免疫效果，则令对手{2}
    2606: after((c, a) => {
      const subject = condTarget(c, a[0]);
      const sid = eng(a[2]);
      const immune = isStatusImmuneForSelf(subject, c.state);
      if (!condMatches(immune, a[1])) return false;
      return sid ? putStatus(c, 'foe', sid, null) : false;
    }),

    // 2607: 若{0}{1}能力下降状态免疫效果，则令对手全属性-{2}
    2607: after((c, a) => {
      const subject = condTarget(c, a[0]);
      const immune = isStatDownImmuneForSelf(subject, c.state);
      if (!condMatches(immune, a[1])) return false;
      return h.buffAll(c, -a[2], c.target);
    }),

    // 2609: 若{0}{1}百分比伤害免疫效果，则附加对手最大体力{2}%的百分比伤害
    2609: after((c, a) => {
      const subject = condTarget(c, a[0]);
      const immune = isChannelImmuneForSelf(subject, c.state, 'percent');
      if (!condMatches(immune, a[1])) return false;
      const n = h.hurt(c, c.target, {percentMax: a[2]}, 'percent');
      c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
      return n > 0;
    }),

    // 2608: 若{0}{1}固定伤害免疫效果，则附加{2}点固定伤害
    2608: after((c, a) => {
      const subject = condTarget(c, a[0]);
      const immune = isChannelImmuneForSelf(subject, c.state, 'fixed');
      if (!condMatches(immune, a[1])) return false;
      const n = h.hurt(c, c.target, {fixed: a[2]}, 'fixed');
      c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
      return n > 0;
    }),
  };
}
