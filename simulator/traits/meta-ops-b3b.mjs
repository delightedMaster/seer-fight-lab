// Meta BP Batch 3B soul primitives: 帝皇之戎 (2149). (4946 -> spirits/4946-leiyi.mjs; 4000 -> spirits/4000-weiershi.mjs)
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {applyChanneledDamage, applyOutgoingAmp} from '../effects/ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {dihuangRole, hasTao, lianzhuLayers, isOffFieldTargetBlocked} from '../effects/meta-batch3b.mjs';

const eng = idx => engineStatusFromClient(idx);
const CTRL_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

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

/** Check if Batch 3B souls block status or statDown (帝皇之戎·星皇之佑; 4000/4946 migrated to spirits/). */
export function metaBatch3BBlocks(holder, kind) {
  if (!holder?.traitState) return false;
  // 星皇之佑（effectDes 408）：免疫异常与能力下降；帝皇之戎在队时只能指定帝皇之戎且回合数不会减少
  if (holder.monsterId === 4950 && holder.traitState['dihuang:xhYou']?.a === 1 && (kind === 'status' || kind === 'statDown')) return true;
  return false;
}

// (#4000 薇尔诗 已迁移至 simulator/spirits/4000-weiershi.mjs)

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
      // 帝皇之御担任副位（即主位为钺=0且副位未空缺）时：登场解除双方异常、2 回合免控、全技能先制+2
      if (dihuangRole(ctx.self) === 0 && st['dihuang:subDead']?.a !== 1) {
        clearStatuses(ctx.self, ctx);
        if (ctx.foe) clearStatuses(ctx.foe, ctx);
        ctx.self.effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
        ctx.self.effects.push({id: 2149, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'priority', a: 2}});
        ctx.log(`${ctx.self.name} 副位帝皇之御触发：解除双方异常、2 回合免控且先制+2`);
      }
      return true;
    },

    dihuangOnKo(_node, ctx) {
      if (ctx.approx || !ctx.self) return false;
      const st = ensureTs(ctx.self);
      if (st['dihuang:subDead']?.a === 1) return false;
      const prevRec = st['dihuang:role'];
      const prevRole = dihuangRole(ctx.self);
      const nextRole = prevRole === 0 ? 1 : 0;
      const bonus = prevRec?.p ?? 0;
      if (bonus > 0) {
        if (prevRole === 0) {
          ctx.self.stats.atk = Math.max(1, (ctx.self.stats.atk ?? 0) - bonus);
          ctx.self.stats.spd = (ctx.self.stats.spd ?? 0) + bonus;
        } else {
          ctx.self.stats.spd = Math.max(1, (ctx.self.stats.spd ?? 0) - bonus);
          ctx.self.stats.atk = (ctx.self.stats.atk ?? 0) + bonus;
        }
      }
      st['dihuang:role'] = {k: 'counter', a: 1, p: bonus, l: 0, b: 0, e: 0, n: nextRole};
      st['dihuang:subDead'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      ctx.self.hp = ctx.self.maxHp;
      ctx.log?.(`${ctx.self.name} 主位阵亡，副位「${nextRole === 0 ? '帝皇之钺' : '帝皇之御'}」接管主位并恢复全部体力`);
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
      if (ctx.self.traitState?.['dihuang:subDead']?.a !== 1) ctx.ignoreShield = true; // 副位非空时攻击无视护盾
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

    // (#4000 薇尔诗 已迁移至 simulator/spirits/4000-weiershi.mjs)

  });
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b3b:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch3BBlocks(fighter, 'status'), { priority: 30 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b3b:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch3BBlocks(fighter, 'statDown'), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_HEAL, 'b3b:lianzhu',
  ({ fighter, state }) => lianzhuBlocksHeal(state, fighter), { priority: 10 });
