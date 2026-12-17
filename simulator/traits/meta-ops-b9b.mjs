// Meta Batch 9B soul primitives:
// 赤胆游龙·赵云 (4421 / effectIcon:1638), 狂沙之主·萨特进阶 (4354 / effectIcon:2079), 圣谕邪魇 (4554 / effectIcon:1764).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {pickObservedStageKeys} from '../kernel/observed-reconcile.mjs';
import {STAT_KEYS, addStage, applyChanneledDamage, hasStatUp, hasStatDown} from '../effects/ops.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

registerStayStateKeys([
  'sate:dust', 'sate:lastFoeCat', 'sate:imm1', 'sate:highHpCapRound', 'sate:lowHpPrioRound', 'sate:gainDustBpeRound',
]);
import {STATUS_DEFS, applyStatusResult} from '../statuses.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) if (state.teams[s]?.includes(fighter)) return s;
  }
  return -1;
}

function hasNegativeAbnormal(f) {
  return (f?.statuses || []).some(s => STATUS_DEFS[s.id]?.tab !== 3);
}

function pickDistinct(items, count, random = Math.random) {
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(random() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

function calcEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  if (data?.types && data?.relations) {
    try {
      const a = data.types.find(t => t.id === attackType);
      const b = data.types.find(t => t.id === defendType);
      if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
        const rel = (x, y) => {
          const factor = data.relations.find(r => r.type === x)?.Opponent?.find(o => o.type === y)?.multiple;
          return Number.isFinite(factor) ? factor : 1;
        };
        if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
        if (a.en.length === 1) return combineRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
        const against = y => combineRelation(rel(a.en[0], y), rel(a.en[1], y));
        return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
      }
    } catch {
      // fall through to ctx.effectiveness
    }
  }
  if (ctx?.effectiveness) {
    try {
      return ctx.effectiveness(attackType, defendType);
    } catch {
      return 1;
    }
  }
  return 1;
}

function findFifthMove(fighter, data) {
  if (!fighter) return null;
  if (fighter.fifthMove) return fighter.fifthMove;
  const moves = fighter.moves || [];
  const fifthSlot = moves.find(sl => sl?.fifth) ?? moves[4] ?? null;
  if (!fifthSlot) return null;
  if (fifthSlot.move) return fifthSlot.move;
  if (fifthSlot.id != null && Array.isArray(data?.moves)) {
    return data.moves.find(m => m.ID === fifthSlot.id) ?? null;
  }
  return null;
}

// ==================== A. #4421 赤胆游龙·赵云 (effectIcon:1638) ====================

export function hasZhaoyunSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === 4421
    && f.soul?.id === 'effectIcon:1638'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function zhaoyunLongdan(f) {
  return Math.max(0, Math.min(7, f?.traitState?.['zy:ld']?.n ?? 0));
}

export function zhaoyunHasWushuang(f, state = null) {
  return hasZhaoyunSoul(f, state) && zhaoyunLongdan(f) >= 7;
}

export function zhaoyunBlocksStatus(fighter, state) {
  if (!hasZhaoyunSoul(fighter, state)) return false;
  if ((fighter.turnsOnField ?? 0) <= 1) return true;
  if (zhaoyunLongdan(fighter) >= 7) return true;
  if ((fighter.traitState?.['zy:ldImm']?.l ?? 0) > 0) return true;
  return false;
}

export function zhaoyunDisableFoeAtkHitEffects(target, state) {
  return hasZhaoyunSoul(target, state) && (target.turnsOnField ?? 0) <= 1;
}

