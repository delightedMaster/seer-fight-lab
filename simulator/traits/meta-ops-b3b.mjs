// Meta BP Batch 3B soul primitives: 帝皇之戎 (2149), 薇尔诗 (2098), 万霆神律·雷伊 (2146).
import {applyChanneledDamage, applyOutgoingAmp, clearStageSign, STAT_KEYS} from '../effects/ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult} from '../statuses.mjs';
import {STATUS_LISTS} from '../effects/conditional-status.mjs';
import {dihuangRole, hasTao, leichenCount, isLeiyiAwakened} from '../effects/meta-batch3b.mjs';

const eng = idx => engineStatusFromClient(idx);
const CTRL_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

/** Check if Batch 3B souls block status or statDown (薇尔诗 / 雷伊觉醒). */
export function metaBatch3BBlocks(holder, kind) {
  if (!holder?.traitState) return false;
  if (isLeiyiAwakened(holder) && (kind === 'status' || kind === 'statDown')) return true;
  if (holder.monsterId === 4000) {
    if (kind === 'statDown' && holder.traitState['wei:adjDead']?.a === 1) return true;
    if (kind === 'status' && holder.traitState['wei:gapDead']?.a === 1) return true;
  }
  return false;
}

export function installMetaB3BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 帝皇之戎 (2149) ===================
    dihuangEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const ent = st['dihuang:entries'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      ent.n += 1;
      st['dihuang:entries'] = ent;
      if (!st['dihuang:role']) {
        // 首发主位=帝皇之钺(0, +100 atk), 非首发主位=帝皇之御(1, +100 spd)
        const isLead = (ctx.state?.round ?? 0) === 0;
        const role = isLead ? 0 : 1;
        st['dihuang:role'] = {k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: role};
        if (role === 0) ctx.self.stats.atk += 100;
        else ctx.self.stats.spd += 100;
        ctx.log(`${ctx.self.name} 出战，主位担任「${role === 0 ? '帝皇之钺' : '帝皇之御'}」`);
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
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      // 命中后为对手附加「讨」
      if (ctx.hit && !hasTao(ctx.foe)) {
        ctx.foe.effects.push({id: 2149, kind: 'turn', turns: null, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'dihuangTao'}});
        ctx.log(`${ctx.foe.name} 被附加「讨」`);
      }
      // 讨：帝皇之戎对其造成攻击伤害为 0 时，对手受最大体力 50% 百分比伤害
      if (ctx.hit && ctx.dealt === 0 && hasTao(ctx.foe)) {
        const pd = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp * 0.5), 'percent');
        ctx.log(`${ctx.foe.name} 因「讨」承受 0 攻伤惩罚，受到 ${pd} 点百分比伤害`);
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
        acc.n %= 300;
        const sid = CTRL_IDS[Math.floor(ctx.random() * CTRL_IDS.length)];
        if (sid) applyStatusResult(ctx.foe, sid, null, ctx.log, ctx.self, ctx.random);
        return true;
      }
      return false;
    },

    // =================== 薇尔诗 (2098) ===================
    weiershiEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const side = ctx.state?.fighters?.indexOf(ctx.self) ?? 0;
      const team = ctx.state?.teams?.[side] ?? [ctx.self];
      const slot = ctx.state?.active?.[side] ?? 0;
      const adj = [team[slot - 1], team[slot + 1]].filter(Boolean);
      const gap = [team[slot - 2], team[slot + 2]].filter(Boolean);
      const first = team[0];
      const last = team[team.length - 1];
      st['wei:adjAlive'] = {k: 'mark', a: adj.length === 0 || adj.some(m => m.hp > 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
      st['wei:adjDead'] = {k: 'mark', a: adj.some(m => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
      st['wei:gapDead'] = {k: 'mark', a: gap.some(m => m.hp <= 0) ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
      st['wei:firstDead'] = {k: 'mark', a: first && first.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
      st['wei:lastDead'] = {k: 'mark', a: last && last.hp <= 0 ? 1 : 0, p: 0, l: 1, b: 0, e: 0};
      // 隔位存活：登场双方免疫下 1 次异常
      if (gap.length === 0 || gap.some(m => m.hp > 0)) {
        for (const f of ctx.state?.fighters || [ctx.self]) {
          f.effects.push({id: 2098, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul', spec: {op: 'immuneStatusCharges', left: 1}});
        }
      }
      return true;
    },

    weiershiOutgoing(_node, ctx) {
      // 首位存活：己方全队每损失 1% 体力，自身攻击伤害提升 1%（常规增伤）
      if (ctx.self.traitState?.['wei:firstDead']?.a !== 1) {
        const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
        const team = (side >= 0 && ctx.state?.teams?.[side]) ? ctx.state.teams[side] : [ctx.self];
        let totalMax = 0, totalLost = 0;
        for (const m of team) {
          totalMax += Math.max(1, m.maxHp ?? 1);
          totalLost += Math.max(0, (m.maxHp ?? 0) - Math.max(0, m.hp ?? 0));
        }
        const lostPct = Math.floor((totalLost * 100) / Math.max(1, totalMax));
        if (lostPct > 0) {
          applyOutgoingAmp(ctx, lostPct, {extra: false});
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
      if (ctx.channel === 'percent' && ctx.self.traitState?.['wei:firstDead']?.a === 1) { ctx.incomingMul = 0; return true; }
      if (ctx.channel === 'fixed' && ctx.self.traitState?.['wei:lastDead']?.a === 1) { ctx.incomingMul = 0; return true; }
      return false;
    },

    weiershiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      // 末位存活：对手使用技能后自身全技能恢复 1 PP
      if (ctx.self.traitState?.['wei:lastDead']?.a !== 1) {
        for (const sl of ctx.self.moves || []) if ((sl.maxPp ?? 0) > sl.pp) sl.pp += 1;
      }
      // 相邻存活：受到技能伤害后回复 1/3 最大体力并附加溢出量 26% 真伤
      if (ctx.dealt > 0 && ctx.self.traitState?.['wei:adjAlive']?.a === 1) {
        const want = Math.floor(ctx.self.maxHp / 3);
        const gained = ctx.heal(ctx.self, want);
        const overflow = Math.max(0, want - gained);
        if (overflow > 0 && ctx.foe.hp > 0) {
          const td = ctx.damage(ctx.foe, Math.floor(overflow * 0.26), {channel: 'trueDamage', source: ctx.self});
          if (td > 0) ctx.log(`${ctx.self.name} 溢出回血附加 ${td} 点真实伤害`);
        }
      }
      return true;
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

    leiyiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // 2571 秒杀对象：下次对秒杀对象使用攻击技能直接秒杀!
      if (st['leiyi:executeTarget']?.n === ctx.foe.monsterId && ctx.move?.ID !== 38537) {
        st['leiyi:executeTarget'].n = 0;
        const kill = ctx.foe.hp;
        ctx.damage(ctx.foe, kill, {channel: 'trueDamage', source: ctx.self});
        ctx.log(`${ctx.self.name} 对已声明的秒杀对象 ${ctx.foe.name} 触发必杀！`);
        return true;
      }
      // 觉醒状态：攻击伤害额外恢复自身体力
      if (isLeiyiAwakened(ctx.self) && ctx.dealt > 0 && ctx.self.hp > 0) {
        ctx.heal(ctx.self, ctx.dealt);
      }
      // 回合开始对手有强化：附加 70 × 强化项数 固定伤害
      const upFix = st['leiyi:upFixed'];
      if (upFix?.b === (ctx.state?.round ?? 0) && upFix.n > 0) {
        applyChanneledDamage(ctx, ctx.foe, upFix.n, 'fixed');
      }
      // 全“雷”冠名：攻击后按自身体力%概率麻痹，未触发则吸取对手 70% 体力
      const hpPct = Math.floor((ctx.self.hp * 100) / Math.max(1, ctx.self.maxHp));
      const para = ctx.random() * 100 < hpPct && applyStatusResult(ctx.foe, 5, null, ctx.log, ctx.self, ctx.random);
      if (!para && ctx.foe.hp > 0) {
        const amt = Math.floor(ctx.foe.hp * 0.7);
        const d = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        const g = ctx.heal(ctx.self, d || amt);
        ctx.log(`${ctx.self.name} 麻痹未触发，吸取 ${ctx.foe.name} ${d} 点体力（恢复 ${g}）`);
      }
      return true;
    },

    leiyiTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // 觉醒状态递减
      if (st['leiyi:awaken']?.l > 0) {
        st['leiyi:awaken'].l -= 1;
        if (st['leiyi:awaken'].l <= 0) {
          if (st['counter:leichen']) st['counter:leichen'].n = 0;
          ctx.log(`${ctx.self.name} 的觉醒状态结束，雷辰进度重置`);
        }
      }
      // 每场限 1 次：回合末体力 < 1/3 -> 满血 + 消回合消盾 + 点亮 4 颗雷辰进入 3 回合觉醒状态!
      if (!st['once:leiyiAwaken'] && ctx.self.hp * 3 < ctx.self.maxHp) {
        st['once:leiyiAwaken'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        ctx.self.hp = ctx.self.maxHp;
        ctx.self.statuses = [];
        for (const k of STAT_KEYS) if (ctx.self.stages[k] < 0) ctx.self.stages[k] = 0;
        if (ctx.foe?.hp > 0) {
          ctx.clearRound?.(ctx.foe);
          ctx.clearShieldBarrier?.(ctx.foe);
        }
        st['counter:leichen'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 4};
        st['leiyi:awaken'] = {k: 'counter', a: 1, p: 0, l: 3, b: ctx.state?.round ?? 0, e: 0};
        ctx.log(`${ctx.self.name} 血量低于 1/3，回满体力、消除对手回合与护盾，点亮 4 颗雷辰进入 3 回合觉醒状态！`);
        return true;
      }
      return false;
    },
  });
}
