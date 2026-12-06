// Meta Top 30 Batch 4A skill SideEffects:
// 帝录天锋 (4903), 帝皇铠甲 (4930), 魂帝·天循道 (3847), 圣灵守护奥斯卡 (3425), 魔灵王·斯摩亚蒂 (3541).
import {STAT_KEYS, applyOutgoingAmp, clearStageSign, hasStatUp, hasStatDown} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, STATUS_LISTS} from './conditional-status.mjs';
import {reverseFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

export const META_BATCH4A_SHAPES = {
  // 帝录天锋 (4903)
  1469: 'tp',
  1655: 'tbn',
  1959: 'cD',
  2231: 'tf',
  2269: '',
  2476: 'nDDDDDDnt',
  2477: 'nnn',
  // 帝皇铠甲 (4930)
  1027: 'tn',
  1303: '',
  1803: '',
  1818: 't',
  1874: '',
  1926: 'n',
  2040: 'tcD',
  2162: 'D',
  2316: 't',
  2527: 'nt',
  2528: 'fp',
  2529: 'tD',
  2530: 'cD',
  2531: 'p',
  2532: 'nnp',
  // 魂帝·天循道 (3847)
  921: 'cnt',
  1078: 'ntn',
  1221: 'n',
  1427: 'tcp',
  1878: 'f',
  2057: 'd',
  2058: '',
  2284: 'nn',
  2456: 'n',
  2526: '',
  // 圣灵守护奥斯卡 (3425)
  792: '',
  1164: '',
  1226: 'tnn',
  2125: '',
  2556: '',
  2557: 'DDD',
  2558: 'DDD',
  // 魔灵王·斯摩亚蒂 (3541)
  571: 'tn',
  944: 'tp',
  1115: 'n',
  1162: 'tcDnnn',
  2458: '',
  2459: 'np',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const CTRL_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}
function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export function wuxingMarkCount(state) {
  if (!state?.sideState) return 0;
  let kinds = 0;
  for (const s of [0, 1]) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const v of Object.values(wx)) if (v > 0) kinds++;
  }
  return kinds;
}

export function wuxingTotalTurns(state) {
  if (!state?.sideState) return 0;
  let total = 0;
  for (const s of [0, 1]) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const v of Object.values(wx)) if (v > 0) total += v;
  }
  return total;
}

export function grantWuxingMark(state, side, key, turns, log) {
  if (!state || side < 0 || !(turns > 0)) return false;
  const ss = ensureSideState(state, side);
  if (!ss.wuxing) ss.wuxing = {};
  ss.wuxing[key] = Math.max(ss.wuxing[key] ?? 0, turns);
  log?.(`五行印记「${key}」开启（${turns} 回合）`);
  return true;
}

