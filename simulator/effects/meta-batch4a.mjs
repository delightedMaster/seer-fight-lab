// Meta Top 30 Batch 4A skill SideEffects:
// 帝录天锋 (4903), 帝皇铠甲 (4930), 魂帝·天循道 (3847), 魔灵王·斯摩亚蒂 (3541) + shared SE 1164 (#3425 奥斯卡专属 SE -> simulator/spirits/3425-oscar.mjs).
import {STAT_KEYS, applyChanneledDamage, applyOutgoingAmp, clearFoeStatUps, clearStageSign, hasStatUp, hasStatDown, typeComponents} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, clearStatuses, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {reverseFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';
import {isOffFieldTargetBlocked} from './spec-op-handlers.mjs';
import {materializeUncertainty, registerUncertaintyKind} from '../kernel/worldline.mjs';
import {setFighterType} from '../kernel/type-pipeline.mjs';

registerUncertaintyKind('effect921BlockStatus', {
  materialize(state, value, fact, context = {}) {
    if (!value) return;
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f) return;
    f.effects ??= [];
    const isRoot = context?.mode === 'world' || context?.mode === 'evidence';
    if (isRoot && f.effects.some(e => e && e.id === 921 && e.spec?.op === 'blockStatus')) return;
    if (!isRoot) f.effects = f.effects.filter(e => !(e && e.id === 921 && e.spec?.op === 'blockStatus'));
    const effect = {
      id: 921, kind: 'turn', turns: Math.max(1, Number(fact.turns ?? 1)),
      hits: null, shield: null, bind: 'self', spec: { op: 'blockStatus', chance: 100 },
    };
    if (isRoot) effect.inferredFromHistory = true;
    f.effects.push(effect);
  },
  onObservedAction({ state, fact, act, cat, selfSide, selfSlot }) {
    if (fact.side !== selfSide || fact.slot !== selfSlot || cat !== 4 || fact.bornRound >= (state?.round ?? 0)) return;
    if (act.voided) return { value: 1 };
    return { drop: true };
  },
  lifecycle: { tickTurns: true, clearOnSwitchOut: true },
});