export function zhaoyunOnHitSkill(self, foe, state, ctx) {
  if (!hasZhaoyunSoul(self, state) || self.hp <= 0 || !foe || foe.hp <= 0) return false;
  const round = state?.round ?? 0;
  const ts = ensureTs(self);
  const dmgCtx = ctx?.self === self ? ctx : {...ctx, self};

  // 1. 决定降低项数（上回合自身有能力下降触发真伤后，本回合扩展为 6 项）
  const count = ts['zy:steal6Round'] === round ? 6 : 3;

  // 2. 尝试降低对手能力并转移至自身（对手免弱则 0 项降低，直接失败）
  let stolen = 0;
  if (!ctx?.blocksStatDown?.(foe)) {
    const picked = pickObservedStageKeys(ctx, foe, STAT_KEYS, count, -1, {pairedTarget: self, pairedDelta: 1});
    for (const k of picked) {
      if ((foe.stages?.[k] ?? 0) > -6) {
        addStage(foe, k, -1);
        addStage(self, k, 1);
        stolen += 1;
      }
    }
    if (stolen > 0) {
      ctx?.log?.(`${self.name} 魂印吸取 ${foe.name} ${stolen} 项能力等级并转移至自身`);
    }
  }

  // 3. 未触发吸能力：记录当前自身能力下降项，待战阶结束叠加双倍正向强化
  if (stolen === 0) {
    const drops = {};
    for (const k of STAT_KEYS) {
      const v = self.stages?.[k] ?? 0;
      if (v < 0) drops[k] = -v;
    }
    ts['zy:pending2x'] = {round, drops};
    if (Object.keys(drops).length > 0) {
      ctx?.log?.(`${self.name} 吸取能力未触发，战阶结束将叠加自身能力下降项双倍正向强化`);
    }
  }

  // 4. 独立结算 3 条可叠加分支（无论吸能力成功与否均执行）
  if (hasStatUp(self)) {
    const next = Math.min(7, zhaoyunLongdan(self) + 1);
    ts['zy:ld'] = {k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: next};
    ts['zy:gainedRound'] = round;
    ctx?.log?.(`${self.name} 处于能力提升状态，获得 1 层龙胆（当前 ${next}/7${next >= 7 ? '·龙胆世无双' : ''}）`);
  }

  if (hasStatDown(self)) {
    const downCount = STAT_KEYS.filter(k => (self.stages?.[k] ?? 0) < 0).length;
    if (downCount > 0) {
      ts['zy:steal6Round'] = round + 1;
      if (foe.hp > 0) {
        const td = applyChanneledDamage(dmgCtx, foe, 30 * downCount, 'trueDamage');
        ctx?.log?.(`${self.name} 处于 ${downCount} 项能力下降状态，对 ${foe.name} 造成 ${td} 点真实伤害，下回合吸取 6 项能力`);
      }
    }
  }

  if (hasNegativeAbnormal(self) && foe.hp > 0) {
    const amt = Math.floor(foe.maxHp / 4);
    if (amt > 0) {
      const dealt = applyChanneledDamage(dmgCtx, foe, amt, 'percent');
      const gained = ctx?.heal ? ctx.heal(self, amt) : 0;
      ctx?.log?.(`${self.name} 处于异常状态，吸取 ${foe.name} 1/4 最大体力（造成 ${dealt} 点百分比伤害，恢复 ${gained} 点体力）`);
    }
  }

  return true;
}

export function zhaoyunTickTurnEnd(state, log) {
  if (!state || (state.boss ?? 0) !== 0) return;
  for (const f of state.fighters || []) {
    if (f && f.monsterId === 4421 && f.traitState?.['zy:ldImm']) {
      f.traitState['zy:ldImm'].l -= 1;
      if (f.traitState['zy:ldImm'].l <= 0) delete f.traitState['zy:ldImm'];
    }
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      for (const m of state.teams[s] || []) {
        if (m && m !== state.fighters?.[s] && m.hp > 0 && m.monsterId === 4421 && zhaoyunLongdan(m) > 0) {
          const next = zhaoyunLongdan(m) - 1;
          m.traitState['zy:ld'].n = next;
          log?.(`场下 ${m.name} 回合结束失去 1 层龙胆（剩余 ${next}/7）`);
        }
      }
    }
  }
}

export function zhaoyunOnDefeated(victim, log) {
  if (!victim || victim.monsterId !== 4421) return;
  const ts = ensureTs(victim);
  if (ts['zy:ld']) ts['zy:ld'].n = 0;
  delete ts['zy:ldImm'];
  delete ts['zy:pending2x'];
  delete ts['zy:gainedRound'];
  delete ts['zy:steal6Round'];
  log?.(`${victim.name} 阵亡，龙胆层数清零`);
}

// ==================== B. #4354 狂沙之主·萨特进阶 (effectIcon:2079) ====================

export function hasSateSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === 4354
    && f.soul?.id === 'effectIcon:2079'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function hasAnqiongDust(f) {
  return Boolean(f?.traitState?.['sate:dust']?.a === 1);
}

