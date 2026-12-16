// Meta Batch 9B skill SideEffects (27 effects):
// 赤胆游龙·赵云 (4421): 1450, 1857, 1858, 784, 934, 1859, 1736
// 狂沙之主·萨特进阶 (4354): 1110, 1786, 2352, 2354, 2439, 2438, 1788, 2440
// 圣谕邪魇 (4554): 2062, 2063, 2059, 2068, 2064, 1378, 2077, 2065, 2078, 857, 1725, 2066
import {
  STAT_KEYS, addStage, applyChanneledDamage, applyOutgoingAmp,
  clearMoveSlotsPp, clearStageSign, hasStatUp,
} from './ops.mjs';
import {STATUS_DEFS, engineStatusFromClient} from '../statuses.mjs';
import {reconcileObservedStageRoll} from '../kernel/observed-reconcile.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {reverseFoeUp} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {hasImmunePink, hasImmuneReflectPink} from './spec-op-handlers.mjs';
import {
  zhaoyunLongdan,
  grantAnqiongDust,
  xieyanForm,
  setXieyanForm,
  xieyanBlocksPink,
  addXieyanMark,
  triggerXieyanAnnihilate,
} from '../traits/meta-ops-b9b.mjs';

export const META_BATCH9B_SHAPES = {
  // 赤胆游龙·赵云 (4421)
  1450: 'nn',
  1857: 'pn',
  1858: 'n',
  784: '',
  934: 'tn',
  1859: 'n',
  1736: 'n',
  // 狂沙之主·萨特进阶 (4354)
  1110: 'n',
  1786: 'tn',
  2352: 'p',
  2354: 'n',
  2439: '',
  2438: 'cDcDp',
  1788: 'cDp',
  2440: 'pt',
  // 圣谕邪魇 (4554)
  2062: '',
  2063: '',
  2059: 'nn',
  2068: 'cD',
  2064: '',
  1378: 'nptvvvvvv',
  2077: 'tnfn',
  2065: '',
  2078: 'n',
  857: 'cncn',
  1725: 'pp',
  2066: 'n',
};

const eng = idx => engineStatusFromClient(idx);
const roll = (c, p) => c.random() * 100 < p;
const hasNegativeAbnormal = f => (f?.statuses || []).some(s => STATUS_DEFS[s.id]?.tab !== 3);
const isMovedFirst = c => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isMovedLast = c => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function resolveFoeSide(c) {
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  return c.state?.fighters?.indexOf(c.target) ?? -1;
}

