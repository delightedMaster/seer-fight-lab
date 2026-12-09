// Meta Top 30 Batch 4B soul primitives:
// 天启帝君 (849), 星光·艾欧丽娅 (2097), 星辰万象·天启星魂 (1879), 镇世神岳·玄武 (2144), 湮灭之主·咤克斯 (1973).
import {applyChanneledDamage, applyOutgoingAmp, clearStageSign, addStage, STAT_KEYS} from '../effects/ops.mjs';
import {applyStatus, applyStatusResult, STATUS_DEFS} from '../statuses.mjs';
import {starDialTicks, isStarDialReturning, addDevilCurse, devilCurseLayers} from '../effects/meta-batch4b.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function performStarQi(self, statusEndRound, log, random) {
  const st = ensureTs(self);
  if ((self.statuses?.length ?? 0) > 0) {
    self.statuses = [];
    st['star:statusEndedRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: statusEndRound, e: 0};
    log?.(`${self.name} 星启解除自身异常状态`);
  }
  const atk = self.stats?.atk ?? 300;
  const spAtk = self.stats?.spAtk ?? 300;
  if (atk > spAtk) {
    applyStatus(self, 29, 2, log, self, false, random, {convert: true});
  } else if (spAtk > atk) {
    applyStatus(self, 33, 2, log, self, false, random, {convert: true});
  } else {
    applyStatus(self, 29, 2, log, self, false, random, {convert: true});
    applyStatus(self, 33, 2, log, self, false, random, {convert: true});
  }
}

/** Check if Batch 4B souls block status (天启帝君 / 天启星魂星赐星哲). */
export function metaBatch4BBlocks(holder, kind, statusId) {
  if (!holder) return false;
  if (holder.monsterId === 3550 && kind === 'status') return true; // 帝君之御：免疫异常状态
  if (holder.monsterId === 4677 && kind === 'status') {
    const hasXingci = (holder.statuses || []).some(s => s.id === 29);
    const hasXingzhe = (holder.statuses || []).some(s => s.id === 33);
    if (hasXingci && hasXingzhe && STATUS_DEFS[statusId]?.control) return true;
    if (hasXingci && statusId === 6) return true; // 疲惫
    if (hasXingzhe && statusId === 7) return true; // 害怕
  }
  if (holder.monsterId === 4762 && kind === 'status' && devilCurseLayers(holder) >= 10 && STATUS_DEFS[statusId]?.control) {
    return true; // 魔王咒怨 ≥10 层免疫控制类异常
  }
  return false;
}

