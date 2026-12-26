/**
 * Single-File Autonomous Spirit Plugin: #3524 乔列尼德(觉) (effectIcon:2005)
 *
 * Self-contained module owning 3524's:
 *   - Soul compiler (`effectIcon:2005`, text match `逆命之威` & `荒古之慑`)
 *   - Soul primitives (`qiaolienideNimingPassive`, `qiaolienideEntry`, `qiaolienideTurnStart`,
 *     `qiaolienidePrio`, `qiaolienideOutgoing`, `qiaolienideIncoming`, `qiaolienideModifyDamage`,
 *     `qiaolienideBeforeSkill`, `qiaolienideAfterSelfSkill`, `qiaolienideAfterFoeAction`)
 *   - Scoped state lifecycle (`stay`: `qiao:clearRoundAtk`, `qiao:lastCat`, `mark:qiaoFirst`,
 *     `mark:qiaoSamePrio`; `onLeave`: clear `counter:huanggu` and accumulate `ss.huangguLeaveDmg` in PvP)
 *   - Cross-spirit RuleCenter rules:
 *     `INTERCEPT_CRIT_GUARD`, `DEFER_AFTER_FOE_ACTION`, `ON_SKILL_USED_FINALLY`
 *   - Exclusive skill SideEffects (11 ONLY):
 *     `2329, 2332, 2330, 1234, 1930, 2337, 2331, 1837, 2334, 2333, 1289`
 *     (Shared SEs `2171, 2327, 872, 843, 191, 1239, 881, 837, 1568, 760, 885` and generic `793, 1290` stay shared.)
 *   - Gap-audit fix:
 *     · L118 (`SE#1289`): grants ONE shared `{ hits: a[0], spec: { op: 'blockAnySkill' } }` aura
 *       instead of two separate `blockAttack` + `blockStatus` auras, so either an attack or status
 *       skill consumes the single charge and removes it immediately.
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
  currentRound,
  STAT_KEYS,
  addStage,
  clearStageSign,
  copyStages,
} from '../kernel/index.mjs';
import { applyChanneledDamage } from '../effects/ops.mjs';
import {
  CLIENT_STATUS_NAMES,
  engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import {
  putStatus,
  rollStatusChance,
  STATUS_LISTS,
} from '../effects/conditional-status.mjs';

export const QIAOLIENIDE_ID = 3524;
export const QIAOLIENIDE_2005_SOUL = 'effectIcon:2005';

export const QIAOLIENIDE_2005_ASSUMPTION =
  '乔列尼德（2005 觉醒）：1v1 默认己方存活 1 只、阵亡 0 只（6v6 读 teamAlive/teamDead）；登场六档：每活 1 只 100 护盾、每活 2 只 1 次必暴+消回合、每活 3 只 1 次抵挡致命一击并消除自身回合类效果、每死 1 只攻击伤害 +10%、每死 2 只 1 次被攻击当回合非真伤减半、每死 3 只荒古之慑 +1 层；每满足 2 项 1 次进入衍化类异常（冰封/焚烬/诅咒/感染/空定）后立即结束之（正常转化）；按所选技能类型与上次同/不同触发先制+1/回血+粉伤及逆命之威/荒古之慑。';

const eng = (idx) => engineStatusFromClient(idx);
const NON_RESTRICTED_STATUS_IDS = STATUS_LISTS[176].names.map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)));

function clearedRound(c) {
  const r = c.clearRound(c.target);
  if (r.blocked) c.log(`${c.target.name} 的回合类效果受保护，消除失败`);
  else if (r.cleared === 0) c.log(`${c.target.name} 没有可消除的回合类效果`);
  else c.log(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
  return !r.blocked && r.cleared > 0;
}

// =================== 乔列尼德(觉) Helpers ===================

export function nimingLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.['counter:niming']?.n ?? 0));
}

export function gainNimingLayers(fighter, delta, log) {
  if (!fighter || !(delta > 0)) return 0;
  const st = ensureTraitState(fighter);
  const rec = st['counter:niming'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n ?? 0;
  rec.n = Math.min(5, before + delta);
  st['counter:niming'] = rec;
  const gained = rec.n - before;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 层逆命之威（当前 ${rec.n} 层）`);
  return gained;
}

export function huangguLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.['counter:huanggu']?.n ?? 0));
}

export function gainHuangguLayers(target, delta, log) {
  if (!target || !(delta > 0)) return 0;
  const st = ensureTraitState(target);
  const rec = st['counter:huanggu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n ?? 0;
  rec.n = Math.min(5, before + delta);
  st['counter:huanggu'] = rec;
  const gained = rec.n - before;
  if (gained > 0) log?.(`${target.name} 被附加 ${gained} 层荒古之慑（当前 ${rec.n} 层）`);
  return gained;
}

/** 乔列尼德 (2005)：每存活3只，下1次被致命一击命中时消除自身回合类效果并抵挡之。 */
export function hasQiaoCritGuard(fighter) {
  return (fighter?.traitState?.['qiao:critGuard']?.n ?? 0) > 0;
}