export const META_BATCH4A_SHAPES = {
  // 帝录天锋 (4903)
  1469: 'tp',
  1655: 'tbn',
  1959: 'cD',
  // 共享 SE（原 4930 批次；专属 1027/1818/2040/2527-2531 已迁至 spirits/4930-dihuangkaijia.mjs）
  1303: '',
  1803: '',
  1874: '',
  1926: 'n',
  2162: 'D',
  2316: 't',
  2532: 'nnp',
  // 共享 SE（原 3847 批次；专属 1078/1427/2057/2058/2284/2456/2526 已迁至 spirits/3847-tianxundao.mjs）
  921: 'cnt',
  1221: 'n',
  1878: 'f',
  // 共享 SE (3425 等多精灵共用)
  1164: '',
  // 魔灵王·斯摩亚蒂 (3541)
  571: 'tn',
  1115: 'n',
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

// (#4930 帝皇铠甲 -> spirits/4930-dihuangkaijia.mjs; #3847 魂帝·天循道 -> spirits/3847-tianxundao.mjs; #3425 -> spirits/3425-oscar.mjs)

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
      const foeDrain = a[1] > 0 ? a[1] : 0;
      h.grantTurn(c.self, 1655, a[0], {
        spec: {op: 'turnEndRestoreAllPp', amount: a[2], foeDrain},
      });
      if (foeDrain > 0) {
        c.log(`${c.self.name} ${a[0]} 回合内每回合末降低对手全技能 ${foeDrain} 点 PP 并恢复自身全技能 ${a[2]} 点 PP`);
      } else {
        c.log(`${c.self.name} ${a[0]} 回合内每回合末恢复自身全技能 ${a[2]} 点 PP`);
      }
    }),
    1959: {
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!c.clearRound(c.target).cleared) return false;
        const sid = eng(a[1]);
        if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return true;
        if (c.strike) c.strike.doubleOnFailedStatus = true;
        return true;
      },
    },
    // =================== 共享 SE（原 4930 批次） ===================
    1303: after((c) => {
      h.skillGate(c, 1303, 4, {op: 'emperorDrain'});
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
    1874: out((c) => {
      // 攻击时将自身全属性能力下降视为相应的能力提升状态（覆盖全部 STAT_KEYS，不止 atk/spAtk）
      if (STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) < 0)) c.invertSelfDown = true;
    }),
    1926: after((c, a) => {
      h.grantTurn(c.self, 1926, null, {hits: a[0], spec: {op: 'ignoreAttackImmune', attacksOnly: true}});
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
    2532: after((c, a) => {
      if (!c.state?.teams) return;
      const side = c.side ?? c.state.fighters.indexOf(c.self);
      const offDmg = c.state.sideState?.[side]?.offFieldDmgTaken ?? 0;
      if (offDmg > 0 && c.target.hp > 0) {
        const cap = Math.floor((c.target.maxHp * a[2]) / 100);
        const amt = Math.min(cap, Math.floor(offDmg / Math.max(1, a[0])) * a[1]);
        if (amt > 0) {
          // 实机验证（#13 冰凌·拥天对天启帝君/满抗性精灵均造成 100% 满额汲取）：
          // SE 2532 属于直接体力汲取（direct），无视粉伤抗性与帝君之御，仍尊重锁血类致死存活。
          const dealt = applyChanneledDamage(c, c.target, amt, 'direct');
          if (!isOffFieldTargetBlocked(c.state)) {
            for (const mate of c.state.teams[side]) {
              if (mate && mate !== c.self && mate.hp > 0 && !mate.vanished) {
                if (typeof h?.skillHeal === 'function') h.skillHeal(c, mate, dealt);
                else if (typeof c.heal === 'function') c.heal(mate, dealt);
                else mate.hp = Math.min(mate.maxHp, mate.hp + dealt);
              }
            }
          }
        }
      }
    }),

    // =================== 共享 SE（原 3847 批次） ===================
    921: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          if (roll(c, a[0])) {
            c.outgoingMul *= a[1];
            ensureTs(c.self)['mark:921hit'] = {k: 'mark', a: 1, p: 0, l: 0, b: c.state?.round ?? 0, e: 0};
          }
        } else if (c.hook === 'afterAttack') {
          const side = 1 - c.side;
          const slot = c.state?.active?.[side] ?? 0;
          const bornRound = c.state?.round ?? 0;
          if (c.observed && a[0] > 0 && a[0] < 100) {
            c.recordUncertainty?.('effect921BlockStatus', {
              side,
              slot,
              bornRound,
              p: (100 - a[0]) / 100,
              turns: a[2],
            });
          } else if (c.self.traitState?.['mark:921hit']?.b !== bornRound) {
            materializeUncertainty(
              c.state,
              'effect921BlockStatus',
              1,
              { side, slot, bornRound, turns: a[2] },
              { mode: c.observed ? 'observed-direct' : 'live', log: c.log, state: c.state },
            );
          }
        }
      },
    },
    1221: {hooks: ['skillEffect'], apply(c, a) {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        grantImmuneStatusCharges(h, c, c.self, 1221, a[0]);
      }
    }},
    1878: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared === 0 && c.target.hp > 0) {
        const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / Math.max(1, a[0])));
        h.logDrain(c, removed, gained);
      }
    }},

    // =================== 共享 SE (1164) ===================
    1164: {hooks: ['skillEffect'], apply(c) {
      const flipped = reverseFoeUp({...c, h});
      if (Object.keys(flipped).length === 0) {
        clearFoeStatUps(c, c.target);
        c.clearRound(c.target);
      }
    }},

    // =================== 魔灵王·斯摩亚蒂 (3541) / 原始黑洞·尤纳斯 (4717) ===================
    // 571: {0}回合后若自身出手则造成{1}点固定伤害（绑定自身、turns=a[0]+1、于第 a[0] 个后续回合出手时引爆，重复使用不叠加）
    571: after((c, a) => {
      const exists = (c.self.effects || []).some(e => e.spec?.op === 'delayedFixedBomb' && e.spec?.actsOn === 'foe' && (e.turns == null || e.turns > 0));
      if (exists) return false;
      h.grantTurn(c.self, 571, a[0] + 1, { gate: 'skill', spec: { op: 'delayedFixedBomb', amount: a[1], sourceSide: c.side, actsOn: 'foe' } });
      return true;
    }),
    1115: after((c, a) => {
      if (clearStageSign(c.self, 'down')) {
        h.grantTurn(c.target, 1115, null, {hits: a[0], spec: {op: 'blockAttack'}});
      }
    }),
  };
}
