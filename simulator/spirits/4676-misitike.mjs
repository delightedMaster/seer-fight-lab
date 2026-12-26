/**
 * #4676 神觉·米斯蒂克 (effectIcon:1878) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1878` / `effectDes:277` 蚩庸之锁）：
 *   1. 登场时令对手 2 回合内属性技能无效、攻击技能无法附加异常状态与能力下降状态；
 *      若登场当回合对手未选择技能（切宠/用药/无技可出），回合结束为对手附加 2 层「蚩庸之锁」（上限 3 层）；
 *   2. 对手每次使用技能时，令对手随机 2 项能力等级 -1（校验实际降级）；
 *      未触发时当回合自身受到的攻击伤害、固定伤害、百分比伤害减少 50%（不含真实伤害与属性伤害），
 *      然后按对手本次技能分流：
 *      - 攻击技能 → 自身下回合全技能先制 +1 且必定命中；
 *      - 属性技能 → 附加对手最大体力 1/3 百分比伤害且对手下次受到的攻击伤害提升 100%；
 *   3. 「蚩庸之锁」（挂对手，上限 3 层）：
 *      - 米斯蒂克在场时：每层视为命中等级 -1（ACCURACY_STAGE_DELTA）；
 *      - 米斯蒂克不在场时：每回合末自动减少 1 层（ON_ROUND_LIFECYCLE），归零前持续封属性技及攻击技附加异常与能力下降。
 * - 专属核心技能 SideEffects（7 项；共享 SE#717/907/1684/2076/2148 与通用 SE#449/1471 不在此重复注册）：
 *   - 1428 (心朽魂凋):   {0}% 全属性-1，且 {1} 回合内每回合末按 6 维向量下降
 *   - 1827 (王·御影神罚): 击败对手则令对手下 {0} 次使用的属性技能无效
 *   - 1848 (心朽魂凋):   对手处于能力下降状态时先制 +2（boss 有效）
 *   - 2211 (魂劫骇咒/堕之盛响): 附加 {0} 层蚩庸之锁，溢出则令对手下 {1} 回合先制 -{2}（绑对手）
 *   - 2212 (溃梦灵言):   {0} 回合内对手使用威力 ≤{1} 攻击技时令其{2}，未触发则抵挡当次攻击（PRE_DAMAGE_INTERCEPT）
 *   - 2213 (堕之盛响):   消耗自身全部体力（非击败自爆退场），下只出战精灵获消耗体力 {0}% 的护盾与护罩
 *   - 2214 (王·御影神罚): 技能效果时点按蚩庸之锁层数清攻击技 PP（晚于 1114 清 PP、早于红伤结算），不足则本次伤害 +{0}%
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  effectiveMaxHpOf,
  STAT_KEYS,
  hasStatDown,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
  fastGetMoveById,
} from '../effects/ops.mjs';
import { applyStatusResult, engineStatusFromClient } from '../statuses.mjs';

const MYSTIC_ID = 4676;

export const MYSTIC_1878_ASSUMPTION =
  '神觉·米斯蒂克（1878）：登场令对手 2 回合属性技能无效且攻击技能无法附加异常与能力下降（未选技则回合末附 2 层蚩庸之锁）；对手使用技能时随机 2 项-1，未触发则当回合攻击/固伤/百分比减伤 50%（不含真伤）并依攻/属技触发下回合先制+1必中或 1/3 粉伤+受攻伤翻倍；蚩庸之锁在场减命中、离场逐回合减层且封属性技及攻击技附加异常与能力下降。';

const roll = (c, p) => (c.random?.() ?? Math.random()) * 100 < p;

export function chiyongLayers(f) {
  return Math.max(0, Math.min(3, f?.traitState?.['counter:chiyong']?.n ?? 0));
}

export function addChiyongLock(target, count, log) {
  if (!target || typeof target !== 'object') return 0;
  const st = ensureTraitState(target);
  const rec = st['counter:chiyong'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n ?? 0;
  const add = Math.max(0, Math.floor(Number(count) || 0));
  const overflow = Math.max(0, before + add - 3);
  rec.n = Math.min(3, before + add);
  st['counter:chiyong'] = rec;
  log?.(`${target.name} 获得 ${add} 层蚩庸之锁（当前 ${rec.n}/3 层）`);
  return overflow;
}

/** 判断攻击方当次攻击技能是否被神觉·米斯蒂克登场压制或离场蚩庸之锁阻断附加异常与能力下降。 */
export function mysticBlocksAttackSideDebuff(attacker, foe) {
  if (!attacker) return false;
  const hasEntrySeal = (attacker.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'blockAttackStatusAndStatDown',
  );
  if (hasEntrySeal) return true;
  return chiyongLayers(attacker) > 0 && foe?.monsterId !== MYSTIC_ID;
}