export function consumeQiaoCritGuard(target, log, clearRound) {
  const rec = target?.traitState?.['qiao:critGuard'];
  if (!(rec?.n > 0)) return false;
  rec.n -= 1;
  const r = typeof clearRound === 'function' ? clearRound(target) : null;
  log?.(`${target.name} 被致命一击命中，消除自身回合类效果${r?.cleared ? `（${r.cleared} 个）` : ''}并抵挡之（剩余 ${rec.n} 次）`);
  return true;
}

/** 乔列尼德 (2005)：衍化类异常（控制类、结束后转化）——冰封/焚烬/诅咒/感染/空定。 */
export function isEvolvingStatusDef(def) {
  return Boolean(def) && def.tab === 1 && def.control === true && ['ice', 'ash', 'curse', 'infect', 'kongding'].includes(def.onEnd);
}

// =================== 单文件插件注册 ===================

export const qiaolienide3524 = defineSpirit({
  id: QIAOLIENIDE_ID,
  slug: 'qiaolienide',
  name: '乔列尼德',
  soulId: QIAOLIENIDE_2005_SOUL,
  coreMoveIds: [38076, 38075, 29142, 38074, 25892],
  soulTextIncludes: ['逆命之威', '荒古之慑'],
  families: ['meta-qiaolienide-2005'],
  assumptions: [QIAOLIENIDE_2005_ASSUMPTION],
  compilerPriority: 200,

  observe(f, _ctx, out) {
    const ts = f.traitState;
    out.s0 = (ts?.['qiao:critGuard']?.n ?? 0) > 0 ? 1 : 0;
    out.s1 = Math.min(1, (ts?.['qiao:halfCharges']?.n ?? 0) / 3);
    out.s2 = (ts?.['qiao:endEvolve']?.a ?? 0) === 1 ? 1 : 0;
  },

  soulRules: [
    { op: 'qiaolienideNimingPassive' },
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideEntry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideTurnStart' }] },
    { hook: 'priority', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienidePrio' }] },
    { hook: 'modifyOutgoing', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideOutgoing' }] },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideIncoming' }] },
    { hook: 'modifyDamage', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideModifyDamage' }] },
    { hook: 'beforeSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideBeforeSkill' }] },
    { hook: 'afterSkill', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideAfterSelfSkill' }] },
    { hook: 'afterFoeAction', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'qiaolienideAfterFoeAction' }] },
  ],

  state: {
    stay: ['qiao:clearRoundAtk', 'qiao:lastCat', 'mark:qiaoFirst', 'mark:qiaoSamePrio'],
    onLeave(f, switchCtx) {
      const layers = huangguLayers(f);
      if (f?.traitState && 'counter:huanggu' in f.traitState) {
        delete f.traitState['counter:huanggu'];
      }
      if (layers > 0 && switchCtx?.state && isPvpBattle(switchCtx.state)) {
        const leaveSide = (switchCtx.side === 0 || switchCtx.side === 1)
          ? switchCtx.side
          : fighterSide(switchCtx.state, f);
        const ss = ensureSideStateObj(switchCtx.state, leaveSide);
        if (ss) ss.huangguLeaveDmg = (ss.huangguLeaveDmg ?? 0) + layers;
      }
    },
  },

  rules: {
    [RULE_CHANNELS.INTERCEPT_CRIT_GUARD]: {
      priority: 20,
      fn: ({ target, state, critSuppressed, log, clearRound }) => {
        if ((state?.boss ?? 0) !== 0 || !hasQiaoCritGuard(target)) return undefined;
        if (!critSuppressed) consumeQiaoCritGuard(target, log, clearRound);
        return { op: 'qiaoCritGuard' };
      },
    },
    [RULE_CHANNELS.DEFER_AFTER_FOE_ACTION]: {
      priority: 20,
      fn: ({ defender }) => defender?.monsterId === QIAOLIENIDE_ID,
    },
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 20,
      fn: ({ target, self, side, makeCtx, emitTrait }) => {
        if (target?.monsterId !== QIAOLIENIDE_ID || !(target.hp > 0) || !target.traits?.length) return false;
        emitTrait?.('afterFoeAction', makeCtx(target, self, { side: 1 - side }), target.traits);
        return true;
      },
    },
  },

  primitives: {
    qiaolienideNimingPassive() {
      return false;
    },

    // 乔列尼德 (2005) 登场效果（按己方存活/阵亡精灵数，1v1默认1活0死，兼容6v6传入）
    qiaolienideEntry(_node, ctx) {
      if (isApprox(ctx)) return false;
      const alive = ctx.self.teamAlive ?? 1;
      const dead = ctx.self.teamDead ?? 0;
      if (alive > 0) ctx.addShield?.(ctx.self, alive * 100);
      const st = ensureTraitState(ctx.self);
      const critCharges = Math.floor(alive / 2);
      if (critCharges > 0) {
        ctx.grantMustCrit?.(ctx.self, { hits: critCharges });
        st['qiao:clearRoundAtk'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: critCharges };
      }
      if (dead > 0) {
        st['qiao:deadBonusPct'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: dead * 10 };
      }
      const extraHuanggu = Math.floor(dead / 3);
      if (extraHuanggu > 0) {
        st['qiao:extraHuanggu'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: extraHuanggu };
      }
      // 每存活3只：下1次被致命一击命中时消除自身回合类效果并抵挡之
      const critGuard = Math.floor(alive / 3);
      if (critGuard > 0) st['qiao:critGuard'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: critGuard };
      else delete st['qiao:critGuard'];
      // 每阵亡2只：下1次被攻击时当回合受到的非真实伤害减半
      const halfCharges = Math.floor(dead / 2);
      if (halfCharges > 0) st['qiao:halfCharges'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: halfCharges };
      else delete st['qiao:halfCharges'];
      // 每满足2项（六档登场条款中计数≥1者）：下1次进入衍化类异常状态后结束之
      const satisfied = Math.min(3, Math.max(0, alive)) + Math.min(3, Math.max(0, dead));
      const evoCharges = Math.floor(satisfied / 2);
      if (evoCharges > 0) st['qiao:endEvolve'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: evoCharges };
      else delete st['qiao:endEvolve'];
      return true;
    },

    // 乔列尼德 (2005) 每阵亡2只：下1次被攻击时（消耗 1 次）当回合受到的红伤减半
    qiaolienideIncoming(_node, ctx) {
      const st = ctx.self.traitState;
      if (!st) return false;
      const roundNum = currentRound(ctx);
      if (st['qiao:halfRound']?.b === roundNum) {
        ctx.incomingMul *= 0.5;
        return true;
      }
      if (isApprox(ctx) || !(st['qiao:halfCharges']?.n > 0)) return false;
      st['qiao:halfCharges'].n -= 1;
      st['qiao:halfRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
      ctx.incomingMul *= 0.5;
      ctx.log?.(`${ctx.self.name} 被攻击，当回合受到的非真实伤害减半`);
      return true;
    },

    // 乔列尼德 (2005) 减半回合内的固伤/百分比等非真实伤害同样减半
    qiaolienideModifyDamage(_node, ctx) {
      if (ctx.channel === 'trueDamage') return false;
      const roundNum = currentRound(ctx);
      if (ctx.self.traitState?.['qiao:halfRound']?.b !== roundNum) return false;
      ctx.incomingMul *= 0.5;
      return true;
    },

    // 乔列尼德 (2005) 回合开始：按所选技能类型与上次是否相同执行不同分支
    qiaolienideTurnStart(_node, ctx) {
      if (isApprox(ctx)) return false;
      const move = ctx.selectedMove;
      if (!move || move.item || move.switch != null) return false;
      const st = ensureTraitState(ctx.self);
      const cat = Number(move.Category) === 4 ? 4 : 1;
      const prevCat = st['qiao:lastCat']?.n ?? null;
      const roundNum = currentRound(ctx);
      if (prevCat == null) {
        st['mark:qiaoFirst'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
      } else if (prevCat === cat) {
        for (const slot of ctx.self.moves || []) slot.pp = Math.min(slot.maxPp, slot.pp + 1);
        st['mark:qiaoSamePrio'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
        ctx.log?.(`${ctx.self.name} 与上次技能类型相同，全技能 PP+1 且当回合先制+1`);
      } else {
        const gained = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 3));
        st['qiao:diffPink'] = { k: 'counter', a: 1, p: 0, l: 0, b: roundNum, e: 0, n: gained };
        ctx.log?.(`${ctx.self.name} 与上次技能类型不同，恢复 ${gained} 点体力`);
      }
      return true;
    },

    qiaolienidePrio(_node, ctx) {
      const roundNum = currentRound(ctx);
      if (ctx.self.traitState?.['mark:qiaoSamePrio']?.b === roundNum) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    qiaolienideOutgoing(_node, ctx) {
      const pct = ctx.self.traitState?.['qiao:deadBonusPct']?.n ?? 0;
      if (pct > 0) {
        ctx.outgoingMul *= (100 + pct) / 100;
        return true;
      }
      return false;
    },

    qiaolienideBeforeSkill(_node, ctx) {
      if (isApprox(ctx) || !ctx.move) return false;
      const st = ensureTraitState(ctx.self);
      st['qiao:lastCat'] = { k: 'counter', a: 1, p: 0, l: 0, b: currentRound(ctx), e: 0, n: Number(ctx.move.Category) === 4 ? 4 : 1 };
      const clearAtk = st['qiao:clearRoundAtk'];
      if (clearAtk?.n > 0 && [1, 2].includes(Number(ctx.move.Category)) && ctx.foe?.hp > 0) {
        clearAtk.n -= 1;
        ctx.clearRound?.(ctx.foe);
      }
      return true;
    },

    qiaolienideAfterSelfSkill(_node, ctx) {
      if (isApprox(ctx)) return false;
      const st = ensureTraitState(ctx.self);
      const roundNum = currentRound(ctx);
      const diff = st['qiao:diffPink'];
      if (diff && diff.b === roundNum && diff.n > 0 && ctx.foe?.hp > 0) {
        const dealt = applyChanneledDamage(ctx, ctx.foe, diff.n, 'percent');
        ctx.log?.(`${ctx.self.name} 行动后附加恢复量等额的 ${dealt} 点百分比伤害`);
        diff.n = 0;
      }
      if (st['mark:qiaoFirst']?.b !== roundNum && ctx.foe?.hp > 0) {
        const add = 1 + (st['qiao:extraHuanggu']?.n ?? 0);
        gainHuangguLayers(ctx.foe, add, ctx.log);
      }
      return true;
    },

    qiaolienideAfterFoeAction(_node, ctx) {
      if (isApprox(ctx)) return false;
      const roundNum = currentRound(ctx);
      const mark = ctx.self.traitState?.['mark:qiaoFirst'];
      if (mark?.a === 1 && mark.b === roundNum) {
        mark.a = 0;
        gainNimingLayers(ctx.self, 1, ctx.log);
        return true;
      }
      return false;
    },
  },

  // 仅注册 11 项 3524 专属 SideEffect
  sideEffects: {
    // 2329 (王·御古夷庚, Category 4): 复制对手能力等级，总和增加获逆命之威，否则附加荒古之慑
    2329: {
      shape: '',
      label: '复制对手能力等级，总和增加获逆命之威，否则附加荒古之慑',
      after(c) {
        const beforeSum = STAT_KEYS.reduce((s, k) => s + c.self.stages[k], 0);
        copyStages(c.target, c.self);
        const afterSum = STAT_KEYS.reduce((s, k) => s + c.self.stages[k], 0);
        c.log(`${c.self.name} 复制了 ${c.target.name} 的能力等级`);
        if (afterSum > beforeSum) {
          gainNimingLayers(c.self, 1, c.log);
        } else {
          const n = nimingLayers(c.self);
          if (n > 0) gainHuangguLayers(c.target, n, c.log);
        }
        return true;
      },
    },

    // 2332 (王·御古夷庚, Category 4): 解除自身异常状态，成功则下N回合对手无法主动切换精灵
    2332: {
      shape: 't',
      label: '解除自身异常状态，成功则下N回合对手无法主动切换精灵',
      after(c, a, h) {
        if (!c.self.statuses?.length) return false;
        clearStatuses(c.self, c);
        c.log(`${c.self.name} 解除了自身全部异常状态`);
        h.delayedAura(c, 2332, a[0], { op: 'switchBlock' }, c.target);
        return true;
      },
    },

    // 2330 (王·御古夷庚, Category 4): 附加上回合双方所受固定伤害之和百分比伤害
    2330: {
      shape: 'p',
      label: '附加上回合双方所受固定伤害之和百分比伤害',
      after(c, a, h) {
        const sum = c.state?.prevRoundFixedDmg ?? 0;
        const amount = Math.floor((sum * a[0]) / 100);
        if (!(amount > 0)) return false;
        const dealt = h.applyPink(c, c.target, amount);
        c.log(`${c.target.name} 受到上回合固伤之和 ${a[0]}% 的 ${dealt} 点百分比伤害`);
        return dealt > 0;
      },
    },

    // 1234 (龙寤揭天, Category 1): 消除对手回合类效果，成功则对手全属性下降
    1234: {
      shape: 'n',
      label: '消除对手回合类效果，成功则对手全属性下降',
      skillEffect(c, a, h) {
        if (!clearedRound(c)) return false;
        return h.buffAll(c, -a[0], c.target);
      },
    },

    // 1930 (龙寤揭天, Category 1): 自身每有N级先制连击次数+M，最高连击K次
    1930: {
      shape: 'nnn',
      label: '自身每有N级先制连击次数+M，最高连击K次',
      hooks: ['hitCount'],
      apply: () => true,
      hitCount: (args, _rand, prio = 0) => Math.min(args[2], 1 + Math.floor(Math.max(0, prio) / Math.max(1, args[0])) * args[1]),
    },

    // 2337 (龙寤揭天, Category 1): 造成攻击伤害高于N时随机附加M种非限制类异常
    2337: {
      shape: 'nn',
      label: '造成攻击伤害高于N时随机附加M种非限制类异常',
      after(c, a, h) {
        if (!(c.dealt > a[0])) return false;
        let applied = false;
        const picks = h.pickSome(NON_RESTRICTED_STATUS_IDS, Math.min(a[1], NON_RESTRICTED_STATUS_IDS.length), c.random);
        for (const sid of picks) applied = putStatus(c, 'foe', sid) || applied;
        return applied;
      },
    },

    // 2331 (王·千秋稽首, Category 1): 无视攻击免疫，成功则消除对手回合类效果
    2331: {
      shape: '',
      label: '无视攻击免疫，成功则消除对手回合类效果',
      hooks: ['skillEffect'],
      ignoreAttackImmune: true,
      apply(c) {
        if (!c.ignoredAttackImmune) return false;
        return clearedRound(c);
      },
    },

    // 1837 (王·千秋稽首, Category 1): 概率异常，未触发则令自身全属性下降
    1837: {
      shape: 'cDn',
      label: '概率异常，未触发则令自身全属性下降',
      after(c, a, h) {
        if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
        return h.buffAll(c, -a[2], c.self);
      },
    },

    // 2334 (王·千秋稽首, Category 1): 打出致命一击时下N回合免疫受到的攻击
    2334: {
      shape: 't',
      label: '打出致命一击时下N回合免疫受到的攻击',
      after(c, a) {
        if (!c.crit) return false;
        c.grantAttackImmune(c.self, { turns: a[0] + 1 });
        return true;
      },
    },

    // 2333 (王·千秋稽首, Category 1): 击败对手按荒古之慑增上限并回满血，未击败则回已损体力百分比
    2333: {
      shape: 'np',
      label: '击败对手按荒古之慑增上限并回满血，未击败则回已损体力百分比',
      after(c, a, h) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          const layers = huangguLayers(c.target);
          if (layers > 0) c.self.maxHp += layers * a[0];
          const gained = h.skillHeal(c, c.self, c.self.maxHp - c.self.hp);
          c.log(`${c.self.name} 击败对手，体力上限+${layers * a[0]} 并恢复 ${gained} 点体力`);
          return true;
        }
        const lost = c.self.maxHp - c.self.hp;
        const gained = h.skillHeal(c, c.self, Math.floor((lost * a[1]) / 100));
        c.log(`${c.self.name} 未击败对手，恢复已损失体力 ${a[1]}%（${gained} 点）`);
        return gained > 0;
      },
    },

    // 1289 (洪荒龙威, Category 4): 双倍弹弱（不受锁弱化影响）；成功则对手下 a[0] 次技能无效（共享 1 次 blockAnySkill，修复 Gap Audit L118）
    1289: {
      shape: 'n',
      label: '双倍弹弱，成功则对手下N次技能无效',
      after(c, a, h) {
        const drops = {};
        for (const k of STAT_KEYS) {
          if ((c.self.stages?.[k] ?? 0) < 0) drops[k] = c.self.stages[k];
        }
        if (!Object.keys(drops).length) return false;
        clearStageSign(c.self, 'down');
        let appliedAny = false;
        if (!c.blocksStatDown?.(c.target) && c.canStage(c.target, -1)) {
          for (const [k, v] of Object.entries(drops)) {
            const prev = c.target.stages[k];
            addStage(c.target, k, v * 2);
            if (c.target.stages[k] !== prev) appliedAny = true;
          }
        }
        if (appliedAny) {
          h.grantTurn(c.target, 1289, null, { hits: a[0], spec: { op: 'blockAnySkill' } });
          c.log(`${c.self.name} 双倍反馈能力下降成功，${c.target.name} 下 ${a[0]} 次技能无效`);
        }
        return appliedAny;
      },
    },
  },
});

registerSpiritPlugin(qiaolienide3524, { replace: true });