export function installMetaB4BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 天启帝君 (849) ===================
    tianqiEntry(_node, ctx) {
      if (ctx.approx || !ctx.state?.teams) return false;
      const st = ensureTs(ctx.self);
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const firstOrNoDecay = !st['tianqi:entered'] || st['tianqi:noDecay']?.a === 1;
      const frac = firstOrNoDecay ? 3 : 9;
      st['tianqi:entered'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      if (st['tianqi:noDecay']) st['tianqi:noDecay'].a = 0;

      // 帝君之罚：对方场下存活精灵受 1/3 (或 1/9) 最大体力扣除（最低留 1 血；双方背包有武心婵时不触发）
      const blockedByWuxin = [0, 1].some(s => (ctx.state.teams?.[s] || [ctx.state.fighters[s]]).some(m => m?.monsterId === 4500));
      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      let foeHit = 0;
      if (!blockedByWuxin) {
        for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
          const m = ctx.state.teams[foeSide][k];
          if (k !== foeAct && m.hp > 1) {
            const d = Math.floor(m.maxHp / frac);
            m.hp = Math.max(1, m.hp - d);
            foeHit++;
          }
        }
      }
      // 帝君之赐：己方场下存活精灵回 1/3 (或 1/9) 最大体力
      const myAct = ctx.state.active?.[side];
      let myHeal = 0;
      for (let k = 0; k < ctx.state.teams[side].length; k++) {
        const m = ctx.state.teams[side][k];
        if (k !== myAct && m.hp > 0) {
          m.hp = Math.min(m.maxHp, m.hp + Math.floor(m.maxHp / frac));
          myHeal++;
        }
      }
      if (foeHit || myHeal) ctx.log(`${ctx.self.name} 发动帝君之罚/赐（1/${frac}）：重创敌方 ${foeHit} 只、回复己方 ${myHeal} 只场下精灵`);
      return true;
    },

    tianqiDamageBlock(_node, ctx) {
      // 帝君之御：免疫固定伤害与百分比伤害
      if (ctx.channel === 'fixed' || ctx.channel === 'percent') {
        ctx.incomingMul = 0;
        return true;
      }
        return false;
    },

    tianqiOutgoing(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        ctx.outgoingMul *= (100 + dead * 10) / 100;
        return true;
      }
        return false;
    },

    tianqiIncoming(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        ctx.incomingMul *= Math.max(0.4, (100 - dead * 10) / 100);
        return true;
      }
        return false;
    },

    tianqiAfterAttack(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      // 帝君之阵：对方每有一只场下存活精灵，自身回复 1/10 最大体力并附加等量百分比伤害
      const foeBenchAlive = Math.max(0, (ctx.foe.teamAlive ?? 1) - (ctx.foe.hp > 0 ? 1 : 0));
      if (foeBenchAlive > 0) {
        const want = Math.floor((ctx.self.maxHp * foeBenchAlive) / 10);
        const g = ctx.heal(ctx.self, want);
        if (g > 0 && ctx.foe.hp > 0) applyChanneledDamage(ctx, ctx.foe, g, 'percent');
        return true;
      }
        return false;
    },

    tianqiTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 帝君之威：最后一只时锁回合；对手最后一只时封其回血
      if ((ctx.self.teamAlive ?? 1) === 1) {
        ctx.self.effects.push({id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'lockRound'}});
      }
      if (ctx.foe && (ctx.foe.teamAlive ?? 1) === 1) {
        ctx.foe.effects.push({id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'healReduce', pct: 100}});
      }
      return true;
    },

    tianqiOnKo(_node, ctx) {
      if (ctx.approx || !ctx.state?.teams) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      const bench = ctx.state.teams[foeSide].filter((m, k) => k !== foeAct && m.hp > 0);
      if (bench.length && ctx.random() * 100 < 30) {
        const victim = bench[Math.floor(ctx.random() * bench.length)];
        victim.hp = 0;
        ctx.log(`${ctx.self.name} 帝君之殒触发！敌方场下 ${victim.name} 直接阵亡！`);
        return true;
      }
        return false;
    },

    // =================== 星光·艾欧丽娅 (2097) ===================
    aiouEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      st['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      st['aiou:2505used'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (ctx.foe) ensureTs(ctx.foe)['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      return true;
    },

    aiouTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.self.hp > ctx.foe.hp) {
        for (const k of STAT_KEYS) addStage(ctx.self, k, 1);
        for (const sl of ctx.self.moves || []) if (sl.maxPp != null) sl.pp = Math.min(sl.maxPp, sl.pp + 4);
      } else if (ctx.self.hp < ctx.foe.hp) {
        st['aiou:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    aiouPrio(_node, ctx) {
      if (ctx.self.traitState?.['aiou:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
        return false;
    },

    aiouOutgoing(_node, ctx) {
      if (ctx.self.traitState?.['aiou:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.ignoreFoeUp = true;
        return true;
      }
        return false;
    },

    aiouSurviveLethal(_node, ctx) {
      if (ctx.approx || (ctx.self.teamAlive ?? 1) !== 1) return false;
      if ((ctx.self.stats?.spd ?? 0) <= 0) return false;
      ctx.self.stats.spd = Math.max(0, ctx.self.stats.spd - 170);
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, 1);
      ctx.log(`${ctx.self.name} 最后存活触发不屈，牺牲 170 速度保留 1 点体力（剩余速度 ${ctx.self.stats.spd}）`);
      return true;
    },

    // =================== 星辰万象·天启星魂 (1879) ===================
    starSoulEntry(_node, ctx) {
      if (ctx.approx) return false;
      // 每次登场进行星启：先解除自身异常（若清除成功记录当/下回合异常结束），再依双攻大小获 2 回合星赐(29)/星哲(33)/双持
      const curRound = ctx.state?.round ?? 0;
      const targetRound = (curRound === 0 || ctx.state?.phase === 'switch') ? curRound + 1 : curRound;
      performStarQi(ctx.self, targetRound, ctx.log, ctx.random);
      return true;
    },

    starSoulPrio(_node, ctx) {
      if (ctx.move && Number(ctx.move.Category) === 2) {
        ctx.priorityAdd += 1;
        return true;
      }
        return false;
    },

    starSoulOutgoing(_node, ctx) {
      // 计算攻击伤害时双攻视为二者之和
      const a = ctx.self.stats?.atk ?? 300;
      const sa = ctx.self.stats?.spAtk ?? 300;
      const used = Number(ctx.move?.Category) === 2 ? sa : a;
      if (used > 0) {
        ctx.outgoingMul *= (a + sa) / used;
        return true;
      }
        return false;
    },

    starSoulAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      if (ctx.move && Number(ctx.move.Category) === 1) {
        const amt = Math.floor(((ctx.foe.stats.def + ctx.foe.stats.spDef) * 30) / 100);
        const d = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        return true;
      }
        return false;
    },

    starSoulTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const dial = st['counter:starDial'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (isStarDialReturning(ctx.self)) {
        // 回返期间：免疫对手攻击 + 每回合触发覆宙星回（effectDes 438：附加 120 点神秘·轮回系(123)伤害并令星盘回返 1 个刻度）
        ctx.grantAttackImmune?.(ctx.self, {turns: 1});
        if (ctx.foe?.hp > 0) {
          const eff = ctx.effectiveness ? ctx.effectiveness(123, ctx.foe.type) : 1;
          const raw = Math.floor(120 * eff);
          const dealt = raw > 0 ? ctx.damage(ctx.foe, raw, {channel: 'direct', source: ctx.self}) : 0;
          ctx.log?.(`${ctx.self.name} 触发「覆宙星回」，对 ${ctx.foe.name} 造成 ${dealt} 点神秘·轮回系伤害（克制 ×${eff}）`);
        }
        dial.n = Math.max(0, dial.n - 1);
        st['counter:starDial'] = dial;
        if (dial.n <= 0) st['star:returning'].a = 0;
        return true;
      }
      // 上回合转动星盘预约的「下回合末星启」：先执行星启（若清除残余星赐/星哲则立即触发当回合异常结束）
      if (st['star:nextStarQiRound']?.b === round) {
        st['star:nextStarQiRound'].b = -1;
        performStarQi(ctx.self, round, ctx.log, ctx.random);
      }
      // 本回合有异常状态结束（自然到期 / 2207 / 星启解除砥砺或残余星赐星哲）-> 转动星盘 1 刻
      if (st['star:statusEndedRound']?.b === round) {
        dial.n = Math.min(12, dial.n + 1);
        st['counter:starDial'] = dial;
        // 下回合伤害额外减少 99%（红/固/粉伤）+ 战斗阶段末随机清对手 1 技能 PP + 下回合末再次星启
        st['star:dialGuard'] = {k: 'counter', a: 1, p: 0, l: 1, b: round, e: 0};
        st['star:nextStarQiRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
        ctx.log(`${ctx.self.name} 星盘转动至第 ${dial.n} 刻（下回合伤害额外减少 99% 且预约下回合末星启）`);
        if (dial.n >= 12) {
          st['star:returning'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
          ctx.log(`${ctx.self.name} 星盘满 12 刻，进入回返期！`);
        }
        return true;
      }
        return false;
    },

    // =================== 镇世神岳·玄武 (2144) ===================
    xuanwuEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['once:xuanwuStat']) {
        st['once:xuanwuStat'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        const add = Math.floor(((ctx.self.stats.def + ctx.self.stats.spDef) * 15) / 100);
        for (const k of ['atk', 'def', 'spAtk', 'spDef']) ctx.self.stats[k] += add;
        ctx.self.maxHp += add;
        ctx.self.hp += add;
        ctx.log(`${ctx.self.name} 双防 15%（+${add}）转化至除速度外全能力`);
      }
      return true;
    },

    xuanwuTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) > 0);
      if (!hasUp) {
        ctx.self.effects.push({
          id: 2144, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul',
          spec: {op: 'immuneStatusCharges', left: 1},
        });
      }
      return true;
    },

    xuanwuAfterAttack(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      if (ctx.movedFirst) {
        // 先出手：令对手 PP 最低的首位技能 PP-1，若为 0 则自身回满 PP
        const sorted = [...(ctx.foe.moves || [])].sort((a, b) => a.pp - b.pp);
        const low = sorted[0];
        if (low) {
          if (low.pp === 0) {
            for (const sl of ctx.self.moves || []) if (sl.maxPp != null) sl.pp = sl.maxPp;
          } else {
            low.pp -= 1;
          }
        }
      } else {
        // 后出手：恢复双防 25% 体力并附加等量百分比伤害；若对手免疫粉伤改为石化
        const amt = Math.floor(((ctx.self.stats.def + ctx.self.stats.spDef) * 25) / 100);
        const g = ctx.heal(ctx.self, amt);
        if (g > 0 && ctx.foe.hp > 0) {
          const dealt = applyChanneledDamage(ctx, ctx.foe, g, 'percent');
          if (dealt === 0) applyStatusResult(ctx.foe, 9, null, ctx.log, ctx.self, ctx.random);
        }
      }
      return true;
    },

    // =================== 湮灭之主·咤克斯 (1973) ===================
    zhakesiOutgoing(_node, ctx) {
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      applyOutgoingAmp(ctx, layers * 5, {extra: false});
      if (!ctx.approx && ctx.foe && ctx.random() * 100 < layers * 3) {
        ctx.damageFloor = Math.max(ctx.damageFloor ?? 0, ctx.foe.maxHp);
      }
      return true;
    },

    zhakesiIncoming(_node, ctx) {
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + Math.min(80, layers * 5);
      return true;
    },

    zhakesiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      if (ctx.self.hp >= ctx.self.maxHp) {
        ctx.clearRound?.(ctx.foe);
        clearStageSign(ctx.foe, 'up');
      } else {
        const half = Math.floor((ctx.self.maxHp - ctx.self.hp) * 0.5);
        if (half > 0) {
          ctx.addShield(ctx.self, half);
          ctx.addBarrier(ctx.self, half);
        }
      }
      return true;
    },

    zhakesiAfterAttack(_node, ctx) {
      if (ctx.approx) return false;
      if (ctx.foe && ctx.foe.hp <= 0) {
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) ctx.self.stats[k] += 35;
        ctx.self.maxHp += 35;
        ctx.self.hp += 35;
        addDevilCurse(ctx.self, 2, ctx.log);
        return true;
      }
        return false;
    },

    zhakesiTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const tot = (ctx.self.shield ?? 0) + (ctx.self.barrier ?? 0);
      if (tot > 0 && ctx.self.hp < ctx.self.maxHp) {
        ctx.heal(ctx.self, tot);
        return true;
      }
        return false;
    },

    zhakesiOnKo(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const cut = Math.floor(ctx.foe.maxHp * 0.35);
      ctx.foe.maxHp = Math.max(1, ctx.foe.maxHp - cut);
      ctx.foe.hp = Math.min(ctx.foe.hp, ctx.foe.maxHp);
      ctx.log(`${ctx.self.name} 阵亡反噬，削减 ${ctx.foe.name} 35%（-${cut}）体力上限`);
      return true;
    },
  });
}