export function grantAnqiongDust(self, foe, ctx) {
  if (!self || self.hp <= 0) return false;
  ensureTs(self)['sate:dust'] = {k: 'times', a: 1};
  ctx?.log?.(`${self.name} 获得「黯穹之尘」`);
  if (self.hp > 0 && self.hp < self.maxHp * 0.5 && foe?.hp > 0) {
    ctx?.clearRound?.(foe);
    ctx?.log?.(`${self.name} 体力低于 50% 获得黯穹之尘，立即消除 ${foe.name} 的回合类效果`);
  }
  return true;
}

export function sateDustPriority(self, foe, move, data) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category)) || !foe) return 0;
  const eff = calcEffectiveness(self.type, foe.type, data);
  return Math.floor(eff);
}

export function sateOnUseAttack(self, move, log) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category))) return false;
  let changed = false;
  for (const sl of self.moves || []) {
    const cap = sl.maxPp ?? sl.pp;
    if (cap > 0 && sl.pp < cap) {
      sl.pp = Math.min(cap, sl.pp + 2);
      changed = true;
    }
  }
  if (changed) log?.(`${self.name} 持有「黯穹之尘」使用攻击技能，恢复全部技能 2 点 PP`);
  return changed;
}

export function sateConsumeDustOnHit(self, move, log) {
  if (!hasAnqiongDust(self) || ![1, 2].includes(Number(move?.Category))) return false;
  self.traitState['sate:dust'].a = 0;
  log?.(`${self.name} 消耗「黯穹之尘」，本次攻击伤害额外提升 80%`);
  return true;
}

export function sateObserveFoeSkill(self, foe, move, state, ctx) {
  if (!hasSateSoul(self, state) || self.hp <= 0 || !move) return false;
  const catGroup = Number(move.Category) === 4 ? 'status' : 'attack';
  const ts = ensureTs(self);
  const prev = ts['sate:lastFoeCat'];
  if (prev != null) {
    if (prev === catGroup) {
      ts['sate:imm1'] = {k: 'times', a: 1};
      ctx?.log?.(`${self.name} 观察到对手连续使用同类技能，获得 1 次异常免疫`);
    } else {
      ts['sate:gainDustBpeRound'] = state?.round ?? 0;
      ctx?.log?.(`${self.name} 观察到对手切换技能类别，战阶结束将获得「黯穹之尘」`);
    }
  }
  ts['sate:lastFoeCat'] = catGroup;
  return true;
}

export function sateBlocksAndConsumeStatus(fighter, log) {
  if (fighter?.traitState?.['sate:imm1']?.a === 1) {
    fighter.traitState['sate:imm1'].a = 0;
    log?.(`${fighter.name} 消耗萨特魂印 1 次异常免疫`);
    return true;
  }
  return false;
}

export function sateDamageCapAndHeal(target, attacker, _move, amount, incomingEff, {state, data, ignoreDamageCap, healFn, log} = {}) {
  if (!hasSateSoul(target, state) || ignoreDamageCap || !(amount > 0)) return amount;
  if (target.traitState?.['sate:highHpCapRound'] !== (state?.round ?? -1)) return amount;

  const d = data ?? state?.data;
  const fifthMove = findFifthMove(attacker, d);
  let enhanced = false;
  if (!fifthMove || Number(fifthMove.Category) === 4) {
    enhanced = true;
  } else {
    const foeFifthEff = calcEffectiveness(fifthMove.Type, target.type, d);
    enhanced = incomingEff > foeFifthEff;
  }

  if (enhanced) {
    const cap = Math.floor(target.maxHp / 4);
    if (amount > cap) {
      const gained = healFn ? healFn(target, Math.floor(target.maxHp / 2)) : 0;
      log?.(`${target.name} 魂印高血减限强化生效：先恢复 ${gained} 点体力，并将本次受到的攻击伤害限制为 ${cap} 点`);
      return cap;
    }
    return amount;
  }

  const cap = Math.floor(target.maxHp / 2);
  if (amount > cap) {
    log?.(`${target.name} 魂印高血减限生效，将本次受到的攻击伤害限制为 ${cap} 点`);
    return cap;
  }
  return amount;
}

