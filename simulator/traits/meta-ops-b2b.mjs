// Meta Top 20 Batch 2B soul primitives: 神觉·米斯蒂克 (1878), 极渊DS-001 (1987), 圣光莫妮卡 (2072), 蓓丽安特 (1844).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {applyChanneledDamage, addStage, STAT_KEYS, typeComponents} from '../effects/ops.mjs';
import {registerOnLeaveHandler} from './spirit-helpers.mjs';

// 圣光莫妮卡：宁界之律 < 5 道下场消失，达到 5 道后层数不再变化（下场保留）
registerOnLeaveHandler('b2b:ningjie', (f) => {
  if (f?.traitState && (f.traitState['counter:ningjie']?.n ?? 0) < 5) {
    delete f.traitState['counter:ningjie'];
  }
});
import {applyStatusResult, STATUS_DEFS} from '../statuses.mjs';
import {addChiyongLock, chiyongLayers, ningjieLayers, qionghuaLayers} from '../effects/meta-batch2b.mjs';
import {hasDs001ResonanceMatch, hasDs001Turbulence} from '../equipment/characteristics.mjs';

export {qionghuaLayers, ningjieLayers};

function isNonSameType(aType, bType, types) {
  if (aType == null || bType == null) return false;
  if (aType === bType) return false;
  const ac = typeComponents(aType, types);
  const bc = typeComponents(bType, types);
  if (ac.length && bc.length) {
    return !ac.some(t => bc.includes(t));
  }
  return true;
}

function parentTypeIds(typeId, types) {
  if (typeId == null || !Array.isArray(types)) return [];
  const comps = typeComponents(typeId, types);
  if (comps.length <= 1) return [typeId];
  const ids = [typeId];
  for (const en of comps) {
    const single = types.find(t => Array.isArray(t.en) && t.en.length === 1 && t.en[0] === en);
    if (single && !ids.includes(single.id)) ids.push(single.id);
  }
  return ids;
}

/** True when side has an alive fighter with 5 layers of 宁界之律 (effectDes 487). */
export function hasSideNingjie5(state, side) {
  if (!state || side < 0) return false;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  return list.some(m => m && m.hp > 0 && ningjieLayers(m) >= 5);
}

/** 圣光莫妮卡 琼华之庇 (effectDes 488): 每有 1 个 0-PP 技能，攻击伤害额外 +8%。 */
export function qionghuaOutgoingMul(fighter) {
  if (qionghuaLayers(fighter) <= 0) return 1;
  const zeros = (fighter.moves || []).filter(m => (m.pp ?? 0) === 0).length;
  return zeros > 0 ? 1 + zeros * 0.08 : 1;
}

/** 琼华之庇：每个 0-PP 技能额外减伤 8%，至多 40%。 */
export function qionghuaIncomingMul(fighter) {
  if (qionghuaLayers(fighter) <= 0) return 1;
  const zeros = (fighter.moves || []).filter(m => (m.pp ?? 0) === 0).length;
  return 1 - Math.min(5, zeros) * 0.08;
}

/** 圣光莫妮卡 最优系别 (effectDes 487 / 489)：攻方取最高、守方取最低，双方冲突时按当前系别计算。 */
export function applyNingjieOptimalEffectiveness(baseFactor, effectiveMoveType, self, target, side, state, data, strike, strikeEffectivenessFn) {
  const atkHasAura = self?.effects?.some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'ningjieOptimalType');
  const atkOptimal = Boolean(atkHasAura);
  const defOptimal = hasSideNingjie5(state, 1 - side);
  if (atkOptimal && defOptimal) return baseFactor;
  const types = data?.types;
  if (atkOptimal) {
    let best = baseFactor;
    const candidates = [...parentTypeIds(target.type, types)];
    if (atkHasAura) {
      const lastSlot = state?.sideState?.[1 - side]?.lastOutSlot;
      const lastFoe = lastSlot != null ? state?.teams?.[1 - side]?.[lastSlot] : null;
      if (lastFoe) {
        for (const tid of parentTypeIds(lastFoe.type, types)) {
          if (!candidates.includes(tid)) candidates.push(tid);
        }
      }
    }
    for (const tid of candidates) {
      const alt = strikeEffectivenessFn(strike, effectiveMoveType, tid, data);
      if (alt > best) best = alt;
    }
    return best;
  }
  if (defOptimal) {
    let lowest = baseFactor;
    for (const tid of parentTypeIds(target.type, types)) {
      const alt = strikeEffectivenessFn(strike, effectiveMoveType, tid, data);
      if (alt < lowest) lowest = alt;
    }
    return lowest;
  }
  return baseFactor;
}

