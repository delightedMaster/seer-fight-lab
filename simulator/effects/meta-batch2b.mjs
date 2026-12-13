// Meta Top 20 Batch 2B skill SideEffects: 神觉·米斯蒂克 (4676), 极渊DS-001 (4797), 圣光莫妮卡 (3711), 蓓丽安特 (4643).
import {STAT_KEYS, applyOutgoingAmp, clearMoveSlotsPp, replenishGuards} from './ops.mjs';
import {wasDamagePreventedOrResisted} from '../damage-result.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, clearStatus, applyStatus} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export const META_BATCH2B_SHAPES = {
  // 神觉·米斯蒂克 (4676)
  717: 'tff',
  907: 'n',
  1428: 'ctvvvvvv',
  1684: 't',
  1827: 'n',
  1848: '',
  2076: 'tffn',
  2148: 'n',
  2211: 'ntn',
  2212: 'tnD',
  2213: 'p',
  2214: 'p',
  // 极渊DS-001 (4797)
  886: 'p',
  1808: 'p',
  1814: 'tcDf',
  2117: 'DD',
  2245: 'nn',
  2303: 'fDfn',
  2320: 'tvvvvvvt',
  2321: 'nt',
  2322: '',
  // 圣光莫妮卡 (3711)
  738: 'tt',
  1047: 'cDf',
  1383: 'd',
  1384: 'n',
  1385: '',
  1386: 'n',
  2425: 'pnn p'.replace(' ', ''),
  2426: '',
  2430: 'D',
  2432: 'nn',
  // 蓓丽安特 (4643)
  931: 'n',
  1314: 'n',
  1654: 'n',
  1702: 'n',
  1908: 'cfcf',
  2067: 'tcn f'.replace(' ', ''),
  2102: 'tcn',
  2167: 'ft',
  2168: 'tn',
  2169: 'dt',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const ALL_RANDOM_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name))).filter(Boolean);
const WEAK_RANDOM_IDS = [...new Set([...ALL_RANDOM_IDS.filter(id => STATUS_DEFS[id]?.tab === 2), 38])];

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

export function chiyongLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.['counter:chiyong']?.n ?? 0));
}

export function addChiyongLock(target, count, log) {
  const st = ensureTs(target);
  const rec = st['counter:chiyong'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n ?? 0;
  const overflow = Math.max(0, before + count - 3);
  rec.n = Math.min(3, before + count);
  st['counter:chiyong'] = rec;
  log?.(`${target.name} 获得 ${count} 层蚩庸之锁（当前 ${rec.n}/3 层）`);
  return overflow;
}

export function hasComputeLimit(f) {
  return f?.traitState?.['ds:limit']?.a === 1;
}

export function ningjieLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:ningjie']?.n ?? 0));
}

export function qionghuaLayers(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:qionghua']?.n ?? 0));
}

