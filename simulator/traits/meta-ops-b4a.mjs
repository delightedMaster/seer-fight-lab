// Meta Top 30 Batch 4A soul primitives:
// 帝录天锋 (2090), 帝皇铠甲 (2125), 魂帝·天循道 (1620), 圣灵守护奥斯卡 (1030), 魔灵王·斯摩亚蒂 (847).
import {applyChanneledDamage, applyOutgoingAmp, clearStageSign, addStage} from '../effects/ops.mjs';
import {applyStatusResult} from '../statuses.mjs';
import {wuxingMarkCount, grantWuxingMark} from '../effects/meta-batch4a.mjs';
import {executeInstantKill} from './meta-ops-b4b.mjs';

export const WUXING_MARKS = Object.freeze({
  JIN: '金之肃革',
  MU: '木之伸曲',
  SHUI: '水之掩藏',
  HUOTU: '火土之烈岩',
});

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function teamOf(state, side) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side];
  const f = state?.fighters?.[side];
  return f ? [f] : [];
}

function hasSoulOp(f, opName) {
  return Boolean(f?.traits?.some(r => r?.op === opName || r?.then?.some?.(a => a?.op === opName)));
}

// =================== 帝皇铠甲 (2125) 五行印记 Helpers ===================

export function hasEmperorArmorInBag(state, side) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0) return false;
  return teamOf(state, side).some(
    f => f && f.monsterId === 4930 && !f.vanished && hasSoulOp(f, 'emperorArmorEntry'),
  );
}

export function hasWuxingMark(state, side, markName) {
  if (!state || side < 0) return false;
  return (state.sideState?.[side]?.wuxing?.[markName] ?? 0) > 0;
}

export function hasHuotuMark(state, side) {
  return hasWuxingMark(state, side, WUXING_MARKS.HUOTU);
}

export function syncWuxingFlags(state) {
  if (!state?.fighters) return;
  for (let s = 0; s < 2; s++) {
    const f = state.fighters[s];
    if (f) f._huotuActive = hasHuotuMark(state, s);
  }
}

export function snapshotWuxingTurns(state) {
  const snap = [{}, {}];
  for (let s = 0; s < 2; s++) {
    const wx = state?.sideState?.[s]?.wuxing;
    if (wx) snap[s] = {...wx};
  }
  return snap;
}

export function tickWuxingTurns(state, preRoundSnap, log) {
  if (!state?.sideState) return;
  for (let s = 0; s < 2; s++) {
    const wx = state.sideState[s]?.wuxing;
    if (!wx) continue;
    for (const key of Object.keys(wx)) {
      const cur = wx[key] ?? 0;
      const pre = preRoundSnap?.[s]?.[key] ?? 0;
      if (cur > 0 && pre > 0 && cur <= pre) {
        wx[key] = cur - 1;
        if (wx[key] <= 0) {
          delete wx[key];
          log?.(`五行印记「${key}」已结束`);
        }
      }
    }
  }
  syncWuxingFlags(state);
}

/** 金之肃革 (550)：自身位于出战背包时己方被清PP附加5回合金之肃革；金之肃革生效时清PP保留5点PP。 */
export function applyJinWuxingPpKeep(state, target, slot, log) {
  if (!state || !target || !slot || !(slot.pp > 0) || (state.boss ?? 0) !== 0) return 0;
  const side = findSide(state, target);
  if (side < 0) return 0;
  if (hasEmperorArmorInBag(state, side)) {
    grantWuxingMark(state, side, WUXING_MARKS.JIN, 5, log);
  }
  if (hasWuxingMark(state, side, WUXING_MARKS.JIN)) {
    return Math.min(slot.pp, 5);
  }
  return 0;
}

/** 木之伸曲 (551)：对方执行概率≤50%异常附加效果时为对方附加5回合木之伸曲；受木之伸曲影响无法附加概率≤50%异常。 */
export function onStatusChanceEmperorArmor(state, attacker, victim, chancePct, log) {
  if (!state || (state.boss ?? 0) !== 0 || !attacker || !victim || attacker === victim) {
    return {blocked: false};
  }
  if (!(chancePct <= 50)) return {blocked: false};
  const attSide = findSide(state, attacker);
  const vicSide = findSide(state, victim);
  if (attSide < 0 || vicSide < 0 || attSide === vicSide) return {blocked: false};
  if (hasEmperorArmorInBag(state, vicSide)) {
    grantWuxingMark(state, attSide, WUXING_MARKS.MU, 5, log);
  }
  if (hasWuxingMark(state, attSide, WUXING_MARKS.MU)) {
    log?.(`${attacker.name} 受「${WUXING_MARKS.MU}」影响，无法附加概率不高于 50% 的异常状态`);
    return {blocked: true};
  }
  return {blocked: false};
}

