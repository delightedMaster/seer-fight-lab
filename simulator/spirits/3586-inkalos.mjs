/**
 * Single-File Autonomous Spirit Plugin: #3586 战之狂热·英卡洛斯 (effectIcon:879)
 *
 * Self-contained module owning 3586's:
 *   - Soul text matching (`战之狂热形态` & `圣战祝福`) & rules:
 *     · S1:   受到的攻击克制倍数最高为 2 倍（`RULE_CHANNELS.MAX_TYPE_MULTIPLIER`）
 *     · S2:   伤害抗性减免额外提高 15%（固伤/百分比抗性，`resist:extraPct`）
 *     · S3:   免疫所有异常状态（`immuneStatus`）
 *     · S4-1: 受击红伤 < 280：自身随机 3 项属性+1 且使对手随机 1 项技能 PP 归零
 *     · S4-2: 受击红伤 > 280：对手随机 3 项属性-1 且下回合自身受到攻击伤害减少 50%
 *     · S5:   圣战祝福（Gap Audit L115 修复）：每场限 1 次，首次致死记录 `inkalos:blessingUsed`
 *             与 `inkalos:blessingRound`（`b: round`），残留 1/2 最大体力、附加等量百分比伤害并双消对手；
 *             同一回合内再次受致死伤害（含非红伤，经 `NON_RED_SOUL_SURVIVE` + `surviveLethal` / `onKo`）
 *             继续保留 1/2 最大体力
 *   - Cross-spirit RuleCenter channels:
 *     `MAX_TYPE_MULTIPLIER`, `NON_RED_SOUL_SURVIVE`
 *   - Exclusive skill SideEffects (7 ONLY; shared `842, 101, 922, 885, 1239, 1751, 619, 2351, 797, 1156, 811` stay in `effects/`):
 *     `970, 1336, 1337, 511, 1017, 2353, 2350`
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  hasTraitOp,
  STAT_KEYS,
} from '../kernel/index.mjs';
import { pickObservedStageKeys } from '../kernel/observed-reconcile.mjs';
import {
  addStage,
  applyChanneledDamage,
  breakShield,
  clearFoeStatUps,
  clearMoveSlotsPp,
  hasStatDown,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { reverseFoeUp } from '../effects/conditional-stage.mjs';
import { procShieldBreakAuras } from '../effects/meta-batch1b.mjs';
import { engineStatusFromClient } from '../statuses.mjs';

export const INKALOS_ID = 3586;

export const INKALOS_879_ASSUMPTION =
  '战之狂热·英卡洛斯（879）：出场进入战之狂热形态（受击克制上限 2 倍、固伤/百分比抗性减免额外 +15%、不含暴击抗、免疫异常）；受击低于/高于 280 分别触发随机强化+清 PP 或弱化+下回合减伤 50%；受到致命伤害时触发 1 次圣战祝福（每场 1 次：保留 1/2 最大体力、造成等量百分比伤害并双消对手），触发当回合内每次再次受致命伤害继续保留 1/2 最大体力（含非红伤）。';

const eng = (idx) => engineStatusFromClient(idx);

function hasInkalosSoul(f) {
  if (!f || f.monsterId !== INKALOS_ID || !f.traits?.length) return false;
  return hasTraitOp(f, 'inkalosHolyBlessing')
    || hasTraitOp(f, 'inkalosFrenzyEntry')
    || hasTraitOp(f, 'inkalosTypeCapPassive')
    || hasTraitOp(f, 'spirit:3586:onKo');
}

function isBlessingWindowActive(fighter, round) {
  const rec = fighter?.traitState?.['inkalos:blessingRound'];
  return Boolean(rec?.a === 1 && rec.b === round);
}

function clearedRound(c) {
  const r = c.clearRound ? c.clearRound(c.target) : { cleared: 0, blocked: false };
  if (r.blocked) c.log?.(`${c.target.name} 的回合类效果受保护，消除失败`);
  else if (r.cleared === 0) c.log?.(`${c.target.name} 没有可消除的回合类效果`);
  else c.log?.(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
  return !r.blocked && r.cleared > 0;
}

// =================== 单文件插件注册 ===================

export const inkalos3586 = defineSpirit({
  id: INKALOS_ID,
  slug: 'inkalos',
  name: '战之狂热·英卡洛斯',
  soulId: 'effectIcon:879',
  coreMoveIds: [31897, 38119, 26057, 26056, 31894],
  soulTextIncludes: ['战之狂热形态', '圣战祝福'],
  families: ['meta-inkalos-879'],
  assumptions: [INKALOS_879_ASSUMPTION],
  compilerPriority: 200,
  meta: { onKoRebirthOnly: true, skipOneHpLethalProbe: true },

  observe(f, _ctx, out) {
    const ts = f.traitState;
    const used = ts?.['once:inkalosBlessing']?.a === 1 || ts?.['inkalos:blessingUsed']?.a === 1;
    out.reviveAvailable = used ? 0 : 1;
  },

  // 注意：resist:extraPct / once:inkalosBlessing / inkalos:blessingUsed / inkalos:blessingRound 需跨切换保留
  state: {},

  rules: {
    // S1: 受到的攻击克制倍数最高为 2 倍（取代旧 inkalosTypeCapPassive 硬编码检查）
    [RULE_CHANNELS.MAX_TYPE_MULTIPLIER]: {
      priority: 20,
      fn: ({ defender, state }) => {
        if (!isPvpBattle(state) || !hasInkalosSoul(defender)) return null;
        return 2;
      },
    },

    // S5 (Gap Audit L115): 圣战祝福激活的 1 回合窗口内，非红伤致死同样进入 surviveLethal 残留 1/2 体力
    [RULE_CHANNELS.NON_RED_SOUL_SURVIVE]: {
      priority: 25,
      fn: ({ fighter, amount, hpBefore, state }) => {
        if (!isPvpBattle(state) || !hasInkalosSoul(fighter)) return false;
        if (!(amount >= hpBefore)) return false;
        return isBlessingWindowActive(fighter, state?.round ?? -1);
      },
    },

    // Observed-replay probe: 3586 受粉伤致死触发圣战祝福（如 0 红伤粉伤斩杀残血 3586，即时消强断回合+回半血）
    [RULE_CHANNELS.OBSERVED_LETHAL_PROBE]: {
      priority: 20,
      fn: ({ target, targetHpBefore, targetHpAfter, endFoeHp, selfHadStatUpBefore, selfClearedStatUpAfter }) => {
        if (target?.monsterId !== INKALOS_ID) return false;
        if (target.traitState?.['once:shengzhanBlessing']?.a) return false;
        const postTargetHp = targetHpAfter ?? endFoeHp ?? 0;
        return (
          targetHpBefore > 0
          && targetHpBefore < Math.floor(target.maxHp * 0.45)
          && postTargetHp >= targetHpBefore + Math.floor(target.maxHp * 0.35)
          && selfHadStatUpBefore
          && selfClearedStatUpAfter
        );
      },
    },
  },

  primitives: {
    inkalosTypeCapPassive() { return false; },

    // S2: 出场进入战之狂热形态：伤害抗性减免额外提高 15%（不含暴击抗，由 resistance.mjs 排除 3586）
    inkalosFrenzyEntry(node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTraitState(ctx.self);
      const pct = node?.pct ?? 15;
      st['resist:extraPct'] = { k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: pct };
      ctx.log?.(`${ctx.self.name} 进入战之狂热形态，伤害抗性减免额外提高 ${pct}%`);
      return true;
    },

    // S4-1 / S4-2: 受击 <280 随机 3 项+1 + 对手随机 1 技能 PP 归零；>280 对手随机 3 项-1 + 下回合减伤 50%
    inkalosHitCounter(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const dealt = ctx.dealt ?? 0;
      if (dealt < 280) {
        const pick3 = pickObservedStageKeys(ctx, ctx.self, STAT_KEYS, 3, 1);
        for (const k of pick3) addStage(ctx.self, k, 1);
        const avail = (ctx.foe.moves || []).filter((m) => m.pp > 0);
        if (avail.length) {
          const pickMove = avail[Math.floor(ctx.random() * avail.length)];
          clearMoveSlotsPp(ctx.foe, [pickMove], ctx);
        }
        ctx.log?.(`${ctx.self.name} 受击低于 280，随机 3 项属性+1 且使对手随机 1 项技能 PP 归零`);
        return true;
      }
      if (dealt > 280) {
        const pick3 = pickObservedStageKeys(ctx, ctx.foe, STAT_KEYS, 3, -1);
        for (const k of pick3) {
          if (ctx.canStage?.(ctx.foe, -1) !== false) addStage(ctx.foe, k, -1);
        }
        ctx.self.effects.push({
          id: 879, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
          spec: { op: 'incoming', kind: 'attack', pct: 50 },
        });
        ctx.log?.(`${ctx.self.name} 受击高于 280，对手随机 3 项属性-1 且下回合自身受到攻击伤害减少 50%`);
        return true;
      }
      return false;
    },

    // S5 (Gap Audit L115): 同回合重复致死保护（经 soulSurvive 拦截红伤及 NON_RED_SOUL_SURVIVE 放行的非红伤）
    inkalosEndureLethal(_node, ctx) {
      if (ctx.approx || !ctx.self || ctx.self.hp <= 0) return false;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (!isBlessingWindowActive(ctx.self, roundNum)) return false;
      const keep = Math.max(1, Math.floor(ctx.self.maxHp / 2));
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, keep);
      return true;
    },

    // S5 (Gap Audit L115): 圣战祝福（每场 1 次触发完整粉伤+双消，并记录同回合重复留半血窗口）
    inkalosHolyBlessing(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureTraitState(ctx.self);
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      const amount = Math.max(1, Math.floor(ctx.self.maxHp / 2));
      if (isBlessingWindowActive(ctx.self, roundNum)) {
        ctx.self.hp = amount;
        ctx.log?.(`${ctx.self.name} 圣战祝福生效中，本回合再次受到致命伤害保留最大体力的 1/2（${amount}）`);
        return true;
      }
      if (st['inkalos:blessingUsed']?.a === 1 || st['once:inkalosBlessing']?.a === 1) return false;
      st['once:inkalosBlessing'] = { k: 'mark', a: 1, p: 0, l: 1, b: roundNum, e: 0 };
      st['inkalos:blessingUsed'] = { k: 'mark', a: 1, p: 0, l: 1, b: roundNum, e: 0 };
      st['inkalos:blessingRound'] = { k: 'mark', a: 1, p: 0, l: 1, b: roundNum, e: 0 };
      ctx.self.hp = amount;
      ctx.log?.(`${ctx.self.name} 死亡时得到圣战祝福，恢复最大体力的 1/2（${amount}）`);
      if (ctx.foe && ctx.foe.hp > 0) {
        const dealt = applyChanneledDamage(ctx, ctx.foe, amount, 'percent');
        const foeUp = clearFoeStatUps(ctx, ctx.foe);
        ctx.clearRound?.(ctx.foe);
        ctx.log?.(`${ctx.self.name} 圣战祝福对 ${ctx.foe.name} 造成 ${dealt} 点百分比伤害${foeUp.changed ? '，消除其能力提升' : ''}并消除其回合类效果`);
      }
      return true;
    },
  },

  // inkalosHolyBlessing 保持命名以匹配 engine.mjs IMMEDIATE_REBIRTH_OPS
  soulRules: [
    { op: 'inkalosTypeCapPassive' },
    { if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'immuneStatus' }] },
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'inkalosFrenzyEntry', pct: 15 }] },
    { hook: 'afterHit', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'inkalosHitCounter' }] },
    { hook: 'surviveLethal', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'inkalosEndureLethal' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'inkalosHolyBlessing' }] },
  ],

  // 仅注册 7 项 3586 专属 SideEffect（共享 SE 842, 101, 922, 885, 1239, 1751, 619, 2351, 797, 1156, 811 留存原批次）
  sideEffects: {
    // 511 (幻影双刃): 概率威力翻倍，低血提升概率
    511: {
      shape: 'cfp',
      label: '概率威力翻倍，低血提升概率',
      power(c, a) {
        const low = c.self.hp < c.self.maxHp / a[1];
        const chance = Math.min(100, a[0] + (low ? a[2] : 0));
        if (c.random() * 100 >= chance) return false;
        c.power *= 2;
        c.log?.(`${c.self.name} 触发威力翻倍（概率 ${chance}%）`);
        return true;
      },
    },

    // 970 (赤华断刃): 双倍反转对手能力提升，成功下回合先制+N，失败则消除（原 immediateStageEffects，必须挂 skillEffect）
    970: {
      shape: 'i',
      label: '双倍反转对手能力提升，成功下回合先制+N，失败则消除',
      skillEffect(c, a, h) {
        const got = reverseFoeUp({ ...c, h });
        if (Object.keys(got).length) {
          const extraVec = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy'].map((k) => -(got[k] ?? 0));
          h.applyStageVector(c, c.target, extraVec);
          c.self.nextPriority = (c.self.nextPriority ?? 0) + a[0];
          c.log?.(`${c.self.name} 双倍反转成功，下回合先制+${a[0]}`);
          return true;
        }
        if (clearFoeStatUps(c, c.target).changed) {
          c.log?.(`${c.target.name} 反转失败，能力提升被消除`);
          return true;
        }
        return false;
      },
    },

    // 1336 (战之狂热, Cat 4 留 after): N 回合内每次使用技能附加体力与攻击总和百分比伤害
    1336: {
      shape: 'tp',
      label: 'N回合内每次使用技能附加体力与攻击总和百分比伤害',
      after(c, a, h) {
        h.grantTurn(c.self, 1336, a[0], { gate: 'skill', born: c.round, spec: { op: 'hpAtkPctDamage', pct: a[1] } });
        h.announceTurn(c, c.self, 1336, a[0]);
        return true;
      },
    },

    // 1017 (日月无光): 消耗自身所有护盾值造成等量固定伤害（触发破盾光环）
    1017: {
      shape: '',
      label: '消耗自身所有护盾值造成等量固定伤害',
      after(c, _a, h) {
        const amt = c.self.shield ?? 0;
        if (!(amt > 0)) return false;
        breakShield(c.self, c.target, c, { triggerBreak: false });
        const dealt = h.hurt(c, c.target, { fixed: amt }, 'fixed');
        c.log?.(`${c.self.name} 消耗全部 ${amt} 点护盾，造成 ${dealt} 点固定伤害`);
        procShieldBreakAuras(c.self, c.target, c);
        return dealt > 0;
      },
    },

    // 1337 (洪荒战威破): 高血概率异常，未触发则消除对手回合类效果
    1337: {
      shape: 'cDD',
      label: '高血概率异常，未触发则消除对手回合类效果',
      skillEffect(c, a) {
        const triggered = c.self.hp > c.target.hp && rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]));
        if (triggered) return true;
        return clearedRound(c);
      },
    },

    // 2350 (虐饕伏苍斩): 攻击伤害不低于已损体力 a[0]%，对手无能力下降时翻倍且 100% 终伤吸血
    2350: (h) => ({
      shape: 'p',
      label: '低体保底攻击伤害与条件全额吸血',
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (c.hook === 'skillEffect' && c.hit && c.strike) {
          const lost = Math.max(0, c.self.maxHp - c.self.hp);
          const noDown = !hasStatDown(c.target);
          const pct = noDown ? a[0] * 2 : a[0];
          c.strike.preReduceFloor = Math.max(c.strike.preReduceFloor ?? 0, Math.floor((lost * pct) / 100));
          c.strike.heal2350 = noDown;
        } else if (c.hook === 'afterAttackDamage') {
          if (c.strike?.heal2350 && c.strikeDamage > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, c.strikeDamage);
            c.log?.(`${c.self.name} 虐饕伏苍斩将 ${c.strikeDamage} 点攻击伤害恢复为 ${g} 点体力`);
          }
        }
      },
    }),

    // 2353 (虐饕伏苍斩): 消耗自身护盾（触发破盾光环）/ 无盾耗 30% 最大体力至最少 1 血，并附加等量固伤
    2353: (h) => ({
      shape: 'p',
      label: '耗盾或耗体力并附加等量固定伤害',
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (!c.strike) return;
        if (c.hook === 'skillEffect') {
          if (!c.hit || c.self.hp <= 0) return;
          if ((c.self.shield ?? 0) > 0) {
            c.strike.fixed2353 = breakShield(c.self, c.target, c);
            c.log?.(`${c.self.name} 消耗 ${c.strike.fixed2353} 点护盾`);
          } else {
            const spent = Math.min(Math.floor((c.self.maxHp * a[0]) / 100), c.self.hp - 1);
            c.strike.fixed2353 = spent;
            c.self.hp -= spent;
            if (spent > 0) c.log?.(`${c.self.name} 消耗自身 ${spent} 点体力`);
          }
        } else if (c.strike.fixed2353 > 0 && c.target.hp > 0) {
          const d = h.hurt(c, c.target, { fixed: c.strike.fixed2353 }, 'fixed');
          c.log?.(`${c.self.name} 虐饕伏苍斩附加 ${d} 点固定伤害`);
        }
      },
    }),
  },
});

registerSpiritPlugin(inkalos3586, { replace: true });
