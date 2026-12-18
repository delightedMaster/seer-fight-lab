// Meta Batch 7A soul primitives:
// 萨瑞卡 (3637 / 928,1474), 怒涛·沧岚 (3740 / 1014,1932), 乌拉诺斯 (4126 / 1357), 龙琰 (4712 / 1914), 上古魔尊·库贝萨 (3741 / 1016).
import {addStage, STAT_KEYS, typeComponents, clearStageSign, applyTypedSoulDamage} from '../effects/ops.mjs';
import {registerStayStateKeys, registerOnLeaveHandler, fighterSide as findSide} from './spirit-helpers.mjs';
export {findSide, applyTypedSoulDamage};
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';

registerStayStateKeys([
  'uranus:bloodPact', 'uranus:bloodShield', 'uranus:paralyzeRound',
  'longyan:statusUsed', 'longyan:prevHp', 'longyan:healEnd', 'longyan:cureWatch',
  'canglan:shiyanTear',
]);
registerOnLeaveHandler('b7a:canglanEternalWater', (f) => {
  if (f?.traitState && (f.traitState['canglan:eternalWater']?.n ?? 0) < 8) {
    delete f.traitState['canglan:eternalWater'];
  }
});
import {STATUS_DEFS} from '../statuses.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}



// ---------- 怒涛·沧岚 (3740) ----------
export function canglanWaterCount(f) {
  return Math.max(0, Math.min(8, f?.traitState?.['canglan:eternalWater']?.n ?? 0));
}

export function shiyanTearCount(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['canglan:shiyanTear']?.n ?? 0));
}

