// 消除双方 / 自身 回合类效果 (round-binding batch). Registered through conditional.mjs like the other batches.
//
// Clearing goes through ctx.clearRound(fighter) (engine clearRoundEffects): it removes that fighter's clearable 回合类
// effects, i.e. the ones bound to it (see docs/round-binding.md). 「双方」 clears the caster's side and the foe's side,
// each side honouring its own 821 protection. 次数类 effects are never removed.
//
// Implemented here (shape letters as in conditional.mjs SHAPES):
//   1237  PP of both sides to 0, stat ups and downs of both sides cleared, round-class effects of both sides cleared.
//   1738  clears both sides; if any side cleared, `chance`% to inflict the status on the foe.
//         NOT modelled: the 图腾庇护 clause (extra 当回合 status-move block).
//   1850  clears both sides. NOT modelled: the next-N-attacks damage boost.
//   2336  clears both sides. NOT modelled: the per-side attack damage boost (its timing is unclear).
//   2369  clears both sides; if any cleared, the foe's status moves are blocked for the next N rounds (caster-bound).
//   2433  clears both sides; if any cleared, the foe's status moves are blocked for N rounds (caster-bound, lasting).
// Not registered (skipped, see docs/round-binding.md): 1783 (unknown {0}, switch lock), 2347 (3-layer condition).
import {clearFoeStatUps, clearStageSign, clearMoveSlotsPp} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus} from './conditional-status.mjs';

export const ROUND_CLEAR_SHAPES = {
  1237: '', 1738: 'cD', 1850: 'tp', 2336: 'p', 2369: 't', 2433: 't', 1179: 'tp',
};

/** Effects registered with only part of their text modelled. The static plan reports them as limited. */
export const PARTIAL_ROUND_CLEAR = new Map([
  [1738, '图腾庇护的额外当回合属性技能无效未结算'],
  [1850, '消除成功后的下 N 次攻击伤害提升未结算'],
  [2336, '每消除一方后的攻击伤害额外提升未结算'],
]);

function partialLimit(c, id) {
  c.log(`实验限制：效果 ${id} 只结算消除部分，${PARTIAL_ROUND_CLEAR.get(id)}`, {kind: 'limitation', side: c.side, moveId: c.move?.ID});
}

/** Clears one fighter's 回合类 effects and logs it; true when something was removed. */
function clearSide(c, fighter) {
  const r = c.clearRound(fighter);
  if (r.blocked) c.log(`${fighter.name} 的回合类效果受保护，消除失败`);
  else if (r.cleared === 0) c.log(`${fighter.name} 没有可消除的回合类效果`);
  else c.log(`${fighter.name} 的 ${r.cleared} 个回合类效果被消除`);
  return !r.blocked && r.cleared > 0;
}

/** 消除双方: clears the caster's side, then the foe's side. Returns whether either side cleared. */
function clearBoth(c) {
  const mine = clearSide(c, c.self);
  const theirs = clearSide(c, c.target);
  return mine || theirs;
}

export function buildConditionalRoundClear(h, {clearedRound} = {}) {
  const defs = new Map();
  const def = (id, label, apply) => defs.set(id, {hooks: ['skillEffect'], label, apply});

  def(1237, '双方 PP 归零并消除双方能力变化与回合类效果', c => {
    let changed = false;
    for (const fighter of [c.self, c.target]) {
      if (clearMoveSlotsPp(fighter, fighter.moves, c)) changed = true;
      if (fighter === c.target ? clearFoeStatUps(c, fighter).changed : clearStageSign(fighter, 'up')) changed = true;
      if (clearStageSign(fighter, 'down')) changed = true;
    }
    c.log('双方技能 PP 归零，双方能力提升与下降被清除');
    return clearBoth(c) || changed;
  });

  def(1738, '消除双方回合类效果，成功则概率令对手异常', (c, a) => {
    partialLimit(c, 1738);
    if (!clearBoth(c)) return false;
    if (c.random() * 100 >= a[0]) return false;
    return putStatus(c, 'foe', engineStatusFromClient(a[1]));
  });

  def(1850, '消除双方回合类效果', c => {
    partialLimit(c, 1850);
    return clearBoth(c);
  });

  def(2336, '消除双方回合类效果', c => {
    partialLimit(c, 2336);
    return clearBoth(c);
  });

  def(2369, '后出手时消除双方回合类效果，成功则对手下 N 回合属性技能无效', (c, a) => {
    if (c.movedFirst !== false) return false;
    if (!clearBoth(c)) return false;
    h.delayedAura(c, 2369, a[0], {op: 'blockStatus', chance: 100, actsOn: 'foe'}, c.self);
    return true;
  });

  def(2433, '消除双方回合类效果，成功则己方 N 回合内无效对手的属性技能', (c, a) => {
    if (!clearBoth(c)) return false;
    h.grantTurn(c.self, 2433, a[0], {spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
    h.announceTurn(c, c.target, 2433, a[0]);
    return true;
  });

  // 1179: 在技效时断回合（伤害前）；「下 N 次攻击伤害额外提升」延后到 afterAttack 挂载，避免本次攻击立即自消耗 1 次。
  const cleared1179Map = new WeakMap();
  defs.set(1179, {
    hooks: ['skillEffect', 'afterAttack'],
    label: '消除成功则下 N 次攻击伤害额外提升',
    apply(c, a) {
      if (c.hook === 'skillEffect') {
        const ok = clearedRound(c);
        cleared1179Map.set(c.self, ok);
        return ok;
      }
      const ok = cleared1179Map.get(c.self) === true;
      cleared1179Map.delete(c.self);
      if (!ok) return false;
      h.grantTurn(c.self, 1179, null, {spec: {op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true, extra: true, left: a[0]}});
      c.log(`${c.self.name} 获得下 ${a[0]} 次攻击技能造成的伤害额外提升 ${a[1]}%`);
      return true;
    },
  });

  return defs;
}