/** 水之掩藏 (552)：对方场下精灵指定场上精灵为效果目标时为其附加5回合水之掩藏；己方场下指定己方在场时将其取消。 */
export function checkOffFieldTargetOnField(state, sourceSide, targetSide, log) {
  if (!state || (state.boss ?? 0) !== 0 || sourceSide < 0 || targetSide < 0) return false;
  const oppSide = 1 - sourceSide;
  if (hasEmperorArmorInBag(state, oppSide)) {
    grantWuxingMark(state, sourceSide, WUXING_MARKS.SHUI, 5, log);
  }
  if (sourceSide === targetSide && hasWuxingMark(state, sourceSide, WUXING_MARKS.SHUI)) {
    log?.(`受「${WUXING_MARKS.SHUI}」影响，己方场下精灵指定己方在场精灵的效果被取消`);
    return true;
  }
  return false;
}

/** 火土之烈岩 (553)：己方攻击伤害因免疫、减少归0时为己方附加5回合火土之烈岩。 */
export function onAttackDamageZeroedByDefense(state, attackerSide, log) {
  if (!state || (state.boss ?? 0) !== 0 || attackerSide < 0) return false;
  if (!hasEmperorArmorInBag(state, attackerSide)) return false;
  grantWuxingMark(state, attackerSide, WUXING_MARKS.HUOTU, 5, log);
  syncWuxingFlags(state);
  return true;
}

// =================== 魂帝·天循道 (1620 / 2526 咽咎尸骸) Helpers ===================

function hasYanjiuMove(fighter, data = null) {
  if (!fighter || fighter.monsterId !== 3847) return false;
  return (fighter.moves || []).some(sl => {
    if (sl.id === 38455) return true;
    const mv = data?.moves?.find?.(m => m.ID === sl.id);
    return Boolean(mv?.SideEffect?.includes?.(2526));
  });
}

export function yanjiuCount(fighter) {
  return Math.max(0, fighter?.traitState?.['counter:yanjiu']?.n ?? 0);
}

export function recordHundiTypeStrip(self, strippedSingleCount, log) {
  if (!self || !(strippedSingleCount > 0) || yanjiuCount(self) <= 0) return 0;
  const st = ensureTs(self);
  const rec = st['counter:yanjiuBonus'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
  const add = strippedSingleCount * 50;
  rec.n += add;
  st['counter:yanjiuBonus'] = rec;
  log?.(`${self.name}「咽咎尸骸」响应系别剥离，咒骸魂契本场伤害 +${add}（累计 +${rec.n}）`);
  return rec.n;
}

export function getYanjiuContractBonus(self) {
  return Math.max(0, self?.traitState?.['counter:yanjiuBonus']?.n ?? 0);
}

function summonYanjiu(self, delta, log, reason = '') {
  const st = ensureTs(self);
  const rec = st['counter:yanjiu'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
  rec.n += delta;
  st['counter:yanjiu'] = rec;
  log?.(`${self.name} ${reason ? reason + '，' : ''}召唤 ${delta} 具「咽咎尸骸」（当前 ${rec.n} 具）`);
  return rec.n;
}

function triggerDiluEntryEffects(ctx, count) {
  const self = ctx.self;
  const foe = ctx.foe;
  const n = Math.min(6, Math.max(0, count));
  if (n >= 1) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'damageCap', max: Math.max(1, Math.floor(self.maxHp * 0.25))}});
  }
  if (n >= 2) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'outgoingMul', a: 2, attacksOnly: true}});
  }
  if (n >= 3) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'critImmune'}});
  }
  if (n >= 4 && foe) {
    foe.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: {op: 'healReduce', pct: 50}});
  }
  if (n >= 5) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'turnEndDrainAllFoePp', amount: 1}});
  }
  if (n >= 6) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'pinkOutgoingAmp', pct: 30}});
  }
  if (n > 0) ctx.log(`${self.name} 触发第 ${n} 阶登场效果（持续 2 回合）`);
}

