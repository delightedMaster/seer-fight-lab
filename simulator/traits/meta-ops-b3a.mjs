// Meta BP Batch 3A soul primitives: 镇世·乔特鲁德 (2028), 无极圣武 (2009), 混沌地王莱茵哈特 (1985).
import {applyChanneledDamage, STAT_KEYS} from '../effects/ops.mjs';
import {applyStatus, STATUS_DEFS} from '../statuses.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns, grantWeiqie, grantWuzhu} from '../effects/meta-batch3a.mjs';

export const META_B3A_PASSIVE_OPS = new Set([
  'wujiIgnorePassive',
]);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function isDragonType(typeId) {
  // 龙系 (15) 及常见龙系双属性
  return typeId === 15 || [46, 51, 56, 62, 70, 74, 83, 86, 94, 102, 111, 118, 127].includes(typeId);
}

export function installMetaB3APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    wujiIgnorePassive() { return false; },

    // =================== 镇世·乔特鲁德 (2028) ===================
    qiao2028Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['qiao:jinzu']) {
        st['qiao:jinzu'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 金祖之龍存活
        st['qiao:xuanyuan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 玄源之㡣存活
        ctx.log(`${ctx.self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
      }
      const extraAlive = (st['qiao:jinzu']?.a === 1 ? 1 : 0) + (st['qiao:xuanyuan']?.a === 1 ? 1 : 0);
      const alive = (ctx.self.teamAlive ?? 1) + extraAlive;
      const team = ctx.state?.teams?.[ctx.state?.fighters?.indexOf(ctx.self)] ?? [ctx.self];
      const dragonCount = team.filter(m => isDragonType(m.type)).length + 2; // 金祖+玄源都是龙系
      const shieldAmt = (alive + dragonCount) * 100;
      st['qiao:entryShield'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: shieldAmt};
      ctx.addShield(ctx.self, shieldAmt);
      return true;
    },

    qiao2028Outgoing(_node, ctx) {
      const st = ctx.self.traitState;
      const extraDead = (st?.['qiao:jinzu']?.a === 0 ? 1 : 0) + (st?.['qiao:xuanyuan']?.a === 0 ? 1 : 0);
      const dead = (ctx.self.teamDead ?? 0) + extraDead;
      const team = ctx.state?.teams?.[ctx.state?.fighters?.indexOf(ctx.self)] ?? [ctx.self];
      const dragonCount = team.filter(m => isDragonType(m.type)).length + 2;
      const pct = (dead + dragonCount) * 10;
      if (pct > 0) {
        ctx.outgoingMul *= (100 + pct) / 100;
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
      st['qiao:jinzu'].a = 0; // 金祖之龍牺牲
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
    wujiEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['counter:heroGlory']) {
        // 默认 3 层英雄之耀（6v6 队内无低概率控场队友每只 +1，上限 5）
        const team = ctx.state?.teams?.[ctx.state?.fighters?.indexOf(ctx.self)] ?? [ctx.self];
        const layers = Math.max(1, Math.min(5, team.length > 1 ? Math.min(5, Math.max(2, team.length - 2)) : 3));
        st['counter:heroGlory'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers};
        // 英雄之耀：每层将双攻差值 15% 累加至其余能力值
        const diff = Math.abs(ctx.self.stats.atk - ctx.self.stats.spAtk);
        const add = Math.floor(diff * 0.15 * layers);
        if (add > 0) {
          for (const k of ['def', 'spDef', 'spd']) ctx.self.stats[k] += add;
        }
        ctx.log(`${ctx.self.name} 获得 ${layers} 层「英雄之耀」`);
      }
      const gl = heroGloryLayers(ctx.self);
      if (gl > 0 && ctx.foe?.hp > 0) grantWuzhu(ctx.foe, gl, ctx.log);
      // 登场对对手尝试附加 1 回合砥砺 (id 31)：成功获 3 回合亮节，未触发则被附加 3 回合威怯
      if (ctx.foe?.hp > 0) {
        const applied = applyStatus(ctx.foe, 31, 1, ctx.log, ctx.self, false, ctx.random);
        if (!applied) grantWeiqie(ctx.foe, 3, ctx.log);
      }
      return true;
    },

    wujiOutgoing(_node, ctx) {
      // 攻击无视能力提升、护盾、攻击免疫
      ctx.ignoreFoeUp = true;
      ctx.ignoreShield = true;
      ctx.ignoreAttackImmune = true;
      const wz = wuzhuTurns(ctx.foe);
      if (wz > 0) {
        // 1. 每回合武诛 +20% 伤害; 4. 对手每 100 护盾/护罩 +10% (上限 100%)
        const shBonus = Math.min(100, Math.floor(((ctx.foe.shield ?? 0) + (ctx.foe.barrier ?? 0)) / 100) * 10);
        ctx.outgoingMul *= (100 + wz * 20 + shBonus) / 100;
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

    laiyinhateAfterDamage(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 受到高于自身最大体力 1/3 的固/粉伤后恢复等同于护盾值的体力
      if (['fixed', 'percent'].includes(ctx.channel) && (ctx.damageAmount ?? 0) > ctx.self.maxHp / 3 && (ctx.self.shield ?? 0) > 0) {
        const g = ctx.heal(ctx.self, ctx.self.shield);
        ctx.log(`${ctx.self.name} 受到高额固/粉伤，恢复等同于护盾值的 ${g} 点体力`);
        return true;
      }
      // 封邪之嶂：受击后对手护盾高于自身则消除对手护盾
      const fengxie = ctx.self.traitState?.['counter:fengxie']?.n ?? 0;
      if (fengxie > 0 && ctx.foe && (ctx.foe.shield ?? 0) > (ctx.self.shield ?? 0)) {
        ctx.foe.shield = 0;
        ctx.log(`${ctx.self.name} 封邪之嶂消除了 ${ctx.foe.name} 的护盾`);
      }
      return false;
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
      // 护盾值为 400 正整数倍 -> 种下 1 只留魂之蛊 (上限 4)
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
      // 留魂之蛊每回合汲取 40 × 只数
      const foeGu = ctx.foe?.traitState?.['counter:liuhunGu']?.n ?? 0;
      if (foeGu > 0 && ctx.foe.hp > 0) {
        const suck = ctx.damage(ctx.foe, foeGu * 40, {channel: 'fixed', source: ctx.self});
        if (suck > 0) {
          const h2 = ctx.heal(ctx.self, suck);
          ctx.log(`留魂之蛊（${foeGu} 只）汲取 ${ctx.foe.name} ${suck} 点体力并回复 ${ctx.self.name} ${h2} 点`);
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
