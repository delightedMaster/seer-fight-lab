// Meta Top 30 Batch 4B skill SideEffects:
// 天启帝君 (3550), 星光·艾欧丽娅 (4911), 星辰万象·天启星魂 (4677), 镇世神岳·玄武 (4995), 湮灭之主·咤克斯 (4762).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {reconcileObservedStageRoll} from '../kernel/observed-reconcile.mjs';
import {STAT_KEYS, applyOutgoingAmp, clearFoeStatUps, clearMoveSlotsPp, clearStageSign, addStage, devilCurseLayers, addDevilCurse, isBenchActive} from './ops.mjs';
export {devilCurseLayers, addDevilCurse};
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

export const META_BATCH4B_SHAPES = {
  // 天启帝君 (3550)
  1208: 'n',
  1298: '',
  1299: '',
  1300: 'tpnn',
  1302: 'dc',
  1304: 'tp',
  1305: 'nn',
  1306: '',
  1308: '',
  // 星光·艾欧丽娅 (4911)
  1099: 'n',
  1515: 'npnnp',
  2039: 'tcDn',
  2142: '',
  2176: 'cD',
  2247: '',
  2503: '',
  2505: 'Dnnn',
  // 共享 SE (1056/1674)
  1056: 't',
  1674: 'tfn',
  // 镇世神岳·玄武 (4995)
  165: 'td',
  1119: 'tn',
  1447: 'fcD',
  1852: 'd',
  1856: 'd',
  2012: '',
  2105: '',
  2157: '',
  2271: 'tcDn',
  2422: '',
  2592: 'nn',
  2593: '',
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

export function isBenchHpLockedByWuxin(state) {
  if (!state) return false;
  return [0, 1].some(s => (state.teams?.[s] || [state.fighters?.[s]]).some(m => m && !m.vanished && m.monsterId === 4500));
}

function statByClientCode(f, code) {
  // Client stat index: 0=atk, 1=def, 2=spAtk, 3=spDef, 4=spd, 5=hp
  const map = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'hp'];
  const k = map[code] ?? 'spd';
  return k === 'hp' ? f.maxHp : (f.stats?.[k] ?? 300);
}