function resolveMoveCategory(m, data) {
  if (!m) return 0;
  if (m._cat != null) return Number(m._cat);
  if (m.Category != null) return Number(m.Category);
  if (m.category != null) return Number(m.category);
  const found = fastGetMoveById(data, m.id);
  return Number(found?.Category ?? 0);
}

export const misitike4676 = defineSpirit({
  id: MYSTIC_ID,
  slug: 'misitike',
  name: '神觉·米斯蒂克',
  soulId: 'effectIcon:1878',
  coreMoveIds: [37509, 28808, 28809, 37510, 37511, 24837, 19476],
  soulTextIncludes: ['蚩庸之锁', '随机2项能力等级-1'],
  families: ['meta-mystic-1878'],
  assumptions: [MYSTIC_1878_ASSUMPTION],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.s0 = ts?.['mystic:foeNoSkill']?.b === r ? 1 : 0;
    out.s1 = ts?.['mystic:halfDmgRound']?.b === r ? 1 : 0;
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_ATTACK_SIDE_DEBUFF]: {
      priority: 50,
      fn: ({ attacker, defender }) => mysticBlocksAttackSideDebuff(attacker, defender),
    },

    [RULE_CHANNELS.BLOCKS_STATUS_SKILL_PRE_HIT]: {
      priority: 50,
      fn: ({ attacker, defender, log }) => {
        if (!(chiyongLayers(attacker) > 0 && defender?.monsterId !== MYSTIC_ID)) return false;
        log?.(`${attacker.name} 受蚩庸之锁影响，属性技能无效`);
        return true;
      },
    },

    [RULE_CHANNELS.ACCURACY_STAGE_DELTA]: {
      priority: 50,
      fn: ({ attacker, defender }) => (defender?.monsterId === MYSTIC_ID ? -chiyongLayers(attacker) : 0),
    },

    // SE#2212 (溃梦灵言): 3 回合内对手使用威力 <= maxPower 的攻击技时触发异常，未触发则抵挡当次攻击
    [RULE_CHANNELS.PRE_DAMAGE_INTERCEPT]: {
      priority: 50,
      fn: ({ attacker, defender, move, strike, incoming, state, log, random, makeCtx }) => {
        if (!(incoming > 0) || !defender || defender.hp <= 0 || !attacker || !move) return false;
        if ((state?.boss ?? 0) !== 0) return false;
        const effectivePower = strike?.power ?? move.Power ?? 0;
        const lowPowFx = (defender.effects || []).find(
          (e) => !e.delay && (e.turns == null || e.turns > 0)
            && e.spec?.op === 'lowPowerStatusOrBlock'
            && effectivePower <= (e.spec.maxPower ?? 150),
        );
        if (!lowPowFx) return false;
        const sid = engineStatusFromClient(lowPowFx.spec.statusIdx);
        const bctx = makeCtx ? makeCtx(defender, attacker, {}) : null;
        let inflicted = false;
        if (sid != null && !bctx?.blocksStatus?.(attacker, sid)) {
          inflicted = Boolean(applyStatusResult(attacker, sid, null, log, defender, random ?? Math.random)?.succeeded);
        }
        if (!inflicted) {
          log?.(`${defender.name} 溃梦灵言异常未触发，抵挡了对手当次攻击`);
          return true;
        }
        return false;
      },
    },

    // 蚩庸之锁离场递减：米斯蒂克不在场时每回合末减少 1 层
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 50,
      fn: ({ phase, fs, firstOrder, log }) => {
        if (phase !== 'postRound' || !fs) return;
        const order = Array.isArray(firstOrder) ? firstOrder : [0, 1];
        for (const s of order) {
          const f = fs[s];
          const opp = fs[1 - s];
          const chiyong = f?.traitState?.['counter:chiyong'];
          if (f && f.hp > 0 && chiyong?.n > 0 && opp?.monsterId !== MYSTIC_ID) {
            chiyong.n = Math.max(0, chiyong.n - 1);
            log?.(`${f.name} 的蚩庸之锁减少 1 层（剩余 ${chiyong.n} 层）`);
          }
        }
      },
    },
  },

  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe) return false;
      foe.effects ??= [];
      foe.effects.push({
        id: 1878, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
        spec: { op: 'blockStatus', chance: 100 },
      });
      foe.effects.push({
        id: 1878, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
        spec: { op: 'blockAttackStatusAndStatDown' },
      });
      ensureTraitState(self)['mystic:enteredRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0 };
      ctx.log?.(`${self.name} 登场：${foe.name} 2 回合内属性技能无效且攻击技能无法附加异常与能力下降`);
      return true;
    },

    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      const roundNum = getRound(ctx);
      const ent = st['mystic:enteredRound'];
      if (ent?.a === 1 && (ent.b === roundNum || ent.b === roundNum - 1)) {
        ent.a = 0;
        const foeMove = ctx.foeMove;
        if (!foeMove || foeMove.item || foeMove.switch != null) {
          st['mystic:foeNoSkill'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
        }
      }
      return true;
    },

    beforeFoeSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !ctx.move || ctx.move.item || ctx.move.switch != null) return false;

      // S2-1: 仅从未达 -6 的能力池中随机抽取 2 项并校验实际成功降级
      const pool = STAT_KEYS.filter((k) => (foe.stages?.[k] ?? 0) > -6);
      let dropped = false;
      const rand = ctx.random ?? Math.random;
      for (let i = 0; i < 2 && pool.length > 0; i++) {
        const j = Math.floor(rand() * pool.length);
        const k = pool.splice(j, 1)[0];
        if (ctx.canStage?.(foe, -1) !== false) {
          const before = foe.stages?.[k] ?? 0;
          const after = addStage(foe, k, -1);
          if (after < before) dropped = true;
        }
      }

      if (!dropped) {
        const st = ensureTraitState(self);
        st['mystic:halfDmgRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0 };
        ctx.log?.(`${self.name} 弱化未触发，当回合受到攻击/固定/百分比伤害减少 50%`);
        const cat = Number(ctx.move.Category);
        if (cat === 1 || cat === 2) {
          self.effects ??= [];
          self.effects.push({
            id: 1878, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
            spec: { op: 'priority', a: 1 },
          });
          self.effects.push({
            id: 1878, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
            spec: { op: 'sure', allSkills: true },
          });
          ctx.log?.(`${self.name} 下回合全技能先制+1 且必定命中`);
        } else if (cat === 4) {
          const dealt = applyChanneledDamage(ctx, foe, Math.floor(effectiveMaxHpOf(foe) / 3), 'percent');
          foe.effects ??= [];
          foe.effects.push({
            id: 1878, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'target', origin: 'soul',
            spec: { op: 'incomingMul', pct: 100, kind: 'attack' },
          });
          ctx.log?.(`${self.name} 附加 ${dealt} 点百分比伤害且 ${foe.name} 下次受攻伤提升 100%`);
        }
      }
      return true;
    },

    // S2-2: 攻击红伤减半 50%
    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (self?.traitState?.['mystic:halfDmgRound']?.b === getRound(ctx)) {
        ctx.incomingMul = (ctx.incomingMul ?? 1) * 0.5;
        return true;
      }
      return false;
    },

    // S2-2: 仅固伤/百分比伤害减半 50%，排除真实伤害（trueDamage）与属性伤害
    modifyDamage(ctx) {
      if (!isPvpBattle(ctx)) return false;
      if (ctx.channel !== 'fixed' && ctx.channel !== 'percent') return false;
      const self = getSelf(ctx);
      if (self?.traitState?.['mystic:halfDmgRound']?.b === getRound(ctx)) {
        ctx.incomingMul = (ctx.incomingMul ?? 1) * 0.5;
        return true;
      }
      return false;
    },

    turnEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || foe.hp <= 0) return false;
      const mark = self.traitState?.['mystic:foeNoSkill'];
      if (mark?.a === 1 && mark.b === getRound(ctx)) {
        mark.a = 0;
        addChiyongLock(foe, 2, ctx.log);
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 1428 (心朽魂凋): {0}% 使对手全属性 -1，且 {1} 回合内每回合末对手按 6 维向量能力下降
    1428: {
      shape: 'ctvvvvvv',
      label: '全弱化与回合末持续下降',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        if (roll(c, a[0])) h.buffAll(c, -1, c.target);
        const vec = a.slice(2, 8);
        h.grantTurn(c.target, 1428, a[1], { bind: 'foe', spec: { op: 'turnEndStage', vec } });
        c.log?.(`${c.target.name} ${a[1]} 回合内每回合结束能力下降`);
        return true;
      },
    },

    // 1827 (王·御影神罚): 击败对手则令对手下 {0} 次使用的属性技能无效
    1827: {
      shape: 'n',
      label: '击败封下数次属性技',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          if (c.self.hp > 0) {
            h.grantTurn(c.self, 1827, null, {
              countBased: true,
              spec: { op: 'blockStatus', chance: 100, actsOn: 'foe', left: a[0] },
            });
          } else if (c.state?.teams) {
            const foeSide = c.state.fighters?.indexOf(c.target) ?? -1;
            const nextFoe = foeSide >= 0 ? c.state.teams[foeSide]?.find((m) => m !== c.target && m.hp > 0) : null;
            if (nextFoe) {
              h.grantTurn(nextFoe, 1827, null, {
                countBased: true,
                spec: { op: 'blockStatus', chance: 100, left: a[0] },
              });
            }
          }
          c.log?.(`${c.self.name} 击败对手，对手下 ${a[0]} 次属性技能无效`);
          return true;
        }
        return false;
      },
    },

    // 1848 (心朽魂凋): 对手处于能力下降状态时先制 +2 (boss 有效)
    1848: {
      shape: '',
      hooks: ['priority'],
      label: '对手弱化时先制+2',
      apply(c) {
        if (!hasStatDown(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 2;
        return true;
      },
    },

    // 2211 (魂劫骇咒/堕之盛响): 附加 {0} 层蚩庸之锁；溢出则令对手下 {1} 回合先制 -{2}（绑对手，自爆退场后仍留存）
    2211: {
      shape: 'ntn',
      label: '附加蚩庸之锁与溢出降先制',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const overflow = addChiyongLock(c.target, a[0], c.log);
        if (overflow > 0) {
          h.delayedAura(c, 2211, a[1], { op: 'priority', a: -a[2] }, c.target);
          c.log?.(`蚩庸之锁溢出，${c.target.name} 下 ${a[1]} 回合先制-${a[2]}`);
        }
        return true;
      },
    },

    // 2212 (溃梦灵言): {0} 回合内对手使用威力 ≤{1} 攻击技时触发{2}，未触发则抵挡当次攻击
    2212: {
      shape: 'tnD',
      label: '低威力攻击触发异常否则抵挡',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.grantTurn(c.self, 2212, a[0], {
          bind: 'self',
          spec: { op: 'lowPowerStatusOrBlock', maxPower: a[1], statusIdx: a[2] },
        });
        c.log?.(`${c.self.name} ${a[0]} 回合内对手使用威力≤${a[1]} 攻击时触发异常，否则抵挡`);
        return true;
      },
    },

    // 2213 (堕之盛响): 消耗自身全部体力（主动献祭退场，不走受击伤害链路），下只精灵获消耗值 {0}% 的护盾与护罩
    2213: {
      shape: 'p',
      label: '自爆传承护盾与护罩',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        const spent = c.self.hp;
        const grant = Math.floor((spent * a[0]) / 100);
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
        if (side >= 0 && c.state) {
          const ss = ensureSideStateObj(c.state, side);
          ss.nextShield = (ss.nextShield ?? 0) + grant;
          ss.nextBarrier = (ss.nextBarrier ?? 0) + grant;
        }
        c.self.sacrificed = true;
        c.self.hp = 0;
        c.log?.(`${c.self.name} 主动消耗全部 ${spent} 点体力退场，己方下只精灵将获得 ${grant} 点护盾与护罩`);
        return true;
      },
    },

    // 2214 (王·御影神罚): 技能效果时点按蚩庸之锁层数清攻击技 PP（晚于 1114、早于伤害结算），数量不足则本次伤害提升 {0}%
    2214: (h) => ({
      shape: 'p',
      hooks: ['skillEffect'],
      label: '按蚩庸之锁清攻技PP与不足增伤',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const layers = chiyongLayers(c.target);
        if (layers <= 0) return false;
        const atkWithPp = (c.target.moves || []).filter(
          (m) => m.pp > 0 && resolveMoveCategory(m, c.data) !== 4,
        );
        if (atkWithPp.length < layers) {
          applyOutgoingAmp(c.strike ?? c, a[0], { extra: false });
          c.log?.(`${c.target.name} 可清零攻击技能不足 ${layers} 个，${c.self.name} 伤害提升 ${a[0]}%`);
        }
        if (atkWithPp.length > 0) {
          const picked = h.pickSome(atkWithPp, layers, c.random);
          const changed = clearMoveSlotsPp(c.target, picked, c);
          if (changed) c.log?.(`蚩庸之锁触发，令 ${c.target.name} ${picked.length} 个攻击技能 PP 归零`);
        }
        return true;
      },
    }),
  },
});

registerSpiritPlugin(misitike4676, { replace: true });