export function installMetaB4APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 帝录天锋 (2090) ===================
    diluEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const ent = st['dilu:entries'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
      ent.n += 1;
      st['dilu:entries'] = ent;
      const trig = st['dilu:triggers'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
      // 若触发次数为 6 次，则登场时无法触发上述效果
      if (trig.n !== 6) {
        triggerDiluEntryEffects(ctx, ent.n);
        trig.n += 1;
        st['dilu:triggers'] = trig;
      } else {
        ctx.log(`${ctx.self.name} 登场效果已触发 6 次，本次登场无法触发`);
      }
      return true;
    },

    diluTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.self.hp * 2 > ctx.self.maxHp && ctx.foe?.hp > 0) {
        let dropped = false;
        for (const k of ['atk', 'spAtk', 'spd']) {
          if (ctx.canStage?.(ctx.foe, -1) !== false && addStage(ctx.foe, k, -1)) dropped = true;
        }
        if (!dropped) {
          const ent = st['dilu:entries']?.n ?? 1;
          const trig = st['dilu:triggers'] ?? {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0};
          // 回合开始补偿重新触发不受 6 次登场锁限制，且触发次数 +1（可突破 6 次解锁后续登场）
          triggerDiluEntryEffects(ctx, ent);
          trig.n += 1;
          st['dilu:triggers'] = trig;
          if (ctx.self.statuses?.length) ctx.self.statuses = [];
        }
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['dilu:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      st['dilu:highDmg'] = {k: 'mark', a: 0, p: 0, l: 0, b: -1, e: 0};
      return true;
    },

    diluIncoming(_node, ctx) {
      const capFx = (ctx.self.effects || []).find(
        e => !e.delay && (e.turns == null || e.turns > 0) && e.id === 2090 && e.spec?.op === 'damageCap' && e.spec.max > 0,
      );
      if (capFx) {
        ctx.damageCap = Math.min(ctx.damageCap ?? Infinity, capFx.spec.max);
        return true;
      }
      return false;
    },

    diluPrio(_node, ctx) {
      if (ctx.self.traitState?.['dilu:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    diluPower(_node, ctx) {
      if (ctx.self.traitState?.['dilu:lowHp']?.b === (ctx.state?.round ?? 0) && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.outgoingMul *= 2;
        return true;
      }
      return false;
    },

    diluAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.dealt > 300) {
        st['dilu:highDmg'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
        const amt = Math.floor(ctx.foe.maxHp / 3);
        const d = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
      } else if (ctx.dealt === 0 && st['dilu:lowHp']?.b === round) {
        const d = applyChanneledDamage(ctx, ctx.foe, ctx.foe.hp, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        ctx.log(`${ctx.self.name} 低血 0 攻伤触发反吸 ${d} 点体力`);
      }
      return true;
    },

    diluTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const round = ctx.state?.round ?? 0;
      let fired = false;
      // 5 阶登场效果：每回合结束吸取对手所有技能 1 点 PP 值
      const ppDrainFx = (ctx.self.effects || []).find(
        e => !e.delay && (e.turns == null || e.turns > 0) && e.id === 2090 && e.spec?.op === 'turnEndDrainAllFoePp',
      );
      if (ppDrainFx && ctx.foe?.hp > 0) {
        const amt = ppDrainFx.spec.amount ?? 1;
        for (const sl of ctx.foe.moves || []) {
          if (sl.pp > 0) sl.pp = Math.max(0, sl.pp - amt);
        }
        for (const sl of ctx.self.moves || []) {
          if (sl.maxPp != null) sl.pp = Math.min(sl.maxPp, sl.pp + amt);
        }
        ctx.log(`${ctx.self.name} 第 5 阶登场效果触发，吸取对手所有技能 ${amt} 点 PP`);
        fired = true;
      }
      if (ctx.self.traitState?.['dilu:highDmg']?.b !== round) {
        addStage(ctx.self, 'spAtk', 1);
        addStage(ctx.self, 'spd', 1);
        ctx.log(`${ctx.self.name} 本回合未造成高于 300 攻伤，特攻+1、速度+1`);
        fired = true;
      }
      return fired;
    },

    // =================== 帝皇铠甲 (2125) ===================
    emperorArmorEntry(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const foeSide = 1 - side;
      // 附加前检查场上是否已存在五行印记
      const beforeTotal = wuxingMarkCount(ctx.state);
      const targets = [
        [side, WUXING_MARKS.JIN],
        [side, WUXING_MARKS.HUOTU],
        [foeSide, WUXING_MARKS.MU],
        [foeSide, WUXING_MARKS.SHUI],
      ];
      let added = 0;
      for (const [s, name] of targets) {
        if (!hasWuxingMark(ctx.state, s, name)) added++;
        grantWuxingMark(ctx.state, s, name, 5, ctx.log);
      }
      syncWuxingFlags(ctx.state);

      // 若附加前场上存在五行印记，则场上每增加 1 种执行前 n 项：消对手回合、消对手强化、解自身异常
      if (beforeTotal > 0 && added > 0) {
        const n = Math.min(3, added);
        const statusPool = [5, 13, 16, 20, 9]; // 麻痹/感染/冰封/焚烬/石化
        let failedClears = 0;
        let failedStatuses = 0;
        for (let i = 0; i < n; i++) {
          let cleared = false;
          if (i === 0 && ctx.foe) cleared = (ctx.clearRound?.(ctx.foe)?.cleared ?? 0) > 0;
          else if (i === 1 && ctx.foe) cleared = clearStageSign(ctx.foe, 'up');
          else if (i === 2 && ctx.self.statuses?.length) { ctx.self.statuses = []; cleared = true; }

          if (cleared && ctx.foe?.hp > 0) {
            const pickIdx = Math.floor(ctx.random() * statusPool.length);
            const sid = statusPool.splice(pickIdx, 1)[0];
            const blocked = ctx.blocksStatus?.(ctx.foe, sid);
            const r = blocked ? {succeeded: false} : applyStatusResult(ctx.foe, sid, null, ctx.log, ctx.self, ctx.random);
            if (!r.succeeded) failedStatuses++;
          } else {
            failedClears++;
          }
        }
        if (failedClears > 0) {
          const healAmt = failedClears * 100;
          ctx.heal(ctx.self, healAmt);
          ctx.log(`${ctx.self.name} 登场有 ${failedClears} 项消除未成功，恢复 ${healAmt} 点体力`);
        }
        if (failedStatuses > 0 && ctx.foe?.hp > 0) {
          ctx.foe.effects.push({id: 2125, kind: 'turn', turns: failedStatuses, hits: null, shield: null, bind: 'target', spec: {op: 'blockAttack'}});
          ctx.foe.effects.push({id: 2125, kind: 'turn', turns: failedStatuses, hits: null, shield: null, bind: 'target', spec: {op: 'blockStatus', chance: 100}});
          ctx.log(`${ctx.self.name} 登场有 ${failedStatuses} 种异常未触发，令 ${ctx.foe.name} ${failedStatuses} 回合技能无效`);
        }
      }
      return true;
    },

    emperorArmorTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      if (st['armor:koHeal']?.a === 1) {
        const frac = st['armor:koHeal'].n || 1;
        st['armor:koHeal'].a = 0;
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / Math.max(1, frac)));
        st['armor:lastHeal'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: g};
        ctx.log(`${ctx.self.name} 击败回血触发，恢复 ${g} 点体力`);
        return true;
      }
      return false;
    },

    // =================== 魂帝·天循道 (1620 / 2526 咽咎尸骸) ===================
    hundiBattleStart(_node, ctx) {
      if (ctx.approx || !hasYanjiuMove(ctx.self, ctx.data)) return false;
      const st = ensureTs(ctx.self);
      if (st['once:hundiYanjiuStart']) return false;
      st['once:hundiYanjiuStart'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      summonYanjiu(ctx.self, 1, ctx.log, '战斗开始');
      return true;
    },

    hundiEntry(_node, ctx) {
      if (ctx.approx || !ctx.state?.teams || !hasYanjiuMove(ctx.self, ctx.data)) return false;
      // 自身登场时，令双方 1 只阵亡精灵消逝以召唤 1 具咽咎尸骸
      for (const s of [0, 1]) {
        const dead = ctx.state.teams[s]?.find(m => m && m.hp <= 0 && !m.vanished);
        if (dead) {
          dead.vanished = true;
          summonYanjiu(ctx.self, 1, ctx.log, `令阵亡的 ${dead.name} 消逝`);
          return true;
        }
      }
      return false;
    },

    hundiTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if ((ctx.foe?.statuses?.length ?? 0) > 0) {
        st['hundi:foeStatusDrain'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    hundiPrio(_node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:lowHitBoost']?.b === round) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    hundiOutgoing(_node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:lowHitBoost']?.b === round) {
        applyOutgoingAmp(ctx, 100, {extra: false});
        return true;
      }
      return false;
    },

    hundiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.hit || !ctx.foe || ctx.foe.hp <= 0) return false;
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:foeStatusDrain']?.b === round) {
        const d = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / 3), 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        ctx.log(`${ctx.self.name} 命中异常对手，吸取 ${d} 点体力`);
        return true;
      }
      return false;
    },

    hundiAfterSkill(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const count = yanjiuCount(ctx.self);
      if (count <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      let fired = false;
      // 咽咎尸骸 (effectDes 530)：魂帝每回合首次造成致死伤害时，所有能力值提升 50 点
      const dealtLethal = !ctx.koEffectsBlocked && ctx.targetHpBefore > 0
        && (ctx.foe?.hp <= 0 || (ctx.strikeDamage ?? ctx.dealt ?? 0) >= ctx.targetHpBefore);
      if (dealtLethal && st['hundi:lethalBoostRound']?.b !== round) {
        st['hundi:lethalBoostRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) ctx.self.stats[k] += 50;
        ctx.self.maxHp += 50;
        ctx.self.hp += 50;
        ctx.log(`${ctx.self.name}「咽咎尸骸」响应本回合首次致死伤害，所有能力值提升 50 点`);
        fired = true;
      }
      // 咽咎尸骸 (effectDes 530)：魂帝行动阶段结束时，若对手所处的异常状态达到 6 种，则消耗 1 具并秒杀对手
      if (ctx.foe?.hp > 0 && (ctx.foe.statuses?.length ?? 0) >= 6 && yanjiuCount(ctx.self) > 0) {
        st['counter:yanjiu'].n -= 1;
        ctx.log(`${ctx.self.name} 消耗 1 具「咽咎尸骸」（剩余 ${st['counter:yanjiu'].n} 具），对身处 ${ctx.foe.statuses.length} 种异常的 ${ctx.foe.name} 触发秒杀！`);
        if (ctx.instantKill) ctx.instantKill(ctx.foe);
        else executeInstantKill(ctx.state, ctx.self, ctx.foe, ctx.log);
        fired = true;
      }
      return fired;
    },

    hundiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.dealt > 300) {
        ctx.clearRound?.(ctx.foe);
        const ref = applyChanneledDamage(ctx, ctx.foe, ctx.dealt, 'percent');
        if (!ctx.blocksStatus?.(ctx.foe, 6)) {
          applyStatusResult(ctx.foe, 6, null, ctx.log, ctx.self, ctx.random); // 疲惫
        }
        ctx.log(`${ctx.self.name} 受高伤反制：消回合、反弹 ${ref} 粉伤并尝试令对手疲惫`);
      } else if (ctx.dealt < 300) {
        st['hundi:lowHitBoost'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    // =================== 圣灵守护奥斯卡 (740 / 1030) ===================
    oscarTurnStart(node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const has2125 = ctx.self.moves?.some(m => m.id === 37198);
      const prevGuar = st['oscar:guaranteeBlock'];
      const guarActive = prevGuar?.a === 1 && (!node.nextRoundOnly || prevGuar.b === round);
      const guaranteed = has2125 || guarActive;
      const chance = guaranteed ? 100 : 50;
      if (ctx.random() * 100 < chance) {
        st['oscar:guaranteeBlock'] = {k: 'mark', a: 0, p: 0, l: 0, b: 0, e: 0};
        ctx.foe.effects.push({
          id: node.soulId ?? 1030, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul',
          spec: {op: 'blockStatus', chance: 100},
        });
      } else {
        st['oscar:guaranteeBlock'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    oscarOutgoing(node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['oscar:doubleNext']?.b === round) {
        const ampPct = node.ampPct ?? 100;
        ctx.outgoingMul *= 1 + ampPct / 100;
        return true;
      }
      return false;
    },

    oscarAfterAttack(_node, ctx) {
      if (ctx.approx || !(ctx.dealt > 0) || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const pct = st['oscar:doubleNext']?.b === round ? 1.0 : 0.5;
      const g = ctx.heal(ctx.self, Math.floor(ctx.dealt * pct));
      if (g < 300) {
        st['oscar:doubleNext'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    // =================== 魔灵王·斯摩亚蒂 (847) ===================
    molingEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (st['once:molingEntry']) return false;
      st['once:molingEntry'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      // 首次出战登场：无效对手下次攻击技能（不可穿盔，走 blockAttack actsOn:'foe'）
      ctx.self.effects.push({
        id: 847, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
        spec: {op: 'blockAttack', actsOn: 'foe', left: 1},
      });
      const cleared = ctx.foe ? (ctx.clearRound?.(ctx.foe)?.cleared ?? 0) > 0 : false;
      if (cleared) {
        st['moling:entryFear'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
      }
      return true;
    },

    molingTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (st['moling:entryFear']?.a === 1) {
        st['moling:entryFear'].a = 0;
        if (ctx.foe?.hp > 0) applyStatusResult(ctx.foe, 7, null, ctx.log, ctx.self, ctx.random); // 害怕
      }
      if (ctx.self.hp * 2 > ctx.self.maxHp) {
        ctx.self.effects.push({
          id: 847, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
          spec: {op: 'lockRound'},
        });
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['moling:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    molingPrio(_node, ctx) {
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    molingTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 3));
        ctx.log(`${ctx.self.name} 低血回合末恢复 ${g} 点体力`);
        return true;
      }
      return false;
    },
  });
}
