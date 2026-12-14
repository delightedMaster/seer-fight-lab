// Meta BP Batch 3B soul primitives: 帝皇之戎 (2149), 薇尔诗 (2098), 万霆神律·雷伊 (2146).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {applyChanneledDamage, applyChanneledDamageResult, applyOutgoingAmp, clearStageSign, STAT_KEYS} from '../effects/ops.mjs';
import {wasDamagePreventedOrResisted} from '../damage-result.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult, finalizeStatusChance, hasSubjugated} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {
  dihuangRole, hasTao, lianzhuLayers, isOffFieldTargetBlocked, isLeiyiAwakened, ownLeichen, chenlvPoints, leichenShaped,
  lightLeichen, resetLeichen, grantChenlv,
} from '../effects/meta-batch3b.mjs';

const eng = idx => engineStatusFromClient(idx);
const CTRL_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

const PARALYSIS = 5;
const STAR_EMPEROR_ID = 3291; // 瀚宇星皇（魂印 622：星皇之赐 / 星皇之佑）

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function sideOf(ctx) {
  return ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self) ?? -1;
}

function teamOf(state, side, fallback) {
  if (side >= 0 && Array.isArray(state?.teams?.[side])) return state.teams[side];
  return fallback ? [fallback] : [];
}

/** Check if Batch 3B souls block status or statDown (薇尔诗 / 雷伊觉醒 / 帝皇之戎·星皇之佑). */
export function metaBatch3BBlocks(holder, kind, state = null) {
  if (!holder?.traitState) return false;
  if (isLeiyiAwakened(holder) && (kind === 'status' || kind === 'statDown')) return true;
  // 星皇之佑（effectDes 408）：免疫异常与能力下降；帝皇之戎在队时只能指定帝皇之戎且回合数不会减少
  if (holder.monsterId === 4950 && holder.traitState['dihuang:xhYou']?.a === 1 && (kind === 'status' || kind === 'statDown')) return true;
  if (holder.monsterId === 4000) {
    if (state) {
      const side = state.fighters?.indexOf(holder) ?? -1;
      if (side >= 0) syncWeiershiTeamMarks(holder, state, side);
    }
    if (kind === 'statDown' && holder.traitState['wei:adjDead']?.a === 1) return true;
    if (kind === 'status' && holder.traitState['wei:gapDead']?.a === 1) return true;
  }
  return false;
}

// =================== 薇尔诗 (2098) helpers ===================

