// Shared skill SideEffects retained from Batch 9B:
// - 1110 (shared: 4354 / 4444)
// - 2440 (shared: 4354 / 4444)
// - 2059 (shared: 4554 / 4622)
// - 2068 (shared: 4554 / 3739)
// Exclusive Batch 9B SEs now live in `simulator/spirits/{4421,4354,4554}-*.mjs`.
import {clearFoeStatUps, hasStatUp} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {reverseFoeUp} from './conditional-stage.mjs';

export const META_BATCH9B_SHAPES = {
  1110: 'n',
  2440: 'pt',
  2059: 'nn',
  2068: 'cD',
};

const eng = idx => engineStatusFromClient(idx);

export function buildMetaBatch9B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const skillFx = apply => ({hooks: ['skillEffect'], apply});

  return {
    // 1110: 反转对手能力提升状态，反转成功则令对手下{0}次属性技能失效，反转失败则消除对手能力提升状态
    1110: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0 || !hasStatUp(c.target)) return false;
      const rev = reverseFoeUp({...c, h});
      if (Object.values(rev || {}).some(Boolean)) {
        h.grantTurn(c.target, 1110, null, {hits: a[0], spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 反转强化成功，令 ${c.target.name} 下 ${a[0]} 次属性技能无效`);
        return true;
      }
      const cleared = clearFoeStatUps(c, c.target).changed;
      if (cleared) {
        c.log(`${c.self.name} 反转失败，改为消除 ${c.target.name} 的能力提升状态`);
      }
      return cleared;
    }),

    // 2440: 未击败对手时恢复当回合所造成攻击伤害的{0}%的体力，若未造成攻击伤害则对手{1}回合内无法主动切换精灵
    2440: {
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2440, [...a, c.dealt ?? 0], 'noko');
        if (!c.target || c.target.hp <= 0) return false;
        const dealt = a[2] ?? c.dealt ?? 0;
        if (dealt > 0) {
          const amt = Math.floor((dealt * a[0]) / 100);
          const gained = amt > 0 ? h.skillHeal(c, c.self, amt) : 0;
          c.log(`${c.self.name} 未击败对手，恢复 ${gained} 点体力`);
          return gained > 0;
        }
        h.grantTurn(c.target, 2440, a[1], {spec: {op: 'switchBlock'}});
        c.log(`${c.self.name} 未造成攻击伤害，令 ${c.target.name} ${a[1]} 回合内无法主动切换精灵`);
        return true;
      },
    },

    // 2059: 自身免疫下{0}次受到的异常状态，每次免疫成功吸取对手{1}点体力
    2059: after((c, a) => {
      h.grantTurn(c.self, 2059, null, {hits: a[0], spec: {op: 'immuneStatusDrain', drain: a[1]}});
      c.log(`${c.self.name} 免疫下 ${a[0]} 次受到的异常状态，每次免疫成功吸取对手 ${a[1]} 点体力`);
      return true;
    }),

    // 2068: {0}%令对手{1}，未触发则回合结束后消除对手回合类效果
    2068: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const sid = eng(a[1]);
      const ok = Boolean(sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null));
      if (!ok) {
        h.grantTurn(c.self, 2068, 1, {spec: {op: 'turnEndClearFoeRound'}});
        c.log(`${c.self.name} 异常未触发，回合结束后将消除 ${c.target.name} 的回合类效果`);
      }
      return true;
    }),
  };
}