export function clearSateStayState(f) {
  if (!f?.traitState) return;
  delete f.traitState['sate:dust'];
  delete f.traitState['sate:lastFoeCat'];
  delete f.traitState['sate:imm1'];
  delete f.traitState['sate:highHpCapRound'];
  delete f.traitState['sate:lowHpPrioRound'];
  delete f.traitState['sate:gainDustBpeRound'];
}

// ==================== C. #4554 圣谕邪魇 (effectIcon:1764) ====================

export function hasXieyanSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === 4554
    && f.soul?.id === 'effectIcon:1764'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function xieyanForm(f) {
  return f?.traitState?.['xy:form']?.v ?? 'shengyu';
}

export function setXieyanForm(f, form, log) {
  if (!f) return false;
  const next = form === 'xieyan' ? 'xieyan' : 'shengyu';
  if (xieyanForm(f) === next) return false;
  const ts = ensureTs(f);
  ts['xy:form'] = {k: 'state', a: 1, v: next};
  ts['xy:nextAtk'] = {k: 'times', a: 1};
  log?.(`${f.name} 切换为「${next === 'shengyu' ? '圣谕' : '邪魇'}形态」，下次攻击先制 +1、必中且无视攻击免疫`);
  return true;
}

export function xieyanBlocksStatus(fighter, state, {isActiveToxic = false} = {}) {
  return hasXieyanSoul(fighter, state) && xieyanForm(fighter) === 'shengyu' && !isActiveToxic;
}

export function xieyanBlocksStatDown(fighter, state) {
  return hasXieyanSoul(fighter, state) && xieyanForm(fighter) === 'xieyan';
}

export function xieyanBlocksPink(fighter, state, channel) {
  if (!hasXieyanSoul(fighter, state)) return false;
  const form = xieyanForm(fighter);
  return (form === 'shengyu' && channel === 'fixed') || (form === 'xieyan' && channel === 'percent');
}

export function getXieyanMarks(target) {
  const m = target?.traitState?.['xy:marks'];
  if (!m) return {shenggao: 0, xiehui: 0, pendingDec: 0};
  return {
    shenggao: Math.max(0, Math.min(3, m.shenggao ?? 0)),
    xiehui: Math.max(0, Math.min(3, m.xiehui ?? 0)),
    pendingDec: Math.max(0, m.pendingDec ?? 0),
  };
}

export function addXieyanMark(target, kind, n = 1, log = null) {
  if (!target || !(n > 0) || (kind !== 'shenggao' && kind !== 'xiehui')) return 0;
  const ts = ensureTs(target);
  if (!ts['xy:marks']) ts['xy:marks'] = {shenggao: 0, xiehui: 0, pendingDec: 0};
  const m = ts['xy:marks'];
  const before = m[kind] ?? 0;
  m[kind] = Math.max(0, Math.min(3, before + n));
  if (m[kind] > before) {
    const label = kind === 'shenggao' ? '圣诰' : '邪诲';
    log?.(`${target.name} 被附加 ${m[kind] - before} 层「${label}」（当前 ${m[kind]}/3）`);
  }
  return m[kind];
}

export function xieyanOnSelfAttackHit(self, target, state, log) {
  if (!hasXieyanSoul(self, state) || self.hp <= 0 || !target || target.hp <= 0) return false;
  const kind = xieyanForm(self) === 'xieyan' ? 'xiehui' : 'shenggao';
  addXieyanMark(target, kind, 1, log);
  return true;
}

export function xieyanBlocksClearOnFoeNoSkill(target, foe, state, log) {
  if (!hasXieyanSoul(target, state) || !state) return false;
  const foeSide = findSide(state, foe);
  if (foeSide < 0) return false;
  if (state._roundChoiceKinds?.[foeSide] !== 'none') return false;
  const oppKind = xieyanForm(target) === 'xieyan' ? 'shenggao' : 'xiehui';
  log?.(`${target.name} 魂印生效：对手本回合未选择技能，阻挡消除并附加 1 层「${oppKind === 'shenggao' ? '圣诰' : '邪诲'}」`);
  if (foe && foe.hp > 0) addXieyanMark(foe, oppKind, 1, log);
  return true;
}