export function addEternalWater(f, n, log) {
  if (!f || n <= 0) return 0;
  const ts = ensureTs(f);
  const rec = ts['canglan:eternalWater'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n;
  rec.n = Math.min(8, before + n);
  ts['canglan:eternalWater'] = rec;
  if (rec.n > before) log?.(`${f.name} 获得 ${rec.n - before} 道永恒之水（当前 ${rec.n}/8）`);
  return rec.n;
}

export function addShiyanTear(target, n, state, log) {
  if (!target || n <= 0) return 0;
  const ts = ensureTs(target);
  const rec = ts['canglan:shiyanTear'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n;
  rec.n = Math.min(4, before + n);
  ts['canglan:shiyanTear'] = rec;
  const fSide = findSide(state, target);
  if (fSide >= 0 && state) {
    if (!state.sideState) state.sideState = [{}, {}];
    state.sideState[fSide].canglanShiyanTears = rec.n;
  }
  if (rec.n > before) log?.(`${target.name} 被附加 ${rec.n - before} 滴蚀砚之泪（当前 ${rec.n}/4）`);
  return rec.n;
}

export function clearShiyanTearsIfCanglanDead(state) {
  if (!state?.teams) return;
  for (let side = 0; side < 2; side++) {
    const canglanAlive = state.teams[side].some(
      m => m.hp > 0 && m.monsterId === 3740 && m.soul?.id === 'effectIcon:1932'
    );
    const foeSide = 1 - side;
    if (!canglanAlive && (state.sideState?.[foeSide]?.canglanShiyanTears ?? 0) > 0) {
      state.sideState[foeSide].canglanShiyanTears = 0;
      for (const m of state.teams[foeSide]) {
        if (m.traitState) delete m.traitState['canglan:shiyanTear'];
      }
    }
  }
}

export function isCanglanUnshielded(fighter) {
  if (!fighter || fighter.monsterId !== 3740 || fighter.soul?.id !== 'effectIcon:1932') return false;
  return (fighter.shield ?? 0) <= 0 || shiyanTearCount(fighter) >= 3;
}

export function canglanShieldCapPink(fighter, amount, log) {
  if (!fighter || fighter.monsterId !== 3740 || fighter.soul?.id !== 'effectIcon:1932') return amount;
  if ((fighter.shield ?? 0) <= 0 || shiyanTearCount(fighter) >= 3) return amount;
  if (amount <= fighter.shield) return amount;
  log?.(`${fighter.name} 的「1932」护盾将固定/百分比伤害限制为 ${fighter.shield} 点`);
  return fighter.shield;
}

export function hasShiyanNoShield(fighter) {
  return shiyanTearCount(fighter) >= 3;
}

export function hasShiyanNoImmune(fighter) {
  return shiyanTearCount(fighter) >= 4;
}

export function canglanForbidsStatDownClear(fighter) {
  return (fighter?.effects || []).some(
    e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'forbidClearReverseStatDown'
  );
}

// ---------- 龙琰 (4712) ----------
export function longyanIgnoresShield(fighter) {
  return fighter?.monsterId === 4373 && (fighter?.traitState?.['longyan:minglong']?.n ?? 0) > 0;
}

/** 龙琰 (4712 / 1914) 虐龙古咒：每使用第奇数/偶数次属性技时，消除对手回合类/能力提升并附 250 龙/邪灵系伤害。 */
export function runLongyanCurse(self, target, move, state, ctx, {applyDamage = true, onStatUpCleared = null} = {}) {
  if (!self || self.monsterId !== 4712 || self.soul?.id !== 'effectIcon:1914') return false;
  if (Number(move?.Category) !== 4 || (state?.boss ?? 0) !== 0 || self.hp <= 0) return false;
  self.traitState ??= {};
  const cntRec = self.traitState['longyan:statusUsed'] ?? {k: 'counter', a: 0, p: 0, l: 0, b: 0, e: 0, n: 0};
  cntRec.n += 1;
  self.traitState['longyan:statusUsed'] = cntRec;
  if (cntRec.n % 2 === 1) {
    if (target?.hp > 0) ctx.clearRound?.(target);
    if (applyDamage) applyTypedSoulDamage(ctx, target, 250, 15, '虐龙古咒·龙');
  } else {
    if (target?.hp > 0 && !ctx?.blocksClearStatUp?.(target) && clearStageSign(target, 'up')) {
      onStatUpCleared?.();
    }
    if (applyDamage) applyTypedSoulDamage(ctx, target, 250, 19, '虐龙古咒·邪灵');
  }
  return true;
}



export function installMetaB7APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // ===== 怒涛·沧岚 (3740) =====
    canglan1932Entry(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      ctx.addShield?.(ctx.self, 400);
      return true;
    },

    canglan1932Priority(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return 0;
      if ((ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return 1;
      }
      return 0;
    },

    canglan1932ModifyOutgoing(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const w = canglanWaterCount(ctx.self);
      if (w <= 0) return false;
      ctx.outgoingMul *= 1 + 0.25 * w;
      return true;
    },

    canglan1932BeforeSkill(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const shielded = (ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self);
      if (!shielded) return false;
      addEternalWater(ctx.self, 1, ctx.log);
      return true;
    },

    canglan1932AfterSkill(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const shielded = (ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self);
      if (shielded) return false;
      if (ctx.foe && ctx.foe.hp > 0 && ctx.hit !== false) {
        addShiyanTear(ctx.foe, 1, ctx.state, ctx.log);
        return true;
      }
      return false;
    },

    canglan1932BattleEnd(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      const curRound = ctx.state?.round;
      const hitThisRound = curRound != null && (
        ctx.self.lastAttackTakenRound === curRound
        || ctx.self.lastAttackTaken?.r === curRound
      );
      if (hitThisRound) {
        ctx.grantAttackImmune?.(ctx.self, {hits: 1});
      } else {
        const amt = Math.floor(ctx.self.maxHp * 0.25);
        const gained = ctx.heal?.(ctx.self, amt) ?? 0;
        if (gained > 0 && ctx.foe && ctx.foe.hp > 0) {
          const dealt = ctx.damage(ctx.foe, gained, {channel: 'percent', source: ctx.self});
          ctx.log?.(`${ctx.self.name} 未受击恢复 ${gained} 体力并造成 ${dealt} 点百分比伤害`);
        } else {
          ctx.log?.(`${ctx.self.name} 未受击恢复 ${gained} 体力`);
        }
      }
      if (ctx.foe && ctx.foe.hp > 0 && canglanWaterCount(ctx.self) > 0 && shiyanTearCount(ctx.foe) > 0) {
        ctx.foe.effects = (ctx.foe.effects || []).filter(e => e.spec?.op !== 'forbidClearReverseStatDown');
        ctx.foe.effects.push({
          id: 1932, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
          spec: {op: 'forbidClearReverseStatDown'},
        });
        ctx.log?.(`${ctx.foe.name} 2 回合内无法解除或反转能力下降状态`);
      }
      return true;
    },

    canglan1014Entry(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      ctx.addShield?.(ctx.self, 400);
      return true;
    },

    canglan1014Priority(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return 0;
      if ((ctx.self.shield ?? 0) > 0 && !hasShiyanNoShield(ctx.self)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return 1;
      }
      return 0;
    },

    canglan1014ModifyOutgoing(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const stacks = Math.min(4, ctx.self.traitState?.['canglan:1014Amp']?.n ?? 0);
      if (stacks <= 0) return false;
      ctx.outgoingMul *= 1 + 0.25 * stacks;
      return true;
    },

    canglan1014AfterSkill(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      if (![1, 2].includes(ctx.move?.Category)) return false;
      const ts = ensureTs(ctx.self);
      const rec = ts['canglan:1014Amp'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (rec.n < 4) rec.n += 1;
      ts['canglan:1014Amp'] = rec;
      return true;
    },

    canglan1014BattleEnd(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      const curRound = ctx.state?.round;
      const hitThisRound = curRound != null && (
        ctx.self.lastAttackTakenRound === curRound
        || ctx.self.lastAttackTaken?.r === curRound
      );
      if (hitThisRound) {
        ctx.grantAttackImmune?.(ctx.self, {hits: 1});
      } else {
        const gained = ctx.heal?.(ctx.self, 250) ?? 0;
        if (gained > 0 && ctx.foe && ctx.foe.hp > 0) {
          ctx.damage(ctx.foe, gained, {channel: 'fixed', source: ctx.self});
        }
      }
      return true;
    },

    // ===== 乌拉诺斯 (4126) =====
    uranusTurnStart(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const ts = ensureTs(ctx.self);
      const paralyzed = Boolean(ctx.foe?.statuses?.some(s => s.id === 5));
      ts['uranus:paralyzeRound'] = {k: 'counter', a: paralyzed ? 1 : 0, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: paralyzed ? 1 : 0};
      return paralyzed;
    },

    uranusAfterAttack(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const rec = ctx.self.traitState?.['uranus:paralyzeRound'];
      if (!rec || rec.e !== ctx.state?.round || rec.n !== 1) return false;
      if (!ctx.hit || !ctx.foe || ctx.foe.hp <= 0) return false;
      const amt = Math.floor(ctx.foe.maxHp / 3);
      const dealt = ctx.damage(ctx.foe, amt, {channel: 'percent', source: ctx.self});
      ctx.log?.(`${ctx.self.name} 魂印追加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    },

    uranusBattleEnd(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      if (ctx.foe?.statuses?.some(s => s.id === 5)) return false;
      ctx.self.nextPriority = (ctx.self.nextPriority ?? 0) + 1;
      ctx.log?.(`${ctx.self.name} 对手未处于麻痹，下回合所有技能先制 +1`);
      return true;
    },

    uranusEntry(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const ts = ensureTs(ctx.self);
      if (ctx.self._voluntarySwitchIn) {
        delete ctx.self._voluntarySwitchIn;
        ts['uranus:bloodShield'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: 1};
        ctx.log?.(`${ctx.self.name} 主动切换上场，获得「神王血盾」`);
        return true;
      }
      return false;
    },

    uranusKoSwitch(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, ctx.self);
      if (side >= 0 && ctx.state) {
        if (!ctx.state.sideState) ctx.state.sideState = [{}, {}];
        const ss = ctx.state.sideState[side];
        ss.pendingUranusPact = ctx.self.stats.spd;
        ss.pendingUranusShield = true;
        ctx.log?.(`${ctx.self.name} 阵亡退场，己方下只出战精灵获得「神王血契」与「神王血盾」`);
      }
      return true;
    },

    // ===== 龙琰 (4712) =====
    longyanBattleStart(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, ctx.self);
      if (side < 0 || !ctx.state?.teams?.[side]) return false;
      const partners = ctx.state.teams[side].filter(m => m && m.monsterId === 4373);
      if (!partners.length) return false;
      let applied = false;
      for (const f of partners) {
        const ts = ensureTs(f);
        if (ts['longyan:minglong']?.n === 1) continue;
        const oldMax = f.maxHp;
        f.maxHp += 70;
        f.hp = Math.round((f.hp * f.maxHp) / Math.max(1, oldMax));
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
          f.stats[k] = (f.stats[k] ?? 0) + 70;
        }
        ts['longyan:minglong'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
        ctx.log?.(`${ctx.self.name} 与 ${f.name} 缔结「冥龙之契」，${f.name} 全面板 +70 且攻击无视护盾`);
        applied = true;
      }
      return applied;
    },

    longyanEntry(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const ts = ensureTs(ctx.self);
      ts['longyan:statusUsed'] = {k: 'counter', a: 0, p: 0, l: 0, b: 0, e: 0, n: 0};
      delete ts['longyan:prevHp'];
      delete ts['longyan:healEnd'];
      ctx.log?.(`${ctx.self.name} 触发「虐龙古咒」`);
      return true;
    },

    longyanTurnStart(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      const ts = ensureTs(ctx.self);
      const prev = ts['longyan:prevHp'];
      const triggered = Boolean(prev && ctx.self.hp <= prev.a);
      if (triggered) {
        ctx.self.effects.push({id: 48, kind: 'round', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul'});
        ts['longyan:healEnd'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: 1};
        ctx.log?.(`${ctx.self.name} 体力未高于上回合初，本回合免疫异常且回合结束恢复 1/3 体力`);
      } else {
        delete ts['longyan:healEnd'];
      }
      ts['longyan:prevHp'] = {k: 'counter', a: ctx.self.hp, p: 0, l: 0, b: 0, e: ctx.state?.round ?? 0, n: 1};
      return triggered;
    },

    longyanTurnEnd(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      const rec = ctx.self.traitState?.['longyan:healEnd'];
      if (!rec || rec.e !== ctx.state?.round || rec.n !== 1) return false;
      const gained = ctx.heal?.(ctx.self, Math.floor(ctx.self.maxHp / 3)) ?? 0;
      ctx.log?.(`${ctx.self.name} 魂印回合结束恢复 ${gained} 点体力`);
      return gained > 0;
    },


  });
}

export function validateMetaB7APrimitive() {}

registerRule(RULE_CHANNELS.PRIORITY_DELTA, 'b7a:uranusBloodPact',
  ({ fighter, move }) => (move && fighter?.traitState?.['uranus:bloodPact']?.n > 0 && [1, 2].includes(Number(move.Category)) ? 2 : 0),
  { priority: 30 });

