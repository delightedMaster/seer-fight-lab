// Meta Top 30 Batch 4A skill SideEffects:
// 帝录天锋 (4903), 帝皇铠甲 (4930), 魂帝·天循道 (3847), 圣灵守护奥斯卡 (3425), 魔灵王·斯摩亚蒂 (3541).
import {STAT_KEYS, applyChanneledDamage, applyOutgoingAmp, clearStageSign, hasStatUp, hasStatDown, typeComponents} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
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

// =================== 魂帝·天循道 咽咎尸骸 (effectDes:530 / SE 2526) ===================
export function yanjiuCount(f) {
  return Math.max(0, f?.traitState?.['counter:yanjiu']?.n ?? 0);
}

export function yanjiuBonusDamage(f) {
  return Math.max(0, f?.traitState?.['yanjiu:bonusDmg']?.n ?? 0);
}

export function summonYanjiuCorpse(f, delta = 1, log) {
  if (!f || !(delta > 0)) return 0;
  const st = ensureTs(f);
  const rec = st['counter:yanjiu'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
  rec.n += delta;
  rec.l = 1; // 下场保留
  st['counter:yanjiu'] = rec;
  log?.(`${f.name} 召唤 ${delta} 具「咽咎尸骸」（当前 ${rec.n} 具）`);
  return rec.n;
}

export function vanishOneDeadForYanjiu(state, self, log) {
  if (!state?.teams || !self) return false;
  for (const s of [0, 1]) {
    for (const mate of state.teams[s] || []) {
      if (mate && mate !== self && mate.hp <= 0 && !mate.vanished) {
        mate.vanished = true;
        const n = summonYanjiuCorpse(self, 1, null);
        log?.(`${self.name} 登场令阵亡的 ${mate.name} 消逝，召唤 1 具「咽咎尸骸」（当前 ${n} 具）`);
        return true;
      }
    }
  }
  return false;
}

export function recordYanjiuTypeStrip(self, strippedSingleCount, log) {
  if (!self || yanjiuCount(self) <= 0 || !(strippedSingleCount > 0)) return 0;
  const st = ensureTs(self);
  const rec = st['yanjiu:bonusDmg'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
  const add = strippedSingleCount * 50;
  rec.n += add;
  rec.l = 1;
  st['yanjiu:bonusDmg'] = rec;
  log?.(`${self.name}「咽咎尸骸」响应系别剥离（${strippedSingleCount} 种单系别），本场咒骸魂契伤害 +${add}（累计 +${rec.n}）`);
  return rec.n;
}

export function procYanjiuLethalBoost(self, state, log) {
  if (!self || yanjiuCount(self) <= 0) return false;
  const st = ensureTs(self);
  const round = state?.round ?? 0;
  if (st['yanjiu:lethalRound']?.a === 1 && st['yanjiu:lethalRound']?.b === round) return false;
  st['yanjiu:lethalRound'] = {k: 'mark', a: 1, p: 0, l: 1, b: round, e: 0};
  if (self.stats) {
    for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
      if (typeof self.stats[k] === 'number') self.stats[k] += 50;
    }
  }
  if (typeof self.maxHp === 'number') self.maxHp += 50;
  if (self.hp > 0) self.hp = Math.min(self.maxHp, self.hp + 50);
  log?.(`${self.name}「咽咎尸骸」触发：本回合首次造成致死伤害，所有能力值 +50`);
  return true;
}

export function procYanjiuActionEnd(c) {
  const self = c?.self;
  const target = c?.target;
  if (!self || !target || self.hp <= 0 || target.hp <= 0) return false;
  if (yanjiuCount(self) <= 0) return false;
  const distinct = new Set((target.statuses || []).map(s => s.id)).size;
  if (distinct < 6) return false;
  const st = ensureTs(self);
  st['counter:yanjiu'].n = Math.max(0, (st['counter:yanjiu']?.n ?? 1) - 1);
  if (c.instantKill) {
    c.instantKill(target);
  } else if (c.damage) {
    c.damage(target, target.hp, {channel: 'trueDamage', source: self, instantKill: true});
  } else {
    target.hp = 0;
  }
  c.log?.(`${self.name} 消耗 1 具「咽咎尸骸」（剩余 ${st['counter:yanjiu'].n} 具），对手异常状态达 ${distinct} 种，触发秒杀！`);
  return true;
}

// =================== 圣灵守护奥斯卡 星界圣令加护 (effectDes:561-563 / SE 2556) ===================
export const OSCAR_BLESSINGS = [
  {key: 'rong', name: '熔之加护', ids: [3, 20]},   // 烧伤(3)、焚烬(20)
  {key: 'shuang', name: '霜之加护', ids: [2, 16]}, // 冻伤(2)、冰封(16)
  {key: 'can', name: '灿之加护', ids: [10, 5]},    // 混乱(10)、麻痹(5)
];

function isOscarCarrier(f) {
  return Boolean(f && (f.monsterId === 3425 || (f.moves || []).some(m => m.id === 38525)));
}

export function initOscarBlessings(state, side, log) {
  if (!state || side == null || side < 0) return false;
  const ss = ensureSideState(state, side);
  if (ss.oscarBlessings && typeof ss.oscarBlessings === 'object') return false;
  ss.oscarBlessings = {rong: true, shuang: true, can: true};
  log?.('己方战斗开始获得「熔之加护」「霜之加护」「灿之加护」');
  return true;
}

export function procOscarBlessingsEntry(state, side, fighter, log) {
  if (!state || side == null || side < 0 || !isOscarCarrier(fighter)) return false;
  const ss = ensureSideState(state, side);
  if (!ss.oscarBlessings || typeof ss.oscarBlessings !== 'object') {
    ss.oscarBlessings = {rong: true, shuang: true, can: true};
    return true;
  }
  let restored = false;
  for (const b of OSCAR_BLESSINGS) {
    if (!ss.oscarBlessings[b.key]) {
      ss.oscarBlessings[b.key] = true;
      restored = true;
    }
  }
  if (restored) log?.(`${fighter.name} 登场，已失效的星界加护重新生效`);
  return restored;
}

export function procOscarBlessingsTurnEnd(state, side, log) {
  if (!state || side == null || side < 0) return false;
  const bl = state.sideState?.[side]?.oscarBlessings;
  if (!bl || typeof bl !== 'object') return false;
  const active = state.fighters?.[side];
  if (!active || active.hp <= 0 || !active.statuses?.length) return false;
  const oscarOnField = isOscarCarrier(active);
  let any = false;
  for (const b of OSCAR_BLESSINGS) {
    if (!bl[b.key]) continue;
    const matched = active.statuses.some(s => b.ids.includes(s.id));
    if (!matched) continue;
    active.statuses = active.statuses.filter(s => !b.ids.includes(s.id));
    if (oscarOnField) {
      active.nextPriority = (active.nextPriority ?? 0) + 1;
      log?.(`${active.name} 触发「${b.name}」解除对应异常，下回合奥斯卡先制 +1`);
    } else {
      bl[b.key] = false;
      log?.(`${active.name} 触发「${b.name}」解除对应异常（奥斯卡不在场，该加护失效直至奥斯卡登场）`);
    }
    any = true;
  }
  return any;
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
    2231: after((c, a) => {
      h.delayedAura(c, 2231, a[0], {op: 'onHitSelfHpPink', frac: a[1], attacksOnly: true});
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
      hooks: ['priority', 'skillEffect'],
      apply(c, a) {
        const selfFifthPp = c.self.moves?.find(m => m.fifth)?.pp ?? 0;
        const foeFifthPp = c.target.moves?.find(m => m.fifth)?.pp ?? 0;
        const extra = a[0] > 0 ? Math.max(0, Math.floor((selfFifthPp - foeFifthPp) / a[0])) : 0;
        if (c.hook === 'priority') {
          if (extra > 0) c.priorityAdd += extra;
          return extra > 0;
        }
        if (extra <= 0) return false;
        const pool = a.slice(1, 7).map(eng).filter(Boolean);
        const totalPicks = extra * Math.max(1, a[7]);
        const baseTurns = Math.max(1, selfFifthPp - foeFifthPp);
        let any = false;
        if (pool.length) {
          const distinctCount = Math.min(pool.length, totalPicks);
          const chosen = h.pickSome(pool, distinctCount, c.random);
          for (const sid of chosen) {
            if (putStatus(c, 'foe', sid, baseTurns)) {
              any = true;
            }
          }
        }
        if (!any) c.clearRound(c.target);
        return true;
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
    1818: after((c, a) => {
      h.grantTurn(c.self, 1818, a[0], {spec: {op: 'immuneReflectPink'}});
      c.log(`${c.self.name} ${a[0]} 回合内免疫并反弹固定与百分比伤害`);
    }),
    1874: out((c) => {
      // 攻击时将自身全属性能力下降视为相应的能力提升状态（覆盖全部 STAT_KEYS，不止 atk/spAtk）
      if (STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) < 0)) c.invertSelfDown = true;
    }),
    1926: after((c, a) => {
      h.grantTurn(c.self, 1926, null, {hits: a[0], spec: {op: 'ignoreAttackImmune', attacksOnly: true}});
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
      const t = a[0] > 0 ? Math.floor(tot / a[0]) * a[1] : 0;
      if (t > 0) {
        const ss = ensureSideState(c.state, c.side);
        ss.armorPinkUntil = Math.max(ss.armorPinkUntil ?? 0, c.state.round + t - 1);
        c.log(`${c.self.name} 借五行印记 ${t} 回合内免疫固定与百分比伤害`);
      }
    }),
    2528: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        ensureTs(c.self)['armor:koHeal'] = {k: 'mark', a: 1, p: 0, l: 1, b: c.state?.round ?? 0, e: 0, n: a[0]};
        h.grantTurn(c.self, 2528, null, {hits: 1, spec: {op: 'outgoingBonusPinkFromHeal', pct: a[1], healFrac: a[0]}});
      }
    }),
    2529: after((c, a) => {
      h.grantTurn(c.target, 2529, a[0], {spec: {op: 'immobilizeIfStatus', statusId: eng(a[1])}});
    }),
    2530: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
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
          // 实机验证（#13 冰凌·拥天对天启帝君/满抗性精灵均造成 100% 满额汲取）：
          // SE 2532 属于直接体力汲取（direct），无视粉伤抗性与帝君之御，仍尊重锁血类致死存活。
          const dealt = applyChanneledDamage(c, c.target, amt, 'direct');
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
    1878: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (res.cleared === 0 && c.target.hp > 0) {
        const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / Math.max(1, a[0])));
        h.logDrain(c, removed, gained);
      }
    }},
    2057: after((c, a) => {
      // 天道宁论为属性技（Category=4），c.rawFactor 恒为 1，需按自身属性对对手属性的克制倍数判定是否为对手天敌
      const isAdv = (c.effectiveness && c.state?.data && c.self?.type != null && c.target?.type != null)
        ? c.effectiveness(c.self.type, c.target.type) > 1
        : (c.rawFactor ?? 1) > 1;
      h.buffAll(c, isAdv ? a[0] * 2 : a[0], c.self);
    }),
    2058: prio((c) => {
      const isAdv = (c.effectiveness && c.state?.data && c.self?.type != null && c.target?.type != null)
        ? c.effectiveness(c.self.type, c.target.type) > 1
        : (c.rawFactor ?? 1) > 1;
      if (isAdv) c.priorityAdd += 1;
    }),
    2284: {
      hooks: ['afterAttack', 'actionEnd'],
      apply(c, a) {
        if (c.hook === 'actionEnd') {
          const rec = c.self?.traitState?.['hundi:zhouhai'];
          if (!rec || rec.n <= 0 || !c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
          rec.n -= 1;
          const bonus = yanjiuBonusDamage(c.self);
          const types = Array.isArray(rec.types) && rec.types.length ? rec.types : [8];
          const strippedType = types[(rec.idx ?? 0) % types.length];
          rec.idx = (rec.idx ?? 0) + 1;
          const eff = (strippedType != null && c.effectiveness) ? c.effectiveness(strippedType, c.target.type) : 1;
          const base = rec.base ?? a?.[1] ?? 250;
          const raw = Math.floor((base + bonus) * eff);
          const dealt = h.hurt(c, c.target, {fixed: raw}, 'fixed');
          c.log(`${c.self.name} 额外行动触发咒骸魂契，附加 ${dealt} 点伤害（基础 ${base} + 咽咎增益 ${bonus}，剩余 ${rec.n} 次）`);
          if (rec.n <= 0) delete c.self.traitState['hundi:zhouhai'];
          return dealt > 0;
        }
        if (c.target.hp <= 0) return false;
        // 若对手不为普通系(8)则剥夺对手的系别，每剥夺1种单系别附1种不同控制异常；
        // 每有1种异常状态未触发，自身下 a[0] 次行动结束后进行额外行动以触发咒骸魂契：附加 a[1] (+咽咎) 点所剥夺系别的伤害。
        if (c.target.type === 8) return false;
        const stripped = typeComponents(c.target.type, c.state?.data?.types ?? c.state?.data);
        const count = Math.max(1, stripped.length);
        if (!c.target.typeLocked) {
          c.target.baseType ??= c.target.type;
          c.target.type = 8;
          c.log(`${c.self.name} 剥夺了 ${c.target.name} 的系别（变为普通系）`);
        }
        recordYanjiuTypeStrip(c.self, count, c.log);
        const pickedControls = h.pickSome(CTRL_IDS, Math.min(count, CTRL_IDS.length), c.random);
        let any = false;
        const failedTypes = [];
        for (let i = 0; i < count && c.target.hp > 0; i++) {
          const sid = pickedControls[i];
          const ok = sid && putStatus(c, 'foe', sid, null);
          if (ok) {
            any = true;
          } else {
            failedTypes.push(stripped[i] ?? stripped[0] ?? 8);
          }
        }
        if (failedTypes.length > 0) {
          const chargesPerFail = Math.max(1, a?.[0] ?? 1);
          const totalCharges = failedTypes.length * chargesPerFail;
          const st = ensureTs(c.self);
          st['hundi:zhouhai'] = {
            k: 'counter', a: 1, p: 0, l: 0, b: c.state?.round ?? 0, e: 0,
            n: totalCharges, base: a?.[1] ?? 250, types: failedTypes, idx: 0,
          };
          c.log(`${c.self.name} 咒骸魂契蓄能：${failedTypes.length} 种异常未触发，下 ${totalCharges} 次行动结束后触发额外行动`);
          any = true;
        }
        return any;
      },
    },
    2456: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        c.self.hp = c.self.maxHp;
        for (const sl of c.self.moves || []) if (sl.maxPp != null) sl.pp = sl.maxPp;
        c.log(`${c.self.name} 击败对手，恢复全部体力与 PP`);
        if (a[0] > 1) h.grantTurn(c.self, 2456, null, {hits: a[0] - 1, spec: {op: 'onKoFullRestore'}});
      } else {
        h.grantTurn(c.self, 2456, null, {hits: a[0], spec: {op: 'onKoFullRestore'}});
      }
    }),
    2526: {
      hooks: ['onBattleStart', 'onEntry', 'onLethal', 'actionEnd', 'afterAttack'],
      apply(c) {
        if (c.hook === 'onBattleStart') {
          const st = ensureTs(c.self);
          if (st['yanjiu:battleInit']?.a === 1) return false;
          st['yanjiu:battleInit'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
          summonYanjiuCorpse(c.self, 1, c.log);
          return true;
        }
        if (c.hook === 'onEntry') {
          return vanishOneDeadForYanjiu(c.state, c.self, c.log);
        }
        if (c.hook === 'onLethal') {
          if (c.koEffectsBlocked) return false;
          return procYanjiuLethalBoost(c.self, c.state, c.log);
        }
        if (c.hook === 'actionEnd') {
          return procYanjiuActionEnd(c);
        }
        if (c.hook === 'afterAttack') {
          let did = false;
          if (!c.koEffectsBlocked && c.targetHpBefore > 0 && c.target.hp <= 0) {
            did = procYanjiuLethalBoost(c.self, c.state, c.log) || did;
          }
          if (c.target?.hp > 0 && new Set((c.target.statuses || []).map(s => s.id)).size >= 6) {
            did = procYanjiuActionEnd(c) || did;
          }
          return did;
        }
        return false;
      },
    },

    // =================== 圣灵守护奥斯卡 (3425) ===================
    792: after((c) => {
      if (c.movedFirst) h.grantTurn(c.target, 792, 1, {spec: {op: 'blockAttack'}});
    }),
    1164: {hooks: ['skillEffect'], apply(c) {
      const flipped = reverseFoeUp({...c, h});
      if (Object.keys(flipped).length === 0) {
        clearStageSign(c.target, 'up');
        c.clearRound(c.target);
      }
    }},
    1226: after((c, a) => {
      h.grantTurn(c.self, 1226, a[0], {spec: {op: 'incoming', kind: 'attack', flat: a[1]}});
      h.grantTurn(c.self, 1226, a[0], {spec: {op: 'turnEndNoHitDrain', amount: a[2]}});
    }),
    2125: after(() => {}), // passive check in Oscar's soul (increases blockStatus chance to 100%)
    2556: {
      hooks: ['onBattleStart', 'onEntry', 'turnEnd'],
      apply(c) {
        if (!c.state) return false;
        const side = c.side ?? c.state.fighters?.indexOf(c.self);
        if (side == null || side < 0) return false;
        if (c.hook === 'onBattleStart') return initOscarBlessings(c.state, side, c.log);
        if (c.hook === 'onEntry') return procOscarBlessingsEntry(c.state, side, c.self, c.log);
        if (c.hook === 'turnEnd') return procOscarBlessingsTurnEnd(c.state, side, c.log);
        return false;
      },
    },
    2557: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        for (const idx of a) {
          const sid = eng(idx);
          if (sid) putStatus(c, 'foe', sid, null);
        }
      }
    }},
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
      // 重复使用无法叠加
      const exists = (c.target.effects || []).some(e => e.spec?.op === 'delayedFixedBomb' && (e.turns == null || e.turns > 0));
      if (exists) return false;
      h.grantTurn(c.target, 571, a[0], {spec: {op: 'delayedFixedBomb', amount: a[1], sourceSide: c.side}});
      return true;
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
        spec: {op: 'hitStatusOrFlatGuard', chance: a[1], statusId: eng(a[2]), hits: a[4], reduce: a[5]},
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
      if (hasStatDown(c.target)) h.grantTurn(c.self, 2459, null, {countBased: true, spec: {op: 'blockAttack', actsOn: 'foe', chance: 100, left: a[0]}});
      if (hasStatUp(c.self)) h.delayedAura(c, 2459, 1, {op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true});
    }),
  };
}
