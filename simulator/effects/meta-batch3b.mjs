// Meta BP Batch 3B skill SideEffects: 帝皇之戎 (4950), 薇尔诗 (4000), 万霆神律·雷伊 (4946).
import {STAT_KEYS, applyOutgoingAmp, clearFoeStatUps, clearStageSign, addStage, hasStatUp} from './ops.mjs';
import {reflectStatDowns, reverseStatDowns} from '../kernel/stage-pipeline.mjs';
import {wasDamagePreventedOrResisted} from '../damage-result.mjs';
import {STATUS_DEFS, engineStatusFromClient, applyStatus,
  clearStatuses,
} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

export const META_BATCH3B_SHAPES = {
  // 共享 SE（原 4950 批次；专属 1343/1616/2580..2589 已迁至 spirits/4950-dihuangzhirong.mjs）
  663: 'tcD',
  1054: 'D',
  1207: 'tn',
  1647: 'tffn',
  2533: 'cDn',
  // 共享 SE（原 4000 批次；专属 SE 已迁至 spirits/4000-weiershi.mjs）
  1767: '',
  1892: 'tnfn',
  1922: 't',
  2075: 't',
  2351: 'dt',
  // 共享 SE（原 4946 批次；专属 2571/2572/2573/2591 已迁至 spirits/4946-leiyi.mjs）
  794: 't',
  927: 'tff',
  1683: 't',
  1834: 'nnp',
  1885: 'fcD',
  2017: '',
  2570: '',
  2574: 't',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}
function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export function isOffFieldTargetBlocked(state) {
  return (state?.fighters || []).some(
    f => f && f.hp > 0 && (f.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'blockOffFieldTarget'),
  );
}

// 帝皇之戎 (4950) 与 万霆神律·雷伊 (4946) 专属辅助及 SE 已迁至 simulator/spirits/

function reverseSelfStatDown(c) {
  const { changed: flipped } = reverseStatDowns(c, c.self, { respectLock: true });
  if (flipped) c.log(`${c.self.name} 反转了自身能力下降状态`);
  return flipped;
}

export function buildMetaBatch3B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // =================== 共享 SE（原 4950 批次；专属已迁至 spirits/4950-dihuangzhirong.mjs） ===================
    663: after((c, a) => {
      h.grantTurn(c.self, 663, a[0], {spec: {op: 'onFoeAttackStatus', chance: a[1], statusIdx: a[2]}});
    }),
    1054: after((c, a) => {
      if (reverseSelfStatDown(c)) {
        const sid = eng(a[0]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),
    1207: after((c, a) => {
      const took = takeFoeUp({...c, h});
      const keys = Object.keys(took);
      if (keys.length > 0) {
        // Double absorb: apply the stolen stages once more to self
        const vec = [0, 0, 0, 0, 0, 0];
        const idxMap = {atk: 0, def: 1, spAtk: 2, spDef: 3, spd: 4, acc: 5};
        for (const k of keys) if (k in idxMap) vec[idxMap[k]] = took[k];
        h.applyStageVector(c, c.self, vec);
        h.delayedAura(c, 1207, a[0], {op: 'priority', a: -a[1], actsOn: 'foe'}, c.self);
        c.log(`${c.self.name} 双倍吸取强化成功，${c.target.name} 下 ${a[0]} 回合先制-${a[1]}`);
      }
    }),
    1647: after((c, a) => {
      h.grantTurn(c.self, 1647, a[0], {
        spec: {op: 'customSkillAura', kind: 'drainOrTrue', frac: a[1], thresh: a[2], trueDmg: a[3]},
      });
    }),
    2533: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      for (const sl of c.self.moves || []) if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + a[2]);
      c.log(`${c.self.name} 异常未触发，全技能恢复 ${a[2]} 点 PP`);
    }),

    // =================== 共享 SE（原 4000 批次；专属已迁至 spirits/4000-weiershi.mjs） ===================
    1767: out((c) => { c.invertFoeUp = true; }),
    1892: after((c, a) => {
      h.grantTurn(c.self, 1892, a[0], {
        spec: {op: 'customSkillAura', kind: 'flatDrainOrTrue', amount: a[1], thresh: a[2], trueDmg: a[3]},
      });
    }),
    1922: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        h.grantTurn(c.target, 1922, a[0], {spec: {op: 'blockStatus', chance: 100}});
      }
    }},
    2075: after((c, a) => {
      if (c.target.hp > 0) h.delayedAura(c, 2075, a[0], {op: 'lockStatDown'}, c.target);
    }),
    2351: after((c, a) => {
      if (c.state) {
        c.self.effects.push({
          id: 2351, kind: 'pending', turns: 1, hits: null, shield: null, bind: 'self',
          spec: {op: 'notKoStatDownOrSwitchBlock', delta: -a[0], switchBlockTurns: a[1], target: c.target},
        });
      } else if (c.target.hp > 0) {
        h.buffAll(c, -a[0], c.target, () => {
          h.grantTurn(c.target, 2351, a[1] + 1, {bind: 'foe', spec: {op: 'switchBlock'}});
        });
      }
    }),

    // =================== 共享 SE（原 4946 批次；专属 2571/2572/2573/2591 在 spirits/4946-leiyi.mjs） ===================
    794: after((c, a) => {
      if (clearFoeStatUps(c, c.target).changed) {
        c.grantAttackDamageImmune(c.self, {turns: a[0]});
      }
    }),
    927: after((c, a) => {
      h.grantTurn(c.self, 927, a[0], {
        spec: {op: 'customSkillAura', kind: 'lowHpHealAndPink', frac: a[1], thresh: a[2]},
      });
    }),
    1683: after((c, a) => {
      h.grantTurn(c.self, 1683, a[0], {spec: {op: 'lockStatUp'}});
    }),
    1834: after((c, a) => {
      h.grantTurn(c.self, 1834, null, {hits: a[0], spec: {op: 'capAndReflectPink', cap: a[1], pct: a[2]}});
    }),
    1885: after((c, a) => {
      const {removed, gained, damageResult} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
      h.logDrain(c, removed, gained);
      if (wasDamagePreventedOrResisted(damageResult) && damageResult.reason !== 'subjugated' && rollStatusChance(c, a[1])) {
        const sid = eng(a[2]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),
    2017: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) ensureSideState(c.state, foeSide).nextFirstTurnNoPrio = true;
      }
    }),
    2570: {
      hooks: ['voided', 'miss'],
      apply(c) {
        c.clearRound(c.target);
        const g = h.skillHeal(c, c.self, c.self.maxHp);
        c.log(`${c.self.name} 技能未命中/失效反制，消除对手回合效果并恢复 ${g} 点体力`);
      },
    },
    2574: after((c, a) => {
      const turns = Math.max(1, Number(a[0]) || 1);
      if (c.state && (c.side === 0 || c.side === 1)) {
        const ss = ensureSideState(c.state, c.side);
        ss.blockOffFieldTurns = Math.max(ss.blockOffFieldTurns ?? 0, turns);
        c.log?.(`${c.self.name} 展开场下封锁，${turns} 回合内双方在场精灵无法成为场下精灵的效果目标`);
        return true;
      }
      h.grantTurn(c.self, 2574, turns, {spec: {op: 'blockOffFieldTarget'}});
      return true;
    }),
  };
}