export function starRecordedStatus(state, side) {
  return state?.sideState?.[side]?.starKeeper?.recordedStatusId ?? 8; // 默认记录睡眠 (id 8, 控制类)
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

export function buildMetaBatch2B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // =================== 神觉·米斯蒂克 (4676) ===================
    717: after((c, a) => {
      h.grantTurn(c.self, 717, a[0], {spec: {op: 'customSkillAura', kind: 'lowHpDoubleDrain', frac: a[1], thresh: a[2]}});
      c.log(`${c.self.name} ${a[0]} 回合内使用技能吸取对手最大体力 1/${a[1]}（低血翻倍）`);
    }),
    907: after((c, a) => {
      if (!reverseSelfStatDown(c)) return;
      const avail = (c.target.moves || []).filter(m => m.pp > 0);
      const picked = h.pickSome(avail, a[0], c.random);
      const changed = clearMoveSlotsPp(c.target, picked, c);
      if (changed) c.log(`${c.self.name} 反转成功，令 ${c.target.name} 随机 ${picked.length} 个技能 PP 归零`);
    }),
    1428: after((c, a) => {
      if (roll(c, a[0])) h.buffAll(c, -1, c.target);
      const vec = a.slice(2, 8);
      h.grantTurn(c.target, 1428, a[1], {spec: {op: 'turnEndStage', vec}});
      c.log(`${c.target.name} ${a[1]} 回合内每回合结束能力下降`);
    }),
    1684: after((c, a) => {
      h.grantTurn(c.target, 1684, a[0], {spec: {op: 'lockStatDown'}});
      c.log(`${c.target.name} ${a[0]} 回合内能力下降状态无法被解除或反转`);
    }),
    1827: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        if (c.self.hp > 0) {
          h.grantTurn(c.self, 1827, null, {countBased: true, spec: {op: 'blockStatus', chance: 100, actsOn: 'foe', left: a[0]}});
        } else if (c.state?.teams) {
          const foeSide = c.state.fighters?.indexOf(c.target) ?? -1;
          const nextFoe = foeSide >= 0 ? c.state.teams[foeSide]?.find(m => m !== c.target && m.hp > 0) : null;
          if (nextFoe) {
            h.grantTurn(nextFoe, 1827, null, {countBased: true, spec: {op: 'blockStatus', chance: 100, left: a[0]}});
          }
        }
        c.log(`${c.self.name} 击败对手，对手下 ${a[0]} 次属性技能无效`);
      }
    }),
    1848: prio((c) => {
      if (STAT_KEYS.some(k => (c.target.stages?.[k] ?? 0) < 0)) c.priorityAdd += 2;
    }),
    2076: after((c, a) => {
      h.grantTurn(c.self, 2076, a[0], {
        spec: {op: 'customSkillAura', kind: 'drainOrBenchHeal', frac: a[1], thresh: a[2], benchHeal: a[3]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能吸取对手 1/${a[1]}（未减血则回复场下队友 ${a[3]} 体力）`);
    }),
    2148: after((c, a) => { grantImmuneStatusCharges(h, c, c.self, 2148, a[0]); }),
    2211: after((c, a) => {
      const overflow = addChiyongLock(c.target, a[0], c.log);
      if (overflow > 0) {
        h.delayedAura(c, 2211, a[1], {op: 'priority', a: -a[2], actsOn: 'foe'}, c.self);
        c.log(`蚩庸之锁溢出，${c.target.name} 下 ${a[1]} 回合先制-${a[2]}`);
      }
    }),
    2212: after((c, a) => {
      h.grantTurn(c.self, 2212, a[0], {spec: {op: 'lowPowerStatusOrBlock', maxPower: a[1], statusIdx: a[2]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手使用威力≤${a[1]} 攻击时触发异常，否则抵挡`);
    }),
    2213: after((c, a) => {
      if (c.self.hp <= 0) return;
      const spent = c.self.hp;
      const grant = Math.floor((spent * a[0]) / 100);
      const side = c.side ?? c.state?.fighters?.indexOf(c.self);
      if (side >= 0 && c.state) {
        const ss = ensureSideState(c.state, side);
        ss.nextShield = (ss.nextShield ?? 0) + grant;
        ss.nextBarrier = (ss.nextBarrier ?? 0) + grant;
      }
      c.log(`${c.self.name} 消耗全部 ${spent} 点体力，己方下只精灵将获得 ${grant} 点护盾与护罩`);
      c.damage(c.self, spent, {channel: 'recoil', source: c.self});
    }),
    2214: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        const layers = chiyongLayers(c.target);
        if (layers <= 0) return;
        const moveCat = m => Number(m._cat ?? m.Category ?? m.category ?? c.data?.movesById?.get?.(m.id)?.Category ?? 0);
        const atkWithPp = (c.target.moves || []).filter(m => m.pp > 0 && moveCat(m) !== 4);
        if (c.hook === 'outgoing') {
          if (atkWithPp.length < layers) {
            applyOutgoingAmp(c, a[0], false);
            c.log(`${c.target.name} 可清零攻击技能不足 ${layers} 个，${c.self.name} 伤害提升 ${a[0]}%`);
          }
        } else if (c.hook === 'afterAttack') {
          const picked = h.pickSome(atkWithPp, layers, c.random);
          const changed = clearMoveSlotsPp(c.target, picked, c);
          if (changed) c.log(`蚩庸之锁触发，令 ${c.target.name} ${picked.length} 个攻击技能 PP 归零`);
        }
      },
    },

    // =================== 极渊DS-001 (4797) ===================
    886: after((c, a) => {
      h.grantTurn(c.self, 886, null, {hits: 1, spec: {op: 'nextDefIgnore', pct: a[0]}});
      c.log(`${c.self.name} 下次攻击忽略对手双防 ${a[0]}%`);
    }),
    1808: {
      hooks: ['outgoing', 'skillEffect'],
      apply(c, a) {
        const hasRound = (c.target.effects || []).some(e => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin);
        if (c.hook === 'outgoing') {
          if (hasRound) applyOutgoingAmp(c, a[0], false);
        } else if (c.hook === 'skillEffect') {
          if (hasRound) c.clearRound(c.target);
        }
      },
    },
    1814: after((c, a) => {
      h.grantTurn(c.self, 1814, a[0], {
        spec: {op: 'customSkillAura', kind: 'statusOrDrain', chance: a[1], statusIdx: a[2], frac: a[3]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能 ${a[1]}% 附加异常，未触发则吸取 1/${a[3]}`);
    }),
    2117: after((c, a) => {
      const fromId = eng(a[0]);
      const toId = eng(a[1]);
      if (!fromId || !toId) return;
      const existing = (c.target.statuses || []).find(s => s.id === fromId);
      if (existing) {
        clearStatus(c.target, fromId);
        applyStatus(c.target, toId, existing.turns ?? 2, c.log, c.self, false, c.random, {convert: true});
      }
    }),
    2245: after((c, a) => {
      const dead = c.self.teamDead ?? 0;
      if (dead > 0) {
        replenishGuards(c, 2245, dead * a[0], dead * a[1]);
      }
    }),
    2303: after((c, a) => {
      if (c.self.hp >= c.self.maxHp) {
        const cost = Math.floor(c.self.maxHp / a[0]);
        c.damage(c.self, cost, {channel: 'percent', source: c.self});
        const sid = eng(a[1]);
        if (sid) putStatus(c, 'foe', sid, null);
      } else {
        const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[2]));
        h.logDrain(c, removed, gained);
        for (const slot of c.target.moves || []) slot.pp = Math.max(0, slot.pp - a[3]);
        c.log(`${c.target.name} 所有技能 PP 减少 ${a[3]}`);
      }
    }),
    2320: after((c, a) => {
      const vec = a.slice(1, 7);
      const round = c.state?.round ?? 0;
      h.grantTurn(c.self, 2320, a[0], {
        spec: {op: 'customSkillAura', kind: 'dropOrBlockAtk', vec, blockTurns: a[7]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能令对手能力下降，未触发则令其下 ${a[7]} 回合攻击技能无效`);
      if (c.target.hp > 0 && c.self._fired2320Round !== round) {
        c.self._fired2320Round = round;
        const ok = h.applyStageVector(c, c.target, vec);
        if (!ok) {
          h.delayedAura(c, 2320, a[7], {op: 'blockAttack'}, c.target);
          c.log(`${c.target.name} 能力下降未触发，下 ${a[7]} 回合攻击技能无效`);
        }
      }
    }),
    2321: after((c, a) => {
      if (c.dealt < a[0] && c.target.hp > 0) {
        h.grantTurn(c.target, 2321, a[1], {spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 攻击伤害低于 ${a[0]}，${c.target.name} ${a[1]} 回合内属性技能无效`);
      }
    }),
    2322: {
      hooks: ['onUse', 'outgoing'],
      apply(c) {
        if (c.hook === 'onUse') {
          if (c.self.statuses?.length) {
            c.self.statuses = [];
            c.log(`${c.self.name} 使用技能解除了自身异常状态`);
          }
        } else if (c.hook === 'outgoing') {
          if (hasComputeLimit(c.self)) {
            c.computeLimitZero = true;
            c.log(`${c.self.name} 处于算力限制，本次攻击无法造成攻击伤害`);
          }
        }
      },
    },

    // =================== 圣光莫妮卡 (3711) ===================
    738: after((c, a) => {
      h.grantTurn(c.self, 738, a[0], {spec: {op: 'onFoeStatusBlockAtk', blockTurns: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手使用属性技能后，其下 ${a[1]} 回合攻击技能无效`);
    }),
    1047: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[2]));
      h.logDrain(c, removed, gained);
    }),
    1383: after((c, a) => {
      const layers = c.self.traitState?.['counter:natBless']?.n ?? 0;
      h.buffAll(c, layers > 0 ? a[0] * 2 : a[0], c.self);
    }),
    1384: after((c, a) => {
      const st = ensureTs(c.self);
      const rec = st['counter:natBless'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      rec.n += a[0];
      st['counter:natBless'] = rec;
      c.log(`${c.self.name} 获得 ${a[0]} 层自然祝福（当前 ${rec.n} 层）`);
    }),
    1385: after((c) => {
      const rec = c.self.traitState?.['counter:natBless'];
      const n = rec?.n ?? 0;
      if (n <= 0) return;
      rec.n = 0;
      const avail = (c.target.moves || []).filter(m => m.pp > 0);
      const picked = h.pickSome(avail, n, c.random);
      const changed = clearMoveSlotsPp(c.target, picked, c);
      c.log(`${c.self.name} 消耗 ${n} 层自然祝福，令 ${c.target.name} ${changed ? picked.length : 0} 个技能 PP 归零`);
    }),
    1386: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        const rec = c.self.traitState?.['counter:natBless'];
        if (rec?.n > 0) rec.n = Math.max(0, rec.n - a[0]);
      }
    }),
    2425: out((c, a) => {
      const allMoves = [...(c.self.moves || []), ...(c.target.moves || [])];
      const lowCount = allMoves.filter(m => m.pp <= a[2]).length;
      const steps = a[1] > 0 ? Math.floor(lowCount / a[1]) : 0;
      applyOutgoingAmp(c, a[0] + steps * a[3], true);
    }),
    2426: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        const cur = ningjieLayers(c.self);
        if (cur > 0) {
          const spent = Math.floor(cur / 2);
          const remain = cur - spent;
          if (cur < 5 && c.self.traitState?.['counter:ningjie']) c.self.traitState['counter:ningjie'].n = remain;
          const foeSide = c.state?.fighters?.indexOf(c.target);
          if (foeSide >= 0 && remain > 0) {
            ensureSideState(c.state, foeSide).foeNoDmgStatusTurns = Math.max(
              ensureSideState(c.state, foeSide).foeNoDmgStatusTurns ?? 0,
              remain,
            );
            c.log(`${c.self.name} 击败对手，令对方 ${remain} 回合内无法造成伤害与附加异常`);
          }
        }
      }
    }),
    2430: after((c, a) => {
      if (c.dealt === 0 && c.target.hp > 0) {
        c.clearRound(c.target);
        const sid = eng(a[0]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),
    2432: after((c, a) => {
      if (c.dealt > 0 && c.state) {
        const side = c.side ?? c.state.fighters.indexOf(c.self);
        if (side >= 0) {
          const ss = ensureSideState(c.state, side);
          ss.nextPpRestore = (ss.nextPpRestore ?? 0) + a[1];
        }
      }
    }),

    // =================== 蓓丽安特 (4643) ===================
    931: after((c, a) => {
      const took = takeFoeUp({...c, h});
      if (Object.keys(took).length > 0) {
        const avail = (c.target.moves || []).filter(m => m.pp > 0);
        const picked = a[0] >= 5 ? avail : h.pickSome(avail, a[0], c.random);
        clearMoveSlotsPp(c.target, picked, c);
        c.log(`${c.self.name} 吸取强化成功，令 ${c.target.name} ${a[0] >= 5 ? '所有' : `随机 ${picked.length} 个`}技能 PP 归零`);
      }
    }),
    1314: after((c, a) => {
      h.grantTurn(c.self, 1314, null, {hits: a[0], spec: {op: 'convertAttackDamage'}});
      c.log(`${c.self.name} 下 ${a[0]} 次受到的攻击伤害转化为体力`);
    }),
    1654: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const side = c.side ?? c.state.fighters.indexOf(c.self);
        if (side >= 0) {
          ensureSideState(c.state, side).foeNextNoEffect = a[0];
          c.log(`${c.self.name} 击败对手，对手下只登场精灵首次技能附加效果失效`);
        }
      }
    }),
    1702: after((c, a) => {
      c.self.pendingSwitchHeal = (c.self.pendingSwitchHeal ?? 0) + a[0];
      c.log(`${c.self.name} 标记主动切换支援：下只登场精灵将恢复 ${a[0]} 点体力`);
    }),
    1908: after((c, a) => {
      if (roll(c, a[0])) {
        const lost = c.damage(c.self, Math.floor(c.self.maxHp / a[1]), {channel: 'percent', source: c.self});
        c.log(`${c.self.name} 承受自身最大体力 1/${a[1]}（${lost} 点）百分比伤害`);
      } else {
        const dealt = h.applyPink(c, c.target, Math.floor(c.self.maxHp / a[3]));
        c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
      }
    }),
    2067: after((c, a) => {
      h.grantTurn(c.self, 2067, a[0], {spec: {op: 'evade', dodge: a[1], endPp: a[2], endHealFrac: a[3]}});
      c.log(`${c.self.name} ${a[0]} 回合内 ${a[1]}% 闪避对手攻击`);
    }),
    2102: after((c, a) => {
      h.grantTurn(c.self, 2102, a[0], {
        spec: {op: 'customSkillAura', kind: 'randomWeakStatus', chance: a[1], count: a[2]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能后 ${a[1]}% 随机附加 ${a[2]} 种弱化类异常`);
    }),
    2167: after((c, a) => {
      const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
      const recId = starRecordedStatus(c.state, side);
      const recDef = STATUS_DEFS[recId];
      if (c.target.statuses?.length && recDef) {
        c.target.statuses = [];
        applyStatus(c.target, recId, 2, c.log, c.self, false, c.random, {convert: true});
      }
      if (recDef?.control) {
        const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
        h.logDrain(c, removed, gained);
      } else {
        h.grantTurn(c.target, 2167, a[1], {spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.target.name} ${a[1]} 回合内属性技能无效`);
      }
    }),
    2168: after((c, a) => {
      const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
      const isCtrl = Boolean(STATUS_DEFS[starRecordedStatus(c.state, side)]?.control);
      h.grantTurn(c.self, 2168, a[0], {
        spec: {op: 'customSkillAura', kind: isCtrl ? 'fixedAndHeal' : 'trueDmg', amount: a[1]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内附加 ${a[1]} 点${isCtrl ? '固定伤害并等量回血' : '真实伤害'}`);
    }),
    2169: after((c, a) => {
      const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
      const isCtrl = Boolean(STATUS_DEFS[starRecordedStatus(c.state, side)]?.control);
      h.buffAll(c, isCtrl ? a[0] * 2 : a[0], c.self);
      if (!isCtrl) {
        c.self.effects.push({id: 821, kind: 'round', turns: a[1], hits: null, shield: null, bind: 'self'});
        h.grantTurn(c.self, 2169, a[1], {spec: {op: 'lockStatUp'}});
      }
    }),
  };
}

/** Shared runner for Batch 2 custom per-skill auras (called from registry.mjs procSkillAuras). */
export function runMetaBatch2SkillAura(fx, self, ctx, h) {
  const s = fx.spec;
  if (!s || s.op !== 'customSkillAura') return false;
  if (s.kind === 'gaiaPinkOrTrue') {
    const dealt = h.applyPink(ctx, ctx.target, Math.floor(ctx.target.maxHp / s.frac));
    if (dealt === 0 && ctx.target.hp > 0) {
      const td = ctx.damage(ctx.target, s.trueDmg, {channel: 'trueDamage', source: self});
      ctx.log(`${ctx.target.name} 免疫百分比伤害，额外受到 ${td} 点真实伤害`);
    }
    return true;
  }
  if (s.kind === 'trueDmg') {
    if (ctx.target.hp > 0) {
      const td = ctx.damage(ctx.target, s.amount, {channel: 'trueDamage', source: self});
      ctx.log(`${ctx.target.name} 受到 ${td} 点真实伤害`);
    }
    return true;
  }
  if (s.kind === 'fixedDmg') {
    if (ctx.target.hp > 0) {
      const fd = h.hurt(ctx, ctx.target, {fixed: s.amount}, 'fixed');
      ctx.log(`${ctx.target.name} 受到 ${fd} 点固定伤害`);
    }
    return true;
  }
  if (s.kind === 'percentTrueDmg') {
    if (ctx.target.hp > 0) {
      const amt = Math.floor((self.maxHp * s.pct) / 100);
      const td = ctx.damage(ctx.target, amt, {channel: 'trueDamage', source: self});
      ctx.log(`${ctx.target.name} 受到 ${td} 点真实伤害`);
    }
    return true;
  }
  if (s.kind === 'noUpFixedDmg') {
    const hasUp = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy'].some(k => (self.stages?.[k] ?? 0) > 0);
    if (!hasUp && ctx.target.hp > 0) {
      const fd = h.hurt(ctx, ctx.target, {fixed: s.amount}, 'fixed');
      ctx.log(`${ctx.target.name} 受到 ${fd} 点固定伤害`);
    }
    return true;
  }
  if (s.kind === 'selfHpPink') {
    if (ctx.target.hp > 0 && self.hp > 1) {
      const cost = Math.min(self.hp - 1, Math.floor(self.hp / Math.max(1, s.frac)));
      if (cost > 0) {
        self.hp -= cost;
        h.applyPink(ctx, ctx.target, cost);
      }
    }
    return true;
  }
  if (s.kind === 'drainOrTrue') {
    const mult = self.hp * s.thresh < self.maxHp ? 2 : 1;
    const {removed, gained, damageResult} = h.skillDrain(ctx, ctx.target, Math.floor((ctx.target.maxHp * mult) / s.frac));
    h.logDrain(ctx, removed, gained);
    if (wasDamagePreventedOrResisted(damageResult) && damageResult.reason !== 'subjugated' && ctx.target.hp > 0) {
      const td = ctx.damage(ctx.target, s.trueDmg, {channel: 'trueDamage', source: self});
      ctx.log(`${ctx.target.name} 免疫百分比伤害，额外受到 ${td} 点真实伤害`);
    }
    return true;
  }
  if (s.kind === 'flatDrainOrTrue') {
    const hpBefore = ctx.target.hp;
    const mult = self.hp * s.thresh < self.maxHp ? 2 : 1;
    const {removed, gained} = h.skillDrain(ctx, ctx.target, s.amount * mult, 'fixed');
    h.logDrain(ctx, removed, gained);
    if (ctx.target.hp >= hpBefore && ctx.target.hp > 0) {
      const td = ctx.damage(ctx.target, s.trueDmg, {channel: 'trueDamage', source: self});
      ctx.log(`${ctx.target.name} 未受固定吸取伤害，额外受到 ${td} 点真实伤害`);
    }
    return true;
  }
  if (s.kind === 'lowHpHealAndPink') {
    const low = self.hp * s.thresh < self.maxHp;
    const g = h.skillHeal(ctx, self, Math.floor(self.maxHp / s.frac));
    ctx.log(`${self.name} 技能结束恢复 ${g} 点体力`);
    if (low && g > 0 && ctx.target.hp > 0) h.applyPink(ctx, ctx.target, g);
    return true;
  }
  if (s.kind === 'fixedAndHeal') {
    if (ctx.target.hp > 0) {
      const fd = h.hurt(ctx, ctx.target, {fixed: s.amount}, 'fixed');
      const g = h.skillHeal(ctx, self, fd);
      ctx.log(`${self.name} 附加 ${fd} 点固定伤害并恢复 ${g} 点体力`);
    }
    return true;
  }
  if (s.kind === 'lowHpDoubleDrain') {
    const mult = self.hp * s.thresh < self.maxHp ? 2 : 1;
    const {removed, gained} = h.skillDrain(ctx, ctx.target, Math.floor((ctx.target.maxHp * mult) / s.frac));
    h.logDrain(ctx, removed, gained);
    return true;
  }
  if (s.kind === 'drainOrBenchHeal') {
    const hpBefore = ctx.target.hp;
    const mult = self.hp * s.thresh < self.maxHp ? 2 : 1;
    const {removed, gained} = h.skillDrain(ctx, ctx.target, Math.floor((ctx.target.maxHp * mult) / s.frac));
    h.logDrain(ctx, removed, gained);
    if (ctx.target.hp >= hpBefore && ctx.state?.teams) {
      const side = ctx.state.fighters.indexOf(self);
      const act = ctx.state.active?.[side];
      if (side >= 0) {
        for (let k = 0; k < ctx.state.teams[side].length; k++) {
          const mate = ctx.state.teams[side][k];
          if (k !== act && mate.hp > 0) mate.hp = Math.min(mate.maxHp, mate.hp + s.benchHeal);
        }
        ctx.log(`${self.name} 为己方场下存活精灵各恢复 ${s.benchHeal} 点体力`);
      }
    }
    return true;
  }
  if (s.kind === 'statusOrDrain') {
    const sid = eng(s.statusIdx);
    if (sid && rollStatusChance(ctx, s.chance) && putStatus(ctx, 'foe', sid, null)) return true;
    const {removed, gained} = h.skillDrain(ctx, ctx.target, Math.floor(ctx.target.maxHp / s.frac));
    h.logDrain(ctx, removed, gained);
    return true;
  }
  if (s.kind === 'dropOrBlockAtk') {
    const round = ctx.state?.round ?? 0;
    if (self._fired2320Round === round) return true;
    self._fired2320Round = round;
    const ok = h.applyStageVector(ctx, ctx.target, s.vec);
    if (!ok) {
      h.delayedAura(ctx, 2320, s.blockTurns, {op: 'blockAttack'}, ctx.target);
      ctx.log(`${ctx.target.name} 能力下降未触发，下 ${s.blockTurns} 回合攻击技能无效`);
    }
    return true;
  }
  if (s.kind === 'randomWeakStatus') {
    if (ctx.target.hp > 0 && rollStatusChance(ctx, s.chance)) {
      const pool = [...WEAK_RANDOM_IDS];
      for (let i = 0; i < s.count && pool.length; i++) {
        const j = Math.floor(ctx.random() * pool.length);
        putStatus(ctx, 'foe', pool.splice(j, 1)[0], null);
      }
    }
    return true;
  }
  return false;
}
