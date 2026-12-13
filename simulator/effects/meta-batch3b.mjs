// Meta BP Batch 3B skill SideEffects: 帝皇之戎 (4950), 薇尔诗 (4000), 万霆神律·雷伊 (4946).
import {STAT_KEYS, applyOutgoingAmp, clearStageSign, addStage, hasStatUp} from './ops.mjs';
import {wasDamagePreventedOrResisted} from '../damage-result.mjs';
import {STATUS_DEFS, engineStatusFromClient, applyStatus} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

export const META_BATCH3B_SHAPES = {
  // 帝皇之戎 (4950)
  663: 'tcD',
  1054: 'D',
  1207: 'tn',
  1343: 'n',
  1616: '',
  1647: 'tffn',
  2533: 'cDn',
  2580: 't',
  2581: 'nn',
  2582: '',
  2583: '',
  2584: '',
  2585: 'tnn',
  2586: 'np',
  2587: 'nt',
  2588: 'pnpp',
  2589: '',
  // 薇尔诗 (4000)
  190: 't',
  412: 'f',
  1524: '',
  1767: '',
  1880: 'tptn',
  1892: 'tnfn',
  1922: 't',
  2075: 't',
  2351: 'dt',
  2489: '',
  2490: '',
  2491: '',
  2493: 'nnnnnnn',
  2494: 'nnnn',
  2495: 'p',
  2497: '',
  2500: '',
  2501: '',
  // 万霆神律·雷伊 (4946)
  794: 't',
  927: 'tff',
  1683: 't',
  1834: 'nnp',
  1885: 'fcD',
  2017: '',
  2570: '',
  2571: '',
  2572: '',
  2573: '',
  2574: 't',
  2591: 'np',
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

// 帝皇之戎 主位：0 = 帝皇之钺 (攻击主位), 1 = 帝皇之御 (防御/速度主位)
export function dihuangRole(f) {
  return f?.traitState?.['dihuang:role']?.n === 1 ? 1 : 0;
}
export function hasTao(f) {
  return (f?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'dihuangTao');
}
export function lianzhuLayers(f) {
  return Math.max(0, f?.traitState?.['counter:lianzhu']?.n ?? 0);
}
export function gainLianzhu(target, delta = 1, log = null) {
  if (!target || !(delta > 0)) return 0;
  const st = ensureTs(target);
  const rec = st['counter:lianzhu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n += delta;
  st['counter:lianzhu'] = rec;
  log?.(`${target.name} 获得 ${delta} 层「连诛」（当前 ${rec.n} 层）`);
  return rec.n;
}
export function isOffFieldTargetBlocked(state) {
  return (state?.fighters || []).some(
    f => f && f.hp > 0 && (f.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'blockOffFieldTarget'),
  );
}
/** 讨 (ED 577): 当持有「讨」的在场精灵成为己方场下精灵的效果目标时，该场下精灵获得 1 层「连诛」。 */
export function notifyBenchTargetedActive(state, benchFighter, activeTarget, log = null) {
  if (!benchFighter || !activeTarget || benchFighter === activeTarget) return 0;
  if (!hasTao(activeTarget)) return 0;
  if (isOffFieldTargetBlocked(state)) return 0;
  return gainLianzhu(benchFighter, 1, log);
}
/** 回合末检查持有「讨」的在场精灵是否正受己方场下被动支援（星执者/瀚宇星皇/混沌地王封邪之嶂/圣光灵神SP/显式标记），为对应场下精灵附加 1 层连诛。 */
export function triggerTaoBenchLianzhu(state, activeVictim, log = null) {
  if (!state?.teams || !activeVictim || !hasTao(activeVictim) || isOffFieldTargetBlocked(state)) return 0;
  const side = state.fighters?.indexOf(activeVictim) ?? -1;
  if (side < 0) return 0;
  const act = state.active?.[side];
  const ss = state.sideState?.[side];
  let granted = 0;
  for (let k = 0; k < state.teams[side].length; k++) {
    if (k === act) continue;
    const m = state.teams[side][k];
    if (!m) continue;
    const targetsActive = (m.monsterId === 4643 && ss?.starKeeper?.active && (ss.starKeeper.energy ?? 0) > 0)
      || (m.hp > 0 && m.monsterId === 3291)
      || (m.hp > 0 && m.monsterId === 3516 && (m.traitState?.['counter:fengxie']?.n ?? 0) > 0)
      || (m.hp > 0 && m.monsterId === 13311)
      || (m.hp > 0 && m._targetedActiveRound === (state.round ?? 0));
    if (targetsActive) {
      gainLianzhu(m, 1, log);
      granted += 1;
    }
  }
  return granted;
}
/** 2584 瀚宇星皇支援：挂载常驻「星皇之佑」（免疫异常与能力下降，受帝皇之戎魂印保护回合不减）。 */
export function applyStarEmperorBlessings(fighter, log = null) {
  if (!fighter || fighter.hp <= 0) return false;
  fighter.effects ??= [];
  if (!fighter.effects.some(e => e.id === 48 && e.turns == null && e.origin === 'soul')) {
    fighter.effects.push({
      id: 48, kind: 'round', turns: null, hits: null, shield: null, bind: 'self', origin: 'soul',
    });
  }
  if (!fighter.effects.some(e => e.spec?.op === 'statDownImmune' && e.turns == null)) {
    fighter.effects.push({
      id: 47, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'statDownImmune'},
    });
  }
  log?.(`${fighter.name} 获得「星皇之佑」（免疫异常与能力下降）`);
  return true;
}

// 万霆神律·雷伊 雷辰 (0..4) & 觉醒状态 (turns 0..3)
// 自身点亮的雷辰记录在 counter:leichen（s=1 表示当前连接仍可构成“ㄣ”形）；己方辰律记录在 counter:chenlv（effectDes 568：
// 辰律额外视为点亮的雷辰，上限 4 点）。
export function ownLeichen(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:leichen']?.n ?? 0));
}
export function chenlvPoints(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:chenlv']?.n ?? 0));
}
export const chenlvCount = chenlvPoints;
export function leichenCount(f) {
  return Math.min(4, ownLeichen(f) + chenlvPoints(f));
}
export function gainChenlv(c, fighter, delta = 1) {
  if (!fighter || !(delta > 0)) return 0;
  const gained = grantChenlv(fighter, delta, c?.state?.round ?? c?.round ?? 0, c?.log);
  const side = c?.side ?? c?.state?.fighters?.indexOf(fighter) ?? -1;
  if (side >= 0 && c?.state) {
    const ss = ensureSideState(c.state, side);
    ss.chenlv = Math.min(4, (ss.chenlv ?? 0) + gained);
  }
  // 辰律 (ED 568)：己方获得的当回合结束后消除对手回合类效果、能力提升并令其麻痹
  // 与 resolveChenlvTurnEnd 共用 leiyi:chenlvGain.a 标志防双触发
  fighter.effects ??= [];
  if (!fighter.effects.some(e => e.spec?.op === 'chenlvTurnEnd')) {
    fighter.effects.push({
      id: 2572, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'chenlvTurnEnd'},
    });
  }
  return gained;
}
export function leichenShaped(f) {
  return (f?.traitState?.['counter:leichen']?.s ?? 1) === 1;
}
export function isLeiyiAwakened(f) {
  return (f?.traitState?.['leiyi:awaken']?.l ?? 0) > 0;
}
/** 点亮 n 颗自身雷辰。shaped=false 表示本次点亮无法保证以“ㄣ”形连接（effectDes 444）。 */
export function lightLeichen(f, n, {shaped = true} = {}) {
  if (!f || !(n > 0)) return 0;
  if (!f.traitState) f.traitState = {};
  const rec = f.traitState['counter:leichen'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0, s: 1};
  const before = rec.n ?? 0;
  rec.n = Math.min(4, before + n);
  if (rec.s == null) rec.s = 1;
  if (!shaped && rec.n > before) rec.s = 0;
  f.traitState['counter:leichen'] = rec;
  return rec.n - before;
}
export function resetLeichen(f) {
  if (!f?.traitState) return;
  f.traitState['counter:leichen'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0, s: 1};
}
/** 2571 消耗末位的点亮的雷辰：先消耗自身雷辰，再消耗视为点亮雷辰的辰律。 */
export function consumeLeichen(f, n = 1) {
  let left = n;
  const own = f?.traitState?.['counter:leichen'];
  if (own && own.n > 0 && left > 0) { const d = Math.min(own.n, left); own.n -= d; left -= d; }
  const cl = f?.traitState?.['counter:chenlv'];
  if (cl && cl.n > 0 && left > 0) { const d = Math.min(cl.n, left); cl.n -= d; left -= d; }
  return n - left;
}
/**
 * 己方获得 n 点辰律（上限 4）。记录获得回合，当回合结束后由 resolveChenlvTurnEnd 消除对手回合类效果、能力提升并令其麻痹。
 */
