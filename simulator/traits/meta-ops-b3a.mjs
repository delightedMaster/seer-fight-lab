// Meta BP Batch 3A soul primitives: 镇世·乔特鲁德 (2028), 无极圣武 (2009), 混沌地王莱茵哈特 (1985).
import {applyChanneledDamage, applyOutgoingAmp, STAT_KEYS} from '../effects/ops.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns, grantWeiqie, grantWuzhu} from '../effects/meta-batch3a.mjs';

export const META_B3A_PASSIVE_OPS = new Set([
  'wujiIgnorePassive',
]);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state) return null;
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

function hasLowProbStatusMove(mate, data) {
  if (!data?.moves || !mate?.moves?.length) return false;
  const moveMap = new Map(data.moves.map(m => [m.ID, m]));
  // Low-prob status infliction check (SideEffect or Info <= 50%)
  const STATUS_INF_IDS = new Set([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 117, 175, 452, 453, 622, 623, 698, 709, 803, 1277, 1447, 1670, 2176, 2530]);
  for (const sl of mate.moves) {
    const m = moveMap.get(sl.id);
    if (!m) continue;
    if (typeof m.Info === 'string' && /(?:^|[^\d])([1-4]?\d|50)%[^，。；;]*(?:令对手|使对手|触发|进入)?(?:异常|麻痹|害怕|疲惫|睡眠|冻伤|冰封|焚烬|烧伤|中毒|寄生|感染|束缚|石化|瘫痪|衰弱|诅咒|流血|失明|混乱|易伤|凝滞|臣服)/.test(m.Info)) {
      return true;
    }
    const ids = String(m.SideEffect || '').trim().split(/\s+/).map(Number).filter(Boolean);
    const rawArgs = String(m.SideEffectArg || '').trim().split(/\s+/).map(Number);
    // Quick heuristic for single-effect basic status moves with chance <= 50
    if (ids.length === 1 && STATUS_INF_IDS.has(ids[0]) && rawArgs[0] > 0 && rawArgs[0] <= 50) return true;
  }
  return false;
}

function initWujiHeroGlory(ctx) {
  const st = ensureTs(ctx.self);
  if (st['counter:heroGlory']) return;
  const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
  const team = (side >= 0 && ctx.state?.teams?.[side]) ? ctx.state.teams[side] : [ctx.self];
  let layers = 3;
  if (team.length > 1) {
    let qualified = 0;
    for (const m of team) {
      if (m === ctx.self) continue;
      if (!hasLowProbStatusMove(m, ctx.data)) qualified++;
    }
    layers = Math.max(0, Math.min(5, qualified));
  }
  st['counter:heroGlory'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers};
  // 英雄之耀：每层将双攻差值 15% 累加至除双攻外全能力值（含双防、速度与体力上限）
  const diff = Math.abs((ctx.self.stats?.atk ?? 0) - (ctx.self.stats?.spAtk ?? 0));
  const add = Math.floor(diff * 0.15 * layers);
  if (add > 0) {
    for (const k of ['def', 'spDef', 'spd']) ctx.self.stats[k] += add;
    ctx.self.maxHp += add;
    ctx.self.hp += add;
  }
  ctx.log(`${ctx.self.name} 获得 ${layers} 层「英雄之耀」（双防/速度/体力上限 +${add}）`);
}

function isDragonType(typeId) {
  // 龙系 (15) 及常见龙系双属性
  return typeId === 15 || [46, 51, 56, 62, 70, 74, 83, 86, 94, 102, 111, 118, 127].includes(typeId);
}

function qiaoUnionEntryShield(self, state, side) {
  const team = (side >= 0 && state?.teams?.[side]) ? state.teams[side] : [self];
  let count = 2; // 金祖之龍 + 玄源之㡣 均为龙系额外精灵（无论存活或龙系均计入并集）
  for (const m of team) {
    if (m.hp > 0 || isDragonType(m.type)) count++;
  }
  return count * 100;
}

function qiaoUnionDeadOrDragon(self, state, side) {
  const team = (side >= 0 && state?.teams?.[side]) ? state.teams[side] : [self];
  let count = 2; // 金祖之龍 + 玄源之㡣 均为龙系
  for (const m of team) {
    if (m.hp <= 0 || isDragonType(m.type)) count++;
  }
  return count;
}