/** 实时同步薇尔诗与相邻/隔位/首末位队友的存亡状态（仅在有 teams 时刷新，兼容 1v1 孤立单测）。 */
export function syncWeiershiTeamMarks(self, state, side) {
  const st = ensureTs(self);
  const s = (side != null && side >= 0) ? side : (state?.fighters?.indexOf(self) ?? -1);
  if (s >= 0 && Array.isArray(state?.teams?.[s])) {
    const team = state.teams[s].filter(m => !m.vanished);
    const slot = team.indexOf(self) >= 0 ? team.indexOf(self) : (state.active?.[s] ?? 0);
    const adj = [team[slot - 1], team[slot + 1]].filter(Boolean);
    const gap = [team[slot - 2], team[slot + 2]].filter(Boolean);
    const first = team[0];
    const last = team[team.length - 1];
    st['wei:adjAlive'] = {k: 'mark', a: adj.length === 0 || adj.some(m => m.hp > 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
    st['wei:adjDead'] = {k: 'mark', a: adj.some(m => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
    st['wei:gapDead'] = {k: 'mark', a: gap.some(m => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
    st['wei:firstDead'] = {k: 'mark', a: first && first.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
    st['wei:lastDead'] = {k: 'mark', a: last && last.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
    return {adj, gap, first, last};
  }
  // 无 teams 时（1v1），仅在尚未初始化时写入默认值，保留单测手动预设标记
  if (!st['wei:adjAlive']) st['wei:adjAlive'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
  if (!st['wei:adjDead']) st['wei:adjDead'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  if (!st['wei:gapDead']) st['wei:gapDead'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  if (!st['wei:firstDead']) st['wei:firstDead'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  if (!st['wei:lastDead']) st['wei:lastDead'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
  return {adj: [], gap: [], first: self, last: self};
}

/** 4000 薇尔诗 末位存活：对手使用任意技能（攻击或属性）后，自身全技能恢复 1 PP。 */
export function onFoeSkillCompleteWeiershi(ctx) {
  if (!ctx || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
  const self = ctx.self;
  if (!self || self.hp <= 0 || self.monsterId !== 4000 || !self.traits?.length) return false;
  const side = ctx.side ?? ctx.state?.fighters?.indexOf(self);
  syncWeiershiTeamMarks(self, ctx.state, side);
  if (self.traitState?.['wei:lastDead']?.a === 1) return false;
  let restored = 0;
  for (const sl of self.moves || []) {
    if ((sl.maxPp ?? 0) > sl.pp) {
      sl.pp += 1;
      restored++;
    }
  }
  if (restored > 0) ctx.log?.(`${self.name} 末位存活生效：对手使用技能后自身全技能恢复 1 点 PP`);
  return restored > 0;
}

// =================== 帝皇之戎 helpers ===================

/** 己方是否拥有瀚宇星皇（出战背包内的 3291，或 2584 击败对手后作为额外精灵加入）。 */
export function dihuangHasStarEmperor(state, side, self) {
  if (self?.traitState?.['dihuang:starEmperorJoined']?.a === 1) return true;
  return teamOf(state, side, self).some(m => m && m !== self && m.monsterId === STAR_EMPEROR_ID);
}

function dihuangAssignRole(ctx, isLead) {
  const st = ensureTs(ctx.self);
  if (st['dihuang:role']) return false;
  // 首发精灵 -> 帝皇之钺担任主位(0, +100 攻击)；不为首发 -> 帝皇之御担任主位(1, +100 速度)；未担任主位的一方担任副位
  const role = isLead ? 0 : 1;
  st['dihuang:role'] = {k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: role};
  if (role === 0) ctx.self.stats.atk += 100;
  else ctx.self.stats.spd += 100;
  ctx.log(`${ctx.self.name} ${isLead ? '为首发精灵' : '不为首发精灵'}，主位担任「${role === 0 ? '帝皇之钺' : '帝皇之御'}」，副位担任「${role === 0 ? '帝皇之御' : '帝皇之钺'}」`);
  return true;
}

/**
 * 连诛（effectDes 578）：帝皇之戎在场时，位于场上的连诛持有者无法恢复体力。
 * engine.restoreWithTraits 在任何回血前调用。
 */
export function lianzhuBlocksHeal(state, f) {
  if (!state?.fighters || (state.boss ?? 0) !== 0 || lianzhuLayers(f) <= 0) return false;
  const idx = state.fighters.indexOf(f);
  if (idx < 0) return false;
  const foe = state.fighters[1 - idx];
  return Boolean(foe && foe.monsterId === 4950 && foe.hp > 0 && foe.traits?.length);
}

/**
 * 讨（effectDes 577）：讨的持有者成为其己方场下精灵的效果目标时，该场下精灵获得 1 层连诛。
 * `side` 为讨持有者一方，`source` 为发出效果的场下精灵（或其 monsterId）。
 */
export function dihuangTaoBenchTarget(state, side, source, log) {
  if (!state?.fighters || (state.boss ?? 0) !== 0 || side < 0 || isOffFieldTargetBlocked(state)) return 0;
  const holder = state.fighters[side];
  if (!holder || !hasTao(holder)) return 0;
  const team = teamOf(state, side, null);
  const sources = typeof source === 'number' ? team.filter(m => m.monsterId === source) : [source];
  let n = 0;
  for (const m of sources) {
    if (!m || m === holder || m.hp <= 0 || !team.includes(m)) continue;
    const st = ensureTs(m);
    const rec = st['counter:lianzhu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
    rec.n += 1;
    st['counter:lianzhu'] = rec;
    log?.(`${holder.name} 持有「讨」并成为场下 ${m.name} 的效果目标，${m.name} 获得 1 层「连诛」（当前 ${rec.n} 层）`);
    n++;
  }
  return n;
}

// =================== 万霆神律·雷伊 helpers ===================

const moveNameCache = new WeakMap();
function moveNameOf(state, slot) {
  const data = state?.data;
  if (data?.moves) {
    let map = moveNameCache.get(data);
    if (!map) { map = new Map(data.moves.map(m => [m.ID, m.Name])); moveNameCache.set(data, map); }
    const name = map.get(slot.id);
    if (name) return String(name);
  }
  return String(slot?.name ?? '');
}

/** 2146：自身所有技能均以“雷”冠名（技能名以「雷」开头，如「雷·裂阳圣耀」）。 */
export function leiyiAllLeiNamed(f, state) {
  if (!f?.moves?.length) return false;
  return f.moves.every(slot => moveNameOf(state, slot).startsWith('雷'));
}

function hasLeiyiSoul(f) {
  return f?.monsterId === 4946 && f.soul?.id === 'effectIcon:2146' && f.traits?.length > 0;
}

/**
 * 2146 场下条款：自身存活于场下且所有技能均以“雷”冠名时，对方每次执行概率低于自身体力百分比的异常状态附加效果时，
 * 己方获得 1 点辰律。由 statuses.finalizeStatusChance 的观察者在每次概率异常附加时调用（`chance` 为效果概率）。
 */
export function leiyiObserveFoeStatusChance(state, attacker, chance, log) {
  if (!state?.fighters || (state.boss ?? 0) !== 0 || !Array.isArray(state.teams)) return 0;
  const aSide = state.fighters.indexOf(attacker);
  if (aSide < 0) return 0;
  const side = 1 - aSide;
  for (const m of state.teams[side] || []) {
    if (!m || m === state.fighters[side] || m.hp <= 0 || !hasLeiyiSoul(m)) continue;
    const hpPct = Math.floor((m.hp * 100) / Math.max(1, m.maxHp));
    if (!(chance < hpPct) || !leiyiAllLeiNamed(m, state)) continue;
    return grantChenlv(m, 1, state.round ?? 0, log);
  }
  return 0;
}

/**
 * 辰律（effectDes 568）：己方获得辰律的当回合结束后，消除对手的回合类效果、能力提升状态并令其麻痹。
 * engine 在回合结束时调用，`makeCtx(self, foe)` 返回 effectContext。
 */
export function resolveChenlvTurnEnd(state, makeCtx) {
  if (!state?.fighters || (state.boss ?? 0) !== 0) return 0;
  let resolved = 0;
  for (let side = 0; side < 2; side++) {
    const team = teamOf(state, side, state.fighters[side]);
    const holder = team.find(m => m?.traitState?.['leiyi:chenlvGain']?.a === 1 && m.traitState['leiyi:chenlvGain'].b === (state.round ?? 0));
    if (!holder) continue;
    holder.traitState['leiyi:chenlvGain'].a = 0;
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
    if (!self || !foe || foe.hp <= 0) continue;
    const ctx = makeCtx(self, foe);
    ctx.clearRound?.(foe);
    clearStageSign(foe, 'up');
    if (!ctx.blocksStatus?.(foe, PARALYSIS)) applyStatusResult(foe, PARALYSIS, null, ctx.log, self, ctx.random);
    ctx.log(`辰律生效：消除 ${foe.name} 的回合类效果与能力提升并令其麻痹`);
    resolved++;
  }
  return resolved;
}

/** 觉醒状态（effectDes 445）：无视对手先制等级、技能必定命中且命中效果强制生效。 */
export function leiyiAwakenedOverrides(f) {
  return f?.monsterId === 4946 && isLeiyiAwakened(f);
}

export function installMetaB3BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 帝皇之戎 (2149) ===================
    dihuangBattleStart(_node, ctx) {
      if (ctx.approx) return false;
      const side = sideOf(ctx);
      // 战斗开始时按是否为首发精灵分配主位（不再以 round === 0 近似，中切/死切登场的非首发始终为帝皇之御主位）
      dihuangAssignRole(ctx, side >= 0 && ctx.state?.fighters?.[side] === ctx.self);
      // 星皇之佑：己方出战背包拥有瀚宇星皇时只能指定帝皇之戎为目标，且回合数不会减少
      if (dihuangHasStarEmperor(ctx.state, side, ctx.self)) {
        ensureTs(ctx.self)['dihuang:xhYou'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
        ctx.log(`${ctx.self.name} 获得「星皇之佑」（回合数不会减少，免疫异常状态与能力下降）`);
      }
      return true;
    },

    dihuangEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const ent = st['dihuang:entries'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      ent.n += 1;
      st['dihuang:entries'] = ent;
      if (!st['dihuang:role']) {
        // onBattleStart 未执行时（如旧存档）：仅开局登场的在场精灵视为首发
        const side = sideOf(ctx);
        const isLead = (ctx.state?.round ?? 0) === 0 && side >= 0 && ctx.state?.fighters?.[side] === ctx.self && !ctx.self._voluntarySwitchIn;
        dihuangAssignRole(ctx, isLead);
      }
      // 帝皇之御担任副位（即主位为钺=0）时：登场解除双方异常、2 回合免控、全技能先制+2
      if (dihuangRole(ctx.self) === 0) {
        ctx.self.statuses = [];
        if (ctx.foe) ctx.foe.statuses = [];
        ctx.self.effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
        ctx.self.effects.push({id: 2149, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'priority', a: 2}});
        ctx.log(`${ctx.self.name} 副位帝皇之御触发：解除双方异常、2 回合免控且先制+2`);
      }
      return true;
    },

    dihuangPrio(_node, ctx) {
      if (dihuangRole(ctx.self) === 0 && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    dihuangOutgoing(_node, ctx) {
      ctx.ignoreShield = true; // 副位非空时攻击无视护盾
      if (dihuangRole(ctx.self) === 0) {
        ctx.outgoingMul *= 1.5;
        return true;
      }
      return false;
    },

    dihuangAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe) return false;
      // 连诛：帝皇之戎使用攻击技能后（对手是否被击败均结算），位于场下的连诛持有者受到最大体力 1/8 的真实伤害
      if ((ctx.state?.boss ?? 0) === 0) {
        const foeSide = ctx.state?.fighters?.indexOf(ctx.foe) ?? -1;
        for (const m of teamOf(ctx.state, foeSide, null)) {
          if (!m || m === ctx.foe || m.hp <= 0 || lianzhuLayers(m) <= 0) continue;
          const td = Math.min(m.hp, Math.floor(m.maxHp / 8));
          m.hp -= td;
          if (td > 0) ctx.log(`场下 ${m.name} 因「连诛」受到 ${td} 点真实伤害`);
        }
      }
      if (ctx.foe.hp <= 0) return true;
      // 讨：帝皇之戎对已持有「讨」的对手造成攻击伤害为 0 时，对手受最大体力 50% 百分比伤害
      // （必须先判旧「讨」，再挂新「讨」，避免首次 0 伤命中尚未持「讨」的对手时立即误触发）
      if (ctx.hit && ctx.dealt === 0 && hasTao(ctx.foe)) {
        const pd = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp * 0.5), 'percent');
        ctx.log(`${ctx.foe.name} 因「讨」承受 0 攻伤惩罚，受到 ${pd} 点百分比伤害`);
      }
      // 命中后为对手附加「讨」
      if (ctx.hit && ctx.foe.hp > 0 && !hasTao(ctx.foe)) {
        ctx.foe.effects.push({id: 2149, kind: 'turn', turns: null, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'dihuangTao'}});
        ctx.log(`${ctx.foe.name} 被附加「讨」`);
      }
      // 副位为钺（主位为御=1）时累计每 300 伤害回合末控场
      if (dihuangRole(ctx.self) === 1 && ctx.dealt > 0) {
        const st = ensureTs(ctx.self);
        const acc = st['dihuang:dmgAcc'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        acc.n += ctx.dealt;
        st['dihuang:dmgAcc'] = acc;
      }
      return true;
    },

    dihuangAfterSkill(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 星皇之赐（effectDes 407）：自身行动阶段结束后恢复最大体力 1/8；帝皇之戎在队时只能指定帝皇之戎且效果翻倍
      if (!dihuangHasStarEmperor(ctx.state, sideOf(ctx), ctx.self)) return false;
      const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 8) * 2);
      if (g > 0) ctx.log(`${ctx.self.name} 的「星皇之赐」效果翻倍，恢复 ${g} 点体力`);
      return g > 0;
    },

    dihuangAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      // 主位为御（1）时，受到攻击伤害后附加伤害值 100% 真实伤害
      if (dihuangRole(ctx.self) === 1 && ctx.dealt > 0) {
        const td = ctx.damage(ctx.foe, ctx.dealt, {channel: 'trueDamage', source: ctx.self});
        ctx.log(`${ctx.self.name}（帝皇之御）受击反制，附加 ${td} 点真实伤害`);
        return true;
      }
      return false;
    },

    dihuangTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      const acc = ctx.self.traitState?.['dihuang:dmgAcc'];
      if (dihuangRole(ctx.self) === 1 && acc && acc.n >= 300) {
        const rolls = Math.floor(acc.n / 300);
        acc.n %= 300;
        let any = false;
        for (let r = 0; r < rolls && ctx.foe.hp > 0; r++) {
          const sid = CTRL_IDS[Math.floor(ctx.random() * CTRL_IDS.length)];
          if (sid && !ctx.blocksStatus?.(ctx.foe, sid)) {
            applyStatusResult(ctx.foe, sid, null, ctx.log, ctx.self, ctx.random);
            any = true;
          }
        }
        return any;
      }
      return false;
    },

    // =================== 薇尔诗 (2098) ===================
    weiershiEntry(_node, ctx) {
      if (ctx.approx) return false;
      const marks = ctx.self.traitState ??= {};
      if (marks['wei:entryImmune']) marks['wei:previousImmune'] = marks['wei:entryImmune'];
      else delete marks['wei:previousImmune'];
      delete marks['wei:entryImmune'];
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self) ?? 0;
      const {gap} = syncWeiershiTeamMarks(ctx.self, ctx.state, side);
      // 隔位存活：登场双方免疫下 1 次异常
      if (gap.length === 0 || gap.some(m => m.hp > 0)) {
        for (const f of ctx.state?.fighters || [ctx.self]) {
          f.effects.push({id: 2098, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul', spec: {op: 'immuneStatusCharges', left: 1}});
        }
      }
      return true;
    },

    weiershiOutgoing(_node, ctx) {
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      syncWeiershiTeamMarks(ctx.self, ctx.state, side);
      // 首位存活：己方全队每损失 1% 体力，自身攻击伤害提升 1%（常规增伤）
      if (ctx.self.traitState?.['wei:firstDead']?.a !== 1) {
        const team = (side >= 0 && ctx.state?.teams?.[side]) ? ctx.state.teams[side] : [ctx.self];
        let totalMax = 0, totalHp = 0;
        for (const m of team) {
          if (m.vanished) continue;
          totalMax += Math.max(1, m.maxHp ?? 1);
          totalHp += Math.max(0, m.hp ?? 0);
        }
        const hpPct = Math.floor((totalHp * 100) / Math.max(1, totalMax));
        if (hpPct > 0) {
          applyOutgoingAmp(ctx, hpPct, {extra: false});
          return true;
        }
      }
      return false;
    },

    weiershiOnKo(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters?.indexOf(ctx.self);
      if (side < 0) return false;
      if (!ctx.state.sideState) ctx.state.sideState = [{}, {}];
      ctx.state.sideState[side].goldenWanxiang = true;
      ctx.log(`${ctx.self.name} 阵亡留下「黄金万象」，己方下只登场精灵将消除对手回合与强化并获得 1 回合免控`);
      return true;
    },

    weiershiDamageBlock(_node, ctx) {
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      syncWeiershiTeamMarks(ctx.self, ctx.state, side);
      if (ctx.channel === 'percent' && ctx.self.traitState?.['wei:firstDead']?.a === 1) { ctx.incomingMul = 0; return true; }
      if (ctx.channel === 'fixed' && ctx.self.traitState?.['wei:lastDead']?.a === 1) { ctx.incomingMul = 0; return true; }
      return false;
    },

    weiershiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      syncWeiershiTeamMarks(ctx.self, ctx.state, side);
      // 相邻存活：受到技能伤害后回复 1/3 最大体力并附加溢出量 26% 真伤
      if (ctx.dealt > 0 && ctx.self.traitState?.['wei:adjAlive']?.a === 1) {
        const want = Math.floor(ctx.self.maxHp / 3);
        const gained = ctx.heal(ctx.self, want);
        const overflow = Math.max(0, want - gained);
        if (overflow > 0 && ctx.foe.hp > 0) {
          const td = ctx.damage(ctx.foe, Math.floor(overflow * 0.26), {channel: 'trueDamage', source: ctx.self});
          if (td > 0) ctx.log(`${ctx.self.name} 溢出回血附加 ${td} 点真实伤害`);
        }
        return true;
      }
      return false;
    },

    // =================== 万霆神律·雷伊 (2146) ===================
    leiyiTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const roundNum = ctx.state?.round ?? 0;
      const foeUpCount = STAT_KEYS.filter(k => (ctx.foe?.stages?.[k] ?? 0) > 0).length;
      if (foeUpCount > 0) {
        st['leiyi:upFixed'] = {k: 'counter', a: 1, p: 0, l: 0, b: roundNum, e: 0, n: foeUpCount * 70};
      } else {
        st['leiyi:noUpBoost'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
      }
      // 场上存在点亮的雷辰（己方辰律额外视为点亮的雷辰）则转化为自身的雷辰并尽可能以“ㄣ”形连接
      const cl = chenlvPoints(ctx.self);
      if (cl > 0 && ownLeichen(ctx.self) < 4) {
        const moved = lightLeichen(ctx.self, cl, {shaped: true});
        if (moved > 0) {
          st['counter:chenlv'].n -= moved;
          ctx.log(`${ctx.self.name} 将 ${moved} 点辰律转化为自身点亮的雷辰（以“ㄣ”形连接，当前 ${ownLeichen(ctx.self)}/4）`);
        }
      }
      return true;
    },

    leiyiPrio(_node, ctx) {
      let add = 0;
      if (isLeiyiAwakened(ctx.self)) add += 1;
      const roundNum = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['leiyi:noUpBoost']?.b === roundNum && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        add += 1;
      }
      if (add > 0) { ctx.priorityAdd += add; return true; }
      return false;
    },

    leiyiOutgoing(_node, ctx) {
      // 回合开始时对手不处于能力提升状态：当回合自身攻击技能令对手的伤害减少效果比例不超过 30%
      const roundNum = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['leiyi:noUpBoost']?.b === roundNum && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.foeReduceCapPct = Math.min(ctx.foeReduceCapPct ?? 100, 30);
        return true;
      }
      return false;
    },

    leiyiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe) return false;
      const st = ensureTs(ctx.self);
      // 觉醒状态：造成的技能伤害额外恢复至自身体力（击杀对手同样触发，effectDes:445）
      if (isLeiyiAwakened(ctx.self) && ctx.dealt > 0 && ctx.self.hp > 0) {
        ctx.heal(ctx.self, ctx.dealt);
      }
      if (ctx.foe.hp <= 0) return true;
      // 2571 秒杀对象：下次对秒杀对象使用攻击技能直接秒杀!
      if (st['leiyi:executeTarget']?.n === ctx.foe.monsterId && ctx.move?.ID !== 38537) {
        st['leiyi:executeTarget'].n = 0;
        const kill = ctx.foe.hp;
        ctx.damage(ctx.foe, kill, {channel: 'trueDamage', source: ctx.self});
        ctx.log(`${ctx.self.name} 对已声明的秒杀对象 ${ctx.foe.name} 触发必杀！`);
        return true;
      }
      // 回合开始对手有强化：附加 70 × 强化项数 固定伤害
      const upFix = st['leiyi:upFixed'];
      if (upFix?.b === (ctx.state?.round ?? 0) && upFix.n > 0) {
        applyChanneledDamage(ctx, ctx.foe, upFix.n, 'fixed');
      }
      if (ctx.foe.hp <= 0 || ctx.self.hp <= 0) return true;
      // 自身存活于场上且所有技能均以“雷”冠名：攻击后有自身体力百分比的概率令对手麻痹，未触发则吸取对手 70% 的体力
      if (!leiyiAllLeiNamed(ctx.self, ctx.state)) return true;
      const hpPct = Math.floor((ctx.self.hp * 100) / Math.max(1, ctx.self.maxHp));
      const chance = finalizeStatusChance(ctx.self, hpPct, ctx.log);
      let para = false;
      if (chance > 0 && ctx.random() * 100 < chance) {
        if (ctx.blocksStatus?.(ctx.foe, PARALYSIS)) ctx.log(`${ctx.foe.name} 免疫异常，麻痹未生效`);
        else para = applyStatusResult(ctx.foe, PARALYSIS, null, ctx.log, ctx.self, ctx.random).succeeded === true;
      }
      if (!para && ctx.foe.hp > 0) {
        const amt = Math.floor(ctx.foe.hp * 0.7);
        const res = applyChanneledDamageResult(ctx, ctx.foe, amt, 'percent');
        let removed = res.hpLoss;
        let verb = '吸取';
        // 对手免疫百分比伤害（非护罩吸收、非自身臣服）则改为汲取：直接扣除对手对应体力
        if (amt > 0 && wasDamagePreventedOrResisted(res) && res.reason !== 'subjugated') {
          removed = applyChanneledDamage(ctx, ctx.foe, amt, 'direct');
          verb = '汲取';
        }
        const g = removed > 0 ? ctx.heal(ctx.self, removed) : 0;
        ctx.log(`${ctx.self.name} 麻痹未触发，${verb} ${ctx.foe.name} ${removed} 点体力（恢复 ${g}）`);
      }
      return true;
    },

    leiyiBattlePhaseEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // 每场限 1 次：战斗阶段结束时体力 < 1/3 -> 恢复所有体力、消除对手回合类效果和护盾、获得 4 颗点亮的雷辰并尽可能以“ㄣ”形连接
      if (!st['once:leiyiAwaken'] && ctx.self.hp * 3 < ctx.self.maxHp) {
        st['once:leiyiAwaken'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        ctx.self.hp = ctx.self.maxHp;
        if (ctx.foe?.hp > 0) {
          ctx.clearRound?.(ctx.foe);
          // 官方/DD/SBL 口径：仅消除对手护盾效果，不消除护罩
          if ((ctx.foe.shield ?? 0) > 0) {
            const sh = ctx.foe.shield;
            ctx.foe.shieldLostThisRound = (ctx.foe.shieldLostThisRound ?? 0) + sh;
            ctx.foe.shield = 0;
            ctx.log?.(`${ctx.foe.name} 的护盾被消除（${sh} 点）`);
          }
        }
        resetLeichen(ctx.self);
        lightLeichen(ctx.self, 4, {shaped: true});
        ctx.log(`${ctx.self.name} 血量低于 1/3，回满体力、消除对手回合与护盾，点亮 4 颗以“ㄣ”形连接的雷辰！`);
        return true;
      }
      return false;
    },

    leiyiTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // 觉醒状态递减；效果结束时重置自身的雷辰进度
      if (st['leiyi:awaken']?.l > 0) {
        st['leiyi:awaken'].l -= 1;
        if (st['leiyi:awaken'].l <= 0) {
          resetLeichen(ctx.self);
          ctx.log(`${ctx.self.name} 的觉醒状态结束，雷辰进度重置`);
        }
        return true;
      }
      // 雷辰（effectDes 444）：点亮四颗雷辰时，“ㄣ”形 -> 回合结束后解除异常与能力下降并进入 3 回合觉醒状态；否则回满体力并重置雷辰进度
      if (ownLeichen(ctx.self) < 4) return false;
      if (leichenShaped(ctx.self)) {
        ctx.self.statuses = [];
        for (const k of STAT_KEYS) if ((ctx.self.stages[k] ?? 0) < 0) ctx.self.stages[k] = 0;
        st['leiyi:awaken'] = {k: 'counter', a: 1, p: 0, l: 3, b: ctx.state?.round ?? 0, e: 0};
        ctx.log(`${ctx.self.name} 四颗雷辰呈“ㄣ”形相连，解除异常与能力下降并进入 3 回合觉醒状态！`);
      } else {
        const g = ctx.heal(ctx.self, ctx.self.maxHp - ctx.self.hp);
        resetLeichen(ctx.self);
        ctx.log(`${ctx.self.name} 四颗雷辰未呈“ㄣ”形相连，恢复 ${g} 点体力并重置雷辰进度`);
      }
      return true;
    },
  });
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b3b:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch3BBlocks(fighter, 'status', battle), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b3b:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch3BBlocks(fighter, 'statDown', battle), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b3b:lianzhu',
  ({ fighter, state }) => lianzhuBlocksHeal(state, fighter), { priority: 10 });
registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b3b:leiyiAwakened',
  ({ self }) => Boolean(leiyiAwakenedOverrides(self)), { priority: 30 });
registerRule(RULE_CHANNELS.FORCE_CRIT, 'b3b:leiyiAwaken',
  ({ fighter }) => (fighter?.traitState?.['leiyi:awaken']?.l ?? 0) > 0, { priority: 20 });