export function buildMetaBatch9B(h) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const skillFx = (apply, label) => (label ? {hooks: ['skillEffect'], label, apply} : {hooks: ['skillEffect'], apply});
  const pow = apply => ({hooks: ['power'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // ==================== 赤胆游龙·赵云 (4421) ====================

    // 1450: 吸取对手{0}点体力，若对手任意1项技能PP值小于{1}点则吸取效果翻倍
    1450: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const lowPp = (c.target.moves || []).some(sl => sl && (sl.pp ?? 0) < a[1]);
      const amt = a[0] * (lowPp ? 2 : 1);
      const {removed, gained} = h.skillDrain(c, c.target, amt, 'fixed');
      h.logDrain(c, removed, gained);
      return removed > 0 || gained > 0;
    }),

    // 1857: 技能威力提升{0}%，对手任意1项技能PP值小于{1}点则提升效果翻倍
    1857: pow((c, a) => {
      const lowPp = (c.target?.moves || []).some(sl => sl && (sl.pp ?? 0) < a[1]);
      const pct = a[0] * (lowPp ? 2 : 1);
      const base = c.power ?? c.move?.Power ?? 0;
      c.power = Math.floor((base * (100 + pct)) / 100);
      c.isVariablePower = true;
      return true;
    }),

    // 1858: 自身每处于一种能力提升、能力下降、异常状态则附加{0}点固定伤害，自身每有1层龙胆视为自身至少处于一种
    1858: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const upCnt = STAT_KEYS.filter(k => (c.self.stages?.[k] ?? 0) > 0).length;
      const downCnt = STAT_KEYS.filter(k => (c.self.stages?.[k] ?? 0) < 0).length;
      const negStatusCnt = (c.self.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab !== 3).length;
      const cnt = Math.max(upCnt + downCnt + negStatusCnt, zhaoyunLongdan(c.self));
      if (cnt <= 0) return false;
      const n = applyChanneledDamage(c, c.target, cnt * a[0], 'fixed');
      c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
      return n > 0;
    }),

    // 784: 若本回合击败对手则将对手的能力强化效果转移到自己身上
    784: after((c) => {
      if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked) return false;
      let moved = false;
      const canUp = c.canStage ? c.canStage(c.self, 1) : true;
      for (const k of STAT_KEYS) {
        const val = c.target.stages?.[k] ?? 0;
        if (val > 0) {
          if (canUp) addStage(c.self, k, val);
          c.target.stages[k] = 0;
          moved = true;
        }
      }
      if (moved) c.log(`${c.self.name} 击败对手，将 ${c.target.name} 的能力提升转移至自身`);
      return moved;
    }),

    // 934: 击败对手则对手下只出场精灵{0}回合内先制-{1}
    934: after((c, a) => {
      if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked || !c.state) return false;
      const foeSide = resolveFoeSide(c);
      if (foeSide !== 0 && foeSide !== 1) return false;
      if (!c.state.sideState) c.state.sideState = [{}, {}];
      c.state.sideState[foeSide].pendingEntryPrioPenalty = {turns: a[0], delta: -a[1]};
      c.log(`${c.self.name} 击败对手，对方下只出场精灵 ${a[0]} 回合内先制 -${a[1]}`);
      return true;
    }),

    // 1859: 消除对手回合类效果，消除成功则附加{0}点真实伤害，若自身龙胆层数达到7则真实伤害无视前提条件
    1859: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const res = c.clearRound(c.target);
      if ((res?.cleared ?? 0) > 0 || zhaoyunLongdan(c.self) >= 7) {
        const n = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
        c.log(`${c.target.name} 受到 ${n} 点真实伤害`);
        return true;
      }
      return false;
    }),

    // 1736: 后出手时令对手当回合使用的技能的PP值额外-{0}
    1736: after((c, a) => {
      if (!isMovedLast(c) || !c.target || c.target.hp <= 0) return false;
      const foeSide = resolveFoeSide(c);
      let slot = null;
      const slotIdx = (foeSide === 0 || foeSide === 1) ? c.state?._lastMoveSlotBySide?.[foeSide] : null;
      if (Number.isInteger(slotIdx) && c.target.moves?.[slotIdx]) {
        slot = c.target.moves[slotIdx];
      } else if (c.target._lastUsedMoveId != null) {
        slot = (c.target.moves || []).find(sl => sl.id === c.target._lastUsedMoveId) ?? null;
      }
      if (!slot || !(slot.pp > 0)) return false;
      const before = slot.pp;
      slot.pp = Math.max(0, slot.pp - a[0]);
      c.log(`${c.self.name} 后出手，令 ${c.target.name} 当回合使用技能 PP 额外减少 ${before - slot.pp} 点`);
      return slot.pp !== before;
    }),

    // ==================== 狂沙之主·萨特进阶 (4354) ====================

    // 1110: 反转对手能力提升状态，反转成功则令对手下{0}次属性技能失效，反转失败则消除对手能力提升状态
    1110: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0 || !hasStatUp(c.target)) return false;
      const rev = reverseFoeUp({...c, h});
      if (Object.values(rev || {}).some(Boolean)) {
        h.grantTurn(c.target, 1110, null, {hits: a[0], spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 反转强化成功，令 ${c.target.name} 下 ${a[0]} 次属性技能无效`);
        return true;
      }
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      const cleared = clearStageSign(c.target, 'up');
      if (cleared) {
        c.log(`${c.self.name} 反转失败，改为消除 ${c.target.name} 的能力提升状态`);
        procStatUpClearedAuras(c.target, c.self, count, c);
      }
      return cleared;
    }),

    // 1786: {0}回合内若自身回合类效果被消除则对手下{1}次使用的攻击技能附加效果失效
    1786: after((c, a) => {
      h.grantTurn(c.self, 1786, a[0], {spec: {op: 'onRoundClearedDisableFoeAtk', hits: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内回合类效果被消除时，对手下 ${a[1]} 次攻击技能命中效果失效`);
      return true;
    }),

    // 2352: 造成的攻击伤害提升{0}%，对手处于异常状态时效果翻倍
    2352: out((c, a) => {
      const pct = a[0] * (hasNegativeAbnormal(c.target) ? 2 : 1);
      return applyOutgoingAmp(c, pct);
    }),

    // 2354: 吸取对手{0}点体力，对手不处于异常状态时改为汲取（真实伤害 + 同步回血）
    2354: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (hasNegativeAbnormal(c.target)) {
        const {removed, gained} = h.skillDrain(c, c.target, a[0], 'fixed');
        h.logDrain(c, removed, gained);
        return removed > 0 || gained > 0;
      }
      const dealt = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
      const gained = c.heal ? c.heal(c.self, a[0]) : 0;
      c.log(`${c.self.name} 汲取 ${c.target.name}：造成 ${dealt} 点真实伤害并恢复 ${gained} 点体力`);
      return dealt > 0 || gained > 0;
    }),

    // 2439: 获得黯穹之尘
    2439: after((c) => grantAnqiongDust(c.self, c.target, c)),

    // 2438: 消除对手回合类效果，消除成功{0}%令对手{1}，{2}%令对手{3}，自身体力低于{4}%时取消触发条件
    2438: skillFx((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const res = c.clearRound(c.target);
      const cleared = (res?.cleared ?? 0) > 0;
      if (!cleared && !(c.self.hp < c.self.maxHp * (a[4] / 100))) return false;
      let any = cleared;
      const s1 = eng(a[1]);
      if (s1 && rollStatusChance(c, a[0])) {
        any = putStatus(c, 'foe', s1, null) || any;
      }
      const s2 = eng(a[3]);
      if (s2 && c.target.hp > 0 && rollStatusChance(c, a[2])) {
        any = putStatus(c, 'foe', s2, null) || any;
      }
      return any;
    }),

    // 1788: {0}%令对手{1}，未触发则附加自身最大体力{2}%的百分比伤害，若对手免疫百分比伤害则转变为真实伤害
    1788: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) {
        return true;
      }
      const dmg = Math.floor((c.self.maxHp * a[2]) / 100);
      if (dmg <= 0) return false;
      const immunePercent = hasImmunePink(c.target)
        || hasImmuneReflectPink(c.target)
        || xieyanBlocksPink(c.target, c.state, 'percent');
      const channel = immunePercent ? 'trueDamage' : 'percent';
      const n = applyChanneledDamage(c, c.target, dmg, channel);
      c.log(`${c.target.name} 受到 ${n} 点${immunePercent ? '真实' : '百分比'}伤害`);
      return n > 0;
    }),

    // 2440: 未击败对手时恢复当回合所造成攻击伤害的{0}%的体力，若未造成攻击伤害则对手{1}回合内无法主动切换精灵
    2440: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if ((c.dealt ?? 0) > 0) {
        const amt = Math.floor((c.dealt * a[0]) / 100);
        const gained = amt > 0 ? h.skillHeal(c, c.self, amt) : 0;
        c.log(`${c.self.name} 未击败对手，恢复 ${gained} 点体力`);
        return gained > 0;
      }
      h.grantTurn(c.target, 2440, a[1], {spec: {op: 'switchBlock'}});
      c.log(`${c.self.name} 未造成攻击伤害，令 ${c.target.name} ${a[1]} 回合内无法主动切换精灵`);
      return true;
    }),

    // ==================== 圣谕邪魇 (4554) ====================

    // 2062: 墟埪
    2062: skillFx((c) => {
      if (!c.target || c.target.hp <= 0) return false;
      const hasTurn = (c.target.effects || []).some(
        e => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && (e.turns == null || e.turns > 0),
      ) || (c.target.attackImmuneTurns ?? 0) > 0
        || (c.target.attackDamageImmuneTurns ?? 0) > 0
        || (c.target.mustCritTurns ?? 0) > 0;

      let clearFailed = false;
      if (hasTurn) {
        const res = c.clearRound(c.target);
        clearFailed = Boolean(res?.blocked || (res?.cleared ?? 0) === 0);
        addXieyanMark(c.target, 'shenggao', 1, c.log);
      }

      const hasBoost = hasStatUp(c.target);
      let reverseFailed = false;
      if (hasBoost) {
        const rev = reverseFoeUp({...c, h});
        reverseFailed = !Object.values(rev || {}).some(Boolean);
        addXieyanMark(c.target, 'xiehui', 1, c.log);
      }

      if ((hasTurn && hasBoost) || (hasTurn && clearFailed) || (hasBoost && reverseFailed)) {
        triggerXieyanAnnihilate(c.self, c.target, 1, c);
      }
      return hasTurn || hasBoost;
    }),

    // 2063: 切换为圣谕形态
    2063: after((c) => setXieyanForm(c.self, 'shengyu', c.log)),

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

    // 2064: 切换为邪魇形态
    2064: after((c) => setXieyanForm(c.self, 'xieyan', c.log)),

    // 1378: 全属性+{0}，{1}%概率强化效果翻倍，未触发则{2}回合内每回合{3..8}
    1378: after((c, a) => {
      const vec = a.slice(3, 9);
      const falseOps = [{fighter: c.self, delta: a[0]}];
      const gameOrder = ['atk', 'def', 'spAtk', 'spDef', 'spd'];
      for (let i = 0; i < 5; i++) {
        if (vec[i]) falseOps.push({fighter: c.self, delta: vec[i], keys: [gameOrder[i]]});
      }
      const doubled = reconcileObservedStageRoll(c, a[1], [{fighter: c.self, delta: a[0] * 2}], falseOps);
      const delta = doubled ? a[0] * 2 : a[0];
      h.buffAll(c, delta, c.self);
      if (!doubled) {
        h.skillGate(c, 1378, a[2], {op: 'stageVec', vec});
      }
      return true;
    }, '每回合能力提升'),

    // 2077: {0}回合内使用技能吸取对手{1}点体力，自身体力低于1/{2}时效果翻倍，吸取后若对手体力减少值低于{3}则附加{3}点真实伤害与1层当前形态对应印记
    2077: after((c, a) => {
      h.grantTurn(c.self, 2077, a[0], {
        spec: {op: 'xieyan2077Drain', amount: a[1], halfDenom: a[2], thresh: a[3]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能吸取对手 ${a[1]} 点体力`);
      return true;
    }),

    // 2065: 圣谕形态下令对手随机2个技能PP归零，邪魇形态下令对手2回合内属性技能无效
    2065: after((c) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (xieyanForm(c.self) === 'shengyu') {
        const avail = (c.target.moves || []).filter(sl => sl && sl.pp > 0);
        const picked = h.pickSome(avail, 2, c.random);
        if (!picked.length) return false;
        clearMoveSlotsPp(c.target, picked, c);
        c.log(`${c.self.name} 圣谕形态触发，令 ${c.target.name} ${picked.length} 个技能 PP 归零`);
        return true;
      }
      h.grantTurn(c.target, 2065, 2, {spec: {op: 'blockStatus', chance: 100}});
      c.log(`${c.self.name} 邪魇形态触发，令 ${c.target.name} 2 回合内属性技能无效`);
      return true;
    }),

    // 2078: 吸取对手{0}点体力，吸取后若对手体力减少值低于180则为对手附加1层自身所处形态相反的圣诰/邪诲
    2078: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const hpBefore = c.target.hp;
      const {removed, gained} = h.skillDrain(c, c.target, a[0], 'fixed');
      h.logDrain(c, removed, gained);
      const lost = Math.max(0, hpBefore - c.target.hp);
      if (lost < 180 && c.target.hp > 0) {
        const oppKind = xieyanForm(c.self) === 'xieyan' ? 'shenggao' : 'xiehui';
        addXieyanMark(c.target, oppKind, 1, c.log);
      }
      return true;
    }),

    // 857: {0}%使对手全属性-{1}，若先出手则{2}%使对手全属性-{3}
    857: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const [ch, amt] = isMovedFirst(c) ? [a[2], a[3]] : [a[0], a[1]];
      if (!roll(c, ch) || c.blocksStatDown?.(c.target)) return false;
      return h.buffAll(c, -amt, c.target);
    }),

    // 1725: 附加对手上回合造成攻击伤害{0}%的百分比伤害，后出手时效果提升{1}%
    1725: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const foeLastAtkDmg = c.target._lastRoundAttackDmgDealt ?? 0;
      if (!(foeLastAtkDmg > 0)) return false;
      const pct = isMovedLast(c) ? a[0] + a[1] : a[0];
      const dmg = Math.floor((foeLastAtkDmg * pct) / 100);
      if (dmg <= 0) return false;
      const n = applyChanneledDamage(c, c.target, dmg, 'percent');
      c.log(`${c.target.name} 受到上回合攻伤 ${pct}% 的百分比伤害（${n} 点）`);
      return n > 0;
    }),

    // 2066: 尽可能触发湮灭直至对手的圣诰、邪诲其中之一消失（最多 a[0] 次）
    2066: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      return triggerXieyanAnnihilate(c.self, c.target, a[0], c) > 0;
    }),
  };
}