export function grantChenlv(holder, n, round, log) {
  if (!holder || !(n > 0)) return 0;
  if (!holder.traitState) holder.traitState = {};
  const cl = holder.traitState['counter:chenlv'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = cl.n ?? 0;
  cl.n = Math.min(4, before + n);
  holder.traitState['counter:chenlv'] = cl;
  holder.traitState['leiyi:chenlvGain'] = {k: 'mark', a: 1, p: 0, l: 0, b: round ?? 0, e: 0};
  log?.(`己方获得 ${n} 点辰律（当前 ${cl.n}/4）`);
  return cl.n - before;
}

function reverseSelfStatDown(c) {
  let flipped = false;
  for (const k of STAT_KEYS) {
    if ((c.self.stages[k] ?? 0) < 0) {
      c.self.stages[k] = -c.self.stages[k];
      flipped = true;
    }
  }
  if (flipped) c.log(`${c.self.name} 反转了自身能力下降状态`);
  return flipped;
}

export function buildMetaBatch3B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // =================== 帝皇之戎 (4950) ===================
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
    1343: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        h.grantTurn(c.self, 1343, null, {hits: a[0], spec: {op: 'convertAttackDamage'}});
      }
    }},
    1616: out((c) => {
      if ((c.rawFactor ?? 1) > 1) c.forceStab = true;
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
    2580: after((c, a) => {
      let ok = false;
      if (dihuangRole(c.self) === 0) {
        if (c.self.statuses?.length) { c.self.statuses = []; ok = true; }
      } else {
        if (clearStageSign(c.target, 'up')) ok = true;
      }
      if (ok && c.target.hp > 0) {
        h.grantTurn(c.target, 2580, a[0], {spec: {op: 'switchBlock'}});
        c.log(`${c.self.name} 触发成功，${c.target.name} ${a[0]} 回合内无法主动切换精灵`);
      }
    }),
    2581: after((c, a) => {
      const st = ensureTs(c.self);
      const prevRec = st['dihuang:role'];
      const prevRole = dihuangRole(c.self);
      const nextRole = prevRole === 0 ? 1 : 0;
      const bonus = prevRec?.p ?? 0;
      if (bonus > 0) {
        if (prevRole === 0) {
          c.self.stats.atk = Math.max(1, (c.self.stats.atk ?? 0) - bonus);
          c.self.stats.spd = (c.self.stats.spd ?? 0) + bonus;
        } else {
          c.self.stats.spd = Math.max(1, (c.self.stats.spd ?? 0) - bonus);
          c.self.stats.atk = (c.self.stats.atk ?? 0) + bonus;
        }
      }
      st['dihuang:role'] = {k: 'counter', a: 1, p: bonus, l: 0, b: 0, e: 0, n: nextRole};
      const altType = nextRole === 0 ? 78 : 74; // 圣灵 战斗(78) / 战斗 自然(74)
      const hits = nextRole === 0 ? a[0] : a[1];
      h.grantTurn(c.self, 2581, null, {hits, spec: {op: 'bestAltType', types: [altType]}});
      c.log(`${c.self.name} 切换主位为「${nextRole === 0 ? '帝皇之钺' : '帝皇之御'}」`);
    }),
    2582: after(() => {}), // handled by canUseMoveSlot (exempt from PP check)
    2583: after((c) => {
      const marked = hasTao(c.target) || lianzhuLayers(c.target) > 0;
      if (dihuangRole(c.self) === 0) {
        h.grantTurn(c.target, 2583, marked ? 2 : 1, {spec: {op: 'blockStatus', chance: 100}});
      } else {
        putStatus(c, 'foe', marked ? 17 : 6, 1); // 瘫痪(17) or 疲惫(6)
      }
    }),
    2584: after((c) => {
      if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
      const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
      const team = side >= 0 ? c.state?.teams?.[side] : null;
      const alreadyHas = (team && team.some(m => m.monsterId === 3291))
        || c.self.traitState?.['dihuang:starEmperorJoined']?.a === 1;
      if (alreadyHas) return false;
      ensureTs(c.self)['dihuang:starEmperorJoined'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      if (side >= 0 && c.state) {
        ensureSideState(c.state, side).starEmperorJoined = true;
      }
      applyStarEmperorBlessings(c.self, c.log);
      c.log(`${c.self.name} 击败对手，将「瀚宇星皇」作为额外精灵加入己方背包（触发星皇之赐×2与常驻星皇之佑）`);
      return true;
    }),
    2585: after((c, a) => {
      if (hasTao(c.target)) c.grantAttackImmune(c.self, {turns: a[0]});
      if (lianzhuLayers(c.target) > 0) {
        c.grantAttackImmune(c.self, {hits: a[1]});
        grantImmuneStatusCharges(h, c, c.self, 2585, a[2]);
      }
    }),
    2586: after((c, a) => {
      h.grantTurn(c.self, 2586, null, {hits: a[0], spec: {op: 'ignoreReduce', pct: a[1]}});
    }),
    2587: after((c, a) => {
      const cnt = c.target.statuses?.length ?? 0;
      if (cnt > 0) {
        c.target.statuses = [];
        const turns = Math.min(4, Math.floor(cnt / Math.max(1, a[0])) * a[1]);
        if (turns > 0) putStatus(c, 'foe', 6, turns); // 无法行动 -> 疲惫
      }
    }),
    2588: out((c, a) => {
      if (c.movedFirst) {
        const entries = Math.max(0, (c.self.traitState?.['dihuang:entries']?.n ?? 1) - 1);
        const pct = Math.max(a[3], a[0] - Math.floor(entries / Math.max(1, a[1])) * a[2]);
        applyOutgoingAmp(c, pct, false);
      }
    }),
    2589: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        if (c.hook === 'outgoing') {
          if (dihuangRole(c.self) === 1) c.computeLimitZero = true;
        } else if (c.hook === 'afterAttack') {
          if (dihuangRole(c.self) === 0 && c.dealt > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, c.dealt);
            if (g > 0) c.log(`${c.self.name}（帝皇之钺）将攻击伤害额外恢复 ${g} 点体力`);
          }
        }
      },
    },

    // =================== 薇尔诗 (4000) ===================
    190: after((c, a) => {
      h.grantTurn(c.self, 190, a[0], {spec: {op: 'onHitClearUp'}});
    }),
    412: {
      hooks: ['afterAttack'],
      apply(c, a) {
        if (c.slot && c.self.hp * a[0] < c.self.maxHp && (c.slot.maxPp ?? 0) > c.slot.pp) {
          c.slot.pp += 1;
        }
      },
    },
    1524: after((c) => {
      let any = false;
      for (const k of STAT_KEYS) {
        const v = c.self.stages[k] ?? 0;
        if (v < 0) {
          c.self.stages[k] = 0;
          if (c.canStage?.(c.target, v) !== false) { addStage(c.target, k, v); any = true; }
        }
      }
      if (any) {
        const g = h.skillHeal(c, c.self, c.self.maxHp);
        c.log(`${c.self.name} 反馈能力下降成功，恢复 ${g} 点体力`);
      }
    }),
    1767: out((c) => { c.invertFoeUp = true; }),
    1880: after((c, a) => {
      const took = takeFoeUp({...c, h});
      if (Object.keys(took).length > 0) {
        h.delayedAura(c, 1880, a[0], {op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true});
      } else if (!hasStatUp(c.target)) {
        h.delayedAura(c, 1880, a[2], {op: 'priority', a: a[3]});
      }
    }),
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
    2489: {
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if ((c.target.statuses?.length ?? 0) > 0) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = 223; c.forceStab = true; }
        }
      },
    },
    2490: {
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if ((c.rawFactor ?? 1) < 1) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = 223; c.forceStab = true; }
        }
      },
    },
    2491: {
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if (c.self.traitState?.['mark:ppCleared']?.b === (c.state?.round ?? 0) - 1) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = 223; c.forceStab = true; }
        }
      },
    },
    2493: after((c, a) => {
      let restored = 0;
      for (const sl of c.self.moves || []) {
        const cap = sl.maxPp ?? 5;
        const add = Math.min(a[0], Math.max(0, cap - sl.pp));
        sl.pp += add;
        restored += add;
      }
      if (restored > 0 && c.target.hp > 0) {
        const prioLvl = Math.max(0, Math.floor(c.actionPriority ?? c.move?.Priority ?? 0));
        const dmg = Math.floor(restored / Math.max(1, a[1])) * a[2] * (2 ** prioLvl);
        const td = c.damage(c.target, dmg, {channel: 'trueDamage', source: c.self});
        if (td > 0) c.heal(c.self, td);
        c.log(`${c.self.name} 恢复 ${restored} 点 PP，附加 ${td} 点真实伤害`);
      }
    }),
    2494: after((c, a) => {
      const round = c.state.round;
      const attack = c.self.lastAttackTakenRound === round ? c.self.previousAttackStat
        : c.self.lastAttackTakenRound === round - 1 ? c.self.lastAttackStat : null;
      if (attack != null && c.target.hp > 0) {
        const typeId = (c.move?.SideEffect?.includes(2489) && (c.target.statuses?.length ?? 0) > 0)
          ? 223
          : (a[1] || 9);
        const eff = c.effectiveness ? c.effectiveness(typeId, c.target.type) : 1;
        const doublings = Math.floor(attack / Math.max(1, a[2])) * Math.max(1, a[3] || 1);
        const mult = 2 ** doublings;
        const dmg = Math.floor(a[0] * mult * eff);
        const fd = dmg > 0 ? h.hurt(c, c.target, {fixed: dmg}, 'attribute') : 0;
        const typeLabel = typeId === 223 ? '神灵' : (typeId === 9 ? '冰' : `系别${typeId}`);
        c.log(`${c.self.name} 附加 ${fd} 点${typeLabel}系伤害（克制 ×${eff}）`);
      }
    }),
    2495: after((c, a) => {
      if (c.self.lastAttackTakenRound !== (c.state?.round ?? 0) - 1) {
        const amt = Math.floor((c.self.maxHp * a[0]) / 100);
        c.addShield(c.self, amt);
        c.addBarrier(c.self, amt);
      }
    }),
    2497: after((c) => {
      if (c.self.statuses?.length) {
        const id = c.self.traitState?.['wei:previousImmune']?.n;
        if (id && c.self.statuses.some(s => s.id === id)) {
          for (const m of c.state.teams?.[c.side] ?? [c.self]) {
            m.traitState ??= {};
            m.traitState[`wei:immune:${id}`] = {k: 'mark', a: 1, l: 1, p: 0, b: 0, e: 0};
          }
        }
        c.self.statuses = [];
        c.log(`${c.self.name} 解除了自身全部异常状态`);
      }
    }),
    2500: out((c) => {
      // 自然(20)、光(12)、冰(9)、超能(10)、神灵(223) 最优系别
      c.bestMoveTypes = [20, 12, 9, 10, 223];
    }),
    2501: {
      hooks: ['voided', 'miss'],
      apply(c) {
        c.retryPower = 50 * 2 ** Math.floor(c.self.stats.spAtk / 260);
        c.log(`${c.self.name} 乐园之初诞以 ${c.retryPower} 威力重新结算`);
      },
    },

    // =================== 万霆神律·雷伊 (4946) ===================
    794: after((c, a) => {
      if (clearStageSign(c.target, 'up')) {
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
      hooks: ['voided'],
      apply(c) {
        c.clearRound(c.target);
        const g = h.skillHeal(c, c.self, c.self.maxHp);
        c.log(`${c.self.name} 技能失效反制，消除对手回合效果并恢复 ${g} 点体力`);
      },
    },
    2571: after((c) => {
      if (c.target.hp <= 0) return;
      const st = ensureTs(c.self);
      const cnt = leichenCount(c.self);
      if (cnt > 0) {
        consumeLeichen(c.self, 1);
        st['leiyi:executeTarget'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: c.target.monsterId};
        c.log(`${c.self.name} 消耗 1 颗雷辰，声明 ${c.target.name} 为秒杀对象！`);
      }
    }),
    2572: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        applyStatus(c.self, 32, 3, c.log, c.self, false, c.random, {convert: true}); // 雷解 (id 32)
        // 己方获得 1 点辰律（辰律额外视为点亮的雷辰，不再重复点亮自身雷辰）
        gainChenlv(c, c.self, 1);
        c.log(`${c.self.name} 击败对手，进入雷解并获得 1 点辰律（当前 ${chenlvPoints(c.self)}/4）`);
      }
    }),
    2573: pow((c) => {
      if (leichenCount(c.self) > 0) c.power += 160;
    }),
    2574: after((c, a) => {
      h.grantTurn(c.self, 2574, a[0], {spec: {op: 'blockOffFieldTarget'}});
    }),
    2591: after((c, a) => {
      if (c.target.hp > 0) {
        for (const sl of c.self.moves || []) if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + a[0]);
        h.grantTurn(c.self, 2591, 1, {spec: {op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true}});
      }
    }),
  };
}