export function buildMetaBatch4A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // =================== 帝录天锋 (4903) ===================
    1469: after((c, a) => {
      h.grantTurn(c.self, 1469, a[0], {spec: {op: 'pinkOutgoingAmp', pct: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内造成的固定/百分比伤害提升 ${a[1]}%`);
    }),
    1655: after((c, a) => {
      h.grantTurn(c.self, 1655, a[0], {spec: {op: 'turnEndRestoreAllPp', amount: a[2]}});
    }),
    1959: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'afterAttack') {
          const res = c.clearRound(c.target);
          if (!res.blocked && res.cleared > 0) {
            const sid = eng(a[1]);
            if (sid && roll(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
          }
          // 未触发则下一次/本回合伤害翻倍标记
          h.grantTurn(c.self, 1959, 1, {spec: {op: 'outgoingMul', a: 2, attacksOnly: true}});
        }
      },
    },
    2231: after((c, a) => {
      h.delayedAura(c, 2231, a[0], {op: 'customSkillAura', kind: 'selfHpPink', frac: a[1]});
    }),
    2269: {
      hooks: ['voided'],
      apply(c) {
        c.clearRound(c.target);
        c.grantAttackImmune(c.self, {hits: 1});
        c.log(`${c.self.name} 技能失效反制，消除对手回合效果并免疫下次攻击`);
      },
    },
    2476: {
      hooks: ['priority', 'afterAttack'],
      apply(c, a) {
        const selfFifthPp = c.self.moves?.find(m => m.fifth)?.pp ?? 0;
        const foeFifthPp = c.target.moves?.find(m => m.fifth)?.pp ?? 0;
        const extra = a[0] > 0 ? Math.max(0, Math.floor((selfFifthPp - foeFifthPp) / a[0])) : 0;
        if (c.hook === 'priority') {
          if (extra > 0) c.priorityAdd += extra;
          return;
        }
        const pool = a.slice(1, 7).map(eng).filter(Boolean);
        let any = false;
        for (let k = 0; k < Math.max(1, a[7]) && pool.length; k++) {
          const pick = pool[Math.floor(c.random() * pool.length)];
          if (putStatus(c, 'foe', pick, a[8] || 1)) any = true;
        }
        if (!any) c.clearRound(c.target);
      },
    },
    2477: after((c, a) => {
      const totalTurns = (c.target.statuses || []).reduce((s, st) => s + (st.turns ?? 1), 0);
      if (totalTurns > 0 && c.target.hp > 0) {
        const prioNow = (c.move?.Priority ?? 0) + (c.priorityAdd ?? 0);
        const mult = prioNow > a[2] ? 2 : 1;
        const amt = Math.floor(totalTurns / Math.max(1, a[0])) * a[1] * mult;
        if (amt > 0) {
          const {removed, gained} = h.skillDrain(c, c.target, amt);
          h.logDrain(c, removed, gained);
        }
      }
    }),

    // =================== 帝皇铠甲 (4930) ===================
    1027: after((c, a) => {
      h.grantTurn(c.self, 1027, a[0], {spec: {op: 'customSkillAura', kind: 'noUpFixedDmg', amount: a[1]}});
    }),
    1303: after((c) => {
      h.grantTurn(c.self, 1303, 4, {spec: {op: 'turnEndEmperorDrain'}});
      c.log(`${c.self.name} 开启 4 回合强效吸血（残血翻倍，满血回全队）`);
    }),
    1803: {
      hooks: ['voided'],
      apply(c) {
        const mult = c.self.hp * 2 < c.self.maxHp ? 2 : 1;
        const g = h.skillHeal(c, c.self, Math.floor((c.self.maxHp * mult) / 3));
        const turns = c.self.hp * 2 > c.self.maxHp ? 3 : 2;
        h.grantTurn(c.target, 1803, turns, {spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 技能失效反制，回复 ${g} 体力且对手 ${turns} 回合属性技能失效`);
      },
    },
    1818: after((c, a) => {
      h.grantTurn(c.self, 1818, a[0], {spec: {op: 'immuneReflectPink'}});
      c.log(`${c.self.name} ${a[0]} 回合内免疫并反弹固定与百分比伤害`);
    }),
    1874: out((c) => {
      // 攻击时将自身能力下降视为能力提升
      let hasNeg = false;
      for (const k of ['atk', 'spAtk']) if ((c.self.stages?.[k] ?? 0) < 0) hasNeg = true;
      if (hasNeg) c.invertSelfDown = true;
    }),
    1926: after((c, a) => {
      h.grantTurn(c.self, 1926, null, {hits: a[0], spec: {op: 'ignoreAttackImmune'}});
    }),
    2040: after((c, a) => {
      if (!c.state) return;
      const foeSide = c.state.fighters.indexOf(c.target);
      if (foeSide >= 0) {
        ensureSideState(c.state, foeSide).switchInStatusTrap = {turns: a[0], chance: a[1], statusId: eng(a[2])};
      }
    }),
    2162: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          ensureSideState(c.state, foeSide).entryStatusId = eng(a[0]);
        }
      } else {
        h.grantTurn(c.self, 2162, null, {hits: 1, spec: {op: 'onKoEntryStatus', statusId: eng(a[0])}});
      }
    }),
    2316: after((c, a) => {
      h.grantTurn(c.self, 2316, a[0], {spec: {op: 'immuneAttackIfAnyStatDown'}});
    }),
    2527: after((c, a) => {
      const tot = wuxingTotalTurns(c.state);
      const t = a[0] > 0 ? Math.min(5, Math.floor(tot / a[0]) * a[1]) : 0;
      if (t > 0) {
        h.grantTurn(c.self, 2527, t, {spec: {op: 'immunePink'}});
        c.log(`${c.self.name} 借五行印记 ${t} 回合内免疫固定与百分比伤害`);
      }
    }),
    2528: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        ensureTs(c.self)['armor:koHeal'] = {k: 'mark', a: 1, p: 0, l: 1, b: c.state?.round ?? 0, e: 0, n: a[0]};
        h.grantTurn(c.self, 2528, null, {hits: 1, spec: {op: 'outgoingBonusPinkFromHeal', pct: a[1]}});
      }
    }),
    2529: after((c, a) => {
      h.grantTurn(c.target, 2529, a[0], {spec: {op: 'immobilizeIfStatus', statusId: eng(a[1])}});
    }),
    2530: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && roll(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      if (c.self.statuses?.length) {
        c.self.statuses = [];
        c.log(`${c.self.name} 异常未触发，解除了自身异常状态`);
      }
    }),
    2531: out((c, a) => {
      const cnt = wuxingMarkCount(c.state);
      if (cnt > 0) applyOutgoingAmp(c, cnt * a[0], false);
    }),
    2532: after((c, a) => {
      if (!c.state?.teams) return;
      const side = c.side ?? c.state.fighters.indexOf(c.self);
      const offDmg = c.state.sideState?.[side]?.offFieldDmgTaken ?? 0;
      if (offDmg > 0 && c.target.hp > 0) {
        const cap = Math.floor((c.target.maxHp * a[2]) / 100);
        const amt = Math.min(cap, Math.floor(offDmg / Math.max(1, a[0])) * a[1]);
        if (amt > 0) {
          const dealt = h.applyPink(c, c.target, amt);
          for (const mate of c.state.teams[side]) {
            if (mate !== c.self && mate.hp > 0) mate.hp = Math.min(mate.maxHp, mate.hp + dealt);
          }
        }
      }
    }),

    // =================== 魂帝·天循道 (3847) ===================
    921: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          if (roll(c, a[0])) {
            c.outgoingMul *= a[1];
            ensureTs(c.self)['mark:921hit'] = {k: 'mark', a: 1, p: 0, l: 0, b: c.state?.round ?? 0, e: 0};
          }
        } else if (c.hook === 'afterAttack') {
          if (c.self.traitState?.['mark:921hit']?.b !== (c.state?.round ?? 0)) {
            h.grantTurn(c.target, 921, a[2], {spec: {op: 'blockStatus', chance: 100}});
          }
        }
      },
    },
    1078: after((c, a) => {
      let ok = false;
      for (let k = 0; k < a[0] && CTRL_IDS.length; k++) {
        const sid = CTRL_IDS[Math.floor(c.random() * CTRL_IDS.length)];
        if (putStatus(c, 'foe', sid, null)) ok = true;
      }
      if (!ok) h.delayedAura(c, 1078, a[1], {op: 'priority', a: a[2], statusOnly: true});
    }),
    1221: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        grantImmuneStatusCharges(h, c, c.self, 1221, a[0]);
      }
    }),
    1427: after((c, a) => {
      h.grantTurn(c.self, 1427, a[0], {spec: {op: 'evade', dodge: a[1], category: null}});
      h.grantTurn(c.self, 1427, a[0], {spec: {op: 'incoming', kind: 'attack', pct: a[2]}});
    }),
    1878: after((c, a) => {
      const res = c.clearRound(c.target);
      if (res.cleared === 0 && c.target.hp > 0) {
        const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / Math.max(1, a[0])));
        h.logDrain(c, removed, gained);
      }
    }),
    2057: after((c, a) => {
      const isAdv = (c.rawFactor ?? 1) > 1;
      h.buffAll(c, isAdv ? a[0] * 2 : a[0], c.self);
    }),
    2058: prio((c) => {
      if ((c.rawFactor ?? 1) > 1) c.priorityAdd += 1;
    }),
    2284: after((c, a) => {
      if (c.target.hp <= 0) return;
      const sid = CTRL_IDS[Math.floor(c.random() * CTRL_IDS.length)];
      const ok = sid && putStatus(c, 'foe', sid, null);
      if (!ok) {
        const dealt = h.hurt(c, c.target, {fixed: a[1]}, 'fixed');
        c.log(`${c.self.name} 触发咒骸魂契，附加 ${dealt} 点固定伤害`);
      }
    }),
    2456: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        c.self.hp = c.self.maxHp;
        for (const sl of c.self.moves || []) if (sl.maxPp != null) sl.pp = sl.maxPp;
        c.log(`${c.self.name} 击败对手，恢复全部体力与 PP`);
      } else {
        h.grantTurn(c.self, 2456, null, {hits: a[0], spec: {op: 'onKoFullRestore'}});
      }
    }),
    2526: after((c) => {
      const st = ensureTs(c.self);
      const rec = st['counter:yanjiu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (rec.n < 3) { rec.n += 1; st['counter:yanjiu'] = rec; }
    }),

    // =================== 圣灵守护奥斯卡 (3425) ===================
    792: after((c) => {
      if (c.movedFirst) h.grantTurn(c.target, 792, 1, {spec: {op: 'blockAttack'}});
    }),
    1164: after((c) => {
      const flipped = reverseFoeUp({...c, h});
      if (Object.keys(flipped).length === 0) {
        clearStageSign(c.target, 'up');
        c.clearRound(c.target);
      }
    }),
    1226: after((c, a) => {
      h.grantTurn(c.self, 1226, a[0], {spec: {op: 'flatIncoming', amount: a[1]}});
      h.grantTurn(c.self, 1226, a[0], {spec: {op: 'turnEndNoHitDrain', amount: a[2]}});
    }),
    2125: after(() => {}), // passive check in Oscar's soul (increases blockStatus chance to 100%)
    2556: after((c) => {
      if (!c.state) return;
      const side = c.side ?? c.state.fighters.indexOf(c.self);
      if (side >= 0) ensureSideState(c.state, side).oscarBlessings = true;
    }),
    2557: after((c, a) => {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        for (const idx of a) {
          const sid = eng(idx);
          if (sid) putStatus(c, 'foe', sid, null);
        }
      }
    }),
    2558: after((c, a) => {
      if (clearStageSign(c.target, 'up')) {
        for (const idx of a) {
          const sid = eng(idx);
          if (sid) putStatus(c, 'foe', sid, null);
        }
      }
    }),

    // =================== 魔灵王·斯摩亚蒂 (3541) ===================
    571: after((c, a) => {
      h.grantTurn(c.target, 571, a[0], {spec: {op: 'delayedFixedBomb', amount: a[1]}});
    }),
    944: after((c, a) => {
      h.grantTurn(c.self, 944, a[0], {spec: {op: 'onFoeAttackDefPink', pct: a[1]}});
    }),
    1115: after((c, a) => {
      if (clearStageSign(c.self, 'down')) {
        h.grantTurn(c.target, 1115, null, {hits: a[0], spec: {op: 'blockAttack'}});
      }
    }),
    1162: after((c, a) => {
      h.grantTurn(c.self, 1162, a[0], {
        spec: {op: 'turnEndStatusOrFlatGuard', chance: a[1], statusId: eng(a[2]), hits: a[4], reduce: a[5]},
      });
    }),
    2458: out((c) => {
      if ((c.rawFactor ?? 1) < 1) {
        const boost = Math.round((1 - (c.rawFactor ?? 1)) * 100);
        h.grantTurn(c.self, 2458, 1, {spec: {op: 'pinkOutgoingAmp', pct: boost}});
      }
    }),
    2459: after((c, a) => {
      for (const k of STAT_KEYS) {
        const sv = c.self.stages[k] ?? 0;
        const fv = c.target.stages[k] ?? 0;
        if (sv < fv) { c.self.stages[k] = fv; c.target.stages[k] = sv; }
      }
      if (hasStatDown(c.target)) c.grantAttackImmune(c.self, {hits: a[0]});
      if (hasStatUp(c.self)) h.delayedAura(c, 2459, 1, {op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true});
    }),
  };
}