export function buildMetaBatch4B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // =================== 天启帝君 (3550) ===================
    1208: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.target, 1208, null, {hits: a[0], spec: {op: 'blockAttack'}});
      }
    }),
    1298: after((c) => {
      const cleared = clearFoeStatUps(c, c.target).changed;
      if (cleared) {
        c.log(`${c.target.name} 的能力提升被清除`);
        if (c.state?.teams && !isBenchHpLockedByWuxin(c.state)) {
          const foeSide = c.state.fighters.indexOf(c.target);
          if (foeSide >= 0) {
            const act = c.state.active?.[foeSide];
            const bench = c.state.teams[foeSide].filter((m, k) => k !== act && isBenchActive(m));
            if (bench.length) {
              const victim = bench[Math.floor(c.random() * bench.length)];
              const cut = Math.floor(victim.maxHp / 4);
              const before = victim.hp;
              victim.hp = Math.max(1, victim.hp - cut);
              c.log(`${c.self.name} 消强成功，扣除敌方场下 ${victim.name} ${before - victim.hp} 点体力（剩余 ${victim.hp}）`);
            }
          }
        }
      }
    }),
    1299: after((c) => {
      h.grantTurn(c.self, 1299, 3, {spec: {op: 'tianqiPrisonAura'}});
    }),
    1300: after((c, a) => {
      h.grantTurn(c.self, 1300, a[0], {spec: {op: 'incoming', kind: 'attack', pct: a[1]}});
      h.grantTurn(c.self, 1300, a[0], {spec: {op: 'onHighHitStatusOrClear', thresh: a[2], count: a[3]}});
    }),
    1302: after((c, a) => {
      const falseOps = [{fighter: c.self, delta: a[0]}];
      if (c.target?.stages) {
        for (const k of STAT_KEYS) {
          const pos = Number(c.target.stages[k] ?? 0);
          if (pos > 0) {
            falseOps.push({fighter: c.target, delta: -pos, keys: [k]});
            falseOps.push({fighter: c.self, delta: pos, keys: [k]});
          }
        }
      }
      const doubled = reconcileObservedStageRoll(c, a[1], [{fighter: c.self, delta: a[0] * 2}], falseOps);
      if (doubled) {
        h.buffAll(c, a[0] * 2, c.self);
      } else {
        h.buffAll(c, a[0], c.self);
        takeFoeUp({...c, h});
      }
    }),
    1304: after((c, a) => {
      h.delayedAura(c, 1304, a[0], {op: 'ignoreDefPct', pct: a[1]});
    }),
    1305: after((c, a) => {
      const alive = c.self.teamAlive ?? 1;
      const dead = c.self.teamDead ?? 0;
      if (alive > 0) h.skillHeal(c, c.self, alive * a[0]);
      if (dead > 0 && c.target.hp > 0) h.hurt(c, c.target, {fixed: dead * a[1]}, 'fixed');
    }),
    1306: after((c) => {
      if ((c.dealt ?? 0) < 350 && c.state?.teams && !isBenchHpLockedByWuxin(c.state)) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          const act = c.state.active?.[foeSide];
          for (let k = 0; k < c.state.teams[foeSide].length; k++) {
            const m = c.state.teams[foeSide][k];
            if (k !== act && isBenchActive(m) && m.hp > 1) m.hp = Math.max(1, m.hp - 100);
          }
        }
      }
    }),
    1308: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        ensureTs(c.self)['tianqi:noDecay'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      }
    }),

    // =================== 星光·艾欧丽娅 (4911) ===================
    1099: after((c, a) => {
      if (clearFoeStatUps(c, c.target).changed) grantImmuneStatusCharges(h, c, c.self, 1099, a[0]);
    }),
    1515: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          if (c.target.maxHp > a[0]) applyOutgoingAmp(c, a[1], {extra: false});
        } else if (c.hook === 'afterAttack') {
          if (c.target.maxHp < a[2] && c.target.hp > 0) {
            const val = statByClientCode(c.self, a[3]);
            h.applyPink(c, c.target, Math.floor((val * a[4]) / 100));
          }
        }
      },
    },
    2039: after((c, a) => {
      h.grantTurn(c.self, 2039, a[0], {
        spec: {op: 'onStatUpClearedStatusOrImmune', chance: a[1], statusId: eng(a[2]), hits: a[3]},
      });
    }),
    2142: prio((c) => {
      // 2142: 无视对手正先制等级 — 统一由 RuleCenter (IGNORE_FOE_PRIORITY) 在 resolveRoundPriorities 中清零对手正先制
      return false;

    }),
    2176: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      const data = c.data ?? c.state?.data;
      const lookupMove = (m) => data?.movesById?.get?.(m.id)
        ?? data?.moves?.find?.(x => x.ID === m.id)
        ?? null;
      let best = null;
      let bestPower = -1;
      for (const m of c.target.moves || []) {
        if (!((m.pp ?? 0) > 0)) continue;
        const mv = lookupMove(m);
        const cat = Number(mv?.Category ?? m._cat ?? m.Category ?? m.category ?? 0);
        if (![1, 2].includes(cat)) continue;
        const pwr = Number(mv?.Power ?? m.power ?? m.Power ?? 0);
        if (pwr > bestPower) {
          bestPower = pwr;
          best = m;
        }
      }
      if (best) {
        clearMoveSlotsPp(c.target, [best], c);
        c.log(`${c.target.name} 威力最高的攻击技能 PP 归零`);
      }
    }),
    2247: prio((c) => {
      if ((c.self.teamAlive ?? 1) === 1) c.priorityAdd += 1;
    }),
    2503: out((c) => {
      if (c.target.traitState?.['aiou:duel']?.a === 1 || (c.target.traitState?.['aiou:duelDefeat']?.a === 1 && (c.target.teamAlive ?? 1) > 1)) {
        c.ignoreReduce = 100;
      }
    }),
    2505: after((c, a) => {
      const st = ensureTs(c.self);
      const used = st['aiou:2505used']?.n ?? 0;
      const val = statByClientCode(c.self, a[2]);
      const maxUses = Math.floor(val / Math.max(1, a[1])) * Math.max(1, a[3]);
      if (used >= maxUses) return false;
      const sid = eng(a[0]);
      if (sid && putStatus(c, 'foe', sid, null)) {
        st['aiou:2505used'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: used + 1};
        return true;
      }
      return false;
    }),

    // =================== 共享 SE (1056/1674) ===================
    1056: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.target, 1056, a[0], {spec: {op: 'blockStatus', chance: 100}});
      }
    }),
    1674: after((c, a) => {
      h.grantTurn(c.self, 1674, a[0], {
        spec: {op: 'customSkillAura', kind: 'drainOrTrue', frac: a[1], thresh: 1, trueDmg: a[2]},
      });
    }),
    // =================== 镇世神岳·玄武 (4995) ===================
    165: after((c, a) => {
      h.turnAura(c, 165, a[0], {op: 'stageVec', vec: [0, a[1], 0, a[1], 0, 0]});
    }),
    1119: {
      hooks: ['skillEffect'],
      apply(c, a) {
        const c1 = clearStageSign(c.self, 'up');
        const c2 = clearFoeStatUps(c, c.target).changed;
        if (c1 || c2) h.delayedAura(c, 1119, a[0], {op: 'priority', a: a[1]});
      },
    },
    1447: after((c, a) => {
      if (c.self.hp * a[0] > c.self.maxHp && rollStatusChance(c, a[1])) {
        const sid = eng(a[2]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),
    1852: after((c, a) => {
      const hasUp = STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) > 0);
      if (hasUp) clearStageSign(c.self, 'up');
      else h.buffAll(c, a[0], c.self);
    }),
    1856: after((c, a) => {
      const hadDown = STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) < 0);
      if (hadDown) {
        for (const k of STAT_KEYS) {
          const v = c.self.stages[k] ?? 0;
          if (v < 0) addStage(c.self, k, -v);
        }
      }
      h.buffAll(c, a[0], c.self);
    }),
    2012: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) ensureSideState(c.state, foeSide).nextFirstTurnBlockAtk = true;
      }
    }),
    2105: {
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2105, a, 'noko');
        // 未击败对手则令对方场下阵亡的首位精灵消逝（含阵亡的衍生龙）
        if (c.target.hp > 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          const deadMate = c.state.teams?.[foeSide]?.find(m => m.hp <= 0 && !m.vanished);
          if (deadMate) {
            deadMate.vanished = true;
          } else {
            const ss = c.state.sideState?.[foeSide];
            const foeQiao = c.state.teams?.[foeSide]?.find(m => m.monsterId === 4186) || (c.target.monsterId === 4186 ? c.target : null);
            if (ss?.jinzuAlive === false && !ss.jinzuVanished) {
              ss.jinzuVanished = true;
              if (foeQiao?.traitState?.['qiao:jinzu']) foeQiao.traitState['qiao:jinzu'].v = 1;
            } else if (ss?.xuanyuanAlive === false && !ss.xuanyuanVanished) {
              ss.xuanyuanVanished = true;
              if (foeQiao?.traitState?.['qiao:xuanyuan']) foeQiao.traitState['qiao:xuanyuan'].v = 1;
            }
          }
        }
        }
      },
    },
    2157: out((c) => {
      // id2157：将自身的防御/特防能力提升分别视为攻击/特攻能力提升：与自身已有强弱化相加，上限 +6
      const isSp = Number(c.move?.Category) === 2;
      const atkKey = isSp ? 'spAtk' : 'atk';
      const defKey = isSp ? 'spDef' : 'def';
      const defUp = Math.max(0, c.self.stages?.[defKey] ?? 0);
      if (defUp <= 0) return;
      const rawAtkStage = c.self.stages?.[atkKey] ?? 0;
      const baseStage = (c.invertSelfDown && rawAtkStage < 0) ? -rawAtkStage : rawAtkStage;
      const effStage = Math.min(6, baseStage + defUp);
      if (effStage === baseStage) return;
      const stageMul = n => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
      c.outgoingMul *= stageMul(effStage) / stageMul(baseStage);
    }),
    2271: after((c, a) => {
      h.grantTurn(c.self, 2271, a[0], {
        spec: {op: 'onStatUpClearedStatusOrCrit', chance: a[1], statusId: eng(a[2]), hits: a[3]},
      });
    }),
    2422: out((c) => {
      const sh = c.self.shield ?? 0;
      if (sh > 0) {
        const baseAtk = Number(c.move?.Category) === 2 ? (c.self.stats.spAtk || 300) : (c.self.stats.atk || 300);
        c.outgoingMul *= (baseAtk + sh) / Math.max(1, baseAtk);
      }
    }),
    2592: after((c, a) => {
      if ((c.dealt ?? 0) === 0 && c.target.hp > 0) {
        const val = statByClientCode(c.self, a[1]);
        const pct = a[0] > 0 ? a[0] : 100;
        h.hurt(c, c.target, {fixed: Math.floor((val * pct) / 100)}, 'fixed');
      }
    }),
    2593: {
      hooks: ['voided'],
      apply(c) {
        c.clearRound(c.target);
        putStatus(c, 'foe', 9, null); // 石化
      },
    },
  };
}

// SE #2142 (4911 星光·艾欧丽娅 歼世灭尽的隆冬): 无视对手正先制等级（忽略常规正先制，不锁必先）
registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b4b:effect2142',
  ({ move, foePriority }) => Boolean(move?.SideEffect?.includes(2142) && foePriority > 0 && foePriority < 1000),
  { priority: 40 });