export function installMetaB3APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    wujiIgnorePassive() { return false; },

    // =================== 镇世·乔特鲁德 (2028) ===================
    qiao2028BattleStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['qiao:jinzu']) {
        st['qiao:jinzu'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 金祖之龍存活
        st['qiao:xuanyuan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 玄源之㡣存活
        const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
        const ss = side >= 0 ? ensureSideState(ctx.state, side) : null;
        if (ss) {
          ss.jinzuAlive = true;
          ss.xuanyuanAlive = true;
        }
        ctx.log(`${ctx.self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
        return true;
      }
      return false;
    },

    qiao2028Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      if (!st['qiao:jinzu']) {
        st['qiao:jinzu'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        st['qiao:xuanyuan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        const ss = side >= 0 ? ensureSideState(ctx.state, side) : null;
        if (ss) {
          ss.jinzuAlive = true;
          ss.xuanyuanAlive = true;
        }
        ctx.log(`${ctx.self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
      }
      const shieldAmt = qiaoUnionEntryShield(ctx.self, ctx.state, side);
      st['qiao:entryShield'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: shieldAmt};
      ctx.addShield(ctx.self, shieldAmt);
      return true;
    },

    qiao2028Outgoing(_node, ctx) {
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      const pct = qiaoUnionDeadOrDragon(ctx.self, ctx.state, side) * 10;
      if (pct > 0) {
        applyOutgoingAmp(ctx, pct, {extra: false});
        return true;
      }
      return false;
    },

    qiao2028Incoming(_node, ctx) {
      // 金祖之龍阵亡后：减少乔特鲁德 20% 所受非真实伤害
      if (ctx.self.traitState?.['qiao:jinzu']?.a === 0 && ctx.channel !== 'trueDamage') {
        ctx.incomingMul *= 0.8;
        return true;
      }
      return false;
    },

    qiao2028SurviveLethal(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (st['qiao:jinzu']?.a !== 1) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      const entryShield = qiaoUnionEntryShield(ctx.self, ctx.state, side);
      if (entryShield > 0 && ctx.damageAmount != null && ctx.damageAmount <= entryShield) return false;
      st['qiao:jinzu'].a = 0; // 金祖之龍牺牲
      if (side >= 0 && ctx.state?.sideState?.[side]) ctx.state.sideState[side].jinzuAlive = false;
      const keep = Math.max(1, Math.floor(ctx.self.maxHp * 0.2));
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, keep);
      ctx.log(`金祖之龍牺牲自身，保留 ${ctx.self.name} 20%（${keep} 点）体力并开启 20% 非真伤减免`);
      return true;
    },

    qiao2028AfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      // 玄源之㡣：造成非致死伤害时若自身最大体力 20% 高于对手当前体力，玄源牺牲斩杀对手并提升自身 20% 体力上限
      if (st['qiao:xuanyuan']?.a === 1 && ctx.dealt > 0 && Math.floor(ctx.self.maxHp * 0.2) > ctx.foe.hp) {
        st['qiao:xuanyuan'].a = 0;
        const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
        if (side >= 0 && ctx.state?.sideState?.[side]) ctx.state.sideState[side].xuanyuanAlive = false;
        const boost = Math.floor(ctx.self.maxHp * 0.2);
        ctx.self.maxHp += boost;
        ctx.self.hp += boost;
        const kill = ctx.foe.hp;
        ctx.damage(ctx.foe, kill, {channel: 'trueDamage', source: ctx.self});
        ctx.log(`玄源之㡣牺牲自身斩杀 ${ctx.foe.name}，并提升 ${ctx.self.name} 20%（+${boost}）体力上限`);
        return true;
      }
      return false;
    },

    qiao2028AfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      // 自身未受到异常状态的回合，被攻击时附加最大体力 20% 百分比伤害 + 吸取对手全技能 1 PP
      if ((ctx.self.statuses?.length ?? 0) === 0) {
        const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.self.maxHp * 0.2), 'percent');
        ctx.log(`${ctx.self.name} 未受异常被攻击，附加 ${dealt} 点百分比伤害`);
        drainAllFoePpAndBlock(ctx);
        return true;
      }
      return false;
    },

    qiao2028TurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 自身受到异常状态的回合，回合末回复 20% 体力 + 吸取对手全技能 1 PP
      if ((ctx.self.statuses?.length ?? 0) > 0) {
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp * 0.2));
        ctx.log(`${ctx.self.name} 处于异常回合末恢复 ${g} 点体力`);
        drainAllFoePpAndBlock(ctx);
        return true;
      }
      return false;
    },

    // =================== 无极圣武 (2009) ===================
    wujiBattleStart(_node, ctx) {
      if (ctx.approx) return false;
      initWujiHeroGlory(ctx);
      return true;
    },

    wujiEntry(_node, ctx) {
      if (ctx.approx) return false;
      initWujiHeroGlory(ctx);
      const gl = heroGloryLayers(ctx.self);
      if (gl > 0 && ctx.foe?.hp > 0) grantWuzhu(ctx.foe, gl, ctx.log);
      return true;
    },

    wujiOutgoing(_node, ctx) {
      // 攻击无视能力提升、护盾、攻击免疫
      ctx.ignoreFoeUp = true;
      ctx.ignoreShield = true;
      ctx.ignoreAttackImmune = true;
      const wz = wuzhuTurns(ctx.foe);
      if (wz > 0) {
        // 1. 每回合武诛 +20% 常规增伤; 2/3. 自身弱化/对手强化反向; 4. 对手每 100 护盾/护罩 +10% 额外增伤 (上限 100%)
        applyOutgoingAmp(ctx, wz * 20, {extra: false});
        const shBonus = Math.min(100, Math.floor(((ctx.foe.shield ?? 0) + (ctx.foe.barrier ?? 0)) / 100) * 10);
        if (shBonus > 0) applyOutgoingAmp(ctx, shBonus, {extra: true});
        ctx.invertSelfDown = true;
        ctx.invertFoeUp = true;
        // 标记本次引爆武诛
        ensureTs(ctx.self)['wuji:detonateWuzhu'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    wujiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const det = st['wuji:detonateWuzhu']?.b === (ctx.state?.round ?? 0);
      if (det) {
        st['wuji:detonateWuzhu'].b = -1;
        ctx.foe.effects = (ctx.foe.effects || []).filter(e => e.spec?.op !== 'wuzhu');
        if (ctx.ignoredAttackImmune) grantWeiqie(ctx.foe, 3, ctx.log);
        ctx.log(`${ctx.self.name} 引爆并消除了 ${ctx.foe.name} 的武诛`);
      } else {
        const gl = heroGloryLayers(ctx.self);
        if (gl > 0) grantWuzhu(ctx.foe, gl, ctx.log);
      }
      return true;
    },

    // =================== 混沌地王莱茵哈特 (1985) ===================
    laiyinhateTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) > 0);
      if (hasUp) {
        ctx.addShield(ctx.self, 400);
      } else {
        ensureTs(ctx.self)['lai:noUpEndDrain'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    laiyinhateAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 封邪之嶂：自身每次受到攻击后，若对手的护盾值高于自身则消除对手的护盾（护盾满吃 0 扣血也触发）
      const fengxie = ctx.self.traitState?.['counter:fengxie']?.n ?? 0;
      if (fengxie > 0 && ctx.foe && (ctx.foe.shield ?? 0) > (ctx.self.shield ?? 0)) {
        ctx.foe.shield = 0;
        ctx.log(`${ctx.self.name} 封邪之嶂消除了 ${ctx.foe.name} 的护盾`);
        return true;
      }
      return false;
    },

    laiyinhateAfterDamage(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 受到高于自身最大体力 1/3 的固/粉伤后恢复等同于护盾值的体力
      if (['fixed', 'percent'].includes(ctx.channel) && (ctx.damageAmount ?? 0) > ctx.self.maxHp / 3 && (ctx.self.shield ?? 0) > 0) {
        const g = ctx.heal(ctx.self, ctx.self.shield);
        ctx.log(`${ctx.self.name} 受到高额固/粉伤，恢复等同于护盾值的 ${g} 点体力`);
        return true;
      }
      return false;
    },

    laiyinhateOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0 || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters?.indexOf(ctx.self);
      const foeSide = side >= 0 ? 1 - side : -1;
      const foeList = foeSide >= 0 && ctx.state.teams?.[foeSide] ? ctx.state.teams[foeSide] : (ctx.foe ? [ctx.foe] : []);
      let reduced = false;
      for (const f of foeList) {
        const gu = f?.traitState?.['counter:liuhunGu'];
        if (gu && gu.n > 0) { gu.n -= 1; reduced = true; }
      }
      return reduced;
    },

    laiyinhateTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const roundNum = ctx.state?.round ?? 0;
      if (st['lai:noUpEndDrain']?.b === roundNum && ctx.foe?.hp > 0) {
        st['lai:noUpEndDrain'].b = -1;
        const amt = Math.floor(ctx.foe.maxHp / 3);
        const dealt = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        const g = ctx.heal(ctx.self, dealt);
        const addSh = Math.min(400, Math.max(0, 400 - (ctx.self.shield ?? 0)));
        if (addSh > 0 && g > 0) ctx.addShield(ctx.self, Math.min(g, addSh));
        ctx.log(`${ctx.self.name} 无强化回合末吸取 ${dealt} 点体力并获得护盾`);
      }
      // 护盾值为 400 正整数倍 -> 种下 1 只留魂之蛊 (上限 4)；实际汲取在 engine.mjs restoreWithTraits 中对手回血时触发
      const sh = ctx.self.shield ?? 0;
      if (sh > 0 && sh % 400 === 0 && ctx.foe?.hp > 0) {
        const fSt = ensureTs(ctx.foe);
        const gu = fSt['counter:liuhunGu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        if (gu.n < 4) {
          gu.n += 1;
          fSt['counter:liuhunGu'] = gu;
          ctx.log(`${ctx.self.name} 护盾为 ${sh}（400 的倍数），为 ${ctx.foe.name} 种下 1 只留魂之蛊（当前 ${gu.n}/4）`);
        }
      }
      return true;
    },
  });
}

function drainAllFoePpAndBlock(ctx) {
  if (!ctx.foe?.moves?.length) return;
  let zeroed = false;
  for (const sl of ctx.foe.moves) {
    if (sl.pp > 0) {
      sl.pp -= 1;
      if (sl.pp === 0) zeroed = true;
    }
  }
  for (const sl of ctx.self.moves || []) {
    if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + 1);
  }
  if (zeroed) {
    ctx.foe.effects.push({
      id: 2028, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: {op: 'blockAttack'},
    });
    ctx.log(`${ctx.self.name} 吸取 PP 令 ${ctx.foe.name} 技能归零，对手 1 回合内攻击技能无效`);
  }
}
