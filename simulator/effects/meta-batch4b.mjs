// Meta Top 30 Batch 4B skill SideEffects:
// 天启帝君 (3550), 星光·艾欧丽娅 (4911), 星辰万象·天启星魂 (4677), 镇世神岳·玄武 (4995), 湮灭之主·咤克斯 (4762).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {STAT_KEYS, applyOutgoingAmp, clearStageSign, addStage} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, reverseSelfDown} from './conditional-stage.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';

export const META_BATCH4B_SHAPES = {
  // 天启帝君 (3550)
  1208: 'n',
  1298: '',
  1299: '',
  1300: 'tpnn',
  1302: 'dc',
  1304: 'tp',
  1305: 'nn',
  1306: '',
  1308: '',
  // 星光·艾欧丽娅 (4911)
  1099: 'n',
  1515: 'npnnp',
  2039: 'tcDn',
  2142: '',
  2176: 'cD',
  2247: '',
  2503: '',
  2505: 'Dnnn',
  // 星辰万象·天启星魂 (4677)
  802: 't',
  976: 'n',
  1056: 't',
  1060: 't',
  1674: 'tfn',
  2207: 'n',
  2208: 'n',
  2209: 'n',
  2210: '',
  2218: 'tDd',
  // 镇世神岳·玄武 (4995)
  165: 'td',
  1119: 'tn',
  1447: 'fcD',
  1852: 'd',
  1856: 'd',
  2012: '',
  2105: '',
  2157: '',
  2271: 'tcDn',
  2422: '',
  2592: 'nn',
  2593: '',
  // 湮灭之主·咤克斯 (4762)
  698: 'cD',
  803: 'cDftn',
  2295: '',
  2296: '',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const CTRL_IDS = STATUS_LISTS[176].names
  .map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(id => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}
function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export function isBenchHpLockedByWuxin(state) {
  if (!state) return false;
  return [0, 1].some(s => (state.teams?.[s] || [state.fighters?.[s]]).some(m => m?.monsterId === 4500));
}

export function starDialTicks(f) {
  return Math.max(0, Math.min(12, f?.traitState?.['counter:starDial']?.n ?? 0));
}
export function isStarDialReturning(f) {
  return f?.traitState?.['star:returning']?.a === 1;
}
export function devilCurseLayers(f) {
  return Math.max(0, f?.traitState?.['counter:devilCurse']?.n ?? 0);
}
export function addDevilCurse(f, delta, log) {
  if (!(delta > 0)) return 0;
  const st = ensureTs(f);
  const rec = st['counter:devilCurse'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n += delta;
  st['counter:devilCurse'] = rec;
  log?.(`${f.name} 获得 ${delta} 层「魔王咒怨」（当前 ${rec.n} 层）`);
  return rec.n;
}

function statByClientCode(f, code) {
  // Client stat index: 0=atk, 1=def, 2=spAtk, 3=spDef, 4=spd, 5=hp
  const map = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'hp'];
  const k = map[code] ?? 'spd';
  return k === 'hp' ? f.maxHp : (f.stats?.[k] ?? 300);
}

/** 实机 id1470 / id2210 天赋分级威力表（0~10:100, 11~20:120, 21~25:140, 26~30:160, 31:180）。 */
export function ivTierPower(iv) {
  const v = Number.isInteger(iv) ? iv : 31;
  if (v <= 10) return 100;
  if (v <= 20) return 120;
  if (v <= 25) return 140;
  if (v <= 30) return 160;
  return 180;
}

/** id2210 魂·天忤太虚：单持星赐(29)转物攻(1)，单持星哲(33)转特攻(2)，双持或均无时不转化(null)。 */
export function resolveTianwuCategory(self) {
  const hasXingci = (self?.statuses || []).some(s => s.id === 29);
  const hasXingzhe = (self?.statuses || []).some(s => s.id === 33);
  if (hasXingci && !hasXingzhe) return 1;
  if (hasXingzhe && !hasXingci) return 2;
  return null;
}

export function buildMetaBatch4B(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // =================== 天启帝君 (3550) ===================
    1208: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.target, 1208, null, {hits: a[0], spec: {op: 'blockAttack'}});
      }
    }),
    1298: after((c) => {
      const cleared = clearStageSign(c.target, 'up');
      if (cleared) {
        c.log(`${c.target.name} 的能力提升被清除`);
        if (c.state?.teams && !isBenchHpLockedByWuxin(c.state)) {
          const foeSide = c.state.fighters.indexOf(c.target);
          if (foeSide >= 0) {
            const act = c.state.active?.[foeSide];
            const bench = c.state.teams[foeSide].filter((m, k) => k !== act && m.hp > 0);
            if (bench.length) {
              const victim = bench[Math.floor(c.random() * bench.length)];
              const cut = Math.floor(victim.maxHp / 4);
              const before = victim.hp;
              victim.hp = Math.max(1, victim.hp - cut);
              c.log(`${c.self.name} 消强成功，扣除敌方场下 ${victim.name} ${before - victim.hp} 点体力（剩余 ${victim.hp}）`);
            }
          }
        }
      }
    }),
    1299: after((c) => {
      h.grantTurn(c.self, 1299, 3, {spec: {op: 'tianqiPrisonAura'}});
    }),
    1300: after((c, a) => {
      h.grantTurn(c.self, 1300, a[0], {spec: {op: 'incoming', kind: 'attack', pct: a[1]}});
      h.grantTurn(c.self, 1300, a[0], {spec: {op: 'onHighHitStatusOrClear', thresh: a[2], count: a[3]}});
    }),
    1302: after((c, a) => {
      if (roll(c, a[1])) {
        h.buffAll(c, a[0] * 2, c.self);
      } else {
        h.buffAll(c, a[0], c.self);
        takeFoeUp({...c, h});
      }
    }),
    1304: after((c, a) => {
      h.delayedAura(c, 1304, a[0], {op: 'ignoreDefPct', pct: a[1]});
    }),
    1305: after((c, a) => {
      const alive = c.self.teamAlive ?? 1;
      const dead = c.self.teamDead ?? 0;
      if (alive > 0) h.skillHeal(c, c.self, alive * a[0]);
      if (dead > 0 && c.target.hp > 0) h.hurt(c, c.target, {fixed: dead * a[1]}, 'fixed');
    }),
    1306: after((c) => {
      if ((c.dealt ?? 0) < 350 && c.state?.teams && !isBenchHpLockedByWuxin(c.state)) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          const act = c.state.active?.[foeSide];
          for (let k = 0; k < c.state.teams[foeSide].length; k++) {
            const m = c.state.teams[foeSide][k];
            if (k !== act && m.hp > 1) m.hp = Math.max(1, m.hp - 100);
          }
        }
      }
    }),
    1308: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        ensureTs(c.self)['tianqi:noDecay'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      }
    }),

    // =================== 星光·艾欧丽娅 (4911) ===================
    1099: after((c, a) => {
      if (clearStageSign(c.target, 'up')) grantImmuneStatusCharges(h, c, c.self, 1099, a[0]);
    }),
    1515: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          if (c.target.maxHp > a[0]) applyOutgoingAmp(c, a[1], false);
        } else if (c.hook === 'afterAttack') {
          if (c.target.maxHp < a[2] && c.target.hp > 0) {
            const val = statByClientCode(c.self, a[3]);
            h.applyPink(c, c.target, Math.floor((val * a[4]) / 100));
          }
        }
      },
    },
    2039: after((c, a) => {
      h.grantTurn(c.self, 2039, a[0], {
        spec: {op: 'onStatUpClearedStatusOrImmune', chance: a[1], statusId: eng(a[2]), hits: a[3]},
      });
    }),
    2142: prio((c) => {
      // 2142: 无视对手正先制等级 — 统一由 RuleCenter (IGNORE_FOE_PRIORITY) 在 resolveRoundPriorities 中清零对手正先制
      return false;

    }),
    2176: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      const best = (c.target.moves || []).filter(m => m.pp > 0).sort((x, y) => (y.power ?? 0) - (x.power ?? 0))[0];
      if (best) {
        best.pp = 0;
        c.log(`${c.target.name} 威力最高的攻击技能 PP 归零`);
      }
    }),
    2247: prio((c) => {
      if ((c.self.teamAlive ?? 1) === 1) c.priorityAdd += 1;
    }),
    2503: out((c) => {
      if (c.target.traitState?.['aiou:duel']?.a === 1 || (c.target.traitState?.['aiou:duelDefeat']?.a === 1 && (c.target.teamAlive ?? 1) > 1)) {
        c.ignoreReduce = 100;
      }
    }),
    2505: after((c, a) => {
      const st = ensureTs(c.self);
      const used = st['aiou:2505used']?.n ?? 0;
      const val = statByClientCode(c.self, a[2]);
      const maxUses = Math.floor(val / Math.max(1, a[1])) * Math.max(1, a[3]);
      if (used >= maxUses) return false;
      const sid = eng(a[0]);
      if (sid && putStatus(c, 'foe', sid, null)) {
        st['aiou:2505used'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: used + 1};
        return true;
      }
      return false;
    }),

    // =================== 星辰万象·天启星魂 (4677) ===================
    802: after((c, a) => {
      h.grantTurn(c.self, 802, a[0], {spec: {op: 'immuneControl'}});
      c.log(`${c.self.name} ${a[0]} 回合内免疫控制类异常状态`);
    }),
    976: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        h.grantTurn(c.target, 976, null, {hits: a[0], spec: {op: 'blockStatus', chance: 100}});
      }
    }},
    1056: after((c, a) => {
      const flipped = reverseSelfDown({...c, h});
      if (Object.keys(flipped).length > 0) {
        h.grantTurn(c.target, 1056, a[0], {spec: {op: 'blockStatus', chance: 100}});
      }
    }),
    1060: after((c, a) => {
      const took = takeFoeUp({...c, h});
      if (Object.keys(took).length > 0) {
        h.delayedAura(c, 1060, a[0], {op: 'blockAttack'}, c.target);
      }
    }),
    1674: after((c, a) => {
      h.grantTurn(c.self, 1674, a[0], {
        spec: {op: 'customSkillAura', kind: 'drainOrTrue', frac: a[1], thresh: 1, trueDmg: a[2]},
      });
    }),
    2207: after((c, a) => {
      if (!c.self.statuses?.length) return;
      for (const s of c.self.statuses) {
        if (s.turns != null && s.turns > 1) {
          // 宙始星刻：使自身所处异常状态剩余回合数-1（最多减少至 1）
          s.turns = Math.max(1, s.turns - a[0]);
        }
      }
    }),
    2208: pow((c, a) => {
      const ticks = starDialTicks(c.self);
      if (ticks > 0) c.power += ticks * a[0] * (isStarDialReturning(c.self) ? 2 : 1);
    }),
    2209: after((c, a) => {
      const ticks = starDialTicks(c.self);
      if (ticks > 0 && c.target.hp > 0) {
        const amt = ticks * a[0];
        if (isStarDialReturning(c.self)) {
          const dealt = c.damage(c.target, amt, {channel: 'trueDamage', source: c.self});
          if (dealt > 0) h.skillHeal(c, c.self, dealt);
        } else {
          const {removed, gained} = h.skillDrain(c, c.target, amt, 'fixed');
          h.logDrain(c, removed, gained);
        }
      }
    }),
    2210: {
      hooks: ['power', 'afterAttack'],
      apply(c) {
        const cat = resolveTianwuCategory(c.self);
        if (cat == null) return false;
        const powVal = ivTierPower(c.self.iv);
        if (c.hook === 'power') {
          c.overrideCategory = cat;
          c.overrideMoveType = c.self.type;
          c.power = powVal;
          return true;
        }
        // 兜底：若当前 engine 尚未消费 overrideCategory（Cat 4 未进入攻击伤害管线），按实机攻伤公式结算；
        // 若 engine 已按 overrideCategory 结算并置 c._convertedAttackResolved = true，则跳过避免重复伤害。
        if (c.hook === 'afterAttack' && Number(c.move?.Category) === 4 && !c._convertedAttackResolved && c.target.hp > 0) {
          const stageMul = n => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
          const atkKey = cat === 1 ? 'atk' : 'spAtk';
          const defKey = cat === 1 ? 'def' : 'spDef';
          const baseAtk = c.self.monsterId === 4677
            ? ((c.self.stats?.atk ?? 300) + (c.self.stats?.spAtk ?? 300))
            : (c.self.stats?.[atkKey] ?? 300);
          const atk = baseAtk * stageMul(c.self.stages?.[atkKey] ?? 0);
          const def = Math.max(1, (c.target.stats?.[defKey] ?? 300) * stageMul(c.target.stages?.[defKey] ?? 0));
          const factor = c.effectiveness ? c.effectiveness(c.self.type, c.target.type) : 1;
          if (factor <= 0) return false;
          const lv = c.self.level ?? 100;
          const base = ((lv * 0.4 + 2) * powVal * atk) / def / 50 + 2;
          const typed = Math.floor(base * factor * 1.5); // 转化后系别与自身相同 -> 1.5 倍本系加成
          const r = 217 + Math.floor(c.random() * 39);
          const dmg = Math.max(1, Math.floor((typed * r) / 255));
          const dealt = c.damage(c.target, dmg, {channel: 'attack', source: c.self});
          c.log(`${c.self.name}「魂·天忤太虚」转化为${cat === 1 ? '物理' : '特殊'}攻击（威力 ${powVal}），造成 ${dealt} 点伤害`);
          return dealt > 0;
        }
        return false;
      },
    },
    2218: after((c, a) => {
      const sid = eng(a[1]);
      if (!sid) return;
      if ((c.self.statuses || []).some(s => s.id === sid)) {
        h.buffAll(c, a[2], c.self);
      } else {
        putStatus(c, 'self', sid, a[0], {convert: true});
      }
    }),

    // =================== 镇世神岳·玄武 (4995) ===================
    165: after((c, a) => {
      h.grantTurn(c.self, 165, a[0], {spec: {op: 'turnEndDefBuff', delta: a[1]}});
    }),
    1119: {
      hooks: ['skillEffect'],
      apply(c, a) {
        const c1 = clearStageSign(c.self, 'up');
        const c2 = clearStageSign(c.target, 'up');
        if (c1 || c2) h.delayedAura(c, 1119, a[0], {op: 'priority', a: a[1]});
      },
    },
    1447: after((c, a) => {
      if (c.self.hp * a[0] > c.self.maxHp && rollStatusChance(c, a[1])) {
        const sid = eng(a[2]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),
    1852: after((c, a) => {
      const hasUp = STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) > 0);
      if (hasUp) clearStageSign(c.self, 'up');
      else h.buffAll(c, a[0], c.self);
    }),
    1856: after((c, a) => {
      const hadDown = STAT_KEYS.some(k => (c.self.stages?.[k] ?? 0) < 0);
      if (hadDown) {
        for (const k of STAT_KEYS) {
          const v = c.self.stages[k] ?? 0;
          if (v < 0) addStage(c.self, k, -v);
        }
      }
      h.buffAll(c, a[0], c.self);
    }),
    2012: after((c) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) ensureSideState(c.state, foeSide).nextFirstTurnBlockAtk = true;
      }
    }),
    2105: after((c) => {
      // 未击败对手则令对方场下阵亡的首位精灵消逝（含阵亡的衍生龙）
      if (c.target.hp > 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          const deadMate = c.state.teams?.[foeSide]?.find(m => m.hp <= 0 && !m.vanished);
          if (deadMate) {
            deadMate.vanished = true;
          } else {
            const ss = c.state.sideState?.[foeSide];
            const foeQiao = c.state.teams?.[foeSide]?.find(m => m.monsterId === 4186) || (c.target.monsterId === 4186 ? c.target : null);
            if (ss?.jinzuAlive === false && !ss.jinzuVanished) {
              ss.jinzuVanished = true;
              if (foeQiao?.traitState?.['qiao:jinzu']) foeQiao.traitState['qiao:jinzu'].v = 1;
            } else if (ss?.xuanyuanAlive === false && !ss.xuanyuanVanished) {
              ss.xuanyuanVanished = true;
              if (foeQiao?.traitState?.['qiao:xuanyuan']) foeQiao.traitState['qiao:xuanyuan'].v = 1;
            }
          }
        }
      }
    }),
    2157: out((c) => {
      // id2157：将自身的防御/特防能力提升分别视为攻击/特攻能力提升：与自身已有强弱化相加，上限 +6
      const isSp = Number(c.move?.Category) === 2;
      const atkKey = isSp ? 'spAtk' : 'atk';
      const defKey = isSp ? 'spDef' : 'def';
      const defUp = Math.max(0, c.self.stages?.[defKey] ?? 0);
      if (defUp <= 0) return;
      const rawAtkStage = c.self.stages?.[atkKey] ?? 0;
      const baseStage = (c.invertSelfDown && rawAtkStage < 0) ? -rawAtkStage : rawAtkStage;
      const effStage = Math.min(6, baseStage + defUp);
      if (effStage === baseStage) return;
      const stageMul = n => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
      c.outgoingMul *= stageMul(effStage) / stageMul(baseStage);
    }),
    2271: after((c, a) => {
      h.grantTurn(c.self, 2271, a[0], {
        spec: {op: 'onStatUpClearedStatusOrCrit', chance: a[1], statusId: eng(a[2]), hits: a[3]},
      });
    }),
    2422: out((c) => {
      const sh = c.self.shield ?? 0;
      if (sh > 0) {
        const baseAtk = Number(c.move?.Category) === 2 ? (c.self.stats.spAtk || 300) : (c.self.stats.atk || 300);
        c.outgoingMul *= (baseAtk + sh) / Math.max(1, baseAtk);
      }
    }),
    2592: after((c, a) => {
      if ((c.dealt ?? 0) === 0 && c.target.hp > 0) {
        const val = statByClientCode(c.self, a[1]);
        h.hurt(c, c.target, {fixed: Math.floor(val * Math.max(1, a[0]) / 100)}, 'fixed');
      }
    }),
    2593: {
      hooks: ['voided'],
      apply(c) {
        c.clearRound(c.target);
        putStatus(c, 'foe', 9, null); // 石化
      },
    },

    // =================== 湮灭之主·咤克斯 (4762) ===================
    698: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          ensureSideState(c.state, foeSide).entryStatusChance = {chance: a[0], statusId: eng(a[1])};
        }
      }
    }),
    803: after((c, a) => {
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
      h.skillHeal(c, c.self, Math.floor(c.self.maxHp / Math.max(1, a[2])));
      h.grantTurn(c.self, 803, a[3], {spec: {op: 'incoming', kind: 'attack', cap: a[4]}});
    }),
    2295: {hooks: ['skillEffect'], apply(c) {
      // 绝灭·万物哀鸣: 废除此技能、回满对手血、耗尽全部PP转为魔王咒怨；层数>5直接秒杀对手!
      // engine.mjs 在 finally 中才扣除本次技能的 1 PP，此处 c.slot.pp 仍包含本次未扣的 PP，不再 +1
      const pp = Math.max(0, c.slot?.pp ?? 0);
      if (c.slot) { c.slot.pp = 0; c.slot.maxPp = 0; c.slot.locked = true; }
      if (c.self) {
        c.self.traitState ??= {};
        c.self.traitState['zax:fifthLocked'] = {k: 'mark', a: 1, p: 0, l: 1, b: c.state?.round ?? 0, e: 0};
      }
      if (c.target.hp > 0) c.target.hp = c.target.maxHp;
      const layers = pp ? addDevilCurse(c.self, pp, c.log) : devilCurseLayers(c.self);
      if (layers > 5 && c.target.hp > 0) {
        c.log(`${c.self.name} 魔王咒怨（${layers} 层 > 5）触发绝灭秒杀！`);
        const killed = c.instantKill?.(c.target);
        if (!killed && c.target.hp > 0 && c.strike) {
          const team = c.state.teams?.[1 - c.side] ?? [c.target];
          c.strike.fallbackFloor = team.reduce((sum, m) => sum + (m.vanished ? 0 : m.maxHp), 0);
        }
      }
    }},
    2296: after((c) => {
      if (!c.state?.teams) return;
      const foeSide = c.state.fighters.indexOf(c.target);
      if (foeSide < 0) return;
      const lowest = c.state.teams[foeSide].filter(m => m.hp > 0).sort((x, y) => x.maxHp - y.maxHp)[0];
      if (lowest && lowest.maxHp < c.self.maxHp) {
        const diff = c.self.maxHp - lowest.maxHp;
        lowest.maxHp += diff;
        lowest.hp += diff;
        const cut = Math.min(50, diff);
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
          lowest.stats[k] = Math.max(1, lowest.stats[k] - cut);
        }
        c.log(`${c.self.name} 限界归无：${lowest.name} 体力上限同步 +${diff}，其余能力 -${cut}`);
      }
    }),
  };
}

// SE #2142 (4911 星光·艾欧丽娅 歼世灭尽的隆冬): 无视对手正先制等级（忽略常规正先制，不锁必先）
registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b4b:effect2142',
  ({ move, foePriority }) => Boolean(move?.SideEffect?.includes(2142) && foePriority > 0 && foePriority < 1000),
  { priority: 40 });