export function triggerXieyanAnnihilate(self, target, maxTimes, ctx) {
  if (!target || target.hp <= 0 || !(maxTimes > 0)) return 0;
  const m = target.traitState?.['xy:marks'];
  if (!m) return 0;
  const dmgCtx = ctx?.self === self ? ctx : {...ctx, self};
  let triggered = 0;
  while (triggered < maxTimes && target.hp > 0) {
    const availSg = (m.shenggao ?? 0) - (m.pendingDec ?? 0);
    const availXh = (m.xiehui ?? 0) - (m.pendingDec ?? 0);
    if (availSg < 1 || availXh < 1) break;
    triggered += 1;
    m.pendingDec = (m.pendingDec ?? 0) + 1;
    const dealt = applyChanneledDamage(dmgCtx, target, 238, 'trueDamage');
    if (target.hp > 0) {
      if (!Array.isArray(target.effects)) target.effects = [];
      target.effects = target.effects.filter(
        e => !(e.id === 1764 && (e.spec?.op === 'immobilize' || e.spec?.op === 'healBlock')),
      );
      target.effects.push({
        id: 1764, kind: 'turn', turns: 1, hits: null, shield: null,
        bind: 'target', origin: 'soul', spec: {op: 'immobilize'},
      });
      target.effects.push({
        id: 1764, kind: 'turn', turns: 1, hits: null, shield: null,
        bind: 'target', origin: 'soul', spec: {op: 'healBlock'},
      });
    }
    ctx?.log?.(`${self?.name ?? '圣谕邪魇'} 触发第 ${triggered} 次「湮灭」：对 ${target.name} 造成 ${dealt} 点真实伤害，当回合无法行动且禁疗`);
  }
  return triggered;
}

export function procXieyanMarksAfterDamage(attacker, target, move, redDmg, ctx) {
  if (!attacker || !target || target.hp <= 0) return false;
  const m = target.traitState?.['xy:marks'];
  if (!m) return false;
  const sg = Math.max(0, m.shenggao ?? 0);
  const xh = Math.max(0, m.xiehui ?? 0);
  if (sg <= 0 && xh <= 0) return false;

  const rand = ctx?.random ?? Math.random;
  const dmgCtx = ctx?.self === attacker ? ctx : {...ctx, self: attacker};
  let fired = false;

  // 1a. 圣诰：每层独立判定 70% 疲惫（引擎 ID 6）
  for (let i = 0; i < sg; i++) {
    if (target.hp <= 0) break;
    if (rand() * 100 < 70) {
      const ignoreImmunity = Boolean(attacker?._shenhunIgnoreStatus);
      if (!ignoreImmunity && ctx?.blocksStatus?.(target, 6)) {
        ctx?.log?.(`${target.name} 免疫异常，圣诰触发的疲惫未生效`);
      } else {
        applyStatusResult(target, 6, null, ctx?.log, attacker, rand, {ignoreImmunity});
      }
    }
    fired = true;
  }

  // 1b. 邪诲：每层独立结算 floor(redDmg * 0.7) 百分比伤害并恢复等量体力给 attacker
  if (redDmg > 0 && xh > 0) {
    const pctDmg = Math.floor(redDmg * 0.7);
    if (pctDmg > 0) {
      for (let i = 0; i < xh; i++) {
        if (target.hp <= 0) break;
        const dealt = applyChanneledDamage(dmgCtx, target, pctDmg, 'percent');
        const gained = attacker.hp > 0 && ctx?.heal ? ctx.heal(attacker, pctDmg) : 0;
        ctx?.log?.(`「邪诲」触发：对 ${target.name} 造成 ${dealt} 点百分比伤害，${attacker.name} 恢复 ${gained} 点体力`);
        fired = true;
      }
    }
  }

  // 2. 红伤 > 技能威力时圣诰/邪诲各降 1 层
  if (redDmg > (move?.Power ?? 0)) {
    m.shenggao = Math.max(0, (m.shenggao ?? 0) - 1);
    m.xiehui = Math.max(0, (m.xiehui ?? 0) - 1);
    ctx?.log?.(`${target.name} 所受红伤（${redDmg}）高于技能威力（${move?.Power ?? 0}），圣诰/邪诲各减 1 层（剩余 ${m.shenggao}/${m.xiehui}）`);
  }

  return fired;
}