/** 神觉·米斯蒂克 (1878) & 蚩庸之锁 (277): 判断攻击方当次攻击技能是否被阻断附加异常状态与能力下降。 */
export function mysticBlocksAttackSideDebuff(attacker, foe) {
  if (!attacker) return false;
  const hasEntrySeal = (attacker.effects || []).some(
    e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'blockAttackStatusAndStatDown',
  );
  if (hasEntrySeal) return true;
  return chiyongLayers(attacker) > 0 && foe?.monsterId !== 4676;
}

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

/** Check if 圣光莫妮卡 宁界之律 blocks status (25% per stack, up to 100% at 4+ stacks). */
export function metaBatch2BBlocks(holder, kind, random, ctxLog) {
  if (kind === 'status' && holder?.traitState) {
    const layers = ningjieLayers(holder);
    if (layers > 0) {
      const chance = Math.min(100, layers * 25);
      if (chance >= 100 || (typeof random === 'function' && random() * 100 < chance)) {
        ctxLog?.(`${holder.name} 宁界之律（${layers} 道）免疫了本次异常状态`);
        return true;
      }
    }
  }
  return false;
}

export function installMetaB2BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 神觉·米斯蒂克 (1878) ===================
    mysticEntry(_node, ctx) {
      if (ctx.approx || !ctx.foe) return false;
      ctx.foe.effects.push({
        id: 1878, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
        spec: {op: 'blockStatus', chance: 100},
      });
      ctx.foe.effects.push({
        id: 1878, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
        spec: {op: 'blockAttackStatusAndStatDown'},
      });
      ensureTs(ctx.self)['mystic:enteredRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      ctx.log(`${ctx.self.name} 登场：${ctx.foe.name} 2 回合内属性技能无效且攻击技能无法附加异常与能力下降`);
      return true;
    },

    mysticTurnStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const roundNum = ctx.state?.round ?? 0;
      const ent = st['mystic:enteredRound'];
      if (ent?.a === 1 && (ent.b === roundNum || ent.b === roundNum - 1)) {
        ent.a = 0;
        const foeMove = ctx.foeMove;
        if (!foeMove || foeMove.item || foeMove.switch != null) {
          st['mystic:foeNoSkill'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
        }
      }
      return true;
    },

    mysticBeforeFoeSkill(_node, ctx) {
      if (ctx.approx || !ctx.foe || !ctx.move || ctx.move.item || ctx.move.switch != null) return false;
      const pool = [...STAT_KEYS];
      let dropped = false;
      for (let i = 0; i < 2 && pool.length; i++) {
        const j = Math.floor(ctx.random() * pool.length);
        const k = pool.splice(j, 1)[0];
        if (ctx.canStage?.(ctx.foe, -1) !== false) {
          addStage(ctx.foe, k, -1);
          dropped = true;
        }
      }
      if (!dropped) {
        const st = ensureTs(ctx.self);
        st['mystic:halfDmgRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
        ctx.log(`${ctx.self.name} 弱化未触发，当回合受到伤害减少 50%`);
        const cat = Number(ctx.move.Category);
        if (cat === 1 || cat === 2) {
          ctx.self.effects.push({
            id: 1878, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
            spec: {op: 'priority', a: 1},
          });
          ctx.self.effects.push({
            id: 1878, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
            spec: {op: 'sure', allSkills: true},
          });
          ctx.log(`${ctx.self.name} 下回合全技能先制+1 且必定命中`);
        } else if (cat === 4) {
          const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / 3), 'percent');
          ctx.foe.effects.push({
            id: 1878, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'target', origin: 'soul',
            spec: {op: 'incomingMul', pct: 100, kind: 'attack'},
          });
          ctx.log(`${ctx.self.name} 附加 ${dealt} 点百分比伤害且 ${ctx.foe.name} 下次受攻伤提升 100%`);
        }
      }
      return true;
    },

    mysticHalfDamage(_node, ctx) {
      if (ctx.self.traitState?.['mystic:halfDmgRound']?.b === (ctx.state?.round ?? 0)) {
        ctx.incomingMul *= 0.5;
        return true;
      }
      return false;
    },

    mysticTurnEnd(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const mark = ctx.self.traitState?.['mystic:foeNoSkill'];
      if (mark?.a === 1 && mark.b === (ctx.state?.round ?? 0)) {
        mark.a = 0;
        addChiyongLock(ctx.foe, 2, ctx.log);
        return true;
      }
      return false;
    },

    // =================== 极渊DS-001 (1987) ===================
    ds001Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      // 算力共振临时体力上限直到下场；若上次离场未清则重新登场时回退
      const prevRes = st['ds:resonance'];
      if (prevRes?.a === 1 && prevRes.n > 0) {
        ctx.self.maxHp = Math.max(1, ctx.self.maxHp - prevRes.n);
        ctx.self.hp = Math.min(ctx.self.hp, ctx.self.maxHp);
      }
      delete st['ds:resonance'];
      st['ds:compute'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 100};
      st['ds:limit'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      ctx.log(`${ctx.self.name} 登场获得 100 点算力并进入算力限制`);
      return true;
    },

    ds001TurnStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const comp = st['ds:compute'];
      if (!comp || comp.n < 50) return false;
      comp.n -= 50;
      st['ds:turbulence'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      ctx.log(`${ctx.self.name} 消耗 50 点算力触发「算力乱流」（剩余 ${comp.n} 点）`);
      // 算力共振（effectDes 295）：若对方与自身均拥有算力限制中的同一特性（瞬杀/回神/顽强），
      // 本次在场解除自身的算力限制并增加最大体力 10% 的临时体力上限直到下场
      if (st['ds:resonance']?.a !== 1 && hasDs001ResonanceMatch(ctx.self, ctx.state, ctx.side)) {
        st['ds:limit'] = {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0};
        const bonus = Math.floor(ctx.self.maxHp * 0.1);
        if (bonus > 0) ctx.self.maxHp += bonus;
        st['ds:resonance'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: bonus};
        ctx.log(`${ctx.self.name} 触发「算力共振」：解除算力限制并增加 ${bonus} 点临时体力上限`);
      }
      return true;
    },

    ds001TurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const chance = hasDs001Turbulence(ctx.self, ctx.state) ? 100 : 20;
      let anyHit = false;
      if (ctx.random() * 100 < chance) {
        ctx.self.statuses = [];
        anyHit = true;
      }
      if (ctx.random() * 100 < chance) {
        for (const sl of ctx.self.moves || []) if ((sl.maxPp ?? 0) > 0) sl.pp = Math.min(sl.maxPp, sl.pp + 1);
        anyHit = true;
      }
      if (ctx.random() * 100 < chance && ctx.foe?.moves?.length) {
        for (const sl of ctx.foe.moves) sl.pp = Math.max(0, sl.pp - 1);
        anyHit = true;
      }
      if (ctx.random() * 100 < chance) {
        for (const k of STAT_KEYS) addStage(ctx.self, k, 1);
        anyHit = true;
      }
      if (ctx.random() * 100 < chance) {
        const g = ctx.heal(ctx.self, 200);
        if (g > 0 && ctx.foe?.hp > 0) applyChanneledDamage(ctx, ctx.foe, g, 'percent');
        anyHit = true;
      }
      if (anyHit) {
        ctx.log(`${ctx.self.name} 回合结束触发算力五重收益（${chance}%）`);
      } else {
        const comp = st['ds:compute'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        comp.n += 20;
        st['ds:compute'] = comp;
        ctx.log(`${ctx.self.name} 未触发收益，获得 20 点算力（当前 ${comp.n}）`);
      }
      return true;
    },

    // =================== 圣光莫妮卡 (2072) ===================
    monicaEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const rec = st['counter:ningjie'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (rec.n < 5) rec.n = Math.min(5, rec.n + 4);
      st['counter:ningjie'] = rec;
      ctx.log(`${ctx.self.name} 出战获得 4 道宁界之律（当前 ${rec.n} 道）`);
      // 若己方上只在场精灵有 0-PP 技能，消耗自身对应位置 PP 为其补满并挂琼华之庇
      const side = ctx.state?.fighters?.indexOf(ctx.self);
      const lastSlot = side >= 0 ? ctx.state?.sideState?.[side]?.lastOutSlot : null;
      const prevMate = lastSlot != null ? ctx.state?.teams?.[side]?.[lastSlot] : null;
      if (prevMate && prevMate !== ctx.self && prevMate.hp > 0) {
        let restoredAny = false;
        for (let m = 0; m < Math.min(prevMate.moves.length, ctx.self.moves.length); m++) {
          if (prevMate.moves[m].pp === 0 && (prevMate.moves[m].maxPp ?? 0) > 0) {
            prevMate.moves[m].pp = prevMate.moves[m].maxPp;
            ctx.self.moves[m].pp = 0;
            restoredAny = true;
          }
        }
        if (restoredAny) {
          const pSt = ensureTs(prevMate);
          const qh = pSt['counter:qionghua'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
          qh.n = Math.min(4, qh.n + 1);
          pSt['counter:qionghua'] = qh;
          ctx.log(`${ctx.self.name} 为 ${prevMate.name} 恢复 0-PP 技能并附加 1 道琼华之庇`);
        }
      }
      return true;
    },

    monicaPrio(_node, ctx) {
      const n = ningjieLayers(ctx.self);
      if (n > 0 && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.priorityAdd += n;
        return true;
      }
      return false;
    },

    monicaIncoming(_node, ctx) {
      const n = ningjieLayers(ctx.self);
      if (n <= 0) return false;
      // 每道受到的攻击伤害减少 8%（加算减伤）
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + n * 8;
      // 每道 25% 概率免疫对手非同系攻击技能（比较对手技能系别与对手精灵当前系别，双属性父系别亦算非同系；可被穿盔/挡伤失效穿透）
      if (!ctx.ignoreAttackImmune && !ctx.damageSuppress && ctx.foe && ctx.move?.Type != null && ctx.foe.type != null
          && Number(ctx.move.Type) !== Number(ctx.foe.type)) {
        const chance = Math.min(100, n * 25);
        if (chance >= 100 || ctx.random() * 100 < chance) {
          ctx.incomingMul = 0;
          ctx.log?.(`${ctx.self.name} 宁界之律（${n} 道）免疫了非同系攻击`);
        }
      }
      return true;
    },

    monicaTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const n = ningjieLayers(ctx.self);
      if (n <= 0) return false;
      const bonus = n >= 5 ? 1 : 0;
      const foeMove = ctx.foeMove;
      if ((!foeMove || foeMove.item || foeMove.switch != null) && ctx.foe?.hp > 0) {
        if (n < 5) ctx.self.traitState['counter:ningjie'].n = Math.max(0, n - 1);
        if (applyStatusResult(ctx.foe, 25, 2 + bonus, ctx.log, ctx.self, ctx.random).succeeded) return true;
        ctx.self.effects.push({
          id: 2072, kind: 'turn', turns: 2 + bonus, hits: null, shield: null, bind: 'self', origin: 'soul',
          spec: {op: 'ningjieOptimalType'},
        });
      }
      return true;
    },

    // =================== 蓓丽安特 (1844) ===================
    belianteEntry(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      if (!ss.starKeeper) {
        // 战斗开始记录自身最高控制类异常抗性项（读取 resistance.primary，默认睡眠 id 8）
        let recId = 8;
        const primName = ctx.self.resistance?.primary;
        if (primName) {
          const found = Object.entries(STATUS_DEFS).find(([, def]) => def?.name === primName);
          if (found) recId = Number(found[0]);
        }
        ss.starKeeper = {active: false, recordedStatusId: recId, energy: 0};
        ctx.self._starConvertStatus = recId;
        ctx.log(`${ctx.self.name} 战斗开始开启「星执」（记录控制类异常：${STATUS_DEFS[recId]?.name ?? '睡眠'}）`);
      }
      return true;
    },

    belianteOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0 || !ctx.state) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      const energy = ctx.self.maxHp;
      ctx.self.vanished = true;
      ss.starKeeper = {
        active: true,
        recordedStatusId: ss.starKeeper?.recordedStatusId ?? 8,
        energy,
      };
      ctx.log(`${ctx.self.name} 被击败，解放星执化身为「星执者」（初始能量 ${energy}）`);
      return true;
    },
  });
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b2b:blocks',
  ({ fighter, random }) => metaBatch2BBlocks(fighter, 'status', random), { priority: 20 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b2b:blocks',
  ({ fighter, random }) => metaBatch2BBlocks(fighter, 'statDown', random), { priority: 30 });