export function flushXieyanAnnihilateEnd(fighter, log) {
  const m = fighter?.traitState?.['xy:marks'];
  if (!m || !(m.pendingDec > 0)) return false;
  const dec = m.pendingDec;
  m.shenggao = Math.max(0, (m.shenggao ?? 0) - dec);
  m.xiehui = Math.max(0, (m.xiehui ?? 0) - dec);
  m.pendingDec = 0;
  log?.(`${fighter.name} 回合结束结算湮灭扣层（-${dec}），剩余圣诰 ${m.shenggao} / 邪诲 ${m.xiehui}`);
  return true;
}

// ==================== PRIMITIVES 注册 ====================

export function installMetaB9BPrimitives(PRIMITIVES) {
  // ---------- 赤胆游龙·赵云 (4421) ----------
  PRIMITIVES.zhaoyunOnEntry = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    ensureTs(self)['zy:entryRound'] = ctx.state?.round ?? 0;
    ctx.log?.(`${self.name} 登场，首回合免疫异常且令对手攻击技能命中效果失效`);
    return true;
  };

  PRIMITIVES.zhaoyunTurnStart = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    if (hasStatUp(self) || hasStatDown(self) || hasNegativeAbnormal(self)) {
      ensureTs(self)['zy:prio2Round'] = ctx.state?.round ?? 0;
      ctx.log?.(`${self.name} 回合开始处于能力变化或异常状态，本回合先制 +2`);
      return true;
    }
    return false;
  };

  PRIMITIVES.zhaoyunPriority = (_node, ctx) => {
    const self = ctx.self;
    if (!self || (ctx.state?.boss ?? 0) !== 0) return false;
    if (self.traitState?.['zy:prio2Round'] === (ctx.state?.round ?? -1)) {
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 2;
      return true;
    }
    return false;
  };

  PRIMITIVES.zhaoyunBattlePhaseEnd = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    const round = ctx.state?.round ?? 0;
    let fired = false;

    if (ts['zy:pending2x']?.round === round) {
      const drops = ts['zy:pending2x'].drops || {};
      delete ts['zy:pending2x'];
      let boosted = false;
      for (const [k, val] of Object.entries(drops)) {
        if (val > 0) {
          addStage(self, k, 2 * val);
          boosted = true;
        }
      }
      if (boosted) {
        ctx.log?.(`${self.name} 战阶结束叠加自身能力下降项双倍正向强化`);
        fired = true;
      }
    }

    if (ts['zy:gainedRound'] === round) {
      delete ts['zy:gainedRound'];
      ts['zy:ldImm'] = {k: 'custom', a: 1, l: 2};
      ctx.log?.(`${self.name} 本回合获得龙胆，战阶结束获得 2 回合高优先级魂免`);
      fired = true;
    }

    return fired;
  };

  // ---------- 狂沙之主·萨特进阶 (4354) ----------
  PRIMITIVES.sateOnEntry = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    delete ensureTs(self)['sate:lastFoeCat'];
    grantAnqiongDust(self, ctx.foe, ctx);
    return true;
  };

  PRIMITIVES.sateTurnStart = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    const round = ctx.state?.round ?? 0;

    if (self.hp > self.maxHp / 2) {
      ts['sate:highHpCapRound'] = round;
      ctx.log?.(`${self.name} 回合开始高于半血，本回合受击伤害上限生效`);
      return true;
    }

    if (self.hp < self.maxHp / 2) {
      ts['sate:lowHpPrioRound'] = round;
      ctx.log?.(`${self.name} 回合开始低于半血，本回合先制 +2`);
      const data = ctx.data ?? ctx.state?.data;
      const effSelfToFoe = ctx.foe ? calcEffectiveness(self.type, ctx.foe.type, data, ctx) : 1;
      const fifthMove = findFifthMove(self, data);
      const fifthType = fifthMove?.Type ?? self.type;
      const effFifthToSelf = calcEffectiveness(fifthType, self.type, data, ctx);
      if (effSelfToFoe > effFifthToSelf && hasNegativeAbnormal(self)) {
        self.statuses = (self.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab === 3);
        ctx.log?.(`${self.name} 对对手克制系数（${effSelfToFoe}）> 第五对自身克制系数（${effFifthToSelf}），清除自身全部异常状态`);
      }
      return true;
    }

    return false;
  };

  PRIMITIVES.satePriority = (_node, ctx) => {
    const self = ctx.self;
    if (!self || (ctx.state?.boss ?? 0) !== 0) return false;
    const round = ctx.state?.round ?? -1;
    let added = 0;
    if (self.traitState?.['sate:lowHpPrioRound'] === round) added += 2;
    if (hasAnqiongDust(self) && [1, 2].includes(Number(ctx.move?.Category))) {
      added += sateDustPriority(self, ctx.foe ?? ctx.target, ctx.move, ctx.data ?? ctx.state?.data);
    }
    if (added !== 0) {
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + added;
      return true;
    }
    return false;
  };

  PRIMITIVES.sateBattlePhaseEnd = (_node, ctx) => {
    const self = ctx.self;
    if (!self || self.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    const round = ctx.state?.round ?? 0;
    if (ts['sate:gainDustBpeRound'] === round) {
      delete ts['sate:gainDustBpeRound'];
      grantAnqiongDust(self, ctx.foe, ctx);
      return true;
    }
    return false;
  };

  // ---------- 圣谕邪魇 (4554) ----------
  PRIMITIVES.xieyanBattleStart = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    if (!ts['xy:form']) ts['xy:form'] = {k: 'state', a: 1, v: 'shengyu'};
    return true;
  };

  PRIMITIVES.xieyanOnEntry = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    if (!ts['xy:form']) ts['xy:form'] = {k: 'state', a: 1, v: 'shengyu'};
    ts['xy:nextAtk'] = {k: 'times', a: 1};
    ctx.log?.(`${self.name} 登场（${xieyanForm(self) === 'shengyu' ? '圣谕' : '邪魇'}形态），下次攻击先制 +1、必中且无视攻击免疫`);
    return true;
  };

  PRIMITIVES.xieyanPriority = (_node, ctx) => {
    const self = ctx.self;
    if (!self || (ctx.state?.boss ?? 0) !== 0) return false;
    if (self.traitState?.['xy:nextAtk']?.a === 1 && [1, 2].includes(Number(ctx.move?.Category))) {
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
      return true;
    }
    return false;
  };

  PRIMITIVES.xieyanBeforeSkill = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    if (self.traitState?.['xy:nextAtk']?.a === 1 && [1, 2].includes(Number(ctx.move?.Category))) {
      self.traitState['xy:nextAtk'].a = 0;
      ctx.mustHit = true;
      ctx.ignoreAttackImmune = true;
      ctx.log?.(`${self.name} 触发形态增益：本次攻击必定命中且无视攻击免疫`);
      return true;
    }
    return false;
  };
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9b:zhaoyun',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && zhaoyunBlocksStatus(fighter, battle), { priority: 80 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9b:xieyan',
  ({ fighter, battle, activeToxic }) => (battle?.boss ?? 0) === 0 && xieyanBlocksStatus(fighter, battle, { isActiveToxic: activeToxic }), { priority: 90 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b9b:xieyan',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && xieyanBlocksStatDown(fighter, battle), { priority: 80 });
registerRule(RULE_CHANNELS.IMMUNE_PINK, 'b9b:xieyan',
  ({ fighter, state, channel, log }) => {
    if (!xieyanBlocksPink(fighter, state, channel)) return false;
    log?.(`${fighter.name} 形态免疫了本次${channel === 'percent' ? '百分比' : '固定'}伤害`);
    return true;
  }, { priority: 20 });
registerRule(RULE_CHANNELS.SKILL_DAMAGE_CAP, 'b9b:sateDamageCap',
  ({ attacker, defender, move, amount, channel, effectiveness, ignoreDamageCap, state, data, healFn, log }) => {
    if (channel !== 'attack' && channel !== 'attribute') return null;
    if (!hasSateSoul(defender, state) || defender.traitState?.['sate:highHpCapRound'] !== (state?.round ?? -1)) return null;
    const next = sateDamageCapAndHeal(defender, attacker, move, amount, effectiveness ?? 1, {
      state, data, ignoreDamageCap, healFn, log,
    });
    return { amount: next, capped: next < amount, capPresent: true };
  }, { priority: 110 });
